/**
 * GTP fix-plan V1.1 B2 (M03): ownership is a binding check, never trust in client identity.
 *
 * The browser can read only ONE learner cookie, which every redeem overwrites, so the
 * stage-meta sidecar returns the Stage learner grant's own `learnerKey`. The activity panel,
 * the quiz view and the quiz draft writer bind it once, at mount; every learner post carries
 * it, and the TE server refuses a post whose key is missing or is not the cookie grant's own
 * key for that Stage (409 `learner_changed`, nothing recorded). The key only ever causes a
 * refusal: the record is always written under the cookie grant's identity.
 *
 * In the browser:
 * - a reply is dropped when its binding is no longer current (the Stage's key or the learner
 *   partition changed while it was in flight): it never writes into another learner's view;
 * - the panels are keyed by the Stage's learner key, so a new key re-mounts them;
 * - a `learner_changed` refusal asks stage-meta again, which re-keys (re-mounts) the panels;
 * - every load purges the learner partitions other than the current one (sign-out included).
 */
import { useSyncExternalStore } from 'react';

import { fetchStageMeta } from '@/lib/classroom/stage-meta-client';
import {
  getStageAccessSignal,
  noteStageOwnership,
  stageLearnerKey,
  subscribeStageOwnership,
} from '@/lib/classroom/stage-ownership-signal';
import {
  activityPartition,
  noteLearnerPartition,
  openActivityPartition,
  partitionBelongsToAnotherLearner,
} from '@/lib/interaction/activity-storage';
import { purgeOtherQuizRecoveryPartitions } from '@/lib/quiz/persistence';

export { stageLearnerKey };

/** The learner a mounted panel belongs to: its Stage key and its storage partition. */
export interface LearnerBinding {
  stageId: string;
  learnerKey: string | null;
  partition: string;
}

/** Bind a panel to the learner it was mounted under. */
export function bindLearner(stageId: string, learnerKey: string | null): LearnerBinding {
  return { stageId, learnerKey, partition: activityPartition() };
}

/**
 * Whether a reply for `binding` may still be SHOWN: the Stage's own key is unchanged.
 * GTP fix-plan V1.1 B-review Major 2 (lead ruling): a partition-only change (the same
 * learner's other lesson redeemed in another tab) keeps the reply; it is only not persisted
 * (every storage write requires the current partition, {@link isLearnerPartitionCurrent}).
 */
export function isLearnerBindingCurrent(binding: LearnerBinding): boolean {
  return stageLearnerKey(binding.stageId) === binding.learnerKey;
}

/** B-review Major 2: whether a reply for `binding` may still be STORED (same partition). */
export function isLearnerPartitionCurrent(binding: LearnerBinding): boolean {
  return activityPartition() === binding.partition;
}

/** The Stage's current learner key, re-rendering on a change (the panels' React `key`). */
export function useStageLearnerKey(stageId: string): string | null {
  return useSyncExternalStore(
    subscribeStageOwnership,
    () => stageLearnerKey(stageId),
    () => null,
  );
}

/**
 * Delete every OTHER LEARNER's partition: activity state, ledgers, both outboxes
 * (`openActivityPartition`) and the quiz draft journals. A sign-out leaves the browser on the
 * `local` partition, so every learner's entries go.
 * GTP fix-plan V1.1 B-review Major 2 (lead ruling): `learner` (stage-meta's answer) records
 * which learner the Stage grant's partition belongs to; the same learner's other lesson is
 * never purged, and nothing is purged while the current learner is unknown.
 */
export function purgeOtherLearnerPartitions(
  learner: { learnerKey: string | null; learnerRef: string | null } | null = null,
): void {
  if (learner?.learnerKey) noteLearnerPartition(learner.learnerKey, learner.learnerRef);
  const partition = openActivityPartition();
  purgeOtherQuizRecoveryPartitions(partition, (other) =>
    partitionBelongsToAnotherLearner(partition, other),
  );
}

/**
 * GTP fix-plan V1.1 B-review minor 7: purge at sign-out where the TE can observe it. The
 * sign-out itself happens outside the TE (it clears the readable learner cookie, e.g. via
 * the grant release route); an open page notices on focus / visibility that the browser
 * left its learner partition for `local` and purges every learner partition then, not only
 * at the next classroom load. Returns the stop function.
 */
export function watchLearnerSignOut(): () => void {
  if (typeof window === 'undefined') return () => {};
  let seen = activityPartition();
  const check = () => {
    const now = activityPartition();
    if (now === seen) return;
    seen = now;
    if (now === 'local') purgeOtherLearnerPartitions(null);
  };
  window.addEventListener('focus', check);
  document.addEventListener('visibilitychange', check);
  return () => {
    window.removeEventListener('focus', check);
    document.removeEventListener('visibilitychange', check);
  };
}

const refreshing = new Map<string, Promise<void>>();

/**
 * A learner post was refused with 409 `learner_changed`: the browser's learner for this Stage
 * changed. Ask stage-meta again (one request at a time per Stage); a new key re-mounts the
 * panels, and the other learners' partitions are purged.
 */
export function noteLearnerChanged(
  stageId: string,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): Promise<void> {
  const running = refreshing.get(stageId);
  if (running) return running;
  const refresh = (async () => {
    const result = await fetchStageMeta(stageId, fetchImpl);
    if (result.outcome === 'found') {
      noteStageOwnership(stageId, true, {
        ...(getStageAccessSignal(stageId) ?? {}),
        isOwner: result.meta.isOwner,
        learnerDelivery: result.meta.learnerDelivery,
        learnerKey: result.meta.learnerKey ?? null,
      });
    } else if (result.outcome === 'absent') {
      noteStageOwnership(stageId, true, null);
    }
    purgeOtherLearnerPartitions(
      result.outcome === 'found'
        ? { learnerKey: result.meta.learnerKey ?? null, learnerRef: result.meta.learnerRef ?? null }
        : null,
    );
  })().finally(() => refreshing.delete(stageId));
  refreshing.set(stageId, refresh);
  return refresh;
}
