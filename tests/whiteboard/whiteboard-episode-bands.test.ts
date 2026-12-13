import { describe, expect, it } from 'vitest';
import {
  buildWhiteboardEpisodeBandIndex,
  whiteboardEpisodeBandWindow,
} from '../../lib/whiteboard/whiteboard-episode-bands';

describe('SVG episode bands', () => {
  it('keeps the exact viewport and uses the shared one-band overscan at boundaries', () => {
    const index = buildWhiteboardEpisodeBandIndex([
      { id: 'above', x: 0, y: 100, w: 10, h: 10 },
      { id: 'near', x: 0, y: 2700, w: 10, h: 10 },
      { id: 'boundary', x: 0, y: 4500, w: 10, h: 10 },
    ]);
    expect(whiteboardEpisodeBandWindow(index, 3600, 900)).toEqual({
      top: 3600,
      height: 900,
      rendered: { first: 3, last: 5, top: 2700, bottom: 5400 },
      candidateIds: new Set(['near', 'boundary']),
    });
  });

  it('finds a tall shape and long connector in a dense board without expanding them into bands', () => {
    const boxes = [
      ...Array.from({ length: 4000 }, (_, i) => ({
        id: `mark-${i}`,
        x: 60,
        y: 100 + i * 900,
        w: 24,
        h: 24,
      })),
      { id: 'tall', x: 20, y: 50, w: 80, h: 50_000_000 },
      { id: 'connector', x: 350, y: 20, w: 0, h: 50_000_000 },
    ];
    const index = buildWhiteboardEpisodeBandIndex(boxes);
    const visible = whiteboardEpisodeBandWindow(index, 1_800_110, 899.5);
    expect(visible).toMatchObject({ top: 1_800_110, height: 899.5 });
    expect(visible.candidateIds).toEqual(
      new Set(['mark-1999', 'mark-2000', 'mark-2001', 'mark-2002', 'tall', 'connector']),
    );
    expect(index.bands.size).toBe(4000);
    expect(index.spans.size).toBe(boxes.length);
    expect(whiteboardEpisodeBandWindow(index, 51_000_000, 900).candidateIds.size).toBe(0);
  });
});
