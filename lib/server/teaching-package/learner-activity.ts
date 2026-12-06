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
 *   caller asks: the held projection strips its activities, so a request for it cannot come
 *   from what the learner saw. GTP fix-plan V1.1 C1 lead ruling 1 (a): except the scene's
 *   ONE bound proof activity, which the held scene delivers (keyless) and which is graded
 *   here with its explanation never returned (attempt before reveal).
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
import { optionRationaleOf } from '@/lib/interaction/adaptation';
import { recognitionEvidenceOf, type RecognitionEvidence } from '@/lib/interaction/feedback';
import { getOwnerScopedDocumentStore } from '@/lib/server/agent-runtime/owner-scoped-documents';
import {
  type BoundaryDetectorContext,
  type BoundarySceneInput,
} from '@/lib/server/teaching-package/attempt-boundary';
import {
  guideBindableItems,
  guideWrittenAnswerOf,
  taskKeyOf,
  verifyActivityBinding,
  type BindableGuideItem,
  type GuideAnswerKind,
} from '@/lib/server/teaching-package/activity-key-authority';
import {
  heldDeliverableActivityId,
  type HeldActivity,
} from '@/lib/server/teaching-package/attempt-release';
import {
  readStageReleaseContext,
  releasedFor,
  stageHeldSet,
  type LearnerAttemptHoldDeps,
  type StageReleaseContext,
} from '@/lib/server/teaching-package/learner-attempt-hold';
import { guideAnswerContextOf } from '@/lib/server/teaching-package/guide-answer-context';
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
  /**
   * GTP fix-plan V1.1 C-review m7 (additive): the learner the backend authorized, for the
   * release read (the grader holds what the delivery holds for THIS learner). Absent:
   * nothing released (fail closed: a held scene grades its proof only).
   */
  learner?: { learningItemId: string; studentRef: string };
}

/**
 * C-review m7: the held activity ids the backend released for the request's learner — the
 * delivery's own release read ({@link releasedFor}: a read failure is nothing released). No
 * learner, no held activity, or no integration: nothing released.
 */
export async function releasedForGrade(
  held: readonly HeldActivity[],
  request: Pick<LearnerActivityGradeRequest, 'versionId' | 'tenantId' | 'learner'>,
  deps: Pick<LearnerAttemptHoldDeps, 'releases'>,
  subjectCode: string | null,
): Promise<Set<string>> {
  if (!request.learner || held.length === 0) return new Set();
  return releasedFor(
    held,
    {
      versionId: request.versionId,
      scope: {
        tenantId: request.tenantId,
        learningItemId: request.learner.learningItemId,
        studentRef: request.learner.studentRef,
        learningItemType: null,
      },
    },
    deps,
    subjectCode,
  );
}

async function defaultReleaseDeps(): Promise<Pick<LearnerAttemptHoldDeps, 'releases'>> {
  const { getKafuoIntegrationClient, isKafuoIntegrationConfigured } =
    await import('@/lib/server/tutor/kafuo-integration-client');
  return {
    releases: isKafuoIntegrationConfigured()
      ? (body) => getKafuoIntegrationClient().activityReleases(body)
      : null,
  };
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
  /**
   * GTP fix-plan V1.1 C1 (K7): the bound guide item's model-answer kind; `modelAnswer` is
   * then that item's guide answer. Always present: an unbound activity sends no context.
   */
  guideAnswerKind: GuideAnswerKind;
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
  /**
   * GTP fix-plan V1.1 D3 (additive): what the response itself shows — the tag of the chosen
   * option of a `deterministic` `choice` graded `correct` ({@link recognitionEvidenceOf});
   * absent otherwise. The backend forwards it on its recorded reply (never stores a claim).
   */
  recognitionEvidence?: RecognitionEvidence;
  /**
   * GTP fix-plan V1.1 D1 (additive): the authored rationale of the CHOSEN option of a
   * `deterministic` `choice` graded `incorrect` ({@link optionRationaleOf}); only with
   * `reveal` and never for a held scene (like the explanation). The backend forwards it on
   * its reply for the learner's remediation; it is never stored as a claim.
   */
  rationale?: string;
}

const capped = (value: string): string => value.slice(0, MAX_GRADING_CONTEXT_CHARS);

/**
 * GTP DG5 T3, GTP fix-plan V1.1 C1 (K7): the grading context of a `graded` activity whose
 * response is kept `pending_review`: its prompt and the guide answer of the ONE teacher-guide
 * item its stored binding names (`proof` | `possible`), with that kind, each capped. Never the
 * generated `help.explanation` or a generated key (C1 removed that fallback). `undefined`
 * without a verified binding, and for every other evaluation or status.
 */
export function activityGradingContext(
  activity: Pick<ActivityAction, 'evaluation' | 'prompt'>,
  status: ActivityEvaluationResult['status'],
  boundItem?: BindableGuideItem,
): ActivityGradingContext | undefined {
  if (activity.evaluation !== 'graded' || status !== 'pending_review') return undefined;
  const guide = guideWrittenAnswerOf(boundItem);
  const questionText = (activity.prompt ?? '').trim();
  if (!guide || !questionText) return undefined;
  return {
    kind: 'activity_open',
    questionText: capped(questionText),
    modelAnswer: capped(guide.text),
    guideAnswerKind: guide.kind,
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

/**
 * GTP fix-plan V1.1 C2: the guide items an activity may be bound to, read from the retained
 * run exactly as generation read them (`guideAnswerContextOf`: the resolved guide and the
 * run's prompt unit texts). The grader reads the activity's own binding against them; it
 * never rebuilds the slide's plan and never falls back to the units' answers (R3-02: the
 * unit-wide fallback is gone). `undefined`: no guide context (not a guide-answer Teaching
 * Model, no retained run, a malformed snapshot): only a calculation binding can grade.
 * Pure; never throws. Exported for tests.
 */
export function bindableGuideItemsOf(input: {
  teachingModel: { key?: string | null; version?: string | null } | null | undefined;
  guideSource: StageReleaseContext['guideSource'];
  language: string | null | undefined;
}): BindableGuideItem[] | undefined {
  if (!input.guideSource) return undefined;
  try {
    const context = guideAnswerContextOf({
      teachingModel: input.teachingModel,
      snapshot: input.guideSource.snapshot as never,
      units: input.guideSource.units as never,
      language: input.language,
    });
    if (!context) return undefined;
    return guideBindableItems(context.resolved, context.unitTexts);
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
   * GTP fix-plan V1.1 C2: the guide items the activity's stored binding is read against
   * ({@link bindableGuideItemsOf}). Absent: only a `calculation` binding can grade.
   */
  bindingEvidence: { guideItems?: readonly BindableGuideItem[] } = {},
  /**
   * GTP fix-plan V1.1 C-review m7: the delivery's own hold inputs — the Stage subject (THE
   * held set reads it) and the held activity ids the backend released for this learner
   * ({@link releasedForGrade}). Absent: nothing released (fail closed).
   */
  release: { subjectCode?: string | null; released?: ReadonlySet<string> } = {},
): {
  result: ActivityEvaluationResult;
  activity: ActivityAction;
  explanation?: string;
  gradingContext?: ActivityGradingContext;
  recognitionEvidence?: RecognitionEvidence;
  rationale?: string;
} {
  const index = scenes.findIndex((scene) => scene.id === sceneId);
  const scene = index >= 0 ? scenes[index] : undefined;
  const activity = ((scene?.actions ?? []) as readonly unknown[]).find(
    (action) => isActivityAction(action) && action.id === activityId,
  ) as ActivityAction | undefined;
  if (!scene || !activity) {
    throw new TeachingPackageError('ACTIVITY_NOT_FOUND', 'no such activity in this scene');
  }
  // C-review m7: THE held set the delivery uses (`stageHeldSet`: union detection, approved
  // events, unknown-subject rule), minus what the backend released for this learner — a
  // released scene is delivered whole, so it is graded whole.
  const heldSet = stageHeldSet(
    scenes as never,
    {
      detector: detectorContext,
      subjectCode: release.subjectCode ?? null,
      unitTexts: new Map(),
      guideAnswers: {},
    },
    release.subjectCode ?? null,
  );
  const heldActivity = heldSet.held.find((entry) => entry.sceneId === sceneId);
  // GTP fix-plan V1.1 C1, lead ruling 1 (a): a held (unreleased) scene delivers ONE activity,
  // its bound proof (`heldDeliverableActivityId`, the same predicate as the delivery), and
  // only that one is graded; any other activity of it stays unknown.
  const held = !!heldActivity && !(release.released?.has(heldActivity.activityId) ?? false);
  if (held && heldDeliverableActivityId(scene, heldActivity!.activityClass) !== activityId) {
    throw new TeachingPackageError('ACTIVITY_NOT_FOUND', 'no such activity in this scene');
  }
  // GT-05 challenge 2 (g), GTP fix-plan V1.1 C2: the stored key is re-checked against its
  // stored BINDING whatever wrote it (a Stage generated before C2, a workbench `patch_stage`,
  // a forged binding), with the same verifier the generation gate used. No binding, or one
  // that does not verify: `not_gradable` — never right or wrong — and the generated
  // explanation is not revealed. Existing packages without a binding fail closed (a
  // backfill is a data change for the owner). Only g5.v16 carries activities.
  const verified =
    activity.evaluation === 'deterministic' || activity.evaluation === 'graded'
      ? verifyActivityBinding(activity, bindingEvidence.guideItems ?? [], {
          requireBinding: true,
        })
      : null;
  // C3/C4: the task's unit, form and rounding come from the binding's source (`taskKeyOf`).
  const evaluated = evaluateActivityResponse(taskKeyOf(activity, verified), response);
  // C-review M2: a required activity the gate kept `unvalidated` is never graded.
  const unvalidated = (activity as { unvalidated?: unknown }).unvalidated === true;
  // C-review m5: an unbound `graded` activity is `not_gradable` too (never `pending_review`:
  // no review has the authority to run on it).
  const unauthoritative =
    ((activity.evaluation === 'deterministic' || activity.evaluation === 'graded') &&
      evaluated.status !== 'unanswered' &&
      !verified) ||
    (unvalidated && evaluated.status !== 'unanswered');
  const result: ActivityEvaluationResult = unauthoritative
    ? { status: 'not_gradable', code: 'KEY_INVALID', evidenceClass: 'formative' }
    : evaluated;
  // C1 ruling 1 (a): a held scene's explanation is its solution: never returned here (the
  // grader has no release state); the released scene brings the solution back.
  const explanation = unauthoritative || held ? undefined : activity.help?.explanation?.trim();
  // C1 (K7): an open written answer's context comes from its stored binding only.
  const boundItem = activity.evaluation === 'graded' ? verified?.item : undefined;
  const gradingContext = activityGradingContext(activity, result.status, boundItem);
  // D3: only an authoritative `correct` (a verified binding) can show evidence.
  const recognitionEvidence = recognitionEvidenceOf(activity, response, result.status);
  // D1: the chosen option's authored rationale, released like the explanation (an
  // authoritative verdict, `reveal`, not a held scene).
  const rationale =
    reveal && !unauthoritative && !held
      ? optionRationaleOf(activity, response, result.status)
      : null;
  // GTP fix-plan V1.1 D1-review Minor 5 (plan row "Blank, timeout: offer the explanation"):
  // an unanswered (blank or timed-out) activity of a NON-held scene gets its explanation
  // with `reveal` when it has its authority (a verified binding, as an answered one needs;
  // an `ack` needs none). A held scene never does (above); the learner panel offers it.
  const revealable =
    result.status !== 'unanswered' ||
    (!unvalidated && (activity.evaluation === 'ack' || verified !== null));
  return {
    result,
    activity,
    ...(reveal && revealable && explanation ? { explanation } : {}),
    ...(gradingContext ? { gradingContext } : {}),
    ...(recognitionEvidence ? { recognitionEvidence } : {}),
    ...(rationale ? { rationale } : {}),
  };
}

/** Grades against the stored Stage of EXACTLY `versionId` in `tenantId` (learner-servable). */
export async function gradeLearnerActivity(
  pool: Queryable,
  request: LearnerActivityGradeRequest,
  /** C-review m7: the release read (test seam; default: the Kafuo integration client). */
  releaseDeps?: Pick<LearnerAttemptHoldDeps, 'releases'>,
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
  // C2: the same read also carries the retained run, for the guide items a binding names.
  const context = await readStageReleaseContext(pool, version.id, request.tenantId, {
    guideSource: true,
  });
  const guideItems = bindableGuideItemsOf({
    teachingModel: version.teachingModel,
    guideSource: context.guideSource,
    language: (document.stage as { language?: string | null } | undefined)?.language,
  });
  // C-review m7: the delivery's held set and this learner's released set.
  const scenes = document.scenes as unknown as BoundarySceneInput[];
  const stageSubject = (document.stage as { subjectCode?: unknown } | undefined)?.subjectCode;
  const subjectCode =
    context.subjectCode || (typeof stageSubject === 'string' ? stageSubject : null) || null;
  const held = request.learner ? stageHeldSet(scenes as never, context, subjectCode).held : [];
  const released =
    held.length > 0
      ? await releasedForGrade(
          held,
          request,
          releaseDeps ?? (await defaultReleaseDeps()),
          subjectCode,
        )
      : new Set<string>();
  const graded = gradeActivityInScenes(
    scenes,
    request.sceneId,
    request.activityId,
    request.response,
    request.reveal,
    context.detector,
    guideItems ? { guideItems } : {},
    { subjectCode, released },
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
    ...(graded.recognitionEvidence ? { recognitionEvidence: graded.recognitionEvidence } : {}),
    ...(graded.rationale ? { rationale: graded.rationale } : {}),
  };
}
