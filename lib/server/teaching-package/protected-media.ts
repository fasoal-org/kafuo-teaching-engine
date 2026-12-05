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
 *
 * GTP remediation GT-02: "known new content" no longer means only this process's cache. A
 * new-content classification (here, or a learner read) leaves the durable marker beside the
 * Stage's media (`protected-stage-marker.ts`), so a cold load failure after a restart or an
 * eviction, and a version that cannot be resolved for new-content scenes, fail closed
 * (`ProtectedMediaUnknown`). An aliased path spelling is checked in its canonical form. A
 * Stage that is not marked keeps today's behaviour under every fault (DEC-04).
 *
 * GTP fix-plan V1.1 A3: the classification also keeps, per protected file, the held
 * activities whose scenes reference it (the route's release check, rule 3); a v3 link's
 * set is the SIGNING version's (`heldMediaOfVersion`, rule 4); stored references are
 * canonicalized like request paths; an empty set of a new-content Stage is never cached and
 * every entry is dropped on approval or a Stage relink (rule 6); a g5.v16 approval records
 * its classification in the `approved` review event (rule 7), which the v3 path reads first.
 */
import {
  withheldMediaByActivity,
  type HeldActivity,
} from '@/lib/server/teaching-package/attempt-release';
import {
  cachedStageReleaseContext,
  candidateAbleMediaPaths,
  isNewContentStage,
  stageHeldSet,
  type StageReleaseContext,
} from '@/lib/server/teaching-package/learner-attempt-hold';
import {
  isMarkedProtectedStage,
  markProtectedStage,
} from '@/lib/server/teaching-package/protected-stage-marker';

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
  /**
   * GTP remediation GT-02: the durable new-content marker (`protected-stage-marker.ts`):
   * `known` decides a cold load failure, `mark` records a new-content classification.
   */
  marker?: { known(stageId: string): Promise<boolean>; mark(stageId: string): Promise<void> };
}

const DISK_MARKER = { known: isMarkedProtectedStage, mark: markProtectedStage };

/**
 * GT-02: the Stage's documents carry new content but its version could not be resolved:
 * never "nothing protected".
 */
class NewContentVersionUnknown extends Error {
  constructor(cause: unknown) {
    super('the version of a new-content Stage could not be resolved');
    this.name = 'NewContentVersionUnknown';
    this.cause = cause;
  }
}

/**
 * `at: 0` marks a Stage known to carry new content whose set could not be computed: never
 * served from the cache, only remembered so a later load failure still fails closed.
 */
interface CacheEntry {
  at: number;
  newContent: boolean;
  paths: Set<string>;
  /** A3: the classification with its version (absent: no version, or no new content). */
  held?: HeldMediaClassification;
}
const cache = new Map<string, CacheEntry>();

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
  let versions: { rows: { id: string; tenant_id: string }[] };
  try {
    versions = await (
      await pool()
    ).query<{ id: string; tenant_id: string }>(
      `SELECT id, tenant_id FROM teaching_package_versions
        WHERE current_stage_id = $1 ORDER BY id LIMIT 1`,
      [stageId],
    );
  } catch (error) {
    throw new NewContentVersionUnknown(error);
  }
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

function remember(stageId: string, entry: CacheEntry) {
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
  return (await protectedMediaClassificationOfStage(stageId, deps)).paths;
}

/**
 * GTP fix-plan V1.1 A3: {@link protectedMediaOfStage} with its classification (the held
 * activities per file and the version they were read with, for the release check; absent
 * when the Stage is no version's current Stage or carries no new content).
 */
export async function protectedMediaClassificationOfStage(
  stageId: string,
  deps: ProtectedMediaDeps = {},
): Promise<{ paths: Set<string>; held?: HeldMediaClassification }> {
  const result = await classifyStage(stageId, deps);
  return result instanceof Set ? { paths: result } : result;
}

async function classifyStage(
  stageId: string,
  deps: ProtectedMediaDeps,
): Promise<Set<string> | { paths: Set<string>; held?: HeldMediaClassification }> {
  // Teaching packages live only in the server database: without one there is none to protect.
  if (!deps.load && !process.env.DATABASE_URL) return new Set();
  const now = (deps.now ?? Date.now)();
  const hit = cache.get(stageId);
  if (hit && hit.at > 0 && now - hit.at < TTL_MS) return { paths: hit.paths, held: hit.held };
  const knownNewContent = hit?.newContent === true;
  const marker = deps.marker ?? DISK_MARKER;
  let source: ProtectedStageSource | null;
  try {
    source = await (deps.load ?? defaultLoad)(stageId);
  } catch (error) {
    // Never cached. Unknown on a Stage known to carry new content (this process's cache, or
    // GT-02: the durable marker, which survives a restart or an eviction, or a version that
    // could not be resolved for new-content scenes); today's otherwise.
    if (error instanceof NewContentVersionUnknown) {
      await marker.mark(stageId);
      throw new ProtectedMediaUnknown(error);
    }
    if (knownNewContent || (await marker.known(stageId))) throw new ProtectedMediaUnknown(error);
    return new Set();
  }
  if (!source || source.scenes.length === 0 || !isNewContentStage(source.scenes)) {
    remember(stageId, { at: now, newContent: false, paths: new Set() });
    return new Set();
  }
  // GT-02: a later cold failure of this Stage fails closed.
  await marker.mark(stageId);
  let paths: Set<string>;
  let held: HeldMediaClassification | undefined;
  if (!source.version) {
    paths = new Set([...candidateAbleMediaPaths(source.scenes as never)].map(canonicalMediaPath));
  } else {
    try {
      const readContext =
        deps.context ??
        (async (versionId: string, tenantId: string) =>
          cachedStageReleaseContext(await pool(), versionId, tenantId));
      const context = await readContext(source.version.id, source.version.tenantId);
      held = classifyHeldMedia(source.scenes, context, source.stageSubjectCode, source.version);
      paths = held.paths;
    } catch (error) {
      remember(stageId, { at: 0, newContent: true, paths: new Set() });
      throw new ProtectedMediaUnknown(error);
    }
  }
  // GTP fix-plan V1.1 A3 rule 6: an EMPTY set of a new-content Stage is never cached (a
  // classification that found nothing is re-made on the next request); a non-empty one is,
  // until `invalidateProtectedMedia` (approval, Stage relink) or the TTL.
  remember(stageId, { at: paths.size > 0 ? now : 0, newContent: true, paths, held });
  return { paths, held };
}

/**
 * GTP fix-plan V1.1 A3: the held media of one classified version's Stage. `paths` is the
 * superset (every file a held scene references: a signed, admitted learner link is required,
 * `private, no-store`); A-review B1: `activitiesByPath` lists, per file, only the held
 * activities that actually withhold it (the release check's input). A superset file no
 * activity withholds is served to an admitted v2/v3 scope without a release read.
 */
export interface HeldMediaClassification {
  versionId: string;
  tenantId: string;
  subjectCode: string | null;
  paths: Set<string>;
  activitiesByPath: Map<string, HeldActivity[]>;
}

function classifyHeldMedia(
  scenes: unknown[],
  context: StageReleaseContext,
  stageSubjectCode: string | null,
  version: { id: string; tenantId: string },
): HeldMediaClassification {
  const set = stageHeldSet(scenes as never, context, stageSubjectCode);
  const activitiesByPath = new Map<string, HeldActivity[]>();
  // A-review B1: an activity gates only the files it actually withholds (not the kept
  // question narration, try cue or item image, nor a file another part of the Stage shows).
  const withheld = withheldMediaByActivity(scenes as never, set.held);
  for (const activity of set.held) {
    for (const file of withheld.get(activity.activityId) ?? []) {
      const key = canonicalMediaPath(file);
      const list = activitiesByPath.get(key) ?? [];
      list.push(activity);
      activitiesByPath.set(key, list);
    }
  }
  return {
    versionId: version.id,
    tenantId: version.tenantId,
    subjectCode: set.subjectCode,
    // A3 rule 4: a stored alias (`media//x`, `media/./x`) is the canonical file it names.
    paths: new Set([...set.protectedMedia].map(canonicalMediaPath)),
    activitiesByPath,
  };
}

/** `<stageId>/media//x` and `<stageId>/media/./x` are `<stageId>/media/x` (GT-02, A3). */
export function canonicalMediaPath(path: string): string {
  return path
    .split('/')
    .filter((segment) => segment !== '' && segment !== '.')
    .join('/');
}

/**
 * GTP fix-plan V1.1 A3 rule 7: the classification a g5.v16 approval records in its
 * `approved` review event (`data.attemptProtection`, an existing JSONB column: no migration).
 * Only what the media route needs: the protected files and, per file, the held activities
 * the release read takes.
 */
export interface RecordedAttemptProtection {
  v: 1;
  stageId: string;
  subjectCode: string | null;
  heldSceneIds: string[];
  protectedMedia: string[];
  activities: Array<{
    sceneId: string;
    activityId: string;
    activityClass: HeldActivity['activityClass'];
    attemptQuizSceneId?: string;
    files: string[];
  }>;
}

/**
 * Rule 7, at approval: the version's current-Stage classification, or `null` when the Stage
 * carries no new content or it cannot be computed (never blocks the approval: request-time
 * classification and rule 5 still apply).
 */
export async function attemptProtectionForApproval(
  version: { id: string; tenantId: string; currentStageId: string },
  deps: Pick<ProtectedMediaDeps, 'context'> & {
    loadStage?: (
      stageId: string,
    ) => Promise<{ scenes: unknown[]; stageSubjectCode: string | null } | null>;
  } = {},
): Promise<RecordedAttemptProtection | null> {
  try {
    const stage = await (deps.loadStage ?? defaultLoadStageDocument)(version.currentStageId);
    if (!stage || stage.scenes.length === 0 || !isNewContentStage(stage.scenes)) return null;
    const readContext =
      deps.context ??
      (async (id: string, tenant: string) => cachedStageReleaseContext(await pool(), id, tenant));
    const held = classifyHeldMedia(
      stage.scenes,
      await readContext(version.id, version.tenantId),
      stage.stageSubjectCode,
      version,
    );
    const byActivity = new Map<string, RecordedAttemptProtection['activities'][number]>();
    for (const [file, activities] of held.activitiesByPath) {
      for (const activity of activities) {
        const entry = byActivity.get(activity.activityId) ?? {
          sceneId: activity.sceneId,
          activityId: activity.activityId,
          activityClass: activity.activityClass,
          ...(activity.attemptQuizSceneId
            ? { attemptQuizSceneId: activity.attemptQuizSceneId }
            : {}),
          files: [],
        };
        entry.files.push(file);
        byActivity.set(activity.activityId, entry);
      }
    }
    return {
      v: 1,
      stageId: version.currentStageId,
      subjectCode: held.subjectCode,
      heldSceneIds: [...new Set([...byActivity.values()].map((a) => a.sceneId))],
      protectedMedia: [...held.paths].sort(),
      activities: [...byActivity.values()],
    };
  } catch {
    return null;
  }
}

function fromRecorded(
  recorded: RecordedAttemptProtection,
  version: { id: string; tenantId: string },
): HeldMediaClassification {
  const activitiesByPath = new Map<string, HeldActivity[]>();
  for (const entry of recorded.activities) {
    // The release read and `releasedActivityIds` use only these fields.
    const activity = {
      sceneId: entry.sceneId,
      activityId: entry.activityId,
      activityClass: entry.activityClass,
      ...(entry.attemptQuizSceneId ? { attemptQuizSceneId: entry.attemptQuizSceneId } : {}),
    } as HeldActivity;
    for (const file of entry.files) {
      const list = activitiesByPath.get(file) ?? [];
      list.push(activity);
      activitiesByPath.set(file, list);
    }
  }
  return {
    versionId: version.id,
    tenantId: version.tenantId,
    subjectCode: recorded.subjectCode,
    paths: new Set(recorded.protectedMedia),
    activitiesByPath,
  };
}

function isRecordedAttemptProtection(value: unknown): value is RecordedAttemptProtection {
  const v = value as Partial<RecordedAttemptProtection> | null;
  return (
    !!v &&
    typeof v === 'object' &&
    v.v === 1 &&
    Array.isArray(v.protectedMedia) &&
    Array.isArray(v.activities)
  );
}

/** Rule 7: the classification recorded by the version's approval, or `null` (none recorded). */
async function defaultReadRecorded(
  versionId: string,
  tenantId: string,
): Promise<RecordedAttemptProtection | null> {
  const result = await (
    await pool()
  ).query<{ data: unknown }>(
    `SELECT e.data FROM teaching_package_review_events e
       JOIN teaching_package_versions v ON v.id = e.version_id
      WHERE e.version_id = $1 AND v.tenant_id = $2 AND e.event_type = 'approved'
      ORDER BY e.created_at DESC LIMIT 1`,
    [versionId, tenantId],
  );
  const data = result.rows[0]?.data as { attemptProtection?: unknown } | null | undefined;
  return isRecordedAttemptProtection(data?.attemptProtection) ? data.attemptProtection : null;
}

const versionCache = new Map<string, { at: number; value: HeldMediaClassification }>();

/**
 * GTP fix-plan V1.1 A3 rule 4: the held media of the SIGNING version (a v3 link's `vid`),
 * read in the link's own tenant: its current Stage's held set, so a predecessor Stage's file
 * a held scene of this version references is protected too. A classification recorded by the
 * version's approval (rule 7) is used first. Pinned or no new content: an empty
 * classification. Throws `ProtectedMediaUnknown` when it cannot be computed (a v3 link is
 * only ever issued on a new-content Stage: the caller refuses). An empty set is not cached
 * (rule 6).
 */
export async function heldMediaOfVersion(
  versionId: string,
  tenantId: string,
  deps: ProtectedMediaDeps & {
    loadVersionStage?: (
      versionId: string,
      tenantId: string,
    ) => Promise<{ scenes: unknown[]; stageSubjectCode: string | null } | null>;
    readRecorded?: (
      versionId: string,
      tenantId: string,
    ) => Promise<RecordedAttemptProtection | null>;
  } = {},
): Promise<HeldMediaClassification> {
  const now = (deps.now ?? Date.now)();
  const key = `${tenantId}\u0000${versionId}`;
  const hit = versionCache.get(key);
  if (hit && now - hit.at < TTL_MS) return hit.value;
  const empty: HeldMediaClassification = {
    versionId,
    tenantId,
    subjectCode: null,
    paths: new Set(),
    activitiesByPath: new Map(),
  };
  let value: HeldMediaClassification;
  try {
    const recorded = await (deps.readRecorded ?? defaultReadRecorded)(versionId, tenantId);
    if (recorded) {
      value = fromRecorded(recorded, { id: versionId, tenantId });
      if (value.paths.size > 0) rememberVersion(key, now, value);
      return value;
    }
    const stage = await (deps.loadVersionStage ?? defaultLoadVersionStage)(versionId, tenantId);
    if (!stage) throw new Error('no such version in this tenant');
    if (stage.scenes.length === 0 || !isNewContentStage(stage.scenes)) return empty;
    const readContext =
      deps.context ??
      (async (id: string, tenant: string) => cachedStageReleaseContext(await pool(), id, tenant));
    value = classifyHeldMedia(
      stage.scenes,
      await readContext(versionId, tenantId),
      stage.stageSubjectCode,
      { id: versionId, tenantId },
    );
  } catch (error) {
    throw new ProtectedMediaUnknown(error);
  }
  if (value.paths.size > 0) rememberVersion(key, now, value);
  return value;
}

function rememberVersion(key: string, now: number, value: HeldMediaClassification) {
  if (!versionCache.has(key) && versionCache.size >= MAX_ENTRIES) {
    versionCache.delete(versionCache.keys().next().value as string);
  }
  versionCache.set(key, { at: now, value });
}

async function defaultLoadVersionStage(
  versionId: string,
  tenantId: string,
): Promise<{ scenes: unknown[]; stageSubjectCode: string | null } | null> {
  const { readVersion } = await import('@/lib/persistence/teaching-package');
  const version = await readVersion(await pool(), versionId, { tenantId });
  if (!version?.currentStageId) return null;
  return defaultLoadStageDocument(version.currentStageId);
}

async function defaultLoadStageDocument(
  stageId: string,
): Promise<{ scenes: unknown[]; stageSubjectCode: string | null } | null> {
  const { getOwnerScopedDocumentStore } =
    await import('@/lib/server/agent-runtime/owner-scoped-documents');
  const { TEACHING_PACKAGE_STAGE_OWNER } = await import('@/lib/server/teaching-package/owner');
  const store = await getOwnerScopedDocumentStore(TEACHING_PACKAGE_STAGE_OWNER);
  const document = (await store.loadDocument(stageId)) as {
    stage?: { subjectCode?: unknown };
    scenes?: unknown[];
  } | null;
  if (!document) return null;
  return {
    scenes: document.scenes ?? [],
    stageSubjectCode:
      typeof document.stage?.subjectCode === 'string' ? document.stage.subjectCode : null,
  };
}

/**
 * GTP fix-plan V1.1 A3 rule 6: drop every cached classification, synchronously. Called when a
 * version is approved or its Stage changes (`lifecycle.ts`), so the next media request
 * classifies again instead of serving a stale set for up to the TTL.
 */
export function invalidateProtectedMedia(): void {
  cache.clear();
  versionCache.clear();
}

/** Test seam. */
export function clearProtectedMediaCache(): void {
  invalidateProtectedMedia();
}

export function isProtectedMediaPath(
  paths: ReadonlySet<string>,
  classroomId: string,
  segments: readonly string[],
): boolean {
  // GT-02: an aliased spelling (`media//x`, `media/./x`) reaches the same file on disk, so it
  // is checked in its canonical form. (`..` is refused by the route before this.)
  return paths.has(mediaFileKey(classroomId, segments));
}

/** The canonical `<stageId>/<media|audio>/<file>` key of a request (GT-02, A3). */
export function mediaFileKey(classroomId: string, segments: readonly string[]): string {
  return canonicalMediaPath(`${classroomId}/${segments.join('/')}`);
}
