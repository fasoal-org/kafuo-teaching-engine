import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The render pre-flight mirrors the validity conditions of the play-time executors as pure
 * predicates (`boardExecutorReplay`, `lecture-board-preflight.ts`). This file holds the
 * two together: the same stored operations go to the real lecture executors
 * (`ActionEngine`, origin `lecture`) and to the predicates, and both must give the same
 * answer for every operation (drawn or skipped, applied or refused) and leave the same
 * drawings on the board.
 *
 * A `wb_refer` has no executor on the legacy runtime, so it is not part of the parity.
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
  WB_PREFLIGHT_TARGET_KIND,
  WB_PREFLIGHT_TARGET_MISSING,
} from '@/lib/server/teaching-package/lecture-board-preflight';
import { useCanvasStore } from '@/lib/store/canvas';
import type { Action } from '@/lib/types/action';

type Stored = Record<string, unknown>;

const stage = { getState: () => ({ stage: null, scenes: [], currentSceneId: null }) };
const LECTURE = { origin: 'lecture' as const, silent: true };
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
};

/** The executors' answer for each operation, and the drawings they leave on the board. */
async function executed(
  actions: readonly Stored[],
): Promise<{ answers: (string | null)[]; elementIds: string[] }> {
  const engine = new ActionEngine(stage as unknown as StageStore);
  const answers: (string | null)[] = [];
  for (const action of actions) {
    mocks.warn.mockClear();
    const before = drawnIds().length;
    await engine.execute(action as unknown as Action, LECTURE);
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

  it('the cases cover every refusal the executors make, and each kind of drawing', async () => {
    const seen = new Set<string>();
    for (const [, actions] of CASES) {
      endLectureBoard();
      openLectureBoard('scene-1');
      const engine = new ActionEngine(stage as unknown as StageStore);
      for (const action of actions) {
        mocks.warn.mockClear();
        await engine.execute(action as unknown as Action, LECTURE);
        for (const call of mocks.warn.mock.calls) seen.add(String(call[0]));
      }
    }
    expect([...seen].filter((code) => code in EXECUTOR_CODES).sort()).toEqual(
      Object.keys(EXECUTOR_CODES).sort(),
    );
  });
});
