/**
 * WB-AU05: Clock projection and timing probe for the `kafuo-whiteboard` v1 host bridge.
 *
 * The host owns audio playback and the media clock; the whiteboard runtime follows
 * (`packages/@openmaic/whiteboard-runtime/src/host-protocol.ts`, C3). This module:
 *
 * 1. Projects an {@link AudioPlayer} (or any {@link WhiteboardClockSource}) media-clock
 *    position onto episode time (`episodeTimeMs`) and emits validated `kafuo-whiteboard`
 *    v1 `clock`, `sentence`, `seek`, `pause`, `resume`, and `rate` messages.
 * 2. Provides {@link WhiteboardTimingProbe} for renderer callbacks that record visible cue
 *    times on the media clock and report per-cue onset and end errors.
 *
 * Neutral on open decisions:
 * - TC-04: `runOffsetMs` supports both single-run episodes (offset 0) and multi-run
 *   episodes split at hold boundaries.
 * - PPD-04: reads media time only; never assumes a timestamp source.
 * - PPD-07: the clock transport accepts positive rates. The native player applies
 *   its preview profile to the audio player and then sends the same rate to the board.
 */

import {
  parseWhiteboardHostMessage,
  whiteboardHostMessage,
  type WhiteboardBridgeEpisode,
  type WhiteboardHostMessage,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';

import {
  whiteboardEpisodePlaybackRate,
  type WhiteboardEpisodePlaybackProfile,
} from '@/lib/playback/whiteboard-episode-rates';

/** Default periodic clock emission interval (20 Hz, well inside cue tolerances). */
export const WHITEBOARD_CLOCK_DEFAULT_INTERVAL_MS = 50;

/** AC14 / Phase 8 timing thresholds on the media clock. */
export const WHITEBOARD_TIMING_THRESHOLDS = {
  /** Earliest acceptable onset error in ms (negative = early). */
  onsetEarlyMinMs: -500,
  /** Latest acceptable onset error in ms (positive = late). */
  onsetLateMaxMs: 300,
  /** Hard upper bound on absolute onset error for any cue (ms). */
  onsetAbsHardMaxMs: 1000,
  /** Acceptable absolute end error in ms (±300 ms). */
  endAbsMaxMs: 300,
  /** Minimum fraction of cues within target bounds (90%). */
  minPassRate: 0.9,
} as const;

export type WhiteboardClockHostMessage = Extract<WhiteboardHostMessage, { kind: 'clock' }>;
export type WhiteboardSentenceHostMessage = Extract<WhiteboardHostMessage, { kind: 'sentence' }>;
export type WhiteboardSeekHostMessage = Extract<WhiteboardHostMessage, { kind: 'seek' }>;
export type WhiteboardPauseHostMessage = Extract<WhiteboardHostMessage, { kind: 'pause' }>;
export type WhiteboardResumeHostMessage = Extract<WhiteboardHostMessage, { kind: 'resume' }>;
export type WhiteboardRateHostMessage = Extract<WhiteboardHostMessage, { kind: 'rate' }>;

/**
 * Read-only media clock contract satisfied by `AudioPlayer` and test fakes.
 * Times are in milliseconds of decoded media at 1x on the active clip's clock.
 */
export interface WhiteboardClockSource {
  getCurrentTime(): number;
  isPlaying(): boolean;
  getPlaybackRate?(): number;
}

/** One media-clock reading projected onto an episode's timeline. */
export interface WhiteboardClockReading {
  readonly episodeId: string;
  readonly episodeTimeMs: number;
  readonly clipTimeMs: number;
  readonly runOffsetMs: number;
  readonly playing: boolean;
  readonly rate: number;
}

/** Timer scheduler override for deterministic tests or frame-driven hosts. */
export interface WhiteboardClockScheduler {
  setInterval(fn: () => void, ms: number): ReturnType<typeof setInterval>;
  clearInterval(id: ReturnType<typeof setInterval>): void;
}

/** Configuration for {@link createWhiteboardClockBridge}. */
export interface WhiteboardClockBridgeOptions {
  /** Episode id currently projected onto the runtime bridge. */
  episodeId: string;
  /** Audio clock source (typically `AudioPlayer`). */
  clock: WhiteboardClockSource;
  /** Delivers validated host -> runtime messages (e.g. iframe `postMessage`). */
  send: (message: WhiteboardHostMessage) => void;
  /** Offset in ms of the active audio run on the episode clock (default 0). */
  runOffsetMs?: number;
  /** Periodic clock emission interval in wall ms when `start()` is active (default 50). */
  intervalMs?: number;
  /** Optional scheduler override (defaults to `globalThis.setInterval` / `clearInterval`). */
  schedule?: WhiteboardClockScheduler;
  /** Optional hook invoked with every emitted clock reading. */
  onClockReading?: (reading: WhiteboardClockReading) => void;
}

/** Host-side clock projector for one whiteboard runtime bridge. */
export interface WhiteboardClockBridge {
  /** Read the current media clock projected onto episode time without sending. */
  readClock(): WhiteboardClockReading;
  /** Read and send a validated `clock` message; returns `null` if destroyed or invalid. */
  emitClock(): WhiteboardClockReading | null;
  /** Send a validated `sentence` boundary message at `episodeTimeMs` (or current clock). */
  emitSentence(sentenceId: string, episodeTimeMs?: number): boolean;
  /** Send a validated `seek` message (`sentenceId: null` = episode start). */
  emitSeek(sentenceId: string | null, episodeTimeMs?: number): boolean;
  /** Send a `pause` message. */
  emitPause(): void;
  /** Send a `resume` message followed immediately by a `clock` reading. */
  emitResume(): void;
  /** Send a validated `rate` message. */
  emitRate(rate: number): boolean;
  /** Switch the active episode and optional run offset. */
  setEpisode(episodeId: string, runOffsetMs?: number): void;
  /** Update the active audio run's offset on the episode timeline (TC-04 neutral). */
  setRunOffsetMs(runOffsetMs: number): void;
  /** Start periodic clock emission (idempotent; emits immediately on start). */
  start(): void;
  /** Stop periodic clock emission (idempotent). */
  stop(): void;
  /** Stop periodic emission and permanently close this bridge instance. */
  destroy(): void;
}

/** Expected timing of one cue on the episode media clock. */
export interface WhiteboardTimingCueExpectation {
  readonly cueId: string;
  readonly expectedOnsetMs: number;
  /** Present when the cue has a defined end time (e.g. draw finish or effect clear). */
  readonly expectedEndMs?: number;
}

/** Observed visible timing of one cue on the media clock. */
export interface WhiteboardCueObservation {
  readonly cueId: string;
  readonly observedOnsetMs?: number;
  readonly observedEndMs?: number;
}

/** Per-cue timing error report produced by {@link WhiteboardTimingProbe.report}. */
export interface WhiteboardCueTimingReport {
  readonly cueId: string;
  readonly status: 'ok' | 'missing' | 'obsolete';
  readonly expectedOnsetMs: number | null;
  readonly observedOnsetMs: number | null;
  /** `observedOnsetMs - expectedOnsetMs` (negative = early, positive = late), or `null`. */
  readonly onsetErrorMs: number | null;
  readonly expectedEndMs: number | null;
  readonly observedEndMs: number | null;
  /** `observedEndMs - expectedEndMs`, or `null` when cue has no expected/observed end. */
  readonly endErrorMs: number | null;
  readonly onsetWithinTarget: boolean | null;
  readonly onsetWithinHardLimit: boolean | null;
  readonly endWithinTarget: boolean | null;
}

/** Aggregate AC14 timing report across all expected and observed cues. */
export interface WhiteboardTimingProbeSummary {
  readonly totalExpected: number;
  readonly observedCount: number;
  readonly missingCount: number;
  readonly obsoleteCount: number;
  readonly onsetInTargetRate: number;
  readonly maxAbsOnsetErrorMs: number;
  readonly endEvaluatedCount: number;
  readonly endInTargetRate: number;
  readonly maxAbsEndErrorMs: number;
  readonly passed: boolean;
  readonly cues: readonly WhiteboardCueTimingReport[];
}

/** Records visible cue onset/end events on the media clock and reports per-cue error. */
export interface WhiteboardTimingProbe {
  /** Record when `cueId` became visibly active; returns the sampled media time (ms). */
  recordOnset(cueId: string): number;
  /** Record when `cueId` visibly ended/completed; returns the sampled media time (ms). */
  recordEnd(cueId: string): number;
  /** Snapshot of all recorded cue observations in insertion order. */
  observations(): readonly WhiteboardCueObservation[];
  /** Compute per-cue onset/end errors and AC14 pass/fail metrics against `expected`. */
  report(expected: readonly WhiteboardTimingCueExpectation[]): WhiteboardTimingProbeSummary;
  /** Clear all recorded observations. */
  reset(): void;
}

function sanitizeNonNegMs(value: number): number {
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

/**
 * Project a clip media-clock position (`clipTimeMs`) onto episode time by adding the
 * active run's episode offset (`runOffsetMs`).
 */
export function projectEpisodeTimeMs(clipTimeMs: number, runOffsetMs = 0): number {
  return sanitizeNonNegMs(runOffsetMs) + sanitizeNonNegMs(clipTimeMs);
}

/** Build and validate a `kafuo-whiteboard` v1 `clock` host message. */
export function buildClockMessage(
  episodeId: string,
  episodeTimeMs: number,
): WhiteboardClockHostMessage | null {
  const parsed = parseWhiteboardHostMessage(
    whiteboardHostMessage('clock', { episodeId, episodeTimeMs }),
  );
  return parsed && parsed.kind === 'clock' ? parsed : null;
}

/** Build and validate a `kafuo-whiteboard` v1 `sentence` host message. */
export function buildSentenceMessage(
  episodeId: string,
  sentenceId: string,
  episodeTimeMs: number,
): WhiteboardSentenceHostMessage | null {
  const parsed = parseWhiteboardHostMessage(
    whiteboardHostMessage('sentence', { episodeId, sentenceId, episodeTimeMs }),
  );
  return parsed && parsed.kind === 'sentence' ? parsed : null;
}

/** Build and validate a `kafuo-whiteboard` v1 `seek` host message. */
export function buildSeekMessage(
  episodeId: string,
  sentenceId: string | null,
  episodeTimeMs?: number,
): WhiteboardSeekHostMessage | null {
  const parsed = parseWhiteboardHostMessage(
    whiteboardHostMessage('seek', {
      episodeId,
      sentenceId,
      ...(episodeTimeMs !== undefined ? { episodeTimeMs } : {}),
    }),
  );
  return parsed && parsed.kind === 'seek' ? parsed : null;
}

/** Build a `kafuo-whiteboard` v1 `pause` host message. */
export function buildPauseMessage(): WhiteboardPauseHostMessage {
  return whiteboardHostMessage('pause', {});
}

/** Build a `kafuo-whiteboard` v1 `resume` host message. */
export function buildResumeMessage(): WhiteboardResumeHostMessage {
  return whiteboardHostMessage('resume', {});
}

/** Build and validate a `kafuo-whiteboard` v1 `rate` host message. */
export function buildRateMessage(rate: number): WhiteboardRateHostMessage | null {
  const parsed = parseWhiteboardHostMessage(whiteboardHostMessage('rate', { rate }));
  return parsed && parsed.kind === 'rate' ? parsed : null;
}

/**
 * Create a host clock-projection bridge that reads media time from `options.clock` and
 * emits validated `kafuo-whiteboard` v1 messages via `options.send`.
 */
export function createWhiteboardClockBridge(
  options: WhiteboardClockBridgeOptions,
): WhiteboardClockBridge {
  let episodeId = options.episodeId;
  let runOffsetMs = sanitizeNonNegMs(options.runOffsetMs ?? 0);
  const intervalMs =
    typeof options.intervalMs === 'number' &&
    Number.isFinite(options.intervalMs) &&
    options.intervalMs > 0
      ? options.intervalMs
      : WHITEBOARD_CLOCK_DEFAULT_INTERVAL_MS;
  const scheduler: WhiteboardClockScheduler = options.schedule ?? {
    setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
    clearInterval: (id) => globalThis.clearInterval(id),
  };

  let timer: ReturnType<typeof setInterval> | null = null;
  let destroyed = false;
  let lastEmittedEpisodeId: string | null = null;
  let lastEmittedTimeMs: number | null = null;

  const readClock = (): WhiteboardClockReading => {
    const clipTimeMs = sanitizeNonNegMs(options.clock.getCurrentTime());
    const episodeTimeMs = projectEpisodeTimeMs(clipTimeMs, runOffsetMs);
    const rawRate = options.clock.getPlaybackRate?.();
    const rate =
      typeof rawRate === 'number' && Number.isFinite(rawRate) && rawRate > 0 ? rawRate : 1;
    return {
      episodeId,
      episodeTimeMs,
      clipTimeMs,
      runOffsetMs,
      playing: options.clock.isPlaying(),
      rate,
    };
  };

  const emitClock = (whenChanged = false): WhiteboardClockReading | null => {
    if (destroyed) return null;
    const reading = readClock();
    if (
      whenChanged &&
      !reading.playing &&
      lastEmittedEpisodeId === reading.episodeId &&
      lastEmittedTimeMs === reading.episodeTimeMs
    ) {
      return null;
    }
    const message = buildClockMessage(reading.episodeId, reading.episodeTimeMs);
    if (!message) return null;
    lastEmittedEpisodeId = reading.episodeId;
    lastEmittedTimeMs = reading.episodeTimeMs;
    options.send(message);
    options.onClockReading?.(reading);
    return reading;
  };

  const stop = (): void => {
    if (timer !== null) {
      scheduler.clearInterval(timer);
      timer = null;
    }
  };

  return {
    readClock,
    emitClock: () => emitClock(),
    emitSentence(sentenceId: string, explicitEpisodeTimeMs?: number): boolean {
      if (destroyed) return false;
      const timeMs =
        explicitEpisodeTimeMs !== undefined ? explicitEpisodeTimeMs : readClock().episodeTimeMs;
      const message = buildSentenceMessage(episodeId, sentenceId, timeMs);
      if (!message) return false;
      options.send(message);
      return true;
    },
    emitSeek(sentenceId: string | null, episodeTimeMs?: number): boolean {
      if (destroyed) return false;
      const message = buildSeekMessage(episodeId, sentenceId, episodeTimeMs);
      if (!message) return false;
      options.send(message);
      return true;
    },
    emitPause(): void {
      if (destroyed) return;
      options.send(buildPauseMessage());
    },
    emitResume(): void {
      if (destroyed) return;
      options.send(buildResumeMessage());
      emitClock();
    },
    emitRate(rate: number): boolean {
      if (destroyed) return false;
      const message = buildRateMessage(rate);
      if (!message) return false;
      options.send(message);
      return true;
    },
    setEpisode(nextEpisodeId: string, nextRunOffsetMs = 0): void {
      episodeId = nextEpisodeId;
      runOffsetMs = sanitizeNonNegMs(nextRunOffsetMs);
      lastEmittedEpisodeId = null;
      lastEmittedTimeMs = null;
    },
    setRunOffsetMs(nextRunOffsetMs: number): void {
      runOffsetMs = sanitizeNonNegMs(nextRunOffsetMs);
    },
    start(): void {
      if (destroyed || timer !== null) return;
      timer = scheduler.setInterval(() => emitClock(true), intervalMs);
      emitClock();
    },
    stop,
    destroy(): void {
      destroyed = true;
      stop();
    },
  };
}

/**
 * Create a timing probe that records visible cue onset and end times on the media clock
 * and reports per-cue onset/end errors and threshold results. Lesson qualification
 * separately requires the fixture/sample count and playback-rate coverage in AC14.
 */
export function createWhiteboardTimingProbe(readMediaTimeMs: () => number): WhiteboardTimingProbe {
  const recorded = new Map<string, Omit<WhiteboardCueObservation, 'cueId'>>();

  const sampleMediaTimeMs = (): number => sanitizeNonNegMs(readMediaTimeMs());

  return {
    recordOnset(cueId: string): number {
      const existing = recorded.get(cueId);
      if (existing?.observedOnsetMs !== undefined) return existing.observedOnsetMs;
      const now = sampleMediaTimeMs();
      recorded.set(cueId, { observedOnsetMs: now });
      return now;
    },
    recordEnd(cueId: string): number {
      const now = sampleMediaTimeMs();
      const existing = recorded.get(cueId);
      if (existing?.observedEndMs !== undefined) return existing.observedEndMs;
      recorded.set(cueId, { ...existing, observedEndMs: now });
      return now;
    },
    observations(): readonly WhiteboardCueObservation[] {
      return Array.from(recorded, ([cueId, entry]) => ({ cueId, ...entry }));
    },
    report(expected: readonly WhiteboardTimingCueExpectation[]): WhiteboardTimingProbeSummary {
      const cues: WhiteboardCueTimingReport[] = [];
      const expectedIds = new Set<string>();

      let observedCount = 0;
      let missingCount = 0;
      let onsetInTargetCount = 0;
      let allOnsetWithinHardLimit = true;
      let maxAbsOnsetErrorMs = 0;

      let endEvaluatedCount = 0;
      let endInTargetCount = 0;
      let missingEndCount = 0;
      let maxAbsEndErrorMs = 0;

      for (const exp of expected) {
        expectedIds.add(exp.cueId);
        const obs = recorded.get(exp.cueId);
        const hasExpectedEnd = exp.expectedEndMs !== undefined;

        if (obs?.observedOnsetMs === undefined) {
          missingCount += 1;
          if (hasExpectedEnd) {
            endEvaluatedCount += 1;
            missingEndCount += 1;
          }
          cues.push({
            cueId: exp.cueId,
            status: 'missing',
            expectedOnsetMs: exp.expectedOnsetMs,
            observedOnsetMs: null,
            onsetErrorMs: null,
            expectedEndMs: hasExpectedEnd ? exp.expectedEndMs : null,
            observedEndMs: obs?.observedEndMs ?? null,
            endErrorMs: null,
            onsetWithinTarget: false,
            onsetWithinHardLimit: false,
            endWithinTarget: hasExpectedEnd ? false : null,
          });
          continue;
        }

        observedCount += 1;
        const onsetErrorMs = obs.observedOnsetMs - exp.expectedOnsetMs;
        const absOnsetError = Math.abs(onsetErrorMs);
        if (absOnsetError > maxAbsOnsetErrorMs) {
          maxAbsOnsetErrorMs = absOnsetError;
        }
        const onsetWithinTarget =
          onsetErrorMs >= WHITEBOARD_TIMING_THRESHOLDS.onsetEarlyMinMs &&
          onsetErrorMs <= WHITEBOARD_TIMING_THRESHOLDS.onsetLateMaxMs;
        const onsetWithinHardLimit =
          absOnsetError <= WHITEBOARD_TIMING_THRESHOLDS.onsetAbsHardMaxMs;
        if (onsetWithinTarget) onsetInTargetCount += 1;
        if (!onsetWithinHardLimit) allOnsetWithinHardLimit = false;

        let endErrorMs: number | null = null;
        let endWithinTarget: boolean | null = null;
        if (hasExpectedEnd) {
          endEvaluatedCount += 1;
          if (obs.observedEndMs !== undefined && obs.observedEndMs >= obs.observedOnsetMs) {
            endErrorMs = obs.observedEndMs - exp.expectedEndMs;
            const absEndError = Math.abs(endErrorMs);
            if (absEndError > maxAbsEndErrorMs) {
              maxAbsEndErrorMs = absEndError;
            }
            endWithinTarget = absEndError <= WHITEBOARD_TIMING_THRESHOLDS.endAbsMaxMs;
            if (endWithinTarget) endInTargetCount += 1;
          } else {
            missingEndCount += 1;
            endWithinTarget = false;
          }
        }

        cues.push({
          cueId: exp.cueId,
          status: 'ok',
          expectedOnsetMs: exp.expectedOnsetMs,
          observedOnsetMs: obs.observedOnsetMs,
          onsetErrorMs,
          expectedEndMs: hasExpectedEnd ? exp.expectedEndMs : null,
          observedEndMs: obs.observedEndMs ?? null,
          endErrorMs,
          onsetWithinTarget,
          onsetWithinHardLimit,
          endWithinTarget,
        });
      }

      let obsoleteCount = 0;
      for (const [cueId, obs] of recorded.entries()) {
        if (expectedIds.has(cueId)) continue;
        obsoleteCount += 1;
        cues.push({
          cueId,
          status: 'obsolete',
          expectedOnsetMs: null,
          observedOnsetMs: obs.observedOnsetMs ?? null,
          onsetErrorMs: null,
          expectedEndMs: null,
          observedEndMs: obs.observedEndMs ?? null,
          endErrorMs: null,
          onsetWithinTarget: null,
          onsetWithinHardLimit: null,
          endWithinTarget: null,
        });
      }

      const totalExpected = expected.length;
      const onsetInTargetRate = totalExpected === 0 ? 1 : onsetInTargetCount / totalExpected;
      const endInTargetRate = endEvaluatedCount === 0 ? 1 : endInTargetCount / endEvaluatedCount;
      const passed =
        totalExpected > 0 &&
        missingCount === 0 &&
        obsoleteCount === 0 &&
        missingEndCount === 0 &&
        allOnsetWithinHardLimit &&
        onsetInTargetRate >= WHITEBOARD_TIMING_THRESHOLDS.minPassRate &&
        endInTargetRate >= WHITEBOARD_TIMING_THRESHOLDS.minPassRate;

      return {
        totalExpected,
        observedCount,
        missingCount,
        obsoleteCount,
        onsetInTargetRate,
        maxAbsOnsetErrorMs,
        endEvaluatedCount,
        endInTargetRate,
        maxAbsEndErrorMs,
        passed,
        cues,
      };
    },
    reset(): void {
      recorded.clear();
    },
  };
}

/** Only the trusted caller of the Web player supplies this artifact. */
export interface WhiteboardWebRuntimeArtifact {
  readonly html: string;
  readonly sha256: string;
}

export interface WhiteboardWebSentenceWindow {
  readonly sentenceId: string;
  readonly startMs: number;
  readonly endMs: number;
}

/** An already authorized narration run. Its last boundary may lead to a hold. */
export interface WhiteboardWebNarrationRun {
  readonly audioId: string;
  /** A signed clip plays only the last authorized step of the delivered prefix. */
  readonly stepId?: string;
  /** A measured author run or the signed suffix following a participation hold. */
  readonly startSentenceId?: string;
  readonly timeline: NonNullable<WhiteboardBridgeEpisode['timeline']>;
  readonly windows: readonly WhiteboardWebSentenceWindow[];
  readonly canFinish: boolean;
  /** A reviewed gap before an answer, measured on this clip's clock. */
  readonly thinkingBreakMs?: number;
}

export interface WhiteboardWebPlayerOptions {
  readonly episode: WhiteboardBridgeEpisode;
  readonly run: WhiteboardWebNarrationRun;
  readonly profile: WhiteboardEpisodePlaybackProfile;
  readonly initialRate?: number;
  readonly audio: WhiteboardWebAudio;
  readonly send: (message: WhiteboardHostMessage) => void;
  readonly onPlayback: (mode: WhiteboardWebPlaybackMode) => void;
  /** Natural media end only. Showing a completed board must never navigate. */
  readonly onNarrationEnd?: () => void;
  readonly onSentence?: (sentenceId: string, text: string) => void;
  readonly onClockReading?: (reading: WhiteboardClockReading) => void;
  readonly onAudioFailure: () => void;
  /** A moment that was chosen before this recording could be opened. */
  readonly opensAt?: number;
}

export interface WhiteboardWebAudio extends WhiteboardClockSource {
  play(audioId: string): Promise<boolean>;
  onEnded(callback: () => void): void;
  seek(timeMs: number): boolean;
  setPlaybackRate(rate: number): void;
  pause(): void;
  resume(): void;
  stop(): void;
  /** Absent: a recording is heard from its own start only. */
  readonly quiet?: WhiteboardQuietOpening;
}

/** How a recording opens at another moment than its start. Stopping it ends the silence too. */
export interface WhiteboardQuietOpening {
  /** Nothing is heard from now on, whatever the learner's own sound switch says. */
  begin(): void;
  /** Stand still at one moment. False when the recording does not get there. */
  standAt(timeMs: number): Promise<boolean>;
  /** Go on from where it stands, heard as the learner has set the sound. */
  goOn(): Promise<boolean>;
}

export type WhiteboardWebPlaybackMode = 'idle' | 'playing' | 'paused' | 'finished';

/** Validate exact episode/sentence identity and authored order before giving a document media. */
export function validateWhiteboardWebRun(
  episode: WhiteboardBridgeEpisode,
  run: WhiteboardWebNarrationRun,
): boolean {
  if (!run.audioId || !run.windows.length || !episode.timeline) return false;
  const steps = run.stepId === undefined ? episode.program.steps : episode.program.steps.slice(-1);
  const current = steps.at(-1);
  if (run.stepId !== undefined && current?.id !== run.stepId) return false;
  const programSentences = steps.flatMap((step) => step.sentences);
  const startIndex =
    run.startSentenceId === undefined
      ? 0
      : programSentences.findIndex(({ id }) => id === run.startSentenceId);
  if (
    startIndex < 0 ||
    (run.startSentenceId !== undefined && run.canFinish) ||
    (run.stepId !== undefined && startIndex + run.windows.length !== programSentences.length)
  )
    return false;
  const sentences =
    run.startSentenceId === undefined
      ? programSentences
      : programSentences.slice(startIndex, startIndex + run.windows.length);
  if (steps.some(({ sentences, ops }) => !sentences.length && ops.length > 0)) {
    // C3 v1 has no forward command for a drawing in a silent step.
    return false;
  }
  const byId = new Map(run.windows.map((window) => [window.sentenceId, window]));
  if (
    byId.size !== sentences.length ||
    run.windows.length !== sentences.length ||
    (episode.timeline.episodeId !== undefined && episode.timeline.episodeId !== episode.episodeId)
  ) {
    return false;
  }
  let previousEnd = 0;
  for (const [index, window] of run.windows.entries()) {
    if (
      sentences[index]?.id !== window.sentenceId ||
      !Number.isFinite(window.startMs) ||
      !Number.isFinite(window.endMs) ||
      (run.stepId === undefined ? window.startMs < previousEnd : window.startMs !== previousEnd) ||
      window.endMs <= window.startMs
    ) {
      return false;
    }
    previousEnd = window.endMs;
  }
  const stepOps = new Set<number>();
  const precedingSentences = new Set(programSentences.slice(0, startIndex).map(({ id }) => id));
  const valid = episode.timeline.entries.every((entry) => {
    const window = byId.get(entry.sentenceId);
    if (!window && run.startSentenceId !== undefined && run.stepId === undefined) return true;
    if (
      window
        ? entry.startMs < window.startMs || entry.endMs > window.endMs
        : !precedingSentences.has(entry.sentenceId) || entry.startMs !== 0 || entry.endMs !== 0
    )
      return false;
    if (run.stepId === undefined) return true;
    const op = current?.ops[entry.opIndex];
    if (
      entry.stepId !== run.stepId ||
      !op ||
      (op.cue && op.cue.sentenceId !== entry.sentenceId) ||
      stepOps.has(entry.opIndex)
    )
      return false;
    stepOps.add(entry.opIndex);
    return true;
  });
  return valid && (run.stepId === undefined || current?.ops.length === stepOps.size);
}

/** Playback is audio-led. Visual acknowledgments and failures never block narration. */
export function createWhiteboardWebPlayer(options: WhiteboardWebPlayerOptions) {
  const { audio, episode, run, profile, send, onPlayback, onSentence, onAudioFailure } = options;
  const gesturePlayback =
    episode.program.penGestures === true ||
    episode.program.steps.some(({ ops }) =>
      ops.some((op) => op.op === 'mark' || (op.op === 'laser' && 'part' in op)),
    );

  let rate = whiteboardEpisodePlaybackRate(profile, options.initialRate);
  audio.setPlaybackRate(rate);
  const clock = createWhiteboardClockBridge({
    clock: audio,
    episodeId: episode.episodeId,
    send,
    onClockReading: options.onClockReading,
  });
  const sentences = new Map(
    episode.program.steps.flatMap(({ sentences }) => sentences.map(({ id, text }) => [id, text])),
  );
  const stepOf = new Map(
    episode.program.steps.flatMap(({ id, sentences }) => sentences.map((s) => [s.id, id])),
  );
  let mode: WhiteboardWebPlaybackMode = 'idle';
  let generation = 0;
  let active = false;
  let disposed = false;
  let nextIndex = 0;
  let awaitingIndex = 0;
  let lastPlayed = -1;
  let playThrough = true;
  let reduced = false;
  let finishing: string | null = null;
  let interval: ReturnType<typeof setInterval> | undefined;
  // An older board opens as it always did.
  const quiet = episode.program.boardView ? audio.quiet : undefined;
  /** A moment of this recording. Its end belongs to the stop that follows it. */
  const inside = (timeMs: number) =>
    Math.min(run.windows.at(-1)!.endMs - 1, Math.max(run.windows[0]!.startMs, timeMs));
  const indexAt = (timeMs: number) => run.windows.findLastIndex(({ startMs }) => startMs <= timeMs);
  /** Where the recording opens. It is not heard before it stands there. */
  let chosen = quiet && options.opensAt !== undefined ? inside(options.opensAt) : null;

  const setMode = (next: WhiteboardWebPlaybackMode) => {
    mode = next;
    onPlayback(next);
  };
  const breakAt = run.thinkingBreakMs;
  let breakPending = false;
  let breakTimer: ReturnType<typeof setTimeout> | undefined;
  const cancelBreak = () => {
    if (breakTimer !== undefined) clearTimeout(breakTimer);
    breakTimer = undefined;
  };
  const stopTicker = () => {
    if (interval === undefined) return;
    clearInterval(interval);
    interval = undefined;
  };
  const stop = () => {
    cancelBreak();
    ++generation;
    active = false;
    stopTicker();
    audio.stop();
    clock.emitPause();
  };
  const emitDue = (mediaMs: number) => {
    while (nextIndex < run.windows.length && run.windows[nextIndex]!.startMs <= mediaMs) {
      const window = run.windows[nextIndex]!;
      const previous = run.windows[lastPlayed];
      if (
        !playThrough &&
        previous &&
        stepOf.get(window.sentenceId) !== stepOf.get(previous.sentenceId)
      ) {
        audio.pause();
        stopTicker();
        clock.emitClock();
        clock.emitPause();
        awaitingIndex = nextIndex;
        setMode('paused');
        return;
      }
      lastPlayed = nextIndex++;
      onSentence?.(window.sentenceId, sentences.get(window.sentenceId) ?? '');
      clock.emitSentence(window.sentenceId, mediaMs);
    }
  };
  const tick = () => {
    if (mode !== 'playing' || !active || !audio.isPlaying()) return;
    const reading = clock.emitClock();
    if (!reading) return;
    emitDue(reading.episodeTimeMs);
    if (breakPending && breakAt !== undefined && reading.clipTimeMs >= breakAt && mode === 'playing') {
      breakPending = false;
      // Never rewind a delayed clock tick into speech or resume on a different clip.
      if (reading.clipTimeMs - breakAt > 150) return;
      audio.pause();
      stopTicker();
      clock.emitPause();
      const token = generation;
      breakTimer = setTimeout(() => {
        breakTimer = undefined;
        if (!disposed && token === generation && mode === 'paused' && active) player.playPause();
      }, 5000);
      setMode('paused');
    }
  };
  /** Put the board, and the next sentence to say, at a moment the recording will open at. */
  const openAt = (timeMs: number) => {
    nextIndex = awaitingIndex = indexAt(timeMs);
    lastPlayed = -1;
    clock.emitSeek(run.windows[nextIndex]!.sentenceId, gesturePlayback ? timeMs : undefined);
  };
  const start = async (index: number, fromMs?: number) => {
    if (disposed || !run.windows[index]) return;
    stop();
    finishing = null;
    const token = generation;
    const window = run.windows[index]!;
    const beginMs = fromMs ?? window.startMs;
    chosen = quiet && beginMs > 0 ? beginMs : null;
    nextIndex = index;
    awaitingIndex = index;
    lastPlayed = -1;
    clock.emitSeek(
      index === 0 &&
        fromMs === undefined &&
        run.stepId === undefined &&
        run.startSentenceId === undefined
        ? null
        : window.sentenceId,
      gesturePlayback ? beginMs : undefined,
    );
    setMode('playing');
    audio.onEnded(() => {
      if (disposed || generation !== token) return;
      // The decoded media clock may no longer be readable when ended fires.
      const finalTime = audio.getCurrentTime();
      if (finalTime > 0 && mode === 'playing') {
        clock.emitClock();
        emitDue(finalTime);
      }
      active = false;
      stopTicker();
      if (mode === 'playing') {
        setMode('finished');
        options.onNarrationEnd?.();
      }
    });
    const left = () => disposed || generation !== token || mode !== 'playing';
    try {
      audio.setPlaybackRate(rate);
      if (chosen !== null) quiet!.begin();
      const began = await audio.play(run.audioId);
      if (left()) return;
      if (!began) throw new Error('Audio unavailable');
      let moved = false;
      // The learner can choose again while it moves. Only the last moment is heard.
      while (chosen !== null) {
        const target: number = chosen;
        const stands = await quiet!.standAt(target);
        if (left()) return;
        if (!stands) throw new Error('Audio unavailable');
        if (chosen !== target) continue;
        chosen = null;
        moved = true;
        const goesOn = await quiet!.goOn();
        if (left()) return;
        if (!goesOn) throw new Error('Audio unavailable');
      }
      const openedAt = moved ? audio.getCurrentTime() : beginMs;
      breakPending = breakAt !== undefined && openedAt < breakAt;
      if (!moved && !audio.seek(beginMs)) throw new Error('Audio unavailable');
      active = true;
      clock.emitRate(rate);
      clock.emitResume();
      tick();
      interval = setInterval(tick, WHITEBOARD_CLOCK_DEFAULT_INTERVAL_MS);
    } catch {
      if (disposed || generation !== token) return;
      chosen = null;
      stop();
      setMode('idle');
      onAudioFailure();
    }
  };

  const player = {
    get mode() {
      return mode;
    },
    /** The lesson's own recording is open, so a moment of it can be chosen. */
    get seekable() {
      return active && (mode === 'playing' || mode === 'paused');
    },
    /** It was asked to play, and its recording is not open yet. */
    get opening() {
      return !active && (mode === 'playing' || mode === 'paused');
    },
    /**
     * A moment that is chosen before the recording is open. The last one counts. False when
     * this recording can only open at its start.
     */
    choose(timeMs: number): boolean {
      if (disposed || !quiet || active || mode === 'finished' || !Number.isFinite(timeMs))
        return false;
      chosen = inside(timeMs);
      if (mode === 'playing') quiet.begin();
      openAt(chosen);
      return true;
    },
    playPause() {
      if (disposed) return;
      cancelBreak();
      if (mode === 'playing') {
        // An unresolved play is fenced just like a replaced scene.
        if (!active) stop();
        else {
          audio.pause();
          stopTicker();
          clock.emitPause();
        }
        setMode('paused');
      } else if (mode === 'paused' && active && awaitingIndex < nextIndex) {
        // Restore the learner's taught camera before the runtime receives
        // resume, without delaying or modifying the decoded audio clock.
        if (gesturePlayback) setMode('playing');
        audio.resume();
        clock.emitResume();
        if (!gesturePlayback) setMode('playing');
        interval = setInterval(tick, WHITEBOARD_CLOCK_DEFAULT_INTERVAL_MS);
      } else if (chosen !== null) void start(indexAt(chosen), chosen);
      else void start(mode === 'paused' ? awaitingIndex : 0);
    },
    pause() {
      cancelBreak();
      if (mode === 'playing') this.playPause();
    },
    next() {
      const current = mode === 'playing' ? Math.max(lastPlayed, awaitingIndex) : lastPlayed;
      const currentStep = stepOf.get(run.windows[current]?.sentenceId ?? '');
      const index = run.windows.findIndex(
        (window, i) => i > current && stepOf.get(window.sentenceId) !== currentStep,
      );
      if (index >= 0) void start(index);
    },
    restart() {
      void start(0);
    },
    /**
     * Another moment of this recording. Playing goes on playing, and a paused lesson stays
     * paused there. It never leaves the recording, so it cannot pass the hold after it.
     */
    seek(timeMs: number) {
      const last = run.windows.at(-1);
      if (disposed || finishing !== null || !last || !Number.isFinite(timeMs)) return;
      const target = inside(timeMs);
      const index = indexAt(target);
      if (!active || (mode !== 'playing' && mode !== 'paused')) {
        void start(index, target);
        return;
      }
      if (!audio.seek(target)) return;
      cancelBreak();
      breakPending = breakAt !== undefined && target < breakAt;
      const { sentenceId } = run.windows[index]!;
      lastPlayed = index;
      nextIndex = index + 1;
      awaitingIndex = index;
      onSentence?.(sentenceId, sentences.get(sentenceId) ?? '');
      this.reattachBoard();
      clock.emitClock();
    },
    setAuto(enabled: boolean) {
      playThrough = enabled;
    },
    setReducedMotion(value: boolean) {
      reduced = value;
      if (!finishing) send(whiteboardHostMessage('motion', { reduced }));
    },
    setRate(requested: number) {
      if (disposed) return;
      rate = whiteboardEpisodePlaybackRate(profile, requested);
      audio.setPlaybackRate(rate);
      clock.emitRate(rate);
    },
    finish() {
      if (disposed || !run.canFinish || run.stepId !== undefined) return;
      stop();
      const finalWindow = run.windows.at(-1)!;
      finishing = finalWindow.sentenceId;
      clock.emitSeek(null);
      send(whiteboardHostMessage('motion', { reduced: true }));
      send(buildResumeMessage());
      for (const window of run.windows) clock.emitSentence(window.sentenceId, window.endMs);
      nextIndex = run.windows.length;
      awaitingIndex = nextIndex;
      lastPlayed = nextIndex - 1;
      setMode('finished');
    },
    painted(sentenceId: string | null) {
      if (finishing === null || finishing !== sentenceId) return;
      finishing = null;
      send(whiteboardHostMessage('motion', { reduced }));
    },
    reattachBoard() {
      if (finishing !== null) {
        this.finish();
        return;
      }
      send(whiteboardHostMessage('motion', { reduced }));
      clock.emitRate(rate);
      const last = run.windows[lastPlayed];
      if (last) {
        const mediaMs = mode === 'finished' ? last.endMs : clock.readClock().episodeTimeMs;
        clock.emitSeek(
          last.sentenceId,
          gesturePlayback ? Math.max(last.startMs, mediaMs) : undefined,
        );
        if (mode === 'playing') clock.emitResume();
        else send(buildResumeMessage());
        clock.emitSentence(last.sentenceId, Math.max(last.startMs, mediaMs));
        if (mode !== 'playing') clock.emitPause();
      } else if (run.stepId !== undefined || run.startSentenceId !== undefined) {
        clock.emitSeek(
          run.windows[0]!.sentenceId,
          gesturePlayback ? run.windows[0]!.startMs : undefined,
        );
      }
    },
    destroy() {
      if (disposed) return;
      stop();
      disposed = true;
      clock.destroy();
    },
  };
  return player;
}

export type WhiteboardWebPlayer = ReturnType<typeof createWhiteboardWebPlayer>;
