/**
 * GTP remediation GT-13 (TE half, contract delta D4/D5): the TE web learner's grade mappers
 * consume the reveal and persistence facts of a backend grade instead of stripping them:
 * per question `correct_answer` (camelCase on the TE route, snake_case accepted), the
 * authorized `explanation`, `feedback` and `feedbackAvailable`; per grade `recorded`,
 * `recordState`, `retryable` and `provenance`. Reveal off (null) adds nothing. What the
 * runtime store persists never carries the revealed answer, explanation or feedback.
 */
import { describe, expect, it } from 'vitest';

import * as attemptHold from '@/lib/playback/attempt-hold';

const mapper = attemptHold as unknown as {
  quizResultsFromLearnerGrade: typeof attemptHold.quizResultsFromLearnerGrade;
  learnerGradeRecordOf: (grade: Record<string, unknown>) => unknown;
  learnerResultsForStorage: <T extends object>(results: T[]) => T[];
};

const QUESTIONS = [{ id: 'q1' }, { id: 'q2' }, { id: 'q3' }];

describe('GT-13 learner grade mapper', () => {
  it('carries the projected correct answer, explanation and feedback per question', () => {
    const results = mapper.quizResultsFromLearnerGrade(QUESTIONS, {
      results: [
        {
          questionId: 'q1',
          status: 'incorrect',
          earned: 0,
          correctAnswer: ['B'],
          explanation: 'EXPLANATION-1',
          feedback: 'FEEDBACK-1',
          feedbackAvailable: true,
        },
        // snake_case (a student-route body) is read too; reveal off adds nothing.
        { question_id: 'q2', questionId: 'q2', status: 'correct', earned: 1, correct_answer: '7' },
        { questionId: 'q3', status: 'correct', earned: 1, correctAnswer: null, explanation: null },
      ],
    });
    expect(results).toEqual([
      {
        questionId: 'q1',
        correct: false,
        status: 'incorrect',
        earned: 0,
        correctAnswer: 'B',
        explanation: 'EXPLANATION-1',
        feedback: 'FEEDBACK-1',
      },
      { questionId: 'q2', correct: true, status: 'correct', earned: 1, correctAnswer: '7' },
      { questionId: 'q3', correct: true, status: 'correct', earned: 1 },
    ]);
  });

  it('a replay without stored feedback says the feedback was shown at submission', () => {
    const [result] = mapper.quizResultsFromLearnerGrade([{ id: 'q1' }], {
      results: [{ questionId: 'q1', status: 'correct', earned: 1, feedbackAvailable: false }],
    })!;
    expect(result).toEqual({
      questionId: 'q1',
      correct: true,
      status: 'correct',
      earned: 1,
      feedbackShownAtSubmission: true,
    });
  });

  it('reads the grade record facts: recorded, recordState, retryable, provenance', () => {
    expect(
      mapper.learnerGradeRecordOf({
        results: [],
        recorded: false,
        recordState: 'pending',
        retryable: true,
        provenance: 'client_reported',
      }),
    ).toEqual({
      recorded: false,
      recordState: 'pending',
      retryable: true,
      provenance: 'client_reported',
    });
    // snake_case and an older body without the new fields.
    expect(mapper.learnerGradeRecordOf({ recorded: true, record_state: 'recorded' })).toEqual({
      recorded: true,
      recordState: 'recorded',
      retryable: false,
      provenance: null,
    });
    expect(mapper.learnerGradeRecordOf({})).toEqual({
      recorded: false,
      recordState: null,
      retryable: false,
      provenance: null,
    });
  });

  it('what is persisted never carries the revealed answer, explanation or feedback', () => {
    const stored = mapper.learnerResultsForStorage([
      {
        questionId: 'q1',
        correct: false,
        status: 'incorrect' as const,
        earned: 0,
        correctAnswer: 'B',
        explanation: 'EXPLANATION-1',
        feedback: 'FEEDBACK-1',
        feedbackShownAtSubmission: true,
      },
    ]);
    expect(stored).toEqual([{ questionId: 'q1', correct: false, status: 'incorrect', earned: 0 }]);
  });
});
