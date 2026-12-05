// @vitest-environment jsdom

/**
 * GTP DG5 UI smoke (WP4-T2, WP2, WP1-T3): the activity panel and the pause panel render.
 * - A numeric activity accepts Arabic-Indic digits, submits and shows its feedback with
 *   the formative note.
 * - A timed activity expires with no answer.
 * - A reload restores the draft.
 * - The pause panel continues.
 * Written with `createElement` because the vitest include covers `*.test.ts` only.
 */
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/hooks/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key, locale: 'ar-SA', setLocale: () => {} }),
}));

import type { ActivityAction } from '@openmaic/dsl';

import { ActivityPanel } from '@/components/scene-renderers/activity-panel';
import { AuthoredPausePanel } from '@/components/scene-renderers/authored-pause-panel';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.innerHTML = '';
  window.localStorage.clear();
  vi.useRealTimers();
});

function render(node: ReactElement): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(node));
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

const numeric = (overrides: Partial<ActivityAction> = {}): ActivityAction => ({
  id: 'act-1',
  type: 'activity',
  pattern: 'understanding_check',
  prompt: 'كم ناتج ٢ + ٣؟',
  inputType: 'numeric',
  evaluation: 'deterministic',
  key: { kind: 'numeric', value: '5' },
  ...overrides,
});

const panel = (action: ActivityAction, onDone = vi.fn()) =>
  createElement(ActivityPanel, {
    event: { id: action.id, sceneId: 'scene-1', action },
    stageId: 'stage-1',
    lecturePaused: false,
    onDone,
  });

describe('DG5 activity panel', () => {
  it('a numeric answer in Arabic digits is evaluated and feedback names its evidence class', () => {
    const onDone = vi.fn();
    const host = render(panel(numeric(), onDone));
    typeInto(host.querySelector('input')!, '٥');
    act(() => buttonByText(host, 'activity.submit').click());
    const feedback = host.querySelector('[data-testid="dg5-activity-feedback"]')!;
    expect(feedback.textContent).toContain('activity.feedback.correct');
    expect(feedback.textContent).toContain('activity.recognition.understood');
    expect(feedback.textContent).toContain('activity.evidence.formative');
    act(() => buttonByText(host, 'activity.continue').click());
    expect(onDone).toHaveBeenCalledWith('act-1');
  });

  it('an unreadable number cannot be submitted', () => {
    const host = render(panel(numeric()));
    typeInto(host.querySelector('input')!, '3,5');
    expect(buttonByText(host, 'activity.submit').disabled).toBe(true);
    expect(host.textContent).toContain('quiz.ambiguousNumber');
  });

  it('a timed activity expires with no answer (never wrong)', () => {
    vi.useFakeTimers();
    const host = render(panel(numeric({ timer: { durationMs: 1000 } })));
    typeInto(host.querySelector('input')!, '4');
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    const root = host.querySelector('[data-testid="dg5-activity-panel"]')!;
    expect(root.getAttribute('data-phase')).toBe('timed_out');
    expect(host.textContent).toContain('activity.feedback.timedOut');
    expect(host.textContent).not.toContain('activity.feedback.incorrect');
  });

  it('a reload restores the draft', () => {
    const first = render(panel(numeric()));
    typeInto(first.querySelector('input')!, '٧');
    for (const root of roots.splice(0)) act(() => root.unmount());
    document.body.innerHTML = '';
    const again = render(panel(numeric()));
    expect((again.querySelector('input') as HTMLInputElement).value).toBe('٧');
  });

  it('the pause panel shows its purpose and continues', () => {
    const onContinue = vi.fn();
    const host = render(
      createElement(AuthoredPausePanel, {
        pause: { id: 'p1', sceneId: 'scene-1', purpose: 'thinking', resume: 'learner' },
        onContinue,
      }),
    );
    expect(host.textContent).toContain('activity.pause.thinking');
    act(() => buttonByText(host, 'activity.continue').click());
    expect(onContinue).toHaveBeenCalled();
  });
});
