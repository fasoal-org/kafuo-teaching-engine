/**
 * Narration Synthesis Service (plan §13): the single place provider-bound
 * narration passes through. The route, the classroom batch and the agent
 * runtime all call it; the drift-guard test keeps it that way (plan §6).
 *
 *   plan:   context + profile → render → segment → fingerprint   (pure)
 *   assess: stored audio vs the plan → current | stale | legacy | missing
 *   synthesize: segments → provider (sequential) → completion check → join
 *               → persist (optional) → provenance → usage → outcome event
 *
 * With `SCIENTIFIC_TTS_MODE=off` the plan is the identity with today's
 * profile and request shape: nothing is rendered, segmented or retried beyond
 * what the caller already did (goal-prompt constraint 4, DEC-002).
 */
import { validatedWords } from './validated-words';
import { randomUUID } from 'node:crypto';
import {
  boardJobActive,
  reserveBoardWork,
} from '../teaching-package/whiteboard-episode/job-budget';
import { startGenerationUsage, finishGenerationUsage } from '@/lib/persistence/generation-usage';
import { createHash } from 'node:crypto';

import type { WhiteboardAudioRun } from '@openmaic/dsl';
import { getEncoding, type Tiktoken } from 'js-tiktoken';

import { isQwenCloneVoice, QWEN_INTL_BASE_URL, TTS_PROVIDERS } from '@/lib/audio/constants';
import {
  generateTTS,
  ttsRequestTimeoutMs,
  TTSInvalidResponseError,
  TTSRateLimitError,
  TTSRequestTimeoutError,
} from '@/lib/audio/tts-providers';
import type { TTSModelConfig, TTSProviderId } from '@/lib/audio/types';
import { TTS_MAX_TEXT_LENGTH } from '@/lib/audio/tts-utils';
import { createLogger } from '@/lib/logger';
import { renderScientificSpeech } from '@/lib/speech/scientific';
import type { SpeechContext } from '@/lib/speech/scientific/context';
import { loadPolicyPack } from '@/lib/speech/scientific/policy';
import type { RenderedSpan } from '@/lib/speech/scientific/result';
import { makeWarning, type RenderWarning } from '@/lib/speech/scientific/warnings';
import {
  sanitizeAudioProvenance,
  type SpeechAction,
  type SpeechAudioProvenance,
} from '@/lib/types/action';
import { persistClassroomMediaBytes } from '@/lib/server/classroom-media-bytes';
import {
  evaluationSpendGuardRequired,
  reserveEvaluationDispatch,
  type EvaluationDispatchPermit,
  type EvaluationSpendRoute,
} from '@/lib/server/teaching-package/evaluation-spend';
import { recordGenerationUsage } from '@/lib/server/usage-storage';
import { joinAudio, audioDurationSeconds, AudioConcatError } from './audio-concat';
import type { SpeechConfig } from './config';
import { deliveryDigest, sha256Hex } from './delivery-instructions';
import { matchesEpisodeAudioDuration, probeEpisodeAudioRun } from './episode-alignment';
import { teachingVoiceMode, isDeliveryMode, type DeliveryMode } from '@/lib/audio/delivery-mapping';
import { deliveryProvenanceFields } from './delivery-provenance';
import { BOARD_RECIPE, renderPerformance } from './board-performance';
import type { PreparedEpisodeSentence } from './episode-narration';
import { computeFingerprint, episodeRunFingerprint, fingerprintPrefix } from './fingerprint';
import {
  decodeEpisodeSentenceAudio,
  readEpisodeSentenceAudio,
  writeEpisodeSentenceAudio,
  writeNarrationAudio,
  type EpisodeSentenceAudio,
} from './narration-audio-store';
import { TOKEN_CAP_MARGIN } from './provider-capabilities';
import { segmentPrepared, type PreparedSegment } from './segment-prepared';
import type { SpeechProfile } from './speech-profile';

const log = createLogger('SpeechNarration');

// A temporary checkpoint outage must not discard already synthesized audio.
// A superseded worker, however, cannot attach that audio to the lesson.
export function handleAudioCheckpointWriteFailure(error: unknown) {
  if (error instanceof Error && 'code' in error && error.code === 'STALE_STATE') throw error;
  log.warn('WB_AUDIO_CHECKPOINT_WRITE_FAILED');
}

export type NarrationEntry = 'route' | 'batch' | 'agent' | 'dynamic' | 'preview';
export type SynthesisReason =
  | 'initial'
  | 'stale'
  | 'manual'
  | 'policy'
  | 'repair'
  | 'dynamic'
  | 'preview';
export type StaleReason =
  | 'text'
  | 'prepared'
  | 'subject'
  | 'language'
  | 'mode'
  | 'provider'
  | 'voice'
  | 'model'
  | 'speed'
  | 'format'
  | 'delivery'
  | 'experimental';

export type NarrationErrorCode =
  | 'SATTS_E_EMPTY_RESULT'
  | 'SATTS_E_SEGMENT_UNSPLITTABLE'
  | 'SATTS_E_PROVIDER_INCOMPLETE'
  | 'SATTS_E_PROVIDER_TRUNCATED'
  | 'SATTS_E_CONTEXT_UNAVAILABLE'
  | 'SATTS_E_PROVIDER_FAILED'
  | 'SATTS_E_JOIN_FAILED';

export class NarrationSynthesisError extends Error {
  constructor(
    public readonly code: NarrationErrorCode,
    message: string,
    public readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'NarrationSynthesisError';
  }
}

let encoder: Tiktoken | null = null;

/** `o200k_base` token count — equals the provider's count (Wave 0, M2). */
export function countTokens(text: string): number {
  encoder ??= getEncoding('o200k_base');
  return encoder.encode(text).length;
}

export interface NarrationPlan {
  path: 'general' | 'scientific';
  /** The exact text that will be sent (joined segments). */
  sentText: string;
  segments: PreparedSegment[];
  spans: RenderedSpan[];
  warnings: RenderWarning[];
  blocking: { code: NarrationErrorCode; message: string } | null;
  policyVersion: string | null;
  policyStatus: 'approved' | 'experimental';
  subjectCode: string | null;
  stageSubjectCode: string | null;
  language: string | null;
  readingMode: 'natural' | 'accessible';
  fingerprint: string;
  originalDigest: string;
  preparedDigest: string;
  deliveryDigest: string | null;
  responseFormat: string;
  /** Shadow mode only: what the scientific path would have sent. */
  shadowPrepared?: string;
}

function segmentNarration(
  text: string,
  spans: NarrationPlan['spans'],
  profile: SpeechProfile,
  maxProviderChars?: number,
) {
  const cap = profile.capability;
  return segmentPrepared(
    text,
    spans,
    {
      maxChars: Math.min(
        maxProviderChars ?? Number.POSITIVE_INFINITY,
        cap?.maxInputChars ?? Number.POSITIVE_INFINITY,
        cap?.maxReliableSegmentChars ?? Number.POSITIVE_INFINITY,
      ),
      maxTokens: cap?.maxReliableSegmentTokens,
      kappa: cap?.tokenKappa ?? 1,
      instructionsTokens: profile.instructions ? countTokens(profile.instructions) : 0,
      hardTokenCap:
        cap?.maxInputTokens !== undefined ? cap.maxInputTokens - TOKEN_CAP_MARGIN : undefined,
    },
    countTokens,
  );
}

export function planNarration(input: {
  text: string;
  context: SpeechContext;
  stageSubjectCode: string | null;
  profile: SpeechProfile;
  config: SpeechConfig;
  /**
   * Diagnostics/evaluation only: speak `proposed` dictionary entries (marked
   * experimental). Production generation never sets this (plan §11).
   */
  allowProposed?: boolean;
}): NarrationPlan {
  const { text, context, profile, config } = input;
  const scientific = config.mode === 'on' && context.subjectCode !== null;
  let sentText = text;
  let spans: RenderedSpan[] = [
    {
      kind: 'prose',
      source: { start: 0, end: text.length },
      prepared: { start: 0, end: text.length },
      atomic: false,
      fallback: false,
    },
  ];
  let warnings: RenderWarning[] = [];
  let blocking: NarrationPlan['blocking'] = null;
  let policyVersion: string | null = null;
  let policyStatus: NarrationPlan['policyStatus'] = context.policyStatus;
  let shadowPrepared: string | undefined;

  if (scientific) {
    // Production: proposed (unapproved) dictionary entries are never spoken.
    const production = loadPolicyPack(context.language, {
      allowProposed: input.allowProposed === true,
    });
    const gated =
      input.allowProposed !== true && production.status !== 'approved' && !config.allowExperimental;
    if (gated) {
      // O-4 readiness gate: the unapproved policy never reaches learners. The
      // narration is sent as authored (D-10: the narration AI already writes
      // formulas in words), with the governed profile.
      warnings = [
        makeWarning('SATTS_W_POLICY_NOT_APPROVED', 0, text.length, production.policyVersion),
      ];
      policyVersion = production.policyVersion;
      policyStatus = production.status;
    } else {
      const experimental = production.status !== 'approved' && input.allowProposed !== true;
      if (experimental) {
        log.warn(
          `SATTS_ALLOW_EXPERIMENTAL: speaking proposed wording (${production.policyVersion}, experimental)`,
        );
      }
      const policy = experimental
        ? loadPolicyPack(context.language, { allowProposed: true })
        : production;
      const rendered = renderScientificSpeech({ context }, policy);
      sentText = rendered.preparedText;
      spans = rendered.spans;
      warnings = rendered.warnings;
      policyVersion = rendered.policyVersion;
      policyStatus = policy.status;
      if (rendered.blocking)
        blocking = { code: rendered.blocking.code, message: rendered.blocking.message };
    }
  } else if (config.mode === 'shadow' && context.subjectCode !== null) {
    // Shadow: render and report, but send the original with today's profile.
    const rendered = renderScientificSpeech(
      { context },
      loadPolicyPack(context.language, { allowProposed: true }),
    );
    warnings = rendered.warnings;
    shadowPrepared = rendered.preparedText;
  }

  // Segmentation applies only when the scientific flag is on and the provider
  // has a capability row; the general path keeps today's single request.
  let segments: PreparedSegment[] = [{ text: sentText, start: 0, end: sentText.length }];
  const capability = profile.capability;
  if (!blocking && config.mode === 'on' && capability) {
    const result = segmentNarration(sentText, spans, profile);
    if (result.ok) segments = result.segments;
    else
      blocking = {
        code: result.code,
        message: `an atomic expression exceeds the segment budget at ${result.at}`,
      };
  }

  const subjectCode = scientific ? context.subjectCode : null;
  const responseFormat = profile.responseFormat ?? 'default';
  const delivery = deliveryDigest(profile.instructions);
  const preparedDigest = sha256Hex(sentText);
  const fingerprint = computeFingerprint({
    originalText: text,
    preparedDigest,
    subjectCode,
    language: context.language,
    readingMode: context.readingMode,
    providerId: profile.providerId,
    modelId: profile.modelId,
    voice: profile.voice,
    speed: profile.speed,
    responseFormat,
    deliveryDigest: delivery,
  });
  return {
    path: scientific ? 'scientific' : 'general',
    sentText,
    segments,
    spans,
    warnings,
    blocking,
    policyVersion,
    policyStatus,
    subjectCode,
    stageSubjectCode: input.stageSubjectCode,
    language: context.language,
    readingMode: context.readingMode,
    fingerprint,
    originalDigest: sha256Hex(text),
    preparedDigest,
    deliveryDigest: delivery,
    responseFormat,
    ...(shadowPrepared !== undefined ? { shadowPrepared } : {}),
  };
}

/** Bound provider requests inside an authored sentence while retaining its identity. */
export function planEpisodeSentenceSegments(
  sentence: PreparedEpisodeSentence,
): PreparedEpisodeSentence {
  const { plan, profile } = sentence;
  const maxProviderChars = TTS_MAX_TEXT_LENGTH[profile.providerId as TTSProviderId];
  if (plan.blocking || (!profile.capability && !maxProviderChars)) return sentence;
  const result = segmentNarration(plan.sentText, plan.spans, profile, maxProviderChars);
  return {
    ...sentence,
    plan: result.ok
      ? { ...plan, segments: result.segments }
      : {
          ...plan,
          blocking: {
            code: result.code,
            message: `a prepared sentence exceeds the segment budget at ${result.at}`,
          },
        },
  };
}

export type AssessStatus = 'current' | 'stale' | 'legacy' | 'missing';

export interface NarrationAssessment {
  status: AssessStatus;
  expectedFingerprint: string;
  reason?: StaleReason;
}

/** Plan §13.4. With the flag `off`, scientific provenance counts as current (rollback, §18.3). */
export function assessNarrationAudio(
  action: Pick<SpeechAction, 'audioId' | 'audioInvalidated' | 'audioProvenance'>,
  plan: NarrationPlan,
  profile: Pick<SpeechProfile, 'providerId' | 'modelId' | 'voice' | 'speed'>,
  mode: SpeechConfig['mode'],
): NarrationAssessment {
  const expectedFingerprint = plan.fingerprint;
  if (!action.audioId || action.audioInvalidated) return { status: 'missing', expectedFingerprint };
  const provenance = sanitizeAudioProvenance(action.audioProvenance);
  if (!provenance) return { status: 'legacy', expectedFingerprint };
  if (mode === 'off' && provenance.policyVersion !== null)
    return { status: 'current', expectedFingerprint };
  if (provenance.fingerprint === expectedFingerprint) {
    if (
      provenance.policyStatus === 'experimental' &&
      plan.path === 'scientific' &&
      plan.policyStatus === 'approved'
    ) {
      return { status: 'stale', expectedFingerprint, reason: 'experimental' };
    }
    return { status: 'current', expectedFingerprint };
  }
  const checks: Array<[StaleReason, boolean]> = [
    ['text', provenance.originalDigest !== plan.originalDigest],
    ['prepared', provenance.preparedDigest !== plan.preparedDigest],
    ['subject', (provenance.subjectCode ?? null) !== plan.subjectCode],
    ['language', (provenance.language ?? null) !== plan.language],
    ['mode', (provenance.readingMode ?? 'natural') !== plan.readingMode],
    ['provider', provenance.providerId !== profile.providerId],
    ['voice', provenance.voice !== profile.voice],
    ['model', provenance.modelId !== profile.modelId],
    ['speed', provenance.speed !== profile.speed],
    ['format', provenance.responseFormat !== plan.responseFormat],
    ['delivery', (provenance.deliveryDigest ?? null) !== plan.deliveryDigest],
  ];
  const reason = checks.find(([, differs]) => differs)?.[0] ?? 'prepared';
  return { status: 'stale', expectedFingerprint, reason };
}

export type NarrationPersistTarget =
  | { kind: 'none' }
  /** Batch: `CLASSROOMS_DIR/<stage>/audio/tts-<id>-<fp12>.<ext>` (B-4). */
  | { kind: 'audio-dir'; rootDir?: string }
  /** Agent runtime: the existing content-hashed `media/` path. */
  | { kind: 'media' };

export interface SynthesisRequest {
  [teachingVoiceMode]?: DeliveryMode;
  action: SpeechAction;
  stageId: string | null;
  plan: NarrationPlan;
  profile: SpeechProfile;
  config: SpeechConfig;
  reason: SynthesisReason;
  entry: NarrationEntry;
  persist: NarrationPersistTarget;
  /** Record usage per provider call (B-3 batch; route always; agent only when not `off`). */
  recordUsage: boolean;
  usageScope?: import('@/lib/persistence/generation-usage').UsageScope;
  /** Total attempts for transient provider errors (429/5xx/timeout). 1 = no retry. */
  transientAttempts?: number;
  signal?: AbortSignal;
  /** Injected for tests; defaults to a jittered real delay. */
  sleep?: (ms: number) => Promise<void>;
  /** The Teaching Engine route applied (`prepareNarration().route`), logged with the outcome. */
  routeId?: string | null;
  /** Optional observer invoked when a provider call raises `TTSRateLimitError` (HTTP 429). */
  onRateLimit?: (error: TTSRateLimitError) => void;
  /** Episode narration needs measured duration for each provider part. */
  measureSegments?: boolean;
}

export interface SynthesisOutcome {
  /** Diagnostic for one measured segment, excluded from provenance and audio caches. */
  wordTimingRequested?: boolean;
  outcome: 'generated' | 'regenerated' | 'failed';
  reason: SynthesisReason;
  path: 'general' | 'scientific';
  audio?: {
    bytes: Uint8Array;
    format: string;
    durationSeconds: number | null;
    words?: EpisodeSentenceAudio['words'];
    segmentDurationsSeconds?: number[];
  };
  /** Persisted reference (relative serving path). */
  audioRef?: string;
  provenance?: SpeechAudioProvenance;
  warnings: RenderWarning[];
  error?: { code: NarrationErrorCode; message: string };
  usage: { segments: number; preparedChars: number; inputTokens?: number; outputTokens?: number };
}

function isTransient(error: unknown): boolean {
  if (error instanceof TTSRateLimitError || error instanceof TTSRequestTimeoutError) return true;
  if (error instanceof TTSInvalidResponseError) return error.httpStatus >= 500;
  return error instanceof Error && /\b5\d\d\b/.test(error.message);
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Letters and digits spoken; the plausibility floor is `letters / 16` seconds (Wave 0 §3). */
function spokenLetters(text: string): number {
  let count = 0;
  for (const ch of text) if (/[\p{L}\p{N}]/u.test(ch)) count += 1;
  return count;
}

/**
 * A provider failure message fit for the log: credentials-looking tokens redacted and
 * capped, so a failed line names its cause (4 Oct 2026: a Cartesia refusal was logged
 * as a bare SATTS_E_PROVIDER_FAILED and could not be told from a 5xx).
 */
export function loggableErrorMessage(message: string): string {
  return message
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 ***')
    .replace(/\b(sk|pk|key)[-_][A-Za-z0-9._-]{8,}/gi, '***')
    .replace(/((?:api[-_]?key|token|secret|password)["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1***')
    .slice(0, 300);
}

function outcomeEvent(req: SynthesisRequest, outcome: SynthesisOutcome, startedAt: number): void {
  log.info(
    'speech.narration.outcome',
    JSON.stringify({
      outcome: outcome.outcome,
      reason: req.reason,
      path: outcome.path,
      entry: req.entry,
      stageId: req.stageId,
      actionId: req.action.id,
      fingerprintPrefix: fingerprintPrefix(req.plan.fingerprint),
      subjectCode: req.plan.subjectCode,
      language: req.plan.language,
      policyVersion: req.plan.policyVersion,
      policyStatus: req.plan.policyStatus,
      providerId: req.profile.providerId,
      modelId: req.profile.modelId,
      voice: req.profile.voice,
      ...(req.routeId ? { routeId: req.routeId } : {}),
      segments: outcome.usage.segments,
      originalChars: req.action.text.length,
      preparedChars: outcome.usage.preparedChars,
      instructionsChars: req.profile.instructions?.length ?? 0,
      warningCodes: outcome.warnings.map((w) => w.code),
      errorCode: outcome.error?.code,
      ...(outcome.error ? { errorMessage: loggableErrorMessage(outcome.error.message) } : {}),
      durationMs: Date.now() - startedAt,
      audioSeconds: outcome.audio?.durationSeconds ?? undefined,
    }),
  );
}

function narrationProvenance(
  plan: NarrationPlan,
  profile: SpeechProfile,
  action: SpeechAction,
  reason: SynthesisReason,
  preparedChars: number,
): SpeechAudioProvenance {
  return {
    fingerprint: plan.fingerprint,
    policyVersion: plan.policyVersion,
    ...(plan.path === 'scientific' ? { policyStatus: plan.policyStatus } : {}),
    originalDigest: plan.originalDigest,
    responseFormat: plan.responseFormat,
    deliveryDigest: plan.deliveryDigest,
    subjectCode: plan.subjectCode,
    stageSubjectCode: plan.stageSubjectCode,
    language: plan.language,
    readingMode: plan.readingMode,
    providerId: profile.providerId,
    modelId: profile.modelId,
    voice: profile.voice,
    speed: profile.speed,
    deliveryProfile: profile.deliveryProfile,
    preparedDigest: plan.preparedDigest,
    segments: plan.segments.length,
    preparedChars,
    originalChars: action.text.length,
    warningCount: plan.warnings.length,
    generatedAt: new Date().toISOString(),
    reason: reason === 'dynamic' || reason === 'preview' ? 'initial' : reason,
  };
}

function boundedSpeechRoute(config: TTSModelConfig): EvaluationSpendRoute | undefined {
  if (!config.modelId) return;
  const base = config.baseUrl?.trim().replace(/\/+$/, '');
  if (
    (config.providerId === 'openai-tts' &&
      (!base || base === TTS_PROVIDERS['openai-tts'].defaultBaseUrl)) ||
    (config.providerId === 'qwen-tts' &&
      config.modelId === 'qwen-audio-3.0-tts-plus' &&
      !isQwenCloneVoice(config.voice) &&
      (!base || base === QWEN_INTL_BASE_URL || base === TTS_PROVIDERS['qwen-tts'].defaultBaseUrl))
  ) {
    return ['tts', config.providerId, config.modelId, config.voice];
  }
}

export async function synthesizeNarration(req: SynthesisRequest): Promise<SynthesisOutcome> {
  const startedAt = Date.now();
  const { plan, profile } = req;
  const base = { reason: req.reason, path: plan.path, warnings: plan.warnings };
  const fail = (code: NarrationErrorCode, message: string): SynthesisOutcome => {
    const outcome: SynthesisOutcome = {
      ...base,
      outcome: 'failed',
      error: { code, message },
      usage: { segments: 0, preparedChars: 0 },
    };
    outcomeEvent(req, outcome, startedAt);
    return outcome;
  };
  if (plan.blocking) return fail(plan.blocking.code, plan.blocking.message);

  const sleep = req.sleep ?? defaultSleep;
  const attempts = Math.max(1, req.transientAttempts ?? 1);
  const governedStream = profile.governed && profile.capability?.usageSource === 'sse-done';
  const config: TTSModelConfig = {
    ...(req.measureSegments && req[teachingVoiceMode]
      ? { [teachingVoiceMode]: req[teachingVoiceMode] }
      : {}),
    providerId: profile.providerId as TTSProviderId,
    modelId: profile.governed
      ? profile.modelId
      : 'requestModelId' in profile
        ? profile.requestModelId
        : profile.modelId,
    apiKey: profile.apiKey,
    baseUrl: profile.baseUrl,
    voice: profile.voice,
    speed: profile.governed
      ? profile.speed
      : 'requestSpeed' in profile
        ? profile.requestSpeed
        : profile.speed,
    ...(req[teachingVoiceMode] ? { language: 'ar' } : {}),
    ...(profile.providerOptions ? { providerOptions: profile.providerOptions } : {}),
    ...(req.signal ? { signal: req.signal } : {}),
    ...(profile.governed
      ? {
          ...(profile.instructions ? { instructions: profile.instructions } : {}),
          ...(profile.responseFormat ? { responseFormat: profile.responseFormat } : {}),
          ...(governedStream ? { streamFormat: 'sse' as const } : {}),
          requestTimeoutMs: profile.capability?.requestTimeoutMs,
          ...(profile.capability?.localeParam === 'language' && req.config.arLocale
            ? { language: req.config.arLocale }
            : {}),
        }
      : // A routed profile carries its Stage language (Cartesia needs it in every mode).
        profile.locale
        ? { language: profile.locale }
        : {}),
  };

  const parts: Uint8Array[] = [];
  let words: EpisodeSentenceAudio['words'];
  let wordTimingRequested = false;
  const segmentDurationsSeconds: number[] | undefined = req.measureSegments ? [] : undefined;
  const measurePaidNarration = req.recordUsage && req.entry === 'batch';
  let format: string = profile.responseFormat ?? 'mp3';
  let inputTokens = 0;
  let outputTokens = 0;
  let exactUsage = governedStream;
  let preparedChars = 0;

  const usageRequestId = randomUUID();
  const evaluation = evaluationSpendGuardRequired();
  const evaluationRoute = evaluation ? boundedSpeechRoute(config) : undefined;
  const evaluationScope = req.usageScope?.generationAttemptId
    ? { tenantId: req.usageScope.tenantId, attemptId: req.usageScope.generationAttemptId }
    : undefined;
  for (const segment of plan.segments) {
    let usageAttempt = 0;
    let completionRetry = true;
    let transientLeft = attempts - 1;
    for (;;) {
      let dispatch: EvaluationDispatchPermit | undefined;
      // The international Plus endpoint bills 20 USD micros per input character.
      // UTF-8 bytes bound Unicode character counting even for Arabic text.
      if (evaluation) {
        const qwenInputMicros =
          evaluationRoute?.[1] === 'qwen-tts' ? Buffer.byteLength(segment.text, 'utf8') * 20 : 0;
        dispatch = await reserveEvaluationDispatch(
          evaluationScope,
          `tts-${randomUUID()}`,
          evaluationRoute,
          qwenInputMicros,
        );
      }
      const speechWindow = boardJobActive()
        ? await reserveBoardWork({
            kind: 'speech',
            timeoutMs: ttsRequestTimeoutMs(config.requestTimeoutMs),
          })
        : undefined;
      const usageEvent = req.recordUsage
        ? await startGenerationUsage({
            scope: req.usageScope,
            stageId: req.stageId,
            category: req.entry === 'dynamic' ? 'runtime' : 'production',
            feature: req.entry === 'dynamic' ? 'dynamic_tts' : 'lesson_narration',
            provider: profile.providerId,
            model: config.modelId ?? profile.providerId,
            requestId: usageRequestId,
            retry: usageAttempt++ > 0,
            characters: segment.text.length,
          })
        : null;
      try {
        if (speechWindow) await speechWindow.confirm();
      } catch (error) {
        await finishGenerationUsage(usageEvent, 'not_called');
        throw error;
      }
      let providerCompleted = false;
      let observedUsage: Parameters<typeof finishGenerationUsage>[2];
      const providerStartedAt = performance.now();
      try {
        const result = evaluation
          ? await generateTTS(config, segment.text, dispatch)
          : await generateTTS(
              req.measureSegments &&
                (config.providerId === 'cartesia-tts' || config.providerId === 'qwen-tts') &&
                plan.segments.length === 1 &&
                segment.text === req.action.text
                ? {
                    ...config,
                    providerOptions: { ...config.providerOptions, episodeWordTimestamps: true },
                  }
                : config,
              segment.text,
            );
        if (req.measureSegments && plan.segments.length === 1 && segment.text === req.action.text)
          words = result.words;
        wordTimingRequested = result.wordTimingRequested === true;
        providerCompleted = true;
        observedUsage = {
          ...result.usage,
          providerWorkMs: Math.round(performance.now() - providerStartedAt),
        };
        format = result.format || format;
        const measuredSeconds =
          profile.governed || req.measureSegments || measurePaidNarration
            ? audioDurationSeconds(result.audio, format)
            : null;
        const measurable =
          measuredSeconds !== null && Number.isFinite(measuredSeconds) && measuredSeconds > 0;
        if (measurePaidNarration && measurable) {
          observedUsage = { ...observedUsage, seconds: measuredSeconds };
        }
        if (governedStream && result.completed === false) {
          throw new NarrationSynthesisError(
            'SATTS_E_PROVIDER_INCOMPLETE',
            'stream ended without speech.audio.done',
          );
        }
        if (
          profile.governed &&
          measuredSeconds !== null &&
          measuredSeconds < spokenLetters(segment.text) / 16
        ) {
          throw new NarrationSynthesisError(
            'SATTS_E_PROVIDER_TRUNCATED',
            `audio ${measuredSeconds.toFixed(1)}s is implausibly short for the segment`,
          );
        }
        await finishGenerationUsage(usageEvent, 'succeeded', observedUsage);
        parts.push(result.audio);
        if (measurable) segmentDurationsSeconds?.push(measuredSeconds);
        preparedChars += segment.text.length;
        if (result.usage) {
          inputTokens += result.usage.inputTokens;
          outputTokens += result.usage.outputTokens;
        } else exactUsage = false;
        if (req.recordUsage) {
          void recordGenerationUsage({
            kind: 'tts',
            unit: 'character',
            providerId: profile.providerId,
            modelId: config.modelId,
            quantity: segment.text.length,
            ...(req.config.mode !== 'off'
              ? {
                  meta: {
                    entry: req.entry,
                    originalChars: req.action.text.length,
                    instructionsChars: profile.instructions?.length ?? 0,
                    ...(result.usage
                      ? {
                          inputTokens: result.usage.inputTokens,
                          outputTokens: result.usage.outputTokens,
                          estimated: false,
                        }
                      : {
                          estInputTokens:
                            countTokens(segment.text) +
                            (profile.instructions ? countTokens(profile.instructions) : 0),
                          estimated: true,
                        }),
                    subjectCode: plan.subjectCode,
                    fingerprintPrefix: fingerprintPrefix(plan.fingerprint),
                  },
                }
              : {}),
          });
        }
        break;
      } catch (error) {
        await finishGenerationUsage(
          usageEvent,
          providerCompleted ? 'unusable_output' : 'provider_error',
          observedUsage ?? { providerWorkMs: Math.round(performance.now() - providerStartedAt) },
        );
        if (req.signal?.aborted) throw error;
        if (error instanceof TTSRateLimitError) req.onRateLimit?.(error);
        if (error instanceof NarrationSynthesisError && completionRetry) {
          completionRetry = false;
          continue;
        }
        if (error instanceof NarrationSynthesisError) return fail(error.code, error.message);
        if (transientLeft > 0 && isTransient(error)) {
          transientLeft -= 1;
          await sleep(500 * (attempts - transientLeft) + Math.floor(Math.random() * 250));
          continue;
        }
        // Timeouts keep propagating as before (agent runtime relies on it).
        if (error instanceof TTSRequestTimeoutError && req.entry === 'agent') throw error;
        // All-or-nothing: no asset is written for a partially synthesised Action.
        if (req.entry === 'route' || req.entry === 'dynamic' || req.entry === 'preview')
          throw error;
        return fail(
          'SATTS_E_PROVIDER_FAILED',
          error instanceof Error ? error.message : String(error),
        );
      }
    }
  }

  let joined: { bytes: Uint8Array; durationSeconds: number | null };
  try {
    joined = joinAudio(parts, format);
  } catch (error) {
    if (error instanceof AudioConcatError) return fail('SATTS_E_JOIN_FAILED', error.message);
    throw error;
  }

  if (segmentDurationsSeconds && segmentDurationsSeconds.length !== parts.length) {
    return fail('SATTS_E_JOIN_FAILED', 'a narration segment has no measurable duration');
  }
  const provenance = narrationProvenance(plan, profile, req.action, req.reason, preparedChars);

  let audioRef: string | undefined;
  if (req.persist.kind === 'audio-dir' && req.stageId) {
    audioRef = (
      await writeNarrationAudio({
        stageId: req.stageId,
        actionId: req.action.id,
        fingerprint: plan.fingerprint,
        format,
        bytes: joined.bytes,
        rootDir: req.persist.rootDir,
      })
    ).relativeUrl;
  } else if (req.persist.kind === 'media' && req.stageId) {
    audioRef = await persistClassroomMediaBytes({
      stageId: req.stageId,
      bytes: Buffer.from(joined.bytes),
      mime: format === 'wav' ? 'audio/wav' : format === 'ogg' ? 'audio/ogg' : 'audio/mpeg',
      // Off keeps today's name; otherwise the fingerprint prefix makes it content-addressed by inputs too.
      prefix:
        req.config.mode === 'off'
          ? `tts-${req.action.id}`
          : `tts-${req.action.id}-${fingerprintPrefix(plan.fingerprint)}`,
      signal: req.signal,
    });
  }

  const outcome: SynthesisOutcome = {
    ...base,
    outcome: req.action.audioId ? 'regenerated' : 'generated',
    ...(req.measureSegments && plan.segments.length === 1 && { wordTimingRequested }),
    audio: {
      bytes: joined.bytes,
      format,
      durationSeconds: joined.durationSeconds,
      ...(words ? { words } : {}),
      ...(segmentDurationsSeconds ? { segmentDurationsSeconds } : {}),
    },
    ...(audioRef ? { audioRef } : {}),
    provenance,
    usage: {
      segments: plan.segments.length,
      preparedChars,
      ...(exactUsage ? { inputTokens, outputTokens } : {}),
    },
  };
  outcomeEvent(req, outcome, startedAt);
  return outcome;
}

/**
 * Build the audio for one authorized run. Cached sentence bytes are private to
 * the server. Only the joined run is eligible for a classroom media reference.
 */
export async function synthesizeEpisodeNarrationRun(input: {
  stageId: string;
  action: SpeechAction;
  sentences: readonly PreparedEpisodeSentence[];
  config: SpeechConfig;
  usageScope?: import('@/lib/persistence/generation-usage').UsageScope;
  recovery?: import('../teaching-package/whiteboard-episode/recovery').WhiteboardRecovery;
  synthesizeSentence: (request: SynthesisRequest) => Promise<SynthesisOutcome>;
}): Promise<{
  bytes: Uint8Array;
  format: string;
  provenance: SpeechAudioProvenance;
  reused: boolean;
  timeMapRun: WhiteboardAudioRun;
}> {
  const first = input.sentences[0];
  if (!first) throw new AudioConcatError('empty episode narration run');
  // A single provenance record must describe every clip in this audio run.
  const identity = ({ profile, route }: PreparedEpisodeSentence) =>
    JSON.stringify([
      profile.providerId,
      profile.modelId,
      profile.voice,
      profile.speed,
      route?.routeId,
    ]);
  const firstIdentity = identity(first);
  if (input.sentences.some((s) => identity(s) !== firstIdentity)) {
    throw new AudioConcatError('episode sentences differ in speech identity');
  }
  const reason = input.action.audioId ? 'stale' : 'initial';
  const sentenceAudio: EpisodeSentenceAudio[] = [];
  // Count the earliest observable gap. Reused clips cannot establish what
  // the original provider returned. Never attach these codes to the audio.
  const timingGaps: Array<
    | 'cache_missing'
    | 'checkpoint_missing'
    | 'raw_cache_missing'
    | 'prepared_text_changed'
    | 'not_requested'
    | 'requested_missing'
    | 'request_unknown'
    | 'performance_rejected'
  > = [];
  let reused = true;
  for (const sentence of input.sentences) {
    const { plan, profile, sentenceId } = sentence;
    if (plan.blocking) throw new NarrationSynthesisError(plan.blocking.code, plan.blocking.message);
    const part = 'audio:sentence:' + plan.fingerprint;
    let cached = await readEpisodeSentenceAudio(input.stageId, plan.fingerprint);
    const fromCache = !!cached;
    if (!cached && input.recovery) {
      // An unavailable checkpoint is not proof that another paid synthesis is needed.
      const stored = await input.recovery.read(part);
      if (stored) {
        const audio = decodeEpisodeSentenceAudio(stored);
        if (!audio || audio.segmentDurationsSeconds.length !== plan.segments.length) {
          log.warn('WB_AUDIO_CHECKPOINT_INVALID', {
            attemptId: input.usageScope?.generationAttemptId,
            sentence: sentenceAudio.length + 1,
          });
        } else {
          cached = audio;
          await writeEpisodeSentenceAudio(input.stageId, plan.fingerprint, cached);
        }
      }
    }
    if (cached && cached.segmentDurationsSeconds.length === plan.segments.length) {
      recordReuse('batch', { id: sentenceId }, plan, 'current');
      sentenceAudio.push(cached);
      timingGaps.push(fromCache ? 'cache_missing' : 'checkpoint_missing');
      continue;
    }
    const performance = plan.segments.length === 1 ? sentence.performance : undefined;
    let entry = performance
      ? await readEpisodeSentenceAudio(input.stageId, performance.rawKey)
      : null;
    let gap: (typeof timingGaps)[number] = 'raw_cache_missing';
    if (!entry) {
      const decision = sentence.deliveryDecision;
      const outcome = await input.synthesizeSentence({
        ...(decision?.kind === 'mapped' && isDeliveryMode(decision.mode)
          ? { [teachingVoiceMode]: decision.mode }
          : {}),
        action: { id: sentenceId, type: 'speech', text: sentence.context.originalText },
        stageId: input.stageId,
        plan,
        profile: performance
          ? {
              ...profile,
              speed: performance.settings.speed,
              requestSpeed: performance.settings.speed,
            }
          : profile,
        config: input.config,
        reason,
        entry: 'batch',
        persist: { kind: 'none' },
        recordUsage: true,
        usageScope: input.usageScope,
        transientAttempts: 2,
        routeId: sentence.route?.routeId,
        measureSegments: true,
      });
      const audio = outcome.audio;
      if (plan.segments.length === 1 && plan.segments[0]!.text !== sentence.context.originalText)
        gap = 'prepared_text_changed';
      else if (outcome.wordTimingRequested === undefined) gap = 'request_unknown';
      else gap = outcome.wordTimingRequested ? 'requested_missing' : 'not_requested';
      if (outcome.error)
        throw new NarrationSynthesisError(outcome.error.code, outcome.error.message);
      if (!audio?.segmentDurationsSeconds || (audio.format !== 'mp3' && audio.format !== 'wav')) {
        throw new AudioConcatError('episode narration requires measurable MP3 or WAV audio');
      }
      const durations = audio.segmentDurationsSeconds;
      if (
        durations.length !== plan.segments.length ||
        !durations.every((seconds) => Number.isFinite(seconds) && seconds > 0) ||
        !matchesEpisodeAudioDuration(
          audio,
          durations.reduce((total, seconds) => total + seconds, 0),
        )
      ) {
        throw new AudioConcatError('episode sentence duration does not match the audio');
      }
      entry = {
        bytes: audio.bytes,
        format: audio.format,
        ...(audio.words ? { words: audio.words } : {}),
        segmentDurationsSeconds: durations,
      };
      if (performance) await writeEpisodeSentenceAudio(input.stageId, performance.rawKey, entry);
      reused = false;
    } else recordReuse('batch', { id: sentenceId }, plan, 'current');
    const hadWords = !!entry.words?.length;
    if (performance) entry = await renderPerformance(entry, performance.settings);
    timingGaps.push(hadWords && !entry.words?.length ? 'performance_rejected' : gap);
    await input.recovery
      ?.save(part, JSON.stringify({ ...entry, bytes: Buffer.from(entry.bytes).toString('base64') }))
      .catch(handleAudioCheckpointWriteFailure);
    await writeEpisodeSentenceAudio(input.stageId, plan.fingerprint, entry);
    sentenceAudio.push(entry);
  }

  const format = sentenceAudio[0]!.format;
  if (sentenceAudio.some((audio) => audio.format !== format)) {
    throw new AudioConcatError('episode sentences differ in audio format');
  }
  const joined = joinAudio(
    sentenceAudio.map(({ bytes }) => bytes),
    format,
  );
  if (joined.durationSeconds === null || !Number.isFinite(joined.durationSeconds)) {
    throw new AudioConcatError('episode narration has no measurable duration');
  }
  const durationMs = joined.durationSeconds * 1000;
  const sourceSegments = sentenceAudio.flatMap(({ segmentDurationsSeconds, words }, index) =>
    segmentDurationsSeconds.map((seconds) => ({
      seconds,
      pauseMs:
        segmentDurationsSeconds.length === 1
          ? input.sentences[index]!.performance?.settings.pauseMs
          : undefined,
      words: segmentDurationsSeconds.length === 1 ? words : undefined,
      textLength: input.sentences[index]!.context.originalText.length,
      sentenceIds: [input.sentences[index]!.sentenceId],
    })),
  );
  let elapsedSeconds = 0;
  let endMs = 0;
  const segments = sourceSegments.map(
    ({ seconds, sentenceIds, words, textLength, pauseMs = 0 }, index) => {
      const startMs = endMs;
      elapsedSeconds += seconds;
      endMs = index === sourceSegments.length - 1 ? durationMs : elapsedSeconds * 1000;
      if (endMs <= startMs)
        throw new AudioConcatError('episode narration segment offsets disagree');
      const speechEndMs = endMs - pauseMs;
      // renderPerformance subtracts silence in seconds, the run clock in ms.
      // Accept either representation of the same local boundary.
      let localSpeechMs = Math.max(seconds * 1000 - pauseMs, (seconds - pauseMs / 1000) * 1000);
      // Recover an integer millisecond only if it exactly reproduces the clip duration.
      const integerMs = Math.round(localSpeechMs);
      if (!pauseMs && integerMs / 1000 === seconds)
        localSpeechMs = Math.max(localSpeechMs, integerMs);
      // Only the shifted clock accumulates error from summing the prefix.
      // The final WAV boundary comes independently from the joined sample count.
      const roundoffMs = (index + 2) * Number.EPSILON * endMs;
      const limitMs = Math.min(localSpeechMs, speechEndMs - startMs + roundoffMs);
      const shifted = validatedWords(words, limitMs, textLength)?.map((w) => ({
        ...w,
        startMs: startMs + w.startMs,
        endMs: Math.min(speechEndMs, startMs + w.endMs),
      }));
      // Two distinct local offsets can round to the same instant after shifting.
      const aligned = validatedWords(shifted, speechEndMs, textLength, startMs);
      return {
        startMs,
        endMs,
        sentenceIds,
        ...(pauseMs ? { speechEndMs } : {}),
        ...(aligned ? { words: aligned } : {}),
      };
    },
  );
  const episodeSegmentMap = { durationMs, segments };
  const timeMapRun = probeEpisodeAudioRun({
    bytes: joined.bytes,
    format,
    segmentMap: episodeSegmentMap,
    onWordMaps(statuses) {
      const counts: Record<string, number> = {};
      statuses.forEach((status, i) => {
        // Assembly validates both local and shifted speech boundaries.
        const code =
          status !== 'missing'
            ? status
            : sentenceAudio[i]?.words !== undefined
              ? 'assembly_rejected'
              : (timingGaps[i] ?? 'missing');
        counts[code] = (counts[code] ?? 0) + 1;
      });
      log.info('speech.episode.word_timing_run', counts);
    },
  });
  if (!timeMapRun) throw new AudioConcatError('episode sentence windows do not match the audio');
  const plans = input.sentences.map(({ plan }) => plan);
  const preparedText = plans.map((plan) => plan.sentText).join(' ');
  const provenance = narrationProvenance(
    first.plan,
    first.profile,
    input.action,
    reason,
    plans.reduce(
      (sum, plan) => sum + plan.segments.reduce((chars, segment) => chars + segment.text.length, 0),
      0,
    ),
  );
  return {
    bytes: joined.bytes,
    format,
    provenance: {
      ...provenance,
      ...(input.sentences.some((s) => s.deliveryDecision)
        ? {
            episodeDelivery: input.sentences.flatMap((s) =>
              s.deliveryDecision
                ? [{ sentenceId: s.sentenceId, ...deliveryProvenanceFields(s.deliveryDecision) }]
                : [],
            ),
          }
        : {}),
      ...(input.sentences.some((s) => s.boardProfile) ? { episodeVoiceProfile: BOARD_RECIPE } : {}),
      episodeRoute: first.route?.routeId ?? 'default',
      fingerprint: episodeRunFingerprint(
        input.sentences.map(({ plan, sentenceId }, index) => ({
          sentenceId,
          fingerprint: plan.fingerprint,
          audioDigest: digestOf(sentenceAudio[index]!.bytes),
        })),
      ),
      originalDigest: sha256Hex(input.action.text),
      responseFormat: format,
      preparedDigest: sha256Hex(preparedText),
      segments: segments.length,
      warningCount: plans.reduce((sum, plan) => sum + plan.warnings.length, 0),
      measuredDurationMs: durationMs,
      episodeSegmentMap,
    },
    reused,
    timeMapRun,
  };
}

/** A reuse outcome event (no provider call) — FR-037. */
export function recordReuse(
  entry: NarrationEntry,
  action: Pick<SpeechAction, 'id'>,
  plan: NarrationPlan,
  status: AssessStatus,
): void {
  log.info(
    'speech.narration.outcome',
    JSON.stringify({
      outcome: status === 'legacy' ? 'skipped' : 'reused',
      entry,
      actionId: action.id,
      path: plan.path,
      fingerprintPrefix: fingerprintPrefix(plan.fingerprint),
      subjectCode: plan.subjectCode,
      policyVersion: plan.policyVersion,
      assess: status,
    }),
  );
}

export function digestOf(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}
