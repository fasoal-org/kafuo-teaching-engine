'use client';

/**
 * GTP DG5 T5 (d-6): the TE web learner's side of the attempt hold. On entering a held
 * scene (`attemptBoundary.state === 'held'`), every time, the player re-reads the gated
 * per-scene read once; a released scene (a recorded attempt, or "show solution") is swapped in by id
 * (`withReleasedScene`), in the store only — never written back, and with no change to
 * `PlaybackEngine`. "Show solution" posts through the TE's learner-stage route, then
 * re-reads. GTP fix-plan V1.1 C1 lead ruling (6 Dec): so does a recorded verified attempt on
 * an in-slide activity of the held scene (`afterOutcome`). D3-review M1: that re-read waits
 * until the activity ends, so its panel (verdict, feedback, help) is never torn down.
 *
 * Enabled only for a learner delivery (the stage-meta sidecar's `learnerDelivery`); every
 * other viewer (owner, editor, preview, a local course) gets `held: null` and no request.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { lectureBoardRereadRefused } from '@/lib/action/lecture-board';
import { migrateScene } from '@/lib/edit/slide-schema';

import {
  fetchReleasedScene,
  heldMarkerOf,
  requestShowSolution,
  startActivityPause,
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
   * scene re-reads it once, so a release it caused appears without leaving the scene.
   * D3-review M1: the re-read waits until no activity of the scene is open
   * (`options.activityOpen`), so the swap never tears down the open activity panel;
   * `anchorActionId` (the proof activity's action id) goes to `options.onReleased`.
   */
  afterOutcome: (
    sceneId: string,
    grade: RemoteActivityGrade | null,
    anchorActionId?: string,
  ) => Promise<void>;
  /**
   * GTP fix-plan V1.1 C-review m8: the held scene's in-slide attempt came back `not_gradable`:
   * it stays held (no verified attempt, no re-read) and the held panel says the answer
   * cannot be checked now. Reset on entering another scene.
   */
  proofUngradable: boolean;
  /**
   * GTP fix-plan V1.1 D3-review-2: take the pending verified re-read of scene `sceneId` now
   * (the panel's Done, or a recap, while its activity is still open): `null` when none is
   * pending; else the re-read, resolving to the released scene (normalized, NOT swapped in:
   * the player adopts it first, then calls {@link commitRelease}) or null. Taken once.
   */
  takeRelease: (sceneId: string) => Promise<Scene | null> | null;
  /** D3-review-2: swap a released scene from {@link takeRelease} into the store. */
  commitRelease: (released: Scene) => void;
  /**
   * GTP fix-plan V1.1 F4-review: the caller stopped waiting for the re-read `read` (from
   * {@link takeRelease}) past its limit. Its late result is still adopted, the way every other
   * release of this hook is (`options.onReleased`, then the store swap), unless it is
   * superseded meanwhile: the scene was left or re-entered, or is no longer held. A re-read
   * that comes back held (null) or fails changes nothing.
   */
  releaseLate: (read: Promise<Scene | null>) => void;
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
 * Swap a released scene (already normalized) into the store without marking the document
 * changed.
 */
function swapInReleasedScene(released: Scene): void {
  const { scenes } = useStageStore.getState();
  useStageStore.setState({ scenes: withReleasedScene(scenes, released) });
}

/**
 * One re-read: the released scene normalized at the store boundary (as `setScenes` does for
 * every incoming scene), or null while it is still held.
 */
export async function readReleasedScene(
  stageId: string,
  sceneId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Scene | null> {
  const released = await fetchReleasedScene(
    stageId,
    sceneId,
    fetchImpl,
    TE_WEB_LEARNER_CAPABILITIES,
    // A refused re-read (access has ended): no lecture board operation still in flight on
    // the expandable runtime writes after it. On the legacy runtime this changes nothing.
    () => lectureBoardRereadRefused(sceneId),
  );
  return released ? migrateScene(released) : null;
}

/**
 * One re-read; `true` when the scene came back released (and was swapped in).
 * D3-review M1: `beforeSwap` sees the released (normalized) scene right before the swap.
 */
export async function refreshReleasedScene(
  stageId: string,
  sceneId: string,
  fetchImpl: typeof fetch = fetch,
  beforeSwap?: (released: Scene) => void,
): Promise<boolean> {
  const released = await readReleasedScene(stageId, sceneId, fetchImpl);
  if (!released) return false;
  beforeSwap?.(released);
  swapInReleasedScene(released);
  return true;
}

export interface AttemptReleaseOptions {
  /**
   * GTP fix-plan V1.1 D3-review M1: an in-slide activity of the current scene is open. A
   * verified attempt's re-read waits until it ends (the panel's Done or any other end).
   */
  activityOpen?: boolean;
  /**
   * D3-review-2: a live discussion or Q&A is in progress: a verified attempt's re-read waits
   * for it to end too (the swap never interrupts it).
   */
  live?: boolean;
  /**
   * Called with every released scene of this hook (entry, show solution, a verified
   * attempt) right before it is swapped in; `anchorActionId` is the proof activity's action
   * id for a verified attempt's deferred re-read, else null. D3-review-2: the player adopts
   * it in place (a same-scene release is not a scene switch).
   */
  onReleased?: (released: Scene, anchorActionId: string | null) => void;
}

interface DeferredRelease {
  sceneId: string;
  entry: number;
  anchorActionId: string | null;
}

/** F4-review: a re-read taken by {@link AttemptReleaseState.takeRelease}, still in flight. */
interface TakenRelease extends DeferredRelease {
  read: Promise<Scene | null>;
}

export function useAttemptRelease(
  stageId: string | null | undefined,
  scene: Scene | null | undefined,
  enabled: boolean,
  /** GTP fix-plan V1.1 B2: the Stage learner key the held panel is mounted under. */
  learnerKey: string | null = null,
  options: AttemptReleaseOptions = {},
): AttemptReleaseState {
  const held = enabled && scene ? heldMarkerOf(scene) : null;
  const heldActivityId = held?.activityId ?? null;
  const sceneId = scene?.id ?? null;
  const hold = options.activityOpen === true || options.live === true;
  const onReleasedRef = useRef(options.onReleased);
  useEffect(() => {
    onReleasedRef.current = options.onReleased;
  });
  const [pending, setPending] = useState(false);
  // C-review m8: keyed by scene, so entering another scene clears it.
  const [ungradableScene, setUngradableScene] = useState<string | null>(null);
  // D3-review M1: a verified attempt's re-read waiting for the open activity to end. Keyed
  // by the scene entry it was recorded in, so leaving the scene drops it (re-entry re-reads).
  // D3-review-2: mirrored in a ref, so Done or a recap takes it synchronously, once.
  const entryRef = useRef(0);
  const deferredRef = useRef<DeferredRelease | null>(null);
  const [deferred, setDeferredState] = useState<DeferredRelease | null>(null);
  const setDeferred = useCallback((next: DeferredRelease | null) => {
    deferredRef.current = next;
    setDeferredState(next);
  }, []);
  const beforeSwap = useCallback(
    (anchor: string | null) => (released: Scene) => onReleasedRef.current?.(released, anchor),
    [],
  );
  // F4-review: the scene and its held activity now, for a late re-read's supersede check.
  const currentRef = useRef({ sceneId, heldActivityId });
  useEffect(() => {
    currentRef.current = { sceneId, heldActivityId };
  });
  const takenRef = useRef<TakenRelease | null>(null);

  // Every entry into a held scene: one re-read (a release recorded since, e.g. the
  // exercise's attempt quiz answered meanwhile), AND for a pause-gated `slide_try`
  // (non-Math or unknown-subject / SECTION) start the server-observed pause window (GT-01d).
  const pauseGated = held?.showSolutionAfterPause === true;
  useEffect(() => {
    entryRef.current += 1;
    if (!heldActivityId || !stageId || !sceneId) return;
    if (pauseGated) {
      void startActivityPause({ stageId, sceneId, activityId: heldActivityId, learnerKey });
    }
    void refreshReleasedScene(stageId, sceneId, fetch, beforeSwap(null));
  }, [beforeSwap, heldActivityId, learnerKey, pauseGated, sceneId, stageId]);

  // D3-review M1: the deferred re-read runs once no activity of the scene is open (and,
  // D3-review-2, no live session runs), unless Done or a recap took it.
  useEffect(() => {
    if (!deferred || hold) return;
    const taken = deferredRef.current;
    setDeferred(null);
    if (taken !== deferred) return;
    if (!stageId || !heldActivityId || deferred.sceneId !== sceneId) return;
    if (deferred.entry !== entryRef.current) return;
    void refreshReleasedScene(
      stageId,
      deferred.sceneId,
      fetch,
      beforeSwap(deferred.anchorActionId),
    );
  }, [beforeSwap, deferred, heldActivityId, hold, sceneId, setDeferred, stageId]);

  const takeRelease = useCallback(
    (takeSceneId: string): Promise<Scene | null> | null => {
      const taken = deferredRef.current;
      if (!taken || !stageId || !heldActivityId || takeSceneId !== sceneId) return null;
      if (taken.sceneId !== sceneId || taken.entry !== entryRef.current) return null;
      setDeferred(null);
      const read = readReleasedScene(stageId, taken.sceneId);
      takenRef.current = { ...taken, read };
      return read;
    },
    [heldActivityId, sceneId, setDeferred, stageId],
  );

  const commitRelease = useCallback((released: Scene) => swapInReleasedScene(released), []);

  const releaseLate = useCallback(
    (read: Promise<Scene | null>) => {
      const taken = takenRef.current;
      if (!taken || taken.read !== read) return;
      takenRef.current = null;
      read.then(
        (released) => {
          if (!released) return;
          const current = currentRef.current;
          // Superseded: the scene was left or re-entered, or is no longer held. Never written.
          if (taken.entry !== entryRef.current || taken.sceneId !== current.sceneId) return;
          if (!current.heldActivityId) return;
          beforeSwap(taken.anchorActionId)(released);
          swapInReleasedScene(released);
        },
        () => {},
      );
    },
    [beforeSwap],
  );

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
      if (outcome.ok) await refreshReleasedScene(stageId, sceneId, fetch, beforeSwap(null));
      return outcome;
    } finally {
      setPending(false);
    }
  }, [beforeSwap, held, learnerKey, sceneId, stageId]);

  const afterOutcome = useCallback(
    async (
      outcomeSceneId: string,
      grade: RemoteActivityGrade | null,
      anchorActionId?: string,
    ): Promise<void> => {
      if (!heldActivityId || !stageId || !sceneId || outcomeSceneId !== sceneId) return;
      if (grade?.status === 'not_gradable') {
        setUngradableScene(sceneId);
        return;
      }
      if (!isVerifiedAttemptGrade(grade)) return;
      // D3-review M1: never swap now (the swap rebuilds the engine, which ends the open
      // activity); the deferred re-read runs when the activity ends.
      setDeferred({ sceneId, entry: entryRef.current, anchorActionId: anchorActionId ?? null });
    },
    [heldActivityId, sceneId, setDeferred, stageId],
  );

  return {
    held,
    showSolution,
    pending,
    afterOutcome,
    proofUngradable: !!held && ungradableScene !== null && ungradableScene === sceneId,
    takeRelease,
    commitRelease,
    releaseLate,
  };
}
