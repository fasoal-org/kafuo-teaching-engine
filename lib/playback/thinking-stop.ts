/**
 * The time of one optional thinking stop. A learner may ask for more time, which keeps the
 * stop open until they continue. Looking at an earlier part holds the time and gives the rest
 * of it back afterwards. A required answer has no such stop, so it cannot be passed here.
 *
 * The Flutter player has the same rules (`runner_whiteboard_thinking_stop.dart`).
 */
export interface WhiteboardThinkingStop {
  /** What is left of the authored time. */
  readonly remainingMs: number;
  /** The learner asked for more time: only they continue. */
  readonly keptOpen: boolean;
  keepOpen(): void;
  /** Stop counting while the learner looks at an earlier part, then go on from there. */
  pause(): void;
  resume(): void;
  /** The stop ended or left the screen. */
  dispose(): void;
  subscribe(listener: () => void): () => void;
}

export function createWhiteboardThinkingStop(
  durationMs: number,
  onElapsed: () => void,
  now: () => number = () => Date.now(),
): WhiteboardThinkingStop {
  const listeners = new Set<() => void>();
  let left = durationMs;
  let startedAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let keptOpen = false;
  let over = false;
  const tell = () => {
    for (const listener of [...listeners]) listener();
  };
  const halt = () => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
    left = Math.max(0, left - (now() - startedAt));
  };
  const run = () => {
    if (over || keptOpen || timer !== undefined) return;
    startedAt = now();
    timer = setTimeout(() => {
      timer = undefined;
      left = 0;
      over = true;
      onElapsed();
    }, left);
  };
  run();
  return {
    get remainingMs() {
      return timer === undefined ? left : Math.max(0, left - (now() - startedAt));
    },
    get keptOpen() {
      return keptOpen;
    },
    keepOpen() {
      if (over || keptOpen) return;
      halt();
      keptOpen = true;
      tell();
    },
    pause() {
      if (over || timer === undefined) return;
      halt();
      tell();
    },
    resume() {
      if (over || keptOpen || timer !== undefined) return;
      run();
      tell();
    },
    dispose() {
      over = true;
      clearTimeout(timer);
      timer = undefined;
      listeners.clear();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
