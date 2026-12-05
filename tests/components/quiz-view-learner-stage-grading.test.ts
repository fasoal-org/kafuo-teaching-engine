// @vitest-environment jsdom

/**
 * GTP final review fix 1 (c): a TE web learner delivery's quiz is graded by the backend
 * (`learner-quiz-grades`) only on a new-content Stage (a held marker, a pause or activity,
 * a typed question). A pinned or existing Stage makes no request and keeps today's grading
 * (`remoteLearnerQuizResults` answers `null`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/utils/model-config', () => ({
  getCurrentModelConfig: () => ({ modelString: 'test:model', apiKey: 'test-key' }),
}));

import { remoteLearnerQuizResults } from '@/components/scene-renderers/quiz-view';
import { noteStageOwnership } from '@/lib/classroom/stage-ownership-signal';
import { resetLearnerStageGradingForTests } from '@/lib/playback/attempt-hold';
import { useStageStore } from '@/lib/store/stage';
import type { QuizQuestion } from '@/lib/types/stage';

const QUESTIONS: QuizQuestion[] = [
  { id: 'q1', type: 'single', question: '2 + 2?', options: [{ label: '4', value: 'A' }] },
];

const quizScene = {
  id: 'scene-quiz',
  type: 'quiz',
  content: { type: 'quiz', questions: QUESTIONS },
  actions: [{ id: 's1', type: 'speech', text: 'اختبار.' }],
};

function useStage(stageId: string, scenes: unknown[]) {
  useStageStore.setState({ stage: { id: stageId } as never, scenes: scenes as never });
}

const graded = () =>
  vi.fn(async () =>
    Response.json({ results: [{ questionId: 'q1', status: 'correct', earned: 1 }] }),
  ) as unknown as typeof fetch & ReturnType<typeof vi.fn>;

const input = (stageId: string) => ({
  stageId,
  sceneId: 'scene-quiz',
  questions: QUESTIONS,
  answers: { q1: ['A'] },
  attemptId: 'attempt-1',
});

beforeEach(() => resetLearnerStageGradingForTests());
afterEach(() => {
  resetLearnerStageGradingForTests();
  useStageStore.setState({ stage: null as never, scenes: [] });
});

describe('remoteLearnerQuizResults (fix 1 c)', () => {
  it('a pinned/existing Stage: no request, today’s grading path', async () => {
    noteStageOwnership('stage-pinned', true, { isOwner: false, learnerDelivery: true });
    useStage('stage-pinned', [
      { id: 'scene-1', type: 'slide', actions: [{ id: 'a', type: 'speech', text: 'x' }] },
      quizScene,
    ]);
    const fetchImpl = graded();
    expect(await remoteLearnerQuizResults(input('stage-pinned'), fetchImpl)).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('a new-content Stage (a held marker): graded by the backend', async () => {
    noteStageOwnership('stage-new', true, { isOwner: false, learnerDelivery: true });
    useStage('stage-new', [
      {
        id: 'scene-ex',
        type: 'slide',
        actions: [],
        attemptBoundary: { state: 'held', activityId: 'exercise_solution:scene-ex' },
      },
      quizScene,
    ]);
    const fetchImpl = graded();
    expect(await remoteLearnerQuizResults(input('stage-new'), fetchImpl)).toEqual([
      { questionId: 'q1', correct: true, status: 'correct', earned: 1 },
    ]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect((fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![0]).toBe(
      '/api/teaching-packages/learner-quiz-grades',
    );
  });

  it('a new-content Stage that is not a learner delivery, or another Stage in the store: no request', async () => {
    noteStageOwnership('stage-owner', true, { isOwner: true });
    useStage('stage-owner', [{ id: 's', type: 'slide', actions: [{ id: 'p', type: 'pause' }] }]);
    const fetchImpl = graded();
    expect(await remoteLearnerQuizResults(input('stage-owner'), fetchImpl)).toBeNull();
    noteStageOwnership('stage-other', true, { isOwner: false, learnerDelivery: true });
    expect(await remoteLearnerQuizResults(input('stage-other'), fetchImpl)).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
