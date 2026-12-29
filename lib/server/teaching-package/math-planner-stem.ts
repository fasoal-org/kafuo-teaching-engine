/**
 * Mathematics Planner V3 only: a quiz question on a book item is the book's own question (owner
 * decision, 23 December 2026).
 *
 * The model used to word it anew, and code then had to prove that the new words ask the same
 * item, which it often cannot. The book prints the question, so the server puts it there: the
 * instruction the item stands under, its givens and its own words. The model writes the options
 * and the explanation. A printed fact and a conceptual passage have no question in the book, so
 * theirs stays the model's.
 */
import { renderLatexToHtml, renderQuizMathText } from '@/lib/quiz/math-text';
import {
  referenceNamedBy,
  type CheckQuizReference,
  type QuestionIdentity,
} from '@/lib/server/teaching-package/check-quiz-keys';
import { normalizeDigits } from '@/lib/server/teaching-package/learner-first-source';
import { taskConflict } from '@/lib/server/teaching-package/math-planner-agreement';
import type {
  AssessmentEvidence,
  BoundReference,
} from '@/lib/server/teaching-package/math-planner-evidence';
import { askedReference } from '@/lib/server/teaching-package/math-planner-identity';
import {
  bareText,
  printedNumberOf,
  westernDigits,
} from '@/lib/server/teaching-package/math-planner-items';
import type { QuizQuestion } from '@/lib/types/stage';

// ── The printed words, ready for a learner ──────────────────────────────────────────

/** What a learner would see as code: the page keeps its mathematics as bare TeX. */
const TEX = /\\[A-Za-z{}]|[\^{}]|(?<!_)_(?!_)/u;
/** Mathematics the page already sets apart, and what may be: two prices stand like «$…$» too. */
const SET_APART = /\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]|\$\$[^$]+\$\$|\$[^$\n]+\$/gu;
/**
 * One piece of a formula: an environment, a command, a mark that is no Arabic word, an
 * Arabic-Indic number, or one Arabic letter that an operator, a power, a coefficient or the
 * brackets of a function («f(س)», «د(س) =») show to be a variable. «و» only joins two formulas.
 */
const PIECE =
  /\\begin\s*\{(\w+\*?)\}[\s\S]*?\\end\s*\{\1\}|\\[A-Za-z]+|\\[^\n]|[^\u0600-\u06FF\n\\]|[\u0660-\u0669\u06F0-\u06F9٫٬٪]|(?<![\u0621-\u065F\u0670])(?!و)[\u0621-\u064A](?![\u0621-\u065F\u0670])(?:(?<=\p{Nd}[\u0621-\u064A])|(?<=[+\-−×÷*/=<>≤≥^][^\S\n]*[\u0621-\u064A])|(?=[^\S\n]*[+\-−×÷*/=<>≤≥^_])|(?<=(?:(?<![A-Za-z])[A-Za-z]|(?<![\u0621-\u065F\u0670])(?!و)[\u0621-\u064A])[^\S\n]*\([^\S\n]*[\u0621-\u064A])(?=[^\S\n]*\))|(?=\([^\S\n]*(?:[A-Za-z]|[\u0621-\u064A]|\p{Nd}+)[^\S\n]*\)[^\S\n]*[=<>≤≥]))/uy;
/** The parser's own English description of a picture. It is no word of an Arabic book. */
const PICTURE_WORDS = /(?:(?<![\\A-Za-z])[a-z]{3,}\s+){3}/u;

/** Where the group that opens at `from` closes, or -1. It can hold Arabic («\text{سم}»). */
function groupEnd(text: string, from: number): number {
  let depth = 0;
  for (let at = from; at < text.length; at += 1) {
    if (text[at] === '\\') at += 1;
    else if (text[at] === '{') depth += 1;
    else if (text[at] === '}' && (depth -= 1) === 0) return at + 1;
  }
  return -1;
}

/** Where the run of formula pieces that starts at `from` ends. */
function runEnd(text: string, from: number): number {
  let at = from;
  while (at < text.length) {
    if (text[at] === '{') {
      const end = groupEnd(text, at);
      if (end < 0) return at;
      at = end;
      continue;
    }
    PIECE.lastIndex = at;
    const piece = PIECE.exec(text);
    if (!piece) return at;
    at += piece[0].length;
  }
  return at;
}

const count = (text: string, mark: string) => text.split(mark).length - 1;

/** The formula of a run, without the sentence's marks, brackets and units around it. */
function formulaIn(run: string): { from: number; to: number } {
  let [from, to] = [0, run.length];
  for (;;) {
    const text = run.slice(from, to);
    const before = /^(?:[\s,.:;"']+|[a-z]{2,}(?=\s))/u.exec(text)?.[0].length;
    // «\ » is a space of the formula, and «\,» is another.
    const after = /(?:(?<!\\)[\s,.:;"']|_{2,}|(?<=\s)[a-z]{2,})$/u.exec(text)?.[0].length;
    if (text === '') return { from, to };
    // Square brackets count too: «[2, 5)» opens and closes.
    const open = count(text, '(') + count(text, '[') - count(text, ')') - count(text, ']');
    if (before) from += before;
    else if (after) to -= after;
    else if (text.startsWith('(') && open > 0) from += 1;
    // Brackets around words of the sentence: «(أ) x^2», «x^2 (بالأمتار)».
    else if (text.startsWith(')') && open < 0) from += 1;
    else if (/\s\($/u.test(text) && open > 0) to -= 1;
    else if (/(?<!\\)\)$/u.test(text) && open < 0) to -= 1;
    else return { from, to };
  }
}

const RELATION = '[=<>≤≥≈≠]|\\\\(?:leq?|geq?|neq?|lt|gt|approx|cong|sim|equiv)(?![A-Za-z])';
const OPERATION = '[×÷*/]|\\+(?=\\s)|\\\\(?:times|cdot|div|cup|cap)(?![A-Za-z])';
const OPENS_WITH_RELATION = new RegExp(`^\\s*(?:${RELATION})`, 'u');
const OPENS_CUT = new RegExp(`^\\s*(?:[\\^_]|${OPERATION})`, 'u');
const ENDS_CUT = new RegExp(`(?:(?<!\\^)[+\\-−]|[\\^_]|${RELATION}|${OPERATION})\\s*$`, 'u');
const ENDS_WITH_RELATION = new RegExp(`(?:${RELATION})\\s*$`, 'u');
const ANSWER_PLACE = /^\s*(?:[؟?]|_{2,}|\.{2,}|…)/u;
/** Braces that group nothing vanish when they are drawn: «A = {1, 2}» would lose its set. */
const LOST_BRACES = /(?:^|[^\p{Nd}A-Za-z}\]^_\\{\s])\s*\{/u;
const ENDS_WITH_A_LETTER = /(?<![\u0621-\u065F\u0670])(?!و)[\u0621-\u064A]\s*$/u;
const ENDS_WITH_A_WORD = /[\u0621-\u064A][\u064B-\u0652]*[\u0621-\u064A][\u064B-\u0652]*\s*$/u;

/** «1) x^2», «(d \overline{AB}»: a label, printed with one bracket, that no operator follows. */
const LABEL_IN_A_ROW =
  /(?<![\p{L}\p{N}(])(?:\((?:\p{Nd}{1,3}\s?[A-Ha-h]?|[A-Za-z])(?=\s|$)|(?:\p{Nd}{1,3}\s?[A-Ha-h]?|[A-Za-z])\)(?=\s))(?!\s*(?:[+×÷*/=<>≤≥^,)]|[-−]\s))/gu;
const areClosed = (text: string, open: string, close: string): boolean => {
  let depth = 0;
  for (const mark of text) {
    if (open.includes(mark)) depth += 1;
    else if (close.includes(mark) && (depth -= 1) < 0) return false;
  }
  return depth === 0;
};
/** Whether a round bracket of the formula has its other half outside. «[2, 5)» is an interval. */
const splitsABracket = (formula: string): boolean =>
  [formula, formula.replace(LABEL_IN_A_ROW, ' ')].every(
    (text) => !areClosed(text, '(', ')') && !areClosed(text, '([', ')]'),
  );
/** «د (س + ١) = x^2», «د(س) × x^2»: the function's own letter stands outside. «أ(2, 3)» is a point. */
const losesItsFunction = (formula: string, before: string): boolean =>
  (/^\s*\([^(),،]*\)\s*[=<>≤≥]/u.test(formula) && ENDS_WITH_A_LETTER.test(before)) ||
  (/^\([^(),،]*\)/u.test(formula) && /\S$/u.test(before) && ENDS_WITH_A_LETTER.test(before));

/**
 * Whether a part of the formula stands outside it: its base, or an operand of its first or last
 * operator. «ميله = \frac{1}{2}» opens with a relation to a word, which is no operand, and
 * «\frac{1}{2} + 1 = ؟» ends with one to the place of the answer.
 */
const isCut = (formula: string, before: string, after: string): boolean =>
  OPENS_CUT.test(formula) ||
  (ENDS_CUT.test(formula) && !(ENDS_WITH_RELATION.test(formula) && ANSWER_PLACE.test(after))) ||
  LOST_BRACES.test(formula) ||
  splitsABracket(formula) ||
  losesItsFunction(formula, before) ||
  (OPENS_WITH_RELATION.test(formula) && !ENDS_WITH_A_WORD.test(before));

const OPERATOR = '[^\\S\\n]*[+\\-−×÷*/=<>≤≥^_][^\\S\\n]*';
/** An operator of the sentence between a drawn formula and its other operand. */
const JOINED_OUTSIDE = new RegExp(
  `(?:\\\\[)\\]]|\\$\\$)${OPERATOR}(?:[\\p{Nd}A-Za-z(]|\\\\[([]|[\\u0621-\\u064A](?![\\u0621-\\u064A]))` +
    `|[\\p{Nd}A-Za-z)]${OPERATOR}\\\\[([]`,
  'u',
);
const CODE = /\\|[\^{}]|(?<!_)_(?!_)/u;
export const hasMathCode = (text: string): boolean => CODE.test(text);
export const hasUndrawnMath = (text: string): boolean => hasMathCode(text.replace(SET_APART, ''));
/** «$5»: money, and no mark of a formula. */
const PRICE = /(?<![\p{Nd}$])\$(?=\p{Nd})/gu;

/**
 * Whether the page itself leaves code in the learner's words. It is asked about the whole text,
 * and once more in Arabic digits, which a quiz takes after its checks when its lesson has them.
 */
const leavesCode = (shown: string): boolean =>
  [shown, normalizeDigits(shown, 'arabic-indic')].some((text) => {
    const plain = renderQuizMathText(text)
      .flatMap((segment) => (segment.type === 'text' ? [segment.value] : []))
      .join('\n');
    if (CODE.test(plain)) return true;
    return count(plain, '$') === 1
      ? !/\$\s?\p{Nd}|\p{Nd}\s?\$/u.test(plain)
      : plain.replace(PRICE, '').includes('$');
  });

/** Whether the page draws «$…$» as one formula. It reads fewer of them than of «\(…\)». */
const isDrawnInDollars = (text: string): boolean => {
  const segments = renderQuizMathText(text);
  return segments.length === 1 && segments[0]!.type === 'math';
};

/**
 * The text with each bare formula set apart, or null when one of them cannot be drawn whole.
 * `before` is what is already shown before it.
 */
function withFormulasSetApart(text: string, before: string): string | null {
  let shown = '';
  let at = 0;
  while (at < text.length) {
    const end = runEnd(text, at);
    if (end === at) {
      if (TEX.test(text[at]!)) return null;
      shown += text[at];
      at += 1;
      continue;
    }
    const run = text.slice(at, end);
    at = end;
    if (!TEX.test(run)) {
      shown += run;
      continue;
    }
    const { from, to } = formulaIn(run);
    const formula = run.slice(from, to);
    const around = run.slice(0, from) + run.slice(to);
    const words = [before + shown + run.slice(0, from), run.slice(to) + text.slice(end)] as const;
    // «(العدد) - x^2»: what the minus takes from stands outside.
    const isTaken = /\)\s*$/u.test(run.slice(0, from)) && /^[-−]\s/u.test(formula);
    if (TEX.test(around) || isTaken || isCut(formula, ...words)) return null;
    if (renderLatexToHtml(formula) === null) return null;
    shown += `${run.slice(0, from)}\\(${formula}\\)${run.slice(to)}`;
  }
  return shown;
}

/**
 * A printed question as a learner reads it: every word as the book prints it, and its formulas
 * set apart so that they are drawn. Null when that cannot be done.
 *
 * A formula the page draws in «$…$» is set apart as «\(…\)»: in Arabic digits the page would no
 * longer read the first. One it does not draw as printed is not repaired.
 */
export function shownQuestion(printed: string): string | null {
  const text = printed.trim();
  if (text === '' || /^[)\]،,:؛]/u.test(text)) return null;
  if (/[\u0621-\u064A]/u.test(text) && PICTURE_WORDS.test(text)) return null;
  let shown = '';
  let at = 0;
  for (const apart of [...text.matchAll(SET_APART), null]) {
    const between = withFormulasSetApart(text.slice(at, apart?.index), shown);
    if (between === null) return null;
    shown += between;
    if (!apart) break;
    const [printedFormula] = apart;
    at = apart.index + printedFormula.length;
    const inDollars = /^\$[^$]/u.test(printedFormula);
    const formula = printedFormula.replace(/^(?:\\[([]|\$\$?)|(?:\\[)\]]|\$\$?)$/gu, '');
    if (inDollars && !isDrawnInDollars(printedFormula)) {
      // Two prices and the words between them, or a formula the page does not read.
      if (TEX.test(formula)) return null;
      shown += printedFormula;
      continue;
    }
    if (isCut(formula, shown, text.slice(at)) || renderLatexToHtml(formula) === null) return null;
    shown += inDollars ? `\\(${formula}\\)` : printedFormula;
  }
  return JOINED_OUTSIDE.test(shown) || leavesCode(shown) ? null : shown;
}

/** A text without its formatting: how its formulas are set apart, spaces, marks and digits. */
const comparable = (text: string): string =>
  bareText(westernDigits(text))
    .replace(/[\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/gu, '')
    .replace(/(?<=\d)٫(?=\d)/gu, '.')
    .replace(/[−–—‑‒﹣－]/gu, '-')
    .replace(
      /\\\(([\s\S]*?)\\\)|\\\[([\s\S]*?)\\\]|\$\$([^$]+)\$\$/gu,
      (_all, inline?: string, block?: string, dollars?: string) =>
        ` ${inline ?? block ?? dollars ?? ''} `,
    )
    .replace(/\$[^$\n]+\$/gu, (one) => (isDrawnInDollars(one) ? ` ${one.slice(1, -1)} ` : one))
    .replace(/\s+/gu, ' ')
    .trim()
    // A space says something between two words or two numbers only.
    .replace(/ (?!(?<=\p{L} )\p{L}|(?<=\p{Nd} )\p{Nd})/gu, '');

/**
 * Whether a live question is the approved display text of its item, formatting and digits
 * aside. A sign, an operator or another word makes it a changed question, and so does an item
 * that has no display text.
 */
export function isShownQuestion(live: string, printed: string): boolean {
  const shown = shownQuestion(printed);
  if (shown === null) return false;
  const said = comparable(live);
  return said === comparable(shown) || said === comparable(printed);
}

/**
 * The question a bound book item is asked with, or null when its printed words do not make one:
 * they give values and ask nothing («x ≤ −3»), or cannot be shown. Such an item is never offered.
 */
export function bookQuestionOf(
  reference: BoundReference,
  evidence: AssessmentEvidence,
): string | null {
  const shown = reference.question === null ? null : shownQuestion(reference.question);
  return shown !== null && askedReference(shown, reference, evidence) === 'bound' ? shown : null;
}

// ── A written quiz ──────────────────────────────────────────────────────────────────

/** Whether any of a quiz's questions is the book's own. */
const asksBookItems = (references: readonly CheckQuizReference[]) =>
  references.some(({ fact, question }) => fact === undefined && question !== null);

/** What the writer of such a quiz is told besides its references. The wording is approved. */
export const bookQuestionDirective = (references: readonly CheckQuizReference[]): string | null =>
  asksBookItems(references)
    ? 'For each ITEM entry with a Book question, copy the complete Book question into "question". The learner will see that exact text. Use its givens, units and requested result for every option and for the explanation. Explain why the keyed option answers that question. Leave FACT entries under the printed-fact rules above.'
    : null;

/** The values a text prints, without their signs. «²» is 2, and «1,500» is 1500 as well as two. */
const valuesIn = (text: string): string[] =>
  westernDigits(
    // «5²» and «11½» are two values each.
    text.replace(/(?<![⁰¹²³⁴-⁹₀-₉])(?=[⁰¹²³⁴-⁹₀-₉¼-¾⅐-⅞])/gu, ' ').normalize('NFKC'),
  )
    .replace(/(?<=\d)٫(?=\d)/gu, '.')
    .match(/\d+(?:\.\d+)?/gu)
    ?.map((value) => String(Number(value))) ?? [];
const joinedThousands = (text: string) =>
  westernDigits(text).replace(/(?<=\d)[,،٬](?=\d{3}(?!\d))/gu, '');

const oneNotation = (text: string) =>
  westernDigits(text)
    .normalize('NFKC')
    .replace(/[−–—‑‒]/gu, '-')
    .replace(/(?<=\d)٫(?=\d)/gu, '.');

/** A value with the minus printed before it, or the word that says one. */
const SIGNED =
  /(?:(-)\s*(?:\\[dt]?frac\s*\{\s*|[({]\s*)?|(سالب|negative|minus)\s+)?(\d+(?:\.\d+)?)/gu;
/** What a minus takes away from: after one of these it is no sign. */
const TAKEN_FROM =
  /(?:[\d)}\]°%]|(?<![A-Za-z])[A-Za-z]|(?<![\u0621-\u064A])(?!و)[\u0621-\u064A])$/u;
/** Words that say a negative number without its sign: «انخفضت 5 درجات». */
const SAYS_LESS = /انخفض|هبط|نقص|تناقص|خسر|خسار|تحت|سحب|نزل|سالب/u;

/** The signs each value is printed with. A subtraction is either: «5 - 3» takes 3 from 5. */
function signsIn(text: string): Map<string, Set<'+' | '-'>> {
  const read = oneNotation(text);
  const signs = new Map<string, Set<'+' | '-'>>();
  for (const match of read.matchAll(SIGNED)) {
    const [, minus, said, value] = match;
    const key = String(Number(value));
    const known = signs.get(key) ?? new Set<'+' | '-'>();
    const isTaken = minus && TAKEN_FROM.test(read.slice(0, match.index).trimEnd());
    if (isTaken || !(minus || said)) known.add('+');
    if (minus || said) known.add('-');
    signs.set(key, known);
  }
  return signs;
}

/**
 * Whether the question gives a value a sign that the book never prints it with. A term moved
 * over in an equation turns its sign and changes nothing: `taskConflict` judges those.
 */
function changesASign(said: string, printed: string): boolean {
  if (said.includes('=') && printed.includes('=')) return false;
  const theirs = signsIn(printed);
  return [...signsIn(said)].some(([value, signs]) => {
    const own = theirs.get(value);
    if (!own || signs.size > 1) return false;
    return signs.has('-') ? !own.has('-') : !own.has('+') && !SAYS_LESS.test(bareText(said));
  });
}

/** Three numbers or more in a row are data: «2، 4، 4 و 6». */
const DATA_ROW = /-?\d+(?:\.\d+)?(?:\s*(?:[,،;؛]\s*(?:و\s*)?|و\s*)-?\d+(?:\.\d+)?){2,}/gu;
const longestRow = (text: string): number[] =>
  [...oneNotation(text).matchAll(DATA_ROW)]
    .map(([row]) => (row.match(/-?\d+(?:\.\d+)?/gu) ?? []).map(Number).sort((a, b) => a - b))
    .reduce((longest, row) => (row.length > longest.length ? row : longest), []);

/** Whether the same data stand there with one of them repeated more or fewer times. */
function repeatsOtherwise(said: string, printed: string): boolean {
  const [row, own] = [longestRow(said), longestRow(printed)];
  const values = (list: number[]) => [...new Set(list)].join(' ');
  return row.length > 0 && values(row) === values(own) && row.join(' ') !== own.join(' ');
}

/** Whether the question certainly is another task than the printed one. */
const contradicts = (said: string, printed: string): boolean =>
  taskConflict(said, printed) !== null ||
  changesASign(said, printed) ||
  repeatsOtherwise(said, printed);

/**
 * Whether the model wrote its options and its explanation for another exercise: its question
 * contradicts the book's, prints a value the book's does not, or is the question of another item
 * of the quiz. An unusual wording alone never says so. The contradiction is read first: the
 * reader of wordings can take a changed sign for the same question.
 */
function isOfAnotherItem(
  question: QuizQuestion,
  reference: CheckQuizReference,
  references: readonly CheckQuizReference[],
  identityOf: QuestionIdentity,
): boolean {
  const stem = question.question ?? '';
  const asks = (other: CheckQuizReference) => identityOf(stem, other, question) === 'bound';
  // A writer may open with the item's own number: «(18) …», «12c) …».
  const label = /^\s*\(?\s*(\d{1,3})\s?(?:[A-Za-z]|[\u0621-\u064A])?\s*\)/u.exec(
    westernDigits(stem),
  );
  const { item } = reference;
  const isOwn = label && 'label' in item && printedNumberOf(item) === Number(label[1]);
  const said = isOwn ? stem.slice(label[0].length) : stem;
  if (contradicts(said, reference.question!)) return true;
  if (asks(reference)) return false;
  const printed = new Set(
    [reference.question!, joinedThousands(reference.question!)].flatMap(valuesIn),
  );
  const isPrinted = (text: string) => valuesIn(text).every((value) => printed.has(value));
  return (
    (!isPrinted(said) && !isPrinted(joinedThousands(said))) ||
    references.some((other) => other !== reference && !other.fact && asks(other))
  );
}

/**
 * The questions with the book's own words in place of the model's. One written for another
 * exercise stays as it was, so that the key check refuses it.
 */
export function withBookQuestions(
  questions: readonly QuizQuestion[],
  references: readonly CheckQuizReference[],
  identityOf: QuestionIdentity,
): QuizQuestion[] {
  return questions.map((question) => {
    const reference = referenceNamedBy(question, references);
    if (!reference || reference.fact || reference.question === null) return question;
    const shown = shownQuestion(reference.question);
    return shown === null || isOfAnotherItem(question, reference, references, identityOf)
      ? question
      : { ...question, question: shown };
  });
}
