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
 *   the book's own options, whose texts the guide answer does not carry) is never verified.
 *   GTP fix-plan V1.1 C1: a true/false key is verified only through its binding to a guide
 *   `bool` item whose statement the prompt restates (`verifyTrueFalseBinding`).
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
 * A key that matches one guide item is not proof that the prompt asks THAT item: since the
 * L3 correction B1 the binding also reads the item's own question text
 * (`promptAsksItemTask`). Residual: an expression key graded by equivalence still accepts
 * an equivalent learner response of another form (a «expand» task answered unexpanded).
 *
 * Pure; never throws; logs nothing (keys and answers are grading secrets).
 */
import type { ActivityAction, ActivityAuthority } from '@openmaic/dsl';

import {
  activityKeyEvaluable,
  assessActivityKey,
  evaluateActivityResponse,
  type ActivityKeyAuthority,
} from '@/lib/interaction/activity';
import { answerKeysOfActivity, gradeTypedResponse } from '@/lib/interaction/typed-answers';
import {
  equal,
  evaluate,
  evaluateExact,
  hasExpressionForm,
  normalizeDigits,
  parseMath,
  readExactNumber,
  roundExact,
  sameWrittenStructure,
  toNumber,
  type Num,
} from '@/lib/math-evaluator';
import {
  numberKeyIsApproved,
  restatesBookItem,
  sameNegationCount,
  statesApproved,
} from '@/lib/server/teaching-package/check-quiz-keys';
import {
  normalizeGuideText,
  normalizeGuideUnit,
} from '@/lib/server/teaching-package/guide-answer-compare';
import {
  statedExpressionForm,
  statedNumberForm,
  statedRounding,
} from '@/lib/server/teaching-package/task-semantics';
import {
  guideItemQuestionIsOwn,
  guideItemQuestionText,
  parseGuideLabel,
  type KeyedGuideItem,
  type ModelAnswerGuideItem,
  type ResolvedGuideItem,
  type ResolvedTeacherGuide,
} from '@/lib/server/teaching-package/guide-answers';
import type {
  KafuoTeacherGuideAnswer,
  KafuoTeacherGuideModelAnswer,
} from '@/lib/types/teaching-package';

type KeyedActivity = Pick<
  ActivityAction,
  'key' | 'options' | 'inputType' | 'evaluation' | 'prompt'
>;
type NumericKey = Extract<NonNullable<ActivityAction['key']>, { kind: 'numeric' }>;
type NumberAnswer = Extract<KafuoTeacherGuideAnswer, { type: 'number' }>;

export interface BindableChoiceOption {
  letter?: string;
  label: string;
  isCorrect?: boolean;
}

/**
 * GT-05c: a pinned bank question supplied by trusted caller evidence, carrying its exact
 * option texts and approved answer. Never trusted without matching `questionId` and
 * `rowVersion` and verified option-text mapping (never letter-only).
 */
export interface BindableBankQuestion {
  questionId: number;
  rowVersion: number;
  prompt: string;
  kind: 'choice' | 'numeric' | 'math_expression' | 'true_false' | 'text';
  answer: KafuoTeacherGuideAnswer;
  options?: readonly BindableChoiceOption[];
}

export interface ActivityKeyEvidence {
  /** The approved answers of the scene's keyed guide items (settled items already out). */
  guideItems?: readonly (Pick<KeyedGuideItem, 'answer'> & {
    questionText?: string;
    ownQuestion?: false;
    choiceOptions?: readonly BindableChoiceOption[];
  })[];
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
  // GTP fix-plan V1.1 C4: a key with a `rounding` (kept only when the bound item states it)
  // is graded at that exact precision, not within half a unit around its own value.
  if (key.rounding === 'required' || key.rounding === 'at_least') {
    return toleranceWidth(key, value);
  }
  const decimals = keyDecimals(key);
  const rounding =
    typeof decimals === 'number'
      ? Math.abs(value - roundTo(value, decimals)) + 0.5 * 10 ** -decimals
      : 0;
  return Math.max(toleranceWidth(key, value), rounding);
}

/**
 * A text states the approved number itself (one number, the same value). C4 (R3-07): read
 * exactly from both written forms, never within a width that grows with the value.
 */
function statesNumberExactly(text: string, approved: NumberAnswer): boolean {
  const value = singleExactNumber(text);
  const target = approvedExact(approved);
  return value !== null && target !== null && equal(value, target);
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

/** Canonical choice option letter (A–F), normalizing Arabic option letters أ/ب/ج/د. */
const CHOICE_LETTER_MAP: Readonly<Record<string, string>> = {
  A: 'A',
  B: 'B',
  C: 'C',
  D: 'D',
  E: 'E',
  F: 'F',
  أ: 'A',
  ا: 'A',
  إ: 'A',
  آ: 'A',
  ب: 'B',
  ج: 'C',
  د: 'D',
};

function canonicalChoiceLetter(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/^[(\[\s]+|[)\].:،\-\s]+$/gu, '');
  if (!trimmed) return null;
  return CHOICE_LETTER_MAP[trimmed] ?? CHOICE_LETTER_MAP[trimmed.toUpperCase()] ?? null;
}

/**
 * GT-05c: extract printed book option texts (e.g. «أ) ... ب) ... ج) ... د) ...» or
 * «A) ... B) ...») from an item's own question text. Requires at least two distinct
 * canonical option letters so an incidental letter is never mistaken for option mappings.
 */
export function extractBookChoiceOptions(questionText: string): Map<string, string> {
  const out = new Map<string, string>();
  if (!questionText || !questionText.trim()) return out;
  const marker =
    /(?:^|[\s،,؛;\n])(?:\(\s*([A-Fa-f]|[أاإآبجد])\s*\)|([A-Fa-f]|[أاإآبجد])\s*[)\-.:])\s*/gu;
  const matches: Array<{ letter: string; start: number; textStart: number }> = [];
  let match: RegExpExecArray | null;
  while ((match = marker.exec(questionText)) !== null) {
    const rawLetter = match[1] ?? match[2];
    const letter = canonicalChoiceLetter(rawLetter);
    if (!letter) continue;
    matches.push({
      letter,
      start: match.index,
      textStart: match.index + match[0].length,
    });
  }
  if (matches.length < 2) return out;
  const seen = new Set<string>();
  for (let i = 0; i < matches.length; i += 1) {
    const current = matches[i]!;
    if (seen.has(current.letter)) return new Map<string, string>();
    seen.add(current.letter);
    const end = i + 1 < matches.length ? matches[i + 1]!.start : questionText.length;
    const text = questionText
      .slice(current.textStart, end)
      .trim()
      .replace(/[،,؛;.]+$/u, '')
      .trim();
    if (!text) return new Map<string, string>();
    out.set(current.letter, text);
  }
  return out.size >= 2 ? out : new Map<string, string>();
}

interface TrustedChoiceOptionSet {
  optionTexts: string[];
  correctIndex: number;
}

/**
 * GT-05c: resolve the COMPLETE trusted option-text set and unique correct option index for a
 * choice-typed approved answer from explicit `choiceOptions` or the item's own printed book
 * options. Fails closed (`null`) when options are missing, fewer than two, ambiguous, or
 * duplicate, or when the correct answer cannot be identified unambiguously.
 */
function trustedChoiceOptionsOf(
  item: Pick<KeyedGuideItem, 'answer'> & {
    questionText?: string;
    ownQuestion?: false;
    choiceOptions?: readonly BindableChoiceOption[];
  },
): TrustedChoiceOptionSet | null {
  if (item.answer.type !== 'choice') return null;
  const targetLetter = canonicalChoiceLetter(item.answer.value);
  let optionTexts: string[] = [];
  let correctIndex = -1;

  if (item.choiceOptions && item.choiceOptions.length > 0) {
    if (item.choiceOptions.length < 2) return null;
    if (item.choiceOptions.some((opt) => !opt.label || !opt.label.trim())) return null;
    optionTexts = item.choiceOptions.map((opt) => opt.label.trim());
    const byFlag = item.choiceOptions
      .map((opt, idx) => (opt.isCorrect === true ? idx : -1))
      .filter((idx) => idx >= 0);
    if (byFlag.length === 1) {
      correctIndex = byFlag[0]!;
    } else if (byFlag.length > 1) {
      return null;
    } else if (targetLetter) {
      const byLetter = item.choiceOptions
        .map((opt, idx) => (canonicalChoiceLetter(opt.letter) === targetLetter ? idx : -1))
        .filter((idx) => idx >= 0);
      if (byLetter.length !== 1) return null;
      correctIndex = byLetter[0]!;
    } else {
      return null;
    }
  } else {
    if (!targetLetter || item.ownQuestion === false || !item.questionText) return null;
    const extracted = extractBookChoiceOptions(item.questionText);
    if (extracted.size < 2 || !extracted.has(targetLetter)) return null;
    const entries = [...extracted.entries()];
    optionTexts = entries.map(([, text]) => text);
    correctIndex = entries.findIndex(([letter]) => letter === targetLetter);
  }

  if (correctIndex < 0 || optionTexts.length < 2) return null;
  // Reject ambiguous or duplicate trusted source options (every pair must be distinct).
  for (let i = 0; i < optionTexts.length; i += 1) {
    for (let j = i + 1; j < optionTexts.length; j += 1) {
      if (
        choiceLabelMatchesTrustedText(optionTexts[i]!, optionTexts[j]!) ||
        choiceLabelMatchesTrustedText(optionTexts[j]!, optionTexts[i]!)
      ) {
        return null;
      }
    }
  }
  return { optionTexts, correctIndex };
}

/**
 * GT-05c: enforce a complete one-to-one bijection between the activity's options and the
 * trusted item's published option texts (reordering accepted; missing, extra, duplicate,
 * invented, ambiguous, or wrong-key options rejected).
 */
function matchesCompleteBookChoiceOptions(
  options: ReadonlyArray<{ value: string; label: string }>,
  keyValues: readonly string[] | undefined,
  trusted: TrustedChoiceOptionSet,
): boolean {
  if (!keyValues || keyValues.length !== 1) return false;
  if (options.length !== trusted.optionTexts.length) return false;
  if (new Set(options.map((opt) => opt.value)).size !== options.length) return false;
  const matchedTrusted = new Set<number>();
  let keyedTrustedIndex = -1;
  for (const option of options) {
    const matches: number[] = [];
    for (let j = 0; j < trusted.optionTexts.length; j += 1) {
      if (choiceLabelMatchesTrustedText(option.label, trusted.optionTexts[j]!)) {
        matches.push(j);
      }
    }
    if (matches.length !== 1) return false;
    const targetIdx = matches[0]!;
    if (matchedTrusted.has(targetIdx)) return false;
    matchedTrusted.add(targetIdx);
    if (option.value === keyValues[0]) keyedTrustedIndex = targetIdx;
  }
  return (
    matchedTrusted.size === trusted.optionTexts.length && keyedTrustedIndex === trusted.correctIndex
  );
}

function choiceLabelMatchesTrustedText(label: string, trustedText: string): boolean {
  if (!label.trim() || !trustedText.trim()) return false;
  if (statesApproved({ type: 'text', value: trustedText }, label).match) return true;
  const normLabel = normalizeGuideText(label).trim();
  const normTrusted = normalizeGuideText(trustedText).trim();
  if (normLabel !== '' && normLabel === normTrusted) return true;
  const numLabel = singleExactNumber(label);
  const numTrusted = singleExactNumber(trustedText);
  return numLabel !== null && numTrusted !== null && equal(numLabel, numTrusted);
}

/**
 * The guide reading (fail closed): whether the key states this item's approved answer as
 * `check-quiz-keys` reads a key. Used to COUNT candidate items (a rejection when not
 * exactly one); never authority on its own.
 */
function readsAsItem(
  activity: KeyedActivity,
  item: Pick<KeyedGuideItem, 'answer'> & {
    questionText?: string;
    ownQuestion?: false;
    choiceOptions?: readonly BindableChoiceOption[];
  },
): boolean {
  const key = activity.key;
  const approved = item.answer;
  if (!key) return false;
  switch (key.kind) {
    case 'numeric': {
      if (approved.type !== 'number') return false;
      if (statesApproved(approved, `${key.value}${key.unit ? ` ${key.unit}` : ''}`).match) {
        return true;
      }
      // GT-05a: share exact numeric lexeme reading (`readExactNumber`) so valid scientific
      // notation (`1e-7`) and exact fractions (`1/4` for `0.25`) verify with matching units.
      if (approved.unit) {
        const keyUnit = (key.unit ?? '').trim();
        if (!keyUnit || normalizeGuideUnit(keyUnit) !== normalizeGuideUnit(approved.unit)) {
          return false;
        }
      } else if ((key.unit ?? '').trim() !== '') {
        return false;
      }
      const keyed = readExactNumber(key.value);
      const target = approvedExact(approved);
      return keyed !== null && target !== null && equal(keyed.value, target);
    }
    case 'math_expression': {
      if (approved.type !== 'text' && approved.type !== 'number') return false;
      return (
        gradeTypedResponse(String(approved.value), answerKeysOfActivity(key)).outcome === 'correct'
      );
    }
    case 'choice': {
      if (approved.type === 'bool') return false;
      const options = activity.options ?? [];
      if (approved.type === 'choice') {
        const trusted = trustedChoiceOptionsOf(item);
        if (!trusted) return false;
        return matchesCompleteBookChoiceOptions(options, key.values, trusted);
      }
      const keyed = options.find((option) => option.value === key.values?.[0]);
      if (!keyed) return false;
      if (!statesApproved(approved, keyed.label).match) return false;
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
function isApprovedAnswer(
  activity: KeyedActivity,
  item: Pick<KeyedGuideItem, 'answer'> & {
    questionText?: string;
    ownQuestion?: false;
    choiceOptions?: readonly BindableChoiceOption[];
  },
): boolean {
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
      // GT-05a: read exact lexeme (supports scientific notation & fractions, not just parseSingleNumber).
      const keyed = readExactNumber(key.value);
      if (!keyed) return false;
      const value = toNumber(keyed.value);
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
      // C4: the same as written in any term OR factor order («(x+2)(x+1)» is «(x+1)(x+2)»).
      return (
        sameWrittenForm(key.expression, String(approved.value)) ||
        sameWrittenStructure(key.expression, key.syntax ?? 'plain', String(approved.value), 'plain')
      );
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
/** C4: a trailing rounding clause after the expression (read only when one is stated). */
const ROUNDING_TAIL =
  /\s*[،,(]?\s*(?:مقر\p{M}*ب|قر\p{M}*ب|ل[أا]قرب|round|to\s+(?:the\s+)?nearest|to\s+\d+\s+decimal)[\s\S]*$/iu;
/**
 * C-review m3: an operation after the rounding clause («ثم أضف 1», "then add 1", «+ 1»): the
 * prompt is then not one closed calculation (the tail is never cut off with it).
 */
const OPERATION_AFTER_ROUNDING =
  /(?:^|[\s،,])(?:ثم|و?[أا]ضف|و?[أا]طرح|و?[أا]ضرب|و?[أا]قسم|و?اجمع|then|add|subtract|multiply|divide|plus|minus|times)(?=[\s،,.؟?]|$)|[+\-−×*÷/^]/iu;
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
  let expression = text.slice(cue[0].length).replace(CLOSING, '').trim();
  // C4: a rounding the prompt states («… مقرّبًا لأقرب جزء من مئة», "… to 2 decimal
  // places") closes the calculation; only a clause `statedRounding` reads is taken off.
  if (statedRounding(text)) {
    const tail = ROUNDING_TAIL.exec(expression)?.[0] ?? '';
    if (OPERATION_AFTER_ROUNDING.test(tail)) return null;
    expression = expression.replace(ROUNDING_TAIL, '').replace(CLOSING, '').trim();
  }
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

/**
 * GTP fix-plan V1.1 C4 (R3-07): the ONE number a text holds, read EXACTLY from its written
 * lexeme (`parseSingleNumber`'s rule for "one number", never through a JS number, which
 * prints 0.0000001 as `1e-7`). Null: none, several, or unreadable. C-review m11: spaces
 * between digits are kept («5 6» is two numbers, never 56); only a sign written apart from
 * its digits («- 5») is joined. Exported for tests.
 */
export function singleExactNumber(text: string): Num | null {
  const lexemes =
    normalizeDigits(text)
      .replace(/-\s+(?=\d)/gu, '-')
      .match(/(?:(?<![\p{L}\p{N}_.])-)?\d+(?:\.\d+)?/gu) ?? [];
  return lexemes.length === 1 ? (readExactNumber(lexemes[0]!)?.value ?? null) : null;
}

/** An approved guide number as an exact rational (its shortest written form). */
function approvedExact(approved: NumberAnswer): Num | null {
  return readExactNumber(String(approved.value))?.value ?? null;
}

const computedNum = (computed: PromptCalculation): Num | null =>
  computed.exact ? ({ exact: true, n: computed.exact.n, d: computed.exact.d } as Num) : null;

/**
 * Round-3 fix 7, C4 (R3-07): whether a written value IS the computed one: an exact rational
 * is compared exactly (the value read from its own lexeme); a float result (π, a root)
 * within float noise (an absolute 1e-9 for a whole number).
 */
function equalsComputed(value: Num, computed: PromptCalculation): boolean {
  const exact = computedNum(computed);
  if (exact) return value.exact && equal(value, exact);
  const number = toNumber(value);
  return Number.isInteger(number)
    ? Math.abs(number - computed.value) <= 1e-9
    : same(number, computed.value);
}

/**
 * C4 (R3-07): the computed value rounded at `places` equals the key — exactly for a rational
 * result, and for a float result within a thousandth of the last place (a width set by the
 * task's precision, never by the size of the value).
 */
function roundsTo(value: Num, computed: PromptCalculation, places: number): boolean {
  const exact = computedNum(computed);
  if (exact) {
    const rounded = roundExact(exact, places);
    return rounded !== null && value.exact && equal(value, rounded);
  }
  return Math.abs(toNumber(value) - roundTo(computed.value, places)) <= 10 ** -places / 1000;
}

/**
 * Whether a numeric key's value IS the computed value (its unit not read here). C4: the key
 * is read from its own text; a rounding is authorized only by the PROMPT's own instruction
 * (`statedRounding`), never by the key's `decimals` alone.
 */
function statesCalculation(
  key: NumericKey,
  computed: PromptCalculation,
  prompt: string | null | undefined,
): boolean {
  const keyed = readExactNumber(key.value);
  const decimals = keyDecimals(key);
  if (!keyed || decimals === null) return false;
  const tolerance = toleranceWidth(key, toNumber(keyed.value));
  const stated = statedRounding(prompt);
  if (stated) {
    // The task's precision: the key is the computed value rounded there, exactly.
    return (
      decimals === stated.decimals &&
      tolerance === 0 &&
      roundsTo(keyed.value, computed, stated.decimals)
    );
  }
  // Round-3 fix 7: an exact result terminates iff its denominator has only 2s and 5s (1 ÷ 1024
  // is a finite decimal past 9 places); a float result keeps the 9-place reading.
  const finite = computed.exact
    ? terminatingDenominator(computed.exact.d)
    : terminates(computed.value);
  // A finite decimal (or an exact fraction key) is keyed exactly: any rounding or tolerance
  // would accept a different value (P4: «0.4 + 0.3» keyed 1 to 0 places accepts 1.4).
  if (finite || (computed.exact && keyed.form === 'fraction')) {
    return equalsComputed(keyed.value, computed) && decimals === undefined && tolerance === 0;
  }
  // C4: no finite decimal form (1 ÷ 3) and no rounding the prompt states: no authority (the
  // key's own `decimals` would invent the task's precision).
  return false;
}

/** Challenge 2 (P2): whether the key states the prompt's own calculation. */
function statesPromptCalculation(activity: KeyedActivity, computed: PromptCalculation): boolean {
  const key = activity.key;
  if (!key) return false;
  switch (key.kind) {
    case 'numeric':
      return statesCalculation(key, computed, activity.prompt);
    case 'choice': {
      const keyed = (activity.options ?? []).find((option) => option.value === key.values?.[0]);
      const value = keyed ? singleExactNumber(keyed.label) : null;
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
    statesCalculation(key, computed, activity.prompt)
  ) {
    return 'deterministic_calculation';
  }
  return null;
}

/**
 * GTP fix-plan V1.1 C3 + C4: the activity as its TASK grades it, from its verified binding's
 * SOURCE — the bound guide item's own question text, or for a calculation the prompt that
 * states it — never from what the generated key claims:
 * - C3: a numeric key bound to an item whose approved answer has a unit requires the unit
 *   (whatever `unitRequired` said);
 * - C4: the written `form` and the `rounding` (with its `decimals`) the source states
 *   (`task-semantics.ts`); a stored form or rounding the source does not state is dropped
 *   (the task takes any form at today's precision).
 * No verified binding: the activity unchanged (it is not graded anyway).
 */
export function taskKeyOf<T extends Pick<ActivityAction, 'key' | 'prompt'>>(
  activity: T,
  verified: Pick<VerifiedActivityBinding, 'item' | 'binding'> | null | undefined,
): T {
  const key = activity.key;
  if (!key || !verified) return activity;
  const item = verified.item;
  // C-review m4: never from a whole-unit fallback text (another item's instruction).
  const source = item
    ? item.ownQuestion === false
      ? ''
      : item.questionText
    : verified.binding?.source === 'calculation'
      ? (activity.prompt ?? '')
      : '';
  if (key.kind === 'numeric') {
    const { form: _form, rounding: _rounding, ...next } = key;
    const approved = item?.answer;
    if (next.unit && next.unitRequired !== true && approved?.type === 'number' && approved.unit) {
      next.unitRequired = true;
    }
    const form = statedNumberForm(source);
    const rounding = statedRounding(source);
    return {
      ...activity,
      key: {
        ...next,
        ...(form ? { form } : {}),
        ...(rounding ? { decimals: rounding.decimals, rounding: rounding.rounding } : {}),
      },
    };
  }
  if (key.kind === 'math_expression') {
    const { form: _form, ...next } = key;
    // GT-05 / RN-44a: preserve the source-requested mathematical form unconditionally.
    // Never drop form requirements because a generated key conflicts; conflicting keys
    // are rejected at authority verification (`keySatisfiesSourceForm`) instead.
    const form = statedExpressionForm(source);
    return { ...activity, key: { ...next, ...(form ? { form } : {}) } };
  }
  return activity;
}

/**
 * GT-05 / RN-44a: when the bound source explicitly requests an expression form (`expanded`,
 * `factored`, `simplified`), the generated math-expression key MUST itself satisfy that form.
 * A conflicting key has no grading authority (`verifyActivityBinding` returns `null`) rather
 * than silently loosening the task's form requirement.
 */
function keySatisfiesSourceForm(activity: KeyedActivity, source: string): boolean {
  const key = activity.key;
  if (!key || key.kind !== 'math_expression') return true;
  const form = statedExpressionForm(source);
  if (!form) return true;
  const parsed = parseMath(key.expression, key.syntax ?? 'plain');
  return parsed.ok && parsed.kind === 'expression' && hasExpressionForm(parsed.ast, form);
}

/**
 * C4 (generation gate): the authored key with any `form` or `rounding` its binding's source
 * does not state taken out (in place; idempotent). A stated one is kept as authored.
 */
export function dropUnstatedTaskSemantics(
  activity: Pick<ActivityAction, 'key' | 'prompt'>,
  verified: Pick<VerifiedActivityBinding, 'item' | 'binding'> | null | undefined,
): void {
  const key = activity.key as Record<string, unknown> | undefined;
  if (!key || (key.kind !== 'numeric' && key.kind !== 'math_expression')) return;
  const task = (taskKeyOf(activity, verified ?? null).key ?? {}) as Record<string, unknown>;
  if (key.form !== undefined && (!verified || key.form !== task.form)) delete key.form;
  if (
    key.rounding !== undefined &&
    (!verified || key.rounding !== task.rounding || key.decimals !== task.decimals)
  ) {
    delete key.rounding;
  }
}

// ── GTP fix-plan V1.1 C2: the activity's authority binding ─────────────────────────────

/**
 * C2: one teacher-guide item an activity may be bound to, with its own book question text
 * (`guideItemQuestionText`; '' when the unit text is unknown). A keyed item carries its
 * approved `answer`; a reference item its `modelAnswer` (C1, open text).
 */
export interface BindableGuideItem {
  contentUnitId: string;
  number: number | null;
  letter: string | null;
  display: string;
  answer?: KafuoTeacherGuideAnswer;
  modelAnswer?: KafuoTeacherGuideModelAnswer;
  questionText: string;
  /**
   * C-review m4: `false` when `questionText` is the whole-unit fallback (the unit does not
   * print this numbered item): no form or rounding is read from it.
   */
  ownQuestion?: false;
  /** GT-05c: optional trusted option-text mapping for book-choice items (never letter-only). */
  choiceOptions?: readonly BindableChoiceOption[];
}

/** C2: a resolved guide item as a bindable one (its question text given). */
export function bindableGuideItem(
  item: ResolvedGuideItem & { answer?: KafuoTeacherGuideAnswer; modelAnswer?: unknown },
  questionText: string,
  ownQuestion = true,
): BindableGuideItem {
  return {
    contentUnitId: String(item.contentUnitId),
    number: item.number,
    letter: item.letter,
    display: item.display,
    ...(item.answer ? { answer: item.answer } : {}),
    ...(item.modelAnswer ? { modelAnswer: item.modelAnswer as KafuoTeacherGuideModelAnswer } : {}),
    questionText,
    ...(ownQuestion ? {} : { ownQuestion: false as const }),
  };
}

/**
 * GT-05a: build the exact per-scene bindable guide items for ONE outline from a
 * `GuideAnswerGuard` (its keyed items, check items before their try, and model-answer
 * reference items). Shared by both the generation gate (`activity-generation-gate.ts`) and
 * grade-time authority verification (`learner-activity.ts`) so generation and grading use
 * the exact same slide task scope.
 */
export function bindableGuideItemsForOutline(
  guard:
    | {
        planOf(outlineId: string):
          | {
              items?: readonly KeyedGuideItem[];
              beforeTry?: readonly KeyedGuideItem[];
              modelAnswers?: readonly ModelAnswerGuideItem[];
            }
          | undefined;
        itemQuestionText?(item: ResolvedGuideItem): string;
        itemQuestionIsOwn?(item: ResolvedGuideItem): boolean;
      }
    | null
    | undefined,
  outlineId: string,
): BindableGuideItem[] {
  const plan = guard ? guard.planOf(outlineId) : undefined;
  if (!plan) return [];
  return [...(plan.items ?? []), ...(plan.beforeTry ?? []), ...(plan.modelAnswers ?? [])]
    .filter((item) => typeof item?.contentUnitId === 'string')
    .map((item) =>
      bindableGuideItem(
        item,
        guard?.itemQuestionText?.(item) ?? '',
        guard?.itemQuestionIsOwn?.(item) ?? true,
      ),
    );
}

/**
 * C2 (grade time): every item of a resolved guide an activity can be bound to — its keyed
 * items and its reference items with a model answer — each with its own question text read
 * from the run's prompt unit texts (the SAME texts the generation gate read).
 */
export function guideBindableItems(
  resolved: Pick<ResolvedTeacherGuide, 'keyed' | 'modelAnswers'>,
  unitTexts: ReadonlyMap<string, string>,
): BindableGuideItem[] {
  const bindable = (item: ResolvedGuideItem & { answer?: KafuoTeacherGuideAnswer }) => {
    const unit = unitTexts.get(String(item.contentUnitId)) ?? '';
    return bindableGuideItem(
      item,
      guideItemQuestionText(unit, item),
      guideItemQuestionIsOwn(unit, item),
    );
  };
  return [
    ...resolved.keyed.map((item: KeyedGuideItem) => bindable(item)),
    ...resolved.modelAnswers.map((item: ModelAnswerGuideItem) => bindable(item)),
  ];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const sameLetter = (a: string | null | undefined, b: string | null | undefined) =>
  (a ?? null) === (b ?? null);

/**
 * C2: the ONE guide item an activity's `authority` names, or null (none, an unknown item,
 * or more than one match). Two forms: the gate's stored binding (`unitId`, `number`,
 * `letter`) and the author's reference (`item`: the label the slide names it by, «1A»,
 * «س11b»), read with `parseGuideLabel`.
 */
export function resolveGuideBinding(
  raw: unknown,
  items: readonly BindableGuideItem[],
): BindableGuideItem | null {
  if (!isRecord(raw) || raw.source !== 'guide_item') return null;
  let matches: BindableGuideItem[];
  if (typeof raw.unitId === 'string' && Number.isInteger(raw.number)) {
    const letter = typeof raw.letter === 'string' ? raw.letter : null;
    matches = items.filter(
      (item) =>
        item.contentUnitId === raw.unitId &&
        item.number === raw.number &&
        sameLetter(item.letter, letter),
    );
  } else if (typeof raw.item === 'string') {
    const label = parseGuideLabel(raw.item);
    if (label.number === null) return null;
    matches = items.filter(
      (item) => item.number === label.number && sameLetter(item.letter, label.letter),
    );
  } else {
    return null;
  }
  const distinct = new Map(
    matches.map((item) => [`${item.contentUnitId}|${item.number}|${item.letter ?? ''}`, item]),
  );
  return distinct.size === 1 ? [...distinct.values()][0]! : null;
}

/**
 * GTP fix-plan V1.1 C-review M1: the phrase that makes a bare number a citation — «السؤال»,
 * «تدرّب», «تمرين», «بند», «س», «Question», «Exercise», «Q», «#» (an optional و/ف/ب/ل and
 * «ال» before an Arabic word, an optional «رقم» or `:`/`.`/`-` after it).
 */
const NUMBER_CITATION =
  '(?:(?<![\\p{L}\\p{N}])[وفبل]?(?:ال)?(?:سؤال|تدريب|تدرب|تمرين|بند)|(?<![\\p{L}\\p{N}])[وفبل]?س|(?<![\\p{L}\\p{N}])(?:question|exercise|ex|item|q)|#)\\s*(?:رقم\\s*)?[:.\\-]?\\s*';
const TASHKEEL = /[ً-ْٰـ]/gu;

/**
 * C2: the prompt names the item by its label as the slide names it («1A», «س11b»). C-review
 * M1: a label that is only a number is cited only with a citation phrase («السؤال 3»,
 * «تدرّب ٣», «س3»): a bare «3» in «اذكر 3 أسباب» is not a citation.
 */
function citesItem(prompt: string, item: BindableGuideItem): boolean {
  const pattern = citationPattern(item, 'iu');
  return pattern !== null && pattern.test(citationText(prompt));
}

/** The prompt as the citation is read in it: one digit form, no tashkeel. */
const citationText = (prompt: string): string => normalizeDigits(prompt).replace(TASHKEEL, '');

/** The item's label as a prompt cites it ({@link citesItem}), or null (an empty label). */
function citationPattern(item: BindableGuideItem, flags: string): RegExp | null {
  const label = normalizeDigits(item.display).replace(/\s+/gu, '');
  if (label === '') return null;
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const prefix = /^\d+$/u.test(label) ? NUMBER_CITATION : '(?<![\\p{L}\\p{N}])';
  return new RegExp(`${prefix}${escaped}(?![\\p{L}\\p{N}])`, flags);
}

/**
 * C2: the prompt cites the item (its label) or restates it (the check-quiz statement rule:
 * the item's own question text, no added or dropped negation).
 */
export function promptNamesItem(
  prompt: string | null | undefined,
  item: BindableGuideItem,
): boolean {
  const text = typeof prompt === 'string' ? prompt : '';
  return (
    citesItem(text, item) ||
    restatesBookItem(text, item.questionText === '' ? null : item.questionText, item.number)
  );
}

// ── L3 correction B1 (GT-05): the prompt asks the bound item's OWN task ────────────────

/**
 * Words that give an instruction or point at the item and name no task of their own: a
 * prompt made only of these (and the citation) is a plain reference. Read through
 * {@link taskWordsIn}'s own normalization.
 */
const TASK_NEUTRAL_WORDS = [
  // English
  'the and for with from that this these those what which who whose when where how many much',
  'find solve compute calculate evaluate determine work out show state give write type enter',
  'choose select pick answer answers question questions exercise item value result results',
  'your you are was were does did can will has have its into then now please try here below',
  'above following correct option options box blank step steps unit units using use not never',
  'book page slide',
  // Arabic
  'احسب أوجد اوجد جد حدد عين اكتب أكتب ادخل أدخل اختر اختار حل حلّ أجب اجب أكمل اكمل حاول جرب',
  'نجد نحسب نوجد نكتب نحل ناتج الناتج قيمة القيمة السؤال سؤال الأسئلة تمرين التمرين تدرب تدريب',
  'بند مسألة المسألة الإجابة إجابة إجابتك اجابتك الجواب جواب جوابك الحل حلك ناتجك الصحيح الصحيحة',
  'المناسب المناسبة التالي التالية الآتي الآتية الفراغ بنفسك خطوة خطوات الكتاب كتاب صفحة الشريحة',
  'هذا هذه ذلك تلك الذي التي الذين اللذين عند عندما إذا اذا كان كانت يكون تكون ثم الآن هنا هناك',
  'على إلى الى عن من في ما ماذا لماذا كيف كم هل هو هي هم وفي وما ومن وعن وهو وهي فما أي أيّ اي',
  'ليس ليست غير',
].join(' ');

/** A word without its article and joined prepositions («وال», «بال», «لل», «ال»). */
const TASK_WORD_PREFIX = /^(?:وال|فال|بال|كال|لل|ال)(?=\p{L}{3,}$)/u;

/** One joined Arabic particle («لسيارة», «بسرعة») before a word of four letters or more. */
const TASK_WORD_PARTICLE = /^[وفبلك](?=[ء-ي]{4,}$)/u;

/**
 * The letter runs of `text`, normalized, as comparable words of three letters or more:
 * the article and joined particles off, an English plural «s» off. Every text is read the
 * same way, so a word always compares with itself.
 */
function rawTaskWords(text: string): string[] {
  const out: string[] = [];
  for (const run of normalizeGuideText(text).match(/\p{L}+/gu) ?? []) {
    let word = run.replace(TASK_WORD_PREFIX, '');
    if (word === run) word = word.replace(TASK_WORD_PARTICLE, '');
    if (/^[a-z]{4,}s$/u.test(word)) word = word.slice(0, -1);
    if (word.length >= 3) out.push(word);
  }
  return out;
}

/** The same word, or one continuing the other («ضلع» / «ضلعه», «تقطع» / «تقطعها»). */
const sameTaskWord = (a: string, b: string): boolean =>
  a === b || (a.length < b.length ? b.startsWith(a) : a.startsWith(b));

/** How many of `words` the text behind `pool` also says. */
const taskWordsShared = (words: readonly string[], pool: readonly string[]): number =>
  words.filter((word) => pool.some((other) => sameTaskWord(word, other))).length;

const TASK_NEUTRAL = new Set(rawTaskWords(TASK_NEUTRAL_WORDS));

/** The distinct words of `text` that say what is asked (never an instruction word). */
function taskWordsIn(text: string): string[] {
  return [...new Set(rawTaskWords(text).filter((word) => !TASK_NEUTRAL.has(word)))];
}

/** The numbers `text` writes, each in one form («٤٨» is «48», «12.50» is «12.5»). */
function taskNumbersIn(text: string): string[] {
  return (normalizeGuideText(text).match(/\d+(?:\.\d+)?/gu) ?? []).map((n) => String(Number(n)));
}

const sameGuideItem = (a: BindableGuideItem, b: BindableGuideItem): boolean =>
  a.contentUnitId === b.contentUnitId && a.number === b.number && sameLetter(a.letter, b.letter);

/**
 * L3 correction B1 (GT-05; independent L3 audit, agent C): whether `prompt` asks the bound
 * item's OWN task — the judgment a key's authority rests on, at generation, at editor
 * readiness and at grade time alike (all three call {@link verifyActivityBinding}).
 *
 * Citing a label names WHICH item; it does not make the prompt that item's question. A
 * prompt has the item's authority when it
 * - restates the item (the check-quiz statement rule: its own question text, the same
 *   negation), or
 * - cites the label and says nothing else of its own (a plain reference: «حل السؤال 3»),
 *   or
 * - cites the label and what it adds stays inside the item's own question text: every
 *   number it writes is one the question (or the approved answer's unit) writes; it carries
 *   the same negation; at least three in five of what it says (its own words and the
 *   givens it repeats) are the question's; and no other item on the slide matches it
 *   better.
 *
 * Everything else has no authority: changed values, another task under the same label, the
 * neighbouring item's wording. So does a prompt with words of its own when the item's own
 * question text is unknown (`''`, or the whole-unit fallback): its task cannot be
 * established, and the caller applies the C-R policy. Deterministic; never a model call.
 */
export function promptAsksItemTask(
  prompt: string | null | undefined,
  item: BindableGuideItem,
  items: readonly BindableGuideItem[] = [],
): boolean {
  const text = typeof prompt === 'string' ? prompt : '';
  if (restatesBookItem(text, item.questionText === '' ? null : item.questionText, item.number)) {
    return true;
  }
  if (!citesItem(text, item)) return false;
  const strip = citationPattern(item, 'giu');
  const rest = strip ? citationText(text).replace(strip, ' ') : text;
  const words = taskWordsIn(rest);
  const numbers = taskNumbersIn(rest);
  if (words.length === 0 && numbers.length === 0) return true;
  const own = item.ownQuestion === false ? '' : item.questionText;
  if (own.trim() === '') return false;
  const unit = item.answer?.type === 'number' ? (item.answer.unit ?? '') : '';
  const written = new Set([...taskNumbersIn(own), ...taskNumbersIn(unit)]);
  if (numbers.some((number) => !written.has(number))) return false;
  if (!sameNegationCount(rest, own)) return false;
  if (words.length === 0) return true;
  // What the prompt says of its own, in words and in the givens it repeats (each number
  // is already one of the question's): at least three in five are the question's.
  const shared = taskWordsShared(words, rawTaskWords(own)) + numbers.length;
  if (shared * 5 < (words.length + numbers.length) * 3) return false;
  return !items.some((other) => {
    if (sameGuideItem(other, item)) return false;
    if (other.ownQuestion === false || other.questionText.trim() === '') return false;
    const theirs = new Set(taskNumbersIn(other.questionText));
    const score =
      taskWordsShared(words, rawTaskWords(other.questionText)) +
      numbers.filter((number) => theirs.has(number)).length;
    return score > shared;
  });
}

/**
 * L3 correction B1: two DIFFERENT book items ask the same task — each prints its own
 * question, and the two read word for word the same once their values are set aside
 * («… الذي محيطه 48 سم» / «… الذي محيطه 60 سم»). The order counts: «the side of a square
 * of perimeter …» is not «the perimeter of a square of side …». This is what lets one
 * stand in for the other as a required assessment's trusted alternative (owner C-R);
 * shared topic words never do. Deterministic.
 */
export function asksSameTaskAs(a: BindableGuideItem, b: BindableGuideItem): boolean {
  if (a.ownQuestion === false || b.ownQuestion === false) return false;
  const left = rawTaskWords(a.questionText);
  const right = rawTaskWords(b.questionText);
  return (
    left.length > 0 && left.length === right.length && left.every((word, i) => word === right[i])
  );
}

/** C2: a verified binding: its authority kind, the binding to store, and the bound item. */
export interface VerifiedActivityBinding {
  authority: ActivityKeyAuthority;
  binding: ActivityAuthority;
  item?: BindableGuideItem;
}

function canonicalGuideBinding(item: BindableGuideItem): ActivityAuthority | null {
  if (item.number === null) return null;
  return {
    source: 'guide_item',
    unitId: item.contentUnitId,
    number: item.number,
    ...(item.letter ? { letter: item.letter } : {}),
  };
}

/** C1 (K7): the guide model-answer kinds an open written answer is graded against. */
export type GuideAnswerKind = 'proof' | 'possible';

/** C1: the written guide answer of a bound item, or null (a figure, none, an empty text). */
export function guideWrittenAnswerOf(
  item: Pick<BindableGuideItem, 'modelAnswer'> | undefined,
): { kind: GuideAnswerKind; text: string } | null {
  const model = item?.modelAnswer;
  if (!model || (model.kind !== 'proof' && model.kind !== 'possible')) return null;
  const text = typeof model.text === 'string' ? model.text.trim() : '';
  return text ? { kind: model.kind, text } : null;
}

/**
 * GTP fix-plan V1.1 C1 (K7): an open written answer (`graded`) is bound only to ONE guide
 * item with a written model answer (`proof` | `possible`, never a `figure`) that its prompt
 * cites or restates. There is no key: the backend's grader reads that guide answer. Value
 * matching never binds; no binding is `null`.
 */
function verifyOpenAnswerBinding(
  activity: KeyedActivity & { authority?: unknown },
  items: readonly BindableGuideItem[],
): VerifiedActivityBinding | null {
  const raw = activity.authority;
  if (!isRecord(raw) || raw.source !== 'guide_item') return null;
  const item = resolveGuideBinding(raw, items);
  const binding = item ? canonicalGuideBinding(item) : null;
  if (!item || !binding || !guideWrittenAnswerOf(item)) return null;
  // C-review M1: an open answer has no key to cross-check, so a citation is not enough: the
  // prompt restates the item's own question text.
  const prompt = typeof activity.prompt === 'string' ? activity.prompt : '';
  if (item.questionText === '' || !restatesBookItem(prompt, item.questionText, item.number)) {
    return null;
  }
  return { authority: 'teacher_guide', binding, item };
}

/** Distinct words of three letters or more (`normalizeGuideText`). */
const wordsOf = (text: string): Set<string> =>
  new Set(
    normalizeGuideText(text)
      .split(' ')
      .filter((word) => word.length >= 3),
  );

/**
 * GTP fix-plan V1.1 C-review m9: whether `text` (a hint or help delivered before the attempt)
 * states the bound item's written model answer — the whole answer, or (an answer of four
 * words or more beyond its question's) at least 60% of its own words. The question's words
 * are never counted: restating the task is no leak. Deterministic; never a model call.
 */
export function statesGuideWrittenAnswer(
  text: string | null | undefined,
  item: Pick<BindableGuideItem, 'modelAnswer' | 'questionText'>,
): boolean {
  const written = guideWrittenAnswerOf(item);
  if (!written || typeof text !== 'string' || text.trim() === '') return false;
  const expected = normalizeGuideText(written.text).trim();
  if (expected !== '' && ` ${normalizeGuideText(text)} `.includes(` ${expected} `)) return true;
  const question = wordsOf(item.questionText);
  const own = [...wordsOf(written.text)].filter((word) => !question.has(word));
  if (own.length < 4) return false;
  const said = wordsOf(text);
  return own.filter((word) => said.has(word)).length / own.length >= 0.6;
}

/** The positional letters an option may be shown or named by (Latin and Arabic). */
const OPTION_LETTERS_LATIN = ['A', 'B', 'C', 'D', 'E', 'F'];
const OPTION_LETTERS_ARABIC = ['أ', 'ب', 'ج', 'د'];

/** `token` as a standalone token of `text` (no letter or digit on either side). */
function hasStandaloneToken(text: string, token: string): boolean {
  if (token.trim() === '') return false;
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped}(?:$|[^\\p{L}\\p{N}])`, 'u').test(text);
}

/**
 * GTP fix-plan V1.1 F7-followup (F4 letter rule): `text` names the option `token` — a
 * one-letter token only in an option-reference form ("A)", "(A)", "option A", "answer A",
 * «الخيار أ», «الإجابة (أ)», «أ)»), never as a bare word (the article in "A common
 * mistake…"); a longer value (an option value word) as a standalone token, as before.
 */
function namesOption(text: string, token: string): boolean {
  if (token.trim() === '') return false;
  if ([...token].length > 1) return hasStandaloneToken(text, token);
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const letter = token === 'أ' ? '[أاإآ]' : escaped;
  const start = '(?:^|[^\\p{L}\\p{N}])';
  const end = '(?![\\p{L}\\p{N}])';
  // The letter keeps its case ("the answer a student gives" is no reference to A).
  const words =
    '(?:[Oo]ption|OPTION|[Aa]nswer|ANSWER|[Cc]hoice|CHOICE|الخيار|الاختيار|الإجابة|الاجابة|الإجابه|الاجابه|الجواب)';
  return [
    `${start}\\(\\s*${letter}\\s*\\)`,
    `${start}${letter}\\s*\\)`,
    `${start}${words}\\s*\\(?\\s*${letter}\\s*\\)?${end}`,
  ].some((form) => new RegExp(form, 'u').test(text));
}

/**
 * GTP fix-plan V1.1 D1-review (backend F4 review Minor 4, the option-rationale trust
 * boundary): whether a WRONG option's authored rationale gives the answer away — it names a
 * correct option by its letter (its value, the key, or its position), by its label (the whole
 * label, or — a label of four words or more beyond the prompt's — at least 60% of its own
 * words, the m9 rule), or it states the bound guide item's written model answer
 * ({@link statesGuideWrittenAnswer}). Deterministic; never a model call.
 */
export function rationaleRevealsAnswer(
  rationale: string,
  correct: ReadonlyArray<{ label: string; value: string; index: number }>,
  prompt: string,
  item?: Pick<BindableGuideItem, 'modelAnswer' | 'questionText'> | null,
): boolean {
  if (rationale.trim() === '') return false;
  if (item && statesGuideWrittenAnswer(rationale, item)) return true;
  const spaced = ` ${normalizeGuideText(rationale)} `;
  const said = wordsOf(rationale);
  const asked = wordsOf(prompt);
  return correct.some((option) => {
    const letters = [
      option.value,
      OPTION_LETTERS_LATIN[option.index],
      OPTION_LETTERS_ARABIC[option.index],
    ].filter((letter): letter is string => typeof letter === 'string' && letter !== '');
    if (letters.some((letter) => namesOption(rationale, letter))) return true;
    const label = normalizeGuideText(option.label).trim();
    if (label !== '' && spaced.includes(` ${label} `)) return true;
    const own = [...wordsOf(option.label)].filter((word) => !asked.has(word));
    if (own.length < 4) return false;
    return own.filter((word) => said.has(word)).length / own.length >= 0.6;
  });
}

/**
 * GTP fix-plan V1.1 C1: a true/false key is bound to ONE guide `bool` item only when the
 * activity's statement RESTATES the book's own statement (the check-quiz statement rule: its
 * question text, no added or dropped negation). Citing the label is not enough: an altered
 * statement would flip the answer. The key is the guide's truth value. Otherwise `null`.
 */
function verifyTrueFalseBinding(
  activity: KeyedActivity,
  raw: unknown,
  items: readonly BindableGuideItem[],
): VerifiedActivityBinding | null {
  const key = activity.key;
  if (key?.kind !== 'true_false' || typeof key.value !== 'boolean') return null;
  if (!isRecord(raw) || raw.source !== 'guide_item') return null;
  const item = resolveGuideBinding(raw, items);
  const binding = item ? canonicalGuideBinding(item) : null;
  if (!item || !binding || item.answer?.type !== 'bool' || item.answer.value !== key.value) {
    return null;
  }
  const prompt = typeof activity.prompt === 'string' ? activity.prompt : '';
  if (item.questionText === '' || !restatesBookItem(prompt, item.questionText, item.number)) {
    return null;
  }
  return { authority: 'teacher_guide', binding, item };
}

/**
 * GT-05c: verify a pinned bank binding (`{ source: 'bank', questionId, rowVersion }`) ONLY
 * against trusted pinned bank evidence supplied by the caller. Choice tasks require exact
 * option-text verification (never letter-only). Returns `null` when evidence is absent,
 * stale (`rowVersion` mismatch), or does not match the prompt/key.
 */
function verifyBankBinding(
  activity: KeyedActivity,
  raw: Record<string, unknown>,
  bankItems: readonly BindableBankQuestion[] | undefined,
): VerifiedActivityBinding | null {
  if (!bankItems || bankItems.length === 0) return null;
  const questionId = raw.questionId;
  const rowVersion = raw.rowVersion;
  if (typeof questionId !== 'number' || typeof rowVersion !== 'number') return null;
  const matches = bankItems.filter(
    (entry) => entry.questionId === questionId && entry.rowVersion === rowVersion,
  );
  if (matches.length !== 1) return null;
  const bankItem = matches[0]!;
  const prompt = typeof activity.prompt === 'string' ? activity.prompt : '';
  const normPrompt = normalizeGuideText(prompt).trim();
  const normBank = normalizeGuideText(bankItem.prompt).trim();
  const promptMatches =
    (normPrompt !== '' && normPrompt === normBank) ||
    restatesBookItem(prompt, bankItem.prompt, null);
  if (!promptMatches) return null;
  if (activity.key?.kind === 'true_false') {
    if (
      bankItem.answer.type !== 'bool' ||
      typeof activity.key.value !== 'boolean' ||
      bankItem.answer.value !== activity.key.value
    ) {
      return null;
    }
    return {
      authority: 'teacher_guide',
      binding: { source: 'bank', questionId, rowVersion },
    };
  }
  if (!keySatisfiesSourceForm(activity, bankItem.prompt)) return null;
  const evidenceItem = {
    answer: bankItem.answer,
    questionText: bankItem.prompt,
    ...(bankItem.options ? { choiceOptions: bankItem.options } : {}),
  };
  if (activityKeyAuthority(activity, { guideItems: [evidenceItem] }) !== 'teacher_guide') {
    return null;
  }
  return {
    authority: 'teacher_guide',
    binding: { source: 'bank', questionId, rowVersion },
  };
}

/**
 * C2 / GT-05: the ONE function both the generation gate and the grader call. An activity's
 * key is checked against its binding only:
 * - `guide_item`: the named item is one of `items` (scoped to the scene's own plan/units),
 *   the prompt asks that item's own task ({@link promptAsksItemTask}: it restates the item,
 *   or cites it and adds nothing the item's question does not say — never another task,
 *   changed values or a neighbouring item under the same label; L3 correction B1), the key
 *   IS that item's approved answer (with exact
 *   numeric reading and trusted option-text verification for book-choice items — never
 *   letter-only), and any source-requested mathematical form is satisfied by the key itself;
 * - `bank`: verified ONLY when trusted pinned bank evidence matching `(questionId, rowVersion)`
 *   and option texts is provided; never trusted without evidence;
 * - `calculation`: the one closed calculation the prompt states, the key its value. At
 *   generation (`requireBinding` off) the gate binds a verified calculation itself; at grade
 *   time (`requireBinding`) the stored binding must say so.
 * Anything else is `null`: never scored. Pure; never throws.
 */
export function verifyActivityBinding(
  activity: KeyedActivity & { authority?: unknown },
  items: readonly BindableGuideItem[],
  options: { requireBinding?: boolean; bankItems?: readonly BindableBankQuestion[] } = {},
): VerifiedActivityBinding | null {
  if (activity.evaluation === 'graded') return verifyOpenAnswerBinding(activity, items);
  if (activity.evaluation !== 'deterministic') return null;
  const raw = activity.authority;
  if (isRecord(raw) && raw.source === 'bank') {
    return verifyBankBinding(activity, raw, options.bankItems);
  }
  if (activity.key?.kind === 'true_false') return verifyTrueFalseBinding(activity, raw, items);
  if (isRecord(raw) && raw.source === 'guide_item') {
    const item = resolveGuideBinding(raw, items);
    const binding = item ? canonicalGuideBinding(item) : null;
    const source = item ? (item.ownQuestion === false ? '' : item.questionText) : '';
    if (
      item &&
      binding &&
      item.answer &&
      // L3 correction B1: the label names the item; the prompt must also ask its task.
      promptAsksItemTask(activity.prompt, item, items) &&
      keySatisfiesSourceForm(activity, source) &&
      activityKeyAuthority(activity, {
        guideItems: [{ ...item, answer: item.answer }],
      }) === 'teacher_guide'
    ) {
      return { authority: 'teacher_guide', binding, item };
    }
  }
  if (options.requireBinding && !(isRecord(raw) && raw.source === 'calculation')) return null;
  if (activityKeyAuthority(activity, {}) === 'deterministic_calculation') {
    return { authority: 'deterministic_calculation', binding: { source: 'calculation' } };
  }
  return null;
}
