/**
 * g5.v12 (critical items before package regeneration, 27 Nov 2026: QZ-2, decision Q-AK):
 * nothing unverified enters the question bank.
 *
 * Each objective's check quiz (`outcome_check_understanding`, never an attempt) is what the
 * Backend imports into the question bank at approval (`/quizzes`, the check scenes only).
 * Until now its keys were the model's own; code only normalised their shape. On g5.v12:
 *
 * - References: the approved answers of the book items the quiz cites — the teacher guide's
 *   keyed items (`ResolvedTeacherGuide.keyed`) whose unit the quiz cites. Nothing else is a
 *   reference: a per-unit book `reference_answer` is not in the request contract.
 * - The quiz is written from them: one question per reference, each tagged with its
 *   reference (`ITEM_1`…), a single-answer question whose correct option states the approved
 *   answer (`referenceDirective`).
 * - A code comparator checks every key: the tagged reference must exist, the question must
 *   have exactly one correct option, that option must state the approved answer and no
 *   other option may — a number within its tolerance and unit and with no negation
 *   (`compareGuideAnswer`), the same truth value on a stem that states the book's own
 *   statement with the same negations, or the same words after normalization (never mere
 *   containment). A number that reads two ways, a book CHOICE (its letter names the
 *   book's own options, which code cannot tie to generated ones), duplicate option values
 *   and an echoed item tag are never verified.
 * - On a mismatch the quiz is generated ONCE more with the approved answers named
 *   (`keyCorrection`); what is still unverified is DROPPED, never shipped.
 * - No reference at all, or no question left (decision A-32, 27 Nov 2026): the quiz is
 *   DROPPED as a Scene — with no reference it is never generated (no paid call for keys
 *   no one can check). Its plan entry stays, marked `checkQuizDropped`, so the exact-flow
 *   gate (`exact-flow.ts`) lets that position be empty, Submit and approval pass, and the
 *   run records the drop (`droppedCheckQuizzes`, non-blocking). The check's try-it and
 *   solution slides stay, so the printed check is still taught. No unverified key reaches
 *   a learner or the bank. A single-scene regeneration with none is refused
 *   (`CHECK_QUIZ_KEY_UNVERIFIED`), nothing written.
 *
 * The reference tag never reaches a learner or the bank: it is stripped from every
 * verified question. No answer is ever logged: references are named by tag and item.
 */
import {
  compareGuideAnswer,
  guideNumbers,
  isEquationAnswer,
  normalizeGuideDigits,
  normalizeGuideText,
  normalizeGuideUnit,
  statesEquation,
} from '@/lib/server/teaching-package/guide-answer-compare';
import {
  formatGuideAnswer,
  guideItemQuestionText,
  type KeyedGuideItem,
  type ResolvedTeacherGuide,
} from '@/lib/server/teaching-package/guide-answers';
import { isAttemptOutline } from '@/lib/server/teaching-package/attempt-quizzes';
import {
  factNamedIn,
  type BookFact,
  type FactUnit,
} from '@/lib/server/teaching-package/book-fact-coverage';
import type { SceneOutline } from '@/lib/types/generation';
import type { KafuoBookStructure, KafuoTeacherGuideAnswer } from '@/lib/types/teaching-package';
import type { QuizQuestion, SceneType } from '@/lib/types/stage';
import { isTypedQuestionType } from '@/lib/delivery/interactive-compatibility';
import {
  answerKeysOfQuestion,
  gradeTypedResponse,
  typedKeyProblem,
} from '@/lib/interaction/typed-answers';
import { equal, readExactNumber, type AnswerKey } from '@/lib/math-evaluator';

/** Why a single-scene regeneration of a check quiz with no verifiable key is refused. */
export const CHECK_QUIZ_KEY_UNVERIFIED = 'CHECK_QUIZ_KEY_UNVERIFIED';

export { QUIZ_UNIT_NOT_TESTED } from '@/lib/server/teaching-package/quiz-unit-check-id';

/** The flow stage whose quiz the question bank imports. */
const CHECK_QUIZ_STAGE = 'outcome_check_understanding';

/** The field a question names its reference in (stripped before anything is saved). */
const REFERENCE_FIELD = 'reference';

/**
 * g5.v12 (fact coverage F-W4, 28 Nov 2026): a printed fact as a reference. The book prints
 * no question for it; its approved answer is the fact as the book prints it, so a question
 * on it is keyed and checked exactly like one on a keyed book item (decision Q-AK).
 */
export interface FactReferenceItem {
  contentUnitId: string;
  /** How it is named to the writers. */
  display: 'printed fact';
  /** Never a check item: no number. */
  number: null;
  /** The fact as the book prints it. */
  answer: { type: 'text'; value: string };
}

export interface CheckQuizReference {
  /** The tag a question names it by: `ITEM_1`, `ITEM_2`, … in the quiz's own order. */
  tag: string;
  item: KeyedGuideItem | FactReferenceItem;
  /** The book's own question text for the item, when its unit text is known. */
  question: string | null;
  /** Set on a printed-fact reference: the fact's unit, its kind and its text. */
  fact?: { unitId: string; kind: string; text: string };
  /** Mathematics Planner V3 only: the exact figures the item was bound with. Never shown. */
  figureIds?: readonly string[];
}

/** The most printed facts one unit adds to a check quiz. */
export const FACT_REFERENCES_PER_UNIT = 2;

/** A fact longer than this is no option a learner reads (a definition's words, a statement). */
const FACT_OPTION_MAX_CHARS = 40;

/** The key a question on a fact is checked against: a definition by its term, the rest as printed. */
export function factReferenceText(fact: BookFact): string {
  return fact.match.type === 'definition' ? (fact.text.split(':')[0] ?? '').trim() : fact.text;
}

/** What a fact question is best asked on first, by the fact's kind. */
function factRank(fact: BookFact): number {
  switch (fact.kind) {
    case 'number':
    case 'percent':
      return 0;
    case 'name':
    case 'instrument':
      return 1;
    case 'list':
      return 2;
    case 'acronym':
      return 3;
    case 'term':
      return 4;
    case 'definition':
      return 5;
    case 'year':
      return 6;
    default:
      return 7;
  }
}

/**
 * A unit's facts a question can be keyed on, best first: examinable, short enough to be an
 * option, one of a kind -- or `undefined` for a unit a keyed item tests.
 */
function keyableFactsOf(
  { unit, facts }: FactUnit,
  testedByKeyed: ReadonlySet<string>,
): Array<{ unitId: string; fact: BookFact; key: string }> | undefined {
  const unitId = String(unit.contentUnitId);
  // A unit a keyed item tests is tested by the book's own question.
  if (testedByKeyed.has(unitId)) return undefined;
  const seen = new Set<string>();
  const kinds = new Set<number>();
  const chosen: Array<{ unitId: string; fact: BookFact; key: string }> = facts
    .filter((fact) => fact.examinable)
    .map((fact) => ({ fact, key: factReferenceText(fact) }))
    .filter(({ key }) => key.length >= 2 && key.length <= FACT_OPTION_MAX_CHARS)
    .sort((a, b) => factRank(a.fact) - factRank(b.fact))
    .filter(({ fact, key }) => {
      // One fact of a kind, and one printing of a fact.
      if (seen.has(key) || kinds.has(factRank(fact))) return false;
      seen.add(key);
      kinds.add(factRank(fact));
      return true;
    })
    .slice(0, FACT_REFERENCES_PER_UNIT)
    .map(({ fact, key }) => ({ unitId, fact, key }));
  return chosen.length > 0 ? chosen : undefined;
}

/**
 * g5.v12 (F-W4): the printed facts of `units` as references, for the units no keyed item
 * tests (`testedByKeyed`), in book order. Every such unit gets its most askable fact first;
 * a second one (another kind: a name beside a number) only where `secondRoom` allows -- the
 * room a quiz's planned question count has beyond one question a unit (review H1). The kinds
 * a learner is best asked first: a number with its unit, then a name, an instrument, a list
 * member, … one fact of a kind. A unit that prints no fact a question can be keyed on adds
 * nothing. Never a fact the book does not print (F-4): the key is the book's own words.
 */
export function factQuizReferences(
  units: readonly FactUnit[],
  testedByKeyed: ReadonlySet<string>,
  secondRoom = Number.POSITIVE_INFINITY,
): CheckQuizReference[] {
  const needing = units
    .map((unit) => keyableFactsOf(unit, testedByKeyed))
    .filter((chosen): chosen is NonNullable<typeof chosen> => chosen !== undefined);
  // A unit's first fact is always a reference; its second only where every second fits
  // (then each unit's two stay together), or as many as the room holds, in book order.
  const seconds = needing.map((chosen) => chosen[1]).filter((second) => second !== undefined);
  const room = Number.isFinite(secondRoom)
    ? Math.max(0, Math.floor(secondRoom))
    : Number.POSITIVE_INFINITY;
  const ordered =
    seconds.length <= room
      ? needing.flatMap((chosen) => chosen.slice(0, 2))
      : [...needing.map((chosen) => chosen[0]!), ...seconds.slice(0, room)];
  return ordered.map(({ unitId, fact, key }, index) => ({
    tag: `FACT_${index + 1}`,
    item: {
      contentUnitId: unitId,
      display: 'printed fact',
      number: null,
      answer: { type: 'text', value: key },
    },
    question: null,
    fact: { unitId, kind: fact.kind, text: key },
  }));
}

/**
 * The units of `units` that become fact references: not tested by a keyed item, and
 * printing a fact a question can be keyed on.
 */
function unitsNeedingFacts(units: readonly FactUnit[], testedByKeyed: ReadonlySet<string>): number {
  return units.filter((unit) => keyableFactsOf(unit, testedByKeyed) !== undefined).length;
}

/**
 * The questions a keyed check quiz asks: one a reference. Never more than the plan said --
 * and with printed facts among the references never fewer either, or a unit of the lesson
 * part could never be tested (review H1). With facts the count is the references' own: the
 * plan's room decides how many second facts became references, never a spare question
 * (re-check N3).
 */
export function keyedQuestionCount(
  planned: number | undefined,
  references: readonly CheckQuizReference[],
): number {
  if (planned === undefined || references.some((reference) => reference.fact !== undefined)) {
    return references.length;
  }
  return Math.min(planned, references.length);
}

/**
 * A check quiz the question bank imports: a quiz at the check stage, never an attempt.
 * WB-C04: also called with a stored Scene, whose type may be `whiteboard-episode` (never a
 * check quiz); the answer for every other type is unchanged.
 */
export function isBankedCheckQuiz(
  outline: Pick<SceneOutline, 'id' | 'teachingStage'> & { type: SceneOutline['type'] | SceneType },
): boolean {
  return (
    outline.type === 'quiz' &&
    outline.teachingStage?.key === CHECK_QUIZ_STAGE &&
    !isAttemptOutline({ id: outline.id, type: outline.type })
  );
}

/**
 * Experiment (owner, 1 Dec 2026): the guide's keyed items of the check («تحقق من فهمك»)
 * and exercise units in the same lesson parts as `cited`, in book order (unit order, then
 * the guide's own item order). Empty when no cited unit has a part.
 */
export function partKeyedItems(
  keyed: readonly KeyedGuideItem[],
  book: Pick<KafuoBookStructure, 'units'>,
  cited: ReadonlySet<string>,
): KeyedGuideItem[] {
  const parts = new Set(
    book.units
      .filter((unit) => cited.has(String(unit.contentUnitId)) && unit.partIndex !== undefined)
      .map((unit) => unit.partIndex!),
  );
  if (parts.size === 0) return [];
  const order = new Map<string, number>();
  book.units.forEach((unit, index) => {
    if (
      unit.partIndex !== undefined &&
      parts.has(unit.partIndex) &&
      (unit.element === 'try_it' || unit.element === 'exercise')
    ) {
      order.set(String(unit.contentUnitId), index);
    }
  });
  return keyed
    .map((item, index) => ({ item, index, unit: order.get(String(item.contentUnitId)) }))
    .filter((entry): entry is typeof entry & { unit: number } => entry.unit !== undefined)
    .sort((a, b) => a.unit - b.unit || a.index - b.index)
    .map((entry) => entry.item);
}

/**
 * The references of a check quiz: the guide's keyed items of the units it cites, in book
 * order. Empty without a guide, or when none of its items is cited.
 *
 * g5.v12 (fact coverage F-W4): with `factUnits` -- the printed facts of the quiz's lesson
 * part -- every unit no keyed item tests adds its facts as references, so the quiz tests
 * each of its units. `plannedCount` (the quiz's planned question count) leaves room for a
 * second fact of a unit only beyond one question a unit; the quiz itself asks one question
 * a reference ({@link keyedQuestionCount}). Absent on every other model, and wherever the
 * facts are not read.
 */
export function checkQuizReferences(
  outline: Pick<SceneOutline, 'sourceContentUnitIds'>,
  guide: Pick<ResolvedTeacherGuide, 'keyed'> | null | undefined,
  unitTexts?: ReadonlyMap<string, string>,
  factUnits?: readonly FactUnit[],
  plannedCount?: number,
  /**
   * Experiment (owner, 1 Dec 2026): with the book, a quiz whose cited units carry no keyed
   * item takes the keyed check and exercise items of its own lesson parts instead
   * ({@link partKeyedItems}). Before, a math check quiz citing only worked examples had no
   * reference at all and was dropped unwritten in every run.
   */
  book?: Pick<KafuoBookStructure, 'units'>,
): CheckQuizReference[] {
  const cited = new Set((outline.sourceContentUnitIds ?? []).map(String));
  // A book choice names the book's own options by letter, which code cannot tie to a
  // generated question's options: never a reference (review H1).
  const usable = (item: KeyedGuideItem) => item.answer.type !== 'choice';
  let pool: KeyedGuideItem[] = guide
    ? guide.keyed.filter((item) => cited.has(String(item.contentUnitId))).filter(usable)
    : [];
  if (pool.length === 0 && guide && book) {
    pool = partKeyedItems(guide.keyed, book, cited)
      .filter(usable)
      .slice(0, plannedCount ?? Number.POSITIVE_INFINITY);
  }
  const keyed: CheckQuizReference[] = pool.map((item, index) => {
    const text = unitTexts?.get(String(item.contentUnitId));
    const question = text ? guideItemQuestionText(text, item).trim() : '';
    return { tag: `ITEM_${index + 1}`, item, question: question || null };
  });
  if (!factUnits) return keyed;
  const testedByKeyed = new Set(keyed.map((reference) => String(reference.item.contentUnitId)));
  // The room beyond one question for each unit that needs a fact reference.
  const needing = unitsNeedingFacts(factUnits, testedByKeyed);
  const secondRoom =
    plannedCount === undefined ? Number.POSITIVE_INFINITY : plannedCount - keyed.length - needing;
  return [...keyed, ...factQuizReferences(factUnits, testedByKeyed, secondRoom)];
}

function describeReference(reference: CheckQuizReference): string {
  if (reference.fact) {
    return `- ${reference.tag} (a printed fact of the lesson)\n   Printed fact: ${reference.fact.text}\n   Approved answer: ${reference.item.answer.value}`;
  }
  const question = reference.question ? `\n   Book question: ${reference.question}` : '';
  return `- ${reference.tag} (book item ${reference.item.display})${question}\n   Approved answer: ${formatGuideAnswer(reference.item.answer)}`;
}

/**
 * The instruction every generation of a keyed check quiz carries. With a printed fact
 * among the references it says what a fact entry is; without one it is word for word the
 * instruction of a quiz keyed from book items alone.
 */
export function referenceDirective(references: readonly CheckQuizReference[]): string {
  const facts = references.some((reference) => reference.fact !== undefined);
  const rules = facts
    ? `Every question: "type": "single", exactly one correct option, and a "${REFERENCE_FIELD}" field naming its entry ("ITEM_1", "FACT_1", …). Its correct option must state that entry's approved answer exactly (the same number and unit, the same truth value, the same words), and no other option may state it. A true/false question states the book's own statement word for word, never negated. Never write an entry tag (ITEM_1, FACT_1, …) in a question, an option or an explanation. A question that names no entry, names an unknown entry, or keys anything but the approved answer is removed.`
    : `Every question: "type": "single", exactly one correct option, and a "${REFERENCE_FIELD}" field naming its item ("ITEM_1", …). Its correct option must state that item's approved answer exactly (the same number and unit, the same truth value, the same words), and no other option may state it. A true/false question states the book's own statement word for word, never negated. Never write an item tag (ITEM_1, …) in a question, an option or an explanation. A question that names no item, names an unknown item, or keys anything but the approved answer is removed.`;
  return [
    facts
      ? 'ANSWER KEYS ARE CHECKED BY CODE. Write the questions ONLY from the book items and the printed facts below, at most one question per entry:'
      : 'ANSWER KEYS ARE CHECKED BY CODE. Write the questions ONLY from the book items below, at most one question per item:',
    ...references.map(describeReference),
    rules,
    // g5.v12 (fact coverage F-W4): a printed fact is the book's, with no question of its own.
    ...(facts
      ? [
          'A printed fact (FACT_1, …) is a fact the book prints in its text, with no question of its own: write one question a learner answers with that fact, its correct option being the fact as printed. Take the question from the cited text, and never test anything that text does not print.',
        ]
      : []),
  ].join('\n');
}

export interface CheckQuizVerification {
  /** The verified questions, in order, without their reference tag. */
  verified: QuizQuestion[];
  /** The removed questions: their position, their tag (if any) and why (no answer text). */
  failed: Array<{ index: number; tag: string | null; reason: string }>;
  /** The tag of each reference a verified question keyed (g5.v12: which units the quiz tests). */
  verifiedTags: string[];
  /**
   * Mathematics Planner V3, only with `deliverUnproven`: those of `verifiedTags` whose key is
   * the printed fact but whose question nobody proved to ask it. The independent solver has to
   * reach the key, and a person has to accept a warning.
   */
  unprovenTags?: string[];
}

/**
 * g5.v12 (fact coverage F-W4): the units whose printed facts no verified question of the
 * quiz tests ({@link QUIZ_UNIT_NOT_TESTED}). A unit is tested when a reference of it was
 * verified; a fact reference exists only for a unit no keyed item tests.
 */
export function quizUnitsNotTested(
  checked: CheckQuizVerification,
  references: readonly CheckQuizReference[],
): string[] {
  const verified = new Set(checked.verifiedTags);
  const tested = new Set(
    references
      .filter((reference) => verified.has(reference.tag))
      .map((reference) => String(reference.item.contentUnitId)),
  );
  return [
    ...new Set(
      references
        .filter(
          (reference) =>
            reference.fact !== undefined && !tested.has(String(reference.item.contentUnitId)),
        )
        .map((reference) => String(reference.item.contentUnitId)),
    ),
  ];
}

/** What the re-check reads of a written question: its stem, its explanation, its options' labels. */
export interface WrittenQuestionText {
  /** Read by the mathematics Planner V3 only: a typed question has no options. */
  type?: string;
  question?: string | null;
  /** Read by the mathematics Planner V3 only: what the explanation claims. */
  analysis?: string | null;
  /** The correct options' values: only their labels are read (never a distractor's). */
  answer?: readonly (string | number)[] | null;
  options?: ReadonlyArray<{ label?: string | null; value?: string | number | null }> | null;
}

/**
 * g5.v12 (fact coverage F-W4), on a written quiz (the package review's re-check): the units
 * whose printed facts no question of the quiz names. The live questions carry no tag (it is
 * stripped), so a fact is read by its words here.
 */
export function quizUnitsNotTestedOf(
  questions: readonly WrittenQuestionText[] | undefined | null,
  units: readonly FactUnit[],
  testedByKeyed: ReadonlySet<string>,
): string[] {
  const shown = (questions ?? []).map((question) => {
    // The stem and the correct options' labels: a distractor naming a fact tests nothing
    // (review L2). With no key read, every option is read.
    const key = new Set((question.answer ?? []).map(String));
    const correct = (question.options ?? []).filter(
      (option) => key.size === 0 || key.has(String(option.value)),
    );
    return [question.question ?? '', ...correct.map((option) => option.label ?? '')].join('\n');
  });
  return units
    .filter(
      ({ unit, facts }) =>
        !testedByKeyed.has(String(unit.contentUnitId)) &&
        !facts.some((fact) => shown.some((text) => factNamedIn(fact, text))),
    )
    .map(({ unit }) => String(unit.contentUnitId));
}

/**
 * A true/false key is only as good as its stem: the stem must state the book's own
 * statement, with no added or dropped negation (review H1).
 */
function stemStatesBookStatement(question: QuizQuestion, reference: CheckQuizReference): boolean {
  return restatesBookItem(question.question ?? '', reference.question, reference.item.number);
}

/**
 * The check-quiz statement rule (review H1), shared with the in-slide activity binding
 * (GTP fix-plan V1.1 C2): a stem restates a book item when it contains the item's own
 * question text, with no added or dropped negation.
 */
export function restatesBookItem(
  stemText: string,
  itemQuestion: string | null,
  itemNumber: number | null,
): boolean {
  const stem = normalizeGuideText(stemText);
  return bookStatementsOf(itemQuestion, itemNumber).some(
    (book) => stem.includes(book) && negations(stem) === negations(book),
  );
}

/**
 * The normalized book statements a stem may restate: the item's text; for a one-item check
 * only (read whole: no item number), also its statement — every line after the box title
 * that is not an instruction ending in «:», joined, so a statement wrapped over lines is
 * matched whole (re-review N1; follow-on review: never another item's line, never one
 * line of a wrapped one).
 */
function bookStatementsOf(itemQuestion: string | null, itemNumber: number | null): string[] {
  const lines = (itemQuestion ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  const statementLines = lines.slice(1).filter((line) => !/[:：]$/.test(line));
  return [itemQuestion ?? '', ...(itemNumber === null ? [statementLines.join(' ')] : [])]
    .map((text) => normalizeGuideText(text))
    .filter((text) => text.length >= 8);
}

/**
 * GTP fix-plan V1.1 C1, lead ruling 5 (g5.v16 only; the in-slide activity gate is its one
 * caller): a bound true/false prompt with the book's OWN statement taken out, for the
 * guide-answer guard to read. The statement is the question («كل عدد صحيح …» states no
 * truth value); every other word of the prompt — an added «العبارة صحيحة» — is still read.
 * Per sentence (the guard's own split, its end punctuation kept so a question still asks):
 * a sentence that holds a whole statement loses that statement; nothing else changes.
 */
export function withoutBookStatement(
  stemText: string,
  itemQuestion: string | null,
  itemNumber: number | null,
): string {
  const statements = bookStatementsOf(itemQuestion, itemNumber);
  if (statements.length === 0) return stemText;
  const parts: string[] = [];
  for (const match of stemText.matchAll(/([^.!؟?؛;\n]+)([.!؟?؛;\n]*)/gu)) {
    const body = match[1]!;
    const normalized = normalizeGuideText(body);
    const book = statements.find((statement) => normalized.includes(statement));
    parts.push(`${book ? normalized.split(book).join(' ').trim() : body}${match[2] ?? ''}`);
  }
  return parts.join(' ');
}

/**
 * GT-05 (challenge 2): a number key states the approved number itself — the same value,
 * exactly (never the 1 % / 5 % closeness `compareGuideAnswer` allows a printed final line),
 * and the key itself grades the approved value correct. Shared by the typed check-quiz
 * branch (g5.v16) and the in-slide activity key authority; the pinned single-choice path
 * never calls it.
 */
export function numberKeyIsApproved(
  approved: Extract<KafuoTeacherGuideAnswer, { type: 'number' }>,
  key: Extract<AnswerKey, { type: 'numeric' }>,
): boolean {
  // GTP fix-plan V1.1 C4 (R3-07): both read EXACTLY from their written forms (never within
  // a width that grows with the value: 1000000001.33 is not 1000000000.33).
  const value = readExactNumber(String(key.value));
  const target = readExactNumber(String(approved.value));
  if (value === null || target === null) return false;
  const exact = equal(value.value, target.value);
  // A key that asks for its unit is offered the approved value with that unit.
  const response =
    key.unitRequired && key.unit ? `${approved.value} ${key.unit}` : String(approved.value);
  return exact && gradeTypedResponse(response, [key]).outcome === 'correct';
}

/**
 * GTP DG5-WP3 T6: key verification of a typed check-quiz question (numeric, math
 * expression, true/false) against its reference's approved answer. Reached only when the
 * caller passes `typedAnswers` (a development Teaching Model version; none on staging), so
 * every pinned version keeps today's rule: such a question "cannot be checked" and is
 * dropped. Returns the failure reason, or `null` when verified.
 */
function typedKeyFailure(question: QuizQuestion, reference: CheckQuizReference): string | null {
  // C-review m10: reached only with `typedAnswers` (g5.v16): the key reads as g5.v16 grades.
  const problem = typedKeyProblem(question, { gtp11: true });
  if (problem) return problem;
  const approved = reference.item.answer;
  const keys = answerKeysOfQuestion(question, { gtp11: true });
  if (question.type === 'numeric') {
    if (approved.type !== 'number') return 'a numeric key needs a numeric book answer';
    const key = keys[0];
    if (!key || key.type !== 'numeric') return 'typed question has no usable answer key';
    const stated = `${key.value}${key.unit ? ` ${key.unit}` : ''}`;
    const comparison = compareGuideAnswer(approved, stated);
    if (!comparison.match) {
      return comparison.undecided
        ? 'its key cannot be read one way'
        : 'its key is not the approved answer';
    }
    // GT-05 (challenge 2, P14): the guide reading's 1 % / 5 % closeness is for a printed
    // final line, never for a key: the key IS the approved value and accepts it.
    if (!numberKeyIsApproved(approved, key)) return 'its key is not the approved answer';
    return null;
  }
  if (question.type === 'true_false') {
    if (approved.type !== 'bool') return 'a true/false key needs a true/false book answer';
    const key = keys[0];
    if (!key || key.type !== 'true_false' || key.value !== approved.value) {
      return 'its key is not the approved answer';
    }
    return stemStatesBookStatement(question, reference)
      ? null
      : 'its statement is not the book’s own';
  }
  // math_expression: the book's answer must be accepted by the key (the evaluator, any-of).
  if (approved.type !== 'text' && approved.type !== 'number') {
    return 'a math-expression key needs a written book answer';
  }
  const verdict = gradeTypedResponse(String(approved.value), keys);
  if (verdict.outcome === 'correct') return null;
  return verdict.outcome === 'unverifiable' || verdict.outcome === 'invalid'
    ? 'its key cannot be read one way'
    : 'its key is not the approved answer';
}

/**
 * Whether a question asks the book item its reference names. `question` is the whole of it:
 * a printed fact is proved by its right option, and an option can bring in another item.
 */
export type QuestionIdentity = (
  stem: string,
  reference: CheckQuizReference,
  question?: WrittenQuestionText,
) => 'bound' | 'other' | 'unproven';

/** The tag a written question names its reference by. */
const tagOf = (question: QuizQuestion): string | null => {
  const raw = (question as unknown as Record<string, unknown>)[REFERENCE_FIELD];
  return typeof raw === 'string' ? raw.trim().toUpperCase() : null;
};

/** The reference a written question names, before its tag is stripped. */
export const referenceNamedBy = (
  question: QuizQuestion,
  references: readonly CheckQuizReference[],
): CheckQuizReference | undefined => {
  const tag = tagOf(question);
  return tag ? references.find((reference) => reference.tag === tag) : undefined;
};

/** Each question's key against its reference; only a verified question is kept. */
export function verifyCheckQuizKeys(
  questions: readonly QuizQuestion[],
  references: readonly CheckQuizReference[],
  verification: {
    typedAnswers?: boolean;
    /**
     * Mathematics Planner V3 only: a quiz bound to exact items. Two items can share one
     * answer, so a verified key does not say which was asked: a question that is not proved
     * to ask its own item fails. Absent → keys only.
     */
    identityOf?: QuestionIdentity;
    /**
     * With `identityOf`: a question on a printed fact that is neither proved nor certainly on
     * something else is kept and named in `unprovenTags`, for a caller that has it solved.
     * A question on a book item is never kept unproved.
     */
    deliverUnproven?: boolean;
  } = {},
): CheckQuizVerification {
  const byTag = new Map(references.map((reference) => [reference.tag, reference] as const));
  const used = new Set<string>();
  const verified: QuizQuestion[] = [];
  const verifiedTags: string[] = [];
  const unprovenTags: string[] = [];
  const failed: CheckQuizVerification['failed'] = [];
  questions.forEach((question, index) => {
    const tag = tagOf(question);
    const fail = (reason: string) => failed.push({ index, tag, reason });
    const reference = tag ? byTag.get(tag) : undefined;
    if (!reference) return fail(tag ? 'names an unknown book item' : 'names no book item');
    if (used.has(reference.tag)) return fail('a second question on the same book item');
    const identity = verification.identityOf?.(question.question ?? '', reference, question);
    const isOpen =
      identity === 'unproven' && !!verification.deliverUnproven && reference.fact !== undefined;
    if (identity !== undefined && identity !== 'bound' && !isOpen)
      return fail('it asks another book item');
    if (verification.typedAnswers && isTypedQuestionType(question.type)) {
      const shownText = [question.question, question.analysis ?? ''];
      if (shownText.some((text) => INTERNAL_TAG.test(text ?? ''))) {
        return fail('it shows an internal item tag');
      }
      const failure =
        typedKeyFailure(question, reference) ??
        (verification.identityOf && !typedKeyIsExact(question, reference)
          ? 'its key is not the approved answer'
          : null);
      if (failure) return fail(failure);
      used.add(reference.tag);
      const { [REFERENCE_FIELD]: _typedTag, ...typedRest } = question as unknown as Record<
        string,
        unknown
      >;
      verified.push(typedRest as unknown as QuizQuestion);
      verifiedTags.push(reference.tag);
      if (isOpen) unprovenTags.push(reference.tag);
      return;
    }
    if (question.type !== 'single') return fail(`a ${question.type} question cannot be checked`);
    const approved = reference.item.answer;
    // A book choice names the book's OWN options by letter: code cannot tie the model's
    // option texts to them, so a right letter on wrong content would pass (review H1).
    if (approved.type === 'choice') return fail('a book choice answer cannot be checked');
    const answer = question.answer ?? [];
    if (answer.length !== 1) return fail('not exactly one correct option');
    const options = question.options ?? [];
    if (new Set(options.map((entry) => entry.value)).size !== options.length) {
      return fail('two options share one value');
    }
    const option = options.find((entry) => entry.value === answer[0]);
    if (!option) return fail('its key names no option');
    // Nothing internal may reach a learner or the bank (review L5).
    const shown = [
      question.question,
      question.analysis ?? '',
      ...options.map((entry) => entry.label),
    ];
    if (shown.some((text) => INTERNAL_TAG.test(text ?? ''))) {
      return fail('it shows an internal item tag');
    }
    // A true/false key is only as good as its stem: the stem must state the book's own
    // statement, with no added or dropped negation (review H1).
    if (approved.type === 'bool') {
      // GTP DG5-WP3 T6: the stem rule moved verbatim into `stemStatesBookStatement` so the
      // typed true/false branch applies the same rule.
      // Planner V3: the book's statement stands with its formulas set apart.
      const stated = verification.identityOf
        ? { ...question, question: withoutMathMarks(question.question ?? '') }
        : question;
      if (!stemStatesBookStatement(stated, reference)) {
        return fail('its statement is not the book’s own');
      }
    }
    // Planner V3: an option can be written as mathematics («\\(5\\)»). Every other caller reads it
    // as it stands.
    const labelOf = ({ label }: { label: string }) =>
      verification.identityOf ? keyLabel(approved, label) : label;
    const comparison = statesApproved(approved, labelOf(option));
    if (!comparison.match) {
      return fail(
        comparison.undecided
          ? 'its key cannot be read one way'
          : 'its key is not the approved answer',
      );
    }
    // Planner V3: near the approved answer is not the approved answer.
    if (verification.identityOf && !statesApprovedExactly(approved, option.label))
      return fail('its key is not the approved answer');
    // Exactly one option states the approved answer (review M1).
    const alsoStates = ({ label }: { label: string }) =>
      verification.identityOf
        ? optionStatesApproved(approved, label)
        : statesApproved(approved, label).match;
    if (options.some((entry) => entry !== option && alsoStates(entry))) {
      return fail('another option also states the approved answer');
    }
    used.add(reference.tag);
    const { [REFERENCE_FIELD]: _tag, ...rest } = question as unknown as Record<string, unknown>;
    verified.push(rest as unknown as QuizQuestion);
    verifiedTags.push(reference.tag);
    if (isOpen) unprovenTags.push(reference.tag);
  });
  return {
    verified,
    failed,
    verifiedTags,
    ...(verification.deliverUnproven ? { unprovenTags } : {}),
  };
}

/** A correction can fix one reference and lose another. Keep a union only
 * when the ordinary identity and key verifier proves every required item.
 * Question ids remain unique even when both replies used q1 for different items. */
export function completeVerifiedQuiz(
  first: CheckQuizVerification,
  retry: CheckQuizVerification,
  references: readonly CheckQuizReference[],
  verification: Parameters<typeof verifyCheckQuizKeys>[2],
): CheckQuizVerification | undefined {
  if (
    !verification?.identityOf ||
    first.unprovenTags?.length ||
    retry.unprovenTags?.length ||
    Math.max(first.verified.length, retry.verified.length) >= references.length
  )
    return;
  const byTag = new Map<string, QuizQuestion>();
  for (const read of [first, retry])
    read.verifiedTags.forEach((tag, i) => byTag.set(tag, read.verified[i]!));
  if (byTag.size !== references.length || !references.every(({ tag }) => byTag.has(tag))) return;
  const ordered = references.map(({ tag }, i) => ({
    ...byTag.get(tag)!,
    id: 'q' + (i + 1),
    [REFERENCE_FIELD]: tag,
  }));
  if (new Set(ordered.map((q) => q.question.trim())).size !== ordered.length) return;
  const checked = verifyCheckQuizKeys(ordered, references, verification);
  return checked.failed.length || checked.unprovenTags?.length ? undefined : checked;
}

/**
 * «ITEM_1», «book item 3أ»: the directive's internal tags, never for a learner. A scheme
 * no textbook prints (a physics book names resistors R1 and R2: re-review).
 */
const INTERNAL_TAG = /\bITEM_\d+\b|\bFACT_\d+\b|book item/i;

/** A negation word: a key or a statement that carries one says the opposite. */
const NEGATION = /(?:^|\s)(?:لا|ليس|ليست|لم|لن|غير|not|no|never)(?=\s|$)/gu;

function negations(text: string): number {
  return (text.match(NEGATION) ?? []).length;
}

/**
 * L3 correction B1 (GT-05): the statement rule's negation reading, for the in-slide
 * activity task binding (`activity-key-authority.ts`): two texts carry the same number of
 * negation words (after `normalizeGuideText`). Additive; the check-quiz rule is unchanged.
 */
export function sameNegationCount(a: string, b: string): boolean {
  return negations(normalizeGuideText(a)) === negations(normalizeGuideText(b));
}

/**
 * Whether an option label states the approved answer AS A KEY: the shared comparator for
 * numbers (tolerance and unit) and truth values; for text, the same words after
 * normalization — never mere containment, and never with a negation the answer does not
 * carry («ليس الكلوروفيل» is not «الكلوروفيل»: review M1). Exported unchanged for the
 * in-slide activity key authority (GT-05, `activity-key-authority.ts`).
 */
export function statesApproved(
  approved: KafuoTeacherGuideAnswer,
  label: string,
): { match: boolean; undecided?: true } {
  if (approved.type === 'text') {
    const expected = normalizeGuideText(
      `${approved.value}${approved.unit ? ` ${approved.unit}` : ''}`,
    );
    const bare = normalizeGuideText(approved.value);
    const written = normalizeGuideText(label);
    // An equation is the same equation, however it is spaced («س=5» is «س = 5»), when the
    // label is only an equation (re-review N2).
    if (isEquationAnswer(approved.value) && isEquationAnswer(label)) {
      // The SAME equation both ways: a label that states more («x = 3, x = −3») is not
      // the approved key (follow-on review).
      return {
        match: statesEquation(approved.value, label) && statesEquation(label, approved.value),
      };
    }
    return { match: written === expected || written === bare };
  }
  // A number key carries no negation («ليس 12»); a truth key IS one («لا», «خطأ»).
  if (approved.type === 'number' && negations(normalizeGuideText(label)) > 0) {
    return { match: false };
  }
  return compareGuideAnswer(approved, label);
}

const PRICE = '[\\d٠-٩۰-۹]+(?:[.,٫][\\d٠-٩۰-۹]+)*';
/**
 * Mathematics Planner V3 only: a text without the marks that only set its mathematics apart
 * (`\\( \\)`, `\\[ \\]`, `$ $`, `$$ $$`). A dollar sign that no second one closes around
 * mathematics is money: «$5» keeps its currency.
 */
export function withoutMathMarks(text: string): string {
  return text
    .replace(/\\\$/gu, '\uE000')
    .replace(/(?<!\\)\\[()[\]]/gu, ' ')
    .replace(/\$\$([^$]+)\$\$/gu, ' $1 ')
    .replace(
      /\$(?!\s)((?:\\text\s*\{[^{}]*\}|[^$\u0621-\u064A])+?)(?<!\s)\$(?![\d٠-٩۰-۹])/gu,
      ' $1 ',
    )
    .replace(new RegExp(`[\uE000$]\\s*(${PRICE})`, 'gu'), ' $1 دولار ')
    .replace(new RegExp(`(${PRICE})\\s*[\uE000$]`, 'gu'), ' $1 دولار ')
    .replace(/[\uE000$]/gu, ' ');
}

/** A dash of any kind that takes nothing away: no value, letter or bracket stands before it. */
const LEADING_MINUS = '(?<![\\d٠-٩۰-۹\\p{L})\\]}%°]\\s*)[-−–—‑‒﹣－]\\s*';
const DIGIT = '[\\d٠-٩۰-۹]';
const TEX_PART = `(?:\\{\\s*(${DIGIT}+)\\s*\\}|(${DIGIT}))`;
/**
 * Mathematics Planner V3 only: an option as the shared comparison reads it, without the marks
 * around its mathematics. That comparison takes a minus only where it touches a digit, so beside
 * a number «- 5», «—5» and `-\frac{1}{2}` would lose theirs and read as 5 and 1/2.
 */
export function keyLabel(approved: KafuoTeacherGuideAnswer, label: string): string {
  const plain = withoutMathMarks(label);
  if (approved.type !== 'number') return plain;
  return plain
    .replace(
      new RegExp(`${LEADING_MINUS}\\\\[dt]?frac\\s*${TEX_PART}\\s*${TEX_PART}`, 'gu'),
      (_all, top?: string, topDigit?: string, bottom?: string, bottomDigit?: string) =>
        `-${top ?? topDigit}/${bottom ?? bottomDigit}`,
    )
    .replace(
      new RegExp(`${LEADING_MINUS}([¼-¾⅐-⅞])`, 'gu'),
      (_all, fraction: string) => `-${fraction.normalize('NFKC').replace('⁄', '/')}`,
    )
    .replace(new RegExp(`${LEADING_MINUS}(?=${DIGIT})`, 'gu'), '-');
}

/** The relations a text prints, in order: the shared comparison drops the ones TeX writes. */
const relationsOf = (text: string) =>
  (
    text
      .replace(/\\(?:leqslant|leq|le)(?![A-Za-z])|<=/gu, '≤')
      .replace(/\\(?:geqslant|geq|ge)(?![A-Za-z])|>=/gu, '≥')
      .replace(/\\neq?(?![A-Za-z])/gu, '≠')
      .replace(/\\lt(?![A-Za-z])/gu, '<')
      .replace(/\\gt(?![A-Za-z])/gu, '>')
      .replace(/\\pm(?![A-Za-z])/gu, '±')
      .match(/[<>≤≥≠±]/gu) ?? []
  ).join('');

/**
 * Mathematics Planner V3 only: whether an option states the approved answer in the shared
 * comparison, with its sign and its relations: `x \ge 3` beside `x \le 3` is another answer.
 */
export const optionStatesApproved = (approved: KafuoTeacherGuideAnswer, label: string): boolean =>
  statesApproved(approved, keyLabel(approved, label)).match &&
  (approved.type !== 'text' || relationsOf(approved.value) === relationsOf(label));

/** The brackets of every point and interval, which the shared comparison reads as spaces. */
const bracketed = (text: string) =>
  (normalizeGuideDigits(text).match(/[([][^()[\]]*[,،;؛][^()[\]]*[)\]]/gu) ?? [])
    .map((part) => part.replace(/\s+/gu, '').replace(/[،؛;]/gu, ','))
    .join(' ');
/** «n» is a line and «N» a point: the shared comparison folds the case of a name. */
const latinOf = (text: string) =>
  (text.replace(/\\[A-Za-z]+/gu, ' ').match(/[A-Za-z]/gu) ?? []).join('');

/**
 * Mathematics Planner V3 only: whether a label says exactly the approved answer. A number is
 * the same number in the same unit with nothing beside it, never one within the comparison's
 * tolerance; a text keeps its brackets and the case of its letters.
 */
export function statesApprovedExactly(approved: KafuoTeacherGuideAnswer, written: string): boolean {
  const label = keyLabel(approved, written);
  if (approved.type === 'choice' || !statesApproved(approved, label).match) return false;
  if (approved.type === 'bool') return true;
  if (approved.type === 'text')
    return (
      bracketed(approved.value) === bracketed(label) &&
      relationsOf(approved.value) === relationsOf(label) &&
      latinOf(`${approved.value}${approved.unit ?? ''}`) === latinOf(label) &&
      normalizeGuideText(label).endsWith(normalizeGuideText(approved.unit ?? ''))
    );
  const plain = normalizeGuideText(label);
  const numbers = guideNumbers(label);
  const [number] = numbers;
  // One number, and after it only its unit.
  const rest = /^-?\s*[\d./\s]+(\D*)$/u.exec(plain)?.[1];
  return (
    numbers.length === 1 &&
    number!.value === approved.value &&
    rest !== undefined &&
    normalizeGuideUnit(rest) === normalizeGuideUnit(approved.unit ?? '')
  );
}

/** Mathematics Planner V3 only: a typed number key with exactly the approved unit. */
function typedKeyIsExact(question: QuizQuestion, reference: CheckQuizReference): boolean {
  const approved = reference.item.answer;
  if (question.type !== 'numeric' || approved.type !== 'number') return true;
  const [key] = answerKeysOfQuestion(question, { gtp11: true });
  return (
    key?.type === 'numeric' &&
    normalizeGuideUnit(key.unit ?? '') === normalizeGuideUnit(approved.unit ?? '')
  );
}

/**
 * Mathematics Planner V3 only: whether a typed question's key is exactly the approved answer
 * of its reference. Null for a question with options, whose key is read from them.
 */
export function typedKeyIsApproved(
  question: WrittenQuestionText,
  reference: Omit<CheckQuizReference, 'tag'>,
): boolean | null {
  const written = question as unknown as QuizQuestion;
  if (question.type === undefined || !isTypedQuestionType(written.type)) return null;
  const tagged = { tag: '', ...reference };
  return typedKeyFailure(written, tagged) === null && typedKeyIsExact(written, tagged);
}

/**
 * The correction of the ONE regeneration: what failed, and each reference's approved answer.
 * g5.v12 (fact coverage F-W4): `untested` names the printed facts no question was written
 * for (`quizUnitsNotTested`); empty → the correction is word for word what it was.
 */
export function keyCorrection(
  failed: CheckQuizVerification['failed'],
  references: readonly CheckQuizReference[],
  untested: readonly CheckQuizReference[] = [],
): string {
  return [
    `The previous answer had ${failed.length} question(s) whose key could not be verified (${failed
      .map((entry) => `question ${entry.index + 1}: ${entry.reason}`)
      .join('; ')}).`,
    'Write the quiz again. Each question names its book item and keys exactly its approved answer:',
    ...references.map(describeReference),
    ...(untested.length > 0
      ? [
          `No question tests these printed facts: write one question for each, its correct option being the fact as printed: ${untested
            .map((reference) => `${reference.tag} «${reference.fact?.text ?? ''}»`)
            .join(', ')}.`,
        ]
      : []),
  ].join('\n');
}
