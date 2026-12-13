/**
 * GTP DG4-WP1 W1-4: V5 numeric chain (through the shared evaluator) and V4 unit
 * vocabulary (DG4 TE-J prep §1.2 table).
 */
import { describe, expect, it } from 'vitest';

import { chainFindings } from '@/lib/server/teaching-package/visual-validation/board-math';
import {
  unitFindings,
  unitVocabulary,
} from '@/lib/server/teaching-package/visual-validation/board-notation';
import {
  boardPhases,
  type BoardActionInput,
} from '@/lib/server/teaching-package/visual-validation/types';

import { boardInputOf, fixture } from './fixture-loader';

const phaseOf = (id: string) => boardPhases(boardInputOf(fixture(id)))[0]!;
const chain = (id: string) =>
  chainFindings(phaseOf(id)).map((item) => [item.code, item.drawingIds]);
const units = (id: string, sourceTexts?: string[]) =>
  unitFindings(phaseOf(id), { sourceTexts: sourceTexts ?? fixture(id).source ?? [] }).map(
    (item) => [item.code, item.drawingIds],
  );

describe('V5 numeric chain', () => {
  it.each([
    ['F-CHAIN-01', [['WB_CHAIN_VALUE', ['wb_2']]]],
    ['N-CHAIN-01', []],
    ['F-UNIT-02', [['WB_CHAIN_UNITS', ['wb_1']]]],
    ['N-UNIT-01', []],
    ['F-EQ-04', [['WB_APPROX_OUT_OF_TOLERANCE', ['wb_1']]]],
    ['N-EQ-03', []],
  ])('%s', (id, expected) => {
    expect(chain(id)).toEqual(expected);
  });

  it('a single equation with free variables, or an unreadable line, is not a chain', () => {
    const actions = [
      { type: 'wb_draw_latex', latex: 'x = 0', x: 60, y: 40, elementId: 'wb_1' },
      { type: 'wb_draw_latex', latex: 'y = 3x + 8', x: 60, y: 120, elementId: 'wb_2' },
      { type: 'wb_draw_latex', latex: 'y = 3x +', x: 60, y: 200, elementId: 'wb_3' },
      { type: 'wb_draw_latex', latex: '(0, 8)', x: 60, y: 280, elementId: 'wb_4' },
    ] as unknown as BoardActionInput[];
    expect(chainFindings(boardPhases(actions)[0]!)).toEqual([]);
  });
});

describe('V4 unit vocabulary', () => {
  it('F-UNIT-01: km and h are not in a source that uses m and s', () => {
    expect(units('F-UNIT-01')).toEqual([['WB_UNIT_NOT_IN_SOURCE', ['wb_1']]]);
    expect([...unitVocabulary(fixture('F-UNIT-01').source!)].sort()).toEqual(['m', 's']);
  });

  it('N-UNIT-01 passes; a source with no Latin unit skips the check', () => {
    expect(units('N-UNIT-01')).toEqual([]);
    expect(units('F-UNIT-01', ['السرعة المتوسطة = المسافة ÷ الزمن'])).toEqual([]);
  });

  it('reads known units after a number in board text, and skips reaction lines', () => {
    const actions = [
      { type: 'wb_draw_text', content: 'السرعة 90 km/h', x: 60, y: 40, elementId: 'wb_1' },
      { type: 'wb_draw_text', content: 'y = 3x', x: 60, y: 120, elementId: 'wb_2' },
      {
        type: 'wb_draw_latex',
        latex: '\\mathrm{Na} + \\mathrm{Cl} \\rightarrow \\mathrm{NaCl}',
        x: 60,
        y: 200,
        elementId: 'wb_3',
      },
    ] as unknown as BoardActionInput[];
    expect(
      unitFindings(boardPhases(actions)[0]!, { sourceTexts: ['v = 5\\mathrm{m}/\\mathrm{s}'] }),
    ).toEqual([{ code: 'WB_UNIT_NOT_IN_SOURCE', verdict: 'fail', drawingIds: ['wb_1'] }]);
  });
});
