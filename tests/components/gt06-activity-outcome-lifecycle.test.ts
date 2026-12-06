// @vitest-environment jsdom

/**
 * GTP remediation GT-06 (TE half, contract delta D1/D2): the activity outcome lifecycle.
 * - Every outcome post (answered, timed_out, skipped) carries a stable `submissionKey`,
 *   created once per logical submission, stored in the learner's partition and reused on
 *   every retry with exactly the same payload.
 * - `recorded: false` (or a failed post) is PENDING SYNC: shown as "not saved yet", never as
 *   recorded, and retried on reload, on reconnect and when the scene is left. The lecture may
 *   still continue (UI continuation is separate from recording).
 * - A failed skip or time-out is retried, never dropped (audit probe c).
 * - An unrecorded result is not restored as finished-and-saved (audit probe b).
 * - A definitive refusal (`retryable: false`) is not retried automatically and is shown as
 *   not saved.
 */
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/hooks/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key, locale: 'ar-SA', setLocale: () => {} }),
}));

import type { ActivityAction } from '@openmaic/dsl';

import { ActivityPanel } from '@/components/scene-renderers/activity-panel';
import * as activityStorage from '@/lib/interaction/activity-storage';
import { recordActivityOutcome, type RemoteActivityGrade } from '@/lib/playback/attempt-hold';

/** The learner's pending outbox for stage-1 (read through the module namespace). */
const pendingOfStage = (stageId: string) => {
  const storage = activityStorage as unknown as {
    openActivityPartition: () => string;
    pendingActivityOutcomes: (partition: string, filter: { stageId: string }) => unknown[];
  };
  return storage.pendingActivityOutcomes(storage.openActivityPartition(), { stageId });
};

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
const COOKIE = 'teaching_package_learner_key';

beforeEach(() => {
  document.cookie = `${COOKIE}=${encodeURIComponent('tp:learner-A')}; path=/`;
});

function unmountAll(): void {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.innerHTML = '';
}

afterEach(() => {
  unmountAll();
  window.localStorage.clear();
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

function buttonByText(host: HTMLElement, text: string): HTMLButtonElement {
  const button = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(text));
  if (!button) throw new Error(`no button ${text}`);
  return button as HTMLButtonElement;
}

/** A learner delivery: the key is stripped. */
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

type GradeRemote = (input: {
  activityId: string;
  outcome: 'answered' | 'timed_out' | 'skipped';
  response?: string;
  submissionKey: string;
}) => Promise<RemoteActivityGrade | null>;

const panel = (gradeRemote: GradeRemote) =>
  createElement(ActivityPanel, {
    event: { id: learnerAction.id, sceneId: 'scene-1', action: learnerAction },
    stageId: 'stage-1',
    lecturePaused: true,
    onDone: vi.fn(),
    gradeRemote,
  });

const syncOf = (host: HTMLElement) =>
  host.querySelector('[data-testid="dg5-activity-sync"]')?.getAttribute('data-sync') ?? null;

const phaseOf = (host: HTMLElement) =>
  host.querySelector('[data-testid="dg5-activity-panel"]')!.getAttribute('data-phase');

describe('GT-06 activity outcome lifecycle', () => {
  it('an answer carries a stable submission key; a failed post is retried with the same key and payload', async () => {
    const gradeRemote = vi.fn<GradeRemote>(async () => null);
    const host = await render(panel(gradeRemote));
    typeInto(host.querySelector('input')!, '5');
    await act(async () => buttonByText(host, 'activity.submit').click());
    expect(gradeRemote).toHaveBeenCalledTimes(1);
    const first = gradeRemote.mock.calls[0]![0];
    expect(first).toMatchObject({ activityId: 'act-1', outcome: 'answered', response: '5' });
    expect(first.submissionKey).toMatch(/^act:act-1:1:[A-Za-z0-9_-]+$/);
    expect(first.submissionKey.length).toBeLessThanOrEqual(200);
    // Continuation is allowed, but the result is not saved yet.
    expect(phaseOf(host)).toBe('grading_unavailable');
    expect(syncOf(host)).toBe('pending');

    // Reconnect: the same submission, the same key, the same payload.
    gradeRemote.mockImplementation(async () => grade({ status: 'correct' }));
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    expect(gradeRemote).toHaveBeenCalledTimes(2);
    expect(gradeRemote.mock.calls[1]![0]).toEqual(first);
    expect(syncOf(host)).toBeNull();
    // The late authoritative verdict replaces "grading unavailable".
    expect(phaseOf(host)).toBe('evaluated');
  });

  it('probe (b): an unrecorded result is pending sync, and a reload retries it instead of restoring it as finished', async () => {
    const gradeRemote = vi.fn<GradeRemote>(async () =>
      grade({ status: 'correct', recorded: false, retryable: true, recordState: 'uncertain' }),
    );
    const host = await render(panel(gradeRemote));
    typeInto(host.querySelector('input')!, '5');
    await act(async () => buttonByText(host, 'activity.submit').click());
    expect(phaseOf(host)).toBe('evaluated');
    const shownBeforeReload = syncOf(host);
    const key = gradeRemote.mock.calls[0]![0].submissionKey;

    // Leaving the scene retries (the post is still unrecorded); then a reload retries again
    // with the same key, and once recorded the pending state is gone.
    unmountAll();
    await act(async () => {});
    const afterLeave = gradeRemote.mock.calls.length;
    gradeRemote.mockImplementation(async () => grade({ status: 'correct' }));
    const again = await render(panel(gradeRemote));
    expect(gradeRemote.mock.calls.length).toBe(3);
    expect(afterLeave).toBe(2);
    expect(gradeRemote.mock.calls[2]![0]).toEqual({
      activityId: 'act-1',
      outcome: 'answered',
      response: '5',
      submissionKey: key,
    });
    expect(shownBeforeReload).toBe('pending');
    expect(syncOf(again)).toBeNull();
    expect(pendingOfStage('stage-1')).toEqual([]);
  });

  it('probe (c): a failed skip is retried after a reload with the same key, never suppressed', async () => {
    const gradeRemote = vi.fn<GradeRemote>(async () => null);
    const host = await render(panel(gradeRemote));
    await act(async () => buttonByText(host, 'activity.skip').click());
    expect(gradeRemote).toHaveBeenCalledTimes(1);
    const skipped = gradeRemote.mock.calls[0]![0];
    expect(skipped).toMatchObject({ activityId: 'act-1', outcome: 'skipped' });
    expect(skipped.response).toBeUndefined();
    const shownBeforeReload = syncOf(host);

    unmountAll();
    await act(async () => {});
    const calls = gradeRemote.mock.calls.length;
    gradeRemote.mockImplementation(async () => grade({ status: 'unanswered' }));
    const again = await render(panel(gradeRemote));
    expect(gradeRemote.mock.calls.length).toBe(calls + 1);
    expect(gradeRemote.mock.calls.at(-1)![0]).toEqual(skipped);
    expect(phaseOf(again)).toBe('skipped');
    expect(shownBeforeReload).toBe('pending');
    expect(syncOf(again)).toBeNull();
  });

  it('a recorded skip is not posted again after a reload', async () => {
    const gradeRemote = vi.fn<GradeRemote>(async () => grade({ status: 'unanswered' }));
    const host = await render(panel(gradeRemote));
    await act(async () => buttonByText(host, 'activity.skip').click());
    expect(syncOf(host)).toBeNull();
    unmountAll();
    await render(panel(gradeRemote));
    expect(gradeRemote).toHaveBeenCalledTimes(1);
  });

  it('a definitive refusal is shown as not saved and not retried automatically', async () => {
    const gradeRemote = vi.fn<GradeRemote>(async () =>
      grade({ status: null, recorded: false, retryable: false, recordState: 'failed' }),
    );
    const host = await render(panel(gradeRemote));
    typeInto(host.querySelector('input')!, '5');
    await act(async () => buttonByText(host, 'activity.submit').click());
    expect(syncOf(host)).toBe('failed');
    // A failed entry is never retried: the learner's response is not kept.
    const failedEntries = pendingOfStage('stage-1') as Array<Record<string, unknown>>;
    expect(failedEntries).toHaveLength(1);
    expect(failedEntries[0]).toMatchObject({ outcome: 'answered', sync: 'failed' });
    expect('response' in failedEntries[0]!).toBe(false);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    unmountAll();
    await render(panel(gradeRemote));
    expect(gradeRemote).toHaveBeenCalledTimes(1);
  });

  it('the stage-level flush posts every pending outcome of the stage with its own key', async () => {
    const failing = vi.fn<GradeRemote>(async () => null);
    const host = await render(panel(failing));
    await act(async () => buttonByText(host, 'activity.skip').click());
    const key = failing.mock.calls[0]![0].submissionKey;
    unmountAll();
    await act(async () => {});

    const { flushPendingActivityOutcomes } = activityStorage as unknown as {
      flushPendingActivityOutcomes: (
        stageId: string,
        send: (input: Record<string, unknown>) => Promise<RemoteActivityGrade | null>,
      ) => Promise<void>;
    };
    const send = vi.fn(async (_input: Record<string, unknown>) => grade({ status: 'unanswered' }));
    await flushPendingActivityOutcomes('stage-1', send);
    expect(send).toHaveBeenCalledWith({
      sceneId: 'scene-1',
      activityId: 'act-1',
      outcome: 'skipped',
      submissionKey: key,
    });
    expect(pendingOfStage('stage-1')).toEqual([]);
    // Another stage's flush sends nothing.
    send.mockClear();
    await flushPendingActivityOutcomes('stage-2', send);
    expect(send).not.toHaveBeenCalled();
  });

  // GTP remediation I-1 + challenge fix 2: the backend's 409
  // `teaching_stage_quiz_outcome_uncertain` (a slow worker may still finish) is pending under
  // the same key, retried, never failed or recorded; a new answer takes a new key.
  const refusal = (code: string, extra: Record<string, unknown> = {}) =>
    Response.json({ error: { code, ...extra } }, { status: 409 });
  const realRemote = (fetchImpl: ReturnType<typeof vi.fn>): GradeRemote => {
    return (input) =>
      recordActivityOutcome(
        { stageId: 'stage-1', sceneId: 'scene-1', ...input },
        fetchImpl as unknown as typeof fetch,
      );
  };
  const bodyOf = (fetchImpl: ReturnType<typeof vi.fn>, call: number) =>
    JSON.parse(String((fetchImpl.mock.calls[call]![1] as RequestInit).body));

  // Challenge fix 2 (lead decision, reverses follow-up 2): uncertain means a slow worker may
  // still finish; the entry stays PENDING under the same key with its payload, is retried on
  // reconnect and reload (no timer), shows the calm pending note, never failed or recorded.
  it('challenge fix 2: an uncertain 409 stays pending with the same key and payload and is retried; a new answer takes a new key and replaces it', async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      refusal('teaching_stage_quiz_outcome_uncertain', { recordState: 'uncertain' }),
    );
    const host = await render(panel(realRemote(fetchImpl)));
    typeInto(host.querySelector('input')!, '5');
    await act(async () => buttonByText(host, 'activity.submit').click());
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const first = bodyOf(fetchImpl, 0);
    const firstKey = first.submissionKey;
    expect(firstKey).toMatch(/^act:act-1:1:/);
    expect(syncOf(host)).toBe('pending');
    const entries = pendingOfStage('stage-1') as Array<Record<string, unknown>>;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      submissionKey: firstKey,
      sync: 'pending',
      response: '5',
      recordState: 'uncertain',
    });

    // A reconnect posts it again: the same key and payload.
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(bodyOf(fetchImpl, 1)).toEqual(first);
    expect(syncOf(host)).toBe('pending');

    // A new answer (the activity presented fresh) takes a NEW key; the uncertain entry goes.
    unmountAll();
    activityStorage.clearActivityState(
      activityStorage.openActivityPartition(),
      'stage-1',
      'scene-1',
      'act-1',
    );
    // The first key stays uncertain; a new key is recorded.
    fetchImpl.mockImplementation(async (_url, init) =>
      JSON.parse(String(init?.body)).submissionKey === firstKey
        ? refusal('teaching_stage_quiz_outcome_uncertain', { recordState: 'uncertain' })
        : Response.json({
            activityId: 'act-1',
            status: 'correct',
            recorded: true,
            retryable: false,
          }),
    );
    const fresh = await render(panel(realRemote(fetchImpl)));
    // The reload retried the first key with its own payload; it is still pending.
    const keys = () => fetchImpl.mock.calls.map((_, call) => bodyOf(fetchImpl, call).submissionKey);
    expect(
      keys()
        .slice(2)
        .every((key) => key === firstKey),
    ).toBe(true);
    expect(pendingOfStage('stage-1')).toEqual([
      expect.objectContaining({ submissionKey: firstKey, sync: 'pending', response: '5' }),
    ]);
    typeInto(fresh.querySelector('input')!, '6');
    await act(async () => buttonByText(fresh, 'activity.submit').click());
    const secondKey = keys().at(-1)!;
    expect(secondKey).toMatch(/^act:act-1:2:/);
    expect(secondKey).not.toBe(firstKey);
    expect(bodyOf(fetchImpl, keys().length - 1).response).toBe('6');
    expect(pendingOfStage('stage-1')).toEqual([]);
    expect(syncOf(fresh)).toBeNull();
  });

  it('challenge fix 2: an uncertain activity outcome resolves to recorded on a same-key retry', async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      refusal('teaching_stage_quiz_outcome_uncertain', { recordState: 'uncertain' }),
    );
    const host = await render(panel(realRemote(fetchImpl)));
    typeInto(host.querySelector('input')!, '5');
    await act(async () => buttonByText(host, 'activity.submit').click());
    fetchImpl.mockImplementation(async () =>
      Response.json({ activityId: 'act-1', status: 'correct', recorded: true, retryable: false }),
    );
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    expect(bodyOf(fetchImpl, 1)).toEqual(bodyOf(fetchImpl, 0));
    expect(syncOf(host)).toBeNull();
    expect(phaseOf(host)).toBe('evaluated');
    expect(pendingOfStage('stage-1')).toEqual([]);
  });

  it('I-1: a 409 in progress is transient: pending with the same key and response, retried, never failed', async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      refusal('teaching_stage_quiz_in_progress'),
    );
    const host = await render(panel(realRemote(fetchImpl)));
    typeInto(host.querySelector('input')!, '5');
    await act(async () => buttonByText(host, 'activity.submit').click());
    const first = bodyOf(fetchImpl, 0);
    expect(syncOf(host)).toBe('pending');
    expect(pendingOfStage('stage-1')).toEqual([
      expect.objectContaining({
        submissionKey: first.submissionKey,
        sync: 'pending',
        response: '5',
      }),
    ]);

    fetchImpl.mockImplementation(async () =>
      Response.json({ activityId: 'act-1', status: 'correct', recorded: true, retryable: false }),
    );
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(bodyOf(fetchImpl, 1)).toEqual(first);
    expect(syncOf(host)).toBeNull();
    expect(phaseOf(host)).toBe('evaluated');
  });

  it('I-1 + challenge fix 2: the mapper: uncertain and in progress are retryable, a key conflict is definitive', async () => {
    const answer = (body: unknown, status: number) =>
      vi.fn(async () => Response.json(body, { status })) as unknown as typeof fetch;
    const input = {
      stageId: 'stage-1',
      sceneId: 'scene-1',
      activityId: 'act-1',
      outcome: 'answered' as const,
      response: '5',
      submissionKey: 'act:act-1:1:k',
    };
    expect(
      await recordActivityOutcome(
        input,
        answer(
          {
            error: {
              code: 'teaching_stage_quiz_outcome_uncertain',
              recordState: 'uncertain',
              retryable: true,
            },
          },
          409,
        ),
      ),
    ).toEqual({
      status: null,
      code: 'teaching_stage_quiz_outcome_uncertain',
      explanation: null,
      feedback: null,
      recorded: false,
      retryable: true,
      recordState: 'uncertain',
      provenance: null,
    });
    expect(
      await recordActivityOutcome(
        input,
        answer({ error: { code: 'teaching_stage_quiz_in_progress', retryable: true } }, 409),
      ),
    ).toMatchObject({
      code: 'teaching_stage_quiz_in_progress',
      recorded: false,
      retryable: true,
      recordState: null,
    });
    expect(
      await recordActivityOutcome(
        input,
        answer(
          { error: { code: 'teaching_stage_quiz_idempotency_conflict', retryable: false } },
          409,
        ),
      ),
    ).toMatchObject({ recorded: false, retryable: false, recordState: 'failed' });
  });

  // GTP remediation round-3 fix 6: a pending entry is never pending forever. After 3
  // consecutive uncertain replies for its key, or once it is older than 24 h, it is KEPT
  // (still retried under the same key) and shows the calm answer-again note; no new key is
  // taken automatically.
  it('round-3 fix 6: 3 consecutive uncertain replies show the answer-again note; the entry is kept and retried', async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      refusal('teaching_stage_quiz_outcome_uncertain', { recordState: 'uncertain' }),
    );
    const host = await render(panel(realRemote(fetchImpl)));
    typeInto(host.querySelector('input')!, '5');
    await act(async () => buttonByText(host, 'activity.submit').click());
    const online = async () =>
      act(async () => {
        window.dispatchEvent(new Event('online'));
      });
    await online();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(syncOf(host)).toBe('pending');
    await online();
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(syncOf(host)).toBe('uncertain');
    expect(host.textContent).toContain('activity.sync.uncertain');
    // Kept, same key and payload; still retried, never a new key.
    const first = bodyOf(fetchImpl, 0);
    await online();
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    for (let call = 1; call < 4; call += 1) expect(bodyOf(fetchImpl, call)).toEqual(first);
    expect(pendingOfStage('stage-1')).toEqual([
      expect.objectContaining({ submissionKey: first.submissionKey, sync: 'pending' }),
    ]);
  });

  // GTP fix-plan V1.1 B-review minor 2: "answer again" is due only for an ANSWERED outcome; a
  // skipped or timed-out one has no answer to retake (it stays "not saved yet", retried).
  it('B-review minor 2: a skipped or timed-out outcome is never due for answering again', async () => {
    const partition = activityStorage.openActivityPartition();
    const uncertain = { recorded: false, retryable: true, recordState: 'uncertain' };
    for (const outcome of ['skipped', 'timed_out'] as const) {
      const entry = {
        submissionKey: `act:act-1:1:${outcome}`,
        stageId: 'stage-1',
        sceneId: 'scene-1',
        activityId: 'act-1',
        outcome,
        sync: 'pending' as const,
      };
      activityStorage.savePendingOutcome(partition, entry);
      for (let reply = 0; reply < 3; reply += 1) {
        await activityStorage.sendActivityOutcome(partition, entry, async () => uncertain);
      }
      expect(activityStorage.activityOutcomeNeedsAnswerAgain(partition, entry), outcome).toBe(
        false,
      );
      expect(
        activityStorage.activityOutcomeNeedsAnswerAgain(
          partition,
          entry,
          Date.now() + activityStorage.ANSWER_AGAIN_AFTER_MS,
        ),
        outcome,
      ).toBe(false);
    }
  });

  it('round-3 fix 6: the uncertain run resets on another reply; an entry older than 24 h needs answering again', async () => {
    const partition = activityStorage.openActivityPartition();
    const entry = {
      submissionKey: 'act:act-1:1:k',
      stageId: 'stage-1',
      sceneId: 'scene-1',
      activityId: 'act-1',
      outcome: 'answered' as const,
      response: '5',
      sync: 'pending' as const,
    };
    activityStorage.savePendingOutcome(partition, entry);
    const uncertain = { recorded: false, retryable: true, recordState: 'uncertain' };
    const pending = { recorded: false, retryable: true, recordState: 'pending' };
    const due = () => activityStorage.activityOutcomeNeedsAnswerAgain(partition, entry);
    for (const reply of [uncertain, uncertain, pending, uncertain, uncertain]) {
      await activityStorage.sendActivityOutcome(partition, entry, async () => reply);
    }
    expect(due()).toBe(false);
    await activityStorage.sendActivityOutcome(partition, entry, async () => uncertain);
    expect(due()).toBe(true);
    // A fresh entry is due once it is 24 h old (its first write), whatever the replies.
    const fresh = { ...entry, submissionKey: 'act:act-1:2:k' };
    activityStorage.savePendingOutcome(partition, fresh);
    expect(activityStorage.activityOutcomeNeedsAnswerAgain(partition, fresh)).toBe(false);
    expect(
      activityStorage.activityOutcomeNeedsAnswerAgain(
        partition,
        fresh,
        Date.now() + activityStorage.ANSWER_AGAIN_AFTER_MS,
      ),
    ).toBe(true);
    // Recorded: the entry and its sync facts go.
    await activityStorage.sendActivityOutcome(partition, entry, async () => ({
      recorded: true,
      retryable: false,
    }));
    expect(activityStorage.pendingActivityOutcomes(partition, { stageId: 'stage-1' })).toEqual([
      fresh,
    ]);
    expect(
      Array.from({ length: window.localStorage.length }, (_, index) =>
        window.localStorage.key(index),
      ).filter((key) => key?.includes('syncmeta:')),
    ).toHaveLength(1);
  });
});
