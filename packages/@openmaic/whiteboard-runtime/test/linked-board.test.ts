import { existsSync } from 'node:fs';
import { chromium, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { walkWhiteboardContent } from '../../dsl/src/whiteboard-board-links';
import { getRuntimeDocument } from '../scripts/build-document.mjs';
import {
  parseWhiteboardHostMessage,
  type WhiteboardBridgeEpisode,
  type WhiteboardBridgeOp,
} from '../src/host-protocol';
import {
  linkedArrow,
  linkedBracePaths,
  linkedClear,
  linkedDistributionPaths,
  linkedRoute,
} from '../src/ext/linked';
import { whiteboardSelectorRanges } from '../../dsl/src/whiteboard-selector-ranges';

const cue = (sentenceId: string) => ({ sentenceId, text: 'هنا' });
const equation = (id: string, latex: string, x: number, y: number): WhiteboardBridgeOp => ({
  op: 'equation',
  id,
  latex,
  x,
  y,
  size: 40,
  anchor: 'start',
  cue: cue('work'),
});
const grow = (target: string, latex: string): WhiteboardBridgeOp => ({
  op: 'transform',
  kind: 'representation',
  target,
  latex,
  cue: cue('work'),
});
const mark = (fields: Record<string, unknown>) =>
  ({ op: 'mark', persistence: 'persistent', cue: cue('marks'), ...fields }) as WhiteboardBridgeOp;

// Two independent branches of one expression meet in the line `sum`. Not a lesson.
const ops: WhiteboardBridgeOp[] = [
  equation('whole', '(5c+4)^2+8(5c+4)', 420, 120),
  equation('left_1', '(5c)(4)', 200, 260),
  grow('left_1', '(5c)(4)=20c'),
  equation('left_2', '(4)(5c)=20c', 200, 350),
  equation('right', '8(5c)=40c', 900, 260),
  equation('sum', '=25c^2', 420, 520),
  grow('sum', '=25c^2+40c'),
  grow('sum', '=25c^2+40c+16+40c'),
  equation('answer', '=80c', 420, 620),
  mark({
    id: 'equal',
    style: 'brace',
    targets: [
      { id: 'left_1', math: '20c' },
      { id: 'left_2', math: '20c' },
    ],
  }),
  mark({
    id: 'share',
    style: 'distribution',
    target: { id: 'whole', math: '8' },
    destinations: [
      { id: 'whole', math: '5c', occurrence: 2 },
      { id: 'whole', math: '4', occurrence: 2 },
    ],
  }),
];
const TIMES = ops.map((_, i) => [i * 1000, i * 1000 + 800] as const);
const source = (id: string, math: string, version: number, occurrence?: number) => ({
  target: { id, math, ...(occurrence && { occurrence }) },
  versions: [version],
});
const program = {
  episodeId: 'linked',
  title: 'Linked fixture',
  lang: 'ar-SA',
  penGestures: true,
  guidedBoard: true,
  boardLinks: {
    v: 1,
    links: [
      {
        id: 'sum',
        version: 2,
        span: { start: 6, end: 10 },
        sources: [source('left_1', '20c', 2), source('left_2', '20c', 1)],
      },
      {
        id: 'sum',
        version: 3,
        span: { start: 10, end: 17 },
        sources: [source('right', '8(5c)', 1)],
      },
      {
        id: 'answer',
        version: 1,
        sources: [source('sum', '40c', 2, 1), source('sum', '40c', 3, 2)],
      },
    ],
  },
  boardView: {
    v: 1,
    width: 1600,
    height: 900,
    tops: [0],
    tones: [
      { id: 'sum', version: 2, tone: 'a' },
      { id: 'sum', version: 3, tone: 'b' },
      { id: 'answer', version: 1, tone: 'result' },
    ],
  },
  steps: [
    {
      id: 'step',
      title: 'Test',
      say: 'هنا هنا',
      sentences: ['work', 'marks'].map((id) => ({ id, text: 'هنا' })),
      ops,
    },
  ],
} as unknown as WhiteboardBridgeEpisode['program'];
const episode: WhiteboardBridgeEpisode = {
  episodeId: 'linked',
  program,
  timeline: {
    entries: ops.map((op, opIndex) => ({
      kind: 'op',
      stepId: 'step',
      opIndex,
      sentenceId: op.cue!.sentenceId,
      startMs: TIMES[opIndex]![0],
      endMs: TIMES[opIndex]![1],
    })),
  },
};
/** A few lines, one second each, with only the given links. */
const small = (lines: WhiteboardBridgeOp[], links: unknown[], windows?: unknown[]) =>
  ({
    episodeId: 'linked',
    program: {
      ...program,
      boardLinks: { v: 1, links },
      boardView: { ...program.boardView!, tones: [], ...(windows && { windows }) },
      steps: [{ ...program.steps[0]!, ops: lines }],
    },
    timeline: {
      entries: lines.map((_, opIndex) => ({
        kind: 'op',
        stepId: 'step',
        opIndex,
        sentenceId: 'work',
        startMs: opIndex * 1000,
        endMs: opIndex * 1000 + 800,
      })),
    },
  }) as unknown as WhiteboardBridgeEpisode;
const load = (changes: Record<string, unknown>, entry = episode) =>
  parseWhiteboardHostMessage({
    channel: 'kafuo-whiteboard',
    v: 1,
    kind: 'load',
    episodes: [{ ...entry, program: { ...entry.program, ...changes } }],
  });
const places = ops.map((op) => (op.op === 'equation' ? { x: 20, y: op.y } : null));
const layout = { width: 760, height: 920, tops: [0], steps: { step: places } };

describe('the linked board contract', () => {
  it('keeps the stored sources, the view and every board width', () => {
    const parsed = load({ boardLayouts: [layout] });
    expect(parsed).toMatchObject({
      episodes: [
        {
          program: {
            boardLinks: program.boardLinks,
            boardView: program.boardView,
            boardLayouts: [layout],
          },
        },
      ],
    });
  });

  it('names as many branches as a lesson has, and the rooms of its wide lines', () => {
    const windows = [{ id: 'sum', version: 3, left: 60, width: 500 }];
    const tones = ['a', 'z', 'aa', 'ad', 'result'].map((tone) => ({ id: 'sum', version: 3, tone }));
    const view = { ...program.boardView!, tones, windows };
    expect(
      load({ boardView: { ...view, opens: [] }, boardLayouts: [{ ...layout, windows }] }),
    ).toMatchObject({
      episodes: [{ program: { boardView: view, boardLayouts: [{ ...layout, windows }] } }],
    });
  });

  it.each([
    [
      'a tone that is no name',
      { boardView: { ...program.boardView!, tones: [{ id: 'sum', version: 3, tone: 'A1' }] } },
    ],
    [
      'a room off the board',
      {
        boardView: {
          ...program.boardView!,
          windows: [{ id: 'sum', version: 3, left: 4000, width: 500 }],
        },
      },
    ],
    [
      'a room with an unknown field',
      {
        boardView: {
          ...program.boardView!,
          windows: [{ id: 'sum', version: 3, left: 0, width: 500, note: 'x' }],
        },
      },
    ],
    ['group marks without stored links', { boardLinks: undefined }],
    ['a view without the guided board', { guidedBoard: undefined, boardLinks: undefined }],
    ['another width without a view', { boardView: undefined, boardLayouts: [layout] }],
    ['a view with an unknown field', { boardView: { ...program.boardView, note: 'x' } }],
    ['views that go back up', { boardView: { ...program.boardView, tops: [900, 0] } }],
    [
      'a place that changes the words',
      {
        boardLayouts: [
          { ...layout, steps: { step: places.map((p) => p && { ...p, latex: 'x' }) } },
        ],
      },
    ],
    ['a missing place', { boardLayouts: [{ ...layout, steps: { step: places.slice(1) } }] }],
    ['an unknown step', { boardLayouts: [{ ...layout, steps: { other: places } }] }],
  ])('refuses %s', (_name, changes) => {
    expect(load(changes)).toBeNull();
  });

  it('takes a lane around ink when no curve can pass', () => {
    const wall = [
      { x: 0, y: 200, w: 700, h: 40 },
      { x: 0, y: 300, w: 700, h: 40 },
      { x: 0, y: 400, w: 700, h: 40 },
    ];
    const { paths, clear } = linkedRoute(
      { x: 300, y: 80, w: 60, h: 40 },
      { x: 300, y: 520, w: 60, h: 40 },
      wall,
      900,
    );
    const [line] = paths;
    expect(clear).toBe(true);
    const numbers = line!.d.match(/-?[\d.]+/g)!.map(Number);
    const points = numbers.flatMap((x, i) => (i % 2 ? [] : [{ x, y: numbers[i + 1]! }]));
    const crossed = points.slice(1).flatMap((to, i) =>
      Array.from({ length: 41 }, (_, k) => ({
        x: points[i]!.x + ((to.x - points[i]!.x) * k) / 40,
        y: points[i]!.y + ((to.y - points[i]!.y) * k) / 40,
      })).filter(({ x, y }) =>
        wall.some((b) => x > b.x && x < b.x + b.w && y > b.y && y < b.y + b.h),
      ),
    );
    expect(crossed).toEqual([]);
  });

  describe('a mark with no free way', () => {
    const at = (x: number, y: number, w = 60, h = 40) => ({ x, y, w, h });
    // Ink on every side, closer than any line can pass.
    const around = ({ x, y, w, h }: ReturnType<typeof at>) => [
      at(x - 20, y - 24, w + 40, 20),
      at(x - 20, y + h + 4, w + 40, 20),
      at(x - 24, y - 24, 20, h + 48),
      at(x + w + 4, y - 24, 20, h + 48),
    ];
    const [a, b, c] = [at(300, 300), at(600, 300), at(300, 420)];

    it('is never called clear', () => {
      expect(linkedRoute(a, b, around(b), 1600).clear).toBe(false);
      expect(linkedDistributionPaths(a, [b], around(b), 1600).clear).toBe(false);
      expect(linkedBracePaths([a, c], [...around(a), ...around(c)], 1600).clear).toBe(false);
    });

    it('counts the arrowhead and the edge of the board', () => {
      const tip = { d: 'M 100 100 L 200 100' };
      const head = { d: 'M 186 93 L 200 100 L 186 107' };
      const beside = [at(180, 104, 12, 12)];
      expect(linkedClear([tip], beside, 1600)).toBe(true);
      expect(linkedClear([tip, head], beside, 1600)).toBe(false);
      expect(linkedClear([tip], [], 190)).toBe(false);
      expect(linkedClear([{ d: 'M 20 20 Q 60 -40 100 20' }], [], 1600)).toBe(false);
    });

    it('joins inner parts of stacked lines through the room between the lines', () => {
      // `+ part +` on each line: a brace has no room on either side.
      const beside = ({ x, y, w, h }: ReturnType<typeof at>) => [
        at(x - 22, y + 10, 16, 20),
        at(x + w + 6, y + 10, 16, 20),
        at(x - 90, y, 60, h),
        at(x + w + 30, y, 60, h),
      ];
      for (const parts of [
        [a, c],
        [c, a],
        [at(300, 300), at(340, 420), at(300, 540)],
      ]) {
        const ink = parts.flatMap(beside);
        const brace = linkedBracePaths(parts, ink, 1600);
        expect(brace.clear).toBe(true);
        expect(linkedClear(brace.paths, [...ink, ...parts], 1600)).toBe(true);
        expect(brace.paths).toHaveLength(3 * (parts.length - 1));
      }
      // Lines without room between them have no such way, and other work there closes it.
      const close = [at(300, 300), at(300, 356)];
      expect(linkedBracePaths(close, close.flatMap(beside), 1600).clear).toBe(false);
      expect(
        linkedBracePaths([a, c], [...[a, c].flatMap(beside), at(300, 360, 60, 40)], 1600).clear,
      ).toBe(false);
    });

    it('takes the other side before it touches anything', () => {
      const parts = [at(300, 300), at(500, 300)];
      const under = [at(280, 346, 300, 30)];
      const brace = linkedBracePaths(parts, under, 1600);
      expect(brace.clear).toBe(true);
      expect(linkedClear(brace.paths, [...under, ...parts], 1600)).toBe(true);
      const straight = [{ d: 'M 364 320 L 596 320' }];
      expect(linkedArrow(straight, a, b, [], 1600).paths).toBe(straight);
      const bent = linkedArrow(straight, a, b, [at(450, 300, 40, 40)], 1600);
      expect([bent.clear, bent.paths === straight]).toEqual([true, false]);
    });
  });
});

/** What these tests ask of the page. The answers are read as they come. */
interface PageRuntime {
  __wb: {
    loadEpisodes(episodes: unknown[]): Promise<void>;
    setPaused(paused: boolean): void;
    syncClock(episodeId: string, timeMs: number): void;
    seekTo(episodeId: string, sentenceId: string, timeMs: number): Promise<unknown>;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    trace(request: unknown): any;
    blockedMarks(): string[];
  };
}

describe.runIf(existsSync(chromium.executablePath()))('the linked board in a real page', () => {
  let browser: Browser;
  let page: Page;
  const errors: string[] = [];
  const open = async (entry: WhiteboardBridgeEpisode) => {
    page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setContent(getRuntimeDocument('linked-board', true, false, true).html);
    await page.evaluate(async (item) => {
      const runtime = (window as never as PageRuntime).__wb;
      await runtime.loadEpisodes([item]);
      runtime.setPaused(true);
    }, entry as never);
  };
  const seek = (ms: number) =>
    page.evaluate(async (time) => {
      const runtime = (window as never as PageRuntime).__wb;
      await runtime.seekTo('linked', time >= 9000 ? 'marks' : 'work', time);
    }, ms);
  const trace = (request: Record<string, unknown>) =>
    page.evaluate((item) => (window as never as PageRuntime).__wb.trace(item), {
      requestId: 'r',
      episodeId: 'linked',
      ...request,
    });
  const lines = () =>
    page.evaluate(() =>
      Object.fromEntries(
        [...document.querySelectorAll('[data-linked-tone]')].map((line) => [
          line.getAttribute('data-linked-tone'),
          line.getAttribute('visibility'),
        ]),
      ),
    );
  /** What a mark has drawn so far and where the pen is. */
  const drawn = () =>
    page.evaluate(() => {
      const pen = document.querySelector('#pen') ?? document.querySelector('[data-pen]');
      return {
        pen: pen?.getAttribute('transform') ?? pen?.getAttribute('style') ?? null,
        paths: [...document.querySelectorAll('#board path')]
          .map((path) => [
            path.getAttribute('d'),
            path.getAttribute('stroke-dashoffset'),
            (path as SVGElement).style.strokeDashoffset,
          ])
          .filter(([, a, b]) => a || b),
      };
    });

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
    await open(episode);
  }, 30_000);
  afterAll(() => browser?.close());

  it('counts content versions exactly as the saved links do', async () => {
    await seek(10_900);
    const { items } = await trace({ action: 'list' });
    const saved = new Set<string>();
    walkWhiteboardContent(program.steps as never, ({ id, version }) =>
      saved.add(version + ':' + id),
    );
    const keys = items.map((item: { id: string; version: number }) => item.version + ':' + item.id);
    expect(keys).toEqual(['2:sum', '3:sum', '1:answer']);
    for (const key of keys) expect(saved.has(key)).toBe(true);
  });

  it('shows a branch line only with its own part', async () => {
    await seek(6_100);
    expect(await lines()).toMatchObject({ a: 'hidden' });
    await seek(6_900);
    expect(await lines()).toMatchObject({ a: 'visible' });
    expect((await lines()).b ?? 'hidden').toBe('hidden');
    await seek(7_900);
    expect(await lines()).toMatchObject({ a: 'visible', b: 'visible' });
  });

  it('gives two equal terms their own different sources', async () => {
    await seek(10_900);
    const { items } = await trace({ action: 'list' });
    const [first, second] = items;
    const pick = (item: { x: number; y: number; w: number; h: number }) =>
      trace({ action: 'at', x: item.x + item.w * 0.7, y: item.y + item.h / 2, reach: 12 });
    expect((await pick(first)).selection.sources).toMatchObject([
      { id: 'left_1', label: '20c', live: true },
      { id: 'left_2', label: '20c', live: true },
    ]);
    expect((await pick(second)).selection.sources).toMatchObject([
      { id: 'right', label: '8(5c)', live: true },
    ]);
    const merged = await trace({ action: 'select', id: 'answer', version: 1 });
    expect(merged.selection.sources).toHaveLength(2);
  });

  it('frames one stored source by itself for a review', async () => {
    await seek(10_900);
    const show = async (target: Record<string, unknown>, version: number) =>
      trace({ action: 'show', source: { target, versions: [version] } });
    const shown = await show({ id: 'left_1' }, 1);
    expect(shown.selection).toBeUndefined();
    expect(shown.items).toMatchObject([{ id: 'left_1', version: 1 }]);
    expect((await show({ id: 'left_1' }, 99)).items).toEqual([]);
    // One 40c of a line that says it twice, and not the line. Without a count it is the one
    // that stood there before the line grew.
    const [whole, first, second] = [
      await show({ id: 'sum' }, 3),
      await show({ id: 'sum', math: '40c' }, 3),
      await show({ id: 'sum', math: '40c', occurrence: 2 }, 3),
    ].map(({ items }) => items[0]);
    expect(first.x + first.w).toBeLessThan(second.x);
    expect(second.x + second.w).toBeCloseTo(whole.x + whole.w, 0);
    expect(second.w).toBeLessThan(whole.w / 2);
    expect(await page.locator('#linked-trace > rect').count()).toBe(1);
    await trace({ action: 'clear' });
  });

  it('finds a whole expression by the same count as the server', async () => {
    const latex = '140c+40c+40c^2';
    const target = { id: 'n', math: '40c' };
    expect(whiteboardSelectorRanges(latex, target)).toEqual([{ start: 5, end: 8 }]);
    await open(
      small(
        [equation('n', latex, 420, 120), equation('out', '=40c', 420, 300)],
        [{ id: 'out', version: 1, sources: [{ target, versions: [1] }] }],
      ),
    );
    await seek(1_900);
    const { selection } = await trace({ action: 'select', id: 'out', version: 1 });
    const line = await trace({
      action: 'show',
      source: { target: { id: 'n' }, versions: [1] },
    });
    const [source] = selection.sources;
    expect(source).toMatchObject({ id: 'n', label: '40c', live: true });
    // The second term, neither the end of 140c nor the base of the square.
    const from = (source.x - line.items[0].x) / line.items[0].w;
    expect(from).toBeGreaterThan(0.35);
    expect(from + source.w / line.items[0].w).toBeLessThan(0.7);
    expect(errors).toEqual([]);
    await open(episode);
  }, 30_000);

  it('asks when a touch is between two parts and clears its overlay', async () => {
    await seek(10_900);
    const [first, second] = (await trace({ action: 'list' })).items;
    const between = {
      action: 'at',
      x: (first.x + first.w + second.x) / 2,
      y: first.y + first.h / 2,
      reach: 60,
    };
    const unclear = await trace(between);
    expect(unclear.items).toHaveLength(2);
    expect(unclear.selection).toBeUndefined();
    await trace({ action: 'select', id: 'sum', version: 2 });
    expect(await page.locator('#linked-trace > *').count()).toBeGreaterThan(0);
    await trace({ action: 'clear' });
    expect(await page.locator('#linked-trace > *').count()).toBe(0);
    expect((await trace({ action: 'at', x: 1500, y: 860, reach: 12 })).items).toEqual([]);
  });

  it.each([
    ['brace', 9_400],
    ['distribution', 10_400],
  ])('draws half a %s the same after a seek and in continuous play', async (_style, at) => {
    await seek(at);
    const jumped = await drawn();
    expect(jumped.paths.length).toBeGreaterThan(0);
    await seek(at - 250);
    await page.evaluate(async (time) => {
      const runtime = (window as never as PageRuntime).__wb;
      runtime.setPaused(false);
      runtime.syncClock('linked', time);
      runtime.setPaused(true);
      runtime.syncClock('linked', time);
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }, at);
    const played = await drawn();
    const settled = await (async () => {
      await seek(at);
      return drawn();
    })();
    expect(settled).toEqual(jumped);
    expect(played.paths.map(([d]) => d)).toEqual(jumped.paths.map(([d]) => d));
  });

  describe('a framed definition that wraps', () => {
    const definition: WhiteboardBridgeOp = {
      op: 'write',
      id: 'definition',
      text: 'إذا كانت الزاويتان متجاورتين على مستقيم، فإنهما\nمتكاملتان.',
      size: 40,
      x: 800,
      y: 200,
      anchor: 'middle',
      cue: cue('work'),
    };
    const frame = mark({
      id: 'frame',
      style: 'box',
      target: { id: 'definition' },
      cue: cue('work'),
    });
    const word = mark({
      id: 'word',
      style: 'box',
      target: { id: 'definition', text: 'متكاملتان' },
      cue: cue('work'),
    });
    beforeAll(() => open(small([definition, frame, word], [])), 30_000);
    afterAll(() => open(episode), 30_000);

    it('draws one outer frame around both Arabic lines and keeps word marks local', async () => {
      await seek(2_900);
      const lines = page.locator('[data-id="definition"] text');
      expect(await lines.count()).toBe(2);
      const paths = page.locator('[data-semantic-mark="frame"] path');
      expect(await paths.count()).toBe(1);
      const box = (await paths.boundingBox())!;
      for (const line of await lines.all()) {
        const ink = (await line.boundingBox())!;
        expect(box.x).toBeLessThan(ink.x);
        expect(box.y).toBeLessThan(ink.y);
        expect(box.x + box.width).toBeGreaterThan(ink.x + ink.width);
        expect(box.y + box.height).toBeGreaterThan(ink.y + ink.height);
      }
      const part = (await page.locator('[data-semantic-mark="word"] path').boundingBox())!;
      expect(part.width).toBeLessThan(box.width);
      expect(part.y).toBeGreaterThan(box.y);
    });
  });

  describe('an equation that is wider than its room', () => {
    const LEFT = 60;
    const WIDTH = 420;
    const first = '=1234x+5678y';
    const whole = first + '+9123z+4567w';
    const wide = small(
      [
        equation('from', '1234x', 900, 120),
        equation('long', first, LEFT, 300),
        grow('long', whole),
        equation('under', '=7', LEFT, 460),
        mark({ id: 'ring', cue: cue('work'), style: 'box', target: { id: 'long', math: '1234x' } }),
        mark({
          id: 'line',
          cue: cue('work'),
          style: 'arrow',
          persistence: 'temporary',
          target: { id: 'from' },
          to: { id: 'long', math: '1234x' },
        }),
        equation('last', '=8', 900, 460),
        equation('both', '=9', 900, 620),
      ],
      [
        { id: 'long', version: 1, sources: [{ target: { id: 'from' }, versions: [1] }] },
        {
          id: 'last',
          version: 1,
          sources: [{ target: { id: 'long', math: '1234x' }, versions: [2] }],
        },
        {
          id: 'both',
          version: 1,
          sources: ['1234x', '4567w'].map((math) => ({
            target: { id: 'long', math },
            versions: [2],
          })),
        },
      ],
      [
        { id: 'long', version: 1, left: LEFT, width: WIDTH },
        { id: 'long', version: 2, left: LEFT, width: WIDTH },
      ],
    );
    /** Where the equation stands, what shows of it, and where everything else stands. */
    const board = () =>
      page.evaluate(() => {
        const root = document.querySelector('#board') as SVGSVGElement;
        const scale = root.getScreenCTM()!.a;
        const left = root.getScreenCTM()!.e;
        const box = (node: Element) => {
          const { left: x, width } = node.getBoundingClientRect();
          return { x: (x - left) / scale, w: width / scale };
        };
        const slide = document.querySelector('[data-linked-window="long"] > g')!;
        const math = (id: string) => {
          const node = document.querySelector(`[data-id="${id}"] math`);
          return node ? box(node).x : null;
        };
        const marks = Object.fromEntries(
          [...document.querySelectorAll<SVGElement>('[data-semantic-mark]')].map((node) => [
            node.dataset.semanticMark,
            {
              ...box(node.querySelector('path')!),
              opacity: node.style.opacity,
            },
          ]),
        );
        return {
          pan: -Number(
            /translate\((-?[\d.]+)/.exec(slide.getAttribute('transform') ?? '')?.[1] ?? 0,
          ),
          rest: ['from', 'under'].map(math),
          marks,
          blocked: (window as never as PageRuntime).__wb.blockedMarks(),
          trace: [...document.querySelectorAll('#linked-trace > rect')].map(box),
        };
      });
    beforeAll(() => open(wide), 30_000);
    afterAll(() => open(episode), 30_000);

    it('follows the writing to its end, and nothing else moves', async () => {
      await seek(1_100);
      const start = await board();
      expect(start.pan).toBeCloseTo(0, 5);
      const pans: number[] = [];
      for (const ms of [2_200, 2_400, 2_600, 2_790]) {
        await seek(ms);
        const now = await board();
        pans.push(now.pan);
        expect(now.rest[0]).toBeCloseTo(start.rest[0]!, 1);
      }
      expect(pans).toEqual([...pans].sort((a, b) => a - b));
      expect(pans.at(-1)).toBeGreaterThan(40);
      await seek(3_600);
      const { items } = await trace({ action: 'list' });
      const long = items.filter((item: { id: string }) => item.id === 'long');
      for (const item of long) {
        expect(item.x).toBeGreaterThanOrEqual(LEFT - 1);
        expect(item.x + item.w).toBeLessThanOrEqual(LEFT + WIDTH + 1);
      }
    });

    it('brings a marked part into its room first, and carries the mark with it', async () => {
      await seek(3_600);
      const rest = await board();
      await seek(4_700);
      const marked = await board();
      expect(marked.pan).toBeLessThan(rest.pan - 20);
      const { ring } = marked.marks;
      expect(ring!.x).toBeGreaterThanOrEqual(LEFT - 9);
      expect(ring!.x + ring!.w).toBeLessThanOrEqual(LEFT + WIDTH + 9);
      // Back at rest the mark has moved by exactly as much as its equation.
      await seek(6_700);
      const after = await board();
      expect(after.pan).toBeCloseTo(rest.pan, 1);
      expect(ring!.x - after.marks.ring!.x).toBeCloseTo(after.pan - marked.pan, 0);
    });

    it('draws an arrow from other work to the part that shows', async () => {
      await seek(5_700);
      const { marks, blocked } = await board();
      expect(marks.line).toMatchObject({ opacity: '1' });
      expect(blocked).toEqual([]);
      expect(marks.line!.x).toBeGreaterThanOrEqual(LEFT - 9);
      expect(marks.line!.x).toBeLessThanOrEqual(LEFT + WIDTH + 9);
    });

    it('shows the source the student chose, when two of them do not fit together', async () => {
      await seek(7_900);
      const part = { id: 'both', version: 1 };
      const look = (index: number, of = part) => trace({ action: 'look', ...of, index });
      const picked = await trace({ action: 'select', ...part });
      expect(picked.selection.sources).toHaveLength(2);
      const first = await board();
      expect(first.pan).toBeCloseTo(0, 0);
      const { items } = await look(1);
      const second = await board();
      expect(second.pan).toBeGreaterThan(first.pan + 40);
      expect(items.length).toBeGreaterThan(1);
      const shown = second.trace.filter(({ x }) => x < LEFT + WIDTH);
      expect(shown).toHaveLength(1);
      expect(shown[0]!.x + shown[0]!.w).toBeLessThanOrEqual(LEFT + WIDTH + 9);
      // Nothing moves for a source that is not there, or for a part that is not the picked one.
      await look(7);
      await look(0, { id: 'last', version: 1 });
      await look(1);
      expect((await board()).pan).toBeCloseTo(second.pan, 1);
      await look(0);
      expect((await board()).pan).toBeCloseTo(first.pan, 0);
      await trace({ action: 'clear' });
    });

    it('is moved by the student alone, inside its own ink', async () => {
      await seek(6_900);
      const before = await board();
      const pan = (dx: number, y = 300) => trace({ action: 'pan', x: LEFT + 50, y, dx });
      await pan(-60);
      const moved = await board();
      expect(moved.pan).toBeCloseTo(before.pan - 60, 1);
      expect(moved.rest).toEqual(before.rest);
      await pan(-5_000 + 1_000);
      expect((await board()).pan).toBeCloseTo(0, 0);
      await pan(4_000);
      expect((await board()).pan).toBeCloseTo(before.pan, 0);
      // A drag on other work moves nothing.
      await pan(-60, 460 + 120);
      expect((await board()).pan).toBeCloseTo(before.pan, 0);
      // The lesson goes on with its own view.
      await pan(-60);
      await page.evaluate(() => {
        const runtime = (window as never as PageRuntime).__wb;
        runtime.setPaused(false);
        runtime.setPaused(true);
      });
      expect((await board()).pan).toBeCloseTo(before.pan, 0);
    });

    it('is moved by a touch on the page itself, sideways only', async () => {
      await seek(6_900);
      const before = await board();
      const drag = async (dx: number, dy: number) => {
        const at = await page.evaluate(
          ([x, y]) => {
            const root = document.querySelector('#board') as SVGSVGElement;
            const point = new DOMPoint(x, y).matrixTransform(root.getScreenCTM()!);
            return { x: point.x, y: point.y, scale: root.getScreenCTM()!.a };
          },
          [LEFT + 100, 320] as const,
        );
        await page.mouse.move(at.x, at.y);
        await page.mouse.down();
        await page.mouse.move(at.x + (dx / 2) * at.scale, at.y + (dy / 2) * at.scale);
        await page.mouse.move(at.x + dx * at.scale, at.y + dy * at.scale);
        await page.mouse.up();
        // A move after the finger is gone changes nothing.
        await page.mouse.move(at.x + 300, at.y);
        return (await board()).pan;
      };
      expect(await drag(4, 60)).toBeCloseTo(before.pan, 1);
      expect(await drag(60, 4)).toBeCloseTo(before.pan - 60, 0);
      expect(await drag(-600, 0)).toBeCloseTo(before.pan, 0);
    });

    it('stays while the lesson plays, and moves once its recording has ended', async () => {
      await seek(6_900);
      const before = await board();
      const at = (ms: number) =>
        page.evaluate((time) => {
          const runtime = (window as never as PageRuntime).__wb;
          runtime.setPaused(false);
          runtime.syncClock('linked', time);
        }, ms);
      const pan = () => trace({ action: 'pan', x: LEFT + 50, y: 300, dx: -60 });
      await at(5_000);
      const playing = await board();
      await pan();
      expect((await board()).pan).toBeGreaterThan(playing.pan - 40);
      await at(60_000);
      const ended = (await board()).pan;
      await pan();
      expect((await board()).pan).toBeCloseTo(ended - 60, 0);
      await page.evaluate(() => (window as never as PageRuntime).__wb.setPaused(true));
      await seek(6_900);
      expect((await board()).rest).toEqual(before.rest);
    });

    it('shows an asked source inside its room, and gives the view back', async () => {
      await seek(6_900);
      const before = await board();
      const { selection } = await trace({ action: 'select', id: 'last', version: 1 });
      const asked = await board();
      expect(asked.pan).toBeLessThan(before.pan - 20);
      const [source] = selection.sources;
      expect(source).toMatchObject({ id: 'long', label: '1234x', live: true });
      expect(source.x).toBeGreaterThanOrEqual(LEFT - 1);
      expect(source.x + source.w).toBeLessThanOrEqual(LEFT + WIDTH + 1);
      expect(asked.trace).toHaveLength(2);
      await trace({ action: 'clear' });
      expect((await board()).pan).toBeCloseTo(before.pan, 1);
      expect(errors).toEqual([]);
    });
  });

  describe('a table that is wider than the board', () => {
    type Side = 'left' | 'right';
    type Item = [op: WhiteboardBridgeOp, startMs: number, endMs: number, sentenceId?: string];
    const ROOM = { left: 100, width: 500 };
    const TOP = 200;
    const ROW = 80;
    const words = (r: number, c: number) =>
      c === 0 ? ['الاسم', 'صفّ', 'سطر'][r]! : r === 0 ? 'عمود' + c : `${r}${c}7`;
    const at = (sentenceId: string, text = 'هنا') => ({ sentenceId, text });
    /** A 3 by 5 table as the planner places it: ordinary ink with one group, and its entry. */
    const grid = ({
      id = 'grid',
      side = 'right' as Side,
      top = TOP,
      left = ROOM.left,
      widths = [200, 200, 200, 200, 200],
      room = ROOM.width as number | null,
      later = [] as string[],
      say = words,
    } = {}) => {
      const total = widths.reduce((sum, width) => sum + width, 0);
      const start = side === 'right' && room ? left + room - total : left;
      const before = (c: number) => widths.slice(0, c).reduce((sum, width) => sum + width, 0);
      const columns = widths.map((width, c) => ({
        left: side === 'right' ? start + total - before(c) - width : start + before(c),
        top,
        width,
      }));
      const ink = { groupId: id, color: 'ink', cue: at('work') };
      const line = (n: number, x1: number, y1: number, x2: number, y2: number) =>
        ({ op: 'line', id: `${id}_grid_${n}`, x1, y1, x2, y2, width: 2, ...ink }) as never;
      const frame = { op: 'rect', id, x: start, y: top, w: total, h: 3 * ROW, width: 2, ...ink };
      const lines: WhiteboardBridgeOp[] = [
        ...widths.slice(1).map((_, i) => {
          const x = side === 'right' ? columns[i]!.left : columns[i + 1]!.left;
          return line(i, x, top, x, top + 3 * ROW);
        }),
        ...[1, 2].map((r) =>
          line(widths.length - 2 + r, start, top + r * ROW, start + total, top + r * ROW),
        ),
      ];
      const cell = (r: number, c: number, cue: object = at('work')) =>
        ({
          op: 'write',
          id: `${id}_cell_${r}_${c}`,
          text: say(r, c),
          x: columns[c]!.left + columns[c]!.width / 2,
          y: top + (r + 0.5) * ROW - 32 * 0.65,
          size: 32,
          anchor: 'middle',
          ...ink,
          cue,
        }) as WhiteboardBridgeOp;
      const all = [0, 1, 2].flatMap((r) => widths.map((_, c) => [r, c] as const));
      return {
        cell,
        ops: [
          frame as never,
          ...lines,
          ...all.filter(([r, c]) => !later.includes(r + ':' + c)).map(([r, c]) => cell(r, c)),
        ] as WhiteboardBridgeOp[],
        table: {
          id,
          lines: lines.map((op) => (op as { id: string }).id),
          cells: all.map(([row, column]) => ({ id: `${id}_cell_${row}_${column}`, row, column })),
          columns,
          rowHeight: ROW,
          ...(room && { room: { left, width: room, side } }),
        } as Record<string, unknown>,
      };
    };
    /** Everything that stands from the start is out in the first half second. */
    const quick = (ops: WhiteboardBridgeOp[], sentenceId = 'work'): Item[] =>
      ops.map((op, i) => [op, i * 10, i * 10 + 9, sentenceId]);
    const lesson = (
      items: Item[],
      tables: unknown[],
      { links = [] as unknown[], tones = [] as unknown[], windows = [] as unknown[] } = {},
      sentences = ['work', 'marks'],
    ) =>
      ({
        episodeId: 'linked',
        program: {
          ...program,
          boardLinks: { v: 1, links },
          boardView: { ...program.boardView!, tones, windows, tables },
          steps: [
            {
              ...program.steps[0]!,
              sentences: sentences.map((id) => ({ id, text: 'هنا' })),
              ops: items.map(([op, , , id = 'work']) => ({
                ...op,
                cue: { ...(op.cue ?? at(id)), sentenceId: id },
              })),
            },
          ],
        },
        timeline: {
          entries: items.map(([, startMs, endMs, sentenceId = 'work'], opIndex) => ({
            kind: 'op',
            stepId: 'step',
            opIndex,
            sentenceId,
            startMs,
            endMs,
          })),
        },
      }) as unknown as WhiteboardBridgeEpisode;
    const beside = equation('beside', '5c', 900, 220);
    const under = equation('under', '=7', 120, 520);
    const go = (time: number, sentence = 'work') =>
      page.evaluate(
        async ([ms, id]) => {
          await (window as never as PageRuntime).__wb.seekTo('linked', id, ms);
        },
        [time, sentence] as const,
      );
    /** Where each piece stands and what of it is painted, in board units. */
    const board = () =>
      page.evaluate(() => {
        const matrix = (document.querySelector('#board') as SVGSVGElement).getScreenCTM()!;
        const box = (node: Element) => {
          const { left, top, width, height } = node.getBoundingClientRect();
          return {
            x: (left - matrix.e) / matrix.a,
            y: (top - matrix.f) / matrix.a,
            w: width / matrix.a,
            h: height / matrix.a,
          };
        };
        const painted = (id: string, x: number, y: number) =>
          document
            .elementsFromPoint(x * matrix.a + matrix.e, y * matrix.a + matrix.f)
            .some((node) => node.closest(`[data-id="${id}"]`));
        const cells: Record<string, { x: number; y: number; w: number; shows: boolean }> = {};
        for (const node of document.querySelectorAll('[data-id*="_cell_"]')) {
          const ink = node.querySelector('text, foreignObject');
          if (!ink || node.hasAttribute('data-semantic-mark')) continue;
          const { x, y, w, h } = box(ink);
          const id = node.getAttribute('data-id')!;
          cells[id] = { x, y, w, shows: painted(id, x + w / 2, y + h / 2) };
        }
        const round = (value: number) => Math.round(value * 10) / 10;
        const pans = [...document.querySelectorAll('[data-linked-table]')].map((pane) => ({
          id: pane.getAttribute('data-linked-table')!,
          pan: -Number(
            /translate\((-?[\d.]+)/.exec(pane.getAttribute('transform') ?? '')?.[1] ?? 0,
          ),
        }));
        return {
          pan: pans[0]?.pan ?? null,
          pans: Object.fromEntries(pans.map(({ id, pan }) => [id, pan])),
          // All pieces of one table stand together.
          together: pans.every(({ id, pan }) => pan === pans.find((one) => one.id === id)!.pan),
          cells,
          rest: ['beside', 'under'].map((id) => {
            const math = document.querySelector(`[data-id="${id}"] math`);
            return math && round(box(math).x);
          }),
          marks: Object.fromEntries(
            [...document.querySelectorAll<SVGElement>('[data-semantic-mark]')].map((node) => [
              node.dataset.semanticMark!,
              {
                opacity: node.style.opacity,
                progress: Number(node.dataset.markProgress),
                boxes: [...node.querySelectorAll('path')].map(box),
              },
            ]),
          ),
          laser: (() => {
            const dot = document.querySelector('#native-laser')!;
            return dot.getAttribute('visibility') === 'hidden'
              ? null
              : { x: Number(dot.getAttribute('cx')), y: Number(dot.getAttribute('cy')) };
          })(),
          trace: [...document.querySelectorAll('#linked-trace > rect')].map(box),
          ids: [...document.querySelectorAll('#board [data-id]')].map((node) =>
            node.getAttribute('data-id'),
          ),
          copies: [...document.querySelectorAll('[data-linked-repeat]')].map((node) => ({
            id: node.getAttribute('data-linked-repeat')!,
            boxes: [...node.children].map(box),
          })),
          blocked: (window as never as PageRuntime).__wb.blockedMarks(),
        };
      });
    type Board = Awaited<ReturnType<typeof board>>;
    const near = (a: Board, b: Board) => {
      expect(a.together).toBe(true);
      expect(a.pan).toBeCloseTo(b.pan!, 1);
      expect(Object.keys(a.cells)).toEqual(Object.keys(b.cells));
      for (const [id, cell] of Object.entries(a.cells)) {
        expect(cell.x).toBeCloseTo(b.cells[id]!.x, 0);
        expect([id, cell.shows]).toEqual([id, b.cells[id]!.shows]);
      }
      expect(Object.keys(a.marks)).toEqual(Object.keys(b.marks));
      for (const [id, mark] of Object.entries(a.marks)) {
        expect(mark.progress).toBeCloseTo(b.marks[id]!.progress, 1);
        expect(mark.boxes[0]!.x).toBeCloseTo(b.marks[id]!.boxes[0]!.x, 0);
      }
    };
    /** Plays from the start of `sentences` and reads the board at each given moment. */
    const play = async (moments: (readonly [ms: number, sentence: string])[]) => {
      const found: Board[] = [];
      let sentence = '';
      await page.evaluate(() => (window as never as PageRuntime).__wb.setPaused(false));
      for (const [ms, id] of moments) {
        await page.evaluate(
          async ([time, name, first]) => {
            const runtime = (window as never as PageRuntime).__wb as PageRuntime['__wb'] & {
              playSentence(episodeId: string, id: string, reduced: boolean): Promise<unknown>;
            };
            const frame = () => new Promise((done) => requestAnimationFrame(done));
            runtime.setPaused(false);
            const from = first ? 0 : Math.max(0, time - 700);
            for (let now = from; now < time; now += 90) {
              runtime.syncClock('linked', now);
              if (first && now === from)
                void runtime.playSentence('linked', name, false).catch(() => undefined);
              await frame();
            }
            runtime.syncClock('linked', time);
            runtime.setPaused(true);
            runtime.syncClock('linked', time);
            await frame();
            await frame();
          },
          [ms, id, id !== sentence] as const,
        );
        sentence = id;
        found.push(await board());
      }
      return found;
    };
    const pan = (dx: number, x = ROOM.left + 60, y = TOP + 40) =>
      trace({ action: 'pan', x, y, dx });
    const shown = ({ cells }: Board, row = 1, id = 'grid') =>
      [0, 1, 2, 3, 4].filter((c) => cells[`${id}_cell_${row}_${c}`]?.shows);
    const inRoom = (box: { x: number; w: number }) => {
      expect(box.x).toBeGreaterThanOrEqual(ROOM.left - 10);
      expect(box.x + box.w).toBeLessThanOrEqual(ROOM.left + ROOM.width + 10);
    };
    afterAll(() => open(episode), 30_000);

    describe.each(['right', 'left'] as Side[])('with its first column at the %s', (side) => {
      const { ops, cell, table } = grid({ side, later: ['1:4', '2:2'] });
      const far = { id: 'grid', members: ['grid_cell_1_4'] };
      const items: Item[] = [
        ...quick([beside, under, ...ops]),
        [cell(1, 4, at('work', 'الأخير')), 2_000, 2_600],
        [cell(2, 2, at('work', 'الثاني')), 4_000, 4_600],
        [mark({ id: 'ring', style: 'box', target: far }), 6_000, 7_000],
        [
          mark({
            id: 'column',
            style: 'box',
            target: { id: 'grid', members: ['grid'], column: 1, area: { x: 0, y: 0, w: 1, h: 1 } },
          }),
          8_000,
          9_000,
        ],
        [
          mark({
            id: 'row',
            style: 'box',
            target: { id: 'grid', members: ['grid'], row: 2, area: { x: 0, y: 0, w: 1, h: 1 } },
          }),
          10_000,
          11_000,
        ],
        [
          mark({
            id: 'line',
            style: 'arrow',
            persistence: 'temporary',
            target: { id: 'beside' },
            to: far,
          }),
          12_000,
          13_000,
        ],
        [{ op: 'laser', part: far, target: 'grid' } as never, 14_000, 16_000],
      ];
      beforeAll(() => open(lesson(items, [table])), 30_000);

      it('moves a table without a fixed heading and returns to its first cell', async () => {
        const movable = { ...table, room: { ...ROOM, side, scrollFirst: true } };
        try {
          await open(lesson(items, [movable]));
          await go(1_200);
          expect(shown(await board(), 0)).toContain(0);
          await go(7_500);
          const farCell = await board();
          expect(shown(farCell)).toContain(4);
          expect(shown(farCell)).not.toContain(0);
          inRoom(farCell.marks.ring!.boxes[0]!);
          await pan(side === 'right' ? 4_000 : -4_000);
          expect(shown(await board())).toContain(0);
          await go(1_200);
          await go(7_500);
          near(await board(), farCell);
        } finally {
          await open(lesson(items, [table]));
        }
      }, 30_000);

      it('shows the first column and its neighbours, and paints nothing beside its room', async () => {
        await go(1_200);
        const now = await board();
        expect(now.pan).toBeCloseTo(0, 5);
        expect(shown(now, 0)).toEqual([0, 1, 2]);
        expect(now.cells.grid_cell_0_4!.shows).toBe(false);
        const outside = await page.evaluate(
          ([x, y]) => {
            const matrix = (document.querySelector('#board') as SVGSVGElement).getScreenCTM()!;
            const list = document.elementsFromPoint(
              x * matrix.a + matrix.e,
              y * matrix.a + matrix.f,
            );
            return list.some((node) => node.closest('[data-id^="grid"]'));
          },
          [side === 'right' ? ROOM.left - 40 : ROOM.left + ROOM.width + 40, TOP + ROW] as const,
        );
        expect(outside).toBe(false);
      });

      it('brings a later cell into view before it is written, and stays there', async () => {
        await go(1_200);
        const rest = await board();
        await go(1_820);
        const coming = await board();
        await go(2_050);
        const there = await board();
        expect(Math.abs(coming.pan!)).toBeGreaterThan(5);
        expect(Math.abs(there.pan!)).toBeGreaterThan(Math.abs(coming.pan!) + 5);
        expect(shown(there, 0)).toContain(4);
        for (const ms of [2_700, 3_500]) {
          await go(ms);
          const later = await board();
          expect(later.pan).toBeCloseTo(there.pan!, 1);
          expect(shown(later)).toContain(4);
        }
        // Only the table moves, and the names of its rows stay.
        expect(there.rest).toEqual(rest.rest);
        for (const r of [0, 1, 2]) {
          const id = `grid_cell_${r}_0`;
          expect(there.cells[id]!.x).toBeCloseTo(rest.cells[id]!.x, 1);
          expect(there.cells[id]!.shows).toBe(true);
        }
        await go(4_700);
        expect(shown(await board(), 2)).toContain(2);
      });

      it('stands at the same place when it is played and when it is jumped to', async () => {
        const moments = [1_000, 1_800, 2_700, 3_500, 3_850, 5_000, 6_500, 8_500, 10_600].map(
          (ms) => [ms, 'work'] as const,
        );
        await go(0);
        const played = await play(moments);
        for (const [i, [ms]] of moments.entries()) {
          await go(ms);
          near(played[i]!, await board());
        }
        // In the middle of a cell: a jump leaves out plain words that are half written, as on
        // every board, and the table stands where it stood.
        await go(0);
        const [half] = await play([[2_300, 'work']]);
        await go(2_300);
        expect((await board()).pan).toBeCloseTo(half!.pan!, 1);
        expect(errors).toEqual([]);
      });

      it('measures the whole lesson as it would be shown', async () => {
        await go(1_200);
        const { lint, boxes } = await page.evaluate(() =>
          (
            (window as never as PageRuntime).__wb as never as {
              collectEvidence(id: string): {
                lint: { hard: unknown[] };
                boxes: { id: string; x: number; w: number }[];
              };
            }
          ).collectEvidence('linked'),
        );
        expect(lint.hard).toEqual([]);
        for (const box of boxes.filter(({ id }) => /^(grid|ring|column|row)/.test(id))) inRoom(box);
        // The shown board has not moved for it.
        expect((await board()).pan).toBeCloseTo(0, 5);
      });

      it('marks a cell, a column and a row exactly where they show', async () => {
        await go(7_500);
        const { marks, cells } = await board();
        const ring = marks.ring!.boxes[0]!;
        inRoom(ring);
        expect(cells.grid_cell_1_4!.shows).toBe(true);
        expect(ring.x).toBeLessThan(cells.grid_cell_1_4!.x);
        expect(ring.x + ring.w).toBeGreaterThan(cells.grid_cell_1_4!.x + 20);
        await go(9_500);
        const second = await board();
        const column = second.marks.column!.boxes[0]!;
        const moving = side === 'right' ? ROOM.left : ROOM.left + 200;
        expect(second.pan).toBeCloseTo(0, 0);
        expect(column.w).toBeCloseTo(200 + 14 + 4, -1);
        expect(column.x).toBeCloseTo((side === 'right' ? moving + 100 : moving) - 9, -1);
        expect(column.h).toBeCloseTo(3 * ROW + 14 + 4, -1);
        await go(11_500);
        const third = await board();
        const row = third.marks.row!.boxes[0]!;
        inRoom(row);
        expect(row.w).toBeGreaterThan(ROOM.width);
        expect(row.y).toBeCloseTo(TOP + 2 * ROW - 9, -1);
        // The whole mark of the far cell is still there, but its room does not show it now.
        const { grid_cell_1_4: last } = third.cells;
        expect(last!.shows).toBe(false);
      });

      it('points to a cell and draws a line to the part that shows', async () => {
        await go(12_500);
        const now = await board();
        expect(now.marks.line).toMatchObject({ opacity: '1' });
        expect(now.cells.grid_cell_1_4!.shows).toBe(true);
        expect(now.blocked).toEqual([]);
        await go(14_500);
        const { laser, cells } = await board();
        expect(cells.grid_cell_1_4!.shows).toBe(true);
        expect(laser!.x).toBeGreaterThan(cells.grid_cell_1_4!.x);
        expect(laser!.x).toBeLessThan(cells.grid_cell_1_4!.x + 80);
      });

      it('is moved by the student alone, from anywhere on it and inside its own ink', async () => {
        await go(7_500);
        const before = await board();
        const back = side === 'right' ? 1 : -1;
        await pan(back * 60);
        const moved = await board();
        expect(moved.pan).toBeCloseTo(before.pan! + back * 60, 1);
        expect(moved.together).toBe(true);
        expect(moved.rest).toEqual(before.rest);
        expect(moved.cells.grid_cell_1_0!.x).toBeCloseTo(before.cells.grid_cell_1_0!.x, 1);
        expect(moved.marks.ring!.boxes[0]!.x - before.marks.ring!.boxes[0]!.x).toBeCloseTo(
          back * -60,
          0,
        );
        await pan(back * 4_000);
        expect((await board()).pan).toBeCloseTo(0, 1);
        // Also from the column that stays, and never past the last column.
        await pan(back * -4_000, side === 'right' ? 560 : 140, TOP + 2 * ROW + 20);
        expect((await board()).pan).toBeCloseTo(back * -500, 1);
        // A drag beside or below it moves nothing.
        await pan(back * 60, ROOM.left + 60, 560);
        await pan(back * 60, 900, TOP + 40);
        expect((await board()).pan).toBeCloseTo(back * -500, 1);
        await page.evaluate(() => {
          const runtime = (window as never as PageRuntime).__wb;
          runtime.setPaused(false);
          runtime.setPaused(true);
        });
        expect((await board()).pan).toBeCloseTo(before.pan!, 0);
        expect(errors).toEqual([]);
      });

      it('is moved by a touch on the page itself, sideways only', async () => {
        await go(1_200);
        const drag = async (dx: number, dy: number) => {
          const from = await page.evaluate(
            ([x, y]) => {
              const root = document.querySelector('#board') as SVGSVGElement;
              const { x: left, y: top } = new DOMPoint(x, y).matrixTransform(root.getScreenCTM()!);
              return { left, top, scale: root.getScreenCTM()!.a };
            },
            [ROOM.left + 250, TOP + 120] as const,
          );
          await page.mouse.move(from.left, from.top);
          await page.mouse.down();
          await page.mouse.move(
            from.left + (dx / 2) * from.scale,
            from.top + (dy / 2) * from.scale,
          );
          await page.mouse.move(from.left + dx * from.scale, from.top + dy * from.scale);
          await page.mouse.up();
          return (await board()).pan!;
        };
        const out = side === 'right' ? 1 : -1;
        expect(await drag(4, 60)).toBeCloseTo(0, 1);
        expect(await drag(out * 80, 4)).toBeCloseTo(-out * 80, 0);
      });
    });

    it('moves at once with reduced motion', async () => {
      const { ops, cell, table } = grid({ later: ['1:4'] });
      await open(
        lesson([...quick(ops), [cell(1, 4, at('work', 'الأخير')), 2_000, 2_600]], [table]),
      );
      await page.evaluate(() =>
        (
          (window as never as PageRuntime).__wb as never as { setReducedMotion(on: boolean): void }
        ).setReducedMotion(true),
      );
      await go(1_900);
      expect((await board()).pan).toBeCloseTo(0, 5);
      await go(2_010);
      expect((await board()).pan).toBeCloseTo(-500, 1);
      expect(errors).toEqual([]);
    });

    it('keeps each table in its own room, and other work where it is', async () => {
      const one = grid({ later: ['1:4'] });
      const two = grid({ id: 'other', side: 'left', top: 560, left: 200, later: ['2:3'] });
      await open(
        lesson(
          [
            ...quick([beside, ...one.ops, ...two.ops]),
            [one.cell(1, 4, at('work', 'الأخير')), 2_000, 2_600],
            [two.cell(2, 3, at('work', 'الثالث')), 4_000, 4_600],
          ],
          [one.table, two.table],
        ),
      );
      await go(3_000);
      expect((await board()).pans.other).toBeCloseTo(0, 5);
      await go(5_000);
      const now = await board();
      expect(now.pans.grid).toBeCloseTo(-500, 1);
      expect(now.pans.other).toBeGreaterThan(100);
      expect(shown(now, 2, 'other')).toContain(3);
      await pan(-40, 420, 600);
      const moved = await board();
      expect(moved.pans.grid).toBeCloseTo(now.pans.grid!, 1);
      expect(moved.pans.other).toBeCloseTo(now.pans.other! - 40, 1);
      expect(errors).toEqual([]);
    });

    it('writes mathematics in a cell that comes into view, also after a jump', async () => {
      const say = (r: number, c: number) =>
        r === 1 && c === 4 ? '\\(x^2+3y=57\\)' : r === 2 && c === 0 ? 'قيمة \\(x\\)' : words(r, c);
      const { ops, cell, table } = grid({ later: ['1:4'], say });
      const math = { id: 'grid', members: ['grid_cell_1_4'], math: '3y' };
      await open(
        lesson(
          [
            ...quick(ops),
            [cell(1, 4, at('work', 'الأخير')), 2_000, 3_600],
            [mark({ id: 'ring', style: 'circle', target: math }), 5_000, 6_000],
          ],
          [table],
        ),
      );
      await go(0);
      const played = await play([
        [2_800, 'work'],
        [5_900, 'work'],
      ]);
      await go(2_800);
      const half = await board();
      near(played[0]!, half);
      expect(half.pan).toBeCloseTo(-500, 1);
      const written = await page.evaluate(() => {
        const node = document.querySelector('[data-id="grid_cell_1_4"] [data-wb-guided-revealed]')!;
        return Number(node.getAttribute('data-wb-guided-revealed'));
      });
      expect(written).toBeGreaterThan(0);
      await go(5_900);
      const marked = await board();
      near(played[1]!, marked);
      inRoom(marked.marks.ring!.boxes[0]!);
      expect(marked.cells.grid_cell_2_0!.shows).toBe(true);
      // The mark goes with its cell.
      await pan(100);
      const moved = await board();
      expect(moved.marks.ring!.boxes[0]!.x - marked.marks.ring!.boxes[0]!.x).toBeCloseTo(-100, 0);
      expect(errors).toEqual([]);
    });

    it('keeps the pen on what shows, also when several pieces are written at once', async () => {
      const { ops, cell, table } = grid({ later: ['1:4', '1:2'] });
      await open(
        lesson(
          [
            ...ops.map((op, i): Item => [op, i * 60, i * 60 + 55]),
            [cell(1, 4, at('work', 'الأخير')), 3_000, 4_000],
            // Other work at the same moment.
            [
              { op: 'write', id: 'aside', text: 'كلام آخر', x: 900, y: 600, size: 32 } as never,
              3_000,
              4_000,
            ],
          ],
          [table],
        ),
      );
      await go(0);
      const pens = await page.evaluate(async () => {
        const runtime = (window as never as PageRuntime).__wb as PageRuntime['__wb'] & {
          playSentence(episodeId: string, id: string, reduced: boolean): Promise<unknown>;
        };
        const found: { ms: number; x: number }[] = [];
        const pen = document.querySelector<SVGElement>('#pen')!;
        const seen = new MutationObserver(() => {
          const x = Number(/translate\((-?[\d.]+)/.exec(pen.getAttribute('transform') ?? '')?.[1]);
          if (pen.style.display !== 'none') found.push({ ms: now, x });
        });
        seen.observe(pen, { attributes: true });
        let now = 0;
        runtime.setPaused(false);
        runtime.syncClock('linked', 0);
        void runtime.playSentence('linked', 'work', false).catch(() => undefined);
        for (; now < 3_900; now += now < 2_400 ? 20 : 50) {
          runtime.syncClock('linked', now);
          await new Promise((done) => requestAnimationFrame(done));
        }
        runtime.setPaused(true);
        return found;
      });
      const [first, last] = [
        pens.filter(({ ms }) => ms < 2_500),
        pens.filter(({ ms }) => ms > 3_000),
      ];
      expect(first.length).toBeGreaterThan(20);
      for (const { x } of first) inRoom({ x, w: 0 });
      // The far cell now stands at the edge of the room, and the other work beside the table.
      expect(last.filter(({ x }) => (x < 100 || x > 300) && x < 760)).toEqual([]);
      // A jump that cuts both of them off is there at once.
      const started = Date.now();
      await go(3_950);
      expect(Date.now() - started).toBeLessThan(2_000);
      const now = await board();
      expect(now.ids).toHaveLength(ops.length);
      expect(errors).toEqual([]);
    });

    it('colours its cells, joins two of them, and lives beside a drawing to play with', async () => {
      const { ops, cell, table } = grid({ later: ['1:4', '2:4'] });
      const tones = [
        { id: 'grid_cell_1_4', version: 1, tone: 'a' },
        {
          id: 'grid_cell_2_4',
          version: 1,
          tone: 'b',
          part: { id: 'grid_cell_2_4', text: '24' },
        },
      ];
      const both = ['grid_cell_1_4', 'grid_cell_2_4'].map((id) => ({ id: 'grid', members: [id] }));
      await open(
        lesson(
          [
            ...quick([
              { op: 'widget', id: 'play', kind: 'supply-demand', params: {} } as never,
              ...ops,
              cell(1, 4),
              cell(2, 4),
            ]),
            [mark({ id: 'joined', style: 'brace', targets: both }), 2_000, 3_000],
            [
              mark({
                id: 'one',
                style: 'underline',
                target: { id: 'grid', members: ['grid_cell_1_4'] },
              }),
              4_000,
              5_000,
            ],
          ],
          [table],
          { tones },
        ),
      );
      const line = () =>
        page.evaluate(() => {
          const node = document.querySelector('[data-linked-tone]')!;
          const { left, right } = node.getBoundingClientRect();
          return { left, right, shows: node.getAttribute('visibility') };
        });
      await go(3_500);
      const joined = await board();
      expect(joined.pan).toBeCloseTo(-500, 1);
      expect(joined.marks.joined).toMatchObject({ opacity: '1', progress: 1 });
      expect(joined.blocked).toEqual([]);
      for (const box of joined.marks.joined!.boxes) inRoom(box);
      await go(5_500);
      const before = await board();
      const under = await line();
      expect(under.shows).toBe('visible');
      const colours = await page.evaluate(() =>
        ['[data-id="grid_cell_1_4"] text', '[data-semantic-mark="one"] path'].map((query) => {
          const node = document.querySelector(query)!;
          return node.getAttribute(query.endsWith('text') ? 'fill' : 'stroke');
        }),
      );
      expect(new Set(colours).size).toBe(1);
      await pan(80);
      const after = await board();
      expect((await line()).left - under.left).toBeCloseTo(-80, 0);
      for (const id of ['joined', 'one'])
        expect(after.marks[id]!.boxes[0]!.x - before.marks[id]!.boxes[0]!.x).toBeCloseTo(-80, 0);
      // Both cells are out of their room: nothing is drawn on what stands there now.
      await pan(420);
      expect((await board()).marks.joined!.opacity).toBe('0');
      expect(errors).toEqual([]);
    });

    it('takes new words, a move and an erase with everything it has', async () => {
      const { ops, table, cell } = grid({ later: ['2:4'] });
      const pieces = ops.map((op) => (op as { id: string }).id);
      const move = (target: string) =>
        ({ op: 'transform', kind: 'geometric', target, dx: 60, dy: 40 }) as WhiteboardBridgeOp;
      const moved = cell(2, 4, at('work', 'الأخير')) as { x: number; y: number };
      await open(
        lesson(
          [
            ...quick([under, ...ops]),
            [
              {
                op: 'transform',
                kind: 'representation',
                target: 'grid_cell_1_3',
                text: '999',
              } as never,
              2_000,
              2_600,
            ],
            ...pieces.map((id, i): Item => [move(id), 3_000 + i * 10, 3_009 + i * 10]),
            // What is written after a move already has its new place.
            [{ ...moved, x: moved.x + 60, y: moved.y + 40 } as never, 5_000, 5_600],
            [
              mark({
                id: 'column',
                style: 'box',
                target: {
                  id: 'grid',
                  members: ['grid'],
                  column: 0,
                  area: { x: 0, y: 0, w: 1, h: 1 },
                },
              }),
              6_000,
              6_800,
            ],
            [{ op: 'erase', ids: [...pieces, 'grid_cell_2_4', 'column'] } as never, 8_000, 8_400],
          ],
          [table],
        ),
      );
      await go(2_700);
      const fresh = await board();
      expect(shown(fresh)).toContain(3);
      await go(4_000);
      const after = await board();
      expect(after.together).toBe(true);
      expect(after.pan).toBeCloseTo(fresh.pan!, 1);
      expect(after.rest).toEqual(fresh.rest);
      for (const id of ['grid_cell_1_0', 'grid_cell_1_3']) {
        expect([id, after.cells[id]!.x]).toEqual([id, expect.closeTo(fresh.cells[id]!.x + 60, 0)]);
        expect(after.cells[id]!.y).toBeCloseTo(fresh.cells[id]!.y + 40, 0);
        expect(after.cells[id]!.shows).toBe(true);
      }
      await go(7_000);
      const last = await board();
      expect(shown(last, 2)).toContain(4);
      // Under each other in one column, though one came before the move and one after it.
      const centre = (id: string) => last.cells[id]!.x + last.cells[id]!.w / 2;
      expect(centre('grid_cell_2_4')).toBeCloseTo(centre('grid_cell_1_4'), 0);
      expect(last.marks.column!.boxes[0]!.x).toBeCloseTo(400 + 60 - 9, -1);
      await go(8_900);
      const gone = await board();
      expect(gone.ids).toEqual(['under']);
      await pan(-60);
      expect(errors).toEqual([]);
    });

    it('brings an asked cell into view and frames exactly what shows', async () => {
      const { ops, table } = grid();
      const source = (id: string) => ({ target: { id }, versions: [1] });
      await open(
        lesson(quick([...ops, beside, under]), [table], {
          links: [
            { id: 'beside', version: 1, sources: [source('grid_cell_1_4')] },
            {
              id: 'under',
              version: 1,
              sources: [source('grid_cell_1_1'), source('grid_cell_1_4')],
            },
            { id: 'grid_cell_2_4', version: 1, sources: [source('grid_cell_2_0')] },
          ],
        }),
      );
      await go(2_000);
      const { items } = await trace({ action: 'list' });
      const away = items.find(({ id }: { id: string }) => id === 'grid_cell_2_4');
      // Out of its room it keeps a place at the edge, for the keyboard.
      expect(away).toMatchObject({ w: 12 });
      inRoom(away);
      const { selection } = await trace({ action: 'select', id: 'beside', version: 1 });
      expect((await board()).pan).toBeCloseTo(-500, 1);
      expect(selection.sources).toMatchObject([{ id: 'grid_cell_1_4', label: '147', live: true }]);
      inRoom(selection.sources[0]);
      const { trace: frames } = await board();
      expect(frames).toHaveLength(2);
      await trace({ action: 'clear' });
      expect((await board()).pan).toBeCloseTo(0, 1);
      // Two sources that do not fit together: the student picks the one to see.
      await trace({ action: 'select', id: 'under', version: 1 });
      expect((await board()).pan).toBeCloseTo(0, 1);
      await trace({ action: 'look', id: 'under', version: 1, index: 1 });
      expect((await board()).pan).toBeCloseTo(-500, 1);
      await trace({ action: 'clear' });
      const show = (fields: object) =>
        trace({
          action: 'show',
          source: { target: { id: 'grid', members: ['grid_cell_1_3'], ...fields }, versions: [1] },
        });
      const { items: named } = await show({});
      expect(named).toMatchObject([{ label: '137' }]);
      expect(shown(await board())).toContain(3);
      await trace({ action: 'clear' });
      expect((await board()).pan).toBeCloseTo(0, 1);
      expect(errors).toEqual([]);
    });

    it('finds the words of one cell among several, also under the column that stays', async () => {
      const { ops, table } = grid();
      const row = [0, 1, 2, 3, 4].map((c) => `grid_cell_1_${c}`);
      const name = { id: 'grid', members: row, text: 'صفّ', occurrence: 1 };
      await open(
        lesson(
          [
            ...quick(ops),
            [
              mark({ id: 'far', style: 'box', target: { id: 'grid', members: [row[4]!] } }),
              2_000,
              3_000,
            ],
            [mark({ id: 'name', style: 'box', target: name }), 4_000, 5_000],
          ],
          [table],
        ),
      );
      await go(5_500);
      const now = await board();
      const { x, w } = now.marks.name!.boxes[0]!;
      expect(now.marks.name!.opacity).toBe('1');
      expect(x).toBeLessThan(now.cells.grid_cell_1_0!.x);
      expect(x + w).toBeGreaterThan(now.cells.grid_cell_1_0!.x + 10);
      expect(errors).toEqual([]);
    });

    it('brings the cell with the named words into view, not the first of its row', async () => {
      const say = (r: number, c: number) =>
        r === 2 && c === 3 ? 'ناتج\n\\(3y+1\\)' : r === 1 && c === 2 ? 'ثلاثة\nأيام' : words(r, c);
      const { ops, table } = grid({ say });
      const inRow = (r: number) => [0, 1, 2, 3, 4].map((c) => `grid_cell_${r}_${c}`);
      const box = (id: string, target: object) =>
        mark({ id, style: 'box', target: { id: 'grid', ...target } });
      await open(
        lesson(
          [
            ...quick([beside, ...ops]),
            [box('far', { members: inRow(1), text: '147' }), 1_000, 2_000],
            [box('wrapped', { members: inRow(1), text: 'ثلاثة أيام' }), 3_000, 4_000],
            [box('maths', { members: inRow(2), math: '3y' }), 5_000, 6_000],
            // The second 7 of the row stands in its second column with numbers.
            [box('second', { members: inRow(1), text: '7', occurrence: 3 }), 7_000, 8_000],
          ],
          [table],
          {
            links: [
              {
                id: 'beside',
                version: 1,
                sources: [
                  {
                    target: { id: 'grid', members: inRow(1), text: '147' },
                    versions: [1, 1, 1, 1, 1],
                  },
                ],
              },
            ],
          },
        ),
      );
      const seen = async (ms: number, id: string, cell: string) => {
        await go(ms);
        const { marks, cells } = await board();
        expect([id, marks[id]!.opacity, cells[cell]!.shows]).toEqual([id, '1', true]);
        const { x, w } = marks[id]!.boxes[0]!;
        expect(x + w).toBeGreaterThan(cells[cell]!.x);
        expect(x).toBeLessThan(cells[cell]!.x + cells[cell]!.w);
        inRoom({ x, w });
      };
      await seen(2_500, 'far', 'grid_cell_1_4');
      await seen(4_500, 'wrapped', 'grid_cell_1_2');
      await seen(6_500, 'maths', 'grid_cell_2_3');
      await seen(8_500, 'second', 'grid_cell_1_4');
      await go(600);
      expect((await board()).pan).toBeCloseTo(0, 5);
      await trace({ action: 'select', id: 'beside', version: 1 });
      expect(shown(await board())).toContain(4);
      expect((await board()).trace).toHaveLength(2);
      await trace({ action: 'clear' });
      expect(errors).toEqual([]);
    });

    it('stays where an earlier scene left it, and takes what a later one does to it', async () => {
      const { ops, cell, table } = grid({ later: ['1:4'] });
      const earlier = lesson(
        [...quick(ops), [cell(1, 4, at('work', 'الأخير')), 2_000, 2_600]],
        [table],
      );
      const later = lesson(
        [
          [equation('beside', '5c', 900, 220), 0, 500],
          [
            {
              op: 'transform',
              kind: 'representation',
              target: 'grid_cell_1_1',
              text: '555',
            } as never,
            2_000,
            2_600,
          ],
          [
            mark({ id: 'ring', style: 'box', target: { id: 'grid', members: ['grid_cell_2_4'] } }),
            4_000,
            5_000,
          ],
        ],
        [],
      );
      const named = (entry: WhiteboardBridgeEpisode, id: string) => ({
        ...entry,
        episodeId: id,
        program: { ...entry.program, episodeId: id },
      });
      await open(episode);
      await page.evaluate(
        async (items) => {
          const runtime = (window as never as PageRuntime).__wb;
          await runtime.loadEpisodes(items);
          runtime.setPaused(true);
        },
        [named(earlier, 'before'), named(later, 'linked')] as never,
      );
      // It stands at its last cell from the first look on, before any clock has come.
      expect((await board()).pan).toBeCloseTo(-500, 1);
      await go(1_000);
      expect((await board()).pan).toBeCloseTo(-500, 1);
      await go(3_000);
      const fresh = await board();
      expect(fresh.together).toBe(true);
      expect(shown(fresh)).toContain(1);
      await go(5_500);
      const marked = await board();
      expect(marked.pan).toBeCloseTo(-500, 1);
      expect(marked.cells.grid_cell_1_1!.shows).toBe(false);
      inRoom(marked.marks.ring!.boxes[0]!);
      expect(errors).toEqual([]);
    });

    describe('that stands in parts', () => {
      const PART = 3 * ROW + 40;
      const say = (r: number, c: number) => (r === 2 && c === 0 ? 'قيمة \\(x\\)' : words(r, c));
      // Two parts of three columns: the first column stands in both, and is written once.
      const { ops, table } = grid({ room: null, widths: [200, 200, 200], side: 'left', say });
      const lower = [1, 2].flatMap((n) =>
        [0, 1, 2].map((r) => {
          const column = { left: ROOM.left + 200 * n, width: 200 };
          return {
            op: 'write',
            id: `grid_cell_${r}_${n + 2}`,
            text: words(r, n + 2),
            x: column.left + 100,
            y: TOP + PART + (r + 0.5) * ROW - 32 * 0.65,
            size: 32,
            anchor: 'middle',
            groupId: 'grid',
            cue: at('work'),
          } as WhiteboardBridgeOp;
        }),
      );
      const again = ['grid', 'grid_grid_2', 'grid_grid_3', 0, 1, 2].map((id) => ({
        id: typeof id === 'number' ? `grid_cell_${id}_0` : id,
        dx: 0,
        dy: PART,
      }));
      const parts = {
        ...table,
        cells: [
          ...(table.cells as object[]),
          ...lower.map((op) => {
            const { id } = op as { id: string };
            return { id, row: Number(id.split('_')[2]), column: Number(id.split('_')[3]) };
          }),
        ],
        columns: [
          ...(table.columns as object[]),
          ...[1, 2].map((n) => ({ left: ROOM.left + 200 * n, top: TOP + PART, width: 200 })),
        ],
        repeats: again,
      };
      const pieces = [...ops, ...lower].map((op) => (op as { id: string }).id);
      const row = { id: 'grid', members: ['grid'], row: 1, area: { x: 0, y: 0, w: 1, h: 0.1 } };
      const column = { id: 'grid', members: ['grid'], column: 4, area: { x: 0, y: 0, w: 1, h: 1 } };
      beforeAll(
        () =>
          open(
            lesson(
              [
                [beside, 0, 9],
                ...[...ops, ...lower].map((op, i): Item => [op, 100 * i + 10, 100 * i + 90]),
                [mark({ id: 'row', style: 'box', target: row }), 4_000, 5_000],
                [mark({ id: 'column', style: 'box', target: column }), 5_000, 6_000],
                [
                  mark({ id: 'words', style: 'box', target: { id: 'grid', members: pieces } }),
                  6_000,
                  7_000,
                ],
                [
                  mark({
                    id: 'maths',
                    style: 'box',
                    target: { id: 'grid', members: ['grid_cell_2_0'], math: 'x' },
                  }),
                  7_000,
                  7_400,
                ],
                [{ op: 'erase', ids: ['row', 'column', 'words', 'maths'] } as never, 7_600, 7_700],
                ...pieces.map(
                  (target, i): Item => [
                    { op: 'transform', kind: 'geometric', target, dx: 50, dy: 20 } as never,
                    8_000 + i * 10,
                    8_009 + i * 10,
                  ],
                ),
                [{ op: 'erase', ids: pieces } as never, 9_000, 9_100],
              ],
              [parts],
              {
                links: [
                  {
                    id: 'grid_cell_1_0',
                    version: 1,
                    sources: [{ target: { id: 'beside' }, versions: [1] }],
                  },
                ],
              },
            ),
          ),
        30_000,
      );

      it('shows its frame and row names once more, each as soon as it is complete', async () => {
        await go(50);
        expect((await board()).copies).toEqual([]);
        const [first] = await play([[150, 'work']]);
        expect(first!.copies.map(({ id }) => id)).toEqual(['grid']);
        await go(3_000);
        const now = await board();
        expect(now.copies.map(({ id }) => id).sort()).toEqual(again.map(({ id }) => id).sort());
        for (const id of ['grid_cell_1_0', 'grid_cell_2_0']) {
          const [copy] = now.copies.find((item) => item.id === id)!.boxes;
          expect(copy!.x).toBeCloseTo(now.cells[id]!.x, 0);
          expect(copy!.y).toBeCloseTo(now.cells[id]!.y + PART, 0);
        }
        // It is a picture: no id, no second math part, and no other place for the original.
        expect(now.ids.filter((id) => id === 'grid_cell_2_0')).toHaveLength(1);
        expect(now.pan).toBeNull();
        const { items } = await trace({ action: 'list' });
        expect(items).toHaveLength(1);
        expect(items[0]).toMatchObject({ id: 'grid_cell_1_0', label: 'صفّ' });
        expect(items[0].h).toBeLessThan(ROW);
        const tap = { x: items[0].x + 10, y: items[0].y + PART + 10, reach: 12 };
        const { selection } = await trace({ action: 'at', ...tap });
        expect(selection).toMatchObject({ id: 'grid_cell_1_0', y: items[0].y });
        await trace({ action: 'clear' });
      });

      it('marks a row in every part, and a column in its own', async () => {
        await go(6_900);
        const { marks } = await board();
        expect(marks.row!.boxes.map(({ y }) => Math.round(y))).toEqual([
          expect.closeTo(TOP + ROW - 9, -1),
          expect.closeTo(TOP + ROW + PART - 9, -1),
        ]);
        for (const { x, w, h } of marks.row!.boxes) {
          expect(x).toBeCloseTo(ROOM.left - 9, -1);
          expect(w).toBeCloseTo(600 + 18, -1);
          expect(h).toBeCloseTo(ROW + 18, -1);
        }
        expect(marks.column!.boxes).toHaveLength(1);
        expect(marks.column!.boxes[0]!.x).toBeCloseTo(ROOM.left + 400 - 9, -1);
        expect(marks.column!.boxes[0]!.y).toBeCloseTo(TOP + PART - 9, -1);
        expect(marks.words!.boxes[0]!.h).toBeCloseTo(PART + 3 * ROW + 18, -1);
        // The repeated words are no second place of the original.
        await go(7_500);
        const { marks: last, cells } = await board();
        expect(last.maths!.boxes).toHaveLength(1);
        expect(last.maths!.boxes[0]!.y).toBeLessThan(cells.grid_cell_2_0!.y + ROW);
        const hard = await page.evaluate(
          () =>
            (
              (window as never as PageRuntime).__wb as never as {
                collectEvidence(id: string): { lint: { hard: unknown[] } };
              }
            ).collectEvidence('linked').lint.hard,
        );
        expect(hard).toEqual([]);
      });

      it('takes its repeats along when it moves, and away when it is erased', async () => {
        await go(3_000);
        const before = await board();
        await go(8_800);
        const after = await board();
        for (const { id, boxes } of before.copies) {
          const [now] = after.copies.find((item) => item.id === id)!.boxes;
          expect(now!.x).toBeCloseTo(boxes[0]!.x + 50, 0);
          expect(now!.y).toBeCloseTo(boxes[0]!.y + 20, 0);
        }
        await go(9_500);
        const gone = await board();
        expect(gone.copies).toEqual([]);
        expect(gone.ids).toEqual(['beside']);
        expect(errors).toEqual([]);
      });
    });

    it('measures a plain table by its own columns, whatever share the main board had', async () => {
      const { ops, table } = grid({ room: null, side: 'left', widths: [300, 120, 180] });
      const target = (fields: object) => ({ id: 'grid', members: ['grid'], ...fields });
      await open(
        lesson(
          [
            ...quick(ops),
            [
              mark({
                id: 'column',
                style: 'box',
                target: target({ column: 1, area: { x: 0.1, y: 0, w: 0.2, h: 1 } }),
              }),
              1_000,
              2_000,
            ],
            [
              mark({
                id: 'cell',
                style: 'box',
                target: target({ row: 2, column: 2, area: { x: 0, y: 0, w: 0.3, h: 0.2 } }),
              }),
              2_000,
              3_000,
            ],
          ],
          [table],
        ),
      );
      await go(3_500);
      const { marks } = await board();
      const box = (x: number, y: number, w: number, h: number) =>
        Object.fromEntries(
          Object.entries({ x: x - 9, y: y - 9, w: w + 18, h: h + 18 }).map(([key, value]) => [
            key,
            expect.closeTo(value, -1),
          ]),
        );
      expect(marks.column!.boxes).toEqual([box(ROOM.left + 300, TOP, 120, 3 * ROW)]);
      expect(marks.cell!.boxes).toEqual([box(ROOM.left + 420, TOP + 2 * ROW, 180, ROW)]);
      expect(errors).toEqual([]);
    });

    describe('in a lesson with several recordings', () => {
      const long = '=1234x+5678y+9123z+4567w';
      const { ops, cell, table } = grid({ later: ['1:4', '2:1'] });
      const ring = mark({
        id: 'ring',
        style: 'box',
        target: { id: 'long', math: '1234x' },
      });
      // Every recording starts at zero, so the same milliseconds come again.
      const items: Item[] = [
        ...quick([equation('long', long, 700, 520), beside, ...ops], 'one'),
        [ring, 1_000, 2_000, 'one'],
        [cell(1, 4, at('one', 'الأخير')), 3_000, 3_600, 'one'],
        [cell(2, 1, at('two', 'الثاني')), 5_000, 5_600, 'two'],
        [equation('under', '=7', 120, 520), 6_000, 6_600, 'two'],
        [
          {
            op: 'laser',
            part: { id: 'grid', members: ['grid_cell_1_4'] },
            target: 'grid',
          } as never,
          1_000,
          2_000,
          'three',
        ],
      ];
      const windows = [{ id: 'long', version: 1, left: 700, width: 420 }];
      const equationPan = () =>
        page.evaluate(() => {
          const slide = document.querySelector('[data-linked-window="long"] > g')!;
          return -Number(
            /translate\((-?[\d.]+)/.exec(slide.getAttribute('transform') ?? '')?.[1] ?? 0,
          );
        });
      beforeAll(() => open(lesson(items, [table], { windows }, ['one', 'two', 'three'])), 30_000);

      it('keeps what an earlier recording did, and lets nothing of it come again', async () => {
        await go(1_500, 'one');
        const marked = await equationPan();
        await go(4_000, 'one');
        const rest = await equationPan();
        expect(marked).toBeLessThan(rest - 20);
        const written = await board();
        expect(written.pan).toBeCloseTo(-500, 1);
        await go(1_500, 'two');
        expect(await equationPan()).toBeCloseTo(rest, 1);
        expect((await board()).pan).toBeCloseTo(-500, 1);
        await go(5_700, 'two');
        const near = await board();
        expect(near.pan).toBeGreaterThan(-499);
        expect(shown(near, 2)).toContain(1);
        await go(500, 'three');
        expect((await board()).pan).toBeCloseTo(near.pan!, 1);
        await go(1_500, 'three');
        expect((await board()).pan).toBeCloseTo(-500, 1);
      });

      it('can be moved once its own recording has ended, however long the others are', async () => {
        await go(1_500, 'three');
        const at = (ms: number) =>
          page.evaluate((time) => {
            const runtime = (window as never as PageRuntime).__wb;
            runtime.setPaused(false);
            runtime.syncClock('linked', time);
          }, ms);
        await at(1_600);
        await pan(80);
        expect((await board()).pan).toBeCloseTo(-500, 1);
        await at(2_600);
        await pan(80);
        expect((await board()).pan).toBeCloseTo(-420, 1);
        await page.evaluate(() => (window as never as PageRuntime).__wb.setPaused(true));
      });

      it('stands the same when it is played from one into the next', async () => {
        const moments = [
          [1_500, 'one'],
          [4_000, 'one'],
          [1_500, 'two'],
          [5_700, 'two'],
          [7_000, 'two'],
          [1_500, 'three'],
        ] as const;
        await go(0, 'one');
        const played = await play([...moments]);
        const pans: number[] = [];
        for (const [i, [ms, id]] of moments.entries()) {
          await go(ms, id);
          near(played[i]!, await board());
          pans.push(await equationPan());
        }
        expect(pans[2]).toBeCloseTo(pans[1]!, 1);
        // The dot of the last recording is the only one.
        expect(played.map(({ laser }) => laser !== null)).toEqual([
          false,
          false,
          false,
          false,
          false,
          true,
        ]);
        expect(errors).toEqual([]);
      });
    });
  });

  it('draws the same work on a narrow board', async () => {
    const narrow = {
      ...episode,
      program: {
        ...program,
        boardView: { ...program.boardView!, width: 760, height: 920 },
        steps: program.steps.map((step) => ({
          ...step,
          ops: step.ops.map((op) => ('x' in op ? { ...op, x: op.id === 'right' ? 460 : 60 } : op)),
        })),
      },
    } as WhiteboardBridgeEpisode;
    await open(narrow);
    await seek(10_900);
    const box = await page.evaluate(() => {
      const board = document.querySelector('#board') as SVGSVGElement;
      const { x, width } = (board as SVGGraphicsElement).getBBox();
      return { view: board.getAttribute('viewBox'), right: x + width };
    });
    expect(box.view).toMatch(/^0 \S+ 760 /);
    expect(
      (await trace({ action: 'select', id: 'sum', version: 3 })).selection.sources,
    ).toMatchObject([{ id: 'right', live: true }]);
    expect(errors).toEqual([]);
  });
});
