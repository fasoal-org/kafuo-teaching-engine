// @vitest-environment jsdom

/**
 * GTP remediation GT-04: in-slide activity state is partitioned by the grant session's
 * learner runtime identity (the server-set `teaching_package_learner_key` cookie, an HMAC of
 * tenant, package version and learner session), so another learner on the same browser
 * never sees a draft, timer, verdict, feedback or completed state. Old unscoped entries are
 * invalidated, never adopted; a context change (another learner, tenant, session or version,
 * a sign-out that removes the grant) clears the previous partition. The same learner still
 * resumes.
 */
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/hooks/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key, locale: 'ar-SA', setLocale: () => {} }),
}));

import type { ActivityAction } from '@openmaic/dsl';

import { ActivityPanel } from '@/components/scene-renderers/activity-panel';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
const COOKIE = 'teaching_package_learner_key';

function signIn(learnerKey: string): void {
  document.cookie = `${COOKIE}=${encodeURIComponent(learnerKey)}; path=/`;
}

function signOut(): void {
  document.cookie = `${COOKIE}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
}

function unmountAll(): void {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.innerHTML = '';
}

afterEach(() => {
  unmountAll();
  window.localStorage.clear();
  signOut();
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

const numeric = (id: string, overrides: Partial<ActivityAction> = {}): ActivityAction => ({
  id,
  type: 'activity',
  pattern: 'understanding_check',
  prompt: 'كم ناتج ٢ + ٣؟',
  inputType: 'numeric',
  evaluation: 'deterministic',
  key: { kind: 'numeric', value: '5' },
  ...overrides,
});

const timed = (id: string) =>
  numeric(id, { timer: { durationMs: 60_000, extensionMs: 30_000, maxExtensions: 1 } });

const panel = (action: ActivityAction) =>
  createElement(ActivityPanel, {
    event: { id: action.id, sceneId: 'scene-1', action },
    stageId: 'stage-1',
    lecturePaused: true,
    onDone: vi.fn(),
  });

const phaseOf = (host: HTMLElement) =>
  host.querySelector('[data-testid="dg5-activity-panel"]')!.getAttribute('data-phase');

const storedValues = () =>
  Object.keys(window.localStorage).map((key) => `${key}=${window.localStorage.getItem(key)}`);

describe('GT-04 activity state is isolated per learner runtime identity', () => {
  it('learner B on the same browser sees nothing of learner A (draft, timer, verdict, feedback, completed)', () => {
    signIn('tp:learner-A');
    const draftA = render(panel(timed('act-draft')));
    typeInto(draftA.querySelector('input')!, '٧');
    act(() => buttonByText(draftA, 'activity.moreTime').click());
    const doneA = render(panel(numeric('act-done')));
    typeInto(doneA.querySelector('input')!, '5');
    act(() => buttonByText(doneA, 'activity.submit').click());
    expect(phaseOf(doneA)).toBe('evaluated');
    unmountAll();

    // Another learner session takes over the browser (a new grant redeem).
    signIn('tp:learner-B');
    const draftB = render(panel(timed('act-draft')));
    expect((draftB.querySelector('input') as HTMLInputElement).value).toBe('');
    expect(phaseOf(draftB)).toBe('answering');
    expect(draftB.querySelector('[data-testid="dg5-activity-timer"]')!.textContent).toContain(
      '1:00',
    );
    // "More time" is still available: A's extension is not inherited.
    expect(buttonByText(draftB, 'activity.moreTime')).toBeTruthy();
    const doneB = render(panel(numeric('act-done')));
    expect(phaseOf(doneB)).toBe('answering');
    expect(doneB.querySelector('[data-testid="dg5-activity-feedback"]')).toBeNull();
    expect(doneB.textContent).not.toContain('activity.feedback.correct');
    // A's partition was cleared on the context change, not merely hidden.
    expect(storedValues().some((entry) => entry.includes('learner-A'))).toBe(false);
    expect(storedValues().some((entry) => entry.includes('٧'))).toBe(false);
  });

  it('the same learner resumes the draft and an ended activity', () => {
    signIn('tp:learner-A');
    const first = render(panel(numeric('act-draft')));
    typeInto(first.querySelector('input')!, '٧');
    const done = render(panel(numeric('act-done')));
    typeInto(done.querySelector('input')!, '5');
    act(() => buttonByText(done, 'activity.submit').click());
    unmountAll();

    const again = render(panel(numeric('act-draft')));
    expect((again.querySelector('input') as HTMLInputElement).value).toBe('٧');
    const doneAgain = render(panel(numeric('act-done')));
    expect(phaseOf(doneAgain)).toBe('evaluated');
  });

  it('a sign-out (the grant session released or expired) clears the learner partition', () => {
    signIn('tp:learner-A');
    const first = render(panel(numeric('act-draft')));
    typeInto(first.querySelector('input')!, '٧');
    unmountAll();

    signOut();
    const after = render(panel(numeric('act-draft')));
    expect((after.querySelector('input') as HTMLInputElement).value).toBe('');
    expect(storedValues().some((entry) => entry.includes('٧'))).toBe(false);
  });

  it('an old unscoped entry is invalidated, never adopted', () => {
    window.localStorage.setItem(
      'kafuo.activity.v1:stage-1:scene-1:act-old',
      JSON.stringify({
        v: 1,
        state: {
          activityId: 'act-old',
          phase: 'evaluated',
          draft: 'OLD-DRAFT',
          timer: null,
          helpShown: [],
          response: 'OLD-DRAFT',
          evaluation: { status: 'correct', evidenceClass: 'formative' },
          interruptions: 0,
        },
      }),
    );
    signIn('tp:learner-B');
    const host = render(panel(numeric('act-old')));
    expect(phaseOf(host)).toBe('answering');
    expect((host.querySelector('input') as HTMLInputElement).value).toBe('');
    expect(window.localStorage.getItem('kafuo.activity.v1:stage-1:scene-1:act-old')).toBeNull();
  });
});
