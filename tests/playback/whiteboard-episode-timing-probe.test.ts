/**
 * WB-AU05: Clock projection and media-clock timing probe.
 *
 * - L1: `AudioPlayer.seek()` / `seekSeconds()` inside a clip lands within one frame
 *   (<= 16.67 ms at 60 fps) of the requested time, clamps to `[0, duration]` when finite
 *   duration is known, rejects non-finite/negative values safely, and preserves
 *   legacy time and duration reads and the `[0.5, 2]` playback rate clamp (PPD-07 b).
 * - Bridge clock projection: `AudioPlayer` media time projects onto `episodeTimeMs` and
 *   emits validated `kafuo-whiteboard` v1 `clock`, `sentence`, `seek`, `pause`, `resume`,
 *   and `rate` host messages (matching `host-protocol.ts`).
 * - The timing probe uses sampled media time for visible cue callbacks and reports
 *   per-cue errors even when playback pauses or stalls. This fixture uses simulated
 *   callbacks and media. Rendered browser and real-audio qualification is separate.
 *
 * The bridge implementation is a required import after TE-4 applies the hand-off.
 * The carried reference model runs the shared contract checks as a test oracle.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const resolveAudioBlobMock = vi.fn<() => Promise<Blob | null>>();
vi.mock('@/lib/media/resolve-audio-bytes', () => ({
  resolveAudioBlob: resolveAudioBlobMock,
}));

import type { WhiteboardEpisodeContent } from '@openmaic/dsl';
import { episodeSentenceTimeMap } from '@/lib/server/speech/episode-alignment';
import { buildWhiteboardEpisodeWindows } from '@/lib/server/teaching-package/whiteboard-episode/timeline-windows';
import { AudioPlayer } from '@/lib/utils/audio-player';
import * as bridgeImplementation from '@/lib/playback/whiteboard-episode-bridge';
import {
  WHITEBOARD_BRIDGE_CHANNEL,
  WHITEBOARD_BRIDGE_VERSION,
  parseWhiteboardHostMessage,
  whiteboardHostMessage,
  type WhiteboardHostMessage,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';

/** One 60 Hz frame in milliseconds (L1 seek landing bound). */
const ONE_FRAME_MS = 1000 / 60;

interface FakeAudioController {
  readonly element: FakeAudioElement;
  stall(stalled: boolean): void;
  setDuration(durationSeconds: number): void;
  triggerEnded(): void;
}

/**
 * Deterministic HTMLAudioElement double whose `currentTime` advances on media time
 * (`wallDeltaMs * playbackRate / 1000`) under Vitest fake timers, freezes when paused or
 * stalled, and clamps cleanly when sought.
 */
class FakeAudioElement {
  src = '';
  volume = 1;
  defaultPlaybackRate = 1;
  paused = true;
  duration = 10;

  private _playbackRate = 1;
  private _currentTimeSec = 0;
  private _lastWallMs = 0;
  private _stalled = false;
  private readonly listeners = new Map<string, Array<() => void>>();

  constructor(durationSeconds = 10, onCreated?: (instance: FakeAudioElement) => void) {
    this.duration = durationSeconds;
    this._lastWallMs = Date.now();
    onCreated?.(this);
  }

  private advance(): void {
    const now = Date.now();
    if (!this.paused && !this._stalled) {
      const deltaSec = ((now - this._lastWallMs) * this._playbackRate) / 1000;
      this._currentTimeSec += deltaSec;
      if (Number.isFinite(this.duration) && this.duration >= 0) {
        if (this._currentTimeSec >= this.duration) {
          this._currentTimeSec = this.duration;
        }
      }
    }
    this._lastWallMs = now;
  }

  get currentTime(): number {
    this.advance();
    return this._currentTimeSec;
  }

  set currentTime(value: number) {
    this.advance();
    this._currentTimeSec = value;
  }

  get playbackRate(): number {
    return this._playbackRate;
  }

  set playbackRate(rate: number) {
    this.advance();
    this._playbackRate = rate;
  }

  addEventListener(event: string, listener: () => void): void {
    const list = this.listeners.get(event) ?? [];
    list.push(listener);
    this.listeners.set(event, list);
  }

  play = vi.fn(async (): Promise<void> => {
    this._lastWallMs = Date.now();
    this.paused = false;
  });

  pause = vi.fn((): void => {
    this.advance();
    this.paused = true;
  });

  stall(stalled: boolean): void {
    this.advance();
    this._stalled = stalled;
  }

  triggerEnded(): void {
    this.advance();
    this.paused = true;
    for (const listener of this.listeners.get('ended') ?? []) {
      listener();
    }
  }
}

function installAudioStub(durationSeconds = 10): { last: () => FakeAudioController } {
  let latest: FakeAudioElement | null = null;
  let blobCount = 0;

  class URLStub extends URL {}
  Object.assign(URLStub, {
    createObjectURL: vi.fn(() => `blob:wb-au05-${++blobCount}`),
    revokeObjectURL: vi.fn(),
  });
  vi.stubGlobal('URL', URLStub);

  class AudioConstructorStub extends FakeAudioElement {
    constructor() {
      super(durationSeconds, (instance) => {
        latest = instance;
      });
    }
  }
  vi.stubGlobal('Audio', AudioConstructorStub);

  return {
    last: () => {
      if (!latest) throw new Error('Audio element was not created');
      const element = latest;
      return {
        element,
        stall: (stalled: boolean) => element.stall(stalled),
        setDuration: (sec: number) => {
          element.duration = sec;
        },
        triggerEnded: () => element.triggerEnded(),
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Test contract shared by the bridge implementation and reference model
// ---------------------------------------------------------------------------

interface BridgeClockSource {
  getCurrentTime(): number;
  isPlaying(): boolean;
  getPlaybackRate?(): number;
}

interface BridgeClockReading {
  readonly episodeId: string;
  readonly episodeTimeMs: number;
  readonly clipTimeMs: number;
  readonly runOffsetMs: number;
  readonly playing: boolean;
  readonly rate: number;
}

interface BridgeClockHandle {
  readClock(): BridgeClockReading;
  emitClock(): BridgeClockReading | null;
  emitSentence(sentenceId: string, episodeTimeMs?: number): boolean;
  emitSeek(sentenceId: string | null): boolean;
  emitPause(): void;
  emitResume(): void;
  emitRate(rate: number): boolean;
  setEpisode(episodeId: string, runOffsetMs?: number): void;
  setRunOffsetMs(runOffsetMs: number): void;
  start(): void;
  stop(): void;
  destroy(): void;
}

interface TimingCueExpectation {
  readonly cueId: string;
  readonly expectedOnsetMs: number;
  readonly expectedEndMs?: number;
}

interface CueTimingReport {
  readonly cueId: string;
  readonly status: 'ok' | 'missing' | 'obsolete';
  readonly expectedOnsetMs: number | null;
  readonly observedOnsetMs: number | null;
  readonly onsetErrorMs: number | null;
  readonly expectedEndMs: number | null;
  readonly observedEndMs: number | null;
  readonly endErrorMs: number | null;
  readonly onsetWithinTarget: boolean | null;
  readonly onsetWithinHardLimit: boolean | null;
  readonly endWithinTarget: boolean | null;
}

interface TimingProbeSummary {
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
  readonly cues: readonly CueTimingReport[];
}

interface TimingProbe {
  recordOnset(cueId: string): number;
  recordEnd(cueId: string): number;
  observations(): readonly {
    readonly cueId: string;
    readonly observedOnsetMs?: number;
    readonly observedEndMs?: number;
  }[];
  report(expected: readonly TimingCueExpectation[]): TimingProbeSummary;
  reset(): void;
}

interface BridgeModule {
  projectEpisodeTimeMs(clipTimeMs: number, runOffsetMs?: number): number;
  buildClockMessage(
    episodeId: string,
    episodeTimeMs: number,
  ): Extract<WhiteboardHostMessage, { kind: 'clock' }> | null;
  buildSentenceMessage(
    episodeId: string,
    sentenceId: string,
    episodeTimeMs: number,
  ): Extract<WhiteboardHostMessage, { kind: 'sentence' }> | null;
  buildSeekMessage(
    episodeId: string,
    sentenceId: string | null,
  ): Extract<WhiteboardHostMessage, { kind: 'seek' }> | null;
  buildPauseMessage(): Extract<WhiteboardHostMessage, { kind: 'pause' }>;
  buildResumeMessage(): Extract<WhiteboardHostMessage, { kind: 'resume' }>;
  buildRateMessage(rate: number): Extract<WhiteboardHostMessage, { kind: 'rate' }> | null;
  createWhiteboardClockBridge(options: {
    episodeId: string;
    clock: BridgeClockSource;
    send: (message: WhiteboardHostMessage) => void;
    runOffsetMs?: number;
    intervalMs?: number;
    onClockReading?: (reading: BridgeClockReading) => void;
  }): BridgeClockHandle;
  createWhiteboardTimingProbe(readMediaTimeMs: () => number): TimingProbe;
}

function createReferenceBridgeModule(): BridgeModule {
  const sanitize = (v: number): number => (Number.isFinite(v) && v >= 0 ? v : 0);
  const projectEpisodeTimeMs = (clipTimeMs: number, runOffsetMs = 0): number =>
    sanitize(runOffsetMs) + sanitize(clipTimeMs);

  const buildClockMessage: BridgeModule['buildClockMessage'] = (episodeId, episodeTimeMs) => {
    const m = parseWhiteboardHostMessage(
      whiteboardHostMessage('clock', { episodeId, episodeTimeMs }),
    );
    return m && m.kind === 'clock' ? m : null;
  };
  const buildSentenceMessage: BridgeModule['buildSentenceMessage'] = (
    episodeId,
    sentenceId,
    episodeTimeMs,
  ) => {
    const m = parseWhiteboardHostMessage(
      whiteboardHostMessage('sentence', { episodeId, sentenceId, episodeTimeMs }),
    );
    return m && m.kind === 'sentence' ? m : null;
  };
  const buildSeekMessage: BridgeModule['buildSeekMessage'] = (episodeId, sentenceId) => {
    const m = parseWhiteboardHostMessage(whiteboardHostMessage('seek', { episodeId, sentenceId }));
    return m && m.kind === 'seek' ? m : null;
  };
  const buildPauseMessage: BridgeModule['buildPauseMessage'] = () =>
    whiteboardHostMessage('pause', {});
  const buildResumeMessage: BridgeModule['buildResumeMessage'] = () =>
    whiteboardHostMessage('resume', {});
  const buildRateMessage: BridgeModule['buildRateMessage'] = (rate) => {
    const m = parseWhiteboardHostMessage(whiteboardHostMessage('rate', { rate }));
    return m && m.kind === 'rate' ? m : null;
  };

  const createWhiteboardClockBridge: BridgeModule['createWhiteboardClockBridge'] = (options) => {
    let episodeId = options.episodeId;
    let runOffsetMs = sanitize(options.runOffsetMs ?? 0);
    const intervalMs =
      typeof options.intervalMs === 'number' && options.intervalMs > 0 ? options.intervalMs : 50;
    let timer: ReturnType<typeof setInterval> | null = null;
    let destroyed = false;
    let lastEp: string | null = null;
    let lastMs: number | null = null;

    const readClock = (): BridgeClockReading => {
      const clipTimeMs = sanitize(options.clock.getCurrentTime());
      const rawRate = options.clock.getPlaybackRate?.();
      const rate =
        typeof rawRate === 'number' && Number.isFinite(rawRate) && rawRate > 0 ? rawRate : 1;
      return {
        episodeId,
        episodeTimeMs: projectEpisodeTimeMs(clipTimeMs, runOffsetMs),
        clipTimeMs,
        runOffsetMs,
        playing: options.clock.isPlaying(),
        rate,
      };
    };

    const emitClock = (): BridgeClockReading | null => {
      if (destroyed) return null;
      const reading = readClock();
      const msg = buildClockMessage(reading.episodeId, reading.episodeTimeMs);
      if (!msg) return null;
      lastEp = reading.episodeId;
      lastMs = reading.episodeTimeMs;
      options.send(msg);
      options.onClockReading?.(reading);
      return reading;
    };

    const stop = (): void => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };

    return {
      readClock,
      emitClock,
      emitSentence(sentenceId, explicitMs) {
        if (destroyed) return false;
        const msg = buildSentenceMessage(
          episodeId,
          sentenceId,
          explicitMs ?? readClock().episodeTimeMs,
        );
        if (!msg) return false;
        options.send(msg);
        return true;
      },
      emitSeek(sentenceId) {
        if (destroyed) return false;
        const msg = buildSeekMessage(episodeId, sentenceId);
        if (!msg) return false;
        options.send(msg);
        return true;
      },
      emitPause() {
        if (!destroyed) options.send(buildPauseMessage());
      },
      emitResume() {
        if (destroyed) return;
        options.send(buildResumeMessage());
        emitClock();
      },
      emitRate(rate) {
        if (destroyed) return false;
        const msg = buildRateMessage(rate);
        if (!msg) return false;
        options.send(msg);
        return true;
      },
      setEpisode(nextId, nextOffset = 0) {
        episodeId = nextId;
        runOffsetMs = sanitize(nextOffset);
        lastEp = null;
        lastMs = null;
      },
      setRunOffsetMs(nextOffset) {
        runOffsetMs = sanitize(nextOffset);
      },
      start() {
        if (destroyed || timer !== null) return;
        emitClock();
        timer = setInterval(() => {
          if (destroyed) return;
          const r = readClock();
          if (!r.playing && lastEp === r.episodeId && lastMs === r.episodeTimeMs) return;
          emitClock();
        }, intervalMs);
      },
      stop,
      destroy() {
        destroyed = true;
        stop();
      },
    };
  };

  const createWhiteboardTimingProbe: BridgeModule['createWhiteboardTimingProbe'] = (
    readMediaTimeMs,
  ) => {
    const recorded = new Map<string, { observedOnsetMs: number; observedEndMs?: number }>();
    return {
      recordOnset(cueId) {
        const existing = recorded.get(cueId);
        if (existing) return existing.observedOnsetMs;
        const now = sanitize(readMediaTimeMs());
        recorded.set(cueId, { observedOnsetMs: now });
        return now;
      },
      recordEnd(cueId) {
        const now = sanitize(readMediaTimeMs());
        const existing = recorded.get(cueId);
        if (!existing) {
          recorded.set(cueId, { observedOnsetMs: now, observedEndMs: now });
          return now;
        }
        if (existing.observedEndMs === undefined) existing.observedEndMs = now;
        return existing.observedEndMs;
      },
      observations() {
        return Array.from(recorded.entries()).map(([cueId, e]) =>
          e.observedEndMs !== undefined
            ? { cueId, observedOnsetMs: e.observedOnsetMs, observedEndMs: e.observedEndMs }
            : { cueId, observedOnsetMs: e.observedOnsetMs },
        );
      },
      report(expected) {
        const cues: CueTimingReport[] = [];
        const expectedIds = new Set<string>();
        let observedCount = 0;
        let missingCount = 0;
        let onsetInTargetCount = 0;
        let allOnsetHardOk = true;
        let maxAbsOnsetErrorMs = 0;
        let endEvaluatedCount = 0;
        let endInTargetCount = 0;
        let missingEndCount = 0;
        let maxAbsEndErrorMs = 0;

        for (const exp of expected) {
          expectedIds.add(exp.cueId);
          const obs = recorded.get(exp.cueId);
          const hasEnd = exp.expectedEndMs !== undefined;
          if (!obs) {
            missingCount += 1;
            if (hasEnd) {
              endEvaluatedCount += 1;
              missingEndCount += 1;
            }
            cues.push({
              cueId: exp.cueId,
              status: 'missing',
              expectedOnsetMs: exp.expectedOnsetMs,
              observedOnsetMs: null,
              onsetErrorMs: null,
              expectedEndMs: hasEnd ? exp.expectedEndMs : null,
              observedEndMs: null,
              endErrorMs: null,
              onsetWithinTarget: false,
              onsetWithinHardLimit: false,
              endWithinTarget: hasEnd ? false : null,
            });
            continue;
          }
          observedCount += 1;
          const onsetErrorMs = obs.observedOnsetMs - exp.expectedOnsetMs;
          maxAbsOnsetErrorMs = Math.max(maxAbsOnsetErrorMs, Math.abs(onsetErrorMs));
          const onsetWithinTarget = onsetErrorMs >= -500 && onsetErrorMs <= 300;
          const onsetWithinHardLimit = Math.abs(onsetErrorMs) <= 1000;
          if (onsetWithinTarget) onsetInTargetCount += 1;
          if (!onsetWithinHardLimit) allOnsetHardOk = false;

          let endErrorMs: number | null = null;
          let endWithinTarget: boolean | null = null;
          if (hasEnd) {
            endEvaluatedCount += 1;
            if (obs.observedEndMs !== undefined) {
              endErrorMs = obs.observedEndMs - exp.expectedEndMs;
              maxAbsEndErrorMs = Math.max(maxAbsEndErrorMs, Math.abs(endErrorMs));
              endWithinTarget = Math.abs(endErrorMs) <= 300;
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
            expectedEndMs: hasEnd ? exp.expectedEndMs : null,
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
            observedOnsetMs: obs.observedOnsetMs,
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
          passed:
            missingCount === 0 &&
            obsoleteCount === 0 &&
            missingEndCount === 0 &&
            allOnsetHardOk &&
            onsetInTargetRate >= 0.9 &&
            endInTargetRate >= 0.9,
          cues,
        };
      },
      reset() {
        recorded.clear();
      },
    };
  };

  return {
    projectEpisodeTimeMs,
    buildClockMessage,
    buildSentenceMessage,
    buildSeekMessage,
    buildPauseMessage,
    buildResumeMessage,
    buildRateMessage,
    createWhiteboardClockBridge,
    createWhiteboardTimingProbe,
  };
}

const bridgeImplementations: Array<[name: string, bridge: BridgeModule]> = [
  ['implemented bridge', bridgeImplementation],
  ['reference model', createReferenceBridgeModule()],
];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-09T10:00:00.000Z'));
  vi.unstubAllGlobals();
  resolveAudioBlobMock.mockReset();
  resolveAudioBlobMock.mockResolvedValue(new Blob(['synthetic-audio']));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// L1: AudioPlayer seek & read-only media clock position
// ---------------------------------------------------------------------------

describe('WB-AU05 L1: AudioPlayer seek and media-clock position read', () => {
  it('seeks inside a playing clip and lands within one frame of the request', async () => {
    installAudioStub(12);
    const player = new AudioPlayer();

    expect(await player.play('ep1-run-0')).toBe(true);
    await vi.advanceTimersByTimeAsync(1_250);
    expect(player.getCurrentTime()).toBe(1_250);

    // Seek forward inside the 12 s clip.
    const requestedMs = 4_320;
    expect(player.seek(requestedMs)).toBe(true);
    expect(Math.abs(player.getCurrentTime() - requestedMs)).toBeLessThanOrEqual(ONE_FRAME_MS);
    expect(player.getCurrentTime()).toBe(requestedMs);
    expect(player.getCurrentTimeSeconds()).toBeCloseTo(4.32, 6);
    expect(player.isPlaying()).toBe(true);

    // Playback continues forward from the sought point.
    await vi.advanceTimersByTimeAsync(500);
    expect(player.getCurrentTime()).toBe(4_820);

    // Seek backward using `seekSeconds`.
    expect(player.seekSeconds(1.5)).toBe(true);
    expect(Math.abs(player.getCurrentTime() - 1_500)).toBeLessThanOrEqual(ONE_FRAME_MS);
    expect(player.getCurrentTime()).toBe(1_500);

    player.destroy();
  });

  it('seeks while paused without resuming playback', async () => {
    const stub = installAudioStub(8);
    const player = new AudioPlayer();

    await player.play('ep1-run-0');
    await vi.advanceTimersByTimeAsync(1_000);
    player.pause();
    const playCallsBeforeSeek = stub.last().element.play.mock.calls.length;

    expect(player.seek(3_750)).toBe(true);
    expect(player.isPlaying()).toBe(false);
    expect(player.hasActiveAudio()).toBe(true);
    expect(player.getCurrentTime()).toBe(3_750);
    expect(stub.last().element.play.mock.calls.length).toBe(playCallsBeforeSeek);

    // Media clock remains frozen at the sought time while paused.
    await vi.advanceTimersByTimeAsync(2_000);
    expect(player.getCurrentTime()).toBe(3_750);

    player.destroy();
  });

  it('clamps seeks past finite duration and rejects non-finite or negative requests safely', async () => {
    installAudioStub(6);
    const player = new AudioPlayer();

    // Idle player rejects seek safely.
    expect(player.seek(1_000)).toBe(false);
    expect(player.getCurrentTime()).toBe(0);

    await player.play('ep1-run-0');
    await vi.advanceTimersByTimeAsync(2_000);

    // Past finite duration -> clamps to duration (6,000 ms).
    expect(player.seek(9_500)).toBe(true);
    expect(player.getCurrentTime()).toBe(6_000);

    // Move back to 2,500 ms so we can verify rejected inputs leave currentTime untouched.
    expect(player.seek(2_500)).toBe(true);
    expect(player.seek(-1)).toBe(false);
    expect(player.seek(-500)).toBe(false);
    expect(player.seek(Number.NaN)).toBe(false);
    expect(player.seek(Number.POSITIVE_INFINITY)).toBe(false);
    expect(player.seek(Number.NEGATIVE_INFINITY)).toBe(false);
    expect(player.seekSeconds(-0.5)).toBe(false);
    expect(player.seekSeconds(Number.NaN)).toBe(false);
    expect(player.getCurrentTime()).toBe(2_500);

    // After stop, seek returns false.
    player.stop();
    expect(player.seek(1_000)).toBe(false);
    expect(player.getCurrentTime()).toBe(0);
  });

  it('handles unknown (NaN / Infinity) duration without throwing and preserves rate cap 0.5–2', async () => {
    const stub = installAudioStub(Number.NaN);
    const player = new AudioPlayer();

    await player.play('ep1-stream');
    expect(player.getDuration()).toBe(0);
    expect(player.seek(3_200)).toBe(true);
    expect(player.getCurrentTime()).toBe(3_200);

    stub.last().setDuration(Number.POSITIVE_INFINITY);
    expect(player.getDuration()).toBe(Number.POSITIVE_INFINITY);
    expect(player.seek(4_100)).toBe(true);
    expect(player.getCurrentTime()).toBe(4_100);

    // PPD-07 b: playback rate stays clamped to [0.5, 2].
    player.setPlaybackRate(4);
    expect(player.getPlaybackRate()).toBe(2);
    player.setPlaybackRate(0.1);
    expect(player.getPlaybackRate()).toBe(0.5);
    player.setPlaybackRate(1.5);
    expect(player.getPlaybackRate()).toBe(1.5);

    const pos = player.getPosition();
    expect(pos).toEqual({
      currentTimeMs: 4_100,
      currentTimeSeconds: 4.1,
      durationMs: 0,
      playing: true,
      active: true,
      playbackRate: 1.5,
    });

    player.destroy();
    expect(player.getPosition()).toEqual({
      currentTimeMs: 0,
      currentTimeSeconds: 0,
      durationMs: 0,
      playing: false,
      active: false,
      playbackRate: 1.5,
    });
  });
});

// ---------------------------------------------------------------------------
// Clock projection to the kafuo-whiteboard v1 bridge
// ---------------------------------------------------------------------------

describe.each(bridgeImplementations)('WB-AU05 clock projection on %s', (_name, bridgeMod) => {
  it('emits validated clock, sentence, seek, pause, resume, and rate messages from AudioPlayer', async () => {
    installAudioStub(15);
    const player = new AudioPlayer();
    const sent: WhiteboardHostMessage[] = [];
    const readings: BridgeClockReading[] = [];

    await player.play('ep-1-run-0');
    player.setPlaybackRate(1.5);

    const bridge = bridgeMod.createWhiteboardClockBridge({
      episodeId: 'ep-1',
      clock: player,
      send: (msg) => sent.push(msg),
      runOffsetMs: 10_000,
      intervalMs: 50,
      onClockReading: (r) => readings.push(r),
    });

    bridge.start();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({
      channel: WHITEBOARD_BRIDGE_CHANNEL,
      v: WHITEBOARD_BRIDGE_VERSION,
      kind: 'clock',
      episodeId: 'ep-1',
      episodeTimeMs: 10_000,
    });

    // Advance 100 wall ms at 1.5x -> 150 media ms (two 50 ms ticks: +75 ms, +150 ms).
    await vi.advanceTimersByTimeAsync(100);
    const clockMsgs = sent.filter((m) => m.kind === 'clock');
    expect(clockMsgs.map((m) => m.episodeTimeMs)).toEqual([10_000, 10_075, 10_150]);
    expect(readings.at(-1)).toMatchObject({
      episodeId: 'ep-1',
      clipTimeMs: 150,
      runOffsetMs: 10_000,
      episodeTimeMs: 10_150,
      playing: true,
      rate: 1.5,
    });

    // Sentence, rate, pause, seek while paused, and resume messages all validate cleanly.
    expect(bridge.emitSentence('s-2')).toBe(true);
    expect(bridge.emitRate(1.5)).toBe(true);
    player.pause();
    bridge.emitPause();

    const countAfterPause = sent.length;
    // While paused with unchanged position, periodic ticks stay quiet.
    await vi.advanceTimersByTimeAsync(200);
    expect(sent.length).toBe(countAfterPause);

    // Seeking while paused emits a fresh clock reading on the next tick.
    expect(player.seek(2_000)).toBe(true);
    expect(bridge.emitSeek('s-3')).toBe(true);
    await vi.advanceTimersByTimeAsync(50);
    const lastClock = sent.filter((m) => m.kind === 'clock').at(-1);
    expect(lastClock?.episodeTimeMs).toBe(12_000);

    player.resume();
    bridge.emitResume();
    expect(sent.slice(-2).map((m) => m.kind)).toEqual(['resume', 'clock']);

    // Switch run offset (TC-04 multi-run support) and episode id.
    bridge.setRunOffsetMs(15_000);
    expect(bridge.readClock().episodeTimeMs).toBe(17_000);
    bridge.setEpisode('ep-2', 0);
    expect(bridge.emitClock()?.episodeId).toBe('ep-2');

    // Every emitted message round-trips through the C3 host-protocol validator.
    for (const msg of sent) {
      expect(parseWhiteboardHostMessage(msg)).toEqual(msg);
    }

    // Invalid inputs are rejected cleanly.
    expect(bridgeMod.buildClockMessage('', 100)).toBeNull();
    expect(bridgeMod.buildClockMessage('ep-1', -10)).toBeNull();
    expect(bridgeMod.buildClockMessage('ep-1', Number.NaN)).toBeNull();
    expect(bridgeMod.buildRateMessage(0)).toBeNull();
    expect(bridgeMod.buildRateMessage(-1)).toBeNull();

    bridge.destroy();
    const afterDestroy = sent.length;
    await vi.advanceTimersByTimeAsync(200);
    expect(bridge.emitClock()).toBeNull();
    expect(sent.length).toBe(afterDestroy);
    player.destroy();
  });
});

// ---------------------------------------------------------------------------
// Fixture timing probe reports onset and end error per cue on the media clock
// ---------------------------------------------------------------------------

// Synthetic two-run control. Sample clock crossings, not paint frames or real word onsets.
it.each([0.75, 1, 1.5])('tracks the second Arabic cue after a hold at %sx', async (rate) => {
  const text = 'نكتب المعطيات، وبعد المقارنة نكتب النتيجة';
  const cue = { sentenceId: 'answer', text: 'نكتب', occurrence: 2 };
  const sentences = [
    { id: 'question', text: 'كم الناتج؟' },
    { id: 'answer', text },
  ];
  const content: WhiteboardEpisodeContent = {
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: {
      episodeId: 'control',
      title: 'قياس',
      lang: 'ar-SA',
      steps: [
        {
          id: 'step',
          title: 'حل',
          say: sentences.map((s) => s.text).join(' '),
          sentences,
          ops: [
            { op: 'write', id: 'answer-ink', x: 200, y: 220, text: '٦', cue },
            { op: 'spotlight', target: 'answer-ink', cue },
            { op: 'write', id: 'unit', x: 300, y: 220, text: 'سم', cue },
          ],
        },
      ],
    },
  };
  const map = episodeSentenceTimeMap(content, [
    { durationMs: 1200, segments: [{ startMs: 0, endMs: 1200, sentenceIds: ['question'] }] },
    {
      durationMs: 7200,
      segments: [{ startMs: 0, endMs: 7200, speechEndMs: 6600, sentenceIds: ['answer'] }],
    },
  ])!;
  const answer = map.runs[1]!.sentences[0]!;
  const start = text.lastIndexOf(cue.text);
  const sources = new WeakMap<object, string>();
  const build = () =>
    buildWhiteboardEpisodeWindows(content, map, undefined, sources).timeline.entries;
  const estimated = build();
  expect(estimated[0]!.startMs).toBeCloseTo((6600 * start) / text.length);
  expect(estimated.every((e) => !sources.has(e))).toBe(true);
  const lone = structuredClone(content);
  lone.program.steps[0]!.ops.splice(1);
  const [loneWrite] = buildWhiteboardEpisodeWindows(lone, map, undefined, sources).timeline.entries;
  expect(loneWrite!.startMs).toBe(estimated[0]!.startMs);
  expect(loneWrite!.endMs).toBe(6600);
  expect(sources.has(loneWrite!)).toBe(false);
  answer.words = [
    { start: 0, end: 4, startMs: 0, endMs: 400, source: 'alignment' },
    { start, end: start + 4, startMs: 5700, endMs: 6100, source: 'alignment' },
  ];
  const entries = build();
  // The spotlight shares the first stroke and reserves 320 ms for its effect.
  expect(entries.map((e) => e.startMs)).toEqual([5700, 5700, 6020]);
  expect(entries.every((e) => e.sentenceId === 'answer' && e.endMs <= 6600)).toBe(true);
  expect(entries.map((e) => sources.get(e))).toEqual(['alignment', 'alignment', undefined]);
  const offset = map.runs[0]!.durationMs;
  installAudioStub(7.2);
  const player = new AudioPlayer();
  await player.play('answer-run');
  player.setPlaybackRate(rate);
  const clocks: number[] = [];
  const bridge = bridgeImplementation.createWhiteboardClockBridge({
    episodeId: 'control',
    clock: player,
    send: () => {},
    runOffsetMs: offset,
    intervalMs: 10,
    onClockReading: (reading) => clocks.push(reading.episodeTimeMs),
  });
  try {
    bridge.start();
    player.pause();
    bridge.emitPause();
    expect(player.seek(4500)).toBe(true);
    expect(bridge.emitSeek('answer')).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(bridge.readClock().episodeTimeMs).toBe(offset + 4500);
    expect(clocks.every((ms) => ms < offset + loneWrite!.startMs)).toBe(true);
    player.resume();
    bridge.emitResume();
    await vi.advanceTimersByTimeAsync(1000);
    expect(bridge.readClock().episodeTimeMs).toBeCloseTo(offset + 4500 + 1000 * rate, 0);
    // Advance through the last aligned stroke at every rate without reaching clip end.
    await vi.advanceTimersByTimeAsync(Math.ceil(1600 / rate) - 1000);
    for (const entry of [loneWrite!, ...entries]) {
      const target = offset + entry.startMs;
      const crossing = clocks.find((ms) => ms >= target);
      expect(crossing).toBeDefined();
      expect(crossing! - target).toBeLessThanOrEqual(ONE_FRAME_MS);
    }
  } finally {
    bridge.destroy();
    player.destroy();
  }
});

describe.each(bridgeImplementations)('WB-AU05 timing probe on %s', (_name, bridgeMod) => {
  it('samples visible cue onset and end on the media clock (unaffected by pauses and stalls)', async () => {
    const stub = installAudioStub(20);
    const player = new AudioPlayer();

    await player.play('ep-1-run-0');
    const runOffsetMs = 1_000;
    const probe = bridgeMod.createWhiteboardTimingProbe(() =>
      bridgeMod.projectEpisodeTimeMs(player.getCurrentTime(), runOffsetMs),
    );

    // Cue 1: expected onset 1,500, end 2,400. Fires 40 ms late, ends 20 ms early.
    await vi.advanceTimersByTimeAsync(540); // media 540 -> episode 1,540
    expect(probe.recordOnset('cue-1')).toBe(1_540);

    // Mid-cue 2 s buffer stall: wall clock advances, media clock holds steady.
    stub.last().stall(true);
    await vi.advanceTimersByTimeAsync(2_000);
    stub.last().stall(false);

    // Advance 840 media ms -> episode 2,380.
    await vi.advanceTimersByTimeAsync(840);
    expect(probe.recordEnd('cue-1')).toBe(2_380);

    // Pause for 3 s, switch to 1.5x, resume, then fire cue-2 (expected onset 3,500, end 4,500).
    player.pause();
    await vi.advanceTimersByTimeAsync(3_000);
    player.setPlaybackRate(1.5);
    player.resume();

    // Need 1,000 media ms to reach episode 3,380 (-120 ms early onset): 1000 / 1.5 = 666.67 wall ms.
    await vi.advanceTimersByTimeAsync(666); // +999 media ms -> 3,379
    expect(probe.recordOnset('cue-2')).toBe(3_379);

    // Seek directly to clip 3,600 (episode 4,600 -> +100 ms late end for cue-2).
    expect(player.seek(3_600)).toBe(true);
    expect(probe.recordEnd('cue-2')).toBe(4_600);

    const summary = probe.report([
      { cueId: 'cue-1', expectedOnsetMs: 1_500, expectedEndMs: 2_400 },
      { cueId: 'cue-2', expectedOnsetMs: 3_500, expectedEndMs: 4_500 },
    ]);

    expect(summary.passed).toBe(true);
    expect(summary.totalExpected).toBe(2);
    expect(summary.observedCount).toBe(2);
    expect(summary.missingCount).toBe(0);
    expect(summary.obsoleteCount).toBe(0);
    expect(summary.onsetInTargetRate).toBe(1);
    expect(summary.endInTargetRate).toBe(1);
    expect(summary.maxAbsOnsetErrorMs).toBe(121);
    expect(summary.maxAbsEndErrorMs).toBe(100);

    expect(summary.cues).toEqual([
      {
        cueId: 'cue-1',
        status: 'ok',
        expectedOnsetMs: 1_500,
        observedOnsetMs: 1_540,
        onsetErrorMs: 40,
        expectedEndMs: 2_400,
        observedEndMs: 2_380,
        endErrorMs: -20,
        onsetWithinTarget: true,
        onsetWithinHardLimit: true,
        endWithinTarget: true,
      },
      {
        cueId: 'cue-2',
        status: 'ok',
        expectedOnsetMs: 3_500,
        observedOnsetMs: 3_379,
        onsetErrorMs: -121,
        expectedEndMs: 4_500,
        observedEndMs: 4_600,
        endErrorMs: 100,
        onsetWithinTarget: true,
        onsetWithinHardLimit: true,
        endWithinTarget: true,
      },
    ]);

    player.destroy();
  });

  it('reports out-of-bounds onset/end errors, missing cues, missing ends, and obsolete cues', () => {
    let mediaTimeMs = 0;
    const probe = bridgeMod.createWhiteboardTimingProbe(() => mediaTimeMs);

    // Onset 1,200 ms late (exceeds 1,000 ms hard limit) and end 450 ms late (exceeds ±300 ms).
    mediaTimeMs = 2_200;
    probe.recordOnset('cue-late');
    mediaTimeMs = 3_450;
    probe.recordEnd('cue-late');

    // Observed onset but never recorded an end despite expectedEndMs.
    mediaTimeMs = 4_000;
    probe.recordOnset('cue-stuck');

    // Obsolete cue that was not expected.
    mediaTimeMs = 4_100;
    probe.recordOnset('cue-obsolete');

    const summary = probe.report([
      { cueId: 'cue-late', expectedOnsetMs: 1_000, expectedEndMs: 3_000 },
      { cueId: 'cue-stuck', expectedOnsetMs: 4_000, expectedEndMs: 4_500 },
      { cueId: 'cue-missing', expectedOnsetMs: 5_000 },
    ]);

    expect(summary.passed).toBe(false);
    expect(summary.missingCount).toBe(1);
    expect(summary.obsoleteCount).toBe(1);
    expect(summary.maxAbsOnsetErrorMs).toBe(1_200);
    expect(summary.maxAbsEndErrorMs).toBe(450);

    const byId = new Map(summary.cues.map((c) => [c.cueId, c]));
    expect(byId.get('cue-late')).toMatchObject({
      status: 'ok',
      onsetErrorMs: 1_200,
      endErrorMs: 450,
      onsetWithinTarget: false,
      onsetWithinHardLimit: false,
      endWithinTarget: false,
    });
    expect(byId.get('cue-stuck')).toMatchObject({
      status: 'ok',
      onsetErrorMs: 0,
      endErrorMs: null,
      onsetWithinTarget: true,
      endWithinTarget: false,
    });
    expect(byId.get('cue-missing')).toMatchObject({
      status: 'missing',
      observedOnsetMs: null,
      onsetErrorMs: null,
    });
    expect(byId.get('cue-obsolete')).toMatchObject({
      status: 'obsolete',
      expectedOnsetMs: null,
      observedOnsetMs: 4_100,
    });

    probe.reset();
    expect(probe.observations()).toEqual([]);
  });
});

describe('WB-AU05 missing visible events', () => {
  it('reports an end-only callback as a missing onset', () => {
    const probe = bridgeImplementation.createWhiteboardTimingProbe(() => 1_200);
    probe.recordEnd('cue-1');

    const report = probe.report([{ cueId: 'cue-1', expectedOnsetMs: 1_000, expectedEndMs: 1_200 }]);
    expect(report.passed).toBe(false);
    expect(report.missingCount).toBe(1);
    expect(report.cues[0]).toMatchObject({
      status: 'missing',
      observedOnsetMs: null,
      observedEndMs: 1_200,
    });
  });

  it('does not pass when no cue was sampled or expected', () => {
    const probe = bridgeImplementation.createWhiteboardTimingProbe(() => 0);
    expect(probe.report([]).passed).toBe(false);
  });
});
