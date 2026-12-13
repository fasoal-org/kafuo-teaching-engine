/**
 * GTP fix-plan V1.1 C-review m11 (6 Dec 2026): «5 6» is two numbers, never 56. The exact
 * one-number reading behind a text or choice key's authority (`singleExactNumber`) no longer
 * strips the spaces between digits; a sign written apart («- 5») still reads -5. Today the
 * guide reading (`statesApproved`) already refuses «5 6» before it, so this is defence in
 * depth for the exact reading itself.
 */
import { describe, expect, it } from 'vitest';

import { singleExactNumber } from '@/lib/server/teaching-package/activity-key-authority';

const valueOf = (text: string) => {
  const read = singleExactNumber(text);
  return read && read.exact ? Number(read.n) / Number(read.d) : null;
};

describe('C-review m11: «5 6» is not one number', () => {
  it('two digit groups apart are never one number (plain or no-break space)', () => {
    expect(singleExactNumber('5 6')).toBeNull();
    expect(singleExactNumber('5 6')).toBeNull();
    expect(singleExactNumber('12 3 سم')).toBeNull();
  });

  it('one number still reads, a sign written apart included', () => {
    expect(valueOf('56')).toBe(56);
    expect(valueOf('56 سم')).toBe(56);
    expect(valueOf('- 5')).toBe(-5);
    expect(valueOf('الإجابة 2.5')).toBe(2.5);
  });
});
