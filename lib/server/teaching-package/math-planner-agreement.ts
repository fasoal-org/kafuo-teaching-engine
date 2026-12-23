/**
 * Mathematics Planner V3 only: what CERTAINLY makes two mathematics texts different tasks, and
 * what in an explanation certainly belongs to another task than its question.
 *
 * `math-planner-identity.ts` proves that a question asks its item. This module answers the
 * opposite, and only where nobody could argue: another sign, another operation, another
 * quantity asked for, other data, the opposite condition, another final answer. Null means
 * "not shown", never "the same".
 *
 * Both texts are read in one way: their signed quantities, the operations between them, what is
 * asked for, the relations and the opposite conditions. A difference taken away is a negative
 * term, so 5 - (-3) and 5 + 3 have one reading and 12 - 5 and -12 - 5 have two.
 */
import { withoutMathMarks } from '@/lib/server/teaching-package/check-quiz-keys';
import {
  arabicNumberWords,
  normalizeGuideUnit,
} from '@/lib/server/teaching-package/guide-answer-compare';
import { westernDigits } from '@/lib/server/teaching-package/math-planner-items';

export type TaskConflict = 'sign' | 'operation' | 'target' | 'data' | 'condition' | 'result';

// ── A dash that opens a line ────────────────────────────────────────────────────────

const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/gu;
const LIST_DASH = /^[^\S\n]*-[^\S\n]+(?=\S)/gmu;
const LETTER = '[\\u0621-\\u064A]';
const LETTERS = '[\\u0621-\\u0652\\u0670]';
/** «- جا 30», «- sin x»: a function takes a sign as a number does. */
const FUNCTION =
  '(?:(?:جا|جتا|ظا|ظتا|قا|قتا|لو|لط)(?=\\s*[\\d٠-٩(\\\\]|\\s+[سصع](?![\\u0621-\\u064A]))|(?:sin|cos|tan|cot|sec|csc|log|lim|max|min|abc|xyz)(?![a-z]))';
const PROSE_WORD = `(?:${LETTER}[\\u064B-\\u0652\\u0670]*${LETTER}${LETTERS}*(?!${LETTERS})|(?:[A-Z][a-z]+|[a-z]{3,}|if|is|in|to|of|on|an|by|at|it)(?![A-Za-z]))`;
/** «- الطول + العرض» can be a sum that starts below zero, so its dash stays. */
const OPENS_PROSE = new RegExp(
  `^(?!${FUNCTION})${PROSE_WORD}(?!\\s*[+×÷*/^]|\\s+[-−–]\\s+${LETTER})`,
  'u',
);
/** «- 3 أضلاع متطابقة»: a line in words that starts with a number and works nothing out. */
const COUNTS_THINGS = new RegExp(
  `^[^-−–=+×÷*/^<>≤≥\\\\$]*${LETTERS}{3}[^-−–=+×÷*/^<>≤≥\\\\$]*$`,
  'u',
);
const count = (text: string, pattern: RegExp) => (text.match(pattern) ?? []).length;
/** Whether a text stops inside mathematics that a delimiter opened. */
const isInMath = (before: string) =>
  count(before, /(?<!\\)\\[([]/gu) > count(before, /(?<!\\)\\[)\]]/gu) ||
  count(before, /\$\$/gu) % 2 === 1 ||
  count(before, /\\begin\s*\{/gu) > count(before, /\\end\s*\{/gu);

/**
 * A text without the dashes that only mark the entries of a list. It is read before any
 * delimiter of mathematics is taken out: a dash inside one, or right before a number, a letter,
 * a bracket or TeX, is a sign. Where both readings are possible the sign stays.
 */
export function withoutListMarks(text: string): string {
  const plain = text.replace(INVISIBLE, '');
  const isList = count(plain, LIST_DASH) > 1;
  return plain.replace(LIST_DASH, (mark: string, at: number) => {
    const line = plain.slice(at + mark.length).split('\n', 1)[0]!;
    const isBullet = OPENS_PROSE.test(line) || (isList && COUNTS_THINGS.test(line));
    return isBullet && !isInMath(plain.slice(0, at)) ? ' ' : mark;
  });
}

// ── One notation ────────────────────────────────────────────────────────────────────

const SUPERSCRIPTS = '⁰¹²³⁴⁵⁶⁷⁸⁹';
const SUBSCRIPTS = '₀₁₂₃₄₅₆₇₈₉';
const asciiOf = (digits: string, set: string) =>
  [...digits].map((digit) => (digit === '⁻' ? '-' : String(set.indexOf(digit)))).join('');

const ARABIC_VARIABLE: Readonly<Record<string, string>> = { س: 'x', ص: 'y', ع: 'z' };
type Rewrite = readonly [RegExp, string];
const rewritten = (text: string, rules: readonly Rewrite[]) =>
  rules.reduce((value, [pattern, to]) => value.replace(pattern, to), text);

/** LaTeX with an argument, innermost first, and brackets around one plain term. */
const NESTED: readonly Rewrite[] = [
  [/\\sqrt\s*\{([^{}]*)\}/gu, '√($1)'],
  [/\^\s*\{([^{}]*)\}/gu, '^($1)'],
  [/_\s*(?:\{[^{}]*\}|\w)/gu, ''],
  [/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/gu, '(($1)/($2))'],
  [/\\[dt]?frac\s*(\d)\s*(\d)/gu, '($1/$2)'],
];
const SIGNS: readonly Rewrite[] = [
  [/\\(?:begin|end)\s*\{[^{}]*\}/gu, ' '],
  [/\\\\/gu, '\n'],
  [/\\(?:cdot|times|ast)(?![A-Za-z])/gu, '×'],
  [/\\div(?![A-Za-z])/gu, '/'],
  [/\\pm(?![A-Za-z])/gu, '±'],
  [/\\(?:leq?|leqslant)(?![A-Za-z])/gu, '≤'],
  [/\\(?:geq?|geqslant)(?![A-Za-z])/gu, '≥'],
  [/\\neq?(?![A-Za-z])/gu, '≠'],
  [/\\lt(?![A-Za-z])/gu, '<'],
  [/\\gt(?![A-Za-z])/gu, '>'],
  [/\\pi(?![A-Za-z])/gu, 'π'],
  [/\\angle(?![A-Za-z])/gu, '∠'],
  [/\\[A-Za-z]+|\\./gu, ' '],
];
const LETTER_FORMS: readonly Rewrite[] = [
  [/[−–—‑‒﹣－]/gu, '-'],
  [/[*·⋅∙]/gu, '×'],
  [/[÷⁄∕]/gu, '/'],
  [/<=/gu, '≤'],
  [/>=/gu, '≥'],
  [/،/gu, ','],
  [/؛/gu, ';'],
  [/؟/gu, '?'],
  [/[أإآٱ]/gu, 'ا'],
  [/ى/gu, 'ي'],
  [/ة/gu, 'ه'],
  [/ؤ/gu, 'و'],
  [/ئ/gu, 'ي'],
];
/** The number a question is printed under, and where a text points inside the book. */
const LABEL =
  /^\s*(?:\(\s*\d{1,3}\s*[a-hابجد]?\s*\)|\d{1,3}\s*[a-hابجد]?\s*[).])\s+(?=[\p{L}∠√"«])/u;
const PLACE =
  /(?<!\p{L})(?:[وفبكل]{0,2}(?:ال)?|لل)(?:مثال|تمرين|سوال|درس|شكل|صفحه|جدول|example|exercise|question|lesson|figure|page)\s*(?:رقم\s*)?\d+(?:\s?[-.]\s?\d+)*/giu;

/** A text in one notation: digits, signs, brackets and folded letters. */
function folded(text: string): string {
  let out = westernDigits(withoutMathMarks(withoutListMarks(text)))
    // «إذًا» ends an argument. Without its marks it would read «إذا», a condition.
    .replace(/(?<!\p{L})[إا]ذ(?:ًا|اً)(?!\p{L})/gu, 'اذن')
    .replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/gu, '')
    .replace(/\*\*|…|\.{3,}|_{2,}/gu, ' ')
    .replace(/٪/gu, '%')
    .replace(/(\d)٫(?=\d)/gu, '$1.')
    .replace(/(\d)٬(?=\d{3}(?!\d))/gu, '$1')
    .replace(
      new RegExp(`(⁻?[${SUPERSCRIPTS}]+)\\s*[⁄/]\\s*([${SUBSCRIPTS}]+)`, 'gu'),
      (_all, top: string, bottom: string) =>
        ` ${asciiOf(top, SUPERSCRIPTS)}/${asciiOf(bottom, SUBSCRIPTS)} `,
    )
    .replace(/[¼-¾⅐-⅞]/gu, (glyph) => ` ${glyph.normalize('NFKC').replace('⁄', '/')} `)
    .replace(
      new RegExp(`⁻?[${SUPERSCRIPTS}]+`, 'gu'),
      (digits) => `^(${asciiOf(digits, SUPERSCRIPTS)})`,
    )
    .replace(/\\(?:left|right|big|Big|bigg|Bigg|displaystyle|textstyle)(?![A-Za-z])/gu, '')
    .replace(/\^\s*\{?\s*\\(?:circ|degree)\s*\}?|\\(?:circ|degree)(?![A-Za-z])|°/gu, ' ')
    .replace(/\\(?:text|textbf|textrm|mathrm|mathbf|boxed)\s*\{([^{}]*)\}/gu, ' $1 ');
  for (let pass = 0; pass < 6; pass += 1) {
    const next = rewritten(out, NESTED);
    if (next === out) break;
    out = next;
  }
  out = rewritten(rewritten(out, SIGNS).normalize('NFKC'), LETTER_FORMS)
    .replace(LABEL, ' ')
    .replace(PLACE, ' ')
    .replace(
      new RegExp(`(?<!${LETTER})[سصع](?!${LETTER})`, 'gu'),
      (letter) => ARABIC_VARIABLE[letter]!,
    )
    // «سم²» is a unit: its 2 is no operation.
    .replace(/(?<=[\u0621-\u064A]|(?<![a-z])[ckm]?m)\s?\^\s?\(?[23]\)?/gu, ' ')
    .replace(/(?<![\d.,(])(\d{1,3}(?:,\d{3})+)(?![\d,)])/gu, (digits) => digits.replace(/,/gu, ''))
    .replace(/(?<!\p{L})(?:سالب|negative)\s+(?=[\da-z(])/gu, '-')
    // «2(3)» and «6x» multiply. A pair or a function's bracket does not.
    .replace(/([\d)])\((?=[^(),]*\))/gu, '$1×(')
    // A line that ends in a number does not multiply the letter that opens the next one.
    .replace(/(\d)[^\S\n]?(?=[xyz](?![A-Za-z]))|(\d)(?=[a-z](?![A-Za-z]))/gu, '$1$2×');
  for (let pass = 0; pass < 4; pass += 1) {
    // «(-3)» alone in its brackets is -3, except under a power.
    const next = out.replace(
      /(?<![A-Za-z])\(\s*(-?\s*(?:\d+(?:\.\d+)?(?:\s*\/\s*\d+)?|[a-z]))\s*\)(?!\s*\^)/gu,
      ' $1 ',
    );
    if (next === out) break;
    out = next;
  }
  return out;
}

/** «خمسة وعشرون» as 25. «الأعداد الثلاثة» counts what is there, and «نصف» is an operation. */
function wordsInDigits(text: string): string {
  const isNumber = (word: string) =>
    !/^(?:[وفبك]?ال|لل)|نصف|ربع|ثلث|واحد|احد/u.test(word) && arabicNumberWords(word).length === 1;
  return text.replace(new RegExp(`${LETTER}+(?: ${LETTER}+)*`, 'gu'), (run) => {
    const words = run.split(' ');
    const said: string[] = [];
    for (let at = 0; at < words.length; at += 1) {
      if (!isNumber(words[at]!)) {
        said.push(words[at]!);
        continue;
      }
      let end = at + 1;
      while (
        end < words.length &&
        isNumber(words[end]!) &&
        arabicNumberWords(words.slice(at, end + 1).join(' ')).length === 1
      )
        end += 1;
      if (words[at]!.startsWith('و')) said.push('و');
      said.push(String(arabicNumberWords(words.slice(at, end).join(' '))[0]));
      at = end - 1;
    }
    return said.join(' ');
  });
}

const NUMBER = '-?\\s?\\d+(?:\\.\\d+)?(?:\\s*/\\s*\\d+)?';
const THE_NUMBERS = '(?:(?:ل|ال|لل)?(?:عددين|عدد|اعداد|كسرين|كسور|قيمتين|قيم)\\s+|numbers?\\s+)?';
const listOf = (words: string, joins: string) =>
  new RegExp(
    `(?<!\\p{L})[وفبل]?(?:ال)?(?:${words})\\s+${THE_NUMBERS}(${NUMBER}(?:\\s*(?:${joins})\\s*${THE_NUMBERS}${NUMBER})+)`,
    'giu',
  );
const twoOf = (words: string, joins: string) =>
  new RegExp(
    `(?<!\\p{L})[وفبل]?(?:ال)?(?:${words})\\s+${THE_NUMBERS}(${NUMBER})\\s*(?:${joins})\\s*${THE_NUMBERS}(${NUMBER})`,
    'giu',
  );
const between = (words: string) => new RegExp(`(?<=\\d)\\s+(?:${words})\\s+(?=-?\\d)`, 'giu');
const joinedBy = (list: string, sign: string) =>
  ` ${list.match(new RegExp(NUMBER, 'gu'))!.join(` ${sign} `)} `;
/** An operation said in words on plain numbers, in signs: «طرح 3 من 5» is 5 - 3. */
const inSigns = (text: string) =>
  text
    .replace(
      listOf('جمع|مجموع|[نا]جمع|[نا]ضف|نضيف|sum of|add', ',\\s*و|,|و|مع|الي|and|to'),
      (_all, list: string) => joinedBy(list, '+'),
    )
    .replace(listOf('ضرب|[نا]ضرب|product of|multiply', ',|في|و|and|by'), (_all, list: string) =>
      joinedBy(list, '×'),
    )
    .replace(
      twoOf('طرح|[نا]طرح|subtract|subtracting', 'من|from'),
      (_all, taken: string, from: string) => ` ${from} - ${taken} `,
    )
    .replace(
      twoOf('قسمه|[نا]قسم|divide|dividing', 'علي|by'),
      (_all, top: string, bottom: string) => ` ${top} / ${bottom} `,
    )
    .replace(
      new RegExp(`(?<!\\p{L}|\\d\\s*)(?:ال)?(?:مربع|تربيع)\\s+${THE_NUMBERS}(\\d+)`, 'gu'),
      ' $1^2 ',
    )
    .replace(
      new RegExp(
        `(?<!\\p{L}|\\d\\s*)(?:ال)?جذر\\s+(?:(?:ال)?تربيعي\\s+)?${THE_NUMBERS}(\\d+)`,
        'gu',
      ),
      ' √$1 ',
    )
    .replace(between('زايد|plus'), ' + ')
    .replace(between('ناقص|minus'), ' - ')
    .replace(between('مضروبا في|ضرب|في|times'), ' × ')
    .replace(between('مقسوما علي|علي|divided by'), ' / ');

// ── Quantities and operations ───────────────────────────────────────────────────────

interface Token {
  text: string;
  kind: 'number' | 'letter' | 'sign' | 'relation' | 'open' | 'close' | 'joint' | 'other';
}
const SPLITS = /\n|\d+(?:\.\d+)?|[\u0621-\u064A]+|[xyz]{2,3}(?![A-Za-z])|[A-Za-zα-ω]+|[^\s]/gu;
function tokensOf(text: string): Token[] {
  return [...text.matchAll(SPLITS)].flatMap(([raw]): Token[] => {
    if (/^\d/u.test(raw)) return [{ text: String(Number(raw)), kind: 'number' }];
    if (/^(?:[xyz]{2,3}|[a-zα-ω])$/u.test(raw))
      return [...raw].map((letter) => ({ text: letter, kind: 'letter' }));
    if (/^[+\-×/^√]$/u.test(raw)) return [{ text: raw, kind: 'sign' }];
    if (/^[=<>≤≥≠]$/u.test(raw)) return [{ text: raw, kind: 'relation' }];
    if (raw === '(') return [{ text: raw, kind: 'open' }];
    if (raw === ')') return [{ text: raw, kind: 'close' }];
    if (/^(?:[,;و]|and)$/u.test(raw)) return [{ text: raw, kind: 'joint' }];
    return [{ text: raw, kind: 'other' }];
  });
}

/** A term by its name, «4», «x», «^2» or a bracket, and the sign it is taken with. */
interface Quantity {
  name: string;
  isNegative: boolean;
}
interface Terms {
  quantities: Quantity[];
  /** `add` holds subtraction as well: what is taken away is a negative term. */
  operations: string[];
}
const OPERATION_OF: Readonly<Record<string, string>> = {
  '+': 'add',
  '-': 'add',
  '×': 'mul',
  '/': 'div',
};
const isInTerms = (token: Token | undefined) =>
  token !== undefined && ['number', 'letter', 'sign', 'open', 'close'].includes(token.kind);
const endsTerm = (token: Token | undefined) =>
  token !== undefined && ['number', 'letter', 'close'].includes(token.kind);
const startsTerm = (token: Token | undefined) =>
  token !== undefined &&
  (['number', 'letter', 'open'].includes(token.kind) || token.text === '-' || token.text === '√');

function termsOf(tokens: readonly Token[]): Terms {
  const quantities: Quantity[] = [];
  const operations: string[] = [];
  let [isNegative, isPower] = [false, false];
  tokens.forEach((token, at) => {
    const [before, after] = [tokens[at - 1], tokens[at + 1]];
    const add = (name: string) => {
      quantities.push({ name: isPower ? `^${name}` : name, isNegative });
      [isNegative, isPower] = [false, false];
    };
    if (token.kind === 'number') add(token.text);
    else if (token.kind === 'letter') {
      // A letter named in a sentence («قيمة x») carries no sign.
      const isWritten = [before, after].some(
        (beside) => beside !== undefined && /^(?:sign|relation|open|close)$/u.test(beside.kind),
      );
      if (isWritten) add(token.text);
      else [isNegative, isPower] = [false, false];
    } else if (token.kind === 'open') add('(');
    else if (token.kind !== 'sign') [isNegative, isPower] = [false, false];
    else if (token.text === '^') {
      operations.push('pow');
      isPower = true;
    } else if (token.text === '√') {
      operations.push('root');
      add('√');
    } else {
      if (endsTerm(before) && startsTerm(after)) operations.push(OPERATION_OF[token.text]!);
      if (token.text === '-') isNegative = !isNegative;
    }
  });
  return { quantities, operations: operations.sort() };
}

const spelled = ({ name, isNegative }: Quantity) => `${isNegative ? '-' : ''}${name}`;
const signedOf = (all: readonly Quantity[]) => all.map(spelled).sort().join(' ');
const namesOf = (all: readonly Quantity[]) =>
  all
    .map(({ name }) => name)
    .sort()
    .join(' ');
const numbersOf = (all: readonly Quantity[]) => all.filter(({ name }) => /\d/u.test(name));

interface Relation {
  sign: string;
  left: Token[];
  right: Token[];
}
interface Reading {
  text: string;
  /** The text before its words are turned into digits and signs. */
  written: string;
  terms: Terms;
  /** Each calculation in numbers alone, once. */
  calculations: Terms[];
  /** Two or more bare numbers, one after another. */
  lists: Quantity[][];
  relations: Relation[];
  /** «(-1,5)» as it stands. */
  pairs: string[];
}

function readingOf(text: string): Reading {
  const written = folded(text);
  const said = inSigns(wordsInDigits(written));
  const tokens = tokensOf(said);
  const calculations = new Map<string, Terms>();
  const lists: Quantity[][] = [];
  const relations: Relation[] = [];
  let listEnd = -1;
  for (let at = 0; at < tokens.length; at += 1) {
    if (tokens[at]!.kind === 'relation') {
      let [from, to] = [at, at + 1];
      while (isInTerms(tokens[from - 1])) from -= 1;
      while (isInTerms(tokens[to])) to += 1;
      relations.push({
        sign: tokens[at]!.text,
        left: tokens.slice(from, at),
        right: tokens.slice(at + 1, to),
      });
    }
    if (!isInTerms(tokens[at]) || tokens[at]!.kind === 'letter') continue;
    // A run of numbers and signs. Beside a letter it is a part of something else.
    let to = at;
    while (
      isInTerms(tokens[to]) &&
      tokens[to]!.kind !== 'letter' &&
      !(to > at && tokens[to]!.kind === 'number' && endsTerm(tokens[to - 1]))
    )
      to += 1;
    const run = tokens.slice(at, to);
    const terms = termsOf(run);
    const isPart = tokens[at - 1]?.kind === 'letter' || tokens[to]?.kind === 'letter';
    if (!isPart && terms.operations.length > 0 && numbersOf(terms.quantities).length > 0)
      calculations.set(`${terms.operations.join(' ')}|${signedOf(terms.quantities)}`, terms);
    if (!isPart && /^-?\d[\d.]*$/u.test(run.map((token) => token.text).join(''))) {
      const joints = tokens.slice(listEnd, at);
      const goesOn =
        listEnd >= 0 && joints.length > 0 && joints.every((token) => token.kind === 'joint');
      if (goesOn) lists.at(-1)!.push(...terms.quantities);
      else lists.push([...terms.quantities]);
      listEnd = to;
    } else listEnd = -1;
    at = to - 1;
  }
  return {
    text: said,
    written,
    terms: termsOf(tokens),
    calculations: [...calculations.values()],
    lists: lists.filter((list) => list.length > 1),
    relations,
    pairs: [...said.matchAll(/[([]\s*[^\s()[\],;][^()[\],;]*[,;][^()[\],;]+[)\]]/gu)].map(
      ([pair]) => pair.replace(/\s+/gu, '').replace(/;/gu, ','),
    ),
  };
}

// ── What is asked for ───────────────────────────────────────────────────────────────

/** The core of a word with what Arabic joins to it, or its English forms. */
const concept = (core: string, english: string) =>
  new RegExp(
    `(?<!\\p{L})([وف]?)(?:[بكل]?(?:ال)?|لل)(?:${core})(ه|ها|هما|هم)?(?!\\p{L})|(?<![a-z])(?:${english})(?![a-z])`,
    'giu',
  );
const MOST = '(?:ال)?(?:اكبر|اعلي|كبري|عظمي)';
const LEAST = '(?:ال)?(?:اصغر|ادني|اقل|صغري)';
/** One entry for each quantity, the longer wordings first: a phrase is read once. */
const CONCEPTS: ReadonlyArray<readonly [name: string, pattern: RegExp]> = [
  [
    'median',
    concept(
      'وسيط|(?:متوسط|معدل)\\s+(?:ال)?(?:قيمتين|عددين)\\s+(?:ال)?(?:اوسطين|وسطيين|وسطيتين)|(?:قيمه|عدد)\\s+(?:ال)?(?:وسطي|اوسط)',
      'medians?',
    ),
  ],
  ['mode', concept('منوال|(?:قيمه\\s+|عدد\\s+)?(?:ال)?اكثر(?:ها)?\\s+تكرارا', 'modes?')],
  [
    'range',
    concept(
      `مدي|مدا(?=ه)|فرق\\s+بين\\s+(?:\\S+\\s+)?(?:${MOST}|${LEAST})\\s+(?:\\S+\\s+)?و?(?:ال)?(?:\\S+\\s+)?(?:${MOST}|${LEAST})|[نا]?طرح\\s+(?:\\S+\\s+)?${LEAST}\\s+(?:\\S+\\s+)?من\\s+(?:\\S+\\s+)?${MOST}`,
      'ranges?',
    ),
  ],
  [
    'mean',
    concept(
      '(?:متوسط|وسط)\\s+(?:ال)?حسابي|متوسط|(?:قسمه\\s+)?مجموع(?:\\s+[^\\s\\d]+){0,2}\\s+(?:مقسوما\\s+)?علي\\s+عدد(?=ها|هم)',
      'means?|averages?',
    ),
  ],
  ['slope', concept('معدل\\s+(?:ال)?تغير|(?<!\\d\\s*)ميل', 'slopes?|gradients?')],
  ['intercept', concept('مقطع', '[xy]?[ -]?intercepts?')],
  ['perimeter', concept('محيط', 'perimeters?|circumferences?')],
  ['area', concept('مساح(?:ه|ت)', 'areas?')],
  ['volume', concept('حجم', 'volumes?')],
  ['domain', concept('مجال', 'domains?')],
  ['probability', concept('احتمال', 'probabilit(?:y|ies)')],
  // «نصف القطر» is a radius.
  ['half', concept('نصف(?!\\s*(?:ال)?(?:قطر|اقطار|دايره|كره|مستقيم))', 'half')],
  ['double', concept('ضعف|ضعفي', 'double|twice')],
  ['remainder', concept('باقي', 'remainders?')],
  ['reciprocal', concept('مقلوب', 'reciprocals?')],
  ['sum', concept('مجموع|[نا]?جمع', 'sums?|add')],
  ['difference', concept('فرق|[نا]?طرح', 'differences?|subtract')],
  ['product', concept('[نا]?ضرب|جداء', 'products?|multiply')],
  ['quotient', concept('قسمه|[نا]قسم|مقسوما|خارج', 'quotients?|divide')],
];
/** Quantities of which a question asks one or another. */
const FAMILIES: ReadonlyArray<ReadonlySet<string>> = [
  new Set(['mean', 'median', 'mode', 'range', 'sum', 'product']),
  new Set(['range', 'domain']),
  new Set(['perimeter', 'area', 'volume']),
  new Set(['slope', 'intercept']),
  new Set(['sum', 'difference', 'product', 'quotient']),
];
const isArithmetic = (name: string) => FAMILIES.at(-1)!.has(name);
const areRivals = (a: string, b: string) =>
  a !== b && FAMILIES.some((family) => family.has(a) && family.has(b));
/** What changes the value it stands before, and how else a text can say it. */
const CHANGES: Readonly<Record<string, RegExp>> = {
  half: /\/\s*2(?!\d)|0\.5(?!\d)|(?<!\d)50\s*%|منتصف/u,
  double: /(?<!\d)2\s*×|×\s*2(?!\d)|مثل/u,
  remainder: /(?!)/u,
  reciprocal: /(?<!\d)1\s*\//u,
};

/** The text with a mark for each quantity it names: «&» joins one, «~» says whose it is. */
const tagged = (written: string) =>
  CONCEPTS.reduce(
    (text, [name, pattern]) =>
      text.replace(
        pattern,
        (_all, joined: string | undefined, owner: string | undefined) =>
          ` ${joined ? '&' : ''}@${name.toUpperCase()}${owner ? '~' : ''} `,
      ),
    written,
  );
const conceptsIn = (written: string) =>
  new Set([...tagged(written).matchAll(/@([A-Z]+)/gu)].map(([, name]) => name!.toLowerCase()));

const REQUEST =
  /(?<!\p{L})[وف]?(?:ما|اوجد|احسب|جد|حدد|كم|find|what|calculate|compute|determine)(?!\p{L})([^.?!;\n]*)/giu;
/** Where what is asked for ends and what is given starts. */
const GIVEN_NEXT =
  /(?<!\p{L})(?:[وف]?(?:اذا|حيث|علما|الذي|التي|اللذ\p{L}+|اللت\p{L}+|عندما|عند|بحيث|ثم|طول)|ال?مار|if|that|whose|when|given)(?!\p{L})|[\d:]/u;

/** The quantities a text asks for, apart from what only changes one: half of it, its double. */
function requestedIn(written: string): { quantities: Set<string>; changes: Set<string> } {
  const quantities = new Set<string>();
  const changes = new Set<string>();
  for (const [, rest] of tagged(written).matchAll(REQUEST)) {
    const words = rest!.split(GIVEN_NEXT, 1)[0]!.split(/\s+/u).filter(Boolean);
    const first = words.findIndex((word) => word.includes('@'));
    if (first < 0 || first > 4) continue;
    let isFound = false;
    for (const word of words.slice(first)) {
      const [, joined, name, owner] = /^(&?)@([A-Z]+)(~?)$/u.exec(word) ?? [];
      if (!name) continue;
      const said = name.toLowerCase();
      if (!isFound && said in CHANGES) changes.add(said);
      else if (!isFound || (joined && !owner)) {
        quantities.add(said);
        isFound = true;
      }
    }
  }
  return { quantities, changes };
}

/** «أوجد قيمة …», «ما ناتج …»: the value itself is what is asked for. */
const PLAIN_VALUE =
  /(?<!\p{L})[وف]?(?:ما|اوجد|احسب|جد|حدد|find|what is|calculate|compute)\s+(?:the\s+)?(?:قيمه|ناتج|value|result)(?!\p{L})/iu;

/** Both texts name what they want, and these are certainly two quantities. */
function targetConflict(asked: Reading, printed: Reading): boolean {
  const [mine, theirs] = [asked, printed].map(({ written }) => requestedIn(written));
  const [says, prints] = [asked, printed].map(({ written }) => conceptsIn(written));
  // «قسمة المجموع على 2» for «نصف المجموع»: an operation the other text names as well.
  const isAnother = (a: string, b: string) =>
    areRivals(a, b) && !(isArithmetic(a) && prints!.has(a)) && !(isArithmetic(b) && says!.has(b));
  const [a, b] = [[...mine!.quantities], [...theirs!.quantities]];
  if (a.length > 0 && b.length > 0 && a.every((one) => b.every((other) => isAnother(one, other))))
    return true;
  // «نصف القيمة» against «القيمة»: only where the other text names what it wants as well. One
  // that names nothing known here may say the same in words nobody listed.
  const isMissing = (change: string, from: Reading, named: ReadonlySet<string>, wants: number) =>
    (wants > 0 || PLAIN_VALUE.test(from.written)) &&
    !named.has(change) &&
    !CHANGES[change]!.test(from.text);
  if ([...mine!.changes].some((change) => isMissing(change, printed, prints!, b.length)))
    return true;
  if ([...theirs!.changes].some((change) => isMissing(change, asked, says!, a.length))) return true;
  // «قيمة x» against «قيمة y».
  const [letter, own] = [asked, printed].map(({ written }) => [
    ...new Set(
      [...written.matchAll(/(?<!\p{L})[وف]?(?:ال)?قيمه\s+([a-z])(?![a-z])/gu)].map(([, x]) => x),
    ),
  ]);
  return letter!.length === 1 && own!.length === 1 && letter![0] !== own![0];
}

// ── Conditions ──────────────────────────────────────────────────────────────────────

/** Conditions that exclude one another. */
const OPPOSITES: ReadonlyArray<ReadonlyArray<readonly [string, RegExp]>> = [
  [
    ['parallel', concept('[يت]?وازي|مواز(?:ي|يا|يه)?|متوازي(?:ان|ين|ه|ات|تان|تين)', 'parallel')],
    [
      'perpendicular',
      concept('[يت]?عامد|عمودي(?:ا|ه|ان|ين)?|متعامد(?:ان|ين|ه|ات|تان|تين)?', 'perpendicular'),
    ],
  ],
  [
    ['complementary', concept('متتام(?:ان|ين|ه|تان|تين)', 'complementary')],
    ['supplementary', concept('متكامل(?:ان|ين|ه|تان|تين)', 'supplementary')],
  ],
  [
    ['even', concept('زوجي(?:ه|ا|ان|ين)?', 'even')],
    ['odd', concept('فردي(?:ه|ا|ان|ين)?', 'odd')],
  ],
  [
    ['ascending', concept('تصاعدي(?:ا|ه)?', 'ascending')],
    ['descending', concept('تنازلي(?:ا|ه)?', 'descending')],
  ],
];
const DENIED_NEXT = /(?<!\p{L})[وف]?(?:غير|ليس|ليسا|ليست|ليستا|لا|not)\s*$/u;
/** Which of two opposite conditions a text sets, each as it is or denied. */
const setsOf = (written: string, family: (typeof OPPOSITES)[number]) =>
  new Set(
    family.flatMap(([name, pattern]) =>
      [...written.matchAll(pattern)].map(
        (match) => `${DENIED_NEXT.test(written.slice(0, match.index)) ? 'not ' : ''}${name}`,
      ),
    ),
  );
const areApart = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  a.size > 0 && b.size > 0 && ![...a].some((entry) => b.has(entry));

/** The numbers a text compares with in words: «أقل من 4» gives `4`. */
const comparedWith = (text: string, words: string) =>
  new Set(
    [
      ...text.matchAll(
        new RegExp(
          `(?<!\\p{L}|(?:لا|ليس|ليست)\\s+)(?:${words})(?:\\s+[^\\s\\d]+){0,3}?\\s+∠?(-?\\d+)`,
          'giu',
        ),
      ),
    ].map(([, value]) => value!),
  );
const GREATER = '(?:اكبر|اكثر|اعلي)\\s+من|(?:greater|more)\\s+than';
const LESS = '(?:اصغر|اقل|ادني)\\s+من|less\\s+than';

/** Each relation by its two sides, turned one way: «3 < x» is «x > 3». */
function relationsIn({ relations }: Reading): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>();
  for (const { sign, left, right } of relations) {
    const [a, b] = [left, right].map((side) => side.map(({ text }) => text).join(''));
    if (!a || !b) continue;
    const isTurned = a > b;
    const turned = { '<': '>', '>': '<', '≤': '≥', '≥': '≤' }[sign] ?? sign;
    const key = isTurned ? `${b}|${a}` : `${a}|${b}`;
    found.set(key, (found.get(key) ?? new Set()).add(isTurned ? turned : sign));
  }
  return found;
}

function conditionConflict(asked: Reading, printed: Reading): boolean {
  const [mine, theirs] = [asked, printed].map(relationsIn);
  if ([...mine!].some(([sides, signs]) => areApart(signs, theirs!.get(sides) ?? new Set())))
    return true;
  const isTurned = (from: Reading, to: Reading) => {
    const [greater, less] = [comparedWith(from.text, GREATER), comparedWith(to.text, LESS)];
    const [also, too] = [comparedWith(to.text, GREATER), comparedWith(from.text, LESS)];
    return [...greater].some((value) => less.has(value) && !also.has(value) && !too.has(value));
  };
  if (isTurned(asked, printed) || isTurned(printed, asked)) return true;
  return OPPOSITES.some((family) =>
    areApart(setsOf(asked.written, family), setsOf(printed.written, family)),
  );
}

// ── The same data and the same signs ────────────────────────────────────────────────

/** How a text writes its parts: 0.5, 1/2 and 50% are one number in three forms. */
const formsOf = (text: string) =>
  [/\d\.\d/u, /\d\s*\/\s*\d/u, /%/u].map((form) => form.test(text)).join(' ');
const UNIT =
  /(?<!\p{L})(?:سم|مم|ملم|كم|م|متر\p{L}*|سنتيمتر\p{L}*|ملل?يمتر\p{L}*|كيلو\p{L}+|جرام\p{L}*|غرام\p{L}*|كجم|جم|طن|لتر\p{L}*|مل|ثاني\p{L}+|ثواني?|دقيقه|دقايق|ساع\p{L}+|يوم\p{L}*|ايام|اسبوع\p{L}*|اسابيع|شهر\p{L}*|سن\p{L}+|cm|mm|km|m|kg|g)(?!\p{L})/gu;
const unitsOf = (text: string) => [...new Set(text.match(UNIT) ?? [])].sort().join(' ');

/** The names on each side of the only equation of a text, or null. */
function equationOf({ relations }: Reading): { sides: Terms[]; shape: string } | null {
  const [only, ...more] = relations.filter(({ sign }) => sign === '=');
  if (!only || more.length > 0) return null;
  const sides = [only.left, only.right].map(termsOf);
  const shape = sides
    .map(({ quantities }) => namesOf(quantities))
    .sort()
    .join('=');
  return { sides, shape };
}

/** «4 / 12» for «12 / 4»: one division or power turned round. */
const orderOf = ({ quantities, operations }: Terms) =>
  operations.length === 1 && operations[0] === 'div' ? quantities.map(spelled).join(' ') : '';

function calculationConflict(asked: Reading, printed: Reading): TaskConflict | null {
  const [mine, ...others] = asked.calculations;
  const [theirs, ...more] = printed.calculations;
  if (!mine || !theirs || others.length + more.length > 0) return null;
  if (formsOf(asked.text) !== formsOf(printed.text)) return null;
  if (mine.operations.join(' ') !== theirs.operations.join(' ')) return 'operation';
  const [a, b] = [mine, theirs].map(({ quantities }) =>
    quantities.filter(({ name, isNegative }) => name !== '(' || isNegative),
  );
  if (namesOf(numbersOf(a!)) !== namesOf(numbersOf(b!))) return 'data';
  if (signedOf(numbersOf(a!)) !== signedOf(numbersOf(b!))) return 'sign';
  return orderOf(mine) === orderOf(theirs) ? null : 'operation';
}

function dataConflict(asked: Reading, printed: Reading): TaskConflict | null {
  const [mine, theirs] = [asked.terms, printed.terms];
  const isSameForm =
    formsOf(asked.text) === formsOf(printed.text) && unitsOf(asked.text) === unitsOf(printed.text);
  const [list, ...others] = asked.lists;
  const [own, ...more] = printed.lists;
  const isData =
    !!list && !!own && others.length + more.length === 0 && Math.max(list.length, own.length) > 2;
  if (isData && isSameForm && signedOf(list) !== signedOf(own))
    return namesOf(list) === namesOf(own) ? 'sign' : 'data';

  // An equation with a term moved over is written anew: neither its signs nor its operations tell.
  const isMoved = equationOf(asked)?.shape !== equationOf(printed)?.shape;
  const isSameNames = namesOf(mine.quantities) === namesOf(theirs.quantities);
  const [a, b] = [mine, theirs].map(({ operations }) => new Set(operations));
  const [numbers, printedNumbers] = [mine, theirs].map(({ quantities }) => numbersOf(quantities));
  if (
    numbers!.length > 1 &&
    namesOf(numbers!) === namesOf(printedNumbers!) &&
    a!.size > 0 &&
    b!.size > 0 &&
    [...a!].sort().join(' ') !== [...b!].sort().join(' ') &&
    (!isMoved || asked.relations.length === 0)
  )
    return 'operation';

  // «من 2 إلى 6» can be written 2 - 6, where the dash takes nothing away.
  const isRange = [asked, printed].some(({ text }) => /\d\s+(?:الي|to)\s+-?\d/u.test(text));
  if (!isRange && !(isMoved && equationOf(asked) && equationOf(printed))) {
    if (isSameNames && signedOf(mine.quantities) !== signedOf(theirs.quantities)) return 'sign';
    const signs = (all: readonly Quantity[], name: string) =>
      new Set(all.filter((entry) => entry.name === name).map((entry) => String(entry.isNegative)));
    const names = new Set(mine.quantities.map(({ name }) => name));
    if (
      [...names].some((name) =>
        areApart(signs(mine.quantities, name), signs(theirs.quantities, name)),
      )
    )
      return 'sign';
  }

  // One number in place of another. A number only added or only left out is not certain here.
  const inDigits = ({ written }: Reading) => numbersOf(termsOf(tokensOf(written)).quantities);
  const isAbsent = (all: readonly Quantity[], from: Terms) =>
    all.some(({ name }) => !from.quantities.some((entry) => entry.name === name));
  if (isSameForm && isAbsent(inDigits(asked), theirs) && isAbsent(inDigits(printed), mine))
    return 'data';
  // The same numbers in other pairs: «(5, -1)» for «(-1, 5)».
  const isPaired = asked.pairs.length > 0 && asked.pairs.length === printed.pairs.length;
  const [pairs, printedPairs] = [asked, printed].map((from) => [...from.pairs].sort().join(' '));
  return isPaired && isSameNames && pairs !== printedPairs ? 'data' : null;
}

/** What certainly makes `asked` another task than `printed`, or null: not shown. */
export function taskConflict(asked: string, printed: string): TaskConflict | null {
  const [mine, theirs] = [readingOf(asked), readingOf(printed)];
  if (targetConflict(mine, theirs)) return 'target';
  const found = calculationConflict(mine, theirs);
  if (found) return found;
  if (conditionConflict(mine, theirs)) return 'condition';
  return dataConflict(mine, theirs);
}

// ── What an explanation claims ──────────────────────────────────────────────────────

/** What a sentence denies or calls a mistake. */
const DENIES =
  /(?<!\p{L})(?:[وفب]?(?:لا|ليس|ليست|لم|لن|غير|بدل|بدلا|خلاف|عكس|ال?خطا|خطا|خاطي|خاطيه|(?:ال)?شايعه?|(?:ال)?اخطاء|[يت]?خلط|اخطا|[يت]خطي|[يت]ظن|[يت]توهم|[نت]?تجنب|احذر|انتبه)|not|wrong|mistake|incorrect)(?!\p{L})/iu;
/** What it only supposes, checks, or says of an option. */
const ASIDE =
  /(?<!\p{L})(?:(?:[وف]?لل|[وفبل]?(?:ال)?)(?:اذا|لو|خيار|بديل|تحقق|تاكد|نتحقق|نتاكد)|if|check|verify|option)(?!\p{L})/iu;
/** The sentences of a folded text. «وليس الوسيط» stands alone: what is before it is claimed. */
const sentencesOf = (written: string) =>
  written
    .split(/[?!;\n]|\.(?!\d)|(?=\s[وف]?(?:ليس|ليست|لا|لم|بدلا?|بخلاف|بعكس|not)\s)/u)
    .filter((sentence) => sentence.trim() !== '');

const SCALAR = /^\s*(-?)\s*(\d+(?:\.\d+)?)(?:\s*\/\s*(\d+(?:\.\d+)?))?\s*$/u;
function scalarOf(text: string): number | null {
  const [, sign, top, bottom] = SCALAR.exec(text) ?? [];
  if (top === undefined || Number(bottom ?? 1) === 0) return null;
  return (sign ? -1 : 1) * (Number(top) / Number(bottom ?? 1));
}
/** An approved answer that is one number, with its unit. */
function approvedNumber(approved: string): { value: number; unit: string } | null {
  const text = folded(approved);
  if (/تقريب/u.test(text)) return null;
  const [, number, unit] =
    /^\s*(?:[a-z]\s*=\s*)?(-?\s*\d+(?:\.\d+)?(?:\s*\/\s*\d+)?)\s*(%|°|[\u0621-\u064A\s]*|[a-z]{2,})\s*$/u.exec(
      text,
    ) ?? [];
  const value = number === undefined ? null : scalarOf(number);
  return value === null ? null : { value, unit: (unit ?? '').trim() };
}

const FINAL =
  /(?<!\p{L})[وف]?(?:(?:ال)?(?:اجابه|جواب)(?:\s+(?:ال)?(?:صحيحه|صحيح|نهاييه|نهايي))?|(?:ال)?(?:ناتج|نتيجه)\s+(?:ال)?(?:نهايي|نهاييه)|(?:the\s+)?(?:final\s+|correct\s+)?answer)(?:\s*(?:هي|هو|is|يساوي|تساوي|[:=]))*\s*((?:[a-z]\s*=\s*)?[-+\d.\s×/()=√^]*\d[)\s]*)(.*)$/iu;
interface Approved {
  value: number;
  unit: string;
}
/** Two answers, a term of an expression, «3π», or «3 درجات تحت الصفر»: no single value here. */
const NO_SCALAR_NEXT =
  /^\s*(?:(?:,|و|او|or|and)\s*-?\d|[a-zπ](?![a-z])|[\^(]|[-+×/]\s*[\da-z(√π])|^[^,\d]*تحت\s+(?:ال)?صفر/u;
/** The last value of a chain of notation, in the approved unit, or null: not one, or not known. */
function valueIn(notation: string, rest: string, approved: Approved): number | null {
  if (NO_SCALAR_NEXT.test(rest)) return null;
  const value = scalarOf(notation.split('=').at(-1)!);
  if (value === null || /^\s*%/u.test(rest) !== (approved.unit === '%')) return null;
  const unit = /^\s*([\p{L}]+)/u.exec(rest)?.[1] ?? '';
  const isMeasured = unit !== '' && unitsOf(unit) !== '' && approved.unit !== '';
  return isMeasured && normalizeGuideUnit(unit) !== normalizeGuideUnit(approved.unit)
    ? null
    : value;
}
function agrees(value: number, approved: Approved, sentence: string): boolean {
  const room = /تقريب|approx/u.test(sentence) ? 0.05 : 0.01;
  return (
    Math.abs(value - approved.value) <=
    room * Math.max(Math.abs(value), Math.abs(approved.value)) + 1e-9
  );
}
/** Whether a sentence announces a final answer that is not the approved number. */
function statesAnother(sentence: string, approved: Approved): boolean {
  const [, notation, rest] = FINAL.exec(sentence) ?? [];
  if (notation === undefined || rest === undefined) return false;
  const value = valueIn(notation, rest, approved);
  return value !== null && !agrees(value, approved, sentence);
}

const IS = '(?:\\s*(?:هي|هو|[يت]ساوي|is|equals|=))+';
const NOTATION = /^\s*([-+\d.\s×/()=√^]*\d[)\s]*)(.*)$/u;
/** «جا x», «نصف x»: the value is of something made from the letter. */
const MADE_FROM =
  'sin|cos|tan|log|half|twice|جا|جتا|ظا|لو|نصف|ضعف|ثلث|ربع|مربع|مكعب|جذر|مقلوب|معكوس|امثال';
/** «عند x = 2», «نعوض بقيمة x = 3»: a value that is only tried or put in. */
const TRIED =
  /(?<!\p{L})(?:[وف]?(?:عند|عندما|حيث|[نب]فرض|نفترض|بافتراض|بوضع|نضع|[نا]?عوض|عوضنا|ب(?:ال)?تعويض|[نا]?جرب|جربنا|نختبر)|when|at|for|suppose|let|substitut\p{L}*|try)(?:\s+[^\s\d=]+){0,2}\s*$/u;

const ASKS =
  /(?<!\p{L})[وف]?(?:(?:اوجد|احسب|جد|حدد|ما|كم|find|calculate|compute|determine|what)(?!\p{L})(?!\s+(?:هو\s+)?حل(?!\p{L}))|(?:حل|solve)(?!\p{L}))/giu;

/** The one letter whose value a printed question asks for and nothing after it, or null. */
function askedLetter(printed: Reading): string | null {
  // «حل المعادلة ثم أوجد 5x»: the letter is a step on the way.
  if (count(printed.written, ASKS) !== 1) return null;
  const named = [
    ...printed.written.matchAll(
      /(?<!\p{L})(?:[وف]?(?:ال)?قيمه|value of)\s+(?:(?:ال)?متغير\s+)?([a-z])(?![a-z])(?!\s*[-+×/^(])/gu,
    ),
  ].map(([, letter]) => letter!);
  const solves = /(?<!\p{L})(?:[وف]?حل|solve)(?!\p{L})/iu.test(printed.written);
  const equation = named.length === 0 && solves ? equationOf(printed) : null;
  const letters = (equation?.sides ?? []).flatMap(({ quantities }) =>
    quantities.flatMap(({ name }) => /[a-z]/u.exec(name)?.[0] ?? []),
  );
  const [letter, ...more] = new Set([...named, ...letters]);
  return letter !== undefined && more.length === 0 ? letter : null;
}

/**
 * Whether an explanation gives the asked letter or the asked quantity one value, which is not
 * the approved one, and never comes to the approved one. A number the question prints itself
 * («نقسم على 4») is no answer yet: it counts only where the text comes to it.
 */
function givesAnotherValue(
  claimed: readonly string[],
  certain: readonly string[],
  printed: Reading,
  approved: Approved,
): boolean {
  const letter = askedLetter(printed);
  const { quantities, changes } = requestedIn(printed.written);
  const [target, ...more] = quantities;
  // «نصف المحيط», a perpendicular: the quantity itself is a step on the way.
  const isStep =
    changes.size > 0 || /عمودي|عامد|perpendicular/iu.test(printed.written) || more.length > 0;
  if (letter === null ? target === undefined || isStep : quantities.size > 0) return false;
  const mark = `@${(target ?? '').toUpperCase()}`;
  const head = new RegExp(
    letter !== null
      ? `(?<![a-z]|[\\d∠√^×/+\\-|]\\s*|(?<!\\p{L})(?:${MADE_FROM})\\s+)${letter}${IS}`
      : `(?<!@(?:HALF|DOUBLE|RECIPROCAL)~?\\s+)${mark}(?![A-Z~])(?:\\s+(?!(?:هي|هو|[يت]ساوي)\\s)(${LETTER}+))?${IS}`,
    'gu',
  );
  const readable = (text: string) =>
    letter !== null ? wordsInDigits(text) : tagged(wordsInDigits(text));
  const question = readable(printed.written);
  // A value the question gives is not the one it asks for.
  if (question.search(head) >= 0) return false;
  const values = new Set<number>();
  for (const sentence of certain) {
    const said = readable(sentence);
    for (const match of said.matchAll(head)) {
      if (TRIED.test(said.slice(0, match.index))) continue;
      // «مساحة المربع» on the way to «مساحة المنطقة المظللة».
      const owner = match[1];
      if (owner && !new RegExp(`${mark}\\s+${owner}(?!\\p{L})`, 'u').test(question)) continue;
      const [, notation, rest] = NOTATION.exec(said.slice(match.index + match[0].length)) ?? [];
      const value = notation === undefined ? null : valueIn(notation, rest!, approved);
      // One value that cannot be read may be the approved one.
      if (value === null || agrees(value, approved, sentence)) return false;
      values.add(value);
    }
  }
  if (values.size === 0) return false;
  const isPrinted = numbersOf(printed.terms.quantities).some(
    ({ name, isNegative }) => (isNegative ? -1 : 1) * Number(name) === approved.value,
  );
  const comesTo = new RegExp(
    `${isPrinted ? '(?<=(?:=|هو|هي|[يت]ساوي|نفسه|ناتج|جواب|اجابه|[نت]حصل\\s+علي|نجد|اي)\\s*)' : '(?<![\\d.])'}-?\\s?\\d+(?:\\.\\d+)?(?:\\s*/\\s*\\d+(?:\\.\\d+)?)?`,
    'gu',
  );
  return !claimed.some((sentence) =>
    (wordsInDigits(sentence).match(comesTo) ?? []).some((written) => {
      const value = scalarOf(written);
      return value !== null && agrees(value, approved, sentence);
    }),
  );
}

/** The quantities an explanation can only name when it works them out. */
const WORKED_OUT = new Set(['mean', 'median', 'mode', 'range', 'perimeter', 'area']);

/** Whether an explanation works out another quantity than the printed question asks for. */
function explainsAnother(
  claimed: readonly string[],
  printed: Reading,
  work: Reading,
): TaskConflict | null {
  const [target, ...more] = requestedIn(printed.written).quantities;
  if (target === undefined || more.length > 0 || !WORKED_OUT.has(target)) return null;
  const named = new Set(claimed.flatMap((sentence) => [...conceptsIn(sentence)]));
  if (named.has(target)) return null;
  const isDivided =
    named.has('quotient') || work.calculations.some(({ operations }) => operations.includes('div'));
  const list = printed.lists.length === 1 ? printed.lists[0]! : null;
  const values = list?.map(({ name, isNegative }) => Number(name) * (isNegative ? -1 : 1)) ?? [];
  const [most, least] = [Math.max(...values), Math.min(...values)];
  const takesRange = work.calculations.some(
    ({ operations, quantities }) =>
      operations.join() === 'add' &&
      list !== null &&
      signedOf(quantities) ===
        signedOf([
          { name: String(Math.abs(most)), isNegative: most < 0 },
          { name: String(Math.abs(least)), isNegative: least >= 0 },
        ]),
  );
  const sumsAll = work.calculations.some(
    ({ operations, quantities }) =>
      list !== null &&
      operations.filter((operation) => operation === 'add').length >= list.length - 1 &&
      list.every((entry) => quantities.some((other) => spelled(entry) === spelled(other))),
  );
  // A mean is a sum and a division, whatever else is said on the way.
  if (target === 'mean' && isDivided && (named.has('sum') || sumsAll)) return null;
  // The median of an even count is the mean of the two in the middle.
  const isMiddle = target === 'median' && /رتب|ترتيب|(?:ال)?(?:اوسط|وسطي)/u.test(work.written);
  const prints = conceptsIn(printed.written);
  const another = [...named].find(
    (name) => WORKED_OUT.has(name) && areRivals(name, target) && !prints.has(name),
  );
  if (another && !(isMiddle && another === 'mean')) return 'target';
  if (target === 'mean' && takesRange && !isDivided && !sumsAll && !named.has('sum'))
    return 'target';
  if (target === 'range' && sumsAll && isDivided && !takesRange) return 'target';
  return null;
}

/** The terms of each plain sum, and whether the sum is divided where it stands. */
const sumsIn = ({ calculations }: Reading) =>
  calculations.flatMap(({ operations, quantities }) => {
    // «(2 + 4 + 4 + 6) / 4»: the terms of the sum stand before what divides it.
    const sums = operations.filter((operation) => operation === 'add').length;
    const isSum = sums > 0 && operations.length - sums <= 1 && !operations.includes('mul');
    const entries = numbersOf(quantities).slice(0, sums + 1);
    return isSum ? [{ entries, isDivided: operations.includes('div') }] : [];
  });

/**
 * Whether a mean is worked out with a repeated value taken once. A sum of the different values
 * can be a step on the way, so it has to be divided there, or by as many as they are.
 */
function dropsRepeated(printed: Reading, claims: Reading, whole: Reading): boolean {
  const list = printed.lists[0]!;
  const once = [...new Map(list.map((entry) => [spelled(entry), entry])).values()];
  if (once.length === list.length || once.length < 2) return false;
  // Where every value comes equally often, the mean of the different ones is the same mean.
  const times = once.map((one) => list.filter((entry) => spelled(entry) === spelled(one)).length);
  if (new Set(times).size === 1) return false;
  if (!requestedIn(printed.written).quantities.has('mean')) return false;
  if (sumsIn(whole).some(({ entries }) => signedOf(entries) === signedOf(list))) return false;
  const divisors = [
    ...claims.text.matchAll(/(?:\/|علي|by)\s*(?:عدد\p{L}*\s*)?(?:[وف]?هو\s*|=\s*)?(\d+)/gu),
  ].map(([, by]) => Number(by));
  const byThem = divisors.includes(once.length) && !divisors.includes(list.length);
  return sumsIn(claims).some(
    ({ entries, isDivided }) => signedOf(entries) === signedOf(once) && (isDivided || byThem),
  );
}

/** Whether an explanation works on the printed data with a value said again or left out. */
function explainsOtherData(printed: Reading, claims: Reading, whole: Reading): boolean {
  if (printed.lists.length !== 1) return false;
  if (dropsRepeated(printed, claims, whole)) return true;
  // An explicitly sorted dataset must retain multiplicities, even for a median.
  if (
    /(?:نرتب|ترتيب|مرتبه|sorted)\s+(?:ال)?(?:قيم|اعداد|بيانات|values|numbers)/u.test(
      claims.written,
    ) &&
    claims.lists.some((entries) => signedOf(entries) !== signedOf(printed.lists[0]!))
  )
    return true;
  const list = printed.lists[0]!;
  const own = signedOf(list);
  const shownIn = (from: Reading) => [...from.lists, ...sumsIn(from).map(({ entries }) => entries)];
  if (shownIn(whole).some((entries) => signedOf(entries) === own)) return false;
  const values = new Set(list.map(spelled));
  return shownIn(claims).some(
    (entries) =>
      entries.length > list.length &&
      entries.every((entry) => values.has(spelled(entry))) &&
      list.every((entry) => entries.some((other) => spelled(other) === spelled(entry))),
  );
}

/**
 * «2²» is 2 × 2, and 2 × 2 is 2 + 2 said twice: each explains the one before it, where both come
 * to one value. 3 × 2 is no 3², and 3 + 4 is no 3 × 4.
 */
const EXPLAINED_BY: Readonly<Record<string, string>> = { pow: 'mul', mul: 'add' };
/** What numbers under one operation come to, without its sign: -2² is -(2 × 2). */
function sizeOf(kind: string, { quantities }: Terms): number {
  const [first = 0, ...rest] = numbersOf(quantities).map(
    ({ name, isNegative }) => (isNegative ? -1 : 1) * Number(name.replace('^', '')),
  );
  return Math.abs(
    rest.reduce((value, next) => {
      if (kind === 'add') return value + next;
      return kind === 'mul' ? value * next : value ** next;
    }, first),
  );
}

/** Whether an explanation does another operation on the very numbers of a printed one. */
function explainsAnotherOperation(
  printed: Reading,
  claims: Reading,
  whole: Reading,
): TaskConflict | null {
  const [own, ...more] = printed.calculations;
  if (!own || more.length > 0 || printed.relations.length > 0) return null;
  const kinds = new Set(own.operations);
  const [kind] = kinds;
  if (kinds.size !== 1 || kind === undefined || kind === 'root') return null;
  const numbers = numbersOf(own.quantities);
  if (numbers.length !== own.operations.length + 1) return null;
  const bare = (all: readonly Quantity[]) =>
    namesOf(numbersOf(all).map((entry) => ({ ...entry, name: entry.name.replace('^', '') })));
  const isOwn = (terms: Terms) =>
    terms.operations.join() === own.operations.join() &&
    signedOf(numbersOf(terms.quantities)) === signedOf(numbers);
  if (whole.calculations.some(isOwn)) return null;
  for (const terms of claims.calculations) {
    const { operations, quantities } = terms;
    if (bare(quantities) !== bare(numbers)) continue;
    const [other, ...rest] = new Set(operations);
    if (other === undefined || rest.length > 0) continue;
    if (other !== kind) {
      const isStep =
        other === EXPLAINED_BY[kind] && Math.abs(sizeOf(other, terms) - sizeOf(kind, own)) < 1e-9;
      if (!isStep) return 'operation';
    } else if (signedOf(numbersOf(quantities)) !== signedOf(numbers)) return 'sign';
  }
  return null;
}

/** Whether an explanation solves the printed equation with one of its signs changed. */
function explainsAnotherSign(printed: Reading, claims: Reading, whole: Reading): boolean {
  const own = equationOf(printed);
  if (!own || /[|±√]/u.test(printed.text)) return false;
  const signs = (sides: readonly Terms[]) =>
    sides
      .map(({ quantities }) => signedOf(quantities))
      .sort()
      .join('=');
  const turned = own.sides.map((side) => ({
    ...side,
    quantities: side.quantities.map((entry) => ({ ...entry, isNegative: !entry.isNegative })),
  }));
  const equations = ({ relations }: Reading) =>
    relations.flatMap((relation) => equationOf({ ...printed, relations: [relation] }) ?? []);
  const same = [signs(own.sides), signs(turned)];
  if (equations(whole).some(({ sides }) => same.includes(signs(sides)))) return false;
  return equations(claims).some(({ shape }) => shape === own.shape);
}

/** The label of the only right option, where the options can be read. */
function rightLabel(options: unknown, answer: unknown): string {
  if (!Array.isArray(options) || !Array.isArray(answer) || answer.length !== 1) return '';
  const right = options.find(
    (option: unknown) =>
      typeof option === 'object' &&
      option !== null &&
      String((option as { value?: unknown }).value) === String(answer[0]),
  ) as { label?: unknown } | undefined;
  return typeof right?.label === 'string' ? right.label : '';
}

/** Only compare complete assertions. A pair or bound inside a calculation is not a result. */
function explicitConflict(
  sentence: string,
  printed: Reading,
  approved: string,
  value: Approved | null,
): TaskConflict | null {
  const expected = folded(approved).trim();
  const bound = /^([a-z])\s*([<>]=?|[≤≥])\s*(-?\d+(?:\.\d+)?)$/u;
  const pair = /^\(\s*(-?\d+(?:\.\d+)?)\s*[,،]\s*(-?\d+(?:\.\d+)?)\s*\)$/u;
  const answer = sentence
    .trim()
    .replace(
      /^(?:[وف]?(?:اذن|منه|بالتالي|الحل|الناتج|الاجابه|الجواب|النتيجه|الصحيح|الصحيحه|هو|هي|يساوي|تساوي|answer|is|therefore)\s*|[:=]\s*)+/u,
      '',
    );
  const limit = bound.exec(expected);
  const given = bound.exec(answer);
  if (limit && given) {
    if (limit[1] !== given[1]) return 'target';
    const relation = (v: string) => v.replace('≥', '>=').replace('≤', '<=');
    if (relation(limit[2]!) !== relation(given[2]!) || Number(limit[3]) !== Number(given[3]))
      return 'condition';
  }
  const point = pair.exec(expected);
  const stated = pair.exec(answer);
  if (
    point &&
    stated &&
    (Number(point[1]) !== Number(stated[1]) || Number(point[2]) !== Number(stated[2]))
  )
    return 'result';
  if (!value) return null;
  const direct = /^([a-z])\s*=\s*(-?\d+(?:\.\d+)?)$/u.exec(answer);
  if (direct && direct[1] === askedLetter(printed) && !agrees(Number(direct[2]), value, sentence))
    return 'result';
  const approx =
    /^(-?\d+(?:\.\d+)?)\s*π\s*(?:≈|=|تقريبا)\s*(-?\d+(?:\.\d+)?)\s*(?:\p{L}+|°)?$/u.exec(answer);
  if (
    approx &&
    (!agrees(Number(approx[2]), value, sentence) ||
      !agrees(Number(approx[1]) * Math.PI, value, sentence))
  )
    return 'result';
  const percent = /(\d+(?:\.\d+)?)\s*%\s*(?:من|of)\s*(\d+(?:\.\d+)?)/u;
  const task = percent.exec(printed.written);
  const used = percent.exec(sentence);
  if (
    task &&
    used &&
    /(?:نحصل علي|الناتج|=)\s*\d/u.test(sentence) &&
    Number(task[2]) === Number(used[2]) &&
    Number(task[1]) !== Number(used[1])
  )
    return 'data';
  // A partial sum may be a valid step. Reject a false equality, not a short sum.
  const sum =
    /^(?:[^\d.+×/^(-]*)(\d+(?:\.\d+)?(?:\s*\+\s*\d+(?:\.\d+)?)+)\s*=\s*(-?\d+(?:\.\d+)?)\s*$/u.exec(
      sentence,
    );
  if (
    sum &&
    Math.abs(sum[1]!.split('+').reduce((n, term) => n + Number(term), 0) - Number(sum[2])) > 1e-9
  )
    return 'result';
  return null;
}

/**
 * What in the right option or the explanation certainly belongs to another task, or states
 * another final answer than the approved one, or null. Steps on the way, a check of the answer,
 * a common mistake and what a wrong option shows are none of these. Whether the key itself is
 * right is the key check's to say.
 */
export function recordConflict(
  question: { question?: string; options?: unknown; answer?: unknown; analysis?: string },
  printed: string,
  approved: string | null,
): TaskConflict | null {
  const analysis = typeof question.analysis === 'string' ? question.analysis : '';
  const label = rightLabel(question.options, question.answer);
  if (`${analysis}${label}`.trim() === '') return null;
  const sentences = sentencesOf(folded(analysis));
  // «بعضهم يكتب x = -4. هذا خطأ.»: the second sentence takes the first one back.
  const isTakenBack = (next: string | undefined) =>
    next !== undefined &&
    /^\s*[وف]?(?:هذا|هذه|ذلك|this)(?!\p{L})/iu.test(next) &&
    DENIES.test(next);
  const claimed = sentences.filter(
    (sentence, at) => !DENIES.test(sentence) && !isTakenBack(sentences[at + 1]),
  );
  const certain = claimed.filter((sentence) => !ASIDE.test(sentence));

  const value = approved === null ? null : approvedNumber(approved);
  if (value && certain.some((sentence) => statesAnother(sentence, value))) return 'result';
  const item = readingOf(printed);
  if (approved !== null)
    for (const sentence of certain) {
      const conflict = explicitConflict(sentence, item, approved, value);
      if (conflict) return conflict;
    }
  if (printed.trim() === '') return null;
  const [claims, whole] = [certain, sentences].map((from) => readingOf(from.join('\n')));
  const target = explainsAnother([...claimed, folded(label)], item, whole!);
  if (target) return target;
  if (explainsOtherData(item, claims!, whole!)) return 'data';
  const operation = explainsAnotherOperation(item, claims!, whole!);
  if (operation || !value) return operation;
  if (explainsAnotherSign(item, claims!, whole!)) return 'sign';
  return givesAnotherValue(claimed, certain, item, value) ? 'result' : null;
}
