// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { BoardScroll } from '@/components/whiteboard/BoardScroll';
import { expect, it } from 'vitest';
import type { Scene } from '@/lib/types/stage';
import { boardZoomOffset, lessonTiming, lessonTime } from '@/components/whiteboard/lesson-flow';
const clip = (ms: number) =>
  ({
    type: 'whiteboard-episode',
    actions: [{ type: 'speech', audioProvenance: { measuredDurationMs: ms } }],
  }) as Scene;
it('counts measured audio across topics without inventing a quiz duration', () => {
  const scenes = [clip(28896), { type: 'quiz' } as Scene, clip(44952)];
  expect(lessonTiming(scenes, 2)).toEqual({ before: 28896, total: 73848 });
  expect(lessonTime(73848)).toBe('01:13');
});
it('falls back to the authorized clip when timing is incomplete', () => {
  expect(lessonTiming([clip(0), clip(1000)], 1)).toBeUndefined();
});

it('pans while zoomed and bounds wheel review to the written board', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const el = document.createElement('div');
  const root = createRoot(el);
  const explore = vi.fn(),
    pan = vi.fn();
  try {
    await act(async () =>
      root.render(
        createElement(BoardScroll, {
          label: 'review',
          interactive: false,
          pan,
          explore,
          view: { top: 200, maxTop: 400 },
        }),
      ),
    );
    const surface = el.querySelector('[aria-hidden]')!;
    surface.dispatchEvent(
      new WheelEvent('wheel', { bubbles: true, deltaX: 35, deltaY: -1, deltaMode: 2 }),
    );
    expect(explore).toHaveBeenCalledWith(0);
    expect(pan).toHaveBeenCalledWith(35);
    surface.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 2, deltaMode: 2 }));
    expect(explore).toHaveBeenLastCalledWith(400);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('opens zoom at the Arabic reading edge and preserves centered non-Arabic diagrams', () => {
  expect(boardZoomOffset('ar-SA', 780, 390)).toBe(390);
  expect(boardZoomOffset('en', 780, 390)).toBe(195);
  expect(boardZoomOffset('ar', 390, 410)).toBe(0);
});
