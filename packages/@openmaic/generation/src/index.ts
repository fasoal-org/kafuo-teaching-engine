export type {
  AICallFn,
  AgentInfo,
  GeneratedSlideData,
  GenerationResult,
  SceneGenerationContext,
  WhiteboardWriterBoardObject,
  TaughtPageNote,
} from './pipeline-types.js';

export {
  extractInteractiveElements,
  extractWidgetConfig,
  generateSceneActions,
  generateSceneContent,
  GAME_DRAG_MAX_ATTEMPTS,
  generateWidgetContent,
  PBLGenerationError,
  resolveImageIds,
} from './scene-generator.js';
export type {
  NarrationImageNote,
  ResolvedSkillDefinition,
  SceneActionsFallback,
  SceneActionsFallbackCode,
  SceneActionsOptions,
  SceneContentFailure,
  SceneContentFailureCode,
  SceneContentOptions,
  SceneFlowContext,
  SceneFlowPromptContext,
  SceneSkillPromptContext,
} from './scene-generator.js';
export { buildSceneFlowContext, buildNarrationImageNotes } from './scene-generator.js';
export { flowInstructionsForRole } from './flow-role-instructions.js';
export { assertGeneratedSlideScene, buildCompleteScene } from './scene-builder.js';
export type { BuildCompleteSceneOptions } from './scene-builder.js';
export {
  isAbortError,
  isRetryableGenerationError,
  withGenerationRetry,
} from './generation-retry.js';
export type { GenerationRetryEvent, GenerationRetryOptions } from './generation-retry.js';
export {
  SCIENTIFIC_ISSUE_CATEGORIES,
  parseActionsAndReportsFromStructuredOutput,
  parseActionsFromStructuredOutput,
} from './action-parser.js';
export type {
  ParsedStructuredSceneActions,
  ScientificIssueCategory,
  ScientificIssueReportInput,
} from './action-parser.js';
export {
  checkLectureBoardPhase,
  isBoardTex,
  normalizeLectureBoard,
} from './whiteboard-phase-guard.js';
export type {
  LectureBoardGuardDetail,
  LectureBoardGuardFindings,
  LectureBoardGuardSummaryEntry,
  NormalizeLectureBoardOptions,
} from './whiteboard-phase-guard.js';
export { isRoutineBoardGuardCode } from './whiteboard-guard-evidence.js';
export {
  BOARD_MIN_OVERLAP_AREA_PX,
  LATEX_DEFAULT,
  TEXT_DEFAULT,
  boardBoxesOverlap,
  boardContentBox,
  boardOverlapArea,
  boardPlainText,
  boardTextLineWidth,
  effectiveTextHeight,
} from './board-metrics.js';
export type { BoardContentBox, BoardContentKind } from './board-metrics.js';
export { V16_ADDED_TEX_SYMBOLS, isBoardTexV16, normalizeBoardTexV16 } from './board-tex-v16.js';
export type { BoardTexNormalization } from './board-tex-v16.js';
export { postProcessInteractiveHtml } from './interactive-post-processor.js';
export {
  KAFUO_DRAG_RUNTIME_MARKER,
  formatGameDragCorrection,
  injectGameDragRuntime,
  validateGameDragContract,
  withGameDragCorrection,
  type GameDragIssue,
  type GameDragIssueCode,
} from './game-drag-runtime.js';
export { generatePBLV2ProjectSingleCall } from './pbl/planner-single-call.js';
export type { PlannerSingleCallFn } from './pbl/planner-single-call.js';
export type { PBLPlannerV2Input, PriorQuizResult } from './pbl/types.js';
export {
  MAX_SYNTHESIS_STAGES,
  PlannerV2Error,
  SCENARIO_SCHEMA_VERSION,
  applyPlannerProficiency,
  buildPlannerSystemPrompt,
  buildScenarioDesignBlock,
  emptyProject,
  instructorProjectAnchor,
  newId,
  normalizeSynthesisChecks,
  plannerCompletionGaps,
} from './pbl/planner-core.js';
export type { PlannerV2Callbacks, PlannerV2ProgressEvent } from './pbl/planner-core.js';
export { loadPBLV2Prompt } from './pbl/prompts/loader.js';
export {
  MAX_ENGAGEMENT_EVENTS,
  capEngagementEvents,
  microtaskEngagement,
  milestoneSynthesisSatisfied,
  recordEvent,
} from './pbl/operations/kernel/engagement.js';
export * from './pbl/operations/kernel/proficiency.js';
export * from './pbl/operations/kernel/progress.js';
export * from './pbl/operations/kernel/runtime-events.js';
export * from './pbl/operations/kernel/task-completion.js';
export type {
  CompleteScene,
  CompleteSceneContent,
  GeneratedInteractiveContent,
  GeneratedPBLContent,
  GeneratedQuizContent,
  GeneratedSceneContent,
  GeneratedSlideContent,
  ScientificModel,
  WidgetConfig,
} from './scene-types.js';

export {
  DEFAULT_LANGUAGE_DIRECTIVE,
  OUTLINE_TEACHING_FLOW_ERROR,
  analyzeOutlines,
  QUIZ_OPEN_ANSWER_REMOVED,
  QUIZ_BOARD_FIGURES_REMOVED,
  applyOutlineFallbacks,
  blockingOutlineDiagnostics,
  resolveImageTextPolicyText,
  withCorrectiveContext,
  buildOutlinePrompt,
  generateSceneOutlinesFromRequirements,
  sanitizeProceduralSkillOutline,
  OUTLINE_ANSWER_MALFORMED,
  OUTLINE_ANSWER_UNPARSABLE,
  MIN_REQUIRED_UNITS_FOR_SHORTFALL,
  attachedPlannerFigures,
  stampableSkillRefs,
  unstampedSkillPositions,
  findBookUnitShortfall,
  findMalformedOutlineEntries,
} from './outline-generator.js';
export type {
  OutlineAnalysis,
  OutlineAnalysisContext,
  OutlineAnswerReport,
  OutlineFallbackOptions,
  OutlineGenerationData,
  OutlineGenerationOptions,
  OutlineGenerationResult,
  OutlinePromptContext,
} from './outline-generator.js';
export {
  MATH_PLANNER_CORE_FLAGS,
  MATH_PLANNER_FIELD_DROPPED,
  MATH_PLANNER_GUIDANCE_FLAGS,
  MATH_PLANNER_INPUT_INVALID,
  MATH_PLANNER_REF,
  MATH_PLANNER_TOPIC_FLAGS,
  MATH_PLANNER_V3,
  MathPlannerInputError,
  buildMathPlannerPrompt,
  holdsMathPlannerReference,
  readMathPlannerAnswer,
  redactMathPlannerReferences,
  requireMathPlannerInput,
  visiblePassageIds,
} from './math-planner-prompt.js';
export type {
  MathPlannerAnswer,
  MathPlannerAssessmentPool,
  MathPlannerAssessmentPriority,
  MathPlannerAssessmentRecord,
  MathPlannerEmbeddedCheck,
  MathPlannerExerciseGroup,
  MathPlannerExerciseItem,
  MathPlannerGuidance,
  MathPlannerGuidanceFlag,
  MathPlannerGuideRecord,
  MathPlannerLessonIdentity,
  MathPlannerObjective,
  MathPlannerParticipation,
  MathPlannerPromptServices,
  MathPlannerRange,
  MathPlannerTail,
  MathPlannerUnit,
  MathPlannerV3Input,
} from './math-planner-prompt.js';
export {
  LEGACY_STAGE_SCENE_POLICIES,
  SOURCE_VISUAL_NORMALIZED,
  VISUAL_TEACHING_NOTE_MISSING,
  describeScenePolicy,
  flowHasScenePolicies,
  narrowDiagnosticsToPositionPolicy,
  normalizeSourceGroundedVisuals,
  dropStructuralSlideRoles,
  isLearnerFirstFrameSlide,
  type LearnerFirstVisualOptions,
  STRUCTURAL_CONTENT_ROLE_DROPPED,
  parseTeachingScenePolicy,
  scenePolicyFor,
  teachingFlowDiagnostics,
} from './teaching-flow-policy.js';
export { changeOutlineType } from './outline-type.js';
export {
  arrangeGeneratedSlideLayout,
  generatedSlideLayoutIssue,
  normalizeGeneratedSlideLayout,
  SLIDE_CANVAS_HEIGHT,
  SLIDE_CANVAS_WIDTH,
  SLIDE_SAFE_MARGIN,
} from './slide-layout.js';
export {
  OUTLINE_SLIDE_SEMANTICS_ERROR,
  OUTLINE_EPISODE_SEMANTICS_ERROR,
  OUTLINE_SLIDE_TYPES,
  formatOutlineSemanticsIssues,
  slideSemanticsFromOutline,
  stripEmptyOutlineSemantics,
  validateOutlineSlideSemantics,
  ASSISTANCE_PLAN_REMOVED,
  CONTENT_KIND_DROPPED,
  outlineSemanticsDiagnostics,
  repairOutlineSlideSemantics,
  repairOutlinesSlideSemantics,
} from './outline-semantics.js';
export type { OutlineSemanticsIssue } from './outline-semantics.js';
export {
  formatBlockingOutlineDiagnostics,
  hasBlockingOutlineDiagnostics,
} from './outline-diagnostics.js';
export type { OutlineDiagnostic, OutlineDiagnosticDisposition } from './outline-diagnostics.js';
export {
  OUTLINE_SCENE_CONFIG_ERROR,
  SCENE_CAP_CONFLICT,
  SCENE_RUNTIME_UNAVAILABLE,
  OutlineSceneConfigError,
  SceneCapConflictError,
  SceneRuntimeUnavailableError,
  assertSceneHardLimits,
  assertSceneRuntimesAvailable,
  describeUnavailableRuntimes,
  formatOutlineSceneConfigIssues,
  validateOutlineSceneConfigs,
} from './outline-runtime.js';
export type {
  AvailableSceneRuntimes,
  OutlineSceneConfigIssue,
  RuntimeSceneFamily,
  SceneHardLimits,
} from './outline-runtime.js';
export {
  WIDGET_TYPE_PROHIBITED,
  WidgetTypeProhibitedError,
  describeProhibitedWidgetTypes,
  interactiveWidgetTypeOf,
  isProhibitedWidgetOutline,
  prohibitedWidgetDiagnostics,
} from './widget-type-policy.js';
export {
  toAssistancePlan,
  toPlannerGuidance,
  toVisibleSlideInput,
} from './slide-generation-inputs.js';
export type { PlannerGuidance, VisibleSlideInput } from './slide-generation-inputs.js';
export {
  SLIDE_ROLE_VARIANTS,
  WORKING_STEP_ASSETS,
  buildSlideNarrationRoleContext,
  buildSlideRoleContext,
  hiddenStepCatalogue,
  learnerFirstHiddenStepCatalogue,
} from './slide-role-guidance.js';
export type {
  SlideRoleContext,
  SlideRoleGuidanceInput,
  SlideRoleGuidanceOptions,
} from './slide-role-guidance.js';
export {
  buildQuestionSourceContext,
  buildSceneSourceContext,
  MAX_SCENE_SOURCE_CHARS,
} from './source-unit-context.js';
export type {
  BookGroundedQuestions,
  SceneSourceContext,
  SourceUnitText,
} from './source-unit-context.js';
export { sacredTextVars } from './sacred-text-policy.js';
export type { SacredQuotePromptEntry, SacredTextPromptContext } from './sacred-text-policy.js';
export { DEVELOPMENT_MODEL_VERSIONS, isDevelopmentModelVersion } from './development-model.js';
// GTP final review fix 3: the parse-time screen for non-development versions (parity test).
export {
  NON_DEVELOPMENT_DROPPED_ACTIONS,
  NON_DEVELOPMENT_STRIPPED_FIELDS,
  NON_DEVELOPMENT_STRIPPED_PROVENANCE_FIELDS,
  screenNonDevelopmentActions,
} from './development-action-screen.js';
export { KAFUO_TEACHER_IDENTITY_VERSION, kafuoTeacherIdentityFor } from './teacher-identity.js';
export {
  TEACHING_INTENT_BEATS,
  TEACHING_INTENT_LABEL_MAX,
  hasIntentTags,
  intentDiagnostics,
  intentTagsOf,
  liveIntentsFor,
  parseIntentTags,
  stripIntentTags,
  withCarriedIntentTags,
} from './teaching-intent.js';
export type {
  IntentDiagnostic,
  IntentDiagnosticCode,
  LiveIntents,
  ParsedIntentTags,
  TeachingIntentBeat,
} from './teaching-intent.js';
export type { KafuoTeacherIdentity } from './teacher-identity.js';
export {
  SPOKEN_SCRIPT_ASSETS,
  buildSpokenScriptContext,
  classifySceneTransition,
  describeSceneTransition,
  normalizeSpokenText,
  tokensMatch,
  topicTokens,
} from './narration-script.js';
export type {
  SceneTransition,
  SceneTransitionKind,
  SpokenScriptContext,
  SpokenScriptOptions,
} from './narration-script.js';
export {
  generateSlideAssistance,
  sanitizeAssistanceHtml,
  visibleCanvasText,
} from './slide-assistance.js';
export type { SlideAssistanceOptions } from './slide-assistance.js';
export { explanationLeakedOntoCanvas, findInternalLeaks } from './learner-facing.js';
export {
  LATIN_LETTER_READINGS,
  canvasKeyPoints,
  learnerFirstNarrationRules,
  learnerFirstSlideRules,
} from './learner-first.js';
export { buildMediaRegistry, unauthorizedConcreteSource } from './media-registry.js';
export {
  NATIVE_VISUAL_DIRECTIVE,
  ORIENTATION_VISUAL_MISSING,
  OrientationVisualMissingError,
  plannedVisualIssue,
  requiredSourceVisualIssue,
} from './visual-plan.js';
export type { MediaRegistry, UnauthorizedMediaReason } from './media-registry.js';
export { uniquifyMediaElementIds } from './outline-media.js';
export { partitionImagesForVision, sortDocumentImagesForVision } from './outline-formatters.js';
export { MAX_PDF_CONTENT_CHARS, MAX_VISION_IMAGES } from './constants.js';
export type { VisionImagePartition } from './outline-formatters.js';
export { parseJsonResponse, parseJsonResponseWithInfo } from './json-repair.js';
export type {
  JsonParseExtraction,
  JsonParseInfo,
  JsonParseOutcome,
  JsonParseRepair,
  JsonParsingOptions,
} from './json-repair.js';
export { noopGenerationLogger } from './logger.js';
export type { GenerationLogger } from './logger.js';
export {
  buildCourseContext,
  buildLanguageText,
  buildVisionUserContent,
  formatAgentsForPrompt,
  formatImageDescription,
  formatImagePlaceholder,
  formatTeacherPersonaForPrompt,
  TAUGHT_SO_FAR_MAX_PAGES,
  taughtPageNote,
} from './prompt-formatters.js';
export type {
  ImageMapping,
  MediaGenerationRequest,
  PdfImage,
  AssistancePlan,
  VisualPlan,
  VisualTeachingNote,
  ImagePlan,
  SceneOutline,
  SceneSkillRef,
  SceneTeachingSkills,
  SlideOutlineSemantics,
  TeachingFlowEntry,
  TeachingRequiredSkillRule,
  TeachingScenePolicy,
  TeachingSceneType,
  TeachingSkillCombinationRestriction,
  TeachingSkillPolicy,
  TeachingStageRef,
  UserRequirements,
  WidgetOutline,
  WidgetType,
} from './outline-types.js';

export * from './prompts/index.js';
export {
  writeWhiteboardEpisode,
  buildNativeRecoveryPrompt,
  buildR3RecoveryPrompt,
  buildUnselectedRecoveryPrompt,
  buildWhiteboardRecoveryPrompt,
  type WhiteboardWriterModelCall,
  type WhiteboardWriterOptions,
} from './whiteboard-writer.js';
export { whiteboardLanguagePolicy } from './whiteboard-language.js';
export { compactNativeKafuoContract } from './whiteboard-native-contract.js';
export { compactRemainingEpisodeSections } from './whiteboard-remaining-contract.js';
export {
  applyBoardLinksPrompt,
  boardLinksPrompt,
  BOARD_LINKS_PROMPT_SHA256,
  type BoardLinksPrompt,
  type BoardLinksSystemOptions,
} from './whiteboard-board-links.js';
export {
  isWhiteboardBoardCapability,
  whiteboardBoardCapabilities,
  whiteboardBoardFeatures,
} from './whiteboard-board-capability.js';
export { workedExampleGuidance, plannedExampleGuidance, guidedExampleGuidance } from './whiteboard-teacher.js';
export {
  whiteboardInstructionFeatures,
  whiteboardInstructionProfiles,
  type WhiteboardInstructionFeatures,
} from './whiteboard-instruction-profile.js';
export {
  compileSpokenInk,
  parseWhiteboardEpisodeResponse,
  WhiteboardWriterError,
  type ParsedWhiteboardEpisode,
  type WhiteboardEpisodeParseOptions,
  type WhiteboardWriterFailureCode,
} from './whiteboard-episode-parser.js';
