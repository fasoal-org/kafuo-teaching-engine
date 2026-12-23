import { expect, it } from 'vitest';
import { chromium } from '@playwright/test';
import { buildDocument } from '../scripts/build-document.mjs';
import {
  whiteboardHostMessage,
  type WhiteboardBridgeEpisode,
  type WhiteboardBridgeOp,
  type WhiteboardHostMessage,
  type WhiteboardRuntimeMessage,
} from '../src/host-protocol';
import { whiteboardTextLayout } from '../src/ext/cues';
import { whiteboardTransformReplacement } from '../src/ext/transform';

function episode(sentences: [string, WhiteboardBridgeOp[]][]): WhiteboardBridgeEpisode {
  return {
    episodeId: 'native',
    program: {
      episodeId: 'native',
      title: 'Native board',
      lang: 'ar',
      steps: sentences.map(([id, ops]) => ({
        id: 'step-' + id,
        title: id,
        say: id,
        sentences: [{ id, text: id }],
        ops,
      })),
    },
  };
}

function sentence(sentenceId: string) {
  return whiteboardHostMessage('sentence', {
    episodeId: 'native',
    sentenceId,
    episodeTimeMs: 0,
  });
}

it.each([
  ['الكلمة ١٢', 'rtl'],
  ['x=12 ثم الكلمة', 'ltr'],
  ['١٢٣', 'ltr'],
  ['x=12 only', undefined],
])('chooses an Arabic face and first-strong direction for %s', (text, direction) => {
  const layout = whiteboardTextLayout(text, 'fallback');
  expect(layout?.direction).toBe(direction);
  if (direction) expect(layout?.font).toContain('Playpen Sans Arabic');
  else expect(layout).toBeNull();
});

it('preserves authored identity, coordinate and style when replacing a form', () => {
  expect(
    whiteboardTransformReplacement(
      { op: 'transform', target: 'source', kind: 'equivalence', latex: 'x=1' },
      {
        id: 'source',
        groupId: 'wbg_1',
        box: { x: 0, y: 0, w: 10, h: 10 },
        x: 120,
        y: 140,
        size: 42,
        color: 'red',
        anchor: 'middle',
      },
    ),
  ).toEqual({
    op: 'equation',
    id: 'source',
    groupId: 'wbg_1',
    latex: 'x=1',
    x: 120,
    y: 140,
    size: 42,
    color: 'red',
    anchor: 'middle',
  });
});

const browserTest = it.runIf(process.env.WHITEBOARD_RTL_BROWSER === '1');

browserTest.each([false, true])(
  'keeps the pen on Arabic and mixed reading edges (increasing SVG offsets: %s)',
  async (increasingOffsets) => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const requests: string[] = [];
      page.on('request', (request) => requests.push(request.url()));
      await page.route('**/*', (route) => route.abort());
      await page.setContent(buildDocument({ rtlLayout: true }).html);
      const trace = await page.evaluate(
        async (messages) => {
          if (messages.increasingOffsets) {
            // iOS WebKit can return LTR offsets for correctly shaped Arabic.
            const proto = SVGTextContentElement.prototype;
            proto.getStartPositionOfChar = (i) => new DOMPoint(i * 10, 0);
            proto.getEndPositionOfChar = (i) => new DOMPoint((i + 1) * 10, 0);
          }
          const local = window as unknown as {
            __kafuoWhiteboardReceive: (cmd: WhiteboardHostMessage) => Promise<void>;
            KafuoWhiteboard: { postMessage: (data: string) => void };
            rtlFrame: () => Promise<void>;
          };
          const replies: WhiteboardRuntimeMessage[] = [];
          local.KafuoWhiteboard = { postMessage: (data) => replies.push(JSON.parse(data)) };
          await local.__kafuoWhiteboardReceive(messages.load);
          const frames: { id: string; x: number; activeEdges: number[] }[] = [];
          local.rtlFrame = async () => {
            const active = document.querySelector('#layer > g:last-child [clip-path]');
            const clipId = active?.getAttribute('clip-path')?.slice(5, -1);
            const id = active?.parentElement?.getAttribute('data-id');
            const x = Number(
              document
                .querySelector('#pen')
                ?.getAttribute('transform')
                ?.match(/translate\(([^,]+)/)?.[1],
            );
            const edges = clipId
              ? [...(document.getElementById(clipId)?.querySelectorAll('rect') ?? [])]
              : [];
            const activeEdges = edges.flatMap((rect) => {
              const left = Number(rect.getAttribute('x'));
              return [left, left + Number(rect.getAttribute('width'))];
            });
            if (id && Number.isFinite(x)) frames.push({ id, x, activeEdges });
          };
          window.eval('CAP={dt:80,frame:window.rtlFrame}');
          try {
            await local.__kafuoWhiteboardReceive(messages.sentence);
          } finally {
            window.eval('CAP=null');
          }
          const properties = (id: string) => {
            const element = document.querySelector<SVGTextElement>('[data-id="' + id + '"] text')!;
            const box = element.getBBox();
            return {
              direction: element.getAttribute('direction'),
              font: element.getAttribute('font-family'),
              anchor: element.getAttribute('text-anchor'),
              left: box.x,
              right: box.x + box.width,
              count: element.getNumberOfChars(),
            };
          };
          return {
            painted: replies.some(({ kind }) => kind === 'painted'),
            arabic: properties('arabic'),
            mixed: properties('mixed'),
            frames,
            font: document.fonts.check('400 40px "Playpen Sans Arabic"', 'العربية ١٢٣'),
            fraction: !!document.querySelector('[data-id="eq"] math mfrac'),
            exponent: !!document.querySelector('[data-id="eq"] math msup'),
          };
        },
        {
          increasingOffsets,
          load: whiteboardHostMessage('load', {
            episodes: [
              episode([
                [
                  'intro',
                  [
                    {
                      op: 'write',
                      id: 'arabic',
                      text: 'نكتب الناتج',
                      x: 600,
                      y: 80,
                      anchor: 'start',
                    },
                    {
                      op: 'write',
                      id: 'mixed',
                      text: 'الناتج x12 = ١٢',
                      x: 300,
                      y: 200,
                      anchor: 'end',
                    },
                    {
                      op: 'equation',
                      id: 'eq',
                      x: 800,
                      y: 300,
                      latex: '\\frac{x^2}{3}',
                      anchor: 'end',
                    },
                  ],
                ],
              ]),
            ],
          }),
          sentence: sentence('intro'),
        },
      );

      expect(trace).toMatchObject({ painted: true, font: true, fraction: true, exponent: true });
      expect(trace.arabic.direction).toBe('rtl');
      expect(trace.arabic.font).toContain('Playpen Sans Arabic');
      expect(trace.arabic.right).toBeCloseTo(600, 0);
      expect(trace.mixed).toMatchObject({ direction: 'rtl', anchor: 'end' });
      expect(trace.mixed.left).toBeCloseTo(300, 0);
      const forId = (id: string) => trace.frames.filter((frame) => frame.id === id);
      const [arabic, mixed, equation] = ['arabic', 'mixed', 'eq'].map(forId);
      expect(arabic!.length).toBeGreaterThan(3);
      expect(arabic![0]!.x).toBeGreaterThan(arabic!.at(-1)!.x);
      expect(arabic!.every((frame, i) => i === 0 || frame.x <= arabic![i - 1]!.x)).toBe(true);
      expect(mixed!.some((frame, i) => i > 0 && frame.x < mixed![i - 1]!.x)).toBe(true);
      expect(mixed!.some((frame, index) => index > 0 && frame.x > mixed![index - 1]!.x)).toBe(true);
      expect(equation!.length).toBeGreaterThan(2);
      for (const frame of [...arabic!, ...mixed!]) {
        expect(frame.activeEdges.some((edge) => Math.abs(edge - frame.x) < 0.01)).toBe(true);
      }
      expect(requests).toHaveLength(0);
    } finally {
      await browser.close();
    }
  },
  20_000,
);

browserTest(
  'uses the delivered media window for a short equation reveal',
  async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.route('**/*', (route) => route.abort());
      await page.setContent(buildDocument({ rtlLayout: true }).html);
      const formula = episode([
        ['formula', [{ op: 'equation', id: 'short', x: 200, y: 100, latex: 'x' }]],
      ]);
      formula.timeline = {
        entries: [
          {
            kind: 'op',
            stepId: 'step-formula',
            opIndex: 0,
            sentenceId: 'formula',
            startMs: 150,
            endMs: 650,
          },
        ],
      };
      const measured = await page.evaluate(
        async ({ load, command }) => {
          const send = (
            window as unknown as {
              __kafuoWhiteboardReceive: (message: WhiteboardHostMessage) => Promise<void>;
            }
          ).__kafuoWhiteboardReceive;
          await send(load);
          let start = -1;
          let end = -1;
          const origin = performance.now();
          const elapsed = () => performance.now() - origin;
          const observer = new MutationObserver(() => {
            const ink = document.querySelector('[data-id="short"] foreignObject');
            if (!ink) return;
            if (start < 0) start = elapsed();
            if (!ink.hasAttribute('clip-path')) end = elapsed();
          });
          observer.observe(document.querySelector('#layer')!, {
            attributes: true,
            childList: true,
            subtree: true,
          });
          try {
            await send(command);
            return { start, end };
          } finally {
            observer.disconnect();
          }
        },
        {
          load: whiteboardHostMessage('load', { episodes: [formula] }),
          command: sentence('formula'),
        },
      );
      expect(measured.start).toBeGreaterThanOrEqual(140);
      expect(measured.start).toBeLessThan(225);
      expect(measured.end).toBeGreaterThan(550);
      expect(measured.end).toBeLessThan(720);
    } finally {
      await browser.close();
    }
  },
  20_000,
);

browserTest(
  'keeps extension state and ink aligned across transforms, references, raster and erase',
  async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const requests: string[] = [];
      page.on('request', (request) => requests.push(request.url()));
      await page.route('**/*', (route) => route.abort());
      await page.setContent(buildDocument({ rtlLayout: true }).html);
      const load = whiteboardHostMessage('load', {
        episodes: [
          episode([
            [
              'first',
              [
                { op: 'write', id: 'source', text: 'س', x: 100, y: 100, groupId: 'wbg_1' },
                {
                  op: 'table',
                  id: 'grid',
                  x: 500,
                  y: 150,
                  rows: [
                    ['س', 'x'],
                    ['٢', '2'],
                  ],
                },
                { op: 'connector', id: 'edge', from: 'source', to: 'grid', arrow: true },
              ],
            ],
            [
              'move',
              [
                { op: 'transform', target: 'source', kind: 'geometric', dy: 1400 },
                { op: 'transform', target: 'source', kind: 'equivalence', latex: 'x^2' },
                { op: 'refer', ids: ['source', 'grid'] },
              ],
            ],
            [
              'raster',
              [
                {
                  op: 'image',
                  id: 'diagram',
                  x: 120,
                  y: 400,
                  w: 100,
                  h: 100,
                  src: 'protected-ref',
                  alt: 'diagram',
                },
              ],
            ],
            ['last', [{ op: 'erase', ids: ['source'] }]],
          ]),
        ],
      });
      const result = await page.evaluate(
        async ({ load, commands }) => {
          const local = window as unknown as {
            __kafuoWhiteboardReceive: (cmd: WhiteboardHostMessage) => Promise<void>;
            KafuoWhiteboard: { postMessage: (data: string) => void };
            __wb: {
              setRasterResolver: (
                resolver: (ref: string) =>
                  | {
                      mime: 'image/png';
                      bytes: Uint8Array;
                    }
                  | undefined,
              ) => void;
            };
          };
          const replies: WhiteboardRuntimeMessage[] = [];
          local.KafuoWhiteboard = { postMessage: (data) => replies.push(JSON.parse(data)) };
          const send = local.__kafuoWhiteboardReceive;
          local.__wb.setRasterResolver((ref) =>
            ref === 'protected-ref'
              ? {
                  mime: 'image/png',
                  bytes: Uint8Array.from(
                    atob(
                      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGOQ97/xHwAEHQJGOJWcdgAAAABJRU5ErkJggg==',
                    ),
                    (value) => value.charCodeAt(0),
                  ),
                }
              : undefined,
          );
          await send(load);
          await send(commands.motion);
          await send(commands.first);
          const edge = () => document.querySelector('[data-id="edge"] path')?.getAttribute('d');
          const originalEdge = edge();
          const cells = [...document.querySelectorAll('[data-id="grid"] text')].map(
            (node) => node.textContent,
          );
          await send(commands.move);
          const movedEdge = edge();
          await send(commands.state);
          const state = replies.find(({ kind }) => kind === 'state');
          await send(commands.raster);
          const image = document.querySelector('[data-id="diagram"] image');
          const raster = image?.getAttribute('href');
          const alternative = image?.getAttribute('aria-label');
          const decoded = new Image();
          decoded.src = raster ?? '';
          await decoded.decode();
          const rasterSize = [decoded.naturalWidth, decoded.naturalHeight];
          await send(commands.last);
          const remaining = [...document.querySelectorAll('#layer > g')].map((node) =>
            node.getAttribute('data-id'),
          );
          await send(load);
          await send(commands.first);
          await send(commands.move);
          await send(commands.raster);
          const failed = replies.at(-1);
          return {
            originalEdge,
            movedEdge,
            cells,
            state,
            raster,
            rasterSize,
            alternative,
            remaining,
            failed,
            missing: !document.querySelector('[data-id="diagram"]'),
          };
        },
        {
          load,
          commands: {
            motion: whiteboardHostMessage('motion', { reduced: true }),
            first: sentence('first'),
            move: sentence('move'),
            state: whiteboardHostMessage('request-state', { requestId: 'observed' }),
            raster: sentence('raster'),
            last: sentence('last'),
          },
        },
      );
      expect(result.cells).toEqual(['س', 'x', '٢', '2']);
      expect(result.originalEdge).toMatch(/^M .* L /);
      expect(result.movedEdge).toMatch(/^M .* L /);
      expect(result.movedEdge).not.toBe(result.originalEdge);
      expect(result.state).toMatchObject({
        state: {
          objects: expect.arrayContaining([
            expect.objectContaining({
              id: 'source',
              type: 'equation',
              groupId: 'wbg_1',
            }),
          ]),
        },
      });
      expect(result.raster).toMatch(/^data:image\/png;base64,/);
      expect(result.rasterSize).toEqual([1, 1]);
      expect(result.alternative).toBe('diagram');
      expect(result.remaining).toEqual(['grid', 'diagram']);
      expect(result.failed).toMatchObject({ kind: 'error', code: 'sentence_failed' });
      expect(result.missing).toBe(true);
      expect(requests).toHaveLength(0);
    } finally {
      await browser.close();
    }
  },
  20_000,
);

it('paints Arabic table columns from the right and keeps each value under its header', async () => {
  const { drawWhiteboardTable } = await import('../src/ext/table');
  const positions = new Map<string, number>();
  drawWhiteboardTable(
    {
      id: 't',
      op: 'table',
      x: 0,
      y: 0,
      rows: [
        ['البيان', 'السبب'],
        ['A', 'B'],
      ],
    },
    {
      write(value: string) {
        return {
          dataset: {},
          setAttribute(name: string, v: string) {
            if (name === 'x') positions.set(value, Number(v));
          },
          getBBox: () => ({ width: 30 }),
        };
      },
      stroke() {},
    } as unknown as Parameters<typeof drawWhiteboardTable>[1],
  );
  expect(positions.get('البيان')).toBeGreaterThan(positions.get('السبب')!);
  expect(positions.get('A')).toBe(positions.get('البيان'));
  expect(positions.get('B')).toBe(positions.get('السبب'));
});

browserTest(
  'uses smaller side margins on phones without changing desktop spacing',
  async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ offline: true });
      await page.setContent(buildDocument({ rtlLayout: true }).html);
      for (const [width, padding] of [
        [390, '8px'],
        [1080, '28px'],
      ] as const) {
        await page.setViewportSize({ width, height: 500 });
        const margins = await page.locator('#wrap').evaluate((el) => {
          const css = getComputedStyle(el);
          return [css.paddingLeft, css.paddingRight];
        });
        expect(margins).toEqual([padding, padding]);
      }
    } finally {
      await browser.close();
    }
  },
  30000,
);

it('expands a measured Arabic callout without changing the stored ops or geometry', async () => {
  const { fitWhiteboardFrames } = await import('../src/ext/frames');
  const frame = { op: 'rect', x: 130, y: 100, w: 1340, h: 150 };
  const text = { op: 'write', x: 800, y: 120, anchor: 'middle', text: 'نظرية الزاوية الثالثة' };
  const measure = () => ({ x: 75, y: 110, width: 1450, height: 136 });
  const fitted = fitWhiteboardFrames([frame, text], measure);
  expect(fitted[0]).toEqual({ ...frame, x: 59, w: 1482, h: 156 });
  expect(fitted[1]).toBe(text);
  expect(frame.w).toBe(1340);
  expect(fitWhiteboardFrames(fitted, measure)).toEqual(fitted);
  const grouped = { ...frame, groupId: 'diagram' };
  expect(fitWhiteboardFrames([grouped, text], measure)[0]).toBe(grouped);
});
