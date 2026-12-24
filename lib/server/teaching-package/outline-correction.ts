/**
 * Admin correction of a paused Teaching Package candidate
 * (slide-classification-admin-correction-plan §2.4, §3).
 *
 * ONE diagnosis serves the run, an administrator's edit and the revalidation
 * before a resume: the generation package's `analyzeOutlines` (classification
 * repair + contract, runtime-scene config, Teaching Model Flow position
 * policy) plus the two checks that need app authority — Content-Unit grounding
 * against the exact id set the run used, and Teaching Skill selections against
 * the flow's Skill Policies. Everything reported here is admin-correctable;
 * execution failures (provider outage, unresolvable authority) never reach it.
 *
 * Edits are a constrained operation list (`set` on a whitelisted field,
 * `remove`, `move`, `insert_book_slide`) — never a free-form document write — so a person can only
 * choose among values the policy names, and every edit is revalidated before
 * it is stored.
 */
import {
  SLIDE_CONTENT_KINDS,
  SLIDE_CONTENT_KINDS_BY_ROLE,
  SLIDE_CONTENT_ROLES,
  SLIDE_TYPES,
} from '@openmaic/dsl';
import {
  analyzeOutlines,
  blockingOutlineDiagnostics,
  scenePolicyFor,
  VISUAL_TEACHING_NOTE_MISSING,
  type OutlineDiagnostic,
  type PdfImage,
  type TeachingScenePolicy,
} from '@openmaic/generation';

import { teachingFigureIdsOf, teachingRoleOf } from '@/lib/server/teaching-package/teaching-scene';
import { pendingBoardMessage, boardResumeRequirements } from './whiteboard-episode/pending-reason';
import { resolveBoardFigureReferences } from './whiteboard-episode/figure-references';
import {
  buildEpisodeDependencyGraph,
  WHITEBOARD_EPISODE_DEPENDENCY_INVALID,
  WhiteboardEpisodeDependencyError,
} from '@/lib/server/teaching-package/whiteboard-episode/dependencies';

import {
  ATTEMPT_MAX_QUESTIONS,
  ATTEMPT_OUTLINE_SUFFIX,
  isAttemptOutline,
} from '@/lib/server/teaching-package/attempt-quizzes';
import {
  BOOK_COVERAGE_INCOMPLETE,
  CHECKS_MERGED,
  findBookCoverageDiagnostics,
  findBookCoverageGaps,
  isBookPartPlacementModel,
  isLessonBudgetModel,
  SUBMIT_RECHECKED_GAP_KINDS,
  isGuideAnswerModel,
  learnerFirstVisualsOf,
  requireEssentialUntypedUnits,
  requireTaughtUnits,
  teacherParityBook,
  withTypedPracticeUnits,
  type BookCoverageGap,
  type CoverageBookStructure,
} from '@/lib/server/teaching-package/book-coverage';
import {
  evaluatePlanBudget,
  lessonBudgetLimitsForBook,
} from '@/lib/server/teaching-package/lesson-budget';
import {
  bookOrderFindingsOfBothReadings,
  bookPartMapFor,
  CHECK_BEFORE_ITS_PART,
  listedPartUnitIds,
  markPlacementOnlyUnits,
  SLIDE_OUT_OF_BOOK_ORDER,
  type BookPartMap,
} from '@/lib/server/teaching-package/book-part-placement';
import {
  instructionFor,
  solutionTitle,
  teachingNoteFrom,
} from '@/lib/server/teaching-package/book-coverage-repair';
import { checkItemLabels } from '@/lib/server/teaching-package/hidden-step-types';
import {
  retainedBindingIssues,
  type AssessmentBindingRecord,
} from '@/lib/server/teaching-package/math-planner-assessment';
import {
  isEngineAttempt,
  type PlanOrigins,
} from '@/lib/server/teaching-package/math-planner-counts';
import {
  EMBEDDED_CHECK_REPEATED,
  EMBEDDED_CHECK_WITHOUT_EPISODE,
  embeddedHoldDiagnostics,
  type EmbeddedHold,
} from '@/lib/server/teaching-package/math-planner-holds';
import { dutiesStand } from '@/lib/server/teaching-package/math-planner-evidence';
import type { TaskFigureEntry } from '@/lib/server/teaching-package/math-planner-figures';
import { ASSESSMENT_BINDING_INVALID } from '@/lib/server/teaching-package/math-planner-items';
import { mathPlannerPin, plannerGuideOf } from '@/lib/server/teaching-package/math-planner-pin';
import { mayGoOnWithout, plannerPlanIssues } from '@/lib/server/teaching-package/math-planner-plan';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import { KAFUO_DEFERRED_WIDGET_TYPES } from '@/lib/server/teaching-package/kafuo-game-deferral';
import { findUngroundedOutlines } from '@/lib/server/teaching-package/outline-grounding';
import {
  autoFixesOf,
  checkpointPlanReviewStatus,
  withoutUndoState,
  type PlanReviewStatus,
} from '@/lib/server/teaching-package/plan-fix-records';
import { findOutlineSkillSelectionIssues } from '@/lib/server/teaching-package/skill-policy';
import { validateSceneClassifications } from '@/lib/server/teaching-package/skill-validators';
import type { SceneOutline } from '@/lib/types/generation';
import type {
  GenerationAttempt,
  GenerationCheckpoint,
  GenerationCheckpointLogEntry,
  GenerationCheckpointPhase,
  GenerationCheckpointSourceRefs,
  KafuoBookStructure,
  KafuoTeacherGuide,
  LearningObjectiveRef,
  TeachingFlowEntry,
} from '@/lib/types/teaching-package';

// ---------------------------------------------------------------------------
// The pause signal
// ---------------------------------------------------------------------------

/** What a paused run hands the runner to persist as its checkpoint. */
export interface CorrectionCandidate {
  phase: GenerationCheckpointPhase;
  outlines: SceneOutline[];
  courseTitle: string | null;
  languageDirective: string;
  /** Open admin-correctable findings (never empty for a pause). */
  diagnostics: OutlineDiagnostic[];
  /** Machine repairs applied to the candidate. */
  repairs: OutlineDiagnostic[];
  /** `scenes` phase: the retained, unbound Stage and the outlines to regenerate. */
  reservedStageId?: string;
  pendingOutlineIds?: string[];
}

/**
 * Thrown by `generateClassroom` when a candidate needs a person. It is the
 * opposite of a failure: nothing is compensated and the attempt pauses.
 */
export class GenerationCorrectionRequiredError extends Error {
  readonly code = 'GENERATION_CORRECTION_REQUIRED';
  constructor(readonly candidate: CorrectionCandidate) {
    super(
      `generation paused for admin correction: ${candidate.diagnostics.length} issue(s) in the ${candidate.phase} phase`,
    );
    this.name = 'GenerationCorrectionRequiredError';
  }
}

/**
 * Diagnostic `field` of a `scenes`-phase finding about a generated Scene (not
 * its outline): the resume itself resolves it by regenerating that Scene, so it
 * never blocks a resume on its own.
 */
export const SCENE_REGENERATION_FIELD = 'scene';

export function isGenerationCorrectionRequired(
  error: unknown,
): error is GenerationCorrectionRequiredError {
  return error instanceof GenerationCorrectionRequiredError;
}

// ---------------------------------------------------------------------------
// Diagnosis
// ---------------------------------------------------------------------------

export interface OutlineDiagnosisContext {
  flow: readonly TeachingFlowEntry[];
  /** The exact Content Unit id set the grounding gate uses; `null` = no gate. */
  contentUnitIds: readonly string[] | null;
  /** The approved source visuals offered to the planner (metadata suffices). */
  sourceImages: readonly PdfImage[];
  deferredBoardScreening?: boolean;
  /** Governed by Teaching Skills: Skill selections are checked. */
  governed: boolean;
  /** Test seam for the canonical Skill registry directory. */
  skillsDir?: string;
  /**
   * g5.v7: the book map whose required elements must each have a slide. A
   * g5.v8 attempt's map is marked `teacherParity` (`teacherParityBook`).
   */
  bookStructure?: CoverageBookStructure;
  /**
   * g5.v12 only: the lesson's parts and the objective block owning each, for the
   * book-order gate (`findBookOrderDiagnostics`). Absent on every other Teaching Model
   * and when the request cannot carry the parts; then no slide is checked for order.
   */
  bookParts?: BookPartMap;
  /**
   * Second review R2-04 (Option B). Only on the context a checkpoint pins, and only when
   * its run marked placement-only units: the same parts with no unit marked, the reading
   * a correction used before the marks existed. The order gate then reports a slide only
   * when both readings hold it out of place (`bookOrderFindingsOfBothReadings`). Never
   * set by the run itself, which keeps its own reading.
   */
  bookPartsAsPrinted?: BookPartMap;
  /**
   * g5.v13 only (W3, decision D-4): allow slide outlines to carry
   * `narrationPoints: string[]`. Absent/false → v12 and older reject them.
   */
  allowNarrationPoints?: boolean;
  /**
   * Mathematics Planner V3 only: the quizzes that are not tied to authorized assessment
   * evidence (`math-planner-assessment.ts`). A run judges a new, a resumed and a repaired
   * plan with it; a checkpoint judges an edit with the same rules from what the attempt
   * retained, so a changed quiz is never resumed as if it were still bound.
   */
  quizBindingIssues?: (outlines: readonly SceneOutline[]) => OutlineDiagnostic[];
  /** Checkpoint phase when re-diagnosing a paused attempt (`'outline'` or `'scenes'`). */
  phase?: GenerationCheckpointPhase;
}

const positionLabel = (flow: readonly TeachingFlowEntry[], outline: SceneOutline | undefined) => {
  const position = outline?.teachingStage;
  return position && flow[position.flowIndex]?.stage === position.key
    ? { flowIndex: position.flowIndex, stage: position.key }
    : {};
};

/**
 * The app-authority outline findings as admin-correctable diagnostics:
 * Content-Unit grounding and (governed runs) Teaching Skill selections.
 * Numeric Content Unit ids are normalised to strings in place, exactly as the
 * grounding gate always did.
 */
export function appOutlineDiagnostics(
  outlines: SceneOutline[],
  context: OutlineDiagnosisContext,
): OutlineDiagnostic[] {
  const diagnostics: OutlineDiagnostic[] = [];
  const indexById = new Map(outlines.map((outline, index) => [outline.id, index] as const));

  if (context.contentUnitIds) {
    for (const outline of outlines) {
      if (Array.isArray(outline.sourceContentUnitIds)) {
        outline.sourceContentUnitIds = outline.sourceContentUnitIds.map((id) => String(id));
      }
    }
    const unitIds = new Set(context.contentUnitIds.map(String));
    for (const entry of findUngroundedOutlines(outlines, unitIds)) {
      const outline = outlines[entry.index];
      const unknown = entry.reasons.some((reason) => reason.startsWith('unknown'));
      diagnostics.push({
        code: unknown ? 'GROUNDING_UNKNOWN' : 'GROUNDING_MISSING',
        disposition: 'admin_correctable',
        outlineIndex: entry.index,
        ...(outline?.id ? { outlineId: outline.id } : {}),
        field: 'sourceContentUnitIds',
        allowedValues: [...unitIds],
        message: `outline #${entry.index + 1} is not grounded in the approved source: ${entry.reasons.join('; ')}`,
        ...positionLabel(context.flow, outline),
      });
    }
  }

  if (context.governed) {
    const flow = context.flow as TeachingFlowEntry[];
    const issues = context.skillsDir
      ? findOutlineSkillSelectionIssues(outlines, flow, context.skillsDir)
      : findOutlineSkillSelectionIssues(outlines, flow);
    for (const issue of issues) {
      const details = (issue.details ?? {}) as {
        offendingSceneIds?: string[];
        flowIndex?: number;
      };
      const ids = details.offendingSceneIds?.length ? details.offendingSceneIds : [undefined];
      for (const outlineId of ids) {
        const outlineIndex = outlineId !== undefined ? indexById.get(outlineId) : undefined;
        const flowIndex =
          details.flowIndex ??
          (outlineIndex !== undefined
            ? outlines[outlineIndex]?.teachingStage?.flowIndex
            : undefined);
        const policy = flowIndex !== undefined ? context.flow[flowIndex]?.skillPolicy : undefined;
        diagnostics.push({
          code: issue.code,
          disposition: 'admin_correctable',
          ...(outlineIndex !== undefined ? { outlineIndex } : {}),
          ...(outlineId !== undefined ? { outlineId } : {}),
          field: 'teachingSkills',
          message: issue.message,
          ...(policy
            ? { allowedValues: policy.allowed.map((ref) => `${ref.skillId}@${ref.version}`) }
            : {}),
          ...(flowIndex !== undefined ? { flowIndex, stage: context.flow[flowIndex]?.stage } : {}),
        });
      }
    }
    // The submit gate's classification check, per outline (5 Nov 2026): a
    // model answer once put a Skill id ("feynman-learning") here, and the
    // package could then never be submitted nor take a new slide. The value is
    // never guessed (BR-TS-054): a person picks it in the correction editor.
    // Only a value that is PRESENT and wrong is reported here; an absent one
    // keeps its earlier behaviour (the submit gate still refuses it).
    outlines.forEach((outline, outlineIndex) => {
      if (outline.teachingSkills?.classification === undefined) return;
      const failure = validateSceneClassifications([outline]);
      if (!failure) return;
      diagnostics.push({
        code: failure.code,
        disposition: 'admin_correctable',
        outlineIndex,
        ...(outline.id ? { outlineId: outline.id } : {}),
        field: 'teachingSkills',
        message: failure.message,
        allowedValues: ['instructional', 'non-instructional'],
        ...positionLabel(context.flow, outline),
      });
    });
  }
  // g5.v7: a required book element without its slide (P-6). Here, in the one
  // app-authority diagnosis, so a correction edit re-checks it like the runner.
  diagnostics.push(...findBookCoverageDiagnostics(outlines, context.bookStructure));
  if (context.quizBindingIssues) diagnostics.push(...context.quizBindingIssues(outlines));
  // g5.v12: a teaching slide outside the book's order (W1.4), in the same one diagnosis,
  // so the placement runs before anything blocks on it and an edit re-checks it too.
  if (context.bookParts) {
    // Experiment C5.4: the run's own back-reference rule, so an edit re-checks it alike.
    // R2-04: a correction of a run that marked bare labels reports a slide only when the
    // book as printed holds it out of place too; the run passes no second reading.
    diagnostics.push(
      ...bookOrderFindingsOfBothReadings(
        outlines,
        context.bookParts,
        context.bookPartsAsPrinted,
        context.flow,
      ),
    );
  }
  return diagnostics;
}

export interface CandidateDiagnosis {
  outlines: SceneOutline[];
  repairs: OutlineDiagnostic[];
  blocking: OutlineDiagnostic[];
}

function remapOutlineIndex(
  diagnostics: readonly OutlineDiagnostic[],
  plannedIndices: readonly number[],
): OutlineDiagnostic[] {
  return diagnostics.map((diagnostic) => {
    if (diagnostic.outlineIndex === undefined) return diagnostic;
    const mapped = plannedIndices[diagnostic.outlineIndex];
    return mapped !== undefined ? { ...diagnostic, outlineIndex: mapped } : diagnostic;
  });
}

/**
 * P1 (g5.v13): consistency checks for engine-injected attempt quizzes (count, keys, target
 * slide) when re-diagnosing a scenes-phase checkpoint without running plan-only rules on them.
 */
function attemptQuizConsistencyDiagnostics(
  outlines: readonly SceneOutline[],
  plannedIds: ReadonlySet<string>,
): OutlineDiagnostic[] {
  const diagnostics: OutlineDiagnostic[] = [];
  outlines.forEach((outline, index) => {
    if (!isAttemptOutline(outline)) return;
    const baseId = outline.id.slice(0, -ATTEMPT_OUTLINE_SUFFIX.length);
    if (!plannedIds.has(baseId)) {
      diagnostics.push({
        code: 'SCENE_CONFIG_INVALID',
        disposition: 'admin_correctable',
        outlineIndex: index,
        outlineId: outline.id,
        field: 'quizConfig',
        message: `attempt quiz ${outline.id} references missing slide ${baseId}`,
      });
      return;
    }
    const cfg = outline.quizConfig;
    const count = cfg?.questionCount ?? 0;
    const types = cfg?.questionTypes ?? [];
    if (count < 1 || count > ATTEMPT_MAX_QUESTIONS) {
      diagnostics.push({
        code: 'SCENE_CONFIG_INVALID',
        disposition: 'admin_correctable',
        outlineIndex: index,
        outlineId: outline.id,
        field: 'quizConfig',
        message: `attempt quiz ${outline.id} questionCount (${count}) must be between 1 and ${ATTEMPT_MAX_QUESTIONS}`,
      });
    }
    if (types.length === 0 || types.includes('text')) {
      diagnostics.push({
        code: 'SCENE_CONFIG_INVALID',
        disposition: 'admin_correctable',
        outlineIndex: index,
        outlineId: outline.id,
        field: 'quizConfig',
        message: `attempt quiz ${outline.id} must use keyed questionTypes (no unkeyed text)`,
      });
    }
  });
  return diagnostics;
}

/** The ONE diagnosis of a candidate outline list (package analysis + app authority). */
export function diagnoseCandidateOutlines(
  outlines: readonly SceneOutline[],
  context: OutlineDiagnosisContext,
): CandidateDiagnosis {
  const lessonBudget =
    context.allowNarrationPoints === true || context.bookStructure?.lessonBudget === true;

  // P1 (g5.v13): engine-injected attempt quizzes (and guide-written attempts attached to
  // them) are injected AFTER the plan gate, so the plan rules (`analyzeOutlines` flow check
  // and `EXERCISES_MISPLACED`) must judge only the planned outlines while keeping the
  // injected attempts unchanged in the stored outline list.
  const hasInjectedAttempts = lessonBudget && outlines.some((outline) => isAttemptOutline(outline));
  const plannedIndices: number[] = [];
  const plannedInput: SceneOutline[] = [];
  if (hasInjectedAttempts) {
    outlines.forEach((outline, index) => {
      if (!isAttemptOutline(outline)) {
        plannedIndices.push(index);
        plannedInput.push(outline);
      }
    });
  }

  const planned = hasInjectedAttempts ? plannedInput : outlines;
  const whiteboard = planned.some((outline) => outline.type === 'whiteboard-episode');
  const graphDiagnostics = whiteboard ? episodeDependencyDiagnostics(planned) : [];
  const analysis = analyzeOutlines(planned, {
    ...(whiteboard ? { teachingMode: 'whiteboard' as const } : {}),
    teachingFlow: context.flow,
    // A spent failed run has no verdicts yet. The worker screens the bytes
    // and verifies the full recovery scope before it can use any figure.
    sourceImages: whiteboard && context.deferredBoardScreening ? undefined : context.sourceImages,
    // Correction exists only for Kafuo attempts: Kafuo Release 1 defers games,
    // so an edit that plans one is reported and blocks the resume.
    prohibitedWidgetTypes: KAFUO_DEFERRED_WIDGET_TYPES,
    // Restored after the W6 review: a non-check Kafuo quiz still needs gradable keys.
    keyedQuizzesOnly: true,
    // Quality plan W4: a g5.v10 plan is checked with the rules it was planned under.
    ...(context.bookStructure?.learnerFirst
      ? { learnerFirstVisuals: learnerFirstVisualsOf(context.bookStructure) }
      : {}),
    // g5.v13 only (W3, decision D-4): allow slide outlines to carry narrationPoints.
    ...(lessonBudget ? { allowNarrationPoints: true } : {}),
  });

  if (!hasInjectedAttempts) {
    const normalized = analysis.outlines.map((outline, index) => ({
      ...outline,
      order: index + 1,
    }));
    // g5.v15 MATH (owner, 3 Dec 2026, D4/D5): the scene number is a reference reported as a
    // warning on Submit and Approve, never a blocking correction diagnostic.
    const budgetDiagnostic =
      lessonBudget && context.phase === 'scenes' && context.bookStructure?.mathV5Depth !== true
        ? evaluatePlanBudget(normalized, lessonBudgetLimitsForBook(context.bookStructure).maxScenes)
            .diagnostic
        : undefined;
    return {
      outlines: normalized,
      repairs: analysis.repairs,
      blocking: [
        ...blockingOutlineDiagnostics(analysis),
        ...graphDiagnostics,
        ...appOutlineDiagnostics(normalized, context),
        ...(budgetDiagnostic ? [budgetDiagnostic] : []),
      ],
    };
  }

  const normalizedPlanned = analysis.outlines.map((outline, index) => ({
    ...outline,
    order: index + 1,
  }));
  const appDiagnostics = appOutlineDiagnostics(normalizedPlanned, context);
  const recombined = [...outlines];
  plannedIndices.forEach((origIndex, plannedIdx) => {
    recombined[origIndex] = normalizedPlanned[plannedIdx]!;
  });
  const ordered = recombined.map((outline, index) => ({ ...outline, order: index + 1 }));
  const plannedIds = new Set(normalizedPlanned.map((outline) => outline.id));
  const budgetDiagnostic =
    context.phase === 'scenes' && context.bookStructure?.mathV5Depth !== true
      ? evaluatePlanBudget(ordered, lessonBudgetLimitsForBook(context.bookStructure).maxScenes)
          .diagnostic
      : undefined;

  return {
    outlines: ordered,
    repairs: remapOutlineIndex(analysis.repairs, plannedIndices),
    blocking: [
      ...remapOutlineIndex(blockingOutlineDiagnostics(analysis), plannedIndices),
      ...remapOutlineIndex(graphDiagnostics, plannedIndices),
      ...remapOutlineIndex(appDiagnostics, plannedIndices),
      ...attemptQuizConsistencyDiagnostics(ordered, plannedIds),
      ...(budgetDiagnostic ? [budgetDiagnostic] : []),
    ],
  };
}

function episodeDependencyDiagnostics(outlines: readonly SceneOutline[]): OutlineDiagnostic[] {
  try {
    buildEpisodeDependencyGraph(outlines);
    return [];
  } catch (error) {
    if (!(error instanceof WhiteboardEpisodeDependencyError)) throw error;
    const outlineIndex = outlines.findIndex((outline) => outline.id === error.episodeId);
    return [
      {
        code: error.code,
        disposition: 'admin_correctable',
        ...(outlineIndex >= 0 ? { outlineIndex, outlineId: outlines[outlineIndex]!.id } : {}),
        field: 'predecessorEpisodeIds',
        message: error.message,
      },
    ];
  }
}

/**
 * The coverage book a correction re-checks against: the pinned map, its
 * essential untyped units required, and — only for a g5.v8 attempt — the
 * teacher-parity mark with the unit facts the run pinned.
 *
 * `parts` (g5.v12 only) is the lesson's parts map, built from the same typed book: then
 * every listed part unit and every essential section is required too (W1.6), exactly as
 * the run's own coverage book required them.
 */
export function correctionCoverageBook(
  sourceRefs: Pick<GenerationCheckpointSourceRefs, 'essentialContentUnitIds' | 'bookUnitFacts'> &
    Partial<
      Pick<
        GenerationCheckpointSourceRefs,
        'contentUnits' | 'taughtContentUnitIds' | 'explanationKeepsIdeaCredit'
      >
    >,
  bookStructure: KafuoBookStructure | undefined,
  teachingModel: { key: string; version: string } | undefined,
  /** g5.v11: the attempt's pinned guide items, so the re-check selects the run's set. */
  teacherGuide?: KafuoTeacherGuide,
  parts?: BookPartMap | null,
  /**
   * Experiment (1 Dec 2026): the run's subject, so the re-check builds the SAME coverage
   * book as the run (g5.v13 MATH one-slide checks and its 30-scene limit). Without it a
   * paused math run was re-checked as non-math and its checks were flagged as "solved
   * before the attempt quiz", a quiz that never exists on one-slide checks.
   */
  subjectCode?: string | null,
): CoverageBookStructure | undefined {
  // Lesson 2-5 (g5.v11): the run's typed practice units, from the pinned subtypes.
  const book = isGuideAnswerModel(teachingModel)
    ? withTypedPracticeUnits(
        bookStructure,
        sourceRefs.contentUnits ?? [],
        teachingModel,
        sourceRefs,
      )
    : bookStructure;
  const essential = sourceRefs.essentialContentUnitIds;
  // The run's own set when it pinned one (wave 1 review, H1: a listed unit without text
  // is not required); else every listed unit, as the checkpoint was planned.
  const required = parts
    ? requireTaughtUnits(
        requireEssentialUntypedUnits(book, essential),
        sourceRefs.taughtContentUnitIds ?? [
          ...listedPartUnitIds(parts),
          ...(essential ?? []).map(String),
        ],
      )
    : requireEssentialUntypedUnits(book, essential);
  const coverage = teacherParityBook(
    required,
    teachingModel,
    sourceRefs.bookUnitFacts,
    teacherGuide,
    subjectCode,
  );
  // The run's own eligibility rule, pinned by a mathematics whiteboard profile attempt.
  return coverage && sourceRefs.explanationKeepsIdeaCredit === true
    ? { ...coverage, explanationKeepsIdeaCredit: true }
    : coverage;
}

/** The quizzes an attempt retained, with the checks printed inside another unit. */
type RetainedAssessments = AssessmentBindingRecord & {
  embeddedHolds?: EmbeddedHold[];
  taskFigures?: TaskFigureEntry[];
  dutiesSeal?: string;
  bookUnits?: PlannerBookUnits;
  /** Who wrote each outline. Absent: no quiz is known to be the engine's own attempt. */
  origins?: PlanOrigins;
  /** The label of a Planner this build does not know: nothing it retained is read. */
  unknownPlanner?: string;
};

/** Planner V3: what a run read of the book's titles and margin applications. */
export type PlannerBookUnits = Pick<CoverageBookStructure, 'applicationGroups' | 'headingTasks'>;

/**
 * What a correction judges an attempt's quizzes by: nothing for an attempt on today's
 * Planner. A labelled attempt that retained no record has no bound quiz, never a free one,
 * and one under a label this build does not know can only be stopped.
 */
export function retainedAssessmentsOf(
  snapshot: Pick<
    GenerationAttempt['inputSnapshot'],
    'mathPlannerPromptVersion' | 'mathPlannerAssessment' | 'mathPlannerCounts'
  >,
): RetainedAssessments | undefined {
  const pin = mathPlannerPin(snapshot);
  if (pin === 'none') return undefined;
  const nothing: AssessmentBindingRecord = {
    bindings: [],
    rejected: [],
    untestedSkills: [],
    planned: [],
    offered: [],
    applicationNotChosen: [],
  };
  if (pin === 'unknown')
    return { ...nothing, unknownPlanner: String(snapshot.mathPlannerPromptVersion) };
  const origins = snapshot.mathPlannerCounts?.origins;
  return { ...(snapshot.mathPlannerAssessment ?? nothing), ...(origins ? { origins } : {}) };
}

/** Everything a correction finds wrong with a labelled plan beside the shared rules. */
function plannerIssuesOf(
  assessments: RetainedAssessments,
  outlines: readonly SceneOutline[],
  flow: readonly TeachingFlowEntry[],
): OutlineDiagnostic[] {
  if (assessments.unknownPlanner !== undefined)
    return [
      {
        code: ASSESSMENT_BINDING_INVALID,
        disposition: 'admin_correctable',
        message: `the plan was made by a Planner this version does not know (${assessments.unknownPlanner}), so it cannot be resumed here`,
      },
    ];
  return [
    ...retainedBindingIssues(assessments, outlines, assessments.origins),
    ...plannerPlanIssues(outlines, { groupedUnitIds: assessments.groupedUnitIds ?? [], flow }),
    // A lost list of checks reads like a lesson that has none: neither is taken for the other.
    ...(dutiesStand(assessments)
      ? embeddedHoldDiagnostics(outlines, assessments.embeddedHolds ?? [])
      : [
          {
            code: ASSESSMENT_BINDING_INVALID,
            disposition: 'admin_correctable' as const,
            message:
              'the attempt’s record of the checks and figures the lesson owes is missing or was changed, so it cannot be resumed here',
          },
        ]),
  ];
}

/**
 * The diagnosis context a checkpoint pins (metadata only — no bytes). On g5.v12 it also
 * carries the lesson's parts (`learningObjectives`, from the attempt's snapshot), so an
 * edit and the revalidation before a resume check the book's order as the run did.
 *
 * Not on a plan paused in the `scenes` phase: its Scenes keep their places and only a
 * pending outline's fields can be edited, so no one could satisfy an order finding there
 * — it would only block the resume forever (book-section plan W3, review finding 3: an
 * attempt paused before the gate existed is not affected).
 */
export function diagnosisContextFromCheckpoint(
  checkpoint: Pick<GenerationCheckpoint, 'sourceRefs'> &
    Partial<Pick<GenerationCheckpoint, 'phase'>>,
  flow: readonly TeachingFlowEntry[],
  governed: boolean,
  bookStructure?: KafuoBookStructure,
  teachingModel?: { key: string; version: string },
  teacherGuide?: KafuoTeacherGuide,
  learningObjectives?: readonly LearningObjectiveRef[],
  /** Experiment (1 Dec 2026): the run's subject (see {@link correctionCoverageBook}). */
  subjectCode?: string | null,
  /** Mathematics Planner V3 only (see {@link retainedAssessmentsOf}). */
  assessments?: RetainedAssessments,
): OutlineDiagnosisContext {
  const partsOfBook = () =>
    bookPartMapFor(
      teachingModel,
      // The same typed book the coverage book reads, so both hold the same units.
      isGuideAnswerModel(teachingModel)
        ? withTypedPracticeUnits(
            bookStructure,
            checkpoint.sourceRefs.contentUnits ?? [],
            teachingModel,
            checkpoint.sourceRefs,
          )
        : bookStructure,
      learningObjectives,
      flow,
    );
  const parts = markPlacementOnlyUnits(
    partsOfBook(),
    // The run's own placement-only units, so the order is judged on the run's map. A
    // checkpoint written before they were pinned marks none, as before.
    checkpoint.sourceRefs.placementOnlyUnitIds,
  );
  // R2-04: the book as printed, beside the run's map, when the run marked a unit of it.
  const printed =
    parts && (checkpoint.sourceRefs.placementOnlyUnitIds ?? []).some((id) => parts.units.has(id))
      ? partsOfBook()
      : null;
  const rebuilt = correctionCoverageBook(
    checkpoint.sourceRefs,
    bookStructure,
    teachingModel,
    teacherGuide,
    parts,
    subjectCode,
  );
  // Planner V3: titles and applications are judged as the run judged them.
  const coverageBook = rebuilt && { ...rebuilt, ...assessments?.bookUnits };
  // The run's own rule: a bound quiz is never re-grounded by the placement.
  if (parts && assessments) {
    const bound = new Set(assessments.bindings.map((binding) => binding.outlineId));
    parts.isBoundQuiz = (outlineId) => bound.has(outlineId);
  }
  return {
    ...(assessments
      ? { quizBindingIssues: (outlines) => plannerIssuesOf(assessments, outlines, flow) }
      : {}),
    ...(coverageBook ? { bookStructure: coverageBook } : {}),
    ...(parts && checkpoint.phase !== 'scenes' ? { bookParts: parts } : {}),
    ...(parts && printed && checkpoint.phase !== 'scenes' ? { bookPartsAsPrinted: printed } : {}),
    ...(isLessonBudgetModel(teachingModel) ? { allowNarrationPoints: true } : {}),
    ...(checkpoint.phase ? { phase: checkpoint.phase } : {}),
    flow,
    contentUnitIds: checkpoint.sourceRefs.contentUnitIds,
    deferredBoardScreening: checkpoint.sourceRefs.deferredBoardScreening,
    sourceImages: checkpoint.sourceRefs.sourceImages.map((image) => ({
      id: image.id,
      src: '',
      pageNumber: image.pageNumber ?? 0,
      ...(image.sourceContentUnitIds ? { sourceContentUnitIds: image.sourceContentUnitIds } : {}),
      ...(image.caption ? { caption: image.caption } : {}),
      ...(image.figureLabel ? { figureLabel: image.figureLabel } : {}),
      ...(image.description ? { description: image.description } : {}),
    })),
    governed,
  };
}

// ---------------------------------------------------------------------------
// Edit operations
// ---------------------------------------------------------------------------

/** Fields a person may set while the candidate is still an outline plan. */
export const OUTLINE_PHASE_EDITABLE_FIELDS = [
  'contentRole',
  'contentKind',
  'slideType',
  'teachingStage',
  'sourceContentUnitIds',
  'visualPlan',
  'suggestedImageIds',
  'type',
  'widgetType',
  'teachingSkills',
] as const;

/**
 * Fields a person may set on a PENDING outline once Scenes exist: the outline's
 * classification and visual, never its flow position or scene type (those
 * would desynchronise it from the retained Scenes around it).
 */
export const SCENES_PHASE_EDITABLE_FIELDS = [
  'contentRole',
  'contentKind',
  'slideType',
  'visualPlan',
  'teachingSkills',
] as const;

export type CorrectionField =
  | (typeof OUTLINE_PHASE_EDITABLE_FIELDS)[number]
  | 'recoveryInstruction'
  /**
   * Mathematics Planner V3 quizzes only: the accepted points of the quiz put back, or a new
   * choice among the references its objective was offered. Never free text, and refused on
   * every other attempt.
   */
  | 'keyPoints';

export type CorrectionOperation =
  | { op: 'set'; outlineId: string; field: CorrectionField; value: unknown }
  | { op: 'remove'; outlineId: string }
  | { op: 'move'; outlineId: string; toIndex: number }
  /**
   * Add the solution slide a book check is missing, right after its try-it
   * slide (`outlineId`). The server builds the outline from the gap the
   * diagnosis itself finds — no model call; the resume writes the Scene.
   */
  | { op: 'insert_book_slide'; outlineId: string; unitId: string; title?: string }
  /**
   * A person accepts one open issue as it is (owner decision, 1 Nov 2026): it
   * no longer blocks the edit, the resume or the resumed run's outline gate.
   * Recorded in the edit log, which is where it is read back from.
   */
  /**
   * P3 (package-plan-review-p3-contract-2026-11-22): run the plan review once on a
   * plan that paused before the review existed. Alone in its request; it starts in
   * the background and the view says `planReview.status` while it runs.
   */
  | { op: 'review_plan' }
  /** P3: undo one recorded plan-review fix (`autoFixes[].id`) while the attempt is paused. */
  | { op: 'revert_fix'; fixId: string }
  | {
      op: 'ignore_issue';
      issueKey: string;
      /** Filled by the server from the open issue, for the record (never trusted from the request). */
      message?: string;
    };

/**
 * One diagnostic's identity across diagnoses. An issue about a slide is its
 * code, slide id and field — never its index or wording, which change when a
 * slide is added or a repair runs. An issue about the whole outline (a book
 * coverage gap) is told apart by its message, which names the book element.
 */
export function diagnosticKey(diagnostic: OutlineDiagnostic): string {
  return JSON.stringify([
    diagnostic.code,
    diagnostic.outlineId ?? null,
    diagnostic.field ?? null,
    diagnostic.outlineId ? null : diagnostic.message.replace(/#\d+/g, '#'),
  ]);
}

/**
 * Issues an ignore would only postpone: the run still generates every Scene,
 * then the exact-flow check fails the attempt (review, 1 Nov 2026). They are
 * fixed with remove / move / teaching stage instead.
 */
const NOT_IGNORABLE_CODES: ReadonlySet<string> = new Set([
  WHITEBOARD_EPISODE_DEPENDENCY_INVALID,
  'TEACHING_STAGE_MISSING',
  'TEACHING_STAGE_MISMATCH',
  'TEACHING_STAGE_INVALID',
  'POSITION_CARDINALITY',
  'FLOW_SEQUENCE_INVALID',
  'SCENE_CONFIG_INVALID',
  'WIDGET_TYPE_PROHIBITED',
  'NO_OUTLINES',
  // g5.v12: the book's order is the rule the slides follow; Submit re-checks it too.
  SLIDE_OUT_OF_BOOK_ORDER,
  CHECK_BEFORE_ITS_PART,
  // g5.v12 only (no other model emits it): Submit refuses merged checks again, and an
  // ignore would also switch the split off (wave 1 review, M5).
  CHECKS_MERGED,
]);

/**
 * g5.v12 (wave 1 review, M5): a book gap Submit refuses again — a section without its
 * slide, a check without its try-it or its solution, a solution before its try-it — is
 * fixed (insert, move or remove), never ignored: an ignore would only defer it to a
 * Submit refusal after every Scene was paid. Read from the plan the diagnosis saw.
 * `false` on every other model, where an ignore stays as it was.
 */
function reCheckedAtSubmit(
  diagnostic: OutlineDiagnostic,
  plan: { outlines: readonly SceneOutline[]; bookStructure?: CoverageBookStructure },
): boolean {
  if (diagnostic.code !== BOOK_COVERAGE_INCOMPLETE) return false;
  if (plan.bookStructure?.bookPartPlacement !== true) return false;
  return findBookCoverageGaps(plan.outlines, plan.bookStructure).some(
    (gap) => SUBMIT_RECHECKED_GAP_KINDS.has(gap.kind) && gap.message === diagnostic.message,
  );
}

/**
 * Whether the resumed run resolves an open issue by itself, so it never holds a
 * resume back: a missing visual teaching note (the resume re-plans that visual), a
 * Scene the resume regenerates, and, in the outline phase, a missing book slide
 * (owner, 22 Nov 2026): the resumed run re-reads the book and the book repair
 * writes the slide; if it cannot, the run pauses again with only that issue.
 */
export function isResolvedByResume(
  diagnostic: OutlineDiagnostic,
  phase: GenerationCheckpointPhase,
): boolean {
  return (
    diagnostic.field === SCENE_REGENERATION_FIELD ||
    diagnostic.code === VISUAL_TEACHING_NOTE_MISSING ||
    (phase === 'outline' && diagnostic.code === BOOK_COVERAGE_INCOMPLETE)
  );
}

/**
 * Whether a person may ignore an issue: not a structure/order issue, and not
 * one that never blocks a resume anyway (a missing visual note, a Scene the
 * resume regenerates).
 */
export function isIgnorableIssue(diagnostic: OutlineDiagnostic): boolean {
  return (
    // Planner V3: an ignored binding would leave its objective without the quiz it was planned,
    // and an ignored hold would show the learner the solution before the attempt.
    diagnostic.code !== ASSESSMENT_BINDING_INVALID &&
    diagnostic.code !== EMBEDDED_CHECK_WITHOUT_EPISODE &&
    diagnostic.code !== EMBEDDED_CHECK_REPEATED &&
    mayGoOnWithout(diagnostic) &&
    !NOT_IGNORABLE_CODES.has(diagnostic.code) &&
    diagnostic.field !== 'teachingStage' &&
    diagnostic.field !== SCENE_REGENERATION_FIELD &&
    diagnostic.code !== VISUAL_TEACHING_NOTE_MISSING
  );
}

/**
 * {@link isIgnorableIssue}, read with the paused plan it was found on: on g5.v12 a book
 * gap Submit refuses again is not ignorable either (wave 1 review, M5). The ignore op and
 * the admin read model both ask this, so the page never offers an ignore the server
 * refuses. The same answer as `isIgnorableIssue` on every other model.
 */
export function isIgnorableIssueOnPlan(
  diagnostic: OutlineDiagnostic,
  plan: { outlines: readonly SceneOutline[]; bookStructure?: CoverageBookStructure },
): boolean {
  return isIgnorableIssue(diagnostic) && !reCheckedAtSubmit(diagnostic, plan);
}

/** The issue keys a person has ignored on this checkpoint, from its edit log. */
export function ignoredIssueKeys(
  editLog: readonly GenerationCheckpointLogEntry[],
  operations: readonly CorrectionOperation[] = [],
): Set<string> {
  const keys = new Set<string>();
  const ops = [...editLog.flatMap((entry) => entry.operations ?? []), ...operations];
  for (const op of ops) {
    const record = op && typeof op === 'object' ? (op as Record<string, unknown>) : null;
    if (record?.op === 'ignore_issue' && typeof record.issueKey === 'string') {
      keys.add(record.issueKey);
    }
  }
  return keys;
}

export function withoutIgnoredIssues<T extends OutlineDiagnostic>(
  diagnostics: readonly T[],
  ignored: ReadonlySet<string>,
): T[] {
  return ignored.size === 0
    ? [...diagnostics]
    : diagnostics.filter((diagnostic) => !ignored.has(diagnosticKey(diagnostic)));
}

const MAX_INSERTED_TITLE = 120;

const MAX_OPERATIONS = 50;
const SCENE_TYPES = ['slide', 'quiz', 'interactive', 'pbl'] as const;
const VISUAL_MODES = ['image', 'native', 'omitted'] as const;

function invalid(message: string, details?: Record<string, unknown>): never {
  throw new TeachingPackageError('INVALID_REQUEST', message, details);
}

function stringList(value: unknown, field: string, max: number): string[] {
  if (!Array.isArray(value) || value.length > max) {
    invalid(`${field} must be an array of at most ${max} ids`);
  }
  return value.map((entry) => {
    if ((typeof entry !== 'string' && typeof entry !== 'number') || String(entry).trim() === '') {
      invalid(`${field} must contain non-empty ids`);
    }
    return String(entry);
  });
}

function skillRef(value: unknown, field: string): { skillId: string; version: string } {
  const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  if (
    !record ||
    typeof record.skillId !== 'string' ||
    record.skillId.trim() === '' ||
    typeof record.version !== 'string' ||
    record.version.trim() === ''
  ) {
    invalid(`${field} must be { skillId, version }`);
  }
  return { skillId: record.skillId as string, version: record.version as string };
}

/** Parse and shape-check the request's operation list. */
export function parseCorrectionOperations(raw: unknown): CorrectionOperation[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_OPERATIONS) {
    invalid(`operations must be a non-empty array of at most ${MAX_OPERATIONS} operations`);
  }
  return raw.map((entry, index) => {
    const record = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : null;
    if (record?.op === 'ignore_issue') {
      if (typeof record.issueKey !== 'string' || record.issueKey.trim() === '') {
        invalid(`operations[${index}].issueKey must name an open issue`);
      }
      return { op: 'ignore_issue', issueKey: record.issueKey as string };
    }
    if (record?.op === 'review_plan') return { op: 'review_plan' };
    if (record?.op === 'revert_fix') {
      if (
        typeof record.fixId !== 'string' ||
        record.fixId.trim() === '' ||
        record.fixId.length > 64
      ) {
        invalid(`operations[${index}].fixId must name a recorded plan-review fix`);
      }
      return { op: 'revert_fix', fixId: record.fixId as string };
    }
    if (!record || typeof record.outlineId !== 'string' || record.outlineId.trim() === '') {
      invalid(`operations[${index}] must name an outlineId`);
    }
    const outlineId = record.outlineId as string;
    if (record.op === 'remove') return { op: 'remove', outlineId };
    if (record.op === 'insert_book_slide') {
      if (typeof record.unitId !== 'string' || record.unitId.trim() === '') {
        invalid(`operations[${index}].unitId must name the book check's Content Unit`);
      }
      const title = record.title;
      if (
        title !== undefined &&
        title !== null &&
        (typeof title !== 'string' || title.trim() === '' || title.length > MAX_INSERTED_TITLE)
      ) {
        invalid(
          `operations[${index}].title must be a non-empty string of at most ${MAX_INSERTED_TITLE} characters`,
        );
      }
      return {
        op: 'insert_book_slide',
        outlineId,
        unitId: record.unitId as string,
        ...(typeof title === 'string' ? { title: title.trim() } : {}),
      };
    }
    if (record.op === 'move') {
      if (!Number.isInteger(record.toIndex))
        invalid(`operations[${index}].toIndex must be an integer`);
      return { op: 'move', outlineId, toIndex: record.toIndex as number };
    }
    if (record.op === 'set') {
      if (
        record.field !== 'recoveryInstruction' &&
        record.field !== 'keyPoints' &&
        !(OUTLINE_PHASE_EDITABLE_FIELDS as readonly unknown[]).includes(record.field)
      ) {
        invalid(`operations[${index}].field is not editable`, {
          editableFields: [...OUTLINE_PHASE_EDITABLE_FIELDS],
        });
      }
      if (!('value' in record)) invalid(`operations[${index}].value is required (null clears)`);
      return { op: 'set', outlineId, field: record.field as CorrectionField, value: record.value };
    }
    invalid(
      `operations[${index}].op must be "set", "remove", "move", "insert_book_slide", "ignore_issue", "review_plan" or "revert_fix"`,
    );
  });
}

export interface CorrectionEditContext {
  phase: GenerationCheckpointPhase;
  flow: readonly TeachingFlowEntry[];
  sourceRefs: GenerationCheckpointSourceRefs;
  pendingOutlineIds: readonly string[] | null;
  /** The book map the diagnosis checks coverage against (`insert_book_slide`). */
  bookStructure?: CoverageBookStructure;
  /** Mathematics Planner V3 only: what the plan's quizzes are bound to and were offered. */
  assessments?: RetainedAssessments;
}

/** What a person may put in a Planner V3 quiz: its accepted points, or offered references. */
function chosenQuizPoints(
  outline: SceneOutline,
  value: unknown,
  record: RetainedAssessments,
): string[] {
  const points = Array.isArray(value) ? value : [];
  const accepted =
    record.bindings.find((binding) => binding.outlineId === outline.id)?.points ?? [];
  const offered = new Set(record.offered.map(({ ref, task }) => `[${ref}] ${task}`));
  // Two accepted points may read the same, so only a new choice must name each item once.
  const restores =
    points.length === accepted.length && accepted.every((point, at) => points[at] === point);
  const chooses =
    new Set(points).size === points.length &&
    points.every((point) => typeof point === 'string' && offered.has(point));
  if (
    outline.type !== 'quiz' ||
    (record.origins !== undefined && isEngineAttempt(outline.id, record.origins)) ||
    points.length === 0 ||
    !(restores || chooses)
  ) {
    invalid(
      'keyPoints may only put a quiz’s accepted points back, or choose from the book items its objective was offered',
    );
  }
  return points as string[];
}

function setField(
  outline: SceneOutline,
  field: CorrectionField,
  value: unknown,
  context: CorrectionEditContext,
): SceneOutline {
  const next = { ...outline } as SceneOutline & Record<string, unknown>;
  const clear = value === null;
  switch (field) {
    case 'recoveryInstruction':
      if (
        context.phase !== 'scenes' ||
        outline.type !== 'whiteboard-episode' ||
        !context.sourceRefs.partialWhiteboard?.some((r) => r.pending && r.outlineId === outline.id)
      )
        invalid('Only pending whiteboard episodes can receive a repair instruction');
      if (clear) delete next.recoveryInstruction;
      else if (typeof value === 'string' && value.trim() && value.length <= 1500)
        next.recoveryInstruction = value.trim();
      else invalid('Provide up to 1500 characters of teaching instructions');
      return next;
    case 'keyPoints': {
      const points = chosenQuizPoints(outline, value, context.assessments!);
      next.keyPoints = points;
      if (next.quizConfig) next.quizConfig = { ...next.quizConfig, questionCount: points.length };
      return next;
    }
    case 'contentRole':
      if (
        (!clear || outline.type === 'whiteboard-episode') &&
        !(SLIDE_CONTENT_ROLES as readonly unknown[]).includes(value)
      ) {
        invalid(`contentRole must be one of: ${SLIDE_CONTENT_ROLES.join(', ')}`);
      }
      if (outline.type === 'whiteboard-episode') {
        next.teachingRole = value as SceneOutline['teachingRole'];
        return next;
      }
      break;
    case 'contentKind':
      if (outline.type === 'whiteboard-episode') invalid('contentKind is a slide field');
      if (!clear && !(SLIDE_CONTENT_KINDS as readonly unknown[]).includes(value)) {
        invalid(`contentKind must be one of: ${SLIDE_CONTENT_KINDS.join(', ')} (or null)`);
      }
      break;
    case 'slideType':
      if (outline.type === 'whiteboard-episode') invalid('slideType is a slide field');
      if (!clear && !(SLIDE_TYPES as readonly unknown[]).includes(value)) {
        invalid(`slideType must be one of: ${SLIDE_TYPES.join(', ')}`);
      }
      break;
    case 'type':
      if (outline.type === 'whiteboard-episode')
        invalid('a native episode cannot be changed to a legacy scene type');
      if (clear || !(SCENE_TYPES as readonly unknown[]).includes(value)) {
        invalid(`type must be one of: ${SCENE_TYPES.join(', ')}`);
      }
      break;
    case 'widgetType':
      if (!clear && (typeof value !== 'string' || value.trim() === '' || value.length > 40)) {
        invalid('widgetType must be a short string (or null)');
      }
      break;
    case 'teachingStage': {
      if (
        !Number.isInteger(value) ||
        (value as number) < 0 ||
        (value as number) >= context.flow.length
      ) {
        invalid(`teachingStage must be a flow index 0..${context.flow.length - 1}`);
      }
      const flowIndex = value as number;
      next.teachingStage = { key: context.flow[flowIndex]!.stage, flowIndex };
      return next;
    }
    case 'sourceContentUnitIds': {
      const ids = stringList(value, 'sourceContentUnitIds', 50);
      const known = context.sourceRefs.contentUnitIds;
      if (known && ids.some((id) => !known.includes(id))) {
        invalid('sourceContentUnitIds may only name Content Units of the approved source');
      }
      // A section the plan left untaught is not taught by citing it from a slide
      // written about something else: it is restored after generation with
      // "Generate slide", which builds the slide from the section's own text.
      const gaps = new Set(context.sourceRefs.coverageGapUnitIds ?? []);
      const added = ids.filter(
        (id) => gaps.has(id) && !(outline.sourceContentUnitIds ?? []).map(String).includes(id),
      );
      if (added.length > 0) {
        invalid(
          'an essential section the plan did not teach cannot be attached to an existing slide; generate a slide for it after generation',
          { unitIds: added },
        );
      }
      next.sourceContentUnitIds = ids;
      return next;
    }
    case 'suggestedImageIds': {
      if (outline.type === 'whiteboard-episode') {
        if (clear) {
          delete next.sourceFigureIds;
          return resolveBoardFigureReferences(next);
        }
        const ids = stringList(value, 'suggestedImageIds', 10);
        const units = new Set(outline.sourceContentUnitIds?.map(String));
        const approved = new Set(
          context.sourceRefs.sourceImages
            .filter(
              (image) =>
                !image.sourceContentUnitIds?.length ||
                image.sourceContentUnitIds.some((id) => units.has(String(id))),
            )
            .map((image) => image.id),
        );
        if (ids.some((id) => !approved.has(id))) {
          invalid(
            'suggestedImageIds may only name approved source figures from this episode’s Content Units',
          );
        }
        next.sourceFigureIds = ids;
        return resolveBoardFigureReferences(next);
      }
      if (clear) {
        delete next.suggestedImageIds;
        return next;
      }
      const ids = stringList(value, 'suggestedImageIds', 10);
      const approved = new Set(context.sourceRefs.sourceImages.map((image) => image.id));
      if (ids.some((id) => !approved.has(id))) {
        invalid('suggestedImageIds may only name approved source visuals');
      }
      next.suggestedImageIds = ids;
      // An image the administrator newly chose has no teaching note yet: only
      // the notes of images still shown are kept, and the resumed run
      // re-plans the rest (slide image plan D-3).
      const kept = (next.imagePlans ?? []).filter((plan) => ids.includes(plan.imageId));
      if (kept.length > 0) next.imagePlans = kept;
      else delete next.imagePlans;
      return next;
    }
    case 'visualPlan': {
      if (outline.type === 'whiteboard-episode') invalid('visualPlan is a slide field');
      if (clear) {
        delete next.visualPlan;
        return next;
      }
      const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
      if (!record || !(VISUAL_MODES as readonly unknown[]).includes(record.mode)) {
        invalid(`visualPlan.mode must be one of: ${VISUAL_MODES.join(', ')}`);
      }
      const reason = record.omissionReason;
      if (reason !== undefined && (typeof reason !== 'string' || reason.length > 500)) {
        invalid('visualPlan.omissionReason must be a string of at most 500 characters');
      }
      // A native diagram keeps its planned note only while it stays native; a
      // new native plan gets its note when the resumed run re-plans it (D-3).
      // Lesson 318: a person's own complete note is kept, and a native plan
      // with no note at all gets one read from the slide, so it never blocks.
      const sent = record.diagram as { shows?: unknown; teachingPoint?: unknown } | undefined;
      const sentNote =
        typeof sent?.shows === 'string' &&
        sent.shows.trim() !== '' &&
        sent.shows.length <= 500 &&
        typeof sent.teachingPoint === 'string' &&
        sent.teachingPoint.trim() !== '' &&
        sent.teachingPoint.length <= 500
          ? { shows: sent.shows.trim(), teachingPoint: sent.teachingPoint.trim() }
          : undefined;
      const kept =
        next.visualPlan?.mode === 'native' &&
        typeof next.visualPlan.diagram?.shows === 'string' &&
        next.visualPlan.diagram.shows.trim() !== '' &&
        typeof next.visualPlan.diagram?.teachingPoint === 'string' &&
        next.visualPlan.diagram.teachingPoint.trim() !== ''
          ? next.visualPlan.diagram
          : undefined;
      const diagram =
        record.mode === 'native' ? (sentNote ?? kept ?? teachingNoteFrom(next)) : undefined;
      next.visualPlan = {
        mode: record.mode as 'image' | 'native' | 'omitted',
        ...(typeof reason === 'string' ? { omissionReason: reason } : {}),
        ...(diagram ? { diagram } : {}),
      } as SceneOutline['visualPlan'];
      return next;
    }
    case 'teachingSkills': {
      if (clear) {
        delete next.teachingSkills;
        return next;
      }
      const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
      if (!record) invalid('teachingSkills must be an object (or null)');
      const classification = record.classification;
      if (
        classification !== undefined &&
        classification !== 'instructional' &&
        classification !== 'non-instructional'
      ) {
        invalid('teachingSkills.classification must be "instructional" or "non-instructional"');
      }
      const supporting = record.supporting;
      if (supporting !== undefined && (!Array.isArray(supporting) || supporting.length > 5)) {
        invalid('teachingSkills.supporting must be an array of at most 5 refs');
      }
      next.teachingSkills = {
        ...(classification !== undefined
          ? { classification: classification as 'instructional' | 'non-instructional' }
          : {}),
        ...(record.primary !== undefined && record.primary !== null
          ? { primary: skillRef(record.primary, 'teachingSkills.primary') }
          : {}),
        ...(Array.isArray(supporting)
          ? {
              supporting: supporting.map((ref, i) =>
                skillRef(ref, `teachingSkills.supporting[${i}]`),
              ),
            }
          : {}),
      };
      return next;
    }
  }
  const record = next as Record<string, unknown>;
  if (clear) delete record[field];
  else record[field] = value;
  return next;
}

/**
 * Apply an operation list to the candidate, in order. Throws `INVALID_REQUEST`
 * for an operation the phase or the policy vocabulary does not allow. The
 * result is NOT yet validated: the caller runs {@link diagnoseCandidateOutlines}.
 */
export function applyCorrectionOperations(
  outlines: readonly SceneOutline[],
  operations: readonly CorrectionOperation[],
  context: CorrectionEditContext,
): SceneOutline[] {
  let next = outlines.map((outline) => ({ ...outline }));
  const pending = new Set(context.pendingOutlineIds ?? []);
  for (const [index, operation] of operations.entries()) {
    // Changes no outline: the caller checks the key and filters the diagnosis.
    if (operation.op === 'ignore_issue') continue;
    // P3: the caller applies these itself (the review in the background; the undo from
    // the edit log's recorded before-state), never through this function.
    if (operation.op === 'review_plan' || operation.op === 'revert_fix') continue;
    const position = next.findIndex((outline) => outline.id === operation.outlineId);
    if (position < 0) {
      invalid(
        `operations[${index}] names an unknown outline ${JSON.stringify(operation.outlineId)}`,
      );
    }
    if (context.phase === 'scenes') {
      if (operation.op !== 'set') {
        invalid('Scenes already exist: outlines can no longer be removed or reordered');
      }
      if (!pending.has(operation.outlineId)) {
        invalid(
          `outline ${JSON.stringify(operation.outlineId)} already has a valid Scene; only the outlines being regenerated may be edited`,
        );
      }
      if (
        operation.field !== 'recoveryInstruction' &&
        !(SCENES_PHASE_EDITABLE_FIELDS as readonly string[]).includes(operation.field)
      ) {
        invalid(`field ${operation.field} cannot change once Scenes exist`, {
          editableFields: [...SCENES_PHASE_EDITABLE_FIELDS],
        });
      }
    }
    if (operation.op === 'insert_book_slide') {
      if (next[position]?.type === 'whiteboard-episode') {
        invalid(
          'insert_book_slide requires a slide anchor; the native episode must be repaired as an episode',
        );
      }
      const gap = insertableBookGaps(next, context.bookStructure, context.flow).find(
        (candidate) =>
          candidate.unit.contentUnitId === operation.unitId &&
          next[candidate.anchorIndex!]?.id === operation.outlineId,
      );
      if (!gap) {
        invalid(
          `operations[${index}]: no missing solution slide for unit ${JSON.stringify(operation.unitId)} after outline ${JSON.stringify(operation.outlineId)}`,
        );
      }
      next.splice(position + 1, 0, insertedBookSlide(next, gap, operation.title, context));
      continue;
    }
    if (operation.op === 'remove') {
      if (next.length === 1) invalid('the last outline cannot be removed');
      next = next.filter((_, i) => i !== position);
      continue;
    }
    if (operation.op === 'move') {
      if (operation.toIndex < 0 || operation.toIndex >= next.length) {
        invalid(`operations[${index}].toIndex must be within 0..${next.length - 1}`);
      }
      const [moved] = next.splice(position, 1);
      next.splice(operation.toIndex, 0, moved!);
      continue;
    }
    // Only a Planner V3 quiz has points a person may choose; the same refusal otherwise.
    if (operation.field === 'keyPoints' && !context.assessments) {
      invalid(`operations[${index}].field is not editable`, {
        editableFields: [...OUTLINE_PHASE_EDITABLE_FIELDS],
      });
    }
    next[position] = setField(next[position]!, operation.field, operation.value, context);
  }
  if (outlines.some((outline) => outline.type === 'whiteboard-episode')) {
    const [issue] = episodeDependencyDiagnostics(next);
    if (issue) {
      const dependent = next[issue.outlineIndex ?? -1];
      const prior = dependent?.predecessorEpisodeIds
        ?.map((id) => next.findIndex((o) => o.id === id))
        .find((i) => i > (issue.outlineIndex ?? -1));
      if (issue.message.includes('forward_predecessor') && prior !== undefined && dependent) {
        invalid(
          `مشهد «${dependent.title}» يحتاج السبورة من «${next[prior]!.title}». ضع «${next[prior]!.title}» قبله ثم أعد المحاولة. (forward_predecessor)`,
          { code: issue.code },
        );
      }
      invalid(issue.message, { code: issue.code });
    }
    if (!next.some((outline) => outline.type === 'whiteboard-episode')) {
      invalid('the last whiteboard episode cannot be removed');
    }
  }
  return next.map((outline, index) => ({ ...outline, order: index + 1 }));
}

/**
 * The book gaps a person can fill with `insert_book_slide`: a check's missing
 * solution slide, which always has its try-it slide as the anchor — when the
 * anchor's flow position allows a worked example (else the slide could never pass).
 * g5.v8: a check item without its own solution slide is the same kind, with the
 * check's last solution slide as the anchor.
 */
export function insertableBookGaps(
  outlines: readonly SceneOutline[],
  book: CoverageBookStructure | undefined,
  flow: readonly TeachingFlowEntry[],
): BookCoverageGap[] {
  return findBookCoverageGaps(outlines, book).filter((gap) => {
    if (
      gap.kind !== 'missing_solution' ||
      gap.anchorIndex === undefined ||
      outlines[gap.anchorIndex]?.type === 'whiteboard-episode'
    )
      return false;
    const roles = anchorPolicy(outlines[gap.anchorIndex], flow)?.contentRoles;
    return !roles || roles.includes('worked_example');
  });
}

function anchorPolicy(
  anchor: SceneOutline | undefined,
  flow: readonly TeachingFlowEntry[],
): TeachingScenePolicy | undefined {
  const stage = anchor?.teachingStage;
  const entry = stage ? flow[stage.flowIndex] : undefined;
  return entry && entry.stage === stage!.key ? scenePolicyFor(entry) : undefined;
}

/**
 * The solution slide for a gap, at the try-it slide's flow position with its
 * Skills. It cites only the check's unit (so the gate counts it), selects the
 * textbook visuals linked to that unit (`SOURCE_VISUAL_NOT_SELECTED`), and
 * carries the try-it's items as its key points: the slide solves exactly them.
 * Its visual teaching notes are planned by the resume, as for any slide.
 */
/**
 * The solution slide's title in the lesson's own language, read from the
 * try-it title it follows: «جرّب: تخمينات» → «الحل: تخمينات». Never the
 * admin page's language (a reviewer's English UI once titled an Arabic slide
 * "Solution: …").
 */
export { solutionTitle };

/**
 * The inserted solution's title and key points. A whole check's solution
 * follows its try-it slide and carries all of its items. A g5.v8 item's
 * solution is anchored on the check's LAST solution slide, which solves
 * another item: it reads the check's try-it slide instead and keeps only the
 * key points that name its own item alone (none when no point does), and its title
 * names the item, so it never re-solves the item before it.
 */
function solutionContent(
  outlines: readonly SceneOutline[],
  gap: BookCoverageGap,
  anchor: SceneOutline,
  title: string | undefined,
): { title: string; keyPoints: string[] } {
  const label = gap.itemLabel;
  if (label === undefined) {
    return {
      title: title ?? solutionTitle(anchor.title),
      keyPoints: [...(anchor.keyPoints ?? [])],
    };
  }
  const unitId = gap.unit.contentUnitId;
  const tryIt = outlines.find(
    (outline) =>
      teachingRoleOf(outline) === 'check_understanding' &&
      (outline.sourceContentUnitIds ?? []).some((id) => String(id) === unitId),
  );
  const keyPoints = (tryIt?.keyPoints ?? []).filter((point) => {
    const labels = checkItemLabels(point);
    return labels.length === 1 && labels[0] === label;
  });
  return {
    title: title ?? `${solutionTitle(tryIt?.title ?? anchor.title)} (${label})`,
    keyPoints,
  };
}

function insertedBookSlide(
  outlines: readonly SceneOutline[],
  gap: BookCoverageGap,
  title: string | undefined,
  context: CorrectionEditContext,
): SceneOutline {
  const anchor = outlines[gap.anchorIndex!]!;
  const unitId = gap.unit.contentUnitId;
  const base = `${anchor.id}-book-${gap.kind}-${unitId}`;
  let id = base;
  for (let n = 2; outlines.some((outline) => outline.id === id); n += 1) id = `${base}-${n}`;
  const unitImages = context.sourceRefs.sourceImages
    .filter((image) => (image.sourceContentUnitIds ?? []).some((ref) => String(ref) === unitId))
    .map((image) => image.id);
  // g5.v8: one more solution slide of a check whose image another slide already
  // shows gets a native diagram, never the same image again (I-4.3).
  const shownElsewhere =
    context.bookStructure?.teacherParity === true &&
    gap.itemLabel !== undefined &&
    outlines.some((outline) => teachingFigureIdsOf(outline).some((id) => unitImages.includes(id)));
  const linked = shownElsewhere ? [] : unitImages;
  // A position that requires a visual gets a native diagram when no textbook
  // visual belongs to the check (the resume plans its teaching note).
  const visualRequired = anchorPolicy(anchor, context.flow)?.visual !== undefined;
  const content = solutionContent(outlines, gap, anchor, title);
  const description = instructionFor(gap, context.bookStructure?.teacherParity === true);
  // Lesson 318: a native plan carries a complete note, or it blocks the resume.
  const diagram = teachingNoteFrom({ ...content, description });
  return {
    id,
    type: 'slide',
    slideType: 'content',
    contentRole: 'worked_example',
    ...content,
    description,
    order: gap.anchorIndex! + 2,
    ...(anchor.teachingStage ? { teachingStage: { ...anchor.teachingStage } } : {}),
    sourceContentUnitIds: [unitId],
    ...(linked.length > 0
      ? { suggestedImageIds: linked, visualPlan: { mode: 'image' } }
      : visualRequired
        ? { visualPlan: { mode: 'native', diagram } }
        : {}),
    ...(anchor.teachingSkills ? { teachingSkills: structuredClone(anchor.teachingSkills) } : {}),
  } as SceneOutline;
}

// ---------------------------------------------------------------------------
// The administrator's view
// ---------------------------------------------------------------------------

export interface CorrectionFlowPosition {
  flowIndex: number;
  stage: string;
  instructions: string;
  /** The policy enforced at this position, and where it comes from. */
  policy: TeachingScenePolicy | null;
  policySource: 'teaching_model' | 'legacy_stage_rule' | 'none';
  allowedSkills: string[];
}

export interface CorrectionView {
  attemptId: string;
  attemptStatus: GenerationAttempt['status'];
  teachingModel: GenerationAttempt['teachingModel'];
  phase: GenerationCheckpointPhase;
  state: GenerationCheckpoint['state'];
  revision: number;
  canResume: boolean;
  sourceReviewRequired?: boolean;
  sourceVersionId?: string;
  resumeRequiresSuperadmin?: boolean;
  resumeNeedsInstruction?: boolean;
  pausedAt: number;
  updatedAt: number;
  pendingOutlineIds: string[] | null;
  partialWhiteboard?: GenerationCheckpointSourceRefs['partialWhiteboard'];
  editableFields: string[];
  outlines: Array<Record<string, unknown>>;
  /** Open issues, each with the `key` an `ignore_issue` names and whether it may be ignored. */
  blockingIssues: Array<
    GenerationCheckpoint['diagnostics'][number] & { key: string; ignorable: boolean }
  >;
  /** Issues a person accepted as they are, with who and when. */
  ignoredIssues: Array<{
    key: string;
    code: string;
    outlineId: string | null;
    field: string | null;
    message: string;
    actorRef: string;
    at: number;
  }>;
  /** Missing book slides a person can add with `insert_book_slide` (outline phase). */
  insertableBookSlides: Array<{
    kind: BookCoverageGap['kind'];
    unitId: string;
    unitKind: string | null;
    anchorOutlineId: string;
    anchorTitle: string;
    message: string;
    /** g5.v8: the check item the inserted solution slide works. */
    itemLabel?: string;
  }>;
  repairs: GenerationCheckpoint['repairs'];
  flow: CorrectionFlowPosition[];
  choices: {
    sceneTypes: readonly string[];
    slideTypes: readonly string[];
    contentRoles: readonly string[];
    contentKindsByRole: Readonly<Record<string, readonly string[]>>;
    visualModes: readonly string[];
    contentUnits: GenerationCheckpointSourceRefs['contentUnits'];
    images: Array<{
      id: string;
      pageNumber: number | null;
      caption?: string;
      figureLabel?: string;
      sourceContentUnitIds?: string[];
    }>;
  };
  editLog: GenerationCheckpoint['editLog'];
  /** P3: every plan-review fix on this checkpoint, without its values, and whether it was undone. */
  autoFixes: ReturnType<typeof autoFixesOf>;
  /** P3: `not_reviewed` (paused before the review existed), `reviewing` or `reviewed`. */
  planReview: { status: PlanReviewStatus };
}

function ignoredIssueList(
  editLog: readonly GenerationCheckpointLogEntry[],
): CorrectionView['ignoredIssues'] {
  const list: CorrectionView['ignoredIssues'] = [];
  for (const entry of editLog) {
    for (const op of entry.operations ?? []) {
      const record = op && typeof op === 'object' ? (op as Record<string, unknown>) : null;
      if (record?.op !== 'ignore_issue' || typeof record.issueKey !== 'string') continue;
      const key = record.issueKey;
      if (list.some((item) => item.key === key)) continue;
      let parts: unknown;
      try {
        parts = JSON.parse(key);
      } catch {
        continue;
      }
      if (!Array.isArray(parts) || parts.length !== 4) continue;
      const [code, outlineId, field, keyMessage] = parts as unknown[];
      list.push({
        key,
        code: String(code),
        outlineId: typeof outlineId === 'string' ? outlineId : null,
        field: typeof field === 'string' ? field : null,
        // The wording recorded when it was ignored; the key's own text otherwise.
        message:
          typeof record.message === 'string'
            ? record.message
            : typeof keyMessage === 'string'
              ? keyMessage
              : String(code),
        actorRef: entry.actorRef,
        at: entry.at,
      });
    }
  }
  return list;
}

/** The admin read model of a paused attempt (no source text, no URL, no bytes). */
export function buildCorrectionView(
  attempt: GenerationAttempt,
  checkpoint: GenerationCheckpoint,
  flow: readonly TeachingFlowEntry[],
): CorrectionView {
  const pending = new Set(checkpoint.pendingOutlineIds ?? []);
  // P3: `reviewed` unless the checkpoint is awaiting in its outline phase, so the admin
  // page never sends `review_plan` to a scenes-phase, resumed or abandoned checkpoint.
  const reviewStatus = checkpointPlanReviewStatus(checkpoint);
  // The run's own coverage book: read for the outline phase's book slides, as before, and
  // on g5.v12 for which findings may be ignored. Never read otherwise.
  const viewContext =
    checkpoint.phase === 'outline' || isBookPartPlacementModel(attempt.teachingModel)
      ? diagnosisContextFromCheckpoint(
          checkpoint,
          flow,
          attempt.teachingSkillsContract !== null,
          attempt.inputSnapshot.bookStructure,
          attempt.teachingModel,
          plannerGuideOf(attempt.inputSnapshot),
          attempt.inputSnapshot.learningObjectives,
          attempt.inputSnapshot.subjectCode,
          retainedAssessmentsOf(attempt.inputSnapshot),
        )
      : undefined;
  const runCoverageBook = viewContext?.bookStructure;
  // Old pauses may contain an order finding from the wire map. Only refresh
  // order-only pauses, using the same complete validation as resume (no write).
  const diagnostics =
    checkpoint.phase === 'outline' &&
    checkpoint.state === 'awaiting' &&
    reviewStatus !== 'reviewing' &&
    viewContext?.bookParts &&
    runCoverageBook?.developmentModel &&
    checkpoint.diagnostics.length > 0 &&
    checkpoint.diagnostics.every(
      (issue) => issue.code === SLIDE_OUT_OF_BOOK_ORDER && issue.field === 'order',
    )
      ? withoutIgnoredIssues(
          diagnoseCandidateOutlines(checkpoint.outlines, viewContext).blocking,
          ignoredIssueKeys(checkpoint.editLog),
        )
      : checkpoint.diagnostics;
  // Translate only at the staff boundary. Preserve private checkpoint reasons,
  // diagnostic identities and the server's resume decision.
  const rows = checkpoint.sourceRefs.partialWhiteboard;
  const requirements = boardResumeRequirements(checkpoint, attempt);
  const boardMessages = new Map(
    diagnostics.flatMap((d) => {
      if (d.code !== 'WHITEBOARD_PARTIAL' || !d.outlineId) return [];
      const previous = rows?.find((r) => r.pending && r.outlineId === d.outlineId)?.notes;
      return [
        [
          d.outlineId,
          pendingBoardMessage(d.message, previous?.[0], previous?.[1] === 'WB_INSTRUCTION_RETRIED'),
        ] as const,
      ];
    }),
  );
  return {
    attemptId: attempt.id,
    attemptStatus: attempt.status,
    teachingModel: attempt.teachingModel,
    phase: checkpoint.phase,
    state: checkpoint.state,
    revision: checkpoint.revision,
    // Mirrors the resume's own gate: outline-level findings block; a `scenes`
    // finding is resolved by the resume regenerating that Scene, and a missing
    // visual teaching note by the resume re-planning that slide's visual. Never
    // while the plan review is still working on the plan (P3).
    ...requirements,
    ...(requirements.sourceReviewRequired && attempt.versionId
      ? { sourceVersionId: attempt.versionId }
      : {}),
    canResume:
      !requirements.sourceReviewRequired &&
      !requirements.resumeNeedsInstruction &&
      checkpoint.state === 'awaiting' &&
      attempt.status === 'awaiting_admin_correction' &&
      reviewStatus !== 'reviewing' &&
      diagnostics.every((diagnostic) => isResolvedByResume(diagnostic, checkpoint.phase)),
    pausedAt: checkpoint.pausedAt,
    updatedAt: checkpoint.updatedAt,
    pendingOutlineIds: checkpoint.pendingOutlineIds,
    ...(checkpoint.state === 'awaiting' && checkpoint.sourceRefs.partialWhiteboard
      ? {
          partialWhiteboard: checkpoint.sourceRefs.partialWhiteboard.map((row) => {
            if (!row.pending || !row.notes.length) return row;
            const current =
              boardMessages.get(row.outlineId) ??
              pendingBoardMessage(
                row.notes[0]!,
                undefined,
                row.notes[1] === 'WB_INSTRUCTION_RETRIED',
              );
            return { ...row, notes: [current] };
          }),
        }
      : {}),
    editableFields: [
      ...(checkpoint.phase === 'scenes'
        ? SCENES_PHASE_EDITABLE_FIELDS
        : OUTLINE_PHASE_EDITABLE_FIELDS),
      // Planner V3 only: a quiz is put right with the book items its finding offers.
      ...(checkpoint.phase !== 'scenes' && mathPlannerPin(attempt.inputSnapshot) === 'v3'
        ? ['keyPoints']
        : []),
    ],
    outlines: checkpoint.outlines.map((outline, index) => ({
      index,
      id: outline.id,
      title: outline.title,
      ...(checkpoint.sourceRefs.partialWhiteboard
        ? {
            recoveryInstruction: (outline as SceneOutline & { recoveryInstruction?: string })
              .recoveryInstruction,
          }
        : {}),
      description: outline.description,
      keyPoints: outline.keyPoints,
      type: outline.type,
      slideType: outline.slideType ?? null,
      contentRole: teachingRoleOf(outline) ?? null,
      contentKind: outline.contentKind ?? null,
      teachingStage: outline.teachingStage ?? null,
      sourceContentUnitIds: outline.sourceContentUnitIds ?? null,
      visualPlan: outline.visualPlan ?? null,
      suggestedImageIds:
        (outline.type === 'whiteboard-episode'
          ? outline.sourceFigureIds
          : outline.suggestedImageIds) ?? null,
      widgetType: outline.widgetType ?? null,
      teachingSkills: outline.teachingSkills ?? null,
      editable: checkpoint.phase === 'outline' || pending.has(outline.id),
    })),
    blockingIssues: diagnostics.map((diagnostic) => ({
      ...diagnostic,
      ...(diagnostic.code === 'WHITEBOARD_PARTIAL'
        ? {
            message:
              boardMessages.get(diagnostic.outlineId ?? '') ??
              pendingBoardMessage(diagnostic.message),
          }
        : {}),
      key: diagnosticKey(
        diagnostic.code === 'WHITEBOARD_PARTIAL' && !diagnostic.outlineId
          ? { ...diagnostic, message: pendingBoardMessage(diagnostic.message) }
          : diagnostic,
      ),
      // The ignore op's own rule (g5.v12: a gap Submit refuses again is not ignorable),
      // so the page never offers an ignore the server refuses.
      ignorable: isIgnorableIssueOnPlan(diagnostic, {
        outlines: checkpoint.outlines,
        ...(runCoverageBook ? { bookStructure: runCoverageBook } : {}),
      }),
    })),
    ignoredIssues: ignoredIssueList(checkpoint.editLog),
    insertableBookSlides:
      checkpoint.phase === 'outline'
        ? insertableBookGaps(
            checkpoint.outlines,
            // The run's own coverage book (g5.v12: with the lesson's parts), so a slide
            // a person may add answers exactly the gap the diagnosis reports.
            runCoverageBook,
            flow,
          ).map((gap) => {
            const anchor = checkpoint.outlines[gap.anchorIndex!]!;
            return {
              kind: gap.kind,
              unitId: gap.unit.contentUnitId,
              unitKind: gap.unit.kind ?? null,
              anchorOutlineId: anchor.id,
              anchorTitle: anchor.title,
              message: gap.message,
              ...(gap.itemLabel ? { itemLabel: gap.itemLabel } : {}),
            };
          })
        : [],
    repairs: checkpoint.repairs,
    flow: flow.map((entry, flowIndex) => {
      const policy = scenePolicyFor(entry) ?? null;
      return {
        flowIndex,
        stage: entry.stage,
        instructions: entry.instructions,
        policy,
        policySource: entry.scenePolicy ? 'teaching_model' : policy ? 'legacy_stage_rule' : 'none',
        allowedSkills: (entry.skillPolicy?.allowed ?? []).map(
          (ref) => `${ref.skillId}@${ref.version}`,
        ),
      };
    }),
    choices: {
      sceneTypes: SCENE_TYPES,
      slideTypes: SLIDE_TYPES,
      contentRoles: SLIDE_CONTENT_ROLES,
      contentKindsByRole: SLIDE_CONTENT_KINDS_BY_ROLE,
      visualModes: VISUAL_MODES,
      contentUnits: checkpoint.sourceRefs.contentUnits,
      images: checkpoint.sourceRefs.sourceImages.map((image) => ({
        id: image.id,
        pageNumber: image.pageNumber,
        ...(image.caption ? { caption: image.caption } : {}),
        ...(image.figureLabel ? { figureLabel: image.figureLabel } : {}),
        ...(image.sourceContentUnitIds ? { sourceContentUnitIds: image.sourceContentUnitIds } : {}),
      })),
    },
    // The plan review's fixes travel without their undo state (`from`, a whole
    // removed slide included): the browser never needs it (§3b, P1).
    editLog: checkpoint.editLog
      .slice(-50)
      .map((entry) =>
        entry.planFixes ? { ...entry, planFixes: entry.planFixes.map(withoutUndoState) } : entry,
      ),
    // P3 (package-plan-review-p3-contract-2026-11-22): what the plan review changed
    // and whether a person undid it (never the values), and whether it ran.
    autoFixes: autoFixesOf(checkpoint.editLog),
    planReview: { status: reviewStatus },
  };
}
