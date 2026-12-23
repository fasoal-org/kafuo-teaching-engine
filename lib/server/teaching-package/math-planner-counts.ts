/**
 * How long a mathematics Planner V3 lesson is, counted by who wrote each outline, and what of
 * its quizzes really reached the lesson.
 *
 * The 15–20 target is about the outlines the plan authors. The engine then adds a practice
 * attempt before each exercise solution, a repair may add an episode the plan left out, and a
 * person may add or rename one. One total would hide which of them grew, so every outline has
 * a recorded origin and each origin is counted on its own. The target is never lowered by the
 * attempts expected later.
 *
 * An origin is what a step recorded, never what an id looks like: an authored quiz whose id
 * ends in the engine's `-attempt` stays authored and is named in `suffixCollisions`. An outline
 * no step recorded is counted as added by `unknown`, so a missed record shows.
 *
 * A record for the reviewer and the prompt experiments: never a gate, and the shared maximum
 * of the lesson budget is read nowhere here. Ids, references and numbers only.
 */
import { ATTEMPT_OUTLINE_SUFFIX } from '@/lib/server/teaching-package/attempt-quizzes';
import { normalizeDigits } from '@/lib/server/teaching-package/learner-first-source';
import type { QuizBinding } from '@/lib/server/teaching-package/math-planner-assessment';
import { shortDigest } from '@/lib/server/teaching-package/math-planner-items';
import { untestedSkillsOf } from '@/lib/server/teaching-package/math-planner-priority';
import { canonicalJson } from '@/lib/server/tutor/canonical-json';
import type { SceneOutline } from '@/lib/types/generation';

/** The approved target for authored outlines. A lesson may exceed it for protected content. */
export const AUTHORED_OUTLINE_TARGET = { min: 15, max: 20 } as const;

// ── Where each outline came from ─────────────────────────────────────────────────────

/** Which step put an outline in the plan after the Planner answered. */
export type InsertionSource = 'attempt' | 'coverage_repair' | 'refinement' | 'person' | 'unknown';

export interface PlanOrigins {
  /** The ids of the Planner's own answer, in its order, a repeated id kept every time. */
  planned: readonly string[];
  /** Outlines added later, by id. An entry here wins over the same id in `planned`. */
  inserted: Readonly<Record<string, InsertionSource>>;
  /** Planned outlines whose id was changed later: current id → id in `planned`. */
  renamed?: Readonly<Record<string, string>>;
}

type Origin = { planned: string } | { source: InsertionSource };

function originOf(id: string, origins: PlanOrigins): Origin {
  if (Object.hasOwn(origins.inserted, id)) return { source: origins.inserted[id]! };
  if (origins.renamed && Object.hasOwn(origins.renamed, id)) {
    return { planned: origins.renamed[id]! };
  }
  return origins.planned.includes(id) ? { planned: id } : { source: 'unknown' };
}

/** Whether the engine placed this outline as a practice attempt. The id's ending proves nothing. */
export function isEngineAttempt(id: string, origins: PlanOrigins): boolean {
  const origin = originOf(id, origins);
  return 'source' in origin && origin.source === 'attempt';
}

/** An outline without its id and place: equal on both sides of a rename. */
function contentOf(outline: SceneOutline): string {
  const { id: _id, order: _order, ...content } = outline;
  return canonicalJson(content);
}

/**
 * The origins after one step changed the plan. An outline that is new in `after` belongs to
 * `source`. One whose content moved to another id, whole and to one place only, keeps its
 * origin: that is a rename, also when it takes over an id another outline had. Anything less
 * certain counts as one removed and one added. An outline edited under its own id keeps its
 * origin.
 */
export function trackInsertions(
  before: readonly SceneOutline[],
  after: readonly SceneOutline[],
  source: InsertionSource,
  origins: PlanOrigins,
): PlanOrigins {
  const had = new Map(before.map((outline) => [outline.id, contentOf(outline)]));
  const has = new Map(after.map((outline) => [outline.id, contentOf(outline)]));
  const changedIn = (from: Map<string, string>, other: Map<string, string>) => {
    const ids = new Map<string, string[]>();
    for (const [id, content] of from) {
      if (other.get(id) !== content) ids.set(content, [...(ids.get(content) ?? []), id]);
    }
    return ids;
  };
  const left = changedIn(had, has);
  const movedFrom = new Map<string, string>();
  for (const [content, arrived] of changedIn(has, had)) {
    const departed = left.get(content) ?? [];
    if (arrived.length === 1 && departed.length === 1) movedFrom.set(arrived[0]!, departed[0]!);
  }
  const movedAway = new Set(movedFrom.values());

  const inserted = new Map(Object.entries(origins.inserted));
  const renamed = new Map(Object.entries(origins.renamed ?? {}));
  const next = new Map<string, Origin>();
  for (const id of has.keys()) {
    const previous = movedFrom.get(id) ?? (had.has(id) && !movedAway.has(id) ? id : undefined);
    next.set(id, previous === undefined ? { source } : originOf(previous, origins));
  }
  // An id that left the plan is forgotten, so the step that brings it back owns it.
  for (const id of [...had.keys(), ...has.keys()]) {
    inserted.delete(id);
    renamed.delete(id);
  }
  for (const [id, origin] of next) {
    if ('source' in origin) inserted.set(id, origin.source);
    else if (origin.planned !== id) renamed.set(id, origin.planned);
  }
  return {
    planned: origins.planned,
    inserted: Object.fromEntries(inserted),
    ...(renamed.size > 0 ? { renamed: Object.fromEntries(renamed) } : {}),
  };
}

// ── The plan ─────────────────────────────────────────────────────────────────────────

export interface MathPlannerPlanCounts {
  /** What the Planner's own answer held, a repeated id counted every time. */
  parsed: number;
  /** The distinct ids of that answer. */
  accepted: number;
  /** Ids the answer gave to more than one outline. */
  repeatedIds: string[];
  /** The plan without the engine's attempts: what is left of the answer plus what was added. */
  authored: number;
  /** Outlines a repair, a refinement or a person added after the answer was read. */
  addedAfterPlanning: number;
  /** The same outlines by the step that added them. */
  added: Record<Exclude<InsertionSource, 'attempt'>, number>;
  /** Planned outlines under another id now. Neither added nor removed. */
  renamedAfterPlanning: number;
  /** Outlines of the answer the final plan no longer has. */
  removedAfterPlanning: number;
  /** The engine's own practice attempts. */
  insertedAttempts: number;
  /** Outlines that only look like an engine attempt. They are authored. */
  suffixCollisions: string[];
  /** Ids more than one outline of this plan has. */
  duplicateIds: string[];
  /** Objectives with no planned quiz. */
  missingAssessments: string[];
  target: { min: number; max: number };
  advisory: 'below' | 'within' | 'above';
  /** What the counts were read from, so a resume goes on from it. */
  origins: PlanOrigins;
}

type Objectives = readonly { ref: string; assessmentPosition: number }[];

const repeatsIn = (ids: readonly string[]) => [
  ...new Set(ids.filter((id, index) => ids.indexOf(id) !== index)),
];

/** The authored quiz of an objective. An engine attempt never stands in for it. */
const quizAt = (outlines: readonly SceneOutline[], position: number, origins: PlanOrigins) =>
  outlines.find(
    (outline) =>
      outline.type === 'quiz' &&
      outline.teachingStage?.flowIndex === position &&
      !isEngineAttempt(outline.id, origins),
  );

/** Counted on any state of the plan: with the attempts inserted or before them. */
export function planCounts(
  outlines: readonly SceneOutline[],
  origins: PlanOrigins,
  objectives: Objectives,
): MathPlannerPlanCounts {
  const accepted = new Set(origins.planned);
  const kept = new Set<string>();
  const added = { coverage_repair: 0, refinement: 0, person: 0, unknown: 0 };
  let attempts = 0;
  let renamedAfterPlanning = 0;
  for (const { id } of outlines) {
    const origin = originOf(id, origins);
    if ('planned' in origin) {
      kept.add(origin.planned);
      if (origin.planned !== id) renamedAfterPlanning += 1;
    } else if (origin.source === 'attempt') attempts += 1;
    else added[origin.source] += 1;
  }
  const authored = outlines.length - attempts;
  const { min, max } = AUTHORED_OUTLINE_TARGET;
  return {
    parsed: origins.planned.length,
    accepted: accepted.size,
    repeatedIds: repeatsIn(origins.planned),
    authored,
    addedAfterPlanning: Object.values(added).reduce((sum, count) => sum + count, 0),
    added,
    renamedAfterPlanning,
    removedAfterPlanning: [...accepted].filter((id) => !kept.has(id)).length,
    insertedAttempts: attempts,
    suffixCollisions: outlines
      .filter(({ id }) => id.endsWith(ATTEMPT_OUTLINE_SUFFIX) && !isEngineAttempt(id, origins))
      .map(({ id }) => id),
    duplicateIds: repeatsIn(outlines.map(({ id }) => id)),
    missingAssessments: objectives
      .filter(({ assessmentPosition }) => !quizAt(outlines, assessmentPosition, origins))
      .map(({ ref }) => ref),
    target: { min, max },
    advisory: authored < min ? 'below' : authored > max ? 'above' : 'within',
    origins,
  };
}

// ── The independent check ────────────────────────────────────────────────────────────

/**
 * What the independent mathematics check read of one question: its text, its options, its key
 * and its explanation. A quiz Scene keeps one for each question that passed it
 * (`auditedQuestions`), taken from the questions as they are stored, so a later edit shows.
 */
export function auditedQuestionDigest(question: unknown): string {
  const read = (question ?? {}) as Partial<
    Record<'question' | 'options' | 'answer' | 'analysis', unknown>
  >;
  // As the store gives it back: a field that is undefined is not there.
  const stored = JSON.stringify([
    read.question ?? null,
    read.options ?? null,
    read.answer ?? null,
    read.analysis ?? null,
  ]);
  // The run puts a quiz in the digits of its book after the check read it: no other question.
  return shortDigest(JSON.parse(normalizeDigits(stored, 'western')));
}

/**
 * Whether the check read this very question. `null` when the Scene does not say what it read:
 * a lesson written before the digests were kept.
 */
export const wasAudited = (question: unknown, audited: unknown): boolean | null =>
  Array.isArray(audited) ? audited.includes(auditedQuestionDigest(question)) : null;

// ── The delivery ─────────────────────────────────────────────────────────────────────

/**
 * - `delivered`: every bound item is asked, once, in order, well keyed, and nothing else.
 * - `reordered`: the same, in another order than the quiz was bound in.
 * - `shortened`: a bound item is not asked.
 * - `excess`: every bound item is asked, beside a question that is none of them.
 * - `substituted`: a bound item is not asked and another question is.
 * - `dropped`: the quiz is planned and bound, and the lesson has no question of it.
 * - `unbound`: the planned quiz is bound to no item, so nothing shows what it asks.
 * - `missing`: the plan has no quiz for the objective.
 */
export type AssessmentDeliveryStatus =
  | 'delivered'
  | 'reordered'
  | 'shortened'
  | 'substituted'
  | 'excess'
  | 'dropped'
  | 'unbound'
  | 'missing';

export interface AssessmentDelivery {
  objectiveRef: string;
  outlineId: string | null;
  /** Bound items. */
  planned: number;
  /** Bound items a final question really asks. */
  delivered: number;
  /** Questions of the delivered quiz, whatever they ask. */
  questions: number;
  /** References of the bound items no final question asks. */
  missing: string[];
  status: AssessmentDeliveryStatus;
  /** How many of the delivered ones nobody proved. Absent when all are proved. */
  unproved?: number;
  /** The skills whose bound application no final question asks. Absent when none is lost. */
  untestedSkillUnitIds?: string[];
}

/** What the final text of a quiz asks: bound references, and questions that are none of them. */
export type DeliveredIdentity = {
  refs: readonly string[];
  unmatched: number;
  /** How many of `refs` are asked in words nobody proved: delivered, for a person to read. */
  unproved?: number;
};

export interface MathPlannerDeliveredCounts {
  scenes: number;
  /** Delivered Scenes of authored outlines, quizzes included. */
  authored: number;
  attempts: number;
  assessments: AssessmentDelivery[];
  /** Quizzes with a question code could not tie to its own book item. A person reads these. */
  identityToReview: string[];
}

export interface MathPlannerCounts extends MathPlannerPlanCounts {
  delivered?: MathPlannerDeliveredCounts;
}

export interface DeliveredCountsInput {
  outlines: readonly SceneOutline[];
  scenes: readonly { outlineId?: string | null; content?: unknown }[];
  origins: PlanOrigins;
  objectives: Objectives;
  bindingOf: (outlineId: string) => Pick<QuizBinding, 'items'> | undefined;
  /** Read from the final questions, never from the plan (`deliveredIdentityOf`). */
  identityOf: (outlineId: string, questions: readonly unknown[]) => DeliveredIdentity;
  /** Quizzes a check of this run already left for a person. */
  identityToReview?: Iterable<string>;
}

const questionsOf = (content: unknown): readonly unknown[] => {
  const questions = (content as { questions?: unknown } | null | undefined)?.questions;
  return Array.isArray(questions) ? questions : [];
};

/** Per objective: what its quiz was bound to and what the lesson really asks. */
export function assessmentDelivery(
  input: Omit<DeliveredCountsInput, 'identityToReview'>,
): AssessmentDelivery[] {
  const sceneOf = new Map(input.scenes.map((scene) => [scene.outlineId ?? '', scene]));
  return input.objectives.map(({ ref, assessmentPosition }) => {
    const quiz = quizAt(input.outlines, assessmentPosition, input.origins);
    const items = (quiz && input.bindingOf(quiz.id)?.items) ?? [];
    const bound = [...new Set(items.map((item) => item.ref))];
    const questions = quiz ? questionsOf(sceneOf.get(quiz.id)?.content) : [];
    const identity =
      quiz && bound.length > 0 && questions.length > 0
        ? input.identityOf(quiz.id, questions)
        : { refs: [], unmatched: 0 };
    const missing = bound.filter((item) => !identity.refs.includes(item));
    const found = bound.length - missing.length;
    // Counted from the questions too, so one item asked twice is one item and one extra.
    const extra = Math.max(identity.unmatched, questions.length - found);
    const status = (): AssessmentDeliveryStatus => {
      if (!quiz) return 'missing';
      if (bound.length === 0) return 'unbound';
      if (questions.length === 0) return 'dropped';
      if (missing.length > 0) return extra > 0 ? 'substituted' : 'shortened';
      if (extra > 0) return 'excess';
      return bound.every((item, index) => item === identity.refs[index])
        ? 'delivered'
        : 'reordered';
    };
    const lost = untestedSkillsOf(
      items.filter((item) => identity.refs.includes(item.ref)),
      items.filter(({ priority }) => priority === 1),
    );
    return {
      objectiveRef: ref,
      outlineId: quiz?.id ?? null,
      planned: bound.length,
      delivered: found,
      questions: questions.length,
      missing,
      status: status(),
      ...(identity.unproved ? { unproved: identity.unproved } : {}),
      ...(lost.length > 0 ? { untestedSkillUnitIds: lost } : {}),
    };
  });
}

/**
 * What the lesson really carries. A dropped quiz stays in the authored count of the plan and
 * is named here. Counted at the end of each run. A Scene written again alone does not change
 * this record: whether the lesson may be accepted is read from the live Scenes instead
 * (`plannerDefects`), never from a count.
 */
export function deliveredCounts(input: DeliveredCountsInput): MathPlannerDeliveredCounts {
  const planned = new Set(input.outlines.map(({ id }) => id));
  const delivered = input.scenes.flatMap(({ outlineId }) =>
    outlineId && planned.has(outlineId) ? [outlineId] : [],
  );
  const attempts = delivered.filter((id) => isEngineAttempt(id, input.origins)).length;
  const assessments = assessmentDelivery(input);
  return {
    scenes: input.scenes.length,
    authored: delivered.length - attempts,
    attempts,
    assessments,
    identityToReview: [
      ...new Set([
        ...(input.identityToReview ?? []),
        ...assessments.flatMap(({ outlineId, status }) =>
          outlineId && (status === 'substituted' || status === 'excess') ? [outlineId] : [],
        ),
      ]),
    ],
  };
}

export interface UnresolvedGate {
  outlineId: string;
  quizId: string;
  reason: 'not_in_plan' | 'not_delivered' | 'not_before';
}

/**
 * Every episode that waits for a quiz the learner will not get. `deliveredQuizIds` names the
 * quizzes delivered whole: a Scene alone is no delivery. It is null before the Scenes exist:
 * only the plan is checked then. `isBefore` says which quizzes play before the episode.
 */
export function unresolvedGates(
  outlines: readonly SceneOutline[],
  deliveredQuizIds: Iterable<string> | null,
  isBefore: (quizId: string, outlineId: string) => boolean = () => true,
): UnresolvedGate[] {
  const quizzes = new Set(outlines.filter(({ type }) => type === 'quiz').map(({ id }) => id));
  const delivered = deliveredQuizIds && new Set(deliveredQuizIds);
  return outlines.flatMap((outline) =>
    (outline.prerequisiteQuizOutlineIds ?? []).flatMap((quizId): UnresolvedGate[] =>
      !quizzes.has(quizId)
        ? [{ outlineId: outline.id, quizId, reason: 'not_in_plan' }]
        : delivered && !delivered.has(quizId)
          ? [{ outlineId: outline.id, quizId, reason: 'not_delivered' }]
          : isBefore(quizId, outline.id)
            ? []
            : [{ outlineId: outline.id, quizId, reason: 'not_before' }],
    ),
  );
}
