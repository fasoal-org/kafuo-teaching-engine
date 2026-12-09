import {
  isWhiteboardTimeline,
  type WhiteboardEpisodeContent,
  type WhiteboardParticipationEntry,
  type WhiteboardSentenceTiming,
  type WhiteboardTimeline,
  type WhiteboardTimeMap,
} from '@openmaic/dsl';

export interface WhiteboardPreviewPlaybackIdentity {
  readonly stageId: string;
  readonly sceneId: string;
  readonly episodeId: string;
  /** The trusted preview supplies a fresh id on each scene entry or attempt switch. */
  readonly playbackAttemptId: string;
}

interface PreviewRun {
  readonly runIndex: number;
  readonly speechActionId: string;
  readonly durationMs: number;
  /** Includes earlier measured media durations. Holds run on their own wall clock. */
  readonly episodeOffsetMs: number;
  readonly windows: readonly Pick<WhiteboardSentenceTiming, 'sentenceId' | 'startMs' | 'endMs'>[];
}

export interface WhiteboardPreviewRunRequest extends PreviewRun {
  readonly identity: WhiteboardPreviewPlaybackIdentity;
}

interface AuthorizedPreviewRun {
  readonly identity: WhiteboardPreviewPlaybackIdentity;
  readonly runIndex: number;
  readonly speechActionId: string;
  readonly audioId: string;
}

interface WhiteboardPreviewHold {
  readonly identity: WhiteboardPreviewPlaybackIdentity;
  readonly entry: Readonly<WhiteboardParticipationEntry>;
  /** Call from the existing preview pause/activity authority after it allows this hold to end. */
  readonly resume: () => boolean;
}

interface WhiteboardPreviewRunSequenceOptions {
  readonly identity: WhiteboardPreviewPlaybackIdentity;
  readonly currentIdentity: () => WhiteboardPreviewPlaybackIdentity | null;
  readonly content: WhiteboardEpisodeContent;
  readonly timeMap: WhiteboardTimeMap;
  readonly timeline: WhiteboardTimeline;
  /** Ordered speech Action ids from the trusted AU02 participation projection. */
  readonly speechActionIds: readonly string[];
  /** Opens the current authorized asset; the sequence holds no future asset locators. */
  readonly openRun: (request: WhiteboardPreviewRunRequest) => Promise<AuthorizedPreviewRun | null>;
  readonly playRun: (
    request: WhiteboardPreviewRunRequest,
    audioId: string,
    signals: { ended: () => void; failed: () => void },
  ) => () => void;
  /** The preview host applies the existing pause timer, activity outcome and recheck rules. */
  readonly onHold: (hold: WhiteboardPreviewHold) => void;
}

type SequenceState = 'idle' | 'loading' | 'playing' | 'held' | 'finished' | 'failed' | 'disposed';

function hasId(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && value.trim() === value;
}

function sameIdentity(
  left: WhiteboardPreviewPlaybackIdentity | null,
  right: WhiteboardPreviewPlaybackIdentity,
): boolean {
  return (
    left?.stageId === right.stageId &&
    left.sceneId === right.sceneId &&
    left.episodeId === right.episodeId &&
    left.playbackAttemptId === right.playbackAttemptId
  );
}

function bindRuns({
  content,
  timeMap,
  timeline,
  speechActionIds,
  identity,
}: WhiteboardPreviewRunSequenceOptions): PreviewRun[] {
  const speechIds = new Set(speechActionIds);
  if (
    ![identity.stageId, identity.sceneId, identity.episodeId, identity.playbackAttemptId].every(
      hasId,
    ) ||
    identity.episodeId !== content.program.episodeId ||
    !isWhiteboardTimeline(timeline, content, timeMap) ||
    speechActionIds.length !== timeMap.runs.length ||
    speechIds.size !== speechActionIds.length ||
    !speechActionIds.every(hasId) ||
    timeline.participation?.some(({ actionId }) => speechIds.has(actionId))
  ) {
    throw new Error('Invalid whiteboard preview run sequence');
  }
  const holdBoundaries = new Set(timeline.participation?.map(({ runBoundary }) => runBoundary));
  let episodeOffsetMs = 0;
  return timeMap.runs.map(({ durationMs, sentences }, runIndex) => {
    if (runIndex > 0 && !holdBoundaries.has(runIndex)) {
      throw new Error('A whiteboard preview run boundary is missing its authored hold');
    }
    const run: PreviewRun = {
      runIndex,
      speechActionId: speechActionIds[runIndex]!,
      episodeOffsetMs,
      durationMs,
      windows: Object.freeze(
        sentences.map(({ sentenceId, startMs, endMs }) =>
          Object.freeze({ sentenceId, startMs, endMs }),
        ),
      ),
    };
    episodeOffsetMs += durationMs;
    if (!Number.isFinite(episodeOffsetMs)) throw new Error('Invalid whiteboard preview duration');
    return run;
  });
}

/** Coordinates already-authorized author preview playback. The host owns asset access. */
export function createWhiteboardPreviewRunSequence(options: WhiteboardPreviewRunSequenceOptions) {
  const runs = bindRuns(options);
  const identity = Object.freeze({ ...options.identity });
  const holds = (options.timeline.participation ?? []).map((entry) => Object.freeze({ ...entry }));
  let completedRuns = 0;
  let completedHolds = 0;
  let state: SequenceState = 'idle';
  let generation = 0;
  let stopPlayer: (() => void) | undefined;

  function stop(next: SequenceState) {
    generation += 1;
    state = next;
    const cleanup = stopPlayer;
    stopPlayer = undefined;
    cleanup?.();
  }

  function isCurrent(token: number) {
    if (generation !== token || state === 'disposed') return false;
    if (sameIdentity(options.currentIdentity(), identity)) return true;
    stop('disposed');
    return false;
  }

  async function open(run: PreviewRun, token: number) {
    state = 'loading';
    const request = Object.freeze({ identity, ...run });
    try {
      const asset = await options.openRun(request);
      if (!isCurrent(token)) return;
      if (
        !asset ||
        !sameIdentity(asset.identity, identity) ||
        asset.runIndex !== request.runIndex ||
        asset.speechActionId !== request.speechActionId ||
        !hasId(asset.audioId)
      ) {
        stop('failed');
        return;
      }
      state = 'playing';
      const cleanup = options.playRun(request, asset.audioId, {
        ended: () =>
          queueMicrotask(() => {
            if (!isCurrent(token)) return;
            stop('idle');
            completedRuns += 1;
            advance();
          }),
        failed: () =>
          queueMicrotask(() => {
            if (isCurrent(token)) stop('failed');
          }),
      });
      if (isCurrent(token)) stopPlayer = cleanup;
      else cleanup();
    } catch {
      if (isCurrent(token)) stop('failed');
    }
  }

  function advance() {
    const token = ++generation;
    if (!isCurrent(token)) return;
    const entry = holds[completedHolds];
    if (entry && entry.runBoundary === completedRuns) {
      state = 'held';
      try {
        options.onHold({
          identity,
          entry,
          resume: () => {
            if (!isCurrent(token)) return false;
            completedHolds += 1;
            advance();
            return true;
          },
        });
      } catch {
        if (isCurrent(token)) stop('failed');
      }
      return;
    }
    const run = runs[completedRuns];
    if (run) void open(run, token);
    else state = 'finished';
  }

  return {
    get state() {
      return state;
    },
    start() {
      if (state === 'idle') advance();
    },
    reset() {
      if (state === 'disposed') return;
      stop('idle');
      completedRuns = 0;
      completedHolds = 0;
      advance();
    },
    destroy() {
      stop('disposed');
    },
  };
}
