/**
 * GTP fix-plan V1.1 C-review M1 (6 Dec 2026): a bare number in the prompt never cites a book
 * item. For a label that is only a number, the prompt cites it with a citation phrase
 * (السؤال / تدرّب / تمرين / س + N, Arabic or Latin digits) or restates the item; an open
 * written answer is bound only by restating the item.
 */
import { describe, expect, it } from 'vitest';

import {
  verifyActivityBinding,
  type BindableGuideItem,
} from '@/lib/server/teaching-package/activity-key-authority';

const numbered: BindableGuideItem = {
  contentUnitId: 'u-3',
  number: 3,
  letter: null,
  display: '3',
  answer: { type: 'number', value: 5 },
  // The item's own text, as `guideItemQuestionText` reads it (its label is not part of it).
  questionText: 'أوجد ناتج جمع العددين.',
} as BindableGuideItem;

const keyed = (prompt: string) =>
  ({
    id: 'a1',
    type: 'activity',
    pattern: 'understanding_check',
    prompt,
    inputType: 'numeric',
    evaluation: 'deterministic',
    key: { kind: 'numeric', value: '5' },
    authority: { source: 'guide_item', item: '3' },
  }) as never;

describe('C-review M1: a bare digit is not a citation', () => {
  it('«اذكر 3 أسباب» never binds item 3', () => {
    expect(verifyActivityBinding(keyed('اذكر 3 أسباب لذلك'), [numbered])).toBeNull();
    expect(verifyActivityBinding(keyed('كم يساوي 3 أمثال العدد؟'), [numbered])).toBeNull();
  });

  it('a citation phrase or a restatement binds (Arabic and Latin digits)', () => {
    for (const prompt of [
      'في السؤال 3: ما الناتج؟',
      'حل السؤال ٣',
      'تدرّب 3: ما الناتج؟',
      'التمرين رقم 3',
      'س3: ما الناتج؟',
      'وفي السؤال 3 نجد الناتج',
      'أوجد ناتج جمع العددين.',
    ]) {
      expect(verifyActivityBinding(keyed(prompt), [numbered]), prompt).not.toBeNull();
    }
  });

  it('a lettered label keeps today’s rule («1A» names itself)', () => {
    const lettered = { ...numbered, letter: 'A', display: '1A', number: 1 } as BindableGuideItem;
    const activity = {
      ...(keyed('حل 1A') as object),
      authority: { source: 'guide_item', item: '1A' },
    } as never;
    expect(verifyActivityBinding(activity, [lettered])).not.toBeNull();
  });

  it('an open written answer binds only by restating the item', () => {
    const proof = {
      ...numbered,
      answer: undefined,
      modelAnswer: { kind: 'proof', text: 'لأن مجموع العددين خمسة' },
    } as unknown as BindableGuideItem;
    const open = (prompt: string) =>
      ({
        id: 'o1',
        type: 'activity',
        pattern: 'self_explanation',
        prompt,
        inputType: 'free_text',
        evaluation: 'graded',
        authority: { source: 'guide_item', item: '3' },
      }) as never;
    expect(verifyActivityBinding(open('في السؤال 3: اشرح السبب'), [proof])).toBeNull();
    expect(verifyActivityBinding(open('أوجد ناتج جمع العددين.'), [proof])).not.toBeNull();
  });
});
