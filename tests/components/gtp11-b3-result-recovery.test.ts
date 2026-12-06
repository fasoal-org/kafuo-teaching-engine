// @vitest-environment jsdom

/**
 * GTP fix-plan V1.1 B3 (M05, K3): result recovery on the TE web learner.
 * - The browser reads one of its own submissions back by key through the TE route
 *   (`learner-submission-reads`, the cookie grant's scope); 404
 *   `teaching_stage_submission_unknown` is "unknown", anything else "unavailable".
 */
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/hooks/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key, locale: 'ar-SA', setLocale: () => {} }),
}));

import type { ActivityAction } from '@openmaic/dsl';

import { ActivityPanel } from '@/components/scene-renderers/activity-panel';
import { reduceActivity, startActivity } from '@/lib/interaction/activity-runtime';
import {
  flushPendingActivityOutcomes,
  loadActivityTerminal,
  loadAttemptLedger,
  openActivityPartition,
  pendingActivityOutcomes,
  saveActivityState,
  saveAttemptLedger,
  savePendingOutcome,
  type PendingActivityOutcome,
} from '@/lib/interaction/activity-storage';
import { readLearnerSubmission, type RemoteActivityGrade } from '@/lib/playback/attempt-hold';
import arSA from '@/lib/i18n/locales/ar-SA.json';
import enUS from '@/lib/i18n/locales/en-US.json';

afterEach(() => {
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe('B3 copy: ar-SA and en-US carry every key the restore UI reads', () => {
  const KEYS = [
    'activity.explanationUnavailable',
    'activity.seeThatAttempt',
    'activity.thatAttemptUnavailable',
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

describe('B3 readLearnerSubmission (browser → TE route)', () => {
  it('posts the key, the activity and the bound learner key; reads grade and outcome', async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({
        recordState: 'recorded',
        superseded: false,
        currentSubmissionKey: null,
        grade: null,
        outcome: {
          activityId: 'act-1',
          status: 'correct',
          explanation: 'لأن ٢ + ٣ = ٥',
          recorded: true,
          recordState: 'recorded',
        },
      }),
    ) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
    const result = await readLearnerSubmission(
      {
        stageId: 'stage-1',
        sceneId: 'scene-1',
        submissionKey: 'act:act-1:1:a',
        activityId: 'act-1',
        learnerKey: 'tp:learner-A',
      },
      fetchImpl,
    );
    expect(fetchImpl.mock.calls[0]![0]).toBe('/api/teaching-packages/learner-submission-reads');
    expect(JSON.parse(String((fetchImpl.mock.calls[0]![1] as RequestInit).body))).toEqual({
      stageId: 'stage-1',
      sceneId: 'scene-1',
      submissionKey: 'act:act-1:1:a',
      activityId: 'act-1',
      learnerKey: 'tp:learner-A',
    });
    expect(result).toEqual({
      kind: 'read',
      read: {
        recordState: 'recorded',
        superseded: false,
        currentSubmissionKey: null,
        grade: null,
        outcome: expect.objectContaining({
          status: 'correct',
          explanation: 'لأن ٢ + ٣ = ٥',
          recorded: true,
        }),
      },
    });
  });

  it('404 submission_unknown is unknown; a fault or another refusal is unavailable', async () => {
    const input = { stageId: 'stage-1', sceneId: 'scene-q', submissionKey: 'sub-q' };
    expect(
      await readLearnerSubmission(
        input,
        vi.fn(async () =>
          Response.json({ error: { code: 'teaching_stage_submission_unknown' } }, { status: 404 }),
        ) as unknown as typeof fetch,
      ),
    ).toEqual({ kind: 'unknown' });
    expect(
      await readLearnerSubmission(
        input,
        vi.fn(async () => Response.json({}, { status: 503 })) as unknown as typeof fetch,
      ),
    ).toEqual({ kind: 'unavailable' });
    expect(
      await readLearnerSubmission(
        input,
        vi.fn(async () =>
          Response.json({ error: { code: 'teaching_session_not_found' } }, { status: 404 }),
        ) as unknown as typeof fetch,
      ),
    ).toEqual({ kind: 'unavailable' });
  });
});

// ── B3 (2/2): the sanitized terminal record and the restore fixes ────────────────────────

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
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

const action: ActivityAction = {
  id: 'act-1',
  type: 'activity',
  pattern: 'understanding_check',
  prompt: 'كم ناتج ٢ + ٣؟',
  inputType: 'numeric',
  evaluation: 'deterministic',
};
const KEY = 'act:act-1:1:a';
const where = { stageId: 'stage-1', sceneId: 'scene-1', activityId: 'act-1' };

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

const panel = (gradeRemote = vi.fn(async () => null as RemoteActivityGrade | null)) =>
  createElement(ActivityPanel, {
    event: { id: action.id, sceneId: 'scene-1', action },
    stageId: 'stage-1',
    lecturePaused: true,
    onDone: vi.fn(),
    gradeRemote,
  });

const phaseOf = (host: HTMLElement) =>
  host.querySelector('[data-testid="dg5-activity-panel"]')!.getAttribute('data-phase');
const buttonByText = (host: HTMLElement, text: string) =>
  ([...host.querySelectorAll('button')].find((b) => b.textContent?.includes(text)) ??
    null) as HTMLButtonElement | null;

/** The page closed mid-post: the answer was submitting under KEY. */
function closedWhileSubmitting(partition: string): void {
  const now = Date.now();
  saveAttemptLedger(partition, 'stage-1', 'scene-1', 'act-1', {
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
}

/** The stage-level flush (no panel mounted) settles KEY with `reply`. */
async function flushedWith(partition: string, reply: RemoteActivityGrade): Promise<void> {
  const entry: PendingActivityOutcome = {
    submissionKey: KEY,
    ...where,
    outcome: 'answered',
    response: '5',
    sync: 'pending',
  };
  savePendingOutcome(partition, entry);
  await flushPendingActivityOutcomes('stage-1', async () => reply);
}

const readReply = (body: unknown, status = 200) =>
  vi.fn(async () => Response.json(body, { status })) as unknown as typeof fetch &
    ReturnType<typeof vi.fn>;

describe('B3 activity: restore from the terminal record or the read', () => {
  it('the flush keeps a sanitized terminal record (no response, no explanation)', async () => {
    const partition = openActivityPartition();
    await flushedWith(partition, grade({ status: 'incorrect', explanation: 'السبب' }));
    const stored = JSON.stringify({ ...window.localStorage });
    expect(stored).toContain(KEY);
    expect(stored).toContain('incorrect');
    expect(stored).not.toContain('السبب');
    expect(pendingActivityOutcomes(partition, { stageId: 'stage-1' })).toEqual([]);
  });

  it('a persisted submitting state whose post the flush recorded restores evaluated, not answering', async () => {
    const partition = openActivityPartition();
    closedWhileSubmitting(partition);
    await flushedWith(partition, grade({ status: 'incorrect' }));
    const fetchImpl = readReply({});
    vi.stubGlobal('fetch', fetchImpl);
    const host = await render(panel());
    expect(phaseOf(host)).toBe('evaluated');
    expect(host.textContent).toContain('activity.feedback.incorrect');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  // GTP fix-plan V1.1 B-review minor 4: the terminal record keeps the K4 feedback state (one
  // parser: a sent state wins; an old backend's `feedbackAvailable: false` maps to
  // `given_not_stored`), never a derived `replay`, and the restore uses it: the verdict comes
  // back with "the feedback was shown when you answered".
  it('B-review minor 4: the record keeps feedbackState (no replay); the restore says shown at submission', async () => {
    for (const reply of [
      grade({ status: 'incorrect', feedbackState: 'given_not_stored' }),
      grade({ status: 'incorrect', feedbackAvailable: false }),
    ]) {
      window.localStorage.clear();
      const partition = openActivityPartition();
      closedWhileSubmitting(partition);
      await flushedWith(partition, reply);
      const record = loadActivityTerminal(partition, 'stage-1', 'scene-1', 'act-1');
      expect(record?.feedbackState).toBe('given_not_stored');
      expect(record).not.toHaveProperty('replay');
      vi.stubGlobal('fetch', readReply({}));
      const host = await render(panel());
      expect(phaseOf(host)).toBe('evaluated');
      expect(host.textContent).toContain('quiz.feedbackShownAtSubmission');
      for (const root of roots.splice(0)) act(() => root.unmount());
    }
  });

  it('a persisted submitting state with no entry and no record restores pending and resolves through the read', async () => {
    const partition = openActivityPartition();
    closedWhileSubmitting(partition);
    const fetchImpl = readReply({
      recordState: 'recorded',
      superseded: false,
      currentSubmissionKey: null,
      grade: null,
      outcome: { activityId: 'act-1', status: 'correct', recorded: true },
    });
    vi.stubGlobal('fetch', fetchImpl);
    const host = await render(panel());
    expect(fetchImpl.mock.calls[0]![0]).toBe('/api/teaching-packages/learner-submission-reads');
    expect(JSON.parse(String((fetchImpl.mock.calls[0]![1] as RequestInit).body))).toMatchObject({
      submissionKey: KEY,
      activityId: 'act-1',
    });
    expect(phaseOf(host)).toBe('evaluated');
    expect(host.textContent).toContain('activity.feedback.correct');
  });

  it('…and an unknown key (another session) is answered again', async () => {
    const partition = openActivityPartition();
    closedWhileSubmitting(partition);
    vi.stubGlobal(
      'fetch',
      readReply({ error: { code: 'teaching_stage_submission_unknown' } }, 404),
    );
    const host = await render(panel());
    expect(phaseOf(host)).toBe('answering');
    expect(loadAttemptLedger(partition, 'stage-1', 'scene-1', 'act-1').currentKey).toBeNull();
  });

  it('an invalid reply that arrives after unmount rolls the ordinal back', async () => {
    const partition = openActivityPartition();
    let answerWith!: (reply: RemoteActivityGrade) => void;
    const gradeRemote = vi.fn(
      () =>
        new Promise<RemoteActivityGrade | null>((resolve) => {
          answerWith = resolve;
        }),
    );
    const host = await render(panel(gradeRemote));
    const input = host.querySelector('input')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      setter.call(input, '5');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => buttonByText(host, 'activity.submit')!.click());
    expect(loadAttemptLedger(partition, 'stage-1', 'scene-1', 'act-1').attempts).toBe(1);
    for (const root of roots.splice(0)) act(() => root.unmount());
    await act(async () => {
      answerWith(grade({ status: 'invalid', recorded: false, recordState: 'failed' }));
    });
    expect(loadAttemptLedger(partition, 'stage-1', 'scene-1', 'act-1')).toMatchObject({
      attempts: 0,
      currentKey: null,
    });
  });

  it('a lineage refusal settled by the flush (no panel) still shows its note and answer again', async () => {
    const partition = openActivityPartition();
    closedWhileSubmitting(partition);
    await flushedWith(
      partition,
      grade({
        status: null,
        code: 'teaching_stage_answered_elsewhere',
        recorded: false,
        retryable: false,
        recordState: 'failed',
      }),
    );
    vi.stubGlobal('fetch', readReply({}));
    const host = await render(panel());
    expect(
      host.querySelector('[data-testid="dg5-activity-lineage"]')?.getAttribute('data-lineage'),
    ).toBe('answered_elsewhere');
    expect(buttonByText(host, 'activity.answerAgain')).not.toBeNull();
  });

  it('the explanation is fetched through the read only when the learner opens it', async () => {
    const partition = openActivityPartition();
    closedWhileSubmitting(partition);
    await flushedWith(partition, grade({ status: 'correct' }));
    const fetchImpl = readReply({
      recordState: 'recorded',
      superseded: false,
      currentSubmissionKey: null,
      grade: null,
      outcome: { activityId: 'act-1', status: 'correct', explanation: 'لأن ٢ + ٣ = ٥' },
    });
    vi.stubGlobal('fetch', fetchImpl);
    const host = await render(panel());
    expect(fetchImpl).not.toHaveBeenCalled();
    await act(async () => buttonByText(host, 'activity.showExplanation')!.click());
    await act(async () => {});
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain('لأن ٢ + ٣ = ٥');
    expect(JSON.stringify({ ...window.localStorage })).not.toContain('لأن ٢ + ٣ = ٥');
  });

  it('answered elsewhere: "see that attempt" reads it by the original key', async () => {
    const partition = openActivityPartition();
    closedWhileSubmitting(partition);
    await flushedWith(
      partition,
      grade({
        status: null,
        code: 'teaching_stage_answered_elsewhere',
        recorded: false,
        retryable: false,
        recordState: 'failed',
      }),
    );
    const fetchImpl = readReply({
      recordState: 'recorded',
      superseded: false,
      currentSubmissionKey: null,
      grade: null,
      outcome: { activityId: 'act-1', status: 'incorrect', recorded: true },
    });
    vi.stubGlobal('fetch', fetchImpl);
    const host = await render(panel());
    await act(async () => buttonByText(host, 'activity.seeThatAttempt')!.click());
    await act(async () => {});
    expect(JSON.parse(String((fetchImpl.mock.calls[0]![1] as RequestInit).body))).toMatchObject({
      submissionKey: KEY,
    });
    expect(host.querySelector('[data-testid="dg5-activity-that-attempt"]')?.textContent).toContain(
      'activity.feedback.incorrect',
    );
  });
});
