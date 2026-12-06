/**
 * GTP DG5-WP3 (T4 graders per source, T5 input checks): typed answers through the shared
 * deterministic evaluator (`lib/math-evaluator`). One module for the TE secure quiz grader,
 * the in-slide activity grader, key verification and the input format check, so they can
 * never read a key two ways.
 *
 * Keys:
 * - quiz `numeric`: `answer[0]` + `numeric` rule (tolerance, decimals, unit);
 * - quiz `math_expression`: every entry of `answer` is an accepted form (any-of), written in
 *   `expressionSyntax` (default `plain`);
 * - quiz `true_false`: `answer[0]` is `true` / `false` (or a word `booleanFromWord` reads);
 * - activity `key` (`ActivityKey`).
 *
 * Pure and client-safe (the evaluator imports nothing with side effects). Never throws.
 */
import type { ActivityKey, QuizQuestion } from '@openmaic/dsl';

import {
  booleanFromWord,
  compareAnswer,
  type AnswerCode,
  type AnswerKey,
  type AnswerOutcome,
} from '@/lib/math-evaluator';

export type TypedAnswerType = 'numeric' | 'math_expression' | 'true_false';

export interface TypedVerdict {
  outcome: AnswerOutcome;
  code: AnswerCode;
}

const KEY_INVALID: TypedVerdict = { outcome: 'unverifiable', code: 'KEY_INVALID' };

function keyBoolean(raw: unknown): boolean | null {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw !== 'string') return null;
  return booleanFromWord(raw);
}

/** The evaluator keys of a typed quiz question, or `[]` when it has none usable. */
export function answerKeysOfQuestion(
  question: QuizQuestion,
  /**
   * GTP fix-plan V1.1 C-review m10: `gtp11` for a g5.v16 version's quiz — its numeric key
   * reads scientific notation and the unit aliases. Absent: today's pinned reading.
   */
  options: { gtp11?: boolean } = {},
): AnswerKey[] {
  const answers = Array.isArray(question.answer)
    ? question.answer.filter((entry): entry is string => typeof entry === 'string')
    : [];
  const nonBlank = answers.filter((entry) => entry.trim() !== '');
  switch (question.type) {
    case 'numeric': {
      if (nonBlank.length === 0) return [];
      const rule = question.numeric ?? {};
      return [
        {
          type: 'numeric',
          value: nonBlank[0]!,
          ...(rule.tolerance ? { tolerance: rule.tolerance } : {}),
          ...(typeof rule.decimals === 'number' ? { decimals: rule.decimals } : {}),
          ...(typeof rule.unit === 'string' && rule.unit.trim() ? { unit: rule.unit } : {}),
          ...(rule.unitRequired ? { unitRequired: true } : {}),
          ...(options.gtp11 ? { rules: 'gtp11' as const } : {}),
        },
      ];
    }
    case 'math_expression':
      return nonBlank.map((expression) => ({
        type: 'math_expression',
        expression,
        syntax: question.expressionSyntax ?? 'plain',
      }));
    case 'true_false': {
      const value = nonBlank.length > 0 ? keyBoolean(nonBlank[0]) : null;
      return value === null ? [] : [{ type: 'true_false', value }];
    }
    default:
      return [];
  }
}

/** The evaluator keys of an activity key (choice and text keys are not evaluator keys). */
export function answerKeysOfActivity(key: ActivityKey | undefined): AnswerKey[] {
  if (!key || typeof key !== 'object') return [];
  switch (key.kind) {
    case 'numeric':
      return typeof key.value === 'string' && key.value.trim()
        ? [
            {
              type: 'numeric',
              value: key.value,
              ...(key.tolerance ? { tolerance: key.tolerance } : {}),
              ...(typeof key.decimals === 'number' ? { decimals: key.decimals } : {}),
              ...(typeof key.unit === 'string' && key.unit.trim() ? { unit: key.unit } : {}),
              ...(key.unitRequired ? { unitRequired: true } : {}),
              // GTP fix-plan V1.1 C4: the task's written form and rounding (absent: today's rule).
              ...(key.form ? { form: key.form } : {}),
              ...(key.rounding ? { rounding: key.rounding } : {}),
              // C-review m10: activities exist in g5.v16 only.
              rules: 'gtp11' as const,
            },
          ]
        : [];
    case 'math_expression':
      return typeof key.expression === 'string' && key.expression.trim()
        ? [
            {
              type: 'math_expression',
              expression: key.expression,
              syntax: key.syntax ?? 'plain',
              ...(key.form ? { form: key.form } : {}),
            },
          ]
        : [];
    case 'true_false':
      return typeof key.value === 'boolean' ? [{ type: 'true_false', value: key.value }] : [];
    default:
      return [];
  }
}

/**
 * One response against any-of `keys`: `correct` when any key accepts it; otherwise the
 * first usable key's verdict (a key the evaluator cannot read is skipped). No usable key:
 * `unverifiable` `KEY_INVALID`. `unverifiable` is never `correct`.
 */
export function gradeTypedResponse(response: string, keys: readonly AnswerKey[]): TypedVerdict {
  let first: TypedVerdict | null = null;
  for (const key of keys) {
    const verdict = compareAnswer(response, key);
    if (verdict.outcome === 'correct') return { outcome: 'correct', code: verdict.code };
    if (verdict.outcome === 'blank') return { outcome: 'blank', code: 'BLANK' };
    if (verdict.code === 'KEY_INVALID') continue;
    first ??= { outcome: verdict.outcome, code: verdict.code };
  }
  return first ?? KEY_INVALID;
}

/** Probe keys used only to ask "can this input be read at all?" (never to grade). */
const FORMAT_PROBES: Record<TypedAnswerType, AnswerKey> = {
  numeric: { type: 'numeric', value: '0' },
  math_expression: { type: 'math_expression', expression: 'x', syntax: 'plain' },
  true_false: { type: 'true_false', value: true },
};

export type TypedInputCheck = 'blank' | 'readable' | 'unreadable' | 'ambiguous';

/**
 * T5: the input format check a client runs before submitting (Arabic-Indic digits, `٫`
 * and `،` decimals accepted; a Latin comma between digits is ambiguous). A readable input
 * may still be wrong; this never grades.
 */
export function checkTypedInput(
  type: TypedAnswerType,
  raw: string,
  /** C-review m10: a g5.v16 input (an activity) reads as its `gtp11` key will. */
  options: { gtp11?: boolean } = {},
): TypedInputCheck {
  const probe = FORMAT_PROBES[type];
  const verdict = compareAnswer(
    raw,
    options.gtp11 && probe.type === 'numeric' ? { ...probe, rules: 'gtp11' } : probe,
  );
  if (verdict.outcome === 'blank') return 'blank';
  if (verdict.code === 'AMBIGUOUS_NUMBER') return 'ambiguous';
  if (verdict.outcome === 'invalid') return 'unreadable';
  return 'readable';
}

/** Problems with a typed question's key, for key verification (`check-quiz-keys`). */
export function typedKeyProblem(
  question: QuizQuestion,
  /** C-review m10: the key reading (`gtp11` for a g5.v16 quiz). */
  options: { gtp11?: boolean } = {},
): string | null {
  if (
    question.type !== 'numeric' &&
    question.type !== 'math_expression' &&
    question.type !== 'true_false'
  ) {
    return null;
  }
  const keys = answerKeysOfQuestion(question, options);
  if (keys.length === 0) return 'typed question has no usable answer key';
  // A key must accept its own canonical text: proves the evaluator can read it.
  for (const key of keys) {
    const self =
      key.type === 'numeric'
        ? `${key.value}${key.unit ? ` ${key.unit}` : ''}`
        : key.type === 'math_expression'
          ? key.syntax === 'board_tex'
            ? null
            : key.expression
          : key.value
            ? 'true'
            : 'false';
    const verdict = self === null ? null : compareAnswer(self, key);
    if (verdict && verdict.code === 'KEY_INVALID') {
      return `typed question key is not readable by the evaluator (${key.type})`;
    }
    if (verdict && verdict.outcome !== 'correct') {
      return `typed question key does not accept itself (${key.type}: ${verdict.code})`;
    }
  }
  return null;
}
