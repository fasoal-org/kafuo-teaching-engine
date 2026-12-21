/**
 * GTP DG5-WP1: the one duration rule of an authored `pause` (engine, export timeline,
 * duration ledger). Pure: imports only `@openmaic/dsl` types.
 *
 * - `resume: 'auto'`: the interval `durationMs` (1…{@link MAX_PAUSE_MS} ms, wall clock:
 *   the playback speed does not shorten a thinking interval). Authored teaching time
 *   (DEC-02 a).
 * - `resume: 'learner'`: 0 — the wait is student-controlled time, never counted, and
 *   unattended playback does not model it.
 * - Anything malformed: 0 (the engine skips it).
 */
import type { PauseAction } from '@openmaic/dsl';

/** Longest authored pause (ms): a pause is an interval, never a stall. */
export const MAX_PAUSE_MS = 30_000;

/** Optional thinking time uses a learner release in signed playback, with a local deadline. */
export function optionalThinkingMs(action: PauseAction): number {
  return action.purpose === 'thinking' && action.allowContinue === true
    ? authoredPauseMs(action)
    : 0;
}

export function authoredPauseMs(action: Pick<PauseAction, 'resume' | 'durationMs'>): number {
  if (action.resume !== 'auto') return 0;
  const ms = action.durationMs;
  return typeof ms === 'number' && Number.isFinite(ms) && ms > 0 && ms <= MAX_PAUSE_MS ? ms : 0;
}
