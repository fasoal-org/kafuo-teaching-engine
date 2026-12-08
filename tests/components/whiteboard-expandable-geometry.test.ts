// @vitest-environment jsdom

/**
 * Two geometry properties of the expandable branch of the whiteboard canvas.
 *
 * 1. A legacy-format board in the expandable branch (extent 562.5, view 0) has the static
 *    geometry of the legacy branch: each element at the same position and size on screen,
 *    and the sheet at the same place. The boards are those of lesson 336 (learning item
 *    214): the repository holds the Writer's lists of that one lesson for both names, and
 *    today's g5.v16 guard gives them the stored shape, as in
 *    `tests/teaching-package/lecture-board-legacy-format-baseline.test.ts`. The real
 *    `ActionEngine` draws them, so the elements are the ones the player renders.
 * 2. One line, one formula and one table that each span many windows, a million bands down
 *    the board, are drawn as bounded fragments across a pan, both zoom ends and a camera
 *    move, with their dashes, ends, rows and anchors where the whole drawing has them.
 *
 * jsdom lays nothing out: a position on screen is computed from the style values the
 * canvas wrote (`whiteboard-canvas-harness.ts`).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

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
  boardFormatOf,
  type Action,
  type PPTLineElement,
  type PPTTableElement,
} from '@openmaic/dsl';
import { normalizeLectureBoard } from '@openmaic/generation';

import {
  LONG_BOARD_300,
  longBoardActions,
  longBoardHeight,
} from '../../e2e/board-shots/fixture-long-boards';
import { ActionEngine } from '@/lib/action/engine';
import {
  addLectureBoardElement,
  endLectureBoard,
  openLectureBoard,
  setLectureBoardClearing,
  setLectureBoardNavigable,
  setLectureBoardView,
} from '@/lib/action/lecture-board';
import { wbClearMs } from '@/lib/choreography/timing';
import { useCanvasStore } from '@/lib/store/canvas';
import { useStageStore } from '@/lib/store/stage';
import { boardBandOf, boardElementSpan } from '@/lib/whiteboard/board-band-index';

import {
  boardLatex,
  boardLine,
  boardTable,
  boardText,
  drag,
  env,
  expandableScreen,
  installBrowser,
  layerOf,
  legacyScreen,
  mountCanvas,
  openExpandableBoard,
  placeOf,
  probesOf,
  resetBrowser,
  wheel,
  type Mounted,
  type Rect,
} from './whiteboard-canvas-harness';

const B = 562.5;
const record = () => useCanvasStore.getState().lectureBoard!;
const mounts: Mounted[] = [];

async function mount(): Promise<Mounted> {
  const mounted = await mountCanvas();
  mounts.push(mounted);
  return mounted;
}

async function unmount(mounted: Mounted): Promise<void> {
  await act(async () => mounted.root.unmount());
  mounts.splice(mounts.indexOf(mounted), 1);
}

beforeAll(() => {
  installBrowser();
});

beforeEach(() => {
  resetBrowser();
  endLectureBoard();
});

afterEach(async () => {
  for (const mounted of mounts.splice(0)) await act(async () => mounted.root.unmount());
  vi.useRealTimers();
});

describe('the boards of lesson 336 (learning item 214) in the expandable branch', () => {
  const lesson = JSON.parse(
    readFileSync(
      join(
        process.cwd(),
        'packages/@openmaic/generation/test/fixtures/whiteboard-guard-v16/lesson-336-boards.json',
      ),
      'utf8',
    ),
  ) as { boards: { scene: number; input: Action[] }[] };

  /** The stored board of one scene, drawn in full on a lecture record of the legacy runtime. */
  async function draw(board: { scene: number; input: Action[] }): Promise<void> {
    const sceneId = `lesson-336-scene-${board.scene}`;
    const stored = normalizeLectureBoard(board.input, { eligible: true, profile: 'g5.v16' });
    expect(boardFormatOf(stored as never)).toBe('legacy');
    endLectureBoard();
    useStageStore.setState({ currentSceneId: sceneId });
    openLectureBoard(sceneId);
    const engine = new ActionEngine(useStageStore, null, null, sceneId);
    for (const action of stored) {
      if (action.type === 'wb_clear') break;
      if (!action.type.startsWith('wb_')) continue;
      await engine.execute(action, { origin: 'lecture', silent: true });
    }
  }

  const close = (actual: Rect, expected: Rect, label: string): void => {
    for (const side of ['x', 'y', 'width', 'height'] as const) {
      expect(actual[side], `${label} ${side}`).toBeCloseTo(expected[side], 9);
    }
  };

  it('holds six boards, each with drawings', () => {
    expect(lesson.boards.map((board) => board.scene)).toEqual([8, 12, 21, 22, 24, 25]);
  });

  it.each([
    [1000, 562.5],
    [1280, 720],
    [640, 360],
    [500, 900],
    [1500, 600],
  ])(
    'draws each element and the sheet where the legacy branch draws them, in a %d × %d container',
    async (width, height) => {
      let compared = 0;
      for (const board of lesson.boards) {
        await draw(board);
        const elements = record().whiteboard.elements;
        expect(elements.length).toBeGreaterThan(0);
        env.width = width;
        env.height = height;

        const legacyMount = await mount();
        expect(layerOf(legacyMount.container)).toBeNull();
        const legacy = legacyScreen(legacyMount.container);
        const legacyProbes = probesOf(legacyMount.container);
        await unmount(legacyMount);

        // The same record, the same elements, on the expandable runtime: extent 562.5, view 0.
        useCanvasStore.setState({ lectureBoard: { ...record(), runtime: 'expandable' } });
        const expandableMount = await mount();
        expect(layerOf(expandableMount.container)).not.toBeNull();
        const expandable = expandableScreen(expandableMount.container);
        const probes = probesOf(expandableMount.container);

        // The rendered range holds the whole board: every element is mounted, in order.
        expect(probes.map((probe) => [probe.id, probe.index])).toEqual(
          legacyProbes.map((probe) => [probe.id, probe.index]),
        );
        expect(probes).toHaveLength(elements.length);
        close(expandable.sheet, legacy.sheet, `scene ${board.scene} sheet`);
        for (const [id, rect] of legacy.elements) {
          close(expandable.elements.get(id)!, rect, `scene ${board.scene} ${id}`);
          compared += 1;
        }
        // Nothing but the local top differs in what the renderer is given.
        const origin = legacyProbes[0]!.info.top - probes[0]!.info.top;
        probes.forEach((probe, at) => {
          expect(probe.info).toEqual({
            ...legacyProbes[at]!.info,
            top: legacyProbes[at]!.info.top - origin,
          });
        });
        await unmount(expandableMount);
      }
      // 59 drawings in the six lists; a connector's label is an element of its own.
      expect(compared).toBeGreaterThanOrEqual(50);
    },
  );

  it('puts the sheet where the base sheet is today: centred, at the fit scale', async () => {
    await draw(lesson.boards[0]!);
    useCanvasStore.setState({ lectureBoard: { ...record(), runtime: 'expandable' } });
    env.width = 1280;
    env.height = 720;
    const mounted = await mount();
    // 1280 × 720: scale 1.28, the sheet fills the container.
    close(
      expandableScreen(mounted.container).sheet,
      { x: 0, y: 0, width: 1280, height: 720 },
      'sheet',
    );
    await unmount(mounted);
    env.width = 500;
    env.height = 900;
    const tall = await mount();
    // 500 × 900: scale 0.5, the sheet is 500 × 281.25 with 309.375 above and below.
    close(
      expandableScreen(tall.container).sheet,
      { x: 0, y: 309.375, width: 500, height: 281.25 },
      'sheet',
    );
  });
});

describe('the 300-operation board at both ends of the zoom', () => {
  const HEIGHT = longBoardHeight(LONG_BOARD_300);

  /** The board, drawn by the real engine on a record of the expandable runtime, paused. */
  async function longBoard(): Promise<Mounted> {
    const sceneId = 'scene-long';
    useStageStore.setState({ currentSceneId: sceneId });
    openExpandableBoard(sceneId, { extent: HEIGHT, view: 9100, navigable: true });
    const engine = new ActionEngine(useStageStore, null, null, sceneId);
    for (const action of longBoardActions(LONG_BOARD_300)) {
      if (action.type === 'wb_clear') break;
      // A reference draws nothing and has no executor before the playback phase.
      if (action.type === 'speech' || action.type === 'wb_refer') continue;
      await engine.execute(action as unknown as Action, { origin: 'lecture', silent: true });
    }
    return mount();
  }

  /**
   * The mounted set against a direct comparison of every span with the bands the canvas is
   * drawing. The bands are read from what it rendered: an ordinary element's local top
   * gives the origin, and the layer's height the number of bands.
   */
  function expectMountedDirectly(mounted: Mounted, label: string): string[] {
    const elements = record().whiteboard.elements;
    const probes = probesOf(mounted.container);
    const anchor = probes.find((probe) => probe.info.type !== 'line')!;
    const stored = elements.find((element) => element.id === anchor.id)!;
    const origin = stored.top - anchor.info.top;
    const rendered = Number.parseFloat(layerOf(mounted.container)!.style.height);
    const first = origin / B;
    const last = first + rendered / B - 1;
    expect(Number.isInteger(first) && Number.isInteger(last), `${label}: whole bands`).toBe(true);
    const direct = elements
      .filter((element) => {
        const span = boardElementSpan(element)!;
        return boardBandOf(span.top) <= last && boardBandOf(span.bottom) >= first;
      })
      .map((element) => element.id);
    expect(
      probes.map((probe) => probe.id),
      `${label}: bands ${first} … ${last}`,
    ).toEqual(direct);
    for (const probe of probes) {
      // The line down the whole board is drawn as the part in the range.
      const info = probe.info;
      expect(Math.abs(info.top), `${label} ${probe.id}`).toBeLessThanOrEqual(4500);
      if (info.type === 'line') {
        expect(Math.abs(info.end[1] - info.start[1])).toBeLessThanOrEqual(rendered + 2 * 67 + 15);
      }
    }
    return direct;
  }

  it('holds the board the fixture describes', async () => {
    await longBoard();
    const elements = record().whiteboard.elements;
    // 24 + 300 × 66 + 120 units; the line down its whole height is the first drawing.
    expect(HEIGHT).toBe(19944);
    expect(elements[0]).toMatchObject({ id: 'wb_1', type: 'line', top: 12, end: [0, 19920] });
    expect(elements.length).toBeGreaterThan(260);
    expect(record().index!.spans.size).toBe(elements.length);
  });

  it('reaches every drawing with a pan over the whole extent at zoom 0.2', async () => {
    const mounted = await longBoard();
    await wheel(mounted.container, -16, 500, 281.25);
    await drag(mounted.container, 0, 1_000_000);
    expect(placeOf(layerOf(mounted.container)!.style.transform)).toEqual({
      x: 400,
      y: -112.5,
      scale: 0.2,
    });
    const seen = new Set(expectMountedDirectly(mounted, 'top'));
    // 400 px a stop is 2000 units; the last top is 19944 − 2812.5 = 17131.5.
    for (let stop = 1; stop <= 9; stop += 1) {
      await drag(mounted.container, 0, -400);
      for (const id of expectMountedDirectly(mounted, `stop ${stop}`)) seen.add(id);
    }
    const place = placeOf(layerOf(mounted.container)!.style.transform);
    // 17131.5 … 19944 is bands 30 … 35, rendered 29 … 36, origin 16312.5.
    expect(place.y).toBeCloseTo((16312.5 - 17131.5) * 0.2, 6);
    expect(seen.size).toBe(record().whiteboard.elements.length);
    expect(record().view).toBe(9100);
  });

  it('reaches every drawing with a pan over the whole extent at zoom 5', async () => {
    const mounted = await longBoard();
    await wheel(mounted.container, 17, 500, 281.25);
    await drag(mounted.container, 0, 10_000_000);
    const seen = new Set(expectMountedDirectly(mounted, 'top'));
    // 5625 px a stop is 1125 units: each stop's range reaches the next one's.
    for (let stop = 1; stop <= 18; stop += 1) {
      await drag(mounted.container, 0, -5625);
      for (const id of expectMountedDirectly(mounted, `stop ${stop}`)) seen.add(id);
    }
    // The last top is 19944 − 112.5 = 19831.5: band 35, rendered 34 … 36, origin 19125.
    const place = placeOf(layerOf(mounted.container)!.style.transform);
    expect(place.scale).toBe(5);
    expect(place.y).toBeCloseTo((19125 - 19831.5) * 5, 6);
    expect(seen.size).toBe(record().whiteboard.elements.length);
  });

  it('ends the clear cascade inside the executor’s wait', async () => {
    const mounted = await longBoard();
    const total = record().whiteboard.elements.length;
    await act(async () => setLectureBoardClearing(true));
    const probes = probesOf(mounted.container);
    // Far fewer are mounted than the board holds, and the wait is the executor's for all of them.
    expect(probes.length).toBeGreaterThan(20);
    expect(probes.length).toBeLessThan(total / 4);
    expect(wbClearMs(total)).toBe(1400);
    const ends = probes.map((probe) => (probe.motion.transition!.delay! + 0.38) * 1000);
    expect(Math.max(...ends)).toBeLessThanOrEqual(1400 + 1e-6);
    // Last drawn first: the delays fall along the paint order.
    const delays = probes.map((probe) => probe.motion.transition!.delay!);
    expect([...delays].sort((a, b) => b - a)).toEqual(delays);
    expect(delays.at(-1)).toBe(0);
  });
});

describe('one drawing that spans many windows, a million bands down the board', () => {
  const S = 1_000_000 * B;

  /**
   * The board: a dashed line with an arrow at its lower end from y S + 12 down 30,000
   * units; a formula box S + 1000 … S + 21000 (middle line S + 11000); a table of four rows
   * S … S + 40000 (row boundaries every 10,000); and an ordinary text at S + 10200.
   */
  async function far(): Promise<Mounted> {
    openExpandableBoard('scene-far', { extent: S + 40000, view: S + 9800, navigable: true });
    addLectureBoardElement(
      boardLine('spine', S + 12, 30000, { style: 'dashed', points: ['', 'arrow'] }),
    );
    addLectureBoardElement(boardLatex('formula', S + 1000, 20000));
    addLectureBoardElement(boardTable('rows', S, 40000, 4));
    addLectureBoardElement(boardText('note', S + 10200));
    return mount();
  }

  /**
   * Checks every mounted fragment against the whole drawing, for a state whose visible top
   * and total scale are stated by hand.
   */
  function check(mounted: Mounted, visibleTop: number, scale: number, label: string): string[] {
    const at = placeOf(layerOf(mounted.container)!.style.transform);
    expect(at.scale, label).toBe(scale);
    // The origin the canvas chose: the layer is at (origin − visible top) × scale.
    const origin = visibleTop + at.y / scale;
    expect(origin % B, `${label}: the origin is a band boundary`).toBeCloseTo(0, 3);
    // Where a logical y of the board is on screen, with the sheet's border.
    const screenY = (y: number) => (y - visibleTop) * scale + scale;
    const drawnAt = (local: number) => at.y + scale * (1 + local);
    const probes = probesOf(mounted.container);
    // The rendered range, which is all a fragment is cut to: at most eight bands here (zoom
    // 0.2), with the 64-unit pad on each side.
    const rendered = Number.parseFloat(layerOf(mounted.container)!.style.height);
    expect(rendered, `${label}: the rendered range`).toBeLessThanOrEqual(8 * B);
    for (const probe of probes) {
      const info = probe.info;
      // Nothing the renderer sizes or places by grows with the drawing or with its depth.
      expect(Math.abs(info.top), `${label} ${probe.id} top`).toBeLessThanOrEqual(4500);
      if (info.type === 'line') {
        const line = info as PPTLineElement;
        const length = Math.abs(line.end[1] - line.start[1]);
        // The stroke and the arrowhead add 3 to the pad, and the dash phase one period.
        expect(length, `${label} spine length`).toBeLessThanOrEqual(rendered + 2 * 67 + 15);
        expect(line.left).toBe(20);
        expect([line.start[0], line.end[0]]).toEqual([0, 0]);
        expect(line.style).toBe('dashed');
        // Its lower end is 30,000 units down: no arrowhead is drawn at a cut.
        expect(line.points).toEqual(['', '']);
        // The fragment starts a whole number of 15-unit dash periods from the stored start.
        const start = origin + line.top + line.start[1] - (S + 12);
        expect(Math.abs(start / 15 - Math.round(start / 15)), `${label} dash phase`).toBeLessThan(
          1e-4,
        );
        // It covers what is on screen.
        expect(drawnAt(line.top + line.start[1]), `${label} spine top`).toBeLessThanOrEqual(0);
        expect(drawnAt(line.top + line.end[1]), `${label} spine bottom`).toBeGreaterThanOrEqual(
          562.5,
        );
      } else {
        expect(info.height!, `${label} ${probe.id} height`).toBeLessThanOrEqual(
          Math.max(4500, rendered + 2 * 64),
        );
      }
      if (probe.id === 'formula') {
        // The fragment's middle line is the stored box's middle line: the formula is not moved.
        expect(drawnAt(info.top + info.height! / 2), `${label} formula`).toBeCloseTo(
          screenY(S + 11000),
          3,
        );
      }
      if (probe.id === 'rows') {
        const table = info as unknown as PPTTableElement;
        const first = Number(table.data[0]![0]!.id.split('-')[1]);
        const heights = table.rowHeights!;
        // The fragment holds consecutive rows of the table, under their own ids.
        expect(table.data.map((row) => row[0]!.id)).toEqual(
          heights.map((_, row) => `rows-${first + row}-0`),
        );
        expect(heights.reduce((sum, rowHeight) => sum + rowHeight, 0)).toBeCloseTo(table.height, 6);
        // Its top is the first row's own top, or a cut above what is on screen.
        const top = drawnAt(table.top);
        if (Math.abs(top - screenY(S + 10000 * first)) > 1e-3) {
          expect(top, `${label} table top`).toBeLessThanOrEqual(0);
        }
        let local = table.top;
        heights.forEach((rowHeight, row) => {
          local += rowHeight;
          const boundary = screenY(S + 10000 * (first + row + 1));
          if (row < heights.length - 1) {
            // A boundary between two rows is where it is on the whole table.
            expect(drawnAt(local), `${label} boundary under row ${first + row}`).toBeCloseTo(
              boundary,
              3,
            );
          } else if (Math.abs(drawnAt(local) - boundary) > 1e-3) {
            // The last row is cut below what is on screen.
            expect(drawnAt(local), `${label} table bottom`).toBeGreaterThanOrEqual(562.5);
          }
        });
      }
      if (probe.id === 'note') {
        expect(drawnAt(info.top), `${label} note`).toBeCloseTo(screenY(S + 10200), 3);
        expect(info.height).toBe(60);
      }
    }
    return probes.map((probe) => probe.id);
  }

  it('draws bounded fragments at rest, after a pan, at zoom 0.2, at zoom 5, and during and after a move', async () => {
    vi.useFakeTimers();
    const mounted = await far();
    // At rest: S + 9800 … S + 10362.5. The table boundary S + 10000 is on screen.
    expect(check(mounted, S + 9800, 1, 'rest')).toEqual(['spine', 'formula', 'rows', 'note']);
    const rows = probesOf(mounted.container).find((probe) => probe.id === 'rows')!
      .info as unknown as PPTTableElement;
    // Rows 0 and 1 meet the window; both are cut away from their middle, where the text is.
    expect(rows.data.map((row) => row.map((cell) => [cell.id, cell.text]))).toEqual([
      [
        ['rows-0-0', ''],
        ['rows-0-1', ''],
      ],
      [
        ['rows-1-0', ''],
        ['rows-1-1', ''],
      ],
    ]);

    // A pan of 300: the visible top is S + 10100.
    await drag(mounted.container, 0, -300);
    check(mounted, S + 10100, 1, 'pan');

    // Zoom 0.2 around the middle of the window, y S + 10381.25: the top is 1406.25 above it.
    await wheel(mounted.container, -16, 500, 281.25);
    check(mounted, S + 10381.25 - 1406.25, 0.2, 'zoom 0.2');
    // Five windows are on screen: the formula's middle line, S + 11000, is not, but its
    // bounded box reaches the range.
    expect(probesOf(mounted.container).map((probe) => probe.id)).toContain('formula');

    // Zoom 5 around the same point: 34 steps of 1.1 from 0.2 pass 5. The top is 56.25 above it.
    await wheel(mounted.container, 34, 500, 281.25);
    check(mounted, S + 10381.25 - 56.25, 5, 'zoom 5');

    // Resume: the presentation returns to the teaching view, S + 9800, in one move.
    await act(async () => setLectureBoardNavigable(false));
    expect(env.animations).toHaveLength(1);
    for (const frame of env.animations[0]!.keyframes) {
      const place = placeOf(frame.transform);
      expect(Math.abs(place.x)).toBeLessThanOrEqual(5000);
      expect(Math.abs(place.y)).toBeLessThanOrEqual(5 * 4500);
    }
    check(mounted, S + 9800, 1, 'returning');
    await act(async () => {
      vi.advanceTimersByTime(450);
    });
    check(mounted, S + 9800, 1, 'returned');

    // A camera move to S + 10900, where the formula's middle line is on screen.
    await act(async () => setLectureBoardView(S + 10900));
    check(mounted, S + 10900, 1, 'moving');
    await act(async () => {
      vi.advanceTimersByTime(450);
    });
    // S + 10900 … S + 11462.5 is bands 19 … 20 of this part of the board, rendered
    // 18 … 21: the note at S + 10200 is in the band above the screen, still mounted.
    const ids = check(mounted, S + 10900, 1, 'moved');
    expect(ids).toEqual(['spine', 'formula', 'rows', 'note']);
    // Nothing was logged as failed and the board holds what was drawn.
    expect(record().whiteboard.elements.map((element) => element.id)).toEqual([
      'spine',
      'formula',
      'rows',
      'note',
    ]);
    expect((record().whiteboard.elements[0] as PPTLineElement).end).toEqual([0, 30000]);
  });

  it('keeps a row’s text at the row’s middle, and the line’s arrowhead at its stored end', async () => {
    vi.useFakeTimers();
    const mounted = await far();
    // Row 1 is S + 10000 … S + 20000: its middle, S + 15000, is on screen at view S + 14800.
    await act(async () => setLectureBoardView(S + 14800));
    await act(async () => {
      vi.advanceTimersByTime(450);
    });
    const at = placeOf(layerOf(mounted.container)!.style.transform);
    const origin = S + 14800 + at.y;
    const rows = probesOf(mounted.container).find((probe) => probe.id === 'rows')!
      .info as unknown as PPTTableElement;
    expect(rows.data.map((row) => row.map((cell) => cell.text))).toEqual([['r1', '1']]);
    expect(origin + rows.top + rows.height / 2).toBeCloseTo(S + 15000, 3);
    expect(rows.height).toBeLessThanOrEqual(4500);

    // The line ends at S + 30012: its arrowhead is drawn there, and only there.
    await act(async () => setLectureBoardView(S + 29800));
    await act(async () => {
      vi.advanceTimersByTime(450);
    });
    const end = placeOf(layerOf(mounted.container)!.style.transform);
    const spine = probesOf(mounted.container).find((probe) => probe.id === 'spine')!
      .info as PPTLineElement;
    expect(spine.points).toEqual(['', 'arrow']);
    expect(S + 29800 + end.y + spine.top + spine.end[1]).toBeCloseTo(S + 30012, 3);
  });
});
