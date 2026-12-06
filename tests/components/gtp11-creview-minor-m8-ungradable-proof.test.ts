// @vitest-environment jsdom

/**
 * GTP fix-plan V1.1 C-review m8 (6 Dec 2026): an independent attempt whose proof comes back
 * `not_gradable` leaves the scene held (fail closed: no verified attempt, no re-read) and the
 * held panel says so truthfully — the answer cannot be checked now, so the solution stays
 * closed — never a silent wait. Recorded as a residual (no release path until it is gradable).
 */
import { act, createElement, useEffect, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/hooks/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key, locale: 'ar-SA', setLocale: () => {} }),
}));

import { HeldScenePanel } from '@/components/scene-renderers/held-scene-panel';
import { useAttemptRelease } from '@/lib/playback/use-attempt-release';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

function render(element: ReactElement): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(element));
  return host;
}

const marker = {
  state: 'held' as const,
  activityId: 'independent_attempt:scene-held',
  activityClass: 'independent_attempt' as const,
  itemsCard: null,
  releaseEvents: ['verified_attempt' as const],
};
const heldScene = {
  id: 'scene-held',
  stageId: 'stage-1',
  type: 'slide',
  title: 'Held',
  order: 1,
  content: { type: 'slide', canvas: { elements: [] } },
  actions: [],
  attemptBoundary: marker,
};
const grade = (status: string) => ({
  status,
  code: null,
  explanation: null,
  feedback: null,
  recorded: true,
  retryable: false,
  recordState: 'recorded',
  provenance: null,
});

describe('C-review m8: a not_gradable proof keeps the scene held, with truthful copy', () => {
  it('the hook marks the proof ungradable and asks for no re-read', async () => {
    const fetchMock = vi.fn(async () => Response.json(heldScene));
    vi.stubGlobal('fetch', fetchMock);
    const captured: { current: ReturnType<typeof useAttemptRelease> | null } = { current: null };
    const Probe = () => {
      const release = useAttemptRelease('stage-1', heldScene as never, true);
      useEffect(() => {
        captured.current = release;
      });
      return null;
    };
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    roots.push(root);
    await act(async () => root.render(createElement(Probe)));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(captured.current!.proofUngradable).toBe(false);
    await act(async () => captured.current!.afterOutcome('scene-held', grade('not_gradable')));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(captured.current!.proofUngradable).toBe(true);
    expect(captured.current!.held).not.toBeNull();
  });

  it('the held panel says the answer cannot be checked now (not the plain "locked")', () => {
    const host = render(
      createElement(HeldScenePanel, {
        held: marker,
        pending: false,
        proofUngradable: true,
        onShowSolution: vi.fn(),
      }),
    );
    expect(host.textContent).toContain('activity.held.attemptUngradable');
    expect(host.textContent).not.toContain('activity.held.solutionLocked');
    expect(host.textContent).not.toContain('activity.held.showSolution');
  });
});
