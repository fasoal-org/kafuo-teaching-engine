import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The render pre-flight mirrors the validity conditions of the play-time executors as pure
 * predicates (`boardExecutorReplay`, `lecture-board-preflight.ts`). This file holds the
 * two together: the same stored operations go to the real lecture executors
 * (`ActionEngine`, origin `lecture`) and to the predicates, and both must give the same
 * answer for every operation (drawn or skipped, applied or refused) and leave the same
 * drawings on the board.
 *
 * A `wb_refer` is resolved by its executor on the expandable runtime only (on the legacy
 * runtime it does nothing), so the reference cases run on an engine of that runtime.
 */
const mocks = vi.hoisted(() => ({ warn: vi.fn() }));

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ warn: mocks.warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('@/lib/api/stage-api', () => ({
  createStageAPI: () => ({
    whiteboard: {
      get: () => ({ success: true, data: { id: 'wb-1', elements: [] } }),
      deleteElement: vi.fn(),
      getElement: () => ({ success: true, data: undefined }),
    },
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

import type { StageStore } from '@/lib/api/stage-api';
import { ActionEngine } from '@/lib/action/engine';
import { endLectureBoard, openLectureBoard } from '@/lib/action/lecture-board';
import {
  boardExecutorReplay,
  WB_PREFLIGHT_DRAWING_INVALID,
  WB_PREFLIGHT_REFER_MISSING,
  WB_PREFLIGHT_TARGET_KIND,
  WB_PREFLIGHT_TARGET_MISSING,
} from '@/lib/server/teaching-package/lecture-board-preflight';
import { useCanvasStore } from '@/lib/store/canvas';
import type { Action } from '@/lib/types/action';

type Stored = Record<string, unknown>;

const stage = { getState: () => ({ stage: null, scenes: [], currentSceneId: null }) };
const LECTURE = { origin: 'lecture' as const, silent: true };
/** A lecture board operation of the expandable runtime, as the playback engine hands it over. */
const EXPANDABLE = { ...LECTURE, expandable: { format: 'expandable' as const } };

/** An action engine in a board lifetime of the expandable runtime. */
function expandableEngine(): ActionEngine {
  const engine = new ActionEngine(
    stage as unknown as StageStore,
    null,
    null,
    null,
    () => 'expandable',
  );
  engine.beginLectureBoardLifetime();
  return engine;
}
const drawnIds = (): string[] =>
  (useCanvasStore.getState().lectureBoard?.whiteboard.elements ?? []).map((element) => element.id);

/** What each executor's own code means in the pre-flight's terms. */
const EXECUTOR_CODES: Readonly<Record<string, string>> = {
  WB_DRAW_INVALID: WB_PREFLIGHT_DRAWING_INVALID,
  WB_TABLE_INVALID: WB_PREFLIGHT_DRAWING_INVALID,
  WB_CONNECTOR_SELF: WB_PREFLIGHT_DRAWING_INVALID,
  WB_CONNECTOR_RELATION_UNKNOWN: WB_PREFLIGHT_DRAWING_INVALID,
  WB_CONNECTOR_TARGET_MISSING: WB_PREFLIGHT_DRAWING_INVALID,
  WB_DELETE_INVALID: WB_PREFLIGHT_TARGET_MISSING,
  WB_TRANSFORM_TARGET_MISSING: WB_PREFLIGHT_TARGET_MISSING,
  WB_TRANSFORM_INVALID: WB_PREFLIGHT_TARGET_KIND,
  WB_REFER_TARGET_MISSING: WB_PREFLIGHT_REFER_MISSING,
};

/**
 * The executors' answer for each operation, and the drawings they leave on the board.
 * `runtime`: the runtime of the engine the operations are handed to.
 */
async function executed(
  actions: readonly Stored[],
  runtime: 'legacy' | 'expandable' = 'legacy',
): Promise<{ answers: (string | null)[]; elementIds: string[] }> {
  const engine =
    runtime === 'expandable'
      ? expandableEngine()
      : new ActionEngine(stage as unknown as StageStore);
  const options = runtime === 'expandable' ? EXPANDABLE : LECTURE;
  const answers: (string | null)[] = [];
  for (const action of actions) {
    mocks.warn.mockClear();
    const before = drawnIds().length;
    await engine.execute(action as unknown as Action, options);
    const logged = mocks.warn.mock.calls
      .map((call) => String(call[0]))
      .find((code) => code in EXECUTOR_CODES);
    // A drawing an executor leaves out without a code (a text with no content, a table
    // with no column) is skipped all the same.
    const skipped = String(action.type).startsWith('wb_draw_') && drawnIds().length === before;
    answers.push(logged ? EXECUTOR_CODES[logged]! : skipped ? WB_PREFLIGHT_DRAWING_INVALID : null);
  }
  return { answers, elementIds: drawnIds() };
}

/** The predicates' answer for each operation, and the drawings their model holds. */
function predicted(actions: readonly Stored[]): {
  answers: (string | null)[];
  elementIds: string[];
} {
  const replay = boardExecutorReplay(actions);
  return {
    answers: actions.map(
      (_action, index) => replay.refusals.find((refusal) => refusal.index === index)?.code ?? null,
    ),
    elementIds: replay.elementIds,
  };
}

const formula = (id: string, y: number, extra: Stored = {}): Stored => ({
  id: `a-${id}`,
  type: 'wb_draw_latex',
  elementId: id,
  latex: 'x = 1',
  x: 60,
  y,
  ...extra,
});
const text = (id: string, content: unknown, extra: Stored = {}): Stored => ({
  id: `a-${id}`,
  type: 'wb_draw_text',
  elementId: id,
  content,
  x: 60,
  y: 300,
  ...extra,
});
const line = (id: string, extra: Stored = {}): Stored => ({
  id: `a-${id}`,
  type: 'wb_draw_line',
  elementId: id,
  startX: 500,
  startY: 300,
  endX: 700,
  endY: 300,
  ...extra,
});
const table = (id: string, data: unknown, extra: Stored = {}): Stored => ({
  id: `a-${id}`,
  type: 'wb_draw_table',
  elementId: id,
  data,
  x: 500,
  y: 400,
  width: 200,
  height: 80,
  ...extra,
});
const marker = (id: string, extra: Stored = {}): Stored => ({
  id: `a-${id}`,
  type: 'wb_draw_shape',
  elementId: id,
  shape: 'circle',
  x: 800,
  y: 100,
  width: 10,
  height: 10,
  ...extra,
});
const transform = (elementId: unknown, extra: Stored): Stored => ({
  id: `t-${String(elementId)}`,
  type: 'wb_transform',
  elementId,
  ...extra,
});
const erase = (elementId: unknown): Stored => ({
  id: `d-${String(elementId)}`,
  type: 'wb_delete',
  elementId,
});

const CASES: [string, Stored[]][] = [
  [
    'valid drawings of every kind',
    [
      formula('wb_1', 40),
      formula('wb_2', 140, { width: 300, height: 60 }),
      text('wb_3', 'نص'),
      line('wb_4'),
      table('wb_5', [['س', 'ص']]),
      marker('wb_6'),
    ],
  ],
  [
    'texts an executor skips',
    [
      text('wb_1', ''),
      text('wb_2', 7),
      text('wb_3', 'نص', { x: 'left' }),
      text('wb_4', 'نص', { width: Number.NaN }),
      text('wb_5', 'نص', { y: null }),
    ],
  ],
  [
    'formulas, markers and lines an executor skips',
    [
      formula('wb_1', 40, { latex: null }),
      formula('wb_2', 40, { x: undefined }),
      formula('wb_3', 40, { height: Number.POSITIVE_INFINITY }),
      marker('wb_4', { width: undefined }),
      marker('wb_5', { y: Number.NaN }),
      line('wb_6', { endX: Number.POSITIVE_INFINITY }),
      line('wb_7', { startY: undefined }),
      line('wb_8', { width: 'thick' }),
    ],
  ],
  [
    'tables an executor skips',
    [
      table('wb_1', [['a', 'b'], ['c']]),
      table('wb_2', [['a', 2]]),
      table('wb_3', [[]]),
      table('wb_4', []),
      table('wb_5', 'no table'),
      table('wb_6', [['a']], { width: undefined }),
    ],
  ],
  [
    'connectors: a valid one, one to itself, one with an unknown relation, one to a missing drawing',
    [
      formula('wb_1', 40),
      formula('wb_2', 140),
      line('wb_3', { from: 'wb_1', to: 'wb_2', relation: 'causal', label: 'ينتج' }),
      line('wb_4', { from: 'wb_1', to: 'wb_1' }),
      line('wb_5', { from: 'wb_1', to: 'wb_2', relation: 'magic' }),
      line('wb_6', { from: 'wb_1', to: 'wb_9' }),
      line('wb_7', { from: 'wb_3', to: 'wb_2' }),
      line('wb_8', { from: 'wb_1' }),
    ],
  ],
  [
    'a connector to a drawing an executor skipped',
    [formula('wb_1', 40), text('wb_2', ''), line('wb_3', { from: 'wb_1', to: 'wb_2' })],
  ],
  [
    'transforms: a missing target, a moved line, a rewritten formula and text, and results that do not fit',
    [
      formula('wb_1', 40),
      text('wb_2', 'نص'),
      line('wb_3'),
      transform('wb_9', { kind: 'geometric', dx: 5, dy: 5 }),
      transform('wb_3', { kind: 'geometric', dx: 5, dy: 5 }),
      transform('wb_3', { kind: 'geometric', dx: Number.NaN }),
      transform('wb_1', { kind: 'equivalence', latex: 'x = 2' }),
      transform('wb_1', { kind: 'representation', content: 'نص' }),
      transform('wb_2', { kind: 'representation', content: 'نص آخر' }),
      transform('wb_2', { kind: 'equivalence', latex: 'x = 2' }),
      transform('wb_3', { kind: 'equivalence', latex: 'x = 2' }),
      transform('wb_1', { kind: 'geometric', dx: 10, dy: 0 }),
      transform(7, { kind: 'geometric', dx: 1 }),
    ],
  ],
  [
    'deletes: a drawing, the same drawing again, a drawing never drawn, an id that is no string',
    [
      formula('wb_1', 40),
      formula('wb_2', 140),
      erase('wb_1'),
      erase('wb_1'),
      erase('wb_7'),
      erase(7),
    ],
  ],
  [
    'a delete takes the connectors bound to the drawing, those bound to them, and their labels',
    [
      formula('wb_1', 40),
      formula('wb_2', 140),
      formula('wb_3', 240),
      line('wb_4', { from: 'wb_1', to: 'wb_2', label: 'أ' }),
      line('wb_5', { from: 'wb_4', to: 'wb_3', label: 'ب' }),
      erase('wb_1'),
      erase('wb_4'),
      erase('wb_5_label'),
      transform('wb_5', { kind: 'geometric', dx: 1 }),
      line('wb_6', { from: 'wb_2', to: 'wb_3', label: 'ج' }),
      erase('wb_6_label'),
      erase('wb_6_label'),
    ],
  ],
  [
    'a clear empties the board: what was drawn before it is not on it',
    [
      formula('wb_1', 40),
      { id: 'c', type: 'wb_clear' },
      transform('wb_1', { kind: 'equivalence', latex: 'x = 2' }),
      erase('wb_1'),
      formula('wb_1', 40),
      transform('wb_1', { kind: 'equivalence', latex: 'x = 2' }),
    ],
  ],
  [
    'a connector’s label is a text of the board: it can be rewritten, and not given a formula',
    [
      formula('wb_1', 40),
      formula('wb_2', 140),
      line('wb_3', { from: 'wb_1', to: 'wb_2', label: 'ينتج' }),
      transform('wb_3_label', { kind: 'representation', content: 'يساوي' }),
      transform('wb_3_label', { kind: 'equivalence', latex: 'x = 2' }),
    ],
  ],
];

const reference = (id: string, elementIds: unknown): Stored => ({
  id,
  type: 'wb_refer',
  elementIds,
});

/** References, resolved by the executor of the expandable runtime. */
const REFER_CASES: [string, Stored[]][] = [
  [
    'a reference to drawings on the board, one and several, and to the same drawing twice',
    [
      formula('wb_1', 40),
      formula('wb_2', 140),
      reference('r1', ['wb_1']),
      reference('r2', ['wb_2', 'wb_1']),
      reference('r3', ['wb_1', 'wb_1']),
    ],
  ],
  [
    'a reference with no name: an empty list, and no list at all',
    [formula('wb_1', 40), reference('r1', []), reference('r2', undefined), reference('r3', 'wb_1')],
  ],
  [
    'a name no drawing has, a name that is not a minted id, and a name that is no string',
    [
      formula('wb_1', 40),
      reference('r1', ['wb_9']),
      reference('r2', ['wb_1', 'wb_9']),
      reference('r3', ['graph']),
      reference('r4', [7]),
      reference('r5', [null]),
    ],
  ],
  [
    'a connector’s label is on the board and cannot be named: its id is not a minted one',
    [
      formula('wb_1', 40),
      formula('wb_2', 140),
      line('wb_3', { from: 'wb_1', to: 'wb_2', label: 'ينتج' }),
      reference('r1', ['wb_3']),
      reference('r2', ['wb_3_label']),
    ],
  ],
  [
    'a drawing that was erased, a connector erased with it, and a drawing an executor skipped',
    [
      formula('wb_1', 40),
      formula('wb_2', 140),
      line('wb_3', { from: 'wb_1', to: 'wb_2' }),
      text('wb_4', ''),
      erase('wb_1'),
      reference('r1', ['wb_1']),
      reference('r2', ['wb_3']),
      reference('r3', ['wb_4']),
      reference('r4', ['wb_2']),
    ],
  ],
  [
    'a clear empties the board: nothing drawn before it can be named',
    [formula('wb_1', 40), { id: 'c', type: 'wb_clear' }, reference('r1', ['wb_1'])],
  ],
];

describe('the executor predicates of the pre-flight and the real lecture executors', () => {
  beforeEach(() => {
    endLectureBoard();
    mocks.warn.mockClear();
    openLectureBoard('scene-1');
  });
  afterEach(() => endLectureBoard());

  it.each(CASES)('%s', async (_name, actions) => {
    const real = await executed(actions);
    const model = predicted(actions);
    expect(model.answers).toEqual(real.answers);
    expect(model.elementIds).toEqual(real.elementIds);
  });

  it.each(REFER_CASES)('%s', async (_name, actions) => {
    const real = await executed(actions, 'expandable');
    const model = predicted(actions);
    expect(model.answers).toEqual(real.answers);
    expect(model.elementIds).toEqual(real.elementIds);
  });

  it('a reference draws nothing and never opens a board, and on the legacy runtime it is not even resolved', async () => {
    const actions = [formula('wb_1', 40), reference('r1', ['wb_9']), reference('r2', ['wb_1'])];
    // Expandable runtime, the board closed: the reference is resolved against its
    // drawings and the board stays closed.
    endLectureBoard();
    expect((await executed(actions.slice(1), 'expandable')).elementIds).toEqual([]);
    expect(useCanvasStore.getState().lectureBoard).toBeNull();
    // Legacy runtime: nothing is logged, nothing is opened, nothing changes.
    mocks.warn.mockClear();
    const engine = new ActionEngine(stage as unknown as StageStore);
    await engine.execute(actions[1] as unknown as Action, LECTURE);
    await engine.execute(actions[1] as unknown as Action, EXPANDABLE);
    expect(mocks.warn).not.toHaveBeenCalled();
    expect(useCanvasStore.getState().lectureBoard).toBeNull();
    // The chat engine (no lecture origin) does nothing with it either.
    await expandableEngine().execute(actions[1] as unknown as Action, { silent: true });
    expect(mocks.warn).not.toHaveBeenCalled();
    expect(useCanvasStore.getState().whiteboardOpen).toBe(false);
  });

  it('the cases cover every refusal the executors make, and each kind of drawing', async () => {
    const seen = new Set<string>();
    for (const [cases, runtime] of [
      [CASES, 'legacy'],
      [REFER_CASES, 'expandable'],
    ] as const) {
      for (const [, actions] of cases) {
        endLectureBoard();
        openLectureBoard('scene-1');
        const engine =
          runtime === 'expandable'
            ? expandableEngine()
            : new ActionEngine(stage as unknown as StageStore);
        for (const action of actions) {
          mocks.warn.mockClear();
          await engine.execute(
            action as unknown as Action,
            runtime === 'expandable' ? EXPANDABLE : LECTURE,
          );
          for (const call of mocks.warn.mock.calls) seen.add(String(call[0]));
        }
      }
    }
    expect([...seen].filter((code) => code in EXECUTOR_CODES).sort()).toEqual(
      Object.keys(EXECUTOR_CODES).sort(),
    );
  });
});
