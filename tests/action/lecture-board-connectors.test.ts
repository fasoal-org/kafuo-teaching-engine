import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * GTP DG4-L6 (prep §3.2-§3.4, §3.6; W5-5): on the lecture board a connector's endpoints
 * are recomputed from its targets as they are drawn now, its label is an escaped text
 * element it owns, a `wb_transform` changes its drawing in place (animated play only keeps
 * the replaced value for the cross-fade), and a lecture `wb_delete` erases only a drawing
 * on the lecture board (F-DEL-03: the tutor's board is never reached; a missing id is a
 * no-op with WB_DELETE_INVALID).
 */
const mocks = vi.hoisted(() => ({
  warn: vi.fn(),
  tutorDelete: vi.fn(),
  tutorElements: [{ id: 'tutor_1', type: 'text' }],
}));

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ warn: mocks.warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('@/lib/api/stage-api', () => ({
  createStageAPI: () => ({
    whiteboard: {
      get: () => ({ success: true, data: { id: 'wb-1', elements: mocks.tutorElements } }),
      deleteElement: mocks.tutorDelete,
      getElement: (id: string) => ({
        success: true,
        data: mocks.tutorElements.find((element) => element.id === id),
      }),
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
import { useCanvasStore } from '@/lib/store/canvas';
import type { Action } from '@/lib/types/action';

const stage = { getState: () => ({ stage: null, scenes: [], currentSceneId: null }) };
const engine = () => new ActionEngine(stage as unknown as StageStore);
const LECTURE = { origin: 'lecture' as const, silent: true };
const elements = () => useCanvasStore.getState().lectureBoard?.whiteboard.elements ?? [];
const byId = (id: string) =>
  elements().find((element) => element.id === id) as unknown as Record<string, unknown>;

const latex = (id: string, y: number): Action =>
  ({ id: `a-${id}`, type: 'wb_draw_latex', elementId: id, latex: 'x = 1', x: 60, y }) as Action;
const connector = (extra: Record<string, unknown> = {}): Action =>
  ({
    id: 'a-c',
    type: 'wb_draw_line',
    elementId: 'wb_3',
    from: 'wb_1',
    to: 'wb_2',
    startX: 0,
    startY: 0,
    endX: 10,
    endY: 10,
    points: ['', 'arrow'],
    ...extra,
  }) as Action;

describe('lecture connectors and owned erase (DG4-L6)', () => {
  beforeEach(() => {
    endLectureBoard();
    mocks.warn.mockClear();
    mocks.tutorDelete.mockClear();
    openLectureBoard('scene-1');
  });
  afterEach(() => endLectureBoard());

  it('recomputes the endpoints from the drawn (moved) targets and writes the escaped label', async () => {
    const run = engine();
    await run.execute(latex('wb_1', 40), LECTURE);
    await run.execute(latex('wb_2', 120), LECTURE);
    await run.execute(connector({ label: 'a<b' }), LECTURE);
    const line = byId('wb_3');
    // Side route at x = 460 + 12 from y 80 to y 160 (the guard's N-CONN-01 numbers).
    expect(line).toMatchObject({ left: 472, top: 80, start: [0, 0], end: [0, 80] });
    expect(byId('wb_3_label')).toMatchObject({
      type: 'text',
      content: '<p style="font-size: 18px;">a&#60;b</p>',
    });
  });

  it('a connector whose target is not on the board is a no-op with its code', async () => {
    const run = engine();
    await run.execute(latex('wb_1', 40), LECTURE);
    await run.execute(connector(), LECTURE);
    expect(elements().map((element) => element.id)).toEqual(['wb_1']);
    expect(mocks.warn).toHaveBeenCalledWith('WB_CONNECTOR_TARGET_MISSING');
  });

  it('a lecture delete removes its own drawing and a connector with its label', async () => {
    const run = engine();
    await run.execute(latex('wb_1', 40), LECTURE);
    await run.execute(latex('wb_2', 120), LECTURE);
    await run.execute(connector({ label: 'x' }), LECTURE);
    await run.execute({ id: 'd', type: 'wb_delete', elementId: 'wb_3' } as Action, LECTURE);
    expect(elements().map((element) => element.id)).toEqual(['wb_1', 'wb_2']);
    await run.execute({ id: 'd2', type: 'wb_delete', elementId: 'wb_1' } as Action, LECTURE);
    expect(elements().map((element) => element.id)).toEqual(['wb_2']);
    expect(mocks.warn).not.toHaveBeenCalled();
  });

  it('T3: a transform changes the drawing in place; only animated play keeps transformFrom', async () => {
    const run = engine();
    await run.execute(latex('wb_1', 40), LECTURE);
    const before = byId('wb_1');
    const transform = (extra: Record<string, unknown>) =>
      ({ id: 't', type: 'wb_transform', elementId: 'wb_1', ...extra }) as Action;
    await run.execute(transform({ kind: 'representation', latex: '0.75' }), {
      ...LECTURE,
      formation: 'animate',
    });
    const animated = byId('wb_1');
    expect(animated).toMatchObject({ id: 'wb_1', latex: '0.75', left: 60, top: 40 });
    expect(animated.html).not.toBe(before.html);
    expect(animated.transformFrom).toBe(before.html);
    await run.execute(transform({ kind: 'representation', latex: '\\frac{3}{4}' }), LECTURE);
    expect(byId('wb_1')).not.toHaveProperty('transformFrom');
    expect(byId('wb_1').latex).toBe('\\frac{3}{4}');
    await run.execute(transform({ kind: 'geometric', dx: 10, dy: -5 }), LECTURE);
    expect(byId('wb_1')).toMatchObject({ left: 70, top: 35 });
    expect(elements()).toHaveLength(1);
  });

  it('T3: a transform of a missing target is a no-op with its code; the chat engine ignores it', async () => {
    const run = engine();
    await run.execute(latex('wb_1', 40), LECTURE);
    await run.execute(
      { id: 't', type: 'wb_transform', elementId: 'wb_9', kind: 'geometric', dx: 1 } as Action,
      LECTURE,
    );
    expect(mocks.warn).toHaveBeenCalledWith('WB_TRANSFORM_TARGET_MISSING');
    expect(byId('wb_1')).toMatchObject({ left: 60, top: 40 });
  });

  // GT-10 (VIX-08): a connector stays attached when a connected target moves later.
  const move = (elementId: string, dx: number, dy: number): Action =>
    ({
      id: `t-${elementId}`,
      type: 'wb_transform',
      elementId,
      kind: 'geometric',
      dx,
      dy,
    }) as Action;

  it('GT-10: a geometric transform of a connected target moves the connector and its label', async () => {
    const run = engine();
    await run.execute(latex('wb_1', 40), LECTURE);
    await run.execute(latex('wb_2', 120), LECTURE);
    await run.execute(connector({ label: 'r' }), LECTURE);
    // The same geometry a connector drawn after the move gets (the reference).
    const reference = engine();
    endLectureBoard();
    openLectureBoard('scene-1');
    await reference.execute(latex('wb_1', 40), LECTURE);
    await reference.execute(latex('wb_2', 120), LECTURE);
    await reference.execute(move('wb_2', 300, 200), LECTURE);
    await reference.execute(connector({ label: 'r' }), LECTURE);
    const expectedLine = { ...byId('wb_3') };
    const expectedLabel = { ...byId('wb_3_label') };

    endLectureBoard();
    openLectureBoard('scene-1');
    await run.execute(latex('wb_1', 40), LECTURE);
    await run.execute(latex('wb_2', 120), LECTURE);
    await run.execute(connector({ label: 'r' }), LECTURE);
    const before = { ...byId('wb_3') };
    await run.execute(move('wb_2', 300, 200), LECTURE);
    expect(byId('wb_3')).not.toMatchObject({ left: before.left, top: before.top });
    expect(byId('wb_3')).toEqual(expectedLine);
    expect(byId('wb_3_label')).toEqual(expectedLabel);
    // The moved target itself moved; the untouched one did not.
    expect(byId('wb_2')).toMatchObject({ left: 360, top: 320 });
    expect(byId('wb_1')).toMatchObject({ left: 60, top: 40 });
  });

  it('GT-10: the from end follows too, and a content transform keeps the connector where it is', async () => {
    const run = engine();
    await run.execute(latex('wb_1', 40), LECTURE);
    await run.execute(latex('wb_2', 300), LECTURE);
    await run.execute(connector(), LECTURE);
    const drawn = { ...byId('wb_3') };
    await run.execute(
      {
        id: 'r',
        type: 'wb_transform',
        elementId: 'wb_1',
        kind: 'representation',
        latex: 'x=2',
      } as Action,
      LECTURE,
    );
    expect(byId('wb_3')).toEqual(drawn);
    await run.execute(move('wb_1', 0, 100), LECTURE);
    const moved = byId('wb_3') as { top: number };
    expect(moved.top).toBeGreaterThan(drawn.top as number);
  });

  it('GTP V1.1 E7 (WB11, was GT-10 "stays as drawn"): erasing a target erases its connector and label explicitly', async () => {
    const run = engine();
    await run.execute(latex('wb_1', 40), LECTURE);
    await run.execute(latex('wb_2', 300), LECTURE);
    await run.execute(connector({ label: 'r' }), LECTURE);
    await run.execute({ id: 'd', type: 'wb_delete', elementId: 'wb_2' } as Action, LECTURE);
    expect(elements().map((element) => element.id)).toEqual(['wb_1']);
    // A later move of the other target has nothing left to re-route.
    await run.execute(move('wb_1', 0, 50), LECTURE);
    expect(elements().map((element) => element.id)).toEqual(['wb_1']);
    expect(mocks.warn).not.toHaveBeenCalled();
  });

  it('GTP V1.1 E-review: the erase cascade is transitive (a connector bound to a connector)', async () => {
    const run = engine();
    await run.execute(latex('wb_1', 40), LECTURE);
    await run.execute(latex('wb_2', 300), LECTURE);
    await run.execute(connector({ label: 'r' }), LECTURE);
    await run.execute(latex('wb_4', 420), LECTURE);
    await run.execute(
      connector({ id: 'a-c2', elementId: 'wb_5', from: 'wb_3', to: 'wb_4', label: 's' }),
      LECTURE,
    );
    expect(elements().map((element) => element.id)).toContain('wb_5');
    await run.execute({ id: 'd', type: 'wb_delete', elementId: 'wb_1' } as Action, LECTURE);
    expect(elements().map((element) => element.id)).toEqual(['wb_2', 'wb_4']);
    expect(mocks.warn).not.toHaveBeenCalled();
  });

  it('GTP V1.1 E7 (WB07): a connector needs two different targets and a known relation', async () => {
    const run = engine();
    await run.execute(latex('wb_1', 40), LECTURE);
    await run.execute(latex('wb_2', 300), LECTURE);
    await run.execute(connector({ to: 'wb_1' }), LECTURE);
    expect(mocks.warn).toHaveBeenLastCalledWith('WB_CONNECTOR_SELF');
    await run.execute(connector({ relation: 'because-so' }), LECTURE);
    expect(mocks.warn).toHaveBeenLastCalledWith('WB_CONNECTOR_RELATION_UNKNOWN');
    expect(elements().map((element) => element.id)).toEqual(['wb_1', 'wb_2']);
    await run.execute(connector({ relation: 'causal' }), LECTURE);
    expect(elements().map((element) => element.id)).toEqual(['wb_1', 'wb_2', 'wb_3']);
  });

  it('GT-10: moving a connector whose target was erased by an older stage is a plain move', async () => {
    // A connector whose binding names a drawing no longer on the board (no cascade then).
    const run = engine();
    await run.execute(latex('wb_1', 40), LECTURE);
    await run.execute(latex('wb_2', 300), LECTURE);
    await run.execute(connector({ label: 'r' }), LECTURE);
    const drawn = { ...byId('wb_3') };
    const label = { ...byId('wb_3_label') };
    useCanvasStore.setState((state) => ({
      lectureBoard: state.lectureBoard && {
        ...state.lectureBoard,
        whiteboard: {
          ...state.lectureBoard.whiteboard,
          elements: state.lectureBoard.whiteboard.elements.filter((el) => el.id !== 'wb_2'),
        },
      },
    }));
    await run.execute(move('wb_1', 0, 50), LECTURE);
    expect(byId('wb_3')).toEqual(drawn);
    expect(byId('wb_3_label')).toEqual(label);
    await run.execute(move('wb_3', 5, 5), LECTURE);
    expect(byId('wb_3')).toMatchObject({
      left: (drawn.left as number) + 5,
      top: (drawn.top as number) + 5,
    });
    // Its owned label goes with it.
    expect(byId('wb_3_label')).toMatchObject({
      left: (label.left as number) + 5,
      top: (label.top as number) + 5,
    });
  });

  it('F-DEL-03: a lecture delete of a tutor element touches neither board', async () => {
    const run = engine();
    await run.execute(latex('wb_1', 40), LECTURE);
    await run.execute({ id: 'd', type: 'wb_delete', elementId: 'tutor_1' } as Action, LECTURE);
    expect(elements().map((element) => element.id)).toEqual(['wb_1']);
    expect(mocks.tutorDelete).not.toHaveBeenCalled();
    expect(mocks.warn).toHaveBeenCalledWith('WB_DELETE_INVALID');
    // The chat engine (no origin) still deletes on the tutor board, as before.
    useCanvasStore.setState({ whiteboardOpen: true });
    await run.execute({ id: 'd3', type: 'wb_delete', elementId: 'tutor_1' } as Action, {
      silent: true,
    });
    expect(mocks.tutorDelete).toHaveBeenCalledWith('tutor_1', 'wb-1');
  });
});
