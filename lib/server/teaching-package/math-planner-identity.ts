/**
 * Whether a written question asks the exact item its quiz is bound to (mathematics Planner
 * V3).
 *
 * The approved answer never proves which item a question asks: two items often share one. The
 * question itself does. Its final text and the item's printed range are read the same way, and
 * then every part of each has to be accounted for in the other: the givens as often as they
 * are printed, with their unit and what each belongs to, the names, the relations, what is
 * asked for, and every other word that says something. What the reader below cannot place is
 * never passed over: a question that says more or less than its item, in any word, is not
 * proved to be it. The wording is free only where a listed rule proves it means the same.
 */
import { compareEquations, compareExpressions } from '@/lib/math-evaluator';
import type { BookFact, FactUnit } from '@/lib/server/teaching-package/book-fact-coverage';
import {
  factReferenceText,
  optionStatesApproved,
  sameNegationCount,
  statesApprovedExactly,
  typedKeyIsApproved,
  withoutMathMarks,
  type CheckQuizReference,
  type WrittenQuestionText,
} from '@/lib/server/teaching-package/check-quiz-keys';
import { arabicNumberWords } from '@/lib/server/teaching-package/guide-answer-compare';
import { formatGuideAnswer, parseGuideLabel } from '@/lib/server/teaching-package/guide-answers';
import {
  recordConflict,
  withoutListMarks,
} from '@/lib/server/teaching-package/math-planner-agreement';
import {
  flat,
  recordsOf,
  type AssessmentEvidence,
  type BoundReference,
} from '@/lib/server/teaching-package/math-planner-evidence';
import { conceptConflict, factConflict } from '@/lib/server/teaching-package/math-planner-facts';
import { figureNamesItem, needsFigure } from '@/lib/server/teaching-package/math-planner-figures';
import {
  printedItemOf,
  printedNumberOf,
  westernDigits,
  type ItemRef,
  type PrintedItem,
} from '@/lib/server/teaching-package/math-planner-items';

/**
 * `bound`: proved to ask it. `other`: certainly something else. `unproven`: neither. Beside a
 * book item only `bound` will do. On a printed fact or a conceptual passage an unproved
 * question may still be right: it goes on as not proved, to be solved and then accepted by a
 * person (`isRefused`).
 */
export type IdentityVerdict = 'bound' | 'other' | 'unproven';
/** Whether a verdict ends the question. `reference` is null for a conceptual question. */
export const isRefused = (
  verdict: IdentityVerdict,
  reference: Pick<BoundReference, 'fact'> | null,
): boolean =>
  verdict === 'other' || (verdict === 'unproven' && reference !== null && !reference.fact);
/** The verdict with the first reason found against it, for a report. Never sent to a model. */
export interface IdentityReading {
  verdict: IdentityVerdict;
  reason?: string;
  /** What it could not place, for the same report. */
  detail?: string;
}

// ── Reading a question ──────────────────────────────────────────────────────────────

const SUPERSCRIPTS = '⁰¹²³⁴⁵⁶⁷⁸⁹';
const SUBSCRIPTS = '₀₁₂₃₄₅₆₇₈₉';
const asciiOf = (digits: string, set: string) =>
  [...digits].map((digit) => (digit === '⁻' ? '-' : String(set.indexOf(digit)))).join('');

/** LaTeX with an argument, innermost first. A mark over two letters says what they name. */
const GROUPS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\\overline\s*\{([^{}]*)\}/gu, ' القطعه $1 '],
  [/\\overleftrightarrow\s*\{([^{}]*)\}/gu, ' المستقيم $1 '],
  [/\\(?:overrightarrow|vec)\s*\{([^{}]*)\}/gu, ' الشعاع $1 '],
  [
    /\\(?:text|textbf|textit|textrm|mathrm|mathbf|mathit|mathbb|operatorname|boxed)\s*\{([^{}]*)\}/gu,
    ' $1 ',
  ],
  [/\\sqrt\s*\{([^{}]*)\}/gu, '√($1)'],
  [/\^\s*\{([^{}]*)\}/gu, '^($1)'],
  [/_\s*\{([^{}]*)\}/gu, '_$1'],
  [/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/gu, '(($1)/($2))'],
  [/\\[dt]?frac\s*(\d)\s*(\d)/gu, '($1/$2)'],
];
const COMMANDS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\\(?:begin|end)\s*\{[^{}]*\}/gu, ' '],
  [/\\\\/gu, '\n'],
  [/\\angle(?![A-Za-z])/gu, '∠'],
  [/\\triangle(?![A-Za-z])/gu, '△'],
  [/\\cong(?![A-Za-z])/gu, '≅'],
  [/\\sim(?![A-Za-z])/gu, '∼'],
  [/\\parallel(?![A-Za-z])/gu, '∥'],
  [/\\perp(?![A-Za-z])/gu, '⊥'],
  [/\\(?:cdot|times|ast)(?![A-Za-z])/gu, '×'],
  [/\\div(?![A-Za-z])/gu, '/'],
  [/\\pm(?![A-Za-z])/gu, '±'],
  [/\\(?:leq?|leqslant)(?![A-Za-z])/gu, '≤'],
  [/\\(?:geq?|geqslant)(?![A-Za-z])/gu, '≥'],
  [/\\(?:neq?)(?![A-Za-z])/gu, '≠'],
  [/\\lt(?![A-Za-z])/gu, '<'],
  [/\\gt(?![A-Za-z])/gu, '>'],
  [/\\infty(?![A-Za-z])/gu, '∞'],
  [/\\cup(?![A-Za-z])/gu, '∪'],
  [/\\cap(?![A-Za-z])/gu, '∩'],
  [/\\mid(?![A-Za-z])/gu, '|'],
  [/\\pi(?![A-Za-z])/gu, 'π'],
  [/\\theta(?![A-Za-z])/gu, 'θ'],
  [/\\(?:[lcd]?dots)(?![A-Za-z])/gu, ' ⋯ '],
  [/\\(sin|cos|tan|cot|sec|csc|log|ln|lim|max|min)(?![A-Za-z])/gu, ' $1 '],
  [/\\([{}%])/gu, '$1'],
  [/\\[,;:! ]/gu, ' '],
  [/\\(?:q?quad|hfill|hline|limits|nolimits|cr|rm|bf|it)(?![A-Za-z])/gu, ' '],
  // A command nobody listed says something: it stays as a word both texts have to print.
  [/\\([A-Za-z]+)/gu, ' latex$1 '],
];

/** One notation for every writer: LaTeX, Unicode, Arabic digits, any minus, folded letters. */
function plainMath(text: string): string {
  // A list's dashes go first: behind a delimiter of mathematics a dash is a sign («\(- 2x\)»).
  let out = westernDigits(withoutMathMarks(withoutListMarks(text)))
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/gu, '')
    .replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/gu, '')
    // Bold marks and bullets are no operations, and a coordinate's axis is no variable.
    .replace(/\*\*|^[^\S\n]*•[^\S\n]+/gmu, ' ')
    .replace(/(?<![A-Za-z])([xy])[\s-](?=(?:intercept|axis|coordinate)s?(?![A-Za-z]))/giu, '$1')
    .replace(/…|\.{3,}/gu, ' ⋯ ')
    .replace(/٪/gu, '%')
    .replace(/(\d)٫(?=\d)/gu, '$1.')
    .replace(/(\d)٬(?=\d{3}(?!\d))/gu, '$1')
    .replace(
      new RegExp(`(⁻?[${SUPERSCRIPTS}]+)\\s*[⁄/]\\s*([${SUBSCRIPTS}]+)`, 'gu'),
      (_all, top: string, bottom: string) =>
        ` (${asciiOf(top, SUPERSCRIPTS)}/${asciiOf(bottom, SUBSCRIPTS)})`,
    )
    .replace(/[¼-¾⅐-⅞]/gu, (glyph) => ` (${glyph.normalize('NFKC').replace('⁄', '/')})`)
    .replace(
      new RegExp(`⁻?[${SUPERSCRIPTS}]+`, 'gu'),
      (digits) => `^(${asciiOf(digits, SUPERSCRIPTS)})`,
    )
    .replace(/[&~]/gu, ' ')
    .replace(/\\(?:left|right|big|Big|bigg|Bigg|displaystyle|textstyle)(?![A-Za-z])/gu, '')
    .replace(/\^\s*\{?\s*\\(?:circ|degree)\s*\}?|\\(?:circ|degree)(?![A-Za-z])/gu, '°');
  for (let pass = 0; pass < 8; pass += 1) {
    const next = GROUPS.reduce((value, [pattern, to]) => value.replace(pattern, to), out);
    if (next === out) break;
    out = next;
  }
  out = COMMANDS.reduce((value, [pattern, to]) => value.replace(pattern, to), out)
    .normalize('NFKC')
    .replace(/[−–—‑‒﹣－]/gu, '-')
    .replace(/[*·⋅∙]/gu, '×')
    .replace(/[÷⁄∕]/gu, '/')
    .replace(/<=/gu, '≤')
    .replace(/>=/gu, '≥')
    .replace(/!=/gu, '≠')
    .replace(/،/gu, ',')
    .replace(/؛/gu, ';')
    .replace(/؟/gu, '?')
    .replace(/[أإآٱ]/gu, 'ا')
    .replace(/ى/gu, 'ي')
    .replace(/ة/gu, 'ه')
    .replace(/ؤ/gu, 'و')
    .replace(/ئ/gu, 'ي')
    .replace(/(?<=\d)\s*(?:بال|في ال)م(?:ا)?يه(?!\p{L})/gu, '%')
    // «1,500» groups thousands; «(3,500)» can be a point and stays.
    .replace(/(?<![\d.,(])(\d{1,3}(?:,\d{3})+)(?![\d,)])/gu, (digits) => digits.replace(/,/gu, ''));
  return inOneWay(operationsInSymbols(out));
}

/** One operand: a number, signed or a simple fraction. Nothing else is read as one. */
const OPERAND = '\\(?-?\\d+(?:\\.\\d+)?(?:/\\d+)?\\)?';
const THE_NUMBERS =
  '(?:(?:ال)?(?:عددين|عدد|اعداد|كسرين|كسور|قيمتين|قيم)\\s+|(?:the\\s+)?numbers?\\s+)?';
const RESULT_OF = '(?:(?:ناتج|حاصل|نتيجه)\\s+)?(?:عمليه\\s+)?';
const ENDS = '(?!\\.?\\d|[\\p{L}(]|\\s*[+\\-×/^=])';
const AND_NEXT = `\\s*(?:,\\s*و|,|و|and)\\s*${THE_NUMBERS}`;
const TIMES_NEXT = `\\s*(?:في|و|and|by)\\s*${THE_NUMBERS}`;
const operation = (words: string) => new RegExp(`(?<!\\p{L})[وفب]?${words}${ENDS}`, 'giu');
const listed = (text: string, sign: string) =>
  ` قيمه ${text.match(new RegExp(OPERAND, 'gu'))!.join(` ${sign} `)} `;
/**
 * An operation said in words on plain numbers is the same expression: «ناتج جمع 2 و3» is
 * 2 + 3, and «طرح 3 من 5» is 5 - 3. «الفرق بين 3 و5» does not say which is taken from which,
 * so it stays a word.
 */
const OPERATIONS: ReadonlyArray<readonly [RegExp, (all: string, ...found: string[]) => string]> = [
  [
    operation(
      `(?:${RESULT_OF}(?:ال)?(?:جمع|مجموع)|(?:the\\s+)?sum\\s+of)\\s+${THE_NUMBERS}(${OPERAND}(?:${AND_NEXT}${OPERAND})+)`,
    ),
    (_all, list) => listed(list!, '+'),
  ],
  [
    operation(
      `(?:${RESULT_OF}(?:ال)?ضرب|(?:the\\s+)?product\\s+of)\\s+${THE_NUMBERS}(${OPERAND}(?:${TIMES_NEXT}${OPERAND})+)`,
    ),
    (_all, list) => listed(list!, '×'),
  ],
  [
    operation(
      `(?:${RESULT_OF}(?:ال)?طرح|subtract(?:ing)?)\\s+${THE_NUMBERS}(${OPERAND})\\s*(?:من|from)\\s*${THE_NUMBERS}(${OPERAND})`,
    ),
    (_all, taken, from) => ` قيمه ${from} - ${taken} `,
  ],
  [
    operation(
      `${RESULT_OF}(?:ال)?قسمه\\s+${THE_NUMBERS}(${OPERAND})\\s*علي\\s*${THE_NUMBERS}(${OPERAND})`,
    ),
    (_all, top, bottom) => ` قيمه ${top} / ${bottom} `,
  ],
  [
    new RegExp(`(${OPERAND})\\s+(?:زايد|plus)\\s+(?=${OPERAND}${ENDS})`, 'giu'),
    (_a, n) => `${n} + `,
  ],
  [
    new RegExp(`(${OPERAND})\\s+(?:ناقص|minus)\\s+(?=${OPERAND}${ENDS})`, 'giu'),
    (_a, n) => `${n} - `,
  ],
  [
    new RegExp(`(${OPERAND})\\s+(?:مضروبا\\s+في|times)\\s+(?=${OPERAND}${ENDS})`, 'giu'),
    (_a, n) => `${n} × `,
  ],
  [
    new RegExp(`(${OPERAND})\\s+(?:مقسوما\\s+علي|divided\\s+by)\\s+(?=${OPERAND}${ENDS})`, 'giu'),
    (_a, n) => `${n} / `,
  ],
];
const operationsInSymbols = (folded: string) =>
  OPERATIONS.reduce((text, [pattern, to]) => text.replace(pattern, to), folded);

/** A word with the particles Arabic joins to it, or its English forms. */
const word = (core: string, english = '(?!)') =>
  new RegExp(`^(?:(?:[وف]?[بكل]?(?:ال)?|[وف]?لل)(?:${core})|(?:${english}))$`, 'u');
const DUAL = '(?:ان|ين|ه|ات|تان|تين|ا|ي)?';
type Terms = ReadonlyArray<readonly [string, RegExp]>;
/**
 * The words that decide a mathematics task, in either language. A question that adds or drops
 * one asks something else. Every spelling is the folded one: ئ is ي, ة is ه.
 */
const TERMS: Terms = [
  ['equation', word('معادل(?:ه|ات|تان|تين|تي|ته|تها|تا)', 'equations?')],
  ['inequality', word('متباين(?:ه|ات|تان|تين)', 'inequalit(?:y|ies)')],
  ['slope', word('مي(?:ل|له|لها|لان|لين|لي|لا|لهما|ليهما)', 'slopes?|gradients?')],
  ['intercept', word('مقطع(?:ه|ها|ان|ين|ي)?', '[xy]?intercepts?')],
  ['width', word('عرض(?:ه|ها|ا)?', 'widths?')],
  ['height', word('ارتفاع(?:ه|ها)?', 'heights?')],
  ['area', word('مساح(?:ه|ته|تها|ات|تي|تا|تهما)', 'areas?')],
  ['perimeter', word('محيط(?:ه|ها|ي|ا)?', 'perimeters?|circumferences?')],
  ['volume', word('حجم(?:ه|ها)?|حجوم', 'volumes?')],
  ['radius', /^(?:نصف-قطر|radi(?:us|i))$/u],
  ['diameter', word('قطر(?:ه|ها|ان|ين|ي)?|اقطار', 'diameters?')],
  ['distance', word('مساف(?:ه|ات|تين|تان)', 'distances?')],
  ['midpoint', word('منتصف(?:ه|ها)?', 'midpoints?')],
  ['domain', word('مجال(?:ه|ها)?', 'domains?')],
  ['range', word('مد(?:ي|اه|اها)', 'ranges?')],
  ['probability', word('احتمال(?:ه|ات)?', 'probabilit(?:y|ies)')],
  ['mean', word('متوسط(?:ه|ها)?', 'means?|averages?')],
  ['median', word('وسيط(?:ه|ها)?', 'medians?')],
  ['mode', word('منوال(?:ه|ها)?', 'modes?')],
  ['speed', word('سرع(?:ه|ته|تها)', 'speeds?')],
  ['sum', word('مجموع(?:ها|هما|هم|ي)?|جمع', 'sums?')],
  ['difference', word('فرق|طرح', 'differences?')],
  ['product', word('ضرب(?:هما|ها)?', 'products?')],
  ['quotient', word('قسمه', 'quotients?')],
  ['factor', word('تحليل|عوامل|حلل', 'factors?')],
  ['root', word('جذر(?:ه|ها|ي)?|جذور', 'roots?')],
  ['parallel', word(`(?:ي|ت)وازي(?:ه|ها)?|مواز(?:ي|يا|يه)?|متوازي${DUAL}|توازي`, 'parallels?')],
  [
    'perpendicular',
    word(`(?:ي|ت)عامد(?:ه|ها)?|عمودي(?:ا|ه|ان|ين)?|متعامد${DUAL}|تعامد`, 'perpendiculars?'),
  ],
  [
    'congruent',
    word(`(?:ي|ت)طابق(?:ه|ها|ان)?|مطابق(?:ا|ه|ين)?|متطابق${DUAL}|≅`, 'congruent|congruence'),
  ],
  ['similar', word(`متشابه${DUAL}|تشابه|(?:ي|ت)شابه|∼`, 'similar|similarity')],
  ['complementary', word('متتام(?:ان|ين|ه|تان|تين|ات)', 'complement(?:s|ary)?')],
  ['supplementary', word('متكامل(?:ان|ين|ه|تان|تين|ات)', 'supplement(?:s|ary)?')],
  ['vertical', word('متقابل(?:ان|ين|ه|تان|تين|ات)', 'vertical')],
  ['adjacent', word('متجاور(?:ان|ين|ه|تان|تين|ات)', 'adjacent')],
  ['bisects', word('(?:ي|ت)نصف(?:ه|ها)?|منصف(?:ا|ه|ات)?', 'bisects?|bisectors?')],
  ['right', word('قايم(?:ه|تان|تين|ا)?', 'right|perpendicularly')],
  [
    'greater',
    word('اكبر(?:ها|هم)?|كبري|اطول(?:ها|هم)?|اكثر(?:ها)?', 'great(?:er|est)|long(?:er|est)'),
  ],
  ['less', word('اصغر(?:ها|هم)?|صغري|اقصر(?:ها|هم)?|اقل(?:ها)?', 'less|least|short(?:er|est)')],
  ['ascending', /^(?:تصاعدي(?:ا|ه)?|تصاعد-ترتيب|ascending)$/u],
  ['descending', /^(?:تنازلي(?:ا|ه)?|تنازل-ترتيب|descending)$/u],
];
/** Often said by the notation itself («m∠3», «AB»), so they decide only where nothing else does. */
const SOFT_TERMS: Terms = [
  ['measure', word('قياس(?:ا|ات|ي|ه|ها|هما|هم|اتها|اتهما|يهما)?', 'measures?')],
  ['length', word('طول(?:ه|ها|ا|ي|ان|ين)?|اطوال(?:ه|ها)?', 'lengths?')],
  ['value', word('قيم(?:ه|ته|تها|تا|تي|تان|تين|تيهما)?|ناتج|حاصل|نتيجه', 'values?|results?')],
  ['point', word('نقط(?:ه|تان|تين|تي)|نقاط', 'points?')],
];
/** The other words both languages say, and the requests that ask for a different thing. */
const COMMON_TERMS: Terms = [
  ['line', word('مستقيم(?:ان|ين|ات|ا)?', 'lines?')],
  ['passes', word('مار(?:ه|ان|ين|تان|تين)?|(?:ي|ت)مر(?:ان)?|مر(?:ت)?', 'through|pass(?:es|ing)?')],
  ['angle', word('زاوي(?:ه|تان|تين|تا|تي)|زوايا(?:ه|ها)?', 'angles?')],
  ['triangle', word('مثلث(?:ان|ين|ات|ا)?', 'triangles?')],
  ['segment', word('قطع(?:ه|تان|تين)', 'segments?')],
  ['side', word('ضلع(?:ه|ها|ان|ين|ا|ي)?|اضلاع(?:ه|ها)?', 'sides?')],
  ['ray', word('شعاع(?:ان|ين|ا)?|اشعه', 'rays?')],
  ['set', word('مجموع(?:ه|ات|تان|تين)', 'sets?')],
  ['interval', word('فتر(?:ه|ات|تان|تين)', 'intervals?')],
  ['function', word('دال(?:ه|تان|تين)|دوال', 'functions?')],
  ['expression', word('عبار(?:ه|ات|تان|تين)|مقدار', 'expressions?')],
  ['number', /^(?:(?:[وف]?[بكل]?ال|[وف]?لل)(?:عدد|عددان|عددين|اعداد)|numbers?)$/u],
  ['count', word('عدد(?:ا|ها)?', '(?!)')],
  ['even', word('زوجي(?:ه|ا|ان|ين)?', 'even')],
  ['odd', word('فردي(?:ه|ا|ان|ين)?', 'odd')],
  ['solve', word('حل(?:ا|ه|ها|ول)?', 'solve[sd]?|solving|solutions?')],
  ['simplify', word('بسط|تبسيط|ابسط|مبسط(?:ه)?', 'simplif(?:y|ied)|simplest')],
  ['order', word('رتب|مرتب(?:ه|ا)?|ترتيب(?:ا|ها)?|لترتب', 'arrange|order(?:ed)?')],
  ['compare', word('قارن|مقارنه', 'compare')],
  ['classify', word('صنف|تصنيف', 'classify')],
  ['prove', word('اثبت|اثبات|برهن|برهان(?:ا)?|براهين', 'prove|proof')],
  ['estimate', word('قدر|تقدير', 'estimate')],
  ['draw', word('ارسم(?:ه|ها)?|مثل(?:ه|ها)?|رسم|بياني(?:ا|ه)?', 'draw|graph|plot')],
  ['first', word('اول|اولي', 'first')],
  ['second', word('ثاني|ثانيه', 'second')],
  ['third', word('ثالث|ثالثه', 'third')],
];
const LEXICON: Terms = [...TERMS, ...SOFT_TERMS, ...COMMON_TERMS];
/** What a figure can show without the text saying it. */
const SHOWN_BY_FIGURE = new Set([
  'parallel',
  'perpendicular',
  'congruent',
  'similar',
  'complementary',
  'supplementary',
  'vertical',
  'adjacent',
  'bisects',
  'right',
]);
const termOf = (text: string, terms: Terms) => terms.find(([, form]) => form.test(text))?.[0];
/** «m = 4» says the slope, «b = -3» the intercept, where the item speaks of them. */
const SYMBOL_OF: Readonly<Record<string, string>> = { m: 'slope', b: 'intercept' };
/** The quantity a value can belong to. */
const ROLES = new Set([
  'slope',
  'intercept',
  'width',
  'height',
  'area',
  'perimeter',
  'volume',
  'radius',
  'diameter',
  'distance',
  'speed',
  'length',
]);

const ANGLE_WORD = /^(?:[وفبلك]{0,2}(?:ال|لل)?(?:زاوي(?:ه|تان|تين|تا|تي)|زوايا)|angles?)$/u;
const ONE_ANGLE = /(?:زاويه|angle)$/u;
const REFERENCE_WORD = word('نظريه|مسلمه|نتيجه', 'theorem|postulate|corollary');
/** Where a question points inside the book: never a given. */
const PLACE_WORD = word(
  'مثال|مثالان|مثالين|امثله|درس|درسين|شكل|سوال|سوالين|اسيله|صفحه|تمرين|تمارين',
  'examples?|lessons?|figures?|questions?|exercises?|pages?',
);
/** The words that name a thing right before its letters: «القطعة AB», «المثلث RSV». */
const SORTS: Terms = COMMON_TERMS.filter(([name]) =>
  ['line', 'triangle', 'segment', 'side', 'ray'].includes(name),
).concat(SOFT_TERMS.filter(([name]) => name === 'point'));
const EQUALS = /^(?:[وف]?(?:(?:ي|ت)ساوي|مساوي(?:ا|ه)?)|equals?)$/u;
const FILLER =
  /^(?:هو|هي|له|لها|مقداره|مقدارها|قدره|قدرها|قيمته|قيمتها|يبلغ|تبلغ|is|are|of|to|the)$/u;

/** One name for every spelling of a unit. Read only right after a number. */
const UNITS: Terms = [
  ['سم', /^(?:سم|سن?تيمتر(?:ا|ات)?|سنتمتر(?:ا|ات)?|سانتيمتر(?:ا|ات)?|cm|centimet(?:er|re)s?)$/u],
  ['مم', /^(?:مم|ملم|ملل?يمتر(?:ا|ات)?|mm|millimet(?:er|re)s?)$/u],
  ['كم', /^(?:كم|كلم|كيلومتر(?:ا|ات)?|km|kilomet(?:er|re)s?)$/u],
  ['م', /^(?:م|متر(?:ا|ات)?|امتار|m|met(?:er|re)s?)$/u],
  ['قدم', /^(?:قدم(?:ا)?|اقدام|ft|feet|foot)$/u],
  ['بوصه', /^(?:بوص(?:ه|ات)|انش|in|inch(?:es)?)$/u],
  ['ميل', /^(?:ميلا|اميال|mi|miles?)$/u],
  ['كجم', /^(?:كجم|كغم?|كيلو[جغ]رام(?:ا|ات)?|kg|kilograms?)$/u],
  ['جم', /^(?:جم|غم?|[جغ]رام(?:ا|ات)?|g|grams?)$/u],
  ['مجم', /^(?:مجم|ملغم?|ملل?ي[جغ]رام(?:ا|ات)?|mg|milligrams?)$/u],
  ['طن', /^(?:طن(?:ا)?|اطنان|tons?)$/u],
  ['ل', /^(?:ل|لتر(?:ا|ات)?|l|lit(?:er|re)s?)$/u],
  ['مل', /^(?:مل|ملل?يلتر(?:ا|ات)?|ml|millilit(?:er|re)s?)$/u],
  ['ث', /^(?:ث|ثاني(?:ه|تين)|ثواني?|s|sec|seconds?)$/u],
  ['دقيقه', /^(?:د|دقيقه|دقايق|min|minutes?)$/u],
  ['ساعه', /^(?:ساع(?:ه|ات)|h|hr|hours?)$/u],
  ['يوم', /^(?:يوم(?:ا)?|ايام|days?)$/u],
  ['اسبوع', /^(?:اسبوع(?:ا)?|اسابيع|weeks?)$/u],
  ['شهر', /^(?:شهر(?:ا)?|اشهر|شهور|months?)$/u],
  ['سنه', /^(?:سن(?:ه|وات|ين)|عام(?:ا)?|اعوام|years?)$/u],
  ['ريال', /^(?:ريال(?:ا|ات)?|riyals?|sar)$/u],
  ['دولار', /^(?:دولار(?:ا|ات)?|dollars?)$/u],
  ['دينار', /^(?:دينار(?:ا)?|دنانير|dinars?)$/u],
  ['درهم', /^(?:درهم(?:ا)?|دراهم|dirhams?)$/u],
  ['جنيه', /^(?:جنيه(?:ا|ات)?|pounds?)$/u],
  ['°', /^(?:درج(?:ه|ات)|degrees?)$/u],
  ['وحده', /^(?:وحد(?:ه|ات)|units?)$/u],
];
const TIME_UNITS = new Set(['ث', 'دقيقه', 'ساعه', 'يوم', 'اسبوع', 'شهر', 'سنه']);
const LATIN_UNITS = new Set('cm mm km ft in kg mg mi hr m g l s h ml'.split(' '));
const unitName = (text: string | undefined) => (text ? termOf(text, UNITS) : undefined);
/** «مترًا مربعًا», «cubic». */
const powerOf = (text: string | undefined) =>
  /^(?:مربع(?:ا|ه)?|squared?)$/u.test(text ?? '')
    ? '2'
    : /^(?:مكعب(?:ا|ه)?|cub(?:ed?|ic))$/u.test(text ?? '')
      ? '3'
      : '';

const ARABIC_VARIABLE: Readonly<Record<string, string>> = { س: 'x', ص: 'y', ع: 'z' };
/** The short English words that are no variable. */
const SHORT_WORDS = new Set(
  'of is in to by at on if an as it be or no we he so do up us me my am go its and are for the has was'.split(
    ' ',
  ),
);
const NUMBER_WORDS: ReadonlyArray<readonly [RegExp, string]> = [
  [word('ثلاثه?', 'three'), '3'],
  [word('اربعه?', 'four'), '4'],
  [word('خمسه?', 'five'), '5'],
  [word('سته?', 'six'), '6'],
  [word('سبعه?', 'seven'), '7'],
  [word('ثماني(?:ه)?|ثمان', 'eight'), '8'],
  [word('تسعه?', 'nine'), '9'],
  [word('عشره?', 'ten'), '10'],
];

type Piece =
  | { kind: 'word'; text: string }
  /** `hard`: the sentence ends. */
  | { kind: 'stop'; hard: boolean }
  | { kind: 'name' | 'variable' | 'reference'; text: string }
  /** «القطعة AB», «△ABC»: what sort of thing a name is said to be. */
  | { kind: 'sort'; text: string; name: string }
  | { kind: 'given'; given: Given };

interface Given {
  value: string;
  /** As written: its terms and its sides where the writer put them. */
  raw: string;
  /** What the value belongs to: a name, a variable or a quantity. */
  role: string | null;
  unit: string | null;
  /** The words around it, for a value of a story. */
  near: Said[];
  /** It stands in a list: nothing is said between it and the next value or the one before. */
  listed?: boolean;
  /** A word before it acts on its first term («ضعف 5 + 3»), so its terms keep their places. */
  isActedOn?: boolean;
}

interface Token {
  text: string;
  type: 'word' | 'number' | 'letters' | 'name' | 'symbol' | 'line';
  spaced: boolean;
}

function tokensOf(folded: string): Token[] {
  const tokens: Token[] = [];
  let end = 0;
  for (const match of folded.matchAll(
    /\n|\d+(?:\.\d+)?|[\u0621-\u064A]+|[A-Za-zα-ωΑ-Ω]+|[^\s]/gu,
  )) {
    const [raw] = match;
    const spaced = match.index > end || tokens.length === 0;
    end = match.index + raw.length;
    const push = (value: string, type: Token['type'], apart = spaced) =>
      tokens.push({ text: value, type, spaced: apart });
    if (raw === '\n') push(raw, 'line');
    else if (/^\d/u.test(raw)) {
      const whole = raw.replace(/^0+(?=\d)/u, '');
      push(whole.includes('.') ? whole.replace(/\.?0+$/u, '') : whole, 'number');
    } else if (ARABIC_VARIABLE[raw]) push(ARABIC_VARIABLE[raw]!, 'letters');
    else if (/^[\u0621-\u064A]/u.test(raw)) push(raw, 'word');
    else if (/^[A-Z]+$/u.test(raw)) push(raw, 'name');
    else if (/^[A-Za-zα-ωΑ-Ω]/u.test(raw)) {
      const upper = /^m([A-Z]+)$/u.exec(raw)?.[1];
      const isWord =
        (SHORT_WORDS.has(raw) && !(raw === 'in' && /^\d/u.test(tokens.at(-1)?.text ?? ''))) ||
        // «a line»: the article, not a variable.
        (raw === 'a' && /^ [a-z]{3}/u.test(folded.slice(end)));
      if (upper) push(upper, 'name');
      else if (!isWord && (/^[a-zα-ω]{1,2}$/u.test(raw) || /^[a-cx-z]{3}$/u.test(raw)))
        push(raw, 'letters');
      else push(raw.toLowerCase(), 'word');
    } else push(raw, 'symbol');
  }
  return tokens;
}

const angleName = (name: string) =>
  `∠${name.length === 3 && name[0]! > name[2]! ? [...name].reverse().join('') : name}`;
const plainName = (name: string) => (name.length === 2 ? [...name].sort().join('') : name);

const OPEN = '([{';
const CLOSE = ')]}';
const RELATION = /[=<>≤≥≠]/u;
const IN_RUN = /^[+\-×/^√|%°()[\]{}∪∩∞=<>≤≥≠±_!π]$/u;
const ATOM = /^(?:∠\d+|∠?[A-Z]+→?|[a-zα-ω])$/u;
const SCALAR = /^-?\d+(?:\.\d+)?(?:\/\d+(?:\.\d+)?)?$/u;

/** The parts of an expression outside its brackets. */
function outside(text: string, separator: RegExp): Array<{ text: string; before: string }> {
  const parts: Array<{ text: string; before: string }> = [];
  let depth = 0;
  let current = '';
  let before = '';
  for (const char of text) {
    if (OPEN.includes(char)) depth += 1;
    else if (CLOSE.includes(char)) depth -= 1;
    if (depth === 0 && separator.test(char)) {
      parts.push({ text: current, before });
      current = '';
      before = char;
    } else current += char;
  }
  return [...parts, { text: current, before }];
}

/** Brackets that hold the whole expression, never the ones of a point or an interval. */
function unwrapped(text: string): string {
  const inner = text.slice(1, -1);
  if (!text.startsWith('(') || !text.endsWith(')')) return text;
  let depth = 0;
  for (const char of inner) {
    if (char === '(') depth += 1;
    else if (char === ')') depth -= 1;
    if (depth < 0) return text;
  }
  return outside(inner, /,/u).length > 1 ? text : inner;
}

/** One spelling of an expression: its signs, numbers, letters and operations, nothing else. */
function expression(text: string): string {
  let out = text.replace(/°/gu, '');
  for (let pass = 0; pass < 8; pass += 1) {
    const next = unwrapped(
      out
        // «(-3)²» is no «-3²», and «5 - (-3)» stays a sign after a sign: no «5 + 3».
        .replace(/(?<![\w)√])\((\d+(?:\.\d+)?|[a-zα-ω]|-\d+(?:\.\d+)?(?=\)(?!\^)))\)/gu, '$1')
        .replace(/(?<![\w)√^])\((-?\d+(?:\.\d+)?\/\d+(?:\.\d+)?)\)(?![/^])/gu, '$1')
        // «(8x)/(√(…))» is «8x/√(…)».
        .replace(/(?<![\w)√^/])\((-?\d*(?:[a-zα-ω](?:\^\d+)?)+)\)(?=\/)/gu, '$1')
        .replace(/\/\((√\([^()]*\))\)(?!\^)/gu, '/$1')
        .replace(/×(?=[a-zα-ω(√])/gu, '')
        .replace(/(?<=\))×/gu, '')
        .replace(/(^|[=<>≤≥≠,([{])\+/gu, '$1')
        .replace(/(^|[=<>≤≥≠+\-(,[{])1(?=[a-zα-ω])/gu, '$1'),
    );
    if (next === out) break;
    out = next;
  }
  return out;
}

/** Where the bracket opened at `at` closes, or -1. */
function closeOf(text: string, at: number): number {
  let depth = 0;
  for (let index = at; index < text.length; index += 1) {
    if (OPEN.includes(text[index]!)) depth += 1;
    else if (CLOSE.includes(text[index]!) && (depth -= 1) === 0) return index;
  }
  return -1;
}

/**
 * An expression with the terms of each sum and the factors of each plain product in one
 * order: 3 + 2 is 2 + 3. Nothing else moves: not the two sides of a difference or a quotient,
 * not a point, an interval or a power, and no sign is worked out.
 */
function commuted(text: string): string {
  let flatText = '';
  for (let at = 0; at < text.length; at += 1) {
    const end = OPEN.includes(text[at]!) ? closeOf(text, at) : -1;
    if (end < 0) {
      flatText += text[at];
      continue;
    }
    const inner = text.slice(at + 1, end);
    flatText += `${text[at]}${outside(inner, /,/u).length > 1 ? inner : commuted(inner)}${text[end]}`;
    at = end;
  }
  const terms: { sign: string; text: string }[] = [];
  let [sign, current, depth] = ['', '', 0];
  for (const char of flatText) {
    if (OPEN.includes(char)) depth += 1;
    else if (CLOSE.includes(char)) depth -= 1;
    const joins = depth === 0 && /[+-]/u.test(char) && !/[×/^√]$/u.test(current);
    if (joins && current !== '') {
      terms.push({ sign, text: current });
      [sign, current] = [char, ''];
    } else if (joins) sign += char;
    else current += char;
  }
  if (current === '') return text;
  terms.push({ sign, text: current });
  const ordered = terms.map((term) => {
    const factors = outside(term.text, /×/u).map((factor) => factor.text);
    const moves = factors.length > 1 && outside(term.text, /\//u).length === 1;
    return `${term.sign || '+'}${moves ? factors.sort().join('×') : term.text}`;
  });
  return ordered.sort().join('').replace(/^\+/u, '');
}

const TURNED: Readonly<Record<string, string>> = { '>': '<', '≥': '≤' };

/** What one run of notation gives: a value, and what it belongs to when it says so. */
function givenOf(run: string): Omit<Given, 'near' | 'unit'> | null {
  // «يساوي 9» after what it belongs to is «9».
  const raw = expression(run).replace(/^=/u, '');
  const sides = outside(raw, RELATION).map((side) => ({
    ...side,
    text: commuted(expression(side.text)),
  }));
  const said = sides.filter((side) => side.text !== '');
  if (said.length === 0) return null;
  const relations = sides.slice(1).map((side) => side.before);
  if (relations.every((relation) => relation === '=')) {
    if (said.length === 1) return { value: said[0]!.text, raw, role: null };
    if (said.length === 2) {
      const [left, right] = [said[0]!.text, said[1]!.text];
      if (ATOM.test(left) !== ATOM.test(right))
        return ATOM.test(left)
          ? { value: right, raw, role: left }
          : { value: left, raw, role: right };
      return { value: [left, right].sort().join('='), raw, role: null };
    }
  }
  // «A > B» is «B < A», and a whole chain can be read from its other end.
  if (said.length === sides.length && relations.every((relation) => TURNED[relation])) {
    const turned = [...sides].reverse();
    const signs = [...relations].reverse().map((relation) => TURNED[relation]!);
    return {
      value: turned.map((side, at) => `${at > 0 ? signs[at - 1] : ''}${side.text}`).join(''),
      raw,
      role: null,
    };
  }
  return { value: sides.map((side) => `${side.before}${side.text}`).join(''), raw, role: null };
}

/** Quotes and list marks. Every other sign is read. */
const SILENT_SYMBOL = /^["'`´‘’“”«»„‹›\\#✓✔•■▪◦●○◆]$/u;
const isOneOfSeveral = (token: Token | undefined) =>
  token?.type === 'name' ||
  ['first', 'second', 'third'].includes(termOf(token?.text ?? '', COMMON_TERMS) ?? '');

/** A folded text as an ordered list of words, names and givens. */
function piecesOf(folded: string): Piece[] {
  const tokens = tokensOf(folded);
  const pieces: Piece[] = [];
  /** The names of rays: the first letter is where it starts, so their order counts. */
  const rays = new Set<number>();
  const nameAt = (at: number) =>
    rays.has(at) ? `${tokens[at]!.text}→` : plainName(tokens[at]!.text);
  let run: Token[] = [];
  let role: { name: string; room: number } | null = null;
  let label: string | null = null;

  const isMath = (token: Token | undefined) =>
    token !== undefined &&
    (token.type === 'number' ||
      token.type === 'letters' ||
      token.type === 'name' ||
      (token.type === 'symbol' && /^[-√∠([{|∞]$/u.test(token.text)));
  /** The index of the bracket that closes the one at `at`, when only notation is inside. */
  const closing = (at: number): number => {
    let depth = 0;
    for (let index = at; index < tokens.length; index += 1) {
      const token = tokens[index]!;
      if (token.type === 'word' || token.type === 'line') return -1;
      if (token.type === 'symbol' && OPEN.includes(token.text)) depth += 1;
      else if (token.type === 'symbol' && CLOSE.includes(token.text)) {
        depth -= 1;
        if (depth === 0) return index;
      }
    }
    return -1;
  };
  const listsValues = (from: number, to: number) =>
    tokens.slice(from + 1, to).some((token) => token.text === ',');

  const flush = () => {
    const written = run.map((token) => token.text).join('');
    run = [];
    const named = label;
    label = null;
    // «الطول + العرض»: a sign with nothing but words beside it is still printed.
    if (/[^\s\-()[\]{}|_]/u.test(written) && !/[\p{L}\p{N}∞]/u.test(written)) {
      pieces.push({ kind: 'word', text: written });
      return;
    }
    const given = written === '' ? null : givenOf(written);
    if (!given) return;
    // «45° + 30»: a degree on one term is not a degree on both.
    const degrees = '°'.repeat(written.split('°').length - 1);
    // «5 سم + 3 سم»: the sign stands before the next value, and adding is not listing.
    if (written.startsWith('+')) pieces.push({ kind: 'word', text: '+' });
    if (given.role === null && ATOM.test(given.value)) {
      const kind = /^[a-zα-ω]$/u.test(given.value) ? 'variable' : 'name';
      pieces.push({ kind, text: given.value });
      if (degrees) pieces.push({ kind: 'word', text: degrees });
      role = { name: given.value, room: 0 };
      return;
    }
    if (!/[\p{L}\p{N}∞]/u.test(given.value)) return;
    pieces.push({
      kind: 'given',
      given: {
        ...given,
        role:
          given.role ??
          named ??
          (role && !given.value.includes(',') && !RELATION.test(given.value) ? role.name : null),
        unit: degrees || null,
        near: [],
      },
    });
    role = null;
  };
  /** What a word right after a number, or after a unit, makes it a rate of. */
  const rateAt = (at: number): { of: string; next: number } | null => {
    const per = (index: number) => {
      const said = tokens[index];
      if (said?.type !== 'word' && said?.type !== 'letters') return null;
      const bare = said.text.replace(/^(?:بال|ال)/u, '');
      return { of: unitName(bare) ?? unitName(said.text) ?? bare, next: index + 1 };
    };
    const token = tokens[at];
    if (!token) return null;
    if (token.text === '/' || /^(?:لكل|كل|per)$/u.test(token.text)) return per(at + 1);
    if (token.text === 'عن' && tokens[at + 1]?.text === 'كل') return per(at + 2);
    // «في الساعة», «بالساعة»: only a time is a rate this way.
    const timed = token.text === 'في' ? per(at + 1) : /^بال/u.test(token.text) ? per(at) : null;
    return timed && TIME_UNITS.has(timed.of) ? timed : null;
  };
  /** The whole unit that starts at `at`: its power, and what it is a rate of. */
  const unitAt = (at: number): { unit: string; next: number } | null => {
    const ahead = powerOf(tokens[at]?.text);
    const base = unitName(tokens[ahead ? at + 1 : at]?.text);
    if (!base) return null;
    let next = at + (ahead ? 2 : 1);
    let power = ahead;
    if (!power && powerOf(tokens[next]?.text)) {
      power = powerOf(tokens[next]!.text);
      next += 1;
    } else if (!power && tokens[next]?.text === '^') {
      const end = closing(next + 1);
      if (end > 0) {
        power = tokens[next + 2]?.text ?? '';
        next = end + 1;
      }
    } else if (!power && !tokens[next]?.spaced && /^[23]$/u.test(tokens[next]?.text ?? '')) {
      power = tokens[next]!.text;
      next += 1;
    }
    const rate = rateAt(next);
    return { unit: `${base}${power}${rate ? `/${rate.of}` : ''}`, next: rate?.next ?? next };
  };
  /** Gives the unit at `at` to the value before it. The index of its last token, or -1. */
  const measure = (at: number): number => {
    const found = unitAt(at);
    if (!found) return -1;
    flush();
    const measured = pieces.at(-1);
    if (measured?.kind === 'given' && measured.given.unit === null)
      measured.given.unit = found.unit;
    // «x سم»: the unit of a letter, or a second unit, is a word both texts have to print.
    else pieces.push({ kind: 'word', text: `وحده-${found.unit}` });
    return found.next - 1;
  };
  const say = (value: string) => {
    flush();
    pieces.push({ kind: 'word', text: value });
    const quantity = termOf(value, TERMS) ?? termOf(value, SOFT_TERMS);
    if (quantity && ROLES.has(quantity)) role = { name: quantity, room: 2 };
    else if (role && !FILLER.test(value))
      role = role.room > 0 ? { ...role, room: role.room - 1 } : null;
  };
  const stop = (hard: boolean) => {
    flush();
    pieces.push({ kind: 'stop', hard });
    role = null;
  };
  /** The numbers that follow a word naming a place or a theorem. */
  const numbersAfter = (at: number): number => {
    let index = at;
    let last = at;
    while (index < tokens.length) {
      const token = tokens[index]!;
      if (token.type === 'number') last = index + 1;
      else if (!(token.type === 'symbol' && /^[,\-.]$/u.test(token.text)) && token.text !== 'و')
        break;
      index += 1;
    }
    return last;
  };
  const isAngleAt = (at: number) => {
    const token = tokens[at];
    if (token?.type === 'name') return true;
    if (token?.type !== 'number' || token.text.includes('.')) return false;
    const next = tokens[at + 1];
    return !(next && (next.text === '°' || /^درج/u.test(next.text) || /^[×/^]$/u.test(next.text)));
  };
  const isAngleStart = (at: number) =>
    tokens[at]?.text === '∠' ||
    (tokens[at]?.type === 'letters' && tokens[at]!.text === 'm' && tokens[at + 1]?.text === '∠') ||
    (tokens[at]?.type === 'word' && ANGLE_WORD.test(tokens[at]!.text) && isAngleAt(at + 1));

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    const next = tokens[index + 1];
    const previous = run.at(-1);

    if (token.type === 'word') {
      const value = token.text;
      if (value === 'و') {
        // «وb»: the particle alone joins two terms, it is no word of its own.
        flush();
        continue;
      }
      // «قياس الزاوية 3» and «طول AB» are said by the name that follows.
      if (termOf(value, SOFT_TERMS.slice(0, 1)) && isAngleStart(index + 1)) {
        pieces.push(...(run.length > 0 ? [] : [{ kind: 'word' as const, text: value }]));
        continue;
      }
      if (ANGLE_WORD.test(value) && isAngleAt(index + 1)) {
        let at = index + 1;
        for (;;) {
          run.push({ text: angleName(tokens[at]!.text), type: 'name', spaced: true });
          let after = at + 1;
          while (tokens[after]?.text === ',' || tokens[after]?.text === 'و') after += 1;
          if (ONE_ANGLE.test(value) || after === at + 1 || !isAngleAt(after)) break;
          flush();
          at = after;
        }
        index = at;
        continue;
      }
      if (EQUALS.test(value)) {
        run.push({ text: '=', type: 'symbol', spaced: true });
        continue;
      }
      if (/^[وف]?كم$/u.test(value) && run.length === 0 && pieces.at(-1)?.kind !== 'given') {
        // «كم مساحة …» asks for the area. «كم حلًا …» asks how many there are. «60 كم» is a unit.
        let at = index + 1;
        while (/^(?:س?[يت]كون|[يت]بلغ|كان|كانت|هو|هي)$/u.test(tokens[at]?.text ?? '')) at += 1;
        const asked = termOf(tokens[at]?.text ?? '', [...TERMS, ...SOFT_TERMS]);
        say(value);
        if (!asked || !(ROLES.has(asked) || asked === 'measure' || asked === 'value'))
          pieces.push({ kind: 'word', text: 'عدد' });
        continue;
      }
      if (/^[وف]?هل$/u.test(value) || (/^[وف]?ما$/u.test(value) && next?.text === 'اذا')) {
        // «هل هما متوازيان؟», «حدد ما إذا كانا …»: whether it is so, not which they are.
        say(value);
        pieces.push({ kind: 'word', text: 'هل-ما اذا' });
        continue;
      }
      const compared = termOf(value, TERMS);
      if (
        (compared === 'greater' || compared === 'less') &&
        /^(?:من|than)$/u.test(next?.text ?? '')
      ) {
        let at = index + 2;
        const orEqual =
          /^(?:او|or)$/u.test(tokens[at]?.text ?? '') && EQUALS.test(tokens[at + 1]?.text ?? '');
        if (orEqual) at += 2;
        while (termOf(tokens[at]?.text ?? '', SOFT_TERMS)) at += 1;
        if (isMath(tokens[at]) || isAngleStart(at)) {
          const sign = compared === 'greater' ? (orEqual ? '≥' : '>') : orEqual ? '≤' : '<';
          run.push({ text: sign, type: 'symbol', spaced: true });
          index = at - 1;
          continue;
        }
        // «من الأصغر إلى الأكبر» is read with the word before it, below.
      }
      if (value === 'من' && next && tokens[index + 2]?.text === 'الي') {
        const [from, to] = [next, tokens[index + 3]].map((entry) =>
          termOf(entry?.text ?? '', TERMS),
        );
        const said =
          from === 'less' && to === 'greater'
            ? 'تصاعد-ترتيب'
            : from === 'greater' && to === 'less'
              ? 'تنازل-ترتيب'
              : null;
        if (said) {
          say(said);
          index += 3;
          continue;
        }
      }
      if (value === 'سالب' && next?.type === 'number') {
        flush();
        run.push({ text: '-', type: 'symbol', spaced: true });
        continue;
      }
      if (REFERENCE_WORD.test(value) && next?.type === 'number') {
        const end = numbersAfter(index + 1);
        flush();
        pieces.push({
          kind: 'reference',
          text: tokens
            .slice(index + 1, end)
            .map((entry) => entry.text)
            .join(''),
        });
        index = end - 1;
        continue;
      }
      if (PLACE_WORD.test(value) && next?.type === 'number') {
        flush();
        index = numbersAfter(index + 1) - 1;
        continue;
      }
      if (/^(?:ال)?محور$/u.test(value) && next?.type === 'letters' && /^[xy]$/u.test(next.text)) {
        // «مقطع المحور y»: the axis belongs to the intercept, it is no variable.
        flush();
        pieces.push({ kind: 'word', text: `محور-${next.text}` });
        if ((role as { name: string } | null)?.name === 'intercept')
          role = { name: `intercept-${next.text}`, room: 1 };
        index += 1;
        continue;
      }
      if (/^(?:ال)?نصف$|^انصاف$/u.test(value) && /^(?:ال)?(?:قطر|اقطار)/u.test(next?.text ?? '')) {
        say('نصف-قطر');
        index += 1;
        continue;
      }
      if (termOf(value, TERMS) === 'parallel' && next?.text === 'الاضلاع') {
        say(`${value}-الاضلاع`);
        index += 1;
        continue;
      }
      const last = pieces.at(-1);
      if (run.length > 0 || (last?.kind === 'given' && last.given.unit === null)) {
        const end = measure(index);
        if (end >= 0) {
          index = end;
          continue;
        }
      }
      const sort = termOf(value, SORTS);
      const named = tokens[index + (next?.text === 'المستقيمه' ? 2 : 1)];
      if (sort && named?.type === 'name') {
        // «القطعة AB»: the letters are named, and what they are said to be is kept apart.
        flush();
        if (sort === 'ray') rays.add(tokens.indexOf(named));
        pieces.push({ kind: 'sort', text: sort, name: nameAt(tokens.indexOf(named)) });
        index = tokens.indexOf(named) - 1;
        continue;
      }
      if (/^(?:[وف]?[بكل]?(?:ال)?|[وف]?لل)عرض$/u.test(value) && isOneOfSeveral(next)) {
        // «العرض الأول», «العرض X»: an offer, not a width.
        flush();
        pieces.push({ kind: 'word', text: 'عرضين' });
        role = null;
        continue;
      }
      const axis = /^([xy])intercepts?$/u.exec(value)?.[1];
      say(value);
      if (axis) {
        pieces.push({ kind: 'word', text: `محور-${axis}` });
        role = { name: `intercept-${axis}`, room: 2 };
      }
      continue;
    }

    if (token.type === 'line') {
      stop(true);
      continue;
    }

    if (token.type === 'number') {
      if (previous && /^[\dA-Za-zα-ω)\]}°%]/u.test(previous.text.slice(-1))) flush();
      run.push(token);
      continue;
    }

    if (token.type === 'letters') {
      if (token.text === 'm' && next?.text === '∠') continue;
      const isUnit =
        LATIN_UNITS.has(token.text) &&
        previous !== undefined &&
        /[\d)]$/u.test(previous.text) &&
        (token.text.length > 1 ||
          (next?.text === '/' && LATIN_UNITS.has(tokens[index + 2]?.text ?? '')) ||
          (token.spaced && !(next && (IN_RUN.test(next.text) || next.type === 'number'))));
      if (isUnit) {
        index = measure(index);
        continue;
      }
      if (previous?.type === 'name') flush();
      run.push(token);
      continue;
    }

    if (token.type === 'name') {
      const angle = previous?.text === '∠';
      if (angle) run.pop();
      const before = run.at(-1);
      if (before && !(before.type === 'symbol' && IN_RUN.test(before.text))) flush();
      const end = next?.type === 'symbol' && next.text === '(' ? closing(index + 1) : -1;
      if (!angle && end > 0 && listsValues(index + 1, end)) {
        // «J(-7, 10)»: the point's name says whose the pair is.
        flush();
        pieces.push({ kind: 'name', text: plainName(token.text) });
        label = plainName(token.text);
        continue;
      }
      run.push({ ...token, text: angle ? angleName(token.text) : nameAt(index) });
      if (end > 0) flush();
      continue;
    }

    // Symbols.
    if (token.text === '∠') {
      if (!isAngleAt(index + 1)) continue;
      if (previous && !(previous.type === 'symbol' && IN_RUN.test(previous.text))) flush();
      if (next!.type === 'number') {
        run.push({ text: angleName(next!.text), type: 'name', spaced: true });
        index += 1;
      } else run.push(token);
      continue;
    }
    if (token.text === '△') {
      if (run.length > 0 && !RELATION.test(run.at(-1)!.text)) flush();
      if (next?.type === 'name')
        pieces.push({ kind: 'sort', text: 'triangle', name: nameAt(index + 1) });
      continue;
    }
    if (/^[≅∼∥⊥]$/u.test(token.text)) {
      const relation = { '∥': 'يوازي', '⊥': 'يعامد' }[token.text] ?? token.text;
      say(relation);
      continue;
    }
    if (OPEN.includes(token.text)) {
      const end = closing(index);
      if (end < 0) {
        // «-(الطول + العرض)»: the sign before a bracket of words is still printed.
        if (run.length === 1 && previous?.text === '-') {
          run = [];
          say('-');
        }
        stop(false);
        continue;
      }
      const lists = listsValues(index, end);
      const holdsNumber = end === index + 2 && tokens[index + 1]!.type === 'number';
      const joins =
        previous &&
        previous.type === 'symbol' &&
        IN_RUN.test(previous.text) &&
        !CLOSE.includes(previous.text);
      if (previous && !joins && (lists || (token.spaced && holdsNumber))) flush();
      run.push(...tokens.slice(index, end + 1).map((inner) => ({ ...inner })));
      // A name inside brackets keeps its own spelling.
      index = end;
      if (lists && !/^[∪∩]$/u.test(tokens[index + 1]?.text ?? '')) flush();
      continue;
    }
    if (CLOSE.includes(token.text)) {
      stop(false);
      continue;
    }
    if (token.text === '-' && !previous && token.spaced && next?.spaced && next.type === 'word') {
      // «الطول - العرض»: spaced on both sides it takes away. Joined to a word it is a hyphen.
      say('-');
      continue;
    }
    if (IN_RUN.test(token.text)) {
      run.push(token);
      continue;
    }
    if (token.text === ':' && previous?.type === 'number' && next?.type === 'number') {
      run.push(token);
      continue;
    }
    if (/^[.?!;]$/u.test(token.text)) stop(true);
    else if (/^[,:]$/u.test(token.text)) stop(false);
    // A sign nobody listed says something: it stays as a word both texts have to print.
    else if (!SILENT_SYMBOL.test(token.text)) say(token.text);
  }
  flush();
  return pieces;
}

// ── What a text says ────────────────────────────────────────────────────────────────

/**
 * Words that carry no task in either direction: particles, relatives, and the ways a plain
 * question is put. A word stands here only when no item and no condition can turn on it. It is
 * never the place for a word a real question was refused for.
 */
const NEUTRAL_WORDS = new Set(
  (
    'اذا كان كانت كانا كانتا يكون تكون هو هي هما هذا هذه ذلك تلك الذي التي اللذان اللتان اللذين اللتين الذين من في علي الي عن مع بين كل كلا كلتا مما ما ماذا اي باي ايه ايهما ايها هل كم كيف لماذا ياتي يلي الاتي الاتيه الاتيين التالي التاليه ثم او ام ان انه انها قد لدينا لديك علما بحيث حيث عند عندما فان منها منهما منه له لها لهما به بها بهما فيه فيها يساوي تساوي بكل لكل لكلا كما ايضا بان بانه يكونان تكونان يكونون انهما انهم و ف ' +
    'اوجد احسب حدد اكتب عين اختر جد استنتج سم اذكر المعطي المعطاه المعطيات اعطيت اعطي باستعمال باستخدام استعمال استخدام استعمل استخدم بموجب بالاضافه مقداره مقدارها قدره قدرها ' +
    'the and are that this these those which what how find write determine calculate compute state evaluate choose name give each both following below have has whose when where given then than its your equal equals of is in to by at on if an as it be or we he so do us me my am go for was a with from'
  ).split(' '),
);
/** «لا», «ليس»: counted on their own (`sameNegationCount`). */
const NEGATES = /^(?:لا|ليس|ليست|لم|لن|غير|not|no|never)$/u;
const isNeutral = (value: string) =>
  NEUTRAL_WORDS.has(value) || NEUTRAL_WORDS.has(value.replace(/^[وف](?=\p{L}{2})/u, ''));

const ARTICLE = /^(?:[وف]?[بكل]?ال|[وف]?لل)(?=\p{L}{2})/u;
/**
 * A word in every way one ending can be read. An ending that says how many there are, or that
 * they are women, stays with the word: «المعلمات» are not «المعلمين», nor two of them three.
 */
function formsOf(word: string): string[] {
  const ends = (ending: RegExp, mark = '') =>
    ending.test(word) ? [`${word.replace(ending, '')}${mark}`] : [];
  return [
    word,
    // «سعدًا», «أضلاعها», «شهرية» of a thing: one word in its place in the sentence.
    ...ends(/(?<=\p{L}{3})ا$/u),
    ...ends(/(?<=\p{L}{3})(?:هما|ها|هم)$/u),
    ...ends(/(?<=\p{L}{3}ي)ه$/u),
    ...ends(/(?<=\p{L}{3})(?:ان|ين)$/u, '~2'),
    ...ends(/(?<=\p{L}{3})(?:ون|ين)$/u, '~3'),
    // «يتقاطعان» after its two lines is «يتقاطع» before them.
    ...(word.startsWith('ي') ? ends(/(?<=\p{L}{3})(?:ان|ون)$/u) : []),
  ];
}
/** A word without its article or the letter joined to it, in every form. */
function stemsOf(value: string): string[] {
  const root = value.replace(ARTICLE, '');
  const joined = value.replace(/^[وفبلك](?=\p{L}{3})/u, '');
  return [...new Set([root, joined].flatMap(formsOf))];
}
/** What a word says: a listed term of either language, a number, or its own stems. */
type Said = { term: string } | { stems: string[] };
function saidBy(value: string, before: Piece | undefined): Said | null {
  // «أوجد بسط الكسر» asks for its numerator. «بسّط الكسر» opens a request.
  const isNoun = value === 'بسط' && before !== undefined && before.kind !== 'stop';
  if (isNoun) return { stems: ['بسط-اسم'] };
  const term = termOf(value, LEXICON);
  if (term) return { term };
  const number = NUMBER_WORDS.find(([pattern]) => pattern.test(value))?.[1];
  if (number) return { term: `number-${number}` };
  const said = before?.kind === 'word' ? before.text : '';
  const speaks =
    // «الحد التالي»: the next one, not «the following».
    (/تالي/u.test(value) && /حد$|عدد$/u.test(said)) ||
    // «سمِّ» opens a request. Anywhere else the letters are a unit.
    (value === 'سم' && before !== undefined && before.kind !== 'stop' && said !== 'ثم');
  return !speaks && (isNeutral(value) || NEGATES.test(value)) ? null : { stems: stemsOf(value) };
}
const holds = (all: readonly Said[], wanted: Said) =>
  all.some((said) =>
    'term' in said
      ? 'term' in wanted && said.term === wanted.term
      : 'stems' in wanted && said.stems.some((stem) => wanted.stems.includes(stem)),
  );
const spelled = (said: Said) => ('term' in said ? said.term : said.stems[0]!);
/** Things a text can speak of two of: «ضلعان متطابقان» is not «أضلاعه متطابقة». */
const COUNTED = new Set(['side', 'angle', 'line', 'triangle', 'segment', 'ray', 'set', 'function']);
const DUAL_FORM = /(?:تان|تين|ان|ين)$/u;
const wordsSaid = (pieces: readonly Piece[]): Said[] =>
  pieces.flatMap((piece, at) => {
    const said = piece.kind === 'word' && saidBy(piece.text, pieces[at - 1]);
    if (!said) return [];
    const isTwo =
      piece.kind === 'word' &&
      'term' in said &&
      COUNTED.has(said.term) &&
      DUAL_FORM.test(piece.text);
    return isTwo ? [said, { term: `two-${said.term}` }] : [said];
  });

/** The words an expression can follow without being changed by them. */
const ACTS_ON_NOTHING = new Set([
  ...ROLES,
  'value',
  'number',
  'expression',
  'function',
  'simplify',
  'solve',
  'factor',
]);
/** What is asked for. */
interface Ask {
  terms: Set<string>;
  soft: Set<string>;
  /** Names and variables. */
  symbols: Set<string>;
  words: Said[];
  /** Everything its clause says, with what stands after «التي» or «حيث». */
  clause: Said[];
  /** A way or a reason is asked for, not the thing itself. */
  how: boolean;
  /** «كل منهما»: the things the question already named. */
  refersBack: boolean;
  /** «كلًا مما يأتي»: what is printed under the instruction. */
  refersOn: boolean;
}

interface Reading {
  givens: Given[];
  names: Set<string>;
  /** What a name is said to be: `segment AB`. */
  sorts: Map<string, Set<string>>;
  variables: Set<string>;
  /** The theorems the task is about, not one it only says to use. */
  references: Set<string>;
  allReferences: Set<string>;
  terms: Set<string>;
  soft: Set<string>;
  /** «بصيغة الميل والمقطع» or «بصيغة الميل ونقطة». */
  form: string | null;
  /** Everything its words say, and what of it is more than a request to explain. */
  said: Said[];
  owed: Said[];
  /** Its parts where they stand, without the requests beside the question. */
  steps: Step[];
  /** The things each relation joins: `congruent(AB|CD)`. */
  relations: Set<string>;
  /** What each «أو» stands between. */
  alternatives: Set<string>;
  /** What «بين», «من» and «إلى» stand before, and what each negation denies. */
  led: Set<string>;
  denied: Said[];
  asks: Ask[];
  text: string;
}

/** The relations of a thing or between two: a question that gives one to others changed it. */
const JOINING = new Set([...SHOWN_BY_FIGURE]);
/** The verb or the sign stands between its two things. */
const STANDS_BETWEEN = /^(?:[وف]?[يت](?:وازي|عامد|طابق|شابه|نصف)|[≅∼])$/u;
const OF_ONE = /^(?:[وف]?[بكل]?(?:ال)?قايم(?:ه|ا)?|right)$/u;

function relationsOf(pieces: readonly Piece[]): Set<string> {
  /** The things beside a place, nearest first, inside its own clause. */
  const thingsFrom = (at: number, step: 1 | -1) => {
    const things: string[] = [];
    for (let index = at + step; pieces[index] && things.length < 2; index += step) {
      const piece = pieces[index]!;
      if (piece.kind === 'stop' && piece.hard) break;
      if (piece.kind === 'given') {
        // «يوازي المستقيم y = 4x - 5»: a line is named by its equation.
        const { role, value } = piece.given;
        if (role !== null && /^[xy]$/u.test(role)) things.push(`${role}=${value}`);
        else if (!value.includes('=')) continue;
        break;
      }
      if (piece.kind === 'name') things.push(piece.text);
    }
    return things;
  };
  return new Set(
    pieces.flatMap((piece, at) => {
      const term = piece.kind === 'word' ? termOf(piece.text, TERMS) : undefined;
      if (piece.kind !== 'word' || !term || !JOINING.has(term)) return [];
      const [before, after] = [thingsFrom(at, -1), thingsFrom(at, 1)];
      const between = STANDS_BETWEEN.test(piece.text) && before.length > 0 && after.length > 0;
      const things = OF_ONE.test(piece.text)
        ? [before[0] ?? after[0]]
        : between
          ? [before[0], after[0]]
          : before.length > 1
            ? before
            : before.length === 0
              ? after
              : [...before, ...after].slice(0, 2);
      return [`${term}(${things.filter(Boolean).sort().join('|')})`];
    }),
  );
}

/** Where a range or a way starts and ends: «بين 2 و6» is not «2 و6», nor «من 2 إلى 6». */
const LEADS: Terms = [
  ['between', /^(?:و?بين|between)$/u],
  ['from', /^(?:و?من|from)$/u],
  ['to', /^(?:و?الي|و?حتي|to|until)$/u],
];
/** «كل من x وy», «أي من …», «بالإضافة إلى 10»: no range there. */
const NO_RANGE = /^(?:[وفلب]?(?:كلا?|اي)|(?:بال)?اضافه|each|all|any|which)$/u;
/** The value or the name each of those words stands before. */
function ledOf(pieces: readonly Piece[]): Set<string> {
  return new Set(
    pieces.flatMap((piece, at) => {
      const lead = piece.kind === 'word' ? termOf(piece.text, LEADS) : undefined;
      const before = pieces[at - 1];
      if (!lead || (before?.kind === 'word' && NO_RANGE.test(before.text))) return [];
      let index = at + 1;
      // «بين العددين 2 و6», «من النقطة A».
      for (; pieces[index]; index += 1) {
        const next = pieces[index]!;
        const names =
          next.kind === 'word' &&
          ['number', 'value', 'point'].includes(termOf(next.text, LEXICON)!);
        if (next.kind !== 'sort' && !names) break;
      }
      const led = pieces[index];
      if (led?.kind === 'given') return [`${lead} ${led.given.value}`];
      return led?.kind === 'name' || led?.kind === 'variable' ? [`${lead} ${led.text}`] : [];
    }),
  );
}

/** What each negation denies: the first thing said after it. */
function deniedIn(pieces: readonly Piece[]): Said[] {
  return pieces.flatMap((piece, at): Said[] => {
    if (piece.kind !== 'word' || !NEGATES.test(piece.text)) return [];
    for (const next of pieces.slice(at + 1)) {
      if (next.kind === 'stop') break;
      if (next.kind === 'given') return [{ term: `=${next.given.value}` }];
      if (next.kind === 'name' || next.kind === 'variable') return [{ term: `=${next.text}` }];
      const [said] = wordsSaid([next]);
      if (said) return [said];
    }
    return [{ term: '=' }];
  });
}
const sameSaid = (a: readonly Said[], b: readonly Said[]) =>
  a.length === b.length && a.every((said) => holds(b, said)) && b.every((said) => holds(a, said));

/** «x > 9 أو x < -2» is not «x > 9 و x < -2». */
function alternativesOf(pieces: readonly Piece[]): Set<string> {
  const beside = (at: number, step: 1 | -1): string => {
    let index = at + step;
    while (pieces[index]?.kind === 'stop' || pieces[index]?.kind === 'sort') index += step;
    const piece = pieces[index];
    if (!piece) return '';
    if (piece.kind === 'given') return `${piece.given.role ?? ''}=${piece.given.value}`;
    if (piece.kind === 'stop') return '';
    if (piece.kind !== 'word') return piece.text;
    return termOf(piece.text, LEXICON) ?? stemsOf(piece.text).at(-1)!;
  };
  return new Set(
    pieces.flatMap((piece, at) =>
      piece.kind === 'word' && /^(?:او|or)$/u.test(piece.text)
        ? [[beside(at, -1), beside(at, 1)].sort().join('|')]
        : [],
    ),
  );
}

const ASKS =
  /^(?:[وف]?(?:ما|ماذا|اي|ايه|ايهما|ايها|ايهم|كم|هل|متي|اين|كيف|لماذا|اوجد|احسب|حدد|اكتب|عين|رتب|قارن|صنف|حل|بسط|حلل|استنتج|سم|اثبت|برهن|قدر|اختر|جد|عبر|حول|صف|اجمع|اطرح|اضرب|اقسم)|ل(?:كتابه|ايجاد|تحديد|حساب|تحدد|تجد)|find|what|which|how|why|write|determine|calculate|compute|state|solve|simplify|evaluate|choose|name|give|prove|compare)$/u;
const ASKS_HOW = /^(?:[وف]?(?:كيف|لماذا)|how|why)$/u;
/** A request beside the question itself. It never says which item is asked. */
const ASKS_ASIDE =
  /^(?:[وف]?(?:برر|فسر|وضح|اشرح|مثل|مثله|مثلها|ارسم|ارسمه|اذكر|علل|ناقش|تحقق)|explain|justify|graph|draw|show)$/u;
/** Asking for a reason beside the answer changes no answer. */
const EXPLAINS = /^(?:[وف]?(?:برر|فسر|وضح|اشرح|علل)|explain|justify)$/u;
const EXPLAINED =
  /^(?:اجابتك|اجابت|حلك|الحل|حل|خطوات|تبريرك|تفسيرك|السبب|سبب|answer|solution|steps|reasoning)$/u;
/** «باستعمال النظرية 4.9»: a way to answer. */
const USES = /^(?:[وف]?(?:باستعمال|باستخدام|استعمل|استخدم|استعمال|استخدام)|using|use)$/u;
/** Where the thing asked for ends and its conditions start. */
const CONDITION =
  /^(?:[وف]?(?:اذا|حيث|علما|بحيث|الذي|التي|اللذان|اللتان|اللذين|اللتين|الذين|المار|الماره|عندما|عند|بفرض|في|علي|من|المعطي|المعطاه|الممثل|المبين|المبينه|ثم|ان|انه|كان|كانت|بالاعتماد)|if|when|where|given|that|whose|through|with|from|passing|passes|in|for|then|so)$/u;
/** «ما قيمة …»: the particle that joins the asked thing to its owner. */
const JOINS = new Set(['من', 'in', 'for', 'from']);
const REFERS_BACK =
  /^(?:منهما|منها|منهم|منهن|قياسهما|قيمتهما|قيمتيهما|قياسيهما|قياساتها|each|both)$/u;
const REFERS_ON = /^(?:ياتي|يلي|الاتي|الاتيه|الاتيين|التالي|التاليه|following|below)$/u;
const FORMS: ReadonlyArray<readonly [string, RegExp]> = [
  ['intercept', /بصيغه\s+الميل\s+و\s*المقطع|slope[\s-]+intercept\s+form/giu],
  ['point', /بصيغه\s+الميل\s+و\s*(?:ال)?نقطه|point[\s-]+slope\s+form/giu],
];
/** The number a question is printed under. «Q 5 - x + 3»: before a letter the dash is a sign. */
const QUESTION_LABEL =
  /^\s*(?:(?:س|سؤال|السؤال|Q|Question)\s*\(?\s*\d{1,3}\s*[A-Ha-hأبجد]?\s*\)?\s*(?:[:.)،]|[-–](?=\s+\p{L}{2}))?|\(\s*\d{1,3}\s*[A-Ha-hأبجد]?\s*\)|\d{1,3}\s*[A-Ha-hأبجد]?\s*[).:])\s+(?=\p{L}|[\\$∠△"«])/u;

const INEQUALITY = /[<>≤≥]/u;
const states = (piece: Piece, relation: RegExp) =>
  piece.kind === 'given' && relation.test(piece.given.value);

const quantityOf = (text: string) => termOf(text, TERMS) ?? termOf(text, SOFT_TERMS) ?? '';

/** What a question that ends in a blank or an equals sign asks for. */
const OPEN_END = /\s*(?:=|(?<!\p{L})[يت]ساوي(?!\p{L}))\s*(?:[?.:]|_+|⋯|\s)*$/u;
/** What stands right before a list of values: «القيم: 5، 8، 14». */
const DATA_NEXT = '(?=\\s*:?\\s*[-(]?\\d)';
/** What «في كل مما يأتي» or «الآتية» points at on the next lines. */
const LISTED_NEXT = '(?=\\s+(?:في\\s+كل\\s+)?(?:مما\\s+(?:ياتي|يلي)|الاتيه|التاليه))';
const POINTED_AT = new RegExp(
  `(?<!\\p{L})([وف]?)([بكل]?)(?:هذا|هذه|هولاء)\\s+ال(?=\\p{L}+${DATA_NEXT})`,
  'gu',
);
const DATA = new RegExp(
  `(?<=(?<!\\p{L})[وف]?(?:[بك]?ال|لل))بيانات(?:${DATA_NEXT}|${LISTED_NEXT})`,
  'gu',
);
/** A change told by its rate: «خصم نسبته 40%» is «خصم 40%». */
const RATE_OF =
  /(?<=(?<!\p{L})(?:ال)?(?:خصم|تخفيض|زياده|ضريبه|ربح|خساره|عموله))\s+(?:نسبته|نسبتها|بنسبه)\s+(?=\d+(?:\.\d+)?\s*%)/gu;
/**
 * Phrases that mean the same in every text, written one way: «الخط المستقيم» is «المستقيم»,
 * «المتوسط الحسابي» is «المتوسط», «المقطع الصادي» is the intercept of the y axis, and
 * «2 + 3 = ؟» asks for the value of 2 + 3. Both texts are read through them alike.
 */
function inOneWay(folded: string): string {
  const text = folded
    .replace(
      /(?<!\p{L})([وف]?[بكل]?(?:ال|لل)?)خطا?\s+(?:ال)?(?=مستقيم(?:ا|ان|ين)?(?!\p{L}))/gu,
      '$1',
    )
    .replace(/(?<=(?<!\p{L})[وف]?[بكل]?(?:ال|لل)?متوسط)\s+(?:ال)?حسابي(?!\p{L})/gu, '')
    .replace(/(?<=(?<!\p{L})[وف]?(?:ال)?مقطع(?:ه|ها)?)\s+(?:ال)?صادي(?!\p{L})/gu, ' المحور y')
    .replace(/(?<=(?<!\p{L})[وف]?(?:ال)?مقطع(?:ه|ها)?)\s+(?:ال)?سيني(?!\p{L})/gu, ' المحور x')
    .replace(
      /(?<=(?<!\p{L})(?:ال)?معادل(?:ه|تان|تين))\s+(?:(?:التي|اللتان|اللتين)\s+)?[يت]مثل(?:ان)?(?=\s+(?:ال)?مستقيم)/gu,
      '',
    )
    // «لهذه القيم: 5، 8، 14»: the data right after it is what it points at.
    .replace(
      POINTED_AT,
      (_all, and: string, joined: string) => `${and}${joined === 'ل' ? 'لل' : `${joined}ال`}`,
    )
    .replace(DATA, 'قيم')
    .replace(RATE_OF, ' ')
    .replace(/(?<!\p{L})([وف]?)كم\s+[يت]ساوي(?!\p{L})/gu, '$1ما قيمه')
    .replace(/^\s*اي\s+مما\s+(?:ياتي|يلي)\s+[يت]ساوي\s+قيمه(?!\p{L})/u, 'ما قيمه')
    // «عند x = 8» gives the letter its value, and «هذا المستقيم» is the one told.
    .replace(/(?<!\p{L})عند\s+(?=[a-z]\s*=\s*-?\d+(?:\.\d+)?\s*(?:[?.,;]|$))/gu, 'اذا كان ')
    .replace(/(?<!\p{L})ميل\s+هذا\s+المستقيم(?=\s*(?:[?.]|$))/gu, 'ميله')
    .replace(/(?<!\p{L})(قيمه\s+[a-z])\s+في\s+المعادله(?=\s*[-\d(a-z])/gu, '$1 التي تحقق المعادله')
    .replace(
      /^\s*(?:(?:اختر|حدد)\s+الاجابه\s+الصحيحه(?:\s+(?:مما|فيما)\s+(?:ياتي|يلي))?|اكمل(?:\s+(?:الفراغ|ما\s+(?:ياتي|يلي)))?)\s*[:.]\s*/u,
      '',
    );
  // «قيمة 2 + 3 تساوي», «2 + 3 = ____»: the last sentence stops where its answer goes.
  const from =
    Math.max(...['\n', ';', '?'].map((mark) => text.trimEnd().slice(0, -1).lastIndexOf(mark))) + 1;
  const last = text.slice(from);
  const asked = OPEN_END.test(last) ? last.replace(OPEN_END, '') : '';
  const [opens = ''] = asked.trim().split(/\s+/u);
  const isNotation = !/[\u0621-\u064A]/u.test(asked) && !RELATION.test(asked);
  const isQuantity = quantityOf(opens) !== '' && !ASKS.test(opens);
  return asked.trim() !== '' && (isNotation || isQuantity)
    ? `${text.slice(0, from)} ما ${isNotation ? 'قيمه ' : ''}${asked.trim()} ?`
    : text;
}

function askAt(pieces: readonly Piece[], at: number): Ask {
  const wordAt = (index: number) => {
    const piece = pieces[index];
    return piece?.kind === 'word' ? piece.text : '';
  };
  const opens = wordAt(at).replace(/^[وف](?=هل$)/u, '');
  const ask: Ask = {
    terms: new Set(),
    soft: new Set(),
    symbols: new Set(),
    words: [],
    clause: [],
    how: ASKS_HOW.test(opens) && !/^(?:many|much|long|far)$/u.test(wordAt(at + 1)),
    refersBack: false,
    refersOn: false,
  };
  const words: Piece[] = [];
  for (let index = at + 1; index < pieces.length; index += 1) {
    const piece = pieces[index]!;
    if (piece.kind === 'sort') continue;
    if (piece.kind === 'stop') {
      const next = pieces[index + 1];
      // «x, y» goes on; «…، إذا كان» does not.
      if (!piece.hard && (next?.kind === 'name' || next?.kind === 'variable')) continue;
      break;
    }
    if (piece.kind === 'given' || piece.kind === 'reference') {
      // «رمز الفترة للمتباينة x < 3»: the word names what is given, it is not asked for.
      const last = words.at(-1);
      const named = last?.kind === 'word' && termOf(last.text, TERMS) === 'inequality';
      if (named && states(piece, INEQUALITY) && wordsSaid(words.slice(0, -1)).length > 0) {
        words.pop();
        ask.terms.delete('inequality');
      }
      // «مساحة مستطيل عرضه 3»: the width is what the value belongs to, it is not asked for.
      const role =
        piece.kind === 'given' ? piece.given.role?.replace(/^intercept-.$/u, 'intercept') : null;
      const from = words
        .map((word) => (word.kind === 'word' ? quantityOf(word.text) : ''))
        .lastIndexOf(role ?? '-');
      if (role && from > 0) {
        words.splice(from);
        const left = words.flatMap((word) => (word.kind === 'word' ? [word.text] : []));
        ask.terms = new Set(left.flatMap((text) => termOf(text, TERMS) ?? []));
        ask.soft = new Set(left.flatMap((text) => termOf(text, SOFT_TERMS) ?? []));
      }
      // «أوجد 25% من 80»: the value of what follows is asked for.
      if (index === at + 1 && piece.kind === 'given') ask.soft.add('value');
      break;
    }
    if (piece.kind === 'name' || piece.kind === 'variable') {
      ask.symbols.add(piece.text);
      continue;
    }
    if (REFERS_BACK.test(piece.text)) ask.refersBack = true;
    if (REFERS_ON.test(piece.text)) ask.refersOn = true;
    const term = termOf(piece.text, TERMS);
    // «معادلة المستقيم العمودي على …»: the relation is a condition of the thing asked.
    if (term && SHOWN_BY_FIGURE.has(term) && ask.terms.size + words.length > 0) break;
    // «هل يشترك في العرض الأول أم الثاني؟»: the whole clause is asked.
    const joins = (JOINS.has(piece.text) && ask.terms.size === 0) || opens === 'هل';
    if ((CONDITION.test(piece.text) && !joins) || USES.test(piece.text)) {
      if (words.length > 0 || ask.symbols.size > 0) break;
      continue;
    }
    // «أي الزوايا يضمن تطبيق نظرية متباينة …»: the theorem's own name is a way.
    if ((ASKS.test(piece.text) || REFERENCE_WORD.test(piece.text)) && words.length > 0) break;
    words.push(piece);
    if (term) ask.terms.add(term);
    const soft = termOf(piece.text, SOFT_TERMS);
    if (soft) ask.soft.add(soft);
  }
  ask.words = wordsSaid(words);
  const end = pieces.findIndex((piece, index) => index > at && piece.kind === 'stop');
  ask.clause = wordsSaid(pieces.slice(at + 1, end < 0 ? pieces.length : end));
  return ask;
}

/** The theorems a text is about: one it only says to use, or to explain by, is a way. */
function theoremsOf(pieces: readonly Piece[]): Set<string> {
  const found = new Set<string>();
  let aside = false;
  for (const piece of pieces) {
    if (piece.kind === 'stop' && piece.hard) aside = false;
    if (piece.kind === 'word' && (USES.test(piece.text) || ASKS_ASIDE.test(piece.text)))
      aside = true;
    if (piece.kind === 'reference' && !aside) found.add(piece.text);
  }
  return found;
}

/**
 * The pieces without the requests that stand beside the question itself («وفسّر إجابتك», «ثم
 * مثّله بيانيًا»). One runs to the next stop or the next request, so no condition goes with it.
 */
function withoutAsides(pieces: readonly Piece[]): Piece[] {
  let aside = false;
  return pieces.filter((piece) => {
    if (piece.kind === 'word' && ASKS_ASIDE.test(piece.text)) aside = true;
    else if (piece.kind === 'stop' || piece.kind === 'given') aside = false;
    else if (piece.kind === 'word' && ASKS.test(piece.text)) aside = false;
    return !aside;
  });
}
/** The same without only the requests for a reason, which say nothing else. */
function withoutReasons(pieces: readonly Piece[]): Piece[] {
  let explains = false;
  return pieces.filter((piece) => {
    if (piece.kind === 'word' && EXPLAINS.test(piece.text)) explains = true;
    else if (piece.kind !== 'word' || !EXPLAINED.test(piece.text)) explains = false;
    return !explains;
  });
}

/** One quiz reads the same item many times. A reading depends on its text alone. */
const READINGS = new Map<string, Reading>();
const KEPT_READINGS = 300;
function read(text: string): Reading {
  const kept = READINGS.get(text);
  if (kept) return kept;
  if (READINGS.size >= KEPT_READINGS) READINGS.clear();
  const reading = readingOf(text);
  READINGS.set(text, reading);
  return reading;
}

function readingOf(text: string): Reading {
  const folded = plainMath(text).replace(QUESTION_LABEL, '');
  const form = FORMS.find(([, pattern]) => folded.search(pattern) >= 0);
  const pieces = piecesOf(form ? folded.replace(form[1], ' ') : folded);
  // The words around a value tell the values of a story apart.
  pieces.forEach((piece, at) => {
    if (piece.kind !== 'given') return;
    const near: Piece[] = [];
    for (const step of [-1, 1])
      for (let index = at + step, room = 4; pieces[index] && room > 0; index += step, room -= 1) {
        const beside = pieces[index]!;
        if (beside.kind === 'given' || (beside.kind === 'stop' && beside.hard)) break;
        near.push(beside);
      }
    piece.given.near = wordsSaid(near);
    const isBeside = (step: 1 | -1) => {
      const beside = pieces[at + step];
      const next = beside?.kind === 'stop' && !beside.hard ? pieces[at + 2 * step] : beside;
      return next?.kind === 'given';
    };
    piece.given.listed = isBeside(1) || isBeside(-1);
    for (let index = at - 1; pieces[index]?.kind === 'word'; index -= 1) {
      const [said] = wordsSaid([pieces[index]!]);
      if (said && !('term' in said && ACTS_ON_NOTHING.has(said.term))) piece.given.isActedOn = true;
    }
  });
  const words = pieces.flatMap((piece) => (piece.kind === 'word' ? [piece.text] : []));
  const givens = pieces.flatMap((piece) => (piece.kind === 'given' ? [piece.given] : []));
  const symbolsOf = (kind: 'name' | 'variable') =>
    pieces.flatMap((piece) => (piece.kind === kind ? [piece.text] : []));
  const asksOf = (opens: RegExp) =>
    pieces
      .flatMap((piece, at) =>
        piece.kind === 'word' && opens.test(piece.text) ? [askAt(pieces, at)] : [],
      )
      .filter((ask) => !isEmpty(ask) || ask.refersOn);
  const main = asksOf(ASKS);
  /** A name or a variable that a given is written with, or belongs to. */
  const inGivens = (pattern: RegExp) =>
    givens.flatMap(({ value, role }) => [
      ...(value.match(pattern) ?? []),
      ...(role && ATOM.test(role) ? (role.match(pattern) ?? []) : []),
    ]);
  const sorts = new Map<string, Set<string>>();
  for (const piece of pieces)
    if (piece.kind === 'sort')
      sorts.set(piece.name, (sorts.get(piece.name) ?? new Set()).add(piece.text));
  return {
    givens,
    names: new Set([...symbolsOf('name'), ...inGivens(/∠\d+|∠?[A-Z]+→?/gu)]),
    sorts,
    variables: new Set([...symbolsOf('variable'), ...inGivens(/[a-zα-ω]/gu)]),
    references: theoremsOf(pieces),
    allReferences: new Set(
      pieces.flatMap((piece) => (piece.kind === 'reference' ? [piece.text] : [])),
    ),
    terms: new Set(words.flatMap((value) => termOf(value, TERMS) ?? [])),
    soft: new Set(words.flatMap((value) => termOf(value, SOFT_TERMS) ?? [])),
    form: form?.[0] ?? null,
    said: wordsSaid(withoutReasons(pieces)),
    owed: wordsSaid(main.length > 0 ? withoutAsides(pieces) : withoutReasons(pieces)),
    steps: stepsOf(main.length > 0 ? withoutAsides(pieces) : withoutReasons(pieces)),
    relations: relationsOf(pieces),
    alternatives: alternativesOf(pieces),
    led: ledOf(pieces),
    denied: deniedIn(pieces),
    asks: main.length > 0 ? main : asksOf(ASKS_ASIDE),
    text,
  };
}

// ── Whether it asks the item ────────────────────────────────────────────────────────

interface ItemReading {
  own: Reading;
  /** With the instruction and the setup it shares. */
  all: Reading;
  answer: Reading;
  /** Some of what it gives is on a picture code cannot read. */
  figure: boolean;
  /** The names the label or the caption of its own exact figure prints. */
  shownNames: ReadonlySet<string>;
}

/**
 * An item without what is no part of its task: a hint, and the parser's English description
 * of its picture under an Arabic question.
 */
function taskText(text: string): string {
  const arabic = /[\u0621-\u064A]{3}/u;
  return text
    .split('\n')
    .map((line) => line.replace(/(?:^|(?<=\s))إرشاد\s*:.*$/u, ''))
    .filter(
      (line) =>
        !arabic.test(text) ||
        arabic.test(line) ||
        !/(?:(?<![\\A-Za-z])[a-z]{3,}\s+){3}/u.test(line),
    )
    .join('\n');
}

const readItem = (
  printed: PrintedItem,
  answer = '',
  shownNames: ReadonlySet<string> = new Set(),
): ItemReading => ({
  own: read(taskText(printed.own)),
  all: read(taskText(printed.text)),
  answer: read(answer),
  figure: needsFigure(printed.text),
  shownNames,
});

const union = <T>(...sets: Iterable<T>[]) => new Set(sets.flatMap((set) => [...set]));
const isEmpty = (ask: Ask) =>
  ask.terms.size + ask.soft.size + ask.symbols.size + ask.words.length === 0;

const tellsFunction = ({ givens }: Reading, name: string) =>
  givens.some(({ value }) =>
    value.split('=').some((side) => side.startsWith(`${name}(`) && /^[a-z]\([a-z]\)$/u.test(side)),
  );
const FIND_IT = /^[وف]?(?:اوجد|احسب|جد|find|calculate|compute|evaluate)$/u;
/** Whether every request of a text says only to find what it names. */
function onlyFinds({ text }: Reading): boolean {
  const requests = plainMath(text)
    .split(/[^\p{L}]+/u)
    .filter((word) => ASKS.test(word));
  return requests.length > 0 && requests.every((word) => FIND_IT.test(word));
}
/**
 * «أوجد كلًا مما يأتي: 20% من 85»: an item that is one calculation in numbers alone, under an
 * instruction that says only to find it. Its value is all that can be asked. An expression with
 * a letter could be asked for in another form, and «حدد», «قدّر» or «اكتب» ask something else.
 */
function isCalculation({ own, all }: ItemReading): boolean {
  const values = own.givens.map(({ value }) => value).join(' ');
  // «إذا كانت f(x) = 3x + 2، فأوجد كلًا مما يأتي: f(9)»: a function told, at a number.
  const [, name] = /^([a-z])\(-?\d+(?:\.\d+)?\)$/u.exec(values) ?? [];
  const isInNumbers =
    !/[a-zα-ω,;∪∩∞_!]|[=<>≤≥≠±]/iu.test(values) &&
    (own.givens.length === 1 ? /\d.*[+\-×/^√]|√/u.test(values) : own.led.size > 0);
  return (
    own.givens.every(({ role, unit }) => role === null && (unit === null || unit === '%')) &&
    own.steps.every(
      ({ kind, key }) => kind === 'given' || (kind === 'particle' && key === 'from'),
    ) &&
    (name === undefined ? isInNumbers : tellsFunction(all, name)) &&
    onlyFinds(all)
  );
}

/** What the item asks for: its own request, else the instruction's, with what that points at. */
function askedByItem(item: ItemReading): Ask | null {
  const asks = item.own.asks.length > 0 ? item.own.asks : item.all.asks;
  const merged = mergeAsks(asks);
  if (item.own.asks.length === 0 && merged?.refersOn && isEmpty(merged) && isCalculation(item))
    return { ...merged, soft: new Set(['value']), refersOn: false };
  const pointsAtOwn =
    item.own.asks.length === 0 && (merged?.refersOn || !merged) && item.own.givens.length === 0;
  if (!pointsAtOwn) return merged;
  // «أوجد كلًا مما يأتي: … (3) قيمة x»: its own words are what is asked for.
  const own: Ask = {
    terms: union(merged?.terms ?? [], item.own.terms),
    soft: union(merged?.soft ?? [], item.own.soft),
    symbols: union(merged?.symbols ?? [], item.own.names, item.own.variables),
    words: merged?.words ?? [],
    clause: merged?.clause ?? [],
    how: merged?.how ?? false,
    refersBack: false,
    refersOn: false,
  };
  return isEmpty(own) ? merged : own;
}

function mergeAsks(asks: readonly Ask[]): Ask | null {
  if (asks.length === 0) return null;
  return {
    terms: union(...asks.map((ask) => ask.terms)),
    soft: union(...asks.map((ask) => ask.soft)),
    symbols: union(...asks.map((ask) => ask.symbols)),
    words: asks.flatMap((ask) => ask.words),
    clause: asks.flatMap((ask) => ask.clause),
    how: asks.every((ask) => ask.how),
    refersBack: asks.some((ask) => ask.refersBack),
    refersOn: asks.some((ask) => ask.refersOn),
  };
}

/** How a question differs from the item it is read against. */
type Difference =
  /** A given is missing, foreign, said more or less often, in another unit or of another thing. */
  | 'given'
  | 'values_swapped'
  | 'name'
  /** A name is said to be another sort of thing. */
  | 'sort'
  | 'negation'
  | 'variable'
  | 'term'
  | 'relation'
  | 'alternative'
  /** Its values are said to be the ends of a range, or no longer are. */
  | 'range'
  | 'form'
  | 'reference'
  /** Another thing is asked for. */
  | 'target'
  // Nothing says it is another item, and nothing proves it is this one:
  /** The item prints no request. */
  | 'no_request'
  /** It adds what only the item's picture could show. */
  | 'not_printed'
  /** It names what neither the item nor its exact figure's label or caption prints. */
  | 'name_not_printed'
  /** It says something the item does not, or leaves out something the item says. */
  | 'word_added'
  | 'word_dropped'
  /** The same words, standing the other way round. */
  | 'order'
  /** The item prints too little of its own to be told by. */
  | 'words';
const PROVES_NOTHING: ReadonlySet<Difference> = new Set([
  'no_request',
  'not_printed',
  'name_not_printed',
  'word_added',
  'word_dropped',
  'order',
  'words',
]);

// ── Its givens ──────────────────────────────────────────────────────────────────────

/** How the givens of an item are compared. */
interface GivenRules {
  /** The item speaks of a slope or an intercept, so m and b are their symbols. */
  linear: boolean;
  /** It asks about the form itself («الخاصية التي تبرر …»): nothing may change places. */
  asWritten: boolean;
}
const ASKS_ABOUT_FORM =
  /(?<!\p{L})(?:ال)?(?:خاصيه|خصايص|خواص|ابدال|تجميع|معامل|طرف|حدود|رتب|مرتب\p{L}?|ترتيب)(?!\p{L})|propert|coefficient|(?<!\p{L})(?:terms?|sides?|order)(?!\p{L})/iu;
const rulesOf = ({ all }: ItemReading): GivenRules => ({
  linear: all.terms.has('slope') || all.terms.has('intercept'),
  asWritten: ASKS_ABOUT_FORM.test(plainMath(all.text)),
});

function roleOf({ role }: Given, { linear }: GivenRules): string {
  // «طوله 5» and «ضلعه 5» say one thing: the length of what the words name.
  if (role === null || role === 'length') return '';
  return ((linear && SYMBOL_OF[role]) || role).replace(/^intercept-y$/u, 'intercept');
}
const keyOf = (given: Given, rules: GivenRules) =>
  rules.asWritten
    ? `${given.raw}|${given.unit ?? ''}`
    : `${roleOf(given, rules)}|${
        // An equation is the same whatever is said of it. A bare expression is not.
        given.isActedOn && !(given.role && ATOM.test(given.role)) && !RELATION.test(given.value)
          ? given.raw
          : given.value
      }|${given.unit ?? ''}`;

/**
 * The givens as often as they count. An assignment or a relation said again («m∠3 = 50°»
 * twice) is one given. A bare value said again is one more.
 */
function givensOf(reading: Reading, rules: GivenRules): { key: string; given: Given }[] {
  const seen = new Set<string>();
  return reading.givens.flatMap((given) => {
    const key = keyOf(given, rules);
    const isStated = (given.role !== null && ATOM.test(given.role)) || RELATION.test(given.value);
    // «إذا كان MN = PQ، فإن PQ = MN»: where the form is asked about, each saying counts.
    if (isStated && !rules.asWritten && seen.has(key)) return [];
    seen.add(key);
    return [{ key, given }];
  });
}

/** The values whose order changes nothing, when they are only listed. */
const ANY_ORDER = new Set(['mean', 'median', 'mode', 'range', 'sum', 'product']);
/** The tasks two points can be given to in either order. */
const ANY_ORDER_OF_POINTS = new Set(['slope', 'equation', 'midpoint', 'distance', 'line']);

/** Whether the task does not turn on where in a list this value stands. */
function movesFreely(given: Given, item: ItemReading, wanted: ReadonlySet<string>): boolean {
  if (given.value.startsWith('(')) {
    const isLine = holds(item.all.said, { term: 'line' });
    return isLine || [...item.all.terms].some((term) => ANY_ORDER_OF_POINTS.has(term));
  }
  return [...wanted, ...item.own.terms].some((term) => ANY_ORDER.has(term));
}

/** What differs between the givens of the two, one to one, in both directions. */
function givenDifference(question: Reading, item: ItemReading): Difference | null {
  const rules = rulesOf(item);
  const [printed, written] = [givensOf(item.all, rules), givensOf(question, rules)];
  const left = [...written];
  for (const { key } of printed) {
    const at = left.findIndex((entry) => entry.key === key);
    if (at < 0) return 'given';
    left.splice(at, 1);
  }
  if (left.length > 0) return item.figure ? 'not_printed' : 'given';
  if (rules.asWritten)
    return printed.every(({ key }, at) => key === written[at]!.key) ? null : 'values_swapped';

  // The same values, each still said of what it was said of.
  const free = (list: typeof printed) =>
    list.filter(({ given }) => roleOf(given, rules) === '' && !RELATION.test(given.value));
  const [mine, theirs] = [free(printed), free(written)];
  const wanted = mergeAsks(item.all.asks)?.terms ?? new Set<string>();
  const near = (a: Given, b: Given) => a.near.filter((said) => holds(b.near, said)).length;
  const inAnyOrder = ({ given }: { given: Given }) => movesFreely(given, item, wanted);
  for (const [index, a] of mine.entries())
    for (const [offset, b] of mine.slice(index + 1).entries()) {
      if (a.key === b.key) continue;
      const nth = (list: typeof mine, entry: (typeof mine)[number], upTo: number) =>
        list.slice(0, upTo).filter(({ key }) => key === entry.key).length;
      const find = (entry: (typeof mine)[number], upTo: number) => {
        const same = theirs.filter(({ key }) => key === entry.key);
        return same[nth(mine, entry, upTo)]!;
      };
      const [qa, qb] = [find(a, index), find(b, index + 1 + offset)];
      const inLists = [a, b, qa, qb].every(({ given }) => given.listed);
      if (inLists && inAnyOrder(a) && inAnyOrder(b)) continue;
      const direct = near(a.given, qa.given) + near(b.given, qb.given);
      const crossed = near(a.given, qb.given) + near(b.given, qa.given);
      if (crossed > direct) return 'values_swapped';
      const turned = theirs.indexOf(qa) > theirs.indexOf(qb);
      if (turned && direct === crossed) return 'values_swapped';
    }
  return null;
}

// ── Its words ───────────────────────────────────────────────────────────────────────

/** What the notation of a text says without a word for it. */
function saidByNotation(reading: Reading, linear: boolean): Said[] {
  const values = reading.givens.map(({ value }) => value);
  const names = [...reading.names];
  const sorts = [...reading.sorts.values()].flatMap((sort) => [...sort]);
  const roles = reading.givens.map(({ role }) => role);
  const operates = values.some((value) => /.[+\-×/^√]/u.test(value) && !SCALAR.test(value));
  const terms = [
    'value',
    ...sorts,
    ...(names.some((name) => name.startsWith('∠')) ? ['angle', 'measure'] : []),
    ...(holds(reading.said, { term: 'angle' }) ? ['measure'] : []),
    ...(names.some((name) => /^[A-Z]{2}$/u.test(name)) ? ['length'] : []),
    ...(names.some((name) => /^[A-Z]$/u.test(name)) || values.some((value) => /^\(.+,/u.test(value))
      ? ['point']
      : []),
    ...(values.some((value) => SCALAR.test(value)) ? ['number'] : []),
    ...(operates ? ['expression', 'number'] : []),
    ...(values.some((value) => /[A-Za-z]\(/u.test(value)) ||
    roles.some((role) => /\(/u.test(role ?? ''))
      ? ['function']
      : []),
    ...(values.some((value) => value.includes('=')) || roles.some((role) => ATOM.test(role ?? ''))
      ? ['equation']
      : []),
    ...(values.some((value) => INEQUALITY.test(value)) ? ['inequality'] : []),
    ...(linear ? roles.flatMap((role) => (role && SYMBOL_OF[role]) || []) : []),
    ...values.filter((value) => /^\d+$/u.test(value)).map((value) => `number-${value}`),
  ];
  return [
    ...terms.map((term) => ({ term })),
    ...(linear && roles.includes('b') ? [{ stems: stemsOf('محور-y') }] : []),
  ];
}
/** What an item may print and a question leave out: where to look, and what a list points at. */
const LEFT_OUT: Said[] = [
  'شكل',
  'مجاور',
  'ادناه',
  'اعلاه',
  'مبين',
  'شرط',
  'تحقق',
  'سوال',
  'سوالين',
  'اسيله',
].map((word) => ({ stems: stemsOf(word) }));

/** Whether every word of each text is accounted for in the other. */
function wordDifference(
  question: Reading,
  item: ItemReading,
): { reason: Difference; detail: string } | null {
  const { linear } = rulesOf(item);
  const [mine, theirs] = [saidByNotation(item.all, linear), saidByNotation(question, linear)];
  const added = question.said.filter(
    (said) => !holds(item.all.said, said) && !holds(item.all.owed, said) && !holds(mine, said),
  );
  if (added.length > 0) {
    const detail = added.map(spelled).join(', ');
    const terms = added.flatMap((said) => ('term' in said ? [said.term] : []));
    const known = terms.filter((term) => TERMS.some(([name]) => name === term));
    if (known.some((term) => !item.figure || !SHOWN_BY_FIGURE.has(term)))
      return { reason: 'term', detail };
    return { reason: known.length > 0 ? 'not_printed' : 'word_added', detail };
  }
  const dropped = item.all.owed.filter(
    (said) => !holds(question.said, said) && !holds(theirs, said) && !holds(LEFT_OUT, said),
  );
  if (dropped.length === 0) return null;
  const decides = dropped.some(
    (said) => 'term' in said && TERMS.some(([name]) => name === said.term),
  );
  return {
    reason: decides ? 'term' : 'word_dropped',
    detail: dropped.map(spelled).join(', '),
  };
}

/** Whether the question asks for the thing the item asks for. */
function targetDifference(question: Reading, item: ItemReading, ofOne = false): Difference | null {
  const wanted = askedByItem(item);
  // A condition is a request of its own («قياساتها أكبر من m∠4»). Bare givens ask nothing.
  if (!wanted || isEmpty(wanted))
    return item.own.givens.some(({ value }) => /^[<>≤≥]/u.test(value)) ? null : 'no_request';
  const merged = mergeAsks(question.asks);
  const asked = merged && !isEmpty(merged) ? merged : null;
  if (asked && asked.how !== wanted.how) return 'target';
  const names = union(question.names, question.variables);
  const symbols = asked?.symbols ?? names;
  if ([...wanted.terms].some((term) => !question.terms.has(term))) return 'target';
  if (asked) {
    if ([...asked.terms].some((term) => !wanted.terms.has(term))) return 'target';
    if (asked.terms.size > 0 && [...wanted.terms].some((term) => !asked.terms.has(term)))
      return 'target';
    const known =
      wanted.symbols.size > 0 ? wanted.symbols : union(item.all.names, item.all.variables);
    if ([...symbols].some((symbol) => !known.has(symbol))) return 'target';
  }
  // «عمر أحمد» and «عمر خالد»: the words no list knows decide what is asked too.
  const things = (words: readonly Said[]) => words.filter((said) => 'stems' in said);
  if (asked) {
    // «مستطيل …. ما مساحته؟»: what it is asked of was told before.
    if (!ofOne && things(wanted.words).some((said) => !holds(asked.clause, said))) return 'target';
    const said = [...wanted.clause, ...item.own.said];
    if (things(asked.words).some((entry) => !holds(said, entry))) return 'target';
  }
  const missing = [...wanted.symbols].filter((symbol) => !symbols.has(symbol));
  if (missing.length > 0) {
    // «فما قياس كل منهما؟» asks for everything the question names, when that is several.
    const back = asked?.refersBack === true && wanted.symbols.size > 1;
    if (!back || !missing.every((symbol) => names.has(symbol))) return 'target';
  }
  if (wanted.terms.size > 0 || wanted.symbols.size > 0) return null;
  // It names no quantity and no symbol: the words of the request have to meet.
  if (wanted.soft.size === 0) {
    const words = asked?.words ?? question.said;
    return wanted.words.some((said) => holds(words, said)) ? null : 'target';
  }
  if (!asked && isCalculation(item)) return onlyFinds(question) ? null : 'no_request';
  if (!asked || asked.symbols.size === 0) {
    const soft = asked?.soft ?? question.soft;
    return [...wanted.soft].some((term) => soft.has(term)) ? null : 'target';
  }
  // «أوجد قياس الزوايا المرقمة» is not asked by one angle when the answer states two.
  return item.answer.givens.every(
    ({ role }) => role === null || !ATOM.test(role) || asked.symbols.has(role),
  )
    ? null
    : 'target';
}

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  a.size === b.size && [...a].every((entry) => b.has(entry));

/** Whether one name is said to be two sorts of thing, or a line or a ray the item never says. */
function changesSort(question: Reading, item: ItemReading): boolean {
  const plain = (sort: string) => (sort === 'side' ? 'segment' : sort);
  return [...question.sorts].some(([name, sorts]) => {
    const printed = item.all.sorts.get(name);
    return [...sorts].some((sort) =>
      printed
        ? ![...printed].some((other) => plain(other) === plain(sort))
        : (sort === 'line' || sort === 'ray') && !holds(item.all.said, { term: sort }),
    );
  });
}

// ── Where each part stands ──────────────────────────────────────────────────────────

/**
 * The particles that say how two things stand to each other: «8 على 2» is not «8 في 2», and
 * «أخذ من علي» is not «أعطى إلى علي». They count wherever they stand.
 */
const PARTICLES: Terms = [
  ['on', /^[وف]?علي$|^on$/u],
  ['in', /^[وف]?(?:في|بموجب)$|^(?:in|at)$/u],
  ['from', /^[وف]?من$|^from$/u],
  ['to', /^[وف]?(?:الي|حتي)$|^(?:to|until)$/u],
  ['about', /^[وف]?عن$|^about$/u],
  ['with', /^[وف]?مع$|^with$/u],
  ['between', /^[وف]?بين$|^between$/u],
  ['at', /^[وف]?عند$/u],
  ['or', /^او$|^or$/u],
  ['either', /^ام$/u],
];
/** One part of what a text says, at its place. */
interface Step {
  /** Its piece in the text. */
  at: number;
  kind: 'word' | 'symbol' | 'given' | 'particle';
  key: string;
  said?: Said;
  /** The word as it is written, for its ending and its joined preposition. */
  text?: string;
  given?: Given;
  /** It stands in the request, not in what is told. */
  asked: boolean;
  /** «كم حلًا», «عدد الحلول»: what is counted is one after the first and many after the second. */
  counted?: boolean;
  /** «له», «منها»: whom the words before it are said of. */
  owners?: string[];
  /** «في كل مما يأتي»: the particle the values printed below take when they stand there. */
  slot?: boolean;
  /** «ما ميله؟»: the quantity of the one thing told before it. */
  ofIt?: boolean;
}
/** «قدره 100 ريال» after a thing is «100 ريال» before it. */
const AMOUNTS_TO = /^[وف]?(?:قدره|قدرها|مقداره|مقدارها)$/u;
/** The words notation says itself, so their place is the notation's. */
const NOTED = new Set(['value', 'measure', 'length', 'number', 'point', 'expression']);
/** The kinds of thing an expression right after them already is. */
const KIND_OF_GIVEN = new Set(['equation', 'inequality', 'function', 'set', 'line']);
const TELLS_AGAIN = /^[وف]?(?:اذا|حيث|علما|بحيث|عندما|لو|بفرض|بما|if|when|where|given|suppose)$/u;

/** The pronouns that say whose a thing is, alone or joined to it. */
const PRONOUN = /^[وف]?(?:ل|ب|من|في)(هما|ها|هم|ه)$/u;
const OWNER =
  /(?:(هما|ها|هم)|(?<=ت)(ه)|(?<!مساح|مساف|سرع|معادل|متباين|زاوي|دال|قيم|قسم|نقط|مجموع|فتر|قطع|عبار|قايم|ثاني|ثالث)(ه))$/u;
const ownerOf = (text: string) => OWNER.exec(text)?.slice(1).find(Boolean) ?? '';
/**
 * The words one entry of the lexicon holds that say different things. The entry tells what a
 * text speaks of. In its place a word is itself: «أطول» is not «أكبر», «عوامل» is not «حلّل».
 */
const SENSES: readonly RegExp[] = [
  /اكبر|كبري|great/u,
  /اطول|long/u,
  /اكثر/u,
  /اصغر|صغري/u,
  /اقصر|short/u,
  /اقل|less|least/u,
  /عوامل|factors$/u,
  /حلل|تحليل|factor$/u,
  /فرق|difference/u,
  /طرح/u,
  /اولي$/u,
  /اول$|first/u,
  /ثانيه$/u,
  /ثاني$|second/u,
  /ثالثه$/u,
  /ثالث$|third/u,
  /^[وف]?(?:ال)?مثل/u,
  /رسم|draw/u,
  /بياني|graph|plot/u,
  /زوايا|مستقيمات|مثلثات|اضلاع|مجموعات|فترات|دوال|حلول|معادلات|متباينات|جذور|اقطار|[a-z]{3}s$/u,
];
const senseOf = (text: string) => SENSES.findIndex((sense) => sense.test(text));

function stepsOf(pieces: readonly Piece[]): Step[] {
  const steps: Step[] = [];
  let asked = false;
  const slots: Step[] = [];
  const wordAt = (at: number) => {
    const piece = pieces[at];
    return piece?.kind === 'word' ? piece.text : '';
  };
  const popParticles = () => {
    while (steps.at(-1)?.kind === 'particle') steps.pop();
  };
  const lastTerm = () => {
    const said = steps.at(-1)?.said;
    return said && 'term' in said ? said.term : '';
  };
  pieces.forEach((piece, at) => {
    if (piece.kind === 'stop') {
      if (piece.hard) asked = false;
      return;
    }
    if (piece.kind === 'sort') return;
    if (piece.kind === 'reference') {
      steps.push({ kind: 'symbol', key: `#${piece.text}`, asked, at });
      return;
    }
    if (piece.kind === 'name' || piece.kind === 'variable') {
      steps.push({ kind: 'symbol', key: `@${piece.text}`, asked, at });
      return;
    }
    if (piece.kind === 'given') {
      const { role, value } = piece.given;
      const named = role === null ? '' : (SYMBOL_OF[role] ?? role).replace(/-[xy]$/u, '');
      // «ميله 4»: the word is the value's own name, and stands with it.
      const from = Math.max(0, steps.length - 5);
      const own = steps
        .slice(from)
        .findLastIndex(({ said }) => said && 'term' in said && said.term === named);
      if (own >= 0) {
        const axis = steps[from + own + 1]?.text?.startsWith('محور-') ? 2 : 1;
        steps.splice(from + own, axis);
      }
      const isStated = (role !== null && ATOM.test(role)) || RELATION.test(value);
      // «المستقيم y = 4x - 5» is the line itself. «معادلة المستقيم إذا كان m = 4» is not.
      const isKind = (isStated && !(role && SYMBOL_OF[role])) || /[A-Za-z]\(/u.test(value);
      const joins = (from: number) =>
        pieces
          .slice(from + 1, at)
          .every(
            ({ kind }, index) => kind === 'word' && !TELLS_AGAIN.test(wordAt(from + 1 + index)),
          );
      while (isKind && KIND_OF_GIVEN.has(lastTerm()) && joins(steps.at(-1)!.at)) steps.pop();
      const step: Step = { kind: 'given', key: '', given: piece.given, asked, at };
      const amounts = AMOUNTS_TO.test(wordAt(at - 1)) && steps.at(-1)?.kind === 'word';
      steps.splice(amounts ? steps.length - 1 : steps.length, 0, step);
      return;
    }
    const { text } = piece;
    if (TELLS_AGAIN.test(text) && wordAt(at - 1) !== 'ما') asked = false;
    if (FOLLOWS.test(text)) {
      steps.push({ kind: 'particle', key: 'then', asked, at });
      return;
    }
    if (NEGATES.test(text)) {
      steps.push({ kind: 'particle', key: 'not', asked, at });
      return;
    }
    const pronoun = PRONOUN.exec(text)?.[1];
    if (pronoun) {
      const last = steps.at(-1);
      if (last) last.owners = [...(last.owners ?? []), pronoun];
      return;
    }
    if (/^[وفلب]?(?:كل|كلا|كلتا)$/u.test(text) && !asked) {
      // «مع كل من سعد وخالد 10» is twenty. «كل مما يأتي» only points at what is printed.
      const next = pieces.slice(at + 1, at + 5).map((_, index) => wordAt(at + 1 + index));
      if (!next.some((word) => REFERS_ON.test(word)))
        steps.push({ kind: 'particle', key: 'each', asked, at });
      return;
    }
    const particle = termOf(text, PARTICLES);
    if (particle) {
      const before = wordAt(at - 1);
      // «كل من x وy», «بالإضافة إلى», «العمودي على»: the particle belongs to the word.
      const isPart =
        (particle === 'from' && NO_RANGE.test(before)) ||
        (particle === 'to' && NO_RANGE.test(before)) ||
        (particle === 'on' && lastTerm() === 'perpendicular');
      if (!isPart) steps.push({ kind: 'particle', key: particle, asked, at });
      return;
    }
    if (ASKS.test(text) && !ASKS_ASIDE.test(text)) asked = true;
    if (REFERS_ON.test(text)) {
      // «كلًا من الدوال الآتية»: the kind of thing printed below, which stands for itself.
      const from = slots.length;
      while (steps.at(-1)?.kind === 'particle') slots.push({ ...steps.pop()!, slot: true });
      // «قيمة الدالة في كل مما يأتي: f(6x)»: there the values are the function's own.
      const isKind = slots.length === from || lastTerm() === 'function';
      if (isKind && steps.at(-1)?.kind === 'word' && KIND_OF_GIVEN.has(lastTerm())) steps.pop();
      return;
    }
    const said = saidBy(text, pieces[at - 1]);
    if (!said) return;
    if (holds(LEFT_OUT, said)) {
      popParticles();
      return;
    }
    if ('term' in said) {
      const { term } = said;
      if (NOTED.has(term)) return;
      if (term.startsWith('number-')) {
        const given: Given = { value: term.slice(7), raw: '', role: null, unit: null, near: [] };
        steps.push({ kind: 'given', key: '', given, asked, at });
        return;
      }
      // «∠ABC زاوية قائمة»: the name says already what it is.
      if (term === 'angle' && steps.at(-1)?.kind === 'symbol') return;
      // «يمر مستقيم بـ» is «مستقيم يمر بـ».
      if (term === 'line' && lastTerm() === 'passes') {
        steps.splice(-1, 0, { kind: 'word', key: '', said, text, asked, at });
        return;
      }
    }
    steps.push({
      kind: 'word',
      key: '',
      said,
      text,
      asked,
      at,
      ofIt: 'term' in said && ITS.test(text),
      counted: lastTerm() === 'count',
    });
  });
  return [...steps, ...slots];
}

/** «ميله», «مساحته»: its slope, its area. «مساحة» only ends like one. */
const ITS = /(?:ها|ته)$|(?<!مساح|مساف|سرع|معادل|متباين|زاوي|دال|قيم|قسم|نقط|مجموع|فتر|قطع|عبار)ه$/u;
/** The preposition joined to a word that has its article: «للمعلم», «بالمعلم». */
const joinedTo = (text: string) =>
  /^[وف]?(?:([بك])ال|(ل)ل)(?=\p{L}{2})/u.exec(text)?.slice(1).find(Boolean) ?? '';
/**
 * The same word, whose it is and how many included. Only its case may differ («المعلمان» is
 * «المعلمين»): «كتبها» are not «كتبه», «سعدًا» is given where «سعد» gives, and «يرسم» is one.
 */
function sameWord(a: string, b: string): boolean {
  const cased = (word: string) => [
    word,
    ...(/(?<=\p{L}{3})(?:ان|ين)$/u.test(word) ? [`${word.slice(0, -2)}~2`] : []),
    ...(/(?<=\p{L}{3})(?:ون|ين)$/u.test(word) ? [`${word.slice(0, -2)}~3`] : []),
  ];
  const forms = (text: string) => {
    const root = text.replace(ARTICLE, '');
    return [root, ...(root === text ? [text.replace(/^[وف](?=\p{L}{2})/u, '')] : [])].flatMap(
      cased,
    );
  };
  const theirs = new Set(forms(b));
  return joinedTo(a) === joinedTo(b) && forms(a).some((form) => theirs.has(form));
}
function sameStep(a: Step, b: Step, rules: GivenRules): boolean {
  if (a.kind !== b.kind) return false;
  const [hers, his] = [a.owners?.join() ?? '', b.owners?.join() ?? ''];
  if (hers !== '' && his !== '' && hers !== his) return false;
  if (a.kind === 'given') return keyOf(a.given!, rules) === keyOf(b.given!, rules);
  if (a.kind !== 'word') return a.key === b.key;
  if ('term' in a.said! || 'term' in b.said!) {
    if (!holds([a.said!], b.said!)) return false;
    const sameSense = senseOf(a.text!) === senseOf(b.text!) || (a.counted && b.counted);
    if (!sameSense) return false;
    // «ما محيطه؟» of a square is not «ما محيطها؟» of a circle told beside it.
    const [mine, theirs] = [ownerOf(a.text!), ownerOf(b.text!)];
    return mine === '' || theirs === '' || mine === theirs;
  }
  return sameWord(a.text!, b.text!);
}

const isExpression = ({ value, unit }: Given) => unit === null && /[a-zα-ω]/u.test(value);
/**
 * Whether two texts say the same parts in the same order, as often. Values may change places
 * only inside one run of them, with nothing said between, and only where each names its own
 * quantity, where each is a whole equation, or where the task does not turn on their order.
 */
function inSameOrder(
  a: readonly Step[],
  b: readonly Step[],
  rules: GivenRules,
  anyOrder: (given: Given) => boolean,
): boolean {
  if (a.length !== b.length) return false;
  for (let at = 0; at < a.length; at += 1) {
    if (a[at]!.kind !== 'given' || b[at]!.kind !== 'given') {
      if (!sameStep(a[at]!, b[at]!, rules)) return false;
      continue;
    }
    let end = at;
    while (a[end]?.kind === 'given' && b[end]?.kind === 'given') end += 1;
    const [mine, theirs] = [a, b].map((steps) => steps.slice(at, end));
    const keys = (steps: readonly Step[]) => steps.map(({ given }) => keyOf(given!, rules));
    const [left, right] = [keys(mine!), keys(theirs!)];
    // One bare expression among whole equations is told from them wherever it stands.
    const bare = mine!.filter(
      ({ given }) => given!.role === null && !RELATION.test(given!.value) && !anyOrder(given!),
    );
    const moves = bare.length === 0 || (bare.length === 1 && isExpression(bare[0]!.given!));
    const isSame = moves
      ? left.sort().join('\n') === right.sort().join('\n')
      : left.every((key, index) => key === right[index]);
    if (!isSame) return false;
    at = end - 1;
  }
  return true;
}

/**
 * «حل المعادلة 2x + 3 = 11», «إذا كان 2x + 3 = 11، فما قيمة x؟», «ما قيمة x التي تحقق …»:
 * one linear equation in one letter, asked for that letter, and nothing else said. The three
 * are one task. A second equation, letter, value, name or word makes it another reading.
 */
function solvedLetterOf(reading: Reading): string | null {
  const [equation, ...rest] = reading.givens;
  if (!equation || rest.length > 0 || reading.names.size + reading.allReferences.size > 0)
    return null;
  const whole = `${equation.role ?? ''}=${equation.value}`;
  const letters = new Set(whole.match(/[a-zα-ω]/gu) ?? []);
  const [letter] = letters;
  const isLinear = letters.size === 1 && !/[\^|√<>≤≥≠(]|\/[^+\-=]*[a-zα-ω]/u.test(whole);
  if (!isLinear || !letter || equation.unit !== null) return null;
  // «x = 4» gives the letter, it is no equation to solve.
  if (equation.role === letter && !/[a-zα-ω]/u.test(equation.value)) return null;
  if ([...reading.variables].some((name) => name !== letter)) return null;
  if (reading.denied.length + reading.alternatives.size + reading.led.size > 0) return null;
  // The equation and the letter once each, and no particle, sign or other word between them.
  const beside = reading.steps.filter(({ kind, said, slot }) => kind !== 'given' && !said && !slot);
  if (beside.length > 1 || beside.some(({ key }) => key !== `@${letter}`)) return null;
  const allowed: Said[] = [
    ...['solve', 'equation', 'value'].map((term) => ({ term })),
    { stems: stemsOf('تحقق') },
  ];
  if (!reading.said.every((said) => holds(allowed, said))) return null;
  const ask = mergeAsks(reading.asks);
  const isSolved = reading.said.some((said) => 'term' in said && said.term === 'solve');
  const isAsked = ask !== null && ask.symbols.size === 1 && ask.symbols.has(letter);
  return isSolved || isAsked ? `${letter}|${equation.role ?? ''}|${equation.value}` : null;
}

const REQUEST = '(?<!\\p{L})[وف]?(?:اوجد|احسب|جد|ما|كم)';
const SENTENCE_END = '(?=\\s*(?:[?.,;:]|$|(?<!\\p{L})(?:اذا|علما)(?!\\p{L})))';
const AMOUNT = '\\d+(?:\\.\\d+)?';
/** What is left of a text once each of its parts is taken out. Null unless each is there once. */
function takeOut(text: string, parts: readonly RegExp[]) {
  const found: RegExpMatchArray[] = [];
  let left = text;
  for (const part of parts) {
    const all = [...left.matchAll(part)];
    if (all.length !== 1) return null;
    found.push(all[0]!);
    left = left.replace(all[0]![0], ' | ');
  }
  return { found, left };
}
const wordsLeft = (left: string) => left.match(/[\p{L}\p{N}%°]+|[^\s|.,;:?]/gu) ?? [];

/**
 * «قياسا زاويتين في مثلث هما 81° و49°. ما قياس الزاوية الثالثة؟»: two angles of one triangle by
 * their measures, and the third asked for. The two stand alike, so neither their order nor the
 * order of the sentences changes it. Any other word makes it another reading.
 */
const THIRD_ANGLE = [
  new RegExp(
    `${REQUEST}\\s+(?:هو\\s+)?قياس\\s+(?:ال)?زاويه\\s+(?:ال)?ثالثه(\\s+(?:في|من)\\s+(?:هذا\\s+)?(?:ال)?مثلث)?${SENTENCE_END}`,
    'gu',
  ),
  new RegExp(`(?<![\\d.,/-])(${AMOUNT})\\s*°\\s*(?:و|,)\\s*(${AMOUNT})\\s*°`, 'gu'),
  // The two angles, and their measures, each named once.
  /(?<!\p{L})(?:ال)?زاويت[اي]ن(?!\p{L})/gu,
  /(?<!\p{L})قياسا(?:هما)?(?!\p{L})/gu,
];
const TOLD_OF_TRIANGLE =
  /^(?:في|فيه|من|(?:ال)?مثلث|هما|(?:ال)?اخري[اي]ن|اذا|كان|علما|بان|كما|ياتي|يلي)$/u;
function thirdAngleOf(folded: string): string | null {
  const parts = takeOut(folded, THIRD_ANGLE);
  if (!parts) return null;
  const words = wordsLeft(parts.left);
  const [asked, values] = parts.found;
  const triangles = words.filter((word) => /مثلث$/u.test(word)).length;
  if (!words.every((word) => TOLD_OF_TRIANGLE.test(word)) || triangles > 1) return null;
  if (triangles === 0 && !asked![1]) return null;
  const measures = [Number(values![1]), Number(values![2])].sort((a, b) => a - b);
  return measures[0]! > 0 && measures[0]! + measures[1]! < 180 ? `third|${measures}` : null;
}

/**
 * «سعر قميص 120 ريالًا، وعليه خصم 40%. ما سعر البيع؟»: the price of one thing before one
 * discount, and what it is sold for. A price told «بعد خصم» is the one before it only where it
 * is said to be the first («سعره الأصلي»). A second change or any other word makes it another.
 */
const THING =
  '(?!(?:ال)?(?:بيع|شراء|بعد|قبل|خصم|تخفيض|اصلي)(?!\\p{L}))((?:ال)?\\p{L}{3,})(?!\\p{L})';
const SOLD = [
  new RegExp(
    `${REQUEST}\\s+(?:(?:هو|س?يصبح|س?يكون|يبلغ)\\s+)?سعر(?:\\s+(?:البيع|بيعه|بيعها|بيع\\s+${THING})|(?:ه|ها|\\s+${THING})\\s+بعد\\s+(?:هذا\\s+)?ال(?:خصم|تخفيض))(?!\\p{L})`,
    'gu',
  ),
  new RegExp(
    `(?<!\\p{L})سعر(?:ه|ها|\\s+${THING})(\\s+الاصلي)?\\s+(?:هو\\s+)?(${AMOUNT})\\s+(\\p{L}+)`,
    'gu',
  ),
  new RegExp(`(?<!\\p{L})(?:و?علي(?:ه|ها)|(بعد))\\s+(?:خصم|تخفيض)\\s+(${AMOUNT})\\s*%`, 'gu'),
];
const MONEY = new Set(['ريال', 'دولار', 'دينار', 'درهم', 'جنيه']);
function soldForOf(folded: string): string | null {
  const parts = takeOut(folded, SOLD);
  if (!parts || !wordsLeft(parts.left).every((word) => /^(?:و|اذا|كان)$/u.test(word))) return null;
  const [asked, price, off] = parts.found;
  const things = new Set(
    [asked![1], asked![2], price![1]].flatMap((thing) => thing?.replace(/^ال/u, '') ?? []),
  );
  const unit = unitName(price![4]);
  if (things.size !== 1 || !unit || !MONEY.has(unit)) return null;
  if ((off![1] && !price![2]) || Number(off![2]) >= 100) return null;
  return `sold|${[...things]}|${Number(price![3])}|${unit}|${Number(off![2])}`;
}

/** A task that a few facts and one request tell whole, whatever order they are told in. */
function wholeTaskOf(reading: Reading): string | null {
  const solved = solvedLetterOf(reading);
  if (solved !== null) return solved;
  const folded = plainMath(reading.text).replace(QUESTION_LABEL, '');
  return thirdAngleOf(folded) ?? soldForOf(folded);
}

/**
 * Facts that stand on their own, each with the names it is about: «m∠1 = 40°», «∠1 و∠2
 * متكاملتان». Told in another order they are the same facts. Null when anything told is not
 * one: an event, a choice, or a thing told by a word.
 */
function factsIn(steps: readonly Step[], rules: GivenRules): string[] | null {
  const facts: string[] = [];
  let names: string[] = [];
  for (const { kind, key, said, given } of steps) {
    if (kind === 'symbol') names.push(key);
    else if (kind === 'given' && names.length === 0 && given!.role?.startsWith('∠'))
      facts.push(keyOf(given!, rules));
    else if (
      kind === 'word' &&
      said &&
      'term' in said &&
      OF_TWO.has(said.term) &&
      names.length === 2
    ) {
      facts.push(`${said.term}(${names.sort().join('|')})`);
      names = [];
    } else return null;
  }
  return names.length === 0 && facts.length > 1 ? facts.sort() : null;
}
/** The relations of two things that hold whichever is named first. */
const OF_TWO = new Set([
  'parallel',
  'perpendicular',
  'congruent',
  'similar',
  'complementary',
  'supplementary',
  'vertical',
  'adjacent',
]);

/** Whether the request is one block at an end of its text, so that it can stand at the other. */
function isAtAnEnd(steps: readonly Step[]): boolean {
  const first = steps.findIndex(({ asked }) => asked);
  if (first < 0) return false;
  const last = steps.findLastIndex(({ asked }) => asked);
  return (
    steps.slice(first, last + 1).every(({ asked }) => asked) &&
    (first === 0 || last === steps.length - 1)
  );
}

/**
 * Whether the question says what the item says, each part in its place and as often as the
 * item does. Beside the same order, three are proved to be the same: the whole request before
 * or after what is told, the quantity of the one thing told asked for after it («مستقيم …. ما
 * ميله؟»), and the bare values of an item set into the words of its instruction.
 */
function saysInPlace(question: Reading, item: ItemReading): 'same' | 'ofOne' | null {
  const rules = rulesOf(item);
  const wanted = mergeAsks(item.all.asks)?.terms ?? new Set<string>();
  const anyOrder = (given: Given) => movesFreely(given, item, wanted);
  const same = (a: readonly Step[], b: readonly Step[]) => inSameOrder(a, b, rules, anyOrder);
  // An angle only the item's own caption names stands beside the question and moves nothing.
  const isShown = ({ kind, key }: Step) =>
    kind === 'symbol' && item.shownNames.has(key.slice(1)) && !item.all.names.has(key.slice(1));
  const inText = (steps: readonly Step[]) => steps.filter(({ slot }) => !slot);
  const mine = inText(item.all.steps);
  const theirs = inText(question.steps).filter((step) => !isShown(step));
  if (same(mine, theirs)) return 'same';

  const told = (steps: readonly Step[]) => steps.filter(({ asked }) => !asked);
  const asked = (steps: readonly Step[]) => steps.filter((step) => step.asked);
  if (isAtAnEnd(mine) && isAtAnEnd(theirs)) {
    const [facts, others] = [mine, theirs].map((steps) => factsIn(told(steps), rules));
    const sameFacts = facts && others && facts.join('\n') === others.join('\n');
    if (sameFacts && same(asked(mine), asked(theirs))) return 'same';
    if (same(told(mine), told(theirs)) && same(asked(mine), asked(theirs))) return 'same';
  }
  // «فأوجد m∠3 و m∠4», «فما قياس كل منهما؟»
  const back = mergeAsks(question.asks)?.refersBack === true && asked(theirs).length === 0;
  if (back && asked(mine).length > 1 && asked(mine).every(({ kind }) => kind === 'symbol'))
    if (same(told(mine), told(theirs))) return 'same';

  // «أوجد ميل المستقيم المار بـ …», «مستقيم يمر بـ …. ما ميله؟»
  const [head, thing, ...rest] = mine;
  const last = theirs.at(-1);
  const isThing = (step: Step | undefined) =>
    step?.kind === 'word' && !holds([{ term: 'passes' }], step.said!);
  if (
    head?.kind === 'word' &&
    'term' in head.said! &&
    head.asked &&
    isThing(thing) &&
    !rest.some(isThing) &&
    last?.ofIt &&
    asked(theirs).length === 1 &&
    sameStep(head, last, rules)
  )
    if (same([thing!, ...rest], theirs.slice(0, -1))) return 'ofOne';

  // An item of bare notation under a shared instruction: its values stand where they are named.
  const own = inText(item.own.steps);
  const shared = mine.slice(0, mine.length - own.length);
  if (own.length > 0 && own.every(({ kind }) => kind === 'given') && shared.length > 0) {
    const named = new Set(own.map(({ given }) => roleOf(given!, rules)));
    const words = shared.filter(
      ({ said, text }) =>
        !(said && 'term' in said && named.has(said.term)) && !text?.startsWith('محور-'),
    );
    if (shared.every(({ kind }) => kind !== 'given')) {
      const isValue = ({ kind }: Step) => kind === 'given';
      const slots = new Set(item.all.steps.flatMap(({ slot, key }) => (slot ? [key] : [])));
      const isTheirs = (step: Step, at: number) =>
        !isValue(step) &&
        !(step.kind === 'particle' && slots.has(step.key) && at + 1 === theirs.findIndex(isValue));
      const isSame = same(words, theirs.filter(isTheirs)) && same(own, theirs.filter(isValue));
      return isSame ? 'same' : null;
    }
  }
  return null;
}

/** What the question changes against the item, or null when it asks exactly that item. */
function differenceOf(
  question: Reading,
  item: ItemReading,
): Difference | { reason: Difference; detail: string } | null {
  const { own, all } = item;
  const { linear } = rulesOf(item);
  const whole = wholeTaskOf(question);
  if (whole !== null && whole === wholeTaskOf(all)) return null;
  const given = givenDifference(question, item);
  let place: ReturnType<typeof saysInPlace> = null;
  if (given && given !== 'not_printed') return given;
  if ([...all.names].some((name) => !question.names.has(name))) return 'name';
  if ([...own.references].some((entry) => !question.allReferences.has(entry))) return 'reference';
  if ([...question.allReferences].some((entry) => !all.allReferences.has(entry)))
    return 'reference';
  if (!sameNegationCount(question.text, own.text) && !sameNegationCount(question.text, all.text))
    return 'negation';
  if (question.form && all.form !== question.form) return 'form';
  if (changesSort(question, item)) return 'sort';

  const words = wordDifference(question, item);
  if (words?.reason === 'term') return words;
  const symbol = (name: string) => linear && SYMBOL_OF[name] !== undefined;
  const variables = (from: Reading, to: Reading) =>
    [...from.variables].some((name) => !to.variables.has(name) && !symbol(name));
  if (variables(all, question)) return 'variable';
  if (!given && variables(question, all)) return 'variable';
  if (!given && !words) {
    if (!sameSet(question.relations, all.relations)) return 'relation';
    if (!sameSet(question.alternatives, all.alternatives)) return 'alternative';
    if (!sameSet(question.led, all.led)) return 'range';
    if (!sameSaid(question.denied, all.denied)) return 'negation';
    place = saysInPlace(question, item);
    if (!place) return 'order';
  }

  const target = targetDifference(question, item, place === 'ofOne');
  if (target && target !== 'no_request') return target;
  // From here on nothing contradicts the item, and any of these leaves it unproved.
  if ([...question.names].some((name) => !all.names.has(name) && !item.shownNames.has(name)))
    return 'name_not_printed';
  if (given ?? words ?? target) return given ?? words ?? target;

  // What proves it is this item: its own givens, names or theorem, else its own words.
  return own.givens.length + own.names.size + own.variables.size + own.references.size > 0 ||
    own.owed.length > 1
    ? null
    : 'words';
}

function asks(question: Reading, item: ItemReading): IdentityReading {
  const found = differenceOf(question, item);
  if (found === null) return { verdict: 'bound' };
  const { reason, ...rest } = typeof found === 'string' ? { reason: found } : found;
  return { verdict: PROVES_NOTHING.has(reason) ? 'unproven' : 'other', reason, ...rest };
}

/**
 * An answer in notation alone as what it states, its parts in any order: «y = 9 + 4x» is
 * «y = 4x + 9». Null for one that says anything in words, where the order counts.
 */
function statementOf(text: string): string | null {
  const reading = read(text);
  const givens = givensOf(reading, { linear: false, asWritten: false }).map(({ key }) => key);
  return givens.length > 0 && reading.said.length === 0
    ? JSON.stringify([givens.sort(), [...reading.names].sort()])
    : null;
}

/**
 * The item among the others its unit prints: a text that also asks one of them proves neither.
 * The others are read only for a question that asks this one.
 */
function asksAmong(
  stem: string,
  options: readonly { label: string; correct: boolean }[],
  item: ItemReading,
  readOthers: () => ItemReading[],
): IdentityReading {
  const question = read(stem);
  const reading = asks(question, item);
  if (reading.verdict !== 'bound') return reading;
  const others = readOthers();
  // One option that carries another item's own givens asks that item beside this one.
  const ownValues = new Set([...item.all.givens, ...item.answer.givens].map(({ value }) => value));
  for (const { label } of options) {
    const values = new Set(read(label).givens.map(({ value }) => value));
    const isOther = others.some(({ own }) => {
      const givens = own.givens.map(({ value }) => value);
      return (
        givens.length > 1 &&
        givens.every((value) => values.has(value)) &&
        !givens.every((value) => ownValues.has(value))
      );
    });
    if (isOther) return { verdict: 'other', reason: 'option_of_another_item' };
  }
  return others.some((other) => asks(question, other).verdict === 'bound')
    ? { verdict: 'unproven', reason: 'asks_another_item_too' }
    : reading;
}

/**
 * A text without the line breaks a writer or a screen put in to fit a line. A break the book
 * prints itself, between the same two words, stays.
 */
function withoutWraps(stem: string, printed: string): string {
  const BREAK = /(\S*)[^\S\n]*\n[^\S\n]*(?=(\S*))/gu;
  const own = new Set(
    [...printed.matchAll(BREAK)].map(([, before, after]) => `${before}|${after}`),
  );
  return stem.replace(BREAK, (all, before: string, after: string) =>
    after === '' || own.has(`${before}|${after}`) ? all : `${before} `,
  );
}
/** The better of the readings of one text: as it stands, and without its wrapped lines. */
function inEitherLayout(
  stem: string,
  printed: string,
  read: (stem: string) => IdentityReading,
): IdentityReading {
  const reading = read(stem);
  if (reading.verdict === 'bound') return reading;
  for (const joined of new Set([withoutWraps(stem, printed), withoutWraps(stem, '')])) {
    const unwrapped = joined === stem ? reading : read(joined);
    if (unwrapped.verdict === 'bound') return unwrapped;
  }
  return reading;
}

/**
 * How `stem` reads against the item whose own printed words are `ownText`, among the other
 * items'. `instruction` is the request the items share.
 */
export function explainItem(
  stem: string,
  ownText: string,
  otherTexts: readonly string[],
  instruction = '',
): IdentityReading {
  const reading = (own: string) => readItem({ own, text: `${instruction}\n${own}`.trim() });
  return inEitherLayout(stem, `${instruction}\n${ownText}`, (written) =>
    asksAmong(written, [], reading(ownText), () => otherTexts.map(reading)),
  );
}
export const askedItem = (...args: Parameters<typeof explainItem>): IdentityVerdict =>
  explainItem(...args).verdict;

// ── Word for word ───────────────────────────────────────────────────────────────────

/** Where the key of a fact stands: a word no text prints. */
const KEY = 'ظظظ';
/** A comma or a colon beside a word. It ends a part of a sentence and says nothing itself. */
const PAUSE = '،';
const isArabic = (mark: string | undefined) => /^[\u0621-\u064A]/u.test(mark ?? '');
const isWritten = (mark: string | undefined) => isArabic(mark) && !mark!.startsWith('وحده-');
const isNumber = (mark: string | undefined) => /^\d/u.test(mark ?? '');

/**
 * A folded text as it is printed: each word, number, letter, sign and unit, in its place. What
 * the reader above drops or puts together stays here, so two texts are the same only when they
 * say the same words, as often and in the same order. A comma between two values is kept.
 */
function marksOf(folded: string): string[] {
  const tokens = tokensOf(folded);
  const marks: string[] = [];
  tokens.forEach(({ text, type }, at) => {
    if (type === 'line' || (type === 'symbol' && SILENT_SYMBOL.test(text))) return;
    if (type === 'symbol' && /^[.?!⋯]$/u.test(text)) return;
    const [beforeIt, afterIt] = [tokens[at - 1], tokens[at + 1]];
    const isUnit =
      beforeIt?.type === 'number' &&
      (text === '°' || type === 'word' || (type === 'letters' && LATIN_UNITS.has(text)));
    const unit = isUnit ? (text === '°' ? '°' : unitName(text)) : undefined;
    // «و الزاوية» is «والزاوية». Between two values the letter alone is their comma.
    if (text === 'و' && isArabic(afterIt?.text) && afterIt?.text !== KEY) return;
    const joined = beforeIt?.text === 'و' && isArabic(text) && text !== KEY ? 'و' : '';
    if (unit) marks.push(`${joined}وحده-${unit}`);
    else marks.push(/^[,;:]$/u.test(text) || text === 'و' ? PAUSE : `${joined}${text}`);
  });
  return marks.flatMap((mark, at) => {
    if (mark !== PAUSE) return [mark];
    const isBeside = (other: string | undefined) =>
      other === undefined || other === PAUSE || (isWritten(other) && other !== KEY);
    return isBeside(marks[at - 1]) || isBeside(marks[at + 1]) ? [PAUSE] : [','];
  });
}
const withoutPauses = (marks: readonly string[]) => marks.filter((mark) => mark !== PAUSE);

/** The same word: only its case may differ, «الزاويتان» after «بين» is «الزاويتين». */
function sameMark(a: string, b: string): boolean {
  if (a === b) return true;
  const ending = /(?<=\p{L}{2})(?:ان|ون|ين)$/u;
  if (!isWritten(a) || !isWritten(b) || !ending.test(a) || !ending.test(b)) return false;
  return a.slice(0, -2) === b.slice(0, -2) && (a.endsWith('ين') || b.endsWith('ين'));
}
const sameMarks = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((mark, at) => sameMark(mark, b[at]!));
/** Where `part` stands in `all`, word for word. */
const placesOf = (part: readonly string[], all: readonly string[]) =>
  part.length === 0
    ? []
    : all.flatMap((_, at) => (sameMarks(part, all.slice(at, at + part.length)) ? [at] : []));

/** What a text prints, to tell another form of a word from another word. */
interface Wording {
  /** Each word of the text without its article, whatever its case. */
  forms: ReadonlySet<string>;
  /** A statement on all such things: two of them are any of them. */
  isGeneral: boolean;
}
/** «بالزاويتين» as what is joined to the word, and the word. */
function bareOf(mark: string): { joined: string; word: string } {
  const [, joined = '', word = mark] = /^(و?(?:بال|كال|ال|لل))(?=\p{L}{2})(.+)$/u.exec(mark) ?? [];
  return { joined: joined.replace(/ال$/u, '').replace(/لل$/u, 'ل'), word };
}
const inAnyCase = (word: string) => word.replace(/(?<=\p{L}{3})(?:ان|ون|ين)$/u, '~');
/** A reading that depends on its text alone, kept for the next question on it. */
function remembered<T>(read: (text: string) => T): (text: string) => T {
  const kept = new Map<string, T>();
  return (text) => {
    if (kept.has(text)) return kept.get(text)!;
    if (kept.size >= 60) kept.clear();
    const own = read(text);
    kept.set(text, own);
    return own;
  };
}
const wordingOf = (text: string, isGeneral: boolean): Wording => ({
  forms: new Set(
    marksOf(plainMath(text)).flatMap((mark) =>
      isWritten(mark) ? [inAnyCase(bareOf(mark).word)] : [],
    ),
  ),
  isGeneral,
});
/** One, two or many: «ين» can say either of the last two. */
function numbersOf(word: string): ReadonlySet<'one' | 'two' | 'many'> {
  if (/^(?:قياسي|ميلي|ضلعي|زاويتي|طولي|نصفا)$/u.test(word)) return new Set(['two']);
  if (/(?<=\p{L}{3})ان$/u.test(word)) return new Set(['two']);
  if (/(?<=\p{L}{3})ين$/u.test(word)) return new Set(['two', 'many']);
  const isPlural =
    /(?<=\p{L}{3})(?:ون|ات)$|^(?:زوايا|اضلاع|نقاط|نقط|دوال|اعداد|قيم|حلول|جذور|رووس|عناصر)$/u;
  return new Set([isPlural.test(word) ? 'many' : 'one']);
}
/** Words that name a thing: one of it is not two. Any other word only agrees with its thing. */
const isThing = (word: string) => {
  const term = termOf(word, LEXICON);
  if (!term) return /^(?:مره|مرت|درج|خطو|وحد|رقم|عنصر|عناصر|راس|رووس|مضلع)/u.test(word);
  return !SHOWN_BY_FIGURE.has(term) && !['greater', 'less', 'first', 'second'].includes(term);
};
/**
 * The same word in another form: with or without its article, of a man or of a woman where a
 * verb agrees, and in a general statement of two or of many. An unlisted form the text prints
 * itself is another thing there: «المعلمات» beside «المعلمين».
 */
function sameInForm(asked: string, printed: string, wording: Wording): boolean {
  if (sameMark(asked, printed)) return true;
  if (!isWritten(asked) || !isWritten(printed)) return false;
  // «لها الميل نفسه» of all of them is «لهما الميل نفسه» of two.
  const [of, whose] = [asked, printed].map((mark) => /^(ل|ب|من|في)(?:ها|هما|هم)$/u.exec(mark)?.[1]);
  if (of !== undefined && of === whose) return wording.isGeneral;
  const [mine, theirs] = [bareOf(asked), bareOf(printed)];
  if (mine.joined !== theirs.joined) return false;
  if (sameMark(mine.word, theirs.word)) return true;
  const [term, other] = [mine.word, theirs.word].map((word) => termOf(word, LEXICON));
  const senses = [mine.word, theirs.word].map((word) => {
    const sense = senseOf(word);
    return sense === SENSES.length - 1 ? -1 : sense;
  });
  const isTerm = term !== undefined && term === other && senses[0] === senses[1];
  if (!isTerm && wording.forms.has(inAnyCase(mine.word))) return false;
  const base = (word: string) =>
    word
      .replace(/(?<=\p{L}{3})(?:هما|ها|هم)$/u, '~')
      .replace(/(?<=\p{L}{3})(?:تان|تين|ان|ين|ون|ات|ه)$/u, '');
  const verb = (word: string) => /^[يت](\p{L}{3,})$/u.exec(word)?.[1];
  const isBase =
    base(mine.word) === base(theirs.word) ||
    (verb(mine.word) !== undefined && verb(mine.word) === verb(theirs.word));
  if (!isTerm && !isBase) return false;
  const [own, its] = [numbersOf(mine.word), numbersOf(theirs.word)];
  const isAlike = [...own].some((number) => its.has(number));
  if (isAlike || !wording.isGeneral) return isAlike;
  const isSeveral = !own.has('one') && !its.has('one');
  const agrees = !isThing(mine.word) && !isThing(theirs.word);
  return isSeveral || (agrees && /ه$/u.test(own.has('one') ? mine.word : theirs.word));
}
/** Two texts word for word, each word in any form that leaves it the same word. */
const alike = (asked: readonly string[], printed: readonly string[], wording: Wording) =>
  asked.length === printed.length &&
  asked.every((mark, at) => sameInForm(mark, printed[at]!, wording));

/** What a passage supposes for all that comes after it: «ليكن المثلث قائمًا». */
const SUPPOSES =
  /(?<!\p{L})(?:[وف]?ل[يت]كن|[وف]?(?:ل)?(?:نفرض|نفترض|افترض|اعتبر)|[وف]?بفرض)(?!\p{L})/u;
/** A sentence that says when the one before it holds. */
const LIMITS_IT =
  /^\s*(?:[وف]?(?:ذلك|هذا|(?:ال|ب)?شرط)(?!\p{L})|(?:الا|ما\s+لم|اذا|عندما|فقط)(?!\p{L}))/u;
/** «هذه», «تلك»: something named outside the sentence. */
const POINTS_BACK = /^[وفبلك]?(?:هذا|هذه|هذان|هذين|هاتان|هاتين|هولاء|تلك|ذلك|حيث)$/u;
/** A word with a pronoun joined to it, before its endings are folded: «قاعدته», not «قاعدة». */
const ownersIn = (text: string) =>
  new Set(
    [...text.replace(/[\u064B-\u0652\u0640]/gu, '').matchAll(/[\u0621-\u064A]{4,}/gu)]
      .map(([word]) => word)
      .filter((word) => /(?:ه|ها|هما|هم|هن)$/u.test(word) && !/^[وف]?[بكل]?ال/u.test(word))
      .map((word) => plainMath(word).trim()),
  );

/**
 * Whether a statement can be read alone: nothing before it is supposed, nothing after it limits
 * it, and each thing it speaks of is named in it. `owners` are its words with a pronoun.
 */
function standsAlone(marks: readonly string[], owners: ReadonlySet<string>): boolean {
  // «في هذا المثال» says itself where it holds.
  const isBack = (mark: string, at: number) =>
    POINTS_BACK.test(mark) && !/^ال(?:مثال|درس)$/u.test(marks[at + 1] ?? '');
  if (marks.some(isBack)) return false;
  const leans = marks.findIndex(
    (mark) =>
      owners.has(mark) ||
      /^[وف]?(?:له|لها|لهما|فيه|فيها|فيهما|منه|منها|به|بها|هو|هي|هما)$/u.test(mark),
  );
  if (leans < 0) return true;
  return marks
    .slice(0, leans)
    .some((mark) => mark === KEY || HAS_ARTICLE.test(mark) || /^(?:كل|∠|[A-Z]+)$/u.test(mark));
}

// ── What is certainly something else ────────────────────────────────────────────────

/** Words that only put a question. That a text does not print them says nothing. */
const FRAME =
  /^[وفبل]?(?:ال)?(?:ما|ماذا|اي|ايه|متي|كم|كيف|هل|مما|ياتي|يلي|اتيه|تاليه|ات|تنص|تمثل(?:ها|ه)?|يمثل|تصف|يصف|تعني|يعني|يسمي|تسمي|تبرر|يميز|نستنتج|ينتج|نعرف|عباره|عبارات|جمله|صحيح|صحيحه|نوع|نوعهما|شرط|كافي|لازم|يجعل|مصطلح|اسم|خاصيه|طريقه|وفق|بحسب|حسب|رمز|رمزه|رمزها|علاقه|اذا|كان|كانت|كانا|كانتا|يكون|تكون|فان|فانهما|انه|انها|ان|هو|هي|التي|الذي|كل|جميع|منهما|عند|قيمه|عدد|مقدار|يساوي|تساوي|يبلغ|تبلغ|درجه)$/u;
/** Words of which one cannot stand for another. */
const OPPOSITES: readonly (readonly RegExp[])[] = [
  [/^موجب/u, /^سالب/u],
  [/^راسي/u, /^افقي/u],
  [/^(?:داخل|ضمن)/u, /^خارج/u],
  [/^مجال/u, /^مد(?:ي|اه)/u],
  [/^حقيقي/u, /^صحيح(?!ه$)/u, /^طبيعي/u, /^نسبي/u, /^كلي(?!ا$)/u],
  [/^زوجي/u, /^فردي/u],
  [/^(?:اكبر|اكثر|اعلي|اطول)$/u, /^(?:اصغر|اقل|ادني|اقصر)$/u],
  [/^اول(?!ي)/u, /^(?:اخر|ثاني)/u],
  [/^(?:مجموع|جمع)/u, /^(?:فرق|طرح)/u, /^ضرب/u, /^قسمه/u],
  [/^قبل$/u, /^بعد$/u],
  [/^(?:بدا|بدات|يبدا)$/u, /^(?:انهي|انهت|انتهي|انتهت|ينتهي)$/u],
  [/^حاد/u, /^منفرج/u, /^قايم/u],
  [/^متوازي|^[يت]وازي/u, /^متعامد|^[يت]عامد|^عمودي/u],
  [/^متتام/u, /^متكامل/u],
  [/^(?:متطابق|[يت]تطابق|تطابق)/u, /^(?:متشابه|[يت]تشابه|تشابه)/u],
  [/^<$/u, /^>$/u, /^=$/u, /^≤$/u, /^≥$/u, /^≅$/u, /^∼$/u],
  [/^\+$/u, /^-$/u, /^×$/u, /^\/$/u],
];
const numberSaid = (mark: string) =>
  isNumber(mark)
    ? mark
    : (NUMBER_WORDS.find(([form]) => form.test(bareOf(mark).word))?.[1] ?? null);
/** Whether two words or signs cannot both be right in one place of one sentence. */
function isOpposite(a: string, b: string): boolean {
  const [one, two] = [numberSaid(a), numberSaid(b)];
  if (one !== null && two !== null) return one !== two;
  const [mine, theirs] = [a, b].map((mark) => {
    const { word } = bareOf(mark);
    return OPPOSITES.flatMap((group, at) =>
      group.flatMap((form, side) => (form.test(word) ? [{ at, side }] : [])),
    );
  });
  return mine!.some(({ at, side }) =>
    theirs!.some((other) => other.at === at && other.side !== side),
  );
}

/**
 * How a question that otherwise repeats a printed sentence turns it round: it denies what the
 * sentence says, or puts an opposite in the place of a word of it. Null when it repeats too
 * little to tell, or differs in any other way: that proves nothing against it.
 */
function turnedFrom(
  asked: readonly string[],
  printed: readonly string[],
  wording: Wording,
): { turned: string } | { turned: null; isWhole: boolean } | null {
  const content = (marks: readonly string[]) =>
    marks.filter((mark) => mark !== ',' && !isParticle(mark) && !/^[()]$/u.test(mark));
  const isSame = (a: string, b: string) => a === b || sameInForm(a, b, wording);
  const [mine, theirs] = [content(asked), content(printed)];
  const left = theirs.filter((mark) => !NEGATES.test(mark));
  const extra: string[] = [];
  let matched = 0;
  for (const mark of mine.filter((word) => !NEGATES.test(word))) {
    const at = left.findIndex((other) => isSame(mark, other));
    if (at >= 0) {
      left.splice(at, 1);
      matched += 1;
    } else if (!theirs.some((other) => isSame(mark, other)) && !FRAME.test(mark)) extra.push(mark);
    else if (/^[<>=≤≥≅∼+×/-]$|^\d/u.test(mark)) extra.push(mark);
  }
  if (matched < 3 || left.length > Math.max(2, matched * 0.6)) return null;
  /** What each «لا» stands before. */
  const denied = (marks: readonly string[]) =>
    marks.flatMap((mark, at) => (NEGATES.test(mark) ? [marks[at + 1] ?? ''] : []));
  const [says, prints] = [denied(mine), denied(theirs)];
  const isKnown = (word: string, marks: readonly string[]) =>
    marks.some((other) => isSame(word, other) || isSame(other, word));
  if (extra.length === 0 && says.length !== prints.length) {
    const more = says.length > prints.length ? says : prints;
    const others = says.length > prints.length ? theirs : mine;
    if (more.every((word) => isKnown(word, others))) return { turned: 'negation' };
    return null;
  }
  if (extra.length === 0) return { turned: null, isWhole: left.length === 0 };
  const isTurned =
    extra.length <= 2 &&
    says.length === prints.length &&
    extra.every((mark) => left.some((other) => isOpposite(mark, other)));
  return isTurned ? { turned: extra.join(' ') } : null;
}

/** The numbers of a text, whatever they belong to. */
const numbersIn = (text: string) => marksOf(plainMath(text)).filter(isNumber);
/** Things and relations a question can only be about where its text speaks of them. */
const SUBJECTS = new Set([
  ...['line', 'angle', 'triangle', 'segment', 'side', 'ray', 'function', 'area', 'perimeter'],
  ...['volume', 'radius', 'diameter', 'median', 'mode', 'mean', 'probability', 'slope'],
  ...['parallel', 'perpendicular', 'similar', 'complementary', 'supplementary'],
]);
/** A text that speaks of the first speaks of the second: a slope is a line's. */
const TOLD_BY: Readonly<Record<string, readonly string[]>> = {
  line: ['slope', 'intercept'],
  angle: ['complementary', 'supplementary'],
};
/**
 * What a stem speaks of that its text never prints: a thing, or all of it. A number alone is
 * not certain, since a writer may put an example of their own.
 */
function foreignIn(
  stem: string,
  text: string,
): { verdict: IdentityVerdict; reason: string; detail: string } | null {
  const [asked, printed] = [stem, text].map((each) => withoutPauses(marksOf(plainMath(each))));
  const numbers = new Set(numbersIn(text));
  const number = asked!.find((mark) => isNumber(mark) && !numbers.has(mark));
  // «قياسها 90 سم»: the text's own number, said to be of another kind.
  const unit = asked!.find((mark) => mark.startsWith('وحده-') && !printed!.includes(mark));
  if (number === undefined && unit !== undefined)
    return { verdict: 'other', reason: 'given', detail: unit };
  const told = printed!.flatMap((mark) => saidByMark(mark) ?? []);
  // «قطرا المستطيل»: a form no list holds, of a word the stem says in another one.
  const stemOf = (mark: string) =>
    bareOf(mark).word.replace(/(?<=\p{L}{3})(?:تان|تين|تا|تي|ان|ين|ون|ات|ه|ي|ا)$/u, '');
  const isPrinted = (mark: string) =>
    isWritten(mark) && printed!.some((other) => isWritten(other) && other.includes(stemOf(mark)));
  const subject = asked!.find((mark) => {
    const said = saidByMark(mark);
    if (said === null || !('term' in said) || !SUBJECTS.has(said.term)) return false;
    const isTold = [said.term, ...(TOLD_BY[said.term] ?? [])].some((term) => holds(told, { term }));
    return !isTold && !isPrinted(mark);
  });
  if (subject !== undefined) return { verdict: 'other', reason: 'subject', detail: subject };
  const wording = wordingOf(text, true);
  const content = asked!.filter((mark) => mark !== ',' && !isParticle(mark) && !FRAME.test(mark));
  const isShared = content.some(
    (mark) =>
      printed!.includes(mark) ||
      isPrinted(mark) ||
      printed!.some((other) => sameInForm(mark, other, wording)),
  );
  if (content.length > 0 && !isShared)
    return { verdict: 'other', reason: 'words', detail: content.join(' ') };
  return number === undefined ? null : { verdict: 'unproven', reason: 'given', detail: number };
}

// ── The options beside its key ──────────────────────────────────────────────────────

/** An option that says how much there is not: it gives no value, whatever words it says it in. */
const NO_ANSWER = new RegExp(
  `^(?:${[
    '(?:انه\\s+|لانه\\s+)?لا\\s+[يت]وجد(?:\\s+(?:لها|له))?\\s+(?:حل|حلول|اجابه|جواب|قيمه|ناتج)(?:\\s+(?:صحيحه|صحيح|حقيقي|حقيقيه|لها|له|للمعادله|للمتباينه))?',
    'ليس\\s+(?:لها|له|للمعادله|للمتباينه)\\s+حل',
    '(?:لها\\s+|له\\s+)?(?:عدد\\s+)?(?:لا\\s+نهايي|غير\\s+منته)\\s+من\\s+الحلول',
    '(?:لها\\s+|له\\s+)?(?:حلول|عدد)\\s+(?:لا\\s+نهاييه|غير\\s+منتهيه)(?:\\s+من\\s+الحلول)?',
    '(?:غير|خلاف)\\s+ذلك',
    '(?:(?:الميل|الناتج|المقدار|القيمه|العباره|ميله|قيمته|قيمتها)\\s+)?غير\\s+معرفه?',
    '(?:لا\\s+شيء|لا\\s+شي|ليس\\s+ايا?|لا\\s+احد|ليس)\\s+(?:مما|من)\\s+(?:سبق|ذكر)',
    'لا\\s+يمكن\\s+(?:تحديد|ايجاد|حساب|معرفه)(?:ه|ها|\\s+(?:العلاقه|القيمه|الاجابه|الناتج|الميل|القياس))',
    '(?:المعطيات|المعلومات)\\s+(?:المعطاه\\s+)?غير\\s+كافيه',
    '(?:جميع|كل)\\s+ما\\s+(?:سبق|ذكر)',
    '(?:جميع|كل)\\s+الاعداد\\s+الحقيقيه',
    'لا\\s+اعرف',
    'none\\s+of\\s+(?:the\\s+above|these)',
    'no\\s+solutions?',
    'infinitely\\s+many(?:\\s+solutions?)?',
    'undefined|other|not\\s+enough\\s+information|cannot\\s+be\\s+determined|all\\s+(?:of\\s+the\\s+above|real\\s+numbers)',
  ].join('|')})$`,
  'iu',
);
/** What one of a unit is, in the unit its dimension is compared in. */
const SCALES: Readonly<Record<string, readonly [dimension: string, factor: number]>> = {
  مم: ['length', 0.001],
  سم: ['length', 0.01],
  م: ['length', 1],
  كم: ['length', 1000],
  قدم: ['length', 0.3048],
  بوصه: ['length', 0.0254],
  ميل: ['length', 1609.344],
  مجم: ['mass', 0.001],
  جم: ['mass', 1],
  كجم: ['mass', 1000],
  طن: ['mass', 1000000],
  مل: ['volume', 0.001],
  ل: ['volume', 1],
  ث: ['time', 1],
  دقيقه: ['time', 60],
  ساعه: ['time', 3600],
  يوم: ['time', 86400],
  اسبوع: ['time', 604800],
  '°': ['angle', 1],
};
/** «كم2/ساعه» as its dimension and its size, or null when a part of it is not listed. */
function scaleOf(unit: string): { dimension: string; factor: number } | null {
  let [dimension, factor] = ['', 1];
  for (const [at, part] of unit.split('/').entries()) {
    const [, base, power = ''] = /^(.*?)(\d?)$/u.exec(part)!;
    const scale = SCALES[base!];
    if (!scale) return null;
    dimension += `${at > 0 ? '/' : ''}${scale[0]}${power}`;
    factor *= (scale[1] ** Number(power || 1)) ** (at > 0 ? -1 : 1);
  }
  return { dimension, factor };
}

interface Value {
  text: string;
  unit: string;
  /** «x» of «x = 5». */
  letter: string;
}
/** A text that is one number, in digits, in words or worked out from an expression, or null. */
function valueOf(text: string): Value | null {
  const inWords = numberInWords(text);
  if (inWords) return { text: inWords.value, unit: inWords.unit, letter: '' };
  const { givens, said, names, denied, alternatives, led } = read(text);
  const [given, ...rest] = givens;
  if (!given || rest.length > 0 || said.length + denied.length > 0) return null;
  if (names.size + alternatives.size + led.size > 0 || /[a-zα-ω]/u.test(given.value)) return null;
  const isWorked = compareExpressions(given.value, given.value, { syntax: 'plain' });
  const unit = given.unit === 'وحده' ? '' : (given.unit ?? '');
  const letter = /^[a-z]$/u.test(given.role ?? '') ? given.role! : '';
  return isWorked.verdict === 'equivalent' ? { text: given.value, unit, letter } : null;
}
type Beside = 'same' | 'different' | 'unknown';
function besideValue(a: Value, b: Value): Beside {
  const compare = (left: string, right: string): Beside => {
    const { verdict } = compareExpressions(left, right, { syntax: 'plain' });
    return verdict === 'equivalent' ? 'same' : verdict === 'unverifiable' ? 'unknown' : 'different';
  };
  if (a.unit === b.unit) return compare(a.text, b.text);
  if (a.unit === '' || b.unit === '') {
    const bare = compare(a.text, b.text);
    // «π/2» is 90°. Any other number without the unit is the number it says.
    const [angle, other] = a.unit === '°' ? [a, b] : [b, a];
    if (bare !== 'different' || angle.unit !== '°') return bare;
    return compare(`(${angle.text})×π/180`, other.text);
  }
  const [left, right] = [scaleOf(a.unit), scaleOf(b.unit)];
  if (!left || !right) return 'unknown';
  if (left.dimension !== right.dimension) return 'different';
  const [one, two] = [a, b].map(({ text }, at) => `(${text})×${[left, right][at]!.factor}`);
  return compare(one!, two!);
}

/**
 * How an option that is not the key stands beside it. Beside a value, one that says a number or
 * how much has to be read as another value: «العدد الأولي بين 4 و 6» beside 5 can be right too,
 * and nobody proved that it is not. An option that says neither is no value at all.
 */
function optionBeside(
  approved: string,
  right: string,
  label: string,
  /** The equation of a line is asked for, so another equation is another answer. */
  asksEquation = false,
): 'wrong' | 'second_right_option' | 'option_not_read' {
  if (saysItToo(approved, label)) return 'second_right_option';
  const shapeOf = (text: string) => withoutPauses(marksOf(plainMath(text)));
  const [keyMarks, rightMarks, marks] = [approved, right, label].map(shapeOf);
  const key = valueOf(approved);
  // «300 دوبسون (DU)», «بعد 8 أسابيع»: one amount among a few words. «3x» and «4π» are none.
  const amount = amountIn(keyMarks!);
  if (!key && !amount) return isSameLine(approved, label) ? 'second_right_option' : 'wrong';
  const bare = plainMath(label)
    .replace(/[\s.,;:?!]+/gu, ' ')
    .trim();
  if (NO_ANSWER.test(bare)) {
    const isNone = key !== null && besideValue(key, { ...key, text: '0' }) === 'same';
    return isNone && /^(?:لا|ليس|no)(?!\p{L})/u.test(bare) ? 'option_not_read' : 'wrong';
  }
  const other = amountIn(marks!);
  if (amount && other && amount.rest.length > 0) {
    const [own, its] = [amount, other].map(({ rest }) => rest.join(' '));
    const beside = besideValue(amount.value, other.value);
    // «8 أسابيع», «بعد 56 يومًا» beside «بعد 8 أسابيع». «قبل 8 أسابيع» is another answer.
    if (beside === 'same' && (own === its || its === '')) return 'second_right_option';
    if (beside === 'different' && (own === its || its === '')) return 'wrong';
    if (
      own !== its &&
      !amount.rest.some((mark) => other.rest.some((word) => isOpposite(mark, word)))
    )
      return 'option_not_read';
    if (beside !== 'unknown') return 'wrong';
  }
  const value = valueOf(label) ?? (other && other.rest.length === 0 ? other.value : null);
  if (key && value) {
    // «x = 4» beside «y = 4» is another line, and of two letters it is another one's value.
    if (key.letter && value.letter && key.letter !== value.letter)
      return asksEquation ? 'wrong' : 'option_not_read';
    const beside = besideValue(key, value);
    if (beside !== 'unknown') return beside === 'same' ? 'second_right_option' : 'wrong';
  }
  if (asksEquation && key && isAnotherLine(approved, label)) return 'wrong';
  // «زاوية قائمة» beside 90° says it in a word.
  const isAngle = key?.unit === '°' || (key && /^(?:0|90|180|360)$/u.test(key.text));
  if (isAngle && marks!.some((mark) => NAMES_ANGLE.test(mark))) return 'option_not_read';
  // The key's own words with another number.
  const numbers = (from: readonly string[]) => from.filter(isNumber).join(' ');
  const pattern = (from: readonly string[]) =>
    from.map((mark) => (isNumber(mark) ? '#' : mark)).join(' ');
  if (value && value.unit === '' && value.text === numbers(keyMarks!)) return 'second_right_option';
  const isSamePattern = [keyMarks!, rightMarks!].some((from) => pattern(from) === pattern(marks!));
  if (isSamePattern && numbers(marks!) !== '')
    return numbers(marks!) === numbers(keyMarks!) ? 'second_right_option' : 'wrong';
  // «في الأسبوع الثامن»: which of its units, in a word.
  const isWhich =
    marks!.some((mark) => ORDINAL.test(mark)) &&
    marks!.some((mark) => unitName(bareOf(mark).word) !== undefined);
  return isWhich || marks!.some(saysHowMuch) ? 'option_not_read' : 'wrong';
}
const ORDINAL = /^(?:ال)?(?:اول|ثاني|ثالث|رابع|خامس|سادس|سابع|ثامن|تاسع|عاشر)(?:ه|ي)?$/u;
/** The one amount of a short text, in digits or in words, and the words beside it. */
function amountIn(marks: readonly string[]): { value: Value; rest: string[] } | null {
  const found: { value: Value; from: number; to: number }[] = [];
  for (let at = 0; at < marks.length; at += 1) {
    let [text, to] = [isNumber(marks[at]) ? marks[at]! : '', at + 1];
    if (isWritten(marks[at]) && !/نصف|ربع|ثلث/u.test(marks[at]!)) {
      // «ستة آلاف»: as many words as still make one number.
      for (let end = at + 1; end <= marks.length; end += 1) {
        const values = arabicNumberWords(marks.slice(at, end).join(' '));
        if (values.length !== 1 || !marks.slice(at, end).every(isWritten)) break;
        [text, to] = [String(values[0]), end];
      }
    }
    if (text === '') continue;
    const next = marks[to] ?? '';
    const unit = next.startsWith('وحده-') ? next.slice(5) : unitName(next);
    found.push({ value: { text, unit: unit ?? '', letter: '' }, from: at, to: unit ? to + 1 : to });
    at = found.at(-1)!.to - 1;
  }
  const [only, more] = found;
  if (!only || more) return null;
  const rest = [...marks.slice(0, only.from), ...marks.slice(only.to)];
  const isWords = rest.every((mark) => isWritten(mark) || /^(?:[A-Za-z]{2,}|[()])$/u.test(mark));
  return isWords && rest.filter(isWritten).length <= 3 ? { value: only.value, rest } : null;
}
/** «y = −0.75x + 3.75» beside «y = −3/4 x + 15/4»: one line, or one expression, written twice. */
function isSameLine(approved: string, label: string): boolean {
  const [own, other] = [approved, label].map((text) => {
    const { givens, said, denied, alternatives } = read(text);
    const isAlone = givens.length === 1 && said.length + denied.length + alternatives.size === 0;
    if (!isAlone) return null;
    const [{ role, value }] = givens as [Given];
    return role !== null ? `${role} = ${value}` : value;
  });
  if (!own || !other) return false;
  const syntax = { syntax: 'plain' } as const;
  const compare = own.includes('=') ? compareEquations : compareExpressions;
  return (
    own.includes('=') === other.includes('=') &&
    compare(own, other, syntax).verdict === 'equivalent'
  );
}
/** The kinds of angles, each of which says a measure or a range of them. */
const NAMES_ANGLE =
  /^[وفبلك]?(?:ال)?(?:زاوي(?:ه|تان|تين)|قايم|حاد|منفرج|مستقيم|منعكس|صفري|كامل)(?:ه|تان|تين)?$/u;
/** «y = -4x» beside «y = 4»: the same letter, which one of them ties to another letter. */
function isAnotherLine(approved: string, label: string): boolean {
  const [mine, theirs] = [approved, label].map(read);
  const [own, other] = [mine!.givens[0], theirs!.givens[0]];
  const isAlone = theirs!.givens.length === 1 && theirs!.said.length + theirs!.denied.length === 0;
  if (!own || !other || !isAlone || !/^[a-z]$/u.test(own.role ?? '')) return false;
  if (other.role !== own.role || theirs!.alternatives.size > 0) return false;
  return (
    compareExpressions(own.value, other.value, { syntax: 'plain' }).code === 'VARIABLES_DIFFER'
  );
}
/** Words for a part, a multiple or a kind of number, which no other list here holds. */
const PART_OR_KIND =
  /^(?:ال)?(?:نصف|ضعف|ضعفا|ضعفي|ربع|ثلث|ثلثا|خمس|سدس|سبع|ثمن|تسع|عشر|امثال|مثلا|مثلي|دزينه|زوج|اولي|مضاعف|قاسم|باقي|كميه|كم|ادني|اقصي|اعلي|نهايه|مقلوب|معكوس|مربع|مكعب|اس|قوه|رقم|كسر)(?:ها|هما|ه|ا)?$/u;
/** A number, a sign or a letter, or a word that says how much or how many. */
function saysHowMuch(mark: string): boolean {
  if (!isWritten(mark)) return true;
  const term = termOf(mark, LEXICON) ?? '';
  const isQuantity =
    TERMS.some(([name]) => name === term && !SHOWN_BY_FIGURE.has(name)) ||
    ['measure', 'length', 'value', 'number', 'count', 'even', 'odd'].includes(term);
  const bare = mark.replace(/^[وفبلك]?(?:ال)?(?=\p{L}{3})/u, '');
  return (
    isQuantity ||
    PART_OR_KIND.test(mark) ||
    [mark, bare].some((word) => arabicNumberWords(word).length > 0) ||
    NUMBER_WORDS.some(([form]) => form.test(mark))
  );
}
/** The first option beside the key that can be right too. */
function unsettledOption(
  approved: string,
  options: readonly { label: string; correct: boolean }[],
  asksEquation = false,
): IdentityReading | null {
  const right = options.find(({ correct }) => correct)?.label ?? approved;
  for (const { label, correct } of options) {
    const reason = correct ? 'wrong' : optionBeside(approved, right, label, asksEquation);
    if (reason !== 'wrong') return { verdict: 'unproven', reason, detail: label };
  }
  return null;
}

// ── Whether it asks the fact ────────────────────────────────────────────────────────

/** A text as whole words, to look for one inside another. */
const wordsOf = (text: string) => ` ${flat(text.replace(/[()[\]«»"،,]/gu, ' '))} `;

export const isApproved = (reference: BoundReference, label: string) =>
  optionStatesApproved(reference.item.answer, label);

const FRACTION_WORDS: Readonly<Record<string, string>> = { '0.5': '1/2', '0.25': '1/4' };
/** «خمسة», «خمسة سنتيمترات», «five»: a whole text that is one number said in words. */
function numberInWords(text: string): { value: string; unit: string } | null {
  const words = plainMath(text)
    .trim()
    .split(/[\s.]+/u)
    .filter(Boolean);
  const unit = words.length > 1 ? unitName(words.at(-1)) : undefined;
  const said = unit ? words.slice(0, -1) : words;
  if (said.length === 0) return null;
  const listed = said.length === 1 && NUMBER_WORDS.find(([form]) => form.test(said[0]!))?.[1];
  const isNumber = said.every((word) => !/\d/u.test(word) && arabicNumberWords(word).length > 0);
  const values = isNumber ? arabicNumberWords(said.join(' ')) : [];
  const value = listed || (values.length === 1 ? String(values[0]) : null);
  return value ? { value: FRACTION_WORDS[value] ?? value, unit: unit ?? '' } : null;
}
/** Whether an option that is not the key says the approved answer in another form. */
function saysItToo(approved: string, label: string): boolean {
  const stated = statementOf(approved);
  if (stated !== null && statementOf(label) === stated) return true;
  const said = numberInWords(label);
  if (!said) return false;
  const [only, ...rest] = read(approved).givens;
  if (!only) return numberInWords(approved)?.value === said.value;
  return rest.length === 0 && only.value === said.value && (!said.unit || only.unit === said.unit);
}

export const optionsOf = (question: WrittenQuestionText | undefined) => {
  const key = new Set((question?.answer ?? []).map(String));
  return (question?.options ?? []).map((option) => ({
    label: option.label ?? '',
    correct: key.has(String(option.value)),
  }));
};

/** The words a question on taught text is put with, beside those the text prints. */
const PUT_WITH: Said[] = [
  ...['expression', 'number', 'value'].map((term) => ({ term })),
  ...['تصف', 'وصف', 'علاقه', 'صحيح', 'صحيحه', 'يسمي', 'تسمي', 'مصطلح', 'تعريف'].map((word) => ({
    stems: stemsOf(word),
  })),
];

/** What a question on taught text says that the text does not print, or null. */
function beyondPassage(
  asked: Reading,
  printed: Reading,
): { reason: 'given' | 'name_not_printed' | 'word_added'; detail: string } | null {
  const measured = ({ value, unit }: Given) => `${value}${unit ? ` ${unit}` : ''}`;
  const values = new Set(printed.givens.map(measured));
  const given = asked.givens.map(measured).find((value) => !values.has(value));
  if (given !== undefined) return { reason: 'given', detail: given };
  const symbols = union(printed.names, printed.variables);
  const name = [...asked.names, ...asked.variables].find((symbol) => !symbols.has(symbol));
  if (name !== undefined) return { reason: 'name_not_printed', detail: name };
  const known = [...printed.said, ...printed.owed, ...saidByNotation(printed, false), ...PUT_WITH];
  // «مستقيمان متوازيان» is taught where «المستقيمات المتوازية» is.
  const added = asked.said.filter(
    (said) => !holds(known, said) && !('term' in said && said.term.startsWith('two-')),
  );
  return added.length > 0 ? { reason: 'word_added', detail: added.map(spelled).join(', ') } : null;
}

/** The place a statement leaves open for its answer. */
const GAP = /(?:\.{2,}|…|_{2,})(?:\s*(?:\.{2,}|…|_{2,}))*/gu;

const wordsOfFact = (text: string) => withoutPauses(marksOf(plainMath(text)));
const isKey = (mark: string | undefined) => mark?.endsWith(KEY) === true;
const RELATIVE = /^(?:الذي|التي)$/u;
/** The verbs that only join a thing to its value. */
const AMOUNTS = /^(?:[يت]ساوي|[يت]بلغ|هو|هي|=)$/u;
/** What one person does once: it needs no date to be told from another time. */
const BEGINS = /^(?:بدا|بدات|اكتشف|اكتشفت|اخترع|اخترعت|ابتكر|ابتكرت|اسس|اسست)$/u;
/** The same with «أول»: «حضّر أول مركّب». */
const MAKES = /^(?:حضر|حضرت|صنع|صنعت|انتج|انتجت|بني|بنت)$/u;
const COMPARES = /^(?:اقل|اكبر|اكثر|اصغر)$/u;
/** «على تقدير …»: what stands after it is named whole. */
const FINDS = /^(?:تقدير|تحديد|حساب|معرفه|ايجاد)$/u;
/** What a person is said to be, before the name. */
const PERSON = /^ال(?:عالم|كيميايي|فيزيايي|رياضي|مهندس|مخترع|طبيب|فيلسوف|باحث|مورخ)(?:ه)?$/u;
/** The sort of thing a fact is, which a question may call it by. */
const SORT_OF_FACT: Readonly<Partial<Record<BookFact['kind'], RegExp>>> = {
  instrument: /^(?:ال)?(?:اداه|اله|جهاز)$/u,
  number: /^(?:ال)?(?:عدد|قيمه)$/u,
  percent: /^(?:ال)?(?:عدد|قيمه)$/u,
};
/** «بها», «منه»: the place in its clause of the thing asked for. */
const RESUMES: ReadonlyArray<readonly [RegExp, readonly string[]]> = [
  [/^(?:بها|به)$/u, [`ب${KEY}`]],
  [/^(?:منها|منه)$/u, ['من', KEY]],
  [/^(?:فيها|فيه)$/u, ['في', KEY]],
];
const isParticle = (mark: string) => termOf(mark, PARTICLES) !== undefined;

/** The dates a unit prints, moved after the rest: a date can stand anywhere in its sentence. */
function dateLast(marks: readonly string[], dates: readonly (readonly string[])[]): string[] {
  let rest = [...marks];
  const moved: string[] = [];
  for (const date of dates) {
    const [at, again] = placesOf(date, rest);
    if (at === undefined || again !== undefined || rest[at - 1] === '(') continue;
    let from = at;
    if (/^(?:عام|سنه)$/u.test(rest[from - 1] ?? '')) from -= 1;
    if (rest[from - 1] === 'في') from -= 1;
    if (from === at) continue;
    rest = [...rest.slice(0, from), ...rest.slice(at + date.length)];
    moved.push(...date);
  }
  return [...rest, ...moved];
}

/** «القاعدة التي تربط …» as the book says it of its term: «… قاعدة تربط …». */
const asPredicate = (words: readonly string[]) =>
  words.filter((word, at) => !(at === 1 && RELATIVE.test(word)));
/** «هو» between a thing and what is said of it adds nothing. */
const withoutIs = (marks: readonly string[]) => marks.filter((mark) => !/^ه[وي]$/u.test(mark));
/** The head of a title that says what its paragraph does, and narrows no statement in it. */
const IS_FOR =
  /^(?:ال)?(?:تمييز|تصنيف|تحديد|ايجاد|حساب|كتابه|رسم|اثبات|استعمال|استخدام|مقارنه|وصف|تمثيل)$/u;
/** Where a key stands in a sentence, with the letter joined to it. */
function placesOfKey(
  key: readonly string[],
  printed: readonly string[],
): { at: number; joined: string }[] {
  const [first = '', ...rest] = key;
  return ['', 'ب', 'ل', 'ك'].flatMap((joined) => {
    if (joined && !isWritten(first)) return [];
    const said = joined === 'ل' && first.startsWith('ال') ? `لل${first.slice(2)}` : joined + first;
    return placesOf([said, ...rest], printed).map((at) => ({ at, joined }));
  });
}

/** «مثال: إذا كان …، فإن …»: an example that says itself what it depends on, whole. */
function conditionalExamples(passage: string): string[] {
  const lines = plainMath(passage)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  return lines.flatMap((line, at) => {
    if (!EXAMPLE.test(line)) return [];
    let text = line.replace(EXAMPLE, '').replace(/^\s*:?\s*/u, '');
    for (let next = at + 1; next < lines.length && !/\.\s*$/u.test(text); next += 1) {
      const more = lines[next]!;
      if (/^[\d.]+$/u.test(more) || EXAMPLE.test(more) || isHeading(more)) break;
      text += ` ${more}`;
    }
    const [sentence = ''] = text.split(/(?<=[.?!])(?!\d)/u);
    const marks = marksOf(sentence);
    const isWhole = CONDITIONAL.test(marks[0] ?? '') && marks.some((mark) => FOLLOWS.test(mark));
    return isWhole ? [sentence.replace(/[.\s]+$/u, '')] : [];
  });
}

/** The sentences of a unit that print a fact and can be read alone. */
function sentencesWith(
  fact: BookFact,
  unitText: string,
): { marks: string[]; isExample: boolean }[] {
  const key = wordsOfFact(factReferenceText(fact));
  const passage = plainMath(unitText);
  const parts = partsOf(unitText);
  const holdsKey = (text: string) => placesOfKey(key, marksOf(text)).length > 0;
  const isSound = (text: string, index: number) =>
    !LEANS_BACK.test(text) &&
    !GOES_ON.test(text) &&
    // «x (10) y (11) z (12)»: labels without a word between them state nothing.
    wordsOfFact(text).filter(isWritten).length > 1 &&
    !ABOUT_BOOK.test(text.replace(/هذا\s+ال(?:مثال|درس)(?!\p{L})/u, '')) &&
    !text.includes('?') &&
    // «خاصية … خاصية …»: a list of names run together states nothing.
    (text.match(/(?<!\p{L})(?:خاصيه|نظريه|مسلمه)(?!\p{L})/gu) ?? []).length < 2 &&
    !isUnderMore(parts, index, wordsOfFact(text));
  const found = parts.flatMap((part, index) => {
    if (part.kind === 'heading' || part.isOut) return [];
    const next = parts[index + 1];
    if (next?.kind === 'sentence' && LIMITS_IT.test(next.text)) return [];
    // «…؛ إذ …»: the reason is a sentence of its own.
    const pieces = part.text.split(/;\s*اذ(?!\p{L})/u);
    const isCut = pieces.length > 1 && !pieces.some((piece) => LIMITS.test(piece));
    return (isCut ? pieces : [part.text])
      .filter((text) => holdsKey(text) && isSound(text, index))
      .map((text) => ({ marks: marksOf(text), isExample: false }));
  });
  // The sentence as the fact reader cut it, which can join what the lines keep apart.
  const plain = plainMath(fact.sentence);
  const own = plain.slice(boxEnd(plain));
  const tail = wordsOfFact(own).slice(-3);
  const at = parts.findIndex(
    (part) =>
      part.kind === 'sentence' &&
      !part.isOut &&
      placesOf(tail, wordsOfFact(part.text))[0] !== undefined,
  );
  const sentences = passage.split(/\n|(?<=[.?!;])(?!\d)/u).filter((part) => part.trim() !== '');
  const isLimited = sentences.some(
    (part, index) =>
      LIMITS_IT.test(sentences[index + 1] ?? '') &&
      sameMarks(tail, wordsOfFact(part).slice(-tail.length)),
  );
  const isExample = /(?<!\p{L})(?:ال)?(?:مثال|امثله)(?!\p{L})/u.test(plain);
  const isOwn = at >= 0 && !isLimited && !isExample && isSound(own, at) && holdsKey(own);
  return [
    ...(isOwn ? [{ marks: marksOf(own), isExample: false }] : []),
    ...found,
    ...conditionalExamples(unitText)
      .filter(holdsKey)
      .map((text) => ({ marks: marksOf(text), isExample: true })),
  ];
}

/**
 * The statements a fact is printed in, with `KEY` where the fact stands, in every way each can
 * be said without losing anything: only what is listed here is ever left out, and the rest
 * stays word for word. Empty when none can be read alone.
 */
function waysPrinted(
  fact: BookFact,
  /** The facts its sentence prints, and the dates among them. */
  beside: readonly BookFact[],
  dates: readonly (readonly string[])[],
  unitText: string,
): string[][] {
  if (SUPPOSES.test(plainMath(unitText))) return [];
  const key = wordsOfFact(factReferenceText(fact));
  const owners = ownersIn(`${unitText}\n${fact.sentence}`);
  return sentencesWith(fact, unitText).flatMap(({ marks, isExample }) =>
    placesOfKey(key, marks).flatMap(({ at, joined }) => {
      // «-5, 17, -23, 8»: one of a row of values, and nothing is said of it alone.
      let from = at;
      while (from > 0 && !isWritten(marks[from - 1])) from -= 1;
      let to = at + key.length;
      while (to < marks.length && !isWritten(marks[to])) to += 1;
      const isListed = marks.slice(from, to).includes(',') && marks[from - 1] !== 'بين';
      if (isListed && !isExample) return [];
      const line = [...marks.slice(0, at), `${joined}${KEY}`, ...marks.slice(at + key.length)];
      return (isExample ? [line] : waysToSay(line, fact, beside, dates))
        .filter((way) => standsAlone(way, owners))
        .map(withoutPauses);
    }),
  );
}
/** One statement with its key left open, and what of it can go unsaid. */
function waysToSay(
  line: readonly string[],
  fact: BookFact,
  beside: readonly BookFact[],
  dates: readonly (readonly string[])[],
): string[][] {
  const without = (way: readonly string[], start: number, end: number) => [
    ...way.slice(0, start),
    ...way.slice(end),
  ];
  const edits: ((way: readonly string[], k: number) => string[][])[] = [
    // «لقد …», «إن …», «و…».
    (way) => (/^(?:و?ان|و?قد|لقد)$/u.test(way[0]!) ? [way.slice(1)] : []),
    (way) => (/^و\p{L}{3}/u.test(way[0]!) ? [[way[0]!.slice(1), ...way.slice(1)]] : []),
    (way) => (way[0] === 'تذكر' && way[1] === 'ان' ? [way.slice(2)] : []),
    // «تمييز الدالة: …»: what the paragraph is for, before its first statement.
    (way, k) => {
      const end = way.indexOf(PAUSE);
      return IS_FOR.test(way[0]!) && end > 0 && end < 5 && end < k ? [way.slice(end + 1)] : [];
    },
    // «…، حيث m ميل المستقيم», «…، وأما المجموعة B …»: a name for a part, or another statement.
    (way, k) =>
      way.flatMap((mark, index) => {
        const [opens = '', named = ''] = withoutPauses(way.slice(index, index + 3));
        const isNaming = opens === 'حيث' && (/^[يت]سمي$/u.test(named) || /^[A-Za-z]$/u.test(named));
        const isNext = /^و(?:اما|هناك)$/u.test(opens);
        return mark === PAUSE && index > k && (isNaming || isNext) ? [way.slice(0, index)] : [];
      }),
    // «دوبسون (1976-1889م)»: letters and numbers in brackets right after it, no word.
    (way, k) => {
      const end = way[k + 1] === '(' ? way.indexOf(')', k) : -1;
      const inside = way.slice(k + 2, end);
      const isAside = inside.every((mark) => !isWritten(mark) && !RELATION.test(mark));
      return end > 0 && isAside ? [without(way, k + 1, end + 1)] : [];
    },
    // «توماس ميجلي Thomas Midgley»: a name again in the other language, right after it.
    (way) =>
      beside
        .filter(({ kind }) => kind === 'name')
        .flatMap((one) =>
          one.aliases.flatMap((alias) => {
            const name = one === fact ? [KEY] : wordsOfFact(one.text);
            const again = wordsOfFact(alias);
            if (again.length === 0 || again.some(isWritten)) return [];
            return placesOf([...name, ...again], way).map((start) =>
              without(way, start + name.length, start + name.length + again.length),
            );
          }),
        ),
    (way, k) =>
      [k - 1, k + 1]
        .filter((index) => /^(?:حوالي|نحو|تقريبا)$/u.test(way[index] ?? ''))
        .map((index) => without(way, index, index + 1)),
    // «العالم البريطاني دوبسون»: what the person named is said to be.
    (way, k) => {
      if (fact.kind !== 'name') return [];
      const isOrigin = /^ال\p{L}{2,}يه?$/u.test(way[k - 1] ?? '') && PERSON.test(way[k - 2] ?? '');
      return isOrigin || PERSON.test(way[k - 1] ?? '') ? [without(way, k - 1, k)] : [];
    },
    // Who began or made a thing first needs no date. How many there were that year does.
    (way) => {
      const [last] = dates.filter((date) => placesOf(date, way).length === 1);
      const isOnce =
        fact.kind === 'name' &&
        way.some((mark) => PERSON.test(mark)) &&
        (way.some((mark) => BEGINS.test(mark)) ||
          (way.some((mark) => MAKES.test(mark)) && way.includes('اول')));
      if (!last || !isOnce) return [];
      const moved = dateLast(way, [last]);
      return moved.length < way.length || !sameMarks(moved, way)
        ? [moved.slice(0, -last.length)]
        : [];
    },
    // «في عام 1928»: the date itself is asked for.
    (way, k) => {
      if (fact.kind !== 'year') return [];
      let start = k;
      if (/^(?:عام|سنه)$/u.test(way[start - 1] ?? '')) start -= 1;
      if (way[start - 1] === 'في') start -= 1;
      return start < k || k < way.length - 1 ? [[...without(way, start, k + 1), KEY]] : [];
    },
    // «… التي يرمز إليها بـ CFCs،»: another name of the thing before it.
    (way) => {
      const start = way.findIndex(
        (mark, index) =>
          RELATIVE.test(mark) &&
          /^[يت](?:رمز|شار)$/u.test(way[index + 1] ?? '') &&
          /^(?:اليها|اليه|لها|له)$/u.test(way[index + 2] ?? '') &&
          way[index + 3] === 'ب' &&
          (way[index + 5] === undefined || way[index + 5] === PAUSE),
      );
      return start > 0 ? [without(way, start, start + 5)] : [];
    },
    // «…، وهو مادة …», «…، كما هو موضح في الشكل 3»: said of it after the statement ended.
    (way, k) =>
      way.flatMap((mark, index) => {
        if (mark !== PAUSE || index < k) return [];
        const [opens = '', next = '', ...more] = withoutPauses(way.slice(index + 1));
        const isFigure = opens === 'كما' && more.length <= 7 && more.includes('الشكل');
        // «وهي مادة …» says what it is. «وهي فارغة» says when it was so.
        const isComment =
          /^وه[وي]$/u.test(opens) &&
          /^(?:ماده|مركب|عنصر|غاز|وحده|جهاز|اداه|اله|عالم|عدد|قياس|نوع|جزء)$/u.test(next) &&
          !more.some((word) => NEGATES.test(word) || /^(?:في|عند|علي)$/u.test(word)) &&
          !LIMITS.test(more.join(' '));
        return isFigure || isComment ? [way.slice(0, index)] : [];
      }),
    // «الزاوية القائمة قياسها 90° والزاوية المستقيمة قياسها 180°»: two statements of one form.
    (way) =>
      way.flatMap((mark, index) => {
        if (index === 0 || !/^و\p{L}{2}/u.test(mark)) return [];
        const parts = [way.slice(0, index), [mark.slice(1), ...way.slice(index + 1)]].map(
          withoutPauses,
        );
        const [one, two] = parts as [string[], string[]];
        /** How much is said before the value at its end, or 0. */
        const saidBefore = (part: string[]) => {
          if (isKey(part.at(-1)) || isNumber(part.at(-1))) return part.length - 1;
          return isNumber(part.at(-2)) && !isWritten(part.at(-1)) ? part.length - 2 : 0;
        };
        const headOf = (part: string[]) => part[0]!.replace(/(?<=\p{L}{3})ت$/u, '');
        const isPair =
          saidBefore(one) > 0 &&
          saidBefore(one) === saidBefore(two) &&
          headOf(one) === headOf(two) &&
          !isParticle(one[0]!);
        return isPair ? parts.filter((part) => part.some(isKey)) : [];
      }),
    // «… على تقدير كمية …، وهي 300»: the thing is named whole after the word for finding it.
    (way, k) => {
      if (!/^وه[وي]$/u.test(way[k - 1] ?? '')) return [];
      const front = withoutPauses(way.slice(0, k - 1));
      const found = front.findLastIndex(
        (mark, index) => FINDS.test(mark) && front[index - 1] === 'علي',
      );
      const lead = front.slice(0, Math.max(found - 1, 0));
      const isPlain = lead.every(
        (mark) =>
          isWritten(mark) && !isParticle(mark) && !NEGATES.test(mark) && !CONDITIONAL.test(mark),
      );
      if (found < 0) return [[...front, ...way.slice(k)]];
      return isPlain ? [[...front.slice(found + 1), ...way.slice(k)]] : [];
    },
    (way, k) => (AMOUNTS.test(way[k - 1] ?? '') ? [without(way, k - 1, k)] : []),
    (way) => (/^[يت]بلغ$/u.test(way[0]!) ? [way.slice(1)] : []),
    // «الزاوية القائمة قياسها 90°» is «قياس الزاوية القائمة 90°».
    (way, k) => {
      // «قياسها أقل من 90°»: the comparison stays with the value.
      const isCompared = way[k - 1] === 'من' && COMPARES.test(way[k - 2] ?? '');
      const at = isCompared ? k - 3 : k - 1;
      const [, stem] = /^(\p{L}{3,}?)(?:هما|ها|هم|ه)$/u.exec(way[at] ?? '') ?? [];
      const things = way.slice(0, Math.max(at, 0));
      const quantity = stem?.replace(/ت$/u, 'ه') ?? '';
      const isOwned =
        quantityOf(quantity) !== '' &&
        things.length > 0 &&
        things.every((mark) => (isWritten(mark) ? HAS_ARTICLE.test(mark) : /^[A-Z∠]/u.test(mark)));
      return isOwned ? [[quantity, ...things, ...way.slice(at + 1)]] : [];
    },
  ];
  const ways = new Map([[line.join(' '), line]]);
  // A map hands out what is added while it is read, so every way is tried after every other.
  for (const way of ways.values()) {
    const k = way.findIndex(isKey);
    for (const next of edits.flatMap((edit) => edit(way, k)))
      if (next.length > 1 && ways.size < 500) ways.set(next.join(' '), next);
  }
  return [...ways.values()].map((way) => [...way]);
}

/**
 * What a question says once its answer stands where it asks for it: its own words and no other,
 * with `KEY` in every place the plain ways of asking leave open. Empty for a way not listed.
 */
function waysAsked(stem: string, fact: BookFact): string[][] {
  const gaps = stem.match(GAP) ?? [];
  if (gaps.length > 1) return [];
  const marks = marksOf(plainMath(stem.replace(GAP, ` ${KEY} `)).replace(QUESTION_LABEL, ''));
  if (gaps.length === 1) return [withoutPauses(marks)];

  const { kind } = fact;
  const key = wordsOfFact(factReferenceText(fact));
  const asker = /^[وف]?(ما|ماذا|كم|بكم|متي|بماذا|بم|مم|اي|ايه|باي)$/u;
  const at = marks[0] === 'من' ? 0 : marks.findIndex((mark) => asker.test(mark));
  // «قياس الزاوية الحادة أقل من:»: what is left open at its end.
  if (at < 0) {
    if (!/:\s*$/u.test(stem)) return [];
    const words = withoutPauses(marks);
    // «القاعدة التي تربط … تسمى:»
    const isNamed = /^[يت]سمي$/u.test(words.at(-1) ?? '');
    return [[...words, KEY], ...(isNamed ? [[KEY, ...asPredicate(words.slice(0, -1))]] : [])];
  }
  if (marks.slice(at + 1).some((mark) => asker.test(mark))) return [];
  const before = withoutPauses(marks.slice(0, at));
  // «بين أي قيمة و 180°»: the letter joins two values, as between the printed ones.
  const isJoined = key.some(isNumber) && marks[at + 2] === PAUSE && isNumber(marks[at + 3]);
  const rest = withoutPauses(
    marks.slice(at + 1).map((mark, index) => (isJoined && index === 1 ? ',' : mark)),
  );
  const word = marks[at] === 'من' ? 'من' : asker.exec(marks[at]!)![1]!;
  /**
   * The answer in every place of a clause, or in the one place where the question asks. «من سبق
   * كارل؟» asks who did it: before the verb or right after it, never whom it was done to.
   */
  const answered = (words: readonly string[], answer: readonly string[], isDoer = false) =>
    before.length > 0
      ? [[...before, ...answer, ...words]]
      : [...words, '']
          .map((_, index) => [...words.slice(0, index), ...answer, ...words.slice(index)])
          .slice(0, isDoer ? 2 : undefined);
  /** «العالم الذي بدأ …»: the sort of thing, and the clause it stands in. */
  const relativeIn = (words: readonly string[]) => {
    const relative = words.findIndex((mark) => RELATIVE.test(mark));
    return relative > 0
      ? { thing: words.slice(0, relative), clause: words.slice(relative + 1) }
      : null;
  };
  const person = (words: readonly string[]) => {
    const relative = relativeIn(words);
    if (!relative) return answered(words, [KEY], true);
    const isWoman = /ه$/u.test(relative.thing[0]!);
    if (isWoman !== words.includes('التي') || before.length > 0) return [];
    const isAnyone = relative.thing.join(' ') === 'الشخص';
    return answered(relative.clause, isAnyone ? [KEY] : [...relative.thing, KEY], true);
  };
  /** A value stands where a clause leaves it. A thing is what is named, or whom a verb reaches. */
  const isValue = key.some(isNumber);
  const inClause = (words: readonly string[]) => {
    if (isValue || before.length > 0) return answered(words, [KEY]);
    const [first = ''] = words;
    const isNamed = HAS_ARTICLE.test(first) || quantityOf(first) !== '' || first === 'كل';
    return [[...words, KEY], ...(isNamed ? [[KEY, ...words]] : [])];
  };
  const isUnit = key.length === 1 && unitName(key[0]!.replace(/^ال/u, '')) !== undefined;
  const isSortOfIt = (mark: string | undefined) =>
    SORT_OF_FACT[kind]?.test(mark ?? '') || (isUnit && /^(?:ال)?وحده$/u.test(mark ?? ''));

  switch (word) {
    case 'من':
      return kind === 'name' ? person(rest) : [];
    case 'متي':
      return kind === 'year' ? [[...before, ...rest, KEY]] : [];
    case 'كم':
    case 'بكم': {
      if (!key.some(isNumber)) return [];
      const [counted = ''] = rest;
      const unit = unitName(counted);
      const isItsUnit = key.some(
        (mark) => !isNumber(mark) && (mark === counted || mark === `وحده-${unit}`),
      );
      if (unit && !isItsUnit) return [];
      const words = isItsUnit ? rest.slice(1) : rest;
      // «أقل من كم درجة يكون قياس …؟»: the comparison first, and what it is said of after it.
      if (before.length === 2 && COMPARES.test(before[0]!) && before[1] === 'من')
        return [[...(/^[يت]كون$/u.test(words[0] ?? '') ? words.slice(1) : words), ...before, KEY]];
      return answered(words, word === 'كم' ? [KEY] : ['بمقدار', KEY]);
    }
    case 'بماذا':
    case 'بم':
      return kind === 'name' || kind === 'year' ? [] : answered(rest, [`ب${KEY}`]);
    case 'مم':
      return kind === 'name' || kind === 'year' ? [] : answered(rest, ['من', KEY]);
    case 'اي':
    case 'ايه':
    case 'باي': {
      const words = rest.slice(1);
      if (kind === 'year')
        return before.at(-1) === 'في' && /^(?:عام|سنه)$/u.test(rest[0] ?? '')
          ? [[...before.slice(0, -1), ...words, KEY]]
          : [];
      // «أي مما يأتي هو قاعدة تربط …؟»
      if (/^مما$/u.test(rest[0] ?? '') && /^ه[وي]$/u.test(rest[2] ?? '') && !isValue)
        return [[KEY, ...rest.slice(3)]];
      if (!isSortOfIt(rest[0])) return [];
      return word === 'باي' ? answered(words, [`ب${KEY}`]) : answered(words, [KEY], !isValue);
    }
    default: {
      const words = /^ه[وي]$/u.test(rest[0] ?? '') ? rest.slice(1) : rest;
      if (kind === 'name') return words[0] === 'اسم' ? person(words.slice(1)) : [];
      if (kind === 'year') return [];
      const ways = inClause(words);
      if (words[0] === 'قيمه') ways.push(...inClause(words.slice(1)));
      const relative = relativeIn(words);
      const isCalled = relative?.thing.length === 1 && HAS_ARTICLE.test(relative.thing[0]!);
      if (relative && isCalled && isSortOfIt(relative.thing[0])) {
        ways.push(...answered(relative.clause, [KEY], !isValue));
        for (const [form, answer] of RESUMES) {
          const [place, again] = relative.clause.flatMap((mark, index) =>
            form.test(mark) ? [index] : [],
          );
          if (place === undefined || again !== undefined) continue;
          const clause = relative.clause.filter((_, index) => index !== place);
          ways.push(...answered(clause, answer));
        }
      }
      if ((kind === 'definition' || kind === 'term') && before.length === 0) {
        // «ماذا يسمى كل شيء له كتلة؟», «ما المصطلح الذي يعني …؟»
        const named = words
          .join(' ')
          .replace(/^(?:المصطلح الذي (?:يعني|يصف|يطلق علي)|[يت]سمي|اسم)\s/u, '');
        if (named !== words.join(' ')) ways.push([KEY, ...asPredicate(named.split(' '))]);
      }
      return ways;
    }
  }
}

/** What a fact's own unit lets be said of it depends on the unit alone, and is asked often. */
const PRINTED_WAYS = new WeakMap<
  BookFact,
  { unitText: string; dates: string[][]; ways: string[][]; wording: Wording }
>();
function printedWays(fact: BookFact, facts: readonly BookFact[], unitText: string) {
  const kept = PRINTED_WAYS.get(fact);
  if (kept?.unitText === unitText) return kept;
  const beside = facts.filter((other) => flat(other.sentence) === flat(fact.sentence));
  const dates = beside
    .filter((other) => other.kind === 'year' && other !== fact)
    .map(({ text }) => wordsOfFact(text));
  const ways = waysPrinted(fact, beside, dates, unitText)
    .flatMap((way) => [way, dateLast(way, dates)])
    .map(withoutIs);
  const wording = wordingOf(`${unitText}\n${fact.sentence}`, false);
  const own = { unitText, dates, ways, wording };
  PRINTED_WAYS.set(fact, own);
  return own;
}
/** The most words a question with a gap can hold and still be read. */
const READABLE = 40;
/**
 * Whether a printed fact can be asked at all: some sentence of its unit, with the fact left out,
 * is a question proved to ask it. A fact no wording can be proved on is neither offered nor
 * demanded.
 */
export const canAskFact = (unit: FactUnit, fact: BookFact, unitText: string): boolean =>
  printedWays(fact, unit.facts, unitText).ways.some((way) => way.length <= READABLE);

/**
 * Whether the question with its answer in place says a statement the fact is printed in
 * (`isSaid`), or how it turns the one it otherwise repeats round (`turned`).
 */
function factReading(
  stem: string,
  fact: BookFact,
  facts: readonly BookFact[],
  unitText: string,
): { isSaid: boolean; turned: string | null } {
  const { dates, ways: printed, wording } = printedWays(fact, facts, unitText);
  const asked = waysAsked(stem, fact)
    .flatMap((way) => [way, dateLast(way, dates)])
    .map(withoutIs);
  if (asked.some((words) => printed.some((way) => alike(words, way, wording))))
    return { isSaid: true, turned: null };
  // In whatever place its answer stands, its words are the same ones.
  const words = asked[0] ?? [
    ...wordsOfFact(stem.replace(GAP, ` ${KEY} `)),
    ...(stem.search(GAP) >= 0 ? [] : [KEY]),
  ];
  const readings = printed
    .filter((way) => Math.abs(way.length - words.length) <= Math.max(3, words.length / 2))
    .flatMap((way) => turnedFrom(words, way, wording) ?? []);
  const isLike = readings.some(({ turned }) => turned === null);
  const turned = isLike ? null : (readings.find((reading) => reading.turned)?.turned ?? null);
  return { isSaid: false, turned };
}

/** «خاصية الانعكاس للتطابق» beside «الانعكاس للتطابق»: the key, called what it is. */
function repeatsKey(key: string, label: string): boolean {
  const [own, marks] = [wordsOfFact(key), wordsOfFact(label)];
  const [at] = placesOf(own, marks);
  if (at === undefined) return false;
  const rest = [...marks.slice(0, at), ...marks.slice(at + own.length)];
  return rest.every((mark) => /^(?:ال)?(?:خاصيه|نظريه|مسلمه|عالم|اداه|جهاز|مصطلح)$/u.test(mark));
}

/**
 * How a question reads against its printed fact. `bound`: with its answer in the place it asks
 * for, it is the book's own statement, word for word and in its order, each word in any form
 * that leaves it the same. `other`: its key is not the fact, another option is, it asks for
 * another fact of the unit or for what the unit never prints, or it turns the statement it
 * repeats round. Any other wording is `unproven`: it may well be right.
 */
function asksFact(
  stem: string,
  reference: BoundReference & { fact: NonNullable<CheckQuizReference['fact']> },
  evidence: AssessmentEvidence,
  question: WrittenQuestionText | undefined,
): IdentityReading {
  const { unitId, text } = reference.fact;
  const facts = evidence.factUnits.find(({ unit }) => String(unit.contentUnitId) === unitId)?.facts;
  const fact = facts?.find((entry) => factReferenceText(entry) === text);
  const options = optionsOf(question);
  const correct = options.filter((option) => option.correct);
  if (!facts || !fact) return { verdict: 'unproven', reason: 'no_fact' };
  // Without its options nothing says which answer the stem wants.
  if (question === undefined) return { verdict: 'unproven', reason: 'key' };
  if (correct.length !== 1) return { verdict: 'other', reason: 'key' };
  const right = correct[0]!.label;
  if (!isApproved(reference, right)) return { verdict: 'other', reason: 'key' };
  const second = options.find(
    ({ label, correct: isKeyed }) =>
      !isKeyed &&
      (repeatsKey(text, label) || optionBeside(text, right, label) === 'second_right_option'),
  );
  if (second) return { verdict: 'other', reason: 'second_right_option', detail: second.label };

  const unitText = evidence.unitTexts.get(unitId) ?? '';
  const own = factReading(stem, fact, facts, unitText);
  if (own.isSaid) return unsettledOption(text, options) ?? { verdict: 'bound' };
  if (own.turned) return { verdict: 'other', reason: 'turned', detail: own.turned };
  const foreign = foreignIn(stem, `${unitText}\n${fact.sentence}`);
  if (foreign?.verdict === 'other') return foreign;
  const another = facts.find((other) => {
    const key = factReferenceText(other);
    // «DU» inside «300 دوبسون (DU)» is one printed thing, not a second fact to be asked.
    const isPart = wordsOf(text).includes(wordsOf(key)) || wordsOf(key).includes(wordsOf(text));
    return !isPart && factReading(stem, other, facts, unitText).isSaid;
  });
  if (another) return { verdict: 'other', reason: 'another_fact' };
  // «ما نصف قياس الزاوية القائمة؟»: asked of the fact, and not the fact.
  if (factConflict(stem, fact.sentence, unitText))
    return { verdict: 'other', reason: 'another_request' };
  return foreign ?? { verdict: 'unproven', reason: 'words' };
}

/**
 * The names the item's own exact figure prints in its label or caption. The figure is the one
 * the reference was bound with, else the only one of the unit that names the item. A figure
 * that is merely alone in its unit is no proof here: whether another was withheld is known
 * where the item was authorized, not here.
 */
function namesOnFigure(
  { figureIds }: BoundReference,
  item: ItemRef & { contentUnitId: string },
  evidence: AssessmentEvidence,
): Set<string> {
  const figures = evidence.figures ?? [];
  const number = printedNumberOf(item);
  const keys = [`${number}${item.letter ?? ''}`, String(number)];
  const naming = figures.filter(
    (figure) =>
      figure.sourceContentUnitIds?.map(String).includes(String(item.contentUnitId)) &&
      keys.some((key) => figureNamesItem(figure, key)),
  );
  const own = figureIds
    ? figures.filter(({ id }) => figureIds.includes(id))
    : number !== null && naming.length === 1
      ? naming
      : [];
  return union(
    ...own.map(({ figureLabel, caption }) => read(`${figureLabel ?? ''}\n${caption ?? ''}`).names),
  );
}

function readReference(
  stem: string,
  reference: BoundReference,
  evidence: AssessmentEvidence,
  question?: WrittenQuestionText,
): IdentityReading {
  if (reference.fact)
    return asksFact(stem, { ...reference, fact: reference.fact }, evidence, question);
  const { item } = reference;
  if (!('element' in item)) return { verdict: 'unproven', reason: 'no_item' };
  const unitId = String(item.contentUnitId);
  const text = evidence.unitTexts.get(unitId);
  if (text === undefined) return { verdict: 'unproven', reason: 'no_item' };
  const records = recordsOf(unitId, evidence);
  const own = printedItemOf(text, item, records);
  if (!own) return { verdict: 'unproven', reason: 'unreadable' };
  const others = () =>
    records.flatMap((record) => {
      if (record.label === item.label) return [];
      const { number, letter } = parseGuideLabel(record.label);
      const printed = printedItemOf(
        text,
        { element: item.element, number, letter, label: record.label },
        records,
      );
      // Two items printed in the same words are one question.
      return printed && flat(printed.own) !== flat(own.own) ? [readItem(printed)] : [];
    });
  const answer = formatGuideAnswer(item.answer);
  const options = optionsOf(question);
  const printed = readItem(own, answer, namesOnFigure(reference, item, evidence));
  const reading = asksAmong(stem, options, printed, others);
  if (reading.verdict !== 'bound') return reading;
  const { asks: requests, said } = printed.all;
  const asksEquation =
    mergeAsks(requests)?.terms.has('equation') === true && !holds(said, { term: 'solve' });
  // «y = 9 + 4x» beside «y = 4x + 9» is a second right option, however the key reads.
  return unsettledOption(answer, options, asksEquation) ?? reading;
}

/**
 * How the final question reads against its reference, with the first reason against it. A line
 * break inside a sentence says nothing, so the stem is read as it stands and unwrapped.
 *
 * With the whole question its explanation is read too: the right question beside a certainly
 * different explanation is `other`, whatever its key. A printed fact has no printed question, so
 * there only the final answer the explanation states is compared.
 */
export function explainReference(
  stem: string,
  reference: BoundReference,
  evidence: AssessmentEvidence,
  question?: WrittenQuestionText,
): IdentityReading {
  const { item } = reference;
  const printed = evidence.unitTexts.get(String(item.contentUnitId)) ?? '';
  const reading = inEitherLayout(stem, printed, (written) =>
    readReference(written, reference, evidence, question),
  );
  if (reading.verdict === 'other' || question === undefined) return reading;
  const conflict = recordConflict(
    { options: question.options, answer: question.answer, analysis: question.analysis ?? '' },
    reference.fact ? '' : (reference.question ?? ''),
    formatGuideAnswer(item.answer),
  );
  return conflict ? { verdict: 'other', reason: `explanation_${conflict}` } : reading;
}

/**
 * Whether the final question asks the exact item or fact of its reference. `other`: it asks
 * something else, however right its key is. `unproven`: nothing in it proves either.
 */
export const askedReference = (...args: Parameters<typeof explainReference>): IdentityVerdict =>
  explainReference(...args).verdict;

/**
 * Whether the question is keyed on the approved answer of its reference, and on it alone: one
 * right option that says exactly that answer, and no other option that says it in any form.
 */
export function keyedOnReference(
  question: WrittenQuestionText,
  reference: BoundReference,
): boolean {
  const typed = typedKeyIsApproved(question, reference);
  if (typed !== null) return typed;
  const options = optionsOf(question);
  const correct = options.filter((option) => option.correct);
  const values = (question.options ?? []).map(({ value }) => String(value));
  const approved = formatGuideAnswer(reference.item.answer);
  return (
    question.answer?.length === 1 &&
    correct.length === 1 &&
    new Set(values).size === values.length &&
    statesApprovedExactly(reference.item.answer, correct[0]!.label) &&
    options.every(
      ({ correct: right, label }) =>
        right ||
        (!isApproved(reference, label) &&
          optionBeside(approved, correct[0]!.label, label) !== 'second_right_option'),
    )
  );
}

// ── Whether it stays on its passages ────────────────────────────────────────────────

/** Mathematical words everyday speech also uses. One of them alone shows no mathematics. */
const EVERYDAY = new Set([
  'width',
  'height',
  'volume',
  'distance',
  'domain',
  'range',
  'mean',
  'speed',
  'sum',
  'difference',
  'greater',
  'less',
  'measure',
  'length',
  'value',
  'point',
  'passes',
  'set',
  'expression',
  'number',
  'count',
  'solve',
  'simplify',
  'order',
  'compare',
  'classify',
  'estimate',
  'draw',
  'first',
  'second',
  'third',
]);

/** A word that names mathematics, and not one everyday speech shares. */
const isAnchor = (said: Said) =>
  'term' in said && !EVERYDAY.has(said.term) && !/^(?:two-|number-|=|@)/u.test(said.term);
/** What any passage of geometry speaks of. None of them alone is a subject. */
const OBJECTS = new Set(['line', 'angle', 'triangle', 'segment', 'side', 'ray']);
const isObject = (said: Said) => 'term' in said && OBJECTS.has(said.term);

/** A word or a value where a text says it. */
interface Told {
  said: Said;
  text: string;
}
const toldIn = (pieces: readonly Piece[]): Told[] =>
  pieces.flatMap((piece, at): Told[] => {
    // «من A إلى B» is not «من B إلى A»: a name has its place like any word.
    if (piece.kind === 'name' || piece.kind === 'variable')
      return [{ said: { term: `@${piece.text}` }, text: '' }];
    if (piece.kind === 'given')
      return [{ said: { term: `=${piece.given.value} ${piece.given.unit ?? ''}` }, text: '' }];
    const said = piece.kind === 'word' ? saidBy(piece.text, pieces[at - 1]) : null;
    return said && piece.kind === 'word' ? [{ said, text: piece.text }] : [];
  });

/** One thing a passage states: what it is about or depends on, then what it says of that. */
interface Statement {
  words: Told[];
  /** How many of its words are its condition. 0: it states something outright. */
  condition: number;
  names: ReadonlySet<string>;
  denied: Said[];
  /** It stands right under its title, which can be said of it. */
  opens?: boolean;
  /** What each «أو» stands between, and the ends of its ranges. */
  joined: ReadonlySet<string>;
}
const CONDITIONAL = /^[وف]?(?:اذا|عندما|لو|if|when)$/u;
/** «فإن», «فإنهما»: where what follows from the condition starts. */
const FOLLOWS = /^(?:ف(?:ان|انه|انها|انهما|انهم|هو|هي|هما|هم)|then)$/u;
const symbolsIn = (pieces: readonly Piece[]) =>
  new Set(
    pieces.flatMap((piece) =>
      piece.kind === 'name' || piece.kind === 'variable' ? [piece.text] : [],
    ),
  );

function statementIn(pieces: readonly Piece[]): Statement | null {
  const isWord = (piece: Piece, form: RegExp) => piece.kind === 'word' && form.test(piece.text);
  const conditions = pieces.flatMap((piece, at) => (isWord(piece, CONDITIONAL) ? [at] : []));
  const joined = union(alternativesOf(pieces), ledOf(pieces));
  const rest = { names: symbolsIn(pieces), denied: deniedIn(pieces), joined };
  if (conditions.length === 0) return { words: toldIn(pieces), condition: 0, ...rest };
  // «إذا وفقط إذا», or a condition inside another: which depends on which is not read here.
  if (conditions.length > 1) return null;
  const [at] = conditions;
  const before = toldIn(pieces.slice(0, at));
  if (before.length > 0) {
    // «… متطابقتان إذا كانتا متقابلتين»: the condition is printed last and comes first.
    const condition = toldIn(pieces.slice(at! + 1));
    return { words: [...condition, ...before], condition: condition.length, ...rest };
  }
  const then = pieces.findIndex((piece, index) => index > at! && isWord(piece, FOLLOWS));
  if (then < 0) return null;
  const condition = toldIn(pieces.slice(at! + 1, then));
  return {
    words: [...condition, ...toldIn(pieces.slice(then + 1))],
    condition: condition.length,
    ...rest,
  };
}

/** The furniture a parsed box opens with, before what it states. */
const BOX_WORDS =
  /(?<!\p{L})(?:اضف الي\s+مطو\p{L}{2,3}|مفهوم اساسي|(?:ال)?نظري(?:ه|ات)|(?:ال)?مسلم(?:ه|ات)|(?:ال)?(?:مثال|امثله)|التعبير اللفظي)(?!\p{L})\s*:?/gu;
/** «التعبير اللفظي: …»: a label an option can be quoted with. */
const BOX_LABEL = new RegExp(`^\\s*${BOX_WORDS.source.replace(/\\s\*:\?$/u, '')}\\s*:`, 'u');
/** «نظريات الزاوية القائمة» heads a list. Each theorem of it holds by itself. */
const HEADS_A_LIST = /(?<!\p{L})(?:ال)?(?:نظريات|مسلمات)(?!\p{L})/u;
/** What a title never says: with one of these the words before it are part of a statement. */
const STATES = /(?<!\p{L})(?:اذا|عندما|لو|حيث|[وف]?ان|لا|ليس|ليست|غير|كل|جميع)(?!\p{L})/u;
function boxEnd(text: string): number {
  let from = 0;
  for (const match of text.matchAll(BOX_WORDS)) {
    const title = text.slice(from, match.index).trim();
    if (from === 0 ? title !== '' : title.split(/\s+/u).length > 3 || STATES.test(title)) break;
    from = match.index + match[0].length;
  }
  return from;
}

/** «1.9 … 1.10 …»: the numbers of theorems, told from decimals by following one another. */
function atTheoremNumbers(line: string): string {
  const found = [...line.matchAll(/(?<![\d.\p{L}])(\d+)\.(\d+)(?![\d.])(?=\s|$)/gu)];
  const follows = found.every(
    (match, at) =>
      at === 0 ||
      (match[1] === found[at - 1]![1] && Number(match[2]) === Number(found[at - 1]![2]) + 1),
  );
  if (found.length < 2 || !follows) return line;
  return found.reduceRight(
    (text, match) => `${text.slice(0, match.index)}\n${text.slice(match.index + match[0].length)}`,
    line,
  );
}

/**
 * «هذه الزوايا …», «وهما …», «ويكونان …»: about something the sentence before it named. Read
 * alone it would leave out what it holds of. A verb of two or more comes after its subject.
 */
const LEANS_BACK =
  /^\s*[وف]?(?:هذ\p{L}*|هات(?:ان|ين)|تلك|ذلك|هو|هي|هما|هم|[يت]\p{L}{2,}(?:ان|ون))(?!\p{L})/u;

/** Words that say when a statement holds, wherever in its sentence they stand. */
const LIMITS =
  /(?<!\p{L})[وف]?(?:ذلك|اذا|عندما|لو|(?:ال|ب)?شرط|حيث|بحيث|فقط|طالما|مادام|بفرض|كلما)(?!\p{L})/u;
/** «في المثلث القائم، …», «لكل زاوية، …»: what follows the comma holds only under it. */
const OPENS_UNDER = /^\s*[وف]?(?:اذا|عندما|لو|حيث|بما|في|عند|لكل|لاي|من|بفرض|بشرط|كلما)(?!\p{L})/u;
/**
 * Every statement of a line, wherever the parse printed it: a box can hold several theorems on
 * one line, each with its example. An example speaks of its own figure and states nothing.
 */
function statementsOf(line: string): Statement[] {
  return (
    atTheoremNumbers(line)
      .replace(/(?<!\p{L})مثال\s*:/gu, '\nمثال:')
      // «… متكاملتان. وذلك إذا …»: the full stop does not end what is said.
      .replace(/\.\s*(?=[وف]?(?:ذلك|(?:ال|ب)?شرط)(?!\p{L}))/gu, ', ')
      .split(/\n|(?<=[.?!])(?!\d)/u)
      .filter((sentence) => !/^\s*مثال\s*:/u.test(sentence))
      .flatMap((sentence, index) => {
        const from = boxEnd(sentence);
        const heading = sentence.slice(0, from);
        // A box inside the text with a subject of its own: what it holds of is not repeated.
        const isUnder = toldIn(piecesOf(heading)).some(({ said }) => isAnchor(said));
        if (isUnder && !HEADS_A_LIST.test(heading)) return [];
        const text = sentence.slice(from);
        // «…، والمستقيمان …» states another thing. «…، وكانتا …» goes on with the same one, and
        // «…، وذلك إذا …» says when it holds: such a sentence is never cut.
        const cut = OPENS_UNDER.test(text) ? [text] : text.split(/,(?=\s*و(?!كان))/u);
        const parts = cut.slice(1).some((part) => LIMITS.test(part)) ? [text] : cut;
        const own = parts.filter((part, at) => at === 0 || /^\s*و(?:ال|لل)/u.test(part));
        // The sentence whole as well: an answer can say all of it.
        const all = parts.length > 1 ? [text, ...own] : own;
        return all.map((part) => ({ part, opens: index === 0 }));
      })
      .filter(({ part }) => !LEANS_BACK.test(part))
      .flatMap(({ part, opens }) => {
        const statement = statementIn(piecesOf(part));
        return statement ? [{ ...statement, opens }] : [];
      })
  );
}

const HAS_ARTICLE = /^(?:[وف]?[بكل]?ال|[وف]?لل)/u;
/** «تكون قائمة»: what follows is said of the thing, not what the thing is. */
const SAYS_OF = /^[وف]?(?:[يت]كون(?:ان|ون)?|هو|هي|هما|هم|[يت]صبح|is|are)$/u;
/**
 * How a stem says each mathematical word: `given`, when it says which thing is meant
 * («الزوايا القائمة», «مستقيمين متوازيين», «إذا كانتا قائمتين»), or `said`, when it says it
 * of the thing («أي الزوايا قائمة؟», «متى تكون قائمة؟»). A converse gives what the statement
 * says, and asks for what the statement gives.
 */
interface Role {
  said: Said;
  role: 'given' | 'said' | 'free';
}
function rolesIn(stem: readonly Piece[]): Role[] {
  let supposed = false;
  return stem.flatMap((piece, at): Role[] => {
    if (piece.kind === 'stop') supposed = false;
    if (piece.kind !== 'word') return [];
    if (CONDITIONAL.test(piece.text)) supposed = true;
    else if (ASKS.test(piece.text)) supposed = false;
    const said = saidBy(piece.text, stem[at - 1]);
    if (!said || !isAnchor(said) || isObject(said)) return [];
    if (supposed || HAS_ARTICLE.test(piece.text)) return [{ said, role: 'given' }];
    // Back over the other words said of the same thing: «زاويتين متكاملتين متطابقتين».
    let index = at - 1;
    const wordAt = (from: number) => {
      const before = stem[from];
      return before?.kind === 'word' ? before.text : '';
    };
    const isLike = (text: string) => {
      const other = text === '' ? null : saidBy(text, undefined);
      return other !== null && isAnchor(other) && !isObject(other) && !HAS_ARTICLE.test(text);
    };
    while (isLike(wordAt(index))) index -= 1;
    const thing = wordAt(index);
    if (SAYS_OF.test(thing)) return [{ said, role: 'said' }];
    const noun = thing === '' ? null : saidBy(thing, undefined);
    if (!noun || !isObject(noun)) return [{ said, role: 'free' }];
    const isOf = HAS_ARTICLE.test(thing) || SAYS_OF.test(wordAt(index - 1));
    return [{ said, role: isOf ? 'said' : 'given' }];
  });
}

const isName = (said: Said) => 'term' in said && said.term.startsWith('@');
/** Words of a statement a question loses nothing by leaving out: it holds of all of them. */
const isLoose = ({ said }: Told) =>
  ('stems' in said && said.stems.includes('جميع')) ||
  ('term' in said && (said.term === 'value' || said.term === 'number'));

/**
 * Whether a question and its right option say this statement, whole and the right way round.
 * The stem gives what the statement is about and all it depends on, and the right option says
 * its end, or says it whole. Or the stem says its end and asks what that is true of.
 */
function statesIt(
  { words, condition, names, denied, joined }: Statement,
  stem: readonly Piece[],
  right: readonly Piece[],
  title: readonly Said[],
): boolean {
  const [asked, answer] = [toldIn(stem), toldIn(right)];
  const subject = words.findIndex(({ said }) => isAnchor(said) && !isObject(said));
  const about = subject >= 0 ? subject : words.findIndex(({ said }) => isAnchor(said));
  if (about < 0 || answer.length === 0) return false;
  const all = words.map(({ said }) => said);
  // «الزوايا متطابقة» of some angles named before it: it says nothing past its subject.
  const saysMore = words.some(
    (word, at) => at > about && !isLoose(word) && !isObject(all[at]!) && !isName(all[at]!),
  );
  if (!saysMore) return false;
  const says = [...alternativesOf(stem), ...ledOf(stem), ...alternativesOf(right), ...ledOf(right)];
  if (!sameSet(new Set(says), joined)) return false;
  const [inStem, inAnswer] = [asked, answer].map((told) =>
    all.map((said) =>
      holds(
        told.map((entry) => entry.said),
        said,
      ),
    ),
  ) as [boolean[], boolean[]];

  // Nothing beside the statement: no word of another one, no name, no negation of its own.
  const counts = all.some(
    (said, at) => inAnswer[at] && 'term' in said && /^(?:number-|=)/u.test(said.term),
  );
  // The title is said whole or not at all: a part of it can be another statement's subject.
  const isTitled =
    title.length > 0 &&
    title.every((said) =>
      holds(
        asked.map((entry) => entry.said),
        said,
      ),
    );
  const known = [
    ...all,
    ...(isTitled ? title : []),
    ...PUT_WITH,
    ...(counts ? [{ term: 'count' }] : []),
  ];
  if (!asked.every(({ said }) => holds(known, said))) return false;
  if (!answer.every(({ said }) => holds(all, said))) return false;
  // «الزاويتان ∠1 و∠2 …»: what is so of one figure is no rule, so its names are said too.
  if (!sameSet(union(symbolsIn(stem), symbolsIn(right)), names)) return false;
  const denies = [...deniedIn(stem), ...deniedIn(right)];
  if (!denies.every((said) => holds(denied, said)) || !denied.every((said) => holds(denies, said)))
    return false;
  if (!words.every((word, at) => inStem[at] || inAnswer[at] || isLoose(word))) return false;

  const roles = rolesIn(stem);
  const roleOfWord = (said: Said) =>
    roles.filter((entry) => holds([entry.said], said)).map(({ role }) => role);
  // «متطابقة» says it of the thing. «المتطابقة» says which thing is meant.
  const sameForm = (told: readonly Told[], at: number) =>
    told
      .filter(({ said }) => holds([said], all[at]!))
      .every(({ text }) => HAS_ARTICLE.test(text) === HAS_ARTICLE.test(words[at]!.text));
  const matters = (at: number) => !isLoose(words[at]!);
  /** A thing named in the stem may be named again in the answer. */
  const answered = words.flatMap((_, at) =>
    inAnswer[at] && !(isObject(all[at]!) && inStem[at]) ? [at] : [],
  );
  if (answered.length === 0) return false;
  // Its names in its own order, over the stem and the answer: «من B إلى A» is another one.
  const inPlace = (told: readonly Told[]) => {
    let place = -1;
    return told.every(({ said }) => {
      if (!isName(said)) return true;
      place = all.findIndex((other, at) => at > place && holds([other], said));
      return place >= 0;
    });
  };
  if (!inPlace(asked) || !inPlace(answer)) return false;

  const isGiven = roleOfWord(all[about]!).includes('given') || (subject < 0 && inStem[about]!);
  const isWhole = words.every((word, at) => inAnswer[at] || isLoose(word));
  if (!isWhole && !inPlace([...asked, ...answer])) return false;
  // «مدى الدالة هو …» is not about the function: what stands before the subject is said too.
  const isWhollyGiven =
    isGiven &&
    words
      .slice(0, about)
      .every(
        (word, at) =>
          inStem[at] || isLoose(word) || (at === 0 && /^[وف]?ي\p{L}{2}/u.test(word.text)),
      );
  if (isWhole) {
    // Said whole, in its own order: «جميع الزوايا المتطابقة قائمة» is another statement.
    const whole = statementIn(right);
    const said = whole?.words.map((entry) => entry.said);
    // «الزاويتان متكاملتان ومتطابقتان وقائمتان» says as a fact what was only supposed.
    const supposed = (whole?.words ?? []).slice(0, whole?.condition).map((entry) => entry.said);
    const keepsCondition = words.slice(0, condition).every((word) => {
      if (isLoose(word) || isObject(word.said) || holds(supposed, word.said)) return true;
      const saysWhich = answer.some(
        (entry) => holds([entry.said], word.said) && HAS_ARTICLE.test(entry.text),
      );
      return saysWhich || roleOfWord(word.said).includes('given');
    });
    let place = -1;
    const placed = new Set<number>();
    const isInOrder =
      said !== undefined &&
      said.every((entry) => {
        place = all.findIndex((other, at) => at > place && holds([other], entry));
        placed.add(place);
        return place >= 0;
      }) &&
      words.every((word, at) => placed.has(at) || isLoose(word));
    return isInOrder && keepsCondition && (isWhollyGiven || isTitled);
  }

  const [first, last] = [Math.min(...answered), Math.max(...answered)];
  const from = (start: number, end: number) =>
    words.map((_, at) => at).filter((at) => at >= start && at < end && matters(at));
  const isEnd =
    first > about &&
    first >= condition &&
    from(first, words.length).every((at) => inAnswer[at] || isObject(all[at]!)) &&
    from(0, first).every((at) => inStem[at]) &&
    from(first, words.length).every((at) => sameForm(answer, at));
  if (isEnd)
    return (
      isGiven &&
      from(0, first).every((at) => {
        const said = roleOfWord(all[at]!);
        return (
          !said.includes('said') && (at >= condition || said.length === 0 || said.includes('given'))
        );
      })
    );

  // «أي المستقيمات لها الميل نفسه؟» «المتوازية»: the statement, asked for what it is about.
  const opens = stem.findIndex(
    (piece) => piece.kind === 'word' && /^[وف]?(?:اي|which)$/u.test(piece.text),
  );
  const thing = opens < 0 ? undefined : stem[opens + 1];
  const asksWhich =
    thing?.kind === 'word' &&
    HAS_ARTICLE.test(thing.text) &&
    isObject(saidBy(thing.text, undefined) ?? { stems: [] }) &&
    !stem.some((piece) => piece.kind === 'word' && CONDITIONAL.test(piece.text));
  return (
    asksWhich &&
    condition === 0 &&
    last >= about &&
    from(0, last + 1).every((at) => inAnswer[at] || isObject(all[at]!)) &&
    from(0, last + 1).every((at) => !inStem[at] || isObject(all[at]!)) &&
    from(last + 1, words.length).length > 0 &&
    from(last + 1, words.length).every((at) => inStem[at] && sameForm(asked, at)) &&
    sameForm(answer, about)
  );
}

/**
 * Whether what is asked is something the passage teaches, and not only words it mentions:
 * together the question and its right option say one of its statements (`statesIt`). Under a
 * title the statement has to be on the title's subject. Without one each speaks for itself.
 */
function isTaughtIn(passage: string, stem: readonly Piece[], right: readonly Piece[]): boolean {
  const plain = plainMath(passage);
  // What is supposed first, or printed as wrong, is said of nothing by itself.
  if (SUPPOSES.test(plain) || DENIES.test(plain)) return false;
  const lines = plain.split('\n').filter((line) => line.trim() !== '');
  const anchorsOf = (line: string) => toldIn(piecesOf(line)).map(({ said }) => said);
  const first = lines.findIndex((line) => anchorsOf(line).some(isAnchor));
  if (first < 0) return false;
  const isTitle =
    first < lines.length - 1 &&
    !/[.?!:]\s*$/u.test(lines[first]!) &&
    !STATES.test(lines[first]!) &&
    !OPENS_UNDER.test(lines[first]!);
  // A line can end inside a sentence, so only a full stop or a number of a theorem ends one:
  // what the line before says can be its condition. A title can share the line of its text.
  // An example goes on under its line, up to the next heading or number of a theorem.
  const joined = lines
    .slice(isTitle ? first + 1 : first)
    .map((line) => (isHeading(line) ? `\n${line}` : line.replace(EXAMPLE, ' مثال: ')))
    .join(' ');
  const text = atTheoremNumbers(joined)
    .split('\n')
    .map((part) => part.replace(/(?<!\p{L})مثال\s*:.*$/u, ''))
    .join('\n');
  const from = isTitle ? 0 : boxEnd(text);
  const heading = isTitle ? lines[first]! : text.slice(0, from);
  const title = HEADS_A_LIST.test(heading) ? [] : anchorsOf(heading.replace(BOX_WORDS, ' '));
  const own = title.filter((said) => isAnchor(said) && !isObject(said));
  const things = title.filter(isAnchor);
  const isOnTitle = ({ words }: Statement) => {
    const says = words.map(({ said }) => said);
    return own.length > 0
      ? own.some((said) => holds(says, said))
      : things.every((said) => holds(says, said));
  };
  return statementsOf(text.slice(from)).some(
    (statement) =>
      isOnTitle(statement) && statesIt(statement, stem, right, statement.opens ? title : []),
  );
}

// ── Whether it asks one whole statement ─────────────────────────────────────────────

/** A heading that names one statement: «خاصية التماثل للتطابق», «تعريف المضلعات المتطابقة». */
const NAMES_ONE = /^(?:ال)?(?:خاصيه|نظريه|مسلمه|قانون|قاعده|تعريف|اختبار|مبدا)(?!\p{L})/u;
const EXAMPLE = /^\s*(?:\d+\s+)?(?:ال)?(?:مثال|امثله|نموذج)(?!\p{L})/u;
/** «عبارة غير صحيحة»: what follows is printed as wrong. */
const DENIES = /(?<!\p{L})(?:غير\s+صحيح(?:ه)?|خاطيه?)(?!\p{L})/u;
/** A sentence about the book, its pictures or its exercises. */
const ABOUT_BOOK =
  /(?<!\p{L})(?:[وفبلك]?(?:ال)?(?:مثال|امثله|درس|سوال|اسيله|جدول|صفحه|تمارين)|مطويتك|ادناه|اعلاه|سابقا|درست|درستها|ستبرهن|سوف|لاحظ|يمكنك|المجاور|الشكل\s+\d)(?!\p{L})/u;
/** What the book tells its reader to do, at the head of a sentence. */
const TELLS_READER =
  /^[وف]?(?:بين|تذكر|انظر|اكمل|ادرس|تامل|راجع|اقرا|ضع|صل|املا|لون|قس|اعد|استعن|ابحث|تخيل|فكر|هل)$/u;
const IS_COPULA = /^(?:كان|كانت|[يت]كون)$/u;
/** «كانتا»: the verb with its two things in it. */
const COPULA_OF_TWO = /^(?:كانا|كانتا|[يت]كونا)$/u;

/** One statement of a passage as it is printed, and the heading it stands under. */
interface Whole {
  marks: string[];
  heading: string[] | null;
  isNamed: boolean;
  /** A sentence that ended, or one that says what follows from what. */
  isClosed: boolean;
  /** Its title says more than it does, so a question that does not name the title loses it. */
  isScoped: boolean;
  /** The words of its passage with a pronoun: «زواياه». */
  owners: ReadonlySet<string>;
  wording: Wording;
  condition: string[] | null;
  result: string[] | null;
  /** «إذا وفقط إذا»: it holds the other way too. */
  bothWays: boolean;
}
type Part =
  /** `isInline`: it is printed on the line of a statement, not on its own. */
  | { kind: 'heading'; marks: string[]; isNamed: boolean; isInline: boolean }
  | { kind: 'sentence'; text: string; isClosed: boolean; isNumbered: boolean; isOut: boolean };

const RELATES = /[=<>≤≥≠≅∼∥⊥]/u;
const isHeading = (line: string) =>
  NAMES_ONE.test(line) &&
  line.split(/\s+/u).length <= 8 &&
  !/[.?!]/u.test(line) &&
  !RELATES.test(line) &&
  !STATES.test(line);

/** «… إذا وفقط إذا كان»: a line that ends on a joint goes on in the next one, or lost its end. */
const GOES_ON =
  /(?:[:,=+×/<>≤≥≠≅∼-]|(?<!\p{L})[وف]?(?:و|او|كان|كانت|كانا|كانتا|[يت]كون|حيث|بحيث|فان|فانه|فانها|فانهما|ان|هو|هي|هما|من|الي|في|علي|عن|بين|مع|اذا|عندما|التي|الذي|مثل|لان|[يت]ساوي))\s*$/u;

/** The headings and the sentences of a passage in their order, without its examples. */
function partsOf(passage: string): Part[] {
  const parts: Part[] = [];
  let pending = '';
  /** Inside an example that takes the lines under it, or under what is supposed or denied. */
  let [isExample, isOut] = [false, false];
  const heading = (text: string, isNamed: boolean, isInline = false) => {
    parts.push({ kind: 'heading', marks: wordsOfFact(text), isNamed, isInline });
    [isExample, isOut] = [false, false];
  };
  const flush = () => {
    const text = pending;
    pending = '';
    for (const whole of text.split(/(?<=[.?!])(?!\d)/u)) {
      let sentence = whole.trim();
      if (sentence === '') continue;
      if (EXAMPLE.test(sentence)) {
        isExample = true;
        return;
      }
      let isNumbered = false;
      const numbered = () => {
        const bare = sentence.replace(/^\(\s*\d{1,2}\s*\)\s*/u, '');
        isNumbered ||= bare !== sentence;
        sentence = bare;
      };
      numbered();
      const [, name, rest] =
        /^(\p{L}+(?:\s+\p{L}+){1,4}?)\s*((?:\(\s*1\s*\)|اذا(?!\p{L})).*)$/u.exec(sentence) ?? [];
      if (name && isHeading(name)) {
        heading(name, true, true);
        sentence = rest!;
        numbered();
      }
      if (isHeading(sentence)) {
        heading(sentence, true, true);
        continue;
      }
      if (SUPPOSES.test(sentence) || DENIES.test(sentence)) isOut = true;
      parts.push({
        kind: 'sentence',
        text: sentence.replace(/[.\s]+$/u, ''),
        isClosed: /\.$/u.test(sentence),
        isNumbered,
        isOut,
      });
    }
  };
  // «…. وذلك إذا …»: the full stop does not end what is said.
  const text = plainMath(passage).replace(/\.\s*(?=[وف]?(?:ذلك|(?:ال|ب)?شرط)(?!\p{L}))/gu, ', ');
  const printed = text.split('\n').flatMap((line) =>
    atTheoremNumbers(line)
      .split('\n')
      .map((part, index) => ({ line: part.trim(), isNext: index > 0 })),
  );
  const lines = printed.map(({ line }) => line);
  printed.forEach(({ line, isNext }, at) => {
    if (isNext) {
      flush();
      isExample = false;
    }
    if (line === '' && GOES_ON.test(pending)) return;
    if (line === '' || /^(?:اضف الي(?: مطو\p{L}{2,3})?|مطو\p{L}{2,3}|[\d.]+)$/u.test(line))
      return flush();
    // «النظرية 3.4»: a number names nothing a question can ask for, and starts a new box.
    if (/^(?:ال)?(?:نظريه|مسلمه|نتيجه)\s+[\d.]+$/u.test(line)) {
      flush();
      [isExample, isOut] = [false, false];
      return;
    }
    // An example goes on under its line, up to the next heading or number of a theorem.
    if (EXAMPLE.test(line)) {
      flush();
      isExample = true;
      return;
    }
    if (isHeading(line)) {
      flush();
      return heading(line, true);
    }
    if (isExample) return;
    const own = line.slice(boxEnd(line)).trim();
    if (own === '') return flush();
    const isTitle =
      parts.length === 0 &&
      pending === '' &&
      own.split(/\s+/u).length <= 8 &&
      !/[.?!:]$/u.test(own) &&
      ![RELATES, STATES, OPENS_UNDER, DENIES, SUPPOSES].some((form) => form.test(own)) &&
      lines.slice(at + 1).some((next) => next !== '') &&
      !wordsOfFact(own).some((mark) => REFERS_ON.test(mark)) &&
      // «المستقيمان المتعامدان» over «على مستقيم ثالث …»: one sentence on two lines.
      !isParticle(wordsOfFact(lines.slice(at + 1).find((next) => next !== '') ?? '')[0] ?? '');
    if (isTitle) return heading(own, false);
    pending += ` ${own}`;
    if (/[.?!]$/u.test(own)) flush();
  });
  flush();
  return parts;
}

/** A word or a sign of a text as what it says: «△» is a triangle, «≅» is «يطابق». */
const SIGNS: Readonly<Record<string, string>> = {
  '△': 'triangle',
  '∠': 'angle',
  '∥': 'parallel',
  '⊥': 'perpendicular',
};
const saidByMark = (mark: string): Said | null =>
  SIGNS[mark] ? { term: SIGNS[mark]! } : saidBy(mark, undefined);
/**
 * Whether a sentence stands under a title that narrows it: «المثلث القائم» over «الزاويتان
 * الحادتان متتامتان». Read alone it would hold of everything. «تصنيف المثلثات» narrows nothing.
 */
function isUnderMore(parts: readonly Part[], at: number, marks: readonly string[]): boolean {
  const told = marks.flatMap((mark) => saidByMark(mark) ?? []);
  const isSaid = (mark: string) => {
    const said = saidByMark(mark);
    return said === null || holds(told, said);
  };
  const isThing = (mark: string) => {
    const said = saidByMark(mark);
    // «المثلث», «المتوازية». «صيغة الميل» and «خاصية الجمع» name a quantity or an operation.
    if (said === null || !('term' in said)) return false;
    return OBJECTS.has(said.term) || SHOWN_BY_FIGURE.has(said.term);
  };
  const headings = parts.map((part, index) => ({ part, index }));
  const before = headings.filter(({ part, index }) => part.kind === 'heading' && index < at);
  const after = headings.find(({ part, index }) => part.kind === 'heading' && index > at);
  return [
    ...before.filter(({ part }) => part.kind === 'heading' && !part.isNamed),
    before.at(-1),
    after,
  ]
    .flatMap((entry) => (entry?.part.kind === 'heading' ? [entry.part] : []))
    .filter(({ marks: title }) => !IS_FOR.test(title[0] ?? ''))
    .some(({ marks: title }) =>
      title.some((mark, index) => {
        // «المضلع المنتظم»: the second word says which of them.
        const isKind = /^ال/u.test(mark) && /^ال/u.test(title[index - 1] ?? '');
        return (isKind || isThing(mark)) && !isSaid(mark);
      }),
    );
}

/** What a sentence depends on and what follows, or null when it is not one plain «إذا». */
function splitIf(marks: readonly string[]): Pick<Whole, 'condition' | 'result' | 'bothWays'> {
  const nothing = { condition: null, result: null, bothWays: false };
  const conditions = marks.flatMap((mark, at) => (CONDITIONAL.test(mark) ? [at] : []));
  const follows = marks.flatMap((mark, at) => (FOLLOWS.test(mark) ? [at] : []));
  const [first, second] = conditions;
  if (first === undefined) return nothing;
  const split = (result: readonly string[], condition: readonly string[], bothWays = false) => ({
    condition: withoutPauses(condition),
    result: withoutPauses(result),
    bothWays,
  });
  const between = withoutPauses(marks.slice(first + 1, second)).join(' ');
  if (conditions.length === 2 && /^و?فقط$/u.test(between) && follows.length === 0 && first > 0)
    return split(marks.slice(0, first), marks.slice(second! + 1), true);
  if (conditions.length > 1) return nothing;
  if (first === 0 && follows.length === 1) {
    const [then] = follows as [number];
    const pronoun = /^ف(?:ان)?(ها|هما|هم|ه|هو|هي)$/u.exec(marks[then]!)?.[1];
    return split([...(pronoun ? [pronoun] : []), ...marks.slice(then + 1)], marks.slice(1, then));
  }
  if (first === 0 || follows.length > 0) return nothing;
  const result = withoutPauses(marks.slice(0, first)).filter((mark) => !/^و?ذلك$/u.test(mark));
  return split(result, marks.slice(first + 1));
}

/** Whether each «عناصرهما», «زواياه» comes after the thing it belongs to. */
const namesItsOwners = (marks: readonly string[], owners: ReadonlySet<string>) =>
  marks.every((mark, at) => {
    if (!owners.has(mark)) return true;
    const before = marks.slice(0, at);
    const isPair = mark.endsWith('هما') && before.some((word) => /(?:ان|ين)$/u.test(word));
    return isPair || before.some((word) => HAS_ARTICLE.test(word) || /^[A-Z]+$/u.test(word));
  });

/** Every statement a passage prints for itself, whole, with the heading that names it. */
function wholesOf(passage: string): Whole[] {
  const parts = partsOf(passage);
  const owners = ownersIn(passage);
  const wording = wordingOf(passage, true);
  // «عبارة. خاصية …»: a parse can print each heading after its statements. Only what stands
  // before the first one or behind the last tells which way it is. With a statement at both
  // ends, or at neither, no statement is read as named by any of them. A box that opens with a
  // sentence of its own and lost its last statement looks the same, so they come after only
  // where each stands on a statement's line, the first of them right behind one.
  const isName = (part: Part) => part.kind === 'heading' && part.isNamed;
  const isSentence = ({ kind }: Part) => kind === 'sentence';
  const [first, last] = [parts.findIndex(isName), parts.findLastIndex(isName)];
  const isAhead = first >= 0 && parts.slice(0, first).some(isSentence);
  const isBehind = first >= 0 && parts.slice(last + 1).some(isSentence);
  const opening = parts[first - 1];
  const isAfter =
    opening?.kind === 'sentence' &&
    (RELATES.test(opening.text) || STATES.test(opening.text)) &&
    parts.every((part) => part.kind === 'sentence' || !part.isNamed || part.isInline);
  const step = isAhead ? 1 : -1;
  const headingOf = (at: number) => {
    // A plain title stands over the sentence right under it, whatever comes later.
    const above = parts[at - 1];
    if (first < 0) return above?.kind === 'heading' ? above : null;
    if (isAhead === isBehind || (isAhead && !isAfter)) return null;
    for (let index = at + step; parts[index]; index += step) {
      const beside = parts[index]!;
      if (beside.kind === 'heading') return beside;
      const [near, own] = [beside, parts[at]!];
      if (!near.isNumbered || own.kind === 'heading' || !own.isNumbered) return null;
    }
    return null;
  };
  return parts.flatMap((part, at): Whole[] => {
    if (part.kind === 'heading' || part.isOut) return [];
    const whole = marksOf(part.text).map((mark, index) =>
      index === 0 ? mark.replace(/^و(?=\p{L}{4})/u, '') : mark,
    );
    const bare = withoutPauses(whole);
    const leans =
      LEANS_BACK.test(part.text) || bare.some((mark) => POINTS_BACK.test(mark) && mark !== 'حيث');
    const isOwned = namesItsOwners(bare, owners);
    const isAbout = ABOUT_BOOK.test(part.text) || part.text.includes('?');
    const isTold = [ASKS, ASKS_ASIDE, USES, TELLS_READER].some((form) => form.test(bare[0] ?? ''));
    const asks = isTold || bare.some((mark) => REFERS_ON.test(mark));
    const isHalf = GOES_ON.test(part.text);
    if (leans || !isOwned || isAbout || asks || isHalf || bare.length < 2) return [];
    const heading = headingOf(at);
    const says = (mark: string) => {
      const said = isWritten(mark) ? saidBy(mark, undefined) : null;
      return RELATES.test(mark) || (said !== null && isAnchor(said));
    };
    const isNamed = heading?.isNamed === true;
    // «△ABC ≅ △HJK» alone is so of one figure. Under the name of a property it states it.
    if (!isNamed && (!bare.some(says) || !bare.some(isWritten))) return [];
    // «…، حيث m ميل المستقيم»: what the letters of a statement stand for is said beside it.
    const naming = whole.findIndex(
      (mark, index) =>
        mark === PAUSE && whole[index + 1] === 'حيث' && /^[A-Za-z]$/u.test(whole[index + 2] ?? ''),
    );
    return [whole, ...(naming > 0 ? [whole.slice(0, naming)] : [])].map((marks) => {
      const parted = splitIf(marks);
      return {
        marks: withoutPauses(marks),
        heading: heading?.marks ?? null,
        isNamed,
        isClosed: part.isClosed || parted.condition !== null,
        isScoped: isUnderMore(parts, at, bare),
        owners,
        wording,
        ...parted,
      };
    });
  });
}

const NOUN = '(?:عباره|العبارات|عبارات|جمله|الجمل|متباينه|المتباينات|معادله|المعادلات|علاقه)';
const LISTED = '(?: (?:مما|فيما) (?:ياتي|يلي)| (?:من (?:العبارات|الجمل) )?(?:الاتيه|التاليه))?';
const TRUE_ONE = `(?:اي ${NOUN}${LISTED}(?: تكون)? (?:صحيحه|الصحيحه)|اي مما (?:ياتي|يلي) (?:صحيح|صحيحه)|ما العباره الصحيحه)`;
const FOLLOWING =
  '(?:ماذا (?:نستنتج|تستنتج|ينتج|يمكن ان نستنتج)|ما الذي (?:نستنتجه|تستنتجه|ينتج|يمكن استنتاجه)|ما النتيجه|ما الاستنتاج الصحيح|فان(?:ه|ها|هما|هم)?)';
/** «أي عبارة صحيحة؟»: any true statement answers it. */
const ASKS_TRUE = new RegExp(`^(?:${TRUE_ONE}|${FOLLOWING})$`, 'u');
/** «ما نوعهما؟», «ما نوع كل منهما؟»: what follows is said of the things just given. */
const ASKS_KIND = /^ما نوع(?:هما|ها|ه|هم| (?:كل )?(?:منهما|منها|منهم)| هاتين الزاويتين)$/u;
const ASKS_BETWEEN = /^ما العلاقه بين (.+)$/u;
const ASKS_TEXT_OF = /^(?:ما الذي|ماذا|علي ماذا|علام) تنص (?:عليه )?(.+)$/u;
const ASKS_ONE_OF = new RegExp(`^اي ${NOUN}${LISTED} (?:تصف|تمثل|تعبر عن|توضح|تنص علي) (.+)$`, 'u');
const ASKS_DEFINITION = /^(?:ما|ماذا) (?:هو )?(?:تعريف|معني|[يت]عني) (.+)$/u;
const ASKS_WHAT = /^ما (?:هو |هي )?(?:نص )?(.+)$/u;
/** «ما الخاصية التي تنص على أن …؟», «… التي تمثلها العبارة …؟»: the name of a statement. */
const ASKS_NAME =
  /^(?:ما|اي) (?:ال)?(?:خاصيه|نظريه|مسلمه) (?:التي )?(?:تنص علي (?:انه|ان)|تمثلها(?: العباره)?|تبرر(?: ان| العباره)?|تعني(?: ان)?|تقول ان) (.+)$/u;
/** «ماذا نعرف عن …؟», «ما العلاقة بين …؟»: what a statement says of its subject. */
const ASKS_OF =
  /^(?:ماذا نعرف عن|ما الذي نعرفه عن|ما العلاقه بين|بم تتصف|ما صفه|ماذا تكون|ماذا يكون) (.+)$/u;

/** A stem as what it gives, the heading it names beside its question, and what it asks for. */
interface Request {
  given: string[] | null;
  by: string | null;
  asks: string;
}
function requestOf(stem: string): Request | null {
  let marks = marksOf(plainMath(stem).replace(QUESTION_LABEL, ''));
  let by: string | null = null;
  // «وفق اختبار الخط الرأسي، …», «… بحسب خاصية التماثل للتطابق؟»
  const isBy = (mark: string | undefined) => /^(?:وفق|بحسب|حسب|بموجب|ب?استعمال)$/u.test(mark ?? '');
  const pause = marks.indexOf(PAUSE);
  if (isBy(marks[0]) && pause > 1) {
    by = marks.slice(1, pause).join(' ');
    marks = marks.slice(pause + 1);
  } else {
    const at = marks.findLastIndex(isBy);
    if (at > 1 && at < marks.length - 1) {
      by = withoutPauses(marks.slice(at + 1)).join(' ');
      marks = marks.slice(0, at);
    }
  }
  if (!CONDITIONAL.test(marks[0] ?? ''))
    return { given: null, by, asks: withoutPauses(marks).join(' ') };
  const at = marks.findIndex(
    (mark, index) => index > 0 && /^ف?(?:اي|ما|ماذا|علي|علام)$/u.test(mark),
  );
  // «على» in the condition is no request: only «فعلى ماذا …» is.
  let from =
    marks[at] === 'علي' ? marks.findIndex((mark) => /^ف(?:اي|ما|ماذا|علي)$/u.test(mark)) : at;
  // «إذا كان …، فإن:»
  if (from < 0 && FOLLOWS.test(marks.at(-1) ?? '')) from = marks.length - 1;
  if (from < 0) return null;
  const asks = withoutPauses(marks.slice(from)).join(' ');
  return {
    given: withoutPauses(marks.slice(1, from)),
    by,
    asks: FOLLOWS.test(asks) ? asks : asks.replace(/^ف/u, ''),
  };
}

/** One wording for «على أن يكون» and «بحيث يكون». */
const inOneFrame = (marks: readonly string[]) =>
  marks.flatMap((mark, at) => {
    if (mark === 'علي' && marks[at + 1] === 'ان') return ['بحيث'];
    return mark === 'ان' && marks[at - 1] === 'علي' ? [] : [mark];
  });
/** The parts of a condition in notation alone, in any order: «a < b, b < c». */
const partsGiven = (marks: readonly string[]) =>
  marks.some(isWritten) ? [marks.join(' ')] : marks.join(' ').split(' , ').sort();
const withoutCopula = (marks: readonly string[]) =>
  IS_COPULA.test(marks[0] ?? '') ? marks.slice(1) : [...marks];
function sameGiven(a: readonly string[], b: readonly string[], wording: Wording): boolean {
  const [mine, theirs] = [a, b].map((marks) => inOneFrame(withoutCopula(marks)));
  const inNotation = partsGiven(mine!).join('\n') === partsGiven(theirs!).join('\n');
  return alike(mine!, theirs!, wording) || inNotation;
}

/** The thing a condition is about, which «فإنهما» then means. */
function subjectOf(condition: readonly string[]): string | null {
  const isVerb = /^(?:كان|كانت|[يت]كون|تجاورت|[يت]\p{L}{3,})$/u.test(condition[0] ?? '');
  const subject = isVerb ? condition[1] : undefined;
  return isWritten(subject) ? subject! : null;
}
/** What follows in a statement, in each way its thing can be named. */
function resultsOf({ result, condition }: Whole): { marks: string[]; isFull: boolean }[] {
  if (!result || !condition) return [];
  const [head = '', ...rest] = result;
  if (/^(?:ها|هما|هم|ه|هو|هي)$/u.test(head)) {
    const subject = subjectOf(condition);
    const isPair = head === 'هما';
    const named = subject && (!isPair || /(?:ان|ين)$/u.test(subject)) ? [subject] : [];
    return [
      { marks: rest, isFull: false },
      ...(isPair ? [{ marks: ['هما', ...rest], isFull: false }] : []),
      ...named.map((thing) => ({ marks: [thing, ...rest], isFull: true })),
    ];
  }
  return [{ marks: withoutCopula(result), isFull: true }];
}

/** «لأي عددين حقيقيين مثل a, b يكون a > b»: whom it holds for, and what holds. */
function scopeOf(marks: readonly string[]): { of: string[]; says: string[] } | null {
  if (!/^ل(?:اي|كل|جميع)$/u.test(marks[0] ?? '')) return null;
  const end = marks.findIndex((mark, at) => at > 0 && !(isWritten(mark) && mark !== 'مثل'));
  if (end < 0 || end > 5) return null;
  const isSuch = marks[end] === 'مثل';
  const from = marks.findIndex((mark, at) => at >= end && /^[يت]كون$/u.test(mark));
  if (from < 0) return null;
  const names = marks.slice(isSuch ? end + 1 : end, from).filter((mark) => mark !== ',');
  const says = marks.slice(from + 1);
  // The letters that only name them have to be said again in what holds.
  return names.every((name) => /^[a-z]$/u.test(name) && says.includes(name))
    ? { of: marks.slice(1, end), says }
    : null;
}
/** The same thing said of «لعددين حقيقيين» after it, with or without their letters. */
function isSaidInScope(asked: readonly string[], result: readonly string[]): boolean {
  const scope = scopeOf(result);
  if (!scope) return false;
  const [first = '', ...more] = scope.of;
  const own = withoutCopula(asked).filter((mark) => mark !== ',');
  const names = scope.says.filter((mark) => /^[a-z]$/u.test(mark));
  return [
    [...scope.says, `ل${first}`, ...more],
    [...scope.says, 'لاي', first, ...more],
  ].some((way) => sameMarks(own, way) || sameMarks(own, [...way, ...names]));
}

/** Whether an answer to «متى …؟» is the condition the statement prints, whole. */
function isItsCondition(answer: readonly string[], whole: Whole): boolean {
  const { condition, bothWays, wording } = whole;
  if (!condition) return false;
  let own = [...answer];
  if (own.slice(0, 3).join(' ') === 'اذا وفقط اذا') {
    if (!bothWays) return false;
    own = own.slice(3);
  } else if (/^(?:اذا|عندما|بشرط)$/u.test(own[0] ?? '')) own = own.slice(1);
  if (own[0] === 'ان') own = own.slice(1);
  if (COPULA_OF_TWO.test(own[0] ?? '')) {
    const subject = IS_COPULA.test(condition[0] ?? '') ? subjectOf(condition) : null;
    const isPair = subject !== null && /(?:ان|ين)$/u.test(subject);
    return isPair && alike(own.slice(1), condition.slice(2), wording);
  }
  return sameGiven(own, condition, wording);
}

/** The heading a stem names, word for word, with or without the word «تعريف» before it. */
function isUnder({ marks, heading, isNamed, wording }: Whole, title: string): boolean {
  if (!heading) return false;
  const asked = title.split(' ');
  if (isNamed)
    return (
      alike(asked, heading, wording) ||
      (heading[0] === 'تعريف' && alike(asked, heading.slice(1), wording))
    );
  // A plain title names what its statement speaks of.
  const said = marks.flatMap((mark) => (isWritten(mark) ? (saidBy(mark, undefined) ?? []) : []));
  const words = heading.flatMap((mark) => saidBy(mark, undefined) ?? []);
  const isOnIt = words.length > 0 && words.every((word) => holds(said, word));
  return isOnIt && alike(asked, heading, wording);
}
/** «ميل المستقيم هو نسبة …»: the term, all that is said to name it, and what it means. */
function definitionIn({ marks, condition }: Whole): { term: string[]; meaning: string[] } | null {
  const at = marks.findIndex((mark) => /^ه[وي]$/u.test(mark));
  const again = marks.findLastIndex((mark) => /^ه[وي]$/u.test(mark));
  if (at < 1 || again !== at || condition || at === marks.length - 1) return null;
  if (marks.slice(0, at).some((mark) => NEGATES.test(mark))) return null;
  return { term: marks.slice(0, at), meaning: marks.slice(at + 1) };
}
const ASKS_TERM = /^(?:ماذا [يت]سمي|ما اسم|ما (?:المصطلح|الاسم) الذي (?:يعني|يصف|يطلق علي)) (.+)$/u;
/** The term with its definition, whichever of the two is asked for. */
function saysDefinition(asks: string, answer: readonly string[], whole: Whole): boolean {
  const defined = definitionIn(whole);
  if (!defined) return false;
  const { term, meaning } = defined;
  const same = (a: readonly string[], b: readonly string[]) => alike(a, b, whole.wording);
  const [, named] = ASKS_TERM.exec(asks) ?? [];
  if (named)
    return meaning.length > 2 && same(asPredicate(named.split(' ')), meaning) && same(answer, term);
  const title = [ASKS_DEFINITION, ASKS_TEXT_OF, ASKS_ONE_OF, ASKS_WHAT].flatMap(
    (form) => form.exec(asks)?.[1] ?? [],
  )[0];
  const said = /^ه[وي]$/u.test(answer[0] ?? '') ? answer.slice(1) : answer;
  return (
    title !== undefined &&
    same(title.split(' '), term) &&
    (same(said, meaning) || same(answer, whole.marks))
  );
}
/** «لهما الميل نفسه» to «ما العلاقة بين ميلي مستقيمين متوازيين؟»: its subject, then the rest. */
function saysOfSubject(asked: string, answer: readonly string[], whole: Whole): boolean {
  if (whole.condition || whole.isScoped) return false;
  const [first = '', ...rest] = asked.split(' ');
  const quantity = quantityOf(first);
  const isRepeated = answer.some(
    (mark) => quantity !== '' && quantityOf(bareOf(mark).word) === quantity,
  );
  const subjects = [[first, ...rest], ...(isRepeated ? [rest] : [])];
  const own = whole.marks.filter((mark, at) => !(at === 0 && /^(?:جميع|كل)$/u.test(mark)));
  return subjects.some((subject) => {
    const said = subject.filter((mark, at) => !(at === 0 && /^(?:جميع|كل)$/u.test(mark)));
    // «دائمًا» says the same before what is said of them and after it.
    const always = (marks: readonly string[]) =>
      marks.includes('دايما') ? [...marks.filter((mark) => mark !== 'دايما'), 'دايما'] : marks;
    return said.length > 1 && alike(always([...said, ...answer]), always(own), whole.wording);
  });
}

/** Whether the stem and an option together are one printed statement, word for word. */
function saysWhole(request: Request, answer: readonly string[], whole: Whole): boolean {
  const { given, by, asks } = request;
  const same = (a: readonly string[], b: readonly string[]) => alike(a, b, whole.wording);
  const isAll = same(answer, whole.marks);
  if (by !== null && !isUnder(whole, by)) return false;
  // A question that names the heading keeps what the heading adds.
  const isScoped = whole.isScoped && by === null;
  if (given) {
    if (!whole.condition || !sameGiven(given, whole.condition, whole.wording)) return false;
    const result = answer[0] === 'فان' ? answer.slice(1) : answer;
    const title = ASKS_TEXT_OF.exec(asks)?.[1];
    const names = (marks: readonly string[]) =>
      marks
        .filter((mark) => /^[A-Za-z]+$/u.test(mark))
        .sort()
        .join(' ');
    const [, between] = ASKS_BETWEEN.exec(asks) ?? [];
    const isOfThem = between !== undefined && names(between.split(' ')) === names(result);
    const isPlain = ASKS_TRUE.test(asks) || ASKS_KIND.test(asks) || isOfThem;
    if (!(isPlain && !isScoped) && !(title && isUnder(whole, title))) return false;
    return resultsOf(whole).some(({ marks }) => {
      if (same(result, marks)) return true;
      // «قائمة» of each of two, or «قائمتان» of both.
      const isOne = ASKS_KIND.test(asks) && result.length === 1 && marks.length === 1;
      const [mine, theirs] = [result[0] ?? '', marks[0] ?? ''].map((mark) => termOf(mark, TERMS));
      return isOne && mine !== undefined && mine === theirs;
    });
  }
  const [opens = '', ...rest] = asks.split(' ');
  if (opens === 'متي' || (opens === 'ما' && /^ال?شرط$/u.test(rest[0] ?? ''))) {
    let asked = opens === 'متي' ? rest : rest.slice(1);
    if (opens === 'ما') {
      // What is enough for it is not what it needs, unless the statement holds both ways.
      const kind = asked.findIndex((mark) => !/^و?(?:اللازم|الكافي)$/u.test(mark));
      const isNeeded = asked.slice(0, kind).some((mark) => mark.endsWith('اللازم'));
      if (kind < 0 || (isNeeded && !whole.bothWays)) return false;
      asked = asked.slice(kind);
      if (/^ل?كي$/u.test(asked[0] ?? '')) asked = asked.slice(1);
      else if (/^ل[يت]\p{L}{2}/u.test(asked[0] ?? ''))
        asked = [asked[0]!.slice(1), ...asked.slice(1)];
      else return false;
    }
    const isWhole = !isScoped && namesItsOwners(asked, whole.owners);
    if (/^كانت?$/u.test(asked[0] ?? '') || !isWhole) return false;
    const isResult =
      resultsOf(whole).some(({ marks, isFull }) => isFull && same(withoutCopula(asked), marks)) ||
      (whole.result !== null && isSaidInScope(asked, whole.result));
    return isResult && isItsCondition(answer, whole);
  }
  const [, stated] = ASKS_NAME.exec(asks) ?? [];
  if (stated) {
    const { heading, isNamed, marks } = whole;
    const isIt =
      isNamed &&
      same(
        stated.split(' '),
        marks.filter((mark) => mark !== PAUSE),
      );
    return isIt && (same(answer, heading!) || same(answer, heading!.slice(1)));
  }
  if (ASKS_TRUE.test(asks))
    return isAll && whole.isClosed && !isScoped && whole.marks.some(isWritten);
  if (!isScoped && saysDefinition(asks, answer, whole)) return true;
  const of = (ASKS_OF.exec(asks) ?? ASKS_ONE_OF.exec(asks))?.[1];
  if (of && saysOfSubject(of, answer, whole)) return true;
  if (!isAll) return false;
  const [, defined] = ASKS_DEFINITION.exec(asks) ?? [];
  if (defined) return isUnder(whole, defined) && whole.heading![0] === 'تعريف';
  const named = (ASKS_TEXT_OF.exec(asks) ?? ASKS_ONE_OF.exec(asks))?.[1];
  if (named) return isUnder(whole, named);
  const [, what] = ASKS_WHAT.exec(asks) ?? [];
  return !!what && whole.isNamed && NAMES_ONE.test(what) && isUnder(whole, what);
}

/**
 * Why a conceptual question is certainly not on what its passages state: it gives what follows
 * and asks for what it follows from, leaves out a part of the condition, answers with what the
 * passage prints as wrong, or turns the statement it otherwise repeats round.
 */
function turnedStatement(
  stem: string,
  request: Request | null,
  answer: readonly string[],
  passages: readonly string[],
  wholes: readonly Whole[],
): string | null {
  if (passages.some((passage) => deniedBy(passage).some((marks) => sameMarks(answer, marks))))
    return 'printed as wrong';
  const given = request?.given ?? null;
  for (const whole of given ? wholes : []) {
    const { condition, wording, bothWays } = whole;
    if (!condition) continue;
    const results = resultsOf(whole);
    const isResult = results.some(({ marks }) => alike(answer, marks, wording));
    if (!bothWays && results.some(({ marks }) => sameGiven(given!, marks, wording)))
      if (sameGiven(answer, condition, wording) || alike(answer, condition.slice(2), wording))
        return 'converse';
    // «إذا كانتا متكاملتين، فإنهما قائمتان» of what needs them congruent as well.
    const own = withoutCopula(given!);
    const needs = withoutCopula(condition);
    const isPart = own.every((mark) =>
      needs.some((need) => sameInForm(mark, need.replace(/^و(?=\p{L}{3})/u, ''), wording)),
    );
    const missing = needs.filter((need) => {
      const word = need.replace(/^و(?=\p{L}{3})/u, '');
      return isWritten(word) && !own.some((mark) => sameInForm(mark, word, wording));
    });
    const isMissed = missing.some((mark) => {
      const said = saidBy(mark.replace(/^و(?=\p{L}{3})/u, ''), undefined);
      return said !== null && 'term' in said && SHOWN_BY_FIGURE.has(said.term);
    });
    const isFree = wholes.some(
      (other) =>
        other !== whole &&
        other.condition !== null &&
        sameGiven(given!, other.condition, wording) &&
        resultsOf(other).some(({ marks }) => alike(answer, marks, wording)),
    );
    if (isResult && own.length > 1 && isPart && isMissed && !isFree) return 'condition dropped';
  }
  const said = [...wordsOfFact(stem), ...answer];
  const readings = wholes.flatMap(({ marks, wording }) => turnedFrom(said, marks, wording) ?? []);
  if (readings.some(({ turned }) => turned === null)) return null;
  return readings.find(({ turned }) => turned)?.turned ?? null;
}
/** The statements a passage prints under «عبارة غير صحيحة». */
function deniedBy(passage: string): string[][] {
  const lines = plainMath(passage)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  return lines.flatMap((line, at) =>
    DENIES.test(line) && lines[at + 1] ? [wordsOfFact(lines[at + 1]!)] : [],
  );
}

/** «△ABC ≅ △EFG» as which letter goes with which, or null for anything else. */
function pairedLetters(text: string): string | null {
  const [, left, sign, right] =
    /^(?:△ )?([A-Z]{3,}) ([≅∼]) (?:△ )?([A-Z]{3,})$/u.exec(wordsOfFact(text).join(' ')) ?? [];
  if (!left || !right || left.length !== right.length) return null;
  const pairs = [...left].map((letter, at) => [letter, right[at]!].sort().join(''));
  return `${sign}${pairs.sort().join(' ')}`;
}
/**
 * Whether another option is right too: it says the key's statement in another form, what the
 * stem gives, or, where any true statement answers, one the passages print.
 */
function isRightToo(
  request: Request | null,
  right: string,
  label: string,
  wholes: readonly Whole[],
): boolean {
  const answer = wordsOfFact(label);
  const orLess = (text: string) => plainMath(text).replace(/≤/gu, '<').replace(/≥/gu, '>');
  const isSame = (text: string) => {
    if (sameMarks(answer, wordsOfFact(text))) return true;
    const own = statementOf(text);
    return own !== null && (statementOf(label) === own || statementOf(orLess(label)) === own);
  };
  if (isSame(right)) return true;
  const asksTrue = request !== null && request.by === null && ASKS_TRUE.test(request.asks);
  const given = withoutCopula(request?.given ?? []);
  const parts = given.length > 0 ? partsGiven(given) : [];
  const isGiven = parts.some(isSame);
  const letters = pairedLetters(label);
  if (letters !== null && letters === pairedLetters(right) && !isGiven) return true;
  if (!asksTrue) return false;
  if (isGiven) return true;
  return wholes.some((whole) => {
    const { marks, condition } = whole;
    if (sameMarks(answer, marks)) return true;
    // «a + c < b + c» follows from a part of what the stem gives.
    const needs = condition ? partsGiven(withoutCopula(condition)) : [];
    const isMet = needs.length > 0 && needs.every((need) => parts.includes(need));
    return isMet && resultsOf(whole).some((result) => isSame(result.marks.join(' ')));
  });
}

const statementsPrinted = remembered(wholesOf);
/**
 * How a conceptual question reads against the passages it was authorized with. `bound`: it asks
 * one printed statement whole, each word in a form that leaves it the same (`saysWhole`), or
 * all its stem and its right option say is printed and together they say something the passages
 * teach (`isTaughtIn`). `other`: it has not one right option, another option is the printed
 * answer or right as well, it turns a printed statement round (`turnedStatement`), or it asks
 * for what the passages never print. Any other wording is `unproven`: it may well be right.
 */
export function explainConcept(
  question: WrittenQuestionText,
  passages: readonly string[],
): IdentityReading {
  const options = optionsOf(question);
  const correct = options.filter((option) => option.correct);
  if (correct.length !== 1) return { verdict: 'other', reason: 'key' };
  const right = correct[0]!.label;
  const stem = question.question ?? '';
  const request = requestOf(stem);
  const wholes = passages.flatMap(statementsPrinted);
  const wordsIn = (label: string) =>
    withoutPauses(marksOf(plainMath(label).replace(BOX_LABEL, '')));
  const reading = (label: string): IdentityReading => {
    const isPrinted =
      request !== null && wholes.some((whole) => saysWhole(request, wordsIn(label), whole));
    return isPrinted ? { verdict: 'bound' } : explainConceptIn(stem, label, passages);
  };
  const second = options.find(
    ({ label, correct: isKeyed }) =>
      !isKeyed && (isRightToo(request, right, label, wholes) || reading(label).verdict === 'bound'),
  );
  if (second) return { verdict: 'other', reason: 'second_right_option', detail: second.label };
  const own = reading(right);
  if (own.verdict === 'bound') return own;
  const turned = turnedStatement(stem, request, wordsIn(right), passages, wholes);
  if (turned) return { verdict: 'other', reason: 'turned', detail: turned };
  const text = passages.join('\n');
  const foreign = foreignIn(stem, text);
  // An unrelated request behind a sentence of the passage shares that sentence's words.
  if (foreign?.verdict !== 'other' && conceptConflict(stem, passages))
    return { verdict: 'other', reason: 'another_request' };
  if (foreign) return foreign;
  // «أي العبارات الآتية صحيحة؟»: a stem that says nothing leaves it to its answer.
  const isEmpty = wordsOfFact(stem).every((mark) => FRAME.test(mark) || isParticle(mark));
  const answered = isEmpty ? foreignIn(right, text) : null;
  return answered?.reason === 'words' ? answered : own;
}

/** The same for a question in other words than the passage's, by what each of its words says. */
function explainConceptIn(
  question: string,
  option: string,
  passages: readonly string[],
): IdentityReading {
  // «ما تعريف …؟» asks for a definition, and no other statement on the same thing is one.
  if (ASKS_DEFINITION.test(requestOf(question)?.asks ?? ''))
    return { verdict: 'unproven', reason: 'definition' };
  const printed = read(passages.join('\n'));
  const stem = read(question);
  const answer = plainMath(option).replace(BOX_LABEL, '');
  const right = read(answer);
  const taught = [...printed.said, ...printed.owed, ...saidByNotation(printed, false)];
  const shared = stem.said.filter((said) => holds(taught, said));
  if (stem.said.length > 0 && shared.length === 0) return { verdict: 'unproven', reason: 'words' };
  // How many there are is asked of a number the passage prints (`statesIt`).
  const put = stem.said.filter((said) => !('term' in said && said.term === 'count'));
  const beyond =
    beyondPassage({ ...stem, said: put }, printed) ??
    beyondPassage({ ...right, givens: [] }, printed);
  if (beyond) return { verdict: 'unproven', ...beyond };
  if (!shared.some(isAnchor)) return { verdict: 'unproven', reason: 'everyday_words' };
  const pieces = [question, answer].map((text) =>
    piecesOf(plainMath(text).replace(QUESTION_LABEL, '')),
  );
  return passages.some((passage) => isTaughtIn(passage, pieces[0]!, pieces[1]!))
    ? { verdict: 'bound' }
    : { verdict: 'unproven', reason: 'only_mentioned' };
}
/** `other`: it asks about something its passages do not teach. `unproven`: nothing shows either. */
export const asksConcept = (...args: Parameters<typeof explainConcept>): IdentityVerdict =>
  explainConcept(...args).verdict;
