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
  BOARD_VALIDATOR_ID,
  fitFormationToSpeech,
  screenLectureBoardValidation,
  type LectureBoardScreenReport,
} from '@/lib/server/teaching-package/lecture-board-validation-screen';
import { sceneToReviewSlide } from '@/lib/server/teaching-package/package-review-input';
import { renderSlidesBlock } from '@/lib/server/teaching-package/package-review-prompt';
import { jsonSafe } from '@/lib/server/teaching-package/visual-validation/json-safe';
import type { AppScene } from '@/lib/types/stage';

// The storage layer's own plain-JSON check (read-only): what refused lesson 214's save.
import { assertJsonValue } from '../../packages/@openmaic/storage/src/runtime/json-value';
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
  // Owner, 8 Dec 2026 (responsibility separation). Before: F-EQ-01 lost its wrong step
  // (`partial`), F-EQ-04 lost its whole board (`stripped`), U-EQ-01 was flagged `unverified`.
  // A wrong step, a wrong rounding and an unreadable step are what the board TEACHES: the
  // Academic Checker judges them, on the board exactly as it was written.
  it.each([
    ['F-EQ-01', 'a step that is not equivalent to the line before it'],
    ['F-EQ-04', 'a rounded value out of tolerance'],
    ['U-EQ-01', 'a step that cannot be verified'],
  ])('%s (%s) is the Academic Checker’s: the board is left as written, unrecorded', (id) => {
    const { scene, ctx } = sceneOf(id);
    const before = scene.actions;
    const copy = JSON.parse(JSON.stringify(before)) as unknown[];
    expect(screenLectureBoardValidation(scene, { ...ctx, mode: 'enforce' })).toBe('pass');
    expect(scene.actions).toBe(before);
    expect(scene.actions).toEqual(copy);
    expect(scene.visualValidation).toBeUndefined();
  });

  it('an unexpected screen error never fails the lesson and never costs the board: kept, recorded as not checked', () => {
    const { scene, ctx } = sceneOf('N-EQ-01');
    const before = scene.actions;
    const board = boardOf(scene.actions);
    const drawing = scene.actions.find(
      (action) => (action as { type: string }).type === 'wb_draw_latex',
    ) as object;
    Object.defineProperty(drawing, 'latex', {
      enumerable: true,
      get() {
        throw new Error('unexpected');
      },
    });
    expect(screenLectureBoardValidation(scene, { ...ctx, mode: 'enforce' })).toBe('unverified');
    expect(scene.actions).toBe(before);
    expect(boardOf(scene.actions)).toEqual(board);
    expect(scene.visualValidation?.board).toEqual({
      outcome: 'unverified',
      codes: ['WB_SCREEN_INTERNAL'],
      validator: BOARD_VALIDATOR_ID,
    });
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
      board: {
        outcome: 'stripped',
        codes: ['WB_GUARD_STEP_TOO_LONG'],
        validator: BOARD_VALIDATOR_ID,
      },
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

  // Owner, 8 Dec 2026 (responsibility separation). Whether the RESULT of a transform is
  // right (equivalent, rounded well) is the Academic Checker's: no finding here, and the
  // writer's transform stays. Before: F-TR-01 and F-TR-02 lost their transform (`partial`)
  // and U-TR-01 was `unverified`.
  it.each(['F-TR-01', 'U-TR-01', 'F-TR-02'])(
    'T3 %s: the result of a transform is the Academic Checker’s; the transform stays',
    (id) => {
      const { scene, ctx } = guarded(id);
      const before = scene.actions;
      const copy = JSON.parse(JSON.stringify(before)) as unknown[];
      expect(boardOf(before).map((a) => (a as { type: string }).type)).toContain('wb_transform');
      expect(screenLectureBoardValidation(scene, { ...ctx, mode: 'enforce' })).toBe('pass');
      expect(scene.actions).toBe(before);
      expect(scene.actions).toEqual(copy);
      // Vertical expandable whiteboard, P2c: the guard stores a group id on every drawing, so
      // the guarded board is in the expandable format and the screen records its standalone
      // state (was: nothing recorded at all). A formula and a transform: `unknown`. The board
      // itself has no record: its outcome is still `pass`. The digest covers the action ids,
      // which the guard mints at random, so only its form is stated.
      expect(scene.visualValidation).toEqual({
        boardStandalone: {
          state: 'unknown',
          codes: ['WB_STANDALONE_NOT_TEXT_ONLY', 'WB_STANDALONE_BOARD_CHANGES'],
          inputDigest: expect.stringMatching(/^[\w-]{22}$/),
        },
      });
      // Delivery (d-12): a learner read and the export carry no wb_transform.
      expect(JSON.stringify(withoutLectureBoard(scene))).not.toContain('wb_transform');
    },
  );

  // Whether the player can APPLY a transform is the Whiteboard Checker's. Owner's ruling,
  // 8 Dec 2026: it removes nothing. The transform whose kind does not fit its target stays
  // as written and the board is flagged (before: the transform was removed, `partial`).
  it('T3 F-TR-03: a transform the player cannot apply stays on the board, flagged', () => {
    const { scene, ctx } = guarded('F-TR-03');
    const before = scene.actions;
    const copy = JSON.parse(JSON.stringify(before)) as unknown[];
    expect(screenLectureBoardValidation(scene, { ...ctx, mode: 'enforce' })).toBe('flagged');
    expect(scene.actions).toBe(before);
    expect(scene.actions).toEqual(copy);
    expect(scene.visualValidation!.board!.codes).toEqual(['WB_TRANSFORM_TARGET_KIND']);
    expect(scene.visualValidation!.board!.evidence).toMatchObject([
      {
        source: 'validator',
        code: 'WB_TRANSFORM_TARGET_KIND',
        actionType: 'wb_transform',
        outcome: 'kept-flagged',
        revalidation: 'fail',
      },
    ]);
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

  // Owner's ruling, 8 Dec 2026: this screen removes nothing. Before (WB09/E5): stripped.
  it('M2: F-REG-01 on a confirmed same basis (t, x in s, m / ث, م): the scale mismatch is a fault, flagged, the board kept', () => {
    const { scene, ctx } = labelledCompare(['t (ث)', 'x (م)'], ['t (s)', 'x (m)']);
    const before = scene.actions;
    expect(screenLectureBoardValidation(scene, { ...ctx, mode: 'enforce' })).toBe('flagged');
    expect(scene.actions).toBe(before);
    expect((scene.visualValidation as { board: { codes: string[] } }).board.codes).toContain(
      'WB_COMPARE_SCALE_MISMATCH',
    );
    expect(scene.visualValidation!.board).not.toHaveProperty('removed');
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
    // Owner's ruling, 8 Dec 2026: this screen removes nothing. Before (WB09/E5): stripped.
    'T4 %s: V11 %s is a fault on g5.v16: the board is flagged and kept, the speech kept',
    (id, code) => {
      const { scene, ctx } = guarded(id);
      const before = scene.actions;
      const board = boardOf(scene.actions);
      const speech = speechOf(scene.actions);
      expect(board.some((a) => 'region' in (a as object))).toBe(true);
      expect(screenLectureBoardValidation(scene, { ...ctx, mode: 'enforce' })).toBe('flagged');
      expect(scene.actions).toBe(before);
      expect(boardOf(scene.actions)).toEqual(board);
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

  it.each(['N-CONN-01', 'N-TR-01', 'N-REG-01', 'F-REG-03'])(
    '%s: the guarded board passes and is kept',
    (id) => {
      const { scene, ctx } = guarded(id);
      const board = boardOf(scene.actions);
      expect(board.length).toBeGreaterThan(0);
      expect(screenLectureBoardValidation(scene, { ...ctx, mode: 'enforce' })).toBe('pass');
      expect(boardOf(scene.actions)).toEqual(board);
    },
  );

  // Vertical expandable whiteboard, P2c (was: "N-DEL-01: the guarded board passes and is
  // kept"). The guarded board is in the expandable format now, so the checker's occlusion
  // walk reads it. On this valid graph the two red lines of the slope triangle each run
  // exactly 8 units inside the ink of the label `(0، 8)` (x 575–695, y 225–265; its ink
  // starts at x 583 and y 233, and a line 2 wide counts from 1 outside it): the line y 240,
  // x 560–590, from x 582 to x 590, and the line x 590, up from y 240, from y 232 to y 240.
  // The shared predicate is inclusive at 8, so both pairs are material: the board is kept
  // as written and flagged. The guard reports the same two pairs (`layout.label-no-room`).
  // Recorded for the owner: the threshold, or the fixture's geometry.
  it('N-DEL-01: the slope triangle runs exactly 8 units through its label; the guarded board is kept and flagged', () => {
    const { scene, ctx } = guarded('N-DEL-01');
    const board = boardOf(scene.actions);
    expect(board.length).toBeGreaterThan(0);
    expect(screenLectureBoardValidation(scene, { ...ctx, mode: 'enforce' })).toBe('flagged');
    expect(boardOf(scene.actions)).toEqual(board);
    expect(scene.visualValidation!.board).toMatchObject({
      outcome: 'flagged',
      codes: ['WB_LAYOUT_OCCLUSION'],
    });
    expect(
      scene.visualValidation!.board!.evidence!.map((entry) => [
        entry.source,
        entry.code,
        entry.rule,
        entry.elementId,
        entry.outcome,
        entry.pair,
      ]),
    ).toEqual([
      [
        'validator',
        'WB_LAYOUT_OCCLUSION',
        'occlusion.stroke-box',
        'wb_8',
        'kept-flagged',
        { with: 'wb_5', predicate: 'stroke-box', measure: 8 },
      ],
      [
        'validator',
        'WB_LAYOUT_OCCLUSION',
        'occlusion.stroke-box',
        'wb_9',
        'kept-flagged',
        { with: 'wb_5', predicate: 'stroke-box', measure: 8 },
      ],
    ]);
  });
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

  it('enforce: two lines on the board together in one place are still found; the board is kept and flagged', () => {
    // Owner, 7 Dec 2026: an overlap is how the board looks, not what it teaches. It was a
    // whole-board strip before; now the board stays and a person is asked to look.
    const scene = reused();
    scene.actions = scene.actions.filter(
      (action) => (action as { type: string }).type !== 'wb_delete',
    );
    const board = boardOf(scene.actions);
    expect(screenLectureBoardValidation(scene, { ...ctx, mode: 'enforce' })).toBe('flagged');
    expect(boardOf(scene.actions)).toEqual(board);
    expect(scene.visualValidation!.board).toMatchObject({
      outcome: 'flagged',
      codes: ['WB_LAYOUT_OVERLAP'],
      evidence: [
        { code: 'WB_LAYOUT_OVERLAP', elementId: 'wb_1', outcome: 'kept-flagged' },
        { code: 'WB_LAYOUT_OVERLAP', elementId: 'wb_2', outcome: 'kept-flagged' },
      ],
    });
  });

  it('warn-only (pinned versions) keeps the whole-phase check: logged, nothing changed', () => {
    const scene = reused();
    const before = scene.actions;
    expect(screenLectureBoardValidation(scene, { ...ctx, mode: 'warn-only' })).toBe('warned');
    expect(scene.actions).toBe(before);
    expect(logs.warn.join('\n')).toContain('WB_LAYOUT_OVERLAP');
  });
});

describe('owner, 8 Dec 2026: the screen changes and removes nothing on a board (enforce only)', () => {
  type TestScene = {
    id: string;
    content: unknown;
    actions: unknown[];
    visualValidation?: SceneVisualValidation;
  };
  const say = (id: string, text = 'نشرح هذه الخطوة على السبورة.') => ({ id, type: 'speech', text });
  const formula = (name: string, latex: string, y: number, extra: object = {}) => ({
    id: `id_${name}`,
    type: 'wb_draw_latex',
    elementId: name,
    latex,
    x: 60,
    y,
    width: 400,
    height: 80,
    ...extra,
  });
  /** A guarded phase: speech, open, the given steps, clear, close. */
  const sceneWith = (steps: unknown[], elements: unknown[] = []): TestScene => ({
    id: 'scene-1',
    content: { type: 'slide', elements },
    actions: [
      say('s0'),
      { id: 'open', type: 'wb_open' },
      ...steps,
      { id: 'clear', type: 'wb_clear' },
      { id: 'close', type: 'wb_close' },
    ],
  });
  const BOOK = [
    'الميل m = \\frac{y_2 - y_1}{x_2 - x_1} حيث النقطتان معلومتان',
    'مثال: y = 2x + 3 ثم y = -\\frac{1}{2}x + \\frac{1}{2}',
  ];
  const enforce = (scene: TestScene, patch: object = {}) =>
    screenLectureBoardValidation(scene, {
      mode: 'enforce',
      sourceTexts: BOOK,
      subjectCode: 'MATH',
      ...patch,
    });

  it('issue 2: a board line that copies either of two `y = …` equations of its unit passes untouched', () => {
    for (const latex of ['y = 2x + 3', 'y = -\\frac{1}{2}x + \\frac{1}{2}', 'y = 3 + 2x']) {
      const scene = sceneWith(
        [formula('wb_1', latex, 40), say('s1')],
        [
          { id: 'e1', type: 'latex', latex: 'y = 2x + 3' },
          { id: 'e2', type: 'latex', latex: 'y = -\\frac{1}{2}x + \\frac{1}{2}' },
        ],
      );
      const before = scene.actions;
      expect(enforce(scene), latex).toBe('pass');
      expect(scene.actions).toBe(before);
      expect(scene).not.toHaveProperty('visualValidation');
    }
  });

  const clone = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;
  /** The screen left the scene exactly as it was: same list, same values, nothing recorded. */
  const expectUntouched = (scene: TestScene, before: unknown[], copy: unknown) => {
    expect(scene.actions).toBe(before);
    expect(scene.actions).toEqual(copy);
    expect(scene).not.toHaveProperty('visualValidation');
  };

  // Math 214, scene 22 (real build `tpa-ZOOYObD2eScH`, 8 Dec 2026): the screen wrote the
  // question's line `y = -3/4 x + 3` over the writer's correct answer and recorded
  // `corrected`, `revalidation: pass`. The real text of source unit 6842 and the board as
  // the writer drew it.
  const UNIT_6842 =
    'تحقق من فهمك\n\n5) اكتب بصيغة الميل والمقطع معادلة المستقيم الذي يوازي y = -\\frac{3}{4}x + 3 ويمر بالنقطة (-3, 6).';
  const ANSWER_22 = 'y=-\\frac{3}{4}x+\\frac{15}{4}';
  const scene22 = () =>
    sceneWith([
      formula('wb_1', 'm=-\\frac{3}{4}', 40),
      formula('wb_2', 'y=mx+b', 120, { x: 280 }),
      say('s1'),
      formula('wb_3', '6=-\\frac{3}{4}(-3)+b', 200),
      say('s2'),
      formula('wb_4', '6=\\frac{9}{4}+b', 280),
      say('s3'),
      formula('wb_5', '6-\\frac{9}{4}=b', 360),
      {
        id: 'tr',
        type: 'wb_transform',
        elementId: 'wb_5',
        kind: 'equivalence',
        latex: '\\frac{24}{4}-\\frac{9}{4}=b',
      },
      say('s4'),
      formula('wb_6', 'b=\\frac{15}{4}', 440),
      formula('wb_7', ANSWER_22, 40, { x: 540 }),
      say('s5'),
    ]);
  /** A board with deliberately WRONG academic content (each line was removed before). */
  const wrongBoard = () =>
    sceneWith([
      formula('wb_1', '2x + 4 = 10', 40),
      formula('wb_2', '2x = 14', 130),
      say('s1'),
      formula('wb_3', 'x = 7', 220),
      {
        id: 'conn',
        type: 'wb_draw_line',
        elementId: 'wb_4',
        from: 'wb_1',
        to: 'wb_2',
        startX: 80,
        startY: 120,
        endX: 80,
        endY: 130,
      },
      say('s2'),
      { id: 'tr', type: 'wb_transform', elementId: 'wb_2', kind: 'equivalence', latex: '2x = 15' },
      { id: 'del', type: 'wb_delete', elementId: 'wb_3' },
      formula('wb_5', 'A = 5 + 3 = 9', 310),
      formula('wb_6', 'H_2 + O_2 \\rightarrow H_2O', 400),
      say('s3'),
    ]);

  it('math 214 scene 22: the correct answer is never overwritten', () => {
    const scene = scene22();
    const before = scene.actions;
    const copy = clone(before);
    expect(enforce(scene, { sourceTexts: [UNIT_6842] })).toBe('pass');
    expectUntouched(scene, before, copy);
    expect(scene.actions.find((a) => (a as { elementId?: string }).elementId === 'wb_7')).toEqual(
      formula('wb_7', ANSWER_22, 40, { x: 540 }),
    );
  });

  it('no textbook formula replaces a generated one (before: an inverted slope formula took the book’s)', () => {
    const written = formula('wb_1', 'm = \\frac{x_2 - x_1}{y_2 - y_1}', 40);
    const scene = sceneWith([written, say('s1'), formula('wb_2', 'y = 2x + 3', 130), say('s2')]);
    const before = scene.actions;
    const copy = clone(before);
    expect(enforce(scene)).toBe('pass');
    expectUntouched(scene, before, copy);
    expect(scene.actions[2]).toEqual(written);
  });

  it('academic content is unchanged by Whiteboard validation: wrong lines, their connector, transform and delete all stay', () => {
    // Before: `partial`, with `2x = 14`, `x = 7`, the connector, the transform and the
    // delete removed. A wrong step, a wrong sum, a wrong transform result and an unbalanced
    // reaction are the Academic Checker's to judge.
    const scene = wrongBoard();
    const before = scene.actions;
    const copy = clone(before);
    expect(enforce(scene, { sourceTexts: ['2x + 4 = 10 و A'] })).toBe('pass');
    expectUntouched(scene, before, copy);
  });

  it('the Academic Checker receives the original academic content in its LECTURE BOARD section', () => {
    for (const [scene, lines] of [
      [scene22(), ['m=-\\frac{3}{4}', '6=\\frac{9}{4}+b', 'b=\\frac{15}{4}', ANSWER_22]],
      [wrongBoard(), ['2x = 14', 'x = 7', 'A = 5 + 3 = 9', 'H_2 + O_2 \\rightarrow H_2O']],
    ] as const) {
      const written = sceneToReviewSlide(clone(scene) as AppScene).board;
      enforce(scene, { sourceTexts: [UNIT_6842] });
      const slide = sceneToReviewSlide(scene as unknown as AppScene);
      // What the review reads after the screen is what the writer wrote, line for line.
      expect(slide.board).toEqual(written);
      for (const line of lines) expect(slide.board).toContain(`LaTeX: ${line}`);
      const block = renderSlidesBlock([slide]);
      expect(block).toContain('LECTURE BOARD');
      for (const line of lines) expect(block).toContain(`LaTeX: ${line}`);
    }
  });

  it('graph geometry stays operational: a line that misses its points is flagged with evidence, and the board is kept', () => {
    // Before: the whole board was stripped.
    const { scene, ctx } = sceneOf('F-GRAPH-01');
    const before = scene.actions;
    const copy = clone(before);
    expect(screenLectureBoardValidation(scene, { ...ctx, mode: 'enforce' })).toBe('flagged');
    expect(scene.actions).toBe(before);
    expect(scene.actions).toEqual(copy);
    const record = scene.visualValidation!.board!;
    expect(record.outcome).toBe('flagged');
    expect(record.codes.some((code) => code.startsWith('WB_GRAPH_'))).toBe(true);
    expect(record).not.toHaveProperty('removed');
    expect(record.evidence!.length).toBeGreaterThan(0);
    expect(record.evidence!.every((entry) => entry.outcome === 'kept-flagged')).toBe(true);
  });

  // Owner's ruling, 8 Dec 2026: the screen removes nothing. Before: the incomplete formula,
  // the unknown-target transform and the off-board move were removed (`partial`); the
  // overlap was already flag-only ("layout correction does not delete educational content").
  it.each([
    ['an incomplete formula', [formula('wb_2', 'y = 2x +', 130)], 'WB_TEX_INCOMPLETE'],
    [
      'a transform of a drawing that is not on the board',
      [{ id: 'tr', type: 'wb_transform', elementId: 'wb_9', kind: 'equivalence', latex: 'y = 3' }],
      'WB_REF_UNKNOWN',
    ],
    [
      'a transform that moves a line off the board',
      [
        {
          id: 'ln',
          type: 'wb_draw_line',
          elementId: 'wb_2',
          startX: 100,
          startY: 300,
          endX: 300,
          endY: 300,
        },
        { id: 'tr', type: 'wb_transform', elementId: 'wb_2', kind: 'geometric', dx: 2000, dy: 0 },
      ],
      'WB_TRANSFORM_GEOMETRY',
    ],
    ['two lines written in one place', [formula('wb_2', 'y = 5x', 60)], 'WB_LAYOUT_OVERLAP'],
  ])(
    'technical and layout validation stay operational: %s is flagged, nothing is removed',
    (_, step, code) => {
      const scene = sceneWith([formula('wb_1', 'y = 2x + 3', 40), say('s1'), ...step, say('s2')]);
      const before = scene.actions;
      const copy = clone(before);
      expect(enforce(scene)).toBe('flagged');
      expect(scene.actions).toBe(before);
      expect(scene.actions).toEqual(copy);
      const record = scene.visualValidation!.board!;
      expect(record.codes).toContain(code);
      expect(record).not.toHaveProperty('removed');
      expect(record.evidence!.every((entry) => entry.outcome === 'kept-flagged')).toBe(true);
      expect(record.evidence!.some((entry) => entry.code === code)).toBe(true);
    },
  );

  it('no AI call: the guard and the screen are synchronous code and reach no network', () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('no network call is allowed here'));
    try {
      for (const scene of [scene22(), wrongBoard()]) {
        const guarded = normalizeLectureBoard(scene.actions as Action[], {
          eligible: true,
          profile: 'g5.v16',
        });
        expect(Array.isArray(guarded)).toBe(true);
        const outcome = enforce(scene, { sourceTexts: [UNIT_6842] });
        expect(typeof outcome).toBe('string');
      }
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('guard evidence: an element the guard dropped from a board that still stands is recorded and flagged', () => {
    const scene = sceneWith([formula('wb_1', 'y = 2x + 3', 40), say('s1')]);
    const before = scene.actions;
    const reports: LectureBoardScreenReport[] = [];
    const outcome = enforce(scene, {
      guardFindings: {
        codes: ['WB_GUARD_PROJECTION'],
        details: [
          {
            code: 'WB_GUARD_PROJECTION',
            rule: 'latex.grammar',
            reason: 'The formula is outside the board grammar.',
            actionIndex: 3,
            actionType: 'wb_draw_latex',
            elementId: 'wb_9',
            outcome: 'dropped',
            original: { latex: 'x \\gg 1', x: Number.NaN, y: 120 },
          },
          {
            code: 'WB_LAYOUT_REFLOW',
            rule: 'layout.next-line',
            reason: 'The line was moved under the line it overlapped.',
            actionIndex: 1,
            actionType: 'wb_draw_latex',
            elementId: 'wb_1',
            outcome: 'corrected',
            original: { x: 60, y: 30 },
            corrected: { x: 60, y: 40 },
          },
        ],
      },
      onReport: (report: LectureBoardScreenReport) => reports.push(report),
    });
    expect(outcome).toBe('partial');
    expect(scene.actions).toBe(before);
    expect(scene.visualValidation!.board).toEqual({
      outcome: 'partial',
      codes: ['WB_GUARD_PROJECTION'],
      validator: BOARD_VALIDATOR_ID,
      evidence: [
        {
          source: 'guard',
          code: 'WB_GUARD_PROJECTION',
          rule: 'latex.grammar',
          reason: 'The formula is outside the board grammar.',
          actionType: 'wb_draw_latex',
          elementId: 'wb_9',
          original: { latex: 'x \\gg 1', x: 'NaN', y: 120 },
          outcome: 'removed',
          revalidation: 'pass',
        },
        {
          source: 'guard',
          code: 'WB_LAYOUT_REFLOW',
          rule: 'layout.next-line',
          reason: 'The line was moved under the line it overlapped.',
          actionType: 'wb_draw_latex',
          elementId: 'wb_1',
          original: { x: 60, y: 30 },
          corrected: { x: 60, y: 40 },
          outcome: 'corrected',
          revalidation: 'pass',
        },
      ],
    });
    expect(reports).toEqual([
      {
        outcome: 'partial',
        codes: ['WB_GUARD_PROJECTION'],
        evidence: scene.visualValidation!.board!.evidence,
      },
    ]);
  });

  it('guard evidence: a guard drop outranks a validator flag — the record says `partial`, never the weaker `unverified`', () => {
    // F-ORDER-01: a point drawn before both axes (`WB_DIAGRAM_ORDER`, cannot be verified).
    const { scene, ctx } = sceneOf('F-ORDER-01');
    const before = scene.actions;
    const plain = { ...scene, actions: before };
    expect(screenLectureBoardValidation(plain, { ...ctx, mode: 'enforce' })).toBe('unverified');
    const outcome = screenLectureBoardValidation(scene, {
      ...ctx,
      mode: 'enforce',
      guardFindings: {
        codes: ['WB_REF_UNKNOWN'],
        details: [
          {
            code: 'WB_REF_UNKNOWN',
            rule: 'ref.unknown',
            reason: 'No drawing on the board is named "e9".',
            actionIndex: 2,
            actionType: 'wb_draw_line',
            outcome: 'dropped',
            original: { from: 'e1', to: 'e9' },
          },
        ],
      },
    });
    expect(outcome).toBe('partial');
    // The board that is left is untouched; both the drop and the flag are in the record.
    expect(scene.actions).toBe(before);
    const record = scene.visualValidation!.board!;
    expect(record.outcome).toBe('partial');
    expect(record.codes[0]).toBe('WB_REF_UNKNOWN');
    expect(record.codes.length).toBeGreaterThan(1);
    expect(record.evidence!.map((entry) => [entry.source, entry.outcome])).toEqual(
      expect.arrayContaining([
        ['guard', 'removed'],
        ['validator', 'kept-flagged'],
      ]),
    );
  });

  it('guard evidence: a board the guard removed whole keeps its evidence (`guard-stripped`)', () => {
    const scene: TestScene = { id: 's', content: { elements: [] }, actions: [say('s0')] };
    const outcome = enforce(scene, {
      guardFindings: {
        codes: ['WB_GUARD_EMPTY'],
        // Owner, 8 Dec 2026: the board the guard removed, kept as evidence.
        removedBoard: [
          { type: 'wb_open' },
          { type: 'wb_draw_text', content: 'x', y: Number.NaN },
          { type: 'wb_close' },
        ],
        details: [
          {
            code: 'WB_GUARD_EMPTY',
            rule: 'board.empty',
            reason: 'No drawing was left on the board.',
            actionIndex: 1,
            actionType: 'wb_draw_text',
            outcome: 'board-removed',
            original: { content: 'x', y: Number.POSITIVE_INFINITY },
          },
        ],
      },
    });
    expect(outcome).toBe('guard-stripped');
    expect(scene.visualValidation!.board).toMatchObject({
      outcome: 'stripped',
      codes: ['WB_GUARD_EMPTY'],
      removed: [
        { type: 'wb_open' },
        { type: 'wb_draw_text', content: 'x', y: 'NaN' },
        { type: 'wb_close' },
      ],
      evidence: [
        {
          source: 'guard',
          outcome: 'board-removed',
          revalidation: 'not-run',
          original: { content: 'x', y: 'Infinity' },
        },
      ],
    });
    expect(() => assertJsonValue(scene, 'scene')).not.toThrow();
  });

  it('guard evidence: a routine re-flow alone never flags the slide, but still reaches the store', () => {
    const scene = sceneWith([formula('wb_1', 'y = 2x + 3', 40), say('s1')]);
    const reports: LectureBoardScreenReport[] = [];
    const outcome = enforce(scene, {
      guardFindings: {
        codes: [],
        details: [
          {
            code: 'WB_LAYOUT_REFLOW',
            rule: 'layout.next-line',
            reason: 'The line was moved under the line it overlapped.',
            actionIndex: 1,
            actionType: 'wb_draw_latex',
            elementId: 'wb_1',
            outcome: 'corrected',
            original: { x: 60, y: 30 },
            corrected: { x: 60, y: 40 },
          },
        ],
      },
      onReport: (report: LectureBoardScreenReport) => reports.push(report),
    });
    expect(outcome).toBe('pass');
    expect(scene).not.toHaveProperty('visualValidation');
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({
      outcome: 'pass',
      codes: [],
      evidence: [{ source: 'guard', code: 'WB_LAYOUT_REFLOW', outcome: 'corrected' }],
    });
    // A guard correction that is not routine (an unresolved layout) does flag it.
    const flagged = sceneWith([formula('wb_1', 'y = 2x + 3', 40), say('s1')]);
    expect(
      enforce(flagged, {
        guardFindings: {
          codes: [],
          details: [
            {
              code: 'WB_LAYOUT_UNRESOLVED',
              rule: 'layout.no-room',
              reason: 'No free place was found for the line.',
              actionIndex: 1,
              actionType: 'wb_draw_latex',
              elementId: 'wb_1',
              outcome: 'corrected',
              original: { x: 60, y: 30 },
            },
          ],
        },
      }),
    ).toBe('corrected');
    expect(flagged.visualValidation!.board).toMatchObject({ outcome: 'corrected', codes: [] });
  });

  it('JSON-safety: what the record stores passes the real plain-JSON check, non-finite numbers included', () => {
    // The 7 Dec failure: `/visualValidation/board/removed/4/y: non-finite number NaN`.
    // A board the guard removed: its removed Actions are stored JSON-safe.
    const whole: TestScene = { id: 's', content: { elements: [] }, actions: [say('s0')] };
    expect(
      enforce(whole, {
        guardFindings: {
          codes: ['WB_GUARD_NON_FINITE'],
          removedBoard: [
            { type: 'wb_open' },
            { type: 'wb_draw_latex', elementId: 'wb_1', latex: 'y = 2x', width: Number.NaN },
            { type: 'wb_transform', id: 'tr', y: Number.NaN, dx: Number.NEGATIVE_INFINITY },
            { type: 'wb_close' },
          ],
        },
      }),
    ).toBe('guard-stripped');
    expect(() => assertJsonValue(whole, 'scene')).not.toThrow();
    expect(whole.visualValidation!.board!.removed).toMatchObject([
      { type: 'wb_open' },
      { elementId: 'wb_1', width: 'NaN' },
      { id: 'tr', y: 'NaN', dx: '-Infinity' },
      { type: 'wb_close' },
    ]);

    // A flagged element: its evidence copy is JSON-safe (the board itself is not touched).
    const flagged = sceneWith([
      formula('wb_1', 'y = 2x + 3', 40),
      say('s1'),
      formula('wb_2', 'y = 5x', 60, { note: 'a\u0000b\ud800' }),
      say('s2'),
    ]);
    expect(enforce(flagged)).toBe('flagged');
    expect(() => assertJsonValue(flagged.visualValidation, 'record')).not.toThrow();
    expect(
      flagged.visualValidation!.board!.evidence!.find((entry) => entry.elementId === 'wb_2')!
        .original,
    ).toMatchObject({ note: 'ab' });
  });

  it('jsonSafe: every value survives the storage check and a JSON round trip unchanged', () => {
    const cyclic: Record<string, unknown> = { name: 'loop' };
    cyclic.self = cyclic;
    const value = jsonSafe({
      nan: Number.NaN,
      inf: [Number.POSITIVE_INFINITY, -Number.POSITIVE_INFINITY, -0, 1.5],
      skip: undefined,
      fn: () => 1,
      big: BigInt(10),
      when: new Date(0),
      long: 'ش'.repeat(900),
      lone: 'a\ud83db\u0000c😀',
      holes: [undefined, () => 1, 2],
      cyclic,
    }) as Record<string, unknown>;
    expect(() => assertJsonValue(value, 'value')).not.toThrow();
    expect(JSON.parse(JSON.stringify(value))).toEqual(value);
    expect(value).toMatchObject({
      nan: 'NaN',
      inf: ['Infinity', '-Infinity', 0, 1.5],
      big: '10',
      when: '1970-01-01T00:00:00.000Z',
      lone: 'abc😀',
      holes: [null, null, 2],
    });
    expect(value).not.toHaveProperty('skip');
    expect(value).not.toHaveProperty('fn');
    expect([...(value.long as string)]).toHaveLength(500);
  });

  it('warn-only is untouched by the new inputs: same log, same scene, no report', () => {
    const { scene, ctx } = sceneOf('F-EQ-03');
    const snapshot = structuredClone(scene);
    const reports: unknown[] = [];
    expect(
      screenLectureBoardValidation(scene, {
        ...ctx,
        mode: 'warn-only',
        guardFindings: { codes: ['WB_GUARD_PROJECTION'], details: [] },
        onReport: (report) => reports.push(report),
      }),
    ).toBe('warned');
    expect(scene).toEqual(snapshot);
    expect(reports).toEqual([]);
    expect(logs.warn).toEqual(['WB_VALIDATION_WOULD_FAIL codes=WB_FORMULA_NOT_SOURCE']);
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
