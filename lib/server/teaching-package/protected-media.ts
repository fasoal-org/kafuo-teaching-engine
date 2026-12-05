/**
 * GTP DG1-WP3 T6 (D6 c, condition 3): which classroom-media files of a teaching-package Stage
 * are protected. The media route asks a valid signed link for each of them **whatever
 * `ACCESS_CODE` says**, and serves them `private, no-store` (never `public, immutable`).
 *
 * Review M1 (5 Dec 2026): the set is THE held set of the learner read (`stageHeldSet`: union
 * of structural and book-map detection, approved events only), computed with the version
 * whose current Stage this is. A Stage that is no version's current Stage (a predecessor
 * whose media a successor still references) has no context to read: every file of every
 * candidate-able slide (a `worked_example` or a structural candidate) is protected, a
 * superset. A load or context failure is **thrown** (the route answers 503) and never cached
 * as "nothing protected". The cache is keyed by the Stage revision, so an edit or a
 * regeneration is seen at once.
 */
import {
  AttemptHoldUnavailable,
  cachedStageReleaseContext,
  candidateAbleMediaPaths,
  isNewContentStage,
  stageHeldSet,
  type StageReleaseContext,
} from '@/lib/server/teaching-package/learner-attempt-hold';

const MAX_ENTRIES = 256;

export interface ProtectedStageSource {
  scenes: unknown[];
  stageSubjectCode: string | null;
  /** `document_stage_revision.rev`. */
  rev: number;
  /** The version whose current Stage this is, or `null`. */
  version: { id: string; tenantId: string } | null;
}

export interface ProtectedMediaDeps {
  /** `null`: no teaching-package Stage of this id (nothing to protect). */
  load?: (stageId: string) => Promise<ProtectedStageSource | null>;
  /** The revision alone (cheap), to validate a cached entry. */
  revision?: (stageId: string) => Promise<number | null>;
  context?: (versionId: string, tenantId: string) => Promise<StageReleaseContext>;
}

const cache = new Map<string, { rev: number; paths: Set<string> }>();

async function pool() {
  const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
  return (await getServerPersistenceProvider(process.env.DATABASE_URL ?? '')).pool;
}

async function defaultRevision(stageId: string): Promise<number | null> {
  const result = await (
    await pool()
  ).query<{ rev: string | number }>('SELECT rev FROM document_stage_revision WHERE stage_id = $1', [
    stageId,
  ]);
  const row = result.rows[0];
  return row ? Number(row.rev) : null;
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
  const versions = await (
    await pool()
  ).query<{ id: string; tenant_id: string }>(
    `SELECT id, tenant_id FROM teaching_package_versions
      WHERE current_stage_id = $1 ORDER BY id LIMIT 1`,
    [stageId],
  );
  const version = versions.rows[0];
  return {
    scenes: document.scenes ?? [],
    stageSubjectCode:
      typeof document.stage?.subjectCode === 'string' ? document.stage.subjectCode : null,
    rev: (await defaultRevision(stageId)) ?? 0,
    version: version ? { id: version.id, tenantId: String(version.tenant_id) } : null,
  };
}

/** Every file of every candidate-able slide: the fail-closed superset without a context. */
/** R-290: the Stage could not be loaded; the requested file is treated as protected. */
export class ProtectedMediaUnknown extends Error {
  constructor(cause?: unknown) {
    super('the protected media set could not be read');
    this.name = 'ProtectedMediaUnknown';
    if (cause !== undefined) this.cause = cause;
  }
}

/** `<stageId>/<media|audio>/<file>` paths of a Stage's protected files (empty: none). */
export async function protectedMediaOfStage(
  stageId: string,
  deps: ProtectedMediaDeps = {},
): Promise<Set<string>> {
  // Teaching packages live only in the server database: without one there is none to protect.
  if (!deps.load && !process.env.DATABASE_URL) return new Set();
  const revision = deps.revision ?? defaultRevision;
  const hit = cache.get(stageId);
  if (hit && ((await revision(stageId)) ?? -1) === hit.rev) return hit.paths;
  let source: ProtectedStageSource | null;
  try {
    source = await (deps.load ?? defaultLoad)(stageId);
  } catch (error) {
    // R-290: unknown, never "nothing protected" and never cached. The route treats the
    // requested file as protected (signed link, no-store) instead of failing the read.
    throw new ProtectedMediaUnknown(error);
  }
  let paths: Set<string>;
  if (!source || source.scenes.length === 0) {
    paths = new Set();
  } else if (!source.version) {
    paths = candidateAbleMediaPaths(source.scenes as never);
  } else {
    const readContext =
      deps.context ??
      (async (versionId: string, tenantId: string) =>
        cachedStageReleaseContext(await pool(), versionId, tenantId));
    try {
      const context = await readContext(source.version.id, source.version.tenantId);
      paths = stageHeldSet(source.scenes as never, context, source.stageSubjectCode).protectedMedia;
    } catch (error) {
      // R-290: only a Stage with new content depends on the context for its media (503);
      // otherwise the candidate-able superset, not cached.
      if (isNewContentStage(source.scenes)) throw new AttemptHoldUnavailable(error);
      return candidateAbleMediaPaths(source.scenes as never);
    }
  }
  if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
  // A Stage that is no package (no revision row) is cached as -1 until one appears.
  cache.set(stageId, { rev: source ? source.rev : -1, paths });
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
