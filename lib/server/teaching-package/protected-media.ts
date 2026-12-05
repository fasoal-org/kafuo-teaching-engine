/**
 * GTP DG1-WP3 T6 (D6 c, condition 3): which classroom-media files of a teaching-package Stage
 * are protected. The media route asks a valid signed link for each of them **whatever
 * `ACCESS_CODE` says**, and serves them `private, no-store` (never `public, immutable`).
 *
 * Review N2 (R-292): enforcement applies only to a Stage that carries NEW content (condition
 * 2), the only Stage whose learner reads sign their links without `ACCESS_CODE`
 * (`LearnerAttemptHoldResult.signLinks`). Every other classroom (no teaching package, or a
 * package with no new content) is served exactly as before, whatever happens: every read
 * of this module is inside one try, and a failure there falls through to today's
 * behaviour, never 503 or 401.
 *
 * On a new-content Stage the set is THE held set of the learner read (`stageHeldSet`),
 * computed with the version whose current Stage this is; a Stage that is no version's
 * current Stage (a predecessor whose media a successor still references) protects every
 * file of every candidate-able slide, a superset. On a Stage KNOWN to carry new content, a
 * load or context failure is never "nothing protected" and never cached: it throws
 * `ProtectedMediaUnknown` and the route treats the requested file as protected (a learner's
 * links on such a Stage are signed, so they still play).
 *
 * No per-request query: an entry is reused for `TTL_MS` (an edit or a regeneration is seen
 * within it; the learner read withholds the held scenes' links at once regardless).
 */
import {
  cachedStageReleaseContext,
  candidateAbleMediaPaths,
  isNewContentStage,
  stageHeldSet,
  type StageReleaseContext,
} from '@/lib/server/teaching-package/learner-attempt-hold';

const MAX_ENTRIES = 256;
const TTL_MS = 60_000;

export interface ProtectedStageSource {
  scenes: unknown[];
  stageSubjectCode: string | null;
  /** The version whose current Stage this is, or `null` (read only for new content). */
  version: { id: string; tenantId: string } | null;
}

export interface ProtectedMediaDeps {
  /** `null`: no teaching-package Stage of this id (nothing to protect). */
  load?: (stageId: string) => Promise<ProtectedStageSource | null>;
  context?: (versionId: string, tenantId: string) => Promise<StageReleaseContext>;
  now?: () => number;
}

/**
 * `at: 0` marks a Stage known to carry new content whose set could not be computed: never
 * served from the cache, only remembered so a later load failure still fails closed.
 */
const cache = new Map<string, { at: number; newContent: boolean; paths: Set<string> }>();

async function pool() {
  const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
  return (await getServerPersistenceProvider(process.env.DATABASE_URL ?? '')).pool;
}

async function defaultLoad(stageId: string): Promise<ProtectedStageSource | null> {
  const { getOwnerScopedDocumentStore } =
    await import('@/lib/server/agent-runtime/owner-scoped-documents');
  const { TEACHING_PACKAGE_STAGE_OWNER } = await import('@/lib/server/teaching-package/owner');
  const store = await getOwnerScopedDocumentStore(TEACHING_PACKAGE_STAGE_OWNER);
  const document = (await store.loadDocument(stageId)) as {
    stage?: { subjectCode?: unknown };
    scenes?: unknown[];
  } | null;
  if (!document) return null;
  const scenes = document.scenes ?? [];
  const stageSubjectCode =
    typeof document.stage?.subjectCode === 'string' ? document.stage.subjectCode : null;
  // The version is needed only to enforce; a Stage with no new content costs no more.
  if (!isNewContentStage(scenes)) return { scenes, stageSubjectCode, version: null };
  const versions = await (
    await pool()
  ).query<{ id: string; tenant_id: string }>(
    `SELECT id, tenant_id FROM teaching_package_versions
      WHERE current_stage_id = $1 ORDER BY id LIMIT 1`,
    [stageId],
  );
  const version = versions.rows[0];
  return {
    scenes,
    stageSubjectCode,
    version: version ? { id: version.id, tenantId: String(version.tenant_id) } : null,
  };
}

/** The set of a known new-content Stage could not be read; the file is treated as protected. */
export class ProtectedMediaUnknown extends Error {
  constructor(cause?: unknown) {
    super('the protected media set could not be read');
    this.name = 'ProtectedMediaUnknown';
    if (cause !== undefined) this.cause = cause;
  }
}

function remember(stageId: string, entry: { at: number; newContent: boolean; paths: Set<string> }) {
  if (!cache.has(stageId) && cache.size >= MAX_ENTRIES) {
    cache.delete(cache.keys().next().value as string);
  }
  cache.set(stageId, entry);
}

/**
 * `<stageId>/<media|audio>/<file>` paths of a Stage's protected files (empty: none, today's
 * behaviour). Throws only `ProtectedMediaUnknown`, and only for a Stage known to carry new
 * content.
 */
export async function protectedMediaOfStage(
  stageId: string,
  deps: ProtectedMediaDeps = {},
): Promise<Set<string>> {
  // Teaching packages live only in the server database: without one there is none to protect.
  if (!deps.load && !process.env.DATABASE_URL) return new Set();
  const now = (deps.now ?? Date.now)();
  const hit = cache.get(stageId);
  if (hit && hit.at > 0 && now - hit.at < TTL_MS) return hit.paths;
  const knownNewContent = hit?.newContent === true;
  let source: ProtectedStageSource | null;
  try {
    source = await (deps.load ?? defaultLoad)(stageId);
  } catch (error) {
    // Never cached. Unknown on a Stage known to carry new content; today's otherwise.
    if (knownNewContent) throw new ProtectedMediaUnknown(error);
    return new Set();
  }
  if (!source || source.scenes.length === 0 || !isNewContentStage(source.scenes)) {
    remember(stageId, { at: now, newContent: false, paths: new Set() });
    return new Set();
  }
  let paths: Set<string>;
  if (!source.version) {
    paths = candidateAbleMediaPaths(source.scenes as never);
  } else {
    try {
      const readContext =
        deps.context ??
        (async (versionId: string, tenantId: string) =>
          cachedStageReleaseContext(await pool(), versionId, tenantId));
      const context = await readContext(source.version.id, source.version.tenantId);
      paths = stageHeldSet(source.scenes as never, context, source.stageSubjectCode).protectedMedia;
    } catch (error) {
      remember(stageId, { at: 0, newContent: true, paths: new Set() });
      throw new ProtectedMediaUnknown(error);
    }
  }
  remember(stageId, { at: now, newContent: true, paths });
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
