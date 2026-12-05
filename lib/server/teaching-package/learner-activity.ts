/**
 * GTP DG5-WP4 T3: server-side evaluation of an in-slide `activity` response against the
 * TRUSTED stored scene of the exact version the caller names (the learner's client never
 * holds the key: `sanitizeLearnerDelivery` strips it). Service-to-service only, like
 * `learner-quiz.ts`: the Kafuo Backend authorizes the student, their session and its
 * pinned version, then forwards identifiers and the response.
 *
 * - The verdict comes from `evaluateActivityResponse` (the shared evaluator for numeric,
 *   math-expression and true/false keys). `ack` activities are acknowledged; `graded`
 *   activities stay `pending_review` (no approved grader). Never a fabricated grade.
 * - Answer protection: an activity inside a scene the attempt-boundary detector treats as
 *   a candidate (it may be held, DG1-WP3) is refused as `ACTIVITY_NOT_FOUND`, whatever the
 *   caller asks: such a scene is never delivered with its activities (the held projection
 *   strips them), so a request for it cannot come from what the learner saw.
 * - `reveal` (the backend's product policy, as for quizzes) adds the help explanation once
 *   the response is in. Never the key itself.
 * - Evidence class: `formative`, always.
 */
import type { Queryable } from '@openmaic/storage/document/pg';
import type { ActivityAction } from '@openmaic/dsl';

import { readVersion } from '@/lib/persistence/teaching-package';
import { isActivityAction } from '@/lib/delivery/interactive-compatibility';
import {
  evaluateActivityResponse,
  type ActivityEvaluationResult,
} from '@/lib/interaction/activity';
import { getOwnerScopedDocumentStore } from '@/lib/server/agent-runtime/owner-scoped-documents';
import {
  detectSceneAttemptBoundary,
  type BoundaryDetectorContext,
  type BoundarySceneInput,
} from '@/lib/server/teaching-package/attempt-boundary';
import { readStageReleaseContext } from '@/lib/server/teaching-package/learner-attempt-hold';
import { LEARNER_HANDOFF_STATUSES } from '@/lib/server/teaching-package/editor-grant';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';

export const MAX_ACTIVITY_RESPONSE_CHARS = 2_000;

export interface LearnerActivityGradeRequest {
  versionId: string;
  tenantId: string;
  sceneId: string;
  activityId: string;
  /** The learner's response; `null` only for an ack-free blank (graded as unanswered). */
  response: string | null;
  reveal: boolean;
}

export interface LearnerActivityGrade extends ActivityEvaluationResult {
  versionId: string;
  stageId: string;
  sceneId: string;
  activityId: string;
  pattern: string;
  /** Present only with `reveal`, once a response exists. */
  explanation?: string;
}

/** Validates the untrusted response. */
export function parseActivityResponse(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || value.length > MAX_ACTIVITY_RESPONSE_CHARS) {
    throw new TeachingPackageError('INVALID_REQUEST', 'response must be a short string');
  }
  return value;
}

/**
 * Pure: grade one response against the scenes of a stored Stage. Exported for tests.
 * Throws `ACTIVITY_NOT_FOUND` for an unknown id or a scene that may be held.
 */
export function gradeActivityInScenes(
  scenes: readonly BoundarySceneInput[],
  sceneId: string,
  activityId: string,
  response: string | null,
  reveal: boolean,
  /** The same detector context the delivery hold reads (book map, units, guide answers). */
  detectorContext: BoundaryDetectorContext = {},
): { result: ActivityEvaluationResult; activity: ActivityAction; explanation?: string } {
  const index = scenes.findIndex((scene) => scene.id === sceneId);
  const scene = index >= 0 ? scenes[index] : undefined;
  const activity = ((scene?.actions ?? []) as readonly unknown[]).find(
    (action) => isActivityAction(action) && action.id === activityId,
  ) as ActivityAction | undefined;
  if (!scene || !activity) {
    throw new TeachingPackageError('ACTIVITY_NOT_FOUND', 'no such activity in this scene');
  }
  const detection = detectSceneAttemptBoundary(scenes, index, detectorContext);
  if (detection.boundaryClass !== 'not-applicable') {
    throw new TeachingPackageError('ACTIVITY_NOT_FOUND', 'no such activity in this scene');
  }
  const result = evaluateActivityResponse(activity, response);
  const explanation = activity.help?.explanation?.trim();
  return {
    result,
    activity,
    ...(reveal && result.status !== 'unanswered' && explanation ? { explanation } : {}),
  };
}

/** Grades against the stored Stage of EXACTLY `versionId` in `tenantId` (learner-servable). */
export async function gradeLearnerActivity(
  pool: Queryable,
  request: LearnerActivityGradeRequest,
): Promise<LearnerActivityGrade> {
  const version = await readVersion(pool, request.versionId, { tenantId: request.tenantId });
  if (!version) {
    throw new TeachingPackageError('NOT_FOUND', `teaching package ${request.versionId} not found`);
  }
  if (!(LEARNER_HANDOFF_STATUSES as readonly string[]).includes(version.status)) {
    throw new TeachingPackageError(
      'TEACHING_PACKAGE_NOT_APPROVED',
      `a ${version.status} version cannot be graded for a learner`,
    );
  }
  const store = await getOwnerScopedDocumentStore(TEACHING_PACKAGE_STAGE_OWNER);
  const document = await store.loadDocument(version.currentStageId);
  if (!document) {
    throw new TeachingPackageError('STAGE_NOT_LIVE', 'the pinned version’s stage is not live');
  }
  // The hold's own context (one read per grade), so a scene the delivery holds is refused
  // here too — not only the scenes a context-free detection would catch.
  const context = await readStageReleaseContext(pool, version.id, request.tenantId);
  const graded = gradeActivityInScenes(
    document.scenes as unknown as BoundarySceneInput[],
    request.sceneId,
    request.activityId,
    request.response,
    request.reveal,
    context.detector,
  );
  return {
    versionId: version.id,
    stageId: version.currentStageId,
    sceneId: request.sceneId,
    activityId: request.activityId,
    pattern: graded.activity.pattern,
    ...graded.result,
    ...(graded.explanation ? { explanation: graded.explanation } : {}),
  };
}
