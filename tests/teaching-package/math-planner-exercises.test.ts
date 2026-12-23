/** What an attempt leaves out of the exercises it was made for. The words are invented. */
import { describe, expect, it } from 'vitest';

import { readAttempt } from '@/lib/server/teaching-package/math-planner-exercises';

describe('an attempt whose exercise needs a picture', () => {
  const read = (...keyPoints: string[]) =>
    readAttempt({ keyPoints } as never, [{ question: 'أوجد 2 + 3.' }], {
      guide: null,
      guideItems: [],
      unitTexts: new Map(),
      factUnits: [],
    });

  it('is excused for it, and its number is nothing the exercise gives', () => {
    expect(read('حل المسألة — (4) أوجد مساحة الدائرة الملوّنة.', '(5) أوجد 2 + 3.')).toEqual({
      lost: 1,
      pictured: 1,
      others: [],
    });
    expect(
      read('حل المسألة — (4) أوجد مساحة الدائرة الملوّنة التي قطرها 6.', '(5) أوجد 2 + 3.'),
    ).toEqual({ lost: 1, pictured: 0, others: [] });
  });
});
