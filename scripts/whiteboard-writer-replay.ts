// Offline W1 admission simulation. Inputs are synthetic or sanitized dispatch
// records. Run the decision against a fresh, serialized snapshot for each claim.
// This cannot grant a real provider permit or establish durable ownership.
import { WHITEBOARD_TIMEOUTS } from '../lib/server/teaching-model/whiteboard-timeouts';
import type { AttemptOutcome } from '../lib/server/teaching-model/classify-failure';

type Dispatch = {
  id: string;
  section: number;
  pin: string; // exact provider, deployment, reasoning, contract and immutable inputs
  request: string; // request fingerprint, includes correction context
  kind: 'initial' | 'transport' | 'field' | 'register' | 'rewrite';
};
type Result =
  | AttemptOutcome
  | 'in_flight'
  | 'field_rejected'
  | 'register_rejected'
  | 'rewrite_required';
export type ReplayCall = Dispatch & {
  result: Result;
  repeatable?: 'transient_transport' | 'incomplete_stream';
};
export interface ReplaySnapshot {
  pin: string;
  sections: number;
  calls: readonly ReplayCall[];
  status:
    | 'owned'
    | 'cancelled'
    | 'ownership_lost'
    | 'storage_unavailable'
    | 'outage'
    | 'unsupported_image'
    | 'unavailable';
  elapsedMs: number;
  hostRemainingMs: number;
  waitMs: number;
  remainingWorkMs: number;
  // Job-wide figures include other scenes, audio and unsettled reservations.
  committedMicros: number;
  outstandingMicros: number;
  remainingWorkMicros: number;
  boundMicros: number | null;
}
const unsigned = (n: number) => Number.isSafeInteger(n) && n >= 0;
const transient = new Set<Result>(['timeout', 'rate_limited', 'empty_output']);
function transition(last: ReplayCall | undefined, next: Dispatch) {
  if (!last) return next.kind === 'initial' ? 'valid' : 'incompatible';
  if (last.result === 'succeeded' || last.result === 'in_flight') return 'already_claimed';
  if (
    transient.has(last.result) ||
    (last.result === 'provider_error' && last.repeatable === 'transient_transport') ||
    (last.result === 'unusable_output' && last.repeatable === 'incomplete_stream')
  )
    return next.kind === 'transport' && last.request === next.request ? 'valid' : 'changed_request';
  const required =
    last.result === 'field_rejected'
      ? 'field'
      : last.result === 'register_rejected'
        ? 'register'
        : last.result === 'rewrite_required'
          ? 'rewrite'
          : undefined;
  if (!required) return 'terminal';
  return next.kind === required && last.request !== next.request ? 'valid' : 'invalid_correction';
}

export function replayAdmission(job: ReplaySnapshot, next: Dispatch) {
  if (job.status !== 'owned') return job.status;
  const { calls, pin, sections } = job;
  if (
    !pin ||
    !next.id ||
    !next.request ||
    !Number.isSafeInteger(sections) ||
    sections < 1 ||
    new Set(calls.map((c) => c.id)).size !== calls.length ||
    [...calls, next].some(
      (c) => !c.id || !c.request || c.pin !== pin || !unsigned(c.section) || c.section >= sections,
    )
  )
    return 'incompatible';
  if (calls.some((c) => c.id === next.id)) return 'duplicate';
  const prior = new Map<number, ReplayCall>();
  const seen = new Set<string>();
  const fingerprint = (call: Dispatch) => JSON.stringify([call.section, call.request]);
  for (const call of calls) {
    if (call.kind !== 'transport' && seen.has(fingerprint(call))) return 'incompatible';
    seen.add(fingerprint(call));
    if (transition(prior.get(call.section), call) !== 'valid') return 'incompatible';
    prior.set(call.section, call);
  }
  if (calls.length - prior.size > 3) return 'incompatible';
  const last = prior.get(next.section);
  const decision = transition(last, next);
  if (decision !== 'valid') return decision;
  if (last && calls.length - prior.size >= 3) return 'exhausted';
  if (last && next.kind !== 'transport' && seen.has(fingerprint(next))) return 'invalid_correction';
  const {
    waitMs,
    remainingWorkMs,
    elapsedMs,
    hostRemainingMs,
    committedMicros,
    outstandingMicros,
    remainingWorkMicros,
    boundMicros,
  } = job;
  if (
    ![waitMs, remainingWorkMs, elapsedMs, hostRemainingMs].every(unsigned) ||
    waitMs + WHITEBOARD_TIMEOUTS.timeoutMs + remainingWorkMs + 120000 >
      Math.min(45 * 60000 - elapsedMs, hostRemainingMs)
  )
    return 'deadline';
  if (
    boundMicros === null ||
    boundMicros <= 0 ||
    ![committedMicros, outstandingMicros, remainingWorkMicros, boundMicros].every(unsigned) ||
    committedMicros + outstandingMicros + remainingWorkMicros + boundMicros > 5000000
  )
    return 'cost';
  return 'fits';
}
