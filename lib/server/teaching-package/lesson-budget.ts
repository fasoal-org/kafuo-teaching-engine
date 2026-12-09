/**
 * W5 (g5.v13 lesson budget build plan, 29 Nov 2026): pure budget checks and helpers.
 *
 * Rules (§1 & §5 W5):
 * - Scenes (slides + quizzes): target 10–15, maximum 20.
 * - Explanation narration: target 10–15 min, maximum 20 min (measured when stored audio
 *   exists, else words / 120).
 * - Solution narration after an attempt (checks, exercises): outside the 20 min duration
 *   budget, but those slides count toward the 20 scenes.
 * - Over budget: generate as planned, flag LESSON_OVER_BUDGET -> awaiting_admin_correction.
 *   No content cut, no compression call (owner D-2), no subject-specific cap.
 */
import { parseIntentTags, type OutlineDiagnostic, type SceneOutline } from '@openmaic/generation';
import {
  DEFAULT_LESSON_BUDGET_LIMITS,
  LESSON_BUDGET_MAX_EXPLANATION_MINUTES,
  LESSON_BUDGET_MAX_SCENES,
  lessonBudgetLimits,
  measureNarrationStyle,
  WORDS_PER_MINUTE_ESTIMATE,
  type LessonBudgetLimits,
  type MeterSceneInput,
} from '@/lib/server/speech/narration-style-meter';
import { isTeachingScene } from '@/lib/server/teaching-package/teaching-scene';
import { planAttemptQuizCount } from '@/lib/server/teaching-package/attempt-quizzes';
import {
  isDevelopmentTeachingModel,
  type CoverageBookStructure,
} from '@/lib/server/teaching-package/book-coverage';
import { mapWithConcurrency } from '@/lib/utils/concurrency';
import { droppedIntentIds, spokenTextOf } from '@/lib/server/teaching-package/intent-preservation';
import type { BookUnitFacts } from '@/lib/server/teaching-package/hidden-step-types';
import {
  FactHaystack,
  factSlidesOfOutlines,
  type FactUnit,
} from '@/lib/server/teaching-package/book-fact-coverage';

export {
  DEFAULT_LESSON_BUDGET_LIMITS,
  LESSON_BUDGET_MAX_EXPLANATION_MINUTES,
  LESSON_BUDGET_MAX_SCENES,
  lessonBudgetLimits,
  WORDS_PER_MINUTE_ESTIMATE,
  type LessonBudgetLimits,
};

/**
 * Experiment (owner, 1 Dec 2026): the limits for a coverage book. `oneSlideChecks` is set
 * exactly for a g5.v13 MATH lesson (`isOneSlideCheckLesson`), so it selects MATH's 30 / 30.
 */
export function lessonBudgetLimitsForBook(
  book: { oneSlideChecks?: boolean } | null | undefined,
): LessonBudgetLimits {
  return lessonBudgetLimits(book?.oneSlideChecks === true ? 'MATH' : null);
}

/** Diagnostic and warning code for a g5.v13 lesson exceeding scene or duration budget. */
export const LESSON_OVER_BUDGET = 'LESSON_OVER_BUDGET';

/** Owner decision D-3: slides over 220 words get one trim pass when explanation > 20 min. */
export const LESSON_BUDGET_MAX_SLIDE_WORDS = 220;

export interface LessonBudgetSnapshotMetrics {
  sceneCount: number;
  slideCount: number;
  whiteboardEpisodeCount?: number;
  quizCount: number;
  explanationWords: number;
  solutionWords: number;
  estimatedExplanationMinutes: number;
  estimatedSolutionMinutes: number;
  measuredExplanationMinutes: number | null;
  measuredSolutionMinutes: number | null;
  overBudget: boolean;
  reasons: string[];
}

export interface PlanBudgetEvaluation {
  sceneCount: number;
  maxScenes: number;
  estimatedExplanationMinutes: number;
  overBudget: boolean;
  diagnostic: OutlineDiagnostic | null;
}

/**
 * F5 (g5.v13): compute how many attempt quizzes `insertAttemptQuizzes` will inject for
 * this book on v13 (including W4 grouping of two small same-part checks and exercise
 * slide splits), delegated to the single shared helper `planAttemptQuizCount`.
 */
export function reservedAttemptQuizCount(
  book: CoverageBookStructure | undefined,
  unitFacts?: Record<string, BookUnitFacts>,
  unitTexts?: ReadonlyMap<string, string>,
  options?: { oneSlideChecks?: boolean },
): number {
  if (!book) return 0;
  const oneSlideChecks = options?.oneSlideChecks ?? book.oneSlideChecks === true;
  return planAttemptQuizCount(book, {
    facts: unitFacts ?? book.unitFacts,
    ...(unitTexts ? { unitTexts } : {}),
    lessonBudget: true,
    ...(oneSlideChecks ? { oneSlideChecks: true } : {}),
    bookTextOnly: true,
    inlineQuestions: true,
  });
}

/**
 * C3 (g5.v13 hard plan cap, 30 Nov 2026): a v13 plan whose planned scenes plus
 * engine-reserved attempt quizzes exceed 20 is a plan error. Returns a corrective
 * diagnostic for the existing bounded outline re-roll (`reaskPlan`), or `null` when
 * within the 20-scene cap.
 */
export function evaluateHardPlanCap(
  outlines: readonly SceneOutline[],
  reservedAttemptQuizzes: number,
  options: { maxScenes?: number; oneSlideChecks?: boolean } = {},
): OutlineDiagnostic | null {
  const maxScenes = options.maxScenes ?? LESSON_BUDGET_MAX_SCENES;
  const reserved = Math.max(0, reservedAttemptQuizzes);
  const planned = outlines.length;
  const total = planned + reserved;
  if (total <= maxScenes) return null;
  const maxPlanned = Math.max(1, maxScenes - reserved);
  const checkHint = options.oneSlideChecks
    ? 'keep each check on ONE worked_example slide with no separate try-it slide'
    : 'plan no separate check_understanding slide where an attempt quiz asks the check';
  return {
    code: LESSON_OVER_BUDGET,
    disposition: 'admin_correctable',
    field: 'outlines',
    message:
      `Plan has ${planned} scenes plus ${reserved} reserved attempt quiz${reserved === 1 ? '' : 'zes'} = ${total} total (hard maximum ${maxScenes}). ` +
      `Re-plan with at most ${maxPlanned} scenes total: merge related units of the same book part and objective onto shared concept slides, ` +
      `${checkHint}, move supporting details to narrationPoints, and keep every required book unit and fact.`,
  };
}

/**
 * After-plan scene-count check (W5, D-2: check only, no compression call, nothing removed).
 * Over 20 scenes -> LESSON_OVER_BUDGET (admin_correctable).
 */
export function evaluatePlanBudget(
  outlines: readonly SceneOutline[],
  maxScenes: number = LESSON_BUDGET_MAX_SCENES,
): PlanBudgetEvaluation {
  const sceneCount = outlines.length;
  // Apply the existing one-minute planning estimate to each teaching scene.
  const estimatedExplanationMinutes = outlines.filter(isTeachingScene).length;
  if (sceneCount <= maxScenes) {
    return {
      sceneCount,
      maxScenes,
      estimatedExplanationMinutes,
      overBudget: false,
      diagnostic: null,
    };
  }
  return {
    sceneCount,
    maxScenes,
    estimatedExplanationMinutes,
    overBudget: true,
    diagnostic: {
      code: LESSON_OVER_BUDGET,
      disposition: 'admin_correctable',
      field: 'outlines',
      message: `Lesson plan has ${sceneCount} scenes (maximum ${maxScenes}; estimated ~${estimatedExplanationMinutes} min); requires admin correction or explicit acceptance`,
    },
  };
}

/**
 * Evaluate narration and/or measured TTS budget using the W0 meter.
 * Separates explanation vs solution slides; solution narration is outside the 20-min cap.
 */
export function evaluateLessonNarrationBudget(
  scenes: MeterSceneInput[],
  limits: LessonBudgetLimits = DEFAULT_LESSON_BUDGET_LIMITS,
): {
  metrics: LessonBudgetSnapshotMetrics;
  diagnostic: OutlineDiagnostic | null;
} {
  const report = measureNarrationStyle(scenes, limits);
  const metrics: LessonBudgetSnapshotMetrics = {
    sceneCount: report.sceneCount.total,
    slideCount: report.sceneCount.slides,
    ...(report.sceneCount.whiteboardEpisodes
      ? { whiteboardEpisodeCount: report.sceneCount.whiteboardEpisodes }
      : {}),
    quizCount: report.sceneCount.quizzes,
    explanationWords: report.explanation.words,
    solutionWords: report.solution.words,
    estimatedExplanationMinutes: report.explanation.duration.estimatedMinutes,
    estimatedSolutionMinutes: report.solution.duration.estimatedMinutes,
    measuredExplanationMinutes: report.explanation.duration.measuredMinutes,
    measuredSolutionMinutes: report.solution.duration.measuredMinutes,
    overBudget: report.budget.overBudget,
    reasons: report.budget.reasons,
  };
  const diagnostic: OutlineDiagnostic | null = report.budget.overBudget
    ? {
        code: LESSON_OVER_BUDGET,
        disposition: 'admin_correctable',
        field: 'outlines',
        message: `Lesson is over g5.v13 budget (${report.budget.reasons.join('; ')}); requires admin correction or explicit acceptance`,
      }
    : null;
  return { metrics, diagnostic };
}

/**
 * Identify explanation slides above 220 words (sorted longest first) for the single
 * narration-trim pass when estimated explanation duration exceeds 20 minutes.
 * Solution slides after an attempt are excluded (outside the 20-min duration budget).
 */
export function slidesOverWordCapForTrim(
  scenes: MeterSceneInput[],
  maxSlideWords: number = LESSON_BUDGET_MAX_SLIDE_WORDS,
  maxExplanationMinutes: number = LESSON_BUDGET_MAX_EXPLANATION_MINUTES,
): Array<{ id: string; order: number; words: number }> {
  const report = measureNarrationStyle(scenes);
  if (report.explanation.duration.estimatedMinutes <= maxExplanationMinutes) {
    return [];
  }
  const solutionOrders = new Set(report.solution.slideOrders);
  const candidates: Array<{ id: string; order: number; words: number }> = [];
  scenes.forEach((scene, idx) => {
    if (scene.type !== undefined && scene.type !== 'slide') return;
    const order = typeof scene.order === 'number' ? scene.order : idx + 1;
    if (solutionOrders.has(order)) return;
    const text = Array.isArray(scene.speechSegments)
      ? scene.speechSegments.join(' ')
      : (scene.actions ?? [])
          .filter((a) => a?.type === 'speech' && typeof a.text === 'string')
          .map((a) => a.text!.trim())
          .join(' ');
    const words = text.trim() ? text.trim().split(/\s+/).length : 0;
    if (words > maxSlideWords) {
      candidates.push({ id: scene.id ?? `slide-${order}`, order, words });
    }
  });
  candidates.sort((a, b) => b.words - a.words || a.order - b.order);
  return candidates;
}

/**
 * Guard for the single narration-trim pass: verify that every fact planned in the slide's
 * `title + keyPoints + narrationPoints` is still covered across `visibleCanvasText + trimmedSpeech`.
 * If any fact would be lost, reject the trim and keep the original narration.
 */
export function trimPreservesPlannedFacts(
  outline: SceneOutline,
  visibleCanvasText: string,
  trimmedSpeechText: string,
  factUnits: readonly FactUnit[],
): boolean {
  const [planned] = factSlidesOfOutlines([outline], { includeNarrationPoints: true });
  if (!planned || !planned.teaches) return true;
  const cited = new Set(planned.unitIds);
  if (cited.size === 0) return true;
  const plannedHaystack = new FactHaystack([planned.text]);
  const afterHaystack = new FactHaystack([
    `${outline.title ?? ''}\n${visibleCanvasText}\n${trimmedSpeechText}`,
  ]);
  for (const { unit, facts } of factUnits) {
    if (!cited.has(String(unit.contentUnitId))) continue;
    for (const fact of facts) {
      if (plannedHaystack.taught(fact) && !afterHaystack.taught(fact)) {
        return false;
      }
    }
  }
  return true;
}

export interface NarrationTrimCandidate {
  id: string;
  order: number;
  words: number;
}

export interface NarrationTrimPassResult {
  ran: boolean;
  trimmedSceneIds: string[];
  rejectedSceneIds: string[];
  /**
   * GT-07 (g5.v16 only): the rejected trims that dropped the slide's tagged question or
   * thread (`droppedIntentIds`), by scene id with the dropped ids. Absent on every other
   * version and when none dropped one.
   */
  intentDropped?: Array<{ sceneId: string; ids: string[] }>;
}

export interface NarrationTrimActionLike {
  type?: string;
  text?: string;
}

export interface NarrationTrimSceneLike<
  TAction extends NarrationTrimActionLike = NarrationTrimActionLike,
> {
  id: string;
  outlineId?: string;
  order?: number;
  type?: string;
  title?: string;
  content?: { type?: string; contentRole?: string };
  sourceContentUnitIds?: string[];
  actions?: TAction[];
}

/**
 * F4 / W5 (g5.v13): single narration-trim pass after the actions stage.
 * If estimated explanation minutes exceed 20, regenerates narration (mode: 'narration')
 * once for each explanation slide over 220 words with a fix note asking it to keep every
 * keyPoints + narrationPoints fact and shorten the rest. Accepts the trimmed narration
 * ONLY when `trimPreservesPlannedFacts` holds; otherwise keeps the original narration.
 */
export async function runLessonBudgetNarrationTrimPass<
  TAction extends NarrationTrimActionLike = NarrationTrimActionLike,
  T extends NarrationTrimSceneLike<TAction> = NarrationTrimSceneLike<TAction>,
>(input: {
  scenes: T[];
  outlines: readonly SceneOutline[];
  factUnits: readonly FactUnit[];
  unitRolesByUnitId?: ReadonlyMap<string, string>;
  maxSlideWords?: number;
  /** Experiment (1 Dec 2026): MATH 30, others 20 (`lessonBudgetLimits`). */
  maxExplanationMinutes?: number;
  /**
   * Experiment C5.6 (owner, 1 Dec 2026): how many trim narrations run at once. Absent → one
   * at a time, as before.
   */
  concurrency?: number;
  /**
   * GTP DG2 C8f: the run's Teaching Model. On the development version (g5.v16) the note
   * also keeps every line that opens, carries or resolves a tagged question or thread.
   * Absent, or any pinned version → today's note.
   */
  teachingModel?: { key?: string | null; version?: string | null } | null;
  regenerateNarration: (
    scene: T,
    outline: SceneOutline,
    fixNote: string,
  ) => Promise<TAction[] | null>;
}): Promise<NarrationTrimPassResult> {
  const { scenes, outlines, factUnits, unitRolesByUnitId, regenerateNarration } = input;
  const maxSlideWords = input.maxSlideWords ?? LESSON_BUDGET_MAX_SLIDE_WORDS;
  const developmentModel = isDevelopmentTeachingModel(input.teachingModel);
  const outlineById = new Map(outlines.map((o) => [o.id, o]));

  const meterInput: MeterSceneInput[] = scenes.map((scene, idx) => {
    const outline = scene.outlineId ? outlineById.get(scene.outlineId) : undefined;
    const unitIds = scene.sourceContentUnitIds ?? outline?.sourceContentUnitIds ?? [];
    const unitRoles = unitIds
      .map((id) => unitRolesByUnitId?.get(String(id)))
      .filter((r): r is string => Boolean(r));
    return {
      id: scene.id,
      outlineId: scene.outlineId,
      order: typeof scene.order === 'number' ? scene.order : idx + 1,
      type: scene.type,
      title: scene.title,
      contentRole: scene.content?.contentRole ?? outline?.contentRole,
      sourceContentUnitIds: unitIds,
      sourceContentUnitRoles: unitRoles,
      actions: (scene.actions ?? []).map((a) => ({ type: a.type, text: a.text })),
    };
  });

  const candidates = slidesOverWordCapForTrim(
    meterInput,
    maxSlideWords,
    input.maxExplanationMinutes ?? LESSON_BUDGET_MAX_EXPLANATION_MINUTES,
  );
  if (candidates.length === 0) {
    return { ran: false, trimmedSceneIds: [], rejectedSceneIds: [] };
  }

  const trimmedSceneIds: string[] = [];
  const rejectedSceneIds: string[] = [];
  const intentDropped: Array<{ sceneId: string; ids: string[] }> = [];
  const sceneById = new Map(scenes.map((s) => [s.id, s]));

  // Experiment C5.6 (owner, 1 Dec 2026, N1 narration): the trim narrations may run side by
  // side, at most `concurrency` at once. Every candidate keeps its own note, its acceptance
  // and its place in the result lists: they are judged below in the candidates' order
  // (longest first), whatever order the calls finish in.
  const planned = candidates.flatMap((candidate) => {
    const scene = sceneById.get(candidate.id);
    if (!scene) return [];
    const outline = scene.outlineId ? outlineById.get(scene.outlineId) : undefined;
    if (!outline) return [];

    // GTP DG2-WP3 A6 (g5.v16 only): the slide's tagged questions and threads are kept too.
    const intentLabels = developmentModel
      ? (() => {
          const tags = parseIntentTags(outline.description);
          return [...tags.opens, ...tags.threads].map((tag) => `${tag.id}: ${tag.label}`);
        })()
      : [];
    const mustKeep = [
      ...(outline.keyPoints ?? []),
      ...(outline.narrationPoints ?? []),
      ...intentLabels,
    ]
      .filter((p) => typeof p === 'string' && p.trim().length > 0)
      .join(' | ');
    const fixNote =
      `Shorten this slide's narration to under ${maxSlideWords} words (currently ${candidate.words} words). ` +
      `Keep every required fact from keyPoints and narrationPoints intact (${mustKeep}); trim only filler, repetition, and wordiness.` +
      (developmentModel
        ? ' Keep every line that opens, carries or resolves a tagged question or thread.'
        : '');
    return [{ scene, outline, fixNote }];
  });
  const regenerated = await mapWithConcurrency(
    planned,
    Math.max(1, Math.floor(input.concurrency ?? 1)),
    ({ scene, outline, fixNote }) => regenerateNarration(scene, outline, fixNote),
  );
  for (const [{ scene, outline }, nextActions] of planned.map(
    (entry, index) => [entry, regenerated[index]] as const,
  )) {
    if (!nextActions || nextActions.length === 0) {
      rejectedSceneIds.push(scene.id);
      continue;
    }

    const trimmedSpeechText = nextActions
      .filter((a) => a.type === 'speech' && typeof a.text === 'string')
      .map((a) => a.text!.trim())
      .join(' ');
    const visibleCanvasText = (outline.keyPoints ?? []).join('\n');

    // GT-07 (g5.v16 only): the trim keeps the slide's tagged question or thread, checked
    // (not only asked for): a trim that drops one is not kept, as a dropped fact is not.
    const droppedIntents = developmentModel
      ? droppedIntentIds(
          outlines,
          outline.id,
          spokenTextOf(scene.actions as never),
          spokenTextOf(nextActions as never),
        )
      : [];
    if (droppedIntents.length > 0) {
      rejectedSceneIds.push(scene.id);
      intentDropped.push({ sceneId: scene.id, ids: droppedIntents });
      continue;
    }
    if (trimPreservesPlannedFacts(outline, visibleCanvasText, trimmedSpeechText, factUnits)) {
      scene.actions = nextActions;
      trimmedSceneIds.push(scene.id);
    } else {
      rejectedSceneIds.push(scene.id);
    }
  }

  return {
    ran: true,
    trimmedSceneIds,
    rejectedSceneIds,
    ...(intentDropped.length > 0 ? { intentDropped } : {}),
  };
}

/**
 * Guard for manual scene insertion and S8 fix-loop insertion (W5):
 * on g5.v13, refuse any insert that would push total scene count past 20.
 */
export function canInsertSceneWithinBudget(
  currentSceneCount: number,
  lessonBudget: boolean,
  maxScenes: number = LESSON_BUDGET_MAX_SCENES,
): { allowed: true } | { allowed: false; code: typeof LESSON_OVER_BUDGET; message: string } {
  if (!lessonBudget) return { allowed: true };
  if (currentSceneCount + 1 <= maxScenes) return { allowed: true };
  return {
    allowed: false,
    code: LESSON_OVER_BUDGET,
    message: `Cannot insert another scene: lesson already has ${currentSceneCount} scenes and g5.v13 caps total scenes at ${maxScenes}`,
  };
}
