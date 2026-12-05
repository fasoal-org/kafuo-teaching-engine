/**
 * GTP DG5-WP2 T2: persist / restore one activity's runtime state across a reload, in the
 * browser's own storage. The state carries the learner's draft (their own words) and the
 * frozen timer; never a key. The durable, attributable record of an ENDED activity is the
 * backend's formative record (WP4-T4), not this cache.
 *
 * GTP remediation GT-04: every entry is partitioned by the learner runtime identity of the
 * session ({@link activityPartition}): the grant session's `teaching_package_learner_key`
 * cookie, which the server sets at redeem as an HMAC of (tenant, package version, learner
 * session) — the same partition the runtime store uses (`lib/persistence/bootstrap.ts`).
 * It is a partition name, never proof of anything: nothing here is sent to a server as an
 * identity. Outside a grant session (owner, editor, a local course) the partition is
 * `local`.
 * - Opening a partition ({@link openActivityPartition}) deletes every entry of any OTHER
 *   partition: a new learner, tenant, session or version, and a sign-out (the grant cookie
 *   released or expired), clear what the previous context left on this browser.
 * - Old unscoped entries (`kafuo.activity.v1:*`) are deleted, never adopted.
 * - A write is skipped when the browser's partition changed after the panel opened (another
 *   tab redeemed another learner): nothing is written into the wrong partition.
 *
 * Every access is guarded: no storage (private mode, SSR, blocked) simply means nothing is
 * restored, and the activity starts fresh.
 */
import {
  persistableActivityState,
  restoreActivityState,
  type ActivityRuntimeState,
} from '@/lib/interaction/activity-runtime';
import { readGrantLearnerKeyCookie } from '@/lib/persistence/grant-session';

const LEGACY_PREFIX = 'kafuo.activity.v1:';
const PREFIX = 'kafuo.activity.v2:';
const LOCAL_PARTITION = 'local';

/** The learner runtime partition of this browser right now (`local` outside a grant). */
export function activityPartition(): string {
  return readGrantLearnerKeyCookie() ?? LOCAL_PARTITION;
}

function partitionPrefix(partition: string): string {
  return `${PREFIX}${encodeURIComponent(partition)}:`;
}

export function activityStorageKey(
  partition: string,
  stageId: string,
  sceneId: string,
  activityId: string,
): string {
  return `${partitionPrefix(partition)}state:${[stageId, sceneId, activityId]
    .map(encodeURIComponent)
    .join(':')}`;
}

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

/**
 * The current partition, after deleting every activity entry that does not belong to it
 * (another learner's, a released session's, and every unscoped legacy entry).
 */
export function openActivityPartition(): string {
  const partition = activityPartition();
  const store = storage();
  if (!store) return partition;
  try {
    const keep = partitionPrefix(partition);
    const stale: string[] = [];
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index);
      if (!key) continue;
      if (key.startsWith(LEGACY_PREFIX)) stale.push(key);
      else if (key.startsWith(PREFIX) && !key.startsWith(keep)) stale.push(key);
    }
    for (const key of stale) store.removeItem(key);
  } catch {
    // Blocked storage: nothing to clear, nothing will be restored.
  }
  return partition;
}

/** Whether a write for `partition` still belongs to this browser's current context. */
function writable(partition: string): Storage | null {
  const store = storage();
  return store && activityPartition() === partition ? store : null;
}

export function loadActivityState(
  partition: string,
  stageId: string,
  sceneId: string,
  activityId: string,
): ActivityRuntimeState | null {
  const store = storage();
  if (!store || activityPartition() !== partition) return null;
  try {
    const raw = store.getItem(activityStorageKey(partition, stageId, sceneId, activityId));
    return raw ? restoreActivityState(JSON.parse(raw), activityId) : null;
  } catch {
    return null;
  }
}

export function saveActivityState(
  partition: string,
  stageId: string,
  sceneId: string,
  state: ActivityRuntimeState,
  now: number,
): void {
  const store = writable(partition);
  if (!store) return;
  try {
    store.setItem(
      activityStorageKey(partition, stageId, sceneId, state.activityId),
      JSON.stringify(persistableActivityState(state, now)),
    );
  } catch {
    // Quota or blocked storage: the activity still works, it is just not restorable.
  }
}

export function clearActivityState(
  partition: string,
  stageId: string,
  sceneId: string,
  activityId: string,
): void {
  const store = storage();
  if (!store) return;
  try {
    store.removeItem(activityStorageKey(partition, stageId, sceneId, activityId));
  } catch {
    // ignore
  }
}

// ── GTP remediation GT-06 (contract delta D1/D2): the outcome outbox ───────────────────

/**
 * One logical submission (an attempt plus its outcome) that the backend has not durably
 * recorded yet. It holds exactly the payload that was first posted, so every retry posts the
 * same body under the same `submissionKey` (a different body under the same key would be a
 * 409 conflict). Removed as soon as the backend answers `recorded: true`.
 * - `pending`: no answer yet, or `recorded: false` with `retryable: true` → retried on
 *   reload, on reconnect and when the scene is left.
 * - `failed`: a definitive refusal (`retryable: false`) → shown as not saved, never retried
 *   automatically.
 */
export interface PendingActivityOutcome {
  submissionKey: string;
  stageId: string;
  sceneId: string;
  activityId: string;
  outcome: 'answered' | 'timed_out' | 'skipped';
  /** The submitted response (an answer only): what a retry needs, nothing more. */
  response?: string;
  sync: 'pending' | 'failed';
}

/** What a send returns: the backend's grade, or `null` when the post got no answer. */
export interface ActivityOutcomeReply {
  recorded: boolean;
  retryable: boolean;
}

export type ActivityOutcomeSend<R extends ActivityOutcomeReply = ActivityOutcomeReply> = (input: {
  sceneId: string;
  activityId: string;
  outcome: PendingActivityOutcome['outcome'];
  response?: string;
  submissionKey: string;
}) => Promise<R | null>;

function outboxPrefix(partition: string, stageId?: string): string {
  return `${partitionPrefix(partition)}outbox:${stageId === undefined ? '' : `${encodeURIComponent(stageId)}:`}`;
}

function outboxKey(partition: string, entry: PendingActivityOutcome): string {
  return `${outboxPrefix(partition, entry.stageId)}${[
    entry.sceneId,
    entry.activityId,
    entry.submissionKey,
  ]
    .map(encodeURIComponent)
    .join(':')}`;
}

function randomPart(): string {
  try {
    const bytes = new Uint8Array(9);
    globalThis.crypto.getRandomValues(bytes);
    return [...bytes].map((byte) => byte.toString(36).padStart(2, '0')).join('');
  } catch {
    return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  }
}

/** D1: `act:<activityId>:<attemptOrdinal>:<random>`, at most 200 characters. */
export function newSubmissionKey(activityId: string, attemptOrdinal: number): string {
  const suffix = `:${attemptOrdinal}:${randomPart()}`;
  return `act:${activityId.slice(0, 200 - 4 - suffix.length)}${suffix}`;
}

export function savePendingOutcome(partition: string, entry: PendingActivityOutcome): void {
  const store = writable(partition);
  if (!store) return;
  try {
    store.setItem(outboxKey(partition, entry), JSON.stringify(entry));
  } catch {
    // Quota or blocked storage: the post still happens, it just cannot be retried later.
  }
}

function removePendingOutcome(partition: string, entry: PendingActivityOutcome): void {
  const store = storage();
  if (!store) return;
  try {
    store.removeItem(outboxKey(partition, entry));
  } catch {
    // ignore
  }
}

function readPending(raw: string | null): PendingActivityOutcome | null {
  if (!raw) return null;
  try {
    const entry = JSON.parse(raw) as Partial<PendingActivityOutcome>;
    const outcomes = ['answered', 'timed_out', 'skipped'];
    if (
      typeof entry.submissionKey !== 'string' ||
      typeof entry.stageId !== 'string' ||
      typeof entry.sceneId !== 'string' ||
      typeof entry.activityId !== 'string' ||
      !outcomes.includes(entry.outcome as string) ||
      (entry.sync !== 'pending' && entry.sync !== 'failed')
    ) {
      return null;
    }
    return entry as PendingActivityOutcome;
  } catch {
    return null;
  }
}

/** The partition's unrecorded outcomes, optionally narrowed to a stage, scene or activity. */
export function pendingActivityOutcomes(
  partition: string,
  filter: { stageId: string; sceneId?: string; activityId?: string },
): PendingActivityOutcome[] {
  const store = storage();
  if (!store || activityPartition() !== partition) return [];
  const prefix = outboxPrefix(partition, filter.stageId);
  const entries: PendingActivityOutcome[] = [];
  try {
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index);
      if (!key || !key.startsWith(prefix)) continue;
      const entry = readPending(store.getItem(key));
      if (!entry) continue;
      if (filter.sceneId !== undefined && entry.sceneId !== filter.sceneId) continue;
      if (filter.activityId !== undefined && entry.activityId !== filter.activityId) continue;
      entries.push(entry);
    }
  } catch {
    return [];
  }
  return entries.sort((a, b) => a.submissionKey.localeCompare(b.submissionKey));
}

/** Posts in flight, by submission key: a retry never runs twice at once. */
const inFlight = new Map<string, Promise<unknown>>();

/**
 * Post one submission (first post or retry) and settle its outbox entry from the reply:
 * recorded → removed; no answer, or unrecorded and retryable → kept `pending`; unrecorded and
 * not retryable → `failed`. A post already in flight for the same key is joined, not repeated.
 */
export function sendActivityOutcome<R extends ActivityOutcomeReply>(
  partition: string,
  entry: PendingActivityOutcome,
  send: ActivityOutcomeSend<R>,
): Promise<R | null> {
  const running = inFlight.get(entry.submissionKey);
  if (running) return running as Promise<R | null>;
  const post = send({
    sceneId: entry.sceneId,
    activityId: entry.activityId,
    outcome: entry.outcome,
    ...(entry.response !== undefined ? { response: entry.response } : {}),
    submissionKey: entry.submissionKey,
  })
    .catch(() => null)
    .then((reply) => {
      if (reply?.recorded === true) removePendingOutcome(partition, entry);
      else if (reply && reply.retryable !== true) {
        // Never retried: the learner's response is not needed any more, so it is not kept
        // (GT-04: nothing stored beyond what resume needs).
        const { response: _response, ...withoutResponse } = entry;
        savePendingOutcome(partition, { ...withoutResponse, sync: 'failed' });
      }
      return reply;
    })
    .finally(() => inFlight.delete(entry.submissionKey));
  inFlight.set(entry.submissionKey, post);
  return post;
}

/**
 * Retry every `pending` outcome of `stageId` in the current partition (reload, reconnect):
 * the stage-level flush, for submissions whose panel is not on screen any more.
 */
export async function flushPendingActivityOutcomes(
  stageId: string,
  send: ActivityOutcomeSend,
): Promise<void> {
  const partition = openActivityPartition();
  const pending = pendingActivityOutcomes(partition, { stageId }).filter(
    (entry) => entry.sync === 'pending',
  );
  await Promise.all(pending.map((entry) => sendActivityOutcome(partition, entry, send)));
}

// ── attempt ledger (D1 attempt ordinal; GT-08 replay facts) ──────────────────────────

/**
 * Per activity, in the learner's partition: how many attempts this learner made on this
 * device, the current attempt's submission (key and outcome, `null` before it ends), the
 * last verdict and the verdict before the current attempt (GT-08: an error recovered on a
 * replay is recognized as such, never as a first success). Kept across a recap (which
 * clears only the UI state). Verdict codes only: no response, no text.
 */
export interface ActivityAttemptLedger {
  attempts: number;
  currentKey: string | null;
  currentOutcome: PendingActivityOutcome['outcome'] | null;
  lastStatus: string | null;
  priorStatus: string | null;
}

const EMPTY_LEDGER: ActivityAttemptLedger = {
  attempts: 0,
  currentKey: null,
  currentOutcome: null,
  lastStatus: null,
  priorStatus: null,
};

function ledgerKey(partition: string, stageId: string, sceneId: string, activityId: string) {
  return `${partitionPrefix(partition)}ledger:${[stageId, sceneId, activityId]
    .map(encodeURIComponent)
    .join(':')}`;
}

export function loadAttemptLedger(
  partition: string,
  stageId: string,
  sceneId: string,
  activityId: string,
): ActivityAttemptLedger {
  const store = storage();
  if (!store || activityPartition() !== partition) return EMPTY_LEDGER;
  try {
    const raw = store.getItem(ledgerKey(partition, stageId, sceneId, activityId));
    const parsed = raw ? (JSON.parse(raw) as Partial<ActivityAttemptLedger>) : null;
    if (!parsed) return EMPTY_LEDGER;
    return {
      attempts: typeof parsed.attempts === 'number' && parsed.attempts >= 0 ? parsed.attempts : 0,
      currentKey: typeof parsed.currentKey === 'string' ? parsed.currentKey : null,
      currentOutcome:
        parsed.currentOutcome === 'answered' ||
        parsed.currentOutcome === 'timed_out' ||
        parsed.currentOutcome === 'skipped'
          ? parsed.currentOutcome
          : null,
      lastStatus: typeof parsed.lastStatus === 'string' ? parsed.lastStatus : null,
      priorStatus: typeof parsed.priorStatus === 'string' ? parsed.priorStatus : null,
    };
  } catch {
    return EMPTY_LEDGER;
  }
}

export function saveAttemptLedger(
  partition: string,
  stageId: string,
  sceneId: string,
  activityId: string,
  ledger: ActivityAttemptLedger,
): void {
  const store = writable(partition);
  if (!store) return;
  try {
    store.setItem(ledgerKey(partition, stageId, sceneId, activityId), JSON.stringify(ledger));
  } catch {
    // ignore
  }
}
