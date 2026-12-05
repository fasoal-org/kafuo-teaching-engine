/**
 * GTP DG5-WP2 T2: persist / restore one activity's runtime state across a reload, in the
 * browser's own storage (per viewer and device). The state carries the learner's draft
 * (their own words, on their own device) and the frozen timer; never a key. The durable,
 * attributable record of an ENDED activity is the backend's formative record (WP4-T4), not
 * this cache.
 *
 * Every access is guarded: no storage (private mode, SSR, blocked) simply means nothing is
 * restored, and the activity starts fresh.
 */
import {
  persistableActivityState,
  restoreActivityState,
  type ActivityRuntimeState,
} from '@/lib/interaction/activity-runtime';

const PREFIX = 'kafuo.activity.v1';

export function activityStorageKey(stageId: string, sceneId: string, activityId: string): string {
  return `${PREFIX}:${stageId}:${sceneId}:${activityId}`;
}

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function loadActivityState(
  stageId: string,
  sceneId: string,
  activityId: string,
): ActivityRuntimeState | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(activityStorageKey(stageId, sceneId, activityId));
    return raw ? restoreActivityState(JSON.parse(raw), activityId) : null;
  } catch {
    return null;
  }
}

export function saveActivityState(
  stageId: string,
  sceneId: string,
  state: ActivityRuntimeState,
  now: number,
): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(
      activityStorageKey(stageId, sceneId, state.activityId),
      JSON.stringify(persistableActivityState(state, now)),
    );
  } catch {
    // Quota or blocked storage: the activity still works, it is just not restorable.
  }
}

export function clearActivityState(stageId: string, sceneId: string, activityId: string): void {
  const store = storage();
  if (!store) return;
  try {
    store.removeItem(activityStorageKey(stageId, sceneId, activityId));
  } catch {
    // ignore
  }
}
