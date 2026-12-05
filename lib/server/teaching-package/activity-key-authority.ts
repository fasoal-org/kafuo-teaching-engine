/**
 * GT-05 (audit PA-04 / VIX-05): the authoritative evidence for an in-slide activity key,
 * found from trusted material only. A generated key never verifies itself: accepting its
 * own form (`activityKeyEvaluable`) says only that a response can be judged, not that the
 * key is right.
 *
 * Two sources, both deterministic (no model call):
 * - `teacher_guide`: the scene's guide plan (`GuideAnswerGuard.planOf(outline).items`, the
 *   teacher guide's approved answers of the book items the scene carries; at grade time the
 *   approved answers of the scene's cited units). Candidates are counted by the
 *   `check-quiz-keys` reading (`statesApproved`: tolerance, unit, no negation, the same
 *   words for text; the shared evaluator for an expression): EXACTLY ONE item must be a
 *   candidate. That one must then be the approved answer ITSELF (challenge 2): a number key
 *   has the approved value exactly (never the guide reading's 1 % / 5 % closeness) and
 *   grades it correct; it accepts no wider response than the approved answer allows (an
 *   exact answer: none, tolerance and rounding to its `decimals` included; an approximate
 *   one: the guide's own approximate reading); a unit the guide states is stated by the key
 *   too; an expression key is the approved one as written (terms in any order); a choice or
 *   text key on a number item states that number exactly. A book CHOICE (its letter names
 *   the book's own options) and a true/false key (its stem cannot be compared with the book
 *   statement here) are never verified.
 * - `deterministic_calculation`: the prompt is one supported cue («كم ناتج», «احسب», …)
 *   followed by ONE closed, unambiguous calculation (no variable, no unit; no implicit
 *   multiplication after a division, no percent sign, no unary minus before a power) the
 *   shared evaluator (`lib/math-evaluator`) computes; a numeric key without a unit equals
 *   the computed value exactly — rounded to the key's own `decimals` only when the value has
 *   no finite decimal form (1 ÷ 3), so rounding never covers a different value — with no
 *   wider tolerance. Anything else — more words, a variable, a unit, a second expression —
 *   is unsupported.
 *
 * A prompt that IS such a calculation bounds both sources: a key that does not state its
 * value has no authority at all (a guide item it matches is another item's answer).
 * Everything that is not one of these is `null`: the caller does not score the activity.
 * Residual (reported, not solvable here): a key that matches one guide item is not proof
 * that the prompt asks THAT item; the gate cannot read the item's own question text. An
 * expression key graded by equivalence still accepts an equivalent learner response of
 * another form (a «expand» task answered unexpanded).
 *
 * Pure; never throws; logs nothing (keys and answers are grading secrets).
 */
import type { ActivityAction } from '@openmaic/dsl';

import {
  activityKeyEvaluable,
  assessActivityKey,
  evaluateActivityResponse,
  type ActivityKeyAuthority,
} from '@/lib/interaction/activity';
import { answerKeysOfActivity, gradeTypedResponse } from '@/lib/interaction/typed-answers';
import {
  evaluate,
  evaluateExact,
  normalizeDigits,
  parseMath,
  parseSingleNumber,
} from '@/lib/math-evaluator';
import { numberKeyIsApproved, statesApproved } from '@/lib/server/teaching-package/check-quiz-keys';
import { normalizeGuideUnit } from '@/lib/server/teaching-package/guide-answer-compare';
import type { KeyedGuideItem } from '@/lib/server/teaching-package/guide-answers';
import type { KafuoTeacherGuideAnswer } from '@/lib/types/teaching-package';

type KeyedActivity = Pick<
  ActivityAction,
  'key' | 'options' | 'inputType' | 'evaluation' | 'prompt'
>;
type NumericKey = Extract<NonNullable<ActivityAction['key']>, { kind: 'numeric' }>;
type NumberAnswer = Extract<KafuoTeacherGuideAnswer, { type: 'number' }>;

export interface ActivityKeyEvidence {
  /** The approved answers of the scene's keyed guide items (settled items already out). */
  guideItems?: readonly Pick<KeyedGuideItem, 'answer'>[];
}

const same = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b));
const roundTo = (value: number, decimals: number): number =>
  Math.round(value * 10 ** decimals) / 10 ** decimals;

/** The key's own decimals: a whole number of 0 or more; `undefined` absent; `null` invalid. */
function keyDecimals(key: NumericKey): number | undefined | null {
  if (key.decimals === undefined) return undefined;
  return Number.isInteger(key.decimals) && key.decimals >= 0 ? key.decimals : null;
}

/** The key's explicit tolerance around its value (0 when it has none). */
function toleranceWidth(key: NumericKey, value: number): number {
  const absolute = key.tolerance?.absolute ?? 0;
  const relative = (key.tolerance?.relative ?? 0) * Math.abs(value);
  return Math.max(absolute, relative, 0);
}

/**
 * The widest response a numeric key accepts around its value: its tolerance, or the
 * rounding to its own `decimals` (the evaluator accepts half a unit of the last place
 * around the rounded value), whichever is wider. 0: only the value itself.
 */
function keyWidth(key: NumericKey, value: number): number {
  const decimals = keyDecimals(key);
  const rounding =
    typeof decimals === 'number'
      ? Math.abs(value - roundTo(value, decimals)) + 0.5 * 10 ** -decimals
      : 0;
  return Math.max(toleranceWidth(key, value), rounding);
}

/** A text states the approved number itself (one number, the same value). */
function statesNumberExactly(text: string, approved: NumberAnswer): boolean {
  const value = parseSingleNumber(text);
  return value !== null && same(value, approved.value);
}

/** The guide's own approximate reading (`guide-answer-compare.ts` `tolerance`). */
function isApproximate(approved: NumberAnswer): boolean {
  return approved.approximate === true || /تقريب/u.test(approved.unit ?? '');
}

/**
 * The top-level terms of one side of a written expression, signs kept and sorted: the
 * written form, read in any term order («6+2x» is «2x+6»; «2(x+3)» is not).
 */
function termForm(side: string): string {
  const terms: string[] = [];
  let depth = 0;
  let current = '';
  for (const char of side) {
    if ('([{'.includes(char)) depth += 1;
    if (')]}'.includes(char)) depth -= 1;
    if (
      depth === 0 &&
      (char === '+' || char === '-') &&
      current !== '' &&
      !/[*/÷^]$/u.test(current)
    ) {
      terms.push(current);
      current = char;
      continue;
    }
    current += char;
  }
  terms.push(current);
  return terms
    .map((term) => (/^[+-]/u.test(term) ? term : `+${term}`))
    .sort()
    .join('');
}

/** Whether two written expressions (or equations) are the same as written, term order aside. */
function sameWrittenForm(a: string, b: string): boolean {
  const sides = (text: string) =>
    normalizeDigits(text)
      .toLowerCase()
      .replace(/\s+/gu, '')
      .replace(/[×·*](?=\p{L})/gu, '')
      .split('=');
  const left = sides(a);
  const right = sides(b);
  return (
    left.length === right.length &&
    left.every((side, index) => termForm(side) === termForm(right[index]!))
  );
}

/**
 * The guide reading (fail closed): whether the key states this item's approved answer as
 * `check-quiz-keys` reads a key. Used to COUNT candidate items (a rejection when not
 * exactly one); never authority on its own.
 */
function readsAsItem(activity: KeyedActivity, item: Pick<KeyedGuideItem, 'answer'>): boolean {
  const key = activity.key;
  const approved = item.answer;
  if (!key) return false;
  switch (key.kind) {
    case 'numeric': {
      if (approved.type !== 'number') return false;
      return statesApproved(approved, `${key.value}${key.unit ? ` ${key.unit}` : ''}`).match;
    }
    case 'math_expression': {
      if (approved.type !== 'text' && approved.type !== 'number') return false;
      return (
        gradeTypedResponse(String(approved.value), answerKeysOfActivity(key)).outcome === 'correct'
      );
    }
    case 'choice': {
      if (approved.type === 'choice' || approved.type === 'bool') return false;
      const options = activity.options ?? [];
      const keyed = options.find((option) => option.value === key.values?.[0]);
      if (!keyed || !statesApproved(approved, keyed.label).match) return false;
      return !options.some(
        (option) => option !== keyed && statesApproved(approved, option.label).match,
      );
    }
    case 'text': {
      if (approved.type !== 'text' && approved.type !== 'number') return false;
      const accepted = (key.accepted ?? []).filter((entry) => String(entry).trim() !== '');
      return (
        accepted.length > 0 &&
        accepted.every((entry) => statesApproved(approved, String(entry)).match)
      );
    }
    default:
      // true_false: the stem must state the book's own statement (check-quiz-keys), which
      // the gate cannot read; never verified here.
      return false;
  }
}

/** Challenge 2: the one candidate item's approved answer IS the key (strict). */
function isApprovedAnswer(activity: KeyedActivity, item: Pick<KeyedGuideItem, 'answer'>): boolean {
  const key = activity.key;
  const approved = item.answer;
  if (!key || !readsAsItem(activity, item)) return false;
  switch (key.kind) {
    case 'numeric': {
      if (approved.type !== 'number') return false;
      // A unit the guide states, the key states too (P7) — the SAME unit (round-3 fix 5:
      // `normalizeGuideUnit` equality, never the guide reading's «starts with» leniency).
      if (approved.unit) {
        const keyUnit = (key.unit ?? '').trim();
        if (!keyUnit || normalizeGuideUnit(keyUnit) !== normalizeGuideUnit(approved.unit)) {
          return false;
        }
      } else if (key.unitRequired === true) {
        // Round-3 fix 5: a unitless approved answer never authorizes a required unit.
        return false;
      }
      const evaluatorKey = answerKeysOfActivity(key)[0];
      if (!evaluatorKey || evaluatorKey.type !== 'numeric') return false;
      if (!numberKeyIsApproved(approved, evaluatorKey)) return false;
      const value = parseSingleNumber(key.value);
      if (value === null) return false;
      const width = keyWidth(key, value);
      if (width === 0) return true;
      // An exact approved answer allows no width; an approximate one, its own reading.
      if (!isApproximate(approved)) return false;
      return [value - width, value + width].every(
        (edge) =>
          statesApproved(approved, `${edge}${key.unit ? ` ${key.unit}` : ''}`).match === true,
      );
    }
    case 'math_expression':
      return sameWrittenForm(key.expression, String(approved.value));
    case 'choice': {
      if (approved.type !== 'number') return true;
      const keyed = (activity.options ?? []).find((option) => option.value === key.values?.[0]);
      return keyed !== undefined && statesNumberExactly(keyed.label, approved);
    }
    case 'text': {
      if (approved.type !== 'number') return true;
      return (key.accepted ?? [])
        .filter((entry) => String(entry).trim() !== '')
        .every((entry) => statesNumberExactly(String(entry), approved));
    }
    default:
      return false;
  }
}

/** The supported calculation cues, at the start of the prompt only. */
const CALCULATION_CUE =
  /^(?:كم\s+ناتج|ما\s+ناتج|كم\s+يساوي|ما\s+قيمة|احسب\s+ناتج|احسب\s+قيمة|احسب|أوجد\s+ناتج|أوجد\s+قيمة|اوجد\s+ناتج|اوجد\s+قيمة|what\s+is|compute|calculate|evaluate)(?=\s|:)\s*:?\s*/iu;
/** Closing marks after the expression («؟», «?», «.», «=», «= ؟»). */
const CLOSING = /[\s؟?.:=]+$/u;
/**
 * Challenge 2 (P9): readings two conventions disagree on, never a closed calculation —
 * implicit multiplication after a division («6 ÷ 2(1 + 2)»), the percent sign, and a
 * unary minus before a power («-3^2»).
 */
const AMBIGUOUS: readonly RegExp[] = [
  /[÷/][^+\-−×*÷/]*?(?:[\p{Nd}.)]\s*[(\p{L}√]|\)\s*[\p{Nd}.])/u,
  /[%٪]/u,
  /(?:^|[(+\-−×*÷/^])\s*[-−]\s*(?:[\p{Nd}.]+|\([^()]*\))\s*\^/u,
  // Round-3 fix 3: two numbers separated only by whitespace (a mixed number «2 1/2», a
  // stray space «12 3»; any digits, Arabic-Indic included) are never a multiplication.
  /[\p{Nd}.٫]\s+[\p{Nd}.٫]/u,
];

/**
 * One closed calculation: its value, and (round-3 fix 7) its exact rational value when every
 * input is rational (`null`: π, an irrational root).
 */
interface PromptCalculation {
  value: number;
  exact: { n: bigint; d: bigint } | null;
}

function promptCalculation(prompt: string | null | undefined): PromptCalculation | null {
  if (typeof prompt !== 'string') return null;
  const text = prompt.normalize('NFKC').trim();
  const cue = CALCULATION_CUE.exec(text);
  if (!cue) return null;
  const expression = text.slice(cue[0].length).replace(CLOSING, '').trim();
  if (expression === '' || /[=<>≤≥≠≈]/u.test(expression)) return null;
  if (AMBIGUOUS.some((pattern) => pattern.test(expression))) return null;
  const parsed = parseMath(expression, 'plain');
  if (!parsed.ok || parsed.kind !== 'expression' || parsed.variables.length > 0) return null;
  const result = evaluate(parsed.ast, {});
  if (!result.ok || !Number.isFinite(result.value)) return null;
  if (Object.values(result.units).some((power) => power !== 0)) return null;
  return { value: result.value, exact: result.exact ? evaluateExact(parsed.ast) : null };
}

/** The value of the ONE closed calculation the prompt asks for, or null (unsupported). */
export function promptCalculationValue(prompt: string | null | undefined): number | null {
  return promptCalculation(prompt)?.value ?? null;
}

/** Whether a value has a finite decimal form (within 9 places; float noise aside). */
function terminates(value: number): boolean {
  for (let places = 0; places <= 9; places += 1) {
    const scaled = value * 10 ** places;
    if (Math.abs(scaled - Math.round(scaled)) <= 1e-6) return true;
  }
  return false;
}

const TWO = BigInt(2);
const FIVE = BigInt(5);
const ZERO = BigInt(0);
const ONE = BigInt(1);

/** Round-3 fix 7: a rational in lowest terms has a finite decimal form iff its denominator has only 2s and 5s. */
function terminatingDenominator(d: bigint): boolean {
  let rest = d < ZERO ? -d : d;
  if (rest === ZERO) return false;
  while (rest % TWO === ZERO) rest /= TWO;
  while (rest % FIVE === ZERO) rest /= FIVE;
  return rest === ONE;
}

/** Round-3 fix 7: a parsed key number as an exact decimal rational (null: an exponent form). */
function exactDecimal(value: number): { n: bigint; d: bigint } | null {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(String(value));
  if (!match) return null;
  const places = match[3] ?? '';
  const n = BigInt(`${match[2]}${places}`);
  return { n: match[1] === '-' ? -n : n, d: BigInt(10) ** BigInt(places.length) };
}

/**
 * Round-3 fix 7: whether a written value IS the computed one: an exact rational is compared
 * exactly; a float result (π, a root) within float noise (an absolute 1e-9 for a whole
 * number, never a relative width that grows with the value).
 */
function equalsComputed(value: number, computed: PromptCalculation): boolean {
  if (computed.exact) {
    const keyed = exactDecimal(value);
    return keyed !== null && keyed.n * computed.exact.d === computed.exact.n * keyed.d;
  }
  return Number.isInteger(value)
    ? Math.abs(value - computed.value) <= 1e-9
    : same(value, computed.value);
}

/** Whether a numeric key's value IS the computed value (its unit not read here). */
function statesCalculation(key: NumericKey, computed: PromptCalculation): boolean {
  const value = parseSingleNumber(key.value);
  const decimals = keyDecimals(key);
  if (value === null || decimals === null) return false;
  const tolerance = toleranceWidth(key, value);
  // Round-3 fix 7: an exact result terminates iff its denominator has only 2s and 5s (1 ÷ 1024
  // is a finite decimal past 9 places); a float result keeps the 9-place reading.
  const finite = computed.exact
    ? terminatingDenominator(computed.exact.d)
    : terminates(computed.value);
  if (finite) {
    // A finite decimal is keyed exactly: any rounding or tolerance would accept a
    // different value (P4: «0.4 + 0.3» keyed 1 to 0 places accepts 1.4).
    return equalsComputed(value, computed) && decimals === undefined && tolerance === 0;
  }
  // No finite decimal form (1 ÷ 3): the value rounded to the key's own places, never wider.
  return (
    decimals !== undefined &&
    same(value, roundTo(computed.value, decimals)) &&
    tolerance <= 0.5 * 10 ** -decimals + 1e-12
  );
}

/** Challenge 2 (P2): whether the key states the prompt's own calculation. */
function statesPromptCalculation(activity: KeyedActivity, computed: PromptCalculation): boolean {
  const key = activity.key;
  if (!key) return false;
  switch (key.kind) {
    case 'numeric':
      return statesCalculation(key, computed);
    case 'choice': {
      const keyed = (activity.options ?? []).find((option) => option.value === key.values?.[0]);
      const value = keyed ? parseSingleNumber(keyed.label) : null;
      return value !== null && equalsComputed(value, computed);
    }
    default:
      return evaluateActivityResponse(activity, String(computed.value)).status === 'correct';
  }
}

/**
 * The authority of one deterministic activity's key, or `null` (none: not scored). Only
 * a structurally valid, evaluable deterministic key can have one.
 */
export function activityKeyAuthority(
  activity: KeyedActivity,
  evidence: ActivityKeyEvidence = {},
): ActivityKeyAuthority | null {
  if (activity.evaluation !== 'deterministic' || !activityKeyEvaluable(activity)) return null;
  // Challenge 2 (P5): an invalid `decimals` is structurally invalid.
  if (!assessActivityKey(activity).evaluable) return null;
  const computed = promptCalculation(activity.prompt);
  // Challenge 2 (P2): a key that contradicts the prompt's own calculation has none.
  if (computed !== null && !statesPromptCalculation(activity, computed)) return null;
  const candidates = (evidence.guideItems ?? []).filter((item) => readsAsItem(activity, item));
  if (candidates.length === 1 && isApprovedAnswer(activity, candidates[0]!)) {
    return 'teacher_guide';
  }
  const key = activity.key;
  if (
    computed !== null &&
    key?.kind === 'numeric' &&
    !key.unit &&
    statesCalculation(key, computed)
  ) {
    return 'deterministic_calculation';
  }
  return null;
}
