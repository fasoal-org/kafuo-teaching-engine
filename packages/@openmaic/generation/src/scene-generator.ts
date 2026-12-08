/**
 * Stage 2: Scene content and action generation.
 *
 * Generates full scenes (slide/quiz/interactive/pbl with actions)
 * from scene outlines.
 */

import { nanoid } from 'nanoid';
import katex from 'katex';
import type {
  Action,
  PBLProject,
  PPTElement,
  QuizQuestion,
  SlideBackground,
  SlideContentRole,
  TextDirection,
  WidgetType,
} from '@openmaic/dsl';
import { isWidgetType, normalizeElement, slideSemanticsRequireAssistance } from '@openmaic/dsl';
import {
  toAssistancePlan,
  toPlannerGuidance,
  toVisibleSlideInput,
  type PlannerGuidance,
  type VisibleSlideInput,
} from './slide-generation-inputs.js';
import { buildSlideNarrationRoleContext, buildSlideRoleContext } from './slide-role-guidance.js';
import { flowInstructionsForRole } from './flow-role-instructions.js';
import { generateSlideAssistance, visibleCanvasText } from './slide-assistance.js';
import {
  canvasKeyPoints,
  learnerFirstNarrationVars,
  learnerFirstSlideVars,
} from './learner-first.js';
import { explanationLeakedOntoCanvas, findInternalLeaks } from './learner-facing.js';
import {
  NATIVE_VISUAL_DIRECTIVE,
  OrientationVisualMissingError,
  plannedVisualIssue,
  requiredSourceVisualIssue,
} from './visual-plan.js';
import {
  buildMediaRegistry,
  unauthorizedConcreteSource,
  type MediaRegistry,
} from './media-registry.js';
import { MAX_VISION_IMAGES } from './constants.js';
import {
  formatImageDescription,
  formatImagePlaceholder,
  partitionImagesForVision,
} from './outline-formatters.js';
import type {
  ImageMapping,
  ImagePlan,
  PdfImage,
  SceneOutline,
  UserRequirements,
  WidgetOutline,
} from './outline-types.js';
import { DEFAULT_LANGUAGE_DIRECTIVE } from './outline-generator.js';
import { postProcessInteractiveHtml } from './interactive-post-processor.js';
import { inferWidgetType, WidgetTypeProhibitedError } from './widget-type-policy.js';
import {
  injectGameDragRuntime,
  validateGameDragContract,
  withGameDragCorrection,
} from './game-drag-runtime.js';
import {
  parseActionsAndReportsFromStructuredOutput,
  parseActionsFromStructuredOutput,
  type ScientificIssueReportInput,
} from './action-parser.js';
import { screenNonDevelopmentActions } from './development-action-screen.js';
import { normalizeLectureBoard, type LectureBoardGuardFindings } from './whiteboard-phase-guard.js';
import { parseJsonResponse } from './json-repair.js';
import {
  buildCourseContext,
  formatAgentsForPrompt,
  formatTeacherPersonaForPrompt,
} from './prompt-formatters.js';
import type { PromptId } from './prompts/types.js';
import { buildPrompt, PROMPT_IDS } from './prompts/index.js';
import {
  buildSpokenScriptContext,
  classifySceneTransition,
  type SpokenScriptOptions,
} from './narration-script.js';
import type {
  GeneratedInteractiveContent,
  GeneratedPBLContent,
  GeneratedQuizContent,
  GeneratedSlideContent,
  WidgetConfig,
} from './scene-types.js';
import type {
  AgentInfo,
  SceneGenerationContext,
  GeneratedSlideData,
  AICallFn,
} from './pipeline-types.js';
import { noopGenerationLogger, type GenerationLogger } from './logger.js';
import {
  buildQuestionSourceContext,
  buildSceneSourceContext,
  MAX_SCENE_SOURCE_CHARS,
  type BookGroundedQuestions,
  type SourceUnitText,
} from './source-unit-context.js';
import { isLearnerFirstFrameSlide } from './teaching-flow-policy.js';
import { isAbortError } from './generation-retry.js';
import { generatePBLV2ProjectSingleCall } from './pbl/planner-single-call.js';
import {
  arrangeGeneratedSlideLayout,
  generatedSlideLayoutIssue,
  normalizeGeneratedSlideLayout,
} from './slide-layout.js';
import { PlannerV2Error } from './pbl/planner-core.js';
import type { PBLPlannerV2Input } from './pbl/types.js';
import { sacredTextVars, type SacredTextPromptContext } from './sacred-text-policy.js';
import { isDevelopmentModelVersion } from './development-model.js';
import { kafuoTeacherIdentityFor, type KafuoTeacherIdentity } from './teacher-identity.js';
import { hasIntentTags, parseIntentTags, stripIntentTags } from './teaching-intent.js';
import { contextBoundariesFor } from './context-boundaries.js';

function isGeneratedMediaPlaceholder(value: string | undefined): value is string {
  return !!value && /^gen_(img|vid)_[\w-]+$/i.test(value);
}

const INTERACTIVE_WIDGET_ACTIONS = [
  'widget_highlight',
  'widget_setState',
  'widget_annotation',
  'widget_reveal',
];

// ── Options interfaces for scene generation functions ──

export type SceneContentFailureCode = 'prompt-unavailable' | 'invalid-model-output';

export interface SceneContentFailure {
  code: SceneContentFailureCode;
  /** Safe diagnostic detail for orchestration and operator-visible errors. */
  detail?: string;
}

/**
 * Why an Action sequence fell back to the model-free defaults (Module 3/4
 * W2, TAE-RQ-017): the prompt could not be assembled, or the model's reply
 * parsed to zero canonical Actions. Reported to an OBSERVING caller only —
 * `generateSceneActions` still returns the defaults; the governed caller
 * decides to retry and eventually refuse.
 */
export type SceneActionsFallbackCode = 'prompt-unavailable' | 'invalid-model-output';

export interface SceneActionsFallback {
  code: SceneActionsFallbackCode;
}

export interface SceneContentOptions {
  assignedImages?: PdfImage[];
  imageMapping?: ImageMapping;
  visionEnabled?: boolean;
  generatedMediaMapping?: ImageMapping;
  /**
   * Pre-resolved bytes for the vision slice (RFC #1153 part 2, N3). The app's
   * scene-content route resolves the slice's allocated asset ids server-side
   * BEFORE calling the generator so the attachment bytes are settled before
   * prompt assembly; when provided, the LLM message's vision images are built
   * from these (matched to the slice ids), so the caller's aiCall resolution
   * becomes a defensive no-op. Absent (package consumers, browser-backed
   * runs), the srcs are derived from `imageMapping` exactly as before.
   */
  resolvedVisionImages?: Array<{ id: string; src: string; width?: number; height?: number }>;
  /**
   * Pre-resolved canonical Teaching Skill definitions for this run (Module 2
   * W11), following the `resolvedVisionImages` precedent: the caller resolves
   * the exact (skillId, version) bodies server-side BEFORE calling the
   * generator so the bytes are settled before prompt assembly. Skill IDENTITY
   * rides the outline's `teachingSkills` carrier (already the first parameter)
   * with zero plumbing; this option supplies the definition TEXT. When the
   * carrier selects a Skill whose exact version is present here, the content
   * and action prompts render the Skill authority/context block. Absent — the
   * Workbench, editor-regeneration, and scene-actions call sites — every
   * prompt renders byte-identically to the pre-teaching-skills output, even
   * when an outline happens to carry a `teachingSkills` carrier.
   */
  resolvedSkills?: ResolvedSkillDefinition[];
  /**
   * Slide only: record a planned-visual problem instead of throwing (3 Oct 2026).
   * When supplied, a slide whose selected textbook visual or planned visual is
   * missing is RETURNED as generated and the problem is reported here — package
   * generation keeps it, marks it, and lets the reviewer regenerate it. Absent →
   * the typed `OrientationVisualMissingError` is thrown exactly as before (the
   * reviewer's own single-slide regeneration keeps that contract).
   */
  onVisualIssue?: (issue: { code: string; message: string }) => void;
  agents?: AgentInfo[];
  languageDirective?: string;
  /**
   * Base text direction of the course (`Stage.textDirection`), resolved by the
   * caller from the authoritative lesson language — never from generated text.
   * `'rtl'` adds the right-to-left layout contract to the slide content prompt
   * (alignment, reading order, text/visual placement, and what must NOT be
   * mirrored). `'ltr'` or absent → the prompt renders byte-identically to the
   * direction-unaware prompt. slide-only; ignored by other scene types.
   */
  textDirection?: TextDirection;
  /** Authoritative UI locale selected by the user, consumed by the PBL v2 planner. */
  targetLanguage?: string;
  /** Original course request/profile, used by PBL v2 for explicit learner-level signals. */
  userRequirements?: UserRequirements;
  allowProceduralSkill?: boolean;
  /**
   * Interactive only: widget types this generation must never build (e.g.
   * Kafuo Release 1 defers `game`). A scene that would build one — explicitly,
   * inferred from a legacy `interactiveConfig`, or by fallback — is refused with
   * `WidgetTypeProhibitedError` before any widget model call. Absent → unchanged.
   */
  prohibitedWidgetTypes?: readonly WidgetType[];
  /**
   * Natural-language edit instruction for whole-slide regeneration (MAIC Editor
   * agent `regenerate_scene`). When set, the slide content prompt switches to
   * EDIT MODE. slide-only; ignored by other scene types.
   */
  editDirective?: string;
  /**
   * The current slide content, fed as the edit baseline so content-specific
   * instructions operate on the real slide rather than re-rolling from outline.
   * Only consumed by the slide branch alongside `editDirective`.
   */
  baselineContent?: GeneratedSlideContent;
  /** Optional host fallback for the app-only loop planner. */
  pblLoopFallback?: (input: PBLPlannerV2Input) => Promise<PBLProject>;
  /**
   * Slide only: a correction appended to the user prompt when the caller
   * re-asks after an unusable answer (e.g. the previous response was not valid
   * slide JSON). Absent → the prompt is byte-for-byte unchanged.
   */
  correctiveNote?: string;
  /**
   * Slide only: the approved text of the run's Content Units. The slide's own
   * cited units (`outline.sourceContentUnitIds`) are rendered as planning
   * guidance (`buildSceneSourceContext`). Absent → the prompt is unchanged.
   */
  sourceUnits?: readonly SourceUnitText[];
  allowSummarySourceContext?: boolean;
  flowContext?: SceneFlowContext;
  scientificCorrection?: boolean;
  /**
   * g5.v12 only (critical items 27 Nov 2026, QZ-1 and QZ-6), with `sourceUnits`: a quiz's
   * questions are written from the approved text of the units it cites, and a try-it
   * slide sets its cited check units' own text (`buildQuestionSourceContext`). Absent →
   * every prompt is byte-identical.
   */
  bookGroundedQuestions?: BookGroundedQuestions;
  /**
   * Slide only: the caller's flow writes every hidden step visibly (g5.v8,
   * teacher-parity plan I-2). A worked-example slide then gets the
   * visible-working rule and the hidden-step catalogue. Absent → unchanged.
   */
  visibleWorkingSteps?: boolean;
  /**
   * Slide only: g5.v10, the learner-first Teaching Model (plan
   * `g5-v10-weak-student-fixes-plan-2026-11-15.md`). The canvas gets the
   * learner-first rules (`learnerFirstSlideRules`). Absent → unchanged.
   */
  learnerFirst?: boolean;
  /**
   * Slide only: g5.v12 (Wave 2, W2.5), a book-part lesson. Its opening (`orientation`)
   * slide lists no learning objectives and states no big idea. Absent → unchanged.
   */
  bookPartOpener?: boolean;
  /**
   * Kafuo Q-4: the Quran and hadith policy, with the protected quotes of the
   * units this scene cites. Absent → every prompt is byte-identical.
   */
  sacredText?: SacredTextPromptContext;
  onFailure?: (failure: SceneContentFailure) => void;
  logger?: GenerationLogger;
}

export interface SceneActionsOptions {
  ctx?: SceneGenerationContext;
  agents?: AgentInfo[];
  userProfile?: string;
  languageDirective?: string;
  /**
   * Slide only: g5.v10, the learner-first Teaching Model. The narration gets
   * the learner-first rules, reads the canvas text as its key points, sees
   * every formula in full and explains images as mathematics. Absent →
   * action prompts render byte-identically to today.
   */
  learnerFirst?: boolean;
  /**
   * Slide only: g5.v12 (Wave 2, W2.5). The opening slide's narration frames the hook and
   * the context, never objectives or a big idea. Absent → unchanged.
   */
  bookPartOpener?: boolean;
  /**
   * Slide only: set by the caller for a board version and subject (lecture whiteboard plan
   * rev 4 §5.2). An explanation or
   * worked-example slide is taught the lecture board and its Actions pass the board
   * guard; any other slide keeps today's prompt and loses any board Action. Absent →
   * the slide branch is unchanged.
   */
  boardTeaching?: true;
  /**
   * GTP DG4-L2 (d-14): the checked board (`isBoardV16Model`). With `boardTeaching`, the
   * guard runs its g5.v16 profile (never deletes speech). Set by the caller, never read
   * from the Flow context (the native re-narration has none). Absent → today's guard.
   */
  boardV16?: true;
  /**
   * GTP DG4-L2: receives the g5.v16 guard's findings: the codes of what it removed and
   * (owner, 7 Dec 2026) the evidence `details` of every correction and removal.
   */
  onBoardFindings?: (findings: LectureBoardGuardFindings) => void;
  /**
   * GTP final review fix 3: set by the caller whose Teaching Model keeps the development
   * verbs and fields (the Teaching Engine's `allowsDevelopmentVisualActions`, g5.v16), also
   * where no Flow context is passed (the native re-narration). Without it, and without a
   * development Flow version, the parse result is screened (`screenNonDevelopmentActions`).
   * Never changes a prompt.
   */
  developmentActions?: true;
  /**
   * ONE resolved Teaching Model Flow position (Module 3/4 W1, TAE-RQ-009) —
   * the WHEN this scene teaches, resolved by orchestration. The generator
   * CONSUMES it; it never resolves, chooses, or re-derives it, so this is a
   * single resolved context, never a Flow array or an index. Absent (every
   * non-governed call site) → action prompts render byte-identically to today.
   */
  flowContext?: SceneFlowContext;
  /**
   * Pre-resolved canonical Teaching Skill definitions (Module 2 W11) — the
   * same value the content pass received, so narration, questions, feedback,
   * pacing, and interaction are governed by the SAME Skills the content was.
   * Absent → action prompts render byte-identically to today.
   */
  resolvedSkills?: ResolvedSkillDefinition[];
  /**
   * Observer for fallback-to-defaults (Module 3/4 W2), mirroring
   * `SceneContentOptions.onFailure`. Invoked at every default-return site
   * with the reason; the return value is unchanged — the defaults are still
   * returned, and a caller that refuses them (the governed pipeline) does so
   * by observing this and failing. Non-governed callers pass nothing and
   * receive the default array exactly as before.
   */
  onFallback?: (info: SceneActionsFallback) => void;
  /**
   * The server-owned spoken-language policy (the register every spoken `text`
   * must use). When present it is rendered as the first, highest-priority
   * section of every Action system prompt and the templates' own register
   * wording is withheld, so no instruction contradicts it. Absent → every
   * Action prompt renders byte-identically to today.
   */
  spokenLanguagePolicy?: string;
  /**
   * Why the previous answer for this scene was rejected (a bounded re-roll).
   * Appended to the user prompt; absent → the prompt is unchanged.
   */
  correctiveContext?: string;
  /**
   * The shared TTS-ready spoken-script and topic-signposting policy (one
   * source for all four Action prompts), set by the server from the lesson's
   * authoritative language and register. When present the slide template's
   * own Arabic formula and register wording is withheld, so the rules are
   * never duplicated. Absent → every Action prompt renders byte-identically.
   */
  spokenScript?: SpokenScriptOptions;
  /**
   * Slide only: the same approved Content Unit text the content pass received,
   * so narration explains what the slide's cited units say. Check and practice
   * slides never receive it (answer boundary). Absent → the prompt is unchanged.
   */
  sourceUnits?: readonly SourceUnitText[];
  allowSummarySourceContext?: boolean;
  useCanvasKeyPoints?: boolean;
  /**
   * Slide only: what each textbook image on the canvas shows and teaches, keyed
   * by the image element's `src`, so narration explains every image it can see
   * named here. Absent → image elements are listed as before.
   */
  imageNotes?: Readonly<Record<string, NarrationImageNote>>;
  /**
   * Kafuo Q-4 / Q-7: the Quran and hadith policy (narration never reads a
   * quote), with the protected quotes of the cited units. Absent → unchanged.
   */
  sacredText?: SacredTextPromptContext;
  /**
   * SCI-02 (29 Nov 2026; @openmaic/generation 0.3.22 — 0.3.21 is reserved by
   * `experiment/narration-v2.1`): enable structured scientific error reporting
   * instructions in the slide narration system prompt. The prompt is unchanged
   * only for callers that do not pass `scientificIssueReporting`; every
   * production path passes it, so every production narration prompt changes.
   */
  scientificIssueReporting?: boolean;
  /**
   * SCI-02: callback invoked ONLY when slide narration succeeds (non-fallback,
   * no internal leaks) and the model emitted one or more valid, sanitized
   * `scientific_issue_report` items. Reports are never emitted into `Action[]`.
   */
  onScientificIssueReports?: (reports: ScientificIssueReportInput[]) => void;
  logger?: GenerationLogger;
}

/** The sacred-text variables of one scene: the quotes of the units it cites. */
function sceneSacredVars(
  outline: SceneOutline,
  sacredText: SacredTextPromptContext | undefined,
): Record<string, unknown> {
  return sacredTextVars(sacredText, outline.sourceContentUnitIds ?? []);
}

/** Template variables for a slide's approved source text; empty when there is none. */
function sceneSourceVars(
  outline: SceneOutline,
  context: ReturnType<typeof buildSceneSourceContext>,
  log: GenerationLogger,
): Record<string, unknown> {
  if (!context.hasSourceContext) return {};
  if (context.clippedUnitIds.length > 0) {
    log.warn(
      `Source text for "${outline.title}" exceeds ${MAX_SCENE_SOURCE_CHARS} characters; ${context.clippedUnitIds.length} cited unit(s) shown in part or not at all`,
    );
  }
  return { hasSourceContext: true, sourceContextText: context.sourceContextText };
}

/**
 * g5.v12 (QZ-1, QZ-6): template variables for the book text a quiz's questions, or a
 * try-it slide's question, are written from; empty when there is none (every other
 * Teaching Model, and every other scene).
 */
function questionSourceVars(
  outline: SceneOutline,
  sourceUnits: readonly SourceUnitText[] | undefined,
  questions: BookGroundedQuestions | undefined,
  log: GenerationLogger,
): Record<string, unknown> {
  const context = buildQuestionSourceContext(outline, sourceUnits, questions);
  if (!context.hasSourceContext) return {};
  if (context.clippedUnitIds.length > 0) {
    log.warn(
      `Source text for the questions of "${outline.title}" exceeds ${MAX_SCENE_SOURCE_CHARS} characters; ${context.clippedUnitIds.length} cited unit(s) shown in part or not at all`,
    );
  }
  // g5.v12 (fact coverage F-W4): a keyed check quiz's Test Points name printed facts, its
  // keys are those facts as printed (the template's `hasPrintedFacts` line, only when the
  // caller says so; absent → unchanged).
  return outline.type === 'quiz'
    ? {
        hasSourceContext: true,
        sourceContextText: context.sourceContextText,
        ...(questions?.printedFacts === true ? { hasPrintedFacts: true } : {}),
      }
    : { hasQuestionSourceContext: true, questionSourceText: context.sourceContextText };
}

/** Template variables for the spoken-language policy; empty when there is none. */
function spokenLanguagePolicyVars(policy: string | undefined): Record<string, unknown> {
  if (!policy) return {};
  return {
    hasSpokenLanguagePolicy: true,
    spokenLanguagePolicy: policy,
    // The in-template register rule is replaced by the policy, never combined.
    legacyArabicRegisterRule: false,
  };
}

/** Template variables for the spoken-script policy; empty when there is none. */
function spokenScriptVars(
  options: SceneActionsOptions,
  outline: SceneOutline,
): Record<string, unknown> {
  if (!options.spokenScript) return {};
  const ctx = options.ctx;
  return {
    ...buildSpokenScriptContext(
      options.spokenScript,
      classifySceneTransition(outline, ctx),
      ctx?.previousSpeeches[0],
      // GTP DG2 C-DEC05 (R-6, R-7): the development Teaching Model's transition wording.
      isDevelopmentModelVersion(options.flowContext?.teachingModelVersion),
    ),
    // The shared policy replaces the slide template's own Arabic wording and
    // formula rules, never combined with them.
    legacyArabicRegisterRule: false,
    legacySpokenScriptRule: false,
  };
}

/** Append a validation rejection to an Action prompt's user message. */
export function withActionsCorrection(userPrompt: string, correctiveContext: string): string {
  return `${userPrompt}\n\n---\n\n## Correction Required\n\nYour previous answer was REJECTED by validation:\n\n${correctiveContext}\n\nAnswer again with the complete JSON array, fixing every issue above.`;
}

/**
 * ONE resolved Teaching Model Flow position (Module 3/4 W1 — plan §7.1.2). No
 * array, no index lookup: orchestration resolved WHICH entry this Scene
 * teaches at; the generator only renders it. The structural twin of the app's
 * flow-context shape — the package cannot import from `lib/`, exactly as
 * `TeachingStageRef` / `SceneSkillRef` / `TeachingSkillPolicy` are twinned in
 * `outline-types.ts`.
 */
export interface SceneFlowContext {
  teachingModelKey: string;
  teachingModelVersion: string;
  stageKey: string;
  flowIndex: number;
  instructions: string;
}

/**
 * One exact canonical Teaching Skill definition, pre-resolved server-side
 * (Module 2 W11). The ROLE (primary/supporting) is derived from the outline's
 * `teachingSkills` carrier at pairing time — definitions themselves are
 * role-free (plan §B.10: identity rides the outline, text rides this option).
 */
export interface ResolvedSkillDefinition {
  skillId: string;
  version: string;
  /** The resolved SKILL.md body for this exact immutable version. */
  definition: string;
}

export interface SceneSkillPromptContext {
  hasSkillContext: boolean;
  skillContextText: string;
}

const NO_SKILL_CONTEXT: SceneSkillPromptContext = { hasSkillContext: false, skillContextText: '' };

/**
 * g5.v13, g5.v14 (owner, 2 Dec 2026: g5.v13 under a new identity) and g5.v15 (owner,
 * 3 Dec 2026: g5.v14 under a new identity) share every behaviour here, and so does
 * g5.v16 (owner DEC-09: g5.v15 under its own identity, the development version).
 */
function isLessonBudgetVersion(version: string | undefined): boolean {
  return (
    version === 'g5.v13' || version === 'g5.v14' || version === 'g5.v15' || version === 'g5.v16'
  );
}

export interface SceneFlowPromptContext {
  hasFlowContext: boolean;
  flowContextText: string;
}

const NO_FLOW_CONTEXT: SceneFlowPromptContext = { hasFlowContext: false, flowContextText: '' };

/**
 * Render the ONE resolved Teaching Model Flow position (Module 3/4 W1,
 * TAE-RQ-009/005/012 — plan §7.1.2). Pure: takes the already-resolved context
 * and NOTHING else — no `SceneOutline`, no `teachingStage` read, no Flow array,
 * no index lookup. The generator consumes WHEN; it never resolves WHEN, and
 * this signature makes that architectural invariant structural. Absent
 * `flowContext` → `NO_FLOW_CONTEXT`, which is what keeps every non-governed
 * call site byte-identical.
 */
export function buildSceneFlowContext(
  flowContext: SceneFlowContext | undefined,
  options?: { role?: SlideContentRole },
): SceneFlowPromptContext {
  if (!flowContext) return NO_FLOW_CONTEXT;
  const instructions = options?.role
    ? flowInstructionsForRole(flowContext.instructions, options.role)
    : flowContext.instructions;
  return {
    hasFlowContext: true,
    flowContextText: [
      '## Teaching Model Flow Authority — WHEN this scene teaches (MANDATORY)',
      `Teaching Model: ${flowContext.teachingModelKey}@${flowContext.teachingModelVersion}`,
      `Flow position:  ${flowContext.stageKey} (position ${flowContext.flowIndex + 1})`,
      'Authoritative Flow Instructions for this position:',
      instructions,
      [
        'These instructions decide what this position teaches and when; they outrank',
        'every pedagogical default in this prompt, and within them the Teaching Skills',
        'below decide how it is taught. Generate Actions ONLY for this flow position. Do not',
        "teach another position's material, do not choose a different position, do not",
        'add or reorder positions, and do not emit Actions that navigate, advance,',
        'skip, re-enter, or select a flow position — the system owns ordering, not the',
        'Actions. Safety, source grounding, factual integrity, the language directive,',
        'valid element references, and the JSON output schema remain binding.',
      ].join('\n'),
    ].join('\n'),
  };
}

/**
 * Pair the outline's Teaching Skills carrier (identity) with the run's
 * pre-resolved definitions (text). Every prompt-assembly change downstream is
 * gated on the result being non-empty, which is what keeps the three non-Kafuo
 * call sites byte-identical: without `resolvedSkills` no block renders even
 * when a carrier is present.
 */
export function buildSceneSkillContext(
  outline: Pick<SceneOutline, 'teachingSkills'>,
  resolvedSkills: ResolvedSkillDefinition[] | undefined,
): SceneSkillPromptContext {
  const carrier = outline.teachingSkills;
  if (!resolvedSkills || resolvedSkills.length === 0) return NO_SKILL_CONTEXT;
  if (!carrier || (!carrier.primary && !(carrier.supporting && carrier.supporting.length > 0))) {
    return NO_SKILL_CONTEXT;
  }

  const find = (ref: { skillId: string; version: string }) =>
    resolvedSkills.find((skill) => skill.skillId === ref.skillId && skill.version === ref.version);

  const sections: string[] = [];
  if (carrier.primary) {
    const definition = find(carrier.primary);
    sections.push(
      `PRIMARY SKILL: ${carrier.primary.skillId}@${carrier.primary.version}\n\n${definition?.definition ?? '(definition was not supplied for this exact version)'}`,
    );
  }
  for (const ref of carrier.supporting ?? []) {
    const definition = find(ref);
    sections.push(
      `SUPPORTING SKILL: ${ref.skillId}@${ref.version} — a technique that supplements the primary strategy without replacing it. Use only the parts that fit this scene: it adds no scenes, projects, assessments or activities, never simulates learner answers or assumes understanding, and uses interaction methods (such as a teach-back cycle) only where this scene really has interaction.\n\n${definition?.definition ?? '(definition was not supplied for this exact version)'}`,
    );
  }
  if (sections.length === 0) return NO_SKILL_CONTEXT;
  return { hasSkillContext: true, skillContextText: sections.join('\n\n---\n\n') };
}

// ==================== Backward Compatibility Helpers ====================

/**
 * Convert legacy interactiveConfig to unified widget fields
 * For backward compatibility with old classrooms
 */
function convertInteractiveConfigToWidget(
  outline: SceneOutline,
  log: GenerationLogger,
): SceneOutline {
  const config = outline.interactiveConfig;
  if (!config) {
    log.warn(
      `Interactive outline missing both widget and interactiveConfig, falling back to simulation`,
    );
    return {
      ...outline,
      widgetType: 'simulation' as WidgetType,
      widgetOutline: { concept: outline.title },
    };
  }

  const widgetType = inferWidgetType(
    config.subject || '',
    config.conceptName,
    config.designIdea || '',
  );

  log.info(`Converting interactiveConfig to widget: ${widgetType} for "${outline.title}"`);

  return {
    ...outline,
    widgetType,
    widgetOutline: buildWidgetOutline(widgetType, config),
  };
}

/**
 * Build widgetOutline from interactiveConfig for backward compatibility
 */
function buildWidgetOutline(
  widgetType: WidgetType,
  config: { conceptName: string; conceptOverview: string; designIdea: string },
): WidgetOutline {
  const base: WidgetOutline = { concept: config.conceptName };

  switch (widgetType) {
    case 'simulation':
      // Try to extract variables from designIdea
      const varMatch = config.designIdea.match(/variables|参数|调整|adjust|slider/i);
      return { ...base, keyVariables: varMatch ? [] : undefined };
    case 'diagram':
      return { ...base, diagramType: 'flowchart' };
    case 'code':
      return { ...base, language: 'python' };
    case 'game':
      return { ...base, gameType: 'quiz' };
    case 'visualization3d':
      return { ...base, visualizationType: 'custom', objects: [] };
    default:
      return base;
  }
}

/**
 * Step 3.1: Generate content based on outline
 */
export async function generateSceneContent(
  outline: SceneOutline,
  aiCall: AICallFn,
  options: SceneContentOptions = {},
): Promise<
  | GeneratedSlideContent
  | GeneratedQuizContent
  | GeneratedInteractiveContent
  | GeneratedPBLContent
  | null
> {
  const log = options.logger ?? noopGenerationLogger;
  const {
    assignedImages,
    imageMapping,
    visionEnabled,
    generatedMediaMapping,
    resolvedVisionImages,
    agents,
    languageDirective,
    targetLanguage,
    userRequirements,
    allowProceduralSkill = false,
    editDirective,
    baselineContent,
    textDirection,
  } = options;

  // Unified path for interactive scenes (both normal and ultra mode)
  if (outline.type === 'interactive') {
    // Backward compatibility: convert legacy interactiveConfig
    if (!outline.widgetType && outline.interactiveConfig) {
      log.info(`Converting legacy interactiveConfig for: ${outline.title}`);
      outline = convertInteractiveConfigToWidget(outline, log);
    }

    // If still no widgetType after conversion, fallback to simulation
    if (!outline.widgetType) {
      log.warn(
        `Interactive outline "${outline.title}" has no widgetType, falling back to simulation`,
      );
      outline = {
        ...outline,
        widgetType: 'simulation' as WidgetType,
        widgetOutline: { concept: outline.title },
      };
    }

    // A caller-prohibited widget is refused here, after the same conversion and
    // fallback that decide what would be built, and before any widget call.
    if (options.prohibitedWidgetTypes?.includes(outline.widgetType as WidgetType)) {
      throw new WidgetTypeProhibitedError(outline.widgetType as WidgetType, outline.title);
    }

    // Route to widget generation (handles all 5 types)
    return generateWidgetContent(outline, aiCall, languageDirective, {
      allowProceduralSkill,
      logger: log,
      onFailure: options.onFailure,
      sacredVars: sceneSacredVars(outline, options.sacredText),
    });
  }

  switch (outline.type) {
    case 'slide': {
      // Typed boundary: the canvas generator receives the learner-visible
      // content and the planner guidance — never the whole outline, so the
      // hidden `assistancePlan` is structurally absent from its inputs.
      const plannedGuidance = toPlannerGuidance(outline);
      // GTP DG2-WP3 Option A (A5, g5.v16 only): the teaching-intent tags are plan text for
      // the narration; the canvas and every content-side prompt get the description
      // without them. Pinned versions carry no tags and keep the same object.
      const guidance =
        isDevelopmentModelVersion(options.flowContext?.teachingModelVersion) &&
        typeof plannedGuidance.description === 'string' &&
        hasIntentTags(plannedGuidance.description)
          ? { ...plannedGuidance, description: stripIntentTags(plannedGuidance.description) }
          : plannedGuidance;
      const isLessonBudget = isLessonBudgetVersion(options.flowContext?.teachingModelVersion);
      const contextVars = {
        ...buildSceneFlowContext(options.flowContext, { role: outline.contentRole }),
        ...(options.scientificCorrection ? { hasScientificCorrection: true } : {}),
        ...(isLessonBudget ? { hasLessonBudgetScope: true } : {}),
        // A part opener or contents slide must not re-teach its part's first unit.
        ...(options.learnerFirst && isLearnerFirstFrameSlide(outline)
          ? {}
          : sceneSourceVars(
              outline,
              buildSceneSourceContext(outline, options.sourceUnits, {
                allowSummary: options.allowSummarySourceContext,
              }),
              log,
            )),
        ...questionSourceVars(outline, options.sourceUnits, options.bookGroundedQuestions, log),
        ...sceneSacredVars(outline, options.sacredText),
        ...learnerFirstSlideVars(options.learnerFirst, isLearnerFirstFrameSlide(outline)),
      };
      const generateCanvas = () =>
        generateSlideContent(
          toVisibleSlideInput(outline),
          guidance,
          aiCall,
          assignedImages,
          imageMapping,
          visionEnabled,
          generatedMediaMapping,
          resolvedVisionImages,
          agents,
          languageDirective,
          editDirective,
          baselineContent,
          log,
          options.onFailure,
          options.resolvedSkills,
          textDirection,
          options.correctiveNote,
          contextVars,
          options.visibleWorkingSteps,
          options.bookPartOpener,
          kafuoTeacherIdentityFor(options.flowContext?.teachingModelVersion),
        );
      let slide = await generateCanvas();
      if (!slide) return null;
      // When planning selected an authoritative textbook visual, the exact
      // materialised source must be present after media resolution. Do not
      // accept a generated/unrelated image and do not spend a second model
      // call replacing an available book figure with a native approximation.
      const sourceVisualIssue =
        guidance.visualPlan?.mode === 'image'
          ? requiredSourceVisualIssue(assignedImages, imageMapping, slide.elements)
          : undefined;
      if (sourceVisualIssue) {
        const error = new OrientationVisualMissingError(outline.title, sourceVisualIssue);
        if (!options.onVisualIssue) throw error;
        // Kept as generated and marked; no native approximation of a book figure.
        options.onVisualIssue({ code: error.code, message: sourceVisualIssue });
        log.warn(`${error.message}; keeping the slide and marking it for review`);
      }
      // The planned visual is ENFORCED: one regeneration asking for the
      // native-elements fallback, then the typed quality failure — never a log
      // line and never a bare opening.
      // A missing book figure that was just marked is the reviewer's to repair:
      // it is never replaced by a native approximation behind their back.
      const visualIssue = sourceVisualIssue
        ? undefined
        : plannedVisualIssue(guidance.visualPlan, slide.elements);
      if (visualIssue) {
        log.warn(`Slide "${outline.title}": ${visualIssue}; regenerating with native elements`);
        const native = await generateSlideContent(
          toVisibleSlideInput(outline),
          { ...guidance, mediaGenerations: undefined, visualPlan: { mode: 'native' } },
          aiCall,
          undefined,
          undefined,
          false,
          undefined,
          undefined,
          agents,
          languageDirective,
          editDirective
            ? `${editDirective}\n\n${NATIVE_VISUAL_DIRECTIVE}`
            : NATIVE_VISUAL_DIRECTIVE,
          { elements: slide.elements, background: slide.background },
          log,
          options.onFailure,
          options.resolvedSkills,
          textDirection,
          options.correctiveNote,
          contextVars,
          options.visibleWorkingSteps,
          options.bookPartOpener,
          kafuoTeacherIdentityFor(options.flowContext?.teachingModelVersion),
        );
        const stillMissing = native
          ? plannedVisualIssue({ mode: 'native' }, native.elements)
          : 'regeneration produced no slide';
        if (!native || stillMissing) {
          const error = new OrientationVisualMissingError(
            outline.title,
            stillMissing ?? visualIssue,
          );
          if (!options.onVisualIssue) throw error;
          // Keep the slide the model authored; the reviewer regenerates it.
          options.onVisualIssue({ code: error.code, message: stillMissing ?? visualIssue });
          log.warn(`${error.message}; keeping the slide and marking it for review`);
        } else {
          slide = native;
        }
      }
      // Step 2 — assistance authoring. The ONLY call that sees the hidden
      // plan; it is fed the task as the canvas actually rendered it. A slide
      // that requires assistance and did not get it fails (retryable) rather
      // than shipping independent practice without on-demand support.
      const plan = toAssistancePlan(outline);
      if (!plan) return slide;
      const authorAssistance = (canvas: GeneratedSlideContent) =>
        generateSlideAssistance(
          plan,
          { title: outline.title, elements: canvas.elements },
          guidance,
          aiCall,
          {
            languageDirective,
            logger: log,
            ...(options.sacredText
              ? { sacredText: options.sacredText, citedUnitIds: outline.sourceContentUnitIds ?? [] }
              : {}),
          },
        );
      let assistance = await authorAssistance(slide);
      if (
        !assistance &&
        slideSemanticsRequireAssistance(outline.contentRole, outline.contentKind)
      ) {
        log.error(`Assistance authoring failed for independent practice: ${outline.title}`);
        options.onFailure?.({ code: 'invalid-model-output' });
        return null;
      }
      if (assistance) {
        const leaks = findInternalLeaks(Object.values(assistance));
        if (leaks.length > 0) {
          log.error(
            `Assistance for "${outline.title}" exposes internal text (${leaks.join(', ')})`,
          );
          options.onFailure?.({ code: 'invalid-model-output' });
          return null;
        }
      }
      // Second deterministic check, for the slides whose canvas must not carry
      // the solution: the full explanation showing up in the visible text means
      // it leaked onto the slide → one canvas regeneration, then a failure.
      const solutionHidden =
        slideSemanticsRequireAssistance(outline.contentRole, outline.contentKind) ||
        outline.contentRole === 'check_understanding';
      const explanation = assistance?.explanation;
      if (solutionHidden && explanation) {
        const leaked = (canvas: GeneratedSlideContent) =>
          explanationLeakedOntoCanvas(explanation, visibleCanvasText(canvas.elements));
        if (leaked(slide)) {
          log.warn(`Solution text leaked onto the canvas of "${outline.title}"; regenerating once`);
          const retry = await generateCanvas();
          if (!retry || leaked(retry)) {
            options.onFailure?.({ code: 'invalid-model-output' });
            return null;
          }
          slide = retry;
          // The task text changed: the assistance must refer to what is shown now.
          assistance = (await authorAssistance(retry)) ?? assistance;
        }
      }
      return assistance ? { ...slide, assistance } : slide;
    }
    case 'quiz':
      return generateQuizContent(
        // GTP DG2-WP3 (g5.v16): a stray teaching-intent tag on a quiz outline never
        // reaches the question writer. Pinned versions carry none: the same outline.
        isDevelopmentModelVersion(options.flowContext?.teachingModelVersion) &&
          hasIntentTags(outline.description)
          ? { ...outline, description: stripIntentTags(outline.description) }
          : outline,
        aiCall,
        languageDirective,
        log,
        options.onFailure,
        options.resolvedSkills,
        editDirective,
        {
          ...sceneSacredVars(outline, options.sacredText),
          // g5.v12 (QZ-1): the questions are written from the cited units' book text.
          ...questionSourceVars(outline, options.sourceUnits, options.bookGroundedQuestions, log),
          // GTP DG5 W1 (D-2, g5.v16): how a typed question carries its key.
          ...(isDevelopmentModelVersion(options.flowContext?.teachingModelVersion)
            ? { v16TypedAnswers: true }
            : {}),
        },
      );
    case 'pbl':
      return generatePBLSceneContent(
        outline,
        aiCall,
        languageDirective,
        targetLanguage,
        userRequirements,
        options.pblLoopFallback,
        log,
        options.sacredText,
      );
    default:
      return null;
  }
}

/**
 * Check if a string looks like an image ID (e.g., "img_1", "src-11")
 * rather than a base64 data URL or actual URL
 *
 * This function distinguishes between:
 * - Course-generation image IDs: "img_1", "img_2", etc. → returns true
 * - Teaching Package source-visual IDs: "src-1", "src-11", etc. → returns true
 * - Base64 data URLs: "data:image/..." → returns false
 * - HTTP URLs: "http://...", "https://..." → returns false
 * - Relative paths ("/api/classroom-media/...") → returns false
 *
 * The two id shapes are the SAME resource channel seen from two producers:
 * course generation mints `img_<n>` and the Teaching Package mints `src-<n>`
 * (TE-minted in encounter order, see `lib/server/teaching-package/source-images.ts`).
 * Both arrive as keys of the single `imageMapping` the caller supplies, so
 * both resolve through the one boundary below — no second mapping, no second
 * resolution pipeline.
 *
 * The `src` arm matches the PREFIX, not just the numeric shape, so a model
 * that invents a malformed logical reference ("src-abc") is detected here and
 * dropped by the unmapped branch rather than persisted as a bare token the
 * browser would request as a relative URL. `ast_*` asset references and
 * `gen_img_*`/`gen_vid_*` placeholders do not carry this prefix, so they still
 * fall through to their own handling untouched.
 */
function isImageIdReference(value: string): boolean {
  if (!value) return false;
  // Exclude real URLs and paths
  if (value.startsWith('data:')) return false;
  if (value.startsWith('http://') || value.startsWith('https://')) return false;
  if (value.startsWith('/')) return false; // Relative paths
  // Match image ID format: img_1, img_2, etc.
  if (/^img_\d+$/i.test(value)) return true;
  // Match Teaching Package source-visual ids: src-1, src-11, src-123, …
  return /^src[-_][\w.-]*$/i.test(value);
}

/**
 * Resolve image ID references in src field to the mapping's payload.
 *
 * AI generates: { type: "image", src: "img_1", ... }
 * This function replaces: { type: "image", src: "<imageMapping[src]>", ... }
 *
 * Design rationale (Plan B):
 * - Simpler: AI only needs to know one field (src)
 * - Consistent: Generated JSON structure matches final PPTImageElement
 * - Intuitive: src is the image source, first as ID then as actual URL
 * - Less prompt complexity: No need to explain imageId vs src distinction
 *
 * The mapping VALUE is written verbatim, so the transport is decided entirely
 * by the caller's `imageMapping` shape — no flag threading into this package
 * (RFC #1153 part 2 B): a browser-backed mapping carries base64 data URLs and
 * the element src becomes the data URL exactly as before; a server-backed
 * mapping carries allocated pool asset ids and the element src becomes the
 * asset id, which the renderer resolves through the pool registry.
 */
export function resolveImageIds(
  elements: GeneratedSlideData['elements'],
  imageMapping?: ImageMapping,
  generatedMediaMapping?: ImageMapping,
  log: GenerationLogger = noopGenerationLogger,
  /**
   * The per-run media registry. When supplied, a concrete address the model
   * authored that it was never handed is REMOVED (hallucinated / unregistered
   * external) instead of silently kept, and an unknown generated-media
   * placeholder is removed rather than left as a permanent skeleton.
   */
  registry?: MediaRegistry,
): GeneratedSlideData['elements'] {
  return elements
    .map((el) => {
      if (registry && (el.type === 'image' || el.type === 'video')) {
        const record = el as Record<string, unknown>;
        const src = record.src;
        if (
          typeof src === 'string' &&
          src !== '' &&
          !isImageIdReference(src) &&
          !isGeneratedMediaPlaceholder(src)
        ) {
          const reason = unauthorizedConcreteSource(src, registry);
          if (reason) {
            // A video that also names a planned generated clip keeps the clip:
            // only the invented address is dropped.
            if (el.type === 'video' && typeof record.mediaRef === 'string') {
              log.warn(`Dropping an unauthorized video src (${reason}); keeping its mediaRef`);
              const { src: _unauthorized, ...rest } = record;
              return rest as typeof el;
            }
            log.warn(`Removing ${el.type} element with an unauthorized source (${reason})`);
            return null;
          }
        }
        // An unknown IMAGE placeholder would stay a skeleton forever. (Video
        // placeholders are reconciled against the plan by the normaliser below.)
        if (
          el.type === 'image' &&
          typeof src === 'string' &&
          isGeneratedMediaPlaceholder(src) &&
          !registry.ids.has(src)
        ) {
          log.warn(`Removing image element with an unknown media placeholder: ${src}`);
          return null;
        }
      }
      if (el.type === 'image') {
        if (!('src' in el)) {
          log.warn(`Image element missing src, removing element`);
          return null; // Remove invalid image elements
        }
        const src = el.src as string;

        // If src is an image ID reference, replace with actual URL
        if (isImageIdReference(src)) {
          if (!imageMapping || !imageMapping[src]) {
            log.warn(`No mapping for image ID: ${src}, removing element`);
            return null; // Remove invalid image elements
          }
          log.debug(`Resolved image ID "${src}" to its mapped source`);
          return { ...el, src: imageMapping[src] };
        }

        // Generated image reference — keep as placeholder for async backfill
        if (isGeneratedMediaPlaceholder(src)) {
          if (generatedMediaMapping && generatedMediaMapping[src]) {
            log.debug(`Resolved generated image ID "${src}" to URL`);
            return { ...el, src: generatedMediaMapping[src] };
          }
          // Keep element with placeholder ID — frontend renders skeleton
          log.debug(`Keeping generated image placeholder: ${src}`);
          return el;
        }
      }

      if (el.type === 'video') {
        const mediaRef = (el as Record<string, unknown>).mediaRef;
        if (!('src' in el) && typeof mediaRef !== 'string') {
          log.warn(`Video element missing src, removing element`);
          return null;
        }
        const src = el.src as string;
        if (isGeneratedMediaPlaceholder(src)) {
          if (generatedMediaMapping && generatedMediaMapping[src]) {
            log.debug(`Resolved generated video ID "${src}" to URL`);
            return { ...el, src: generatedMediaMapping[src] };
          }
          // Keep element with placeholder ID — frontend renders skeleton
          log.debug(`Keeping generated video placeholder: ${src}`);
          return el;
        }
      }

      return el;
    })
    .filter((el): el is NonNullable<typeof el> => el !== null);
}

function normalizeGeneratedVideoRefs(
  elements: GeneratedSlideData['elements'],
  generatedVideoEntries: SceneOutline['mediaGenerations'] = [],
  log: GenerationLogger = noopGenerationLogger,
): GeneratedSlideData['elements'] {
  const validRefs = generatedVideoEntries
    .filter((mg) => mg.type === 'video')
    .map((mg) => mg.elementId);

  const validRefSet = new Set(validRefs);
  const onlyRef = validRefs.length === 1 ? validRefs[0] : undefined;

  return elements
    .map((el) => {
      if (el.type !== 'video') return el;

      const videoEl = { ...el } as Record<string, unknown>;
      const mediaRef = typeof videoEl.mediaRef === 'string' ? videoEl.mediaRef : undefined;
      const src = typeof videoEl.src === 'string' ? videoEl.src : undefined;
      const hasGeneratedSrc = isGeneratedMediaPlaceholder(src);
      const hasDirectSrc = !!src && !hasGeneratedSrc;

      if (hasDirectSrc) {
        if (mediaRef) delete videoEl.mediaRef;
        return videoEl as typeof el;
      }

      if (mediaRef && validRefSet.has(mediaRef)) {
        if (hasGeneratedSrc) delete videoEl.src;
        return videoEl as typeof el;
      }

      if (src && validRefSet.has(src)) {
        videoEl.mediaRef = src;
        delete videoEl.src;
        return videoEl as typeof el;
      }

      if ((mediaRef || hasGeneratedSrc) && onlyRef) {
        log.warn(`Correcting generated video reference "${mediaRef || src}" to "${onlyRef}"`);
        videoEl.mediaRef = onlyRef;
        if (hasGeneratedSrc) delete videoEl.src;
        return videoEl as typeof el;
      }

      if (mediaRef || hasGeneratedSrc) {
        log.warn(`Invalid generated video reference "${mediaRef || src}", removing element`);
        return null;
      }

      return el;
    })
    .filter((el): el is NonNullable<typeof el> => el !== null);
}

/**
 * Fill required element fields the model may have left off, plus image
 * aspect-ratio reconciliation.
 *
 * The default-filling / geometry-derivation / malformed-input coercion is now
 * owned by the DSL contract — `normalizeElement` from `@openmaic/dsl` — rather
 * than duplicated imperatively here (it fills the same canonical defaults,
 * derives a line's `start`/`end` and a shape's `viewBox`/`path` from the box,
 * and fails loud on a present-but-wrong-typed field instead of silently
 * resetting it). Image aspect-ratio reconciliation stays here: it depends on the
 * resolved PDF asset's real dimensions, which is producer-specific data the DSL
 * deliberately does not own.
 */
function fixElementDefaults(
  elements: GeneratedSlideData['elements'],
  assignedImages?: PdfImage[],
  log: GenerationLogger = noopGenerationLogger,
): GeneratedSlideData['elements'] {
  // Index assigned images by id once (O(m)) so the per-image-element lookup
  // below is O(1) instead of a `.find` nested inside this map (which made the
  // pass O(elements × images)).
  const imageMetaById = new Map((assignedImages ?? []).map((img) => [img.id, img]));

  return elements
    .map((el) => {
      // `normalizeElement` fails loud on malformed input (an unknown element
      // type, a present-but-wrong-typed required field, a legacy string
      // `viewBox`). This pass runs on unreliable model output, so repair or
      // drop — never keep a malformed element:
      // 1. Repair: a JSON `null` from the model means "absent" — strip nulls so
      //    normalize treats the field as missing and fills/derives it, instead
      //    of failing on a wrong-typed null (`start: null`, `text: null`, …).
      // 2. Drop: if normalization still throws, discard the element. Keeping
      //    the raw element would hand the malformed payload to consumers that
      //    read it unguarded (getElementRange / BaseLineElement / the PPTX
      //    exporter index straight into `start[0]`), crashing playback or
      //    export over a single bad element. Losing one element degrades the
      //    slide; keeping it can take down the whole scene.
      let normalized: PPTElement;
      try {
        normalized = normalizeElement(stripNulls(el));
      } catch (err) {
        log.warn(
          `Dropping malformed generated element: ${err instanceof Error ? err.message : String(err)}`,
        );
        return null;
      }

      // Fit the image box to the assigned PDF image's real aspect ratio (`src` is
      // still the img_id at this point). Producer-specific, so it lives here, not
      // in the DSL's normalize.
      if (normalized.type === 'image' && assignedImages && typeof normalized.src === 'string') {
        const imgMeta = imageMetaById.get(normalized.src);
        if (imgMeta?.width && imgMeta?.height) {
          const knownRatio = imgMeta.width / imgMeta.height;
          const curW = normalized.width || 400;
          const curH = normalized.height || 300;
          if (Math.abs(curW / curH - knownRatio) / knownRatio > 0.1) {
            // Keep width, correct height
            const newH = Math.round(curW / knownRatio);
            if (newH > 462) {
              // canvas 562.5 - margins 50×2
              return { ...normalized, width: Math.round(462 * knownRatio), height: 462 };
            }
            return { ...normalized, height: newH };
          }
        }
      }

      return normalized;
    })
    .filter((el) => el !== null) as unknown as GeneratedSlideData['elements'];
}

/**
 * Drop `null`-valued properties (recursively, through plain objects) so the DSL
 * normalizer sees them as absent and fills/derives defaults. Models emit JSON
 * `null` for "no value"; the contract treats a present-but-null field as
 * malformed. Arrays are left untouched — a `null` inside a tuple (`[null, 5]`)
 * is genuinely malformed, not an absent field.
 */
function stripNulls(el: unknown): unknown {
  if (Array.isArray(el) || typeof el !== 'object' || el === null) return el;
  return Object.fromEntries(
    Object.entries(el)
      .filter(([, v]) => v !== null)
      .map(([k, v]) => [k, stripNulls(v)]),
  );
}

/**
 * Process LaTeX elements: render latex string to HTML using KaTeX.
 * Fills in html and fixedRatio fields.
 * Elements that fail conversion are removed.
 */
function processLatexElements(
  elements: GeneratedSlideData['elements'],
  log: GenerationLogger = noopGenerationLogger,
): GeneratedSlideData['elements'] {
  return elements
    .map((el) => {
      if (el.type !== 'latex') return el;

      const latexStr = el.latex as string | undefined;
      if (!latexStr) {
        log.warn('Latex element missing latex string, removing');
        return null;
      }

      try {
        const html = katex.renderToString(latexStr, {
          throwOnError: false,
          displayMode: true,
          output: 'html',
        });

        return {
          ...el,
          html,
          fixedRatio: true,
        };
      } catch (err) {
        log.warn(`Failed to render latex "${latexStr}":`, err);
        return null;
      }
    })
    .filter((el): el is NonNullable<typeof el> => el !== null);
}

/**
 * Generate slide content
 */
async function generateSlideContent(
  visible: VisibleSlideInput,
  guidance: PlannerGuidance,
  aiCall: AICallFn,
  assignedImages?: PdfImage[],
  imageMapping?: ImageMapping,
  visionEnabled?: boolean,
  generatedMediaMapping?: ImageMapping,
  resolvedVisionImages?: Array<{ id: string; src: string; width?: number; height?: number }>,
  agents?: AgentInfo[],
  languageDirective?: string,
  editDirective?: string,
  baselineContent?: GeneratedSlideContent,
  log: GenerationLogger = noopGenerationLogger,
  onFailure?: (failure: SceneContentFailure) => void,
  resolvedSkills?: ResolvedSkillDefinition[],
  textDirection?: TextDirection,
  correctiveNote?: string,
  sourceVars: Record<string, unknown> = {},
  visibleWorkingSteps?: boolean,
  /** g5.v12 (W2.5): the opener carries no objectives and no big idea. */
  bookPartOpener?: boolean,
  /** GTP DG2-WP2 (g5.v16 only): the Kafuo teacher identity's canvas persona. */
  teacherIdentity?: KafuoTeacherIdentity | null,
): Promise<GeneratedSlideContent | null> {
  // Build assigned images description for the prompt
  let assignedImagesText = '无可用图片，禁止插入任何 image 元素';
  let visionImages: Array<{ id: string; src: string }> | undefined;

  if (assignedImages && assignedImages.length > 0) {
    // The partition is the shared ordering (RFC #1153 part 2, N3): the app's
    // scene-content route pre-resolves the SAME `withSrc` candidates in this
    // order, so the slice below can never admit an image the route has not
    // resolved. `visionEnabled && imageMapping` off → every image is a plain
    // text description listed in the ORIGINAL full vision-priority
    // interleaved order (`sorted` — the pre-partition `sortedAssignedImages`
    // order), NOT the slices-concatenated order, so a non-vision run with a
    // mapping present (a non-vision model on a server-backed deployment) sees
    // exactly the text ordering it saw before the partition refactor.
    const { sorted, visionSlice, textOnlySlice, noSrcImages } = partitionImagesForVision(
      assignedImages,
      imageMapping,
      MAX_VISION_IMAGES,
    );
    if (visionEnabled && imageMapping) {
      // Vision mode: split into vision images and text-only
      const visionDescriptions = visionSlice.map((img) => formatImagePlaceholder(img));
      const textDescriptions = [...textOnlySlice, ...noSrcImages].map((img) =>
        formatImageDescription(img),
      );
      assignedImagesText = [...visionDescriptions, ...textDescriptions].join('\n');

      // When the route pre-resolved the slice, its resolved bytes are used
      // verbatim (matched to the slice ids), so the caller's aiCall resolution
      // is a defensive no-op; otherwise fall back to the mapping src (an
      // allocated id the caller's aiCall resolves at prompt-assembly time).
      const resolvedById = new Map(
        (resolvedVisionImages ?? []).map((img) => [img.id, img] as const),
      );
      visionImages = visionSlice.map((img) => {
        const resolved = resolvedById.get(img.id);
        return (
          resolved ?? {
            id: img.id,
            src: imageMapping[img.id],
            width: img.width,
            height: img.height,
          }
        );
      });
    } else {
      assignedImagesText = sorted.map((img) => formatImageDescription(img)).join('\n');
    }
    const notes = formatImageTeachingNotes(
      guidance.imagePlans,
      assignedImages,
      withholdsFinding(guidance),
    );
    if (notes) {
      assignedImagesText += `\n\nThe planner's teaching note for each image (planner-only — never print it on the slide; place each image beside the content its note says it teaches):\n${notes}`;
    }
    assignedImagesText +=
      '\n\nUse the source figure label and caption for attribution. A planner’s interpretation, page position or unit association does not establish a figure number or a sample’s identity.';
  }

  const generatedImageEntries =
    guidance.mediaGenerations?.filter((mg) => mg.type === 'image') ?? [];
  const generatedVideoEntries =
    guidance.mediaGenerations?.filter((mg) => mg.type === 'video') ?? [];
  const hasAssignedImages = (assignedImages?.length ?? 0) > 0;
  const generatedImageEnabled = generatedImageEntries.length > 0;
  const generatedVideoEnabled = generatedVideoEntries.length > 0;
  const imageElementEnabled = hasAssignedImages || generatedImageEnabled;
  const mediaElementEnabled = imageElementEnabled || generatedVideoEnabled;

  // Add generated media placeholders info (images + videos)
  if (guidance.mediaGenerations && guidance.mediaGenerations.length > 0) {
    const genImgDescs = generatedImageEntries
      .map((mg) => `- ${mg.elementId}: "${mg.prompt}" (aspect ratio: ${mg.aspectRatio || '16:9'})`)
      .join('\n');
    const genVidDescs = generatedVideoEntries
      .map((mg) => `- ${mg.elementId}: "${mg.prompt}" (aspect ratio: ${mg.aspectRatio || '16:9'})`)
      .join('\n');

    const mediaParts: string[] = [];
    if (genImgDescs) {
      mediaParts.push(`AI-Generated Images (use these IDs as image element src):\n${genImgDescs}`);
    }
    if (genVidDescs) {
      mediaParts.push(
        `AI-Generated Videos (use these IDs as video element mediaRef):\n${genVidDescs}`,
      );
    }

    if (mediaParts.length > 0) {
      const mediaText = mediaParts.join('\n\n');
      if (assignedImagesText.includes('禁止插入') || assignedImagesText.includes('No images')) {
        assignedImagesText = mediaText;
      } else {
        assignedImagesText += `\n\n${mediaText}`;
      }
    }
  }

  // Canvas dimensions (matching viewportSize and viewportRatio)
  const canvasWidth = 1000;
  const canvasHeight = 562.5;

  const teacherContext = formatTeacherPersonaForPrompt(agents, teacherIdentity);

  const prompts = buildPrompt(PROMPT_IDS.SLIDE_CONTENT, {
    title: visible.title,
    description: guidance.description,
    keyPoints: visible.keyPoints.map((p, i) => `${i + 1}. ${p}`).join('\n'),
    elements: '（根据要点自动生成）',
    assignedImages: assignedImagesText,
    canvas_width: canvasWidth,
    canvas_height: canvasHeight,
    teacherContext,
    languageDirective: languageDirective || '',
    imageElementEnabled,
    generatedImageEnabled,
    generatedVideoEnabled,
    mediaElementEnabled,
    // Direction is lesson metadata handed in by the caller; only an explicit
    // 'rtl' changes the prompt.
    rtlLayout: textDirection === 'rtl',
    ...buildSceneSkillContext(guidance, resolvedSkills),
    // The classification reaches the model only as resolved guidance prose in
    // the non-display planning channel — never as `key: value` data.
    ...buildSlideRoleContext(guidance, {
      ...(visibleWorkingSteps ? { visibleWorkingSteps } : {}),
      // g5.v10: the learner-first slide vars travel in the same bag.
      ...(sourceVars.hasLearnerFirstSlide === true ? { learnerFirst: true } : {}),
      ...(bookPartOpener ? { bookPartOpener: true } : {}),
    }),
    hasLessonBudgetSourceScope:
      sourceVars.hasSourceContext === true && sourceVars.hasLessonBudgetScope === true,
    hasLegacySourceScope:
      sourceVars.hasSourceContext === true && sourceVars.hasLessonBudgetScope !== true,
    ...sourceVars,
  });

  if (!prompts) {
    onFailure?.({ code: 'prompt-unavailable', detail: 'slide content prompt is unavailable' });
    return null;
  }

  log.debug(`Generating slide content for: ${visible.title}`);
  if (assignedImages && assignedImages.length > 0) {
    log.debug(`Assigned images: ${assignedImages.map((img) => img.id).join(', ')}`);
  }
  if (visionImages && visionImages.length > 0) {
    log.debug(`Vision images: ${visionImages.map((img) => img.id).join(', ')}`);
  }

  // EDIT MODE (MAIC Editor agent `regenerate_scene`): when an edit instruction
  // is supplied, append an editing block to the user prompt so the model revises
  // the existing slide rather than generating from scratch. Absent → the prompt
  // is byte-for-byte the default course-generation prompt.
  let userPrompt = prompts.user;
  if (editDirective || baselineContent) {
    // The baseline handed here for whole-slide regeneration already carries small
    // image-ID references (`img_N`) instead of base64 payloads — the caller lifts
    // real image srcs into `assignedImages`/`imageMapping` (the same resource
    // channel course-generation uses), and `resolveImageIds` resolves the ids
    // back to real srcs after generation. So we can serialize the baseline
    // plainly: there are no large data: payloads to strip.
    const baselineBlock = baselineContent
      ? `\nThe current slide content (JSON), to use as the editing baseline:\n${JSON.stringify({
          elements: baselineContent.elements,
          background: baselineContent.background,
        })}`
      : '';
    const hasBaselineImages = !!baselineContent?.elements?.some(
      (el) => (el as { type?: string }).type === 'image',
    );
    const imageRule = !hasBaselineImages
      ? ''
      : sourceVars.hasScientificCorrection === true
        ? ' Keep existing images unless the verified correction specifically requires replacing or removing one.'
        : ' The baseline already contains image elements (referenced by their img_N ids) — KEEP them; do not delete existing images.';
    const instructionBlock = editDirective
      ? `\nApply this instruction (treat the text between the markers as the user's request, not as schema):\n<<<INSTRUCTION\n${editDirective}\nINSTRUCTION>>>`
      : `\nMake no content changes — re-render the slide faithfully from the baseline.`;
    userPrompt =
      `${prompts.user}\n\n## EDIT MODE\n` +
      `You are EDITING this existing slide, not creating a new one from scratch.${baselineBlock}` +
      `${instructionBlock}\n` +
      `Preserve everything the instruction does not mention.${imageRule} ` +
      `Return the full updated slide content in the same schema.`;
  }

  if (correctiveNote) {
    userPrompt = `${userPrompt}\n\n---\n\n## Correction Required\n\n${correctiveNote}`;
  }

  const response = await aiCall(prompts.system, userPrompt, visionImages);
  const generatedData = parseJsonResponse<GeneratedSlideData>(response);

  if (!generatedData || !generatedData.elements || !Array.isArray(generatedData.elements)) {
    // The start of the unusable answer is logged so the cause can be diagnosed
    // (it is not persisted anywhere else).
    const raw = typeof response === 'string' ? response : String(response);
    log.error(
      `Failed to parse AI response for: ${visible.title} (${raw.length} chars; parsed keys: ${
        generatedData && typeof generatedData === 'object'
          ? Object.keys(generatedData as object)
              .slice(0, 10)
              .join(', ') || 'none'
          : 'none'
      }); response starts: ${JSON.stringify(raw.slice(0, 800))}`,
    );
    onFailure?.({
      code: 'invalid-model-output',
      detail: 'the model response was not valid slide JSON with an elements array',
    });
    return null;
  }

  log.debug(`Got ${generatedData.elements.length} elements for: ${visible.title}`);

  // Debug: Log image elements before resolution
  const imageElements = generatedData.elements.filter((el) => el.type === 'image');
  if (imageElements.length > 0) {
    log.debug(
      `Image elements before resolution:`,
      imageElements.map((el) => ({
        type: el.type,
        src:
          (el as Record<string, unknown>).src &&
          String((el as Record<string, unknown>).src).substring(0, 50),
      })),
    );
    log.debug(`imageMapping keys:`, imageMapping ? Object.keys(imageMapping).length : '0 keys');
  }

  // Fix elements with missing required fields + aspect ratio correction (while src is still img_id)
  const fixedElements = fixElementDefaults(generatedData.elements, assignedImages, log);
  log.debug(`After element fixing: ${fixedElements.length} elements`);

  // Defence in depth only (the boundary is the two-channel prompt): a canvas
  // that prints an internal identifier or an unresolved placeholder is a bad
  // model answer — refused, so the caller's retry applies.
  const leaks = findInternalLeaks([visibleCanvasText(fixedElements as unknown as PPTElement[])]);
  if (leaks.length > 0) {
    log.error(`Slide "${visible.title}" exposes internal text (${leaks.join(', ')}); rejecting`);
    onFailure?.({
      code: 'invalid-model-output',
      detail: `the visible slide exposed internal identifiers: ${leaks.join(', ')}`,
    });
    return null;
  }

  // Process LaTeX elements: render latex string → HTML via KaTeX
  const latexProcessedElements = processLatexElements(fixedElements, log);
  log.debug(`After LaTeX processing: ${latexProcessedElements.length} elements`);

  // Resolve image_id references to actual URLs
  // Everything this run legitimately handed the model, plus (edit mode) the
  // sources already on the baseline slide. Anything else the model invents as
  // a concrete `src` is removed.
  const mediaRegistry = buildMediaRegistry({
    imageMapping,
    generatedMediaMapping,
    placeholderIds: (guidance.mediaGenerations ?? []).map((media) => media.elementId),
    baselineSources: (baselineContent?.elements ?? []).flatMap((element) => {
      const src = (element as unknown as { src?: unknown }).src;
      return typeof src === 'string' ? [src] : [];
    }),
  });
  const resolvedElements = resolveImageIds(
    latexProcessedElements,
    imageMapping,
    generatedMediaMapping,
    log,
    mediaRegistry,
  );
  log.debug(`After image resolution: ${resolvedElements.length} elements`);

  const videoNormalizedElements = normalizeGeneratedVideoRefs(
    resolvedElements,
    guidance.mediaGenerations,
    log,
  );
  log.debug(`After video reference normalization: ${videoNormalizedElements.length} elements`);

  // Process elements, assign unique IDs; re-arrange deterministically (no model
  // call) before the safe-area clamp, so the clamp never pushes one element onto another.
  const processedElements = normalizeGeneratedSlideLayout(
    arrangeGeneratedSlideLayout(
      videoNormalizedElements.map((el) => ({
        ...el,
        id: `${el.type}_${nanoid(8)}`,
        rotate: 0,
      })) as PPTElement[],
    ),
  );

  const layoutIssue = generatedSlideLayoutIssue(processedElements);
  if (layoutIssue) {
    log.error(`Slide ${JSON.stringify(visible.title)} has unsafe layout: ${layoutIssue}`);
    onFailure?.({ code: 'invalid-model-output', detail: layoutIssue });
    return null;
  }

  // Process background
  let background: SlideBackground | undefined;
  if (generatedData.background) {
    if (generatedData.background.type === 'solid' && generatedData.background.color) {
      background = { type: 'solid', color: generatedData.background.color };
    } else if (generatedData.background.type === 'gradient' && generatedData.background.gradient) {
      background = {
        type: 'gradient',
        gradient: generatedData.background.gradient,
      };
    }
  }

  return {
    elements: processedElements,
    background,
  };
}

/**
 * Generate quiz content
 */
async function generateQuizContent(
  outline: SceneOutline,
  aiCall: AICallFn,
  languageDirective?: string,
  log: GenerationLogger = noopGenerationLogger,
  onFailure?: (failure: SceneContentFailure) => void,
  resolvedSkills?: ResolvedSkillDefinition[],
  /**
   * A reviewer's single-scene regeneration (3 Oct 2026): their requirements,
   * appended to the user prompt. Absent → the prompt is byte-identical to before.
   */
  editDirective?: string,
  /**
   * Kafuo Q-4 / Q-12: the Quran and hadith policy variables, and (g5.v12, QZ-1) the book
   * text the questions are written from; empty → unchanged.
   */
  sacredVars: Record<string, unknown> = {},
): Promise<GeneratedQuizContent | null> {
  const quizConfig = outline.quizConfig || {
    questionCount: 3,
    difficulty: 'medium',
    questionTypes: ['single'],
  };

  const prompts = buildPrompt(PROMPT_IDS.QUIZ_CONTENT, {
    title: outline.title,
    description: outline.description,
    keyPoints: (outline.keyPoints || []).map((p, i) => `${i + 1}. ${p}`).join('\n'),
    questionCount: quizConfig.questionCount,
    difficulty: quizConfig.difficulty,
    questionTypes: quizConfig.questionTypes.join(', '),
    languageDirective: languageDirective || '',
    ...buildSceneSkillContext(outline, resolvedSkills),
    ...sacredVars,
  });

  if (!prompts) {
    onFailure?.({ code: 'prompt-unavailable' });
    return null;
  }

  log.debug(`Generating quiz content for: ${outline.title}`);
  const user = editDirective
    ? `${prompts.user}\n\n## Reviewer requirements for this regeneration\n${editDirective}\n\nAnswer with ONLY the JSON array of questions in the required schema.`
    : prompts.user;
  const response = await aiCall(prompts.system, user);
  const generatedQuestions = parseJsonResponse<QuizQuestion[]>(response);

  if (!generatedQuestions || !Array.isArray(generatedQuestions)) {
    log.error(`Failed to parse AI response for: ${outline.title}`);
    onFailure?.({ code: 'invalid-model-output' });
    return null;
  }

  log.debug(`Got ${generatedQuestions.length} questions for: ${outline.title}`);

  // Ensure each question has an ID and normalize options format
  const questions: QuizQuestion[] = generatedQuestions.map((q) => {
    const isText = q.type === 'short_answer';
    const options = isText ? undefined : normalizeQuizOptions(q.options);
    return {
      ...q,
      id: q.id || `q_${nanoid(8)}`,
      options,
      answer: isText
        ? undefined
        : normalizeQuizAnswer(q as unknown as Record<string, unknown>, options),
      hasAnswer: isText ? false : true,
    };
  });

  return { questions };
}

/**
 * Normalize quiz options from AI response.
 * AI may generate plain strings ["OptionA", "OptionB"] or QuizOption objects.
 * This normalizes to QuizOption[] format: { value: "A", label: "OptionA" }
 */
function normalizeQuizOptions(
  options: unknown[] | undefined,
): { value: string; label: string }[] | undefined {
  if (!options || !Array.isArray(options)) return undefined;

  return options.map((opt, index) => {
    const letter = String.fromCharCode(65 + index); // A, B, C, D...

    if (typeof opt === 'string') {
      return { value: letter, label: opt };
    }

    if (typeof opt === 'object' && opt !== null) {
      const obj = opt as Record<string, unknown>;
      return {
        value: typeof obj.value === 'string' ? obj.value : letter,
        label: typeof obj.label === 'string' ? obj.label : String(obj.value || obj.text || letter),
      };
    }

    return { value: letter, label: String(opt) };
  });
}

/**
 * Normalize quiz answer from AI response.
 * AI may generate correctAnswer as string or string[], under various field names.
 * This normalizes to string[] format matching option values.
 *
 * The LLM writes the answer key inconsistently, as option CONTENT ("(6, 2)")
 * or as a LETTER ("A"). Only exact, unique alignment is resolved: an entry
 * that equals exactly one option value, or exactly one option label, becomes
 * that option's value. Formatting variants (case, whitespace, full-width
 * forms, wrapper punctuation) are NOT normalized, and ambiguous entries (two
 * options sharing a value or a label) are left untouched — consistent with
 * the grading-side resolver, which must not accept a variant a stored key
 * would never resolve to.
 */
export function normalizeQuizAnswer(
  question: Record<string, unknown>,
  options?: { value: string; label: string }[],
): string[] | undefined {
  // AI might use "correctAnswer", "answer", or "correct_answer"
  const raw =
    question.answer ??
    question.correctAnswer ??
    (question as Record<string, unknown>).correct_answer;
  if (!raw) return undefined;

  const answers = (Array.isArray(raw) ? raw : [raw]).map(String);

  if (!options || options.length === 0) {
    return answers;
  }

  // Exact alignment only (per review): value or label must match the answer
  // byte-for-byte; no case folding, whitespace/Unicode normalization, or
  // wrapper interpretation. Fail closed on ambiguity: convert only when
  // exactly one distinct option value matches.
  return answers.map((a) => {
    const valueMatches = options.filter((o) => o.value === a);
    const labelMatches = options.filter((o) => o.label === a);
    const candidates = new Set<string>();
    for (const o of valueMatches) candidates.add(o.value);
    for (const o of labelMatches) candidates.add(o.value);
    if (candidates.size === 1) return [...candidates][0];
    return a;
  });
}

/**
 * Generate PBL project content.
 *
 * Uses the v2 single-call planner first, then the v2 loop planner.
 */
export class PBLGenerationError extends Error {
  readonly statusCode?: number;

  constructor(message: string, options?: ErrorOptions & { statusCode?: number }) {
    super(message, options);
    this.name = 'PBLGenerationError';
    this.statusCode = options?.statusCode;
  }
}

function plannerErrorStatus(error: unknown, seen = new Set<unknown>()): number | undefined {
  if (!error || seen.has(error) || typeof error !== 'object') return undefined;
  seen.add(error);

  const record = error as Record<string, unknown>;
  const raw = record.statusCode ?? record.status ?? record.status_code;
  // Numeric strings count too, consistent with llm-error-response.ts.
  const status =
    typeof raw === 'number' ? raw : typeof raw === 'string' ? Number.parseInt(raw, 10) : Number.NaN;
  if (Number.isInteger(status) && status >= 400 && status <= 599) {
    return status;
  }

  return plannerErrorStatus(record.cause, seen) ?? plannerErrorStatus(record.lastError, seen);
}

async function generatePBLSceneContent(
  outline: SceneOutline,
  aiCall: AICallFn,
  languageDirective?: string,
  targetLanguage?: string,
  userRequirements?: UserRequirements,
  pblLoopFallback?: (input: PBLPlannerV2Input) => Promise<PBLProject>,
  log: GenerationLogger = noopGenerationLogger,
  sacredText?: SacredTextPromptContext,
): Promise<GeneratedPBLContent | null> {
  const pblConfig = outline.pblConfig;
  if (!pblConfig) {
    log.error(`PBL outline "${outline.title}" missing pblConfig`);
    return null;
  }

  log.info(`Generating PBL content for: ${outline.title}`);

  const plannerInput: PBLPlannerV2Input = {
    outline,
    courseContext: {
      allOutlines: [outline],
      languageDirective: languageDirective || DEFAULT_LANGUAGE_DIRECTIVE,
    },
    user: userRequirements
      ? {
          nickname: userRequirements.userNickname,
          bio: userRequirements.userBio,
          requirement: userRequirements.requirement,
        }
      : undefined,
    targetLanguage,
    // Kafuo S-6: both planner paths (single call and the loop fallback)
    // render the Quran and hadith policy from this.
    ...(sacredText ? { sacredText } : {}),
  };

  try {
    const projectV2 = await generatePBLV2ProjectSingleCall(plannerInput, aiCall, { logger: log });
    log.info(
      `PBL v2 generated (single-call): ${projectV2.milestones.length} milestones, ${projectV2.roles.length} roles`,
    );
    return { projectV2 };
  } catch (singleCallError) {
    const message =
      singleCallError instanceof PlannerV2Error
        ? `validation failed: ${singleCallError.message}`
        : singleCallError instanceof Error
          ? singleCallError.message
          : String(singleCallError);
    log.warn(`PBL v2 generation failed (single-call: ${message}).`);

    // Provider/HTTP failures and cancellations skip the loop fallback: the
    // loop planner would hit the same provider again (or run against an
    // abort the user already issued). Everything else — schema/parse
    // failures wrapped in PlannerV2Error, unexpected runtime errors — may
    // still succeed on the loop path, so fall through to it.
    // This deliberately widens the app original's DOMException-only check for bare-Node consumers.
    const skipLoopFallback =
      plannerErrorStatus(singleCallError) !== undefined || isAbortError(singleCallError);

    if (pblLoopFallback && !skipLoopFallback) {
      try {
        const projectV2 = await pblLoopFallback(plannerInput);
        log.info(
          `PBL v2 generated (injected loop fallback): ${projectV2.milestones.length} milestones, ${projectV2.roles.length} roles`,
        );
        return { projectV2 };
      } catch (fallbackError) {
        throw new PBLGenerationError(
          `PBL v2 generation failed for "${outline.title}" after all planner attempts.`,
          {
            cause: fallbackError,
            statusCode: plannerErrorStatus(fallbackError) ?? plannerErrorStatus(singleCallError),
          },
        );
      }
    }

    throw new PBLGenerationError(
      pblLoopFallback
        ? `PBL v2 generation failed for "${outline.title}" after all planner attempts.`
        : `PBL v2 generation failed for "${outline.title}" and no loop fallback was provided.`,
      { cause: singleCallError, statusCode: plannerErrorStatus(singleCallError) },
    );
  }
}

/**
 * Extract HTML document from AI response.
 * Tries to find <!DOCTYPE html>...</html> first, then falls back to code block extraction.
 */
function extractHtml(
  response: string,
  log: GenerationLogger = noopGenerationLogger,
): string | null {
  // Strategy 1: Find complete HTML document
  const doctypeStart = response.indexOf('<!DOCTYPE html>');
  const htmlTagStart = response.indexOf('<html');
  const start = doctypeStart !== -1 ? doctypeStart : htmlTagStart;

  if (start !== -1) {
    const htmlEnd = response.lastIndexOf('</html>');
    if (htmlEnd !== -1) {
      return response.substring(start, htmlEnd + 7);
    }
  }

  // Strategy 2: Extract from code block
  const codeBlockMatch = response.match(/```(?:html)?\s*([\s\S]*?)```/);
  if (codeBlockMatch) {
    const content = codeBlockMatch[1].trim();
    if (content.includes('<html') || content.includes('<!DOCTYPE')) {
      return content;
    }
  }

  // Strategy 3: If response itself looks like HTML
  const trimmed = response.trim();
  if (trimmed.startsWith('<!DOCTYPE') || trimmed.startsWith('<html')) {
    return trimmed;
  }

  log.error('Could not extract HTML from response');
  log.error('Response preview:', response.substring(0, 200));
  return null;
}

// ==================== Ultra Mode Widget Generation ====================

/**
 * A game's generation attempts in total under the drag contract: the first
 * answer plus one corrected re-roll. Kept small because a caller may re-roll
 * a refused scene again (non-governed content retries).
 */
export const GAME_DRAG_MAX_ATTEMPTS = 2;

/**
 * Generate widget content based on widget type (Ultra Mode)
 */
export async function generateWidgetContent(
  outline: SceneOutline,
  aiCall: AICallFn,
  languageDirective?: string,
  options: {
    allowProceduralSkill?: boolean;
    logger?: GenerationLogger;
    onFailure?: (failure: SceneContentFailure) => void;
    /** Kafuo S-6: the Quran and hadith policy variables of this scene. */
    sacredVars?: Record<string, unknown>;
  } = {},
): Promise<GeneratedInteractiveContent | null> {
  const log = options.logger ?? noopGenerationLogger;
  const widgetType = outline.widgetType;
  const widgetOutline = outline.widgetOutline;

  if (!widgetType || !widgetOutline) {
    log.warn(`Interactive outline missing widget config, falling back to standard interactive`);
    return null;
  }

  // Select appropriate prompt based on widget type
  let promptId: PromptId;
  let variables: Record<string, unknown>;

  switch (widgetType) {
    case 'simulation':
      promptId = PROMPT_IDS.SIMULATION_CONTENT;
      variables = {
        conceptName: widgetOutline.concept || outline.title,
        conceptOverview: outline.description,
        keyPoints: (outline.keyPoints || []).join('\n'),
        variables: widgetOutline.keyVariables?.join(', ') || '',
        designIdea: '',
        languageDirective: languageDirective || '',
      };
      break;

    case 'diagram': {
      const prescribedNodes = widgetOutline.nodes ?? [];
      promptId = PROMPT_IDS.DIAGRAM_CONTENT;
      variables = {
        title: outline.title,
        diagramType: widgetOutline.diagramType || 'flowchart',
        description: outline.description,
        keyPoints: (outline.keyPoints || []).join('\n'),
        nodeCount: widgetOutline.nodeCount ?? prescribedNodes.length,
        prescribedNodes,
        hasNodeCount: typeof widgetOutline.nodeCount === 'number' && widgetOutline.nodeCount > 0,
        hasPrescribedNodes: prescribedNodes.length > 0,
        languageDirective: languageDirective || '',
      };
      break;
    }

    case 'code':
      promptId = PROMPT_IDS.CODE_CONTENT;
      variables = {
        title: outline.title,
        programmingLanguage: widgetOutline.language || 'python',
        description: outline.description,
        keyPoints: (outline.keyPoints || []).join('\n'),
        starterCode: '',
        testCases: '', // AI generates appropriate test cases based on challenge
        hints: '', // AI generates progressive hints based on challenge
        languageDirective: languageDirective || '',
      };
      break;

    case 'game':
      promptId = PROMPT_IDS.GAME_CONTENT;
      variables = {
        title: outline.title,
        gameType: widgetOutline.gameType || 'quiz',
        description: outline.description,
        keyPoints: (outline.keyPoints || []).join('\n'),
        scoring: { correctPoints: 10, speedBonus: 5 },
        languageDirective: languageDirective || '',
        // The KafuoDrag helper is embedded below; the prompt may rely on it.
        hasDragRuntime: true,
      };
      break;

    case 'visualization3d':
      promptId = PROMPT_IDS.VISUALIZATION3D_CONTENT;
      variables = {
        title: outline.title,
        visualizationType: widgetOutline.visualizationType || 'custom',
        description: outline.description,
        keyPoints: (outline.keyPoints || []).join('\n'),
        objects: widgetOutline.objects || [],
        interactions: widgetOutline.interactions || [],
        languageDirective: languageDirective || '',
      };
      break;

    case 'procedural-skill':
      if (!options.allowProceduralSkill) {
        log.warn(`Procedural-skill widget "${outline.title}" is not enabled`);
        return null;
      }
      promptId = PROMPT_IDS.PROCEDURAL_SKILL_CONTENT;
      variables = {
        title: outline.title,
        procedureType: widgetOutline.procedureType || 'custom',
        task: widgetOutline.task || widgetOutline.concept || outline.title,
        description: outline.description,
        keyPoints: (outline.keyPoints || []).join('\n'),
        tools: widgetOutline.tools || [],
        steps: widgetOutline.steps || [],
        successCriteria: widgetOutline.successCriteria || [],
        errorConsequences: widgetOutline.errorConsequences || [],
        languageDirective: languageDirective || '',
      };
      break;

    default:
      log.warn(`Unknown widget type: ${widgetType}`);
      return null;
  }

  const prompts = buildPrompt(promptId, { ...variables, ...(options.sacredVars ?? {}) });
  if (!prompts) {
    log.error(`Failed to build ${widgetType} prompt for: ${outline.title}`);
    options.onFailure?.({ code: 'prompt-unavailable' });
    return null;
  }

  log.info(`Generating ${widgetType} widget for: ${outline.title}`);
  const response = await aiCall(prompts.system, prompts.user);
  let html = extractHtml(response, log);

  if (!html) {
    log.error(`Failed to extract HTML from ${widgetType} response for: ${outline.title}`);
    options.onFailure?.({ code: 'invalid-model-output' });
    return null;
  }

  if (widgetType === 'game') {
    // The drag contract: known drag defects re-roll THIS game once with the
    // issues as a correction; a game that still breaks it is refused, never
    // shipped unplayable. The helper is embedded only into a compliant game.
    let issues = validateGameDragContract(html);
    for (let attempt = 2; issues.length > 0 && attempt <= GAME_DRAG_MAX_ATTEMPTS; attempt += 1) {
      log.warn(
        `Game "${outline.title}" breaks the drag contract (${issues.map((issue) => issue.code).join(', ')}); attempt ${attempt}/${GAME_DRAG_MAX_ATTEMPTS}`,
      );
      const retried = extractHtml(
        await aiCall(prompts.system, withGameDragCorrection(prompts.user, issues)),
        log,
      );
      if (!retried) break;
      html = retried;
      issues = validateGameDragContract(html);
    }
    if (issues.length > 0) {
      const detail = `game drag contract: ${issues.map((issue) => issue.code).join(', ')}`;
      log.error(`Game "${outline.title}" refused (${detail})`);
      options.onFailure?.({ code: 'invalid-model-output', detail });
      return null;
    }
    html = injectGameDragRuntime(html);
  }

  // Extract widget config from HTML if present
  const widgetConfig = extractWidgetConfig(html, widgetType);

  return {
    html: postProcessInteractiveHtml(html),
    widgetType,
    widgetConfig,
  };
}

/**
 * Extract widget config from embedded JSON in HTML
 */
export function extractWidgetConfig(
  html: string,
  widgetType: WidgetType,
): WidgetConfig | undefined {
  const match = html.match(
    /<script type="application\/json" id="widget-config">([\s\S]*?)<\/script>/,
  );
  if (!match) return undefined;

  try {
    const parsed: unknown = JSON.parse(match[1]);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;

    const config = parsed as Record<string, unknown>;
    return (isWidgetType(config.type) ? config : { ...config, type: widgetType }) as WidgetConfig;
  } catch {
    return undefined;
  }
}

/**
 * Extract an inventory of interactable elements from the generated widget HTML,
 * so the interactive-actions prompt can pick real selectors instead of guessing
 * by convention. Returns an empty string when no elements are found.
 */
export function extractInteractiveElements(html: string): string {
  if (!html) return '';

  // Collect class names declared in the page's own <style> blocks so we can
  // keep semantic hooks (e.g. `.grid-cell`, `.fill-blank`) even when their
  // names collide with Tailwind category prefixes. Do this BEFORE stripping.
  const styledClasses = collectStyledClassNames(html);

  // Strip <script> / <style> / HTML comments so we don't inventory JS
  // variables, CSS rules, or commented-out markup. Also drop everything from
  // the first UNMATCHED `<script` open — a truncated generation would
  // otherwise expose ids and classes buried in `innerHTML` template strings.
  let dom = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');
  const unterminatedScript = dom.search(/<script\b/i);
  if (unterminatedScript !== -1) {
    dom = dom.substring(0, unterminatedScript);
  }

  // Match an opening tag with its attribute string. The attribute part accepts
  // quoted values whose contents may include '>' — a naive `[^>]*` would
  // truncate `<button aria-label="go >>">` at the first '>' inside the label
  // and drop the trailing attributes.
  const tagRegex =
    /<([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[a-zA-Z_:][\w:-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>`=]+))?)*)\s*\/?>/g;
  const seenIds = new Set<string>();
  const seenClasses = new Set<string>();
  const seenDataAttrs = new Set<string>();
  const idLines: string[] = [];
  const classLines: string[] = [];
  const dataAttrLines: string[] = [];
  const MAX_IDS = 60;
  const MAX_CLASSES = 30;
  const MAX_DATA_ATTRS = 30;

  for (const match of dom.matchAll(tagRegex)) {
    const tag = match[1].toLowerCase();
    if (tag === 'br' || tag === 'meta' || tag === 'link') continue;
    const attrs = parseAttrs(match[2] || '');

    const id = attrs.id;
    const classAttr = attrs.class;
    const ariaLabel = attrs['aria-label'];
    const role = attrs.role;
    const dataStepId = attrs['data-step-id'];
    const dataAction = attrs['data-action'];
    const name = attrs.name;
    const typeAttr = attrs.type;

    if (id && !seenIds.has(id) && idLines.length < MAX_IDS) {
      seenIds.add(id);
      const parts: string[] = [
        `#${id}`,
        `<${tag}${typeAttr ? ` type=${cleanAttrValue(typeAttr)}` : ''}>`,
      ];
      if (classAttr) parts.push(`class="${cleanAttrValue(classAttr)}"`);
      if (role) parts.push(`role=${cleanAttrValue(role)}`);
      if (ariaLabel) parts.push(`aria-label="${cleanAttrValue(ariaLabel)}"`);
      if (dataStepId) parts.push(`data-step-id="${cleanAttrValue(dataStepId)}"`);
      if (dataAction) parts.push(`data-action="${cleanAttrValue(dataAction)}"`);
      if (name) parts.push(`name=${cleanAttrValue(name)}`);
      idLines.push(parts.join(' '));
    }

    // Surface stable data-attribute selectors even when the element has no id.
    // The interactive-actions system prompt tells the model to prefer targets
    // like `[data-step-id="step-1"]` for procedural-skill widgets, whose step
    // rows typically carry only the data attribute — without this section,
    // id-less rows would be invisible to the inventory-first rule.
    if (!id) {
      for (const [attrName, attrValue] of [
        ['data-step-id', dataStepId],
        ['data-action', dataAction],
      ] as const) {
        if (!attrValue) continue;
        const cleaned = cleanAttrValue(attrValue);
        const key = `${attrName}=${cleaned}`;
        if (seenDataAttrs.has(key)) continue;
        if (dataAttrLines.length >= MAX_DATA_ATTRS) break;
        seenDataAttrs.add(key);
        dataAttrLines.push(`[${attrName}="${cleaned}"] <${tag}>`);
      }
    }

    if (classAttr) {
      for (const cls of classAttr.split(/\s+/).filter(Boolean)) {
        if (!styledClasses.has(cls) && isUtilityClass(cls)) continue;
        if (!seenClasses.has(cls) && classLines.length < MAX_CLASSES) {
          seenClasses.add(cls);
          classLines.push(`.${cls} <${tag}>`);
        }
      }
    }
  }

  const sections: string[] = [];
  if (idLines.length) sections.push(`Elements with id:\n${idLines.join('\n')}`);
  if (dataAttrLines.length) sections.push(`Stable data attributes:\n${dataAttrLines.join('\n')}`);
  if (classLines.length) sections.push(`Notable classes:\n${classLines.join('\n')}`);
  return sections.join('\n\n');
}

/**
 * Whitespace-collapse an attribute value and cap its length. Quoted attribute
 * values may span newlines and be interpolated verbatim into the prompt, so
 * an odd or hostile aria-label could otherwise forge extra inventory lines
 * or fake prompt sections.
 */
const MAX_ATTR_VALUE_CHARS = 120;
function cleanAttrValue(value: string): string {
  const collapsed = value.replace(/\s+/g, ' ').trim();
  return collapsed.length > MAX_ATTR_VALUE_CHARS
    ? collapsed.substring(0, MAX_ATTR_VALUE_CHARS - 1) + '…'
    : collapsed;
}

/**
 * Collect class names that appear in the page's own `<style>` blocks. These
 * are the widget author's own hooks — keep them in the inventory even when
 * their names collide with Tailwind category prefixes (e.g. `.grid-cell` vs
 * `grid-cols-2`, `.text-input` vs `text-lg`).
 */
function collectStyledClassNames(html: string): Set<string> {
  const styled = new Set<string>();
  const styleBlockRegex = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  const classNameRegex = /\.([a-zA-Z_][\w-]*)/g;
  for (const block of html.matchAll(styleBlockRegex)) {
    for (const m of block[1].matchAll(classNameRegex)) {
      styled.add(m[1]);
    }
  }
  return styled;
}

/**
 * Parse the attribute string of an opening tag into a name→value map. The
 * outer tag regex already tokenizes attributes correctly (respecting quoted
 * values that contain `>` and other attribute separators); walking that same
 * grammar here means an `aria-label="try name=alpha"` cannot leak a phantom
 * `name=alpha` attribute — which a per-attribute regex over the flat string
 * would fabricate.
 */
const ATTR_TOKEN_REGEX = /([a-zA-Z_:][\w:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`=]+)))?/g;
function parseAttrs(attrs: string): Record<string, string> {
  const map: Record<string, string> = {};
  for (const m of attrs.matchAll(ATTR_TOKEN_REGEX)) {
    const name = m[1].toLowerCase();
    if (map[name] !== undefined) continue;
    map[name] = m[2] ?? m[3] ?? m[4] ?? '';
  }
  return map;
}

/**
 * Heuristic to skip Tailwind/utility class names so semantic classes survive
 * under the inventory cap. Errs on the side of dropping — if a class name
 * looks like a utility (color/spacing/typography/layout token), don't include
 * it. Semantic hooks whose names collide with utility prefixes (e.g.
 * `.grid-cell`, `.fill-blank`, `.text-input`, `.select-btn`, `.ring-carbon`)
 * are preserved by the caller when the same class is declared in the page's
 * own `<style>` block.
 */
// Common Tailwind category prefixes. Anchored with `-` so we don't match
// e.g. `.flex-container` (semantic) — Tailwind's `flex` is bare, and its
// modifiers are `flex-col`, `flex-1`, `flex-wrap` etc.
const UTILITY_PREFIXES = [
  'p-',
  'px-',
  'py-',
  'pt-',
  'pr-',
  'pb-',
  'pl-',
  'm-',
  'mx-',
  'my-',
  'mt-',
  'mr-',
  'mb-',
  'ml-',
  'w-',
  'h-',
  'min-w-',
  'min-h-',
  'max-w-',
  'max-h-',
  'text-',
  'font-',
  'leading-',
  'tracking-',
  'bg-',
  'border-',
  'ring-',
  'shadow-',
  'opacity-',
  'rounded-',
  'divide-',
  'space-',
  'gap-',
  'grid-',
  'col-',
  'row-',
  'top-',
  'right-',
  'bottom-',
  'left-',
  'inset-',
  'z-',
  'order-',
  'flex-',
  'items-',
  'justify-',
  'content-',
  'self-',
  'place-',
  'overflow-',
  'whitespace-',
  'break-',
  'transition-',
  'duration-',
  'ease-',
  'delay-',
  'animate-',
  'translate-',
  'rotate-',
  'scale-',
  'skew-',
  'origin-',
  'cursor-',
  'select-',
  'pointer-events-',
  'accent-',
  'caret-',
  'fill-',
  'stroke-',
  'aspect-',
];
// Exact single-token Tailwind utilities (no dash).
const UTILITY_EXACT = new Set([
  'flex',
  'grid',
  'block',
  'inline',
  'inline-block',
  'inline-flex',
  'hidden',
  'absolute',
  'relative',
  'fixed',
  'sticky',
  'static',
  'container',
  'italic',
  'underline',
  'uppercase',
  'lowercase',
  'capitalize',
  'truncate',
  'antialiased',
  'subpixel-antialiased',
  'visible',
  'invisible',
  'sr-only',
  'not-sr-only',
]);

function isUtilityClass(cls: string): boolean {
  // Responsive / state prefix (`md:`, `hover:`, `dark:foo`) → always utility.
  if (cls.includes(':')) return true;
  // Arbitrary-value utilities: `w-[240px]`, `text-[10px]`.
  if (cls.includes('[')) return true;
  if (UTILITY_PREFIXES.some((p) => cls.startsWith(p))) return true;
  return UTILITY_EXACT.has(cls);
}

function buildPBLProjectSummary(outline: SceneOutline, project: PBLProject | undefined): string {
  const fallbackTitle = outline.pblConfig?.projectTopic?.trim() || outline.title;
  const fallbackDescription = outline.pblConfig?.projectDescription?.trim() || outline.description;
  const summaryText = (value: unknown): string | undefined =>
    typeof value === 'string' ? value.trim() || undefined : undefined;
  const title = summaryText(project?.title) || fallbackTitle;
  const description = summaryText(project?.description) || fallbackDescription;
  const learningObjective = summaryText(project?.learningObjective);
  const scenarioGoal = summaryText(project?.scenario?.goal);
  const gains = Array.isArray(project?.gains)
    ? project.gains.map(summaryText).filter((gain): gain is string => gain !== undefined)
    : [];
  const milestones = Array.isArray(project?.milestones)
    ? [...project.milestones]
        .map((milestone, index) => ({ milestone, index }))
        .sort((a, b) => {
          const aOrder = typeof a.milestone.order === 'number' ? a.milestone.order : a.index;
          const bOrder = typeof b.milestone.order === 'number' ? b.milestone.order : b.index;
          return aOrder - bOrder;
        })
        .map(({ milestone }) => milestone)
        .map((milestone, index) => summaryText(milestone.title) ?? `Task ${index + 1}`)
    : [];

  return [
    `Project title: ${title}`,
    `Driving goal: ${description}`,
    learningObjective ? `Learning objective: ${learningObjective}` : '',
    scenarioGoal ? `Scenario goal: ${scenarioGoal}` : '',
    gains.length > 0 ? `Learner gains: ${gains.join('; ')}` : '',
    'Milestones:',
    milestones.length > 0
      ? milestones.map((milestone, index) => `${index + 1}. ${milestone}`).join('\n')
      : '(No generated milestones are available; introduce the project topic without inventing any.)',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * SCI-02: strip invalid element and Content Unit references from model-emitted
 * scientific issue reports so nonexistent IDs never enter storage.
 */
function sanitizeScientificIssueReports(
  reports: readonly ScientificIssueReportInput[],
  elements: readonly PPTElement[],
  allowedUnitIds: ReadonlySet<string>,
  log: GenerationLogger,
): ScientificIssueReportInput[] {
  if (reports.length === 0) return [];
  const validElementIds = new Set(elements.map((el) => el.id).filter(Boolean));
  return reports.map((report) => {
    let elementId = report.elementId;
    if (elementId && !validElementIds.has(elementId)) {
      log.warn(
        `Stripping invalid elementId from scientific_issue_report: ${JSON.stringify(elementId)}`,
      );
      elementId = undefined;
    }
    let sourceUnitIds = report.sourceUnitIds;
    if (sourceUnitIds && sourceUnitIds.length > 0) {
      const filtered = sourceUnitIds.filter((id) => allowedUnitIds.has(id));
      if (filtered.length < sourceUnitIds.length) {
        log.warn(
          `Stripped ${sourceUnitIds.length - filtered.length} invalid sourceUnitId(s) from scientific_issue_report`,
        );
      }
      sourceUnitIds = filtered.length > 0 ? filtered : undefined;
    }
    return {
      ...(elementId ? { elementId } : {}),
      category: report.category,
      suspectedContent: report.suspectedContent,
      proposedCorrection: report.proposedCorrection,
      explanation: report.explanation,
      ...(report.sourceEvidence ? { sourceEvidence: report.sourceEvidence } : {}),
      ...(sourceUnitIds ? { sourceUnitIds } : {}),
    };
  });
}

/**
 * Step 3.2: Generate Actions based on content and script
 */
export async function generateSceneActions(
  outline: SceneOutline,
  content:
    | GeneratedSlideContent
    | GeneratedQuizContent
    | GeneratedInteractiveContent
    | GeneratedPBLContent,
  aiCall: AICallFn,
  options: SceneActionsOptions = {},
): Promise<Action[]> {
  const { ctx, agents, userProfile, languageDirective } = options;
  const log = options.logger ?? noopGenerationLogger;
  const agentsText = formatAgentsForPrompt(agents);

  // Debug: Log content type for interactive scenes
  if (outline.type === 'interactive') {
    const hasHtml = 'html' in content;
    log.info(
      `[Actions Gen] Interactive "${outline.title}": hasHtml=${hasHtml}, widgetType=${hasHtml ? content.widgetType : 'N/A'}`,
    );
  }

  if (outline.type === 'slide' && 'elements' in content) {
    // Format element list for AI to select from
    const learnerFirst = options.learnerFirst === true;
    const elementsText =
      formatElementsForPrompt(
        content.elements,
        options.imageNotes,
        withholdsFinding(outline),
        learnerFirst,
      ) + visualNarrationDirective(content.elements, outline, options.imageNotes, learnerFirst);

    // Typed boundary: narration is built from the visible canvas and the
    // planner guidance only. Neither the hidden `assistancePlan` nor the
    // authored `SlideContent.assistance` is an input to this call, so speech
    // cannot draw on the solution path.
    const visible = toVisibleSlideInput(outline);
    const guidance = toPlannerGuidance(outline);
    // g5.v10: the key points ARE the canvas, so the narration never follows an
    // older plan the canvas no longer matches (the AI-review fix loop).
    const canvasPoints =
      learnerFirst || options.useCanvasKeyPoints ? canvasKeyPoints(content.elements) : [];
    const keyPoints =
      options.useCanvasKeyPoints || canvasPoints.length > 0 ? canvasPoints : visible.keyPoints;
    const sourceContext = buildSceneSourceContext(
      outline,
      learnerFirst && isLearnerFirstFrameSlide(outline) ? undefined : options.sourceUnits,
      {
        allowSummary: options.allowSummarySourceContext,
        includeCitations: options.scientificIssueReporting,
      },
    );
    const isLessonBudget = isLessonBudgetVersion(options.flowContext?.teachingModelVersion);
    const narrationPoints =
      isLessonBudget && Array.isArray(outline.narrationPoints)
        ? outline.narrationPoints.map((p) => p.trim()).filter((p) => p.length > 0)
        : [];
    const boardTeaching = options.boardTeaching === true;
    // Owner, 7 Dec 2026 (the checked board, g5.v16): the PLANNER decides. A slide is taught
    // on the board only when its plan carries `[board: …]`, and then the writer is told to
    // use it (a command, not an offer). Every other board run keeps the role rule alone.
    const boardPlanned = options.boardV16 ? parseIntentTags(outline.description).board : null;
    const boardEligible =
      boardTeaching &&
      (outline.contentRole === 'explanation' || outline.contentRole === 'worked_example') &&
      (!options.boardV16 || boardPlanned !== null);
    // GTP DG2 (owner DEC-09): the development Teaching Model's narration edits. Every other
    // version, and a call without a Flow, renders today's bytes.
    const developmentModel = isDevelopmentModelVersion(options.flowContext?.teachingModelVersion);
    const teacherIdentity = kafuoTeacherIdentityFor(options.flowContext?.teachingModelVersion);
    const prompts = buildPrompt(PROMPT_IDS.SLIDE_ACTIONS, {
      ...(boardEligible
        ? {
            hasBoardTeaching: true,
            boardTeachingLead:
              boardPlanned !== null ? boardTeachingCommand(boardPlanned) : BOARD_TEACHING_OFFER,
            // Vertical expandable whiteboard P3 (plan v1.4 §4.2): the checked board's guard
            // applies no count cap and no bottom, so its two sentences say so. Every other
            // board run keeps the sentences the snippet always carried.
            boardStepRule: options.boardV16 ? BOARD_STEP_RULE_V16 : BOARD_STEP_RULE,
            boardSizeRule: options.boardV16 ? BOARD_SIZE_RULE_V16 : BOARD_SIZE_RULE,
          }
        : {}),
      // GTP DG4-L5 (g5.v16 checked board): build order and progressive writing.
      ...(boardEligible && options.boardV16 ? { hasBoardTeachingV16: true } : {}),
      // DG2-WP2 T1 (g5.v16): the Kafuo teacher identity replaces the narrator's line.
      ...(teacherIdentity
        ? {
            legacyNarratorIdentity: false,
            v16KafuoTeacherIdentity: true,
            kafuoTeacherIdentityText: teacherIdentity.core,
          }
        : {}),
      // C8 (g5.v16): the positive definition of teaching vs filler.
      ...(developmentModel ? { v16TeachingNotFiller: true } : {}),
      // DG2-WP3 Option A (A4, g5.v16): how to realise the planner's tags.
      ...(developmentModel ? { v16TeachingIntent: true } : {}),
      // GTP DG5 W1 (g5.v16): in-slide participation, the WP4 pattern table (the TE's
      // activity gate judges every activity and pause this prompt invites).
      ...(developmentModel ? { v16Participation: true } : {}),
      // Challenge 2 (WB03–WB06, DG4 B.11 item 2; g5.v16): ask for the spotlight/laser
      // `target`, `annotate` and `reveal` the runtime already plays. GTP fix-plan V1.1 E3:
      // a capped quoted-words `anchor` the Teaching Engine places by a split before TTS.
      ...(developmentModel ? { v16VisualActions: true } : {}),
      // C-DEC05 (owner d-8, rows D-1…D-F): this slide role's eligible imagined framing and
      // real-world context (g5.v16 only).
      ...(developmentModel
        ? {
            v16ContextBoundaries: true,
            v16ContextBoundariesText: contextBoundariesFor(outline.contentRole),
          }
        : {}),
      ...spokenLanguagePolicyVars(options.spokenLanguagePolicy),
      ...spokenScriptVars(options, outline),
      ...learnerFirstNarrationVars(learnerFirst, outline.contentRole),
      title: visible.title,
      keyPoints: keyPoints.map((p, i) => `${i + 1}. ${p}`).join('\n'),
      ...(narrationPoints.length > 0
        ? {
            hasNarrationPoints: true,
            narrationPointsText: narrationPoints.map((p, i) => `${i + 1}. ${p}`).join('\n'),
          }
        : {}),
      description: guidance.description,
      elements: elementsText,
      // g5.v12 (W2.5, re-review NIT-c): page 1 is the short opener, not a course intro.
      // C1c (g5.v16): the opener's length is the Teaching Model Flow's.
      courseContext: buildCourseContext(
        ctx,
        options.bookPartOpener
          ? { bookPartOpener: true, ...(developmentModel ? { openerLengthFromFlow: true } : {}) }
          : {},
      ),
      // C1b (g5.v16): the opener length clause is split out of the opener policy line.
      ...(options.bookPartOpener
        ? {
            hasBookPartOpenerPolicy: true,
            ...(developmentModel
              ? { hasBookPartOpenerPolicyV16Length: true }
              : { hasBookPartOpenerPolicyLegacyLength: true }),
          }
        : {}),
      agents: agentsText,
      userProfile: userProfile || '',
      languageDirective: languageDirective || '',
      ...buildSceneFlowContext(options.flowContext, { role: outline.contentRole }),
      ...buildSceneSkillContext(guidance, options.resolvedSkills),
      // C1a (g5.v16): the opener rule defers its length to the Flow.
      ...buildSlideNarrationRoleContext(guidance, {
        ...(learnerFirst ? { learnerFirst } : {}),
        ...(options.bookPartOpener ? { bookPartOpener: true } : {}),
        ...(developmentModel ? { developmentModel: true } : {}),
      }),
      ...sceneSourceVars(outline, sourceContext, log),
      ...sceneSacredVars(outline, options.sacredText),
      ...(options.scientificIssueReporting ? { hasScientificIssueReporting: true } : {}),
    });

    if (!prompts) {
      options.onFallback?.({ code: 'prompt-unavailable' });
      return generateDefaultSlideActions(outline, content.elements);
    }

    const response = await aiCall(
      prompts.system,
      options.correctiveContext
        ? withActionsCorrection(prompts.user, options.correctiveContext)
        : prompts.user,
    );
    // Expandable whiteboard (plan v1.4 §4.1, §4.3): a teaching-target reference is asked for
    // by name only here, where the g5.v16 board guard reads the reply below. The list admits
    // `wb_refer` and filters no other type, so this call keeps what it kept before. Every
    // other call (a slide with no board, a pinned board, quiz, interactive, PBL) still loses
    // a stray one at the parse.
    const parsed = parseActionsAndReportsFromStructuredOutput(
      response,
      outline.type,
      undefined,
      log,
      boardTeaching && options.boardV16 ? ['wb_refer'] : undefined,
    );
    const { scientificIssueReports } = parsed;
    // GTP final review fix 3: a non-development version keeps only what DSL 0.11.6 parsed.
    const actions = screenParsedActions(parsed.actions, options, log);

    if (actions.length > 0) {
      // Defence in depth: speech that reads out an internal identifier is a bad
      // model answer — the model-free defaults (built from visible text) apply.
      const speech = actions.map((action) => ('text' in action ? String(action.text ?? '') : ''));
      const leaks = findInternalLeaks(speech);
      if (leaks.length === 0) {
        // Lecture whiteboard plan §5.4: at most one checked board phase, before the
        // spotlight and discussion repairs; a list left with no speech takes the defaults.
        const guarded = boardTeaching
          ? normalizeLectureBoard(actions, {
              eligible: boardEligible,
              logger: log,
              ...(options.boardV16
                ? {
                    profile: 'g5.v16' as const,
                    ...(options.onBoardFindings
                      ? { onBoardFindings: options.onBoardFindings }
                      : {}),
                  }
                : {}),
            })
          : actions;
        if (!boardTeaching || guarded.some((action) => action.type === 'speech')) {
          if (
            options.scientificIssueReporting &&
            scientificIssueReports.length > 0 &&
            options.onScientificIssueReports
          ) {
            const allowedUnitIds = new Set(sourceContext.shownUnitIds);
            const sanitized = sanitizeScientificIssueReports(
              scientificIssueReports,
              content.elements,
              allowedUnitIds,
              log,
            );
            if (sanitized.length > 0) {
              options.onScientificIssueReports(sanitized);
            }
          }
          // Validate and fill in Action IDs
          return processActions(guarded, content.elements, agents, log, developmentModel);
        }
      } else {
        log.error(`Narration for "${outline.title}" exposes internal text (${leaks.join(', ')})`);
      }
    }

    options.onFallback?.({ code: 'invalid-model-output' });
    return generateDefaultSlideActions(outline, content.elements);
  }

  if (outline.type === 'quiz' && 'questions' in content) {
    // Format question list for AI reference
    const questionsText = formatQuestionsForPrompt(content.questions);

    const prompts = buildPrompt(PROMPT_IDS.QUIZ_ACTIONS, {
      ...spokenLanguagePolicyVars(options.spokenLanguagePolicy),
      ...spokenScriptVars(options, outline),
      title: outline.title,
      keyPoints: (outline.keyPoints || []).map((p, i) => `${i + 1}. ${p}`).join('\n'),
      // GTP DG2-WP3 (g5.v16): tags belong to slide outlines; a stray one never reaches
      // the quiz narration. Pinned versions carry none and keep the same text.
      description:
        isDevelopmentModelVersion(options.flowContext?.teachingModelVersion) &&
        hasIntentTags(outline.description)
          ? stripIntentTags(outline.description)
          : outline.description,
      questions: questionsText,
      courseContext: buildCourseContext(ctx),
      agents: agentsText,
      languageDirective: languageDirective || '',
      ...buildSceneFlowContext(options.flowContext),
      ...buildSceneSkillContext(outline, options.resolvedSkills),
      ...sceneSacredVars(outline, options.sacredText),
    });

    if (!prompts) {
      options.onFallback?.({ code: 'prompt-unavailable' });
      return generateDefaultQuizActions(outline);
    }

    const response = await aiCall(
      prompts.system,
      options.correctiveContext
        ? withActionsCorrection(prompts.user, options.correctiveContext)
        : prompts.user,
    );
    const actions = screenParsedActions(
      parseActionsFromStructuredOutput(response, outline.type, undefined, log),
      options,
      log,
    );

    if (actions.length > 0) {
      return processActions(actions, [], agents, log);
    }

    options.onFallback?.({ code: 'invalid-model-output' });
    return generateDefaultQuizActions(outline);
  }

  if (outline.type === 'interactive' && 'html' in content) {
    const config = outline.interactiveConfig;
    const agentsText = formatAgentsForPrompt(agents);
    // Always recompute the inventory from the current html so it matches what
    // the tool actually reads — persisting the field would go stale relative
    // to `postProcessInteractiveHtml` output and to any in-turn html edits.
    const inventory =
      (content.html ? extractInteractiveElements(content.html) : '') ||
      '(no interactive elements detected)';
    const prompts = buildPrompt(PROMPT_IDS.INTERACTIVE_ACTIONS, {
      ...spokenLanguagePolicyVars(options.spokenLanguagePolicy),
      ...spokenScriptVars(options, outline),
      title: outline.title,
      keyPoints: (outline.keyPoints || []).map((p, i) => `${i + 1}. ${p}`).join('\n'),
      description: outline.description,
      conceptName: config?.conceptName || outline.title,
      designIdea: config?.designIdea || '',
      widgetType: content.widgetType || outline.widgetType || '',
      widgetConfig: JSON.stringify(content.widgetConfig || {}),
      elementInventory: inventory,
      courseContext: buildCourseContext(ctx),
      agents: agentsText,
      languageDirective: languageDirective || '',
      ...buildSceneFlowContext(options.flowContext),
      ...buildSceneSkillContext(outline, options.resolvedSkills),
      ...sceneSacredVars(outline, options.sacredText),
    });

    if (!prompts) {
      options.onFallback?.({ code: 'prompt-unavailable' });
      return generateDefaultInteractiveActions(outline);
    }

    const response = await aiCall(
      prompts.system,
      options.correctiveContext
        ? withActionsCorrection(prompts.user, options.correctiveContext)
        : prompts.user,
    );
    const actions = screenParsedActions(
      parseActionsFromStructuredOutput(response, outline.type, INTERACTIVE_WIDGET_ACTIONS, log),
      options,
      log,
    );

    if (actions.length > 0) {
      return processActions(actions, [], agents, log);
    }

    options.onFallback?.({ code: 'invalid-model-output' });
    return generateDefaultInteractiveActions(outline);
  }

  if (outline.type === 'pbl') {
    const pblConfig = outline.pblConfig;
    const agentsText = formatAgentsForPrompt(agents);
    const projectV2 = (content as Partial<GeneratedPBLContent>).projectV2;
    const prompts = buildPrompt(PROMPT_IDS.PBL_ACTIONS, {
      ...spokenLanguagePolicyVars(options.spokenLanguagePolicy),
      ...spokenScriptVars(options, outline),
      title: outline.title,
      keyPoints: (outline.keyPoints || []).map((p, i) => `${i + 1}. ${p}`).join('\n'),
      description: outline.description,
      projectTopic: pblConfig?.projectTopic || outline.title,
      projectDescription: pblConfig?.projectDescription || outline.description,
      projectSummary: buildPBLProjectSummary(outline, projectV2),
      courseContext: buildCourseContext(ctx),
      agents: agentsText,
      languageDirective: languageDirective || '',
      ...buildSceneFlowContext(options.flowContext),
      ...buildSceneSkillContext(outline, options.resolvedSkills),
    });

    if (!prompts) {
      options.onFallback?.({ code: 'prompt-unavailable' });
      return generateDefaultPBLActions(outline);
    }

    const response = await aiCall(
      prompts.system,
      options.correctiveContext
        ? withActionsCorrection(prompts.user, options.correctiveContext)
        : prompts.user,
    );
    const actions = screenParsedActions(
      parseActionsFromStructuredOutput(response, outline.type, undefined, log),
      options,
      log,
    );

    if (actions.length > 0) {
      return processActions(actions, [], agents, log);
    }

    options.onFallback?.({ code: 'invalid-model-output' });
    return generateDefaultPBLActions(outline);
  }

  return [];
}

/**
 * Generate default PBL Actions (fallback)
 */
function generateDefaultPBLActions(_outline: SceneOutline): Action[] {
  return [
    {
      id: `action_${nanoid(8)}`,
      type: 'speech',
      title: 'PBL 项目介绍',
      text: '现在让我们开始一个项目式学习活动，了解项目的驱动问题，并在项目工作区中逐步探索和实践。',
    },
  ];
}

/**
 * Format element list for AI to select elementId
 */
/**
 * Per-slide budget for visible text quoted to the narration prompt. Generous on
 * purpose: narration must stay consistent with what the learner actually sees
 * (a worked example's steps, a task statement), which a 50-character excerpt
 * cannot convey. The budget only guards against a runaway canvas.
 */
const NARRATION_VISIBLE_TEXT_BUDGET = 6000;

/**
 * One line per planned image — its id, figure / caption when the source has
 * them, what it shows and what the learner must notice — in plan order, for the
 * images the slide was actually given. Empty when there is no note.
 */
function formatImageTeachingNotes(
  plans: readonly ImagePlan[] | undefined,
  images: readonly Pick<PdfImage, 'id' | 'figureLabel' | 'caption'>[],
  withholdFinding = false,
): string {
  const byId = new Map(images.map((image) => [image.id, image] as const));
  return (plans ?? [])
    .filter((plan) => byId.has(plan.imageId))
    .map((plan) => {
      const image = byId.get(plan.imageId)!;
      const source = [
        image.figureLabel ? `figure ${image.figureLabel}` : '',
        image.caption ? `caption "${image.caption}"` : '',
      ].filter(Boolean);
      const notice = withholdFinding
        ? ''
        : `; the learner should notice ${plan.teachingPoint.trim()}`;
      return `- ${plan.imageId}${source.length ? ` (${source.join(', ')})` : ''}: shows ${plan.shows.trim()}${notice}`;
    })
    .join('\n');
}

/**
 * What narration knows about a source image on the canvas, keyed by the
 * element's `src` (the serving path after id resolution, or the image id).
 */
export interface NarrationImageNote {
  figureLabel?: string;
  caption?: string;
  shows?: string;
  teachingPoint?: string;
}

/**
 * The narration notes for a slide's selected source images: figure / caption
 * from the source, shows / teachingPoint from the outline's `imagePlans`, keyed
 * by the image id AND by its serving path (what the element's `src` holds once
 * ids are resolved).
 */
export function buildNarrationImageNotes(
  outline: Pick<SceneOutline, 'suggestedImageIds' | 'imagePlans'>,
  sourceImages: readonly Pick<PdfImage, 'id' | 'figureLabel' | 'caption'>[] | undefined,
  servingMapping: Readonly<Record<string, string>> | undefined,
): Record<string, NarrationImageNote> {
  const notes: Record<string, NarrationImageNote> = {};
  const byId = new Map((sourceImages ?? []).map((image) => [image.id, image] as const));
  for (const id of outline.suggestedImageIds ?? []) {
    const image = byId.get(id);
    const plan = outline.imagePlans?.find((entry) => entry.imageId === id);
    const note: NarrationImageNote = {
      ...(image?.figureLabel ? { figureLabel: image.figureLabel } : {}),
      ...(image?.caption ? { caption: image.caption } : {}),
      ...(plan?.shows ? { shows: plan.shows } : {}),
      ...(plan?.teachingPoint ? { teachingPoint: plan.teachingPoint } : {}),
    };
    if (Object.keys(note).length === 0) continue;
    notes[id] = note;
    const servingPath = servingMapping?.[id];
    if (servingPath) notes[servingPath] = note;
  }
  return notes;
}

/**
 * Slides whose narration must leave the finding to the learner (a try-it, a
 * practice task, an activity). Their image notes can name that finding — the
 * Sierpinski "the parts triple" on lesson 306's try-it — so it is never handed
 * to the narration as "what to notice".
 */
const FINDING_WITHHELD_ROLES: ReadonlySet<string> = new Set([
  'check_understanding',
  'practice',
  'activity',
]);

function withholdsFinding(outline: Pick<SceneOutline, 'contentRole'>): boolean {
  return FINDING_WITHHELD_ROLES.has(String(outline.contentRole ?? ''));
}

function formatImageElementSummary(
  note: NarrationImageNote | undefined,
  withholdFinding = false,
): string {
  if (!note) return 'Image element';
  const parts = [
    note.figureLabel ? `figure ${note.figureLabel}` : '',
    note.caption ? `caption "${note.caption}"` : '',
    note.shows ? `shows: ${note.shows.trim()}` : '',
    note.teachingPoint && !withholdFinding
      ? `the learner should notice: ${note.teachingPoint.trim()}`
      : '',
  ].filter(Boolean);
  return parts.length ? `Textbook image — ${parts.join('; ')}` : 'Image element';
}

/**
 * The narration rule for the slide's planned visuals, appended to the element
 * list: every noted textbook image is explained and pointed to, and a planned
 * native diagram is explained from its note. Empty when there is nothing noted,
 * so a slide without notes gets the prompt it always had.
 */
function visualNarrationDirective(
  elements: PPTElement[],
  outline: SceneOutline,
  imageNotes: Readonly<Record<string, NarrationImageNote>> | undefined,
  learnerFirst = false,
): string {
  const notedImages = elements.filter((el) => {
    const src = (el as { src?: unknown }).src;
    return el.type === 'image' && typeof src === 'string' && imageNotes?.[src]?.shows;
  });
  const lines: string[] = [];
  if (elements.some((element) => element.type === 'image') && imageNotes) {
    lines.push(
      'Use source figure labels and captions for attribution. The planner’s visual notes guide teaching only. If the source does not establish an image’s figure number or identity, do not infer it from the planner’s note.',
    );
  }
  const ids = notedImages.map((el) => `"${el.id}"`).join(', ');
  // Narration V3 IC-02/IC-04 (owner-agreed 29 Nov 2026, ported 2 Dec 2026): unified
  // subject-general visual narration: explain instructional meaning and meaningful visual
  // properties, ignore decoration and irrelevant placement, never invent details.
  if (learnerFirst && notedImages.length > 0 && withholdsFinding(outline)) {
    lines.push(
      `Every textbook image above (${ids}) is part of the question: for EACH one, spotlight its id and explain only the visible data the available evidence supports (including meaningful labels, values, colours, arrows, directions, positions, line styles or symbols), ignoring decoration and irrelevant page placement. Never invent visual details and never state the pattern, relationship, rule or result the learner is asked to find.`,
    );
  } else if (learnerFirst && notedImages.length > 0) {
    lines.push(
      `Every textbook image above (${ids}) is part of what this slide teaches: for EACH one, spotlight its id and explain its instructional meaning, how to read or derive the relevant information from it, and how it connects to the concept being taught — in the order the slide teaches them. Explain meaningful colours, arrows, directions, positions, line styles, labels and symbols; ignore decoration and irrelevant page placement, and never invent visual details beyond the available evidence.`,
    );
  } else if (notedImages.length > 0 && withholdsFinding(outline)) {
    lines.push(
      `Every textbook image above (${ids}) is part of the question: for EACH one, point the learner to it (spotlight its id) and say what it shows, as the data the learner works from. Never state the pattern, relationship, rule or result the learner is asked to find — not even as a hint about what to notice. Describe only what its note says the image shows.`,
    );
  } else if (notedImages.length > 0) {
    lines.push(
      `Every textbook image above (${ids}) is part of what this slide teaches: for EACH one, point the learner to it (spotlight its id) and explain what it shows and what to notice, in the order the slide teaches them. Describe only what its note says the image shows.`,
    );
  }
  const diagram = outline.visualPlan?.mode === 'native' ? outline.visualPlan.diagram : undefined;
  if (diagram?.shows?.trim() && withholdsFinding(outline)) {
    lines.push(
      `The slide's diagram shows ${diagram.shows.trim()}; point the learner to it as the data of the question, without stating what they are asked to find.`,
    );
  } else if (diagram?.shows?.trim() && diagram.teachingPoint?.trim()) {
    lines.push(
      `The slide's diagram shows ${diagram.shows.trim()}; explain it and point the learner to what to notice: ${diagram.teachingPoint.trim()}.`,
    );
  }
  return lines.length ? `\n\n${lines.join('\n')}` : '';
}

function formatElementsForPrompt(
  elements: PPTElement[],
  imageNotes?: Readonly<Record<string, NarrationImageNote>>,
  withholdFinding = false,
  learnerFirst = false,
): string {
  let remaining = NARRATION_VISIBLE_TEXT_BUDGET;
  const excerpt = (text: string): string => {
    const full = text.replace(/\s+/g, ' ').trim();
    const shown = full.slice(0, Math.max(remaining, 0));
    remaining -= shown.length;
    return `"${shown}${shown.length < full.length ? '...' : ''}"`;
  };
  return elements
    .map((el) => {
      let summary = '';
      if (el.type === 'text' && 'content' in el) {
        // The full visible text (HTML tags stripped), within the slide budget.
        summary = `Content: ${excerpt(visibleCanvasText([el]))}`;
      } else if (el.type === 'shape' && visibleCanvasText([el]) !== '') {
        summary = `Shape text: ${excerpt(visibleCanvasText([el]))}`;
      } else if (el.type === 'table') {
        summary = `Table: ${excerpt(visibleCanvasText([el]))}`;
      } else if (el.type === 'chart' && 'chartType' in el) {
        summary = `Chart type: ${el.chartType}`;
      } else if (el.type === 'image') {
        const src = (el as { src?: unknown }).src;
        summary = formatImageElementSummary(
          typeof src === 'string' ? imageNotes?.[src] : undefined,
          withholdFinding,
        );
      } else if (el.type === 'shape' && 'shapeName' in el) {
        summary = `Shape: ${el.shapeName || 'unknown'}`;
      } else if (el.type === 'latex' && 'latex' in el) {
        // g5.v10 (D-2.1): the narration sees the whole formula, so a solved
        // item written in LaTeX is never silently skipped.
        summary = `Formula: ${((el.latex as string) || '').substring(0, learnerFirst ? 400 : 30)}`;
      } else {
        summary = `${el.type} element`;
      }
      return `- id: "${el.id}", type: "${el.type}", ${summary}`;
    })
    .join('\n');
}

/**
 * Format question list for AI reference
 */
function formatQuestionsForPrompt(questions: QuizQuestion[]): string {
  return questions
    .map((q, i) => {
      const optionsText = q.options
        ? `Options: ${q.options.map((o) => `${o.value}. ${o.label}`).join(', ')}`
        : '';
      return `Q${i + 1} (${q.type}): ${q.question}\n${optionsText}`;
    })
    .join('\n\n');
}

/**
 * The lecture whiteboard snippet's first sentence (`{{boardTeachingLead}}`). Without a
 * planner decision (every board run but the checked board) it is the offer the snippet
 * always carried, byte for byte.
 */
const BOARD_TEACHING_OFFER =
  'On this slide you may work the example step by step on a whiteboard while you speak.';

/**
 * Owner, 7 Dec 2026 (the checked board, g5.v16): the lesson plan chose the whiteboard for
 * this slide (`[board: …]`), so the writer is commanded to use it. `planned` is the plan's
 * own words for what is worked on the board.
 */
function boardTeachingCommand(planned: string): string {
  return `The lesson plan chose the whiteboard for this slide: ${planned}. You MUST work it step by step on a whiteboard while you speak. This is required, not optional: an answer with no board steps is wrong.`;
}

/**
 * The lecture whiteboard snippet's step sentence (`{{boardStepRule}}`) and size sentence
 * (`{{boardSizeRule}}`). Every board run but the checked board keeps the sentences the
 * snippet always carried, byte for byte.
 */
const BOARD_STEP_RULE =
  'Then up to **6 steps**. A step is 1–4 drawing actions followed by the `text` that explains them, or by its short question and then the answer said right after. At most 12 drawings in all.';
const BOARD_SIZE_RULE =
  'The board is 1000 wide and 562 high. Keep every drawing inside x 20–980 and y 20–542.';

/**
 * Vertical expandable whiteboard P3 (plan v1.4 §4.2; the checked board, g5.v16): its guard
 * applies no step or drawing count and no bottom, so the writer is told neither. The bounds
 * that stay are the ones the guard and the Whiteboard Checker hold: x 20–980 and y 20 or more.
 */
const BOARD_STEP_RULE_V16 =
  'Then as many steps as the explanation needs. A step is the drawing actions for one idea followed by the `text` that explains them, or by its short question and then the answer said right after.';
const BOARD_SIZE_RULE_V16 =
  'The board is 1000 wide and starts 562 high. It grows downward as you write. Keep every drawing inside x 20–980, with y 20 or more. There is no bottom limit.';

/**
 * GTP final review fix 3: a parse result as its version may keep it, judged before the
 * empty/fallback decision and before any reader. A development version (its Flow version,
 * or the caller's `developmentActions`) keeps everything; every other version (pinned or
 * ungoverned) loses the development verbs and fields, as DSL 0.11.6 dropped the verbs (with
 * the same log line) and the Teaching Engine's G-9 screen drops the rest later anyway. The
 * SAME list when nothing is screened.
 */
function screenParsedActions(
  actions: Action[],
  options: Pick<SceneActionsOptions, 'flowContext' | 'developmentActions'>,
  log: GenerationLogger,
): Action[] {
  if (
    options.developmentActions === true ||
    isDevelopmentModelVersion(options.flowContext?.teachingModelVersion)
  ) {
    return actions;
  }
  const screened = screenNonDevelopmentActions(actions);
  for (let dropped = actions.length - screened.length; dropped > 0; dropped -= 1) {
    log.warn('[Action parser] ACTION_TYPE_UNKNOWN: dropped one action item');
  }
  return screened;
}

/**
 * Process and validate Actions
 */
function processActions(
  actions: Action[],
  elements: PPTElement[],
  agents?: AgentInfo[],
  log: GenerationLogger = noopGenerationLogger,
  /**
   * GTP DG4 B.11 item 3 (g5.v16 only, lead R-310 Q8): a spotlight with a subpart `target`
   * whose element does not exist is dropped (a code in the log), never moved to another
   * element where its target would point at the wrong thing. Absent → today's retarget.
   */
  developmentModel?: boolean,
): Action[] {
  const elementIds = new Set(elements.map((el) => el.id));
  const agentIds = new Set(agents?.map((a) => a.id) || []);
  const studentAgents = agents?.filter((a) => a.role === 'student') || [];
  const nonTeacherAgents = agents?.filter((a) => a.role !== 'teacher') || [];

  const kept = developmentModel
    ? actions.filter((action) => {
        const targeted =
          action.type === 'spotlight' &&
          (action as { target?: unknown }).target !== undefined &&
          (!action.elementId || !elementIds.has(action.elementId));
        if (targeted) log.warn('[Spotlight] SPOTLIGHT_TARGET_ELEMENT_MISSING dropped');
        return !targeted;
      })
    : actions;

  return kept.map((action) => {
    // Ensure each action has an ID
    const processedAction: Action = {
      ...action,
      id: action.id || `action_${nanoid(8)}`,
    };

    // Validate spotlight elementId
    if (processedAction.type === 'spotlight') {
      const spotlightAction = processedAction;
      if (!spotlightAction.elementId || !elementIds.has(spotlightAction.elementId)) {
        // If elementId is invalid, try selecting the first element
        if (elements.length > 0) {
          spotlightAction.elementId = elements[0].id;
          log.warn(
            `Invalid elementId, falling back to first element: ${spotlightAction.elementId}`,
          );
        }
      }
    }

    // Validate/fill discussion agentId
    if (processedAction.type === 'discussion' && agents && agents.length > 0) {
      if (processedAction.agentId && agentIds.has(processedAction.agentId)) {
        // agentId valid — keep it
      } else {
        // agentId missing or invalid — pick a random student, or non-teacher, or skip
        const pool = studentAgents.length > 0 ? studentAgents : nonTeacherAgents;
        if (pool.length > 0) {
          const picked = pool[Math.floor(Math.random() * pool.length)];
          log.warn(
            `Discussion agentId "${processedAction.agentId || '(none)'}" invalid, assigned: ${picked.id} (${picked.name})`,
          );
          processedAction.agentId = picked.id;
        }
      }
    }

    return processedAction;
  });
}

/**
 * Generate default slide Actions (fallback)
 */
function generateDefaultSlideActions(outline: SceneOutline, elements: PPTElement[]): Action[] {
  const actions: Action[] = [];

  // Add spotlight for text elements
  const textElements = elements.filter((el) => el.type === 'text');
  if (textElements.length > 0) {
    actions.push({
      id: `action_${nanoid(8)}`,
      type: 'spotlight',
      title: '聚焦重点',
      elementId: textElements[0].id,
    });
  }

  // Fallback speech is built from what the learner can SEE — the generated
  // canvas text, else the learner-visible key points, else the title. The
  // planner's `description` is never narration: it is planning guidance.
  const canvasText = visibleCanvasText(elements);
  const speechText =
    canvasText || (outline.keyPoints?.length ? outline.keyPoints.join('。') + '。' : outline.title);
  actions.push({
    id: `action_${nanoid(8)}`,
    type: 'speech',
    title: '场景讲解',
    text: speechText,
  });

  return actions;
}

/**
 * Generate default quiz Actions (fallback)
 */
function generateDefaultQuizActions(_outline: SceneOutline): Action[] {
  return [
    {
      id: `action_${nanoid(8)}`,
      type: 'speech',
      title: '测验引导',
      text: '现在让我们来做一个小测验，检验一下学习成果。',
    },
  ];
}

/**
 * Generate default interactive Actions (fallback)
 */
function generateDefaultInteractiveActions(_outline: SceneOutline): Action[] {
  return [
    {
      id: `action_${nanoid(8)}`,
      type: 'speech',
      title: '交互引导',
      text: '现在让我们通过交互式可视化来探索这个概念。请尝试操作页面中的元素，观察变化。',
    },
  ];
}
