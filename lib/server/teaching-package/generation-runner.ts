import { questionSourceWarnings, reviewableSequence, teacherPlannerFindings } from './whiteboard-episode/teacher-review';
import { bookAttemptQuestions, isBookAttempt } from './math-attempt-questions';
/**
 * In-process Teaching Package generation runner (plan §8.3/§4.3.8), mirroring
 * `lib/server/classroom-job-runner.ts`: an in-memory `Map<string, Promise>`
 * deduplicates concurrent runs of the same attempt, and the execution input
 * lives only inside this closure — never in the database, logs, or progress.
 *
 * Kafuo attempts run a TWO-LAYER execution model:
 *
 *   Layer A (once per attempt): bounded acquisition of the lesson PDF →
 *   normalized source (text + source visuals) reused by every classroom run.
 *
 *   Layer B (bounded configurable runs): `generateClassroom` (with, on
 *   normalized runs, a Stage-1 Content-Unit grounding gate that rejects an
 *   ungrounded outline response before any Stage or Scene exists) → exact-flow
 *   validation → valid: `completeGenerationAttempt` binds the Stage; invalid
 *   or thrown after reservation: compensate (tombstone + media removal) and
 *   retry; exhausted: the attempt fails. Regeneration failure leaves the
 *   previous usable Stage untouched.
 */
import { withMathWorking } from './math-planner-working';
import { readMathResolution, bindMathImage } from './math-source-resolution';
import { BoardMeasurementError, requireBoardRenderer } from './whiteboard-episode/measured-layout';
import { WHITEBOARD_CHECKER_CODES } from './whiteboard-episode/checker-codes';
import {
  boardAction,
  pausedBoardFailure,
  triedInstruction,
} from './whiteboard-episode/pending-reason';
import { failedBoardWindow, withBoardJob } from './whiteboard-episode/job-budget';
import { createMathPlannerAssessments } from './math-planner-assessment';
import {
  deliveredCounts,
  isEngineAttempt,
  planCounts,
  trackInsertions,
  type InsertionSource,
  type MathPlannerPlanCounts,
  type PlanOrigins,
} from './math-planner-counts';
import { deliveredIdentityOf, plannerDefects, type PlannerDefect } from './math-planner-delivery';
import {
  boundQuizFigureIds,
  boundQuizReferences,
  boundQuizSourceUnits,
  isConceptualFallback,
  sealedDuties,
  type AssessmentEvidence,
} from './math-planner-evidence';
import { withTaskFigures } from './math-planner-figures';
import {
  compareEmbeddedHolds,
  embeddedCheckUnitsOf,
  embeddedHoldDiagnostics,
  embeddedHoldRecords,
} from './math-planner-holds';
import { askedReference, asksConcept, isRefused } from './math-planner-identity';
import { continueMathGuidance, mathGuidanceSourcesOf } from './math-planner-guidance';
import { restoreLearnerTurn } from './math-planner-recovery';
import { plannerGuideOf } from './math-planner-pin';
import { plannerPlanIssues } from './math-planner-plan';
import { askableFacts } from './math-planner-pools';
import { issuedReferencesOf, withoutReferencesIn } from './math-planner-privacy';
import { embeddedHoldsOf, projectMathPlannerInput } from './math-planner-projection';
import {
  attemptBookTexts,
  determinantAttempt,
  plannerQuestionText,
  plannerUnitFactsOf,
  textsWithValuesGuarded,
  withAttemptsRestored,
  withWrittenRestored,
} from './math-planner-values';
import {
  MATH_PLANNER_INELIGIBLE,
  requireMathPlannerDefinitions,
  retainedMathPlannerVersion,
} from './math-planner-version';
import { retainedWhiteboardBoardCapability } from './whiteboard-board-capability';
import { retainedWhiteboardProfile } from './whiteboard-instruction-profile';
import { placementOnlyUnitIds, whiteboardProfileCoverage } from './whiteboard-profile-coverage';
import { WriterLimit } from '../teaching-model/whiteboard-dispatch';
import {
  openRecovery,
  cleanRecovery,
  transferredPlanForPause,
} from './whiteboard-episode/recovery';
import { createHash } from 'node:crypto';
import { createLogger } from '@/lib/logger';
import { describeErrorSafely } from '@/lib/server/teaching-package/safe-error';
import {
  generateClassroom,
  sceneContentConcurrency,
  whiteboardPlannerImages,
  type ClassroomGenerationProgress,
} from '@/lib/server/classroom-generation';
import {
  claimQueuedAttemptForRun,
  readAttemptForUpdate,
  incrementGenerationRuns,
  recordRunningProgress,
  upsertContentUnits,
  upsertSourceContext,
} from '@/lib/persistence/teaching-package';
import { getServerPersistenceProvider } from '@/lib/persistence/server-provider';
import {
  screenSourceImages,
  withheldSourceVisualsNote,
} from '@/lib/server/teaching-package/source-visual-compliance';
import { removeStageMediaDir } from '@/lib/server/classroom-storage';
import { retireUnboundStage } from './orphan-stage';
import { itemLockKey } from './lifecycle';
import { resolveModel } from '@/lib/server/resolve-model';
import { TeachingModelUnavailableError } from '@/lib/server/teaching-model/execute';
import {
  acquireContentResource,
  ContentResourceAcquisitionError,
  recordPdfContentSummary,
} from '@/lib/server/teaching-package/content-resource';
import {
  acquireNormalizedContentResource,
  recordNormalizedContentSummary,
} from '@/lib/server/teaching-package/normalized-content-resource';
import {
  completeGenerationAttempt,
  engineBuildSha,
  failGenerationAttempt,
  recordEngineBuild,
  recordResolvedLlmModel,
  recordSpeechRegister,
  recordSubjectRoute,
} from '@/lib/server/teaching-package/generation';
import { resolveSpeechRegisterPolicy } from '@/lib/server/speech/register-policy';
import { sceneEditDigest } from '@/lib/server/teaching-package/package-review-input';
import { persistScientificIssueReports } from '@/lib/server/teaching-package/scientific-issue-reports';
import type { AppScene } from '@/lib/types/stage';
import { retainableContentUnits } from '@/lib/server/teaching-package/content-units';
import {
  keyConceptTitles,
  withKeyConceptTitles,
  type KeyConceptTitle,
} from '@/lib/server/teaching-package/key-concept-titles';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import {
  resolvedTeachingModeOf,
  teacherGuideSnapshotFacts,
  type KafuoGenerationContext,
} from '@/lib/server/teaching-package/kafuo-request';
import { acquireGuideAnswerFigures } from '@/lib/server/teaching-package/guide-answer-figures';
import {
  resolveGenerationRoute,
  type ResolvedSubjectPolicy,
} from '@/lib/server/teaching-model/resolve-policy';
import { readRoutingMode } from '@/lib/server/teaching-model/subject-policy';
import { validateExactTeachingFlow } from '@/lib/server/teaching-package/exact-flow';
import {
  assertKafuoFlowWithoutGames,
  KAFUO_DEFERRED_WIDGET_TYPES,
} from '@/lib/server/teaching-package/kafuo-game-deferral';
import { validateSceneActionStructure } from '@/lib/server/teaching-package/action-validation';
import {
  requireCompleteFlowPolicies,
  resolveFlowSkillPolicies,
} from '@/lib/server/teaching-package/skill-policy';
import {
  materializeSourceImages,
  toVisionPdfImages,
} from '@/lib/server/teaching-package/source-images';
import { materializeSourcePages } from '@/lib/server/teaching-package/source-pages';
import {
  createTeachingPackagePersistenceSink,
  UnconfirmedStageSave,
  stagePersistenceDigest,
} from '@/lib/server/teaching-package/stage-persistence-sink';
import { readCheckpointByAttemptId } from '@/lib/persistence/generation-checkpoint';
import { readCheckpoint } from '@/lib/persistence/generation-checkpoint';
import { readAttemptById } from '@/lib/persistence/teaching-package';
import { getOwnerScopedDocumentStore } from '@/lib/server/agent-runtime/owner-scoped-documents';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import { assertWhiteboardModelForMode } from '@/lib/server/teaching-package/development-visual-actions';
import {
  essentialContentUnitIds,
  findUncoveredContentUnits,
  manifestContentUnitIds,
} from '@/lib/server/teaching-package/outline-grounding';
import {
  annotateBookMarkers,
  bookPartPlacementWarnings,
  DEFINITION_NOT_FIRST,
  withDefinitionFirstNotes,
  bookUnitFactsOf,
  exerciseBlockRequirement,
  isBoardTeachingModel,
  isBoardV16Model,
  isBookPartPlacementModel,
  isGuideAnswerModel,
  isDevelopmentTeachingModel,
  isLearnerFirstModel,
  isLessonBudgetModel,
  isSacredExerciseElement,
  isTeacherParityModel,
  learnerFirstVisualsOf,
  BOOK_COVERAGE_INCOMPLETE,
  missingExampleGaps,
  plannerVisibleRequiredUnitIds,
  requireEssentialUntypedUnits,
  requireTaughtUnits,
  teacherParityBook,
  withTypedPracticeUnits,
  bookStructureRequirement,
  type PlanWarning,
} from '@/lib/server/teaching-package/book-coverage';
import { intentPlanWarnings } from '@/lib/server/teaching-package/intent-preservation';
import {
  bookPartsRequirement,
  bookPartMapFor,
  CHECK_BEFORE_ITS_PART,
  listedPartUnitIds,
  markPlacementOnlyUnits,
  personPlacedOutlines,
  placeCandidate,
  placeWithGuard,
  bookPartMapRefusal,
  SLIDE_OUT_OF_BOOK_ORDER,
  taughtAloneUnits,
  type BookPartPlacementResult,
  type PlacedCandidate,
  untaughtListedPartUnits,
} from '@/lib/server/teaching-package/book-part-placement';
import { assignTeachingStages } from '@/lib/server/teaching-package/plan-stage-assignment';
import { withServerAssignedTeachingStage } from '@/lib/server/teaching-package/kafuo-requirement';
import { paragraphCountOf } from '@/lib/server/teaching-package/book-paragraphs';
import {
  factGapsInPlan,
  factUnitsOf,
  factUnitsOfParts,
  type FactUnit,
} from '@/lib/server/teaching-package/book-fact-coverage';
import {
  repairFactGaps,
  type FactCoverageRecord,
} from '@/lib/server/teaching-package/book-fact-repair';
import {
  repairBookCoverageGaps,
  restructuredByBookParts,
  unplaceableBookGaps,
  type BookCoverageRepairContext,
} from '@/lib/server/teaching-package/book-coverage-repair';
import { applyPlanAutoFixes } from '@/lib/server/teaching-package/plan-auto-fixes';
import {
  PLAN_REVIEW_PROMPT_VERSION,
  PLAN_REVIEW_V12_UNIT_TEXT_CAPS,
  reviewPlan,
  type PlanReviewContext,
} from '@/lib/server/teaching-package/plan-review';
import {
  bookRepairFixes,
  MAX_PLAN_FIXES,
  recordedPlanFixes,
  withPlanFixes,
  type PlanFixDraft,
} from '@/lib/server/teaching-package/plan-fix-records';
import {
  providerSafeImageDescription,
  sourceUnitPromptText,
  stripProviderImageDescriptions,
} from '@/lib/server/teaching-package/learner-first-source';
import { dedupeCrossPartPrintedFacts } from '@/lib/server/teaching-package/v13-plan-dedupe';
import {
  evaluateHardPlanCap,
  evaluateLessonNarrationBudget,
  evaluatePlanBudget,
  LESSON_OVER_BUDGET,
  lessonBudgetLimitsForBook,
  reservedAttemptQuizCount,
  runLessonBudgetNarrationTrimPass,
} from '@/lib/server/teaching-package/lesson-budget';
import {
  insertAttemptQuizzes,
  keyedExercisePartsOf,
} from '@/lib/server/teaching-package/attempt-quizzes';
import {
  checkQuizReferences,
  isBankedCheckQuiz,
} from '@/lib/server/teaching-package/check-quiz-keys';
import { slideNumberFindings } from '@/lib/server/teaching-package/slide-number-check';
import {
  guideOutlinePlans,
  injectGuideAnswers,
  isGuideFigureImageId,
  resolveTeacherGuide,
  withoutGuideAnswers,
} from '@/lib/server/teaching-package/guide-answers';
import {
  createGuideAnswerGuard,
  type GuideAnswerGuard,
  type GuideAnswerSettlement,
} from '@/lib/server/teaching-package/guide-answer-guard';
import { guideWrittenAttempts } from '@/lib/server/teaching-package/guide-written-attempts';
import {
  droppedGuideOutlineIds,
  mergeGuideSettlements,
} from '@/lib/server/teaching-package/guide-answer-context';
import { selectExercises } from '@/lib/server/teaching-package/exercise-selection';
import { stripContentUnitIdLabels } from '@/lib/server/teaching-package/outline-unit-labels';
import {
  detectSacredQuotes,
  exerciseSceneIdsOf,
  SACRED_TEXT_ALTERED,
  sacredPolicyMode,
  sacredQuotesFromManifest,
  validateSacredText,
} from '@/lib/server/teaching-package/sacred-text';
import { findSplitUnitDuplicateImages } from '@/lib/server/teaching-package/split-unit-images';
import { plannerSkillOptions } from '@/lib/server/teaching-package/scene-insertion';
import {
  appOutlineDiagnostics,
  diagnoseCandidateOutlines,
  diagnosticKey,
  ignoredIssueKeys,
  isGenerationCorrectionRequired,
  SCENE_REGENERATION_FIELD,
  type OutlineDiagnosisContext,
} from '@/lib/server/teaching-package/outline-correction';
import {
  flowDigestOf,
  pauseAttemptForCorrection,
} from '@/lib/server/teaching-package/generation-correction';
import type { ExactFlowViolation } from '@/lib/server/teaching-package/exact-flow';
import type { NormalizedSourceImage } from '@/lib/server/teaching-package/source-images';
import type { ScreenedSourceImages } from '@/lib/server/teaching-package/source-visual-compliance';
import type { ComplianceVerdict } from '@/lib/server/visual-compliance/types';
import type { GenerationCorrectionOptions } from '@/lib/server/classroom-generation';
import { attachedPlannerFigures, MAX_PDF_CONTENT_CHARS, whiteboardInstructionFeatures } from '@openmaic/generation';
import type { AICallFn, OutlineDiagnostic } from '@openmaic/generation';
import type {
  GenerationCheckpoint,
  GenerationCheckpointSourceRefs,
  GuideAnswerSettlementRecord,
  PlanReviewFix,
  SourceVisualManifestEntry,
} from '@/lib/types/teaching-package';
import type { SceneOutline } from '@/lib/types/generation';
import type { GenerationExecutionInput } from '@/lib/types/teaching-package';
import {
  nodePostgresTransaction,
  type ConnectableQueryable,
} from '@openmaic/storage/server/reference';
import { isLesson214EvaluationLane } from '@/lib/server/teaching-package/evaluation-admission';
import {
  assertEvaluationSpendNotStopped,
  assertNoUnguardedEvaluationDispatch,
  EvaluationSpendError,
  withEvaluationSpendAttempt,
} from '@/lib/server/teaching-package/evaluation-spend';

const log = createLogger('TeachingPackageGeneration');
const runningAttempts = new Map<string, Promise<void>>();
// Exactly one full classroom attempt: repeating every Scene/media call for a
// structural model-output error is disproportionately expensive. Repairable
// outline answers still use the cheap pre-Scene correction loop inside it.
const MAX_GENERATION_RUNS = 1;
/** The latest outline answers kept on an attempt for diagnosis (each ≤ 16k chars). */
const MAX_OUTLINE_ANSWER_DIAGNOSTICS = 4;

async function runnerPool() {
  const { pool } = await getServerPersistenceProvider(process.env.DATABASE_URL ?? '');
  return pool;
}

/** Serialize updates with provider reservations, and keep the budget key private. */
async function patchSnapshot(
  pool: ConnectableQueryable,
  attemptId: string,
  patch: (snapshot: Record<string, unknown>) => Record<string, unknown>,
): Promise<void> {
  await nodePostgresTransaction(pool)(async (tx) => {
    const current = await tx.query<{ input_snapshot: Record<string, unknown> }>(
      `SELECT input_snapshot FROM teaching_package_generation_attempts WHERE id = $1 FOR UPDATE`,
      [attemptId],
    );
    const stored = current.rows[0]?.input_snapshot;
    if (!stored) return;
    const { evaluationSpend, ...snapshot } = stored;
    await tx.query(
      `UPDATE teaching_package_generation_attempts SET input_snapshot = $2::jsonb WHERE id = $1`,
      [attemptId, JSON.stringify({ ...patch(snapshot), evaluationSpend })],
    );
  });
}

/**
 * Subject routing for a Kafuo attempt (Kafuo R1 plan §7.4, ROUTE-01): under
 * `TEACHING_SUBJECT_ROUTING=enforced` the policy is resolved ONCE per attempt
 * from `subjectCode`, before Layer A and before any model call, and recorded
 * on the attempt (snapshot + `subject_code`). An unrouted subject — null
 * code, a code outside the policy, or a target the registry cannot resolve —
 * fails the attempt terminally with `SUBJECT_ROUTE_UNAVAILABLE`: no Layer A,
 * no run, no version, and never a fall-through to `DEFAULT_MODEL` (AMB-04).
 * With routing `off` the attempt runs exactly as before (stage routes,
 * `resolvedLlmModel`), and `null` is returned.
 *
 * A superadmin-configured route (`kafuo.modelRoute`, teaching-generation-model-
 * admin-config-plan-2026-11-18 D-11) replaces the table for this attempt and is
 * frozen on its snapshot (`generationRoute`, D-10) for the later steps. It
 * fails closed exactly like the table: no other model, never D-7's replacement
 * (that is for later steps only).
 */
async function resolveAttemptSubjectRoute(
  attemptId: string,
  runClaimId: string,
  kafuo: KafuoGenerationContext,
  pool: ConnectableQueryable,
): Promise<{
  policy: ResolvedSubjectPolicy | null;
  /**
   * The planning and review policy (package-planner-issue-resolve-plan-
   * 2026-11-22 §3c): resolved from `kafuo.planRoute` when one is configured,
   * otherwise the generation policy itself (D-5's default). It fails closed the
   * same way as the generation policy.
   */
  planPolicy: ResolvedSubjectPolicy | null;
  failed: boolean;
}> {
  if (readRoutingMode() === 'off') return { policy: null, planPolicy: null, failed: false };
  let policy: ResolvedSubjectPolicy;
  let planPolicy: ResolvedSubjectPolicy;
  try {
    policy = await resolveGenerationRoute({
      subjectCode: kafuo.subjectCode,
      route: kafuo.modelRoute,
    });
    planPolicy = kafuo.planRoute
      ? await resolveGenerationRoute({
          subjectCode: kafuo.subjectCode,
          route: kafuo.planRoute,
          field: 'planRoute',
        })
      : policy;
  } catch (error) {
    const refusal =
      error instanceof TeachingPackageError && error.code === 'SUBJECT_ROUTE_UNAVAILABLE'
        ? error
        : new TeachingPackageError(
            'SUBJECT_ROUTE_UNAVAILABLE',
            `subject route could not be resolved: ${error instanceof Error ? error.message : String(error)}`,
            { subjectCode: kafuo.subjectCode },
          );
    log.warn(
      `Teaching package attempt ${attemptId} refused: no subject route for ${JSON.stringify(kafuo.subjectCode)}`,
    );
    await failGenerationAttempt(pool, attemptId, refusal.message, {
      runClaimId,
      code: refusal.code,
      retryable: false,
    });
    return { policy: null, planPolicy: null, failed: true };
  }
  await recordSubjectRoute(pool, attemptId, {
    subjectCode: policy.subjectCode,
    policyVersion: policy.policyVersion,
    primaryModel: policy.primary.modelString,
    fallbackModel: policy.fallback.modelString,
    ...(kafuo.modelRoute ? { generationRoute: kafuo.modelRoute } : {}),
    ...(kafuo.planRoute ? { planRoute: kafuo.planRoute } : {}),
  });
  if (kafuo.modelRoute) {
    // D-16: the applied route per attempt — model strings and thinking values only.
    log.info(
      `Teaching package attempt ${attemptId} runs the configured route ${kafuo.modelRoute.settingKey}: primary ${kafuo.modelRoute.primary.model} (${kafuo.modelRoute.primary.thinking}), fallback ${kafuo.modelRoute.fallback.model} (${kafuo.modelRoute.fallback.thinking})`,
    );
  }
  if (kafuo.planRoute) {
    log.info(
      `Teaching package attempt ${attemptId} plans on the configured route ${kafuo.planRoute.settingKey}: primary ${kafuo.planRoute.primary.model} (${kafuo.planRoute.primary.thinking}), fallback ${kafuo.planRoute.fallback.model} (${kafuo.planRoute.fallback.thinking})`,
    );
  }
  return { policy, planPolicy, failed: false };
}

/**
 * Reuse the screening verdicts a checkpoint recorded instead of screening the
 * re-acquired visuals again. Every recorded `(id, sha256)` must resolve to the
 * same bytes; anything else is a different source and the resume fails closed.
 */
function reuseScreeningVerdicts(
  images: NormalizedSourceImage[],
  verdicts: GenerationCheckpointSourceRefs['visualVerdicts'],
): ScreenedSourceImages | null {
  const byId = new Map(images.map((image) => [image.id, image] as const));
  const approved: NormalizedSourceImage[] = [];
  for (const recorded of verdicts.approved) {
    const image = byId.get(recorded.id);
    if (!image || image.sha256 !== recorded.sha256) return null;
    approved.push(image);
  }
  const withheld: ScreenedSourceImages['withheld'] = [];
  for (const recorded of verdicts.withheld) {
    const image = byId.get(recorded.id);
    if (!image || image.sha256 !== recorded.sha256) return null;
    withheld.push({
      image,
      verdict: { verdict: recorded.verdict, checksum: recorded.sha256 } as ComplianceVerdict,
    });
  }
  return { approved, withheld };
}

/**
 * The outline ids a `scenes` checkpoint regenerates for an exact-flow
 * violation: every outline without a Scene, plus the outline of a Scene the
 * violation names individually. Empty ⇒ the violation cannot be scoped.
 *
 * Regenerating Scenes can only repair a violation when the OUTLINE list itself
 * covers the flow exactly: a `scenes` checkpoint locks flow positions and the
 * outline set, so a pause on an outline list that does not cover the flow
 * could never be corrected. Such a violation is not scoped (historical
 * compensate-and-fail).
 */
function pendingForFlowViolation(
  result: {
    scenes: readonly { id: string; outlineId?: string }[];
    outlines: readonly SceneOutline[];
  },
  violation: ExactFlowViolation,
  flow: KafuoGenerationContext['teachingFlow'],
): string[] {
  const outlineFlow = validateExactTeachingFlow(
    result.outlines.map((outline, index) => ({
      id: outline.id,
      order: index + 1,
      outlineId: outline.id,
      ...(outline.teachingStage ? { teachingStage: outline.teachingStage } : {}),
    })) as never,
    flow,
  );
  if (!outlineFlow.valid) return [];
  const withScene = new Set(
    result.scenes.flatMap((scene) => (scene.outlineId ? [scene.outlineId] : [])),
  );
  const pending = new Set(
    result.outlines.filter((outline) => !withScene.has(outline.id)).map((outline) => outline.id),
  );
  const perScene: ExactFlowViolation['reason'][] = [
    'missing_teaching_stage',
    'invalid_flow_index',
    'key_index_mismatch',
    'outline_scene_mismatch',
  ];
  if (perScene.includes(violation.reason)) {
    for (const sceneId of violation.offendingSceneIds) {
      const outlineId = result.scenes.find((scene) => scene.id === sceneId)?.outlineId;
      if (outlineId) pending.add(outlineId);
    }
  }
  return result.outlines.filter((outline) => pending.has(outline.id)).map((outline) => outline.id);
}

/** Scene-level findings a `scenes` resume resolves by regenerating the outline's Scene. */
function sceneRegenerationDiagnostics(
  outlines: readonly SceneOutline[],
  pending: readonly string[],
  code: string,
  message: (outlineId: string) => string,
): OutlineDiagnostic[] {
  return pending.map((outlineId) => {
    const outlineIndex = outlines.findIndex((outline) => outline.id === outlineId);
    const outline = outlines[outlineIndex];
    return {
      code,
      disposition: 'admin_correctable' as const,
      outlineIndex,
      outlineId,
      field: SCENE_REGENERATION_FIELD,
      message: message(outlineId),
      ...(outline?.teachingStage
        ? { flowIndex: outline.teachingStage.flowIndex, stage: outline.teachingStage.key }
        : {}),
    };
  });
}

/** Only a measurement or technical finding on an actual retained board may reopen it. */
function retainedBoardFailure(
  error: unknown,
  retained: GenerationCorrectionOptions['resumeScenes'],
) {
  if (
    !retained ||
    !(error instanceof TeachingPackageError) ||
    error.code !== 'SCENE_RUNTIME_UNAVAILABLE'
  )
    return;
  const isRetainedBoard = (id: string) =>
    !retained.regenerateOutlineIds.includes(id) &&
    retained.scenes.some((scene) => scene.type === 'whiteboard-episode' && scene.outlineId === id);
  if (error instanceof BoardMeasurementError) {
    const outlineId = error.retainedOutlineId;
    if (outlineId && error.element && isRetainedBoard(outlineId))
      return { outlineId, reason: 'تعذّر قياس المشهد المحفوظ (' + error.fault + ')' };
    return;
  }
  const details = error.details;
  if (
    !details ||
    typeof details !== 'object' ||
    !('outlineId' in details) ||
    !('findings' in details) ||
    !Array.isArray(details.findings)
  )
    return;
  const { outlineId, findings } = details;
  if (typeof outlineId !== 'string' || !isRetainedBoard(outlineId)) return;
  const codes = Object.values(WHITEBOARD_CHECKER_CODES).filter((code) =>
    findings.some((finding) => finding?.code === code),
  );
  if (codes.length)
    return { outlineId, reason: 'المشهد المحفوظ يحتاج إصلاحًا (' + codes.join('، ') + ')' };
}

/** Driver errors can surface before a writer, between steps, or during validation. */
function transientResumeFault(error: unknown) {
  for (
    let current = error, depth = 0;
    current instanceof Error && depth < 5;
    current = current.cause, depth++
  ) {
    if (
      current instanceof TeachingPackageError ||
      ('retryable' in current && current.retryable === false)
    )
      return false;
    const code = 'code' in current ? String(current.code) : '';
    if (
      /^(?:08[0-9A-Z]{3}|40P01|40001|55P03|57P0[123]|53300|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|EAI_AGAIN|ENETUNREACH|UND_ERR_(?:SOCKET|CONNECT_TIMEOUT))$/.test(
        code,
      ) ||
      /connection (?:terminated|reset|closed|lost)|timeout exceeded when trying to connect|server closed the connection/i.test(
        current.message,
      )
    )
      return true;
  }
  return false;
}

/** The partial Stage is already persisted. Only retry its checkpoint transaction. */
async function saveInitialWhiteboardCheckpoint(
  pool: ConnectableQueryable,
  attemptId: string,
  stageId: string,
  save: () => ReturnType<typeof pauseAttemptForCorrection>,
) {
  for (let retry = 0; ; retry++) {
    try {
      // Each call checks out a fresh transaction and checks for a prior commit
      // under the item lock. A driver can lose the reply without an error code.
      return await save();
    } catch (error) {
      if (error instanceof TeachingPackageError) throw error;
      if (retry >= 3) {
        // Never route an uncertain checkpoint into failed-run compensation.
        const current = await readCheckpointByAttemptId(pool, attemptId).catch(() => null);
        if (current?.reservedStageId === stageId) return { paused: current.state === 'awaiting' };
        log.error('WHITEBOARD_INITIAL_CHECKPOINT_UNCONFIRMED', {
          attemptId,
          stageId,
          error: describeErrorSafely(error),
        });
        return null;
      }
      await new Promise((resolve) => setTimeout(resolve, 50 * 2 ** retry));
    }
  }
}

/** A resumed board belongs to its checkpoint even before the spend check starts. */
function createResumeRecovery(
  attemptId: string,
  runClaimId: string,
  kafuo: KafuoGenerationContext,
  pool: ConnectableQueryable,
  resume: GenerationCheckpoint | null,
) {
  const teachingMode = resolvedTeachingModeOf(kafuo.teachingMode);
  // Before persistence the resumed stage still belongs to the last checkpoint.
  // Keep it on infrastructure failures or a rejected retained board. Only the
  // latter adds work to the next explicit resume.
  const progress: { retainedDigest?: string; persistedOnResume: Map<string, AppScene> } = {
    persistedOnResume: new Map(),
  };
  const pauseInterruptedResume = async (
    error: unknown,
    retained?: GenerationCorrectionOptions['resumeScenes'],
    lateInfrastructureFailure = false,
  ) => {
    if (teachingMode !== 'whiteboard' || resume?.phase !== 'scenes' || !resume.reservedStageId)
      return false;
    if (error instanceof Error && 'code' in error && error.code === 'EVALUATION_SPEND_REFUSED')
      return false;
    const fault =
      error instanceof WriterLimit && error.code === 'WB_WRITER_TIME'
        ? error.reasonCode
        : error instanceof BoardMeasurementError
          ? error.fault
          : (error instanceof ContentResourceAcquisitionError ||
                error instanceof TeachingModelUnavailableError) &&
              error.retryable
            ? error.code
            : (lateInfrastructureFailure ||
                  error instanceof UnconfirmedStageSave ||
                  transientResumeFault(error)) &&
                error instanceof Error &&
                !(error instanceof TeachingPackageError) &&
                !('retryable' in error && error.retryable === false)
              ? 'WHITEBOARD_RESUME_INTERRUPTED'
              : null;
    const { retainedDigest, persistedOnResume } = progress;
    const broken = retainedBoardFailure(error, retained);
    let sourceRefs = resume.sourceRefs;
    if (error instanceof UnconfirmedStageSave && retainedDigest) {
      sourceRefs = {
        ...sourceRefs,
        unconfirmedStageSave: { before: retainedDigest, expected: error.expected },
      };
    }
    let pending = resume.pendingOutlineIds ?? [];
    // A transport failure after a durable Stage save must not re-queue a
    // completed board or suppress its hash-checked recovery transcript.
    if (persistedOnResume.size) {
      pending = pending.filter((id) => !persistedOnResume.has(id));
      if (sourceRefs.partialWhiteboard) {
        sourceRefs = {
          ...sourceRefs,
          partialWhiteboard: sourceRefs.partialWhiteboard.map((row) => {
            const saved = persistedOnResume.get(row.outlineId);
            if (!saved || !row.pending) return row;
            return {
              ...row,
              pending: false,
              completedSections: [],
              notes: [],
              speech:
                saved.content.type === 'whiteboard-episode'
                  ? saved.content.program.steps.flatMap((step) =>
                      step.sentences.map((sentence) => sentence.text),
                    )
                  : [],
            };
          }),
        };
      }
    }
    if (broken) {
      const outline = resume.outlines.find((o) => o.id === broken.outlineId);
      if (!outline) return false;
      const rows = new Map(sourceRefs.partialWhiteboard?.map((row) => [row.outlineId, row]));
      const saved = rows.get(outline.id);
      rows.set(outline.id, {
        outlineId: outline.id,
        title: outline.title,
        speech: saved?.speech ?? [],
        notes: [broken.reason],
        pending: true,
        completedSections: [],
      });
      sourceRefs = { ...sourceRefs, partialWhiteboard: [...rows.values()] };
      const unresolved = new Set([...pending, outline.id]);
      pending = resume.outlines.filter((o) => unresolved.has(o.id)).map((o) => o.id);
    } else if (!fault) return false;
    const failedBoard = pausedBoardFailure(error, resume.outlines);
    const { reservedStageId } = resume;
    const savePause = () =>
      pauseAttemptForCorrection(
        pool,
        attemptId,
        {
          phase: 'scenes',
          outlines: resume.outlines,
          courseTitle: resume.courseTitle,
          languageDirective: resume.languageDirective,
          repairs: resume.repairs,
          reservedStageId,
          pendingOutlineIds: pending,
          diagnostics: sceneRegenerationDiagnostics(
            resume.outlines,
            pending,
            'WHITEBOARD_PARTIAL',
            (id) => {
              if (!broken && (!failedBoard || failedBoard.outlineId === id))
                return (
                  'تعذّر الاستكمال مؤقتًا. أعد المحاولة من المشاهد المحفوظة (' +
                  (failedBoard?.code ?? fault) +
                  ')'
                );
              if (id === broken?.outlineId) return broken.reason;
              return (
                resume.diagnostics.find((d) => d.outlineId === id)?.message ??
                'المشهد يحتاج استكمالًا'
              );
            },
          ),
        },
        sourceRefs,
        [],
        { runClaimId, expectedCheckpoint: resume.resumedRevision },
      );
    // Retry only this metadata transaction. A lost COMMIT may already have
    // paused the attempt; the transaction rechecks ownership and revision.
    let paused = false;
    for (let retry = 0; ; retry++) {
      try {
        ({ paused } = await savePause());
        break;
      } catch (cause) {
        if (!transientResumeFault(cause)) throw cause;
        if (retry >= 3) {
          // The outcome may be unknown. Never replace a committed pause with
          // a terminal failure or rerun any provider as a recovery action.
          log.error('WHITEBOARD_PAUSE_UNCONFIRMED', { attemptId, revision: resume.revision });
          return true;
        }
        await new Promise((resolve) => setTimeout(resolve, 50 * 2 ** retry));
      }
    }
    log.warn(paused ? 'WHITEBOARD_PARTIAL' : 'WB_CHECKPOINT_NOT_ACTIVE', {
      attemptId,
      fault: fault ?? 'SCENE_RUNTIME_UNAVAILABLE',
      outlineId: broken?.outlineId,
    });
    // A worker that lost its claim must not delete another worker's stage either.
    return true;
  };
  return { progress, pauseInterruptedResume };
}

type LessonArchive = import('./normalized-content-resource').AcquiredNormalizedSource;
function lessonSourceCoverage(
  kafuo: KafuoGenerationContext,
  normalizedSource: LessonArchive | null,
  coverageProfile: string | null | undefined,
  plannerVersion: string | null | undefined,
  pinnedRefs?: GenerationCheckpointSourceRefs,
) {
  const teachingMode = resolvedTeachingModeOf(kafuo.teachingMode);
  const essentialUnitIds = normalizedSource
    ? essentialContentUnitIds(normalizedSource.manifest, kafuo.bookStructure)
    : null;
  // The coverage gate's book map: untyped units with an essential role are
  // required too, so the planner re-plans them before any scene is paid for.
  // g5.v8 (an explicit Teaching Model check): the teacher-parity gates read
  // each check's items and each check / exercise's hidden-step types, measured
  // here from the approved text and pinned on the checkpoint for re-checks.
  const teacherParity = isTeacherParityModel(kafuo.teachingModel);
  // A resume reads the facts its checkpoint pinned, so the engine's exercise
  // selection (`selectExercises`) stays the set the run was planned with.
  const bookFacts =
    teacherParity && kafuo.bookStructure && pinnedRefs?.bookUnitFacts
      ? pinnedRefs.bookUnitFacts
      : teacherParity && kafuo.bookStructure && normalizedSource
        ? // Planner V3: a value in brackets («2) f(4)») is no question of the page.
          (plannerVersion ? plannerUnitFactsOf : bookUnitFactsOf)(
            kafuo.bookStructure,
            retainableContentUnits({ contentUnits: normalizedSource.manifest.contentUnits }).map(
              (unit) => ({ id: unit.unitId, text: unit.normalizedText }),
            ),
            // Lesson 2-5 (g5.v11 only): questions sharing a book line are counted each.
            { inlineQuestions: isGuideAnswerModel(kafuo.teachingModel) },
          )
        : null;
  // g5.v12 (critical items 27 Nov 2026): the lesson's parts, built from the TYPED book
  // (an untyped practice unit is an exercise by now), so the planner's parts list, the
  // coverage gates and the placement all read one map.
  const bookPartMap = bookPartMapFor(
    kafuo.teachingModel,
    kafuo.bookStructure,
    kafuo.learningObjectives,
    kafuo.teachingFlow,
  );
  // g5.v12 (W1.6): every listed part unit and every essential section is required at
  // planning too (F10: 6752, F11: 6763, 6765 and 6770), so each gets a slide before any
  // Scene is paid for, or is named in what blocks the plan. Only a listed unit with
  // retainable text: a figure-only or textless unit has no [[CONTENT_UNIT]] the planner
  // reads and no row a repair or "Generate slide" can plan from, so requiring it would
  // refuse a valid package for good (wave 1 review, H1). Such a unit is named on the
  // attempt instead (`listedUnitsWithoutText`), never dropped silently (EN-8).
  const unitsWithText = normalizedSource
    ? new Set(
        retainableContentUnits({ contentUnits: normalizedSource.manifest.contentUnits }).map(
          (unit) => String(unit.unitId),
        ),
      )
    : null;
  const listedUnitIds = bookPartMap ? listedPartUnitIds(bookPartMap) : [];
  const listedUnitsWithoutText = unitsWithText
    ? listedUnitIds.filter((id) => !unitsWithText.has(id))
    : [];
  // Mathematics whiteboard instruction profile only (D08, D09): ONE classification of
  // label-only units and optional side notes, read by the planner's unit list, the
  // required set below, repair and the pinned checkpoint set. Empty for every other
  // attempt, and on a resume the pinned set is what a correction re-checks.
  const profileCoverage = whiteboardProfileCoverage({
    profile: coverageProfile,
    book: kafuo.bookStructure,
    units: normalizedSource
      ? retainableContentUnits({ contentUnits: normalizedSource.manifest.contentUnits }).map(
          (unit) => ({
            id: unit.unitId,
            role: unit.role,
            subtype: unit.subtype,
            text: unit.normalizedText,
          }),
        )
      : [],
    essentialUnitIds,
  });
  // The units that are cited but never place an episode: a printed section number on any
  // whiteboard attempt, and under a profile the bare example references. Marked here and
  // pinned on the checkpoint, so a correction judges the plan's order on the same map;
  // Submit recomputes the same list from the retained units.
  const placementOnlyIds = bookPartMap
    ? placementOnlyUnitIds({
        whiteboard: teachingMode === 'whiteboard',
        units: (normalizedSource?.manifest.contentUnits ?? []).map((unit) => ({
          id: String(unit.id),
          subtype: unit.subtype,
          text: unit.normalizedText,
        })),
        coverage: profileCoverage,
      }).filter((id) => bookPartMap.units.has(id))
    : [];
  markPlacementOnlyUnits(bookPartMap, placementOnlyIds);
  const taughtUnitIds = bookPartMap
    ? [
        ...new Set([
          ...listedUnitIds.filter(
            (id) => !listedUnitsWithoutText.includes(id) && !profileCoverage.notRequiredIds.has(id),
          ),
          ...(essentialUnitIds ?? []),
        ]),
      ]
    : null;
  // The guide this lesson is written, keyed and graded with: in a Planner V3 lesson, the
  // approved answers only. The projection still reads every record as it was sent.
  const lessonGuide = plannerGuideOf({
    mathPlannerPromptVersion: plannerVersion ?? undefined,
    teacherGuide: kafuo.teacherGuide,
  });
  const parityBook = teacherParityBook(
    taughtUnitIds
      ? requireTaughtUnits(
          requireEssentialUntypedUnits(kafuo.bookStructure, essentialUnitIds),
          taughtUnitIds,
        )
      : requireEssentialUntypedUnits(kafuo.bookStructure, essentialUnitIds),
    kafuo.teachingModel,
    bookFacts,
    // g5.v11 (teacher-guide plan §8.1): the guide marks steer the exercise selection.
    lessonGuide,
    // g5.v13 MATH only (C1/C2): one-slide checks.
    kafuo.subjectCode,
  );
  // Profile only: an explanation episode that also cites a check keeps its ideas' credit.
  const coverageBook =
    parityBook && profileCoverage.explanationKeepsIdeaCredit
      ? { ...parityBook, explanationKeepsIdeaCredit: true as const }
      : parityBook;

  return {
    unitsWithText,
    essentialUnitIds,
    teacherParity,
    bookFacts,
    bookPartMap,
    listedUnitIds,
    listedUnitsWithoutText,
    profileCoverage,
    placementOnlyIds,
    taughtUnitIds,
    lessonGuide,
    coverageBook,
  };
}
function lessonSourceMedia(
  kafuo: KafuoGenerationContext,
  source: Pick<LessonArchive, 'visionImages' | 'normalizedImages'>,
  normalizedSource: LessonArchive | null,
  screenedVisuals: ScreenedSourceImages,
  isMath: boolean,
) {
  const mathLayout =
    isMath && normalizedSource
      ? readMathResolution(normalizedSource.manifest, source.normalizedImages)
      : undefined;
  const offered = (image: (typeof source.normalizedImages)[number]) =>
    !(isMath && normalizedSource?.manifest.mathResolution != null && !mathLayout) &&
    !mathLayout?.excluded.has(image.id) &&
    (!image.recoveredMathCrop || !!mathLayout?.owners.has(image.id));
  // Keep the original screening ledger complete for replay. Narrow only the offered media.
  screenedVisuals.approved = screenedVisuals.approved.map((image) =>
    bindMathImage(image, mathLayout),
  );
  const approvedVisualIds = new Set(
    screenedVisuals.approved.filter(offered).map((image) => image.id),
  );
  // g5.v10 (learner-first plan, an explicit Teaching Model check): the source
  // fixes of `learner-first-source.ts` — the parser's English figure
  // descriptions never reach a prompt (D-6 A). Off for every earlier version.
  const learnerFirst = isLearnerFirstModel(kafuo.teachingModel);
  const approvedVisionImages = source.visionImages
    .filter((image) => approvedVisualIds.has(image.id))
    .map((image) => bindMathImage(image, mathLayout))
    .map((image) =>
      learnerFirst && image.description !== undefined
        ? { ...image, description: providerSafeImageDescription(image.description, kafuo.language) }
        : image,
    );

  return { mathLayout, offered, learnerFirst, approvedVisionImages };
}

// One projection for the actual lesson and a replacement's read-only admission check.
function projectSourceTasks(
  kafuo: KafuoGenerationContext,
  normalizedSource: LessonArchive,
  coverage: ReturnType<typeof lessonSourceCoverage>,
  media: ReturnType<typeof lessonSourceMedia>,
  screenedVisuals: ScreenedSourceImages,
  texts: Map<string, string>,
  askable: ReturnType<typeof askableFacts>,
  guideAnswers: ReturnType<typeof resolveTeacherGuide> | null,
) {
  const { mathLayout, approvedVisionImages, offered } = media;
  const {
    essentialUnitIds,
    bookPartMap,
    listedUnitIds,
    profileCoverage,
    placementOnlyIds,
    taughtUnitIds,
    coverageBook,
  } = coverage;
  if (!bookPartMap || !coverageBook)
    throw new TeachingPackageError('CORRECTION_INCOMPLETE', 'Missing lesson source map');
  const guidanceOf = new Map(
    normalizedSource.manifest.contentUnits.map((unit) => [String(unit.id), unit.mathGuidance]),
  );
  const guidanceSources = mathGuidanceSourcesOf(normalizedSource.manifest);
  const retainedUnits = retainableContentUnits({
    contentUnits: normalizedSource.manifest.contentUnits,
  });
  const attachedFigures = attachedPlannerFigures(
    whiteboardPlannerImages(
      approvedVisionImages,
      retainedUnits.map(({ unitId }) => ({ id: String(unitId) })),
      true,
    ),
    Object.fromEntries(approvedVisionImages.map((image) => [image.id, image.src])),
  );
  const attachedFigureIds = new Set(attachedFigures.map(({ id }) => id));
  // Each figure with its own source record: its bytes and the blocks that carry it.
  const sourceOf = new Map(screenedVisuals.approved.map((image) => [image.id, image]));
  const figures = attachedFigures.map((image) => {
    const own = sourceOf.get(image.id);
    return {
      ...image,
      ...(own?.sha256 ? { sha256: own.sha256 } : {}),
      ...(own?.sourceBlockIds ? { sourceBlockIds: own.sourceBlockIds } : {}),
    };
  });
  // The value the unit rows are stored with, which every later reader takes it from.
  const sourceRevision =
    normalizedSource.manifest.contentRevisionId ??
    kafuo.normalizedContentResource?.contentRevisionId ??
    null;
  const blocksOf = new Map(
    normalizedSource.manifest.contentUnits.map((unit) => [
      String(unit.id),
      (unit.blocks ?? []).map(({ id, orderIndex, text, page, blockType }) => ({
        id,
        page,
        blockType,
        order: orderIndex,
        ...(text !== undefined ? { text } : {}),
      })),
    ]),
  );
  const projection = projectMathPlannerInput({
    layout: mathLayout?.tasks,
    lesson: kafuo.lesson ?? { title: '' },
    subjectCode: kafuo.subjectCode ?? '',
    language: kafuo.language,
    learnerLevel: kafuo.learnerLevel,
    objectives: kafuo.learningObjectives,
    flow: kafuo.teachingFlow,
    book: coverageBook,
    bookParts: bookPartMap,
    units: retainedUnits.map((unit) => ({
      id: String(unit.unitId),
      order: unit.orderIndex,
      title: unit.title ?? null,
      subtype: unit.subtype ?? null,
      text: texts.get(String(unit.unitId)) ?? '',
      blocks: blocksOf.get(String(unit.unitId)) ?? [],
      mathGuidance: guidanceOf.get(String(unit.unitId)),
      guidanceSource: guidanceSources.get(String(unit.unitId)),
    })),
    sourceRevision,
    requiredUnitIds: taughtUnitIds ?? [],
    // The obligation as the book map and the package state it, before a unit without a
    // passage was taken out of the required set above.
    listedUnitIds: [
      ...new Set([
        ...listedUnitIds.filter((id) => !profileCoverage.notRequiredIds.has(id)),
        ...(essentialUnitIds ?? []),
      ]),
    ],
    coverage: profileCoverage,
    placementOnlyIds,
    // What the planning call really attaches: an approved figure that does not fit in it
    // is evidence nobody has seen, so it counts as withheld.
    figures,
    withheldFigures: [
      ...screenedVisuals.withheld.map(({ image }) => bindMathImage(image, mathLayout)),
      ...screenedVisuals.approved.filter((image) => !offered(image) && !image.recoveredMathCrop),
      ...approvedVisionImages
        .filter(({ id }) => !attachedFigureIds.has(id))
        .map((image) => ({ ...image, approved: true as const })),
    ],
    teacherGuide: kafuo.teacherGuide,
    resolvedGuide: guideAnswers,
    factUnits: askable,
    sourceText: annotateBookMarkers(
      stripProviderImageDescriptions(normalizedSource.text, kafuo.language),
      kafuo.bookStructure,
    ),
  });
  // A resumed plan keeps the bindings it was made with. When the plan is a failed
  // predecessor's, admission copied them to this row with its label.
  const advisoryChecks = new Set(
    resolvedTeachingModeOf(kafuo.teachingMode) === 'whiteboard' &&
    isDevelopmentTeachingModel(kafuo.teachingModel) ? questionSourceWarnings(projection) : [],
  );
  const unresolved = new Set([
    ...(mathLayout?.invalidUnitIds ?? []),
    ...projection.unboundHoldUnitIds.filter(id => !advisoryChecks.has(id)),
    ...(projection.input.unprovenFigureTasks ?? []).map((t) => t.unitId),
    ...(mathLayout?.tasks ?? [])
      .filter((t) => t.status === 'review' && t.kind !== 'question')
      .map((t) => t.unitId),
  ]);
  // Keep a cited continuation with its unresolved task. Headings have no scene of their own.
  if (unresolved.size) {
    for (const unit of projection.input.unitMap) {
      if (unit.required && unit.continues && unresolved.has(unit.continues))
        unresolved.add(unit.id);
    }
  }

  return { projection, unresolved, figures, sourceRevision };
}

/** No plan, model, media generation, admission or checkpoint mutation during this check. */
export async function verifyReplacementSource(
  kafuo: KafuoGenerationContext,
  prior: import('@/lib/types/teaching-package').GenerationAttempt,
) {
  const resource = kafuo.normalizedContentResource;
  const previous = prior.inputSnapshot.mathSourceReview;
  if (!resource || !kafuo.bookStructure || !previous?.pendingUnitIds.length) return false;
  const source = await acquireNormalizedContentResource(resource, kafuo.aggregate.learningItem, {
    keepPages: isBookPartPlacementModel(kafuo.teachingModel),
  });
  if (source.measuredSha256 !== resource.checksumSha256) return false;
  const book = withTypedPracticeUnits(
    kafuo.bookStructure,
    source.manifest.contentUnits.map((u) => ({
      id: String(u.id),
      order: u.orderIndex,
      role: u.role,
      subtype: u.subtype ?? null,
    })),
    kafuo.teachingModel,
  );
  if (!book) return false;
  const context = { ...kafuo, bookStructure: book };
  const coverage = lessonSourceCoverage(
    context,
    source,
    prior.inputSnapshot.whiteboardInstructionProfile,
    prior.inputSnapshot.mathPlannerPromptVersion,
  );
  if (!coverage.bookPartMap || !coverage.coverageBook) return false;
  const { getVerdictStore, resolveMoeBrandProfile } =
    await import('@/lib/server/visual-compliance');
  const store = await getVerdictStore();
  const profileId = resolveMoeBrandProfile().id;
  const screened: ScreenedSourceImages = { approved: [], withheld: [] };
  for (const image of source.normalizedImages) {
    const verdict = await store.get(profileId, image.sha256);
    if (verdict?.verdict === 'approved') screened.approved.push(image);
    else
      screened.withheld.push({
        image,
        verdict: verdict ?? {
          profileId,
          checksum: image.sha256,
          verdict: 'unresolved',
          reasons: [],
          method: 'none',
          screenedAt: 0,
        },
      });
  }
  const media = lessonSourceMedia(context, source, source, screened, true);
  if (source.manifest.mathResolution != null && !media.mathLayout) return false;
  const sacredExerciseUnitIds = new Set(
    book.units.filter(isSacredExerciseElement).map((u) => String(u.contentUnitId)),
  );
  const texts = new Map(
    retainableContentUnits(source.manifest).map((unit) => [
      String(unit.unitId),
      sourceUnitPromptText(unit, {
        sacredExerciseUnitIds,
        learnerFirst: media.learnerFirst,
        language: kafuo.language,
      }),
    ]),
  );
  const guide = coverage.lessonGuide
    ? resolveTeacherGuide(teacherGuideSnapshotFacts(coverage.lessonGuide), book, coverage.bookFacts)
    : null;
  const { projection, unresolved } = projectSourceTasks(
    context,
    source,
    coverage,
    media,
    screened,
    texts,
    askableFacts(factUnitsOf(coverage.coverageBook, texts), texts),
    guide,
  );
  if (unresolved.size || !projection.input.unitMap.some((u) => u.required)) return false;
  // Same revision cannot clear a debt simply by omitting a unit or a mandatory check.
  const sameRevision =
    resource.contentRevisionId === prior.inputSnapshot.normalizedContentResource?.contentRevisionId;
  if (
    sameRevision &&
    (previous.pendingUnitIds.some((id) => !texts.get(id)?.trim()) ||
      previous.pendingTaskIds.some((id) => !projection.embeddedHolds.some((h) => h.taskId === id)))
  )
    return false;
  return true;
}

/** The Kafuo two-layer execution path. */
async function runKafuoAttempt(
  attemptId: string,
  runClaimId: string,
  kafuo: KafuoGenerationContext,
  pool: ConnectableQueryable,
  onProgress: (progress: ClassroomGenerationProgress) => Promise<void>,
  resume: GenerationCheckpoint | null,
  { progress, pauseInterruptedResume }: ReturnType<typeof createResumeRecovery>,
): Promise<void> {
  const teachingMode = resolvedTeachingModeOf(kafuo.teachingMode);
  assertWhiteboardModelForMode(teachingMode, kafuo.teachingModel);
  const { persistedOnResume } = progress;
  // Keep transient failures in route and build recording, source acquisition
  // and the snapshot read in the same preflight boundary, before any run.
  const preflight = async () => {
    if (teachingMode === 'whiteboard') await requireBoardRenderer(kafuo.language ?? 'ar-SA');
    // Kafuo Release 1 defers generated games. The generate and resume routes
    // refuse a game-bearing flow first; re-asserted here so no path reaches
    // generation with one. A refusal fails the attempt with its own code.
    assertKafuoFlowWithoutGames(
      {
        key: kafuo.teachingModel.key,
        version: kafuo.teachingModel.version,
        flow: kafuo.teachingFlow,
      },
      'run',
    );

    // Subject route FIRST (plan §7.4): resolved once, before Layer A spends a
    // download and before any model call. A refusal has already failed the
    // attempt; nothing below runs for it.
    const route = await resolveAttemptSubjectRoute(attemptId, runClaimId, kafuo, pool);
    if (route.failed) return;

    // S5.5 / G4: the engine build that runs this attempt, recorded before any model call.
    await recordEngineBuild(pool, attemptId, { sha: engineBuildSha(), resumed: resume !== null });

    // The spoken-language register the run is generated under: derived from the
    // same authoritative language + subject code generation receives, and
    // recorded on the attempt before any model call.
    const speechRegister = resolveSpeechRegisterPolicy({
      language: kafuo.language,
      subjectCode: kafuo.subjectCode,
      // GTP DG2-WP2: register 4 on the development version only.
      teachingModelVersion: kafuo.teachingModel.version,
    });
    if (speechRegister) {
      await recordSpeechRegister(pool, attemptId, {
        policyVersion: speechRegister.version,
        register: speechRegister.register,
        directiveDigest: createHash('sha256')
          .update(speechRegister.directive, 'utf8')
          .digest('hex'),
      });
    }

    // Layer A — one bounded acquisition per attempt, shared by every run.
    // Presence is authoritative: normalized failures never enter the PDF fallback.
    // A resumed attempt re-acquires through the FRESH retrieval URL of the re-sent
    // request (presigned URLs are never persisted) and must measure the very
    // source its corrected candidate was planned from.
    const source = kafuo.normalizedContentResource
      ? await acquireNormalizedContentResource(
          kafuo.normalizedContentResource,
          kafuo.aggregate.learningItem,
          // Page images: only g5.v12's reviewer reads them; every model verifies them.
          { keepPages: isBookPartPlacementModel(kafuo.teachingModel) },
        )
      : await acquireContentResource(kafuo.contentResource, {});
    const attemptRow = await readAttemptById(pool, attemptId);
    return { route, speechRegister, source, attemptRow };
  };
  const prepared = await preflight().catch(async (error: unknown) => {
    if (await pauseInterruptedResume(error)) return;
    throw error;
  });
  if (!prepared) return;
  const { route, speechRegister, source, attemptRow } = prepared;
  const normalizedSource = kafuo.normalizedContentResource
    ? (source as import('@/lib/server/teaching-package/normalized-content-resource').AcquiredNormalizedSource)
    : null;
  const previous = attemptRow?.inputSnapshot.resumeFailedAttemptId;
  // The label admission stored. Every run of this attempt, a correction resume
  // included, reads the same one: a release never changes a lesson midway.
  const profileScope = {
    teachingModel: kafuo.teachingModel,
    subjectCode: kafuo.subjectCode,
    teachingMode,
    teachingFlow: kafuo.teachingFlow,
  };
  // Second review R2-05. What the lesson is required to teach and how its plan's order is
  // read follow the attempt's retained data only, so a first run, a resume, a correction
  // and Submit read one rule at any time. The instructions handed to the planner and the
  // writer also need the approved Skill body to resolve now; when it does not they read
  // the baseline (logged), and the required set is unchanged.
  const coverageProfile = retainedWhiteboardProfile(
    attemptRow?.inputSnapshot.whiteboardInstructionProfile,
    profileScope,
  );
  const boardCapability = retainedWhiteboardBoardCapability(
    attemptRow?.inputSnapshot.whiteboardBoardCapability,
    profileScope,
  );
  // Which Planner prompt the attempt was admitted on. A labelled attempt that cannot honour
  // its label stops here, before any model call: it never plans on the other prompt.
  const mathPlanner = retainedMathPlannerVersion(
    attemptRow?.inputSnapshot.mathPlannerPromptVersion,
    attemptRow?.inputSnapshot.whiteboardInstructionProfile,
    {
      ...profileScope,
      learningItemType: kafuo.aggregate.learningItem.type,
      teachingSkillsContract: kafuo.teachingSkillsContract,
      boardCapability: attemptRow?.inputSnapshot.whiteboardBoardCapability,
    },
  );
  const refuseMathPlanner = (reason: string) =>
    failGenerationAttempt(
      pool,
      attemptId,
      `The attempt cannot be planned with the mathematics Planner it was admitted on (${reason})`,
      { runClaimId, code: MATH_PLANNER_INELIGIBLE, retryable: false },
    );
  if (mathPlanner.refusal) {
    await refuseMathPlanner(mathPlanner.refusal);
    return;
  }
  if (mathPlanner.version) {
    // A fresh plan, a resumed plan and resumed Scenes alike, before any model call: a saved
    // plan does not prove that the Skill its Scenes would be written with is still the same.
    try {
      requireMathPlannerDefinitions({
        profile: attemptRow?.inputSnapshot.whiteboardInstructionProfile,
        teachingModel: kafuo.teachingModel,
        subjectCode: kafuo.subjectCode,
        definitions: [...resolveFlowSkillPolicies(kafuo.teachingFlow).values()],
      });
    } catch (error) {
      log.warn(
        `Teaching package attempt ${attemptId}: the mathematics Planner's Skill is not usable: ${describeErrorSafely(error)}`,
      );
      await refuseMathPlanner('skill_definitions');
      return;
    }
  }
  // Carry eligibility, not a second registry observation. Each consumer checks
  // its governed definitions before emitting any profile text.
  // Recovered admin-corrected plans must keep the exact selection facts
  // used before the scene failure. Never reapply an older outline revision.
  const priorCheckpoint =
    !resume && previous && teachingMode === 'whiteboard'
      ? await readCheckpoint(pool, previous, { tenantId: kafuo.aggregate.tenantId })
      : null;
  const pinnedRefs =
    resume?.sourceRefs ??
    (priorCheckpoint?.state === 'resumed' &&
    attemptRow?.requestDigest &&
    priorCheckpoint.sourceRefs.requestDigest === attemptRow.requestDigest &&
    priorCheckpoint.sourceRefs.measuredSha256 === source.measuredSha256
      ? priorCheckpoint.sourceRefs
      : undefined);
  // Lesson 2-5 (17 Nov 2026, g5.v11 only): a practice unit the book map left untyped
  // («تأكد», a «تدرب» part without its title) is read as the exercise its normalized
  // subtype prints, so its guide answers resolve and the engine may select it. Every
  // reader of the book map below (facts, coverage, selection, attempts, guide) sees it.
  if (isGuideAnswerModel(kafuo.teachingModel) && kafuo.bookStructure && normalizedSource) {
    const original = kafuo.bookStructure;
    const bookStructure = withTypedPracticeUnits(
      kafuo.bookStructure,
      normalizedSource.manifest.contentUnits.map((unit) => ({
        id: String(unit.id),
        order: unit.orderIndex,
        role: unit.role,
        subtype: unit.subtype ?? null,
      })),
      kafuo.teachingModel,
      pinnedRefs,
    );
    let requirement = kafuo.requirement;
    if (bookStructure !== original && isDevelopmentTeachingModel(kafuo.teachingModel)) {
      // Admission composed the suffix before acquisition. Rebuild it from the same
      // map used for selection and validation without changing the request digest.
      const options = {
        teacherParity: isTeacherParityModel(kafuo.teachingModel),
        learnerFirst: isLearnerFirstModel(kafuo.teachingModel),
        bookPartPlacement: isBookPartPlacementModel(kafuo.teachingModel),
        lessonBudget: isLessonBudgetModel(kafuo.teachingModel),
        subjectCode: kafuo.subjectCode,
      };
      const previous = bookStructureRequirement(original, options);
      if (previous && requirement.endsWith(previous)) {
        requirement =
          requirement.slice(0, -previous.length) + bookStructureRequirement(bookStructure, options);
      }
    }
    if (teachingMode === 'whiteboard' && kafuo.teachingFlow[0]?.stage === 'lesson_opener') {
      requirement +=
        '\nThe first episode uses teachingRole orientation and a permitted lesson_opener skill only. An opening hook alone never teaches a required LESSON_OPENER unit. Revisit its situation with the first explanation, cite it there, and connect it to the concept on the board without revealing an unanswered question.';
    }
    kafuo = { ...kafuo, bookStructure, requirement };
  }
  // g5.v12 (wave 1 review, M4): a book map whose parts cannot be laid on the objective
  // blocks fails the attempt closed, before any model call — without it no gate of the
  // book's order, no parts list and no placement could run, and the run would ship the
  // planner's order silently. A book with no part content is not refused.
  const partsRefusal = isBookPartPlacementModel(kafuo.teachingModel)
    ? bookPartMapRefusal(kafuo.bookStructure, kafuo.learningObjectives, kafuo.teachingFlow)
    : null;
  if (partsRefusal) {
    log.warn(`Teaching package attempt ${attemptId} refused: g5.v12 book parts: ${partsRefusal}`);
    await failGenerationAttempt(
      pool,
      attemptId,
      `g5.v12: the lesson's book parts cannot be laid on the Teaching Model Flow's objective blocks (${partsRefusal})`,
      { runClaimId, code: 'TEACHING_MODEL_FLOW_MISMATCH', retryable: false },
    );
    return;
  }
  if (resume) {
    if (source.measuredSha256 !== resume.sourceRefs.measuredSha256) {
      await failGenerationAttempt(
        pool,
        attemptId,
        'the re-acquired source is not the source the corrected candidate was planned from',
        { runClaimId, code: 'CORRECTION_SOURCE_DRIFT', retryable: false },
      );
      return;
    }
  } else {
    await patchSnapshot(pool, attemptId, (snapshot) =>
      normalizedSource
        ? recordNormalizedContentSummary(snapshot, normalizedSource)
        : recordPdfContentSummary(snapshot, source),
    );
    // B1.2: retain the extracted lesson text for question generation after
    // approval. The presigned URL is transient and never stored; this row holds
    // only the extracted text and the measured resource identity.
    await upsertSourceContext(pool, {
      tenantId: kafuo.aggregate.tenantId,
      attemptId,
      contentResourceId: kafuo.contentResource.id,
      measuredSha256: source.measuredSha256,
      text: source.text,
      ...(kafuo.normalizedContentResource
        ? {
            sourceKind: 'kafuo_normalized' as const,
            normalizedPackageId: kafuo.normalizedContentResource.id,
            normalizedSchemaVersion: kafuo.normalizedContentResource.schemaVersion,
            contentRevisionId: kafuo.normalizedContentResource.contentRevisionId,
            parseRunId: kafuo.normalizedContentResource.parseRunId,
            structureProfile: kafuo.normalizedContentResource.structureProfile,
          }
        : { sourceKind: 'pdf_fallback' as const }),
    });
    // Kafuo R1 plan §5.1 (HLP-01/02): retain the approved Content Units this
    // attempt was grounded in — the same units, under the same skip rule, that
    // `adaptNormalizedText` rendered to the model — so Scene-grounded Help can
    // later resolve `sourceContentUnitIds` through version lineage. A PDF
    // fallback has no units and writes nothing.
    if (normalizedSource && kafuo.normalizedContentResource) {
      await upsertContentUnits(pool, {
        tenantId: kafuo.aggregate.tenantId,
        attemptId,
        units: retainableContentUnits({
          contentUnits: normalizedSource.manifest.contentUnits,
          contentRevisionId:
            normalizedSource.manifest.contentRevisionId ??
            kafuo.normalizedContentResource.contentRevisionId,
        }),
      });
    }
  }

  // RSS 7.5.4 — screen source visuals ONCE per attempt, before they are offered.
  // Only approved visuals reach the outline model, materialisation, or a slide;
  // everything else is withheld (fail closed) and the planner is told so. A
  // resumed attempt reuses the verdicts its checkpoint recorded (same bytes,
  // proven by sha256) instead of screening again.
  const stop =
    !resume && previous && teachingMode === 'whiteboard' && attemptRow?.requestDigest
      ? await failedBoardWindow()
      : undefined;
  let screenedVisuals: ScreenedSourceImages;
  if (stop) {
    // Do not convert a refused screening call into a different recovery hash.
    screenedVisuals = { approved: [], withheld: [] };
  } else if (resume && !resume.sourceRefs.deferredBoardScreening) {
    const reused = reuseScreeningVerdicts(
      source.normalizedImages,
      resume.sourceRefs.visualVerdicts,
    );
    if (!reused) {
      await failGenerationAttempt(
        pool,
        attemptId,
        'the re-acquired source visuals differ from those the corrected candidate was planned with',
        { runClaimId, code: 'CORRECTION_SOURCE_DRIFT', retryable: false },
      );
      return;
    }
    screenedVisuals = reused;
  } else {
    screenedVisuals = await screenSourceImages(source.normalizedImages);
  }
  const media = lessonSourceMedia(
    kafuo,
    source,
    normalizedSource,
    screenedVisuals,
    !!mathPlanner.version,
  );
  const { mathLayout, offered, learnerFirst, approvedVisionImages } = media;
  const withheldVisualsNote = withheldSourceVisualsNote(screenedVisuals.withheld);

  // The W6-derived governance mode, consumed as a VALUE (§B.13): the
  // `teachingSkills` marker was parsed once at the single detection point and
  // already lives on this context; nothing below re-tests marker presence.
  const governedByTeachingSkills = kafuo.teachingSkillsContract !== null;

  // Admin correction (plan §3): the one diagnosis context, and the secret-free
  // references a pause pins for its resume. The Content Unit id set is exactly
  // the one the grounding gate uses (every manifest unit), not the retained set.
  const contentUnitIds = normalizedSource
    ? [...manifestContentUnitIds(normalizedSource.manifest)]
    : null;
  const coverage = lessonSourceCoverage(
    kafuo,
    normalizedSource,
    coverageProfile,
    mathPlanner.version,
    pinnedRefs,
  );
  const {
    unitsWithText,
    essentialUnitIds,
    teacherParity,
    bookFacts,
    bookPartMap,
    listedUnitsWithoutText,
    profileCoverage,
    placementOnlyIds,
    taughtUnitIds,
    lessonGuide,
    coverageBook,
  } = coverage;
  if (listedUnitsWithoutText.length > 0) {
    log.warn(
      `Teaching package attempt ${attemptId}: ${listedUnitsWithoutText.length} listed unit(s) of the lesson's parts have no text a slide could teach, so none is required: ${listedUnitsWithoutText.join(', ')}`,
    );
  }
  // g5.v11 only (an explicit Teaching Model check): the approved guide answers, resolved
  // against OUR book items. Null for every other model, and without a book map or guide.
  const guideModel =
    isGuideAnswerModel(kafuo.teachingModel) && lessonGuide && kafuo.bookStructure
      ? { guide: lessonGuide, book: kafuo.bookStructure }
      : null;
  // Owner, 17 Nov 2026: the guide's answer drawings of this lesson's check and exercise
  // units, fetched through the FRESH presigned URLs of the request this run was started
  // or resumed with (never persisted), verified, then screened like the book's images.
  // Fail-soft: a drawing that fails any step is as if never sent; the run goes on. Only a
  // normalized source places guide answers (the guard needs its units), so only it fetches.
  let guideFigures: NormalizedSourceImage[] = [];
  if (!stop && guideModel && normalizedSource) {
    const fetched = await acquireGuideAnswerFigures(guideModel.guide, {
      unitIds: new Set(
        guideModel.book.units
          .filter((unit) => unit.element === 'try_it' || unit.element === 'exercise')
          .map((unit) => String(unit.contentUnitId)),
      ),
    });
    if (fetched.length > 0) {
      try {
        guideFigures = (await screenSourceImages(fetched)).approved;
      } catch {
        log.warn(
          `Teaching package attempt ${attemptId}: the guide's answer drawings could not be screened; left out`,
        );
      }
    }
  }
  const guideAnswers = guideModel
    ? resolveTeacherGuide(
        // The URL-free records: nothing resolved from them can carry a presigned URL.
        teacherGuideSnapshotFacts(guideModel.guide),
        guideModel.book,
        bookFacts,
        { attachedFigureIds: new Set(guideFigures.map((figure) => figure.id)) },
      )
    : null;
  // Only the drawings a resolved item selects ever reach a slide.
  const guideFigureImages = toVisionPdfImages(
    guideFigures.filter((figure) =>
      guideAnswers?.modelAnswers.some((item) => item.figureImageId === figure.id),
    ),
  );
  if (guideAnswers && guideAnswers.unresolved.length > 0) {
    log.warn(
      `Teaching package attempt ${attemptId}: ${guideAnswers.unresolved.length} teacher-guide item(s) match no book item and get no answer: ${guideAnswers.unresolved
        .map((item) => `${item.contentUnitId}/${item.label} (${item.reason})`)
        .join('; ')}`,
    );
  }
  // Essential sections the plan left untaught. They do NOT pause the run: the
  // package finishes as a draft and Submit refuses it until each one has a
  // slide generated for it (`assertEssentialSectionsCovered`). Sticky across a
  // correction pause, so an outline edit can never clear one.
  const coverageGaps = new Set<string>(resume?.sourceRefs.coverageGapUnitIds ?? []);
  const recordCoverageGaps = (outlines: SceneOutline[]) => {
    if (!essentialUnitIds) return;
    for (const id of findUncoveredContentUnits(outlines, essentialUnitIds)) coverageGaps.add(id);
  };
  const isLessonBudget = isLessonBudgetModel(kafuo.teachingModel);
  // Experiment C5.17 (owner, 2 Dec 2026), g5.v13 only: each textbook key concept's official
  // title, read from the book text (`key-concept-titles.ts`), so its first slide carries it.
  const keyConceptTitleMap =
    isLessonBudget && coverageBook && normalizedSource
      ? keyConceptTitles(
          coverageBook.units.map((unit) => ({
            contentUnitId: String(unit.contentUnitId),
            element: unit.element,
          })),
          new Map(
            retainableContentUnits({ contentUnits: normalizedSource.manifest.contentUnits }).map(
              (unit) => [String(unit.unitId), unit.normalizedText] as const,
            ),
          ),
        )
      : new Map<string, KeyConceptTitle>();
  const diagnosisContext: OutlineDiagnosisContext = {
    flow: kafuo.teachingFlow,
    contentUnitIds,
    sourceImages: approvedVisionImages,
    governed: governedByTeachingSkills,
    // g5.v7: a required book element without its slide pauses the run before
    // any scene, naming the element (P-6). Absent for every earlier version.
    ...(coverageBook ? { bookStructure: coverageBook } : {}),
    // g5.v12: the book-order gate (W1.4). Absent on every earlier version.
    ...(bookPartMap ? { bookParts: bookPartMap } : {}),
    // g5.v13: slide outlines may carry narrationPoints (W3, decision D-4).
    ...(isLessonBudget ? { allowNarrationPoints: true } : {}),
  };

  // An admin-corrected recovery keeps its hash-checked scene cache, but the
  // reviewed outline revision always takes precedence over the old plan.

  const recoveryRoute = (policy: ResolvedSubjectPolicy | null | undefined) =>
    policy && [
      policy.policyVersion,
      policy.subjectCode,
      ...[policy.primary, policy.fallback].map((t) => [t.modelString, t.thinking]),
    ];
  const incremental =
    !stop && teachingMode === 'whiteboard' && attemptRow?.requestDigest
      ? await openRecovery(
          pool,
          attemptRow,
          [
            source.measuredSha256,
            speechRegister?.version,
            recoveryRoute(route.policy),
            recoveryRoute(route.planPolicy),
            attemptRow.inputSnapshot.resolvedLlmModel,
            screenedVisuals.approved.map((image) => [image.id, image.sha256]),
            kafuo.teachingModel,
          ],
          previous,
          resume?.phase === 'scenes',
          runClaimId,
          (resume?.phase === 'scenes' && resume.sourceRefs.partialWhiteboard) ||
            resume?.sourceRefs.deferredBoardScreening
            ? (resume.resumedRevision ?? undefined)
            : undefined,
        )
      : undefined;
  const sourceRefsFor = (run: number): GenerationCheckpointSourceRefs => ({
    flowDigest: flowDigestOf(kafuo.teachingFlow),
    requestDigest: attemptRow?.requestDigest ?? null,
    generationRun: run,
    sourceKind: normalizedSource ? 'kafuo_normalized' : 'pdf_fallback',
    contentResourceId: kafuo.contentResource.id,
    measuredSha256: source.measuredSha256,
    ...(kafuo.normalizedContentResource
      ? { normalizedPackageId: kafuo.normalizedContentResource.id }
      : {}),
    contentUnitIds,
    essentialContentUnitIds: essentialUnitIds,
    coverageGapUnitIds: [...coverageGaps],
    // g5.v12 only: the exact set the run required taught, for a correction's re-check.
    ...(taughtUnitIds ? { taughtContentUnitIds: taughtUnitIds } : {}),
    ...(profileCoverage.explanationKeepsIdeaCredit
      ? { explanationKeepsIdeaCredit: true as const }
      : {}),
    // The run's placement-only units, so a correction's order re-check reads the run's map.
    ...(placementOnlyIds.length > 0 ? { placementOnlyUnitIds: placementOnlyIds } : {}),
    ...(bookFacts ? { bookUnitFacts: bookFacts } : {}),
    contentUnits: normalizedSource
      ? normalizedSource.manifest.contentUnits.map((unit) => ({
          id: String(unit.id),
          order: unit.orderIndex,
          title: unit.title ?? null,
          role: unit.role,
          // Lesson 2-5: a correction re-check types the same practice units.
          subtype: unit.subtype ?? null,
        }))
      : [],
    visualVerdicts: {
      approved: screenedVisuals.approved.map((image) => ({ id: image.id, sha256: image.sha256 })),
      withheld: screenedVisuals.withheld.map(({ image, verdict }) => ({
        id: image.id,
        sha256: image.sha256,
        verdict: verdict.verdict,
      })),
    },
    sourceImages: screenedVisuals.approved.map((image) => ({
      id: image.id,
      sha256: image.sha256,
      pageNumber: image.pageNumber,
      ...(image.sourceContentUnitIds ? { sourceContentUnitIds: image.sourceContentUnitIds } : {}),
      ...(image.caption ? { caption: image.caption } : {}),
      ...(image.figureLabel ? { figureLabel: image.figureLabel } : {}),
      ...(image.description ? { description: image.description } : {}),
      ...(image.width !== undefined ? { width: image.width } : {}),
      ...(image.height !== undefined ? { height: image.height } : {}),
    })),
  });

  // No Stage is required to retain a verified recovery plan. A paid resume
  // from this pause follows the normal revision check and explicit renewal.
  if (stop && attemptRow) {
    const plan = await transferredPlanForPause(pool, attemptRow, runClaimId);
    const first = plan.outlines.find((o) => o.type === 'whiteboard-episode') ?? plan.outlines[0]!;
    await pauseAttemptForCorrection(
      pool,
      attemptId,
      {
        ...plan,
        phase: 'outline',
        repairs: [],
        diagnostics: sceneRegenerationDiagnostics(
          plan.outlines,
          [first.id],
          'WHITEBOARD_PARTIAL',
          () => `المشهد يحتاج إصلاحًا (${stop})`,
        ),
      },
      { ...sourceRefsFor(1), deferredBoardScreening: true },
      [],
      { runClaimId },
    );
    return;
  }

  // A `scenes` checkpoint resumes on its retained, unbound Stage: every valid
  // Scene is kept and only the pending outlines are generated again.
  let resumeScenes: GenerationCorrectionOptions['resumeScenes'];
  let recovery = incremental?.recovery;
  if (resume?.phase === 'scenes') {
    const loadRetained = async () => {
      const store = await getOwnerScopedDocumentStore(TEACHING_PACKAGE_STAGE_OWNER);
      return resume.reservedStageId ? store.loadDocument(resume.reservedStageId) : null;
    };
    let retained;
    try {
      retained = await loadRetained();
    } catch (error) {
      if (await pauseInterruptedResume(error, undefined, true)) return;
      throw error;
    }
    if (!retained) {
      await failGenerationAttempt(
        pool,
        attemptId,
        'the retained Stage of the paused attempt is no longer available',
        { runClaimId, code: 'STAGE_NOT_LIVE', retryable: false },
      );
      return;
    }
    if (teachingMode === 'whiteboard') {
      const retainedDigest = stagePersistenceDigest(retained);
      progress.retainedDigest = retainedDigest;
      const uncertain = resume.sourceRefs.unconfirmedStageSave;
      if (uncertain) {
        // Confirm the exact attempted write before suppressing recovery for a
        // rejected board. A rollback leaves the old pending list intact.
        if (retainedDigest === uncertain.expected) {
          for (const scene of retained.scenes) {
            if (scene.outlineId) persistedOnResume.set(scene.outlineId, scene);
          }
        } else if (retainedDigest !== uncertain.before) {
          throw new TeachingPackageError(
            'CORRECTION_SOURCE_DRIFT',
            'Retained Stage changed during save recovery',
          );
        }
        delete resume.sourceRefs.unconfirmedStageSave;
      }
    }
    const manifest = ((
      retained.outline as { sourceVisuals?: SourceVisualManifestEntry[] } | undefined
    )?.sourceVisuals ?? []) as SourceVisualManifestEntry[];
    resumeScenes = {
      stageId: resume.reservedStageId!,
      stage: retained.stage as never,
      scenes: retained.scenes as never,
      regenerateOutlineIds: (resume.pendingOutlineIds ?? []).filter(
        (id) => !persistedOnResume.has(id),
      ),
      sectionRevisions: resume.sourceRefs.sectionRevisions,
      completedSections: new Map(
        resume.sourceRefs.partialWhiteboard?.map((r) => [r.outlineId, r.completedSections]),
      ),
      retainedReports: resume.sourceRefs.retainedReports,
      sourceServingMapping: Object.fromEntries(
        manifest.map((entry) => [entry.id, entry.servingPath] as const),
      ),
      sourceManifest: manifest,
    };
    // A pending board still present in the saved Stage was rejected on resume.
    // Do not replay its old writer response on the next explicit correction.
    // Leave audio, other scenes and the actual checkpoint untouched.
    // Planner V3 sends back a whole board too, for what it leaves out or gives away.
    if (recovery && (resume.sourceRefs.partialWhiteboard || mathPlanner.version)) {
      const pending = new Set(resumeScenes.regenerateOutlineIds);
      const rejected = new Set(
        resumeScenes.scenes
          .filter((s) => s.type === 'whiteboard-episode' && s.outlineId && pending.has(s.outlineId))
          .map((s) => resume.outlines.findIndex((outline) => outline.id === s.outlineId)),
      );
      if (rejected.size) {
        const store = recovery;
        recovery = {
          ...store,
          async read(part) {
            const slot = /^(?:scene|section):(\d+)(?::|$)/.exec(part);
            if (slot && rejected.has(Number(slot[1]))) return null;
            return store.read(part);
          },
        };
      }
    }
  }

  // g5.v8: the exercises block the engine selected, from the same coverage book
  // (map + unit facts) the gate checks it against. Empty for every other model.
  const exerciseBlock = exerciseBlockRequirement(coverageBook, teachingMode === 'whiteboard');
  // Quran and hadith (plan Q-3 to Q-15): the protected quotes of the approved
  // source — the export's `sacred_quotes`, or, from an older backend or a PDF
  // fallback, the ﴿…﴾ spans and attributed hadith found in the text. Every
  // Kafuo run carries the policy (validation, narration and media stripping,
  // pins). Owner decision S-9: the prompts get the FULL block only when the
  // lesson has quotes or its subject route key is ARABIC (Literary Studies
  // routes as ARABIC); every other run gets the one short "never invent a
  // verse or hadith" line. Acquisition already refused a malformed field.
  const sacredQuotes = normalizedSource
    ? sacredQuotesFromManifest(normalizedSource.manifest.contentUnits)
    : detectSacredQuotes({ id: '', normalizedText: source.text });
  // g5.v8 (owner, 4 Nov 2026): verse and hadith items are removed from the
  // book's exercise and «تأكد» check units, shown and spoken. Off otherwise.
  const sacredExerciseScopeOn = teacherParity && kafuo.bookStructure !== undefined;
  const sacredExerciseUnitIds = new Set<string>(
    sacredExerciseScopeOn
      ? kafuo
          .bookStructure!.units.filter(isSacredExerciseElement)
          .map((unit) => String(unit.contentUnitId))
      : [],
  );
  /** A retained unit's prompt text: sacred exercise items out (g5.v8), figure descriptions out (g5.v10). */
  // GT-07 challenge 2: one shared rule (`sourceUnitPromptText`), also used by insertion.
  const promptUnitText = (unit: { unitId: unknown; normalizedText: string }): string =>
    sourceUnitPromptText(unit, { sacredExerciseUnitIds, learnerFirst, language: kafuo.language });
  /** The book-coverage repair's context (g5.v7 gaps; lesson 2-5's missing examples). */
  const coverageRepairContext = (): BookCoverageRepairContext => ({
    ...(teachingMode === 'whiteboard' ? { teachingMode } : {}),
    book: coverageBook!,
    flow: kafuo.teachingFlow,
    units: retainableContentUnits({
      contentUnits: normalizedSource!.manifest.contentUnits,
    }).map((unit) => ({
      id: unit.unitId,
      order: unit.orderIndex,
      role: unit.role,
      subtype: unit.subtype ?? null,
      title: unit.title ?? null,
      // M-3 (4 Nov 2026 rule): the repair planner and the fallback try-it never carry
      // a verse or hadith item (nor, on g5.v10, a parser figure description).
      text: promptUnitText(unit),
    })),
    skillOptions: governedByTeachingSkills
      ? (entry) => plannerSkillOptions(entry, kafuo.teachingFlow)
      : null,
    language: kafuo.language ?? 'ar-SA',
    languageDirective: speechRegister?.directive ?? '',
    visuals: approvedVisionImages,
    diagnose: (candidate) => {
      const diagnosed = diagnoseCandidateOutlines(keepBoundQuizzes(candidate), diagnosisContext);
      recordCoverageGaps(diagnosed.outlines);
      return { outlines: diagnosed.outlines, blocking: diagnosed.blocking };
    },
  });
  // g5.v11 (teacher-guide plan §8.3–8.5): the code check of the approved answers, one
  // guard per run (a re-rolled run starts clean). Its settlements are pinned on the
  // attempt, merged, before any pause (review finding 9), and a resumed run restores them.
  const guideSettlements: GuideAnswerSettlement[] = [];
  // The leak guard's givens and the attempts' question order: the units' prompt text.
  const guideUnitTexts =
    guideAnswers && normalizedSource
      ? new Map(
          retainableContentUnits({ contentUnits: normalizedSource.manifest.contentUnits }).map(
            (unit) => [String(unit.unitId), promptUnitText(unit)] as const,
          ),
        )
      : null;
  // Planner V3: the same texts for the readers of question labels, their values protected.
  const guideLabelTexts =
    guideUnitTexts && mathPlanner.version ? textsWithValuesGuarded(guideUnitTexts) : guideUnitTexts;
  const pinnedGuideSettlements = resume
    ? (attemptRow?.inputSnapshot.guideAnswerSettlements ?? [])
    : [];
  const createRunGuideGuard = (run: number): GuideAnswerGuard | null => {
    if (!guideUnitTexts) return null;
    const guard = createGuideAnswerGuard({
      unitTexts: guideUnitTexts,
      ...(mathPlanner.version ? { strictAttempts: true, questionTextOf: plannerQuestionText } : {}),
      onSettled: (settlement) => {
        guideSettlements.push(settlement);
        log.warn(
          `Teaching package attempt ${attemptId}: outline ${settlement.outlineId} still failed its checked answers (${[
            ...new Set(settlement.findings.map((finding) => finding.code)),
          ].join(', ')}); ${settlement.action}${
            settlement.dropped.length > 0 ? ` ${settlement.dropped.join(', ')}` : ''
          }${
            settlement.removedQuestions.length > 0
              ? ` question(s) ${settlement.removedQuestions.join(', ')}`
              : ''
          }${
            settlement.items.length > 0
              ? ` item(s) ${settlement.items.map((item) => `${item.contentUnitId}/${item.label} ${item.outcome}`).join(', ')}`
              : ''
          }`,
        );
      },
    });
    // A resumed run continues its own settlements (a removed exercise stays removed).
    if (resume)
      guard.restore(pinnedGuideSettlements.filter((record) => record.generationRun === run));
    return guard;
  };
  // g5.v12 (fact coverage): how many paragraph groups each retained unit prints. The
  // planner is asked for one teaching slide per group, so it is told the count: beside the
  // unit in the parts list, and on the unit's own marker.
  // Only a concept unit's: a check's question lines are no paragraphs a slide is planned
  // for (review L8).
  const conceptUnitIds = new Set(
    (kafuo.bookStructure?.units ?? [])
      .filter((unit) => unit.element === 'key_concept' || unit.element === null)
      .map((unit) => String(unit.contentUnitId)),
  );
  const unitParagraphs =
    bookPartMap && normalizedSource
      ? new Map(
          retainableContentUnits({
            contentUnits: normalizedSource.manifest.contentUnits,
          })
            .filter((unit) => conceptUnitIds.has(String(unit.unitId)))
            .map((unit) => [String(unit.unitId), paragraphCountOf(unit.normalizedText)]),
        )
      : null;
  // g5.v12 (review M4): the fact repair round runs ONCE an attempt. When it ran and its
  // plan was kept, the attempt is marked; a corrected-plan resume (a person edited the
  // plan) never runs it again over their edit -- what is still missing is recorded.
  const factsRepaired =
    (attemptRow?.inputSnapshot as { factRepairDone?: unknown } | undefined)?.factRepairDone ===
    true;
  const markFactRepairRound = () =>
    patchSnapshot(pool, attemptId, (snapshot) => ({ ...snapshot, factRepairDone: true })).catch(
      () => {},
    );
  // g5.v12 / g5.v13: the parts in book order, from the typed book — the same map the gates and
  // the placement read — right after the book rules and before the exercises block.
  const isMathLessonBudget = coverageBook?.oneSlideChecks === true;
  // g5.v15 MATH (owner, 3 Dec 2026, D4/D5): the mathematics v5 path (`isMathV5Path`).
  const isMathV5Depth = coverageBook?.mathV5Depth === true;
  // Experiment (owner, 1 Dec 2026): MATH maximum 30 scenes / 30 min; others 20 / 20.
  const lessonBudgetCaps = lessonBudgetLimitsForBook(coverageBook);
  const reservedAttemptQuizzes =
    isLessonBudget && coverageBook
      ? reservedAttemptQuizCount(
          coverageBook,
          bookFacts ?? undefined,
          guideLabelTexts ?? undefined,
          {
            oneSlideChecks: isMathLessonBudget,
          },
        )
      : 0;
  const lessonParts = (profiled: boolean) =>
    bookPartMap
      ? bookPartsRequirement(bookPartMap, kafuo.teachingFlow, unitsWithText, unitParagraphs, {
          ...(isLessonBudget
            ? {
                lessonBudget: true,
                ...(isMathLessonBudget ? { oneSlideChecks: true } : {}),
                ...(isMathV5Depth ? { mathV5Depth: true } : {}),
                reservedAttemptQuizzes,
                maxScenes: lessonBudgetCaps.maxScenes,
              }
            : {}),
          // Profile only: the planner sees which listed units are optional. This is text
          // the planner reads, so it follows the instructions actually in effect.
          ...(profiled && profileCoverage.notRequiredIds.size > 0
            ? {
                labelOnlyUnitIds: profileCoverage.labelOnlyIds,
                optionalSideNoteUnitIds: profileCoverage.optionalSideNoteIds,
              }
            : {}),
        })
      : '';
  // g5.v12 (fact coverage): the retained units' approved text, read once, for the facts
  // the plan's slides must carry.
  let factTexts: Map<string, string> | null = null;
  const factUnitTexts = (): Map<string, string> => {
    factTexts ??= new Map(
      normalizedSource
        ? retainableContentUnits({ contentUnits: normalizedSource.manifest.contentUnits }).map(
            (unit) => [String(unit.unitId), unit.normalizedText] as const,
          )
        : [],
    );
    return factTexts;
  };
  // g5.v12 (fact coverage F-W4): the printed facts of a check quiz's lesson part, so each
  // of its units is a reference the quiz tests (the ones no keyed item tests). Read with the
  // plan's own fact check: the same book, the same text; nowhere else.
  let checkQuizFactUnits: FactUnit[] | null = null;
  const checkQuizFactUnitsOf = (outline: SceneOutline): FactUnit[] => {
    const book = coverageBook?.bookPartPlacement === true ? coverageBook : null;
    if (!book) return [];
    checkQuizFactUnits ??= factUnitsOf(book, factUnitTexts());
    return factUnitsOfParts(book, outline.sourceContentUnitIds, checkQuizFactUnits);
  };
  // g5.v12 (fact coverage F-W2, the written slide; A4): the lesson's fact units, for the
  // check right after a teaching slide's content is written (the quiz's own units, all).
  const lessonFactUnits = (): FactUnit[] => {
    const book = coverageBook?.bookPartPlacement === true ? coverageBook : null;
    if (!book) return [];
    checkQuizFactUnits ??= factUnitsOf(book, factUnitTexts());
    return checkQuizFactUnits;
  };
  // g5.v12 (QZ-2): the retained units' prompt text, read once, for a reference's book question.
  let checkQuizTexts: Map<string, string> | null = null;
  const checkQuizUnitTexts = (): Map<string, string> => {
    checkQuizTexts ??= new Map(
      normalizedSource
        ? retainableContentUnits({ contentUnits: normalizedSource.manifest.contentUnits }).map(
            (unit) => [String(unit.unitId), promptUnitText(unit)] as const,
          )
        : [],
    );
    return checkQuizTexts;
  };
  // Mathematics Planner V3 only (`mathPlannerPromptVersion`): the lesson data its prompt is
  // filled with, and the binding of each quiz to exact book items. Null on every other run.
  const plansAfresh = !resume && !incremental?.plan;
  /** Planner V3: who wrote each outline of the plan in hand. A resume continues its record. */
  let planOrigins: PlanOrigins = attemptRow?.inputSnapshot.mathPlannerCounts?.origins ?? {
    planned: [],
    inserted: {},
  };
  const plannerV3 = await (async () => {
    if (!mathPlanner.version || !normalizedSource || !bookPartMap || !coverageBook) return null;
    const texts = checkQuizUnitTexts();
    const askable = askableFacts(lessonFactUnits(), texts);
    const { projection, unresolved, figures, sourceRevision } = projectSourceTasks(
      kafuo,
      normalizedSource,
      coverage,
      media,
      screenedVisuals,
      texts,
      askable,
      guideAnswers,
    );
    const pendingSource =
      incremental &&
      recovery &&
      plansAfresh &&
      unresolved.size &&
      projection.input.unitMap.some((unit) => unit.required && !unresolved.has(unit.id))
        ? [...unresolved]
        : [];
    const assessments = createMathPlannerAssessments(
      projection.pools,
      plansAfresh ? null : attemptRow?.inputSnapshot.mathPlannerAssessment,
      // What a step of this run recorded, never what an id looks like.
      { isAttempt: (id) => isEngineAttempt(id, planOrigins) },
    );
    const evidence = (): AssessmentEvidence => ({
      guide: guideAnswers,
      guideItems: kafuo.teacherGuide?.items ?? [],
      unitTexts: checkQuizUnitTexts(),
      factUnits: askable,
      figures,
      sourceRevision,
    });
    // The checks printed inside another unit whose exact words and figure are proved.
    const embeddedHolds = embeddedHoldsOf(projection);
    // A run that takes over an earlier one never turns off a guidance block that one had.
    const guided = continueMathGuidance(attemptRow?.inputSnapshot.mathPlannerGuidance, {
      guidance: projection.input.guidance,
      record: projection.guidance,
    });
    return {
      projection,
      // What the coverage rules must know of this book: a title and its task are one check, and
      // applications typed as examples are not separate ideas. A correction and Submit read it
      // from the attempt.
      bookUnits: {
        ...(projection.applicationGroups.length > 0
          ? { applicationGroups: projection.applicationGroups }
          : {}),
        ...(Object.keys(projection.headingTasks).length > 0
          ? { headingTasks: projection.headingTasks }
          : {}),
      },
      pendingSource,
      unresolved,
      // Keep the original obligations in projection. Only a recoverable draft may
      // schedule unaffected scenes. These units are quarantined before any scene work.
      input: {
        ...projection.input,
        guidance: guided.guidance,
        ...(pendingSource.length ? { unprovenFigureTasks: [] } : {}),
      },
      guidance: guided.record,
      assessments,
      evidence,
      embeddedHolds,
      objectives: projection.input.objectiveMap,
    };
  })();
  /**
   * Planner V3: whether every bound quiz of the plan in hand stood as it was accepted when the
   * engine's own steps began. Only then may one of those steps be answered by the quiz as it
   * was accepted; a person's edit is judged as they left it.
   */
  let quizzesAccepted = false;
  const keepBoundQuizzes = (outlines: SceneOutline[]): SceneOutline[] =>
    plannerV3 && quizzesAccepted ? plannerV3.assessments.reapply(outlines) : outlines;
  const noteOrigins = (
    before: readonly SceneOutline[],
    after: readonly SceneOutline[],
    source: InsertionSource,
  ) => {
    if (plannerV3) planOrigins = trackInsertions(before, after, source, planOrigins);
  };
  /** A plan taken up again: its quizzes tied to the book once more, before anything reads it. */
  const takenUp = (outlines: SceneOutline[]): SceneOutline[] => {
    if (!plannerV3) return outlines;
    const inserted = resume?.editLog.some((entry) =>
      entry.operations?.some((op) => (op as { op?: unknown } | null)?.op === 'insert_book_slide'),
    );
    // Only an outline the saved record does not name is new; the others keep their origin.
    const known = new Set([
      ...planOrigins.planned,
      ...Object.keys(planOrigins.inserted),
      ...Object.keys(planOrigins.renamed ?? {}),
    ]);
    noteOrigins(
      outlines.filter(({ id }) => known.has(id)),
      outlines,
      inserted ? 'person' : 'unknown',
    );
    return plannerV3.assessments.resume(outlines);
  };
  if (mathPlanner.version && !plannerV3) {
    await refuseMathPlanner('lesson_data');
    return;
  }
  if (plannerV3 && mathLayout && plannerV3.unresolved.size && !plannerV3.pendingSource.length) {
    await refuseMathPlanner('source_review: ' + [...plannerV3.unresolved].join(', '));
    return;
  }
  if (
    plannerV3 &&
    !plannerV3.pendingSource.length &&
    plannerV3.projection.unboundHoldUnitIds.some(id => plannerV3.unresolved.has(id))
  ) {
    // Its exact words or its figure could not be proved, so nothing would hold the learner's
    // attempt on it. One that is proved is held natively (`math-planner-holds.ts`). A plan
    // taken up again is held to the same: a saved plan proves nothing the lesson lost.
    await refuseMathPlanner(
      `embedded_check_without_hold: ${plannerV3.projection.unboundHoldUnitIds.join(', ')}`,
    );
    return;
  }
  if (plannerV3 && !plansAfresh) {
    // The request's own check of its evidence runs only when a plan is asked for, so a plan
    // taken up again is checked here, before any call and before its record is written again.
    const { lost, changed } = compareEmbeddedHolds(
      attemptRow?.inputSnapshot.mathPlannerAssessment?.embeddedHolds,
      plannerV3.embeddedHolds,
    );
    const holds = [...lost, ...changed].map(({ taskId }) => taskId);
    const figures = (plannerV3.input.unprovenFigureTasks ?? []).map(
      ({ unitId, taskId }) => taskId ?? unitId,
    );
    const { requiredPassageIds, passageTexts } = plannerV3.input;
    const passages = requiredPassageIds.filter((id) => !passageTexts?.[id]?.trim());
    if (holds.length + figures.length + passages.length > 0) {
      const named = (ids: readonly string[]) => ids.join(', ') || 'none';
      await refuseMathPlanner(
        `resume_evidence: checks ${named(holds)}; figures ${named(figures)}; passages ${named(passages)}`,
      );
      return;
    }
  }
  if (plannerV3) {
    const { assessments, guidance, bookUnits } = plannerV3;
    // On the object itself: the gates and the repairs already hold it.
    Object.assign(coverageBook!, bookUnits);
    bookPartMap!.isBoundQuiz = (outlineId) => assessments.bindingOf(outlineId) !== undefined;
    // A new plan, a corrected one and one taken over from a failed attempt are judged alike.
    diagnosisContext.isEnginePractice = (id) => isEngineAttempt(id, planOrigins);
    diagnosisContext.quizBindingIssues = (outlines) => [
      ...assessments.diagnostics(outlines),
      ...embeddedHoldDiagnostics(outlines, plannerV3.embeddedHolds),
      ...plannerPlanIssues(outlines, {
        groupedUnitIds: plannerV3.projection.pools.groupedUnitIds,
        flow: kafuo.teachingFlow,
      }),
    ];
    await patchSnapshot(pool, attemptId, (snapshot) => ({
      ...snapshot,
      mathPlannerGuidance: guidance,
      ...(mathLayout || plannerV3.pendingSource.length
        ? {
            mathSourceReview: {
              digest: mathLayout?.inputDigest ?? source.measuredSha256,
              pendingUnitIds: [...plannerV3.unresolved],
              pendingTaskIds: plannerV3.projection.unboundHoldTaskIds ?? [],
              questions: plannerV3.projection.questionSources ?? [],
              figures: plannerV3.projection.input.unprovenFigureTasks ?? [],
            },
          }
        : {}),
    }));
  }
  // Experiment C5.9 (owner, 2 Dec 2026): where the server assigns `teachingStage` (the
  // same condition that passes `assignPlanFields` below, C5.5), the requirement no longer
  // demands it. Every other run keeps the requirement exactly as built.
  const serverAssignsTeachingStage = isLessonBudget && Boolean(bookPartMap);
  const requirement = serverAssignsTeachingStage
    ? withServerAssignedTeachingStage(kafuo.requirement)
    : kafuo.requirement;
  if (serverAssignsTeachingStage && requirement === kafuo.requirement) {
    log.warn(
      `Teaching package attempt ${attemptId}: the requirement's teachingStage rule was not found once; it is sent unchanged`,
    );
  }
  // Whiteboard Teaching Mode plan v1.2 S1 (WB-C01): the mode used, when admission knows it.
  // No mode, or an `automatic` not yet resolved (PPD-08), gives none.
  const requirementFor = (parts: string) =>
    kafuo.normalizedContentResource
      ? `${requirement}${parts}${exerciseBlock}\n\nFor every outline, return a non-empty machine-readable sourceContentUnitIds array copied exactly from the [[CONTENT_UNIT]] identifiers in the authoritative normalized source.${withheldVisualsNote}`
      : `${requirement}${parts}${exerciseBlock}${withheldVisualsNote}`;
  const execution: GenerationExecutionInput = {
    requirement: requirementFor(lessonParts(false)),
    ...(coverageProfile && profileCoverage.notRequiredIds.size > 0
      ? { whiteboardProfileRequirement: requirementFor(lessonParts(true)) }
      : {}),
    pdfContent: {
      // g5.v7: markers carry each unit's book kind and part; unchanged otherwise.
      // g5.v10 (D-6 A): the parser's figure descriptions are left out first.
      text: annotateBookMarkers(
        learnerFirst ? stripProviderImageDescriptions(source.text, kafuo.language) : source.text,
        kafuo.bookStructure,
        unitParagraphs,
      ),
      images:
        (mathPlanner.version && normalizedSource?.manifest.mathResolution != null) ||
        source.normalizedImages.some((image) => image.recoveredMathCrop)
          ? approvedVisionImages.map((image) => image.src)
          : source.images,
      // Only screened-and-approved source visuals are ever offered.
      pdfImages: approvedVisionImages,
    },
    ...kafuo.generation,
    teachingFlow: kafuo.teachingFlow,
    // Kafuo Release 1 defers generated games: a game the model plans anyway is
    // reported on its outline, and a Scene that would still build one is
    // refused before any widget call — initial, corrected and resumed runs alike.
    prohibitedWidgetTypes: KAFUO_DEFERRED_WIDGET_TYPES,
    sacredText: {
      quotes: sacredQuotes,
      mode: sacredPolicyMode(sacredQuotes, kafuo.subjectCode),
      ...(sacredExerciseScopeOn ? { exerciseUnitIds: [...sacredExerciseUnitIds] } : {}),
    },
    // Owner decision (1 Nov 2026, slide-questions plan rev 2): the check quiz
    // generates its questions like any slide; the reviewer edits them, and the
    // backend saves them in the question bank at approval. So no bank
    // placeholder (`bankCheckQuizzes` is not set); every Kafuo quiz keeps
    // gradable keys.
    keyedQuizzesOnly: true,
    // The authoritative lesson language (`learningItem.language`): generation
    // stamps it on the Stage with the base text direction resolved from it.
    language: kafuo.language,
    // The authoritative subject code (`subjectOffering.code`): generation
    // stamps it on the Stage when it is a known code, so narration can later
    // pick subject-aware pronunciation without guessing from text.
    subjectCode: kafuo.subjectCode,
    learnerLevel: kafuo.learnerLevel,
    // The superadmin-configured narration route (validated at acceptance):
    // generation freezes it on the Stage so the lesson keeps one voice.
    ...(kafuo.ttsRoute ? { ttsRoute: kafuo.ttsRoute } : {}),
    // The mode used (WB-C01): generation stamps it on the Stage, as it does the route above.
    ...(teachingMode ? { teachingMode } : {}),
    ...(coverageProfile && governedByTeachingSkills
      ? { whiteboardInstructionProfile: coverageProfile }
      : {}),
    ...(boardCapability && governedByTeachingSkills
      ? { whiteboardBoardCapability: boardCapability }
      : {}),
    ...(plannerV3
      ? {
          mathPlannerV3: plannerV3.input,
          ...(mathLayout?.concepts.length
            ? {
                conceptDiagrams: mathLayout.concepts,
                materializeConcepts: async (stageId: string, units: Set<string>) => {
                  const approved = screenedVisuals.approved.filter(
                    (im) =>
                      im.recoveredMathCrop &&
                      !mathLayout.excluded.has(im.id) &&
                      !mathLayout.owners.has(im.id) &&
                      mathLayout.concepts.some(
                        (c) => units.has(c.unitId) && c.imageId === im.id && c.sha256 === im.sha256,
                      ),
                  );
                  if (!approved.length) return [];
                  return (await materializeSourceImages(approved, stageId, kafuo.contentResource.id))
                    .manifest;
                },
              }
            : {}),
          ...(mathLayout
            ? {
                ...(whiteboardInstructionFeatures(coverageProfile)?.scopedMathTeaching && {
                  bookPractice: (outline: SceneOutline) =>
                    isBookAttempt(outline, planOrigins, kafuo.bookStructure)
                      ? bookAttemptQuestions(outline, plannerV3.evidence(), kafuo.bookStructure ?? null)
                      : null,
                }),
                mathAttemptMedia: {
                  tasks: plannerV3.projection.taskFigures,
                  evidence: plannerV3.evidence(),
                  isEngineAttempt: (id: string) => isEngineAttempt(id, planOrigins),
                },
              }
            : {}),
          reviewQuestionUnitIds: questionSourceWarnings(plannerV3.projection),
          ...(plannerV3.pendingSource.length
            ? { pendingMathSourceUnitIds: plannerV3.pendingSource }
            : {}),
          planProblems: (outlines: readonly SceneOutline[]) =>
            plannerV3.assessments
              .problemsOf(outlines)
              .map(
                ({ outlineIndex, problems }) =>
                  `entry #${outlineIndex + 1}: ${problems.join(', ')}`,
              ),
          ...(plannerV3.embeddedHolds.length > 0
            ? {
                restorePlannerTurn: (episode, sceneId, outlineId, outlines) =>
                  restoreLearnerTurn(
                    episode,
                    sceneId,
                    outlineId,
                    outlines,
                    plannerV3.embeddedHolds,
                    (id) => checkQuizUnitTexts().get(id),
                    kafuo.teacherGuide?.items,
                  ),
                embeddedCheckUnitsOf: (outline: SceneOutline, outlines: readonly SceneOutline[]) =>
                  embeddedCheckUnitsOf(
                    outline,
                    outlines,
                    plannerV3.embeddedHolds,
                    checkQuizUnitTexts(),
                  ),
              }
            : {}),
        }
      : {}),
    // The prompt contract itself, not just prose on the requirement: this is
    // what makes the outline templates render `sourceContentUnitIds` into the
    // scene schema, the field table, and the closing reminders.
    ...(kafuo.normalizedContentResource ? { normalizedGrounding: true } : {}),
    // The same retained units (same skip rule, same text) the outline prompt
    // read: each teaching slide's content and narration get the ones it cites.
    ...(normalizedSource && kafuo.normalizedContentResource
      ? {
          sourceUnits: retainableContentUnits({
            contentUnits: normalizedSource.manifest.contentUnits,
          }).map((unit) => ({
            id: unit.unitId,
            title: unit.title,
            subtype: unit.subtype,
            // g5.v8 (4 Nov 2026): an exercise or check slide never sets or
            // solves a verse or hadith item, so its unit text drops them.
            // g5.v10: and never carries the parser's figure descriptions.
            text: promptUnitText(unit),
            contentRevisionId: kafuo.normalizedContentResource?.contentRevisionId,
          })),
        }
      : {}),
    // g5.v12 only (critical items 27 Nov 2026, QZ-1 and QZ-6): each quiz is written from
    // the book text of the units it cites, and each try-it slide sets its check's own book
    // lines (never an example's: the answer boundary). Absent for every other version.
    ...(normalizedSource &&
    kafuo.normalizedContentResource &&
    kafuo.bookStructure &&
    isBookPartPlacementModel(kafuo.teachingModel)
      ? {
          bookGroundedQuestions: {
            checkUnitIds: kafuo.bookStructure.units
              .filter((unit) => unit.element === 'try_it')
              .map((unit) => String(unit.contentUnitId)),
          },
        }
      : {}),
    // g5.v12 only (QZ-2, decision Q-AK): each check quiz the question bank imports is keyed
    // from the approved answers of the book items it cites and checked by code. A v12
    // LESSON request carries the matched guide (`teacherGuide`; never a section item);
    // with no reference, or no key verified after the one regeneration, the quiz is
    // dropped as a Scene (decision A-32), so no unverified key reaches a learner or the
    // bank. Absent for every other version.
    ...(isBookPartPlacementModel(kafuo.teachingModel)
      ? {
          checkQuizKeys: plannerV3
            ? {
                // Planner V3: the exact items the plan chose, never what the units it cites
                // hold. A quiz with no binding has no reference and is dropped, as today.
                referencesOf: (outline: SceneOutline) =>
                  isBankedCheckQuiz(outline)
                    ? boundQuizReferences(
                        plannerV3.assessments.bindingOf(outline.id),
                        plannerV3.evidence(),
                      )
                    : null,
                mayDerive: (outline: SceneOutline) =>
                  isConceptualFallback(plannerV3.assessments.bindingOf(outline.id)),
                sourceUnitsOf: (outline: SceneOutline) => {
                  const binding = plannerV3.assessments.bindingOf(outline.id);
                  return binding
                    ? boundQuizSourceUnits(
                        binding,
                        execution.sourceUnits ?? [],
                        plannerV3.evidence(),
                      )
                    : null;
                },
                figuresOf: (outline: SceneOutline) =>
                  boundQuizFigureIds(plannerV3.assessments.bindingOf(outline.id)),
                identityOf: () => (stem, reference, question) =>
                  askedReference(stem, reference, plannerV3.evidence(), question),
                asksConcept: (outline: SceneOutline, question) => {
                  const binding = plannerV3.assessments.bindingOf(outline.id);
                  return (
                    !!binding &&
                    !isRefused(
                      asksConcept(
                        question,
                        boundQuizSourceUnits(
                          binding,
                          execution.sourceUnits ?? [],
                          plannerV3.evidence(),
                        ).map(({ text }) => text),
                      ),
                      null,
                    )
                  );
                },
              }
            : {
                referencesOf: (outline: SceneOutline) =>
                  isBankedCheckQuiz(outline)
                    ? checkQuizReferences(
                        outline,
                        guideAnswers,
                        checkQuizUnitTexts(),
                        // g5.v12 (fact coverage F-W4): the printed facts of its lesson part,
                        // within the room its planned question count has.
                        checkQuizFactUnitsOf(outline),
                        outline.quizConfig?.questionCount,
                        // Experiment (1 Dec 2026): the part's keyed checks and exercises
                        // when the cited units carry no keyed item.
                        coverageBook ?? kafuo.bookStructure ?? undefined,
                      )
                    : null,
              },
        }
      : {}),
    // g5.v12 (fact coverage F-W2, the written slide; A4): right after a teaching slide's
    // content is written, the facts its plan named and its canvas dropped are written once
    // more, with the book's own sentences as the correction. Absent for every other version.
    ...(bookPartMap && coverageBook?.bookPartPlacement === true
      ? { writtenFactUnits: lessonFactUnits() }
      : {}),
    // g5.v8 (teacher-parity plan): solutions write every hidden step on the
    // canvas, and a split unit's textbook image stays on the slide it
    // illustrates. Absent for every earlier version.
    ...(teacherParity
      ? { visibleWorkingSteps: true, findDuplicateSourceVisuals: findSplitUnitDuplicateImages }
      : {}),
    // g5.v10 (learner-first plan W2/W3): canvas and narration rules, the
    // narration check and the digit style. Absent for every earlier version.
    ...(learnerFirst ? { learnerFirst: true } : {}),
    // Quality plan W4: the learner-first visual rules, with the book's exercise units.
    ...(learnerFirst ? { learnerFirstVisuals: learnerFirstVisualsOf(kafuo.bookStructure) } : {}),
    // g5.v13 only (W3, decision D-4): slide outlines may carry narrationPoints.
    ...(isLessonBudget ? { allowNarrationPoints: true } : {}),
    // g5.v13 book-part runs (experiment C5.5, owner 1 Dec 2026): the planner no longer writes
    // `teachingStage`; the server assigns it before the one outline check, from the citations
    // and this map. The placement after the plan stays as the safety net.
    ...(isLessonBudget && bookPartMap
      ? {
          assignPlanFields: (outlines: readonly SceneOutline[]) => {
            // Planner V3: each quiz is tied to its book items first, so its position is its
            // objective's and not the one its citations would suggest.
            const bound = plannerV3?.assessments.bind(outlines);
            if (plannerV3) {
              planOrigins = { planned: plannerV3.assessments.record().planned, inserted: {} };
            }
            const assigned =
              plannerV3 && bound
                ? assignTeachingStages(
                    bound,
                    bookPartMap,
                    kafuo.teachingFlow,
                    plannerV3.assessments.positionOf,
                  )
                : assignTeachingStages(outlines, bookPartMap, kafuo.teachingFlow);
            if (assigned.followedPrevious > 0) {
              log.warn(
                `Teaching package attempt ${attemptId}: ${assigned.followedPrevious} of ${outlines.length} planned outline(s) took the stage of the outline before them (no unit of a lesson part, no check, no block tail)`,
              );
            }
            // Planner V3: a task's proved figure is the server's to assign, like a mandatory
            // fact: a board can only show what its outline selects.
            return plannerV3
              ? withTaskFigures(
                  withMathWorking(
                    assigned.outlines,
                    coverageBook!,
                    checkQuizUnitTexts(),
                    plannerV3.input.exerciseGroups,
                  ),
                  plannerV3.projection.taskFigures,
                )
              : assigned.outlines;
          },
        }
      : {}),
    // Experiment C5.11 (owner, 2 Dec 2026), g5.v13 only: the book's key-concept units, so a
    // slide's formal definitions stand word for word on its canvas, checked by code.
    ...(isLessonBudget && coverageBook && normalizedSource
      ? (() => {
          const keyConceptIds = new Set(
            coverageBook.units
              .filter((unit) => unit.element === 'key_concept')
              .map((unit) => String(unit.contentUnitId)),
          );
          const definitionKeyConcepts = new Map(
            retainableContentUnits({ contentUnits: normalizedSource.manifest.contentUnits })
              .filter((unit) => keyConceptIds.has(String(unit.unitId)))
              .map((unit) => [String(unit.unitId), unit.normalizedText] as const),
          );
          return definitionKeyConcepts.size > 0 ? { definitionKeyConcepts } : {};
        })()
      : {}),
    // Lecture whiteboard plan rev 4 §5.2: a board version and subject (`isBoardTeachingModel`)
    // may teach on the board.
    ...(isBoardTeachingModel(kafuo.teachingModel, kafuo.subjectCode)
      ? { boardTeaching: true }
      : {}),
    // GTP DG4-L2 (d-14): the checked board runs the g5.v16 guard profile.
    ...(isBoardV16Model(kafuo.teachingModel, kafuo.subjectCode) ? { boardV16: true } : {}),
    // g5.v11 only: the approved answers' code check is added per run (`runExecution`).
    // Module 3/4 W1: the governed authority travels as ONE value built here,
    // from the marker alone — `input.governed !== undefined` is the pipeline's
    // single governed-mode predicate (plan §7.1.1). The outline contract
    // boolean and every downstream governance branch derive from it.
    ...(governedByTeachingSkills
      ? {
          governed: {
            contract: kafuo.teachingSkillsContract as string,
            teachingModel: kafuo.teachingModel,
            flow: kafuo.teachingFlow,
          },
        }
      : {}),
    // Kafuo R1 plan §7.4: the subject policy resolved ONCE above travels as a
    // value; `input.modelPolicy !== undefined` is generation's single
    // "subject-routed" predicate, under which every teaching stage runs
    // through the executor and `MODEL_ROUTES` has no effect. The attribution
    // keys every ledger row to this attempt (the run number is stamped per
    // run below); `versionId` stays null because no version is bound yet.
    ...(route.policy
      ? {
          modelPolicy: route.policy,
          // §3c: the planner's outline call and every call made through it.
          ...(route.planPolicy && route.planPolicy !== route.policy
            ? { planPolicy: route.planPolicy }
            : {}),
          attribution: {
            tenantId: kafuo.aggregate.tenantId,
            generationAttemptId: attemptId,
            generationRun: 0,
            learningItemType: kafuo.aggregate.learningItem.type,
            learningItemId: kafuo.aggregate.learningItem.id,
          },
        }
      : {}),
  };

  let lastFailure: { code: string; message: string; retryable: boolean } | null = null;

  // A resume CONTINUES the run its checkpoint belongs to: it is not a new
  // classroom run, so the run counter is not incremented and the ledger keeps
  // the original run number.
  const firstRun = resume ? resume.sourceRefs.generationRun : 1;
  const lastRun = resume ? firstRun : MAX_GENERATION_RUNS;
  for (let run = firstRun; run <= lastRun; run += 1) {
    // A fresh run plans afresh: a discarded run's gaps are not this plan's.
    if (!resume) coverageGaps.clear();
    // g5.v11: a discarded run's settlements are not this run's either.
    guideSettlements.length = 0;
    // g5.v12 (EN-4, EN-5, EN-8): what this run's plan asked for, read off the final plan
    // and kept on the attempt for the reviewer (codes, ids and counts, never book text).
    let reaskUsed = false;
    let reaskViolations: string[] = [];
    let planWarnings: PlanWarning[] = [];
    // g5.v12 (fact coverage): what the plan's one repair round left; a record, never a gate.
    let factCoverage: FactCoverageRecord | null = null;
    // True when this run read the plan's missing facts itself (a resume of an attempt
    // already repaired): its record is the live one, never the first run's (re-check N7).
    let factCoverageFresh = false;
    let untaughtListedUnits: string[] = [];
    const guideGuard = createRunGuideGuard(run);
    // Review finding 9: the attempts this run dropped before a pause stay out.
    const droppedGuideIds = resume
      ? droppedGuideOutlineIds(pinnedGuideSettlements, run)
      : new Set<string>();
    if (!resume) await incrementGenerationRuns(pool, attemptId);
    // §3b (P1): a re-rolled run plans afresh, so a discarded run's fixes leave the
    // snapshot now, even when this run fixes nothing.
    if (!resume && run > 1) {
      await patchSnapshot(pool, attemptId, ({ planReview: _discarded, ...snapshot }) => snapshot);
    }
    // §3b (P1): the plan review's automatic fixes since this run (or this resume)
    // began. Each is kept on the attempt snapshot as it happens (a discarded
    // run's fixes are dropped there), and the whole list goes on a pause's entry.
    const planFixes: PlanReviewFix[] = [];
    const recordPlanFixes = async (
      drafts: readonly PlanFixDraft[],
      /** The AI review's prompt version, recorded with its fixes (P2). */
      promptVersion?: string,
    ): Promise<void> => {
      if (drafts.length === 0) return;
      const recorded = recordedPlanFixes(drafts, run);
      planFixes.push(...recorded);
      log.info(
        `Teaching package attempt ${attemptId} run ${run}: the plan review fixed ${recorded.length} thing(s) in the plan (${[...new Set(recorded.map((fix) => fix.op))].join(', ')})`,
      );
      await patchSnapshot(pool, attemptId, (snapshot) => {
        const previous = snapshot.planReview as
          | { fixes?: PlanReviewFix[]; promptVersion?: string }
          | undefined;
        return {
          ...snapshot,
          planReview: {
            ...withPlanFixes(previous, recorded, run),
            ...(promptVersion
              ? { promptVersion }
              : previous?.promptVersion
                ? { promptVersion: previous.promptVersion }
                : {}),
          },
        };
      });
    };
    // Planner V3: this run's plan, counted by who wrote each outline, with its bindings.
    const plannerPlan: { counts?: MathPlannerPlanCounts } = {};
    quizzesAccepted = false;
    const plannerRecord = () => ({
      ...plannerV3!.assessments.record(),
      bookUnits: plannerV3!.bookUnits,
      ...sealedDuties({
        embeddedHolds: plannerV3!.embeddedHolds,
        taskFigures: plannerV3!.projection.taskFigures,
      }),
    });
    const recordPlannerV3 = (outlines: readonly SceneOutline[]) =>
      patchSnapshot(pool, attemptId, (snapshot) => ({
        ...snapshot,
        mathPlannerAssessment: plannerRecord(),
        mathPlannerCounts: planCounts(outlines, planOrigins, plannerV3!.objectives),
      }));
    // The re-diagnosis the free rule fixes are accepted by: the same diagnosis as
    // the book repair, without the issues a person ignored on the resumed checkpoint.
    const ignoredOnResume = resume ? ignoredIssueKeys(resume.editLog) : null;
    const diagnoseOpen = (candidate: SceneOutline[]) => {
      const diagnosed = diagnoseCandidateOutlines(keepBoundQuizzes(candidate), diagnosisContext);
      return {
        outlines: diagnosed.outlines,
        blocking: ignoredOnResume
          ? diagnosed.blocking.filter((issue) => !ignoredOnResume.has(diagnosticKey(issue)))
          : diagnosed.blocking,
      };
    };
    // g5.v12 (book section order plan, owner 25 Nov 2026): the slides follow the book part
    // by part. Never on a resumed `scenes` checkpoint (its Scenes keep their places), nor
    // on a resumed outline a person re-ordered or re-staged (their correction stands),
    // and kept only when the re-diagnosis finds no issue the planned order did not have.
    const personPlaced = resume ? personPlacedOutlines(resume.editLog) : false;
    const placing = bookPartMap && !resumeScenes && !personPlaced ? bookPartMap : null;
    if (isBookPartPlacementModel(kafuo.teachingModel) && !resumeScenes && !placing) {
      log.warn(
        `Teaching package attempt ${attemptId}: g5.v12 slides keep the planned order (${
          personPlaced ? 'a person placed them' : 'no usable book part map'
        })`,
      );
    }
    // What the run's placements did, kept on the attempt (`bookPartPlacement`, counts and
    // codes only), so a package shows whether g5.v12 placed its slides.
    const placementTotals = {
      times: 0,
      moved: 0,
      restaged: 0,
      regrounded: 0,
      mixed: 0,
      rolledBackFor: [] as string[],
    };
    const notePlacement = (
      placement: BookPartPlacementResult | null,
      rolledBackFor: readonly string[],
    ): void => {
      if (placement) {
        placementTotals.times += 1;
        placementTotals.moved += placement.moved;
        placementTotals.restaged += placement.restaged;
        placementTotals.regrounded += placement.regroundedQuizIds.length;
        placementTotals.mixed += placement.mixedOutlineIds.length;
      }
      placementTotals.rolledBackFor = [
        ...new Set([...placementTotals.rolledBackFor, ...rolledBackFor]),
      ];
    };
    const recordPlacement = async (skipped?: 'person_placed' | 'no_map') =>
      patchSnapshot(pool, attemptId, (snapshot) => ({
        ...snapshot,
        bookPartPlacement: {
          placed: placementTotals.times > 0,
          moved: placementTotals.moved,
          restaged: placementTotals.restaged,
          regroundedQuizzes: placementTotals.regrounded,
          mixedSlides: placementTotals.mixed,
          ...(placementTotals.rolledBackFor.length > 0
            ? { rolledBackFor: placementTotals.rolledBackFor }
            : {}),
          ...(skipped ? { skipped } : {}),
          generationRun: run,
          at: Date.now(),
        },
      })).catch((error) => log.warn('could not record the book-part placement', error));
    const describePlacement = (placement: BookPartPlacementResult): string =>
      `moved ${placement.moved} slide(s), ${placement.restaged} into another objective block, ${placement.regroundedQuizIds.length} check quiz(zes) re-grounded${
        placement.mixedOutlineIds.length > 0
          ? `; ${placement.mixedOutlineIds.length} slide(s) teach parts of two blocks`
          : ''
      }`;
    /**
     * g5.v12 (EN-2, critical items 27 Nov 2026): the placement INSIDE the repair stage —
     * with the rule fixes, and again after the book repair and the plan review, each of
     * which can add or move a slide — so the plan is always placed, and the order gate
     * (the same re-diagnosis) fails closed on what the placement cannot put right.
     * Returns the placed plan with what it leaves open, or `null` when nothing changed.
     */
    const placeInRepair = async (
      candidate: SceneOutline[],
    ): Promise<{ outlines: SceneOutline[]; blocking: OutlineDiagnostic[] } | null> => {
      if (!placing) return null;
      // The placement never fails a run: on any error the plan stays as it is, and the
      // order gate is then left open for the next step (fail closed).
      let placed: PlacedCandidate;
      try {
        // Experiment C5.4: a back-reference to a unit taught alone in its own block does
        // not place the slide that cites it again.
        placed = placeCandidate(
          candidate,
          placing,
          kafuo.teachingFlow,
          diagnoseOpen,
          taughtAloneUnits(candidate, placing),
        );
      } catch (error) {
        log.warn(
          `Teaching package attempt ${attemptId} run ${run}: book-part placement in repair failed; the plan stays as it is`,
          error,
        );
        return null;
      }
      notePlacement(placed.placement, placed.rolledBackFor);
      if (!placed.placement) {
        if (placed.rolledBackFor.length > 0) {
          log.warn(
            `Teaching package attempt ${attemptId} run ${run}: book-part placement in repair skipped (new issues: ${placed.rolledBackFor.join(', ')})`,
          );
        }
        return null;
      }
      log.info(
        `Teaching package attempt ${attemptId} run ${run}: book-part placement in repair ${describePlacement(placed.placement)}`,
      );
      return { outlines: placed.outlines, blocking: placed.blocking };
    };
    /**
     * g5.v12 (EN-4, critical items 27 Nov 2026): whether the planner is asked again. The
     * first answer gets the fixes that need no model — the rule fixes, then the placement
     * — and what is still open is read against what the book repair could still place. A
     * violation of the book's rules that no deterministic fix repairs (an order the
     * placement rolled back, a check asked before its part, a gap no slide places, a
     * check solved before its try-it) is returned to be shown to the planner, ONCE per
     * run. Anything else stays for the book repair and the plan review, as before.
     */
    const reaskPlan = async (outlines: SceneOutline[]): Promise<OutlineDiagnostic[] | null> => {
      if ((!placing && !isLessonBudget) || reaskUsed) return null;
      const violations: OutlineDiagnostic[] = [];
      let candidateOutlines = outlines;
      if (placing) {
        const ruled = applyPlanAutoFixes(outlines, diagnoseOpen(outlines).blocking, {
          flow: kafuo.teachingFlow,
          diagnose: diagnoseOpen,
        });
        // The book repair's own restructures too (a merged check split, a slide of several
        // ideas taken out, a title-only transition dropped), so an order break that only a
        // merged slide made never costs a second planner call (wave 1 review, M2).
        const restructured =
          coverageBook && normalizedSource
            ? restructuredByBookParts(ruled.outlines, coverageRepairContext())
            : ruled.outlines;
        const placed = placeCandidate(
          restructured,
          placing,
          kafuo.teachingFlow,
          diagnoseOpen,
          taughtAloneUnits(restructured, placing),
        );
        candidateOutlines = placed.outlines;
        const left = placed.placement
          ? placed.blocking
          : restructured === ruled.outlines
            ? ruled.blocking
            : diagnoseOpen(restructured).blocking;
        const unplaceable = coverageBook
          ? new Set(
              unplaceableBookGaps(placed.outlines, coverageBook, kafuo.teachingFlow).map(
                (gap) => gap.message,
              ),
            )
          : new Set<string>();
        violations.push(
          ...left.filter(
            (issue) =>
              issue.code === SLIDE_OUT_OF_BOOK_ORDER ||
              issue.code === CHECK_BEFORE_ITS_PART ||
              (issue.code === BOOK_COVERAGE_INCOMPLETE && unplaceable.has(issue.message)),
          ),
        );
      }
      // C3 (g5.v13 scene cap): owner, 2 Dec 2026, an over-budget plan is a warning only. It
      // is logged and never re-plans; the budget warning stays on Submit and Approve.
      if (isLessonBudget) {
        const hardCap = evaluateHardPlanCap(candidateOutlines, reservedAttemptQuizzes, {
          maxScenes: lessonBudgetCaps.maxScenes,
          oneSlideChecks: isMathLessonBudget,
        });
        if (hardCap) {
          log.warn(
            `Teaching package attempt ${attemptId} run ${run}: ${hardCap.code} warning only (${hardCap.message})`,
          );
        }
      }
      if (violations.length === 0) return null;
      reaskUsed = true;
      reaskViolations = violations.map((issue) => issue.code);
      // Recorded at the decision, so a run that then pauses keeps it (wave 1 review, L1).
      // A write that fails never skips the re-ask (re-review N2): the success record
      // writes it again.
      await patchSnapshot(pool, attemptId, (snapshot) => ({
        ...snapshot,
        plannerReask: { asked: true, violations: reaskViolations },
      })).catch((error: unknown) =>
        log.warn(`Teaching package attempt ${attemptId}: could not record the re-ask`, error),
      );
      log.warn(
        `Teaching package attempt ${attemptId} run ${run}: the plan breaks ${violations.length} book rule(s) no deterministic fix repairs (${[...new Set(violations.map((issue) => issue.code))].join(', ')}); the planner is asked once more with them`,
      );
      return violations;
    };
    // The placement of the final plan (after the book examples are planned), or `null`
    // when the plan stays as it is.
    const placeByBookPart = async (planned: SceneOutline[]): Promise<SceneOutline[] | null> => {
      if (!isBookPartPlacementModel(kafuo.teachingModel) || resumeScenes) return null;
      if (!placing) {
        await recordPlacement(personPlaced ? 'person_placed' : 'no_map');
        return null;
      }
      const guarded = placeWithGuard(
        planned,
        placing,
        kafuo.teachingFlow,
        (candidate) => diagnoseOpen(candidate).blocking.map((issue) => issue.code),
        taughtAloneUnits(planned, placing),
      );
      notePlacement(guarded.placement, guarded.rolledBackFor);
      if (guarded.rolledBackFor.length > 0) {
        log.warn(
          `Teaching package attempt ${attemptId}: book-part placement skipped (new issues: ${guarded.rolledBackFor.join(', ')})`,
        );
      } else if (guarded.placement) {
        log.info(
          `Teaching package attempt ${attemptId}: book-part placement ${describePlacement(guarded.placement)}`,
        );
      }
      await recordPlacement();
      return guarded.placement ? guarded.outlines : null;
    };
    // §3b step 2 (P2): what the plan review layer reads. The approved units carry
    // the planner's own prompt text (`promptUnitText`: no verse or hadith item on
    // a g5.v8 run); the book lines name ids, elements and the required mark only.
    const planReviewContext = (): PlanReviewContext => {
      const bookUnits = coverageBook?.units ?? [];
      return {
        phase: 'outline',
        ...(plannerV3
          ? { privateReferences: issuedReferencesOf(plannerV3.assessments.record()) }
          : {}),
        flow: kafuo.teachingFlow,
        units: normalizedSource
          ? retainableContentUnits({
              contentUnits: normalizedSource.manifest.contentUnits,
            }).map((unit) => ({
              id: String(unit.unitId),
              role: unit.role,
              element:
                bookUnits.find((entry) => String(entry.contentUnitId) === String(unit.unitId))
                  ?.element ?? null,
              title: unit.title ?? null,
              text: promptUnitText(unit),
            }))
          : [],
        // Each under its own coverage rule: the book's required units, and the
        // essential sections the submit gate checks.
        requiredUnitIds: bookUnits
          .filter((unit) => unit.required)
          .map((unit) => String(unit.contentUnitId)),
        essentialUnitIds: (essentialUnitIds ?? []).map(String),
        bookSummary:
          bookUnits.length > 0
            ? bookUnits
                .map(
                  (unit) =>
                    `${unit.contentUnitId}: ${unit.element}${unit.required ? ' (required)' : ''}`,
                )
                .join('\n')
            : null,
        language: kafuo.language ?? 'ar-SA',
        languageDirective: speechRegister?.directive ?? '',
        // The run's protected quotes and the S-9 policy mode the planner prompt uses,
        // so an appended key point never rewords or quotes a verse or hadith.
        sacredQuotes,
        sacredMode: sacredPolicyMode(sacredQuotes, kafuo.subjectCode),
        diagnose: diagnoseOpen,
        editContext: {
          phase: 'outline',
          flow: kafuo.teachingFlow,
          sourceRefs: sourceRefsFor(run),
          pendingOutlineIds: null,
          ...(coverageBook ? { bookStructure: coverageBook } : {}),
        },
        // g5.v12 (RV-3): a long unit is judged whole, within the total cap. Every other
        // Teaching Model keeps the 400 / 12,000 caps byte for byte.
        ...(isBookPartPlacementModel(kafuo.teachingModel)
          ? { unitTextCaps: PLAN_REVIEW_V12_UNIT_TEXT_CAPS }
          : {}),
      };
    };
    let phase: string = resumeScenes ? 'generating_scenes' : 'generating_outlines';
    // A resume borrows the checkpoint's Stage. Neither an exception nor a
    // failed post-persistence gate transfers ownership of its saved media.
    let reservedStageId: string | null = null;
    const compensateRun = async (stageId: string | null = reservedStageId) => {
      if (!stageId || stageId === resumeScenes?.stageId) return;
      // A checkpoint COMMIT may have succeeded even when pause() threw.
      // Reacquire the same fences and never clean up the new owner's files.
      const disposable = await nodePostgresTransaction(pool)(async (tx) => {
        await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
          itemLockKey(kafuo.aggregate),
        ]);
        const locked = await readAttemptForUpdate(tx, attemptId, {
          tenantId: kafuo.aggregate.tenantId,
          runClaimId,
        });
        if (locked?.status !== 'running') return false;
        if (await retireUnboundStage(tx, stageId, attemptId)) return true;
        // A freshly minted id that failed before persistence has no row yet.
        if (stageId !== reservedStageId) return false;
        const present = await tx.query('SELECT 1 FROM document_stages WHERE id = $1', [stageId]);
        return present.rows.length === 0;
      }).catch(() => false);
      if (disposable) await removeStageMediaDir(stageId);
    };
    const sink = createTeachingPackagePersistenceSink(attemptId);
    const trackingSink = {
      reserve: sink.reserve.bind(sink),
      persist: sink.persist.bind(sink),
      release: sink.release.bind(sink),
    };
    if (resumeScenes && teachingMode === 'whiteboard') {
      const retainedId = resumeScenes.stageId;
      trackingSink.persist = async (data, baseUrl) => {
        const saved = await sink.persist(data, baseUrl);
        if (saved.id === retainedId) {
          for (const scene of saved.scenes) {
            if (scene.outlineId) persistedOnResume.set(scene.outlineId, scene as AppScene);
          }
        }
        return saved;
      };
    }
    const originalReserve = trackingSink.reserve;
    trackingSink.reserve = async (buildStage) => {
      const reserved = await originalReserve(buildStage);
      reservedStageId = reserved.id;
      // Page images (contract page-images-export-contract-2026-11-27.md §4.2), g5.v12
      // only: the export's whole book pages go into this Stage's media folder for the
      // package reviewer (a failed run's folder goes with its pages). Best effort: a
      // failed write leaves the reviewer the crops; generation never reads them.
      const pages = normalizedSource?.pages ?? [];
      if (pages.length > 0 && isBookPartPlacementModel(kafuo.teachingModel)) {
        await materializeSourcePages(pages, reserved.id).catch((error) =>
          log.warn(
            `attempt ${attemptId}: the book pages were not stored; the reviewer uses the crops`,
            JSON.stringify(describeErrorSafely(error)),
          ),
        );
      }
      return reserved;
    };

    try {
      await onProgress({
        step: resumeScenes ? 'generating_scenes' : 'generating_outlines',
        progress: resumeScenes ? 31 : 15,
        message: resume
          ? `Resuming generation run ${run}/${MAX_GENERATION_RUNS} after admin correction`
          : `Generation run ${run}/${MAX_GENERATION_RUNS}`,
        scenesGenerated: 0,
      });

      const attributed: GenerationExecutionInput = execution.attribution
        ? { ...execution, attribution: { ...execution.attribution, generationRun: run } }
        : execution;
      // g5.v11 only: the approved answers' code check (absent for every other model).
      // Owner, 17 Nov 2026: with it, the guide's answer drawings for the solution slides
      // (in memory only; never offered to the planner).
      const runExecution: GenerationExecutionInput = guideGuard
        ? {
            ...attributed,
            guideAnswerGuard: guideGuard,
            ...(guideFigureImages.length > 0 ? { guideAnswerFigures: guideFigureImages } : {}),
          }
        : attributed;
      const result = await generateClassroom(runExecution, {
        baseUrl: '',
        persistence: trackingSink,
        recovery,
        retainPartialWhiteboard: !!incremental,
        // Keep package-level start and completion authoritative. Scene titles
        // and provider messages do not belong in the public progress record.
        onProgress: async (event) => {
          if (event.step === 'initializing' || event.step === 'completed') return;
          phase = event.step;
          await onProgress({
            ...event,
            progress: Math.max(resumeScenes ? 31 : 15, event.progress),
            message: event.totalScenes
              ? `Generated ${event.scenesGenerated}/${event.totalScenes} scenes`
              : `Generation run ${run}/${MAX_GENERATION_RUNS}`,
          });
        },
        // Stage-1 AUTHORITY gate — the BR-TS-048 fail-closed point (Module 2 W8).
        // It fires after outlines and BEFORE `sink.reserve`: policy completeness
        // (SKILL_POLICY_REQUIRED) and exact-version resolution of the flow's own
        // Skill Policies (SKILL_NOT_FOUND / SKILL_VERSION_UNRESOLVED) are
        // authority data, so these refusals stay terminal. An invalid policy never
        // reaches this depth — the single parse seam refused it before the attempt
        // existed — and no unrestricted-catalog fallback exists.
        ...(governedByTeachingSkills
          ? {
              validateOutlines: () => {
                requireCompleteFlowPolicies(kafuo.teachingFlow, {
                  stageKeys: kafuo.teachingFlow.map((entry) => entry.stage),
                });
                resolveFlowSkillPolicies(kafuo.teachingFlow);
              },
            }
          : {}),
        // The model's ANSWER checks — Content-Unit grounding and Teaching Skill
        // selections, beside the package's classification/flow analysis — are
        // admin-correctable: a candidate that fails them pauses the attempt
        // (plan §3.2) instead of failing it, still before any reservation.
        correction: {
          isEnginePractice: diagnosisContext.isEnginePractice,
          // An issue a person ignored on the checkpoint this run resumes.
          ...(resume
            ? {
                isIgnoredIssue: (() => {
                  const ignored = ignoredIssueKeys(resume.editLog);
                  return (issue: OutlineDiagnostic) => ignored.has(diagnosticKey(issue));
                })(),
              }
            : {}),
          // Lesson 306 (F-2): a g5.v7 / g5.v8 plan citing fewer than half of
          // the required units the planner could see is a broken answer,
          // re-rolled once before any coverage repair.
          ...(coverageBook
            ? {
                requiredBookUnitIds: plannerVisibleRequiredUnitIds(
                  coverageBook,
                  (execution.pdfContent?.text ?? '').substring(0, MAX_PDF_CONTENT_CHARS),
                ),
              }
            : {}),
          // Lesson 306 (F-1): every repaired / unparsable / refused outline
          // answer is kept (capped) on the attempt, whatever the run's outcome.
          onOutlineAnswer: (capture) =>
            patchSnapshot(pool, attemptId, (snapshot) => ({
              ...snapshot,
              outlineAnswerDiagnostics: [
                ...((snapshot.outlineAnswerDiagnostics as unknown[] | undefined) ?? []),
                { ...capture, generationRun: run, at: Date.now() },
              ].slice(-MAX_OUTLINE_ANSWER_DIAGNOSTICS),
            })),
          // A Content Unit id the planner copied into learner text is removed
          // before any Scene is generated (staging lesson 426, 4 Nov 2026).
          ...(normalizedSource
            ? {
                finalizeOutlines: (outlines: SceneOutline[]) => {
                  const final = stripContentUnitIdLabels(
                    // Again on the final plan: a repair, a refinement or a person may have
                    // added an episode or let go of a figure since the plan was read.
                    plannerV3
                      ? withTaskFigures(outlines, plannerV3.projection.taskFigures)
                      : outlines,
                    normalizedSource.manifest.contentUnits.map((unit) => unit.id),
                  );
                  // g5.v10 (learner-first plan W1, D-11): the learner's attempt
                  // before every solution, placed by the engine after the gates.
                  // Idempotent, so a resumed outline gets nothing twice.
                  if (!learnerFirst) return final;
                  const slideQuestions = coverageBook?.teacherParity
                    ? selectExercises(coverageBook, coverageBook.unitFacts)?.slideQuestions
                    : undefined;
                  // g5.v11 (re-review finding 2): a resumed outline's guide blocks are
                  // taken out first, so an attempt never copies a key its slide carried
                  // under an earlier role; they are rebuilt below for the current roles.
                  const kept = keepBoundQuizzes(final);
                  const planned = guideAnswers && guideGuard ? withoutGuideAnswers(kept) : kept;
                  const bookTexts = new Map(
                    retainableContentUnits({
                      contentUnits: normalizedSource.manifest.contentUnits,
                    }).map((unit) => [String(unit.unitId), promptUnitText(unit)] as const),
                  );
                  const inserted = insertAttemptQuizzes(planned, kafuo.bookStructure, {
                    facts: bookFacts,
                    // An exercise attempt asks the book's own question lines (no answers).
                    // Match readAttempt even for older sources without a layout manifest.
                    // Planner V3 asks «f(4)» whole: what comes back is restored below.
                    unitTexts: mathPlanner.version
                      ? textsWithValuesGuarded(attemptBookTexts(bookTexts))
                      : bookTexts,
                    separateAppliedProblems: !!mathPlanner.version,
                    wholeUnitAttempt: mathPlanner.version ? determinantAttempt : undefined,
                    ...(coverageBook?.teacherParity
                      ? { exerciseSlideQuestions: slideQuestions }
                      : {}),
                    ...(droppedGuideIds.size > 0 ? { skipAttemptIds: droppedGuideIds } : {}),
                    // Lesson 2-5 (g5.v11 only): ex 14 on the line of ex 13 gets its own try.
                    ...(isGuideAnswerModel(kafuo.teachingModel) ? { inlineQuestions: true } : {}),
                    // Experiment (owner, 1 Dec 2026): each keyed lettered part (Q12a, Q12c)
                    // is its own attempt question, as `guideOutlinePlans` binds it.
                    ...(guideAnswers && guideGuard
                      ? { keyedParts: keyedExercisePartsOf(guideAnswers.keyed) }
                      : {}),
                    // g5.v12 (owner, 26 Nov 2026): an attempt asks only from the book's own
                    // question text; with none, no attempt (never an invented question).
                    ...(isBookPartPlacementModel(kafuo.teachingModel)
                      ? { bookTextOnly: true }
                      : {}),
                    ...(isLessonBudget ? { lessonBudget: true } : {}),
                    ...(isMathLessonBudget ? { oneSlideChecks: true } : {}),
                  });
                  const withAttempts = mathPlanner.version
                    ? withAttemptsRestored(planned, inserted)
                    : inserted;
                  if (plannerV3) {
                    noteOrigins(planned, withAttempts, 'attempt');
                    const counts = planCounts(withAttempts, planOrigins, plannerV3.objectives);
                    plannerPlan.counts = counts;
                    if (counts.advisory !== 'within') {
                      log.warn(
                        `Teaching package attempt ${attemptId}: ${counts.authored} authored outline(s), ${counts.advisory} the ${counts.target.min}-${counts.target.max} target (recorded, never a gate)`,
                      );
                    }
                  }
                  // g5.v11 (plan §8): the approved answers go to the solution slides and
                  // the attempts' hidden keys, never to a try-it slide. Rebuilt on every
                  // outline from the current plans (re-review finding 2); a resumed run's
                  // settled items (D-19) stay without them, its removed ones left out.
                  if (!guideAnswers || !kafuo.bookStructure || !guideGuard) return withAttempts;
                  const plans = guideOutlinePlans(withAttempts, kafuo.bookStructure, guideAnswers, {
                    ...(slideQuestions ? { slideQuestions } : {}),
                    facts: bookFacts,
                    ...(guideLabelTexts ? { unitTexts: guideLabelTexts } : {}),
                    ...(isMathLessonBudget ? { oneSlideChecks: true } : {}),
                  });
                  guideGuard.usePlans(plans);
                  // Owner (17 Nov 2026): a proof or «إجابة ممكنة» item a solution slide
                  // solves gets a written attempt question before it (engine-written).
                  const written = guideWrittenAttempts(withAttempts, plans, {
                    guideId: guideAnswers.guideId,
                    unitTexts: guideLabelTexts ?? new Map(),
                  });
                  guideGuard.useWrittenAttempts(
                    mathPlanner.version ? withWrittenRestored(written) : written,
                  );
                  return injectGuideAnswers(
                    withAttempts,
                    guideGuard.effectivePlans(),
                    guideGuard.leftOut(),
                  );
                },
              }
            : {}),
          collectOutlineIssues: (outlines: SceneOutline[]) => {
            recordCoverageGaps(outlines);
            // g5.v7's book-coverage check rides `diagnosisContext.bookStructure`.
            const issues = appOutlineDiagnostics(outlines, diagnosisContext);
            // Planner V3: pinned before anything can pause the run, so a resume or a
            // regeneration writes each quiz from the same book items.
            if (!plannerV3) return issues;
            quizzesAccepted = !plannerV3.assessments
              .problemsOf(outlines)
              .some(({ problems }) => problems.includes('changed_after_binding'));
            return recordPlannerV3(outlines).then(() => issues);
          },
          // §3b step 1 (P1, owner 22 Nov 2026): the free rule fixes, with no model
          // call, before the book repair: a slide moved to the place the flow
          // dictates, a teaching stage whose key names one flow position. Each
          // step is kept only when it adds no new finding, and each fix is recorded.
          // g5.v12 (EN-2): the book-part placement runs here too, right after the rule
          // fixes, so no plan blocks on the order gate before the placement had its turn.
          autoFixOutlines: async (outlines: SceneOutline[], blocking: OutlineDiagnostic[]) => {
            const fixed = applyPlanAutoFixes(outlines, blocking, {
              flow: kafuo.teachingFlow,
              diagnose: diagnoseOpen,
            });
            const placed = await placeInRepair(fixed.outlines);
            if (fixed.fixes.length === 0 && !placed) return null;
            if (fixed.fixes.length > 0) await recordPlanFixes(fixed.fixes);
            return placed ?? { outlines: fixed.outlines, blocking: fixed.blocking };
          },
          // g5.v12 (EN-4) + g5.v13 (C3 hard 20-scene cap): one bounded re-ask of the planner
          // with the book-rule or hard-cap violations no deterministic fix repairs.
          ...(placing || isLessonBudget ? { reaskPlan } : {}),
          // g5.v7 (P-6): a slide the book-coverage gate found missing is
          // re-planned before the run pauses for a person; anything still
          // open after two rounds pauses exactly as before.
          // Lesson 2-5 (17 Nov 2026, g5.v11): a book example with no slide of its own
          // before its check (only a check's slides cite it) is planned once, after the
          // gates passed; one the plan cannot place is logged — never a pause.
          // g5.v12 (book section order plan): then every teaching slide is placed in book
          // order, inside the objective block that owns its part, and the result is kept
          // on the attempt.
          ...((coverageBook?.examplesKept || bookPartMap) && normalizedSource
            ? {
                refineOutlines: async (outlines: SceneOutline[], modelCall: AICallFn) => {
                  const aiCall = plannerV3
                    ? withoutReferencesIn(
                        modelCall,
                        issuedReferencesOf(plannerV3.assessments.record()),
                      )
                    : modelCall;
                  const refineExamples = async (): Promise<SceneOutline[] | null> => {
                    if (!coverageBook?.examplesKept) return null;
                    const missing = missingExampleGaps(outlines, coverageBook);
                    if (missing.length === 0) return null;
                    const repaired = await repairBookCoverageGaps(
                      outlines,
                      [
                        {
                          code: BOOK_COVERAGE_INCOMPLETE,
                          disposition: 'admin_correctable',
                          field: 'sourceContentUnitIds',
                          message: missing.map((gap) => gap.message).join('; '),
                        },
                      ],
                      aiCall,
                      coverageRepairContext(),
                      { examples: true },
                    );
                    // A new slide that makes the plan fail a gate is rolled back.
                    const kept = repaired.inserted > 0 && repaired.blocking.length === 0;
                    const left = missingExampleGaps(
                      kept ? repaired.outlines : outlines,
                      coverageBook,
                    );
                    if (left.length > 0) {
                      log.warn(
                        `Teaching package attempt ${attemptId}: ${left.length} book example(s) still have no slide of their own before their check${
                          repaired.inserted > 0 && !kept
                            ? ' (the inserted slide failed a gate and was rolled back)'
                            : ''
                        }: ${left.map((gap) => gap.unit.contentUnitId).join(', ')}`,
                      );
                    }
                    if (kept) {
                      log.info(
                        `Teaching package attempt ${attemptId}: ${repaired.inserted} book example slide(s) planned before their check`,
                      );
                      // §3b (P1): recorded like every other automatic change to the plan.
                      await recordPlanFixes(bookRepairFixes(outlines, repaired.outlines));
                    }
                    return kept ? repaired.outlines : null;
                  };
                  // g5.v12 (fact coverage): one repair round on the placed plan, for the
                  // printed facts no slide carries (`book-fact-repair.ts`). A repair that
                  // makes the plan fail a gate is rolled back; what is still missing is
                  // kept on the attempt for the reviewer. Never a gate.
                  const refineFacts = async (
                    plan: SceneOutline[],
                  ): Promise<SceneOutline[] | null> => {
                    const book = coverageBook!;
                    const texts = factUnitTexts();
                    try {
                      const checked = factUnitsOf(book, texts).reduce(
                        (sum, { facts }) => sum + facts.length,
                        0,
                      );
                      const includeNarrationPoints = book.lessonBudget === true;
                      const gaps = factGapsInPlan(plan, book, texts, { includeNarrationPoints });
                      if (gaps.length === 0) {
                        factCoverage = {
                          checked,
                          taught: checked,
                          missing: [],
                          amended: 0,
                          inserted: 0,
                        };
                        return null;
                      }
                      if (factsRepaired) {
                        // Review M4: the round already ran for this attempt. Nothing is
                        // repaired a second time over a person's edit; what is still
                        // missing is recorded for the reviewer.
                        factCoverageFresh = true;
                        factCoverage = {
                          checked,
                          taught: checked - gaps.length,
                          missing: gaps.map((gap) => ({
                            unitId: gap.unitId,
                            groupIndex: gap.groupIndex,
                            kind: gap.fact.kind,
                            fact: gap.fact.text,
                          })),
                          amended: 0,
                          inserted: 0,
                        };
                        return null;
                      }
                      const repaired = await repairFactGaps(
                        plan,
                        gaps,
                        aiCall,
                        coverageRepairContext(),
                        texts,
                      );
                      const kept =
                        repaired.amended + repaired.inserted > 0 && repaired.blocking.length === 0;
                      const left = factGapsInPlan(kept ? repaired.outlines : plan, book, texts, {
                        includeNarrationPoints,
                      });
                      factCoverage = {
                        checked,
                        taught: checked - left.length,
                        missing: left.map((gap) => ({
                          unitId: gap.unitId,
                          groupIndex: gap.groupIndex,
                          kind: gap.fact.kind,
                          fact: gap.fact.text,
                        })),
                        amended: kept ? repaired.amended : 0,
                        inserted: kept ? repaired.inserted : 0,
                        ...(kept && repaired.warnings?.length
                          ? { warnings: repaired.warnings }
                          : {}),
                      };
                      if (left.length > 0) {
                        // Units only: a fact is lesson text and is never logged.
                        const units = [...new Set(left.map((gap) => gap.unitId))];
                        log.warn(
                          `Teaching package attempt ${attemptId}: ${left.length} of ${checked} printed fact(s) no slide carries after the repair round (recorded for the reviewer): units ${units.join(', ')}`,
                        );
                      }
                      if (!kept) return null;
                      // Review M4: the round ran and its plan was kept -- once an attempt.
                      await markFactRepairRound();
                      // §3b (P1): each sentence it added and each slide it inserted is recorded.
                      await recordPlanFixes(bookRepairFixes(plan, repaired.outlines));
                      // An inserted slide is placed in book order like any other; on any
                      // error the repaired order stays.
                      return (
                        (await placeByBookPart(repaired.outlines).catch(() => null)) ??
                        repaired.outlines
                      );
                    } catch (error) {
                      log.warn(
                        `Teaching package attempt ${attemptId}: the fact coverage repair failed; the plan stays as it was`,
                        error,
                      );
                      return null;
                    }
                  };
                  const examples = await refineExamples();
                  // The placement never fails a run: on any error the planned order stays.
                  const place = async (candidate: SceneOutline[]): Promise<SceneOutline[] | null> =>
                    placeByBookPart(candidate).catch((error) => {
                      log.warn(
                        `Teaching package attempt ${attemptId}: book-part placement failed; the planned order stays`,
                        error,
                      );
                      return null;
                    });
                  const placed = await place(examples ?? outlines);
                  const final = placed ?? examples ?? outlines;
                  const afterFacts =
                    bookPartMap && coverageBook?.bookPartPlacement === true
                      ? await refineFacts(final)
                      : null;
                  const afterFactsPlan = afterFacts ?? final;
                  // I1 (g5.v13 only): remove duplicated cross-part mechanism explanations
                  // when another book part's unit prints them as body text and teaches them.
                  const crossPartDeduped = isLessonBudget
                    ? dedupeCrossPartPrintedFacts(afterFactsPlan, coverageBook, factUnitTexts())
                    : null;
                  if (crossPartDeduped && crossPartDeduped.removed > 0) {
                    log.info(
                      `Teaching package attempt ${attemptId}: I1 cross-part dedupe removed ${crossPartDeduped.removed} duplicated mechanism line(s)`,
                    );
                  }
                  const settled =
                    crossPartDeduped && crossPartDeduped.removed > 0
                      ? crossPartDeduped.outlines
                      : afterFactsPlan;
                  // g5.v12 (EN-8): a listed unit of the lesson's parts with no teaching
                  // slide of its own is never skipped silently. The plan cannot reach a
                  // Scene while such a unit is a blocking gap, so this is one a person
                  // accepted: it is named in the log and kept on the attempt for the
                  // reviewer. Read off the parts map, so it holds on a resumed plan a
                  // person placed too (the placement itself stands down there).
                  if (bookPartMap && coverageBook) {
                    untaughtListedUnits = untaughtListedPartUnits(
                      settled,
                      bookPartMap,
                      coverageBook,
                    );
                    if (untaughtListedUnits.length > 0) {
                      log.warn(
                        `Teaching package attempt ${attemptId}: ${untaughtListedUnits.length} listed unit(s) of the lesson's parts have no teaching slide: ${untaughtListedUnits.join(', ')}`,
                      );
                    }
                  }
                  // g5.v12 (EN-5): the rules the owner chose to warn on, read off the
                  // final plan (never its Scenes) and kept for the reviewer.
                  if (coverageBook?.bookPartPlacement === true) {
                    planWarnings = bookPartPlacementWarnings(settled, coverageBook);
                  }
                  // GT-07 (g5.v16 only): the plan's teaching-intent diagnostics (an
                  // unresolved question or thread, a duplicate open, an unknown resolve)
                  // join the run's plan warnings for the reviewer. Warnings only.
                  if (isDevelopmentTeachingModel(kafuo.teachingModel)) {
                    planWarnings = [...planWarnings, ...intentPlanWarnings(settled)];
                  }
                  // Experiment (owner, 1 Dec 2026, audit RC5), g5.v13 only: the first slide
                  // of a key concept that is not classified `definition` gets a writer note
                  // to present and explain the unit's formal definition there, if it states
                  // one. Its own role and kind stay (a slide may also teach a rule).
                  const finalPlan = afterFacts ?? placed ?? examples;
                  // Never on a Planner V3 plan: the note is written for a slide, and a board
                  // episode never carries the slide field the warning looks for. The warning
                  // itself stays for the reviewer.
                  const noted =
                    !plannerV3 &&
                    coverageBook?.lessonBudget === true &&
                    planWarnings.some((warning) => warning.code === DEFINITION_NOT_FIRST)
                      ? withDefinitionFirstNotes(finalPlan ?? settled, planWarnings)
                      : finalPlan;
                  // Experiment C5.17 (owner, 2 Dec 2026), g5.v13 only: each textbook key
                  // concept's first teaching slide carries its official heading
                  // («مفهوم أساسي: <title>») and a writer/narration note; later slides of
                  // the same key concept a continuation note. No title, no change.
                  const refined =
                    coverageBook?.lessonBudget === true && keyConceptTitleMap.size > 0
                      ? withKeyConceptTitles(noted ?? settled, keyConceptTitleMap)
                      : noted;
                  if (!plannerV3) return refined;
                  // The plan the Scenes are written from, saved with its bindings: a run that
                  // stops later is taken over with both.
                  const kept = keepBoundQuizzes(refined ?? outlines);
                  noteOrigins(outlines, kept, 'refinement');
                  await recordPlannerV3(kept);
                  return kept;
                },
              }
            : {}),
          ...(coverageBook && normalizedSource
            ? {
                repairOutlines: async (
                  outlines: SceneOutline[],
                  blocking: OutlineDiagnostic[],
                  aiCall: AICallFn,
                ) => {
                  const repaired = await repairBookCoverageGaps(
                    outlines,
                    blocking,
                    // Planner V3: a plan refused for a stray reference still holds it here.
                    plannerV3
                      ? withoutReferencesIn(
                          aiCall,
                          issuedReferencesOf(plannerV3.assessments.record()),
                        )
                      : aiCall,
                    coverageRepairContext(),
                  );
                  // g5.v12 (EN-2): the repair adds, splits and removes slides, so the
                  // plan is placed again before anything blocks on the order gate.
                  const placed = await placeInRepair(repaired.outlines);
                  // g5.v8: a merge or a recall move changes the plan without an insert.
                  if (repaired.inserted + repaired.restructured === 0 && !placed) return null;
                  // §3b (P1): each slide it added or removed, and each field it
                  // changed, is recorded like the rule fixes, so it can be undone.
                  await recordPlanFixes(bookRepairFixes(outlines, repaired.outlines));
                  noteOrigins(outlines, repaired.outlines, 'coverage_repair');
                  const result = placed ?? {
                    outlines: repaired.outlines,
                    blocking: repaired.blocking,
                  };
                  // Saved now: a finding left open pauses the run before the plan is final.
                  if (plannerV3) await recordPlannerV3(result.outlines);
                  return result;
                },
              }
            : {}),
          // §3b step 2 (P2, owner 22 Nov 2026): the AI plan review layer, on the
          // planning route (`aiCall` is `outlineAiCall`), on what the rule fixes
          // and the book repair left open. Up to 2 rounds, applied with no pause;
          // each kept op is recorded (rounds 1–2) and can be undone.
          // g5.v12 (EN-2): its ops can add or move a slide, so the plan is placed again.
          reviewPlan: async (
            outlines: SceneOutline[],
            blocking: OutlineDiagnostic[],
            aiCall: AICallFn,
          ) => {
            const reviewed = await reviewPlan(outlines, blocking, aiCall, planReviewContext());
            if (reviewed.fixes.length === 0) return null;
            // An essential section the reviewed plan no longer teaches is tracked like
            // any other plan's, so the run's coverage gaps stay true (review MEDIUM-3).
            recordCoverageGaps(reviewed.outlines);
            await recordPlanFixes(reviewed.fixes, PLAN_REVIEW_PROMPT_VERSION);
            noteOrigins(outlines, reviewed.outlines, 'refinement');
            const placed = await placeInRepair(reviewed.outlines);
            const result = placed ?? { outlines: reviewed.outlines, blocking: reviewed.blocking };
            if (plannerV3) await recordPlannerV3(result.outlines);
            return result;
          },
          ...(resume
            ? {
                resumeOutlines: {
                  outlines: takenUp(resume.outlines),
                  courseTitle: resume.courseTitle,
                  languageDirective: resume.languageDirective,
                },
              }
            : {}),
          ...(!resume && incremental?.plan
            ? {
                resumeOutlines: plannerV3
                  ? { ...incremental.plan, outlines: takenUp(incremental.plan.outlines) }
                  : incremental.plan,
              }
            : {}),
          ...(resumeScenes ? { resumeScenes } : {}),
        },
        sourceVisuals: {
          images: approvedVisionImages,
          materialize: async (stageId, selected) => {
            // The guide's answer drawings are stored the same way (owner, 17 Nov 2026),
            // in a call of their own that leaves the book's visual summary as it is.
            const selectedNormalized = [
              ...screenedVisuals.approved.filter(offered),
              ...guideFigures,
            ].filter((image) => selected.some((pdfImage) => pdfImage.id === image.id));
            const { servingMapping, manifest } = await materializeSourceImages(
              selectedNormalized,
              stageId,
              kafuo.contentResource.id,
            );
            if (selected.some((pdfImage) => !isGuideFigureImageId(pdfImage.id))) {
              await patchSnapshot(pool, attemptId, (snapshot) => ({
                ...snapshot,
                sourceVisualSummary: {
                  available: source.normalizedImages.length,
                  selected: selected.length,
                  materialized: manifest.length,
                },
              }));
            }
            return { servingMapping, manifest, failedIds: [] };
          },
        },
        // g5.v15 MATH (owner, 3 Dec 2026, D4): no narration trim triggered by the duration
        // reference; the measured duration is still recorded and reported as a warning.
        ...(isLessonBudget && !isMathV5Depth
          ? {
              postNarrationTrim: async ({ scenes, outlines, regenerateNarration }) => {
                const unitRolesByUnitId = new Map(
                  (coverageBook?.units ?? []).map((u) => [
                    String(u.contentUnitId),
                    u.element ?? u.kind ?? '',
                  ]),
                );
                const trimResult = await runLessonBudgetNarrationTrimPass({
                  scenes,
                  outlines,
                  factUnits: lessonFactUnits(),
                  unitRolesByUnitId,
                  maxExplanationMinutes: lessonBudgetCaps.maxExplanationMinutes,
                  // C5.6 (owner, 1 Dec 2026): the trim narrations run in the slide-content pool.
                  concurrency: sceneContentConcurrency(),
                  // GTP DG2 C8f: the version selects the trim note (g5.v16 keeps tagged lines).
                  teachingModel: kafuo.teachingModel,
                  regenerateNarration,
                });
                if (trimResult.ran) {
                  log.info(
                    `Teaching package attempt ${attemptId}: F4 narration trim pass trimmed ${trimResult.trimmedSceneIds.length} slide(s), kept original on ${trimResult.rejectedSceneIds.length} slide(s)`,
                  );
                }
                // GT-07 (g5.v16 only): a trim that dropped a tagged question or thread was
                // not kept; named by scene and intent id (never narration text).
                for (const dropped of trimResult.intentDropped ?? []) {
                  log.warn(
                    `Teaching package attempt ${attemptId}: the narration trim of scene ${dropped.sceneId} dropped tagged intent ${dropped.ids.join(', ')}; the original narration was kept`,
                  );
                }
              },
            }
          : {}),
      });

      // g5.v11 (plan §8.3–8.5, review finding 9): what the code check settled is pinned
      // on the attempt BEFORE any gate below can pause the run — merged with what this
      // run pinned before an earlier pause, never overwritten — so a resumed run never
      // re-inserts a dropped attempt. Labels and codes only, never an answer value.
      if (guideGuard) {
        await patchSnapshot(pool, attemptId, (snapshot) => ({
          ...snapshot,
          guideAnswerSettlements: mergeGuideSettlements(
            snapshot.guideAnswerSettlements as GuideAnswerSettlementRecord[] | undefined,
            guideSettlements,
            run,
          ),
        }));
      }

      // Planner V3: what was planned, added and really delivered, counted apart. Before any
      // gate below can pause the run; a record, never a gate.
      let plannerWarnings: PlanWarning[] = [];
      let plannerIssues: PlannerDefect[] = [];
      if (plannerV3 && plannerPlan.counts) {
        const { assessments, embeddedHolds, evidence } = plannerV3;
        const delivered = deliveredCounts({
          outlines: result.outlines,
          scenes: result.scenes,
          origins: planOrigins,
          objectives: plannerV3.objectives,
          bindingOf: assessments.bindingOf,
          identityOf: (outlineId, questions) =>
            deliveredIdentityOf(assessments.bindingOf(outlineId), questions, evidence()),
        });
        const counts = { ...plannerPlan.counts, delivered };
        // What the board really holds for a check printed inside another unit. A board still
        // pending is read by the resume that writes it.
        const unwritten = new Set((result.pendingWhiteboard ?? []).map((gap) => gap.outlineId));
        const embeddedHoldStatuses = embeddedHoldRecords(
          result.outlines,
          result.scenes,
          embeddedHolds,
          (unitId) => checkQuizUnitTexts().get(unitId),
          unwritten,
          evidence().guideItems,
        );
        // Everything the lesson owes and does not deliver, by the judgement that a review and
        // Submit repeat. A lesson that is not whole yet is judged when it is.
        plannerIssues =
          unwritten.size > 0
            ? []
            : plannerDefects({
                plan: {
                  mathPlannerAssessment: plannerRecord(),
                  mathPlannerCounts: counts,
                  learningObjectives: kafuo.learningObjectives,
                  bookStructure: kafuo.bookStructure,
                  guideAnswerSettlements: mergeGuideSettlements(
                    pinnedGuideSettlements,
                    guideSettlements,
                    run,
                  ),
                },
                outlines: result.outlines,
                scenes: result.scenes,
                evidence: evidence(),
                // This run's own drops: marked by the pipeline, with no Scene (A-32).
                droppedQuizIds: new Set(
                  result.outlines
                    .filter(
                      ({ id, checkQuizDropped }) =>
                        checkQuizDropped && !result.scenes.some((scene) => scene.outlineId === id),
                    )
                    .map(({ id }) => id),
                ),
              });
        if (teachingMode === 'whiteboard' && isDevelopmentTeachingModel(kafuo.teachingModel))
          plannerIssues = teacherPlannerFindings(plannerIssues);
        plannerWarnings = plannerIssues.map(({ code, outlineId, message }) => ({
          code,
          ...(outlineId ? { outlineId } : {}),
          message,
        }));
        for (const warning of plannerWarnings) {
          log.warn(`Teaching package attempt ${attemptId}: ${warning.code}: ${warning.message}`);
        }
        const short = delivered.assessments.filter((entry) => entry.status !== 'delivered');
        if (short.length > 0) {
          log.warn(
            `Teaching package attempt ${attemptId}: ${short.length} objective quiz(zes) not delivered whole (recorded): ${short.map((entry) => `${entry.objectiveRef} ${entry.status} ${entry.delivered}/${entry.planned}`).join('; ')}`,
          );
        }
        await patchSnapshot(pool, attemptId, (snapshot) => ({
          ...snapshot,
          mathPlannerCounts: counts,
          mathPlannerAssessment: {
            ...plannerRecord(),
            ...(embeddedHoldStatuses.length > 0
              ? { embeddedHoldStatus: embeddedHoldStatuses }
              : {}),
          },
        }));
      }

      // g5.v12 (A-32): this run's own dropped check quizzes — marked by the pipeline, with
      // no Scene — may leave their positions empty; nothing else may.
      const sceneOutlineIds = new Set(result.scenes.map((scene) => scene.outlineId ?? ''));
      const droppedCheckQuizIds = new Set(
        result.outlines
          .filter((outline) => outline.checkQuizDropped && !sceneOutlineIds.has(outline.id))
          .map((outline) => outline.id),
      );
      phase = 'validation';
      // A partial Stage stays unbound. Resume runs the same full flow,
      // action, authority and media gates before the version can be bound.
      if (result.pendingWhiteboard?.length && incremental) {
        const missing = new Map(result.pendingWhiteboard.map((p) => [p.outlineId, p]));
        phase = 'checkpoint';
        const pending = [...missing.keys()];
        // The persisted stage deliberately omits private staff requests. Keep the
        // still-pending request and the exact inputs of each saved section here.
        const sectionRevisions: NonNullable<GenerationCheckpointSourceRefs['sectionRevisions']> =
          [];
        const checkpointOutlines = result.outlines.map((o) => {
          const gap = missing.get(o.id);
          if (
            !gap ||
            o.type !== 'whiteboard-episode' ||
            !resumeScenes?.regenerateOutlineIds.includes(o.id)
          )
            return o;
          const prior = resume?.outlines.find((row) => row.id === o.id) as
            | (SceneOutline & { recoveryInstruction?: string })
            | undefined;
          const recoveryInstruction = prior?.recoveryInstruction;
          for (const section of gap.completedSections ?? []) {
            const instruction = resumeScenes.completedSections?.get(o.id)?.includes(section)
              ? resumeScenes.sectionRevisions?.find(
                  (r) => r.outlineId === o.id && r.section === section,
                )?.instruction
              : recoveryInstruction;
            if (instruction) sectionRevisions.push({ outlineId: o.id, section, instruction });
          }
          return recoveryInstruction ? { ...o, recoveryInstruction } : o;
        });
        const partialWhiteboard = result.outlines.flatMap((o) => {
          const scene = result.scenes.find((s) => s.outlineId === o.id);
          const gap = missing.get(o.id);
          if (!scene && !gap) return [];
          const prior = resume?.outlines.find((r) => r.id === o.id);
          const tried =
            gap &&
            boardAction(gap.reason) === 'instruction' &&
            resumeScenes?.regenerateOutlineIds.includes(o.id) &&
            prior &&
            'recoveryInstruction' in prior &&
            typeof prior.recoveryInstruction === 'string' &&
            prior.recoveryInstruction.trim();
          return [
            {
              outlineId: o.id,
              title: o.title,
              pending: !!gap,
              completedSections: gap?.completedSections ?? [],
              notes: gap
                ? [
                    gap.reason,
                    ...(tried ? ['WB_INSTRUCTION_RETRIED', triedInstruction(tried)] : []),
                  ]
                : (scene?.generationIssues ?? []).map((i) => i.message),
              speech:
                gap?.sectionSpeech ??
                (scene?.content.type === 'whiteboard-episode'
                  ? scene.content.program.steps.flatMap((step) =>
                      step.sentences.map((sentence) => sentence.text),
                    )
                  : []),
            },
          ];
        });
        const savePause = () =>
          pauseAttemptForCorrection(
            pool,
            attemptId,
            {
              phase: 'scenes',
              outlines: checkpointOutlines,
              courseTitle: result.stage.name ?? null,
              languageDirective: result.stage.languageDirective ?? '',
              diagnostics: sceneRegenerationDiagnostics(
                result.outlines,
                pending,
                'WHITEBOARD_PARTIAL',
                (id) => missing.get(id)!.reason,
              ),
              repairs: [],
              reservedStageId: result.id,
              pendingOutlineIds: pending,
            },
            {
              ...sourceRefsFor(run),
              partialWhiteboard,
              ...(sectionRevisions.length && { sectionRevisions }),
              retainedReports: result.scientificIssueReports,
            },
            planFixes.slice(-MAX_PLAN_FIXES),
            { runClaimId, expectedCheckpoint: resume ? resume.resumedRevision : 'initial' },
          );
        const outcome = resume
          ? await savePause()
          : await saveInitialWhiteboardCheckpoint(pool, attemptId, result.id, savePause);
        if (!outcome) return;
        log.warn(outcome.paused ? 'WHITEBOARD_PARTIAL' : 'WB_CHECKPOINT_NOT_ACTIVE', {
          attemptId,
          run,
          pending: pending.length,
          retained: result.scenes.length,
        });
        return;
      }
      const flowCheck = validateExactTeachingFlow(
        result.scenes,
        kafuo.teachingFlow,
        result.outlines,
        isBookPartPlacementModel(kafuo.teachingModel) ? droppedCheckQuizIds : undefined,
      );
      if (!flowCheck.valid && !(teachingMode === 'whiteboard' &&
        isDevelopmentTeachingModel(kafuo.teachingModel) && reviewableSequence(flowCheck))) {
        // Discovered after Scene generation: the Stage is RETAINED and only the
        // Scenes the violation can be scoped to are regenerated on resume
        // (plan §3.5). A violation that cannot be scoped keeps the historical
        // compensate-and-fail behaviour.
        // g5.v12 (A-32): a dropped check quiz is not pending; a resume never pays for it.
        const pending = pendingForFlowViolation(
          result,
          flowCheck.violation,
          kafuo.teachingFlow,
        ).filter((outlineId) => !droppedCheckQuizIds.has(outlineId));
        if (pending.length > 0) {
          const { paused } = await pauseAttemptForCorrection(
            pool,
            attemptId,
            {
              phase: 'scenes',
              outlines: result.outlines,
              courseTitle: result.stage.name ?? null,
              languageDirective: result.stage.languageDirective ?? '',
              diagnostics: sceneRegenerationDiagnostics(
                result.outlines,
                pending,
                'SCENE_FLOW_INCOMPLETE',
                () =>
                  `${flowCheck.violation.message}; this outline's Scene is regenerated on resume`,
              ),
              repairs: [],
              reservedStageId: result.id,
              pendingOutlineIds: pending,
            },
            sourceRefsFor(run),
            // §3b: the plan review's fixes of this run's plan travel with any pause.
            planFixes.slice(-MAX_PLAN_FIXES),
            { runClaimId },
          );
          if (paused) {
            log.warn(
              `Teaching package attempt ${attemptId} run ${run} paused after exact-flow validation (${flowCheck.violation.reason}); ${pending.length} Scene(s) to regenerate`,
            );
            return;
          }
        }
        lastFailure = {
          code: 'TEACHING_MODEL_FLOW_MISMATCH',
          message: flowCheck.violation.message,
          retryable: true,
        };
        log.warn(
          `Teaching package attempt ${attemptId} run ${run} failed exact-flow validation: ${flowCheck.violation.reason}`,
        );
        await compensateRun(result.id);
        continue;
      }

      // Planner V3 (owner, 22 Dec 2026): a lesson that owes the learner a pause, a quiz it
      // gates on or the right questions is not delivered, and a warning never makes up for it.
      // The Stage is kept and only the Scenes that settle it are written again on a person's
      // resume, like the gates around it. No further model call is made here.
      const undelivered = plannerIssues.filter((issue) => issue.blocking);
      if (undelivered.length > 0) {
        const known = new Set(result.outlines.map((outline) => outline.id));
        const pending = [
          ...new Set(
            undelivered.flatMap(({ rewriteOutlineId }) =>
              rewriteOutlineId && known.has(rewriteOutlineId) ? [rewriteOutlineId] : [],
            ),
          ),
        ];
        const codes = [...new Set(undelivered.map((issue) => issue.code))].join(', ');
        if (pending.length > 0) {
          const { paused } = await pauseAttemptForCorrection(
            pool,
            attemptId,
            {
              phase: 'scenes',
              outlines: result.outlines,
              courseTitle: result.stage.name ?? null,
              languageDirective: result.stage.languageDirective ?? '',
              // Each Scene under its own first finding, never under another's.
              diagnostics: pending.flatMap((id) => {
                const own = undelivered.filter((issue) => issue.rewriteOutlineId === id);
                return sceneRegenerationDiagnostics(
                  result.outlines,
                  [id],
                  own[0]!.code,
                  () =>
                    `${own
                      .map((issue) => `${issue.code}: ${issue.message}`)
                      .join('; ')}; this outline's Scene is regenerated on resume`,
                );
              }),
              repairs: [],
              reservedStageId: result.id,
              pendingOutlineIds: pending,
            },
            sourceRefsFor(run),
            planFixes.slice(-MAX_PLAN_FIXES),
            { runClaimId },
          );
          if (paused) {
            log.warn(
              `Teaching package attempt ${attemptId} run ${run} paused before delivery (${codes}); ${pending.length} Scene(s) to regenerate`,
            );
            return;
          }
        }
        // No Scene written again can settle it. The draft keeps what was paid for, says so in
        // its warnings, and Submit refuses it by the same judgement.
        log.warn(
          `Teaching package attempt ${attemptId} run ${run} is not delivered whole (${codes}); its draft cannot be submitted`,
        );
      }

      // Module 3/4 W3 — the canonical Action gate (plan §7.3/§9.1, point A):
      // an invalid governed artifact never becomes the current output. A
      // malformed Action is a bad model answer in ONE Scene: the Stage is
      // retained and the offending Scenes are regenerated on resume. Governed
      // runs only — the legacy binding path below has no gate.
      if (governedByTeachingSkills) {
        const actionFindings = validateSceneActionStructure(result.scenes, {
          stage: result.stage,
        });
        if (actionFindings.length > 0) {
          const first = actionFindings[0]!;
          const offendingOutlines = new Set(
            actionFindings.flatMap((finding) => {
              const outlineId = result.scenes.find(
                (scene) => scene.id === finding.sceneId,
              )?.outlineId;
              return outlineId ? [outlineId] : [];
            }),
          );
          const pending = result.outlines
            .filter((outline) => offendingOutlines.has(outline.id))
            .map((outline) => outline.id);
          if (pending.length > 0) {
            const { paused } = await pauseAttemptForCorrection(
              pool,
              attemptId,
              {
                phase: 'scenes',
                outlines: result.outlines,
                courseTitle: result.stage.name ?? null,
                languageDirective: result.stage.languageDirective ?? '',
                diagnostics: sceneRegenerationDiagnostics(
                  result.outlines,
                  pending,
                  first.code,
                  (outlineId) => {
                    const sceneIds = result.scenes
                      .filter((scene) => scene.outlineId === outlineId)
                      .map((scene) => scene.id);
                    const findings = actionFindings.filter((finding) =>
                      sceneIds.includes(finding.sceneId),
                    );
                    return `${findings.map((finding) => finding.message).join('; ')}; this outline's Scene is regenerated on resume`;
                  },
                ),
                repairs: [],
                reservedStageId: result.id,
                pendingOutlineIds: pending,
              },
              sourceRefsFor(run),
              planFixes.slice(-MAX_PLAN_FIXES),
              { runClaimId },
            );
            if (paused) {
              log.warn(
                `Teaching package attempt ${attemptId} run ${run} paused after Action validation (${first.code}); ${pending.length} Scene(s) to regenerate`,
              );
              return;
            }
          }
          lastFailure = {
            code: first.code,
            message: `${first.message} (+${actionFindings.length - 1} more Action finding(s))`,
            retryable: true,
          };
          log.warn(
            `Teaching package attempt ${attemptId} run ${run} failed Action validation (${first.code}): ${first.message}`,
          );
          await compensateRun(result.id);
          continue;
        }
      }

      // Quran and hadith gate (plan Q-5, Q-7, Q-10, Q-12, Q-13, Q-15): every
      // verse and hadith the package shows equals the book text, and is never
      // split, completed, explained, a distractor, spoken, or beside audio.
      // Narration and image prompts were already repaired before TTS and media
      // (`stripSacredNarration`), so what is left is a bad model answer in a
      // Scene: the Stage is retained and those Scenes are regenerated on resume,
      // exactly like the Action gate above; an unscoped finding compensates.
      // g5.v8 (4 Nov 2026): exercise and check Scenes show no verse or hadith item.
      const sacredExerciseScope = sacredExerciseScopeOn
        ? {
            exerciseSceneIds: exerciseSceneIdsOf(
              result.scenes,
              result.outlines,
              sacredExerciseUnitIds,
            ),
          }
        : undefined;
      const sacredFindings = validateSacredText(result.scenes, sacredQuotes, sacredExerciseScope);
      if (sacredFindings.length > 0) {
        const offendingOutlines = new Set(
          sacredFindings.flatMap((finding) => {
            const outlineId = result.scenes.find(
              (scene) => scene.id === finding.sceneId,
            )?.outlineId;
            return outlineId ? [outlineId] : [];
          }),
        );
        const pending = result.outlines
          .filter((outline) => offendingOutlines.has(outline.id))
          .map((outline) => outline.id);
        const codes = [...new Set(sacredFindings.map((finding) => finding.code))];
        if (pending.length > 0) {
          const { paused } = await pauseAttemptForCorrection(
            pool,
            attemptId,
            {
              phase: 'scenes',
              outlines: result.outlines,
              courseTitle: result.stage.name ?? null,
              languageDirective: result.stage.languageDirective ?? '',
              diagnostics: sceneRegenerationDiagnostics(
                result.outlines,
                pending,
                SACRED_TEXT_ALTERED,
                (outlineId) => {
                  const sceneIds = result.scenes
                    .filter((scene) => scene.outlineId === outlineId)
                    .map((scene) => scene.id);
                  const findings = sacredFindings.filter((finding) =>
                    sceneIds.includes(finding.sceneId),
                  );
                  return `${findings.map((finding) => `${finding.code}: ${finding.message}`).join('; ')}; this outline's Scene is regenerated on resume`;
                },
              ),
              repairs: [],
              reservedStageId: result.id,
              pendingOutlineIds: pending,
            },
            sourceRefsFor(run),
            planFixes.slice(-MAX_PLAN_FIXES),
            { runClaimId },
          );
          if (paused) {
            log.warn(
              `Teaching package attempt ${attemptId} run ${run} paused after sacred-text validation (${codes.join(', ')}); ${pending.length} Scene(s) to regenerate`,
            );
            return;
          }
        }
        lastFailure = {
          code: SACRED_TEXT_ALTERED,
          message: `${sacredFindings[0]!.message} (${sacredFindings.length} sacred-text finding(s): ${codes.join(', ')})`,
          retryable: true,
        };
        log.warn(
          `Teaching package attempt ${attemptId} run ${run} failed sacred-text validation (${codes.join(', ')})`,
        );
        await compensateRun(result.id);
        continue;
      }

      // Machine repairs (an incompatible contentKind dropped, the role kept, …)
      // are recorded on the attempt so they stay visible after a clean run.
      const outlineRepairs = result.outlineRepairs ?? [];
      if (outlineRepairs.length > 0) {
        await patchSnapshot(pool, attemptId, (snapshot) => ({
          ...snapshot,
          outlineRepairs: outlineRepairs.map((repair) => ({
            code: repair.code,
            outlineId: repair.outlineId,
            field: repair.field,
            previousValue: repair.previousValue,
            message: repair.message,
          })),
        }));
      }

      // 3 Oct 2026: how many scenes generation kept with a problem marker
      // (`generationIssues`) instead of failing — carried to Kafuo on the
      // succeeded event so the admin card can say "N slides need review".
      // A count only, never the issue messages.
      const scenesNeedingReview = result.scenes.filter(
        (scene) => (scene.generationIssues?.length ?? 0) > 0,
      ).length;
      await patchSnapshot(pool, attemptId, (snapshot) => ({ ...snapshot, scenesNeedingReview }));

      // g5.v12 (W1.6, EN-7): a gap is cleared once the final plan teaches it. The gaps
      // were recorded on each plan the run saw and never cleared, so a section the book
      // repair or the plan review then gave a slide (an outline-stage repair) still
      // refused Submit (lesson 227: 6762). Only the engine's own plan counts here: a
      // person can attach a gap unit to no existing slide (the edit rule stands), and a
      // section the final plan still does not teach stays a gap, as before.
      if (essentialUnitIds && isBookPartPlacementModel(kafuo.teachingModel)) {
        const untaught = new Set(findUncoveredContentUnits(result.outlines, essentialUnitIds));
        const repaired = [...coverageGaps].filter((id) => !untaught.has(id));
        for (const id of repaired) coverageGaps.delete(id);
        if (repaired.length > 0) {
          log.info(
            `Teaching package attempt ${attemptId}: ${repaired.length} essential section(s) the plan's own repairs teach are no longer coverage gaps (${repaired.join(', ')})`,
          );
        }
      }
      // g5.v12 (EN-4, EN-5, EN-8): what the plan asked of the run, for the reviewer.
      if (isBookPartPlacementModel(kafuo.teachingModel)) {
        // QZ-4: the slides showing a number their cited book text does not print — a
        // record for the reviewer, never a gate (its false-positive rate is unmeasured).
        const citedOf = new Map(
          result.outlines.map((outline) => [outline.id, outline.sourceContentUnitIds ?? []]),
        );
        // Only a marked entry with no Scene is a drop (a resumed run may have generated it).
        const withScene = new Set(result.scenes.map((scene) => scene.outlineId ?? ''));
        const droppedCheckQuizzes = result.outlines.flatMap((outline) =>
          outline.checkQuizDropped && !withScene.has(outline.id)
            ? [
                {
                  sceneId: outline.checkQuizDropped.sceneId,
                  outlineId: outline.id,
                  flowIndex: outline.teachingStage?.flowIndex ?? null,
                  reason: outline.checkQuizDropped.reason,
                },
              ]
            : [],
        );
        if (droppedCheckQuizzes.length > 0) {
          log.warn(
            `Teaching package attempt ${attemptId}: ${droppedCheckQuizzes.length} check quiz(zes) dropped for an answer key code could not verify: ${droppedCheckQuizzes.map((entry) => entry.sceneId).join(', ')}`,
          );
        }
        // g5.v12 (fact coverage F-W4): the units whose printed facts a check quiz tests no
        // question of after its one regeneration (QUIZ_UNIT_NOT_TESTED). A record for the
        // reviewer, never a gate: unit ids and the quiz's plan entry, never book text.
        const quizUnitsNotTested = result.outlines.flatMap((outline) =>
          outline.checkQuizUntested && withScene.has(outline.id)
            ? [{ outlineId: outline.id, unitIds: [...outline.checkQuizUntested] }]
            : [],
        );
        if (quizUnitsNotTested.length > 0) {
          log.warn(
            `Teaching package attempt ${attemptId}: ${quizUnitsNotTested.reduce((sum, entry) => sum + entry.unitIds.length, 0)} unit(s) of a check quiz's lesson part test no printed fact (QUIZ_UNIT_NOT_TESTED, recorded): ${quizUnitsNotTested.map((entry) => entry.outlineId).join(', ')}`,
          );
        }
        // g5.v12 (fact coverage F-W2, the written slide): the facts a teaching slide's plan
        // named and its written canvas still leaves out after the one regeneration in the
        // run (FACT_NOT_TAUGHT). A record for the reviewer, never a gate: the fact as the
        // book prints it, with its unit and the slide's plan entry.
        const writtenFactGaps = result.outlines.flatMap((outline) =>
          outline.writtenFactsDropped && withScene.has(outline.id)
            ? outline.writtenFactsDropped.map((gap) => ({ outlineId: outline.id, ...gap }))
            : [],
        );
        if (writtenFactGaps.length > 0) {
          log.warn(
            `Teaching package attempt ${attemptId}: ${writtenFactGaps.length} printed fact(s) a written slide still leaves out after its one regeneration (recorded, never a gate): ${[...new Set(writtenFactGaps.map((gap) => gap.outlineId))].join(', ')}`,
          );
        }
        // A record never fails a run (Wave 3 review L4): on any error it is left empty.
        let numberFindings: ReturnType<typeof slideNumberFindings> = [];
        try {
          numberFindings = slideNumberFindings(
            result.scenes.map((scene) => ({
              id: scene.id,
              outlineId: scene.outlineId ?? null,
              title: scene.title,
              type: scene.type,
              content: scene.content,
              sourceContentUnitIds:
                scene.sourceContentUnitIds ?? citedOf.get(scene.outlineId ?? '') ?? [],
            })),
            checkQuizUnitTexts(),
          );
        } catch (error) {
          log.warn(
            `Teaching package attempt ${attemptId}: the slide number check could not run; nothing recorded`,
            error,
          );
        }
        if (numberFindings.length > 0) {
          log.warn(
            `Teaching package attempt ${attemptId}: ${numberFindings.length} slide(s) show a number their cited book text does not print (recorded for the reviewer)`,
          );
        }
        // A resumed run never re-asks, nor (in the scenes phase) re-reads the warnings:
        // what the run that planned recorded stands (wave 1 review, L1).
        await patchSnapshot(pool, attemptId, (snapshot) => ({
          ...snapshot,
          plannerReask:
            resume && !reaskUsed && snapshot.plannerReask
              ? snapshot.plannerReask
              : { asked: reaskUsed, violations: reaskViolations },
          planWarnings:
            resumeScenes && snapshot.planWarnings
              ? plannerWarnings.length > 0
                ? [...(snapshot.planWarnings as PlanWarning[]), ...plannerWarnings]
                : snapshot.planWarnings
              : [...planWarnings, ...plannerWarnings].map(({ code, outlineId, message }) => ({
                  code,
                  ...(outlineId ? { outlineId } : {}),
                  message,
                })),
          ...(untaughtListedUnits.length > 0 ? { untaughtListedUnits } : {}),
          // Listed, but with no text a slide could teach (H1): named, not required.
          ...(listedUnitsWithoutText.length > 0 ? { listedUnitsWithoutText } : {}),
          // g5.v12 (fact coverage): the printed facts the plan's own repair left — a
          // record for the reviewer, never a gate. A resumed run keeps what the run that
          // planned recorded, unless it read the plan's missing facts itself.
          factCoverage:
            resume && snapshot.factCoverage && !factCoverageFresh
              ? snapshot.factCoverage
              : factCoverage,
          slideNumberFindings: numberFindings,
          // QZ-2 (decision A-32): the check quizzes dropped for a key code could not
          // verify — a non-blocking record, so the count is visible.
          droppedCheckQuizzes,
          // g5.v12 (fact coverage F-W4): the units a check quiz tests no printed fact of.
          ...(quizUnitsNotTested.length > 0 ? { quizUnitsNotTested } : {}),
          // g5.v12 (fact coverage F-W2, the written slide): the facts still missing after
          // the one regeneration in the run.
          ...(writtenFactGaps.length > 0 ? { writtenFactGaps } : {}),
        }));
      }
      // The Submit coverage gate's authority: which sections are essential and
      // which the plan left untaught. Absent (PDF fallback, older packages) →
      // no gate, exactly as before.
      if (essentialUnitIds) {
        if (coverageGaps.size > 0) {
          log.warn(
            `Teaching package attempt ${attemptId} run ${run} left ${coverageGaps.size} essential section(s) untaught; the draft cannot be submitted until each has a slide`,
          );
        }
        await patchSnapshot(pool, attemptId, (snapshot) => ({
          ...snapshot,
          sectionCoverage: {
            essentialContentUnitIds: essentialUnitIds,
            gapContentUnitIds: [...coverageGaps],
          },
        }));
      }

      // F3 + F4 / W5 (g5.v13): compute and store measured TTS durations on the attempt
      // snapshot as `lessonBudgetMeasured`, and if over budget (scenes > 20 or measured
      // explanation > 20 min), record LESSON_OVER_BUDGET (awaited, errors logged) and land
      // the attempt in awaiting_admin_correction through the standard correction path.
      if (isLessonBudget) {
        const outlineById = new Map(result.outlines.map((o) => [o.id, o]));
        const unitRolesByUnitId = new Map(
          (coverageBook?.units ?? []).map((u) => [
            String(u.contentUnitId),
            u.element ?? u.kind ?? '',
          ]),
        );
        const meterInput = result.scenes.map((scene, idx) => {
          const outline = scene.outlineId ? outlineById.get(scene.outlineId) : undefined;
          const unitIds = scene.sourceContentUnitIds ?? outline?.sourceContentUnitIds ?? [];
          const unitRoles = unitIds.map((id) => unitRolesByUnitId.get(String(id)) ?? '');
          const nativeEpisode = scene.type === 'whiteboard-episode';
          return {
            id: scene.id,
            outlineId: scene.outlineId,
            order: typeof scene.order === 'number' ? scene.order : idx + 1,
            type: scene.type,
            title: scene.title,
            contentRole:
              (scene.content as { contentRole?: string } | undefined)?.contentRole ??
              outline?.contentRole,
            teachingRole: outline?.teachingRole,
            sourceContentUnitIds: unitIds,
            sourceContentUnitRoles: nativeEpisode ? unitRoles : unitRoles.filter(Boolean),
            audioDurationSeconds: result.sceneAudioDurationsSeconds?.[scene.id] ?? null,
            actions: (scene.actions ?? []).map((a) => ({
              type: a.type,
              text: (a as { text?: string }).text,
              ...(nativeEpisode && a.type === 'speech'
                ? { audioProvenance: a.audioProvenance }
                : {}),
            })),
          };
        });
        const { measuredMetrics, budgetDiagnostic } = evaluateRunnerLessonBudget(
          meterInput,
          result.outlines,
          lessonBudgetCaps,
        );
        try {
          await patchSnapshot(pool, attemptId, (snapshot) => ({
            ...snapshot,
            lessonBudgetMeasured: measuredMetrics,
          }));
        } catch (snapshotErr) {
          log.warn(
            `Teaching package attempt ${attemptId} run ${run}: failed to persist lessonBudgetMeasured: ${snapshotErr instanceof Error ? snapshotErr.message : String(snapshotErr)}`,
          );
        }
        if (budgetDiagnostic) {
          log.warn(
            `Teaching package attempt ${attemptId} run ${run}: ${LESSON_OVER_BUDGET} (${budgetDiagnostic.message})`,
          );
          try {
            await patchSnapshot(pool, attemptId, (snapshot) => ({
              ...snapshot,
              lessonBudgetDiagnostic: budgetDiagnostic,
            }));
          } catch (snapshotErr) {
            log.warn(
              `Teaching package attempt ${attemptId} run ${run}: failed to persist ${LESSON_OVER_BUDGET} on snapshot: ${snapshotErr instanceof Error ? snapshotErr.message : String(snapshotErr)}`,
            );
          }
          // Owner, 2 Dec 2026: over budget is a warning only. The diagnostic is stored on the
          // snapshot (above) and shown on Submit and Approve; the run never pauses for it.
          log.info(
            `Teaching package attempt ${attemptId} run ${run}: ${LESSON_OVER_BUDGET} is a warning only; completing Stage`,
          );
        }
      }

      // Valid Stage → the ONLY binding path. AI reviewer layer (plan §4.1): the
      // binding queues the package review in the same transaction; the
      // in-process review sweep runs it after this attempt is done, so the
      // review never holds a generation slot or races the stale reclaim.
      await assertEvaluationSpendNotStopped();
      phase = 'binding';
      const completedAttempt = await completeGenerationAttempt(pool, attemptId, result.id, {
        review: { subjectCode: kafuo.subjectCode ?? null },
        preservedStageId: resumeScenes?.stageId,
        runClaimId,
      });
      if (completedAttempt?.status === 'succeeded' && incremental) {
        await cleanRecovery(pool, attemptId).catch(() =>
          log.warn('Deferred whiteboard checkpoint cleanup'),
        );
      }
      // SCI-02: persist validated scientific issue reports ONLY after the Stage
      // is accepted and bound to the Teaching Package version.
      if (
        completedAttempt?.status === 'succeeded' &&
        completedAttempt.versionId &&
        result.scientificIssueReports &&
        Object.keys(result.scientificIssueReports).length > 0
      ) {
        try {
          for (const scene of result.scenes) {
            const reports = result.scientificIssueReports[scene.id];
            if (!reports || reports.length === 0) continue;
            await persistScientificIssueReports(
              pool,
              {
                tenantId: kafuo.aggregate.tenantId,
                versionId: completedAttempt.versionId,
                attemptId,
                stageId: result.id,
                sceneId: scene.id,
                sceneDigest: sceneEditDigest(scene as unknown as AppScene),
                originPath: 'initial_generation',
              },
              reports,
            );
          }
        } catch (reportError) {
          log.warn(
            `Teaching package attempt ${attemptId}: failed to persist initial scientific issue reports`,
            JSON.stringify(describeErrorSafely(reportError)),
          );
        }
      }
      return;
    } catch (error) {
      // Binding has its own fenced retry and compensation. Never re-enter
      // generation, even if the response to its final COMMIT was lost.
      if (phase === 'binding') {
        if (await pauseInterruptedResume(error, resumeScenes, true)) return;
        throw error;
      }
      // Some inner repair and narration operations handle errors locally. A
      // stopped budget still settles this run as terminal after compensation.
      try {
        await assertEvaluationSpendNotStopped();
      } catch (budgetError) {
        await compensateRun();
        throw budgetError;
      }
      if (
        !isGenerationCorrectionRequired(error) &&
        (await pauseInterruptedResume(
          error,
          resumeScenes,
          ['generating_media', 'generating_tts', 'persisting', 'checkpoint'].includes(phase),
        ))
      )
        return;
      if (isGenerationCorrectionRequired(error)) {
        // The candidate needs a person, not a re-roll: nothing was reserved, so
        // there is nothing to compensate. The attempt pauses (or, if it is no
        // longer running, was already settled elsewhere).
        const { paused } = await pauseAttemptForCorrection(
          pool,
          attemptId,
          error.candidate,
          sourceRefsFor(run),
          // The same cap as the snapshot's list.
          planFixes.slice(-MAX_PLAN_FIXES),
          { runClaimId },
        );
        log.warn(
          paused
            ? `Teaching package attempt ${attemptId} run ${run} paused for admin correction: ${error.candidate.diagnostics.length} issue(s)`
            : `Teaching package attempt ${attemptId} run ${run} needed correction but is no longer running`,
        );
        return;
      }
      const isAcquisition = error instanceof ContentResourceAcquisitionError;
      if (isAcquisition) {
        // Layer A already retried within its policy; surface the terminal
        // code and stop the attempt.
        await failGenerationAttempt(pool, attemptId, error.message, {
          runClaimId,
          code: error.code,
          retryable: error.retryable,
        });
        return;
      }
      const code =
        typeof (error as { code?: string } | null)?.code === 'string'
          ? (error as { code: string }).code
          : 'CLASSROOM_GENERATION_FAILED';
      // Both of these are the *model* answering badly, and a re-roll is the remedy for
      // each. This grants no extra attempts: the bound is still the enclosing
      // `for (run …)` loop, and every run still compensates before the next.
      //
      // Module 3/4 W1: `GOVERNED_FLOW_CONTEXT_UNRESOLVED` is deliberately NOT in
      // this set — an unresolvable authoritative context is a bad request, not a
      // bad model answer, so it terminates the attempt after compensation.
      //
      // Module 3/4 W2: `GOVERNED_SCENE_GENERATION_FAILED` and
      // `GOVERNED_ACTION_GENERATION_FAILED` ARE in it — a bad model answer is
      // not a bad package, so both re-roll within the same bounded budget after
      // compensation, never binding a partial or ungoverned Stage.
      //
      // Module 3/4 W3: the three Action-validation codes join them — a
      // malformed Action is the same class of model-answer defect.
      //
      // Kafuo R1 plan §7.4: `TEACHING_MODEL_UNAVAILABLE` — both routes of the
      // subject pair failed for one teaching call — fails THIS run and the
      // existing re-roll applies to the run, never to the individual call
      // (the executor already spent Primary → Fallback). The executor marks a
      // safety refusal or our own bad request non-retryable; those terminate.
      const routeUnavailable =
        code === 'TEACHING_MODEL_UNAVAILABLE' &&
        (error as { retryable?: boolean }).retryable !== false;
      const retryable =
        routeUnavailable ||
        code === 'CLASSROOM_GENERATION_FAILED' ||
        code === 'OUTLINE_CONTENT_UNIT_GROUNDING_INVALID' ||
        code === 'GOVERNED_SCENE_GENERATION_FAILED' ||
        code === 'GOVERNED_ACTION_GENERATION_FAILED' ||
        code === 'ACTION_STRUCTURE_INVALID' ||
        code === 'ACTION_TYPE_UNKNOWN' ||
        code === 'ACTION_REFERENCE_INVALID';
      lastFailure = {
        code,
        message: error instanceof Error ? error.message : String(error),
        retryable,
      };
      log.warn('PACKAGE_RUN_FAILED', {
        attemptId,
        run,
        phase,
        code,
        willRetry: retryable && run < lastRun,
        ...(error instanceof BoardMeasurementError ? { measurement: error.details } : {}),
      });
      await compensateRun();
      if (!retryable) break;
    }
  }

  await failGenerationAttempt(pool, attemptId, lastFailure?.message ?? 'generation failed', {
    runClaimId,
    code: lastFailure?.code ?? 'TEACHING_MODEL_FLOW_MISMATCH',
    retryable: false,
  });
}

export function runGenerationAttempt(
  attemptId: string,
  execution: GenerationExecutionInput,
  kafuo?: KafuoGenerationContext,
  options: { resume?: boolean; expectedRevision?: number } = {},
): Promise<void> {
  const key = options.resume
    ? attemptId + ':resume:' + (options.expectedRevision ?? 'current')
    : attemptId;
  const existing = runningAttempts.get(key);
  if (existing) return existing;

  const attemptPromise = (async () => {
    let ownedClaimId: string | undefined;
    try {
      const pool = await runnerPool();
      // Read before taking ownership. A connection failure leaves the queued
      // revision replayable. The atomic claim checks the same revision again.
      const checkpoint = options.resume ? await readCheckpointByAttemptId(pool, attemptId) : null;
      if (
        options.resume &&
        (!kafuo ||
          checkpoint?.state !== 'resumed' ||
          checkpoint.resumedRevision === null ||
          (options.expectedRevision !== undefined &&
            options.expectedRevision !== checkpoint.resumedRevision))
      )
        return;
      // Admission, not a status write. Only a `queued` attempt may start, and
      // only once: the predicate lives in the UPDATE, so a second invocation —
      // an idempotency replay that reached the runner, or a duplicate schedule
      // — claims nothing and returns without touching the row. The in-memory
      // `runningAttempts` map above only dedupes CONCURRENT calls in this
      // process; a sequential second call passes it freely, and this is what
      // stops such a call from resurrecting a terminal attempt (which then
      // died as ATTEMPT_RECLAIMED_STALE).
      const claimed = await claimQueuedAttemptForRun(
        pool,
        attemptId,
        Date.now(),
        checkpoint ? { resume: true, expectedRevision: checkpoint.resumedRevision! } : options,
      );
      if (!claimed) {
        log.info(
          `Teaching package attempt ${attemptId} was not claimable (already running or terminal); skipping run`,
        );
        return;
      }

      const { runClaimId } = claimed;
      ownedClaimId = runClaimId;
      // Record the resolved LLM model string (the one runner-writable snapshot
      // key) for debugging; resolution failure lets generation fail on its own.
      // A subject-routed Kafuo attempt records its policy pair instead
      // (`recordSubjectRoute` in runKafuoAttempt): the stage route is not an
      // input to it, so recording one would only mislead (ROUTE-01).
      const subjectRouted = kafuo !== undefined && readRoutingMode() === 'enforced';
      if (!subjectRouted) {
        try {
          const { modelString } = await resolveModel({ stage: 'generate-classroom' });
          await recordResolvedLlmModel(pool, attemptId, modelString);
        } catch {
          // resolveModel throws only when no model is configured; the run below
          // surfaces the same failure through the generation pipeline itself.
        }
      }

      const reportProgress = async (progress: ClassroomGenerationProgress) => {
        const active = await recordRunningProgress(pool, attemptId, progress, runClaimId).catch(
          () => {
            log.warn(`Could not record progress for teaching package attempt ${attemptId}`);
            return undefined;
          },
        );
        if (active === false) throw new Error('Teaching package attempt is no longer running');
      };

      // Web generation and resume never depend on the isolated test ledger.
      const isolated = claimed.isolatedEvaluation || isLesson214EvaluationLane();
      if (kafuo) {
        const recovery = createResumeRecovery(attemptId, runClaimId, kafuo, pool, checkpoint);
        const run = () =>
          runKafuoAttempt(attemptId, runClaimId, kafuo, pool, reportProgress, checkpoint, recovery);
        if (!isolated) {
          if (resolvedTeachingModeOf(kafuo.teachingMode) === 'whiteboard') {
            await withBoardJob(
              {
                db: pool,
                tenant: claimed.tenantId,
                id: attemptId,
                claim: runClaimId,
                clock: Date.now,
              },
              run,
            );
            return;
          }
          await run();
          return;
        }
        let entered = false;
        try {
          await withEvaluationSpendAttempt(
            pool,
            { tenantId: claimed.tenantId, attemptId },
            () => {
              entered = true;
              return run();
            },
            { requireMarker: true },
          );
        } catch (error) {
          // A connection fault before the isolated run must preserve its checkpoint.
          if (!entered && (await recovery.pauseInterruptedResume(error))) return;
          throw error;
        }
        return;
      }

      // The isolated experiment requires an attributed Kafuo request.
      if (isolated) throw new EvaluationSpendError('scope_invalid');
      assertNoUnguardedEvaluationDispatch();
      const result = await generateClassroom(execution, {
        baseUrl: '',
        onProgress: reportProgress,
        persistence: createTeachingPackagePersistenceSink(attemptId),
      });

      await completeGenerationAttempt(pool, attemptId, result.id, { runClaimId });
    } catch (error) {
      const code =
        typeof (error as { code?: string } | null)?.code === 'string'
          ? (error as { code: string }).code
          : undefined;
      const message = error instanceof Error ? error.message : String(error);
      log.error(
        `Teaching package generation attempt ${attemptId} failed: ${code ?? 'unknown'}`,
        error instanceof BoardMeasurementError ? error.details : describeErrorSafely(error),
      );
      // A failed or uncertain claim cannot authorize failing a concurrent worker.
      if (!ownedClaimId) return;
      try {
        const pool = await runnerPool();
        await failGenerationAttempt(pool, attemptId, message, {
          runClaimId: ownedClaimId,
          ...(code !== undefined ? { code } : {}),
        });
      } catch (markFailedError) {
        log.error(`Failed to persist failed status for attempt ${attemptId}:`, markFailedError);
      }
    } finally {
      runningAttempts.delete(key);
    }
  })();

  runningAttempts.set(key, attemptPromise);
  return attemptPromise;
}

/**
 * Evaluate the g5.v13 post-TTS lesson budget for the generation runner.
 *
 * Experiment (owner, 2 Dec 2026): the budget ignores audio length for now; the estimate decides.
 * Real audio metrics are still computed and returned for informational storage on the snapshot
 * (`lessonBudgetMeasured`), while the pause / `LESSON_OVER_BUDGET` diagnostic is computed from
 * an input stripped of `audioDurationSeconds` and per-action `durationSeconds`.
 */
export function evaluateRunnerLessonBudget(
  meterInput: Parameters<typeof evaluateLessonNarrationBudget>[0],
  outlines: Parameters<typeof evaluatePlanBudget>[0],
  caps: Parameters<typeof evaluateLessonNarrationBudget>[1],
) {
  const measuredEval = evaluateLessonNarrationBudget(meterInput, caps);
  // Experiment (owner, 2 Dec 2026): the budget ignores audio length for now; the estimate decides.
  const estimatedOnlyInput = meterInput.map(
    ({ audioDurationSeconds: _ignored, actions, ...rest }) => ({
      ...rest,
      actions: actions?.map(
        ({
          durationSeconds: _ignoredActionDuration,
          audioProvenance: _ignoredProvenance,
          ...action
        }) => action,
      ),
    }),
  );
  const estimatedEval = evaluateLessonNarrationBudget(estimatedOnlyInput, caps);
  const planBudget = evaluatePlanBudget(outlines, caps?.maxScenes);
  return {
    measuredMetrics: measuredEval.metrics,
    budgetDiagnostic: planBudget.diagnostic ?? estimatedEval.diagnostic,
  };
}
