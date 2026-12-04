/**
 * GTP DG3-WP1 T2 — voice route harness core (route × control × script line).
 *
 * Design source: workspace `docs/frds/kafuo-global-teaching-performance-dg3-preparation-2026-12-04.md` §2.
 *
 * Two modes:
 * - **Dry run (default, free):** `globalThis.fetch` is replaced for the run by a capture
 *   stub. The production path runs unchanged — `prepareNarration` (route, profile, SATTS
 *   plan) and `synthesizeNarration` (provider config, our own adapter in
 *   `lib/audio/tts-providers.ts`) — until the adapter's **first** request, which the stub
 *   records (credential headers removed) and then refuses with a sentinel. No network, no
 *   key: credentials are the literal `dry-run`, never read from the environment.
 * - **Live run (COSTS MONEY):** real provider calls through the same path. Refused unless
 *   `--run --cap-usd <n> --owner-yes "<YYYY-MM-DD> a-DG3-1|a-DG3-2"` names an owner-approved
 *   owner-batch run row, and the pessimistic estimate fits the cap. Aborts at 90% of the cap.
 *   Keys come only from the server configuration (`.env.local` via `tsx --env-file`).
 *
 * Phase B (mapped delivery controls) is refused: the mapping table exists as data
 * (`lib/audio/delivery-mapping.ts`), but no adapter sends the mapped fields (Cartesia
 * volume/emotion, Qwen `instruction`, ElevenLabs `style`), and making one do so changes
 * adapter code. That is built only after the owner's go for a-DG3-2.
 */
import { mkdirSync, readFileSync, writeFileSync, appendFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { DEFAULT_TTS_MODELS, DEFAULT_TTS_VOICES } from '@/lib/audio/constants';
import {
  configuredTeachingTtsRoute,
  resolveTeachingTtsRoute,
  type TeachingTtsRoute,
} from '@/lib/audio/teaching-tts-routing';
import type { BuiltInTTSProviderId } from '@/lib/audio/types';
import { readSpeechConfig, type SpeechConfig } from '@/lib/server/speech/config';
import {
  adapterSendsControl,
  type HarnessRouteCode,
} from '@/lib/server/speech/expressive-capabilities';
import { loggableErrorMessage, synthesizeNarration } from '@/lib/server/speech/narration-synthesis';
import {
  prepareNarration,
  serverGovernedCredentials,
  type PreparedNarration,
} from '@/lib/server/speech/prepare';
import type { GovernedCredentials } from '@/lib/server/speech/speech-profile';
import {
  routedProviderStatus,
  routedProviderUnavailableMessage,
} from '@/lib/server/speech/teaching-route';
import type { SpeechAction, SpeechAudioProvenance } from '@/lib/types/action';
import {
  charCount,
  DG3_SCRIPT_SET,
  DG3_SCRIPT_SET_STATUS,
  type Dg3LineGroup,
  type Dg3ScriptLine,
} from './dg3-script-set';

export type { HarnessRouteCode } from '@/lib/server/speech/expressive-capabilities';

export const HARNESS_OUTPUT_ROOT = 'scripts/spikes/satts/out/gtp-dg3';
export const DRY_RUN_KEY = 'dry-run';
export const ALL_ROUTE_CODES: readonly HarnessRouteCode[] = [
  'R1',
  'R2',
  'R3',
  'R4',
  'R5',
  'R6',
  'R7',
  'R8',
];
/** Owner-batch run rows a live run may name (prep §7 (a)). */
export const OWNER_BATCH_RUN_ROWS = ['a-DG3-1', 'a-DG3-2'] as const;

export class HarnessRefusal extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'HarnessRefusal';
  }
}

// ==================== Evidence (EV-01) ====================

/**
 * The owner's EV-01 result for one environment, secret-free (prep §3). Only the values
 * of non-secret SATTS keys; keys are never carried.
 */
export interface HarnessEvidence {
  environment: string;
  /** Values of SCIENTIFIC_TTS_MODE, SCIENTIFIC_TTS_SUBJECTS, TTS_AR_PROFILE_SCOPE, TTS_AR_* (non-secret). */
  speechEnv?: Record<string, string>;
  /** The provider the R7 null-route fallback resolves to in that environment. */
  r7ProviderId?: string;
  /** True when EV-01 shows the governed `TTS_AR_*` target live (SCIENTIFIC_TTS_MODE=on). */
  r8Live?: boolean;
}

const SECRET_NAME = /(?:KEY|SECRET|TOKEN|PASSWORD)/i;

export function parseHarnessEvidence(raw: string): HarnessEvidence {
  const value = JSON.parse(raw) as unknown;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HarnessRefusal('bad-evidence', 'evidence must be a JSON object');
  }
  const record = value as Record<string, unknown>;
  if (typeof record.environment !== 'string' || !record.environment.trim()) {
    throw new HarnessRefusal('bad-evidence', 'evidence.environment is required');
  }
  const speechEnv: Record<string, string> = {};
  if (record.speechEnv !== undefined) {
    if (!record.speechEnv || typeof record.speechEnv !== 'object') {
      throw new HarnessRefusal('bad-evidence', 'evidence.speechEnv must be an object');
    }
    for (const [key, entry] of Object.entries(record.speechEnv as Record<string, unknown>)) {
      if (SECRET_NAME.test(key)) {
        throw new HarnessRefusal(
          'evidence-carries-secret',
          `evidence must not carry secrets (key name ${key})`,
        );
      }
      if (typeof entry !== 'string') {
        throw new HarnessRefusal('bad-evidence', `evidence.speechEnv.${key} must be a string`);
      }
      speechEnv[key] = entry;
    }
  }
  return {
    environment: record.environment,
    speechEnv,
    ...(typeof record.r7ProviderId === 'string' ? { r7ProviderId: record.r7ProviderId } : {}),
    ...(record.r8Live === true ? { r8Live: true } : {}),
  };
}

/** The SATTS config the harness mirrors: the evidence's values, else today's default (`off`). */
export function harnessSpeechConfig(evidence: HarnessEvidence | null): SpeechConfig {
  return readSpeechConfig(evidence?.speechEnv ?? {});
}

// ==================== Route matrix (prep §1.1) ====================

export interface HarnessRoute {
  code: HarnessRouteCode;
  label: string;
  providerId: string;
  modelId: string;
  voice: string;
  language: 'ar' | 'en';
  endpoint: string;
  /** The Teaching Engine route passed to `prepareNarration`; `null` for R7/R8 (no route). */
  teachingRoute: TeachingTtsRoute | null;
  /** The Stage subject used for R7/R8, where no route applies. */
  stageSubjectCode?: string;
}

const CARTESIA_VOICES = {
  R3: { id: '64a941ac-07ac-462c-a81c-008e353dd83e', name: 'Layan' },
  R4: { id: 'dabfb4a8-2b51-49de-a481-4a41dd206018', name: 'Mahmoud' },
  R5: { id: '210a5bea-42fb-4542-858f-e451fd5e8957', name: 'Rashid' },
} as const;

function endpointOf(providerId: string, modelId: string): string {
  if (providerId === 'openai-tts') return 'POST {base}/audio/speech';
  if (providerId === 'cartesia-tts') return 'POST {base}/tts/bytes';
  if (providerId === 'qwen-tts' && /^qwen-audio-3\.0-tts-/.test(modelId))
    return 'POST {intl}/services/audio/tts/SpeechSynthesizer';
  if (providerId === 'qwen-tts')
    return 'POST {base}/services/aigc/multimodal-generation/generation';
  if (providerId === 'elevenlabs-tts') return 'POST {base}/text-to-speech/{voice}';
  return 'adapter default';
}

function fromTeachingRoute(
  code: HarnessRouteCode,
  label: string,
  route: TeachingTtsRoute | null,
): HarnessRoute {
  if (!route) throw new HarnessRefusal('route-unresolved', `${code}: the routing table changed`);
  return {
    code,
    label,
    providerId: route.providerId,
    modelId: route.modelId,
    voice: route.voiceId,
    language: route.language,
    endpoint: endpointOf(route.providerId, route.modelId),
    teachingRoute: route,
  };
}

function configuredCartesia(code: 'R3' | 'R4' | 'R5'): HarnessRoute {
  const voice = CARTESIA_VOICES[code];
  return fromTeachingRoute(
    code,
    `Cartesia sonic-3.6 ${voice.name} (configured)`,
    configuredTeachingTtsRoute({
      routeId: 'configured',
      providerId: 'cartesia-tts',
      modelId: 'sonic-3.6',
      voiceId: voice.id,
      language: 'ar',
    }),
  );
}

/**
 * Resolve route codes to concrete routes through the production routing functions.
 * R7 and R8 are refused without EV-01 evidence that names them (prep §2.3).
 */
export function resolveHarnessRoutes(
  codes: readonly HarnessRouteCode[],
  evidence: HarnessEvidence | null,
): HarnessRoute[] {
  return codes.map((code): HarnessRoute => {
    switch (code) {
      case 'R1':
        return fromTeachingRoute(
          code,
          'OpenAI gpt-4o-mini-tts alloy (table en-openai)',
          resolveTeachingTtsRoute({ language: 'en' }),
        );
      case 'R2':
        return fromTeachingRoute(
          code,
          'Cartesia sonic-3.6 Reem id, served as Layan since 23 Nov (table ar-chemistry-cartesia)',
          resolveTeachingTtsRoute({ language: 'ar', subjectCode: 'CHEMISTRY' }),
        );
      case 'R3':
      case 'R4':
      case 'R5':
        return configuredCartesia(code);
      case 'R6':
        return fromTeachingRoute(
          code,
          'Qwen-Audio 3.0 TTS Plus longanlufeng (table ar-qwen-plus)',
          resolveTeachingTtsRoute({ language: 'ar', subjectCode: 'MATH' }),
        );
      case 'R7': {
        const providerId = evidence?.r7ProviderId as BuiltInTTSProviderId | undefined;
        if (!providerId) {
          throw new HarnessRefusal(
            'r7-needs-evidence',
            'R7 (null-route fallback) needs --evidence naming r7ProviderId (EV-01, c-DG3-4)',
          );
        }
        const voice = DEFAULT_TTS_VOICES[providerId];
        const modelId = DEFAULT_TTS_MODELS[providerId];
        if (voice === undefined || modelId === undefined) {
          throw new HarnessRefusal('r7-unknown-provider', `R7: unknown provider ${providerId}`);
        }
        return {
          code,
          label: `Null-route fallback: ${providerId} defaults (EV-01 ${evidence!.environment})`,
          providerId,
          modelId,
          voice,
          language: 'ar',
          endpoint: endpointOf(providerId, modelId),
          teachingRoute: null,
          stageSubjectCode: 'SOCIAL_STUDIES',
        };
      }
      case 'R8': {
        if (!evidence?.r8Live) {
          throw new HarnessRefusal(
            'r8-needs-evidence',
            'R8 (governed TTS_AR_* target) needs --evidence with r8Live (EV-01, c-DG3-4)',
          );
        }
        const config = harnessSpeechConfig(evidence);
        if (config.mode !== 'on') {
          throw new HarnessRefusal(
            'r8-mode-off',
            'R8: the evidence speechEnv must show SCIENTIFIC_TTS_MODE=on',
          );
        }
        return {
          code,
          label: `Governed TTS_AR_* target (EV-01 ${evidence.environment})`,
          providerId: config.arProvider,
          modelId: config.arModel,
          voice: config.arVoice,
          language: 'ar',
          endpoint: endpointOf(config.arProvider, config.arModel),
          teachingRoute: null,
          // Every scientific subject has a table route, so the governed target is reached
          // only by an unrouted Arabic Stage under TTS_AR_PROFILE_SCOPE=all-arabic.
          stageSubjectCode: 'SOCIAL_STUDIES',
        };
      }
    }
  });
}

// ==================== Cell plan (prep §2.6) ====================

export type HarnessPhase = 'A' | 'B';
export type HarnessSet = 'all' | 'modes' | 'formula' | 'register' | 'en';

export interface HarnessCell {
  cellId: string;
  route: HarnessRouteCode;
  lineId: string;
  mode: string | null;
  control: 'plain' | 'speed';
  value: number;
  take: number;
  chars: number;
  language: 'ar' | 'en';
}

export interface SkippedCell {
  route: HarnessRouteCode;
  lineId: string;
  control: 'speed';
  value: number;
  reason: 'adapter-sends-no-rate';
}

export interface HarnessPlan {
  phase: HarnessPhase;
  cells: HarnessCell[];
  skipped: SkippedCell[];
  chars: { ar: number; en: number };
  scriptSetStatus: typeof DG3_SCRIPT_SET_STATUS;
}

const SET_GROUPS: Record<Exclude<HarnessSet, 'all'>, readonly Dg3LineGroup[]> = {
  modes: ['modes'],
  formula: ['formula'],
  register: ['quotation', 'register'],
  en: ['en'],
};

/** Arabic speed cells use only the F/Q/R lines (prep §2.6). */
const ARABIC_SPEED_GROUPS: readonly Dg3LineGroup[] = ['formula', 'quotation', 'register'];

function setLines(set: HarnessSet): Dg3ScriptLine[] {
  if (set === 'all') return [...DG3_SCRIPT_SET];
  return DG3_SCRIPT_SET.filter((entry) => SET_GROUPS[set].includes(entry.group));
}

const speedTag = (value: number) => (value === 1 ? 'plain' : `speed${value}`);

export function planHarnessCells(input: {
  phase: HarnessPhase;
  routes: readonly HarnessRoute[];
  set: HarnessSet;
  takes: number;
  speeds: readonly number[];
}): HarnessPlan {
  if (input.phase === 'B') {
    throw new HarnessRefusal(
      'phase-b-not-built',
      'Phase B refused: mapping not built into any adapter. The candidate table exists as data (lib/audio/delivery-mapping.ts), ' +
        'but no adapter sends the mapped fields (Cartesia volume/emotion, Qwen instruction, ElevenLabs style); ' +
        'adapter injection is built only after the owner go for a-DG3-2.',
    );
  }
  if (!Number.isInteger(input.takes) || input.takes < 1) {
    throw new HarnessRefusal('bad-takes', '--takes must be a positive integer');
  }
  const cells: HarnessCell[] = [];
  const skipped: SkippedCell[] = [];
  const lines = setLines(input.set);
  const extraSpeeds = input.speeds.filter((value) => value !== 1);
  for (const route of input.routes) {
    const routeLines = lines.filter((entry) => entry.language === route.language);
    const push = (entry: Dg3ScriptLine, value: number, take: number) =>
      cells.push({
        cellId: `${route.code}-${entry.id}-${speedTag(value)}-t${take}`,
        route: route.code,
        lineId: entry.id,
        mode: entry.mode,
        control: value === 1 ? 'plain' : 'speed',
        value,
        take,
        chars: charCount(entry.text),
        language: entry.language,
      });
    for (const entry of routeLines) {
      for (let take = 1; take <= input.takes; take += 1) push(entry, 1, take);
    }
    const speedLines =
      route.language === 'ar'
        ? routeLines.filter((entry) => ARABIC_SPEED_GROUPS.includes(entry.group))
        : routeLines;
    for (const value of extraSpeeds) {
      for (const entry of speedLines) {
        if (!adapterSendsControl(route.providerId, route.modelId, 'speed')) {
          skipped.push({
            route: route.code,
            lineId: entry.id,
            control: 'speed',
            value,
            reason: 'adapter-sends-no-rate',
          });
          continue;
        }
        push(entry, value, 1);
      }
    }
  }
  const chars = { ar: 0, en: 0 };
  for (const cell of cells) chars[cell.language] += cell.chars;
  return { phase: input.phase, cells, skipped, chars, scriptSetStatus: DG3_SCRIPT_SET_STATUS };
}

// ==================== Cost (prep §6) ====================

/** USD per 1M characters (low, high). OpenAI is billed per audio minute: converted per language. */
const CHAR_RATES: Partial<Record<string, { low: number; high: number }>> = {
  'cartesia-tts': { low: 19, high: 43 },
  'qwen-tts': { low: 20, high: 20 },
};
const OPENAI_USD_PER_MINUTE = 0.018;
/** Measured speaking rates: Arabic T14 (77 chars / 7.34 s); English (2,448 chars ≈ 2.9 min). */
const CHARS_PER_SECOND = { ar: 10.5, en: 14 } as const;

export interface CostEstimate {
  lowUsd: number;
  highUsd: number;
}

/** `null` when no cost basis exists for the provider (ElevenLabs: owner item c-DG3-5). */
export function estimateCellCost(providerId: string, cell: HarnessCell): CostEstimate | null {
  if (providerId === 'openai-tts') {
    const usd = (cell.chars / CHARS_PER_SECOND[cell.language] / 60) * OPENAI_USD_PER_MINUTE;
    return { lowUsd: usd, highUsd: usd };
  }
  const rate = CHAR_RATES[providerId];
  if (!rate) return null;
  return { lowUsd: (cell.chars * rate.low) / 1e6, highUsd: (cell.chars * rate.high) / 1e6 };
}

export function estimatePlanCost(
  plan: HarnessPlan,
  routes: readonly HarnessRoute[],
): { lowUsd: number; highUsd: number; unpriced: HarnessRouteCode[] } {
  const byCode = new Map(routes.map((route) => [route.code, route]));
  let lowUsd = 0;
  let highUsd = 0;
  const unpriced = new Set<HarnessRouteCode>();
  for (const cell of plan.cells) {
    const estimate = estimateCellCost(byCode.get(cell.route)!.providerId, cell);
    if (!estimate) {
      unpriced.add(cell.route);
      continue;
    }
    lowUsd += estimate.lowUsd;
    highUsd += estimate.highUsd;
  }
  return { lowUsd, highUsd, unpriced: [...unpriced] };
}

// ==================== Dry-run capture ====================

export interface CapturedRequest {
  url: string;
  method: string;
  /** Request headers with every credential header removed. */
  headers: Record<string, string>;
  bodyText: string;
}

/** Thrown by the capture stub after recording the first request. Never transient-looking. */
export class DryRunCaptured extends Error {
  constructor(public readonly request: CapturedRequest) {
    super('dg3 dry run: request captured and not sent');
    this.name = 'DryRunCaptured';
  }
}

const CREDENTIAL_HEADERS = new Set(['authorization', 'xi-api-key', 'x-api-key', 'api-key']);

function headerRecord(headers: HeadersInit | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  const entries =
    headers instanceof Headers
      ? [...headers.entries()]
      : Array.isArray(headers)
        ? headers
        : Object.entries(headers);
  for (const [name, value] of entries) {
    if (CREDENTIAL_HEADERS.has(name.toLowerCase())) continue;
    out[name] = String(value);
  }
  return out;
}

function captureOf(input: RequestInfo | URL, init?: RequestInit): CapturedRequest {
  const url =
    typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const body = init?.body;
  return {
    url,
    method: init?.method ?? 'GET',
    headers: headerRecord(init?.headers),
    bodyText: typeof body === 'string' ? body : body == null ? '' : '[non-text body]',
  };
}

/**
 * Run `fn` with `globalThis.fetch` replaced by the capture stub, and always restore it.
 * Every call is recorded, then refused with {@link DryRunCaptured}.
 */
export async function withDryRunFetch<T>(
  fn: (captures: CapturedRequest[]) => Promise<T>,
): Promise<T> {
  const original = globalThis.fetch;
  const captures: CapturedRequest[] = [];
  const stub = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = captureOf(input, init);
    captures.push(request);
    throw new DryRunCaptured(request);
  }) as typeof fetch;
  globalThis.fetch = stub;
  try {
    return await fn(captures);
  } finally {
    globalThis.fetch = original;
  }
}

// ==================== One cell through the production path ====================

const DRY_RUN_CREDENTIALS = (): GovernedCredentials => ({ available: true, apiKey: DRY_RUN_KEY });

function lineOf(lineId: string): Dg3ScriptLine {
  const entry = DG3_SCRIPT_SET.find((candidate) => candidate.id === lineId);
  if (!entry) throw new HarnessRefusal('unknown-line', `unknown script line ${lineId}`);
  return entry;
}

/** Mirrors the classroom batch's call (`classroom-media-generation.ts`, prepareNarration). */
export async function prepareCell(
  cell: HarnessCell,
  route: HarnessRoute,
  config: SpeechConfig,
  mode: 'dry-run' | 'live',
): Promise<PreparedNarration> {
  const entry = lineOf(cell.lineId);
  const actionSpeed = cell.control === 'speed' ? cell.value : undefined;
  // R7 has no route: like the batch, its key comes from the server config (live only).
  const liveFallbackCreds =
    mode === 'live' && !route.teachingRoute ? serverGovernedCredentials(route.providerId) : null;
  return prepareNarration({
    text: entry.text,
    stage: {
      language: route.language,
      subjectCode: route.teachingRoute ? entry.subjectCode : route.stageSubjectCode,
      speechReadingMode: 'natural',
    },
    stageId: null,
    config,
    fallback: {
      providerId: route.providerId,
      modelId: route.modelId,
      voice: route.voice,
      speed: actionSpeed ?? 1,
      requestSpeed: actionSpeed,
      ...(mode === 'dry-run' ? { apiKey: DRY_RUN_KEY } : {}),
      ...(liveFallbackCreds?.available
        ? { apiKey: liveFallbackCreds.apiKey, baseUrl: liveFallbackCreds.baseUrl }
        : {}),
    },
    actionSpeed,
    ...(mode === 'dry-run' ? { governedCredentials: DRY_RUN_CREDENTIALS } : {}),
    route: route.teachingRoute,
  });
}

/** The provenance the production path would write, from the pure plan (dry run). */
export function plannedProvenance(prepared: PreparedNarration): Record<string, unknown> {
  const { plan, profile } = prepared;
  return {
    fingerprint: plan.fingerprint,
    policyVersion: plan.policyVersion,
    planPath: plan.path,
    originalDigest: plan.originalDigest,
    preparedDigest: plan.preparedDigest,
    deliveryDigest: plan.deliveryDigest,
    responseFormat: plan.responseFormat,
    subjectCode: plan.subjectCode,
    stageSubjectCode: plan.stageSubjectCode,
    language: plan.language,
    readingMode: plan.readingMode,
    providerId: profile.providerId,
    modelId: profile.modelId,
    voice: profile.voice,
    speed: profile.speed,
    deliveryProfile: profile.deliveryProfile,
    governed: profile.governed,
    segments: plan.segments.length,
    preparedChars: plan.segments.reduce((sum, segment) => sum + segment.text.length, 0),
  };
}

function actionOf(cell: HarnessCell): SpeechAction {
  return {
    id: cell.cellId,
    type: 'speech',
    text: lineOf(cell.lineId).text,
    ...(cell.control === 'speed' ? { speed: cell.value } : {}),
  };
}

export interface DryRunCellResult {
  cell: HarnessCell;
  request: CapturedRequest;
  /** Requests the cell attempted (must be exactly 1: the first is refused). */
  requestCount: number;
  plannedProvenance: Record<string, unknown>;
}

export async function dryRunCell(
  cell: HarnessCell,
  route: HarnessRoute,
  config: SpeechConfig,
): Promise<DryRunCellResult> {
  const prepared = await prepareCell(cell, route, config, 'dry-run');
  if (route.code === 'R8' && !prepared.profile.governed) {
    throw new HarnessRefusal(
      'r8-not-governed',
      `R8 ${cell.cellId}: the governed profile did not apply (scope, dated model, or capability row)`,
    );
  }
  return withDryRunFetch(async (captures) => {
    try {
      await synthesizeNarration({
        action: actionOf(cell),
        stageId: null,
        plan: prepared.plan,
        profile: prepared.profile,
        config,
        reason: 'preview',
        entry: 'preview',
        persist: { kind: 'none' },
        recordUsage: false,
        transientAttempts: 1,
        routeId: route.teachingRoute?.routeId ?? null,
      });
    } catch (error) {
      if (!(error instanceof DryRunCaptured)) throw error;
    }
    const first = captures[0];
    if (!first) {
      throw new HarnessRefusal('no-request', `${cell.cellId}: the adapter made no request`);
    }
    return {
      cell,
      request: first,
      requestCount: captures.length,
      plannedProvenance: plannedProvenance(prepared),
    };
  });
}

// ==================== Live run (COSTS MONEY) ====================

export interface LiveAuthorization {
  capUsd: number;
  ownerYes: string;
  runRow: (typeof OWNER_BATCH_RUN_ROWS)[number];
}

const OWNER_YES = /^(\d{4}-\d{2}-\d{2}) (a-DG3-[12])$/u;

/**
 * Refuses before any request unless the flags name an owner-approved owner-batch run row
 * and a positive cap, and the plan is fully priced and its pessimistic estimate (plus any
 * earlier spend in the ledger) fits under the cap.
 */
export function authorizeLiveRun(input: {
  capUsd: number | undefined;
  ownerYes: string | undefined;
  phase: HarnessPhase;
  plan: HarnessPlan;
  routes: readonly HarnessRoute[];
  ledgerSpentUsd: number;
}): LiveAuthorization {
  if (input.capUsd === undefined || !Number.isFinite(input.capUsd) || input.capUsd <= 0) {
    throw new HarnessRefusal('no-cap', '--run needs --cap-usd <n> greater than 0');
  }
  const match = input.ownerYes?.trim().match(OWNER_YES);
  if (!match) {
    throw new HarnessRefusal(
      'no-owner-yes',
      '--run needs --owner-yes "<YYYY-MM-DD> a-DG3-1|a-DG3-2": the owner-batch run row the owner approved',
    );
  }
  const runRow = match[2] as LiveAuthorization['runRow'];
  if ((runRow === 'a-DG3-1') !== (input.phase === 'A')) {
    throw new HarnessRefusal(
      'row-phase-mismatch',
      `${runRow} does not approve phase ${input.phase}`,
    );
  }
  const estimate = estimatePlanCost(input.plan, input.routes);
  if (estimate.unpriced.length > 0) {
    throw new HarnessRefusal(
      'no-cost-basis',
      `no cost basis for ${estimate.unpriced.join(', ')} (owner item c-DG3-5)`,
    );
  }
  if (input.ledgerSpentUsd + estimate.highUsd > input.capUsd) {
    throw new HarnessRefusal(
      'over-cap',
      `pessimistic estimate $${estimate.highUsd.toFixed(2)} + ledger $${input.ledgerSpentUsd.toFixed(2)} exceeds the cap $${input.capUsd}`,
    );
  }
  return { capUsd: input.capUsd, ownerYes: input.ownerYes!.trim(), runRow };
}

/**
 * Live only: every route's provider must have a server key and not be disabled. Messages
 * name the env var, never a value. Runs after authorization and before any request.
 */
export function preflightLiveKeys(routes: readonly HarnessRoute[]): void {
  for (const route of routes) {
    if (route.teachingRoute) {
      const status = routedProviderStatus(route.providerId);
      if (status.status !== 'ok') {
        throw new HarnessRefusal(
          'missing-key',
          routedProviderUnavailableMessage(route.teachingRoute, status.status),
        );
      }
    } else if (!serverGovernedCredentials(route.providerId).available) {
      throw new HarnessRefusal(
        'missing-key',
        `${route.code} (${route.providerId}): the provider is disabled or has no server key`,
      );
    }
  }
}

interface LedgerRow {
  t: string;
  runId: string;
  cellId: string;
  providerId: string;
  chars: number;
  estUsd: number;
  status: string;
}

export function ledgerSpentUsd(ledgerPath: string): number {
  if (!existsSync(ledgerPath)) return 0;
  return readFileSync(ledgerPath, 'utf8')
    .split('\n')
    .filter((row) => row.trim())
    .map((row) => JSON.parse(row) as LedgerRow)
    .filter((row) => row.status === 'ok' || row.status === 'error')
    .reduce((sum, row) => sum + row.estUsd, 0);
}

async function liveCell(
  cell: HarnessCell,
  route: HarnessRoute,
  config: SpeechConfig,
  runId: string,
  dir: string,
): Promise<{ estUsd: number; status: 'ok' | 'error' }> {
  const estUsd = estimateCellCost(route.providerId, cell)!.highUsd;
  const startedAt = new Date().toISOString();
  const started = Date.now();
  let status: 'ok' | 'error' = 'ok';
  let provenance: SpeechAudioProvenance | undefined;
  let durationSeconds: number | null = null;
  let error: string | undefined;
  let prepared: PreparedNarration | null = null;
  try {
    prepared = await prepareCell(cell, route, config, 'live');
    const outcome = await synthesizeNarration({
      action: actionOf(cell),
      stageId: null,
      plan: prepared.plan,
      profile: prepared.profile,
      config,
      reason: 'preview',
      entry: 'preview',
      persist: { kind: 'none' },
      recordUsage: false,
      transientAttempts: 2,
      routeId: route.teachingRoute?.routeId ?? null,
    });
    if (outcome.audio) {
      writeFileSync(
        join(dir, 'clips', `${cell.cellId}.${outcome.audio.format}`),
        outcome.audio.bytes,
      );
      durationSeconds = outcome.audio.durationSeconds;
    }
    provenance = outcome.provenance;
    if (outcome.outcome === 'failed') {
      status = 'error';
      error = loggableErrorMessage(outcome.error?.message ?? 'failed');
    }
  } catch (caught) {
    status = 'error';
    error = loggableErrorMessage(caught instanceof Error ? caught.message : String(caught));
  }
  writeFileSync(
    join(dir, 'meta', `${cell.cellId}.json`),
    `${JSON.stringify(
      {
        route: route.code,
        providerId: route.providerId,
        modelId: route.modelId,
        voice: route.voice,
        endpoint: route.endpoint,
        language: route.language,
        control: cell.control,
        value: cell.value,
        take: cell.take,
        lineId: cell.lineId,
        mode: cell.mode,
        chars: cell.chars,
        planPath: prepared?.plan.path ?? null,
        preparedChars: prepared
          ? prepared.plan.segments.reduce((sum, segment) => sum + segment.text.length, 0)
          : null,
        durationSeconds,
        ...(error ? { error } : {}),
        startedAt,
        latencyMs: Date.now() - started,
        provenance: provenance ?? null,
      },
      null,
      2,
    )}\n`,
  );
  appendFileSync(
    join(dir, 'ledger.jsonl'),
    `${JSON.stringify({ t: new Date().toISOString(), runId, cellId: cell.cellId, providerId: route.providerId, chars: cell.chars, estUsd, status } satisfies LedgerRow)}\n`,
  );
  return { estUsd, status };
}

// ==================== Blind kit (prep §2.3, §4.1) ====================

export interface BlindPairInput {
  /** Stable key, e.g. `R2-M1a-t1`. */
  key: string;
  plainClip: string;
  mappedClip: string;
  answer: Record<string, unknown>;
}

export interface BlindKit {
  indexHtml: string;
  scoreSheetCsv: string;
  /** Facilitator only; never referenced from `indexHtml`. */
  answerKey: Array<{
    pair: string;
    a: 'plain' | 'mapped';
    b: 'plain' | 'mapped';
    key: string;
    answer: Record<string, unknown>;
  }>;
  /** Copy instructions: the blind names hide which clip is which. */
  files: Array<{ from: string; to: string }>;
}

/** mulberry32: a small deterministic PRNG for seeded shuffles. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Blind A/B kit: seeded pair order and sides; labels `P01…`. Used by Phase B sessions only. */
export function buildBlindKit(pairs: readonly BlindPairInput[], seed: number): BlindKit {
  const random = mulberry32(seed);
  const order = pairs.map((pair) => pair);
  for (let i = order.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  const answerKey: BlindKit['answerKey'] = [];
  const files: BlindKit['files'] = [];
  const rows: string[] = [];
  order.forEach((pair, index) => {
    const label = `P${String(index + 1).padStart(2, '0')}`;
    const plainFirst = random() < 0.5;
    const a = plainFirst ? pair.plainClip : pair.mappedClip;
    const b = plainFirst ? pair.mappedClip : pair.plainClip;
    const ext = (clip: string) => clip.slice(clip.lastIndexOf('.'));
    files.push({ from: a, to: `${label}-A${ext(a)}` }, { from: b, to: `${label}-B${ext(b)}` });
    answerKey.push({
      pair: label,
      a: plainFirst ? 'plain' : 'mapped',
      b: plainFirst ? 'mapped' : 'plain',
      key: pair.key,
      answer: pair.answer,
    });
    rows.push(
      `<section><h2>${label}</h2><p>A <audio controls src="${label}-A${ext(a)}"></audio></p><p>B <audio controls src="${label}-B${ext(b)}"></audio></p></section>`,
    );
  });
  const indexHtml = `<!doctype html>\n<html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>DG3 listening</title></head><body>\n${rows.join('\n')}\n</body></html>\n`;
  const header =
    'reviewer,session,pair,q1_more_mode,q2_same_speaker,q3_intelligible,q4_register,q5_heard_cue,q6_values_heard,q7_lesson_ok,notes';
  const scoreSheetCsv = `${[header, ...answerKey.map((entry) => `,,${entry.pair},,,,,,,,`)].join('\n')}\n`;
  return { indexHtml, scoreSheetCsv, answerKey, files };
}

// ==================== CLI ====================

export interface HarnessArgs {
  phase: HarnessPhase;
  routes: HarnessRouteCode[];
  set: HarnessSet;
  takes: number;
  speeds: number[];
  run: boolean;
  capUsd?: number;
  ownerYes?: string;
  evidencePath?: string;
  runId?: string;
  outRoot?: string;
}

export const HARNESS_USAGE = [
  'Usage (from the OpenMAIC root):',
  '  npm exec -- tsx --tsconfig tsconfig.json scripts/gtp/dg3-voice-route-harness.ts \\',
  '    --phase A --routes R1,R2,R3,R4,R5,R6 --set all|modes|formula|register|en --takes 2 \\',
  '    [--speeds 1,0.85,1.15] [--evidence ev01.json] [--run-id ID] [--out-root DIR] \\',
  '    [--dry-run | --run --cap-usd <n> --owner-yes "<YYYY-MM-DD> a-DG3-1"]',
  'Dry run (default) makes no network call and costs nothing.',
  '--run CALLS PAID TTS PROVIDERS. It needs the owner yes for that owner-batch row, a cap,',
  'and keys in the server env (tsx --env-file=.env.local); it aborts at 90% of the cap.',
].join('\n');

function takeValue(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new HarnessRefusal('bad-args', `${flag} needs a value`);
  }
  return value;
}

export function parseHarnessArgs(argv: readonly string[]): HarnessArgs {
  const args: HarnessArgs = {
    phase: 'A',
    routes: ['R1', 'R2', 'R3', 'R4', 'R5', 'R6'],
    set: 'all',
    takes: 2,
    speeds: [1],
    run: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]!;
    switch (flag) {
      case '--phase': {
        const value = takeValue(argv, i++, flag);
        if (value !== 'A' && value !== 'B') throw new HarnessRefusal('bad-args', '--phase A|B');
        args.phase = value;
        break;
      }
      case '--routes': {
        const codes = takeValue(argv, i++, flag)
          .split(',')
          .map((code) => code.trim().toUpperCase());
        for (const code of codes) {
          if (!(ALL_ROUTE_CODES as readonly string[]).includes(code)) {
            throw new HarnessRefusal('bad-args', `unknown route ${code}`);
          }
        }
        args.routes = codes as HarnessRouteCode[];
        break;
      }
      case '--set': {
        const value = takeValue(argv, i++, flag);
        if (!['all', 'modes', 'formula', 'register', 'en'].includes(value)) {
          throw new HarnessRefusal('bad-args', '--set all|modes|formula|register|en');
        }
        args.set = value as HarnessSet;
        break;
      }
      case '--takes':
        args.takes = Number(takeValue(argv, i++, flag));
        break;
      case '--speeds': {
        const speeds = takeValue(argv, i++, flag)
          .split(',')
          .map((value) => Number(value.trim()));
        if (speeds.some((value) => !Number.isFinite(value) || value <= 0)) {
          throw new HarnessRefusal('bad-args', '--speeds takes positive numbers');
        }
        args.speeds = speeds;
        break;
      }
      case '--dry-run':
        args.run = false;
        break;
      case '--run':
        args.run = true;
        break;
      case '--cap-usd':
        args.capUsd = Number(takeValue(argv, i++, flag));
        break;
      case '--owner-yes':
        args.ownerYes = takeValue(argv, i++, flag);
        break;
      case '--evidence':
        args.evidencePath = takeValue(argv, i++, flag);
        break;
      case '--run-id': {
        const value = takeValue(argv, i++, flag);
        if (!/^[A-Za-z0-9._-]+$/u.test(value)) throw new HarnessRefusal('bad-args', 'bad --run-id');
        args.runId = value;
        break;
      }
      case '--out-root':
        args.outRoot = takeValue(argv, i++, flag);
        break;
      default:
        throw new HarnessRefusal('bad-args', `unknown flag ${flag}`);
    }
  }
  return args;
}

export interface HarnessIo {
  log: (line: string) => void;
  error: (line: string) => void;
  now?: () => Date;
}

/**
 * The CLI body: returns the exit code. 0 = done, 1 = bad input or refusal, 3 = live run
 * aborted at 90% of the cap. Every refusal happens before any provider request.
 */
export async function runHarnessCli(
  argv: readonly string[],
  io: HarnessIo = { log: console.log, error: console.error },
): Promise<number> {
  try {
    const args = parseHarnessArgs(argv);
    const evidence = args.evidencePath
      ? parseHarnessEvidence(readFileSync(resolve(args.evidencePath), 'utf8'))
      : null;
    const routes = resolveHarnessRoutes(args.routes, evidence);
    const config = harnessSpeechConfig(evidence);
    const plan = planHarnessCells({
      phase: args.phase,
      routes,
      set: args.set,
      takes: args.takes,
      speeds: args.speeds,
    });
    const now = (io.now ?? (() => new Date()))();
    const runId =
      args.runId ?? `${args.run ? 'run' : 'dry'}-${now.toISOString().replace(/[:.]/gu, '-')}`;
    const dir = resolve(args.outRoot ?? HARNESS_OUTPUT_ROOT, runId);
    const estimate = estimatePlanCost(plan, routes);

    const ledgerPath = join(dir, 'ledger.jsonl');
    const auth = args.run
      ? authorizeLiveRun({
          capUsd: args.capUsd,
          ownerYes: args.ownerYes,
          phase: args.phase,
          plan,
          routes,
          ledgerSpentUsd: ledgerSpentUsd(ledgerPath),
        })
      : null;
    if (auth) preflightLiveKeys(routes);

    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'plan.json'),
      `${JSON.stringify(
        {
          runId,
          mode: args.run ? 'live' : 'dry-run',
          phase: args.phase,
          scriptSetStatus: plan.scriptSetStatus,
          evidenceEnvironment: evidence?.environment ?? null,
          speechConfig: {
            mode: config.mode,
            subjects: [...config.subjects],
            profileScope: config.profileScope,
          },
          routes: routes.map(({ teachingRoute: _route, ...route }) => route),
          chars: plan.chars,
          estimateUsd: estimate,
          ...(auth ? { capUsd: auth.capUsd, ownerYes: auth.ownerYes } : {}),
          cells: plan.cells,
          skipped: plan.skipped,
        },
        null,
        2,
      )}\n`,
    );
    io.log(
      `${args.run ? 'LIVE (paid)' : 'dry run (no network)'}: ${plan.cells.length} cells, ${plan.skipped.length} skipped, ` +
        `${plan.chars.ar} Arabic + ${plan.chars.en} English characters; estimate $${estimate.lowUsd.toFixed(2)}–$${estimate.highUsd.toFixed(2)} → ${dir}`,
    );

    const byCode = new Map(routes.map((route) => [route.code, route]));
    if (!auth) {
      const lines: string[] = [];
      for (const cell of plan.cells) {
        const result = await dryRunCell(cell, byCode.get(cell.route)!, config);
        lines.push(
          JSON.stringify({
            cellId: cell.cellId,
            requestCount: result.requestCount,
            ...result.request,
            plannedProvenance: result.plannedProvenance,
          }),
        );
      }
      writeFileSync(join(dir, 'payloads.jsonl'), `${lines.join('\n')}\n`);
      return 0;
    }

    mkdirSync(join(dir, 'clips'), { recursive: true });
    mkdirSync(join(dir, 'meta'), { recursive: true });
    let spent = ledgerSpentUsd(ledgerPath);
    for (const cell of plan.cells) {
      const route = byCode.get(cell.route)!;
      const next = estimateCellCost(route.providerId, cell)!.highUsd;
      if (spent + next > auth.capUsd * 0.9) {
        io.error(`aborted at 90% of the cap ($${spent.toFixed(2)} of $${auth.capUsd})`);
        return 3;
      }
      const result = await liveCell(cell, route, config, runId, dir);
      spent += result.estUsd;
    }
    return 0;
  } catch (error) {
    if (error instanceof HarnessRefusal) {
      io.error(`refused (${error.code}): ${error.message}`);
      io.error(HARNESS_USAGE);
      return 1;
    }
    throw error;
  }
}
