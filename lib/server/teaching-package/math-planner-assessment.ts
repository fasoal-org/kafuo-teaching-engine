/**
 * The private binding between a planned quiz of the mathematics Planner V3 and the exact
 * items it chose from its objective's pool (`math-planner-pools.ts`).
 *
 * A reference is resolved once, right after the plan is read, and is taken out of the outline
 * there, so no reference and no answer reaches a learner text, a later prompt or a log.
 * Everything downstream (the writer's evidence, the key check, a resume, a regeneration, the
 * review) reads the binding by quiz id, never the unit the quiz cites: two items of one unit
 * are two different items.
 *
 * Item identity, the accepted purposes and a digest of the evidence are retained. The answer
 * is read again from the attempt's teacher guide each time it is needed
 * (`math-planner-evidence.ts`).
 */
import type { OutlineDiagnostic } from '@openmaic/generation';

import {
  ATTEMPT_OUTLINE_SUFFIX,
  isAttemptOutline,
} from '@/lib/server/teaching-package/attempt-quizzes';
import {
  isEngineAttempt,
  type PlanOrigins,
} from '@/lib/server/teaching-package/math-planner-counts';
import { isSealed, sealed } from '@/lib/server/teaching-package/math-planner-evidence';
import {
  holdsReference,
  issuedReferencesOf,
} from '@/lib/server/teaching-package/math-planner-privacy';
import {
  ASSESSMENT_BINDING_INVALID,
  bareText,
  westernDigits as western,
} from '@/lib/server/teaching-package/math-planner-items';
import type {
  AssessmentPools,
  AuthorizedAssessment,
  BoundAssessment,
  ObjectivePool,
} from '@/lib/server/teaching-package/math-planner-pools';
import {
  passesOverApplication,
  untestedSkillsOf,
} from '@/lib/server/teaching-package/math-planner-priority';
import { isTeachingScene, teachingRoleOf } from '@/lib/server/teaching-package/teaching-scene';
import { canonicalJson } from '@/lib/server/tutor/canonical-json';
import type { SceneOutline } from '@/lib/types/generation';

export * from '@/lib/server/teaching-package/math-planner-pools';

// ── The binding ──────────────────────────────────────────────────────────────────────

export interface QuizBinding {
  outlineId: string;
  objectiveRef: string;
  assessmentPosition: number;
  items: BoundAssessment[];
  /** The accepted purpose of each item, in order: what the outline's key points must still say. */
  points: string[];
  /** Required facts the plan left out. The server added them last, before anything was written. */
  addedRequired?: number;
  /** A digest of the whole binding as it was accepted (`sealed`). */
  seal?: string;
}

export type QuizBindingProblem =
  | 'no_reference'
  | 'malformed_reference'
  | 'unknown_reference'
  | 'other_objective'
  | 'repeated_reference'
  | 'fallback_not_alone'
  /** A lower record of a skill whose own unsolved application was offered and not chosen. */
  | 'lower_priority_chosen'
  /** The plan's own citations, count or types are not those of the items it chose. */
  | 'wrong_citation'
  | 'wrong_count'
  | 'wrong_question_types'
  | 'second_quiz_of_objective'
  | 'reserved_id'
  | 'repeated_id'
  | 'changed_after_binding'
  /** The lesson's source, answers or owners are not those the quiz was bound with. */
  | 'stale_evidence'
  | 'missing_assessment'
  | 'skill_not_taught'
  | 'solved_in_lesson'
  | 'stray_reference';

export { ASSESSMENT_BINDING_INVALID };

/**
 * What an objective was offered: the whole authorized record, so the correction editor, which
 * has no lesson, chooses by the rules of the resume. Its words are the book's own question
 * and never its answer.
 */
export interface OfferedAssessment extends AuthorizedAssessment {
  objectiveRef: string;
  assessmentPosition: number;
}

/**
 * What an attempt retains: ids, labels, digests, codes, accepted purposes, and the names and
 * printed words of the book's questions. Never an answer.
 */
export interface AssessmentBindingRecord {
  /** Every objective of the lesson, one that is offered nothing included. */
  objectives?: Array<Pick<ObjectivePool, 'objectiveRef' | 'assessmentPosition'>>;
  unitOrder?: AssessmentPools['unitOrder'];
  groupedUnitIds?: AssessmentPools['groupedUnitIds'];
  exampleUnitIds?: AssessmentPools['exampleUnitIds'];
  bindings: QuizBinding[];
  rejected: Array<{ outlineId: string; problems: QuizBindingProblem[]; objectiveRef?: string }>;
  /** The examples whose offered applications a bound quiz leaves out. */
  untestedSkills: Array<{ objectiveRef: string; skillUnitIds: string[] }>;
  /** Every id of the Planner's answer, in its order, repeats kept. */
  planned: string[];
  offered: OfferedAssessment[];
  /** Quizzes that chose no application although one was offered. */
  applicationNotChosen: string[];
}

export interface QuizBindingIssue {
  /** The objective itself for `missing_assessment`, whose index is -1. */
  outlineId: string;
  outlineIndex: number;
  problems: QuizBindingProblem[];
}

const REFERENCE = /^\s*\[([^\]]*)\]\s*/u;
/**
 * Whether a quiz of a plan taken up again names items at all: it is then a choice, right or
 * wrong. A purpose may open with a bracket of its own («[0, 5] …»), which names nothing.
 */
const namesItems = (outline: SceneOutline, issued: readonly string[]) =>
  (outline.keyPoints ?? []).some((point) => {
    const token = REFERENCE.exec(point)?.[1];
    return token !== undefined && holdsReference(token, issued);
  });
const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');
const sameInOrder = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((entry, index) => entry === b[index]);
const citedBy = (outline: SceneOutline) => (outline.sourceContentUnitIds ?? []).map(String);
const unitsOf = (items: readonly Pick<BoundAssessment, 'unitIds'>[]) => [
  ...new Set(items.flatMap((item) => item.unitIds)),
];
const isSingleChoice = (types: unknown) =>
  Array.isArray(types) && types.length === 1 && types[0] === 'single';

/** What a quiz retains of an authorized record. */
const toBound = ({
  ref,
  priority,
  use,
  unitIds,
  identity,
  part,
  skillUnitId,
  skillUnitIds,
  figureIds,
  evidence,
}: AuthorizedAssessment): BoundAssessment => ({
  ref,
  priority,
  use,
  unitIds,
  identity,
  ...(part !== undefined ? { part } : {}),
  ...(skillUnitId !== undefined ? { skillUnitId } : {}),
  ...(skillUnitIds ? { skillUnitIds } : {}),
  ...(figureIds?.length ? { figureIds } : {}),
  evidence,
});
/** An entry without its reference, whose number counts what was offered before it. */
const entryOf = ({ ref: _ref, ...entry }: BoundAssessment) => canonicalJson(entry);
/** Whether a bound item is this record, in every field it was authorized with. */
export const isBoundTo = (item: BoundAssessment, record: AuthorizedAssessment) =>
  entryOf(toBound(record)) === entryOf(item);
/** Every text an outline carries, beside its own id and the units it cites. */
const wordsOf = (value: unknown): string[] =>
  typeof value === 'string'
    ? [value]
    : value !== null && typeof value === 'object'
      ? Object.values(value).flatMap(wordsOf)
      : [];
const saidBy = (outline: SceneOutline) =>
  wordsOf({ ...outline, id: undefined, sourceContentUnitIds: undefined });

/** Whether a quiz is still, in every field the binding decides, the one that was accepted. */
const isAsBound = (outline: SceneOutline, binding: QuizBinding) =>
  sameInOrder(outline.keyPoints ?? [], binding.points ?? []) &&
  same(citedBy(outline), unitsOf(binding.items)) &&
  outline.quizConfig?.questionCount === binding.items.length &&
  isSingleChoice(outline.quizConfig.questionTypes) &&
  (outline.teachingStage === undefined ||
    outline.teachingStage.flowIndex === binding.assessmentPosition);

/** Roles that open, sum up or ask for a skill, and teach none. */
const TEACHES_NOTHING: ReadonlySet<string | undefined> = new Set([
  undefined,
  'orientation',
  'summary',
  'check_understanding',
]);

/**
 * Whether the lesson teaches every skill of the quiz before it. A citation alone is no proof:
 * the unit is cited by an earlier Scene that teaches, in a role that does. An example is
 * taught by solving it, and a check is recalled only after an episode solved it; what is no
 * example (a rule, a passage that prints its own check) by the episode that explains it. A
 * plan whose positions are not assigned yet cannot be judged.
 */
function teachesBefore(
  outlines: readonly SceneOutline[],
  binding: QuizBinding,
  isExample: (unitId: string, item: BoundAssessment) => boolean,
): boolean {
  if (outlines.every((outline) => outline.teachingStage === undefined)) return true;
  const teaching = outlines.filter(
    (outline) =>
      isTeachingScene(outline) &&
      !TEACHES_NOTHING.has(teachingRoleOf(outline)) &&
      (outline.teachingStage?.flowIndex ?? Infinity) < binding.assessmentPosition,
  );
  const explained = new Set(teaching.flatMap(citedBy));
  const solved = new Set(
    teaching.filter((outline) => teachingRoleOf(outline) === 'worked_example').flatMap(citedBy),
  );
  return binding.items.every((item) => {
    const { use, skillUnitId, unitIds } = item;
    const needs = item.skillUnitIds ?? (skillUnitId === undefined ? [] : [skillUnitId]);
    if (needs.length === 0) return unitIds.some((id) => explained.has(id));
    return (
      needs.every((id) =>
        (use !== 'printed_fact' && isExample(id, item) ? solved : explained).has(id),
      ) &&
      (use !== 'recall' || unitIds.every((id) => solved.has(id)))
    );
  });
}

/** What a plan's quizzes are judged by. */
interface BindingView {
  bindings: ReadonlyMap<string, QuizBinding>;
  rejected: ReadonlyMap<string, { problems: QuizBindingProblem[]; objectiveRef?: string }>;
  objectives: ReadonlyMap<string, number>;
  offered: readonly OfferedAssessment[];
  /** Every reference the lesson's Planner was given. */
  issued: readonly string[];
  isPlannedQuiz: (outline: SceneOutline) => boolean;
  isExample: (unitId: string, item: BoundAssessment) => boolean;
  solvedInLesson: (outlines: readonly SceneOutline[], binding: QuizBinding) => boolean;
}

function issuesOf(outlines: readonly SceneOutline[], view: BindingView): QuizBindingIssue[] {
  const held = new Set<string>();
  const seen = new Set<string>();
  const issues = outlines.flatMap((outline, outlineIndex): QuizBindingIssue[] => {
    const problems = new Set<QuizBindingProblem>();
    const { id } = outline;
    if (seen.has(id)) problems.add('repeated_id');
    seen.add(id);
    const refused = view.rejected.get(id);
    const binding = view.bindings.get(id);
    const quiz = view.isPlannedQuiz(outline);
    let objectiveRef = binding?.objectiveRef ?? refused?.objectiveRef;
    if (refused) refused.problems.forEach((problem) => problems.add(problem));
    else if (quiz && !binding) problems.add('no_reference');
    else if (quiz && binding) {
      if (!isAsBound(outline, binding)) problems.add('changed_after_binding');
      if (!teachesBefore(outlines, binding, view.isExample)) problems.add('skill_not_taught');
      if (view.solvedInLesson(outlines, binding)) problems.add('solved_in_lesson');
    }
    // Its id and its citations too: both are stored, logged and sent with later requests.
    if (holdsReference(outline, view.issued)) problems.add('stray_reference');
    if (quiz) {
      objectiveRef ??= [...view.objectives].find(
        ([, position]) => position === outline.teachingStage?.flowIndex,
      )?.[0];
      if (objectiveRef !== undefined && held.has(objectiveRef) && !refused)
        problems.add('second_quiz_of_objective');
      if (objectiveRef !== undefined) held.add(objectiveRef);
    }
    return problems.size > 0 ? [{ outlineId: id, outlineIndex, problems: [...problems] }] : [];
  });
  const missing = [...view.objectives.keys()].filter((ref) => !held.has(ref));
  return [
    ...issues,
    ...missing.map((ref) => ({
      outlineId: ref,
      outlineIndex: -1,
      problems: ['missing_assessment' as const],
    })),
  ];
}

/** What a person reads of each issue, with the values that settle it. */
function diagnosticsOf(outlines: readonly SceneOutline[], view: BindingView): OutlineDiagnostic[] {
  const offeredTo = (refs: readonly string[]) =>
    view.offered
      .filter((entry) => refs.includes(entry.objectiveRef))
      .map(({ ref, task }) => `[${ref}] ${task}`);
  const bound = new Set([...view.bindings.values()].map((entry) => entry.objectiveRef));
  return issuesOf(outlines, view).map(({ outlineId, outlineIndex, problems }) => {
    const outline = outlines[outlineIndex];
    if (!outline) {
      const position = view.objectives.get(outlineId);
      const allowedValues = offeredTo([outlineId]);
      return {
        code: ASSESSMENT_BINDING_INVALID,
        disposition: 'admin_correctable' as const,
        field: 'keyPoints',
        ...(position !== undefined ? { flowIndex: position } : {}),
        ...(allowedValues.length > 0 ? { allowedValues } : {}),
        message: `objective ${outlineId} has no quiz of its own: ${problems.join(', ')}`,
      };
    }
    const binding = view.bindings.get(outline.id);
    const objectiveRef =
      binding?.objectiveRef ??
      view.rejected.get(outline.id)?.objectiveRef ??
      [...view.objectives].find(
        ([, position]) => position === outline.teachingStage?.flowIndex,
      )?.[0];
    // Its accepted points settle a quiz whose points were changed. Anything else is settled
    // by choosing again from what its objective is offered.
    const restores =
      binding !== undefined &&
      problems.every((problem) => problem === 'changed_after_binding') &&
      !sameInOrder(outline.keyPoints ?? [], binding.points ?? []);
    // Its own flow position is not a choice of items: naming them again would change nothing.
    const misplaced =
      binding !== undefined &&
      problems.every((problem) => problem === 'changed_after_binding') &&
      isAsBound({ ...outline, teachingStage: undefined }, binding);
    const allowedValues = !view.isPlannedQuiz(outline)
      ? []
      : misplaced
        ? [binding.assessmentPosition]
        : restores
          ? binding.points
          : offeredTo(
              objectiveRef !== undefined
                ? [objectiveRef]
                : [...view.objectives.keys()].filter((ref) => !bound.has(ref)),
            );
    return {
      code: ASSESSMENT_BINDING_INVALID,
      disposition: 'admin_correctable' as const,
      outlineId,
      outlineIndex,
      field: misplaced ? 'teachingStage' : 'keyPoints',
      ...(allowedValues.length > 0 ? { allowedValues } : {}),
      message:
        outline.type === 'quiz'
          ? `outline #${outlineIndex + 1} is not tied to authorized assessment evidence: ${problems.join(', ')}`
          : `outline #${outlineIndex + 1} cannot be read beside the lesson's quizzes: ${problems.join(', ')}`,
    };
  });
}

/** The pools of the attempt as its record names them. */
function poolsOf(record: AssessmentBindingRecord): AssessmentPools {
  const objectives = new Map<string, ObjectivePool>();
  for (const { objectiveRef, assessmentPosition } of [
    ...(record.objectives ?? []),
    ...record.offered,
    ...record.bindings,
  ])
    if (!objectives.has(objectiveRef))
      objectives.set(objectiveRef, { objectiveRef, assessmentPosition, records: [] });
  for (const { objectiveRef, assessmentPosition: _position, ...entry } of record.offered)
    objectives.get(objectiveRef)!.records.push(entry);
  return {
    objectives: [...objectives.values()],
    withheld: [],
    unitOrder: record.unitOrder ?? [],
    groupedUnitIds: record.groupedUnitIds ?? [],
    ...(record.exampleUnitIds ? { exampleUnitIds: record.exampleUnitIds } : {}),
  };
}

/**
 * The assessments of an attempt from its retained record alone, for a reader that holds no
 * lesson to build the pools from. By every rule of the resume, so nothing passes here that is
 * refused there.
 */
export function retainedAssessments(
  record: AssessmentBindingRecord,
  /** Who wrote each outline. Without it no quiz is known to be the engine's own attempt. */
  origins?: PlanOrigins,
): MathPlannerAssessments {
  return createMathPlannerAssessments(poolsOf(record), record, {
    isAttempt: (outlineId) => origins !== undefined && isEngineAttempt(outlineId, origins),
  });
}

/** What the correction editor reads: the edited plan, taken up as the resume will. */
export function retainedBindingIssues(
  record: AssessmentBindingRecord,
  outlines: readonly SceneOutline[],
  origins?: PlanOrigins,
): OutlineDiagnostic[] {
  const resumed = retainedAssessments(record, origins);
  return resumed.diagnostics(resumed.resume(outlines));
}

export interface MathPlannerAssessments {
  /** Read a new plan: judge it as written, then resolve and remove its references. */
  bind(outlines: readonly SceneOutline[]): SceneOutline[];
  /**
   * Take up a plan that was retained or corrected. A quiz that names items is bound again by
   * every rule of a choice; every other quiz keeps the binding it was retained with.
   */
  resume(outlines: readonly SceneOutline[]): SceneOutline[];
  /** After a step of the ENGINE only: each bound quiz as it was accepted. */
  reapply(outlines: readonly SceneOutline[]): SceneOutline[];
  /** The flow position of the objective a quiz's references belong to. */
  positionOf(outlineId: string): number | undefined;
  bindingOf(outlineId: string): QuizBinding | undefined;
  /** Why the plan cannot be written from its bindings. Empty when it can. */
  problemsOf(outlines: readonly SceneOutline[]): QuizBindingIssue[];
  diagnostics(outlines: readonly SceneOutline[]): OutlineDiagnostic[];
  /** Per bound objective, the examples whose offered applications its quiz leaves out. */
  untestedSkills(): AssessmentBindingRecord['untestedSkills'];
  /** Every authored outline id of the last plan read. */
  readonly plannedIds: ReadonlySet<string>;
  record(): AssessmentBindingRecord;
}

export function createMathPlannerAssessments(
  pools: AssessmentPools,
  /** The bindings an earlier run of the same lesson retained. */
  restored?: AssessmentBindingRecord | null,
  options: {
    /**
     * Whether the engine recorded this outline as its own practice attempt. Absent, the end
     * of the id is read, which any outline can have: pass the recorded origins.
     */
    isAttempt?: (outlineId: string) => boolean;
  } = {},
): MathPlannerAssessments {
  const isPlannedQuiz = (outline: SceneOutline) =>
    outline.type === 'quiz' && !(options.isAttempt?.(outline.id) ?? isAttemptOutline(outline));
  const poolOf = new Map(pools.objectives.map((pool) => [pool.objectiveRef, pool]));
  const byRef = new Map(
    pools.objectives.flatMap((pool) =>
      pool.records.map((record) => [record.ref, { pool, record }] as const),
    ),
  );
  const order = new Map(pools.unitOrder.map((id, index) => [id, index]));
  const grouped = new Set(pools.groupedUnitIds);
  const offered = pools.objectives.flatMap((pool) =>
    pool.records.map(
      (record): OfferedAssessment => ({
        ...record,
        objectiveRef: pool.objectiveRef,
        assessmentPosition: pool.assessmentPosition,
      }),
    ),
  );
  // Those of an earlier run too: its numbers may name other items by now.
  const issued = [
    ...new Set([...issuedReferencesOf({ offered }), ...issuedReferencesOf(restored)]),
  ];

  let bindings = new Map<string, QuizBinding>();
  let rejected = new Map<string, { problems: QuizBindingProblem[]; objectiveRef?: string }>();
  let positions = new Map<string, number>();
  let applicationNotChosen = new Set(restored?.applicationNotChosen ?? []);
  let planned = [...(restored?.planned ?? [])];

  /**
   * Why a retained binding is not believed, or null when the lesson still proves all of it:
   * the binding as it was sealed, each item with every field it was authorized with, every
   * fact the objective owes, and the approved order of what is offered now. An item a group
   * solves since, or whose owner changed, is in no pool any more.
   */
  const refusalOf = (
    entry: QuizBinding,
    pool: ObjectivePool | undefined,
    kept: readonly AuthorizedAssessment[],
  ): QuizBindingProblem | null => {
    if (
      !pool ||
      !isSealed(entry) ||
      bindings.has(entry.outlineId) ||
      entry.assessmentPosition !== pool.assessmentPosition ||
      kept.length === 0 ||
      kept.length !== entry.items.length ||
      new Set(kept).size !== kept.length ||
      entry.points?.length !== kept.length ||
      pool.records.some((record) => record.required && !kept.includes(record))
    )
      return 'stale_evidence';
    return passesOverApplication(kept, pool) ? 'lower_priority_chosen' : null;
  };
  for (const entry of restored?.rejected ?? [])
    rejected.set(entry.outlineId, {
      problems: entry.problems,
      ...(entry.objectiveRef !== undefined ? { objectiveRef: entry.objectiveRef } : {}),
    });
  for (const entry of restored?.bindings ?? []) {
    const pool = poolOf.get(entry.objectiveRef);
    const kept = entry.items.flatMap(
      (item) => pool?.records.find((record) => isBoundTo(item, record)) ?? [],
    );
    positions.set(entry.outlineId, pool?.assessmentPosition ?? entry.assessmentPosition);
    const refusal = refusalOf(entry, pool, kept);
    if (refusal) {
      // Two bindings of one quiz: neither is known to be the accepted one.
      bindings.delete(entry.outlineId);
      rejected.set(entry.outlineId, { problems: [refusal], objectiveRef: entry.objectiveRef });
    } else bindings.set(entry.outlineId, sealed({ ...entry, items: kept.map(toBound) }));
  }

  /** The quiz as its binding states it: its points, citations, count and types. */
  const asBound = (outline: SceneOutline, binding: QuizBinding): SceneOutline => ({
    ...outline,
    keyPoints: [...binding.points],
    sourceContentUnitIds: unitsOf(binding.items).sort(
      (a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0),
    ),
    quizConfig: {
      ...(outline.quizConfig ?? { difficulty: 'medium' }),
      questionCount: binding.items.length,
      questionTypes: ['single'],
    },
  });

  /** What the plan itself wrote beside its references, before the server fills anything. */
  const rawProblems = (
    outline: SceneOutline,
    pool: ObjectivePool,
    chosen: readonly AuthorizedAssessment[],
  ): QuizBindingProblem[] => {
    const cited = new Set(citedBy(outline));
    const needed = unitsOf(chosen);
    const owed = unitsOf(pool.records.filter((record) => record.required));
    const concept = chosen.some((record) => record.identity.kind === 'concept');
    return [
      ...((concept ? needed.some((id) => cited.has(id)) : needed.every((id) => cited.has(id))) &&
      [...cited].every((id) => needed.includes(id) || owed.includes(id))
        ? []
        : ['wrong_citation' as const]),
      ...(outline.quizConfig?.questionCount === outline.keyPoints?.length
        ? []
        : ['wrong_count' as const]),
      ...(isSingleChoice(outline.quizConfig?.questionTypes)
        ? []
        : ['wrong_question_types' as const]),
    ];
  };

  /**
   * `planned`: the Planner wrote it, so its own fields are judged too. `chosen`: a person
   * named offered items in a correction: the server writes the other fields itself, and the
   * choice is judged by the same rules.
   */
  const bindQuiz = (
    outline: SceneOutline,
    taken: Set<string>,
    source: 'planned' | 'chosen',
  ): SceneOutline => {
    const problems = new Set<QuizBindingProblem>(rejected.get(outline.id)?.problems);
    const chosen: Array<{ record: AuthorizedAssessment; point: string }> = [];
    const used = new Set<string>();
    let pool: ObjectivePool | undefined;
    const points = outline.keyPoints ?? [];
    if (points.length === 0) problems.add('no_reference');
    const shown = points.map((point) => {
      const token = REFERENCE.exec(point);
      const purpose = token ? point.slice(token[0].length).trim() : point;
      if (!token) {
        problems.add('malformed_reference');
        return purpose;
      }
      const found = byRef.get(token[1]!.trim());
      if (!found) {
        problems.add('unknown_reference');
        return purpose;
      }
      pool ??= found.pool;
      if (found.pool !== pool) problems.add('other_objective');
      if (used.has(found.record.ref)) problems.add('repeated_reference');
      used.add(found.record.ref);
      const text = purpose || found.record.skill;
      chosen.push({ record: found.record, point: text });
      return text;
    });
    if (chosen.length > 1 && chosen.some(({ record }) => record.priority === 5))
      problems.add('fallback_not_alone');
    if (pool) {
      positions.set(outline.id, pool.assessmentPosition);
      if (taken.has(pool.objectiveRef)) problems.add('second_quiz_of_objective');
      taken.add(pool.objectiveRef);
      const records = chosen.map(({ record }) => record);
      if (source === 'planned')
        rawProblems(outline, pool, records).forEach((problem) => problems.add(problem));
      // A person's correction too (owner, 22 Dec 2026): it picks among what is offered and
      // never past the approved order.
      if (passesOverApplication(records, pool)) problems.add('lower_priority_chosen');
    }
    if (!pool || problems.size > 0) {
      if (!pool && problems.size === 0) problems.add('no_reference');
      rejected.set(outline.id, {
        problems: [...problems],
        ...(pool ? { objectiveRef: pool.objectiveRef } : {}),
      });
      return { ...outline, keyPoints: shown };
    }

    // The facts the objective owes are the server's rule, not the Planner's choice: one it
    // left out joins the quiz here, before the count is fixed and anything is written.
    const owed = pool.records.filter((record) => record.required && !used.has(record.ref));
    owed.forEach((record) => chosen.push({ record, point: record.skill }));
    if (
      pool.records.some((record) => record.priority === 1) &&
      !chosen.some(({ record }) => record.priority === 1)
    )
      applicationNotChosen.add(outline.id);
    const binding = sealed({
      outlineId: outline.id,
      objectiveRef: pool.objectiveRef,
      assessmentPosition: pool.assessmentPosition,
      items: chosen.map(({ record }) => toBound(record)),
      points: chosen.map(({ point }) => point),
      ...(owed.length > 0 ? { addedRequired: owed.length } : {}),
    });
    bindings.set(outline.id, binding);
    return asBound(outline, binding);
  };

  /** One item at least is solved by an episode, so it is no longer an unsolved application. */
  const solvedInLesson: BindingView['solvedInLesson'] = (outlines, binding) => {
    const squeezed = (text: string) => bareText(western(text)).replace(/\s+/gu, '');
    return binding.items.some(({ ref, priority, unitIds }) => {
      if (priority !== 1) return false;
      const { own = '', question } = byRef.get(ref)?.record.printed ?? {};
      return outlines.some((outline) => {
        if (outline.type === 'quiz') return false;
        const cites = citedBy(outline).some((id) => unitIds.includes(id));
        // An exercise unit no group solves has no episode that may cite it.
        if (cites && !unitIds.some((id) => grouped.has(id))) return true;
        const said = squeezed(saidBy(outline).join('\n'));
        return (
          (squeezed(own).length >= 8 && said.includes(squeezed(own))) ||
          (cites && question !== undefined && said.includes(`(س${question}فيكتابك)`))
        );
      });
    });
  };
  const view = (): BindingView => ({
    bindings,
    rejected,
    objectives: new Map(
      pools.objectives.map((pool) => [pool.objectiveRef, pool.assessmentPosition]),
    ),
    offered,
    issued,
    isPlannedQuiz,
    // Where the pools do not list the examples, only the item's own unit is known to be none.
    isExample: (unitId, item) =>
      pools.exampleUnitIds?.includes(unitId) ?? !item.unitIds.includes(unitId),
    solvedInLesson,
  });

  const untestedSkills = () =>
    [...bindings.values()].flatMap(({ objectiveRef, items }) => {
      const skillUnitIds = untestedSkillsOf(items, poolOf.get(objectiveRef)?.records ?? []);
      return skillUnitIds.length > 0 ? [{ objectiveRef, skillUnitIds }] : [];
    });

  return {
    bind(outlines) {
      bindings = new Map();
      rejected = new Map();
      positions = new Map();
      applicationNotChosen = new Set();
      planned = outlines.map((outline) => outline.id);
      const seen = new Set<string>();
      for (const { id } of outlines) {
        // Everything downstream reads a quiz by its id, and the engine derives the
        // attempts' ids from the authored ones.
        const problem = seen.has(id)
          ? 'repeated_id'
          : String(id ?? '').endsWith(ATTEMPT_OUTLINE_SUFFIX)
            ? 'reserved_id'
            : null;
        if (problem) rejected.set(id, { problems: [problem] });
        seen.add(id);
      }
      const taken = new Set<string>();
      return outlines.map((outline) =>
        outline.type === 'quiz' ? bindQuiz(outline, taken, 'planned') : { ...outline },
      );
    },
    resume(outlines) {
      const present = new Map(outlines.map((outline) => [outline.id, outline]));
      const ids = outlines.map((outline) => outline.id);
      const repeated = new Set(ids.filter((id, index) => ids.indexOf(id) !== index));
      const chosen = new Set(
        outlines
          .filter((outline) => isPlannedQuiz(outline) && namesItems(outline, issued))
          .map((outline) => outline.id),
      );
      // What the plan no longer holds binds nothing, and a quiz named again starts afresh.
      for (const id of [...bindings.keys(), ...rejected.keys(), ...applicationNotChosen]) {
        if (present.has(id) && !chosen.has(id)) continue;
        bindings.delete(id);
        rejected.delete(id);
        positions.delete(id);
        applicationNotChosen.delete(id);
      }
      for (const [id, entry] of rejected) {
        const problems = entry.problems.filter(
          (problem) => problem !== 'repeated_id' || repeated.has(id),
        );
        if (problems.length > 0) rejected.set(id, { ...entry, problems });
        else rejected.delete(id);
      }
      const taken = new Set([...bindings.values()].map((entry) => entry.objectiveRef));
      return outlines.map((outline) =>
        chosen.has(outline.id) && isPlannedQuiz(outline)
          ? bindQuiz(outline, taken, 'chosen')
          : outline,
      );
    },
    reapply: (outlines) =>
      outlines.map((outline) => {
        const binding = outline.type === 'quiz' ? bindings.get(outline.id) : undefined;
        return binding && !isAsBound(outline, binding) ? asBound(outline, binding) : outline;
      }),
    positionOf: (outlineId) => positions.get(outlineId),
    bindingOf: (outlineId) => bindings.get(outlineId),
    problemsOf: (outlines) => issuesOf(outlines, view()),
    diagnostics: (outlines) => diagnosticsOf(outlines, view()),
    untestedSkills,
    get plannedIds() {
      return new Set(planned);
    },
    record: () => ({
      objectives: pools.objectives.map(({ objectiveRef, assessmentPosition }) => ({
        objectiveRef,
        assessmentPosition,
      })),
      unitOrder: [...pools.unitOrder],
      groupedUnitIds: [...pools.groupedUnitIds],
      ...(pools.exampleUnitIds ? { exampleUnitIds: [...pools.exampleUnitIds] } : {}),
      bindings: [...bindings.values()],
      rejected: [...rejected].map(([outlineId, entry]) => ({ outlineId, ...entry })),
      untestedSkills: untestedSkills(),
      planned: [...planned],
      offered,
      applicationNotChosen: [...applicationNotChosen],
    }),
  };
}
