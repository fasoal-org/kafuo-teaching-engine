/**
 * Which book evidence each objective's quiz may use under the mathematics Planner V3.
 *
 * The Planner sees opaque references and names of tasks. The server keeps what they stand
 * for: an exact book item, a printed fact or, when an objective has nothing else, one
 * conceptual question.
 *
 * Priorities (plan D-2, D-3): 1 an unsolved book application, 3 a printed fact, 4 a check
 * the lesson solved, as recall, 5 the sole conceptual fallback. Priority 2, a computed
 * variant, is not enabled and does not exist here.
 */
import type {
  MathPlannerAssessmentPool,
  MathPlannerAssessmentRecord,
  MathPlannerObjective,
} from '@openmaic/generation';

import type { FactUnit } from '@/lib/server/teaching-package/book-fact-coverage';
import type { CoverageBookStructure } from '@/lib/server/teaching-package/book-coverage';
import type { BookPartMap } from '@/lib/server/teaching-package/book-part-placement';
import { factQuizReferences } from '@/lib/server/teaching-package/check-quiz-keys';
import {
  WHOLE_UNIT_GUIDE_KEY,
  type ExerciseSelection,
} from '@/lib/server/teaching-package/exercise-selection';
import {
  formatGuideAnswer,
  parseGuideLabel,
  type KeyedGuideItem,
  type ResolvedTeacherGuide,
} from '@/lib/server/teaching-package/guide-answers';
import {
  printedQuestionProblem,
  type QuestionProblem,
} from '@/lib/server/teaching-package/math-planner-eligibility';
import {
  evidenceOf,
  type AssessmentEvidence,
} from '@/lib/server/teaching-package/math-planner-evidence';
import {
  itemFigures,
  needsFigure,
  type AssessmentFigure,
} from '@/lib/server/teaching-package/math-planner-figures';
import { printsApplications } from '@/lib/server/teaching-package/math-planner-groups';
import { canAskFact } from '@/lib/server/teaching-package/math-planner-identity';
import {
  bareReferenceOf,
  exampleReferenceOf,
  exampleTitleOf,
  isHeldRecord,
  labelPattern,
  mentionsAnExample,
  numberedExamplesOf,
  pairsQuestionsWithExamples,
  printedItemOf,
  printedLessonNumber,
  printedNumbersIn,
  printedNumberOf,
  printsExamplePage,
  shortDigest as digest,
  westernDigits,
  type ExampleReference,
} from '@/lib/server/teaching-package/math-planner-items';
import { bookQuestionOf } from '@/lib/server/teaching-package/math-planner-stem';
import {
  hasTaskMarker,
  hasTeachingContent,
  sideNoteSetsTask,
} from '@/lib/server/teaching-package/whiteboard-profile-coverage';
import type { KafuoTeacherGuideItem } from '@/lib/types/teaching-package';

/** What a reference stands for. Ids and labels only. */
export type AssessmentIdentity =
  | { kind: 'item'; unitId: string; label: string }
  /** `fact` is a digest of the printed fact, which may itself be the answer. */
  | { kind: 'fact'; unitId: string; fact: string }
  | { kind: 'concept' };

/** What one quiz question is bound to. Retained with its quiz. */
export interface BoundAssessment {
  ref: string;
  priority: 1 | 3 | 4 | 5;
  use: MathPlannerAssessmentRecord['use'];
  /** The units the quiz cites for it. */
  unitIds: string[];
  identity: AssessmentIdentity;
  /** The part that prints it. */
  part?: number;
  /**
   * The skill it needs, named by a unit: the example an application or a check applies, or the
   * unit that states the fact. Two records of one skill share it. It is what the book says the
   * item applies, and never says that the lesson taught it: the plan has to show that.
   */
  skillUnitId?: string;
  /**
   * Every example its printed reference names, when it names several («المثالان 3, 4»). Which
   * of them the item applies is not printed, so all of them have to be taught before it.
   */
  skillUnitIds?: string[];
  /** The approved figures this exact task needs. */
  figureIds?: string[];
  /** A digest of the exact evidence it was authorized with (`math-planner-items.ts`). */
  evidence: string;
}

export interface AuthorizedAssessment extends BoundAssessment {
  /** The task or fact, named without its answer. */
  task: string;
  skill: string;
  /** A printed fact the objective's quiz must test. */
  required?: true;
  /** A book item's own printed words and question, to find it solved in the lesson. */
  printed?: { own: string; question?: number };
}

export interface ObjectivePool {
  objectiveRef: string;
  assessmentPosition: number;
  records: AuthorizedAssessment[];
}

/** Why an answered book item is not offered. */
export type WithheldReason =
  /** Its answer is only `settled`, or the guide holds two records of its label. */
  | 'not_approved'
  /** The page prints which example it applies, and that cannot be read. */
  | 'reference_unreadable'
  /** An exercise group solves its question. */
  | 'reserved'
  | 'book_choice'
  /** Where the item starts and ends is not proved. */
  | 'text_not_isolated'
  /** Another part of the same question is doubtful or changed. */
  | 'held_sibling'
  | 'not_askable'
  /**
   * It needs a figure, and a quiz question has no place to show one. It stays a printed item
   * for the board and the groups.
   */
  | 'figure_not_shown_in_quiz'
  /** It needs a figure and none is attached. */
  | 'figure_missing'
  /** Which attached figure is its own is not proved. */
  | 'figure_unverified'
  /** Its printed words ask nothing by themselves, or cannot be read as its own question. */
  | 'no_question_of_its_own'
  /**
   * Its printed words cannot stand in a single-choice quiz (`math-planner-eligibility.ts`). The
   * lesson still owes the item: only the quiz does not ask it.
   */
  | Exclude<QuestionProblem, 'missing_request'>
  /** No example of the lesson, named above it or paired with it, shows its skill. */
  | 'skill_unverified'
  | 'skill_in_several_objectives'
  /** It is printed in another objective than its example, or before it. */
  | 'owner_conflict';

export interface AssessmentPools {
  objectives: ObjectivePool[];
  withheld: Array<{ unitId: string; label: string; reason: WithheldReason }>;
  /** The lesson's units in printed order. */
  unitOrder: string[];
  /** The units an exercise group solves, in whole or in part. */
  groupedUnitIds: string[];
  /**
   * The lesson's own worked examples, without the units that only print applications of an
   * earlier one. A skill named by one of these is taught by solving it.
   */
  exampleUnitIds?: string[];
}

/** Box furniture that names no idea. */
const NOT_A_HEADING =
  /^[^\p{L}\p{N}]*(?:مثال(?:[^\S\n]+[\d٠-٩]+)?(?:[^\S\n]+من واقع الحياة)?|تحقق من فهمك|أضف إلى مطويتك|مفهوم أساسي|لماذا)[^\p{L}\p{N}]*$/u;

/** A label the book prints beside its text, never a term it teaches. */
const PRINTED_LABEL =
  /^[^\p{L}\p{N}]*(?:مثال|أمثلة|ملاحظة|تنبيه|نظرية|نظريتان|مسلمة|نتيجة|برهان|البرهان|المعطيات|المطلوب)[^\p{L}\p{N}]*$/u;

/** The capital letters that are units: watt, volt, ampere, kelvin, … */
const UNIT_LETTER = /^[WVAKCFNJLHTG]$/;
/** Whether a number the fact reader found is printed as an amount, and not only as a label. */
function isQuantity(printed: string, unitText: string): boolean {
  const text = westernDigits(unitText);
  const [, value, letter] =
    /^(\d+(?:[.,]\d+)?)(?:\s*([A-Z]))?$/u.exec(westernDigits(printed)) ?? [];
  if (value === undefined) return true;
  const number = value.replace(/[.,]/u, '[.,]');
  if (letter !== undefined)
    return (
      UNIT_LETTER.test(letter) &&
      // The last of a row of numbers, with the letter that opens the next row.
      !new RegExp(`\\d\\s*[,،]\\s*[-−]?${number}\\s*${letter}(?![A-Za-z])`, 'u').test(text)
    );
  const unlabelled = text.replace(new RegExp(labelPattern(value), 'gu'), ' ');
  return new RegExp(`(?<![\\d.,])${number}(?![\\d]|[.,]\\d)`, 'u').test(unlabelled);
}

/** A page that sets numbered tasks. Its explanation in numbered lines sets none. */
const setsNumberedTasks = (text: string) =>
  text.split('\n').some((line) => {
    const words = /^\s*\(?\s*\d{1,3}\s*[).]\s*(.+)$/u.exec(westernDigits(line))?.[1];
    return words !== undefined && hasTaskMarker(words);
  });

/**
 * The printed facts a question can be proved to ask. The fact reader is shared by every subject
 * and a lesson owes what it finds, so one that no wording can be proved on would cost its quiz
 * every time. The pools and the evidence of a lesson are given the same list.
 */
export const askableFacts = (
  factUnits: readonly FactUnit[],
  unitTexts: ReadonlyMap<string, string>,
): FactUnit[] =>
  factUnits.map((entry) => ({
    ...entry,
    facts: entry.facts.filter((fact) =>
      canAskFact(entry, fact, unitTexts.get(String(entry.unit.contentUnitId)) ?? ''),
    ),
  }));

/**
 * Whether a printed fact is something a learner can know. The fact reader is shared by every
 * subject: on a mathematics page a run of capitals is often the name of a figure («المضلع
 * GFED»), a bold word is often only a label («مثال»), and a number can be the label of an
 * exercise («z (12)») or stand beside the symbol of the next line of a table («-23, 8 W الأعداد
 * الكلية»). None of them can be asked.
 */
function statesKnowledge(fact: { kind: string; text: string }, unitText: string): boolean {
  if (PRINTED_LABEL.test(fact.text)) return false;
  if (fact.kind === 'number' && !isQuantity(fact.text, unitText)) return false;
  if (fact.kind !== 'acronym' || !/^[A-Z]{2,8}$/.test(fact.text.trim())) return true;
  const figure = new RegExp(
    `(?:المضلع|المثلث|الشكل|الرباعي|المستطيل|المربع|المعين|متوازي الأضلاع|القطعة|المستقيم|\\\\(?:triangle|angle|cong|sim|overline|overrightarrow|overleftrightarrow)|[△∠≅])[\\s{]*${fact.text.trim()}(?![A-Za-z])`,
    'u',
  );
  return !figure.test(unitText);
}

const clip = (text: string, length: number) => {
  const line = text.replace(/\s+/gu, ' ').trim();
  return line.length > length ? `${line.slice(0, length).trimEnd()}…` : line;
};

export interface AssessmentPoolInput {
  layout?: readonly import('./math-source-resolution').LayoutTask[];
  objectives: readonly Pick<
    MathPlannerObjective,
    'ref' | 'statement' | 'parts' | 'assessmentPosition' | 'teachingPosition'
  >[];
  book: CoverageBookStructure;
  bookParts: BookPartMap;
  units: readonly {
    id: string;
    order: number;
    title: string | null;
    text: string;
    /** The source blocks the text was printed from: where a figure stands on the page. */
    blocks?: readonly { id: string; order: number; text?: string }[];
  }[];
  selection: ExerciseSelection | null;
  resolvedGuide: ResolvedTeacherGuide | null;
  /** Every record of the guide as sent: a held one marks a boundary and holds its question. */
  guideItems: readonly KafuoTeacherGuideItem[];
  factUnits: readonly FactUnit[];
  /** The figures the request really attaches. */
  figures: readonly AssessmentFigure[];
  /** Units with a figure the request does not attach, whatever the reason. */
  withheldFigureUnitIds: ReadonlySet<string>;
  /** Units that teach nothing by themselves: headings, bare references, the rest of a proof. */
  notTeachingUnitIds: ReadonlySet<string>;
  /** The content revision the lesson was read from. */
  sourceRevision?: string | null;
  /**
   * Whether a quiz question can show the picture its item needs. Absent: it cannot, so no such
   * item is offered, whatever its figure proves. The one switch for the day it can.
   */
  quizShowsFigures?: boolean;
}

export function buildAssessmentPools(input: AssessmentPoolInput): AssessmentPools {
  const units = new Map(input.units.map((unit) => [unit.id, unit]));
  const textOf = (id: string) => units.get(id)?.text ?? '';
  const bookUnits = new Map(input.book.units.map((unit) => [String(unit.contentUnitId), unit]));
  const partOf = (id: string) => bookUnits.get(id)?.partIndex;
  const ownerOfPart = new Map<number, number>();
  input.objectives.forEach((objective, index) =>
    objective.parts.forEach((part) => ownerOfPart.set(part, index)),
  );
  const ownerOfUnit = (id: string) => {
    const part = partOf(id);
    return part === undefined ? undefined : ownerOfPart.get(part);
  };
  const exampleByNumber = numberedExamplesOf(input.book.units, textOf);
  const unitOrder = [...input.units].sort((a, b) => a.order - b.order).map((unit) => unit.id);
  const position = new Map(unitOrder.map((id, index) => [id, index]));

  /** The idea a unit prints as its own heading, when it prints one. */
  const headingOf = (id: string): string | undefined => {
    const unit = units.get(id);
    const line = [unit?.title ?? '', ...(unit?.text.split('\n') ?? [])].find(
      (candidate) => /\p{L}{2,}/u.test(candidate) && !NOT_A_HEADING.test(candidate),
    );
    return line ? clip(line, 90) : undefined;
  };
  /** Never a skill name that already states the answer. */
  const skillFor = (heading: string | undefined, answer: string, statement: string) =>
    heading && !(answer.trim().length >= 2 && heading.includes(answer.trim()))
      ? heading
      : statement;

  // The questions a group solves. A unit solved whole reserves everything it prints.
  const reserved = new Map<string, Set<number> | 'whole'>();
  input.selection?.slides.forEach((ids, slide) => {
    for (const id of ids) {
      const numbers = input.selection!.slideQuestions?.[slide]?.[id];
      const known = reserved.get(id);
      if (!numbers?.length || known === 'whole') reserved.set(id, 'whole');
      else reserved.set(id, new Set([...(known ?? []), ...numbers]));
    }
  });
  /** A whole question is taken with every part it prints, however its record is labelled. */
  const isReserved = (item: KeyedGuideItem) => {
    const taken = reserved.get(String(item.contentUnitId));
    if (taken === undefined || taken === 'whole') return taken === 'whole';
    const number = printedNumberOf(item);
    return number === null || taken.has(number);
  };

  const siblingsOf = (item: KeyedGuideItem) =>
    input.guideItems.filter(
      (other) =>
        String(other.contentUnitId) === String(item.contentUnitId) && other.label !== item.label,
    );
  /** A doubtful or changed part holds the whole question it is printed under. */
  const isHeld = (item: KeyedGuideItem) => {
    const number = printedNumberOf(item);
    const marks = input.resolvedGuide?.exerciseStatuses[String(item.contentUnitId)];
    return (
      marks?.[WHOLE_UNIT_GUIDE_KEY] === 'held' ||
      (number !== null && marks?.[String(number)] === 'held') ||
      siblingsOf(item).some((other) => {
        const theirs = parseGuideLabel(other.label).number;
        return isHeldRecord(other) && (theirs === null || number === null || theirs === number);
      })
    );
  };

  /** The units that teach: their words about an example are their own, and head no exercise. */
  const isTaught = (id: string) =>
    ['key_concept', 'worked_example', 'try_it'].includes(bookUnits.get(id)?.element ?? '');
  const firstTask = unitOrder.findIndex((id) =>
    ['worked_example', 'try_it', 'exercise'].includes(bookUnits.get(id)?.element ?? ''),
  );
  const ownNumber = printedLessonNumber(
    unitOrder.slice(0, firstTask < 0 ? undefined : firstTask).map(textOf),
  );
  /**
   * A reference that names the example's lesson or page: read when it can only be this lesson's.
   * No page of the lesson is known here, so an example named with its page is never read.
   */
  const inThisLesson = (id: string, reference: ExampleReference): ExampleReference => {
    const named = reference.status === 'unreadable' ? reference.ofLesson : undefined;
    if (named && named.lesson === ownNumber) return { status: 'read', numbers: named.numbers };
    return reference.status === 'read' && printsExamplePage(textOf(id))
      ? { status: 'unreadable' }
      : reference;
  };
  /**
   * The reference an item stands under: in its own unit, or alone in the unit before it. A list
   * of questions and their examples beside its unit can name any of them.
   */
  const referenceFor = (id: string, item: KeyedGuideItem): ExampleReference => {
    const own = inThisLesson(id, exampleReferenceOf(textOf(id), item));
    if (own.status !== 'none' || item.element !== 'exercise') return own;
    const at = position.get(id) ?? 0;
    const [before, after] = [unitOrder[at - 1], unitOrder[at + 1]];
    const above =
      before === undefined ? own : inThisLesson(before, bareReferenceOf(textOf(before)));
    if (after !== undefined && !isTaught(after) && pairsQuestionsWithExamples(textOf(after)))
      return { status: 'unreadable' };
    return above.status === 'unreadable' && isTaught(before!) ? own : above;
  };

  /**
   * The objective that owns an item and the example that shows its skill. The item applies the
   * examples its printed reference names, and its paired one only when none is printed; its own
   * printed part has to belong to the same objective, and to come no earlier than any of them.
   */
  const placeOf = (
    item: KeyedGuideItem,
    reference: ExampleReference,
  ):
    | { owner: number; part: number; skillUnitId: string; skillUnitIds?: string[] }
    | { reason: WithheldReason } => {
    const id = String(item.contentUnitId);
    const paired = bookUnits.get(id)?.pairedExampleUnitId;
    if (reference.status === 'unreadable') return { reason: 'reference_unreadable' };
    const examples =
      reference.status === 'read'
        ? reference.numbers.map((number) => exampleByNumber.get(number))
        : paired === undefined
          ? []
          : [String(paired)];
    // A check the book pairs with no example tests the passage that prints it.
    if (examples.length === 0 && item.element === 'try_it') examples.push(id);
    const known = examples.filter((example): example is string => example !== undefined);
    const owners = new Set(known.map(ownerOfUnit));
    if (known.length === 0 || known.length < examples.length || owners.has(undefined))
      return { reason: 'skill_unverified' };
    if (owners.size > 1) return { reason: 'skill_in_several_objectives' };
    const part = partOf(id);
    const owner = part === undefined ? undefined : ownerOfPart.get(part);
    if (
      part === undefined ||
      owner === undefined ||
      !owners.has(owner) ||
      known.some(
        (example) =>
          partOf(example)! > part || (position.get(example) ?? Infinity) > position.get(id)!,
      )
    )
      return { reason: 'owner_conflict' };
    const skillUnitId =
      paired !== undefined && known.includes(String(paired)) ? String(paired) : known[0]!;
    return { owner, part, skillUnitId, ...(known.length > 1 ? { skillUnitIds: known } : {}) };
  };

  const withheld: AssessmentPools['withheld'] = [];
  const records: AuthorizedAssessment[][] = input.objectives.map(() => []);
  let ordinal = 0;
  const lesson: AssessmentEvidence = {
    guide: input.resolvedGuide,
    guideItems: input.guideItems,
    unitTexts: new Map(input.units.map(({ id, text }) => [id, text])),
    factUnits: input.factUnits,
    figures: input.figures,
    sourceRevision: input.sourceRevision ?? null,
  };
  /** False when the lesson does not prove the entry by the reading every later step repeats. */
  const authorize = (
    owner: number,
    entry: Omit<AuthorizedAssessment, 'ref' | 'evidence'>,
  ): boolean => {
    const { ref: objectiveRef, assessmentPosition } = input.objectives[owner]!;
    const proof = evidenceOf(entry, { objectiveRef, assessmentPosition }, lesson);
    if (!proof) return false;
    ordinal += 1;
    records[owner]!.push({
      ref: `q${ordinal}-${digest([objectiveRef, entry.identity, entry.unitIds])}`,
      ...entry,
      evidence: proof.digest,
    });
    return true;
  };

  /**
   * Owner decision G (22 Dec 2026): `settled` alone approves nothing here. The resolver keys it
   * and drops the status, so the raw record is read. Two records of one label prove none.
   */
  const isApproved = (item: KeyedGuideItem) => {
    const records = input.guideItems.filter(
      (record) =>
        String(record.contentUnitId) === String(item.contentUnitId) && record.label === item.label,
    );
    return records.length === 1 && records[0]!.status === 'approved';
  };

  const refusalOf = (item: KeyedGuideItem): WithheldReason | null => {
    if (!isApproved(item)) return 'not_approved';
    // A book choice names the book's own options by letter; code cannot check a new one.
    if (item.answer.type === 'choice') return 'book_choice';
    if (item.element !== 'exercise') return null;
    if (isReserved(item)) return 'reserved';
    if (isHeld(item)) return 'held_sibling';
    const id = String(item.contentUnitId);
    const facts = input.book.unitFacts?.[id];
    const number = printedNumberOf(item);
    const unknown =
      number !== null &&
      (facts?.unaskableQuestions?.includes(number) ||
        (facts?.questionNumbers?.length && !facts.questionNumbers.includes(number)));
    return bookUnits.get(id)?.exerciseUsable === false || facts?.noItemsLeft || unknown
      ? 'not_askable'
      : null;
  };

  const offer = (item: KeyedGuideItem): WithheldReason | null => {
    const id = String(item.contentUnitId);
    const refused = refusalOf(item);
    if (refused) return refused;
    const reference = referenceFor(id, item);
    if (reference.status === 'unreadable' && !reference.unplaced) return 'reference_unreadable';
    const printed = printedItemOf(textOf(id), item, siblingsOf(item));
    if (!printed) return 'text_not_isolated';
    // An example its own words speak of, in a form no reference has: a check's too.
    if (mentionsAnExample(printed.text)) return 'reference_unreadable';
    const place = placeOf(item, reference);
    if ('reason' in place) return place.reason;
    if (!input.quizShowsFigures && needsFigure(printed.text)) return 'figure_not_shown_in_quiz';
    const figures = itemFigures(item, printed, {
      layout: input.layout,
      unitText: textOf(id),
      figures: input.figures,
      withheldFigureUnitIds: input.withheldFigureUnitIds,
      ...(units.get(id)?.blocks ? { blocks: units.get(id)!.blocks } : {}),
    });
    if ('reason' in figures) return figures.reason;
    // The learner is asked in these very words (`withBookQuestions`).
    const asked = {
      item,
      question: printed.text,
      ...(figures.figureIds.length > 0 ? { figureIds: figures.figureIds } : {}),
    };
    const problem = printedQuestionProblem(printed.text, formatGuideAnswer(item.answer));
    if (problem) return problem === 'missing_request' ? 'no_question_of_its_own' : problem;
    if (bookQuestionOf(asked, lesson) === null) return 'no_question_of_its_own';
    const { owner, part, skillUnitId, skillUnitIds } = place;
    const objective = input.objectives[owner]!;
    const number = printedNumberOf(item);
    const solved = item.element === 'try_it';
    const offered = authorize(owner, {
      priority: solved ? 4 : 1,
      use: solved ? 'recall' : 'application',
      part,
      skillUnitId,
      ...(skillUnitIds ? { skillUnitIds } : {}),
      unitIds: [id],
      identity: { kind: 'item', unitId: id, label: item.label },
      ...(figures.figureIds.length > 0 ? { figureIds: figures.figureIds } : {}),
      task: `${item.label}: ${clip(printed.text, 220)}`,
      // Under several examples no single one names the skill.
      skill: skillFor(
        skillUnitIds ? undefined : headingOf(skillUnitId),
        formatGuideAnswer(item.answer),
        objective.statement,
      ),
      printed: { own: printed.own, ...(number !== null ? { question: number } : {}) },
    });
    return offered ? null : 'text_not_isolated';
  };
  const offerItems = (element: KeyedGuideItem['element']) => {
    for (const item of input.resolvedGuide?.keyed ?? []) {
      const reason = item.element === element ? offer(item) : null;
      if (reason) withheld.push({ unitId: String(item.contentUnitId), label: item.label, reason });
    }
  };

  offerItems('exercise');
  const withItems = new Set(input.guideItems.map((item) => String(item.contentUnitId)));
  /** A page of exercises the book map gives no element: what it prints is asked, never taught. */
  const isPractice = (id: string) =>
    (bookUnits.get(id)?.element ?? null) === null &&
    (withItems.has(id) || setsNumberedTasks(textOf(id)));
  input.objectives.forEach((objective, owner) => {
    const facts = factQuizReferences(
      input.factUnits.filter(
        ({ unit }) => unit.partIndex !== undefined && objective.parts.includes(unit.partIndex),
      ),
      new Set(),
    );
    const seen = new Set<string>();
    for (const { fact } of facts) {
      if (!fact || isPractice(fact.unitId) || !statesKnowledge(fact, textOf(fact.unitId))) continue;
      const first = !seen.has(fact.unitId);
      seen.add(fact.unitId);
      const part = partOf(fact.unitId);
      authorize(owner, {
        priority: 3,
        use: 'printed_fact',
        ...(part !== undefined ? { part } : {}),
        skillUnitId: fact.unitId,
        unitIds: [fact.unitId],
        identity: { kind: 'fact', unitId: fact.unitId, fact: digest(fact.text) },
        // The fact is its own answer, so it is named by its kind and its unit.
        task: `printed ${fact.kind} of unit ${fact.unitId}`,
        skill: skillFor(headingOf(fact.unitId), fact.text, objective.statement),
        ...(first ? { required: true as const } : {}),
      });
    }
  });
  offerItems('try_it');
  // A run reads its guide without the answers nobody approved (`plannerGuideOf`), so they are
  // no keyed items here: named all the same, or nobody learns why the item is not used.
  const named = new Set(
    [...withheld, ...(input.resolvedGuide?.keyed ?? [])].map((item) =>
      JSON.stringify([
        String('unitId' in item ? item.unitId : item.contentUnitId),
        String(item.label),
      ]),
    ),
  );
  for (const { contentUnitId, label, status, answer } of input.guideItems) {
    const key = JSON.stringify([String(contentUnitId), String(label)]);
    if (status !== 'settled' || answer === undefined || named.has(key)) continue;
    withheld.push({ unitId: String(contentUnitId), label, reason: 'not_approved' });
  }

  // Nothing else for the whole objective: one conceptual question, alone, on what its parts
  // teach. An objective with no such passage has none, and the lesson is refused.
  const teaches = (id: string) => {
    const element = bookUnits.get(id)?.element ?? null;
    const text = textOf(id);
    if (input.notTeachingUnitIds.has(id) || !/\p{L}{2,}/u.test(text)) return false;
    if (element === 'key_concept') return true;
    return (
      (element === null || element === 'supporting') &&
      hasTeachingContent(text) &&
      !sideNoteSetsTask(text) &&
      exampleTitleOf(text) === null &&
      !withItems.has(id) &&
      printedNumbersIn(text).length === 0
    );
  };
  input.objectives.forEach((objective, owner) => {
    if (records[owner]!.length > 0) return;
    const taught = input.bookParts.parts
      .filter((part) => objective.parts.includes(part.partIndex))
      .flatMap((part) => part.unitIds.map(String))
      .filter(teaches);
    const concepts = taught.filter((id) => bookUnits.get(id)?.element === 'key_concept');
    const unitIds = concepts.length > 0 ? concepts : taught;
    if (unitIds.length === 0) return;
    authorize(owner, {
      priority: 5,
      use: 'conceptual_fallback',
      unitIds,
      identity: { kind: 'concept' },
      task: `one conceptual question on units ${unitIds.join(', ')}`,
      skill: objective.statement,
    });
  });

  return {
    objectives: input.objectives.map((objective, owner) => ({
      objectiveRef: objective.ref,
      assessmentPosition: objective.assessmentPosition,
      records: records[owner]!.sort((a, b) => a.priority - b.priority),
    })),
    withheld,
    unitOrder,
    groupedUnitIds: [...reserved.keys()],
    exampleUnitIds: input.book.units
      .filter((unit) => unit.element === 'worked_example')
      .map((unit) => String(unit.contentUnitId))
      .filter((id) => !printsApplications(textOf(id))),
  };
}

/** What the Planner reads of the pools: no identity, no digest, no answer. */
export function publicAssessmentRecords(pools: AssessmentPools): MathPlannerAssessmentPool[] {
  return pools.objectives.map((pool) => ({
    objectiveRef: pool.objectiveRef,
    assessmentPosition: pool.assessmentPosition,
    records: pool.records.map((record) => ({
      ref: record.ref,
      priority: record.priority,
      use: record.use,
      ...(record.part !== undefined ? { part: record.part } : {}),
      unitId: record.unitIds[0]!,
      ...(record.unitIds.length > 1 ? { unitIds: record.unitIds } : {}),
      task: record.task,
      skill: record.skill,
      ...(record.required ? { required: true as const } : {}),
    })),
  }));
}
