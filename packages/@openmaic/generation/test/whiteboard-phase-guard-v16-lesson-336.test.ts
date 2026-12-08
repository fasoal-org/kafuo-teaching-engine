/**
 * Lecture whiteboard re-flow on the REAL boards of lesson 336 (owner, 8 Dec 2026). The
 * fixture `fixtures/whiteboard-guard-v16/lesson-336-boards.json` holds the writer's action
 * lists of six boards of the 7 Dec 2026 build, rebuilt from the stored scenes and the guard
 * evidence (its `source` says how, and what is not known). On that build the re-flow left
 * two headings on top of formulas with 300 px of the second column free (scene 24), split
 * headings from their formulas, skipped rows of the second column (scenes 21, 24, 25), moved
 * a point label away from its dot (scene 8) and erased teaching content (scenes 12, 25).
 *
 * Vertical expandable whiteboard, P2a (plan v1.4 §4.2, §4.4.2): that re-flow is disconnected
 * and the guard lays nothing out until the group layout of P2c. Between the two the output
 * of these six boards is what the writer wrote: every drawing kept, at its written position,
 * with the default size of its kind, and no layout finding. Every expectation below that
 * changed for it says what it was; the overlaps the written positions hold are stated in
 * `AUTHORED_OVERLAPS`, and P2c closes that table.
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

const SCENES = [8, 12, 21, 22, 24, 25];

/**
 * P2a. `placed` records each box of that build before its re-flow, which is AFTER the old
 * per-drawing placement (stacked lines spaced 80 apart, then every box clamped above y 542).
 * The guard no longer applies that placement, so these three drawings keep the box the
 * writer wrote instead of the recorded one. Every other box of `placed` is still reproduced.
 */
const WRITTEN: Record<number, Record<string, Box>> = {
  // `b=3, y=2x+3` was written beside `y=mx+b`, at y 120, and had been spaced down to y 200.
  12: { wb_3: [400, 120, 400, 80] },
  // The two headings were written at y 360 and 440, on the rows of the lines before them,
  // and had been spaced down and clamped to y 442.
  24: { wb_7: [50, 360, 400, 100], wb_9: [50, 440, 400, 100] },
};

/**
 * P2a. The overlapping content pairs the writer's own positions hold, `[earlier, later]`, by
 * the shared estimate (a formula: its 400 × 80 box; a text: its rendered lines). The old
 * re-flow resolved every one of them; nothing does between P2a and P2c, and no finding
 * reports them. The group layout of P2c closes this table.
 */
const AUTHORED_OVERLAPS: Record<number, [string, string][]> = {
  // The two coordinate labels' default boxes, written at y 105 and 180: they share 5 px.
  8: [['wb_6', 'wb_8']],
  // `b=3, …` at x 400 reaches 40 px into `y=mx+b`; the last three lines were written at
  // y 462, 22 px above the end of the line at y 440, and beside each other 360 and 80 apart.
  12: [
    ['wb_2', 'wb_3'],
    ['wb_8', 'wb_9'],
    ['wb_8', 'wb_10'],
    ['wb_9', 'wb_10'],
    ['wb_9', 'wb_11'],
  ],
  // The last three lines were all written at (60, 462), on the line at y 440.
  21: [
    ['wb_6', 'wb_7'],
    ['wb_6', 'wb_8'],
    ['wb_7', 'wb_8'],
    ['wb_6', 'wb_9'],
    ['wb_7', 'wb_9'],
    ['wb_8', 'wb_9'],
  ],
  22: [['wb_6', 'wb_7']],
  // Each heading was written on the formula before it (wb_7 on wb_5, wb_9 on wb_6), and
  // the two last formulas at (220, 462), on wb_6, on wb_9 and on each other.
  24: [
    ['wb_5', 'wb_7'],
    ['wb_6', 'wb_8'],
    ['wb_6', 'wb_9'],
    ['wb_8', 'wb_9'],
    ['wb_6', 'wb_10'],
    ['wb_8', 'wb_10'],
    ['wb_9', 'wb_10'],
  ],
  // The last four lines were written at y 462 and 442, on the line at y 440 and on each
  // other.
  25: [
    ['wb_6', 'wb_7'],
    ['wb_6', 'wb_8'],
    ['wb_7', 'wb_8'],
    ['wb_6', 'wb_9'],
    ['wb_7', 'wb_9'],
    ['wb_8', 'wb_9'],
    ['wb_6', 'wb_10'],
    ['wb_7', 'wb_10'],
    ['wb_8', 'wb_10'],
    ['wb_9', 'wb_10'],
  ],
};
/** Scene 8's pair shares 5 px of height: an overlap by area, below the 8 px a learner sees. */
const VISIBLE_OVERLAPS: Record<number, [string, string][]> = { ...AUTHORED_OVERLAPS, 8: [] };

describe('g5.v16 guard on the real boards of lesson 336: the written geometry is kept (no layout until P2c)', () => {
  it('reads the six boards', () => {
    expect(fixture.source).toContain('stage-kw71m1X3Y4xg');
    expect(fixture.boards.map((entry) => entry.scene)).toEqual(SCENES);
  });

  // Expandable whiteboard P2a. Was: every box equalled `placed`, read through the re-flow's
  // `original` evidence. No layout detail exists now, and the three drawings of `WRITTEN`
  // keep the written box instead of the spaced and clamped one.
  it.each(SCENES)(
    'scene %i: every box is the one the writer wrote, which is the recorded one except where the old placement had moved it',
    (scene) => {
      const { input, placed, layout, boxOf } = run(scene);
      const names = input
        .filter((action) => action.type.startsWith('wb_draw_'))
        .map((action) => String((action as unknown as Fields).elementId));
      expect(layout).toEqual([]);
      expect(Object.fromEntries(Object.keys(placed).map((name) => [name, boxOf(name)]))).toEqual({
        ...placed,
        ...WRITTEN[scene],
      });
      expect(names).toEqual(expect.arrayContaining(Object.keys(placed)));
      // And each of them is the fixture input itself, with the default size of its kind.
      for (const action of input as unknown as Fields[]) {
        if (action.type !== 'wb_draw_latex' && action.type !== 'wb_draw_text') continue;
        expect(boxOf(String(action.elementId))).toEqual([
          action.x,
          action.y,
          action.width ?? 400,
          action.height ?? (action.type === 'wb_draw_text' ? 100 : 80),
        ]);
      }
    },
  );

  // Expandable whiteboard P2a. Was: no overlap was left (by area and by the visible 8 px)
  // and no `WB_LAYOUT_UNRESOLVED` was reported. Now: the overlaps of `AUTHORED_OVERLAPS`
  // stay, and no layout finding of any kind is reported.
  it.each(SCENES)(
    'scene %i: every drawing is kept, nothing is erased, speech and order stand, nothing is laid out',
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
      expect(overlaps(out)).toEqual(AUTHORED_OVERLAPS[scene]);
      expect(overlaps(out, true)).toEqual(VISIBLE_OVERLAPS[scene]);
      expect(layout).toEqual([]);
      expect(JSON.parse(JSON.stringify(details))).toEqual(details);
    },
  );

  // Expandable whiteboard P2a. Was (old re-flow): the two headings continued in the second
  // column with their formulas (wb_7 → (530, 40), wb_8 → (560, 84), wb_9 → (530, 172),
  // wb_10 → (560, 216)), wb_3 and wb_5 moved sideways from x 180 to 80, and six
  // `WB_LAYOUT_REFLOW` details said so (`layout.column-fit` × 2, `layout.column-overflow` × 4).
  // The assertions on that result are gone with it: each heading 8 px above its formula,
  // both columns read top down, the second column's four lines.
  it('scene 24: the two headings and their formulas stay where the writer wrote them', () => {
    const { layout, drawn, boxOf } = run(24);
    expect(Object.fromEntries(drawn.map((f) => [f.elementId, boxOf(String(f.elementId))]))).toEqual(
      {
        wb_1: [60, 40, 400, 80],
        wb_2: [50, 120, 400, 100],
        wb_3: [180, 200, 400, 80],
        wb_4: [50, 280, 400, 100],
        wb_5: [180, 360, 400, 80],
        wb_6: [60, 440, 400, 80],
        wb_7: [50, 360, 400, 100],
        wb_8: [220, 462, 400, 80],
        wb_9: [50, 440, 400, 100],
        wb_10: [220, 462, 400, 80],
      },
    );
    expect(layout).toEqual([]);
  });

  // Expandable whiteboard P2a. Was (old re-flow): wb_2, wb_3 and wb_4 moved sideways to
  // x 80 and the four last lines continued in the second column at (520, 40), (520, 128),
  // (520, 216) and (520, 304). The assertions on that result are gone with it: the first
  // column's six lines in order, both columns read top down, the second column's four lines.
  it('scene 25: every line stays where the writer wrote it, and nothing is erased', () => {
    const { drawn, boxOf, out, layout } = run(25);
    expect(Object.fromEntries(drawn.map((f) => [f.elementId, boxOf(String(f.elementId))]))).toEqual(
      {
        wb_1: [40, 40, 400, 100],
        wb_2: [150, 120, 400, 80],
        wb_3: [300, 200, 400, 100],
        wb_4: [400, 280, 400, 80],
        wb_5: [40, 360, 400, 80],
        wb_6: [40, 440, 400, 80],
        wb_7: [40, 462, 400, 80],
        wb_8: [40, 462, 400, 80],
        wb_9: [300, 462, 400, 80],
        wb_10: [40, 442, 400, 100],
      },
    );
    expect(layout).toEqual([]);
    expect(out.some((action) => action.type === 'wb_delete')).toBe(false);
    expect(drawn.map((f) => f.latex ?? f.content)).toEqual(
      expect.arrayContaining(['C=75+20n', 'العرض Y']),
    );
  });

  // Expandable whiteboard P2a. Was (old re-flow), scene 21: the three last lines continued
  // in the second column at (540, 40), (540, 128), (540, 216), and wb_2 and wb_4 moved
  // sideways to x 80; scene 22: wb_7 continued at (540, 40) with one
  // `layout.column-overflow` detail. The "both columns read top down" assertions are gone
  // with that result.
  it('scenes 21 and 22: the lines written at the bottom edge stay there, and no line moves sideways', () => {
    const first = run(21);
    expect(['wb_7', 'wb_8', 'wb_9'].map((name) => first.boxOf(name))).toEqual([
      [60, 462, 400, 80],
      [60, 462, 400, 80],
      [60, 462, 400, 80],
    ]);
    expect([first.boxOf('wb_2'), first.boxOf('wb_4')]).toEqual([
      [320, 120, 400, 80],
      [230, 280, 400, 80],
    ]);
    expect(first.layout).toEqual([]);

    const second = run(22);
    expect(second.boxOf('wb_7')).toEqual([60, 462, 400, 80]);
    expect(second.boxOf('wb_2')).toEqual([280, 120, 400, 80]);
    expect(second.layout).toEqual([]);
    expect(second.out.filter((action) => action.type === 'wb_transform')).toHaveLength(1);
  });

  // Expandable whiteboard P2a. Was: `b=3, y=2x+3` had been spaced to y 200 and the re-flow
  // moved it sideways to x 80; wb_9 moved to x 520, and wb_10 and wb_11 took the free rows
  // above, (520, 40) and (520, 128), with a reason that said so. The assertions on that
  // result are gone with it: the first column reads top down and the second does not.
  it('scene 12: part (a)’s answer stays on the board, where the writer wrote it, and so do the last three lines', () => {
    const { drawn, boxOf, out, layout } = run(12);
    expect(out.some((action) => action.type === 'wb_delete')).toBe(false);
    expect(drawn.find((f) => f.elementId === 'wb_3')).toMatchObject({
      latex: 'b=3, y=2x+3',
      x: 400,
      y: 120,
    });
    expect(['wb_9', 'wb_10', 'wb_11'].map((name) => boxOf(name))).toEqual([
      [400, 462, 400, 80],
      [40, 462, 400, 80],
      [480, 462, 400, 80],
    ]);
    expect(layout).toEqual([]);
  });

  // Expandable whiteboard P2a. Was: each label took a box of its own size, 78 × 36, at its
  // written position, with two `layout.label-fit` details. Label fit returns with the group
  // layout (P2c); until then a label written without a size has the default 400 × 80 box.
  it('scene 8: each point label keeps its written place beside its dot, in the default box', () => {
    const { drawn, boxOf, layout } = run(8);
    expect(boxOf('wb_6')).toEqual([580, 180, 400, 80]);
    expect(boxOf('wb_8')).toEqual([580, 105, 400, 80]);
    expect(layout).toEqual([]);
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
