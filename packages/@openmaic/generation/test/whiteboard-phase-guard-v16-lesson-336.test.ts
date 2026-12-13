/**
 * The group layout on the REAL boards of lesson 336 (owner, 8 Dec 2026). The fixture
 * `fixtures/whiteboard-guard-v16/lesson-336-boards.json` holds the action lists of six
 * boards of the 7 Dec 2026 build, rebuilt from the stored scenes and the guard evidence (its
 * `source` says how, and what is not known). On that build the old re-flow left two headings
 * on top of formulas (scene 24), split headings from their formulas, skipped rows of the
 * second column (scenes 21, 24, 25), moved a point label away from its dot (scene 8) and
 * erased teaching content (scenes 12, 25).
 *
 * Vertical expandable whiteboard, P2c (plan v1.4 §4.4): groups, then the layout sequence.
 * Every expectation below is stated by hand from the rules:
 * - a group is the drawings of one board step in one lane (left or right half), a heading
 *   with the formula right after it, or a graph with its points and labels;
 * - inside a group of lines, a row that shares its place with the row before it moves down,
 *   8 under it; inside a graph only a label changes: it takes its own size;
 * - a group that covers a group placed before it moves straight down as one unit, 8 under
 *   the bounds of what it covers. Nothing moves sideways, nothing is clamped, dropped,
 *   erased or shrunk, and there is no bottom.
 *
 * About the fixture input (review of P2a, finding 4). A `y` of 462 or 442 in this fixture
 * is NOT known to be what the Writer wrote: the old guard clamped a `y` below the board
 * before the evidence was written, and the fixture holds the clamped value. These boards
 * therefore say what the layout does with the fixture input; they are no evidence for how
 * far down a Writer writes.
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
  type LectureBoardGuardFindings,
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
  let findings: LectureBoardGuardFindings = { codes: [] };
  const out = normalizeLectureBoard(input, {
    eligible: true,
    profile: 'g5.v16',
    onBoardFindings: (found) => {
      findings = found;
    },
  });
  const details: LectureBoardGuardDetail[] = findings.details ?? [];
  const drawn = (out as unknown as Fields[]).filter((action) =>
    String(action.type).startsWith('wb_draw_'),
  );
  const byName = new Map(drawn.map((action) => [String(action.elementId), action]));
  const boxOf = (name: string): Box => {
    const f = byName.get(name)!;
    return [f.x, f.y, f.width, f.height] as Box;
  };
  const layout = details.filter((detail) => detail.code.startsWith('WB_LAYOUT_'));
  return { input, placed, out, findings, codes: findings.codes, details, layout, drawn, boxOf };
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
 * `placed` records each box of that build before its re-flow, which is AFTER the old
 * per-drawing placement (stacked lines spaced 80 apart, then every box clamped above y 542).
 * The guard does not apply that placement (P2a), so the fixture input of these three
 * drawings is another box than the recorded one.
 */
const INPUT: Record<number, Record<string, Box>> = {
  // `b=3, y=2x+3`: in the input beside `y=mx+b`, at y 120 (recorded: spaced down to 200).
  12: { wb_3: [400, 120, 400, 80] },
  // The two headings: in the input at y 360 and 440, on the rows of the lines before them
  // (recorded: spaced down and clamped to y 442).
  24: { wb_7: [50, 360, 400, 100], wb_9: [50, 440, 400, 100] },
};

/**
 * P2c. Every box the group layout changed, by hand. Every other box of every scene is the
 * fixture input, with the default size of its kind. A formula is 400 × 80; the one line of
 * a short text is `fontSize × 1.4 + 8` high inside its 400 × 100 box.
 */
const LAID_OUT: Record<number, Record<string, Box>> = {
  // Scene 8, the graph. The two coordinate labels were written as formulas with no size:
  // each takes its own box at the written x and y. `(0,8)` and `(2,9)` are 5 characters:
  // max(48, 14 × 5 + 8) = 78 wide, 36 high.
  8: { wb_6: [580, 180, 78, 36], wb_8: [580, 105, 78, 36] },
  // Scene 12. Every line is a group of one (each step writes one line in each half).
  // - wb_3 (x 400–800, y 120) shares 40 × 80 with wb_2 (x 40–440, y 120–200): under it,
  //   200 + 8 = 208, down to 288.
  // - wb_4 and wb_5 (y 280) share 8 px of height with wb_3: under it, 288 + 8 = 296 → 376.
  // - wb_6 and wb_7 (y 360) are covered by wb_4 and wb_5: 376 + 8 = 384 → 464.
  // - wb_8 (y 440) is covered by wb_6: 464 + 8 = 472 → 552.
  // - wb_9 (x 400–800, y 462) shares 2 px of height with wb_6 and wb_7 (not material) and
  //   40 × 70 with wb_8: under wb_8, 552 + 8 = 560 → 640.
  // - wb_10 (x 40–440, y 462) is covered by wb_8: 560; there it shares 40 × 80 with wb_9,
  //   so it goes on under wb_9: 640 + 8 = 648.
  // - wb_11 (x 480–880, y 462) shares 2 px of height with wb_7 and nothing else: it stays.
  12: {
    wb_3: [400, 208, 400, 80],
    wb_4: [40, 296, 400, 80],
    wb_5: [480, 296, 400, 80],
    wb_6: [40, 384, 400, 80],
    wb_7: [480, 384, 400, 80],
    wb_8: [40, 472, 400, 80],
    wb_9: [400, 560, 400, 80],
    wb_10: [40, 648, 400, 80],
  },
  // Scene 21. wb_6 stands at y 440–520 and the input has the last three lines at (60, 462).
  // - wb_7, a step of its own: under wb_6, 520 + 8 = 528 → 608.
  // - wb_8 and wb_9, one step: two rows, the second 8 under the first (462, then 542 + 8 =
  //   550). The group covers wb_6 and wb_7 and moves under the lower one: its top goes to
  //   608 + 8 = 616, by 154: wb_8 at 616, wb_9 at 550 + 154 = 704.
  21: { wb_7: [60, 528, 400, 80], wb_8: [60, 616, 400, 80], wb_9: [60, 704, 400, 80] },
  // Scene 22. wb_7 at (60, 462) is covered by wb_6 (y 440–520): 520 + 8 = 528.
  22: { wb_7: [60, 528, 400, 80] },
  // Scene 24. Each heading and the formula after it are one group and move by one vector.
  // - wb_7 (the heading, y 360, one line of 20 px: 36 high) lies on wb_5 (y 360–440), and
  //   its formula wb_8 (y 462) on wb_6 (y 440–520). The group goes under the lower of the
  //   two: its top, 360, to 520 + 8 = 528, by 168: wb_7 at 528, wb_8 at 462 + 168 = 630.
  // - wb_9 (the heading, y 440–476) and wb_10 (y 462): 14 px shared is not "beside" (not
  //   more than half of 36), so wb_10 is the next row, 476 + 8 = 484. The group lies on
  //   wb_6 and, at 484–564, on the first heading at 528–564: it goes under that group,
  //   whose bounds end at 630 + 80 = 710: its top, 440, to 718, by 278: wb_9 at 718, wb_10
  //   at 484 + 278 = 762.
  24: {
    wb_7: [50, 528, 400, 100],
    wb_8: [220, 630, 400, 80],
    wb_9: [50, 718, 400, 100],
    wb_10: [220, 762, 400, 80],
  },
  // Scene 25. wb_6 stands at y 440–520; the input has the next three lines at y 462 and
  // the answer at y 442.
  // - wb_7: under wb_6, 528 → 608.
  // - wb_8 (x 40): covered by wb_6 and wb_7: under wb_7, 608 + 8 = 616 → 696.
  // - wb_9 (x 300–700, the right half): covered by wb_6 and wb_7: 616; there it shares
  //   140 × 80 with wb_8: under it, 696 + 8 = 704 → 784.
  // - wb_10 (the answer, x 40): under wb_6, then under wb_7, wb_8 and wb_9 in turn:
  //   784 + 8 = 792.
  25: {
    wb_7: [40, 528, 400, 80],
    wb_8: [40, 616, 400, 80],
    wb_9: [300, 704, 400, 80],
    wb_10: [40, 792, 400, 100],
  },
};

/** `[drawing, code, rule, dy of a group move]`, as the details list them (what is not routine first). */
type Row = [string, string, string, number?];
const MOVE = 'WB_LAYOUT_GROUP_MOVE';
const REFLOW = 'WB_LAYOUT_REFLOW';
const EVIDENCE: Record<number, Row[]> = {
  // The y axis (wb_4, x 600, y 40–520) runs through both labels (x 580–658). The only free
  // place above it would be above the axis' top, far more than 40 away: reported.
  8: [
    ['wb_6', 'WB_LAYOUT_UNRESOLVED', 'layout.label-no-room'],
    ['wb_8', 'WB_LAYOUT_UNRESOLVED', 'layout.label-no-room'],
    ['wb_6', REFLOW, 'layout.label-fit'],
    ['wb_8', REFLOW, 'layout.label-fit'],
  ],
  12: [
    ['wb_3', MOVE, 'layout.group-down', 88],
    ['wb_4', MOVE, 'layout.group-down', 16],
    ['wb_5', MOVE, 'layout.group-down', 16],
    ['wb_6', MOVE, 'layout.group-down', 24],
    ['wb_7', MOVE, 'layout.group-down', 24],
    ['wb_8', MOVE, 'layout.group-down', 32],
    ['wb_9', MOVE, 'layout.group-down', 98],
    ['wb_10', MOVE, 'layout.group-down', 186],
  ],
  21: [
    ['wb_9', REFLOW, 'layout.flow-spacing'],
    ['wb_7', MOVE, 'layout.group-down', 66],
    ['wb_8', MOVE, 'layout.group-down', 154],
  ],
  22: [['wb_7', MOVE, 'layout.group-down', 66]],
  24: [
    ['wb_10', REFLOW, 'layout.flow-spacing'],
    ['wb_7', MOVE, 'layout.group-down', 168],
    ['wb_9', MOVE, 'layout.group-down', 278],
  ],
  25: [
    ['wb_7', MOVE, 'layout.group-down', 66],
    ['wb_8', MOVE, 'layout.group-down', 154],
    ['wb_9', MOVE, 'layout.group-down', 242],
    ['wb_10', MOVE, 'layout.group-down', 350],
  ],
};

/**
 * Pairs that share less than 8 px of height: an overlap by area alone, which the shared
 * predicate does not call material (plan §4.4.2: the guard now uses the checker's three
 * conditions, where the old re-flow used the area). They stay as they are.
 */
const THIN_OVERLAPS: Record<number, [string, string][]> = {
  // wb_7 at y 384–464 and wb_11 at y 462–542, both x 480–880: 400 × 2.
  12: [['wb_7', 'wb_11']],
};

/** The groups, by hand: the drawings of each minted group id, in order. */
const GROUPS: Record<number, string[][]> = {
  // The derivation; the graph with its points, labels, slope triangle and plotted line; the
  // check, written in the left half in the step that drew the plotted line.
  8: [
    ['wb_1', 'wb_2'],
    ['wb_3', 'wb_4', 'wb_5', 'wb_6', 'wb_7', 'wb_8', 'wb_9', 'wb_10', 'wb_11'],
    ['wb_12'],
  ],
  // One line in each half in every step: eleven groups of one.
  12: [
    ['wb_1'],
    ['wb_2'],
    ['wb_3'],
    ['wb_4'],
    ['wb_5'],
    ['wb_6'],
    ['wb_7'],
    ['wb_8'],
    ['wb_9'],
    ['wb_10'],
    ['wb_11'],
  ],
  // wb_2 (x 320–720) has its centre in the right half; wb_4 (x 230–630) in the left.
  21: [['wb_1'], ['wb_2'], ['wb_3', 'wb_4'], ['wb_5'], ['wb_6'], ['wb_7'], ['wb_8', 'wb_9']],
  22: [['wb_1', 'wb_2'], ['wb_3'], ['wb_4'], ['wb_5'], ['wb_6'], ['wb_7']],
  // Each heading with the formula written right after it.
  24: [['wb_1'], ['wb_2', 'wb_3'], ['wb_4', 'wb_5'], ['wb_6'], ['wb_7', 'wb_8'], ['wb_9', 'wb_10']],
  // The first step holds two headings, each with its formula; wb_9 (x 300–700) has its
  // centre at x 500, the right half, and wb_8 in the left.
  25: [
    ['wb_1', 'wb_2'],
    ['wb_3', 'wb_4'],
    ['wb_5'],
    ['wb_6'],
    ['wb_7'],
    ['wb_8'],
    ['wb_9'],
    ['wb_10'],
  ],
};

describe('g5.v16 guard on the real boards of lesson 336: groups and the layout sequence (P2c)', () => {
  it('reads the six boards', () => {
    expect(fixture.source).toContain('stage-kw71m1X3Y4xg');
    expect(fixture.boards.map((entry) => entry.scene)).toEqual(SCENES);
    for (const table of [LAID_OUT, EVIDENCE, GROUPS]) {
      expect(Object.keys(table).map(Number)).toEqual(SCENES);
    }
  });

  it.each(SCENES)(
    'scene %i: every box is the fixture input, except the ones the layout changed, stated by hand',
    (scene) => {
      const { input, placed, boxOf } = run(scene);
      const names = input
        .filter((action) => action.type.startsWith('wb_draw_'))
        .map((action) => String((action as unknown as Fields).elementId));
      expect(names).toEqual(expect.arrayContaining(Object.keys(placed)));
      // The recorded boxes, the three whose input is another box, then what layout changed.
      expect(Object.fromEntries(Object.keys(placed).map((name) => [name, boxOf(name)]))).toEqual({
        ...placed,
        ...INPUT[scene],
        ...LAID_OUT[scene],
      });
      // Authored against stored: a box that layout did not change is the input itself, with
      // the default size of its kind, and no box changed its x (nothing moves sideways).
      for (const action of input as unknown as Fields[]) {
        if (action.type !== 'wb_draw_latex' && action.type !== 'wb_draw_text') continue;
        const name = String(action.elementId);
        const written: Box = [
          action.x as number,
          action.y as number,
          (action.width as number | undefined) ?? 400,
          (action.height as number | undefined) ?? (action.type === 'wb_draw_text' ? 100 : 80),
        ];
        expect(boxOf(name)[0]).toBe(written[0]);
        if (!LAID_OUT[scene]![name]) expect(boxOf(name)).toEqual(written);
      }
    },
  );

  it.each(SCENES)(
    'scene %i: the groups, the evidence of every movement, and nothing else changed',
    (scene) => {
      const { input, out, codes, details, layout, drawn } = run(scene);
      expect(codes).toEqual([]);
      expect(details.filter((detail) => detail.outcome !== 'corrected')).toEqual([]);
      const isBoard = (action: Action) => action.type.startsWith('wb_');
      // Only board Actions change: everything else is the same objects in the same order.
      expect(out.filter((action) => !isBoard(action))).toEqual(
        input.filter((action) => !isBoard(action)),
      );
      const kinds = (actions: readonly Action[]) =>
        actions
          .filter((action) => isBoard(action) && !/^wb_(open|clear|close)$/.test(action.type))
          .map((action) => action.type);
      // Every drawing is kept, in its order, and nothing is erased.
      expect(kinds(out)).toEqual(kinds(input));
      expect(out.filter((action) => action.type === 'wb_delete')).toEqual([]);
      expect(checkLectureBoardPhase(out, { profile: 'g5.v16' })).toEqual([]);

      // The groups: every drawing stores the minted id of its group.
      const groups = new Map<string, string[]>();
      for (const action of drawn) {
        const id = String(action.groupId);
        groups.set(id, [...(groups.get(id) ?? []), String(action.elementId)]);
      }
      expect([...groups.keys()]).toEqual(GROUPS[scene]!.map((_, at) => `wbg_${at + 1}`));
      expect([...groups.values()]).toEqual(GROUPS[scene]);

      // The evidence of the layout, and the one vector of each moved group.
      expect(
        layout.map((detail) => [
          detail.mintedId,
          detail.code,
          detail.rule,
          ...(detail.code === MOVE ? [detail.corrected!.dy] : []),
        ]),
      ).toEqual(EVIDENCE[scene]);
      expect(layout.every((detail) => detail.outcome === 'corrected')).toBe(true);
      for (const detail of layout.filter((entry) => entry.code === MOVE)) {
        expect(detail.corrected!.dx).toBe(0);
      }
      // A line and a marker never move: each is the fixture input, number for number.
      for (const action of input as unknown as Fields[]) {
        if (action.type !== 'wb_draw_line' && action.type !== 'wb_draw_shape') continue;
        const stored = drawn.find((entry) => entry.elementId === action.elementId)!;
        for (const key of ['x', 'y', 'width', 'height', 'startX', 'startY', 'endX', 'endY']) {
          if (action[key] !== undefined) expect(stored[key]).toBe(action[key]);
        }
      }
      // No two content boxes are left on each other by the shared predicate (8 px wide, 8 px
      // high and 100 px² at least). The old re-flow counted area alone; `THIN_OVERLAPS`
      // names what that older test still sees.
      expect(overlaps(out, true)).toEqual([]);
      expect(overlaps(out)).toEqual(THIN_OVERLAPS[scene] ?? []);
      expect(JSON.parse(JSON.stringify(details))).toEqual(details);
    },
  );

  // Before P2a the old re-flow continued the two headings in the second column, split from
  // the lines they head. P2c: each heading stays 8 or more above its own formula, with the
  // vector between the two that the input has, and the four lines read top down.
  it('scene 24: each heading moves with its formula, by one vector, under what it covered', () => {
    const { boxOf } = run(24);
    // Heading to formula, in the input and in the output alike: (170, 102).
    expect([boxOf('wb_8')[0] - boxOf('wb_7')[0], boxOf('wb_8')[1] - boxOf('wb_7')[1]]).toEqual([
      220 - 50,
      462 - 360,
    ]);
    // The second heading's formula was written 22 under its heading's top, inside its one
    // line (36 high): it is the next row, 36 + 8 = 44 under it.
    expect([boxOf('wb_10')[0] - boxOf('wb_9')[0], boxOf('wb_10')[1] - boxOf('wb_9')[1]]).toEqual([
      220 - 50,
      44,
    ]);
    expect(['wb_7', 'wb_8', 'wb_9', 'wb_10'].map((name) => boxOf(name)[1])).toEqual([
      528, 630, 718, 762,
    ]);
    // The lines of the first part did not move.
    expect(['wb_1', 'wb_2', 'wb_3', 'wb_4', 'wb_5', 'wb_6'].map((name) => boxOf(name))).toEqual([
      [60, 40, 400, 80],
      [50, 120, 400, 100],
      [180, 200, 400, 80],
      [50, 280, 400, 100],
      [180, 360, 400, 80],
      [60, 440, 400, 80],
    ]);
  });

  // Before P2a the old re-flow erased wb_2 (`C=75+20n`) and wb_3 (the heading of offer Y) to
  // make room. Nothing is erased: the board grows downward.
  it('scene 25: nothing is erased; the lines after the sixth stand under each other, the last at y 792', () => {
    const { drawn, boxOf, out } = run(25);
    expect(out.some((action) => action.type === 'wb_delete')).toBe(false);
    expect(drawn.map((f) => f.latex ?? f.content)).toEqual(
      expect.arrayContaining(['C=75+20n', 'العرض Y']),
    );
    expect(Object.fromEntries(drawn.map((f) => [f.elementId, boxOf(String(f.elementId))]))).toEqual(
      {
        wb_1: [40, 40, 400, 100],
        wb_2: [150, 120, 400, 80],
        wb_3: [300, 200, 400, 100],
        wb_4: [400, 280, 400, 80],
        wb_5: [40, 360, 400, 80],
        wb_6: [40, 440, 400, 80],
        wb_7: [40, 528, 400, 80],
        wb_8: [40, 616, 400, 80],
        wb_9: [300, 704, 400, 80],
        wb_10: [40, 792, 400, 100],
      },
    );
  });

  it('scenes 21 and 22: the lines the input has on the sixth line stand under it, and no line moves sideways', () => {
    const first = run(21);
    expect(['wb_7', 'wb_8', 'wb_9'].map((name) => first.boxOf(name))).toEqual([
      [60, 528, 400, 80],
      [60, 616, 400, 80],
      [60, 704, 400, 80],
    ]);
    // wb_2 and wb_4 were written to the right of the lines above them and stay there
    // (before P2a the old re-flow moved both to x 80).
    expect([first.boxOf('wb_2'), first.boxOf('wb_4')]).toEqual([
      [320, 120, 400, 80],
      [230, 280, 400, 80],
    ]);

    const second = run(22);
    expect(second.boxOf('wb_7')).toEqual([60, 528, 400, 80]);
    expect(second.boxOf('wb_2')).toEqual([280, 120, 400, 80]);
    expect(second.out.filter((action) => action.type === 'wb_transform')).toHaveLength(1);
  });

  // Before P2a the old re-flow erased part (a)'s answer (wb_3) to make room.
  it('scene 12: part (a)’s answer stays on the board, straight under the line it covered', () => {
    const { drawn, boxOf, out } = run(12);
    expect(out.some((action) => action.type === 'wb_delete')).toBe(false);
    expect(drawn.find((f) => f.elementId === 'wb_3')).toMatchObject({
      latex: 'b=3, y=2x+3',
      x: 400,
      y: 208,
    });
    expect(['wb_9', 'wb_10', 'wb_11'].map((name) => boxOf(name))).toEqual([
      [400, 560, 400, 80],
      [40, 648, 400, 80],
      // Written beside wb_10 in the same step, in the right half, where nothing covers it:
      // it is a group of its own and stays.
      [480, 462, 400, 80],
    ]);
  });

  // Before P2a the old re-flow moved the label `(2,9)` away from its dot, down to y 268.
  it('scene 8: each point label keeps its written place beside its dot, in a box of its own size; the graph does not move', () => {
    const { drawn, boxOf, details } = run(8);
    expect(boxOf('wb_6')).toEqual([580, 180, 78, 36]);
    expect(boxOf('wb_8')).toEqual([580, 105, 78, 36]);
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
    // What the fit changed, and what stays covered: the y axis crosses both labels, and a
    // label is nudged up by at most 40, so each one is kept and reported with the axis.
    expect(details.filter((d) => d.rule === 'layout.label-fit').map((d) => d.original)).toEqual([
      { x: 580, y: 180, width: 400, height: 80 },
      { x: 580, y: 105, width: 400, height: 80 },
    ]);
    expect(
      details
        .filter((d) => d.rule === 'layout.label-no-room')
        .map((d) => [d.mintedId, d.corrected!.groupId, d.corrected!.elementIds]),
    ).toEqual([
      ['wb_6', 'wbg_2', ['wb_4', 'wb_6']],
      ['wb_8', 'wbg_2', ['wb_4', 'wb_8']],
    ]);
    // The derivation in the first column is untouched.
    expect(['wb_1', 'wb_2', 'wb_12'].map((name) => boxOf(name))).toEqual([
      [60, 40, 400, 80],
      [60, 120, 400, 80],
      [60, 200, 400, 80],
    ]);
  });
});
