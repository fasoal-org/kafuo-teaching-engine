import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import sharp from 'sharp';
import {
  whiteboardHostMessage,
  type WhiteboardBridgeEpisode,
  type WhiteboardHostMessage,
} from '../../packages/@openmaic/whiteboard-runtime/src/host-protocol';

type Ops = WhiteboardBridgeEpisode['program']['steps'][number]['ops'];

function episode(
  id: string,
  authored: readonly { text: string; ops: Ops }[],
): WhiteboardBridgeEpisode {
  return {
    episodeId: id,
    program: {
      episodeId: id,
      title: id,
      lang: 'ar',
      steps: authored.map(({ text, ops }, index) => ({
        id: id + '-step-' + index,
        title: text,
        say: text,
        sentences: [{ id: id + '-sentence-' + index, text }],
        ops,
      })),
    },
  };
}

const predecessor = episode('prior', [
  {
    text: 'نبدأ بالمحور',
    ops: [{ op: 'line', id: 'axis', x1: 80, y1: 705, x2: 1400, y2: 705 }],
  },
]);
const authored = episode('lesson', [
  {
    text: 'نكتب الناتج ١٢٣ ثم نقرأ المعادلة',
    ops: [
      { op: 'write', id: 'arabic', text: 'نكتب الناتج ١٢٣', x: 600, y: 130, size: 55 },
      { op: 'write', id: 'mixed', text: 'نختار x = ١٢٣', x: 1100, y: 245, size: 55 },
      { op: 'equation', id: 'equation', latex: '\\frac{x^2}{3} = 4', x: 350, y: 390, size: 65 },
    ],
  },
  {
    text: 'نرسم العلامة في الأسفل',
    ops: [{ op: 'rect', id: 'below', x: 500, y: 2120, w: 260, h: 145, color: 'blue', width: 12 }],
  },
  {
    text: 'إجابة محجوبة',
    ops: [{ op: 'rect', id: 'held-answer', x: 450, y: 505, w: 300, h: 95, color: 'red' }],
  },
]);
const delivered = {
  ...authored,
  program: { ...authored.program, steps: authored.program.steps.slice(0, 2) },
};
const load = whiteboardHostMessage('load', { episodes: [predecessor, delivered] });

interface LessonSnapshot {
  readonly kind: string;
  readonly objectIds: string[];
  readonly svg: string;
}

async function render(page: Page, document: string) {
  await page.setViewportSize({ width: 1336, height: 950 });
  await page.setContent(document);
  return page.evaluate(async (load) => {
    const local = window as unknown as {
      KafuoWhiteboard: { postMessage: (reply: string) => void };
      __kafuoWhiteboardReceive: (message: WhiteboardHostMessage) => Promise<void>;
    };
    const replies: { kind: string; episodeIds?: string[] }[] = [];
    local.KafuoWhiteboard = { postMessage: (reply) => replies.push(JSON.parse(reply)) };
    await local.__kafuoWhiteboardReceive(load);
    return replies;
  }, load);
}

async function rasterizeSnapshot(page: Page, svg: string) {
  return page.evaluate(async (markup) => {
    const rasterize = window.eval('svgToPNG') as (
      svg: string,
      width: number,
      height: number,
    ) => Promise<Blob>;
    try {
      const png = await rasterize(markup, 1280, 720);
      const bytes = new Uint8Array(await png.arrayBuffer());
      return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''));
    } catch {
      return null;
    }
  }, svg);
}

async function regionInk(page: Page, png: string | null) {
  if (png === null) return null;
  return page.evaluate(async (png) => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + png;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = 1600;
    canvas.height = 900;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(image, 0, 0, 1600, 900);
    const regions = {
      firstLine: [180, 125, 430, 90],
      mixed: [600, 240, 520, 90],
      equation: [310, 375, 390, 185],
      lowerMark: [480, 280, 310, 185],
    } as const;
    return Object.fromEntries(
      Object.entries(regions).map(([name, [x, y, width, height]]) => {
        const pixels = ctx.getImageData(x, y, width, height).data;
        let dark = 0;
        let blue = 0;
        for (let index = 0; index < pixels.length; index += 4) {
          const [red, green, color, alpha] = pixels.subarray(index, index + 4);
          if (alpha > 125 && red + green + color < 380) dark++;
          if (alpha > 125 && red < 120 && green < 150 && color > 160) blue++;
        }
        return [name, { dark, blue }];
      }),
    );
  }, png);
}

test('qualifies isolated step snapshots and raster fidelity on the exact authorized native prefix', async ({
  page,
  context,
}, testInfo) => {
  const requests: string[] = [];
  await context.route('**/*', (route) => {
    requests.push(route.request().url());
    return route.abort();
  });
  const file = testInfo.outputPath('runtime.html');
  const build = resolve(
    __dirname,
    '../../packages/@openmaic/whiteboard-runtime/scripts/build-document.mjs',
  );
  execFileSync(process.execPath, ['--no-warnings', build, file]);
  const html = readFileSync(file, 'utf8');
  const loadAcknowledgement = { kind: 'loaded', episodeIds: ['prior', 'lesson'] };

  expect(await render(page, html)).toContainEqual(expect.objectContaining(loadAcknowledgement));
  const native = await page.evaluate(async () => {
    const player = (
      window as unknown as {
        __wb: {
          lessonSnapshots: () => Promise<unknown>;
          stepTo: (stepCount: number) => Promise<unknown>;
          boardSVG: () => string;
        };
      }
    ).__wb;
    const exportFailure = await player.lessonSnapshots().then(
      () => null,
      (error: Error) => error.message,
    );
    await player.stepTo(3);
    return {
      exportFailure,
      boardSvg: player.boardSVG(),
      computedFont: getComputedStyle(document.querySelector('[data-id="arabic"] text')!).fontFamily,
      hasEquation: Boolean(document.querySelector('[data-id="equation"] math mfrac')),
    };
  });
  expect(native.exportFailure).toBe('Snapshot collection requires the isolated PDF renderer');
  expect(native.computedFont).toContain('Playpen Sans Arabic');
  expect(native.hasEquation).toBe(true);
  const board = page.locator('#board');
  const live = await board.screenshot({ path: testInfo.outputPath('live-upper.png') });
  const liveInk = await regionInk(page, live.toString('base64'));
  expect(liveInk?.firstLine.dark).toBeGreaterThan(200);
  expect(liveInk?.mixed.dark).toBeGreaterThan(200);
  expect(liveInk?.equation.dark).toBeGreaterThan(200);

  // The pinned PDF exporter is deliberately disabled in the shipped runtime.
  // Exercise its existing renderer code in a separate page without changing the package.
  const gate = 'const PDF_RENDER=false;';
  expect(html.split(gate)).toHaveLength(2);
  const isolated = await context.newPage();
  expect(await render(isolated, html.replace(gate, 'const PDF_RENDER=true;'))).toContainEqual(
    expect.objectContaining(loadAcknowledgement),
  );
  const snapshots = await isolated.evaluate(async () => {
    const player = (
      window as unknown as {
        __wb: {
          lessonSnapshots: () => Promise<{ snapshots: LessonSnapshot[] }>;
        };
      }
    ).__wb;
    return (await player.lessonSnapshots()).snapshots;
  });
  expect(snapshots.map(({ kind, objectIds }) => [kind, objectIds])).toEqual([
    ['context', ['axis']],
    ['step', ['axis', 'arabic', 'mixed', 'equation']],
    ['step', ['axis', 'arabic', 'mixed', 'equation', 'below']],
  ]);
  for (const { svg } of snapshots) expect(svg).not.toContain('held-answer');
  const svg = snapshots[2]!.svg;
  expect(svg).toContain('Playpen Sans Arabic');
  expect(svg).not.toContain('@font-face');
  expect(svg).toContain('<foreignObject');
  expect(svg).toContain('viewBox="0 0 1600 900"');
  expect(native.boardSvg).toContain('data-id="below"');
  const plainPng = await rasterizeSnapshot(isolated, snapshots[0]!.svg);
  expect(plainPng).not.toBeNull();
  const svgParseError = await isolated.evaluate((svg) => {
    const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml');
    return parsed.querySelector('parsererror')?.textContent?.trim() ?? null;
  }, svg);
  const png = await rasterizeSnapshot(isolated, svg);
  const snapshotInk = await regionInk(isolated, png);
  if (png) {
    const rasterPath = testInfo.outputPath('isolated-svg-to-png.png');
    writeFileSync(rasterPath, Buffer.from(png, 'base64'));
    await testInfo.attach('isolated-svg-to-png', { path: rasterPath, contentType: 'image/png' });
  }

  const lower = whiteboardHostMessage('view', { top: 1800, height: 900 });
  await page.evaluate(async (message) => {
    await (
      window as unknown as { __kafuoWhiteboardReceive: (message: unknown) => Promise<void> }
    ).__kafuoWhiteboardReceive(message);
  }, lower);
  const lowerLive = await board.screenshot({ path: testInfo.outputPath('live-lower.png') });
  const lowerInk = await regionInk(page, lowerLive.toString('base64'));
  expect(lowerInk?.lowerMark.blue).toBeGreaterThan(200);
  expect(snapshotInk?.lowerMark.blue ?? 0).toBe(0);
  const hash = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
  const reportPath = testInfo.outputPath('rendition-fidelity.json');
  writeFileSync(
    reportPath,
    JSON.stringify(
      {
        exactRuntimeSha256: hash(html),
        isolatedSnapshotSha256: hash(svg),
        upperPngSha256: hash(live),
        lowerPngSha256: hash(lowerLive),
        plainRasterDecodes: plainPng !== null,
        mathRasterDecodes: png !== null,
        mathRasterSha256: png === null ? null : hash(Buffer.from(png, 'base64')),
        svgParseError,
        liveInk,
        snapshotInk,
        lowerInk,
      },
      null,
      2,
    ),
  );
  await testInfo.attach('rendition-fidelity', {
    path: reportPath,
    contentType: 'application/json',
  });
  expect(requests).toEqual([]);
});

function captureFixtureBundle(profile = 'default') {
  return JSON.parse(
    execFileSync(
      process.execPath,
      [
        '--no-warnings',
        '--input-type=module',
        '-e',
        [
          "import { createRequire } from 'node:module';",
          "import { getRuntimeDocument } from './packages/@openmaic/whiteboard-runtime/scripts/build-document.mjs';",
          'const root = createRequire(import.meta.url);',
          "const vite = createRequire(createRequire(root.resolve('vitest/package.json')).resolve('vite/package.json'));",
          "const esbuild = vite('esbuild');",
          'const result = await esbuild.build({',
          "stdin: { contents: \"export { captureWhiteboardPdf, captureWhiteboardRendition } from './lib/whiteboard/whiteboard-pdf-capture'; export { downloadWhiteboardPdf } from './lib/whiteboard/whiteboard-pdf-download';\", resolveDir: process.cwd() },",
          "bundle: true, write: false, jsx: 'automatic', format: 'iife', globalName: 'WhiteboardPdfFixture', minify: true, target: 'es2022',",
          "define: { 'process.env.NODE_ENV': '\"production\"' },",
          '});',
          'process.stdout.write(JSON.stringify({ ...getRuntimeDocument(process.argv[1]), script: result.outputFiles[0].text }));',
        ].join('\n'),
        profile,
      ],
      { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
    ),
  ) as { html: string; sha256: string; script: string };
}

test('downloads two authorized PDF steps with Arabic, a fraction and a tall board', async ({
  page,
  context,
}, testInfo) => {
  const origin = 'http://127.0.0.1:39128';
  const bundle = captureFixtureBundle();
  const source = {
    formatVersion: 1,
    stageId: 'stage',
    sceneId: 'scene',
    episodeId: delivered.episodeId,
    runtimeSha256: bundle.sha256,
    exportDigest: 'a'.repeat(64),
    stepIds: delivered.program.steps.map(({ id }) => id),
    episodes: [predecessor, delivered],
  } as const;
  const learnerKey = 'local-pdf-preview';
  const pdfReads: string[] = [];
  const denied: string[] = [];
  await context.route('**/*', (route) => {
    const url = route.request().url();
    if (url === origin + '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><script src="/fixture.js"></script>',
      });
    if (url === origin + '/fixture.js')
      return route.fulfill({ contentType: 'text/javascript', body: bundle.script });
    if (url === origin + '/api/persistence/documents/stage/scenes/scene?whiteboardPdf=1') {
      const headers = route.request().headers();
      pdfReads.push(headers['x-kafuo-client-capabilities'] ?? '');
      if (headers['x-learner-key'] !== learnerKey) return route.fulfill({ status: 404 });
      return route.fulfill({ json: source, headers: { 'cache-control': 'private, no-store' } });
    }
    denied.push(url);
    return route.abort();
  });
  await page.goto(origin + '/');
  const { captured, pdf } = await page.evaluate(
    async ({ artifact, episodeId, learnerKey }) => {
      const host = window as unknown as {
        WhiteboardPdfFixture: typeof import('../../lib/whiteboard/whiteboard-pdf-capture') &
          typeof import('../../lib/whiteboard/whiteboard-pdf-download');
      };
      const { captureWhiteboardPdf, downloadWhiteboardPdf } = host.WhiteboardPdfFixture;
      const result: {
        captured?: Awaited<ReturnType<typeof captureWhiteboardPdf>>;
        pdf?: number[];
      } = {};
      const frames = new MutationObserver(() => {
        for (const frame of document.querySelectorAll('iframe')) {
          document.body.dataset.pdfSandbox = frame.getAttribute('sandbox') ?? '';
        }
      });
      frames.observe(document.body, { childList: true });
      try {
        const saved = await downloadWhiteboardPdf(
          { stageId: 'stage', sceneId: 'scene', episodeId, learnerKey, artifact },
          async (...args) => {
            result.captured = await captureWhiteboardPdf(...args);
            return result.captured;
          },
          new AbortController().signal,
          {
            readLearnerKey: () => learnerKey,
            save: (bytes) => {
              result.pdf = Array.from(bytes);
            },
          },
        );
        if (!saved || !result.captured || !result.pdf)
          throw new Error('The signed PDF did not download');
        return { captured: result.captured, pdf: result.pdf };
      } finally {
        frames.disconnect();
      }
    },
    {
      artifact: { html: bundle.html, sha256: bundle.sha256 },
      episodeId: source.episodeId,
      learnerKey,
    },
  );
  expect(pdfReads).toHaveLength(2);
  for (const capabilities of pdfReads) expect(capabilities).toContain(bundle.sha256);
  const pdfPath = testInfo.outputPath('whiteboard.pdf');
  writeFileSync(pdfPath, Buffer.from(pdf));
  await testInfo.attach('signed PDF', { path: pdfPath, contentType: 'application/pdf' });
  expect(await page.locator('body').getAttribute('data-pdf-sandbox')).toBe('allow-scripts');
  expect(await page.locator('iframe').count()).toBe(0);
  expect(captured.map(({ stepId }) => stepId)).toEqual(source.stepIds);
  expect(captured[0]!.bands).toHaveLength(1);
  expect(captured[1]!.bands.map(({ top }) => top)).toEqual([0, 900, 1800]);
  expect(captured[1]!.boardHeight).toBeGreaterThan(2265);

  const preview = await context.newPage();
  expect(await render(preview, bundle.html)).toContainEqual(
    expect.objectContaining({
      kind: 'loaded',
      episodeIds: ['prior', 'lesson'],
    }),
  );
  await preview.evaluate(async () => {
    const player = (window as unknown as { __wb: { stepTo(step: number): Promise<void> } }).__wb;
    await player.stepTo(2);
  });
  const live = await preview.locator('#board').screenshot();
  const referenceInk = await regionInk(page, live.toString('base64'));
  const capturedInk = await regionInk(page, captured[0]!.bands[0]!.pngBase64);
  for (const shape of ['firstLine', 'mixed', 'equation'] as const) {
    expect(capturedInk?.[shape]?.dark).toBeGreaterThan(referenceInk![shape]!.dark * 0.9);
    expect(capturedInk?.[shape]?.dark).toBeLessThan(referenceInk![shape]!.dark * 1.15);
  }

  const colorCounts = await page.evaluate(async (steps) => {
    const count = async (png: string) => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + png;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let red = 0;
      let blue = 0;
      for (let index = 0; index < pixels.length; index += 4) {
        const [r, g, b] = pixels.subarray(index, index + 3);
        if (r! > 150 && g! < 120 && b! < 120) red++;
        if (r! < 120 && g! < 150 && b! > 160) blue++;
      }
      return { red, blue };
    };
    return Promise.all(
      steps.map(({ bands }) => Promise.all(bands.map(({ pngBase64 }) => count(pngBase64)))),
    );
  }, captured);
  expect(colorCounts.flat().every(({ red }) => red === 0)).toBe(true);
  expect(colorCounts[0]![0]!.blue).toBe(0);
  expect(colorCounts[1]!.at(-1)!.blue).toBeGreaterThan(8000);
  expect(denied).toEqual([]);

  const proof = testInfo.outputPath('pdf-capture-proof.json');
  writeFileSync(
    proof,
    JSON.stringify({ source, captures: captured, colorCounts, liveInk: referenceInk, capturedInk }),
  );
  await testInfo.attach('bounded capture proof', { path: proof, contentType: 'application/json' });
});

test('captures a long step above 18000px and rejects oversized optional stills with a reason', async ({
  page,
}) => {
  const origin = 'http://127.0.0.1:39128';
  const { html, sha256, script } = captureFixtureBundle();
  await page.route('**/*', (route) =>
    route.request().url() === origin + '/'
      ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' })
      : route.abort(),
  );
  await page.goto(origin + '/');
  await page.addScriptTag({ content: script });
  const board = (y: number) =>
    episode('long', [
      {
        text: 'آخر اللوحة',
        ops: [{ op: 'rect', id: 'mark', x: 10, y, w: 100, h: 40, width: 5, color: 'blue' }],
      },
    ]);
  const result = await page.evaluate(
    async ({ artifact, valid, over }) => {
      const { captureWhiteboardRendition } = (
        window as unknown as {
          WhiteboardPdfFixture: typeof import('../../lib/whiteboard/whiteboard-pdf-capture');
        }
      ).WhiteboardPdfFixture;
      async function capture(current: WhiteboardBridgeEpisode, cap = 2 * 1024 * 1024) {
        try {
          const [step] = await captureWhiteboardRendition(
            artifact,
            {
              formatVersion: 1,
              episodeId: current.episodeId,
              stepIds: current.program.steps.map(({ id }) => id),
              episodes: [current],
              runtimeSha256: artifact.sha256,
            },
            new AbortController().signal,
            cap,
          );
          return { height: step!.boardHeight, bands: step!.bands.length };
        } catch (error) {
          return { reason: (error as { reason: string }).reason };
        }
      }
      return {
        valid: await capture(valid),
        tooTall: await capture(over),
        tooLarge: await capture(valid, 10),
        frames: document.querySelectorAll('iframe').length,
      };
    },
    { artifact: { html, sha256 }, valid: board(18500), over: board(60000) },
  );
  expect(result.valid.height).toBeGreaterThan(18000);
  expect(result.valid.bands).toBeGreaterThan(20);
  expect(result.tooTall.reason).toBe('band_limit');
  expect(result.tooLarge.reason).toBe('byte_limit');
  expect(result.frames).toBe(0);
});

test('captures a verified source raster only after its whiteboard step', async ({ page }) => {
  const origin = 'http://127.0.0.1:39128';
  const { html, sha256, script } = captureFixtureBundle('native-rasters');
  const image = await sharp({
    create: {
      width: 16,
      height: 16,
      channels: 3,
      background: '#e00038',
    },
  })
    .png()
    .toBuffer();
  const figure = episode('figure', [
    { text: 'نبدأ', ops: [{ op: 'line', id: 'axis', x1: 100, y1: 700, x2: 400, y2: 700 }] },
    {
      text: 'نقرأ الشكل',
      ops: [{ op: 'image', id: 'figure', src: 'src-1', x: 100, y: 150, w: 200, h: 200 }],
    },
  ]);
  figure.rasters = [
    {
      ref: 'src-1',
      mime: 'image/png',
      sha256: createHash('sha256').update(image).digest('hex'),
      base64: image.toString('base64'),
    },
  ];
  const unexpected: string[] = [];
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (url === origin + '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><script src="/fixture.js"></script>',
      });
    if (url === origin + '/fixture.js')
      return route.fulfill({ contentType: 'text/javascript', body: script });
    unexpected.push(url);
    return route.abort();
  });
  await page.goto(origin + '/');
  const { captured, pdfRejected, missingRejected, checksumRejected } = await page.evaluate(
    async ({ artifact, figure }) => {
      const { captureWhiteboardRendition, captureWhiteboardPdf } = (
        window as unknown as {
          WhiteboardPdfFixture: typeof import('../../lib/whiteboard/whiteboard-pdf-capture');
        }
      ).WhiteboardPdfFixture;
      const source = {
        formatVersion: 1 as const,
        runtimeSha256: artifact.sha256,
        episodeId: figure.episodeId,
        stepIds: figure.program.steps.map(({ id }) => id),
        episodes: [figure],
      };
      const signal = new AbortController().signal;
      const cap = 2 * 1024 * 1024;
      const withRasters = (rasters?: WhiteboardBridgeEpisode['rasters']) => ({
        ...source,
        episodes: [{ ...figure, rasters }],
      });
      const rejected = (request: Promise<unknown>) =>
        request.then(
          () => false,
          () => true,
        );
      return {
        captured: await captureWhiteboardRendition(artifact, source, signal, cap),
        pdfRejected: await rejected(captureWhiteboardPdf(artifact, source, signal)),
        missingRejected: await rejected(
          captureWhiteboardRendition(artifact, withRasters(), signal, cap),
        ),
        checksumRejected: await rejected(
          captureWhiteboardRendition(
            artifact,
            withRasters([{ ...figure.rasters![0]!, sha256: '0'.repeat(64) }]),
            signal,
            cap,
          ),
        ),
      };
    },
    { artifact: { html, sha256 }, figure },
  );
  const centerPixel = ({ bands }: (typeof captured)[number]) =>
    sharp(Buffer.from(bands[0]!.pngBase64, 'base64'))
      .extract({ left: 200, top: 250, width: 1, height: 1 })
      .removeAlpha()
      .raw()
      .toBuffer();
  expect(await centerPixel(captured[0]!)).toEqual(Buffer.from([251, 251, 250]));
  expect(await centerPixel(captured[1]!)).toEqual(Buffer.from([224, 0, 56]));
  expect([pdfRejected, missingRejected, checksumRejected]).toEqual([true, true, true]);
  expect(unexpected).toEqual([]);
});

test('captures an authored widget chart without a prompt or learner response state', async ({
  page,
}) => {
  const origin = 'http://127.0.0.1:39128';
  const { html, sha256, script } = captureFixtureBundle();
  const authored = episode('demand', [
    {
      text: 'نقرأ المنحنى',
      ops: [
        {
          op: 'widget',
          id: 'market',
          kind: 'supply-demand',
          params: { show: ['axes', 'demand', 'supply'], demandShift: 0, interactive: 'curves' },
          expect: { price: 'same', quantity: 'same' },
        },
      ],
    },
    {
      text: 'نكتب الملاحظة',
      ops: [{ op: 'rect', id: 'later-ink', x: 100, y: 50, w: 100, h: 40, fill: 'blue' }],
    },
  ]);
  const unexpected: string[] = [];
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (url === origin + '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><script src="/fixture.js"></script>',
      });
    if (url === origin + '/fixture.js')
      return route.fulfill({ contentType: 'text/javascript', body: script });
    unexpected.push(url);
    return route.abort();
  });
  await page.goto(origin + '/');
  const { captures, same, refused } = await page.evaluate(
    async ({ artifact, authored }) => {
      const { captureWhiteboardRendition, captureWhiteboardPdf } = (
        window as unknown as {
          WhiteboardPdfFixture: typeof import('../../lib/whiteboard/whiteboard-pdf-capture');
        }
      ).WhiteboardPdfFixture;
      const source = {
        formatVersion: 1 as const,
        runtimeSha256: artifact.sha256,
        episodeId: authored.episodeId,
        stepIds: authored.program.steps.map(({ id }) => id),
        episodes: [authored],
      };
      const signal = new AbortController().signal;
      const capture = () => captureWhiteboardRendition(artifact, source, signal, 2 * 1024 * 1024);
      const widget = authored.program.steps[0]!.ops[0]!;
      if (widget.op !== 'widget') throw new Error('Expected the authored chart');
      const captures = await capture();
      widget.expect = { price: 'up', quantity: 'down' };
      const changedKey = await capture();
      const same = JSON.stringify(captures) === JSON.stringify(changedKey);
      const rejected = (result: Promise<unknown>) =>
        result.then(
          () => false,
          () => true,
        );
      const refused = [await rejected(captureWhiteboardPdf(artifact, source, signal))];
      const safeParams = widget.params;
      for (const fields of [
        { ask: 'equilibrium' },
        { answered: true },
        { show: ['demand', 'readout'] },
      ]) {
        widget.params = { ...safeParams, ...fields };
        refused.push(await rejected(capture()));
      }
      return { captures, same, refused };
    },
    { artifact: { html, sha256 }, authored },
  );
  const image = (index: number) =>
    sharp(Buffer.from(captures[index]!.bands[0]!.pngBase64, 'base64')).removeAlpha();
  const ink = await image(0)
    .extract({ left: 450, top: 346, width: 20, height: 22 })
    .raw()
    .toBuffer();
  const red = [...ink].some(
    (r, index) => index % 3 === 0 && r > 144 && ink[index + 1]! < 120 && ink[index + 2]! < 120,
  );
  expect(red).toBe(true);
  expect(
    await image(0).extract({ left: 140, top: 70, width: 1, height: 1 }).raw().toBuffer(),
  ).toEqual(Buffer.from([251, 251, 250]));
  const later = await image(1)
    .extract({ left: 140, top: 70, width: 1, height: 1 })
    .raw()
    .toBuffer();
  expect(later[2]).toBeGreaterThan(later[0]!);
  expect(same).toBe(true);
  expect(refused).toEqual([true, true, true, true]);
  expect(unexpected).toEqual([]);
});
