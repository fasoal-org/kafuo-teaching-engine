// @vitest-environment jsdom
/**
 * GTP V1.1 P3 (I-1, GT-06): the attempt lineage is DURABLE, so every tab of the browser
 * shares it, and it survives what this page cannot keep.
 *
 * The audit's residuals:
 * - a reply that landed late for a key another tab's retake had replaced wrote that OLDER
 *   verdict over the newer attempt's record: the tombstone that stops it lived only in the
 *   page that retired the key;
 * - another tab's change (a settled grade, an "answer again", a retake) never reached the
 *   open panel, which went on showing the replaced attempt's note and "answer again" — or,
 *   the other way round, never learned that the answer-again offer had become due;
 * - a quiz scene keeps ONE terminal record (its latest settled key): a review of an EARLIER
 *   attempt, replaced by a retake in another tab or on another device, was never asked of the
 *   backend and lingered as "grading unavailable" although the lineage had moved on;
 * - a retake relation the storage could not keep was dropped silently, so the retake posted
 *   as an independent attempt.
 *
 * Another tab is simulated the way a browser behaves: it changes the SHARED storage directly
 * and the browser delivers a `storage` event to this page (never to the writer). The
 * late-reply cases let the reply land BEFORE the notice does, as a task queue can.
 *
 * Kept as approved (B3, M05): a review with NO terminal record, or one older than the attempt
 * on screen, asks nothing on mount — "no record: today's review".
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
// The quiz runtime store is shared by every tab of the origin: each load answers the next
// queued attempt (the last one repeats).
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
import {
  QuizView,
  remoteLearnerQuizResults,
  syncPendingQuizGrade,
} from '@/components/scene-renderers/quiz-view';
import {
  ANSWER_AGAIN_AFTER_UNCERTAIN_REPLIES,
  isPendingQuizGradeRetired,
  loadActivityTerminal,
  loadQuizTerminal,
  openActivityPartition,
  pendingActivityOutcomes,
  pendingQuizGrades,
  saveActivityTerminal,
  saveActivityState,
  saveAttemptLedger,
  savePendingOutcome,
  savePendingQuizGrade,
  saveQuizRetakeLineage,
  saveQuizTerminal,
  sendActivityOutcome,
  takeQuizRetakeLineage,
  type PendingActivityOutcome,
  type PendingQuizGrade,
} from '@/lib/interaction/activity-storage';
import * as learnerStorage from '@/lib/interaction/activity-storage';
import { reduceActivity, startActivity } from '@/lib/interaction/activity-runtime';
import { noteStageOwnership } from '@/lib/classroom/stage-ownership-signal';
import {
  readLearnerSubmission,
  resetLearnerStageGradingForTests,
  type RemoteActivityGrade,
} from '@/lib/playback/attempt-hold';
import { useStageStore } from '@/lib/store/stage';
import type { QuizQuestion } from '@/lib/types/stage';

const COOKIE = 'teaching_package_learner_key';
/** A learner key is `tp:<…>`: its partition is itself (percent-encoded in every key). */
const KEY = 'tp:learner-A';
const STAGE = 'stage-p3';
const where = { stageId: 'stage-1', sceneId: 'scene-1', activityId: 'act-1' };
const quizFilter = { stageId: STAGE, sceneId: 'scene-quiz' };

const QUESTIONS: QuizQuestion[] = [
  { id: 'q1', type: 'single', question: '2 + 2?', options: [{ label: '4', value: 'A' }] },
];

beforeEach(() => {
  window.localStorage.clear();
  runtime.phases.length = 0;
  resetLearnerStageGradingForTests();
  document.cookie = `${COOKIE}=${encodeURIComponent(KEY)}; path=/`;
});
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.cookie = `${COOKIE}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
  useStageStore.setState({ stage: null as never, scenes: [] });
});

// ── another tab ───────────────────────────────────────────────────────────────────────────

/** The stored keys that end in `submissionKey` (an entry's, and its sync sidecar's). */
const keysOf = (submissionKey: string) =>
  Object.keys(window.localStorage).filter((key) =>
    key.includes(`:${encodeURIComponent(submissionKey)}`),
  );
const entryKeyOf = (submissionKey: string) =>
  keysOf(submissionKey).find((key) => /:(outbox|quizgrade):/.test(key))!;
const keyHolding = (part: string) =>
  Object.keys(window.localStorage).find((key) => key.includes(`:${part}:`));

/**
 * Another tab changed `key` of the shared storage: it writes there, and the browser tells
 * THIS page (a `storage` event, never delivered to the writer).
 */
function otherTab(key: string | undefined, value: string | null): void {
  if (!key) throw new Error('the other tab found no such key');
  if (value === null) window.localStorage.removeItem(key);
  else window.localStorage.setItem(key, value);
  window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }));
}
/** …and removed an entry with its sidecar, as the outbox does. */
function otherTabRetired(submissionKey: string, notice = true): void {
  for (const key of [
    entryKeyOf(submissionKey),
    keysOf(submissionKey).find((candidate) => candidate.includes(':syncmeta:')),
  ]) {
    if (notice) otherTab(key, null);
    else if (key) window.localStorage.removeItem(key);
  }
}

// ── fixtures ──────────────────────────────────────────────────────────────────────────────

const entryOf = (
  submissionKey: string,
  extra: Partial<PendingActivityOutcome> = {},
): PendingActivityOutcome => ({
  submissionKey,
  ...where,
  outcome: 'answered',
  response: '5',
  sync: 'pending',
  ...extra,
});
const entryQ = (
  submissionKey: string,
  extra: Partial<PendingQuizGrade> = {},
): PendingQuizGrade => ({
  submissionKey,
  ...quizFilter,
  answers: { q1: ['A'] },
  ...extra,
});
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
const recordedGrade = {
  results: [{ questionId: 'q1', status: 'correct', earned: 1, possible: 1 }],
  earned: 1,
  possible: 1,
  recorded: true,
  recordState: 'recorded',
  retryable: false,
};
/** The keyed read's answer for a recorded quiz grade. */
const readRecorded = () => ({
  recordState: 'recorded',
  superseded: false,
  currentSubmissionKey: null,
  grade: recordedGrade,
  outcome: null,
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

// ── activity panel ────────────────────────────────────────────────────────────────────────

const action: ActivityAction = {
  id: 'act-1',
  type: 'activity',
  pattern: 'understanding_check',
  prompt: 'كم ناتج ٢ + ٣؟',
  inputType: 'numeric',
  evaluation: 'deterministic',
};
const K1 = 'act:act-1:1:aaa';
const K2 = 'act:act-1:2:bbb';
/** A third key: a post that is in flight in one test never joins another test's. */
const K3 = 'act:act-1:3:ccc';

const panel = (gradeRemote = vi.fn(async () => null as RemoteActivityGrade | null)) =>
  createElement(ActivityPanel, {
    event: { id: action.id, sceneId: 'scene-1', action },
    stageId: 'stage-1',
    lecturePaused: true,
    onDone: vi.fn(),
    gradeRemote,
  });
const panelOf = (host: HTMLElement) => host.querySelector('[data-testid="dg5-activity-panel"]')!;
const buttonByText = (host: HTMLElement, text: string) =>
  [...host.querySelectorAll('button')].find((button) => button.textContent?.includes(text)) ?? null;
/** Types into a controlled input the way a keystroke does. */
function nativeSetValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
}

/** The page closed mid-post: the answer was submitting under `key`. */
function closedWhileSubmitting(partition: string, key = K1): void {
  const now = Date.now();
  saveAttemptLedger(partition, where.stageId, where.sceneId, where.activityId, {
    attempts: ordinalOfKey(key),
    currentKey: key,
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
}
const ordinalOfKey = (key: string) => Number(key.split(':').at(-2));

// ── quiz view ─────────────────────────────────────────────────────────────────────────────

const reviewed = (attemptId: string) => ({
  attemptId,
  state: {
    sessionId: attemptId,
    status: 'completed',
    phase: 'reviewed',
    answers: { q1: ['A'] },
    results: [],
  },
});

async function mountQuiz(fetchImpl: typeof fetch): Promise<HTMLElement> {
  noteStageOwnership(STAGE, true, { isOwner: false, learnerDelivery: true, learnerKey: KEY });
  useStageStore.setState({
    stage: { id: STAGE } as never,
    scenes: [{ id: 's', type: 'slide', actions: [{ id: 'p', type: 'pause' }] }] as never,
  });
  vi.stubGlobal('fetch', fetchImpl);
  return render(
    createElement(QuizView, { questions: QUESTIONS, sceneId: 'scene-quiz', stageId: STAGE }),
  );
}
const notSaved = (host: HTMLElement) =>
  host.querySelector('[data-testid="quiz-learner-not-saved"]');

// a fetch that answers the keyed read with `read`, and every grade post with `reply`
const routing = (
  read: (body: Record<string, unknown>) => Response | Promise<Response>,
  post: () => Response | Promise<Response> = uncertain,
) =>
  vi.fn(async (_url: string, _init?: RequestInit) =>
    String(_url).endsWith('learner-submission-reads')
      ? await read(JSON.parse(String(_init?.body)) as Record<string, unknown>)
      : await post(),
  ) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
const readCalls = (fetchImpl: ReturnType<typeof vi.fn>) =>
  fetchImpl.mock.calls
    .filter((call) => String(call[0]).endsWith('learner-submission-reads'))
    .map(
      (call) =>
        (JSON.parse(String((call[1] as RequestInit).body)) as { submissionKey: string })
          .submissionKey,
    );

// ── the tests ─────────────────────────────────────────────────────────────────────────────

describe('P3 audit — active quiz receives another tab’s recorded retake', () => {
  // The audit's independent case, as it was written: the notice lands while this quiz's own
  // grade is in flight, the old reply is dropped, and the newer attempt must still be read.
  it('reconciles the newer recorded attempt once the pending grade settles', async () => {
    const partition = openActivityPartition();
    const originalKey = 'audit-quiz-root';
    const currentKey = 'audit-quiz-root:retry:1';
    const first = reviewed(originalKey);
    runtime.queue = [
      {
        ...first,
        state: { ...first.state, phase: 'submitted', status: 'active' },
      },
    ];
    let finish!: (value: Response) => void;
    const inFlight = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const fetchImpl = vi.fn(async (url: string, params?: RequestInit) => {
      if (url.endsWith('learner-submission-reads')) {
        const { submissionKey } = JSON.parse(String(params?.body));
        return submissionKey === currentKey
          ? Response.json(readRecorded())
          : Response.json({
              recordState: 'recorded',
              superseded: true,
              currentSubmissionKey: currentKey,
              grade: null,
              outcome: null,
            });
      }
      return inFlight;
    });
    const host = await mountQuiz(fetchImpl as typeof fetch);
    expect(fetchImpl.mock.calls.map(([url]) => url.split('/').pop())).toEqual([
      'learner-quiz-grades',
    ]);

    await act(async () => {
      runtime.queue = [reviewed(currentKey)];
      saveQuizTerminal(partition, quizFilter, {
        submissionKey: currentKey,
        recordState: 'recorded',
      });
      const terminalKey = keyHolding('quizterminal')!;
      otherTab(terminalKey, window.localStorage.getItem(terminalKey));
      otherTabRetired(originalKey);
    });
    await act(async () => finish(Response.json(recordedGrade)));
    await act(async () => {});
    await act(async () => {});

    expect(loadQuizTerminal(partition, quizFilter)?.submissionKey).toBe(currentKey);
    const readsOnSettlement = readCalls(fetchImpl);
    // Control: once another notice arrives in review mode, the exact same durable result
    // becomes readable. The learner should not need a second notice.
    await act(async () => {
      const terminalKey = keyHolding('quizterminal')!;
      otherTab(terminalKey, window.localStorage.getItem(terminalKey));
    });
    await act(async () => {});
    expect(readCalls(fetchImpl)).toContain(currentKey);
    expect(host.textContent).not.toContain('quiz.gradingUnavailable');
    expect(readsOnSettlement).toContain(currentKey);
  });
});

describe('GT-06: a notice that lands while this quiz’s own grade is in flight', () => {
  const ORIGINAL = 'mid-grade-root';
  const RETAKE = 'mid-grade-root:retry:1';
  const laterAttemptRead = () => ({
    recordState: 'recorded',
    superseded: true,
    currentSubmissionKey: RETAKE,
    grade: null,
    outcome: null,
  });
  /**
   * This quiz is persisted as submitted: on mount it posts its grade, which waits until
   * `settle` answers it. The keyed read answers each key of `recorded` as a recorded grade,
   * and any other key as superseded by the retake.
   */
  async function gradeInFlight(recorded: string[] = [RETAKE]) {
    const partition = openActivityPartition();
    const first = reviewed(ORIGINAL);
    runtime.queue = [{ ...first, state: { ...first.state, phase: 'submitted', status: 'active' } }];
    let finish!: (value: Response) => void;
    const fetchImpl = vi.fn(async (url: string, params?: RequestInit) => {
      if (url.endsWith('learner-submission-reads')) {
        const { submissionKey } = JSON.parse(String(params?.body));
        return recorded.includes(submissionKey)
          ? Response.json(readRecorded())
          : Response.json(laterAttemptRead());
      }
      return new Promise<Response>((resolve) => {
        finish = resolve;
      });
    });
    const host = await mountQuiz(fetchImpl as typeof fetch);
    const posts = () =>
      fetchImpl.mock.calls.filter((call) => String(call[0]).endsWith('learner-quiz-grades')).length;
    const settle = async (reply: Response, done: () => boolean) => {
      await act(async () => finish(reply));
      // The settled reply's work is asynchronous all the way (the reply's body, the re-read,
      // React's own render): one macrotask and an act flush per round, until it is there.
      for (let round = 0; !done() && round < 50; round += 1) {
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 0));
        });
      }
    };
    /** The retake's recorded result is on screen (its score line). */
    const retakeShown = () => (host.textContent ?? '').includes('1 quiz.correct');
    return { partition, fetchImpl, host, posts, settle, retakeShown };
  }
  /** Another tab changed the scene's terminal record; the browser tells this page. */
  const terminalNotice = () => {
    const terminalKey = keyHolding('quizterminal')!;
    otherTab(terminalKey, window.localStorage.getItem(terminalKey));
  };
  /** Another tab answered again; the retake is the scene's settled record now. */
  const retakeRecordedElsewhere = (partition: string) =>
    act(async () => {
      runtime.queue = [reviewed(RETAKE)];
      saveQuizTerminal(partition, quizFilter, {
        submissionKey: RETAKE,
        recordState: 'recorded',
      });
      terminalNotice();
    });
  const retakeIntact = (partition: string) =>
    expect(loadQuizTerminal(partition, quizFilter)).toMatchObject({
      submissionKey: RETAKE,
      recordState: 'recorded',
    });

  it('the terminal record alone: the old reply settles nothing, and the retake is read at once', async () => {
    const { partition, fetchImpl, host, posts, settle, retakeShown } = await gradeInFlight();
    expect(posts()).toBe(1);
    // No retired-entry notice here: the durable record alone says the attempt was replaced.
    await retakeRecordedElsewhere(partition);
    await settle(Response.json(recordedGrade), retakeShown);
    // No reload, no second notice, no second grading post: the newer result is shown.
    expect(readCalls(fetchImpl)).toEqual([RETAKE]);
    expect(posts()).toBe(1);
    expect(host.textContent).toContain('1 quiz.correct');
    expect(host.textContent).not.toContain('quiz.gradingUnavailable');
    expect(notSaved(host)).toBeNull();
    // The old reply left the current record intact, and wrote no review for the replaced
    // attempt (a late write can roll over onto the retake's own record).
    retakeIntact(partition);
    expect(runtime.phases).toEqual([]);
  });

  it('the reply itself names the retake ("superseded"): reconciled the same way', async () => {
    const { partition, fetchImpl, host, posts, settle, retakeShown } = await gradeInFlight();
    await retakeRecordedElsewhere(partition);
    await settle(
      Response.json(
        {
          error: {
            code: 'teaching_stage_attempt_superseded',
            retryable: false,
            currentSubmissionKey: RETAKE,
          },
        },
        { status: 409 },
      ),
      retakeShown,
    );
    expect(readCalls(fetchImpl)).toEqual([RETAKE]);
    expect(posts()).toBe(1);
    expect(host.textContent).toContain('1 quiz.correct');
    retakeIntact(partition);
    expect(runtime.phases).toEqual([]);
  });

  it('an unconfirmed retake is followed as well: its pending state replaces the old reply', async () => {
    const { partition, fetchImpl, host, settle } = await gradeInFlight();
    await act(async () => {
      runtime.queue = [reviewed(RETAKE)];
      saveQuizTerminal(partition, quizFilter, {
        submissionKey: RETAKE,
        recordState: 'uncertain',
      });
      savePendingQuizGrade(partition, entryQ(RETAKE, { recordState: 'uncertain' }));
      terminalNotice();
    });
    await settle(
      Response.json(recordedGrade),
      () => notSaved(host)?.getAttribute('data-record-state') === 'uncertain',
    );
    // The retake's own "not saved yet" is what the learner sees (not the old attempt's
    // review); nothing is read for a record that is not settled, and the old reply's verdict
    // is nowhere.
    expect(readCalls(fetchImpl)).toEqual([]);
    expect(notSaved(host)?.getAttribute('data-record-state')).toBe('uncertain');
    expect(host.textContent).not.toContain('1 quiz.correct');
    expect(runtime.phases).toEqual([]);
  });

  it('a notice for a reply that is NOT stale is kept too: the view re-reads once its reply settles', async () => {
    // Another tab settled this very attempt while its grade was in flight here.
    const { partition, fetchImpl, host, posts, settle, retakeShown } = await gradeInFlight([
      ORIGINAL,
    ]);
    await act(async () => {
      runtime.queue = [reviewed(ORIGINAL)];
      saveQuizTerminal(partition, quizFilter, {
        submissionKey: ORIGINAL,
        recordState: 'recorded',
      });
      terminalNotice();
    });
    await settle(Response.json(recordedGrade), retakeShown);
    // The kept notice ran at settlement: the shared record was re-read, by key, once.
    expect(posts()).toBe(1);
    expect(readCalls(fetchImpl)).toEqual([ORIGINAL]);
    // Its own review was written exactly once (never a second review record).
    expect(runtime.phases).toEqual([`${ORIGINAL}:reviewed`]);
    expect(host.textContent).toContain('1 quiz.correct');
  });

  it('control — no notice: a recorded reply is shown and written as before, with no re-read', async () => {
    const { fetchImpl, host, posts, settle, retakeShown } = await gradeInFlight();
    await settle(Response.json(recordedGrade), retakeShown);
    expect(posts()).toBe(1);
    expect(readCalls(fetchImpl)).toEqual([]);
    expect(host.textContent).toContain('1 quiz.correct');
    expect(runtime.phases).toEqual([`${ORIGINAL}:reviewed`]);
  });

  it('control — no notice: a "superseded" reply keeps B4’s review (its note and "answer again")', async () => {
    const { fetchImpl, host, settle } = await gradeInFlight();
    await settle(
      Response.json(
        {
          error: {
            code: 'teaching_stage_attempt_superseded',
            retryable: false,
            currentSubmissionKey: RETAKE,
          },
        },
        { status: 409 },
      ),
      () => (host.textContent ?? '').includes('quiz.lineage.superseded'),
    );
    // B4 (K2): nothing graded and never retried; the review offers "answer again".
    expect(readCalls(fetchImpl)).toEqual([]);
    expect(host.textContent).toContain('quiz.lineage.superseded');
    expect(buttonByText(host, 'quiz.answerAgain')).not.toBeNull();
  });
});

describe('GT-06: a late reply never settles an attempt another tab replaced', () => {
  it('activity: "answer again" in another tab — the replaced key’s late reply writes no record', async () => {
    const partition = openActivityPartition();
    savePendingOutcome(partition, entryOf(K1));
    let answer!: (reply: RemoteActivityGrade) => void;
    const sending = sendActivityOutcome(
      partition,
      entryOf(K1),
      () => new Promise<RemoteActivityGrade | null>((resolve) => (answer = resolve)),
    );
    // Another tab: the learner pressed "answer again" (the key is named as superseded).
    otherTabRetired(K1, false);
    saveAttemptLedger(partition, where.stageId, where.sceneId, where.activityId, {
      attempts: 1,
      currentKey: null,
      currentOutcome: null,
      lastStatus: null,
      priorStatus: null,
      supersedesKey: K1,
    });
    // The reply lands first (a task queue can deliver it before the notice).
    answer(grade({ status: 'correct' }));
    expect(await sending).toMatchObject({ status: 'correct' });
    expect(
      loadActivityTerminal(partition, where.stageId, where.sceneId, where.activityId),
    ).toBeNull();
    expect(pendingActivityOutcomes(partition, where)).toEqual([]);
  });

  it('activity: answered again in another tab — an uncertain late reply does not revive the entry', async () => {
    const partition = openActivityPartition();
    savePendingOutcome(partition, entryOf(K1));
    let answer!: (reply: RemoteActivityGrade) => void;
    const sending = sendActivityOutcome(
      partition,
      entryOf(K1),
      () => new Promise<RemoteActivityGrade | null>((resolve) => (answer = resolve)),
    );
    otherTabRetired(K1, false);
    saveAttemptLedger(partition, where.stageId, where.sceneId, where.activityId, {
      attempts: 2,
      currentKey: K2,
      currentOutcome: 'answered',
      lastStatus: null,
      priorStatus: null,
    });
    savePendingOutcome(partition, entryOf(K2, { supersedesSubmissionKey: K1 }));
    answer(grade({ status: null, recorded: false, retryable: true, recordState: 'uncertain' }));
    await sending;
    expect(pendingActivityOutcomes(partition, where).map((entry) => entry.submissionKey)).toEqual([
      K2,
    ]);
  });

  it('activity: the replaced key’s verdict never overwrites the newer attempt’s record', async () => {
    const partition = openActivityPartition();
    savePendingOutcome(partition, entryOf(K1));
    let answer!: (reply: RemoteActivityGrade) => void;
    const sending = sendActivityOutcome(
      partition,
      entryOf(K1),
      () => new Promise<RemoteActivityGrade | null>((resolve) => (answer = resolve)),
    );
    otherTabRetired(K1, false);
    saveAttemptLedger(partition, where.stageId, where.sceneId, where.activityId, {
      attempts: 2,
      currentKey: K2,
      currentOutcome: 'answered',
      lastStatus: 'incorrect',
      priorStatus: null,
    });
    saveActivityTerminal(partition, entryOf(K2), grade({ status: 'incorrect' }));
    answer(grade({ status: 'correct' }));
    await sending;
    expect(
      loadActivityTerminal(partition, where.stageId, where.sceneId, where.activityId),
    ).toMatchObject({ submissionKey: K2, status: 'incorrect' });
  });

  it('activity: a reply for the CURRENT key is settled as before (nothing is over-refused)', async () => {
    const partition = openActivityPartition();
    savePendingOutcome(partition, entryOf(K1));
    saveAttemptLedger(partition, where.stageId, where.sceneId, where.activityId, {
      attempts: 1,
      currentKey: K1,
      currentOutcome: 'answered',
      lastStatus: null,
      priorStatus: null,
    });
    // An OLDER settled record of the same activity does not make the current key stale.
    saveActivityTerminal(partition, entryOf('act:act-1:1:zzz'), grade());
    const reply = await sendActivityOutcome(partition, entryOf(K1), async () => grade());
    expect(reply).toMatchObject({ status: 'correct' });
    expect(
      loadActivityTerminal(partition, where.stageId, where.sceneId, where.activityId),
    ).toMatchObject({ submissionKey: K1, status: 'correct' });
    expect(pendingActivityOutcomes(partition, where)).toEqual([]);
  });

  it('quiz: a late retry reply for the replaced key leaves the newer attempt’s terminal record', async () => {
    const partition = openActivityPartition();
    savePendingQuizGrade(partition, entryQ('attempt-1', { recordState: 'uncertain' }));
    let answer!: (response: Response) => void;
    const fetchImpl = vi.fn(() => new Promise<Response>((resolve) => (answer = resolve)));
    const syncing = syncPendingQuizGrade(
      partition,
      entryQ('attempt-1'),
      QUESTIONS,
      fetchImpl as unknown as typeof fetch,
    );
    // Another tab: the learner answered again; the retake was recorded.
    otherTabRetired('attempt-1', false);
    saveQuizTerminal(partition, quizFilter, {
      submissionKey: 'attempt-1:retry:1',
      recordState: 'recorded',
    });
    answer(Response.json(recordedGrade));
    expect(await syncing).toEqual({ record: null, results: null });
    expect(loadQuizTerminal(partition, quizFilter)).toMatchObject({
      submissionKey: 'attempt-1:retry:1',
    });
    expect(pendingQuizGrades(partition, quizFilter)).toEqual([]);
  });

  it('quiz: a late first post for the replaced key names no record and shows nothing', async () => {
    const partition = openActivityPartition();
    noteStageOwnership(STAGE, true, { isOwner: false, learnerDelivery: true, learnerKey: KEY });
    useStageStore.setState({
      stage: { id: STAGE } as never,
      scenes: [
        {
          id: 'scene-ex',
          type: 'slide',
          actions: [],
          attemptBoundary: { state: 'held', activityId: 'exercise_solution:scene-ex' },
        },
        {
          id: 'scene-quiz',
          type: 'quiz',
          content: { type: 'quiz', questions: QUESTIONS },
          actions: [],
        },
      ] as never,
    });
    let answer!: (response: Response) => void;
    const fetchImpl = vi.fn(() => new Promise<Response>((resolve) => (answer = resolve)));
    const onRecord = vi.fn();
    const posting = remoteLearnerQuizResults(
      {
        stageId: STAGE,
        sceneId: 'scene-quiz',
        questions: QUESTIONS,
        answers: { q1: ['A'] },
        attemptId: 'attempt-1',
        learnerKey: KEY,
        onRecord,
      },
      fetchImpl as unknown as typeof fetch,
    );
    otherTabRetired('attempt-1', false);
    saveQuizTerminal(partition, quizFilter, {
      submissionKey: 'attempt-1:retry:1',
      recordState: 'recorded',
    });
    answer(Response.json(recordedGrade));
    const results = await posting;
    expect(onRecord).not.toHaveBeenCalled();
    expect(results?.every((result) => result.status === 'unavailable')).toBe(true);
    expect(loadQuizTerminal(partition, quizFilter)).toMatchObject({
      submissionKey: 'attempt-1:retry:1',
    });
  });

  it('quiz: the current key’s own reply is settled as before', async () => {
    const partition = openActivityPartition();
    savePendingQuizGrade(partition, entryQ('attempt-1', { recordState: 'uncertain' }));
    const synced = await syncPendingQuizGrade(
      partition,
      entryQ('attempt-1'),
      QUESTIONS,
      vi.fn(async () => Response.json(recordedGrade)) as unknown as typeof fetch,
    );
    expect(synced.record).toMatchObject({ recorded: true });
    expect(loadQuizTerminal(partition, quizFilter)).toMatchObject({
      submissionKey: 'attempt-1',
      recordState: 'recorded',
    });
    expect(pendingQuizGrades(partition, quizFilter)).toEqual([]);
  });
});

describe('GT-06: another tab’s retirement and changes reach this page', () => {
  // (the subscription is new; read off the module so this file also runs before the fix)
  const subscribe = () =>
    (
      learnerStorage as unknown as {
        subscribeLearnerStorage?: (listener: (change: unknown) => void) => () => void;
      }
    ).subscribeLearnerStorage?.(() => {}) ?? (() => {});

  it('a notice that another tab removed an entry retires it here; other keys retire nothing', () => {
    const partition = openActivityPartition();
    savePendingQuizGrade(partition, entryQ('attempt-1'));
    savePendingQuizGrade(partition, entryQ('attempt-2'));
    const stop = subscribe();
    otherTab(entryKeyOf('attempt-1'), null);
    expect(isPendingQuizGradeRetired(partition, entryQ('attempt-1'))).toBe(true);
    expect(isPendingQuizGradeRetired(partition, entryQ('attempt-2'))).toBe(false);
    // Not an entry: the learner registry, a state key, an unrelated origin key.
    for (const [key, value] of [
      ['kafuo.learners.v1', '{}'],
      ['kafuo.activity.v2:something.else', '1'],
      ['kafuo.learner.identity.v1', '1'],
    ]) {
      otherTab(key, value);
    }
    expect(isPendingQuizGradeRetired(partition, entryQ('attempt-2'))).toBe(false);
    stop();
  });

  it('a late re-write of a retired entry by another tab does not make it live again here', () => {
    const partition = openActivityPartition();
    savePendingQuizGrade(partition, entryQ('attempt-1'));
    const stop = subscribe();
    const key = entryKeyOf('attempt-1');
    otherTab(key, null);
    // The other tab's own in-flight reply re-saved the entry it had just retired.
    otherTab(key, JSON.stringify(entryQ('attempt-1')));
    expect(isPendingQuizGradeRetired(partition, entryQ('attempt-1'))).toBe(true);
    stop();
  });

  it('an open activity panel follows another tab that settled its submission', async () => {
    const partition = openActivityPartition();
    closedWhileSubmitting(partition);
    savePendingOutcome(partition, entryOf(K1));
    // This panel's own retry is still in flight.
    const never = vi.fn(() => new Promise<RemoteActivityGrade | null>(() => {}));
    const host = await render(panel(never));
    expect(panelOf(host).getAttribute('data-phase')).toBe('submitting');
    // …its own post of the entry is in flight, the entry still pending.
    expect(never).toHaveBeenCalled();
    expect(pendingActivityOutcomes(partition, where)).toHaveLength(1);
    // Another tab's flush recorded the answer (its entry goes, its record is written).
    const stop = subscribe();
    saveActivityTerminal(partition, entryOf(K1), grade({ status: 'correct' }));
    const terminalKey = keyHolding('terminal')!;
    otherTab(terminalKey, window.localStorage.getItem(terminalKey));
    otherTabRetired(K1);
    await act(async () => {});
    await act(async () => {});
    expect(panelOf(host).getAttribute('data-phase')).toBe('evaluated');
    expect(host.textContent).toContain('activity.feedback.correct');
    expect(host.querySelector('[data-sync]')).toBeNull();
    stop();
  });

  it('an open activity panel follows another tab’s retries: the answer-again offer arrives', async () => {
    const partition = openActivityPartition();
    closedWhileSubmitting(partition, K3);
    savePendingOutcome(partition, entryOf(K3));
    // This panel's own post got no answer: "not saved yet".
    const host = await render(panel(vi.fn(async () => null)));
    expect(host.textContent).toContain('activity.sync.pending');
    expect(buttonByText(host, 'activity.answerAgain')).toBeNull();
    // Another tab retried the same key and got three unconfirmed replies in a row (the shared
    // sync sidecar says so): the calm "you can answer again" offer is due here too.
    const stop = subscribe();
    otherTab(
      keyHolding('syncmeta')!,
      JSON.stringify({ firstAt: Date.now(), uncertain: ANSWER_AGAIN_AFTER_UNCERTAIN_REPLIES }),
    );
    await act(async () => {});
    await act(async () => {});
    expect(host.textContent).not.toContain('activity.sync.pending');
    expect(host.textContent).toContain('activity.sync.uncertain');
    expect(buttonByText(host, 'activity.answerAgain')).not.toBeNull();
    stop();
  });

  it('a re-mount another tab caused is not an interruption of the learner who is answering', async () => {
    const partition = openActivityPartition();
    // The learner answered again here and is typing the new answer (a draft of their own).
    saveAttemptLedger(partition, where.stageId, where.sceneId, where.activityId, {
      attempts: 1,
      currentKey: null,
      currentOutcome: null,
      lastStatus: null,
      priorStatus: null,
      supersedesKey: K1,
    });
    const host = await render(panel(vi.fn(async () => null)));
    const input = host.querySelector('input')!;
    await act(async () => {
      nativeSetValue(input, '7');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(panelOf(host).getAttribute('data-phase')).toBe('answering');
    // Meanwhile another tab gets the late reply for the replaced answer (its record is written).
    const stop = subscribe();
    saveActivityTerminal(partition, entryOf(K1), grade());
    const terminalKey = keyHolding('terminal')!;
    otherTab(terminalKey, window.localStorage.getItem(terminalKey));
    await act(async () => {});
    await act(async () => {});
    // Still answering, the draft kept, and the learner did not "leave": no interruption.
    expect(panelOf(host).getAttribute('data-phase')).toBe('answering');
    expect((host.querySelector('input') as HTMLInputElement).value).toBe('7');
    const persisted = JSON.parse(window.localStorage.getItem(keyHolding('state')!)!) as {
      state: { interruptions: number; draft: string };
    };
    expect(persisted.state).toMatchObject({ interruptions: 0, draft: '7' });
    stop();
  });

  it('a quiz review follows another tab’s retake (the shared runtime and its record)', async () => {
    const partition = openActivityPartition();
    savePendingQuizGrade(partition, entryQ('attempt-1', { recordState: 'uncertain' }));
    runtime.queue = [reviewed('attempt-1')];
    const fetchImpl = routing(async () => Response.json(readRecorded()));
    const host = await mountQuiz(fetchImpl);
    expect(notSaved(host)?.getAttribute('data-record-state')).toBe('uncertain');
    // Another tab: "answer again", answered, recorded.
    const stop = subscribe();
    runtime.queue = [reviewed('attempt-1:retry:1')];
    saveQuizTerminal(partition, quizFilter, {
      submissionKey: 'attempt-1:retry:1',
      recordState: 'recorded',
    });
    const terminalKey = keyHolding('quizterminal')!;
    otherTab(terminalKey, window.localStorage.getItem(terminalKey));
    otherTabRetired('attempt-1');
    await act(async () => {});
    await act(async () => {});
    await act(async () => {});
    expect(readCalls(fetchImpl)).toEqual(['attempt-1:retry:1']);
    expect(notSaved(host)).toBeNull();
    expect(host.textContent).not.toContain('quiz.gradingUnavailable');
    stop();
  });
});

describe('I-1: a retake relation is never dropped silently', () => {
  it('storage that cannot keep the lineage still hands it to the retake’s first post', () => {
    const partition = openActivityPartition();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError');
    });
    saveQuizRetakeLineage(partition, quizFilter, 'attempt-1');
    expect(takeQuizRetakeLineage(partition, quizFilter)).toBe('attempt-1');
    // Taken once, as a kept lineage is.
    expect(takeQuizRetakeLineage(partition, quizFilter)).toBeNull();
  });

  it('a kept lineage is read from the storage, taken once (unchanged)', () => {
    const partition = openActivityPartition();
    saveQuizRetakeLineage(partition, quizFilter, 'attempt-1');
    expect(takeQuizRetakeLineage(partition, quizFilter)).toBe('attempt-1');
    expect(takeQuizRetakeLineage(partition, quizFilter)).toBeNull();
  });
});

describe('GT-06: a review older than the scene’s latest settled attempt is asked of the backend', () => {
  /** Another tab (or device) answered again; that retake is the scene's settled record. */
  const laterSettled = () =>
    saveQuizTerminal(openActivityPartition(), quizFilter, {
      submissionKey: 'attempt-1:retry:1',
      recordState: 'recorded',
    });

  it('an attempt superseded elsewhere: the lineage’s current attempt is read and shown', async () => {
    laterSettled();
    runtime.queue = [reviewed('attempt-1')];
    const fetchImpl = routing((body) =>
      body.submissionKey === 'attempt-1'
        ? Response.json({
            recordState: 'recorded',
            superseded: true,
            currentSubmissionKey: 'attempt-1:retry:1',
            grade: null,
            outcome: null,
          })
        : Response.json(readRecorded()),
    );
    const host = await mountQuiz(fetchImpl);
    expect(readCalls(fetchImpl)).toEqual(['attempt-1', 'attempt-1:retry:1']);
    expect(host.textContent).not.toContain('quiz.gradingUnavailable');
    expect(notSaved(host)).toBeNull();
    // Shown only: the scene's record still names its latest settled attempt.
    expect(loadQuizTerminal(openActivityPartition(), quizFilter)).toMatchObject({
      submissionKey: 'attempt-1:retry:1',
    });
  });

  it('the shown attempt is itself recorded: its own grade is restored', async () => {
    laterSettled();
    runtime.queue = [reviewed('attempt-1')];
    const fetchImpl = routing(async () => Response.json(readRecorded()));
    const host = await mountQuiz(fetchImpl);
    expect(readCalls(fetchImpl)).toEqual(['attempt-1']);
    expect(host.textContent).not.toContain('quiz.gradingUnavailable');
    expect(notSaved(host)).toBeNull();
  });

  it('a key the backend never recorded stays today’s review', async () => {
    laterSettled();
    runtime.queue = [reviewed('attempt-1')];
    const fetchImpl = routing(async () =>
      Response.json({ error: { code: 'teaching_stage_submission_unknown' } }, { status: 404 }),
    );
    const host = await mountQuiz(fetchImpl);
    expect(readCalls(fetchImpl)).toEqual(['attempt-1']);
    // Nothing is invented: the review a learner grant always shows without a recorded grade.
    expect(host.textContent).toContain('quiz.gradingUnavailable');
    expect(notSaved(host)).toBeNull();
  });

  it('a pending entry of a replaced attempt is retired: never retried, never noted', async () => {
    const partition = openActivityPartition();
    laterSettled();
    savePendingQuizGrade(partition, entryQ('attempt-1', { recordState: 'uncertain' }));
    runtime.queue = [reviewed('attempt-1')];
    const fetchImpl = routing(
      async () => Response.json(readRecorded()),
      async () => Response.json(recordedGrade),
    );
    const host = await mountQuiz(fetchImpl);
    // Asked of the backend once, by key (the answer above: superseded → nothing restored).
    expect(fetchImpl.mock.calls.map((call) => String(call[0]).split('/').pop())).toEqual([
      'learner-submission-reads',
    ]);
    expect(pendingQuizGrades(partition, quizFilter)).toEqual([]);
    expect(notSaved(host)).toBeNull();
  });

  it('a LIVE pending entry of the shown attempt is left to its own retry (no recovery read)', async () => {
    const partition = openActivityPartition();
    savePendingQuizGrade(partition, entryQ('attempt-1', { recordState: 'uncertain' }));
    runtime.queue = [reviewed('attempt-1')];
    const fetchImpl = routing(
      async () => Response.json(readRecorded()),
      async () => Response.json(recordedGrade),
    );
    const host = await mountQuiz(fetchImpl);
    expect(readCalls(fetchImpl)).toEqual([]);
    expect(fetchImpl.mock.calls.length).toBe(1);
    expect(pendingQuizGrades(partition, quizFilter)).toEqual([]);
    expect(notSaved(host)).toBeNull();
  });

  it('B3’s rule kept: no terminal record at all asks nothing', async () => {
    runtime.queue = [reviewed('attempt-1')];
    const fetchImpl = routing(async () => Response.json(readRecorded()));
    const host = await mountQuiz(fetchImpl);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(host.textContent).toContain('quiz.gradingUnavailable');
    expect(notSaved(host)).toBeNull();
  });

  it('an OLDER record than the shown attempt asks nothing (unchanged)', async () => {
    saveQuizTerminal(openActivityPartition(), quizFilter, {
      submissionKey: 'attempt-1',
      recordState: 'recorded',
    });
    runtime.queue = [reviewed('attempt-1:retry:1')];
    const fetchImpl = routing(async () => Response.json(readRecorded()));
    await mountQuiz(fetchImpl);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('a terminal record of the shown key is used as before: no recovery read beside it', async () => {
    saveQuizTerminal(openActivityPartition(), quizFilter, {
      submissionKey: 'attempt-1',
      recordState: 'recorded',
    });
    runtime.queue = [reviewed('attempt-1')];
    const fetchImpl = routing(async () => Response.json(readRecorded()));
    await mountQuiz(fetchImpl);
    expect(readCalls(fetchImpl)).toEqual(['attempt-1']);
  });
});

describe('GT-06: the browser read (unchanged contract, re-checked)', () => {
  it('reads by key under the bound learner', async () => {
    const fetchImpl = routing(async () => Response.json(readRecorded()));
    const result = await readLearnerSubmission(
      { ...quizFilter, submissionKey: 'attempt-1', learnerKey: KEY },
      fetchImpl,
    );
    expect(result).toMatchObject({ kind: 'read', read: { recordState: 'recorded' } });
    expect(JSON.parse(String((fetchImpl.mock.calls[0]![1] as RequestInit).body))).toEqual({
      stageId: STAGE,
      sceneId: 'scene-quiz',
      submissionKey: 'attempt-1',
      learnerKey: KEY,
    });
  });
});
