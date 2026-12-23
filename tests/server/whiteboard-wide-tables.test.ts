// A table that is wider than its board: first wrapped, then in parts, then moving in a room of
// its own. It is never made smaller than readable, and never says what is still to come.
import { describe, expect, it, vi } from 'vitest';
import {
  whiteboardBoardViewError,
  whiteboardBoardWidths,
  whiteboardProgramAt,
  type WhiteboardProgram,
} from '@openmaic/dsl';
import { leastSize } from '@/lib/server/teaching-package/whiteboard-episode/board-view';
import { checkWhiteboardEpisode } from '@/lib/server/teaching-package/whiteboard-episode/checker';
import { visibleBoardProgram } from '@/lib/server/teaching-package/whiteboard-episode/learner-projection';
import {
  shareWidth,
  tableShape,
  type CellWay,
} from '@/lib/server/teaching-package/whiteboard-episode/wide-tables';
import { movesSideways } from '@/components/whiteboard/use-board-trace';
import {
  parseWhiteboardHostMessage,
  whiteboardHostMessage,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import {
  compileReply,
  line,
  part,
  reply,
  spot,
  underline,
} from '../fixtures/whiteboard-episode/linked-reply';

vi.mock(
  '@/lib/server/teaching-package/whiteboard-episode/measured-layout',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('@/lib/server/teaching-package/whiteboard-episode/measured-layout')
    >()),
    measureBoardInk: async (entries: { op: unknown }[]) =>
      (await import('../fixtures/whiteboard-episode/linked-reply')).plainMetrics(entries),
  }),
);

const table = (rows: string[][], rest = {}) => ({
  op: 'table',
  id: 'data',
  rows,
  color: null,
  place: spot(),
  ...rest,
});
const cell = (row: number, column: number, text: string, from: unknown = null) => ({
  op: 'cell',
  target: 'data',
  row,
  column,
  text,
  from,
});
/** Rows with a name each, and columns with a name each. */
const grid = (rows: number, columns: number, value = (r: number, c: number) => `${r}${c}`) => [
  ['المدينة', ...Array.from({ length: columns }, (_, c) => 'شهر ' + (c + 1))],
  ...Array.from({ length: rows }, (_, r) => [
    'مدينة ' + (r + 1),
    ...Array.from({ length: columns }, (_, c) => value(r + 1, c + 1)),
  ]),
];
const PASSAGE = 'أمطار غزيرة طوال فصل الصيف على الجبال';

type Placed = ReturnType<typeof at>;
/** One width of the board as a player shows it. */
function at(program: WhiteboardProgram, width: number) {
  const shown = whiteboardProgramAt(program, width);
  const ops = shown.steps.flatMap((step) => step.ops) as unknown as Record<
    string,
    number | string
  >[];
  const wide = shown.boardView!.tables?.find(({ id }) => id === 'data');
  return { ops, wide, find: (id: string) => ops.find((op) => op.id === id)! };
}
/** The words of the table, by row and column, whatever their line breaks are. */
const words = ({ ops, wide }: Placed) =>
  Object.fromEntries(
    wide!.cells.map(({ id, row, column }) => [
      row + ':' + column,
      String(ops.find((op) => op.id === id)!.text).replace(/\s+/gu, ' '),
    ]),
  );
const wordsOf = (rows: string[][]) =>
  Object.fromEntries(
    rows.flatMap((row, r) => row.flatMap((text, c) => (text ? [[r + ':' + c, text]] : []))),
  );
/** Compiled as a lesson is stored: each step also has its whole speech. */
const compile = async (...steps: unknown[][]): Promise<WhiteboardProgram> => {
  const program = await compileReply(reply(...steps));
  const say = ({ sentences }: { sentences: { text: string }[] }) =>
    sentences.map(({ text }) => text).join(' ');
  return { ...program, steps: program.steps.map((step) => ({ ...step, say: say(step) })) };
};
const errors = (program: WhiteboardProgram, width: number) =>
  checkWhiteboardEpisode({
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: { ...whiteboardProgramAt(program, width), boardLayouts: undefined },
  } as never).findings.filter(({ severity }) => severity === 'error');

describe('how wide columns become', () => {
  it('gives each what it needs, and takes only from the widest', () => {
    expect(shareWidth([100, 100], [50, 50], 300)).toEqual([100, 100]);
    const [name, long] = shareWidth([100, 600], [60, 150], 400)!;
    expect(name).toBeCloseTo(100, 3);
    expect(long).toBeCloseTo(300, 3);
    expect(shareWidth([100, 600], [150, 300], 400)).toBeUndefined();
  });

  /** Words of ten units for each letter, broken between words. */
  const ways =
    (rows: string[][]) =>
    (r: number, c: number): CellWay[] => {
      const all = rows[r]![c]!.split(' ');
      return [all.length, 3, 2, 1].map((perLine) => {
        const lines = Array.from({ length: Math.ceil(all.length / perLine) }, (_, i) =>
          all.slice(i * perLine, (i + 1) * perLine).join(' '),
        );
        const width = Math.max(...lines.map((text) => text.length)) * 10;
        return { text: lines.join('\n'), width, lines: lines.length };
      });
    };
  const shape = (rows: string[][], available: number, viewHeight = 900) =>
    tableShape({ rows, sizes: [32, 31], available, viewHeight, ways: ways(rows) })!;

  it('wraps first, splits next and moves last', () => {
    const wrapped = shape(
      [
        ['اسم', 'وصف'],
        ['أ', 'كلمة '.repeat(12).trim()],
      ],
      400,
    );
    expect([wrapped.blocks, wrapped.room]).toEqual([undefined, undefined]);
    expect(wrapped.width).toBeLessThanOrEqual(400.5);
    expect(wrapped.looks.get('1:1')!.text).toContain('\n');

    const parts = shape(grid(3, 8), 500);
    expect(parts.blocks!.map(([first]) => first)).toEqual(parts.blocks!.map(() => 0));
    expect(parts.blocks!.flatMap((block) => block.slice(1))).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(parts.height).toBeLessThan(900);

    // Too many rows for all parts to be seen at once: it stays one table.
    const moving = shape(grid(14, 8), 500);
    expect([moving.blocks, moving.room]).toEqual([undefined, 500]);
  });

  it.each([
    ['a row has no name', (rows: string[][]) => (rows[2]![0] = '')],
    ['two rows have one name', (rows: string[][]) => (rows[2]![0] = rows[1]![0]!)],
    ['two columns have one name', (rows: string[][]) => (rows[0]![2] = rows[0]![1]!)],
    ['a cell is still blank', (rows: string[][]) => (rows[2]![5] = '')],
  ])('never splits a table when %s', (_, change) => {
    const rows = grid(3, 8);
    change(rows);
    expect(shape(rows, 500).blocks).toBeUndefined();
    expect(shape(rows, 500).room).toBe(500);
  });

  it('tries the readable size before abandoning a fixed first column', () => {
    const rows = [
      ['P', 'Q'],
      ['ABCDEFGHIJK', 'ABCDEFGHIJKL'],
    ];
    const result = tableShape({
      rows,
      sizes: [40, 31],
      available: 704,
      viewHeight: 920,
      ways: (r, c, size) => {
        const text = rows[r]![c]!;
        return [{ text, width: text.length * size, lines: 1 }];
      },
    });
    expect(result).toMatchObject({ size: 31, room: 704, columns: [365, 396] });
    expect(result?.scrollFirst).toBeUndefined();
  });

  it('moves even the first column when its row names alone take the board', () => {
    const rows = [
      ['ا'.repeat(40), 'ب'],
      ['ج'.repeat(40), 'د'],
    ];
    expect(
      tableShape({ rows, sizes: [32], available: 300, viewHeight: 900, ways: ways(rows) }),
    ).toMatchObject({ room: 300, scrollFirst: true, size: 32 });
  });
});

describe('a wide table on a planned board', () => {
  it('leaves a table that fits every board as it is', async () => {
    const program = await compile([table(grid(2, 2))]);
    expect(program.steps[0]!.ops.map(({ op }) => op)).toEqual(['table']);
    expect(whiteboardBoardWidths(program)).toEqual([1600, 1100, 760]);
  });

  it.each([
    ['many columns', grid(3, 9)],
    ['many columns and rows', grid(12, 9)],
    ['long words in a few columns', grid(3, 3, () => PASSAGE)],
    ['twelve columns of one row', [Array.from({ length: 12 }, (_, i) => 'عمود ' + i)]],
    [
      'Latin letters',
      [
        ['City', 'January', 'February', 'March', 'April', 'May', 'June'],
        ['Abha', '1', '2', '3', '4', '5', '6'],
      ],
    ],
  ])('keeps every word at a readable size on every width: %s', async (_, rows) => {
    const program = await compile(
      [line('head', 'نقرأ الجدول')],
      [table(rows)],
      [line('after', 'ثم نكمل', null, { place: spot('below', 'data') })],
    );
    expect(whiteboardBoardViewError(program)).toBeNull();
    expect(whiteboardBoardWidths(program)).toEqual([1600, 1100, 760]);
    for (const width of [1600, 1100, 760]) {
      const shown = at(program, width);
      const { ops, wide, find } = shown;
      if (!wide) throw new Error('The table disappeared at width ' + width);
      for (const op of ops)
        if (typeof op.size === 'number') expect(op.size).toBeGreaterThanOrEqual(leastSize(width));
      expect(errors(program, width)).toEqual([]);
      const frame = find('data') as Record<string, number>;
      // The rest of the board stands clear below it.
      const { top } = wide!.columns.at(-1)!;
      expect(find('after').y as number).toBeGreaterThan(top + frame.h! - 1);
      if (!wide!.room) expect(frame.x! >= 0 && frame.x! + frame.w! <= width).toBe(true);
      expect(words(shown)).toEqual(wordsOf(rows));
      for (const { id, row, column } of wide!.cells) {
        const place = wide!.columns[column]!;
        const { x, y, size, text } = find(id) as {
          x: number;
          y: number;
          size: number;
          text: string;
        };
        // In the middle of its own column, inside its own row.
        expect(x).toBeCloseTo(place.left + place.width / 2, 3);
        expect(y).toBeGreaterThanOrEqual(place.top + row * wide.rowHeight - 1);
        expect(y + text.split('\n').length * size * 1.3).toBeLessThanOrEqual(
          place.top + (row + 1) * wide.rowHeight + 1,
        );
      }
      const right = (item: { left: number; width: number }) => item.left + item.width;
      if (wide.room) {
        // The names of the rows are at the reading side of the room, and show from the start.
        const [first] = wide.columns;
        expect(wide.room.left >= 0 && right(wide.room) <= width).toBe(true);
        if (wide.room.side === 'right') expect(right(first!)).toBeCloseTo(right(wide.room), 3);
        else expect(first!.left).toBeCloseTo(wide.room.left, 3);
        for (const column of wide.columns) expect(column.width).toBeLessThan(wide.room.width);
      } else
        for (const column of wide.columns)
          expect(column.left >= 0 && right(column) <= width).toBe(true);
    }
  });

  it('names its rows again in every part', async () => {
    const program = await compile([table(grid(3, 9))]);
    const { wide, find } = at(program, 760);
    const tops = [...new Set(wide!.columns.map(({ top }) => top))];
    expect(tops.length).toBeGreaterThan(1);
    expect(wide!.room).toBeUndefined();
    const names = wide!.cells.filter(({ column }) => !column).map(({ id }) => id);
    expect(names).toHaveLength(4);
    for (const top of tops.slice(1))
      for (const id of ['data', ...names])
        expect(wide!.repeats).toContainEqual({ id, dx: 0, dy: top - tops[0]! });
    // Every part is as wide as the first, so the same frame fits all of them.
    const frame = find('data') as Record<string, number>;
    for (const { left, width } of wide!.columns)
      expect(left >= frame.x! - 1 && left + width <= frame.x! + frame.w! + 1).toBe(true);
  });

  it.each(['data_cell_0_0', 'data_grid_0'])('keeps hidden %s out of public IDs', async (id) => {
    const gridOp = () =>
      table([
        ['Day', ''],
        ['Mon', '2'],
      ]);
    const plain = await compile(
      [gridOp()],
      [line('ordinary', 'hidden')],
      [line('end', 'last', [part('ordinary')])],
    );
    const clash = await compile(
      [gridOp()],
      [line(id, 'hidden')],
      [line('end', 'last', [part(id)])],
    );
    const visible = (p: WhiteboardProgram) =>
      visibleBoardProgram(p as never, p.steps.slice(0, 1) as never);
    expect(visible(clash)).toEqual(visible(plain));
    expect(JSON.stringify(visible(clash))).toBe(JSON.stringify(visible(plain)));
    const later = clash.steps[1]!.ops[0] as { id: string };
    expect(later.id).not.toBe(id);
    expect(clash.boardLinks!.links.find((link) => link.id === 'end')!.sources[0]!.target.id).toBe(
      later.id,
    );
    for (const width of [760, 1100, 1600]) {
      expect(at(clash, width).find(id)).toBeDefined();
      expect(at(clash, width).find(later.id).text).toBe('hidden');
    }
  });

  it('has the same ink on every width, so every cue and link fits all of them', async () => {
    const rows = grid(3, 9);
    const program = await compile(
      [table(rows)],
      [
        line('low', 'أقل قيمة', [part('data', { row: 1, column: 7 })]),
        underline('m', part('data', { row: 2, column: 8, text: '28' })),
      ],
    );
    const ids = (width: number) => at(program, width).ops.map((op) => op.op + ':' + (op.id ?? ''));
    expect(ids(760)).toEqual(ids(1600));
    expect(ids(1100)).toEqual(ids(1600));
    const source = program.boardLinks!.links.find(({ id }) => id === 'low')!.sources[0]!;
    const { cells } = at(program, 760).wide!;
    expect(source.target.members).toEqual([
      cells.find(({ row, column }) => row === 1 && column === 7)!.id,
    ]);
    expect(
      parseWhiteboardHostMessage(
        whiteboardHostMessage('load', {
          episodes: [{ episodeId: 'e', program: whiteboardProgramAt(program, 760) } as never],
        }),
      )?.kind,
    ).toBe('load');
  });

  it('keeps every width when a mark names whole cells of a table with other proportions', async () => {
    const rows = [
      ['الجسم', 'ث1', 'ث2', 'ث3'],
      ['كرة تتدحرج على الأرض', '10', '8', ''],
      ['عربة', '5', '5', ''],
    ];
    const program = await compile(
      [table(rows)],
      [cell(1, 3, '6')],
      [
        underline('one', part('data', { row: 1, column: 2 })),
        underline('row', part('data', { row: 2 })),
        underline('names', part('data', { column: 0 })),
      ],
    );
    expect(whiteboardBoardWidths(program)).toEqual([1600, 1100, 760]);
    // Each board says where its own columns stand.
    const share = (width: number) => {
      const { wide, find } = at(program, width);
      return wide!.columns[0]!.width / (find('data').w as number);
    };
    expect(share(760)).not.toBeCloseTo(share(1600), 2);
  });

  it('says nothing of a cell that is still to come, on any width', async () => {
    const rows = grid(4, 7);
    const later: [number, number][] = [
      [1, 6],
      [3, 2],
      [4, 7],
    ];
    for (const [r, c] of later) rows[r]![c] = '';
    const fill = (text: string) => later.map(([r, c]) => [cell(r, c, text)]);
    const programs = await Promise.all([
      compile([table(rows)]),
      compile([table(rows)], ...fill('9')),
      compile([table(rows)], ...fill('ثلاثة وعشرون يوما')),
      compile([table(rows)], ...fill('9'), [line('end', PASSAGE)]),
    ]);
    const first = (program: WhiteboardProgram) => ({
      ...visibleBoardProgram(program as never, program.steps.slice(0, 1) as never),
      title: '',
    });
    for (const program of programs.slice(1)) {
      expect(first(program)).toEqual(first(programs[0]!));
      expect(whiteboardBoardWidths(program)).toEqual([1600, 1100, 760]);
    }
    // The cell is named only with its own step.
    const sent = visibleBoardProgram(
      programs[1] as never,
      programs[1]!.steps.slice(0, 2) as never,
    ) as unknown as WhiteboardProgram;
    const named = (program: WhiteboardProgram) =>
      at(program, 760).wide!.cells.filter(({ row, column }) =>
        later.some(([r, c]) => r === row && c === column),
      );
    expect(named(first(programs[1]!) as never)).toEqual([]);
    expect(named(sent)).toHaveLength(1);
  });

  it('is refused by the server whenever a player would refuse it', async () => {
    const program = await compile([table(grid(3, 9, () => PASSAGE))]);
    type Wide = NonNullable<ReturnType<typeof at>['wide']>;
    const accepted = (change: (item: Wide) => void) => {
      const other = structuredClone(program);
      change(other.boardLayouts!.find(({ width }) => width === 760)!.tables![0]!);
      const load = whiteboardHostMessage('load', {
        episodes: [{ episodeId: 'e', program: other }],
      } as never);
      return [whiteboardBoardViewError(other) === null, parseWhiteboardHostMessage(load) !== null];
    };
    expect(accepted(() => {})).toEqual([true, true]);
    expect(
      accepted((item) => {
        item.room!.scrollFirst = true;
      }),
    ).toEqual([true, true]);
    const changes: Record<string, (item: Wide) => void> = {
      'a false scroll flag': (item) => Object.assign(item.room!, { scrollFirst: false }),
      'a scrolling room of zero width': (item) =>
        Object.assign(item.room!, { scrollFirst: true, width: 0 }),
      'a room with no space beside the first column': (item) =>
        (item.room = { ...item.room!, width: item.columns[0]!.width }),
      'a room outside the board': (item) => (item.room = { ...item.room!, left: 700 }),
      'a row that no table has': (item) => (item.cells[0]!.row = 64),
      'more columns than a table has': (item) =>
        (item.columns = Array.from({ length: 33 }, () => item.columns[0]!)),
      'one line twice': (item) => item.lines.push(item.lines[0]!),
      'one cell twice': (item) => item.cells.push(item.cells[0]!),
      'a height of nothing': (item) => (item.rowHeight = 0),
      'a repeat of other ink': (item) => (item.repeats = [{ id: 'other', dx: 0, dy: 1 }]),
      'an unknown field': (item) => ((item as unknown as Record<string, unknown>).more = 1),
    };
    for (const [name, change] of Object.entries(changes))
      expect([name, ...accepted(change)]).toEqual([name, false, false]);
  });

  it('offers the sideways drag only on a width where a table has a room', async () => {
    const program = await compile([table(grid(3, 9, () => PASSAGE))]);
    const placed = { program: whiteboardProgramAt(program, 760) };
    const drags = (episode: unknown, ...predecessors: unknown[]) =>
      Boolean(movesSideways({ episode, predecessors } as never));
    expect(placed.program.boardView!.tables![0]!.room).toBeDefined();
    expect(drags(placed)).toBe(true);
    // A small table that is filled later is drawn as a grid too, and has no room to move in.
    const open = grid(2, 2);
    open[2]![2] = '';
    const small = { program: await compile([table(open)], [cell(2, 2, '7')]) };
    expect(small.program.boardView!.tables).toHaveLength(1);
    expect(drags(small)).toBe(false);
    // The table of an earlier scene is still on the board.
    expect(drags(small, placed)).toBe(true);
  });

  it('lets the next scene go on below a table that moves in its room', async () => {
    const rows = grid(3, 7);
    rows[2]![5] = '';
    const program = await compile([table(rows)]);
    const board = (width: number) =>
      whiteboardProgramAt(program, width)
        .steps.flatMap(({ ops }) => ops)
        .map((drawing) => ({ id: (drawing as { id: string }).id, kind: drawing.op, drawing }));
    const next = await compileReply(
      reply([line('go', 'نقارن آخر شهرين', null, { place: spot('below', 'data') })]),
      { predecessorBoard: board(1600) as never, predecessorBoardAt: board as never },
    );
    expect(whiteboardBoardWidths(next)).toEqual([1600, 1100, 760]);
    const { wide } = at(program, 760);
    expect(wide!.room).toBeDefined();
    const { x, y } = at(next, 760).find('go') as { x: number; y: number };
    expect(y).toBeGreaterThan(wide!.columns[0]!.top + 4 * wide!.rowHeight);
    expect(x > 100 && x < 660).toBe(true);
  });

  it('moves with the rest of the board under an earlier scene', async () => {
    const { flowPlannedEpisode } =
      await import('@/lib/server/teaching-package/whiteboard-episode/checker');
    const content = (program: WhiteboardProgram, episodeId: string) =>
      ({
        type: 'whiteboard-episode',
        formatVersion: 1,
        program: { ...program, episodeId },
      }) as never;
    const [above, below] = [await compile([line('a', 'أول')]), await compile([table(grid(3, 9))])];
    const moved = (
      flowPlannedEpisode(content(below, 'two'), [content(above, 'one')]) as unknown as {
        program: WhiteboardProgram;
      }
    ).program;
    for (const width of [1600, 760]) {
      const [was, now] = [at(below, width), at(moved, width)];
      const by = (now.find('data').y as number) - (was.find('data').y as number);
      expect(by).toBeGreaterThan(0);
      if (!was.wide) continue;
      expect(now.wide!.columns).toEqual(was.wide.columns.map((c) => ({ ...c, top: c.top + by })));
    }
  });
});
