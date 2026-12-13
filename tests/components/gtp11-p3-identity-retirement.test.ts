// @vitest-environment jsdom
/**
 * GTP V1.1 P3 (GT-04): a mounted view belongs to the learner it was mounted under, until that
 * learner is gone.
 *
 * The audit's residual: the sign-out watcher purged storage but never retired the MOUNTED
 * view — a reply that landed after a sign-out or another learner's sign-in still passed
 * `isLearnerBindingCurrent` (it compared only the Stage key stage-meta had reported at load),
 * so one late verdict of the old account could settle on screen, and other tabs were told
 * nothing.
 *
 * - The binding carries the identity EPOCH of its mount. A sign-out, or another learner's
 *   sign-in this page can recognise, retires the epoch: every mounted binding stops being
 *   current at once, so a late reply is dropped before anything re-keys the panels.
 * - The Stage's learner key is reset at once on a sign-out (the panels re-mount); an uncertain
 *   change asks stage-meta, whose answer re-keys or retires.
 * - Other tabs are told (a storage signal they already listen to) and re-check their own
 *   cookie; a quiet cookie change is still noticed by a slow periodic check.
 * - B-review Major 2 is kept: the SAME learner's other lesson (another partition, same
 *   learner reference) retires nothing.
 * - Historical unscoped state is never adopted (re-checked beside the new behaviour).
 *
 * P3 follow-up (the audit's residual): the epoch is advanced by the WATCHER — on focus,
 * visibility, another tab's notice or a 4 s poll — so a cookie cleared or changed in the
 * meantime left the earlier learner's binding "current", and a reply landing in that window
 * settled on screen. Now the cookie itself decides at reply time (`isLearnerBindingCurrent`):
 * a sign-out, or another RECORDED learner's sign-in, drops the reply before any event. The
 * same learner's other lesson keeps it, and so does a partition this browser has not recorded
 * yet — B-review Major 2: a reply is dropped only when the Stage's own key changes, never on a
 * guess. And a stage-meta answer sent under an earlier learner is never applied: it would
 * re-key the page to a learner who left.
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
  learnerIdentityEpoch,
  noteLearnerChanged,
  purgeOtherLearnerPartitions,
  retireLearnerIdentity,
  watchLearnerIdentity,
} from '@/lib/classroom/learner-binding';
import {
  noteStageOwnership,
  resetStageOwnershipSignals,
  stageLearnerKey,
} from '@/lib/classroom/stage-ownership-signal';
import {
  activityStorageKey,
  openActivityPartition,
  savePendingOutcome,
} from '@/lib/interaction/activity-storage';
import { resetLearnerStageGradingForTests } from '@/lib/playback/attempt-hold';
import { useStageStore } from '@/lib/store/stage';
import type { QuizQuestion } from '@/lib/types/stage';

const STAGE = 'stage-p3';
const KEY_A = 'tp:learner-a';
const KEY_B = 'tp:learner-b';
const KEY_A2 = 'tp:learner-a-lesson-2';
const REF_1 = 'lr:student-1';
const REF_2 = 'lr:student-2';
/** The storage key a tab writes when it notices its learner changed (other tabs listen). */
const IDENTITY_SIGNAL = 'kafuo.learner.identity.v1';

function signIn(key: string | null) {
  document.cookie = key
    ? `teaching_package_learner_key=${encodeURIComponent(key)}; path=/`
    : 'teaching_package_learner_key=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
}

/** Records who each partition belongs to, as classroom loads do (stage-meta's learnerRef). */
function registry(entries: Array<[string, string]>) {
  for (const [partition, ref] of entries) {
    purgeOtherLearnerPartitions({ learnerKey: partition, learnerRef: ref });
  }
}

const metaAnswer = (learnerKey: string | null) =>
  vi.fn(async () =>
    learnerKey === null
      ? Response.json({ error: 'not_found' }, { status: 404 })
      : Response.json({ isOwner: false, learnerDelivery: true, learnerKey }),
  ) as unknown as typeof fetch & ReturnType<typeof vi.fn>;

beforeEach(() => {
  localStorage.clear();
  resetStageOwnershipSignals();
  resetLearnerStageGradingForTests();
  signIn(KEY_A);
  noteStageOwnership(STAGE, true, { isOwner: false, learnerDelivery: true, learnerKey: KEY_A });
  registry([
    [KEY_A, REF_1],
    [KEY_A2, REF_1],
    [KEY_B, REF_2],
  ]);
});
afterEach(() => {
  vi.useRealTimers();
  signIn(null);
  useStageStore.setState({ stage: null as never, scenes: [] });
});

describe('GT-04: the binding carries the identity epoch of its mount', () => {
  it('is current until the identity is retired; a later binding is current again', () => {
    const before = learnerIdentityEpoch();
    const binding = bindLearner(STAGE, KEY_A);
    expect(binding.epoch).toBe(before);
    expect(isLearnerBindingCurrent(binding)).toBe(true);
    retireLearnerIdentity();
    expect(learnerIdentityEpoch()).toBe(before + 1);
    expect(isLearnerBindingCurrent(binding)).toBe(false);
    expect(isLearnerPartitionCurrent(binding)).toBe(false);
    // A fresh mount binds to what the Stage holds NOW (nothing, until stage-meta answers):
    // it is current, while a mount that re-asserts the retired learner's key is not.
    const fresh = bindLearner(STAGE, stageLearnerKey(STAGE));
    expect(isLearnerBindingCurrent(fresh)).toBe(true);
    expect(isLearnerBindingCurrent(bindLearner(STAGE, KEY_A))).toBe(false);
  });

  it('retiring resets the Stage’s learner key at once (the panels re-mount)', () => {
    expect(stageLearnerKey(STAGE)).toBe(KEY_A);
    retireLearnerIdentity();
    expect(stageLearnerKey(STAGE)).toBeNull();
  });
});

describe('GT-04: a sign-out retires the mounted learner at once', () => {
  it('the watcher: the old binding is dropped, the key is reset, stage-meta is re-asked, partitions purged', async () => {
    const fetchImpl = metaAnswer(null);
    vi.stubGlobal('fetch', fetchImpl);
    const binding = bindLearner(STAGE, KEY_A);
    localStorage.setItem(activityStorageKey(KEY_A, STAGE, 's', 'a'), '{}');
    savePendingOutcome(KEY_A, {
      submissionKey: 'act:a:1:x',
      stageId: STAGE,
      sceneId: 's',
      activityId: 'a',
      outcome: 'skipped',
      sync: 'pending',
    });
    const stop = watchLearnerIdentity();
    signIn(null);
    document.dispatchEvent(new Event('visibilitychange'));
    // At once, before any request answers.
    expect(isLearnerBindingCurrent(binding)).toBe(false);
    expect(stageLearnerKey(STAGE)).toBeNull();
    expect(localStorage.getItem(activityStorageKey(KEY_A, STAGE, 's', 'a'))).toBeNull();
    // Other tabs are told.
    expect(localStorage.getItem(IDENTITY_SIGNAL)).not.toBeNull();
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    expect(String(fetchImpl.mock.calls[0]![0])).toContain(`/api/stage-meta/${STAGE}`);
    stop();
  });

  it('a quiz reply that lands after the sign-out is dropped, with no stage-meta refresh', async () => {
    const QUESTIONS: QuizQuestion[] = [
      { id: 'q1', type: 'single', question: '2 + 2?', options: [{ label: '4', value: 'A' }] },
    ];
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
    const stop = watchLearnerIdentity();
    vi.stubGlobal('fetch', metaAnswer(null));
    const onRecord = vi.fn();
    const graded = vi.fn(async () => {
      // Signed out while the post was in flight; the page notices before the reply lands.
      signIn(null);
      document.dispatchEvent(new Event('visibilitychange'));
      return Response.json({
        recorded: true,
        results: [{ questionId: 'q1', status: 'correct', earned: 1 }],
      });
    });
    const results = await remoteLearnerQuizResults(
      {
        stageId: STAGE,
        sceneId: 'scene-quiz',
        questions: QUESTIONS,
        answers: { q1: ['A'] },
        attemptId: 'attempt-1',
        learnerKey: KEY_A,
        onRecord,
      },
      graded as never,
    );
    expect(onRecord).not.toHaveBeenCalled();
    expect(results?.every((result) => result.status === 'unavailable')).toBe(true);
    stop();
  });
});

describe('GT-04: another learner’s sign-in retires; the same learner’s other lesson does not', () => {
  it('a partition of another known learner retires the epoch at once', () => {
    vi.stubGlobal('fetch', metaAnswer(KEY_B));
    const binding = bindLearner(STAGE, KEY_A);
    localStorage.setItem(activityStorageKey(KEY_A, STAGE, 's', 'a'), '{}');
    const stop = watchLearnerIdentity();
    signIn(KEY_B);
    window.dispatchEvent(new Event('focus'));
    expect(isLearnerBindingCurrent(binding)).toBe(false);
    expect(localStorage.getItem(activityStorageKey(KEY_A, STAGE, 's', 'a'))).toBeNull();
    stop();
  });

  it('an unknown new partition asks stage-meta first: a new key retires', async () => {
    vi.stubGlobal('fetch', metaAnswer(KEY_B));
    const binding = bindLearner(STAGE, KEY_A);
    const stop = watchLearnerIdentity();
    signIn('tp:never-seen-before');
    window.dispatchEvent(new Event('focus'));
    // Unknown learner: nothing is retired on a guess.
    expect(isLearnerBindingCurrent(binding)).toBe(true);
    await vi.waitFor(() => expect(stageLearnerKey(STAGE)).toBe(KEY_B));
    expect(isLearnerBindingCurrent(binding)).toBe(false);
    stop();
  });

  it('an unknown new partition that stage-meta reports as the same learner keeps the binding', async () => {
    const fetchImpl = metaAnswer(KEY_A);
    vi.stubGlobal('fetch', fetchImpl);
    const binding = bindLearner(STAGE, KEY_A);
    const stop = watchLearnerIdentity();
    signIn('tp:never-seen-before');
    window.dispatchEvent(new Event('focus'));
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalled());
    expect(stageLearnerKey(STAGE)).toBe(KEY_A);
    expect(isLearnerBindingCurrent(binding)).toBe(true);
    expect(isLearnerPartitionCurrent(binding)).toBe(false);
    stop();
  });

  it('B-review Major 2 kept: the same learner’s other lesson retires nothing', () => {
    const fetchImpl = metaAnswer(KEY_A);
    vi.stubGlobal('fetch', fetchImpl);
    const binding = bindLearner(STAGE, KEY_A);
    localStorage.setItem(activityStorageKey(KEY_A, STAGE, 's', 'a'), '{}');
    const stop = watchLearnerIdentity();
    signIn(KEY_A2);
    window.dispatchEvent(new Event('focus'));
    expect(isLearnerBindingCurrent(binding)).toBe(true);
    expect(isLearnerPartitionCurrent(binding)).toBe(false);
    expect(localStorage.getItem(activityStorageKey(KEY_A, STAGE, 's', 'a'))).toBe('{}');
    stop();
  });

  it('a sign-in on a signed-out page retires nothing and writes no signal', () => {
    signIn(null);
    localStorage.setItem('kafuo.activity.v2:local:state:x', '{}');
    const stop = watchLearnerIdentity();
    signIn(KEY_B);
    window.dispatchEvent(new Event('focus'));
    expect(localStorage.getItem('kafuo.activity.v2:local:state:x')).toBe('{}');
    expect(localStorage.getItem(IDENTITY_SIGNAL)).toBeNull();
    stop();
  });
});

describe('GT-04: across browser tabs', () => {
  it('another tab’s notice makes this tab re-check its own cookie and retire', () => {
    const binding = bindLearner(STAGE, KEY_A);
    vi.stubGlobal('fetch', metaAnswer(null));
    const stop = watchLearnerIdentity();
    // The cookie changed while this tab was in the background: no focus, no visibility event.
    signIn(null);
    // P3 follow-up: a reply landing NOW is already dropped (the guard reads the cookie); the
    // page itself has not re-keyed yet — that is what the other tab's notice does below.
    expect(isLearnerBindingCurrent(binding)).toBe(false);
    expect(stageLearnerKey(STAGE)).toBe(KEY_A);
    localStorage.setItem(IDENTITY_SIGNAL, JSON.stringify({ n: Date.now() }));
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: IDENTITY_SIGNAL,
        newValue: localStorage.getItem(IDENTITY_SIGNAL),
      }),
    );
    expect(isLearnerBindingCurrent(binding)).toBe(false);
    expect(stageLearnerKey(STAGE)).toBeNull();
    stop();
  });

  it('a storage event for another key is ignored', () => {
    const binding = bindLearner(STAGE, KEY_A);
    const stop = watchLearnerIdentity();
    window.dispatchEvent(new StorageEvent('storage', { key: 'something.else', newValue: '1' }));
    expect(isLearnerBindingCurrent(binding)).toBe(true);
    stop();
  });

  it('a quiet cookie change is still noticed by the slow periodic check', () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', metaAnswer(null));
    const binding = bindLearner(STAGE, KEY_A);
    const stop = watchLearnerIdentity();
    signIn(null);
    // P3 follow-up: the reply-time guard drops a reply at once; the PAGE is still re-keyed by
    // the periodic check (the watcher's job is unchanged).
    expect(isLearnerBindingCurrent(binding)).toBe(false);
    expect(stageLearnerKey(STAGE)).toBe(KEY_A);
    vi.advanceTimersByTime(5_000);
    expect(isLearnerBindingCurrent(binding)).toBe(false);
    expect(stageLearnerKey(STAGE)).toBeNull();
    stop();
  });

  it('an unrelated storage event never re-keys a Stage that is not a learner delivery', async () => {
    resetStageOwnershipSignals();
    noteStageOwnership('stage-owner', true, { isOwner: true });
    const fetchImpl = metaAnswer(null);
    vi.stubGlobal('fetch', fetchImpl);
    const stop = watchLearnerIdentity();
    signIn(null);
    window.dispatchEvent(new Event('focus'));
    expect(stageLearnerKey('stage-owner')).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(noteLearnerChanged).toBeTypeOf('function');
    stop();
  });
});

describe('GT-04: historical unscoped state is never adopted (kept)', () => {
  it('opening a learner partition deletes the unscoped legacy entries', () => {
    localStorage.setItem('kafuo.activity.v1:stage-p3:s:a', '{}');
    localStorage.setItem('quizAnswers:q', JSON.stringify({ q1: 'A' }));
    expect(openActivityPartition()).toBe(KEY_A);
    expect(localStorage.getItem('kafuo.activity.v1:stage-p3:s:a')).toBeNull();
  });
});

describe('GT-04 (follow-up): the cookie decides before the watcher can', () => {
  // No watcher runs here: the cookie changes and a reply lands, with no event in between.
  const UNSEEN = 'tp:never-seen-before';
  const epochNow = learnerIdentityEpoch;
  /** A reply for `binding`, settled through the guard: how many times it settled. */
  const replyLanding = (binding: ReturnType<typeof bindLearner>) => {
    let settled = 0;
    if (isLearnerBindingCurrent(binding)) settled += 1;
    return settled;
  };

  it('a sign-out ends the binding at once — for display and for persistence', () => {
    const fetchImpl = vi.fn();
    vi.stubGlobal('fetch', fetchImpl);
    const binding = bindLearner(STAGE, KEY_A);
    const epoch = epochNow();
    expect(isLearnerBindingCurrent(binding)).toBe(true);
    signIn(null);
    // The reply is dropped, and no question is asked: the cookie says it.
    expect(replyLanding(binding)).toBe(0);
    expect(isLearnerPartitionCurrent(binding)).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
    // The guard is a question, not the watcher: nothing of the page has changed yet.
    expect(epochNow()).toBe(epoch);
    expect(stageLearnerKey(STAGE)).toBe(KEY_A);
  });

  it('another recorded learner’s sign-in ends it at once', () => {
    const fetchImpl = vi.fn();
    vi.stubGlobal('fetch', fetchImpl);
    const binding = bindLearner(STAGE, KEY_A);
    signIn(KEY_B);
    expect(replyLanding(binding)).toBe(0);
    expect(isLearnerPartitionCurrent(binding)).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(stageLearnerKey(STAGE)).toBe(KEY_A);
  });

  it('the same learner’s other lesson keeps it (B-review Major 2) — still never persisted', () => {
    const binding = bindLearner(STAGE, KEY_A);
    signIn(KEY_A2);
    expect(replyLanding(binding)).toBe(1);
    expect(isLearnerPartitionCurrent(binding)).toBe(false);
  });

  it('an unrecorded partition is no guess: the binding stands, and nothing is asked', () => {
    const fetchImpl = vi.fn();
    vi.stubGlobal('fetch', fetchImpl);
    const binding = bindLearner(STAGE, KEY_A);
    signIn(UNSEEN);
    // B-review Major 2: dropped only when the Stage's own key changes (stage-meta's answer).
    expect(replyLanding(binding)).toBe(1);
    expect(isLearnerPartitionCurrent(binding)).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('GT-04 (follow-up): a stale stage-meta answer never restores an earlier binding', () => {
  /** Held stage-meta requests, oldest first. */
  function held() {
    const answers: Array<(response: Response) => void> = [];
    const fetchImpl = vi.fn(
      () => new Promise<Response>((resolve) => answers.push(resolve)),
    ) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
    vi.stubGlobal('fetch', fetchImpl);
    const metaOf = (learnerKey: string | null) =>
      learnerKey === null
        ? Response.json({ error: 'not_found' }, { status: 404 })
        : Response.json({
            isOwner: false,
            learnerDelivery: true,
            learnerKey,
            learnerRef: learnerKey === KEY_B ? REF_2 : REF_1,
          });
    return {
      fetchImpl,
      /** The request `index` answers, as the server computed it when it was sent. */
      settle: (index: number, learnerKey: string | null) => answers[index]!(metaOf(learnerKey)),
    };
  }

  it('control — an answer under an unchanged cookie is applied as before', async () => {
    const request = held();
    const asked = noteLearnerChanged(STAGE);
    expect(request.fetchImpl).toHaveBeenCalledTimes(1);
    request.settle(0, KEY_A);
    await asked;
    expect(stageLearnerKey(STAGE)).toBe(KEY_A);
  });

  it('an answer sent under the earlier learner is not applied after a sign-out', async () => {
    const request = held();
    const asked = noteLearnerChanged(STAGE);
    // Signed out meanwhile; the watcher retired the page and asks again.
    signIn(null);
    retireLearnerIdentity();
    expect(stageLearnerKey(STAGE)).toBeNull();
    request.settle(0, KEY_A);
    await asked;
    // It described a learner who left: re-keying the Stage to them would restore their binding.
    expect(stageLearnerKey(STAGE)).toBeNull();
  });

  it('…nor after an account switch — and the new learner’s question is really asked', async () => {
    const request = held();
    const stale = noteLearnerChanged(STAGE);
    signIn(KEY_B);
    retireLearnerIdentity();
    const fresh = noteLearnerChanged(STAGE);
    // A request is in flight for the earlier learner: the new one is not joined onto it.
    expect(request.fetchImpl).toHaveBeenCalledTimes(2);
    request.settle(1, KEY_B);
    await fresh;
    expect(stageLearnerKey(STAGE)).toBe(KEY_B);
    // The stale answer lands last.
    request.settle(0, KEY_A);
    await stale;
    expect(stageLearnerKey(STAGE)).toBe(KEY_B);
  });

  it('a question left in flight by a later one does not cancel it', async () => {
    const request = held();
    const stale = noteLearnerChanged(STAGE);
    signIn(KEY_B);
    retireLearnerIdentity();
    const fresh = noteLearnerChanged(STAGE);
    // The stale one settles first…
    request.settle(0, KEY_A);
    await stale;
    expect(stageLearnerKey(STAGE)).toBeNull();
    // …and must not clear the newer request from the "one at a time" bookkeeping.
    const again = noteLearnerChanged(STAGE);
    expect(request.fetchImpl).toHaveBeenCalledTimes(2);
    request.settle(1, KEY_B);
    await Promise.all([fresh, again]);
    expect(stageLearnerKey(STAGE)).toBe(KEY_B);
  });
});
