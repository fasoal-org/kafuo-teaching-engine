// @vitest-environment jsdom
/**
 * GTP fix-plan V1.1 D3-review m2 (6 Dec 2026): coverage of the verified-attempt test and its
 * wiring. A recorded `partial` is a verified attempt (contract K5: correct / incorrect /
 * partial) and re-reads the held scene once the activity ends; `unanswered`,
 * `pending_review` and `not_gradable` never re-read. The chrome's `.then(afterOutcome)` wiring
 * is covered end to end by `gtp11-d3review-m1-release-after-activity.test.ts`.
 */
import { act, createElement, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { isVerifiedAttemptGrade, useAttemptRelease } from '@/lib/playback/use-attempt-release';
import { useStageStore } from '@/lib/store';

const grade = (status: string | null, recorded = true) => ({
  status,
  code: null,
  explanation: null,
  feedback: null,
  recorded,
  retryable: false,
  recordState: recorded ? 'recorded' : 'pending',
  provenance: null,
});

const heldScene = {
  id: 'scene-held',
  stageId: 'stage-1',
  type: 'slide',
  title: 'Held',
  order: 1,
  content: { type: 'slide', canvas: { elements: [] } },
  actions: [{ id: 'act-proof', type: 'activity' }],
  attemptBoundary: {
    state: 'held',
    activityId: 'independent_attempt:scene-held',
    activityClass: 'independent_attempt',
    itemsCard: null,
    releaseEvents: ['verified_attempt'],
  },
};
const released = { ...heldScene, attemptBoundary: undefined };

describe('D3-review m2: isVerifiedAttemptGrade', () => {
  it('a recorded partial is a verified attempt', () => {
    expect(isVerifiedAttemptGrade(grade('partial') as never)).toBe(true);
    expect(isVerifiedAttemptGrade(grade('partial', false) as never)).toBe(false);
  });

  it('unanswered, pending_review and not_gradable never are', () => {
    for (const status of ['unanswered', 'pending_review', 'not_gradable']) {
      expect(isVerifiedAttemptGrade(grade(status) as never)).toBe(false);
    }
  });
});

describe('D3-review m2: afterOutcome re-reads only for a verified attempt', () => {
  const roots: Root[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) act(() => root.unmount());
    vi.unstubAllGlobals();
  });

  async function mount(activityOpen: boolean) {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const fetchMock = vi.fn(async () => Response.json(heldScene));
    vi.stubGlobal('fetch', fetchMock);
    useStageStore.setState({ scenes: [heldScene as never] });
    const captured: { current: ReturnType<typeof useAttemptRelease> | null } = { current: null };
    const onReleased = vi.fn();
    const Probe = ({ open }: { open: boolean }) => {
      const release = useAttemptRelease('stage-1', heldScene as never, true, null, {
        activityOpen: open,
        onReleased,
      });
      useEffect(() => {
        captured.current = release;
      });
      return null;
    };
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    roots.push(root);
    await act(async () => root.render(createElement(Probe, { open: activityOpen })));
    return {
      fetchMock,
      onReleased,
      state: () => captured.current!,
      setOpen: (open: boolean) => act(async () => root.render(createElement(Probe, { open }))),
    };
  }

  it('partial: deferred while the activity is open, re-read and swapped once it ends', async () => {
    const probe = await mount(true);
    expect(probe.fetchMock).toHaveBeenCalledTimes(1); // the entry re-read
    probe.fetchMock.mockImplementation(async () => Response.json(released));
    await act(async () =>
      probe.state().afterOutcome('scene-held', grade('partial') as never, 'act-proof'),
    );
    expect(probe.fetchMock).toHaveBeenCalledTimes(1);
    await probe.setOpen(false);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(probe.fetchMock).toHaveBeenCalledTimes(2);
    expect(probe.onReleased).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'scene-held' }),
      'act-proof',
    );
    const swapped = useStageStore.getState().scenes[0] as unknown as Record<string, unknown>;
    expect(swapped.attemptBoundary).toBeUndefined();
  });

  it('unanswered, pending_review, not_gradable: no re-read, even after the activity ends', async () => {
    const probe = await mount(true);
    for (const status of ['unanswered', 'pending_review', 'not_gradable']) {
      await act(async () =>
        probe.state().afterOutcome('scene-held', grade(status) as never, 'act-proof'),
      );
    }
    await probe.setOpen(false);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(probe.fetchMock).toHaveBeenCalledTimes(1);
    expect(probe.onReleased).not.toHaveBeenCalled();
    // not_gradable (C-review m8) still says so on the held panel.
    expect(probe.state().proofUngradable).toBe(true);
  });
});
