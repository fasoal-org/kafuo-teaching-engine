/**
 * WB-RT02: Host-supplied audio clock and per-op timeline window driver.
 *
 * The host owns audio and the clock; the runtime follows. When an episode carries a C2
 * timeline (`WhiteboardBridgeTimeline`), each op with an entry `{ startMs, endMs }` waits
 * until `startMs` on the host clock and completes inside `[startMs, endMs]` at any positive
 * playback rate (`0.75×`, `1×`, `1.5×`, …), freezing when paused and aborting immediately on
 * token cancellation so a stale token never draws.
 *
 * Pure and dependency-free beyond `./host-protocol`. Compiled and inlined into the
 * self-contained runtime document alongside `./bridge.ts` by `scripts/build-document.mjs`.
 */
import type { WhiteboardBridgeEpisode } from './host-protocol';

/** One op's scheduled time window on its episode clock (milliseconds). */
export interface WhiteboardOpWindow {
  sentenceId: string;
  startMs: number;
  endMs: number;
}

/** Active op window passed into `anim` with proportional duration scale. */
export interface WhiteboardActiveOpWindow {
  startMs: number;
  endMs: number;
  effectiveEndMs: number;
  scale: number;
}

export interface WhiteboardClockState {
  episodeId: string | null;
  episodeTimeMs: number;
  rate: number;
  paused: boolean;
  hasReading: boolean;
}

export interface WhiteboardClockOptions {
  /** Wall-clock millisecond source (defaults to `performance.now`). */
  now?: () => number;
  /** Optional timer scheduler for sub-frame precision near window edges (defaults to `setTimeout`). */
  scheduleTimer?: (callback: () => void, delayMs: number) => () => void;
}

export interface WhiteboardClockAnimOptions {
  /** Upstream content-based duration in ms (used for proportional scaling or fallback). */
  ms: number;
  /** Active timeline window for the current op, or `null` when the op has no timeline entry. */
  window: WhiteboardActiveOpWindow | null;
  /** Frame progress callback (`0..1`). Never invoked once `isCancelled()` is true. */
  fn: (k: number) => void;
  /** Returns true when the animation's token is stale and must abort immediately. */
  isCancelled: () => boolean;
  /** Error value thrown when cancelled (upstream `CANCEL`). */
  cancelError: unknown;
  /** Resolves on the next animation frame. */
  nextFrame: () => Promise<unknown>;
}

export interface WhiteboardClock {
  setTimelines(episodes: WhiteboardBridgeEpisode[]): void;
  hasTimeline(episodeId?: string | null): boolean;
  isDriving(): boolean;
  getOpWindow(episodeId: string, stepId: string, opIndex: number): WhiteboardOpWindow | null;
  sync(episodeId: string, episodeTimeMs: number): void;
  setPaused(paused: boolean): void;
  setRate(rate: number): void;
  getState(): WhiteboardClockState;
  nowMs(): number;
  reset(episodeId?: string | null): void;
  notify(): void;
  waitUntil(
    targetMs: number,
    isCancelled: () => boolean,
    cancelError: unknown,
    nextFrame: () => Promise<unknown>,
  ): Promise<void>;
  runAnim(opts: WhiteboardClockAnimOptions): Promise<void>;
}

/** Estimates an op's upstream content-based reveal duration in ms for proportional scaling. */
export function estimateOpUpstreamMs(op: Record<string, unknown>): number {
  const kind = op.op;
  if (kind === 'erase') return 500;
  if (kind === 'write') {
    const lines = String(op.text ?? '').split('\n');
    let total = 0;
    for (const line of lines) {
      const cjk = /[\u3400-\u9fff]/.test(line);
      total += Math.max(280, line.length * (cjk ? 110 : 62));
    }
    if (op.underline) total += 400;
    return Math.max(280, total);
  }
  if (kind === 'line') {
    if (op.dash) return 450;
    const dx = Number(op.x2 ?? 0) - Number(op.x1 ?? 0);
    const dy = Number(op.y2 ?? 0) - Number(op.y1 ?? 0);
    const len = Math.hypot(dx, dy);
    return Math.min(2200, Math.max(260, len * 1.7));
  }
  if (kind === 'rect') {
    const w = Math.abs(Number(op.w ?? 0));
    const h = Math.abs(Number(op.h ?? 0));
    const stroke = op.dash ? 450 : Math.min(2200, Math.max(260, 2 * (w + h) * 1.7));
    return stroke + (op.fill ? 300 : 0);
  }
  if (kind === 'ellipse') {
    const rx = Math.abs(Number(op.rx ?? 0));
    const ry = Math.abs(Number(op.ry ?? 0));
    const perim = Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry)));
    const stroke = op.dash ? 450 : Math.min(2200, Math.max(260, perim * 1.7));
    return stroke + (op.fill ? 300 : 0);
  }
  if (kind === 'path') {
    const stroke = op.dash ? 450 : 900;
    return stroke + (op.fill ? 300 : 0);
  }
  if (kind === 'widget') return 700;
  return 500;
}

/**
 * Computes proportional scaling for an op inside `[startMs, endMs]`.
 * Reserves a small rate-scaled finish margin (capped at 15% of the window) so an animation
 * driven by `requestAnimationFrame` completes inside `endMs` even under 16ms frame jitter.
 */
export function computeOpWindowScale(
  window: WhiteboardOpWindow,
  estimatedUpstreamMs: number,
  rate = 1,
): WhiteboardActiveOpWindow {
  const duration = Math.max(0, window.endMs - window.startMs);
  const safeRate = typeof rate === 'number' && Number.isFinite(rate) && rate > 0 ? rate : 1;
  const lead = duration > 40 ? Math.min(duration * 0.15, 20 * Math.max(1, safeRate)) : 0;
  const effectiveEndMs = Math.max(window.startMs, window.endMs - lead);
  const effectiveDuration = Math.max(0, effectiveEndMs - window.startMs);
  const denom = estimatedUpstreamMs > 0 ? estimatedUpstreamMs : 1;
  return {
    startMs: window.startMs,
    endMs: window.endMs,
    effectiveEndMs,
    scale: effectiveDuration / denom,
  };
}

/** Linear animation progress clamped to `[0, 1]`. */
export function computeAnimProgress(nowMs: number, startMs: number, endMs: number): number {
  const span = endMs - startMs;
  if (span <= 0) return 1;
  const ratio = (nowMs - startMs) / span;
  if (ratio <= 0) return 0;
  if (ratio >= 1) return 1;
  return ratio;
}

function defaultNow(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function defaultScheduleTimer(callback: () => void, delayMs: number): () => void {
  const handle = setTimeout(callback, Math.max(0, Math.ceil(delayMs)));
  return () => clearTimeout(handle);
}

/** Creates a host-clock and timeline driver for the whiteboard runtime. */
export function createWhiteboardClock(options: WhiteboardClockOptions = {}): WhiteboardClock {
  const wallNow = options.now ?? defaultNow;
  const scheduleTimer =
    options.scheduleTimer ?? (typeof setTimeout === 'function' ? defaultScheduleTimer : undefined);

  let episodeId: string | null = null;
  let anchorEpisodeMs = 0;
  let anchorWallMs = wallNow();
  let rate = 1;
  let paused = false;
  let hasReading = false;

  const timelines = new Map<string, Map<string, WhiteboardOpWindow>>();
  const waiters = new Set<() => void>();

  const notify = (): void => {
    if (waiters.size === 0) return;
    const pending = [...waiters];
    waiters.clear();
    for (const wake of pending) wake();
  };

  const nowMs = (): number => {
    if (!hasReading) return 0;
    if (paused) return anchorEpisodeMs;
    const elapsedWall = Math.max(0, wallNow() - anchorWallMs);
    return anchorEpisodeMs + elapsedWall * rate;
  };

  const waitStep = (nextFrame: () => Promise<unknown>, remainingEpisodeMs: number): Promise<void> =>
    new Promise((resolve) => {
      let settled = false;
      let cancelTimer: (() => void) | undefined;

      const finish = (): void => {
        if (settled) return;
        settled = true;
        waiters.delete(finish);
        if (cancelTimer) cancelTimer();
        resolve();
      };

      waiters.add(finish);

      if (
        !paused &&
        scheduleTimer &&
        remainingEpisodeMs > 0 &&
        Number.isFinite(remainingEpisodeMs)
      ) {
        const wallDelay = remainingEpisodeMs / rate;
        if (wallDelay <= 50) {
          cancelTimer = scheduleTimer(finish, wallDelay);
        }
      }

      void nextFrame().then(finish, finish);
    });

  return {
    setTimelines(episodes: WhiteboardBridgeEpisode[]) {
      timelines.clear();
      for (const ep of episodes) {
        if (!ep.timeline || ep.timeline.entries.length === 0) continue;
        const map = new Map<string, WhiteboardOpWindow>();
        for (const entry of ep.timeline.entries) {
          map.set(`${entry.stepId}:${entry.opIndex}`, {
            sentenceId: entry.sentenceId,
            startMs: entry.startMs,
            endMs: entry.endMs,
          });
        }
        timelines.set(ep.episodeId, map);
      }
    },

    hasTimeline(epId?: string | null): boolean {
      const target = epId !== undefined ? epId : episodeId;
      return target !== null && timelines.has(target);
    },

    isDriving(): boolean {
      return hasReading && episodeId !== null && timelines.has(episodeId);
    },

    getOpWindow(epId: string, stepId: string, opIndex: number): WhiteboardOpWindow | null {
      const map = timelines.get(epId);
      if (!map) return null;
      return map.get(`${stepId}:${opIndex}`) ?? null;
    },

    sync(epId: string, episodeTimeMs: number) {
      if (
        typeof episodeTimeMs !== 'number' ||
        !Number.isFinite(episodeTimeMs) ||
        episodeTimeMs < 0
      ) {
        return;
      }
      episodeId = epId;
      anchorEpisodeMs = episodeTimeMs;
      anchorWallMs = wallNow();
      hasReading = true;
      notify();
    },

    setPaused(nextPaused: boolean) {
      const flag = Boolean(nextPaused);
      if (hasReading && !paused) {
        anchorEpisodeMs = nowMs();
      }
      anchorWallMs = wallNow();
      paused = flag;
      notify();
    },

    setRate(nextRate: number) {
      if (typeof nextRate !== 'number' || !Number.isFinite(nextRate) || nextRate <= 0) return;
      if (hasReading && !paused) {
        anchorEpisodeMs = nowMs();
      }
      anchorWallMs = wallNow();
      rate = nextRate;
      notify();
    },

    getState(): WhiteboardClockState {
      return {
        episodeId,
        episodeTimeMs: nowMs(),
        rate,
        paused,
        hasReading,
      };
    },

    nowMs,

    reset(epId?: string | null) {
      episodeId = epId !== undefined ? epId : null;
      anchorEpisodeMs = 0;
      anchorWallMs = wallNow();
      hasReading = false;
      notify();
    },

    notify,

    async waitUntil(
      targetMs: number,
      isCancelled: () => boolean,
      cancelError: unknown,
      nextFrame: () => Promise<unknown>,
    ): Promise<void> {
      if (isCancelled()) throw cancelError;
      while (!hasReading || paused || nowMs() < targetMs) {
        const remaining = targetMs - nowMs();
        await waitStep(nextFrame, remaining);
        if (isCancelled()) throw cancelError;
      }
    },

    async runAnim(opts: WhiteboardClockAnimOptions): Promise<void> {
      const { ms, window, fn, isCancelled, cancelError, nextFrame } = opts;
      if (isCancelled()) throw cancelError;

      const currentMs = nowMs();
      let subStartMs: number;
      let subEndMs: number;

      if (window) {
        subStartMs = Math.max(window.startMs, currentMs);
        const remaining = Math.max(0, window.effectiveEndMs - subStartMs);
        const scaled = Math.max(0, ms * window.scale);
        const dur = Math.min(scaled, remaining);
        subEndMs = Math.min(window.effectiveEndMs, subStartMs + dur);
      } else {
        subStartMs = currentMs;
        subEndMs = currentMs + Math.max(0, ms);
      }

      if (subEndMs <= subStartMs || currentMs >= subEndMs) {
        if (isCancelled()) throw cancelError;
        fn(1);
        return;
      }

      let previous = 0;
      fn(previous);
      while (paused || nowMs() < subEndMs) {
        const remaining = subEndMs - nowMs();
        await waitStep(nextFrame, remaining);
        if (isCancelled()) throw cancelError;
        if (paused) continue;
        const progress = computeAnimProgress(nowMs(), subStartMs, subEndMs);
        // A fresh sample can correct the interpolated clock back by a fraction of a frame.
        if (progress > previous) {
          fn(progress);
          previous = progress;
        }
        if (progress >= 1) return;
      }
      if (isCancelled()) throw cancelError;
      fn(1);
    },
  };
}
