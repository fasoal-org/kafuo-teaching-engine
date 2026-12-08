/**
 * GTP DG4-L2 against the seeded-fault fixture file (`dg4-board-seeded-faults.v1.json`,
 * sha pinned, R-209; never edited). Owner, 7 Dec 2026 (correction before removal): the
 * g5.v16 guard profile drops the ONE faulty element with a detail entry and keeps the rest
 * of the board and every speech; the whole board goes only with a `board-removed` detail.
 * The expectations are `dg4-board-v16-expectations.v2.json` (v1 recorded whole-board
 * removal; F-STRIP-01's `guardedV16` in the pinned file is that earlier list and now only
 * names the speech that must stay). The default profile still reproduces every recorded
 * `guarded` list (ids and minted fields aside).
 *
 * Vertical expandable whiteboard, P2c (plan v1.4 §4.4): the g5.v16 guard runs the group
 * layout and stores the minted id of its group on every drawing. The layout's evidence is
 * among the `corrected` details of the expectations file (N-CONN-01, N-REG-01, N-DEL-01).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { normalizeLectureBoard, type LectureBoardGuardFindings } from '@openmaic/generation';
import type { Action } from '@openmaic/dsl';

import {
  FIXTURES,
  fixture,
  fixtureSha256,
  FIXTURE_SHA256,
  resolveActions,
} from './visual-validation/fixture-loader';

/** The machine-readable g5.v16 expectations (a new file; the seeded file is pinned). */
const V16_EXPECTATIONS = JSON.parse(
  readFileSync(
    join(process.cwd(), 'tests', 'fixtures', 'dg4-board-v16-expectations.v2.json'),
    'utf8',
  ),
) as {
  guardV16: Record<
    string,
    {
      formation?: 'kept' | 'dropped';
      parts?: number;
      connector?: Record<string, unknown>;
      alignedY?: number[];
      guardLogs: string[];
      findings: string[];
      dropped?: Array<{ code: string; actionType: string }>;
      corrected?: string[];
      board?: string[];
    }
  >;
};

/** The comparable shape of an action: its type and fields without ids. */
const shape = (actions: readonly unknown[]) =>
  actions.map((action) => {
    const { id: _id, ...rest } = action as Record<string, unknown>;
    return rest;
  });

const speechOf = (actions: readonly Action[]) =>
  actions.filter((action) => action.type === 'speech');
const boardTypes = (actions: readonly Action[]) =>
  actions.map((action) => action.type as string).filter((type) => type.startsWith('wb_'));

function guardV16(input: Action[]) {
  const logs: string[] = [];
  const findings: LectureBoardGuardFindings[] = [];
  const out = normalizeLectureBoard(input, {
    eligible: true,
    profile: 'g5.v16',
    logger: { debug() {}, info() {}, error() {}, warn: (message) => logs.push(message) },
    onBoardFindings: (f) => findings.push(f),
  });
  return { out, logs, last: findings.at(-1) };
}

describe('DG4-L2 guard profiles over the seeded fixtures', () => {
  it('the fixture file is the pinned one', () => {
    expect(fixtureSha256()).toBe(FIXTURE_SHA256);
  });

  it('F-STRIP-01: the g5.v16 profile drops only the out-of-grammar line, with its evidence', () => {
    const entry = fixture('F-STRIP-01');
    const input = resolveActions(entry.actions!) as unknown as Action[];
    const { out, last } = guardV16(input);
    // Every speech of the earlier whole-board list (`guardedV16`, speech only) stays.
    expect(shape(speechOf(out))).toEqual(
      shape(resolveActions(entry.expect.guardedV16 as string[])),
    );
    // Two of the three formulas stay on the board; the `\text{…}` line alone leaves.
    const kept = out.filter((action) => action.type === 'wb_draw_latex') as unknown as Array<{
      latex: string;
    }>;
    expect(kept).toHaveLength(2);
    expect(kept.map((line) => line.latex).join(' ')).not.toContain('\\text');
    expect(last?.codes).toEqual(['WB_GUARD_PROJECTION']);
    expect(last?.details).toHaveLength(1);
    expect(last?.details?.[0]).toMatchObject({
      code: 'WB_GUARD_PROJECTION',
      rule: 'latex.grammar',
      actionType: 'wb_draw_latex',
      outcome: 'dropped',
    });
    expect(String(last?.details?.[0]?.original.latex)).toContain('\\text');
  });

  it('a board with nothing teachable left goes whole, marked `board-removed`; the speech stays', () => {
    const input = [
      { id: 's1', type: 'speech', text: 'نبدأ' },
      { id: 'd1', type: 'wb_draw_latex', latex: '\\text{slope} = 3', x: 60, y: 40 },
      { id: 's2', type: 'speech', text: 'ثم نكمل' },
    ] as unknown as Action[];
    const { out, last } = guardV16(input);
    expect(shape(out)).toEqual(shape(speechOf(input)));
    expect(last?.details?.some((detail) => detail.outcome === 'board-removed')).toBe(true);
    expect(last?.codes.length).toBeGreaterThan(0);
  });

  it('the g5.v16 guard meets every expectation of the v16 expectations file (v2)', () => {
    const entries = Object.entries(V16_EXPECTATIONS.guardV16);
    expect(entries.length).toBeGreaterThan(0);
    for (const [id, want] of entries) {
      const entry = fixture(id);
      const input = resolveActions(entry.actions!) as unknown as Action[];
      const { out, logs, last } = guardV16(input);
      const details = last?.details ?? [];
      const formedIn = input.filter((action) => 'formation' in action);
      const formedOut = out.filter((action) => 'formation' in action);
      if (want.formation) expect(formedIn.length, id).toBeGreaterThan(0);

      // Correction before removal: no seeded fixture loses its board, and no speech leaves.
      expect(shape(speechOf(out)), id).toEqual(shape(speechOf(input)));
      expect(boardTypes(out), id).toContain('wb_open');
      expect(
        details.filter((detail) => detail.outcome === 'board-removed'),
        id,
      ).toEqual([]);
      // What was removed: exactly the listed actions, each with its code among the findings.
      const dropped = details.filter((detail) => detail.outcome === 'dropped');
      expect(
        dropped.map((detail) => ({ code: detail.code, actionType: detail.actionType })),
        id,
      ).toEqual(want.dropped ?? []);
      for (const detail of dropped) expect(want.findings, id).toContain(detail.code);
      const inputBoard = boardTypes(input).length;
      const outputBoard = boardTypes(out).filter(
        (type) => !['wb_open', 'wb_clear', 'wb_close'].includes(type),
      ).length;
      expect(inputBoard - outputBoard, id).toBe(dropped.length);
      if (want.board) expect(boardTypes(out), id).toEqual(want.board);
      // P2c: every stored drawing carries the minted id of its group, and nothing else does.
      for (const action of out as unknown as Record<string, unknown>[]) {
        if (String(action.type).startsWith('wb_draw_')) {
          expect(action.groupId, id).toMatch(/^wbg_[1-9][0-9]*$/);
        } else {
          expect(action, id).not.toHaveProperty('groupId');
        }
      }
      // What was corrected in place: a detail only, never a finding code.
      const corrected = details.filter((detail) => detail.outcome === 'corrected');
      expect(
        corrected.map((detail) => detail.code),
        id,
      ).toEqual(want.corrected ?? []);
      for (const detail of corrected) expect(want.findings, id).not.toContain(detail.code);

      if (want.alignedY) {
        const rows = out.filter((action) => 'region' in action) as unknown as { y: number }[];
        expect(
          rows.map((row) => row.y),
          id,
        ).toEqual(want.alignedY);
      }
      if (want.connector) {
        const line = out.find((action) => 'from' in action);
        expect(line, id).toMatchObject(want.connector);
      }
      if (want.formation === undefined) {
        // not a formation fixture
      } else if (want.formation === 'kept') {
        expect(formedOut.length, id).toBe(formedIn.length);
        const first = (
          formedOut[0] as unknown as { formation: { parts: string[]; partMs: number } }
        ).formation;
        expect(first.parts, id).toHaveLength(want.parts!);
        expect(first.partMs, id).toBe(700);
      } else {
        expect(formedOut, id).toEqual([]);
        expect(
          out.filter((action) => action.type === input[1]!.type),
          id,
        ).toHaveLength(1);
      }
      const codes = logs.map((line) => line.replace('[Lecture board] ', ''));
      expect(
        codes.filter((code) => code.startsWith('WB_FORMATION') || code.startsWith('WB_REGION')),
        id,
      ).toEqual(want.guardLogs);
      expect(last?.codes, id).toEqual(want.findings);
    }
  });

  it('the default profile reproduces every recorded guarded list', () => {
    const recorded = FIXTURES.filter((entry) => entry.guarded && entry.actions);
    expect(recorded.length).toBeGreaterThan(0);
    for (const entry of recorded) {
      const out = normalizeLectureBoard(resolveActions(entry.actions!) as unknown as Action[], {
        eligible: true,
      });
      expect(shape(out), entry.id).toEqual(shape(resolveActions(entry.guarded!)));
    }
  });
});
