// @vitest-environment jsdom

/**
 * GTP fix-plan V1.1 B-review Major 2 (lead ruling): two tabs, the SAME learner, two lessons.
 * The readable learner cookie (the browser's partition) follows the latest redeem, so tab B
 * opening lesson 2 changes tab A's partition while tab A's Stage key is unchanged.
 * - A reply is dropped only when the Stage's OWN key changes.
 * - A partition-only change: the reply is shown but not persisted (the storage layer skips a
 *   write for a partition that is no longer current).
 * - A partition is purged only on a real learner change (a different learner reference from
 *   stage-meta), never on another Stage's redeem; a sign-out still purges every learner.
 * Backend calls are stubbed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/utils/model-config', () => ({
  getCurrentModelConfig: () => ({ modelString: 'test:model', apiKey: 'test-key' }),
}));

import { remoteLearnerQuizResults } from '@/components/scene-renderers/quiz-view';
import {
  bindLearner,
  isLearnerBindingCurrent,
  purgeOtherLearnerPartitions,
} from '@/lib/classroom/learner-binding';
import { fetchStageMeta } from '@/lib/classroom/stage-meta-client';
import {
  noteStageOwnership,
  resetStageOwnershipSignals,
} from '@/lib/classroom/stage-ownership-signal';
import { activityStorageKey, openActivityPartition } from '@/lib/interaction/activity-storage';
import { resetLearnerStageGradingForTests } from '@/lib/playback/attempt-hold';
import { useStageStore } from '@/lib/store/stage';
import type { QuizQuestion } from '@/lib/types/stage';

const STAGE_A = 'stage-a';
const KEY_A = 'tp:lesson-a';
const KEY_B = 'tp:lesson-b';
const KEY_C = 'tp:other-learner';
const REF_1 = 'lr:student-1';
const REF_2 = 'lr:student-2';

function signIn(key: string | null) {
  document.cookie = key
    ? `teaching_package_learner_key=${encodeURIComponent(key)}; path=/`
    : 'teaching_package_learner_key=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
}

beforeEach(() => {
  localStorage.clear();
  resetStageOwnershipSignals();
  resetLearnerStageGradingForTests();
  signIn(KEY_A);
  noteStageOwnership(STAGE_A, true, {
    isOwner: false,
    learnerDelivery: true,
    learnerKey: KEY_A,
  });
});
afterEach(() => {
  signIn(null);
  useStageStore.setState({ stage: null as never, scenes: [] });
});

describe('B-review M2: stage-meta carries the learner reference', () => {
  it('parsed only for a learner delivery', async () => {
    const answer = (body: unknown) => vi.fn(async () => Response.json(body)) as never;
    const learner = await fetchStageMeta(
      STAGE_A,
      answer({ isOwner: false, learnerDelivery: true, learnerKey: KEY_A, learnerRef: REF_1 }),
    );
    expect(learner).toMatchObject({ outcome: 'found', meta: { learnerRef: REF_1 } });
    const editor = await fetchStageMeta(
      STAGE_A,
      answer({ isOwner: true, learnerDelivery: false, learnerRef: REF_1 }),
    );
    expect(editor).toMatchObject({ outcome: 'found', meta: { learnerRef: null } });
  });
});

describe('B-review M2: a partition-only change keeps the reply', () => {
  it('the binding stays current while only the partition changed; a Stage key change drops it', () => {
    const binding = bindLearner(STAGE_A, KEY_A);
    signIn(KEY_B);
    expect(isLearnerBindingCurrent(binding)).toBe(true);
    noteStageOwnership(STAGE_A, true, {
      isOwner: false,
      learnerDelivery: true,
      learnerKey: KEY_C,
    });
    expect(isLearnerBindingCurrent(binding)).toBe(false);
  });

  it('a quiz reply that lands after another lesson’s redeem is shown (not stuck)', async () => {
    const QUESTIONS: QuizQuestion[] = [
      { id: 'q1', type: 'single', question: '2 + 2?', options: [{ label: '4', value: 'A' }] },
    ];
    useStageStore.setState({
      stage: { id: STAGE_A } as never,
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
    const onRecord = vi.fn();
    const graded = vi.fn(async () => {
      signIn(KEY_B); // tab B opens lesson 2 for the same learner
      return Response.json({
        recorded: true,
        results: [{ questionId: 'q1', status: 'correct', earned: 1 }],
      });
    });
    const results = await remoteLearnerQuizResults(
      {
        stageId: STAGE_A,
        sceneId: 'scene-quiz',
        questions: QUESTIONS,
        answers: { q1: ['A'] },
        attemptId: 'attempt-1',
        learnerKey: KEY_A,
        onRecord,
      },
      graded as never,
    );
    expect(onRecord).toHaveBeenCalledWith(expect.objectContaining({ recorded: true }));
    expect(results?.[0]?.status).toBe('correct');
  });
});

describe('B-review M2: purge only on a real learner change', () => {
  const seed = (key: string) => localStorage.setItem(activityStorageKey(key, 's', 'sc', 'a'), '{}');
  const kept = (key: string) =>
    localStorage.getItem(activityStorageKey(key, 's', 'sc', 'a')) !== null;
  const draft = (key: string) => `quizRecovery.v2:${encodeURIComponent(key)}:draft:q`;

  it('the same learner’s other lesson is kept; another learner’s partition is purged', () => {
    purgeOtherLearnerPartitions({ learnerKey: KEY_A, learnerRef: REF_1 });
    seed(KEY_A);
    localStorage.setItem(draft(KEY_A), '{}');
    // Tab B redeems lesson 2 for the same student.
    signIn(KEY_B);
    purgeOtherLearnerPartitions({ learnerKey: KEY_B, learnerRef: REF_1 });
    openActivityPartition();
    expect(kept(KEY_A)).toBe(true);
    expect(localStorage.getItem(draft(KEY_A))).not.toBeNull();
    // Another student signs in on this browser.
    signIn(KEY_C);
    purgeOtherLearnerPartitions({ learnerKey: KEY_C, learnerRef: REF_2 });
    expect(kept(KEY_A)).toBe(false);
    expect(localStorage.getItem(draft(KEY_A))).toBeNull();
  });

  it('an unknown current learner keeps a recorded partition (no guess); a sign-out purges all', () => {
    purgeOtherLearnerPartitions({ learnerKey: KEY_A, learnerRef: REF_1 });
    seed(KEY_A);
    seed(KEY_C); // never recorded for a learner: today's purge (GT-04)
    signIn(KEY_B); // tab B's stage-meta has not landed yet
    openActivityPartition();
    expect(kept(KEY_A)).toBe(true);
    expect(kept(KEY_C)).toBe(false);
    signIn(null);
    purgeOtherLearnerPartitions();
    expect(kept(KEY_A)).toBe(false);
  });
});
