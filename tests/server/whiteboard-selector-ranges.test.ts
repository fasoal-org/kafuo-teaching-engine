import { describe, expect, it } from 'vitest';
import { selectorRanges } from '@/lib/server/teaching-package/whiteboard-episode/selector-ranges';

const found = (value: string, selector: { text?: string; math?: string }) =>
  selectorRanges(value, selector).map(({ start, end }) => value.slice(start, end));
const starts = (value: string, selector: { text?: string; math?: string }) =>
  selectorRanges(value, selector).map(({ start }) => start);

describe('where a selected part stands', () => {
  it('counts a number and a single letter only as whole tokens', () => {
    expect(starts('36=6\\cdot 6', { math: '6' })).toEqual([3, 10]);
    expect(starts('2.5+5', { math: '5' })).toEqual([4]);
    expect(starts('\\frac{12}{6}=2', { math: '2' })).toEqual([13]);
    expect(starts('3\\cdot x+\\max x', { math: 'x' })).toEqual([7, 14]);
  });

  it('reads an expression without its spaces and brace sizes', () => {
    expect(found('\\left(5c-3\\right)(5c - 3)', { math: '5c-3' })).toEqual(['5c-3', '5c - 3']);
    expect(found('40c+40c', { math: '40c' })).toHaveLength(2);
  });

  it('takes a longer expression only as whole tokens outside a power', () => {
    expect(starts('140c', { math: '40c' })).toEqual([]);
    expect(starts('140c+40c', { math: '40c' })).toEqual([5]);
    expect(starts('2.5c+5c', { math: '5c' })).toEqual([5]);
    expect(starts('x^2+x^{24}+x^24', { math: 'x^2' })).toEqual([0]);
    expect(starts('40c^2+40c', { math: '40c' })).toEqual([6]);
    expect(starts('x^2+3+2+3', { math: '2+3' })).toEqual([6]);
    expect(starts('2.2+2+2', { math: '2+2' })).toEqual([4]);
    // Boards of an older profile keep the count they were accepted with.
    expect(selectorRanges('140c+40c', { math: '40c' }, false)).toHaveLength(2);
  });

  it('finds vocalized Arabic from plain letters, and only itself from vocalized ones', () => {
    const line = 'العِلمُ نورٌ والعلم قوة';
    expect(starts(line, { text: 'العلم' })).toEqual([0, 14]);
    expect(starts(line, { text: 'العِلمُ' })).toEqual([0]);
  });

  it('finds nothing for an absent or blank part', () => {
    expect(starts('a+b', { math: 'c' })).toEqual([]);
    expect(starts('a b', { text: ' ' })).toEqual([]);
  });
});
