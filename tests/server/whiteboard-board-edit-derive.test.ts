// A staff correction of a measured board, worked out by the server with real ink: the same words
// get their own room on every width, what stands below follows, and nothing is dropped, shrunk or
// covered to make it fit.
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  isWhiteboardEpisodeContent,
  whiteboardBoardWidths,
  whiteboardProgramAt,
  type WhiteboardEpisodeContent,
  type WhiteboardOp,
  type WhiteboardProgram,
} from '@openmaic/dsl';
import type { WhiteboardOperationChange } from '@/lib/edit/whiteboard-episode-properties';
import {
  BoardEditRefused,
  deriveBoardEdit,
} from '@/lib/server/teaching-package/whiteboard-episode/board-edit';
import { flowPlannedEpisode } from '@/lib/server/teaching-package/whiteboard-episode/checker';
import type { AppScene } from '@/lib/types/stage';
import { linkedBoardContent } from '../fixtures/whiteboard-episode/linked-board';
import {
  compileReply,
  line,
  math,
  part,
  reply,
  spot,
} from '../fixtures/whiteboard-episode/linked-reply';
import partC from '../fixtures/whiteboard-episode/proof-part-c.json';

type Row = Record<string, unknown>;
const WIDTHS = [1600, 1100, 760];

const contentOf = (program: WhiteboardProgram): WhiteboardEpisodeContent => ({
  type: 'whiteboard-episode',
  formatVersion: 1,
  program: {
    ...program,
    steps: program.steps.map((step) => ({
      ...step,
      say: step.sentences.map(({ text }) => text).join(' '),
    })),
  },
});
const sceneOf = (program: WhiteboardProgram, order = 1): AppScene =>
  ({
    id: 'scene-' + order,
    stageId: 'stage',
    type: 'whiteboard-episode',
    title: '',
    order,
    outlineId: program.episodeId,
    actions: [],
    content: contentOf(program),
  }) as AppScene;

/** The place of an object's first operation. */
function placeOf(program: WhiteboardProgram, id: string) {
  for (const { id: stepId, ops } of program.steps)
    for (const [opIndex, op] of ops.entries())
      if ('id' in op && op.id === id && op.op !== 'mark') return { stepId, opIndex };
  throw new Error('no ' + id);
}
const opOf = (program: WhiteboardProgram, id: string, width = 1600) => {
  const { stepId, opIndex } = placeOf(program, id);
  return whiteboardProgramAt(program, width).steps.find((step) => step.id === stepId)!.ops[
    opIndex
  ] as unknown as Row & { x: number; y: number; text: string; size?: number };
};
const change = (
  program: WhiteboardProgram,
  id: string,
  fields: Row,
): WhiteboardOperationChange => ({
  ...placeOf(program, id),
  fields,
});
async function edited(
  program: WhiteboardProgram,
  changes: Record<string, Row>,
  later: WhiteboardProgram[] = [],
) {
  const { content } = await deriveBoardEdit(
    [sceneOf(program), ...later.map((item, i) => sceneOf(item, i + 2))],
    'scene-1',
    Object.entries(changes).map(([id, fields]) => change(program, id, fields)),
  );
  expect(isWhiteboardEpisodeContent(content)).toBe(true);
  // A width is never the price of a correction.
  expect(whiteboardBoardWidths(content.program)).toEqual(whiteboardBoardWidths(program));
  return content.program;
}
const refusal = (promise: Promise<unknown>) =>
  promise.then(
    () => 'accepted',
    (error: unknown) => (error instanceof BoardEditRefused ? error.at : String(error)),
  );

describe.runIf(existsSync(chromium.executablePath()))('a correction the server works out', () => {
  let board: WhiteboardProgram;
  beforeAll(async () => {
    board = await compileReply(
      reply(
        [line('head', 'نحسب كل جزء وحده')],
        [math('a', 'a=20c'), math('b', 'b=20c', null, { place: spot('below', 'a') })],
        [math('sum', '=40c', [part('a', { math: '20c' }), part('b', { math: '20c' })])],
      ),
    );
    expect(whiteboardBoardWidths(board)).toEqual(WIDTHS);
  }, 60_000);

  it('gives longer words the lines they need, and moves what is below by exactly that', async () => {
    const text =
      'نحسب كل جزء وحده أولا ثم نجمع الناتجين في سطر واحد ونراجع الإشارات قبل أن نكتب الجواب الأخير على السبورة';
    const next = await edited(board, { head: { text } });
    for (const width of WIDTHS) {
      expect(opOf(next, 'head', width).text.replace(/\s+/g, ' ')).toBe(text);
      const by = ['a', 'b', 'sum'].map((id) => opOf(next, id, width).y - opOf(board, id, width).y);
      expect(new Set(by).size).toBe(1);
      const lines = opOf(next, 'head', width).text.split('\n').length;
      // One more line of this size is 52 units, and that is how far the work below moves.
      expect(by[0]).toBe((lines - 1) * 52);
      const ends = (program: WhiteboardProgram) =>
        width === 1600
          ? program.boardView!.bottom!
          : program.boardLayouts!.find((layout) => layout.width === width)!.bottom!;
      expect(ends(next) - ends(board)).toBe(by[0]);
    }
    // The phone needs more lines than the wide board.
    const lines = (width: number) => opOf(next, 'head', width).text.split('\n').length;
    expect(lines(760)).toBeGreaterThan(lines(1600));
  }, 60_000);

  it('lets an equation that outgrew the phone move in its own room, at its own size', async () => {
    const latex = 'a=20c+' + Array.from({ length: 14 }, (_, i) => i + 11 + 'x').join('+');
    const next = await edited(board, { a: { latex } });
    const phone = next.boardLayouts!.find(({ width }) => width === 760)!;
    expect(phone.windows).toEqual([
      { id: 'a', version: 1, left: expect.any(Number), width: expect.any(Number) },
    ]);
    const [{ left, width }] = phone.windows!;
    expect(left).toBeGreaterThanOrEqual(0);
    expect(left + width).toBeLessThanOrEqual(760);
    expect(opOf(next, 'a', 760).size).toBe(opOf(board, 'a', 760).size);
    expect(opOf(next, 'b', 760)).toEqual(opOf(board, 'b', 760));
    // Its sources and colours still name the same part.
    expect(next.boardLinks!.links[0]!.sources[0]!.target).toMatchObject({ id: 'a', math: '20c' });
  }, 60_000);

  it('knows a wide letter from a narrow one', async () => {
    const words = await compileReply(
      reply([
        line('w', 'iiii iiii iiii iiii'),
        line('n', 'next', null, { place: spot('below', 'w') }),
      ]),
    );
    const next = await edited(words, { w: { text: 'WWWW WWWW WWWW WWWW' } });
    // As many letters as before, and yet more than one line on the phone.
    expect(opOf(next, 'w', 1600).text).toBe('WWWW WWWW WWWW WWWW');
    expect(opOf(next, 'w', 760).text.split('\n').length).toBeGreaterThan(1);
    expect(opOf(next, 'n', 760).y).toBeGreaterThan(opOf(words, 'n', 760).y);
    // One long word has no room around its own point there, and has it in the whole width.
    const long = await edited(words, { w: { text: 'W'.repeat(12) } });
    expect(opOf(long, 'w', 760)).toMatchObject({ text: 'W'.repeat(12), size: 40 });
    expect(opOf(long, 'w', 760).x).toBeLessThan(opOf(words, 'w', 760).x);
    expect(opOf(long, 'w', 1600).x).toBe(opOf(words, 'w', 1600).x);
    // One word that no line of the phone can hold is refused with its place.
    expect(await refusal(edited(words, { w: { text: 'W'.repeat(40) } }))).toMatch(
      /^WB_EDIT_ROOM_P1_S1_O1_W\d+$/,
    );
  }, 90_000);

  it('never makes writing too small to read', async () => {
    expect(await refusal(edited(board, { a: { size: 20 } }))).toBe(
      'WB_EDIT_READABLE_P1_S2_O1_W1600',
    );
    const next = await edited(board, { a: { size: 28 } });
    expect(opOf(next, 'a', 1600).size).toBe(28);
    expect(opOf(next, 'a', 760).size).toBeGreaterThanOrEqual(31);
  }, 60_000);

  it('comes to the same board however the changes are sent, and saves nothing for none', async () => {
    const [x, latex] = [opOf(board, 'b').x + 40, 'b=20c+1'];
    const whole = await edited(board, { b: { x, latex }, head: { color: 'blue' } });
    const { content } = await deriveBoardEdit([sceneOf(board)], 'scene-1', [
      change(board, 'b', { latex: 'b=20c+7' }),
      change(board, 'head', { color: 'blue' }),
      change(board, 'b', { x }),
      change(board, 'b', { latex }),
    ]);
    expect(content.program).toEqual(whole);
    const same = await deriveBoardEdit([sceneOf(board)], 'scene-1', [
      change(board, 'b', { latex: 'b=20c' }),
    ]);
    expect(same.changes).toEqual([]);
  }, 90_000);

  it('refuses a cited part that is lost, and what is no staff change at all', async () => {
    expect(await refusal(edited(board, { a: { latex: 'a=30c' } }))).toBe(
      'WB_EDIT_REFERENCE_P1_S2_O1',
    );
    for (const fields of [{ id: 'z' }, { cue: null }, { x: 'far' }, { op: 'write' }])
      expect(await refusal(edited(board, { a: fields }))).toBe('WB_EDIT_TARGET_P1_S2_O1');
    expect(await refusal(edited(board, { a: { latex: '\\frac{1' } }))).toBe(
      'WB_EDIT_EQUATION_P1_S2_O1',
    );
  }, 60_000);

  it('refuses a line over other work or off the board', async () => {
    const { x, y } = opOf(board, 'b');
    expect(await refusal(edited(board, { a: { x, y } }))).toBe('WB_EDIT_OVERLAP_P1_S2_O1_W1600');
    expect(await refusal(edited(board, { a: { x: 1580 } }))).toBe('WB_EDIT_BOUNDS_P1_S2_O1_W1600');
  }, 60_000);

  describe('at the end of a board', () => {
    const fixture = () => linkedBoardContent().program;

    it('measures how far the board now reaches, for the scene that comes after it', async () => {
      const next = await edited(fixture(), { result: { y: 1500 } });
      const { y } = opOf(next, 'result');
      expect(y).toBe(1500);
      expect(next.boardView!.bottom).toBe(1800);
      expect(next.boardView!.tops.some((top) => y >= top + 8 && y + 60 <= top + 900 - 12)).toBe(
        true,
      );
      const following = { ...fixture(), episodeId: 'after' };
      delete following.boardLinks;
      const placed = flowPlannedEpisode(contentOf(following), [contentOf(next)]);
      expect(placed.program.boardView!.tops[0]).toBeGreaterThan(1500);
    }, 60_000);

    it('opens the new view with what the moved line comes from still in sight', async () => {
      const proof = partC as unknown as WhiteboardProgram;
      const { y } = opOf(proof, 'result_c');
      const next = await edited(proof, { result_c: { y: y + 400 } });
      const tops = next.boardView!.tops.filter((top) => !proof.boardView!.tops.includes(top));
      expect(tops).toHaveLength(1);
      // The last sum is its source, and one view holds them both.
      expect(tops[0]).toBeLessThanOrEqual(opOf(next, 'expanded_c').y - 8);
      expect(tops[0]! + 900 - 12).toBeGreaterThanOrEqual(next.boardView!.bottom!);
      // Where they are too far apart, the line itself comes first.
      const far = await edited(proof, { result_c: { y: y + 1500 } });
      expect(far.boardView!.tops.at(-1)).toBeGreaterThan(y + 1000);
      expect(far.boardView!.tops.at(-1)).toBeLessThanOrEqual(y + 1500 - 8);
    }, 90_000);

    it('takes a move and a new size together on every width', async () => {
      const next = await edited(fixture(), { result: { y: 1500, size: 60 } });
      expect(opOf(next, 'result', 760)).toMatchObject({ y: 1290, size: 60 });
      expect(opOf(next, 'result')).toMatchObject({ y: 1500, size: 60 });
    }, 60_000);

    it('refuses to reach the saved work of a later scene, and names it', async () => {
      const after = fixture();
      delete after.boardLinks;
      delete after.boardLayouts;
      Object.assign(after, {
        episodeId: 'after',
        boardView: { v: 1, width: 1600, height: 900, tops: [1450], tones: [], bottom: 1560 },
        steps: [
          {
            ...after.steps[0]!,
            ops: [{ ...after.steps[0]!.ops[0]!, id: 'next', x: 600, y: 1500 }],
          },
        ],
      });
      expect(await refusal(edited(fixture(), { result: { y: 1490 } }, [after]))).toBe(
        'WB_EDIT_LATER_INK_P2_S1_O1_W1600',
      );
      await edited(fixture(), { result: { y: 1300 } }, [after]);
      // Beside that line is not free either, and neither is anything under it.
      Object.assign(after.steps[0]!.ops[0]!, { x: 1300 });
      for (const y of [1490, 1700])
        expect(await refusal(edited(fixture(), { result: { y } }, [after]))).toBe(
          'WB_EDIT_LATER_INK_P2_S1_O1_W1600',
        );
    }, 90_000);

    it('refuses it on a phone too, where the wide board still has room', async () => {
      const after = fixture();
      delete after.boardLinks;
      const [first] = after.steps;
      Object.assign(after, {
        episodeId: 'after',
        boardView: { v: 1, width: 1600, height: 900, tops: [3000], tones: [], bottom: 3160 },
        boardLayouts: [
          {
            width: 760,
            height: 920,
            tops: [1290],
            bottom: 1400,
            steps: { [first!.id]: [{ x: 40, y: 1310 }] },
          },
        ],
        steps: [{ ...first!, ops: [{ ...first!.ops[0]!, id: 'next', x: 40, y: 3100 }] }],
      });
      expect(await refusal(edited(fixture(), { result: { y: 1500 } }, [after]))).toBe(
        'WB_EDIT_LATER_INK_P2_S1_O1_W760',
      );
      await edited(fixture(), { result: { y: 1250 } }, [after]);
    }, 90_000);

    it('puts the next scene under ink that an older Save left below the stored end', async () => {
      const stale = fixture();
      Object.assign(stale.steps.at(-1)!.ops[0]!, { y: 1500 });
      expect(stale.boardView!.bottom).toBe(1400);
      const following = { ...fixture(), episodeId: 'after' };
      delete following.boardLinks;
      const top = (previous: WhiteboardProgram) =>
        flowPlannedEpisode(contentOf(following), [contentOf(previous)]).program.boardView!.tops[0]!;
      expect(top(stale)).toBeGreaterThanOrEqual(1540);
      // A board whose end is right is not moved by a guess about its letters.
      expect(top(fixture())).toBe(1400);
      // The next correction of that board stores its real end.
      const next = await edited(stale, { topic: { color: 'blue' } });
      expect(next.boardView!.bottom).toBeGreaterThan(1540);
    }, 60_000);

    it('refuses to change what a later scene cites, and accepts what leaves it alone', async () => {
      const air = fixture();
      Object.assign(air.steps[0]!.ops[0]!, { text: 'dry air' });
      const after = fixture();
      delete after.boardLayouts;
      Object.assign(after, {
        episodeId: 'after',
        boardLinks: {
          v: 1,
          links: [
            {
              id: 'next',
              version: 1,
              sources: [{ target: { id: 'topic', text: 'air' }, versions: [0] }],
            },
          ],
        },
        boardView: { v: 1, width: 1600, height: 900, tops: [2000], tones: [], bottom: 2160 },
        steps: [
          {
            ...after.steps[0]!,
            ops: [{ ...after.steps[0]!.ops[0]!, id: 'next', y: 2100, text: 'air moves' }],
          },
        ],
      });
      const put = (text: string) => refusal(edited(air, { topic: { text } }, [after]));
      expect(await put('dry gas')).toBe('WB_EDIT_LATER_REFERENCE_P2_S1_O1');
      expect(await put('new air or dry air')).toBe('WB_EDIT_LATER_REFERENCE_P2_S1_O1');
      expect(await put('very dry air')).toBe('accepted');
    }, 60_000);
  });

  describe('in a table that is wider than the board', () => {
    const wideAt = (program: WhiteboardProgram, width: number) =>
      whiteboardProgramAt(program, width).boardView!.tables?.find(({ id }) => id === 'data');
    let table: WhiteboardProgram;
    let inner: string;
    beforeAll(async () => {
      const rows = [
        ['المدينة', ...Array.from({ length: 8 }, (_, c) => 'شهر ' + (c + 1))],
        ...Array.from({ length: 3 }, (_, r) => [
          'مدينة ' + (r + 1),
          ...Array.from({ length: 8 }, (_, c) => `${r + 1}${c + 1}`),
        ]),
      ];
      table = await compileReply(
        reply(
          [line('head', 'الأمطار')],
          [{ op: 'table', id: 'data', rows, color: null, place: spot('below', 'head') }],
        ),
      );
      const wide = wideAt(table, 760)!;
      inner = wide.cells.find(({ row, column }) => row === 2 && column === 3)!.id;
    }, 90_000);

    it('keeps a corrected cell in its own column and row on every width', async () => {
      const next = await edited(table, { [inner]: { text: '99' } });
      for (const width of whiteboardBoardWidths(table)) {
        expect(opOf(next, inner, width).text).toBe('99');
        expect(wideAt(next, width)).toEqual(wideAt(table, width));
      }
      expect(await refusal(edited(table, { [inner]: { text: '9'.repeat(60) } }))).toMatch(
        /^WB_EDIT_ROOM_P1_S2_O\d+_W\d+$/,
      );
      // Out of its column: the wide board says so, and so does any other.
      const { x } = opOf(table, inner);
      expect(await refusal(edited(table, { [inner]: { x: x + 700 } }))).toMatch(/^WB_EDIT_/);
    }, 120_000);

    it('moves as one with everything that belongs to it', async () => {
      const text = 'الأمطار في كل مدينة خلال أشهر السنة كما سجلتها محطات الرصد في المنطقة';
      const next = await edited(table, { head: { text: [text, text, text].join(' ') } });
      for (const width of whiteboardBoardWidths(table)) {
        const by = opOf(next, 'data', width).y - opOf(table, 'data', width).y;
        expect(by).toBeGreaterThan(0);
        expect(opOf(next, inner, width).y - opOf(table, inner, width).y).toBeCloseTo(by, 6);
        const [now, before] = [wideAt(next, width), wideAt(table, width)];
        expect(now?.columns.map(({ top }) => top)).toEqual(
          before?.columns.map(({ top }) => top + by),
        );
      }
    }, 90_000);

    it('has no frame or line that moves alone', async () => {
      const [ruled] = wideAt(table, 760)!.lines;
      expect(await refusal(edited(table, { data: { x: opOf(table, 'data').x + 5 } }))).toMatch(
        /^WB_EDIT_(TARGET|OVERLAP)_P1_S2/,
      );
      const { x1 } = opOf(table, ruled!) as unknown as { x1: number };
      expect(await refusal(edited(table, { [ruled!]: { x1: x1 + 5 } }))).toMatch(
        /^WB_EDIT_TARGET_P1_S2/,
      );
      expect(await refusal(edited(table, { data: { color: 'blue' } }))).toBe('accepted');
    }, 90_000);
  });

  it('asks the drawn page whether the teacher’s own line still has its way', async () => {
    const equation = (id: string, latex: string, x: number, y: number) =>
      ({
        op: 'equation',
        id,
        latex,
        x,
        y,
        size: 40,
        anchor: 'start',
        cue: { sentenceId: 's1', text: 'هنا' },
      }) as unknown as WhiteboardOp;
    const drawn = {
      episodeId: 'drawn',
      title: 'سهم',
      lang: 'ar',
      penGestures: true,
      guidedBoard: true,
      boardLinks: { v: 1, links: [] },
      boardView: { v: 1, width: 1600, height: 900, tones: [], tops: [0], bottom: 700 },
      steps: [
        {
          id: 'only',
          title: 'سهم',
          say: 'هنا هنا',
          sentences: ['s1', 's2'].map((id) => ({ id, text: 'هنا' })),
          ops: [
            equation('a', 'x=2', 400, 200),
            equation('b', 'x=5', 400, 300),
            equation('left', '77', 352, 200),
            equation('right', '77', 504, 300),
            equation('between', '77', 428, 600),
            {
              op: 'mark',
              id: 'both',
              style: 'brace',
              targets: [{ id: 'a' }, { id: 'b' }],
              persistence: 'persistent',
              cue: { sentenceId: 's2', text: 'هنا' },
            },
          ],
        },
      ],
    } as unknown as WhiteboardProgram;
    await edited(drawn, { between: { y: 640 } });
    // Nothing touches here, but the brace has no free way any more.
    expect(await refusal(edited(drawn, { between: { y: 252 } }))).toMatch(/^WB_EDIT_CHECK_P1_S1_O/);
  }, 90_000);
});
