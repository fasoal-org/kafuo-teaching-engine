// @vitest-environment jsdom

/**
 * Mathematics teaching experience plan (20 Dec 2026), Phase 1: the learner hold card.
 * Written with `createElement` because the vitest include covers `*.test.ts` only.
 */
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/hooks/use-i18n', () => ({
  useI18n: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? key + ' ' + JSON.stringify(values) : key,
    locale: 'ar-SA',
    setLocale: () => {},
  }),
}));

import {
  AuthoredPausePanel,
  type HoldCardView,
} from '@/components/scene-renderers/authored-pause-panel';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.innerHTML = '';
  vi.useRealTimers();
});

function mount(node: ReactElement) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(node));
  return { host, rerender: (next: ReactElement) => act(() => root.render(next)) };
}

const learner = { id: 'p1', sceneId: 'scene-8', purpose: 'thinking', resume: 'learner' as const };
const card: HoldCardView = { heading: 'check', generic: false, timerKey: 'stage|scene-8|p1|v|4' };

describe('the learner hold card', () => {
  it('shows the check heading, the time so far and one neutral button', () => {
    vi.useFakeTimers();
    const onContinue = vi.fn();
    const { host } = mount(createElement(AuthoredPausePanel, { pause: learner, card, onContinue }));
    const panel = host.querySelector('[data-testid="dg5-authored-pause"]')!;
    expect(panel.getAttribute('role')).toBe('status');
    expect(panel.getAttribute('data-hold-card')).toBe('check');
    expect(panel.getAttribute('data-resume')).toBe('learner');
    expect(panel.textContent).toContain('activity.hold.headingCheck');
    expect(panel.textContent).toContain('activity.hold.takeYourTime');
    expect(panel.textContent).toContain('activity.hold.elapsed {"time":"0:00"}');
    // The question is on the board, so the card repeats nothing and shows no generic line.
    expect(host.querySelector('[data-testid="hold-generic-line"]')).toBeNull();
    const buttons = host.querySelectorAll('button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]!.textContent).toBe('activity.continue');
    act(() => vi.advanceTimersByTime(65_000));
    expect(panel.textContent).toContain('activity.hold.elapsed {"time":"1:05"}');
    // Time alone never continues the lesson.
    act(() => vi.advanceTimersByTime(60 * 60 * 1000));
    expect(onContinue).not.toHaveBeenCalled();
    act(() => buttons[0]!.click());
    expect(onContinue).toHaveBeenCalledTimes(1);
  });

  it('shows the turn heading and the generic line when the step painted no question', () => {
    const { host } = mount(
      createElement(AuthoredPausePanel, {
        pause: learner,
        card: { heading: 'turn', generic: true, timerKey: 'k' },
        onContinue: vi.fn(),
      }),
    );
    expect(host.textContent).toContain('activity.hold.headingTurn');
    expect(host.querySelector('[data-testid="hold-generic-line"]')!.textContent).toBe(
      'activity.hold.generic',
    );
  });

  it('starts the time again for a new presentation of the hold', () => {
    vi.useFakeTimers();
    const view = (timerKey: string) =>
      createElement(AuthoredPausePanel, {
        pause: learner,
        card: { ...card, timerKey },
        onContinue: vi.fn(),
      });
    const { host, rerender } = mount(view('first'));
    act(() => vi.advanceTimersByTime(30_000));
    expect(host.textContent).toContain('"time":"0:30"');
    rerender(view('first'));
    expect(host.textContent).toContain('"time":"0:30"');
    rerender(view('replayed'));
    expect(host.textContent).toContain('"time":"0:00"');
  });

  it('stops counting while the page is in the background', () => {
    vi.useFakeTimers();
    const { host } = mount(createElement(AuthoredPausePanel, { pause: learner, card }));
    act(() => vi.advanceTimersByTime(10_000));
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(120_000);
    });
    hidden.mockReturnValue(false);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(5_000);
    });
    expect(host.textContent).toContain('"time":"0:15"');
    hidden.mockRestore();
  });

  // A learner projection never carries reviewer marks or keys: the badge needs an explicit
  // staff view, and the card has no field that could hold an answer.
  it('shows the staff mark only when the staff preview asks for it', () => {
    const plain = mount(createElement(AuthoredPausePanel, { pause: learner, card }));
    expect(plain.host.querySelector('[data-testid="hold-staff-badge"]')).toBeNull();
    expect(plain.host.textContent).not.toContain('staffUngraded');
    const staff = mount(
      createElement(AuthoredPausePanel, {
        pause: learner,
        card: { ...card, staff: { position: 2, total: 3 } },
      }),
    );
    expect(staff.host.querySelector('[data-testid="hold-staff-badge"]')!.textContent).toBe(
      'activity.hold.staffUngraded {"position":2,"total":3}',
    );
  });
});

describe('pauses that keep the compact panel', () => {
  it('leaves a slide lesson’s learner pause exactly as before', () => {
    const { host } = mount(
      createElement(AuthoredPausePanel, { pause: learner, onContinue: vi.fn() }),
    );
    const panel = host.querySelector('[data-testid="dg5-authored-pause"]')!;
    expect(panel.hasAttribute('data-hold-card')).toBe(false);
    expect(panel.textContent).toBe('activity.pause.thinkingactivity.continue');
  });

  it('displays the remaining time of an automatic pause without owning its end', () => {
    vi.useFakeTimers();
    const onContinue = vi.fn();
    const auto = { ...learner, resume: 'auto' as const, durationMs: 4000 };
    const { host } = mount(
      createElement(AuthoredPausePanel, { pause: auto, card, remainingMs: 4000 }),
    );
    // An automatic pause is never a hold card, and it has no button to end it here.
    expect(host.querySelector('[data-hold-card]')).toBeNull();
    expect(host.querySelectorAll('button')).toHaveLength(0);
    const remaining = () => host.querySelector('[data-testid="dg5-pause-remaining"]')!.textContent;
    expect(remaining()).toBe('activity.hold.remaining {"seconds":4}');
    act(() => vi.advanceTimersByTime(2500));
    expect(remaining()).toBe('activity.hold.remaining {"seconds":2}');
    act(() => vi.advanceTimersByTime(60_000));
    expect(remaining()).toBe('activity.hold.remaining {"seconds":0}');
    expect(onContinue).not.toHaveBeenCalled();
  });
});
