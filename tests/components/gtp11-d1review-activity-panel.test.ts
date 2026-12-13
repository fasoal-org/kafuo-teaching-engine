// @vitest-environment jsdom

/**
 * GTP fix-plan V1.1 D1-review (6 Dec 2026), the activity panel (harness as in the D1 panel
 * test; the backend is a stub, no paid call):
 * - Minor 6: when the decision arms a recheck, the original's explanation does not show by
 *   itself before the recheck plays; it waits behind its button (shown when asked).
 * - Minor 4: the one re-entry is kept in the attempt ledger across a reload.
 * - Minor 5: a timed-out reply's explanation (non-held scene) is offered, never automatic.
 */
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/hooks/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key, locale: 'ar-SA', setLocale: () => {} }),
}));

import type { ActivityAction } from '@openmaic/dsl';

import { ActivityPanel } from '@/components/scene-renderers/activity-panel';
import type { RemoteActivityGrade } from '@/lib/playback/attempt-hold';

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

function setValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto =
    input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function buttonByText(host: HTMLElement, text: string): HTMLButtonElement | null {
  return ([...host.querySelectorAll('button')].find((b) => b.textContent?.includes(text)) ??
    null) as HTMLButtonElement | null;
}

const grade = (overrides: Partial<RemoteActivityGrade>): RemoteActivityGrade => ({
  status: 'incorrect',
  code: null,
  explanation: null,
  feedback: null,
  recorded: true,
  retryable: false,
  recordState: 'recorded',
  provenance: null,
  ...overrides,
});

type GradeRemote = NonNullable<Parameters<typeof ActivityPanel>[0]['gradeRemote']>;

const base = {
  id: 'act-1',
  type: 'activity',
  pattern: 'understanding_check',
  prompt: 'سؤال',
  evaluation: 'deterministic',
  help: { hint: 'HINT-RUNG' },
} as const;
const choice = {
  ...base,
  inputType: 'choice',
  options: [
    { label: 'أ', value: 'A' },
    { label: 'ب', value: 'B' },
  ],
} as unknown as ActivityAction;
const numeric = { ...base, inputType: 'numeric' } as unknown as ActivityAction;

function panel(
  action: ActivityAction,
  gradeRemote: GradeRemote,
  onDone: ReturnType<typeof vi.fn>,
  recheckId: string | null = 'act-1-recheck',
) {
  return createElement(ActivityPanel, {
    event: { id: action.id, sceneId: 'scene-1', action },
    stageId: 'stage-1',
    lecturePaused: true,
    onDone: onDone as never,
    gradeRemote,
    recheckId,
  });
}

async function answer(host: HTMLElement, action: ActivityAction, value: string): Promise<void> {
  if (action.inputType === 'choice') {
    await act(async () => buttonByText(host, value === 'A' ? 'أ' : 'ب')!.click());
  } else {
    setValue(host.querySelector('input, textarea') as HTMLInputElement, value);
  }
  await act(async () => buttonByText(host, 'activity.submit')!.click());
}

const testId = (host: HTMLElement, id: string) =>
  host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;

async function clickContinue(host: HTMLElement) {
  await act(async () => buttonByText(host, 'activity.continue')!.click());
}

describe('D1-review Minor 6: an armed recheck plays before the original’s explanation shows', () => {
  it('choice with a recheck: the explanation waits behind its button; Continue arms the recheck', async () => {
    const onDone = vi.fn();
    const host = await render(
      panel(
        choice,
        vi.fn(async () => grade({ rationale: 'سبب الخطأ', explanation: 'WORKED-ANSWER' })),
        onDone,
      ),
    );
    await answer(host, choice, 'B');
    expect(testId(host, 'd1-activity-remediation')?.textContent).toContain('سبب الخطأ');
    expect(host.textContent).not.toContain('WORKED-ANSWER');
    expect(buttonByText(host, 'activity.showExplanation')).not.toBeNull();
    await clickContinue(host);
    expect(onDone).toHaveBeenCalledWith('act-1', { recheck: true });
  });

  it('asked for, it shows (the learner chose to see it)', async () => {
    const host = await render(
      panel(
        numeric,
        vi.fn(async () => grade({ code: 'WRONG_VALUE', explanation: 'WORKED-ANSWER' })),
        vi.fn(),
      ),
    );
    await answer(host, numeric, '7');
    expect(host.textContent).not.toContain('WORKED-ANSWER');
    await act(async () => buttonByText(host, 'activity.showExplanation')!.click());
    expect(host.textContent).toContain('WORKED-ANSWER');
  });

  it('no recheck authored: the explanation of an incorrect shows by itself (unchanged)', async () => {
    const host = await render(
      panel(
        choice,
        vi.fn(async () => grade({ rationale: 'سبب الخطأ', explanation: 'WORKED-ANSWER' })),
        vi.fn(),
        null,
      ),
    );
    await answer(host, choice, 'B');
    expect(host.textContent).toContain('WORKED-ANSWER');
  });
});

describe('D1-review Minor 4: the one re-entry survives a reload', () => {
  it('re-entered, then reloaded: the next WRONG_UNIT gets help, never a second re-entry', async () => {
    const gradeRemote = vi.fn(async () => grade({ code: 'WRONG_UNIT' }));
    const host = await render(panel(numeric, gradeRemote, vi.fn()));
    await answer(host, numeric, '5 cm');
    await act(async () => buttonByText(host, 'activity.tryAgain')!.click());
    expect(testId(host, 'd1-activity-reentered')).not.toBeNull();
    // A reload: the panel mounts again from storage (localStorage kept).
    for (const root of roots.splice(0)) act(() => root.unmount());
    document.body.innerHTML = '';
    const onDone = vi.fn();
    const again = await render(panel(numeric, gradeRemote, onDone));
    expect(testId(again, 'd1-activity-reentered')).not.toBeNull();
    await answer(again, numeric, '5 mm');
    expect(buttonByText(again, 'activity.tryAgain')).toBeNull();
    expect(testId(again, 'd1-activity-reenter-hint')).toBeNull();
    expect(testId(again, 'dg5-activity-help-offer')).not.toBeNull();
    await clickContinue(again);
    expect(onDone).toHaveBeenCalledWith('act-1', { recheck: true });
  });

  it('never re-entered: a reload keeps the first re-entry available (unchanged)', async () => {
    const gradeRemote = vi.fn(async () => grade({ code: 'WRONG_UNIT' }));
    const host = await render(panel(numeric, gradeRemote, vi.fn()));
    expect(testId(host, 'd1-activity-reentered')).toBeNull();
    await answer(host, numeric, '5 cm');
    expect(buttonByText(host, 'activity.tryAgain')).not.toBeNull();
  });
});

describe('D1-review Minor 5: a timed-out activity offers its explanation, never shows it by itself', () => {
  afterEach(() => vi.useRealTimers());

  it('timed out on a non-held scene: the server explanation waits behind its button', async () => {
    vi.useFakeTimers();
    const timed = { ...numeric, timer: { durationMs: 1000 } } as unknown as ActivityAction;
    const gradeRemote = vi.fn(async () =>
      grade({ status: 'unanswered', explanation: 'WORKED-ANSWER' }),
    );
    const host = await render(
      createElement(ActivityPanel, {
        event: { id: timed.id, sceneId: 'scene-1', action: timed },
        stageId: 'stage-1',
        lecturePaused: false,
        onDone: vi.fn() as never,
        gradeRemote,
        recheckId: 'act-1-recheck',
      }),
    );
    await act(async () => {
      vi.advanceTimersByTime(1500);
    });
    await act(async () => {});
    expect(testId(host, 'dg5-activity-panel')?.getAttribute('data-phase')).toBe('timed_out');
    expect(gradeRemote).toHaveBeenCalled();
    expect(host.textContent).not.toContain('WORKED-ANSWER');
    await act(async () => buttonByText(host, 'activity.showExplanation')!.click());
    expect(host.textContent).toContain('WORKED-ANSWER');
  });

  it('a held scene (the server returns none): nothing to offer (owner matrix, unchanged)', async () => {
    vi.useFakeTimers();
    const timed = { ...numeric, timer: { durationMs: 1000 } } as unknown as ActivityAction;
    const host = await render(
      createElement(ActivityPanel, {
        event: { id: timed.id, sceneId: 'scene-1', action: timed },
        stageId: 'stage-1',
        lecturePaused: false,
        onDone: vi.fn() as never,
        gradeRemote: vi.fn(async () => grade({ status: 'unanswered' })),
        recheckId: null,
      }),
    );
    await act(async () => {
      vi.advanceTimersByTime(1500);
    });
    await act(async () => {});
    expect(testId(host, 'dg5-activity-panel')?.getAttribute('data-phase')).toBe('timed_out');
    expect(buttonByText(host, 'activity.showExplanation')).toBeNull();
  });
});

describe('F7-followup (Minor 6 ruling): a finished recheck offers the original’s explanation', () => {
  afterEach(() => vi.unstubAllGlobals());

  const recheck = {
    ...numeric,
    id: 'act-1-recheck',
    conditional: { after: 'act-1', when: 'incorrect' },
  } as unknown as ActivityAction;

  async function answerOriginalWrong() {
    const original = await render(
      panel(
        numeric,
        vi.fn(async () => grade({ code: 'WRONG_VALUE' })),
        vi.fn(),
      ),
    );
    await answer(original, numeric, '7');
    for (const root of roots.splice(0)) act(() => root.unmount());
    document.body.innerHTML = '';
  }

  it.each(['correct', 'incorrect'] as const)(
    'recheck %s: the original’s explanation waits behind its button, read by its own key',
    async (status) => {
      await answerOriginalWrong();
      const fetchImpl = vi.fn(async () =>
        Response.json({
          recordState: 'recorded',
          superseded: false,
          currentSubmissionKey: null,
          grade: null,
          outcome: {
            activityId: 'act-1',
            status: 'incorrect',
            recorded: true,
            explanation: 'ORIGINAL-WORKED',
          },
        }),
      );
      vi.stubGlobal('fetch', fetchImpl);
      const host = await render(
        panel(
          recheck,
          vi.fn(async () => grade({ status })),
          vi.fn(),
          null,
        ),
      );
      await answer(host, recheck, '56');
      expect(host.textContent).not.toContain('ORIGINAL-WORKED');
      expect(fetchImpl).not.toHaveBeenCalled();
      await act(async () => buttonByText(host, 'activity.showOriginalExplanation')!.click());
      await act(async () => {});
      expect(testId(host, 'd1-original-explanation')?.textContent).toBe('ORIGINAL-WORKED');
      const calls = fetchImpl.mock.calls as unknown as Array<[string, RequestInit]>;
      expect(calls[0]![0]).toBe('/api/teaching-packages/learner-submission-reads');
      expect(JSON.parse(String(calls[0]![1].body))).toMatchObject({ activityId: 'act-1' });
    },
  );

  it('an ordinary activity (not a recheck) offers no such button', async () => {
    const host = await render(
      panel(
        numeric,
        vi.fn(async () => grade({ status: 'correct' })),
        vi.fn(),
        null,
      ),
    );
    await answer(host, numeric, '42');
    expect(buttonByText(host, 'activity.showOriginalExplanation')).toBeNull();
  });
});
