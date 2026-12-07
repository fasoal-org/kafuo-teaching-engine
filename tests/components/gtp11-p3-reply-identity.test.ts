// @vitest-environment jsdom
/**
 * GTP V1.1 P3 follow-up (GT-04): a reply is validated against the browser's learner BEFORE it
 * settles.
 *
 * The audit's residual: the binding guard compared the identity EPOCH, which only the watcher
 * advances — on focus, visibility, another tab's notice or a 4 s poll. A learner cookie cleared
 * or changed in the meantime left the earlier learner's binding "current", so a reply that
 * landed in that window settled on screen: a quiz verdict, a retried grade, an activity verdict.
 *
 * Here NO watcher runs and NO event is fired: the cookie changes, the reply lands.
 * - a sign-out, and another recorded learner's sign-in → the reply settles nothing: not shown,
 *   not written, nothing removed, and the attempt is left exactly as it was (same-key recovery
 *   intact);
 * - the same learner's other lesson (B-review Major 2) → the reply is shown, as approved, and
 *   still never persisted into the other partition;
 * - a partition this browser has not recorded yet → kept as before, on no guess and with no
 *   question asked: a reply is dropped only when the Stage's own key changes (the ruling).
 * The page itself (its learner key, its epoch) is still the watcher's to change.
 *
 * Learners are synthetic: four partition names and two learner references.
 */
import { Fragment, act, createElement, type ReactElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/utils/model-config', () => ({
  getCurrentModelConfig: () => ({ modelString: 'test:model', apiKey: 'test-key' }),
}));
vi.mock('@/lib/hooks/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key, locale: 'ar-SA', setLocale: () => {} }),
}));
// The quiz review waits for the grading screen's exit animation (`AnimatePresence mode="wait"`),
// which jsdom never finishes: the phases are rendered in sequence, as a browser does once the
// animation is over. Without this the DOM stays on the grading screen whatever the state says.
const stillMotion = vi.hoisted(() => [
  'initial',
  'animate',
  'exit',
  'transition',
  'whileTap',
  'whileHover',
  'layout',
]);
function still(tag: string) {
  return function Still({
    children,
    ...props
  }: {
    children?: ReactNode;
  } & Record<string, unknown>) {
    return createElement(
      tag,
      Object.fromEntries(Object.entries(props).filter(([key]) => !stillMotion.includes(key))),
      children,
    );
  };
}
vi.mock('motion/react', () => ({
  AnimatePresence: ({ children }: { children?: ReactNode }) =>
    createElement(Fragment, null, children),
  motion: {
    div: still('div'),
    button: still('button'),
    circle: still('circle'),
  },
}));
// `phases` keeps what this page wrote to the shared runtime (`<attempt>:<phase>`).
const runtime = vi.hoisted(() => ({ queue: [] as unknown[], phases: [] as string[] }));
vi.mock('@/lib/quiz/runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/quiz/runtime')>()),
  loadQuizAttemptState: vi.fn(async () =>
    runtime.queue.length > 1 ? runtime.queue.shift() : runtime.queue[0],
  ),
  createQuizAttemptWriter: () => ({
    scheduleDraft: () => {},
    flushDraft: async () => {},
    cancelDraft: () => {},
    recordPhase: async (input: { attemptId: string; phase: string }) => {
      runtime.phases.push(`${input.attemptId}:${input.phase}`);
    },
  }),
}));

import type { ActivityAction } from '@openmaic/dsl';

import { ActivityPanel } from '@/components/scene-renderers/activity-panel';
import { QuizView, remoteLearnerQuizResults } from '@/components/scene-renderers/quiz-view';
import {
  noteStageOwnership,
  resetStageOwnershipSignals,
  stageLearnerKey,
} from '@/lib/classroom/stage-ownership-signal';
import {
  noteLearnerPartition,
  openActivityPartition,
  saveActivityState,
  saveAttemptLedger,
  savePendingOutcome,
  savePendingQuizGrade,
} from '@/lib/interaction/activity-storage';
import { reduceActivity, startActivity } from '@/lib/interaction/activity-runtime';
import {
  resetLearnerStageGradingForTests,
  type RemoteActivityGrade,
} from '@/lib/playback/attempt-hold';
import { useStageStore } from '@/lib/store/stage';
import type { QuizQuestion } from '@/lib/types/stage';

// ── synthetic learners ─────────────────────────────────────────────────────────────────────

const COOKIE = 'teaching_package_learner_key';
/** The learner this page is mounted under. */
const KEY_A = 'tp:learner-a';
/** The same learner's other lesson: another partition, the same learner reference. */
const KEY_A2 = 'tp:learner-a-lesson-2';
/** Another learner. */
const KEY_B = 'tp:learner-b';
/** A partition this browser has not recorded: whose learner stage-meta has not said yet. */
const UNSEEN = 'tp:never-seen-before';
const REF_A = 'lr:student-a';
const REF_B = 'lr:student-b';

function signIn(key: string | null): void {
  document.cookie = key
    ? `${COOKIE}=${encodeURIComponent(key)}; path=/`
    : `${COOKIE}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
}

/** The three changes of the browser's learner, with no watcher and no event. */
const changes = [
  { name: 'a sign-out', change: () => signIn(null), shown: false },
  { name: 'an account switch', change: () => signIn(KEY_B), shown: false },
  {
    name: 'the same learner’s other lesson (control)',
    change: () => signIn(KEY_A2),
    shown: true,
  },
] as const;

// ── rendering ─────────────────────────────────────────────────────────────────────────────

const roots: Root[] = [];
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

async function render(node: ReactElement): Promise<HTMLElement> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(node));
  await act(async () => {});
  await act(async () => {});
  return host;
}

/** One macrotask and an act flush: the settled reply's work is asynchronous all the way. */
const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
/** Flushes until `done` holds (bounded: a case that never gets there still ends). */
async function until(done: () => boolean): Promise<void> {
  for (let round = 0; !done() && round < 50; round += 1) await flush();
}
/** Lets a reply that must NOT settle prove it: several rounds, then the assertions. */
async function settleRounds(rounds = 6): Promise<void> {
  for (let round = 0; round < rounds; round += 1) await flush();
}
/** Everything the browser's storage holds (persistence at a glance). */
const storageSnapshot = () => JSON.stringify(Object.entries(window.localStorage).sort());

beforeEach(() => {
  window.localStorage.clear();
  runtime.phases.length = 0;
  resetStageOwnershipSignals();
  resetLearnerStageGradingForTests();
  signIn(KEY_A);
  // Which learner each partition belongs to, as the classrooms' loads recorded it.
  noteLearnerPartition(KEY_A, REF_A);
  noteLearnerPartition(KEY_A2, REF_A);
  noteLearnerPartition(KEY_B, REF_B);
});
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  signIn(null);
  useStageStore.setState({ stage: null as never, scenes: [] });
});

// ── the quiz ──────────────────────────────────────────────────────────────────────────────

const QUIZ_STAGE = 'stage-quiz-p3';
const quizFilter = { stageId: QUIZ_STAGE, sceneId: 'scene-quiz' };
const QUESTIONS: QuizQuestion[] = [
  { id: 'q1', type: 'single', question: '2 + 2?', options: [{ label: '4', value: 'A' }] },
];
const ATTEMPT = 'reply-identity-attempt';
/** The attempt is persisted as submitted: on mount the view posts its grade. */
const submitted = () => ({
  attemptId: ATTEMPT,
  state: {
    sessionId: ATTEMPT,
    status: 'active',
    phase: 'submitted',
    answers: { q1: ['A'] },
    results: [],
  },
});
/** The attempt is reviewed, its grade still unconfirmed: on mount the view retries it. */
const reviewed = () => ({
  attemptId: ATTEMPT,
  state: {
    sessionId: ATTEMPT,
    status: 'completed',
    phase: 'reviewed',
    answers: { q1: ['A'] },
    results: [],
  },
});
const recordedGrade = {
  results: [{ questionId: 'q1', status: 'correct', earned: 1, possible: 1 }],
  earned: 1,
  possible: 1,
  recorded: true,
  recordState: 'recorded',
  retryable: false,
};
const readRecorded = () => ({
  recordState: 'recorded',
  superseded: false,
  currentSubmissionKey: null,
  grade: recordedGrade,
  outcome: null,
});
/** The page as stage-meta reported it when this view was mounted. */
const quizStage = () => {
  noteStageOwnership(QUIZ_STAGE, true, {
    isOwner: false,
    learnerDelivery: true,
    learnerKey: KEY_A,
  });
  useStageStore.setState({
    stage: { id: QUIZ_STAGE } as never,
    scenes: [{ id: 's', type: 'slide', actions: [{ id: 'p', type: 'pause' }] }] as never,
  });
};
/**
 * The attempt's grade entry is still in the earlier partition's outbox — read from the
 * storage itself: the outbox reader answers nothing for a partition the browser no longer
 * holds, which is a guard of its own.
 */
const entryStillPending = () =>
  Object.keys(window.localStorage).some(
    (key) => key.includes(':quizgrade:') && key.includes(encodeURIComponent(ATTEMPT)),
  );
const notSaved = (host: HTMLElement) =>
  host.querySelector('[data-testid="quiz-learner-not-saved"]');
const verdictOnScreen = (host: HTMLElement) => (host.textContent ?? '').includes('1 quiz.correct');
const gradingScreen = (host: HTMLElement) => (host.textContent ?? '').includes('quiz.aiGrading');
const postsOf = (fetchImpl: ReturnType<typeof vi.fn>) =>
  fetchImpl.mock.calls.filter((call) => String(call[0]).endsWith('learner-quiz-grades')).length;
/**
 * The quiz's network: the grade post waits until `reply` answers it; the keyed read answers a
 * recorded grade. Nothing else is ever requested (no stage-meta question at reply time).
 */
function quizNetwork() {
  let finish!: (value: Response) => void;
  const fetchImpl = vi.fn(async (url: string) => {
    if (url.endsWith('learner-submission-reads')) return Response.json(readRecorded());
    return new Promise<Response>((resolve) => {
      finish = resolve;
    });
  });
  const requests = () => fetchImpl.mock.calls.map((call) => String(call[0]).split('/').pop());
  return { fetchImpl, requests, reply: (value: Response) => finish(value) };
}

async function mountQuiz(network: ReturnType<typeof quizNetwork>): Promise<HTMLElement> {
  quizStage();
  vi.stubGlobal('fetch', network.fetchImpl as unknown as typeof fetch);
  return render(
    createElement(QuizView, {
      questions: QUESTIONS,
      sceneId: quizFilter.sceneId,
      stageId: QUIZ_STAGE,
    }),
  );
}

describe('GT-04 (follow-up): a quiz reply is validated against the browser’s learner first', () => {
  describe('the function the view calls', () => {
    for (const { name, change, shown } of changes) {
      it(`${name}: ${shown ? 'settled as before' : 'the reply names no record and shows nothing'}`, async () => {
        quizStage();
        let answer!: (response: Response) => void;
        const fetchImpl = vi.fn(() => new Promise<Response>((resolve) => (answer = resolve)));
        const onRecord = vi.fn();
        const posting = remoteLearnerQuizResults(
          {
            stageId: QUIZ_STAGE,
            sceneId: quizFilter.sceneId,
            questions: QUESTIONS,
            answers: { q1: ['A'] },
            attemptId: ATTEMPT,
            learnerKey: KEY_A,
            onRecord,
          },
          fetchImpl as unknown as typeof fetch,
        );
        // The browser's learner changed while the grade was in flight; then the reply lands.
        change();
        const before = storageSnapshot();
        answer(Response.json(recordedGrade));
        const results = await posting;
        if (shown) {
          expect(onRecord).toHaveBeenCalledTimes(1);
          expect(results?.map((result) => result.status)).toEqual(['correct']);
        } else {
          expect(onRecord).not.toHaveBeenCalled();
          expect(results?.every((result) => result.status === 'unavailable')).toBe(true);
        }
        // Persistence was never the leak (every write is gated on the current partition); it
        // stays that way, and the attempt is left as it was: retried under the same key.
        expect(storageSnapshot()).toBe(before);
        expect(entryStillPending()).toBe(true);
      });
    }
  });

  describe('a first grade in flight', () => {
    for (const { name, change, shown } of changes) {
      it(`${name}: ${shown ? 'the verdict is shown' : 'the verdict never reaches the screen'}`, async () => {
        const network = quizNetwork();
        runtime.queue = [submitted()];
        const host = await mountQuiz(network);
        expect(postsOf(network.fetchImpl)).toBe(1);
        expect(gradingScreen(host)).toBe(true);
        // The browser's learner changed while the grade was in flight; then the reply lands.
        change();
        const before = storageSnapshot();
        await act(async () => network.reply(Response.json(recordedGrade)));
        await until(() => !gradingScreen(host));
        expect(verdictOnScreen(host)).toBe(shown);
        // Nothing was written: no record of the reply, and the attempt exactly as it was.
        expect(storageSnapshot()).toBe(before);
        expect(Object.keys(window.localStorage).some((key) => key.includes(':quizterminal:'))).toBe(
          false,
        );
        expect(entryStillPending()).toBe(true);
        // …nor a review for it in the runtime (dropped), or exactly its own review (kept).
        if (shown) expect(runtime.phases).toEqual([`${ATTEMPT}:reviewed`]);
        else expect(runtime.phases).toEqual([]);
        // The page itself has not changed: re-keying it is the watcher's job, not the guard's.
        expect(stageLearnerKey(QUIZ_STAGE)).toBe(KEY_A);
      });
    }
  });

  describe('a retried grade in flight (a reload after an unconfirmed one)', () => {
    for (const { name, change, shown } of changes) {
      it(`${name}: ${shown ? 'the verdict is shown' : 'the verdict never reaches the screen'}`, async () => {
        const partition = openActivityPartition();
        savePendingQuizGrade(partition, {
          submissionKey: ATTEMPT,
          ...quizFilter,
          answers: { q1: ['A'] },
          learnerKey: KEY_A,
          recordState: 'uncertain',
        });
        const network = quizNetwork();
        runtime.queue = [reviewed()];
        const host = await mountQuiz(network);
        expect(postsOf(network.fetchImpl)).toBe(1);
        expect(notSaved(host)?.getAttribute('data-record-state')).toBe('uncertain');
        change();
        const before = storageSnapshot();
        await act(async () => network.reply(Response.json(recordedGrade)));
        await settleRounds();
        expect(verdictOnScreen(host)).toBe(shown);
        expect(storageSnapshot()).toBe(before);
        // Dropped: the review still says "not saved yet" and is retried under the same key.
        if (!shown) {
          expect(notSaved(host)?.getAttribute('data-record-state')).toBe('uncertain');
          expect(entryStillPending()).toBe(true);
        }
        expect(stageLearnerKey(QUIZ_STAGE)).toBe(KEY_A);
      });
    }
  });

  it('a partition this browser has not recorded yet keeps the reply, with nothing asked (B-review Major 2)', async () => {
    const network = quizNetwork();
    runtime.queue = [submitted()];
    const host = await mountQuiz(network);
    expect(network.requests()).toEqual(['learner-quiz-grades']);
    signIn(UNSEEN);
    const before = storageSnapshot();
    await act(async () => network.reply(Response.json(recordedGrade)));
    await until(() => !gradingScreen(host));
    // The ruling: a reply is dropped only when the Stage's own key changes, never on a guess.
    expect(verdictOnScreen(host)).toBe(true);
    expect(network.requests()).toEqual(['learner-quiz-grades']);
    // …and still nothing persisted into the other partition.
    expect(storageSnapshot()).toBe(before);
    expect(stageLearnerKey(QUIZ_STAGE)).toBe(KEY_A);
  });
});

// ── the activity ──────────────────────────────────────────────────────────────────────────

const ACTIVITY_STAGE = 'stage-activity-p3';
const where = { stageId: ACTIVITY_STAGE, sceneId: 'scene-1', activityId: 'act-1' };
const action: ActivityAction = {
  id: 'act-1',
  type: 'activity',
  pattern: 'understanding_check',
  prompt: 'كم ناتج ٢ + ٣؟',
  inputType: 'numeric',
  evaluation: 'deterministic',
};
const KEY_1 = 'act:act-1:1:aaa';
const grade = (overrides: Partial<RemoteActivityGrade> = {}): RemoteActivityGrade => ({
  status: 'correct',
  code: null,
  explanation: null,
  feedback: null,
  recorded: true,
  retryable: false,
  recordState: 'recorded',
  provenance: null,
  ...overrides,
});
const panelOf = (host: HTMLElement) => host.querySelector('[data-testid="dg5-activity-panel"]')!;

describe('GT-04 (follow-up): an activity reply is validated against the browser’s learner first', () => {
  for (const { name, change, shown } of changes) {
    it(`${name}: ${shown ? 'the verdict is shown' : 'the verdict never reaches the screen'}`, async () => {
      noteStageOwnership(ACTIVITY_STAGE, true, {
        isOwner: false,
        learnerDelivery: true,
        learnerKey: KEY_A,
      });
      const partition = openActivityPartition();
      // The page was closed while this answer was submitting: it is restored pending and its
      // post is in flight from the mount on.
      const now = Date.now();
      saveAttemptLedger(partition, where.stageId, where.sceneId, where.activityId, {
        attempts: 1,
        currentKey: KEY_1,
        currentOutcome: 'answered',
        lastStatus: null,
        priorStatus: null,
      });
      const answering = reduceActivity(startActivity(action, now), { type: 'edit', draft: '5' });
      saveActivityState(
        partition,
        where.stageId,
        where.sceneId,
        reduceActivity(answering, { type: 'submit', now }),
        now,
      );
      savePendingOutcome(partition, {
        submissionKey: KEY_1,
        ...where,
        outcome: 'answered',
        response: '5',
        sync: 'pending',
        learnerKey: KEY_A,
      });
      let reply!: (value: RemoteActivityGrade | null) => void;
      const gradeRemote = vi.fn(
        () => new Promise<RemoteActivityGrade | null>((resolve) => (reply = resolve)),
      );
      const host = await render(
        createElement(ActivityPanel, {
          event: { id: action.id, sceneId: where.sceneId, action },
          stageId: ACTIVITY_STAGE,
          lecturePaused: true,
          onDone: vi.fn(),
          gradeRemote,
          learnerKey: KEY_A,
        }),
      );
      expect(panelOf(host).getAttribute('data-phase')).toBe('submitting');
      expect(gradeRemote).toHaveBeenCalledTimes(1);
      // The browser's learner changed while the answer was in flight; then the reply lands.
      change();
      const before = storageSnapshot();
      await act(async () => reply(grade()));
      await settleRounds();
      expect((host.textContent ?? '').includes('activity.feedback.correct')).toBe(shown);
      expect(storageSnapshot()).toBe(before);
      // Dropped: nothing of the reply was applied (still submitting, retried by key later).
      if (!shown) expect(panelOf(host).getAttribute('data-phase')).toBe('submitting');
      else expect(panelOf(host).getAttribute('data-phase')).toBe('evaluated');
      expect(stageLearnerKey(ACTIVITY_STAGE)).toBe(KEY_A);
    });
  }
});
