/**
 * DG1-WP1 Branch A (FR-DG1-01): the browser never grades a question it holds no
 * grading material for. Learner delivery (`sanitizeLearnerDelivery`) strips
 * `answer`, `analysis`, `commentPrompt` and `hasAnswer`, so a learner-grant
 * QuizView used to mark every answered choice `incorrect` (D-01) and an empty
 * multi-select `correct`. Such questions are now `unavailable`: no score, no
 * verdict, and they leave the scored total.
 */
import { describe, expect, it } from 'vitest';

import {
  countedPoints,
  gradeChoiceQuestions,
  isLearnerDeliveredQuestion,
  learnerSafeResults,
  summarizeQuizResults,
  unavailableResult,
} from '@/lib/quiz/grading';
import { sanitizeLearnerDelivery } from '@/lib/server/teaching-package/learner-quiz-delivery';
import type { QuizQuestion } from '@/lib/types/stage';

const KEYED: QuizQuestion[] = [
  {
    id: 's1',
    type: 'single',
    question: 'Pick one',
    options: [
      { value: 'a', label: 'A' },
      { value: 'b', label: 'B' },
    ],
    answer: ['a'],
    analysis: 'Because A.',
    hasAnswer: true,
    points: 2,
  },
  {
    id: 'm1',
    type: 'multiple',
    question: 'Pick all',
    options: [
      { value: 'a', label: 'A' },
      { value: 'b', label: 'B' },
      { value: 'c', label: 'C' },
    ],
    answer: ['a', 'c'],
    hasAnswer: true,
    points: 1,
  },
  {
    id: 't1',
    type: 'short_answer',
    question: 'Explain',
    commentPrompt: 'Look for the idea of slope.',
    hasAnswer: false,
    points: 3,
  },
];

function learnerQuestions(): QuizQuestion[] {
  const delivered = sanitizeLearnerDelivery({ type: 'quiz', questions: KEYED }) as {
    questions: QuizQuestion[];
  };
  return delivered.questions;
}

describe('learner-delivered quiz questions (D-01)', () => {
  it('recognises the learner-delivered shape and not an editor question', () => {
    const [single, multiple, text] = learnerQuestions();
    expect(isLearnerDeliveredQuestion(single)).toBe(true);
    expect(isLearnerDeliveredQuestion(multiple)).toBe(true);
    expect(isLearnerDeliveredQuestion(text)).toBe(true);
    for (const question of KEYED) expect(isLearnerDeliveredQuestion(question)).toBe(false);
  });

  it('never marks a correct learner choice answer as incorrect', () => {
    const results = gradeChoiceQuestions(learnerQuestions(), { s1: 'a', m1: ['a', 'c'] });
    expect(results).toHaveLength(2);
    for (const result of results) {
      expect(result).toMatchObject({ status: 'unavailable', correct: null, earned: 0 });
    }
  });

  it('never marks an empty multi-select as correct when no key was delivered', () => {
    const results = gradeChoiceQuestions(learnerQuestions(), { m1: [] });
    expect(results.find((r) => r.questionId === 'm1')).toMatchObject({
      status: 'unavailable',
      correct: null,
      earned: 0,
    });
  });

  it('keeps editor and preview grading unchanged when keys are present', () => {
    const results = gradeChoiceQuestions(KEYED, { s1: 'a', m1: ['a'] });
    expect(results.find((r) => r.questionId === 's1')).toMatchObject({
      status: 'correct',
      earned: 2,
    });
    expect(results.find((r) => r.questionId === 'm1')).toMatchObject({
      status: 'incorrect',
      earned: 0,
    });
  });

  it('treats a choice question whose key is empty as unavailable, never correct', () => {
    const keyless: QuizQuestion = { ...KEYED[1], answer: [] };
    expect(gradeChoiceQuestions([keyless], { m1: [] })[0]).toMatchObject({
      status: 'unavailable',
      correct: null,
      earned: 0,
    });
  });
});

describe('blank, obsolete-key and learner outcomes (review F08/F09)', () => {
  it('scores a blank keyed answer as unanswered, never incorrect', () => {
    expect(gradeChoiceQuestions(KEYED, { m1: [] }).find((r) => r.questionId === 'm1')).toEqual({
      questionId: 'm1',
      correct: false,
      status: 'unanswered',
      earned: 0,
    });
  });

  it('treats a key that matches no option as unavailable', () => {
    const obsolete: QuizQuestion = { ...KEYED[0], answer: ['z'] };
    expect(gradeChoiceQuestions([obsolete], { s1: 'a' })[0]).toMatchObject({
      status: 'unavailable',
      earned: 0,
    });
  });

  it('grades nothing under a learner grant even when keys are present', () => {
    for (const result of gradeChoiceQuestions(
      KEYED,
      { s1: 'a', m1: ['a', 'c'] },
      { learner: true },
    )) {
      expect(result.status).toBe('unavailable');
    }
  });

  it('turns any stored result into unavailable for a learner', () => {
    const stored = [
      { questionId: 's1', correct: true, status: 'correct' as const, earned: 2 },
      { questionId: 'm1', correct: false, status: 'incorrect' as const, earned: 0 },
    ];
    expect(
      learnerSafeResults(KEYED, stored).map((r) => [r.questionId, r.status, r.earned]),
    ).toEqual([
      ['s1', 'unavailable', 0],
      ['m1', 'unavailable', 0],
    ]);
  });

  it('summarizes with one rule: unanswered counts with 0, unavailable leaves the total', () => {
    const results = [
      { questionId: 's1', correct: true, status: 'correct' as const, earned: 2 },
      { questionId: 'm1', correct: false, status: 'unanswered' as const, earned: 0 },
      unavailableResult(KEYED[2]),
    ];
    expect(summarizeQuizResults(KEYED, results)).toEqual({
      earned: 2,
      possible: 3,
      correct: 1,
      incorrect: 0,
      unanswered: 1,
      unavailable: 1,
    });
  });
});

describe('scored total (D-02 companion)', () => {
  it('leaves unavailable questions out of the scored points', () => {
    const results = [
      { questionId: 's1', correct: true, status: 'correct' as const, earned: 2 },
      unavailableResult(KEYED[1]),
      unavailableResult(KEYED[2]),
    ];
    expect(countedPoints(KEYED, results)).toBe(2);
  });

  it('builds an unavailable result with no score and no comment', () => {
    expect(unavailableResult(KEYED[2])).toEqual({
      questionId: 't1',
      correct: null,
      status: 'unavailable',
      earned: 0,
    });
  });
});
