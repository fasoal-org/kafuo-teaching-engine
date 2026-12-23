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

/** A board of 900 units in a window as high, under one finger, with its frames in our hands. */
async function board(slides: boolean) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const frames: (() => void)[] = [];
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => frames.push(run));
  vi.stubGlobal('cancelAnimationFrame', () => {});
  const el = document.createElement('div');
  const root = createRoot(el);
  const explore = vi.fn(),
    onTap = vi.fn(),
    onSlide = vi.fn();
  await act(async () =>
    root.render(
      createElement(BoardScroll, {
        label: 'review',
        interactive: false,
        explore,
        onTap,
        ...(slides && { onSlide }),
        viewHeight: 900,
        view: { top: 200, maxTop: 400 },
      }),
    ),
  );
  const surface = el.querySelector('[aria-hidden]')!;
  Object.defineProperty(surface, 'clientHeight', { value: 900 });
  Object.assign(surface, { setPointerCapture: () => {}, hasPointerCapture: () => true });
  const point = (type: string, [clientX, clientY]: number[]) =>
    surface.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX, clientY }));
  return {
    surface,
    explore,
    onTap,
    onSlide,
    frames,
    frame: () => frames.splice(0).forEach((run) => run()),
    drag(...points: number[][]) {
      point('pointerdown', points[0]!);
      for (const next of points.slice(1)) point('pointermove', next);
    },
    lift: () => point('pointerup', [0, 0]),
    /** False when the browser may not use this movement itself. */
    wheel: (deltaX: number, deltaY: number) =>
      surface.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          deltaX,
          deltaY,
          clientX: 300,
          clientY: 100,
        }),
      ),
    async close() {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    },
  };
}

it('moves sideways from where the drag began, once a frame, and never along the board', async () => {
  const it = await board(true);
  try {
    expect(it.surface.className).toContain('touch-none');
    // Up to 6 pixels nothing is chosen. What was moved until then is not lost.
    it.drag([300, 100], [294, 100]);
    expect(it.frames).toHaveLength(0);
    it.drag([300, 100], [290, 103], [270, 160]);
    expect(it.frames).toHaveLength(1);
    it.frame();
    expect(it.onSlide.mock.calls).toEqual([[{ x: 300, y: 100, top: 200 }, 30]]);
    it.lift();
    expect(it.explore).not.toHaveBeenCalled();
    expect(it.onTap).not.toHaveBeenCalled();
  } finally {
    await it.close();
  }
});

it('keeps a drag along the board and a tap as they are beside wide equations', async () => {
  const it = await board(true);
  try {
    it.drag([300, 100], [303, 80], [200, 50]);
    expect(it.explore.mock.calls).toEqual([[220], [250]]);
    it.lift();
    expect(it.onTap).not.toHaveBeenCalled();
    it.drag([300, 100], [296, 100]);
    it.lift();
    expect(it.onTap).toHaveBeenCalledExactlyOnceWith({ x: 300, y: 100 });
    expect(it.frames).toHaveLength(0);
    expect(it.onSlide).not.toHaveBeenCalled();
  } finally {
    await it.close();
  }
});

it('takes a sideways swipe for the equation and leaves the other to the board', async () => {
  const it = await board(true);
  try {
    expect(it.wheel(20, 1)).toBe(false);
    // One swipe: a small slip at its end does not scroll the board.
    it.wheel(0, 2);
    it.wheel(15, 0);
    it.frame();
    expect(it.onSlide.mock.calls).toEqual([[{ x: 300, y: 100, top: 200 }, 35]]);
    expect(it.explore).not.toHaveBeenCalled();
  } finally {
    await it.close();
  }
  const other = await board(true);
  try {
    expect(other.wheel(1, 20)).toBe(true);
    expect(other.explore).toHaveBeenCalledExactlyOnceWith(220);
    expect(other.frames).toHaveLength(0);
  } finally {
    await other.close();
  }
});

it('changes nothing on a board without a wide equation', async () => {
  const it = await board(false);
  try {
    expect(it.surface.className).toContain('touch-pan-x');
    it.drag([300, 100], [290, 96]);
    expect(it.explore).toHaveBeenLastCalledWith(204);
    expect(it.wheel(20, 1)).toBe(true);
    expect(it.explore).toHaveBeenLastCalledWith(201);
    expect(it.frames).toHaveLength(0);
  } finally {
    await it.close();
  }
});

it('opens zoom at the Arabic reading edge and preserves centered non-Arabic diagrams', () => {
  expect(boardZoomOffset('ar-SA', 780, 390)).toBe(390);
  expect(boardZoomOffset('en', 780, 390)).toBe(195);
  expect(boardZoomOffset('ar', 390, 410)).toBe(0);
});
