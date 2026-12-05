/**
 * GT-05 (audit PA-04 / VIX-05): the authoritative evidence for an in-slide activity key,
 * found from trusted material only. A generated key never verifies itself: accepting its
 * own form (`activityKeyEvaluable`) says only that a response can be judged, not that the
 * key is right.
 *
 * Two sources, both deterministic (no model call):
 * - `teacher_guide`: the scene's guide plan (`GuideAnswerGuard.planOf(outline).items`, the
 *   teacher guide's approved answers of the book items the scene carries). The key must
 *   state the approved answer of EXACTLY ONE item, by the `check-quiz-keys` rules
 *   (`statesApproved`: tolerance, unit, no negation, the same words for text; the shared
 *   evaluator for an expression); a numeric key's own tolerance must stay inside the
 *   approved one. A book CHOICE (its letter names the book's own options) and a true/false
 *   key (its stem cannot be compared with the book statement here) are never verified.
 * - `deterministic_calculation`: the prompt is one supported cue («كم ناتج», «احسب», …)
 *   followed by ONE closed calculation (no variable, no unit) the shared evaluator
 *   (`lib/math-evaluator`) computes; a numeric key without a unit must equal the computed
 *   value exactly (or rounded to the key's own `decimals`), with no wider tolerance.
 *   Anything else — more words, a variable, a unit, a second expression — is unsupported.
 *
 * Everything that is not one of these is `null`: the caller does not score the activity.
 * Residual (reported, not solvable here): a key that matches one guide item is not proof
 * that the prompt asks THAT item; the gate cannot read the item's own question text.
 *
 * Pure; never throws; logs nothing (keys and answers are grading secrets).
 */
import type { ActivityAction } from '@openmaic/dsl';

import { activityKeyEvaluable, type ActivityKeyAuthority } from '@/lib/interaction/activity';
import { answerKeysOfActivity, gradeTypedResponse } from '@/lib/interaction/typed-answers';
import { evaluate, normalizeDigits, parseMath, parseSingleNumber } from '@/lib/math-evaluator';
import { statesApproved } from '@/lib/server/teaching-package/check-quiz-keys';
import type { KeyedGuideItem } from '@/lib/server/teaching-package/guide-answers';

type KeyedActivity = Pick<
  ActivityAction,
  'key' | 'options' | 'inputType' | 'evaluation' | 'prompt'
>;

export interface ActivityKeyEvidence {
  /** The approved answers of the scene's keyed guide items (settled items already out). */
  guideItems?: readonly Pick<KeyedGuideItem, 'answer'>[];
}

/** The widest response a numeric key accepts around its value (0 when it has no tolerance). */
function keyWidth(
  key: Extract<NonNullable<ActivityAction['key']>, { kind: 'numeric' }>,
  value: number,
): number {
  const absolute = key.tolerance?.absolute ?? 0;
  const relative = (key.tolerance?.relative ?? 0) * Math.abs(value);
  return Math.max(absolute, relative, 0);
}

/** Whether the key states this item's approved answer (fail closed). */
function statesItem(activity: KeyedActivity, item: Pick<KeyedGuideItem, 'answer'>): boolean {
  const key = activity.key;
  const approved = item.answer;
  if (!key) return false;
  switch (key.kind) {
    case 'numeric': {
      if (approved.type !== 'number') return false;
      const stated = `${key.value}${key.unit ? ` ${key.unit}` : ''}`;
      if (!statesApproved(approved, stated).match) return false;
      // A wider tolerance than the approved one would mark a wrong response right.
      const value = parseSingleNumber(key.value);
      if (value === null) return false;
      const width = keyWidth(key, value);
      if (width === 0) return true;
      return [value - width, value + width].every(
        (edge) =>
          statesApproved(approved, `${edge}${key.unit ? ` ${key.unit}` : ''}`).match === true,
      );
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

/** The supported calculation cues, at the start of the prompt only. */
const CALCULATION_CUE =
  /^(?:كم\s+ناتج|ما\s+ناتج|كم\s+يساوي|ما\s+قيمة|احسب\s+ناتج|احسب\s+قيمة|احسب|أوجد\s+ناتج|أوجد\s+قيمة|اوجد\s+ناتج|اوجد\s+قيمة|what\s+is|compute|calculate|evaluate)(?=\s|:)\s*:?\s*/iu;
/** Closing marks after the expression («؟», «?», «.», «=», «= ؟»). */
const CLOSING = /[\s؟?.:=]+$/u;

/** The value of the ONE closed calculation the prompt asks for, or null (unsupported). */
export function promptCalculationValue(prompt: string | null | undefined): number | null {
  if (typeof prompt !== 'string') return null;
  const text = prompt.normalize('NFKC').trim();
  const cue = CALCULATION_CUE.exec(text);
  if (!cue) return null;
  const expression = text.slice(cue[0].length).replace(CLOSING, '').trim();
  if (expression === '' || /[=<>≤≥≠≈]/u.test(expression)) return null;
  const parsed = parseMath(expression, 'plain');
  if (!parsed.ok || parsed.kind !== 'expression' || parsed.variables.length > 0) return null;
  const result = evaluate(parsed.ast, {});
  if (!result.ok || !Number.isFinite(result.value)) return null;
  if (Object.values(result.units).some((power) => power !== 0)) return null;
  return result.value;
}

function calculationAuthority(activity: KeyedActivity): boolean {
  const key = activity.key;
  if (!key || key.kind !== 'numeric' || key.unit) return false;
  const computed = promptCalculationValue(activity.prompt);
  if (computed === null) return false;
  const value = parseSingleNumber(normalizeDigits(key.value));
  if (value === null) return false;
  const expected =
    typeof key.decimals === 'number' && Number.isInteger(key.decimals) && key.decimals >= 0
      ? Number(computed.toFixed(key.decimals))
      : computed;
  const exact = Math.abs(value - expected) <= 1e-9 * Math.max(1, Math.abs(expected));
  // No tolerance wider than the rounding the key itself states.
  const allowed = typeof key.decimals === 'number' ? 0.5 * 10 ** -key.decimals : 0;
  return exact && keyWidth(key, value) <= allowed + 1e-12;
}

/**
 * The authority of one deterministic activity's key, or `null` (none: not scored). Only
 * an evaluable deterministic key can have one.
 */
export function activityKeyAuthority(
  activity: KeyedActivity,
  evidence: ActivityKeyEvidence = {},
): ActivityKeyAuthority | null {
  if (activity.evaluation !== 'deterministic' || !activityKeyEvaluable(activity)) return null;
  const items = evidence.guideItems ?? [];
  if (items.filter((item) => statesItem(activity, item)).length === 1) return 'teacher_guide';
  if (calculationAuthority(activity)) return 'deterministic_calculation';
  return null;
}
