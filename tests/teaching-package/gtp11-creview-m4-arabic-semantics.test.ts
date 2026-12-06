/**
 * GTP fix-plan V1.1 C-review M4 + m2 (6 Dec 2026): the usual Arabic book phrasings of a form
 * or a rounding are read («إلى أقرب», «جزء من المئة», a و/ف/ثم prefix, an attached pronoun);
 * «على الأقل» makes a rounding `at_least` only next to the places phrase.
 */
import { describe, expect, it } from 'vitest';

import { statedExpressionForm, statedRounding } from '@/lib/server/teaching-package/task-semantics';

const required = (decimals: number) => ({ decimals, rounding: 'required' });

describe('C-review M4: Arabic rounding phrasings', () => {
  it('«إلى أقرب» and «جزء من المئة / مئة / مائة»', () => {
    expect(statedRounding('قرّب إلى أقرب جزء من مئة')).toEqual(required(2));
    expect(statedRounding('قرّب الناتج إلى أقرب جزء من المئة')).toEqual(required(2));
    expect(statedRounding('قرب الناتج لأقرب جزء من المائة')).toEqual(required(2));
    expect(statedRounding('قرّب إلى أقرب عُشر')).toEqual(required(1));
    expect(statedRounding('قرّب إلى أقرب جزء من عشرة')).toEqual(required(1));
    expect(statedRounding('قرّبه إلى أقرب عدد صحيح')).toEqual(required(0));
    expect(statedRounding('ثم قرّبها إلى أقرب جزء من ألف')).toEqual(required(3));
    expect(statedRounding('اكتب الناتج بمنزلتين عشريتين')).toEqual(required(2));
  });
});

describe('C-review M4: prefixes and attached pronouns on حلّل / بسّط / فكّ', () => {
  it('reads «وحلّل», «حلّلها», «فبسّطها», «ثم فكّها»', () => {
    expect(statedExpressionForm('اكتب العبارة وحلّلها تحليلًا تامًا')).toBe('factored');
    expect(statedExpressionForm('حلّلها')).toBe('factored');
    expect(statedExpressionForm('أوجد ناتج الضرب وحلّل')).toBe('factored');
    expect(statedExpressionForm('اجمع الحدود فبسّطها')).toBe('simplified');
    expect(statedExpressionForm('بسّطوا العبارة')).toBe('simplified');
    expect(statedExpressionForm('ثم فكّها')).toBe('expanded');
    // Never a word that only starts like one.
    expect(statedExpressionForm('ما الفكرة الرئيسة؟')).toBeNull();
    expect(statedExpressionForm('ما البسيط في هذا؟')).toBeNull();
  });
});

describe('C-review m2: «على الأقل» only next to the places phrase', () => {
  it('at least the places, or a required rounding when «على الأقل» is elsewhere', () => {
    expect(statedRounding('اكتب الناتج بمنزلتين عشريتين على الأقل')).toEqual({
      decimals: 2,
      rounding: 'at_least',
    });
    expect(statedRounding('give at least 2 decimal places')).toEqual({
      decimals: 2,
      rounding: 'at_least',
    });
    expect(
      statedRounding('قرّب لأقرب جزء من مئة، ثم تحقق من إجابتك بطريقتين مختلفتين على الأقل'),
    ).toEqual(required(2));
    expect(statedRounding('Check at least two ways, then round to two decimal places.')).toEqual(
      required(2),
    );
  });
});
