/**
 * Lecture whiteboard re-flow on the REAL boards of lesson 336 (owner, 8 Dec 2026). The
 * fixture `fixtures/whiteboard-guard-v16/lesson-336-boards.json` holds the writer's action
 * lists of six boards of the 7 Dec 2026 build, rebuilt from the stored scenes and the guard
 * evidence (its `source` says how, and what is not known). On that build the re-flow left
 * two headings on top of formulas with 300 px of the second column free (scene 24), split
 * headings from their formulas, skipped rows of the second column (scenes 21, 24, 25), moved
 * a point label away from its dot (scene 8) and erased teaching content (scenes 12, 25).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import type { Action } from '@openmaic/dsl';
import {
  boardBoxesOverlap,
  boardContentBox,
  checkLectureBoardPhase,
  normalizeLectureBoard,
  type LectureBoardGuardDetail,
} from '@openmaic/generation';

type Fields = Record<string, unknown>;
type Box = [number, number, number, number];

interface Board {
  scene: number;
  note: string;
  input: Action[];
  placed: Record<string, Box>;
}

const fixture = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL('./fixtures/whiteboard-guard-v16/lesson-336-boards.json', import.meta.url),
    ),
    'utf8',
  ),
) as { source: string; boards: Board[] };
const board = (scene: number): Board => fixture.boards.find((entry) => entry.scene === scene)!;

function run(scene: number) {
  const { input, placed } = board(scene);
  let codes: string[] = [];
  let details: LectureBoardGuardDetail[] = [];
  const out = normalizeLectureBoard(input, {
    eligible: true,
    profile: 'g5.v16',
    onBoardFindings: (findings) => {
      codes = findings.codes;
      details = findings.details ?? [];
    },
  });
  const drawn = (out as unknown as Fields[]).filter((action) =>
    String(action.type).startsWith('wb_draw_'),
  );
  const byName = new Map(drawn.map((action) => [String(action.elementId), action]));
  const boxOf = (name: string): Box => {
    const f = byName.get(name)!;
    return [f.x, f.y, f.width, f.height] as Box;
  };
  const layout = details.filter((detail) => detail.code.startsWith('WB_LAYOUT_'));
  return { input, placed, out, codes, details, layout, drawn, byName, boxOf };
}

/** Content pairs that overlap by the shared estimate, read as playback builds the board. */
function overlaps(actions: readonly Action[], visible = false): [string, string][] {
  const live = new Map<string, NonNullable<ReturnType<typeof boardContentBox>>>();
  const pairs: [string, string][] = [];
  for (const action of actions as unknown as Fields[]) {
    const id = String(action.elementId ?? '');
    if (action.type === 'wb_delete') live.delete(id);
    const box = boardContentBox(action);
    if (!box) continue;
    for (const [other, placed] of live) {
      const wide = Math.min(box.x + box.width, placed.x + placed.width) - Math.max(box.x, placed.x);
      const high =
        Math.min(box.y + box.height, placed.y + placed.height) - Math.max(box.y, placed.y);
      if (visible ? wide >= 8 && high >= 8 : boardBoxesOverlap(box, placed))
        pairs.push([other, id]);
    }
    live.set(id, box);
  }
  return pairs;
}

/** The text and formula lines of one half of the board, in the order written. */
const column = (drawn: readonly Fields[], side: 'left' | 'right'): Fields[] =>
  drawn.filter((action) => {
    const box = boardContentBox(action);
    if (!box) return false;
    return side === 'left' ? box.x + box.width / 2 < 500 : box.x + box.width / 2 >= 500;
  });
const readsTopDown = (lines: readonly Fields[]): boolean =>
  lines.every((line, k) => k === 0 || (line.y as number) > (lines[k - 1]!.y as number));

const SCENES = [8, 12, 21, 22, 24, 25];

describe('g5.v16 re-flow on the real boards of lesson 336', () => {
  it('reads the six boards', () => {
    expect(fixture.source).toContain('stage-kw71m1X3Y4xg');
    expect(fixture.boards.map((entry) => entry.scene)).toEqual(SCENES);
  });

  it.each(SCENES)(
    'scene %i: the rebuilt input reproduces the boxes that build recorded before the re-flow',
    (scene) => {
      const { input, placed, layout, boxOf } = run(scene);
      const names = input
        .filter((action) => action.type.startsWith('wb_draw_'))
        .map((action) => String((action as unknown as Fields).elementId));
      const before = new Map<string, Box>();
      for (const name of Object.keys(placed)) before.set(name, boxOf(name));
      for (const detail of layout) {
        const name = String((input[detail.actionIndex] as unknown as Fields).elementId);
        const o = detail.original as { x: number; y: number; width: number; height: number };
        if (before.has(name)) before.set(name, [o.x, o.y, o.width, o.height]);
      }
      expect(Object.fromEntries(before)).toEqual(placed);
      expect(names).toEqual(expect.arrayContaining(Object.keys(placed)));
    },
  );

  it.each(SCENES)(
    'scene %i: every drawing is kept, nothing is erased, speech and order stand, no overlap is left',
    (scene) => {
      const { input, out, codes, details, layout, drawn } = run(scene);
      expect(codes).toEqual([]);
      expect(details.filter((detail) => detail.outcome !== 'corrected')).toEqual([]);
      const board = (action: Action) => action.type.startsWith('wb_');
      // Only board Actions change: everything else is the same objects in the same order.
      expect(out.filter((action) => !board(action))).toEqual(
        input.filter((action) => !board(action)),
      );
      const kinds = (actions: readonly Action[]) =>
        actions
          .filter((action) => board(action) && !/^wb_(open|clear|close)$/.test(action.type))
          .map((action) => action.type);
      expect(kinds(out)).toEqual(kinds(input));
      expect(out.filter((action) => action.type === 'wb_delete')).toEqual([]);
      expect(drawn.map((action) => action.latex ?? action.content ?? action.type)).toHaveLength(
        input.filter((action) => action.type.startsWith('wb_draw_')).length,
      );
      expect(checkLectureBoardPhase(out, { profile: 'g5.v16' })).toEqual([]);
      expect(overlaps(out)).toEqual([]);
      expect(overlaps(out, true)).toEqual([]);
      expect(layout.filter((detail) => detail.code === 'WB_LAYOUT_UNRESOLVED')).toEqual([]);
      expect(JSON.parse(JSON.stringify(details))).toEqual(details);
    },
  );

  it('scene 24: the two headings continue in the second column with their formulas, top down, no row skipped', () => {
    const { layout, drawn, boxOf, input } = run(24);
    // Before: wb_7 (50,360) and wb_9 (50,440) stayed on wb_5 and wb_6 as unresolved; wb_8
    // went to (560,40) and wb_10 to (560,448).
    expect(Object.fromEntries(drawn.map((f) => [f.elementId, boxOf(String(f.elementId))]))).toEqual(
      {
        wb_1: [60, 40, 400, 80],
        wb_2: [50, 120, 400, 100],
        wb_3: [80, 200, 400, 80],
        wb_4: [50, 280, 400, 100],
        wb_5: [80, 360, 400, 80],
        wb_6: [60, 440, 400, 80],
        wb_7: [530, 40, 400, 100],
        wb_8: [560, 84, 400, 80],
        wb_9: [530, 172, 400, 100],
        wb_10: [560, 216, 400, 80],
      },
    );
    // Each heading is directly above the formula it introduces: 8 px under the heading's line.
    for (const [heading, formula] of [
      ['wb_7', 'wb_8'],
      ['wb_9', 'wb_10'],
    ] as const) {
      const text = boardContentBox(drawn.find((f) => f.elementId === heading)!)!;
      expect(boxOf(formula)[1] - (text.y + text.height)).toBeCloseTo(8);
      expect(Math.abs(boxOf(formula)[0] - text.x)).toBeLessThanOrEqual(40);
    }
    expect(readsTopDown(column(drawn, 'left'))).toBe(true);
    expect(readsTopDown(column(drawn, 'right'))).toBe(true);
    expect(column(drawn, 'right').map((f) => f.elementId)).toEqual([
      'wb_7',
      'wb_8',
      'wb_9',
      'wb_10',
    ]);
    const named = (index: number) => (input[index] as unknown as Fields).elementId;
    expect(layout.map((d) => [named(d.actionIndex), d.code, d.rule]).sort()).toEqual(
      [
        ['wb_3', 'WB_LAYOUT_REFLOW', 'layout.column-fit'],
        ['wb_5', 'WB_LAYOUT_REFLOW', 'layout.column-fit'],
        ['wb_7', 'WB_LAYOUT_REFLOW', 'layout.column-overflow'],
        ['wb_8', 'WB_LAYOUT_REFLOW', 'layout.column-overflow'],
        ['wb_9', 'WB_LAYOUT_REFLOW', 'layout.column-overflow'],
        ['wb_10', 'WB_LAYOUT_REFLOW', 'layout.column-overflow'],
      ].sort(),
    );
    // The two formulas whose 400-wide box reached into the second column (x 180 → 580)
    // moved sideways only: same row, same size.
    expect(layout.find((d) => named(d.actionIndex) === 'wb_3')).toMatchObject({
      original: { x: 180, y: 200, width: 400, height: 80 },
      corrected: { x: 80, y: 200, width: 400, height: 80 },
    });
  });

  it('scene 25: the second column takes the four last lines in order, and nothing is erased', () => {
    const { drawn, boxOf, out } = run(25);
    // Before: wb_2 and wb_3 were erased, and the lines landed at (520,40), (520,368),
    // (300,128) and (520,448).
    expect(Object.fromEntries(drawn.map((f) => [f.elementId, boxOf(String(f.elementId))]))).toEqual(
      {
        wb_1: [40, 40, 400, 100],
        wb_2: [80, 120, 400, 80],
        wb_3: [80, 200, 400, 100],
        wb_4: [80, 280, 400, 80],
        wb_5: [40, 360, 400, 80],
        wb_6: [40, 440, 400, 80],
        wb_7: [520, 40, 400, 80],
        wb_8: [520, 128, 400, 80],
        wb_9: [520, 216, 400, 80],
        wb_10: [520, 304, 400, 100],
      },
    );
    expect(out.some((action) => action.type === 'wb_delete')).toBe(false);
    expect(drawn.map((f) => f.latex ?? f.content)).toEqual(
      expect.arrayContaining(['C=75+20n', 'العرض Y']),
    );
    // Each offer's heading is still directly above its own equation.
    expect(column(drawn, 'left').map((f) => f.latex ?? f.content)).toEqual([
      'العرض X',
      'C=75+20n',
      'العرض Y',
      'C=35n',
      '75+20n=35n',
      '75+20n-20n=35n-20n',
    ]);
    expect(readsTopDown(column(drawn, 'left'))).toBe(true);
    expect(readsTopDown(column(drawn, 'right'))).toBe(true);
    expect(column(drawn, 'right').map((f) => f.elementId)).toEqual([
      'wb_7',
      'wb_8',
      'wb_9',
      'wb_10',
    ]);
  });

  it('scenes 21 and 22: the continuation fills the second column from the top with no gap', () => {
    const first = run(21);
    // Before: y 40, 368, 448.
    expect(['wb_7', 'wb_8', 'wb_9'].map((name) => first.boxOf(name))).toEqual([
      [540, 40, 400, 80],
      [540, 128, 400, 80],
      [540, 216, 400, 80],
    ]);
    // The two lines that reached into the second column moved sideways, on their own rows.
    expect([first.boxOf('wb_2'), first.boxOf('wb_4')]).toEqual([
      [80, 120, 400, 80],
      [80, 280, 400, 80],
    ]);
    expect(readsTopDown(column(first.drawn, 'left'))).toBe(true);
    expect(readsTopDown(column(first.drawn, 'right'))).toBe(true);

    const second = run(22);
    expect(second.boxOf('wb_7')).toEqual([540, 40, 400, 80]);
    // Nothing was in the continuation's way: no other line moves (wb_2 keeps its indent).
    expect(second.boxOf('wb_2')).toEqual([280, 120, 400, 80]);
    expect(second.layout.map((d) => d.rule)).toEqual(['layout.column-overflow']);
    expect(second.out.filter((action) => action.type === 'wb_transform')).toHaveLength(1);
  });

  it('scene 12: part (a)’s answer stays on the board; the last two lines take the only free place', () => {
    const { drawn, boxOf, out, layout, input } = run(12);
    expect(out.some((action) => action.type === 'wb_delete')).toBe(false);
    // Before: `b=3, y=2x+3` was erased and its row left empty.
    expect(drawn.find((f) => f.elementId === 'wb_3')).toMatchObject({
      latex: 'b=3, y=2x+3',
      x: 80,
      y: 200,
    });
    expect(['wb_9', 'wb_10', 'wb_11'].map((name) => boxOf(name))).toEqual([
      [520, 462, 400, 80],
      [520, 40, 400, 80],
      [520, 128, 400, 80],
    ]);
    // The writer filled the second column down to the bottom edge itself (wb_5, wb_7, wb_9),
    // so the two last lines cannot go under them: they take the free rows above, and the
    // evidence says so. This board does not read top down in its second column.
    expect(readsTopDown(column(drawn, 'left'))).toBe(true);
    expect(readsTopDown(column(drawn, 'right'))).toBe(false);
    const named = (index: number) => (input[index] as unknown as Fields).elementId;
    for (const name of ['wb_10', 'wb_11']) {
      expect(layout.find((d) => named(d.actionIndex) === name)!.reason).toContain(
        'it took the free place above them',
      );
    }
  });

  it('scene 8: each point label keeps its place beside its dot, in a box of its own size', () => {
    const { drawn, boxOf, layout } = run(8);
    // Before: `(0,8)` was a 400×80 box (drawn in its middle, 200 px from the dot) and
    // `(2,9)` was moved from y 105 down to y 268.
    expect(boxOf('wb_6')).toEqual([580, 180, 78, 36]);
    expect(boxOf('wb_8')).toEqual([580, 105, 78, 36]);
    expect(layout.map((d) => [d.code, d.rule])).toEqual([
      ['WB_LAYOUT_REFLOW', 'layout.label-fit'],
      ['WB_LAYOUT_REFLOW', 'layout.label-fit'],
    ]);
    const dots = drawn.filter((f) => f.type === 'wb_draw_shape') as { x: number; y: number }[];
    for (const [label, dot] of [
      ['wb_6', dots[0]!],
      ['wb_8', dots[1]!],
    ] as const) {
      const [x, y, width, height] = boxOf(label);
      const apart = Math.max(
        dot.x - (x + width),
        x - (dot.x + 10),
        dot.y - (y + height),
        y - (dot.y + 10),
      );
      expect(apart).toBeLessThanOrEqual(40);
    }
    // The derivation in the first column is untouched.
    expect(['wb_1', 'wb_2', 'wb_12'].map((name) => boxOf(name))).toEqual([
      [60, 40, 400, 80],
      [60, 120, 400, 80],
      [60, 200, 400, 80],
    ]);
  });
});
