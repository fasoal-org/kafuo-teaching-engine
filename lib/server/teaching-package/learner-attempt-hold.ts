/**
 * GTP DG1-WP3 T6 (D5): the learner read's withholding step, before the quiz-key strip, the
 * compliance overlay and media signing of `withLearnerDelivery` (persistence route), the
 * gated per-scene read, and both Help paths. Design note §2.2–§2.3.
 *
 * Review fixes (5 Dec 2026):
 * - **M1: one held set everywhere.** `stageHeldSet` is the only computation: the union of the
 *   structural and the book-map detection (`resolveHeldSet`). The book-map context is read
 *   for every read (cached per version), legacy clients included. A failed context read
 *   **fails closed** (`AttemptHoldUnavailable` → 503, retryable), never a structural
 *   fallback that could deliver a context-only check whole.
 * - **M3:** only activities with an approved release event are held; the others keep
 *   today's delivery for every client, logged per delivery (`attempt_release.no_release_event`).
 * - **Condition 2:** a Stage with new content (boundary markers, the DG4/DG5 actions, the
 *   DG5 typed question types) is withheld from a client without the capability too.
 * - A client with `attempt_release_v1` gets every held, unreleased activity withheld. The
 *   release state comes only from the backend (`POST /activity-releases`, `studentRef`
 *   mandatory); any failure, or a grant without the student block, reads as held.
 * - A client without it keeps today's delivery for existing packages (DEC-04 i), logged
 *   per delivery (`attempt_release.legacy_delivery`: version, held count; no student data).
 */
import { createLogger } from '@/lib/logger';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import { carriesDevelopmentVisualActions } from '@/lib/delivery/visual-action-compatibility';
import { isTypedQuestionType } from '@/lib/delivery/interactive-compatibility';
import type { Queryable } from '@openmaic/storage/document/pg';
import {
  detectAttemptBoundaries,
  expectedAnswersFromTeacherGuide,
  type BoundaryBookUnit,
  type BoundaryDetectorContext,
  type BoundarySceneInput,
} from '@/lib/server/teaching-package/attempt-boundary';
import {
  carriesGeneratedBoundaries,
  heldSceneMediaPaths,
  releasedActivityIds,
  resolveHeldSet,
  withholdStageScenes,
  type HeldActivity,
} from '@/lib/server/teaching-package/attempt-release';
import type { LearnerAccessScope } from '@/lib/server/tutor/learner-access';
import type {
  ActivityReleaseEntry,
  ActivityReleasesRequest,
} from '@/lib/server/tutor/kafuo-integration-client';

const log = createLogger('AttemptRelease');

type SceneLike = BoundarySceneInput & Record<string, unknown>;

export interface StageReleaseContext {
  detector: BoundaryDetectorContext;
  subjectCode: string | null;
  unitTexts: Map<string, string>;
}

/** Review M1: the context could not be read; the caller answers 503 (retryable). */
export class AttemptHoldUnavailable extends Error {
  constructor(cause?: unknown) {
    super('the attempt hold context could not be read');
    this.name = 'AttemptHoldUnavailable';
    if (cause !== undefined) this.cause = cause;
  }
}

export interface LearnerAttemptHoldDeps {
  /** Reads the retained book map, guide and unit texts (`readStageReleaseContext`). */
  context?: (versionId: string, tenantId: string) => Promise<StageReleaseContext>;
  /** The backend release read; `null` when the integration is not configured. */
  releases?: ((request: ActivityReleasesRequest) => Promise<ActivityReleaseEntry[]>) | null;
  /** The whole Stage, for a per-scene read (detection needs the neighbours). */
  loadScenes?: (stageId: string) => Promise<SceneLike[] | null>;
}

export interface LearnerAttemptHoldInput {
  body: unknown;
  stageId: string;
  versionId: string;
  tenantId: string;
  scope: LearnerAccessScope | null;
  capable: boolean;
  /** The Stage's own subject (`stage.subjectCode`), when the retained run has none. */
  stageSubjectCode?: string | null;
  /**
   * Help (review M4): withhold held activities whatever the client declares. A context
   * failure still fails closed for it (Help grounding is not "today's delivery").
   */
  withholdForAll?: boolean;
}

/**
 * Every file of every candidate-able slide (a `worked_example` or a structural candidate):
 * the fail-closed superset when no book-map context can be read (media route, legacy read).
 */
export function candidateAbleMediaPaths(scenes: readonly SceneLike[]): Set<string> {
  return heldSceneMediaPaths(
    scenes,
    candidateAbleSceneIds(scenes).map((sceneId) => ({ sceneId }) as HeldActivity),
  );
}

function candidateAbleCount(scenes: readonly SceneLike[]): number {
  return candidateAbleSceneIds(scenes).length;
}

function candidateAbleSceneIds(scenes: readonly SceneLike[]): string[] {
  const ids = new Set(
    detectAttemptBoundaries(scenes, {})
      .filter((detection) => detection.candidate !== 'none')
      .map((detection) => detection.sceneId),
  );
  for (const scene of scenes) {
    const role = (scene.content as { contentRole?: unknown } | null | undefined)?.contentRole;
    if (role === 'worked_example') ids.add(scene.id);
  }
  return [...ids];
}

export interface LearnerAttemptHoldResult {
  body: unknown;
  /** `<stageId>/<media|audio>/<file>` the held scenes reference (for signing). */
  protectedMedia: Set<string>;
  heldSceneIds: string[];
  /**
   * A candidate-able slide (a `worked_example` or a structural candidate) references media
   * stored under ANOTHER Stage id: the media route protects such files without a context
   * (`protected-media.ts`), so the caller signs the links.
   */
  foreignCandidateMedia?: boolean;
}

/** See `LearnerAttemptHoldResult.foreignCandidateMedia`. */
export function referencesForeignCandidateMedia(
  scenes: readonly SceneLike[],
  stageId: string,
): boolean {
  const structural = new Set(
    detectAttemptBoundaries(scenes, {})
      .filter((d) => d.candidate !== 'none')
      .map((d) => d.sceneId),
  );
  return scenes.some((scene) => {
    const role = (scene.content as { contentRole?: unknown } | null | undefined)?.contentRole;
    if (role !== 'worked_example' && !structural.has(scene.id)) return false;
    const text = JSON.stringify({ actions: scene.actions, content: scene.content });
    for (const match of text.matchAll(/\/api\/classroom-media\/([A-Za-z0-9_-]+)\//g)) {
      if (match[1] !== stageId) return true;
    }
    return false;
  });
}

export interface StageHeldSet {
  held: HeldActivity[];
  ungated: HeldActivity[];
  newContent: boolean;
  protectedMedia: Set<string>;
  subjectCode: string | null;
  unitTexts: Map<string, string>;
}

/** The retained run's book map, guide answers and unit texts for a version (read-only). */
export async function readStageReleaseContext(
  pool: Queryable,
  versionId: string,
  tenantId: string,
): Promise<StageReleaseContext> {
  const { readRetainedVersionContext, readAllContentUnitsForVersion } =
    await import('@/lib/persistence/teaching-package');
  const retained = await readRetainedVersionContext(pool, versionId, { tenantId });
  const snapshot = (retained?.inputSnapshot ?? {}) as unknown as {
    bookStructure?: { units?: Array<{ contentUnitId: string | number; element: string | null }> };
    teacherGuide?: { items?: [] } | null;
    subjectCode?: string | null;
  };
  const units = await readAllContentUnitsForVersion(pool, versionId, { tenantId });
  const unitTexts = new Map(
    (units.lineageStatus === 'unavailable' ? [] : units.units).map(
      (unit) => [String(unit.unitId), unit.normalizedText ?? ''] as const,
    ),
  );
  const book: BoundaryBookUnit[] | undefined = snapshot.bookStructure?.units?.map((unit) => ({
    contentUnitId: String(unit.contentUnitId),
    element: unit.element ?? null,
    text: unitTexts.get(String(unit.contentUnitId)) ?? null,
  }));
  return {
    detector: {
      ...(book && book.length > 0 ? { units: book } : {}),
      expectedAnswers: expectedAnswersFromTeacherGuide(snapshot.teacherGuide ?? null),
    },
    subjectCode: snapshot.subjectCode ?? null,
    unitTexts,
  };
}

const CONTEXT_TTL_MS = 5 * 60_000;
const contextCache = new Map<string, { at: number; value: StageReleaseContext }>();

/**
 * `readStageReleaseContext`, cached per (tenant, version): a version's retained run never
 * changes. A failure is never cached.
 */
export async function cachedStageReleaseContext(
  pool: Queryable,
  versionId: string,
  tenantId: string,
  now: number = Date.now(),
): Promise<StageReleaseContext> {
  const key = `${tenantId}\u0000${versionId}`;
  const hit = contextCache.get(key);
  if (hit && now - hit.at < CONTEXT_TTL_MS) return hit.value;
  const value = await readStageReleaseContext(pool, versionId, tenantId);
  if (contextCache.size >= 256) contextCache.delete(contextCache.keys().next().value as string);
  contextCache.set(key, { at: now, value });
  return value;
}

/** Test seam. */
export function clearStageReleaseContextCache(): void {
  contextCache.clear();
}

/**
 * Condition 2: content only a development version generates is new. Boundary markers, the
 * DG4 visual additions, the DG5 `pause` / `activity` actions, and (review M1) the DG5 typed
 * question types (`numeric`, `math_expression`, `true_false`).
 */
export function isNewContentStage(scenes: readonly unknown[]): boolean {
  if (carriesGeneratedBoundaries(scenes as never) || carriesDevelopmentVisualActions(scenes)) {
    return true;
  }
  return scenes.some((scene) => {
    if (!scene || typeof scene !== 'object') return false;
    const { actions, content } = scene as { actions?: unknown; content?: unknown };
    if (
      Array.isArray(actions) &&
      actions.some((action) => {
        const type = (action as { type?: unknown } | null)?.type;
        return type === 'pause' || type === 'activity';
      })
    ) {
      return true;
    }
    const questions = (content as { questions?: unknown } | null)?.questions;
    return (
      Array.isArray(questions) &&
      questions.some((question) =>
        isTypedQuestionType((question as { type?: unknown } | null)?.type),
      )
    );
  });
}

/** Review M1: THE held set of a Stage (union detection, approved events only). */
export function stageHeldSet(
  scenes: readonly SceneLike[],
  context: StageReleaseContext,
  stageSubjectCode?: string | null,
): StageHeldSet {
  const subjectCode = context.subjectCode ?? stageSubjectCode ?? null;
  const { held, ungated } = resolveHeldSet(
    {
      structural: detectAttemptBoundaries(scenes, {}),
      context: detectAttemptBoundaries(scenes, context.detector),
    },
    subjectCode,
  );
  return {
    held,
    ungated,
    newContent: isNewContentStage(scenes),
    protectedMedia: heldSceneMediaPaths(scenes, held),
    subjectCode,
    unitTexts: context.unitTexts,
  };
}

function scenesOf(body: unknown): SceneLike[] | null {
  if (body && typeof body === 'object' && Array.isArray((body as { scenes?: unknown }).scenes)) {
    return (body as { scenes: SceneLike[] }).scenes;
  }
  return null;
}

function isScene(body: unknown): body is SceneLike {
  return (
    !!body &&
    typeof body === 'object' &&
    typeof (body as { id?: unknown }).id === 'string' &&
    Array.isArray((body as { actions?: unknown }).actions)
  );
}

async function releasedFor(
  held: readonly HeldActivity[],
  input: LearnerAttemptHoldInput,
  deps: LearnerAttemptHoldDeps,
  subjectCode: string | null,
): Promise<Set<string>> {
  if (held.length === 0 || !input.scope || !deps.releases) return new Set();
  try {
    const entries = await deps.releases({
      tenantId: input.scope.tenantId,
      learningItemId: input.scope.learningItemId,
      versionId: input.versionId,
      studentRef: input.scope.studentRef,
      activities: held.map((activity) => ({
        sceneId: activity.sceneId,
        activityId: activity.activityId,
        activityClass: activity.activityClass,
        ...(activity.attemptQuizSceneId ? { attemptQuizSceneId: activity.attemptQuizSceneId } : {}),
      })),
    });
    return releasedActivityIds(held, entries, subjectCode);
  } catch (error) {
    log.warn(
      JSON.stringify({
        event: 'attempt_release.read_failed',
        versionId: input.versionId,
        held: held.length,
        error: error instanceof Error ? error.name : 'unknown',
      }),
    );
    return new Set();
  }
}

/**
 * Review M4: the Help grounding view of a scene, for BOTH Help paths (`help-service.ts`,
 * `legacy-help-service.ts` → `readVersionScene`), whatever the request declares: a held,
 * unreleased activity is withheld (the release read uses the student when there is one;
 * without one, or on any failure, it stays held). A Stage that holds nothing, or only
 * activities with no approved event, grounds on the stored scene as before.
 */
export function helpSceneHold(options: {
  stageId: string;
  versionId: string;
  tenantId: string;
  scope: () => Promise<LearnerAccessScope | null>;
  deps: Pick<LearnerAttemptHoldDeps, 'context' | 'releases'>;
}): <S extends SceneLike>(scenes: readonly S[], scene: S) => Promise<S> {
  return async (scenes, scene) => {
    const scope = await options.scope().catch(() => null);
    try {
      const result = await applyLearnerAttemptHold(
        {
          body: scene,
          stageId: options.stageId,
          versionId: options.versionId,
          tenantId: options.tenantId,
          scope,
          // Help is no client delivery: it withholds for every request (M4), and fails
          // closed only where the context matters (R-290).
          capable: false,
          withholdForAll: true,
        },
        { ...options.deps, loadScenes: async () => scenes as unknown as SceneLike[] },
      );
      return result.body as typeof scene;
    } catch (error) {
      // Fail closed: no grounding on a scene whose held set cannot be computed.
      if (error instanceof AttemptHoldUnavailable) {
        throw new TeachingPackageError(
          'SCENE_RUNTIME_UNAVAILABLE',
          'the scene cannot be read right now; retry',
        );
      }
      throw error;
    }
  };
}

/** D5: withhold the held activities of a learner read (whole document or one scene). */
export async function applyLearnerAttemptHold(
  input: LearnerAttemptHoldInput,
  deps: LearnerAttemptHoldDeps,
): Promise<LearnerAttemptHoldResult> {
  const unchanged = { body: input.body, protectedMedia: new Set<string>(), heldSceneIds: [] };
  const documentScenes = scenesOf(input.body);
  const single = documentScenes ? null : isScene(input.body) ? input.body : null;
  if (!documentScenes && !single) return unchanged;
  const scenes =
    documentScenes ?? (deps.loadScenes ? await deps.loadScenes(input.stageId) : null) ?? [];
  if (scenes.length === 0) {
    // A per-scene read whose Stage cannot be loaded: fail closed (review M1).
    if (single) throw new AttemptHoldUnavailable();
    return unchanged;
  }
  const foreignCandidateMedia = referencesForeignCandidateMedia(scenes, input.stageId);
  const unchangedSigned = { ...unchanged, foreignCandidateMedia };
  // Review M1: every client, the same context-based detection. A context failure fails
  // closed (503) only where the context changes the outcome (R-290): a capable client, a
  // Help view, or a Stage with new content. A legacy read of a Stage without new content
  // gets today's delivery whatever the held set says (DEC-04 i), so it is served as today,
  // with every candidate-able slide's links signed (the media route may protect them).
  // Help: only when the Stage may hold something (a candidate-able slide) or is new.
  const contextMatters =
    input.capable ||
    isNewContentStage(scenes) ||
    (input.withholdForAll === true && candidateAbleCount(scenes) > 0);
  let context: StageReleaseContext;
  try {
    if (!deps.context) throw new Error('no context reader');
    context = await deps.context(input.versionId, input.tenantId);
  } catch (error) {
    if (contextMatters) throw new AttemptHoldUnavailable(error);
    log.warn(
      JSON.stringify({
        event: 'attempt_release.context_unavailable_legacy',
        versionId: input.versionId,
      }),
    );
    return {
      body: input.body,
      protectedMedia: candidateAbleMediaPaths(scenes),
      heldSceneIds: [],
      foreignCandidateMedia,
    };
  }
  const set = stageHeldSet(scenes, context, input.stageSubjectCode ?? null);
  if (set.ungated.length > 0) {
    // Review M3: no approved release event → never held; the gap is logged per delivery.
    log.info(
      JSON.stringify({
        event: 'attempt_release.no_release_event',
        versionId: input.versionId,
        activities: set.ungated.length,
      }),
    );
  }
  if (set.held.length === 0) return unchangedSigned;
  if (!input.capable && !input.withholdForAll && !set.newContent) {
    // DEC-04 (i): existing packages keep today's delivery for this client; gap logged.
    log.info(
      JSON.stringify({
        event: 'attempt_release.legacy_delivery',
        versionId: input.versionId,
        heldScenes: set.held.length,
      }),
    );
    return {
      body: input.body,
      protectedMedia: set.protectedMedia,
      heldSceneIds: [],
      foreignCandidateMedia,
    };
  }
  const released =
    input.capable || input.withholdForAll
      ? await releasedFor(set.held, input, deps, set.subjectCode)
      : new Set<string>();
  const withheld = withholdStageScenes(scenes, set.held, {
    released,
    subjectCode: set.subjectCode,
    unitTexts: set.unitTexts,
  });
  if (documentScenes) {
    return {
      body: { ...(input.body as Record<string, unknown>), scenes: withheld.scenes },
      protectedMedia: set.protectedMedia,
      heldSceneIds: withheld.heldSceneIds,
      foreignCandidateMedia,
    };
  }
  // The gated per-scene read: the full scene once released, else its withheld form.
  const index = scenes.findIndex((scene) => scene.id === single!.id);
  const body =
    index >= 0 && withheld.heldSceneIds.includes(single!.id) ? withheld.scenes[index] : single;
  return {
    body,
    protectedMedia: set.protectedMedia,
    heldSceneIds: withheld.heldSceneIds,
    foreignCandidateMedia,
  };
}
