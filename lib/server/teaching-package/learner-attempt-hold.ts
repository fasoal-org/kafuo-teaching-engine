/**
 * GTP DG1-WP3 T6 (D5): the learner read's withholding step, between the quiz-key strip and
 * the compliance overlay / media signing of `withLearnerDelivery` (persistence route), and
 * the gated per-scene read. Design note §2.2–§2.3.
 *
 * - A client that declares `attempt_release_v1` gets every held, unreleased activity
 *   withheld (`attempt-release.ts`). The release state comes only from the backend
 *   (`POST /activity-releases` on the signed channel, `studentRef` mandatory); any failure,
 *   or a grant without the student block, reads as held (fail closed).
 * - A client without it keeps today's delivery for existing packages (DEC-04 i). The gap is
 *   logged per delivery (`attempt_release.legacy_delivery`: version, held count; no
 *   student data). Content generated with boundary markers (development version, new
 *   protected content) is withheld from it anyway (condition 2).
 * - `protectedMedia` names the files a held scene withholds, so the caller signs learner
 *   links when there are any, even without `ACCESS_CODE` (the media route then requires a
 *   valid signature for them, D6 c).
 */
import { createLogger } from '@/lib/logger';
import { carriesDevelopmentVisualActions } from '@/lib/delivery/visual-action-compatibility';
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
  heldActivitiesOf,
  heldSceneMediaPaths,
  releasedActivityIds,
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
}

export interface LearnerAttemptHoldResult {
  body: unknown;
  /** `<stageId>/<media|audio>/<file>` the held scenes withhold (for signing). */
  protectedMedia: Set<string>;
  heldSceneIds: string[];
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
  if (scenes.length === 0) return unchanged;
  // A client without the capability only needs the structural view (logging, signing and
  // the condition-2 check): no database read is added to its delivery.
  const context =
    input.capable && deps.context
      ? await deps.context(input.versionId, input.tenantId).catch(() => null)
      : null;
  const detections = detectAttemptBoundaries(scenes, context?.detector ?? {});
  const held = heldActivitiesOf(detections);
  if (held.length === 0) return unchanged;
  const subjectCode = context?.subjectCode ?? null;
  // Every file a held scene references: links are signed whenever there is one, because
  // the media route asks a signature for them (its own superset, `protected-media.ts`).
  const allMedia = heldSceneMediaPaths(scenes, held);
  // Condition 2: new content is withheld from a client without the capability. Only a
  // development version generates boundary markers or the DG4 visual additions
  // (`annotate`, `reveal`, `target`, `anchor`), so either one marks the Stage as new.
  const generated = carriesGeneratedBoundaries(scenes) || carriesDevelopmentVisualActions(scenes);
  if (!input.capable && !generated) {
    // DEC-04 (i): existing packages keep today's delivery for this client; gap logged.
    log.info(
      JSON.stringify({
        event: 'attempt_release.legacy_delivery',
        versionId: input.versionId,
        heldScenes: held.length,
      }),
    );
    return { body: input.body, protectedMedia: allMedia, heldSceneIds: [] };
  }
  const released = input.capable
    ? await releasedFor(held, input, deps, subjectCode)
    : new Set<string>();
  const withheld = withholdStageScenes(scenes, held, {
    released,
    subjectCode,
    unitTexts: context?.unitTexts ?? new Map(),
  });
  if (documentScenes) {
    return {
      body: { ...(input.body as Record<string, unknown>), scenes: withheld.scenes },
      protectedMedia: allMedia,
      heldSceneIds: withheld.heldSceneIds,
    };
  }
  // The gated per-scene read: the full scene once released, else its withheld form.
  const index = scenes.findIndex((scene) => scene.id === single!.id);
  const body =
    index >= 0 && withheld.heldSceneIds.includes(single!.id) ? withheld.scenes[index] : single;
  return { body, protectedMedia: allMedia, heldSceneIds: withheld.heldSceneIds };
}
