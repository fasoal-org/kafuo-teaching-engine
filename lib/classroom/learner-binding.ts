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
  clearDocumentRuntimeRead,
  getStageAccessSignal,
  learnerDeliveryStages,
  noteStageOwnership,
  restateStageMetaRuntime,
  stageMetaRuntimeStages,
  stageLearnerKey,
  subscribeStageOwnership,
} from '@/lib/classroom/stage-ownership-signal';
import {
  activityPartition,
  LOCAL_PARTITION,
  noteLearnerPartition,
  openActivityPartition,
  partitionBelongsToAnotherLearner,
  sameRecordedLearner,
} from '@/lib/interaction/activity-storage';
import { purgeOtherQuizRecoveryPartitions } from '@/lib/quiz/persistence';

export { stageLearnerKey };

/** The learner a mounted panel belongs to: its Stage key and its storage partition. */
export interface LearnerBinding {
  stageId: string;
  learnerKey: string | null;
  partition: string;
  /** GTP V1.1 P3 (GT-04): the identity epoch of the mount. */
  epoch: number;
}

let learnerEpoch = 0;

/** P3 (GT-04): the identity epoch now; a mount under an earlier one has been retired. */
export function learnerIdentityEpoch(): number {
  return learnerEpoch;
}

/** Bind a panel to the learner it was mounted under. */
export function bindLearner(stageId: string, learnerKey: string | null): LearnerBinding {
  return { stageId, learnerKey, partition: activityPartition(), epoch: learnerEpoch };
}

/**
 * Whether a reply for `binding` may still be SHOWN: the identity it was mounted under is
 * still the page's, and the Stage's own key is unchanged.
 * GTP fix-plan V1.1 B-review Major 2 (lead ruling): a partition-only change (the same
 * learner's other lesson redeemed in another tab) keeps the reply; it is only not persisted
 * (every storage write requires the current partition, {@link isLearnerPartitionCurrent}).
 * GTP V1.1 P3 (GT-04): the epoch is retired by a sign-out or another learner's sign-in
 * ({@link retireLearnerIdentity}), so a reply that lands AFTER it is dropped at once, before
 * anything has re-keyed the panels.
 * GTP V1.1 P3 follow-up (GT-04): the epoch is advanced by the WATCHER, on focus, visibility,
 * another tab's notice or a 4 s poll — and the cookie changes before any of them. So the
 * cookie is read here as well ({@link browserLeftLearner}): a reply landing in that window is
 * dropped without waiting for the watcher.
 */
export function isLearnerBindingCurrent(binding: LearnerBinding): boolean {
  return (
    binding.epoch === learnerEpoch &&
    stageLearnerKey(binding.stageId) === binding.learnerKey &&
    !browserLeftLearner(binding.partition)
  );
}

/**
 * GTP V1.1 P3 follow-up (GT-04): whether the browser's learner cookie has provably left the
 * learner a view was mounted under `partition`, read now.
 * - the same partition, or a view mounted outside a grant → no;
 * - signed out → yes;
 * - the same learner's other lesson (B-review Major 2) → no;
 * - another recorded learner → yes;
 * - a partition this browser has not recorded yet → no. Nothing is decided on a guess: the
 *   ruling is that a reply is dropped only when the Stage's OWN key changes, which stage-meta
 *   says (the watcher asks). Nothing is persisted into that partition either way, as ever.
 */
function browserLeftLearner(partition: string): boolean {
  const now = activityPartition();
  if (now === partition) return false;
  if (partition === LOCAL_PARTITION) return false;
  if (now === LOCAL_PARTITION) return true;
  return sameRecordedLearner(now, partition) === false;
}

/**
 * B-review Major 2: whether a reply for `binding` may still be STORED (same partition).
 * P3: nor under a retired identity.
 */
export function isLearnerPartitionCurrent(binding: LearnerBinding): boolean {
  return binding.epoch === learnerEpoch && activityPartition() === binding.partition;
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
 * GTP V1.1 P3 (GT-04): retire the learner this page was mounted under.
 *
 * The audit's residual was that a sign-out purged storage but did not retire the MOUNTED
 * view: a reply that landed afterwards still passed `isLearnerBindingCurrent`, which compared
 * only the key stage-meta had reported at load. Now:
 * - the identity epoch advances, so every mounted binding stops being current AT ONCE: a
 *   late reply of the earlier learner is dropped before anything re-keys the panels;
 * - every Stage this page holds as a learner delivery lets go of its learner key, so the
 *   panels re-mount (their in-memory state goes with them);
 * - every learner partition is purged (as the B-review minor 7 watcher already did);
 * - the other tabs of this browser are told ({@link IDENTITY_SIGNAL_KEY}).
 * What stage-meta now says for this browser is asked separately by the watcher.
 */
export function retireLearnerIdentity(): void {
  learnerEpoch += 1;
  for (const stageId of learnerDeliveryStages()) {
    const access = getStageAccessSignal(stageId);
    if (access) {
      // Expandable whiteboard (plan §4.14): a record rewritten here is not a new stage-meta
      // answer, so it carries no player runtime selection.
      const { lectureBoardRuntime: _earlier, ...kept } = access;
      noteStageOwnership(stageId, true, { ...kept, learnerKey: null });
    }
  }
  // Expandable whiteboard (plan §4.10, §4.14): the retired learner's Staff Preview selection
  // goes with them, for EVERY Stage. A gated deployment gives a learner session no stage-meta
  // answer, so such a Stage is not among the learner deliveries above. A document read still
  // in flight for the earlier learner no longer counts when it ends.
  clearDocumentRuntimeRead();
  purgeOtherLearnerPartitions(null);
  signalIdentityChange();
}

/**
 * The storage key a tab writes when it notices its learner changed. A `storage` event reaches
 * every OTHER tab of the origin, so each re-checks its own (shared) cookie at once instead of
 * waiting to be focused.
 */
export const IDENTITY_SIGNAL_KEY = 'kafuo.learner.identity.v1';

function signalIdentityChange(): void {
  try {
    window.localStorage.setItem(IDENTITY_SIGNAL_KEY, JSON.stringify(Date.now()));
  } catch {
    // Blocked storage: the other tabs still notice on focus / visibility / the slow check.
  }
}

/** A slow check, for a cookie that changes while this tab stays visible and unfocused. */
const IDENTITY_CHECK_MS = 4_000;

/**
 * GTP fix-plan V1.1 B-review minor 7, widened by GTP V1.1 P3 (GT-04): notice that the
 * browser's learner changed while the page is open, and retire what was mounted under the
 * earlier one. The change itself happens outside the TE (the readable learner cookie: a
 * release, another handoff redeemed here or in another tab). Noticed on focus, on
 * visibility, when another tab signals, and by a slow periodic check.
 *
 * - a sign-out (the cookie is gone) is certain: retired at once, then stage-meta is asked
 *   what this browser now holds for each learner Stage;
 * - another partition holds the browser: the learner registry decides at once when it knows
 *   both learners (B-review Major 2), otherwise stage-meta's answer re-keys the panels to the
 *   new learner or retires them. Nothing is retired on a guess, so the SAME learner's other
 *   lesson (opened in another tab) still retires nothing (B-review Major 2, kept).
 * Returns the stop function.
 */
export function watchLearnerIdentity(): () => void {
  if (typeof window === 'undefined') return () => {};
  let seen = activityPartition();
  const check = () => {
    const now = activityPartition();
    if (now === seen) return;
    const before = seen;
    seen = now;
    // A sign-in on a signed-out page: nothing of a learner was mounted under `local`.
    if (before === 'local') return;
    if (now === 'local') {
      retireLearnerIdentity();
    } else if (partitionBelongsToAnotherLearner(now, before)) {
      retireLearnerIdentity();
    }
    // What this browser holds for each learner Stage now is the server's answer (it also
    // records which learner the new partition belongs to).
    for (const stageId of learnerDeliveryStages()) void noteLearnerChanged(stageId);
    // Expandable whiteboard (plan §4.14): another handoff was redeemed in this browser, so a
    // Stage this page holds as an AUTHORING session may be held differently now, and its next
    // document read is no longer of the session its runtime selection was answered in. The
    // selection is asked again: once per such Stage and per change, never for a Stage whose
    // record holds none.
    for (const stageId of stageMetaRuntimeStages()) void refreshRuntimeSelection(stageId);
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === IDENTITY_SIGNAL_KEY || event.key === null) check();
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener('focus', check);
  document.addEventListener('visibilitychange', check);
  const timer = setInterval(check, IDENTITY_CHECK_MS);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener('focus', check);
    document.removeEventListener('visibilitychange', check);
    clearInterval(timer);
  };
}

/** One runtime-selection question per Stage, tagged with the session it was sent in. */
const runtimeRefreshing = new Map<string, { session: string; promise: Promise<void> }>();

/**
 * Vertical expandable whiteboard (plan §4.14): ask stage-meta again for ONE fact, the player
 * runtime selection of an authoring Stage, after another handoff was redeemed in this
 * browser. Only that fact is written: `isOwner`, `learnerDelivery` and the learner key stay
 * as recorded, and no partition is purged.
 *
 * - an answer that selects (an authoring grant on a g5.v16 package) states the selection
 *   again, in the session of now, so the Stage's later document reads agree with it;
 * - an answer for a learner delivery, an answer without the field and a 404 drop it: the
 *   Stage is no longer held as that authoring session. That is the moment the change is
 *   known, so it is announced for the Stage (`restateStageMetaRuntime`) and the board that is
 *   shown is stopped. Until an answer the shown board of an authoring Stage is left alone:
 *   another handoff redeemed in the browser is not by itself a change of this Stage's scope;
 * - no answer (a 5xx, the network) leaves the record as it is. There is no retry: the next
 *   change of the cookie asks again;
 * - an answer for a session that is no longer the browser's is dropped, and a question in
 *   flight for an earlier session is never joined.
 */
export function refreshRuntimeSelection(
  stageId: string,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): Promise<void> {
  const session = activityPartition();
  const running = runtimeRefreshing.get(stageId);
  if (running && running.session === session) return running.promise;
  const refresh = (async () => {
    const result = await fetchStageMeta(stageId, fetchImpl);
    if (activityPartition() !== session) return;
    if (result.outcome === 'unavailable') return;
    restateStageMetaRuntime(
      stageId,
      result.outcome === 'found' &&
        result.meta.lectureBoardRuntime === 'expandable' &&
        result.meta.learnerDelivery !== true,
    );
  })().finally(() => {
    if (runtimeRefreshing.get(stageId)?.promise === refresh) runtimeRefreshing.delete(stageId);
  });
  runtimeRefreshing.set(stageId, { session, promise: refresh });
  return refresh;
}

/**
 * One stage-meta question per Stage, tagged with the browser's learner partition it was sent
 * under (GTP V1.1 P3 follow-up, GT-04).
 */
const refreshing = new Map<string, { partition: string; promise: Promise<void> }>();

/**
 * A learner post was refused with 409 `learner_changed`: the browser's learner for this Stage
 * changed. Ask stage-meta again (one request at a time per Stage AND per learner); a new key
 * re-mounts the panels, and the other learners' partitions are purged.
 *
 * GTP V1.1 P3 follow-up (GT-04): the answer is applied only while the browser still holds the
 * learner the question was sent under. A cookie that changed while it was in flight leaves an
 * answer that describes a learner who may have left: applied, it would re-key the Stage back to
 * them — restoring a binding the watcher had just retired — and purge under their name. Such an
 * answer is dropped. A question in flight for an earlier learner is never joined: the current
 * one gets their own, so a dropped stale answer leaves the page an answer short of nothing.
 */
export function noteLearnerChanged(
  stageId: string,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): Promise<void> {
  const partition = activityPartition();
  const running = refreshing.get(stageId);
  if (running && running.partition === partition) return running.promise;
  const refresh = (async () => {
    const result = await fetchStageMeta(stageId, fetchImpl);
    // Stale: the browser's learner changed while the question was in flight.
    if (activityPartition() !== partition) return;
    if (result.outcome === 'found') {
      // Expandable whiteboard (plan §4.14): the Stage's learner as recorded BEFORE this answer.
      const learnerBefore = stageLearnerKey(stageId);
      noteStageOwnership(stageId, true, {
        ...(getStageAccessSignal(stageId) ?? {}),
        isOwner: result.meta.isOwner,
        learnerDelivery: result.meta.learnerDelivery,
        learnerKey: result.meta.learnerKey ?? null,
        // Expandable whiteboard (plan §4.14): this answer's own selection, stated every time,
        // so an answer without it clears the one an earlier answer recorded.
        lectureBoardRuntime: result.meta.lectureBoardRuntime,
      });
      // A learner WAS on record and the answer names another (learned here, with no sign-out
      // in between): the Staff Preview selection of the earlier learner's document read goes.
      // With none on record there is nothing of an earlier learner to drop: a retirement has
      // already cleared every Stage, and what stands now is the new learner's own read.
      if (learnerBefore !== null && (result.meta.learnerKey ?? null) !== learnerBefore) {
        clearDocumentRuntimeRead(stageId);
      }
    } else if (result.outcome === 'absent') {
      noteStageOwnership(stageId, true, null);
      // Expandable whiteboard (plan §4.14): the viewer holds no such Stage any more, so the
      // Staff Preview selection of its document read goes too.
      clearDocumentRuntimeRead(stageId);
    }
    purgeOtherLearnerPartitions(
      result.outcome === 'found'
        ? { learnerKey: result.meta.learnerKey ?? null, learnerRef: result.meta.learnerRef ?? null }
        : null,
    );
  })().finally(() => {
    // Only its own entry: a later question for another learner may hold the slot by now.
    if (refreshing.get(stageId)?.promise === refresh) refreshing.delete(stageId);
  });
  refreshing.set(stageId, { partition, promise: refresh });
  return refresh;
}
