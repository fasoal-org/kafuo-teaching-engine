import { beforeEach, expect, it, vi } from 'vitest';
import {
  type WhiteboardEpisodeContent,
  type WhiteboardOp,
  type WhiteboardProgramStep,
} from '@openmaic/dsl';
import { improveMathBoard } from '@/lib/server/teaching-package/whiteboard-episode/math-board-continuity';
import {
  registerBoardMeasurement,
  checkWhiteboardEpisode,
} from '@/lib/server/teaching-package/whiteboard-episode/checker';
import { checkMeasuredEpisode } from '@/lib/server/teaching-package/whiteboard-episode/measured-layout';

vi.mock('@/lib/server/teaching-package/whiteboard-episode/measured-layout', () => ({
  checkMeasuredEpisode: vi.fn(),
}));

const cue = (sentenceId: string) => ({ sentenceId, text: 'look', occurrence: 1 });
const step = (id: string, ops: WhiteboardOp[]): WhiteboardProgramStep => ({
  id,
  title: id,
  say: 'look here',
  sentences: [{ id, text: 'look here' }],
  ops,
});
const groupId = 'wbg_876';
function makeBoard(noteX = 1280, equationX = 320): WhiteboardEpisodeContent {
  const c = cue('solve');
  return {
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: {
      episodeId: 'example',
      title: 'Test',
      lang: 'en',
      guidedBoard: true,
      penGestures: true,
      boardView: {
        v: 1,
        width: 1600,
        height: 900,
        tones: [],
        opens: [{ step: 'draw' }],
        tops: [0],
        bottom: 1450,
      },
      steps: [
        step('draw', [
          {
            op: 'image',
            id: 'fig',
            src: '/api/classroom-media/sample/media/sample.png',
            x: 50,
            y: 90,
            w: 400,
            h: 280,
            alt: 'diagram',
            cue: cue('draw'),
          },
        ]),
        step('solve', [
          { op: 'laser', target: 'fig', part: { id: 'fig' }, cue: c },
          {
            op: 'equation',
            id: 'line',
            x: equationX,
            y: 1000,
            latex: 'x=1',
            size: 40,
            anchor: 'start',
            groupId,
            cue: c,
          },
          {
            op: 'write',
            id: 'why',
            x: noteX,
            y: 990,
            size: 32,
            text: 'Reason',
            anchor: 'middle',
            groupId,
            cue: c,
          },
          {
            op: 'equation',
            id: 'next',
            x: equationX,
            y: 1110,
            latex: 'y=2',
            size: 40,
            anchor: 'start',
            groupId,
            cue: c,
          },
        ]),
      ],
    },
  };
}
function checked(c: WhiteboardEpisodeContent) {
  for (const step of c.program.steps)
    for (const op of step.ops) {
      if (op.op === 'write') registerBoardMeasurement(op, { width: 250, height: 80 });
      if (op.op === 'equation') registerBoardMeasurement(op, { width: 420, height: 60 });
    }
  return checkWhiteboardEpisode(c);
}
beforeEach(() => {
  vi.mocked(checkMeasuredEpisode)
    .mockReset()
    .mockImplementation(async (c) => checked(c));
});
it('stacks the clipped note below its equation when the diagram leaves no lateral room', async () => {
  const original = makeBoard();
  const before = structuredClone(original);
  const result = await improveMathBoard(original, []);
  expect(original).toEqual(before);
  expect(result?.checked?.findings).toEqual([]);
  const [image, mark, eq, note, next] = result!.content.program.steps[1]!.ops;
  expect(image).toMatchObject({ op: 'image', x: 44 });
  expect(mark).toMatchObject({ op: 'mark', target: { id: 'fig-recap-example' } });
  expect(eq).toMatchObject({ op: 'equation', x: 562, y: 1000 });
  expect(note).toMatchObject({ op: 'write', size: 32, text: 'Reason', y: 1092, cue: cue('solve') });
  expect(next).toMatchObject({ op: 'equation', y: 1212 });
  expect(result!.content.program.boardView!.bottom).toBe(1552);
});
it('preserves the row by limiting the offset when the recap has space', async () => {
  const result = await improveMathBoard(makeBoard(1280, 600), []);
  const ops = result!.content.program.steps[1]!.ops;
  expect(result?.checked?.findings).toEqual([]);
  expect(ops[3]).toMatchObject({ op: 'write', x: 1431, y: 990 });
  expect(ops[2]).toMatchObject({ op: 'equation', x: 751, y: 1000 });
});
it('leaves an already fitting recap untouched', async () => {
  const result = await improveMathBoard(makeBoard(1100), []);
  expect(result?.checked?.findings).toEqual([]);
  expect(result!.content.program.steps[1]!.ops[3]).toMatchObject({ x: 1342, y: 990 });
  expect(checkMeasuredEpisode).toHaveBeenCalledTimes(1);
});
it('keeps the checked layout and its existing advisory if retrying fails', async () => {
  vi.mocked(checkMeasuredEpisode)
    .mockImplementationOnce(async (c) => checked(c))
    .mockRejectedValueOnce(new Error('unavailable'));
  const result = await improveMathBoard(makeBoard(), []);
  expect(result?.checked?.findings).toMatchObject([{ code: 'WHITEBOARD_OUT_OF_BOUNDS' }]);
  expect(result!.content.program.steps[1]!.ops[3]).toMatchObject({ x: 1522, y: 990 });
});
