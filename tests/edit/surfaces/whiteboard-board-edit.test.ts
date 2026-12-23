// A staff correction on a measured board: every width follows it, and no stored origin drifts.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  isWhiteboardEpisodeContent,
  whiteboardBoardWidths,
  whiteboardProgramAt,
  type WhiteboardEpisodeContent,
  type WhiteboardOp,
  type WhiteboardProgram,
} from '@openmaic/dsl';
import {
  applyWhiteboardProperties,
  type WhiteboardEditScene,
} from '@/components/edit/surfaces/whiteboard/whiteboard-edit-properties';
import { measuredBoardChanges } from '@/lib/edit/whiteboard-episode-properties';
import { checkWhiteboardEpisode } from '@/lib/server/teaching-package/whiteboard-episode/checker';
import {
  carryBoardEdit,
  laterReferenceLost,
  swapBoardPlaces,
} from '@/lib/whiteboard/whiteboard-board-edit';
import {
  compileReply,
  line,
  math,
  more,
  part,
  reply,
} from '../../fixtures/whiteboard-episode/linked-reply';

vi.mock(
  '@/lib/server/teaching-package/whiteboard-episode/measured-layout',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('@/lib/server/teaching-package/whiteboard-episode/measured-layout')
    >()),
    measureBoardInk: async (entries: { op: unknown }[]) =>
      (await import('../../fixtures/whiteboard-episode/linked-reply')).plainMetrics(entries),
  }),
);

type Row = Record<string, unknown>;
let board: WhiteboardProgram;
beforeAll(async () => {
  board = await compileReply(
    reply(
      [line('head', 'نحسب كل جزء وحده ثم نجمع الناتجين في سطر واحد')],
      [math('a', 'a=20c'), math('b', 'b=20c')],
      [
        math('sum', '=25'),
        more('sum', '+20c', [part('a', { math: '20c' })]),
        more('sum', '+24', [part('b', { math: '20c' })]),
      ],
    ),
  );
});
const find = (program: WhiteboardProgram, id: string, width = 1600) =>
  whiteboardProgramAt(program, width)
    .steps.flatMap(({ ops }) => ops)
    .find((op) => 'id' in op && op.id === id) as unknown as Row;
function edit(id: string, changes: Row, nth = 0) {
  let place: [string, number] | undefined;
  let left = nth;
  for (const step of board.steps)
    for (const [i, op] of step.ops.entries())
      if (('id' in op ? op.id : 'target' in op ? op.target : '') === id && !place && !left--)
        place = [step.id, i];
  const [stepId, opIndex] = place!;
  const after = {
    ...board,
    steps: board.steps.map((step) => ({
      ...step,
      ops: step.ops.map((op, i) =>
        step.id === stepId && i === opIndex ? { ...op, ...changes } : op,
      ),
    })),
  } as WhiteboardProgram;
  return carryBoardEdit(board, after, stepId, opIndex);
}
const verdict = (program: WhiteboardProgram) => {
  const { verdict: result, findings } = checkWhiteboardEpisode({
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: {
      ...program,
      steps: program.steps.map((step) => ({
        ...step,
        say: step.sentences.map(({ text }) => text).join(' '),
      })),
    },
  } as never);
  return [result, result === 'pass' ? [] : findings];
};

/** The board as it is after a save and a new load. */
const saved = (program: WhiteboardProgram): WhiteboardEpisodeContent =>
  JSON.parse(
    JSON.stringify({
      type: 'whiteboard-episode',
      formatVersion: 1,
      program: {
        ...program,
        steps: program.steps.map((step) => ({
          ...step,
          say: step.sentences.map(({ text }) => text).join(' '),
        })),
      },
    }),
  );

describe('a correction on a measured board', () => {
  it('moves the same line on every width, and nothing else', () => {
    const before = find(board, 'a').x as number;
    const moved = edit('a', { x: before + 160 })!;
    expect(find(moved, 'a').x).toBe(before + 160);
    for (const { width } of board.boardLayouts!) {
      expect(find(moved, 'a', width).x).toBe(
        (find(board, 'a', width).x as number) + Math.round((160 * width) / 1600),
      );
      expect(find(moved, 'b', width)).toEqual(find(board, 'b', width));
    }
    expect(verdict(moved)).toEqual(['pass', []]);
  });

  it('keeps a colour change out of the placements', () => {
    expect(edit('head', { color: 'blue' })!.boardLayouts).toBe(board.boardLayouts);
  });

  it('shows corrected words on every width, whatever their line breaks were', () => {
    const text = 'نحسب كل جزء وحده ثم نجمع الناتجين في سطر';
    const corrected = edit('head', { text })!;
    for (const width of [1600, 1100, 760])
      expect((find(corrected, 'head', width).text as string).replace(/\s+/g, ' ')).toBe(text);
    // The words fit where they were measured, so nothing after them moves or shrinks.
    for (const width of [1600, 1100, 760])
      expect(find(corrected, 'a', width)).toEqual(find(board, 'a', width));
    expect(verdict(corrected)).toEqual(['pass', []]);
  });

  it('never gives up a width for a correction, however long its words are', () => {
    const text = Array.from({ length: 60 }, () => 'كلمة طويلة').join(' ');
    const corrected = edit('head', { text })!;
    expect(whiteboardBoardWidths(corrected)).toEqual([1600, 1100, 760]);
    for (const width of [1600, 1100, 760])
      expect((find(corrected, 'head', width).text as string).replace(/\s+/g, ' ')).toBe(text);
  });

  it('comes to the same draft as its result, however many corrections led there', () => {
    const scene = {
      id: 'scene',
      stageId: 'stage',
      type: 'whiteboard-episode',
      order: 1,
      title: '',
      content: saved(board),
    } as unknown as WhiteboardEditScene;
    const at = (id: string) => {
      for (const step of board.steps)
        for (const [opIndex, op] of step.ops.entries())
          if ('id' in op && op.id === id) return { stepId: step.id, objectId: id, opIndex };
      throw new Error('no ' + id);
    };
    const run = (...changes: [string, Row][]) =>
      changes.reduce((content, [id, fields]) => {
        const result = applyWhiteboardProperties(scene, content, at(id), fields as never);
        if (!result.ok) throw new Error(result.reason);
        return result.content;
      }, scene.content);
    const x = find(board, 'a').x as number;
    // A third of a unit is lost each time a rounded place is moved again. It must not add up.
    const steps = Array.from({ length: 9 }, (_, i): [string, Row] => ['a', { x: x + i + 1 }]);
    const words = { text: 'نحسب كل جزء وحده' };
    expect(run(...steps, ['head', words])).toEqual(run(['head', words], ['a', { x: x + 9 }]));
    expect(measuredBoardChanges(scene.content, run(...steps))).toEqual([
      { stepId: at('a').stepId, opIndex: at('a').opIndex, fields: { x: x + 9 } },
    ]);
    const back = run(...steps, ['a', { x }]);
    expect(back).toEqual(scene.content);
    expect(measuredBoardChanges(scene.content, back)).toEqual([]);
  });

  it('keeps each origin on its own part when the line before it changes', () => {
    const spans = (program: WhiteboardProgram) =>
      program.boardLinks!.links.map(({ version, span, sources }) => [
        version,
        span,
        sources[0]!.target.id,
      ]);
    expect(spans(board)).toEqual([
      [2, { start: 3, end: 7 }, 'a'],
      [3, { start: 7, end: 10 }, 'b'],
    ]);
    // The first extension of the line, `=25+20c`: only its own appended part can change here.
    expect(spans(edit('sum', { latex: '=25+30c' }, 1)!)[0]![1]).toEqual({ start: 3, end: 7 });
    expect(spans(edit('sum', { latex: '=25+20cd' }, 1)!)[0]![1]).toEqual({ start: 3, end: 8 });
    // Other words before it would no longer follow the line it was added to.
    expect(edit('sum', { latex: '=125+20c' }, 1)).toBeNull();
    expect(edit('sum', { latex: '=9' }, 1)).toBeNull();
  });

  it('keeps a cited part with the exact work its author named, or refuses', () => {
    const cited = (program: WhiteboardProgram | null) =>
      program?.boardLinks!.links[0]!.sources[0]!.target;
    expect(cited(board)).toEqual({ id: 'a', math: '20c', occurrence: 1 });
    // The cited term is gone.
    expect(edit('a', { latex: 'a=30c' })).toBeNull();
    // An equal term is added ahead of it. The old one is now the second, and it is saved so.
    const ahead = edit('a', { latex: '20c+a=20c' })!;
    expect(cited(ahead)).toEqual({ id: 'a', math: '20c', occurrence: 2 });
    expect(isWhiteboardEpisodeContent(saved(ahead))).toBe(true);
    // Here nobody can say which of the two equal terms is the old one.
    expect(edit('a', { latex: 'a=20c+20c' })).toBeNull();
    // A saved origin that names no part of its source is not a valid board.
    const lost = saved(ahead);
    lost.program.boardLinks!.links[0]!.sources[0]!.target.occurrence = 3;
    expect(isWhiteboardEpisodeContent(lost)).toBe(false);
  });
});

describe('a new order on a measured board', () => {
  it('leaves each line in its own place on every width', () => {
    const [step] = board.steps.filter(({ ops }) => ops.length === 2);
    const swapped = swapBoardPlaces(
      {
        ...board,
        steps: board.steps.map((item) =>
          item === step ? { ...item, ops: [...item.ops].reverse() } : item,
        ),
      },
      step!.id,
      0,
      1,
    );
    for (const width of [1600, 1100, 760])
      for (const id of ['a', 'b']) expect(find(swapped, id, width)).toEqual(find(board, id, width));
    // An older board has nothing to exchange.
    const { boardLayouts: _none, ...older } = board;
    expect(swapBoardPlaces(older as WhiteboardProgram, step!.id, 0, 1)).toBe(older);
  });
});

describe('a line that a later episode names', () => {
  const step = (...ops: unknown[]) => ({
    steps: [{ id: 's', title: '', say: '', sentences: [], ops: ops as WhiteboardOp[] }],
  });
  const write = (id: string, text: string) => ({ op: 'write', id, text, x: 0, y: 0 });
  const equation = (id: string, latex: string) => ({ op: 'equation', id, latex, x: 0, y: 0 });
  const lost = (now: unknown, ...later: Parameters<typeof laterReferenceLost>[2]) =>
    laterReferenceLost(step(write('air', 'dry air')), step(now), later);
  const place = { episode: 0, stepId: 's', opIndex: 0 };
  const air = { id: 'air', text: 'air' };

  it('is asked for in links, marks and pointers alike', () => {
    const linked = (versions: number[]) => ({
      ...step(write('next', 'moves')),
      boardLinks: {
        v: 1 as const,
        links: [{ id: 'next', version: 1, sources: [{ target: air, versions }] }],
      },
    });
    const names = {
      link: linked([0]),
      mark: step({ op: 'mark', id: 'm', style: 'circle', target: air, persistence: 'temporary' }),
      brace: step({
        op: 'mark',
        id: 'm',
        style: 'brace',
        targets: [{ id: 'other' }, air],
        persistence: 'temporary',
      }),
      pointer: step({ op: 'laser', target: 'air', part: air }),
    };
    for (const [name, episode] of Object.entries(names)) {
      for (const text of ['dry gas', 'new air or dry air'])
        expect([name, lost(write('air', text), episode)]).toEqual([name, place]);
      expect([name, lost(write('air', 'very dry air'), episode)]).toEqual([name, null]);
    }
    // The second episode after it is asked too, and a whole object is still the same object.
    expect(lost(write('air', 'dry gas'), step(), names.link)).toEqual({ ...place, episode: 1 });
    expect(
      lost(write('air', 'dry gas'), step({ op: 'laser', target: 'air', part: { id: 'air' } })),
    ).toBeNull();
  });

  it('is free again once it is erased or written anew', () => {
    const mark = { op: 'mark', id: 'm', style: 'circle', target: air, persistence: 'temporary' };
    for (const clear of [
      { op: 'erase', ids: ['air'] },
      { op: 'erase', all: true },
    ])
      expect(lost(write('air', 'dry gas'), step(clear, write('air', 'warm air'), mark))).toBeNull();
  });

  it('cannot change under a longer line that writes it again', () => {
    const [old, now] = [step(equation('e', 'x=2')), step(equation('e', 'x=3'))];
    const longer = (latex: string) =>
      step({ op: 'transform', kind: 'representation', target: 'e', latex });
    expect(laterReferenceLost(old, now, [longer('x=2+4')])).toEqual(place);
    expect(laterReferenceLost(old, now, [longer('y=7')])).toBeNull();
  });
});
