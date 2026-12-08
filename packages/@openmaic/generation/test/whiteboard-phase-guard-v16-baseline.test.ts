/**
 * Lecture whiteboard corrections (owner, 7 Dec 2026), requirement "existing valid boards
 * stay unaffected". `fixtures/whiteboard-guard-v16/baseline.json` holds the g5.v16 guard's
 * input and output as it was BEFORE the correction pass. It was captured once from the
 * pre-change guard on 7 Dec 2026 (never regenerate it from the current guard): every board
 * of the DG4 seeded-fault fixture (`tests/fixtures/dg4-board-seeded-faults.v1.json`, parsed
 * Action shape, ids `a<index>`) plus seven typical boards (`T-*`: a stack of formulas at 80
 * and at 90, a graph with labels, text over a formula, a table beside a formula, regions, a
 * transform and a delete). Minted Action ids are stored as `<minted>`.
 *
 * A board the old guard kept with no finding, and whose content boxes do not overlap by the
 * shared size estimate, must come out the same, field for field, with one addition: every
 * drawing now stores the minted id of its group (vertical expandable whiteboard, P2c, plan
 * v1.4 §4.4.1). The fixture itself is not touched.
 *
 * P2c runs the group layout (plan §4.4.2). Of the 61 clean boards the geometry of two is no
 * longer the pre-change output (`LAID_OUT`), and eleven carry evidence of the layout or of
 * the group resolution (`EVIDENCE`). Each entry is stated by hand, with its rule.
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

interface Board {
  id: string;
  input: Action[];
  codes: string[];
  out: Fields[];
}

const boards = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('./fixtures/whiteboard-guard-v16/baseline.json', import.meta.url)),
    'utf8',
  ),
) as Board[];

function run(input: Action[]) {
  let codes: string[] = [];
  let details: LectureBoardGuardDetail[] = [];
  const raw = normalizeLectureBoard(input, {
    eligible: true,
    profile: 'g5.v16',
    onBoardFindings: (findings) => {
      codes = findings.codes;
      details = findings.details ?? [];
    },
  });
  const known = new Set(input.map((action) => action.id));
  const out: Fields[] = raw.map((action) => ({
    ...(action as unknown as Fields),
    id: known.has(action.id) ? action.id : '<minted>',
  }));
  return { raw, out, codes, details };
}

type Box = NonNullable<ReturnType<typeof boardContentBox>>;
/**
 * Content pairs that cover each other, read as playback builds the board (an erased drawing
 * is gone). `material`: 8 wide, 8 high and 100 px² at least, the rule the layout and the
 * checker share; otherwise by area alone, the rule of the old re-flow.
 */
function overlaps(actions: readonly Fields[], material = false): [string, string][] {
  const live = new Map<string, Box>();
  const pairs: [string, string][] = [];
  const covers = (a: Box, b: Box): boolean => {
    if (!material) return boardBoxesOverlap(a, b);
    const wide = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
    const high = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
    return wide >= 8 && high >= 8 && wide * high >= 100;
  };
  for (const action of actions) {
    const id = String(action.elementId ?? '');
    if (action.type === 'wb_delete') live.delete(id);
    const box = boardContentBox(action);
    if (!box) continue;
    for (const [other, placed] of live) if (covers(box, placed)) pairs.push([other, id]);
    live.set(id, box);
  }
  return pairs;
}

const clean = boards.filter(
  (board) => board.codes.length === 0 && overlaps(board.out).length === 0,
);

/**
 * Clean boards whose geometry is not the pre-change output: board id → drawing → the fields
 * the group layout gives. Every other field of every Action is the pre-change output.
 */
const LAID_OUT: Record<string, Record<string, Fields>> = {
  // `2x = 6` was written at y 100, 20 px into the line at y 40–120 of its own group. It is
  // the next row, 8 under that line: 120 + 8 = 128 (the pre-change guard: 120, touching;
  // P2a: 100, as written). The connector ends at the centre of that box, 128 + 80 / 2.
  'N-CONN-01': { wb_2: { y: 128 }, wb_3: { endY: 168 } },
  // A graph with no axes, built point by point over four steps.
  // - `(0، 8)` (wb_3, x 575–695, y 225–265) is a label of its point. The short red line
  //   wb_6 (y 240, x 560–590) joins that group and runs 8 units inside the label's ink: the
  //   label is nudged to the free place just above it, 239 − 8 − 40 = 191 (34 up, within
  //   the 40 allowed).
  // - The vertical red line wb_7 (x 590, y 150–240) touches wb_6 of that group and the
  //   point wb_4 of the next one, equally near: a tie, so it is a group of one. It crosses
  //   the nudged label (y 191–231). It is one line alone that touches the first group's
  //   diagram (the point wb_2 and the line wb_6), so it is not moved off it: it stays where
  //   it was written, and the pair is reported (owner's ruling on O-1; by the plan's letter
  //   it would have moved 103 down, away from its triangle).
  'U-GRAPH-01': { wb_3: { y: 191 } },
};

type Row = [string, string, string, ...unknown[]];
const UNRESOLVED = 'WB_LAYOUT_UNRESOLVED';
/**
 * The label `(0، 8)` (x 575–695, y 225–265; its ink starts 8 inside, at x 583 and y 233)
 * and the two red lines of the slope triangle, which are in its group. The horizontal one
 * (y 240, x 560–590, 2 wide) runs 590 − 582 = 8 units inside the ink, and the vertical one
 * (x 590, up from y 240) runs 240 − 232 = 8: each is exactly the 8 that counts as material.
 * The only free place above both is above the vertical line's top, more than 40 away, so
 * the label is kept and reported with each line.
 */
const SLOPE_TRIANGLE_ON_LABEL: Row[] = [
  ['wb_5', UNRESOLVED, 'layout.label-no-room', ['wb_5', 'wb_8']],
  ['wb_5', UNRESOLVED, 'layout.label-no-room', ['wb_5', 'wb_9']],
];
/**
 * The evidence of the group resolution and of the layout, as the details list it (what is
 * not routine first): `[drawing, code, rule, the drawings concerned or the move]`. A board
 * that is not named has none.
 */
const EVIDENCE: Record<string, Row[]> = {
  'N-GRAPH-01': SLOPE_TRIANGLE_ON_LABEL,
  'F-GRAPH-01': SLOPE_TRIANGLE_ON_LABEL,
  'F-GRAPH-02': SLOPE_TRIANGLE_ON_LABEL,
  'F-GRAPH-03': SLOPE_TRIANGLE_ON_LABEL,
  'F-GRAPH-04': SLOPE_TRIANGLE_ON_LABEL,
  'N-GRAPH-02': SLOPE_TRIANGLE_ON_LABEL,
  'N-DEL-01': SLOPE_TRIANGLE_ON_LABEL,
  'U-GRAPH-01': [
    // wb_7: equally near the first point's group and the second point's (above).
    ['wb_7', 'WB_GROUP_AMBIGUOUS', 'group.tie'],
    // The plotted line wb_8 crosses the hulls of three groups: a tie again.
    ['wb_8', 'WB_GROUP_AMBIGUOUS', 'group.tie'],
    // wb_7 runs 24 units through the ink of the nudged label wb_3 (y 199–223). One line
    // alone on a placed diagram is held where it is, and the pair is reported with it.
    ['wb_7', UNRESOLVED, 'layout.diagram-overlap', ['wb_3', 'wb_7']],
    // Alone in its group, wb_8 lies on the first point's diagram (the point and wb_6): one
    // line on another group's diagram is reported and never moved.
    ['wb_8', UNRESOLVED, 'layout.diagram-overlap', ['wb_8', 'wb_2']],
    ['wb_3', 'WB_LAYOUT_REFLOW', 'layout.label-nudge'],
  ],
  // The point is drawn first, then the two axes. The y axis crosses the point's group and
  // the x axis' group, equally near: a tie. Nothing moves.
  'F-ORDER-01': [['wb_3', 'WB_GROUP_AMBIGUOUS', 'group.tie']],
  'N-CONN-01': [['wb_2', 'WB_LAYOUT_REFLOW', 'layout.flow-spacing']],
  // The second row of the comparison: the right formula, written at y 200, stands level
  // with the left one, at y 210. That is the pre-change output too.
  'N-REG-01': [['wb_3', 'WB_LAYOUT_REFLOW', 'layout.compare-row']],
  // Not a clean board (the pre-change output kept the overlap). A table at (60, 100),
  // 300 × 120, and in the next step a text written at (60, 150), inside it: the text's group
  // moves under the table, 220 + 8 = 228, by 78.
  'F-LAY-05': [['wb_2', 'WB_LAYOUT_GROUP_MOVE', 'layout.group-down', { dx: 0, dy: 78 }]],
};

const evidenceOf = (details: readonly LectureBoardGuardDetail[]): Row[] =>
  details
    .filter((detail) => /^WB_(LAYOUT|GROUP|CAMERA)_/.test(detail.code))
    .map((detail): Row => {
      const corrected = detail.corrected ?? {};
      const extra =
        detail.code === 'WB_LAYOUT_GROUP_MOVE'
          ? [{ dx: corrected.dx, dy: corrected.dy }]
          : corrected.elementIds !== undefined
            ? [corrected.elementIds]
            : [];
      return [String(detail.mintedId), detail.code, detail.rule, ...extra];
    });

/** The pre-change output with the fields of {@link LAID_OUT}. */
function expectedOut(board: Board): Fields[] {
  const laidOut = LAID_OUT[board.id] ?? {};
  return board.out.map((action) => ({ ...action, ...laidOut[String(action.elementId)] }));
}

/** The group ids of a stored board, in the order of the drawings. */
const groupIdsOf = (out: readonly Fields[]): unknown[] =>
  out.filter((action) => String(action.type).startsWith('wb_draw_')).map((a) => a.groupId);

describe('g5.v16 guard: existing valid boards stay unaffected', () => {
  it('reads a meaningful corpus', () => {
    expect(boards).toHaveLength(72);
    expect(clean).toHaveLength(61);
    expect(clean.filter((board) => board.id.startsWith('T-')).length).toBe(7);
    // The tables name boards of the corpus, and `LAID_OUT` only clean ones.
    const ids = boards.map((board) => board.id);
    expect(ids).toEqual(expect.arrayContaining(Object.keys(EVIDENCE)));
    expect(clean.map((board) => board.id)).toEqual(expect.arrayContaining(Object.keys(LAID_OUT)));
    expect(
      Object.keys(EVIDENCE).filter((id) => clean.some((board) => board.id === id)),
    ).toHaveLength(11);
  });

  it.each(clean.map((board) => [board.id, board] as const))(
    '%s: the pre-change output, nothing removed; a group id on every drawing; what layout changed is stated',
    (_id, board) => {
      const now = run(board.input);
      expect(now.codes).toEqual([]);
      // Every drawing stores a minted group id, and nothing else does.
      for (const action of now.out) {
        if (String(action.type).startsWith('wb_draw_')) {
          expect(action.groupId).toMatch(/^wbg_[1-9][0-9]*$/);
        } else {
          expect(action).not.toHaveProperty('groupId');
        }
      }
      // Apart from that id, field for field the pre-change output with the stated changes.
      expect(now.out.map(({ groupId: _groupId, ...rest }) => rest)).toEqual(expectedOut(board));
      expect(now.details.filter((detail) => detail.outcome !== 'corrected')).toEqual([]);
      expect(evidenceOf(now.details)).toEqual(EVIDENCE[board.id] ?? []);
    },
  );

  it.each(boards.map((board) => [board.id, board] as const))(
    '%s: speech stands, the phase is valid, the output is plain JSON, groups are numbered by their first drawing',
    (_id, board) => {
      const now = run(board.input);
      expect(now.raw.filter((action) => action.type === 'speech')).toEqual(
        board.input.filter((action) => action.type === 'speech'),
      );
      expect(checkLectureBoardPhase(now.raw, { profile: 'g5.v16' })).toEqual([]);
      expect(JSON.parse(JSON.stringify(now.raw))).toEqual(now.raw);
      expect(JSON.parse(JSON.stringify(now.details))).toEqual(now.details);
      expect(evidenceOf(now.details)).toEqual(EVIDENCE[board.id] ?? []);
      // Group ids: `wbg_1`, `wbg_2`, … in the order in which each group first appears.
      const seen: unknown[] = [];
      for (const id of groupIdsOf(now.out)) if (!seen.includes(id)) seen.push(id);
      expect(seen).toEqual(seen.map((_, at) => `wbg_${at + 1}`));
      // No material overlap of two content boxes leaves the guard unreported (review of
      // P2a, finding 7: this check had become empty while nothing was laid out). Whatever
      // pair is left must be named by a `WB_LAYOUT_UNRESOLVED` detail; on this corpus the
      // layout leaves none.
      const named = now.details
        .filter((detail) => detail.code === UNRESOLVED)
        .map((detail) => JSON.stringify(detail.corrected?.elementIds));
      for (const pair of overlaps(now.out, true)) expect(named).toContain(JSON.stringify(pair));
      expect(overlaps(now.out, true)).toEqual([]);
    },
  );
});
