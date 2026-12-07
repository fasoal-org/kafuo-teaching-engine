import { DEFAULT_TTS_MODELS, DEFAULT_TTS_VOICES, TTS_PROVIDERS } from '@/lib/audio/constants';
import { TTSRequestTimeoutError } from '@/lib/audio/tts-providers';
import type { TTSProviderId } from '@/lib/audio/types';
import { BROWSER_NATIVE_TTS_PROVIDER_ID } from '@/lib/audio/provider-enablement';
import type { LegacySpeechAction, SpeechAction } from '@/lib/types/action';
import type { GeneratedAgentConfig, Scene, Stage } from '@/lib/types/stage';
import {
  getServerTTSProviders,
  resolveTTSApiKey,
  resolveTTSBaseUrl,
  resolveTTSModel,
} from '@/lib/server/provider-config';
import { readSpeechConfig } from '@/lib/server/speech/config';
import {
  assessNarrationAudio,
  recordReuse,
  synthesizeNarration,
  type NarrationEntry,
  type NarrationPersistTarget,
} from '@/lib/server/speech/narration-synthesis';
import { measureStoredNarrationDurationSeconds } from '@/lib/server/speech/narration-audio-store';
import { prepareNarration } from '@/lib/server/speech/prepare';
import { governedSubjectFromStore } from '@/lib/server/speech/speech-context';
import { withMeasuredDuration } from '@/lib/server/teaching-package/development-visual-actions';
import {
  routedProviderStatus,
  routedProviderUnavailableMessage,
  TeachingTtsRouteInvalidError,
  teachingRouteForStage,
} from '@/lib/server/speech/teaching-route';
import { createLogger } from '@/lib/logger';

const log = createLogger('SceneTTS');

export interface SceneTtsSummary {
  available: boolean;
  changed: boolean;
  generated: number;
  skipped: number;
  failed: string[];
}

export interface SceneTtsInput {
  scene: Scene;
  force: boolean;
  roster?: readonly GeneratedAgentConfig[] | null;
  signal?: AbortSignal;
  /**
   * The document Stage: subject, language and reading mode for narration
   * (SATTS §7.3), plus its frozen configured route (`ttsRoute`), if any.
   */
  stage?: Pick<Stage, 'subjectCode' | 'language' | 'speechReadingMode' | 'ttsRoute'> | null;
  /**
   * A reviewer's audio repair on a Teaching Package (4 Oct 2026) stores the
   * audio the package build's way. Absent → the agent runtime's defaults.
   */
  persist?: NarrationPersistTarget;
  /** Total attempts for transient provider errors (429/5xx/timeout). Absent → 1. */
  transientAttempts?: number;
  entry?: NarrationEntry;
  /**
   * GT-10: store each new clip's measured duration as `audioProvenance.measuredDurationMs`,
   * exactly as the package build's batch does (`withMeasuredDuration`). Callers set it from
   * `recordsMeasuredSpeechDuration(teachingModel)` (g5.v16 only); absent = today's provenance.
   */
  recordMeasuredDuration?: boolean;
}

function enabledProviderIds(): TTSProviderId[] {
  return Object.entries(getServerTTSProviders())
    .filter(([id, config]) => id !== BROWSER_NATIVE_TTS_PROVIDER_ID && !config.disabled)
    .map(([id]) => id as TTSProviderId);
}

function narratorVoice(roster: SceneTtsInput['roster']) {
  return roster?.find((agent) => agent.role === 'teacher' && agent.voiceConfig)?.voiceConfig;
}

/** Server-configured narration synthesis into the stage's classroom-media path. */
export async function synthesizeSceneNarration(input: SceneTtsInput): Promise<SceneTtsSummary> {
  // Teaching Engine TTS route (from the Stage's language and subject): when it
  // matches, its provider/model/voice override the roster binding, and an
  // unavailable routed provider is reported — never replaced by another one.
  // A configured route frozen on the Stage wins; a malformed one is reported
  // as unavailable, never moved to another voice.
  let route: ReturnType<typeof teachingRouteForStage>;
  try {
    route = teachingRouteForStage(input.stage);
  } catch (error) {
    if (!(error instanceof TeachingTtsRouteInvalidError)) throw error;
    log.warn(error.message);
    return { available: false, changed: false, generated: 0, skipped: 0, failed: [] };
  }
  let providerId: TTSProviderId;
  let apiKey: string | undefined;
  let baseUrl: string | undefined;
  let voice: string;
  let modelId: string;
  if (route) {
    const status = routedProviderStatus(route.providerId);
    if (status.status !== 'ok') {
      log.warn(routedProviderUnavailableMessage(route, status.status));
      return { available: false, changed: false, generated: 0, skipped: 0, failed: [] };
    }
    providerId = route.providerId;
    apiKey = status.apiKey;
    baseUrl = status.baseUrl;
    voice = route.voiceId;
    modelId = route.modelId;
  } else {
    const enabled = enabledProviderIds();
    const bound = narratorVoice(input.roster);
    const picked = (
      bound?.providerId && enabled.includes(bound.providerId as TTSProviderId)
        ? bound.providerId
        : enabled[0]
    ) as TTSProviderId | undefined;
    if (!picked) {
      return { available: false, changed: false, generated: 0, skipped: 0, failed: [] };
    }
    providerId = picked;
    const provider = TTS_PROVIDERS[providerId as keyof typeof TTS_PROVIDERS];
    apiKey = resolveTTSApiKey(providerId);
    if (provider?.requiresApiKey && !apiKey) {
      return { available: false, changed: false, generated: 0, skipped: 0, failed: [] };
    }
    baseUrl = resolveTTSBaseUrl(providerId);
    voice =
      bound?.providerId === providerId && bound.voiceId
        ? bound.voiceId
        : DEFAULT_TTS_VOICES[providerId as keyof typeof DEFAULT_TTS_VOICES] || '';
    modelId =
      resolveTTSModel(
        providerId,
        DEFAULT_TTS_MODELS[providerId as keyof typeof DEFAULT_TTS_MODELS] || '',
        voice,
      ) || '';
  }
  let generated = 0;
  let skipped = 0;
  let backfilled = 0;
  const failed: string[] = [];
  const speechConfig = readSpeechConfig();
  for (const action of input.scene.actions ?? []) {
    if (action.type !== 'speech' || !(action as SpeechAction).text) continue;
    const speech = action as SpeechAction;
    // Today's rule: an Action that already has audio is skipped unless forced.
    // With the scientific flag on, "current" replaces "has audio" (§7.3): legacy
    // audio is still skipped, stale audio is regenerated.
    if (!input.force && speechConfig.mode === 'off' && speech.audioId) {
      skipped += 1;
      continue;
    }
    if (input.signal?.aborted) throw new Error('aborted');
    try {
      const { plan, profile } = await prepareNarration({
        text: speech.text,
        stage: input.stage ?? null,
        stageId: input.scene.stageId,
        config: speechConfig,
        fallback: {
          providerId,
          modelId,
          voice,
          speed: speech.speed ?? 1,
          requestSpeed: speech.speed,
          requestModelId: modelId,
          apiKey,
          baseUrl,
        },
        actionSpeed: speech.speed,
        governedSubjectLookup: governedSubjectFromStore,
      });
      if (!input.force && speechConfig.mode !== 'off') {
        const assessment = assessNarrationAudio(speech, plan, profile, speechConfig.mode);
        if (assessment.status === 'current' || assessment.status === 'legacy') {
          recordReuse('agent', speech, plan, assessment.status);
          if (
            assessment.status === 'current' &&
            input.recordMeasuredDuration &&
            speech.audioProvenance &&
            speech.audioProvenance.measuredDurationMs === undefined
          ) {
            const seconds = await measureStoredNarrationDurationSeconds({
              stageId: input.scene.stageId,
              audioUrl: (speech as LegacySpeechAction).audioUrl,
              audioId: speech.audioId,
              format: speech.audioProvenance.responseFormat,
              ...(input.persist?.kind === 'audio-dir' && input.persist.rootDir
                ? { rootDir: input.persist.rootDir }
                : {}),
            });
            if (seconds !== null) {
              speech.audioProvenance = withMeasuredDuration(speech.audioProvenance, seconds);
              backfilled += 1;
            }
          }
          skipped += 1;
          continue;
        }
      }
      const outcome = await synthesizeNarration({
        action: speech,
        stageId: input.scene.stageId,
        plan,
        profile,
        config: speechConfig,
        reason: input.force ? 'manual' : speech.audioId ? 'stale' : 'initial',
        entry: input.entry ?? 'agent',
        persist: input.persist ?? { kind: 'media' },
        // Usage on the agent path is not an approved off-mode change (DEC-003).
        recordUsage: speechConfig.mode !== 'off',
        ...(input.transientAttempts !== undefined
          ? { transientAttempts: input.transientAttempts }
          : {}),
        signal: input.signal,
        routeId: route?.routeId,
      });
      if (input.signal?.aborted) throw new Error('aborted');
      if (outcome.outcome === 'failed' || !outcome.audioRef) {
        failed.push(action.id);
        continue;
      }
      // The persisted reference is the RELATIVE classroom-media path (the
      // agent runtime has no request origin; relative stays valid on any
      // deployment origin — see classroom-media-bytes.ts). The browser's
      // narration consumers (timeline status/preview, playback, exports)
      // resolve a speech line through the legacy (audioId, audioUrl) pair:
      // `audioId` alone is never resolvable to bytes client-side, while a
      // present `audioUrl` marks the line voiced and is what the audio
      // element / fetch fallback plays. Stamp the same relative path on both.
      speech.audioId = outcome.audioRef;
      (speech as LegacySpeechAction).audioUrl = outcome.audioRef;
      speech.audioProvenance = input.recordMeasuredDuration
        ? withMeasuredDuration(outcome.provenance, outcome.audio?.durationSeconds)
        : outcome.provenance;
      generated += 1;
    } catch (error) {
      if (input.signal?.aborted) throw error;
      // A hung provider must fail the tool call with the retryable timeout
      // error instead of degrading into a per-action failure: the remaining
      // actions would hit the same hung upstream and the session would wedge.
      if (error instanceof TTSRequestTimeoutError) throw error;
      failed.push(action.id);
    }
  }
  return {
    available: true,
    changed: generated > 0 || backfilled > 0,
    generated,
    skipped,
    failed,
  };
}
