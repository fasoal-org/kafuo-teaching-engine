// @vitest-environment jsdom
/**
 * GTP V1.1 P3: what the learner sees of the current attempt, in the panel.
 *
 * I-1 (RN-21, server-enforced by the P1 backend): a fresh "answer again" refused as
 * `teaching_stage_attempt_resolved` named an attempt that is already resolved. That attempt is
 * the lineage's CURRENT one: the panel reads it by key and shows it in the retake's place, and
 * offers no "answer again" (a resolved attempt is never superseded). A late or refused retake
 * never restores an obsolete local state.
 *
 * GT-08: a verdict restored from the terminal record keeps the decision's inputs — the
 * evaluator's code (the targeted unit / form / precision correction) from the record, and the
 * chosen option's rationale read back by key — so the remediation and the recheck target
 * survive a reload.
 *
 * GT-13: the backend's `given_not_stored` says feedback was PRODUCED and is not kept; it
 * cannot say it was seen. The note claims "shown" only for a device that rendered the text.
 */
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/hooks/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key, locale: 'ar-SA', setLocale: () => {} }),
}));

import type { ActivityAction } from '@openmaic/dsl';

import { ActivityPanel } from '@/components/scene-renderers/activity-panel';
import { remoteLearnerQuizResults } from '@/components/scene-renderers/quiz-view';
import {
  loadActivityTerminal,
  loadAttemptLedger,
  markFeedbackDisplayed,
  openActivityPartition,
  saveActivityTerminal,
  saveActivityState,
  saveAttemptLedger,
  loadQuizTerminal,
  pendingQuizGrades,
  saveQuizRetakeLineage,
  type PendingActivityOutcome,
} from '@/lib/interaction/activity-storage';
import { useStageStore } from '@/lib/store/stage';
import {
  noteStageOwnership,
  resetStageOwnershipSignals,
} from '@/lib/classroom/stage-ownership-signal';
import { reduceActivity, startActivity } from '@/lib/interaction/activity-runtime';
import type { RemoteActivityGrade } from '@/lib/playback/attempt-hold';
import { resetLearnerStageGradingForTests } from '@/lib/playback/attempt-hold';
import arSA from '@/lib/i18n/locales/ar-SA.json';
import enUS from '@/lib/i18n/locales/en-US.json';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
const COOKIE = 'teaching_package_learner_key';
const KEY = 'act:act-1:1:first';

beforeEach(() => {
  document.cookie = `${COOKIE}=${encodeURIComponent('tp:learner-A')}; path=/`;
});
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.innerHTML = '';
  window.localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetLearnerStageGradingForTests();
  resetStageOwnershipSignals();
  useStageStore.setState({ stage: null as never, scenes: [] });
  document.cookie = `${COOKIE}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
});

async function render(node: ReactElement): Promise<HTMLElement> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(node));
  await act(async () => {});
  return host;
}

function typeInto(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function buttonByText(host: HTMLElement, text: string) {
  return ([...host.querySelectorAll('button')].find((b) => b.textContent?.includes(text)) ??
    null) as HTMLButtonElement | null;
}

const numeric: ActivityAction = {
  id: 'act-1',
  type: 'activity',
  pattern: 'understanding_check',
  prompt: 'كم ناتج ٢ + ٣؟',
  inputType: 'numeric',
  evaluation: 'deterministic',
};
const choice: ActivityAction = {
  id: 'act-c',
  type: 'activity',
  pattern: 'decision_making',
  prompt: 'أي عدد أولي؟',
  inputType: 'choice',
  options: [
    { label: 'أربعة', value: '4' },
    { label: 'خمسة', value: '5' },
  ],
  evaluation: 'deterministic',
};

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

const refusal = (code: string, currentSubmissionKey?: string): RemoteActivityGrade => ({
  ...grade({ status: null, code, recorded: false, retryable: false, recordState: 'failed' }),
  ...(currentSubmissionKey ? { currentSubmissionKey } : {}),
});

type GradeInput = {
  activityId: string;
  outcome: 'answered' | 'timed_out' | 'skipped';
  response?: string;
  submissionKey: string;
  supersedesSubmissionKey?: string;
};

const panel = (
  action: ActivityAction,
  gradeRemote: (input: GradeInput) => Promise<RemoteActivityGrade | null>,
) =>
  createElement(ActivityPanel, {
    event: { id: action.id, sceneId: 'scene-1', action },
    stageId: 'stage-1',
    lecturePaused: true,
    onDone: vi.fn(),
    gradeRemote,
  });

const phaseOf = (host: HTMLElement) =>
  host.querySelector('[data-testid="dg5-activity-panel"]')!.getAttribute('data-phase');
const testid = (host: HTMLElement, id: string) =>
  host.querySelector(`[data-testid="${id}"]`)?.textContent ?? null;

/** The learner quiz path reads the Stage's scenes from the runtime store. */
const quizStage = {
  stage: { id: 'stage-1' } as never,
  scenes: [
    {
      id: 'scene-q',
      type: 'quiz',
      content: {
        type: 'quiz',
        questions: [{ id: 'q1', type: 'single', question: '2 + 2?', options: [] }],
      },
      attemptBoundary: { state: 'held', activityId: 'x', releaseEvents: [] },
      actions: [],
    },
  ] as never,
};

const readReply = (outcome: Record<string, unknown>) =>
  vi.fn(async () =>
    Response.json({
      recordState: 'recorded',
      superseded: false,
      currentSubmissionKey: null,
      grade: null,
      outcome: { activityId: 'act-1', recorded: true, recordState: 'recorded', ...outcome },
    }),
  ) as unknown as typeof fetch & ReturnType<typeof vi.fn>;

const where = { stageId: 'stage-1', sceneId: 'scene-1' };

/** The page closed mid-post: the answer was submitting under KEY; its reply then settled it. */
function settledAnswer(
  partition: string,
  action: ActivityAction,
  reply: RemoteActivityGrade,
): void {
  const now = Date.now();
  saveAttemptLedger(partition, 'stage-1', 'scene-1', action.id, {
    attempts: 1,
    currentKey: KEY,
    currentOutcome: 'answered',
    lastStatus: null,
    priorStatus: null,
  });
  const answering = reduceActivity(startActivity(action, now), { type: 'edit', draft: '5' });
  saveActivityState(
    partition,
    'stage-1',
    'scene-1',
    reduceActivity(answering, { type: 'submit', now }),
    now,
  );
  // The same writer the stage-level flush uses (same partition check).
  saveActivityTerminal(
    partition,
    { submissionKey: KEY, ...where, activityId: action.id, outcome: 'answered', sync: 'pending' },
    reply,
  );
}

describe('I-1: a retake refused as attempt_resolved shows the resolved attempt, once', () => {
  it('the resolved attempt is read by key and shown in the retake’s place; nothing is answered again', async () => {
    const partition = openActivityPartition();
    let firstKey = '';
    const replies: RemoteActivityGrade[] = [
      refusal('teaching_stage_answered_elsewhere'),
      refusal('teaching_stage_attempt_resolved', ''),
    ];
    const gradeRemote = vi.fn(async (input: GradeInput) => {
      if (!firstKey) firstKey = input.submissionKey;
      const next = replies.shift();
      if (next?.code === 'teaching_stage_attempt_resolved') {
        expect(input.supersedesSubmissionKey).toBe(firstKey);
        return { ...next, currentSubmissionKey: firstKey };
      }
      return next ?? null;
    });
    const fetchImpl = readReply({ status: 'incorrect', code: 'WRONG_VALUE' });
    vi.stubGlobal('fetch', fetchImpl);
    const host = await render(panel(numeric, gradeRemote));
    const input = host.querySelector('input')!;
    // The first answer is refused as answered elsewhere: "answer again" is offered.
    typeInto(input, '5');
    await act(async () => buttonByText(host, 'activity.submit')!.click());
    expect(host.textContent).toContain('activity.lineage.answered_elsewhere');
    expect(buttonByText(host, 'activity.answerAgain')).not.toBeNull();
    // The retake names the refused key and is refused as resolved.
    await act(async () => buttonByText(host, 'activity.answerAgain')!.click());
    typeInto(host.querySelector('input')!, '6');
    await act(async () => buttonByText(host, 'activity.submit')!.click());
    // The panel read the lineage's current attempt by key and shows it.
    const read = fetchImpl.mock.calls.find((call) =>
      String(call[0]).endsWith('/learner-submission-reads'),
    );
    expect(read).toBeTruthy();
    expect(JSON.parse(String((read![1] as RequestInit).body))).toMatchObject({
      submissionKey: firstKey,
      activityId: 'act-1',
    });
    expect(phaseOf(host)).toBe('evaluated');
    expect(host.textContent).toContain('activity.feedback.incorrect');
    expect(loadAttemptLedger(partition, 'stage-1', 'scene-1', 'act-1').currentKey).toBe(firstKey);
    expect(host.textContent).not.toContain('activity.lineage.');
    expect(buttonByText(host, 'activity.answerAgain')).toBeNull();
  });

  it('no answer to the read: the note and "see that attempt" stay, and still no "answer again"', async () => {
    const partition = openActivityPartition();
    const entry: PendingActivityOutcome = {
      submissionKey: 'act:act-1:2:retake',
      ...where,
      activityId: 'act-1',
      outcome: 'answered',
      response: '6',
      sync: 'pending',
      supersedesSubmissionKey: KEY,
    };
    saveAttemptLedger(partition, 'stage-1', 'scene-1', 'act-1', {
      attempts: 2,
      currentKey: entry.submissionKey,
      currentOutcome: 'answered',
      lastStatus: null,
      priorStatus: null,
      conflict: {
        state: 'attempt_resolved',
        submissionKey: entry.submissionKey,
        currentSubmissionKey: KEY,
      },
    });
    const now = Date.now();
    const answering = reduceActivity(startActivity(numeric, now), { type: 'edit', draft: '6' });
    saveActivityState(
      partition,
      'stage-1',
      'scene-1',
      reduceActivity(answering, { type: 'submit', now }),
      now,
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({}, { status: 503 })) as unknown as typeof fetch,
    );
    const host = await render(
      panel(
        numeric,
        vi.fn(async () => refusal('teaching_stage_attempt_resolved', KEY)),
      ),
    );
    expect(host.textContent).toContain('activity.lineage.attempt_resolved');
    expect(buttonByText(host, 'activity.seeThatAttempt')).not.toBeNull();
    expect(buttonByText(host, 'activity.answerAgain')).toBeNull();
  });

  it('a quiz retake refused as resolved is recorded as a lineage refusal naming its predecessor', async () => {
    const partition = openActivityPartition();
    // "Answer again" stored the key the next attempt supersedes (the real flow).
    saveQuizRetakeLineage(partition, { stageId: 'stage-1', sceneId: 'scene-q' }, 'root');
    noteStageOwnership('stage-1', true, {
      isOwner: false,
      learnerDelivery: true,
      learnerKey: 'tp:learner-A',
    });
    useStageStore.setState(quizStage);
    const onRecord = vi.fn();
    const results = await remoteLearnerQuizResults(
      {
        stageId: 'stage-1',
        sceneId: 'scene-q',
        questions: [{ id: 'q1', type: 'single', question: '2 + 2?', options: [] }],
        answers: { q1: ['A'] },
        attemptId: 'root:retry:1',
        learnerKey: 'tp:learner-A',
        onRecord,
      },
      vi.fn(async () =>
        Response.json(
          { error: { code: 'teaching_stage_attempt_resolved', retryable: false } },
          { status: 409 },
        ),
      ) as unknown as typeof fetch,
    );
    expect(results?.every((r) => r.status === 'unavailable')).toBe(true);
    expect(onRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        recorded: false,
        recordState: 'attempt_resolved',
        retryable: false,
        currentSubmissionKey: 'root',
      }),
    );
    expect(loadQuizTerminal(partition, { stageId: 'stage-1', sceneId: 'scene-q' })).toMatchObject({
      recordState: 'attempt_resolved',
      lineage: { state: 'attempt_resolved', currentSubmissionKey: 'root' },
    });
    expect(pendingQuizGrades(partition, { stageId: 'stage-1', sceneId: 'scene-q' })).toEqual([]);
    expect(partition).toBe('tp:learner-A');
  });
});

describe('GT-08: a restored verdict keeps the decision the learner was given', () => {
  it('the evaluator’s code from the record restores the targeted correction (unit)', async () => {
    const partition = openActivityPartition();
    settledAnswer(partition, numeric, grade({ status: 'incorrect', code: 'WRONG_UNIT' }));
    vi.stubGlobal('fetch', readReply({ status: 'incorrect', code: 'WRONG_UNIT' }));
    const host = await render(
      panel(
        numeric,
        vi.fn(async () => null),
      ),
    );
    expect(phaseOf(host)).toBe('evaluated');
    expect(testid(host, 'd1-activity-reenter-hint')).toContain('activity.reenter.unit');
    expect(buttonByText(host, 'activity.tryAgain')).not.toBeNull();
  });

  it('without a code in the record nothing is invented', async () => {
    const partition = openActivityPartition();
    settledAnswer(partition, numeric, grade({ status: 'incorrect' }));
    vi.stubGlobal('fetch', readReply({ status: 'incorrect' }));
    const host = await render(
      panel(
        numeric,
        vi.fn(async () => null),
      ),
    );
    expect(testid(host, 'd1-activity-reenter-hint')).toBeNull();
  });

  it('the rationale is read back by key (never stored), so the remediation survives a reload', async () => {
    const partition = openActivityPartition();
    settledAnswer(
      partition,
      choice,
      grade({ status: 'incorrect', rationale: 'لأن لكل عدد أولي قاسمين فقط.' }),
    );
    expect(Object.values(window.localStorage).join('\n')).not.toContain('قاسمين');
    expect(loadActivityTerminal(partition, 'stage-1', 'scene-1', 'act-c')?.diagnostics).toBe(true);
    const fetchImpl = readReply({
      status: 'incorrect',
      rationale: 'لأن لكل عدد أولي قاسمين فقط.',
    });
    vi.stubGlobal('fetch', fetchImpl);
    const host = await render(
      panel(
        choice,
        vi.fn(async () => null),
      ),
    );
    const read = fetchImpl.mock.calls.find((call) =>
      String(call[0]).endsWith('/learner-submission-reads'),
    );
    expect(read).toBeTruthy();
    expect(JSON.parse(String((read![1] as RequestInit).body))).toMatchObject({
      submissionKey: KEY,
      activityId: 'act-c',
    });
    expect(testid(host, 'd1-activity-remediation')).toContain('قاسمين');
  });

  it('a superseded attempt’s diagnostics are not read back (the server projects none)', async () => {
    const partition = openActivityPartition();
    settledAnswer(
      partition,
      choice,
      grade({ status: 'incorrect', rationale: 'لأن لكل عدد أولي قاسمين فقط.' }),
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          recordState: 'recorded',
          superseded: true,
          currentSubmissionKey: 'act:act-c:2:newer',
          grade: null,
          outcome: null,
        }),
      ) as unknown as typeof fetch,
    );
    const host = await render(
      panel(
        choice,
        vi.fn(async () => null),
      ),
    );
    expect(testid(host, 'd1-activity-remediation')).toBeNull();
  });
});

describe('GT-13: the note claims "shown" only for a device that rendered the feedback', () => {
  const get = (tree: unknown, key: string): unknown =>
    key
      .split('.')
      .reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], tree);

  it('the copy no longer says the feedback was shown when it was only produced', () => {
    for (const [locale, tree] of [
      ['en-US', enUS],
      ['ar-SA', arSA],
    ] as const) {
      const neutral = get(tree, 'quiz.feedbackShownAtSubmission') as string;
      const shown = get(tree, 'quiz.feedbackShownWithAnswer') as string;
      expect(neutral.trim(), locale).not.toBe('');
      expect(shown.trim(), locale).not.toBe('');
      expect(neutral, locale).not.toMatch(/was shown|انعرضت لك/);
      expect(neutral, locale).toMatch(/isn't saved|ما تنحفظ/);
      expect(get(tree, 'activity.lineage.attempt_resolved'), locale).toBeTruthy();
      expect(get(tree, 'quiz.lineage.attempt_resolved'), locale).toBeTruthy();
    }
    expect((get(enUS, 'quiz.feedbackShownAtSubmission') as string).toLowerCase()).not.toContain(
      'shown when',
    );
  });

  it('a restored `given_not_stored` whose text this device never showed uses the neutral note', async () => {
    const partition = openActivityPartition();
    settledAnswer(
      partition,
      numeric,
      grade({ status: 'incorrect', feedbackState: 'given_not_stored' }),
    );
    vi.stubGlobal('fetch', readReply({ status: 'incorrect' }));
    const host = await render(
      panel(
        numeric,
        vi.fn(async () => null),
      ),
    );
    expect(host.textContent).toContain('quiz.feedbackShownAtSubmission');
    expect(host.textContent).not.toContain('quiz.feedbackShownWithAnswer');
  });

  it('a record that says this device showed the text uses the "shown with your answer" note', async () => {
    const partition = openActivityPartition();
    settledAnswer(
      partition,
      numeric,
      grade({ status: 'incorrect', feedbackState: 'given_not_stored' }),
    );
    markFeedbackDisplayed(partition, 'stage-1', 'scene-1', 'act-1');
    expect(loadActivityTerminal(partition, 'stage-1', 'scene-1', 'act-1')?.feedbackDisplayed).toBe(
      true,
    );
    vi.stubGlobal('fetch', readReply({ status: 'incorrect' }));
    const host = await render(
      panel(
        numeric,
        vi.fn(async () => null),
      ),
    );
    expect(host.textContent).toContain('quiz.feedbackShownWithAnswer');
    expect(host.textContent).not.toContain('quiz.feedbackShownAtSubmission');
  });

  it('rendering the feedback text marks the record (a boolean), and the text is never stored', async () => {
    const partition = openActivityPartition();
    const host = await render(
      panel(
        numeric,
        vi.fn(async () =>
          grade({ status: 'incorrect', feedback: 'مراجعة نصية خاصة', feedbackState: 'shown' }),
        ),
      ),
    );
    typeInto(host.querySelector('input')!, '5');
    await act(async () => buttonByText(host, 'activity.submit')!.click());
    expect(testid(host, 'dg5-activity-remote-feedback')).toContain('مراجعة نصية خاصة');
    const record = loadActivityTerminal(partition, 'stage-1', 'scene-1', 'act-1');
    expect(record?.feedbackDisplayed).toBe(true);
    expect(Object.values(window.localStorage).join('\n')).not.toContain('مراجعة نصية خاصة');
    // A replay that rewrites the SAME key's record keeps the displayed fact.
    const liveKey = loadActivityTerminal(partition, 'stage-1', 'scene-1', 'act-1')!.submissionKey;
    saveActivityTerminal(
      partition,
      {
        submissionKey: liveKey,
        ...where,
        activityId: 'act-1',
        outcome: 'answered',
        sync: 'pending',
      },
      grade({ status: 'incorrect', feedbackState: 'given_not_stored' }),
    );
    expect(loadActivityTerminal(partition, 'stage-1', 'scene-1', 'act-1')?.feedbackDisplayed).toBe(
      true,
    );
    // Another answer's record starts without it.
    saveActivityTerminal(
      partition,
      {
        submissionKey: 'act:act-1:2:next',
        ...where,
        activityId: 'act-1',
        outcome: 'answered',
        sync: 'pending',
      },
      grade({ status: 'incorrect', feedbackState: 'given_not_stored' }),
    );
    expect(loadActivityTerminal(partition, 'stage-1', 'scene-1', 'act-1')).not.toHaveProperty(
      'feedbackDisplayed',
    );
  });
});
