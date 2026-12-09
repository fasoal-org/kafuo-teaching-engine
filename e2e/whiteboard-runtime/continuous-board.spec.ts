import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  whiteboardHostMessage,
  type WhiteboardBridgeEpisode,
  type WhiteboardHostMessage,
  type WhiteboardRuntimeMessage,
} from '../../packages/@openmaic/whiteboard-runtime/src/host-protocol';

const tallBottom = 1_800_000;
const visibleTop = 90 * 900;
const denseStepCount = 128;
const marksPerStep = 12;
const shapeIds = ['tall', 'connector'];

const denseEpisode: WhiteboardBridgeEpisode = {
  episodeId: 'dense',
  program: {
    episodeId: 'dense',
    title: 'Continuous board',
    lang: 'en',
    steps: Array.from({ length: denseStepCount }, (_, band) => ({
      id: `step-${band}`,
      title: 'Draw a band of marks',
      say: 'Draw the marks.',
      sentences: [{ id: `draw-${band}`, text: 'Draw the marks.' }],
      ops: [
        ...(band === 0
          ? [
              {
                op: 'rect' as const,
                id: 'tall',
                x: 230,
                y: 100,
                w: 32,
                h: tallBottom - 100,
                width: 8,
                color: 'green' as const,
              },
              {
                op: 'line' as const,
                id: 'connector',
                x1: 810,
                y1: 100,
                x2: 810,
                y2: tallBottom,
                width: 8,
                color: 'red' as const,
              },
            ]
          : []),
        ...Array.from({ length: marksPerStep }, (_, mark) => ({
          op: 'rect' as const,
          id: `mark-${band}-${mark}`,
          x: 400 + mark * 25,
          y: band * 900 + 110,
          w: 16,
          h: 18,
          width: 8,
          color: 'blue' as const,
        })),
      ],
    })),
  },
};

const clearEpisode: WhiteboardBridgeEpisode = {
  episodeId: 'clear',
  program: {
    episodeId: 'clear',
    title: 'Clear the board',
    lang: 'en',
    steps: [
      {
        id: 'clear-step',
        title: 'Clear the marks',
        say: 'Clear the marks.',
        sentences: [{ id: 'clear-marks', text: 'Clear the marks.' }],
        ops: [{ op: 'erase', all: true }],
      },
    ],
  },
};

test('clips the original SVG over a dense continuous board at the requested view', async ({
  page,
}, testInfo) => {
  const requests: string[] = [];
  page.on('request', (request) => requests.push(request.url()));
  await page.route('**/*', (route) => route.abort());
  const artifact = testInfo.outputPath('runtime.html');
  const build = resolve(
    __dirname,
    '../../packages/@openmaic/whiteboard-runtime/scripts/build-document.mjs',
  );
  execFileSync(process.execPath, ['--no-warnings', build, artifact]);
  await page.setContent(readFileSync(artifact, 'utf8'));

  const result = await page.evaluate(
    async ({ commands, shapeIds }) => {
      const local = window as unknown as {
        KafuoWhiteboard: { postMessage: (raw: string) => void };
        __kafuoWhiteboardReceive: (message: WhiteboardHostMessage) => Promise<void>;
        __wb: {
          boardSVG: () => string;
          getBoardHeight: () => number;
          objs: Map<string, { strokes: { pts: unknown[] }[] }>;
        };
      };
      const board = document.querySelector<SVGSVGElement>('#board')!;
      const replies: WhiteboardRuntimeMessage[] = [];
      local.KafuoWhiteboard = { postMessage: (raw) => replies.push(JSON.parse(raw)) };
      const baseline = board.getBoundingClientRect().height;
      const start = performance.now();
      await local.__kafuoWhiteboardReceive(commands.load);
      const loadMs = performance.now() - start;
      const startView = performance.now();
      await local.__kafuoWhiteboardReceive(commands.view);
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const viewportMs = performance.now() - startView;
      return {
        baseline,
        viewport: board.getBoundingClientRect().toJSON(),
        viewBox: board.getAttribute('viewBox'),
        snapshotViewBox: local.__wb.boardSVG().match(/viewBox="([^"]+)"/)?.[1],
        extent: local.__wb.getBoardHeight(),
        groups: board.querySelectorAll('#layer > g').length,
        totalObjects: local.__wb.objs.size,
        pathSamples: shapeIds.map((id) => local.__wb.objs.get(id)!.strokes[0]!.pts.length),
        painted: replies.find(({ kind }) => kind === 'view-painted'),
        size: replies.find(({ kind }) => kind === 'size'),
        loadMs,
        viewportMs,
      };
    },
    {
      commands: {
        load: whiteboardHostMessage('load', { episodes: [denseEpisode, clearEpisode] }),
        view: whiteboardHostMessage('view', { top: visibleTop, height: 900 }),
      },
      shapeIds,
    },
  );

  expect(result.extent).toBe(tallBottom + 4);
  expect(result.size).toMatchObject({ height: result.extent });
  expect(result.viewBox).toBe(`0 ${visibleTop} 1600 900`);
  expect(result.snapshotViewBox).toBe(result.viewBox);
  expect(result.painted).toMatchObject({ top: visibleTop, height: 900 });
  expect(result.viewport.height).toBe(result.baseline);
  expect(result.groups).toBe(denseStepCount * marksPerStep + shapeIds.length);
  expect(result.totalObjects).toBe(result.groups);
  expect(result.pathSamples).toEqual([2049, 2049]);

  const screenshot = await page.locator('#board').screenshot();
  const colors = await page.evaluate(async (png) => {
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    return [
      [230, 180],
      [810, 180],
      [400, 116],
      [810, 790],
    ].map(([x, y]) =>
      Array.from(
        context.getImageData(
          Math.round((x! * image.width) / 1600),
          Math.round((y! * image.height) / 900),
          1,
          1,
        ).data,
      ),
    );
  }, screenshot.toString('base64'));
  expect(colors).toEqual([
    [27, 138, 74, 255],
    [211, 47, 47, 255],
    [31, 79, 216, 255],
    [211, 47, 47, 255],
  ]);
  await testInfo.attach('viewport-resource-measurements', {
    body: JSON.stringify(result, null, 2),
    contentType: 'application/json',
  });

  const cleared = await page.evaluate(
    async (clear) => {
      const local = window as unknown as {
        __kafuoWhiteboardReceive: (message: WhiteboardHostMessage) => Promise<void>;
        __wb: { getBoardHeight: () => number; objs: Map<string, unknown> };
      };
      await local.__kafuoWhiteboardReceive(clear);
      return { height: local.__wb.getBoardHeight(), objects: local.__wb.objs.size };
    },
    whiteboardHostMessage('sentence', {
      episodeId: 'clear',
      sentenceId: 'clear-marks',
      episodeTimeMs: 0,
    }),
  );
  expect(cleared).toEqual({ height: tallBottom + 4, objects: 0 });
  expect(requests).toEqual([]);
});
