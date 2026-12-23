import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  boardPointAt,
  fitWhiteboardBoard,
  sharedBoardWidths,
} from '@/lib/whiteboard/whiteboard-board-size';
import { boardViewTop } from '@/lib/whiteboard/whiteboard-episode-camera';
import { whiteboardProgramAt } from '@openmaic/dsl';
import { linkedBoardContent } from '../fixtures/whiteboard-episode/linked-board';

const cases = JSON.parse(
  readFileSync('tests/fixtures/whiteboard-episode/board-sizes.json', 'utf8'),
) as {
  heights: Record<string, number>;
  fit: {
    name: string;
    widths: number[];
    window: [number, number];
    expected: { width: number; viewHeight: number; scale: number } | null;
  }[];
  views: {
    name: string;
    start: number;
    work: [number, number];
    height: number;
    tops: number[];
    expected: number | null;
  }[];
};

describe('the board for a window', () => {
  it.each(cases.fit)('$name', ({ widths, window: [width, height], expected }) => {
    const size = fitWhiteboardBoard(
      widths.map((item) => ({ width: item, height: cases.heights[item]! })),
      { width, height },
    );
    expect(size && { ...size, scale: Math.round(size.scale * 10_000) / 10_000 }).toEqual(expected);
    if (size) {
      const actual = Math.min(width / size.width, height / size.viewHeight);
      expect(actual * (size.width < 1000 ? 31 : 28)).toBeGreaterThanOrEqual(13);
      expect(size.scale).toBe(actual);
      const point = boardPointAt(
        size,
        { width, height },
        { x: width / 2, y: (actual * size.viewHeight) / 2 },
        300,
      );
      expect(point?.x).toBeCloseTo(size.width / 2);
      expect(point?.y).toBeCloseTo(300 + size.viewHeight / 2);
    }
  });

  it.each(cases.views)('view: $name', ({ start, work, height, tops, expected }) => {
    expect(boardViewTop(start, work[0], work[1], height, tops) ?? null).toBe(expected);
  });

  it('maps a touch to the board through its own scale, side space and view', () => {
    const size = { width: 760, viewHeight: 1000, scale: 0.5 };
    const window = { width: 400, height: 500 };
    expect(boardPointAt(size, window, { x: 200, y: 100 }, 300)).toEqual({ x: 380, y: 500 });
    expect(boardPointAt(size, window, { x: 5, y: 100 }, 300)).toBeNull();
  });

  it('uses only widths every episode on the board was placed for', () => {
    const { program } = linkedBoardContent();
    expect(sharedBoardWidths([program])).toEqual([1600, 760]);
    const { boardLayouts: _none, ...main } = program;
    expect(sharedBoardWidths([main, program])).toEqual([1600]);
    const { boardView: _view, ...older } = main;
    expect(sharedBoardWidths([older, program])).toEqual([]);
  });

  it('changes places only: the same ids, words, cues and order on every width', () => {
    const { program } = linkedBoardContent();
    const narrow = whiteboardProgramAt(program, 760);
    const said = (steps: typeof program.steps) =>
      steps.map(({ ops, ...step }) => ({
        ...step,
        ops: ops.map((op) => ({ ...op, x: 0, y: 0 })),
      }));
    expect(said(narrow.steps)).toEqual(said(program.steps));
    expect(narrow.boardLinks).toEqual(program.boardLinks);
    expect(narrow.boardView).toMatchObject({ width: 760, tops: [0, 700], bottom: 1700 });
    expect(narrow.steps[1]!.ops[1]).toMatchObject({ id: 'effect', x: 40, y: 300 });
    expect(narrow).not.toHaveProperty('boardLayouts');
    expect(whiteboardProgramAt(program, 1600).steps).toEqual(program.steps);
  });
});
