/**
 * GTP fix-plan V1.1 C-review m10 (6 Dec 2026): the C3/C4 evaluator readings — scientific
 * notation (key and response) and the runtime unit aliases — are g5.v16 only. A key opts in
 * with `rules: 'gtp11'` (every activity key; a typed quiz key of a g5.v16 version); a key
 * without it grades exactly as before C3, so g5.v1–v15 keep byte-identical grading.
 * `numberKeyIsApproved` is already scoped by its callers (the typed check-quiz branch, only
 * with `typedAnswers`, and the activity key authority): a pinned check quiz never reaches it.
 */
import { describe, expect, it } from 'vitest';

import type { QuizQuestion } from '@/lib/types/stage';
import { compareAnswer } from '@/lib/math-evaluator/answer';
import { answerKeysOfActivity, answerKeysOfQuestion } from '@/lib/interaction/typed-answers';
import { verifyCheckQuizKeys } from '@/lib/server/teaching-package/check-quiz-keys';
import { gradeQuizQuestions } from '@/lib/server/teaching-package/learner-quiz';

const legacy = { type: 'numeric', value: '1200' } as const;
const v16 = { ...legacy, rules: 'gtp11' } as const;

describe('C-review m10: a key without rules grades as before C3 (pinned versions)', () => {
  it('no scientific reading of the response or the key', () => {
    expect(compareAnswer('1.2e3', legacy)).toMatchObject({
      outcome: 'invalid',
      code: 'NOT_A_NUMBER',
    });
    expect(compareAnswer('1.2 × 10^3', legacy)).toMatchObject({ outcome: 'invalid' });
    expect(compareAnswer('0.0000001', { type: 'numeric', value: '1e-7' })).toMatchObject({
      outcome: 'unverifiable',
      code: 'KEY_INVALID',
    });
    expect(compareAnswer('1200', legacy)).toMatchObject({ outcome: 'correct' });
  });

  it('no runtime unit alias', () => {
    expect(
      compareAnswer('5 كيلومتر', { type: 'numeric', value: '5', unit: 'كم' }),
    ).not.toMatchObject({ outcome: 'correct' });
  });
});

describe('C-review m10: a key with rules gtp11 (g5.v16) reads them', () => {
  it('scientific notation and the unit alias', () => {
    expect(compareAnswer('1.2e3', v16)).toMatchObject({ outcome: 'correct' });
    expect(compareAnswer('1.2 × 10^3', v16)).toMatchObject({ outcome: 'correct' });
    expect(
      compareAnswer('0.0000001', { type: 'numeric', value: '1e-7', rules: 'gtp11' }),
    ).toMatchObject({ outcome: 'correct' });
    expect(
      compareAnswer('5 كيلومتر', { type: 'numeric', value: '5', unit: 'كم', rules: 'gtp11' }),
    ).toMatchObject({ outcome: 'correct' });
  });

  it('activity keys always opt in; quiz keys only when asked', () => {
    expect(answerKeysOfActivity({ kind: 'numeric', value: '5' } as never)[0]).toMatchObject({
      rules: 'gtp11',
    });
    const question = {
      id: 'q1',
      type: 'numeric',
      question: 'كم؟',
      answer: ['1200'],
    } as unknown as QuizQuestion;
    expect(answerKeysOfQuestion(question)[0]).not.toHaveProperty('rules');
    expect(answerKeysOfQuestion(question, { gtp11: true })[0]).toMatchObject({ rules: 'gtp11' });
  });

  it('numberKeyIsApproved is reached only on the typed (g5.v16) check-quiz path', () => {
    const reference = {
      tag: 'ITEM_1',
      item: { number: 1, answer: { type: 'number', value: 12 } },
      question: null,
    } as never;
    const question = {
      id: 'q1',
      type: 'numeric',
      question: 'كم؟',
      answer: ['12'],
      reference: 'ITEM_1',
    } as never;
    // Pinned (no typedAnswers): a typed question is never checked (dropped), as before, so
    // numberKeyIsApproved (and its exact reading) never runs for a pinned version.
    expect(verifyCheckQuizKeys([question], [reference]).verified).toHaveLength(0);
    // g5.v16 (typedAnswers): the typed branch checks it.
    expect(
      verifyCheckQuizKeys([question], [reference], { typedAnswers: true }).verified,
    ).toHaveLength(1);
  });

  it('the learner quiz grader: g5.v16 reads 1.2e3, a pinned version does not', () => {
    const question = {
      id: 'q1',
      type: 'numeric',
      question: 'اكتب 1200',
      answer: ['1200'],
      points: 1,
    } as unknown as QuizQuestion;
    const pinned = gradeQuizQuestions([question], { q1: ['1.2e3'] }, false);
    expect(pinned.results[0]!.status).toBe('invalid');
    const development = gradeQuizQuestions([question], { q1: ['1.2e3'] }, false, { gtp11: true });
    expect(development.results[0]!.status).toBe('correct');
  });
});
