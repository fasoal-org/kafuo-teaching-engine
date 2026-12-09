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
 * - PPD-07: forwards finite positive rates as validated by the host protocol; which rates
 *   a host offers stays with the host and `AudioPlayer`.
 */

import {
  parseWhiteboardHostMessage,
  whiteboardHostMessage,
  type WhiteboardHostMessage,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';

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
  emitSeek(sentenceId: string | null): boolean;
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
): WhiteboardSeekHostMessage | null {
  const parsed = parseWhiteboardHostMessage(
    whiteboardHostMessage('seek', { episodeId, sentenceId }),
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
    emitSeek(sentenceId: string | null): boolean {
      if (destroyed) return false;
      const message = buildSeekMessage(episodeId, sentenceId);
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
