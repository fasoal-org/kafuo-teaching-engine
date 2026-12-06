/**
 * GTP DG4-WP1 W1-6: V7 layout geometry on each fixture's recorded `guarded` list (DG4 TE-J
 * prep §1.2.5, G-4, G-5).
 */
import { describe, expect, it } from 'vitest';

import {
  contrastRatio,
  cursorPhaseOverlapPairs,
  effectiveTextHeight,
  layoutFindings,
  overlapPairs,
} from '@/lib/server/teaching-package/visual-validation/board-layout';
import {
  boardPhases,
  type BoardActionInput,
} from '@/lib/server/teaching-package/visual-validation/types';

import { boardInputOf, fixture } from './fixture-loader';

const phaseOf = (id: string) => boardPhases(boardInputOf(fixture(id)))[0]!;
const codes = (id: string) =>
  layoutFindings(phaseOf(id)).map((item) => [item.code, item.drawingIds]);

describe('V7 layout', () => {
  it('F-LAY-01: the 7th line clamped over the 6th overlaps (pair wb_6, wb_7)', () => {
    expect(overlapPairs(phaseOf('F-LAY-01'))).toEqual([['wb_6', 'wb_7']]);
    expect(codes('F-LAY-01')).toEqual([['WB_LAYOUT_OVERLAP', ['wb_6', 'wb_7']]]);
  });

  it('F-LAY-05: a table and a text line in the same place overlap (pair wb_1, wb_2)', () => {
    expect(overlapPairs(phaseOf('F-LAY-05'))).toEqual([['wb_1', 'wb_2']]);
  });

  it('GTP V1.1 WB10: the per-cursor read (g5.v16 enforce) finds the same seeded overlaps', () => {
    expect(cursorPhaseOverlapPairs(phaseOf('F-LAY-01'))).toEqual([['wb_6', 'wb_7']]);
    expect(cursorPhaseOverlapPairs(phaseOf('F-LAY-05'))).toEqual([['wb_1', 'wb_2']]);
    expect(cursorPhaseOverlapPairs(phaseOf('N-LAY-02'))).toEqual([]);
    expect(
      layoutFindings(phaseOf('F-LAY-01'), { cursor: true }).map((item) => [
        item.code,
        item.drawingIds,
      ]),
    ).toEqual([['WB_LAYOUT_OVERLAP', ['wb_6', 'wb_7']]]);
  });

  it.each([
    ['F-LAY-02', [['WB_LAYOUT_CONTRAST', ['wb_1']]]],
    ['F-LAY-03', [['WB_TEXT_MIXED_DIRECTION', ['wb_1']]]],
    ['F-LAY-04', [['WB_LAYOUT_TOO_SMALL', ['wb_1']]]],
    ['N-LAY-02', []],
    ['N-GRAPH-01', []],
  ])('%s', (id, expected) => {
    expect(codes(id)).toEqual(expected);
  });

  it('G-5: the effective text height keeps a normal 80 px stack apart', () => {
    expect(effectiveTextHeight('نقطة المقطع: (0، 8)', 400, 100, 24)).toBeCloseTo(41.6, 5);
    expect(effectiveTextHeight('x'.repeat(100), 400, 100, 24)).toBe(100);
  });

  it('contrast against the white board', () => {
    expect(contrastRatio('#ffff00')).toBeCloseTo(1.07, 2);
    expect(contrastRatio('#e5484d')).toBeCloseTo(3.91, 2);
    expect(contrastRatio('#333333')!).toBeGreaterThanOrEqual(4.5);
    // The DSL's implicit shape fill fails 3:1, so only explicit colours are checked (R-206).
    expect(contrastRatio('#5b9bd5')!).toBeLessThan(3);
    expect(contrastRatio('not-a-colour')).toBeNull();
  });

  it('an implicit colour is never flagged; an explicit low-contrast line or shape is', () => {
    const actions = [
      {
        type: 'wb_draw_shape',
        shape: 'circle',
        x: 100,
        y: 100,
        width: 10,
        height: 10,
        elementId: 'wb_1',
      },
      {
        type: 'wb_draw_shape',
        shape: 'circle',
        x: 200,
        y: 100,
        width: 10,
        height: 10,
        fillColor: '#5b9bd5',
        elementId: 'wb_2',
      },
      {
        type: 'wb_draw_line',
        startX: 0,
        startY: 0,
        endX: 50,
        endY: 0,
        color: '#eeeeee',
        elementId: 'wb_3',
      },
    ] as unknown as BoardActionInput[];
    expect(layoutFindings(boardPhases(actions)[0]!)).toEqual([
      { code: 'WB_LAYOUT_CONTRAST', verdict: 'fail', drawingIds: ['wb_2', 'wb_3'] },
    ]);
  });
});
