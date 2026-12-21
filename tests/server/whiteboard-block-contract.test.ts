import { describe, expect, it } from 'vitest';
import {
  boardSchema,
  episodeFormat,
} from '@/lib/server/teaching-package/whiteboard-episode/writer-output';
import { cleanWriterFields } from '@/lib/server/teaching-package/whiteboard-episode/writer-fields';

const table = {
  op: 'table',
  id: 't',
  rows: [
    ['x', 'y'],
    ['2', ''],
  ],
  color: null,
  place: { relation: 'next', target: null },
};
const image = {
  op: 'image',
  id: 'i',
  src: 'approved',
  alt: null,
  crop: null,
  place: { relation: 'column', target: 't' },
};
const cell = { op: 'cell', target: 't', row: 1, column: 1, text: '4' };
function episode(...ops: unknown[]) {
  return {
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: {
      episodeId: 'lesson',
      title: 'lesson',
      lang: 'ar-SA',
      steps: [
        {
          id: 'step',
          title: 'step',
          sentences: [{ id: 'sentence', parts: ops.map((op) => ({ text: 'teach', ops: [op] })) }],
        },
      ],
    },
  };
}
describe('Phase 2 writer operation contract', () => {
  it('selects a separate schema for every combination of side channels', () => {
    expect(episodeFormat(false, false, true, true)).toBe('episode_placed_blocks');
    expect(episodeFormat(true, false, true, true)).toBe('episode_placed_blocks_checks');
    expect(episodeFormat(false, true, true, true)).toBe('episode_placed_blocks_reports');
    expect(episodeFormat(true, true, true, true)).toBe('episode_placed_blocks_checks_reports');
    expect(episodeFormat(false, false, true)).toBe('episode_placed');
  });
  it('accepts timed cell writes and placed table and image operations', () => {
    expect(
      boardSchema('episode_placed_blocks').safeParse(episode(table, image, cell)).success,
    ).toBe(true);
    expect(boardSchema('episode_placed').safeParse(episode(table, image, cell)).success).toBe(
      false,
    );
  });
  it('rejects coordinates and presentation roles on placed blocks', () => {
    for (const op of [
      { ...table, x: 42 },
      { ...image, role: 'body' },
      { ...table, groupId: 'wbg_1' },
      { ...cell, row: -1 },
    ]) {
      expect(boardSchema('episode_placed_blocks').safeParse(episode(op)).success).toBe(false);
    }
  });
  it('preserves placement and logical indices through field cleaning', () => {
    expect(cleanWriterFields(episode(table, image, cell), false, () => {}, true, true)).toEqual(
      episode({ ...table, color: undefined }, { ...image, alt: undefined, crop: undefined }, cell),
    );
  });
});
