/**
 * DG5-WP3 answer checking of the shared deterministic evaluator: tolerance, units,
 * precision and equivalence for numeric, math-expression and true/false keys
 * (`compareAnswer`), plus byte-for-byte mirrors of the backend's existing normalizer
 * (`app/modules/teacher_guides/domain/normalization.py` `normalize_digits`,
 * `normalize_text`, `parse_number`; `answer_value.py` `bool_from_word`), pinned by the
 * shared vector file `tests/fixtures/math-evaluator-vectors.v1.json`.
 *
 * Outcomes: `correct` (MATCH, WITHIN_TOLERANCE, EQUIVALENT), `incorrect`, `blank`,
 * `invalid` (the response cannot be read) and `unverifiable` (the evaluator cannot decide,
 * or the key is unusable). `unverifiable` is never `correct`. Pure; never throws.
 */
import { parseUnits, sameUnits } from '@/lib/server/teaching-package/agent-review-arithmetic';
import { normalizeGuideUnit } from '@/lib/server/teaching-package/guide-answer-compare';

import { compareParsedEquations, compareParsedExpressions, type Comparison } from './evaluate';
import { hasExpressionForm } from './form';
import {
  div,
  equal,
  fromDecimal,
  mul,
  negate,
  rational,
  roundExact,
  toNumber,
  type Num,
} from './numbers';
import { parseMath, type Syntax } from './parse';

export type AnswerKey =
  | {
      type: 'numeric';
      /** A decimal or `a/b`, in any digits the normalizer reads. */
      value: string | number;
      /** Accept within `max(absolute, relative·|key|)`. Absent → exact. */
      tolerance?: { absolute?: number; relative?: number };
      /** The answer is asked rounded to this many decimals. */
      decimals?: number;
      /** Checked only when set (`m/s`, `g mol^-1`, `%`). */
      unit?: string;
      /** With `unit`: a response with no unit is `MISSING_UNIT` (else accepted). */
      unitRequired?: boolean;
      /**
       * GTP fix-plan V1.1 C4: how the answer must be WRITTEN (`fraction`: `a/b` or a whole
       * number; `decimal`: no fraction or exponent; `scientific`: `a × 10^n`). Absent or
       * `any`: any form (today's rule). A right value in another form is `FORM`.
       */
      form?: 'any' | 'fraction' | 'decimal' | 'scientific';
      /**
       * C4, with `decimals`: `required` — written to exactly `decimals` places, the key rounded
       * there exactly; `at_least` — `decimals` places or more, rounding to the key. Absent:
       * today's rule (within half a unit of the last place).
       */
      rounding?: 'required' | 'at_least';
      /**
       * GTP fix-plan V1.1 C-review m10: `gtp11` (g5.v16 keys only) reads scientific notation
       * (key and response) and the runtime unit aliases (C3/C4). Absent: exactly the
       * reading before C3, so a pinned version grades byte-identically.
       */
      rules?: 'gtp11';
    }
  | {
      type: 'math_expression';
      expression: string;
      syntax?: Syntax;
      /**
       * C4: how the answer must be written, read on the response's AST in any term or
       * factor order (`expanded`: no product or power of a sum; `factored`: a product or
       * power at the top; `simplified`: expanded with like terms combined). Absent or `any`:
       * equivalence only (today's rule). An equivalent answer in another form is `FORM`.
       */
      form?: 'any' | 'expanded' | 'factored' | 'simplified';
    }
  | { type: 'true_false'; value: boolean };

export type AnswerOutcome = 'correct' | 'incorrect' | 'blank' | 'invalid' | 'unverifiable';
export type AnswerCode =
  | 'MATCH'
  | 'WITHIN_TOLERANCE'
  | 'EQUIVALENT'
  | 'WRONG_VALUE'
  | 'NOT_EQUIVALENT'
  | 'KIND_MISMATCH'
  | 'WRONG_UNIT'
  | 'MISSING_UNIT'
  | 'PRECISION'
  /** GTP fix-plan V1.1 C4: the right value written in a form the task does not ask for. */
  | 'FORM'
  | 'BLANK'
  | 'NOT_A_NUMBER'
  | 'AMBIGUOUS_NUMBER'
  | 'NOT_BOOLEAN'
  | 'PARSE'
  | 'KEY_INVALID'
  | 'CANNOT_DECIDE';

export interface AnswerVerdict {
  outcome: AnswerOutcome;
  code: AnswerCode;
  /** The evaluator's comparison, for a math-expression key. */
  comparison?: Comparison;
}

// ── Backend normalizer mirror (normalization.py) ─────────────────────────────────────

const THOUSANDS = /(?<![\d.,])(\d{1,3})((?:,\d{3})+)(?![\d,])/g;
/** `normalization.py` `_NUMBER`; Python's `\w` is read as letters, numbers and `_`. */
const NUMBER = /(?:(?<![\p{L}\p{N}_.])-)?\d+(?:\.\d+)?/gu;
const DIACRITICS = /[ؐ-ًؚ-ٰٟۖ-ۜ۟-۪ۨ-ۭ]/g;
const HAMZA: Readonly<Record<string, string>> = {
  أ: 'ا',
  إ: 'ا',
  آ: 'ا',
  ٱ: 'ا',
  ؤ: 'و',
  ئ: 'ي',
};

/** `normalize_digits`: NFKC; Arabic-Indic digits; `٬`, `,` thousands; `٫`, `،`, `,` decimals; U+2212. */
export function normalizeDigits(text: string): string {
  let value = text
    .normalize('NFKC')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
  value = value.replace(/−/g, '-');
  value = value.replace(/(?<=\d)٬(?=\d)/g, '');
  value = value.replace(
    THOUSANDS,
    (_m, lead: string, groups: string) => lead + groups.replace(/,/g, ''),
  );
  value = value.replace(/٫/g, '.');
  value = value.replace(/(?<=\d)،(?=\d)/g, '.');
  return value.replace(/(?<=\d),(?=\d)/g, '.');
}

/** `normalize_text`: digits, diacritics and tatweel dropped, hamza unified, whitespace collapsed, case-folded. */
export function normalizeText(text: string): string {
  const value = normalizeDigits(text)
    .replace(DIACRITICS, '')
    .replace(/ـ/g, '')
    .replace(/[أإآٱؤئ]/g, (c) => HAMZA[c] ?? c);
  return value.replace(/\s+/g, ' ').trim().toLowerCase();
}

/** `parse_number`: the one number `text` holds after digit normalization, or null. */
export function parseSingleNumber(text: string): number | null {
  const numbers = normalizeDigits(text).replace(/ /g, '').match(NUMBER) ?? [];
  return numbers.length === 1 ? Number(numbers[0]) : null;
}

const TRUE_WORDS = new Set(
  ['صح', 'صحيح', 'صحيحة', 'صائب', 'صائبة', 'T', 'true'].map(normalizeText),
);
const FALSE_WORDS = new Set(
  ['خطأ', 'خاطئ', 'خاطئة', 'غير صائب', 'غير صائبة', 'F', 'false'].map(normalizeText),
);

/** Python `str.strip(" .،")`. */
function stripEnds(text: string): string {
  return text.replace(/^[ .،]+/, '').replace(/[ .،]+$/, '');
}

/** `bool_from_word`: «صح، صحيح، صائب، T» → true; «خطأ، خاطئ، غير صائب، F» → false; else null. */
export function booleanFromWord(word: string): boolean | null {
  const spelling = stripEnds(normalizeText(word));
  if (TRUE_WORDS.has(spelling)) return true;
  if (FALSE_WORDS.has(spelling)) return false;
  return null;
}

// ── compareAnswer ────────────────────────────────────────────────────────────────────

const verdict = (outcome: AnswerOutcome, code: AnswerCode): AnswerVerdict => ({ outcome, code });

/** How a number is written (GTP fix-plan V1.1 C4: the task's `form` reads it). */
export type NumberForm = 'integer' | 'decimal' | 'fraction' | 'scientific';

type NumericReading = {
  value: Num;
  /** Decimal places as written (an integer: 0); `null` for a fraction or scientific form. */
  decimals: number | null;
  form: NumberForm;
  /** C-review m1: a scientific form whose mantissa satisfies 1 ≤ |a| < 10. */
  normalized?: boolean;
  unitText: string;
};

/** Exponents beyond this are not read (keeps the exact rationals small). */
const MAX_SCIENTIFIC_EXPONENT = 400;

/**
 * A number at the start of a text: a sign, a decimal or `a/b`, or (GTP fix-plan V1.1 C4)
 * scientific notation — `1.2e-7`, `1.2E7`, `1.2 × 10^-7`, `1.2x10^(−7)`, `1.2*10^7` — read
 * EXACTLY from the written lexeme; then the rest of the text.
 */
const NUMBER_PREFIX =
  /^([+-]?)(\d+(?:\.\d+)?|\.\d+)(?:\s*\/\s*(\d+(?:\.\d+)?)|[eE]([+-]?\d+)(?!\p{L})|\s*[×x*·]\s*10\s*\^\s*\(?\s*([+-]?\d+)\s*\)?)?\s*([\s\S]*)$/u;

/** C-review m10: the number reading before C4 (no scientific notation), for pinned keys. */
const LEGACY_NUMBER_PREFIX =
  /^([+-]?)(\d+(?:\.\d+)?|\.\d+)(?:\s*\/\s*(\d+(?:\.\d+)?))?\s*([\s\S]*)$/;

function readNumberPrefix(
  raw: string,
  scientific = true,
): (NumericReading & { rest: string }) | 'AMBIGUOUS' | null {
  const digits = raw
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
  if (/\d\s*,\s*\d/.test(digits)) return 'AMBIGUOUS';
  const match = (scientific ? NUMBER_PREFIX : LEGACY_NUMBER_PREFIX).exec(
    normalizeDigits(raw).trim(),
  );
  if (!match) return null;
  let value = fromDecimal(match[2]!);
  if (!value) return null;
  const exponentText = scientific ? (match[4] ?? match[5]) : undefined;
  const restText = scientific ? match[6]! : match[4]!;
  if (match[3] !== undefined) {
    const denominator = fromDecimal(match[3]);
    value = denominator ? div(value, denominator) : null;
    if (!value) return null;
  } else if (exponentText !== undefined) {
    const exponent = Number(exponentText);
    if (!Number.isInteger(exponent) || Math.abs(exponent) > MAX_SCIENTIFIC_EXPONENT) return null;
    const power = BigInt(10) ** BigInt(Math.abs(exponent));
    const scale = exponent >= 0 ? rational(power) : rational(BigInt(1), power);
    value = scale ? mul(value, scale) : null;
    if (!value) return null;
  }
  if (match[1] === '-') value = negate(value);
  const form: NumberForm =
    match[3] !== undefined
      ? 'fraction'
      : exponentText !== undefined
        ? 'scientific'
        : match[2]!.includes('.')
          ? 'decimal'
          : 'integer';
  const decimals =
    form === 'decimal' ? match[2]!.split('.')[1]!.length : form === 'integer' ? 0 : null;
  const normalized = form === 'scientific' && /^[1-9](?:\.\d+)?$/.test(match[2]!);
  return { value, decimals, form, normalized, unitText: '', rest: restText.trim() };
}

/**
 * A numeric answer: a number ({@link readNumberPrefix}), then an optional unit that
 * `parseUnits` reads. A Latin comma between digits is refused (AMBIGUOUS): «3,5» and «3,500»
 * read two ways. C-review m10: scientific notation only for a `gtp11` key.
 */
function readNumeric(raw: string, scientific: boolean): NumericReading | 'AMBIGUOUS' | null {
  const reading = readNumberPrefix(raw, scientific);
  if (reading === null || reading === 'AMBIGUOUS') return reading;
  if (reading.rest !== '' && parseUnits(reading.rest) === null) return null;
  return {
    value: reading.value,
    decimals: reading.decimals,
    form: reading.form,
    normalized: reading.normalized,
    unitText: reading.rest,
  };
}

/**
 * GTP fix-plan V1.1 C4 (R3-07): the ONE exact reading of a written number — the whole text
 * is one number (sign, decimal, `a/b` or scientific notation), as an exact rational with how
 * it is written. Key authority and the evaluator read keys with it, never through a JS
 * number (which prints 0.0000001 as `1e-7`). Null: not one number.
 */
export function readExactNumber(
  text: string,
): { value: Num; form: NumberForm; decimals: number | null } | null {
  const reading = readNumberPrefix(String(text));
  if (reading === null || reading === 'AMBIGUOUS' || reading.rest !== '') return null;
  return { value: reading.value, form: reading.form, decimals: reading.decimals };
}

/**
 * GTP fix-plan V1.1 C3: the runtime unit aliases are the guide's own (`normalizeGuideUnit`,
 * UNIT_ALIASES: «كيلومتر» = «كم» = km), applied to each part of a compound unit («كم/س»).
 */
function aliasedUnits(unit: string) {
  return parseUnits(
    unit
      .split('/')
      .map((part) => normalizeGuideUnit(part))
      .join('/'),
  );
}

function sameAliasedUnits(written: string, keyed: string): boolean {
  const a = aliasedUnits(written);
  const b = aliasedUnits(keyed);
  return a !== null && b !== null && sameUnits(a, b);
}

const roundTo = (value: number, decimals: number): number =>
  Math.round(value * 10 ** decimals) / 10 ** decimals;
const within = (a: number, b: number, allowed: number): boolean =>
  Math.abs(a - b) <= allowed * (1 + 1e-9) + 1e-12;

function compareNumeric(
  response: string,
  key: Extract<AnswerKey, { type: 'numeric' }>,
): AnswerVerdict {
  // C-review m10: the C3/C4 readings only for a g5.v16 (`gtp11`) key.
  const gtp11 = key.rules === 'gtp11';
  const keyReading = readNumeric(String(key.value), gtp11);
  const keyUnits = key.unit ? parseUnits(key.unit) : null;
  if (keyReading === null || keyReading === 'AMBIGUOUS' || (key.unit && keyUnits === null))
    return verdict('unverifiable', 'KEY_INVALID');
  const reading = readNumeric(response, gtp11);
  if (reading === 'AMBIGUOUS') return verdict('invalid', 'AMBIGUOUS_NUMBER');
  if (reading === null) return verdict('invalid', 'NOT_A_NUMBER');
  const value = compareNumericValue(reading, keyReading, key);
  if (value.outcome !== 'correct') return value;
  // C4: the right value in the written form the task asks for.
  return writtenInForm(reading, key.form) ? value : verdict('incorrect', 'FORM');
}

function writtenInForm(reading: NumericReading, form: string | undefined): boolean {
  const written = reading.form;
  switch (form) {
    case 'fraction':
      return written === 'fraction' || written === 'integer';
    case 'decimal':
      return written === 'decimal' || written === 'integer';
    case 'scientific':
      // C-review m1: scientific notation proper (1 ≤ |a| < 10), never `12e3` or `0.12 × 10^5`.
      return written === 'scientific' && reading.normalized === true;
    default:
      return true;
  }
}

function compareNumericValue(
  reading: NumericReading,
  keyReading: NumericReading,
  key: Extract<AnswerKey, { type: 'numeric' }>,
): AnswerVerdict {
  const keyUnits = key.unit ? parseUnits(key.unit) : null;

  if (keyUnits) {
    if (reading.unitText === '') {
      if (key.unitRequired) return verdict('incorrect', 'MISSING_UNIT');
    } else if (
      !sameUnits(parseUnits(reading.unitText)!, keyUnits) &&
      !(key.rules === 'gtp11' && sameAliasedUnits(reading.unitText, key.unit!))
    ) {
      return verdict('incorrect', 'WRONG_UNIT');
    }
  }
  const places =
    key.decimals !== undefined && Number.isInteger(key.decimals) && key.decimals >= 0
      ? key.decimals
      : null;
  if (places !== null && (key.rounding === 'required' || key.rounding === 'at_least')) {
    // C4: the task's own precision, compared exactly (no width that grows with the value).
    const target = roundExact(keyReading.value, places);
    if (!target) return verdict('unverifiable', 'KEY_INVALID');
    const written = reading.decimals;
    if (written === null) return verdict('incorrect', 'PRECISION');
    if (key.rounding === 'required') {
      if (equal(reading.value, target)) {
        return written === places ? verdict('correct', 'MATCH') : verdict('incorrect', 'PRECISION');
      }
      return verdict('incorrect', 'WRONG_VALUE');
    }
    const rounded = roundExact(reading.value, places);
    if (rounded && equal(rounded, target)) {
      return written >= places ? verdict('correct', 'MATCH') : verdict('incorrect', 'PRECISION');
    }
    return verdict('incorrect', 'WRONG_VALUE');
  }
  if (equal(reading.value, keyReading.value)) return verdict('correct', 'MATCH');

  const r = toNumber(reading.value);
  const k = toNumber(keyReading.value);
  const absolute = key.tolerance?.absolute ?? 0;
  const relative = (key.tolerance?.relative ?? 0) * Math.abs(k);
  if ((absolute > 0 || relative > 0) && within(r, k, Math.max(absolute, relative)))
    return verdict('correct', 'WITHIN_TOLERANCE');
  if (key.decimals !== undefined && Number.isInteger(key.decimals) && key.decimals >= 0) {
    if (within(r, roundTo(k, key.decimals), 0.5 * 10 ** -key.decimals))
      return verdict('correct', 'WITHIN_TOLERANCE');
    if (
      reading.decimals !== null &&
      reading.decimals < key.decimals &&
      within(r, roundTo(k, reading.decimals), 0)
    )
      return verdict('incorrect', 'PRECISION');
  }
  return verdict('incorrect', 'WRONG_VALUE');
}

function compareMathExpression(
  response: string,
  key: Extract<AnswerKey, { type: 'math_expression' }>,
): AnswerVerdict {
  const keyParsed = parseMath(key.expression, key.syntax ?? 'board_tex');
  if (!keyParsed.ok || (keyParsed.kind !== 'expression' && keyParsed.kind !== 'equation'))
    return verdict('unverifiable', 'KEY_INVALID');
  const parsed = parseMath(response, 'plain');
  if (!parsed.ok || parsed.kind === 'reaction') return verdict('invalid', 'PARSE');
  if (parsed.kind !== keyParsed.kind) return verdict('incorrect', 'KIND_MISMATCH');
  const comparison =
    parsed.kind === 'equation'
      ? compareParsedEquations(keyParsed, parsed)
      : compareParsedExpressions(keyParsed, parsed);
  if (comparison.verdict === 'equivalent') {
    // C4: an equivalent expression in the form the task asks for (any term or factor order).
    if (parsed.kind === 'expression' && !hasExpressionForm(parsed.ast, key.form)) {
      return { outcome: 'incorrect', code: 'FORM', comparison };
    }
    return { outcome: 'correct', code: 'EQUIVALENT', comparison };
  }
  if (comparison.verdict === 'not_equivalent')
    return { outcome: 'incorrect', code: 'NOT_EQUIVALENT', comparison };
  return { outcome: 'unverifiable', code: 'CANNOT_DECIDE', comparison };
}

/** DG5-WP3: one learner response against one key. */
export function compareAnswer(response: string, key: AnswerKey): AnswerVerdict {
  if (typeof response !== 'string' || response.normalize('NFKC').trim() === '')
    return verdict('blank', 'BLANK');
  switch (key?.type) {
    case 'numeric':
      return compareNumeric(response, key);
    case 'math_expression':
      return compareMathExpression(response, key);
    case 'true_false': {
      const value = booleanFromWord(response);
      if (value === null) return verdict('invalid', 'NOT_BOOLEAN');
      return value === key.value
        ? verdict('correct', 'MATCH')
        : verdict('incorrect', 'WRONG_VALUE');
    }
    default:
      return verdict('unverifiable', 'KEY_INVALID');
  }
}
