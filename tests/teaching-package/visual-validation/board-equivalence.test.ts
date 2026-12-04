/**
 * GTP DG4-WP1 W1-5: V6 transformation equivalence (DG4 TE-J prep §1.2 table, §1.2.4), and
 * the pure part of DG4-WP5 W5-2: the `wb_transform` kind rules (§3.4).
 */
import { describe, expect, it } from 'vitest';

import {
  checkTransform,
  equivalenceFindings,
  transformFindings,
} from '@/lib/server/teaching-package/visual-validation/board-math';
import {
  boardPhases,
  type BoardActionInput,
  type BoardTransformAction,
} from '@/lib/server/teaching-package/visual-validation/types';

import { boardInputOf, fixture } from './fixture-loader';

const equivalence = (id: string) => {
  const entry = fixture(id);
  return equivalenceFindings(boardPhases(boardInputOf(entry))[0]!, {
    sourceTexts: entry.source ?? [],
  }).map((item) => [item.code, item.verdict, item.drawingIds]);
};
const transforms = (id: string) =>
  transformFindings(boardPhases(boardInputOf(fixture(id)))[0]!).map((item) => [
    item.code,
    item.verdict,
  ]);

describe('V6 equivalence of consecutive steps and of board vs source formulas', () => {
  it.each([
    ['F-EQ-01', [['WB_STEP_NOT_EQUIVALENT', 'fail', ['wb_2']]]],
    ['F-EQ-02', [['WB_STEP_NOT_EQUIVALENT', 'fail', ['wb_3']]]],
    ['N-EQ-01', []],
    ['U-EQ-01', [['WB_STEP_UNVERIFIED', 'unverifiable', ['wb_2']]]],
    ['F-EQ-03', [['WB_FORMULA_NOT_SOURCE', 'fail', ['wb_1']]]],
    ['N-EQ-02', []],
  ])('%s', (id, expected) => {
    expect(equivalence(id)).toEqual(expected);
  });

  it('F-NOT-01 is not a source-formula failure: its free variables differ from the source', () => {
    expect(equivalence('F-NOT-01')).toEqual([]);
  });

  it('a substitution line (`x = 0` after `y = 3x + 8`) is not compared as a step (R-205)', () => {
    const actions = [
      { type: 'wb_draw_latex', latex: 'y = 3x + 8', x: 60, y: 40, elementId: 'wb_1' },
      { type: 'wb_draw_latex', latex: 'x = 0', x: 60, y: 120, elementId: 'wb_2' },
      { type: 'wb_draw_latex', latex: 'y = 3(0) + 8 = 8', x: 60, y: 200, elementId: 'wb_3' },
    ] as unknown as BoardActionInput[];
    expect(equivalenceFindings(boardPhases(actions)[0]!, { sourceTexts: ['y = 3x + 8'] })).toEqual(
      [],
    );
  });

  it('lines that share no variable are not compared (F-LAY-01 `x + 1 = 4` → `y = 2`)', () => {
    expect(equivalence('F-LAY-01')).toEqual([]);
  });
});

describe('W5-2 (pure part): wb_transform kind rules', () => {
  it.each([
    ['N-TR-01', []],
    ['F-TR-01', [['WB_TRANSFORM_NOT_EQUIVALENT', 'fail']]],
    ['U-TR-01', [['WB_TRANSFORM_UNVERIFIED', 'unverifiable']]],
    ['F-TR-02', [['WB_APPROX_OUT_OF_TOLERANCE', 'fail']]],
    ['F-TR-03', [['WB_TRANSFORM_TARGET_KIND', 'fail']]],
  ])('%s', (id, expected) => {
    expect(transforms(id)).toEqual(expected);
  });

  const items = boardPhases([
    { type: 'wb_draw_line', startX: 100, startY: 100, endX: 200, endY: 100, elementId: 'l1' },
    { type: 'wb_draw_latex', latex: '\\frac{1}{3}', x: 60, y: 40, elementId: 'f1' },
  ] as unknown as BoardActionInput[])[0]!.items;
  const transform = (patch: Partial<BoardTransformAction>): BoardTransformAction => ({
    type: 'wb_transform',
    elementId: 'l1',
    kind: 'geometric',
    ...patch,
  });

  it('geometric: a line moved inside the safe zone passes; out of it fails', () => {
    expect(checkTransform(items[0], transform({ dx: 50, dy: 20 }))).toBeNull();
    expect(checkTransform(items[0], transform({ dx: 900 }))).toEqual({
      code: 'WB_TRANSFORM_GEOMETRY',
      verdict: 'fail',
    });
    expect(checkTransform(items[1], transform({ elementId: 'f1', dx: 5 }))).toEqual({
      code: 'WB_TRANSFORM_TARGET_KIND',
      verdict: 'fail',
    });
  });

  it('representation and approximation over numbers; an unknown target or kind fails', () => {
    expect(
      checkTransform(items[1], transform({ kind: 'representation', latex: '\\frac{2}{6}' })),
    ).toBeNull();
    // A rounded decimal is an approximation, not the same value written another way.
    expect(checkTransform(items[1], transform({ kind: 'representation', latex: '0.33' }))).toEqual({
      code: 'WB_TRANSFORM_NOT_EQUIVALENT',
      verdict: 'fail',
    });
    expect(
      checkTransform(items[1], transform({ kind: 'approximation', latex: '0.33' })),
    ).toBeNull();
    expect(checkTransform(items[1], transform({ kind: 'equivalence', latex: '0.25 +' }))).toEqual({
      code: 'WB_TEX_INCOMPLETE',
      verdict: 'fail',
    });
    expect(checkTransform(undefined, transform({}))).toEqual({
      code: 'WB_REF_UNKNOWN',
      verdict: 'fail',
    });
    expect(checkTransform(items[1], transform({ kind: 'rotate' }))).toEqual({
      code: 'WB_TRANSFORM_TARGET_KIND',
      verdict: 'fail',
    });
  });
});
