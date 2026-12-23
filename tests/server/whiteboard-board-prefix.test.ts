// What a student has must be the same whatever is still to come. Each case is one released
// beginning with several different hidden endings. The whole delivery is compared, at every
// sentence and for every board width: places, sizes, views, layouts, colours and names.
import { describe, expect, it, vi } from 'vitest';
import type { WhiteboardProgram } from '@openmaic/dsl';
import { boardLayoutFrom } from '@/lib/server/teaching-package/whiteboard-episode/board-view';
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

type Steps = unknown[][];
type Delivered = ReturnType<typeof visibleBoardProgram>;

/** The delivery after `count` sentences, cut inside a step as the player's door cuts it. */
function delivered(program: WhiteboardProgram, count: number): Delivered {
  const sources = new Map<string, number[]>();
  const steps: WhiteboardProgram['steps'] = [];
  let left = count;
  for (const step of program.steps) {
    if (left <= 0) break;
    const sentences = step.sentences.slice(0, left);
    left -= sentences.length;
    const said = new Set<string | undefined>(sentences.map(({ id }) => id));
    const kept = step.ops.flatMap((op, i) => (said.has(op.cue?.sentenceId) ? [i] : []));
    sources.set(step.id, kept);
    steps.push({ ...step, sentences, say: '', ops: kept.map((i) => step.ops[i]!) });
  }
  return visibleBoardProgram(program as never, steps as never, new Set(), sources);
}
const sentences = (steps: Steps) => steps.reduce((sum, ops) => sum + ops.length, 0);
const at = (relation: string, target: string) => ({ place: spot(relation, target) });

const given = math('given', '2(x+1)+3(x+1)+4(x+1)');
const two = [part('given', { math: '2(x+1)' })];
const long = '+' + Array.from({ length: 24 }, (_, i) => `${i + 11}x`).join('+');
const table = (rows: string[][]) => ({
  op: 'table',
  id: 'data',
  rows,
  color: null,
  place: spot(),
});
const cell = (row: number, column: number, text: string) => ({
  op: 'cell',
  target: 'data',
  row,
  column,
  text,
  from: null,
});
/** Large enough to hold two lines on an upright phone too. */
const rect = { op: 'rect', id: 'frame', x: 200, y: 300, w: 700, h: 340, color: 'ink' };
const drawn = (x: number) => ({ op: 'line', id: 'far', x1: x, y1: 800, x2: x + 90, y2: 800 });
const figureLabel = (text: string, x: number, id = 'lab') => ({
  op: 'write',
  id,
  text,
  x,
  y: 380,
  size: 30,
  anchor: 'middle',
  from: null,
});
const passage = 'العلم نور يضيء طريق الناس والعمل يبني بيوتا لا عماد لها في كل زمان ومكان';

/** Four lines, then one line with two parts, the first of them worked out over four lines. */
const longBranch: Steps = [
  Array.from({ length: 4 }, (_, i) => math('g' + i, 'x=' + i)),
  [math('three', '2(x+1)+3(x+1)')],
  [
    math('p', '2x+2', [part('three', { math: '2(x+1)' })]),
    ...[1, 2, 3].map((i) =>
      math('p' + i, '2x=' + i, null, at('below', i > 1 ? 'p' + (i - 1) : 'p')),
    ),
  ],
];

const CASES: Record<string, { shown: Steps; hidden: Steps[] }> = {
  'the size and the choice of the next part': {
    shown: [[given], [math('first', '2(x+1)=2x+2', two)]],
    hidden: [
      [],
      [[math('later', '3(x+1)=3x+3', [part('given', { math: '3(x+1)' })])]],
      [[math('later', '4(x+1)=4x+4', [part('given', { math: '4(x+1)' })])]],
      [[math('later', '3(x+1)=3x+3' + long.slice(0, 60), [part('given', { math: '3(x+1)' })])]],
      [
        [math('later', '3(x+1)=3x+3', [part('given', { math: '3(x+1)' })])],
        [math('all', '5x+5', [part('first'), part('later')], { role: 'result' })],
      ],
    ],
  },
  'the length of a line that is still being written': {
    shown: [[given], [math('sum', 'S=x', [part('given')])]],
    hidden: [
      [],
      [[more('sum', '+1', null)]],
      [[more('sum', long.slice(0, 40), null)]],
      [[more('sum', long, null)]],
      [
        [more('sum', '+\\frac{1}{2}', null)],
        [math('end', 'x=9', [part('sum')], at('below', 'sum'))],
      ],
    ],
  },
  // The colours of the first merge must not wait for, or change with, what is done to it later.
  'a second time that branches are combined': {
    shown: [
      [math('three', '2(x+1)+3(x+1)+4(x+1)')],
      [math('p', '2x+2', [part('three', { math: '2(x+1)' })])],
      [math('q', '3x+3', [part('three', { math: '3(x+1)' })])],
      [
        math('sum', '2x', [part('p', { math: '2x' })]),
        more('sum', '+3x', [part('q', { math: '3x' })]),
        more('sum', '+2', [part('p', { math: '2', occurrence: 2 })]),
        more('sum', '+3', [part('q', { math: '3', occurrence: 2 })]),
      ],
    ],
    hidden: [
      [],
      [[math('next', '5x+5', [part('sum')])]],
      [[math('next', '5x', [part('sum', { math: '2x' }), part('sum', { math: '3x' })])]],
      [[math('next', '5', [part('sum', { math: '2', occurrence: 2 })], { role: 'result' })]],
      [
        [math('r', '4x+4', [part('three', { math: '4(x+1)' })])],
        [math('next', '9x+9', [part('sum'), part('r')], { role: 'result' })],
      ],
      [
        [math('u', '10x', [part('sum', { math: '2x' })])],
        [math('v', '15x', [part('sum', { math: '3x' })])],
        [math('next', '25x', [part('u'), part('v')])],
      ],
    ],
  },
  'an answer that is still blank in a table': {
    shown: [
      [
        table([
          ['المدينة', 'الأمطار'],
          ['أبها', ''],
          ['تبوك', ''],
        ]),
      ],
      [line('note', 'نقرأ الجدول')],
    ],
    hidden: [
      [],
      [[cell(1, 1, '9')]],
      [[cell(1, 1, 'أمطار غزيرة طوال فصل الصيف')]],
      [[cell(1, 1, '230')], [cell(2, 1, '30')]],
    ],
  },
  'a mark that is still to come': {
    shown: [[given], [math('first', '2(x+1)=2x+2', two)]],
    hidden: [
      [],
      [[underline('m', part('first', { math: '2x' }))]],
      [
        [
          {
            op: 'mark',
            id: 'spread',
            style: 'distribution',
            target: part('first', { math: '2', occurrence: 1 }),
            destinations: [
              part('first', { math: 'x', occurrence: 1 }),
              part('first', { math: '1' }),
            ],
            persistence: 'temporary',
          },
        ],
      ],
      [
        [math('later', '3(x+1)=3x+3', [part('given', { math: '3(x+1)' })])],
        [
          {
            op: 'mark',
            id: 'arrow',
            style: 'arrow',
            target: part('first', { math: '2x' }),
            to: part('later', { math: '3x' }),
            persistence: 'temporary',
          },
        ],
      ],
    ],
  },
  'a drawing that is still to come': {
    shown: [[line('head', 'نرسم الشكل')], [rect]],
    hidden: [
      [],
      [[drawn(300)]],
      [[drawn(1400)]],
      // Its own labels: short, long, and on the other side.
      [[figureLabel('أ', 230)]],
      [[figureLabel('ضلع طويل جدا', 450)]],
      [[figureLabel('أ', 230)], [figureLabel('ب', 850, 'lab2')]],
      [[line('in', 'داخل الإطار', null, at('inside', 'frame'))]],
      [
        [line('in', 'داخل الإطار', null, at('inside', 'frame'))],
        [line('in2', 'سطر ثان', null, at('below', 'in'))],
      ],
    ],
  },
  'the work that explains a text': {
    shown: [
      [line('text', passage)],
      [line('one', 'العلم مبتدأ', [part('text', { text: 'العلم' })])],
    ],
    hidden: [
      [],
      [[line('two', 'يبني فعل', [part('text', { text: 'يبني' })])]],
      [[line('two', passage, [part('text', { text: 'العمل' })])]],
      [[line('two', 'نور خبر', null, at('below', 'one'))]],
    ],
  },
  'a second side of a comparison, and work that ends a board width': {
    shown: [[line('acid', 'الحمض')], [math('eq', 'x=1', null, at('below', 'acid'))]],
    hidden: [
      [],
      [[line('base', 'القاعدة', null, at('column', 'acid'))]],
      [[line('base', passage, null, at('column', 'acid'))]],
      [[math('wide', 'y=' + long)]],
      [[table([Array.from({ length: 12 }, (_, i) => 'عمود ' + i)])]],
    ],
  },
  // The view has moved by now, so the place beside the first branch depends on what is in sight.
  'a long first branch, before the second one': {
    shown: longBranch,
    hidden: [
      [],
      [[math('q', '3x+3', [part('three', { math: '3(x+1)' })])]],
      [[math('q', '3x+3' + long.slice(0, 60), [part('three', { math: '3(x+1)' })])]],
      [[math('p4', '2x=4', null, at('below', 'p3'))], [math('end', 'x=2', [part('p4')])]],
    ],
  },
  'a second branch that stands beside a long first one': {
    shown: [...longBranch, [math('q', '3x+3', [part('three', { math: '3(x+1)' })])]],
    hidden: [
      [],
      [[math('q1', '3x=6', null, at('below', 'q'))]],
      Array.from({ length: 8 }, (_, i) => [
        math('q' + (i + 1), '3x=' + i, null, at('below', i ? 'q' + i : 'q')),
      ]),
      [[math('sum', '5x+5', [part('p'), part('q')], { role: 'result' })]],
      [[math('wide', 'y=' + long)]],
    ],
  },
  'how many more lines there are': {
    shown: Array.from({ length: 9 }, (_, i) => [math('l' + i, 'x=' + i)]),
    hidden: [
      [],
      [[math('m', 'y=1')]],
      Array.from({ length: 9 }, (_, i) => [math('m' + i, 'y=' + i)]),
    ],
  },
};

describe('a width that later work does not fit', () => {
  const program = (steps: { id: string; ops: Record<string, unknown>[] }[]) =>
    ({ steps: steps.map((step) => ({ title: '', say: '', sentences: [], ...step })) }) as never;
  const write = (id: string, x: number, sentenceId: string, more = {}) => ({
    op: 'write',
    id,
    x,
    y: 40,
    text: id,
    cue: { sentenceId, text: id },
    ...more,
  });
  const size = { width: 760, height: 920, tops: [0] };
  const main = program([
    { id: 'one', ops: [write('a', 1, 's1')] },
    { id: 'two', ops: [write('b', 1, 's2'), write('c', 1, 's3'), write('d', 1, 's3')] },
  ]);

  it('keeps its places up to the sentence that differs', () => {
    const twin = (last: Record<string, unknown>[]) =>
      boardLayoutFrom(
        main,
        program([
          { id: 'one', ops: [write('a', 5, 's1')] },
          { id: 'two', ops: [write('b', 6, 's2'), ...last] },
        ]),
        size,
      )!.steps;
    const before = { one: [{ x: 5, y: 40 }], two: [{ x: 6, y: 40 }, null, null] };
    // Other words, another object, and work that is missing or added.
    for (const last of [
      [write('c', 7, 's3'), write('d', 8, 's3', { text: 'other' })],
      [write('c', 7, 's3'), write('e', 8, 's3')],
      [write('c', 7, 's3')],
      [write('c', 7, 's3'), write('d', 8, 's3'), write('f', 9, 's3')],
    ])
      expect(twin(last)).toEqual(before);
    expect(twin([write('c', 7, 's3'), write('d', 8, 's3')]).two).toEqual([
      { x: 6, y: 40 },
      { x: 7, y: 40 },
      { x: 8, y: 40 },
    ]);
  });

  it('has none at all when its first work differs', () => {
    expect(boardLayoutFrom(main, program([{ id: 'one', ops: [write('z', 5, 's1')] }]), size)).toBe(
      null,
    );
  });
});

describe('a released beginning is the same whatever comes later', () => {
  it.each(Object.keys(CASES))('%s', async (name) => {
    const { shown, hidden } = CASES[name]!;
    const programs = await Promise.all(
      hidden.map((ending) => compileReply(reply(...shown, ...ending))),
    );
    const count = sentences(shown);
    for (let cut = 1; cut <= count; cut++) {
      const first = delivered(programs[0]!, cut);
      expect(first.steps.at(-1)!.ops.length + first.steps.length).toBeGreaterThan(0);
      // Only a lesson that is out to its end has its own title. The first ending has no more
      // work, so at the last cut it is that lesson, and every other one is still unfinished.
      const finished = cut === count;
      expect(first.title === programs[0]!.title).toBe(finished);
      programs.slice(1).forEach((program, i) => {
        const sent = delivered(program, cut);
        expect(sent.title).not.toBe(program.title);
        expect({ ending: i + 1, cut, sent }).toEqual({
          ending: i + 1,
          cut,
          sent: finished ? { ...first, title: sent.title } : first,
        });
        expect(sent.title).toBe(delivered(programs[1]!, cut).title);
      });
    }
  });

  it.each(Object.keys(CASES))('and stays where it was when more is out: %s', async (name) => {
    const { shown, hidden } = CASES[name]!;
    for (const ending of hidden) {
      const program = await compileReply(reply(...shown, ...ending));
      const total = sentences([...shown, ...ending]);
      for (let cut = 1; cut < total; cut++) {
        const [now, next] = [delivered(program, cut), delivered(program, cut + 1)];
        for (const [i, step] of now.steps.entries())
          expect(next.steps[i]!.ops.slice(0, step.ops.length)).toEqual(step.ops);
        // A width with no room for the next work is withdrawn. A kept width never moves.
        for (const layout of next.boardLayouts ?? []) {
          const before = now.boardLayouts!.find(({ width }) => width === layout.width)!;
          for (const [id, places] of Object.entries(before.steps))
            expect(layout.steps[id]!.slice(0, places.length)).toEqual(places);
          expect(layout.tops).toEqual(expect.arrayContaining(before.tops));
        }
        expect(next.boardView!.tops).toEqual(expect.arrayContaining(now.boardView!.tops));
        expect(next.boardView!.tones).toEqual(expect.arrayContaining(now.boardView!.tones));
      }
    }
  });
});
