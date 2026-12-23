/**
 * One printed book item, cut from its Content Unit with nothing of a sibling in it.
 *
 * The mathematics Planner V3 reads an item in four places: the pool that authorizes it, the
 * evidence its quiz is written from, the check of what a written question asks, and the
 * exercise group that solves it. All four use the range below. An item whose boundary cannot
 * be proved has no range, so it is never read as its whole unit: a held or reserved subpart
 * would come with it.
 *
 * The engine's own reader (`exerciseQuestionText`) says which lines belong to a question. It
 * is asked for the whole question only: for a part it cannot find it returns every part, and
 * of a question's setup it keeps the first line alone. The parts are cut here, on the printed
 * lines themselves.
 */
import { createHash } from 'node:crypto';

import { exerciseQuestionText } from '@/lib/server/teaching-package/attempt-quizzes';
import {
  guideItemOwnText,
  parseGuideLabel,
  type ResolvedGuideItem,
} from '@/lib/server/teaching-package/guide-answers';
import {
  checkItemLabels,
  exerciseQuestionNumbers,
  splitInlineQuestions,
} from '@/lib/server/teaching-package/hidden-step-types';
import {
  hasTaskMarker,
  hasTeachingContent,
  SIDE_NOTE_OPENING_TASK_VERBS,
  SIDE_NOTE_TASK_VERBS,
} from '@/lib/server/teaching-package/whiteboard-profile-coverage';
import { canonicalJson } from '@/lib/server/tutor/canonical-json';
import type { KafuoTeacherGuideItem } from '@/lib/types/teaching-package';

/**
 * The code a quiz without a valid binding is reported under. It stands here because the
 * modules that judge a quiz (`math-planner-assessment.ts`) reach `outline-correction.ts`
 * through their own imports: a constant that file reads while it loads must come from a
 * module that does not.
 */
export const ASSESSMENT_BINDING_INVALID = 'ASSESSMENT_BINDING_INVALID';

/**
 * A short digest: identity and evidence are compared by it, never shown or logged. The same
 * value read back from the database can hold its keys in another order.
 */
export const shortDigest = (value: unknown) =>
  createHash('sha256').update(canonicalJson(value)).digest('hex').slice(0, 10);

export const westernDigits = (text: string) =>
  text
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0));

/** Without diacritics or the tatweel: only for matching, never for what is sent. */
export const bareText = (text: string) => text.replace(/[\u064B-\u0652\u0670\u0640]/gu, '');

/** What one item prints. */
export interface PrintedItem {
  /** The item as a learner reads it: the instruction and setup it shares, then its own words. */
  text: string;
  /** Its own words only, without its label and without anything it shares. */
  own: string;
}

/** An item as the resolved guide names it. */
export type ItemRef = Pick<ResolvedGuideItem, 'element' | 'number' | 'letter' | 'label'>;
/** A raw record of the guide, whatever its status. */
export type GuideSibling = Pick<KafuoTeacherGuideItem, 'label' | 'status'> &
  Partial<Pick<KafuoTeacherGuideItem, 'answer'>>;

/** A doubtful or changed record, or a settled one a person left without an answer. */
export const isHeldRecord = (record: GuideSibling) =>
  record.status === 'doubtful' ||
  record.status === 'changed' ||
  (record.status === 'settled' && record.answer === undefined);

/** The question an item is printed under. The guide drops it for a one-question unit. */
export const printedNumberOf = (item: Pick<ItemRef, 'number' | 'label'>): number | null =>
  item.number ?? parseGuideLabel(item.label).number;

export const folded = (text: string) =>
  bareText(westernDigits(text))
    .replace(/[أإآٱ]/gu, 'ا')
    .replace(/ة/gu, 'ه')
    .replace(/ى/gu, 'ي');

/** Words as a pattern source, with the marks a line may carry between their letters. */
const mark = '[\\u064B-\\u0652\\u0670\\u0640]*';
const loose = (words: string) =>
  words
    .split(' ')
    .map((word) => [...word].map((letter) => letter + mark).join(''))
    .join('\\s+');

// ── References to an example ────────────────────────────────────────────────────────

/** What a page prints above or beside an item to say which example it applies. */
export type ExampleReference =
  /** It prints none. */
  | { status: 'none' }
  | { status: 'read'; numbers: number[] }
  /**
   * It prints one, and which example it names is not certain. `unplaced`: the page prints one,
   * and where the item stands on the page is not known. `ofLesson`: the page names the lesson
   * that prints the example. It is this lesson's only when the numbers are the same.
   */
  | {
      status: 'unreadable';
      unplaced?: true;
      ofLesson?: { lesson: string; numbers: number[] };
    };

const UNREADABLE: ExampleReference = { status: 'unreadable' };

const TAG =
  /<\/?(?:b|i|u|em|strong|span|p|div|sup|sub|table|thead|tbody|tr|td|th|li|ul|ol|br|font|h[1-6]|a|mark|small|center)(?:\s+[\w:-]+\s*=\s*(?:"[^"\n]*"|'[^'\n]*'|[^\s"'<>]+))*\s*\/?>/giu;
/**
 * A text without tags and marks of direction, each as spaces of its own length, so that every
 * place on a line stays where it was. A tag that ends a line ends it here, a cell is a cell.
 */
const plainText = (text: string) =>
  text
    // A joiner inside a word prints nothing at all.
    .replace(/[\u200C\u200D\u00AD]/gu, '')
    .replace(TAG, (tag) => {
      // «a <b> c»: one letter is a tag only when it is closed as one.
      const letter = /^<([a-z])>$/iu.exec(tag)?.[1];
      if (letter && !text.toLowerCase().includes(`</${letter.toLowerCase()}>`)) return tag;
      return (
        /^<(?:br|\/(?:p|div|tr|li|h\d))\b/iu.test(tag)
          ? '\n'
          : /^<\/?t[dh]\b/iu.test(tag)
            ? '|'
            : ' '
      ).padEnd(tag.length);
    })
    .replace(/&nbsp;/giu, (space) => ' '.repeat(space.length))
    .replace(/[\u200B\u200E\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/gu, ' ');

const any = (...words: string[]) => words.map(loose).join('|');
const EXAMPLE_WORD = `${any('مثالان', 'مثالين', 'مثال', 'أمثلة', 'امثلة')}|[Ee]xamples?|EXAMPLES?`;
/** What may stand before the word when the whole line only names an example. */
const PRACTICE_ON = `(?:${any('تمارين', 'تدريبات', 'تدريب', 'أسئلة', 'تطبيقات', 'تطبيق')})(?:\\s+${loose('على')})?`;
const LEADS_TO_IT = `(?:${any('انظر', 'انظر إلى', 'راجع', 'ارجع إلى', 'كما في', 'على غرار', 'في', 'على', 'استعمل', 'استخدم')}|${PRACTICE_ON}|[Ss]ee|[Uu]se|[Ff]or|[Aa]s in)\\s+`;
const JOINED_TO_IT = `[وف]?(?:${any('كال', 'بال', 'لل', 'ال', 'ك', 'ب', 'ل')})?`;
/**
 * The word that opens a line, after the section's own title or a bracket. The definite article
 * sets a reference («المثال 2») apart from an example's own title («مثال 2»).
 */
const REFERENCE_OPENING = new RegExp(
  `^[^\\p{L}\\p{N}(\\[]*(?:(?:${loose('تأكد')}|${loose('تدرب')}(?:\\s+${loose('وحل المسائل')})?)[^\\p{L}\\p{N}(\\[]*)?([(\\[]?)\\s*(${LEADS_TO_IT})?(${JOINED_TO_IT})(${EXAMPLE_WORD})(?!\\p{L})`,
  'u',
);
/** A question's own label after a reference («41)», «(12 »), where the reference has to end. */
const QUESTION_LABEL = /(?<![\d.,،٫]\s*)(?<!\p{L})\(?\s*\d{1,3}\s*\)|\(\s*\d{1,3}(?=\s)/u;
/** A line that opens a question of its own («7) …», «(7 …», «7. …»). */
const opensQuestion = (line: string) =>
  /^\(?\s*\d{1,3}\s*[).]|^\(\s*\d{1,3}\s/u.test(westernDigits(line).trimStart());
/** An instruction several questions share: only such a line may follow a bracketed number. */
const SHARED_INSTRUCTION = /[:：]\s*$|مما يأتي|فيما يأتي|الآتي/u;

interface PrintedReference {
  /** The examples it names, or null when they cannot be told. */
  numbers: number[] | null;
  /** Its own words, without the marks around them. */
  name: string;
  /** Where the line goes on after it. */
  end: number;
  /** Nothing else is on its line, and it stands in brackets or after a word that leads to it. */
  alone?: 'in brackets' | 'led to';
  /** The lesson it names beside the example, by its printed number («2-3»). */
  lesson?: string;
}

const A_PAGE =
  '(?:(?:من|في|على|on)\\s+)?(?:(?:ال)?صفح[ةه]|ص\\s*\\.?|[Pp]age|[Pp]\\.)\\s*(\\d{1,3})(?:[-–]\\d{1,3})?';
const A_LESSON =
  '(?:(?:من|في|of|in)\\s+)?(?:(?:ال)?درس|[Ll]esson)\\s*(\\d{1,2}\\s*[-–]\\s*\\d{1,2})';
/** Where the book says an example is printed: «المثال 1 ص 45», «المثال 1، الدرس 2-3». */
const PLACE_BESIDE = new RegExp(
  `((?:${EXAMPLE_WORD})\\s*(?:رقم\\s*)?\\(?\\s*(\\d{1,3})(?:\\s*(?:[-–—,،&]|و)\\s*\\d{1,3})*\\s*\\)?)` +
    `(\\s*[,،\\-–—]?\\s*(?:\\(\\s*(?:${A_PAGE}|${A_LESSON})\\s*\\)|(?:${A_PAGE}|${A_LESSON})(?![\\p{L}\\d])))`,
  'gu',
);
const lessonNumber = (printed: string) => printed.replace(/\s*[-–]\s*/u, '-');

/** A line with such a place left blank, so that every other word stays where it was. */
function withoutPlace(line: string): { line: string; lesson?: string } {
  let lesson: string | undefined;
  let text = line;
  // «المثال 1، الدرس 2-3، ص 45»: one after the other.
  for (let turn = 0; turn < 2; turn += 1)
    text = text.replace(
      PLACE_BESIDE,
      (
        all,
        example: string,
        _number,
        _place,
        _page,
        inBrackets?: string,
        _bare?,
        named?: string,
      ) => {
        lesson ??= inBrackets ?? named;
        return example.padEnd(all.length);
      },
    );
  return { line: text, ...(lesson ? { lesson: lessonNumber(lesson) } : {}) };
}

/**
 * Whether a text prints a page beside an example's number. No unit carries its printed page, so
 * nothing proves that the example is this lesson's, and the paired one may not stand in for it.
 */
export const printsExamplePage = (text: string) =>
  [...westernDigits(plainText(text)).matchAll(PLACE_BESIDE)].some(
    (match) => (match[4] ?? match[6]) !== undefined,
  );

/** The number a lesson prints for itself on a line of its own («2-5»), when it prints just one. */
export function printedLessonNumber(openingTexts: readonly string[]): string | undefined {
  const found = new Set(
    openingTexts
      .flatMap((text) => westernDigits(plainText(text)).split('\n'))
      .flatMap((line) => {
        const printed = /^\s*(?:(?:ال)?درس\s*)?(\d{1,2}\s*[-–]\s*\d{1,2})\s*$/u.exec(line)?.[1];
        return printed ? [lessonNumber(printed)] : [];
      }),
  );
  return found.size === 1 ? [...found][0] : undefined;
}

/** A place beside an example in any other form: it may be another lesson's. */
const NAMES_ANOTHER_LESSON =
  /^\s*[,،\-–—(]?\s*(?:(?:من|في|of|in|on)\s+)?(?:(?:ال)?(?:درس|وحده|فصل|باب|صفحه)|ص|lesson|unit|chapter|page)(?!\p{L})/iu;

/** One, two or several examples, as the word itself says. */
const agrees = (word: string, count: number) =>
  /(?:مثال|example)$/iu.test(word)
    ? count === 1
    : /(?:امثله|examples)$/iu.test(word)
      ? count >= 2
      : count === 2;

/** The numbers printed from `from` on: a list, ranges in it, and where they end. */
function exampleNumbersAt(
  line: string,
  from: number,
  bracketed: boolean,
): { numbers: number[]; last: number; end: number } | null {
  const lead = /^[\s:：.\-–—]*(?:رقم\s*)?([(\[])?\s*(?=\d)/u.exec(line.slice(from));
  if (!lead) return null;
  const inner = lead[1] !== undefined;
  const numbers: number[] = [];
  let at = from + lead[0].length;
  let last = at;
  let separator = '';
  let ranges = false;
  for (;;) {
    // «3b»: the example's own part.
    const printed = /^(\d{1,3})(?:[a-hأبجد](?![\p{L}\p{N}]))?/u.exec(line.slice(at));
    if (!printed) return null;
    const after = line.slice(at + printed[0].length);
    if (!bracketed && !inner && /^\s*\)/u.test(after)) {
      // A number closed by a bracket nothing opened is the label of a question.
      if (numbers.length === 0 || !/\s/u.test(separator)) return null;
      break;
    }
    const number = Number(printed[1]);
    const previous = numbers.at(-1);
    if (number === 0 || (previous !== undefined && number <= previous)) return null;
    if (ranges && number - previous! >= 30) return null;
    for (let next = ranges ? previous! + 1 : number; next <= number; next += 1) numbers.push(next);
    last = at + printed[0].length;
    const joins = /^\s*(?:([-–—−]|إلى|الى|حتى)|[,،;؛/&]|و|أو|and)\s*(?=\d)/u.exec(after);
    if (!joins) break;
    separator = joins[0];
    ranges = joins[1] !== undefined;
    at = last + separator.length;
  }
  if (bracketed || inner) {
    const close = /^\s*[)\]]/u.exec(line.slice(last));
    if (!close && line.slice(last).trim() !== '') return null;
    if (inner && !bracketed) last += close?.[0].length ?? 0;
    if (close && bracketed) at = last + close[0].length;
    else at = last;
  } else at = last;
  const rest = line.slice(at);
  // «2.5», «2أوجد», «2x»: the number goes on.
  if (/^(?:[\p{L}\p{N}]|[.,،٫]\d)/u.test(rest)) return null;
  const marks = /^\s*[:：.،,؛;\-–—]*/u.exec(rest)![0];
  const next = rest.slice(marks.length);
  if (/^\s*(?:[=+×*<>÷^_؟?٫%°]|\d(?!\d{0,2}\s*(?:\)|[.\-–]\s)))/u.test(next)) return null;
  // «المثال (4) برهان: …»: the example's number may be lost and this one the question's.
  if (inner && next.trim() !== '' && !SHARED_INSTRUCTION.test(next) && !QUESTION_LABEL.test(next))
    return null;
  return { numbers, last, end: at + marks.length };
}

/**
 * The reference that opens a line, or null when none does. Without the article a number has to
 * follow the word («مثال 2», never «مثال على ذلك»). After a word that leads to it («انظر المثال
 * 2», «للمثال 2») the line has to end with it: more words can say anything about that example,
 * and {@link mentionsAnExample} finds them. `articleOnly` takes the plain form alone.
 */
function referenceAt(raw: string, articleOnly: boolean): PrintedReference | null {
  const { line, lesson } = withoutPlace(westernDigits(raw).replace(/\*\*|__/gu, '  '));
  const opening = REFERENCE_OPENING.exec(line);
  if (!opening) return null;
  const [all, bracket, lead, joinedTo, printed] = opening;
  const joint = folded(joinedTo!);
  const led = lead !== undefined || !['', 'ال'].includes(joint);
  if (articleOnly && (led || joint !== 'ال')) return null;
  const from = all.length;
  const rest = line.slice(from);
  if (joint !== 'ال' && !/^\s*(?:[:：.\-–—]\s*)?(?:رقم\s*)?[(\[]?\s*\d/u.test(rest)) return null;
  const start = from - printed!.length - joinedTo!.length;
  const found = exampleNumbersAt(line, from, bracket !== '');
  // «المثال 1 من الدرس 3», «المثال 1، الوحدة 2»: it may be another lesson's.
  const read = found && !NAMES_ANOTHER_LESSON.test(folded(line.slice(found.end))) ? found : null;
  const blank = read !== null && line.slice(read.end).trim() === '';
  if (read && agrees(folded(printed!), read.numbers.length) && (!led || blank))
    return {
      numbers: read.numbers,
      name: raw.slice(start, read.last).trim(),
      end: read.end,
      ...(lesson ? { lesson } : {}),
      ...(blank && (led || bracket !== '')
        ? { alone: led && bracket === '' ? ('led to' as const) : ('in brackets' as const) }
        : {}),
    };
  if (led) return null;
  const label = QUESTION_LABEL.exec(rest);
  return {
    numbers: null,
    name: raw.slice(start, from).trim(),
    end: from + (label?.index ?? 0),
    ...(bracket !== '' && /^[^()[\]]*[)\]]?[\s:：.،]*$/u.test(rest)
      ? { alone: 'in brackets' as const }
      : {}),
  };
}

const referenceOf = ({ numbers, lesson }: PrintedReference): ExampleReference => {
  if (!numbers) return UNREADABLE;
  return lesson
    ? { status: 'unreadable', ofLesson: { lesson, numbers } }
    : { status: 'read', numbers };
};

/** «… إن أمكن: (المثالان 1, 2)», «… (انظر المثال 5)»: one in brackets that closes a line. */
const CLOSING_REFERENCE = new RegExp(
  `[(\\[]\\s*(?:${LEADS_TO_IT})?${JOINED_TO_IT}(?:${EXAMPLE_WORD})(?!\\p{L})[^()\\[\\]\\n]*[)\\]](?=\\s*[.:،]?\\s*(?:$|\\())`,
  'gmu',
);
const closingReferencesOf = (text: string): ExampleReference[] =>
  [...text.matchAll(CLOSING_REFERENCE)].flatMap((match) => {
    const found = referenceAt(match[0], false);
    return found ? [referenceOf(found)] : [];
  });
const withoutClosingReferences = (text: string) =>
  text.replace(CLOSING_REFERENCE, (words) => (referenceAt(words, false) ? '' : words)).trim();

const EXAMPLE_MENTION =
  /(?<!\p{L})[وف]?(كال|بال|لل|ال|ك|ب|ل)?(مثالان|مثالين|مثالا|مثال|امثله)(?!\p{L})/gu;
const ENGLISH_MENTION =
  /(?<![\p{L}\\])(?:ex[ae]mples?(?!\p{L})|exs?\.|exs?(?=\s*\(?\d)|e\.\s?g\.(?=\s*\(?\d))/giu;
/** «مثالك الثاني», «مثالي 2 و 1», «المثاليين 2 و 3»: with a number, no word for something else. */
const EXAMPLE_WITH_ENDING =
  /(?<!\p{L})[وف]?(?:كال|بال|لل|ال|ك|ب|ل)?مثال(?:ي|يين|نا|ك|كم|ه)(?!\p{L})/gu;
const A_NUMBER_FOLLOWS = /^\s*(?:رقم\s*)?[:：.\-–—(\[]*\s*\d/u;
const ORDINAL_FOLLOWS = /^\s*ال(?:اول|ثاني|ثالث|رابع|خامس|سادس|سابع|ثامن|تاسع|عاشر)\p{L}*/u;
/** «أعط مثالين», «اكتب أمثلة»: the word is what the learner is asked for. */
const ASKED_FOR =
  /(?<!\p{L})(?:اعط|هات|اكتب|اذكر|ضع|كون|قدم|اوجد|صمم|ابتكر|اختر|ارسم)\p{L}{0,2}\s+(?:\S+\s+){0,2}$/u;

/**
 * Whether a line speaks of an example in any form at all. Asked only of what no rule above has
 * read, so every such word is a reference nobody can read, but where it plainly names none:
 * «أعط مثالًا», «مثال على», «مثال مضاد», «على سبيل المثال».
 */
export function mentionsAnExample(line: string): boolean {
  const text = folded(plainText(line).normalize('NFKC'));
  const withEnding = [...text.matchAll(EXAMPLE_WITH_ENDING)].some((match) => {
    const after = text.slice(match.index + match[0].length);
    return A_NUMBER_FOLLOWS.test(after) || ORDINAL_FOLLOWS.test(after);
  });
  const arabic = [...text.matchAll(EXAMPLE_MENTION)].some((match) => {
    const before = text.slice(0, match.index);
    const after = text.slice(match.index + match[0].length);
    if (A_NUMBER_FOLLOWS.test(after)) return true;
    return !(
      match[2] === 'مثالا' ||
      /^\s*(?:علي|عليه|عليها|مضاد|مضاده|المضاد)(?!\p{L})/u.test(after) ||
      (match[1] === 'ال' && /(?<!\p{L})علي سبيل\s*$/u.test(before)) ||
      (match[1] === undefined && ASKED_FOR.test(before))
    );
  });
  return (
    arabic ||
    withEnding ||
    [...text.matchAll(ENGLISH_MENTION)].some((match) => {
      const after = text.slice(match.index + match[0].length);
      if (A_NUMBER_FOLLOWS.test(after)) return true;
      return !(
        /(?<!\p{L})(?:for|an|another|one|any|counter)\s+$/iu.test(text.slice(0, match.index)) ||
        /^\s+of(?!\p{L})/iu.test(after)
      );
    })
  );
}

const QUESTION_WORD =
  '(?:ال|لل|بال|كال|ب|ل)?(?:سؤالين|سؤالان|سؤال|اسئله|تمرينين|تمرينان|تمرين|تمارين|مسالتين|مسالتان|مساله|مسائل)|[Qq]uestions?|[Ee]xercises?|[Pp]roblems?';
/** «السؤال 5», «للأسئلة 1-4», «التمرين (5)». */
const NAMED_QUESTIONS = new RegExp(
  `(?<!\\p{L})(?:${QUESTION_WORD})(?!\\p{L})\\s*(?:رقم\\s*)?\\(?\\s*(\\d{1,3}(?:\\s*(?:[-–—,،]|و|الي|and)\\s*\\d{1,3})*)`,
  'gu',
);
/** «1-4» → 1, 2, 3, 4. «4 و 5» → 4, 5. */
const numbersOfList = (list: string) =>
  [...list.matchAll(/(\d+)(?:\s*(?:[-–—]|الي)\s*(\d+))?/gu)].flatMap(([, from, to]) => {
    const [first, last] = [Number(from), Number(to ?? from)];
    return last > first && last - first < 60
      ? Array.from({ length: last - first + 1 }, (_, index) => first + index)
      : [first, last];
  });

/** Whether one line names questions and an example of theirs («للأسئلة 5-8 انظر المثال 2»). */
const pairsQuestions = (line: string) => {
  const text = folded(line);
  return (
    !opensQuestion(line) &&
    (text.search(NAMED_QUESTIONS) >= 0 ||
      (text.includes('|') &&
        new RegExp(`(?<!\\p{L})(?:${QUESTION_WORD})(?!\\p{L})`, 'u').test(text))) &&
    (text.search(EXAMPLE_MENTION) >= 0 || text.search(ENGLISH_MENTION) >= 0)
  );
};
export const pairsQuestionsWithExamples = (text: string) =>
  plainText(text).split('\n').some(pairsQuestions);

/**
 * Whether a page prints which example each of its questions applies as a list: in a sentence, in
 * a table, or in numbers alone («| 5-8 | 2 |»). Nothing here reads such a list, and it can
 * govern any question of the page.
 */
function listsItsQuestions(lines: readonly string[], numbers: readonly number[]): boolean {
  const isPrinted = (number: number) => numbers.includes(number);
  const free = lines.filter((line) => !opensQuestion(line)).map((line) => folded(line));
  const inNumbers = free.some((line) => {
    const words = line.replace(new RegExp(`(?<!\\p{L})(?:${QUESTION_WORD})(?!\\p{L})`, 'gu'), ' ');
    if (/[=+×*^\\<>÷/]/u.test(words) || /(?!و)\p{L}/u.test(words)) return false;
    const groups = [...words.matchAll(/(\d{1,3})(?:\s*[-–—]\s*(\d{1,3}))?/gu)];
    const names =
      words !== line ||
      groups.some(
        ([, from, to]) =>
          to && isPrinted(Number(from)) && isPrinted(Number(to)) && Number(from) < Number(to),
      );
    return groups.length >= 2 && names;
  });
  const rows = free.flatMap((line) => {
    const row = /^\s*\|?\s*(\d{1,3})\s*\|\s*(\d{1,3})\s*\|?\s*$/u.exec(line);
    return row ? [[Number(row[1]), Number(row[2])] as const] : [];
  });
  const inRows =
    rows.length >= 2 &&
    rows.every(
      ([question, example], index) =>
        isPrinted(question) &&
        (index === 0 || (question > rows[index - 1]![0] && example >= rows[index - 1]![1])),
    );
  return inNumbers || inRows || lines.some(pairsQuestions);
}

/** What a printed header can number that is no example: the lesson itself, its pages, its questions. */
const NUMBERS_NO_EXAMPLE = new RegExp(
  `(?<!\\p{L})(?:(?:ال|لل)?(?:درس|دروس|وحده|فصل|باب|صفحه|شكل|جدول)|ص|[Ll]esson|[Uu]nit|[Cc]hapter|[Pp]age|[Ff]ig(?:ure)?|[Tt]able)(?!\\p{L})`,
  'u',
);
/** «التقويم 2», «تدريب 2»: the name of the section that asks, with its own number. */
const NAMES_ITS_SECTION =
  /^(?:ال)?(?:تقويم|تدريب|تدريبات|تطبيق|تطبيقات|اختبار|مراجعه|نشاط|واجب|practice|quiz|test|review|activity)\s*\(?\s*\d/iu;
/** A number, a list of numbers or an ordinal at the end of a line. */
const ENDS_NUMBERED =
  /(?<![\p{L}\d.])\(?\d{1,2}(?:\s*(?:[-–,،]|و)\s*\d{1,2})*\)?$|(?<!\p{L})ال(?:اول|ثاني|ثالث|رابع|خامس|سادس|سابع|ثامن|تاسع|عاشر)\p{L}*$/u;

/**
 * A short numbered line that heads questions and is no header the reader knows («النموذج 2»,
 * «م 2», «[2]», a reference with a letter lost). It says what they belong to, so their paired
 * example is no longer the only thing the page says of them. The lesson's own number, a page, a
 * table, the questions themselves, an instruction and an equation are none.
 */
function isUnknownHeader(line: string): boolean {
  if (opensQuestion(line)) return false;
  const text = folded(plainText(line).normalize('NFKC'))
    .replace(/[\s.:،,؛;\-–—*_#]+$/u, '')
    .trim();
  if (/^\[\s*\d{1,2}\s*\]$/u.test(text)) return true;
  return (
    text.split(/\s+/u).length <= 5 &&
    /\p{L}/u.test(text) &&
    !/[=+×*÷^<>≤≥\\%°|{}]/u.test(text) &&
    ENDS_NUMBERED.test(text) &&
    !NUMBERS_NO_EXAMPLE.test(text) &&
    !NAMES_ITS_SECTION.test(text) &&
    text.search(NAMED_QUESTIONS) < 0 &&
    // «مثل 2» is a word with a letter lost: no instruction is that short.
    (text.split(/\s+/u).length <= 2 || !hasTaskMarker(text.replace(/\d/gu, ' ')))
  );
}
/** The same between two questions, where a line can also be the data of the one before it. */
const isHeaderBetween = (line: string, next: string) =>
  isUnknownHeader(line) &&
  /^(?:\[|(?:ال\p{L}+|\p{L}{1,2}\.?)\s+\(?\d{1,2}\)?\W*$)/u.test(folded(line).trim()) &&
  (opensQuestion(next) || SHARED_INSTRUCTION.test(next));

/** The lines a page prints under one reference, without the reference itself. */
interface ReferenceBlock {
  reference: ExampleReference;
  name?: string;
  lines: string[];
  /** The next reference may close this block's last question instead of heading the next one. */
  openEnded?: true;
}

/**
 * A line that stops at a word no sentence ends with: the example named on the next line is a
 * word of it. A comma is no such sign: the lines of a list end with one.
 */
const SENTENCE_GOES_ON =
  /(?<!\p{L})(?:في|من|على|إلى|عن|مع|كما|أن|أو|ثم|انظر|راجع|استعمل|باستعمال|مثل)\s*$/u;
const numbersIn = (lines: readonly string[]) =>
  exerciseQuestionNumbers(lines.join('\n'), { inlineQuestions: true });

/**
 * A page cut at its references. A question never goes on past one, and never takes the
 * instruction printed under another.
 */
export function referenceBlocksOf(unitText: string, articleOnly = false): ReferenceBlock[] {
  const blocks: ReferenceBlock[] = [{ reference: { status: 'none' }, lines: [] }];
  for (const raw of plainText(unitText).split('\n')) {
    const block = blocks.at(-1)!;
    const before = block.lines.findLast((line) => line.trim() !== '') ?? '';
    const found = SENTENCE_GOES_ON.test(before) ? null : referenceAt(raw, articleOnly);
    if (!found) {
      block.lines.push(raw);
      continue;
    }
    const heads = block.reference.status === 'none';
    const asks = numbersIn(block.lines).length > 0;
    // Under a question it can be that question's: in brackets on a page that opens with no
    // reference, and on any page after a word that leads to it.
    const doubtful = asks && (found.alone === 'led to' || (found.alone === 'in brackets' && heads));
    if (doubtful) block.openEnded = true;
    // An instruction printed above the first reference is shared by what follows it.
    const carried = heads && !asks ? blocks.pop()!.lines : [];
    blocks.push({
      reference: doubtful ? UNREADABLE : referenceOf(found),
      ...(found.numbers && !found.lesson ? { name: found.name } : {}),
      lines: [...carried, raw.slice(found.end).replace(/^\s*(?:\*\*|__)/u, '')],
    });
  }
  return blocks;
}

/** Every reference a passage opens a line with and that can be read, each once. */
export const marginReferencesOf = (text: string): string[] => [
  ...new Set(referenceBlocksOf(text, true).flatMap(({ name }) => name ?? [])),
];

/**
 * The one reference a unit prints and nothing else, as the parser sometimes cuts a margin. A
 * unit of a few words that names an example in another form is one nobody can read.
 */
export function bareReferenceOf(unitText: string): ExampleReference {
  if (pairsQuestionsWithExamples(unitText)) return UNREADABLE;
  const [block, ...others] = referenceBlocksOf(unitText);
  if (others.length === 0 && block!.lines.every((line) => !/[\p{L}\p{N}]/u.test(line)))
    return block!.reference;
  const words = plainText(unitText).trim().split(/\s+/u);
  return words.length <= 5 && (mentionsAnExample(unitText) || isUnknownHeader(unitText))
    ? UNREADABLE
    : { status: 'none' };
}

/** An example's own printed title. One in brackets only names it. */
const EXAMPLE_TITLE = /^[^\p{L}\p{N}(\[]*مثال[^\S\n]+(\d+)/mu;
export const exampleTitleOf = (text: string): number | null => {
  const found = EXAMPLE_TITLE.exec(westernDigits(text));
  return found ? Number(found[1]) : null;
};

/**
 * The lesson's worked examples by their printed number. A number two parts print is no name of
 * either.
 */
export function numberedExamplesOf(
  units: readonly {
    contentUnitId: string | number;
    element?: string | null;
    partIndex?: number;
  }[],
  textOf: (id: string) => string,
): Map<number, string> {
  const found = new Map<number, { id: string; part?: number }>();
  const doubtful = new Set<number>();
  for (const { contentUnitId, element, partIndex } of units) {
    const id = String(contentUnitId);
    const number = element === 'worked_example' ? exampleTitleOf(textOf(id)) : null;
    if (number === null) continue;
    const known = found.get(number);
    if (!known) found.set(number, { id, ...(partIndex !== undefined ? { part: partIndex } : {}) });
    else if (known.part !== partIndex) doubtful.add(number);
  }
  return new Map(
    [...found].flatMap(([number, { id }]) => (doubtful.has(number) ? [] : [[number, id]])),
  );
}

// ── An exercise question and its parts ──────────────────────────────────────────────

const trimmedLines = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');

/** The page as the engine reads it: a question sharing a line has its own. */
const printedLines = (text: string) => trimmedLines(splitInlineQuestions(text));

interface PrintedPage {
  blocks: ReferenceBlock[];
  /** Its text without its references. Its values wear private signs: see {@link restored}. */
  text: string;
  /** Every question number it prints. */
  numbers: number[];
}

function pageOf(unitText: string): PrintedPage {
  const printed = referenceBlocksOf(unitText);
  // Guarded as one page, so that a number is weighed beside every question of it.
  const guarded = withValuesGuarded(printed.flatMap(({ lines }) => lines).join('\n')).split('\n');
  let from = 0;
  const blocks = printed.map((block) => ({
    ...block,
    lines: guarded.slice(from, (from += block.lines.length)),
  }));
  const text = blocks.map(({ lines }) => lines.join('\n')).join('\n');
  const numbers = new Set([
    ...exerciseQuestionNumbers(text, { inlineQuestions: true }),
    ...blocks.flatMap(({ lines }) => numbersIn(lines)),
  ]);
  return { blocks, text, numbers: [...numbers].sort((a, b) => a - b) };
}

interface PrintedQuestion {
  /** The instruction it shares with its neighbours, '' when it prints none. */
  task: string;
  /** Its own printed lines, without its number. Letters are kept. */
  lines: string[];
  /** Its first line in the {@link printedLines} of its block. */
  at: number;
}

/** What may stand before a question's words on its line: its number. */
const QUESTION_PREFIX = /^[\s(]*0?(?<!\d)(\d+)[\s).\-]*$/u;

/** One numbered question on the printed lines, found by the words the engine reads for it. */
function questionOf(
  lines: readonly string[],
  text: string,
  number: number,
): PrintedQuestion | null {
  const wanted = exerciseQuestionText(text, number, null, true)?.split('\n');
  if (!wanted) return null;
  const rest = (line: string, words: string) =>
    line.endsWith(words) ? line.slice(0, line.length - words.length) : null;
  for (let at = 0; at < lines.length; at += 1) {
    for (const shared of [0, 1]) {
      const first = wanted[shared];
      const prefix = first === undefined ? null : rest(lines[at]!, first);
      const printed = prefix === null ? null : QUESTION_PREFIX.exec(westernDigits(prefix))?.[1];
      if (!printed || Number(printed) !== number) continue;
      const own = [first!];
      const matches = wanted.slice(shared + 1).every((words, offset) => {
        const line = lines[at + 1 + offset];
        const before = line === undefined ? null : rest(line, words);
        if (before === null || !/^\(?\s*(?:[a-hA-H]|[أبجد])?\s*[).]?\s*$/u.test(before))
          return false;
        own.push(line!);
        return true;
      });
      if (matches) return { task: shared ? wanted[0]! : '', lines: own, at };
    }
  }
  return null;
}

/** The block that prints a question and the question itself, when one block alone does. */
function locatedQuestion(
  page: PrintedPage,
  number: number,
): { block: ReferenceBlock; lines: string[]; question: PrintedQuestion } | null {
  const holding = page.blocks.filter(({ lines }) => numbersIn(lines).includes(number));
  if (holding.length !== 1) return null;
  const text = holding[0]!.lines.join('\n');
  const lines = printedLines(text);
  const question = questionOf(lines, text, number);
  return question && { block: holding[0]!, lines, question };
}

/** Whether an unknown header stands over a question of a block: above all of them, or between two. */
function standsUnderUnknown(lines: readonly string[], at: number): boolean {
  const first = lines.findIndex((line) => opensQuestion(line));
  return lines
    .slice(0, at)
    .some((line, index) =>
      index < first ? isUnknownHeader(line) : isHeaderBetween(line, lines[index + 1] ?? ''),
    );
}

/**
 * Whether a line of a block that names an example in a form nobody can read may govern a
 * question: its own words, a line above it that belongs to no other question, or a line under
 * every question of the block.
 */
function isGovernedByUnread(lines: readonly string[], { at, lines: own }: PrintedQuestion) {
  const lastQuestionBefore = (index: number) =>
    lines.slice(0, index).findLastIndex((line) => opensQuestion(line));
  return lines.some((line, index) => {
    if (!mentionsAnExample(withoutClosingReferences(line))) return false;
    if (index >= at && index < at + own.length) return true;
    const ofAnother =
      opensQuestion(line) ||
      partMarksOf([line]).some(({ opens }) => opens) ||
      (lastQuestionBefore(index) >= 0 && SENTENCE_GOES_ON.test(lines[index - 1] ?? ''));
    if (ofAnother) return false;
    return index < at || !lines.slice(index + 1).some((after) => opensQuestion(after));
  });
}

/**
 * The reference an item stands under: the one that closes its own words or its instruction, or
 * the nearest one printed above it. `none` only when the page prints none for it: the item's
 * paired example may be used then, and never when one is printed that cannot be read.
 */
export function exampleReferenceOf(unitText: string, item: ItemRef): ExampleReference {
  if (item.element !== 'exercise') return checkReferenceOf(unitText, item);
  const page = pageOf(unitText);
  const text = restored(page.text);
  if (listsItsQuestions(plainText(unitText).split('\n'), page.numbers)) return UNREADABLE;
  const printed = [
    ...page.blocks.map(({ reference }) => reference),
    ...closingReferencesOf(text),
  ].filter(({ status }) => status !== 'none');
  const unread = text.split('\n').some((line) => mentionsAnExample(withoutClosingReferences(line)));
  const headed = text.split('\n').some(isUnknownHeader);
  if (printed.length === 0 && !unread && !headed) return { status: 'none' };
  const number = printedNumberOf(item) ?? (page.numbers.length === 1 ? page.numbers[0]! : null);
  const found = number === null ? null : locatedQuestion(page, number);
  if (!found)
    return page.numbers.length > 0
      ? { status: 'unreadable', unplaced: true }
      : printed.length === 1 && !unread
        ? printed[0]!
        : UNREADABLE;

  const { block } = found;
  const lines = found.lines.map(restored);
  const question = {
    ...found.question,
    task: restored(found.question.task),
    lines: found.question.lines.map(restored),
  };
  if (block.openEnded && numbersIn(block.lines).at(-1) === number) return UNREADABLE;
  if (unread && isGovernedByUnread(lines, question)) return UNREADABLE;
  // One on another question's own first line belongs to that question.
  const above = lines
    .slice(0, question.at)
    .filter((line) => !opensQuestion(line))
    .flatMap(closingReferencesOf)
    .at(-1);
  const candidates = [
    ...closingReferencesOf(question.lines.join('\n')),
    ...closingReferencesOf(question.task),
    ...(above ? [above] : []),
    ...(block.reference.status === 'none' ? [] : [block.reference]),
  ];
  const [first] = candidates;
  if (!first)
    return headed && standsUnderUnknown(lines, question.at) ? UNREADABLE : { status: 'none' };
  return candidates.every((other) => canonicalJson(other) === canonicalJson(first))
    ? first
    : UNREADABLE;
}

/** The reference printed above a check's own label, or above the first thing it asks. */
function checkReferenceOf(unitText: string, item: ItemRef): ExampleReference {
  const text = plainText(unitText);
  const number = printedNumberOf(item);
  const label =
    number === null
      ? null
      : new RegExp(labelPattern(`${number}${item.letter ?? ''}`), 'u').exec(westernDigits(text));
  const lines = text.split('\n');
  const asks = lines.findIndex((line) => hasTaskMarker(line));
  const above = label
    ? text.slice(0, label.index)
    : lines.slice(0, asks < 0 ? undefined : asks + 1).join('\n');
  const blocks = referenceBlocksOf(above, true);
  const heading = checkHeadingsOf(above).at(-1);
  // Under the check's own title every word about an example is about this check's.
  const unread = above
    .slice(heading?.to ?? 0)
    .split('\n')
    .some(
      (line) =>
        exampleTitleOf(line) === null &&
        referenceAt(line, true) === null &&
        mentionsAnExample(line),
    );
  return unread ? UNREADABLE : blocks.at(-1)!.reference;
}

const LETTER_OF: Record<string, string> = {
  أ: 'A',
  ا: 'A',
  إ: 'A',
  ب: 'B',
  ج: 'C',
  د: 'D',
  ه: 'E',
  و: 'F',
  ز: 'G',
  ح: 'H',
};
/** A part's letter. «ت», «ث» and «خ» come from the other Arabic order: a place is not proved. */
const LETTER = '[a-hA-Hأاإبجدوزحتثخ]|ه\\u0640?';
/** «(أ)», «(a …», «أ)», «a.», «أ-». */
const PART_MARK = new RegExp(
  // «معًا.»: a letter after a vowel mark is inside its word.
  `\\(\\s*(${LETTER})\\s*\\)|\\(\\s*(${LETTER})(?=\\s|$)|(?<![\\p{L}\\p{M}\\p{N}_\\\\])(${LETTER})\\s*\\)|(?<![\\p{L}\\p{M}\\p{N}_\\\\.(])(${LETTER})\\s*([.\\-–])(?=\\s)`,
  'gu',
);
/** The words that name a part of the question, before its letter. */
const PART_NAME = '(?:الفرع|الفرعين|الفرعان|الفقرة|الفقرتين|الجزء|الجزأين|البند|البندين)\\s*';
const NAMED_LETTER = `\\(?\\s*(?:${LETTER})(?!\\p{L})\\s*\\)?`;
const NAMES_A_PART = new RegExp(`${PART_NAME}(?:${NAMED_LETTER}\\s*(?:و|أو|[،,])\\s*)*$`, 'u');
const NAMED_PART = new RegExp(
  `${PART_NAME}${NAMED_LETTER}(?:\\s*(?:و|أو|[،,])\\s*${NAMED_LETTER})*`,
  'gu',
);
/** «[ب]», «ب: », «b:» or a bare «ب» among the words of a part. */
const LOOSE_LETTER = new RegExp(
  `[\\[（]\\s*(?:${LETTER})\\s*[\\]）]|(?<![\\p{L}\\p{N}\\\\_])[a-hA-H]\\s*[:：]|(?<![\\p{L}\\p{N}])(?:[أبجدزحتثخ]|(?<!\\d\\s*)ه\\u0640)(?![\\p{L}\\p{M}\\p{N}])`,
  'u',
);

const BRACKETED_LETTER = new RegExp(`\\(\\s*(${LETTER})(?:\\s*\\)|(?=\\s))`, 'gu');
/**
 * Whether a part holds the letter of a later one in brackets, touching the words before it
 * («(a) 45^\circ(b) 60^\circ»). «f(b)» inside part a reads the same, so it is refused too.
 */
const holdsLaterLetter = (letter: string, lines: readonly string[]) =>
  lines.some((line) => {
    const text = line.replace(NAMED_PART, ' ');
    return [...text.matchAll(BRACKETED_LETTER)].some((match) => {
      if (!match[0].endsWith(')') && closesAhead(text.slice(match.index + match[0].length)))
        return false;
      const found = LETTER_OF[match[1]![0]!] ?? match[1]!.toUpperCase();
      return found > letter;
    });
  });

interface PartMark {
  line: number;
  from: number;
  to: number;
  /** A to H, or '?' for a letter of no proved place. */
  letter: string;
  opens: boolean;
  /** `cuts`: a part starts here. `doubtful`: one may. `named`: a word about another part. */
  kind: 'cuts' | 'stopped' | 'doubtful' | 'named';
}

/** Every place where a lettered part starts, or may start. */
function partMarksOf(lines: readonly string[]): PartMark[] {
  return lines.flatMap((text, line) =>
    [...text.matchAll(PART_MARK)].flatMap((match): PartMark[] => {
      const [closed, unclosed, bare, stopped] = match.slice(1, 5);
      const found = (closed ?? unclosed ?? bare ?? stopped)!;
      const latin = /[a-z]/iu.test(found);
      const from = match.index;
      const to = from + match[0].length;
      const before = text.slice(0, from);
      const after = text.slice(to);
      const opens = before.trim() === '';
      // «(a + b)»: an expression in brackets, from its first letter or up to its last one.
      if (unclosed && closesAhead(after)) return [];
      const depth = bracketsLeftOpen(before);
      if (bare && depth > 0) return [];
      // «عام 1445 هـ.»: the year's own letter.
      if (!closed && found.startsWith('ه') && /\d\s*$/u.test(westernDigits(before))) return [];
      // «a - b», and «و» as a word of its own.
      if (stopped && (depth > 0 || (match[5] !== '.' && (latin || found === 'و')))) return [];
      // «f(a)», «د(ب)», «(x + 1)(a)».
      if (!bare && !stopped && /[\p{L}_^}\])]$/u.test(before) && (latin || /\p{L}$/u.test(before)))
        return [];
      const doubtful =
        // Printed after its own task, inside a command («\text{(a)}»), touching a number, or
        // read on as an expression.
        (!opens && after.trim() === '') ||
        before.endsWith('{') ||
        (latin && /\d$/u.test(before)) ||
        (latin && /^(?:\s*[\^_=+*×÷<>≤≥]|[([])/u.test(after));
      return [
        {
          line,
          from,
          to,
          letter: LETTER_OF[found[0]!] ?? (latin ? found.toUpperCase() : '?'),
          opens,
          kind: NAMES_A_PART.test(before)
            ? 'named'
            : doubtful
              ? 'doubtful'
              : stopped && !opens
                ? 'stopped'
                : 'cuts',
        },
      ];
    }),
  );
}

interface PrintedParts {
  setup: string[];
  /** Letter → its lines, its letter out. */
  parts: Map<string, string[]>;
}

/**
 * The lettered parts of a question, wherever on its lines they start, or null when their
 * letters do not prove where each one ends: one that is skipped, repeated, out of order or
 * printed after its task leaves its words in another part. `lettered`: the item or a record
 * beside it has a letter. Without that, one letter in brackets can be a name in the question.
 */
function partsOf(question: readonly string[], lettered = false): PrintedParts | null {
  const marks = partMarksOf(question);
  const certain = marks.filter(({ kind }) => kind === 'cuts' || kind === 'doubtful');
  const hasParts =
    certain.length >= 2 || certain.some(({ opens, letter }) => opens || letter === 'A');
  // «10. … صنف … a. سحق»: the first part on its question's own line, the next on its own.
  const stoppedFirst = marks.some(
    ({ kind, letter, line }, index) =>
      kind === 'stopped' && letter === 'A' && line === 0 && marks[index + 1]?.letter === 'B',
  );
  if (!hasParts && !stoppedFirst && !lettered) return { setup: [...question], parts: new Map() };

  const starts: PartMark[] = [];
  for (const found of marks) {
    const seen = starts.some(({ letter }) => letter === found.letter);
    if (found.kind === 'named' && seen) continue;
    const next = String.fromCharCode(65 + starts.length);
    if (found.kind === 'named' || found.kind === 'doubtful' || found.letter !== next) return null;
    starts.push(found);
  }
  if (starts.length === 0) return { setup: [...question], parts: new Map() };
  // Nobody letters a single part: the letter of the next one is lost. One letter in brackets
  // inside a line may only be a name («الضلع (a)», «الزاوية (أ) إذا كان …»).
  if (starts.length === 1) {
    const [{ line, from, to, opens }] = starts as [PartMark];
    const text = question[line]!;
    const isName =
      !opens &&
      (/[a-z]/iu.test(text.slice(from, to)) ||
        (/(?<!\p{L})(?:و|ب|ك)?(?:ال|لل)\p{L}+\s*$/u.test(folded(text.slice(0, from))) &&
          /^\s*(?:[؟?.،,]|\p{L})/u.test(text.slice(to)) &&
          !/^\s*[a-z]/iu.test(text.slice(to)) &&
          !ASKS_AT_ONCE.test(folded(text.slice(to)))));
    return isName && !lettered ? { setup: [...question], parts: new Map() } : null;
  }
  /** The words from one place on the lines up to another. */
  const between = (line: number, from: number, end?: PartMark) =>
    question
      .slice(line, end ? end.line + 1 : undefined)
      .map((text, index, all) =>
        text.slice(index === 0 ? from : 0, end && index === all.length - 1 ? end.from : undefined),
      )
      .map((text) => text.trim())
      .filter((text) => text !== '');
  const setup = between(0, 0, starts[0]);
  const parts = new Map(
    starts.map((start, index) => {
      const [first = '', ...rest] = between(start.line, start.to, starts[index + 1]);
      const words = [first.replace(/^[:：]\s*/u, ''), ...rest];
      // The mark a book prints between two parts belongs to neither.
      const last = words.pop()!.replace(/(?:\s|[|•▪●■◦؛;/]|\\q?quad)+$/u, '');
      return [start.letter, [...words, last]];
    }),
  );
  // A letter printed in a form no part was cut at can still open one.
  const left = [setup, ...parts.values()].flat().map((text) => text.replace(NAMED_PART, ' '));
  if (left.some((text) => LOOSE_LETTER.test(text))) return null;
  // «4 + 5 • 6 + 7»: one more, without a letter.
  if ([...parts.values()].flat().some((text) => /[•▪●■◦]/u.test(text))) return null;
  return [...parts].some(([letter, lines]) => holdsLaterLetter(letter, lines))
    ? null
    : { setup, parts };
}

/** A measure of the thing a question describes («وعرضه 6»). */
const A_MEASURE_OF_IT =
  '(?<!\\p{L})و?(?:طول|عرض|ارتفاع|محيط|مساحت|ميل|مقطع|قطر|عمر|ثمن|سعر|كتلت|سرعت|قياس|حجم|قاعدت|ضلع)(?:ه|ها|هما)';
/**
 * Whether a question's words run into the label of the next one, in any form a book prints it:
 * «6)», «(6 4 + 5», «6. », «6- », «[6]», «س6:», «⑥», or the bare number between two others.
 * `shared`: the instruction it stands under.
 */
function runsIntoTheNext(printed: string, number: number, shared: string): boolean {
  const next = number + 1;
  const command = `(?:${folded(COMMAND)})(?!\\p{L})`;
  let text = folded(printed);
  // «… وعرضه 6. أوجد مساحته»: were it a label, this question would ask nothing at all.
  const value = new RegExp(`^([^]*${A_MEASURE_OF_IT}\\s+)${next}(?=\\.\\s+${command})`, 'u');
  const before = shared === '' ? value.exec(text)?.[1] : undefined;
  if (before !== undefined && before.search(COMMANDS) < 0 && !hasTaskMarker(before))
    text = before + text.slice(before.length + String(next).length);
  const label = new RegExp(
    [
      `\\[\\s*${next}\\s*\\]`,
      `(?<!\\p{L})[سQq]\\s*${next}\\s*[:).\\-]`,
      // «(6 4 + 5», «(6 أوجد»: no sum opens with two numbers side by side.
      `\\(\\s*${next}\\s+(?!${OPERATOR})(?=[\\d\\\\]|${command})`,
      // «2 + 3 6. 4 + 5». «يزيد على 6. ما هو؟» is the end of a sentence.
      `(?<!(?:علي|من|عن|الي|في|هو|هي|ساوي|بمقدار|عدد|العدد|حتي|بين|عند|او|(?<!\\p{L})و)\\s*)(?<=[\\p{L}\\d)}.؟!|•]\\s+)${next}\\s*\\.\\s+(?=\\S)`,
      `(?<=[\\p{L}\\d)}.؟!|•]\\s+)${next}[-–—]\\s+(?=\\S)`,
      `(?<=[\\d)}]\\s+)${next}\\s+(?=[\\d\\\\(])`,
      `(?<=\\s)${next}\\s+(?=${command})`,
    ].join('|'),
    'u',
  );
  return text.split('\n').some(
    (line) =>
      label.test(line) ||
      /[①-⑳⓪❶-❿➀-➓]/u.test(line) ||
      // A bracket nothing opened closes a label, whatever its number.
      [...line.matchAll(/(?<![\p{L}\p{N}.,])\d{1,3}\s*\)/gu)].some(
        (match) =>
          Number.parseInt(match[0], 10) !== number &&
          bracketsLeftOpen(line.slice(0, match.index)) === 0,
      ),
  );
}

/** A question whose words are its own, and the instruction it shares: nothing of another. */
interface IsolatedQuestion {
  /** The instruction it shares, '' when it prints none. */
  task: string;
  lines: string[];
  /** What the page asks before it under the same reference. */
  earlier: string;
}

/** The line that ends a question for the engine: the next one, an instruction or a title. */
const startsAnother = (line: string) =>
  /^\(?\s*\d/u.test(westernDigits(line)) ||
  SHARED_INSTRUCTION.test(line) ||
  (line.split(/\s+/u).length <= 4 &&
    !/[\dA-Za-z]/u.test(westernDigits(line)) &&
    !/[:：.؟?!]$/u.test(line));

/**
 * One printed question, or null when its words are not proved to be its own. `number` null: a
 * page that numbers nothing is its one question.
 */
function isolatedQuestion(page: PrintedPage, number: number | null): IsolatedQuestion | null {
  const isolated = (
    task: string,
    lines: readonly string[],
    earlier = '',
  ): IsolatedQuestion | null => {
    const own = lines
      .map(restored)
      .map(withoutClosingReferences)
      .filter((line) => line !== '');
    // Two columns read as one: the rest of this line, or of another, is printed elsewhere.
    if (/[،,]\s*$/u.test(own.at(-1) ?? '') || own.some((line) => /^[،,]/u.test(line))) return null;
    return {
      task: withoutClosingReferences(restored(task)),
      lines: own,
      earlier: restored(earlier),
    };
  };
  if (number === null) {
    const printed = page.blocks.filter(({ lines }) => lines.some((line) => line.trim() !== ''));
    return printed.length > 1 ? null : isolated('', trimmedLines(page.text));
  }
  const found = locatedQuestion(page, number);
  if (!found) return null;
  const { block, lines, question } = found;
  const label = new RegExp(`^(?:\\(?\\s*0?${number}\\s*\\)|\\(\\s*0?${number}\\s)`, 'u');
  if (lines.filter((line) => label.test(westernDigits(line))).length > 1) return null;
  // The engine leaves out lines it cannot give to one question: this one is not whole.
  const following = lines[question.at + question.lines.length];
  if (
    following !== undefined &&
    (partMarksOf([following]).some(({ opens }) => opens) || !startsAnother(following))
  )
    return null;
  const all = [question.task, ...question.lines].map(withoutClosingReferences).join('\n');
  // Data alone under a later reference: the instruction it shares is not printed there.
  if (question.task === '' && block !== page.blocks[0] && !hasTaskMarker(all)) return null;
  if (isDoubtful(all)) return null;
  const instruction = withoutClosingReferences(restored(question.task));
  const task = instructionFor(instruction, number);
  if (task === null) return null;
  // Nothing left asks, or a sentence addressed to this question stands somewhere else.
  if (task !== instruction && !hasTaskMarker(joined(task, ...question.lines))) return null;
  const isOwn = (index: number) =>
    index >= question.at && index < question.at + question.lines.length;
  if (
    lines.some(
      (line, index) =>
        !isOwn(index) &&
        !opensQuestion(line) &&
        addressedTo(restored(line))?.includes(number) &&
        !question.task.includes(line),
    )
  )
    return null;
  // No other question's label may be in the way, nor its own printed after it.
  const keys = page.numbers.map(String);
  const text = page.text.split('\n').map(withoutClosingReferences).join('\n');
  if (linesLabelledAfter(text, keys).some((line) => printsLabel(line, [String(number)])))
    return null;
  const foreign = [...keys, String(number + 1)].filter((key) => key !== String(number));
  if (printsLabel(all, foreign) || runsIntoTheNext(all, number, question.task)) return null;
  // «احسب:» above a line that opens with a bare number: its data was read as a question.
  if (/[:：]\s*$/u.test(all) && /^\d{1,3}(?!\s*\)|[.\-–]\s)/u.test(westernDigits(following ?? '')))
    return null;
  const earlier = lines.slice(0, question.at).filter((line) => !question.task.includes(line));
  // «5 – 2 + 3»: the dash of a label is no minus sign.
  const [first = '', ...rest] = question.lines;
  const dashed = new RegExp(`^\\(?\\s*0?${number}\\s*[–—−]\\s`, 'u').test(
    westernDigits(lines[question.at]!),
  );
  const own = [dashed ? first.replace(/^[–—−]\s*/u, '') : first, ...rest];
  return isolated(task, own, earlier.join('\n'));
}

// ── What an item takes from another one ─────────────────────────────────────────────

/** «في السؤال 11، …», «للأسئلة 1-4 …»: a sentence addressed to the questions it names. */
const ADDRESSED_TO = new RegExp(
  `^[^\\p{L}\\p{N}]*[وف]?(?:(?:في|من|عن|[Ff]or|[Ii]n)\\s+)?${NAMED_QUESTIONS.source.replace('(?<!\\p{L})', '')}`,
  'u',
);
const addressedTo = (sentence: string): number[] | null => {
  const list = ADDRESSED_TO.exec(folded(sentence))?.[1];
  return list === undefined ? null : numbersOfList(list);
};
/** Whether a text speaks of a question by a number that is not the item's own. */
const namesAnotherQuestion = (text: string, number: number | null) =>
  [...folded(text).matchAll(NAMED_QUESTIONS)].some(([, list]) =>
    numbersOfList(list!).some((other) => other !== number),
  );

/**
 * The shared instruction as far as it speaks to one question: a sentence addressed to others is
 * left out. Null when what is left still leans on another question.
 */
function instructionFor(task: string, number: number): string | null {
  const kept: string[] = [];
  for (const sentence of task.split(/(?<=[.؟?!])\s+/u)) {
    const questions = addressedTo(sentence);
    if (questions) {
      if (questions.includes(number)) kept.push(sentence);
    } else if (namesAnotherQuestion(sentence, number)) return null;
    else kept.push(sentence);
  }
  return kept.join(' ');
}

/** For matching only, with «ة» and «ه» apart: a pronoun ends with the second. */
const withPronouns = (text: string) =>
  bareText(westernDigits(text))
    .replace(/[أإآٱ]/gu, 'ا')
    .replace(/ى/gu, 'ي');
const COMMAND = `(?:${[
  ...SIDE_NOTE_TASK_VERBS,
  ...SIDE_NOTE_OPENING_TASK_VERBS,
  ...['اضرب', 'اقسم', 'اجمع', 'اطرح', 'أضف', 'بسط', 'عوض', 'طبق', 'قرب', 'حول'],
]
  .map(withPronouns)
  .join('|')})(?:وا|ي)?`;
const OPENS_WITH_COMMAND = `^[^\\p{L}\\p{N}]*(?:ثم\\s+|[وف])?${COMMAND}`;
const SMALL_WORDS = '(?:(?:بين|في|من|علي|الي|عن|اشارة|قيمة|[\\d.]+)\\s+){0,3}';
/** «استعمله لكتابة …», «ثم مثّلها»: what it stands for was said before the item. */
const TAKES_IT = new RegExp(`${OPENS_WITH_COMMAND}(?:ه|ها|هما|هم|هن)(?!\\p{L})`, 'u');
/** «اضرب الناتج في 2». «أوجد الناتج» asks for its own. */
const TAKES_THE_RESULT = new RegExp(
  `${OPENS_WITH_COMMAND}\\s+${SMALL_WORDS}(?:الناتجين|الناتج|النتيجة|النتائج|الجواب|الاجابة|الاجابتين|الحل|(?:اجابت|اجابات|حل)ك)(?!\\p{L})`,
  'u',
);
const ASKS_FOR_A_RESULT = /^[^\p{L}\p{N}]*(?:ثم\s+|[وف])?(?:اوجد|احسب|جد)(?!\p{L})/u;
/** An operation or a colon: the item prints what the result is of. */
const GIVES_ITS_OWN = /[:：]|\d\s*[+×*÷/^]|\\(?:times|frac|cdot|div|sqrt)/u;
/** «أوجد ميله»: whose, nothing before it says. */
const TAKES_ITS_OWNER = new RegExp(
  `${OPENS_WITH_COMMAND}\\s+(?:قيمة\\s+|نصف\\s+)?(?:ميل|مقطع|معادلت|مساحت|محيط|طول|عرض|ارتفاع|قياس|حجم|قيمت|ناتج|متوسط|وسيط|مجال|مدا|قطر)(?:ه|ها|هما)(?!\\p{L})`,
  'u',
);
/** «اكتب هذه المعادلة بصيغة …». Before a colon the thing itself follows. */
const TAKES_THIS = new RegExp(
  `${OPENS_WITH_COMMAND}\\s+${SMALL_WORDS}(?:هذا|هذه|هذين|هاتين|ذلك|تلك)\\s+\\p{L}[^:：«"=\\d]*$`,
  'u',
);

/** «السؤال», «للتمرين», «بالمسألة»: a question the reader is taken to know. */
const QUESTION_MEANT =
  /(?<!\p{L})[وف]?(?:ال|لل|بال|كال)(سؤالين|سؤال|اسئله|تمرينين|تمرين|تمارين|مسالتين|مساله|مسائل)(?!\p{L})/gu;
/** «الخامس», «الذي قبله»: which one, in words. */
const WHICH_ONE =
  /^\s*(?:ال(?:اول|ثاني|ثالث|رابع|خامس|سادس|سابع|ثامن|تاسع|عاشر|حادي|اخير)\p{L}*|الذي|التي|قبل\p{L}*|بعد\p{L}*|المجاور\p{L}*)(?!\p{L})/u;
/** Data of its own: a digit, an expression, a name in letters. */
const GIVES_DATA = /[\d=A-Za-z\\]/u;

/**
 * Whether a text speaks of a question by words alone, in any form no rule reads («السؤال
 * الخامس», «التمرين الذي قبله»). The words left for the item itself are few: «هذا السؤال»,
 * «السؤال نفسه», «الأسئلة الآتية», «أجب عن الأسئلة», «حل المسألة», and the problem a text tells.
 */
function namesAQuestionInWords(words: string): boolean {
  const text = folded(words);
  return (
    /(?<!\p{L})(?:previous|preceding|last|above)\s+(?:questions?|exercises?|problems?)/iu.test(
      text,
    ) ||
    [...text.matchAll(QUESTION_MEANT)].some((match) => {
      const before = text.slice(0, match.index);
      const after = text.slice(match.index + match[0].length);
      if (/^\s*(?:رقم\s*)?\(?\s*\d/u.test(after)) return false;
      if (WHICH_ONE.test(after)) return true;
      const isProblem = match[1]!.startsWith('مسا');
      return !(
        /^\s*(?:نفس\p{L}*|(?:الاتي|التالي)\p{L}*)/u.test(after) ||
        /(?<!\p{L})(?:هذا|هذه|هذين|هاتين)\s+$/u.test(before) ||
        /(?<!\p{L})[وف]?(?:اجب\p{L}{0,2}|الاجابه)\s+عن\s+$/u.test(before) ||
        (isProblem &&
          (GIVES_DATA.test(westernDigits(words)) || /(?<!\p{L})[وفلب]?(?:ال)?حل\s+$/u.test(before)))
      );
    })
  );
}

/** «في الفرع a». */
const LETTERED_PART =
  /(?:الفرع|الفقره|الجزء|البند|المطلوب|السؤال)\s*\(?\s*(?:[a-hA-H]|[ابجد])\s*\)?(?!\p{L})/u;
/** «السابق», «الجدول أعلاه». */
const PRINTED_BEFORE = /(?:السابق|السابقه|السابقين|السابقتين|السابقات|اعلاه)(?!\p{L})/u;
/** «التخمين الذي وضعته», «عبارتك». */
const MADE_BEFORE =
  /(?:الذي|التي|اللذين|اللتين|ما)\s+(?:وضعت|كتبت|رسمت|اوجدت|كونت|انشات|حسبت|استنتجت|توصلت|حصلت)|(?:عبارت|تخمين|معادلت|متباينت|جدول|جداول|رسم|نتائج|نتيجت)ك(?!\p{L})/u;
/** «اليوم السابق», «الحد السابق»: the one before in time or in a row, not on the page. */
const BEFORE_IN_A_ROW =
  /(?:اليوم|العام|الشهر|السنه|الاسبوع|الصف|الفصل|الدرس|الدروس|الوحده|الحد|الحدين|الحدود|العدد|المره|المرحله|المستوي|الموسم|الاعوام|السنوات|الايام|الاشهر|الاسابيع)\s+السابق\p{L}*/gu;
/** A picture above is a picture: whether it may be used is asked elsewhere. */
const PICTURE_ABOVE =
  /(?:الشكل|الشكلين|الاشكال|الرسم|الصوره|المخطط|البياني|الخريطه|اللوحه)\s+اعلاه/gu;
const COMMANDS = new RegExp(`(?<!\\p{L})(?:ثم\\s+)?[وف]?${folded(COMMAND)}(?!\\p{L})`, 'gu');

// ── A number in brackets that is a value ────────────────────────────────────────────

/**
 * The marks around a number, and the private signs that stand for them while labels are read.
 * The engine takes «(9)» at the end of a line for the label of question 9, whatever it is
 * joined to: «8) f(9)» was read as «f», with question 9 after it.
 */
const VALUE_SIGN: Record<string, string> = {
  '(': '\uE000',
  ')': '\uE001',
  '[': '\uE002',
  ']': '\uE003',
};
/** The same around a number that can be either. No question that holds one is proved. */
const DOUBTFUL_SIGN: Record<string, string> = { '(': '\uE004', ')': '\uE005' };
const PRINTED_SIGN = Object.fromEntries(
  [...Object.entries(VALUE_SIGN), ...Object.entries(DOUBTFUL_SIGN)].map(([mark, sign]) => [
    sign,
    mark,
  ]),
);
const CIRCLED = '①-⑳⓪❶-❿➀-➓';
/** «⑥» and its private sign lie this far apart. */
const CIRCLED_SHIFT = 0xc000;
const shifted = (sign: string, by: number) => String.fromCodePoint(sign.codePointAt(0)! + by);

/** The text as printed again. */
export const restored = (text: string) =>
  text
    .replace(/[\uE000-\uE005]/gu, (sign) => PRINTED_SIGN[sign]!)
    .replace(/[\uE400-\uE7FF]/gu, (sign) => shifted(sign, -CIRCLED_SHIFT));
const isDoubtful = (text: string) => /[\uE004\uE005]/u.test(text);

const NUMBER_IN_MARKS = new RegExp(
  `\\(\\s*\\p{Nd}{1,3}\\s*\\)|\\[\\s*\\p{Nd}{1,3}\\s*\\]|[${CIRCLED}]`,
  'gu',
);
const OPERATOR = '\\\\(?:times|cdot|div|pm|mp|leq?|geq?|neq?|lt|gt|approx|pi)(?!\\p{L})';
const AFTER_A_SIGN = new RegExp(`(?:[+\\-−–—×*÷·/<>≤≥^±]|${OPERATOR})\\s*$`, 'u');
/** A header stands before its question's label, and never before a value. */
const AFTER_A_HEADER = new RegExp(
  `(?:فهمك|تاكد|تدرب|المسائل|مثال|مثالان|مثالين|امثله|[Ee]xamples?)[\\s:：]*$`,
  'u',
);
/** The label a line opens with: «8) …», «(8 …», «8- …». */
const OPENING_LABEL = /^\s*(?:\(\s*(?=\d+\s)|\(?\s*(?=\d+\s*[).\-–]))(\d{1,3})/u;
/** A question's own label and nothing else. */
const ONLY_A_LABEL = /^\s*\(?\s*\p{Nd}{1,3}\s*[).\-–]\s*$/u;
/**
 * What the next question would open with: data or a request with no sign that joins it. A label
 * after the number («f(2) 2) f(3)») says that the number itself was none.
 */
const OPENS_ANOTHER = new RegExp(
  `^(?:\\s*[(\\[][^()\\[\\]]*[,،]|\\s+(?!\\p{Nd}{1,3}\\s*\\))(?:[\\p{Nd}(\\[A-Za-z]|\\\\(?!${OPERATOR.slice(2)})|(?:ثم\\s+)?(?:${folded(COMMAND)})(?!\\p{L})))`,
  'u',
);

/** Whether the bracket that closes `before` is a factor: not a point, nor a question's label. */
function closesAFactor(before: string): boolean {
  let depth = 0;
  for (let at = before.length - 1; at >= 0; at -= 1) {
    if (/[)\]]/u.test(before[at]!)) depth += 1;
    else if (/[(\[]/u.test(before[at]!)) depth -= 1;
    if (depth > 0) continue;
    const isLabel = before.slice(0, at).trim() === '' && ONLY_A_LABEL.test(before);
    return !isLabel && !/[,،]/u.test(before.slice(at));
  }
  return false;
}

/** Whether a number in marks is a value: joined to what stands before it, or after a sign. */
function isValue(before: string, after: string): boolean {
  if (before.trim() === '' || AFTER_A_HEADER.test(folded(before))) return false;
  if (OPENS_ANOTHER.test(folded(after))) return false;
  // «8) (3)(9)»: the first factor.
  if (ONLY_A_LABEL.test(before)) return /^\(\s*\p{Nd}{1,3}\s*\)/u.test(after);
  if (AFTER_A_SIGN.test(before)) return true;
  if (/[\s.،,؛;:：؟?!"«»]$/u.test(before)) return false;
  return /[)\]]$/u.test(before) ? closesAFactor(before) : true;
}
/** «العدد (9)», «f (9)», «= (9)»: the words before it do not end there, or may not. */
const MAY_TAKE_A_VALUE = /(?:[\u0621-\u064A]|(?<![\p{L}\\])[fghFGHPpqr]['′]?|=)\s+$/u;

/**
 * A text in which every number that is a value wears private signs, so that no reader takes it
 * for a label. Every other character keeps its place. The engine cuts only a line that opens with a
 * question of its own. On any other line the number can be the label of what stands before it («4 + 5
 * (2)»), so there it is a value only when its label opens another line.
 */
export function withValuesGuarded(text: string): string {
  const counted = new Set(exerciseQuestionNumbers(text, { inlineQuestions: true }));
  const opened = new Set(
    text
      .split('\n')
      .flatMap((line) => OPENING_LABEL.exec(westernDigits(line))?.[1] ?? [])
      .map(Number),
  );
  const signs = (printed: string, to: Record<string, string>) =>
    printed.replace(/[()[\]]/gu, (mark) => to[mark]!);
  return text
    .split('\n')
    .map((line) =>
      line.replace(NUMBER_IN_MARKS, (printed: string, at: number) => {
        const [before, after] = [line.slice(0, at), line.slice(at + printed.length)];
        const number = Number(westernDigits(printed).replace(/\D/gu, '') || NaN);
        const own = OPENING_LABEL.exec(westernDigits(line))?.[1];
        const opensAnother = own !== undefined && Number(own) !== number;
        if (!opensAnother && !opened.has(number) && counted.has(number)) return printed;
        if (isValue(before, after))
          return /[()[\]]/u.test(printed)
            ? signs(printed, VALUE_SIGN)
            : shifted(printed, CIRCLED_SHIFT);
        const endsTheLine = printed.startsWith('(') && after.trim() === '';
        return opensAnother &&
          endsTheLine &&
          counted.has(number) &&
          !ONLY_A_LABEL.test(before) &&
          !AFTER_A_HEADER.test(folded(before)) &&
          // «28 (9)»: a label is printed once, and this one opens a line of its own.
          (opened.has(number) || MAY_TAKE_A_VALUE.test(before))
          ? signs(printed, DOUBTFUL_SIGN)
          : printed;
      }),
    )
    .join('\n');
}

/** The numbered questions a page prints, no value among them. */
export const printedNumbersIn = (text: string) =>
  exerciseQuestionNumbers(withValuesGuarded(text), { inlineQuestions: true });

/** Nothing printed before a place in an item says what is meant: no data, and one command at most. */
const saysNothingBefore = (text: string, at: number) => {
  const before = text.slice(0, at);
  return !GIVES_DATA.test(before) && [...before.matchAll(COMMANDS)].length < 2;
};

const OPENS = '^[^\\p{L}\\p{N}]*(?:(?:ثم|والان|الان)\\s+|[وف])?';
const OPENS_COMMAND = `${OPENS}${folded(COMMAND)}`;
const ASKS_AT_ONCE = new RegExp(`${OPENS_COMMAND}(?!\\p{L})`, 'u');
const MEASURE =
  '(?:ميل|مقطع|معادله|مساحه|محيط|طول|عرض|ارتفاع|قياس|حجم|قيمه|ناتج|متوسط|وسيط|مجال|مدي|نقطه|رسم)';
/** What is done again, and not who did it («كرر سعد رمي مكعب 12 مرة»). */
const WHAT_IS_DONE =
  '(?=\\s*(?:$|[^\\p{L}\\s]|(?:ال|ل|ما|مما|ذلك|هذ|نفس|مع|من|في|ب|علي|اذا|عندما|حل|ايجاد|حساب|خطوات)))';
/** A request that opens by doing an earlier one again, or by going on with it. */
const REPEATS = new RegExp(
  [
    `${OPENS}(?:كرر|استانف|افعل)(?:ه|ها)(?!\\p{L})`,
    `${OPENS}(?:كرر|استانف|افعل|اعد)(?:وا|ي)?(?!\\p{L})${WHAT_IS_DONE}`,
    `${OPENS}(?:كذلك|بالمثل|ايضا)(?!\\p{L})`,
    `${OPENS_COMMAND}\\s+(?:ايضا|كذلك)(?!\\p{L})`,
    // «أوجد ميل المستقيم نفسه», «أوجد ميل العمودي عليه»: which one, nothing says.
    `${OPENS_COMMAND}\\s+(?:${MEASURE}\\s+){0,2}ال\\p{L}+\\s+نفس(?:ه|ها|هما)(?!\\p{L})`,
    `${OPENS_COMMAND}\\s+(?:${MEASURE}\\s+){0,2}(?:ال\\p{L}+\\s+){0,2}(?:ال)?(?:عمودي|موازي|معامد|مماس|مار)\\p{L}*\\s+(?:عليه|عليها|له|لها|به|بها)(?!\\p{L})`,
    `^\\W*(?:[Tt]hen\\s+)?[Rr]epeat(?!\\p{L})`,
  ].join('|'),
  'u',
);
/** Words that point back to something done, when nothing before them says to what. */
const POINTS_BACK = [
  /(?<!\p{L})[وف]?(?:ما|مما|فيما|كما|بما|لما)\s+سبق(?!\p{L})/u,
  /(?:الطريقه|الخطوات|الاسلوب|الشيء|الامر|العمليه|القاعده|المعطيات|الشروط)\s+(?:نفس|ذات)\p{L}+/u,
  /(?<!\p{L})[بلو]?نفس\s+(?:الطريقه|الخطوات|الاسلوب|الشيء|الامر|المعطيات|الشروط)/u,
  /(?:مره\s+(?:اخري|ثانيه)|مجددا|من جديد|بطريقه\s+(?:اخري|ثانيه|مختلفه))(?!\p{L})/u,
  /(?<!\p{L})(?:again|your\s+(?:answers?|results?|work|solutions?)|the\s+same\s+(?:method|steps|way))(?!\p{L})/iu,
];
/** «الناتج الجديد» of nothing named before, «الثاني» of which only the first is given. */
function namesAMissingOne(text: string): boolean {
  const changed = /(?<!\p{L})ال(\p{L}{3,})\s+الجديد/u.exec(text);
  if (changed && !text.slice(0, changed.index).includes(changed[1]!)) return true;
  const second = /(?<!\p{L})ال(?:ثاني|ثانيه|اخر|اخري)(?!\p{L})/u.exec(text);
  if (!second) return false;
  const before = text.slice(0, second.index);
  return (
    /(?<!\p{L})ال(?:اول|اولي)(?!\p{L})/u.test(before) &&
    // «عددان …، الأول 4»: both were given together.
    !/(?<!\p{L})(?!بين)\p{L}{3,}(?:ين|ان)(?!\p{L})/u.test(before) &&
    !GIVES_DATA.test(text.slice(second.index))
  );
}
/** Whether an item goes on from an earlier one, or does it again. */
function continuesAnother(words: string): boolean {
  const text = folded(words);
  return (
    REPEATS.test(text) ||
    namesAMissingOne(text) ||
    POINTS_BACK.some((back) => {
      const found = back.exec(text);
      return found !== null && saysNothingBefore(text, found.index);
    })
  );
}

const BARE_NUMBERS =
  '\\(?\\s*(\\d{1,3})\\s?(?:[a-h](?!\\p{L}))?\\s*\\)?((?:\\s*(?:و|او|and|or|[-–,،])\\s*\\(?\\s*\\d{1,3}\\s*\\)?)*)';
/** «في 5 و 6», «إجابة 5», «ميل المستقيم 5», «your answer to 5». */
const NUMBERS_ALONE = [
  new RegExp(`(?<!\\p{L})(?:[وف]?في|[Ii]n)\\s+${BARE_NUMBERS}`, 'gu'),
  new RegExp(
    `(?<!\\p{L})[وفبل]?(?:ال)?(?:اجابه|اجابت\\p{L}*|اجابات\\p{L}*|نتيجه|نتيجت\\p{L}*|ناتج|ناتجي|حل|حلك|حلي)\\s+(?:عن\\s+)?${BARE_NUMBERS}`,
    'gu',
  ),
  new RegExp(
    `(?<!\\p{L})[وفب]?(?:ال|لل)(?:مستقيم|مستقيمين|معادله|معادلتين|متباينه|متباينتين|داله|دالتين|عباره|عبارتين|تمثيل|تمثيلين)\\s+(?:رقم\\s+)?${BARE_NUMBERS}`,
    'gu',
  ),
  new RegExp(
    `(?<!\\p{L})(?:answers?|results?|solutions?|work)\\s+(?:to|of|from|in|for)\\s+${BARE_NUMBERS}`,
    'giu',
  ),
];
/** What a sentence goes on with after a name. Any other word is what the number counts. */
const AFTER_A_NAME =
  /^(?:هو|هي|هما|كان\p{L}*|اذا|ثم|الذي|التي|اي(?:هما|هم)?|عندما|حيث|مع|بمقدار|لتجد|باستعمال|باستخدام|بطريقه|لايجاد|لحساب|لكتابه|لمعرفه|فاوجد|فاحسب|فما|فان|فكم|فهل|[يت](?:مر|قع|ساوي|كون|وازي|عامد|قطع|مثل|حقق|نتج|زيد|تقاطع|عطي|تطابق|تغير)\p{L}*|to|with|if|when|is|are|and|for|pass\p{L}*)$/iu;
/** «8 في 5», «خمسة في 5», «إذا ضرب عدد في 5»: a product. */
const IS_MULTIPLIED =
  /(?:[\d)}\]]|(?<!\p{L})[a-z]|(?<!\p{L})(?:واحد|اثن|ثلاث|اربع|خمس|ست|سبع|ثمان|تسع|عشر|نصف|ضعف|ربع|ثلث)\p{L}*)\s*$|(?:ضرو?ب|حاصل)[^.؟!]*$/u;

/**
 * Whether a bare number of a text names a question: it stands where a thing is named («في 5 و 6»,
 * «إجابة 5»), it counts and measures nothing («في 5 دقائق»), it is multiplied by nothing, and a
 * question of that number is on the page or was before this one.
 */
function namesQuestionsByNumber(
  words: string,
  number: number | null,
  printed: readonly number[],
): boolean {
  const text = folded(words);
  return NUMBERS_ALONE.some((pattern) =>
    [...text.matchAll(pattern)].some((match) => {
      const after = text.slice(match.index + match[0].length);
      if (/^\s*(?:[+×*÷/=^<>≤≥%°\d]|\\|[.,:]\d|[-–−]\s*\d)/u.test(after)) return false;
      const next = /^\s*(\p{L}+)/u.exec(after)?.[1];
      if (next !== undefined && !AFTER_A_NAME.test(next)) return false;
      // «ناتج 9 - 5 - 1» is a subtraction, «إجابات 1-5» a list.
      if (/\s[-–−]|[-–−]\s/u.test(match[2] ?? '') && !/^[وف]?في\s/u.test(match[0])) return false;
      if (/(?:ناتج|نتيج|result)/iu.test(match[0]) && /[-–−]/u.test(match[2] ?? '')) return false;
      if (/^[وف]?(?:في|in)\s/iu.test(match[0]) && IS_MULTIPLIED.test(text.slice(0, match.index)))
        return false;
      return numbersOfList(`${match[1]!}${match[2] ?? ''}`).some(
        (other) =>
          other !== number && (number === null || printed.includes(other) || other < number),
      );
    }),
  );
}

/** Whether a text speaks of a question, a thing or a place that stands before it on the page. */
function speaksOfWhatStandsBefore(
  words: string,
  number: number | null,
  printed: readonly number[],
): boolean {
  if (
    namesAnotherQuestion(words, number) ||
    namesAQuestionInWords(words) ||
    namesQuestionsByNumber(words, number, printed) ||
    continuesAnother(words)
  )
    return true;
  const text = folded(words).replace(BEFORE_IN_A_ROW, ' ').replace(PICTURE_ABOVE, ' ');
  if (PRINTED_BEFORE.test(text)) return true;
  // «اكتب معادلة …، ثم مثّل معادلتك»: a second command speaks of the first one's work.
  const made = MADE_BEFORE.exec(text);
  return made !== null && [...text.slice(0, made.index).matchAll(COMMANDS)].length < 2;
}

/** Whether an item opens on what another one made or gave. `shared`: what is printed for both. */
function leansOnAnother(own: string, shared: string): boolean {
  const text = withPronouns(own);
  return (
    TAKES_IT.test(text) ||
    (TAKES_THE_RESULT.test(text) && !ASKS_FOR_A_RESULT.test(text) && !GIVES_ITS_OWN.test(text)) ||
    (shared.trim() === '' && (TAKES_ITS_OWNER.test(text) || TAKES_THIS.test(text)))
  );
}
/** The same for an instruction: «اضرب الناتج في كل مما يأتي». «اكتب الناتج في …» is the item's. */
const sharedLeansOnAnother = (
  shared: string,
  number: number | null,
  printed: readonly number[],
) => {
  const text = withPronouns(shared);
  // «في السؤالين 11 و 12، …» speaks to both of them.
  const spoken = shared
    .split(/(?<=[.؟?!])\s+/u)
    .map((sentence) =>
      number !== null && addressedTo(sentence)?.includes(number)
        ? folded(sentence).replace(NAMED_QUESTIONS, ' ')
        : sentence,
    );
  return (
    spoken.some((sentence) => speaksOfWhatStandsBefore(sentence, number, printed)) ||
    TAKES_IT.test(text) ||
    (TAKES_THE_RESULT.test(text) &&
      /^[^\p{L}\p{N}]*(?:ثم\s+|[وف])?(?:اضرب|اقسم|اجمع|اطرح|اضف|عوض|استعمل|استخدم)/u.test(text))
  );
};

const NOT_A_PRODUCT =
  /^(?:ذي|تي|ذين|لذان|لذين|لتان|لتين|ان|اتي|اتيه|تالي|تاليه|اول|اولي|ثاني|ثانيه|ثالث|ثالثه|رابع|رابعه)$/u;
/**
 * Whether a text names a thing with the article that what it shares never printed and what was
 * asked before it did («مثّل كلتا المعادلتين بيانيًا» after «اكتب معادلة …»).
 */
function namesWhatWasMade(own: string, shared: string, earlier: string): boolean {
  const text = folded(own);
  // «معادلة تمثل المسافة»: the distance is only named there, the equation is what is made.
  const made = folded(earlier).replace(/(?<!\p{L})[تي]مثل\s+\p{L}+/gu, ' ');
  const given = folded(shared);
  const stem = (word: string) => word.replace(/(?<=\p{L}{3})(?:تين|تان|ين|ان|ات|تي|تا|ون|ه)$/u, '');
  const named = [
    ...[...text.matchAll(/(?<!\p{L})[وفبك]?(?:ال|لل)(\p{L}{3,})/gu)].map((match) => match[1]!),
    // «معادلتي العرضين»: definite by what follows it.
    ...[...text.matchAll(/(?<!\p{L})(\p{L}{4,}ت[يا])(?!\p{L})/gu)].map((match) => match[1]!),
  ];
  return named.some((word) => {
    if (NOT_A_PRODUCT.test(word)) return false;
    const root = stem(word);
    return !given.includes(root) && made.includes(root);
  });
}

/**
 * Whether a whole question cannot be answered alone. What one of its own parts says of the part
 * before it is the question's own, so past its first part only other questions are looked for.
 * `earlier`: the questions printed before it. Two of one list share their words, so a thing is
 * taken from there only by a question that gives no data at all.
 */
function wholeLeansOnAnother(
  lines: readonly string[],
  { setup, parts }: PrintedParts,
  shared: string,
  earlier: string,
  number: number | null,
  printed: readonly number[],
): boolean {
  const all = lines.join('\n');
  const head = joined(...setup, ...(parts.get('A') ?? []));
  return (
    namesAnotherQuestion(all, number) ||
    namesAQuestionInWords(all) ||
    namesQuestionsByNumber(all, number, printed) ||
    speaksOfWhatStandsBefore(head, number, printed) ||
    sharedLeansOnAnother(shared, number, printed) ||
    leansOnAnother(head, shared) ||
    (parts.size === 0 && LETTERED_PART.test(folded(head))) ||
    (!GIVES_DATA.test(westernDigits(all)) && namesWhatWasMade(all, shared, earlier))
  );
}

/** Whether a part asks about what an earlier part made, or any of what it shares does. */
function partLeansOnAnother(
  own: string,
  { task, setup, earlier }: { task: string; setup: string; earlier: string },
  number: number | null,
  printed: readonly number[],
): boolean {
  const text = folded(own);
  const shared = joined(task, setup);
  return (
    [LETTERED_PART, PRINTED_BEFORE, MADE_BEFORE].some((said) => said.test(text)) ||
    speaksOfWhatStandsBefore(own, number, printed) ||
    sharedLeansOnAnother(task, number, printed) ||
    sharedLeansOnAnother(setup, number, printed) ||
    leansOnAnother(own, shared) ||
    namesWhatWasMade(own, shared, earlier)
  );
}

// ── The labels in an item's way ─────────────────────────────────────────────────────

/** How the book prints an item letter, Latin or Arabic. */
const PRINTED_LETTER: Record<string, string> = { A: 'Aأا', B: 'Bب', C: 'Cج', D: 'Dد' };

/** A printed item label («(3B», «3B)», «(46)»), as a pattern source. */
export function labelPattern(key: string): string {
  const [, number, letter = ''] = /^(\d+)([A-H]?)$/.exec(key) ?? [];
  if (number === undefined) return '(?!)';
  const label = `0?${number}${letter ? `\\s?[${PRINTED_LETTER[letter] ?? letter}]` : ''}`;
  return `(?:\\(\\s*${label}(?![\\p{L}\\p{N},.])\\s*\\)?|(?<![\\p{L}\\p{N}.,])${label}\\s*\\))`;
}

/** How many brackets a passage leaves open. */
const bracketsLeftOpen = (text: string) =>
  [...text].reduce(
    (open, sign) =>
      /[([]/u.test(sign) ? open + 1 : /[)\]]/u.test(sign) ? Math.max(0, open - 1) : open,
    0,
  );
/** Whether the bracket opened just before `after` closes with nothing opened in between. */
const closesAhead = (after: string) => /^[^()]*\)/u.test(after);

/**
 * Where a line prints one of these labels, in Western digits. The number that closes a point
 * and the one that opens a sum in brackets («(2, 6)», «(2 + 3)») are no labels.
 */
function labelsPrintedIn(
  line: string,
  labels: readonly string[],
): Array<{ from: number; to: number }> {
  if (labels.length === 0) return [];
  return [...line.matchAll(new RegExp(labels.map(labelPattern).join('|'), 'gu'))].flatMap(
    (match) => {
      const from = match.index;
      const to = from + match[0].length;
      const opened = match[0].startsWith('(');
      const expression = opened
        ? !match[0].trimEnd().endsWith(')') && closesAhead(line.slice(to))
        : bracketsLeftOpen(line.slice(0, from)) > 0;
      return expression ? [] : [{ from, to }];
    },
  );
}
const printsLabel = (text: string, labels: readonly string[]) =>
  westernDigits(text)
    .split('\n')
    .some((line) => labelsPrintedIn(line, labels).length > 0);

/**
 * The lines that open with a question and close with a label: the parse of a right-to-left
 * page can print a label after its question («(0, 0), (2, 6) (3B»). Reading on from such a
 * label takes the next item's question, whose answer is another one.
 */
function linesLabelledAfter(unitText: string, labels: readonly string[]): string[] {
  return westernDigits(unitText)
    .split('\n')
    .filter((line) => {
      const marks = labelsPrintedIn(line, labels);
      return (
        marks.some(({ to }) => line.slice(to).trim() === '') &&
        marks.every(({ from }) => /[\p{L}\p{N}(]/u.test(line.slice(0, from)))
      );
    });
}

// ── Where a task ends ───────────────────────────────────────────────────────────────

/** A passage that opens as the next step of a task or a proof. */
const CONTINUES = /^[^\p{L}\p{N}]*(?:المعطيات|المطلوب|البرهان)(?!\p{L})/u;
export const continuesTask = (text: string) => CONTINUES.test(bareText(text));
const ARABIC_WORD = /[\u0621-\u064A]{3,}/u;
const withoutCommands = (line: string) => line.replace(/\\text\s*\{[^}]*\}|\\[A-Za-z]+/gu, ' ');
/** Notation alone under a question («m\angle 7 = (5x + 12)^\circ») is one of its givens. */
const isGivenLine = (line: string) =>
  /[=<>≤≥(]|\\[A-Za-z]+/u.test(line) &&
  !ARABIC_WORD.test(bareText(withoutCommands(line))) &&
  !/[A-Za-z]{3,}/u.test(withoutCommands(line));

export interface TaskSpan {
  /** Where the task's own words end in the passage. */
  end: number;
  /** Where the prose printed after it starts, when any is. */
  after?: number;
  /** False when its last line is not a finished sentence: the prose after it can still be its own. */
  exact: boolean;
}

/** A line that ends its sentence. A colon opens what follows it. */
const FINISHED = /[.؟?!]["»)]?$/u;

/**
 * Where a printed task ends and other prose starts, by raw offsets. Null when the passage
 * asks nothing. `opens`: the passage is known to start inside the task (its label is cut).
 */
export function taskSpanOf(passage: string, opens = false): TaskSpan | null {
  const lines = [...passage.matchAll(/[^\n]+/gu)]
    .filter((match) => match[0].trim() !== '')
    .map((match) => ({
      text: match[0],
      from: match.index + match[0].length - match[0].trimStart().length,
      to: match.index + match[0].trimEnd().length,
    }));
  const asks = lines.map(({ text }, index) => (opens && index === 0) || hasTaskMarker(text));
  const first = asks.indexOf(true);
  if (first < 0) return null;
  let last = first;
  for (let index = first + 1; index < lines.length; index += 1)
    if (asks[index] || continuesTask(lines[index]!.text)) last = index;
  while (last + 1 < lines.length && isGivenLine(lines[last + 1]!.text)) last += 1;
  // From the first line that says something: a label printed alone opens no teaching, and the
  // parser's English description of an Arabic task's figure is not the book's own teaching.
  const saysArabic = (text: string) => ARABIC_WORD.test(bareText(withoutCommands(text)));
  const arabic = lines.some((line) => saysArabic(line.text));
  const after = lines.find(
    (line, index) =>
      index > last &&
      (arabic ? saysArabic(line.text) : /\p{L}{3,}/u.test(withoutCommands(line.text))),
  )?.from;
  const closing = lines[last]!.text.trimEnd();
  return {
    end: lines[last]!.to,
    ...(after !== undefined ? { after } : {}),
    exact:
      after === undefined ||
      FINISHED.test(closing) ||
      isGivenLine(closing) ||
      continuesTask(closing),
  };
}

/** The check box title, alone on its line or before the question it opens. */
const CHECK_HEADING = new RegExp(
  `(?:^[^\\p{L}\\p{N}\\n]*|[✓✔][^\\S\\n]*)${loose('تحقق من فهمك')}(?!\\p{L})[^\\S\\n]*[:：.]?`,
  'gmu',
);

export interface CheckHeading {
  from: number;
  to: number;
}

/**
 * The check titles a passage prints: alone on a line, or before their own question on it. A
 * sentence that only begins with the same words is not a title.
 */
export function checkHeadingsOf(text: string): CheckHeading[] {
  return [...text.matchAll(CHECK_HEADING)].flatMap((match) => {
    const to = match.index + match[0].length;
    const line = text.slice(to, text.indexOf('\n', to) < 0 ? undefined : text.indexOf('\n', to));
    if (/[\p{L}\p{N}]/u.test(line) && !hasTaskMarker(line)) return [];
    return [{ from: match.index + match[0].length - match[0].trimStart().length, to }];
  });
}

// ── One item ────────────────────────────────────────────────────────────────────────

/**
 * The exact range of one item, or null when it cannot be proved.
 * `siblings` are every other raw record the guide holds for the unit, whatever their status:
 * a held or unresolved one marks a boundary as much as an answered one, and a held part of an
 * exercise question holds the whole question. A sibling the guide has no record of is a
 * boundary all the same: the printed letters and numbers alone say where an item ends.
 */
export function printedItemOf(
  unitText: string,
  item: ItemRef,
  siblings: readonly GuideSibling[],
): PrintedItem | null {
  const others = siblings.filter((sibling) => sibling.label !== item.label);
  return item.element === 'exercise'
    ? exerciseItemOf(unitText, item, others)
    : checkItemOf(withValuesGuarded(unitText), item, others);
}

const joined = (...lines: string[]) =>
  lines
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .join('\n');

/** A record named by neither number nor letter («أ») beside printed parts names one of them. */
const namesNoPart = (item: ItemRef, cut: PrintedParts) =>
  cut.parts.size > 1 && !item.letter && printedNumberOf(item) === null;

function exerciseItemOf(
  unitText: string,
  item: ItemRef,
  others: readonly GuideSibling[],
): PrintedItem | null {
  const page = pageOf(unitText);
  const printed = page.numbers;
  const labels = others.map((sibling) => ({ ...parseGuideLabel(sibling.label), sibling }));
  const number =
    printedNumberOf(item) ?? (printed.length === 1 && others.length === 0 ? printed[0]! : null);
  if (printed.length > 0 && (number === null || !printed.includes(number))) return null;
  // Two records without a number or a letter between them have no boundary.
  if (printed.length === 0 && !item.letter && others.length > 0) return null;

  const ofQuestion = labels.filter(
    (label) => printed.length === 0 || label.number === null || label.number === number,
  );
  if (ofQuestion.some(({ sibling }) => isHeldRecord(sibling))) return null;
  if (ofQuestion.some((label) => label.letter === item.letter || !label.letter || !item.letter))
    return null;
  // A question the guide names and the unit does not print can be under the one before it.
  const next = printed.find((other) => number !== null && other > number) ?? Infinity;
  if (
    number !== null &&
    labels.some(
      (label) =>
        label.number !== null &&
        label.number > number &&
        label.number < next &&
        !printed.includes(label.number),
    )
  )
    return null;

  const question = isolatedQuestion(page, printed.length === 0 ? null : number);
  const cut = question && partsOf(question.lines, item.letter !== null);
  if (!question || !cut || namesNoPart(item, cut)) return null;
  const asked = printedNumberOf(item) ?? number;
  if (!item.letter) {
    const own = joined(...question.lines);
    const { lines, task, earlier } = question;
    if (own === '' || wholeLeansOnAnother(lines, cut, task, earlier, asked, printed)) return null;
    return { text: joined(question.task, own), own };
  }

  const own = cut.parts.get(item.letter);
  if (!own) return null;
  // A part the guide names and the question does not print is inside another part.
  if (ofQuestion.some((label) => !cut.parts.has(label.letter!))) return null;
  const shared = joined(question.task, ...cut.setup);
  const earlier = [...cut.parts]
    .filter(([letter]) => letter < item.letter!)
    .map(([, part]) => joined(...part));
  const words = joined(...own);
  if (
    words === '' ||
    partLeansOnAnother(
      words,
      { task: question.task, setup: joined(...cut.setup), earlier: earlier.join('\n') },
      asked,
      printed,
    )
  )
    return null;
  return { text: joined(shared, words), own: words };
}

/** A check's lettered label in either case: «1A)», «(1b)», «(1ب ». */
const CHECK_MARK = new RegExp(
  `(\\()\\s*(\\d{1,2})\\s?(${LETTER})\\s*(?:(\\))|(?=\\s|$))|(?<![\\p{L}\\p{N}.,])(\\d{1,2})\\s?(${LETTER})\\s*\\)`,
  'gu',
);

/**
 * The lettered labels a check prints, in either case, or null when the letters under one
 * number do not run from the first on, each once.
 */
function letteredLabelsOf(unitText: string): string[] | null {
  const letters = new Map<number, string>();
  for (const line of westernDigits(unitText).split('\n'))
    for (const match of line.matchAll(CHECK_MARK)) {
      const before = line.slice(0, match.index);
      const after = line.slice(match.index + match[0].length);
      // «(2a + b)», «(b + 2a)»: an expression in brackets.
      if (match[1] && !match[4] && closesAhead(after)) continue;
      if (!match[1] && bracketsLeftOpen(before) > 0) continue;
      // «f(2b)».
      if (match[1] && /[\p{L}\p{N})]$/u.test(before)) continue;
      const number = Number(match[2] ?? match[5]);
      const found = (match[3] ?? match[6])!;
      const letter = LETTER_OF[found[0]!] ?? found.toUpperCase();
      letters.set(number, (letters.get(number) ?? '') + letter);
    }
  if ([...letters.values()].some((run) => !'ABCDEFGH'.startsWith(run))) return null;
  return [...letters].flatMap(([number, run]) => [...run].map((letter) => `${number}${letter}`));
}

function checkItemOf(
  unitText: string,
  item: ItemRef,
  others: readonly GuideSibling[],
): PrintedItem | null {
  const labels = checkItemLabels(unitText);
  const heading = checkHeadingsOf(unitText)[0];
  const start = heading?.to ?? 0;
  /** The task's own words, without the teaching printed after them. '' when it is not proved. */
  const task = (cutOut: string, sharedWords = '', wordsBefore = '') => {
    if (isDoubtful(cutOut)) return '';
    const [passage, shared, earlier] = [cutOut, sharedWords, wordsBefore].map(restored) as [
      string,
      string,
      string,
    ];
    const span = taskSpanOf(passage, true);
    const rest = span?.after === undefined ? '' : passage.slice(span.after);
    // «يمكن استعمال … لإثبات النظريات الآتية:» opens what the page prints after this unit.
    const opensNext = span?.exact === true && /[:：]\s*$/u.test(rest);
    const own =
      !opensNext && !hasTeachingContent(rest)
        ? passage.trim()
        : span?.exact
          ? passage.slice(0, span.end).trim()
          : '';
    // Letters of its own that prove no order leave a part of it in another one.
    const cut = partsOf(trimmedLines(own));
    const leans =
      cut &&
      wholeLeansOnAnother(
        trimmedLines(own),
        cut,
        shared,
        earlier,
        printedNumberOf(item),
        labels.map((label) => Number.parseInt(label, 10)),
      );
    return cut && !leans && !namesNoPart(item, cut) ? own : '';
  };
  // A label the reader above does not know («1b)» beside «1A)») is inside another item.
  const lettered = letteredLabelsOf(unitText);
  if (!lettered || (labels.length > 0 && lettered.some((label) => !labels.includes(label))))
    return null;
  if (labels.length === 0 || item.number === null) {
    // One item the reader above finds no label for («(2 في الشكل …»): the unit is its question.
    const printed = exerciseQuestionNumbers(unitText, { inlineQuestions: true });
    const only = labels[0] ?? printed[0]?.toString();
    if (
      labels.length > 1 ||
      printed.length > 1 ||
      others.length > 0 ||
      item.letter ||
      (item.number !== null && only !== undefined && only !== String(item.number))
    )
      return null;
    const passage = unitText.slice(start).trim();
    const label = only && new RegExp(`^\\(?\\s*0?${only}\\s*[).\\-]?\\s+`, 'u');
    const own = task(
      label ? passage.slice(label.exec(westernDigits(passage))?.[0].length ?? 0) : passage,
    );
    return own === '' ? null : { text: own, own };
  }
  const key = (number: number | null, letter: string | null) => `${number ?? ''}${letter ?? ''}`;
  if (!labels.includes(key(item.number, item.letter)) && !labels.includes(String(item.number)))
    return null;
  // A check's items share one short passage: one displaced or missing label displaces all.
  if (linesLabelledAfter(unitText, labels).length > 0) return null;
  const readable = labels.every((label) => {
    const [, number, letter] = /^(\d+)([A-H]?)$/.exec(label) ?? [];
    const part = { element: item.element, number: Number(number), letter: letter || null };
    return guideItemOwnText(unitText, part) !== null;
  });
  if (!readable) return null;
  const mine = key(item.number, item.letter);
  if (
    others.some((sibling) => {
      const { number, letter } = parseGuideLabel(sibling.label);
      return key(number, letter) === mine || !labels.includes(key(number, letter));
    })
  )
    return null;
  const raw = guideItemOwnText(unitText, item);
  if (!raw) return null;
  // The label after it, printed on its own line («1) … 2) …», «1A) … 1B: …»).
  const beside = new RegExp(
    `(?<![\\p{L}\\p{N}.,])${item.number}\\s?(?:${LETTER})(?![\\p{L}\\p{N}])`,
    'u',
  );
  if (item.letter ? beside.test(westernDigits(raw)) : printsLabel(raw, [String(item.number + 1)]))
    return null;
  // The instruction printed once, before the first item («… فأوجد كلًا مما يأتي: 4A) …»).
  const firstLabel = new RegExp(labels.map(labelPattern).join('|'), 'u').exec(
    westernDigits(unitText).slice(start),
  );
  const above = firstLabel ? restored(unitText.slice(start, start + firstLabel.index)).trim() : '';
  // What its items share is part of each, whether it asks («أوجد …:») or only gives. The
  // parser's English description of a figure is no word of the book.
  const isPrinted = (line: string) =>
    ARABIC_WORD.test(bareText(withoutCommands(line))) &&
    !/[A-Za-z]{4,}/u.test(withoutCommands(line));
  const shared = hasTaskMarker(above) ? above : trimmedLines(above).filter(isPrinted).join('\n');
  const ownLabel = new RegExp(labelPattern(mine), 'u').exec(westernDigits(unitText).slice(start));
  const earlier = restored(unitText.slice(start, start + (ownLabel?.index ?? 0))).replace(
    above,
    '',
  );
  const own = task(raw, shared, earlier);
  return own === '' ? null : { text: joined(shared, own), own };
}

/**
 * One question an exercise group solves, with the letters of the parts it prints. A unit
 * solved whole is its one printed question, or its whole text when it numbers none. Null when
 * its words are not proved to be its own.
 */
export function printedQuestionOf(
  unitText: string,
  question: number | null,
): { text: string; subparts: string[] } | null {
  const page = pageOf(unitText);
  const number = question ?? (page.numbers.length === 1 ? page.numbers[0]! : null);
  if (number === null && page.numbers.length > 0) return null;
  const found = isolatedQuestion(page, number);
  if (!found) return null;
  return {
    text: joined(found.task, ...found.lines),
    subparts: [...(partsOf(found.lines)?.parts.keys() ?? [])].map((letter) => letter.toLowerCase()),
  };
}

/** How many lettered parts a passage prints beyond its tasks, or null when it is not proved. */
export function extraPartsOf(text: string): number | null {
  let extra = 0;
  let expected = 65;
  const lines = trimmedLines(text);
  const marks = partMarksOf(lines);
  const unread = lines.map((line, index) =>
    marks
      .filter((found) => found.line === index)
      .reduceRight((rest, { from, to }) => `${rest.slice(0, from)} ${rest.slice(to)}`, line),
  );
  if (marks.length > 0 && holdsLaterLetter('A', unread)) return null;
  for (const { kind, letter, opens } of marks) {
    if (kind === 'named' || (kind === 'stopped' && !opens)) continue;
    if (kind === 'doubtful') return null;
    if (letter === 'A') expected = 65;
    else extra += 1;
    if (letter !== String.fromCharCode(expected)) return null;
    expected += 1;
  }
  return extra;
}
