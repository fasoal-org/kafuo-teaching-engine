// @vitest-environment jsdom

/**
 * GTP final review fix 1 (c): a TE web learner delivery's quiz is graded by the backend
 * (`learner-quiz-grades`) only on a new-content Stage (a held marker, a pause or activity,
 * a typed question). A pinned or existing Stage makes no request and keeps today's grading
 * (`remoteLearnerQuizResults` answers `null`).
 *
 * GTP final review fix 6: a grade the backend accepted is never graded again locally.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/utils/model-config', () => ({
  getCurrentModelConfig: () => ({ modelString: 'test:model', apiKey: 'test-key' }),
}));
vi.mock('@/lib/hooks/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key, locale: 'ar-SA', setLocale: () => {} }),
}));
// I-1 render test: the quiz runtime store is stubbed (a reviewed attempt, a no-op writer).
// Each load answers the next queued attempt (the last one repeats).
const runtime = vi.hoisted(() => ({ queue: [] as unknown[] }));
vi.mock('@/lib/quiz/runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/quiz/runtime')>()),
  loadQuizAttemptState: vi.fn(async () =>
    runtime.queue.length > 1 ? runtime.queue.shift() : runtime.queue[0],
  ),
  createQuizAttemptWriter: () => ({
    scheduleDraft: () => {},
    flushDraft: async () => {},
    cancelDraft: () => {},
    recordPhase: async () => {},
  }),
}));

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import {
  QuizView,
  remoteLearnerQuizResults,
  syncPendingQuizGrade,
} from '@/components/scene-renderers/quiz-view';
import { noteStageOwnership } from '@/lib/classroom/stage-ownership-signal';
import {
  ANSWER_AGAIN_AFTER_MS,
  flushPendingActivityOutcomes,
  loadQuizRetakeLineage,
  openActivityPartition,
  pendingActivityOutcomes,
  pendingQuizGrades,
  quizGradeNeedsAnswerAgain,
  removeUncertainQuizGrades,
  savePendingOutcome,
  savePendingQuizGrade,
  saveQuizRetakeLineage,
  sendActivityOutcome,
  type ActivityOutcomeSend,
} from '@/lib/interaction/activity-storage';
import {
  isStaffPreviewRefusal,
  recordActivityOutcome,
  requestShowSolution,
  resetLearnerStageGradingForTests,
} from '@/lib/playback/attempt-hold';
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

  // GTP remediation GT-13 (D2/D4/D5): reveal and persistence facts reach the quiz view.
  it('GT-13: the projected answer, explanation and the record facts are passed on', async () => {
    noteStageOwnership('stage-new', true, { isOwner: false, learnerDelivery: true });
    useStage('stage-new', [{ id: 's', type: 'slide', actions: [{ id: 'p', type: 'pause' }] }]);
    const fetchImpl = vi.fn(async () =>
      Response.json({
        results: [
          {
            questionId: 'q1',
            status: 'incorrect',
            earned: 0,
            correctAnswer: ['A'],
            explanation: 'EXPLANATION',
          },
        ],
        recorded: false,
        retryable: true,
        recordState: 'pending',
      }),
    ) as unknown as typeof fetch;
    const onRecord = vi.fn();
    expect(await remoteLearnerQuizResults({ ...input('stage-new'), onRecord }, fetchImpl)).toEqual([
      {
        questionId: 'q1',
        correct: false,
        status: 'incorrect',
        earned: 0,
        correctAnswer: 'A',
        explanation: 'EXPLANATION',
      },
    ]);
    expect(onRecord).toHaveBeenCalledWith({
      recorded: false,
      recordState: 'pending',
      retryable: true,
      provenance: null,
    });
  });

  // GTP final review fix 6: once the backend accepted the grade, never a second (local) one.
  it('fix 6: an accepted grade without results, or unreadable, shows grading unavailable', async () => {
    noteStageOwnership('stage-new', true, { isOwner: false, learnerDelivery: true });
    useStage('stage-new', [
      { id: 's', type: 'slide', actions: [{ id: 'a', type: 'activity', prompt: 'p' }] },
      quizScene,
    ]);
    const unavailable = [{ questionId: 'q1', correct: null, status: 'unavailable', earned: 0 }];
    const noResults = vi.fn(async () =>
      Response.json({ versionId: 'v' }),
    ) as unknown as typeof fetch;
    expect(await remoteLearnerQuizResults(input('stage-new'), noResults)).toEqual(unavailable);
    const unreadable = vi.fn(
      async () => new Response('not json', { status: 200 }),
    ) as unknown as typeof fetch;
    expect(await remoteLearnerQuizResults(input('stage-new'), unreadable)).toEqual(unavailable);
  });

  it('fix 6: without the attempt there is no request, only grading unavailable', async () => {
    noteStageOwnership('stage-new', true, { isOwner: false, learnerDelivery: true });
    useStage('stage-new', [{ id: 's', type: 'slide', actions: [{ id: 'p', type: 'pause' }] }]);
    const fetchImpl = graded();
    expect(
      await remoteLearnerQuizResults({ ...input('stage-new'), attemptId: null }, fetchImpl),
    ).toEqual([{ questionId: 'q1', correct: null, status: 'unavailable', earned: 0 }]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  // Challenge fix 2 (lead decision): a 503 or no answer may still be graded and recorded by
  // the backend (a slow grader), so it is NOT "nothing recorded": it is pending under the same
  // key ("not saved yet / grading unavailable"), never graded locally. Only a definitive
  // refusal keeps today's path (fix 6).
  it('fix 6 + challenge fix 2: only a definitive refusal keeps today’s path; a 503 or no answer is pending', async () => {
    noteStageOwnership('stage-new', true, { isOwner: false, learnerDelivery: true });
    useStage('stage-new', [{ id: 's', type: 'slide', actions: [{ id: 'p', type: 'pause' }] }]);
    const unavailable = [{ questionId: 'q1', correct: null, status: 'unavailable', earned: 0 }];
    const notSaved = { recorded: false, recordState: null, retryable: true, provenance: null };
    const failing = vi.fn(async () =>
      Response.json({}, { status: 503 }),
    ) as unknown as typeof fetch;
    const onRecord = vi.fn();
    expect(await remoteLearnerQuizResults({ ...input('stage-new'), onRecord }, failing)).toEqual(
      unavailable,
    );
    expect(onRecord).toHaveBeenCalledWith(notSaved);
    const offline = vi.fn(async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    expect(await remoteLearnerQuizResults(input('stage-new'), offline)).toEqual(unavailable);
    const refused = vi.fn(async () =>
      Response.json({ error: { code: 'not_found' } }, { status: 404 }),
    ) as unknown as typeof fetch;
    expect(
      await remoteLearnerQuizResults({ ...input('stage-new'), attemptId: 'attempt-2' }, refused),
    ).toBeNull();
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

// GTP remediation I-1: the backend's 409 `teaching_stage_quiz_outcome_uncertain` (relayed by
// the TE route) means the grading outcome is unknown. The quiz shows "not saved yet" (the
// record), never a local grade, and keeps the same key and answers for a retry.
describe('I-1: an uncertain quiz grade is pending sync', () => {
  const COOKIE = 'teaching_package_learner_key';
  const setLearner = (key: string) => {
    document.cookie = `${COOKIE}=${encodeURIComponent(key)}; path=/`;
  };
  beforeEach(() => setLearner('tp:learner-A'));
  afterEach(() => {
    window.localStorage.clear();
    document.cookie = `${COOKIE}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
  });

  // Challenge fix 2 (lead decision, reverses follow-up 2): uncertain means a slow grader may
  // still finish, so it stays pending under the SAME key and is retried (mount, online).
  const UNCERTAIN_RECORD = {
    recorded: false,
    recordState: 'uncertain',
    retryable: true,
    provenance: null,
  };
  const inProgress = () =>
    Response.json(
      { error: { code: 'teaching_stage_quiz_in_progress', retryable: true } },
      { status: 409 },
    );
  /** A D2 pending grade: produced, not finalized yet; retried with the same key. */
  const pendingReply = () =>
    Response.json({
      results: [{ questionId: 'q1', status: 'correct', earned: 1 }],
      recorded: false,
      retryable: true,
      recordState: 'pending',
    });
  const uncertain = () =>
    Response.json(
      {
        error: {
          code: 'teaching_stage_quiz_outcome_uncertain',
          recordState: 'uncertain',
          retryable: true,
        },
      },
      { status: 409 },
    );
  const ENTRY = {
    submissionKey: 'attempt-1',
    stageId: 'stage-new',
    sceneId: 'scene-quiz',
    answers: { q1: ['A'] },
    recordState: 'uncertain',
  };
  const PENDING_ENTRY = {
    submissionKey: 'attempt-1',
    stageId: 'stage-new',
    sceneId: 'scene-quiz',
    answers: { q1: ['A'] },
    recordState: 'pending',
  };
  const postedBody = (fetchImpl: ReturnType<typeof vi.fn>, call: number) =>
    JSON.parse(String((fetchImpl.mock.calls[call]![1] as RequestInit).body));
  const pendingOf = () =>
    pendingQuizGrades(openActivityPartition(), { stageId: 'stage-new', sceneId: 'scene-quiz' });

  it('the first post: not saved yet (the record), no local grade, a pending entry under the same key', async () => {
    noteStageOwnership('stage-new', true, { isOwner: false, learnerDelivery: true });
    useStage('stage-new', [{ id: 's', type: 'slide', actions: [{ id: 'p', type: 'pause' }] }]);
    const fetchImpl = vi.fn(async () => uncertain());
    const onRecord = vi.fn();
    expect(
      await remoteLearnerQuizResults(
        { ...input('stage-new'), onRecord },
        fetchImpl as unknown as typeof fetch,
      ),
    ).toEqual([{ questionId: 'q1', correct: null, status: 'unavailable', earned: 0 }]);
    expect(onRecord).toHaveBeenCalledWith(UNCERTAIN_RECORD);
    expect(postedBody(fetchImpl, 0)).toMatchObject({ submissionKey: 'attempt-1' });
    // Pending under the same key for a retry: the key, the ids and the learner's own answers
    // (nothing revealed).
    expect(pendingOf()).toEqual([ENTRY]);
  });

  it('follow-up 2: a first post in progress is pending (not saved yet), kept under the same key', async () => {
    noteStageOwnership('stage-new', true, { isOwner: false, learnerDelivery: true });
    useStage('stage-new', [{ id: 's', type: 'slide', actions: [{ id: 'p', type: 'pause' }] }]);
    const onRecord = vi.fn();
    expect(
      await remoteLearnerQuizResults(
        { ...input('stage-new'), onRecord },
        vi.fn(async () => inProgress()) as unknown as typeof fetch,
      ),
    ).toEqual([{ questionId: 'q1', correct: null, status: 'unavailable', earned: 0 }]);
    expect(onRecord).toHaveBeenCalledWith({
      recorded: false,
      recordState: null,
      retryable: true,
      provenance: null,
    });
    expect(pendingOf()).toEqual([
      {
        submissionKey: 'attempt-1',
        stageId: 'stage-new',
        sceneId: 'scene-quiz',
        answers: { q1: ['A'] },
      },
    ]);
  });

  it('a new answer takes a new key and replaces the scene’s uncertain entry, never a pending one', async () => {
    noteStageOwnership('stage-new', true, { isOwner: false, learnerDelivery: true });
    useStage('stage-new', [{ id: 's', type: 'slide', actions: [{ id: 'p', type: 'pause' }] }]);
    const partition = openActivityPartition();
    savePendingQuizGrade(partition, ENTRY);
    const otherPending = { ...PENDING_ENTRY, submissionKey: 'attempt-0' };
    savePendingQuizGrade(partition, otherPending);
    await remoteLearnerQuizResults(
      { ...input('stage-new'), attemptId: 'attempt-1:retry:1' },
      graded(),
    );
    expect(pendingOf()).toEqual([otherPending]);
  });

  // GTP remediation round-3 fix 6: a retake takes a new attempt, so an earlier attempt's
  // entry the backend never answered for (a 503, no answer, a 409 in progress: no record
  // state) does not survive the new answer; a pending grade the backend produced does.
  it('round-3 fix 6: a new answer supersedes the earlier 503 / in-progress entries, never a produced pending grade', async () => {
    noteStageOwnership('stage-new', true, { isOwner: false, learnerDelivery: true });
    useStage('stage-new', [{ id: 's', type: 'slide', actions: [{ id: 'p', type: 'pause' }] }]);
    const partition = openActivityPartition();
    const unanswered = { ...PENDING_ENTRY, submissionKey: 'attempt-1' };
    delete (unanswered as { recordState?: string }).recordState;
    const produced = { ...PENDING_ENTRY, submissionKey: 'attempt-0' };
    savePendingQuizGrade(partition, unanswered);
    savePendingQuizGrade(partition, produced);
    await remoteLearnerQuizResults(
      { ...input('stage-new'), attemptId: 'attempt-1:retry:1' },
      graded(),
    );
    expect(pendingOf()).toEqual([produced]);
  });

  it('round-3 fix 6: 3 consecutive uncertain replies (or 24 h) ask to answer again; the entry is kept', async () => {
    const partition = openActivityPartition();
    savePendingQuizGrade(partition, ENTRY);
    const due = () => quizGradeNeedsAnswerAgain(partition, ENTRY);
    expect(due()).toBe(false);
    expect(quizGradeNeedsAnswerAgain(partition, ENTRY, Date.now() + ANSWER_AGAIN_AFTER_MS)).toBe(
      true,
    );
    const fetchImpl = vi.fn(async () => uncertain());
    await syncPendingQuizGrade(partition, ENTRY, QUESTIONS, fetchImpl as unknown as typeof fetch);
    await syncPendingQuizGrade(partition, ENTRY, QUESTIONS, fetchImpl as unknown as typeof fetch);
    expect(due()).toBe(false);
    // Another answer from the backend resets the run.
    await syncPendingQuizGrade(
      partition,
      ENTRY,
      QUESTIONS,
      vi.fn(async () => pendingReply()) as unknown as typeof fetch,
    );
    await syncPendingQuizGrade(partition, ENTRY, QUESTIONS, fetchImpl as unknown as typeof fetch);
    await syncPendingQuizGrade(partition, ENTRY, QUESTIONS, fetchImpl as unknown as typeof fetch);
    expect(due()).toBe(false);
    await syncPendingQuizGrade(partition, ENTRY, QUESTIONS, fetchImpl as unknown as typeof fetch);
    expect(due()).toBe(true);
    expect(pendingOf()).toEqual([ENTRY]);
  });

  it('challenge fix 2: an uncertain entry is retried with the same key and answers and resolves', async () => {
    const partition = openActivityPartition();
    savePendingQuizGrade(partition, ENTRY);
    const fetchImpl = vi.fn(async () =>
      Response.json({
        results: [{ questionId: 'q1', status: 'correct', earned: 1 }],
        recorded: true,
        recordState: 'recorded',
        retryable: false,
      }),
    );
    expect(
      await syncPendingQuizGrade(partition, ENTRY, QUESTIONS, fetchImpl as unknown as typeof fetch),
    ).toEqual({
      record: { recorded: true, recordState: 'recorded', retryable: false, provenance: null },
      results: [{ questionId: 'q1', correct: true, status: 'correct', earned: 1 }],
    });
    expect(postedBody(fetchImpl, 0)).toEqual({
      stageId: 'stage-new',
      sceneId: 'scene-quiz',
      answers: { q1: ['A'] },
      submissionKey: 'attempt-1',
    });
    expect(pendingOf()).toEqual([]);
  });

  it('challenge fix 2: a pending grade that comes back uncertain stays pending and is retried again', async () => {
    const partition = openActivityPartition();
    savePendingQuizGrade(partition, PENDING_ENTRY);
    const fetchImpl = vi.fn(async () => uncertain());
    const send = fetchImpl as unknown as typeof fetch;
    expect(await syncPendingQuizGrade(partition, PENDING_ENTRY, QUESTIONS, send)).toEqual({
      record: UNCERTAIN_RECORD,
      results: null,
    });
    expect(pendingOf()).toEqual([ENTRY]);
    await syncPendingQuizGrade(partition, pendingOf()[0]!, QUESTIONS, send);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(postedBody(fetchImpl, 1)).toEqual(postedBody(fetchImpl, 0));
    expect(pendingOf()).toEqual([ENTRY]);
  });

  // Challenge fix 2 (a): the entry is written BEFORE the post, so a grade the backend records
  // after the TE gave up (a 503) is fetched later under the same key, never graded again.
  it('challenge fix 2: a 503 first post keeps a pending entry that a same-key retry resolves; no local grading', async () => {
    noteStageOwnership('stage-new', true, { isOwner: false, learnerDelivery: true });
    useStage('stage-new', [{ id: 's', type: 'slide', actions: [{ id: 'p', type: 'pause' }] }]);
    const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      Response.json(
        { error: { code: 'learner_stage_unavailable', retryable: true } },
        { status: 503 },
      ),
    );
    expect(
      await remoteLearnerQuizResults(input('stage-new'), fetchImpl as unknown as typeof fetch),
    ).toEqual([{ questionId: 'q1', correct: null, status: 'unavailable', earned: 0 }]);
    expect(pendingOf()).toEqual([
      {
        submissionKey: 'attempt-1',
        stageId: 'stage-new',
        sceneId: 'scene-quiz',
        answers: { q1: ['A'] },
      },
    ]);
    fetchImpl.mockImplementation(async () =>
      Response.json({
        results: [{ questionId: 'q1', status: 'correct', earned: 1 }],
        recorded: true,
        recordState: 'recorded',
        retryable: false,
      }),
    );
    const synced = await syncPendingQuizGrade(
      openActivityPartition(),
      pendingOf()[0]!,
      QUESTIONS,
      fetchImpl as unknown as typeof fetch,
    );
    expect(synced.record?.recorded).toBe(true);
    expect(postedBody(fetchImpl, 1)).toEqual(postedBody(fetchImpl, 0));
    expect(pendingOf()).toEqual([]);
    // Only the learner-stage route was ever called: nothing graded in the browser.
    expect(
      fetchImpl.mock.calls.every(([url]) => url === '/api/teaching-packages/learner-quiz-grades'),
    ).toBe(true);
  });

  it('challenge fix 2: a retry during the first post joins it, never a second post', async () => {
    noteStageOwnership('stage-new', true, { isOwner: false, learnerDelivery: true });
    useStage('stage-new', [{ id: 's', type: 'slide', actions: [{ id: 'p', type: 'pause' }] }]);
    let answer!: (response: Response) => void;
    const fetchImpl = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    const first = remoteLearnerQuizResults(
      input('stage-new'),
      fetchImpl as unknown as typeof fetch,
    );
    await Promise.resolve();
    expect(pendingOf()).toHaveLength(1);
    const retry = syncPendingQuizGrade(
      openActivityPartition(),
      pendingOf()[0]!,
      QUESTIONS,
      fetchImpl as unknown as typeof fetch,
    );
    answer(pendingReply());
    await first;
    await retry;
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('a pending grade is retried with the same key and answers until it is recorded', async () => {
    const ENTRY = PENDING_ENTRY;
    const partition = openActivityPartition();
    savePendingQuizGrade(partition, ENTRY);
    const fetchImpl = vi.fn(async () => pendingReply());
    const send = fetchImpl as unknown as typeof fetch;
    expect(await syncPendingQuizGrade(partition, ENTRY, QUESTIONS, send)).toEqual({
      record: { recorded: false, recordState: 'pending', retryable: true, provenance: null },
      results: [{ questionId: 'q1', correct: true, status: 'correct', earned: 1 }],
    });
    const first = postedBody(fetchImpl, 0);
    expect(first).toEqual({
      stageId: 'stage-new',
      sceneId: 'scene-quiz',
      answers: { q1: ['A'] },
      submissionKey: 'attempt-1',
    });
    expect(pendingOf()).toEqual([ENTRY]);

    // A transport failure keeps it pending too.
    fetchImpl.mockImplementation(async () => {
      throw new Error('offline');
    });
    expect(await syncPendingQuizGrade(partition, ENTRY, QUESTIONS, send)).toEqual({
      record: null,
      results: null,
    });
    expect(pendingOf()).toEqual([ENTRY]);

    // Follow-up 2: another request grading the same key (409 in progress) is transient.
    fetchImpl.mockImplementation(async () => inProgress());
    expect(await syncPendingQuizGrade(partition, ENTRY, QUESTIONS, send)).toEqual({
      record: null,
      results: null,
    });
    expect(pendingOf()).toEqual([ENTRY]);

    fetchImpl.mockImplementation(async () =>
      Response.json({
        results: [{ questionId: 'q1', status: 'correct', earned: 1 }],
        recorded: true,
        recordState: 'recorded',
        retryable: false,
      }),
    );
    expect(await syncPendingQuizGrade(partition, ENTRY, QUESTIONS, send)).toEqual({
      record: { recorded: true, recordState: 'recorded', retryable: false, provenance: null },
      results: [{ questionId: 'q1', correct: true, status: 'correct', earned: 1 }],
    });
    expect(postedBody(fetchImpl, 3)).toEqual(first);
    expect(pendingOf()).toEqual([]);
  });

  it('a definitive refusal on retry drops the entry and reads as failed', async () => {
    const ENTRY = PENDING_ENTRY;
    const partition = openActivityPartition();
    savePendingQuizGrade(partition, ENTRY);
    const conflict = vi.fn(async () =>
      Response.json(
        { error: { code: 'teaching_stage_quiz_idempotency_conflict', retryable: false } },
        { status: 409 },
      ),
    ) as unknown as typeof fetch;
    expect(await syncPendingQuizGrade(partition, ENTRY, QUESTIONS, conflict)).toEqual({
      record: { recorded: false, recordState: 'failed', retryable: false, provenance: null },
      results: null,
    });
    expect(pendingOf()).toEqual([]);
  });

  describe('QuizView (rendered)', () => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    const roots: Root[] = [];
    afterEach(() => {
      for (const root of roots.splice(0)) act(() => root.unmount());
      document.body.innerHTML = '';
      vi.unstubAllGlobals();
    });
    const REVIEWED = {
      attemptId: 'attempt-1',
      state: {
        sessionId: 'attempt-1',
        status: 'completed',
        phase: 'reviewed',
        answers: { q1: ['A'] },
        results: [],
      },
    };
    const mount = async (...later: unknown[]) => {
      noteStageOwnership('stage-new', true, { isOwner: false, learnerDelivery: true });
      // A new-content Stage in the store (the learner grading path).
      useStageStore.setState({
        stage: { id: 'stage-new' } as never,
        scenes: [{ id: 's', type: 'slide', actions: [{ id: 'p', type: 'pause' }] }] as never,
      });
      runtime.queue = [REVIEWED, ...later];
      const host = document.createElement('div');
      document.body.appendChild(host);
      const root = createRoot(host);
      roots.push(root);
      await act(async () =>
        root.render(
          createElement(QuizView, {
            questions: QUESTIONS,
            sceneId: 'scene-quiz',
            stageId: 'stage-new',
          }),
        ),
      );
      await act(async () => {});
      return host;
    };
    const note = (host: HTMLElement) =>
      host
        .querySelector('[data-testid="quiz-learner-not-saved"]')
        ?.getAttribute('data-record-state') ?? null;

    // Challenge fix 4 (GT-04): the mount retries only the current attempt's lineage.
    it('challenge fix 4: an entry of another attempt lineage in the scene is never posted', async () => {
      const foreign = { ...PENDING_ENTRY, submissionKey: 'quiz-attempt:stage-new:scene-quiz:B' };
      savePendingQuizGrade(openActivityPartition(), foreign);
      const fetchImpl = vi.fn(async () => pendingReply());
      vi.stubGlobal('fetch', fetchImpl);
      const host = await mount();
      await act(async () => {
        window.dispatchEvent(new Event('online'));
      });
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(note(host)).toBeNull();
    });

    // GTP fix-plan V1.1 B-review Major 3: a reload between submit and review resumes the
    // grade of THAT submission (same key, same answers); the learner never edits it again.
    it('B-review Major 3: a persisted submission resumes grading with its key and answers', async () => {
      const fetchImpl = vi.fn(async () =>
        Response.json({
          results: [{ questionId: 'q1', status: 'correct', earned: 1 }],
          recorded: true,
          recordState: 'recorded',
          retryable: false,
        }),
      );
      vi.stubGlobal('fetch', fetchImpl);
      noteStageOwnership('stage-new', true, { isOwner: false, learnerDelivery: true });
      useStageStore.setState({
        stage: { id: 'stage-new' } as never,
        scenes: [{ id: 's', type: 'slide', actions: [{ id: 'p', type: 'pause' }] }] as never,
      });
      runtime.queue = [
        {
          attemptId: 'attempt-1',
          state: {
            sessionId: 'attempt-1',
            status: 'active',
            phase: 'submitted',
            answers: { q1: ['A'] },
          },
        },
      ];
      const host = document.createElement('div');
      document.body.appendChild(host);
      const root = createRoot(host);
      roots.push(root);
      await act(async () =>
        root.render(
          createElement(QuizView, {
            questions: QUESTIONS,
            sceneId: 'scene-quiz',
            stageId: 'stage-new',
          }),
        ),
      );
      await act(async () => {});
      await act(async () => {});
      expect(fetchImpl).toHaveBeenCalled();
      for (let call = 0; call < fetchImpl.mock.calls.length; call += 1) {
        expect(postedBody(fetchImpl, call)).toMatchObject({
          submissionKey: 'attempt-1',
          answers: { q1: ['A'] },
        });
      }
      // Not editable: no answer input and no submit button of a fresh attempt.
      expect(host.querySelector('input')).toBeNull();
      expect(host.textContent).not.toContain('quiz.submitAnswers');
    });

    it('no pending entry: mounting a reviewed learner quiz makes no request', async () => {
      const fetchImpl = vi.fn(async () => uncertain());
      vi.stubGlobal('fetch', fetchImpl);
      const host = await mount();
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(note(host)).toBeNull();
    });

    it('challenge fix 2: a reload of an uncertain grade shows not saved yet and retries the same key; online resolves it', async () => {
      savePendingQuizGrade(openActivityPartition(), ENTRY);
      const fetchImpl = vi.fn(async () => uncertain());
      vi.stubGlobal('fetch', fetchImpl);
      const host = await mount();
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(postedBody(fetchImpl, 0)).toMatchObject({ submissionKey: 'attempt-1' });
      expect(note(host)).toBe('uncertain');
      expect(host.textContent).toContain('quiz.notSavedYet');
      expect(pendingOf()).toEqual([ENTRY]);
      fetchImpl.mockImplementation(async () =>
        Response.json({
          results: [{ questionId: 'q1', status: 'correct', earned: 1 }],
          recorded: true,
          recordState: 'recorded',
          retryable: false,
        }),
      );
      await act(async () => {
        window.dispatchEvent(new Event('online'));
      });
      await act(async () => {});
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(postedBody(fetchImpl, 1)).toEqual(postedBody(fetchImpl, 0));
      expect(note(host)).toBeNull();
      expect(pendingOf()).toEqual([]);
    });

    it('round-3 fix 6: after 3 consecutive uncertain replies the review asks to answer again; still retried, same key', async () => {
      savePendingQuizGrade(openActivityPartition(), ENTRY);
      const fetchImpl = vi.fn(async () => uncertain());
      vi.stubGlobal('fetch', fetchImpl);
      const host = await mount();
      const online = async () => {
        await act(async () => {
          window.dispatchEvent(new Event('online'));
        });
        await act(async () => {});
      };
      await online();
      expect(host.textContent).toContain('quiz.notSavedYet');
      await online();
      expect(fetchImpl).toHaveBeenCalledTimes(3);
      expect(host.textContent).toContain('quiz.notConfirmedAnswerAgain');
      expect(host.textContent).not.toContain('quiz.notSavedYet');
      expect(note(host)).toBe('uncertain');
      await online();
      expect(fetchImpl).toHaveBeenCalledTimes(4);
      for (let call = 1; call < 4; call += 1) {
        expect(postedBody(fetchImpl, call)).toEqual(postedBody(fetchImpl, 0));
      }
      expect(pendingOf()).toEqual([ENTRY]);
    });

    it('follow-up 2: Retry quiz takes a new key and attempt id; the first attempt’s pending entry is kept as it was', async () => {
      savePendingQuizGrade(openActivityPartition(), PENDING_ENTRY);
      const fetchImpl = vi.fn(async () => pendingReply());
      vi.stubGlobal('fetch', fetchImpl);
      const RETAKE = {
        attemptId: 'attempt-1:retry:1',
        state: {
          sessionId: 'attempt-1:retry:1',
          status: 'active',
          phase: 'draft',
          answers: { q1: ['B'] },
        },
      };
      const host = await mount(RETAKE);
      const buttonByText = (text: string) =>
        [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(text))!;
      await act(async () => buttonByText('quiz.retry').click());
      await act(async () => {});
      await act(async () => buttonByText('quiz.submitAnswers').click());
      await act(async () => {});
      await act(async () => {});
      const keys = fetchImpl.mock.calls.map((_, i) => postedBody(fetchImpl, i).submissionKey);
      expect(keys).toContain('attempt-1:retry:1');
      const retake = keys.indexOf('attempt-1:retry:1');
      expect(postedBody(fetchImpl, retake).answers).toEqual({ q1: ['B'] });
      expect(pendingOf()).toEqual([
        PENDING_ENTRY,
        { ...PENDING_ENTRY, submissionKey: 'attempt-1:retry:1', answers: { q1: ['B'] } },
      ]);
    });

    it('a reload shows not saved yet and retries the same key and answers; online resolves it', async () => {
      savePendingQuizGrade(openActivityPartition(), PENDING_ENTRY);
      const fetchImpl = vi.fn(async () => pendingReply());
      vi.stubGlobal('fetch', fetchImpl);
      const host = await mount();
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(postedBody(fetchImpl, 0)).toEqual({
        stageId: 'stage-new',
        sceneId: 'scene-quiz',
        answers: { q1: ['A'] },
        submissionKey: 'attempt-1',
      });
      expect(note(host)).toBe('pending');
      expect(host.textContent).toContain('quiz.notSavedYet');

      fetchImpl.mockImplementation(async () =>
        Response.json({
          results: [{ questionId: 'q1', status: 'correct', earned: 1 }],
          recorded: true,
          recordState: 'recorded',
          retryable: false,
        }),
      );
      await act(async () => {
        window.dispatchEvent(new Event('online'));
      });
      await act(async () => {});
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(postedBody(fetchImpl, 1)).toEqual(postedBody(fetchImpl, 0));
      expect(note(host)).toBeNull();
      expect(pendingOf()).toEqual([]);
    });
  });

  // Challenge fix 4 (GT-04): the reply is saved under the learner who submitted.
  it('challenge fix 4: a reply arriving after another learner took the browser is saved for nobody else', async () => {
    noteStageOwnership('stage-new', true, { isOwner: false, learnerDelivery: true });
    useStage('stage-new', [{ id: 's', type: 'slide', actions: [{ id: 'p', type: 'pause' }] }]);
    const fetchImpl = vi.fn(async () => {
      // Another tab redeems learner B while A's grade is in flight.
      setLearner('tp:learner-B');
      return pendingReply();
    });
    await remoteLearnerQuizResults(input('stage-new'), fetchImpl as unknown as typeof fetch);
    expect(pendingOf()).toEqual([]);
  });

  it('GT-04: another learner on this browser never sees or retries the entry', async () => {
    savePendingQuizGrade(openActivityPartition(), ENTRY);
    setLearner('tp:learner-B');
    expect(pendingOf()).toEqual([]);
    setLearner('tp:learner-A');
    expect(pendingOf()).toEqual([]);
  });
});

/**
 * GTP fix-plan V1.1 K1: the backend refuses a g5.v16 write for a student outside its
 * staff-preview registry with 403 `teaching_stage_staff_preview_only` (relayed by the TE
 * learner-stage route, `retryable: false`). The client maps it as a refusal: nothing
 * recorded, never graded locally, never retried (the outbox entry is dropped or settled as
 * failed), and "show solution" reads as refused (not a 503-style fault).
 */
describe('GTP fix-plan V1.1 K1: 403 teaching_stage_staff_preview_only is a refusal', () => {
  const staffOnly = () =>
    vi.fn(async () =>
      Response.json(
        { error: { code: 'teaching_stage_staff_preview_only', retryable: false } },
        { status: 403 },
      ),
    ) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
  // Lead (Phase B, labelled): the refusal record also names the refusal (neutral copy).
  const refusedRecord = {
    recorded: false,
    recordState: 'failed',
    retryable: false,
    provenance: null,
    refusal: 'staff_preview_only',
  };
  const pendingOf = () =>
    pendingQuizGrades(openActivityPartition(), { stageId: 'stage-k1', sceneId: 'scene-quiz' });

  it('quiz first post: unavailable (never a local grade), nothing kept, no retry', async () => {
    noteStageOwnership('stage-k1', true, { isOwner: false, learnerDelivery: true });
    useStage('stage-k1', [{ id: 's', type: 'slide', actions: [{ id: 'p', type: 'pause' }] }]);
    const fetchImpl = staffOnly();
    const onRecord = vi.fn();
    expect(
      await remoteLearnerQuizResults(
        { ...input('stage-k1'), attemptId: 'attempt-k1', onRecord },
        fetchImpl,
      ),
    ).toEqual([{ questionId: 'q1', correct: null, status: 'unavailable', earned: 0 }]);
    expect(onRecord).toHaveBeenCalledWith(refusedRecord);
    expect(pendingOf()).toEqual([]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('quiz retry: the pending entry is dropped and reads as refused; no second post', async () => {
    const partition = openActivityPartition();
    const entry = {
      submissionKey: 'attempt-k1-retry',
      stageId: 'stage-k1',
      sceneId: 'scene-quiz',
      answers: { q1: ['A'] },
    };
    savePendingQuizGrade(partition, entry);
    const fetchImpl = staffOnly();
    expect(await syncPendingQuizGrade(partition, entry, QUESTIONS, fetchImpl)).toEqual({
      record: refusedRecord,
      results: null,
    });
    expect(pendingOf()).toEqual([]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('activity outcome: settled as failed and never posted again by the flush', async () => {
    const partition = openActivityPartition();
    const fetchImpl = staffOnly();
    const send: ActivityOutcomeSend = (body) =>
      recordActivityOutcome({ stageId: 'stage-k1', ...body }, fetchImpl);
    const entry = {
      submissionKey: 'act:a1:1:k1',
      stageId: 'stage-k1',
      sceneId: 's',
      activityId: 'a1',
      outcome: 'answered' as const,
      response: '5',
      sync: 'pending' as const,
    };
    savePendingOutcome(partition, entry);
    const reply = await sendActivityOutcome(partition, entry, send);
    expect(reply).toMatchObject({
      code: 'teaching_stage_staff_preview_only',
      recorded: false,
      retryable: false,
      recordState: 'failed',
    });
    expect(pendingActivityOutcomes(partition, { stageId: 'stage-k1' })).toEqual([
      {
        submissionKey: 'act:a1:1:k1',
        stageId: 'stage-k1',
        sceneId: 's',
        activityId: 'a1',
        outcome: 'answered',
        sync: 'failed',
      },
    ]);
    await flushPendingActivityOutcomes('stage-k1', send);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('show solution: refused, not unavailable', async () => {
    expect(
      await requestShowSolution(
        { stageId: 'stage-k1', sceneId: 's', activityId: 'a1', idempotencyKey: 'k' },
        staffOnly(),
      ),
    ).toEqual({ ok: false, reason: 'refused' });
  });

  it('isStaffPreviewRefusal: only the 403 with that code', () => {
    const body = { error: { code: 'teaching_stage_staff_preview_only' } };
    expect(isStaffPreviewRefusal(403, body)).toBe(true);
    expect(isStaffPreviewRefusal(503, body)).toBe(false);
    expect(isStaffPreviewRefusal(403, { error: { code: 'other' } })).toBe(false);
  });
});

/**
 * GTP fix-plan V1.1 B4 (K2, K6): the quiz's retake lineage. "Answer again" from an unresolved
 * grade (not confirmed, answered elsewhere, superseded) takes a new attempt whose grade posts
 * the old key as `supersedesSubmissionKey` (also after a reload, and on every retry); a
 * lineage refusal is never retried or graded locally; a late reply for a retired key never
 * rewrites its entry.
 */
describe('GTP fix-plan V1.1 B4: quiz retake lineage', () => {
  const lineageReply = (code: string, currentSubmissionKey?: string) =>
    Response.json(
      {
        error: {
          code,
          retryable: false,
          ...(currentSubmissionKey ? { currentSubmissionKey } : {}),
        },
      },
      { status: 409 },
    );
  const uncertainReply = () =>
    Response.json(
      {
        error: {
          code: 'teaching_stage_quiz_outcome_uncertain',
          recordState: 'uncertain',
          retryable: true,
        },
      },
      { status: 409 },
    );
  const bodyOf = (fetchImpl: ReturnType<typeof vi.fn>, call: number) =>
    JSON.parse(String((fetchImpl.mock.calls[call]![1] as RequestInit).body));
  const pendingB4 = () =>
    pendingQuizGrades(openActivityPartition(), { stageId: 'stage-b4', sceneId: 'scene-quiz' });
  const unavailable = [{ questionId: 'q1', correct: null, status: 'unavailable', earned: 0 }];
  beforeEach(() => {
    noteStageOwnership('stage-b4', true, { isOwner: false, learnerDelivery: true });
    useStage('stage-b4', [{ id: 's', type: 'slide', actions: [{ id: 'p', type: 'pause' }] }]);
  });

  it('a lineage refusal: grading unavailable (never local), the record names it, nothing kept', async () => {
    for (const [code, state, current] of [
      ['teaching_stage_answered_elsewhere', 'answered_elsewhere', undefined],
      ['teaching_stage_attempt_already_superseded', 'already_superseded', 'attempt-b4:3'],
      ['teaching_stage_attempt_superseded', 'superseded', undefined],
    ] as const) {
      const fetchImpl = vi.fn(async () => lineageReply(code, current));
      const onRecord = vi.fn();
      expect(
        await remoteLearnerQuizResults(
          { ...input('stage-b4'), attemptId: `attempt-${state}`, onRecord },
          fetchImpl as unknown as typeof fetch,
        ),
      ).toEqual(unavailable);
      expect(onRecord).toHaveBeenCalledWith({
        recorded: false,
        recordState: state,
        retryable: false,
        provenance: null,
        ...(current ? { currentSubmissionKey: current } : {}),
      });
      expect(pendingB4()).toEqual([]);
    }
  });

  it('a saved retake lineage is posted with the new attempt, kept on its entry and retried with it', async () => {
    const partition = openActivityPartition();
    saveQuizRetakeLineage(partition, { stageId: 'stage-b4', sceneId: 'scene-quiz' }, 'attempt-old');
    const fetchImpl = vi.fn(async () => Response.json({}, { status: 503 }));
    await remoteLearnerQuizResults(
      { ...input('stage-b4'), attemptId: 'attempt-new' },
      fetchImpl as unknown as typeof fetch,
    );
    expect(bodyOf(fetchImpl, 0)).toMatchObject({
      submissionKey: 'attempt-new',
      supersedesSubmissionKey: 'attempt-old',
    });
    const [kept] = pendingB4();
    expect(kept).toMatchObject({
      submissionKey: 'attempt-new',
      supersedesSubmissionKey: 'attempt-old',
    });
    // Consumed: the lineage now travels with the entry only.
    expect(
      loadQuizRetakeLineage(partition, { stageId: 'stage-b4', sceneId: 'scene-quiz' }),
    ).toBeNull();
    await syncPendingQuizGrade(partition, kept!, QUESTIONS, fetchImpl as unknown as typeof fetch);
    expect(bodyOf(fetchImpl, 1)).toEqual(bodyOf(fetchImpl, 0));
  });

  it('a late reply for a retired key never rewrites its entry', async () => {
    let answerWith!: (response: Response) => void;
    const fetchImpl = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          answerWith = resolve;
        }),
    );
    const first = remoteLearnerQuizResults(
      { ...input('stage-b4'), attemptId: 'attempt-a' },
      fetchImpl as unknown as typeof fetch,
    );
    await Promise.resolve();
    expect(pendingB4().map((entry) => entry.submissionKey)).toEqual(['attempt-a']);
    // The learner answered again under a new key: attempt-a is retired.
    removeUncertainQuizGrades(
      openActivityPartition(),
      { stageId: 'stage-b4', sceneId: 'scene-quiz' },
      'attempt-b',
    );
    expect(pendingB4()).toEqual([]);
    answerWith(uncertainReply());
    await first;
    expect(pendingB4()).toEqual([]);
  });

  it('rendered: answered elsewhere offers answer again, which saves the lineage of the new attempt', async () => {
    const roots: Root[] = [];
    try {
      const partition = openActivityPartition();
      const stale = {
        submissionKey: 'attempt-1',
        stageId: 'stage-b4',
        sceneId: 'scene-quiz',
        answers: { q1: ['A'] },
      };
      savePendingQuizGrade(partition, stale);
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => lineageReply('teaching_stage_answered_elsewhere')),
      );
      runtime.queue = [
        {
          attemptId: 'attempt-1',
          state: {
            sessionId: 'attempt-1',
            status: 'completed',
            phase: 'reviewed',
            answers: { q1: ['A'] },
            results: [],
          },
        },
      ];
      (
        globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
      ).IS_REACT_ACT_ENVIRONMENT = true;
      const host = document.createElement('div');
      document.body.appendChild(host);
      const root = createRoot(host);
      roots.push(root);
      await act(async () =>
        root.render(
          createElement(QuizView, {
            questions: QUESTIONS,
            sceneId: 'scene-quiz',
            stageId: 'stage-b4',
          }),
        ),
      );
      await act(async () => {});
      const note = host.querySelector('[data-testid="quiz-learner-not-saved"]');
      expect(note?.getAttribute('data-record-state')).toBe('answered_elsewhere');
      expect(host.textContent).toContain('quiz.lineage.answered_elsewhere');
      expect(pendingB4()).toEqual([]);
      const again = [...host.querySelectorAll('button')].find((b) =>
        b.textContent?.includes('quiz.answerAgain'),
      );
      expect(again).toBeDefined();
      await act(async () => again!.click());
      await act(async () => {});
      expect(loadQuizRetakeLineage(partition, { stageId: 'stage-b4', sceneId: 'scene-quiz' })).toBe(
        'attempt-1',
      );
    } finally {
      for (const root of roots.splice(0)) act(() => root.unmount());
      document.body.innerHTML = '';
      vi.unstubAllGlobals();
    }
  });
});

/**
 * GTP fix-plan V1.1 B3 (M05): the quiz review after a reload. A grade the backend recorded
 * (the first post or a retry) leaves a sanitized terminal record (key and record state only);
 * a reload restores the review from the read by that key (the backend's results; F08: a
 * client-stored result is never shown as a score), also on a second reload. A lineage refusal
 * survives the reload with its note and "answer again".
 */
describe('GTP fix-plan V1.1 B3: quiz review restore', () => {
  const roots: Root[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) act(() => root.unmount());
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
  });
  const ENTRY_B3 = {
    submissionKey: 'attempt-1',
    stageId: 'stage-b3',
    sceneId: 'scene-quiz',
    answers: { q1: ['A'] },
  };
  const mountB3 = async () => {
    noteStageOwnership('stage-b3', true, { isOwner: false, learnerDelivery: true });
    useStageStore.setState({
      stage: { id: 'stage-b3' } as never,
      scenes: [{ id: 's', type: 'slide', actions: [{ id: 'p', type: 'pause' }] }] as never,
    });
    runtime.queue = [
      {
        attemptId: 'attempt-1',
        state: {
          sessionId: 'attempt-1',
          status: 'completed',
          phase: 'reviewed',
          answers: { q1: ['A'] },
          results: [],
        },
      },
    ];
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    roots.push(root);
    await act(async () =>
      root.render(
        createElement(QuizView, {
          questions: QUESTIONS,
          sceneId: 'scene-quiz',
          stageId: 'stage-b3',
        }),
      ),
    );
    await act(async () => {});
    await act(async () => {});
    return host;
  };
  const unmountAll = () => {
    for (const root of roots.splice(0)) act(() => root.unmount());
    document.body.innerHTML = '';
  };
  const recordedGrade = {
    results: [{ questionId: 'q1', status: 'correct', earned: 1, possible: 1 }],
    earned: 1,
    possible: 1,
    recorded: true,
    recordState: 'recorded',
    retryable: false,
  };

  it('a retried grade that was recorded restores from the read on reload, and again on a second reload', async () => {
    savePendingQuizGrade(openActivityPartition(), ENTRY_B3);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json(recordedGrade)),
    );
    const first = await mountB3();
    expect(first.textContent).not.toContain('quiz.gradingUnavailable');
    unmountAll();
    for (const reload of [1, 2]) {
      const read = vi.fn(async (_url: string, _init?: RequestInit) =>
        Response.json({
          recordState: 'recorded',
          superseded: false,
          currentSubmissionKey: null,
          grade: recordedGrade,
          outcome: null,
        }),
      );
      vi.stubGlobal('fetch', read);
      const host = await mountB3();
      expect(read.mock.calls.length, `reload ${reload}`).toBe(1);
      expect(read.mock.calls[0]![0]).toBe('/api/teaching-packages/learner-submission-reads');
      expect(JSON.parse(String((read.mock.calls[0]![1] as RequestInit).body))).toMatchObject({
        submissionKey: 'attempt-1',
      });
      expect(host.textContent, `reload ${reload}`).not.toContain('quiz.gradingUnavailable');
      expect(host.querySelector('[data-testid="quiz-learner-not-saved"]')).toBeNull();
      unmountAll();
    }
    // The record keeps the key and record state only: never a result, answer or explanation.
    const stored = JSON.stringify({ ...window.localStorage });
    expect(stored).toContain('quizterminal');
    expect(stored).not.toContain('correct');
  });

  it('a lineage refusal keeps its note and answer again across a reload', async () => {
    savePendingQuizGrade(openActivityPartition(), ENTRY_B3);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json(
          { error: { code: 'teaching_stage_answered_elsewhere', retryable: false } },
          { status: 409 },
        ),
      ),
    );
    await mountB3();
    unmountAll();
    const quiet = vi.fn(async () => Response.json({}, { status: 503 }));
    vi.stubGlobal('fetch', quiet);
    const host = await mountB3();
    expect(
      host
        .querySelector('[data-testid="quiz-learner-not-saved"]')
        ?.getAttribute('data-record-state'),
    ).toBe('answered_elsewhere');
    expect(host.textContent).toContain('quiz.answerAgain');
    expect(quiet).not.toHaveBeenCalled();
  });

  // GTP fix-plan V1.1 B-review Major 4: like the activity panel, a quiz review refused as
  // answered elsewhere / already superseded offers "see that attempt": read by key (the
  // attempt's own key, or the lineage's newest key), shown only, never stored. Never for a
  // plain "superseded" (the newer attempt is this learner's own).
  it('B-review Major 4: answered elsewhere / already superseded offer "see that attempt" (read by key)', async () => {
    const thatGrade = {
      recordState: 'recorded',
      superseded: false,
      currentSubmissionKey: null,
      grade: recordedGrade,
      outcome: null,
    };
    for (const [code, current, readKey] of [
      ['teaching_stage_answered_elsewhere', undefined, 'attempt-1'],
      ['teaching_stage_attempt_already_superseded', 'k:3', 'k:3'],
    ] as const) {
      window.localStorage.clear();
      savePendingQuizGrade(openActivityPartition(), ENTRY_B3);
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          Response.json(
            {
              error: {
                code,
                retryable: false,
                ...(current ? { currentSubmissionKey: current } : {}),
              },
            },
            { status: 409 },
          ),
        ),
      );
      const host = await mountB3();
      const see = [...host.querySelectorAll('button')].find((b) =>
        b.textContent?.includes('quiz.seeThatAttempt'),
      );
      expect(see, code).toBeDefined();
      const read = vi.fn(async (_url: string, _init?: RequestInit) => Response.json(thatGrade));
      vi.stubGlobal('fetch', read);
      await act(async () => see!.click());
      await act(async () => {});
      expect(read.mock.calls[0]![0]).toBe('/api/teaching-packages/learner-submission-reads');
      expect(JSON.parse(String((read.mock.calls[0]![1] as RequestInit).body))).toMatchObject({
        submissionKey: readKey,
      });
      expect(host.querySelector('[data-testid="quiz-that-attempt"]'), code).not.toBeNull();
      // Shown only: nothing of that attempt is stored.
      expect(JSON.stringify({ ...window.localStorage })).not.toContain('correct');
      unmountAll();
    }
  });

  // GTP fix-plan V1.1 B-review minor 3: "superseded" names no newer key; answering again
  // stores the lineage's current key read by key (K3), never the refused key.
  it('B-review minor 3: superseded: answer again keeps the current key from the K3 read', async () => {
    savePendingQuizGrade(openActivityPartition(), ENTRY_B3);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json(
          { error: { code: 'teaching_stage_attempt_superseded', retryable: false } },
          { status: 409 },
        ),
      ),
    );
    const host = await mountB3();
    const read = vi.fn(async (_url: string, _init?: RequestInit) =>
      Response.json({
        recordState: 'recorded',
        superseded: true,
        currentSubmissionKey: 'attempt-1:retry:7',
        grade: null,
        outcome: null,
      }),
    );
    vi.stubGlobal('fetch', read);
    const again = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('quiz.answerAgain'),
    );
    await act(async () => again!.click());
    await act(async () => {});
    expect(JSON.parse(String((read.mock.calls[0]![1] as RequestInit).body))).toMatchObject({
      submissionKey: 'attempt-1',
    });
    expect(JSON.stringify({ ...window.localStorage })).toContain('attempt-1:retry:7');
  });

  // Lead (Phase B): the staff-preview refusal says neutrally that the answer cannot be
  // recorded here (never "not saved yet", which promises a later save); any other
  // definitive refusal keeps its copy.
  it('K1 copy: a staff-preview refusal shows cannotRecordHere; another refusal keeps notSavedYet', async () => {
    savePendingQuizGrade(openActivityPartition(), ENTRY_B3);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json(
          { error: { code: 'teaching_stage_staff_preview_only', retryable: false } },
          { status: 403 },
        ),
      ),
    );
    const refused = await mountB3();
    expect(refused.textContent).toContain('quiz.cannotRecordHere');
    expect(refused.textContent).not.toContain('quiz.notSavedYet');
    unmountAll();
    window.localStorage.clear();
    savePendingQuizGrade(openActivityPartition(), ENTRY_B3);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json(
          { error: { code: 'teaching_stage_quiz_rejected', retryable: false } },
          { status: 422 },
        ),
      ),
    );
    const other = await mountB3();
    expect(other.textContent).toContain('quiz.notSavedYet');
    expect(other.textContent).not.toContain('quiz.cannotRecordHere');
  });

  // GTP fix-plan V1.1 B5 (K4): the review says the explanation is unavailable (a changed bank
  // question) and never claims the feedback was shown unless the state is given_not_stored.
  it('B5: review shows explanation unavailable and no "shown at submission" for state none', async () => {
    savePendingQuizGrade(openActivityPartition(), ENTRY_B3);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          ...recordedGrade,
          results: [
            {
              questionId: 'q1',
              status: 'correct',
              earned: 1,
              possible: 1,
              explanation: null,
              feedback: null,
              feedbackAvailable: false,
              feedbackState: 'none',
              explanationUnavailable: true,
            },
          ],
        }),
      ),
    );
    const host = await mountB3();
    expect(host.querySelector('[data-testid="quiz-explanation-unavailable"]')).not.toBeNull();
    expect(host.textContent).toContain('quiz.explanationUnavailable');
    expect(host.textContent).not.toContain('quiz.feedbackShownAtSubmission');
  });
});
