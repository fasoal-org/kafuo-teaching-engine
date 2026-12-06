/**
 * GTP DG4-L1 (d-14, d-12; lead R-310 Q1–Q3): the lecture board validation screen. On the
 * checked board (g5.v16) a failing board is stripped with its speech kept and recorded; an
 * unverifiable board is kept and flagged; a guard strip records codes only; slide LaTeX is
 * flagged, never stripped. Any other version only logs a code. Logs never carry board text.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const logs = vi.hoisted(() => ({ warn: [] as string[] }));
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: (message: string) => logs.warn.push(message),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

import type { Action } from '@openmaic/dsl';
import { normalizeLectureBoard } from '@openmaic/generation';

import {
  fitFormationToSpeech,
  screenLectureBoardValidation,
} from '@/lib/server/teaching-package/lecture-board-validation-screen';
import type { SceneVisualValidation } from '@/lib/types/stage';
import { withoutLectureBoard } from '@/lib/whiteboard/lecture-board-delivery';

import { boardInputOf, fixture } from './visual-validation/fixture-loader';

const sceneOf = (id: string) => {
  const entry = fixture(id);
  return {
    scene: {
      id: 'scene-1',
      content: { type: 'slide', elements: entry.slideElements ?? [] },
      actions: boardInputOf(entry) as unknown[],
    } as {
      id: string;
      content: unknown;
      actions: unknown[];
      visualValidation?: SceneVisualValidation;
    },
    ctx: { sourceTexts: entry.source ?? [], subjectCode: entry.subject },
  };
};
const speechOf = (actions: unknown[]) =>
  actions.filter((action) => (action as { type: string }).type === 'speech');
const boardOf = (actions: unknown[]) =>
  actions.filter((action) => (action as { type: string }).type.startsWith('wb_'));

beforeEach(() => {
  logs.warn = [];
});

describe('enforce (g5.v16 checked board)', () => {
  it('a failing board is stripped, its speech kept, and the verdict recorded', () => {
    const { scene, ctx } = sceneOf('F-EQ-01');
    const speech = speechOf(scene.actions);
    const board = boardOf(scene.actions);
    expect(board.length).toBeGreaterThan(0);
    expect(screenLectureBoardValidation(scene, { ...ctx, mode: 'enforce' })).toBe('stripped');
    expect(boardOf(scene.actions)).toEqual([]);
    expect(speechOf(scene.actions)).toEqual(speech);
    expect(scene.visualValidation).toMatchObject({
      board: { outcome: 'stripped', validator: 'dg4-wp1@1', removed: board },
    });
    expect((scene.visualValidation as { board: { codes: string[] } }).board.codes).toContain(
      'WB_STEP_NOT_EQUIVALENT',
    );
  });

  it('an unverifiable board is kept and flagged', () => {
    const { scene, ctx } = sceneOf('U-EQ-01');
    const before = scene.actions;
    expect(screenLectureBoardValidation(scene, { ...ctx, mode: 'enforce' })).toBe('unverified');
    expect(scene.actions).toBe(before);
    expect(scene.visualValidation).toMatchObject({ board: { outcome: 'unverified' } });
  });

  it('a passing board is left untouched and unrecorded', () => {
    const { scene, ctx } = sceneOf('N-EQ-01');
    const before = scene.actions;
    expect(screenLectureBoardValidation(scene, { ...ctx, mode: 'enforce' })).toBe('pass');
    expect(scene.actions).toBe(before);
    expect(scene.visualValidation).toBeUndefined();
  });

  it('a guard strip records its codes only (no removed drawings, Q1)', () => {
    const scene = { actions: [{ type: 'speech', text: 'نشرح' }], content: { elements: [] } } as {
      actions: unknown[];
      content: unknown;
      visualValidation?: SceneVisualValidation;
    };
    expect(
      screenLectureBoardValidation(scene, {
        mode: 'enforce',
        sourceTexts: [],
        guardFindings: { codes: ['WB_GUARD_STEP_TOO_LONG'] },
      }),
    ).toBe('guard-stripped');
    expect(scene.visualValidation).toEqual({
      board: { outcome: 'stripped', codes: ['WB_GUARD_STEP_TOO_LONG'], validator: 'dg4-wp1@1' },
    });
  });

  it('a clean retry (empty guard codes) records no guard strip', () => {
    const scene = { actions: [{ type: 'speech', text: 'نشرح' }], content: { elements: [] } } as {
      actions: unknown[];
      content: unknown;
      visualValidation?: SceneVisualValidation;
    };
    expect(
      screenLectureBoardValidation(scene, {
        mode: 'enforce',
        sourceTexts: [],
        guardFindings: { codes: [] },
      }),
    ).toBe('pass');
    expect(scene.visualValidation).toBeUndefined();
  });

  it('slide LaTeX is flagged, never stripped (Q3)', () => {
    const scene = {
      actions: [{ type: 'speech', text: 'نشرح' }],
      content: { elements: [{ id: 'e1', type: 'latex', latex: '\\frac{1}{' }] },
    } as {
      actions: unknown[];
      content: { elements: unknown[] };
      visualValidation?: SceneVisualValidation;
    };
    const elements = scene.content.elements;
    screenLectureBoardValidation(scene, { mode: 'enforce', sourceTexts: [] });
    expect(scene.content.elements).toBe(elements);
    expect(scene.visualValidation).toMatchObject({ slideLatex: { elementIds: ['e1'] } });
  });

  it('logs carry codes only, never board text', () => {
    const { scene, ctx } = sceneOf('F-EQ-01');
    const texts = boardOf(scene.actions).flatMap((action) =>
      Object.values(action as Record<string, unknown>).filter(
        (value): value is string => typeof value === 'string' && value.length > 3,
      ),
    );
    screenLectureBoardValidation(scene, { ...ctx, mode: 'enforce' });
    for (const line of logs.warn) {
      for (const text of texts.filter((t) => !t.startsWith('wb_') && !/^a\d+$/.test(t))) {
        expect(line).not.toContain(text);
      }
    }
  });
});

describe('warn-only (every other governed board scene)', () => {
  it('a failing board is unchanged, with a would-fail code in the log', () => {
    const { scene, ctx } = sceneOf('F-EQ-01');
    const snapshot = structuredClone(scene);
    expect(screenLectureBoardValidation(scene, { ...ctx, mode: 'warn-only' })).toBe('warned');
    expect(scene).toEqual(snapshot);
    expect(logs.warn.some((line) => line.startsWith('WB_VALIDATION_WOULD_FAIL codes='))).toBe(true);
  });

  it('a scene with no wb_* action is skipped (no slide LaTeX check)', () => {
    const scene = {
      actions: [{ type: 'speech', text: 'x' }],
      content: { elements: [{ id: 'e1', type: 'latex', latex: '\\frac{1}{' }] },
    };
    expect(screenLectureBoardValidation(scene, { mode: 'warn-only', sourceTexts: [] })).toBe(
      'skipped',
    );
    expect(scene).not.toHaveProperty('visualValidation');
  });
});

describe('GTP DG4-L5 (W2-2): the formation fit rule and V10 diagram order', () => {
  const formedOf = (actions: unknown[]) =>
    actions
      .filter((action) => (action as { type: string }).type === 'wb_draw_latex')
      .map((action) => 'formation' in (action as object));

  it('F-FORM-05: formation goes from the last drawing first; the drawings and speech stay', () => {
    const { scene, ctx } = sceneOf('F-FORM-05');
    const before = scene.actions;
    expect(formedOf(scene.actions)).toEqual([true, true, true]);
    const outcome = screenLectureBoardValidation(scene, { ...ctx, mode: 'enforce' });
    expect(outcome).not.toBe('stripped');
    // «نطرح.» is floored at 2000 ms. The board time (first landing → last formed) goes
    // 7400 → 6000 → 3900 → 1800: all three go (3, then 2, then 1 at the provisional 700 ms).
    expect(formedOf(scene.actions)).toEqual([false, false, false]);
    expect(scene.actions).toHaveLength(before.length);
    expect(speechOf(scene.actions)).toEqual(speechOf(before));
    expect(logs.warn).toContain('WB_FORMATION_TOO_LONG drops=3');
    // Log only: never a recorded code or a gate warning.
    expect(JSON.stringify(scene.visualValidation ?? {})).not.toContain('WB_FORMATION');
  });

  it('F-FORM-05 with a longer speech: drawing 3, then 2, until the step fits', () => {
    const { scene, ctx } = sceneOf('F-FORM-05');
    const words = Array.from({ length: 20 }, (_, i) => `w${i}`).join(' '); // 4800 ms
    scene.actions = scene.actions.map((action) =>
      (action as { type: string }).type === 'speech' &&
      (action as { text: string }).text === 'نطرح.'
        ? { ...(action as object), text: words }
        : action,
    );
    screenLectureBoardValidation(scene, { ...ctx, mode: 'enforce' });
    // 7400 → 6000 (drawing 3) → 3900 (drawing 2) ≤ 4800: drawing 1 keeps its formation.
    expect(formedOf(scene.actions)).toEqual([true, false, false]);
    expect(logs.warn).toContain('WB_FORMATION_TOO_LONG drops=2');
  });

  it('a transform in the step counts like a drawing (GTP DG4-L6 fix: as playback staggers it)', () => {
    const formed = {
      id: 'f',
      type: 'wb_draw_latex',
      elementId: 'wb_1',
      latex: '2x + 4 = 10',
      x: 60,
      y: 40,
      formation: { parts: ['2x + 4', '=', '10'], partMs: 700 },
    };
    const transform = { id: 't', type: 'wb_transform', elementId: 'wb_1', kind: 'equivalence' };
    const { actions, dropped } = fitFormationToSpeech([
      formed,
      transform,
      { id: 's', type: 'speech', text: 'نطرح.' },
    ] as never[]);
    // 1400 alone fits the 2000 ms floor; 1400 + 900 (the transform lands after the
    // formula has formed) does not.
    expect(dropped).toBe(1);
    expect(actions[0]).not.toHaveProperty('formation');
    expect(actions[1]).toBe(transform);
  });

  it('a step that fits keeps its formation and the same list', () => {
    const { scene, ctx } = sceneOf('N-FORM-01');
    const before = scene.actions;
    screenLectureBoardValidation(scene, { ...ctx, mode: 'enforce' });
    expect(logs.warn.filter((line) => line.startsWith('WB_FORMATION'))).toEqual([]);
    expect(scene.actions).toBe(before);
  });

  it('warn-only never changes formation', () => {
    const { scene, ctx } = sceneOf('F-FORM-05');
    const before = scene.actions;
    screenLectureBoardValidation(scene, { ...ctx, mode: 'warn-only' });
    expect(scene.actions).toBe(before);
    expect(formedOf(scene.actions)).toEqual([true, true, true]);
  });

  it('F-ORDER-01: a point drawn before both axes is kept and flagged WB_DIAGRAM_ORDER', () => {
    const { scene, ctx } = sceneOf('F-ORDER-01');
    const board = boardOf(scene.actions);
    expect(screenLectureBoardValidation(scene, { ...ctx, mode: 'enforce' })).toBe('unverified');
    expect(boardOf(scene.actions)).toEqual(board);
    expect((scene.visualValidation as { board: { codes: string[] } }).board.codes).toContain(
      'WB_DIAGRAM_ORDER',
    );
  });
});

describe('GTP DG4-L6: guarded WP5 boards through the screen', () => {
  const guarded = (id: string) => {
    const { scene, ctx } = sceneOf(id);
    scene.actions = normalizeLectureBoard(scene.actions as Action[], {
      eligible: true,
      profile: 'g5.v16',
    });
    return { scene, ctx };
  };

  it.each([
    ['F-TR-01', 'stripped', 'WB_TRANSFORM_NOT_EQUIVALENT'],
    ['U-TR-01', 'unverified', 'WB_TRANSFORM_UNVERIFIED'],
    ['F-TR-02', 'stripped', 'WB_APPROX_OUT_OF_TOLERANCE'],
    ['F-TR-03', 'stripped', 'WB_TRANSFORM_TARGET_KIND'],
  ])('T3 %s: the guarded transform is judged by its kind rule (%s)', (id, outcome, code) => {
    const { scene, ctx } = guarded(id);
    const speech = speechOf(scene.actions);
    expect(
      boardOf(scene.actions).some((a) => (a as { type: string }).type === 'wb_transform'),
    ).toBe(true);
    expect(screenLectureBoardValidation(scene, { ...ctx, mode: 'enforce' })).toBe(outcome);
    expect((scene.visualValidation as { board: { codes: string[] } }).board.codes).toContain(code);
    expect(speechOf(scene.actions)).toEqual(speech);
    // Delivery (d-12): a learner read and the export carry no wb_transform.
    expect(JSON.stringify(withoutLectureBoard(scene))).not.toContain('wb_transform');
  });

  /**
   * GTP V1.1 E-review M2: the guarded F-REG-01 (scales 30 and 40) with axis labels written
   * in its board phase (before its `wb_clear`) at each axis's far end.
   */
  const labelledCompare = (right: [string, string], left: [string, string]) => {
    const { scene, ctx } = guarded('F-REG-01');
    const label = (elementId: string, content: string, x: number, y: number, region: string) => ({
      type: 'wb_draw_text',
      elementId,
      region,
      content,
      x,
      y,
      width: 80,
      height: 30,
      fontSize: 20,
    });
    const clear = scene.actions.findIndex(
      (action) => (action as { type: string }).type === 'wb_clear',
    );
    scene.actions.splice(
      clear,
      0,
      label('rx', right[0], 930, 490, 'compare_right'),
      label('ry', right[1], 570, 90, 'compare_right'),
      label('lx', left[0], 450, 490, 'compare_left'),
      label('ly', left[1], 110, 90, 'compare_left'),
    );
    return { scene, ctx };
  };

  it('M2: F-REG-01 on a confirmed same basis (t, x in s, m / ث, م): the scale mismatch blocks', () => {
    const { scene, ctx } = labelledCompare(['t (ث)', 'x (م)'], ['t (s)', 'x (m)']);
    expect(screenLectureBoardValidation(scene, { ...ctx, mode: 'enforce' })).toBe('stripped');
    expect((scene.visualValidation as { board: { codes: string[] } }).board.codes).toContain(
      'WB_COMPARE_SCALE_MISMATCH',
    );
  });

  it('M2: F-REG-01 as authored (no axis labels): the scale difference is kept for review', () => {
    const { scene, ctx } = guarded('F-REG-01');
    const board = boardOf(scene.actions);
    expect(screenLectureBoardValidation(scene, { ...ctx, mode: 'enforce' })).toBe('unverified');
    expect(boardOf(scene.actions)).toEqual(board);
    expect((scene.visualValidation as { board: { codes: string[] } }).board.codes).toContain(
      'WB_COMPARE_SCALE_UNCONFIRMED',
    );
  });

  it.each([
    ['x–t beside v–t', ['t (s)', 'x (m)'], ['t (s)', 'v (m/s)']],
    ['f beside f′', ['x', 'f'], ['x', 'f′']],
  ] as const)('M2: %s is never stripped', (_, right, left) => {
    const { scene, ctx } = labelledCompare([...right], [...left]);
    expect(screenLectureBoardValidation(scene, { ...ctx, mode: 'enforce' })).not.toBe('stripped');
    expect((scene.visualValidation as { board: { codes: string[] } }).board.codes).toContain(
      'WB_COMPARE_LABEL_MISMATCH',
    );
  });

  it.each([['F-REG-02', 'WB_COMPARE_UNPAIRED']])(
    'T4 %s: V11 %s blocks on g5.v16 (GTP V1.1 E5 WB09): the board is stripped, the speech kept',
    (id, code) => {
      const { scene, ctx } = guarded(id);
      const board = boardOf(scene.actions);
      const speech = speechOf(scene.actions);
      expect(board.some((a) => 'region' in (a as object))).toBe(true);
      expect(screenLectureBoardValidation(scene, { ...ctx, mode: 'enforce' })).toBe('stripped');
      expect(boardOf(scene.actions)).toEqual([]);
      expect(speechOf(scene.actions)).toEqual(speech);
      expect((scene.visualValidation as { board: { codes: string[] } }).board.codes).toContain(
        code,
      );
    },
  );

  it.each([
    ['F-REG-01', 'WB_COMPARE_SCALE_MISMATCH'],
    ['F-REG-02', 'WB_COMPARE_UNPAIRED'],
  ])('T4 %s: warn-only (pinned versions) keeps the comparison and logs %s', (id, code) => {
    const { scene, ctx } = guarded(id);
    const before = scene.actions;
    expect(screenLectureBoardValidation(scene, { ...ctx, mode: 'warn-only' })).toBe('warned');
    expect(scene.actions).toBe(before);
    expect(scene.visualValidation).toBeUndefined();
    expect(logs.warn.join('\n')).toContain(code);
  });

  it.each(['N-CONN-01', 'N-DEL-01', 'N-TR-01', 'N-REG-01', 'F-REG-03'])(
    '%s: the guarded board passes and is kept',
    (id) => {
      const { scene, ctx } = guarded(id);
      const board = boardOf(scene.actions);
      expect(board.length).toBeGreaterThan(0);
      expect(screenLectureBoardValidation(scene, { ...ctx, mode: 'enforce' })).toBe('pass');
      expect(boardOf(scene.actions)).toEqual(board);
    },
  );
});

describe('GTP V1.1 E5/E6 WB10: layout overlap on the board as it stands at each cursor', () => {
  const line = (elementId: string, content: string, x: number, y: number) => ({
    type: 'wb_draw_text',
    elementId,
    content,
    x,
    y,
    width: 300,
    height: 60,
    fontSize: 24,
  });
  /** wb_1 is erased before wb_2 is written in its place: never both on the board. */
  const reused = () => ({
    id: 'scene-1',
    content: { type: 'slide', elements: [] },
    actions: [
      { type: 'speech', text: 'نبدأ.' },
      { type: 'wb_open' },
      line('wb_1', 'السطر الأول', 60, 40),
      { type: 'speech', text: 'هذا السطر الأول.' },
      { type: 'wb_delete', elementId: 'wb_1' },
      line('wb_2', 'السطر الثاني', 60, 40),
      { type: 'speech', text: 'نكتب مكانه السطر الثاني.' },
      { type: 'wb_close' },
    ] as unknown[],
    visualValidation: undefined as SceneVisualValidation | undefined,
  });
  const ctx = { sourceTexts: [], subjectCode: 'MATH' };

  it('enforce: a line written where an erased one stood is not an overlap', () => {
    const scene = reused();
    const board = boardOf(scene.actions);
    expect(screenLectureBoardValidation(scene, { ...ctx, mode: 'enforce' })).toBe('pass');
    expect(boardOf(scene.actions)).toEqual(board);
    expect(scene.visualValidation).toBeUndefined();
  });

  it('enforce: two lines on the board together in one place still fail', () => {
    const scene = reused();
    scene.actions = scene.actions.filter(
      (action) => (action as { type: string }).type !== 'wb_delete',
    );
    expect(screenLectureBoardValidation(scene, { ...ctx, mode: 'enforce' })).toBe('stripped');
    expect((scene.visualValidation as { board: { codes: string[] } }).board.codes).toContain(
      'WB_LAYOUT_OVERLAP',
    );
  });

  it('warn-only (pinned versions) keeps the whole-phase check: logged, nothing changed', () => {
    const scene = reused();
    const before = scene.actions;
    expect(screenLectureBoardValidation(scene, { ...ctx, mode: 'warn-only' })).toBe('warned');
    expect(scene.actions).toBe(before);
    expect(logs.warn.join('\n')).toContain('WB_LAYOUT_OVERLAP');
  });
});

describe('learner delivery and export drop the verdict (d-12)', () => {
  it('withoutLectureBoard removes wb_* and visualValidation; a plain scene is the same object', () => {
    const scene = {
      id: 's',
      actions: [{ type: 'speech' }, { type: 'wb_open' }],
      visualValidation: { board: { outcome: 'unverified', codes: [], validator: 'x' } },
    };
    const delivered = withoutLectureBoard(scene) as Record<string, unknown>;
    expect(delivered).not.toHaveProperty('visualValidation');
    expect(delivered.actions).toEqual([{ type: 'speech' }]);
    const plain = { id: 'p', actions: [{ type: 'speech' }] };
    expect(withoutLectureBoard(plain)).toBe(plain);
    const verdictOnly = { id: 'v', actions: [{ type: 'speech' }], visualValidation: {} };
    expect(withoutLectureBoard(verdictOnly)).toEqual({ id: 'v', actions: [{ type: 'speech' }] });
  });
});

describe('the three generation sites run the screen after the sacred screen', () => {
  it('full generation, regenerate and insert: sacred screen first, then validation, governed only', () => {
    for (const file of [
      'lib/server/classroom-generation.ts',
      'lib/server/teaching-package/regenerate-one-scene.ts',
      'lib/server/teaching-package/insert-one-scene.ts',
    ]) {
      const source = readFileSync(join(process.cwd(), file), 'utf8');
      const sacred = source.indexOf('screenLectureBoardSacredText(');
      const validation = source.indexOf('screenLectureBoardValidation(');
      expect(sacred, file).toBeGreaterThan(0);
      expect(validation, file).toBeGreaterThan(sacred);
      expect(source.slice(sacred, validation), file).toMatch(/if \(input\.governed\)/);
      expect(source.slice(validation, validation + 200), file).toMatch(
        /isBoardV16Model|checkedBoard/,
      );
    }
  });
});
