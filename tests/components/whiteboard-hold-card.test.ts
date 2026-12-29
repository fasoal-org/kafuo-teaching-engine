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
  BoardThinkingCountdown,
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
    expect(buttons[0]!.textContent).toBe('whiteboard.continueLesson');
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

  it('counts only visible time across outline and tab suspensions', () => {
    vi.useFakeTimers();
    const view = (suspended: boolean) =>
      createElement(AuthoredPausePanel, {
        pause: learner,
        card,
        suspended,
      });
    const { host, rerender } = mount(view(false));
    act(() => vi.advanceTimersByTime(2200));
    rerender(view(true));
    act(() => vi.advanceTimersByTime(45000));
    expect(host.textContent).toContain('"time":"0:02"');
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    rerender(view(false));
    act(() => vi.advanceTimersByTime(4000));
    expect(host.textContent).toContain('"time":"0:02"');
    hidden.mockReturnValue(false);
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    act(() => vi.advanceTimersByTime(1000));
    expect(host.textContent).toContain('"time":"0:03"');
    hidden.mockRestore();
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

  it('centers optional thinking time on the board and leaves release to the player', () => {
    vi.useFakeTimers();
    const onContinue = vi.fn();
    const { host, rerender } = mount(
      createElement(BoardThinkingCountdown, { presentation: 'a', durationMs: 5000, onContinue }),
    );
    const overlay = host.querySelector('[data-testid="board-thinking-countdown"]')!;
    expect(overlay.className).toContain('absolute inset-0');
    expect(overlay.className).toContain('place-items-center');
    const seconds = () => host.querySelector('[role=timer]')!.textContent;
    expect(seconds()).toBe((5).toLocaleString('ar-SA'));
    act(() => vi.advanceTimersByTime(2000));
    expect(seconds()).toBe((3).toLocaleString('ar-SA'));
    const button = host.querySelector('button')!;
    expect(button.textContent).toBe('generation.continue');
    act(() => button.click());
    expect(onContinue).toHaveBeenCalledTimes(1);
    rerender(createElement('div'));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('shows the countdown and allows early continuation of optional thinking time', () => {
    vi.useFakeTimers();
    const onContinue = vi.fn();
    const pause = { ...learner, resume: 'auto' as const, durationMs: 5000 };
    const { host } = mount(
      createElement(AuthoredPausePanel, { pause, remainingMs: 5000, onContinue }),
    );
    act(() => vi.advanceTimersByTime(2000));
    expect(host.textContent).toContain('activity.hold.remaining {"seconds":3}');
    const button = host.querySelector('button')!;
    expect(button.textContent).toBe('generation.continue');
    act(() => button.click());
    expect(onContinue).toHaveBeenCalledTimes(1);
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

  // Code review fix CR-10: the displayed time follows what its owner says and the whole
  // presentation, not the pause id and not the number of ticks.
  const auto = { ...learner, resume: 'auto' as const, durationMs: 10_000 };
  const remainingOf = (host: HTMLElement) =>
    host.querySelector('[data-testid="dg5-pause-remaining"]')!.textContent;
  const automatic = (remainingMs: number, presentationKey?: string) =>
    createElement(AuthoredPausePanel, { pause: auto, remainingMs, presentationKey });

  it('moves the deadline when the owner corrects the time of the same presentation', () => {
    vi.useFakeTimers();
    const { host, rerender } = mount(automatic(10_000, 'cursor-4'));
    act(() => vi.advanceTimersByTime(4_000));
    expect(remainingOf(host)).toBe('activity.hold.remaining {"seconds":6}');
    // The same value on a re-render is not a correction.
    rerender(automatic(10_000, 'cursor-4'));
    expect(remainingOf(host)).toBe('activity.hold.remaining {"seconds":6}');
    // The owner says 20 seconds are left: before the fix the card kept its first deadline.
    rerender(automatic(20_000, 'cursor-4'));
    expect(remainingOf(host)).toBe('activity.hold.remaining {"seconds":20}');
    act(() => vi.advanceTimersByTime(5_000));
    expect(remainingOf(host)).toBe('activity.hold.remaining {"seconds":15}');
  });

  it('starts again for a new cursor that reuses the same pause id, and on a remount', () => {
    vi.useFakeTimers();
    const first = mount(automatic(8_000, 'cursor-4'));
    act(() => vi.advanceTimersByTime(8_000));
    expect(remainingOf(first.host)).toBe('activity.hold.remaining {"seconds":0}');
    // The same pause id and the same number, under a new cursor.
    first.rerender(automatic(8_000, 'cursor-9'));
    expect(remainingOf(first.host)).toBe('activity.hold.remaining {"seconds":8}');
    // A remount reads the owner's value at that moment and nothing of the old card.
    const again = mount(automatic(3_000, 'cursor-9'));
    expect(remainingOf(again.host)).toBe('activity.hold.remaining {"seconds":3}');
  });

  it('reads the clock, so a late tick shows the true remaining time', () => {
    vi.useFakeTimers();
    const { host } = mount(automatic(10_000, 'cursor-4'));
    // The page was busy: the clock moved 7.3 s and only then a tick was delivered.
    act(() => {
      vi.setSystemTime(Date.now() + 6_800);
      vi.advanceTimersByTime(500);
    });
    expect(remainingOf(host)).toBe('activity.hold.remaining {"seconds":3}');
  });

  it('never continues the lesson from a display clock, and leaves no timer behind', () => {
    vi.useFakeTimers();
    const onContinue = vi.fn();
    const held = mount(createElement(AuthoredPausePanel, { pause: learner, card, onContinue }));
    const timed = mount(
      createElement(AuthoredPausePanel, { pause: auto, remainingMs: 2_000, onContinue }),
    );
    act(() => vi.advanceTimersByTime(24 * 60 * 60 * 1000));
    expect(onContinue).not.toHaveBeenCalled();
    held.rerender(createElement('div'));
    timed.rerender(createElement('div'));
    expect(vi.getTimerCount()).toBe(0);
    act(() => vi.advanceTimersByTime(60_000));
    expect(onContinue).not.toHaveBeenCalled();
  });
});

// Code review fix CR-06: the card can dock above the board's ink instead of over it.
describe('where the hold card docks', () => {
  const dockOf = (host: HTMLElement) => host.querySelector('[data-testid="dg5-authored-pause"]')!;

  it('docks below by default and above when the board asks for it', () => {
    const below = mount(createElement(AuthoredPausePanel, { pause: learner, card }));
    expect(dockOf(below.host).getAttribute('data-hold-dock')).toBe('bottom');
    expect(dockOf(below.host).className).toContain('bottom-4');
    expect(dockOf(below.host).className).not.toContain('top-4');
    const above = mount(createElement(AuthoredPausePanel, { pause: learner, card, dock: 'top' }));
    expect(dockOf(above.host).getAttribute('data-hold-dock')).toBe('top');
    expect(dockOf(above.host).className).toContain('top-4');
    expect(dockOf(above.host).className).not.toContain('bottom-4');
  });

  it('keeps the same card, time and button when it moves', () => {
    vi.useFakeTimers();
    const onContinue = vi.fn();
    const view = (dock: 'top' | 'bottom') =>
      createElement(AuthoredPausePanel, { pause: learner, card, onContinue, dock });
    const { host, rerender } = mount(view('bottom'));
    act(() => vi.advanceTimersByTime(12_000));
    rerender(view('top'));
    // Moving the card is not a new presentation: the time goes on.
    expect(host.textContent).toContain('"time":"0:12"');
    expect(host.querySelectorAll('button')).toHaveLength(1);
    act(() => host.querySelector('button')!.click());
    expect(onContinue).toHaveBeenCalledTimes(1);
  });

  it('never moves the compact panel of a slide lesson or an automatic pause', () => {
    const slide = mount(createElement(AuthoredPausePanel, { pause: learner, dock: 'top' }));
    expect(dockOf(slide.host).hasAttribute('data-hold-dock')).toBe(false);
    expect(dockOf(slide.host).className).toContain('bottom-4');
  });
});
