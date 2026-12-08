/**
 * Vertical expandable whiteboard, P3 (plan v1.4 §4.2, finding WB-02; FRD FR-WBC-20): the
 * Writer instruction, the g5.v16 guard and the Whiteboard Checker state the same bounds for
 * a board in the expandable format. Both sides and the top stay (x 20–980, y 20 or more),
 * there is no bottom, and there is no count of steps or drawings.
 *
 * The instruction is the prompt the Teaching Engine sends on g5.v16, read from the committed
 * effective-instruction snapshot (`effective-instruction-inventory.test.ts` keeps it equal
 * to the code). Its numbers are read from its own sentence. The guard and the checker are
 * then asked by behaviour, at exactly those numbers and one unit past them, never by reading
 * a constant: each of them still holds the bottom of the legacy format in its `SAFE`
 * constant, for the default profile and for a legacy-format board.
 */
import { describe, expect, it } from 'vitest';

import type { Action } from '@openmaic/dsl';
import {
  checkLectureBoardPhase,
  normalizeLectureBoard,
  type LectureBoardGuardFindings,
} from '@openmaic/generation';

import {
  boardPhases,
  type BoardActionInput,
} from '@/lib/server/teaching-package/visual-validation/types';
import { validateBoardActions } from '@/lib/server/teaching-package/visual-validation/validate-board';

import { cellText, readSnapshot } from './effective-instructions/inventory';

type Fields = Record<string, unknown>;

const snapshot = readSnapshot();
const BOARD_HEADING = '## Lecture Whiteboard (this slide)';
const CELLS = Object.keys(snapshot.manifest.cells);
/** The cells whose prompt carries the lecture board instruction. */
const BOARD_CELLS = CELLS.filter((key) => cellText(snapshot, key)!.includes(BOARD_HEADING));

/** The one sentence of the instruction that states the bounds. */
const BOUNDS =
  /Keep every drawing inside x (\d+)–(\d+), with y (\d+) or more\. There is no bottom limit\./g;
/** The bounds the instruction states, or `null` unless it states them exactly once. */
function statedBounds(instruction: string): { left: number; right: number; top: number } | null {
  const found = [...instruction.matchAll(BOUNDS)];
  if (found.length !== 1) return null;
  const [left, right, top] = found[0]!.slice(1).map(Number);
  return { left: left!, right: right!, top: top! };
}
const INSTRUCTION = cellText(snapshot, 'gen/g5.v16/MATH/narration/worked-example/system')!;
const STATED = statedBounds(INSTRUCTION);
const { left: LEFT, right: RIGHT, top: TOP } = STATED ?? { left: NaN, right: NaN, top: NaN };

// ── The guard, as the generation runs it on the Writer's reply ──────────────────

let serial = 0;
const say = (): Action =>
  ({ id: `s${++serial}`, type: 'speech', text: 'نشرح هذه الخطوة.' }) as Action;
const op = (type: string, fields: Fields): Action =>
  ({ id: `a${++serial}`, type, ...fields }) as unknown as Action;
const line = (name: string, startX: number, startY: number, endX: number, endY: number): Action =>
  op('wb_draw_line', { elementId: name, startX, startY, endX, endY });
/** A text longer than a label, so no label rule reads it. */
const text = (x: number, y: number, width: number): Action =>
  op('wb_draw_text', { content: 'هذا سطر شرح كامل على السبورة', x, y, width, height: 100 });
const formula = (x: number, y: number): Action =>
  op('wb_draw_latex', { latex: 'y = 2x + 3', x, y });

function guard(reply: Action[]) {
  let findings: LectureBoardGuardFindings = { codes: [] };
  const out = normalizeLectureBoard(reply, {
    eligible: true,
    profile: 'g5.v16',
    onBoardFindings: (found) => {
      findings = found;
    },
  });
  return {
    out,
    drawn: out.filter((action) => action.type.startsWith('wb_draw_')) as unknown as Fields[],
    removed: findings.codes,
    /** What the layout moved or could not place: `[rule, dx, dy]`. */
    layout: (findings.details ?? [])
      .filter((detail) => detail.code.startsWith('WB_LAYOUT_'))
      .map((detail) => [detail.rule, detail.corrected?.dx, detail.corrected?.dy]),
    /** Every code of the evidence details, a correction included. */
    evidence: (findings.details ?? []).map((detail) => detail.code),
  };
}
/** One drawing between two sentences, as the guard stores it. */
const alone = (drawing: Action) => {
  const result = guard([say(), drawing, say()]);
  return { stored: result.drawn[0]!, layout: result.layout, removed: result.removed };
};

// ── The checker, on a stored board ──────────────────────────────────────────────

/** The checked board's options (the g5.v16 enforce screen). */
const CHECKED = {
  sourceTexts: [],
  cursorLayout: true,
  compareBasis: true,
  materialOverlap: true,
  boardCheckerOnly: true,
} as const;
/** The codes that say a stored drawing or move is outside what the board allows. */
const WATCHED = [
  'WB_TRANSFORM_GEOMETRY',
  'WB_GROUP_INVALID',
  'WB_REFER_TARGET_INVALID',
  'WB_LAYOUT_OCCLUSION',
  'WB_LAYOUT_OVERLAP',
];
const watched = (actions: readonly unknown[]): string[] =>
  validateBoardActions(actions as BoardActionInput[], CHECKED)
    .findings.map((finding) => finding.code)
    .filter((code) => WATCHED.includes(code));

/**
 * A stored board with one line and one move of it: the line stands 10 inside both sides and
 * the top, so a move of 10 ends exactly on a bound. `grouped` writes the group id every
 * drawing of the expandable format carries; without it the board is in the legacy format.
 */
function movedLine(dx: number, dy: number, grouped = true): unknown[] {
  return [
    { id: 'o', type: 'wb_open' },
    {
      id: 'l',
      type: 'wb_draw_line',
      elementId: 'wb_1',
      ...(grouped ? { groupId: 'wbg_1' } : {}),
      startX: LEFT + 10,
      startY: TOP + 10,
      endX: RIGHT - 10,
      endY: TOP + 10,
    },
    { id: 's1', type: 'speech', text: 'شرح' },
    { id: 't', type: 'wb_transform', elementId: 'wb_1', kind: 'geometric', dx, dy },
    { id: 's2', type: 'speech', text: 'شرح' },
    { id: 'c', type: 'wb_clear' },
    { id: 'z', type: 'wb_close' },
  ];
}

describe('P3 consistency: the Writer instruction, the g5.v16 guard and the Whiteboard Checker state the same bounds', () => {
  it('the instruction: every g5.v16 board prompt states x 20–980 and y 20 or more once, no bottom and no count; no other version carries a board instruction', () => {
    // Four board subjects × three board slide roles, and no cell of any other version.
    expect(BOARD_CELLS).toHaveLength(12);
    expect(BOARD_CELLS.filter((key) => key.split('/')[1] !== 'g5.v16')).toEqual([]);
    for (const key of BOARD_CELLS) {
      const instruction = cellText(snapshot, key)!;
      expect(statedBounds(instruction), key).toEqual({ left: 20, right: 980, top: 20 });
      // The limits the g5.v16 guard no longer applies are stated nowhere.
      for (const limit of [
        'up to **6 steps**',
        '1–4 drawing actions',
        'At most 12 drawings',
        'y 20–542',
      ]) {
        expect(instruction, `${key}: ${limit}`).not.toContain(limit);
      }
      expect(instruction, key).toContain('Then as many steps as the explanation needs.');
      // A reference is named by one line, and that line offers no anchor.
      const refer = instruction.split('\n').filter((entry) => entry.includes('wb_refer'));
      expect(refer, key).toHaveLength(1);
      expect(refer[0], key).not.toContain('anchor');
    }
  });

  it('the guard: on the stated bounds nothing moves, one unit outside the group is fitted to the bound, and far below nothing moves', () => {
    expect(STATED).not.toBeNull();
    // A line of text that fills the width from the top bound, an axis from side to side, and
    // a formula far below the first sheet: each is stored where it was written.
    const edges = guard([
      say(),
      text(LEFT, TOP, RIGHT - LEFT),
      say(),
      line('axis', LEFT, 300, RIGHT, 300),
      say(),
      formula(60, 100000),
      say(),
    ]);
    expect(edges.removed).toEqual([]);
    expect(edges.layout).toEqual([]);
    expect(edges.drawn).toHaveLength(3);
    expect(edges.drawn[0]).toMatchObject({ x: LEFT, y: TOP, width: RIGHT - LEFT, height: 100 });
    expect(edges.drawn[1]).toMatchObject({ startX: LEFT, startY: 300, endX: RIGHT, endY: 300 });
    expect(edges.drawn[2]).toMatchObject({ x: 60, y: 100000 });

    // One unit past the left bound, the right bound and the top bound: translated by one.
    const pastLeft = alone(text(LEFT - 1, 200, 300));
    expect(pastLeft.stored).toMatchObject({ x: LEFT, y: 200, width: 300 });
    expect(pastLeft.layout).toEqual([['layout.group-fit', 1, 0]]);
    const pastRight = alone(text(RIGHT - 300 + 1, 200, 300));
    expect(pastRight.stored).toMatchObject({ x: RIGHT - 300, y: 200, width: 300 });
    expect(pastRight.layout).toEqual([['layout.group-fit', -1, 0]]);
    const pastTop = alone(text(200, TOP - 1, 300));
    expect(pastTop.stored).toMatchObject({ x: 200, y: TOP, width: 300 });
    expect(pastTop.layout).toEqual([['layout.group-fit', 0, 1]]);
    for (const result of [pastLeft, pastRight, pastTop]) expect(result.removed).toEqual([]);
  });

  it('the checker: on a board in the expandable format a move may end on the stated bounds or far below, and not one unit outside them', () => {
    expect(STATED).not.toBeNull();
    // Exactly on the left bound, the right bound and the top bound.
    expect(watched(movedLine(-10, 0))).toEqual([]);
    expect(watched(movedLine(10, 0))).toEqual([]);
    expect(watched(movedLine(0, -10))).toEqual([]);
    // One unit past each.
    expect(watched(movedLine(-11, 0))).toEqual(['WB_TRANSFORM_GEOMETRY']);
    expect(watched(movedLine(11, 0))).toEqual(['WB_TRANSFORM_GEOMETRY']);
    expect(watched(movedLine(0, -11))).toEqual(['WB_TRANSFORM_GEOMETRY']);
    // No bottom: far below the first sheet.
    expect(watched(movedLine(0, 100000))).toEqual([]);
    // The same move on a legacy-format board keeps the bottom every stored board had.
    expect(watched(movedLine(0, 100000, false))).toEqual(['WB_TRANSFORM_GEOMETRY']);
  });

  it('together: what the guard stores at the bounds and far below is an expandable board the checker accepts', () => {
    const { out, removed, layout } = guard([
      say(),
      text(LEFT, TOP, RIGHT - LEFT),
      say(),
      line('axis', LEFT, 300, RIGHT, 300),
      say(),
      formula(60, 100000),
      say(),
      // The axis moves 50,000 down: a move the old bottom refused.
      op('wb_transform', { elementId: 'axis', kind: 'geometric', dx: 0, dy: 50000 }),
      say(),
    ]);
    expect(removed).toEqual([]);
    expect(layout).toEqual([]);
    expect(out.filter((action) => action.type === 'wb_transform')).toHaveLength(1);
    expect(checkLectureBoardPhase(out, { profile: 'g5.v16' })).toEqual([]);
    expect(boardPhases(out as unknown as BoardActionInput[]).map((phase) => phase.format)).toEqual([
      'expandable',
    ]);
    expect(watched(out)).toEqual([]);
  });

  it('no count: a board of 8 steps of 5 drawings each is kept whole by the guard and accepted by the checker', () => {
    // More than the 6 steps, the 12 drawings and the 4 drawings a step of every other version.
    const reply: Action[] = [say()];
    const written: number[] = [];
    for (let step = 0; step < 8; step += 1) {
      for (let row = 0; row < 5; row += 1) {
        const y = 40 + 100 * (5 * step + row);
        written.push(y);
        reply.push(formula(60, y));
      }
      reply.push(say());
    }
    const { out, drawn, removed, layout } = guard(reply);
    expect(removed).toEqual([]);
    expect(layout).toEqual([]);
    expect(drawn.map((drawing) => drawing.y)).toEqual(written);
    expect(checkLectureBoardPhase(out, { profile: 'g5.v16' })).toEqual([]);
    expect(watched(out)).toEqual([]);
  });

  // The instruction lets a text or a formula name a `region` and leave out `x` and `y`, and
  // the layout line says a full column continues below. Ten formulas in the `work` region,
  // one a step, fill more than the first sheet. (A drawing in the `graph` region is not
  // part of this case: its group is a graph, which the layout keeps rigid.)
  it('a column that is full continues below: ten formulas in the work region with no position are all kept, one under another, past the first sheet', () => {
    const half = /in the left half \(x (\d+)–(\d+)\)/.exec(INSTRUCTION);
    expect(half).not.toBeNull();
    const [columnLeft, columnRight] = half!.slice(1).map(Number) as [number, number];
    const reply: Action[] = [say()];
    for (let step = 0; step < 10; step += 1) {
      reply.push(op('wb_draw_latex', { latex: `y = ${step}x + 1`, region: 'work' }), say());
    }
    const { out, drawn, removed, layout } = guard(reply);
    expect(removed).toEqual([]);
    expect(drawn).toHaveLength(10);
    // Only the whole-group move down placed them: nothing is left unresolved.
    expect([...new Set(layout.map(([rule]) => rule))]).toEqual(['layout.group-down']);
    const boxes = drawn.map((drawing) => ({
      x: drawing.x as number,
      y: drawing.y as number,
      width: drawing.width as number,
      height: drawing.height as number,
    }));
    for (const [index, box] of boxes.entries()) {
      // Inside the column the instruction names, and at or below the top bound.
      expect(box.x).toBeGreaterThanOrEqual(columnLeft);
      expect(box.x + box.width).toBeLessThanOrEqual(columnRight);
      expect(box.y).toBeGreaterThanOrEqual(TOP);
      // Each line stands clear below the one before: none is squeezed onto another.
      if (index > 0) {
        expect(box.y).toBeGreaterThanOrEqual(boxes[index - 1]!.y + boxes[index - 1]!.height);
      }
    }
    // The first sheet is 562 high: the column went on below it.
    expect(boxes[9]!.y).toBeGreaterThan(562);
    expect(checkLectureBoardPhase(out, { profile: 'g5.v16' })).toEqual([]);
    expect(watched(out)).toEqual([]);
  });

  it('the instruction’s own examples are accepted: its group name over two steps, a reference right before a text and one between two drawings', () => {
    // The name the grouping line gives as its example.
    const name = /a short name you choose such as `(\w+)`/.exec(INSTRUCTION)?.[1];
    expect(name).toBe('graph1');
    const { out, drawn, removed, evidence } = guard([
      say(),
      op('wb_draw_line', {
        elementId: 'axis_x',
        groupId: name,
        startX: 560,
        startY: 300,
        endX: 940,
        endY: 300,
      }),
      op('wb_draw_latex', { elementId: 'eq1', latex: 'y = 2x', x: 60, y: 40 }),
      say(),
      // Right before the `text`: a drawing of an earlier step.
      op('wb_refer', { elementId: 'eq1' }),
      say(),
      // The same group name on a drawing added in a later step.
      op('wb_draw_line', {
        elementId: 'axis_y',
        groupId: name,
        startX: 600,
        startY: 120,
        endX: 600,
        endY: 340,
      }),
      // Between two drawings of the step: drawings that belong together, one of an earlier
      // step and one made earlier in this step.
      op('wb_refer', { elementIds: ['axis_x', 'axis_y'] }),
      op('wb_draw_latex', { elementId: 'eq2', latex: 'y = 4', x: 60, y: 140 }),
      say(),
    ]);
    expect(removed).toEqual([]);
    // Nothing refused and nothing corrected: no evidence detail at all. (The two formulas
    // stand alone and carry no group name, which the instruction allows.)
    expect(evidence).toEqual([]);
    const [axisX, eq1, axisY, eq2] = drawn as [Fields, Fields, Fields, Fields];
    // One group for the two axes, and a group of its own for each formula.
    expect(axisY.groupId).toBe(axisX.groupId);
    expect(new Set([axisX.groupId, eq1.groupId, eq2.groupId]).size).toBe(3);
    // Each reference is kept at its place, naming the stored drawings.
    expect(out.map((action) => action.type)).toEqual([
      'speech',
      'wb_open',
      'wb_draw_line',
      'wb_draw_latex',
      'speech',
      'wb_refer',
      'speech',
      'wb_draw_line',
      'wb_refer',
      'wb_draw_latex',
      'speech',
      'wb_clear',
      'wb_close',
    ]);
    const references = out.filter((action) => action.type === 'wb_refer') as unknown as Fields[];
    expect(references.map((reference) => reference.elementIds)).toEqual([
      [eq1.elementId],
      [axisX.elementId, axisY.elementId],
    ]);
    expect(references.every((reference) => !('anchor' in reference))).toBe(true);
    expect(checkLectureBoardPhase(out, { profile: 'g5.v16' })).toEqual([]);
    expect(watched(out)).toEqual([]);
  });
});
