'use client';

/**
 * GTP DG5 T5 (d-6): the TE web learner's side of the attempt hold. On entering a held
 * scene (`attemptBoundary.state === 'held'`), every time, the player re-reads the gated
 * per-scene read once; a released scene (a recorded attempt, or "show solution") is swapped in by id
 * (`withReleasedScene`), in the store only — never written back, and with no change to
 * `PlaybackEngine`. "Show solution" posts through the TE's learner-stage route, then
 * re-reads. GTP fix-plan V1.1 C1 lead ruling (6 Dec): so does a recorded verified attempt on
 * an in-slide activity of the held scene (`afterOutcome`).
 *
 * Enabled only for a learner delivery (the stage-meta sidecar's `learnerDelivery`); every
 * other viewer (owner, editor, preview, a local course) gets `held: null` and no request.
 */
import { useCallback, useEffect, useState } from 'react';

import { migrateScene } from '@/lib/edit/slide-schema';

import {
  fetchReleasedScene,
  heldMarkerOf,
  requestShowSolution,
  TE_WEB_LEARNER_CAPABILITIES,
  withReleasedScene,
  type HeldMarker,
  type RemoteActivityGrade,
  type ShowSolutionOutcome,
} from '@/lib/playback/attempt-hold';
import { useStageStore } from '@/lib/store';
import type { Scene } from '@/lib/types/stage';

export interface AttemptReleaseState {
  held: HeldMarker | null;
  showSolution: () => Promise<ShowSolutionOutcome>;
  pending: boolean;
  /**
   * GTP fix-plan V1.1 C1 lead ruling (6 Dec): the reply to an in-slide activity outcome of
   * scene `sceneId`. A recorded verified attempt ({@link isVerifiedAttemptGrade}) in the held
   * scene re-reads it once, so a release it caused appears at once (not only on entry).
   */
  afterOutcome: (sceneId: string, grade: RemoteActivityGrade | null) => Promise<void>;
  /**
   * GTP fix-plan V1.1 C-review m8: the held scene's in-slide attempt came back `not_gradable`:
   * it stays held (no verified attempt, no re-read) and the held panel says the answer
   * cannot be checked now. Reset on entering another scene.
   */
  proofUngradable: boolean;
}

/** Contract K5 (BE-review-2 m-B): the graded results that prove an attempt. */
const VERIFIED_STATUSES: ReadonlySet<string> = new Set(['correct', 'incorrect', 'partial']);

/**
 * A recorded, graded attempt the backend may count as the K5 proof: recorded, with status
 * `correct`, `incorrect` or `partial`. `invalid`, `acknowledged`, unrecorded or no reply:
 * never (the backend decides the release; this only decides whether to ask again).
 */
export function isVerifiedAttemptGrade(grade: RemoteActivityGrade | null): boolean {
  return !!grade && grade.recorded === true && VERIFIED_STATUSES.has(grade.status ?? '');
}

/**
 * Swap a released scene into the store without marking the document changed (normalized
 * at the store boundary, as `setScenes` does for every incoming scene).
 */
function swapInReleasedScene(released: Scene): void {
  const { scenes } = useStageStore.getState();
  useStageStore.setState({ scenes: withReleasedScene(scenes, migrateScene(released)) });
}

/** One re-read; `true` when the scene came back released (and was swapped in). */
export async function refreshReleasedScene(
  stageId: string,
  sceneId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const released = await fetchReleasedScene(
    stageId,
    sceneId,
    fetchImpl,
    TE_WEB_LEARNER_CAPABILITIES,
  );
  if (!released) return false;
  swapInReleasedScene(released);
  return true;
}

export function useAttemptRelease(
  stageId: string | null | undefined,
  scene: Scene | null | undefined,
  enabled: boolean,
  /** GTP fix-plan V1.1 B2: the Stage learner key the held panel is mounted under. */
  learnerKey: string | null = null,
): AttemptReleaseState {
  const held = enabled && scene ? heldMarkerOf(scene) : null;
  const heldActivityId = held?.activityId ?? null;
  const sceneId = scene?.id ?? null;
  const [pending, setPending] = useState(false);
  // C-review m8: keyed by scene, so entering another scene clears it.
  const [ungradableScene, setUngradableScene] = useState<string | null>(null);

  // Every entry into a held scene: one re-read (a release recorded since, e.g. the
  // exercise's attempt quiz answered meanwhile). Staying on the scene asks no more.
  useEffect(() => {
    if (!heldActivityId || !stageId || !sceneId) return;
    void refreshReleasedScene(stageId, sceneId);
  }, [heldActivityId, sceneId, stageId]);

  const showSolution = useCallback(async (): Promise<ShowSolutionOutcome> => {
    if (!held || !stageId || !sceneId) return { ok: false, reason: 'refused' };
    setPending(true);
    try {
      const outcome = await requestShowSolution({
        stageId,
        sceneId,
        activityId: held.activityId,
        idempotencyKey: `show-solution:${held.activityId}`,
        learnerKey,
      });
      if (outcome.ok) await refreshReleasedScene(stageId, sceneId);
      return outcome;
    } finally {
      setPending(false);
    }
  }, [held, learnerKey, sceneId, stageId]);

  const afterOutcome = useCallback(
    async (outcomeSceneId: string, grade: RemoteActivityGrade | null): Promise<void> => {
      if (!heldActivityId || !stageId || !sceneId || outcomeSceneId !== sceneId) return;
      if (grade?.status === 'not_gradable') {
        setUngradableScene(sceneId);
        return;
      }
      if (!isVerifiedAttemptGrade(grade)) return;
      await refreshReleasedScene(stageId, sceneId);
    },
    [heldActivityId, sceneId, stageId],
  );

  return {
    held,
    showSolution,
    pending,
    afterOutcome,
    proofUngradable: !!held && ungradableScene !== null && ungradableScene === sceneId,
  };
}
