// @vitest-environment jsdom

/**
 * The expandable branch of the whiteboard canvas (`components/whiteboard/whiteboard-canvas.tsx`).
 *
 * The real canvas is mounted in a container of a fixed size, with the lecture record of the
 * real canvas store. Nothing selects the expandable runtime: a test sets the record's
 * runtime directly. Every expected number is stated by hand from the rules:
 *
 * - scale = min(width ÷ 1000, height ÷ 562.5); window = height ÷ scale;
 * - a logical `y` is on screen at `inset + (y − visible top) × total scale`;
 * - a band is 562.5 units; the rendered range is the bands that cover what is on screen,
 *   plus one above and one below; its top is the render origin;
 * - the layer is at `inset + (origin − visible top) × total scale`, and an element at its
 *   own `top − origin` inside it.
 *
 * The ladder most cases use: 100 one-line texts, text `k` at `y = 200 × k`, 60 units high.
 */
import { act, createElement, forwardRef, Fragment, type ReactNode } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ warn: vi.fn() }));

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
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ warn: mocks.warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

import type { PPTElement } from '@openmaic/dsl';

import {
  addLectureBoardElement,
  deleteLectureBoardElement,
  endLectureBoard,
  openLectureBoard,
  setLectureBoardClearing,
  setLectureBoardExtent,
  setLectureBoardNavigable,
  setLectureBoardView,
  updateLectureBoardElement,
} from '@/lib/action/lecture-board';
import { wbClearMs } from '@/lib/choreography/timing';
import { useCanvasStore } from '@/lib/store/canvas';
import { buildBoardBandIndex } from '@/lib/whiteboard/board-band-index';

import {
  CIRCLE_PATH,
  TRIANGLE_PATH,
  boardLatex,
  boardLine,
  boardShape,
  boardTable,
  boardText,
  doubleClick,
  drag,
  env,
  expandableScreen,
  installBrowser,
  layerOf,
  mountCanvas,
  mountedIds,
  openExpandableBoard,
  placeOf,
  probesOf,
  resetBrowser,
  resizeContainer,
  sheetOf,
  viewportOf,
  wheel,
  type Mounted,
} from './whiteboard-canvas-harness';

const SCENE = 'scene-1';
const B = 562.5;
const ENTRANCE = { opacity: 0, scale: 0.92, y: 8, filter: 'blur(4px)' };

const record = () => useCanvasStore.getState().lectureBoard!;
const mounts: Mounted[] = [];

async function mount(options?: { tutor?: boolean }): Promise<Mounted> {
  const mounted = await mountCanvas(options);
  mounts.push(mounted);
  return mounted;
}

/** One store write, as the player makes it. */
async function write(change: () => void): Promise<void> {
  await act(async () => {
    change();
  });
}

/** Time passes. */
async function later(ms: number): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
}

/** Text `k` at `y = gap × k (+ shift)`, 60 units high: ids `e0 … e(count − 1)`. */
function ladder(count: number, gap = 200, shift = 0, prefix = 'e'): void {
  for (let k = 0; k < count; k += 1) {
    addLectureBoardElement(boardText(`${prefix}${k}`, shift + gap * k));
  }
}

const ids = (from: number, to: number, prefix = 'e'): string[] =>
  Array.from({ length: to - from + 1 }, (_, k) => `${prefix}${from + k}`);

const transformOf = (mounted: Mounted): string => layerOf(mounted.container)!.style.transform;

/** The empty board's note, when it is drawn. */
const noteOf = (mounted: Mounted): HTMLElement | undefined =>
  [...mounted.container.querySelectorAll<HTMLElement>('[data-motion-initial]')].find((node) =>
    node.textContent!.includes('whiteboard.ready'),
  );

/** A ladder board of 20,000 units seen at `view`, with the container 1000 × 562.5. */
async function ladderAt(view: number, state: { navigable?: boolean } = {}): Promise<Mounted> {
  openExpandableBoard(SCENE, { extent: 20000, view, ...state });
  ladder(100);
  return mount();
}

beforeAll(() => {
  installBrowser();
});

beforeEach(() => {
  vi.useFakeTimers();
  resetBrowser();
  endLectureBoard();
  mocks.warn.mockClear();
});

afterEach(async () => {
  for (const mounted of mounts.splice(0)) {
    await act(async () => mounted.root.unmount());
  }
  vi.useRealTimers();
});

describe('position', () => {
  it('centres a board the window is taller than, at view 0, whatever view the record holds', async () => {
    // 500 × 900: scale min(0.5, 1.6) = 0.5; the base sheet is 281.25 high on screen, so
    // the inset is (900 − 281.25) ÷ 2 = 309.375. The screen shows −618.75 … 1181.25: bands
    // −2 … 2, rendered −3 … 3, origin −1687.5, seven bands = 3937.5.
    env.width = 500;
    env.height = 900;
    openExpandableBoard(SCENE, { extent: B, view: 300 });
    addLectureBoardElement(boardText('a', 40));
    const mounted = await mount();
    const layer = layerOf(mounted.container)!;
    expect(layer.style.transform).toBe('translate(0px, -534.375px) scale(0.5)');
    expect(layer.style.transformOrigin).toBe('0 0');
    expect([layer.style.left, layer.style.top, layer.style.width, layer.style.height]).toEqual([
      '0px',
      '0px',
      '1000px',
      '3937.5px',
    ]);
    const sheet = sheetOf(mounted.container)!;
    expect([sheet.style.left, sheet.style.top, sheet.style.width, sheet.style.height]).toEqual([
      '0px',
      '1687.5px',
      '1000px',
      '562.5px',
    ]);
    // The whole sheet is in the range: both edges and both rounded ends.
    expect(sheet.className.split(' ')).toEqual(
      expect.arrayContaining(['border-x', 'border-t', 'rounded-t-lg', 'border-b', 'rounded-b-lg']),
    );
    const [probe] = probesOf(mounted.container);
    expect(probe!.info.top).toBe(1727.5);
    // On screen: the sheet's top at the inset, the element 41 units further at half scale.
    const screen = expandableScreen(mounted.container);
    expect(screen.sheet).toEqual({ x: 0, y: 309.375, width: 500, height: 281.25 });
    expect(screen.elements.get('a')).toEqual({ x: 30.5, y: 329.875, width: 150, height: 30 });
    expect(env.animations).toEqual([]);
  });

  it('shows a tall board at its view: the layer, the sheet and an element relative to the origin', async () => {
    // 1000 × 562.5, scale 1, window 562.5. View 1200 shows 1200 … 1762.5: bands 2 … 3,
    // rendered 1 … 4 = 562.5 … 2812.5.
    openExpandableBoard(SCENE, { extent: 3000, view: 1200 });
    addLectureBoardElement(boardText('a', 1300));
    const mounted = await mount();
    const layer = layerOf(mounted.container)!;
    expect(layer.style.transform).toBe('translate(0px, -637.5px) scale(1)');
    expect(layer.style.height).toBe('2250px');
    const sheet = sheetOf(mounted.container)!;
    expect([sheet.style.top, sheet.style.height]).toEqual(['0px', '2250px']);
    // Neither the top of the sheet nor its bottom is in the range: no edge there.
    const classes = sheet.className.split(' ');
    expect(classes).toContain('border-x');
    for (const edge of ['border-t', 'rounded-t-lg', 'border-b', 'rounded-b-lg']) {
      expect(classes).not.toContain(edge);
    }
    expect(probesOf(mounted.container)[0]!.info.top).toBe(737.5);
    // screenY(1300) = 0 + (1300 − 1200) × 1, plus the sheet's one-unit border.
    expect(expandableScreen(mounted.container).elements.get('a')!.y).toBe(101);
  });

  it('keeps the view inside 0 … extent − window height at both ends of the board', async () => {
    openExpandableBoard(SCENE, { extent: 3000, view: 5000 });
    const mounted = await mount();
    // The last valid view is 3000 − 562.5 = 2437.5: bands 4 … 5, rendered 3 … 6, origin 1687.5.
    expect(transformOf(mounted)).toBe('translate(0px, -750px) scale(1)');
    let sheet = sheetOf(mounted.container)!;
    expect([sheet.style.top, sheet.style.height]).toEqual(['0px', '1312.5px']);
    expect(sheet.className.split(' ')).toContain('border-b');
    expect(sheet.className.split(' ')).not.toContain('border-t');

    await write(() => setLectureBoardView(-50));
    await later(450);
    // View 0: band 0, rendered −1 … 1, origin −562.5. The sheet starts 562.5 into the layer.
    expect(transformOf(mounted)).toBe('translate(0px, -562.5px) scale(1)');
    sheet = sheetOf(mounted.container)!;
    expect([sheet.style.top, sheet.style.height]).toEqual(['562.5px', '1125px']);
    expect(sheet.className.split(' ')).toContain('border-t');
    expect(sheet.className.split(' ')).not.toContain('border-b');
  });

  it('computes scale, window, view and ranges again when the container is resized, without animation', async () => {
    openExpandableBoard(SCENE, { extent: 3000, view: 1200 });
    const mounted = await mount();
    expect(transformOf(mounted)).toBe('translate(0px, -637.5px) scale(1)');

    // Half as wide: scale 0.5, window 1125. 1200 … 2325 is bands 2 … 4, rendered 1 … 5.
    await resizeContainer(500, 562.5);
    expect(transformOf(mounted)).toBe('translate(0px, -318.75px) scale(0.5)');
    expect(layerOf(mounted.container)!.style.height).toBe('2812.5px');

    // Much taller: scale 1, window 2000, so the last valid view is 1000. 1000 … 3000 is
    // bands 1 … 5, rendered 0 … 6, origin 0.
    await resizeContainer(1000, 2000);
    expect(transformOf(mounted)).toBe('translate(0px, -1000px) scale(1)');
    expect(sheetOf(mounted.container)!.style.height).toBe('3000px');

    // Twice as wide as the sheet at scale 1: centred, 500 on each side.
    await resizeContainer(2000, 562.5);
    expect(transformOf(mounted)).toBe('translate(500px, -637.5px) scale(1)');
    expect(env.animations).toEqual([]);
  });

  it('shows a change of the inset with the transition of a camera move', async () => {
    // 500 × 900: scale 0.5, window 1800. Base sheet: inset 309.375.
    env.width = 500;
    env.height = 900;
    openExpandableBoard(SCENE, { extent: B, view: 0 });
    const mounted = await mount();
    expect(transformOf(mounted)).toBe('translate(0px, -534.375px) scale(0.5)');

    // The board grows to 1000 units: 500 on screen, inset (900 − 500) ÷ 2 = 200.
    await write(() => setLectureBoardExtent(1000));
    expect(env.animations).toHaveLength(1);
    expect(env.animations[0]).toEqual({
      keyframes: [
        { transform: 'translate(0px, -534.375px) scale(0.5)' },
        { transform: 'translate(0px, -643.75px) scale(0.5)' },
      ],
      options: { duration: 450, easing: 'ease-out' },
      cancelled: false,
    });
    expect(sheetOf(mounted.container)!.style.height).toBe('1000px');
    const moving = expandableScreen(mounted.container).sheet;
    await later(450);
    // At rest the screen shows −400 … 1400: bands −1 … 2, rendered −2 … 3, origin −1125.
    // The place is 200 − 1125 × 0.5, and the sheet is where the move left it.
    expect(transformOf(mounted)).toBe('translate(0px, -362.5px) scale(0.5)');
    expect(expandableScreen(mounted.container).sheet).toEqual(moving);
    expect(moving).toEqual({ x: 0, y: 200, width: 500, height: 500 });

    // Taller than the window: the inset is 0. Start and end are taken against the origin
    // of this move, −1125 (the screen goes from −400 … 1400 to 0 … 1800).
    await write(() => setLectureBoardExtent(3000));
    expect(env.animations[1]!.keyframes).toEqual([
      { transform: 'translate(0px, -362.5px) scale(0.5)' },
      { transform: 'translate(0px, -562.5px) scale(0.5)' },
    ]);
    await later(450);
    // At rest: 0 … 1800 is bands 0 … 3, rendered −1 … 4, origin −562.5.
    expect(transformOf(mounted)).toBe('translate(0px, -281.25px) scale(0.5)');
    expect(expandableScreen(mounted.container).sheet.y).toBe(0);
  });

  it('puts the empty board’s note in the middle of the sheet the teaching view shows', async () => {
    openExpandableBoard(SCENE, { extent: B, view: 0 });
    const mounted = await mount();
    const note = () =>
      [...mounted.container.querySelectorAll<HTMLElement>('[data-motion-initial]')].find((node) =>
        node.textContent!.includes('whiteboard.ready'),
      )!;
    // Origin −562.5: the base sheet's box, 562.5 into the layer.
    expect([note().style.top, note().style.height, note().style.width]).toEqual([
      '562.5px',
      '562.5px',
      '1000px',
    ]);
    await write(() => {
      setLectureBoardExtent(3000);
      setLectureBoardView(1200);
    });
    await later(450);
    // Origin 562.5: the window 1200 … 1762.5.
    expect([note().style.top, note().style.height]).toEqual(['637.5px', '562.5px']);
    await write(() => addLectureBoardElement(boardText('a', 1300)));
    expect(mounted.container.textContent).not.toContain('whiteboard.ready');
  });
});

describe('no growth with the extent', () => {
  /** What the browser is given: every style value of the layer, the sheet and the elements. */
  async function capture(bands: number) {
    const shift = bands * B;
    endLectureBoard();
    openExpandableBoard(SCENE, { extent: shift + 3000, view: shift + 1200 });
    for (const element of [
      boardText('above', shift + 100),
      boardText('edge', shift + 600),
      boardText('t', shift + 1250),
      boardLatex('f', shift + 1400.25),
      boardTable('g', shift + 1500, 120, 3),
      boardLine('l', shift + 1300, 200, { points: ['', 'arrow'] }, 450),
      boardLine('spine', shift - 3000, 30000, { style: 'dashed', points: ['', 'arrow'] }),
      boardText('box', shift - 9000, 40000, { fill: '#fef3c7', left: 880, width: 100 }),
      boardLatex('tallf', shift + B - 6000, 14000),
      boardTable('rows', shift - 20000, 60000, 6),
      boardShape('disc', shift - 8000, 30000, CIRCLE_PATH),
      boardShape('tri', shift - 8000, 30000, TRIANGLE_PATH),
      boardText('below', shift + 2900),
    ]) {
      addLectureBoardElement(element);
    }
    const mounted = await mount();
    const layer = layerOf(mounted.container)!;
    const sheet = sheetOf(mounted.container)!;
    const probes = probesOf(mounted.container);
    const result = {
      layer: layer.style.cssText,
      sheet: [sheet.className, sheet.style.cssText],
      content: probes[0]!.wrapper.parentElement!.style.cssText,
      elements: probes.map((probe) => [
        probe.id,
        probe.index,
        JSON.stringify(probe.info),
        probe.wrapper.style.cssText,
      ]),
    };
    await act(async () => mounted.root.unmount());
    mounts.splice(mounts.indexOf(mounted), 1);
    return result;
  }

  it('gives the same style values ten, a thousand and a million bands lower', async () => {
    const near = await capture(10);
    // The same numbers as a board that starts at 0 would give at view 1200.
    expect(near.layer).toContain('transform: translate(0px, -637.5px) scale(1)');
    expect(near.layer).toContain('height: 2250px');
    expect(near.sheet[1]).toContain('top: 0px');
    expect(near.sheet[1]).toContain('height: 2250px');
    // Mounted: what meets 562.5 … 2812.5 of the shifted board. `above` (band 0) and
    // `below` (band 5) are not.
    expect(near.elements.map(([id]) => id)).toEqual([
      'edge',
      't',
      'f',
      'g',
      'l',
      'spine',
      'box',
      'tallf',
      'rows',
      'disc',
      'tri',
    ]);
    const local = (id: string) =>
      JSON.parse(near.elements.find(([name]) => name === id)![2] as string) as {
        top: number;
        height?: number;
        viewBox?: [number, number];
      };
    expect(local('t').top).toBe(687.5);
    expect(local('f').top).toBe(837.75);
    // The circle and the triangle are 30,000 units high: each is drawn as its part between
    // the two cuts, 64 units outside the four bands, in a view box of that size.
    for (const id of ['disc', 'tri']) {
      expect(local(id)).toMatchObject({ top: -64, height: 2378, viewBox: [200, 2378] });
    }
    // Every wrapper is scaled about the middle of the teaching window: 1200 + 281.25,
    // which is 918.75 from the origin, less the sheet's border.
    expect(new Set(near.elements.map(([, , , style]) => style))).toEqual(
      new Set(['transform-origin: 499px 917.75px;']),
    );

    expect(await capture(1000)).toEqual(near);
    expect(await capture(1_000_000)).toEqual(near);
  });

  /** The empty board's note, and the layer it is in, as the browser is given them. */
  async function captureEmpty(bands: number) {
    const shift = bands * B;
    endLectureBoard();
    openExpandableBoard(SCENE, { extent: shift + 3000, view: shift + 1200 });
    const mounted = await mount();
    const note = noteOf(mounted);
    const result = {
      layer: layerOf(mounted.container)!.style.cssText,
      sheet: sheetOf(mounted.container)!.style.cssText,
      note: note ? note.style.cssText : null,
    };
    await act(async () => mounted.root.unmount());
    mounts.splice(mounts.indexOf(mounted), 1);
    return result;
  }

  it('gives the empty board’s note the same place ten, a thousand and a million bands lower', async () => {
    const near = await captureEmpty(10);
    // The teaching window starts 637.5 below the origin, and is 562.5 high.
    expect(near.note).toContain('top: 637.5px');
    expect(near.note).toContain('height: 562.5px');
    expect(await captureEmpty(1000)).toEqual(near);
    expect(await captureEmpty(1_000_000)).toEqual(near);
  });

  it('does not draw the note where the viewer has panned away from the teaching view', async () => {
    // An empty board that kept a height of a million bands, seen from its top, paused.
    openExpandableBoard(SCENE, { extent: 1_000_000 * B, view: 1200, navigable: true });
    const mounted = await mount();
    expect(noteOf(mounted)!.style.top).toBe('637.5px');
    // A pan to the far end: the note would be a million bands above the origin.
    await drag(mounted.container, 0, -1e12);
    expect(noteOf(mounted)).toBeUndefined();
    const numbers = [
      layerOf(mounted.container)!.style.cssText,
      sheetOf(mounted.container)!.style.cssText,
    ]
      .join(' ')
      .match(/-?[0-9]+(\.[0-9]+)?/g)!
      .map(Number);
    expect(Math.max(...numbers.map(Math.abs))).toBeLessThanOrEqual(2250);
    // Back at the teaching view (a double-click), the note is drawn again, at its place.
    await doubleClick(mounted.container);
    await later(450);
    expect(noteOf(mounted)!.style.top).toBe('637.5px');
  });

  it('gives the browser no number that grows with the board: a million bands down, all are small', async () => {
    const far = await capture(1_000_000);
    const numbers = [far.layer, far.sheet[1], far.content, ...far.elements.map((entry) => entry[3])]
      .join(' ')
      .match(/-?[0-9]+(\.[0-9]+)?/g)!
      .map(Number);
    expect(numbers.length).toBeGreaterThan(10);
    // The rendered range is four bands, 2250 units; the bounded size is 4500.
    expect(Math.max(...numbers.map(Math.abs))).toBeLessThanOrEqual(4500);
    for (const [, , info] of far.elements) {
      const element = JSON.parse(info as string) as PPTElement & { height?: number };
      expect(Math.abs(element.top)).toBeLessThanOrEqual(4500);
      if (element.type === 'line') {
        expect(Math.abs(element.end[1] - element.start[1])).toBeLessThanOrEqual(4500);
      } else {
        expect(element.height!).toBeLessThanOrEqual(4500);
      }
    }
  });
});

describe('ranges: the mounted set in every state', () => {
  it('mounts what meets the rendered range at rest, and nothing else', async () => {
    const mounted = await ladderAt(9100);
    // 9100 … 9662.5: bands 16 … 17, rendered 15 … 18 = 8437.5 … 10687.5. Text k spans
    // 200k … 200k + 60: k = 42 (8400 … 8460) to k = 53 (10600).
    expect(transformOf(mounted)).toBe('translate(0px, -662.5px) scale(1)');
    expect(mountedIds(mounted.container)).toEqual(ids(42, 53));
    // The paint order and the index the renderer is given are the board's own.
    expect(probesOf(mounted.container).map((probe) => probe.index)).toEqual(
      Array.from({ length: 12 }, (_, k) => 42 + k),
    );
    // The state holds every drawing; mounting is a rendering choice only.
    expect(record().whiteboard.elements).toHaveLength(100);
  });

  it('follows the real range at zoom 0.2: five windows, plus a band above and below', async () => {
    const mounted = await ladderAt(9100, { navigable: true });
    // Sixteen steps of 0.9 pass 0.2 and stop there. The point under the cursor, the middle
    // of the window (y 9381.25), stays: the top is 9381.25 − 281.25 ÷ 0.2 = 7975, and
    // 7975 … 10787.5 is bands 14 … 19, rendered 13 … 20 = 7312.5 … 11812.5.
    await wheel(mounted.container, -16, 500, 281.25);
    const place = placeOf(transformOf(mounted));
    expect(place.scale).toBe(0.2);
    // The board is narrower than the container at this zoom: centred, 400 on each side.
    expect(place.x).toBeCloseTo(400, 6);
    expect(place.y).toBeCloseTo((7312.5 - 7975) * 0.2, 6);
    expect(mountedIds(mounted.container)).toEqual(ids(37, 59));
    expect(layerOf(mounted.container)!.style.height).toBe('4500px');
  });

  it('follows the real range at zoom 5: a fifth of a window', async () => {
    const mounted = await ladderAt(9100, { navigable: true });
    // Seventeen steps of 1.1 pass 5 and stop there. The top is 9381.25 − 281.25 ÷ 5 = 9325
    // and the left 500 − 500 ÷ 5 = 400. 9325 … 9437.5 is band 16, rendered 15 … 17.
    await wheel(mounted.container, 17, 500, 281.25);
    const place = placeOf(transformOf(mounted));
    expect(place.scale).toBe(5);
    expect(place.x).toBeCloseTo(-400 * 5, 6);
    expect(place.y).toBeCloseTo((8437.5 - 9325) * 5, 6);
    expect(mountedIds(mounted.container)).toEqual(ids(42, 50));
    expect(layerOf(mounted.container)!.style.height).toBe('1687.5px');
  });

  it('mounts the union of start and end for the whole of a camera move, then the end range', async () => {
    const mounted = await ladderAt(9100);
    await write(() => setLectureBoardView(9700));
    // 9100 … 10262.5: bands 16 … 18, rendered 15 … 19 = 8437.5 … 11250.
    expect(mountedIds(mounted.container)).toEqual(ids(42, 56));
    // One animation, with a stated start and a stated end against this move's origin.
    expect(env.animations).toEqual([
      {
        keyframes: [
          { transform: 'translate(0px, -662.5px) scale(1)' },
          { transform: 'translate(0px, -1262.5px) scale(1)' },
        ],
        options: { duration: 450, easing: 'ease-out' },
        cancelled: false,
      },
    ]);
    expect(transformOf(mounted)).toBe('translate(0px, -1262.5px) scale(1)');
    const during = expandableScreen(mounted.container).elements.get('e50')!;

    // Nothing is re-based while the move runs.
    await later(449);
    expect(mountedIds(mounted.container)).toEqual(ids(42, 56));
    expect(transformOf(mounted)).toBe('translate(0px, -1262.5px) scale(1)');

    // The move is over: 9700 … 10262.5 is bands 17 … 18, rendered 16 … 19, origin 9000.
    await later(1);
    expect(transformOf(mounted)).toBe('translate(0px, -700px) scale(1)');
    expect(mountedIds(mounted.container)).toEqual(ids(45, 56));
    // The origin changed and the layer's place with it: nothing moved on screen.
    expect(expandableScreen(mounted.container).elements.get('e50')).toEqual(during);
    expect(during.y).toBe(301);
    expect(env.animations).toHaveLength(1);
  });

  it('sets a move longer than two windows one window before its end and eases that window', async () => {
    const mounted = await ladderAt(9100);
    await write(() => setLectureBoardView(2000));
    // Coming from below: set at 2562.5, eased to 2000. The swept range is two windows,
    // 2000 … 3125: bands 3 … 5, rendered 2 … 6 = 1125 … 3937.5.
    expect(env.animations[0]!.keyframes).toEqual([
      { transform: 'translate(0px, -1437.5px) scale(1)' },
      { transform: 'translate(0px, -875px) scale(1)' },
    ]);
    expect(mountedIds(mounted.container)).toEqual(ids(6, 19));
    await later(450);
    // At rest 2000 … 2562.5: bands 3 … 4, rendered 2 … 5.
    expect(transformOf(mounted)).toBe('translate(0px, -875px) scale(1)');
    expect(mountedIds(mounted.container)).toEqual(ids(6, 16));
    // The move has just ended: its destination is painted at rest (two frames) before a
    // jump may leave it.
    await later(40);

    // Coming from above: set at 15000 − 562.5 = 14437.5. 14437.5 … 15562.5 is bands
    // 25 … 27, rendered 24 … 28 = 13500 … 16312.5.
    await write(() => setLectureBoardView(15000));
    expect(env.animations[1]!.keyframes).toEqual([
      { transform: 'translate(0px, -937.5px) scale(1)' },
      { transform: 'translate(0px, -1500px) scale(1)' },
    ]);
    expect(mountedIds(mounted.container)).toEqual(ids(68, 81));
  });

  it('starts a new move in flight from the range on screen: the earlier move, finished at its end', async () => {
    const mounted = await ladderAt(9100);
    await write(() => setLectureBoardView(9700));
    await later(100);
    await write(() => setLectureBoardView(10300));
    // The first move is finished at 9700. The second runs 9700 … 10862.5: bands 17 … 19,
    // rendered 16 … 20, origin 9000.
    expect(env.animations).toHaveLength(2);
    expect(env.animations[0]!.cancelled).toBe(true);
    expect(env.animations[1]).toEqual({
      keyframes: [
        { transform: 'translate(0px, -700px) scale(1)' },
        { transform: 'translate(0px, -1300px) scale(1)' },
      ],
      options: { duration: 450, easing: 'ease-out' },
      cancelled: false,
    });
    expect(mountedIds(mounted.container)).toEqual(ids(45, 59));

    // The first move's own end (450 ms after its start) does not end the second.
    await later(350);
    expect(transformOf(mounted)).toBe('translate(0px, -1300px) scale(1)');
    expect(mountedIds(mounted.container)).toEqual(ids(45, 59));
    await later(100);
    // At rest 10300 … 10862.5: bands 18 … 19, rendered 17 … 20, origin 9562.5.
    expect(transformOf(mounted)).toBe('translate(0px, -737.5px) scale(1)');
    expect(mountedIds(mounted.container)).toEqual(ids(48, 59));
  });

  it('serves back-to-back focus frames in order, each from the one before it', async () => {
    const mounted = await ladderAt(9100);
    for (const view of [9700, 10300, 10900]) {
      await write(() => setLectureBoardView(view));
      await later(16);
    }
    expect(env.animations.map((animation) => animation.cancelled)).toEqual([true, true, false]);
    expect(env.animations.map((animation) => animation.keyframes[0]!.transform)).toEqual([
      'translate(0px, -662.5px) scale(1)',
      'translate(0px, -700px) scale(1)',
      // 10300 … 11462.5: bands 18 … 20, rendered 17 … 21, origin 9562.5.
      'translate(0px, -737.5px) scale(1)',
    ]);
    expect(env.animations[2]!.keyframes[1]!.transform).toBe('translate(0px, -1337.5px) scale(1)');
    // The range in flight: 9562.5 … 12375.
    expect(mountedIds(mounted.container)).toEqual(ids(48, 61));
    await later(450);
    // At rest 10900 … 11462.5: bands 19 … 20, rendered 18 … 21 = 10125 … 12375.
    expect(mountedIds(mounted.container)).toEqual(ids(51, 61));
  });

  it('follows ten camera targets in quick succession, one bounded window at a time', async () => {
    const mounted = await ladderAt(9100);
    const views = Array.from({ length: 10 }, (_, k) => 9400 + 300 * k);
    let from = 9100;
    for (const [k, view] of views.entries()) {
      await write(() => setLectureBoardView(view));
      // Each move runs from the target before it to its own, 300 further: its origin is
      // the band above the one the earlier target is in.
      const origin = (Math.floor(from / B) - 1) * B;
      expect(env.animations[k]!.keyframes).toEqual([
        { transform: `translate(0px, ${origin - from}px) scale(1)` },
        { transform: `translate(0px, ${origin - view}px) scale(1)` },
      ]);
      // What is mounted in flight is the swept range of this one move, never the whole way.
      expect(Number.parseFloat(layerOf(mounted.container)!.style.height)).toBeLessThanOrEqual(
        5 * B,
      );
      await later(16);
      from = view;
    }
    expect(env.animations).toHaveLength(10);
    expect(env.animations.map((animation) => animation.cancelled)).toEqual([
      ...Array(9).fill(true),
      false,
    ]);
    await later(450);
    // At rest 12100 … 12662.5: bands 21 … 22, rendered 20 … 23 = 11250 … 13500.
    expect(transformOf(mounted)).toBe('translate(0px, -850px) scale(1)');
    expect(mountedIds(mounted.container)).toEqual(ids(56, 67));
    expect(record().whiteboard.elements).toHaveLength(100);
  });

  it('positions at once under reduced motion, with the end range', async () => {
    env.reducedMotion = true;
    const mounted = await ladderAt(9100);
    await write(() => setLectureBoardView(9700));
    expect(env.animations).toEqual([]);
    expect(transformOf(mounted)).toBe('translate(0px, -700px) scale(1)');
    expect(mountedIds(mounted.container)).toEqual(ids(45, 56));
  });

  it('does not animate the first presentation of another board', async () => {
    const mounted = await ladderAt(9100);
    // A board published in one write: another whiteboard, its own view.
    await write(() => {
      const elements = [boardText('p0', 300), boardText('p1', 2200)];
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
    expect(transformOf(mounted)).toBe('translate(0px, -875px) scale(1)');
    expect(mountedIds(mounted.container)).toEqual(['p1']);
  });
});

describe('manual navigation and the return', () => {
  it('does not act while the lecture is playing', async () => {
    const mounted = await ladderAt(9100);
    const before = transformOf(mounted);
    expect(viewportOf(mounted.container).style.cursor).toBe('');
    await drag(mounted.container, 40, -300);
    await wheel(mounted.container, 3, 500, 281.25);
    await doubleClick(mounted.container);
    expect(transformOf(mounted)).toBe(before);
    expect(mounted.modified).toEqual([false]);
    expect(env.animations).toEqual([]);
  });

  it('pans with a drag while navigable, as state of its own: the teaching view is not changed', async () => {
    const mounted = await ladderAt(9100, { navigable: true });
    expect(viewportOf(mounted.container).style.cursor).toBe('grab');
    // The pointer moves 300 up: the board follows, so the visible top is 9400. That is
    // bands 16 … 17, rendered 15 … 18, origin 8437.5.
    await drag(mounted.container, 0, -300);
    expect(transformOf(mounted)).toBe('translate(0px, -962.5px) scale(1)');
    expect(mounted.modified).toEqual([false, true]);
    expect(record().view).toBe(9100);
    // A pan is the viewer's own hand: it is not animated.
    expect(env.animations).toEqual([]);
    // A second drag starts from where the first ended. The board is as wide as the
    // container at this zoom, so a sideways drag moves nothing.
    await drag(mounted.container, 250, -100);
    expect(transformOf(mounted)).toBe('translate(0px, -1062.5px) scale(1)');
  });

  it('re-bases at a band boundary without moving anything on screen', async () => {
    const mounted = await ladderAt(9100, { navigable: true });
    await drag(mounted.container, 0, -300);
    // Top 9400: bands 16 … 17, origin 8437.5. Text 50 (y 10000) is 601 down the screen.
    const before = expandableScreen(mounted.container);
    expect(before.elements.get('e50')!.y).toBe(601);
    expect(probesOf(mounted.container).find((probe) => probe.id === 'e50')!.info.top).toBe(1562.5);

    // 200 further: top 9600 … 10162.5 is bands 17 … 18, so the origin becomes 9000.
    await drag(mounted.container, 0, -200);
    expect(transformOf(mounted)).toBe('translate(0px, -600px) scale(1)');
    expect(probesOf(mounted.container).find((probe) => probe.id === 'e50')!.info.top).toBe(1000);
    // Every element that stayed mounted moved by the drag, 200, and by nothing else.
    const after = expandableScreen(mounted.container);
    let compared = 0;
    for (const [id, rect] of after.elements) {
      const earlier = before.elements.get(id);
      if (!earlier) continue;
      expect(rect).toEqual({ ...earlier, y: earlier.y - 200 });
      compared += 1;
    }
    expect(compared).toBe(9);
    // The sheet rectangle is the part of the sheet in the range: it now starts one band lower.
    expect(after.sheet.y).toBe(before.sheet.y - 200 + 562.5);
  });

  it('shows the grabbing hand for as long as the pointer is down', async () => {
    const mounted = await ladderAt(9100, { navigable: true });
    const viewport = viewportOf(mounted.container);
    await act(async () => {
      viewport.dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 500, clientY: 300 }),
      );
    });
    expect(viewport.style.cursor).toBe('grabbing');
    await act(async () => {
      viewport.dispatchEvent(
        new MouseEvent('pointerup', { bubbles: true, clientX: 500, clientY: 300 }),
      );
    });
    expect(viewport.style.cursor).toBe('grab');
  });

  it('returns to the teaching view on resume, with a camera move from the manual range', async () => {
    const mounted = await ladderAt(9100, { navigable: true });
    await drag(mounted.container, 0, -300);
    await write(() => setLectureBoardNavigable(false));
    // From 9400 back to 9100: 9100 … 9962.5 is bands 16 … 17, rendered 15 … 18.
    expect(env.animations).toEqual([
      {
        keyframes: [
          { transform: 'translate(0px, -962.5px) scale(1)' },
          { transform: 'translate(0px, -662.5px) scale(1)' },
        ],
        options: { duration: 450, easing: 'ease-out' },
        cancelled: false,
      },
    ]);
    expect(mounted.modified).toEqual([false, true, false]);
    expect(viewportOf(mounted.container).style.cursor).toBe('');
    await later(450);
    expect(transformOf(mounted)).toBe('translate(0px, -662.5px) scale(1)');
    // Paused again: the earlier pan is gone.
    await write(() => setLectureBoardNavigable(true));
    expect(transformOf(mounted)).toBe('translate(0px, -662.5px) scale(1)');
    expect(mounted.modified).toEqual([false, true, false]);
  });

  it('returns a zoomed view too, scale and place in one move', async () => {
    const mounted = await ladderAt(9100, { navigable: true });
    await wheel(mounted.container, 17, 500, 281.25);
    await write(() => setLectureBoardNavigable(false));
    expect(env.animations).toHaveLength(1);
    const [from, to] = env.animations[0]!.keyframes.map((frame) => placeOf(frame.transform));
    // The swept range is 9100 … 9662.5 with the zoomed 9325 … 9437.5 inside it: origin 8437.5.
    expect(from!.scale).toBe(5);
    expect(from!.x).toBeCloseTo(-2000, 6);
    expect(from!.y).toBeCloseTo((8437.5 - 9325) * 5, 6);
    expect(to).toEqual({ x: 0, y: -662.5, scale: 1 });
    expect(mountedIds(mounted.container)).toEqual(ids(42, 53));
  });

  it('does the same from the reset button and from a double-click while paused', async () => {
    const mounted = await ladderAt(9100, { navigable: true });
    await drag(mounted.container, 0, -300);
    await act(async () => mounted.handle.current!.resetView());
    expect(env.animations).toHaveLength(1);
    expect(env.animations[0]!.keyframes[1]!.transform).toBe('translate(0px, -662.5px) scale(1)');
    expect(mounted.modified).toEqual([false, true, false]);
    await later(450);

    await drag(mounted.container, 0, 200);
    // 200 down: the visible top is 8900. Bands 15 … 16, rendered 14 … 17, origin 7875.
    expect(transformOf(mounted)).toBe('translate(0px, -1025px) scale(1)');
    await doubleClick(mounted.container);
    expect(env.animations).toHaveLength(2);
    // 8900 … 9662.5 is bands 15 … 17, rendered 14 … 18, origin 7875.
    expect(env.animations[1]!.keyframes).toEqual([
      { transform: 'translate(0px, -1025px) scale(1)' },
      { transform: 'translate(0px, -1225px) scale(1)' },
    ]);
    expect(mounted.modified).toEqual([false, true, false, true, false]);
  });

  it('does not snap to the origin when the first content appears: the teaching view decides', async () => {
    openExpandableBoard(SCENE, { extent: 3000, view: 0, navigable: true });
    const mounted = await mount();
    await drag(mounted.container, 0, -800);
    // The visible top is 800: bands 1 … 2, rendered 0 … 3, origin 0.
    expect(transformOf(mounted)).toBe('translate(0px, -800px) scale(1)');
    await write(() => addLectureBoardElement(boardText('first', 900)));
    await later(0);
    expect(transformOf(mounted)).toBe('translate(0px, -800px) scale(1)');
    expect(mountedIds(mounted.container)).toEqual(['first']);
    // An empty board has nothing to zoom on, as before.
    await write(() => deleteLectureBoardElement('first'));
    await later(200);
    await wheel(mounted.container, 2, 500, 281.25);
    expect(placeOf(transformOf(mounted)).scale).toBe(1);
  });
});

describe('reachability: the pan reaches the whole board at each zoom', () => {
  const stops = async (mounted: Mounted, step: number, count: number): Promise<Set<string>> => {
    const seen = new Set(mountedIds(mounted.container));
    for (let stop = 0; stop < count; stop += 1) {
      await drag(mounted.container, 0, -step);
      for (const id of mountedIds(mounted.container)) seen.add(id);
    }
    return seen;
  };

  it('at zoom 1: from the top edge to the bottom edge, mounting every drawing on the way', async () => {
    const mounted = await ladderAt(9100, { navigable: true });
    // Far beyond the top: the visible top stops at 0. Band 0, rendered −1 … 1.
    await drag(mounted.container, 0, 1_000_000);
    expect(transformOf(mounted)).toBe('translate(0px, -562.5px) scale(1)');
    expect(mountedIds(mounted.container)).toEqual(ids(0, 5));
    // 1125 units at a time: each stop's range reaches the next one's.
    const seen = await stops(mounted, 1125, 18);
    // The bottom edge: 20000 − 562.5 = 19437.5. Bands 34 … 35, rendered 33 … 36.
    expect(transformOf(mounted)).toBe('translate(0px, -875px) scale(1)');
    expect(mountedIds(mounted.container)).toEqual(ids(93, 99));
    expect([...seen].sort()).toEqual(ids(0, 99).sort());
    expect(record().whiteboard.elements).toHaveLength(100);
    expect(record().view).toBe(9100);
  });

  it('at zoom 0.2: the board is centred sideways and the pan runs 0 … 20000 − 2812.5', async () => {
    const mounted = await ladderAt(9100, { navigable: true });
    await wheel(mounted.container, -16, 500, 281.25);
    await drag(mounted.container, 300, 1_000_000);
    // Top 0: 0 … 2812.5 is bands 0 … 4, rendered −1 … 5, origin −562.5.
    expect(transformOf(mounted)).toBe('translate(400px, -112.5px) scale(0.2)');
    // 400 px a stop is 2000 units.
    const seen = await stops(mounted, 400, 9);
    // The last top is 17187.5: 17187.5 … 20000 is bands 30 … 35, rendered 29 … 36.
    const place = placeOf(transformOf(mounted));
    expect([place.x, place.scale]).toEqual([400, 0.2]);
    expect(place.y).toBeCloseTo((29 * B - 17187.5) * 0.2, 6);
    expect([...seen].sort()).toEqual(ids(0, 99).sort());
    expect(record().whiteboard.elements).toHaveLength(100);
  });

  it('at zoom 5: every corner of the board, the left in 0 … 800 and the top in 0 … 19887.5', async () => {
    const mounted = await ladderAt(9100, { navigable: true });
    await wheel(mounted.container, 17, 500, 281.25);
    // The top left corner. Band 0, rendered −1 … 1, origin −562.5.
    await drag(mounted.container, 1_000_000, 10_000_000);
    expect(transformOf(mounted)).toBe('translate(0px, -2812.5px) scale(5)');
    // 5625 px a stop is 1125 units.
    const seen = await stops(mounted, 5625, 18);
    // The bottom right corner: 19887.5 … 20000 is band 35, rendered 34 … 36, origin 19125.
    await drag(mounted.container, -1_000_000, -10_000_000);
    expect(transformOf(mounted)).toBe('translate(-4000px, -3812.5px) scale(5)');
    for (const id of mountedIds(mounted.container)) seen.add(id);
    expect([...seen].sort()).toEqual(ids(0, 99).sort());
    expect(record().whiteboard.elements).toHaveLength(100);
  });
});

describe('entrance', () => {
  it('animates an element that lands in linear play, from its landing, with no delay for its index', async () => {
    const mounted = await ladderAt(9100);
    // Everything that was on the board when the canvas mounted is in its final state.
    expect(probesOf(mounted.container).every((probe) => probe.initial === false)).toBe(true);
    expect(probesOf(mounted.container).every((probe) => !probe.animate)).toBe(true);

    for (let k = 0; k < 6; k += 1) {
      await write(() => addLectureBoardElement(boardText(`n${k}`, 9150 + 40 * k)));
    }
    const landed = probesOf(mounted.container).filter((probe) => probe.id.startsWith('n'));
    // The 101st to 106th elements of the board.
    expect(landed.map((probe) => probe.index)).toEqual([100, 101, 102, 103, 104, 105]);
    for (const probe of landed) {
      expect(probe.initial).toEqual(ENTRANCE);
      expect(probe.animate).toBe(true);
      expect(probe.motion.opacity).toBe(1);
      expect(probe.motion.transition).toEqual({ duration: 0.45, ease: [0.16, 1, 0.3, 1] });
      expect(probe.motion.transition).not.toHaveProperty('delay');
    }
  });

  it('animates an element that lands with its own camera move, or after it', async () => {
    const mounted = await ladderAt(9100);
    // The landing and the view of that landing in one write block: the element is outside
    // the range before the move and inside the range the move mounts (9100 … 10462.5).
    await write(() => {
      addLectureBoardElement(boardText('with', 10950));
      setLectureBoardView(9900);
    });
    const withMove = probesOf(mounted.container).find((probe) => probe.id === 'with')!;
    expect(withMove.initial).toEqual(ENTRANCE);
    expect(withMove.animate).toBe(true);
    await later(450);
    // The view first, the element in a later write: it lands inside the mounted range.
    await write(() => setLectureBoardView(10500));
    await later(16);
    await write(() => addLectureBoardElement(boardText('after', 10900)));
    const afterMove = probesOf(mounted.container).find((probe) => probe.id === 'after')!;
    expect(afterMove.initial).toEqual(ENTRANCE);
    expect(afterMove.animate).toBe(true);
    // The end of the move changes the range: neither entrance is started again.
    await later(450);
    for (const id of ['with', 'after']) {
      const probe = probesOf(mounted.container).find((entry) => entry.id === id)!;
      expect(probe.initial).toEqual(ENTRANCE);
      expect(probe.animate).toBe(true);
    }
  });

  it('shows an element the view reaches in its final state at once', async () => {
    const mounted = await ladderAt(9100);
    // It lands far below the range: not mounted.
    await write(() => addLectureBoardElement(boardText('far', 15000)));
    expect(mountedIds(mounted.container)).not.toContain('far');
    // The view goes there (a long jump: 14237.5 … 15362.5 is swept).
    await write(() => setLectureBoardView(14800));
    const far = probesOf(mounted.container).find((probe) => probe.id === 'far')!;
    expect(far.initial).toBe(false);
    expect(far.animate).toBe(false);
    expect(far.motion.transition).not.toHaveProperty('delay');
    await later(450);
    expect(probesOf(mounted.container).find((probe) => probe.id === 'far')!.initial).toBe(false);
  });

  it('does not animate an element again when the view leaves it and comes back', async () => {
    const mounted = await ladderAt(9100);
    await write(() => addLectureBoardElement(boardText('n', 9300)));
    expect(probesOf(mounted.container).find((probe) => probe.id === 'n')!.initial).toEqual(
      ENTRANCE,
    );
    await write(() => setLectureBoardView(2000));
    await later(450);
    expect(mountedIds(mounted.container)).not.toContain('n');
    await write(() => setLectureBoardView(9100));
    await later(450);
    const again = probesOf(mounted.container).find((probe) => probe.id === 'n')!;
    expect(again.initial).toBe(false);
    expect(again.animate).toBe(false);
  });

  it('shows a board published by a reconstruction in its final state at once', async () => {
    const mounted = await ladderAt(9100);
    await write(() => {
      const elements = [boardText('p0', 2100), boardText('p1', 2200), boardText('p2', 2300)];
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
    const published = probesOf(mounted.container);
    expect(published.map((probe) => probe.id)).toEqual(['p0', 'p1', 'p2']);
    expect(published.every((probe) => probe.initial === false && !probe.animate)).toBe(true);
    // The next landing on that board enters.
    await write(() => addLectureBoardElement(boardText('p3', 2400)));
    expect(probesOf(mounted.container).find((probe) => probe.id === 'p3')!.initial).toEqual(
      ENTRANCE,
    );
  });

  it('cross-fades a transformed element in place and fades out a deleted one, at their own places', async () => {
    const mounted = await ladderAt(9100);
    const stored = record().whiteboard.elements.find((element) => element.id === 'e45')!;
    await write(() =>
      updateLectureBoardElement({
        ...stored,
        content: '<p style="font-size: 18px;">y</p>',
        transformFrom: '<p style="font-size: 18px;">x</p>',
      } as PPTElement),
    );
    let both = probesOf(mounted.container).filter((probe) => probe.id === 'e45');
    // The value it replaced leaves while the new one enters, at the same place: 9000 − 8437.5.
    expect(both).toHaveLength(2);
    expect(both[0]!.motion).toEqual({ opacity: 0, scale: 0.85, transition: { duration: 0.2 } });
    expect(both[0]!.info).not.toHaveProperty('transformFrom');
    expect(both[1]!.initial).toEqual(ENTRANCE);
    expect(both.map((probe) => probe.info.top)).toEqual([562.5, 562.5]);
    expect(both[0]!.wrapper.style.pointerEvents).toBe('none');
    await later(200);
    both = probesOf(mounted.container).filter((probe) => probe.id === 'e45');
    expect(both).toHaveLength(1);
    expect(both[0]!.info).toHaveProperty('transformFrom');

    // A delete: the element fades for 200 ms where it was, between its neighbours.
    await write(() => deleteLectureBoardElement('e47'));
    expect(mountedIds(mounted.container)).toEqual(ids(42, 53));
    const gone = probesOf(mounted.container).find((probe) => probe.id === 'e47')!;
    expect(gone.motion).toEqual({ opacity: 0, scale: 0.85, transition: { duration: 0.2 } });
    expect(gone.info.top).toBe(9400 - 8437.5);
    await later(200);
    expect(mountedIds(mounted.container)).toEqual([...ids(42, 46), ...ids(48, 53)]);
    // A drawing deleted outside the range was never mounted: nothing fades.
    await write(() => deleteLectureBoardElement('e10'));
    expect(mountedIds(mounted.container)).toEqual([...ids(42, 46), ...ids(48, 53)]);
  });

  it('unmounts an element the view leaves at once, with no fade at a stale place', async () => {
    const mounted = await ladderAt(9100);
    await write(() => setLectureBoardView(9700));
    await later(450);
    // 42 … 44 left the range when the move ended: they are gone, not fading.
    expect(mountedIds(mounted.container)).toEqual(ids(45, 56));
    for (const probe of probesOf(mounted.container)) {
      expect(probe.motion.opacity).toBe(1);
      // Every mounted element is at its own place against the new origin, 9000.
      expect(probe.info.top).toBe(200 * probe.index - 9000);
    }
  });
});

describe('clear', () => {
  /** The moment the last mounted element has left, in ms: its delay and its fade. */
  const lastGone = (mounted: Mounted): number =>
    Math.max(
      ...probesOf(mounted.container).map(
        (probe) => (probe.motion.transition!.delay! + 0.38) * 1000,
      ),
    );

  it('runs the cascade over the mounted elements only, last drawn first', async () => {
    const mounted = await ladderAt(9100);
    await write(() => setLectureBoardClearing(true));
    const probes = probesOf(mounted.container);
    // Twelve mounted of one hundred. The executor waits min(380 + 55 × 100, 1400) = 1400 ms;
    // (1400 − 380) ÷ 11 is more than 55, so the step is 55 ms.
    expect(wbClearMs(100)).toBe(1400);
    expect(probes.map((probe) => probe.id)).toEqual(ids(42, 53));
    probes.forEach((probe, position) => {
      expect(probe.motion.opacity).toBe(0);
      expect(probe.motion.transition!.duration).toBe(0.38);
      expect(probe.motion.transition!.delay).toBeCloseTo((11 - position) * 0.055, 12);
      // The turn of each element comes from its place among the mounted ones.
      expect(probe.motion.rotate).toBeCloseTo(
        (position % 2 === 0 ? 1 : -1) * (2 + position * 0.4),
        12,
      );
      expect(probe.wrapper.style.pointerEvents).toBe('none');
    });
    // 11 × 55 + 380 = 985 ms: inside the wait, where one hundred elements at 55 ms each
    // would take 5825 ms.
    expect(lastGone(mounted)).toBeCloseTo(985, 6);
    expect(lastGone(mounted)).toBeLessThanOrEqual(wbClearMs(100));
  });

  it('shortens the step until the last mounted element has left when the executor’s wait ends', async () => {
    // 300 texts 10 units apart from y 9000. At view 9100 the range 8437.5 … 10687.5
    // mounts k = 0 … 168: 169 elements.
    openExpandableBoard(SCENE, { extent: 20000, view: 9100 });
    ladder(300, 10, 9000, 'd');
    const mounted = await mount();
    expect(mountedIds(mounted.container)).toEqual(ids(0, 168, 'd'));
    await write(() => setLectureBoardClearing(true));
    const probes = probesOf(mounted.container);
    // (1400 − 380) ÷ 168 = 6.07 ms: less than 55.
    const step = 1.02 / 168;
    expect(probes[0]!.motion.transition!.delay).toBeCloseTo(168 * step, 9);
    expect(probes[1]!.motion.transition!.delay).toBeCloseTo(167 * step, 9);
    expect(probes[168]!.motion.transition!.delay).toBe(0);
    expect(lastGone(mounted)).toBeCloseTo(1400, 6);
    expect(lastGone(mounted)).toBeLessThanOrEqual(wbClearMs(300) + 1e-6);
  });

  it('keeps the 55 ms step of a small board, and has no step for one element', async () => {
    openExpandableBoard(SCENE, { extent: B, view: 0 });
    ladder(3, 100);
    const mounted = await mount();
    await write(() => setLectureBoardClearing(true));
    // Three elements: the wait is 380 + 165 = 545 ms and (545 − 380) ÷ 2 is more than 55.
    expect(
      probesOf(mounted.container).map((probe) =>
        Number(probe.motion.transition!.delay!.toFixed(6)),
      ),
    ).toEqual([0.11, 0.055, 0]);
    expect(lastGone(mounted)).toBeLessThanOrEqual(wbClearMs(3));

    await write(() => {
      setLectureBoardClearing(false);
      deleteLectureBoardElement('e1');
      deleteLectureBoardElement('e2');
    });
    await later(200);
    await write(() => setLectureBoardClearing(true));
    expect(probesOf(mounted.container).map((probe) => probe.motion.transition!.delay)).toEqual([0]);
  });
});

describe('the legacy branch and the tutor board', () => {
  const LEGACY_SHEET =
    'absolute bg-white shadow-2xl rounded-lg border border-gray-200 dark:border-gray-600';

  it('draws a record of the legacy runtime as today: every element mounted, the same sheet, the same entrance', async () => {
    openLectureBoard(SCENE);
    ladder(100);
    const mounted = await mount();
    expect(layerOf(mounted.container)).toBeNull();
    expect(sheetOf(mounted.container)).toBeNull();
    const sheet = viewportOf(mounted.container).firstElementChild as HTMLElement;
    expect(sheet.className).toBe(LEGACY_SHEET);
    expect([sheet.style.width, sheet.style.height, sheet.style.transform]).toEqual([
      '1000px',
      '562.5px',
      'translate(0px, 0px) scale(1)',
    ]);
    const probes = probesOf(mounted.container);
    // Nothing is culled and nothing is moved: the renderer is given the stored element.
    expect(probes).toHaveLength(100);
    expect(probes[99]!.info).toEqual(JSON.parse(JSON.stringify(record().whiteboard.elements[99])));
    expect(probes.every((probe) => probe.animate)).toBe(true);
    // The entrance is still delayed by the element's index.
    expect(probes[40]!.initial).toEqual(ENTRANCE);
    expect(probes[40]!.motion.transition!.delay).toBe(2);
    // Always navigable, as today.
    expect(viewportOf(mounted.container).style.cursor).toBe('grab');
    await drag(mounted.container, 0, -100);
    expect(sheet.style.transform).toBe('translate(0px, -100px) scale(1)');
    expect(Object.keys(record()).sort()).toEqual([
      'clearing',
      'minimized',
      'open',
      'sceneId',
      'settle',
      'whiteboard',
    ]);
  });

  it('draws the tutor’s board as today even while an expandable lecture record exists', async () => {
    openExpandableBoard(SCENE, { extent: 20000, view: 9100 });
    ladder(100);
    const mounted = await mount({ tutor: true });
    expect(layerOf(mounted.container)).toBeNull();
    expect((viewportOf(mounted.container).firstElementChild as HTMLElement).className).toBe(
      LEGACY_SHEET,
    );
    expect(probesOf(mounted.container)).toHaveLength(100);
  });
});

describe('the point an element’s motion is scaled about', () => {
  const pivotOf = (mounted: Mounted): string =>
    probesOf(mounted.container)[0]!.wrapper.style.transformOrigin;
  /** Where that point is on screen: the layer's place, the content's offset, the point. */
  function pivotOnScreen(mounted: Mounted): { x: number; y: number } {
    const at = placeOf(transformOf(mounted));
    const [x, y] = pivotOf(mounted).split(' ').map(Number.parseFloat) as [number, number];
    return { x: at.x + at.scale * (1 + x), y: at.y + at.scale * (1 + y) };
  }

  it('is the middle of the base sheet for a legacy-format board, as on the legacy branch', async () => {
    // The legacy wrapper fills the sheet inside its border, 998 × 560.5, and is scaled
    // about its own middle: (499, 280.25) from the border, (500, 281.25) on the sheet.
    openLectureBoard(SCENE);
    addLectureBoardElement(boardText('a', 40));
    const legacy = await mount();
    expect(probesOf(legacy.container)[0]!.wrapper.style.transformOrigin).toBe('');
    expect(probesOf(legacy.container)[0]!.wrapper.className).toBe('absolute inset-0');
    await act(async () => legacy.root.unmount());
    mounts.splice(mounts.indexOf(legacy), 1);

    // The same board on the expandable runtime: extent 562.5, view 0, origin −562.5. The
    // sheet's middle, y 281.25, is 843.75 from the origin, less the border.
    useCanvasStore.setState({ lectureBoard: { ...record(), runtime: 'expandable' } });
    const mounted = await mount();
    expect(pivotOf(mounted)).toBe('499px 842.75px');
    expect(pivotOnScreen(mounted)).toEqual({ x: 500, y: 281.25 });

    // In a container the sheet does not fill (500 × 900: scale 0.5, inset 309.375) the
    // point is still the sheet's middle: (250, 309.375 + 140.625).
    await resizeContainer(500, 900);
    expect(pivotOf(mounted)).toBe('499px 1967.75px');
    expect(pivotOnScreen(mounted)).toEqual({ x: 250, y: 450 });
  });

  it('is the middle of the teaching window at views 700 and 1126, whatever the bands are', async () => {
    openExpandableBoard(SCENE, { extent: 3000, view: 700 });
    addLectureBoardElement(boardText('a', 900));
    const mounted = await mount();
    // 700 … 1262.5: bands 1 … 2, rendered 0 … 3, origin 0. The window's middle is 981.25.
    expect(pivotOf(mounted)).toBe('499px 980.25px');
    expect(pivotOnScreen(mounted)).toEqual({ x: 500, y: 281.25 });

    await write(() => setLectureBoardView(1126));
    await later(450);
    // 1126 … 1688.5: bands 2 … 3, rendered 1 … 4, origin 562.5. The middle is 1407.25,
    // which is 844.75 from the origin: the range's own middle is 1125 from it.
    expect(transformOf(mounted)).toBe('translate(0px, -563.5px) scale(1)');
    expect(pivotOf(mounted)).toBe('499px 843.75px');
    expect(pivotOnScreen(mounted)).toEqual({ x: 500, y: 281.25 });
    expect(layerOf(mounted.container)!.style.height).toBe('2250px');
  });

  it('is a place on the board: a re-base does not move it, and a far pan keeps it near the origin', async () => {
    openExpandableBoard(SCENE, { extent: 20000, view: 1126, navigable: true });
    ladder(100);
    const mounted = await mount();
    expect(pivotOnScreen(mounted)).toEqual({ x: 500, y: 281.25 });
    // A pan of 600: the top is 1726, bands 3 … 4, so the origin becomes 1125. The point
    // went up the screen with the board, by 600 and nothing else.
    await drag(mounted.container, 0, -600);
    expect(transformOf(mounted)).toBe('translate(0px, -601px) scale(1)');
    expect(pivotOf(mounted)).toBe('499px 281.25px');
    expect(pivotOnScreen(mounted)).toEqual({ x: 500, y: -318.75 });
    // A pan to the far end: the teaching window is 18,000 units above the range. The point
    // stays at the range's edge, so no style value grows with the distance.
    await drag(mounted.container, 0, -1_000_000);
    expect(pivotOf(mounted)).toBe('499px -1px');
  });

  it('is the same point for the leaving and the clear as for the entrance', async () => {
    const mounted = await ladderAt(9100);
    // 9100 + 281.25 = 9381.25, which is 943.75 from the origin 8437.5, less the border.
    await write(() => addLectureBoardElement(boardText('n', 9300)));
    await write(() => deleteLectureBoardElement('e45'));
    await write(() => setLectureBoardClearing(true));
    const origins = new Set(
      probesOf(mounted.container).map((probe) => probe.wrapper.style.transformOrigin),
    );
    expect(origins).toEqual(new Set(['499px 942.75px']));
    expect(probesOf(mounted.container).length).toBeGreaterThan(12);
  });
});

describe('a text of many short paragraphs', () => {
  it('stays mounted while the lines below its stored box are on screen', async () => {
    // Forty paragraphs of two characters at 18 px in a box stored 100 high: about 1300
    // units of lines. At view 1126 the screen shows 1126 … 1688.5 and its last lines.
    openExpandableBoard(SCENE, { extent: 3000, view: 1126 });
    addLectureBoardElement(
      boardText('many', 0, 100, {
        width: 400,
        content: '<p style="font-size: 18px;">اب</p>'.repeat(40),
      }),
    );
    // One paragraph in the same box ends at 100: it is not in the rendered range.
    addLectureBoardElement(boardText('one', 0, 100, { width: 400 }));
    const mounted = await mount();
    expect(mountedIds(mounted.container)).toEqual(['many']);
    const [probe] = probesOf(mounted.container);
    // As stored, 562.5 above the origin: the renderer lays its lines out from there.
    expect(probe!.info).toMatchObject({ top: -562.5, height: 100, width: 400 });
  });
});

describe('a shape higher than the bounded size', () => {
  it('draws a circle and a triangle as the part of them in the range', async () => {
    openExpandableBoard(SCENE, { extent: 30000, view: 9100 });
    addLectureBoardElement(boardShape('disc', 1000, 20000, CIRCLE_PATH));
    addLectureBoardElement(boardShape('tri', 1000, 20000, TRIANGLE_PATH));
    const mounted = await mount();
    expect(mountedIds(mounted.container)).toEqual(['disc', 'tri']);
    expect(mocks.warn).not.toHaveBeenCalled();
    // Rendered 8437.5 … 10687.5, cut 64 units outside: 2378 units from local −64.
    for (const probe of probesOf(mounted.container)) {
      expect(probe.info).toMatchObject({
        type: 'shape',
        left: 300,
        width: 200,
        top: -64,
        height: 2378,
        viewBox: [200, 2378],
        fill: '#5b9bd5',
      });
    }
    const [disc, tri] = probesOf(mounted.container).map(
      (probe) => (probe.info as unknown as { path: string }).path,
    );
    expect(disc!.replace(/-?[0-9.]+/g, '#')).toBe(
      'M # # L # # A # # # # # # # L # # A # # # # # # # Z',
    );
    // The triangle's sides are at 100 ∓ y ÷ 200: the cuts are 7373.5 and 9751.5 below its
    // apex, so 100 ∓ 36.8675 and 100 ∓ 48.7575.
    const corners = tri!.match(/-?[0-9.]+/g)!.map(Number);
    [136.8675, 0, 148.7575, 2378, 51.2425, 2378, 63.1325, 0].forEach((expected, at) => {
      expect(corners[at], `number ${at}`).toBeCloseTo(expected, 6);
    });
    expect(corners).toHaveLength(8);
    // The state holds the shapes as they were drawn.
    expect(
      record().whiteboard.elements.map((element) => (element as { height: number }).height),
    ).toEqual([20000, 20000]);
  });
});

describe('an element with no bounded fragment', () => {
  it('is not drawn, is logged by its code only, and stays on the board as it is', async () => {
    openExpandableBoard(SCENE, { extent: 30000, view: 9100 });
    // A star 20,000 units high: its path would be redrawn to any box it is cut to.
    const star = boardShape(
      'star',
      1000,
      20000,
      'M 500 0 L 650 350 L 1000 400 L 750 650 L 800 1000 L 500 800 L 200 1000 L 250 650 L 0 400 L 350 350 Z',
    );
    addLectureBoardElement(star);
    addLectureBoardElement(boardText('a', 9200));
    const mounted = await mount();
    expect(mountedIds(mounted.container)).toEqual(['a']);
    expect(mocks.warn.mock.calls).toEqual([['WB_DRAW_INVALID']]);
    expect(record().whiteboard.elements[0]).toEqual(star);
    expect(record().index!.spans.has('star')).toBe(true);
  });
});
