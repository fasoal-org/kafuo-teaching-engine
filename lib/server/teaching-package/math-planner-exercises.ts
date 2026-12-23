/**
 * What a mathematics Planner V3 lesson does with the book's exercises outside its objective
 * quizzes: the learner's attempt that the engine puts before a group's solution, and a board
 * that sets an exercise before the quiz asks it as a new one.
 *
 * Only what is certain is said here. Both writers are told to put an exercise in their own
 * words, so a text that nobody can tie to an exercise is no fault of theirs.
 */
import {
  ATTEMPT_MAX_QUESTIONS,
  ATTEMPT_OUTLINE_SUFFIX,
  exerciseAttemptQuestions,
} from '@/lib/server/teaching-package/attempt-quizzes';
import { recordConflict } from '@/lib/server/teaching-package/math-planner-agreement';
import {
  formatGuideAnswer,
  type KeyedGuideItem,
} from '@/lib/server/teaching-package/guide-answers';
import { isGuideWrittenQuestionId } from '@/lib/server/teaching-package/guide-written-attempts';
import type {
  BoundAssessment,
  QuizBinding,
} from '@/lib/server/teaching-package/math-planner-assessment';
import { boardSteps, cites } from '@/lib/server/teaching-package/math-planner-board';
import {
  currentEvidence,
  isApprovedItem,
  flat,
  recordsOf,
  type AssessmentEvidence,
  type BoundReference,
} from '@/lib/server/teaching-package/math-planner-evidence';
import { needsFigure } from '@/lib/server/teaching-package/math-planner-figures';
import {
  askedReference,
  keyedOnReference,
} from '@/lib/server/teaching-package/math-planner-identity';
import {
  folded,
  printedItemOf,
  printedNumberOf,
  westernDigits,
  type PrintedItem,
} from '@/lib/server/teaching-package/math-planner-items';
import type { SceneOutline } from '@/lib/types/generation';
import type { KafuoBookStructure } from '@/lib/types/teaching-package';

/** The number before a question, at its start or after the request the engine puts first. */
const NUMBER_BEFORE = /(?:^|—)\s*(?:\(\s*(\d{1,3})\s*\)?|(\d{1,3})\s*[).])\s+(?=\S)/u;
const withoutNumber = (text: string) => westernDigits(text).replace(NUMBER_BEFORE, '\n').trim();
const numberBefore = (text: string): number | null => {
  const [, turned, usual] = NUMBER_BEFORE.exec(westernDigits(text)) ?? [];
  const number = turned ?? usual;
  return number === undefined ? null : Number(number);
};

/** Whether a text asks this item: the reading its quiz is judged by, from the text alone. */
const asks = (text: string, reference: BoundReference, evidence: AssessmentEvidence) =>
  [...new Set([text, withoutNumber(text)])].some(
    (stem) => askedReference(stem, reference, evidence) === 'bound',
  );

const printedOf = (item: KeyedGuideItem, evidence: AssessmentEvidence): PrintedItem | null => {
  const unitId = String(item.contentUnitId);
  return printedItemOf(evidence.unitTexts.get(unitId) ?? '', item, recordsOf(unitId, evidence));
};

// ── The attempt before a group ──────────────────────────────────────────────────────

/** The episode whose exercises an attempt is made for. */
export const groupOf = (attemptId: string) =>
  attemptId.endsWith(ATTEMPT_OUTLINE_SUFFIX)
    ? attemptId.slice(0, -ATTEMPT_OUTLINE_SUFFIX.length)
    : null;

export interface AttemptReading {
  /** How many of its exercises certainly have no question. */
  lost: number;
  /** How many of its exercises cannot be read without a picture, which no quiz can show. */
  pictured: number;
  /** Items of the book it certainly asks and was not made for. */
  others: KeyedGuideItem[];
  /** Graded turns without a unique, current and correctly explained guide answer. */
  invalid?: number;
}

/**
 * Whether a question certainly has nothing of the exercises an attempt lists: data of its own
 * and none of theirs, or no data and not one word of theirs. A rewording keeps some of either.
 * The questions the teacher guide wrote are the engine's, and are no concern here.
 */
function isForeign(entry: unknown, listed: readonly string[]): boolean {
  const { id, question, options } = (entry ?? {}) as {
    id?: unknown;
    question?: unknown;
    options?: unknown;
  };
  if (listed.length === 0 || (typeof id === 'string' && isGuideWrittenQuestionId(id))) return false;
  const stem = withoutNumber(String(question ?? ''));
  const theirs = listed.map(withoutNumber).join('\n');
  const givens = givensIn(stem);
  if (givens.length > 0) {
    const printed = new Set(givensIn(theirs));
    return !givens.some((given) => printed.has(given));
  }
  const labels = Array.isArray(options)
    ? options.map((option) => String((option as { label?: unknown } | null)?.label ?? ''))
    : [];
  const words = wordsIn(theirs);
  const data = new Set(givensIn(theirs));
  const said = [stem, ...labels].join('\n');
  return (
    // «الميل» and «ميل», «للمستقيم» and «المستقيم» are one word here.
    !wordsIn(said).some((word) => words.some((own) => word.includes(own) || own.includes(word))) &&
    !givensIn(said).some((one) => data.has(one))
  );
}

/**
 * What an attempt certainly leaves out of the exercises it was made for, which its plan entry
 * lists as the book prints them, and what it asks beside them.
 */
export function readAttempt(
  outline: Pick<SceneOutline, 'keyPoints' | 'quizConfig' | 'sourceContentUnitIds'> | undefined,
  questions: readonly unknown[],
  evidence: AssessmentEvidence,
): AttemptReading {
  const listed = (outline?.keyPoints ?? []).map((point) => flat(point));
  const due = Math.max(
    1,
    outline?.quizConfig?.questionCount ?? 0,
    Math.min(listed.length, ATTEMPT_MAX_QUESTIONS),
  );
  const numbers = new Set(listed.map(numberBefore));
  const cited = new Set((outline?.sourceContentUnitIds ?? []).map(String));
  const items = (evidence.guide?.keyed ?? []).flatMap((item) => {
    const printed = printedOf(item, evidence);
    if (!printed) return [];
    const isOwn =
      listed.some((point) => point.includes(flat(printed.own))) ||
      (cited.has(String(item.contentUnitId)) && numbers.has(printedNumberOf(item)));
    return [{ item, isOwn, reference: { item, question: printed.text } }];
  });
  // An attempt that lists nothing says nothing of what it was made for.
  const known = listed.length > 0 ? items : [];
  const asked = new Set<KeyedGuideItem>();
  const others: KeyedGuideItem[] = [];
  let turns = 0;
  let invalid = 0;
  for (const entry of questions) {
    const stem = String((entry as { question?: unknown } | null)?.question ?? '');
    if (stem.trim() === '') {
      if ((entry as { answer?: unknown[] } | null)?.answer?.length) invalid++;
      continue;
    }
    const read = known.filter(({ reference }) => asks(stem, reference, evidence));
    const own = read.filter(({ isOwn }) => isOwn);
    if (own.length === 0 && read.length > 0) {
      others.push(read[0]!.item);
      continue;
    }
    // A second question on one exercise is no turn on another.
    const open = own.find(({ item }) => !asked.has(item));
    if (open) asked.add(open.item);
    const question = entry as Parameters<typeof keyedOnReference>[0];
    // A learner turn without a verified key may stay ungraded. Never grade a guess
    // based on a question's position, its exercise number or a shared answer.
    if (question.answer?.length) {
      if (
        own.length !== 1 ||
        !open ||
        !isApprovedItem(
          { kind: 'item', unitId: String(open.item.contentUnitId), label: open.item.label },
          evidence,
        ) ||
        !keyedOnReference(question, open.reference) ||
        recordConflict(
          { analysis: question.analysis ?? undefined },
          open.reference.question,
          formatGuideAnswer(open.item.answer),
        )
      )
        invalid++;
    }
    if (open || (own.length === 0 && !isForeign(entry, listed))) turns += 1;
  }
  // Without its number, which is nothing the exercise gives.
  const pictured = (outline?.keyPoints ?? []).filter((point) =>
    needsFigure(withoutNumber(point)),
  ).length;
  const lost = Math.max(0, due - turns);
  return { lost, pictured, others, ...(invalid > 0 && { invalid }) };
}

/**
 * The episodes about exercises alone that the engine never put an attempt before, because
 * their role says they solve nothing: a group's episode that was turned into something else. A
 * worked example without one is the engine's own decision: it had no question to put.
 */
export function groupsWithoutAttempt(
  outlines: readonly SceneOutline[],
  book: Pick<KafuoBookStructure, 'units'> | undefined,
  unitTexts: ReadonlyMap<string, string>,
): SceneOutline[] {
  const exercises = new Set(
    (book?.units ?? [])
      .filter(({ element }) => element === 'exercise')
      .map(({ contentUnitId }) => String(contentUnitId)),
  );
  return outlines.filter((outline) => {
    const units = (outline.sourceContentUnitIds ?? []).map(String);
    return (
      outline.type === 'whiteboard-episode' &&
      outline.teachingRole !== 'worked_example' &&
      units.length > 0 &&
      units.every((id) => exercises.has(id)) &&
      exerciseAttemptQuestions(units, { unitTexts, inlineQuestions: true }, undefined).length > 0
    );
  });
}

// ── An exercise set before its quiz ─────────────────────────────────────────────────

/** Lines of a board that can hold one question between them. */
const LINES_OF_A_QUESTION = 3;
/** The numbers and the names of points a text gives, which no rewording changes. */
const givensIn = (text: string): string[] =>
  westernDigits(text).match(/\d+(?:\.\d+)?|[A-Z]+/gu) ?? [];
const wordsIn = (text: string): string[] => folded(text).match(/\p{L}{3,}/gu) ?? [];

/** Whether some lines of a text, side by side, set this item of the book. */
function setsItem(
  text: string,
  reference: BoundReference,
  own: string,
  evidence: AssessmentEvidence,
): boolean {
  const lines = text.split('\n').filter((line) => line.trim() !== '');
  const givens = givensIn(own);
  const words = givens.length > 0 ? [] : wordsIn(own);
  /** Cheap, before the full reading: what the item gives, or else half of its words. */
  const isNear = (set: string) => {
    const [shown, said] = [givensIn(set), wordsIn(set)];
    return (
      givens.every((given) => shown.includes(given)) &&
      words.filter((word) => said.includes(word)).length * 2 >= words.length
    );
  };
  return lines.some((_, from) =>
    Array.from({ length: LINES_OF_A_QUESTION }, (_line, more) =>
      lines.slice(from, from + more + 1).join('\n'),
    ).some((set) => isNear(set) && asks(set, reference, evidence)),
  );
}

/**
 * The unsolved applications of a quiz whose own printed question is already set on this board.
 * An example or a check of the episode that prints the same question is no such exercise.
 */
export function exercisesSetOn(
  binding: QuizBinding,
  scene: { content?: unknown },
  outline: SceneOutline | undefined,
  evidence: AssessmentEvidence,
): BoundAssessment[] {
  const references = currentEvidence(binding, evidence) ?? [];
  const board = boardSteps(scene)
    .flatMap(({ ink }) => ink)
    .join('\n');
  return binding.items.filter(({ priority, identity }, index) => {
    const reference = references[index];
    if (priority !== 1 || identity.kind !== 'item' || !reference) return false;
    if (!('element' in reference.item) || reference.item.element !== 'exercise') return false;
    const own = printedOf(reference.item, evidence)?.own;
    if (!own || !setsItem(board, reference, own, evidence)) return false;
    return ![...evidence.unitTexts].some(
      ([id, text]) =>
        id !== identity.unitId &&
        outline !== undefined &&
        cites(outline, id) &&
        (flat(text).includes(flat(own)) || setsItem(text, reference, own, evidence)),
    );
  });
}
