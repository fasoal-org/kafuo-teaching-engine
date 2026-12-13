/**
 * GTP DG4-WP1 W1-2: V2 notation vs source (DG4 TE-J prep §1.2 table, §1.2.3).
 */
import { describe, expect, it } from 'vitest';

import {
  allowedSymbols,
  boardTexSymbols,
  hasIsolatedArabicVariable,
  notationFindings,
} from '@/lib/server/teaching-package/visual-validation/board-notation';
import {
  boardPhases,
  type BoardActionInput,
} from '@/lib/server/teaching-package/visual-validation/types';

import { boardInputOf, fixture } from './fixture-loader';

const codesOf = (id: string, override?: { sourceTexts?: string[]; canvasLines?: string[] }) => {
  const entry = fixture(id);
  const [phase] = boardPhases(boardInputOf(entry));
  return notationFindings(phase!, {
    sourceTexts: override?.sourceTexts ?? entry.source ?? [],
    canvasLines: override?.canvasLines,
  }).map((item) => [item.code, item.verdict, item.drawingIds]);
};

describe('V2 (a) Latin symbols in the allowed notation', () => {
  it('F-NOT-01: k is not in the source', () => {
    expect(codesOf('F-NOT-01')).toEqual([['WB_NOTATION_SYMBOL_NOT_IN_SOURCE', 'fail', ['wb_1']]]);
  });

  it('N-NOT-01: the same notation passes', () => {
    expect(codesOf('N-NOT-01')).toEqual([]);
  });

  it('no source formula → unverifiable', () => {
    expect(codesOf('N-NOT-01', { sourceTexts: ['نص عربي بلا رموز'] })).toEqual([
      ['WB_NOTATION_UNVERIFIED', 'unverifiable', ['wb_1']],
    ]);
  });

  it('the slide canvas lines count as allowed notation', () => {
    expect(codesOf('F-NOT-01', { sourceTexts: [], canvasLines: ['y = kx + b'] })).toEqual([]);
  });

  it('reads symbols outside \\mathrm and command names; subscripts are canonical', () => {
    expect(boardTexSymbols('y - y_{1} = m(x - x_1)').sort()).toEqual(['m', 'x', 'x_1', 'y', 'y_1']);
    expect(boardTexSymbols('v = 90\\mathrm{km}/\\mathrm{h}')).toEqual(['v']);
    expect(boardTexSymbols('\\Delta x \\approx \\pi')).toEqual(['x']);
    expect(boardTexSymbols('\\frac{3}{4}')).toEqual([]);
  });

  it('splits short source runs (mx) and skips words of four or more letters', () => {
    expect([...allowedSymbols(['y = mx + b', 'slope rule'])].sort()).toEqual(['b', 'm', 'x', 'y']);
    // A three-letter Latin word still reads as symbols (a known over-allowance, never a strip).
    expect([...allowedSymbols(['and'])].sort()).toEqual(['a', 'd', 'n']);
  });
});

describe('V2 (b) Arabic variable letters on a Latin-notation lesson', () => {
  it('F-NOT-02: «ص = 3س + 8» on a Latin source fails', () => {
    expect(codesOf('F-NOT-02')).toEqual([['WB_NOTATION_ARABIC_VARIABLE', 'fail', ['wb_1']]]);
  });

  it('N-NOT-02: the same text on an Arabic-notation source passes', () => {
    expect(codesOf('N-NOT-02')).toEqual([]);
  });

  it('finds only isolated letters next to math', () => {
    expect(hasIsolatedArabicVariable('ص = 3س + 8')).toBe(true);
    expect(hasIsolatedArabicVariable('٢س')).toBe(true);
    expect(hasIsolatedArabicVariable('الميل يساوي 3')).toBe(false);
    expect(hasIsolatedArabicVariable('م متر')).toBe(false);
    expect(hasIsolatedArabicVariable('نقطة المقطع: (0، 8)')).toBe(false);
  });

  it('a text drawing never feeds V2 (a)', () => {
    const actions = [
      { type: 'wb_draw_text', content: 'k = 3', x: 60, y: 40 },
    ] as unknown as BoardActionInput[];
    const [phase] = boardPhases(actions);
    expect(notationFindings(phase!, { sourceTexts: ['y = mx + b'] })).toEqual([]);
  });
});
