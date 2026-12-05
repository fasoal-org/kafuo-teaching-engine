/**
 * GTP DG4-L2 against the seeded-fault fixture file (`dg4-board-seeded-faults.v1.json`,
 * sha pinned, R-209; never edited): F-STRIP-01's `guardedV16` is exactly what the g5.v16
 * guard profile keeps (speech only, `WB_GUARD_PROJECTION`), and the default profile still
 * reproduces every recorded `guarded` list (ids and minted fields aside).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { normalizeLectureBoard } from '@openmaic/generation';
import type { Action } from '@openmaic/dsl';

import {
  FIXTURES,
  fixture,
  fixtureSha256,
  FIXTURE_SHA256,
  resolveActions,
} from './visual-validation/fixture-loader';

/** GTP DG4-L5/L6: the machine-readable g5.v16 expectations (a new file; the seeded file is pinned). */
const V16_EXPECTATIONS = JSON.parse(
  readFileSync(
    join(process.cwd(), 'tests', 'fixtures', 'dg4-board-v16-expectations.v1.json'),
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
    }
  >;
};

/** The comparable shape of an action: its type and fields without ids. */
const shape = (actions: readonly unknown[]) =>
  actions.map((action) => {
    const { id: _id, ...rest } = action as Record<string, unknown>;
    return rest;
  });

describe('DG4-L2 guard profiles over the seeded fixtures', () => {
  it('the fixture file is the pinned one', () => {
    expect(fixtureSha256()).toBe(FIXTURE_SHA256);
  });

  it('F-STRIP-01: the g5.v16 profile keeps exactly guardedV16, with WB_GUARD_PROJECTION', () => {
    const entry = fixture('F-STRIP-01');
    const findings: string[][] = [];
    const out = normalizeLectureBoard(resolveActions(entry.actions!) as unknown as Action[], {
      eligible: true,
      profile: 'g5.v16',
      onBoardFindings: (f) => findings.push(f.codes),
    });
    const expected = resolveActions(entry.expect.guardedV16 as string[]);
    expect(shape(out)).toEqual(shape(expected));
    expect(findings).toEqual([['WB_GUARD_PROJECTION']]);
  });

  it('GTP DG4-L5: the g5.v16 guard meets every expectation of the v16 expectations file', () => {
    const entries = Object.entries(V16_EXPECTATIONS.guardV16);
    expect(entries.length).toBeGreaterThan(0);
    for (const [id, want] of entries) {
      const entry = fixture(id);
      const input = resolveActions(entry.actions!) as unknown as Action[];
      const logs: string[] = [];
      const findings: string[][] = [];
      const out = normalizeLectureBoard(input, {
        eligible: true,
        profile: 'g5.v16',
        logger: { debug() {}, info() {}, error() {}, warn: (message) => logs.push(message) },
        onBoardFindings: (f) => findings.push(f.codes),
      });
      const formedIn = input.filter((action) => 'formation' in action);
      const formedOut = out.filter((action) => 'formation' in action);
      if (want.formation) expect(formedIn.length, id).toBeGreaterThan(0);
      if (want.findings.length > 0) {
        // A strip: the board goes, every speech stays (D-5).
        expect(out, id).toEqual(input.filter((action) => action.type === 'speech'));
      }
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
      expect(findings.at(-1), id).toEqual(want.findings);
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
