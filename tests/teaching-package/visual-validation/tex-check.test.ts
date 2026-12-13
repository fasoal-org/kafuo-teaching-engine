/**
 * GTP DG4-WP1 W1-1: V1a slide LaTeX strict parse and V1b board TeX completeness (DG4 TE-J
 * prep §1.2.1 evidence table, D4-9), plus the copied board grammar the evaluator gates on.
 */
import { describe, expect, it } from 'vitest';

import { isBoardTex } from '@/lib/math-evaluator';
import {
  isIncompleteBoardTex,
  strictTexError,
  validateSlideLatex,
} from '@/lib/server/teaching-package/visual-validation/tex-check';
import { validateBoardActions } from '@/lib/server/teaching-package/visual-validation/validate-board';

import { boardInputOf, fixture } from './fixture-loader';

describe('V1a slide latex strict parse (validation pass only)', () => {
  it.each([
    ['F-TEX-01', 'TEX_PARSE_ERROR'],
    ['F-TEX-02', 'TEX_STRICT'],
    ['F-TEX-03', 'TEX_PARSE_ERROR'],
    ['N-TEX-01', null],
  ])('%s → %s', (id, code) => {
    expect(strictTexError(fixture(id).slideElements![0]!.latex!)).toBe(code);
  });

  it('reads only latex elements and groups element ids per code', () => {
    const result = validateSlideLatex([
      { id: 'a', type: 'latex', latex: '\\frac{a}{b' },
      { id: 'b', type: 'text', latex: '\\frac{a}{b' },
      { id: 'c', type: 'latex', latex: '\\slope = 3' },
      { id: 'd', type: 'latex', latex: 'y = 2x' },
    ]);
    expect(result).toEqual({
      verdict: 'flag',
      findings: [{ code: 'TEX_PARSE_ERROR', elementIds: ['a', 'c'] }],
    });
    expect(validateSlideLatex([])).toEqual({ verdict: 'pass', findings: [] });
  });
});

describe('V1b board TeX completeness (whole lines only)', () => {
  // §1.2.1: grammar ✓ and KaTeX ok, yet unfinished.
  it.each([
    '\\frac{}{}',
    'x = \\sqrt{}',
    'x_{} = 3',
    'y = 3x +',
    'y == 3',
    'm = \\frac{}{4}',
    'y =',
    '\\frac{1}{ }',
  ])('incomplete: %s', (tex) => {
    expect(isBoardTex(tex)).toBe(true);
    expect(isIncompleteBoardTex(tex)).toBe(true);
  });

  it.each([
    'a<b',
    '\\pi \\approx 3.14',
    '2\\mathrm{H}_2 + \\mathrm{O}_2 \\rightarrow 2\\mathrm{H}_2\\mathrm{O}',
    'a = 2\\mathrm{m}/\\mathrm{s}^{2}',
    'v = 90\\mathrm{km}/\\mathrm{h}',
    'm = \\frac{x_2 - x_1}{y_2 - y_1}',
    'y = \\frac{3}{4}x + 2',
    '\\frac{\\sqrt{2}}{2}',
  ])('complete: %s', (tex) => {
    expect(isBoardTex(tex)).toBe(true);
    expect(isIncompleteBoardTex(tex)).toBe(false);
  });

  it('the copied grammar refuses the §1.2.1 grammar-✗ rows', () => {
    for (const tex of [
      '\\frac{a}{b',
      'م = \\frac{3}{4}',
      '\\frac{1}{2}\\left(x',
      '\\slope = 3',
      '\\text{slope} = 3',
      'x^2^3',
      'y = \\frac{3}',
      '\\sim p',
    ])
      expect(isBoardTex(tex)).toBe(false);
  });

  it('is never applied to formation prefixes (N-FORM-01: the prefix «y =» stays legal)', () => {
    const entry = fixture('N-FORM-01');
    const result = validateBoardActions(boardInputOf(entry), { sourceTexts: entry.source ?? [] });
    expect(result.findings.map((item) => item.code)).not.toContain('WB_TEX_INCOMPLETE');
    expect(result.verdict).toBe('pass');
  });
});
