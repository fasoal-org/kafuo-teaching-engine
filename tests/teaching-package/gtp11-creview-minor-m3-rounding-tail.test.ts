/**
 * GTP fix-plan V1.1 C-review m3 (6 Dec 2026): a calculation prompt whose rounding clause is
 * followed by another operation («… مقرّبًا لأقرب جزء من مئة ثم أضف 1») is not one closed
 * calculation: the tail is never cut off with the operation in it (fail closed, no authority).
 */
import { describe, expect, it } from 'vitest';

import { promptCalculationValue } from '@/lib/server/teaching-package/activity-key-authority';

describe('C-review m3: an operation after the rounding gives no calculation authority', () => {
  it('fails closed when an operation follows the rounding clause', () => {
    expect(promptCalculationValue('احسب 3 ÷ 4 مقرّبًا لأقرب جزء من عشرة ثم أضف 1')).toBeNull();
    expect(
      promptCalculationValue('كم ناتج 1 ÷ 3 مقربًا لأقرب جزء من مئة، واطرح منه 2؟'),
    ).toBeNull();
    expect(
      promptCalculationValue('Compute 1 ÷ 3, round to two decimal places, then add 1'),
    ).toBeNull();
    expect(promptCalculationValue('احسب 1 ÷ 3 مقربًا لأقرب جزء من مئة + 1')).toBeNull();
  });

  it('a rounding clause alone still closes the calculation', () => {
    expect(promptCalculationValue('احسب 3 ÷ 4 مقرّبًا لأقرب جزء من عشرة')).toBe(0.75);
    expect(promptCalculationValue('كم ناتج 1 ÷ 3 مقربًا لأقرب جزء من مئة؟')).toBeCloseTo(1 / 3);
    expect(promptCalculationValue('Compute 1 ÷ 4, round to two decimal places.')).toBe(0.25);
  });
});
