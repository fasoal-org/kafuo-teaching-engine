'use client';

/**
 * GTP DG5 T5 (d-6): the TE web learner's side of the attempt hold. On entering a held
 * scene (`attemptBoundary.state === 'held'`), every time, the player re-reads the gated
 * per-scene read once; a released scene (a recorded attempt, or "show solution") is swapped in by id
 * (`withReleasedScene`), in the store only — never written back, and with no change to
 * `PlaybackEngine`. "Show solution" posts through the TE's learner-stage route, then
 * re-reads.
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
  type ShowSolutionOutcome,
} from '@/lib/playback/attempt-hold';
import { useStageStore } from '@/lib/store';
import type { Scene } from '@/lib/types/stage';

export interface AttemptReleaseState {
  held: HeldMarker | null;
  showSolution: () => Promise<ShowSolutionOutcome>;
  pending: boolean;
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

  return { held, showSolution, pending };
}
