import type { ActivityAction, PauseAction, WhiteboardEpisodeContent } from '@openmaic/dsl';
import { authoredPauseMs, optionalThinkingMs } from '@/lib/choreography/pause';
import type { WhiteboardEvidenceScope } from '@/lib/whiteboard/post-whiteboard-evidence';
import { whiteboardHostMessage } from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import type { openAuthorWhiteboardRun } from './comparison-whiteboard-preview';
import {
  createWhiteboardThinkingStop,
  type ThinkingHoldReason,
  type WhiteboardThinkingStop,
} from './thinking-stop';
import {
  buildResumeMessage,
  buildSeekMessage,
  buildSentenceMessage,
  createWhiteboardWebPlayer,
  validateWhiteboardWebRun,
  type WhiteboardWebPlaybackMode,
  type WhiteboardWebPlayer,
  type WhiteboardWebPlayerOptions,
} from './whiteboard-episode-bridge';
import {
  createWhiteboardPreviewRunSequence,
  type WhiteboardAuthorParticipation,
  type WhiteboardPreviewRunRequest,
} from './whiteboard-preview-run-sequence';

export interface WhiteboardAuthorPlayback {
  readonly content: WhiteboardEpisodeContent;
  readonly scope: Pick<WhiteboardEvidenceScope, 'stageId' | 'sceneId'>;
  readonly plan: WhiteboardAuthorParticipation;
  readonly openRun: (
    request: WhiteboardPreviewRunRequest,
    signal: AbortSignal,
  ) => ReturnType<typeof openAuthorWhiteboardRun>;
  readonly resumeHoldOnPlay?: boolean;
  readonly presentHold: (
    action: ActivityAction | PauseAction,
    resume: (options?: { recheck?: boolean }) => void,
    /**
     * Where the hold sits: how many sentences were heard before it and the last of them,
     * from the runs before the hold's own boundary. Zero and absent at the initial
     * boundary. Nothing after the hold is named or counted.
     */
    hold?: { lastSentenceId?: string; sentenceCount: number },
    /** The time of an optional thinking stop. Absent for every other hold. */
    thinking?: WhiteboardThinkingStop,
  ) => () => void;
}

export interface WhiteboardAuthorPlayer extends WhiteboardWebPlayer {
  /** Open a recording this preview already reached, to hear a part of it again. */
  openReached(runIndex: number, signal: AbortSignal): Promise<string | null>;
  /** Hold or give back the time of a pause while something else covers the board. */
  suspendHold(reason: ThinkingHoldReason, suspended: boolean): void;
}

/** Use the standard Web player for each verified clip. Only the hold authority starts the next. */
export function createWhiteboardAuthorPlayer(
  base: WhiteboardWebPlayerOptions & {
    /** A recording starts, by its place in the lesson. */
    readonly onRun?: (runIndex: number) => void;
  },
  author: WhiteboardAuthorPlayback,
): WhiteboardAuthorPlayer {
  const { scope, plan, content, presentHold } = author;
  const identity = {
    stageId: scope.stageId,
    sceneId: scope.sceneId,
    episodeId: content.program.episodeId,
    playbackAttemptId: crypto.randomUUID(),
  };
  let alive = true;
  let pausedWhileOpening = false;
  /** A moment chosen while the next recording is still being fetched. */
  let opensAt: number | undefined;
  let active: WhiteboardWebPlayer | undefined;
  let clearHold: (() => void) | undefined;
  let resumeHold: (() => void) | undefined;
  let holdClock: WhiteboardThinkingStop | undefined;
  const suspended = new Set<ThinkingHoldReason>();
  let armedRecheck: string | undefined;
  let rate = base.initialRate ?? 1;
  let reduced = false;
  let mode: WhiteboardWebPlaybackMode = 'idle';
  const reached = new Map<number, WhiteboardPreviewRunRequest>();
  /** The recording whose board is on the screen now. */
  let shown: WhiteboardPreviewRunRequest | undefined;
  const publish = (next: WhiteboardWebPlaybackMode) => {
    mode = next;
    base.onPlayback(next);
  };
  const dismiss = () => {
    clearHold?.();
    clearHold = undefined;
    resumeHold = undefined;
    holdClock = undefined;
  };
  const sequence = createWhiteboardPreviewRunSequence({
    identity,
    currentIdentity: () => (alive ? identity : null),
    content,
    timeMap: plan.timeMap,
    timeline: plan.timeline,
    speechActionIds: plan.speechActionIds,
    openRun: author.openRun,
    playRun(request, audioId, signals) {
      reached.set(request.runIndex, request);
      shown = request;
      base.onRun?.(request.runIndex);
      const run = {
        ...base.run,
        audioId,
        startSentenceId: request.windows[0]?.sentenceId,
        windows: request.windows,
        canFinish: false,
      };
      if (!validateWhiteboardWebRun(base.episode, run)) throw new Error('Invalid author clip');
      const player = createWhiteboardWebPlayer({
        ...base,
        onNarrationEnd: undefined,
        run,
        initialRate: rate,
        onPlayback(next) {
          if (next === 'finished') signals.ended();
          else publish(next);
        },
        onAudioFailure: signals.failed,
        opensAt,
      });
      opensAt = undefined;
      active = player;
      player.setReducedMotion(reduced);
      if (!pausedWhileOpening) player.playPause();
      pausedWhileOpening = false;
      return () => {
        player.destroy();
        if (active === player) active = undefined;
      };
    },
    onHold({ entry, resume }) {
      const action = plan.actions.find(({ id }) => id === entry.actionId);
      if (!action || action.type !== entry.kind) throw new Error('Invalid whiteboard hold');
      if (action.type === 'activity' && action.conditional) {
        const armed = armedRecheck === action.conditional.after;
        armedRecheck = undefined;
        if (!armed) {
          queueMicrotask(resume);
          return;
        }
      }
      publish('paused');
      let settled = false;
      const proceed = (options?: { recheck?: boolean }) => {
        if (settled) return;
        settled = true;
        dismiss();
        if (action.type === 'activity') armedRecheck = options?.recheck ? action.id : undefined;
        resume();
      };
      // Only the runs already played are read: what has been heard, never what follows.
      const heard = plan.timeMap.runs.slice(0, Math.max(0, entry.runBoundary));
      const optionalMs = action.type === 'pause' ? optionalThinkingMs(action) : 0;
      const thinking = optionalMs ? createWhiteboardThinkingStop(optionalMs, proceed) : undefined;
      const hide = presentHold(
        action,
        proceed,
        {
          lastSentenceId: heard.at(-1)?.sentences.at(-1)?.sentenceId,
          sentenceCount: heard.reduce((total, run) => total + run.sentences.length, 0),
        },
        ...(thinking ? ([thinking] as const) : []),
      );
      if (
        author.resumeHoldOnPlay &&
        action.type === 'pause' &&
        (action.resume === 'learner' || optionalMs > 0)
      )
        resumeHold = proceed;
      const deadline =
        thinking ??
        (action.type === 'pause' && action.resume === 'auto'
          ? createWhiteboardThinkingStop(authoredPauseMs(action), proceed)
          : undefined);
      holdClock = deadline;
      for (const reason of suspended) deadline?.pause(reason);
      clearHold = () => {
        settled = true;
        deadline?.dispose();
        hide();
      };
    },
    onState(state) {
      if (state === 'loading') {
        pausedWhileOpening = false;
        publish('playing');
      }
      if (state === 'finished') {
        publish('finished');
        base.onNarrationEnd?.();
      }
      if (state === 'failed') {
        dismiss();
        publish('idle');
        base.onAudioFailure();
      }
    },
  });
  const restart = () => {
    if (!alive) return;
    dismiss();
    armedRecheck = undefined;
    opensAt = undefined;
    shown = undefined;
    base.send(whiteboardHostMessage('seek', { episodeId: identity.episodeId, sentenceId: null }));
    sequence.reset();
  };
  return {
    get mode() {
      return mode;
    },
    get seekable() {
      return active?.seekable ?? false;
    },
    get opening() {
      return active ? !active.seekable && mode !== 'finished' : sequence.state === 'loading';
    },
    choose(timeMs: number): boolean {
      if (active) return active.choose(timeMs);
      if (sequence.state !== 'loading' || !base.episode.program.boardView || !base.audio.quiet)
        return false;
      opensAt = timeMs;
      return true;
    },
    playPause() {
      if (active) active.playPause();
      else if (sequence.state === 'loading') {
        pausedWhileOpening = !pausedWhileOpening;
        publish(pausedWhileOpening ? 'paused' : 'playing');
      } else if (resumeHold) resumeHold();
      else if (sequence.state === 'idle') sequence.start();
      else if (sequence.state === 'finished' || sequence.state === 'failed') restart();
    },
    suspendHold(reason, held) {
      if (held) {
        suspended.add(reason);
        holdClock?.pause(reason);
      } else {
        suspended.delete(reason);
        holdClock?.resume(reason);
      }
    },
    pause() {
      if (active) active.pause();
      else if (sequence.state === 'loading' && !pausedWhileOpening) {
        pausedWhileOpening = true;
        publish('paused');
      }
    },
    restart,
    seek(timeMs) {
      active?.seek(timeMs);
    },
    async openReached(runIndex, signal) {
      const request = reached.get(runIndex);
      if (!alive || !request) return null;
      const opened = await author.openRun(request, signal);
      return alive &&
        !signal.aborted &&
        opened?.runIndex === runIndex &&
        opened.speechActionId === request.speechActionId
        ? opened.audioId
        : null;
    },
    next() {},
    setAuto() {},
    finish() {},
    setReducedMotion(value) {
      reduced = value;
      active?.setReducedMotion(value);
    },
    setRate(value) {
      rate = value;
      active?.setRate(value);
    },
    painted(sentenceId) {
      active?.painted(sentenceId);
    },
    reattachBoard() {
      if (active) {
        active.reattachBoard();
        return;
      }
      // Between two recordings, at a hold or after the last one: what was heard stays written.
      const last = shown?.windows.at(-1);
      if (!last) return;
      const { send } = base;
      const seek = buildSeekMessage(
        identity.episodeId,
        last.sentenceId,
        base.episode.program.penGestures === true ? last.endMs : undefined,
      );
      const said = buildSentenceMessage(identity.episodeId, last.sentenceId, last.endMs);
      send(whiteboardHostMessage('motion', { reduced }));
      if (seek) send(seek);
      send(buildResumeMessage());
      if (said) send(said);
      send(whiteboardHostMessage('pause', {}));
    },
    destroy() {
      alive = false;
      dismiss();
      sequence.destroy();
    },
  };
}
