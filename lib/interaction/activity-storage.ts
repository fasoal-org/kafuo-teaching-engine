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
