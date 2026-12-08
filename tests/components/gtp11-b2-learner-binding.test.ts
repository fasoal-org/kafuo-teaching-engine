// @vitest-environment jsdom

/**
 * GTP fix-plan V1.1 B2 (M03): ownership is a binding check, never trust in client identity.
 * stage-meta returns the Stage learner grant's own `learnerKey`; the panels bind it at mount
 * and send it with every learner post; a reply whose binding is no longer current is dropped;
 * a `learner_changed` refusal records nothing and re-asks stage-meta; every other learner
 * partition is purged; the unscoped legacy `quizAnswers:` / `quizResults:` are invalidated
 * inside a grant session, never adopted. Backend calls are stubbed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/utils/model-config', () => ({
  getCurrentModelConfig: () => ({ modelString: 'test:model', apiKey: 'test-key' }),
}));

import { remoteLearnerQuizResults } from '@/components/scene-renderers/quiz-view';
import {
  bindLearner,
  isLearnerBindingCurrent,
  isLearnerPartitionCurrent,
  noteLearnerChanged,
  purgeOtherLearnerPartitions,
  watchLearnerIdentity,
} from '@/lib/classroom/learner-binding';
import { fetchStageMeta } from '@/lib/classroom/stage-meta-client';
import {
  getStageAccessSignal,
  lectureBoardRuntimeFor,
  noteStageOwnership,
  resetStageOwnershipSignals,
  stageLearnerKey,
} from '@/lib/classroom/stage-ownership-signal';
import {
  activityStorageKey,
  pendingActivityOutcomes,
  pendingQuizGrades,
  savePendingOutcome,
  sendActivityOutcome,
} from '@/lib/interaction/activity-storage';
import {
  LEARNER_CHANGED_EVENT,
  recordActivityOutcome,
  requestShowSolution,
  resetLearnerStageGradingForTests,
} from '@/lib/playback/attempt-hold';
import {
  ANSWERS_KEY_PREFIX,
  RESULTS_KEY_PREFIX,
  readLegacyQuizStateSnapshot,
} from '@/lib/quiz/persistence';
import { useStageStore } from '@/lib/store/stage';
import type { QuizQuestion } from '@/lib/types/stage';

const STAGE = 'stage-new';
const KEY_A = 'tp:learner-a';
const KEY_B = 'tp:learner-b';

function signIn(key: string | null) {
  document.cookie = key
    ? `teaching_package_learner_key=${encodeURIComponent(key)}; path=/`
    : 'teaching_package_learner_key=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
}

function meta(key: string | null) {
  noteStageOwnership(STAGE, true, { isOwner: false, learnerDelivery: true, learnerKey: key });
}

const bodyOf = (fetchImpl: ReturnType<typeof vi.fn>, call = 0) =>
  JSON.parse((fetchImpl.mock.calls[call][1] as RequestInit).body as string) as Record<
    string,
    unknown
  >;

beforeEach(() => {
  localStorage.clear();
  resetStageOwnershipSignals();
  resetLearnerStageGradingForTests();
  signIn(KEY_A);
  meta(KEY_A);
});
afterEach(() => {
  signIn(null);
  useStageStore.setState({ stage: null as never, scenes: [] });
});

describe('B2: stage-meta carries the Stage grant’s own key', () => {
  it('parsed only for a learner delivery', async () => {
    const answer = (body: unknown) => vi.fn(async () => Response.json(body)) as never;
    const learner = await fetchStageMeta(
      STAGE,
      answer({ isOwner: false, learnerDelivery: true, learnerKey: KEY_A }),
    );
    expect(learner).toMatchObject({ outcome: 'found', meta: { learnerKey: KEY_A } });
    const editor = await fetchStageMeta(
      STAGE,
      answer({ isOwner: true, learnerDelivery: false, learnerKey: KEY_A }),
    );
    expect(editor).toMatchObject({ outcome: 'found', meta: { learnerKey: null } });
  });

  it('the signal exposes it for a learner delivery only', () => {
    expect(stageLearnerKey(STAGE)).toBe(KEY_A);
    noteStageOwnership(STAGE, true, { isOwner: true, learnerDelivery: false, learnerKey: KEY_A });
    expect(stageLearnerKey(STAGE)).toBeNull();
  });
});

describe('B2: every learner post carries the bound key', () => {
  it('activity outcome, show solution: the key is sent; a null key is never sent', async () => {
    const ok = vi.fn(async () => Response.json({ recorded: true, status: 'correct' }));
    await recordActivityOutcome(
      { stageId: STAGE, sceneId: 's', activityId: 'a', outcome: 'skipped', learnerKey: KEY_A },
      ok as never,
    );
    expect(bodyOf(ok)).toMatchObject({ learnerKey: KEY_A });
    await requestShowSolution(
      { stageId: STAGE, sceneId: 's', activityId: 'a', idempotencyKey: 'k', learnerKey: null },
      ok as never,
    );
    expect(bodyOf(ok, 1)).not.toHaveProperty('learnerKey');
  });

  it('the activity outbox posts each entry with its own bound key (first post and retry)', async () => {
    const entry = {
      submissionKey: 'act:a:1:x',
      stageId: STAGE,
      sceneId: 's',
      activityId: 'a',
      outcome: 'answered' as const,
      response: '5',
      sync: 'pending' as const,
      learnerKey: KEY_A,
    };
    savePendingOutcome(KEY_A, entry);
    const send = vi.fn(async () => ({ recorded: true, retryable: false }));
    await sendActivityOutcome(KEY_A, entry, send);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ learnerKey: KEY_A }));
  });

  // GTP fix-plan V1.1 B-review minor 10: an outbox entry whose learnerKey is not a string is
  // rejected like any other malformed entry (it is never posted), as the quiz outbox does.
  it('B-review minor 10: an activity outbox entry with a non-string learnerKey is not read', () => {
    const entry = {
      submissionKey: 'act:a:1:bad',
      stageId: STAGE,
      sceneId: 's',
      activityId: 'a',
      outcome: 'answered' as const,
      response: '5',
      sync: 'pending' as const,
      learnerKey: 7 as unknown as string,
    };
    savePendingOutcome(KEY_A, entry);
    expect(pendingActivityOutcomes(KEY_A, { stageId: STAGE })).toEqual([]);
    savePendingOutcome(KEY_A, { ...entry, submissionKey: 'act:a:1:ok', learnerKey: KEY_A });
    expect(pendingActivityOutcomes(KEY_A, { stageId: STAGE })).toHaveLength(1);
  });

  it('a learner_changed refusal: nothing recorded, never retried, stage-meta re-asked', async () => {
    const refused = vi.fn(async () =>
      Response.json({ error: { code: 'learner_changed', retryable: false } }, { status: 409 }),
    );
    const heard: string[] = [];
    const listener = (event: Event) =>
      heard.push((event as CustomEvent<{ stageId: string }>).detail.stageId);
    window.addEventListener(LEARNER_CHANGED_EVENT, listener);
    const grade = await recordActivityOutcome(
      { stageId: STAGE, sceneId: 's', activityId: 'a', outcome: 'skipped', learnerKey: KEY_A },
      refused as never,
    );
    window.removeEventListener(LEARNER_CHANGED_EVENT, listener);
    expect(grade).toMatchObject({ recorded: false, retryable: false, code: 'learner_changed' });
    expect(heard).toEqual([STAGE]);
  });
});

describe('B2: stale replies are dropped; the quiz view binds at mount', () => {
  const QUESTIONS: QuizQuestion[] = [
    { id: 'q1', type: 'single', question: '2 + 2?', options: [{ label: '4', value: 'A' }] },
  ];
  const quizInput = (learnerKey: string | null, onRecord = vi.fn()) => ({
    stageId: STAGE,
    sceneId: 'scene-quiz',
    questions: QUESTIONS,
    answers: { q1: ['A'] },
    attemptId: 'attempt-1',
    learnerKey,
    onRecord,
  });
  beforeEach(() => {
    useStageStore.setState({
      stage: { id: STAGE } as never,
      scenes: [
        {
          id: 'scene-quiz',
          type: 'quiz',
          content: { type: 'quiz', questions: QUESTIONS },
          attemptBoundary: { state: 'held', activityId: 'x', releaseEvents: [] },
          actions: [],
        },
      ] as never,
    });
  });

  it('the grade post carries the view’s bound key', async () => {
    const graded = vi.fn(async () =>
      Response.json({ results: [{ questionId: 'q1', status: 'correct', earned: 1 }] }),
    );
    await remoteLearnerQuizResults(quizInput(KEY_A), graded as never);
    expect(bodyOf(graded)).toMatchObject({ learnerKey: KEY_A, submissionKey: 'attempt-1' });
  });

  it('a reply that lands after another learner signed in is dropped (never shown)', async () => {
    const onRecord = vi.fn();
    const graded = vi.fn(async () => {
      // Another tab signs learner B in while the post is in flight.
      signIn(KEY_B);
      meta(KEY_B);
      return Response.json({
        recorded: true,
        results: [{ questionId: 'q1', status: 'correct', earned: 1 }],
      });
    });
    const results = await remoteLearnerQuizResults(quizInput(KEY_A, onRecord), graded as never);
    expect(onRecord).not.toHaveBeenCalled();
    expect(results?.every((result) => result.status === 'unavailable')).toBe(true);
  });

  it('a view bound to a learner who already left posts nothing', async () => {
    const graded = vi.fn();
    const results = await remoteLearnerQuizResults(quizInput(KEY_B), graded as never);
    expect(graded).not.toHaveBeenCalled();
    expect(results?.every((result) => result.status === 'unavailable')).toBe(true);
  });

  it('a learner_changed refusal is never graded locally and leaves no pending entry', async () => {
    const refused = vi.fn(async () =>
      Response.json({ error: { code: 'learner_changed', retryable: false } }, { status: 409 }),
    );
    const results = await remoteLearnerQuizResults(quizInput(KEY_A), refused as never);
    expect(results?.every((result) => result.status === 'unavailable')).toBe(true);
    expect(pendingQuizGrades(KEY_A, { stageId: STAGE, sceneId: 'scene-quiz' })).toEqual([]);
  });

  // GTP fix-plan V1.1 B-review Major 2 (changed expectation, lead ruling): a partition-only
  // change (another tab's redeem) keeps the reply shown; only the Stage key change drops it.
  // The partition still gates storage (`isLearnerPartitionCurrent`).
  it('a binding is current while the Stage key is unchanged; the partition gates storage only', () => {
    const binding = bindLearner(STAGE, KEY_A);
    expect(isLearnerBindingCurrent(binding)).toBe(true);
    signIn(KEY_B);
    expect(isLearnerBindingCurrent(binding)).toBe(true);
    expect(isLearnerPartitionCurrent(binding)).toBe(false);
    signIn(KEY_A);
    meta(KEY_B);
    expect(isLearnerBindingCurrent(binding)).toBe(false);
  });
});

describe('B2: sign-out purge; legacy unscoped quiz state never adopted', () => {
  it('a sign-out purges every learner partition (activity state, outbox, journals)', () => {
    localStorage.setItem(activityStorageKey(KEY_A, STAGE, 's', 'a'), '{}');
    savePendingOutcome(KEY_A, {
      submissionKey: 'act:a:1:x',
      stageId: STAGE,
      sceneId: 's',
      activityId: 'a',
      outcome: 'skipped',
      sync: 'pending',
    });
    localStorage.setItem(`quizRecovery.v2:${encodeURIComponent(KEY_A)}:draft:q`, '{}');
    signIn(null);
    purgeOtherLearnerPartitions();
    expect(localStorage.getItem(activityStorageKey(KEY_A, STAGE, 's', 'a'))).toBeNull();
    expect(localStorage.getItem(`quizRecovery.v2:${encodeURIComponent(KEY_A)}:draft:q`)).toBeNull();
    signIn(KEY_A);
    expect(pendingActivityOutcomes(KEY_A, { stageId: STAGE })).toEqual([]);
  });

  // GTP fix-plan V1.1 B-review minor 7: the TE purges when it can observe the sign-out: the
  // readable learner cookie gone while the page is open (seen on focus / visibility), not
  // only at the next classroom load.
  it('B-review minor 7: an open page purges when it sees the learner cookie gone', () => {
    localStorage.setItem(activityStorageKey(KEY_A, STAGE, 's', 'a'), '{}');
    localStorage.setItem(`quizRecovery.v2:${encodeURIComponent(KEY_A)}:draft:q`, '{}');
    const stop = watchLearnerIdentity();
    window.dispatchEvent(new Event('focus'));
    expect(localStorage.getItem(activityStorageKey(KEY_A, STAGE, 's', 'a'))).toBe('{}');
    signIn(null);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(localStorage.getItem(activityStorageKey(KEY_A, STAGE, 's', 'a'))).toBeNull();
    expect(localStorage.getItem(`quizRecovery.v2:${encodeURIComponent(KEY_A)}:draft:q`)).toBeNull();
    stop();
  });

  it('inside a grant session the unscoped answers and results are invalidated, not adopted', () => {
    localStorage.setItem(`${ANSWERS_KEY_PREFIX}q`, JSON.stringify({ q1: 'A' }));
    localStorage.setItem(`${RESULTS_KEY_PREFIX}q`, '[]');
    const snapshot = readLegacyQuizStateSnapshot('q');
    expect(snapshot.submitted).toBeNull();
    expect(localStorage.getItem(`${ANSWERS_KEY_PREFIX}q`)).toBeNull();
    expect(localStorage.getItem(`${RESULTS_KEY_PREFIX}q`)).toBeNull();
  });

  it('outside a grant (one local user) the legacy migration is unchanged', () => {
    signIn(null);
    localStorage.setItem(`${ANSWERS_KEY_PREFIX}q`, JSON.stringify({ q1: 'A' }));
    expect(readLegacyQuizStateSnapshot('q').submitted).toEqual({
      kind: 'answering',
      answers: { q1: 'A' },
    });
  });

  it('a learner_changed refusal re-asks stage-meta: a new key re-keys the panels', async () => {
    signIn(KEY_B);
    const answer = vi.fn(async () =>
      Response.json({ isOwner: false, learnerDelivery: true, learnerKey: KEY_B }),
    );
    await noteLearnerChanged(STAGE, answer as never);
    expect(stageLearnerKey(STAGE)).toBe(KEY_B);
  });
});

/**
 * Vertical expandable whiteboard, plan §4.14: the stage-meta answer read again after a
 * learner change is the second writer of the session signal. It states the player runtime
 * selection every time: an answer that carries it records it, an answer without it clears
 * the one an earlier answer recorded, and the other facts are recorded as before.
 *
 * Changed with the Staff Preview delivery phase (P7b), labelled: the answers here are an
 * AUTHORING session's (`learnerDelivery: false`), the only kind stage-meta selects for. They
 * were a learner delivery's before, a combination the server never sends; the reader now
 * takes no stage-meta selection for a learner delivery (the last case), so that shape could
 * no longer show what this writer passes on.
 */
describe('expandable whiteboard: a re-asked stage-meta answer passes the runtime selection on', () => {
  const answering = (extra: Record<string, unknown> = {}) =>
    vi.fn(async () => Response.json({ isOwner: false, learnerDelivery: false, ...extra })) as never;
  const AUTHORING = { isOwner: false, learnerDelivery: false, learnerKey: null };

  it('an answer with the selection records it, beside the facts it always recorded', async () => {
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    await noteLearnerChanged(STAGE, answering({ lectureBoardRuntime: 'expandable' }));
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
    expect(getStageAccessSignal(STAGE)).toEqual({
      ...AUTHORING,
      lectureBoardRuntime: 'expandable',
    });
  });

  it('an answer without it clears the selection an earlier answer recorded', async () => {
    noteStageOwnership(STAGE, true, { ...AUTHORING, lectureBoardRuntime: 'expandable' });
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
    await noteLearnerChanged(STAGE, answering());
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    // What the answer always recorded is recorded as before.
    expect(getStageAccessSignal(STAGE)).toEqual(AUTHORING);
  });

  it('a value that is not the exact string records no selection', async () => {
    for (const value of ['EXPANDABLE', 'expandable ', true, 1]) {
      await noteLearnerChanged(STAGE, answering({ lectureBoardRuntime: value }));
      expect(lectureBoardRuntimeFor(STAGE), String(value)).toBe('legacy');
    }
  });

  it('an answer dropped as stale (the learner changed in flight) records no selection', async () => {
    const answer = vi.fn(async () => {
      signIn(KEY_B); // the browser's learner changes while the question is in flight
      return Response.json({
        isOwner: false,
        learnerDelivery: false,
        lectureBoardRuntime: 'expandable',
      });
    });
    await noteLearnerChanged(STAGE, answer as never);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });

  it('a learner delivery is never selected by stage-meta, whatever its answer carries', async () => {
    await noteLearnerChanged(
      STAGE,
      answering({ learnerDelivery: true, learnerKey: KEY_A, lectureBoardRuntime: 'expandable' }),
    );
    // The key is recorded as always; the selection is not taken for a learner session.
    expect(stageLearnerKey(STAGE)).toBe(KEY_A);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });
});
