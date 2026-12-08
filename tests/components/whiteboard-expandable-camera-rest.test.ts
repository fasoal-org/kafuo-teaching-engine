// @vitest-environment jsdom

/**
 * Finding 2 of the independent review of P6 (commit 20587e56), at the expandable canvas
 * (`components/whiteboard/whiteboard-canvas.tsx`, `cameraAfter` and the move effect):
 *
 * - a move the engine bounds below one frame is set, not eased: no frame of so short a
 *   move is sure to be painted;
 * - the camera rests one frame at its destination before a jump or a set leaves it, also
 *   when the move there has just ended and that destination has not been painted at rest
 *   yet. Before, it rested only while a move was still in flight.
 *
 * The board is the ladder of the canvas tests: 100 texts, text `k` at `y = 200 × k`, in a
 * 1000 × 562.5 container. An animation frame is 16 ms of the fake clock, on a grid that
 * starts with the test; a commit is painted two frames on. A layer placed for the view
 * `v` reads `translate(0px, −(v − origin)px)`: −700 at 9700 (origin 9000), −900 at 9900.
 */
import { act, createElement, forwardRef, Fragment, type ReactNode } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('motion/react', () => ({
  AnimatePresence: ({ children }: { children: ReactNode }) =>
    createElement(Fragment, null, children),
  motion: {
    div: forwardRef(function MotionDiv(
      {
        initial,
        animate,
        exit: _exit,
        layout: _layout,
        children,
        ...rest
      }: Record<string, unknown> & { children?: ReactNode },
      ref,
    ) {
      return createElement(
        'div',
        {
          ...rest,
          ref,
          'data-motion-initial': JSON.stringify(initial ?? null),
          'data-motion-animate': JSON.stringify(animate ?? null),
        },
        children,
      );
    }),
  },
}));
vi.mock('@/components/slide-renderer/Editor/ScreenElement', () => ({
  ScreenElement: ({ elementInfo }: { elementInfo: { id: string } }) =>
    createElement('div', { 'data-probe-id': elementInfo.id }),
}));
vi.mock('@/lib/hooks/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}));

import {
  addLectureBoardElement,
  endLectureBoard,
  setLectureBoardView,
  watchLectureBoardPresentation,
  type LectureBoardFrame,
} from '@/lib/action/lecture-board';

import {
  boardText,
  env,
  installBrowser,
  layerOf,
  mountCanvas,
  openExpandableBoard,
  resetBrowser,
  type Mounted,
} from './whiteboard-canvas-harness';

const FRAME = 16;
const AT_9700 = 'translate(0px, -700px) scale(1)';
const AT_9900 = 'translate(0px, -900px) scale(1)';
/** A jump to 2000 from below: set one window before its end (2562.5), eased to 2000. */
const JUMP_TO_2000 = [
  { transform: 'translate(0px, -1437.5px) scale(1)' },
  { transform: 'translate(0px, -875px) scale(1)' },
];

const mounts: Mounted[] = [];
const frames: LectureBoardFrame[] = [];
let unwatch = () => {};

async function write(change: () => void): Promise<void> {
  await act(async () => {
    change();
  });
}
async function later(ms: number): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
}
/** The ladder seen at 9100, with its first frame painted: the camera is at rest there. */
async function ladderAtRest(): Promise<Mounted> {
  openExpandableBoard('scene-1', { extent: 20000, view: 9100 });
  for (let k = 0; k < 100; k += 1) addLectureBoardElement(boardText(`e${k}`, 200 * k));
  const mounted = await mountCanvas();
  mounts.push(mounted);
  await later(2 * FRAME);
  return mounted;
}
const transformOf = (mounted: Mounted): string => layerOf(mounted.container)!.style.transform;

beforeAll(() => {
  installBrowser();
});
beforeEach(() => {
  vi.useFakeTimers();
  resetBrowser();
  endLectureBoard();
  frames.length = 0;
  unwatch = watchLectureBoardPresentation({
    presented: (frame) => frames.push(frame),
    ended: () => {},
  });
});
afterEach(async () => {
  for (const mounted of mounts.splice(0)) {
    await act(async () => mounted.root.unmount());
  }
  unwatch();
  vi.useRealTimers();
});

describe('a bound under one frame', () => {
  it.each([1, 10, 16])('a move bounded to %s ms is set: nothing is animated', async (bound) => {
    const mounted = await ladderAtRest();
    await write(() => setLectureBoardView(9700, bound));
    expect(env.animations).toEqual([]);
    expect(transformOf(mounted)).toBe(AT_9700);
    // It is painted and reported like any view.
    await later(2 * FRAME);
    expect(frames.map((frame) => frame.view)).toEqual([9100, 9700]);
  });

  it('a move bounded to one frame or more is eased for that long', async () => {
    await ladderAtRest();
    await write(() => setLectureBoardView(9700, 17));
    expect(env.animations).toHaveLength(1);
    expect(env.animations[0]!.options).toEqual({ duration: 17, easing: 'ease-out' });
  });

  it('a set that follows a move in flight still rests at that move’s destination first', async () => {
    const mounted = await ladderAtRest();
    await write(() => setLectureBoardView(9700));
    await later(FRAME);
    await write(() => setLectureBoardView(9900, 10)); // under one frame: a set
    expect(transformOf(mounted)).toBe(AT_9700);
    expect(env.animations).toHaveLength(1);
    await later(2 * FRAME);
    expect(transformOf(mounted)).toBe(AT_9900);
    expect(env.animations).toHaveLength(1);
  });
});

describe('a move that has just ended', () => {
  /**
   * The sequence of the review. The move to 9700 is bounded to 20 ms. It starts at 32 (two
   * frames after the mount) and ends at 52: after the frame at 48 and before the frame at
   * 64. Its view is reported in the frame at 64, before that frame's paint, and the engine
   * writes the next view on that report. The camera is at rest at 9700, and no painted
   * frame has shown it there yet.
   */
  async function moveJustEnded(): Promise<Mounted> {
    const mounted = await ladderAtRest();
    await write(() => setLectureBoardView(9700, 20));
    expect(env.animations).toHaveLength(1);
    await later(20); // 52: the move is over
    expect(transformOf(mounted)).toBe(AT_9700);
    await later(12); // 64: the view is reported
    expect(frames.map((frame) => frame.view)).toEqual([9100, 9700]);
    return mounted;
  }

  it('a jump of more than two windows rests one frame at that destination, then starts', async () => {
    const mounted = await moveJustEnded();
    await write(() => setLectureBoardView(2000)); // 7,700 units away
    // Not started: the camera is at rest at 9700, which is painted first.
    expect(env.animations).toHaveLength(1);
    expect(transformOf(mounted)).toBe(AT_9700);
    await later(FRAME); // 80: the rest frame is drawn, and painted after it
    expect(env.animations).toHaveLength(1);
    expect(transformOf(mounted)).toBe(AT_9700);
    await later(FRAME); // 96: the frame after that paint; the jump starts
    expect(env.animations).toHaveLength(2);
    expect(env.animations[1]!.keyframes).toEqual(JUMP_TO_2000);
  });

  it('a view that is set rests one frame there too', async () => {
    const mounted = await moveJustEnded();
    await write(() => setLectureBoardView(9900, 0));
    expect(transformOf(mounted)).toBe(AT_9700);
    await later(FRAME);
    expect(transformOf(mounted)).toBe(AT_9700);
    await later(FRAME);
    expect(transformOf(mounted)).toBe(AT_9900);
    expect(env.animations).toHaveLength(1);
  });

  it('a held-back view is reported only once the camera has taken it', async () => {
    await moveJustEnded();
    await write(() => setLectureBoardView(2000));
    await later(2 * FRAME);
    expect(frames.map((frame) => frame.view)).toEqual([9100, 9700]);
    await later(2 * FRAME);
    expect(frames.map((frame) => frame.view)).toEqual([9100, 9700, 2000]);
  });

  it('once that destination has been painted at rest, a jump leaves it at once', async () => {
    const mounted = await moveJustEnded();
    await later(2 * FRAME); // the frames at 80 and 96: painted at rest
    await write(() => setLectureBoardView(2000));
    expect(env.animations).toHaveLength(2);
    expect(env.animations[1]!.keyframes).toEqual(JUMP_TO_2000);
    expect(transformOf(mounted)).not.toBe(AT_9700);
  });

  it('a short move needs no rest: its first frame is the destination before it', async () => {
    await moveJustEnded();
    await write(() => setLectureBoardView(10300));
    expect(env.animations).toHaveLength(2);
    expect(env.animations[1]!.keyframes[0]).toEqual({ transform: AT_9700 });
  });
});
