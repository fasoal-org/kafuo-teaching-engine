/**
 * GTP fix-plan V1.1 C4 (6 Dec 2026): the pieces under the C matrix.
 * - The instruction lexicon a SOURCE text states (Arabic and English): form and rounding;
 *   none, or two that disagree, is `null` (never invented).
 * - The exact-lexeme reader (R3-07): one number read exactly from its written form, with
 *   scientific notation; the evaluator reads keys and responses with it.
 * - The structural, order-independent form check on the math-evaluator AST.
 * Pure. The shared vector file is not touched (its cases are mirrored by the backend).
 */
import { describe, expect, it } from 'vitest';

import {
  canonicalForm,
  compareAnswer,
  hasExpressionForm,
  parseMath,
  readExactNumber,
  sameWrittenStructure,
} from '@/lib/math-evaluator';
import {
  statedExpressionForm,
  statedNumberForm,
  statedRounding,
} from '@/lib/server/teaching-package/task-semantics';

const ast = (text: string) => {
  const parsed = parseMath(text, 'plain');
  if (!parsed.ok) throw new Error(`unparsed ${text}`);
  return parsed.ast;
};

describe('C4 instruction lexicon (the bound item text states it, or nothing)', () => {
  it('expression forms, Arabic and English', () => {
    expect(statedExpressionForm('فكّ الأقواس: (x+1)(x+2)')).toBe('expanded');
    expect(statedExpressionForm('Expand (x+1)(x+2).')).toBe('expanded');
    expect(statedExpressionForm('حلّل كثيرة الحدود x^2+3x+2')).toBe('factored');
    expect(statedExpressionForm('Factor x^2+3x+2')).toBe('factored');
    expect(statedExpressionForm('بسّط العبارة 2x+3x')).toBe('simplified');
    expect(statedExpressionForm('أوجد ناتج (x+1)(x+2)')).toBeNull();
    expect(statedExpressionForm('حلّل ثم فكّ')).toBeNull();
  });

  it('number forms', () => {
    expect(statedNumberForm('اكتب الناتج في صورة كسر')).toBe('fraction');
    expect(statedNumberForm('اكتب الناتج على صورة عدد عشري')).toBe('decimal');
    expect(statedNumberForm('اكتب العدد بالصيغة العلمية')).toBe('scientific');
    expect(statedNumberForm('Write it as a decimal.')).toBe('decimal');
    expect(statedNumberForm('Write 0.00012 in scientific notation.')).toBe('scientific');
    expect(statedNumberForm('أوجد الناتج')).toBeNull();
  });

  it('rounding: places and kind', () => {
    expect(statedRounding('قرّب الناتج لأقرب جزء من مئة')).toEqual({
      decimals: 2,
      rounding: 'required',
    });
    expect(statedRounding('قرّب لأقرب عُشر')).toEqual({ decimals: 1, rounding: 'required' });
    expect(statedRounding('قرّب لأقرب عدد صحيح')).toEqual({ decimals: 0, rounding: 'required' });
    expect(statedRounding('اكتب الناتج مقربًا إلى 3 منازل عشرية')).toEqual({
      decimals: 3,
      rounding: 'required',
    });
    expect(statedRounding('Round to two decimal places.')).toEqual({
      decimals: 2,
      rounding: 'required',
    });
    expect(statedRounding('give at least 2 decimal places')).toEqual({
      decimals: 2,
      rounding: 'at_least',
    });
    expect(statedRounding('أوجد الناتج')).toBeNull();
    expect(statedRounding('قرّب لأقرب عُشر ثم لأقرب جزء من مئة')).toBeNull();
  });
});

describe('C4 exact-lexeme reader and scientific notation (R3-07)', () => {
  it('reads the written number exactly, never through a JS number', () => {
    const tiny = readExactNumber('0.0000001')!;
    expect(tiny.form).toBe('decimal');
    expect(tiny.value).toEqual({ exact: true, n: BigInt(1), d: BigInt(10000000) });
    // A JS number prints it `1e-7`: the same exact value.
    expect(readExactNumber(String(0.0000001))!.value).toEqual(tiny.value);
    expect(readExactNumber('3/4')).toMatchObject({ form: 'fraction', decimals: null });
    expect(readExactNumber('١٢')).toMatchObject({ form: 'integer', decimals: 0 });
    expect(readExactNumber('12 سم')).toBeNull();
    expect(readExactNumber('1 2')).toBeNull();
  });

  it('scientific notation in every written style, both directions', () => {
    // C-review m10 (changed fixture, labelled): the scientific reading is a g5.v16 (`gtp11`)
    // key's only. Was: `{ type: 'numeric', value: '0.00012' }`.
    const key = { type: 'numeric' as const, value: '0.00012', rules: 'gtp11' as const };
    for (const response of ['1.2e-4', '1.2E-4', '1.2 × 10^-4', '1.2x10^(-4)', '1.2*10^-4']) {
      expect(compareAnswer(response, key).outcome).toBe('correct');
    }
    expect(compareAnswer('1.2 × 10^-5', key).outcome).toBe('incorrect');
    expect(readExactNumber('1.2 × 10^-4')).toMatchObject({ form: 'scientific' });
  });

  it('the exponent is capped at 400 either way (no unbounded BigInt power)', () => {
    expect(readExactNumber('1e400')).toMatchObject({ form: 'scientific' });
    expect(readExactNumber('1e-400')).toMatchObject({ form: 'scientific' });
    expect(readExactNumber('1e401')).toBeNull();
    expect(readExactNumber('1 × 10^-100000')).toBeNull();
    // C-review m10 (changed fixture, labelled): a `gtp11` key. Was: no `rules`.
    expect(compareAnswer('1e401', { type: 'numeric', value: '1', rules: 'gtp11' })).toMatchObject({
      outcome: 'invalid',
      code: 'NOT_A_NUMBER',
    });
  });

  it('a scientific form asked for: another form of the right value is FORM', () => {
    // C-review m10 (changed fixture, labelled): a `gtp11` key. Was: no `rules`.
    const key = {
      type: 'numeric' as const,
      value: '0.00012',
      form: 'scientific' as const,
      rules: 'gtp11' as const,
    };
    expect(compareAnswer('1.2 × 10^-4', key)).toMatchObject({ outcome: 'correct' });
    expect(compareAnswer('0.00012', key)).toMatchObject({ outcome: 'incorrect', code: 'FORM' });
  });

  it('no form or rounding on the key: today’s rule (within half a unit of its places)', () => {
    const key = { type: 'numeric' as const, value: '3.24', decimals: 2 };
    expect(compareAnswer('3.238', key).outcome).toBe('correct');
    expect(compareAnswer('3/4', { type: 'numeric', value: '0.75' }).outcome).toBe('correct');
  });
});

describe('C4 structural form on the AST (any term or factor order)', () => {
  it('canonical form ignores term and factor order, never the written form', () => {
    expect(canonicalForm(ast('(x+2)(x+1)'))).toBe(canonicalForm(ast('(x+1)(x+2)')));
    expect(canonicalForm(ast('6+2x'))).toBe(canonicalForm(ast('2x+6')));
    expect(canonicalForm(ast('2(x+3)'))).not.toBe(canonicalForm(ast('2x+6')));
    expect(sameWrittenStructure('(x+2)(x+1)', 'plain', '(x+1)(x+2)', 'plain')).toBe(true);
    expect(sameWrittenStructure('x^2+3x+2', 'plain', '(x+1)(x+2)', 'plain')).toBe(false);
  });

  it('expanded, factored and simplified', () => {
    expect(hasExpressionForm(ast('x^2+3x+2'), 'expanded')).toBe(true);
    expect(hasExpressionForm(ast('(x+1)(x+2)'), 'expanded')).toBe(false);
    expect(hasExpressionForm(ast('(x+1)^2'), 'expanded')).toBe(false);
    expect(hasExpressionForm(ast('(x+1)(x+2)'), 'factored')).toBe(true);
    expect(hasExpressionForm(ast('x(x+3)'), 'factored')).toBe(true);
    expect(hasExpressionForm(ast('x^2+3x+2'), 'factored')).toBe(false);
    expect(hasExpressionForm(ast('5x+2'), 'simplified')).toBe(true);
    expect(hasExpressionForm(ast('2x+3x+2'), 'simplified')).toBe(false);
    expect(hasExpressionForm(ast('(x+1)(x+2)'), 'any')).toBe(true);
  });
});
