// The measured planner of the linked board: which arrangement it chooses, what every board
// width keeps, where the branch colours go, and how it says that a width has no plan.
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  whiteboardBoardWidths,
  whiteboardProgramAt,
  type WhiteboardOp,
  type WhiteboardProgram,
} from '@openmaic/dsl';
import type { BoardPlanReport } from '@/lib/server/teaching-package/whiteboard-episode/board-view';
import { BOARD_PLAN_REASONS } from '@/lib/server/teaching-package/whiteboard-episode/layout-engine';
import { visibleBoardProgram } from '@/lib/server/teaching-package/whiteboard-episode/learner-projection';
import {
  compileReply,
  line,
  math,
  more,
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

interface Ink {
  id: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
}
/** The final box of every line under the plain metrics, in paint order. */
function ink(program: WhiteboardProgram): Ink[] {
  const boxes = new Map<string, Ink>();
  for (const op of program.steps.flatMap(({ ops }) => ops) as WhiteboardOp[]) {
    if (op.op === 'transform' && 'latex' in op && boxes.has(op.target)) {
      const box = boxes.get(op.target)!;
      const size = (box.bottom - box.top) / 1.3;
      box.right = box.left + Array.from(op.latex!).length * size * 0.5;
    }
    if (op.op !== 'write' && op.op !== 'equation') continue;
    const size = op.size ?? 40;
    const lines = op.op === 'write' ? op.text.split('\n') : [op.latex];
    const width = Math.max(...lines.map((text) => Array.from(text).length)) * size * 0.5;
    const anchor = op.op === 'write' ? op.anchor : 'end';
    const left = op.x - (anchor === 'middle' ? width / 2 : anchor === 'start' ? width : 0);
    boxes.set(op.id, {
      id: op.id,
      left,
      right: left + width,
      top: op.y,
      bottom: op.y + lines.length * size * 1.3,
    });
  }
  return [...boxes.values()];
}
const crossing = (all: Ink[]) =>
  all.flatMap((a, i) =>
    all
      .slice(i + 1)
      .filter((b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)
      .map((b) => a.id + '/' + b.id),
  );

async function plan(steps: unknown[][], context: Parameters<typeof compileReply>[1] = {}) {
  const reports: BoardPlanReport[] = [];
  const program = await compileReply(reply(...steps), {
    ...context,
    onBoardPlan: (report) => void reports.push(report),
  });
  return {
    program,
    reports,
    main: reports[0]!,
    patterns: reports[0]!.clusters.map(({ pattern }) => pattern),
    at: (id: string, width = 1600) =>
      ink(whiteboardProgramAt(program, width)).find((box) => box.id === id)!,
  };
}
const below = (target: string) => ({ place: spot('below', target) });

/** One expression, `count` parts worked out apart, and one line that joins them. */
const branching = (count: number, name = 'b', tail = '') => {
  const n = Array.from({ length: count }, (_, i) => i + 2);
  return [
    [math('given', n.map((k) => `${k}(x+1)`).join('+'))],
    ...n.map((k) => [
      math(`${name}${k}`, `${k}(x+1)=`, [part('given', { math: `${k}(x+1)` })]),
      math(`${name}${k}_out`, `${k}x+${k}${tail}`, [part(`${name}${k}`)], below(`${name}${k}`)),
    ]),
    [
      math(
        'all',
        n.map((k) => `${k}x+${k}`).join('+'),
        n.map((k) => part(`${name}${k}_out`)),
        { role: 'result' },
      ),
    ],
  ];
};

describe('the arrangement', () => {
  it('stacks one line of reasoning and keeps its order', async () => {
    const { patterns, program } = await plan([
      [math('a', 'f(x)=x^2+1')],
      [math('b', 'f(2)=2^2+1', [part('a')], below('a'))],
      [math('c', '=5', [part('b')], { ...below('b'), role: 'result' })],
    ]);
    expect(new Set(patterns)).toEqual(new Set(['sequential']));
    for (const width of whiteboardBoardWidths(program)) {
      const tops = ink(whiteboardProgramAt(program, width)).map(({ top }) => top);
      expect(tops).toEqual([...tops].sort((x, y) => x - y));
    }
  });

  it.each([2, 3])('sets %i independent parts side by side where they fit', async (count) => {
    const { patterns, main, at, program } = await plan(branching(count));
    expect(patterns).toContain('branching');
    expect(main.clusters.find(({ pattern }) => pattern === 'branching')!.columns).toBe(count);
    const starts = Array.from({ length: count }, (_, i) => at(`b${i + 2}`));
    expect(new Set(starts.map(({ top }) => top)).size).toBe(1);
    // The part tied to the left-hand term stands on the left, on an Arabic board too.
    expect(starts.map(({ left }) => left)).toEqual(
      starts.map(({ left }) => left).sort((x, y) => x - y),
    );
    // The joined line comes after every part of it, on a narrow board as well.
    for (const width of whiteboardBoardWidths(program))
      for (let i = 0; i < count; i++)
        expect(at('all', width).top).toBeGreaterThanOrEqual(at(`b${i + 2}_out`, width).bottom);
  });

  it('stacks the same parts in teaching order on a board too narrow for them', async () => {
    const { main, reports, at } = await plan(branching(3, 'b', '+1000-1000'));
    const columns = (report: BoardPlanReport) =>
      report.clusters.find(({ pattern }) => pattern === 'branching')!.columns;
    expect(columns(main)).toBe(3);
    expect(columns(reports.find(({ width }) => width === 760)!)).toBe(1);
    const order = ['b2', 'b2_out', 'b3', 'b3_out', 'b4', 'b4_out', 'all'];
    for (const [i, id] of order.entries())
      if (i) expect(at(id, 760).top).toBeGreaterThanOrEqual(at(order[i - 1]!, 760).bottom);
  });

  it('never moves work beside a chain the author asked for', async () => {
    const { at } = await plan([
      [math('given', '2(x+1)+3(x+1)')],
      [math('p', '2x+2', [part('given', { math: '2(x+1)' })])],
      [math('q', '3x+3', [part('given', { math: '3(x+1)' })], below('p'))],
      [math('all', '5x+5', [part('p'), part('q')], { role: 'result' })],
    ]);
    expect(at('q').top).toBeGreaterThanOrEqual(at('p').bottom);
    expect(at('q').left).toBeCloseTo(at('p').left, 0);
  });

  it.each(['reading', 'mixed', 'dense'])('keeps every line clear and inside: %s', async (kind) => {
    const text = 'العلم نور والعلم يبني بيوتا لا عماد لها';
    const steps =
      kind === 'reading'
        ? [
            [line('text', text)],
            [line('one', 'العلم مبتدأ', [part('text', { text: 'العلم', occurrence: 1 })])],
            [line('two', 'يبني فعل', [part('text', { text: 'يبني' })])],
          ]
        : kind === 'mixed'
          ? [[line('head', 'نبدأ بالقاعدة')], ...branching(2), [line('end', 'هذه هي النتيجة')]]
          : [...branching(3), ...branching(2, 'c').slice(1, -1)];
    const { program, reports } = await plan(steps);
    expect(reports.map(({ fallback }) => fallback)).toEqual(reports.map(() => undefined));
    for (const width of whiteboardBoardWidths(program)) {
      const all = ink(whiteboardProgramAt(program, width));
      expect([width, crossing(all)]).toEqual([width, []]);
      expect(Math.min(...all.map(({ left }) => left))).toBeGreaterThanOrEqual(0);
      expect(Math.max(...all.map(({ right }) => right))).toBeLessThanOrEqual(width);
    }
  });

  it('gives the same board for the same reply, and for the same reply under other ids', async () => {
    const [one, two, renamed] = [
      await plan(branching(3)),
      await plan(branching(3)),
      await plan(branching(3, 'other')),
    ];
    expect(two.program).toEqual(one.program);
    const places = ({ program }: typeof one) => ink(program).map(({ id: _id, ...box }) => box);
    expect(places(renamed)).toEqual(places(one));
    expect(renamed.program.boardView!.tones.map(({ tone }) => tone)).toEqual(
      one.program.boardView!.tones.map(({ tone }) => tone),
    );
  });
});

describe('the board around the plan', () => {
  it('opens every view in the space above a line, never through one', async () => {
    const steps = Array.from({ length: 16 }, (_, i) => [
      math('l' + i, 'x=' + i, i ? [part('l' + (i - 1))] : null, i ? below('l' + (i - 1)) : {}),
    ]);
    const { program } = await plan(steps);
    for (const width of whiteboardBoardWidths(program)) {
      const board = whiteboardProgramAt(program, width);
      const { tops, height, bottom } = board.boardView!;
      const all = ink(board);
      expect(tops.length).toBeGreaterThan(1);
      for (const top of tops)
        expect(all.filter((box) => box.top < top && box.bottom > top)).toEqual([]);
      // Each line is whole in at least one view.
      for (const box of all)
        expect(tops.some((top) => box.top >= top && box.bottom <= top + height)).toBe(true);
      expect(bottom!).toBeGreaterThanOrEqual(Math.max(...all.map((box) => box.bottom)));
    }
  });

  it('keeps the line that new work comes from in sight when a view opens for it', async () => {
    const board = await compileReply(
      reply(
        [line('head', 'نحسب قيمة الدالة'), ...[1, 2, 3].map((i) => math('g' + i, 'x=' + i))],
        [math('three', '2(x+1)+3(x+1)')],
        [
          math('p', '2(x+1)', [part('three', { math: '2(x+1)' })]),
          ...[1, 2].map((i) => math('p' + i, '2x=' + i, null, below(i > 1 ? 'p' + (i - 1) : 'p'))),
        ],
        [math('q', '3(x+1)', [part('three', { math: '3(x+1)' })])],
      ),
    );
    const program = whiteboardProgramAt(board, 760);
    const { tops, height } = program.boardView!;
    const box = (id: string) => ink(program).find((item) => item.id === id)!;
    expect(tops.length).toBeGreaterThan(1);
    expect(box('q').bottom).toBeGreaterThan(tops[0]! + height);
    expect(tops.some((top) => box('three').top >= top && box('q').bottom <= top + height)).toBe(
      true,
    );
  });

  it.each([0, 1, 2, 3, 4, 5, 6, 7])(
    'stands the parts of one line side by side in one view, after %i earlier lines',
    async (before) => {
      const board = await compileReply(
        reply(
          [
            line('head', 'نحسب قيمة الدالة'),
            ...Array.from({ length: before }, (_, i) => math('g' + i, 'x=' + i)),
          ],
          [math('three', '2(x+1)+3(x+1)')],
          [
            math('p', '2(x+1)', [part('three', { math: '2(x+1)' })]),
            ...[1, 2, 3].map((i) =>
              math('p' + i, '2x=' + i, null, below(i > 1 ? 'p' + (i - 1) : 'p')),
            ),
          ],
          [math('q', '3(x+1)', [part('three', { math: '3(x+1)' })])],
        ),
      );
      for (const width of [1600, 1100]) {
        const program = whiteboardProgramAt(board, width);
        const { tops, height } = program.boardView!;
        const box = (id: string) => ink(program).find((item) => item.id === id)!;
        expect(Math.abs(box('q').top - box('p').top)).toBeLessThan(3);
        expect(box('q').left).toBeGreaterThan(box('p').right);
        const [first, end] = [box('three').top, box('p3').bottom];
        expect(tops.some((top) => first >= top && end <= top + height)).toBe(true);
      }
    },
  );

  it('starts below the earlier board on every width that board has a place for', async () => {
    const old = (y: number) =>
      [
        {
          id: 'old',
          episodeId: 'before',
          drawing: { op: 'write', id: 'old', x: 700, y, text: 'سابق', size: 40, anchor: 'start' },
        },
      ] as never;
    const { program, at } = await plan([[math('a', 'x=1')], [math('b', 'y=2')]], {
      predecessorBoard: old(300),
      predecessorBoardAt: (width) => (width === 760 ? old(900) : undefined),
    });
    expect(at('a').top).toBeGreaterThan(300);
    // A width the earlier board was never placed for is not offered.
    expect(whiteboardBoardWidths(program)).toEqual([1600, 760]);
    expect(at('a', 760).top).toBeGreaterThan(900);
  });

  const sizes = (program: WhiteboardProgram, width: number) =>
    Object.fromEntries(
      (whiteboardProgramAt(program, width).steps.flatMap(({ ops }) => ops) as WhiteboardOp[])
        .filter((op) => op.op === 'equation' || op.op === 'write')
        .map((op) => [op.id, op.size]),
    );

  it('lets one equation that is too wide move alone, and shrinks nothing for it', async () => {
    const long = 'x=' + Array.from({ length: 21 }, (_, i) => i + 10).join('+');
    const lesson = (latex: string) =>
      plan([[line('head', 'نجمع الأعداد')], [math('long', latex)], [math('end', 'x=420')]]);
    const [wide, plain] = [await lesson(long), await lesson('x=10')];
    expect(wide.reports.map(({ fallback }) => fallback)).toEqual([undefined, undefined, undefined]);
    expect(wide.program.boardView!.windows).toBeUndefined();
    const board = whiteboardProgramAt(wide.program, 760).boardView!;
    expect(board.windows).toEqual([
      { id: 'long', version: 1, left: expect.any(Number), width: expect.any(Number) },
    ]);
    const { left, width } = board.windows![0]!;
    expect(left).toBeGreaterThanOrEqual(24);
    expect(left + width).toBeLessThanOrEqual(760 - 24);
    // It starts where a reader starts, at its left end, in a size that can be read.
    const box = wide.at('long', 760);
    expect(box.left).toBeCloseTo(left, 0);
    expect(box.right - box.left).toBeGreaterThan(width);
    expect(sizes(wide.program, 760).long).toBeGreaterThanOrEqual(30);
    // The rest of that board is the board of a lesson without any wide line.
    for (const id of ['head', 'end'])
      expect(sizes(wide.program, 760)[id]).toBe(sizes(plain.program, 760)[id]);
  });

  it('writes the labels of a drawing at a readable size on every width', async () => {
    const box = { op: 'rect', id: 'box', x: 300, y: 300, w: 900, h: 400, color: 'ink' };
    const label = (id: string, size: number, x: number) => ({
      op: 'write',
      id,
      text: 'أ',
      x,
      y: 480,
      size,
      anchor: 'middle',
      from: null,
    });
    const { program } = await plan([[box], [label('small', 24, 500)], [label('large', 34, 900)]]);
    const size = (width: number, id: string) =>
      (
        whiteboardProgramAt(program, width).steps.flatMap(({ ops }) => ops) as unknown as {
          id: string;
          size: number;
        }[]
      ).find((op) => op.id === id)!.size;
    expect([1600, 1100, 760].map((width) => size(width, 'small'))).toEqual([28, 28, 31]);
    expect([1600, 1100, 760].map((width) => size(width, 'large'))).toEqual([34, 28, 31]);
  });

  it('uses a full line before reducing the size of an unbreakable run on phones', async () => {
    for (const length of [32, 40]) {
      const text = 'نقرأ الكلمة ' + 'ك'.repeat(length);
      const { program, at } = await plan([
        [line('head', 'العنوان')],
        [line('long', text, null, below('head'))],
      ]);
      expect(whiteboardBoardWidths(program)).toEqual([1600, 1100, 760]);
      const op = whiteboardProgramAt(program, 760).steps[1]!.ops[0]!;
      if (op.op !== 'write') throw new Error('Missing line');
      expect(op.text.replace(/\s+/g, ' ')).toBe(text);
      expect(op.size).toBe(length === 32 ? 40 : 34);
      expect(at('long', 760).top).toBeGreaterThan(at('head', 760).bottom);
      expect(at('long', 760).left).toBeGreaterThanOrEqual(24);
      expect(at('long', 760).right).toBeLessThanOrEqual(760 - 24);
    }
  });

  it('keeps a whole wider board and reports an irreparable phone margin', async () => {
    const lesson = [[line('head', 'نقرأ الكلمة')], [line('long', 'ك'.repeat(60))]];
    const { program, reports } = await plan(lesson);
    expect(whiteboardBoardWidths(program)).toContain(1600);
    expect(program.boardLayouts?.some(({ width }) => width === 760)).toBeFalsy();
    expect(reports.find(({ width }) => width === 760)?.fallback).toContain(BOARD_PLAN_REASONS.margin);
  });

  it('still stops when a frame has no place for its contents', async () => {
    // A hand-drawn box that is too low on a phone for its second line.
    const box = { op: 'rect', id: 'box', x: 200, y: 300, w: 700, h: 200, color: 'ink' };
    const inside = (id: string, place: unknown) => line(id, 'داخل الإطار', null, { place });
    await expect(
      plan([[box], [inside('one', spot('inside', 'box'))], [inside('two', spot('below', 'one'))]]),
    ).rejects.toMatchObject({
      path: expect.stringMatching(/^\/program\/steps\/2\/ops\/0/),
      message: BOARD_PLAN_REASONS.fit,
    });
  });
});

it('reports a collision found after the plan as a failed plan, not a fault of the reply', async () => {
  const planner =
    await import('@/lib/server/teaching-package/whiteboard-episode/adaptive-board-layout');
  const original = planner.planBoard;
  const placed = vi.spyOn(planner, 'planBoard').mockImplementation(async (board) => {
    const result = await original(board);
    board.nodes[1]!.element.segments = board.nodes[0]!.element.segments;
    return result;
  });
  onTestFinished(() => placed.mockRestore());
  await expect(plan([[math('a', 'x=1')], [math('b', 'x=2')]])).rejects.toThrow(
    BOARD_PLAN_REASONS.overlap,
  );
});

describe('the branch colours', () => {
  it.each([5, 7, 30])('keep %i branches apart, each with its own term and work', async (count) => {
    const { program, reports, at } = await plan(branching(count));
    const { tones } = program.boardView!;
    const n = Array.from({ length: count }, (_, i) => i + 2);
    const terms = tones.filter(({ id }) => id === 'given');
    expect(terms.map(({ part: p }) => p!.math)).toEqual(n.map((k) => `${k}(x+1)`));
    // No two branches share a name, and the work of each has the name of its term.
    expect(new Set(terms.map(({ tone }) => tone)).size).toBe(count);
    if (count > 7) return;
    for (const report of reports)
      expect(report.clusters.find(({ pattern }) => pattern === 'branching')!.groups).toBe(count);
    for (const width of whiteboardBoardWidths(program)) {
      expect([width, crossing(ink(whiteboardProgramAt(program, width)))]).toEqual([width, []]);
      for (const k of n) {
        // Each branch reads on from its own first line, and in teaching order.
        expect(at(`b${k}_out`, width).top).toBeGreaterThanOrEqual(at(`b${k}`, width).bottom);
        expect(at('all', width).top).toBeGreaterThanOrEqual(at(`b${k}_out`, width).bottom);
        const next = k < count + 1 && at(`b${k + 1}`, width);
        if (next)
          expect(
            next.top > at(`b${k}`, width).top ||
              (next.top === at(`b${k}`, width).top && next.left > at(`b${k}`, width).left),
          ).toBe(true);
      }
    }
  });

  it('tell nothing of the part a later branch works out until that branch is out', async () => {
    const lesson = (chosen: number) =>
      plan([
        [math('given', '2(x+1)+3(x+1)+4(x+1)')],
        [math('first', '=2x+2', [part('given', { math: '2(x+1)' })])],
        [math('later', '=' + chosen + 'x', [part('given', { math: chosen + '(x+1)' })])],
        [math('all', '=2x+2+' + chosen + 'x', [part('first'), part('later')])],
      ]);
    const [three, four] = [(await lesson(3)).program, (await lesson(4)).program];
    const sent = (program: WhiteboardProgram, count: number) =>
      visibleBoardProgram(program as never, program.steps.slice(0, count) as never);
    expect(sent(three, 1)).toEqual(sent(four, 1));
    expect(sent(three, 2)).toEqual(sent(four, 2));
    // Two branches of one problem show only when something brings them together.
    expect(sent(three, 3).boardView!.tones).toEqual([]);
    const parts = (program: WhiteboardProgram) =>
      sent(program, 4)
        .boardView!.tones.filter(({ id }) => id === 'given')
        .map(({ part: p, tone }) => [p?.math, tone]);
    expect(parts(three)).toEqual([
      ['2(x+1)', 'a'],
      ['3(x+1)', 'b'],
    ]);
    expect(parts(four)).toEqual([
      ['2(x+1)', 'a'],
      ['4(x+1)', 'b'],
    ]);
    expect(JSON.stringify(sent(four, 4).boardView)).not.toContain('links');
  });

  it('follow each equal term to its own source, by occurrence', async () => {
    const { program } = await plan([
      [math('given', '(5c+4)^2+8(5c+4)')],
      [math('square', '(5c)(4)+(4)(5c)=40c', [part('given', { math: '(5c+4)^2' })])],
      [math('spread', '8(5c)=40c', [part('given', { math: '8(5c+4)' })])],
      [
        math('sum', '=25c^2', null),
        more('sum', '+40c', [part('square', { math: '40c' })]),
        more('sum', '+40c', [part('spread', { math: '40c' })]),
        underline('m', part('sum', { math: '40c', occurrence: 2 })),
      ],
      [math('result', '=25c^2+80c', [part('sum')], { role: 'result' })],
    ]);
    const { tones } = program.boardView!;
    const of = (id: string) =>
      tones
        .filter((tone) => tone.id === id)
        .map(({ part: p, version, tone }) => [p?.math ?? version, tone]);
    expect(of('given')).toEqual([
      ['(5c+4)^2', 'a'],
      ['8(5c+4)', 'b'],
    ]);
    // The two `+40c` were written one after the other: versions 2 and 3 of the same line.
    expect(of('sum')).toEqual([
      [2, 'a'],
      [3, 'b'],
    ]);
    expect(of('square')).toEqual([['40c', 'a']]);
    expect(of('spread')).toEqual([['40c', 'b']]);
    expect(of('result').at(-1)!.at(-1)).toBe('result');
    // The writer's words stay as they were: the engine never edits LaTeX for a colour.
    expect(JSON.stringify(program.steps)).not.toMatch(/textcolor|\\\\color/);
  });
});
