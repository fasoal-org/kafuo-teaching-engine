/**
 * GTP fix-plan V1.1 C-review m4 (6 Dec 2026): when an item's question text is the whole-unit
 * fallback (a numbered item its unit does not print), no form or rounding is read from it —
 * another item's «قرّب …» or «حلّل» never becomes this item's task.
 */
import { describe, expect, it } from 'vitest';

import {
  guideBindableItems,
  taskKeyOf,
} from '@/lib/server/teaching-package/activity-key-authority';
import type { KeyedGuideItem } from '@/lib/server/teaching-package/guide-answers';

const keyed = (number: number): KeyedGuideItem => ({
  contentUnitId: 'u-1',
  label: `${number}`,
  element: 'try_it',
  number,
  letter: null,
  display: `${number}`,
  answer: { type: 'number', value: 0.33 },
});

const UNIT = '1) قرّب 1 ÷ 3 لأقرب جزء من مئة\n2) حلّل العبارة x^2 + 2x';

const numericActivity = {
  prompt: 'السؤال',
  key: { kind: 'numeric', value: '0.33' },
} as const;

const taskKey = (item: ReturnType<typeof guideBindableItems>[number]) =>
  taskKeyOf(
    numericActivity as never as Parameters<typeof taskKeyOf>[0],
    {
      item,
      binding: { source: 'guide_item' },
    } as never,
  ).key as { decimals?: number; rounding?: string };

describe('C-review m4: no task semantics from the whole-unit fallback', () => {
  it('a numbered item the unit does not print reads no rounding from the unit', () => {
    const [missing] = guideBindableItems(
      { keyed: [keyed(7)], modelAnswers: [] },
      new Map([['u-1', UNIT]]),
    );
    // The fallback text is still kept for restatement; only task semantics skip it.
    expect(missing!.questionText).not.toBe('');
    expect(taskKey(missing!)).not.toHaveProperty('rounding');
  });

  it('an item the unit prints still reads its own rounding', () => {
    const [own] = guideBindableItems(
      { keyed: [keyed(1)], modelAnswers: [] },
      new Map([['u-1', UNIT]]),
    );
    expect(taskKey(own!)).toMatchObject({ decimals: 2, rounding: 'required' });
  });
});
