/**
 * A labelled connector stored under an id that is already on the board, on the expandable
 * runtime (`lib/playback/engine.ts`, the reconstruction's replay loop and
 * `draftAgreesWithFold`).
 *
 * The state fold lists such a connector's line as a drawing the player cannot address,
 * and its label under the label's own id, `<id>_label`, when that id is free. The executor
 * draws both, or refuses the connector and draws neither. Either way a seek rebuilds the
 * board: linear play and the seek give the same board, and nothing is failed.
 *
 * The board is the one of the fold's own tests: two texts 60 … 460 wide, at y 60 … 120 and
 * y 300 … 360. A connector between them runs down x 260 from 126 to 294; its midpoint is
 * (260, 210). Its label is 160 × 36, centred on the midpoint's height (y 192): to the
 * right at x 269 when that place is free, else to the left at x 91.
 *
 *   0 wb_1 · 1 s0 · 2 wb_2 · 3 s1 · 4 the first drawing under `wb_3` · 5 s2 ·
 *   6 the connector, stored under `wb_3` too · 7 s3 · 8 s4
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn() }));

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ warn: mocks.warn, info: vi.fn(), error: mocks.error, debug: vi.fn() }),
}));
vi.mock('@/lib/api/stage-api', () => ({
  createStageAPI: () => ({
    whiteboard: { get: () => ({ success: false }) },
  }),
}));
vi.mock('@/lib/store/whiteboard-history', () => ({
  useWhiteboardHistoryStore: { getState: () => ({ pushSnapshot: vi.fn() }) },
}));
vi.mock('@/lib/store/media-generation', () => ({
  isMediaPlaceholder: () => false,
  useMediaGenerationStore: {
    getState: () => ({ tasks: {}, getTask: vi.fn() }),
    subscribe: vi.fn(),
  },
}));
vi.mock('@/lib/i18n', () => ({ getClientTranslation: () => '' }));

import { boardStateAt, type BoardOperation, type BoardState } from '@openmaic/dsl';

import { endLectureBoard } from '@/lib/action/lecture-board';
import { useCanvasStore } from '@/lib/store/canvas';
import type { Action } from '@/lib/types/action';

import { act, runScene, speech, type Run } from './expandable-board-harness';

let runs: Run[] = [];
function run(actions: Action[]): Run {
  const r = runScene(actions);
  runs.push(r);
  return r;
}

beforeEach(() => {
  vi.useFakeTimers();
  endLectureBoard();
  useCanvasStore.setState({ whiteboardOpen: false, whiteboardClearing: false });
  mocks.warn.mockClear();
  mocks.error.mockClear();
});
afterEach(() => {
  for (const r of runs) r.dispose();
  runs = [];
  endLectureBoard();
  vi.useRealTimers();
});

/** A text of one line at font 20, in the group every drawing of the board carries. */
const text = (id: string, y: number, extra: Record<string, unknown> = {}): Action =>
  act(`a-${id}`, 'wb_draw_text', {
    elementId: id,
    groupId: 'wbg_1',
    content: 'x',
    x: 60,
    y,
    width: 400,
    height: 60,
    fontSize: 20,
    ...extra,
  });
/** The connector between `wb_1` and `wb_2`, stored under `id`. Its own numbers are not used. */
const connector = (id: string, extra: Record<string, unknown> = {}): Action =>
  act('a-connector', 'wb_draw_line', {
    elementId: id,
    groupId: 'wbg_1',
    from: 'wb_1',
    to: 'wb_2',
    label: 'إذن',
    startX: 10,
    startY: 20,
    endX: 10,
    endY: 120,
    ...extra,
  });
const scene = (first: Action, second: Action): Action[] => [
  text('wb_1', 60),
  speech('s0'),
  text('wb_2', 300),
  speech('s1'),
  first,
  speech('s2'),
  second,
  speech('s3'),
  speech('s4'),
];

type Drawn = Record<string, unknown> & { id: string; type: string; left: number; top: number };
/** The drawings of the store's board as the renderer is given them. */
const drawn = (r: Run): Drawn[] =>
  (r.record()?.whiteboard.elements ?? []).map((element) => {
    const {
      formation: _formation,
      transformFrom: _from,
      ...kept
    } = element as unknown as Drawn & { formation?: unknown; transformFrom?: unknown };
    return kept as Drawn;
  });
const places = (r: Run): [string, string, number, number][] =>
  drawn(r).map((element) => [element.id, element.type, element.left, element.top]);
const whole = (state: BoardState | null) =>
  state && {
    lifecycle: state.lifecycle,
    live: [...state.live.entries()],
    unnamed: state.unnamed,
    bindings: [...state.bindings.entries()],
    deleted: [...state.deleted].sort(),
    extent: state.extent,
    view: state.view,
    events: state.events,
  };
const codes = (): unknown[] => mocks.warn.mock.calls.map((call) => call[0]);

/** Linear play to the last sentence, then a seek to it on a fresh engine: both boards. */
async function bothWays(actions: Action[]): Promise<{ linear: Run; seek: Run }> {
  const linear = run(actions);
  linear.engine.start();
  await vi.advanceTimersByTimeAsync(8100); // s4 since 8,000: every action has landed
  expect(linear.record()!.failed).toBeUndefined();
  const board = drawn(linear);
  const state = whole(linear.state());
  linear.dispose();
  runs = [];
  endLectureBoard();

  const seek = run(actions);
  expect(await seek.engine.jumpToAction(8, { autoplay: false })).toBe(true);
  // The seek published the board, and it has not failed.
  expect(seek.record()).toMatchObject({ runtime: 'expandable', open: true });
  expect(seek.record()!.failed).toBeUndefined();
  expect(seek.shown()).toMatchObject({ source: 'lecture', visible: true });
  // The same board as linear play, and the same state: the fold of the stored list.
  expect(drawn(seek)).toEqual(board);
  expect(whole(seek.state())).toEqual(state);
  expect(whole(seek.state())).toEqual(
    whole(boardStateAt(actions as unknown as BoardOperation[], 8, { height: 562.5 })),
  );
  expect(mocks.error).not.toHaveBeenCalled();
  expect(codes().filter((code) => String(code).startsWith('WB_PLAYBACK'))).toEqual([]);
  // Left to the caller, which states the board by hand: `linear` is disposed.
  return { linear, seek };
}

describe('the executor draws the connector', () => {
  it('the published board is the fold’s: the line is a second drawing under the id, and the label stands at the fold’s place', async () => {
    // The first drawing under `wb_3` stands lower down, clear of both places of the label.
    const actions = scene(text('wb_3', 420, { x: 300 }), connector('wb_3'));
    const { seek } = await bothWays(actions);
    expect(places(seek)).toEqual([
      ['wb_1', 'text', 60, 60],
      ['wb_2', 'text', 60, 300],
      ['wb_3', 'text', 300, 420],
      // The line, from 6 under the first text to 6 above the second, down x 260.
      ['wb_3', 'line', 260, 126],
      // Its label, to the right of the midpoint: 260 + 1 + 8.
      ['wb_3_label', 'text', 269, 192],
    ]);
    const state = seek.state()!;
    expect([...state.live.keys()]).toEqual(['wb_1', 'wb_2', 'wb_3', 'wb_3_label']);
    expect(state.unnamed).toHaveLength(1);
    expect(state.live.get('wb_3_label')!.box).toEqual({ x: 269, y: 192, width: 160, height: 36 });
    expect(codes()).toEqual([]);
  });

  it('the first drawing under the id is an obstacle of the label: the label goes to the left', async () => {
    // It stands in the right-hand place: 300 … 700 by 180 … 216.
    const actions = scene(text('wb_3', 180, { x: 300 }), connector('wb_3'));
    const { seek } = await bothWays(actions);
    expect(places(seek)).toEqual([
      ['wb_1', 'text', 60, 60],
      ['wb_2', 'text', 60, 300],
      ['wb_3', 'text', 300, 180],
      ['wb_3', 'line', 260, 126],
      // 260 − 1 − 8 − 160.
      ['wb_3_label', 'text', 91, 192],
    ]);
    expect(seek.state()!.live.get('wb_3_label')!.box).toEqual({
      x: 91,
      y: 192,
      width: 160,
      height: 36,
    });
  });

  it('a label id that is already on the board: the second label is drawn, and is not counted', async () => {
    // The first drawing under `wb_3` is itself a labelled connector, so `wb_3_label` is taken.
    const actions = scene(connector('wb_3'), { ...connector('wb_3', { label: 'ثم' }), id: 'b' });
    const { seek } = await bothWays(actions);
    expect(places(seek).map(([id, type]) => [id, type])).toEqual([
      ['wb_1', 'text'],
      ['wb_2', 'text'],
      ['wb_3', 'line'],
      ['wb_3_label', 'text'],
      ['wb_3', 'line'],
      ['wb_3_label', 'text'],
    ]);
    const state = seek.state()!;
    expect([...state.live.keys()]).toEqual(['wb_1', 'wb_2', 'wb_3', 'wb_3_label']);
    expect(state.unnamed).toHaveLength(1);
  });
});

describe('the executor refuses the connector', () => {
  /** The board with the two texts and the first drawing under `wb_3`, and nothing more. */
  const untouched: [string, string, number, number][] = [
    ['wb_1', 'text', 60, 60],
    ['wb_2', 'text', 60, 300],
    ['wb_3', 'text', 300, 420],
  ];

  it.each([
    ['both ends are the same drawing', { to: 'wb_1' }, 'WB_CONNECTOR_SELF'],
    ['an end that was not drawn', { to: 'wb_9' }, 'WB_CONNECTOR_TARGET_MISSING'],
    [
      'a relation the board does not know',
      { relation: 'because' },
      'WB_CONNECTOR_RELATION_UNKNOWN',
    ],
  ])(
    '%s: the seek still publishes the board, and nothing is failed',
    async (_name, fault, code) => {
      const actions = scene(text('wb_3', 420, { x: 300 }), connector('wb_3', fault));
      const { seek } = await bothWays(actions);
      // Neither the line nor the label is on the board, in linear play and after the seek.
      expect(places(seek)).toEqual(untouched);
      // The state lists both all the same, as it lists every drawing an executor refuses.
      const state = seek.state()!;
      expect([...state.live.keys()]).toEqual(['wb_1', 'wb_2', 'wb_3', 'wb_3_label']);
      expect(state.unnamed).toHaveLength(1);
      // The executor's own line for the refused connector, once in linear play and once in
      // the replay. No board failure.
      expect(codes()).toEqual([code, code]);
    },
  );

  it('a later drawing still lands on the rebuilt board, and a seek past a delete of the label agrees too', async () => {
    // 6 the refused connector · 7 s3 · 8 s3b · 9 delete wb_3_label · 10 wb_4 · 11 s4 · 12 s5
    const actions = [
      ...scene(text('wb_3', 420, { x: 300 }), connector('wb_3', { to: 'wb_1' })).slice(0, 8),
      speech('s3b'),
      act('erase', 'wb_delete', { elementId: 'wb_3_label' }),
      text('wb_4', 480),
      speech('s4'),
      speech('s5'),
    ];
    const r = run(actions);
    // Past the delete: the state holds no label any more, and nothing is asked of the draft.
    expect(await r.engine.jumpToAction(12, { autoplay: false })).toBe(true);
    expect(r.record()!.failed).toBeUndefined();
    expect(places(r)).toEqual([...untouched, ['wb_4', 'text', 60, 480]]);
    expect([...r.state()!.live.keys()]).toEqual(['wb_1', 'wb_2', 'wb_3', 'wb_4']);
    // Before the delete: the label is in the state and not on the board.
    expect(await r.engine.jumpToAction(8, { autoplay: false })).toBe(true);
    expect(r.record()!.failed).toBeUndefined();
    expect(places(r)).toEqual(untouched);
    expect([...r.state()!.live.keys()]).toEqual(['wb_1', 'wb_2', 'wb_3', 'wb_3_label']);
    // Playing on from there: s3b is read for 2,000 ms, the delete finds nothing to remove
    // (300 ms), and the drawing lands with its sentence.
    r.engine.continuePlayback();
    await vi.advanceTimersByTimeAsync(2400);
    expect(r.record()!.failed).toBeUndefined();
    expect(places(r)).toEqual([...untouched, ['wb_4', 'text', 60, 480]]);
    expect(codes().filter((code) => String(code).startsWith('WB_PLAYBACK'))).toEqual([]);
  });

  it('a second connector under the id that is drawn, after the refused one: its label is drawn, and the seek agrees', async () => {
    // 6 the refused connector · 7 s3 · 8 the same connector, valid · 9 s4 · 10 s5
    const actions = [
      ...scene(text('wb_3', 420, { x: 300 }), connector('wb_3', { to: 'wb_1' })).slice(0, 8),
      { ...connector('wb_3', { label: 'ثم' }), id: 'b' } as Action,
      speech('s4'),
      speech('s5'),
    ];
    const r = run(actions);
    expect(await r.engine.jumpToAction(10, { autoplay: false })).toBe(true);
    expect(r.record()!.failed).toBeUndefined();
    expect(places(r).map(([id, type]) => [id, type])).toEqual([
      ['wb_1', 'text'],
      ['wb_2', 'text'],
      ['wb_3', 'text'],
      ['wb_3', 'line'],
      ['wb_3_label', 'text'],
    ]);
    expect(r.state()!.unnamed).toHaveLength(2);
  });
});
