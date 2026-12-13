// @vitest-environment jsdom

/**
 * GTP fix-plan V1.1 D1 (6 Dec 2026): the activity panel acts on the teaching decision
 * (`decideAfterActivity`) of a RECORDED verdict — remediate with the chosen option's
 * authored rationale (from the grade reply), re-enter once with a targeted hint (a NEW
 * submission, never a B4 supersede), the help ladder — and Continue asks the engine for the
 * authored recheck (`onDone(id, { recheck: true })`) only when the decision targets one. A
 * provisional verdict decides nothing. A recheck never asks for another, and its recorded
 * correct after the original's recorded incorrect is an error recovered (m3 → D1).
 * Covered on choice, numeric, expression and free text. No paid call: the backend is a stub.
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
const expression = { ...base, inputType: 'math_expression' } as unknown as ActivityAction;
const freeText = {
  ...base,
  inputType: 'free_text',
  evaluation: 'graded',
} as unknown as ActivityAction;
const recheckOf = (action: ActivityAction): ActivityAction =>
  ({ ...action, id: 'act-1-recheck', conditional: { after: 'act-1', when: 'incorrect' } }) as never;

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

describe('D1: the panel acts on the teaching decision', () => {
  it('choice: remediates with the authored rationale, then Continue asks for the recheck', async () => {
    const onDone = vi.fn();
    const host = await render(
      panel(
        choice,
        vi.fn(async () =>
          grade({ code: 'CHOICE_MISMATCH', rationale: 'هذه تخلط بين الكتلة والوزن.' }),
        ),
        onDone,
      ),
    );
    await answer(host, choice, 'B');
    expect(testId(host, 'd1-activity-remediation')?.textContent).toContain(
      'هذه تخلط بين الكتلة والوزن.',
    );
    await clickContinue(host);
    expect(onDone).toHaveBeenCalledWith('act-1', { recheck: true });
  });

  it('a provisional verdict decides nothing: no remediation, plain Continue', async () => {
    const onDone = vi.fn();
    const host = await render(
      panel(
        choice,
        vi.fn(async () =>
          grade({ recorded: false, recordState: 'pending', rationale: 'سبب', retryable: true }),
        ),
        onDone,
      ),
    );
    await answer(host, choice, 'B');
    expect(testId(host, 'd1-activity-remediation')).toBeNull();
    await clickContinue(host);
    expect(onDone).toHaveBeenCalledWith('act-1');
    expect(onDone.mock.calls[0]).toHaveLength(1);
  });

  it('numeric WRONG_UNIT: re-enter once (a new submission), then help and the recheck', async () => {
    const onDone = vi.fn();
    const gradeRemote = vi.fn(async () => grade({ code: 'WRONG_UNIT' }));
    const host = await render(panel(numeric, gradeRemote, onDone));
    await answer(host, numeric, '5 cm');
    expect(testId(host, 'd1-activity-reenter-hint')?.textContent).toContain(
      'activity.reenter.unit',
    );
    await act(async () => buttonByText(host, 'activity.tryAgain')!.click());
    const panelEl = testId(host, 'dg5-activity-panel')!;
    expect(panelEl.getAttribute('data-phase')).toBe('answering');
    expect((host.querySelector('input') as HTMLInputElement).value).toBe('5 cm');
    await answer(host, numeric, '5 m');
    expect(gradeRemote).toHaveBeenCalledTimes(2);
    const calls = gradeRemote.mock.calls as unknown as Array<[unknown]>;
    const [first, second] = calls.map((call) => call[0]) as Array<{
      submissionKey: string;
      supersedesSubmissionKey?: string;
    }>;
    expect(second!.submissionKey).not.toBe(first!.submissionKey);
    expect(second).not.toHaveProperty('supersedesSubmissionKey');
    // Re-entered once already: no second re-entry; the help ladder, then the recheck.
    expect(buttonByText(host, 'activity.tryAgain')).toBeNull();
    expect(testId(host, 'dg5-activity-help-offer')).not.toBeNull();
    await clickContinue(host);
    expect(onDone).toHaveBeenCalledWith('act-1', { recheck: true });
  });

  it('numeric WRONG_VALUE: the help ladder, then the recheck', async () => {
    const onDone = vi.fn();
    const host = await render(
      panel(
        numeric,
        vi.fn(async () => grade({ code: 'WRONG_VALUE' })),
        onDone,
      ),
    );
    await answer(host, numeric, '7');
    expect(testId(host, 'dg5-activity-help-offer')).not.toBeNull();
    await clickContinue(host);
    expect(onDone).toHaveBeenCalledWith('act-1', { recheck: true });
  });

  it('expression FORM: the form hint and re-enter', async () => {
    const onDone = vi.fn();
    const host = await render(
      panel(
        expression,
        vi.fn(async () => grade({ code: 'FORM' })),
        onDone,
      ),
    );
    await answer(host, expression, 'x*(x+1)');
    expect(testId(host, 'd1-activity-reenter-hint')?.textContent).toContain(
      'activity.reenter.form',
    );
    expect(buttonByText(host, 'activity.tryAgain')).not.toBeNull();
  });

  it('re-entry never happens with the worked answer on screen: opening the explanation ends the offer', async () => {
    const onDone = vi.fn();
    const host = await render(
      panel(
        numeric,
        vi.fn(async () => grade({ code: 'WRONG_UNIT', explanation: 'WORKED-ANSWER' })),
        onDone,
      ),
    );
    await answer(host, numeric, '5 cm');
    // While re-entry is offered the explanation waits behind its button.
    expect(host.textContent).not.toContain('WORKED-ANSWER');
    expect(buttonByText(host, 'activity.tryAgain')).not.toBeNull();
    await act(async () => buttonByText(host, 'activity.showExplanation')!.click());
    expect(host.textContent).toContain('WORKED-ANSWER');
    // No re-entry once it was seen: help, then the recheck.
    expect(buttonByText(host, 'activity.tryAgain')).toBeNull();
    expect(testId(host, 'd1-activity-reenter-hint')).toBeNull();
    await clickContinue(host);
    expect(onDone).toHaveBeenCalledWith('act-1', { recheck: true });
  });

  it('free text (grader incorrect): help, then the recheck; no recheck authored → plain Continue', async () => {
    const onDone = vi.fn();
    const host = await render(
      panel(
        freeText,
        vi.fn(async () => grade({})),
        onDone,
      ),
    );
    await answer(host, freeText, 'جواب');
    expect(testId(host, 'dg5-activity-help-offer')).not.toBeNull();
    await clickContinue(host);
    expect(onDone).toHaveBeenCalledWith('act-1', { recheck: true });
    unmountAll();
    window.localStorage.clear();
    const plain = vi.fn();
    const again = await render(
      panel(
        freeText,
        vi.fn(async () => grade({})),
        plain,
        null,
      ),
    );
    await answer(again, freeText, 'جواب');
    await clickContinue(again);
    expect(plain).toHaveBeenCalledWith('act-1');
  });

  it('the recheck: a failure never asks for another; a recorded correct after the original’s recorded incorrect is an error recovered', async () => {
    // The original, recorded incorrect.
    const original = await render(
      panel(
        numeric,
        vi.fn(async () => grade({ code: 'WRONG_VALUE' })),
        vi.fn(),
      ),
    );
    await answer(original, numeric, '7');
    unmountAll();

    const recheck = recheckOf(numeric);
    const failDone = vi.fn();
    const failed = await render(
      panel(
        recheck,
        vi.fn(async () => grade({ code: 'WRONG_UNIT' })),
        failDone,
        null,
      ),
    );
    await answer(failed, recheck, '7 cm');
    expect(buttonByText(failed, 'activity.tryAgain')).toBeNull();
    await clickContinue(failed);
    expect(failDone).toHaveBeenCalledWith('act-1-recheck');
    expect(failDone.mock.calls[0]).toHaveLength(1);
    unmountAll();
    window.localStorage.clear();

    // Again: original recorded incorrect, then the recheck recorded correct.
    const first = await render(
      panel(
        numeric,
        vi.fn(async () => grade({ code: 'WRONG_VALUE' })),
        vi.fn(),
      ),
    );
    await answer(first, numeric, '7');
    unmountAll();
    const passed = await render(
      panel(
        recheck,
        vi.fn(async () => grade({ status: 'correct', code: 'MATCH' })),
        vi.fn(),
        null,
      ),
    );
    await answer(passed, recheck, '5');
    expect(passed.textContent).toContain('activity.recognition.errorRecovered');
  });

  it('ar and en carry the D1 copy', () => {
    for (const locale of [arSA, enUS] as Array<{ activity: Record<string, unknown> }>) {
      expect(typeof locale.activity.tryAgain).toBe('string');
      const reenter = locale.activity.reenter as Record<string, unknown>;
      for (const hint of ['unit', 'precision', 'form']) {
        expect(typeof reenter[hint]).toBe('string');
      }
    }
  });
});
