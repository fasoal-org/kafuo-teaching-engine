/**
 * Playback Engine - Unified state machine for lecture playback and live discussion
 *
 * Consumes Scene.actions[] directly via ActionEngine.
 * No intermediate compile step — actions are executed as-is.
 *
 * State machine:
 *
 *                  start()                  pause()
 *   idle ──────────────────→ playing ──────────────→ paused
 *     ▲                         ▲                       │
 *     │                         │  resume()             │
 *     │                         └───────────────────────┘
 *     │
 *     │  handleEndDiscussion()
 *     │                         confirmDiscussion()
 *     │                         / handleUserInterrupt()
 *     │                              │
 *     │                              ▼         pause()
 *     └──────────────────────── live ──────────────→ paused
 *                                 ▲                    │
 *                                 │ resume / user msg  │
 *                                 └────────────────────┘
 */

import type { Scene } from '@/lib/types/stage';
import type {
  Action,
  ActivityAction,
  DiscussionAction,
  PauseAction,
  SpeechAction,
} from '@/lib/types/action';
import { authoredPauseMs } from '@/lib/choreography/pause';
import type {
  EngineMode,
  TopicState,
  PlaybackEngineCallbacks,
  PlaybackSnapshot,
  TriggerEvent,
  Effect,
} from './types';
import type { AudioPlayer } from '@/lib/utils/audio-player';
import type { LegacySpeechAction } from '@/lib/types/action';
import {
  ActionEngine,
  type ActionExecutionOptions,
  type ExpandableBoardOperation,
} from '@/lib/action/engine';
import {
  closeLectureBoard,
  createLectureBoardDraft,
  endLectureBoard,
  fenceLectureBoard,
  isLectureBoardOpen,
  LECTURE_DRAW_STAGGER_MS,
  lectureBoardElements,
  lectureBoardEpoch,
  lectureBoardWindowHeight,
  legacyLectureBoardRuntime,
  publishLectureBoard,
  rescaleLectureFormation,
  setLectureBoardExtent,
  setLectureBoardNavigable,
  setLectureBoardView,
  settleLectureBoard,
  watchLectureBoardPresentation,
  type LectureBoardDraft,
  type LectureBoardFrame,
  type LectureBoardRuntimeProvider,
} from '@/lib/action/lecture-board';
import {
  lectureDrawOffsets,
  lectureFormationOf,
  lectureStepFitFactor,
  lectureStepSchedule,
} from '@/lib/action/lecture-board-formation';
import {
  advanceTeachingView,
  applyBoardEvent,
  boardConnectorLabelId,
  boardFormatOf,
  boardStateAt,
  emptyBoardState,
  isLectureStepEntry,
  lectureStepRun,
  type BoardBox,
  type BoardCameraEvent,
  type BoardFormat,
  type BoardOperation,
  type BoardState,
  type BoardWindow,
} from '@openmaic/dsl';

/** The drawing verbs a lecture board step is built from (whiteboard plan §5.1). */
const LECTURE_DRAWINGS: ReadonlySet<string> = new Set([
  'wb_draw_text',
  'wb_draw_shape',
  'wb_draw_latex',
  'wb_draw_table',
  'wb_draw_line',
  // GTP DG4-L6 T3: a transform lands with its step's speech like a drawing.
  'wb_transform',
]);
import {
  resolvePlaybackCursor,
  estimateSpeechDurationMs,
  DISCUSSION_TRIGGER_DELAY_MS,
  effectsAliveAt,
  planEffectLifetime,
  actionMediaMs,
  speechClipMediaMs,
  type EffectLifetime,
} from '@/lib/choreography';
import {
  canJumpWithinReconstructablePrefix,
  getSafeSpeechAtOrBeforeActionIndex,
  hasLectureBoardDrawingsBefore,
  isLectureBoardCue,
  isWhiteboardPlaybackAction,
} from '@/lib/playback/action-navigation';
import { useCanvasStore } from '@/lib/store/canvas';
import {
  applyLectureMark,
  endLectureMarksAt,
  resetLectureMarks,
  restoreLectureMarksAt,
} from '@/lib/store/lecture-marks';
import { useSettingsStore } from '@/lib/store/settings';
import { isTTSProviderEnabled } from '@/lib/audio/provider-enablement';
import { createLogger } from '@/lib/logger';

const log = createLogger('PlaybackEngine');

/**
 * If more than 30% of characters are CJK, treat the text as Chinese.
 * Intentionally low: mixed Chinese text often contains punctuation,
 * numbers, and short Latin fragments (e.g. "AI课堂").
 */
const CJK_LANG_THRESHOLD = 0.3;

/** GTP V1.1 E2: a landing drawing within this many media ms of its offset lands now. */
const DRAW_MEDIA_TOLERANCE_MS = 20;

// ==================== The expandable runtime (lecture board) ====================
//
// Everything below runs only for a board lifetime whose runtime provider answered
// `expandable`. The legacy runtime keeps `drawWhileSpeaking`, its timers and its seek loop
// as they are, and calls none of this.

/**
 * A waiting entry whose clock has not moved since its last wake-up (a stalled clip) is
 * checked again no sooner than this, so a stall is never a tight loop.
 */
const STEP_STALL_RECHECK_MS = 50;
/** The wall time kept free before the next landing to paint a camera move's destination. */
const CAMERA_PAINT_RESERVE_MS = 34;
/** How many board operations a reconstruction replays before it gives the event loop back. */
const BOARD_REPLAY_SLICE = 50;

/** The clock a step's later entries land on: the one whose start signal arrived. */
type StepClock =
  /**
   * The step's own narration clip. `clip` is the engine's clip id once `play()` resolved
   * true, or null for a clip a resume attached to: the audio the player still holds for
   * the speech that was loaded as `load`.
   */
  | { kind: 'clip'; clip: number | null; load: number }
  /**
   * Browser speech or the reading timer: media time counted from the fallback's own start,
   * wall time × speed while it runs (`since` is null while it is stopped).
   */
  | { kind: 'stopwatch'; media: number; since: number | null };

/** The step whose speech is playing: its entries, and which of them have landed. */
interface ExpandableStep {
  /** The position of the step's first entry and of its speech in the stored list. */
  start: number;
  speechIndex: number;
  entries: Action[];
  /** `entries[0 … landed − 1]` have landed. Entries land in stored order, always. */
  landed: number;
  /** The media ms each entry lands at on the step's clock. */
  offsets: number[];
  /** The factor the step's formation part times are fitted by. */
  factor: number;
  /** A fitted step without formation: its clip length is replaced once, at clock start. */
  fitted: boolean;
  /** How close to its offset an entry is due: 0, or the legacy tolerance for a legacy-format step. */
  tolerance: number;
  fence: number;
  generation: number;
  speed: number;
  /** The speech's clip load (`clipLoad`), once the speech was dispatched. */
  load: number | null;
  clock: StepClock | null;
  /** One timer for each waiting entry; null while it has none. */
  timers: (ReturnType<typeof setTimeout> | null)[];
  /** The clock position each waiting entry saw at its last wake-up. */
  seen: (number | null)[];
}

/** One due camera event waiting for its frame. */
interface CameraFocus {
  view: number;
  /** The longest its eased move may take (the time before the next landing known then). */
  moveMs?: number;
  /** The drawings it shows. A focus none of whose drawings is on the board any more is obsolete. */
  elementIds: readonly string[];
  /** A delete's focus is its target's place before the removal: it is never obsolete. */
  kept: boolean;
}

/** One lecture board lifetime of the expandable runtime. */
interface ExpandableBoardLifetime {
  /** The format of the scene's board, as the state fold reads it. */
  format: BoardFormat;
  /** The window the teaching view is folded for: the one the canvas reported. */
  window: BoardWindow;
  /** The board's state: advanced by `applyBoardEvent` at every landing. */
  state: BoardState;
  step: ExpandableStep | null;
  /**
   * The presentation of due camera events. The state holds the logical teaching view; the
   * record is given one view at a time, each kept until a frame painted for it is reported.
   */
  camera: {
    /** The board (whiteboard id) a canvas presents; null: views are written through. */
    presenter: string | null;
    /** The view written last that no painted frame has been reported for yet. */
    pending: { boardId: string; view: number } | null;
    queue: CameraFocus[];
  };
  /** The camera limitations already logged in this lifetime. */
  logged: Set<string>;
  /**
   * After a seek: the cursor stands where the destination's step starts, and the reported
   * and stored position is the destination's speech line.
   */
  parked: { cursor: number; line: number } | null;
  /**
   * A reconstruction whose draft did not agree with the state fold: nothing was published
   * and no board operation is dispatched in this lifetime.
   */
  lost: boolean;
  unwatch: () => void;
}

const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Whether a reconstruction's draft holds the board the state fold describes. The fold is
 * the authority for what is on the board; the draft supplies the rendered elements.
 *
 * - The draft's lifecycle is the fold's.
 * - Every element of the draft is on the board in the fold: a drawing the timeline has
 *   removed is never published.
 * - Every drawing of the fold is in the draft, except those an executor skipped as invalid
 *   during this replay (`skipped`). Linear play has the same exception.
 * - A drawing the fold cannot address by id (stored without one, or under an id already on
 *   the board) is compared by count.
 */
function draftAgreesWithFold(
  draft: LectureBoardDraft,
  fold: BoardState,
  stored: ReadonlySet<string>,
  skipped: ReadonlySet<string>,
  skippedUnnamed: number,
): boolean {
  const record = draft.board;
  if ((record?.open === true ? 'open' : 'closed') !== fold.lifecycle) return false;
  const repeated = new Set<string>();
  const repeatedLabels = new Set<string>();
  for (const drawing of fold.unnamed) {
    const id = drawing.operation.elementId;
    if (typeof id !== 'string' || id === '') continue;
    repeated.add(id);
    repeatedLabels.add(boardConnectorLabelId(id));
  }
  const named = new Set<string>();
  let unnamed = 0;
  for (const element of record?.whiteboard.elements ?? []) {
    if (fold.live.has(element.id) && !skipped.has(element.id) && !named.has(element.id)) {
      named.add(element.id);
    } else if (repeatedLabels.has(element.id)) {
      // The label an executor draws for a connector stored under an id already on the
      // board. The fold lists no label for a drawing it cannot address, so it is not counted.
    } else if (repeated.has(element.id) || !stored.has(element.id)) {
      unnamed += 1;
    } else {
      return false;
    }
  }
  for (const id of fold.live.keys()) {
    if (!skipped.has(id) && !named.has(id)) return false;
  }
  return unnamed === fold.unnamed.length - skippedUnnamed;
}

export class PlaybackEngine {
  private scenes: Scene[] = [];
  private sceneIndex: number = 0;
  private actionIndex: number = 0;
  private mode: EngineMode = 'idle';
  private consumedDiscussions: Set<string> = new Set();

  // Discussion state save
  private savedSceneIndex: number | null = null;
  private savedActionIndex: number | null = null;

  // Discussion topic state
  private currentTopicState: TopicState | null = null;

  // Dependencies
  private audioPlayer: AudioPlayer;
  private actionEngine: ActionEngine;
  private callbacks: PlaybackEngineCallbacks;

  // Scene identity (for snapshot validation)
  private sceneId: string | undefined;

  // Internal state
  private currentTrigger: TriggerEvent | null = null;
  private triggerDelayTimer: ReturnType<typeof setTimeout> | null = null;
  // Reading-time timer for speech actions without pre-generated audio (TTS disabled)
  private speechTimer: ReturnType<typeof setTimeout> | null = null;
  private speechTimerStart: number = 0; // Date.now() when timer was scheduled
  // Browser-native TTS state (Web Speech API)
  private browserTTSActive: boolean = false;
  private browserTTSChunks: string[] = []; // sentence-level chunks for sequential playback
  private browserTTSChunkIndex: number = 0; // current chunk being spoken
  private browserTTSPausedChunks: string[] = []; // remaining chunks saved on pause (for cancel+re-speak)
  private speechTimerRemaining: number = 0; // remaining ms (set on pause)
  private playbackGeneration: number = 0;
  // Whiteboard plan §5.10 (W2, R3-09): a question ended inside a board phase; the next
  // continue rebuilds the board from the safe line before it plays on.
  private rebuildLectureBoardOnContinue = false;
  // Drawings of the step whose speech is playing that have not landed yet (owner, 22 Nov).
  private pendingDrawings: {
    speechIndex: number;
    fence: number;
    drawings: Action[];
    timers: ReturnType<typeof setTimeout>[];
    /** GTP V1.1 E2: the wall time each not-yet-landed drawing is due (null once landed). */
    due: (number | null)[];
    /** The playback speed the timers were armed with. */
    speed: number;
    /** WB01: the factor the step's timing is fitted to its clip by (1 = as authored). */
    fit: number;
    generation: number;
    /** GTP V1.1 E2: wall ms each waiting drawing had left when playback paused. */
    frozen: (number | null)[] | null;
    /** GTP V1.1 E2: the media ms into the step's clip each waiting drawing lands at. */
    mediaDue: number[];
    /** The step speech's clip (`activeClip`) once its audio started; null before / none. */
    clip: number | null;
  } | null = null;
  /** GTP V1.1 E2: the speed the forming elements' part time was written at. */
  private formationSpeed: number = 1;
  // GTP V1.1 E2: the speed the running reading timer counts at, and the active narration
  // clip (a counter; null while no clip plays) that effect caps count media time on.
  private speechTimerSpeed: number = 1;
  private speechTimerGeneration: number = 0;
  private activeClip: number | null = null;
  private clipCounter: number = 0;
  /** GTP V1.1 E-review: the latest clip load (only it releases the effect-clock hold). */
  private clipLoad = 0;

  // GTP DG5-WP1: the authored pause in progress (automatic: its wall-clock timer, which
  // pause()/resume() freeze and reschedule; learner: waiting for continueAfterPause()).
  private authoredPause: { id: string; resume: 'auto' | 'learner' } | null = null;
  private authoredPauseTimer: ReturnType<typeof setTimeout> | null = null;
  private authoredPauseRemaining: number = 0;
  private authoredPauseStart: number = 0;
  // GTP DG5-WP4: the in-slide activity the lecture waits on (completeActivity()).
  // GTP fix-plan V1.1 D1: `recheck` — the open activity is itself an authored recheck (it
  // can never arm another).
  // D1-review M1: `after` — the open recheck's original (kept by an interrupt's save).
  private currentActivity: { id: string; recheck?: true; after?: string } | null = null;
  // GTP fix-plan V1.1 D1: the activity whose authored recheck may play as the VERY next
  // action (one-shot: consumed by the next action taken; dropped by a jump or stop).
  // D1-review M1: a return (interrupt, board rebuild) or a restore re-arms it; while the
  // cursor is still at or before the original (a replayed prefix) it stays armed, and the
  // original itself is not asked again (its answer is recorded; its decision was the recheck).
  private armedRecheck: string | null = null;
  // D1-review M1: the armed recheck saved with the interrupted lecture position.
  private savedRecheck: string | null = null;

  /** Says which runtime a lecture board lifetime runs; the default answers `legacy`. */
  private lectureBoardRuntime: LectureBoardRuntimeProvider;
  /** A lecture board lifetime is in progress: the provider was asked for it. */
  private boardLifetimeBegun = false;
  /** The lifetime in progress when it runs the expandable runtime; null on the legacy runtime. */
  private expandable: ExpandableBoardLifetime | null = null;

  /**
   * `lectureBoardRuntime` says which runtime each lecture board lifetime runs. It is called
   * once when a lifetime starts (a slide entry, a seek, a replay, a resume) and the answer
   * is kept for that lifetime. The default answers `legacy`. A lifetime runs the expandable
   * runtime only when this provider and the action engine's own both answer `expandable`.
   */
  constructor(
    scenes: Scene[],
    actionEngine: ActionEngine,
    audioPlayer: AudioPlayer,
    callbacks: PlaybackEngineCallbacks = {},
    lectureBoardRuntime: LectureBoardRuntimeProvider = legacyLectureBoardRuntime,
  ) {
    this.scenes = scenes;
    this.sceneId = scenes[0]?.id;
    this.actionEngine = actionEngine;
    this.audioPlayer = audioPlayer;
    this.callbacks = callbacks;
    this.lectureBoardRuntime = lectureBoardRuntime;
    // GTP V1.1 E2 (media-time authority): effect caps count on the active clip's media
    // clock (`AudioPlayer.getCurrentTime`) while one plays.
    actionEngine.setMediaClock(() => this.mediaClockNow());
  }

  /** The active narration clip's media position, or null when no clip plays. */
  private mediaClockNow(): { clip: number; ms: number } | null {
    if (this.activeClip === null || !this.audioPlayer.hasActiveAudio()) return null;
    const read = (this.audioPlayer as Partial<AudioPlayer>).getCurrentTime;
    if (typeof read !== 'function') return null;
    const ms = read.call(this.audioPlayer);
    return Number.isFinite(ms) ? { clip: this.activeClip, ms } : null;
  }

  private currentSpeed(): number {
    const speed = this.callbacks.getPlaybackSpeed?.() ?? 1;
    return speed > 0 && Number.isFinite(speed) ? speed : 1;
  }

  /**
   * GTP V1.1 E2 (WB12, FR-DG1-03, WB03/WB04): the playback speed changed (the audio rate
   * is set by the caller). Every running timer keeps the MEDIA time it has left and runs on
   * at the new speed: effect caps (also while paused), the reading timer of a speech with
   * no audio, and the step drawings still waiting to land. Authored pauses stay wall clock
   * (DG5-WP1).
   */
  setPlaybackSpeed(speed: number): void {
    const next = speed > 0 && Number.isFinite(speed) ? speed : 1;
    this.actionEngine.setEffectSpeed(next);
    const previous = this.speechTimerSpeed;
    if (this.speechTimer) {
      const leftWall = Math.max(
        0,
        this.speechTimerRemaining - (Date.now() - this.speechTimerStart),
      );
      clearTimeout(this.speechTimer);
      this.speechTimer = null;
      this.speechTimerSpeed = next;
      this.startSpeechTimer((leftWall * previous) / next, this.speechTimerGeneration);
    } else {
      if (this.speechTimerRemaining > 0) {
        this.speechTimerRemaining = (this.speechTimerRemaining * previous) / next;
      }
      this.speechTimerSpeed = next;
    }
    this.reschedulePendingDrawings(next);
    this.respeedStep(next);
    // A formula or line still forming keeps the media time its parts have left.
    rescaleLectureFormation(this.formationSpeed / next);
    this.formationSpeed = next;
  }

  /** The reading timer of a speech with no audio: `wallMs` until the speech ends. */
  private startSpeechTimer(wallMs: number, generation: number): void {
    // Expandable runtime: the reading timer is the step's clock, and its start is the signal.
    if (this.expandable) this.runStepStopwatch();
    this.speechTimerGeneration = generation;
    this.speechTimerStart = Date.now();
    this.speechTimerRemaining = wallMs;
    this.speechTimer = setTimeout(() => {
      if (!this.isCurrentGeneration(generation)) return;
      this.speechTimer = null;
      this.speechTimerRemaining = 0;
      this.finishSpeech();
      if (this.mode === 'playing') this.processNext(generation);
    }, wallMs);
  }

  // ==================== Public API ====================

  /** Get the current engine mode */
  getMode(): EngineMode {
    return this.mode;
  }

  /**
   * Whether the current session interrupted an active lecture.
   * True while a saved lecture position exists (set by handleUserInterrupt,
   * cleared by restoreSavedLectureState). Must be read BEFORE cleanup runs.
   */
  hasLectureInterruption(): boolean {
    return this.savedSceneIndex !== null;
  }

  /** Scene id at the current playback position (post-restore engine state) */
  getCurrentSceneId(): string | null {
    return this.scenes[this.sceneIndex]?.id ?? null;
  }

  /** Export a serializable playback snapshot */
  getSnapshot(): PlaybackSnapshot {
    // Expandable runtime: after a seek the cursor stands where the destination's step
    // starts, and the reported and stored position stays the destination's speech line.
    const parked = this.expandable?.parked;
    return {
      sceneIndex: this.sceneIndex,
      actionIndex: parked && parked.cursor === this.actionIndex ? parked.line : this.actionIndex,
      consumedDiscussions: [...this.consumedDiscussions],
      sceneId: this.sceneId,
      ...(this.armedRecheck !== null ? { armedRecheck: this.armedRecheck } : {}),
    };
  }

  /** Restore playback position from a snapshot */
  restoreFromSnapshot(snapshot: PlaybackSnapshot): void {
    this.sceneIndex = snapshot.sceneIndex;
    this.actionIndex = snapshot.actionIndex;
    this.consumedDiscussions = new Set(snapshot.consumedDiscussions);
    this.armedRecheck = snapshot.armedRecheck ?? null; // D1-review M1
    // GTP DG4-WP4 T3: a reload mid-scene rebuilds the scene's lecture marks from the
    // action prefix (a no-op for scenes without `annotate` / `reveal`).
    const scene = this.scenes[snapshot.sceneIndex];
    restoreLectureMarksAt(scene?.id, scene?.actions ?? [], snapshot.actionIndex);
  }

  /** idle → playing (from beginning) */
  start(): void {
    if (this.mode !== 'idle') {
      log.warn('Cannot start: not idle, current mode:', this.mode);
      return;
    }

    this.sceneIndex = 0;
    this.actionIndex = 0;
    this.rebuildLectureBoardOnContinue = false;
    this.invalidatePlaybackGeneration();
    this.startBoardLifetime();
    this.setMode('playing');
    this.processNext();
  }

  /** idle → playing (continue from current position, e.g. after discussion end) */
  continuePlayback(): void {
    if (this.mode !== 'idle') {
      log.warn('Cannot continue: not idle, current mode:', this.mode);
      return;
    }
    if (this.rebuildLectureBoardOnContinue) {
      this.rebuildLectureBoardOnContinue = false;
      // §5.10 (R3-09): replay the prefix with a fresh owner, then play on from the line.
      if (this.canJumpToAction(this.actionIndex)) {
        // D1-review M1: the replayed prefix keeps a recheck the return re-armed.
        const armedRecheck = this.armedRecheck ?? undefined;
        void this.jumpToAction(this.actionIndex, { autoplay: true, armedRecheck });
        return;
      }
    }
    this.invalidatePlaybackGeneration();
    // A first play, or a play after a question dropped the board, starts a board lifetime.
    // A play after a paused seek continues the lifetime the seek started.
    if (!this.boardLifetimeBegun) this.startBoardLifetime();
    this.actionEngine.resumeEffects(); // effects restored by a paused jump count again
    this.setMode('playing');
    this.processNext();
  }

  canJumpToAction(actionIndex: number): boolean {
    const actions = this.scenes[0]?.actions ?? [];
    return (
      this.mode !== 'live' &&
      canJumpWithinReconstructablePrefix(actions, this.actionIndex, actionIndex)
    );
  }

  /**
   * `armedRecheck` (D1-review M1, the board-rebuild return only): the recheck armed before
   * the jump stays armed through the replayed prefix. Any other jump drops it (D1).
   */
  async jumpToAction(
    actionIndex: number,
    options: { autoplay?: boolean; armedRecheck?: string } = {},
  ): Promise<boolean> {
    const actions = this.scenes[0]?.actions ?? [];
    if (!this.canJumpToAction(actionIndex)) return false;

    const autoplay = options.autoplay ?? this.mode === 'playing';
    const generation = this.invalidatePlaybackGeneration();
    this.rebuildLectureBoardOnContinue = false; // a jump rebuilds the board itself
    this.cancelActivePlaybackWork();
    this.armedRecheck = options.armedRecheck ?? null;
    this.sceneIndex = 0;
    this.actionIndex = 0;
    this.savedSceneIndex = null;
    this.savedActionIndex = null;
    this.savedRecheck = null;
    this.currentTopicState = null;
    this.currentTrigger = null;
    this.actionEngine.resetPlaybackVisualState();
    // A seek, a replay and a resume start a board lifetime: the runtime is read here, once.
    const expandable = this.beginBoardLifetime();
    // The expandable runtime stops its silent replay where the destination's step starts;
    // the step then runs through the same code as linear play.
    const cursor = expandable
      ? lectureStepRun(actions as unknown as BoardOperation[], actionIndex).start
      : actionIndex;

    if (expandable) {
      const rebuilt = await this.reconstructLectureBoard(
        expandable,
        actions,
        cursor,
        generation,
        autoplay,
      );
      if (!rebuilt) return false;
    } else {
      for (let i = 0; i < actionIndex; i++) {
        if (!this.isCurrentGeneration(generation)) return false;
        const action = actions[i];
        if (isWhiteboardPlaybackAction(action)) {
          await this.actionEngine.execute(action, { silent: true, origin: 'lecture' });
        } else {
          this.closeLectureBoardAtCue(action); // R3-08: the same rule as linear play
        }
      }
    }

    if (!this.isCurrentGeneration(generation)) return false;
    this.actionEngine.clearEffects();
    // GTP DG4-WP4 T3: the lecture marks (annotations, revealed elements) at the target are
    // exactly those of the prefix; nothing past the target is shown.
    restoreLectureMarksAt(this.scenes[0]?.id, actions, actionIndex);
    // DG1-WP2 D4: an effect whose following speech has not finished at the target is
    // still on screen there. Restored silently: `onEffectFire` already logged it.
    // GTP V1.1 E2 (WB03/WB04): a capped spotlight or laser still inside its cap at the
    // target is restored too, with only the media time left on its cap.
    const speed = this.currentSpeed();
    this.actionEngine.setEffectSpeed(speed);
    // GTP V1.1 E-review M1: the lecture board's waits count, and an unbounded wait (an
    // activity, a learner pause, a discussion, a video) ends a capped effect.
    const mediaOf = (a: Action, index: number) => actionMediaMs(a, speed, { actions, index });
    for (const alive of effectsAliveAt(actions, actionIndex, mediaOf)) {
      this.actionEngine.execute(actions[alive.index], {
        effectLifetime: this.effectLifetimeOptions(alive.lifetime),
      });
    }
    if (!autoplay) this.actionEngine.pauseEffects(); // caps start counting on resume
    this.sceneIndex = 0;
    this.actionIndex = cursor;
    // The reported and stored position stays the destination's speech line.
    if (expandable && cursor < actionIndex) expandable.parked = { cursor, line: actionIndex };
    this.callbacks.onProgress?.(this.getSnapshot());

    if (autoplay) {
      this.setMode('playing');
      this.processNext(generation);
    } else if (this.mode === 'playing' || this.mode === 'live') {
      this.setMode('paused');
    }

    return true;
  }

  /** playing → paused | live → paused (abort SSE, truncate, topic pending) */
  pause(): void {
    if (this.mode === 'playing') {
      this.invalidatePlaybackGeneration();
      // Cancel pending timers
      if (this.triggerDelayTimer) {
        clearTimeout(this.triggerDelayTimer);
        this.triggerDelayTimer = null;
      }
      if (this.speechTimer) {
        // Save remaining time so resume() can reschedule
        this.speechTimerRemaining = Math.max(
          0,
          this.speechTimerRemaining - (Date.now() - this.speechTimerStart),
        );
        clearTimeout(this.speechTimer);
        this.speechTimer = null;
      }
      if (this.authoredPauseTimer) {
        // GTP DG5-WP1: an automatic pause freezes with the lecture.
        this.authoredPauseRemaining = Math.max(
          0,
          this.authoredPauseRemaining - (Date.now() - this.authoredPauseStart),
        );
        clearTimeout(this.authoredPauseTimer);
        this.authoredPauseTimer = null;
      }
      this.actionEngine.pauseEffects(); // DG1-WP2 D3: effect caps stop counting
      this.freezePendingDrawings(); // GTP V1.1 E2: a paused step lands nothing
      this.pauseStep(); // expandable runtime: the step's timers are cleared, its clock stops
      settleLectureBoard(); // GTP DG4-L5: a line still forming shows its final value
      this.setMode('paused');
      // Freeze TTS — but skip if waiting on ProactiveCard (no active speech)
      if (!this.currentTrigger) {
        if (this.browserTTSActive) {
          // Cancel+re-speak pattern: save remaining chunks for resume.
          // speechSynthesis.pause()/resume() is broken on Firefox, so we
          // cancel now and re-speak from current chunk onward on resume.
          this.browserTTSPausedChunks = this.browserTTSChunks.slice(this.browserTTSChunkIndex);
          window.speechSynthesis?.cancel();
          // Note: cancel fires onerror('canceled'), which we ignore (see playBrowserTTSChunk)
        } else if (this.audioPlayer.isPlaying()) {
          this.audioPlayer.pause();
        }
      }
    } else if (this.mode === 'live') {
      this.invalidatePlaybackGeneration();
      this.setMode('paused');
      this.currentTopicState = 'pending';
      // Caller is responsible for aborting SSE
    } else {
      log.warn('Cannot pause: mode is', this.mode);
    }
  }

  /** paused → playing (TTS resume) | paused (in discussion) → live */
  resume(): void {
    if (this.mode !== 'paused') {
      log.warn('Cannot resume: not paused, mode is', this.mode);
      return;
    }

    if (this.currentTopicState === 'pending') {
      // Resume discussion → live
      this.currentTopicState = 'active';
      this.setMode('live');
    } else if (this.currentTrigger) {
      // Waiting on ProactiveCard — just resume mode, don't touch audio
      this.actionEngine.resumeEffects();
      this.setMode('playing');
    } else if (this.currentActivity || this.authoredPause) {
      // GTP DG5-WP1/WP4: waiting on an activity or a learner pause — resume the mode only;
      // an automatic pause continues its remaining interval.
      this.actionEngine.resumeEffects();
      this.setMode('playing');
      if (this.authoredPause?.resume === 'auto' && !this.currentActivity) {
        this.scheduleAuthoredPause(this.authoredPauseRemaining, this.playbackGeneration);
      }
    } else {
      // Resume lecture
      this.actionEngine.resumeEffects();
      this.setMode('playing');
      // GTP V1.1 E2: drawings still waiting in the step land with the media time they had
      // left (a speech that ended while paused flushes them in processNext instead).
      this.resumePendingDrawings();
      this.resumeStep(); // expandable runtime: waiting entries are armed again from the clock
      if (this.browserTTSPausedChunks.length > 0) {
        // Browser TTS was paused via cancel — re-speak remaining chunks
        this.browserTTSActive = true;
        this.browserTTSChunks = this.browserTTSPausedChunks;
        this.browserTTSChunkIndex = 0;
        this.browserTTSPausedChunks = [];
        this.playBrowserTTSChunk(this.playbackGeneration);
      } else if (this.audioPlayer.hasActiveAudio()) {
        // Audio is paused — resume it; TTS onend will call processNext
        const generation = this.playbackGeneration;
        this.audioPlayer.onEnded(() => {
          if (!this.isCurrentGeneration(generation)) return;
          this.finishSpeech();
          if (this.mode === 'playing') {
            this.processNext(generation);
          }
        });
        this.audioPlayer.resume();
      } else if (this.speechTimerRemaining > 0) {
        // Reading timer was paused — reschedule with remaining time
        this.startSpeechTimer(this.speechTimerRemaining, this.playbackGeneration);
      } else {
        // TTS finished while paused, continue to next event
        this.processNext();
      }
    }
  }

  /** → idle */
  stop(): void {
    this.invalidatePlaybackGeneration();
    // Whiteboard plan §5.7 (W1): a stopped lecture never leaves its board open.
    endLectureBoard();
    this.endBoardLifetime();
    // Set mode BEFORE stopping audio to prevent spurious processNext from
    // synchronous onend callbacks (see handleUserInterrupt for details).
    this.setMode('idle');
    this.endActiveClip();
    this.audioPlayer.stop();
    this.cancelBrowserTTS();
    this.actionEngine.clearEffects();
    if (this.triggerDelayTimer) {
      clearTimeout(this.triggerDelayTimer);
      this.triggerDelayTimer = null;
    }
    if (this.speechTimer) {
      clearTimeout(this.speechTimer);
      this.speechTimer = null;
    }
    this.speechTimerRemaining = 0;
    this.clearInteractiveWait(); // GTP DG5: no pause or activity outlives a stop
    this.sceneIndex = 0;
    this.actionIndex = 0;
    this.savedSceneIndex = null;
    this.savedActionIndex = null;
    this.savedRecheck = null;
    this.currentTopicState = null;
    this.currentTrigger = null;
    this.rebuildLectureBoardOnContinue = false;
  }

  /**
   * Consume a discussion and immediately publish a progress snapshot.
   * `onProgress` otherwise fires before a discussion action executes (the id
   * is not yet consumed) and a discussion is the scene's last action, so
   * without this emit the consumption fact would never reach persistence.
   */
  private markDiscussionConsumed(id: string): void {
    this.consumedDiscussions.add(id);
    this.callbacks.onProgress?.(this.getSnapshot());
  }

  /** User clicks "Join" on ProactiveCard → save cursor → live */
  confirmDiscussion(): void {
    if (!this.currentTrigger) {
      log.warn('confirmDiscussion called but no trigger');
      return;
    }
    this.invalidatePlaybackGeneration();

    // Mark consumed so it won't re-trigger on replay
    this.markDiscussionConsumed(this.currentTrigger.id);

    // Save lecture state — keep actionIndex as-is (past the discussion).
    // Discussions are placed after all speech actions, so the preceding
    // speech was already fully played; no need to replay it.
    this.savedSceneIndex = this.sceneIndex;
    this.savedActionIndex = this.actionIndex;

    // Enter live mode
    this.currentTopicState = 'active';
    this.setMode('live');

    // Notify callbacks
    this.callbacks.onProactiveHide?.();
    this.callbacks.onDiscussionConfirmed?.(
      this.currentTrigger.question,
      this.currentTrigger.prompt,
      this.currentTrigger.agentId,
    );
    this.currentTrigger = null;
  }

  /** User clicks "Skip" on ProactiveCard → consumed → processNext */
  skipDiscussion(): void {
    if (this.currentTrigger) {
      this.markDiscussionConsumed(this.currentTrigger.id);
      this.currentTrigger = null;
    }
    const generation = this.invalidatePlaybackGeneration();
    this.callbacks.onProactiveHide?.();

    if (this.mode === 'playing') {
      this.processNext(generation);
    }
  }

  /** End discussion → restore lecture → idle (user clicks "start" to continue) */
  handleEndDiscussion(): void {
    this.invalidatePlaybackGeneration();
    this.actionEngine.clearEffects();
    this.currentTopicState = 'closed';

    // Close whiteboard if it was open during the discussion
    useCanvasStore.getState().setWhiteboardOpen(false);
    endLectureBoard(); // W2: the lecture board never outlives the question
    this.endBoardLifetime();

    // Restore the interrupted lecture cursor before notifying consumers. The
    // callback may inspect isExhausted() to decide whether playback completed.
    this.restoreSavedLectureState();

    this.callbacks.onDiscussionEnd?.();

    this.setMode('idle');
  }

  /**
   * Exit live discussion mode after a request failure without treating it as a
   * normal discussion end. The chat session stays retryable; this only restores
   * the playback engine to a coherent non-live state.
   */
  handleDiscussionError(): void {
    const hasSavedLectureState = this.savedSceneIndex !== null && this.savedActionIndex !== null;
    const isLiveTopic =
      this.mode === 'live' || (this.mode === 'paused' && this.currentTopicState === 'pending');

    if (!isLiveTopic && !hasSavedLectureState) {
      return;
    }

    this.invalidatePlaybackGeneration();
    this.actionEngine.clearEffects();
    useCanvasStore.getState().setWhiteboardOpen(false);
    endLectureBoard();
    this.endBoardLifetime();
    this.currentTopicState = 'closed';
    this.currentTrigger = null;
    this.restoreSavedLectureState();
    this.setMode('idle');
  }

  /** User sends a message during playback → interrupt → live mode */
  handleUserInterrupt(text: string): void {
    this.invalidatePlaybackGeneration();
    fenceLectureBoard();
    if (this.mode === 'playing' || this.mode === 'paused') {
      // Save lecture state BEFORE stopping audio — actionIndex was already
      // incremented by processNext, so subtract 1 to replay the interrupted
      // sentence when resuming.  Guard against overwriting a previously saved
      // position (e.g. live → paused → new message).
      if (this.savedSceneIndex === null) {
        this.savedSceneIndex = this.sceneIndex;
        this.savedActionIndex = Math.max(0, this.actionIndex - 1);
        // D1-review M1: an open recheck, or one armed and not yet played (paused right
        // after the decision), is re-armed by the return (read before the wait is cleared).
        this.savedRecheck = this.currentActivity?.after ?? this.armedRecheck;
      }

      // Cancel pending trigger delay
      if (this.triggerDelayTimer) {
        clearTimeout(this.triggerDelayTimer);
        this.triggerDelayTimer = null;
      }
    }

    // Set mode BEFORE stopping audio — speechSynthesis.cancel() may fire the
    // onend callback synchronously, and the processNext guard checks
    // `this.mode === 'playing'`.  Setting mode first prevents a spurious
    // processNext that would advance actionIndex past the interrupted speech.
    this.currentTopicState = 'active';
    this.setMode('live');
    // GTP DG5-WP5 T3: a question during a pause or an open activity closes it here; the
    // saved cursor points at it, so the return presents it again (its draft is kept by
    // the activity runtime store, never submitted).
    this.clearInteractiveWait();
    this.endActiveClip();
    this.audioPlayer.stop();
    this.cancelBrowserTTS();
    // DG1-WP2: the stopped speech never ends normally, so held effects fall back to the
    // fixed cap from now (as before the hold rule); paused caps run again in live mode.
    this.actionEngine.releaseSpeechHoldsToFallback();
    this.actionEngine.resumeEffects();
    this.callbacks.onUserInterrupt?.(text);
  }

  /** Whether all remaining actions have been consumed (no speech left to play) */
  isExhausted(): boolean {
    let si = this.sceneIndex;
    let ai = this.actionIndex;
    while (si < this.scenes.length) {
      const actions = this.scenes[si].actions || [];
      while (ai < actions.length) {
        const action = actions[ai];
        // Consumed discussions don't count as remaining work
        if (action.type === 'discussion' && this.consumedDiscussions.has(action.id)) {
          ai++;
          continue;
        }
        return false;
      }
      si++;
      ai = 0;
    }
    return true;
  }

  // ==================== Private ====================

  private invalidatePlaybackGeneration(): number {
    this.playbackGeneration += 1;
    return this.playbackGeneration;
  }

  private isCurrentGeneration(generation: number): boolean {
    return generation === this.playbackGeneration;
  }

  /** A lecture speech ended: effects held for it clear, then consumers hear of it. */
  private finishSpeech(): void {
    this.endActiveClip();
    this.actionEngine.releaseSpeechHeldEffects();
    this.callbacks.onSpeechEnd?.();
  }

  private effectLifetimeOptions(lifetime: EffectLifetime) {
    return {
      holdUntilSpeechEnd: lifetime.holdSpeechIndex !== null,
      capMs: lifetime.capMs,
      speed: this.callbacks.getPlaybackSpeed?.() ?? 1,
    };
  }

  /**
   * GTP V1.1 E2: no clip plays any more (ended, stopped, replaced). Running caps are
   * measured on it up to now, then count wall time × speed until the next clip starts.
   */
  private endActiveClip(): void {
    if (this.activeClip === null) return;
    this.actionEngine.rebaseEffectClocks();
    this.activeClip = null;
    this.actionEngine.rebaseEffectClocks();
  }

  private cancelActivePlaybackWork(): void {
    this.endActiveClip();
    this.audioPlayer.stop();
    this.cancelBrowserTTS();
    this.actionEngine.clearEffects();
    useCanvasStore.getState().pauseVideo();

    if (this.triggerDelayTimer) {
      clearTimeout(this.triggerDelayTimer);
      this.triggerDelayTimer = null;
    }
    if (this.speechTimer) {
      clearTimeout(this.speechTimer);
      this.speechTimer = null;
    }
    this.speechTimerRemaining = 0;
    this.clearInteractiveWait(); // GTP DG5: a jump leaves any pause or activity
    this.callbacks.onProactiveHide?.();
  }

  // ==================== GTP DG5: pauses and activities ====================

  /** Clears the authored pause and the activity wait, telling the UI (no-op when none). */
  private clearInteractiveWait(): void {
    this.armedRecheck = null; // D1: a jump or stop drops an armed recheck
    if (this.authoredPauseTimer) {
      clearTimeout(this.authoredPauseTimer);
      this.authoredPauseTimer = null;
    }
    this.authoredPauseRemaining = 0;
    if (this.authoredPause) {
      const id = this.authoredPause.id;
      this.authoredPause = null;
      this.callbacks.onAuthoredPauseEnd?.(id);
    }
    if (this.currentActivity) {
      const id = this.currentActivity.id;
      this.currentActivity = null;
      this.callbacks.onActivityEnd?.(id);
    }
  }

  private scheduleAuthoredPause(ms: number, generation: number): void {
    this.authoredPauseRemaining = ms;
    this.authoredPauseStart = Date.now();
    this.authoredPauseTimer = setTimeout(() => {
      if (!this.isCurrentGeneration(generation)) return;
      this.authoredPauseTimer = null;
      this.endAuthoredPause();
      if (this.mode === 'playing') this.processNext(generation);
    }, ms);
  }

  private endAuthoredPause(): void {
    if (this.authoredPauseTimer) {
      clearTimeout(this.authoredPauseTimer);
      this.authoredPauseTimer = null;
    }
    this.authoredPauseRemaining = 0;
    const id = this.authoredPause?.id;
    this.authoredPause = null;
    if (id !== undefined) this.callbacks.onAuthoredPauseEnd?.(id);
  }

  /** The id of the authored pause the lecture waits on, or null. */
  getAuthoredPauseId(): string | null {
    return this.authoredPause?.id ?? null;
  }

  /** The id of the activity the lecture waits on, or null. */
  getActiveActivityId(): string | null {
    return this.currentActivity?.id ?? null;
  }

  /**
   * GTP DG5-WP1 (FR-E4-02): the learner continues from an authored pause (a learner pause,
   * or ending a thinking interval early). Returns false when no pause is waiting.
   */
  continueAfterPause(): boolean {
    if (!this.authoredPause) return false;
    this.endAuthoredPause();
    if (this.mode === 'playing') this.processNext(this.playbackGeneration);
    return true;
  }

  /**
   * GTP fix-plan V1.1 D3-review-2: the SAME scene came back released (a held scene's attempt
   * released its solution; the held projection keeps every action id). Its actions replace
   * this engine's in place: the position is mapped by the id of the action last taken (the
   * open activity while the lecture waits on it), and the mode, timers, audio and the open
   * activity are untouched — so `completeActivity` then plays on into the released actions
   * after it, and only when playing. The lecture marks are those of the released prefix.
   * Returns false, changing nothing, for another scene, a multi-scene engine, a live or
   * interrupted lecture, a step whose drawings are still landing, or a position whose
   * action id is not in the released scene.
   */
  adoptScene(scene: Scene): boolean {
    const current = this.scenes[0];
    if (this.scenes.length !== 1 || !current || scene.id !== current.id) return false;
    if (
      this.mode === 'live' ||
      this.savedSceneIndex !== null ||
      this.pendingDrawings ||
      this.expandable?.step
    ) {
      return false;
    }
    const actions = scene.actions ?? [];
    let nextIndex = 0;
    if (this.actionIndex > 0) {
      const taken = (current.actions ?? [])[this.actionIndex - 1];
      const at = taken ? actions.findIndex((action) => action.id === taken.id) : -1;
      if (at < 0) return false;
      nextIndex = at + 1;
    }
    this.scenes = [scene];
    this.actionIndex = nextIndex;
    // F4-review m3: the action at `nextIndex` has not started (the lecture waits on the open
    // activity), so a mark whose `until` names it stays; the next processNext ends it on time.
    restoreLectureMarksAt(scene.id, actions, nextIndex, { untilPending: true });
    return true;
  }

  /**
   * GTP DG5-WP4: the activity `activityId` ended (answered, skipped, timed out or
   * acknowledged — its outcome is the runtime's record, never the engine's). The lecture
   * continues from the next action. Returns false for any other id.
   *
   * GTP fix-plan V1.1 D1: `recheck` (the panel's decision, from a recorded verdict) arms
   * this activity's authored recheck, which plays only when it is the very next action (it
   * is placed directly after the activity it names); the lecture then continues at the
   * authored next point. Ignored when the ended activity is itself a recheck (bounded).
   */
  completeActivity(activityId: string, options?: { recheck?: boolean }): boolean {
    if (!this.currentActivity || this.currentActivity.id !== activityId) return false;
    this.armedRecheck = options?.recheck && !this.currentActivity.recheck ? activityId : null;
    this.currentActivity = null;
    this.callbacks.onActivityEnd?.(activityId);
    if (this.mode === 'playing') this.processNext(this.playbackGeneration);
    return true;
  }

  private setMode(mode: EngineMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    // Expandable runtime: the viewer may pan and zoom whenever the lecture is not playing.
    // Leaving `playing` hands the view over: the record takes the teaching view at once.
    // Entering it clears the viewer's pan and zoom, and the canvas returns to that view.
    if (this.expandable) {
      setLectureBoardNavigable(mode !== 'playing');
      if (mode !== 'playing') this.presentCamera();
    }
    this.callbacks.onModeChange?.(mode);
  }

  private restoreSavedLectureState(): void {
    if (this.savedSceneIndex !== null && this.savedActionIndex !== null) {
      this.sceneIndex = this.savedSceneIndex;
      this.actionIndex = this.savedActionIndex;
      this.armedRecheck = this.savedRecheck; // D1-review M1
    }
    this.savedSceneIndex = null;
    this.savedActionIndex = null;
    this.savedRecheck = null;
    this.prepareLectureBoardResume();
  }

  /**
   * Whiteboard plan §5.10 (W2, R3-09). A question ended (or failed) while lecture drawings
   * were on the board (open, or closed by a cue): the board was dropped with the question,
   * so the cursor moves to the nearest jumpable speech at or before it, and the next
   * continue rebuilds the board from that prefix. The engine stays idle and a failed
   * question stays retryable, as before.
   */
  private prepareLectureBoardResume(): void {
    this.rebuildLectureBoardOnContinue = false;
    const actions = this.scenes[this.sceneIndex]?.actions ?? [];
    const cursor = this.actionIndex;
    if (!hasLectureBoardDrawingsBefore(actions, cursor)) return;
    const safe = getSafeSpeechAtOrBeforeActionIndex(actions, cursor);
    // Never back past a video, widget or discussion: resume in place there, as before.
    if (safe === null || !canJumpWithinReconstructablePrefix(actions, cursor, safe)) return;
    this.actionIndex = safe;
    this.rebuildLectureBoardOnContinue = true;
  }

  /** §5.4 step 4 (R3-08): a slide cue inside a board phase closes the lecture board. */
  private closeLectureBoardAtCue(action: Action): void {
    if (isLectureBoardCue(action) && isLectureBoardOpen()) closeLectureBoard();
  }

  /**
   * Get the current action, or null if playback is complete.
   * Advances sceneIndex automatically when a scene's actions are exhausted.
   * A scene with no actions yields one synthetic dwell beat (so the slide still
   * shows) instead of being skipped — see {@link resolvePlaybackCursor}.
   */
  private getCurrentAction(): { action: Action; sceneId: string } | null {
    const res = resolvePlaybackCursor(this.scenes, this.sceneIndex, this.actionIndex);
    if (!res) return null;
    this.sceneIndex = res.sceneIndex;
    this.actionIndex = res.actionIndex;
    return { action: res.action, sceneId: res.sceneId };
  }

  /**
   * Core processing loop: consume the next action.
   */
  private async processNext(generation: number = this.playbackGeneration): Promise<void> {
    if (this.mode !== 'playing' || !this.isCurrentGeneration(generation)) return;
    this.flushPendingDrawings();
    this.flushStep();

    // Check for scene boundary (fire scene change callback at start of each new scene)
    if (this.actionIndex === 0 && this.sceneIndex < this.scenes.length) {
      const scene = this.scenes[this.sceneIndex];
      // Expandable runtime: a new slide has a new board, so its state starts again.
      if (this.expandable) {
        this.expandable.format = boardFormatOf(
          (scene.actions ?? []) as unknown as BoardOperation[],
        );
        this.expandable.state = emptyBoardState(this.expandable.format);
      }
      this.actionEngine.clearEffects();
      resetLectureMarks(); // GTP DG4: a scene starts with no marks (no-op when none exist)
      this.callbacks.onSceneChange?.(scene.id);
      this.callbacks.onSpeakerChange?.('teacher');
    }

    const current = this.getCurrentAction();
    if (!current) {
      if (!this.isCurrentGeneration(generation)) return;
      // All scenes complete
      this.invalidatePlaybackGeneration();
      this.actionEngine.clearEffects();
      this.setMode('idle');
      this.callbacks.onComplete?.();
      return;
    }

    const { action } = current;

    // Notify progress BEFORE advancing the cursor so the snapshot points at
    // the current action.  On restore the same action will be replayed — this
    // is the desired behaviour for speech (user may have only heard half).
    // D1-review M1: emitted before the armed recheck is consumed, so it carries it.
    this.callbacks.onProgress?.(this.getSnapshot());

    // GTP fix-plan V1.1 D1: an armed recheck is good for this one action only.
    // D1-review M1: except on a replayed prefix (a return or restore before its original):
    // it stays armed up to the original, which is passed without asking it again.
    const armedRecheck = this.armedRecheck;
    const originalAt =
      armedRecheck === null
        ? -1
        : (this.scenes[this.sceneIndex]?.actions ?? []).findIndex((a) => a.id === armedRecheck);
    const replayedPrefix = originalAt >= 0 && this.actionIndex <= originalAt;
    if (!replayedPrefix) this.armedRecheck = null;

    this.actionIndex++;
    this.closeLectureBoardAtCue(action);
    // Expandable runtime: every dispatched action lands in the board's state, in stored
    // order. An entry of a step lands with its step (below); a speech changes nothing.
    if (this.expandable) {
      this.expandable.parked = null;
      if (!this.expandable.lost && !isLectureStepEntry(action as unknown as BoardOperation)) {
        this.landBoardEvent(this.expandable, this.actionIndex - 1, action);
      }
    }
    // GTP V1.1 E1: the marks whose `until` names this action end as it starts (a no-op for
    // every scene without `until`); its own mark, if any, plays next.
    endLectureMarksAt(
      current.sceneId,
      this.scenes[this.sceneIndex]?.actions ?? [],
      this.actionIndex - 1,
    );
    // D1-review M1: the original, passed on a replayed prefix without asking it again.
    // F4-review m2: only after the cue and mark rules above ran for it (a board cue still
    // closes the board, a mark whose `until` names the original still ends there).
    if (replayedPrefix && action.id === armedRecheck) {
      this.processNext(generation);
      return;
    }
    // Expandable runtime: a board that could not be rebuilt as the state fold describes it
    // was not published, and no board operation is dispatched for the rest of its lifetime.
    if (this.expandable?.lost && action.type.startsWith('wb_')) {
      this.processNext(generation);
      return;
    }

    switch (action.type) {
      case 'speech': {
        const speechAction = action as SpeechAction;
        const speechIndex = this.actionIndex - 1;
        this.callbacks.onSpeechStart?.(speechAction.text);

        // onEnded → processNext; if paused, resume() will call processNext
        this.audioPlayer.onEnded(() => {
          if (!this.isCurrentGeneration(generation)) return;
          this.finishSpeech();
          if (this.mode === 'playing') {
            this.processNext(generation);
          }
        });

        // Estimated reading time when no pre-generated audio (TTS disabled).
        // The estimate (CJK vs word-based pace, 2s floor, speed-adjusted) lives
        // in @/lib/choreography so the video exporter dwells identically.
        // Cancelled on pause; resume() calls processNext directly.
        const scheduleReadingTimer = () => {
          if (!this.isCurrentGeneration(generation)) return;
          const speed = this.callbacks.getPlaybackSpeed?.() ?? 1;
          const readingMs = estimateSpeechDurationMs(speechAction.text, { speed });
          this.speechTimerSpeed = this.currentSpeed();
          this.startSpeechTimer(readingMs, generation);
        };

        // A speech line with no text (e.g. a freshly inserted blank slide's
        // seeded clip, or one the user cleared) has nothing to synthesize —
        // route it straight to the reading timer for a short dwell. Speaking an
        // empty SpeechSynthesisUtterance doesn't reliably fire onend in Chromium,
        // which would hang playback on that slide.
        const hasText = !!speechAction.text.trim();

        // GTP V1.1 E-review (load-time residual): while this speech's clip loads no effect
        // cap runs; its start (or a failed load, the missing-audio path) releases them.
        const load = ++this.clipLoad;
        this.actionEngine.holdEffectClocks(true);
        const releaseLoad = () => {
          if (this.clipLoad === load) this.actionEngine.holdEffectClocks(false);
        };
        // Expandable runtime: the step of this speech knows which load is its clip's.
        const step = this.expandable?.step;
        if (step && step.speechIndex === speechIndex) step.load = load;

        this.audioPlayer
          // The legacy URL of an unconverted pair rides along as the
          // fallback of last resort; converted documents carry no audioUrl.
          .play(speechAction.audioId || '', (speechAction as LegacySpeechAction).audioUrl)
          .then((audioStarted) => {
            if (!this.isCurrentGeneration(generation)) {
              releaseLoad();
              return;
            }
            if (audioStarted) {
              // GTP V1.1 E2: from here effect caps count on this clip's media clock.
              this.endActiveClip();
              this.activeClip = ++this.clipCounter;
              this.actionEngine.rebaseEffectClocks();
              // The step landing in this speech now lands on this clip's media clock.
              if (this.pendingDrawings?.speechIndex === speechIndex) {
                this.pendingDrawings.clip = this.activeClip;
              }
              // Expandable runtime: the clip has really started, which is the step's clock
              // start. Nothing after entry 0 was armed before this moment.
              const started = this.expandable?.step;
              if (started && started.speechIndex === speechIndex) {
                this.startStepClock(started, { kind: 'clip', clip: this.activeClip, load });
              }
            }
            releaseLoad();
            if (!audioStarted) {
              // No pre-generated audio — try browser-native TTS only when it is
              // the selected provider AND actually enabled (opt-in, #665).
              const settings = useSettingsStore.getState();
              if (
                hasText &&
                settings.ttsEnabled &&
                settings.ttsProviderId === 'browser-native-tts' &&
                isTTSProviderEnabled(
                  'browser-native-tts',
                  settings.ttsProvidersConfig?.['browser-native-tts'],
                ) &&
                typeof window !== 'undefined' &&
                window.speechSynthesis
              ) {
                this.playBrowserTTS(speechAction, generation);
              } else {
                scheduleReadingTimer();
              }
            }
          })
          .catch((err) => {
            releaseLoad();
            if (!this.isCurrentGeneration(generation)) return;
            log.error('TTS error:', err);
            scheduleReadingTimer();
          });
        break;
      }

      case 'spotlight':
      case 'laser': {
        // Fire-and-forget visual effects via ActionEngine. DG1-WP2: the effect lives until
        // its following speech ends (or its cap), decided from this scene's action list.
        const sceneActions = this.scenes[this.sceneIndex]?.actions ?? [];
        const lifetime = planEffectLifetime(sceneActions, this.actionIndex - 1);
        this.actionEngine.execute(
          action,
          lifetime ? { effectLifetime: this.effectLifetimeOptions(lifetime) } : {},
        );
        this.callbacks.onEffectFire?.({
          kind: action.type,
          targetId: action.elementId,
          ...(action.type === 'spotlight'
            ? { dimOpacity: action.dimOpacity }
            : { color: action.color }),
        } as Effect);
        // Don't block — continue immediately (use queueMicrotask to avoid
        // stack overflow from deep synchronous recursion when many consecutive
        // spotlight/laser actions appear in sequence)
        queueMicrotask(() => {
          if (this.isCurrentGeneration(generation)) {
            this.processNext(generation);
          }
        });
        break;
      }

      case 'annotate':
      case 'reveal': {
        // GTP DG4-WP3 T3 / WP4 T1: scene-scoped marks, applied for the playing scene and
        // never blocking (like the effects above).
        applyLectureMark(current.sceneId, action);
        queueMicrotask(() => {
          if (this.isCurrentGeneration(generation)) this.processNext(generation);
        });
        break;
      }

      case 'pause': {
        // GTP DG5-WP1 (FR-E4-01/02): a real interval. The canvas and every alive effect stay
        // (an effect's lifetime runs to its following speech, DG1-WP2). Wall-clock: the
        // playback speed does not shorten a thinking interval.
        const pause = action as PauseAction;
        const ms = authoredPauseMs(pause);
        const waitsForLearner = pause.resume === 'learner' && !!this.callbacks.onAuthoredPauseStart;
        if (!waitsForLearner && ms <= 0) {
          this.processNext(generation);
          return;
        }
        // GTP V1.1 P6 (V11-03): a learner-ended pause is an unbounded wait, matching
        // `effectsAliveAt`'s `isUnboundedWait`. Clear capped effects (laser, cap-only
        // spotlight) while keeping uncapped speech-held spotlights alive.
        if (waitsForLearner) {
          this.actionEngine.clearCappedEffects();
        }
        this.authoredPause = { id: pause.id, resume: waitsForLearner ? 'learner' : 'auto' };
        this.callbacks.onAuthoredPauseStart?.({
          id: pause.id,
          sceneId: current.sceneId,
          purpose: pause.purpose,
          resume: pause.resume,
          ...(typeof pause.durationMs === 'number' ? { durationMs: pause.durationMs } : {}),
        });
        if (!waitsForLearner) this.scheduleAuthoredPause(ms, generation);
        break;
      }

      case 'activity': {
        // GTP DG5-WP4: the lecture waits until the runtime calls completeActivity(). A
        // consumer with no activity UI skips it (today's behaviour for an unknown action).
        const activity = action as ActivityAction;
        // GTP fix-plan V1.1 D1: an authored recheck is skipped in the normal flow; it plays
        // only right after the activity it names ended with a recheck decision.
        const recheck = activity.conditional !== undefined;
        if (
          !this.callbacks.onActivityStart ||
          (recheck && armedRecheck !== activity.conditional?.after)
        ) {
          this.processNext(generation);
          return;
        }
        // GTP V1.1 P6 (V11-03): an in-slide activity is an unbounded interactive wait;
        // clear capped effects explicitly so short (~200 ms) waits match seek semantics.
        this.actionEngine.clearCappedEffects();
        this.currentActivity = recheck
          ? { id: activity.id, recheck: true, after: activity.conditional!.after }
          : { id: activity.id };
        this.callbacks.onActivityStart({
          id: activity.id,
          sceneId: current.sceneId,
          action: activity,
        });
        break;
      }

      case 'discussion': {
        const discussionAction = action as DiscussionAction;
        // Check if already consumed
        if (this.consumedDiscussions.has(discussionAction.id)) {
          this.processNext(generation);
          return;
        }
        // Skip if the discussion's agent isn't in the user's selected list
        if (
          discussionAction.agentId &&
          this.callbacks.isAgentSelected &&
          !this.callbacks.isAgentSelected(discussionAction.agentId)
        ) {
          this.markDiscussionConsumed(discussionAction.id);
          this.processNext(generation);
          return;
        }

        // 3s delay before showing ProactiveCard (allows previous speech to finish naturally)
        const trigger: TriggerEvent = {
          id: discussionAction.id,
          question: discussionAction.topic,
          prompt: discussionAction.prompt,
          agentId: discussionAction.agentId,
        };

        this.triggerDelayTimer = setTimeout(() => {
          if (!this.isCurrentGeneration(generation)) return;
          this.triggerDelayTimer = null;
          if (this.mode !== 'playing') return; // Cancelled if user paused/stopped
          this.currentTrigger = trigger;
          this.callbacks.onProactiveShow?.(trigger);
          // Engine pauses here — user calls confirmDiscussion() or skipDiscussion()
        }, DISCUSSION_TRIGGER_DELAY_MS);
        break;
      }

      case 'wb_draw_text':
      case 'wb_draw_shape':
      case 'wb_draw_latex':
      case 'wb_draw_table':
      case 'wb_draw_line':
      case 'wb_transform': {
        if (this.expandable) {
          // Expandable runtime: a run a speech follows is a step; any other drawing lands
          // at its own dispatch, as one camera event.
          if (this.stepWhileSpeaking(this.expandable, action, generation)) break;
          this.landBoardEvent(this.expandable, this.actionIndex - 1, action);
        } else if (this.drawWhileSpeaking(action, generation)) break;
        await this.executeBoard(action, {
          origin: 'lecture',
          ...this.formationOption(action, true),
        });
        if (!this.isCurrentGeneration(generation)) return;
        if (this.mode === 'playing') this.processNext(generation);
        break;
      }

      case 'wb_refer': {
        // A reference is read on the expandable runtime only: as an entry of its step, or,
        // outside a step, resolved at its own dispatch. The engine continues at once. The
        // legacy runtime skips it, like a type it does not know, without opening the board.
        if (this.expandable) {
          if (this.stepWhileSpeaking(this.expandable, action, generation)) break;
          this.landBoardEvent(this.expandable, this.actionIndex - 1, action);
          this.writeBoardRecord(this.expandable);
        }
        this.processNext(generation);
        break;
      }

      case 'play_video':
      case 'wb_open':
      case 'wb_draw_chart':
      case 'wb_draw_code':
      case 'wb_edit_code':
      case 'wb_clear':
      case 'wb_delete':
      case 'wb_close':
      case 'widget_highlight':
      case 'widget_setState':
      case 'widget_annotation':
      case 'widget_reveal': {
        // Synchronous actions — await completion, then continue. GTP V1.1 E2: a lecture
        // `wb_open` waits its open time in media time (the playback speed).
        await this.executeBoard(action, {
          origin: 'lecture',
          ...(action.type === 'wb_open' ? { speed: this.currentSpeed() } : {}),
        });
        if (!this.isCurrentGeneration(generation)) return;
        if (this.mode === 'playing') {
          this.processNext(generation);
        }
        break;
      }

      default:
        // Unknown action, skip
        this.processNext(generation);
        break;
    }
  }

  /**
   * Owner, 22 Nov 2026: the teacher writes while speaking. A run of lecture drawings that
   * its speech follows starts that speech at once: the first drawing lands now and the
   * rest one by one while the speech plays. A seek, interrupt, scene switch or stop (a new
   * generation or a fenced board) drops the drawings not yet drawn. Returns false, and
   * changes nothing, when no speech follows the run.
   */
  private drawLecture(
    drawing: Action,
    animate = false,
    timing?: { fit: number; speed: number },
  ): void {
    const formed = animate ? lectureFormationOf(drawing) : null;
    void this.actionEngine.execute(drawing, {
      origin: 'lecture',
      silent: true,
      ...this.formationOption(drawing, animate),
      // GTP V1.1 E2 (WB01): its parts form in media time, fitted to the clip it lands in.
      ...(formed && timing ? { formationPartMs: (formed.partMs * timing.fit) / timing.speed } : {}),
    });
    if (formed && timing) this.formationSpeed = timing.speed;
  }

  /**
   * GTP V1.1 E2: a speed change while a step's drawings are still landing. Each waiting
   * drawing keeps the media time it had left and lands at the new speed.
   */
  private reschedulePendingDrawings(speed: number): void {
    const pending = this.pendingDrawings;
    if (!pending) return;
    const now = Date.now();
    const previous = pending.speed;
    pending.speed = speed;
    if (pending.frozen) {
      // Paused: only the wall time each drawing will need on resume changes.
      pending.frozen = pending.frozen.map((left) =>
        left === null ? null : (left * previous) / speed,
      );
      return;
    }
    pending.due.forEach((due, i) => {
      if (due === null) return;
      clearTimeout(pending.timers[i]);
      const wall = (Math.max(0, due - now) * previous) / speed;
      this.armPendingDrawing(pending, i, wall);
    });
  }

  /** GTP V1.1 E2: playback paused; the step's waiting drawings keep the time they had left. */
  private freezePendingDrawings(): void {
    const pending = this.pendingDrawings;
    if (!pending || pending.frozen) return;
    const now = Date.now();
    pending.frozen = pending.due.map((due, i) => {
      if (due === null) return null;
      clearTimeout(pending.timers[i]);
      return Math.max(0, due - now);
    });
  }

  /** GTP V1.1 E2: playback resumed; the frozen drawings land on with the time they had left. */
  private resumePendingDrawings(): void {
    const pending = this.pendingDrawings;
    if (!pending?.frozen) return;
    const frozen = pending.frozen;
    pending.frozen = null;
    if (pending.fence !== lectureBoardEpoch()) return;
    pending.generation = this.playbackGeneration;
    frozen.forEach((left, i) => {
      if (left !== null) this.armPendingDrawing(pending, i, left);
    });
  }

  private armPendingDrawing(
    pending: NonNullable<PlaybackEngine['pendingDrawings']>,
    i: number,
    wallMs: number,
  ): void {
    pending.due[i] = Date.now() + wallMs;
    pending.timers[i] = setTimeout(() => {
      pending.due[i] = null;
      // A pause skips the timer: the drawing then lands when the speech ends.
      if (!this.isCurrentGeneration(pending.generation) || pending.fence !== lectureBoardEpoch()) {
        return;
      }
      // GTP V1.1 E2 (lead ruling, 6 Dec): the wall timer is an estimate; on the step's clip
      // the media clock decides. A clip behind its offset (stalled, or started late) holds
      // the drawing until the clip reaches it. No clip (reading timer, browser speech):
      // the wall estimate stands.
      const clock = pending.clip === null ? null : this.mediaClockNow();
      if (clock && clock.clip === pending.clip) {
        const left = (pending.mediaDue[i] ?? 0) - clock.ms;
        if (left > DRAW_MEDIA_TOLERANCE_MS) {
          this.armPendingDrawing(pending, i, left / pending.speed);
          return;
        }
      }
      const drawing = pending.drawings.shift();
      if (drawing) this.drawLecture(drawing, true, pending);
    }, wallMs);
  }

  /**
   * GTP DG4-L5: only a formed drawing landing in linear play forms part by part; a flush
   * (the speech already ended) or a seek replay writes it final at once. A drawing without
   * formation is executed exactly as before.
   */
  private formationOption(drawing: Action, animate: boolean): { formation?: 'animate' } {
    // GTP DG4-L6 T3: a transform in linear play cross-fades from the value it replaces.
    const animates = lectureFormationOf(drawing) !== null || drawing.type === 'wb_transform';
    return animate && animates ? { formation: 'animate' } : {};
  }

  /**
   * W2 review: a step whose speech ends before all its drawings landed draws the rest at
   * once, before the next Action runs. A late drawing therefore never reopens the board
   * after its clear, close or a slide cue, and linear play keeps every drawing a prefix
   * replay has. A seek, interrupt, scene switch or stop (a new fence) drops them instead.
   */
  private flushPendingDrawings(): void {
    const pending = this.pendingDrawings;
    if (!pending || this.actionIndex <= pending.speechIndex) return;
    this.pendingDrawings = null;
    pending.timers.forEach(clearTimeout);
    if (pending.fence !== lectureBoardEpoch()) return;
    pending.drawings.splice(0).forEach((drawing) => this.drawLecture(drawing));
  }

  private drawWhileSpeaking(first: Action, generation: number): boolean {
    const actions = this.scenes[this.sceneIndex]?.actions ?? [];
    let end = this.actionIndex; // the cursor is already past `first`
    while (end < actions.length && LECTURE_DRAWINGS.has(actions[end].type)) end++;
    if (actions[end]?.type !== 'speech') return false;

    const drawings = actions.slice(this.actionIndex, end);
    const step = [first, ...drawings];
    // GTP V1.1 E2 (WB01): a formed step is fitted to the clip it lands in (the measured
    // clip duration where present, else the text estimate); every offset is media time.
    const fit = lectureStepFitFactor(step, speechClipMediaMs(actions[end] as SpeechAction));
    const pending: NonNullable<PlaybackEngine['pendingDrawings']> = {
      speechIndex: end,
      fence: lectureBoardEpoch(),
      drawings,
      timers: [],
      due: [],
      speed: this.currentSpeed(),
      fit,
      generation,
      frozen: null,
      mediaDue: [],
      clip: null,
    };
    this.actionIndex = end;
    this.pendingDrawings = pending;
    // GTP DG4-L5: with a formed drawing in the step, the next one waits for it to finish
    // forming (cumulative offsets); without formation the offsets stay (i + 1) · stagger.
    const offsets = step.some((drawing) => lectureFormationOf(drawing) !== null)
      ? lectureDrawOffsets(step, LECTURE_DRAW_STAGGER_MS).slice(1)
      : null;
    this.drawLecture(first, true, pending);
    pending.drawings.forEach((_, i) => {
      const mediaMs = offsets ? offsets[i]! : (i + 1) * LECTURE_DRAW_STAGGER_MS;
      pending.mediaDue[i] = mediaMs * fit;
      this.armPendingDrawing(pending, i, (mediaMs * fit) / pending.speed);
    });
    queueMicrotask(() => {
      if (this.isCurrentGeneration(generation) && this.mode === 'playing') {
        this.processNext(generation);
      }
    });
    return true;
  }

  // ==================== The expandable runtime: board lifetime ====================

  /**
   * A lecture board lifetime starts: the runtime provider is called, once, and its answer
   * is kept until the next lifetime starts. Returns the lifetime when it runs the
   * expandable runtime, which needs this engine's provider and the action engine's own to
   * agree; null for the legacy runtime, which then takes none of the paths below.
   */
  private beginBoardLifetime(): ExpandableBoardLifetime | null {
    this.endBoardLifetime();
    this.boardLifetimeBegun = true;
    if (this.lectureBoardRuntime() !== 'expandable') return null;
    if (this.actionEngine.beginLectureBoardLifetime() !== 'expandable') return null;
    const actions = this.scenes[this.sceneIndex]?.actions ?? [];
    const format = boardFormatOf(actions as unknown as BoardOperation[]);
    const lifetime: ExpandableBoardLifetime = {
      format,
      window: { height: lectureBoardWindowHeight() },
      state: emptyBoardState(format),
      step: null,
      camera: { presenter: null, pending: null, queue: [] },
      logged: new Set(),
      parked: null,
      lost: false,
      unwatch: watchLectureBoardPresentation({
        presented: (frame) => this.boardFramePresented(lifetime, frame),
        ended: (boardId) => this.boardPresentationEnded(lifetime, boardId),
      }),
    };
    this.expandable = lifetime;
    return lifetime;
  }

  /**
   * A lifetime that starts without a seek's reset (a first play, a restart, a play after a
   * question). The expandable runtime starts on a record of its own, and no lifetime
   * writes to a record the other runtime left behind.
   */
  private startBoardLifetime(): void {
    const expandable = this.beginBoardLifetime();
    const record = useCanvasStore.getState().lectureBoard;
    if (record && (expandable !== null || record.runtime === 'expandable')) endLectureBoard();
  }

  /** The lifetime in progress is over: its step's timers and its camera queue go with it. */
  private endBoardLifetime(): void {
    this.boardLifetimeBegun = false;
    const lifetime = this.expandable;
    if (!lifetime) return;
    this.expandable = null;
    if (lifetime.step) this.disarmStep(lifetime.step);
    lifetime.unwatch();
  }

  /** The board's state in the lifetime in progress on the expandable runtime, or null. */
  getLectureBoardState(): BoardState | null {
    return this.expandable?.state ?? null;
  }

  /** What a lecture board operation of this lifetime carries to the action engine. */
  private expandableOperation(lifetime: ExpandableBoardLifetime): ExpandableBoardOperation {
    // The state right after this operation's landing: later landings do not move a label
    // this operation places.
    const state = lifetime.state;
    return {
      format: lifetime.format,
      labelBox: (labelId) => state.live.get(labelId)?.box ?? null,
    };
  }

  /**
   * Runs one lecture board operation. On the expandable runtime the board it opened, if it
   * opened one, exists as soon as `execute` returns, and its element is written later: the
   * landing's height and view are therefore written before its element.
   */
  private executeBoard(action: Action, options: ActionExecutionOptions): Promise<void> {
    const lifetime = this.expandable;
    if (!lifetime) return this.actionEngine.execute(action, options);
    const run = this.actionEngine.execute(action, {
      ...options,
      expandable: this.expandableOperation(lifetime),
    });
    this.writeBoardRecord(lifetime);
    return run;
  }

  /** The record takes what the state says of it: its height, who may move it, its view. */
  private writeBoardRecord(lifetime: ExpandableBoardLifetime): void {
    setLectureBoardExtent(lifetime.state.extent);
    setLectureBoardNavigable(this.mode !== 'playing');
    this.presentCamera();
  }

  /**
   * One action lands in the board's state: `applyBoardEvent`, the one transition function a
   * seek folds too. A drawing, a transform, a delete and a reference are one camera event
   * each. `moveMs` bounds that event's eased move.
   */
  private landBoardEvent(
    lifetime: ExpandableBoardLifetime,
    index: number,
    action: Action,
    moveMs?: number,
  ): void {
    const before = lifetime.state;
    lifetime.state = applyBoardEvent(before, {
      type: 'land',
      index,
      action: action as unknown as BoardOperation,
      window: lifetime.window,
    });
    if (lifetime.state.events === before.events) return;
    const event = lifetime.state.events[lifetime.state.events.length - 1]!;
    this.logReferMissing(action, event);
    this.logCameraLimitation(lifetime, event);
    lifetime.camera.queue.push({
      view: event.view,
      ...(moveMs !== undefined ? { moveMs } : {}),
      elementIds: event.target?.elementIds ?? [],
      kept: action.type === 'wb_delete',
    });
  }

  /**
   * A reference is resolved against the board's state at its own landing: every earlier
   * entry of its step has landed in the state by then, whatever their executors have
   * written so far. An id that is malformed or not on the board is ignored, and one line
   * is logged for the reference; so is a reference that names nothing.
   */
  private logReferMissing(action: Action, event: BoardCameraEvent): void {
    if (action.type !== 'wb_refer') return;
    const ids = (action as { elementIds?: unknown }).elementIds;
    if (!Array.isArray(ids) || ids.length === 0 || (event.missing?.length ?? 0) > 0) {
      log.warn('WB_REFER_TARGET_MISSING');
    }
  }

  /** A target the camera cannot follow part by part is logged once, by its code and rule. */
  private logCameraLimitation(lifetime: ExpandableBoardLifetime, event: BoardCameraEvent): void {
    if (!event.limitation) return;
    const key =
      event.limitation === 'camera.unsequenced'
        ? `${event.limitation}:${event.index}`
        : `${event.limitation}:${(event.target?.elementIds ?? []).join(',')}`;
    if (lifetime.logged.has(key)) return;
    lifetime.logged.add(key);
    log.warn('WB_CAMERA_TARGET_OVERSIZED', event.limitation);
  }

  // ==================== The expandable runtime: camera presentation ====================

  /**
   * Gives the record the next teaching view to present.
   *
   * The state holds the logical view, which every landing has already advanced. The record
   * is given one view at a time: the next one only when a frame painted for the last one
   * has been reported, so each focus is on screen before the camera goes on to the next.
   * Nothing waits for this: no landing, no speech and no cursor.
   *
   * - A view the record already has is served at once: the painted window covers it.
   * - A focus none of whose drawings is on the board any more is passed over.
   * - With no canvas presenting the board, or while the lecture is not playing (the viewer
   *   holds the view), nothing is kept: the record takes the state's view at once.
   */
  private presentCamera(): void {
    const lifetime = this.expandable;
    if (!lifetime) return;
    const camera = lifetime.camera;
    const record = useCanvasStore.getState().lectureBoard;
    if (!record || record.runtime !== 'expandable') {
      camera.queue.length = 0;
      camera.pending = null;
      return;
    }
    const boardId = record.whiteboard.id;
    if (camera.pending && camera.pending.boardId !== boardId) camera.pending = null;
    if (camera.presenter !== boardId || this.mode !== 'playing') {
      // A view handed over to the viewer carries no bound: the return on resume is a move
      // of its own.
      const last = this.mode === 'playing' ? camera.queue[camera.queue.length - 1] : undefined;
      camera.queue.length = 0;
      camera.pending = null;
      setLectureBoardView(lifetime.state.view, last?.moveMs);
      return;
    }
    while (camera.pending === null && camera.queue.length > 0) {
      const focus = camera.queue.shift()!;
      const live =
        focus.kept ||
        focus.elementIds.length === 0 ||
        focus.elementIds.some((id) => lifetime.state.live.has(id));
      // The last focus is always taken: the record ends at the state's view.
      if (!live && camera.queue.length > 0) continue;
      if (record.view === focus.view) continue;
      setLectureBoardView(focus.view, focus.moveMs);
      camera.pending = { boardId, view: focus.view };
    }
  }

  /** The canvas painted a frame of a board for a teaching view. */
  private boardFramePresented(lifetime: ExpandableBoardLifetime, frame: LectureBoardFrame): void {
    if (this.expandable !== lifetime) return;
    const record = useCanvasStore.getState().lectureBoard;
    // A frame of an earlier board serves nothing.
    if (!record || record.whiteboard.id !== frame.boardId) return;
    const camera = lifetime.camera;
    camera.presenter = frame.boardId;
    const height = lectureBoardWindowHeight();
    if (height !== lifetime.window.height) {
      this.refoldWindow(lifetime, height);
      return;
    }
    if (camera.pending?.boardId === frame.boardId && camera.pending.view === frame.view) {
      camera.pending = null;
    }
    this.presentCamera();
  }

  /** The canvas stopped presenting a board: its views are written through from now. */
  private boardPresentationEnded(lifetime: ExpandableBoardLifetime, boardId: string): void {
    if (this.expandable !== lifetime || lifetime.camera.presenter !== boardId) return;
    lifetime.camera.presenter = null;
    this.presentCamera();
  }

  /**
   * The container was resized: the view is the fold of the same ordered camera events in
   * the new window. No executor is replayed and nothing is animated.
   */
  private refoldWindow(lifetime: ExpandableBoardLifetime, height: number): void {
    lifetime.window = { height };
    let view = 0;
    let target: BoardBox | null = null;
    const events = lifetime.state.events.map((event): BoardCameraEvent => {
      const move = advanceTeachingView(view, event.target, lifetime.window, event.extent);
      view = move.view;
      target = move.box ?? target;
      const { limitation: _earlier, ...kept } = event;
      return {
        ...kept,
        view: move.view,
        ...(move.limitation ? { limitation: move.limitation } : {}),
      };
    });
    lifetime.state = { ...lifetime.state, events, view, target };
    lifetime.camera.queue.length = 0;
    lifetime.camera.pending = null;
    setLectureBoardView(view, 0);
  }

  // ==================== The expandable runtime: the step and its clock ====================

  /**
   * The cue of a step: `first` starts an unbroken run of drawings, transforms and
   * references that a speech follows. The board's height is raised to hold the whole step,
   * entry 0 lands now, and the speech starts at once. The later entries get their offsets
   * from the schedule and no timer: nothing is armed before the step's clock starts.
   * Returns false, and changes nothing, when no speech follows the run.
   */
  private stepWhileSpeaking(
    lifetime: ExpandableBoardLifetime,
    first: Action,
    generation: number,
  ): boolean {
    const actions = this.scenes[this.sceneIndex]?.actions ?? [];
    const stored = actions as unknown as BoardOperation[];
    let speechIndex = this.actionIndex; // the cursor is already past `first`
    while (speechIndex < actions.length && isLectureStepEntry(stored[speechIndex])) speechIndex++;
    if (actions[speechIndex]?.type !== 'speech') return false;

    const run = lectureStepRun(stored, speechIndex);
    const start = Math.max(run.start, this.actionIndex - 1);
    const entries = actions.slice(start, run.end);
    const schedule = lectureStepSchedule(
      entries,
      speechClipMediaMs(actions[speechIndex] as SpeechAction),
      lifetime.format,
    );
    const step: ExpandableStep = {
      start,
      speechIndex,
      entries,
      landed: 0,
      offsets: schedule.offsets,
      factor: schedule.factor,
      fitted: schedule.fitted,
      tolerance: lifetime.format === 'legacy' ? DRAW_MEDIA_TOLERANCE_MS : 0,
      fence: lectureBoardEpoch(),
      generation,
      speed: this.currentSpeed(),
      load: null,
      clock: null,
      timers: entries.map(() => null),
      seen: entries.map(() => null),
    };
    this.actionIndex = speechIndex;
    lifetime.step = step;
    lifetime.state = applyBoardEvent(lifetime.state, {
      type: 'reserve',
      entries: entries as unknown as BoardOperation[],
    });
    this.landStepEntry(lifetime, step, 0, true);
    queueMicrotask(() => {
      if (this.isCurrentGeneration(generation) && this.mode === 'playing') {
        this.processNext(generation);
      }
    });
    return true;
  }

  /**
   * One entry of the step lands: its change of the state, its camera event, and its
   * executor. `animate`: it lands at its own moment in linear play, so a formed drawing
   * forms part by part; an entry the sentence end flushes is written in its final form.
   */
  private landStepEntry(
    lifetime: ExpandableBoardLifetime,
    step: ExpandableStep,
    k: number,
    animate: boolean,
  ): void {
    const action = step.entries[k]!;
    if (step.timers[k]) clearTimeout(step.timers[k]!);
    step.timers[k] = null;
    step.landed = k + 1;
    // The eased move to this entry is over before the next one lands, where the time
    // between them allows: the destination is then painted before the next focus is due.
    let moveMs: number | undefined;
    if (k + 1 < step.entries.length) {
      const until = animate
        ? (step.offsets[k + 1]! - (this.stepPosition(step) ?? 0)) / step.speed
        : 0;
      moveMs = Math.max(0, until - CAMERA_PAINT_RESERVE_MS);
    }
    this.landBoardEvent(lifetime, step.start + k, action, moveMs);
    if (action.type === 'wb_refer') {
      // A reference changes no element: it was resolved in the state, and only the view
      // it asks for goes to the record.
      this.writeBoardRecord(lifetime);
      return;
    }
    const formed = animate ? lectureFormationOf(action) : null;
    void this.executeBoard(action, {
      origin: 'lecture',
      silent: true,
      ...this.formationOption(action, animate),
      // Its parts form in media time, fitted to the clip the step lands in.
      ...(formed ? { formationPartMs: (formed.partMs * step.factor) / step.speed } : {}),
    });
    if (formed) this.formationSpeed = step.speed;
  }

  /**
   * Where the step's clock stands, in media ms, or null when it cannot be read: no clock
   * yet, or a clip that is no longer the active one.
   */
  private stepPosition(step: ExpandableStep): number | null {
    const clock = step.clock;
    if (!clock) return null;
    if (clock.kind === 'stopwatch') {
      return clock.media + (clock.since === null ? 0 : (Date.now() - clock.since) * step.speed);
    }
    if (clock.clip !== null) {
      const now = this.mediaClockNow();
      return now && now.clip === clock.clip ? now.ms : null;
    }
    // A clip a resume attached to: the audio the player still holds for the step's speech.
    if (this.clipLoad !== clock.load || !this.audioPlayer.hasActiveAudio()) return null;
    const read = (this.audioPlayer as Partial<AudioPlayer>).getCurrentTime;
    const ms = typeof read === 'function' ? read.call(this.audioPlayer) : Number.NaN;
    return Number.isFinite(ms) ? ms : null;
  }

  /**
   * The step's clock has really started: a clip that plays, browser speech that speaks, or
   * the reading timer. A speech has one clock, the one whose signal arrives first. A fitted
   * step without formation on the clip clock is computed again here, once, with the clip
   * length the player reports when that is a finite number above 0. Then every waiting
   * entry is armed from the clock's position.
   */
  private startStepClock(step: ExpandableStep, clock: StepClock): void {
    if (step.clock) return;
    step.clock = clock;
    if (clock.kind === 'clip' && step.fitted && this.expandable) {
      const read = (this.audioPlayer as Partial<AudioPlayer>).getDuration;
      const reported = typeof read === 'function' ? read.call(this.audioPlayer) : Number.NaN;
      if (Number.isFinite(reported) && reported > 0) {
        const again = lectureStepSchedule(step.entries, reported, this.expandable.format);
        step.offsets = again.offsets;
        step.factor = again.factor;
      }
    }
    step.fitted = false;
    this.armStep(step);
  }

  /**
   * Browser speech spoke, or the reading timer was started: the fallback clock is a
   * stopwatch of media time. Its first signal starts it at 0. A later one (the next chunk,
   * a chunk spoken again after a pause, the timer started again on resume) lets it run on
   * and never sets it back.
   */
  private runStepStopwatch(): void {
    const step = this.expandable?.step;
    if (!step || step.speechIndex !== this.actionIndex - 1) return;
    if (!step.clock) {
      this.startStepClock(step, { kind: 'stopwatch', media: 0, since: Date.now() });
      return;
    }
    if (step.clock.kind !== 'stopwatch' || step.clock.since !== null) return;
    step.clock.since = Date.now();
    this.armStep(step);
  }

  /** Arms every waiting entry for the media time its offset is ahead of the clock. */
  private armStep(step: ExpandableStep): void {
    this.disarmStep(step);
    if (this.mode !== 'playing') return;
    const position = this.stepPosition(step);
    if (position === null) return;
    for (let k = step.landed; k < step.entries.length; k++) {
      this.armStepEntry(step, k, Math.max(0, (step.offsets[k]! - position) / step.speed));
    }
  }

  private disarmStep(step: ExpandableStep): void {
    step.timers.forEach((timer, k) => {
      if (timer) clearTimeout(timer);
      step.timers[k] = null;
    });
  }

  private armStepEntry(step: ExpandableStep, k: number, wallMs: number): void {
    step.timers[k] = setTimeout(() => this.wakeStepEntry(step, k), wallMs);
  }

  /**
   * A wake-up is a check, not a landing. The entry is due only when the clock has reached
   * its offset; otherwise it is armed again for what is left, and no sooner than
   * `STEP_STALL_RECHECK_MS` later when the clock has not moved since its last wake-up. So a
   * clip that starts cold or buffers in the middle holds its entries until it moves, and
   * nothing catches up by the wall clock. A clock that cannot be read any more lands
   * nothing here: the entry lands when the sentence ends.
   *
   * When the entry is due, every earlier entry that has not landed lands first, in stored
   * order, then the entry itself. A timer never lands an entry that comes after its own.
   */
  private wakeStepEntry(step: ExpandableStep, k: number): void {
    step.timers[k] = null;
    const lifetime = this.expandable;
    if (!lifetime || lifetime.step !== step || k < step.landed) return;
    if (!this.isCurrentGeneration(step.generation) || step.fence !== lectureBoardEpoch()) return;
    const position = this.stepPosition(step);
    if (position === null) return;
    const left = step.offsets[k]! - position;
    if (left > step.tolerance) {
      const stalled = step.seen[k] === position;
      step.seen[k] = position;
      const wall = left / step.speed;
      this.armStepEntry(step, k, stalled ? Math.max(STEP_STALL_RECHECK_MS, wall) : wall);
      return;
    }
    for (let entry = step.landed; entry <= k; entry++) {
      this.landStepEntry(lifetime, step, entry, true);
    }
  }

  /** Playback paused: the timers are cleared and each waiting entry keeps its offset. */
  private pauseStep(): void {
    const step = this.expandable?.step;
    if (!step) return;
    this.disarmStep(step);
    const clock = step.clock;
    if (clock?.kind === 'stopwatch' && clock.since !== null) {
      clock.media += (Date.now() - clock.since) * step.speed;
      clock.since = null;
    }
  }

  /**
   * Playback resumed. A clip clock arms the waiting entries again from its position. A step
   * with no clock yet (a pause during the load of its clip) takes the audio the player
   * still holds for its own speech as its clip clock: this resume is its clock start. A
   * stopwatch runs on at its own next signal.
   */
  private resumeStep(): void {
    const step = this.expandable?.step;
    if (!step || step.fence !== lectureBoardEpoch()) return;
    step.generation = this.playbackGeneration;
    step.speed = this.currentSpeed();
    if (step.clock?.kind === 'clip') {
      this.armStep(step);
    } else if (
      !step.clock &&
      step.load !== null &&
      step.load === this.clipLoad &&
      this.audioPlayer.hasActiveAudio()
    ) {
      this.startStepClock(step, { kind: 'clip', clip: null, load: step.load });
    }
  }

  /**
   * The playback speed changed. Offsets are media time, so none of them changes: the
   * stopwatch counts at the new speed from now, and each waiting entry is armed again from
   * the clock's position at the new speed.
   */
  private respeedStep(speed: number): void {
    const step = this.expandable?.step;
    if (!step) return;
    const clock = step.clock;
    if (clock?.kind === 'stopwatch' && clock.since !== null) {
      const now = Date.now();
      clock.media += (now - clock.since) * step.speed;
      clock.since = now;
    }
    step.speed = speed;
    if (step.timers.some((timer) => timer !== null)) this.armStep(step);
  }

  /**
   * The sentence ended: the next action is being dispatched. Entries still waiting land at
   * once, in stored order, each with its own camera event, in their final form. The board
   * is then settled, so an element still forming shows its final value at the sentence
   * boundary. A seek, an interrupt, a slide change or a stop (a new fence) drops them.
   */
  private flushStep(): void {
    const lifetime = this.expandable;
    const step = lifetime?.step;
    if (!lifetime || !step || this.actionIndex <= step.speechIndex) return;
    lifetime.step = null;
    this.disarmStep(step);
    if (step.fence !== lectureBoardEpoch()) return;
    for (let k = step.landed; k < step.entries.length; k++) {
      this.landStepEntry(lifetime, step, k, false);
    }
    settleLectureBoard();
  }

  // ==================== The expandable runtime: reconstruction ====================

  /**
   * Rebuilds the board for a seek, a replay or a resume. The board operations before
   * `cursor` are replayed silently into a draft, in slices that give the event loop back,
   * so nothing of a board in the middle of its rebuild is in the store. The state there is
   * the fold of the stored list, which is the authority for the lifecycle, the drawings on
   * the board, the height and the view; the draft supplies the rendered elements. When the
   * two agree, one store write publishes the board. When they do not, nothing is published.
   *
   * Returns false when a newer operation took over during the replay: the draft is dropped.
   */
  private async reconstructLectureBoard(
    lifetime: ExpandableBoardLifetime,
    actions: readonly Action[],
    cursor: number,
    generation: number,
    autoplay: boolean,
  ): Promise<boolean> {
    const stored = actions as unknown as BoardOperation[];
    const draft = createLectureBoardDraft();
    // A fold stepped beside the executors: where a connector's label goes at each landing,
    // and which drawing each executor should have left on the board.
    let beside = emptyBoardState(lifetime.format);
    const storedIds = new Set<string>();
    const skipped = new Set<string>();
    const skippedUnnamed = new Set<object>();
    let replayed = 0;
    for (let i = 0; i < cursor; i++) {
      // The check of a reconstruction's owner, before each slice and each operation.
      if (!this.isCurrentGeneration(generation)) return false;
      const action = actions[i]!;
      const before = beside;
      beside = applyBoardEvent(before, {
        type: 'land',
        index: i,
        action: stored[i]!,
        window: lifetime.window,
      });
      if (!isWhiteboardPlaybackAction(action)) {
        // R3-08: a slide cue inside a board phase closes the board, here the draft.
        if (isLectureBoardCue(action) && isLectureBoardOpen(draft)) closeLectureBoard(draft);
        continue;
      }
      if (action.type === 'wb_refer') {
        // A reference changes no element: it is resolved in the state, as in linear play.
        const event = beside.events[beside.events.length - 1];
        if (event && beside.events !== before.events) this.logReferMissing(action, event);
        continue;
      }
      if (replayed > 0 && replayed % BOARD_REPLAY_SLICE === 0) {
        await yieldToEventLoop();
        if (!this.isCurrentGeneration(generation)) return false;
      }
      replayed += 1;
      const state = beside;
      const count = lectureBoardElements(draft)?.length ?? 0;
      await this.actionEngine.execute(action, {
        silent: true,
        origin: 'lecture',
        expandable: {
          format: lifetime.format,
          draft,
          labelBox: (labelId) => state.live.get(labelId)?.box ?? null,
        },
      });
      if (action.type.startsWith('wb_draw_')) {
        // A drawing the executor refused as invalid is not in the draft. The state lists
        // it all the same, as in linear play, so it is not required of the draft.
        const id = (action as { elementId?: unknown }).elementId;
        const named = typeof id === 'string' && id !== '' && !before.live.has(id);
        const elements = lectureBoardElements(draft) ?? [];
        if (named) {
          const label = boardConnectorLabelId(id);
          storedIds.add(id).add(label);
          if (elements.some((element) => element.id === id)) {
            skipped.delete(id);
            skipped.delete(label);
          } else {
            skipped.add(id).add(label);
          }
        } else if (elements.length <= count) {
          const refused = beside.unnamed[beside.unnamed.length - 1];
          if (refused) skippedUnnamed.add(refused);
        }
      }
      // What a later delete or clear removed is no longer on the board in the state either.
      for (const id of skipped) if (!beside.live.has(id)) skipped.delete(id);
    }
    if (!this.isCurrentGeneration(generation)) return false;

    const fold = boardStateAt(stored, cursor, lifetime.window);
    lifetime.state = fold;
    const unnamedSkipped = beside.unnamed.filter((drawing) => skippedUnnamed.has(drawing)).length;
    if (draftAgreesWithFold(draft, fold, storedIds, skipped, unnamedSkipped)) {
      publishLectureBoard(draft, fold, !autoplay);
    } else {
      // The board is not presented as recovered. The destination sentence plays, and no
      // board operation is dispatched for the rest of this lifetime.
      lifetime.lost = true;
    }
    return true;
  }

  // ==================== Browser Native TTS ====================

  /**
   * Split text into sentence-level chunks for sequential playback.
   * Chrome has a bug where utterances >~15s are silently cut off and onend
   * never fires, causing the engine to hang. Chunking avoids this.
   */
  private splitIntoChunks(text: string): string[] {
    // Split on sentence-ending punctuation (Latin + CJK) and newlines
    const chunks = text
      .split(/(?<=[.!?。！？\n])\s*/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (chunks.length > 0) return chunks;
    // Blank/whitespace text → no chunks (so playBrowserTTSChunk finishes cleanly
    // instead of speaking an empty utterance that never fires onend). Otherwise
    // the text had no sentence punctuation — speak it as one chunk.
    return text.trim() ? [text] : [];
  }

  /**
   * Play text using the Web Speech API (browser-native TTS).
   * Splits text into sentence-level chunks to avoid Chrome's ~15s cutoff.
   * Uses cancel+re-speak for pause/resume (Firefox compatibility).
   */
  private playBrowserTTS(speechAction: SpeechAction, generation: number): void {
    if (!this.isCurrentGeneration(generation)) return;
    this.browserTTSChunks = this.splitIntoChunks(speechAction.text);
    this.browserTTSChunkIndex = 0;
    this.browserTTSPausedChunks = [];
    this.browserTTSActive = true;
    this.playBrowserTTSChunk(generation);
  }

  /** Speak the current chunk; on completion, advance to next or finish. */
  private async playBrowserTTSChunk(generation: number): Promise<void> {
    if (!this.isCurrentGeneration(generation)) return;
    if (this.browserTTSChunkIndex >= this.browserTTSChunks.length) {
      // All chunks done
      this.browserTTSActive = false;
      this.browserTTSChunks = [];
      this.finishSpeech();
      if (this.mode === 'playing') this.processNext(generation);
      return;
    }

    const settings = useSettingsStore.getState();
    const chunkText = this.browserTTSChunks[this.browserTTSChunkIndex];
    const utterance = new SpeechSynthesisUtterance(chunkText);

    // Apply settings
    const speed = this.callbacks.getPlaybackSpeed?.() ?? 1;
    utterance.rate = (settings.ttsSpeed ?? 1) * speed;
    utterance.volume = settings.ttsMuted ? 0 : (settings.ttsVolume ?? 1);

    // Ensure voices are loaded (Chrome loads them asynchronously)
    const voices = await this.ensureVoicesLoaded();
    if (!this.isCurrentGeneration(generation)) return;

    // Set voice: try user's configured voice, fall back to auto-detect language
    let voiceFound = false;
    if (settings.ttsVoice && settings.ttsVoice !== 'default') {
      const voice = voices.find((v) => v.voiceURI === settings.ttsVoice);
      if (voice) {
        utterance.voice = voice;
        utterance.lang = voice.lang;
        voiceFound = true;
      }
    }
    if (!voiceFound) {
      // No usable voice configured — detect text language so the browser
      // auto-selects an appropriate voice.
      const cjkRatio =
        chunkText.length > 0
          ? (chunkText.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || []).length / chunkText.length
          : 0;
      utterance.lang = cjkRatio > CJK_LANG_THRESHOLD ? 'zh-CN' : 'en-US';
    }

    // Expandable runtime: the browser really speaks, which is the start signal of the
    // step's fallback clock. The first chunk starts it; a later one lets it run on.
    if (this.expandable) {
      utterance.onstart = () => {
        if (this.isCurrentGeneration(generation)) this.runStepStopwatch();
      };
    }

    utterance.onend = () => {
      if (!this.isCurrentGeneration(generation)) return;
      this.browserTTSChunkIndex++;
      if (this.mode === 'playing') {
        this.playBrowserTTSChunk(generation); // next chunk
      }
    };

    utterance.onerror = (event) => {
      if (!this.isCurrentGeneration(generation)) return;
      // 'canceled' is expected when stop/pause is called — not a real error
      if (event.error !== 'canceled') {
        log.warn('Browser TTS chunk error:', event.error);
        // Skip failed chunk, try next
        this.browserTTSChunkIndex++;
        if (this.mode === 'playing') {
          this.playBrowserTTSChunk(generation);
        }
      }
      // On 'canceled': do nothing — pause handler already saved state
    };

    // Chrome bug workaround: cancel() before speak() to clear stale synthesis
    // state that can produce garbled/broken audio output.
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
  }

  /**
   * Wait for speechSynthesis voices to load (Chrome loads them asynchronously).
   * Caches result so subsequent calls return immediately.
   */
  private cachedVoices: SpeechSynthesisVoice[] | null = null;
  private async ensureVoicesLoaded(): Promise<SpeechSynthesisVoice[]> {
    if (this.cachedVoices && this.cachedVoices.length > 0) {
      return this.cachedVoices;
    }

    let voices = window.speechSynthesis.getVoices();
    if (voices.length > 0) {
      this.cachedVoices = voices;
      return voices;
    }

    // Chrome: voices load asynchronously — wait for the voiceschanged event
    await new Promise<void>((resolve) => {
      const onVoicesChanged = () => {
        window.speechSynthesis.removeEventListener('voiceschanged', onVoicesChanged);
        resolve();
      };
      window.speechSynthesis.addEventListener('voiceschanged', onVoicesChanged);
      // Timeout after 2s to avoid hanging
      setTimeout(() => {
        window.speechSynthesis.removeEventListener('voiceschanged', onVoicesChanged);
        resolve();
      }, 2000);
    });

    voices = window.speechSynthesis.getVoices();
    this.cachedVoices = voices;
    return voices;
  }

  /** Cancel any active browser-native TTS */
  private cancelBrowserTTS(): void {
    if (this.browserTTSActive) {
      this.browserTTSActive = false;
      this.browserTTSChunks = [];
      this.browserTTSChunkIndex = 0;
      this.browserTTSPausedChunks = [];
      window.speechSynthesis?.cancel();
    }
  }
}
