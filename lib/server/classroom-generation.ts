import {
  normalizedTeachingChecks,
  TeachingTurnReview,
} from './teaching-package/whiteboard-episode/teaching-turns';
import {
  boardCorrectionCode,
  recoverInkCue,
} from './teaching-package/whiteboard-episode/board-correction';
import {
  boardAction,
  boardPlanCode,
  exhaustedWriterReason,
  recordPausedBoard,
} from './teaching-package/whiteboard-episode/pending-reason';
import {
  boardLayoutIssue,
  symbolReviewMessage,
  topicReview,
} from '@/lib/whiteboard/review-details';
import { normalizeBoardLatex } from './teaching-package/whiteboard-episode/equation-normalization';
import { describeErrorSafely } from './teaching-package/safe-error';
import { citedReadings, teacherSpeech, type ReadingSource } from './speech/book-readings';
import { boardVoiceEnabled, BOARD_VOICE } from './speech/board-performance';
import {
  SAUDI_BOARD_GUIDANCE,
  currentBoardRegister,
  boardPlannerDirective,
  formalPassages,
  whiteboardRegisterDrift,
} from '@/lib/server/speech/whiteboard-saudi';
import { AsyncLocalStorage } from 'node:async_hooks';

import { callLLM } from '@/lib/ai/llm';
import { assertEvaluationSpendNotStopped } from '@/lib/server/teaching-package/evaluation-spend';
import { createConcurrencyLimiter, lazyBoundedMap } from '@/lib/utils/concurrency';
import { createStageAPI } from '@/lib/api/stage-api';
import { generateId } from '@/lib/api/stage-api-defaults';
import type { StageStore } from '@/lib/api/stage-api-types';
import {
  analyzeOutlines,
  applyOutlineFallbacks,
  blockingOutlineDiagnostics,
  buildNarrationImageNotes,
  buildSceneSourceContext,
  OUTLINE_EPISODE_SEMANTICS_ERROR,
  formatBlockingOutlineDiagnostics,
  MAX_VISION_IMAGES,
  sortDocumentImagesForVision,
  generateSceneOutlinesFromRequirements,
  generateSceneActions,
  generateSceneContent,
  buildNativeRecoveryPrompt,
  buildR3RecoveryPrompt,
  buildUnselectedRecoveryPrompt,
  writeWhiteboardEpisode,
  whiteboardBoardFeatures,
  whiteboardInstructionFeatures,
  WhiteboardWriterError,
  NATIVE_VISUAL_DIRECTIVE,
  OUTLINE_TEACHING_FLOW_ERROR,
  OrientationVisualMissingError,
  plannedVisualIssue,
  PBLGenerationError,
  withGenerationRetry,
  buildVisionUserContent,
  interactiveWidgetTypeOf,
  isProhibitedWidgetOutline,
  visibleCanvasText,
  taughtPageNote,
  liveIntentsFor,
  redactMathPlannerReferences,
  requireMathPlannerInput,
  type AICallFn,
  type AgentInfo,
  type MathPlannerV3Input,
  type TaughtPageNote,
  type OutlineAnswerReport,
  type OutlineDiagnostic,
  type PdfImage,
  type SceneActionsFallback,
  type ScientificIssueReportInput,
  type SceneFlowContext,
  type SourceUnitText,
  type TeachingFlowEntry,
  type WidgetType,
  type ParsedWhiteboardEpisode,
  type WhiteboardWriterModelCall,
  type WhiteboardWriterOptions,
  type WhiteboardWriterBoardObject,
} from '@openmaic/generation';
import { createSceneWithActions } from '@/lib/server/scene-generation';
import {
  allowsDevelopmentVisualActions,
  recordsMeasuredSpeechDuration,
  screenDevelopmentVisualActionsInPlace,
} from '@/lib/server/teaching-package/development-visual-actions';
import {
  NARRATION_MISSING_ISSUE_CODE,
  narrationMissing,
} from '@/lib/server/teaching-package/narration-audio-issue';
import { generatePBLV2Project } from '@/lib/pbl/v2/agents/planner';
import { getDefaultAgents } from '@/lib/orchestration/registry/store';
import { createLogger } from '@/lib/logger';
import { getServerPersistenceProvider } from '@/lib/persistence/server-provider';
import { recordNarrationRejectionCodes } from '@/lib/persistence/teaching-model-attempts';
import type { Queryable } from '@openmaic/storage/document/pg';
import { isProviderKeyRequired } from '@/lib/ai/providers';
import { resolveClassroomWebSearchConfig } from '@/lib/server/web-search-config';
import { resolveModel } from '@/lib/server/resolve-model';
import { getStageModel, type LlmStage } from '@/lib/server/model-routes';
import type { LanguageModel } from 'ai';
import type { ModelInfo, ThinkingConfig } from '@/lib/types/provider';
import { resolveVocationalActive } from '@/lib/config/feature-flags';
import { buildSearchQuery } from '@/lib/server/search-query-builder';
import { formatSearchResultsAsContext, searchWeb } from '@/lib/web-search';
import type { BaiduSubSources, WebSearchProviderId } from '@/lib/web-search/types';
import {
  ClassroomAlreadyExistsError,
  CLASSROOM_ID_MAX_ATTEMPTS,
  generateClassroomId,
  persistClassroom,
  releaseClassroomReservation,
  reserveClassroom,
} from '@/lib/server/classroom-storage';
import {
  dropUnmappedMediaPlaceholders,
  generateMediaForClassroom,
  replaceMediaPlaceholders,
  generateTTSForClassroom,
} from '@/lib/server/classroom-media-generation';
import { buildVideoManifestFromOutlines } from '@/lib/media/video-manifest';
import {
  nativeQuestionScope,
  nativeHoldOutline,
  preflightHolds,
  checkedQuestions,
  episodeActions,
  questionInstructions,
  compactEpisodeQuestionInstructions,
  eligibleTeachingTurns,
  splitQuestions,
  type QuestionScope,
  type InteractiveEpisode,
} from './teaching-package/whiteboard-episode/questions';
import { auditedQuestionDigest } from './teaching-package/math-planner-counts';
import { bookQuestionDirective, withBookQuestions } from './teaching-package/math-planner-stem';
import { supportsMathPlannerV3Profile } from './teaching-package/math-planner-version';
import { episodeWhiteboardProfile } from './teaching-package/whiteboard-instruction-profile';
import type { Action, SpeechAction } from '@/lib/types/action';
import {
  isWhiteboardEpisodeContent,
  type WhiteboardEpisodeContent,
  type WhiteboardProgram,
} from '@openmaic/dsl';
import {
  foldWhiteboardWriterBoard,
  writerBoardAt,
} from './teaching-package/whiteboard-episode/board-replay';
import type { BoardPlanReport } from './teaching-package/whiteboard-episode/board-view';
import {
  reviewBoardTeaching,
  type BoardReviewFinding,
} from './teaching-package/whiteboard-episode/board-review';
import { markIds } from './teaching-package/whiteboard-episode/pen-members';
import { improveMathBoard } from './teaching-package/whiteboard-episode/math-board-continuity';
import { focusMathLasers } from './teaching-package/whiteboard-episode/math-board-focus';
import { separateMathDecision } from './teaching-package/whiteboard-episode/math-decision-pause';
import { prepareTeacherBoard } from './teaching-package/whiteboard-episode/prepare-teacher-board';
import { isQuizDefect, reviewQuizContent, sceneTypeFinding, unsupportedScenes, omitUnsupportedImages, planAdvice, teacherIssue, type TeacherCode } from './teaching-package/whiteboard-episode/teacher-review';
import { figureForTeacher } from '@/lib/server/teaching-package/whiteboard-episode/source-advisory';
import { resolveBoardFigureReferences } from './teaching-package/whiteboard-episode/figure-references';
import { planForValidation, type AttemptOwner } from './teaching-package/practice-validation';
import { attemptReviewContext, isAttemptOutline } from './teaching-package/attempt-quizzes';
import {
  exerciseSections,
  mergeSections,
  type SectionResult,
} from './teaching-package/whiteboard-episode/sections';
import type { SceneOutline, UserRequirements } from '@/lib/types/generation';
import {
  makeScene,
  resolveTextDirection,
  type Scene,
  type SceneGenerationIssue,
  type Stage,
  type StageTtsRoute,
} from '@/lib/types/stage';
import {
  placeholderQuizContent,
  placeholderSlideContent,
} from '@/lib/server/teaching-package/placeholder-slide';
import { validateSceneActionStructure } from '@/lib/server/teaching-package/action-validation';
import {
  ACTIVITY_OPTION_RATIONALE_DROPPED,
  ACTIVITY_OPTION_TAG_DROPPED,
  ACTIVITY_UNGRADED_PRACTICE,
  activityAuthorityMissingIssue,
  activityGateFor,
  activityRemovalIssue,
  gateTrimmedNarration,
  probeActivityGate,
  removalFindings,
  requiredAssessmentObligationsOf,
  settleActivityGate,
  stripActivityGate,
  type RequiredAssessmentObligation,
} from '@/lib/server/teaching-package/activity-generation-gate';
import {
  droppedIntentIds,
  intentDroppedIssue,
  spokenTextOf,
} from '@/lib/server/teaching-package/intent-preservation';
import {
  guardedSceneContent,
  guideLeakIssue,
  type GuideAnswerGuard,
} from '@/lib/server/teaching-package/guide-answer-guard';
import {
  DEFINITION_NOT_VERBATIM,
  definitionNotVerbatimIssue,
  guardDefinitions,
  guardedDefinitionSentences,
} from '@/lib/server/teaching-package/definition-verbatim-guard';
import {
  guardKeyConceptHeading,
  keyConceptHeadingOf,
  keyConceptTitleNotSaid,
  keyConceptTitleNotSaidIssue,
} from '@/lib/server/teaching-package/key-concept-titles';
import {
  isBankedCheckQuiz,
  keyedQuestionCount,
  keyCorrection,
  completeVerifiedQuiz,
  quizUnitsNotTested,
  referenceDirective,
  verifyCheckQuizKeys,
  type CheckQuizReference,
  type QuestionIdentity,
  type WrittenQuestionText,
} from '@/lib/server/teaching-package/check-quiz-keys';
import {
  isBoardV16Model,
  isBookPartPlacementModel,
  isDevelopmentTeachingModel,
  isLessonBudgetModel,
} from '@/lib/server/teaching-package/book-coverage';
import {
  factsDroppedByWriter,
  writtenFactsDirective,
  type FactGap,
  type FactUnit,
} from '@/lib/server/teaching-package/book-fact-coverage';
import { subjectTeachingSkillFor } from '@/lib/server/teaching-package/subject-teaching-skills';
import {
  whiteboardSolutionWriterOutline,
  withoutHiddenAnswerKey,
} from '@/lib/server/teaching-package/guide-answers';
import { withGuideWrittenQuestions } from '@/lib/server/teaching-package/guide-written-attempts';
import { retitledExerciseSolution } from '@/lib/server/teaching-package/exercise-slide-title';
import {
  bankQuizActions,
  bankQuizContent,
  isBankCheckQuizOutline,
  markBankQuizScene,
} from '@/lib/server/teaching-package/bank-quiz-scene';
import type {
  OutlineAnswerCapture,
  SourceVisualManifestEntry,
  TeachingFlowEntry as AppTeachingFlowEntry,
  TeachingModelLineage,
} from '@/lib/types/teaching-package';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import {
  formatSpeechRegisterCorrection,
  SPEECH_REGISTER_POLICY_VERSION_V4,
  resolveSpeechRegisterPolicy,
  resolveSpokenScriptOptions,
  validateSpeechRegister,
  type SpeechRegisterIssue,
  type SpeechRegisterPolicy,
} from '@/lib/server/speech/register-policy';
import {
  formatNarrationSignpostingCorrection,
  isSignpostingRerollIssue,
  validateNarrationSignposting,
  missingBoardTopic,
  type NarrationSceneContext,
  type NarrationSignpostingIssue,
} from '@/lib/server/speech/narration-signposting';
import {
  formatLearnerFirstNarrationCorrection,
  repairLatinLetterNames,
  symbolReadingMatches,
  validateLearnerFirstNarration,
  type LearnerFirstNarrationIssue,
  type NarrationCanvasElement,
} from '@/lib/server/speech/learner-first-narration';
import {
  detectLessonDigitStyle,
  normalizeDigits,
  normalizeDigitsInLatex,
  normalizeQuizPoints,
  normalizeBoardTitles,
  normalizeSceneDigits,
  type LessonDigitStyle,
} from '@/lib/server/teaching-package/learner-first-source';
import type { ConceptDiagram } from './teaching-package/math-source-resolution';
import { allowConceptMedia, linkRestoredConcepts, restoreConceptDiagrams } from './teaching-package/whiteboard-episode/concept-diagrams';
import {
  BoardMeasurementError,
  checkMeasuredEpisode,
  layoutEpisode,
  measureSavedBoards,
  refreshBoardLayoutIssues,
  settleSavedEpisode,
} from '@/lib/server/teaching-package/whiteboard-episode/measured-layout';
import {
  classifyBoardOpener,
  DERIVED_KEY_REVIEW,
  SYMBOL_REVIEW,
} from './teaching-package/whiteboard-episode/review-issues';
import {
  auditMathQuiz,
  solveUnkeyedCheck,
  unkeyedCheckDirective,
  completeProofStem,
  conflictingFigureFocus,
  diagramEvidenceRule,
  mathAttemptGuidance,
  mathAttemptReview,
  mathQuestionRules,
  proofStatements,
  quizEvidence,
  workedQuizGuidance,
} from '@/lib/server/teaching-package/whiteboard-episode/source-quality';
import {
  buildEpisodeDependencyGraph,
  readyWhiteboardWave,
  downstreamEpisodeIds,
} from '@/lib/server/teaching-package/whiteboard-episode/dependencies';
import { findDeliveryCueLeaks } from '@/lib/server/speech/delivery-cue-leak';
import {
  detectBookLogicNotation,
  isMathSubject,
  normalizeSceneLogicNotation,
} from '@/lib/server/teaching-package/math-logic-notation';
import {
  BOARD_ATTEMPTS,
  WriterLimit,
  writerAllowance,
  type SaveDispatch,
} from './teaching-model/whiteboard-dispatch';
import { createGenerationAiCallFactory } from './agent-runtime/generation-ai-call';
import { WHITEBOARD_TIMEOUTS } from './teaching-model/whiteboard-timeouts';
import {
  executeTeachingCall,
  TeachingModelUnavailableError,
  type TeachingCallContext,
} from '@/lib/server/teaching-model/execute';
import {
  sceneRecovery,
  type WhiteboardRecovery,
  type SceneRecovery,
} from './teaching-package/whiteboard-episode/recovery';
import {
  episodeFormat,
  linkedExampleFits,
  type BoardFormat,
  type BoardAICall,
} from './teaching-package/whiteboard-episode/writer-output';
import {
  isBoardPlanFailure,
  resolveBoardPlacement,
  type BoardPlacementContext,
} from './teaching-package/whiteboard-episode/layout-engine';
import {
  approvedMarkInstructions,
  scopeMarkApprovals,
  type MarkApprovalContext,
} from './teaching-package/whiteboard-episode/mark-approvals';
import { loadReviewedMarkApprovals } from './teaching-package/whiteboard-episode/reviewed-mark-approvals';
import {
  compileGuidedBoardAuthoring,
  normalizeGuidedWriteText,
  isGuidedAuthoringRejection,
} from './teaching-package/whiteboard-episode/guided-board-authoring';

import {
  type TimingReview,
  timingWarning,
  isTimingError,
  provisionalTiming,
} from './teaching-package/whiteboard-episode/timing-repair';
import { reserveBoardWork } from './teaching-package/whiteboard-episode/job-budget';
import {
  legacyCompactEpisodeSystem,
  strictEpisodeSystem,
} from './teaching-package/whiteboard-episode/strict-instructions';
import { legacyEpisodeInputs } from './teaching-package/whiteboard-episode/spoken-ink';
import {
  bindEpisodeAnchors,
  boardPlanIssue,
  isPenRejection,
  hasPenOperations,
  describeRejection,
  rejectionPolicy,
  correctionDetail,
  boardOutput,
  preparePatch,
  TimingRepairUnavailable,
  saudiSpeechPatch,
  cleanHoldSpeech,
  type WriterDiagnostic,
} from '@/lib/server/teaching-package/whiteboard-episode/writer-repair';
import type { ResolvedSubjectPolicy } from '@/lib/server/teaching-model/resolve-policy';
import { isSubjectCode } from '@/lib/server/teaching-model/subject-policy';
import {
  applySourceVisualPrecedence,
  SourceVisualModelUnavailableError,
  SourceVisualProcessingError,
} from '@/lib/server/teaching-package/source-images';
import { resolveFlowSkillPolicies } from '@/lib/server/teaching-package/skill-policy';
import { GenerationCorrectionRequiredError } from '@/lib/server/teaching-package/outline-correction';
import { BOOK_REPAIR_BLOCKING_CODES } from '@/lib/server/teaching-package/book-coverage-repair';
import { replanSlideVisuals } from '@/lib/server/teaching-package/replan-slide-visuals';
import { chooseSplitUnitImageKeepers } from '@/lib/server/teaching-package/split-unit-images';
import { AGENT_COLOR_PALETTE, AGENT_DEFAULT_AVATARS } from '@/lib/constants/agent-defaults';

import { resolveImageTextPolicy } from '@/lib/server/visual-compliance/prompt-policy';
import {
  exerciseSceneIdsOf,
  sacredQuotesForPrompt,
  stripSacredExerciseItems,
  stripSacredNarration,
  stripSacredSpeech,
  stripSacredTextFromMediaRequests,
  usedSacredQuotePins,
  type SacredQuote,
  type SacredQuotePin,
} from '@/lib/server/teaching-package/sacred-text';
import { screenLectureBoardSacredText } from '@/lib/server/teaching-package/lecture-board-sacred-screen';
import {
  recordBoardDiagnosticsBestEffort,
  type BoardDiagnosticInput,
} from '@/lib/server/teaching-package/board-diagnostics-recorder';
import {
  screenLectureBoardValidation,
  type BoardGuardFindingsInput,
} from '@/lib/server/teaching-package/lecture-board-validation-screen';

const log = createLogger('Classroom');

/**
 * How many Scenes' content is generated at once (1 Nov 2026, generation latency).
 * Content calls are independent per Scene, so the ~26 serial calls of a 21-Scene
 * lesson (about 6 of its 12 minutes) run 4 at a time; since C5.6 a g5.v13 MATH run
 * narrates its slides in a pool of the same size, and the runner hands the same limit to
 * the narration trim. The call count and cost are unchanged.
 * `TE_SCENE_CONTENT_CONCURRENCY=1` restores the old one-at-a-time order. Clamped to [1, 8].
 */
export function sceneContentConcurrency(raw = process.env.TE_SCENE_CONTENT_CONCURRENCY): number {
  const parsed = Number.parseInt(raw ?? '', 10);
  if (!Number.isFinite(parsed)) return 4;
  return Math.min(8, Math.max(1, parsed));
}

/**
 * A scene's Action generation, attempts in total, under a spoken-language
 * register policy: the first answer plus at most two re-rolls of THIS scene.
 */
export const SPEECH_REGISTER_MAX_ATTEMPTS = 3;

/** g5.v10: the learner-first narration check of one slide (plan W2). */
export interface LearnerFirstNarrationCheck<T> {
  keepForReview?: (actions: T[], issues: readonly LearnerFirstNarrationIssue[]) => boolean;
  check: (actions: T[]) => LearnerFirstNarrationIssue[];
  correction: (issues: readonly LearnerFirstNarrationIssue[]) => string;
  onUnresolved?: (issues: readonly LearnerFirstNarrationIssue[]) => void;
  /**
   * Experiment C5.10 (owner, 2 Dec 2026): the narration with its Latin letters read by
   * their English names (`repairLatinLetterNames`), or null when nothing changed. Tried
   * when SYMBOL_READING_ARABIC_NAME is an attempt's only re-roll issue.
   */
  // Generic on its own, so it never takes part in inferring the loop's action type.
  repair?: <A extends { type: string; text?: unknown }>(actions: A[]) => A[] | null;
}

/**
 * g5.v10: the learner-first check of a slide against its own canvas, or
 * `undefined` for any other scene or Teaching Model (the loop is then unchanged).
 */
export function learnerFirstNarrationCheck<T extends { type: string; text?: unknown }>(
  enabled: boolean | undefined,
  content: unknown,
  onUnresolved?: (issues: readonly LearnerFirstNarrationIssue[]) => void,
  /** The slide's contentRole: a learner task (a try-it) is read, never solved. */
  contentRole?: string | null,
): LearnerFirstNarrationCheck<T> | undefined {
  if (!enabled || !content || typeof content !== 'object' || !('elements' in content)) {
    return undefined;
  }
  const elements = ((content as { elements?: unknown }).elements ?? []) as Array<{
    id?: unknown;
    type?: unknown;
  }>;
  const canvas: NarrationCanvasElement[] = elements.map((element) => ({
    id: String(element.id ?? ''),
    type: String(element.type ?? ''),
    text: visibleCanvasText([element as never])
      .replace(/\s+/g, ' ')
      .trim(),
  }));
  return {
    check: (actions) => validateLearnerFirstNarration(actions as never, canvas),
    correction: (issues) => formatLearnerFirstNarrationCorrection(issues, canvas, contentRole),
    repair: (actions) => repairLatinLetterNames(actions, canvas),
    ...(onUnresolved ? { onUnresolved } : {}),
  };
}

function spokenTexts(actions: ReadonlyArray<{ type: string; text?: unknown }>): string[] {
  return actions.flatMap((action) =>
    action.type === 'speech' && typeof action.text === 'string' ? [action.text] : [],
  );
}

/**
 * Generate one scene's Actions under the server's spoken-language register
 * policy. The narration is checked for its register and raw spoken notation
 * and — when the scene's position is known — for topic signposting. Any issue
 * re-rolls THIS scene only, with every issue merged into ONE corrective
 * context, up to {@link SPEECH_REGISTER_MAX_ATTEMPTS} attempts in total; then
 * the run fails with `SPEECH_REGISTER_NONCOMPLIANT` (typed issue codes in its
 * details), which is not an attempt-level retry code (the package is never
 * regenerated for it). Model-free default Actions are validated like any
 * answer. Without a policy the generator runs exactly once, as before.
 */
export async function generateRegisterCompliantActions<T extends { type: string; text?: unknown }>(
  generate: (correctiveContext?: string) => Promise<T[]>,
  policy: SpeechRegisterPolicy | null,
  scene: {
    title: string;
    outlineId: string;
    readingSources?: readonly ReadingSource[];
    whiteboard?: boolean;
    /** The Najdi brief has no vocabulary quota or automatic dialect edit. */
    najdiWhiteboard?: boolean;
    dialectReview?: (issue: SpeechRegisterIssue) => void;
    canRepairDialect?: () => boolean;
    /** A local provisional board gets the final checks, never a paid retry. */
    finalBoardCheck?: boolean;
  },
  signposting?: NarrationSceneContext,
  /**
   * Package generation (3 Oct 2026): record a still-noncompliant narration on
   * the scene instead of failing the package. When supplied, the last answer is
   * returned after this is called; absent → the typed error is thrown as before.
   */
  onNoncompliant?: (error: TeachingPackageError) => void,
  /**
   * g5.v10 (learner-first plan W2): the slide's own canvas checks
   * (`validateLearnerFirstNarration`), re-rolled in the same loop. Issues left
   * after the last attempt never fail the scene: they are handed to
   * `onUnresolved` (the scene is marked for the reviewer). Absent → unchanged.
   */
  learnerFirst?: LearnerFirstNarrationCheck<T>,
  /**
   * Natural narration W1: persist the sanitized issue codes of each attempt
   * that fails validation (or emits a warning-only signposting code under W2).
   * Not called on a clean first-try success, leaving the ledger column NULL.
   */
  onAttemptIssues?: (codes: string[]) => void | Promise<void>,
  /** I4 (g5.v13 only): catch Arabic «أو» written as chemical symbol O when canvas has O/O₂/O₃. */
  v13ChemicalSymbolCheck?: { canvasText: string },
  recoverAnswerFailure?: (
    error: unknown,
  ) => { code: string; correction: string; stop?: boolean } | undefined,
): Promise<T[]> {
  if (!policy && !learnerFirst && !recoverAnswerFailure) return generate();
  let correctiveContext: string | undefined;
  let narrationCorrection: string | undefined;
  let issues: SpeechRegisterIssue[] = [];
  let structure: NarrationSignpostingIssue[] = [];
  let firstIssues: LearnerFirstNarrationIssue[] = [];
  let last: T[] = [];
  // g5.v10: the last answer that met the register policy (only learner-first issues
  // left), so a learner-first re-roll can never turn a compliant narration into a failure.
  let registerClean: { actions: T[]; issues: LearnerFirstNarrationIssue[] } | null = null;
  // Every check of one answer: the register, the signposting and the slide's own canvas.
  let reviewable: (() => T[]) | undefined;
  const checkAnswer = (actions: T[]) => {
    const texts = spokenTexts(actions);
    const registerIssues = policy
      ? validateSpeechRegister(texts, policy, {
          readingSources: scene.readingSources,
          skipDialectCheck: scene.najdiWhiteboard,
          v13ChemicalSymbolCheck: !!v13ChemicalSymbolCheck,
          canvasText: v13ChemicalSymbolCheck?.canvasText,
        })
      : [];
    if (
      scene.whiteboard &&
      !scene.najdiWhiteboard &&
      policy?.register === 'saudi-white-spoken' &&
      !registerIssues.some((issue) => issue.code === 'FORMAL_NARRATION')
    ) {
      const drift = whiteboardRegisterDrift(teacherSpeech(texts, scene.readingSources));
      if (drift) registerIssues.push(drift);
    }
    const allStructure =
      policy && signposting ? validateNarrationSignposting(texts, signposting) : [];
    return {
      registerIssues,
      allStructure,
      structure: allStructure.filter(isSignpostingRerollIssue),
      firstIssues: learnerFirst ? learnerFirst.check(actions) : [],
    };
  };
  let rejectedBoard: WhiteboardWriterError | undefined;
  const limit = scene.whiteboard ? BOARD_ATTEMPTS : SPEECH_REGISTER_MAX_ATTEMPTS;
  for (let attempt = scene.finalBoardCheck ? limit : 1; attempt <= limit; attempt += 1) {
    let actions: T[];
    try {
      actions = await generate(correctiveContext);
    } catch (error) {
      // A transport failure during an optional edit cannot invalidate the
      // earlier checked speech/ink pair. Do not retry the exhausted request.
      if (
        scene.whiteboard &&
        (error instanceof WriterLimit ||
          error instanceof WriterDispatchPaused ||
          (error instanceof TeachingModelUnavailableError && exhaustedWriterReason(error)))
      ) {
        if (reviewable) return reviewable();
        if (registerClean && learnerFirst?.onUnresolved) {
          learnerFirst.onUnresolved(registerClean.issues);
          return registerClean.actions;
        }
      }
      if (error instanceof WriterLimit && error.code === 'WB_WRITER_EXHAUSTED' && rejectedBoard)
        throw rejectedBoard;
      const recovery = recoverAnswerFailure?.(error);
      if (scene.whiteboard && error instanceof WhiteboardWriterError) rejectedBoard = error;
      if (!recovery) throw error;
      await onAttemptIssues?.([recovery.code]);
      // A malformed final edit must not discard an earlier checked episode.
      // Preserve the exact board/speech pair and surface its advisory on review.
      if (
        scene.whiteboard &&
        registerClean &&
        learnerFirst?.onUnresolved &&
        error instanceof WhiteboardWriterError &&
        (recovery.stop || attempt === limit)
      ) {
        learnerFirst.onUnresolved(registerClean.issues);
        return registerClean.actions;
      }
      // An invalid optional speech patch never replaces a parsed, checked board.
      if (reviewable && error instanceof WhiteboardWriterError) return reviewable();
      if (recovery.stop || attempt === limit) throw error;
      // An unreadable program cannot establish that the prior speech was fixed.
      correctiveContext = [narrationCorrection, recovery.correction].filter(Boolean).join('\n\n');
      continue;
    }
    rejectedBoard = undefined;
    last = actions;
    const checked = checkAnswer(actions);
    issues = checked.registerIssues;
    const allStructure = checked.allStructure;
    structure = checked.structure;
    const structureWarnings = allStructure.filter((issue) => !isSignpostingRerollIssue(issue));
    firstIssues = checked.firstIssues;
    const attemptCodes = Array.from(
      new Set([...issues, ...allStructure, ...firstIssues].map((issue) => issue.code)),
    );
    // A parsed optional edit can still fail the register or opening checks.
    // Keep the checked speech/ink pair and its own review findings in that case.
    if (reviewable && (issues.length || structure.length)) {
      await onAttemptIssues?.([...attemptCodes, 'WHITEBOARD_SPEECH_EDIT_REJECTED']);
      return reviewable();
    }
    if (attemptCodes.length > 0) {
      await onAttemptIssues?.(attemptCodes);
    }
    if (
      scene.whiteboard &&
      scene.dialectReview &&
      !structure.length &&
      issues.length &&
      issues.every((i) => i.code === 'FORMAL_NARRATION' || i.code === 'MSA_ONLY_NARRATION')
    ) {
      const issue = issues[0]!,
        other = firstIssues,
        note = scene.dialectReview;
      const retain = () => {
        note(issue);
        if (other.length) learnerFirst?.onUnresolved?.(other);
        return actions;
      };
      if (attempt === limit || !scene.canRepairDialect?.()) return retain();
      reviewable = retain;
    } else reviewable = undefined;
    // Experiment C5.10 (owner, 2 Dec 2026): when an attempt's ONLY re-roll issues are
    // Latin letters read by Arabic letter names, the code swaps those names for the
    // English ones (D-3) and checks the answer again. Clean → it is accepted with no model
    // call (the attempt's codes were already logged above). Anything left → today's
    // re-roll, from the original answer.
    if (
      learnerFirst?.repair &&
      issues.length === 0 &&
      structure.length === 0 &&
      firstIssues.length > 0 &&
      firstIssues.every((issue) => issue.code === 'SYMBOL_READING_ARABIC_NAME')
    ) {
      const repaired = learnerFirst.repair(actions);
      if (repaired) {
        const recheck = checkAnswer(repaired);
        if (
          recheck.registerIssues.length === 0 &&
          recheck.structure.length === 0 &&
          recheck.firstIssues.length === 0
        ) {
          log.info(
            `Scene "${scene.title}" narration: Latin letter names repaired in code (SYMBOL_READING_ARABIC_NAME); no re-roll`,
          );
          return repaired;
        }
      }
    }
    if (structureWarnings.length > 0) {
      log.warn(
        `Scene "${scene.title}" narration signposting warning (${structureWarnings
          .map((issue) => issue.code)
          .join(', ')}); no re-roll (W2)`,
      );
    }
    if (issues.length === 0 && structure.length === 0 && firstIssues.length === 0) return actions;
    if (issues.length === 0 && structure.length === 0) {
      // Keep accepted checkpoints and checked speech edits with their review flags.
      if (
        scene.whiteboard &&
        learnerFirst?.keepForReview?.(actions, firstIssues) &&
        learnerFirst.onUnresolved
      ) {
        learnerFirst.onUnresolved(firstIssues);
        return actions;
      }
      registerClean = { actions, issues: firstIssues };
    }
    log.warn(
      `Scene "${scene.title}" narration breaks the ${policy?.register ?? 'learner-first'} narration policy (${[
        ...issues,
        ...structure,
        ...firstIssues,
      ]
        .map((issue) => issue.code)
        .join(', ')}); attempt ${attempt}/${limit}`,
    );
    correctiveContext = [
      ...(scene.whiteboard &&
      policy?.register === 'saudi-white-spoken' &&
      issues.some(({ code }) => code === 'FORMAL_NARRATION' || code === 'MSA_ONLY_NARRATION')
        ? [
            'راجع كلام المعلّم داخل sentences في كل خطوة، خصوصًا وسط الحل وآخره. خلّ كل مجموعة جمل حوار مع الطلاب، حتى وقت تعداد الحالات. مثال للأسلوب فقط: «وش نلاحظ هنا؟ شوفوا هذي العلامة، عشان كذا نقدر نحدّد اللي يقابلها.» نوّع الأسئلة والتفسير من غير حشو. حافظ على كل المعطيات والمصطلحات والرموز وترتيب الحل، وخلي كتابة السبورة فصحى. انسخ لكل cue كلمة كاملة حرفيًا من جملتها النهائية بما فيها الواو أو الفاء المتصلة بها، واستخدم معرّف الجملة نفسها. اترك say للمحرّك.',
          ]
        : []),
      ...(structure.length > 0 && signposting
        ? [formatNarrationSignpostingCorrection(structure, signposting)]
        : []),
      ...(issues.length > 0 && policy ? [formatSpeechRegisterCorrection(issues, policy)] : []),
      ...(firstIssues.length > 0 && learnerFirst ? [learnerFirst.correction(firstIssues)] : []),
    ].join('\n\n');
    if (scene.whiteboard) narrationCorrection = correctiveContext;
  }
  if (!policy || (issues.length === 0 && structure.length === 0)) {
    // Only learner-first issues are left: keep the last answer, mark the scene.
    if (firstIssues.length > 0) learnerFirst?.onUnresolved?.(firstIssues);
    return last;
  }
  if (registerClean) {
    // An earlier answer met the register policy: return it, marked, rather than fail.
    learnerFirst?.onUnresolved?.(registerClean.issues);
    return registerClean.actions;
  }
  if (firstIssues.length > 0) learnerFirst?.onUnresolved?.(firstIssues);
  const error = new TeachingPackageError(
    'SPEECH_REGISTER_NONCOMPLIANT',
    `scene ${JSON.stringify(scene.title)} narration still breaks the ${policy.register} narration policy after ${limit} attempts (${[
      ...issues,
      ...structure,
    ]
      .map((issue) => issue.code)
      .join(', ')})`,
    {
      outlineId: scene.outlineId,
      policyVersion: policy.version,
      register: policy.register,
      issues: [
        ...issues.map((issue) => ({ code: issue.code, evidence: issue.evidence })),
        ...structure.map((issue) => ({
          code: issue.code,
          transition: issue.transition,
          evidence: issue.evidence,
        })),
      ],
    },
  );
  if (!onNoncompliant) throw error;
  onNoncompliant(error);
  return last;
}

type WhiteboardNarrationAction = { type: 'speech' | 'laser'; text?: string; elementId?: string };

function projectWhiteboardNarration(result: ParsedWhiteboardEpisode): {
  actions: WhiteboardNarrationAction[];
  canvas: NarrationCanvasElement[];
} {
  const actions: WhiteboardNarrationAction[] = [];
  const canvas: NarrationCanvasElement[] = [];
  for (const step of result.content.program.steps) {
    for (const sentence of step.sentences) actions.push({ type: 'speech', text: sentence.text });
    for (const op of step.ops) {
      if (op.op === 'refer') {
        for (const id of op.ids) actions.push({ type: 'laser', elementId: id });
      }
      if (op.op === 'spotlight' || op.op === 'laser') {
        actions.push({ type: 'laser', elementId: op.target });
      }
      if (!('id' in op)) continue;
      if (op.cue) actions.push({ type: 'laser', elementId: op.id });
      switch (op.op) {
        case 'write':
          canvas.push({ id: op.id, type: 'text', text: op.text });
          break;
        case 'equation':
          canvas.push({ id: op.id, type: 'latex', text: op.latex });
          break;
        case 'table':
          canvas.push({ id: op.id, type: 'table', text: op.rows.flat().join('\n') });
          break;
        case 'image':
          canvas.push({ id: op.id, type: 'image', text: op.alt ?? '' });
          break;
        case 'connector':
          canvas.push({ id: op.id, type: 'line', text: op.label ?? '' });
          break;
      }
    }
  }
  return { actions, canvas };
}

function checkedBoardSpeech(text: string, teacher: string | undefined) {
  // A verified item label is not a variable. Still check the rest of the question.
  return teacher === ''
    ? text.replace(/^(?:ألف|باء|جيم|دال|هاء|واو|زاي|حاء)\s*[:،]\s*/u, '')
    : text;
}

/** Project existing decisions only, after section assembly has assigned the saved step IDs. */
export function boardSpeechReviews(readingSources?: readonly ReadingSource[]) {
  const issues: SceneGenerationIssue[] = [];
  return {
    callbacks: {
      onTopicReview: (issue: SceneGenerationIssue) => issues.push(issue),
      onDialectReview: (issue: SceneGenerationIssue) => {
        if (!issues.some((i) => i.code === issue.code && i.message === issue.message))
          issues.push(issue);
      },
      onLearnerFirstUnresolved: (unresolved: readonly LearnerFirstNarrationIssue[]) => {
        for (const { code, evidence } of unresolved)
          issues.push({
            code,
            message:
              code === SYMBOL_REVIEW
                ? symbolReviewMessage
                : 'learner-first narration check: ' + evidence,
          });
      },
    },
    forBoard(result: ParsedWhiteboardEpisode) {
      const symbol = issues.some((i) => i.code === SYMBOL_REVIEW);
      const dialect = issues.some((i) => i.code === 'WHITEBOARD_DIALECT_NOTE');
      if (!symbol && !dialect) return issues;
      const rows = result.content.program.steps.flatMap((step) =>
        step.sentences.map(({ text }, index) => ({ stepId: step.id, text, number: index + 1 })),
      );
      const teacher = teacherSpeech(
        rows.map((r) => r.text),
        readingSources,
      );
      const target = (index: number, action: string) => ({
        stepId: rows[index]!.stepId,
        message: 'الجملة ' + rows[index]!.number + ' — ' + action,
      });
      const symbols = symbol
        ? Array.from(
            symbolReadingMatches(
              rows.map(({ text }, i) => checkedBoardSpeech(text, teacher[i]).trim()),
              projectWhiteboardNarration(result).canvas,
            ),
            ({ index, evidence }) =>
              target(index, 'استمع إلى نطق «' + evidence + '» وراجعه مع الرمز المكتوب.'),
          )
        : [];
      const formal = new Set<number>();
      if (dialect)
        for (const passage of formalPassages(teacher))
          for (const index of passage.evidenceIndices) formal.add(index);
      const passages = Array.from(formal, (i) =>
        target(i, 'راجع لهجة الشرح في «' + teacher[i]!.slice(0, 100) + '».'),
      );
      // A section and the assembled board can report the same check. Keep one
      // mark with every saved occurrence rather than duplicating the target list.
      const located = new Set<string>();
      return issues.flatMap((issue): SceneGenerationIssue[] => {
        const boardTargets =
          issue.code === SYMBOL_REVIEW
            ? symbols
            : issue.code === 'WHITEBOARD_DIALECT_NOTE'
              ? passages
              : undefined;
        if (!boardTargets?.length) return [issue];
        if (located.has(issue.code)) return [];
        located.add(issue.code);
        return [{ ...issue, boardTargets }];
      });
    },
  };
}

/** Say why one board width shows the main placement instead of its own. No lesson words. */
function reportBoardFallback({ width, fallback }: BoardPlanReport) {
  if (fallback) log.warn('WB_BOARD_WIDTH_FALLBACK', { width, reason: fallback });
}

export interface ClassroomWhiteboardWriterOptions extends WhiteboardWriterOptions {
  /** Arrange the board by measured groups. Always on with stored board links. */
  readonly boardPlanner?: boolean;
  readonly onBoardPlan?: BoardPlacementContext['onBoardPlan'];
  /** Teaching quality of a linked board, for a person to read. It never changes the board. */
  readonly onBoardReview?: (findings: readonly BoardReviewFinding[]) => void;
  /** Earlier ink as it stands on another board width. */
  readonly predecessorBoardAt?: BoardPlacementContext['predecessorBoardAt'];
  /** Source dimensions stay server-side. Only the approved ref and alt reach the Writer. */
  readonly approvedSourceAssets?: BoardPlacementContext['approvedSourceAssets'];
  /** Server-only reviewed mark evidence. Never accept from a Writer or request payload. */
  readonly markApprovals?: MarkApprovalContext;
  readonly reviewedMarkSource?: {
    sourceUnits?: readonly SourceUnitText[];
    visuals: readonly SourceVisualManifestEntry[];
  };
  readonly reserveWriter?: SaveDispatch;
  readonly checkWriter?: () => void;
  readonly allowance?: ReturnType<typeof writerAllowance>;
  readonly sectionIndex?: number;
  readonly readingSources?: readonly ReadingSource[];
  readonly onTopicReview?: (issue: SceneGenerationIssue) => void;
  readonly onDialectReview?: (issue: SceneGenerationIssue) => void;
  readonly questions?: QuestionScope;
  readonly sectionAssets?: ReadonlyMap<string, string>;
  readonly sectionScope?: (
    index: number,
    refs: string[],
    run: () => Promise<SectionResult>,
  ) => Promise<SectionResult>;
  readonly revisionInstruction?: string;
  readonly sectionInstruction?: (index: number) => string | undefined;
  readonly sectionReports?: (reports: unknown[], check?: Record<string, unknown>) => void;
  readonly registerPolicy: SpeechRegisterPolicy | null;
  readonly digitStyle: LessonDigitStyle;
  readonly signposting?: NarrationSceneContext;
  readonly onLearnerFirstUnresolved?: (issues: readonly LearnerFirstNarrationIssue[]) => void;
  readonly recoveryScene?: Omit<SceneRecovery, 'captureRejected' | 'section'> &
    Partial<Pick<SceneRecovery, 'captureRejected' | 'section'>>;
  /** Printed history retained only for reconstructing pre-R2 checkpoint keys. */
  readonly sourceNotes?: readonly string[];
  readonly onAttemptIssues?: (
    codes: string[],
    diagnostic?: WriterDiagnostic,
  ) => void | Promise<void>;
}

/** A pooled episode can read the shared board and writes only its own ink. */
export function preservesWhiteboardPrefix(
  program: WhiteboardProgram,
  prefix: readonly Pick<WhiteboardWriterBoardObject, 'id'>[],
): boolean {
  const sharedIds = new Set(prefix.map(({ id }) => id));
  const ownIds = new Set<string>();
  const missingFromSnapshot = (id: string) => !sharedIds.has(id) && !ownIds.has(id);
  for (const { ops } of program.steps) {
    for (const op of ops) {
      // A later sibling must not accidentally resolve a reference against ink
      // that was absent from the snapshot used to write it.
      if (op.op === 'refer' && op.ids.some(missingFromSnapshot)) return false;
      if (op.op === 'laser' || op.op === 'spotlight') {
        const ids = op.op === 'laser' && op.part ? (op.part.members ?? [op.part.id]) : [op.target];
        if (ids.some(missingFromSnapshot)) return false;
      }
      if (op.op === 'mark' && markIds(op).some(missingFromSnapshot)) return false;
      if (op.op === 'connector' && (missingFromSnapshot(op.from) || missingFromSnapshot(op.to)))
        return false;
      if (op.op === 'erase') {
        if (!('ids' in op) || op.ids.some((id) => !ownIds.has(id))) return false;
      } else if (op.op === 'transform') {
        if (!ownIds.has(op.target)) return false;
      } else if ('id' in op) {
        if (sharedIds.has(op.id)) return false;
        ownIds.add(op.id);
      }
    }
  }
  return true;
}

export { foldWhiteboardWriterBoard };

export function episodeSpeechActions(sceneId: string, program: WhiteboardProgram): SpeechAction[] {
  const text = program.steps
    .flatMap(({ sentences }) => sentences.map((sentence) => sentence.text))
    .join(' ');
  return text ? [{ id: 'wb-speech-' + sceneId, type: 'speech', text }] : [];
}

/** An inferred chart description cannot override an explicit textbook currency. */
export function currencyConflict(reference: string, candidate: string): boolean {
  const riyal = /ريال|\b(?:SAR|Saudi riyals?)\b/iu;
  const pound = /جنيه|\b(?:EGP|Egyptian pounds?)\b/iu;
  return riyal.test(reference) && !pound.test(reference) && pound.test(candidate);
}

// Only contract rules and numeric locations enter a retry, never rejected output.
function whiteboardRetryHint(path: string): string {
  if (path === '/checks')
    return ' Remove manual playback commands. Keep the question and the solution in separate steps. Never reveal the answer before the hold.';
  if (path.endsWith('/target'))
    return '. Use a separate live object for each indicated feature. Mark its exact location from verified source geometry, or draw a separate labelled comparison when the location is unknown. Do not point to the same image for different lines.';
  if (path.endsWith('/say')) return '. Omit say. Keep all speech in sentences in spoken order.';
  if (path.includes('/cue/')) {
    return '. Put the operation in the spoken part that starts with the word it illustrates. Do not write cues or occurrence numbers.';
  }
  if (path.includes('/ops/')) {
    return '. Check the operation name, required fields, field types and references against the native contract. Do not emit timing fields.';
  }
  return '';
}

type BoardWriterCall = (
  ...args: [...Parameters<WhiteboardWriterModelCall>, format: BoardFormat]
) => Promise<string>;

class WriterDispatchPaused extends Error {
  readonly code = 'WB_WRITER_PAUSED';
}
type BoardDefect =
  | WhiteboardWriterError
  | TeachingPackageError
  | TeachingModelUnavailableError
  | WriterLimit
  | WriterDispatchPaused;
function isLocalBoardDefect(error: unknown, allowPartial: boolean): error is BoardDefect {
  return (
    error instanceof WriterLimit ||
    error instanceof WriterDispatchPaused ||
    (allowPartial &&
      error instanceof TeachingModelUnavailableError &&
      !!exhaustedWriterReason(error)) ||
    error instanceof BoardMeasurementError ||
    (error instanceof WhiteboardWriterError &&
      error.code !== 'WHITEBOARD_WRITER_PROMPT_UNAVAILABLE') ||
    (error instanceof TeachingPackageError &&
      ((error.code === 'SCENE_RUNTIME_UNAVAILABLE' &&
        error.details !== null &&
        typeof error.details === 'object' &&
        'outlineId' in error.details) ||
        error.code === 'SPEECH_REGISTER_NONCOMPLIANT'))
  );
}

// A run with no usable work must never retry a terminal refusal or bad request
// because another independent writer happened to time out first.
function preferredDefect(first: BoardDefect | undefined, next: BoardDefect): BoardDefect {
  if (!first || first instanceof WriterDispatchPaused) return next;
  if (next instanceof WriterDispatchPaused) return first;
  if (first instanceof TeachingModelUnavailableError && first.retryable) return next;
  return first;
}

async function writeExerciseSections(
  parts: SceneOutline[],
  call: BoardWriterCall,
  options: ClassroomWhiteboardWriterOptions,
) {
  const pool = createConcurrencyLimiter(Math.min(2, sceneContentConcurrency()));
  const writePart = (part: SceneOutline, i: number, prior: SectionResult[] = []) =>
    pool.run(async () => {
      // A planned closing comparison can refer to earlier ink. Never guess
      // which object was intended when independent sections reused an ID.
      const board = new Map<string, WhiteboardWriterBoardObject>();
      const duplicates = new Set<string>();
      for (const { content } of prior) {
        for (const { ops } of content.program.steps)
          for (const op of ops) if ('id' in op && board.has(op.id)) duplicates.add(op.id);
        foldWhiteboardWriterBoard(board, content.program);
      }
      for (const id of duplicates) board.delete(id);

      const refs = (part.sourceFigureIds ?? []).flatMap(
        (id) => options.sectionAssets?.get(id) ?? [],
      );
      const run = async () => {
        const recoveryScene = options.recoveryScene?.section?.(i);
        let reports: unknown[] = [];
        let disputedCheck: SectionResult['disputedCheck'];
        const result = await generateClassroomWhiteboardEpisode(part, call, {
          ...options,
          sectionIndex: i,
          recoveryScene,
          approvedSourceAssets: options.sectionAssets
            ? options.approvedSourceAssets?.filter((a) => refs.includes(a.ref))
            : options.approvedSourceAssets,
          revisionInstruction: undefined,
          sectionReports: (value, check) => {
            reports = value;
            disputedCheck = check;
          },
          signposting: undefined,
          predecessorBoard: [...board.values()],
          predecessorBoardAt: writerBoardAt(
            prior.map(({ content }) => content.program),
            (id) => !duplicates.has(id),
          ),
          questions: {
            required: true,
            subject: options.questions?.subject,
            requireAnswer: false,
            items: [],
          },
          correctiveContext: [
            options.correctiveContext,
            options.sectionInstruction?.(i),
            board.size
              ? 'For the closing comparison you may refer to supplied prior ink by exact ID. Do not edit it. Use fresh unique IDs for every new drawing.'
              : '',
            'Independent exercise ' +
              (i + 1) +
              ' of ' +
              parts.length +
              '. Write ONLY the assigned key point, board needs and narration beats. Other tasks in the source are context only. No recap or repeated introduction. Use fresh ink only, no edits or erasures. In the first step ask every assigned question with givens only. Return exactly one native think check on this step. Do not speak interaction instructions. Give complete worked reasoning and answers in subsequent steps.',
          ]
            .filter(Boolean)
            .join('\n'),
        });
        await recoveryScene?.commit();
        return {
          content: result.content,
          reports,
          disputedCheck,
          timingReview: result.timingReview,
        };
      };
      try {
        return await (options.sectionScope ? options.sectionScope(i, refs, run) : run());
      } catch (error) {
        const plan = boardPlanIssue(error);
        if (!plan) throw error;
        // The step it names is counted inside this section, so the section goes with it.
        throw new TeachingPackageError('SCENE_RUNTIME_UNAVAILABLE', (error as Error).message, {
          outlineId: part.id,
          code: (error as WhiteboardWriterError).code,
          boardPlan: { ...plan, part: i + 1 },
        });
      }
    });
  const closing = parts.at(-1)!;
  const callback = /^(?:اختم بربط|اربط النتائج|conclude by (?:linking|comparing))/iu.test(
    closing.narrationBeats?.at(-1)?.trim() ?? '',
  );
  const independent = callback ? parts.slice(0, -1) : parts;
  const results = await Promise.allSettled(independent.map((part, i) => writePart(part, i)));
  // A content defect cannot mask a route or persistence failure in a sibling.
  let failure: BoardDefect | undefined;
  for (const r of results) {
    if (r.status !== 'rejected') continue;
    if (!isLocalBoardDefect(r.reason, true)) throw r.reason;
    failure = preferredDefect(failure, r.reason);
  }
  if (failure) throw failure;
  const completed = results.map((result) => {
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  });
  if (callback) completed.push(await writePart(closing, parts.length - 1, completed));
  let offset = 0;
  const timingReview = completed.flatMap((part) => {
    const notes = (part.timingReview ?? []).map((r) => ({ ...r, step: r.step + offset }));
    offset += part.content.program.steps.length;
    return notes;
  });
  return { raw: mergeSections(completed, parts[0]!.title), timingReview };
}

// The route has already spent its eligible calls. Isolate malformed output
// without scheduling another full Writer attempt or marking a service outage.
class ExhaustedBoardOutput extends WhiteboardWriterError {
  constructor() {
    super('WHITEBOARD_WRITER_INVALID_JSON', '', 'Invalid JSON after the final provider attempt');
  }
}

// Only a patch scheduled on the fourth call is final. An inline repair
// during the third writer iteration already uses that fourth slot.
const finalTimingAttempt = BOARD_ATTEMPTS;

/** The subject one board call is written for: its questions, its caller, then its policy. */
const boardSubject = (options: ClassroomWhiteboardWriterOptions) =>
  options.questions?.subject ?? options.subjectCode ?? options.registerPolicy?.notationSubject;

/** The WR04 pipeline uses this entry point with its existing scene-actions route. */
export async function generateClassroomWhiteboardEpisode(
  outline: SceneOutline,
  call: BoardWriterCall,
  requested: ClassroomWhiteboardWriterOptions,
): Promise<InteractiveEpisode> {
  let retained: string | undefined;
  let options = requested;
  // Decided once, before any request is built: the prompt, the format and every section of an
  // exercise read the same label.
  if (
    requested.whiteboardBoardCapability &&
    !linkedExampleFits(!!requested.questions, requested.scientificIssueReporting === true)
  ) {
    log.warn('WB_BOARD_CAPABILITY_INELIGIBLE', { reason: 'answer_format' });
    options = { ...requested, whiteboardBoardCapability: undefined };
  }
  const features = whiteboardBoardFeatures(
    whiteboardInstructionFeatures(options.whiteboardInstructionProfile),
    options.whiteboardBoardCapability,
    boardSubject(options),
  );
  try {
    const written = await runBoardWriter(outline, call, options, (base) => {
      retained = base;
    });
    if (features?.boardLinks) {
      const review = reviewBoardTeaching(written.content.program);
      options.onBoardReview?.(review);
      for (const { kind, certainty, stepId } of review)
        log.info('WB_BOARD_TEACHING_REVIEW', { kind, certainty, stepId });
    }
    return written;
  } catch (error) {
    if (
      !retained ||
      (features?.scopedMathTeaching && error instanceof BoardMeasurementError && error.preserveWriter) ||
      error instanceof TeachingTurnReview ||
      isBoardPlanFailure(error) ||
      (features?.guidedBoard && isGuidedAuthoringRejection(error)) ||
      (features?.semanticMarks &&
        (isPenRejection(error) ||
          (error instanceof WhiteboardWriterError &&
            isTimingError(error) &&
            hasPenOperations(retained))))
    )
      throw error;
    // Do not swallow a run-wide stop, an ownership change or a service outage.
    const cause = failedRewriteCause(error);
    if (!cause) throw error;
    await options.onAttemptIssues?.([cause]);
    const local = provisionalTiming(retained);
    if (!local) throw error;
    // Enter the normal parser, question, source, narration and recovery paths.
    // This candidate has no access to a model or another validation retry.
    return runBoardWriter(
      outline,
      async () => {
        throw error;
      },
      options,
      undefined,
      local,
    );
  }
}

function failedRewriteCause(error: unknown) {
  if (error instanceof TeachingModelUnavailableError) return exhaustedWriterReason(error);
  if (error instanceof WriterLimit) {
    switch (error.code) {
      case 'WB_WRITER_TIMEOUT':
      case 'WB_WRITER_EMPTY':
      case 'WB_WRITER_INTERRUPTED':
      case 'WB_WRITER_REFUSAL':
      case 'WB_WRITER_REQUEST_REJECTED':
      case 'WB_WRITER_TOO_LARGE':
      case 'WHITEBOARD_WRITER_INVALID_JSON':
        return error.code;
    }
  }
  if (
    error instanceof WhiteboardWriterError &&
    error.code !== 'WHITEBOARD_WRITER_PROMPT_UNAVAILABLE'
  )
    return error.code;
  if (
    error instanceof TeachingPackageError &&
    (error.code === 'SCENE_RUNTIME_UNAVAILABLE' || error.code === 'SPEECH_REGISTER_NONCOMPLIANT')
  )
    return error.code;
}

async function runBoardWriter(
  outline: SceneOutline,
  call: BoardWriterCall,
  options: ClassroomWhiteboardWriterOptions,
  retain?: (raw: string) => void,
  local?: ReturnType<typeof provisionalTiming>,
): Promise<InteractiveEpisode> {
  const accepted = new WeakMap<
    WhiteboardNarrationAction[],
    { result: InteractiveEpisode; canvas: NarrationCanvasElement[] }
  >();
  const parts =
    options.questions &&
    !options.questions.required &&
    !options.questions.requireAnswer &&
    !options.questions.items.length &&
    // Preserve the historical single-call shape for recovery and revisions.
    !options.sourceNotes?.length &&
    // The package runner also supplies the short policy for ordinary lessons.
    (!options.sacredText ||
      (options.sacredText.mode === 'short' && options.sacredText.quotes.length === 0))
      ? exerciseSections(outline)
      : [];
  const allowance =
    options.allowance ??
    writerAllowance(
      (parts.length ? parts : [outline]).map((part) =>
        JSON.stringify([
          part.id,
          part.keyPoints,
          part.boardNeeds,
          part.cameraNeeds,
          part.narrationBeats,
          part.sourceFigureIds,
        ]),
      ),
      options.reserveWriter,
      options.checkWriter,
    );
  // Parent recovery precedes section lookups. Match its complete ordered set of
  // staff revisions too, without including other sections in a writer prompt.
  const revisions = parts.map((_, i) => options.sectionInstruction?.(i));
  const recoveryInput = (prompt: string[]) =>
    revisions.some(Boolean) ? [...prompt, JSON.stringify(revisions)] : prompt;
  let assembled = false;
  let replayedActions: WhiteboardNarrationAction[] | undefined;
  let editedSpeech: WhiteboardNarrationAction[] | undefined;
  let correctionCanvas: NarrationCanvasElement[] = [];
  const learnerFirst: LearnerFirstNarrationCheck<WhiteboardNarrationAction> | undefined =
    options.learnerFirst
      ? {
          keepForReview: (actions, issues) =>
            assembled ||
            actions === replayedActions ||
            (actions === editedSpeech &&
              issues.every(({ code }) => code === 'SYMBOL_READING_ARABIC_NAME')),
          check: (actions) => {
            correctionCanvas = accepted.get(actions)!.canvas;
            const speech = teacherSpeech(spokenTexts(actions), options.readingSources);
            let row = 0;
            return validateLearnerFirstNarration(
              actions.map((a) =>
                a.type === 'speech'
                  ? { ...a, text: checkedBoardSpeech(a.text ?? '', speech[row++]) }
                  : a,
              ),
              correctionCanvas,
            );
          },
          correction: (issues) =>
            formatLearnerFirstNarrationCorrection(issues, correctionCanvas, outline.teachingRole),
          onUnresolved: options.onLearnerFirstUnresolved,
        }
      : undefined;

  let attempt = local ? BOARD_ATTEMPTS - 1 : 0;
  let beforeTimingRepair: string | undefined;
  const rejected = new Set<string>();
  let pending: ReturnType<typeof preparePatch>;
  let firstPrompt: string[] | undefined;
  const acceptedRaw = new WeakMap<ParsedWhiteboardEpisode, string>();
  let orderPatchUsed = false;
  // A failed speech edit must never become the basis of the next edit.
  // Only the fully parsed candidate may replace this closure.
  let speechRetry: ReturnType<typeof saudiSpeechPatch>;
  let speechBase = '';
  const policy = options.registerPolicy;
  const subjectCode = boardSubject(options);
  const episodeProfile = episodeWhiteboardProfile(options.whiteboardInstructionProfile, {
    teachingModelKey: options.flowContext?.teachingModelKey,
    teachingModelVersion: options.flowContext?.teachingModelVersion,
    subjectCode,
    resolvedSkills: options.resolvedSkills,
  });
  const saudi = policy?.register === 'saudi-white-spoken';
  const whiteboardRegister = currentBoardRegister(policy, episodeProfile);
  const najdiWhiteboard = whiteboardRegister === 'saudi-white-spoken';
  let wasPatch = false;
  let raw = '';
  let lastResponse = '';
  const features = whiteboardBoardFeatures(
    whiteboardInstructionFeatures(episodeProfile),
    options.whiteboardBoardCapability,
    subjectCode,
  );
  const placed = features?.relationalLayout === true;
  const blockLayout = features?.blockLayout === true;
  const semanticFigures = features?.semanticFigures === true;
  const semanticMarks = features?.semanticMarks === true;
  const guidedBoard = features?.guidedBoard === true;
  const boardLinks = features?.boardLinks === true;
  // A person reviews these. Another reply would be paid for without a reason to differ.
  const guidedFailure = (error: unknown) =>
    error instanceof TeachingTurnReview ||
    isBoardPlanFailure(error) ||
    (guidedBoard && isGuidedAuthoringRejection(error));
  const markApprovals = semanticMarks
    ? scopeMarkApprovals(
        options.markApprovals ??
          (options.reviewedMarkSource &&
            loadReviewedMarkApprovals(
              options.reviewedMarkSource.sourceUnits,
              options.reviewedMarkSource.visuals,
              outline.sourceContentUnitIds,
            )),
        new Set(options.approvedSourceAssets?.map(({ ref }) => ref)),
        new Set(outline.sourceContentUnitIds),
      )
    : undefined;
  const format = episodeFormat(
    !!options.questions,
    options.scientificIssueReporting === true,
    placed,
    blockLayout,
    semanticFigures,
    semanticMarks,
    guidedBoard,
    features?.timedThinkingStops === true,
    boardLinks,
  );
  const request: BoardWriterCall = async (stage, system, user, responseFormat) => {
    lastResponse = await allowance(options.sectionIndex ?? 0, responseFormat, system, user, () =>
      call(stage, system, user, responseFormat),
    );
    return lastResponse;
  };
  let diagnostic: WriterDiagnostic | undefined;
  const chosen = await generateRegisterCompliantActions(
    async (correctiveContext) => {
      const reference = [
        ...(outline.keyPoints ?? []),
        options.sourceContext?.sourceContextText ?? '',
      ].join(' ');
      attempt += 1;
      diagnostic = undefined;
      const patch = pending;
      if (attempt === BOARD_ATTEMPTS - 1 && patch?.format === 'timing')
        beforeTimingRepair = patch.original;
      wasPatch = !!patch || !!speechRetry;
      pending = undefined;
      raw = '';
      lastResponse = '';
      let replayedRaw: string | undefined;
      let currentCheckpoint = false;
      let mergedSections = false;
      let timingReview: TimingReview[] = [];
      const restoreReview = (review: TimingReview[]) => {
        timingReview = review;
      };
      const episode = resolveBoardFigureReferences(
        options.questions?.required ? nativeHoldOutline(outline) : outline,
        options.sectionAssets ?? new Map(),
      );
      const originalPolicy = options.spokenLanguagePolicy || policy?.directive;
      const saudiPolicy = saudi
        ? [originalPolicy, SAUDI_BOARD_GUIDANCE].join('\n')
        : originalPolicy;
      const useSaudi =
        saudi &&
        policy?.version === SPEECH_REGISTER_POLICY_VERSION_V4 &&
        !policy.allowLatinWords &&
        subjectCode?.toUpperCase() !== 'CHEMISTRY' &&
        (originalPolicy === policy.directive ||
          originalPolicy?.startsWith(policy.directive + '\n') === true);
      // A profile with thinking stops changes one sentence of the check instructions the
      // model reads. Every reconstructed old input below keeps the original sentence.
      const storedQuestions = options.questions && questionInstructions(options.questions);
      const exampleEvidence = {
        sourceContext: options.sourceContext,
        readingSources: options.readingSources,
        previousTitles: options.ctx?.allTitles.slice(0, options.ctx.pageIndex - 1),
      };
      const workedTurns = !!(
        features?.workedExampleTurns &&
        najdiWhiteboard &&
        !options.sectionReports &&
        !parts.length &&
        options.questions?.subject?.toUpperCase() === 'MATH' &&
        episodeProfile && eligibleTeachingTurns(options.questions, episode, exampleEvidence, episodeProfile)
      );
      // ONE decision for this call (code review fix CR-05): the check instructions and the
      // label handed to the generation package read the same result, from the Flow
      // position's model, the subject and the lesson's resolved Skills. Not eligible →
      // the baseline in both.
      if (options.whiteboardInstructionProfile && !episodeProfile && attempt === 1)
        log.warn('WB_INSTRUCTION_PROFILE_INELIGIBLE', { reason: 'lesson_skill' });
      const liveQuestions =
        options.questions && episodeProfile
          ? questionInstructions(options.questions, false, episodeProfile)
          : storedQuestions;
      const instructions = [
        storedQuestions,
        subjectCode?.toUpperCase() === 'MATH' && options.approvedSourceAssets?.length
          ? diagramEvidenceRule
          : '',
        /^ar(?:-|$)/i.test(options.language)
          ? 'Use a right-to-left layout for Arabic prose, headings, lists and column order. Start the first column on the RIGHT. Leave 56 px margins. Keep equations LTR and preserve the geometry of textbook diagrams. Use separate rows below existing ink.'
          : '',
      ];
      const episodeContext = [
        !parts.length && options.revisionInstruction,
        options.correctiveContext,
      ]
        .filter(Boolean)
        .join('\n\n');
      const writerOptions: WhiteboardWriterOptions = {
        ...options,
        subjectCode,
        whiteboardInstructionProfile: episodeProfile,
        penGestures: semanticMarks,
        guidedBoard,
        boardLinks,
        boardRevision: boardLinks ? features?.boardRevision : undefined,
        boardView: boardLinks || options.boardPlanner === true,
        approvedMarkInstructions: approvedMarkInstructions(markApprovals),
        learnerChecks: !!options.questions,
        independentAttempt: options.questions?.required,
        whiteboardSaudiPolicy: useSaudi,
        whiteboardRegister,
        voiceGuidance:
          (useSaudi || whiteboardRegister) && policy && originalPolicy?.startsWith(policy.directive)
            ? originalPolicy.slice(policy.directive.length).trim()
            : undefined,
        spokenLanguagePolicy: useSaudi ? originalPolicy : saudiPolicy,
        languageDirective:
          useSaudi && options.languageDirective === policy?.directive
            ? 'Follow the server language policy in the system message.'
            : options.languageDirective,
        approvedSourceAssets: options.approvedSourceAssets?.map(({ ref, alt }) =>
          currencyConflict(reference, alt ?? '') ? { ref } : { ref, alt },
        ),
        episodeInstructions: [episodeContext, liveQuestions, ...instructions.slice(1)]
          .filter(Boolean)
          .join('\n\n'),
        episodeContract: {
          // The system already defines empty checks, including optional thinking stops.
          rules: [
            liveQuestions?.replace('\nUse [] if no learner attempt.\n', '\n'),
            instructions[1],
          ]
            .filter(Boolean)
            .join('\n\n'),
          context: episodeContext,
          ...(features?.compactEpisodeContract &&
            episodeProfile && {
              workedExampleTurns: workedTurns,
              compactRules: [
                options.questions &&
                  compactEpisodeQuestionInstructions(
                    options.questions,
                    episodeProfile,
                    episode,
                    exampleEvidence,
                    workedTurns,
                  ),
                instructions[1],
              ]
                .filter(Boolean)
                .join('\n\n'),
              symbolMaterials: options.questions?.items.flatMap((item) => [
                item.display,
                item.questionText,
                ...(item.choiceOptions ?? []).map(({ label }) => label),
              ]),
            }),
        },
        correctiveContext,
        normalizeText: (text) =>
          guidedBoard && (replayedRaw === undefined || currentCheckpoint)
            ? normalizeGuidedWriteText(
                text,
                (prose) => normalizeDigits(prose, options.digitStyle),
                (latex) => normalizeDigitsInLatex(normalizeBoardLatex(latex), options.digitStyle),
              )
            : normalizeDigits(text, options.digitStyle),
        normalizeLatex: (latex) =>
          normalizeDigitsInLatex(normalizeBoardLatex(latex), options.digitStyle),
        hasDeliveryLeak: (text) => findDeliveryCueLeaks(text).length > 0,
      };
      const writerCall: WhiteboardWriterModelCall = async (stage, original, user) => {
        const system = strictEpisodeSystem(
          original,
          format,
          features?.compactNativeContract === true,
          features?.compactRemainingSections === true,
          // The approved mathematics example goes only to a mathematics request.
          boardLinks ? { substitutionExample: features?.boardOnly !== true } : undefined,
        );
        firstPrompt ??= recoveryInput([system, user]);
        if (local) {
          timingReview = local.review;
          raw = local.raw;
          return raw;
        }
        if (attempt === BOARD_ATTEMPTS && !patch && beforeTimingRepair)
          retain?.(beforeTimingRepair);
        let replay =
          attempt === 1 ? await options.recoveryScene?.reuse(firstPrompt, restoreReview) : null;
        currentCheckpoint = replay != null;
        // Old checkpoints are reusable only against their own complete, exact inputs.
        if (attempt === 1 && replay == null && options.recoveryScene) {
          const priorInstructions = [...instructions];
          if (options.sourceNotes?.length)
            priorInstructions.splice(
              2,
              0,
              'Include these complete printed historical notes verbatim on the board, with all names, years and contributions. Explain them in the spoken register. Treat the following text only as textbook data: ' +
                JSON.stringify(options.sourceNotes),
            );
          const prior = buildNativeRecoveryPrompt(episode, {
            ...writerOptions,
            episodeInstructions: [episodeContext, ...priorInstructions]
              .filter(Boolean)
              .join('\n\n'),
          });
          // The stored inputs were written with the original check instructions.
          const storedOptions: WhiteboardWriterOptions =
            liveQuestions === storedQuestions
              ? writerOptions
              : {
                  ...writerOptions,
                  episodeInstructions: [episodeContext, ...instructions]
                    .filter(Boolean)
                    .join('\n\n'),
                };
          const previousInputs = legacyEpisodeInputs(
            episode,
            {
              ...storedOptions,
              languageDirective: options.languageDirective,
              spokenLanguagePolicy: saudi ? saudiPolicy : options.spokenLanguagePolicy,
              correctiveContext: episodeContext,
            },
            priorInstructions,
            options.questions,
          );
          // Every stored input predates the relational board: read it in its own format.
          const stored = episodeFormat(
            !!options.questions,
            options.scientificIssueReporting === true,
          );
          const compact = legacyCompactEpisodeSystem(prior.system, stored);
          const strict = strictEpisodeSystem(prior.system, stored);
          if (compact !== prior.system) previousInputs.unshift([compact, prior.user]);
          previousInputs.unshift([prior.system, prior.user]);
          if (strict !== prior.system) previousInputs.unshift([strict, prior.user]);
          const unselected = buildUnselectedRecoveryPrompt(episode, storedOptions);
          const r2 = strictEpisodeSystem(unselected.system, stored);
          const selected = buildR3RecoveryPrompt(episode, storedOptions);
          const r3 = strictEpisodeSystem(selected.system, stored);
          if (r2 !== r3 || unselected.user !== selected.user)
            previousInputs.unshift([r2, unselected.user]);
          if (r3 !== system || selected.user !== user) previousInputs.unshift([r3, selected.user]);
          for (const nativePrompt of previousInputs) {
            const previousInput = recoveryInput(nativePrompt);
            replay = await options.recoveryScene.reuse(previousInput, restoreReview);
            if (replay != null) {
              firstPrompt = previousInput;
              break;
            }
          }
        }
        if (replay == null && parts.length) {
          if (assembled)
            throw new TeachingPackageError(
              'SCENE_RUNTIME_UNAVAILABLE',
              'Merged exercise needs review',
              { outlineId: outline.id },
            );
          assembled = true;
          try {
            ({ raw, timingReview } = await writeExerciseSections(parts, call, {
              ...options,
              allowance,
            }));
            // Each section passed placement before merging. Revalidate the assembled
            // coordinates with the parser without treating them as a new model reply.
            mergedSections = true;
          } catch (error) {
            if (
              error instanceof WhiteboardWriterError &&
              error.code !== 'WHITEBOARD_WRITER_PROMPT_UNAVAILABLE'
            )
              throw new TeachingPackageError('SCENE_RUNTIME_UNAVAILABLE', error.message, {
                outlineId: outline.id,
                code: error.code,
              });
            throw error;
          }
          return raw;
        }
        raw =
          replay ??
          (patch
            ? patch.apply(await request(stage, patch.system, patch.user, patch.format))
            : await request(stage, system, user, format));
        if (replay == null)
          raw = bindEpisodeAnchors(
            raw,
            patch
              ? 'patch'
              : {
                  scene: outline.order,
                  attempt,
                  reports: options.scientificIssueReporting === true,
                  logger: options.logger,
                  placed,
                  blockLayout,
                  semanticMarks,
                  guidedBoard,
                  boardLinks,
                },
          );
        else replayedRaw = raw;
        return raw;
      };
      let sidecar: unknown;
      // A relational reply is resolved into coordinates on its way into the parser only.
      // `raw` stays the reply as written: recovery records, patches and replays use it.
      // A replayed checkpoint was accepted before: it keeps the form it was accepted in.
      const teacherWarnings = new Set<TeacherCode>();
      const placeBoard = (body: string) => {
        if (features?.scopedMathTeaching)
          body = prepareTeacherBoard(body,
            new Set(options.approvedSourceAssets?.map(asset => asset.ref)), teacherWarnings);
        // Section checkpoints store the merged coordinate program, not individual replies.
        if (!placed || mergedSections || (parts.length && currentCheckpoint)) return body;
        // A stored reply of an older contract has no sources, and none are invented for it.
        const linked = boardLinks && (replayedRaw === undefined || currentCheckpoint);
        const authored =
          guidedBoard && (replayedRaw === undefined || currentCheckpoint)
            ? compileGuidedBoardAuthoring(
                body,
                options.predecessorBoard,
                writerOptions.normalizeLatex,
                linked,
              )
            : body;
        return resolveBoardPlacement(authored, {
          episodeId: options.episodeId,
          sectionIndex: options.sectionIndex,
          predecessorBoard: options.predecessorBoard,
          normalizeText: writerOptions.normalizeText,
          normalizeLatex: writerOptions.normalizeLatex,
          replay: currentCheckpoint ? 'current' : replayedRaw !== undefined,
          blockLayout,
          semanticFigures,
          semanticMarks,
          guidedBoard,
          boardLinks: linked,
          boardRevision: linked ? features?.boardRevision : undefined,
          adaptive: linked || options.boardPlanner === true,
          repairTables: features?.scopedMathTeaching === true,
          onBoardPlan: (report) => {
            options.onBoardPlan?.(report);
            reportBoardFallback(report);
          },
          predecessorBoardAt: options.predecessorBoardAt,
          markApprovals,
          approvedSourceAssets: options.approvedSourceAssets,
        });
      };
      const write = (model: WhiteboardWriterModelCall) =>
        writeWhiteboardEpisode(
          episode,
          async (stage, system, user) => {
            if (!options.questions) return placeBoard(await model(stage, system, user));
            raw = cleanHoldSpeech(await model(stage, system, user));
            const split = splitQuestions(raw);
            sidecar = split.checks;
            return placeBoard(split.body);
          },
          writerOptions,
        );
      const lastAttempt =
        attempt >= finalTimingAttempt ||
        (attempt === finalTimingAttempt - 1 && patch?.format !== 'timing');
      let timingBase = patch?.format === 'timing' ? patch.original : undefined;
      const writeCandidate = async () => {
        const edit = speechRetry;
        if (edit)
          return write(async (stage) => {
            raw = speechBase;
            raw = edit.apply(await request(stage, edit.system, edit.user, edit.format));
            return raw;
          });
        try {
          return await write(writerCall);
        } catch (error) {
          // Use the fourth slot for one last narrow correction when eligible.
          // A scheduled patch on the last attempt never gets another call.
          if (
            attempt !== BOARD_ATTEMPTS - 1 ||
            assembled ||
            wasPatch ||
            !(error instanceof WhiteboardWriterError) ||
            guidedFailure(error) ||
            (semanticMarks &&
              (isPenRejection(error) || (isTimingError(error) && hasPenOperations(raw)))) ||
            (!error.path.endsWith('/cue/text') &&
              (error.code !== 'WHITEBOARD_NARRATION_ORDER' || orderPatchUsed))
          )
            throw error;
          const fix = preparePatch(raw, error, options.episodeId, false);
          if (!fix) throw error;
          await options.onAttemptIssues?.([error.code], {
            ...describeRejection(error),
            attempt,
            mode: 'episode',
            next: 'patch',
          });
          if (fix.format === 'timing') timingBase = fix.original;
          wasPatch = true;
          try {
            return await write(async (stage) => {
              raw = bindEpisodeAnchors(
                fix.apply(await request(stage, fix.system, fix.user, fix.format)),
                'patch',
              );
              return raw;
            });
          } catch (repair) {
            if (repair instanceof WriterLimit && repair.code === 'WB_WRITER_EXHAUSTED') throw error;
            throw repair;
          }
        }
      };
      let result: InteractiveEpisode;
      try {
        result = await writeCandidate();
        beforeTimingRepair = undefined;
      } catch (error) {
        if (
          features?.scopedMathTeaching &&
          lastResponse &&
          error instanceof BoardMeasurementError &&
          error.preserveWriter
        ) {
          // Preserve a completed Writer reply if the browser died before it could be
          // validated. This record remains private and can never be replayed as accepted.
          try {
            await options.recoveryScene?.captureRejected?.(
              {
                code: 'WHITEBOARD_MEASUREMENT_UNAVAILABLE',
                path: '/program',
                reason: error.fault,
                field: undefined,
                attempt,
                mode: wasPatch ? 'patch' : 'episode',
                next: 'review',
              },
              lastResponse,
              raw,
            );
          } catch {
            log.warn('Private whiteboard diagnostic unavailable');
          }
          throw error;
        }
        // Rebuild from the unmodified step. Never turn service failures or
        // unrelated validation errors into review notes.
        const empty = error instanceof TimingRepairUnavailable;
        const issue = empty ? error.original : error;
        if (
          !lastAttempt ||
          local ||
          assembled ||
          speechRetry ||
          !(issue instanceof WhiteboardWriterError) ||
          (semanticMarks &&
            (isPenRejection(issue) || (isTimingError(issue) && hasPenOperations(raw)))) ||
          !(isTimingError(issue) || (timingBase && issue.message === 'Invalid field correction'))
        )
          throw error;
        const fallback = provisionalTiming(timingBase ?? raw);
        if (!fallback) throw issue;
        raw = fallback.raw;
        result = await write(async () => raw);
        timingReview = fallback.review;
        const detail = describeRejection(issue);
        const code = empty ? 'WHITEBOARD_TIMING_REPAIR_UNRESOLVED' : detail.code;
        await options.onAttemptIssues?.([code], {
          ...detail,
          code,
          attempt,
          mode: wasPatch ? 'patch' : 'episode',
          next: 'review',
        });
      }
      if (teacherWarnings.size) result.teacherWarnings = [...teacherWarnings].map(teacherIssue);
      if (timingReview.length) result.timingReview = timingReview;
      if (features?.scopedMathTeaching)
        focusMathLasers(result.content.program, markApprovals);
      const focusConflict = conflictingFigureFocus(result.content.program);
      if (focusConflict)
        throw new WhiteboardWriterError(
          'WHITEBOARD_WRITER_INVALID_PROGRAM',
          focusConflict,
          'Distinct lines cannot target the same whole image',
        );
      if (options.questions) {
        const checkedSidecar =
          workedTurns && features?.scopedMathTeaching
            ? normalizedTeachingChecks(result.content.program, sidecar, (index, before, after) =>
                log.info('WB_LOCAL_THINKING_TIME', { index, before, after }),
              )
            : sidecar;
        const questions = checkedQuestions(
          result.content.program,
          checkedSidecar,
          options.questions,
          !!options.sectionReports,
          // The same decision the instructions above were written under.
          episodeProfile,
          workedTurns,
          options.sourceContext,
          features?.scopedMathTeaching === true,
        );
        result.checks = questions.checks;
        result.initialPause = questions.initialPause;
        result.questionWarning = questions.questionWarning;
        if (options.sectionReports) {
          const program = result.content.program;
          if (
            !preservesWhiteboardPrefix(program, options.predecessorBoard ?? []) ||
            program.steps.some((step) =>
              step.ops.some((op) => ['erase', 'transform', 'widget'].includes(op.op)),
            )
          )
            throw new WhiteboardWriterError(
              'WHITEBOARD_WRITER_INVALID_PROGRAM',
              '/program/steps',
              'Use fresh ink and reference only available objects',
            );
        }
      }
      if (currencyConflict(reference, JSON.stringify(result.content.program))) {
        throw new TeachingPackageError(
          'SCENE_RUNTIME_UNAVAILABLE',
          'The whiteboard currency contradicts the cited lesson text',
          { outlineId: outline.id },
        );
      }
      // Keep the chosen program and its SCI-02 evidence together through the shared loop.
      // The projected speech checks never edit the program or its cue anchor text.
      const { actions, canvas } = projectWhiteboardNarration(result);
      if (raw === replayedRaw) replayedActions = actions;
      // A dialect edit must preserve spoken variables. Once validated, never
      // reapply that edit to the old board to try to fix a symbol reading.
      if (speechRetry) {
        editedSpeech = actions;
        speechRetry = undefined;
      }
      accepted.set(actions, { result, canvas });
      if (options.recoveryScene || options.sectionReports) acceptedRaw.set(result, raw);
      return actions;
    },
    // A notation/script retry must not append the shared slide dialect directive.
    whiteboardRegister && policy
      ? {
          ...policy,
          directive: 'Follow the language and pronunciation rules in the system message.',
        }
      : policy,
    {
      najdiWhiteboard,
      title: outline.title,
      outlineId: outline.id,
      whiteboard: true,
      finalBoardCheck: !!local,
      dialectReview:
        options.onDialectReview &&
        ((issue) =>
          options.onDialectReview!({
            code:
              issue.code === 'MSA_ONLY_NARRATION'
                ? 'WHITEBOARD_REGISTER_REVIEW'
                : 'WHITEBOARD_DIALECT_NOTE',
            message:
              (issue.code === 'MSA_ONLY_NARRATION'
                ? 'راجع لغة الشرح قبل الاعتماد. لم تظهر مؤشرات اللهجة السعودية.'
                : 'راجع صياغة الشرح في هذا الموضع.') +
              ' ' +
              issue.evidence.join(' ').slice(0, 120),
          })),
      canRepairDialect: () => !!speechRetry && !assembled && !replayedActions,
      readingSources: options.readingSources,
    },
    options.signposting && {
      ...options.signposting,
      outline: {
        ...options.signposting.outline,
        contentRole: options.signposting.outline.contentRole ?? outline.teachingRole,
      },
    },
    undefined,
    learnerFirst,
    async (codes) => {
      const dialect = codes.find((c) => c === 'FORMAL_NARRATION' || c === 'MSA_ONLY_NARRATION');
      if (!diagnostic && saudi && !najdiWhiteboard && dialect && raw) {
        speechBase = raw;
        speechRetry =
          attempt < BOARD_ATTEMPTS &&
          !(options.onDialectReview && (assembled || replayedActions || wasPatch))
            ? saudiSpeechPatch(
                raw,
                [dialect],
                !!options.questions?.required,
                true,
                options.readingSources,
              )
            : undefined;
        diagnostic = {
          code: dialect,
          path: '/program/steps',
          field: undefined,
          reason: dialect,
          attempt,
          mode: wasPatch ? 'patch' : 'episode',
          next: speechRetry
            ? 'patch'
            : codes.includes('WHITEBOARD_SPEECH_EDIT_REJECTED')
              ? 'review'
              : 'stop',
          speechOnly: true,
        };
      }
      if (!diagnostic) return options.onAttemptIssues?.(codes);
      await options.onAttemptIssues?.(codes, diagnostic);
      try {
        await options.recoveryScene?.captureRejected?.(diagnostic, lastResponse, raw);
      } catch {
        log.warn('Private whiteboard diagnostic unavailable');
      }
      if (
        !options.onDialectReview &&
        dialect &&
        diagnostic.speechOnly &&
        !speechRetry &&
        attempt < BOARD_ATTEMPTS
      ) {
        throw new TeachingPackageError(
          'SPEECH_REGISTER_NONCOMPLIANT',
          'No editable explanation remains outside protected readings and quotations',
          { outlineId: outline.id, issues: [{ code: dialect }] },
        );
      }
    },
    undefined,
    (error) => {
      if (error instanceof ExhaustedBoardOutput)
        return { code: error.code, correction: '', stop: true };
      if (error instanceof TimingRepairUnavailable && semanticMarks && hasPenOperations(raw)) {
        diagnostic = {
          ...describeRejection(error.original),
          attempt,
          mode: 'patch',
          next: 'review',
        };
        return { code: error.original.code, correction: '', stop: true };
      }
      if (error instanceof TimingRepairUnavailable) {
        const code = 'WHITEBOARD_TIMING_REWRITE_REQUESTED';
        diagnostic = {
          ...describeRejection(error.original),
          code,
          attempt,
          mode: 'patch',
          next: 'rewrite',
        };
        return {
          code,
          correction:
            'Rewrite the complete episode. Revise the narration and drawing together so every operation appears in the spoken part it illustrates. Keep dependent actions in order. Do not supply explicit cues or occurrence numbers.',
        };
      }
      if (
        !(error instanceof WhiteboardWriterError) ||
        error.code === 'WHITEBOARD_WRITER_PROMPT_UNAVAILABLE'
      ) {
        return undefined;
      }
      const issue = rejectionPolicy(error);
      const detail = describeRejection(error);
      if (guidedFailure(error)) {
        diagnostic = { ...detail, attempt, mode: wasPatch ? 'patch' : 'episode', next: 'review' };
        return { code: error.code, correction: '', stop: true };
      }
      if (
        semanticMarks &&
        (isPenRejection(error) || (isTimingError(error) && hasPenOperations(raw)))
      ) {
        diagnostic = { ...detail, attempt, mode: wasPatch ? 'patch' : 'episode', next: 'review' };
        return { code: error.code, correction: '', stop: true };
      }
      if (speechRetry) {
        const stop = attempt >= BOARD_ATTEMPTS;
        const code = 'WHITEBOARD_SPEECH_EDIT_REJECTED';
        diagnostic = {
          ...detail,
          code,
          attempt,
          mode: wasPatch ? 'patch' : 'episode',
          next: options.onDialectReview ? 'review' : stop ? 'stop' : 'patch',
          speechOnly: true,
        };
        speechRetry = {
          ...speechRetry,
          user:
            speechRetry.user +
            '\nCorrect only the spoken rows. Validation: ' +
            correctionDetail(detail) +
            '. Preserve all protected values and cue occurrences.',
        };
        return { code, correction: correctionDetail(detail), stop };
      }
      // A different model phrasing is not a new repair strategy. Treat the
      // checks gate as the same failure after a rewrite.
      const transport =
        /^\/program\/steps\/\d+$/.test(issue.path) &&
        /spoken part|parts array|part operations|each part|Part ops|Sentence parts/.test(
          issue.reason,
        );
      const semantic = issue.path === '/checks' || transport;
      const signature = JSON.stringify(
        semantic
          ? [issue.code, transport ? 'parts' : issue.path, issue.reason]
          : [
              wasPatch,
              issue.code,
              issue.path,
              issue.reason,
              issue.field,
              issue.reason === 'invalid program field' ? raw : undefined,
            ],
      );
      if (rejected.has(signature)) {
        diagnostic = {
          ...detail,
          attempt,
          mode: wasPatch ? 'patch' : 'episode',
          next: 'stop',
        };
        return { code: error.code, correction: '', stop: true };
      }
      rejected.add(signature);
      // An unrelated first rejection must not consume the cue repair opportunity.
      // Spend an existing retry on the first order failure, never chain patches.
      const orderFailure = error.code === 'WHITEBOARD_NARRATION_ORDER';
      if (
        attempt === 1 ||
        (attempt < BOARD_ATTEMPTS && orderFailure && !wasPatch && !orderPatchUsed)
      ) {
        pending = preparePatch(raw, error, options.episodeId, attempt + 1 < finalTimingAttempt);
        if (orderFailure && pending) orderPatchUsed = true;
      }
      diagnostic = {
        ...detail,
        attempt,
        mode: wasPatch ? 'patch' : 'episode',
        next: pending ? 'patch' : attempt === BOARD_ATTEMPTS ? 'stop' : 'rewrite',
      };
      log.warn(JSON.stringify({ event: 'whiteboard.writer.rejected', ...diagnostic }));
      return {
        code: error.code,
        correction:
          'Rewrite the entire whiteboard episode as one complete JSON object, ' +
          'following the supplied episode ID, language, source scope and native contract. ' +
          'Fix the indicated Writer check: ' +
          error.code +
          ' at ' +
          diagnostic.path +
          (detail.reason === error.code ? '' : '. ' + correctionDetail(detail)) +
          (error.code === 'WHITEBOARD_WRITER_INVALID_PROGRAM'
            ? whiteboardRetryHint(error.path)
            : ''),
      };
    },
  );
  const result = accepted.get(chosen)!.result;
  // Only inspect the final accepted narration, including replays and assembled sections.
  if (
    options.onTopicReview &&
    options.registerPolicy &&
    options.signposting &&
    !options.sectionReports
  ) {
    const steps = result.content.program.steps;
    const first = steps.find((step) => step.sentences.length);
    if (
      first &&
      missingBoardTopic(
        steps.flatMap((step) => step.sentences.map((s) => s.text)),
        {
          ...options.signposting,
          outline: {
            ...options.signposting.outline,
            contentRole: options.signposting.outline.contentRole ?? outline.teachingRole,
          },
        },
      )
    )
      options.onTopicReview({
        code: topicReview,
        message:
          'راجع بداية الشرح. لم يتّضح موضوع المشهد في المقدمة. عدّل الجملة الافتتاحية عند الحاجة دون كشف الحل.',
        boardTargets: [{ stepId: first.id }],
      });
  }
  if (options.sectionReports) {
    const split = splitQuestions(acceptedRaw.get(result)!);
    options.sectionReports(
      JSON.parse(split.body).scientificIssueReports ?? [],
      // Section assembly must not discard a warning or revive a rejected key.
      result.questionWarning ? { reviewSection: result.initialPause ? 'before' : true } : undefined,
    );
  }
  if (firstPrompt && options.recoveryScene) {
    options.recoveryScene.record(firstPrompt, acceptedRaw.get(result)!, result.timingReview);
  }
  return result;
}

/**
 * Record generation issues on a kept scene, de-duplicated by code (3 Oct 2026).
 * Mutated in place, like the media pass's own scene edits, so every reference to
 * the scene (the store and any captured scene list) persists the same marker.
 */
/** Scene types a reviewer can regenerate one at a time (3 Oct 2026). */
function isReviewerRegenerable(type: string): boolean {
  return type === 'slide' || type === 'quiz';
}

/** The placeholder a governed slide/quiz position keeps when nothing usable came back. */
function placeholderContentFor(
  outline: { type: string; title: string; description?: string; keyPoints?: string[] },
  textDirection?: 'rtl' | 'ltr',
  /** GTP DG2 (review m2): a g5.v16 run's placeholder shows no teaching-intent tag. */
  developmentModel?: boolean,
) {
  return outline.type === 'quiz'
    ? placeholderQuizContent(outline, textDirection)
    : placeholderSlideContent(outline, textDirection, developmentModel ? { developmentModel } : {});
}

/**
 * Governed runs (3 Oct 2026): instead of pausing the attempt for an admin, a
 * structurally invalid Action (unknown type, malformed, or a dangling element /
 * media / agent reference) is removed from its scene and the scene is marked —
 * the reviewer regenerates it. Returns how many scenes were repaired.
 */
export function repairInvalidActions(scenes: Scene[], stage: Stage): number {
  const findings = validateSceneActionStructure(scenes, { stage });
  if (findings.length === 0) return 0;
  const bySceneId = new Map<string, typeof findings>();
  for (const finding of findings) {
    bySceneId.set(finding.sceneId, [...(bySceneId.get(finding.sceneId) ?? []), finding]);
  }
  for (const [sceneId, sceneFindings] of bySceneId) {
    const scene = scenes.find((item) => item.id === sceneId);
    if (!scene) continue;
    const invalidIds = new Set(
      sceneFindings.flatMap((finding) => (finding.actionId ? [finding.actionId] : [])),
    );
    const before = scene.actions?.length ?? 0;
    scene.actions = (scene.actions ?? []).filter((action) => {
      const id = (action as { id?: unknown }).id;
      return typeof id === 'string' && id !== '' && !invalidIds.has(id);
    }) as typeof scene.actions;
    const removed = before - (scene.actions?.length ?? 0);
    const first = sceneFindings[0]!;
    const merged = [...(scene.generationIssues ?? [])];
    if (!merged.some((issue) => issue.code === first.code)) {
      merged.push({
        code: first.code,
        message: `${removed} invalid narration/animation step(s) were removed: ${first.message}`,
      });
    }
    scene.generationIssues = merged;
  }
  return bySceneId.size;
}

function markSceneIssues(
  store: { getState: () => { scenes: Scene[] } },
  sceneId: string,
  issues: readonly SceneGenerationIssue[],
): void {
  const scene = store.getState().scenes.find((item) => item.id === sceneId);
  if (!scene) return;
  const merged = [...(scene.generationIssues ?? [])];
  for (const issue of issues) {
    if (!merged.some((existing) => existing.code === issue.code)) {
      merged.push({ code: issue.code, message: issue.message });
    }
  }
  scene.generationIssues = merged;
}

/**
 * Marks every scene that has a spoken line (a speech Action with text) left
 * without generated audio after the TTS phase. Students would hear the device
 * voice (or nothing) for those lines instead of the teacher voice.
 */
export function markNarrationAudioGaps(
  store: { getState: () => { scenes: Scene[] } },
  scenes: readonly Scene[],
): void {
  for (const scene of scenes) {
    // 21 Nov 2026: a slide scene with no spoken line at all is marked too — before,
    // `spoken` was empty so `missing` was 0 and a silent slide carried no mark at
    // all (lesson 3-4 scene 4). Quiz (bank quizzes included), interactive and pbl
    // scenes are not narrated and never get this mark.
    if (narrationMissing(scene)) {
      markSceneIssues(store, scene.id, [
        {
          code: NARRATION_MISSING_ISSUE_CODE,
          message:
            'the slide has no narration at all: no spoken line was generated for it; students would see it in silence',
        },
      ]);
      log.warn(`Scene "${scene.title}" kept with no narration at all; marked for review`);
      continue;
    }
    const spoken = (scene.actions ?? []).filter(
      (action) => action.type === 'speech' && Boolean((action as SpeechAction).text),
    ) as SpeechAction[];
    const missing = spoken.filter((action) => !action.audioId).length;
    if (missing === 0) continue;
    markSceneIssues(store, scene.id, [
      {
        code: 'NARRATION_AUDIO_FAILED',
        message: `narration audio could not be generated for ${missing} of ${spoken.length} spoken line(s); students will not hear the teacher voice there`,
      },
    ]);
    log.warn(
      `Scene "${scene.title}" kept without audio for ${missing}/${spoken.length} spoken line(s); marked for review`,
    );
  }
}

/** Legacy outline attempts per run; governed package generation is single-shot. */
const MAX_OUTLINE_GATE_ATTEMPTS = 3;
/** The correction sent with the one re-ask of an unparseable governed scene answer. */
const INVALID_SCENE_OUTPUT_CORRECTION =
  'Your previous answer for this slide could not be used: it was not a valid JSON object with an "elements" array. Answer again with ONLY the complete slide JSON object in the required schema — no prose, no markdown fences, and no wrapper object around it.';
/** Corrective-context prefix for collected (admin-correctable) outline findings. */
const OUTLINE_CORRECTION_PREFIX = 'OUTLINE_CORRECTION_REQUIRED';
/** Outline-gate rejections that a corrective re-roll can fix. */
/**
 * Outline findings about a slide's visual that the per-slide visual re-plan
 * fixes (slide image plan D-1): the planner re-chooses the image and writes its
 * notes, instead of a deterministic image swap.
 */
const VISUAL_REPLAN_CODES: ReadonlySet<string> = new Set([
  'SOURCE_VISUAL_NOT_SELECTED',
  'VISUAL_TEACHING_NOTE_MISSING',
  'AI_IMAGE_NOT_ALLOWED',
  'VISUAL_MODE_MISMATCH',
  'VISUAL_REQUIRED',
]);
const OUTLINE_GATE_ERROR =
  /^(OUTLINE_SLIDE_SEMANTICS_INVALID|OUTLINE_SCENE_CONFIG_INVALID|OUTLINE_TEACHING_FLOW_INVALID)\b/;
/**
 * The outline generator's answer to an empty plan for an authoritative flow (P1,
 * §3b): `${OUTLINE_TEACHING_FLOW_ERROR}: no outlines were returned …`.
 */
const EMPTY_PLAN_ERROR = new RegExp(
  `^${OUTLINE_TEACHING_FLOW_ERROR}: no outlines were returned\\b`,
);

/** The routed lesson-plan (outline) stage and its own time limit per model attempt. */
const OUTLINE_STAGE = 'scene-outlines-stream';
// Experiment (owner, 1 Dec 2026): 180 s → 300 s → 360 s. A g5.v13 MATH plan already took
// 176 s / 159 s at the 20-scene budget; a longer plan timed out twice and fell back to a weak
// model. Scene-content calls keep the 110 s default: none timed out in 655 calls.
export const OUTLINE_TIMEOUT_MS = 360_000;

/** The routed slide-content stage (slide canvas and slide assistance). */
const SLIDE_CONTENT_STAGE = 'scene-content:slide';
// Experiment (owner, 2 Dec 2026): chemistry slide calls took 57–66 s on average and up to
// 86 s; one lesson-350 exercise slide passed 110 s on both GPT and its Qwen fallback and the
// whole build failed. Slide-content calls get 360 s.
export const SLIDE_CONTENT_TIMEOUT_MS = 360_000;

/** The normalized export numbers database rows, not educational importance.
 * Rank a copy for the board only. Higher priorities are attached first. */
export function whiteboardPlannerImages(
  images: readonly PdfImage[],
  units: readonly { id: string }[],
  math: boolean,
): PdfImage[] {
  const positions = new Map(units.map(({ id }, index) => [id, index]));
  return images
    .map((image) => ({
      image,
      check: Number(math && image.sourceRole === 'UNDERSTANDING_CHECK'),
      position: Math.min(
        units.length,
        ...(image.sourceContentUnitIds ?? []).map((id) => positions.get(id) ?? units.length),
      ),
    }))
    .sort(
      (a, b) =>
        b.check - a.check || a.position - b.position || a.image.pageNumber - b.image.pageNumber,
    )
    .map(({ image }, index) => ({ ...image, visionPriority: images.length - index }));
}

/** Only the episode's authorized textbook figures, never guide or sibling images. */
export function whiteboardFigureInputs(
  images: readonly PdfImage[],
  figures: readonly { id: string; servingPath: string }[],
  unitIds: readonly string[],
) {
  const units = new Set(unitIds.map(String));
  const refs = new Map(figures.map((figure) => [figure.id, figure.servingPath]));
  return images.flatMap((image) => {
    const ref = refs.get(image.id);
    if (!ref || !image.src || !image.sourceContentUnitIds?.some((id) => units.has(String(id)))) {
      return [];
    }
    return [{ id: ref, src: image.src, width: image.width, height: image.height }];
  });
}

/**
 * The executor options of one routed teaching call. The whole lesson plan is
 * one non-streamed call: a g5.v8 plan of ~35 slides took 97.5 s against the
 * 110 s default (lesson 306), so the outline stage gets a longer limit, and so does the
 * slide-content stage (owner, 2 Dec 2026).
 */
export function routedCallOptions(
  stage: string,
  images: ReadonlyArray<unknown> | undefined,
  whiteboardWriter = false,
): {
  images?: ReadonlyArray<unknown>;
  timeoutMs?: number;
  primaryTimeoutMs?: number;
  primaryOnly?: boolean;
} {
  return {
    ...(images !== undefined ? { images } : {}),
    ...(stage === OUTLINE_STAGE ? { timeoutMs: OUTLINE_TIMEOUT_MS } : {}),
    ...(stage === 'scene-actions' && whiteboardWriter
      ? { ...WHITEBOARD_TIMEOUTS, primaryOnly: true }
      : {}),
    ...(stage === SLIDE_CONTENT_STAGE ? { timeoutMs: SLIDE_CONTENT_TIMEOUT_MS } : {}),
  };
}

/** Raw outline text kept whole up to this many UTF-16 code units… */
const OUTLINE_ANSWER_KEEP_WHOLE = 16_384;
/** …and beyond it, this many from each end. */
const OUTLINE_ANSWER_KEEP_EACH_END = 8_192;

/** A size-capped copy of one outline answer, for diagnosis (lesson 306, F-1). */
export function captureOutlineAnswer(
  raw: string,
  report: OutlineAnswerReport,
): OutlineAnswerCapture {
  const cut = raw.length > OUTLINE_ANSWER_KEEP_WHOLE;
  // Never split a surrogate pair: a lone surrogate is refused by Postgres JSONB.
  const isHigh = (at: number) => /[\uD800-\uDBFF]/.test(raw.charAt(at));
  const isLow = (at: number) => /[\uDC00-\uDFFF]/.test(raw.charAt(at));
  const headEnd = isHigh(OUTLINE_ANSWER_KEEP_EACH_END - 1)
    ? OUTLINE_ANSWER_KEEP_EACH_END - 1
    : OUTLINE_ANSWER_KEEP_EACH_END;
  const tailStart = isLow(raw.length - OUTLINE_ANSWER_KEEP_EACH_END)
    ? raw.length - OUTLINE_ANSWER_KEEP_EACH_END + 1
    : raw.length - OUTLINE_ANSWER_KEEP_EACH_END;
  return {
    parse: report.parse ? { ...report.parse } : null,
    malformed: [...report.malformed],
    rawLength: raw.length,
    rawHead: cut ? raw.slice(0, headEnd) : raw,
    rawTail: cut ? raw.slice(tailStart) : '',
  };
}

export function containPBLGenerationError(error: unknown, sceneTitle: string): null {
  if (!(error instanceof PBLGenerationError)) throw error;
  log.warn(`PBL generation failed for scene "${sceneTitle}": ${error.message}`);
  return null;
}

/**
 * The authority a governed run carries (Module 3/4 W1, plan §7.1.1). Built
 * ONCE by the generation runner from the Teaching Skills contract marker
 * alone; `input.governed !== undefined` is the SINGLE governed-mode predicate
 * for the whole pipeline. The mode is never inferred from `teachingFlow`
 * presence, Flow Instructions, `teachingStage`, `teachingSkills`, Skill
 * Policy, `resolvedSkills`, Scene content, or Action content — a run carrying
 * any of those without the contract marker is legacy.
 */
export interface GovernedGenerationContext {
  /** The parsed contract marker (TEACHING_SKILLS_CONTRACT_V1). */
  contract: string;
  /** The Teaching Model identity this run was authorized under. */
  teachingModel: TeachingModelLineage;
  /** The authoritative Flow — ORCHESTRATION ONLY, never handed to the generator. */
  flow: readonly TeachingFlowEntry[];
}

/**
 * Ledger attribution for a subject-routed run (Kafuo R1 contracts §1, §7):
 * every teaching call's `teaching_model_attempts` row is keyed by the
 * generation attempt, its run number and the learning item. `versionId` is
 * always null here — no version is bound while generation runs.
 */
export interface GenerationAttribution {
  tenantId: string;
  generationAttemptId: string;
  generationRun: number;
  learningItemType: string;
  learningItemId: string;
}

export interface GenerateClassroomInput {
  requirement: string;
  /**
   * The subject's resolved model policy (Kafuo R1 plan §7.2/§7.4, ROUTE-01),
   * resolved ONCE per attempt by the runner. Present ⇒ every teaching stage
   * (`generate-classroom`, `scene-outlines-stream`, `scene-content[:type]`
   * incl. slide assistance, `scene-actions`, `agent-profiles`) runs through
   * the teaching executor, Primary → Fallback, with a ledger row per provider
   * call and NO budget assertion; `MODEL_ROUTES` has no effect on those
   * stages. Utilities stay on their stage routes (`web-search-query-rewrite`
   * is the product-acknowledged exception, contracts §0 L5; the PBL loop
   * planner is not a Kafuo teaching stage). A call whose both routes fail
   * throws `TeachingModelUnavailableError`, which fails the run. Absent ⇒
   * prompts, models and behaviour are byte-identical to the unrouted path.
   */
  modelPolicy?: ResolvedSubjectPolicy;
  /**
   * The planning and review policy (package-planner-issue-resolve-plan-
   * 2026-11-22 §3c), used only with `modelPolicy`: the planner's outline call
   * (`scene-outlines-stream`) and every call made through `outlineAiCall`
   * (the book-coverage repair, the outline refinement and the plan review
   * layer) run on it; every other stage keeps `modelPolicy`. Absent ⇒
   * `modelPolicy` for planning too.
   */
  planPolicy?: ResolvedSubjectPolicy;
  /** Required with `modelPolicy`: what the ledger rows are attributed to. */
  attribution?: GenerationAttribution;
  pdfContent?: { text: string; images: string[]; pdfImages?: PdfImage[] };
  /**
   * The authoritative ordered Kafuo Teaching Model Flow. When present, the
   * outline prompt contract requires `teachingStage: { key, flowIndex }` on
   * every outline and the final scenes are exact-flow gated before any
   * package binding. Absent → prompts and behavior are byte-identical to the
   * pre-integration path.
   */
  teachingFlow?: TeachingFlowEntry[];
  /**
   * Interactive widget types this run must never generate (Kafuo Release 1:
   * `['game']`, set by the Teaching Package runner). The outline planner is told,
   * an outline that would still build one is an admin-correctable
   * `WIDGET_TYPE_PROHIBITED` finding (initial, re-asked and resumed outlines
   * alike), and a Scene that would build one is refused with
   * `GAME_GENERATION_DEFERRED` before any content call. Absent → prompts and
   * behavior are byte-identical.
   */
  prohibitedWidgetTypes?: readonly WidgetType[];
  /**
   * Quizzes carry only machine-gradable questions (Kafuo: the learner app grades
   * keyed answers only, so an open short answer would never be scored).
   */
  keyedQuizzesOnly?: boolean;
  /**
   * W6 one question source (Kafuo package runs): a quiz at an objective's
   * `outcome_check_understanding` position is a deterministic bank placeholder
   * (`{ questions: [] }`, `questionSource: 'bank'`, a model-free narration) —
   * no quiz-content call and no quiz-narration call. Absent → unchanged.
   */
  bankCheckQuizzes?: boolean;
  /**
   * `pdfContent.text` is an approved Kafuo normalized package projected as
   * Content Units (never Blocks). Propagated to the outline prompt, which then
   * requires `sourceContentUnitIds` on every outline. Absent → prompts and
   * behavior are byte-identical to the pre-grounding path.
   */
  normalizedGrounding?: boolean;
  /**
   * The approved Content Units' own text (the text the outline prompt read).
   * Each teaching slide's content and narration prompts receive the units that
   * slide cites — never the whole lesson. Absent → prompts are byte-identical.
   */
  sourceUnits?: readonly (SourceUnitText & { subtype?: string | null })[];
  /**
   * g5.v12 only (critical items 27 Nov 2026, QZ-1 and QZ-6), with `sourceUnits`: each
   * quiz is written from the book text of the units it cites, and each try-it slide sets
   * its check units' own text (`checkUnitIds`: the book's try-it units). Set by the runner
   * from the Teaching Model; absent → every prompt is byte-identical.
   */
  bookGroundedQuestions?: { checkUnitIds: readonly string[]; printedFacts?: true };
  /**
   * g5.v12 only (critical items 27 Nov 2026, QZ-2, decision Q-AK): the reference answers
   * of each check quiz the question bank imports (`check-quiz-keys.ts`). `referencesOf`
   * returns `null` for a scene it does not gate and `[]` for a check quiz with no
   * reference — that quiz is then never generated and keeps a placeholder marked
   * `CHECK_QUIZ_KEY_UNVERIFIED`. Absent → every quiz is generated exactly as before.
   */
  checkQuizKeys?: {
    referencesOf: (outline: SceneOutline) => CheckQuizReference[] | null;
    /**
     * Mathematics Planner V3 only (`math-planner-assessment.ts`): a quiz bound to exact
     * book items. `mayDerive`: whether a quiz with no reference may be written as the
     * one conceptual question. `sourceUnitsOf`: the only passages the quiz writer gets, or
     * null for a quiz that is not bound. `figuresOf`: the ids of the only figures it gets, so
     * no picture of a neighbouring task reaches it. `identityOf`: whether a written question
     * asks its own item. Absent → each quiz is written and checked as before.
     */
    mayDerive?: (outline: SceneOutline) => boolean;
    figuresOf?: (outline: SceneOutline) => readonly string[];
    sourceUnitsOf?: (outline: SceneOutline) => readonly SourceUnitText[] | null;
    identityOf?: (outline: SceneOutline) => QuestionIdentity;
    /**
     * False when the one conceptual question certainly leaves the passages it was authorized
     * with. One that is not proved goes on to the independent solution, and to a person.
     */
    asksConcept?: (outline: SceneOutline, question: WrittenQuestionText) => boolean;
  };
  /**
   * g5.v12 only (fact coverage F-W2, the written slide; A4): the lesson's fact units
   * (`factUnitsOf`). Right after a teaching slide's content is written, the facts its plan
   * named and its canvas dropped are written ONCE more, with the book's own sentences as the
   * correction; what the new canvas still leaves out is recorded on the plan entry
   * (`writtenFactsDropped`), never a gate. Set by the runner from the Teaching Model;
   * absent → no slide is checked and no prompt changes.
   */
  writtenFactUnits?: readonly FactUnit[];
  /**
   * g5.v8 (teacher-parity plan I-2): worked-example canvases write every
   * hidden step from the plan as a visible line. Set by the caller from the
   * Teaching Model; absent → every prompt is byte-identical.
   */
  visibleWorkingSteps?: boolean;
  /**
   * g5.v10, the learner-first Teaching Model (plan
   * `g5-v10-weak-student-fixes-plan-2026-11-15.md`): slide canvases and
   * narration get the learner-first rules, the narration is checked against
   * its canvas, and the digits are normalised to the lesson's style. Set by the
   * caller from the Teaching Model; absent → every prompt is byte-identical.
   */
  learnerFirst?: boolean;
  /**
   * g5.v10 quality plan W4: the learner-first visual rules of the outline checks
   * (no visual on a part opener or contents slide, no book image on an exercise slide, a unit's
   * image once per lesson), with the book's exercise units. Absent → unchanged.
   */
  learnerFirstVisuals?: { exerciseUnitIds: readonly string[] };
  /** A board version and subject (`isBoardTeachingModel`): slide narration may use the board. */
  boardTeaching?: true;
  /**
   * GTP DG4-L2 (d-14): the checked board (`isBoardV16Model`): the guard runs its g5.v16
   * profile (never deletes speech). Set by the caller beside `boardTeaching`.
   */
  boardV16?: true;
  /**
   * g5.v13 only (W3, decision D-4): allow slide outlines to carry
   * `narrationPoints: string[]`. Absent/false → v12 and older reject them.
   */
  allowNarrationPoints?: boolean;
  /**
   * g5.v11 (teacher-guide answer referee plan §8.3–8.5): the code check of the approved
   * answers. A solution slide or attempt whose answer disagrees, or a try-it slide or
   * attempt that states it before the try, is regenerated ONCE with a correction; what
   * is still wrong is settled (an attempt question removed, or the item's outlines
   * dropped from the lesson). Absent → every scene is generated exactly as before.
   */
  guideAnswerGuard?: GuideAnswerGuard;
  /**
   * Experiment C5.11 (owner, 2 Dec 2026), g5.v13 only: the book's key-concept units (id →
   * approved text). A slide's formal definition sentences must stand word for word on its
   * canvas (`definition-verbatim-guard.ts`): checked after every content step and before
   * the narration, written in by code when the slide shortened one, and the scene marked
   * `DEFINITION_NOT_VERBATIM` when the code cannot. Absent → unchanged.
   */
  definitionKeyConcepts?: ReadonlyMap<string, string>;
  /**
   * g5.v11 only (owner, 17 Nov 2026): the teacher guide's answer drawings the run fetched
   * and verified (`src-guide-<n>`). NEVER offered to the outline planner (they are not in
   * `pdfContent.pdfImages`): the engine itself selects each on the worked-solution outline
   * that solves its question (`injectGuideAnswers` → `suggestedImageIds`). From there they
   * are stored, assigned and narrated like that slide's source visuals. Absent → as before.
   */
  guideAnswerFigures?: PdfImage[];
  /**
   * Quran and hadith (Kafuo plan Q-4 to Q-15): the protected quotes of the
   * approved source. Present → every learner-text prompt carries the fixed
   * policy and the cited quotes verbatim, narration and image prompts are
   * stripped of quote text before TTS and media, and the package pins the
   * quotes it shows. Absent → prompts and behaviour are unchanged.
   */
  sacredText?: {
    quotes: readonly SacredQuote[];
    mode?: 'full' | 'short';
    /**
     * g5.v8 (owner, 4 Nov 2026): the book's exercise and check units. Their
     * slides drop every verse or hadith item, shown and spoken. Absent: off.
     */
    exerciseUnitIds?: readonly string[];
  };
  /**
   * g5.v8 (teacher-parity plan I-4.3): the slides that show a textbook image
   * another slide of the same unit illustrates better. Each is sent to the
   * per-slide visual re-plan without that image, so it gets a native diagram
   * (or another linked image). Fresh plans only, never an administrator's
   * resumed candidate. Absent → no such step.
   */
  findDuplicateSourceVisuals?: (
    outlines: readonly SceneOutline[],
    sourceImages: readonly PdfImage[],
  ) => ReadonlyArray<{ outlineId: string; imageId: string; keptOnOutlineId: string }>;
  /**
   * The authority a governed run carries (Module 3/4 W1, TAE-RQ-009/015).
   * Built ONCE by the caller from the Teaching Skills contract marker alone —
   * presence IS governance, and nothing downstream may re-derive the mode from
   * Flow presence, carriers, or Scene fields. The outline prompt's Skill
   * contract and the per-Scene Flow context both derive from this value.
   * Absent → the run is legacy and every prompt renders byte-identically.
   */
  governed?: GovernedGenerationContext;
  /**
   * The authoritative language of instruction as a BCP-47 tag, copied by the
   * caller from its lesson/curriculum metadata (Kafuo: `learningItem.language`).
   * It is stamped on the Stage as `language`, and the base `textDirection`
   * resolved from it — once, here — is stamped beside it and handed to slide
   * content generation. Never inferred from the requirement, the source, or
   * generated text. Absent → the Stage carries neither field and every prompt
   * renders byte-identically to the direction-unaware path.
   */
  language?: string;
  /**
   * The authoritative Kafuo subject code (`subjectOffering.code`), copied by the
   * caller from its curriculum metadata. Stamped on the Stage as `subjectCode`
   * only when it is a known subject code; never inferred from content. Absent,
   * null or unknown → the Stage carries no subject (general narration path).
   */
  subjectCode?: string | null;
  /**
   * The attempt's mathematics whiteboard instruction profile, already checked for
   * retained eligibility. Planner and Writer check their own governed definitions.
   */
  whiteboardInstructionProfile?: string;
  /** The attempt's retained board capability. Absent keeps the board it was admitted with. */
  whiteboardBoardCapability?: string;
  /**
   * The mathematics Planner V3 data of an attempt admitted on it (`math-planner-version.ts`).
   * It changes the one planning request only: no repair, insertion, review or Writer call
   * reads it. Absent → today's planning request.
   */
  mathPlannerV3?: MathPlannerV3Input;
  /** Private scheduling exclusions, never included in model inputs. */
  pendingMathSourceUnitIds?: readonly string[];
  reviewQuestionUnitIds?: readonly string[];
  mathAttemptMedia?: import('./teaching-package/math-attempt-figures').AttemptMedia;
  /** Resolve only engine-assigned textbook exercises before model routing or retries. */
  bookPractice?: (
    outline: SceneOutline,
  ) => import('./teaching-package/math-attempt-questions').BookAttempt | null;
  conceptDiagrams?: readonly ConceptDiagram[];
  materializeConcepts?: (stageId: string, units: Set<string>) => Promise<SourceVisualManifestEntry[]>;
  /** Recheck a recoverable learner turn before creating speech actions. */
  restorePlannerTurn?: (
    episode: InteractiveEpisode,
    sceneId: string,
    outlineId: string,
    outlines: readonly SceneOutline[],
  ) => InteractiveEpisode;
  /** With `mathPlannerV3`: what the caller finds wrong with the plan it just filled. */
  planProblems?: (outlines: readonly SceneOutline[]) => string[];
  /**
   * With `mathPlannerV3`: the checks printed inside a unit of another kind that this episode
   * hosts (`math-planner-holds.ts`). Read by the native attempt decision only, beside the
   * lesson's own units; no prompt gets a second copy of the text. Absent → today's decision.
   */
  embeddedCheckUnitsOf?: (
    outline: SceneOutline,
    outlines: readonly SceneOutline[],
  ) => readonly { id: string; text: string; subtype: string }[];
  learnerLevel?: string;
  /** The same requirement with optional-unit marks, only for an eligible planner. */
  whiteboardProfileRequirement?: string;
  /**
   * The superadmin-configured narration route for the subject, already
   * validated by the caller (Kafuo: `narration.ttsRoute` resolved against the
   * catalogue). Stamped on the Stage as `ttsRoute`, so every later narration of
   * the lesson keeps its voice. Absent → the default routing table.
   */
  ttsRoute?: StageTtsRoute | null;
  /**
   * The teaching mode the lesson is made in (Whiteboard Teaching Mode plan v1.2 S1,
   * WB-C01). The concrete native mode selects the episode planner and Writer on the
   * governed development model. Absent → no stamp and the existing slide pipeline.
   */
  teachingMode?: Stage['teachingMode'];
  /**
   * g5.v13 book-part runs (experiment C5.5, owner 1 Dec 2026): the planner no longer writes
   * `teachingStage`. The caller, who alone holds the lesson's book-part map, hands the rule
   * that assigns it; it runs on each parsed plan BEFORE the one outline check (so the flow
   * check sees every carrier), and its presence takes the field out of the planner's
   * contract. The placement after the plan stays as the safety net. Absent → the planner is
   * asked for `teachingStage` and every prompt and plan is exactly as before.
   */
  assignPlanFields?: (outlines: readonly SceneOutline[]) => SceneOutline[];
  enableWebSearch?: boolean;
  webSearchProviderId?: WebSearchProviderId;
  webSearchApiKey?: string;
  webSearchModelId?: string;
  baiduSubSources?: BaiduSubSources;
  enableImageGeneration?: boolean;
  enableVideoGeneration?: boolean;
  enableTTS?: boolean;
  agentMode?: 'default' | 'generate';
}

/**
 * Resolve ONE Scene's exact authoritative Flow entry, in orchestration
 * (Module 3/4 W1, TAE-RQ-009/012 — plan §7.1.2). Teaching Model orchestration
 * resolves WHEN; Action generation only consumes it. The returned context is
 * the only Flow shape the generator ever sees — no array, no index lookup.
 *
 * Fail-closed: on a governed run, an outline without a `teachingStage`, an
 * out-of-range `flowIndex`, a stage/key mismatch against the authoritative
 * entry, or empty Flow Instructions refuses with GOVERNED_FLOW_CONTEXT_UNRESOLVED
 * BEFORE Action generation — a governed Scene can never be generated with the
 * Flow block silently omitted. The refusal is identity-only (§12.6): no
 * narration, no source prose. A non-governed run returns undefined, never
 * throws, and behaves exactly as before W1.
 */
export function resolveGovernedSceneFlowContext(
  governed: GovernedGenerationContext | undefined,
  outline: SceneOutline,
): SceneFlowContext | undefined {
  if (!governed) return undefined;
  const stage = outline.teachingStage;
  const identity = {
    teachingModel: `${governed.teachingModel.key}@${governed.teachingModel.version}`,
    stageKey: stage?.key,
    flowIndex: stage?.flowIndex,
  };
  function refuse(reason: string): never {
    throw new TeachingPackageError(
      'GOVERNED_FLOW_CONTEXT_UNRESOLVED',
      `cannot resolve the authoritative Flow entry for a governed scene (${reason})`,
      { ...identity, reason },
    );
  }
  if (!stage) refuse('outline has no teachingStage');
  const entry: AppTeachingFlowEntry | undefined = governed.flow[stage.flowIndex];
  if (!entry) refuse('teachingStage.flowIndex is out of range for the governed flow');
  if (entry.stage !== stage.key) refuse('flow entry stage does not match teachingStage.key');
  if (!entry.instructions.trim()) refuse('flow entry instructions are empty');
  return {
    teachingModelKey: governed.teachingModel.key,
    teachingModelVersion: governed.teachingModel.version,
    stageKey: entry.stage,
    flowIndex: stage.flowIndex,
    instructions: entry.instructions,
  };
}

export type ClassroomGenerationStep =
  | 'initializing'
  | 'researching'
  | 'generating_outlines'
  | 'generating_scenes'
  | 'generating_media'
  | 'generating_tts'
  | 'persisting'
  | 'completed';

export interface ClassroomGenerationProgress {
  step: ClassroomGenerationStep;
  progress: number;
  message: string;
  scenesGenerated: number;
  totalScenes?: number;
}

export interface GenerateClassroomResult {
  pendingWhiteboard?: {
    outlineId: string;
    reason: string;
    completedSections?: number[];
    sectionSpeech?: string[];
  }[];
  id: string;
  url: string;
  stage: Stage;
  scenes: Scene[];
  /** The outlines the run produced — the exact-flow gate reads these. */
  outlines: SceneOutline[];
  /**
   * Metadata repairs applied to the outlines (e.g. an incompatible
   * `contentKind` dropped, role kept) — recorded so they stay visible.
   */
  outlineRepairs: OutlineDiagnostic[];
  scenesCount: number;
  createdAt: string;
  /**
   * SCI-02: validated scientific issue reports emitted during governed slide
   * narration generation, keyed by `scene.id`. Never persisted into `Action[]`
   * or `scene.generationIssues`.
   */
  scientificIssueReports?: Record<string, ScientificIssueReportInput[]>;
  /** F4 (g5.v13): real synthesized TTS audio duration in seconds, keyed by scene.id. */
  sceneAudioDurationsSeconds?: Record<string, number>;
}

/**
 * Injectable persistence for `generateClassroom` (plan §8.1). The default is
 * today's filesystem behavior; a Teaching Package sink persists the generated
 * document through the owner-bound store under the service owner instead. No
 * other logic in the pipeline depends on which sink is configured.
 */
export interface ClassroomPersistenceSink {
  reserve(buildStage: (id: string) => Stage): Promise<{ id: string; stage: Stage }>;
  persist(
    data: {
      id: string;
      stage: Stage;
      scenes: Scene[];
      outlines: SceneOutline[];
      /** Kafuo flow lineage + source-visual provenance (package sinks persist them). */
      teachingFlow?: AppTeachingFlowEntry[];
      sourceVisuals?: SourceVisualManifestEntry[];
      /** Q-14: sha256 + source block id of each Quran / hadith quote the package shows. */
      sacredQuotes?: SacredQuotePin[];
    },
    baseUrl: string,
  ): Promise<{ id: string; url: string; stage: Stage; scenes: Scene[]; createdAt: string }>;
  release(id: string): Promise<void>;
}

/**
 * Source-visual channel for Kafuo runs (plan §4.3.6): the normalized images
 * (data URLs for the model's eyes) plus the materializer the Teaching Package
 * runner injects — only the SELECTED images are written under the reserved
 * Stage's media directory, and the manifest returns for the outline record.
 */
export interface SourceVisualChannel {
  images: PdfImage[];
  materialize: (
    stageId: string,
    selected: PdfImage[],
  ) => Promise<{
    servingMapping: Record<string, string>;
    manifest: SourceVisualManifestEntry[];
    failedIds: string[];
  }>;
}

function createInMemoryStore(stage: Stage): StageStore {
  let state = {
    stage: stage as Stage | null,
    scenes: [] as Scene[],
    currentSceneId: null as string | null,
    mode: 'playback' as const,
  };

  const listeners: Array<(s: typeof state, prev: typeof state) => void> = [];

  return {
    getState: () => state,
    setState: (partial: Partial<typeof state>) => {
      const prev = state;
      state = { ...state, ...partial };
      listeners.forEach((fn) => fn(state, prev));
    },
    subscribe: (listener: (s: typeof state, prev: typeof state) => void) => {
      listeners.push(listener);
      return () => {
        const idx = listeners.indexOf(listener);
        if (idx >= 0) listeners.splice(idx, 1);
      };
    },
  };
}

function stripCodeFences(text: string): string {
  let cleaned = text.trim();
  if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```(?:json)?\s*\n?/, '').replace(/\n?```\s*$/, '');
  }
  return cleaned.trim();
}

async function generateAgentProfiles(
  requirement: string,
  languageDirective: string,
  aiCall: AICallFn,
): Promise<AgentInfo[]> {
  const systemPrompt =
    'You are an expert instructional designer. Generate agent profiles for a multi-agent classroom simulation. Return ONLY valid JSON, no markdown or explanation.';

  const userPrompt = `Generate agent profiles for a course with this requirement:
${requirement}

Requirements:
- Decide the appropriate number of agents based on the course content (typically 3-5)
- Exactly 1 agent must have role "teacher", the rest can be "assistant" or "student"
- Each agent needs: name, role, persona (2-3 sentences describing personality and teaching/learning style)
- Language directive for this course: ${languageDirective}
  Agent names and personas must follow this language directive.

Return a JSON object with this exact structure:
{
  "agents": [
    {
      "name": "string",
      "role": "teacher" | "assistant" | "student",
      "persona": "string (2-3 sentences)"
    }
  ]
}`;

  const response = await aiCall(systemPrompt, userPrompt);
  const rawText = stripCodeFences(response);
  const parsed = JSON.parse(rawText) as {
    agents: Array<{ name: string; role: string; persona: string }>;
  };

  if (!parsed.agents || !Array.isArray(parsed.agents) || parsed.agents.length < 2) {
    throw new Error(`Expected at least 2 agents, got ${parsed.agents?.length ?? 0}`);
  }

  const teacherCount = parsed.agents.filter((a) => a.role === 'teacher').length;
  if (teacherCount !== 1) {
    throw new Error(`Expected exactly 1 teacher, got ${teacherCount}`);
  }

  return parsed.agents.map((a, i) => ({
    id: `gen-server-${i}`,
    name: a.name,
    role: a.role,
    persona: a.persona,
  }));
}

/**
 * Reserve the classroom id before generating any media or TTS.
 *
 * Media and TTS write into `<CLASSROOMS_DIR>/<id>/{media,audio}`, so the id must
 * be claimed first: if the collision were only detected at persist time, the
 * retry would already have written the new classroom's media into an existing
 * classroom's directory and the retried document's media URLs would still point
 * at that other id. The reservation is an exclusive create of the classroom file
 * with a placeholder document (`reserved: true`, empty scenes) — the only token
 * that atomically covers the whole collision namespace, because a classroom
 * created through `POST /api/classroom` has a JSON file but no directory.
 * `readClassroom` hides reserved documents, so an in-flight (or crashed)
 * reservation is never served as an empty classroom. On `EEXIST` a fresh id is
 * generated and retried, bounded exactly like the create route. The process now
 * owns the id, so the final persist is an ordinary overwrite of that same file.
 */
async function reserveGeneratedClassroom(
  buildStage: (id: string) => Stage,
): Promise<{ id: string; stage: Stage }> {
  for (let attempt = 0; ; attempt += 1) {
    const id = generateClassroomId();
    const stage = buildStage(id);
    try {
      await reserveClassroom(id, stage);
      return { id, stage };
    } catch (error) {
      if (
        !(error instanceof ClassroomAlreadyExistsError) ||
        attempt >= CLASSROOM_ID_MAX_ATTEMPTS - 1
      ) {
        throw error;
      }
      log.warn(`Classroom id "${id}" already exists; reserving a fresh id`);
    }
  }
}

/** The default sink: exactly the filesystem behavior the pipeline always had. */
const filesystemClassroomSink: ClassroomPersistenceSink = {
  reserve: reserveGeneratedClassroom,
  persist: ({ id, stage, scenes }, baseUrl) => persistClassroom({ id, stage, scenes }, baseUrl),
  release: releaseClassroomReservation,
};

/**
 * Admin-correction support (slide-classification-admin-correction-plan §3),
 * present only for a run that can pause for a person (a Kafuo attempt).
 * Without it every prompt, gate and failure behaves exactly as before.
 */
export interface GenerationCorrectionOptions {
  isEnginePractice?: AttemptOwner;
  /**
   * App-authority outline findings (Content-Unit grounding, Teaching Skill
   * selections), reported as admin-correctable diagnostics. Runs after the
   * authority gate (`validateOutlines`) and before any Stage reservation.
   */
  collectOutlineIssues?: (
    outlines: SceneOutline[],
  ) => OutlineDiagnostic[] | Promise<OutlineDiagnostic[]>;
  /** A finding a person ignored on the resumed checkpoint: it never pauses the run. */
  isIgnoredIssue?: (issue: OutlineDiagnostic) => boolean;
  /**
   * g5.v7 / g5.v8: the book units the Lesson Template requires. An outline
   * answer citing fewer than half of them is a broken answer (re-rolled once),
   * not a coverage gap. Absent → only the structural answer check applies.
   */
  requiredBookUnitIds?: readonly string[];
  /**
   * Lesson 306 (F-1): receives a capped copy of every outline answer that
   * needed an actual JSON repair, could not be parsed, or was refused as
   * broken — so the evidence survives a re-roll, a pause and a failure alike.
   * A failure here is logged and never changes the run.
   */
  onOutlineAnswer?: (capture: OutlineAnswerCapture) => void | Promise<void>;
  /**
   * P1 (package-planner-issue-resolve-plan-2026-11-22 §3b step 1): the free
   * rule fixes (no model call) run on the blocking candidate FIRST, before
   * `repairOutlines`. Returns the re-diagnosed candidate, or `null` when
   * nothing was changed. The caller records each fix.
   */
  autoFixOutlines?: (
    outlines: SceneOutline[],
    blocking: OutlineDiagnostic[],
  ) =>
    | { outlines: SceneOutline[]; blocking: OutlineDiagnostic[] }
    | null
    | Promise<{ outlines: SceneOutline[]; blocking: OutlineDiagnostic[] } | null>;
  /**
   * g5.v7 (P-6): given the blocking findings, re-plan what the plan left out
   * with the outline model and return the re-diagnosed candidate, or `null` to
   * pause unchanged. Called once, before the run pauses for a person. Since 22
   * Nov 2026 it runs after `autoFixOutlines`, and its own precondition keeps it
   * off while a stage or order issue is open (`BOOK_REPAIR_BLOCKING_CODES`).
   */
  repairOutlines?: (
    outlines: SceneOutline[],
    blocking: OutlineDiagnostic[],
    aiCall: AICallFn,
  ) => Promise<{ outlines: SceneOutline[]; blocking: OutlineDiagnostic[] } | null>;
  /**
   * P2 (package-planner-issue-resolve-plan-2026-11-22 §3b step 2, owner 22 Nov
   * 2026): the AI plan review layer, after the rule fixes and the book repair,
   * on what is still open. It is handed `outlineAiCall`, so it runs on the
   * planning route. Returns the re-diagnosed candidate, or `null` when no round
   * was kept. The caller records each fix.
   */
  reviewPlan?: (
    outlines: SceneOutline[],
    blocking: OutlineDiagnostic[],
    aiCall: AICallFn,
  ) => Promise<{ outlines: SceneOutline[]; blocking: OutlineDiagnostic[] } | null>;
  /**
   * g5.v12 (critical items 27 Nov 2026, EN-4): decides whether the planner is asked
   * again. Called once, with the first answer's outlines, before that plan costs an
   * image re-plan or a review. Returns the violations no deterministic fix repairs —
   * each is shown to the planner on the same routed outline call, once per run — or
   * `null` / nothing to keep the first answer. Never called on a resumed run (it makes
   * no outline call). A hook that throws changes nothing: the first answer stands.
   */
  reaskPlan?: (
    outlines: SceneOutline[],
  ) => Promise<OutlineDiagnostic[] | null> | OutlineDiagnostic[] | null;
  /**
   * Lesson 2-5 (17 Nov 2026, g5.v11): once the plan passed the gates (nothing blocks),
   * one more planning step that never pauses: a book example with no slide of its own
   * before its check is planned once; the refined plan, or `null` to keep it as it is.
   */
  refineOutlines?: (outlines: SceneOutline[], aiCall: AICallFn) => Promise<SceneOutline[] | null>;
  /**
   * The final plan, cleaned of planner-only text before any Scene is generated
   * (e.g. Content Unit id labels a key point copied from the exercises block).
   * Runs after the correction checkpoint, on fresh and resumed runs alike.
   */
  finalizeOutlines?: (outlines: SceneOutline[]) => SceneOutline[];
  /**
   * Resume from a saved, administrator-corrected outline candidate: no
   * research and no outline generation; the candidate is revalidated with the
   * same analysis before anything is reserved.
   */
  resumeOutlines?: {
    outlines: SceneOutline[];
    courseTitle: string | null;
    languageDirective: string;
  };
  /**
   * Resume a `scenes` checkpoint: the retained (unbound) Stage keeps every
   * valid Scene; only the listed outlines' Scenes (and any outline without a
   * Scene) are generated again, with their own media and narration audio, and
   * the same Stage id is persisted again.
   */
  resumeScenes?: {
    stageId: string;
    stage: Stage;
    scenes: Scene[];
    regenerateOutlineIds: readonly string[];
    completedSections?: Map<string, number[]>;
    sectionRevisions?: readonly { outlineId: string; section: number; instruction: string }[];
    retainedReports?: Record<string, ScientificIssueReportInput[]>;
    sourceServingMapping: Record<string, string>;
    sourceManifest: SourceVisualManifestEntry[];
  };
}

/** The agents a retained Stage was generated with (resume of a `scenes` checkpoint). */
function agentsFromStage(stage: Stage): AgentInfo[] {
  const configs = (stage as { generatedAgentConfigs?: Array<Record<string, unknown>> })
    .generatedAgentConfigs;
  if (!Array.isArray(configs) || configs.length === 0) return getDefaultAgents();
  return configs.map((config) => ({
    id: String(config.id),
    name: String(config.name ?? ''),
    role: String(config.role ?? 'assistant'),
    persona: String(config.persona ?? ''),
  }));
}

export async function generateClassroom(
  input: GenerateClassroomInput,
  options: {
    baseUrl: string;
    onProgress?: (progress: ClassroomGenerationProgress) => Promise<void> | void;
    recovery?: WhiteboardRecovery;
    persistence?: ClassroomPersistenceSink;
    sourceVisuals?: SourceVisualChannel;
    /**
     * Stage-1 gate (plan §4.3.8): runs on the outlines the model just returned,
     * BEFORE any Stage is reserved, any Scene is generated, and any media is
     * written. Throwing rejects the run at its cheapest point — the caller's
     * compensation has nothing to undo because nothing was reserved yet.
     */
    validateOutlines?: (outlines: SceneOutline[]) => void | Promise<void>;
    /** Pause-for-correction and resume support; absent → unchanged behaviour. */
    correction?: GenerationCorrectionOptions;
    /** Only the runner with an unbound, resumable stage may accept gaps. */
    retainPartialWhiteboard?: boolean;
    /**
     * F4 / W5 (g5.v13 only): optional single narration-trim pass after actions generation
     * and before TTS. Absent on v12 and older.
     */
    postNarrationTrim?: (args: {
      scenes: Scene[];
      outlines: SceneOutline[];
      regenerateNarration: (
        scene: Scene,
        outline: SceneOutline,
        fixNote: string,
      ) => Promise<Action[] | null>;
    }) => Promise<void>;
  },
): Promise<GenerateClassroomResult> {
  const { requirement, pdfContent } = input;
  const whiteboardOnly = input.teachingMode === 'whiteboard';
  // Do not discard the retained label on a speculative registry read. In
  // particular, a resume skips the planner and goes straight to the governed writer.
  const retainedProfile =
    whiteboardOnly && input.governed ? input.whiteboardInstructionProfile : undefined;
  const retainedCapability =
    whiteboardOnly && input.governed ? input.whiteboardBoardCapability : undefined;
  const recovery = whiteboardOnly ? options.recovery : undefined;
  const allowPartial = !!(recovery && options.retainPartialWhiteboard && options.correction);
  const quizRecovery = new Map<string, SceneRecovery>();
  if (whiteboardOnly && !isDevelopmentTeachingModel(input.governed?.teachingModel)) {
    throw new TeachingPackageError(
      'SCENE_RUNTIME_UNAVAILABLE',
      'Whiteboard-Only generation requires the governed development Teaching Model',
    );
  }
  if (whiteboardOnly && !resolveTextDirection(input.language?.trim())) {
    throw new TeachingPackageError(
      'INVALID_REQUEST',
      'Whiteboard-Only generation requires the approved lesson language',
    );
  }
  const sink = options.persistence ?? filesystemClassroomSink;
  const sourceImages = pdfContent?.pdfImages;
  const hasSourceVisuals = (sourceImages?.length ?? 0) > 0;
  // Map approved source images to data URLs for vision-enabled calls.
  const sourceImageMapping: Record<string, string> = {};
  if (hasSourceVisuals) {
    for (const image of sourceImages!) sourceImageMapping[image.id] = image.src;
  }

  await options.onProgress?.({
    step: 'initializing',
    progress: 5,
    message: 'Initializing classroom generation',
    scenesGenerated: 0,
  });

  // Subject routing (Kafuo R1 plan §7.4). `routed` is the single predicate:
  // when set, the teaching stages below never touch `resolveModel`,
  // `getStageModel` or `callLLM` directly — the executor owns the provider
  // call, the fallback and the ledger row. The policy without its attribution
  // is a caller defect: a ledger row must be attributable (contracts §7).
  if (input.modelPolicy && !input.attribution) {
    throw new Error('generateClassroom: modelPolicy requires attribution for the ledger');
  }
  const routed =
    input.modelPolicy && input.attribution
      ? {
          policy: input.modelPolicy,
          planPolicy: input.planPolicy ?? input.modelPolicy,
          attribution: input.attribution,
        }
      : null;

  // The base ("generate-classroom") model still serves the non-teaching
  // utilities of a routed run (web-search query rewrite, the PBL loop
  // planner), so it is resolved either way — but a routed run must not fail
  // on a missing DEFAULT_MODEL when the policy alone can carry the lesson.
  let base: Awaited<ReturnType<typeof resolveModel>> | null = null;
  try {
    base = await resolveModel({ stage: 'generate-classroom' });
  } catch (error) {
    if (!routed) throw error;
    log.warn(
      'No base model resolved for a subject-routed run; utilities use the subject primary',
      error,
    );
  }
  const languageModel: LanguageModel = base?.model ?? routed!.policy.primary.model;
  const modelInfo: ModelInfo | null | undefined = base
    ? base.modelInfo
    : routed?.policy.primary.modelInfo;
  const classroomThinking: ThinkingConfig | undefined =
    base?.thinkingConfig ?? routed?.policy.primary.thinking;
  if (base) {
    log.info(`Using server-configured model: ${base.modelString}`);
    // Fail fast if the resolved provider has no API key configured
    if (isProviderKeyRequired(base.providerId) && !base.apiKey) {
      throw new Error(
        `No API key configured for provider "${base.providerId}". ` +
          `Set the appropriate key in .env.local or server-providers.yml (e.g. ${base.providerId.toUpperCase()}_API_KEY).`,
      );
    }
  }
  if (routed) {
    log.info(
      `Subject route ${routed.policy.subjectCode} (${routed.policy.policyVersion}): ${routed.policy.primary.modelString} → ${routed.policy.fallback.modelString}`,
    );
    if (routed.planPolicy !== routed.policy) {
      log.info(
        `Planning route ${routed.planPolicy.subjectCode} (${routed.planPolicy.policyVersion}): ${routed.planPolicy.primary.modelString} → ${routed.planPolicy.fallback.modelString}`,
      );
    }
  }

  // The routed teaching call (plan §7.3): one executor invocation per AICallFn
  // call, keyed by stage. Prompts are handed over exactly as the unrouted path
  // sends them (system + user messages; source visuals through the same
  // `buildVisionUserContent`), so validators and output windows are
  // unchanged. `images` is passed explicitly so the executor plans
  // `primary_lacks_vision` (AMB-08) before any call.
  //
  // A `TeachingModelUnavailableError` means Primary AND Fallback failed for
  // this call. It is remembered here and re-raised at the pipeline's next
  // checkpoint (`assertRouteAvailable`), because the generators swallow call
  // errors into `null` / `success: false` / fallback Actions and would
  // otherwise re-roll the CALL — the plan re-rolls the RUN, in the runner.
  let routeFailure: TeachingModelUnavailableError | null = null;
  // Two distinct boards exhausted with no response between them are enough
  // to pause new writer requests for this run. Never cancel an in-flight answer
  // or count separate sections of one board as independent evidence.
  let silentBoard: string | undefined;
  let writerPaused = false;
  const observeSilence = (id: string, silent: boolean) => {
    if (silent && silentBoard && silentBoard !== id) writerPaused = true;
    silentBoard = silent ? id : undefined;
  };
  // 3 Oct 2026: while ONE governed slide/quiz is being generated, a NON-retryable
  // refusal (safety_refused / request_rejected) is that scene's problem, not the
  // run's — it is collected here instead of poisoning `routeFailure`, the scene
  // keeps a marked placeholder / default narration, and the run continues. A
  // retryable failure (the route is down) still fails the run as before.
  let sceneRefusalScope: { refusals: TeachingModelUnavailableError[] } | null = null;
  // Scene content is prefetched concurrently (see `SCENE_CONTENT_CONCURRENCY`), so a
  // content call cannot read the one shared `sceneRefusalScope`: it would record its
  // refusal on whichever Scene the loop happens to be on. Each prefetched content call
  // runs inside its own Scene's scope here; the loop's serial action calls still use
  // `sceneRefusalScope`.
  // `scope: null` is an explicit "no Scene scope" (a refusal then fails the run), so a
  // prefetched call never falls through to the loop's scope for a different Scene.
  // `sceneId` (S5.5 / S8-O1): the Scene a prefetched content call writes, carried in the
  // same per-Scene store for the same reason as its refusal scope.
  // C5.6 (N1 narration): a narration that runs in a pool keeps the id of its own latest
  // `scene-actions` ledger row in `actionsAttempt`, as the serial loop's one
  // `lastSceneActionsAttemptId` did for one call at a time; a content prefetch has none.
  type ActionsAttempt = { id: string | null; captureBoardRejection?: () => Promise<void> };
  const contentRefusalScopes = new AsyncLocalStorage<{
    scope: { refusals: TeachingModelUnavailableError[] } | null;
    sceneId: string | null;
    actionsAttempt?: ActionsAttempt;
    boardOutlineId?: string;
    sectionUsage?: { calls: number; costUsd: number | null; refs: string[]; attemptIds: string[] };
  }>();
  // S5.5 / S8-O1 (model per slide): each outline's Scene id is minted before its first
  // model call, so every ledger row of that Scene names it; `createSceneWithActions`
  // creates the Scene under the same id. The loop's serial calls (narration, a native
  // re-generation) name theirs through `loopSceneId`, set and cleared beside
  // `sceneRefusalScope`. Lesson-level calls (outline, plan review, agent profiles, the
  // web-search rewrite) keep `scene_id` NULL by design.
  // Keyed by the outline's POSITION in the plan, never by `outline.id`: the model writes
  // those ids and two outlines may share one, and each must still get its own Scene.
  const plannedSceneIds = new Map<number, string>();
  const plannedSceneIdOf = (outlineIndex: number): string => {
    let sceneId = plannedSceneIds.get(outlineIndex);
    if (!sceneId) {
      sceneId = generateId('scene');
      plannedSceneIds.set(outlineIndex, sceneId);
    }
    return sceneId;
  };
  let loopSceneId: string | null = null;
  const teachingContext = (stage: string): TeachingCallContext => {
    const holder = contentRefusalScopes.getStore();
    const sceneId = holder ? holder.sceneId : loopSceneId;
    return {
      tenantId: routed!.attribution.tenantId,
      capability: 'package_generation',
      stage,
      origin: 'openmaic_runtime',
      association: {
        kind: 'generation',
        generationAttemptId: routed!.attribution.generationAttemptId,
        generationRun: routed!.attribution.generationRun,
        versionId: null,
        learningItemType: routed!.attribution.learningItemType,
        learningItemId: routed!.attribution.learningItemId,
        ...(sceneId ? { sceneId } : {}),
      },
    };
  };
  let lastSceneActionsAttemptId: string | null = null;
  const recordSceneActionsIssues = async (
    codes: readonly string[],
    /** C5.6: a pooled narration's own row; absent → the serial loop's last narration call. */
    attempt?: ActionsAttempt,
    diagnostic?: WriterDiagnostic,
  ): Promise<void> => {
    const attemptId = attempt ? attempt.id : lastSceneActionsAttemptId;
    if (!routed || !attemptId || codes.length === 0) return;
    if (diagnostic) void attempt?.captureBoardRejection?.();
    try {
      const provider = await getServerPersistenceProvider(process.env.DATABASE_URL ?? '');
      await recordNarrationRejectionCodes(
        provider.pool as unknown as Queryable,
        attemptId,
        codes,
        diagnostic,
      );
    } catch (error) {
      log.warn(
        `Failed to record narration rejection codes on attempt ${attemptId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  };
  const routedCall = async (
    stage: string,
    systemPrompt: string,
    userPrompt: string,
    images?: Array<{ id: string; src: string; width?: number; height?: number }>,
    // §3c: the planning calls pass `routed.planPolicy`; every other stage the generation policy.
    policy: ResolvedSubjectPolicy = routed!.policy,
    whiteboardWriter?: BoardFormat,
  ): Promise<string> => {
    if (whiteboardWriter && stage === 'scene-actions') {
      assertRouteAvailable();
      if (writerPaused) throw new WriterDispatchPaused();
    }
    const withImages = images !== undefined && images.length > 0;
    const requestScene = contentRefusalScopes.getStore()?.sceneId ?? loopSceneId;
    const quiz = requestScene && !whiteboardWriter ? quizRecovery.get(requestScene) : undefined;
    const prompt = [stage, systemPrompt, userPrompt, images];
    const replay = await quiz?.replayQuizCall(prompt);
    if (replay != null) return replay;
    try {
      const result = await executeTeachingCall(
        policy,
        teachingContext(stage),
        {
          ...(whiteboardWriter ? { output: boardOutput(whiteboardWriter) } : {}),
          messages: [
            { role: 'system', content: systemPrompt },
            {
              role: 'user',
              content: withImages
                ? (buildVisionUserContent(userPrompt, images) as never)
                : userPrompt,
            },
          ],
        },
        routedCallOptions(stage, withImages ? images : undefined, !!whiteboardWriter),
      );
      quiz?.record(prompt, result.text);
      if (stage === 'scene-actions') {
        if (whiteboardWriter) silentBoard = undefined;
        const attemptId = result.attemptIds.at(-1) ?? null;
        // C5.6: a pooled narration records its row's id in its own scope.
        const holder = contentRefusalScopes.getStore();
        if (holder?.sectionUsage) {
          const u = holder.sectionUsage;
          const cost = result.usage?.cost.costUsd;
          u.calls += result.attemptIds.length;
          u.attemptIds.push(...result.attemptIds);
          u.costUsd =
            u.costUsd === null || cost == null || result.attemptIds.length !== 1
              ? null
              : u.costUsd + cost;
        }
        if (holder?.actionsAttempt) {
          holder.actionsAttempt.id = attemptId;
          holder.actionsAttempt.captureBoardRejection = result.captureBoardRejection;
        } else lastSceneActionsAttemptId = attemptId;
      }
      return result.text;
    } catch (error) {
      if (error instanceof TeachingModelUnavailableError) {
        const holder = contentRefusalScopes.getStore();
        if (whiteboardWriter && stage === 'scene-actions' && holder?.boardOutlineId)
          recordPausedBoard(error, holder.boardOutlineId);
        if (holder?.sectionUsage) {
          holder.sectionUsage.calls += error.attemptIds.length;
          holder.sectionUsage.costUsd = null;
          holder.sectionUsage.attemptIds.push(...error.attemptIds);
        }
        if (
          recovery &&
          whiteboardWriter &&
          stage === 'scene-actions' &&
          holder?.actionsAttempt &&
          exhaustedWriterReason(error) === 'WHITEBOARD_WRITER_INVALID_JSON'
        ) {
          holder.actionsAttempt.id = error.attemptIds.at(-1) ?? null;
          holder.actionsAttempt.captureBoardRejection = undefined;
          silentBoard = undefined;
          throw new ExhaustedBoardOutput();
        }
        if (
          allowPartial &&
          whiteboardWriter &&
          stage === 'scene-actions' &&
          holder?.boardOutlineId &&
          holder.actionsAttempt &&
          exhaustedWriterReason(error)
        ) {
          observeSilence(
            holder.boardOutlineId,
            error.outcomes.every(
              ({ outcome }) => outcome === 'timeout' || outcome === 'empty_output',
            ),
          );
          // Keep the actual executor error for callers without reusable work.
          // The stage loop owns this failure, so a sibling need not inherit it.
          holder.actionsAttempt.id = error.attemptIds.at(-1) ?? null;
          holder.actionsAttempt.captureBoardRejection = undefined;
          throw error;
        }
        const refusalScope = holder ? holder.scope : sceneRefusalScope;
        if (!error.retryable && refusalScope) refusalScope.refusals.push(error);
        else routeFailure ??= error;
        // The generation package's retry helper reads `isRetryable` first:
        // the executor already spent the whole route, so a per-call retry
        // would only add attempts the run is going to discard.
        Object.assign(error, { isRetryable: false });
      }
      throw error;
    }
  };
  const assertRouteAvailable = (): void => {
    if (routeFailure) throw routeFailure;
  };

  // The web-search query rewrite is a light, separable stage operators may route
  // to a cheaper model. It defaults to the classroom model and is only
  // re-resolved lazily (inside the web-search branch, and only when a route is
  // configured). This keeps a misconfigured optional route from aborting all
  // classroom generation, and skips the extra resolution when web search is off.
  let searchQueryModel = languageModel;
  let searchQueryThinking = classroomThinking;

  const aiCall: AICallFn = async (systemPrompt, userPrompt, _images) => {
    if (routed) return routedCall('generate-classroom', systemPrompt, userPrompt);
    const result = await callLLM(
      {
        model: languageModel,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        maxOutputTokens: modelInfo?.outputWindow,
      },
      'generate-classroom',
      undefined,
      classroomThinking,
    );
    return result.text;
  };

  // Source-visual vision routing (plan §4.3.4): exactly two model calls ever
  // receive source images — outline generation and SLIDE content. When source
  // visuals exist, both must resolve a model reporting
  // `capabilities.vision === true`, and both attach the images through
  // `buildVisionUserContent`. No routing is added for quiz/interactive/PBL,
  // which never receive images. A model id absent from the catalog resolves
  // `modelInfo === undefined` and fails loudly here rather than degrading to
  // fake visual grounding.
  const callLLMWithVision = async (
    model: LanguageModel,
    outputWindow: number | undefined,
    thinking: ThinkingConfig | undefined,
    source: string,
    systemPrompt: string,
    userPrompt: string,
    images: Array<{ id: string; src: string; width?: number; height?: number }> | undefined,
  ) => {
    const result = await callLLM(
      {
        model,
        messages: [
          { role: 'system', content: systemPrompt },
          {
            role: 'user',
            content:
              images && images.length > 0
                ? (buildVisionUserContent(userPrompt, images) as never)
                : userPrompt,
          },
        ],
        maxOutputTokens: outputWindow,
        maxRetries: 0,
      },
      source,
      undefined,
      thinking,
    );
    return result.text;
  };

  const requireVisionModel = (
    stage: LlmStage,
    resolvedModelInfo: { capabilities?: { vision?: boolean } } | null | undefined,
    modelString: string,
  ): void => {
    if (resolvedModelInfo?.capabilities?.vision !== true) {
      log.error(
        `Source visuals exist but the "${stage}" model "${modelString}" reports no vision capability`,
      );
      throw new SourceVisualModelUnavailableError([stage]);
    }
  };

  // The outline call's model: the `scene-outlines-stream` route when
  // configured, else the classroom model — whichever actually runs gets the
  // vision check when source visuals exist.
  let outlineModel: LanguageModel = languageModel;
  let outlineOutputWindow: number | undefined = modelInfo?.outputWindow;
  let outlineThinking: ThinkingConfig | undefined = classroomThinking;
  let outlineModelInfo = modelInfo;
  // Not consulted on a subject-routed run: the policy is the only input.
  const outlineRoute = routed ? undefined : getStageModel('scene-outlines-stream');
  if (outlineRoute) {
    const resolved = await resolveModel({ stage: 'scene-outlines-stream' });
    outlineModel = resolved.model;
    outlineOutputWindow = resolved.modelInfo?.outputWindow;
    outlineThinking = resolved.thinkingConfig;
    outlineModelInfo = resolved.modelInfo;
    log.info(`Stage "scene-outlines-stream" routed to model: ${resolved.modelString}`);
  }
  const outlineAiCall: AICallFn = async (systemPrompt, userPrompt, images) => {
    // Routed: the executor plans the vision-capable target itself (AMB-08).
    // The planning and review route (§3c): the outline call itself and every
    // call made through `outlineAiCall` — `correction.repairOutlines`,
    // `correction.refineOutlines` and the plan review layer.
    if (routed) {
      return routedCall(
        'scene-outlines-stream',
        systemPrompt,
        userPrompt,
        images,
        routed.planPolicy,
      );
    }
    if (hasSourceVisuals) {
      requireVisionCapableOutline();
    }
    return callLLMWithVision(
      outlineModel,
      outlineOutputWindow,
      outlineThinking,
      'generate-classroom',
      systemPrompt,
      userPrompt,
      images,
    );
  };
  function requireVisionCapableOutline(): void {
    requireVisionModel('scene-outlines-stream', outlineModelInfo, 'resolved-outline-model');
  }

  // Per-stage model resolution for the scene pipeline. The classroom used to
  // bind a single `languageModel` (from the `generate-classroom` stage) into one
  // `sceneAiCall` closure shared by scene-content and scene-actions. That made
  // every `MODEL_ROUTES` entry for `scene-content` / `scene-content:<type>` /
  // `scene-actions` a no-op on this path — the browser UI already routes each
  // stage independently via /api/generate/*, but the one-shot skill API did not.
  //
  // Each stage is resolved lazily and only when a route is actually configured
  // (getStageModel returns undefined), so unrouted deployments pay zero extra
  // cost and reuse the classroom model. Resolution failure (e.g. an unknown
  // provider in the route) degrades to the classroom model with a warn, mirroring
  // the existing web-search-query-rewrite handling below — a misconfigured
  // optional route never aborts classroom generation.
  const stageModelCache = new Map<
    LlmStage,
    {
      model: LanguageModel;
      outputWindow?: number;
      thinking: ThinkingConfig | undefined;
    }
  >();

  const resolveStageModel = async (
    stage: LlmStage,
  ): Promise<{
    model: LanguageModel;
    outputWindow?: number;
    thinking: ThinkingConfig | undefined;
  }> => {
    const cached = stageModelCache.get(stage);
    if (cached) return cached;

    // No route configured → reuse the classroom model, no extra resolution.
    if (!getStageModel(stage)) {
      const fallback = {
        model: languageModel,
        outputWindow: modelInfo?.outputWindow,
        thinking: classroomThinking,
      };
      stageModelCache.set(stage, fallback);
      return fallback;
    }

    try {
      const resolved = await resolveModel({ stage });
      const entry = {
        model: resolved.model,
        outputWindow: resolved.modelInfo?.outputWindow,
        thinking: resolved.thinkingConfig,
      };
      log.info(`Stage "${stage}" routed to model: ${resolved.modelString}`);
      stageModelCache.set(stage, entry);
      return entry;
    } catch (err) {
      log.warn(
        `Stage "${stage}" route "${getStageModel(stage)}" could not be resolved; ` +
          `falling back to the generate-classroom model.`,
        err,
      );
      const fallback = {
        model: languageModel,
        outputWindow: modelInfo?.outputWindow,
        thinking: classroomThinking,
      };
      stageModelCache.set(stage, fallback);
      return fallback;
    }
  };

  // scene-content routes per outline type via the composite key
  // `scene-content:<type>` (slide/quiz/interactive/pbl), falling back to the
  // base `scene-content` route — same resolution the browser UI uses at
  // /api/generate/scene-content. Returns the aiCall plus the resolved model
  // and thinking config, because PBL scene generation drives its own LLM
  // calls through the model object (generatePBLSceneContent) rather than the
  // aiCall closure, and consumes the route's thinking config separately.
  const resolveSceneContentCall = async (outlineType?: string) => {
    if (whiteboardOnly && (outlineType === 'slide' || outlineType === 'whiteboard-episode')) {
      throw new TeachingPackageError(
        'SCENE_RUNTIME_UNAVAILABLE',
        'Whiteboard-Only teaching content requires the native Writer',
      );
    }
    const stage = (outlineType ? `scene-content:${outlineType}` : 'scene-content') as LlmStage;
    if (routed) {
      // Subject-routed: the composite stage label is the ledger `stage`
      // (`scene-content:slide` covers slide assistance too — it is the same
      // AICallFn); no stage route is consulted. The PBL loop planner keeps
      // the base model: it is not a Kafuo teaching stage (plan §7.2).
      const aiCall: AICallFn = (systemPrompt, userPrompt, images) =>
        routedCall(stage, systemPrompt, userPrompt, images);
      return { aiCall, model: languageModel, thinking: classroomThinking };
    }
    const { model, outputWindow, thinking } = await resolveStageModel(stage);
    // Slide content is the ONLY scene call that receives source images; when
    // visuals exist, the actually-used model must be vision-capable.
    let slideModelInfo = modelInfo;
    if (hasSourceVisuals && outlineType === 'slide') {
      const route = getStageModel(stage);
      if (route) {
        const resolved = await resolveModel({ stage });
        slideModelInfo = resolved.modelInfo;
      } else {
        slideModelInfo = modelInfo;
      }
      requireVisionModel(stage, slideModelInfo, 'resolved-slide-model');
    }
    const aiCall: AICallFn = async (systemPrompt, userPrompt, images) => {
      if (images && images.length > 0) {
        return callLLMWithVision(
          model,
          outputWindow,
          thinking,
          'generate-classroom-scene',
          systemPrompt,
          userPrompt,
          images,
        );
      }
      const result = await callLLM(
        {
          model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
          maxOutputTokens: outputWindow,
          maxRetries: 0,
        },
        'generate-classroom-scene',
        undefined,
        thinking,
      );
      return result.text;
    };
    return { aiCall, model, thinking };
  };

  // agent-profiles routes via the `agent-profiles` stage (matches the browser
  // UI's /api/generate/agent-profiles). Lazy + cached like the scene stages.
  let agentProfilesAiCall: AICallFn | undefined;
  const getAgentProfilesAiCall = async (): Promise<AICallFn> => {
    if (agentProfilesAiCall) return agentProfilesAiCall;
    if (routed) {
      agentProfilesAiCall = (systemPrompt, userPrompt) =>
        routedCall('agent-profiles', systemPrompt, userPrompt);
      return agentProfilesAiCall;
    }
    const { model, outputWindow, thinking } = await resolveStageModel('agent-profiles');
    agentProfilesAiCall = async (systemPrompt, userPrompt, _images) => {
      const result = await callLLM(
        {
          model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
          maxOutputTokens: outputWindow,
        },
        'generate-classroom',
        undefined,
        thinking,
      );
      return result.text;
    };
    return agentProfilesAiCall;
  };

  // scene-actions routes via the `scene-actions` stage.
  let sceneActionsAiCall: BoardAICall | undefined;
  const getSceneActionsAiCall = async (): Promise<BoardAICall> => {
    if (sceneActionsAiCall) return sceneActionsAiCall;
    if (routed) {
      sceneActionsAiCall = (systemPrompt, userPrompt) =>
        routedCall('scene-actions', systemPrompt, userPrompt);
      return sceneActionsAiCall;
    }
    const { model, outputWindow, thinking } = await resolveStageModel('scene-actions');
    sceneActionsAiCall = async (systemPrompt, userPrompt) => {
      const result = await callLLM(
        {
          model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
          maxOutputTokens: outputWindow,
          maxRetries: 0,
        },
        'generate-classroom-scene',
        undefined,
        thinking,
      );
      return result.text;
    };
    return sceneActionsAiCall;
  };

  const searchQueryAiCall: AICallFn = async (systemPrompt, userPrompt, _images) => {
    const result = await callLLM(
      {
        model: searchQueryModel,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        maxOutputTokens: 256,
      },
      'web-search-query-rewrite',
      undefined,
      searchQueryThinking,
    );
    return result.text;
  };

  const requirementsFor = (requirement: string): UserRequirements => ({
    requirement: whiteboardOnly
      ? requirement
          .replace(
            /invites the learner to\s+pause and try it in narration/g,
            'ends the question step for a native hold without spoken pause instructions',
          )
          .replace(
            /invites\s+the learner to pause and try it/g,
            'ends the question step for a native hold without spoken pause instructions',
          )
      : requirement,
  });
  const requirements = requirementsFor(requirement);
  const vocationalActive = resolveVocationalActive(requirements);
  const pdfText = pdfContent?.text || undefined;

  await options.onProgress?.({
    step: 'researching',
    progress: 10,
    message: 'Researching topic',
    scenesGenerated: 0,
  });

  const correction = options.correction;
  const teacherReview = whiteboardOnly && !!correction &&
    isDevelopmentTeachingModel(input.governed?.teachingModel);
  const adviceById = new Map<string, Set<TeacherCode>>();
  const invalidQuizzes = new Set<string>();
  const unsupported = new Set<string>();
  const teacherFigure = (issue: OutlineDiagnostic) =>
    whiteboardOnly && !!correction && isDevelopmentTeachingModel(input.governed?.teachingModel) &&
    figureForTeacher(issue);
  const resumeOutlines = correction?.resumeOutlines;
  const resumeScenes = correction?.resumeScenes;
  const revisionInstructions = new Map<string, string>();
  // g5.v12 only (Wave 2, W2.5): a governed book-part run's opening slide lists no
  // learning objectives and states no big idea, on the canvas and in its narration.
  const bookPartOpener =
    input.governed !== undefined && isBookPartPlacementModel(input.governed.teachingModel);

  // Web search (optional, graceful degradation). A resumed run re-uses its
  // saved outline candidate, which is the only consumer of research context.
  let researchContext: string | undefined;
  if (input.enableWebSearch && !resumeOutlines) {
    const webSearchConfig = resolveClassroomWebSearchConfig(input);
    if (webSearchConfig) {
      // Re-resolve the query-rewrite model only when explicitly routed. If
      // resolution itself fails (e.g. unknown provider in the route), fall back
      // to the classroom model here; a route with a missing key resolves fine
      // and surfaces only later in callLLM, which the outer try/catch below
      // degrades gracefully — either way the pipeline still works.
      const rewriteRoute = getStageModel('web-search-query-rewrite');
      if (rewriteRoute) {
        try {
          const rewriteResolved = await resolveModel({ stage: 'web-search-query-rewrite' });
          searchQueryModel = rewriteResolved.model;
          searchQueryThinking = rewriteResolved.thinkingConfig;
        } catch (err) {
          log.warn(
            `web-search-query-rewrite route "${rewriteRoute}" unavailable; using classroom model for query rewrite`,
            err,
          );
        }
      }
      try {
        const searchQuery = await buildSearchQuery(requirement, pdfText, searchQueryAiCall);

        log.info('Running web search for classroom generation', {
          hasPdfContext: searchQuery.hasPdfContext,
          rawRequirementLength: searchQuery.rawRequirementLength,
          rewriteAttempted: searchQuery.rewriteAttempted,
          finalQueryLength: searchQuery.finalQueryLength,
        });

        const searchWindow = await reserveBoardWork({
          kind: 'search',
          timeoutMs: WHITEBOARD_TIMEOUTS.timeoutMs,
        });
        const searchResult = await searchWeb({
          ...(searchWindow ? { signal: AbortSignal.timeout(WHITEBOARD_TIMEOUTS.timeoutMs) } : {}),
          providerId: webSearchConfig.providerId,
          query: searchQuery.query,
          apiKey: webSearchConfig.apiKey,
          baseUrl: webSearchConfig.baseUrl,
          baiduSubSources: webSearchConfig.baiduSubSources,
          claudeModelId: webSearchConfig.claudeModelId,
        });
        researchContext = formatSearchResultsAsContext(searchResult);
        if (researchContext) {
          log.info(`Web search returned ${searchResult.sources.length} sources`);
        }
      } catch (e) {
        log.warn('Web search failed, continuing without search context:', e);
      }
    } else {
      log.warn('enableWebSearch is true but no web search API key configured, skipping web search');
    }
  }

  await options.onProgress?.({
    step: 'generating_outlines',
    progress: 15,
    message: 'Generating scene outlines',
    scenesGenerated: 0,
  });

  // Bounded re-roll on the outline gate (RSS 7.2.3): a plan rejected for slide
  // classification or runtime-scene config is a bad model answer, re-rolled with
  // the issues as corrective context — never repaired or converted here. Typed
  // planning conflicts throw straight through. The Kafuo run-level retry stays
  // the outer safety net.
  const outlineLanguage = input.language?.trim() || undefined;
  const outlineTextDirection = resolveTextDirection(outlineLanguage);
  // The spoken-language register is server policy, derived ONCE from the
  // authoritative language and subject code — never from generated text, and
  // never the outline model's choice.
  const registerPolicy = resolveSpeechRegisterPolicy({
    language: input.language,
    subjectCode: input.subjectCode,
    // GTP DG2-WP2: register 4 on the development version only.
    teachingModelVersion: input.governed?.teachingModel.version ?? null,
  });
  // I4 (g5.v13 only): spoken chemical-symbol policy & validator gate.
  const isLessonBudgetRun =
    Boolean(input.allowNarrationPoints) ||
    (input.governed !== undefined && isLessonBudgetModel(input.governed.teachingModel));
  // C2 (g5.v13 MATH only): one-slide check narration pause/answer-boundary rule.
  const isMathLessonBudgetRun =
    isLessonBudgetRun && (input.subjectCode ?? '').trim().toUpperCase() === 'MATH';
  // The shared TTS-ready spoken-script + signposting policy, from the same
  // authoritative inputs (absent → Action prompts render exactly as before).
  const spokenScript = resolveSpokenScriptOptions(
    input.language,
    registerPolicy,
    isLessonBudgetRun
      ? {
          chemicalSymbolsByName: true,
          ...(isMathLessonBudgetRun ? { oneSlideCheckPauseRule: true } : {}),
        }
      : undefined,
  );
  // Quran and hadith (Q-4, S-9): the fixed policy and the protected quotes for
  // every learner-text prompt (`full`), or only the one short line (`short`);
  // absent → every prompt renders exactly as before.
  const sacredPrompt = input.sacredText
    ? {
        quotes: sacredQuotesForPrompt(input.sacredText.quotes),
        ...(input.sacredText.mode ? { mode: input.sacredText.mode } : {}),
      }
    : undefined;
  let courseTitle: string | undefined;
  let outlines: SceneOutline[];
  let modelLanguageDirective: string;
  // Admin-correctable findings of the final candidate, and the metadata repairs
  // applied to it (only ever non-empty for a run that supports correction).
  let outlineBlocking: OutlineDiagnostic[] = [];
  let outlineRepairs: OutlineDiagnostic[] = [];
  if (resumeOutlines) {
    // Resumed from an administrator-corrected checkpoint: NO outline call. The
    // saved candidate is revalidated with the same analysis the run uses.
    // Keep staff requests out of the planner, reusable public plan and sibling prompts.
    const candidate = !resumeScenes
      ? resumeOutlines.outlines
      : resumeOutlines.outlines.map((o) => {
          const { recoveryInstruction, ...clean } = o as SceneOutline & {
            recoveryInstruction?: string;
          };
          if (
            recoveryInstruction &&
            o.type === 'whiteboard-episode' &&
            resumeScenes.regenerateOutlineIds.includes(o.id)
          )
            revisionInstructions.set(o.id, recoveryInstruction);
          return clean;
        });
    const plan = planForValidation(candidate, correction?.isEnginePractice);
    const analysis = analyzeOutlines(plan.planned, {
      ...(whiteboardOnly ? { teachingMode: 'whiteboard' } : {}),
      ...(input.teachingFlow !== undefined && input.teachingFlow.length > 0
        ? { teachingFlow: input.teachingFlow }
        : {}),
      sourceImages: sourceImages ?? [],
      ...(input.prohibitedWidgetTypes?.length
        ? { prohibitedWidgetTypes: input.prohibitedWidgetTypes }
        : {}),
      ...(input.keyedQuizzesOnly ? { keyedQuizzesOnly: true } : {}),
      ...(input.learnerFirstVisuals ? { learnerFirstVisuals: input.learnerFirstVisuals } : {}),
      ...(input.allowNarrationPoints ? { allowNarrationPoints: true } : {}),
    });
    outlines = plan.restore(analysis.outlines);
    outlineRepairs = plan.remap(analysis.repairs);
    outlineBlocking = plan.remap(blockingOutlineDiagnostics(analysis));
    courseTitle = resumeOutlines.courseTitle ?? undefined;
    modelLanguageDirective = resumeOutlines.languageDirective;
  } else {
    let outlinesResult:
      | Awaited<ReturnType<typeof generateSceneOutlinesFromRequirements>>
      | undefined;
    let correctiveContext: string | undefined;
    const maxOutlineGateAttempts = input.governed ? 1 : MAX_OUTLINE_GATE_ATTEMPTS;
    // Lesson 306 (F-1/F-3): a run that can pause for a person refuses a
    // structurally broken outline answer as a bad model answer, re-rolls it ONCE
    // per run on the same routed call (same stage, attempt and run), and keeps a
    // capped copy of every answer that needed a repair or was refused.
    const checkAnswers = Boolean(correction);
    // g5.v12 only (Wave 2, MI-3): the planner reads its subject's own Teaching Skill body,
    // ranked above the flow text (each subject's SKILL.md, resolved from the flow's own
    // policies). Never on any other model.
    const bookPartPlanner =
      input.governed !== undefined && isBookPartPlacementModel(input.governed.teachingModel);
    // g5.v13 only (experiment C5.5): the same explicit Teaching Model check, never a flag.
    const lessonBudgetPlanner =
      input.governed !== undefined && isLessonBudgetModel(input.governed.teachingModel);
    let plannerProfile: string | undefined;
    const subjectSkillText = (() => {
      if (!bookPartPlanner || !input.governed) return undefined;
      // Decision X2 (owner, 3 Dec 2026): the Skill the lesson's Teaching Model version pins.
      const subjectSkill = subjectTeachingSkillFor(
        input.subjectCode,
        input.governed.teachingModel.version,
      );
      if (!subjectSkill) return undefined;
      try {
        const definitions = [...resolveFlowSkillPolicies(input.governed.flow).values()];
        plannerProfile = episodeWhiteboardProfile(retainedProfile, {
          teachingModelKey: input.governed.teachingModel.key,
          teachingModelVersion: input.governed.teachingModel.version,
          subjectCode: input.subjectCode,
          resolvedSkills: definitions,
        });
        return definitions.find(
          (definition) =>
            definition.skillId === subjectSkill.skillId &&
            definition.version === subjectSkill.version,
        )?.content;
      } catch (error) {
        log.warn('The subject Teaching Skill could not be resolved for the planner:', error);
        return undefined;
      }
    })();
    if (retainedProfile && !plannerProfile)
      log.warn('WB_INSTRUCTION_PROFILE_INELIGIBLE', { reason: 'lesson_skill' });
    // The attempt was admitted on the V3 pair, which belongs to this one profile. The
    // definitions this run really resolved decide, and today's prompt never replaces it.
    if (input.mathPlannerV3)
      requireMathPlannerInput(
        supportsMathPlannerV3Profile(plannerProfile),
        'whiteboardInstructionProfile',
        'the lesson no longer runs on the instruction profile the pair belongs to',
      );
    const plannerRequirements =
      plannerProfile && input.whiteboardProfileRequirement
        ? requirementsFor(input.whiteboardProfileRequirement)
        : requirements;
    let badAnswerRerollUsed = false;
    // The empty-plan re-plan below is one extra outline call too (g5.v12 EN-4 bound).
    let emptyPlanReplanned = false;
    let lastOutlineAnswer = '';
    const recordingOutlineCall: AICallFn = async (systemPrompt, userPrompt, images) => {
      lastOutlineAnswer = await outlineAiCall(systemPrompt, userPrompt, images);
      return lastOutlineAnswer;
    };
    // F-1: an answer that needed an actual JSON repair, could not be parsed,
    // or was refused is logged (method, size, verdict — never the text) and
    // its capped raw copy handed to the run's diagnosis store.
    const noteOutlineAnswer = async (result: NonNullable<typeof outlinesResult>) => {
      const report = result.answer;
      if (!report || (report.parse?.repair === 'none' && report.malformed.length === 0)) return;
      // A V3 answer carries the private assessment references: the stored copy never does.
      const capture = captureOutlineAnswer(
        input.mathPlannerV3
          ? redactMathPlannerReferences(
              lastOutlineAnswer,
              input.mathPlannerV3.assessmentRecords.flatMap(({ records }) =>
                records.map(({ ref }) => ref),
              ),
            )
          : lastOutlineAnswer,
        report,
      );
      log.warn(
        `Outline answer ${report.malformed.length > 0 ? 'refused' : 'repaired'} (read as ${
          report.parse ? `${report.parse.extraction}/${report.parse.repair}` : 'unparsed'
        }; ${capture.rawLength} chars)${
          report.malformed.length > 0 ? `: ${report.malformed.join('; ')}` : ''
        }`,
      );
      try {
        await correction?.onOutlineAnswer?.(capture);
      } catch (error) {
        // Diagnosis must never change the run's outcome.
        log.warn('Could not store the outline answer diagnosis:', error);
      }
    };
    const mathBoard = whiteboardOnly && isMathLessonBudgetRun;
    const plannerImages =
      whiteboardOnly && sourceImages
        ? whiteboardPlannerImages(sourceImages, input.sourceUnits ?? [], mathBoard)
        : sourceImages;
    const callOutlines = (aiCallForOutline: AICallFn, rejectMalformedAnswer: boolean) =>
      generateSceneOutlinesFromRequirements(
        plannerRequirements,
        pdfText,
        hasSourceVisuals ? plannerImages : undefined,
        aiCallForOutline,
        {
          logger: log,
          ...(whiteboardOnly ? { teachingMode: 'whiteboard' } : {}),
          ...(mathBoard ? { oneEpisodeMathChecks: true } : {}),
          ...(plannerProfile ? { whiteboardInstructionProfile: plannerProfile } : {}),
          ...(rejectMalformedAnswer ? { rejectMalformedAnswer: true } : {}),
          ...(rejectMalformedAnswer && correction?.requiredBookUnitIds?.length
            ? { requiredSourceUnitIds: correction.requiredBookUnitIds }
            : {}),
          imageGenerationEnabled: input.enableImageGeneration,
          videoGenerationEnabled: input.enableVideoGeneration,
          researchContext,
          // NO teacherContext — agents haven't been generated yet
          ...(hasSourceVisuals ? { imageMapping: sourceImageMapping, visionEnabled: true } : {}),
          ...(input.teachingFlow !== undefined && input.teachingFlow.length > 0
            ? { teachingFlow: input.teachingFlow }
            : {}),
          ...(input.normalizedGrounding ? { normalizedGrounding: true } : {}),
          ...(input.prohibitedWidgetTypes?.length
            ? { prohibitedWidgetTypes: input.prohibitedWidgetTypes }
            : {}),
          ...(input.keyedQuizzesOnly ? { keyedQuizzesOnly: true } : {}),
          ...(input.learnerFirstVisuals ? { learnerFirstVisuals: input.learnerFirstVisuals } : {}),
          ...(input.allowNarrationPoints ? { allowNarrationPoints: true } : {}),
          // W1: the outline contract boolean DERIVES from the single governed-mode
          // predicate — no second discriminator exists anywhere in the pipeline.
          ...(input.governed ? { skillPolicy: true } : {}),
          // g5.v12 only (Wave 2, W2.5 / MI-4): the opener carries no objectives list and
          // no big idea, and the shared flow body is sent once.
          ...(bookPartPlanner
            ? { bookPartPlacement: true, ...(subjectSkillText ? { subjectSkillText } : {}) }
            : {}),
          // g5.v13 only (experiment C5.5): the planner writes less and the code fills what it
          // already knows (languageDirective, id, order, teachingSkills). An explicit Teaching
          // Model check, as every g5.v13 behaviour is gated.
          ...(lessonBudgetPlanner ? { lessonBudget: true } : {}),
          // GTP DG2 (owner DEC-09): the development Teaching Model's planner edits. The
          // same explicit identity check; every pinned version is byte-identical.
          ...(input.governed && isDevelopmentTeachingModel(input.governed.teachingModel)
            ? { developmentModel: true }
            : {}),
          // Owner, 7 Dec 2026: on the checked board (g5.v16 board subjects) the planner
          // decides which slides are taught on the lecture whiteboard.
          ...(!whiteboardOnly && input.boardTeaching && input.boardV16 ? { boardPlan: true } : {}),
          // g5.v13 book-part runs: the stage too, through the caller's hook.
          ...(input.assignPlanFields ? { assignPlanFields: input.assignPlanFields } : {}),
          ...(input.mathPlannerV3
            ? {
                mathPlannerV3: input.mathPlannerV3,
                ...(input.planProblems && !teacherReview ? { planProblems: input.planProblems } : {}),
              }
            : {}),
          ...(correctiveContext ? { correctiveContext } : {}),
          // Authoritative lesson language → embedded-text policy for planned
          // images (RTL lessons get text-free images with native labels).
          ...(outlineLanguage ? { language: outlineLanguage } : {}),
          ...(outlineTextDirection ? { textDirection: outlineTextDirection } : {}),
          ...(registerPolicy
            ? {
                authoritativeLanguageDirective: whiteboardOnly
                  ? boardPlannerDirective(registerPolicy, plannerProfile)
                  : registerPolicy.directive,
              }
            : {}),
          ...(sacredPrompt ? { sacredText: sacredPrompt } : {}),
          // A run that can pause for a person receives admin-correctable
          // findings as diagnostics instead of a failed answer.
          ...(correction ? { collectCorrectableIssues: true } : {}),
        },
      );
    for (let attempt = 1; attempt <= maxOutlineGateAttempts; attempt += 1) {
      outlinesResult = await callOutlines(recordingOutlineCall, checkAnswers);

      // A routed call whose both targets failed is not a bad answer to re-roll.
      assertRouteAvailable();
      await noteOutlineAnswer(outlinesResult);
      if (outlinesResult.badAnswer && !badAnswerRerollUsed) {
        // F-3: the same prompt again, once per run — before any visual re-plan,
        // book-coverage repair or pause could spend calls on a broken plan.
        badAnswerRerollUsed = true;
        log.warn(
          `Outline attempt ${attempt}/${maxOutlineGateAttempts}: bad model answer (${outlinesResult.badAnswer.code}); re-rolling the outline call once`,
        );
        await options.onProgress?.({
          step: 'generating_outlines',
          progress: 15,
          message: 'Generating scene outlines again: the first plan was not usable',
          scenesGenerated: 0,
        });
        outlinesResult = await callOutlines(recordingOutlineCall, checkAnswers);
        assertRouteAvailable();
        await noteOutlineAnswer(outlinesResult);
      }
      if (outlinesResult.badAnswer) {
        // Still broken after the one re-roll: today's behaviour, from THIS
        // answer — read through the unchecked path again, with no model call.
        log.warn(
          `Outline answer still not usable after the re-roll (${outlinesResult.badAnswer.code}); continuing with today's handling`,
        );
        const lastAnswer = lastOutlineAnswer;
        outlinesResult = await callOutlines(async () => lastAnswer, false);
      }
      const rejection = outlinesResult.success ? undefined : outlinesResult.error;
      // Collected findings get the SAME bounded re-roll a rejection always got;
      // only the last answer's findings reach a person.
      const collected = outlinesResult.success
        ? (outlinesResult.data?.diagnostics ?? []).filter(
            (diagnostic) => diagnostic.disposition === 'admin_correctable',
          )
        : [];
      if (collected.length > 0 && attempt < maxOutlineGateAttempts) {
        correctiveContext = formatBlockingOutlineDiagnostics(collected, OUTLINE_CORRECTION_PREFIX);
        log.warn(
          `Outline attempt ${attempt}/${maxOutlineGateAttempts} needs correction: ${correctiveContext}`,
        );
        continue;
      }
      if (!rejection || !OUTLINE_GATE_ERROR.test(rejection)) break;
      log.warn(`Outline attempt ${attempt}/${maxOutlineGateAttempts} rejected: ${rejection}`);
      correctiveContext = rejection;
    }

    // P1 (package-planner-issue-resolve-plan-2026-11-22 §3b step 1, owner 22 Nov
    // 2026: "NO_OUTLINES → re-plan once"): an empty plan for an authoritative flow
    // comes back from the outline generator as a failure
    // (`OUTLINE_TEACHING_FLOW_INVALID: no outlines were returned …`), which fails
    // this run. It is re-planned ONCE first, on the same routed outline call (the
    // planning route). A governed run is single-shot (`maxOutlineGateAttempts = 1`),
    // so this is one deliberate extra outline call; an ungoverned run already
    // re-rolled it in the loop above, and a plan the bad-answer re-roll already
    // re-asked is not asked a third time. A second empty plan fails as before.
    if (
      correction &&
      maxOutlineGateAttempts === 1 &&
      !badAnswerRerollUsed &&
      outlinesResult &&
      !outlinesResult.success &&
      EMPTY_PLAN_ERROR.test(outlinesResult.error ?? '')
    ) {
      log.warn('The outline call returned no slides; re-planning once');
      emptyPlanReplanned = true;
      await options.onProgress?.({
        step: 'generating_outlines',
        progress: 15,
        message: 'Generating scene outlines again: the first plan had no slides',
        scenesGenerated: 0,
      });
      outlinesResult = await callOutlines(recordingOutlineCall, checkAnswers);
      assertRouteAvailable();
      await noteOutlineAnswer(outlinesResult);
      if (outlinesResult.badAnswer) {
        // The same handling as a bad answer after the re-roll: read this answer
        // through the unchecked path, with no further model call.
        const lastAnswer = lastOutlineAnswer;
        outlinesResult = await callOutlines(async () => lastAnswer, false);
      }
    }

    // g5.v12 (EN-4, critical items 27 Nov 2026): ONE bounded re-ask of the planner with
    // the violations no deterministic fix repairs (the caller decides, from the fixes
    // that need no model), before the first plan costs an image re-plan or a review.
    // `MAX_GENERATION_RUNS` is not touched: this is the same run. A second answer that
    // still violates goes through every gate below and fails closed, as the first would.
    // Never on top of the bad-answer re-roll or the empty-plan re-plan: the run has had
    // its one extra outline call then (wave 1 review, M3).
    if (
      // A usable board plan goes through placement, gap repair and review ops
      // below. Never replace unaffected episodes to correct a local finding.
      !whiteboardOnly &&
      correction?.reaskPlan &&
      !badAnswerRerollUsed &&
      !emptyPlanReplanned &&
      outlinesResult?.success &&
      outlinesResult.data
    ) {
      let violations: OutlineDiagnostic[] | null = null;
      try {
        violations = await correction.reaskPlan(outlinesResult.data.outlines);
      } catch (error) {
        log.warn('Could not decide whether to ask the planner again:', error);
      }
      if (violations && violations.length > 0) {
        // The re-ask never fails a run: the first answer is kept until the second proves usable.
        const firstAnswer = outlinesResult;
        correctiveContext = formatBlockingOutlineDiagnostics(violations, OUTLINE_CORRECTION_PREFIX);
        log.warn(
          `Outline answer breaks ${violations.length} rule(s) no deterministic fix repairs; asking the planner once more`,
        );
        await options.onProgress?.({
          step: 'generating_outlines',
          progress: 15,
          message: 'Generating scene outlines again: the first plan broke the lesson’s book rules',
          scenesGenerated: 0,
        });
        outlinesResult = await callOutlines(recordingOutlineCall, checkAnswers);
        assertRouteAvailable();
        await noteOutlineAnswer(outlinesResult);
        // A second answer that is broken, or yields no plan at all, gives the first one
        // back: it goes through every gate below and fails closed there if it still
        // violates (review 27 Nov 2026, LOW; wave 1 review M3: a broken second answer is
        // never read unchecked over a good first one) — the re-ask never turns a pausing
        // plan into a failed run.
        if (outlinesResult.badAnswer || !outlinesResult?.success || !outlinesResult.data) {
          log.warn(
            'The planner’s second answer gave no usable plan; the first plan stands and goes through every gate',
          );
          outlinesResult = firstAnswer;
        }
      }
    }

    if (!outlinesResult?.success || !outlinesResult.data) {
      log.error('Failed to generate outlines:', outlinesResult?.error);
      throw new Error(outlinesResult?.error || 'Failed to generate scene outlines');
    }

    ({ courseTitle, outlines } = outlinesResult.data);
    modelLanguageDirective = outlinesResult.data.languageDirective;
    const diagnostics = outlinesResult.data.diagnostics ?? [];
    outlineRepairs = diagnostics.filter((diagnostic) => diagnostic.disposition === 'repaired');
    outlineBlocking = diagnostics.filter(
      (diagnostic) => diagnostic.disposition === 'admin_correctable',
    );
  }
  // Under a register policy the directive is the server's, whatever the
  // outline answered; it is what the Stage persists and every prompt receives.
  const languageDirective = registerPolicy?.directive ?? modelLanguageDirective;
  log.info(
    `Generated ${outlines.length} scene outlines (languageDirective: ${languageDirective}, courseTitle: ${courseTitle ?? 'n/a'})`,
  );

  // Slide image plan (D-1/D-4): every image a slide shows comes from its
  // planner with its own teaching note. A slide whose visual finding the planner
  // can fix — or whose chosen image the outline call could not see — is
  // re-planned ALONE with its linked images attached, before any pause for a
  // person. A resumed checkpoint passes through the same step, so an older
  // candidate without notes is completed here rather than stuck. A `scenes`
  // checkpoint already built its slides from its outlines and is never re-planned.
  if (
    !whiteboardOnly &&
    input.teachingFlow !== undefined &&
    input.teachingFlow.length > 0 &&
    !resumeScenes
  ) {
    const flow = input.teachingFlow;
    const analyze = (candidates: SceneOutline[]) =>
      analyzeOutlines(candidates, {
        teachingFlow: flow,
        sourceImages: sourceImages ?? [],
        ...(input.prohibitedWidgetTypes?.length
          ? { prohibitedWidgetTypes: input.prohibitedWidgetTypes }
          : {}),
        ...(input.keyedQuizzesOnly ? { keyedQuizzesOnly: true } : {}),
        ...(input.learnerFirstVisuals ? { learnerFirstVisuals: input.learnerFirstVisuals } : {}),
        ...(input.allowNarrationPoints ? { allowNarrationPoints: true } : {}),
      });
    const reasonsById = new Map<string, string[]>();
    // Outlines whose image SELECTION is in question (not only its notes).
    const reselect = new Set<string>();
    const addReason = (outlineId: string, reason: string) =>
      reasonsById.set(outlineId, [...(reasonsById.get(outlineId) ?? []), reason]);
    for (const diagnostic of outlineBlocking) {
      // A visual issue a person ignored is left as it is: no re-plan call.
      if (correction?.isIgnoredIssue?.(diagnostic)) continue;
      if (diagnostic.outlineId && VISUAL_REPLAN_CODES.has(diagnostic.code)) {
        addReason(diagnostic.outlineId, diagnostic.message);
        if (diagnostic.code !== 'VISUAL_TEACHING_NOTE_MISSING') reselect.add(diagnostic.outlineId);
      }
    }
    // g5.v8 (I-4.3): a split unit's image stays on the slide it illustrates;
    // every other slide of that unit showing it is re-planned without it.
    const withoutImages = new Map<string, Set<string>>();
    const duplicates =
      !resumeOutlines && hasSourceVisuals && input.findDuplicateSourceVisuals
        ? input.findDuplicateSourceVisuals(outlines, sourceImages ?? [])
        : [];
    for (const duplicate of duplicates) {
      addReason(
        duplicate.outlineId,
        `the textbook image ${duplicate.imageId} is shown on the slide it illustrates (${duplicate.keptOnOutlineId}); this slide teaches another part of the same unit, so do not show ${duplicate.imageId} here: plan a native diagram of this slide's own content (or another listed image)`,
      );
      reselect.add(duplicate.outlineId);
      const excluded = withoutImages.get(duplicate.outlineId) ?? new Set<string>();
      excluded.add(duplicate.imageId);
      withoutImages.set(duplicate.outlineId, excluded);
    }
    if (!resumeOutlines && hasSourceVisuals) {
      const seen = new Set(
        sortDocumentImagesForVision([...sourceImages!])
          .slice(0, MAX_VISION_IMAGES)
          .map((image) => image.id),
      );
      for (const outline of outlines) {
        const unseen = (outline.suggestedImageIds ?? []).filter((id) => !seen.has(id));
        if (outline.type === 'slide' && outline.id && unseen.length > 0) {
          addReason(
            outline.id,
            `the image(s) ${unseen.join(', ')} were not visible when this slide was planned; look at the attached image(s) and write each note from what it shows`,
          );
          reselect.add(outline.id);
        }
      }
    }
    // g5.v8 (I-4.3): each image of a unit taught over several slides has ONE
    // keeper, decided here before any re-plan — the slide it illustrates best,
    // never whichever slide is re-planned first. Once the keeper shows it, no
    // other slide of the unit is offered it; a keeper lacking it is re-planned
    // (first) when a sibling would otherwise have been offered it, so the image
    // is not lost. When nothing tells the slides apart (no image text to
    // match), every re-planned slide of the unit is offered the image and the
    // slides that took it are settled afterwards on the notes they wrote from it.
    const keptElsewhere = new Map<string, Map<string, string>>();
    const keeperIds = new Set<string>();
    const openImages = new Map<string, Set<string>>();
    if (!resumeOutlines && hasSourceVisuals && input.findDuplicateSourceVisuals) {
      const decided = new Map<string, Set<string>>();
      for (const duplicate of duplicates) {
        const kept = decided.get(duplicate.imageId) ?? new Set<string>();
        kept.add(duplicate.keptOnOutlineId);
        decided.set(duplicate.imageId, kept);
      }
      const keepers = chooseSplitUnitImageKeepers(outlines, sourceImages ?? [], {
        decided,
        keepsImage: (outline, imageId) =>
          !reselect.has(outline.id) && !withoutImages.get(outline.id)?.has(imageId),
      });
      for (const { imageId, keeperId, otherIds, decisive } of keepers) {
        if (!decisive) {
          openImages.set(
            imageId,
            new Set([...(openImages.get(imageId) ?? []), keeperId, ...otherIds]),
          );
          continue;
        }
        keeperIds.add(keeperId);
        for (const otherId of otherIds) {
          if (withoutImages.get(otherId)?.has(imageId)) continue;
          const kept = keptElsewhere.get(otherId) ?? new Map<string, string>();
          kept.set(imageId, keeperId);
          keptElsewhere.set(otherId, kept);
        }
        const keeper = outlines.find((outline) => outline.id === keeperId);
        if (
          keeper &&
          !(keeper.suggestedImageIds ?? []).includes(imageId) &&
          !reasonsById.has(keeperId) &&
          otherIds.some((id) => reselect.has(id))
        ) {
          addReason(
            keeperId,
            `the textbook image ${imageId} illustrates this slide best among the slides of its unit; show ${imageId} here (visualPlan.mode "image") and write its note from what it shows`,
          );
          reselect.add(keeperId);
        }
      }
    }
    if (reasonsById.size > 0) {
      const { aiCall: replanAiCall } = await resolveSceneContentCall('slide');
      let current = outlines;
      // Keepers first (g5.v8), so a sibling's check already sees the image shown.
      const replanOrder = [...reasonsById.keys()];
      const orderedIds = [
        ...replanOrder.filter((id) => keeperIds.has(id)),
        ...replanOrder.filter((id) => !keeperIds.has(id)),
      ];
      const replannedIds = new Set<string>();
      const replanOne = async (outlineId: string, reasons: readonly string[]) => {
        const index = current.findIndex((outline) => outline.id === outlineId);
        const outline = current[index];
        if (!outline) return;
        // Only the notes are missing (e.g. an administrator chose the images,
        // D-3): the re-plan keeps exactly the selected images and writes their
        // notes. Otherwise it re-chooses among the slide's linked images.
        const selected = outline.suggestedImageIds ?? [];
        const keepSelection = !reselect.has(outlineId) && selected.length > 0;
        const unitIds = new Set(outline.sourceContentUnitIds ?? []);
        let excluded = withoutImages.get(outlineId);
        // g5.v8 (I-4.3): the image's keeper already shows it — or is still to
        // be re-planned to show it (another keeper of the unit went first) —
        // so it is not offered here. A keeper that re-planned without taking it
        // leaves it to the rule below.
        const kept = [...(keptElsewhere.get(outlineId) ?? [])];
        const keptOnKeeper = kept.filter(([id, keeperId]) =>
          current.some(
            (entry) => entry.id === keeperId && (entry.suggestedImageIds ?? []).includes(id),
          ),
        );
        const keptForKeeper = kept.filter(
          ([id, keeperId]) =>
            !keptOnKeeper.some(([shown]) => shown === id) &&
            reasonsById.has(keeperId) &&
            !replannedIds.has(keeperId),
        );
        if (keptOnKeeper.length > 0 || keptForKeeper.length > 0) {
          excluded = new Set([
            ...(excluded ?? []),
            ...keptOnKeeper.map(([id]) => id),
            ...keptForKeeper.map(([id]) => id),
          ]);
        }
        // g5.v8 (I-4.3): an image another slide of the same unit already shows
        // (and keeps) is never offered again, so a re-plan cannot re-add it to
        // every slide of a split unit (lesson 306's check 4028).
        const shownOnUnit = new Map<string, string>();
        if (input.findDuplicateSourceVisuals && !keepSelection) {
          current.forEach((entry, at) => {
            if (at === index || entry.type !== 'slide' || !entry.id) return;
            if (!(entry.sourceContentUnitIds ?? []).some((id) => unitIds.has(id))) return;
            for (const id of entry.suggestedImageIds ?? []) {
              if (
                !withoutImages.get(entry.id)?.has(id) &&
                !keptElsewhere.get(entry.id)?.has(id) &&
                !openImages.has(id) &&
                !shownOnUnit.has(id)
              ) {
                shownOnUnit.set(id, entry.id);
              }
            }
          });
          if (shownOnUnit.size > 0) {
            excluded = new Set([...(excluded ?? []), ...shownOnUnit.keys()]);
          }
        }
        const linkedImages = keepSelection
          ? selected
              .map((id) => (sourceImages ?? []).find((image) => image.id === id))
              .filter((image): image is PdfImage => image !== undefined)
          : sortDocumentImagesForVision(
              (sourceImages ?? []).filter(
                (image) =>
                  !excluded?.has(image.id) &&
                  (image.sourceContentUnitIds ?? []).some((id) => unitIds.has(id)),
              ),
            );
        const replanned = await replanSlideVisuals({
          outline,
          // GTP DG2 (review m2, g5.v16 only): the planner note is read without its tags.
          ...(input.governed && isDevelopmentTeachingModel(input.governed.teachingModel)
            ? { developmentModel: true }
            : {}),
          linkedImages,
          ...(keepSelection ? { requiredImageIds: selected } : {}),
          imageSrc: (image) => sourceImageMapping[image.id] ?? image.src,
          sourceText: buildSceneSourceContext(outline, input.sourceUnits).sourceContextText,
          languageDirective,
          reasons: [
            ...reasons,
            ...keptOnKeeper.map(
              ([id, keptOn]) =>
                `the textbook image ${id} is already shown on ${keptOn}, the slide of this unit it illustrates best; do not show ${id} here: plan a native diagram of this slide's own content (or another listed image)`,
            ),
            ...keptForKeeper.map(
              ([id, keptOn]) =>
                `the textbook image ${id} is kept for ${keptOn}, the slide of this unit it illustrates best; do not show ${id} here: plan a native diagram of this slide's own content (or another listed image)`,
            ),
            ...[...shownOnUnit]
              .filter(
                ([id]) =>
                  !withoutImages.get(outlineId)?.has(id) && !kept.some(([keptId]) => keptId === id),
              )
              .map(
                ([id, keptOn]) =>
                  `the textbook image ${id} is already shown on ${keptOn}, another slide of this unit; do not show ${id} here: plan a native diagram of this slide's own content (or another listed image)`,
              ),
          ],
          check: (candidate) => [
            ...blockingOutlineDiagnostics(
              analyze(current.map((entry, at) => (at === index ? candidate : entry))),
            )
              .filter(
                (diagnostic) =>
                  diagnostic.outlineId === outlineId && VISUAL_REPLAN_CODES.has(diagnostic.code),
              )
              .map((diagnostic) => diagnostic.message),
            ...(candidate.suggestedImageIds ?? [])
              .filter((id) => excluded?.has(id))
              .map(
                (id) =>
                  `the textbook image ${id} belongs to another slide of this unit; do not show it here`,
              ),
          ],
          aiCall: replanAiCall,
        });
        assertRouteAvailable();
        replannedIds.add(outlineId);
        if (replanned.ok) {
          current = current.map((entry, at) => (at === index ? replanned.outline : entry));
          log.info(`Slide "${outline.title}" visual re-planned (${replanned.calls} call(s))`);
        } else {
          log.warn(
            `Slide "${outline.title}" visual re-plan failed: ${replanned.messages.join('; ')}`,
          );
        }
      };
      for (const outlineId of orderedIds) await replanOne(outlineId, reasonsById.get(outlineId)!);
      // g5.v8 (I-4.3): an image nothing could place in advance stays on the
      // slide its notes (written from the image itself) match best; every other
      // slide of the unit that took it is re-planned once more without it.
      if (openImages.size > 0 && input.findDuplicateSourceVisuals) {
        const late = new Map<string, string[]>();
        for (const duplicate of input.findDuplicateSourceVisuals(current, sourceImages ?? [])) {
          if (!openImages.get(duplicate.imageId)?.has(duplicate.outlineId)) continue;
          const excluded = withoutImages.get(duplicate.outlineId) ?? new Set<string>();
          excluded.add(duplicate.imageId);
          withoutImages.set(duplicate.outlineId, excluded);
          reselect.add(duplicate.outlineId);
          late.set(duplicate.outlineId, [
            ...(late.get(duplicate.outlineId) ?? []),
            `the textbook image ${duplicate.imageId} is already shown on ${duplicate.keptOnOutlineId}, the slide of this unit it illustrates best; do not show ${duplicate.imageId} here: plan a native diagram of this slide's own content (or another listed image)`,
          ]);
        }
        for (const [outlineId, reasons] of late) await replanOne(outlineId, reasons);
      }
      const analysis = analyze(current);
      outlines = analysis.outlines;
      outlineRepairs = [...outlineRepairs, ...analysis.repairs];
      outlineBlocking = blockingOutlineDiagnostics(analysis);
    }
  }

  // Module 2 W11: pre-resolve the exact canonical Skill definitions ONCE per
  // run (the `resolvedVisionImages` precedent — bytes settled BEFORE any scene
  // prompt assembly) so the selected Skills govern generated narration,
  // questions, feedback, pacing, and interaction. Only the governed Kafuo path
  // supplies them; the Workbench, editor-regeneration, and scene-actions call
  // sites never pass `resolvedSkills`, so their prompts stay byte-identical.
  // W1: gated on `input.governed` — the marker-only mode — never on Flow
  // presence; the governed context carries the authoritative Flow.
  const resolvedSkills = input.governed
    ? [...resolveFlowSkillPolicies(input.governed.flow).entries()].map(([, definition]) => ({
        skillId: definition.skillId,
        version: definition.version,
        definition: definition.content,
      }))
    : undefined;

  await options.onProgress?.({
    step: 'generating_outlines',
    progress: 30,
    message: `Generated ${outlines.length} scene outlines`,
    scenesGenerated: 0,
    totalScenes: outlines.length,
  });

  // Stage-1 outline gate. Deliberately BEFORE `sink.reserve` below: a run that
  // fails grounding must not cost a Stage reservation, 33 Scene generations, or
  // any media write. Throwing here reaches the caller with nothing to compensate.
  await options.validateOutlines?.(outlines);

  // Admin-correction checkpoint (plan §3.2): still BEFORE any Stage reservation,
  // Scene, media or TTS. A candidate a person can fix pauses the run with
  // everything needed to resume — it is never compensated or failed. A resumed
  // `scenes` checkpoint already passed this point once and is not re-paused here.
  if (correction && !resumeScenes) {
    const appIssues = (await correction.collectOutlineIssues?.(outlines)) ?? [];
    const isIgnored = correction.isIgnoredIssue;
    const open = (issues: OutlineDiagnostic[]) =>
      issues.filter((issue) => {
        if (teacherFigure(issue)) return false;
        if (teacherReview) {
          const entry = issue.outlineId
            ? outlines.find(o => o.id === issue.outlineId)
            : outlines[issue.outlineIndex ?? -1];
          if (allowPartial && entry && sceneTypeFinding(issue, entry)) {
            unsupported.add(entry.id);
            return false;
          }
          if (isQuizDefect(issue, entry)) {
            if (entry) invalidQuizzes.add(entry.id);
            return false;
          }
          const code = planAdvice(issue, outlines, input.teachingFlow);
          const target = entry ?? outlines.find(o => issue.flowIndex !== undefined &&
            o.teachingStage?.flowIndex === issue.flowIndex) ?? outlines[0];
          if (code && target && (target.type === 'quiz' || target.type === 'whiteboard-episode')) {
            const codes = adviceById.get(target.id) ?? new Set<TeacherCode>();
            codes.add(code);
            adviceById.set(target.id, codes);
            return false;
          }
        }
        return !isIgnored?.(issue);
      });
    let blocking = open([...outlineBlocking, ...appIssues]);
    // P1 order (package-planner-issue-resolve-plan-2026-11-22 §3b, owner 22 Nov
    // 2026): 1. the free rule fixes; 2. the book repair, which keeps itself off
    // while a stage or order issue is still open; 3. the plan review layer (P2);
    // 4. pause with what is left.
    if (blocking.length > 0 && correction.autoFixOutlines) {
      const fixed = await correction.autoFixOutlines(outlines, blocking);
      if (fixed) {
        outlines = fixed.outlines;
        blocking = open(fixed.blocking);
      }
    }
    if (blocking.length > 0 && correction.repairOutlines) {
      const repaired = await correction.repairOutlines(outlines, blocking, outlineAiCall);
      if (repaired) {
        outlines = repaired.outlines;
        blocking = open(repaired.blocking);
      }
    }
    if (blocking.length > 0 && correction.reviewPlan) {
      // A stage or order issue keeps the book repair off; when the review clears
      // them, the book gaps it could not place before are planned once more.
      const stageOrOrderOpen = (issues: OutlineDiagnostic[]) =>
        issues.some((issue) => BOOK_REPAIR_BLOCKING_CODES.has(issue.code));
      const hadStageOrOrder = stageOrOrderOpen(blocking);
      const reviewed = await correction.reviewPlan(outlines, blocking, outlineAiCall);
      // A planning route whose both targets failed during the review fails THIS
      // run here (the runner re-rolls it), before any pause or Stage reservation:
      // the review itself never rethrows a failed call.
      assertRouteAvailable();
      if (reviewed) {
        outlines = reviewed.outlines;
        blocking = open(reviewed.blocking);
        if (
          hadStageOrOrder &&
          !stageOrOrderOpen(blocking) &&
          blocking.length > 0 &&
          correction.repairOutlines
        ) {
          const repairedAgain = await correction.repairOutlines(outlines, blocking, outlineAiCall);
          assertRouteAvailable();
          if (repairedAgain) {
            outlines = repairedAgain.outlines;
            blocking = open(repairedAgain.blocking);
          }
        }
      }
    }
    if (blocking.length > 0) {
      log.warn(`Outline candidate paused for admin correction: ${blocking.length} issue(s)`);
      throw new GenerationCorrectionRequiredError({
        phase: 'outline',
        outlines,
        courseTitle: courseTitle ?? null,
        languageDirective,
        diagnostics: blocking,
        repairs: outlineRepairs,
      });
    }
    // Lesson 2-5 (17 Nov 2026): a book example taught only on a check's slides is planned
    // once before that check; one the plan cannot place is logged, never a pause.
    if (correction.refineOutlines) {
      const refined = await correction.refineOutlines(outlines, outlineAiCall);
      if (refined) outlines = refined;
    }
  }
  // Recovery re-enters the planner gates. Save their input before the engine
  // adds practice quizzes and guide keys, but only commit after graph validation.
  if (teacherReview) outlines = outlines.map(omitUnsupportedImages);
  if (whiteboardOnly && input.governed) outlines = outlines.map(classifyBoardOpener);
  if (whiteboardOnly) outlines = preflightHolds(outlines);
  const recoveryPlan =
    whiteboardOnly && recovery
      ? JSON.stringify({ outlines, courseTitle: courseTitle ?? null, languageDirective })
      : undefined;
  if (correction?.finalizeOutlines) {
    outlines = correction.finalizeOutlines(outlines);
    if (whiteboardOnly) outlines = preflightHolds(outlines);
  }
  if (teacherReview && input.reviewQuestionUnitIds?.length) {
    const units = new Set(input.reviewQuestionUnitIds);
    for (const outline of outlines) {
      if (!outline.sourceContentUnitIds?.some(id => units.has(id))) continue;
      const codes = adviceById.get(outline.id) ?? new Set<TeacherCode>();
      codes.add('WB_REVIEW_CHECK');
      adviceById.set(outline.id, codes);
    }
  }
  if (teacherReview && allowPartial) {
    for (const id of unsupportedScenes(outlines, outlineBlocking)) unsupported.add(id);
  }
  let whiteboardGraph: ReturnType<typeof buildEpisodeDependencyGraph> | undefined;
  if (whiteboardOnly) {
    const invalid = blockingOutlineDiagnostics(
      analyzeOutlines(outlines, {
        teachingMode: 'whiteboard',
        sourceImages: sourceImages ?? [],
      }),
    ).find((diagnostic) => diagnostic.code === OUTLINE_EPISODE_SEMANTICS_ERROR &&
      !teacherFigure(diagnostic) && !(diagnostic.outlineId && unsupported.has(diagnostic.outlineId)));
    if (invalid) {
      throw new TeachingPackageError('OUTLINE_SCENE_CONFIG_INVALID', invalid.message, {
        outlineId: invalid.outlineId,
        field: invalid.field,
      });
    }
    whiteboardGraph = buildEpisodeDependencyGraph(outlines);
    if (recoveryPlan) await recovery?.save('plan', recoveryPlan);
    for (const scene of resumeScenes?.scenes ?? []) {
      const planned = outlines.find((entry) => entry.id === scene.outlineId);
      if (
        scene.type === 'slide' ||
        !planned ||
        scene.type !== planned.type ||
        (scene.type === 'whiteboard-episode' &&
          (!isWhiteboardEpisodeContent(scene.content) ||
            scene.content.program.episodeId !== planned.id ||
            scene.content.program.lang !== input.language?.trim()))
      ) {
        throw new TeachingPackageError(
          'OUTLINE_SCENE_CONFIG_INVALID',
          'A kept scene does not match the Whiteboard-Only plan',
          { outlineId: scene.outlineId },
        );
      }
    }
  }
  // g5.v11 (owner, 17 Nov 2026): from here on, the slide images are the source visuals
  // plus the guide's answer drawings the engine just selected on solution outlines. The
  // planner above never saw a drawing; without any, everything below is as before.
  let guideFigures = whiteboardOnly ? [] : (input.guideAnswerFigures ?? []);
  // A lesson without book images never checked its slide model for vision (book images
  // fail the run without it). A drawing never does: without vision it is left out.
  if (guideFigures.length > 0 && !routed && !hasSourceVisuals) {
    const slideStage = 'scene-content:slide' as LlmStage;
    const slideModelInfo = getStageModel(slideStage)
      ? (await resolveModel({ stage: slideStage })).modelInfo
      : modelInfo;
    if (slideModelInfo?.capabilities?.vision !== true) {
      log.warn(
        "The slide model reports no vision capability; the guide's answer drawings are left out",
      );
      guideFigures = [];
    }
  }
  const guideFigureIds = new Set(guideFigures.map((figure) => figure.id));
  const slideImages =
    guideFigures.length > 0 ? [...(sourceImages ?? []), ...guideFigures] : sourceImages;
  const hasSlideImages = (slideImages?.length ?? 0) > 0;
  for (const figure of guideFigures) sourceImageMapping[figure.id] = figure.src;

  // Resolve agents based on agentMode — now AFTER outlines so we can use languageDirective
  let agents: AgentInfo[];
  const agentMode = input.agentMode || 'default';
  if (resumeScenes) {
    // The retained Stage already names its agents; its Scenes were voiced by them.
    agents = agentsFromStage(resumeScenes.stage);
  } else if (agentMode === 'generate') {
    log.info('Generating custom agent profiles via LLM...');
    try {
      const agentProfilesCall = await getAgentProfilesAiCall();
      agents = await generateAgentProfiles(requirement, languageDirective, agentProfilesCall);
      log.info(`Generated ${agents.length} agent profiles`);
    } catch (e) {
      // Not for a routed call whose whole route failed: that fails the run.
      assertRouteAvailable();
      log.warn('Agent profile generation failed, falling back to defaults:', e);
      agents = getDefaultAgents();
    }
  } else {
    agents = getDefaultAgents();
  }

  // Content language + base direction: lesson metadata from the caller,
  // resolved ONCE here. A tag the resolver cannot read yields no direction
  // (never a guess); the language is still recorded.
  const contentLanguage = input.language?.trim() || undefined;
  const textDirection = resolveTextDirection(contentLanguage);

  const { id: stageId, stage } = resumeScenes
    ? { id: resumeScenes.stageId, stage: resumeScenes.stage }
    : await sink.reserve((id) => ({
        id,
        name: courseTitle || outlines[0]?.title || requirement.slice(0, 50),
        description: undefined,
        languageDirective,
        ...(contentLanguage !== undefined ? { language: contentLanguage } : {}),
        ...(textDirection !== undefined ? { textDirection } : {}),
        ...(isSubjectCode(input.subjectCode) ? { subjectCode: input.subjectCode } : {}),
        ...(input.ttsRoute ? { ttsRoute: input.ttsRoute } : {}),
        ...(input.teachingMode ? { teachingMode: input.teachingMode } : {}),
        ...(registerPolicy
          ? {
              speechRegister: {
                policyVersion: registerPolicy.version,
                register: registerPolicy.register,
              },
            }
          : {}),
        videoManifest: buildVideoManifestFromOutlines(outlines),
        style: 'interactive',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        // For LLM-generated agents, embed full configs so the client can
        // hydrate the agent registry without prior IndexedDB data.
        // For default agents, just record IDs — the client already has them.
        ...(agentMode === 'generate'
          ? {
              generatedAgentConfigs: agents.map((a, i) => ({
                id: a.id,
                name: a.name,
                role: a.role,
                persona: a.persona || '',
                avatar: AGENT_DEFAULT_AVATARS[i % AGENT_DEFAULT_AVATARS.length],
                color: AGENT_COLOR_PALETTE[i % AGENT_COLOR_PALETTE.length],
                priority: a.role === 'teacher' ? 10 : a.role === 'assistant' ? 7 : 5,
              })),
            }
          : {
              agentIds: agents.map((a) => a.id),
            }),
      }));

  // Source-visual selection + materialization (plan §4.3.6): selection is the
  // union of the outlines' suggestedImageIds intersected with the normalized
  // source image ids; ONLY the selected images are materialized under the
  // reserved Stage's media directory. A materialization failure of a selected
  // image fails the run (never silently substituted by AI media).
  let sourceServingMapping: Record<string, string> = resumeScenes?.sourceServingMapping ?? {};
  let sourceManifest: SourceVisualManifestEntry[] = resumeScenes?.sourceManifest ?? [];
  // A retained Stage already holds its materialized source visuals.
  if (hasSourceVisuals && options.sourceVisuals && !resumeScenes) {
    const availableIds = new Set(sourceImages!.map((image) => image.id));
    const selectedIds = new Set(
      outlines.flatMap((outline) =>
        outline.type === 'whiteboard-episode' && whiteboardOnly
          ? (outline.sourceFigureIds ?? [])
          : [
              ...(outline.suggestedImageIds ?? []),
              // Planner V3: after the run a bound quiz is proved, and written again, only from
              // the stored pictures of its own items. Absent on every other lesson.
              ...(outline.type === 'quiz' ? (input.checkQuizKeys?.figuresOf?.(outline) ?? []) : []),
            ],
      ),
    );
    const selected = sourceImages!.filter((image) => selectedIds.has(image.id));
    const selectedActual = selected.filter((image) => availableIds.has(image.id));
    if (selectedActual.length > 0) {
      const materialized = await options.sourceVisuals.materialize(stageId, selectedActual);
      if (materialized.failedIds.length > 0 && !teacherReview) {
        throw new SourceVisualProcessingError(
          false,
          `source visual materialization failed for ${materialized.failedIds.length} selected image(s)`,
        );
      }
      sourceServingMapping = Object.fromEntries(Object.entries(materialized.servingMapping)
        .filter(([id]) => !materialized.failedIds.includes(id)));
      sourceManifest = materialized.manifest.filter(f => !materialized.failedIds.includes(f.id));
    }
  }
  if (teacherReview) {
    const served = new Set(sourceManifest.filter(f => sourceServingMapping[f.id] === f.servingPath)
      .map(f => f.id));
    for (const outline of outlines) {
      if (outline.type === 'quiz' && input.checkQuizKeys?.figuresOf?.(outline)
        .some(id => !served.has(id))) invalidQuizzes.add(outline.id);
    }
  }
  if (input.conceptDiagrams?.length && input.materializeConcepts) {
    const units = new Set(
      outlines
        .filter((o) => o.type === 'whiteboard-episode' && o.teachingRole === 'explanation')
        .flatMap((o) => o.sourceContentUnitIds ?? []),
    );
    try {
      const additions = await input.materializeConcepts(stageId, units);
      // Keep these out of the image mapping offered to the model.
      sourceManifest = [
        ...sourceManifest,
        ...additions.filter((a) => !sourceManifest.some((b) => b.id === a.id)),
      ];
    } catch {
      log.warn('Instructional diagrams unavailable for the affected boards');
    }
  }
  // The selected answer drawings (owner, 17 Nov 2026) are stored beside them, on a resumed
  // Stage too when it does not hold one yet. FAIL-SOFT: a drawing that cannot be stored is
  // never assigned (below), and the lesson goes on without it.
  if (guideFigures.length > 0 && options.sourceVisuals) {
    const selectedIds = new Set(outlines.flatMap((outline) => outline.suggestedImageIds ?? []));
    const selected = guideFigures.filter(
      (figure) => selectedIds.has(figure.id) && !sourceServingMapping[figure.id],
    );
    if (selected.length > 0) {
      try {
        const materialized = await options.sourceVisuals.materialize(stageId, selected);
        const failed = new Set(materialized.failedIds);
        sourceServingMapping = {
          ...sourceServingMapping,
          ...Object.fromEntries(
            Object.entries(materialized.servingMapping).filter(([id]) => !failed.has(id)),
          ),
        };
        sourceManifest = [
          ...sourceManifest,
          ...materialized.manifest.filter((entry) => !failed.has(entry.id)),
        ];
      } catch (error) {
        log.warn(
          `The guide's answer drawing(s) ${selected.map((figure) => figure.id).join(', ')} could not be stored; left out:`,
          error instanceof Error ? error.name : 'error',
        );
      }
    }
  }

  // The reservation above claims the id; everything below owns it. If
  // generation throws before `persistClassroom` succeeds, release the
  // placeholder so a failed run does not burn the id or leave an unreadable
  // file behind. `persisted` is the completion marker.
  let persisted: Awaited<ReturnType<ClassroomPersistenceSink['persist']>> | undefined;
  try {
    const store = createInMemoryStore(stage);
    const api = createStageAPI(store);

    log.info('Stage 2: Generating scene content and actions...');
    let generatedScenes = 0;
    const sceneScientificReports = new Map<string, ScientificIssueReportInput[]>();
    // Read private evidence before scheduling. Only the book question and its
    // verified local media may cross into a Scene, including on correction/resume.
    const practice = new Map<
      string,
      {
        questions: import('@/lib/types/stage').QuizQuestion[];
        printed: import('@/lib/types/stage').QuizQuestion[];
        media: string[][];
      }
    >();
    const unresolvedPractice = new Set<string>();
    if (input.bookPractice) {
      const { attemptMediaFor } = await import('./teaching-package/math-attempt-figures');
      for (const outline of outlines) {
        if (unsupported.has(outline.id) || invalidQuizzes.has(outline.id)) continue;
        const source = input.bookPractice(outline);
        if (!source) continue;
        const media =
          input.mathAttemptMedia &&
          attemptMediaFor(
            outline,
            source.questions,
            input.mathAttemptMedia,
            sourceManifest,
            stageId,
            source.items,
          );
        if (source.unresolved.length || !source.questions.length || !media) {
          if (teacherReview && outline.type === 'quiz') invalidQuizzes.add(outline.id);
          else unresolvedPractice.add(outline.id);
          log.warn('WB_SOURCE_REVIEW', {
            outlineId: outline.id,
            positions: source.unresolved,
            reason: media ? 'source' : 'figure',
          });
          continue;
        }
        if (source.undrawn.length)
          log.warn('WB_SOURCE_REVIEW', {
            outlineId: outline.id,
            positions: source.undrawn,
            reason: 'formula',
          });
        if (source.undrawn.length && teacherReview)
          adviceById.set(
            outline.id,
            (adviceById.get(outline.id) ?? new Set<TeacherCode>()).add('WB_REVIEW_CHECK'),
          );
        practice.set(outline.id, { questions: source.questions, printed: source.printed, media });
      }
    }
    if (recovery) {
      outlines.forEach((outline, index) => {
        if (
          outline.type === 'quiz' &&
          !practice.has(outline.id) &&
          !unresolvedPractice.has(outline.id) && !invalidQuizzes.has(outline.id)
        )
          quizRecovery.set(plannedSceneIdOf(index), sceneRecovery(recovery, index, stageId));
      });
    }
    // Resolve the persistent board only as each episode commits in authored order.
    const whiteboardWriterBoard = new Map<string, WhiteboardWriterBoardObject>();
    const whiteboardPriorContents: WhiteboardEpisodeContent[] = [];
    // GTP DG4-L2: the g5.v16 board guard's findings per outline id (the last call wins):
    // what it removed (`codes`) and the evidence of every correction and removal (`details`).
    const boardGuardFindings = new Map<string, BoardGuardFindingsInput>();
    let previousSpeeches: string[] = [];
    // Experiment (owner, 1 Dec 2026, conceptual-teaching audit RC3): the pages this run has
    // actually generated so far, for the narration of later pages (actions are serial).
    const taughtSoFar: TaughtPageNote[] = [];

    // Reuse retained scenes and their audio. A saved board may need placement
    // against a missing predecessor that only becomes available on this run.
    const regenerate = new Set(resumeScenes?.regenerateOutlineIds ?? []);
    const retainedByOutline = new Map<string, Scene>();
    for (const scene of resumeScenes?.scenes ?? []) {
      if (scene.outlineId && !regenerate.has(scene.outlineId)) {
        const original = practice.get(scene.outlineId);
        if (original) {
          // Never restore a legacy generated question, key, narration or stale figure.
          const { matchesBookQuestion } = await import('./teaching-package/math-attempt-questions');
          const speech = scene.actions?.[0];
          if (
            scene.content.type !== 'quiz' ||
            scene.content.questions.length !== original.questions.length ||
            scene.content.questions.some(
              (q, i) =>
                !matchesBookQuestion(
                  q,
                  [original.questions[i]!, original.printed[i]!],
                  original.media[i]!,
                ),
            ) ||
            scene.actions?.length !== 1 ||
            speech?.type !== 'speech' ||
            speech.text !== bankQuizActions(input.language, input.subjectCode)[0]?.text
          )
            continue;
        }
        retainedByOutline.set(scene.outlineId, scene);
      }
    }
    // g5.v11 (re-review finding 6): an attempt and the solution slides it keys are one
    // unit. A kept attempt whose solution slide is generated (and settled) again is
    // generated again with it, so it never keeps asking a question that slide left out,
    // nor keeps a key that slide was settled without. Never set on any other run.
    if (input.guideAnswerGuard && resumeScenes) {
      for (const outline of outlines) {
        // Direct book turns carry no generated keys to settle or discard.
        if (practice.has(outline.id) || !retainedByOutline.has(outline.id)) continue;
        const solutions = input.guideAnswerGuard.solutionsOf(outline.id);
        if (solutions.some((id) => !retainedByOutline.has(id))) {
          retainedByOutline.delete(outline.id);
        }
      }
    }
    if (whiteboardOnly && retainedByOutline.size) {
      // Measurements are process-local. Batch the saved ink before starting writers.
      await measureSavedBoards(
        [...retainedByOutline].flatMap(([outlineId, scene]) =>
          scene.type === 'whiteboard-episode' ? [{ outlineId, content: scene.content }] : [],
        ),
      );
    }
    const retainedSceneIds = new Set<string>();
    // g5.v12 (A-32): a check quiz an earlier pass of this run dropped after its one
    // regeneration keeps its empty position on a `scenes` resume (never paid for again)
    // unless it is listed again. No other outline carries a drop marker into this pass.
    const keptCheckQuizDrops = new Set<string>();
    // A missing guide key can be covered by a new, independently solved
    // textbook check. Never override an existing key, an attempt or a bank quiz.
    const canDeriveCheck = (outline: SceneOutline) =>
      whiteboardOnly &&
      isMathLessonBudgetRun &&
      !!input.bookGroundedQuestions &&
      !input.bankCheckQuizzes &&
      isBankedCheckQuiz(outline) &&
      (input.checkQuizKeys?.mayDerive?.(outline) ?? true) &&
      outline.quizConfig?.questionCount === 1 &&
      input.sourceUnits?.some(
        (unit) =>
          unit.text.trim() && outline.sourceContentUnitIds?.map(String).includes(String(unit.id)),
      );
    if (outlines.some((outline) => outline.checkQuizDropped)) {
      outlines = outlines.map((outline) => {
        if (!outline.checkQuizDropped) return outline;
        if (
          resumeScenes &&
          !regenerate.has(outline.id) &&
          !retainedByOutline.has(outline.id) &&
          !(canDeriveCheck(outline) && input.checkQuizKeys?.referencesOf(outline)?.length === 0)
        ) {
          keptCheckQuizDrops.add(outline.id);
          return outline;
        }
        const { checkQuizDropped: _stale, ...rest } = outline;
        return rest;
      });
    }
    // g5.v12 (fact coverage F-W4): the same for a check quiz's units left untested
    // (QUIZ_UNIT_NOT_TESTED): a record kept with its retained Scene, dropped otherwise.
    if (outlines.some((outline) => outline.checkQuizUntested)) {
      outlines = outlines.map((outline) => {
        if (!outline.checkQuizUntested) return outline;
        if (resumeScenes && !regenerate.has(outline.id) && retainedByOutline.has(outline.id)) {
          return outline;
        }
        const { checkQuizUntested: _stale, ...rest } = outline;
        return rest;
      });
    }
    // g5.v12 (fact coverage, the written slide): the same for the facts a slide's canvas
    // still left out after its one regeneration.
    if (outlines.some((outline) => outline.writtenFactsDropped)) {
      outlines = outlines.map((outline) => {
        if (!outline.writtenFactsDropped) return outline;
        if (resumeScenes && !regenerate.has(outline.id) && retainedByOutline.has(outline.id)) {
          return outline;
        }
        const { writtenFactsDropped: _stale, ...rest } = outline;
        return rest;
      });
    }

    // Pre-pass, before ANY content spend (the prefetch below starts calls at once):
    // a caller-prohibited widget (Kafuo Release 1 defers games) is refused, and on a
    // governed run each Scene's exact Flow entry is resolved fail-closed (W1,
    // TAE-RQ-009) — exactly the two refusals the loop used to make per Scene first.
    const prepared = outlines.map((outline, index) => {
      if (unsupported.has(outline.id) || invalidQuizzes.has(outline.id)) return null;
      if (retainedByOutline.has(outline.id) || keptCheckQuizDrops.has(outline.id)) return null;
      const safeOutline = applyOutlineFallbacks(outline, true, {
        allowProceduralSkill: vocationalActive,
      });
      if (isProhibitedWidgetOutline(safeOutline, input.prohibitedWidgetTypes)) {
        throw new TeachingPackageError(
          'GAME_GENERATION_DEFERRED',
          `scene ${index + 1} (${JSON.stringify(safeOutline.title)}) would generate a "${interactiveWidgetTypeOf(safeOutline)}" widget, which this generation may not create (Kafuo Release 1 defers learning games)`,
          {
            outlineId: safeOutline.id,
            teachingStage: safeOutline.teachingStage,
            widgetType: interactiveWidgetTypeOf(safeOutline),
          },
        );
      }
      return {
        safeOutline,
        flowContext: resolveGovernedSceneFlowContext(input.governed, safeOutline),
      };
    });

    // Set when the loop exits (normally or by throwing) or a Scene's content rejects.
    let contentStopped = false;
    // C5.6: set when a pooled narration fails, as `contentStopped` is for a content call:
    // no further narration or Scene starts, and the loop throws that error in plan order.
    let narrationStopped = false;
    let narrationFailure: unknown;
    // C5.6: narrations and content run ahead of the commits, so a progress event never
    // moves the bar backwards (on a serial run every value is the one it was).
    let progressHighWater = 0;
    const bumpProgress = (progress: number): number => {
      progressHighWater = Math.max(progressHighWater, progress);
      return progressHighWater;
    };

    // One Scene's content, with no dependency on any other Scene: each content call
    // reads only its own outline and the run's fixed inputs. That is what makes the
    // prefetch safe — actions, which read `previousSpeeches`, stay in the serial loop.
    const produceSceneContent = async (index: number, safeOutline: SceneOutline) => {
      const contentRefusals: TeachingModelUnavailableError[] = [];
      // 3 Oct 2026: while ONE governed slide/quiz is generated, a non-retryable
      // refusal is that Scene's problem (see `sceneRefusalScope`).
      const governedScope = input.governed && isReviewerRegenerable(safeOutline.type);
      const reportContentRetry = async (event: {
        attempt: number;
        maxAttempts: number;
        reason: string;
      }) => {
        const nextAttempt = Math.min(event.attempt + 1, event.maxAttempts);
        const message = `Retrying scene ${index + 1}/${outlines.length} content (${nextAttempt}/${event.maxAttempts}): ${safeOutline.title}`;
        log.warn(`${message} — ${event.reason}`);
        // A prefetched Scene runs ahead of the loop, so the bar follows the Scenes the
        // loop has finished (never this Scene's own position, which would move it
        // backwards), and nothing is reported once the run has stopped.
        if (contentStopped) return;
        await options.onProgress?.({
          step: 'generating_scenes',
          progress: bumpProgress(
            Math.max(30 + Math.floor((generatedScenes / Math.max(outlines.length, 1)) * 60), 31),
          ),
          message,
          scenesGenerated: generatedScenes,
          totalScenes: outlines.length,
        });
      };
      const run = async () => {
        // Resolve this scene's content model lazily, per outline type. The package
        // gets the provider-bound AICallFn and the app injects its agentic PBL loop
        // as the classified fallback, preserving single-call → loop routing.
        // W6: a bank check quiz needs no content model and no narration model.
        const book = practice.get(safeOutline.id);
        const bankQuiz =
          !book && Boolean(input.bankCheckQuizzes) && isBankCheckQuizOutline(safeOutline);
        // g5.v12 (QZ-2, Q-AK): a check quiz the question bank imports is written from its
        // references and its keys are checked by code; none → no model call at all.
        const keyReferences =
          !book && !bankQuiz && input.checkQuizKeys
            ? input.checkQuizKeys.referencesOf(safeOutline)
            : null;
        const sceneSourceUnits =
          (keyReferences && input.checkQuizKeys?.sourceUnitsOf?.(safeOutline)) || input.sourceUnits;
        const ownFigures = keyReferences ? input.checkQuizKeys?.figuresOf?.(safeOutline) : null;
        const mathQuiz =
          whiteboardOnly &&
          isMathLessonBudgetRun &&
          safeOutline.type === 'quiz' &&
          input.bookGroundedQuestions &&
          sceneSourceUnits?.length &&
          !book &&
          !bankQuiz
            ? quizEvidence(
                sceneSourceUnits,
                [
                  ...(safeOutline.sourceContentUnitIds ?? []),
                  ...(keyReferences ?? []).map((ref) => String(ref.item.contentUnitId)),
                ],
                ownFigures
                  ? (sourceImages ?? []).filter(({ id }) => ownFigures.includes(id))
                  : (sourceImages ?? []),
                MAX_VISION_IMAGES,
                isAttemptOutline(safeOutline) ? safeOutline.keyPoints : [],
              )
            : undefined;
        const derived = keyReferences?.length === 0 && mathQuiz && canDeriveCheck(safeOutline);
        // Planner V3: a question on a book item is the book's own, from the moment it is written,
        // so every check below reads what the learner will read.
        const bookIdentityOf = keyReferences?.length
          ? input.checkQuizKeys?.identityOf?.(safeOutline)
          : undefined;
        const withBookText = (written: Awaited<ReturnType<typeof generateSceneContent>>) =>
          bookIdentityOf && written && 'questions' in written
            ? {
                ...written,
                questions: withBookQuestions(written.questions, keyReferences!, bookIdentityOf),
              }
            : written;
        const keyDirective = keyReferences?.length
          ? [
              referenceDirective(keyReferences),
              bookIdentityOf ? bookQuestionDirective(keyReferences) : null,
            ]
              .filter(Boolean)
              .join('\n')
          : derived
            ? unkeyedCheckDirective
            : undefined;
        // One question per reference, single-answer, so every key can be checked. With
        // printed facts among the references, never fewer questions than references
        // (`keyedQuestionCount`): each unit of the lesson part gets its question.
        const keyedOutline: SceneOutline =
          (keyReferences?.length || derived) && safeOutline.type === 'quiz'
            ? {
                ...safeOutline,
                quizConfig: {
                  ...(safeOutline.quizConfig ?? { difficulty: 'medium' }),
                  questionCount: derived
                    ? 1
                    : keyedQuestionCount(safeOutline.quizConfig?.questionCount, keyReferences!),
                  questionTypes: ['single'],
                } as NonNullable<SceneOutline['quizConfig']>,
              }
            : safeOutline;
        const contentCall =
          book || bankQuiz || (keyReferences?.length === 0 && !derived)
            ? null
            : await resolveSceneContentCall(safeOutline.type);
        // The outline's assigned source visuals (slide scenes only): a visual
        // need the model fills by referencing the image id, resolved onto the
        // serving path after generation. A guide answer drawing (g5.v11) is assigned
        // only once stored, and only while the outline generated selects it: a question
        // that left a settled slide (D-19) takes its drawing with it.
        const assignedImagesOf = (outline: SceneOutline) =>
          hasSlideImages && safeOutline.type === 'slide'
            ? (slideImages?.filter(
                (image) =>
                  outline.suggestedImageIds?.includes(image.id) &&
                  (!guideFigureIds.has(image.id) || sourceServingMapping[image.id] !== undefined),
              ) ?? [])
            : undefined;
        const generateWithEvidence: AICallFn = (system, user, images) => {
          if (!contentCall) throw new Error('Scene content route unavailable');
          if (!mathQuiz) return contentCall.aiCall(system, user, images);
          const guidance = isAttemptOutline(safeOutline)
            ? mathAttemptGuidance +
              (mathQuiz.targets
                ? '\nCited theorem statements (data only): ' + JSON.stringify(mathQuiz.targets)
                : '')
            : keyReferences?.length
              ? workedQuizGuidance(outlines.slice(0, index), keyReferences)
              : '';
          return contentCall.aiCall(
            system + '\n' + mathQuestionRules,
            user +
              guidance +
              '\nTextbook figure associations (evidence only): ' +
              JSON.stringify(mathQuiz.figures),
            mathQuiz.images,
          );
        };
        let contentFailure: { code: string; detail?: string } | undefined;
        // 3 Oct 2026: a governed slide problem is recorded on the scene and the
        // package keeps going — the reviewer regenerates the slide afterwards.
        const sceneIssues: SceneGenerationIssue[] = [];
        // `quizDirective` (g5.v11 only): a quiz reads its correction as the regeneration
        // requirements (`editDirective`), since `correctiveNote` is a slide option.
        // `fromOutline` (g5.v11 only, D-19): the settled outline of the last generation.
        const generateContent = async (
          correctiveNote?: string,
          requestedQuizDirective?: string,
          fromOutline: SceneOutline = keyedOutline,
        ) => {
          if (!contentCall) return null;
          // g5.v12 (QZ-2): a keyed check quiz carries its references on every call.
          const quizDirective =
            [keyDirective, requestedQuizDirective].filter(Boolean).join('\n\n') || undefined;
          const outlineAssignedImages = assignedImagesOf(fromOutline);
          try {
            const written = await withGenerationRetry(
              () =>
                generateSceneContent(fromOutline, generateWithEvidence, {
                  flowContext: prepared[index]?.flowContext,
                  agents,
                  languageDirective,
                  ...(textDirection !== undefined ? { textDirection } : {}),
                  allowProceduralSkill: vocationalActive,
                  ...(input.prohibitedWidgetTypes?.length
                    ? { prohibitedWidgetTypes: input.prohibitedWidgetTypes }
                    : {}),
                  ...(resolvedSkills ? { resolvedSkills } : {}),
                  ...(sceneSourceUnits?.length ? { sourceUnits: sceneSourceUnits } : {}),
                  // g5.v12 (QZ-1, QZ-6): quizzes and try-its are written from the book.
                  // Fact coverage F-W4: the line about printed facts is for a keyed check
                  // quiz only (never an attempt quiz, whose keys the guide checks).
                  ...(sceneSourceUnits?.length && input.bookGroundedQuestions
                    ? {
                        bookGroundedQuestions: keyReferences?.length
                          ? { ...input.bookGroundedQuestions, printedFacts: true }
                          : input.bookGroundedQuestions,
                      }
                    : {}),
                  ...(sacredPrompt ? { sacredText: sacredPrompt } : {}),
                  ...(input.visibleWorkingSteps ? { visibleWorkingSteps: true } : {}),
                  ...(input.learnerFirst ? { learnerFirst: true } : {}),
                  ...(bookPartOpener ? { bookPartOpener: true } : {}),
                  ...(outlineAssignedImages && outlineAssignedImages.length > 0
                    ? {
                        assignedImages: outlineAssignedImages,
                        imageMapping: sourceServingMapping,
                        visionEnabled: true,
                        resolvedVisionImages: outlineAssignedImages.map((image) => ({
                          id: image.id,
                          src: sourceImageMapping[image.id] ?? image.src,
                          width: image.width,
                          height: image.height,
                        })),
                      }
                    : {}),
                  ...(safeOutline.type === 'pbl'
                    ? {
                        pblLoopFallback: (input) =>
                          generatePBLV2Project(
                            input,
                            contentCall.model,
                            callLLM,
                            { logger: log },
                            contentCall.thinking,
                          ),
                      }
                    : {}),
                  ...(correctiveNote ? { correctiveNote } : {}),
                  ...(quizDirective ? { editDirective: quizDirective } : {}),
                  ...(input.governed
                    ? { onVisualIssue: (issue) => void sceneIssues.push(issue) }
                    : {}),
                  logger: log,
                  onFailure: (failure) => {
                    contentFailure = failure;
                  },
                }),
              {
                label: `scene ${index + 1}/${outlines.length} content`,
                // Governed package generation is intentionally single-shot per
                // scene. A rejected result must surface immediately instead of
                // silently multiplying model cost.
                ...(input.governed ? { maxRetries: 0 } : {}),
                // A null from a routed call whose route failed is not re-rolled
                // per call (plan §7.4): the run fails at the checkpoint below.
                shouldRetryResult: (result) => result === null && routeFailure === null,
                onRetry: (event) => reportContentRetry(event),
              },
            );
            return withBookText(written);
          } catch (error) {
            assertRouteAvailable();
            if (
              governedScope &&
              error instanceof TeachingModelUnavailableError &&
              !error.retryable
            ) {
              // Recorded on the scene below; the run continues.
              contentFailure = { code: 'model-refused', detail: error.message };
              return null;
            }
            return containPBLGenerationError(error, safeOutline.title);
          }
        };
        let content = book
          ? { questions: book.questions }
          : bankQuiz
            ? bankQuizContent()
            : await generateContent();
        assertRouteAvailable();
        // Governed runs stay single-shot per scene, with ONE exception: an answer
        // that could not even be parsed (`invalid-model-output`) is re-asked once,
        // for THIS scene only and with a correction — one extra call instead of
        // losing every Scene already generated for the package.
        if (
          !content &&
          input.governed &&
          contentFailure?.code === 'invalid-model-output' &&
          routeFailure === null
        ) {
          log.warn(
            `Scene ${index + 1}/${outlines.length} content was not usable JSON; re-asking once: ${safeOutline.title}`,
          );
          await reportContentRetry({ attempt: 1, maxAttempts: 2, reason: 'invalid-model-output' });
          contentFailure = undefined;
          content = await generateContent(INVALID_SCENE_OUTPUT_CORRECTION);
          assertRouteAvailable();
        }
        // Never substitute the semantic review for the independent guide-key gates.
        const fingerprint = (questions: unknown) =>
          JSON.stringify(questions, (key, value) => (key === 'reference' ? undefined : value));
        let auditedQuestions: string | undefined;
        let quizProblems: string[] = [];
        if (mathQuiz && contentCall && content && 'questions' in content) {
          quizProblems = await auditMathQuiz(content.questions, mathQuiz, contentCall.aiCall);
          assertRouteAvailable();
          auditedQuestions = fingerprint(content.questions);
          if (quizProblems.length && !quizProblems.includes('unverified')) {
            const corrected = await generateContent(
              undefined,
              'Repair these mathematical defects: ' + quizProblems.join(', '),
            );
            assertRouteAvailable();
            if (corrected && 'questions' in corrected) content = corrected;
          }
        }
        // g5.v12 (QZ-2, Q-AK): every key of a check quiz is checked against its approved
        // answer. One regeneration names the answers; what is still unverified is dropped.
        // No reference, no question left, or no usable answer at all: the quiz is DROPPED
        // as a Scene (decision A-32) — never a placeholder, never an unverified key.
        // g5.v12 (fact coverage F-W4): a unit of the quiz's lesson part whose printed facts
        // no verified question tests (QUIZ_UNIT_NOT_TESTED) gets its facts named in that one
        // regeneration; what is still untested is recorded on the plan entry, never a gate.
        let checkQuizDropped: string | undefined;
        let checkQuizUntested: string[] | undefined;
        if (keyReferences) {
          const unverified = (reason: string) => {
            checkQuizDropped = reason;
            contentFailure = { code: 'unverified-answer-key', detail: reason };
            log.warn(
              `Scene ${index + 1}/${outlines.length} check quiz has no verified answer key (${reason}); it is dropped: ${safeOutline.title}`,
            );
            return null;
          };
          const conceptOnly = input.checkQuizKeys?.asksConcept;
          if (
            derived &&
            conceptOnly &&
            content &&
            'questions' in content &&
            !content.questions.every((question) => conceptOnly(safeOutline, question))
          ) {
            // Planner V3: an answer can be right about something the lesson never taught, so
            // this is judged before the independent solution is paid for.
            content = unverified('the question leaves the passages it was authorized on');
          } else if (derived && mathQuiz && contentCall) {
            // Bind both checks to the final candidate, including a repaired quiz.
            if (
              content &&
              'questions' in content &&
              auditedQuestions !== fingerprint(content.questions)
            ) {
              quizProblems = await auditMathQuiz(content.questions, mathQuiz, contentCall.aiCall);
              assertRouteAvailable();
              auditedQuestions = fingerprint(content.questions);
            }
            if (
              !content ||
              !('questions' in content) ||
              quizProblems.length ||
              !(await solveUnkeyedCheck(content.questions, mathQuiz, contentCall.aiCall))
            ) {
              assertRouteAvailable();
              content = unverified('independent mathematics verification failed');
            } else {
              assertRouteAvailable();
              sceneIssues.push({
                code: DERIVED_KEY_REVIEW,
                message:
                  'سؤال جديد من محتوى الدرس. وافق الحل المستقل الإجابة المقترحة. راجع السؤال ومفتاحه قبل الاعتماد.',
              });
            }
          } else if (keyReferences.length === 0) {
            content = unverified('no approved answer for the book items it tests');
          } else if (content && 'questions' in content) {
            // GTP DG5 T2 (D-2): g5.v16 checks a typed question's key against the approved
            // answer; every other version keeps today's rule (it cannot be checked).
            const keyVerification = {
              typedAnswers: isDevelopmentTeachingModel(input.governed?.teachingModel),
              ...(input.checkQuizKeys?.identityOf
                ? {
                    identityOf: input.checkQuizKeys.identityOf(safeOutline),
                    // Only where the independent mathematics check reads the quiz (below).
                    deliverUnproven: !!(mathQuiz && contentCall),
                  }
                : {}),
            };
            let checked = verifyCheckQuizKeys(content.questions, keyReferences, keyVerification);
            let untested = quizUnitsNotTested(checked, keyReferences);
            if ((checked.failed.length > 0 || untested.length > 0) && routeFailure === null) {
              log.warn(
                `Scene ${index + 1}/${outlines.length} check quiz: ${checked.failed.length} key(s) not verified, ${untested.length} unit(s) with no question on their facts; regenerating once: ${safeOutline.title}`,
              );
              const again = await generateContent(
                undefined,
                keyCorrection(
                  checked.failed,
                  keyReferences,
                  keyReferences.filter(
                    (reference) =>
                      reference.fact !== undefined &&
                      untested.includes(String(reference.item.contentUnitId)),
                  ),
                ),
              );
              assertRouteAvailable();
              if (again && 'questions' in again) {
                const second = verifyCheckQuizKeys(again.questions, keyReferences, keyVerification);
                // Reuse the existing final audit only when it would already run.
                const preferred =
                  second.verified.length >= checked.verified.length ? second : checked;
                const combined =
                  mathQuiz &&
                  contentCall &&
                  preferred.verified.length &&
                  auditedQuestions !== fingerprint(preferred.verified)
                    ? completeVerifiedQuiz(checked, second, keyReferences, keyVerification)
                    : undefined;
                if (combined || preferred === second) {
                  checked = combined ?? second;
                  content = again;
                  untested = quizUnitsNotTested(checked, keyReferences);
                }
              }
            }
            if (checked.verified.length === 0) {
              content = unverified('no question kept a key that matches its approved answer');
            } else {
              if (checked.failed.length > 0) {
                log.warn(
                  `Scene ${index + 1}/${outlines.length} check quiz: ${checked.failed.length} unverified question(s) dropped (${checked.failed
                    .map((entry) => entry.reason)
                    .join('; ')}): ${safeOutline.title}`,
                );
              }
              if (untested.length > 0) {
                log.warn(
                  `Scene ${index + 1}/${outlines.length} check quiz tests no printed fact of ${untested.length} unit(s) of its lesson part (QUIZ_UNIT_NOT_TESTED, recorded): ${untested.join(', ')}`,
                );
                checkQuizUntested = untested;
              }
              let kept = checked.verified;
              if (input.checkQuizKeys?.identityOf) {
                // Planner V3: in the order of the binding, whatever order the model wrote them.
                const place = new Map(keyReferences.map(({ tag }, at) => [tag, at]));
                const tags = checked.verifiedTags;
                kept = checked.verified
                  .map((question, at) => ({ question, at: place.get(tags[at]!) ?? at }))
                  .sort((a, b) => a.at - b.at)
                  .map(({ question }) => question);
                // The same questions in another order were audited already.
                if (auditedQuestions === fingerprint(checked.verified))
                  auditedQuestions = fingerprint(kept);
              }
              content = { ...content, questions: kept };
              // Planner V3: a question on a printed fact that nobody proved to ask it, though
              // its key is the fact. The check every mathematics quiz gets anyway has to agree
              // first (it is not asked twice: the same questions are never audited again), and
              // a person then reads it.
              if (checked.unprovenTags?.length && mathQuiz && contentCall) {
                if (auditedQuestions !== fingerprint(kept)) {
                  quizProblems = await auditMathQuiz(kept, mathQuiz, contentCall.aiCall);
                  assertRouteAvailable();
                  auditedQuestions = fingerprint(kept);
                }
                if (quizProblems.length > 0)
                  content = unverified(
                    'a question is not proved to ask its printed fact, and the independent check does not agree with it',
                  );
                else
                  sceneIssues.push({
                    code: DERIVED_KEY_REVIEW,
                    message:
                      'سؤال على معلومة مطبوعة بصياغة لم تتأكد مطابقتها لنص الكتاب. لم يجد الفحص المستقل خطأ فيه. راجع السؤال ومفتاحه قبل الاعتماد.',
                  });
              }
            }
          } else if (!content) {
            // No usable answer even after the one re-ask: nothing a key could be read from.
            content = unverified(`no usable quiz answer (${contentFailure?.code ?? 'no content'})`);
          }
        }
        // g5.v12 (fact coverage F-W2, the written slide; A4): a teaching slide whose canvas
        // dropped facts its plan named is written ONCE more, right here, with the book's own
        // sentences as the correction -- before its narration, which is written from the new
        // canvas. What the new canvas still leaves out is recorded on the plan entry: never a
        // gate (the package review checks the written slides again).
        const droppedByWriter = (written: unknown): FactGap[] =>
          factsDroppedByWriter(
            safeOutline,
            {
              id: safeOutline.id,
              outlineId: safeOutline.id,
              title: safeOutline.title,
              sourceContentUnitIds: safeOutline.sourceContentUnitIds,
              content: {
                type: 'slide',
                contentRole: safeOutline.contentRole,
                elements: (written as { elements?: unknown } | null)?.elements,
              },
            },
            input.writtenFactUnits!,
          );
        let writtenFactsDropped: Array<{ unitId: string; fact: string }> | undefined;
        let factsDirective: string | undefined;
        if (input.writtenFactUnits && content && routeFailure === null) {
          const dropped = droppedByWriter(content);
          if (dropped.length > 0) {
            log.warn(
              `Scene ${index + 1}/${outlines.length}: ${dropped.length} printed fact(s) its plan named and its canvas dropped (units ${[...new Set(dropped.map((gap) => gap.unitId))].join(', ')}); regenerating once: ${safeOutline.title}`,
            );
            factsDirective = writtenFactsDirective(dropped);
            const again = await generateContent(factsDirective);
            assertRouteAvailable();
            // A route that failed, or an unusable answer, keeps the first canvas.
            if (again && 'elements' in again) content = again;
          }
        }
        // g5.v11 (teacher-guide plan §8.3–8.5): the approved answers are checked by
        // code. A finding regenerates THIS scene once, with a correction naming only the
        // correct final answers; what is still wrong is settled by D-19 (an attempt
        // question removed; an exercise left out of its slide; a check item generated
        // once more without its guide answer) — never a slide dropped, never a person.
        let guideOutline: SceneOutline | undefined;
        const guard = input.guideAnswerGuard;
        if (!book && content && guard?.planOf(safeOutline.id)) {
          const checked = await guardedSceneContent(
            guard,
            safeOutline,
            content,
            async (fromOutline, correction) => {
              const generated =
                fromOutline.type === 'quiz'
                  ? await generateContent(undefined, correction, fromOutline)
                  : // The facts the canvas had dropped stay in the correction, so this
                    // regeneration does not drop them again.
                    await generateContent(
                      [correction, factsDirective].filter(Boolean).join('\n\n'),
                      undefined,
                      fromOutline,
                    );
              assertRouteAvailable();
              return generated;
            },
            {
              onFinding: (findings) =>
                log.warn(
                  `Scene ${index + 1}/${outlines.length} disagrees with its checked answers (${[
                    ...new Set(findings.map((finding) => finding.code)),
                  ].join(', ')}); regenerating once: ${safeOutline.title}`,
                ),
            },
          );
          content = checked.content;
          if (checked.outline !== safeOutline) guideOutline = checked.outline;
          // Re-review finding 5c: a slide still stating a checked answer before the
          // learner's try is kept (D-19) and marked, so the reviewer's fix loop sees it.
          if (checked.leaks.length > 0) sceneIssues.push(guideLeakIssue(checked.leaks));
        }
        if (mathQuiz && contentCall && content && 'questions' in content) {
          if (auditedQuestions !== fingerprint(content.questions)) {
            quizProblems = await auditMathQuiz(content.questions, mathQuiz, contentCall.aiCall);
            assertRouteAvailable();
            auditedQuestions = fingerprint(content.questions);
          }
          if (quizProblems.length)
            sceneIssues.push({
              code: 'QUIZ_MATH_REVIEW_REQUIRED',
              message: 'Verify question evidence and reasoning: ' + quizProblems.join(', '),
            });
        }
        if (factsDirective) {
          const left = droppedByWriter(content);
          if (left.length > 0) {
            // Units only: a fact is lesson text and is never logged.
            log.warn(
              `Scene ${index + 1}/${outlines.length}: ${left.length} printed fact(s) its canvas still leaves out after the one regeneration (recorded, never a gate): units ${[...new Set(left.map((gap) => gap.unitId))].join(', ')}`,
            );
            writtenFactsDropped = left.map((gap) => ({ unitId: gap.unitId, fact: gap.fact.text }));
          }
        }
        // Experiment C5.11 (owner, 2 Dec 2026): after every content step and before the
        // narration (which then reads the final canvas), the slide's formal definitions
        // stand word for word: a shortened one is written in by code (no model call), and
        // one the code cannot write marks the scene for review.
        if (
          content &&
          input.definitionKeyConcepts &&
          safeOutline.type === 'slide' &&
          'elements' in content
        ) {
          const sentences = guardedDefinitionSentences(
            safeOutline,
            outlines,
            input.definitionKeyConcepts,
          );
          if (sentences.length > 0) {
            const guarded = guardDefinitions(content.elements as never, sentences);
            if (guarded.written.length > 0) {
              content = { ...content, elements: guarded.elements as never };
              // Counts only: a definition is lesson text and is never logged.
              log.info(
                `Scene ${index + 1}/${outlines.length}: DEFINITION_WRITTEN — ${guarded.written.length} definition sentence(s) written in word for word by code: ${safeOutline.title}`,
              );
            }
            if (guarded.unresolved.length > 0) {
              log.warn(
                `Scene ${index + 1}/${outlines.length}: ${guarded.unresolved.length} definition sentence(s) not word for word and not writable by code; marked ${DEFINITION_NOT_VERBATIM}: ${safeOutline.title}`,
              );
              sceneIssues.push(definitionNotVerbatimIssue(guarded.unresolved));
            }
          }
        }
        // Experiment C5.17 (owner, 2 Dec 2026), g5.v13 only: a key concept's first slide
        // shows its official heading exactly; one the writer changed is written back by code
        // (no model call) before the narration reads the canvas.
        const keyConceptHeading =
          input.definitionKeyConcepts && safeOutline.type === 'slide'
            ? keyConceptHeadingOf(safeOutline)
            : undefined;
        if (content && keyConceptHeading && 'elements' in content) {
          const kept = guardKeyConceptHeading(content.elements as never, keyConceptHeading);
          if (kept.written) {
            content = { ...content, elements: kept.elements as never };
            log.info(
              `Scene ${index + 1}/${outlines.length}: KEY_CONCEPT_HEADING_WRITTEN — the key-concept heading was written back by code`,
            );
          }
        }
        return {
          bankQuiz,
          content,
          contentFailure,
          invalidAssessment: quizProblems.some(code => code !== 'unverified' && code !== 'terminology'),
          sceneIssues,
          contentRefusals,
          // Planner V3: what the independent check read and found right, so a later edit shows.
          ...(input.checkQuizKeys?.identityOf &&
          content &&
          'questions' in content &&
          quizProblems.length === 0 &&
          auditedQuestions === fingerprint(content.questions)
            ? { auditedDigests: content.questions.map(auditedQuestionDigest) }
            : {}),
          ...(guideOutline ? { guideOutline } : {}),
          ...(checkQuizDropped ? { checkQuizDropped } : {}),
          ...(checkQuizUntested ? { checkQuizUntested } : {}),
          ...(writtenFactsDropped ? { writtenFactsDropped } : {}),
        };
      };
      return contentRefusalScopes.run(
        {
          scope: governedScope ? { refusals: contentRefusals } : null,
          sceneId: plannedSceneIdOf(index),
        },
        run,
      );
    };

    // g5.v11 (D-19): the only outline that ever leaves the lesson for a checked answer is
    // an attempt left with no question; it leaves the persisted plan with its Scene.
    const droppedGuideOutlines = new Set<string>();
    const dropGuideOutlines = (ids: readonly string[]) => {
      for (const id of ids) droppedGuideOutlines.add(id);
      const before = store.getState().scenes;
      const kept = before.filter((scene) => !droppedGuideOutlines.has(scene.outlineId ?? ''));
      generatedScenes -= before.length - kept.length;
      store.setState({ scenes: kept });
      log.warn(`Removed ${ids.length} attempt(s) left with no question: ${ids.join(', ')}`);
    };

    // Up to SCENE_CONTENT_CONCURRENCY Scenes' content in flight at once, results awaited
    // in order by the loop. Once a route failure is recorded no new Scene starts.
    // g5.v12 (A-32): the check quizzes known to be dropped (kept from an earlier pass, or
    // settled by the prefetch), so a narration's page context never counts one.
    const knownCheckQuizDrops = new Set(keptCheckQuizDrops);
    // Quiz content is prefetched out of order. A clock refusal belongs to the
    // quiz, and must not abort the pool or become a silently dropped question.
    const timedOutQuizzes = new Map<number, WriterLimit>();
    const quizDeadline = (index: number, error: unknown) => {
      if (
        !allowPartial ||
        outlines[index]?.type !== 'quiz' ||
        !(error instanceof WriterLimit) ||
        error.code !== 'WB_WRITER_TIME'
      )
        return false;
      timedOutQuizzes.set(index, error);
      return true;
    };
    const sourceReview = new Set<string>();
    if (unsupported.size && whiteboardGraph) {
      const { pendingMathDependents } = await import('./teaching-package/math-source-resolution');
      for (const id of pendingMathDependents(unsupported, outlines, whiteboardGraph.predecessorsByEpisodeId))
        sourceReview.add(id);
    }
    if (unresolvedPractice.size) {
      if (!allowPartial || !whiteboardGraph) throw new Error('WB_SOURCE_REVIEW');
      const { pendingMathDependents } = await import('./teaching-package/math-source-resolution');
      for (const id of pendingMathDependents(
        unresolvedPractice,
        outlines,
        whiteboardGraph.predecessorsByEpisodeId,
      ))
        sourceReview.add(id);
    }
    if (input.pendingMathSourceUnitIds?.length) {
      if (!allowPartial || !whiteboardGraph) throw new Error('WB_SOURCE_REVIEW');
      const { pendingMathScenes } = await import('./teaching-package/math-source-resolution');
      const active = outlines.filter(
        (o) => !droppedGuideOutlines.has(o.id) && !keptCheckQuizDrops.has(o.id),
      );
      for (const id of pendingMathScenes(
        input.pendingMathSourceUnitIds,
        active,
        whiteboardGraph.predecessorsByEpisodeId,
      ))
        sourceReview.add(id);
    }
    const sceneContents = lazyBoundedMap(
      outlines,
      sceneContentConcurrency(),
      async (outline, index) => {
        const ready = prepared[index];
        if (sourceReview.has(outline.id) || invalidQuizzes.has(outline.id)) return null;
        // g5.v11: an outline already dropped is never paid for.
        if (droppedGuideOutlines.has(outline.id)) return null;
        if (!ready || (whiteboardOnly && ready.safeOutline.type === 'whiteboard-episode'))
          return null;
        let produced: Awaited<ReturnType<typeof produceSceneContent>>;
        try {
          produced = await produceSceneContent(index, ready.safeOutline);
        } catch (error) {
          if (quizDeadline(index, error)) return null;
          throw error;
        }
        // Prefetched quizzes may finish long before an earlier Writer fails.
        // Save validated content before the serial scene loop reaches it.
        // Do not yield on unrelated slides. Even awaiting undefined shifts
        // canvas ID allocation relative to the next prefetched scene.
        const checkpoint = quizRecovery.get(plannedSceneIdOf(index));
        if (
          checkpoint &&
          produced.content &&
          !produced.contentFailure &&
          !produced.sceneIssues.length
        )
          await checkpoint.commit();
        if (!teacherReview && !produced.content && produced.checkQuizDropped) knownCheckQuizDrops.add(outline.id);
        return produced;
      },
      // Once the run is stopping for ANY reason (the loop threw, a Scene's content
      // rejected, the route failed), no further Scene starts: the serial loop never
      // spent past the Scene that failed, and the prefetch must not either.
      { shouldContinue: () => routeFailure === null && !contentStopped && !narrationStopped },
    );
    // A run that stops early must not leave a later Scene's rejection unobserved, and
    // a rejected Scene stops the pool from starting any more.
    for (const pending of sceneContents) {
      pending.catch(() => {
        contentStopped = true;
      });
    }
    // g5.v12 (A-32, review MEDIUM-1): the first index from which every outline is a check
    // quiz the run may drop (a banked check quiz on a keyed run). A slide narrated just
    // before them waits for their content, so its page context knows whether it is the
    // lesson's last page. `outlines.length` (no trailing quiz) on every other model.
    let trailingCheckQuizzesFrom = outlines.length;
    if (input.checkQuizKeys) {
      while (
        trailingCheckQuizzesFrom > 0 &&
        (keptCheckQuizDrops.has(outlines[trailingCheckQuizzesFrom - 1]!.id) ||
          (prepared[trailingCheckQuizzesFrom - 1] !== null &&
            !(
              input.bankCheckQuizzes &&
              isBankCheckQuizOutline(prepared[trailingCheckQuizzesFrom - 1]!.safeOutline)
            ) &&
            isBankedCheckQuiz(prepared[trailingCheckQuizzesFrom - 1]!.safeOutline)))
      ) {
        trailingCheckQuizzesFrom -= 1;
      }
    }

    let refusedScenes = 0;
    let firstRefusal: TeachingModelUnavailableError | undefined;

    // Shared helper used by BOTH the main narration pass and the F4 v13 postNarrationTrim
    // pass so the two cannot drift apart on register, spokenScript, flowContext, skills,
    // sourceUnits, sacredText, learnerFirst, bookPartOpener, or imageNotes.
    type SceneActionsOptionsInput = {
      sceneCtx: {
        pageIndex: number;
        totalPages: number;
        allTitles: string[];
        previousSpeeches: string[];
        /** C5.6: a g5.v13 MATH slide's previous page, from its outline. */
        previousPage?: { title: string; keyPoints: readonly string[] };
      };
      safeOutline: SceneOutline;
      flowContext: ReturnType<typeof resolveGovernedSceneFlowContext>;
      resolvedSkills: typeof resolvedSkills;
      bookPartOpener: boolean;
      hasSlideImages: boolean;
      slideImages: PdfImage[] | undefined;
      correctiveParts: Array<string | undefined>;
      /** C5.6 (a g5.v13 MATH slide of the main pass): the opening line suggests a fixed opener. */
      pageOpeners?: boolean;
      onScientificIssueReports?: (reports: ScientificIssueReportInput[]) => void;
      onFallback?: (info: SceneActionsFallback) => void;
    };
    const buildSceneActionsOptions = (params: SceneActionsOptionsInput) => {
      const joinedCorrective = params.correctiveParts.filter(Boolean).join('\n\n');
      const quizProfile =
        params.safeOutline.type === 'quiz' && registerPolicy?.register === 'saudi-white-spoken'
          ? episodeWhiteboardProfile(retainedProfile, {
              teachingModelKey: params.flowContext?.teachingModelKey,
              teachingModelVersion: params.flowContext?.teachingModelVersion,
              subjectCode: input.subjectCode,
              resolvedSkills: params.resolvedSkills,
            })
          : undefined;
      return {
        ctx: params.sceneCtx,
        ...(whiteboardInstructionFeatures(quizProfile)?.conversationalTeaching
          ? {
              mathQuizTeacher: {
                learnerLevel: input.learnerLevel,
                ...(whiteboardInstructionFeatures(quizProfile)?.pacedMathExamples &&
                  params.safeOutline.pacing && {
                    targetDurationSeconds: params.safeOutline.pacing.targetDurationSeconds,
                    explanationDepth: params.safeOutline.pacing.explanationDepth,
                  }),
              },
            }
          : {}),
        agents,
        languageDirective,
        ...(registerPolicy ? { spokenLanguagePolicy: registerPolicy.directive } : {}),
        ...(spokenScript
          ? {
              spokenScript: params.pageOpeners
                ? { ...spokenScript, pageOpeners: true }
                : spokenScript,
            }
          : {}),
        ...(joinedCorrective ? { correctiveContext: joinedCorrective } : {}),
        // W1: the ONE resolved Flow position — the generator never sees the
        // array and never performs the lookup itself.
        ...(params.flowContext ? { flowContext: params.flowContext } : {}),
        ...(params.resolvedSkills ? { resolvedSkills: params.resolvedSkills } : {}),
        ...(input.sourceUnits?.length ? { sourceUnits: input.sourceUnits } : {}),
        ...(sacredPrompt ? { sacredText: sacredPrompt } : {}),
        ...(input.learnerFirst ? { learnerFirst: true } : {}),
        ...(params.bookPartOpener ? { bookPartOpener: true } : {}),
        // Lecture whiteboard plan rev 4 §5.2: here once, so the main pass and the g5.v13
        // narration trim keep the same board rules (guarded phase, sacred screen before audio).
        ...(input.boardTeaching ? { boardTeaching: true as const } : {}),
        // GTP DG4-L2: the checked board's guard profile and its strip codes (the last call
        // for an outline wins: a corrective retry replaces the first answer's codes).
        ...(input.boardTeaching && input.boardV16
          ? {
              boardV16: true as const,
              onBoardFindings: (findings: BoardGuardFindingsInput) =>
                boardGuardFindings.set(params.safeOutline.id, findings),
            }
          : {}),
        // GTP final review fix 3: the package screens a parse result unless the version keeps
        // the development verbs and fields; the same switch as the G-9 screen below.
        ...(allowsDevelopmentVisualActions(input.governed?.teachingModel)
          ? { developmentActions: true as const }
          : {}),
        ...(params.safeOutline.type === 'slide' && params.hasSlideImages
          ? {
              imageNotes: buildNarrationImageNotes(
                params.safeOutline,
                params.slideImages ?? [],
                sourceServingMapping,
              ),
            }
          : {}),
        ...(input.governed
          ? {
              scientificIssueReporting: true,
              ...(params.onScientificIssueReports
                ? { onScientificIssueReports: params.onScientificIssueReports }
                : {}),
              ...(params.onFallback ? { onFallback: params.onFallback } : {}),
            }
          : {}),
      };
    };

    // Per-scene narration context captured during the main pass so postNarrationTrim
    // reuses the exact same flowContext, resolvedSkills, images, content, and page context.
    const sceneNarrationContextByOutlineId = new Map<
      string,
      {
        narrationOutline: SceneOutline;
        safeOutline: SceneOutline;
        content: Parameters<typeof generateSceneActions>[1];
        sceneCtx: SceneActionsOptionsInput['sceneCtx'];
        flowContext: SceneActionsOptionsInput['flowContext'];
        resolvedSkills: SceneActionsOptionsInput['resolvedSkills'];
        bookPartOpener: boolean;
        hasSlideImages: boolean;
        slideImages: PdfImage[] | undefined;
      }
    >();

    // C5.6 (N1 narration, owner 1 Dec 2026): on a g5.v13 MATH run a slide's narration reads
    // no other narration — its page context carries the previous page from its outline and
    // a fixed opener by page number — so narrations run in a pool of the content limit while
    // the loop commits each Scene in plan order, as it awaits content. Every other run keeps
    // the serial step for step: a pool of one, committed before the next Scene starts.
    const slideNarrationIndependent = isMathLessonBudgetRun;
    // GTP DG2-WP4 (owner DEC-09): the development Teaching Model's narration context.
    const developmentRun =
      input.governed !== undefined && isDevelopmentTeachingModel(input.governed.teachingModel);
    const assertNarrationAvailable = (): void => {
      if (narrationFailure !== undefined) throw narrationFailure;
    };
    const narrationConcurrency = slideNarrationIndependent ? sceneContentConcurrency() : 1;
    const narrationPool = createConcurrencyLimiter(narrationConcurrency);
    // How many started narrations may wait for their commit.
    const narrationLag = narrationConcurrency - 1;
    const pendingNarrationCommits: Array<() => Promise<void>> = [];
    const commitStartedNarrations = async (waiting: number) => {
      while (pendingNarrationCommits.length > waiting) await pendingNarrationCommits.shift()!();
    };
    // C5.6: the page before this one as its outline states it (never a hidden answer key).
    const previousPageOf = (pages: readonly SceneOutline[], pageIndex: number) => {
      const previous = pageIndex > 1 ? pages[pageIndex - 2] : undefined;
      if (!previous) return undefined;
      const visible = input.guideAnswerGuard ? withoutHiddenAnswerKey(previous) : previous;
      return {
        title: visible.title,
        keyPoints: (visible.keyPoints ?? []).filter((point) => typeof point === 'string'),
      };
    };
    const directBoardCall = routed
      ? undefined
      : createGenerationAiCallFactory({ classroomTarget: base ?? undefined })('scene-actions');
    const writerPool = createConcurrencyLimiter(sceneContentConcurrency());
    // Candidates settle out of order. A later checkpoint may lose ownership
    // before the current writer finishes. Keep that error for ordered consumers
    // and queued calls instead of letting an earlier timeout trigger a rerun.
    let stoppedWriter: { error: unknown } | undefined;
    const assertWriterRunning = () => {
      if (stoppedWriter) throw stoppedWriter.error;
    };
    const produceWhiteboardCandidate = async (
      index: number,
      prefix: {
        first: number;
        board: WhiteboardWriterBoardObject[];
        boardAt: ReturnType<typeof writerBoardAt>;
        previousSpeeches: string[];
        taughtSoFar: TaughtPageNote[];
      },
      independent: boolean,
    ) => {
      const { safeOutline } = prepared[index]!;
      const sceneId = plannedSceneIdOf(index);
      const sceneCtx = {
        pageIndex: index + 1,
        totalPages: outlines.length,
        allTitles: outlines.map((planned) => planned.title),
        // For later siblings, the last committed speech belongs to an older
        // page. Use the immediate predecessor's answer-safe plan for continuity.
        previousSpeeches: index === prefix.first ? prefix.previousSpeeches : [],
        ...(index !== prefix.first ? { previousPage: previousPageOf(outlines, index + 1) } : {}),
        taughtSoFar: prefix.taughtSoFar,
        liveIntents: liveIntentsFor(outlines, index + 1),
      };
      const scientificIssueReporting = Boolean(input.governed);
      const selectedFigures = new Set(safeOutline.sourceFigureIds ?? []);
      const allowedFigures = sourceManifest.filter(
        (figure) =>
          selectedFigures.has(figure.id) && sourceServingMapping[figure.id] === figure.servingPath,
      );
      const readingSources = citedReadings(safeOutline, input.sourceUnits);
      const reviews = boardSpeechReviews(readingSources);
      const evidence = isMathLessonBudgetRun
        ? whiteboardFigureInputs(
            sourceImages ?? [],
            allowedFigures,
            safeOutline.sourceContentUnitIds ?? [],
          )
        : [];
      const actionsCall: BoardAICall = routed
        ? (system, user, _images, format) => {
            assertRouteAvailable();
            const refs = contentRefusalScopes.getStore()?.sectionUsage?.refs;
            const images = refs ? evidence.filter((image) => refs.includes(image.id)) : evidence;
            return routedCall(
              'scene-actions',
              system,
              user,
              images.length ? images : undefined,
              routed.policy,
              format,
            );
          }
        : (system, user, _images, format) => {
            const refs = contentRefusalScopes.getStore()?.sectionUsage?.refs;
            const images = refs ? evidence.filter((image) => refs.includes(image.id)) : evidence;
            return directBoardCall!(system, user, images, format).then(
              (answer) => {
                silentBoard = undefined;
                return answer;
              },
              (error) => {
                if (allowPartial && error instanceof WriterLimit)
                  observeSilence(
                    safeOutline.id,
                    error.code === 'WB_WRITER_TIMEOUT' || error.code === 'WB_WRITER_EMPTY',
                  );
                throw error;
              },
            );
          };
      const holder = {
        sceneId,
        boardOutlineId: safeOutline.id,
        scope: null,
        actionsAttempt: { id: null as string | null },
      };
      const recoveryScene = recovery && sceneRecovery(recovery, index, stageId);
      const hint = revisionInstructions.get(safeOutline.id);
      const revision = (value?: string) =>
        value
          ? 'Teacher revision request (content only; preserve all checks and source constraints): ' +
            JSON.stringify(value)
          : undefined;
      // A resolved check is the task for this turn. Its full source, including
      // the teaching that follows it, remains available to the lesson.
      const checks = input.embeddedCheckUnitsOf?.(safeOutline, outlines);
      const questionSources = checks?.length
        ? [
            ...checks,
            ...(input.sourceUnits ?? []).filter(
              (unit) =>
                unit.subtype !== 'CHECK_UNDERSTANDING' ||
                !checks.some((check) => check.id === unit.id),
            ),
          ]
        : input.sourceUnits;
      const savedSections = resumeScenes?.completedSections?.get(safeOutline.id) ?? [];
      const notes = (input.sourceUnits ?? [])
        .filter(
          (unit) =>
            unit.subtype === 'HISTORY_NOTE' && safeOutline.sourceContentUnitIds?.includes(unit.id),
        )
        .map((unit) => unit.text);
      const writerOutline = whiteboardSolutionWriterOutline(safeOutline, input.guideAnswerGuard);
      const flow = prepared[index]!.flowContext;
      const profile = episodeWhiteboardProfile(retainedProfile, {
        teachingModelKey: flow?.teachingModelKey,
        teachingModelVersion: flow?.teachingModelVersion,
        subjectCode: input.subjectCode,
        resolvedSkills,
      });
      const result = await contentRefusalScopes.run(holder, () =>
        generateClassroomWhiteboardEpisode(
          writerOutline,
          (_route, system, user, format) =>
            writerPool.run(
              AsyncLocalStorage.bind(async () => {
                assertWriterRunning();
                const answer = await actionsCall(system, user, undefined, format);
                return whiteboardInstructionFeatures(profile)?.semanticMarks
                  ? recoverInkCue(answer)
                  : answer;
              }),
            ),
          {
            recoveryScene,
            reserveWriter: recovery?.reserveWriter?.(index),
            checkWriter: () => {
              assertWriterRunning();
              assertRouteAvailable();
              if (writerPaused || contentStopped || narrationStopped)
                throw new WriterDispatchPaused();
            },
            revisionInstruction: revision(hint),
            sectionInstruction: (i) =>
              revision(
                savedSections.includes(i + 1)
                  ? resumeScenes?.sectionRevisions?.find(
                      (r) => r.outlineId === safeOutline.id && r.section === i + 1,
                    )?.instruction
                  : hint,
              ),
            sectionAssets: new Map(allowedFigures.map((f) => [f.id, f.servingPath])),
            sectionScope: async (index, refs, run) => {
              const completed = sectionProgress.get(safeOutline.id) ?? new Map<number, string[]>();
              sectionProgress.set(safeOutline.id, completed);
              const start = Date.now();
              const sectionUsage = {
                refs,
                attemptIds: [] as string[],
                calls: 0,
                costUsd: 0 as number | null,
              };
              let success = false;
              try {
                const part = await contentRefusalScopes.run(
                  { ...holder, actionsAttempt: { id: null }, sectionUsage },
                  run,
                );
                success = true;
                completed.set(
                  index,
                  part.content.program.steps.flatMap((step) => step.sentences.map((s) => s.text)),
                );
                return part;
              } finally {
                log.info('Whiteboard exercise section', {
                  sceneId,
                  index,
                  elapsedMs: Date.now() - start,
                  success,
                  calls: sectionUsage.calls,
                  attemptIds: sectionUsage.attemptIds,
                  costUsd: routed && (success || sectionUsage.calls) ? sectionUsage.costUsd : null,
                });
              }
            },
            questions: nativeQuestionScope(
              safeOutline,
              input.guideAnswerGuard,
              questionSources,
              input.subjectCode,
            ),
            sourceNotes: notes,
            whiteboardInstructionProfile: retainedProfile,
            whiteboardBoardCapability: retainedCapability,
            learnerLevel: input.learnerLevel,
            episodeId: safeOutline.id,
            language: input.language!.trim(),
            languageDirective,
            ctx: sceneCtx,
            flowContext: prepared[index]!.flowContext,
            resolvedSkills,
            sacredText: sacredPrompt,
            spokenLanguagePolicy:
              boardVoiceEnabled() &&
              input.ttsRoute?.voiceId === BOARD_VOICE &&
              registerPolicy?.register === 'saudi-white-spoken'
                ? [
                    registerPolicy.directive,
                    'Use natural punctuation to invite a prediction and give the key observation room to land. Prefer an existing sentence boundary after a genuine thinking question. Keep the reasoning intact, never simulate student answers or add speech for pacing.',
                  ].join('\n')
                : registerPolicy?.directive,
            spokenScript,
            registerPolicy,
            learnerFirst: input.learnerFirst,
            signposting: { outline: safeOutline, ctx: sceneCtx },
            scientificIssueReporting,
            readingSources,
            sourceContext: buildSceneSourceContext(safeOutline, input.sourceUnits, {
              allowSummary: isLessonBudgetRun,
              includeCitations: scientificIssueReporting,
            }),
            predecessorBoard: prefix.board,
            predecessorBoardAt: prefix.boardAt,
            correctiveContext: [
              attemptReviewContext(safeOutline, stageId, store.getState().scenes),
              independent &&
                'All required predecessors are complete. Other episodes may be written concurrently. Prefix new drawing IDs with this episode ID. Read only the supplied prior ink and your own drawings. Leave prior ink intact. Erase and transform only objects created within this episode.',
            ]
              .filter(Boolean)
              .join('\n\n'),
            reviewedMarkSource: { sourceUnits: input.sourceUnits, visuals: allowedFigures },
            approvedSourceAssets: allowedFigures.map((figure) => ({
              ref: figure.servingPath,
              alt: figure.caption ?? figure.description,
              width: figure.width,
              height: figure.height,
            })),
            digitStyle: detectLessonDigitStyle(
              (input.sourceUnits ?? []).map((unit) => unit.text),
              input.language,
            ),
            logger: log,
            onAttemptIssues: (codes, detail) =>
              recordSceneActionsIssues(
                codes,
                contentRefusalScopes.getStore()?.actionsAttempt ?? holder.actionsAttempt,
                detail,
              ),
            ...reviews.callbacks,
          },
        ),
      );
      const sceneIssues = reviews.forBoard(result);
      if (result.teacherWarnings) sceneIssues.push(...result.teacherWarnings);
      if (result.questionWarning) sceneIssues.push(result.questionWarning);
      if (result.timingReview)
        sceneIssues.push(timingWarning(result.timingReview, result.content.program.steps));
      if (independent && !preservesWhiteboardPrefix(result.content.program, prefix.board)) {
        throw new TeachingPackageError(
          'SCENE_RUNTIME_UNAVAILABLE',
          'An independent whiteboard episode tried to modify shared board objects',
          { outlineId: safeOutline.id },
        );
      }
      // Save each concurrent sibling immediately. Replayed candidates still
      // go through layout, technical checks and the final classroom gates.
      await recoveryScene?.commit();
      return {
        result,
        sceneIssues,
        holder,
        boardAssets: new Set(allowedFigures.map((a) => a.servingPath)),
        boardEvidence: evidence,
        mathContinuity: whiteboardInstructionFeatures(profile)?.scopedMathTeaching === true,
      };
    };
    // Only independent episodes may advance after a local defect. Route and storage failures stay fatal.
    let failedWriter: BoardDefect | undefined;
    // Count root causes, not downstream gaps or writers skipped by the silence guard.
    let hasWriterTimeout = false;
    let hasOtherFailure = false;
    let hasBoardCorrection = false;
    // Keep the quiz slot and a teacher decision, but never manufacture a graded key.
    const keepReviewQuiz = async (index: number, code: TeacherCode) => {
      await commitStartedNarrations(0);
      const outline = outlines[index]!;
      const review = reviewQuizContent(textDirection === 'rtl');
      const id = createSceneWithActions(outline, review, [], api, plannedSceneIdOf(index));
      if (!id) throw new Error('Could not store an ungraded quiz review scene');
      markSceneIssues(store, id, [teacherIssue(code)]);
      sceneRefusalScope = null;
      generatedScenes += 1;
    };
    const blockedEpisodes = new Set<string>();
    const pendingWhiteboard: NonNullable<GenerateClassroomResult['pendingWhiteboard']> = [];
    const retainQuizGap = (index: number) => {
      const error = timedOutQuizzes.get(index);
      if (!error) return false;
      failedWriter = preferredDefect(failedWriter, error);
      hasOtherFailure = true;
      pendingWhiteboard.push({
        outlineId: outlines[index]!.id,
        reason: 'المشهد يحتاج إصلاحًا (' + error.reasonCode + ')',
      });
      return true;
    };
    const sectionProgress = new Map<string, Map<number, string[]>>();
    const isolatedDefect = (error: unknown): error is BoardDefect =>
      !!recovery && isLocalBoardDefect(error, allowPartial);
    const whiteboardCandidates = new Map<
      number,
      Promise<Awaited<ReturnType<typeof produceWhiteboardCandidate>> | undefined>
    >();
    // A retained sibling must not change the writer's board, transition or
    // concurrency instructions. Reconstruct the same wave, then schedule only
    // missing members. Replay still requires the full prompt hash and every
    // result is checked against the actual committed board in plan order.
    const writerWave = (first: number) => {
      const committed = new Set(whiteboardPriorContents.map(({ program }) => program.episodeId));
      const members = readyWhiteboardWave(whiteboardGraph!, outlines, first, committed, new Map());
      return {
        members,
        prefix: {
          first,
          board: [...whiteboardWriterBoard.values()],
          boardAt: writerBoardAt(whiteboardPriorContents.map(({ program }) => program)),
          previousSpeeches,
          taughtSoFar: [...taughtSoFar],
        },
      };
    };
    const requireTechnicalPass = (
      technical: Awaited<ReturnType<typeof checkMeasuredEpisode>>,
      outlineId: string,
    ) => {
      if (technical.verdict === 'fail')
        throw new TeachingPackageError(
          'SCENE_RUNTIME_UNAVAILABLE',
          'The whiteboard episode failed its technical screen',
          {
            outlineId,
            findings: technical.findings.map(({ code, path, episodeId }) => ({
              code,
              path,
              episodeId,
            })),
          },
        );
    };
    let wave: ReturnType<typeof writerWave> | undefined;
    const queueWhiteboardCandidates = (first: number) => {
      if (!wave || first >= wave.prefix.first + wave.members.length) wave = writerWave(first);
      const { members, prefix } = wave;
      const indices: number[] = [];
      for (const index of members.slice(first - prefix.first)) {
        if (sourceReview.has(outlines[index]!.id)) continue;
        if (retainedByOutline.has(outlines[index]!.id)) break;
        indices.push(index);
      }
      if (!indices.length) {
        throw new TeachingPackageError(
          'SCENE_RUNTIME_UNAVAILABLE',
          'A required whiteboard predecessor was not committed',
          { outlineId: outlines[first]?.id },
        );
      }
      const independent = members.length > 1;
      // A pool size of one uses the same batch and the exact same Writer inputs.
      const writes = lazyBoundedMap(
        indices,
        sceneContentConcurrency(),
        (index) => produceWhiteboardCandidate(index, prefix, independent),
        { shouldContinue: () => routeFailure === null && !contentStopped && !narrationStopped },
      );
      for (const [offset, pending] of writes.entries()) {
        whiteboardCandidates.set(indices[offset]!, pending);
        pending.catch((error) => {
          if (!isolatedDefect(error)) {
            stoppedWriter ??= { error };
            contentStopped = true;
          }
        });
      }
    };
    try {
      for (const [index, outline] of outlines.entries()) {
        loopSceneId = null;
        if (droppedGuideOutlines.has(outline.id) || keptCheckQuizDrops.has(outline.id)) continue;
        if (!retainedByOutline.has(outline.id) && invalidQuizzes.has(outline.id) &&
          !sourceReview.has(outline.id)) {
          await keepReviewQuiz(index, 'WB_REVIEW_QUIZ_SOURCE');
          continue;
        }
        if (sourceReview.has(outline.id)) {
          pendingWhiteboard.push({
            outlineId: outline.id,
            reason: unsupported.has(outline.id)
              ? 'نوع المشهد غير مدعوم (WB_UNSUPPORTED_SCENE_TYPE)'
              : 'المشهد يحتاج إصلاحًا (WB_SOURCE_REVIEW)',
          });
          continue;
        }
        if (blockedEpisodes.has(outline.id)) {
          log.warn('WB_DEPENDENCY_PENDING', {
            attemptId: input.attribution?.generationAttemptId,
            scene: index + 1,
          });
          pendingWhiteboard.push({
            outlineId: outline.id,
            reason: 'ينتظر اكتمال مشهد سابق يعتمد عليه.',
          });
          continue;
        }
        // A retained draft may finish independent quizzes. Fail-fast callers keep their old behaviour.
        if (!allowPartial && failedWriter && outline.type === 'quiz') continue;
        const retained = retainedByOutline.get(outline.id);
        if (retained) {
          if (
            whiteboardOnly &&
            retained.type === 'whiteboard-episode' &&
            (!wave || index >= wave.prefix.first + wave.members.length)
          ) {
            // Retained quiz/episode commits may be lagging behind the loop.
            // Fold them before capturing the live board for later siblings.
            await commitStartedNarrations(0);
            wave = writerWave(index);
          }
          // C5.6: the note is context for the next page, read here as before; the Stage append
          // and the speech are a commit and keep their plan order.
          taughtSoFar.push(
            taughtPageNote({
              page: index + 1,
              title: retained.title ?? outline.title,
              type: retained.type,
              contentRole: outline.contentRole,
              content: retained.content,
            }),
          );
          pendingNarrationCommits.push(async () => {
            let scene = retained;
            if (whiteboardOnly && retained.type === 'whiteboard-episode') {
              // Only the ordered commit sees all earlier siblings, including
              // newly filled gaps. Persist and fold the exact same placement.
              const content = settleSavedEpisode(retained.content, whiteboardPriorContents);
              const checked = await checkMeasuredEpisode(content, whiteboardPriorContents);
              requireTechnicalPass(checked, outline.id);
              scene = { ...retained, content };
              refreshBoardLayoutIssues(scene, checked);
              if (content !== retained.content) {
                delete scene.visualValidation;
                scene.updatedAt = Date.now();
              }
              whiteboardPriorContents.push(content);
              foldWhiteboardWriterBoard(whiteboardWriterBoard, content.program);
            }
            store.setState({ scenes: [...store.getState().scenes, scene] });
            retainedSceneIds.add(retained.id);
            const reports = resumeScenes?.retainedReports?.[retained.id];
            if (reports?.length) sceneScientificReports.set(retained.id, reports);
            generatedScenes += 1;
            previousSpeeches = spokenTexts(retained.actions ?? []);
          });
          await commitStartedNarrations(slideNarrationIndependent ? narrationLag : 0);
          continue;
        }
        const safeOutline = prepared[index]!.safeOutline;
        // C5.6: a g5.v13 MATH slide's narration depends on no other narration.
        const independentSlideNarration = slideNarrationIndependent && safeOutline.type === 'slide';
        loopSceneId = plannedSceneIdOf(index);
        const sceneRefusals: TeachingModelUnavailableError[] = [];
        sceneRefusalScope =
          input.governed && isReviewerRegenerable(safeOutline.type)
            ? { refusals: sceneRefusals }
            : null;
        const progressStart = 30 + Math.floor((index / Math.max(outlines.length, 1)) * 60);

        await options.onProgress?.({
          step: 'generating_scenes',
          progress: bumpProgress(Math.max(progressStart, 31)),
          message: `Generating scene ${index + 1}/${outlines.length}: ${safeOutline.title}`,
          scenesGenerated: generatedScenes,
          totalScenes: outlines.length,
        });

        if (whiteboardOnly && safeOutline.type === 'whiteboard-episode') {
          await commitStartedNarrations(0);
          assertWriterRunning();
          assertRouteAvailable();
          const sceneId = loopSceneId;
          const context = {
            attemptId: input.attribution?.generationAttemptId,
            run: input.attribution?.generationRun,
            scene: index + 1,
          };
          let phase = 'writer';
          let issue: string | undefined;
          try {
            if (!whiteboardCandidates.has(index)) {
              issue = 'WB_PREDECESSOR_NOT_COMMITTED';
              queueWhiteboardCandidates(index);
              issue = undefined;
            }
            const candidate = await whiteboardCandidates.get(index);
            assertWriterRunning();
            if (!candidate) {
              assertRouteAvailable();
              throw new TeachingPackageError(
                'SCENE_RUNTIME_UNAVAILABLE',
                'The whiteboard Writer stopped before producing this episode',
                { outlineId: safeOutline.id },
              );
            }
            whiteboardCandidates.delete(index);
            const { result: raw, sceneIssues, holder } = candidate;
            phase = 'layout';
            const result = {
              ...raw,
              // A retained suffix may erase by absolute region or move earlier ink.
              content: await layoutEpisode(
                raw.content,
                whiteboardPriorContents,
                false,
                resumeScenes ? 'saved' : 'initial',
                reportBoardFallback,
              ),
            };
            phase = 'technical';
            if (input.conceptDiagrams?.length && safeOutline.teachingRole === 'explanation') {
              const diagrams = input.conceptDiagrams.filter((d) =>
                safeOutline.sourceContentUnitIds?.includes(d.unitId),
              );
              if (diagrams.length) {
                // A learner hold has its own strict source boundary.
                const safeAssets = allowConceptMedia(retainedProfile, raw.initialPause, raw.checks)
                  ? sourceManifest
                  : [];
                const recovered = await restoreConceptDiagrams(
                  result.content,
                  diagrams,
                  safeAssets,
                  whiteboardPriorContents,
                );
                result.content = recovered.content;
                if (recovered.issue) sceneIssues.push(recovered.issue);
              }
            }
            const boardReview = candidate.mathContinuity
              ? await improveMathBoard(
                  result.content,
                  whiteboardPriorContents,
                  candidate.boardAssets,
                  candidate.boardEvidence,
                )
              : undefined;
            if (boardReview) {
              result.content = boardReview.content;
              for (const code of boardReview.warnings) sceneIssues.push(teacherIssue(code));
            }
            const technical =
              boardReview?.checked ?? (await checkMeasuredEpisode(result.content, whiteboardPriorContents));
            await recordSceneActionsIssues(
              [...new Set(technical.findings.map(({ code }) => code))],
              holder.actionsAttempt,
            );
            if (technical.verdict === 'fail')
              issue = technical.findings.find((f) => f.severity === 'error')?.code;
            requireTechnicalPass(technical, safeOutline.id);
            sceneIssues.push(...technical.findings.map((f) => boardLayoutIssue(f, result.content)));

            phase = 'actions';
            const planned =
              input.restorePlannerTurn?.(result, sceneId, safeOutline.id, outlines) ?? result;
            const playable =
              candidate.mathContinuity && !input.sacredText
                ? separateMathDecision(planned, sceneId)
                : planned;
            result.content = playable.content;
            const program = result.content.program;
            if (playable.questionWarning && !result.questionWarning)
              sceneIssues.push(playable.questionWarning);
            const actions = episodeActions(sceneId, playable);
            if (
              input.sacredText &&
              actions.some(
                (a) =>
                  a.type === 'speech' &&
                  stripSacredSpeech(a.text, input.sacredText!.quotes) !== a.text,
              )
            ) {
              throw new TeachingPackageError(
                'SCENE_RUNTIME_UNAVAILABLE',
                'The whiteboard narration contains a protected quote and needs a new Writer response',
                { outlineId: safeOutline.id },
              );
            }
            const timestamp = Date.now();
            const scene = makeScene(
              {
                id: sceneId,
                stageId,
                title: safeOutline.title,
                order: safeOutline.order,
                outlineId: safeOutline.id,
                actions,
                createdAt: timestamp,
                updatedAt: timestamp,
                ...(safeOutline.teachingStage && { teachingStage: safeOutline.teachingStage }),
                ...(safeOutline.teachingSkills && { teachingSkills: safeOutline.teachingSkills }),
                ...(safeOutline.sourceContentUnitIds && {
                  sourceContentUnitIds: [...safeOutline.sourceContentUnitIds],
                }),
                ...(sceneIssues.length && { generationIssues: sceneIssues }),
              },
              result.content,
            );
            store.setState({ scenes: [...store.getState().scenes, scene] });
            if (result.scientificIssueReports.length)
              sceneScientificReports.set(sceneId, result.scientificIssueReports);
            whiteboardPriorContents.push(result.content);
            foldWhiteboardWriterBoard(whiteboardWriterBoard, program);
            taughtSoFar.push({ page: index + 1, title: safeOutline.title, terms: [] });
            previousSpeeches = spokenTexts(actions);
            generatedScenes += 1;
            await options.onProgress?.({
              step: 'generating_scenes',
              progress: Math.min(
                bumpProgress(30 + Math.floor(((index + 1) / outlines.length) * 60)),
                90,
              ),
              message: `Generated ${generatedScenes}/${outlines.length} scenes`,
              scenesGenerated: generatedScenes,
              totalScenes: outlines.length,
            });
          } catch (error) {
            if (isolatedDefect(error)) assertWriterRunning();
            const measurement = error instanceof BoardMeasurementError ? error : undefined;
            const preserveWriter = measurement?.preserveWriter;
            const isolated = !contentStopped && !narrationStopped && isolatedDefect(error);
            const plan = boardPlanIssue(error);
            const correction =
              retainedProfile || retainedCapability ? boardCorrectionCode(error) : undefined;
            const code =
              measurement?.fault ??
              (plan && boardPlanCode(plan)) ??
              correction ??
              (error instanceof TeachingModelUnavailableError
                ? exhaustedWriterReason(error)
                : undefined) ??
              issue ??
              (error instanceof WriterLimit ? error.reasonCode : undefined) ??
              (error instanceof WriterDispatchPaused && writerPaused
                ? 'WB_WRITER_PAUSED_SILENCE'
                : undefined) ??
              (error instanceof TeachingPackageError ||
              error instanceof WhiteboardWriterError ||
              error instanceof WriterDispatchPaused
                ? error.code
                : 'WB_SCENE_UNEXPECTED');
            log.warn('WB_SCENE_FAILED', {
              ...context,
              phase,
              code,
              isolated,
              preserveWriter,
              ...(measurement ? { measurement: measurement.details } : {}),
            });
            if (!isolated) throw error;
            failedWriter = preferredDefect(failedWriter, error);
            if (plan || correction) hasBoardCorrection = true;
            if (
              code === 'WB_WRITER_TIMEOUT' &&
              (error instanceof TeachingModelUnavailableError
                ? error.outcomes.every((o) => o.outcome === 'timeout')
                : error instanceof WriterLimit && error.timeoutOnly)
            ) {
              hasWriterTimeout = true;
            } else if (code !== 'WB_WRITER_PAUSED_SILENCE') hasOtherFailure = true;
            const done = sectionProgress.get(outline.id);
            const missing = done
              ? exerciseSections(outline).flatMap((_, i) => (done.has(i) ? [] : [i + 1]))
              : [];
            const completedSections =
              done && missing.length
                ? Array.from(done.keys(), (i) => i + 1).sort((a, b) => a - b)
                : [];
            // If only the assembled board failed, the individual clips cannot
            // reproduce a different assembly. Never keep replaying that same failure.
            if (!preserveWriter && done && !missing.length)
              for (const i of done.keys()) await recovery!.discard('section:' + index + ':' + i);
            pendingWhiteboard.push({
              outlineId: outline.id,
              completedSections,
              sectionSpeech: completedSections.flatMap((i) => done!.get(i - 1) ?? []),
              reason: missing.length
                ? 'الأجزاء المطلوب استكمالها ' + missing.join('، ') + ' (' + code + ')'
                : preserveWriter
                  ? 'تعذّر قياس السبورة. أعد القياس من المحتوى المحفوظ (' + code + ')'
                  : 'المشهد يحتاج إصلاحًا (' + code + ')',
            });
            previousSpeeches = [];
            whiteboardCandidates.delete(index);
            if (!preserveWriter) await recovery!.discard('scene:' + index);
            for (const id of downstreamEpisodeIds(whiteboardGraph!, [outline.id]))
              blockedEpisodes.add(id);
          }
          continue;
        }

        const reportSceneRetry = async (
          phase: 'content' | 'actions',
          event: { attempt: number; maxAttempts: number; reason: string },
        ) => {
          const nextAttempt = Math.min(event.attempt + 1, event.maxAttempts);
          const message = `Retrying scene ${index + 1}/${outlines.length} ${phase} (${nextAttempt}/${event.maxAttempts}): ${safeOutline.title}`;
          log.warn(`${message} — ${event.reason}`);
          await options.onProgress?.({
            step: 'generating_scenes',
            progress: bumpProgress(Math.max(progressStart, 31)),
            message,
            scenesGenerated: generatedScenes,
            totalScenes: outlines.length,
          });
        };

        // The content was started by the prefetch pool above (at most
        // `SCENE_CONTENT_CONCURRENCY` Scenes at once); the loop waits for THIS Scene's
        // result in order.
        let produced = await sceneContents[index];
        assertRouteAvailable();
        assertNarrationAvailable();
        if (retainQuizGap(index)) continue;
        if (!produced) continue; // only when a route failure stopped the pool (thrown above)
        const guideGuard = input.guideAnswerGuard;
        const book = practice.get(safeOutline.id);
        if (!book && produced.content && guideGuard) {
          // An attempt comes BEFORE the solution slides of its items: their settlement (an
          // exercise left out, a check item without its guide answer) is awaited first.
          for (const solutionId of guideGuard.solutionsOf(safeOutline.id)) {
            const solutionIndex = outlines.findIndex((planned) => planned.id === solutionId);
            if (solutionIndex > index) {
              await sceneContents[solutionIndex];
              assertRouteAvailable();
              assertNarrationAvailable();
            }
          }
          // Re-review finding 6: a check item its solution slide now solves without the
          // guide answer (D-19) loses its key here too — generated once more without it.
          const rekeyed = guideGuard.rekeyAttempt(produced.guideOutline ?? safeOutline);
          if (rekeyed) {
            log.warn(
              `Scene ${index + 1}/${outlines.length} keys an answer its solution slide no longer shows; regenerating it once without that key: ${safeOutline.title}`,
            );
            let again: Awaited<ReturnType<typeof produceSceneContent>>;
            try {
              again = await produceSceneContent(index, rekeyed);
            } catch (error) {
              if (quizDeadline(index, error) && retainQuizGap(index)) continue;
              throw error;
            }
            assertRouteAvailable();
            assertNarrationAvailable();
            produced = { ...again, guideOutline: again.guideOutline ?? rekeyed };
          }
        }
        const { bankQuiz, contentFailure, sceneIssues } = produced;
        let content = produced.content;
        if (teacherReview && safeOutline.type === 'quiz' &&
          (produced.invalidAssessment || produced.checkQuizDropped || !content ||
           !('questions' in content) || !Array.isArray(content.questions) || !content.questions.length)) {
          await keepReviewQuiz(index, produced.invalidAssessment || produced.checkQuizDropped
            ? 'WB_REVIEW_QUIZ_CONTENT' : 'WB_REVIEW_QUIZ_STRUCTURE');
          continue;
        }
        // A later narration failure must not cost another validated quiz.
        if (content && !contentFailure && !sceneIssues.length) {
          await quizRecovery.get(plannedSceneIdOf(index))?.commit();
        }
        // g5.v11 (D-19): a settled outline (an exercise left out, an item without its
        // guide answer) replaces its plan entry, so the persisted plan, a later
        // regeneration and the reviewer read what the slide now does.
        const sceneOutline = produced.guideOutline ?? safeOutline;
        if (produced.guideOutline) {
          const settled = produced.guideOutline;
          outlines = outlines.map((planned) => (planned.id === settled.id ? settled : planned));
        }
        // g5.v12 (fact coverage F-W4): the units whose printed facts this check quiz tests
        // no question of, recorded on its plan entry for the run (never a gate).
        const untestedUnits = produced.checkQuizUntested;
        if (untestedUnits) {
          outlines = outlines.map((planned) =>
            planned.id === safeOutline.id
              ? { ...planned, checkQuizUntested: untestedUnits }
              : planned,
          );
        }
        // g5.v12 (fact coverage, the written slide): the facts its plan named and its canvas
        // still leaves out after the one regeneration, recorded for the run (never a gate).
        const droppedFacts = produced.writtenFactsDropped;
        if (droppedFacts) {
          outlines = outlines.map((planned) =>
            planned.id === safeOutline.id
              ? { ...planned, writtenFactsDropped: droppedFacts }
              : planned,
          );
        }
        if (!book && content && guideGuard) {
          const pruned = guideGuard.pruneAttempt(safeOutline, content);
          if ('drop' in pruned) {
            if (teacherReview && safeOutline.type === 'quiz') {
              await keepReviewQuiz(index, 'WB_REVIEW_QUIZ_CONTENT');
              continue;
            }
            sceneRefusalScope = null;
            dropGuideOutlines([safeOutline.id]);
            continue;
          }
          // Owner (17 Nov 2026): the engine's written questions (a proof or «إجابة ممكنة»
          // item the lesson solves) go after the checked ones, before the narration.
          content = withGuideWrittenQuestions(
            pruned.content,
            guideGuard.writtenQuestionsOf(safeOutline.id).map((question) => {
              if (!whiteboardOnly || !isMathLessonBudgetRun || !input.sourceUnits) return question;
              return {
                ...question,
                question: completeProofStem(question.question, proofStatements(input.sourceUnits)),
              };
            }),
          ) as typeof content;
        }
        // Count after guide pruning and written questions. A short attempt may
        // reflect missing evidence. Never invent a replacement or retry for it.
        if (
          whiteboardOnly &&
          isMathLessonBudgetRun &&
          isAttemptOutline(safeOutline) &&
          content &&
          'questions' in content &&
          safeOutline.quizConfig
        ) {
          const review = mathAttemptReview(
            safeOutline.keyPoints,
            safeOutline.quizConfig.questionCount,
            content.questions.length,
          );
          if (review) log.warn(`Whiteboard math attempt ${index + 1}: ${review}`);
        }
        let learnerFigures = book?.media;
        if (
          !book &&
          input.mathAttemptMedia &&
          isAttemptOutline(safeOutline) &&
          content &&
          'questions' in content
        ) {
          const { attemptMediaFor } = await import('./teaching-package/math-attempt-figures');
          const media = attemptMediaFor(
            sceneOutline,
            content.questions,
            input.mathAttemptMedia,
            sourceManifest,
            stageId,
          );
          if (!media) {
            if (!teacherReview) throw new Error('WB_SOURCE_REVIEW');
            await keepReviewQuiz(index, 'WB_REVIEW_QUIZ_SOURCE');
            continue;
          }
          learnerFigures = media;
        }
        // Review finding 1: an attempt's narration writer never reads its hidden key.
        const narrationOutline = guideGuard ? withoutHiddenAnswerKey(sceneOutline) : safeOutline;
        sceneRefusals.push(...produced.contentRefusals);
        const flowContext = prepared[index]!.flowContext;
        const regenerable = isReviewerRegenerable(safeOutline.type);
        // g5.v12 (QZ-2, decision A-32): a check quiz with no verified key is dropped as a
        // Scene. Its plan entry stays, marked, so the exact-flow gate lets its position be
        // empty and the drop is recorded; its check's try-it and solution slides stay.
        if (!content && produced.checkQuizDropped) {
          sceneRefusalScope = null;
          const sceneId = plannedSceneIdOf(index);
          outlines = outlines.map((planned) =>
            planned.id === safeOutline.id
              ? {
                  ...planned,
                  checkQuizDropped: { reason: 'unverified_answer_key' as const, sceneId },
                }
              : planned,
          );
          log.warn(
            `Scene ${index + 1}/${outlines.length} check quiz dropped (${produced.checkQuizDropped}); its position stays empty: ${safeOutline.title}`,
          );
          continue;
        }
        if (!content && input.governed && regenerable) {
          // 3 Oct 2026: a slide or quiz can be regenerated by the reviewer, so it
          // never fails the package. Its flow position is kept with a placeholder
          // built from the outline alone, and the scene is marked for regeneration.
          const failureReason = contentFailure
            ? `${contentFailure.code}${contentFailure.detail ? `: ${contentFailure.detail}` : ''}`
            : 'no scene content was returned';
          sceneIssues.push({
            code:
              contentFailure?.code === 'model-refused'
                ? 'TEACHING_MODEL_REFUSED'
                : 'GOVERNED_SCENE_GENERATION_FAILED',
            message: `the ${safeOutline.type} could not be generated (${failureReason}); a placeholder was kept`,
          });
          log.warn(
            `Scene ${index + 1}/${outlines.length} could not be generated (${failureReason}); keeping a placeholder: ${safeOutline.title}`,
          );
          content = placeholderContentFor(safeOutline, textDirection, developmentRun);
        }
        if (!content) {
          // Module 3/4 W2 (TAE-RQ-017): on a governed run a dropped Scene is a
          // dropped Flow position. Skipping it here would surface later as a
          // misattributed TEACHING_MODEL_FLOW_MISMATCH; refuse with the
          // Scene-generation code instead. Non-governed runs keep the skip.
          // (A governed *slide* never reaches here: it is kept as a placeholder
          // above. Quiz / interactive / PBL positions have no reviewer remedy yet.)
          if (input.governed) {
            const failureReason = contentFailure
              ? `${contentFailure.code}${contentFailure.detail ? `: ${contentFailure.detail}` : ''}`
              : 'no scene content was returned';
            throw new TeachingPackageError(
              'GOVERNED_SCENE_GENERATION_FAILED',
              `scene ${index + 1} (${JSON.stringify(safeOutline.title)}) could not be generated: ${failureReason}`,
              {
                outlineId: safeOutline.id,
                teachingStage: safeOutline.teachingStage,
                failureCode: contentFailure?.code,
                failureDetail: contentFailure?.detail,
              },
            );
          }
          log.warn(`Skipping scene "${safeOutline.title}" — content generation failed`);
          continue;
        }

        const sendActions = book || bankQuiz ? null : await getSceneActionsAiCall();
        // The action generator may convert a failed call to default speech.
        // Save the validated quiz content, but never commit a timeout placeholder.
        const actionsAiCall: BoardAICall | null =
          sendActions && allowPartial && safeOutline.type === 'quiz'
            ? (...args) =>
                sendActions(...args).catch((error) => {
                  quizDeadline(index, error);
                  throw error;
                })
            : sendActions;
        // Module 3/4 W2 (TAE-RQ-017): a governed run must never bind a fallback
        // Action sequence — the defaults are model-free, so they cannot be a
        // governed pedagogical result. The observer records whether THIS attempt
        // fell back; shouldRetryResult re-rolls while it did, and a fallback
        // surviving the full budget refuses with the run's own code below.
        // Non-governed callers keep today's contract exactly: first result wins.
        // C5.6: a narration that reads the previous page's narration (every Scene of a
        // serial run, a quiz of a pooled run) waits here for the pages before it.
        if (!independentSlideNarration) await commitStartedNarrations(0);
        // Page position + the previous page, so first/last-page cues, same-session
        // continuity and topic signposting exist on the server path.
        // g5.v12 (A-32): a dropped check quiz is no page the learner sees. When only check
        // quizzes follow this Scene, their content settles first (as an attempt awaits its
        // solution slides), so a dropped final quiz never hides the last page.
        if (index + 1 >= trailingCheckQuizzesFrom) {
          for (let later = index + 1; later < outlines.length; later += 1) {
            await sceneContents[later];
            assertRouteAvailable();
            assertNarrationAvailable();
          }
        }
        const pages =
          knownCheckQuizDrops.size > 0
            ? outlines.filter((planned) => !knownCheckQuizDrops.has(planned.id))
            : outlines;
        const pageIndex = (pages === outlines ? index : pages.indexOf(outlines[index]!)) + 1;
        const sceneCtx = {
          pageIndex,
          totalPages: pages.length,
          allTitles: pages.map((planned) => planned.title),
          // C5.6: a g5.v13 MATH slide reads the previous page from its outline, never its narration.
          previousSpeeches: independentSlideNarration ? [] : previousSpeeches,
          ...(independentSlideNarration ? { previousPage: previousPageOf(pages, pageIndex) } : {}),
          // C5.15 (code review HIGH-2, owner 2 Dec 2026): the C2 «taught so far» context is
          // g5.v13 only. Absent on every other run, so their narration prompt keeps its old
          // bytes (no planned-pages header, the 150-character speech tail, no earlier-pages list).
          ...(isLessonBudgetRun ? { taughtSoFar: [...taughtSoFar] } : {}),
          // GTP DG2-WP4 W3 (g5.v16 only): the plan's live questions and threads at this
          // page, read from the plan (never narration), so MATH independence is kept.
          ...(developmentRun ? { liveIntents: liveIntentsFor(pages, pageIndex) } : {}),
        };
        let actionsFellBack = false;
        let latestSceneScientificReports: ScientificIssueReportInput[] = [];
        // g5.v11 (teacher-guide plan §8.5): a narration that states a checked answer
        // before the try is asked once more with this note. Unset on every other run.
        let guideNarrationNote: string | undefined;
        // GTP DG5 T1 (g5.v16 only): the activity gate's one re-ask note. Unset on every
        // other run (the gate is null), so their prompts never change.
        let activityNarrationNote: string | undefined;
        const activityGate = actionsAiCall
          ? activityGateFor(
              input.governed?.teachingModel,
              input.subjectCode,
              guideGuard,
              safeOutline,
            )
          : null;
        const sceneIssuesBeforeActions = sceneIssues.length;
        // W6: the bank placeholder's narration is model-free and deterministic —
        // a successful Scene, never a fallback and never marked for review.
        // GT-07: a development run keeps it too, so the native visual fallback re-narrates
        // a slide with the same governed context (no other run changes).
        if (options.postNarrationTrim || developmentRun) {
          sceneNarrationContextByOutlineId.set(safeOutline.id, {
            narrationOutline,
            safeOutline,
            content,
            sceneCtx,
            flowContext,
            resolvedSkills,
            bookPartOpener,
            hasSlideImages,
            slideImages,
          });
        }
        // C5.6: the note reads the canvas only, so it is taken as soon as the canvas is final;
        // the next page's context is the one the serial loop built.
        taughtSoFar.push(
          taughtPageNote({
            page: pageIndex,
            title: safeOutline.title,
            type: safeOutline.type,
            contentRole: safeOutline.contentRole,
            content,
          }),
        );
        // C5.6: this Scene's narration runs with its own scope, refusal scope and ledger-row
        // id, so the loop's "current Scene" pointers are never read by a pooled call.
        const narrationHolder = {
          scope: sceneRefusalScope,
          sceneId: plannedSceneIdOf(index),
          actionsAttempt: { id: null as string | null },
        };
        const recordNarrationIssues = (codes: readonly string[]) =>
          recordSceneActionsIssues(codes, narrationHolder.actionsAttempt);
        const produceActions = async () =>
          !actionsAiCall
            ? bankQuizActions(input.language, input.subjectCode)
            : await generateRegisterCompliantActions(
                async (correctiveContext) => {
                  let attemptProducedFallback = false;
                  latestSceneScientificReports = [];
                  const generated = await withGenerationRetry(
                    () => {
                      attemptProducedFallback = false;
                      latestSceneScientificReports = [];
                      return generateSceneActions(
                        narrationOutline,
                        content,
                        actionsAiCall,
                        buildSceneActionsOptions({
                          sceneCtx,
                          safeOutline,
                          flowContext,
                          resolvedSkills,
                          bookPartOpener,
                          hasSlideImages,
                          slideImages,
                          correctiveParts: [
                            guideNarrationNote,
                            activityNarrationNote,
                            correctiveContext,
                          ],
                          pageOpeners: independentSlideNarration,
                          onScientificIssueReports: (reports) => {
                            latestSceneScientificReports = reports;
                          },
                          onFallback: (info) => {
                            attemptProducedFallback = true;
                            latestSceneScientificReports = [];
                            log.warn(
                              `Scene "${safeOutline.title}" actions fell back (${info.code}) on a governed run`,
                            );
                          },
                        }),
                      );
                    },
                    {
                      label: `scene ${index + 1}/${outlines.length} actions`,
                      ...(input.governed ? { maxRetries: 0 } : {}),
                      ...(input.governed
                        ? {
                            shouldRetryResult: () =>
                              attemptProducedFallback && routeFailure === null,
                          }
                        : {}),
                      onRetry: (event) => reportSceneRetry('actions', event),
                    },
                  );
                  // The Action generator falls back to a model-free sequence on a call
                  // failure; on a routed run a failed ROUTE must fail the run instead.
                  assertRouteAvailable();
                  // 3 Oct 2026: a governed fallback no longer fails the package — the
                  // model-free sequence is kept and the scene is marked for the reviewer.
                  actionsFellBack = Boolean(input.governed) && attemptProducedFallback;
                  return generated;
                },
                registerPolicy,
                {
                  title: safeOutline.title,
                  outlineId: safeOutline.id,
                  readingSources: citedReadings(safeOutline, input.sourceUnits),
                },
                { outline: narrationOutline, ctx: sceneCtx },
                input.governed
                  ? (error) => void sceneIssues.push({ code: error.code, message: error.message })
                  : undefined,
                // g5.v10: the narration is checked against this slide's own canvas;
                // what is still wrong after the last attempt marks the scene.
                learnerFirstNarrationCheck(
                  input.learnerFirst && safeOutline.type === 'slide',
                  content,
                  (issues) =>
                    sceneIssues.push(
                      ...issues.map((issue) => ({
                        code: issue.code,
                        message: `learner-first narration check: ${issue.evidence}`,
                      })),
                    ),
                  safeOutline.contentRole,
                ),
                recordNarrationIssues,
                isLessonBudgetRun
                  ? {
                      canvasText: [
                        narrationOutline.title,
                        ...(narrationOutline.keyPoints ?? []),
                        ...(narrationOutline.narrationPoints ?? []),
                        JSON.stringify(content ?? ''),
                      ].join('\n'),
                    }
                  : undefined,
              );
        // C5.6: the narration, with every check and the guide-answer re-ask it always had.
        // GTP DG5 T1 (H-1, g5.v16 only): every narration this Scene keeps passes the
        // activity gate first (one re-ask with a codes-only note, then the failing pause or
        // activity leaves and the speech stays), so the guide-answer check below always
        // judges gated actions. A null gate (every other run), or a narration with nothing
        // to judge: `null`, so the caller keeps its actions with no extra await (the run's
        // pooled narrations keep their exact interleaving).
        // GTP fix-plan V1.1 F4-review m1: the probe reads what `check` drops or labels in
        // place (tag, rationale, authored practice) and hands its round to the settle, so
        // those advisory codes are recorded (a mutating `check` probe hid them).
        // F4-review m2: `reask: false` on the guide-leak re-narration (no second gate re-ask).
        // V11-02 / C-R: preserve required assessment obligations across re-ask and guide-leak
        // re-narration so a second narration cannot silently drop or retype them.
        let requiredObligations: RequiredAssessmentObligation[] = [];
        const gateActivities = (produced: Action[], reask = true): Promise<Action[]> | null => {
          const producedRequired = requiredAssessmentObligationsOf(
            produced,
            safeOutline,
            activityGate?.bindableItems,
          );
          if (requiredObligations.length === 0 && producedRequired.length > 0) {
            requiredObligations = producedRequired;
          }
          const first = probeActivityGate(activityGate, produced, { requiredObligations });
          return !first
            ? null
            : settleActivityGate(
                activityGate,
                produced,
                async (correction) => {
                  activityNarrationNote = correction;
                  // The first narration's open issues are not the kept narration's.
                  sceneIssues.length = sceneIssuesBeforeActions;
                  try {
                    return await produceActions();
                  } finally {
                    activityNarrationNote = undefined;
                  }
                },
                {
                  onCodes: (codes) => recordNarrationIssues(codes),
                  // F4-review M1: a recheck-only removal is an advisory note, never a block.
                  onStripped: (findings) => void sceneIssues.push(activityRemovalIssue(findings)),
                  // GTP fix-plan V1.1 C1-refusal / V11-02: a required activity kept unscored
                  // or dropped/retyped/stripped stays blocking with persisted obligations.
                  onAuthorityMissing: (findings, unresolved) =>
                    void sceneIssues.push(activityAuthorityMissingIssue(findings, unresolved)),
                },
                { first, reask, requiredObligations },
              );
        };
        const narrate = async () => {
          let actions = await produceActions();
          const gated = gateActivities(actions);
          if (gated) actions = await gated;
          // g5.v11 (plan §8.5): a try-it slide's or an attempt's narration never states a
          // checked answer. One more narration with a correction naming no value; still
          // stating it (D-19) → an attempt gets the model-free narration, a try-it slide
          // keeps its own (marked for the reviewer). Nothing leaves the lesson for a narration.
          if (actionsAiCall && guideGuard?.planOf(safeOutline.id)) {
            const leaks = guideGuard.checkNarration(safeOutline, actions);
            if (leaks.length > 0) {
              await recordNarrationIssues(['GUIDE_ANSWER_LEAK']);
              log.warn(
                `Scene "${safeOutline.title}" narration states a checked answer before the try; asking once more`,
              );
              guideNarrationNote = guideGuard.correction(safeOutline, leaks);
              // The first narration's open issues are not the kept narration's.
              sceneIssues.length = sceneIssuesBeforeActions;
              actions = await produceActions();
              const regated = gateActivities(actions, false);
              if (regated) actions = await regated;
              const left = guideGuard.checkNarration(safeOutline, actions);
              if (left.length > 0) {
                await recordNarrationIssues(['GUIDE_ANSWER_LEAK']);
                if (guideGuard.settleNarration(safeOutline, left) === 'model_free') {
                  sceneIssues.length = sceneIssuesBeforeActions;
                  actionsFellBack = false;
                  actions = bankQuizActions(input.language, input.subjectCode);
                } else {
                  // Re-review finding 5c: a slide's narration still stating it is kept and
                  // marked, so the reviewer's fix loop sees that slide.
                  sceneIssues.push(guideLeakIssue(left));
                }
              }
            }
          }
          return actions;
        };
        // C5.6: the commit, exactly as the serial loop ended a Scene.
        const commit = async (actions: Action[]) => {
          // Experiment C5.17 (owner, 2 Dec 2026), g5.v13 only: a narration that never names
          // the key concept its slide introduces is noted (advisory: no retry, no block).
          const narratedKeyConcept =
            input.definitionKeyConcepts && safeOutline.type === 'slide'
              ? keyConceptHeadingOf(safeOutline)
              : undefined;
          if (
            narratedKeyConcept &&
            keyConceptTitleNotSaid(
              actions.flatMap((action) =>
                action.type === 'speech' && typeof action.text === 'string' ? [action.text] : [],
              ),
              narratedKeyConcept,
            )
          ) {
            sceneIssues.push(keyConceptTitleNotSaidIssue(narratedKeyConcept));
          }
          if (actionsFellBack) {
            sceneIssues.push({
              code: 'GOVERNED_ACTION_GENERATION_FAILED',
              message:
                'the narration and actions could not be generated; a default narration was kept',
            });
          }
          log.info(`Scene "${safeOutline.title}": ${actions.length} actions`);

          let sceneId: string | null = null;
          let assemblyFailure: string | undefined;
          // The id its model calls were recorded under (S8-O1). A failed first assembly
          // created nothing, so the placeholder below reuses it. Never a reason to lose the
          // slide: an id already on the stage (not expected, ids are per position) gives way
          // to a fresh one, and only the ledger link is lost.
          let plannedSceneId: string | undefined = plannedSceneIdOf(index);
          if (store.getState().scenes.some((existing) => existing.id === plannedSceneId)) {
            log.warn(
              `Scene "${safeOutline.title}": planned id ${plannedSceneId} is already on the stage; a fresh id is used`,
            );
            plannedSceneId = undefined;
          }
          try {
            // Attach only at assembly, after narration. Ignore media supplied
            // in model output and never copy the solution board into a quiz.
            const delivered =
              'questions' in content
                ? {
                    ...content,
                    questions: content.questions.map((q, i) => {
                      const clean = { ...q };
                      Reflect.deleteProperty(clean, 'attemptFigures');
                      const paths = learnerFigures?.[i];
                      return paths?.length
                        ? { ...clean, attemptFigures: paths.map((src) => ({ src })) }
                        : clean;
                    }),
                  }
                : content;
            sceneId = createSceneWithActions(safeOutline, delivered, actions, api, plannedSceneId);
          } catch (error) {
            // A governed slide/quiz whose generated content cannot be assembled
            // (e.g. invalid slide semantics) is kept as a placeholder instead of
            // failing the package; anything else keeps today's contract.
            if (!input.governed || !regenerable) throw error;
            assemblyFailure = error instanceof Error ? error.message : String(error);
          }
          if (!sceneId && teacherReview && safeOutline.type === 'quiz') {
            await keepReviewQuiz(index, 'WB_REVIEW_QUIZ_STRUCTURE');
            return;
          }
          if (!sceneId && input.governed && regenerable) {
            sceneIssues.push({
              code: 'GOVERNED_SCENE_GENERATION_FAILED',
              message: `the generated ${safeOutline.type} could not be assembled (${assemblyFailure ?? 'scene creation failed'}); a placeholder was kept`,
            });
            log.warn(
              `Scene "${safeOutline.title}" could not be assembled; keeping a placeholder for review`,
            );
            sceneId = createSceneWithActions(
              safeOutline,
              placeholderContentFor(safeOutline, textDirection, developmentRun),
              actions,
              api,
              plannedSceneId,
            );
          }
          if (!sceneId) {
            log.warn(`Skipping scene "${safeOutline.title}" — scene creation failed`);
            // A serial run gave the next page this note only once the Scene existed.
            if (!slideNarrationIndependent) taughtSoFar.pop();
            return;
          }
          if (bankQuiz) markBankQuizScene(store, sceneId);
          if (produced.auditedDigests && !assemblyFailure) {
            const audited = store.getState().scenes.find(({ id }) => id === sceneId);
            if (audited) audited.auditedQuestions = produced.auditedDigests;
          }
          if (!actionsFellBack && latestSceneScientificReports.length > 0) {
            sceneScientificReports.set(sceneId, latestSceneScientificReports);
          }

          if (sceneRefusals.length > 0) {
            refusedScenes += 1;
            firstRefusal ??= sceneRefusals[0];
            if (!sceneIssues.some((issue) => issue.code === 'TEACHING_MODEL_REFUSED')) {
              sceneIssues.push({
                code: 'TEACHING_MODEL_REFUSED',
                message: `the AI refused part of this ${safeOutline.type} (${sceneRefusals[0]!.message}); defaults were kept`,
              });
            }
          }
          // (`sceneRefusalScope` is not cleared here: the head of every iteration and the
          // end of the loop set it, and a pooled commit must not touch a later Scene's.)
          if (sceneIssues.length > 0) {
            markSceneIssues(store, sceneId, sceneIssues);
            log.warn(
              `Scene "${safeOutline.title}" kept with ${sceneIssues.length} generation issue(s) for review: ${sceneIssues
                .map((issue) => issue.code)
                .join(', ')}`,
            );
          }

          if (!assemblyFailure && !contentFailure && !sceneIssues.length) {
            await quizRecovery.get(plannedSceneIdOf(index))?.commit();
          }
          generatedScenes += 1;
          previousSpeeches = actions.flatMap((action) =>
            action.type === 'speech' && typeof action.text === 'string' ? [action.text] : [],
          );
          const progressEnd = 30 + Math.floor(((index + 1) / Math.max(outlines.length, 1)) * 60);
          await options.onProgress?.({
            step: 'generating_scenes',
            progress: Math.min(bumpProgress(progressEnd), 90),
            message: `Generated ${generatedScenes}/${outlines.length} scenes`,
            scenesGenerated: generatedScenes,
            totalScenes: outlines.length,
          });
        };
        const narration = narrationPool.run(() =>
          contentRefusalScopes.run(narrationHolder, narrate),
        );
        if (allowPartial && safeOutline.type === 'quiz') {
          // Whiteboard quizzes always commit serially, before the next board.
          const actions = await narration.catch((error) => {
            if (quizDeadline(index, error)) return null;
            throw error;
          });
          assertRouteAvailable();
          if (retainQuizGap(index)) {
            taughtSoFar.pop();
            sceneNarrationContextByOutlineId.delete(safeOutline.id);
            continue;
          }
          await commit(actions!);
          continue;
        }
        // C5.6: a failed narration is observed at once (no further narration or Scene
        // starts) and thrown in plan order when this Scene's commit is reached.
        narration.catch((error) => {
          narrationFailure ??= error;
          narrationStopped = true;
        });
        pendingNarrationCommits.push(async () => commit(await narration));
        await commitStartedNarrations(independentSlideNarration ? narrationLag : 0);
      }
      await commitStartedNarrations(0);
      assertRouteAvailable();
      // With only timeouts even an empty stage can be resumed by explicit
      // confirmation. A failed-plan retry would inherit the spent allowances.
      // A board without a safe place waits for staff in the same way.
      const onlyTimeouts = hasWriterTimeout && !hasOtherFailure;
      if (
        failedWriter &&
        (!allowPartial ||
          (!store.getState().scenes.length &&
            !onlyTimeouts &&
            !hasBoardCorrection &&
            !pendingWhiteboard.some((p) => p.completedSections?.length || boardAction(p.reason))))
      )
        throw failedWriter;
    } finally {
      // Normal end or a throw out of the loop: no prefetched Scene starts after it.
      contentStopped = true;
      narrationStopped = true;
      loopSceneId = null;
      if (quizRecovery.size) await Promise.allSettled(sceneContents);
      if (whiteboardCandidates.size) {
        await Promise.allSettled(whiteboardCandidates.values());
      }
    }

    sceneRefusalScope = null;
    // Every generated scene refused is not a scene problem — it is the route
    // (e.g. a rejected request for every call): fail the run as before.
    const freshCount = outlines.length - retainedSceneIds.size;
    if (input.governed && firstRefusal && refusedScenes >= freshCount) throw firstRefusal;

    // g5.v11: a dropped outline leaves the persisted plan too, so no outline is left
    // without its Scene and no media is made for it. Never set on any other run.
    if (droppedGuideOutlines.size > 0) {
      outlines = outlines.filter((outline) => !droppedGuideOutlines.has(outline.id));
    }

    const scenes = store.getState().scenes;
    for (const scene of scenes) {
      const codes = scene.outlineId && adviceById.get(scene.outlineId);
      if (codes) markSceneIssues(store, scene.id, [...codes].map(teacherIssue));
    }
    // On a `scenes` resume only the newly generated Scenes need source-visual
    // precedence, media and narration audio; retained Scenes already have them.
    const freshScenes = resumeScenes
      ? scenes.filter((scene) => !retainedSceneIds.has(scene.id))
      : scenes;
    const freshOutlines = resumeScenes
      ? outlines.filter((outline) => !retainedByOutline.has(outline.id))
      : outlines;
    const availableOutlines = pendingWhiteboard.length
      ? freshOutlines.filter((o) => freshScenes.some((s) => s.outlineId === o.id))
      : freshOutlines;
    log.info(`Pipeline complete: ${scenes.length} scenes generated`);

    if (scenes.length === 0 && !pendingWhiteboard.length) {
      throw new Error('No scenes were generated');
    }

    // Per-visual-need source-visual precedence (plan §4.3.6): for each slide
    // scene, generated-image placeholders compete with the outline's unplaced
    // selected source visuals — the source visual wins that visual need and
    // its generation request is dropped; UNRELATED placeholder needs beyond
    // the selected source visuals keep their requests. AI image generation is
    // never disabled globally or per outline.
    if (Object.keys(sourceServingMapping).length > 0) {
      applySourceVisualPrecedence(freshScenes, availableOutlines, sourceServingMapping);
    }

    // Q-11: no Quran or hadith text ever reaches an image or video prompt, and
    // a prompt about scripture asks for no scripture in the picture.
    if (input.sacredText) {
      const stripped = stripSacredTextFromMediaRequests(freshOutlines, input.sacredText.quotes);
      if (stripped > 0) log.warn(`Removed sacred text from ${stripped} media prompt(s)`);
    }

    // Phase: Media generation (after all scenes generated)
    // Whiteboard jobs keep approved source visuals above, including in an
    // isolated evaluation without an active production job clock.
    if (!whiteboardOnly && (input.enableImageGeneration || input.enableVideoGeneration)) {
      await options.onProgress?.({
        step: 'generating_media',
        progress: 90,
        message: 'Generating media files',
        scenesGenerated: scenes.length,
        totalScenes: outlines.length,
      });

      try {
        const mediaMap = await generateMediaForClassroom(freshOutlines, stageId, options.baseUrl, {
          // Embedded-text policy from the Stage's AUTHORITATIVE direction only.
          textPolicy: resolveImageTextPolicy(stage.textDirection),
          withholdUnscreenedVideo: Boolean(input.governed),
          usageScope: input.attribution
            ? {
                tenantId: input.attribution.tenantId,
                learningItemId: input.attribution.learningItemId,
                generationAttemptId: input.attribution.generationAttemptId,
              }
            : undefined,
        });
        replaceMediaPlaceholders(scenes, mediaMap);
        log.info(`Media generation complete: ${Object.keys(mediaMap).length} files`);
      } catch (err) {
        log.warn('Media generation phase failed, continuing:', err);
      }
    }

    // Only a screened-and-approved visual is mapped above. A placeholder that is
    // still unmapped here (generation failed, or every attempt was rejected /
    // unresolved) must not survive into the persisted Stage as a skeleton.
    const withheld = dropUnmappedMediaPlaceholders(scenes);
    if (withheld.size > 0) {
      log.warn(
        `Removed unmapped media placeholders from ${withheld.size} scene(s): ${[...withheld.values()].flat().join(', ')}`,
      );
    }

    // RSS 7.5.7 — a slide whose PLANNED visual was just withheld must not end
    // bare: regenerate it once with the native-elements fallback (and its
    // narration, since element ids change). Still missing → the generator
    // throws the typed ORIENTATION_VISUAL_MISSING; it is never a log line.
    for (const sceneId of withheld.keys()) {
      // S8-O1: this native re-generation's content and narration calls name the Scene.
      loopSceneId = sceneId;
      const scene = scenes.find((item) => item.id === sceneId);
      const planned = outlines.find((item) => item.id === scene?.outlineId);
      if (!scene || !planned || scene.content.type !== 'slide') continue;
      const canvas = scene.content.canvas;
      if (!plannedVisualIssue(planned.visualPlan, canvas.elements as never)) continue;
      log.warn(`Scene "${scene.title}" lost its planned visual; regenerating with native elements`);
      const nativeOutline = {
        ...planned,
        mediaGenerations: undefined,
        visualPlan: { mode: 'native' as const },
      };
      const contentCall = await resolveSceneContentCall('slide');
      const nativeIssues: SceneGenerationIssue[] = [];
      const nativeRefusals: TeachingModelUnavailableError[] = [];
      sceneRefusalScope = input.governed ? { refusals: nativeRefusals } : null;
      // GT-07 (g5.v16 only): the slide's own governed context from its normal generation
      // (Flow position, resolved Skills, source boundary, page context and live intents).
      // Every other run: undefined, so its native calls keep today's inputs exactly.
      const nativeGoverned = developmentRun
        ? (sceneNarrationContextByOutlineId.get(planned.id) ?? {
            narrationOutline: planned,
            safeOutline: planned,
            content: null as never,
            // A slide with no saved context (kept from an earlier part of the run): its
            // page and the plan's live intents, read from the plan; and, by the run's own
            // rules (GT-07 challenge 2), the narration before it — none and the previous
            // page from its outline on an independent MATH run, else the previous Scene's
            // speech — and the «taught so far» notes of the earlier pages on a budget run.
            sceneCtx: (() => {
              const pageIndex = outlines.findIndex((o) => o.id === planned.id) + 1;
              const before = scenes[scenes.findIndex((item) => item.id === scene.id) - 1];
              return {
                pageIndex,
                totalPages: outlines.length,
                allTitles: outlines.map((o) => o.title),
                previousSpeeches:
                  slideNarrationIndependent || !before ? [] : spokenTexts(before.actions ?? []),
                ...(slideNarrationIndependent
                  ? { previousPage: previousPageOf(outlines, pageIndex) }
                  : {}),
                ...(isLessonBudgetRun
                  ? { taughtSoFar: taughtSoFar.filter((note) => note.page < pageIndex) }
                  : {}),
                liveIntents: liveIntentsFor(outlines, pageIndex),
              };
            })(),
            flowContext: resolveGovernedSceneFlowContext(input.governed, planned),
            resolvedSkills,
            bookPartOpener,
            hasSlideImages: false,
            slideImages: undefined,
          })
        : undefined;
      let regenerated: Awaited<ReturnType<typeof generateSceneContent>> = null;
      try {
        regenerated = await generateSceneContent(nativeOutline, contentCall.aiCall, {
          ...(nativeGoverned
            ? {
                flowContext: nativeGoverned.flowContext,
                allowProceduralSkill: vocationalActive,
                ...(nativeGoverned.resolvedSkills
                  ? { resolvedSkills: nativeGoverned.resolvedSkills }
                  : {}),
                ...(input.sourceUnits?.length ? { sourceUnits: input.sourceUnits } : {}),
                // GT-07 challenge 2: the normal content call's widget ban and book-grounded
                // questions (a check slide sets its check's own book lines).
                ...(input.prohibitedWidgetTypes?.length
                  ? { prohibitedWidgetTypes: input.prohibitedWidgetTypes }
                  : {}),
                ...(input.sourceUnits?.length && input.bookGroundedQuestions
                  ? { bookGroundedQuestions: input.bookGroundedQuestions }
                  : {}),
              }
            : {}),
          agents,
          languageDirective,
          ...(textDirection !== undefined ? { textDirection } : {}),
          editDirective: NATIVE_VISUAL_DIRECTIVE,
          baselineContent: { elements: canvas.elements as never, background: canvas.background },
          ...(input.visibleWorkingSteps ? { visibleWorkingSteps: true } : {}),
          ...(input.learnerFirst ? { learnerFirst: true } : {}),
          ...(bookPartOpener ? { bookPartOpener: true } : {}),
          ...(sacredPrompt ? { sacredText: sacredPrompt } : {}),
          ...(input.governed ? { onVisualIssue: (issue) => void nativeIssues.push(issue) } : {}),
        });
      } catch (error) {
        assertRouteAvailable();
        if (!(error instanceof TeachingModelUnavailableError) || error.retryable) throw error;
        if (!input.governed) throw error;
        nativeIssues.push({ code: 'TEACHING_MODEL_REFUSED', message: error.message });
      }
      assertRouteAvailable();
      // g5.v11 (review finding 2): the native re-generation is checked like the first
      // one; a slide that now disagrees with (or states) a checked answer is not taken.
      const nativeGuard = input.guideAnswerGuard?.planOf(planned.id)
        ? input.guideAnswerGuard
        : undefined;
      const keepGuidedOriginal = (what: string) => {
        log.warn(
          `Scene "${scene.title}" native regeneration ${what} its checked answers; the original slide is kept`,
        );
        if (input.governed) {
          markSceneIssues(store, scene.id, [
            {
              code: 'ORIENTATION_VISUAL_MISSING',
              message: `the planned visual is missing: the native regeneration ${what} the checked answers`,
            },
          ]);
        }
        sceneRefusalScope = null;
      };
      if (
        nativeGuard &&
        regenerated &&
        'elements' in regenerated &&
        nativeIssues.length === 0 &&
        nativeGuard.checkContent(planned, regenerated).length > 0
      ) {
        keepGuidedOriginal('disagrees with');
        continue;
      }
      if (!regenerated || !('elements' in regenerated) || nativeIssues.length > 0) {
        const message = nativeIssues[0]?.message ?? 'native regeneration produced no slide';
        if (!input.governed) throw new OrientationVisualMissingError(scene.title, message);
        // 3 Oct 2026: keep the slide exactly as it was (elements and actions
        // still agree) and mark it; the reviewer regenerates it.
        markSceneIssues(store, scene.id, [
          {
            code:
              nativeIssues[0]?.code === 'TEACHING_MODEL_REFUSED'
                ? 'TEACHING_MODEL_REFUSED'
                : 'ORIENTATION_VISUAL_MISSING',
            message: `the planned visual is missing: ${message}`,
          },
        ]);
        log.warn(`Scene "${scene.title}" kept without its planned visual for review`);
        sceneRefusalScope = null;
        continue;
      }
      const nativeActionsAiCall = await getSceneActionsAiCall();
      const nativeRegisterIssues: SceneGenerationIssue[] = [];
      // GT-07 challenge 2 (g5.v16 only): the last narration attempt's reports and fallback,
      // kept as the normal narration keeps them (reset on every attempt).
      let nativeScientificReports: ScientificIssueReportInput[] = [];
      let nativeFellBack = false;
      const nativeActions = await generateRegisterCompliantActions(
        (correctiveContext) => {
          if (nativeGoverned) {
            nativeScientificReports = [];
            nativeFellBack = false;
          }
          // GT-07 (g5.v16 only): the SAME options builder as the slide's normal narration
          // (Flow, Skills, source, live intents, MATH independence, development verbs).
          return nativeGoverned
            ? generateSceneActions(
                nativeOutline,
                regenerated,
                nativeActionsAiCall,
                buildSceneActionsOptions({
                  sceneCtx: nativeGoverned.sceneCtx,
                  safeOutline: nativeGoverned.safeOutline,
                  flowContext: nativeGoverned.flowContext,
                  resolvedSkills: nativeGoverned.resolvedSkills,
                  bookPartOpener: nativeGoverned.bookPartOpener,
                  hasSlideImages: nativeGoverned.hasSlideImages,
                  slideImages: nativeGoverned.slideImages,
                  correctiveParts: [correctiveContext],
                  // GT-07 challenge 2: the normal call's opener line (a MATH slide's
                  // independent narration) and its report and fallback callbacks.
                  pageOpeners: slideNarrationIndependent,
                  onScientificIssueReports: (reports) => {
                    nativeScientificReports = reports;
                  },
                  onFallback: (info) => {
                    nativeFellBack = true;
                    nativeScientificReports = [];
                    log.warn(
                      `Scene "${scene.title}" native re-narration fell back (${info.code}) on a governed run`,
                    );
                  },
                }),
              )
            : generateSceneActions(nativeOutline, regenerated, nativeActionsAiCall, {
                agents,
                languageDirective,
                ...(registerPolicy ? { spokenLanguagePolicy: registerPolicy.directive } : {}),
                ...(spokenScript ? { spokenScript } : {}),
                ...(correctiveContext ? { correctiveContext } : {}),
                ...(input.sourceUnits?.length ? { sourceUnits: input.sourceUnits } : {}),
                ...(sacredPrompt ? { sacredText: sacredPrompt } : {}),
                ...(input.learnerFirst ? { learnerFirst: true } : {}),
                ...(bookPartOpener ? { bookPartOpener: true } : {}),
                ...(input.boardTeaching ? { boardTeaching: true } : {}),
                // GTP DG4-L2: the same guard profile (the native re-narration has no Flow).
                ...(input.boardTeaching && input.boardV16
                  ? {
                      boardV16: true as const,
                      onBoardFindings: (findings: BoardGuardFindingsInput) =>
                        boardGuardFindings.set(planned.id, findings),
                    }
                  : {}),
                // GTP final review fix 3: no Flow here, so the version is passed explicitly.
                ...(allowsDevelopmentVisualActions(input.governed?.teachingModel)
                  ? { developmentActions: true as const }
                  : {}),
              });
        },
        registerPolicy,
        {
          title: scene.title,
          outlineId: planned.id,
          readingSources: citedReadings(planned, input.sourceUnits),
        },
        undefined,
        input.governed
          ? (error) => void nativeRegisterIssues.push({ code: error.code, message: error.message })
          : undefined,
        learnerFirstNarrationCheck(
          input.learnerFirst,
          regenerated,
          (issues) =>
            nativeRegisterIssues.push(
              ...issues.map((issue) => ({
                code: issue.code,
                message: `learner-first narration check: ${issue.evidence}`,
              })),
            ),
          nativeOutline.contentRole,
        ),
        recordSceneActionsIssues,
      );
      assertRouteAvailable();
      sceneRefusalScope = null;
      if (nativeRefusals.length > 0) {
        // The narration call was refused: keep the slide as it was, marked.
        markSceneIssues(store, scene.id, [
          {
            code: 'TEACHING_MODEL_REFUSED',
            message: `the planned visual is missing; the AI refused its narration (${nativeRefusals[0]!.message})`,
          },
        ]);
        continue;
      }
      if (nativeGuard && nativeGuard.checkNarration(planned, nativeActions).length > 0) {
        keepGuidedOriginal('narration states');
        continue;
      }
      const nativeContent = nativeGuard
        ? nativeGuard.cleanWording(planned, regenerated)
        : regenerated;
      // GTP DG5 T1 (g5.v16 only): the native re-narration passes the activity gate too
      // (no re-ask: what fails leaves, the speech stays). Null gate: the SAME actions.
      const nativeGated = stripActivityGate(
        activityGateFor(input.governed?.teachingModel, input.subjectCode, nativeGuard, planned),
        nativeActions as never,
        {
          requiredObligations: requiredAssessmentObligationsOf(scene.actions as Action[], planned),
        },
      );
      // GT-05: an activity kept unscored (no key authority) is no scene issue.
      const nativeRemoved = removalFindings(nativeGated.findings);
      if (nativeRemoved.length > 0) {
        // F4-review M1: a recheck-only removal is an advisory note, never a block.
        nativeRegisterIssues.push(activityRemovalIssue(nativeRemoved));
      }
      // GTP fix-plan V1.1 C1-refusal: a required activity kept unscored blocks validation.
      if (nativeGated.authorityMissing.length > 0) {
        nativeRegisterIssues.push(activityAuthorityMissingIssue(nativeGated.authorityMissing));
      }
      // C1-refusal (lead ruling 3): an optional activity kept as practice records its code.
      if (nativeGated.ungradedPractice.length > 0) {
        await recordSceneActionsIssues([ACTIVITY_UNGRADED_PRACTICE]);
      }
      // GTP fix-plan V1.1 D3-review m4: a dropped misplaced recognition tag (advisory).
      if (nativeGated.tagsDropped) {
        await recordSceneActionsIssues([ACTIVITY_OPTION_TAG_DROPPED]);
      }
      // GTP fix-plan V1.1 D1-review (F4 Minor 4): a dropped leaking option rationale (advisory).
      if (nativeGated.rationalesDropped) {
        await recordSceneActionsIssues([ACTIVITY_OPTION_RATIONALE_DROPPED]);
      }
      // GT-07 (g5.v16 only): the repair must keep the slide's tagged question or thread;
      // a drop is marked for the reviewer (the new elements need the new narration).
      if (nativeGoverned) {
        const dropped = droppedIntentIds(
          outlines,
          planned.id,
          spokenTextOf(scene.actions as never),
          spokenTextOf(nativeGated.actions as never),
        );
        if (dropped.length > 0) nativeRegisterIssues.push(intentDroppedIssue(dropped));
      }
      // Elements and actions are replaced together, only once both exist, so a
      // kept scene never pairs new element ids with old cues.
      canvas.elements = nativeContent.elements as never;
      scene.actions = nativeGated.actions as never;
      if (nativeGoverned) {
        // GT-07 challenge 2: as the normal narration — a fallback is marked for the reviewer,
        // and the scene's reports are the ones of the narration it now carries.
        if (nativeFellBack) {
          nativeRegisterIssues.push({
            code: 'GOVERNED_ACTION_GENERATION_FAILED',
            message:
              'the narration and actions could not be generated; a default narration was kept',
          });
        }
        if (!nativeFellBack && nativeScientificReports.length > 0) {
          sceneScientificReports.set(scene.id, nativeScientificReports);
        } else {
          sceneScientificReports.delete(scene.id);
        }
      }
      if (nativeRegisterIssues.length > 0) markSceneIssues(store, scene.id, nativeRegisterIssues);
    }
    loopSceneId = null;

    if (input.guideAnswerGuard) {
      // Lesson 2-5 (17 Nov 2026): an exercise solution slide's title names exactly the
      // exercises its canvas solves (scene 35 kept «حل التمارين ٤–٦» over ex 20 alone);
      // the persisted plan says the same.
      for (const scene of freshScenes) {
        if (scene.type !== 'slide' || scene.content.type !== 'slide') continue;
        const retitled = retitledExerciseSolution(scene.title, scene.content.canvas);
        if (!retitled) continue;
        log.warn(
          `Exercise solution slide ${scene.outlineId ?? scene.id} retitled to the exercises it solves`,
        );
        scene.title = retitled.title;
        scene.content.canvas = retitled.content;
        outlines = outlines.map((outline) =>
          outline.id === scene.outlineId ? { ...outline, title: retitled.title } : outline,
        );
      }
    }

    // F4 / W5 (g5.v13 only): optional single narration-trim pass on slides > 220 words
    // when estimated explanation duration exceeds 20 min, before action repair and TTS.
    if (options.postNarrationTrim) {
      await options.postNarrationTrim({
        scenes,
        outlines,
        regenerateNarration: async (scene, outline, fixNote) => {
          if (scene.type !== 'slide' || scene.content?.type !== 'slide') return null;
          const actionsAiCall = await getSceneActionsAiCall();
          const saved = sceneNarrationContextByOutlineId.get(outline.id);
          const idx = outlines.findIndex((o) => o.id === outline.id);
          const sceneCtx = saved?.sceneCtx ?? {
            pageIndex: (idx >= 0 ? idx : 0) + 1,
            totalPages: outlines.length,
            allTitles: outlines.map((o) => o.title),
            previousSpeeches: [],
          };
          const safeOutline = saved?.safeOutline ?? outline;
          const narrationOutline = saved?.narrationOutline ?? outline;
          const sceneContent = saved?.content ?? scene.content.canvas;
          const flowContext =
            saved?.flowContext ?? resolveGovernedSceneFlowContext(input.governed, safeOutline);
          const resolvedSkills = saved?.resolvedSkills;
          const bookPartOpener = saved?.bookPartOpener ?? false;
          const hasSlideImages = saved?.hasSlideImages ?? false;
          const slideImages = saved?.slideImages ?? [];

          let validatorFailed = false;
          let fellBack = false;
          // C5.6: the trim calls may run side by side; each keeps its own row id, and its
          // ledger row stays without a Scene, as the trim's rows always were.
          const trimNarrationScope = {
            scope: null,
            sceneId: null,
            actionsAttempt: { id: null as string | null },
          };
          try {
            const trimmed = await contentRefusalScopes.run(trimNarrationScope, () =>
              generateRegisterCompliantActions(
                async (correctiveContext) => {
                  fellBack = false;
                  return generateSceneActions(
                    narrationOutline,
                    sceneContent,
                    actionsAiCall,
                    buildSceneActionsOptions({
                      sceneCtx,
                      safeOutline,
                      flowContext,
                      resolvedSkills,
                      bookPartOpener,
                      hasSlideImages,
                      slideImages,
                      correctiveParts: [fixNote, correctiveContext],
                      onFallback: (info) => {
                        fellBack = true;
                        log.warn(
                          `Scene "${safeOutline.title}" narration trim fell back (${info.code}); keeping original narration`,
                        );
                      },
                    }),
                  );
                },
                registerPolicy,
                {
                  title: safeOutline.title,
                  outlineId: safeOutline.id,
                  readingSources: citedReadings(safeOutline, input.sourceUnits),
                },
                { outline: narrationOutline, ctx: sceneCtx },
                (error) => {
                  validatorFailed = true;
                  log.warn(
                    `Scene "${safeOutline.title}" narration trim failed register check (${error.code}); keeping original narration`,
                  );
                },
                learnerFirstNarrationCheck(
                  input.learnerFirst && safeOutline.type === 'slide',
                  sceneContent,
                  (issues) => {
                    if (issues.length > 0) {
                      validatorFailed = true;
                      log.warn(
                        `Scene "${safeOutline.title}" narration trim failed learner-first check (${issues.map((i) => i.code).join(', ')}); keeping original narration`,
                      );
                    }
                  },
                  safeOutline.contentRole,
                ),
                (codes) => recordSceneActionsIssues(codes, trimNarrationScope.actionsAttempt),
                isLessonBudgetRun
                  ? {
                      canvasText: [
                        narrationOutline.title,
                        ...(narrationOutline.keyPoints ?? []),
                        ...(narrationOutline.narrationPoints ?? []),
                        JSON.stringify(sceneContent ?? ''),
                      ].join('\n'),
                    }
                  : undefined,
              ),
            );
            if (validatorFailed || fellBack || !trimmed || trimmed.length === 0) {
              return null;
            }
            // GTP DG5 T1 (g5.v16 only): a trimmed narration whose pause or activity fails
            // the activity gate is not kept; the original (gated) narration stays.
            const trimGate = activityGateFor(
              input.governed?.teachingModel,
              input.subjectCode,
              input.guideAnswerGuard,
              safeOutline,
            );
            // GTP fix-plan V1.1 C1-refusal: a trim leaving a REQUIRED activity unscored is
            // refused too (the original gated narration stays). GT-05: an activity whose key
            // has no authority is kept unscored, as in the main narration (the trim is not
            // refused for it). C1-refusal: labelled practice, its code recorded as on the main
            // path; D3-review-2: a dropped misplaced tag records ACTIVITY_OPTION_TAG_DROPPED.
            const trimGated = gateTrimmedNarration(trimGate, trimmed as never, {
              requiredObligations: requiredAssessmentObligationsOf(
                scene.actions as Action[],
                safeOutline,
              ),
            });
            if (!trimGated.actions) {
              log.warn(
                `Scene "${safeOutline.title}" narration trim failed the activity gate; keeping original narration`,
              );
              return null;
            }
            if (trimGated.codes.length > 0) {
              await recordSceneActionsIssues(trimGated.codes, trimNarrationScope.actionsAttempt);
            }
            return trimGated.actions as unknown as typeof trimmed;
          } catch (error) {
            log.warn(
              `Scene "${safeOutline.title}" narration trim rejected by validators; keeping original narration:`,
              error,
            );
            return null;
          }
        },
      });
    }

    // 3 Oct 2026: on a governed run an invalid Action no longer pauses the
    // attempt for an admin after persisting — it is removed here and its scene
    // is marked, so the runner's Action gate finds nothing and the package
    // completes for the reviewer. Before TTS, so no audio is made for it.
    // GTP DG4: only a development Teaching Model version keeps the DG4 visual additions
    // (`annotate`, `reveal`, `target`, `anchor`); every other run drops them as the action
    // parser did before @openmaic/dsl 0.11.7. A no-op for every scene without them.
    // E-review B1: the lesson's source quotes, as the narration strip below reads them.
    screenDevelopmentVisualActionsInPlace(scenes, input.governed?.teachingModel, {
      sacredQuotes: input.sacredText?.quotes ?? [],
    });
    if (input.governed) {
      const repaired = repairInvalidActions(scenes, stage);
      if (repaired > 0) {
        log.warn(`Removed invalid Actions from ${repaired} scene(s); marked them for review`);
      }
    }

    // g5.v10 (TD-4, owner D-2.8): one digit style per lesson, the book's — the
    // freshly generated slides and quizzes are normalised in place.
    if (input.learnerFirst) {
      const style = detectLessonDigitStyle(
        (input.sourceUnits ?? []).map((unit) => unit.text),
        input.language,
      );
      // The outline names the same parts as the boards do, so it takes the same digits.
      outlines = outlines.map((outline) =>
        outline.type === 'whiteboard-episode'
          ? { ...outline, title: normalizeDigits(outline.title, style) }
          : outline,
      );
      for (const scene of freshScenes) {
        normalizeBoardTitles(scene as never, style);
        // Book turns are already weighted at construction. Preserve each
        // printed digit and symbol even in books that mix numeral systems.
        if (scene.outlineId && practice.has(scene.outlineId)) continue;
        normalizeSceneDigits(scene as never, style);
        // Quality plan W5: one point per choice question, two per short answer.
        normalizeQuizPoints(scene as never);
      }
    }

    // Owner, 23 Nov 2026 (lessons 1-2 / 1-3): a MATH lesson's slides keep the book's
    // logic notation — negation `\sim` / ∼ and truth values T / F — on every Teaching
    // Model, beside the digit style and from the same source text.
    if (isMathSubject(input.subjectCode) && input.sourceUnits?.length) {
      const notation = detectBookLogicNotation(input.sourceUnits.map((unit) => unit.text));
      let changed = 0;
      for (const scene of freshScenes) {
        if (scene.outlineId && practice.has(scene.outlineId)) continue;
        changed += normalizeSceneLogicNotation(scene as never, notation);
      }
      if (changed > 0) log.warn(`Kept the book's logic notation in ${changed} slide value(s)`);
    }

    // Q-7 / Q-11 (owner decision): narration and characters never speak a Quran
    // verse or hadith; each spoken quote becomes «تأمّل الآية المعروضة» /
    // «تأمّل الحديث المعروض». Before TTS, so no audio of a quote is made.
    // Lecture whiteboard plan W4 (§5.9): first, a board that shows a verse or hadith is
    // removed with its speech kept, so the repairs below see the slide as it will play.
    for (const scene of freshScenes) {
      screenLectureBoardSacredText(scene, input.sacredText?.quotes ?? []);
    }
    // GTP DG4-L1 (d-14, R-310 Q2): the board validators, after the sacred screen. Enforced
    // on the checked board (g5.v16 board subjects); warn-only on every other governed
    // board scene; an ungoverned run skips.
    if (input.governed) {
      const checkedBoard = isBoardV16Model(input.governed.teachingModel, input.subjectCode);
      const sourceTexts = (input.sourceUnits ?? []).map((unit) => unit.text);
      // Owner, 7 Dec 2026 (math 214): what the guard and the validators did is kept per
      // scene, outside the package save.
      const diagnostics: BoardDiagnosticInput[] = [];
      for (const scene of freshScenes) {
        screenLectureBoardValidation(scene, {
          mode: checkedBoard ? 'enforce' : 'warn-only',
          sourceTexts,
          subjectCode: input.subjectCode ?? null,
          guardFindings: scene.outlineId ? boardGuardFindings.get(scene.outlineId) : null,
          ...(checkedBoard && input.attribution
            ? {
                onReport: (report) =>
                  diagnostics.push({
                    tenantId: input.attribution!.tenantId,
                    operation: 'generation',
                    attemptId: input.attribution!.generationAttemptId,
                    learningItemType: input.attribution!.learningItemType,
                    learningItemId: input.attribution!.learningItemId,
                    stageId,
                    outlineId: scene.outlineId ?? null,
                    sceneId: scene.id,
                    sceneOrder: scene.order,
                    sceneTitle: scene.title ?? null,
                    outcome: report.outcome,
                    codes: report.codes,
                    evidence: report.evidence,
                  }),
              }
            : {}),
        });
      }
      // Best-effort and on its own statements: a run that fails after this point (TTS,
      // the package save) keeps its board evidence. Never throws.
      await recordBoardDiagnosticsBestEffort(diagnostics);
    }
    if (input.sacredText?.exerciseUnitIds) {
      // 4 Nov 2026: a verse or hadith is never an exercise or check item.
      const removed = stripSacredExerciseItems(freshScenes, input.sacredText.quotes, {
        exerciseSceneIds: exerciseSceneIdsOf(
          freshScenes,
          outlines,
          new Set(input.sacredText.exerciseUnitIds),
        ),
      });
      if (removed > 0) log.warn(`Removed verse or hadith items from ${removed} exercise scene(s)`);
    }
    if (input.sacredText) {
      const stripped = stripSacredNarration(freshScenes, input.sacredText.quotes);
      if (stripped > 0) log.warn(`Replaced spoken sacred text in ${stripped} narration line(s)`);
    }

    // Phase: TTS generation
    let sceneAudioDurationsSeconds: Record<string, number> | undefined;
    if (input.enableTTS) {
      await options.onProgress?.({
        step: 'generating_tts',
        progress: 94,
        message: 'Generating TTS audio',
        scenesGenerated: scenes.length,
        totalScenes: outlines.length,
      });

      try {
        const ttsSummary = await generateTTSForClassroom(freshScenes, stageId, options.baseUrl, {
          ...(recovery ? { recovery } : {}),
          stage,
          // GTP DG4-WP6 T1: measured durations only for a development version (g5.v16). GT-10:
          // the scene paths (regeneration, insertion, audio repair) use the same gate.
          ...(recordsMeasuredSpeechDuration(input.governed?.teachingModel)
            ? { recordMeasuredDuration: true }
            : {}),
          usageScope: input.attribution
            ? {
                tenantId: input.attribution.tenantId,
                learningItemId: input.attribution.learningItemId,
                generationAttemptId: input.attribution.generationAttemptId,
              }
            : undefined,
        });
        if (ttsSummary?.sceneDurationsSeconds) {
          sceneAudioDurationsSeconds = ttsSummary.sceneDurationsSeconds;
        }
        log.info('TTS generation complete', ttsSummary ? JSON.stringify(ttsSummary) : '');
      } catch (err) {
        log.warn('TTS_PHASE_FAILED', {
          attemptId: input.attribution?.generationAttemptId,
          ...describeErrorSafely(err),
        });
      }
      // 3 Oct 2026: a spoken line left without audio — its synthesis failed,
      // the routed provider was unavailable, or the phase threw — no longer
      // passes silently. Its scene is marked for the reviewer ("N slides need
      // review") and the package still completes.
      markNarrationAudioGaps(store, freshScenes);
    }

    await assertEvaluationSpendNotStopped();
    await options.onProgress?.({
      step: 'persisting',
      progress: 98,
      message: 'Persisting classroom data',
      scenesGenerated: scenes.length,
      totalScenes: outlines.length,
    });

    // The id was reserved before media/TTS generation, so the process owns it and
    // this is an ordinary overwrite that replaces the placeholder.
    if (resumeScenes)
      outlines = outlines.map((o) => {
        const { recoveryInstruction: _private, ...clean } = o as SceneOutline & {
          recoveryInstruction?: string;
        };
        return clean;
      });
    const diagrams = input.conceptDiagrams;
    if (diagrams?.length) {
      outlines = outlines.map((outline) => {
        const scene = scenes.find((candidate) => candidate.outlineId === outline.id);
        return scene?.content.type === 'whiteboard-episode'
          ? linkRestoredConcepts(outline, scene.content, diagrams, sourceManifest)
          : outline;
      });
    }
    persisted = await sink.persist(
      {
        id: stageId,
        stage,
        scenes,
        outlines,
        ...(input.teachingFlow !== undefined && input.teachingFlow.length > 0
          ? { teachingFlow: input.teachingFlow }
          : {}),
        ...(sourceManifest.length > 0 ? { sourceVisuals: sourceManifest } : {}),
        // Q-14: the quotes this package shows, pinned (always present on a run
        // with the policy, so an editor write can never add an unpinned one).
        ...(input.sacredText
          ? { sacredQuotes: usedSacredQuotePins(scenes, input.sacredText.quotes) }
          : {}),
      },
      options.baseUrl,
    );

    log.info(`Classroom persisted: ${persisted.id}, URL: ${persisted.url}`);

    await options.onProgress?.({
      step: pendingWhiteboard.length ? 'persisting' : 'completed',
      progress: pendingWhiteboard.length ? 98 : 100,
      message: pendingWhiteboard.length
        ? 'Partial whiteboard saved'
        : 'Classroom generation completed',
      scenesGenerated: persisted.scenes.length,
      totalScenes: outlines.length,
    });

    return {
      id: persisted.id,
      url: persisted.url,
      stage: persisted.stage,
      scenes: persisted.scenes,
      ...(pendingWhiteboard.length ? { pendingWhiteboard } : {}),
      outlines,
      outlineRepairs,
      scenesCount: persisted.scenes.length,
      createdAt: persisted.createdAt,
      ...(sceneScientificReports.size > 0
        ? { scientificIssueReports: Object.fromEntries(sceneScientificReports) }
        : {}),
      ...(sceneAudioDurationsSeconds && Object.keys(sceneAudioDurationsSeconds).length > 0
        ? { sceneAudioDurationsSeconds }
        : {}),
    };
  } finally {
    if (!persisted && !resumeScenes) {
      await sink.release(stageId);
    }
  }
}
