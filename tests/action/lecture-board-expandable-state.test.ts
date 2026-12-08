/**
 * The expandable lecture board's playback-local state (`lib/action/lecture-board.ts`): the
 * height, the teaching view and the navigable flag, and the band index kept up to date by
 * the same write that changes an element.
 *
 * Nothing selects the expandable runtime here: a test sets the record's runtime directly.
 * The drawings are made by the real `ActionEngine`, so the elements are the ones the player
 * renders. A record of the legacy runtime takes none of these paths.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { boardFormatOf, type PPTElement } from '@openmaic/dsl';

import {
  LONG_BOARD_300,
  LONG_BOARD_60,
  longBoardActions,
  longBoardHeight,
} from '../../e2e/board-shots/fixture-long-boards';
import { ActionEngine } from '@/lib/action/engine';
import {
  addLectureBoardElement,
  closeLectureBoard,
  deleteLectureBoardElement,
  emptyLectureBoard,
  endLectureBoard,
  openLectureBoard,
  rescaleLectureFormation,
  setLectureBoardExtent,
  setLectureBoardNavigable,
  setLectureBoardView,
  updateLectureBoardElement,
} from '@/lib/action/lecture-board';
import { useCanvasStore, type LectureBoardState } from '@/lib/store/canvas';
import { useStageStore } from '@/lib/store/stage';
import type { Action } from '@/lib/types/action';
import {
  boardBandIndexDump,
  boardBandOf,
  boardElementSpan,
  buildBoardBandIndex,
  lookupBoardBands,
} from '@/lib/whiteboard/board-band-index';

const SCENE = 'scene-1';
const LECTURE = { origin: 'lecture', silent: true } as const;

const record = (): LectureBoardState => useCanvasStore.getState().lectureBoard!;

/** A lecture board of the expandable runtime: the record's runtime is set directly. */
function openExpandable(): void {
  openLectureBoard(SCENE);
  useCanvasStore.setState({ lectureBoard: { ...record(), runtime: 'expandable' } });
}

const engine = () => new ActionEngine(useStageStore, null, null, SCENE);

/** Plays the board operations in order; `each` runs after every one that writes an element. */
async function run(actions: readonly Record<string, unknown>[], each?: () => void): Promise<void> {
  const player = engine();
  for (const action of actions) {
    // A reference draws nothing and has no executor before the playback phase.
    if (action.type === 'speech' || action.type === 'wb_refer') continue;
    await player.execute(action as unknown as Action, LECTURE);
    if (action.type !== 'wb_open') each?.();
  }
}

const drawn = (id: string, y: number, extra: Record<string, unknown> = {}) => ({
  id: `a-${id}`,
  type: 'wb_draw_text',
  elementId: id,
  content: 'y = mx + b',
  x: 60,
  y,
  width: 300,
  height: 60,
  ...extra,
});

function expectIndexOfElements(): void {
  const board = record();
  expect(boardBandIndexDump(board.index!)).toEqual(
    boardBandIndexDump(buildBoardBandIndex(board.whiteboard.elements)),
  );
}

function direct(elements: readonly PPTElement[], first: number, last: number): string[] {
  return elements
    .filter((element) => {
      const span = boardElementSpan(element);
      return !span || (boardBandOf(span.top) <= last && boardBandOf(span.bottom) >= first);
    })
    .map((element) => element.id)
    .sort();
}

beforeEach(() => {
  endLectureBoard();
  useStageStore.setState({ currentSceneId: SCENE });
  useCanvasStore.setState({ whiteboardOpen: false, whiteboardClearing: false });
});

describe('a record of the legacy runtime', () => {
  const LEGACY_KEYS = ['clearing', 'minimized', 'open', 'sceneId', 'settle', 'whiteboard'];

  it('holds no runtime, height, view, navigable flag or index, whatever is written', async () => {
    openLectureBoard(SCENE);
    expect(Object.keys(record()).sort()).toEqual(LEGACY_KEYS);
    await run([
      { id: 'o', type: 'wb_open' },
      drawn('d1', 40),
      drawn('d2', 2000),
      { id: 't', type: 'wb_transform', elementId: 'd2', kind: 'geometric', dx: 0, dy: 900 },
      { id: 'x', type: 'wb_delete', elementId: 'd1' },
    ]);
    expect(record().whiteboard.elements.map((el) => [el.id, el.top])).toEqual([['d2', 2900]]);
    expect(Object.keys(record()).sort()).toEqual(LEGACY_KEYS);
    emptyLectureBoard();
    expect(Object.keys(record()).sort()).toEqual(LEGACY_KEYS);
  });

  it('is not changed by the setters of the expandable board', () => {
    openLectureBoard(SCENE);
    const before = record();
    setLectureBoardExtent(3000);
    setLectureBoardView(1200);
    setLectureBoardNavigable(true);
    expect(record()).toBe(before);
  });

  it('is written once for each element write, as the same record with other elements', () => {
    openLectureBoard(SCENE);
    const original = useCanvasStore.getState().setLectureBoard;
    const setter = vi.spyOn(useCanvasStore.getState(), 'setLectureBoard');
    const element = (id: string, top: number, extra: object = {}) =>
      ({ id, type: 'text', top, height: 60, ...extra }) as unknown as PPTElement;
    const writes: [string, () => void, string[]][] = [
      ['add', () => addLectureBoardElement(element('d1', 40)), ['d1']],
      [
        'add',
        () =>
          addLectureBoardElement(
            element('d2', 2000, { formation: { frames: ['a', 'b'], partMs: 700 } }),
          ),
        ['d1', 'd2'],
      ],
      ['update', () => updateLectureBoardElement(element('d2', 2900)), ['d1', 'd2']],
      ['delete', () => deleteLectureBoardElement('d1'), ['d2']],
      ['add', () => addLectureBoardElement(element('', 300)), ['d2', expect.any(String)]],
      ['empty', () => emptyLectureBoard(), []],
    ];
    try {
      for (const [name, change, ids] of writes) {
        const before = record();
        const calls = setter.mock.calls.length;
        change();
        // Exactly one store write, and what it wrote is what the store holds.
        expect(setter.mock.calls.length, name).toBe(calls + 1);
        const written = setter.mock.calls.at(-1)![0]!;
        expect(record(), name).toBe(written);
        // The record's keys and the whiteboard's keys are today's: nothing was added.
        expect(Object.keys(written).sort(), name).toEqual(LEGACY_KEYS);
        expect(Object.keys(written.whiteboard).sort(), name).toEqual([
          'animations',
          'background',
          'elements',
          'id',
          'viewportRatio',
          'viewportSize',
        ]);
        expect(
          written.whiteboard.elements.map((el) => el.id),
          name,
        ).toEqual(ids);
        // Nothing but the elements differs from the record before.
        expect({ ...written, whiteboard: { ...written.whiteboard, elements: [] } }, name).toEqual({
          ...before,
          whiteboard: { ...before.whiteboard, elements: [] },
        });
      }
      // A formation's timing is one write too, with the same keys.
      addLectureBoardElement(element('d3', 40, { formation: { frames: ['a', 'b'], partMs: 700 } }));
      const calls = setter.mock.calls.length;
      rescaleLectureFormation(0.5);
      expect(setter.mock.calls.length).toBe(calls + 1);
      expect(Object.keys(record()).sort()).toEqual(LEGACY_KEYS);
    } finally {
      setter.mockRestore();
      useCanvasStore.setState({ setLectureBoard: original });
    }
  });
});

describe('a record of the expandable runtime', () => {
  it('keeps its index equal to one built from the elements through the 60- and 300-operation boards', async () => {
    for (const options of [LONG_BOARD_60, LONG_BOARD_300]) {
      endLectureBoard();
      openExpandable();
      const actions = longBoardActions(options);
      expect(boardFormatOf(actions)).toBe('expandable');
      const board = actions.slice(
        0,
        actions.findIndex((action) => action.type === 'wb_clear'),
      );
      let writes = 0;
      await run(board, () => {
        writes += 1;
        expectIndexOfElements();
      });
      const elements = record().whiteboard.elements;
      // Every drawing landed: one element each, less the one the board deletes.
      const drawings = board.filter((action) => action.type.startsWith('wb_draw_')).length;
      expect(elements).toHaveLength(drawings - 1);
      expect(writes).toBeGreaterThan(options.operations * 0.8);
      // The lowest drawing is where the board says it ends.
      const lowest = Math.max(...elements.map((element) => boardElementSpan(element)!.bottom));
      expect(lowest).toBeGreaterThan(longBoardHeight(options) - 200);
      expect(lowest).toBeLessThanOrEqual(longBoardHeight(options));
      // Each lookup equals a direct comparison of every span.
      const bands = boardBandOf(lowest);
      for (let first = -1; first <= bands + 1; first += 1) {
        for (const size of [1, 3, 7]) {
          expect([...lookupBoardBands(record().index!, first, first + size - 1)].sort()).toEqual(
            direct(elements, first, first + size - 1),
          );
        }
      }
    }
  });

  it('finds the line down the whole 300-operation board from any band, stored once', async () => {
    openExpandable();
    const actions = longBoardActions(LONG_BOARD_300);
    await run(
      actions.slice(
        0,
        actions.findIndex((action) => action.type === 'wb_clear'),
      ),
    );
    const dump = boardBandIndexDump(record().index!);
    // 12 … 19932, widened by its arrowhead: bands 0 … 35.
    expect(dump.tall).toEqual([['wb_1', 0, 35]]);
    expect(dump.bands.every(([, ids]) => !ids.includes('wb_1'))).toBe(true);
    for (const band of [0, 9, 17, 26, 35]) {
      expect(lookupBoardBands(record().index!, band, band).has('wb_1')).toBe(true);
    }
    expect(lookupBoardBands(record().index!, 36, 40).has('wb_1')).toBe(false);
  });

  it('registers a moved drawing, its re-routed connector and the connector’s label again', async () => {
    openExpandable();
    await run([
      { id: 'o', type: 'wb_open' },
      drawn('wb_1', 40),
      drawn('wb_2', 400),
      {
        id: 'c',
        type: 'wb_draw_line',
        elementId: 'wb_3',
        from: 'wb_1',
        to: 'wb_2',
        label: 'يساوي',
        startX: 0,
        startY: 0,
        endX: 0,
        endY: 0,
      },
    ]);
    expect(record().whiteboard.elements.map((el) => el.id)).toEqual([
      'wb_1',
      'wb_2',
      'wb_3',
      'wb_3_label',
    ]);
    expectIndexOfElements();
    expect([...lookupBoardBands(record().index!, 5, 6)]).toEqual([]);

    // The second box moves five bands down: the connector follows it.
    await run([
      { id: 't', type: 'wb_transform', elementId: 'wb_2', kind: 'geometric', dx: 0, dy: 2812.5 },
    ]);
    expectIndexOfElements();
    expect([...lookupBoardBands(record().index!, 5, 6)].sort()).toEqual(['wb_2', 'wb_3']);
    // The connector now passes bands 0 … 5: found through the middle of its span.
    expect(lookupBoardBands(record().index!, 3, 3).has('wb_3')).toBe(true);
    expect(lookupBoardBands(record().index!, 3, 3).has('wb_2')).toBe(false);

    // Erasing the first box erases the connector bound to it, and the connector's label.
    await run([{ id: 'x', type: 'wb_delete', elementId: 'wb_1' }]);
    expect(record().whiteboard.elements.map((el) => el.id)).toEqual(['wb_2']);
    expectIndexOfElements();
    expect([...lookupBoardBands(record().index!, 0, 4)]).toEqual([]);
  });

  it('empties the index at a clear and keeps the height the board reached', async () => {
    openExpandable();
    await run([{ id: 'o', type: 'wb_open' }, drawn('wb_1', 40), drawn('wb_2', 2900)]);
    setLectureBoardExtent(3000);
    await run([{ id: 'k', type: 'wb_clear' }]);
    expect(record().whiteboard.elements).toEqual([]);
    expect(boardBandIndexDump(record().index!)).toEqual({
      bands: [],
      tall: [],
      always: [],
      spans: [],
    });
    expect(record().extent).toBe(3000);
    // The board is drawn on again.
    await run([drawn('wb_3', 1200)]);
    expectIndexOfElements();
    expect([...lookupBoardBands(record().index!, 2, 2)]).toEqual(['wb_3']);
  });

  it('changes the elements and the index in one store write', () => {
    openExpandable();
    const seen: [number, number][] = [];
    const stop = useCanvasStore.subscribe((state) => {
      const board = state.lectureBoard!;
      seen.push([board.whiteboard.elements.length, board.index?.spans.size ?? -1]);
    });
    addLectureBoardElement({ id: 'wb_1', type: 'text', top: 40, height: 60 } as PPTElement);
    addLectureBoardElement({ id: 'wb_2', type: 'text', top: 900, height: 60 } as PPTElement);
    updateLectureBoardElement({ id: 'wb_2', type: 'text', top: 4000, height: 60 } as PPTElement);
    stop();
    // One write for each operation, and the two always agree.
    expect(seen).toEqual([
      [1, 1],
      [2, 2],
      [2, 2],
    ]);
    expect([...lookupBoardBands(record().index!, 7, 7)]).toEqual(['wb_2']);
    // An update of an id the board does not hold registers nothing.
    updateLectureBoardElement({ id: 'ghost', type: 'text', top: 10, height: 60 } as PPTElement);
    expect(record().index!.spans.has('ghost')).toBe(false);
    expectIndexOfElements();
  });

  it('builds the index from the drawings already on a record that has none', () => {
    openLectureBoard(SCENE);
    addLectureBoardElement({ id: 'wb_1', type: 'text', top: 40, height: 60 } as PPTElement);
    addLectureBoardElement({ id: 'wb_2', type: 'text', top: 2000, height: 60 } as PPTElement);
    expect(record().index).toBeUndefined();
    useCanvasStore.setState({ lectureBoard: { ...record(), runtime: 'expandable' } });
    addLectureBoardElement({ id: 'wb_3', type: 'text', top: 4000, height: 60 } as PPTElement);
    expectIndexOfElements();
    expect([...record().index!.spans.keys()].sort()).toEqual(['wb_1', 'wb_2', 'wb_3']);
  });

  it('keeps the index when only a formation’s timing changes', () => {
    openExpandable();
    addLectureBoardElement({
      id: 'wb_1',
      type: 'text',
      top: 40,
      height: 60,
      formation: { frames: ['a', 'b'], partMs: 700 },
    } as unknown as PPTElement);
    const index = record().index;
    rescaleLectureFormation(0.5);
    expect(
      (record().whiteboard.elements[0] as { formation?: { partMs: number } }).formation?.partMs,
    ).toBe(350);
    expect(record().index).toBe(index);
  });

  it('takes the height, the view and the navigable flag, and keeps the last valid number', () => {
    openExpandable();
    expect([record().extent, record().view, record().navigable]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    setLectureBoardExtent(3000);
    setLectureBoardView(1200.5);
    setLectureBoardNavigable(true);
    expect([record().extent, record().view, record().navigable]).toEqual([3000, 1200.5, true]);
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      setLectureBoardExtent(bad);
      setLectureBoardView(bad);
    }
    expect([record().extent, record().view]).toEqual([3000, 1200.5]);
    // A value that is already there is no store write.
    const same = record();
    setLectureBoardExtent(3000);
    setLectureBoardView(1200.5);
    setLectureBoardNavigable(true);
    expect(record()).toBe(same);
    setLectureBoardNavigable(false);
    expect(record().navigable).toBe(false);
  });

  it('keeps its state over a close and a reopen on the same slide, and starts again on another', () => {
    openExpandable();
    addLectureBoardElement({ id: 'wb_1', type: 'text', top: 2000, height: 60 } as PPTElement);
    setLectureBoardExtent(2100);
    setLectureBoardView(1500);
    const index = record().index;
    closeLectureBoard();
    openLectureBoard(SCENE);
    expect(record()).toMatchObject({ runtime: 'expandable', extent: 2100, view: 1500, open: true });
    expect(record().index).toBe(index);
    // Another slide: a new board. Nothing in this phase gives it the expandable runtime.
    openLectureBoard('scene-2');
    expect(record().runtime).toBeUndefined();
    expect(record().extent).toBeUndefined();
    expect(record().index).toBeUndefined();
  });
});
