import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createWhiteboardThinkingStop } from '@/lib/playback/thinking-stop';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('counts the authored time, whatever it is, and ends once', () => {
  const done = vi.fn();
  const stop = createWhiteboardThinkingStop(8000, done);
  vi.advanceTimersByTime(3000);
  expect(stop.remainingMs).toBe(5000);
  vi.advanceTimersByTime(4999);
  expect(done).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(done).toHaveBeenCalledTimes(1);
  stop.keepOpen();
  stop.resume();
  vi.advanceTimersByTime(60_000);
  expect(done).toHaveBeenCalledTimes(1);
  expect(stop.keptOpen).toBe(false);
});

it('stays open after more time was asked for, until the learner continues', () => {
  const done = vi.fn();
  const heard = vi.fn();
  const stop = createWhiteboardThinkingStop(5000, done);
  stop.subscribe(heard);
  vi.advanceTimersByTime(4000);
  stop.keepOpen();
  expect(stop.keptOpen).toBe(true);
  expect(heard).toHaveBeenCalledTimes(1);
  // Looking at an earlier part and coming back never starts the time again.
  stop.pause();
  stop.resume();
  vi.advanceTimersByTime(600_000);
  expect(done).not.toHaveBeenCalled();
});

it('gives the rest of the time back after a look at an earlier part', () => {
  const done = vi.fn();
  const stop = createWhiteboardThinkingStop(5000, done);
  vi.advanceTimersByTime(2000);
  stop.pause();
  vi.advanceTimersByTime(90_000);
  expect(stop.remainingMs).toBe(3000);
  stop.resume();
  stop.resume();
  vi.advanceTimersByTime(2999);
  expect(done).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(done).toHaveBeenCalledTimes(1);
});

it('runs again only when everything that covered the board is gone', () => {
  const done = vi.fn();
  const stop = createWhiteboardThinkingStop(5000, done);
  stop.pause('quiz');
  stop.pause('outline');
  stop.resume('outline');
  vi.advanceTimersByTime(60_000);
  expect(done).not.toHaveBeenCalled();
  stop.resume('quiz');
  vi.advanceTimersByTime(5000);
  expect(done).toHaveBeenCalledTimes(1);
});

it('does nothing after the stop left the screen', () => {
  const done = vi.fn();
  const stop = createWhiteboardThinkingStop(5000, done);
  stop.dispose();
  stop.resume();
  vi.advanceTimersByTime(60_000);
  expect(done).not.toHaveBeenCalled();
});
