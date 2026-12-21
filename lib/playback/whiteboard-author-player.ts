import type { ActivityAction, PauseAction, WhiteboardEpisodeContent } from '@openmaic/dsl';
import { authoredPauseMs } from '@/lib/choreography/pause';
import type { WhiteboardEvidenceScope } from '@/lib/whiteboard/post-whiteboard-evidence';
import { whiteboardHostMessage } from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import type { openAuthorWhiteboardRun } from './comparison-whiteboard-preview';
import {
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
  ) => () => void;
}

/** Use the standard Web player for each verified clip. Only the hold authority starts the next. */
export function createWhiteboardAuthorPlayer(
  base: WhiteboardWebPlayerOptions,
  author: WhiteboardAuthorPlayback,
): WhiteboardWebPlayer {
  const { scope, plan, content, presentHold } = author;
  const identity = {
    stageId: scope.stageId,
    sceneId: scope.sceneId,
    episodeId: content.program.episodeId,
    playbackAttemptId: crypto.randomUUID(),
  };
  let alive = true;
  let pausedWhileOpening = false;
  let active: WhiteboardWebPlayer | undefined;
  let clearHold: (() => void) | undefined;
  let resumeHold: (() => void) | undefined;
  let armedRecheck: string | undefined;
  let rate = base.initialRate ?? 1;
  let reduced = false;
  let mode: WhiteboardWebPlaybackMode = 'idle';
  const publish = (next: WhiteboardWebPlaybackMode) => {
    mode = next;
    base.onPlayback(next);
  };
  const dismiss = () => {
    clearHold?.();
    clearHold = undefined;
    resumeHold = undefined;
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
      });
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
      const hide = presentHold(action, proceed, {
        lastSentenceId: heard.at(-1)?.sentences.at(-1)?.sentenceId,
        sentenceCount: heard.reduce((total, run) => total + run.sentences.length, 0),
      });
      if (author.resumeHoldOnPlay && action.type === 'pause') resumeHold = proceed;
      const deadline =
        action.type === 'pause' && action.resume === 'auto'
          ? setTimeout(proceed, authoredPauseMs(action))
          : undefined;
      clearHold = () => {
        settled = true;
        if (deadline !== undefined) clearTimeout(deadline);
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
    base.send(whiteboardHostMessage('seek', { episodeId: identity.episodeId, sentenceId: null }));
    sequence.reset();
  };
  return {
    get mode() {
      return mode;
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
    pause() {
      if (active) active.pause();
      else if (sequence.state === 'loading' && !pausedWhileOpening) {
        pausedWhileOpening = true;
        publish('paused');
      }
    },
    restart,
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
      active?.reattachBoard();
    },
    destroy() {
      alive = false;
      dismiss();
      sequence.destroy();
    },
  };
}
