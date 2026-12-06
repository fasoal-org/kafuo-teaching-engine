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
import { div, equal, fromDecimal, negate, toNumber, type Num } from './numbers';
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
    }
  | { type: 'math_expression'; expression: string; syntax?: Syntax }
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

type NumericReading = { value: Num; decimals: number | null; unitText: string };

/**
 * A numeric answer: a sign, a decimal or `a/b`, then an optional unit that `parseUnits`
 * reads. A Latin comma between digits is refused (AMBIGUOUS): «3,5» and «3,500» read two ways.
 */
function readNumeric(raw: string): NumericReading | 'AMBIGUOUS' | null {
  const digits = raw
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
  if (/\d\s*,\s*\d/.test(digits)) return 'AMBIGUOUS';
  const match = /^([+-]?)(\d+(?:\.\d+)?|\.\d+)(?:\s*\/\s*(\d+(?:\.\d+)?))?\s*([\s\S]*)$/.exec(
    normalizeDigits(raw).trim(),
  );
  if (!match) return null;
  let value = fromDecimal(match[2]!);
  if (!value) return null;
  if (match[3] !== undefined) {
    const denominator = fromDecimal(match[3]);
    value = denominator ? div(value, denominator) : null;
    if (!value) return null;
  }
  if (match[1] === '-') value = negate(value);
  const unitText = match[4]!.trim();
  if (unitText !== '' && parseUnits(unitText) === null) return null;
  const decimals =
    match[3] !== undefined ? null : match[2]!.includes('.') ? match[2]!.split('.')[1]!.length : 0;
  return { value, decimals, unitText };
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
  const keyReading = readNumeric(String(key.value));
  const keyUnits = key.unit ? parseUnits(key.unit) : null;
  if (keyReading === null || keyReading === 'AMBIGUOUS' || (key.unit && keyUnits === null))
    return verdict('unverifiable', 'KEY_INVALID');
  const reading = readNumeric(response);
  if (reading === 'AMBIGUOUS') return verdict('invalid', 'AMBIGUOUS_NUMBER');
  if (reading === null) return verdict('invalid', 'NOT_A_NUMBER');

  if (keyUnits) {
    if (reading.unitText === '') {
      if (key.unitRequired) return verdict('incorrect', 'MISSING_UNIT');
    } else if (
      !sameUnits(parseUnits(reading.unitText)!, keyUnits) &&
      !sameAliasedUnits(reading.unitText, key.unit!)
    ) {
      return verdict('incorrect', 'WRONG_UNIT');
    }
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
  if (comparison.verdict === 'equivalent')
    return { outcome: 'correct', code: 'EQUIVALENT', comparison };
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
