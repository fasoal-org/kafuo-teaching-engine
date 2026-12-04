/**
 * GTP DG1-WP3 T6 (D6 c, condition 3): which classroom-media files of a teaching-package Stage
 * are protected. The media route asks a valid signed link for each of them **whatever
 * `ACCESS_CODE` says**, and serves them `private, no-store` (never `public, immutable`), so a
 * previously issued link stops at its expiry and no shared or device cache keeps the bytes
 * past it.
 *
 * The set is every file a held scene references (`heldSceneMediaPaths`), from the detector
 * run structurally (no book map: the media route has no version context) on the Stage
 * document. Only teaching-package Stages (owner-scoped store) have one; every other Stage
 * is untouched. Cached per process for a short time.
 */
import { detectAttemptBoundaries } from '@/lib/server/teaching-package/attempt-boundary';
import {
  heldActivitiesOf,
  heldSceneMediaPaths,
} from '@/lib/server/teaching-package/attempt-release';

const TTL_MS = 60_000;
const MAX_ENTRIES = 256;

interface Entry {
  at: number;
  paths: Set<string>;
}

const cache = new Map<string, Entry>();

export type StageScenesLoader = (stageId: string) => Promise<unknown[] | null>;

async function defaultLoader(stageId: string): Promise<unknown[] | null> {
  const { getOwnerScopedDocumentStore } =
    await import('@/lib/server/agent-runtime/owner-scoped-documents');
  const { TEACHING_PACKAGE_STAGE_OWNER } = await import('@/lib/server/teaching-package/owner');
  const store = await getOwnerScopedDocumentStore(TEACHING_PACKAGE_STAGE_OWNER);
  const document = (await store.loadDocument(stageId)) as { scenes?: unknown[] } | null;
  return document?.scenes ?? null;
}

/** `<stageId>/<media|audio>/<file>` paths of a Stage's protected files (empty: none). */
export async function protectedMediaOfStage(
  stageId: string,
  options: { load?: StageScenesLoader; now?: () => number } = {},
): Promise<Set<string>> {
  const now = (options.now ?? Date.now)();
  const hit = cache.get(stageId);
  if (hit && now - hit.at < TTL_MS) return hit.paths;
  let paths = new Set<string>();
  const scenes = await (options.load ?? defaultLoader)(stageId).catch(() => null);
  if (scenes && scenes.length > 0) {
    const typed = scenes as Parameters<typeof detectAttemptBoundaries>[0];
    paths = heldSceneMediaPaths(typed as never, heldActivitiesOf(detectAttemptBoundaries(typed)));
  }
  if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
  cache.set(stageId, { at: now, paths });
  return paths;
}

/** Test seam. */
export function clearProtectedMediaCache(): void {
  cache.clear();
}

export function isProtectedMediaPath(
  paths: ReadonlySet<string>,
  classroomId: string,
  segments: readonly string[],
): boolean {
  return paths.has(`${classroomId}/${segments.join('/')}`);
}
