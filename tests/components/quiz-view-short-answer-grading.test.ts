// @vitest-environment jsdom

/**
 * DG1-WP1 (FR-DG1-01, D-02): short-answer grading in the browser never invents a
 * score. A failed grade used to award half credit; a learner delivery (no rubric,
 * no key) used to be sent to the model anyway. Both now return `unavailable`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/utils/model-config', () => ({
  getCurrentModelConfig: () => ({ modelString: 'test:model', apiKey: 'test-key' }),
}));

import { gradeShortAnswerQuestion } from '@/components/scene-renderers/quiz-view';
import type { QuizQuestion } from '@/lib/types/stage';

const EDITOR_TEXT: QuizQuestion = {
  id: 't1',
  type: 'short_answer',
  question: 'Explain slope',
  commentPrompt: 'Mentions rise over run.',
  hasAnswer: false,
  points: 4,
};

const LEARNER_TEXT: QuizQuestion = {
  id: 't1',
  type: 'short_answer',
  question: 'Explain slope',
  points: 4,
};

describe('gradeShortAnswerQuestion', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('does not call the grader for a learner-delivered question', async () => {
    const result = await gradeShortAnswerQuestion(LEARNER_TEXT, 'rise over run', 'ar-SA');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result).toEqual({ questionId: 't1', correct: null, status: 'unavailable', earned: 0 });
  });

  it('gives no score when grading fails (no half credit)', async () => {
    fetchMock.mockResolvedValue(new Response('boom', { status: 503 }));
    const result = await gradeShortAnswerQuestion(EDITOR_TEXT, 'rise over run', 'ar-SA');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ questionId: 't1', correct: null, status: 'unavailable', earned: 0 });
  });

  it('gives no score when the request throws', async () => {
    fetchMock.mockRejectedValue(new Error('offline'));
    const result = await gradeShortAnswerQuestion(EDITOR_TEXT, 'rise over run', 'ar-SA');
    expect(result.earned).toBe(0);
    expect(result.status).toBe('unavailable');
  });

  it('keeps the editor grading path unchanged on success', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ score: 4, comment: 'Good' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const result = await gradeShortAnswerQuestion(EDITOR_TEXT, 'rise over run', 'ar-SA');
    expect(result).toMatchObject({ status: 'correct', earned: 4, aiComment: 'Good' });
  });
});
