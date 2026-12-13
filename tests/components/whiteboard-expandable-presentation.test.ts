// @vitest-environment jsdom

/**
 * What the expandable canvas presents of the engine's camera events
 * (`components/whiteboard/whiteboard-canvas.tsx`), and what it tells the engine back:
 *
 * - a focus is never passed over: a view that arrives during a move finishes that move at
 *   its destination, and when the new one shows nothing of where it comes from (a jump of
 *   more than two windows, or a view that is set with no move) the camera rests one frame
 *   at the earlier destination first;
 * - the engine may bound the eased move to a view;
 * - each painted frame of a teaching view is reported, with the real window, and so is the
 *   end of the presentation;
 * - an element animates its entrance, and forms part by part, only when it is mounted in
 *   the render that adds it; an element the view reaches later is shown in its final state.
 *
 * The board is the ladder of the canvas tests: 100 texts, text `k` at `y = 200 × k`, in a
 * 1000 × 562.5 container, so the scale is 1 and the window is 562.5. An animation frame is
 * 16 ms of the fake clock, and a commit is painted two frames on.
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
  ScreenElement: ({
    elementInfo,
    elementIndex,
    animate,
  }: {
    elementInfo: { id: string };
    elementIndex: number;
    animate?: boolean;
  }) =>
    createElement('div', {
      'data-probe-id': elementInfo.id,
      'data-probe-index': elementIndex,
      'data-probe-animate': String(animate === true),
      'data-probe-info': JSON.stringify(elementInfo),
    }),
}));
vi.mock('@/lib/hooks/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}));

import {
  addLectureBoardElement,
  endLectureBoard,
  lectureBoardWindowHeight,
  openLectureBoard,
  setLectureBoardNavigable,
  setLectureBoardView,
  watchLectureBoardPresentation,
  type LectureBoardFrame,
} from '@/lib/action/lecture-board';
import { useCanvasStore } from '@/lib/store/canvas';
import { buildBoardBandIndex } from '@/lib/whiteboard/board-band-index';

import {
  boardText,
  drag,
  env,
  installBrowser,
  layerOf,
  mountCanvas,
  mountedIds,
  openExpandableBoard,
  probesOf,
  resetBrowser,
  resizeContainer,
  type Mounted,
} from './whiteboard-canvas-harness';

const SCENE = 'scene-1';
const FRAME = 16;
const ENTRANCE = { opacity: 0, scale: 0.92, y: 8, filter: 'blur(4px)' };

const record = () => useCanvasStore.getState().lectureBoard!;
const mounts: Mounted[] = [];
const frames: LectureBoardFrame[] = [];
const ended: string[] = [];
let unwatch = () => {};

async function mount(): Promise<Mounted> {
  const mounted = await mountCanvas();
  mounts.push(mounted);
  return mounted;
}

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

async function ladderAt(view: number, state: { navigable?: boolean } = {}): Promise<Mounted> {
  openExpandableBoard(SCENE, { extent: 20000, view, ...state });
  for (let k = 0; k < 100; k += 1) addLectureBoardElement(boardText(`e${k}`, 200 * k));
  return mount();
}

const transformOf = (mounted: Mounted): string => layerOf(mounted.container)!.style.transform;
const probe = (mounted: Mounted, id: string) =>
  probesOf(mounted.container).find((entry) => entry.id === id);
const viewsReported = (): number[] => frames.map((frame) => frame.view);

beforeAll(() => {
  installBrowser();
});

beforeEach(() => {
  vi.useFakeTimers();
  resetBrowser();
  endLectureBoard();
  frames.length = 0;
  ended.length = 0;
  unwatch = watchLectureBoardPresentation({
    presented: (frame) => frames.push(frame),
    ended: (boardId) => ended.push(boardId),
  });
});

afterEach(async () => {
  for (const mounted of mounts.splice(0)) {
    await act(async () => mounted.root.unmount());
  }
  unwatch();
  vi.useRealTimers();
});

describe('a view that arrives while a move is in flight', () => {
  it('a jump of more than two windows: the earlier destination is painted at rest first', async () => {
    const mounted = await ladderAt(9100);
    await write(() => setLectureBoardView(9700));
    expect(env.animations).toHaveLength(1);
    await later(FRAME);
    // 7,700 units away: more than two windows.
    await write(() => setLectureBoardView(2000));
    // The first move is finished at 9700 and the camera rests there: 9700 … 10262.5 is
    // bands 17 … 18, rendered 16 … 19, origin 9000. No second animation has started.
    expect(env.animations).toHaveLength(1);
    expect(env.animations[0]!.cancelled).toBe(true);
    expect(transformOf(mounted)).toBe('translate(0px, -700px) scale(1)');
    expect(mountedIds(mounted.container)).toContain('e49'); // y 9800, in the window at 9700
    expect(mountedIds(mounted.container)).not.toContain('e10'); // y 2000

    // One frame on, the rest frame is not painted yet: still at rest.
    await later(FRAME);
    expect(env.animations).toHaveLength(1);
    expect(transformOf(mounted)).toBe('translate(0px, -700px) scale(1)');

    // The frame after it, the jump starts: one window before its end, on the side it comes
    // from. 2000 … 3125 is bands 3 … 5, rendered 2 … 6, origin 1125.
    await later(FRAME);
    expect(env.animations).toHaveLength(2);
    expect(env.animations[1]).toEqual({
      keyframes: [
        { transform: 'translate(0px, -1437.5px) scale(1)' },
        { transform: 'translate(0px, -875px) scale(1)' },
      ],
      options: { duration: 450, easing: 'ease-out' },
      cancelled: false,
    });
    expect(mountedIds(mounted.container)).toContain('e10');
    await later(450);
    expect(transformOf(mounted)).toBe('translate(0px, -875px) scale(1)');
  });

  it('a short move starts from the earlier destination, which is its first frame', async () => {
    const mounted = await ladderAt(9100);
    await write(() => setLectureBoardView(9700));
    await later(FRAME);
    await write(() => setLectureBoardView(10300));
    // No frame is held back: the second move starts at once, from 9700.
    expect(env.animations).toHaveLength(2);
    expect(env.animations[1]!.keyframes[0]).toEqual({
      transform: 'translate(0px, -700px) scale(1)',
    });
    expect(mountedIds(mounted.container)).toContain('e49');
  });

  it('a jump from rest starts at once: nothing is in flight to finish', async () => {
    await ladderAt(9100);
    await write(() => setLectureBoardView(2000));
    expect(env.animations).toHaveLength(1);
    expect(env.animations[0]!.keyframes).toEqual([
      { transform: 'translate(0px, -1437.5px) scale(1)' },
      { transform: 'translate(0px, -875px) scale(1)' },
    ]);
  });

  it('a view that is set with no move rests one frame at the earlier destination too', async () => {
    const mounted = await ladderAt(9100);
    await write(() => setLectureBoardView(9700));
    await later(FRAME);
    await write(() => setLectureBoardView(9900, 0));
    expect(transformOf(mounted)).toBe('translate(0px, -700px) scale(1)');
    await later(2 * FRAME);
    // 9900 … 10462.5: bands 17 … 18, origin 9000. Set, not animated.
    expect(transformOf(mounted)).toBe('translate(0px, -900px) scale(1)');
    expect(env.animations).toHaveLength(1);
  });

  it('under reduced motion every view is set at once and nothing is held back', async () => {
    env.reducedMotion = true;
    const mounted = await ladderAt(9100);
    await write(() => setLectureBoardView(9700));
    await write(() => setLectureBoardView(2000));
    expect(env.animations).toEqual([]);
    expect(transformOf(mounted)).toBe('translate(0px, -875px) scale(1)');
  });

  it('three distant views, each written a painted frame after the one before: every one is on screen', async () => {
    const mounted = await ladderAt(9100);
    const seen: string[] = [];
    const look = () => {
      const transform = transformOf(mounted);
      if (seen[seen.length - 1] !== transform) seen.push(transform);
    };
    // The engine writes the next view when the frame of the one before is reported.
    for (const view of [15000, 2000, 18000]) {
      const reported = frames.length;
      await write(() => setLectureBoardView(view));
      look();
      for (let frame = 0; frame < 8 && frames.length === reported; frame += 1) {
        await later(FRAME);
        look();
      }
      expect(frames[frames.length - 1]!.view).toBe(view);
    }
    await later(450);
    look();
    // The layer's place is where its move ends. In turn:
    // - the jump to 15000 (14437.5 … 15562.5: rendered bands 24 … 28, origin 13500);
    // - at rest at 15000 for the frame before the next jump (origin 14062.5);
    // - the jump to 2000 and the rest there (origin 1125 for both);
    // - the jump to 18000 (17437.5 … 18562.5: rendered 30 … 33, origin 16875);
    // - at rest at 18000 (rendered 31 … 33, origin 17437.5).
    expect(seen).toEqual([
      'translate(0px, -1500px) scale(1)',
      'translate(0px, -937.5px) scale(1)',
      'translate(0px, -875px) scale(1)',
      'translate(0px, -1125px) scale(1)',
      'translate(0px, -562.5px) scale(1)',
    ]);
    // Three moves, one for each view: the second and the third were each held back one
    // frame, because the move before them was still in flight.
    expect(env.animations).toHaveLength(3);
  });
});

describe('the bound the engine puts on a move', () => {
  it('eases for the bound when it is shorter than the default', async () => {
    const mounted = await ladderAt(9100);
    await write(() => setLectureBoardView(9700, 120));
    expect(env.animations[0]!.options).toEqual({ duration: 120, easing: 'ease-out' });
    // In flight the range is the union of start and end; at rest it is the end range.
    await later(119);
    expect(mountedIds(mounted.container)).toContain('e44'); // y 8800: only in the union
    await later(1);
    expect(mountedIds(mounted.container)).not.toContain('e44');
    expect(transformOf(mounted)).toBe('translate(0px, -700px) scale(1)');
  });

  it('never eases for longer than the default', async () => {
    await ladderAt(9100);
    await write(() => setLectureBoardView(9700, 5000));
    expect(env.animations[0]!.options.duration).toBe(450);
  });

  it('a bound of 0 sets the view', async () => {
    const mounted = await ladderAt(9100);
    await write(() => setLectureBoardView(9700, 0));
    expect(env.animations).toEqual([]);
    expect(transformOf(mounted)).toBe('translate(0px, -700px) scale(1)');
  });

  it('goes with its view: the next view without one takes the default again', async () => {
    await ladderAt(9100);
    await write(() => setLectureBoardView(9700, 120));
    await later(120);
    expect(record().viewMoveMs).toBe(120);
    await write(() => setLectureBoardView(10300));
    expect(record()).not.toHaveProperty('viewMoveMs');
    expect(env.animations[1]!.options.duration).toBe(450);
  });

  it('does not bound the return on resume', async () => {
    const mounted = await ladderAt(9100);
    await write(() => setLectureBoardView(9700, 0));
    await write(() => setLectureBoardNavigable(true));
    await drag(mounted.container, 0, -300);
    expect(transformOf(mounted)).toBe('translate(0px, -1000px) scale(1)');
    await write(() => setLectureBoardNavigable(false));
    // The return is a move of its own, from the viewer's range back to the teaching view.
    expect(env.animations).toHaveLength(1);
    expect(env.animations[0]!.options.duration).toBe(450);
  });
});

describe('what the canvas reports', () => {
  it('reports the first frame of a board, two frames after its commit, with the window', async () => {
    await ladderAt(9100);
    await later(FRAME);
    expect(frames).toEqual([]);
    await later(FRAME);
    expect(frames).toEqual([{ boardId: record().whiteboard.id, view: 9100, windowHeight: 562.5 }]);
    expect(lectureBoardWindowHeight()).toBe(562.5);
  });

  it('reports each view once its commit is painted, with the value as it was written', async () => {
    await ladderAt(9100);
    await later(2 * FRAME);
    await write(() => setLectureBoardView(9700));
    await later(FRAME);
    expect(viewsReported()).toEqual([9100]);
    await later(FRAME);
    expect(viewsReported()).toEqual([9100, 9700]);
    // A view the board's range brings back to the bottom is reported as it was written.
    // The move has ended and its destination is painted at rest before the jump leaves it.
    await later(450);
    await later(2 * FRAME);
    await write(() => setLectureBoardView(25000));
    await later(2 * FRAME);
    expect(viewsReported()).toEqual([9100, 9700, 25000]);
  });

  it('a view that is held back is reported only once the camera has taken it', async () => {
    await ladderAt(9100);
    await later(2 * FRAME);
    await write(() => setLectureBoardView(9700));
    await later(2 * FRAME);
    await write(() => setLectureBoardView(2000)); // held back: the camera rests at 9700
    await later(2 * FRAME); // the rest frame is painted; the jump starts
    expect(viewsReported()).toEqual([9100, 9700]);
    await later(2 * FRAME); // the jump's first frame is painted
    expect(viewsReported()).toEqual([9100, 9700, 2000]);
  });

  it('reports the real window of a container that is not 16:9', async () => {
    // 500 × 900: scale min(0.5, 1.6) = 0.5, so the window is 900 ÷ 0.5 = 1800 units.
    env.width = 500;
    env.height = 900;
    await ladderAt(9100);
    await later(2 * FRAME);
    expect(frames[0]!.windowHeight).toBe(1800);
    expect(lectureBoardWindowHeight()).toBe(1800);
    // A resize is reported with the frame painted after it.
    await resizeContainer(1000, 562.5);
    await later(2 * FRAME);
    expect(frames[frames.length - 1]!.windowHeight).toBe(562.5);
    expect(lectureBoardWindowHeight()).toBe(562.5);
  });

  it('reports no frame of the viewer’s own pan, and the teaching view again after the return', async () => {
    const mounted = await ladderAt(9100, { navigable: true });
    await later(2 * FRAME);
    await drag(mounted.container, 0, -300);
    await later(4 * FRAME);
    expect(viewsReported()).toEqual([9100]);
    await write(() => setLectureBoardNavigable(false));
    await later(2 * FRAME);
    expect(viewsReported()).toEqual([9100, 9100]);
  });

  it('reports the end of the presentation when the canvas is unmounted', async () => {
    const mounted = await ladderAt(9100);
    const boardId = record().whiteboard.id;
    await act(async () => mounted.root.unmount());
    mounts.splice(mounts.indexOf(mounted), 1);
    expect(ended).toEqual([boardId]);
    // A report that was still waiting for its frame is never sent.
    await later(4 * FRAME);
    expect(frames).toEqual([]);
  });

  it('reports the end of one board and the first frame of the next when the board changes', async () => {
    await ladderAt(9100);
    await later(2 * FRAME);
    const first = record().whiteboard.id;
    await write(() => {
      const elements = [boardText('p0', 2100)];
      useCanvasStore.setState({
        lectureBoard: {
          ...record(),
          whiteboard: { ...record().whiteboard, id: 'lecture-board-published', elements },
          index: buildBoardBandIndex(elements),
          extent: 3000,
          view: 2000,
        },
      });
    });
    expect(ended).toEqual([first]);
    await later(2 * FRAME);
    expect(frames[frames.length - 1]).toEqual({
      boardId: 'lecture-board-published',
      view: 2000,
      windowHeight: 562.5,
    });
  });
});

describe('the entrance of an element and the camera', () => {
  it('a landing whose view is written with it enters and forms at its landing', async () => {
    const mounted = await ladderAt(9100);
    await write(() => {
      setLectureBoardView(9900);
      addLectureBoardElement(boardText('n', 10300));
    });
    expect(probe(mounted, 'n')!.initial).toEqual(ENTRANCE);
    expect(probe(mounted, 'n')!.animate).toBe(true);
  });

  it('two landings in the same tick with distant targets: both views are presented in order; the first enters, the second is shown complete when its view arrives', async () => {
    const mounted = await ladderAt(9100);
    await later(2 * FRAME);
    // One tick: both elements land. The engine writes the first landing's view with it and
    // keeps the second until the frame of the first is reported.
    await write(() => {
      setLectureBoardView(9900);
      addLectureBoardElement(boardText('first', 10300));
      addLectureBoardElement(boardText('second', 15200));
    });
    expect(probe(mounted, 'first')!.initial).toEqual(ENTRANCE);
    expect(probe(mounted, 'first')!.animate).toBe(true);
    // The second is on the board, outside the rendered range: not mounted, not lost.
    expect(probe(mounted, 'second')).toBeUndefined();
    expect(record().whiteboard.elements.map((element) => element.id)).toContain('second');
    await later(2 * FRAME);
    expect(viewsReported()).toEqual([9100, 9900]);

    await write(() => setLectureBoardView(14900));
    // A jump during a move: the first destination is painted at rest, then the jump.
    expect(transformOf(mounted)).toBe('translate(0px, -900px) scale(1)');
    await later(2 * FRAME);
    expect(env.animations).toHaveLength(2);
    // The view reached it: it is shown in its final state, with no entrance and no formation.
    expect(probe(mounted, 'second')!.initial).toBe(false);
    expect(probe(mounted, 'second')!.animate).toBe(false);
    await later(2 * FRAME);
    expect(viewsReported()).toEqual([9100, 9900, 14900]);
  });

  it('a landing whose camera event is served two frames later is shown complete', async () => {
    const mounted = await ladderAt(9100);
    await write(() => addLectureBoardElement(boardText('late', 15200)));
    expect(probe(mounted, 'late')).toBeUndefined();
    await later(2 * FRAME);
    await write(() => setLectureBoardView(14900));
    expect(probe(mounted, 'late')!.initial).toBe(false);
    expect(probe(mounted, 'late')!.animate).toBe(false);
    await later(450);
    expect(probe(mounted, 'late')!.initial).toBe(false);
  });

  it('a manual pan that reaches a landed element shows it complete', async () => {
    const mounted = await ladderAt(9100, { navigable: true });
    await write(() => addLectureBoardElement(boardText('below', 11500)));
    expect(probe(mounted, 'below')).toBeUndefined();
    await drag(mounted.container, 0, -2200);
    expect(probe(mounted, 'below')!.initial).toBe(false);
    expect(probe(mounted, 'below')!.animate).toBe(false);
  });

  it('a board published after a seek is shown complete: nothing enters and nothing moves', async () => {
    const mounted = await ladderAt(9100);
    await write(() => {
      const elements = [boardText('p0', 2100), boardText('p1', 2200)];
      useCanvasStore.setState({
        lectureBoard: {
          ...record(),
          whiteboard: { ...record().whiteboard, id: 'lecture-board-published', elements },
          index: buildBoardBandIndex(elements),
          extent: 3000,
          view: 2000,
        },
      });
    });
    expect(env.animations).toEqual([]);
    for (const id of ['p0', 'p1']) {
      expect(probe(mounted, id)!.initial).toBe(false);
      expect(probe(mounted, id)!.animate).toBe(false);
    }
  });
});

describe('a board that is shown again (minimized and brought back, or reopened)', () => {
  it('the expandable branch shows every element complete; the legacy branch plays every entrance again', async () => {
    // The overlay unmounts the canvas while the board is not visible, and mounts it again.
    openExpandableBoard(SCENE, { extent: 562.5, view: 0 });
    for (let k = 0; k < 3; k += 1) addLectureBoardElement(boardText(`e${k}`, 60 + 100 * k));
    const expandable = await mount();
    await act(async () => expandable.root.unmount());
    mounts.splice(mounts.indexOf(expandable), 1);
    const again = await mount();
    expect(probesOf(again.container)).toHaveLength(3);
    for (const entry of probesOf(again.container)) {
      expect(entry.initial).toBe(false);
      expect(entry.animate).toBe(false);
    }
    await act(async () => again.root.unmount());
    mounts.splice(mounts.indexOf(again), 1);

    // The same drawings on a record of the legacy runtime.
    endLectureBoard();
    openLectureBoard(SCENE);
    for (let k = 0; k < 3; k += 1) addLectureBoardElement(boardText(`e${k}`, 60 + 100 * k));
    const legacy = await mount();
    await act(async () => legacy.root.unmount());
    mounts.splice(mounts.indexOf(legacy), 1);
    const legacyAgain = await mount();
    const entrances = probesOf(legacyAgain.container);
    expect(entrances).toHaveLength(3);
    for (const [k, entry] of entrances.entries()) {
      // Each element enters again, delayed by its index × 50 ms.
      expect(entry.initial).not.toBe(false);
      expect(entry.motion.transition?.delay).toBeCloseTo(k * 0.05, 9);
    }
  });
});
