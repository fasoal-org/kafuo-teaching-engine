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
import { feedbackStateOf } from '@/lib/playback/attempt-hold';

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
 * GTP fix-plan V1.1 B-review Major 2 (lead ruling): which learner each partition belongs to,
 * from stage-meta's opaque `learnerRef` (one per student across lessons). Two lessons of the
 * same learner are two partitions of ONE learner: neither purges the other. A hint for the
 * purge only, never an identity sent anywhere. Bounded.
 */
const LEARNER_REGISTRY_KEY = 'kafuo.learners.v1';
const LEARNER_REGISTRY_MAX = 64;

function readLearnerRegistry(store: Storage): Record<string, string> {
  try {
    const raw = JSON.parse(store.getItem(LEARNER_REGISTRY_KEY) ?? '{}') as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return Object.fromEntries(
      Object.entries(raw as Record<string, unknown>).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    );
  } catch {
    return {};
  }
}

/** B-review Major 2: record that `partition` (a Stage grant's learner key) is `learnerRef`'s. */
export function noteLearnerPartition(partition: string, learnerRef: string | null): void {
  const store = storage();
  if (!store || !learnerRef || partition === LOCAL_PARTITION) return;
  try {
    const registry = readLearnerRegistry(store);
    delete registry[partition];
    registry[partition] = learnerRef;
    const entries = Object.entries(registry);
    store.setItem(
      LEARNER_REGISTRY_KEY,
      JSON.stringify(Object.fromEntries(entries.slice(-LEARNER_REGISTRY_MAX))),
    );
  } catch {
    // Blocked storage: nothing recorded (an unknown learner purges nothing).
  }
}

/**
 * B-review Major 2: whether `other`'s entries may be purged while `current` holds the browser.
 * - Signed out (`local`): every learner partition goes (unchanged).
 * - The current learner known: another learner's partition goes (a different, or no,
 *   recorded reference); the same learner's other lesson is kept.
 * - The current learner unknown (its stage-meta has not landed): a partition recorded for a
 *   learner is kept (no purge on a guess); an unrecorded one goes as before (GT-04).
 */
export function partitionBelongsToAnotherLearner(current: string, other: string): boolean {
  if (other === current) return false;
  if (current === LOCAL_PARTITION) return true;
  const store = storage();
  if (!store) return false;
  const registry = readLearnerRegistry(store);
  const mine = registry[current];
  if (!mine) return registry[other] === undefined;
  return registry[other] !== mine;
}

function partitionOfKey(key: string): string | null {
  const rest = key.slice(PREFIX.length);
  const end = rest.indexOf(':');
  if (end < 0) return null;
  try {
    return decodeURIComponent(rest.slice(0, end));
  } catch {
    return null;
  }
}

/**
 * The current partition, after deleting every activity entry of ANOTHER learner (B-review
 * Major 2: never the same learner's other lesson), of a released session (sign-out), and
 * every unscoped legacy entry.
 */
export function openActivityPartition(): string {
  const partition = activityPartition();
  const store = storage();
  if (!store) return partition;
  try {
    const stale: string[] = [];
    const purged = new Set<string>();
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index);
      if (!key) continue;
      if (key.startsWith(LEGACY_PREFIX)) {
        stale.push(key);
        continue;
      }
      if (!key.startsWith(PREFIX)) continue;
      const owner = partitionOfKey(key);
      if (owner === partition) continue;
      if (owner === null || partitionBelongsToAnotherLearner(partition, owner)) {
        stale.push(key);
        if (owner !== null) purged.add(owner);
      }
    }
    for (const key of stale) store.removeItem(key);
    if (purged.size > 0) {
      const registry = readLearnerRegistry(store);
      for (const owner of purged) delete registry[owner];
      store.setItem(LEARNER_REGISTRY_KEY, JSON.stringify(registry));
    }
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
 * GTP remediation challenge fix 2 (the backend's meaning of `uncertain`: a slow worker may
 * still finish): an uncertain outcome is `pending` like any other, with its payload, under
 * the same key, marked `recordState: 'uncertain'`; a new submission of the activity (a new
 * key) replaces it.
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
  /** Challenge fix 2: the backend could not confirm the outcome yet (still retried). */
  recordState?: 'uncertain';
  /**
   * GTP fix-plan V1.1 B2: the per-Stage learner key the panel was mounted with; every post
   * of this entry (first and retries) carries it, so the server refuses it under another
   * learner (409 `learner_changed`).
   */
  learnerKey?: string;
  /**
   * GTP fix-plan V1.1 B4 (K2): a retake's superseded key ("answer again"). Part of the posted
   * body, so every retry carries it (the backend's envelope includes it).
   */
  supersedesSubmissionKey?: string;
}

/** What a send returns: the backend's grade, or `null` when the post got no answer. */
export interface ActivityOutcomeReply {
  recorded: boolean;
  retryable: boolean;
  /** I-1: `uncertain`: the backend could not confirm the outcome yet (retried, same key). */
  recordState?: string | null;
  /** B3: the verdict code, the refusal code and the facts the terminal record keeps. */
  status?: string | null;
  code?: string | null;
  currentSubmissionKey?: string;
  feedbackAvailable?: boolean;
  feedbackState?: string;
}

// ── GTP fix-plan V1.1 B3 (M05): the sanitized terminal record ───────────────────────────

const LINEAGE_STATES: Readonly<Record<string, ActivityLineageConflict['state']>> = {
  teaching_stage_answered_elsewhere: 'answered_elsewhere',
  teaching_stage_attempt_superseded: 'superseded',
  teaching_stage_attempt_already_superseded: 'already_superseded',
};

/**
 * B3: what the learner's partition keeps of a submission the backend settled (recorded, or
 * refused for good), whoever posted it (the panel or the stage-level flush): codes, counts
 * and keys only. Never the response text, an explanation, feedback or a correct answer; the
 * explanation is read back by key (`learner-submission-reads`) only when the learner opens
 * it. One per activity (its latest settled submission); the panel restores from it.
 */
export interface ActivityTerminalRecord {
  submissionKey: string;
  outcome: PendingActivityOutcome['outcome'];
  /** The attempt ordinal of the key (`act:<id>:<ordinal>:<random>`), when readable. */
  ordinal: number | null;
  /** `recorded`, `failed`, or the backend's record state. */
  recordState: string | null;
  /** The verdict code (`correct`, `incorrect`, …), when the backend gave one. */
  status: string | null;
  /**
   * K4 `feedback_state` (B5), by the one parser (B-review minor 4: no derived `replay`; the
   * restore reads `given_not_stored` as "shown at submission").
   */
  feedbackState?: string;
  /** B4: a lineage refusal (answered elsewhere / superseded / already superseded). */
  lineage?: { state: ActivityLineageConflict['state']; currentSubmissionKey: string | null };
}

function terminalKey(partition: string, stageId: string, sceneId: string, activityId: string) {
  return `${partitionPrefix(partition)}terminal:${[stageId, sceneId, activityId]
    .map(encodeURIComponent)
    .join(':')}`;
}

function ordinalOf(submissionKey: string): number | null {
  const parts = submissionKey.split(':');
  const ordinal = parts.length >= 4 ? Number(parts[parts.length - 2]) : NaN;
  return Number.isInteger(ordinal) && ordinal > 0 ? ordinal : null;
}

function saveActivityTerminal(
  partition: string,
  entry: PendingActivityOutcome,
  reply: ActivityOutcomeReply,
): void {
  const store = writable(partition);
  if (!store) return;
  const lineageState = typeof reply.code === 'string' ? LINEAGE_STATES[reply.code] : undefined;
  const record: ActivityTerminalRecord = {
    submissionKey: entry.submissionKey,
    outcome: entry.outcome,
    ordinal: ordinalOf(entry.submissionKey),
    recordState: reply.recorded ? 'recorded' : (reply.recordState ?? 'failed'),
    status: typeof reply.status === 'string' ? reply.status : null,
    // B-review minor 4: the K4 feedback state by the one parser (a sent state wins; an old
    // backend's `feedbackAvailable: false` is `given_not_stored`); no derived `replay`. The
    // feedback text itself is never kept (the reply here carries none).
    ...(typeof reply.feedbackState === 'string' || reply.feedbackAvailable === false
      ? {
          feedbackState: feedbackStateOf(
            { feedbackState: reply.feedbackState, feedbackAvailable: reply.feedbackAvailable },
            null,
          ),
        }
      : {}),
    ...(lineageState
      ? {
          lineage: {
            state: lineageState,
            currentSubmissionKey:
              typeof reply.currentSubmissionKey === 'string' ? reply.currentSubmissionKey : null,
          },
        }
      : {}),
  };
  try {
    store.setItem(
      terminalKey(partition, entry.stageId, entry.sceneId, entry.activityId),
      JSON.stringify(record),
    );
  } catch {
    // Quota or blocked storage: the panel restores from the read instead.
  }
}

/** B3: the activity's latest settled submission, when this partition keeps one. */
export function loadActivityTerminal(
  partition: string,
  stageId: string,
  sceneId: string,
  activityId: string,
): ActivityTerminalRecord | null {
  const store = storage();
  if (!store || activityPartition() !== partition) return null;
  try {
    const raw = store.getItem(terminalKey(partition, stageId, sceneId, activityId));
    // `replay`: written by records before B-review minor 4 (read once as its K4 state).
    const parsed = raw
      ? (JSON.parse(raw) as Partial<ActivityTerminalRecord> & { replay?: unknown })
      : null;
    if (
      !parsed ||
      typeof parsed.submissionKey !== 'string' ||
      !['answered', 'timed_out', 'skipped'].includes(parsed.outcome as string)
    ) {
      return null;
    }
    const lineage = readConflict(
      parsed.lineage ? { ...parsed.lineage, submissionKey: parsed.submissionKey } : null,
    );
    return {
      submissionKey: parsed.submissionKey,
      outcome: parsed.outcome as ActivityTerminalRecord['outcome'],
      ordinal: typeof parsed.ordinal === 'number' ? parsed.ordinal : null,
      recordState: typeof parsed.recordState === 'string' ? parsed.recordState : null,
      status: typeof parsed.status === 'string' ? parsed.status : null,
      // B-review minor 4: the K4 state only; a record written before it (a derived `replay`)
      // reads as the state it stood for, never as a separate fact.
      ...(typeof parsed.feedbackState === 'string'
        ? { feedbackState: parsed.feedbackState }
        : parsed.replay === true
          ? { feedbackState: 'given_not_stored' }
          : {}),
      ...(lineage
        ? {
            lineage: { state: lineage.state, currentSubmissionKey: lineage.currentSubmissionKey },
          }
        : {}),
    };
  } catch {
    return null;
  }
}

export type ActivityOutcomeSend<R extends ActivityOutcomeReply = ActivityOutcomeReply> = (input: {
  sceneId: string;
  activityId: string;
  outcome: PendingActivityOutcome['outcome'];
  response?: string;
  submissionKey: string;
  /** B2: the entry's bound learner key, when it has one. */
  learnerKey?: string;
  /** B4: the retake's superseded key, when it is one. */
  supersedesSubmissionKey?: string;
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

// ── GTP remediation round-3 fix 6: when a pending entry asks the learner to answer again ──

/** After this many consecutive uncertain replies for one key, the answer-again note shows. */
export const ANSWER_AGAIN_AFTER_UNCERTAIN_REPLIES = 3;
/** Or once the entry is this old (a worker that died before the stash is never taken over). */
export const ANSWER_AGAIN_AFTER_MS = 24 * 60 * 60 * 1000;

/**
 * Round-3 fix 6: per outbox entry, when it was first written and how many consecutive
 * uncertain replies its key got. A sidecar beside the entry (same learner partition, removed
 * with it), so the entry itself stays exactly the payload that was posted.
 */
interface OutboxSyncMeta {
  firstAt: number;
  uncertain: number;
}

function syncMetaKey(partition: string, entryKey: string): string {
  const prefix = partitionPrefix(partition);
  return `${prefix}syncmeta:${entryKey.startsWith(prefix) ? entryKey.slice(prefix.length) : entryKey}`;
}

function readSyncMeta(partition: string, entryKey: string): OutboxSyncMeta | null {
  const store = storage();
  if (!store || activityPartition() !== partition) return null;
  try {
    const raw = store.getItem(syncMetaKey(partition, entryKey));
    const parsed = raw ? (JSON.parse(raw) as Partial<OutboxSyncMeta>) : null;
    if (!parsed || typeof parsed.firstAt !== 'number') return null;
    return {
      firstAt: parsed.firstAt,
      uncertain:
        typeof parsed.uncertain === 'number' && parsed.uncertain >= 0 ? parsed.uncertain : 0,
    };
  } catch {
    return null;
  }
}

function writeSyncMeta(partition: string, entryKey: string, meta: OutboxSyncMeta): void {
  const store = writable(partition);
  if (!store) return;
  try {
    store.setItem(syncMetaKey(partition, entryKey), JSON.stringify(meta));
  } catch {
    // Quota or blocked storage: the note just stays the pending one.
  }
}

/** The entry's first write: its age starts here (kept on every later rewrite). */
function ensureSyncMeta(partition: string, entryKey: string): void {
  if (!readSyncMeta(partition, entryKey)) {
    writeSyncMeta(partition, entryKey, { firstAt: Date.now(), uncertain: 0 });
  }
}

/** A reply the backend gave for the key: an uncertain one counts, any other resets the run. */
function noteSyncReply(partition: string, entryKey: string, uncertain: boolean): void {
  // Only for an entry still in the outbox (a new answer may have replaced it meanwhile).
  try {
    if (storage()?.getItem(entryKey) == null) return;
  } catch {
    return;
  }
  const meta = readSyncMeta(partition, entryKey) ?? { firstAt: Date.now(), uncertain: 0 };
  writeSyncMeta(partition, entryKey, {
    firstAt: meta.firstAt,
    uncertain: uncertain ? meta.uncertain + 1 : 0,
  });
}

function removeSyncMeta(partition: string, entryKey: string): void {
  const store = storage();
  if (!store) return;
  try {
    store.removeItem(syncMetaKey(partition, entryKey));
  } catch {
    // ignore
  }
}

function answerAgainDue(partition: string, entryKey: string, now: number): boolean {
  const meta = readSyncMeta(partition, entryKey);
  if (!meta) return false;
  return (
    meta.uncertain >= ANSWER_AGAIN_AFTER_UNCERTAIN_REPLIES ||
    now - meta.firstAt >= ANSWER_AGAIN_AFTER_MS
  );
}

/**
 * Round-3 fix 6: a pending activity outcome that got 3 consecutive uncertain replies, or is
 * older than 24 h. It is KEPT (and still retried under its key); the panel shows the calm
 * answer-again note instead of "not saved yet". A new key is never taken automatically: the
 * learner's new answer takes one.
 */
export function activityOutcomeNeedsAnswerAgain(
  partition: string,
  entry: PendingActivityOutcome,
  now: number = Date.now(),
): boolean {
  // GTP fix-plan V1.1 B-review minor 2: only an ANSWERED outcome has an answer to retake; a
  // skipped or timed-out one stays "not saved yet" (still retried under its key).
  return (
    entry.sync === 'pending' &&
    entry.outcome === 'answered' &&
    answerAgainDue(partition, outboxKey(partition, entry), now)
  );
}

export function savePendingOutcome(partition: string, entry: PendingActivityOutcome): void {
  // B4: an entry written explicitly is live again (late replies check before any write).
  retiredOutboxKeys.delete(outboxKey(partition, entry));
  const store = writable(partition);
  if (!store) return;
  try {
    store.setItem(outboxKey(partition, entry), JSON.stringify(entry));
  } catch {
    // Quota or blocked storage: the post still happens, it just cannot be retried later.
    return;
  }
  ensureSyncMeta(partition, outboxKey(partition, entry));
}

function removePendingOutcome(partition: string, entry: PendingActivityOutcome): void {
  const store = storage();
  if (!store) return;
  try {
    store.removeItem(outboxKey(partition, entry));
  } catch {
    // ignore
  }
  removeSyncMeta(partition, outboxKey(partition, entry));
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
      (entry.sync !== 'pending' && entry.sync !== 'failed') ||
      (entry.recordState !== undefined && entry.recordState !== 'uncertain') ||
      (entry.supersedesSubmissionKey !== undefined &&
        typeof entry.supersedesSubmissionKey !== 'string') ||
      // GTP fix-plan V1.1 B-review minor 10: the bound learner key, when present, is a string.
      (entry.learnerKey !== undefined && typeof entry.learnerKey !== 'string')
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

/**
 * I-1: a new submission of an activity (a new key) replaces that activity's `uncertain`
 * entries: the learner answered again, so the unconfirmed one is no longer retried or shown.
 */
export function removeUncertainActivityOutcomes(
  partition: string,
  filter: { stageId: string; sceneId: string; activityId: string },
): void {
  for (const entry of pendingActivityOutcomes(partition, filter)) {
    if (entry.recordState === 'uncertain') retirePendingOutcome(partition, entry);
  }
}

/**
 * GTP fix-plan V1.1 B4 (I-1, R3-06): outbox keys a newer answer replaced (retired), in this
 * page. A reply that arrives later for one of them settles nothing: it neither revives nor
 * rewrites the retired entry (its fact is on the backend row). Kept in memory, so blocked
 * storage cannot hide a live entry; a reload has no post in flight for a retired key.
 */
const retiredOutboxKeys = new Set<string>();

/** B4: an activity entry replaced by a newer answer ("answer again", a new key). */
export function retirePendingOutcome(partition: string, entry: PendingActivityOutcome): void {
  retiredOutboxKeys.add(outboxKey(partition, entry));
  removePendingOutcome(partition, entry);
}

/** Posts in flight, by submission key: a retry never runs twice at once. */
const inFlight = new Map<string, Promise<unknown>>();

/**
 * Post one submission (first post or retry) and settle its outbox entry from the reply:
 * recorded → removed; no answer, or unrecorded and retryable → kept `pending` (an `uncertain`
 * reply marks it so: challenge fix 2); unrecorded and not retryable → `failed`.
 * A post already in flight for the same key is joined, not repeated. B4: a reply for an entry
 * retired meanwhile settles nothing.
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
    ...(entry.learnerKey !== undefined ? { learnerKey: entry.learnerKey } : {}),
    ...(entry.supersedesSubmissionKey !== undefined
      ? { supersedesSubmissionKey: entry.supersedesSubmissionKey }
      : {}),
  })
    .catch(() => null)
    .then((reply) => {
      if (retiredOutboxKeys.has(outboxKey(partition, entry))) return reply;
      // B3: a settled submission (recorded, or refused for good) leaves its sanitized record.
      if (reply && (reply.recorded === true || reply.retryable !== true)) {
        saveActivityTerminal(partition, entry, reply);
      }
      if (reply?.recorded === true) removePendingOutcome(partition, entry);
      else if (reply && reply.retryable !== true) {
        // Never retried: the learner's response is not needed any more, so it is not kept
        // (GT-04: nothing stored beyond what resume needs).
        const { response: _response, recordState: _state, ...withoutResponse } = entry;
        savePendingOutcome(partition, { ...withoutResponse, sync: 'failed' });
      } else if (reply) {
        // Round-3 fix 6: every consecutive uncertain reply counts; any other resets the run.
        const uncertain = reply.recordState === 'uncertain';
        if (uncertain && entry.recordState !== 'uncertain') {
          // Challenge fix 2: still pending (same key, same payload), marked unconfirmed.
          savePendingOutcome(partition, { ...entry, recordState: 'uncertain' });
        }
        noteSyncReply(partition, outboxKey(partition, entry), uncertain);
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

// ── GTP remediation I-1 (contract delta D1/D2): the stage-quiz grade outbox ──────────────

/**
 * One learner stage-quiz submission whose grade the backend has not durably recorded but may
 * still record (`recorded: false` with `retryable: true`, a D2 pending grade, a 409 in
 * progress, the 409 uncertain refusal, a 503 or no answer: challenge fix 2), retried under
 * its key; written BEFORE the first post (challenge fix 2 a). It
 * holds exactly what was posted: the key (the quiz attempt id) and the learner's own answers,
 * so a retry posts the same envelope; never a revealed answer, explanation or feedback.
 * Same partition as the activity outbox (GT-04): another learner's entries are deleted when
 * the partition is opened. Removed once the backend records it or refuses it definitively.
 */
export interface PendingQuizGrade {
  submissionKey: string;
  stageId: string;
  sceneId: string;
  answers: Record<string, string | string[]>;
  /** The last record state the backend gave (`uncertain`, `pending`), for the note. */
  recordState?: string;
  /** GTP fix-plan V1.1 B2: the per-Stage learner key the quiz view was mounted with. */
  learnerKey?: string;
  /** GTP fix-plan V1.1 B4 (K2): a retake's superseded key; posted on every retry. */
  supersedesSubmissionKey?: string;
}

function quizOutboxPrefix(partition: string, stageId: string, sceneId: string): string {
  return `${partitionPrefix(partition)}quizgrade:${[stageId, sceneId].map(encodeURIComponent).join(':')}:`;
}

function quizOutboxKey(partition: string, entry: PendingQuizGrade): string {
  return `${quizOutboxPrefix(partition, entry.stageId, entry.sceneId)}${encodeURIComponent(entry.submissionKey)}`;
}

function readPendingQuizGrade(raw: string | null): PendingQuizGrade | null {
  if (!raw) return null;
  try {
    const entry = JSON.parse(raw) as Partial<PendingQuizGrade>;
    if (
      typeof entry.submissionKey !== 'string' ||
      typeof entry.stageId !== 'string' ||
      typeof entry.sceneId !== 'string' ||
      !entry.answers ||
      typeof entry.answers !== 'object' ||
      Array.isArray(entry.answers) ||
      (entry.recordState !== undefined && typeof entry.recordState !== 'string') ||
      (entry.learnerKey !== undefined && typeof entry.learnerKey !== 'string') ||
      (entry.supersedesSubmissionKey !== undefined &&
        typeof entry.supersedesSubmissionKey !== 'string')
    ) {
      return null;
    }
    return {
      submissionKey: entry.submissionKey,
      stageId: entry.stageId,
      sceneId: entry.sceneId,
      answers: entry.answers,
      ...(entry.recordState !== undefined ? { recordState: entry.recordState } : {}),
      ...(entry.learnerKey !== undefined ? { learnerKey: entry.learnerKey } : {}),
      ...(entry.supersedesSubmissionKey !== undefined
        ? { supersedesSubmissionKey: entry.supersedesSubmissionKey }
        : {}),
    };
  } catch {
    return null;
  }
}

export function savePendingQuizGrade(partition: string, entry: PendingQuizGrade): void {
  // B4: an entry written explicitly is live again (late replies check before any write).
  retiredOutboxKeys.delete(quizOutboxKey(partition, entry));
  const store = writable(partition);
  if (!store) return;
  try {
    store.setItem(quizOutboxKey(partition, entry), JSON.stringify(entry));
  } catch {
    // Quota or blocked storage: the grade is still shown as not saved, just not retried later.
    return;
  }
  ensureSyncMeta(partition, quizOutboxKey(partition, entry));
}

export function removePendingQuizGrade(partition: string, entry: PendingQuizGrade): void {
  const store = storage();
  if (!store) return;
  try {
    store.removeItem(quizOutboxKey(partition, entry));
  } catch {
    // ignore
  }
  removeSyncMeta(partition, quizOutboxKey(partition, entry));
}

/** B4: a quiz grade replaced by a newer answer (a retake under a new key). */
export function retirePendingQuizGrade(partition: string, entry: PendingQuizGrade): void {
  retiredOutboxKeys.add(quizOutboxKey(partition, entry));
  removePendingQuizGrade(partition, entry);
}

/**
 * GTP fix-plan V1.1 B3 (M05): what the learner's partition keeps of a quiz grade the backend
 * settled (recorded, or refused for good with a lineage code): the key and record state, and a
 * lineage refusal's state and newest key. Never a result, an answer, an explanation or
 * feedback (F08: a client-stored result is never shown as a score): a reload restores the
 * review from the read by this key. One per quiz scene (the latest settled grade).
 */
export interface QuizTerminalRecord {
  submissionKey: string;
  recordState: string | null;
  lineage?: { state: ActivityLineageConflict['state']; currentSubmissionKey: string | null };
}

function quizTerminalKey(partition: string, filter: { stageId: string; sceneId: string }) {
  return `${partitionPrefix(partition)}quizterminal:${[filter.stageId, filter.sceneId]
    .map(encodeURIComponent)
    .join(':')}`;
}

export function saveQuizTerminal(
  partition: string,
  filter: { stageId: string; sceneId: string },
  record: QuizTerminalRecord,
): void {
  const store = writable(partition);
  if (!store) return;
  try {
    store.setItem(
      quizTerminalKey(partition, filter),
      JSON.stringify({
        submissionKey: record.submissionKey,
        recordState: record.recordState,
        ...(record.lineage ? { lineage: record.lineage } : {}),
      }),
    );
  } catch {
    // Quota or blocked storage: the review keeps today's "grading unavailable".
  }
}

export function loadQuizTerminal(
  partition: string,
  filter: { stageId: string; sceneId: string },
): QuizTerminalRecord | null {
  const store = storage();
  if (!store || activityPartition() !== partition) return null;
  try {
    const raw = store.getItem(quizTerminalKey(partition, filter));
    const parsed = raw ? (JSON.parse(raw) as Partial<QuizTerminalRecord>) : null;
    if (!parsed || typeof parsed.submissionKey !== 'string') return null;
    const lineage = readConflict(
      parsed.lineage ? { ...parsed.lineage, submissionKey: parsed.submissionKey } : null,
    );
    return {
      submissionKey: parsed.submissionKey,
      recordState: typeof parsed.recordState === 'string' ? parsed.recordState : null,
      ...(lineage
        ? { lineage: { state: lineage.state, currentSubmissionKey: lineage.currentSubmissionKey } }
        : {}),
    };
  } catch {
    return null;
  }
}

/** B4: whether a late reply for this quiz grade must settle nothing (its entry was retired). */
export function isPendingQuizGradeRetired(partition: string, entry: PendingQuizGrade): boolean {
  return retiredOutboxKeys.has(quizOutboxKey(partition, entry));
}

/**
 * B4 (K2): "answer again" on a quiz whose grade is unresolved stores the key the next attempt's
 * grade supersedes, per quiz scene in the learner's partition, so a reload before that answer
 * keeps it. The first grade post of the next attempt takes it onto its entry
 * ({@link takeQuizRetakeLineage}); it is never sent twice from here.
 */
function quizLineageKey(partition: string, filter: { stageId: string; sceneId: string }) {
  return `${partitionPrefix(partition)}quizlineage:${[filter.stageId, filter.sceneId]
    .map(encodeURIComponent)
    .join(':')}`;
}

export function saveQuizRetakeLineage(
  partition: string,
  filter: { stageId: string; sceneId: string },
  supersedesSubmissionKey: string,
): void {
  const store = writable(partition);
  if (!store) return;
  try {
    store.setItem(quizLineageKey(partition, filter), JSON.stringify({ supersedesSubmissionKey }));
  } catch {
    // Quota or blocked storage: the retake is posted without its lineage (today's behaviour).
  }
}

export function loadQuizRetakeLineage(
  partition: string,
  filter: { stageId: string; sceneId: string },
): string | null {
  const store = storage();
  if (!store || activityPartition() !== partition) return null;
  try {
    const raw = store.getItem(quizLineageKey(partition, filter));
    const parsed = raw ? (JSON.parse(raw) as { supersedesSubmissionKey?: unknown }) : null;
    return typeof parsed?.supersedesSubmissionKey === 'string'
      ? parsed.supersedesSubmissionKey
      : null;
  } catch {
    return null;
  }
}

/** B4: the stored retake lineage of a quiz scene, removed as it is taken. */
export function takeQuizRetakeLineage(
  partition: string,
  filter: { stageId: string; sceneId: string },
): string | null {
  const lineage = loadQuizRetakeLineage(partition, filter);
  if (lineage !== null) {
    try {
      storage()?.removeItem(quizLineageKey(partition, filter));
    } catch {
      // ignore
    }
  }
  return lineage;
}

/**
 * Round-3 fix 6: a reply the backend gave for a pending quiz grade's key (an uncertain one
 * counts; any other the entry is kept for resets the run). No reply: call nothing.
 */
export function notePendingQuizGradeReply(
  partition: string,
  entry: PendingQuizGrade,
  uncertain: boolean,
): void {
  noteSyncReply(partition, quizOutboxKey(partition, entry), uncertain);
}

/**
 * Round-3 fix 6: a pending quiz grade that got 3 consecutive uncertain replies, or is older
 * than 24 h: kept and still retried under its key, shown with the calm answer-again note.
 */
export function quizGradeNeedsAnswerAgain(
  partition: string,
  entry: PendingQuizGrade,
  now: number = Date.now(),
): boolean {
  return answerAgainDue(partition, quizOutboxKey(partition, entry), now);
}

/** The partition's pending quiz grades of one quiz scene. */
export function pendingQuizGrades(
  partition: string,
  filter: { stageId: string; sceneId: string },
): PendingQuizGrade[] {
  const store = storage();
  if (!store || activityPartition() !== partition) return [];
  const prefix = quizOutboxPrefix(partition, filter.stageId, filter.sceneId);
  const entries: PendingQuizGrade[] = [];
  try {
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index);
      if (!key || !key.startsWith(prefix)) continue;
      const entry = readPendingQuizGrade(store.getItem(key));
      if (entry && entry.stageId === filter.stageId && entry.sceneId === filter.sceneId) {
        entries.push(entry);
      }
    }
  } catch {
    return [];
  }
  return entries.sort((a, b) => a.submissionKey.localeCompare(b.submissionKey));
}

/**
 * I-1: a new answer to this quiz scene under `submissionKey` replaces the scene's uncertain
 * entries of other keys (`recordState: 'uncertain'`). GTP remediation round-3 fix 6: a retake
 * takes a new attempt, so the earlier attempts' entries the backend never answered for (a
 * 503, 429, no answer or a 409 in progress: no record state) are superseded too. A pending
 * grade the backend produced (`recordState: 'pending'`) stays and keeps being retried under
 * its own key.
 */
export function removeUncertainQuizGrades(
  partition: string,
  filter: { stageId: string; sceneId: string },
  submissionKey: string,
): void {
  for (const entry of pendingQuizGrades(partition, filter)) {
    if (
      (entry.recordState === 'uncertain' || entry.recordState === undefined) &&
      entry.submissionKey !== submissionKey
    ) {
      // B4: retired, so a late reply for it never writes it back.
      retirePendingQuizGrade(partition, entry);
    }
  }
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
  /**
   * GTP fix-plan V1.1 B4 (K2): the key the NEXT submission supersedes, set by "answer again"
   * and moved onto that submission's outbox entry (kept here across a reload meanwhile).
   */
  supersedesKey?: string | null;
  /**
   * B4: the current submission's lineage refusal (codes and keys only), so the note and its
   * "answer again" survive a reload. `currentSubmissionKey`: the lineage's newest key.
   */
  conflict?: ActivityLineageConflict | null;
  /**
   * GTP fix-plan V1.1 D1-review Minor 4: the learner re-entered this activity once after a
   * recorded incorrect (the hint it was re-entered with), kept across a reload so a reload
   * never grants a second re-entry.
   */
  reentered?: ActivityReentryHint | null;
}

/** D1-review Minor 4: the hint an activity was re-entered with (`decideAfterActivity`). */
export type ActivityReentryHint = 'unit' | 'precision' | 'form';

function readReentered(value: unknown): ActivityReentryHint | null {
  return value === 'unit' || value === 'precision' || value === 'form' ? value : null;
}

export interface ActivityLineageConflict {
  state: 'answered_elsewhere' | 'superseded' | 'already_superseded';
  submissionKey: string;
  currentSubmissionKey: string | null;
}

function readConflict(value: unknown): ActivityLineageConflict | null {
  const conflict = value as Partial<ActivityLineageConflict> | null | undefined;
  if (
    !conflict ||
    (conflict.state !== 'answered_elsewhere' &&
      conflict.state !== 'superseded' &&
      conflict.state !== 'already_superseded') ||
    typeof conflict.submissionKey !== 'string'
  ) {
    return null;
  }
  return {
    state: conflict.state,
    submissionKey: conflict.submissionKey,
    currentSubmissionKey:
      typeof conflict.currentSubmissionKey === 'string' ? conflict.currentSubmissionKey : null,
  };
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
      ...(typeof parsed.supersedesKey === 'string' ? { supersedesKey: parsed.supersedesKey } : {}),
      ...(readConflict(parsed.conflict) ? { conflict: readConflict(parsed.conflict) } : {}),
      ...(readReentered(parsed.reentered) ? { reentered: readReentered(parsed.reentered) } : {}),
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
