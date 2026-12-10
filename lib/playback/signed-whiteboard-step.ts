'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ActivityAction, PauseAction } from '@openmaic/dsl';
import {
  isWhiteboardRuntimeDigest,
  WHITEBOARD_EPISODE_CAPABILITY,
  WHITEBOARD_SENTENCE_HOLD_CAPABILITY,
  whiteboardRuntimeCapability,
} from '@/lib/delivery/whiteboard-episode-capability';
import { readGrantLearnerKeyCookie } from '@/lib/persistence/grant-session';
import type { Scene } from '@/lib/types/stage';
import {
  decodeWhiteboardRasterBytes,
  parseWhiteboardHostMessage,
  WHITEBOARD_BRIDGE_CHANNEL,
  WHITEBOARD_BRIDGE_VERSION,
  type WhiteboardBridgeRaster,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import { whiteboardRasterSignature } from '@/packages/@openmaic/whiteboard-runtime/src/ext/image';
import { CLIENT_CAPABILITIES_HEADER, TE_WEB_DOCUMENT_CAPABILITIES } from './attempt-hold';
import {
  validateWhiteboardWebRun,
  type WhiteboardWebAudio,
  type WhiteboardWebNarrationRun,
  type WhiteboardWebRuntimeArtifact,
} from './whiteboard-episode-bridge';

type WhiteboardScene = Extract<Scene, { type: 'whiteboard-episode' }>;

interface SignedWhiteboardStep {
  scene: WhiteboardScene;
  run: WhiteboardWebNarrationRun;
  rasters?: WhiteboardBridgeRaster[];
  position?: {
    lastVisibleSentenceId: string;
    cursorVersion: number;
    versionId: string;
  };
  activeHold?: SignedWhiteboardHold;
}

type SignedWhiteboardHold =
  | { kind: 'pause'; action: PauseAction }
  | {
      kind: 'activity';
      action: ActivityAction;
      widgetInput?: { stepId: string; widgetId: string; opIndex: number };
    };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const SIGNED_AUDIO_PATH =
  /^\/api\/classroom-media\/([a-zA-Z0-9_-]+)\/audio\/tts-[a-zA-Z0-9_-]+\.(?:wav|mp3)\?wbAudio=[a-zA-Z0-9_-]+\.[a-f0-9]{64}$/;

function signedAudioStage(url: unknown): string | undefined {
  return typeof url === 'string' && url.length <= 4600
    ? SIGNED_AUDIO_PATH.exec(url)?.[1]
    : undefined;
}

async function verifyRaster(raster: WhiteboardBridgeRaster): Promise<boolean> {
  const bytes = decodeWhiteboardRasterBytes(raster);
  if (!whiteboardRasterSignature(raster.mime, bytes)) return false;
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const actual = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  return actual === raster.sha256;
}

async function parseSignedWhiteboardStep(
  input: unknown,
  stageId: string,
  sceneId: string,
): Promise<SignedWhiteboardStep | null> {
  if (
    !isObject(input) ||
    input.id !== sceneId ||
    input.stageId !== stageId ||
    input.type !== 'whiteboard-episode' ||
    typeof input.title !== 'string' ||
    typeof input.order !== 'number' ||
    !isObject(input.content)
  )
    return null;

  const { content } = input;
  const { program, narration, rasters } = content;
  if (
    content.type !== 'whiteboard-episode' ||
    content.formatVersion !== 1 ||
    content.unavailable !== undefined ||
    !isObject(program) ||
    !isObject(narration) ||
    typeof narration.audioUrl !== 'string' ||
    signedAudioStage(narration.audioUrl) !== stageId ||
    typeof narration.stepId !== 'string' ||
    !Array.isArray(narration.sentences) ||
    !isObject(narration.timeline) ||
    narration.timeline.formatVersion !== 1 ||
    narration.timeline.episodeId !== program.episodeId
  )
    return null;

  const loaded = parseWhiteboardHostMessage({
    channel: WHITEBOARD_BRIDGE_CHANNEL,
    v: WHITEBOARD_BRIDGE_VERSION,
    kind: 'load',
    episodes: [
      {
        episodeId: program.episodeId,
        program,
        timeline: narration.timeline,
        ...(rasters !== undefined ? { rasters } : {}),
      },
    ],
  });
  const episode = loaded?.kind === 'load' ? loaded.episodes[0] : undefined;
  const timeline = episode?.timeline;
  const step = episode?.program.steps.at(-1);
  if (
    !episode ||
    !timeline ||
    step?.id !== narration.stepId ||
    (narration.lastVisibleSentenceId === undefined
      ? narration.sentences.length !== step.sentences.length
      : narration.lastVisibleSentenceId !== step.sentences.at(-1)?.id)
  )
    return null;

  const windows: WhiteboardWebNarrationRun['windows'][number][] = [];
  for (const window of narration.sentences as unknown[]) {
    if (
      !isObject(window) ||
      typeof window.sentenceId !== 'string' ||
      typeof window.startMs !== 'number' ||
      typeof window.endMs !== 'number'
    )
      return null;
    const { sentenceId, startMs, endMs } = window;
    windows.push({ sentenceId, startMs, endMs });
  }
  if (windows.at(-1)?.endMs !== narration.durationMs) return null;

  const run = {
    audioId: narration.audioUrl,
    stepId: step.id,
    timeline,
    windows,
    canFinish: false,
    ...(narration.lastVisibleSentenceId !== undefined && {
      startSentenceId: windows[0]?.sentenceId,
    }),
  };
  if (!validateWhiteboardWebRun(episode, run)) return null;
  if (episode.rasters && !(await Promise.all(episode.rasters.map(verifyRaster))).every(Boolean))
    return null;

  let position: SignedWhiteboardStep['position'];
  let activeHold: SignedWhiteboardHold | undefined;
  if (typeof narration.lastVisibleSentenceId === 'string') {
    if (
      typeof narration.cursorVersion !== 'number' ||
      !Number.isSafeInteger(narration.cursorVersion) ||
      narration.cursorVersion < 0 ||
      typeof narration.versionId !== 'string' ||
      !narration.versionId
    )
      return null;
    position = {
      lastVisibleSentenceId: narration.lastVisibleSentenceId,
      cursorVersion: narration.cursorVersion,
      versionId: narration.versionId,
    };
    if (narration.activeHold !== undefined) {
      const hold = narration.activeHold;
      if (
        !isObject(hold) ||
        !isObject(hold.action) ||
        typeof hold.action.id !== 'string' ||
        !hold.action.id
      )
        return null;
      const { action } = hold;
      if (
        hold.kind === 'pause' &&
        action.type === 'pause' &&
        (action.resume === 'learner' || action.resume === 'auto')
      ) {
        activeHold = { kind: 'pause', action: action as unknown as PauseAction };
      } else if (
        hold.kind === 'activity' &&
        action.type === 'activity' &&
        typeof action.prompt === 'string' &&
        typeof action.inputType === 'string' &&
        typeof action.pattern === 'string' &&
        typeof action.evaluation === 'string' &&
        !('key' in action) &&
        !('help' in action)
      ) {
        const widget = hold.widgetInput;
        let widgetInput: Extract<SignedWhiteboardHold, { kind: 'activity' }>['widgetInput'];
        if (widget !== undefined) {
          if (
            !isObject(widget) ||
            typeof widget.stepId !== 'string' ||
            typeof widget.widgetId !== 'string' ||
            typeof widget.opIndex !== 'number' ||
            !Number.isSafeInteger(widget.opIndex) ||
            widget.opIndex < 0
          )
            return null;
          const op = episode.program.steps.find(({ id }) => id === widget.stepId)?.ops[
            widget.opIndex
          ];
          if (op?.op !== 'widget' || op.id !== widget.widgetId || action.inputType !== 'numeric')
            return null;
          widgetInput = {
            stepId: widget.stepId,
            widgetId: widget.widgetId,
            opIndex: widget.opIndex,
          };
        }
        activeHold = { kind: 'activity', action: action as unknown as ActivityAction, widgetInput };
      } else return null;
    }
  }

  // Keep the authorized program local to playback. Never persist it or route it through
  // ordinary Speech playback, which uses the authored media pool and legacy fallback.
  const scene: WhiteboardScene = {
    id: sceneId,
    stageId,
    type: 'whiteboard-episode',
    title: input.title,
    order: input.order,
    content: {
      type: 'whiteboard-episode',
      formatVersion: 1,
      program: episode.program as WhiteboardScene['content']['program'],
    },
    actions: [],
  };
  return {
    scene,
    run,
    position,
    activeHold,
    ...(episode.rasters !== undefined ? { rasters: episode.rasters } : {}),
  };
}

const RUNTIME_DIGEST_HEADER = 'x-kafuo-whiteboard-runtime-sha256';

/** Load the same canonical, content-free artifact used by the server for compatibility. */
export function useSignedWhiteboardRuntime(stageId: string, learnerKey: string | null) {
  const partition = learnerKey && JSON.stringify([stageId, learnerKey]);
  const [loaded, setLoaded] = useState<{
    partition: string;
    artifact: WhiteboardWebRuntimeArtifact;
  } | null>(null);
  useEffect(() => {
    const cookie = readGrantLearnerKeyCookie();
    if (!partition || cookie !== learnerKey) return;
    const request = new AbortController();
    void (async () => {
      try {
        const response = await fetch(
          `/api/teaching-packages/whiteboard-runtime/${encodeURIComponent(stageId)}`,
          {
            headers: { 'x-learner-key': cookie },
            credentials: 'same-origin',
            cache: 'no-store',
            redirect: 'error',
            signal: request.signal,
          },
        );
        const sha256 = response.headers.get(RUNTIME_DIGEST_HEADER);
        if (!response.ok || !isWhiteboardRuntimeDigest(sha256)) return;
        const html = await response.text();
        if (!request.signal.aborted && cookie === readGrantLearnerKeyCookie()) {
          setLoaded({ partition, artifact: { html, sha256 } });
        }
      } catch {
        // The existing unavailable state covers refused or interrupted reads.
      }
    })();
    return () => request.abort();
  }, [learnerKey, partition, stageId]);
  return loaded?.partition === partition ? loaded.artifact : undefined;
}

/** Refresh only via the signed per-scene read. A departed or superseded request cannot attach. */
export function useSignedWhiteboardStep(
  artifact: WhiteboardWebRuntimeArtifact | undefined,
  stageId: string,
  sceneId: string,
  learnerKey: string | null,
) {
  const partition =
    artifact &&
    learnerKey &&
    sceneId &&
    JSON.stringify([stageId, sceneId, learnerKey, artifact.sha256]);
  const digest = artifact?.sha256;
  const [loaded, setLoaded] = useState<{
    partition: string;
    body: string;
    delivery: SignedWhiteboardStep | null;
  } | null>(null);
  const [selection, setSelection] = useState(partition);
  const reload = useRef<(() => Promise<SignedWhiteboardStep | null>) | null>(null);
  const recheck = useCallback(() => reload.current?.(), []);
  if (selection !== partition) {
    setSelection(partition);
    // Returning to a previously selected scene still requires a new signed read.
    setLoaded(null);
  }
  useEffect(() => {
    if (!partition || !digest) return;
    const cookie = readGrantLearnerKeyCookie();
    if (!cookie || cookie !== learnerKey) return;
    let active: AbortController | undefined;
    const load = async (): Promise<SignedWhiteboardStep | null> => {
      active?.abort();
      if (cookie !== readGrantLearnerKeyCookie()) {
        setLoaded(null);
        return null;
      }
      const request = new AbortController();
      active = request;
      const route = `/api/persistence/documents/${encodeURIComponent(stageId)}/scenes/${encodeURIComponent(sceneId)}`;
      let body = '';
      let delivery: SignedWhiteboardStep | null = null;
      try {
        const response = await fetch(route, {
          headers: {
            'x-learner-key': cookie,
            [CLIENT_CAPABILITIES_HEADER]: [
              TE_WEB_DOCUMENT_CAPABILITIES,
              WHITEBOARD_EPISODE_CAPABILITY,
              WHITEBOARD_SENTENCE_HOLD_CAPABILITY,
              whiteboardRuntimeCapability(digest),
            ].join(','),
          },
          credentials: 'same-origin',
          cache: 'no-store',
          redirect: 'error',
          signal: request.signal,
        });
        if (response.ok) {
          body = await response.text();
          delivery = await parseSignedWhiteboardStep(JSON.parse(body), stageId, sceneId);
        }
      } catch {
        // A missing or malformed signed read cannot produce playable media.
      }
      if (request.signal.aborted) return null;
      if (cookie !== readGrantLearnerKeyCookie()) {
        setLoaded(null);
        return null;
      }
      setLoaded((previous) =>
        previous?.partition === partition && previous.body === body
          ? previous
          : { partition, body, delivery },
      );
      return delivery;
    };
    reload.current = load;
    void load();
    window.addEventListener('focus', load);
    return () => {
      reload.current = null;
      window.removeEventListener('focus', load);
      active?.abort();
    };
  }, [partition, digest, learnerKey, sceneId, stageId]);
  return {
    delivery: loaded && loaded.partition === partition ? loaded.delivery : null,
    recheck,
  };
}

/** Keep signed media out of the shared asset pool and its legacy URL fallback. */
export function createSignedStepAudio() {
  return createProtectedWhiteboardAudio((url) => signedAudioStage(url) !== undefined);
}

/** Distinct from signed learner clips. Revalidate against the exact comparison grant at media GET. */
export function comparisonWhiteboardAudioStage(url: string): string | undefined {
  return /^\/api\/classroom-media\/([A-Za-z0-9_-]{1,200})\/audio\/tts-[A-Za-z0-9_-]+\.(?:wav|mp3)$/.exec(
    url,
  )?.[1];
}

export function createComparisonWhiteboardAudio() {
  return createProtectedWhiteboardAudio((url) => comparisonWhiteboardAudioStage(url) !== undefined);
}

function createProtectedWhiteboardAudio(validUrl: (url: string) => boolean) {
  let media: HTMLAudioElement | undefined;
  let ended: (() => void) | undefined;
  let rate = 1;
  let volume = 1;
  let muted = false;
  const audio = {
    async play(url: string) {
      audio.stop();
      if (!validUrl(url)) return false;
      const next = new Audio();
      media = next;
      const onEnded = ended;
      next.onended = () => {
        if (media === next) onEnded?.();
      };
      next.src = url;
      next.playbackRate = rate;
      next.volume = volume;
      next.muted = muted;
      try {
        await next.play();
        return media === next;
      } catch {
        if (media === next) audio.stop();
        return false;
      }
    },
    onEnded(callback: () => void) {
      ended = callback;
    },
    seek(timeMs: number) {
      if (!media) return false;
      media.currentTime = timeMs / 1000;
      return true;
    },
    setPlaybackRate(next: number) {
      rate = next;
      if (media) media.playbackRate = next;
    },
    getPlaybackRate: () => rate,
    setMuted(next: boolean) {
      muted = next;
      if (media) media.muted = next;
    },
    setVolume(next: number) {
      volume = next;
      if (media) media.volume = next;
    },
    pause() {
      media?.pause();
    },
    resume() {
      void media?.play().catch(() => {});
    },
    stop() {
      if (!media) return;
      media.onended = null;
      media.pause();
      media.removeAttribute('src');
      media.load();
      media = undefined;
    },
    getCurrentTime: () => (media?.currentTime ?? 0) * 1000,
    isPlaying: () => media !== undefined && !media.paused && !media.ended,
  } satisfies WhiteboardWebAudio & {
    setMuted(value: boolean): void;
    setVolume(value: number): void;
  };
  return audio;
}
