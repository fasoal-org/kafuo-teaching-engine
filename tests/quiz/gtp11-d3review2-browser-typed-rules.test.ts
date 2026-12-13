/**
 * GTP fix-plan V1.1 D3-review-2 item 2 (m10 browser, 6 Dec 2026): the browser quiz view reads
 * and provisionally grades a typed question (numeric, math expression, true/false) exactly as
 * the server grades a g5.v16 version's typed key: with `rules: 'gtp11'` (scientific notation,
 * runtime unit aliases). Typed quiz questions exist only in g5.v16 packages: the check-quiz
 * generation keeps a typed question only with `typedAnswers`, which only a development
 * Teaching Model version passes (`verifyCheckQuizKeys`; C-review m10 test), so pinned
 * versions (g5.v1–v15) carry none and are unchanged.
 */
import { describe, expect, it } from 'vitest';

import type { QuizQuestion } from '@/lib/types/stage';
import { gradeTypedQuestions } from '@/lib/quiz/grading';
import { typedInputSubmittable } from '@/components/scene-renderers/typed-answer-field';

const numeric = (answer: string, unit?: string) =>
  ({
    id: 'q1',
    type: 'numeric',
    question: 'كم؟',
    answer: [answer],
    points: 1,
    ...(unit ? { numeric: { unit } } : {}),
  }) as unknown as QuizQuestion;

describe('D3-review-2 m10 browser: typed questions read as their g5.v16 keys do', () => {
  it('the provisional verdict reads scientific notation', () => {
    const [result] = gradeTypedQuestions([numeric('1200')], { q1: '1.2e3' });
    expect(result).toMatchObject({ status: 'correct', earned: 1 });
    const [times] = gradeTypedQuestions([numeric('1200')], { q1: '1.2 × 10^3' });
    expect(times).toMatchObject({ status: 'correct' });
  });

  it('the provisional verdict reads a runtime unit alias', () => {
    const [result] = gradeTypedQuestions([numeric('5', 'كم')], { q1: '5 كيلومتر' });
    expect(result).toMatchObject({ status: 'correct' });
  });

  it('a scientific answer can be submitted', () => {
    expect(typedInputSubmittable('numeric', '1.2e3')).toBe(true);
    expect(typedInputSubmittable('numeric', 'abc')).toBe(false);
  });

  it('a learner is still never graded in the browser', () => {
    const [result] = gradeTypedQuestions([numeric('1200')], { q1: '1200' }, { learner: true });
    expect(result!.status).not.toBe('correct');
  });
});
