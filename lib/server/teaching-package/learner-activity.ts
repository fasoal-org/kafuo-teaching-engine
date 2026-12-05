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
import { activityKeyAuthority } from '@/lib/server/teaching-package/activity-key-authority';
import {
  readStageReleaseContext,
  type StageReleaseContext,
} from '@/lib/server/teaching-package/learner-attempt-hold';
import {
  guideAnswerContextOf,
  guideAnswerGuardFor,
} from '@/lib/server/teaching-package/guide-answer-context';
import type { SceneOutline } from '@/lib/types/generation';
import type { KafuoTeacherGuideAnswer } from '@/lib/types/teaching-package';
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

/** Longest text of a {@link ActivityGradingContext} value (characters). */
export const MAX_GRADING_CONTEXT_CHARS = 4_000;

/**
 * GTP DG5 T3 (R-265, D-3): what the Kafuo Backend's short-answer grader needs for a
 * `graded` free-text response kept `pending_review`. SERVICE-ONLY: it answers the backend
 * (C1, service key), which grades and stores the verdict and never returns or stores the
 * model answer. Never on an `ack` or `deterministic` activity.
 */
export interface ActivityGradingContext {
  kind: 'activity_open';
  questionText: string;
  modelAnswer: string;
}

export interface LearnerActivityGrade extends ActivityEvaluationResult {
  versionId: string;
  stageId: string;
  sceneId: string;
  activityId: string;
  pattern: string;
  /**
   * GTP DG5 (C1, additive): the activity's evaluation (`ack` | `deterministic` | `graded`),
   * always present. The backend counts `ack` as 0/0.
   */
  evaluation: ActivityAction['evaluation'];
  /** Present only with `reveal`, once a response exists. */
  explanation?: string;
  /** GTP DG5 T3: only for `graded` + `pending_review` with a model answer (service-only). */
  gradingContext?: ActivityGradingContext;
}

const capped = (value: string): string => value.slice(0, MAX_GRADING_CONTEXT_CHARS);

/**
 * GTP DG5 T3: the grading context of a `graded` activity whose response is kept
 * `pending_review`: its prompt and its model answer (the help explanation, else the first
 * accepted text of a key), each capped. `undefined` without a model answer, and for every
 * other evaluation or status.
 */
export function activityGradingContext(
  activity: Pick<ActivityAction, 'evaluation' | 'prompt' | 'help' | 'key'>,
  status: ActivityEvaluationResult['status'],
): ActivityGradingContext | undefined {
  if (activity.evaluation !== 'graded' || status !== 'pending_review') return undefined;
  const accepted = activity.key?.kind === 'text' ? activity.key.accepted?.[0] : undefined;
  const modelAnswer = (activity.help?.explanation ?? accepted ?? '').trim();
  const questionText = (activity.prompt ?? '').trim();
  if (!modelAnswer || !questionText) return undefined;
  return {
    kind: 'activity_open',
    questionText: capped(questionText),
    modelAnswer: capped(modelAnswer),
  };
}

/** Validates the untrusted response. */
export function parseActivityResponse(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || value.length > MAX_ACTIVITY_RESPONSE_CHARS) {
    throw new TeachingPackageError('INVALID_REQUEST', 'response must be a short string');
  }
  return value;
}

/** The approved answers of the units a scene cites, as guide items (grade-time evidence). */
function guideItemsOfScene(
  scene: BoundarySceneInput,
  guideAnswers: StageReleaseContext['guideAnswers'],
): Array<{ answer: KafuoTeacherGuideAnswer }> {
  const units = (scene as { sourceContentUnitIds?: unknown }).sourceContentUnitIds;
  if (!guideAnswers || !Array.isArray(units)) return [];
  return units.flatMap((unit) => (guideAnswers[String(unit)] ?? []).map((answer) => ({ answer })));
}

/**
 * GTP remediation round-3 fix 2: the guide plan items of the scene's own outline, rebuilt
 * from the stored outline and the retained run exactly as a single-scene regeneration
 * rebuilds them (`guideAnswerContextOf` → `guideAnswerGuardFor(...).planOf(outline)`): the
 * SAME evidence the generation gate checked the key against (`activityGateFor`). `[]`: the
 * outline holds no keyed item (no guide authority, as at generation). `undefined`: the plan
 * cannot be rebuilt (not a guide-answer Teaching Model, no stored outline or retained run,
 * the scene's outline not stored, a malformed snapshot); the caller then keeps the unit-wide
 * evidence. Pure; never throws. Exported for tests.
 */
export function scenePlanGuideItems(input: {
  scene: { id: string; outlineId?: unknown };
  outlines: unknown;
  teachingModel: { key?: string | null; version?: string | null } | null | undefined;
  guideSource: StageReleaseContext['guideSource'];
  language: string | null | undefined;
}): Array<{ answer: KafuoTeacherGuideAnswer }> | undefined {
  if (!input.guideSource || !Array.isArray(input.outlines)) return undefined;
  const outlines = input.outlines as SceneOutline[];
  const outlineId =
    typeof input.scene.outlineId === 'string' && input.scene.outlineId
      ? input.scene.outlineId
      : input.scene.id;
  if (!outlines.some((outline) => outline?.id === outlineId)) return undefined;
  try {
    const context = guideAnswerContextOf({
      teachingModel: input.teachingModel,
      snapshot: input.guideSource.snapshot as never,
      units: input.guideSource.units as never,
      language: input.language,
    });
    if (!context) return undefined;
    const plan = guideAnswerGuardFor(context, outlines).planOf(outlineId);
    return (plan?.items ?? []).map((item) => ({ answer: item.answer }));
  } catch {
    return undefined;
  }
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
  /**
   * GT-05 challenge 2 (g): the guide's approved answers per unit (`readStageReleaseContext`),
   * the trusted evidence a deterministic key is re-checked against at grade time. Absent:
   * only a closed calculation in the prompt can authorize the key.
   */
  authorityEvidence: Pick<StageReleaseContext, 'guideAnswers'> & {
    /**
     * Round-3 fix 2: the scene's own guide plan items ({@link scenePlanGuideItems}), the
     * generation-time evidence. When present they replace the unit-wide answers.
     */
    planItems?: ReadonlyArray<{ answer: KafuoTeacherGuideAnswer }>;
  } = {},
): {
  result: ActivityEvaluationResult;
  activity: ActivityAction;
  explanation?: string;
  gradingContext?: ActivityGradingContext;
} {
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
  const evaluated = evaluateActivityResponse(activity, response);
  // GT-05 challenge 2 (g): the stored key is re-checked against trusted material whatever
  // wrote it (a Stage generated before the fix, a workbench `patch_stage`, a persistence
  // write). Without authority a response is `not_gradable` — never right or wrong — and the
  // generated explanation is not revealed (as `ungradedActivity` removes it at generation).
  // Only g5.v16 carries activities (pinned versions drop them at the parse).
  const unauthoritative =
    activity.evaluation === 'deterministic' &&
    evaluated.status !== 'unanswered' &&
    activityKeyAuthority(activity, {
      guideItems:
        authorityEvidence.planItems ?? guideItemsOfScene(scene, authorityEvidence.guideAnswers),
    }) === null;
  const result: ActivityEvaluationResult = unauthoritative
    ? { status: 'not_gradable', code: 'KEY_INVALID', evidenceClass: 'formative' }
    : evaluated;
  const explanation = unauthoritative ? undefined : activity.help?.explanation?.trim();
  const gradingContext = activityGradingContext(activity, result.status);
  return {
    result,
    activity,
    ...(reveal && result.status !== 'unanswered' && explanation ? { explanation } : {}),
    ...(gradingContext ? { gradingContext } : {}),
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
  // Round-3 fix 2: the same read also carries the retained run, for the slide's guide plan.
  const context = await readStageReleaseContext(pool, version.id, request.tenantId, {
    guideSource: true,
  });
  const scene = (document.scenes as unknown as Array<{ id: string; outlineId?: unknown }>).find(
    (entry) => entry?.id === request.sceneId,
  );
  const planItems = scene
    ? scenePlanGuideItems({
        scene,
        outlines: (document.outline as { outlines?: unknown } | null | undefined)?.outlines,
        teachingModel: version.teachingModel,
        guideSource: context.guideSource,
        language: (document.stage as { language?: string | null } | undefined)?.language,
      })
    : undefined;
  const graded = gradeActivityInScenes(
    document.scenes as unknown as BoundarySceneInput[],
    request.sceneId,
    request.activityId,
    request.response,
    request.reveal,
    context.detector,
    { guideAnswers: context.guideAnswers, ...(planItems ? { planItems } : {}) },
  );
  return {
    versionId: version.id,
    stageId: version.currentStageId,
    sceneId: request.sceneId,
    activityId: request.activityId,
    pattern: graded.activity.pattern,
    evaluation: graded.activity.evaluation,
    ...graded.result,
    ...(graded.explanation ? { explanation: graded.explanation } : {}),
    ...(graded.gradingContext ? { gradingContext: graded.gradingContext } : {}),
  };
}
