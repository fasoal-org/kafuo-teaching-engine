/**
 * Stage 1: Generate scene outlines from user requirements.
 * Also contains outline fallback logic.
 */

import { SLIDE_CONTENT_ROLES, type StageTeachingMode } from '@openmaic/dsl';
import { nanoid } from 'nanoid';
import { MAX_PDF_CONTENT_CHARS, MAX_VISION_IMAGES } from './constants.js';
import { parseJsonResponseWithInfo, type JsonParseInfo } from './json-repair.js';
import { noopGenerationLogger, type GenerationLogger } from './logger.js';
import {
  formatImageDescription,
  formatImagePlaceholder,
  sortDocumentImagesForVision,
} from './outline-formatters.js';
import { uniquifyMediaElementIds } from './outline-media.js';
import { plannedLessonTime } from './math-pacing.js';
import { whiteboardInstructionFeatures } from './whiteboard-instruction-profile.js';
import { formatBlockingOutlineDiagnostics, type OutlineDiagnostic } from './outline-diagnostics.js';
import {
  OUTLINE_EPISODE_SEMANTICS_ERROR,
  formatOutlineSemanticsIssues,
  outlineEpisodeDiagnostics,
  outlineSemanticsDiagnostics,
  repairOutlinesSlideSemantics,
  stripEmptyOutlineSemantics,
  validateOutlineSlideSemantics,
} from './outline-semantics.js';
import {
  describeScenePolicy,
  flowHasScenePolicies,
  narrowDiagnosticsToPositionPolicy,
  dropStructuralSlideRoles,
  normalizeSourceGroundedVisuals,
  scenePolicyFor,
  teachingFlowDiagnostics,
  type LearnerFirstVisualOptions,
} from './teaching-flow-policy.js';
import type {
  ImageMapping,
  PdfImage,
  SceneOutline,
  SceneSkillRef,
  TeachingFlowEntry,
  UserRequirements,
  WidgetType,
} from './outline-types.js';
import {
  OutlineSceneConfigError,
  SceneCapConflictError,
  SceneRuntimeUnavailableError,
  assertSceneHardLimits,
  assertSceneRuntimesAvailable,
  describeUnavailableRuntimes,
  formatOutlineSceneConfigIssues,
  validateOutlineSceneConfigs,
  type AvailableSceneRuntimes,
  type SceneHardLimits,
} from './outline-runtime.js';
import {
  WIDGET_TYPE_PROHIBITED,
  describeProhibitedWidgetTypes,
  prohibitedWidgetDiagnostics,
} from './widget-type-policy.js';
import type { AICallFn, GenerationResult } from './pipeline-types.js';
import { buildPrompt, PROMPT_IDS } from './prompts/index.js';
import { OUTLINE_PLAN_FIELD_TODAY } from './prompts/loader.js';
import {
  buildMathPlannerPrompt,
  readMathPlannerAnswer,
  requireMathPlannerInput,
  requireMathPlannerWork,
  type MathPlannerV3Input,
} from './math-planner-prompt.js';
import { sacredTextVars, type SacredTextPromptContext } from './sacred-text-policy.js';

export const DEFAULT_LANGUAGE_DIRECTIVE =
  'Teach in the language that matches the user requirement.';

/** Prefix used for model answers that do not carry the authoritative flow. */
export const OUTLINE_TEACHING_FLOW_ERROR = 'OUTLINE_TEACHING_FLOW_INVALID';

export interface OutlinePromptContext {
  /** The resolved teaching mode. Only an explicit whiteboard selection uses the native Planner. */
  teachingMode?: StageTeachingMode;
  /** The scoped book/subject policy requires a single teaching episode per Mathematics check. */
  oneEpisodeMathChecks?: boolean;
  /**
   * The attempt's mathematics whiteboard instruction profile, already checked for
   * eligibility by the caller. Read by the whiteboard Planner only. Absent or
   * unknown → the prompt is byte-identical.
   */
  whiteboardInstructionProfile?: string;
  /** Receives the note when a planner-view clause is left as dispatched. */
  logger?: GenerationLogger;
  /**
   * Which runtime scene families this generation can deliver. The planner is
   * told up front, so it does not plan an unavailable runtime; a plan that
   * still requires one is a typed `SCENE_RUNTIME_UNAVAILABLE` conflict, never a
   * slide. Absent → every family is available and the prompt is unchanged.
   */
  availableRuntimes?: AvailableSceneRuntimes;
  /**
   * Interactive widget types this generation must never plan (e.g. Kafuo
   * Release 1 defers `game`). The planner is told they cannot be delivered and
   * must not be disguised; an outline that would still build one is reported
   * as `WIDGET_TYPE_PROHIBITED` (admin-correctable). Absent/empty → the prompt
   * is byte-identical and nothing is checked.
   */
  prohibitedWidgetTypes?: readonly WidgetType[];
  /** See {@link OutlineAnalysisContext.keyedQuizzesOnly}. */
  keyedQuizzesOnly?: boolean;
  /** See {@link OutlineAnalysisContext.learnerFirstVisuals}. */
  learnerFirstVisuals?: LearnerFirstVisualOptions;
  /** See {@link OutlineAnalysisContext.allowNarrationPoints}. */
  allowNarrationPoints?: boolean;
  /**
   * The rejection reason of the previous attempt, fed back on a bounded
   * re-roll so the model corrects that answer instead of repeating it.
   */
  correctiveContext?: string;
  /**
   * The lesson's AUTHORITATIVE language (BCP-47) and base text direction —
   * copied from lesson metadata, never inferred from content. They drive the
   * embedded-text policy for generated images: a right-to-left lesson gets
   * text-free images (labels are authored as native slide text, which every
   * renderer shapes correctly). Absent → today's wording, unchanged.
   */
  language?: string;
  textDirection?: 'ltr' | 'rtl';
  /**
   * The server-owned language/register directive, derived from the lesson's
   * authoritative language and subject code (never from content). When
   * present the model is told the directive is fixed, its own
   * `languageDirective` is discarded in favour of this one, and every
   * outline's `languageNote` is dropped: the model has no authority over the
   * register. Absent → the templates render byte-identically and the model's
   * directive is used as before.
   */
  authoritativeLanguageDirective?: string;
  /**
   * The protected Quran and hadith quotes of the approved source (Kafuo Q-4).
   * Present → the fixed policy block and the verbatim quotes render. Absent →
   * the templates render byte-identically.
   */
  sacredText?: SacredTextPromptContext;
  pdfText?: string;
  pdfImages?: PdfImage[];
  visionEnabled?: boolean;
  imageMapping?: ImageMapping;
  imageGenerationEnabled?: boolean;
  videoGenerationEnabled?: boolean;
  researchContext?: string;
  teacherContext?: string;
  /**
   * The authoritative ordered Teaching Model Flow (Kafuo integration). When
   * present, the prompt contract requires every outline to carry
   * `teachingStage: { key, flowIndex }` copied exactly from this list; absent
   * → the templates render byte-identically to the pre-teaching-flow prompts.
   */
  teachingFlow?: TeachingFlowEntry[];
  /**
   * The source text is an approved Kafuo normalized package projected as
   * Content Units. When true, the prompt contract requires every outline to
   * carry a non-empty `sourceContentUnitIds` copied from the
   * `[[CONTENT_UNIT id=...]]` markers — and never block ids, which the
   * projection does not show the model at all. Absent/false → the templates
   * render byte-identically to the pre-grounding prompts.
   */
  normalizedGrounding?: boolean;
  /**
   * g5.v12 only (critical items, Wave 2: W2.5, MI-4, MI-5): the book-part planner. The
   * opener is built from what the request sends (no learning-objectives list, no big
   * idea), a check's single multi-item solution slide is a `worked_example`, and a flow
   * body shared by several objective positions is sent once. Absent → every outline
   * prompt is byte-identical.
   */
  bookPartPlacement?: boolean;
  /**
   * GTP DG2 (owner DEC-09): the run's Teaching Model is a development version (g5.v16).
   * Its planner edits apply; absent → every outline prompt is byte-identical.
   */
  developmentModel?: boolean;
  /**
   * Owner, 7 Dec 2026: the run teaches on the checked lecture whiteboard (a development
   * version on a board subject). With `developmentModel`, the planner decides per slide
   * whether the board is used (`[board: …]`). Absent → every outline prompt is byte-identical.
   */
  boardPlan?: boolean;
  /**
   * g5.v12 only (Wave 2, MI-3): the subject's Teaching Skill body (its SKILL.md), sent to
   * the planner ranked above the flow text, so each subject plans with its own Skill.
   * Absent → the prompt is byte-identical.
   */
  subjectSkillText?: string;
  /**
   * This run is governed by Teaching Skills (Module 2 W10). The caller derives
   * the governance mode ONCE from the request marker and passes it here as a
   * value; it is never re-derived from `teachingFlow` entries. When true, the
   * templates render the Skill authority block and require every outline to
   * carry `teachingSkills` — classification plus, when instructional, exactly
   * one policy-permitted primary and intentional supporting refs — copied from
   * the per-position policies carried on the `teachingFlow` entries.
   * Absent/false → the templates render byte-identically to the pre-teaching-
   * skills prompts.
   */
  skillPolicy?: boolean;
  /**
   * g5.v13 only (experiment C5.5, owner 1 Dec 2026): the planner writes less, and the
   * code fills what it already knows. With a server directive the planner is no longer
   * asked for `languageDirective`; `id` and `order` are no longer asked for and a missing
   * id becomes `scene_<n>`; a flow position's `teachingSkills` is stamped by the code
   * (its required primary Skill, else its preferred one) and no longer asked for, except
   * at a position the code cannot fill. Absent/false → every prompt and result is exactly
   * as before.
   */
  lessonBudget?: boolean;
  /**
   * g5.v13 book-part runs (experiment C5.5): the caller fills the plan fields only it
   * knows. It runs on the parsed outlines after their `id` and `order` are set and BEFORE
   * `analyzeOutlines`, so the flow check sees every carrier; the caller that owns the
   * lesson's book-part map assigns `teachingStage` here (the package never sees the map).
   * Its presence also removes `teachingStage` from the prompt contract, so the planner is
   * never asked for a field the code overwrites. Absent → the prompt asks for
   * `teachingStage` and the plan is exactly as before.
   */
  assignPlanFields?: (outlines: readonly SceneOutline[]) => SceneOutline[];
  /**
   * The mathematics Planner V3 data (`math-planner-prompt.ts`), set only by a server caller
   * that has already decided the lesson is eligible. Present → the request is the V3 pair,
   * rendered from this data alone: no requirement text, Flow instructions, Skill body or
   * teacher context is added. Absent → every outline prompt is byte-identical.
   */
  mathPlannerV3?: MathPlannerV3Input;
  /**
   * With `mathPlannerV3`: what only the server can judge about the plan it just filled (a
   * quiz tied to no authorized evidence). Read where a broken answer is refused, so such a
   * plan gets the run's one re-roll like any other broken answer. The reasons name no
   * reference, key or lesson text. Absent → nothing more is checked.
   */
  planProblems?: (outlines: readonly SceneOutline[]) => string[];
}

export interface OutlineGenerationOptions extends Omit<
  OutlinePromptContext,
  'pdfText' | 'pdfImages'
> {
  logger?: GenerationLogger;
  /**
   * Operator-configured hard limits on runtime scene families. None exists by
   * default; when set and exceeded, generation stops with `SCENE_CAP_CONFLICT`
   * rather than trimming or converting scenes.
   */
  sceneHardLimits?: SceneHardLimits;
  /**
   * Return admin-correctable findings (role, slide type, flow position, scene
   * config) in `data.diagnostics` instead of failing the answer. Only a caller
   * that can pause for a person sets it; everyone else keeps the failure that
   * the bounded re-roll consumes. Parse failures, an empty answer to a flow
   * and typed planning conflicts still fail either way.
   */
  collectCorrectableIssues?: boolean;
  /**
   * Refuse an answer that holds no outline array, or a structurally broken one
   * ({@link findMalformedOutlineEntries}, {@link findBookUnitShortfall}), as a
   * typed bad model answer (`OUTLINE_ANSWER_MALFORMED` /
   * `OUTLINE_ANSWER_UNPARSABLE`, with `badAnswer`), before any analysis; the
   * result also carries `answer` (how it was read). It is never an
   * admin-correctable finding. Absent → unchanged behaviour and result shape.
   */
  rejectMalformedAnswer?: boolean;
  /**
   * With `rejectMalformedAnswer`, the book units a book-structured request
   * (g5.v7 / g5.v8) requires: an answer whose scenes cite fewer than half of
   * them is refused as broken ({@link findBookUnitShortfall}).
   */
  requiredSourceUnitIds?: readonly string[];
}

/** A structurally broken outline answer read without any JSON repair. */
export const OUTLINE_ANSWER_MALFORMED = 'OUTLINE_ANSWER_MALFORMED';
/**
 * An outline answer that could not be parsed into a plan at all, or a
 * structurally broken one that only a JSON repair (truncation fix, jsonrepair,
 * control characters) made readable.
 */
export const OUTLINE_ANSWER_UNPARSABLE = 'OUTLINE_ANSWER_UNPARSABLE';

/** How the outline answer was read, and — when refused — why. */
export interface OutlineAnswerReport {
  /** `null` when the text could not be parsed at all. */
  parse: JsonParseInfo | null;
  /** Structural findings ({@link findMalformedOutlineEntries}); empty = well-formed. */
  malformed: string[];
}

export interface OutlineGenerationResult extends GenerationResult<OutlineGenerationData> {
  /** Present whenever the model answered (success or failure). */
  answer?: OutlineAnswerReport;
  /** Present only on a refusal under `rejectMalformedAnswer`. */
  badAnswer?: {
    code: typeof OUTLINE_ANSWER_MALFORMED | typeof OUTLINE_ANSWER_UNPARSABLE;
    reasons: string[];
  };
}

/** Keys of an answer object: an entry carrying one is a nested answer, not a scene. */
const ANSWER_ONLY_KEYS = ['outlines', 'languageDirective'] as const;

/**
 * The structural check of an outline answer (lesson 306, 2 Nov 2026): every
 * entry must be a scene. An entry is not a scene when it is not an object, has
 * an answer-only key (`outlines`, `languageDirective`) — a whole answer nested
 * as a slide — or lacks a non-empty string `type` or `title`. Returns one
 * finding per bad entry; empty for a well-formed answer.
 */
export function findMalformedOutlineEntries(entries: readonly unknown[]): string[] {
  const findings: string[] = [];
  entries.forEach((entry, index) => {
    const position = `entry #${index + 1}`;
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      findings.push(`${position} is not a scene object`);
      return;
    }
    const record = entry as Record<string, unknown>;
    const nested = ANSWER_ONLY_KEYS.filter((key) => key in record);
    if (nested.length > 0) {
      findings.push(
        `${position} is a nested answer object (has ${nested.join(', ')}), not a scene`,
      );
      return;
    }
    const missing = (['type', 'title'] as const).filter(
      (key) => typeof record[key] !== 'string' || (record[key] as string).trim() === '',
    );
    if (missing.length > 0) findings.push(`${position} has no ${missing.join(' / ')}`);
  });
  return findings;
}

/** Below this many required units one missed citation would flip the verdict. */
export const MIN_REQUIRED_UNITS_FOR_SHORTFALL = 4;

/**
 * The book-structured half of the check: `null` when fewer than
 * {@link MIN_REQUIRED_UNITS_FOR_SHORTFALL} units are required, or the entries
 * cite at least half of them (any top-level entry's `sourceContentUnitIds`
 * counts — more lenient than the coverage gate, which counts teaching slides
 * only); otherwise the finding. A plan that keeps fewer than half the book
 * lost most of its answer — it is not a coverage gap for a person to fill one
 * slide at a time. The caller passes only units the planner could see.
 */
export function findBookUnitShortfall(
  entries: readonly unknown[],
  requiredSourceUnitIds: readonly string[] | undefined,
): string | null {
  const required = new Set((requiredSourceUnitIds ?? []).map(String));
  if (required.size < MIN_REQUIRED_UNITS_FOR_SHORTFALL) return null;
  const cited = new Set<string>();
  for (const entry of entries) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const ids = (entry as { sourceContentUnitIds?: unknown }).sourceContentUnitIds;
    if (!Array.isArray(ids)) continue;
    for (const id of ids) if (required.has(String(id))) cited.add(String(id));
  }
  if (cited.size * 2 >= required.size) return null;
  return `the plan cites ${cited.size} of the ${required.size} required book units (fewer than half)`;
}

export interface OutlineFallbackOptions {
  allowProceduralSkill?: boolean;
  logger?: GenerationLogger;
}

// Normalized textbook images arrive as ASCII data URLs. Bound their combined
// encoded size, so a lesson with many small diagrams need not lose figure 21.
const BOARD_PLANNER_IMAGE_BYTES = 20_000_000;

/**
 * The figures a whiteboard planning call attaches: the mapped ones in vision order, while
 * their combined bytes fit. A figure that does not fit is passed over, not the ones after it.
 * A caller that must know what the Planner will see asks here instead of guessing.
 */
export function attachedPlannerFigures(
  pdfImages: PdfImage[] | undefined,
  imageMapping: ImageMapping | undefined,
): PdfImage[] {
  if (!imageMapping || !pdfImages) return [];
  let remaining = BOARD_PLANNER_IMAGE_BYTES;
  return sortDocumentImagesForVision(pdfImages).filter(({ id }) => {
    const bytes = imageMapping[id]?.length;
    if (!bytes || bytes > remaining) return false;
    remaining -= bytes;
    return true;
  });
}

function buildAvailableImages(
  pdfImages: PdfImage[] | undefined,
  context: OutlinePromptContext,
): {
  availableImagesText: string;
  visionImages?: Array<{ id: string; src: string }>;
  attachedFigures?: PdfImage[];
} {
  const board = context.teachingMode === 'whiteboard';
  const mapping = context.visionEnabled && context.imageMapping;
  if (!mapping || !pdfImages?.length) {
    if (board) return { availableImagesText: 'No images available', attachedFigures: [] };
    return {
      availableImagesText:
        pdfImages?.map(formatImageDescription).join('\n') || 'No images available',
    };
  }

  const sorted = sortDocumentImagesForVision(pdfImages);
  const mapped = sorted.filter(({ id }) => mapping[id]);
  const attached = board
    ? attachedPlannerFigures(pdfImages, mapping)
    : mapped.slice(0, MAX_VISION_IMAGES);

  // Only slides can re-plan an unseen selection with its image attached later.
  const descriptions = attached.map(formatImagePlaceholder);
  if (!board) {
    const textOnly = [
      ...mapped.slice(MAX_VISION_IMAGES),
      ...sorted.filter(({ id }) => !mapping[id]),
    ];
    descriptions.push(...textOnly.map(formatImageDescription));
  } else if (attached.length) {
    descriptions.unshift(
      'Inspect each attached image. Select it only if it shows the required content and belongs to this episode’s Content Units. Use its ID in boardNeeds only when selected in sourceFigureIds. Otherwise plan a native drawing from the supplied facts without guessing missing details.',
    );
  }
  return {
    availableImagesText: descriptions.join('\n') || 'No images available',
    visionImages: attached.map(({ id, width, height }) => ({
      id,
      src: mapping[id]!,
      width,
      height,
    })),
    attachedFigures: board ? attached : undefined,
  };
}

function buildSkillPolicyText(teachingFlow: TeachingFlowEntry[] | undefined): string {
  const formatRef = (ref: { skillId: string; version: string }) => `${ref.skillId}@${ref.version}`;
  return (teachingFlow ?? [])
    .map((entry, index) => {
      const policy = entry.skillPolicy;
      if (!policy) {
        return `${index}. stage="${entry.stage}" | NO POLICY PROJECTED`;
      }
      const required = policy.required.length
        ? policy.required
            .map((rule) => `${formatRef(rule.skill)} (scope=${rule.scope}, role=${rule.role})`)
            .join('; ')
        : 'none';
      const preferred = policy.preferred.length
        ? policy.preferred.map(formatRef).join(', ')
        : 'none';
      const allowed = policy.allowed.length ? policy.allowed.map(formatRef).join(', ') : 'none';
      const restrictions = policy.combinationRestrictions.length
        ? policy.combinationRestrictions
            .map((pair) => `(${formatRef(pair.skillA)} + ${formatRef(pair.skillB)})`)
            .join('; ')
        : 'none';
      return `${index}. stage="${entry.stage}" | required: ${required} | preferred: ${preferred} | allowed: ${allowed} | prohibited-to-combine: ${restrictions}`;
    })
    .join('\n');
}

/**
 * Experiment C5.5 (owner, 1 Dec 2026): the `teachingSkills` the code stamps on every outline
 * of a flow position — `classification: "instructional"`, the position's required primary
 * Skill (its first such rule) or else its first preferred Skill, and no supporting refs —
 * read from the policies carried on the `teachingFlow` entries and nowhere else. A position
 * the code cannot fill keeps today's behaviour (the planner is asked for its outlines): one
 * with neither a required primary nor a preferred Skill, or one with a required supporting
 * rule, which only a selection can satisfy. Keyed by flow index.
 */
export function stampableSkillRefs(
  flow: readonly TeachingFlowEntry[] | undefined,
): Map<number, SceneSkillRef> {
  const stampable = new Map<number, SceneSkillRef>();
  for (const [index, entry] of (flow ?? []).entries()) {
    const policy = entry.skillPolicy;
    if (!policy) continue;
    // A stamped carrier has no supporting refs, so it could never satisfy this rule.
    if (policy.required.some((rule) => rule.role === 'supporting')) continue;
    const primary =
      policy.required.find((rule) => rule.role === 'primary')?.skill ?? policy.preferred[0];
    if (primary) stampable.set(index, { skillId: primary.skillId, version: primary.version });
  }
  return stampable;
}

/** The flow positions {@link stampableSkillRefs} cannot fill, in flow order. */
export function unstampedSkillPositions(flow: readonly TeachingFlowEntry[] | undefined): number[] {
  const stampable = stampableSkillRefs(flow);
  return (flow ?? []).map((_, index) => index).filter((index) => !stampable.has(index));
}

/**
 * Experiment C5.5: every outline at a stampable position carries that position's stamped
 * `teachingSkills`, whatever the planner sent (a model-chosen primary or supporting ref is
 * replaced). An outline at any other position, or without a usable position, is returned as
 * it is. Never mutates its input.
 */
function stampTeachingSkills(
  outlines: readonly SceneOutline[],
  flow: readonly TeachingFlowEntry[] | undefined,
): SceneOutline[] {
  const stampable = stampableSkillRefs(flow);
  return outlines.map((outline) => {
    const position = outline.teachingStage?.flowIndex;
    const primary = position === undefined ? undefined : stampable.get(position);
    if (!primary) return outline;
    return {
      ...outline,
      teachingSkills: { classification: 'instructional', primary: { ...primary } },
    };
  });
}

/** What {@link analyzeOutlines} needs besides the outlines. */
export interface OutlineAnalysisContext {
  /** Resolved mode for checking episode semantics against the authoritative Flow. */
  teachingMode?: StageTeachingMode;
  /** The authoritative ordered Teaching Model Flow, when the run has one. */
  teachingFlow?: readonly TeachingFlowEntry[];
  /** The source images offered to the planner (metadata is enough; bytes are not read). */
  sourceImages?: readonly PdfImage[];
  /** Widget types the run must never build (`WIDGET_TYPE_PROHIBITED`). */
  prohibitedWidgetTypes?: readonly WidgetType[];
  /**
   * Every quiz question must be machine-gradable: the learner app grades only
   * keyed questions, so an open `text` (short answer) type is removed from each
   * quiz's `questionTypes` (`QUIZ_OPEN_ANSWER_REMOVED`). Absent → unchanged.
   */
  keyedQuizzesOnly?: boolean;
  /**
   * g5.v10 (quality plan W4): the learner-first visual rules — no visual on a
   * part opener or contents slide, no forced book image on an exercise slide, a
   * unit's book image once per lesson. Absent → the rules are unchanged.
   */
  learnerFirstVisuals?: LearnerFirstVisualOptions;
  /**
   * g5.v13 only (W3, decision D-4): when true, slide outlines may carry
   * `narrationPoints: string[]`. When false/absent (v12 and older), any outline
   * carrying `narrationPoints` is rejected, never silently dropped.
   */
  allowNarrationPoints?: boolean;
}

/** Diagnostic code recorded when an open-answer type is removed from a quiz plan. */
export const QUIZ_OPEN_ANSWER_REMOVED = 'QUIZ_OPEN_ANSWER_REMOVED';

function keepKeyedQuizTypes(outlines: readonly SceneOutline[]): {
  outlines: SceneOutline[];
  repairs: OutlineDiagnostic[];
} {
  const repairs: OutlineDiagnostic[] = [];
  const next = outlines.map((outline, index): SceneOutline => {
    const types = outline.quizConfig?.questionTypes;
    if (outline.type !== 'quiz' || !types?.includes('text')) return outline;
    const kept: ('single' | 'multiple' | 'text')[] = types.filter((type) => type !== 'text');
    repairs.push({
      code: QUIZ_OPEN_ANSWER_REMOVED,
      disposition: 'repaired',
      outlineIndex: index,
      ...(outline.id ? { outlineId: outline.id } : {}),
      field: 'quizConfig',
      previousValue: types,
      message:
        'the open-answer question type was removed: the learner app can grade only keyed questions',
    });
    return {
      ...outline,
      quizConfig: { ...outline.quizConfig!, questionTypes: kept.length ? kept : ['single'] },
    };
  });
  return { outlines: next, repairs };
}

/** Diagnostic code recorded when a quiz plan loses a board-figure selection. */
export const QUIZ_BOARD_FIGURES_REMOVED = 'QUIZ_BOARD_FIGURES_REMOVED';

/**
 * `sourceFigureIds` is the board writer's figure selection: only a whiteboard
 * episode reads it. A Whiteboard planner that repeats those ids on an objective
 * quiz selected nothing a quiz can show, so the field is removed here rather
 * than pausing the whole plan for an administrator.
 */
function dropQuizBoardFigures(outlines: readonly SceneOutline[]): {
  outlines: SceneOutline[];
  repairs: OutlineDiagnostic[];
} {
  const repairs: OutlineDiagnostic[] = [];
  const next = outlines.map((outline, index): SceneOutline => {
    if (outline.type !== 'quiz' || outline.sourceFigureIds === undefined) return outline;
    const { sourceFigureIds, ...rest } = outline;
    repairs.push({
      code: QUIZ_BOARD_FIGURES_REMOVED,
      disposition: 'repaired',
      outlineIndex: index,
      ...(outline.id ? { outlineId: outline.id } : {}),
      field: 'sourceFigureIds',
      previousValue: sourceFigureIds,
      message:
        'the board figure selection was removed from the quiz: only a whiteboard episode shows source figures',
    });
    return rest;
  });
  return { outlines: next, repairs };
}

/**
 * A candidate outline list after deterministic normalisation, with every
 * finding sorted by disposition. `repairs` were applied; the three
 * admin-correctable families block the run until they are empty.
 */
export interface OutlineAnalysis {
  outlines: SceneOutline[];
  /** Machine repairs applied to metadata (`disposition: 'repaired'`). */
  repairs: OutlineDiagnostic[];
  /** Slide-classification contract findings (role, slideType, assistance, visual plan). */
  semantics: OutlineDiagnostic[];
  /** Runtime scenes planned without the config their family needs. */
  sceneConfig: OutlineDiagnostic[];
  /** Interactive scenes that would build a caller-prohibited widget type. */
  widgets: OutlineDiagnostic[];
  /** Teaching Model Flow carrier, position-policy and sequence findings. */
  flow: OutlineDiagnostic[];
}

/** Every admin-correctable finding of an analysis, in check order. */
export function blockingOutlineDiagnostics(analysis: OutlineAnalysis): OutlineDiagnostic[] {
  return [...analysis.semantics, ...analysis.sceneConfig, ...analysis.widgets, ...analysis.flow];
}

/**
 * The ONE outline check, shared by generation, an administrator's correction
 * and the revalidation before a resume:
 *
 * 0. in Whiteboard mode, remove a board figure selection from a quiz;
 * 1. drop empty semantic fields (never a classification);
 * 2. repair metadata that cannot be valid beside the chosen purpose — an
 *    incompatible `contentKind` is dropped and the `contentRole` kept;
 * 3. complete textbook-grounded visual carriers from authoritative Content
 *    Unit ↔ image associations;
 * 4. report the slide-classification contract, runtime-scene config and
 *    Teaching Model Flow position policy as admin-correctable diagnostics.
 *
 * Idempotent: analysing its own output repairs nothing further.
 */
export function analyzeOutlines(
  outlines: readonly SceneOutline[],
  context: OutlineAnalysisContext = {},
): OutlineAnalysis {
  const figureRepair =
    context.teachingMode === 'whiteboard'
      ? dropQuizBoardFigures(outlines)
      : { outlines, repairs: [] as OutlineDiagnostic[] };
  const episodeDiagnostics = outlineEpisodeDiagnostics(
    figureRepair.outlines,
    context.teachingMode,
    context.sourceImages,
  );
  const stripped = figureRepair.outlines.map((outline) =>
    outline.type === 'whiteboard-episode' ? outline : stripEmptyOutlineSemantics(outline),
  );
  const quizRepair = context.keyedQuizzesOnly
    ? keepKeyedQuizTypes(stripped)
    : { outlines: stripped, repairs: [] as OutlineDiagnostic[] };
  const semanticRepair = repairOutlinesSlideSemantics(quizRepair.outlines);
  const flow =
    context.teachingFlow && context.teachingFlow.length > 0 ? context.teachingFlow : undefined;
  const roleRepair = flow
    ? dropStructuralSlideRoles(semanticRepair.outlines, flow)
    : { outlines: semanticRepair.outlines, repairs: [] as OutlineDiagnostic[] };
  const visualOptions = context.learnerFirstVisuals
    ? { learnerFirstVisuals: context.learnerFirstVisuals }
    : {};
  const visualRepair = flow
    ? normalizeSourceGroundedVisuals(
        roleRepair.outlines,
        flow,
        context.sourceImages ?? [],
        visualOptions,
      )
    : { outlines: roleRepair.outlines, repairs: [] as OutlineDiagnostic[] };
  const normalized = visualRepair.outlines;

  const semanticsRaw = outlineSemanticsDiagnostics(normalized);
  const narrationPointDiagnostics: OutlineDiagnostic[] = [];
  normalized.forEach((outline, index) => {
    const raw = (outline as { narrationPoints?: unknown }).narrationPoints;
    if (outline.type === 'whiteboard-episode' || raw === undefined) return;
    if (context.allowNarrationPoints !== true) {
      narrationPointDiagnostics.push({
        code: 'NARRATION_POINTS_NOT_ALLOWED',
        disposition: 'admin_correctable',
        outlineIndex: index,
        ...(outline.id ? { outlineId: outline.id } : {}),
        field: 'narrationPoints',
        message: `outline ${outline.id || index} carries narrationPoints, which is accepted on g5.v13 only`,
      });
      return;
    }
    if (outline.type !== 'slide') {
      narrationPointDiagnostics.push({
        code: 'NARRATION_POINTS_INVALID',
        disposition: 'admin_correctable',
        outlineIndex: index,
        ...(outline.id ? { outlineId: outline.id } : {}),
        field: 'narrationPoints',
        message: `outline ${outline.id || index} carries narrationPoints on non-slide type "${outline.type}"`,
      });
      return;
    }
    if (!Array.isArray(raw) || raw.some((item) => typeof item !== 'string')) {
      narrationPointDiagnostics.push({
        code: 'NARRATION_POINTS_INVALID',
        disposition: 'admin_correctable',
        outlineIndex: index,
        ...(outline.id ? { outlineId: outline.id } : {}),
        field: 'narrationPoints',
        message: `outline ${outline.id || index} narrationPoints must be an array of strings`,
      });
    }
  });
  const semantics = [
    ...(flow ? narrowDiagnosticsToPositionPolicy(semanticsRaw, normalized, flow) : semanticsRaw),
    ...narrationPointDiagnostics,
    ...episodeDiagnostics,
  ];
  const sceneConfig: OutlineDiagnostic[] = validateOutlineSceneConfigs(normalized).map((issue) => ({
    code: 'SCENE_CONFIG_INVALID',
    disposition: 'admin_correctable' as const,
    outlineIndex: issue.index,
    ...(normalized[issue.index]?.id ? { outlineId: normalized[issue.index]!.id } : {}),
    field: 'widgetOutline',
    message: issue.message,
  }));
  const flowDiagnostics = flow
    ? teachingFlowDiagnostics(normalized, flow, context.sourceImages ?? [], {
        ...visualOptions,
        teachingMode: context.teachingMode,
      })
    : [];

  return {
    outlines: normalized,
    repairs: [
      ...figureRepair.repairs,
      ...quizRepair.repairs,
      ...semanticRepair.repairs,
      ...roleRepair.repairs,
      ...visualRepair.repairs,
    ],
    semantics,
    sceneConfig,
    widgets: prohibitedWidgetDiagnostics(normalized, context.prohibitedWidgetTypes),
    flow: flowDiagnostics,
  };
}

/**
 * The legacy one-line rejection for an analysis with blocking findings, in the
 * historical check order (classification, then runtime config, then flow) and
 * with the historical prefixes the bounded re-roll recognises.
 */
function legacyRejectionMessage(analysis: OutlineAnalysis): string | null {
  if (analysis.semantics.length > 0) {
    const episodeIssues = analysis.semantics.filter(
      (d) => d.code === OUTLINE_EPISODE_SEMANTICS_ERROR,
    );
    if (episodeIssues.length) {
      return formatBlockingOutlineDiagnostics(episodeIssues, OUTLINE_EPISODE_SEMANTICS_ERROR);
    }
    const narrationIssue = analysis.semantics.find(
      (d) => d.code === 'NARRATION_POINTS_NOT_ALLOWED' || d.code === 'NARRATION_POINTS_INVALID',
    );
    if (narrationIssue) {
      return `${narrationIssue.code}: ${narrationIssue.message}`;
    }
    return formatOutlineSemanticsIssues(validateOutlineSlideSemantics(analysis.outlines));
  }
  if (analysis.sceneConfig.length > 0) {
    return formatOutlineSceneConfigIssues(validateOutlineSceneConfigs(analysis.outlines));
  }
  if (analysis.widgets.length > 0) {
    return `${WIDGET_TYPE_PROHIBITED}: ${analysis.widgets[0]!.message}`;
  }
  if (analysis.flow.length > 0) {
    return `${OUTLINE_TEACHING_FLOW_ERROR}: ${analysis.flow[0]!.message}`;
  }
  return null;
}

/**
 * The embedded-text policy sentence for generated images — ALWAYS defined (the
 * loader leaves an undefined variable as a literal placeholder). Resolved from
 * authoritative lesson metadata only.
 */
export function resolveImageTextPolicyText(
  language: string | undefined,
  textDirection: 'ltr' | 'rtl' | undefined,
): string {
  if (textDirection === 'rtl') {
    return 'This lesson is written right-to-left, so generated images MUST be text-free: the prompt must say "no text, letters, numbers or labels in the image". Every label, title, legend or caption is authored as native slide text next to the image, never inside it.';
  }
  if (language) {
    return `Prefer text-free images; labelled diagrams are better built from native slide elements. If an image must contain text, the prompt must explicitly require all text to be in the lesson language (${language}).`;
  }
  return 'If the image contains text, labels, or annotations, the prompt must explicitly specify that all text in the image should be in the course language (for example, "all labels in Chinese" for zh-CN courses, "all labels in English" for en-US courses). For purely visual images without text, language does not matter';
}

/** «For Learning Objective <ref>: '<statement>'.» then the body the objectives share. */
const OBJECTIVE_ENTRY = /^(For Learning Objective [^:\n]+: '[\s\S]*?'\.)\s+(\S[\s\S]*)$/;

/**
 * g5.v12 (MI-4): each flow position's instruction line, with a body that two or more
 * objective positions repeat word for word replaced by a reference to it, and those
 * bodies, each listed once. `null` when no body is shared (nothing changes).
 */
export function sharedFlowBodies(
  instructions: readonly string[],
): { lines: string[]; bodies: string[] } | null {
  const parsed = instructions.map((text) => OBJECTIVE_ENTRY.exec(text));
  const counts = new Map<string, number>();
  for (const match of parsed) {
    if (match) counts.set(match[2]!, (counts.get(match[2]!) ?? 0) + 1);
  }
  const repeated = [...counts.entries()].filter(([, count]) => count >= 2).map(([body]) => body);
  if (repeated.length === 0) return null;
  const tag = (body: string) => `S${repeated.indexOf(body) + 1}`;
  const lines = instructions.map((text, index) => {
    const match = parsed[index];
    return match && repeated.includes(match[2]!)
      ? `${match[1]} Then follow the shared instructions ${tag(match[2]!)} below.`
      : text;
  });
  const bodies = repeated.map((body) => {
    const positions = parsed
      .map((match, index) => (match && match[2] === body ? index : -1))
      .filter((index) => index >= 0);
    return `SHARED INSTRUCTIONS ${tag(body)} (flow positions ${positions.join(', ')}): "${body}"`;
  });
  return { lines, bodies };
}

/**
 * The Planner's view of the g5.v16 mathematics Flow under a whiteboard instruction
 * profile (teaching experience plan §15.4). Exact literals of the dispatched text, each
 * narrowed only when it occurs exactly once. A literal that is not found, or is found
 * more than once, leaves its clause as dispatched and is logged: the plan is then made
 * with the unprojected wording, never refused.
 */
const PLANNER_FLOW_VIEW: readonly (readonly [rule: string, from: string, to: string])[] = [
  [
    // L03: the statement follows a short preparation instead of a fixed first minute.
    'statement_after_preparation',
    'state the idea, rule or law as the book does within the first minute of narration,',
    'state the idea, rule or law as the book does at its assigned point, right after the brief preparation,',
  ],
  [
    // L14: a separate map only for rules that are new here and a real choice.
    'map_for_real_choices',
    "When the box teaches more than one rule, one short slide after them says when to use which, in at most two steps; it cites only the last of those rules' unit.",
    "When the box teaches more than one rule that is new in this lesson and choosing between them is a real decision, one short slide after them says when to use which, in at most two steps; it cites only the last of those rules' unit. When the rules are review material or the choice is plain, say when to use each inside the rule's own slide and plan no separate slide.",
  ],
  [
    // L19: only a real-life link the engine classified as optional may be skipped (code
    // review fix CR-04). The parts list marks exactly those units; every other link,
    // also one that sets a task or prints teaching content, stays in the never-skip list.
    'real_life_link_not_mandatory',
    'for example a caution, a study tip, a real-life link, a main idea,',
    'for example a caution, a study tip, a real-life link unless the lesson parts list marks it "optional side note", a main idea,',
  ],
  [
    // L19, the subject's own clause: the dispatched rule stays whole, and the exception
    // names only the marked units.
    'real_life_link_when_relevant',
    "«الربط مع الحياة» (REAL_WORLD_LINK) is such a printed sidebar too: one or two lines, with the book's own numbers, on the slide of the exercise or idea it sits beside (cite its unit there); it never gets a slide of its own.",
    '«الربط مع الحياة» (REAL_WORLD_LINK) is such a printed sidebar too: one or two lines, with the book\'s own numbers, on the slide of the exercise or idea it sits beside (cite its unit there); it never gets a slide of its own. Only a unit the lesson parts list marks "optional side note" may be left out, when it does not support that mathematics. A real-life link that sets a task, or that prints a definition, a summary, a caution or a study tip, is never left out.',
  ],
];

export function plannerFlowView(text: string, logger?: GenerationLogger): string {
  let view = text;
  for (const [rule, from, to] of PLANNER_FLOW_VIEW) {
    const parts = view.split(from);
    if (parts.length !== 2) {
      logger?.warn('WB_PLANNER_FLOW_VIEW_SKIPPED', { rule, found: parts.length - 1 });
      continue;
    }
    view = parts.join(to);
  }
  return view;
}

/**
 * The V3 pair for a caller that supplied its data. The run's own shape is checked here, from
 * the values the parser and the validators read too: the pair tells the Planner that the
 * server fills the stage, the order, the directive and every Skill but the opener's, so a
 * run where that is not true is refused before any model call.
 */
function buildMathPlannerV3(
  input: MathPlannerV3Input,
  context: OutlinePromptContext,
): { system: string; user: string } {
  const flow = context.teachingFlow ?? [];
  const need: typeof requireMathPlannerInput = requireMathPlannerInput;
  need(context.teachingMode === 'whiteboard', 'teachingMode', 'the lesson is not a whiteboard one');
  need(context.oneEpisodeMathChecks === true, 'oneEpisodeMathChecks', 'a check is not one episode');
  need(context.normalizedGrounding === true, 'pdfContent', 'the source is not normalized');
  need(
    context.lessonBudget === true && typeof context.assignPlanFields === 'function',
    'teachingStage',
    'the server does not assign the plan fields',
  );
  need(
    flow.length === 2 * input.objectiveMap.length + 1,
    'objectiveMap',
    'the objectives do not match the flow positions',
  );
  need(
    context.skillPolicy === true && flow.every((entry) => entry.skillPolicy !== undefined),
    'skillPolicyText',
    'a flow position has no Skill policy',
  );
  // Only the opener asks the Planner for a Skill. The server stamps every other position.
  need(
    unstampedSkillPositions(flow).join() === '0',
    'skillPolicyText',
    'the server cannot fill the Skill of every position after the opener',
  );
  flow.forEach((entry, index) => {
    const roles = scenePolicyFor(entry)?.contentRoles;
    const needed =
      index === 0 ? ['orientation'] : (input.objectiveMap[(index - 1) / 2]?.teachingRoles ?? []);
    need(
      !roles || needed.every((role) => (roles as readonly string[]).includes(role)),
      'objectiveMap',
      `flow position ${index} does not permit a role the plan needs`,
    );
  });
  const attachedFigures = buildAvailableImages(context.pdfImages, context).attachedFigures ?? [];
  requireMathPlannerWork(
    input,
    flow.map((entry) => scenePolicyFor(entry)?.contentRoles),
    attachedFigures,
  );
  const profile = whiteboardInstructionFeatures(context.whiteboardInstructionProfile);
  return buildMathPlannerPrompt(input, {
    arabicProofreading: profile?.arabicProofreading,
    pacedMathExamples: profile?.pacedMathExamples,
    plannedMathTeaching: profile?.plannedMathTeaching,
    guidedMathClarity: profile?.guidedMathClarity,
    lessonClarity: profile?.lessonClarity,
    authoritativeLanguageDirective: context.authoritativeLanguageDirective,
    skillPolicyText: buildSkillPolicyText(context.teachingFlow),
    sacredText: context.sacredText,
    attachedFigures,
    maxSourceChars: MAX_PDF_CONTENT_CHARS,
  });
}

/** Build the byte-stable system and user prompts for outline generation. */
export function buildOutlinePrompt(
  requirements: UserRequirements,
  context: OutlinePromptContext = {},
): { system: string; user: string } {
  if (context.mathPlannerV3) {
    const pair = buildMathPlannerV3(context.mathPlannerV3, context);
    return context.correctiveContext
      ? { system: pair.system, user: withCorrectiveContext(pair.user, context.correctiveContext) }
      : pair;
  }
  const { pdfText, pdfImages } = context;
  const whiteboardPlanner = context.teachingMode === 'whiteboard';
  const { availableImagesText, attachedFigures } = buildAvailableImages(pdfImages, context);

  const userProfileText =
    requirements.userNickname || requirements.userBio
      ? `## Student Profile\n\nStudent: ${requirements.userNickname || 'Unknown'}${requirements.userBio ? ` — ${requirements.userBio}` : ''}\n\nConsider this student's background when designing the course. Adapt difficulty, examples, and teaching approach accordingly.\n\n---`
      : '';

  const imageEnabled = context.imageGenerationEnabled ?? false;
  const videoEnabled = context.videoGenerationEnabled ?? false;
  const mediaEnabled = imageEnabled || videoEnabled;
  const hasSourceImages = (attachedFigures?.length ?? pdfImages?.length ?? 0) > 0;

  const teachingFlow = context.teachingFlow;
  const hasTeachingFlow = Array.isArray(teachingFlow) && teachingFlow.length > 0;
  // A position's machine-readable scene policy is rendered from the SAME value
  // the outline validator enforces (`scenePolicyFor`). Entries without one —
  // Teaching Model versions that predate scene policies — render exactly as
  // before, and their stage-keyed legacy rules are described by the fixed
  // prompt text they always had.
  // g5.v12 (MI-4): an objective position's instructions are its own line plus a body
  // every objective shares; that body is sent once, after the list.
  const shared =
    hasTeachingFlow && context.bookPartPlacement === true
      ? sharedFlowBodies(teachingFlow!.map((entry) => entry.instructions))
      : null;
  const dispatchedFlowText = hasTeachingFlow
    ? [
        ...teachingFlow!.map((entry, index) => {
          const policy = whiteboardPlanner ? scenePolicyFor(entry) : entry.scenePolicy;
          return `${index}. stage="${entry.stage}" instructions="${shared?.lines[index] ?? entry.instructions}"${
            policy ? ` policy="${describeScenePolicy(policy, context.teachingMode)}"` : ''
          }`;
        }),
        ...(shared?.bodies ?? []),
      ].join('\n')
    : '';
  // The mathematics whiteboard instruction profile reaches the whiteboard section only.
  // Without it both variables stay absent and the loader's default renders today's text.
  const plannerProfile = whiteboardInstructionFeatures(context.whiteboardInstructionProfile);
  // A label this build does not know plans with the baseline text, and says so.
  if (context.whiteboardInstructionProfile && !plannerProfile)
    context.logger?.warn('WB_INSTRUCTION_PROFILE_UNKNOWN', {});
  const mathBoardPlanner = whiteboardPlanner && plannerProfile?.teaching === true;
  // Only the text this Planner reads is narrowed. `context.teachingFlow` itself, its
  // digest, validation, skill stamping and the Writer's own Flow all keep the original.
  const teachingFlowText = mathBoardPlanner
    ? plannerFlowView(dispatchedFlowText, context.logger)
    : dispatchedFlowText;
  const hasScenePolicies = hasTeachingFlow && flowHasScenePolicies(teachingFlow);
  // The governance mode is an explicit declaration, never inferred from the
  // entries: a governed run whose flow lost its policies renders the block (and
  // is refused by the caller's Stage-1 gate), never a silently legacy prompt.
  const hasSkillPolicy = context.skillPolicy === true;
  const skillPolicyText = hasSkillPolicy ? buildSkillPolicyText(teachingFlow) : '';

  // Experiment C5.5 (g5.v13): the fields the code fills leave the prompt contract. Only the
  // lines that ask the model to RETURN them change; every other line — the Teaching Skill
  // Policy block word for word (owner, 1 Dec 2026) — is as before. Each variable left out
  // takes the loader's default, which is today's text (OUTLINE_PLAN_FIELD_TODAY); the
  // template loader has no nested conditional, so every combined state is ONE value here.
  const lessonBudget = context.lessonBudget === true;
  const hasDirective = Boolean(context.authoritativeLanguageDirective);
  const languageDirectiveDropped = lessonBudget && hasDirective;
  const teachingStageFilled = lessonBudget && typeof context.assignPlanFields === 'function';
  const unstamped = lessonBudget && hasSkillPolicy ? unstampedSkillPositions(teachingFlow) : [];
  const skillsStamped = hasSkillPolicy && lessonBudget && unstamped.length === 0;
  const skillSelectionPartial = hasSkillPolicy && lessonBudget && unstamped.length > 0;
  const unstampedList = unstamped.join(', ').replace(/, ([^,]*)$/, ' and $1');
  const planFieldVars = {
    ...(languageDirectiveDropped
      ? {
          languageDirectiveDropped: true,
          languageDirectiveAsked: false,
          topLevelKeyCount: 'two',
          languageDirectiveKeysRule:
            'Never omit `courseTitle`. Both keys are required, and there is no third: do not return `languageDirective`.',
          finalShapeReminder:
            'your entire response must be a JSON **object** with exactly two top-level keys — `courseTitle` (string, ≤30 chars, in the teaching language), and `outlines` (array).',
        }
      : {}),
    ...(lessonBudget ? { planIdsAsked: false } : {}),
    ...(teachingStageFilled
      ? {
          teachingStageRule:
            "The server assigns each outline's `teachingStage` (the flow position it belongs to) from the Content Units it cites and the lesson parts: do not return `teachingStage`.",
          teachingStageReminder:
            "the server assigns each outline's `teachingStage`, so do not return it; ",
          teachingStageSentence:
            "The server assigns each outline's `teachingStage` from the units it cites and the lesson parts; do not return it; ",
          teachingStageExample: '',
          teachingStageRow: '',
        }
      : {}),
    // Rule 2 of the Skill Policy block: its first sentence is the one that asks the outline
    // to return teachingSkills; it becomes one line saying the server assigns it.
    ...(skillsStamped
      ? {
          teachingSkillsRule:
            "The server assigns each outline's `teachingSkills` from its flow position's policy: do not return `teachingSkills`. ",
          teachingSkillsRow: '',
          teachingSkillsExample: '',
          teachingSkillsExampleQuiz: '',
          teachingSkillsExampleMinimum: '',
          teachingSkillsReminder:
            "\n\n**Teaching Skills:** the server assigns each outline's Teaching Skill from its flow position's policy. Do not return `teachingSkills`.",
          teachingSkillsSection:
            "\n### Teaching Skills\n\nThe server assigns each outline's Teaching Skill from its flow position's policy. Do not return `teachingSkills`.\n",
        }
      : skillSelectionPartial
        ? {
            // …and where a position must still be filled by the planner, its rule stays today's sentence.
            teachingSkillsRule: `The server assigns each outline's \`teachingSkills\` at every flow position except ${unstampedList}; at flow position(s) ${unstampedList}, ${OUTLINE_PLAN_FIELD_TODAY.teachingSkillsRule.replace(/^Every/, 'every')}`,
            teachingSkillsSection: `${OUTLINE_PLAN_FIELD_TODAY.teachingSkillsSection}On g5.v13 the server assigns \`teachingSkills\` at every other flow position: return \`teachingSkills\` only on outlines at flow position(s) ${unstampedList}.\n`,
          }
        : {}),
  };

  const unavailableRuntimesText = describeUnavailableRuntimes(context.availableRuntimes);
  const prohibitedWidgetTypesText = describeProhibitedWidgetTypes(context.prohibitedWidgetTypes);

  const prompts = buildPrompt(PROMPT_IDS.REQUIREMENTS_TO_OUTLINES, {
    whiteboardPlanner,
    ...(mathBoardPlanner ? { mathBoardPlanner: true, standardBoardPlanner: false } : {}),
    mathBoardDrawPlanner:
      mathBoardPlanner &&
      whiteboardInstructionFeatures(context.whiteboardInstructionProfile)?.drawing === true,
    // Optional prediction stops stay apart from assigned learner tasks (code review CR-02).
    mathBoardStopPlanner:
      mathBoardPlanner &&
      whiteboardInstructionFeatures(context.whiteboardInstructionProfile)?.thinkingStops === true,
    inferWhiteboardLanguage: !hasDirective,
    oneEpisodeMathChecks: whiteboardPlanner && context.oneEpisodeMathChecks === true,
    episodeTeachingRoles: SLIDE_CONTENT_ROLES.join(', '),
    requirement: requirements.requirement,
    pdfContent: pdfText ? pdfText.substring(0, MAX_PDF_CONTENT_CHARS) : 'None',
    availableImages: availableImagesText,
    userProfile: userProfileText,
    hasSourceImages,
    imageEnabled,
    videoEnabled,
    mediaEnabled,
    researchContext: context.researchContext || 'None',
    teacherContext: context.teacherContext || '',
    hasTeachingFlow,
    teachingFlowText,
    hasScenePolicies,
    // The fixed `outcome_visual_explanations` visual rule belongs to the
    // Teaching Model versions without scene policies; a policy-carrying flow
    // states its textbook-grounded positions through the policy instead.
    hasLegacyFlowVisualRule: hasTeachingFlow && !hasScenePolicies,
    normalizedGrounding: context.normalizedGrounding ?? false,
    // g5.v12 (W2.5): the book-part opener and classification lines replace the standard
    // ones; every other caller keeps them (the loader's default).
    bookPartPlacement: context.bookPartPlacement === true,
    standardOpener: context.bookPartPlacement !== true,
    // GTP DG2 C2 (g5.v16 only): the opener poses the book's own hook question, as the
    // Flow says; every other book-part run keeps today's clause.
    bookPartPlacementLegacyHook:
      context.bookPartPlacement === true && context.developmentModel !== true,
    bookPartPlacementV16Hook:
      context.bookPartPlacement === true && context.developmentModel === true,
    // GTP DG2-WP3 Option A (A2/A3, g5.v16 only): the planner writes teaching-intent tags.
    v16TeachingIntent: context.developmentModel === true,
    // Owner, 7 Dec 2026 (g5.v16 board subjects only): the planner decides which slides
    // are taught on the lecture whiteboard, as a `[board: …]` tag.
    v16BoardPlan: context.developmentModel === true && context.boardPlan === true,
    hasSubjectSkill: Boolean(context.subjectSkillText?.trim()),
    subjectSkillText: context.subjectSkillText?.trim() ?? '',
    hasSkillPolicy,
    skillPolicyText,
    hasUnavailableRuntimes: unavailableRuntimesText !== '',
    unavailableRuntimesText,
    hasProhibitedWidgetTypes: prohibitedWidgetTypesText !== '',
    prohibitedWidgetTypesText,
    imageTextPolicy: resolveImageTextPolicyText(context.language, context.textDirection),
    // The server-directive block keeps its own gate; it is off when the field is dropped.
    hasAuthoritativeLanguageDirective: hasDirective && !languageDirectiveDropped,
    authoritativeLanguageDirective: context.authoritativeLanguageDirective ?? '',
    // Quran and hadith (Kafuo Q-4): the fixed rule and every protected quote.
    ...sacredTextVars(context.sacredText, null),
    ...planFieldVars,
  });

  if (!prompts) {
    throw new Error('Prompt template not found');
  }

  return context.correctiveContext
    ? {
        system: prompts.system,
        user: withCorrectiveContext(prompts.user, context.correctiveContext),
      }
    : prompts;
}

/**
 * Append the previous attempt's rejection to a re-roll's user prompt. The model
 * is asked to correct that answer; nothing is repaired on its behalf.
 */
export function withCorrectiveContext(userPrompt: string, correctiveContext: string): string {
  return `${userPrompt}\n\n---\n\n## Correction Required\n\nYour previous answer was REJECTED by validation:\n\n${correctiveContext}\n\nAnswer again with the complete JSON object, fixing every issue above. Do not change a scene's \`type\` to avoid an issue — supply what is missing.`;
}

/** A successful outline answer. */
export interface OutlineGenerationData {
  languageDirective: string;
  courseTitle?: string;
  outlines: SceneOutline[];
  /**
   * Every repair applied (`repaired`) and — only with
   * `collectCorrectableIssues` — every admin-correctable finding still open.
   */
  diagnostics: OutlineDiagnostic[];
}

/** Generate scene outlines from user requirements. */
export async function generateSceneOutlinesFromRequirements(
  requirements: UserRequirements,
  pdfText: string | undefined,
  pdfImages: PdfImage[] | undefined,
  aiCall: AICallFn,
  options?: OutlineGenerationOptions,
): Promise<OutlineGenerationResult> {
  const logger = options?.logger ?? noopGenerationLogger;
  const context: OutlinePromptContext = { ...options, pdfText, pdfImages };
  let prompts: { system: string; user: string };

  try {
    prompts = buildOutlinePrompt(requirements, context);
  } catch (error) {
    if (error instanceof Error && error.message === 'Prompt template not found') {
      return { success: false, error: 'Prompt template not found' };
    }
    throw error;
  }

  const { visionImages, attachedFigures } = buildAvailableImages(pdfImages, context);

  let answer: OutlineAnswerReport | undefined;
  // The answer report rides the result only for a caller that asked for the
  // check, so every other caller's result is exactly as before.
  const reported = (): { answer?: OutlineAnswerReport } =>
    options?.rejectMalformedAnswer && answer ? { answer } : {};
  try {
    const response = await aiCall(prompts.system, prompts.user, visionImages);
    const { value: parsed, info: parseInfo } = parseJsonResponseWithInfo<
      { languageDirective: string; courseTitle?: string; outlines: SceneOutline[] } | SceneOutline[]
      // The parser logs the ends of an answer it cannot read. A V3 answer carries the
      // private assessment references, so only the verdict below is logged for it.
    >(response, { logger: context.mathPlannerV3 ? noopGenerationLogger : logger });
    answer = { parse: parseInfo, malformed: [] };
    // F-2/F-4: a typed bad model answer for the caller's one re-roll — never a
    // finding for a person. A broken answer that needed an actual JSON repair
    // (or could not be parsed at all) is unparsable; one read without any
    // repair (exact, fenced, or after a reasoning prefix) is malformed.
    const refuse = (reasons: string[]): OutlineGenerationResult => {
      answer = { parse: parseInfo, malformed: reasons };
      const code =
        parseInfo && parseInfo.repair === 'none'
          ? OUTLINE_ANSWER_MALFORMED
          : OUTLINE_ANSWER_UNPARSABLE;
      const how = parseInfo ? `${parseInfo.extraction}/${parseInfo.repair}` : 'unparsed';
      const message = `${code}: the outline answer (read as ${how}) is not a usable plan: ${reasons.join('; ')}`;
      logger.warn(message);
      return { success: false, error: message, answer, badAnswer: { code, reasons } };
    };
    const NO_PLAN = 'the answer holds no outline array';

    // The V3 pair states its own output contract, so its answer is judged as written, before
    // any default, id or repair below can hide what is wrong with it. Unlike the checks after
    // it, this holds on the re-read of a last answer too: nothing later could make it usable.
    const profile = whiteboardInstructionFeatures(context.whiteboardInstructionProfile);
    const v3Answer = context.mathPlannerV3
      ? readMathPlannerAnswer(
          parsed,
          context.mathPlannerV3,
          profile?.pacedMathExamples,
          profile?.plannedMathTeaching,
        )
      : undefined;
    if (v3Answer && v3Answer.problems.length > 0) return refuse(v3Answer.problems);
    if (v3Answer && profile?.plannedMathTeaching) {
      // A target miss is informational. Never retry, trim a protected task or block delivery.
      logger.info('Math lesson time planned', plannedLessonTime(v3Answer.outlines));
    }

    let languageDirective: string;
    let courseTitle: string | undefined;
    let rawOutlines: SceneOutline[];

    if (Array.isArray(parsed)) {
      languageDirective = DEFAULT_LANGUAGE_DIRECTIVE;
      rawOutlines = parsed;
    } else if (parsed && parsed.outlines) {
      languageDirective = parsed.languageDirective || DEFAULT_LANGUAGE_DIRECTIVE;
      const rawTitle = parsed.courseTitle;
      courseTitle =
        typeof rawTitle === 'string' && rawTitle.trim() ? rawTitle.trim().slice(0, 120) : undefined;
      rawOutlines = v3Answer?.outlines ?? parsed.outlines;
    } else {
      if (options?.rejectMalformedAnswer) return refuse([NO_PLAN]);
      return { success: false, error: 'Failed to parse scene outlines response' };
    }

    if (!Array.isArray(rawOutlines)) {
      if (options?.rejectMalformedAnswer) return refuse([NO_PLAN]);
      return { success: false, error: 'Failed to parse scene outlines response' };
    }

    // The structural check (F-2) on the answer AS READ, before any analysis.
    if (options?.rejectMalformedAnswer || context.teachingMode === 'whiteboard') {
      const shortfall = findBookUnitShortfall(rawOutlines, options?.requiredSourceUnitIds);
      const reasons = [
        ...findMalformedOutlineEntries(rawOutlines),
        ...(shortfall ? [shortfall] : []),
      ];
      if (reasons.length > 0) return refuse(reasons);
    }

    // Whiteboard plans include assessments too. Shared review, label and guide
    // helpers require text on every outline, even when the planner omitted it.
    if (context.teachingMode === 'whiteboard') {
      for (const [index, outline] of rawOutlines.entries()) {
        const { description, keyPoints } = outline;
        if (description !== undefined && typeof description !== 'string') {
          return refuse([`entry #${index + 1} has a non-string description`]);
        }
        if (
          keyPoints !== undefined &&
          (!Array.isArray(keyPoints) || keyPoints.some((point) => typeof point !== 'string'))
        ) {
          return refuse([`entry #${index + 1} requires an array of strings for keyPoints`]);
        }
      }
    }

    // The server's register policy is authoritative: the model's directive is
    // discarded (never persisted), and so is any per-scene language note that
    // could re-introduce a register of the model's choosing.
    const authoritative = context.authoritativeLanguageDirective;
    if (authoritative) {
      if (languageDirective !== authoritative) {
        logger.warn(
          'Outline languageDirective discarded: the server language policy is authoritative',
        );
      }
      languageDirective = authoritative;
    }

    const rawEnriched = rawOutlines.map((outline, index) => {
      const episode = outline.type === 'whiteboard-episode';
      const enrichedOutline = {
        ...(episode ? outline : stripEmptyOutlineSemantics(outline)),
        // g5.v13 (experiment C5.5): the planner no longer sends ids, so a missing one is
        // the outline's 1-based position — stable and readable — instead of a random id.
        id: episode
          ? outline.id
          : outline.id || (context.lessonBudget === true ? `scene_${index + 1}` : nanoid()),
        order: index + 1,
      };
      if (context.teachingMode === 'whiteboard') {
        enrichedOutline.description ??= '';
        enrichedOutline.keyPoints ??= [];
      }
      if (!authoritative) return enrichedOutline;
      const { languageNote: _discarded, ...withoutNote } = enrichedOutline;
      return withoutNote;
    });

    const hasFlow = context.teachingFlow !== undefined && context.teachingFlow.length > 0;
    // An empty answer to an authoritative flow has nothing a person could
    // correct: it stays an ordinary generation failure in every mode.
    if (hasFlow && rawEnriched.length === 0) {
      const message = `${OUTLINE_TEACHING_FLOW_ERROR}: no outlines were returned for a ${context.teachingFlow!.length}-position Teaching Model Flow`;
      logger.warn(message);
      return { success: false, error: message, ...reported() };
    }

    // Experiment C5.5 (g5.v13): the fields the code fills, before the one outline check
    // so it sees every carrier. The caller's hook assigns what only it knows (the stage,
    // from the lesson's book-part map); then each outline takes its flow position's Skill,
    // read off the stage just assigned. Without the switch and the hook: exactly as before.
    const lessonBudget = context.lessonBudget === true;
    const withPlanFields =
      lessonBudget && context.assignPlanFields
        ? context.assignPlanFields(rawEnriched)
        : rawEnriched;
    if (options?.rejectMalformedAnswer && context.mathPlannerV3 && context.planProblems) {
      const problems = context.planProblems(withPlanFields);
      if (problems.length > 0) return refuse(problems);
    }
    const stamped = lessonBudget
      ? stampTeachingSkills(withPlanFields, context.teachingFlow)
      : withPlanFields;

    // The one outline check (shared with an administrator's correction and the
    // revalidation before a resume): metadata that cannot be valid beside the
    // chosen purpose is repaired and recorded — an incompatible contentKind is
    // dropped and the contentRole KEPT — and everything else is reported. A
    // missing, unknown or disallowed classification is never guessed.
    const analysis = analyzeOutlines(stamped, {
      teachingMode: context.teachingMode ?? 'slide',
      ...(hasFlow ? { teachingFlow: context.teachingFlow } : {}),
      sourceImages: attachedFigures ?? pdfImages ?? [],
      ...(context.prohibitedWidgetTypes?.length
        ? { prohibitedWidgetTypes: context.prohibitedWidgetTypes }
        : {}),
      ...(context.keyedQuizzesOnly ? { keyedQuizzesOnly: true } : {}),
      ...(context.learnerFirstVisuals ? { learnerFirstVisuals: context.learnerFirstVisuals } : {}),
      ...(context.allowNarrationPoints ? { allowNarrationPoints: true } : {}),
    });
    const enriched = analysis.outlines;
    const repairs = [...(v3Answer?.dropped ?? []), ...analysis.repairs];
    for (const repair of repairs) {
      logger.warn(`Outline repaired (${repair.code}) #${repair.outlineIndex}: ${repair.message}`);
    }

    // Blocking findings: by default a bad model answer, reported as an ordinary
    // generation failure with its historical prefix so the caller's bounded
    // re-roll applies. A caller that can pause for a person collects them
    // instead and decides (`collectCorrectableIssues`).
    const blocking = blockingOutlineDiagnostics(analysis);
    if (blocking.length > 0 && !options?.collectCorrectableIssues) {
      const message = legacyRejectionMessage(analysis)!;
      logger.warn(message);
      return { success: false, error: message, ...reported() };
    }

    // Planning conflicts are not bad answers to re-roll blindly: they throw
    // their typed, non-retryable error for the operator to resolve.
    assertSceneRuntimesAvailable(enriched, options?.availableRuntimes);
    assertSceneHardLimits(enriched, options?.sceneHardLimits);

    const result = uniquifyMediaElementIds(enriched);

    return {
      success: true,
      data: {
        languageDirective,
        courseTitle,
        outlines: result,
        diagnostics: [...repairs, ...blocking],
      },
      ...reported(),
    };
  } catch (error) {
    if (error instanceof SceneRuntimeUnavailableError || error instanceof SceneCapConflictError) {
      throw error;
    }
    return { success: false, error: String(error), ...reported() };
  }
}

export function sanitizeProceduralSkillOutline(outline: SceneOutline): SceneOutline {
  const widgetOutline = { ...(outline.widgetOutline ?? {}) };
  delete widgetOutline.procedureType;
  delete widgetOutline.task;
  delete widgetOutline.tools;
  delete widgetOutline.steps;
  delete widgetOutline.successCriteria;
  delete widgetOutline.errorConsequences;

  return {
    ...outline,
    type: 'interactive',
    widgetType: 'diagram',
    description: outline.description
      ? `${outline.description} Present this as a process or structure diagram.`
      : 'Present this topic as a process or structure diagram.',
    widgetOutline,
  };
}

export function applyOutlineFallbacks(
  outline: SceneOutline,
  hasLanguageModel: boolean,
  options: OutlineFallbackOptions = {},
): SceneOutline {
  const logger = options.logger ?? noopGenerationLogger;
  if (outline.widgetType === 'procedural-skill' && !options.allowProceduralSkill) {
    logger.warn(
      `Procedural-skill outline "${outline.title}" is not enabled, falling back to diagram`,
    );
    return sanitizeProceduralSkillOutline(outline);
  }

  // A runtime scene is never downgraded to a slide. By generation time the
  // outline gate has already re-rolled malformed plans, so reaching either
  // branch means an edited / client-supplied outline or an unavailable runtime:
  // both stop with their typed error and the scene keeps its type.
  const configIssues = validateOutlineSceneConfigs([outline]);
  if (configIssues.length > 0) {
    throw new OutlineSceneConfigError(
      configIssues.map((issue) => ({ ...issue, index: (outline.order ?? 1) - 1 })),
    );
  }
  if (outline.type === 'pbl' && !hasLanguageModel) {
    throw new SceneRuntimeUnavailableError(
      (outline.order ?? 1) - 1,
      'pbl',
      'no language model is configured for project generation',
    );
  }
  return outline;
}
