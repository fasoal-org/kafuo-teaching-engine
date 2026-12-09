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
  isEquationAnswer,
  normalizeGuideText,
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

/** g5.v12 (fact coverage F-W4): a check quiz tests no printed fact of this unit. */
export const QUIZ_UNIT_NOT_TESTED = 'QUIZ_UNIT_NOT_TESTED';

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
}

/** The most printed facts one unit adds to a check quiz. */
export const FACT_REFERENCES_PER_UNIT = 2;

/** A fact longer than this is no option a learner reads (a definition's words, a statement). */
const FACT_OPTION_MAX_CHARS = 40;

/** The key a question on a fact is checked against: a definition by its term, the rest as printed. */
function factKey(fact: BookFact): string {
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
    .map((fact) => ({ fact, key: factKey(fact) }))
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
  question?: string | null;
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

/** Each question's key against its reference; only a verified question is kept. */
export function verifyCheckQuizKeys(
  questions: readonly QuizQuestion[],
  references: readonly CheckQuizReference[],
  verification: { typedAnswers?: boolean } = {},
): CheckQuizVerification {
  const byTag = new Map(references.map((reference) => [reference.tag, reference] as const));
  const used = new Set<string>();
  const verified: QuizQuestion[] = [];
  const verifiedTags: string[] = [];
  const failed: CheckQuizVerification['failed'] = [];
  questions.forEach((question, index) => {
    const raw = (question as unknown as Record<string, unknown>)[REFERENCE_FIELD];
    const tag = typeof raw === 'string' ? raw.trim().toUpperCase() : null;
    const fail = (reason: string) => failed.push({ index, tag, reason });
    const reference = tag ? byTag.get(tag) : undefined;
    if (!reference) return fail(tag ? 'names an unknown book item' : 'names no book item');
    if (used.has(reference.tag)) return fail('a second question on the same book item');
    if (verification.typedAnswers && isTypedQuestionType(question.type)) {
      const shownText = [question.question, question.analysis ?? ''];
      if (shownText.some((text) => INTERNAL_TAG.test(text ?? ''))) {
        return fail('it shows an internal item tag');
      }
      const failure = typedKeyFailure(question, reference);
      if (failure) return fail(failure);
      used.add(reference.tag);
      const { [REFERENCE_FIELD]: _typedTag, ...typedRest } = question as unknown as Record<
        string,
        unknown
      >;
      verified.push(typedRest as unknown as QuizQuestion);
      verifiedTags.push(reference.tag);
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
      if (!stemStatesBookStatement(question, reference)) {
        return fail('its statement is not the book’s own');
      }
    }
    const comparison = statesApproved(approved, option.label);
    if (!comparison.match) {
      return fail(
        comparison.undecided
          ? 'its key cannot be read one way'
          : 'its key is not the approved answer',
      );
    }
    // Exactly one option states the approved answer (review M1).
    if (options.some((entry) => entry !== option && statesApproved(approved, entry.label).match)) {
      return fail('another option also states the approved answer');
    }
    used.add(reference.tag);
    const { [REFERENCE_FIELD]: _tag, ...rest } = question as unknown as Record<string, unknown>;
    verified.push(rest as unknown as QuizQuestion);
    verifiedTags.push(reference.tag);
  });
  return { verified, failed, verifiedTags };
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
