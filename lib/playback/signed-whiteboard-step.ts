'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { PAUSE_PURPOSES } from '@openmaic/dsl';
import type { ActivityAction, PauseAction } from '@openmaic/dsl';
import { MAX_PAUSE_MS, optionalThinkingMs } from '@/lib/choreography/pause';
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
  type WhiteboardBridgeEpisode,
  type WhiteboardBridgeRaster,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import { whiteboardRasterSignature } from '@/packages/@openmaic/whiteboard-runtime/src/ext/image';
import { CLIENT_CAPABILITIES_HEADER, TE_WEB_DOCUMENT_CAPABILITIES } from './attempt-hold';
import { createWhiteboardThinkingStop, type WhiteboardThinkingStop } from './thinking-stop';
import { whiteboardReplayMaterial, type WhiteboardReplayMaterial } from './whiteboard-step-replay';
import {
  validateWhiteboardWebRun,
  type WhiteboardWebAudio,
  type WhiteboardWebNarrationRun,
  type WhiteboardWebRuntimeArtifact,
} from './whiteboard-episode-bridge';
import { createWhiteboardReplayAudio, quietOpening } from './whiteboard-replay-audio';

type WhiteboardScene = Extract<Scene, { type: 'whiteboard-episode' }>;

interface SignedWhiteboardStep {
  scene: WhiteboardScene;
  run: WhiteboardWebNarrationRun;
  predecessors: WhiteboardBridgeEpisode[];
  rasters?: WhiteboardBridgeRaster[];
  position?: SignedWhiteboardPosition & { lastVisibleSentenceId: string };
  activeHold?: SignedWhiteboardHold;
  /** The recordings this learner was already given, to hear a step again. */
  replay?: WhiteboardReplayMaterial;
}

type SignedWhiteboardHold =
  | { kind: 'pause'; action: PauseAction; autoPauseRemainingMs: number | null }
  | {
      kind: 'activity';
      action: ActivityAction;
      widgetInput?: { stepId: string; widgetId: string; opIndex: number };
    };

interface SignedWhiteboardPosition {
  cursorVersion: number;
  versionId: string;
}

export interface SignedWhiteboardPause {
  stageId: string;
  sceneId: string;
  position: SignedWhiteboardPosition;
  action: PauseAction;
  autoPauseRemainingMs: number | null;
}

export function signedWhiteboardPauseReached(
  leading: boolean,
  expectedReceipt: string | null,
  audioReceipt: string | null,
  paintReceipt: string | null,
): boolean {
  return (
    leading ||
    (expectedReceipt !== null &&
      audioReceipt === expectedReceipt &&
      paintReceipt === expectedReceipt)
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPauseRemaining(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= MAX_PAUSE_MS
  );
}

function parsePause(
  action: Record<string, unknown>,
  remaining: unknown,
): Extract<SignedWhiteboardHold, { kind: 'pause' }> | null {
  if (
    typeof action.id !== 'string' ||
    !action.id ||
    action.type !== 'pause' ||
    !PAUSE_PURPOSES.some((purpose) => purpose === action.purpose) ||
    (action.resume !== 'learner' && action.resume !== 'auto') ||
    (remaining != null && (action.resume !== 'auto' || !isPauseRemaining(remaining)))
  )
    return null;
  return {
    kind: 'pause',
    action: action as unknown as PauseAction,
    autoPauseRemainingMs: remaining ?? null,
  };
}

export function parseLeadingWhiteboardPause(
  input: unknown,
  stageId: string,
  sceneId: string,
): SignedWhiteboardPause | null {
  if (
    !isObject(input) ||
    input.stageId !== stageId ||
    input.id !== sceneId ||
    input.type !== 'whiteboard-episode' ||
    !isObject(input.content) ||
    input.content.type !== 'whiteboard-episode' ||
    input.content.unavailable !== 'not_yet_supported' ||
    'program' in input.content ||
    'narration' in input.content ||
    'predecessors' in input.content ||
    'rasters' in input.content
  )
    return null;
  const hold = input.content.pauseHold;
  if (
    !isObject(hold) ||
    !isObject(hold.action) ||
    typeof hold.versionId !== 'string' ||
    !hold.versionId ||
    typeof hold.cursorVersion !== 'number' ||
    !Number.isSafeInteger(hold.cursorVersion) ||
    hold.cursorVersion < 1
  )
    return null;
  const pause = parsePause(hold.action, hold.autoPauseRemainingMs);
  return pause
    ? {
        stageId,
        sceneId,
        position: { versionId: hold.versionId, cursorVersion: hold.cursorVersion },
        action: pause.action,
        autoPauseRemainingMs: pause.autoPauseRemainingMs,
      }
    : null;
}

const SIGNED_AUDIO_PATH =
  /^\/api\/classroom-media\/([a-zA-Z0-9_-]+)\/audio\/tts-[a-zA-Z0-9_-]+\.(?:wav|mp3)\?wbAudio=[a-zA-Z0-9_-]+\.[a-f0-9]{64}$/;

function signedAudioStage(url: unknown): string | undefined {
  return typeof url === 'string' && url.length <= 4600
    ? SIGNED_AUDIO_PATH.exec(url)?.[1]
    : undefined;
}

const SIGNED_REPLAY_PATH =
  /^\/api\/classroom-media\/([a-zA-Z0-9_-]+)\/audio\/tts-[a-zA-Z0-9_-]+\.(?:wav|mp3)\?wbReplay=[a-zA-Z0-9_-]+\.[a-f0-9]{64}$/;

function signedReplayStage(url: unknown): string | undefined {
  return typeof url === 'string' && url.length <= 4600
    ? SIGNED_REPLAY_PATH.exec(url)?.[1]
    : undefined;
}

/**
 * Released recordings, each checked like a live one against the delivered board. A list that
 * does not check leaves the lesson as it is and offers no replay.
 */
function parseReleasedRecordings(
  input: unknown,
  stageId: string,
  episode: WhiteboardBridgeEpisode,
): WhiteboardReplayMaterial | undefined {
  if (!isObject(input) || !Array.isArray(input.clips) || !Array.isArray(input.sections)) return;
  const { program, episodeId } = episode;
  const known = new Map(program.steps.map((step) => [step.id, step]));
  const clips: Parameters<typeof whiteboardReplayMaterial>[1][number][] = [];
  for (const clip of input.clips as unknown[]) {
    const step = isObject(clip) && typeof clip.stepId === 'string' && known.get(clip.stepId);
    if (
      !isObject(clip) ||
      !step ||
      signedReplayStage(clip.audioUrl) !== stageId ||
      typeof clip.durationMs !== 'number' ||
      !Array.isArray(clip.sentences) ||
      !clip.sentences.length
    )
      return;
    const loaded = parseWhiteboardHostMessage({
      channel: WHITEBOARD_BRIDGE_CHANNEL,
      v: WHITEBOARD_BRIDGE_VERSION,
      kind: 'load',
      episodes: [{ episodeId, program, timeline: clip.timeline }],
    });
    const timeline = loaded?.kind === 'load' ? loaded.episodes[0]?.timeline : undefined;
    const spoken = new Set(step.sentences.map(({ id }) => id));
    let before = 0;
    const windows: WhiteboardWebNarrationRun['windows'][number][] = [];
    for (const window of clip.sentences as unknown[]) {
      if (
        !isObject(window) ||
        typeof window.sentenceId !== 'string' ||
        !spoken.delete(window.sentenceId) ||
        typeof window.startMs !== 'number' ||
        typeof window.endMs !== 'number' ||
        !(window.startMs >= before && window.endMs > window.startMs)
      )
        return;
      before = window.endMs;
      windows.push({
        sentenceId: window.sentenceId,
        startMs: window.startMs,
        endMs: window.endMs,
      });
    }
    if (!timeline || before !== clip.durationMs) return;
    const url = clip.audioUrl as string;
    clips.push({
      durationMs: clip.durationMs,
      windows,
      entries: timeline.entries,
      open: async () => url,
    });
  }
  const sections: { stepId: string; title: string }[] = [];
  for (const section of input.sections as unknown[]) {
    if (
      !isObject(section) ||
      typeof section.stepId !== 'string' ||
      known.get(section.stepId)?.title !== section.title
    )
      return;
    sections.push({ stepId: section.stepId, title: section.title as string });
  }
  return whiteboardReplayMaterial(episodeId, clips, sections) ?? undefined;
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
  const predecessors = content.predecessors === undefined ? [] : content.predecessors;
  if (
    content.type !== 'whiteboard-episode' ||
    content.formatVersion !== 1 ||
    content.unavailable !== undefined ||
    !isObject(program) ||
    !isObject(narration) ||
    typeof narration.audioUrl !== 'string' ||
    signedAudioStage(narration.audioUrl) !== stageId ||
    typeof narration.stepId !== 'string' ||
    !Array.isArray(predecessors) ||
    predecessors.some((board) => !isObject(board) || 'timeline' in board || 'narration' in board) ||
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
      ...predecessors,
      {
        episodeId: program.episodeId,
        program,
        timeline: narration.timeline,
        ...(rasters !== undefined ? { rasters } : {}),
      },
    ],
  });
  if (loaded?.kind !== 'load') return null;
  const loadedPredecessors = loaded.episodes.slice(0, -1);
  if (
    loadedPredecessors.some(({ program }) =>
      program.steps.some(({ ops }) => ops.some(({ cue }) => cue !== undefined)),
    )
  )
    return null;
  const episode = loaded.episodes.at(-1);
  const timeline = episode?.timeline;
  const step = episode?.program.steps.at(-1);
  if (
    !episode ||
    episode.program.steps.some(({ ops, sentences }) =>
      ops.some(({ cue }) => cue && !sentences.some(({ id }) => id === cue.sentenceId)),
    ) ||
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
  const assets = loaded.episodes.flatMap((board) => board.rasters ?? []);
  if (!(await Promise.all(assets.map(verifyRaster))).every(Boolean)) return null;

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
      if (hold.kind === 'pause') {
        const pause = parsePause(action, hold.autoPauseRemainingMs);
        if (!pause) return null;
        activeHold = pause;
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
  const replay = parseReleasedRecordings(narration.replay, stageId, episode);
  return {
    scene,
    run,
    predecessors: loadedPredecessors,
    position,
    activeHold,
    ...(replay && { replay }),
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
    leadingPause: SignedWhiteboardPause | null;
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
      let leadingPause: SignedWhiteboardPause | null = null;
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
          const value: unknown = JSON.parse(body);
          delivery = await parseSignedWhiteboardStep(value, stageId, sceneId);
          if (!delivery) leadingPause = parseLeadingWhiteboardPause(value, stageId, sceneId);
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
          : { partition, body, delivery, leadingPause },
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
    leadingPause: loaded && loaded.partition === partition ? loaded.leadingPause : null,
    recheck,
  };
}

interface SignedWhiteboardAdvance {
  stageId: string;
  sceneId: string;
  versionId: string;
  learnerKey: string;
  expectedVersion: number;
  idempotencyKey: string;
  activeHoldActionId: string | null;
  autoPause?: 'arrive' | 'resume';
}

export function requestSignedWhiteboardAdvance(
  body: SignedWhiteboardAdvance,
  signal?: AbortSignal,
) {
  return fetch('/api/teaching-packages/learner-native-advance', {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    signal,
    headers: {
      'content-type': 'application/json',
      [CLIENT_CAPABILITIES_HEADER]: WHITEBOARD_SENTENCE_HOLD_CAPABILITY,
    },
    body: JSON.stringify(body),
  });
}

/** Bind playback to the exact server-approved step, never to a later seek. */
export function signedContinuationCursor(
  body: unknown,
  source: Pick<SignedWhiteboardPause, 'stageId' | 'sceneId' | 'position'>,
): number | undefined {
  const cp = isObject(body) ? body.checkpoint : null;
  if (
    !isObject(cp) ||
    cp.kind !== 'native-step-v2' ||
    cp.stageId !== source.stageId ||
    cp.currentSceneId !== source.sceneId ||
    cp.versionId !== source.position.versionId ||
    !isObject(cp.nativeEpisode)
  )
    return;
  const cursor = cp.nativeEpisode.cursorVersion;
  if (
    typeof cursor === 'number' &&
    Number.isSafeInteger(cursor) &&
    cursor > source.position.cursorVersion
  )
    return cursor;
}

export function startSignedWhiteboardAutoPause(
  pause: SignedWhiteboardPause,
  learnerKey: string,
  reached: boolean,
  recheck: (advancedCursor?: number) => void,
  continueThinking?: () => void,
  /** The time of an optional stop, for the learner who asks for more of it. */
  onThinking?: (stop: WhiteboardThinkingStop | null) => void,
  /** What was left of this same stop when a quiz covered its board. */
  left?: Pick<WhiteboardThinkingStop, 'remainingMs' | 'keptOpen'>,
): () => void {
  if (pause.action.resume !== 'auto' || (!reached && pause.autoPauseRemainingMs === null))
    return () => {};
  const optionalMs = optionalThinkingMs(pause.action);
  if (optionalMs) {
    // The signed cursor is learner-controlled for this interval. Never prefetch the
    // solution or start the deadline before both narration and ink have finished.
    if (!reached || !continueThinking) return () => {};
    const stop = createWhiteboardThinkingStop(left?.remainingMs ?? optionalMs, () => {
      if (readGrantLearnerKeyCookie() === learnerKey) continueThinking();
    });
    if (left?.keptOpen) stop.keepOpen();
    onThinking?.(stop);
    return () => {
      stop.dispose();
      onThinking?.(null);
    };
  }
  const request = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const current = () => !request.signal.aborted && readGrantLearnerKeyCookie() === learnerKey;
  const resume = (remaining: number) =>
    (timer = setTimeout(
      () => void command('resume', crypto.randomUUID()),
      Math.max(100, remaining),
    ));
  const command = async (operation: 'arrive' | 'resume', key: string) => {
    if (!current()) return;
    try {
      const response = await requestSignedWhiteboardAdvance(
        {
          stageId: pause.stageId,
          sceneId: pause.sceneId,
          versionId: pause.position.versionId,
          expectedVersion: pause.position.cursorVersion,
          learnerKey,
          activeHoldActionId: pause.action.id,
          idempotencyKey: key,
          autoPause: operation,
        },
        request.signal,
      );
      if (!current()) return;
      if (!response.ok) {
        if (response.status >= 500) throw new Error('Learner pause temporarily unavailable');
        recheck();
        return;
      }
      const body: unknown = await response.json();
      if (!current()) return;
      const checkpoint = isObject(body) ? body.checkpoint : null;
      if (
        !isObject(checkpoint) ||
        checkpoint.kind !== 'native-step-v2' ||
        checkpoint.versionId !== pause.position.versionId ||
        checkpoint.stageId !== pause.stageId ||
        checkpoint.currentSceneId !== pause.sceneId ||
        !isObject(checkpoint.nativeEpisode)
      )
        return;
      const position = checkpoint.nativeEpisode;
      const advanced = signedContinuationCursor(body, pause);
      if (operation === 'resume' && advanced !== undefined) {
        recheck(advanced);
      } else if (
        position.cursorVersion === pause.position.cursorVersion &&
        position.activeHoldActionId === pause.action.id &&
        position.activePauseResume === 'auto' &&
        isPauseRemaining(position.autoPauseRemainingMs)
      ) {
        resume(position.autoPauseRemainingMs);
      }
    } catch {
      // Retry the same idempotent command after a lost response.
      if (current()) timer = setTimeout(() => void command(operation, key), 1000);
    }
  };
  if (pause.autoPauseRemainingMs === null) void command('arrive', crypto.randomUUID());
  else resume(pause.autoPauseRemainingMs);
  return () => {
    request.abort();
    clearTimeout(timer);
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

/** Its own element, so hearing a part again never touches the lesson's recording. */
export function createReplayWhiteboardAudio() {
  return createWhiteboardReplayAudio(async (url) =>
    signedReplayStage(url) !== undefined || comparisonWhiteboardAudioStage(url) !== undefined
      ? url
      : null,
  );
}

function createProtectedWhiteboardAudio(validUrl: (url: string) => boolean) {
  let media: HTMLAudioElement | undefined;
  let ended: (() => void) | undefined;
  let rate = 1;
  let volume = 1;
  let muted = false;
  /** Opening at another moment. The learner's own sound switch waits for its end. */
  let silent = false;
  const audio = {
    async play(url: string) {
      const opensSilent = silent;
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
      silent = opensSilent;
      next.muted = muted || silent;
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
      if (media) media.muted = next || silent;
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
      silent = false;
      if (!media) return;
      media.onended = null;
      media.pause();
      media.removeAttribute('src');
      media.load();
      media = undefined;
    },
    getCurrentTime: () => (media?.currentTime ?? 0) * 1000,
    isPlaying: () => media !== undefined && !media.paused && !media.ended,
    quiet: quietOpening(
      () => media,
      (next) => {
        silent = next;
        if (media) media.muted = muted || next;
      },
    ),
  } satisfies WhiteboardWebAudio & {
    setMuted(value: boolean): void;
    setVolume(value: number): void;
  };
  return audio;
}
