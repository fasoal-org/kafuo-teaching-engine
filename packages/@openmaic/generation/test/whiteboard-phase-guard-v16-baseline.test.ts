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
 * shared size estimate, must come out byte for byte the same.
 *
 * Vertical expandable whiteboard, P2a (plan v1.4 §4.2, §4.4.2): the g5.v16 guard no longer
 * moves a drawing and runs no layout until the group layout of P2c. Of the 72 boards the
 * output of four changed, and the two tables below name every expectation that changed with
 * it (`NOT_MOVED`, `AUTHORED_OVERLAPS`). The fixture itself is not touched.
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

interface Board {
  id: string;
  input: Action[];
  codes: string[];
  out: Record<string, unknown>[];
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
  const out = raw.map((action) => ({
    ...(action as unknown as Record<string, unknown>),
    id: known.has(action.id) ? action.id : '<minted>',
  }));
  return { raw, out, codes, details };
}

/** Overlapping content pairs, read as playback builds the board (an erased drawing is gone). */
function overlaps(actions: readonly Record<string, unknown>[]): [string, string][] {
  const live = new Map<string, NonNullable<ReturnType<typeof boardContentBox>>>();
  const pairs: [string, string][] = [];
  for (const action of actions) {
    const id = String(action.elementId ?? '');
    if (action.type === 'wb_delete') live.delete(id);
    const box = boardContentBox(action);
    if (!box) continue;
    for (const [other, placed] of live) if (boardBoxesOverlap(box, placed)) pairs.push([other, id]);
    live.set(id, box);
  }
  return pairs;
}

const clean = boards.filter(
  (board) => board.codes.length === 0 && overlaps(board.out).length === 0,
);

/**
 * P2a, clean boards on which the pre-change guard had moved a drawing: board id → drawing →
 * the fields that now hold what the writer wrote (a connector: what follows from it). Every
 * other field of every Action is the pre-change output, byte for byte.
 */
const NOT_MOVED: Record<string, Record<string, Record<string, unknown>>> = {
  // `2x = 6` was written at y 100 and had been spaced to 120, under the line at y 40 (the
  // per-drawing spacing of stacked lines). The connector ends at the centre of that box:
  // 100 + 80 / 2 (was 160).
  'N-CONN-01': { wb_2: { y: 100 }, wb_3: { endY: 140 } },
  // The right formula was written at y 200 and had been lowered to 210, the y of the left
  // formula of its row (the comparison rows of the per-region placement).
  'N-REG-01': { wb_3: { y: 200 } },
};

/**
 * P2a, boards that keep an overlap the writer wrote, as `[earlier, later]` pairs. Nothing is
 * laid out between P2a and P2c, so the pair is in the output and no layout finding reports
 * it. The group layout of P2c separates the rows again and closes this table.
 */
const AUTHORED_OVERLAPS: Record<string, [string, string][]> = {
  // A table at (60, 100), 300 × 120, and a text written at (60, 150), inside it. The old
  // re-flow had moved the text to y 228, under the table.
  'F-LAY-05': [['wb_1', 'wb_2']],
  // Two formulas 80 high written at y 40 and y 100: they share 20 × 400.
  'N-CONN-01': [['wb_1', 'wb_2']],
};

/** The pre-change output with the fields of {@link NOT_MOVED} at their written values. */
function expectedOut(board: Board): Record<string, unknown>[] {
  const written = NOT_MOVED[board.id] ?? {};
  return board.out.map((action) => ({ ...action, ...written[String(action.elementId)] }));
}

describe('g5.v16 guard: existing valid boards stay unaffected', () => {
  it('reads a meaningful corpus', () => {
    expect(boards.length).toBeGreaterThan(60);
    expect(clean.length).toBeGreaterThan(30);
    expect(clean.filter((board) => board.id.startsWith('T-')).length).toBe(7);
    // The two tables name boards of the corpus, and `NOT_MOVED` only clean ones.
    const ids = boards.map((board) => board.id);
    expect(ids).toEqual(expect.arrayContaining(Object.keys(AUTHORED_OVERLAPS)));
    expect(clean.map((board) => board.id)).toEqual(expect.arrayContaining(Object.keys(NOT_MOVED)));
  });

  it.each(clean.map((board) => [board.id, board] as const))(
    '%s: byte for byte the pre-change output, nothing removed, nothing moved',
    (_id, board) => {
      const now = run(board.input);
      expect(now.codes).toEqual([]);
      expect(now.out).toEqual(expectedOut(board));
      expect(
        now.details.filter(
          (detail) => detail.outcome !== 'corrected' || detail.code.startsWith('WB_LAYOUT_'),
        ),
      ).toEqual([]);
    },
  );

  it.each(boards.map((board) => [board.id, board] as const))(
    '%s: speech stands, the phase is valid, the output is plain JSON',
    (_id, board) => {
      const now = run(board.input);
      expect(now.raw.filter((action) => action.type === 'speech')).toEqual(
        board.input.filter((action) => action.type === 'speech'),
      );
      expect(checkLectureBoardPhase(now.raw, { profile: 'g5.v16' })).toEqual([]);
      expect(JSON.parse(JSON.stringify(now.raw))).toEqual(now.raw);
      expect(JSON.parse(JSON.stringify(now.details))).toEqual(now.details);
      // No overlap leaves the guard unreported, except the ones the writer wrote on the
      // boards of `AUTHORED_OVERLAPS` (P2a: no layout until P2c).
      if (!now.details.some((detail) => detail.code === 'WB_LAYOUT_UNRESOLVED')) {
        expect(overlaps(now.out)).toEqual(AUTHORED_OVERLAPS[board.id] ?? []);
      }
    },
  );
});
