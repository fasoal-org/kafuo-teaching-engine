/**
 * GTP DG1-WP3 T6 (D8): the client half of the attempt hold, for a player that declares
 * `attempt_release_v1`.
 *
 * The hold itself is structural: a held scene arrives without its protected actions and
 * elements (`attempt-release.ts` on the server), so `PlaybackEngine` stops at the boundary
 * with its ordinary end of scene, and seek, replay, deep navigation, reload and Pi return
 * cannot cross it -- there is nothing beyond it to reach. After the backend records a release
 * (a verified attempt, or the student's "show solution" through the backend student route),
 * the player re-reads the gated per-scene read and swaps the released scene in.
 *
 * **Not wired (review m8):** nothing calls these helpers yet; they are the contract for the
 * first capable client, unit-tested only. The structural hold needs no client code.
 *
 * Note: the TE web player does not declare the capability today. The "show solution"
 * request is authenticated as the student by the backend (mobile route); the TE has no
 * student-authenticated path to ask for it, so a TE web learner would stay held. The
 * contract is ready for the first capable client (run log R-14x).
 */
import type { Scene } from '@/lib/types/stage';

export const ATTEMPT_RELEASE_CAPABILITY = 'attempt_release_v1';
export const CLIENT_CAPABILITIES_HEADER = 'x-kafuo-client-capabilities';

export interface HeldMarker {
  state: 'held';
  activityId: string;
  activityClass: string;
  itemsCard: string | null;
  releaseEvents: string[];
}

export function heldMarkerOf(scene: unknown): HeldMarker | null {
  const marker = (scene as { attemptBoundary?: unknown } | null)?.attemptBoundary as
    | Partial<HeldMarker>
    | undefined;
  return marker && marker.state === 'held' && typeof marker.activityId === 'string'
    ? (marker as HeldMarker)
    : null;
}

/**
 * The gated per-scene read. `null` while the scene is still held (or on any failure: the
 * player keeps the held scene and never shows a solution it was not given).
 */
export async function fetchReleasedScene(
  stageId: string,
  sceneId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Scene | null> {
  try {
    const response = await fetchImpl(
      `/api/persistence/documents/${encodeURIComponent(stageId)}/scenes/${encodeURIComponent(sceneId)}`,
      {
        headers: { [CLIENT_CAPABILITIES_HEADER]: ATTEMPT_RELEASE_CAPABILITY },
        cache: 'no-store',
        credentials: 'include',
      },
    );
    if (!response.ok) return null;
    const scene = (await response.json()) as Scene;
    return heldMarkerOf(scene) ? null : scene;
  } catch {
    return null;
  }
}

/** Swap a released scene in, by id; every other scene (and the order) is kept. */
export function withReleasedScene(scenes: readonly Scene[], released: Scene): Scene[] {
  return scenes.map((scene) => (scene.id === released.id ? released : scene));
}
