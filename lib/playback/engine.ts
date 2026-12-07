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
import { ActionEngine } from '@/lib/action/engine';
import {
  closeLectureBoard,
  endLectureBoard,
  fenceLectureBoard,
  isLectureBoardOpen,
  LECTURE_DRAW_STAGGER_MS,
  lectureBoardEpoch,
  rescaleLectureFormation,
  settleLectureBoard,
} from '@/lib/action/lecture-board';
import {
  lectureDrawOffsets,
  lectureFormationOf,
  lectureStepFitFactor,
} from '@/lib/action/lecture-board-formation';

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

  constructor(
    scenes: Scene[],
    actionEngine: ActionEngine,
    audioPlayer: AudioPlayer,
    callbacks: PlaybackEngineCallbacks = {},
  ) {
    this.scenes = scenes;
    this.sceneId = scenes[0]?.id;
    this.actionEngine = actionEngine;
    this.audioPlayer = audioPlayer;
    this.callbacks = callbacks;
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
    // A formula or line still forming keeps the media time its parts have left.
    rescaleLectureFormation(this.formationSpeed / next);
    this.formationSpeed = next;
  }

  /** The reading timer of a speech with no audio: `wallMs` until the speech ends. */
  private startSpeechTimer(wallMs: number, generation: number): void {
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
    return {
      sceneIndex: this.sceneIndex,
      actionIndex: this.actionIndex,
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

    for (let i = 0; i < actionIndex; i++) {
      if (!this.isCurrentGeneration(generation)) return false;
      const action = actions[i];
      if (isWhiteboardPlaybackAction(action)) {
        await this.actionEngine.execute(action, { silent: true, origin: 'lecture' });
      } else {
        this.closeLectureBoardAtCue(action); // R3-08: the same rule as linear play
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
    this.actionIndex = actionIndex;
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
    if (this.mode === 'live' || this.savedSceneIndex !== null || this.pendingDrawings) {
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

    // Check for scene boundary (fire scene change callback at start of each new scene)
    if (this.actionIndex === 0 && this.sceneIndex < this.scenes.length) {
      const scene = this.scenes[this.sceneIndex];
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
        if (this.drawWhileSpeaking(action, generation)) break;
        await this.actionEngine.execute(action, {
          origin: 'lecture',
          ...this.formationOption(action, true),
        });
        if (!this.isCurrentGeneration(generation)) return;
        if (this.mode === 'playing') this.processNext(generation);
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
        await this.actionEngine.execute(action, {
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
