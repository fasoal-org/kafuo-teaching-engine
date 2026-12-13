/**
 * Vertical expandable whiteboard, P2a (plan v1.4 §4.2 and §4.4.2, guard stages 1 and 2): the
 * g5.v16 guard keeps every valid drawing where the Writer wrote it. It applies no count cap
 * and no bottom, and it moves nothing: from this phase until the group layout of P2c its
 * output is the normalised authored geometry, with each connector's ends derived from it.
 *
 * "Normalised authored geometry" is the plan's table: a missing size takes its default (a
 * text 400 × 100, a formula 400 × 80, a table 400 wide and 36 a row), a box wider than 960
 * becomes 960 wide, and `x`, `y` and a line's four ends are kept as written, also outside
 * x 20–980 and above y 20. Every expected number below is stated by hand from that table.
 *
 * The default profile keeps its limits (`whiteboard-phase-guard.test.ts`); two cases here
 * pin that on the same input.
 *
 * P2c (plan §4.4.2, guard stage 5). The group layout now runs on that geometry. Normalising
 * still moves nothing; what moves a drawing afterwards is one of the four movements of the
 * layout, and only they. Where a case below holds a drawing outside x 20–980 or above y 20,
 * its group is translated whole, inside (step 5a), or kept and reported when it is wider
 * than 960; the case states both numbers, the normalised one and the stored one. The last
 * block compares every fixture with the normalised authored geometry plus a hand-stated
 * table of what the layout added.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { boardConnectorEndpoints, type Action, type BoardBox } from '@openmaic/dsl';
import {
  checkLectureBoardPhase,
  normalizeLectureBoard,
  type LectureBoardGuardDetail,
} from '@openmaic/generation';

type Fields = Record<string, unknown>;

let n = 0;
const speech = (text: string): Action => ({ id: `s${++n}`, type: 'speech', text });
const op = (type: string, fields: Fields): Action =>
  ({ id: `m${++n}`, type, ...fields }) as unknown as Action;
const latex = (tex: string, x: unknown, y: unknown, extra: Fields = {}): Action =>
  op('wb_draw_latex', { latex: tex, x, y, ...extra });
const text = (content: string, x: unknown, y: unknown, extra: Fields = {}): Action =>
  op('wb_draw_text', { content, x, y, ...extra });

function guard(input: readonly Action[]) {
  let codes: string[] = [];
  let details: LectureBoardGuardDetail[] = [];
  const info: string[] = [];
  const out = normalizeLectureBoard(input, {
    eligible: true,
    profile: 'g5.v16',
    logger: { debug() {}, error() {}, warn() {}, info: (line) => info.push(line) },
    onBoardFindings: (findings) => {
      codes = findings.codes;
      details = findings.details ?? [];
    },
  });
  const board = out.filter((a) => a.type.startsWith('wb_')) as unknown as Fields[];
  const drawn = (type: string) => board.filter((a) => a.type === type);
  return { out, codes, details, info, board, drawn };
}
/** One drawing between two sentences, as the guard stores it (undefined when it is dropped). */
const stored = (drawing: Action): Fields | undefined =>
  guard([speech('a'), drawing, speech('b')]).drawn(drawing.type)[0];
const valid = (out: readonly Action[]) => checkLectureBoardPhase(out, { profile: 'g5.v16' });
const OPERATION = /^wb_(draw_\w+|transform|delete)$/;

describe('P2a: no count cap (plan §4.2)', () => {
  /** 30 board steps of two drawings each: a formula on the left, a text on the right. */
  const long = (): Action[] => {
    const input: Action[] = [speech('intro')];
    for (let s = 0; s < 30; s++) {
      input.push(latex(`y = ${s}`, 60, 40 + 100 * s), text(`السطر ${s}`, 540, 40 + 100 * s));
      input.push(speech(`step ${s}`));
    }
    return input;
  };

  it('a board of 30 board steps and 60 drawings keeps every one, and the phase check accepts it', () => {
    const input = long();
    const { out, codes, details, info, board, drawn } = guard(input);
    expect(codes).toEqual([]);
    expect(details).toEqual([]);
    expect(out.filter((a) => a.type === 'speech')).toEqual(
      input.filter((a) => a.type === 'speech'),
    );
    expect(drawn('wb_draw_latex')).toHaveLength(30);
    expect(drawn('wb_draw_text')).toHaveLength(30);
    // One open, the 60 drawings in the order written, one clear and one close.
    expect(board).toHaveLength(63);
    expect(board.slice(1, 61).map((a) => a.elementId)).toEqual(
      Array.from({ length: 60 }, (_, k) => `wb_${k + 1}`),
    );
    // The 7th step, the first one past the old cap of 6 (y 40 + 100 × 6), and the 30th
    // (y 40 + 100 × 29), far below the old bottom of y 542: each drawing is where it was
    // written.
    expect(drawn('wb_draw_latex')[6]).toMatchObject({ latex: 'y = 6', x: 60, y: 640 });
    expect(drawn('wb_draw_text')[6]).toMatchObject({ content: 'السطر 6', x: 540, y: 640 });
    expect(drawn('wb_draw_latex')[29]).toMatchObject({ latex: 'y = 29', x: 60, y: 2940 });
    expect(drawn('wb_draw_text')[29]).toMatchObject({ content: 'السطر 29', x: 540, y: 2940 });
    expect(valid(out)).toEqual([]);
    expect(info).toEqual(['[Lecture board] v16 steps=30 drawings=60']);
  });

  it('the caps are the default profile’s: the check without the profile refuses the same board, and the default guard cuts it', () => {
    const input = long();
    expect(checkLectureBoardPhase(guard(input).out)).toEqual(['WB_PHASE_CAP']);
    const byDefault = normalizeLectureBoard(input, { eligible: true }) as unknown as Fields[];
    const drawings = byDefault.filter((a) => String(a.type).startsWith('wb_draw_'));
    // 6 steps of 2 drawings, and each box inside the safe zone, above y 542.
    expect(drawings).toHaveLength(12);
    expect(byDefault.filter((a) => a.type === 'speech')).toHaveLength(7);
    for (const drawing of drawings) {
      expect((drawing.y as number) + (drawing.height as number)).toBeLessThanOrEqual(542);
    }
  });

  it('one step of 9 drawings keeps all 9', () => {
    const input = [speech('a')];
    for (let k = 0; k < 9; k++) input.push(latex(`x = ${k}`, 60, 40 + 90 * k));
    input.push(speech('b'));
    const { out, codes, details, drawn } = guard(input);
    expect(codes).toEqual([]);
    expect(details).toEqual([]);
    expect(drawn('wb_draw_latex').map((f) => [f.latex, f.y])).toEqual([
      ['x = 0', 40],
      ['x = 1', 130],
      ['x = 2', 220],
      ['x = 3', 310],
      ['x = 4', 400],
      ['x = 5', 490],
      ['x = 6', 580],
      ['x = 7', 670],
      ['x = 8', 760],
    ]);
    expect(valid(out)).toEqual([]);
  });

  it('the phase check of the profile has no cap; without the profile 7 steps or 13 drawings are refused', () => {
    const phase = (steps: number, perStep: number): Action[] => {
      const actions: Action[] = [op('wb_open', {})];
      for (let s = 0; s < steps; s++) {
        for (let k = 0; k < perStep; k++) actions.push(latex('x = 1', 60, 40));
        actions.push(speech(`s${s}`));
      }
      actions.push(op('wb_clear', {}), op('wb_close', {}));
      return actions;
    };
    for (const [steps, perStep, capped] of [
      [6, 2, false],
      [7, 1, true],
      [1, 13, true],
      [40, 5, true],
    ] as const) {
      const actions = phase(steps, perStep);
      expect(checkLectureBoardPhase(actions, { profile: 'g5.v16' })).toEqual([]);
      expect(checkLectureBoardPhase(actions)).toEqual(capped ? ['WB_PHASE_CAP'] : []);
    }
  });
});

describe('P2a: a position is kept as written; no bottom, no clamp (plan §4.2, §4.4.2 stage 2)', () => {
  it('a drawing at y 900 keeps its y', () => {
    expect(stored(latex('y = 2x', 60, 900))).toMatchObject({
      x: 60,
      y: 900,
      width: 400,
      height: 80,
    });
    expect(stored(text('نقطة', 60, 900, { fontSize: 24 }))).toMatchObject({
      x: 60,
      y: 900,
      width: 400,
      height: 100,
    });
    expect(
      stored(op('wb_draw_shape', { shape: 'circle', x: 300, y: 900, width: 10, height: 10 })),
    ).toMatchObject({ x: 300, y: 900, width: 10, height: 10 });
    expect(
      stored(
        op('wb_draw_table', {
          data: [
            ['x', 'y'],
            ['0', '8'],
          ],
          x: 60,
          y: 900,
          width: 300,
        }),
      ),
    ).toMatchObject({ x: 60, y: 900, width: 300, height: 72 });
  });

  it('a text box 700 high keeps its height, and so do a formula and a table', () => {
    expect(stored(text('سطر', 60, 40, { height: 700 }))).toMatchObject({ y: 40, height: 700 });
    expect(stored(latex('y = 2x', 60, 40, { height: 700 }))).toMatchObject({ y: 40, height: 700 });
    expect(
      stored(
        op('wb_draw_table', {
          data: [
            ['x', 'y'],
            ['0', '8'],
          ],
          x: 60,
          y: 40,
          height: 900,
        }),
      ),
    ).toMatchObject({ y: 40, width: 400, height: 900 });
  });

  /** One drawing between two sentences: what is stored, and the rules of its layout evidence. */
  const laidOut = (drawing: Action) => {
    const { drawn, details, codes } = guard([speech('a'), drawing, speech('b')]);
    return {
      stored: drawn(drawing.type)[0]!,
      codes,
      layout: details
        .filter((d) => d.code.startsWith('WB_LAYOUT_'))
        .map((d) => [d.code, d.rule, d.corrected?.dx, d.corrected?.dy]),
    };
  };
  const FIT = 'WB_LAYOUT_GROUP_MOVE';

  // Stage 2 makes the box 960 wide and keeps its x. Written at x 300 it then reaches x 1260,
  // so its group (the one drawing) is translated whole, inside x 20–980 (P2c, step 5a): by
  // 980 − 1260 = −280. Between P2a and P2c it stayed at x 300.
  it('a box 1,200 wide becomes 960 wide; the group it forms is then translated inside the width', () => {
    const wide = laidOut(latex('y = 2x', 300, 40, { width: 1200 }));
    expect(wide.stored).toMatchObject({ x: 20, y: 40, width: 960, height: 80 });
    expect(wide.layout).toEqual([[FIT, 'layout.group-fit', -280, 0]]);
    expect(laidOut(text('سطر', 300, 40, { width: 1200 })).stored).toMatchObject({
      x: 20,
      width: 960,
    });
    // 960 itself is inside the limit, and so is any width under it: x 500 + 960 = 1460, by
    // −480; x 900 + 300 = 1200, by −220.
    expect(laidOut(latex('y = 2x', 500, 40, { width: 960 })).stored).toMatchObject({
      x: 20,
      width: 960,
    });
    const narrow = laidOut(latex('y = 2x', 900, 40, { width: 300 }));
    expect(narrow.stored).toMatchObject({ x: 680, width: 300 });
    expect(narrow.layout).toEqual([[FIT, 'layout.group-fit', -220, 0]]);
    // A box that is inside the width is not touched at all.
    const inside = laidOut(latex('y = 2x', 20, 20, { width: 960 }));
    expect(inside.stored).toMatchObject({ x: 20, y: 20, width: 960 });
    expect(inside.layout).toEqual([]);
  });

  // P2a kept these where they were written. P2c: a group outside x 20–980 or above y 20, and
  // at most 960 wide, is translated whole by the smallest vector that brings it inside. That
  // is a move of the group, never a clamp: no size changes, and y below the top is kept.
  it('a drawing outside x 20–980 or above y 20: its group is translated inside by the smallest vector, and no size changes', () => {
    // x −30 → 20 (by 50), y 5 → 20 (by 15).
    const topLeft = laidOut(latex('y = 2x', -30, 5));
    expect(topLeft.stored).toMatchObject({ x: 20, y: 20, width: 400, height: 80 });
    expect(topLeft.layout).toEqual([[FIT, 'layout.group-fit', 50, 15]]);
    // x 1500 + 400 = 1900 → 980 (by −920), y −200 → 20 (by 220).
    const farRight = laidOut(latex('y = 2x', 1500, -200));
    expect(farRight.stored).toMatchObject({ x: 580, y: 20, width: 400, height: 80 });
    expect(farRight.layout).toEqual([[FIT, 'layout.group-fit', -920, 220]]);
    // A marker at x 990, 24 wide: 1014 → 980 (by −34). y 2000 is far down, and stays.
    const marker = laidOut(
      op('wb_draw_shape', { shape: 'circle', x: 990, y: 2000, width: 24, height: 24 }),
    );
    expect(marker.stored).toMatchObject({ x: 956, y: 2000, width: 24, height: 24 });
    expect(marker.layout).toEqual([[FIT, 'layout.group-fit', -34, 0]]);
  });

  it('a line outside the bounds: translated whole with its direction kept, or kept and reported when it is wider than 960', () => {
    // 1000 wide, more than 960: no translation brings it inside. Kept as written, reported.
    const wide = laidOut(op('wb_draw_line', { startX: 100, startY: 480, endX: 1100, endY: 480 }));
    expect(wide.stored).toMatchObject({ startX: 100, startY: 480, endX: 1100, endY: 480 });
    expect(wide.codes).toEqual([]);
    expect(wide.layout).toEqual([
      ['WB_LAYOUT_UNRESOLVED', 'layout.group-too-wide', undefined, undefined],
    ]);
    // Left of the board and above it, 640 wide: by (60, 15). Both ends move by the same
    // vector, so the line keeps its length and its slope; y 1300 is far down, and no bottom
    // pulls it up. A stroke width is a field limit, as before: 9 → 4.
    const skew = laidOut(
      op('wb_draw_line', { startX: -40, startY: 5, endX: 600, endY: 1300, width: 9 }),
    );
    expect(skew.stored).toMatchObject({ startX: 20, startY: 20, endX: 660, endY: 1315, width: 4 });
    expect(skew.layout).toEqual([[FIT, 'layout.group-fit', 60, 15]]);
  });

  it('a transform with dy 800 is kept; |dx| ≤ 960 stays a field limit', () => {
    const moved = (move: Fields) => {
      const input = [
        speech('a'),
        op('wb_draw_line', { elementId: 'l1', startX: 100, startY: 100, endX: 300, endY: 100 }),
        speech('b'),
        op('wb_transform', { elementId: 'l1', kind: 'geometric', ...move }),
        speech('c'),
      ];
      const { codes, details, drawn } = guard(input);
      return { codes, rules: details.map((d) => d.rule), transform: drawn('wb_transform')[0] };
    };
    expect(moved({ dy: 800 })).toEqual({
      codes: [],
      rules: [],
      transform: expect.objectContaining({ elementId: 'wb_1', kind: 'geometric', dx: 0, dy: 800 }),
    });
    expect(moved({ dx: -960, dy: -5000 }).transform).toMatchObject({ dx: -960, dy: -5000 });
    expect(moved({ dx: 960, dy: 523 }).transform).toMatchObject({ dx: 960, dy: 523 });
    // As today: a move wider than the board, or one that is not finite, is refused alone.
    for (const move of [
      { dx: 961 },
      { dx: -960.5 },
      { dy: Number.POSITIVE_INFINITY },
      { dy: Number.NaN },
    ]) {
      expect(moved(move)).toEqual({
        codes: ['WB_GUARD_PROJECTION'],
        rules: ['transform.geometry'],
        transform: undefined,
      });
    }
  });

  // P2c changed this input (listed): the four drawings were in one step, two of them reached
  // past x 980 and one was written above an earlier one, so the group layout moved them and
  // the case no longer showed a region alone. Each drawing now has its own step and stands
  // inside the board, outside the band of its region, where nothing covers it.
  it('a region is recorded and places nothing', () => {
    const input = [
      speech('a'),
      latex('y = mx + b', 500, 300, { region: 'reference' }),
      speech('b'),
      op('wb_draw_line', { region: 'graph', startX: 30, startY: 700, endX: 400, endY: 300 }),
      speech('c'),
      text('ملاحظة', 560, 420, { region: 'compare_left', fontSize: 20, width: 300 }),
      speech('d'),
      latex('y = 1', 60, 40, { region: 'constructor' }),
      speech('e'),
    ];
    const { codes, details, board } = guard(input);
    expect(codes).toEqual([]);
    // `reference` is the band y 20–100, `graph` the right half and `compare_left` the left
    // one: none of them moved its drawing, and no group was translated into a band.
    expect(board[1]).toMatchObject({ region: 'reference', x: 500, y: 300 });
    expect(board[2]).toMatchObject({
      region: 'graph',
      startX: 30,
      startY: 700,
      endX: 400,
      endY: 300,
    });
    expect(board[3]).toMatchObject({ region: 'compare_left', x: 560, y: 420 });
    // A value that is not one of the five regions is dropped, as before; the drawing stays.
    expect(board[4]).toMatchObject({ latex: 'y = 1', x: 60, y: 40 });
    expect(board[4]).not.toHaveProperty('region');
    expect(details.map((d) => [d.code, d.rule, d.outcome, d.actionIndex])).toEqual([
      ['WB_REGION_UNKNOWN', 'region.unknown', 'corrected', 7],
    ]);
  });
});

describe('P2a: a default is not a move (plan §4.4.2, the normalisation table)', () => {
  it('a drawing with no position takes its default, and nothing else changes', () => {
    const input = [
      speech('a'),
      latex('y = 3x + 8', 60, 40),
      // No region: x 60 and the next free row of the left half, under the 80-high formula.
      op('wb_draw_text', { content: 'النتيجة' }),
      latex('y = 11', 60, 700),
      // A region: its top-left corner. `graph` starts at (520, 110).
      op('wb_draw_latex', { latex: 'x = 1', region: 'graph' }),
      op('wb_draw_line', { startX: 540, startY: 480, endX: 940, endY: 480 }),
      speech('b'),
    ];
    const { codes, details, board } = guard(input);
    expect(codes).toEqual([]);
    expect(board[1]).toMatchObject({ latex: 'y = 3x + 8', x: 60, y: 40, width: 400, height: 80 });
    expect(board[2]).toMatchObject({ content: 'النتيجة', x: 60, y: 120, width: 400, height: 100 });
    expect(board[3]).toMatchObject({ latex: 'y = 11', x: 60, y: 700, width: 400, height: 80 });
    expect(board[4]).toMatchObject({ latex: 'x = 1', region: 'graph', x: 520, y: 110, width: 400 });
    expect(board[5]).toMatchObject({ startX: 540, startY: 480, endX: 940, endY: 480 });
    expect(details.map((d) => [d.actionIndex, d.rule, d.outcome])).toEqual([
      [2, 'box.coordinates', 'corrected'],
      [4, 'box.coordinates', 'corrected'],
    ]);
    expect(details[0]!.reason).toContain('box.next-free-row');
    expect(details[1]!.reason).toContain('box.region-default');
  });

  it('a default is only for a value that was not written: one written coordinate is kept', () => {
    // `y` alone is missing: the written x 700 is kept and y is the next free row of the right
    // half, under the formula that ends at y 380.
    const { board, details } = guard([
      speech('a'),
      latex('y = 1', 600, 300),
      op('wb_draw_latex', { latex: 'y = 2', x: 700 }),
      speech('b'),
    ]);
    expect(details.map((d) => [d.mintedId, d.rule, d.original.y])).toEqual([
      ['wb_2', 'box.coordinates', undefined],
      // P2c: the two formulas are one group (same step, right half). 400 wide at x 700, it
      // reaches x 1100, so the group is translated whole by 980 − 1100 = −120 (step 5a).
      ['wb_1', 'layout.group-fit', 300],
    ]);
    expect(details[0]!.corrected).toMatchObject({ x: 700, y: 380 });
    expect(board[1]).toMatchObject({ latex: 'y = 1', x: 600 - 120, y: 300 });
    expect(board[2]).toMatchObject({ latex: 'y = 2', x: 700 - 120, y: 380 });
  });

  it('a line or a marker with no position has no default: it is dropped alone, as before', () => {
    const { codes, details, drawn } = guard([
      speech('a'),
      latex('y = 1', 60, 40),
      op('wb_draw_line', { startX: 100, startY: 100 }),
      op('wb_draw_shape', { shape: 'circle', width: 10, height: 10 }),
      speech('b'),
    ]);
    expect(codes).toEqual(['WB_GUARD_PROJECTION']);
    expect(drawn('wb_draw_latex')).toHaveLength(1);
    expect(details.map((d) => [d.rule, d.outcome])).toEqual([
      ['line.endpoints', 'dropped'],
      ['box.coordinates', 'dropped'],
    ]);
  });

  // Review of P2a, finding 2: a drawing so far down that its bottom is not a finite number
  // gave the next free row "Infinity", and the drawing that asked for a row was refused.
  it('a drawing extremely far down gives no free row: the one with no position takes the row under the others', () => {
    const { codes, details, board } = guard([
      speech('a'),
      latex('y = 1', 60, 100),
      // Every field is finite; y + height is not.
      latex('y = 2', 60, 1.7e308, { height: 1.7e308 }),
      op('wb_draw_text', { content: 'النتيجة' }),
      speech('b'),
    ]);
    expect(codes).toEqual([]);
    expect(board[1]).toMatchObject({ latex: 'y = 1', x: 60, y: 100 });
    expect(board[2]).toMatchObject({ latex: 'y = 2', x: 60, y: 1.7e308, height: 1.7e308 });
    // The row under the first formula, which ends at y 180.
    expect(board[3]).toMatchObject({ content: 'النتيجة', x: 60, y: 180, width: 400, height: 100 });
    expect(details.map((d) => [d.actionIndex, d.code, d.rule, d.outcome])).toEqual([
      [3, 'WB_GUARD_PROJECTION', 'box.coordinates', 'corrected'],
      // P2c. The three lines are one group. In authored order the text is the row after the
      // far one, whose bottom is not a finite number, so the row offset that would put it
      // under that row is not finite: no row moves, and the group says so (§4.13).
      [1, 'WB_LAYOUT_UNRESOLVED', 'layout.non-finite', 'corrected'],
      // The far formula is taller than any window: the view cannot show it whole (routine).
      [2, 'WB_CAMERA_TARGET_OVERSIZED', 'camera.oversized-element', 'corrected'],
    ]);
    expect(details[0]!.reason).toContain('box.next-free-row');
  });

  // Review of P2a, finding 3: a region named like an Object member had two verdicts, the
  // default of a region ("box.region-default") and `WB_REGION_UNKNOWN`.
  it('a region that is not one of the five gives no region default: one verdict in the evidence', () => {
    const { codes, details, board } = guard([
      speech('a'),
      latex('y = 1', 60, 40),
      op('wb_draw_latex', { latex: 'y = 2', region: 'constructor' }),
      op('wb_draw_latex', { latex: 'y = 3', region: 'toString', x: 700 }),
      speech('b'),
    ]);
    expect(codes).toEqual([]);
    // No region: x 60 and the next free row of the left half; a written x is kept.
    expect(board[2]).toMatchObject({ latex: 'y = 2', x: 60, y: 120 });
    expect(board[2]).not.toHaveProperty('region');
    // The default of the third formula is (700, 40): its written x, and the first free row
    // of the right half. P2c: alone in the right half it is a group of its own, 400 wide at
    // x 700, so it is translated inside the width by 980 − 1100 = −120.
    expect(details[3]!.corrected).toMatchObject({ latex: 'y = 3', x: 700, y: 40 });
    expect(board[3]).toMatchObject({ latex: 'y = 3', x: 580, y: 40 });
    expect(board[3]).not.toHaveProperty('region');
    expect(details.map((d) => [d.actionIndex, d.rule])).toEqual([
      [2, 'region.unknown'],
      [2, 'box.coordinates'],
      [3, 'region.unknown'],
      [3, 'box.coordinates'],
      [3, 'layout.group-fit'],
    ]);
    expect(details[1]!.reason).toContain('box.next-free-row');
    expect(details[1]!.reason).not.toContain('box.region-default');
    expect(details[3]!.reason).not.toContain('box.region-default');
  });
});

describe('P2a: an authored number that is not finite is handled as before (plan §4.2, §4.13)', () => {
  it('a position that is not finite takes the default; a size that is not finite takes the default size', () => {
    const { codes, details, drawn } = guard([
      speech('a'),
      latex('x = 1', Number.NaN, 40),
      latex('x = 2', 60, 300, { width: Number.POSITIVE_INFINITY, height: -5 }),
      text('سطر', '540', '300'),
      speech('b'),
    ]);
    expect(codes).toEqual([]);
    expect(drawn('wb_draw_latex').map((f) => [f.latex, f.x, f.y, f.width, f.height])).toEqual([
      ['x = 1', 60, 40, 400, 80],
      ['x = 2', 60, 300, 400, 80],
    ]);
    // A numeric string is its number.
    expect(drawn('wb_draw_text')[0]).toMatchObject({ x: 540, y: 300 });
    expect(details.map((d) => [d.rule, d.outcome])).toEqual([
      ['box.coordinates', 'corrected'],
      ['box.coordinates', 'corrected'],
      ['box.coordinates', 'corrected'],
    ]);
    expect(details[0]!.original.x).toBe('NaN');
    expect(details[1]!.reason).toContain('box.size-default');
    expect(details[2]!.reason).toContain('box.numeric-string');
  });

  it('a line end, a marker position or a move that is not finite has no repair: it is dropped alone', () => {
    const { codes, details, drawn, out } = guard([
      speech('a'),
      latex('x = 1', 60, 40, { elementId: 'eq' }),
      op('wb_draw_line', { startX: 100, startY: Number.POSITIVE_INFINITY, endX: 300, endY: 480 }),
      op('wb_draw_shape', { shape: 'circle', x: Number.NaN, y: 40, width: 10, height: 10 }),
      speech('b'),
      op('wb_transform', { elementId: 'eq', kind: 'geometric', dx: Number.NEGATIVE_INFINITY }),
      speech('c'),
    ]);
    expect(codes).toEqual(['WB_GUARD_PROJECTION']);
    expect(drawn('wb_draw_latex')).toHaveLength(1);
    expect(drawn('wb_draw_line')).toEqual([]);
    expect(drawn('wb_draw_shape')).toEqual([]);
    expect(drawn('wb_transform')).toEqual([]);
    expect(details.map((d) => [d.actionIndex, d.rule, d.outcome])).toEqual([
      [2, 'line.endpoints', 'dropped'],
      [3, 'box.coordinates', 'dropped'],
      [5, 'transform.geometry', 'dropped'],
    ]);
    expect(JSON.parse(JSON.stringify(out))).toEqual(out);
  });

  it('a finite number of any size is valid; a derived connector end that is not finite goes in the final sweep, alone', () => {
    // Two formulas 3.4e308 apart: each coordinate is finite, their difference is not, so the
    // connector between them has no finite ends. The sweep drops the connector only.
    const { codes, details, drawn, out } = guard([
      speech('a'),
      latex('x = 1', -1.7e308, 40, { elementId: 'far_left' }),
      latex('x = 2', 1.7e308, 40, { elementId: 'far_right' }),
      op('wb_draw_line', { from: 'far_left', to: 'far_right' }),
      speech('b'),
    ]);
    expect(drawn('wb_draw_latex').map((f) => [f.latex, f.x, f.y])).toEqual([
      ['x = 1', -1.7e308, 40],
      ['x = 2', 1.7e308, 40],
    ]);
    expect(drawn('wb_draw_line')).toEqual([]);
    expect(codes).toEqual(['WB_GUARD_NON_FINITE']);
    expect(details.map((d) => [d.actionIndex, d.code, d.rule, d.outcome])).toEqual([
      [3, 'WB_GUARD_NON_FINITE', 'numeric.non-finite', 'dropped'],
      // P2c. Each formula stands outside the width, and each is a group at most 960 wide,
      // so step 5a would translate it inside. At this size the sum loses its last units:
      // −1.7e308 + (1.7e308 + 20) is 0, not 20. A fit that does not bring the group inside
      // is not applied: both formulas stay exactly as written, and each says so (§4.13: a
      // finite value of any size is valid, and nothing is dropped for it).
      [1, 'WB_LAYOUT_UNRESOLVED', 'layout.no-progress', 'corrected'],
      [2, 'WB_LAYOUT_UNRESOLVED', 'layout.no-progress', 'corrected'],
    ]);
    expect(JSON.parse(JSON.stringify(out))).toEqual(out);
    expect(valid(out)).toEqual([]);
  });
});

describe('P2a: supported primitives only (plan §4.4.1, L-11)', () => {
  it('a shape other than the point marker is refused as before', () => {
    const { codes, details, drawn } = guard([
      speech('a'),
      latex('y = 1', 60, 40),
      op('wb_draw_shape', { shape: 'rectangle', x: 10, y: 600, width: 100, height: 60 }),
      op('wb_draw_shape', { shape: 'circle', x: 10, y: 600, width: 30, height: 30 }),
      op('wb_draw_shape', { shape: 'circle', x: 10, y: 600, width: 12, height: 16 }),
      op('wb_draw_shape', { shape: 'triangle', x: 10, y: 600, width: 10, height: 10 }),
      op('wb_draw_chart', { x: 10, y: 600, width: 100, height: 60 }),
      op('wb_draw_code', { x: 10, y: 600, code: 'x = 1' }),
      op('wb_draw_shape', { shape: 'circle', x: 10, y: 600, width: 8, height: 8 }),
      speech('b'),
    ]);
    expect(codes).toEqual(['WB_GUARD_PROJECTION']);
    expect(details.map((d) => [d.actionIndex, d.rule, d.outcome])).toEqual([
      [2, 'shape.kind', 'dropped'],
      [3, 'shape.kind', 'dropped'],
      [4, 'shape.kind', 'dropped'],
      [5, 'shape.kind', 'dropped'],
      [6, 'type.unsupported', 'dropped'],
      [7, 'type.unsupported', 'dropped'],
      // P2c: the formula and the marker are one group (same step, left half). The marker
      // was written at x 10, left of x 20, so the group is translated whole by 10.
      [1, 'layout.group-fit', 'corrected'],
    ]);
    // The one supported shape, a circle 8–24 wide, is kept below the old bottom, and it
    // keeps its place against the formula of its group: (10, 600) and (60, 40), both + 10.
    expect(drawn('wb_draw_shape')).toEqual([
      expect.objectContaining({ shape: 'circle', x: 20, y: 600, width: 8, height: 8 }),
    ]);
    expect(drawn('wb_draw_latex')[0]).toMatchObject({ x: 70, y: 40 });
  });
});

describe('P2a: a connector is derived from the written boxes, with no clamp (plan §4.4.2 stage 6)', () => {
  it('two formulas below the old bottom: the connector joins them there', () => {
    const { codes, drawn } = guard([
      speech('a'),
      latex('2x = 6', 60, 800, { elementId: 'e1' }),
      latex('x = 3', 60, 1000, { elementId: 'e2' }),
      op('wb_draw_line', { from: 'e1', to: 'e2' }),
      speech('b'),
    ]);
    expect(codes).toEqual([]);
    // Boxes 400 × 80 at y 800 and y 1000, 120 apart: the segment joins the centres
    // (x 260), from 6 under the first box (880 + 6) to 6 above the second (1000 − 6).
    expect(drawn('wb_draw_line')[0]).toMatchObject({
      from: 'wb_1',
      to: 'wb_2',
      startX: 260,
      startY: 886,
      endX: 260,
      endY: 994,
    });
  });
});

interface FixtureBoard {
  id: string;
  input: Action[];
}
const fixture = (name: string) =>
  JSON.parse(
    readFileSync(
      fileURLToPath(new URL(`./fixtures/whiteboard-guard-v16/${name}`, import.meta.url)),
      'utf8',
    ),
  );
const FIXTURE_BOARDS: FixtureBoard[] = [
  ...(fixture('baseline.json') as FixtureBoard[]),
  ...(
    fixture('lesson-336-boards.json') as { boards: { scene: number; input: Action[] }[] }
  ).boards.map((board) => ({ id: `lesson-336 scene ${board.scene}`, input: board.input })),
];

/**
 * The normalised authored geometry of one written operation, read from the Writer's own
 * fields by the plan's table. Null for a connector, whose ends are derived, and for an
 * operation with no geometry (a delete, a transform that rewrites a line).
 */
function authoredGeometry(action: Fields): Fields | null {
  const { type } = action;
  if (type === 'wb_draw_line') {
    if (action.from !== undefined || action.to !== undefined) return null;
    return { startX: action.startX, startY: action.startY, endX: action.endX, endY: action.endY };
  }
  if (type === 'wb_transform') {
    return action.kind === 'geometric' ? { dx: action.dx ?? 0, dy: action.dy ?? 0 } : null;
  }
  if (type === 'wb_draw_shape') {
    return { x: action.x, y: action.y, width: action.width, height: action.height };
  }
  if (type === 'wb_draw_table') {
    const rows = (action.data as unknown[]).length;
    return {
      x: action.x,
      y: action.y,
      width: Math.min((action.width as number | undefined) ?? 400, 960),
      height: Math.max((action.height as number | undefined) ?? 0, rows * 36),
    };
  }
  if (type === 'wb_draw_text' || type === 'wb_draw_latex') {
    return {
      x: action.x,
      y: action.y,
      width: Math.min((action.width as number | undefined) ?? 400, 960),
      height: (action.height as number | undefined) ?? (type === 'wb_draw_text' ? 100 : 80),
    };
  }
  return null;
}

/** The box a connector is routed from: a line by the box of its two ends, at least 1 × 1. */
function routingBox(drawing: Fields): BoardBox {
  if (drawing.startX !== undefined) {
    const xs = [drawing.startX as number, drawing.endX as number];
    const ys = [drawing.startY as number, drawing.endY as number];
    return {
      x: Math.min(...xs),
      y: Math.min(...ys),
      width: Math.max(Math.abs(xs[0]! - xs[1]!), 1),
      height: Math.max(Math.abs(ys[0]! - ys[1]!), 1),
    };
  }
  return {
    x: drawing.x as number,
    y: drawing.y as number,
    width: drawing.width as number,
    height: drawing.height as number,
  };
}

/**
 * Review of P2a, finding 6. The operations the guard refuses on these fixtures, stated by
 * hand: board → the action indices that are not stored. Every other board keeps every
 * operation. The reference below reads this table, never the guard's own evidence.
 */
const DROPPED: Record<string, number[]> = {
  // `\text{slope} = 3`: a formula outside the grammar.
  'F-STRIP-01': [3],
  // A connector to `e9`, a name no drawing has.
  'F-REF-01': [2],
  // A connector to `e2`, which is drawn in a later step.
  'F-REF-02': [2],
  // A connector from `e1`, erased in the step before it.
  'F-REF-03': [6],
  // A connector from `e1` to `e1`.
  'F-CONN-01': [2],
  // A transform that would write a sacred text on the board.
  'F-TR-05': [3],
  // A delete of `text_rule`, an element of the slide and not a drawing of the board.
  'F-DEL-01': [3],
  // A delete, in the last step, of a drawing of that step.
  'F-DEL-02': [4],
};

/**
 * P2c. What the group layout adds to the normalised authored geometry, stated by hand: board
 * → drawing → `dy` (moved straight down by; a negative number is a label nudged up) or a
 * label's own size. No entry moves a drawing sideways, and no fixture needs a fit into the
 * width. Each number is derived, with its rule, in the test of its board
 * (`…-v16-baseline.test.ts`, `…-v16-lesson-336.test.ts`). A connector follows from the final
 * boxes of its two ends.
 */
const LAID_OUT: Record<string, Record<string, { dy?: number; width?: number; height?: number }>> = {
  'N-CONN-01': { wb_2: { dy: 28 } },
  'N-REG-01': { wb_3: { dy: 10 } },
  // The label is nudged up. The slope arrow `wb_7`, a line alone on its diagram, stays.
  'U-GRAPH-01': { wb_3: { dy: -34 } },
  'F-LAY-05': { wb_2: { dy: 78 } },
  'lesson-336 scene 8': { wb_6: { width: 78, height: 36 }, wb_8: { width: 78, height: 36 } },
  'lesson-336 scene 12': {
    wb_3: { dy: 88 },
    wb_4: { dy: 16 },
    wb_5: { dy: 16 },
    wb_6: { dy: 24 },
    wb_7: { dy: 24 },
    wb_8: { dy: 32 },
    wb_9: { dy: 98 },
    wb_10: { dy: 186 },
  },
  // wb_9: one row down inside its group (88), then with its group (154).
  'lesson-336 scene 21': { wb_7: { dy: 66 }, wb_8: { dy: 154 }, wb_9: { dy: 242 } },
  'lesson-336 scene 22': { wb_7: { dy: 66 } },
  // wb_10: one row down inside its group (22), then with its group (278).
  'lesson-336 scene 24': {
    wb_7: { dy: 168 },
    wb_8: { dy: 168 },
    wb_9: { dy: 278 },
    wb_10: { dy: 300 },
  },
  'lesson-336 scene 25': {
    wb_7: { dy: 66 },
    wb_8: { dy: 154 },
    wb_9: { dy: 242 },
    wb_10: { dy: 350 },
  },
};

/**
 * One fixture board against its reference: every stored operation is the written one (the
 * hand-stated drops left out), its geometry is the normalised authored geometry plus what
 * {@link LAID_OUT} states, and a connector's ends are the route between its two final boxes.
 * Returns what it compared.
 */
function compareWithReference(board: FixtureBoard) {
  const counted = { boards: 0, authored: 0, connectors: 0 };
  const { details, board: storedBoard } = guard(board.input);
  expect(details.length).toBeLessThan(48);
  // A movement is recorded exactly on the boards the table names.
  const moved = details.some(
    (detail) => detail.code === 'WB_LAYOUT_REFLOW' || detail.code === 'WB_LAYOUT_GROUP_MOVE',
  );
  expect(moved).toBe(LAID_OUT[board.id] !== undefined);
  const operations = storedBoard.filter((action) => OPERATION.test(String(action.type)));
  if (operations.length === 0) return counted;

  // The stored operations are the written ones without the stated drops, in their order.
  const dropped = DROPPED[board.id] ?? [];
  const written = (board.input as unknown as Fields[]).filter(
    (action, index) => OPERATION.test(String(action.type)) && !dropped.includes(index),
  );
  expect(operations.map((action) => action.type)).toEqual(written.map((action) => action.type));
  counted.boards += 1;

  const byId = new Map(
    operations
      .filter((action) => String(action.type).startsWith('wb_draw_'))
      .map((action) => [String(action.elementId), action]),
  );
  operations.forEach((operation, k) => {
    const authored = authoredGeometry(written[k]!);
    if (authored) {
      // The reference reads numbers the Writer wrote; a missing one would compare nothing.
      for (const value of Object.values(authored)) expect(typeof value).toBe('number');
      const added = String(operation.type).startsWith('wb_draw_')
        ? (LAID_OUT[board.id]?.[String(operation.elementId)] ?? {})
        : {};
      const expected: Fields = { ...authored };
      for (const key of ['y', 'startY', 'endY']) {
        if (key in expected) expected[key] = (expected[key] as number) + (added.dy ?? 0);
      }
      if (added.width !== undefined) expected.width = added.width;
      if (added.height !== undefined) expected.height = added.height;
      expect(Object.fromEntries(Object.keys(expected).map((key) => [key, operation[key]]))).toEqual(
        expected,
      );
      counted.authored += 1;
    } else if (operation.type === 'wb_draw_line') {
      const ends = boardConnectorEndpoints(
        routingBox(byId.get(String(operation.from))!),
        routingBox(byId.get(String(operation.to))!),
      );
      expect({
        startX: operation.startX,
        startY: operation.startY,
        endX: operation.endX,
        endY: operation.endY,
      }).toEqual(ends);
      counted.connectors += 1;
    }
  });
  return counted;
}

describe('on every fixture the output geometry is the normalised authored geometry, plus what the layout states', () => {
  it.each(FIXTURE_BOARDS.map((board) => [board.id, board] as const))('%s', (_id, board) => {
    compareWithReference(board);
  });

  it('the two tables name boards of the corpus', () => {
    const ids = FIXTURE_BOARDS.map((board) => board.id);
    expect(ids).toEqual(expect.arrayContaining(Object.keys(DROPPED)));
    expect(ids).toEqual(expect.arrayContaining(Object.keys(LAID_OUT)));
  });

  // Counted here, in this test's own loop, so the totals hold whichever tests ran before.
  it('the corpus is a meaningful one (counted here, whatever ran before)', () => {
    expect(FIXTURE_BOARDS).toHaveLength(78);
    const total = { boards: 0, authored: 0, connectors: 0 };
    for (const board of FIXTURE_BOARDS) {
      const counted = compareWithReference(board);
      total.boards += counted.boards;
      total.authored += counted.authored;
      total.connectors += counted.connectors;
    }
    // The two fixtures write 263 texts, formulas, tables, free lines and markers, of which
    // the guard refuses one (a formula outside the grammar), and 5 connectors, of which it
    // refuses four (unknown, forward, erased and self references).
    expect(total).toEqual({ boards: 78, authored: 262, connectors: 1 });
  });
});
