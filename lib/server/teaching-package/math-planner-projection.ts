/**
 * The lesson request the mathematics Planner V3 pair is filled with, built from what the
 * attempt already decided: the typed book map, its parts and owners, the required set, the
 * engine's exercise selection, the screened figures, the resolved teacher guide and the
 * lesson metadata. Pure: no model call, no write, and nothing it reads is changed.
 *
 * What the book prints is read only to say where a task is, never to say what it means:
 * a check printed inside an example, a heading printed apart from its task, a margin
 * reference to an earlier example, a proof that runs over several units. A passage the
 * readers below do not recognise is sent as the book map types it.
 *
 * No answer, key, hint or model answer is in the request. The private side of the
 * assessment records stays in the returned `pools` (`math-planner-assessment.ts`).
 */
import {
  scenePolicyFor,
  type MathPlannerEmbeddedCheck,
  type MathPlannerGuideRecord,
  type MathPlannerObjective,
  type MathPlannerRange,
  type MathPlannerTail,
  type MathPlannerUnit,
  type MathPlannerV3Input,
} from '@openmaic/generation';

import type { FactUnit } from '@/lib/server/teaching-package/book-fact-coverage';
import type { CoverageBookStructure } from '@/lib/server/teaching-package/book-coverage';
import type { BookPartMap } from '@/lib/server/teaching-package/book-part-placement';
import {
  parseGuideLabel,
  type ResolvedTeacherGuide,
} from '@/lib/server/teaching-package/guide-answers';
import { checkItemLabels } from '@/lib/server/teaching-package/hidden-step-types';
import {
  figurePassages,
  pairInstruction,
  picturedItems,
  taskFigures,
  type AssessmentFigure,
  type TaskFigureEntry,
  type TaskFigures,
  type UnitFigures,
} from '@/lib/server/teaching-package/math-planner-figures';
import {
  applicationGroupsOf,
  applicationItemsOf,
  exerciseGroupsOf,
  printsApplications,
} from '@/lib/server/teaching-package/math-planner-groups';
import {
  buildAssessmentPools,
  publicAssessmentRecords,
  type AssessmentPools,
} from '@/lib/server/teaching-package/math-planner-pools';
import type { EmbeddedHold } from '@/lib/server/teaching-package/math-planner-holds';
import { ACTIVITY_KINDS, requiredRolesOf } from '@/lib/server/teaching-package/math-planner-roles';
import {
  selectMathGuidance,
  type MathGuidanceRecord,
  type MathGuidanceSource,
} from '@/lib/server/teaching-package/math-planner-guidance';
import { resolveQuestions, hasMissingCheckParts, type LayoutTask } from './math-source-resolution';
import {
  bareText,
  checkHeadingsOf,
  continuesTask,
  marginReferencesOf,
  printedNumbersIn,
  taskSpanOf,
} from '@/lib/server/teaching-package/math-planner-items';
import {
  hasTeachingContent,
  sideNoteSetsTask,
  type WhiteboardProfileCoverage,
} from '@/lib/server/teaching-package/whiteboard-profile-coverage';
import type {
  KafuoBookStructureUnit,
  KafuoTeacherGuide,
  LearningObjectiveRef,
  TeachingFlowEntry,
} from '@/lib/types/teaching-package';

/** One retained Content Unit, with the text the planner's source prints for it. */
export interface ProjectionUnit {
  id: string;
  order: number;
  title: string | null;
  subtype: string | null;
  text: string;
  /** The source blocks the text was printed from, in order: where a figure stands. */
  blocks?: readonly {
    id: string;
    order: number;
    text?: string;
    blockType?: string;
    page?: number;
  }[];
  /** The optional lesson metadata, as received. */
  mathGuidance?: unknown;
  /** What the metadata was written for, so a later change of the unit is seen. */
  guidanceSource?: MathGuidanceSource;
}

export interface MathPlannerProjectionInput {
  layout?: readonly LayoutTask[];
  lesson: { title: string; unitTitle?: string; curriculum?: string };
  subjectCode: string;
  language: string;
  learnerLevel?: string | null;
  objectives: readonly LearningObjectiveRef[];
  flow: readonly TeachingFlowEntry[];
  /** The coverage book: typed units, pinned unit facts and the guide's selection marks. */
  book: CoverageBookStructure;
  bookParts: BookPartMap;
  units: readonly ProjectionUnit[];
  /** The units the plan must teach (the runner's required set). */
  requiredUnitIds: readonly string[];
  /** Every unit the lesson owes, before one was left out for having no text. */
  listedUnitIds?: readonly string[];
  /** The content revision the lesson was read from. */
  sourceRevision?: string | null;
  /** Whether a quiz question can show its item's picture. No caller sets it: none can today. */
  quizShowsFigures?: boolean;
  coverage: Pick<WhiteboardProfileCoverage, 'labelOnlyIds' | 'optionalSideNoteIds'>;
  /** Units cited but never placed: a printed section number, a bare example reference. */
  placementOnlyIds: readonly string[];
  /** The figures the planning request really attaches. */
  figures: readonly AssessmentFigure[];
  /**
   * Every other figure of the lesson, whatever kept it out. `approved` marks one that passed
   * the screening and only did not fit: a task that needs it is not planned without it. Any
   * other one was refused: it is counted against its task, and it never comes back.
   */
  withheldFigures: readonly (Partial<AssessmentFigure> & { approved?: true })[];
  teacherGuide?: KafuoTeacherGuide | null;
  resolvedGuide: ResolvedTeacherGuide | null;
  factUnits: readonly FactUnit[];
  /** The approved text with its CONTENT_UNIT markers, without any earlier planner cue. */
  sourceText: string;
}

/** A printed check the learner has to try, as one exact cut of its unit's text. */
export interface EmbeddedCheckHold {
  unitId: string;
  taskId: string;
  /** It is a unit of its own with an episode of its own. Absent: another passage prints it. */
  own?: true;
  /** Its printed title. */
  heading: string;
  /** Title and task, letter for letter, without the teaching printed after them. */
  text: string;
  /** The figures it needs, each proved to be its own. */
  figureIds: string[];
  needsFigure: boolean;
  figureProven: boolean;
  /** The same figures with their bytes, for the check that they are shown. */
  figures?: NonNullable<EmbeddedHold['figures']>;
  /** Whether the guide's answer to it is approved. Absent: the guide holds no answer. */
  guideAnswer?: NonNullable<EmbeddedHold['guideAnswer']>;
}

export interface MathPlannerProjection {
  input: MathPlannerV3Input;
  /** Private. Never placed in a prompt, a public outline or a log. */
  pools: AssessmentPools;
  guidance: MathGuidanceRecord;
  /**
   * Every printed check that owes the learner a turn: one inside another unit's passage, which
   * that unit's episode hosts, and one with an episode of its own (`own`).
   */
  embeddedHolds: EmbeddedCheckHold[];
  /**
   * Units whose embedded check cannot be bound: where its words end is not proved, or it
   * needs a figure nobody can prove is its own. Nothing would hold the learner's attempt.
   */
  unboundHoldUnitIds: string[];
  unboundHoldTaskIds?: string[];
  questionSources?: {
    unitId: string;
    taskId: string;
    from: number;
    end: number;
    references: { blockId: string; page?: number }[];
  }[];
  /**
   * Every assigned task whose figures are proved its own, in printed order. Private: the plan's
   * outlines select them (`withTaskFigures`), and the finished boards are read for them.
   */
  taskFigures: TaskFigureEntry[];
  /**
   * Units the map types as worked examples that print applications of an earlier one, by
   * their margin reference.
   */
  applicationUnitIds: string[];
  /** The same units as the groups that may share an episode. For the coverage book. */
  applicationGroups: string[][];
  /**
   * Each check title printed as a unit of its own → the unit that prints its task. For
   * `CoverageBookStructure.headingTasks`.
   */
  headingTasks: Record<string, string>;
}

/** A passage named by its own first and last printed words. */
function rangeOf(passage: string): MathPlannerRange {
  const words = passage.trim().split(/\s+/u);
  return { startsWith: words.slice(0, 8).join(' '), endsWith: words.slice(-8).join(' ') };
}

function itemsOf(text: string): string[] {
  const labels = checkItemLabels(text);
  return labels.length > 0 ? labels : printedNumbersIn(text).map(String);
}

/** A unit that prints only the check box's title. */
function isCheckTitle(text: string): boolean {
  const [heading] = checkHeadingsOf(text);
  return (
    heading !== undefined &&
    !/[\p{L}\p{N}]/u.test(text.slice(0, heading.from) + text.slice(heading.to))
  );
}

/** Teaching the book prints after a check's own task, in the same passage. */
function teachingAfter(passage: string): MathPlannerRange | undefined {
  const after = taskSpanOf(passage)?.after;
  if (after === undefined) return undefined;
  const rest = passage.slice(after);
  return hasTeachingContent(rest) ? rangeOf(rest) : undefined;
}

/** The checks printed inside a unit that is not itself a check, and the passage before them. */
function embeddedChecksOf(
  { id: unitId, text }: ProjectionUnit,
  headings: ReturnType<typeof resolveQuestions>,
) {
  let after: MathPlannerRange | undefined;
  const found = headings.flatMap(({ from, to, until, passage, span, end, references }, index) => {
    // A title with no question under it here names a check another unit prints.
    if (!span) return [];
    // Whatever prose follows the finished task belongs to neither the example nor the check.
    if (span.after !== undefined) {
      const tail = rangeOf(passage.slice(span.after));
      after = { startsWith: after?.startsWith ?? tail.startsWith, endsWith: tail.endsWith };
    }
    const task = passage.slice(0, span.end).trim();
    const check: MathPlannerEmbeddedCheck = {
      taskId: `${unitId}-check-${index + 1}`,
      range: rangeOf(task),
      items: itemsOf(task),
      participation: 'required_attempt',
    };
    return [
      {
        check,
        from,
        until,
        heading: text.slice(from, to).trim(),
        text: text.slice(from, to + span.end),
        exact: span.exact,
        end,
        references,
      },
    ];
  });
  if (found.length === 0) return null;
  const before = text.slice(0, headings[0]!.from);
  return { found, before: /\p{L}/u.test(before) ? before : undefined, after };
}

/** The guide as an index: which record exists for which item, and its status. */
function guideRecordsOf(input: MathPlannerProjectionInput): MathPlannerGuideRecord[] | undefined {
  if (!input.teacherGuide) return undefined;
  const known = new Set(input.units.map((unit) => unit.id));
  const unresolved = new Set(
    (input.resolvedGuide?.unresolved ?? []).map((item) => `${item.contentUnitId}/${item.label}`),
  );
  return input.teacherGuide.items
    .filter((item) => known.has(String(item.contentUnitId)))
    .map((item) => {
      const { number, letter } = parseGuideLabel(item.label);
      const answerless =
        (item.status === 'settled' || item.status === 'approved') && item.answer === undefined;
      return {
        unitId: String(item.contentUnitId),
        label: item.label,
        question: number,
        subpart: letter,
        // A settled item without an answer is one a person excluded, never an approved one.
        status: answerless ? 'held' : item.status,
        matched:
          input.resolvedGuide !== null && !unresolved.has(`${item.contentUnitId}/${item.label}`),
      };
    });
}

/** Whether the guide's own answer to an embedded check is approved, never the answer. */
function guideAnswerOf(
  guide: KafuoTeacherGuide | null | undefined,
  unitId: string,
  items: readonly string[],
): EmbeddedHold['guideAnswer'] {
  const answered = (guide?.items ?? []).filter(({ contentUnitId, label, answer }) => {
    const { number, letter } = parseGuideLabel(label);
    const key = `${number ?? ''}${letter ?? ''}`;
    return (
      answer !== undefined &&
      String(contentUnitId) === unitId &&
      (items.length === 0 || key === '' || items.includes(key))
    );
  });
  if (answered.length === 0) return undefined;
  return answered.every(({ status }) => status === 'approved') ? 'approved' : 'unapproved';
}

/**
 * A check that is a unit of its own, title and task without the teaching printed after them.
 * Nothing about it keeps a lesson from being planned: what cannot be proved of it is said when
 * its finished board is read.
 */
function ownCheckOf(
  unit: ProjectionUnit,
  tied: UnitFigures,
  guide: KafuoTeacherGuide | null | undefined,
): EmbeddedCheckHold {
  const passages = figurePassages(unit.text, 'check');
  const own = passages.filter(({ kind }) => kind !== 'teaching');
  const placed = own.filter(({ from }) => from >= 0);
  const isPlaced = placed.length > 0 && placed.length === own.length;
  const heading = checkHeadingsOf(unit.text)[0];
  const from = isPlaced ? Math.min(heading?.from ?? Infinity, ...placed.map((one) => one.from)) : 0;
  const to = isPlaced ? Math.max(...placed.map((one) => one.to)) : unit.text.length;
  // A detached lettered subpart or table below a sentence is not trailing
  // teaching. Keep the complete source span, and quarantine gaps separately.
  const rest = unit.text.slice(to);
  const hasMoreParts = /^\s*(?:\(\s*\d{1,3}[A-H]\b|\d{1,3}[A-H]\s*\))/mu.test(rest);
  const text = unit.text.slice(from, hasMoreParts ? unit.text.length : to).trim();
  const proved = taskFigures(own, passages, tied);
  const figures = tied.figures
    .filter(({ id }) => proved.figureIds.includes(id))
    .map(({ id, sha256 }) => ({ id, ...(sha256 ? { sha256 } : {}) }));
  const guideAnswer = guideAnswerOf(guide, unit.id, itemsOf(text));
  return {
    unitId: unit.id,
    taskId: `${unit.id}-check-1`,
    own: true,
    heading: heading ? unit.text.slice(heading.from, heading.to).trim() : '',
    text,
    figureIds: proved.figureIds,
    needsFigure: proved.needs,
    figureProven: proved.needs && proved.reason === undefined,
    ...(figures.length > 0 ? { figures } : {}),
    ...(guideAnswer ? { guideAnswer } : {}),
  };
}

/** The checks whose exact words and figure are proved, as an attempt retains them. */
export const embeddedHoldsOf = (
  projection: Pick<
    MathPlannerProjection,
    'embeddedHolds' | 'unboundHoldUnitIds' | 'unboundHoldTaskIds'
  >,
): EmbeddedHold[] =>
  projection.embeddedHolds
    .filter((hold) =>
      projection.unboundHoldTaskIds
        ? !projection.unboundHoldTaskIds.includes(hold.taskId)
        : !projection.unboundHoldUnitIds.includes(hold.unitId),
    )
    .map(({ unitId, taskId, own, text, figures, guideAnswer }) => ({
      unitId,
      taskId,
      ...(own ? { own } : {}),
      text,
      ...(figures ? { figures } : {}),
      ...(guideAnswer ? { guideAnswer } : {}),
    }));

/** How the margin names earlier examples. The article sets it apart from an example's title. */
const REFERENCE_WORD = /(?<!\p{L})(?:المثالان|المثالين|المثال|الأمثلة|الامثلة)(?!\p{L})/u;

/** Elements that open, name or follow the lesson and are assigned to no episode. */
const NOT_ASSIGNED: ReadonlySet<string> = new Set(['ignore', 'objective_source']);
export const MATH_PLANNER_NOT_ASSIGNED = 'not_assigned';
export function projectMathPlannerInput(input: MathPlannerProjectionInput): MathPlannerProjection {
  const book = new Map(input.book.units.map((unit) => [String(unit.contentUnitId), unit]));
  const units = [...input.units].sort((a, b) => a.order - b.order);
  const required = new Set(input.requiredUnitIds.map(String));
  const placementOnly = new Set(input.placementOnlyIds.map(String));
  const ownerOfPart = new Map(
    input.bookParts.parts.map((part) => [part.partIndex, part.objectiveRef] as const),
  );
  const samePart = (a: KafuoBookStructureUnit | undefined, b: KafuoBookStructureUnit | undefined) =>
    a?.partIndex !== undefined && a.partIndex === b?.partIndex;

  // What a unit continues, and which unit prints the task a heading names.
  const continues = new Map<string, string>();
  const headingOf = new Map<string, string>();
  units.forEach((unit, index) => {
    const previous = units[index - 1];
    if (previous && continuesTask(unit.text) && samePart(book.get(unit.id), book.get(previous.id)))
      continues.set(unit.id, continues.get(previous.id) ?? previous.id);
    const next = units[index + 1];
    if (!next || !samePart(book.get(unit.id), book.get(next.id))) return;
    const nextElement = book.get(next.id)?.element;
    if (
      (isCheckTitle(unit.text) && nextElement === 'try_it') ||
      (input.coverage.labelOnlyIds.has(unit.id) && nextElement === 'worked_example')
    ) {
      headingOf.set(unit.id, next.id);
    }
  });

  const { groups, selection, attempted } = exerciseGroupsOf(input, continues);
  const groupOf = new Map<string, number>();
  const instructions = new Set<string>();
  for (const group of groups) {
    for (const item of group.items) {
      if (!groupOf.has(item.unitId)) groupOf.set(item.unitId, group.order);
    }
    group.pairedInstructionUnitIds.forEach((id) => instructions.add(id));
  }

  const figuresIn = <T extends { sourceContentUnitIds?: readonly string[] }>(
    figures: readonly T[],
    id: string,
  ) => figures.filter((figure) => figure.sourceContentUnitIds?.map(String).includes(id));
  /** A unit with every figure tied to it: attached, approved and not attached, or refused. */
  const tiedFigures = (unit: ProjectionUnit): UnitFigures => ({
    id: unit.id,
    text: unit.text,
    layout: input.layout?.filter((t) => t.unitId === unit.id),
    ...(unit.blocks ? { blocks: unit.blocks } : {}),
    figures: [
      ...figuresIn(input.figures, unit.id),
      ...figuresIn(input.withheldFigures, unit.id).map(({ approved, ...figure }) => ({
        ...figure,
        id: figure.id ?? '',
        ...(approved && figure.id ? {} : { rejected: true as const }),
      })),
    ],
  });
  const embeddedHolds: EmbeddedCheckHold[] = [];
  const holdFigures = new Map<string, TaskFigures>();
  const unboundHoldUnitIds: string[] = [];
  const unboundHoldTaskIds: string[] = [];
  const questionSources: NonNullable<MathPlannerProjection['questionSources']> = [];
  const applicationUnitIds: string[] = [];
  const unitMap = units.map((unit, unitIndex): MathPlannerUnit => {
    const placed = book.get(unit.id);
    const element = placed?.element ?? undefined;
    const isExercise = element === 'exercise';
    // The part that prints it, for an exercise too: the part of the example it applies is
    // read from its margin reference, never written over this one.
    const owner = placed?.partIndex !== undefined ? ownerOfPart.get(placed.partIndex) : undefined;
    const figureIds = figuresIn(input.figures, unit.id).map((figure) => figure.id);
    const withheld = figuresIn(input.withheldFigures, unit.id).length;
    const checkable = !isExercise && !NOT_ASSIGNED.has(element ?? '');
    const questions = checkable ? resolveQuestions(unit.text, unit.blocks) : [];
    const embedded = element === 'try_it' || !checkable ? null : embeddedChecksOf(unit, questions);
    if (
      input.layout &&
      element !== 'try_it' &&
      !isExercise &&
      !NOT_ASSIGNED.has(element ?? '') &&
      !headingOf.has(unit.id)
    ) {
      // A second heading cannot disappear merely because its first sibling was readable.
      for (const [i, q] of questions.entries()) {
        if (q.span) continue;
        const next = units[unitIndex + 1];
        if (
          !q.passage.trim() &&
          next &&
          book.get(next.id)?.element === 'try_it' &&
          samePart(placed, book.get(next.id))
        )
          continue;
        const taskId = unit.id + '-check-' + (i + 1);
        unboundHoldTaskIds.push(taskId);
        if (!unboundHoldUnitIds.includes(unit.id)) unboundHoldUnitIds.push(unit.id);
        questionSources.push({
          unitId: unit.id,
          taskId,
          from: q.from,
          end: q.end,
          references: q.references,
        });
      }
    }
    if (embedded) {
      const passages = figurePassages(unit.text, 'example');
      const tied = tiedFigures(unit);
      const holds = embedded.found.map(
        ({ check, from, until, heading, text }): EmbeddedCheckHold => {
          const own = passages.filter(
            (passage) =>
              (passage.kind === 'check' || passage.kind === 'question') &&
              (passage.from < 0 || (passage.from >= from && passage.from < until)),
          );
          const proved = taskFigures(own, passages, tied);
          holdFigures.set(check.taskId, proved);
          const figures = tied.figures
            .filter(({ id }) => proved.figureIds.includes(id))
            .map(({ id, sha256 }) => ({ id, ...(sha256 ? { sha256 } : {}) }));
          const guideAnswer = guideAnswerOf(input.teacherGuide, unit.id, check.items);
          return {
            unitId: unit.id,
            taskId: check.taskId,
            heading,
            text,
            figureIds: proved.figureIds,
            needsFigure: proved.needs,
            figureProven: proved.needs && proved.reason === undefined,
            ...(figures.length > 0 ? { figures } : {}),
            ...(guideAnswer ? { guideAnswer } : {}),
          };
        },
      );
      embeddedHolds.push(...holds);
      embedded.found.forEach(({ check, from, end, references, exact }, i) => {
        questionSources.push({ unitId: unit.id, taskId: check.taskId, from, end, references });
        const hold = holds[i]!;
        if (!exact || (hold.needsFigure && !hold.figureProven)) {
          unboundHoldTaskIds.push(check.taskId);
          if (!unboundHoldUnitIds.includes(unit.id)) unboundHoldUnitIds.push(unit.id);
        }
      });
    } else if (
      element === 'try_it' &&
      required.has(unit.id) &&
      !headingOf.has(unit.id) &&
      !placementOnly.has(unit.id)
    ) {
      const blockEnd = input.layout && questions[0]?.blockEnd;
      const task = blockEnd ? { ...unit, text: unit.text.slice(0, blockEnd) } : unit;
      const own = ownCheckOf(task, tiedFigures(task), input.teacherGuide);
      embeddedHolds.push(own);
      if (input.layout) {
        const checks = questions;
        const q = checks[0];
        const from = unit.text.indexOf(own.text);
        questionSources.push({
          unitId: unit.id,
          taskId: own.taskId,
          from,
          end: from + own.text.length,
          references: q?.references ?? [],
        });
        if (
          (q && !q.span?.exact && !picturedItems(unit.text)) ||
          (picturedItems(own.text) > 0 && !own.figureProven) ||
          checks.length > 1 ||
          hasMissingCheckParts(own.text) ||
          from < 0 ||
          (own.needsFigure && !own.figureProven)
        ) {
          unboundHoldTaskIds.push(own.taskId);
          unboundHoldUnitIds.push(unit.id);
        }
      }
    } else if (
      // A title over nothing but labels: the check is there, and its words are on pictures.
      element !== 'try_it' &&
      !isExercise &&
      !NOT_ASSIGNED.has(element ?? '') &&
      checkHeadingsOf(unit.text).some(({ to }) => picturedItems(unit.text.slice(to)) > 0)
    ) {
      if (!unboundHoldUnitIds.includes(unit.id)) unboundHoldUnitIds.push(unit.id);
    }
    // Numbered questions under a margin reference apply an earlier example, whatever the
    // source tagged the unit: they are no worked example of their own.
    const applies = element === 'worked_example' && printsApplications(unit.text);
    const applications = applies ? applicationItemsOf(unit.text) : [];
    if (applies) applicationUnitIds.push(unit.id);
    const read = element === 'ignore' ? [] : marginReferencesOf(unit.text);
    // A reference nobody can read is still one. Its word is stated, never a number for it.
    const word = applies && read.length === 0 ? REFERENCE_WORD.exec(bareText(unit.text)) : null;
    const margins = word ? [word[0]] : read;
    const supportingTask =
      element === 'supporting' &&
      placed?.kind === 'REAL_WORLD_LINK' &&
      !input.coverage.optionalSideNoteIds.has(unit.id) &&
      sideNoteSetsTask(unit.text);
    const items = element === 'try_it' ? itemsOf(unit.text) : applications;
    const afterTask =
      element === 'try_it'
        ? teachingAfter(unit.text.slice(checkHeadingsOf(unit.text)[0]?.to ?? 0))
        : embedded?.after;
    const headings = [...headingOf].filter(([, task]) => task === unit.id).map(([id]) => id);

    const assignment = ((): Pick<MathPlannerUnit, 'assignedRole' | 'participation' | 'group'> => {
      if (isExercise) {
        const group = groupOf.get(unit.id);
        if (group !== undefined)
          return {
            assignedRole: 'worked_example',
            participation: attempted.has(unit.id) ? 'engine_attempt' : 'none',
            group,
          };
        return {
          assignedRole: instructions.has(unit.id) ? 'instructions' : MATH_PLANNER_NOT_ASSIGNED,
          participation: 'none',
        };
      }
      if (!placed || NOT_ASSIGNED.has(element ?? '')) {
        return {
          assignedRole: required.has(unit.id) ? 'explanation' : MATH_PLANNER_NOT_ASSIGNED,
          participation: 'none',
        };
      }
      if (headingOf.has(unit.id) || placementOnly.has(unit.id))
        return { assignedRole: 'heading', participation: 'none' };
      if (element === 'try_it')
        return { assignedRole: 'worked_example', participation: 'required_attempt' };
      if (supportingTask)
        return { assignedRole: 'worked_example', participation: 'supporting_task' };
      // An application too: a supporting task takes an episode of its own, and two similar
      // applications of one example may share theirs.
      if (element === 'worked_example')
        return { assignedRole: 'worked_example', participation: 'none' };
      if (element === 'summary') return { assignedRole: 'summary', participation: 'none' };
      if (element === 'supporting' && ACTIVITY_KINDS.has(placed.kind ?? ''))
        return { assignedRole: 'activity', participation: 'none' };
      return { assignedRole: 'explanation', participation: 'none' };
    })();

    return {
      id: unit.id,
      order: unit.order,
      ...(unit.title?.trim() ? { title: unit.title.trim() } : {}),
      ...(placed?.partIndex !== undefined ? { part: placed.partIndex } : {}),
      ...(owner ? { objectiveRef: owner } : {}),
      ...(element ? { element } : {}),
      ...(unit.subtype ? { subtype: unit.subtype } : {}),
      required: required.has(unit.id),
      ...(input.coverage.optionalSideNoteIds.has(unit.id) ? { optionalNote: true as const } : {}),
      ...assignment,
      ...(embedded?.before ? { range: rangeOf(embedded.before) } : {}),
      ...(embedded ? { embeddedChecks: embedded.found.map(({ check }) => check) } : {}),
      ...(items.length > 0 ? { items } : {}),
      ...(afterTask ? { teachingAfterTask: afterTask } : {}),
      ...(headingOf.has(unit.id) ? { headingOf: headingOf.get(unit.id)! } : {}),
      ...(headings.length > 0 ? { headings } : {}),
      ...(continues.has(unit.id) ? { continues: continues.get(unit.id)! } : {}),
      ...(margins.length > 0 ? { marginReferences: margins } : {}),
      figureIds,
      ...(withheld > 0 ? { figuresNotAttached: withheld } : {}),
    };
  });

  const objectiveMap = input.objectives.map((objective, index): MathPlannerObjective => {
    const teachingPosition = 2 * index + 1;
    const entry = input.flow[teachingPosition];
    return {
      ref: objective.objectiveRef,
      order: index + 1,
      statement: objective.snapshot.statement,
      parts: input.bookParts.parts
        .filter((part) => part.flowIndex === teachingPosition)
        .map((part) => part.partIndex),
      teachingPosition,
      assessmentPosition: teachingPosition + 1,
      teachingRoles: [...((entry && scenePolicyFor(entry)?.contentRoles) ?? [])],
    };
  });

  const pools = buildAssessmentPools({
    objectives: objectiveMap,
    book: input.book,
    bookParts: input.bookParts,
    units,
    selection,
    resolvedGuide: input.resolvedGuide,
    guideItems: input.teacherGuide?.items ?? [],
    factUnits: input.factUnits,
    sourceRevision: input.sourceRevision ?? null,
    ...(input.quizShowsFigures ? { quizShowsFigures: true } : {}),
    layout: input.layout,
    figures: input.figures,
    withheldFigureUnitIds: new Set(
      input.withheldFigures.flatMap((figure) => (figure.sourceContentUnitIds ?? []).map(String)),
    ),
    notTeachingUnitIds: new Set([
      ...headingOf.keys(),
      ...continues.keys(),
      ...placementOnly,
      ...input.coverage.labelOnlyIds,
      ...input.coverage.optionalSideNoteIds,
    ]),
  });

  const { guidance, record } = selectMathGuidance(
    units.filter(
      (_, index) =>
        unitMap[index]!.assignedRole !== MATH_PLANNER_NOT_ASSIGNED ||
        // An unassigned exercise can still be assessment evidence.
        unitMap[index]!.element === 'exercise',
    ),
  );
  // The Planner and the coverage check use the same grouping permissions.
  const applicationGroups = applicationGroupsOf(applicationUnitIds, input);
  const teacherGuideRecords = guideRecordsOf(input);
  const tailOrder: MathPlannerTail =
    groups.length === 0
      ? ['summary']
      : input.bookParts.exercisesAfterSummary
        ? ['summary', 'groups']
        : ['groups', 'summary'];

  /** Every task the lesson assigns, with what proves its figure when it needs one. */
  type FigureTask = Omit<TaskFigureEntry, 'figures'> & TaskFigures;
  const figureTasks = units.flatMap((unit, index): FigureTask[] => {
    const mapped = unitMap[index]!;
    const tied = tiedFigures(unit);
    if (index > 0 && mapped.element === 'exercise' && unitMap[index - 1]?.element === 'exercise') {
      const instruction = pairInstruction(units[index - 1]!.text, unit.text);
      if (instruction) tied.pairInstruction = instruction;
    }
    const whole = (kind: 'example' | 'check' | 'exercise') => {
      const passages = figurePassages(unit.text, kind);
      const own = passages.filter((passage) => passage.kind !== 'teaching');
      return {
        unitId: unit.id,
        attempt: kind === 'check',
        ...taskFigures(own, passages, tied, kind === 'exercise'),
      };
    };
    const questions = (numbers: readonly number[], read?: readonly number[]) => {
      const passages = figurePassages(unit.text, 'exercise', read);
      return numbers.map((number) => {
        const key = String(number);
        const own = passages.filter(({ keys }) => keys.includes(key));
        // A question the page does not show the place of still needs its figure.
        const unplaced = { kind: 'question' as const, keys: [key], from: -1, to: -1 };
        return {
          unitId: unit.id,
          taskId: `${unit.id}/${number}`,
          attempt: false,
          ...taskFigures(own.length > 0 ? own : [unplaced], passages, tied),
        };
      });
    };
    if (mapped.group !== undefined) {
      return groups.flatMap(({ title, items }) =>
        items
          .filter((item) => item.unitId === unit.id)
          .flatMap(({ question }) =>
            question === null ? [whole('exercise')] : questions([question]),
          )
          .map((task) => ({ ...task, groupTitles: [title] })),
      );
    }
    if (mapped.assignedRole === 'instructions') {
      const read = groups.filter((group) => group.pairedInstructionUnitIds.includes(unit.id));
      return [{ ...whole('example'), groupTitles: read.map(({ title }) => title) }];
    }
    const checks = (mapped.embeddedChecks ?? []).map(({ taskId }) => ({
      unitId: unit.id,
      taskId,
      attempt: true,
      ...holdFigures.get(taskId)!,
    }));
    if (mapped.assignedRole !== 'worked_example' || !mapped.required) return checks;
    if (mapped.element === 'try_it') return [whole('check')];
    if (applicationUnitIds.includes(unit.id)) {
      const numbers = (mapped.items ?? []).map(Number);
      return questions(numbers, numbers);
    }
    const passages = figurePassages(unit.text, 'example');
    const example = passages.filter(({ kind }) => kind === 'example');
    return [
      { unitId: unit.id, attempt: false, ...taskFigures(example, passages, tied) },
      ...checks,
    ];
  });
  // What an assigned task or a record cannot be planned without. An approved figure that did
  // not fit is named too, so the request is refused before it is sent blind.
  const requiredFigureIds = [
    ...new Set([
      ...figureTasks.flatMap((task) => task.figureIds),
      ...pools.objectives.flatMap((pool) =>
        pool.records.flatMap((record) => record.figureIds ?? []),
      ),
    ]),
  ];
  const unprovenFigureTasks = figureTasks.flatMap(({ unitId, taskId, reason }) =>
    reason ? [{ unitId, ...(taskId ? { taskId } : {}), reason }] : [],
  );
  const bytesOf = new Map(
    [...input.figures, ...input.withheldFigures].map(({ id, sha256 }) => [id, sha256]),
  );
  const provedFigures = figureTasks
    .filter(({ figureIds }) => figureIds.length > 0)
    .map(({ unitId, taskId, attempt, groupTitles, figureIds }): TaskFigureEntry => {
      const figures = figureIds.map((id) => {
        const sha256 = bytesOf.get(id);
        return { id, ...(sha256 ? { sha256 } : {}) };
      });
      return {
        unitId,
        ...(taskId ? { taskId } : {}),
        figures,
        attempt,
        ...(groupTitles ? { groupTitles } : {}),
      };
    });

  return {
    input: {
      lessonIdentity: {
        title: input.lesson.title,
        subject: input.subjectCode,
        language: input.language,
        ...(input.lesson.unitTitle ? { unitTitle: input.lesson.unitTitle } : {}),
        ...(input.lesson.curriculum ? { curriculum: input.lesson.curriculum } : {}),
      },
      ...(input.learnerLevel ? { learnerLevel: input.learnerLevel } : {}),
      objectiveMap,
      unitMap,
      applicationGroups,
      exerciseGroups: groups,
      tailOrder,
      ...(teacherGuideRecords ? { teacherGuideRecords } : {}),
      assessmentRecords: publicAssessmentRecords(pools),
      guidance,
      sourceText: input.sourceText,
      // Never filtered by the units that arrived: a required passage that is not in the
      // lesson is a loss the request has to stop on. A listed unit whose passage is empty is
      // the same loss: nothing of it would be taught, and nobody would be told.
      requiredPassageIds: [
        ...new Set([
          ...required,
          ...(input.listedUnitIds ?? []).map(String),
          ...groups.flatMap((group) => group.citedUnitIds),
          ...pools.objectives.flatMap((pool) => pool.records.flatMap((entry) => entry.unitIds)),
        ]),
      ],
      // The text the source prints for each unit, so a passage that lost a line is seen.
      passageTexts: Object.fromEntries(units.map(({ id, text }) => [id, text])),
      requiredRoles: requiredRolesOf(objectiveMap, unitMap, tailOrder),
      requiredFigureIds,
      unprovenFigureTasks,
    },
    pools,
    guidance: record,
    embeddedHolds,
    unboundHoldUnitIds,
    unboundHoldTaskIds,
    questionSources,
    taskFigures: provedFigures,
    applicationUnitIds,
    applicationGroups,
    headingTasks: Object.fromEntries(
      [...headingOf].filter(([id]) => book.get(id)?.element === 'try_it'),
    ),
  };
}
