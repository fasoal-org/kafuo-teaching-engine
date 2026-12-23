/**
 * Mathematics Planner V3 only: whether a printed book question can stand in a single-choice
 * quiz exactly as the book prints it.
 *
 * The learner reads the printed words and nothing else, so a question that lost an operand,
 * shows its own answer, asks for a drawing or cannot be drawn on the page is withheld with a
 * reason. Nothing is repaired here, and what the lesson owes the learner does not change: only
 * the pool of quiz questions does.
 */
import { folded } from '@/lib/server/teaching-package/math-planner-items';
import { shownQuestion } from '@/lib/server/teaching-package/math-planner-stem';

export type QuestionProblem =
  /** An operand, a value, a closing bracket or the data it speaks of is not printed. */
  | 'incomplete_expression'
  /** Only mathematics, and nothing that asks. */
  | 'missing_request'
  | 'answer_shown'
  /** It asks, in whole or in part, for a drawing, a construction, a proof or a reason. */
  | 'not_a_choice_task'
  /** The page would show code, or a formula cut from its base or its operand. */
  | 'not_displayable';

// ── One notation to read ────────────────────────────────────────────────────────────

const command = (names: string) => new RegExp(`\\\\(?:${names})(?![A-Za-z])`, 'gu');
const NOTATION: ReadonlyArray<readonly [RegExp, string]> = [
  [/[\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/gu, ''],
  [/\\\\|&/gu, ' '],
  [command('left|right|big|Big|bigg|Bigg|displaystyle|textstyle'), ''],
  [/\\[()[\]]|\$/gu, ' '],
  // A place left for the answer.
  [command('square|Box|[lcdv]?dots'), ' □ '],
  [/…|\.{2,}|_{2,}|[☐▢◻]/gu, ' □ '],
  // A tatweel run beside a letter only stretches its word: «الحـــل».
  [/(?<!\p{L}\p{M}*)\u0640{3,}(?!\p{M}*\p{L})/gu, ' □ '],
  [/[\u0610-\u061A\u0656-\u065F\u06D6-\u06ED]/gu, ''],
  [command('times|cdot|ast'), '×'],
  [command('div'), '÷'],
  [command('leq?|leqslant'), '≤'],
  [command('geq?|geqslant'), '≥'],
  [command('neq?'), '≠'],
  [command('lt'), '<'],
  [command('gt'), '>'],
  [command('cong'), '≅'],
  [command('q?quad'), ' '],
  [/\\[,;:! ]/gu, ' '],
  [/\\\{/gu, '['],
  [/\\\}/gu, ']'],
  [/[−–—‑‒﹣－]/gu, '-'],
  [/(?<=\p{Nd})٫(?=\p{Nd})/gu, '.'],
];
/** The question in one notation, with folded letters. Only for reading, never shown. */
const readable = (text: string): string =>
  folded(
    NOTATION.reduce((read, [mark, to]) => read.replace(mark, to), text.normalize('NFC')),
  ).trim();

/** A letter that stands alone names a number. «و» only joins. */
const ARABIC_VARIABLE = '(?<![\\u0621-\\u064A])(?!و)[\\u0621-\\u064A](?![\\u0621-\\u064A])';
const word = (words: string) => `(?<!\\p{L})(?:${words})(?!\\p{L})`;
const REQUEST = new RegExp(
  `[؟?□]|${word('[وف]?(?:اوجد|احسب|جد|حل|بسط|حلل|اكتب|حدد|قارن|رتب|صنف|اختر|اكمل|قرب|اذكر|عين|استعمل|استخدم|ما|ماذا|كم|اي|هل)')}|${word('find|solve|what|which|evaluate|simplify|calculate')}`,
  'iu',
);

// ── Complete ────────────────────────────────────────────────────────────────────────

const LEFT_OPERAND = `(?:[\\d)\\]}°%□'A-Za-z]|${ARABIC_VARIABLE})`;
/** «5 +», «x =», «(3 -)»: an operator with its left operand and nothing after it. */
const DANGLING = new RegExp(
  `${LEFT_OPERAND}\\s*[+\\-×÷*/=<>≤≥≠≅^]\\s*(?:$|[)\\]},،؛;:]|\\.(?!\\d))`,
  'u',
);
/** «5 + ؟»: a place for an operand when an equation determines it, a lost operand otherwise. */
const ASKED_OPERAND = new RegExp(`${LEFT_OPERAND}\\s*[+\\-×÷*/^]\\s*[؟?]`, 'u');
/** A relation that opens a formula: «أوجد: = 5». */
const NO_LEFT_OPERAND = /(?:^|[:：])\s*[=≤≥≠≅^]\s*[\dA-Za-z(]/u;
const RIGHT_OPERAND = `(?:[\\d(√□\\\\A-Za-z]|${ARABIC_VARIABLE})`;
/**
 * «أوجد ناتج × 5», «5 + × 3»: a sign that needs a number before it stands right after a word of the
 * request, or after another sign. After any other word that word can be the operand («الطول × 5»),
 * and a plus or a minus there is the sign of its number.
 */
const LOST_LEFT_OPERAND = new RegExp(
  `(?:${word('[وف]?(?:اوجد|احسب|جد|ناتج|قيمه|حاصل|مما ياتي|ما ياتي|مما يلي|ما يلي)|find|calculate|evaluate')}\\s*[:：]?` +
    `\\s*(?:[×÷/^=≤≥≠]|\\*(?=\\s))|^\\s*[×÷]|[+\\-×÷=]\\s*[×÷])\\s*[+-]?\\s*${RIGHT_OPERAND}`,
  'iu',
);
const EMPTY_GROUP =
  /\\[dt]?frac\s*(?:\{[^{}]*\}\s*)?\{\s*\}|\\sqrt\s*(?:\[[^\]]*\]\s*)?\{\s*\}|[\^_]\s*\{\s*\}/u;
/** The words a question cannot end with. */
const ENDS_OPEN = new RegExp(
  `(?:${word('[وف]?(?:اذا(?: كان(?:ت|ا)?)?|حيث|بحيث|عندما|عند|لو|علما بان|(?:اذا )?علمت ان|او|ثم)')}` +
    `|${word('(?:اوجد|احسب|جد|ما) (?:قيمه|ناتج)')}` +
    // A condition that names its letter and gives it no value.
    `|${word('[وف]?(?:اذا كان(?:ت)?|حيث|عندما|عند)')}\\s+(?:[a-z]|[سصع]))$`,
  'u',
);
const ENDS_WITH_PREPOSITION = new RegExp(`${word('من|الي|علي|في|عن|بين')}$`, 'u');
/** «المعادلة الآتية:», «مما يأتي:» with nothing after it. */
const ANNOUNCES = new RegExp(`${word('(?:ال|لل)(?:اتي|اتيه|تالي|تاليه)|ياتي|يلي')}$`, 'u');
/** What asks without giving anything: when nothing else is printed, no value is determined. */
const ONLY_ASKS = new RegExp(
  word(
    '[وف]?(?:اوجد|احسب|جد|ما|كم|حل|اكتب|حدد|(?:ال)?قيم(?:ه|تي)?|(?:ال)?ناتج|(?:ال)?معادله|(?:ال)?متغير|(?:ال)?مجهول|(?:ال)?(?:اتي|اتيه|تالي|تاليه)|مما|فيما|ياتي|يلي|كل|كلا|من|في|اذا|كان|كانت|هو|هي)',
  ),
  'gu',
);
const ASKS_A_LETTER = new RegExp(
  `(?:(?<![A-Za-z])[A-Za-z]|${ARABIC_VARIABLE})\\s*=\\s*[؟?□]`,
  'gu',
);

/** An opening bracket that nothing closes, before mathematics. «[2, 5)» is closed. */
function leavesABracketOpen(text: string): boolean {
  const open: number[] = [];
  for (const { 0: bracket, index } of text.matchAll(/[()[\]]/gu))
    if (bracket === '(' || bracket === '[') open.push(index);
    else open.pop();
  return open.some((at) => {
    const rest = text.slice(at + 1);
    // «(2 في الشكل», «(a اكتب»: a label printed with one bracket.
    return /^\s*-?[\dA-Za-z\\]/u.test(rest) && !/^\s*(?:\d{1,3}|[A-Za-z])\s+\p{L}{2}/u.test(rest);
  });
}

function isIncomplete(text: string): boolean {
  // A renderer will happily put the next operator in a superscript.
  if (/(?:\^|[÷/])\s*(?:\{\s*)?(?:[+×*/÷^=]|-\s*(?:[+×*/÷^=]|$))/u.test(text)) return true;
  if (EMPTY_GROUP.test(text) || DANGLING.test(text) || NO_LEFT_OPERAND.test(text)) return true;
  if (LOST_LEFT_OPERAND.test(text)) return true;
  if (ASKED_OPERAND.test(text) && !text.includes('=')) return true;
  if (leavesABracketOpen(text)) return true;
  const end = text.replace(/[\s.:：,،؛;؟?!]+$/u, '');
  if (ENDS_OPEN.test(end) || (ENDS_WITH_PREPOSITION.test(end) && REQUEST.test(end))) return true;
  // «2، 4، 6. ما العدد التالي؟» announces nothing.
  if (ANNOUNCES.test(end) && (/[:：]\s*$/u.test(text) || !/\d/u.test(end))) return true;
  const given = text.replace(ASKS_A_LETTER, ' ').replace(ONLY_ASKS, ' ');
  return !/\d|\p{L}{2}|[+\-×÷*/=<>≤≥≠≅^√∠△□]/u.test(given);
}

/** Whether anything but mathematics is printed: a word, or a mark that asks. */
const saysSomething = (text: string) =>
  REQUEST.test(text) || /\p{L}{3}/u.test(text.replace(/\\[A-Za-z]+/gu, ' '));

// ── Its own answer ──────────────────────────────────────────────────────────────────

const NUMBER = '-?\\d+(?:\\.\\d+)?';
const firstNumber = (text: string) => new RegExp(NUMBER, 'u').exec(text)?.[0];
/** A fraction in one line: «2\frac{1}{2}» is «2 1/2». */
const inOneLine = (text: string) =>
  text
    .replace(/(?<=\d)\s*(?=\\[dt]?frac)/gu, ' ')
    .replace(/\\[dt]?frac\s*\{\s*(\d+)\s*\}\s*\{\s*(\d+)\s*\}/gu, '$1/$2');
const SIZE = '(?:(?:\\d+\\s+)?\\d+\\s*/\\s*\\d+|\\d+(?:\\.\\d+)?)';
const VALUE = `[+-]?\\s*${SIZE}`;
/** What can stand after a value. A letter alone multiplies it, but for these. */
const UNIT = '(?:%|\\p{L}{2,12}|[mgمل](?!\\p{L}))';
function numberOf(value: string): number {
  const [top, bottom] = value.replace(/^[+-]/u, '').trim().split('/');
  const parts = top!.trim().split(/\s+/u).map(Number);
  const whole = parts.length > 1 ? parts[0]! : 0;
  const size = whole + parts.at(-1)! / (bottom === undefined ? 1 : Number(bottom));
  return value.startsWith('-') ? -size : size;
}
const numbersIn = (text: string) =>
  (inOneLine(text).match(new RegExp(VALUE, 'gu')) ?? []).map(numberOf);
/** Whether each printed value is one of the approved answer. An answer in words tells nothing. */
function areApproved(printed: readonly number[], approved: string | null): boolean {
  const known = approved === null ? [] : numbersIn(approved);
  return known.length === 0 || printed.every((value) => known.includes(value));
}
const LETTER = `(?:(?<![A-Za-z\\\\])[A-Za-z](?![A-Za-z])|${ARABIC_VARIABLE})`;

const NUMBER_WORD =
  '(?:صفر|واحد|اثن(?:ان|ين)|ثلاث|اربع|خمس|سته|ستون|ستين|سبع|ثماني|تسع|عشر|ميه|مائه)';
/**
 * «؟ الحل ٤», «. الجواب: س = ٤», «2 + 2 الناتج 4»: an answer named where a sentence opens, or
 * right after a formula. In «بيّن أن الحل …», «إذا كان الحل 4», «أوجد الناتج: 5 + 7» another word
 * of the sentence stands before it. Without «ال» it is a heading only before its colon.
 */
const NAMED_ANSWER = new RegExp(
  `(?:^|[\\n؟?.؛;:،,!(\\[]|[\\d)\\]}]|(?<![A-Za-z])[A-Za-z]|${word('اذن')})[\\s*]*` +
    `(?:[وف]?(?<name>الحل|الجواب|الاجابه|الناتج|النتيجه)(?!\\p{L})` +
    `|(?<bare>حل|ناتج|نتيجه|جواب|اجابه)(?=[\\s*]*[:：=])` +
    `|(?<![A-Za-z])(?:answer|solution)(?![A-Za-z]))` +
    `(?:\\s+(?:النهائيه?|الصحيحه?))?` +
    `(?<says>(?:[\\s*]*(?:(?:هو|هي|يساوي|تساوي|is)(?!\\p{L})|[=:：]))*)[\\s*]*`,
  'giu',
);
/** «حل: 2x = 8» and «ناتج: 5 + 7» are requests: under these only a value alone is an answer. */
const ALSO_ASKS = /^(?:حل|ناتج|نتيجه)$/u;
const ONLY_A_VALUE = new RegExp(
  `^(?:${LETTER}\\s*=\\s*)?(${VALUE})\\s*${UNIT}?\\s*(?:$|[\\n,،؛;)\\]]|\\.(?!\\d))`,
  'u',
);
const A_VALUE = new RegExp(
  `^(?:[-+(\\[]?\\s*(?:\\d|\\\\[dt]?frac|\\\\sqrt|√)|(?:[A-Za-z]|${ARABIC_VARIABLE})\\s*[=<>≤≥]|${NUMBER_WORD})`,
  'u',
);
/** These name the result of any step, so they can also give one: «. الناتج 12». */
const REPORTS_A_RESULT = /^(?:الناتج|النتيجه)$/u;

function namesItsAnswer(text: string, approved: string | null): boolean {
  return [...text.matchAll(NAMED_ANSWER)].some((match) => {
    const rest = text.slice(match.index + match[0].length);
    // A value before the request is a given: «الناتج 12. ما العدد؟».
    if (!REQUEST.test(text.slice(0, match.index + 1)) || REQUEST.test(rest)) return false;
    const { name = '', bare = '', says = '' } = match.groups!;
    if (ALSO_ASKS.test(bare)) {
      const value = ONLY_A_VALUE.exec(inOneLine(rest))?.[1];
      if (value !== undefined) return areApproved([numberOf(value)], approved);
      return approved !== null && !/\d/u.test(approved) && rest.startsWith(approved);
    }
    if (approved && rest.startsWith(approved) && !/^\.?\d/u.test(rest.slice(approved.length)))
      return true;
    if (REPORTS_A_RESULT.test(name)) {
      const known = approved === null ? undefined : firstNumber(approved);
      if (known !== undefined && known !== firstNumber(rest)) return false;
    } else if (says.trim() !== '') return /^[^\s.]/u.test(rest);
    // A long sentence goes on to say something else.
    return A_VALUE.test(rest) && (rest.match(/\p{L}{2,}/gu) ?? []).length <= 4;
  });
}

const COMPUTES = new RegExp(word('[وف]?(?:اوجد|احسب|جد|ناتج|(?:ما|كم) (?:قيمه|ناتج))'), 'u');
/** An equality that is judged, supposed or shown is never the result of the request. */
const IS_JUDGED = new RegExp(
  word('هل|صح|صحيح(?:ه)?|خطا|الخطا|خاطي(?:ه)?|اذا|حيث|ان|بين|اثبت|تحقق|برهن|المعادله|معادله'),
  'u',
);
/** «2 + 2 = 4», with no letter and no blank in it. */
const COMPUTED = new RegExp(
  `^[-(√]*\\d[\\d\\s.()√]*[+\\-×÷*/^][\\d\\s.+\\-×÷*/^()√]*=\\s*\\(?${NUMBER}(?:\\s*/\\s*${NUMBER})?\\)?\\s*(?:\\p{L}{1,12}\\s*)?$`,
  'u',
);
/** «س + 2 + 3 = 9»: the calculation starts before its first number, with what is unknown. */
const GOES_BEFORE = new RegExp(`(?:[+\\-×÷*/^=)]|${ARABIC_VARIABLE})\\s*$`, 'u');
const VALUE_OF_A_FUNCTION = new RegExp(
  `${word('[وف]?(?:اوجد|احسب)')}\\s+(?:قيمه\\s+)?[A-Za-z]\\(${NUMBER}\\)\\s*=\\s*${NUMBER}$`,
  'u',
);
/** «أوجد 2 + 2؟ 4». In «5 = ؟ + 3» the mark is a place in the calculation. */
const AFTER_THE_QUESTION = new RegExp(`[؟?]\\s*(-?${SIZE})$`, 'u');
/** «؟ x = 4», «. س = 4 أو س = -4»: values given to letters, in a sentence that ends the text. */
const ASSIGNED = `(${LETTER})\\s*=\\s*(${VALUE})\\s*${UNIT}?`;
const ENDS_ASSIGNED = new RegExp(
  `(?:[\\n؟?،,؛;]|\\.(?!\\d))\\s*(${ASSIGNED}(?:\\s*(?:[,،\\n]|او|و|or|and)\\s*${ASSIGNED})*)$`,
  'u',
);
/** «قيمة x», «أوجد س»: the letter itself is asked for, and not «قيمة x + 2». */
const ASKED_LETTER = new RegExp(
  `${word('(?:ال)?قيم(?:ه|تي)|[وف]?(?:اوجد|احسب|جد)|find')}\\s+(${LETTER})(?!\\s*(?:[+\\-×÷*/^=<>≤≥²³(\\\\]|[A-Za-z](?![A-Za-z])))`,
  'giu',
);
const SOLVES = new RegExp(word('[وف]?حل(?:ي|وا)?|solve'), 'iu');
/** The equality at the end is itself what is judged. */
const JUDGES = new RegExp(word('هل|صح|صحيح(?:ه)?|خطا|الخطا|خاطي(?:ه)?|تحقق|اثبت|بين ان'), 'u');
/** What is no unknown: a command, the label of a line, a unit, the name of a function. */
const NO_UNKNOWN = new RegExp(
  '\\\\[A-Za-z]+|(?:^|\\n)\\s*\\(?\\s*[A-Za-z\\u0621-\\u064A]\\s*\\)' +
    `|(?<=\\d)\\s*(?:[ckm]m|kg|in|ft)(?![A-Za-z])|(?:[A-Za-z]|${ARABIC_VARIABLE})(?=\\()`,
  'gu',
);
/** The unknowns of a text. «kx» is two of them. */
const UNKNOWNS = new RegExp(
  `(?<![A-Za-z])(?!(?:of|is|in|if|or|to|at|by)(?![A-Za-z]))[A-Za-z]{1,2}(?![A-Za-z])|${ARABIC_VARIABLE}`,
  'gu',
);
const unknownsIn = (text: string) =>
  text
    .replace(NO_UNKNOWN, ' ')
    .match(UNKNOWNS)
    ?.flatMap((run) => [...run]) ?? [];

/** Whether the text ends with the value of the very unknown it asks for. */
function givesItsUnknown(text: string, approved: string | null): boolean {
  const found = ENDS_ASSIGNED.exec(text);
  if (!found) return false;
  const before = text
    .slice(0, found.index)
    .replace(/(المعادله|المتباينه)\s*\([ا-يa-z]\)\s*[:：]/gu, '$1 ');
  if (JUDGES.test(before)) return false;
  const all = [...found[1]!.matchAll(new RegExp(ASSIGNED, 'gu'))];
  const given = new Set(all.map(([, letter]) => letter!));
  const values = all.map(([, , value]) => numberOf(value!));
  if (!areApproved(values, approved)) return false;
  // «ما قيمة x + 2؟ x = 5» gives x and asks for another value.
  if ([...before.matchAll(ASKED_LETTER)].some(([, letter]) => given.has(letter!))) return true;
  // «حل المعادلة 2x + y = 12؟ y = 4» leaves x to be found.
  return (
    SOLVES.test(before) &&
    /[=<>≤≥]/u.test(before) &&
    unknownsIn(before).every((letter) => given.has(letter))
  );
}

function showsItsResult(text: string, approved: string | null): boolean {
  const end = text.replace(/[\s.]+$/u, '');
  // An explicit conclusion after a calculation can even contradict the key.
  if (
    COMPUTES.test(end) &&
    !IS_JUDGED.test(end) &&
    /\d\s*[+×÷*/^-]\s*\d/u.test(end) &&
    /[.؟?؛]\s*(?:اذن|ومنه|فيكون|يساوي|تساوي|الناتج|النتيجه)\s*[:=]?\s*-?\d/u.test(end)
  )
    return true;
  const after = AFTER_THE_QUESTION.exec(inOneLine(end))?.[1];
  if (after !== undefined && areApproved([numberOf(after)], approved)) return true;
  if (givesItsUnknown(inOneLine(end), approved)) return true;
  if (!COMPUTES.test(end) || IS_JUDGED.test(end)) return false;
  if (VALUE_OF_A_FUNCTION.test(end)) return true;
  return end
    .replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/gu, '($1/$2)')
    .replace(/[{}]/gu, ' ')
    .split(/[\n؟?،؛;:：]|\.(?!\d)/u)
    .some((clause) => {
      // The words of the request stand before the calculation.
      const at = clause.search(/[-(√]*\d/u);
      if (at < 0 || /[A-Za-z□]/u.test(clause) || GOES_BEFORE.test(clause.slice(0, at)))
        return false;
      return COMPUTED.test(clause.slice(at));
    });
}

// ── A task that options can assess ──────────────────────────────────────────────────

/** Where a command stands: a sentence or a part opens, or a joining letter leads to it. */
const COMMANDED = '(?:(?:^|[\\n.:：؛;،,؟?!()\\-]|(?<!\\p{L})ثم)\\s*[وف]?|(?<!\\p{L})[وف])';
const PRODUCED = new RegExp(
  `${COMMANDED}(?:(?:ارسم|انشئ|اثبت|برهن|برر|فسر|علل|اشرح|ظلل)(?:ي|وا|ه|ها|هما)?(?!\\p{L})` +
    '|وضح(?:ي)?\\s+(?:اجابت|تبرير|السبب|سبب|لماذا|كيف|خطوات|حلك|ذلك)' +
    // Without its mark «مثل» is also "like": what it draws on tells them apart.
    '|مثل(?:ي|ه|ها|هما)?(?!\\p{L})[^.؟?\\n]{0,80}?(?:بيانيا|خط الاعداد|المستوي الاحداثي|بنموذج|بنماذج)' +
    '|(?:draw|sketch|graph|plot|prove|justify|explain|construct)(?![A-Za-z]))',
  'iu',
);
const WRITES_A_PROOF =
  /(?<!\p{L})[وف]?(?:اكتب|لكتابه|كتابه|قدم|اكمل|انقل)\s+(?:\p{L}+\s+){0,2}(?:ال)?(?:برهان|براهين|تبرير)/u;
/** «مثِّل» with its own mark, whatever it draws. */
const DRAWS_WITH_MARK = new RegExp(
  `${COMMANDED}م[\\u064B-\\u0650]*ث[\\u064B-\\u0650]*\\u0651[\\u064B-\\u0652]*ل[\\u064B-\\u0652]*(?:ه|ها|هما)?(?![\\u0621-\\u0652])`,
  'u',
);

const cannotBeChosen = (printed: string, text: string) =>
  PRODUCED.test(text) ||
  WRITES_A_PROOF.test(text) ||
  DRAWS_WITH_MARK.test(printed.replace(/\u0640/gu, ''));

/**
 * Why a printed question cannot be asked as it stands, or null. `approved` is its approved
 * answer, when known. A wording that no rule here is sure about is never refused.
 */
export function printedQuestionProblem(
  printed: string,
  approved: string | null = null,
): QuestionProblem | null {
  const text = readable(printed);
  if (!saysSomething(text)) return 'missing_request';
  if (cannotBeChosen(printed, text)) return 'not_a_choice_task';
  const answer = approved === null ? null : readable(approved) || null;
  // Preserve the distinction between a real subtraction and a result after a dash.
  const detached = /(?:\s+[—–]\s+|\s+[(\[]\s*)(-?[\d٠-٩۰-۹.٫]+)\s*[)\]]?[.؟?]?\s*$/u.exec(printed);
  if (
    detached &&
    COMPUTES.test(text) &&
    !IS_JUDGED.test(text) &&
    /\d\s*[+×÷*/^-]\s*\d+\s*$/u.test(readable(printed.slice(0, detached.index))) &&
    (answer === null || areApproved([numberOf(readable(detached[1]!))], answer))
  )
    return 'answer_shown';
  if (namesItsAnswer(text, answer) || showsItsResult(text, answer)) return 'answer_shown';
  if (shownQuestion(printed) === null) return 'not_displayable';
  return isIncomplete(text) ? 'incomplete_expression' : null;
}
