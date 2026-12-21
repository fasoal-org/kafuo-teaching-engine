/**
 * Server-side media and TTS generation for classrooms.
 *
 * Generates image/video files and TTS audio for a classroom,
 * writes them to disk, and returns serving URL mappings.
 */

import { matchesEpisodeAudioDuration } from './speech/episode-alignment';
import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { boardJobActive } from './teaching-package/whiteboard-episode/job-budget';
import { observeMediaCall, type UsageScope } from '@/lib/persistence/generation-usage';
import { promises as fs } from 'fs';
import path from 'path';
import { createLogger } from '@/lib/logger';
import { CLASSROOMS_DIR } from '@/lib/server/classroom-storage';
import { generateImage } from '@/lib/media/image-providers';
import { generateVideo, normalizeVideoOptions } from '@/lib/media/video-providers';
import { DEFAULT_TTS_VOICES, DEFAULT_TTS_MODELS, TTS_PROVIDERS } from '@/lib/audio/constants';
import { IMAGE_PROVIDERS } from '@/lib/media/image-providers';
import { VIDEO_PROVIDERS } from '@/lib/media/video-providers';
import {
  getServerImageProviders,
  getServerVideoProviders,
  getServerTTSProviders,
  resolveImageApiKey,
  resolveImageBaseUrl,
  resolveImageModel,
  resolveVideoApiKey,
  resolveVideoBaseUrl,
  resolveVideoModel,
  resolveTTSApiKey,
  resolveTTSBaseUrl,
  resolveTTSModel,
} from '@/lib/server/provider-config';
import { readSpeechConfig } from '@/lib/server/speech/config';
import {
  assessNarrationAudio,
  loggableErrorMessage,
  handleAudioCheckpointWriteFailure,
  planEpisodeSentenceSegments,
  recordReuse,
  synthesizeEpisodeNarrationRun,
  synthesizeNarration,
  type SynthesisRequest,
} from '@/lib/server/speech/narration-synthesis';
import {
  measureStoredNarrationDurationSeconds,
  writeNarrationAudio,
} from '@/lib/server/speech/narration-audio-store';
import { prepareEpisodeNarration } from '@/lib/server/speech/episode-narration';
import { sha256Hex } from '@/lib/server/speech/delivery-instructions';
import { prepareNarration } from '@/lib/server/speech/prepare';
import { providerCapability } from '@/lib/server/speech/provider-capabilities';
import {
  routedProviderStatus,
  routedProviderUnavailableMessage,
  TeachingTtsRouteInvalidError,
  teachingRouteForStage,
} from '@/lib/server/speech/teaching-route';
import type { SceneOutline } from '@/lib/types/generation';
import type { Scene, Stage } from '@/lib/types/stage';
import { whiteboardEpisodeIssues, type WhiteboardProgram } from '@openmaic/dsl';
import type { SpeechAction } from '@/lib/types/action';
import type { ImageProviderId } from '@/lib/media/types';
import type { VideoProviderId } from '@/lib/media/types';
import type { TTSProviderId } from '@/lib/audio/types';
import { splitLongSpeechActions } from '@/lib/audio/tts-utils';
import { isGeneratedMediaPlaceholder } from '@/lib/media/media-ref';
import { resolveImageSize } from '@/lib/server/image-sizing';
import { screenVisualWithDefaults, type ImageTextPolicy } from '@/lib/server/visual-compliance';
import { applyImagePromptPolicy } from '@/lib/server/visual-compliance/prompt-policy';
import { VOXCPM_AUTO_VOICE_ID, VOXCPM_TTS_PROVIDER_ID } from '@/lib/audio/voxcpm';
import { withMeasuredDuration } from '@/lib/server/teaching-package/development-visual-actions';
import { markNativeNarrationStage } from '@/lib/server/teaching-package/protected-stage-marker';
import {
  createConcurrencyLimiter,
  createStartSpacer,
  mapWithConcurrency,
} from '@/lib/utils/concurrency';

const log = createLogger('ClassroomMedia');

/**
 * The classroom JSON payload is a pre-conversion transport, not a persisted
 * DSL document. `audioUrl` is gone from the `SpeechAction` contract, but the
 * file-based classroom store has no asset registry to allocate from, so the
 * server still hands the client the serving URL beside the derived `audioId`.
 * The app-side reference converter ingests the URL's bytes and rewrites the
 * pair to one allocated asset id when the classroom is first fetched, before
 * the document is persisted client-side; the URL never enters a stored
 * document.
 */
type ServerTransportSpeechAction = SpeechAction & { audioUrl?: string };

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function ensureDir(dir: string) {
  await fs.mkdir(dir, { recursive: true });
}

const DOWNLOAD_TIMEOUT_MS = 120_000; // 2 minutes
const DOWNLOAD_MAX_SIZE = 100 * 1024 * 1024; // 100 MB

async function downloadToBuffer(url: string): Promise<Buffer> {
  const resp = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!resp.ok) throw new Error(`Download failed: ${resp.status} ${resp.statusText}`);
  const contentLength = Number(resp.headers.get('content-length') || 0);
  if (contentLength > DOWNLOAD_MAX_SIZE) {
    throw new Error(`File too large: ${contentLength} bytes (max ${DOWNLOAD_MAX_SIZE})`);
  }
  return Buffer.from(await resp.arrayBuffer());
}

function mediaServingUrl(baseUrl: string, classroomId: string, subPath: string): string {
  return `${baseUrl}/api/classroom-media/${classroomId}/${subPath}`;
}

// ---------------------------------------------------------------------------
// Image / Video generation
// ---------------------------------------------------------------------------

/** Regenerations with a reinforced prompt after a non-approved attempt. */
const MAX_COMPLIANCE_REGENERATIONS = 2;

export interface ClassroomMediaOptions {
  usageScope?: UsageScope;
  /** Embedded-text policy resolved from the Stage's authoritative direction. */
  textPolicy?: ImageTextPolicy;
  /**
   * Governed Teaching Packages never use a video that could not be screened
   * (frame extraction is not available in this runtime → `unresolved`).
   */
  withholdUnscreenedVideo?: boolean;
  /** Test seam; defaults to the deployment's store + vision client. */
  screen?: typeof screenVisualWithDefaults;
}

/**
 * Generate → screen → approve or reject. Only an `approved` visual is written
 * to stage media and mapped; a rejected / unresolved one is never written, and
 * its placeholder stays unmapped so assembly drops the element.
 */
export async function generateMediaForClassroom(
  outlines: SceneOutline[],
  classroomId: string,
  baseUrl: string,
  options: ClassroomMediaOptions = {},
): Promise<Record<string, string>> {
  const screen = options.screen ?? screenVisualWithDefaults;
  const textPolicy = options.textPolicy ?? 'unrestricted';
  const mediaDir = path.join(CLASSROOMS_DIR, classroomId, 'media');
  await ensureDir(mediaDir);

  // Collect all media generation requests from outlines
  const requests = outlines.flatMap((o) => o.mediaGenerations ?? []);
  if (requests.length === 0) return {};
  // Optional generated media adapters cannot cancel a running poll. Whiteboard
  // source figures have already been resolved via the approved manifest.
  if (boardJobActive()) {
    log.warn('WB_OPTIONAL_MEDIA_UNBOUNDED', { count: requests.length });
    return {};
  }

  // Resolve providers, excluding operator force-disabled ones (server
  // precedence, #665 — mirror the TTS listing's disabled flag).
  const imageProviderIds = Object.entries(getServerImageProviders())
    .filter(([, info]) => !info.disabled)
    .map(([id]) => id);
  const videoProviderIds = Object.entries(getServerVideoProviders())
    .filter(([, info]) => !info.disabled)
    .map(([id]) => id);

  const mediaMap: Record<string, string> = {};

  // Separate image and video requests, generate each type sequentially
  // but run the two types in parallel (providers often have limited concurrency).
  const imageRequests = requests.filter((r) => r.type === 'image' && imageProviderIds.length > 0);
  const videoRequests = requests.filter((r) => r.type === 'video' && videoProviderIds.length > 0);

  const generateImages = async () => {
    for (const req of imageRequests) {
      try {
        const providerId = imageProviderIds[0] as ImageProviderId;
        const apiKey = resolveImageApiKey(providerId);
        const providerConfig = IMAGE_PROVIDERS[providerId];
        if (providerConfig?.requiresApiKey && !apiKey) {
          log.warn(`No API key for image provider "${providerId}", skipping ${req.elementId}`);
          continue;
        }
        // No client model here — the server-side `IMAGE_<PREFIX>_MODELS` pin
        // (first entry) is authoritative when set; otherwise fall back to the
        // first catalog model so key-only deployments keep generating. This
        // path is internal (no HTTP response to fail loud with), so the
        // adapter's requireModel must stay a backstop, never the primary
        // failure mode.
        const model = resolveImageModel(providerId) ?? providerConfig?.models?.[0]?.id;

        const usageRequestId = randomUUID();
        let approved: { buf: Buffer; ext: string } | undefined;
        for (let attempt = 0; attempt <= MAX_COMPLIANCE_REGENERATIONS && !approved; attempt += 1) {
          const result = await observeMediaCall(
            {
              scope: options.usageScope,
              stageId: classroomId,
              category: 'production',
              feature: 'package_image',
              provider: providerId,
              model: model ?? null,
              requestId: usageRequestId,
              retry: attempt > 0,
              images: 1,
            },
            () =>
              generateImage(
                { providerId, apiKey, baseUrl: resolveImageBaseUrl(providerId), model },
                resolveImageSize(
                  applyImagePromptPolicy(
                    { prompt: req.prompt, aspectRatio: req.aspectRatio || '16:9' },
                    textPolicy,
                    attempt > 0,
                  ),
                  { providerId, modelId: model },
                ),
              ),
          );

          let buf: Buffer;
          let ext: string;
          if (result.base64) {
            buf = Buffer.from(result.base64, 'base64');
            ext = 'png';
          } else if (result.url) {
            buf = await downloadToBuffer(result.url);
            const urlExt = path.extname(new URL(result.url).pathname).replace('.', '');
            ext = ['png', 'jpg', 'jpeg', 'webp'].includes(urlExt) ? urlExt : 'png';
          } else {
            log.warn(`Image generation returned no data for ${req.elementId}`);
            break;
          }

          const verdict = await screen(buf, {
            origin: 'generated',
            textPolicy,
            mimeType: `image/${ext === 'jpg' ? 'jpeg' : ext}`,
            metadata: { description: req.prompt },
          });
          if (verdict.verdict === 'approved') approved = { buf, ext };
          else
            log.warn(
              `Generated image ${req.elementId} attempt ${attempt + 1} not approved (${verdict.verdict}); bytes discarded`,
            );
        }
        if (!approved) {
          log.warn(`No approved image for ${req.elementId}; its placeholder stays unmapped`);
          continue;
        }

        const filename = `${req.elementId}.${approved.ext}`;
        await fs.writeFile(path.join(mediaDir, filename), approved.buf);
        mediaMap[req.elementId] = mediaServingUrl(baseUrl, classroomId, `media/${filename}`);
        log.info(`Generated image: ${filename}`);
      } catch (err) {
        log.warn(`Image generation failed for ${req.elementId}:`, err);
      }
    }
  };

  const generateVideos = async () => {
    for (const req of videoRequests) {
      try {
        const providerId = videoProviderIds[0] as VideoProviderId;
        const apiKey = resolveVideoApiKey(providerId);
        if (!apiKey) {
          log.warn(`No API key for video provider "${providerId}", skipping ${req.elementId}`);
          continue;
        }
        // No client model here — the server-side `VIDEO_<PREFIX>_MODELS` pin
        // (first entry) is authoritative when set; otherwise fall back to the
        // first catalog model so key-only deployments keep generating. This
        // path is internal (no HTTP response to fail loud with), so the
        // adapter's requireModel must stay a backstop, never the primary
        // failure mode.
        const providerConfig = VIDEO_PROVIDERS[providerId];
        const model = resolveVideoModel(providerId) ?? providerConfig?.models?.[0]?.id;

        const normalized = normalizeVideoOptions(providerId, {
          prompt: req.prompt,
          aspectRatio: (req.aspectRatio as '16:9' | '4:3' | '1:1' | '9:16') || '16:9',
        });

        const result = await observeMediaCall(
          {
            scope: options.usageScope,
            stageId: classroomId,
            category: 'production',
            feature: 'package_video',
            provider: providerId,
            model: model ?? null,
            requestId: randomUUID(),
            retry: false,
          },
          () =>
            generateVideo(
              { providerId, apiKey, baseUrl: resolveVideoBaseUrl(providerId), model },
              normalized,
            ),
        );

        if (options.withholdUnscreenedVideo) {
          // Frame extraction is unavailable here, so the video cannot be
          // screened: `unresolved` → withheld from a governed package.
          log.warn(`Generated video ${req.elementId} withheld: video frames cannot be screened`);
          continue;
        }
        const buf = await downloadToBuffer(result.url);
        const filename = `${req.elementId}.mp4`;
        await fs.writeFile(path.join(mediaDir, filename), buf);
        mediaMap[req.elementId] = mediaServingUrl(baseUrl, classroomId, `media/${filename}`);
        log.info(`Generated video: ${filename}`);
      } catch (err) {
        log.warn(`Video generation failed for ${req.elementId}:`, err);
      }
    }
  };

  await Promise.all([generateImages(), generateVideos()]);

  return mediaMap;
}

// ---------------------------------------------------------------------------
// Placeholder replacement in scene content
// ---------------------------------------------------------------------------

export function replaceMediaPlaceholders(scenes: Scene[], mediaMap: Record<string, string>): void {
  if (Object.keys(mediaMap).length === 0) return;

  for (const scene of scenes) {
    if (scene.type !== 'slide') continue;
    const canvas = (
      scene.content as {
        canvas?: {
          elements?: Array<{ id: string; src?: string; mediaRef?: string; type?: string }>;
        };
      }
    )?.canvas;
    if (!canvas?.elements) continue;

    for (const el of canvas.elements) {
      if (
        el.type === 'video' &&
        typeof el.mediaRef === 'string' &&
        mediaMap[el.mediaRef] &&
        (!el.src || /^gen_vid_[\w-]+$/i.test(el.src))
      ) {
        el.src = mediaMap[el.mediaRef];
        continue;
      }
      if (
        (el.type === 'image' || el.type === 'video') &&
        typeof el.src === 'string' &&
        isGeneratedMediaPlaceholder(el.src) &&
        mediaMap[el.src]
      ) {
        el.src = mediaMap[el.src];
      }
    }
  }
}

// ---------------------------------------------------------------------------
// TTS generation
// ---------------------------------------------------------------------------

/** Per-run narration summary (plan §16.1): counts by outcome, subject and warning code. */
export interface ClassroomTtsSummary {
  generated: number;
  reused: number;
  skipped: number;
  failed: number;
  bySubject: Record<string, number>;
  warningCodes: Record<string, number>;
  /** F4 (g5.v13): real synthesized audio duration in seconds per scene id. */
  sceneDurationsSeconds?: Record<string, number>;
}

/** Stage fields the narration context reads (plan §8.1), plus the frozen configured route. */
export type ClassroomTtsStage = Pick<
  Stage,
  'subjectCode' | 'language' | 'speechReadingMode' | 'ttsRoute'
>;

/**
 * Plan-capped providers (Cartesia) share ONE limiter per Teaching Engine
 * process (tts-provider-routing-admin-config-plan D-8): every build in flight
 * draws on the same account-wide slots, so five parallel builds never send
 * five times the cap. Keyed by provider and cap, so a changed
 * `TTS_CARTESIA_BATCH_CONCURRENCY` (a restart, a test) never reuses a limiter
 * of another size. Live narration stays outside it (the cap is limit − 1).
 */
const processProviderLimiters = new Map<string, ReturnType<typeof createConcurrencyLimiter>>();

export function processProviderLimiter(providerId: string, cap: number | undefined) {
  if (!cap) return null;
  const key = `${providerId}:${cap}`;
  let limiter = processProviderLimiters.get(key);
  if (!limiter) {
    const shared = createConcurrencyLimiter(cap);
    // A slot may be released by another tenant or a slide build.
    limiter = { run: <T>(fn: () => Promise<T>) => shared.run(AsyncLocalStorage.bind(fn)) };
    processProviderLimiters.set(key, limiter);
  }
  return limiter;
}

type EpisodeSentence = {
  step: WhiteboardProgram['steps'][number];
  sentence: WhiteboardProgram['steps'][number]['sentences'][number];
};

/** A run replaces its contiguous speech actions, leaving the intervening holds in place. */
interface EpisodeNarrationRun {
  action: ServerTransportSpeechAction;
  startIndex: number;
  actionCount: number;
  sentences: EpisodeSentence[];
}

function bindEpisodeRuns(scene: Scene, program: WhiteboardProgram): EpisodeNarrationRun[] {
  const authored = program.steps.flatMap((step) =>
    step.sentences.map((sentence) => ({ step, sentence })),
  );
  const actions = scene.actions ?? [];
  if (authored.length === 0 && !actions.some(({ type }) => type === 'speech')) return [];
  if (!actions.some(({ type }) => type === 'speech' || type === 'activity' || type === 'pause')) {
    return [
      {
        action: {
          id: `wb-speech-${sha256Hex(JSON.stringify([scene.id, program.episodeId])).slice(0, 20)}`,
          type: 'speech',
          text: authored.map(({ sentence }) => sentence.text).join(' '),
        },
        startIndex: actions.length,
        actionCount: 0,
        sentences: authored,
      },
    ];
  }
  if (new Set(actions.map(({ id }) => id)).size !== actions.length) {
    throw new Error('episode narration requires unique action ids');
  }

  const runs: EpisodeNarrationRun[] = [];
  let cursor = 0;
  let run: EpisodeNarrationRun | undefined;
  for (const [index, action] of actions.entries()) {
    if (action.type === 'activity' || action.type === 'pause') {
      run = undefined;
      continue;
    }
    if (action.type !== 'speech') continue;
    const first = cursor;
    for (let offset = 0; ; offset += 1) {
      const sentence = authored[cursor]?.sentence;
      if (!sentence?.text || !action.text.startsWith(sentence.text, offset)) {
        throw new Error('episode speech must bind to whole authored sentences in order');
      }
      cursor += 1;
      offset += sentence.text.length;
      if (offset === action.text.length) break;
      if (action.text[offset] !== ' ') {
        throw new Error('episode speech must bind to whole authored sentences in order');
      }
    }
    const sentences = authored.slice(first, cursor);
    if (!run) {
      run = { action: { ...action }, startIndex: index, actionCount: 1, sentences };
      runs.push(run);
      continue;
    }
    if (
      index !== run.startIndex + run.actionCount ||
      (action.speed ?? 1) !== (run.action.speed ?? 1) ||
      action.voice !== run.action.voice
    ) {
      throw new Error(
        'episode narration cannot move intervening actions or change voice within a run',
      );
    }
    run.action.text += ` ${action.text}`;
    run.actionCount += 1;
    run.sentences.push(...sentences);
  }
  if (cursor !== authored.length) {
    throw new Error('episode narration has no speech binding for some authored sentences');
  }
  return runs;
}

function episodeRunProgram(
  program: WhiteboardProgram,
  run: EpisodeNarrationRun,
): WhiteboardProgram {
  const steps: WhiteboardProgram['steps'] = [];
  for (const { step, sentence } of run.sentences) {
    const last = steps.at(-1);
    if (last?.id === step.id) {
      last.sentences.push(sentence);
      last.say += ` ${sentence.text}`;
    } else {
      steps.push({ ...step, say: sentence.text, sentences: [sentence] });
    }
  }
  return { ...program, steps };
}

/** Old audio cannot be kept when a revised episode no longer has a wholly bound run. */
function invalidateEpisodeAudio(scene: Scene): void {
  for (const action of scene.actions ?? []) {
    if (action.type !== 'speech') continue;
    if (action.audioId || (action as ServerTransportSpeechAction).audioUrl) {
      action.audioInvalidated = true;
    }
    delete action.audioId;
    delete (action as ServerTransportSpeechAction).audioUrl;
    delete action.audioProvenance;
  }
}

export async function generateTTSForClassroom(
  scenes: Scene[],
  classroomId: string,
  baseUrl: string,
  options: {
    stage?: ClassroomTtsStage | null;
    usageScope?: import('@/lib/persistence/generation-usage').UsageScope;
    /**
     * GTP DG4-WP6 T1: store each new clip's measured duration as
     * `audioProvenance.measuredDurationMs`. Set only for a development Teaching Model
     * version (`recordsMeasuredSpeechDuration`); absent = today's provenance, unchanged.
     */
    recovery?: import('./teaching-package/whiteboard-episode/recovery').WhiteboardRecovery;
    recordMeasuredDuration?: boolean;
  } = {},
): Promise<ClassroomTtsSummary | void> {
  const audioDir = path.join(CLASSROOMS_DIR, classroomId, 'audio');
  await ensureDir(audioDir);
  if (scenes.some((scene) => scene.content?.type === 'whiteboard-episode')) {
    await markNativeNarrationStage(classroomId);
  }

  // Teaching Engine TTS route (from the Stage's language and subject): when it
  // matches, its provider/model/voice are authoritative and an unavailable
  // routed provider skips TTS — never the first configured provider instead.
  // A configured route frozen on the Stage wins; a malformed one fails closed.
  let route: ReturnType<typeof teachingRouteForStage>;
  try {
    route = teachingRouteForStage(options.stage);
  } catch (error) {
    if (!(error instanceof TeachingTtsRouteInvalidError)) throw error;
    log.warn(`${error.message}; skipping TTS generation`);
    return;
  }
  let providerId: TTSProviderId;
  let modelId: string;
  let voice: string;
  let apiKey: string | undefined;
  let ttsBaseUrl: string | undefined;
  if (route) {
    const status = routedProviderStatus(route.providerId);
    if (status.status !== 'ok') {
      log.warn(
        `${routedProviderUnavailableMessage(route, status.status)}; skipping TTS generation`,
      );
      return;
    }
    providerId = route.providerId;
    modelId = route.modelId;
    voice = route.voiceId;
    apiKey = status.apiKey;
    ttsBaseUrl = status.baseUrl;
  } else {
    // Resolve TTS provider (exclude browser-native-tts and operator force-disabled
    // providers — server precedence, #665).
    const ttsProviderIds = Object.entries(getServerTTSProviders())
      .filter(([id, info]) => id !== 'browser-native-tts' && !info.disabled)
      .map(([id]) => id);
    if (ttsProviderIds.length === 0) {
      log.warn('No server TTS provider configured, skipping TTS generation');
      return;
    }

    providerId = ttsProviderIds[0] as TTSProviderId;
    apiKey = resolveTTSApiKey(providerId);
    const ttsProvider = TTS_PROVIDERS[providerId as keyof typeof TTS_PROVIDERS];
    if (ttsProvider?.requiresApiKey && !apiKey) {
      log.warn(`No API key for TTS provider "${providerId}", skipping TTS generation`);
      return;
    }
    ttsBaseUrl = resolveTTSBaseUrl(providerId) || ttsProvider?.defaultBaseUrl;
    voice = DEFAULT_TTS_VOICES[providerId as keyof typeof DEFAULT_TTS_VOICES] || 'default';
    if (providerId === VOXCPM_TTS_PROVIDER_ID && voice === VOXCPM_AUTO_VOICE_ID) {
      log.warn('VoxCPM Auto Voice requires agent context; skipping server-side TTS generation');
      return;
    }
    // B-1 (approved): operator model pins apply to the batch path too.
    modelId =
      resolveTTSModel(
        providerId,
        DEFAULT_TTS_MODELS[providerId as keyof typeof DEFAULT_TTS_MODELS] || '',
        voice,
      ) || '';
  }
  // One audit line per build (plan D-10): the route and the voice it speaks
  // with. Identifiers only — never a key, base URL or student data.
  const settingKey = route?.routeId === 'configured' ? options.stage?.ttsRoute?.settingKey : null;
  log.info(
    `Narration route ${route?.routeId ?? 'none'}${settingKey ? ` (${settingKey})` : ''}: ${providerId}/${modelId || 'default'}/${voice}`,
  );
  const speechConfig = readSpeechConfig();
  const summary: ClassroomTtsSummary = {
    generated: 0,
    reused: 0,
    skipped: 0,
    failed: 0,
    bySubject: {},
    warningCodes: {},
    sceneDurationsSeconds: {},
  };
  // One asset per Action on the scientific path: no Action splitting there (§13.2).
  const segmentsInOrchestrator =
    speechConfig.mode === 'on' && providerCapability(providerId, modelId) !== null;

  // Every scene is split first, so the pool below sees every speech Action of
  // the package at once; a per-scene pool would still wait at each scene.
  const jobs: Array<
    | {
        sceneId: string;
        speechAction: ServerTransportSpeechAction;
        audioId: string;
      }
    | { episode: Scene; program: WhiteboardProgram }
  > = [];
  for (const scene of scenes) {
    if (scene.content?.type === 'whiteboard-episode') {
      jobs.push({ episode: scene, program: scene.content.program });
      continue;
    }
    if (!scene.actions) continue;

    // Split long speech actions into multiple shorter ones before TTS generation,
    // mirroring the client-side approach. Each sub-action gets its own audio file.
    if (!segmentsInOrchestrator) scene.actions = splitLongSpeechActions(scene.actions, providerId);

    // Use scene order to make audio IDs unique across scenes
    const sceneOrder = scene.order;

    for (const action of scene.actions) {
      if (action.type !== 'speech' || !(action as SpeechAction).text) continue;
      // Server transport emits the derived id plus the serving URL; the
      // client-side converter collapses the pair into one pool asset on
      // first load. Browser generation allocates pool ids directly.
      // B-4: the derived transport id keeps its shape; the FILE is content-addressed.
      jobs.push({
        sceneId: scene.id,
        speechAction: action as ServerTransportSpeechAction,
        audioId: `tts_s${sceneOrder}_${action.id}`,
      });
    }
  }

  // At most TTS_AR_CONCURRENCY (default 6) Actions synthesise at once (SATTS
  // plan §13.2). Start pacing is per provider (Cartesia defaults to 0 ms;
  // other providers keep 1000 ms unless TTS_BATCH_START_GAP_MS overrides all).
  // Each Action keeps its own try/catch, so one failure never sinks the batch;
  // audio files are per-Action and written temp-then-rename.
  const providerGapMs = (id: string) =>
    speechConfig.providerBatchStartGapMs[id] ?? speechConfig.batchStartGapMs;
  const providerSpacers = new Map<string, ReturnType<typeof createStartSpacer>>();
  const providerSpacer = (id: string) => {
    let spacer = providerSpacers.get(id);
    if (!spacer) {
      spacer = createStartSpacer(providerGapMs(id));
      providerSpacers.set(id, spacer);
    }
    return spacer;
  };
  const rateLimitsByProvider = new Map<string, number>();
  // A provider with a plan concurrency limit (Cartesia) gets its own tighter cap,
  // keyed by the provider each Action actually synthesises with and shared by
  // every build in this process (D-8).
  const providerLimiter = (id: string) =>
    processProviderLimiter(id, speechConfig.providerBatchConcurrency[id]);
  const synthesizeWithProviderSlot = (request: SynthesisRequest) => {
    const id = request.profile.providerId;
    const synthesize = async () => {
      await providerSpacer(id).wait();
      return synthesizeNarration({
        ...request,
        onRateLimit: () => rateLimitsByProvider.set(id, (rateLimitsByProvider.get(id) ?? 0) + 1),
      });
    };
    const limiter = providerLimiter(id);
    return limiter ? limiter.run(synthesize) : synthesize();
  };
  const fallback = { providerId, modelId, apiKey, baseUrl: ttsBaseUrl, voice };
  await mapWithConcurrency(
    jobs,
    speechConfig.arConcurrency,
    async function generateNarrationForJob(job) {
      if ('episode' in job) {
        const { episode, program } = job;
        let code = 'WB_AUDIO_PROGRAM_INVALID';
        try {
          if (whiteboardEpisodeIssues(episode.content).length > 0) {
            throw new Error('invalid whiteboard episode for narration synthesis');
          }
          code = 'WB_AUDIO_BINDING_INVALID';
          const runs = bindEpisodeRuns(episode, program);
          if (runs.length === 0) return;
          code = 'WB_AUDIO_PREPARATION_FAILED';
          const prepared = [];
          // Bind and validate every sentence before any provider call.
          for (const run of runs) {
            const sentences = (
              await prepareEpisodeNarration(episodeRunProgram(program, run), {
                stage: options.stage ?? null,
                stageId: classroomId,
                config: speechConfig,
                fallback: {
                  ...fallback,
                  speed: run.action.speed ?? 1,
                  requestSpeed: run.action.speed,
                },
                actionSpeed: run.action.speed,
              })
            ).map(planEpisodeSentenceSegments);
            const blocked = sentences.find((sentence) => sentence.plan.blocking)?.plan.blocking;
            if (blocked) {
              code = blocked.code;
              throw new Error(blocked.code);
            }
            prepared.push({ run, sentences });
          }
          code = 'WB_AUDIO_SYNTHESIS_FAILED';
          const completed = [];
          for (const { run, sentences } of prepared) {
            const audio = await synthesizeEpisodeNarrationRun({
              stageId: classroomId,
              action: run.action,
              sentences,
              config: speechConfig,
              usageScope: options.usageScope,
              recovery: options.recovery,
              synthesizeSentence: synthesizeWithProviderSlot,
            });
            completed.push({ run, audio });
          }
          code = 'WB_AUDIO_WRITE_FAILED';
          const nextActions = [...(episode.actions ?? [])];
          for (const { run, audio } of completed.toReversed()) {
            const ref = await writeNarrationAudio({
              stageId: classroomId,
              actionId: run.action.id,
              bytes: audio.bytes,
              format: audio.format,
              fingerprint: audio.provenance.fingerprint,
            });
            const speechAction: ServerTransportSpeechAction = {
              ...run.action,
              audioId: `tts_s${episode.order}_${run.action.id}`,
              audioUrl: mediaServingUrl(baseUrl, classroomId, ref.subPath),
              audioProvenance: audio.provenance,
            };
            delete speechAction.audioInvalidated;
            nextActions.splice(run.startIndex, run.actionCount, speechAction);
          }
          episode.actions = nextActions;
          for (const { audio } of completed) {
            summary[audio.reused ? 'reused' : 'generated'] += 1;
            const subjectKey = audio.provenance.subjectCode ?? 'general';
            summary.bySubject[subjectKey] = (summary.bySubject[subjectKey] ?? 0) + 1;
            summary.sceneDurationsSeconds![episode.id] =
              (summary.sceneDurationsSeconds![episode.id] ?? 0) +
              (audio.provenance.measuredDurationMs ?? 0) / 1000;
          }
        } catch (error) {
          invalidateEpisodeAudio(episode);
          summary.failed += 1;
          const delivery =
            'Remove delivery directions from the whiteboard episode narration before synthesis.';
          const cue = error instanceof Error && error.message === delivery;
          if (error instanceof Error && error.name === 'AudioConcatError')
            code = 'WB_AUDIO_JOIN_FAILED';
          if (
            error instanceof Error &&
            'code' in error &&
            typeof error.code === 'string' &&
            /^SATTS_E_[A-Z_]+$/.test(error.code)
          )
            code = error.code;
          log.warn('WB_AUDIO_FAILED', {
            code: cue ? 'WB_AUDIO_DELIVERY_CUE' : code,
            attemptId: options.usageScope?.generationAttemptId,
            order: episode.order,
            ...(cue ? { message: delivery } : {}),
          });
        }
        return;
      }
      const { sceneId, speechAction, audioId } = job;
      try {
        const { plan, profile } = await prepareNarration({
          text: speechAction.text,
          stage: options.stage ?? null,
          stageId: classroomId,
          config: speechConfig,
          fallback: {
            providerId,
            modelId,
            apiKey,
            baseUrl: ttsBaseUrl,
            voice,
            speed: speechAction.speed ?? 1,
            requestSpeed: speechAction.speed,
          },
          actionSpeed: speechAction.speed,
        });
        // Skip-if-current (§13.5) only when the scientific flag is not off (DEC-002).
        if (speechConfig.mode !== 'off') {
          const assessment = assessNarrationAudio(speechAction, plan, profile, speechConfig.mode);
          if (assessment.status === 'current' || assessment.status === 'legacy') {
            recordReuse('batch', speechAction, plan, assessment.status);
            if (assessment.status === 'current') {
              summary.reused += 1;
              // GTP V1.1 P6 (RN-30): backfill measuredDurationMs on reused `current` clips
              // (never legacy) from actual stored bytes without calling any TTS provider.
              if (
                options.recordMeasuredDuration &&
                speechAction.audioProvenance &&
                speechAction.audioProvenance.measuredDurationMs === undefined
              ) {
                const seconds = await measureStoredNarrationDurationSeconds({
                  stageId: classroomId,
                  audioUrl: speechAction.audioUrl,
                  audioId: speechAction.audioId,
                  format: speechAction.audioProvenance.responseFormat,
                });
                if (seconds !== null) {
                  speechAction.audioProvenance = withMeasuredDuration(
                    speechAction.audioProvenance,
                    seconds,
                  );
                }
              }
            } else {
              summary.skipped += 1;
            }
            return;
          }
        }
        const part = 'audio:action:' + plan.fingerprint;
        const saved = await options.recovery?.read(part);
        if (saved && speechConfig.mode !== 'off') {
          const { bytes, format, durationSeconds, provenance } = JSON.parse(saved);
          const audio = { bytes: Buffer.from(bytes, 'base64'), format };
          if (
            provenance?.fingerprint === plan.fingerprint &&
            (format === 'mp3' || format === 'wav') &&
            matchesEpisodeAudioDuration(audio, durationSeconds)
          ) {
            const ref = await writeNarrationAudio({
              ...audio,
              stageId: classroomId,
              actionId: speechAction.id,
              fingerprint: plan.fingerprint,
            });
            speechAction.audioId = audioId;
            speechAction.audioUrl = mediaServingUrl(baseUrl, classroomId, ref.subPath);
            speechAction.audioProvenance = provenance;
            summary.reused += 1;
            summary.sceneDurationsSeconds![sceneId] =
              (summary.sceneDurationsSeconds![sceneId] ?? 0) + durationSeconds;
            return;
          }
        }
        // Only real syntheses take a start slot; reused audio never waits.
        const outcome = await synthesizeWithProviderSlot({
          action: speechAction,
          stageId: classroomId,
          plan,
          profile,
          config: speechConfig,
          reason: speechAction.audioId ? 'stale' : 'initial',
          entry: 'batch',
          persist: { kind: 'audio-dir' },
          // B-3 (approved): the batch path records usage.
          recordUsage: true,
          usageScope: options.usageScope,
          // B-2 (approved): bounded retry for 429/5xx/timeout.
          transientAttempts: 2,
          routeId: route?.routeId,
        });
        for (const warning of outcome.warnings) {
          summary.warningCodes[warning.code] = (summary.warningCodes[warning.code] ?? 0) + 1;
        }
        if (outcome.outcome === 'failed' || !outcome.audioRef) {
          summary.failed += 1;
          log.warn(
            `TTS generation failed for action ${speechAction.id}: ${outcome.error?.code ?? 'unknown'}${
              outcome.error ? ` (${loggableErrorMessage(outcome.error.message)})` : ''
            }`,
          );
          return;
        }
        const provenance = options.recordMeasuredDuration
          ? withMeasuredDuration(outcome.provenance, outcome.audio?.durationSeconds)
          : outcome.provenance;
        if (options.recovery && outcome.audio && provenance && speechConfig.mode !== 'off') {
          await options.recovery
            .save(
              part,
              JSON.stringify({
                bytes: Buffer.from(outcome.audio.bytes).toString('base64'),
                format: outcome.audio.format,
                durationSeconds: outcome.audio.durationSeconds,
                provenance,
              }),
            )
            .catch(handleAudioCheckpointWriteFailure);
        }
        summary.generated += 1;
        if (
          typeof outcome.audio?.durationSeconds === 'number' &&
          Number.isFinite(outcome.audio.durationSeconds)
        ) {
          summary.sceneDurationsSeconds![sceneId] =
            (summary.sceneDurationsSeconds![sceneId] ?? 0) + outcome.audio.durationSeconds;
        }
        const subjectKey = plan.subjectCode ?? 'general';
        summary.bySubject[subjectKey] = (summary.bySubject[subjectKey] ?? 0) + 1;
        const subPath = outcome.audioRef.split(`/api/classroom-media/${classroomId}/`)[1]!;
        speechAction.audioId = audioId;
        speechAction.audioUrl = mediaServingUrl(baseUrl, classroomId, subPath);
        speechAction.audioProvenance = provenance;
        log.info(`Generated TTS: ${subPath} (${outcome.audio?.bytes.length ?? 0} bytes)`);
      } catch (err) {
        summary.failed += 1;
        if (options.recovery) log.warn('WB_AUDIO_ACTION_FAILED');
        else log.warn(`TTS generation failed for action ${speechAction.id}:`, err);
      }
    },
  );
  const cartesiaRateLimits = rateLimitsByProvider.get('cartesia-tts') ?? 0;
  if (cartesiaRateLimits > 0) {
    const cap = speechConfig.providerBatchConcurrency['cartesia-tts'] ?? speechConfig.arConcurrency;
    const gapMs = providerGapMs('cartesia-tts');
    log.warn(
      `TTS batch rate limit (HTTP 429): provider=cartesia-tts count=${cartesiaRateLimits} cap=${cap} gapMs=${gapMs}; lower TTS_CARTESIA_BATCH_CONCURRENCY if this repeats`,
    );
  }
  return summary;
}

/**
 * Drop image / video elements whose generated-media placeholder never received
 * an approved mapping (generation failed, or every attempt was rejected /
 * unresolved). An unmapped placeholder must never survive into a persisted
 * Stage — it would render as a permanent skeleton. Returns the removed
 * placeholder ids per scene id.
 */
export function dropUnmappedMediaPlaceholders(scenes: Scene[]): Map<string, string[]> {
  const removed = new Map<string, string[]>();
  for (const scene of scenes) {
    if (scene.type !== 'slide') continue;
    const canvas = (
      scene.content as {
        canvas?: {
          elements?: Array<{ id: string; src?: string; mediaRef?: string; type?: string }>;
        };
      }
    )?.canvas;
    if (!canvas?.elements) continue;
    const dropped: string[] = [];
    canvas.elements = canvas.elements.filter((el) => {
      if (el.type !== 'image' && el.type !== 'video') return true;
      const pending =
        (typeof el.src === 'string' && isGeneratedMediaPlaceholder(el.src)) ||
        (el.type === 'video' && !el.src && typeof el.mediaRef === 'string');
      if (pending) dropped.push(el.src || el.mediaRef || el.id);
      return !pending;
    });
    if (dropped.length > 0) removed.set(scene.id, dropped);
  }
  return removed;
}
