/**
 * GTP DG4-L2 against the seeded-fault fixture file (`dg4-board-seeded-faults.v1.json`,
 * sha pinned, R-209; never edited): F-STRIP-01's `guardedV16` is exactly what the g5.v16
 * guard profile keeps (speech only, `WB_GUARD_PROJECTION`), and the default profile still
 * reproduces every recorded `guarded` list (ids and minted fields aside).
 */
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
