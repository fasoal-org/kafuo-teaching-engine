/**
 * GTP fix-plan V1.1 C-review m1 (6 Dec 2026): written forms that were falsely accepted.
 * - `factored`: a trivial factor `1*(…)` or power `(…)^1` is not a factorization;
 * - `expanded`: `-(x+1)` is a negated sum, not expanded;
 * - `simplified`: `x*x` (a repeated factor) and an unreduced `3/6` are not simplified;
 * - `scientific`: the mantissa must satisfy 1 ≤ |a| < 10.
 * Cases marked "same class" go past the listed ones (labelled).
 */
import { describe, expect, it } from 'vitest';

import { compareAnswer, hasExpressionForm, parseMath } from '@/lib/math-evaluator';

const inForm = (text: string, form: 'expanded' | 'factored' | 'simplified') => {
  const parsed = parseMath(text, 'plain');
  if (!parsed.ok || parsed.kind !== 'expression') throw new Error(`not an expression: ${text}`);
  return hasExpressionForm(parsed.ast, form);
};

describe('C-review m1: factored', () => {
  it('a trivial factor 1 or power 1 is not a factorization', () => {
    expect(inForm('1*(x+1)', 'factored')).toBe(false);
    expect(inForm('(x+1)^1', 'factored')).toBe(false);
    // same class, beyond the listed case: the trivial factor on the right.
    expect(inForm('(x+1)*1', 'factored')).toBe(false);
    // still factored
    expect(inForm('(x+1)(x+2)', 'factored')).toBe(true);
    expect(inForm('2(x+3)', 'factored')).toBe(true);
    expect(inForm('(x+1)^2', 'factored')).toBe(true);
  });
});

describe('C-review m1: expanded', () => {
  it('a negated sum is not expanded; a negative term is', () => {
    expect(inForm('-(x+1)', 'expanded')).toBe(false);
    // same class, beyond the listed case: a subtracted parenthesized sum.
    expect(inForm('x-(y+1)', 'expanded')).toBe(false);
    expect(inForm('-x-1', 'expanded')).toBe(true);
    expect(inForm('-x+1', 'expanded')).toBe(true);
    expect(inForm('x-y-1', 'expanded')).toBe(true);
    expect(inForm('x^2+2x+1', 'expanded')).toBe(true);
  });
});

describe('C-review m1: simplified', () => {
  it('a repeated factor or an unreduced number fraction is not simplified', () => {
    expect(inForm('x*x', 'simplified')).toBe(false);
    expect(inForm('3/6', 'simplified')).toBe(false);
    // same class, beyond the listed cases.
    expect(inForm('x*x^2', 'simplified')).toBe(false);
    expect(inForm('6/3', 'simplified')).toBe(false);
    expect(inForm('3x/6', 'simplified')).toBe(false);
    // still simplified
    expect(inForm('x^2', 'simplified')).toBe(true);
    expect(inForm('1/2', 'simplified')).toBe(true);
    expect(inForm('5x+2', 'simplified')).toBe(true);
    expect(inForm('x*y', 'simplified')).toBe(true);
  });
});

describe('C-review m1: scientific needs 1 ≤ |a| < 10', () => {
  // C-review m10 (changed fixture, labelled): a g5.v16 key carries `rules: 'gtp11'`.
  const key = { type: 'numeric', value: '12000', form: 'scientific', rules: 'gtp11' } as const;
  it('a mantissa outside [1, 10) is FORM; a normalized one is correct', () => {
    expect(compareAnswer('1.2e4', key)).toMatchObject({ outcome: 'correct' });
    expect(compareAnswer('-1.2 × 10^4', { ...key, value: '-12000' })).toMatchObject({
      outcome: 'correct',
    });
    expect(compareAnswer('12e3', key)).toMatchObject({ outcome: 'incorrect', code: 'FORM' });
    expect(compareAnswer('0.12 × 10^5', key)).toMatchObject({
      outcome: 'incorrect',
      code: 'FORM',
    });
    expect(compareAnswer('120 × 10^2', key)).toMatchObject({
      outcome: 'incorrect',
      code: 'FORM',
    });
  });
});
