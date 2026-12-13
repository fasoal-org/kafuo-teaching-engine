// @vitest-environment jsdom

/**
 * GTP fix-plan V1.1 B4 (K2, K6; I-1, R3-06): retake lineage on the TE web learner.
 * - "Answer again" is a real action: the retake takes a new submission key and carries the
 *   old one as `supersedesSubmissionKey` (the lineage's newest key on
 *   `teaching_stage_attempt_already_superseded`), on every post of it (first, retries,
 *   reload). Nothing is superseded or graded again automatically.
 * - The lineage refusals (`answered_elsewhere`, `attempt_superseded`,
 *   `attempt_already_superseded`) are never retried and never graded locally.
 * - A late reply for a retired (superseded or replaced) key neither revives nor rewrites
 *   its outbox entry.
 */
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/hooks/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key, locale: 'ar-SA', setLocale: () => {} }),
}));

import type { ActivityAction } from '@openmaic/dsl';

import { ActivityPanel } from '@/components/scene-renderers/activity-panel';
import arSA from '@/lib/i18n/locales/ar-SA.json';
import enUS from '@/lib/i18n/locales/en-US.json';
import {
  openActivityPartition,
  pendingActivityOutcomes,
  removeUncertainActivityOutcomes,
  savePendingOutcome,
  sendActivityOutcome,
  type ActivityOutcomeSend,
  type PendingActivityOutcome,
} from '@/lib/interaction/activity-storage';
import {
  gradeLearnerQuizResponse,
  recordActivityOutcome,
  type RemoteActivityGrade,
} from '@/lib/playback/attempt-hold';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
const COOKIE = 'teaching_package_learner_key';

beforeEach(() => {
  document.cookie = `${COOKIE}=${encodeURIComponent('tp:learner-A')}; path=/`;
});

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.innerHTML = '';
  window.localStorage.clear();
  vi.restoreAllMocks();
  document.cookie = `${COOKIE}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
});

async function render(node: ReactElement): Promise<HTMLElement> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(node));
  return host;
}

function typeInto(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function buttonByText(host: HTMLElement, text: string): HTMLButtonElement | null {
  return ([...host.querySelectorAll('button')].find((b) => b.textContent?.includes(text)) ??
    null) as HTMLButtonElement | null;
}

const learnerAction: ActivityAction = {
  id: 'act-1',
  type: 'activity',
  pattern: 'understanding_check',
  prompt: 'كم ناتج ٢ + ٣؟',
  inputType: 'numeric',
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

const lineageRefusal = (code: string, currentSubmissionKey?: string): RemoteActivityGrade => ({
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
type GradeRemote = (input: GradeInput) => Promise<RemoteActivityGrade | null>;

const panel = (gradeRemote: GradeRemote) =>
  createElement(ActivityPanel, {
    event: { id: learnerAction.id, sceneId: 'scene-1', action: learnerAction },
    stageId: 'stage-1',
    lecturePaused: true,
    onDone: vi.fn(),
    gradeRemote,
  });

const phaseOf = (host: HTMLElement) =>
  host.querySelector('[data-testid="dg5-activity-panel"]')!.getAttribute('data-phase');
const lineageOf = (host: HTMLElement) =>
  host.querySelector('[data-testid="dg5-activity-lineage"]')?.getAttribute('data-lineage') ?? null;
const outbox = () => pendingActivityOutcomes(openActivityPartition(), { stageId: 'stage-1' });

async function answer(host: HTMLElement, value: string): Promise<void> {
  typeInto(host.querySelector('input')!, value);
  await act(async () => buttonByText(host, 'activity.submit')!.click());
}

describe('B4 activity panel: a real "answer again"', () => {
  it('answered elsewhere: never retried or graded locally; answer again supersedes the key', async () => {
    const gradeRemote = vi.fn<GradeRemote>(async () =>
      lineageRefusal('teaching_stage_answered_elsewhere'),
    );
    const host = await render(panel(gradeRemote));
    await answer(host, '5');
    const first = gradeRemote.mock.calls[0]![0];
    expect(first.supersedesSubmissionKey).toBeUndefined();
    expect(lineageOf(host)).toBe('answered_elsewhere');
    // Not graded locally: no verdict, never "correct".
    expect(phaseOf(host)).toBe('grading_unavailable');
    // The refused entry is not retried (online, remount).
    await act(async () => window.dispatchEvent(new Event('online')));
    expect(gradeRemote).toHaveBeenCalledTimes(1);

    gradeRemote.mockImplementation(async () => grade());
    await act(async () => buttonByText(host, 'activity.answerAgain')!.click());
    expect(phaseOf(host)).toBe('answering');
    expect(lineageOf(host)).toBeNull();
    // The refused entry is retired with the action.
    expect(outbox()).toEqual([]);
    await answer(host, '5');
    const retake = gradeRemote.mock.calls[1]![0];
    expect(retake.submissionKey).not.toBe(first.submissionKey);
    expect(retake.supersedesSubmissionKey).toBe(first.submissionKey);
    expect(phaseOf(host)).toBe('evaluated');
  });

  it('already superseded: answer again supersedes the lineage’s current key, also across a reload', async () => {
    const gradeRemote = vi.fn<GradeRemote>(async () =>
      lineageRefusal('teaching_stage_attempt_already_superseded', 'act:act-1:9:other'),
    );
    const host = await render(panel(gradeRemote));
    await answer(host, '5');
    expect(lineageOf(host)).toBe('already_superseded');
    await act(async () => buttonByText(host, 'activity.answerAgain')!.click());
    // Reload between "answer again" and the new answer: the lineage is kept.
    for (const root of roots.splice(0)) act(() => root.unmount());
    gradeRemote.mockImplementation(async () => null);
    const again = await render(panel(gradeRemote));
    expect(phaseOf(again)).toBe('answering');
    await answer(again, '5');
    const retake = gradeRemote.mock.calls[1]![0];
    expect(retake.supersedesSubmissionKey).toBe('act:act-1:9:other');
    // No answer: kept pending; the retry posts the same body (lineage included).
    expect(outbox()).toEqual([
      expect.objectContaining({
        submissionKey: retake.submissionKey,
        supersedesSubmissionKey: 'act:act-1:9:other',
        sync: 'pending',
      }),
    ]);
    await act(async () => window.dispatchEvent(new Event('online')));
    expect(gradeRemote.mock.calls[2]![0]).toEqual(retake);
  });

  // GTP fix-plan V1.1 B-review minor 3: a "superseded" refusal names no newer key; answering
  // again must supersede the lineage's CURRENT key, read by key (K3), never the refused key
  // (which the backend would refuse again as already superseded: a double 409).
  it('B-review minor 3: superseded: answer again supersedes the current key from the K3 read', async () => {
    const gradeRemote = vi.fn<GradeRemote>(async () =>
      lineageRefusal('teaching_stage_attempt_superseded'),
    );
    const host = await render(panel(gradeRemote));
    await answer(host, '5');
    const first = gradeRemote.mock.calls[0]![0];
    expect(lineageOf(host)).toBe('superseded');
    const read = vi.fn(async (_url: string, _init?: RequestInit) =>
      Response.json({
        recordState: 'recorded',
        superseded: true,
        currentSubmissionKey: 'act:act-1:7:newest',
        grade: null,
        outcome: null,
      }),
    );
    vi.stubGlobal('fetch', read);
    await act(async () => buttonByText(host, 'activity.answerAgain')!.click());
    await act(async () => {});
    expect(JSON.parse(String((read.mock.calls[0]![1] as RequestInit).body))).toMatchObject({
      submissionKey: first.submissionKey,
    });
    gradeRemote.mockImplementation(async () => grade());
    await answer(host, '5');
    expect(gradeRemote.mock.calls[1]![0].supersedesSubmissionKey).toBe('act:act-1:7:newest');
    vi.unstubAllGlobals();
  });

  it('not confirmed (K6): the answer-again note has the action; the retake supersedes the unconfirmed key', async () => {
    const uncertain = grade({
      status: null,
      recorded: false,
      retryable: true,
      recordState: 'uncertain',
    });
    const gradeRemote = vi.fn<GradeRemote>(async () => uncertain);
    const host = await render(panel(gradeRemote));
    await answer(host, '5');
    const first = gradeRemote.mock.calls[0]![0];
    expect(buttonByText(host, 'activity.answerAgain')).toBeNull();
    // Older than 24 h: the calm answer-again note, now with the action.
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 25 * 60 * 60 * 1000);
    for (const root of roots.splice(0)) act(() => root.unmount());
    const again = await render(panel(gradeRemote));
    await act(async () => {});
    expect(
      again.querySelector('[data-testid="dg5-activity-sync"]')?.getAttribute('data-sync'),
    ).toBe('uncertain');
    gradeRemote.mockImplementation(async () => grade());
    const calls = gradeRemote.mock.calls.length;
    await act(async () => buttonByText(again, 'activity.answerAgain')!.click());
    // The unconfirmed entry is retired (never retried again).
    expect(outbox()).toEqual([]);
    await answer(again, '5');
    const retake = gradeRemote.mock.calls[calls]![0];
    expect(retake.submissionKey).not.toBe(first.submissionKey);
    expect(retake.supersedesSubmissionKey).toBe(first.submissionKey);
  });
});

describe('B4 outbox: lineage travels with the entry; a late reply for a retired key is dropped', () => {
  const entry = (overrides: Partial<PendingActivityOutcome> = {}): PendingActivityOutcome => ({
    submissionKey: 'act:act-1:1:a',
    stageId: 'stage-1',
    sceneId: 'scene-1',
    activityId: 'act-1',
    outcome: 'answered',
    response: '5',
    sync: 'pending',
    ...overrides,
  });

  it('a stored retake keeps supersedesSubmissionKey and every send posts it', async () => {
    const partition = openActivityPartition();
    const retake = entry({
      submissionKey: 'act:act-1:2:b',
      supersedesSubmissionKey: 'act:act-1:1:a',
    });
    savePendingOutcome(partition, retake);
    expect(outbox()).toEqual([retake]);
    const send = vi.fn<ActivityOutcomeSend>(async () => null);
    await sendActivityOutcome(partition, outbox()[0]!, send);
    expect(send.mock.calls[0]![0]).toMatchObject({
      submissionKey: 'act:act-1:2:b',
      supersedesSubmissionKey: 'act:act-1:1:a',
    });
  });

  it('a reply that arrives after its entry was retired never revives or rewrites it', async () => {
    const partition = openActivityPartition();
    for (const reply of [
      { recorded: false, retryable: false },
      { recorded: false, retryable: true, recordState: 'uncertain' },
    ]) {
      const retired = entry({ recordState: 'uncertain' });
      savePendingOutcome(partition, retired);
      let answerWith!: (value: typeof reply) => void;
      const send: ActivityOutcomeSend = () =>
        new Promise((resolve) => {
          answerWith = resolve;
        });
      const posted = sendActivityOutcome(partition, retired, send);
      // The learner answered again: the unconfirmed entry is retired.
      removeUncertainActivityOutcomes(partition, {
        stageId: 'stage-1',
        sceneId: 'scene-1',
        activityId: 'act-1',
      });
      expect(outbox()).toEqual([]);
      answerWith(reply);
      await posted;
      expect(outbox()).toEqual([]);
    }
  });
});

describe('B4 attempt-hold: lineage refusals', () => {
  const refusing = (code: string, currentSubmissionKey?: string) =>
    vi.fn(async () =>
      Response.json(
        {
          error: {
            code,
            retryable: false,
            ...(currentSubmissionKey ? { currentSubmissionKey } : {}),
          },
        },
        { status: 409 },
      ),
    ) as unknown as typeof fetch & ReturnType<typeof vi.fn>;

  it('an activity outcome: unrecorded, not retryable, the code and the current key; the retake posts its lineage', async () => {
    const fetchImpl = refusing('teaching_stage_attempt_already_superseded', 'act:act-1:9:other');
    expect(
      await recordActivityOutcome(
        {
          stageId: 'stage-1',
          sceneId: 'scene-1',
          activityId: 'act-1',
          outcome: 'answered',
          response: '5',
          submissionKey: 'act:act-1:2:b',
          supersedesSubmissionKey: 'act:act-1:1:a',
        },
        fetchImpl,
      ),
    ).toMatchObject({
      code: 'teaching_stage_attempt_already_superseded',
      currentSubmissionKey: 'act:act-1:9:other',
      recorded: false,
      retryable: false,
    });
    expect(JSON.parse(String((fetchImpl.mock.calls[0]![1] as RequestInit).body))).toMatchObject({
      supersedesSubmissionKey: 'act:act-1:1:a',
    });
  });

  it('a quiz grade reports the lineage refusal', async () => {
    const elsewhere = await gradeLearnerQuizResponse(
      { stageId: 'stage-1', sceneId: 'scene-q', answers: {}, submissionKey: 'k' },
      refusing('teaching_stage_answered_elsewhere'),
    );
    expect(elsewhere.lineage).toEqual({ state: 'answered_elsewhere', currentSubmissionKey: null });
    const already = await gradeLearnerQuizResponse(
      { stageId: 'stage-1', sceneId: 'scene-q', answers: {}, submissionKey: 'k' },
      refusing('teaching_stage_attempt_already_superseded', 'k:3'),
    );
    expect(already.lineage).toEqual({ state: 'already_superseded', currentSubmissionKey: 'k:3' });
    const superseded = await gradeLearnerQuizResponse(
      { stageId: 'stage-1', sceneId: 'scene-q', answers: {}, submissionKey: 'k' },
      refusing('teaching_stage_attempt_superseded'),
    );
    expect(superseded.lineage).toEqual({ state: 'superseded', currentSubmissionKey: null });
  });
});

describe('B4 copy: ar-SA and en-US carry every key the lineage UI reads', () => {
  const KEYS = [
    'activity.answerAgain',
    'activity.lineage.answered_elsewhere',
    'activity.lineage.superseded',
    'activity.lineage.already_superseded',
    'quiz.answerAgain',
    'quiz.lineage.answered_elsewhere',
    'quiz.lineage.superseded',
    'quiz.lineage.already_superseded',
  ];
  const get = (tree: unknown, key: string): unknown =>
    key
      .split('.')
      .reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], tree);
  it.each([
    ['en-US', enUS],
    ['ar-SA', arSA],
  ])('%s', (_locale, tree) => {
    for (const key of KEYS) {
      expect(typeof get(tree, key), key).toBe('string');
      expect((get(tree, key) as string).trim(), key).not.toBe('');
    }
  });
});
