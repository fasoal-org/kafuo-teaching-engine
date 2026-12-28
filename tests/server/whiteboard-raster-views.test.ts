import { expect, it } from 'vitest';
import type { WhiteboardProgram } from '@openmaic/dsl';
import { visibleBoardView } from '@/lib/server/teaching-package/whiteboard-episode/board-view';

it('keeps only released camera positions when filtering rasters, across widths', () => {
  const steps = ['intro', 'question', 'answer'].map((id) => ({
    id,
    ops: [],
    sentences: [{ id: id + '-line' }],
  }));
  const opens = steps.map(({ id }) => ({ step: id, sentence: id + '-line' }));
  const program = {
    steps,
    boardView: { width: 1600, height: 900, tones: [], tops: [0, 900, 1800], opens },
    boardLayouts: [
      {
        width: 760,
        height: 1200,
        tops: [0, 1200, 2400],
        opens,
        steps: { intro: [], question: [], answer: [] },
      },
    ],
  } as unknown as WhiteboardProgram;
  const prefix = program.steps.slice(0, 2);
  const released = { steps: prefix, ...visibleBoardView(program, prefix) };
  expect(released.boardView?.opens).toBeUndefined();
  const filtered = prefix.map((step) => ({ ...step, ops: [] }));
  const view = visibleBoardView(released, filtered, undefined, undefined, 'raster');
  expect(view.boardView?.tops).toEqual([0, 900]);
  expect(view.boardLayouts?.[0]?.tops).toEqual([0, 1200]);
  const shorter = visibleBoardView(released, filtered.slice(0, 1), undefined, undefined, 'raster');
  expect(shorter.boardView?.tops).toEqual([0]);
  expect(shorter.boardLayouts?.[0]?.tops).toEqual([0]);
  const cut = [filtered[0]!, { ...filtered[1]!, sentences: [] }];
  expect(visibleBoardView(released, cut, undefined, undefined, 'raster').boardView?.tops).toEqual([
    0,
  ]);
  expect(visibleBoardView(released, filtered).boardView?.tops).toEqual([0]);
});
