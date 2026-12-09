import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { expect, test, type BrowserContext, type Page } from '@playwright/test';

const origin = 'http://127.0.0.1:41832';
const vendored = resolve('packages/@openmaic/whiteboard-runtime/vendor/upstream');
const runtimePath = '/whiteboard-runtime.html';

interface FixtureIndex {
  scripts: { id: string; file: string }[];
}

interface PinnedStep {
  title: string;
  say: string;
  ops: Record<string, unknown>[];
}

interface PinnedRun {
  episodeId: string;
  lang: string;
  atStep: number;
  steps: PinnedStep[];
}

interface Observation {
  state: unknown;
  objectIds: string[];
  svg: string;
  frames: string[];
}

function readIndex(path: string): FixtureIndex {
  return JSON.parse(readFileSync(resolve(vendored, path), 'utf8')) as FixtureIndex;
}

const fixtures = [
  ...readIndex('scenarios/index.json').scripts,
  ...readIndex('scenarios/interactive.json').scripts,
];
let documents: { html: string; paths: string[] } | undefined;

function digest(svg: string): string {
  return createHash('sha256').update(svg).digest('hex');
}

async function serveDocuments(context: BrowserContext) {
  // Launch the production ESM build with Node. Playwright's test compiler
  // otherwise transforms this .mjs import as part of the CommonJS spec.
  const bundle: NonNullable<typeof documents> = (documents ??= JSON.parse(
    execFileSync(
      process.execPath,
      [
        '--no-warnings',
        '--input-type=module',
        '-e',
        `import { buildDocument, readManifest } from './packages/@openmaic/whiteboard-runtime/scripts/build-document.mjs';
       process.stdout.write(JSON.stringify({html: buildDocument().html, paths: readManifest().map(({path}) => path)}));`,
      ],
      { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 },
    ),
  ));
  const { html, paths } = bundle;
  const vendoredPaths = new Set(paths);
  for (const fixture of fixtures) expect(vendoredPaths.has(fixture.file)).toBe(true);
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || route.request().method() !== 'GET') return route.abort();
    if (url.pathname === runtimePath) {
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html });
    }
    const path = url.pathname.slice(1);
    if (!vendoredPaths.has(path)) return route.abort();
    return route.fulfill({ path: resolve(vendored, path) });
  });
}

async function openReference(page: Page, episodeId: string): Promise<PinnedRun> {
  await page.goto(`${origin}/player/index.html?s=${encodeURIComponent(episodeId)}`);
  await page.waitForFunction('window.__wb?.ready');
  await page.evaluate('document.fonts.ready');
  const run = await page.evaluate<Omit<PinnedRun, 'lang'>>(`(() => ({
    episodeId: window.__wb.S.entry.id,
    atStep: window.__wb.S.atStep,
    steps: window.__wb.S.steps.map(({title, say, ops}) => ({title, say, ops}))
  }))()`);
  expect(run.episodeId).toBe(episodeId);
  expect(run.steps.length).toBeGreaterThan(run.atStep);

  const metadata = (id: string) => {
    const fixture = fixtures.find((entry) => entry.id === id);
    if (!fixture) throw new Error(`No pinned fixture for ${id}`);
    return JSON.parse(readFileSync(resolve(vendored, fixture.file), 'utf8')) as {
      lang?: string;
      base?: string;
    };
  };
  const { lang, base } = metadata(episodeId);
  return { ...run, lang: lang ?? (base ? metadata(base).lang : undefined) ?? 'en' };
}

async function send(page: Page, kind: string, body: Record<string, unknown>) {
  return page.evaluate(
    async (message) => {
      const harness = window as unknown as {
        __kafuoWhiteboardReceive: (raw: unknown) => Promise<void>;
        conformanceMessages: Record<string, unknown>[];
      };
      harness.conformanceMessages.length = 0;
      await harness.__kafuoWhiteboardReceive(message);
      return harness.conformanceMessages;
    },
    { channel: 'kafuo-whiteboard', v: 1, kind, ...body },
  );
}

async function openRuntime(page: Page, run: PinnedRun) {
  await page.addInitScript(() => {
    const messages: unknown[] = [];
    Object.assign(window, {
      conformanceMessages: messages,
      KafuoWhiteboard: { postMessage: (data: string) => messages.push(JSON.parse(data)) },
    });
  });
  await page.goto(`${origin}${runtimePath}`);
  await page.evaluate('document.fonts.ready');

  const episode = (episodeId: string, steps: PinnedStep[], offset: number) => ({
    episodeId,
    program: {
      episodeId,
      title: episodeId,
      lang: run.lang,
      steps: steps.map((step, index) => ({
        ...step,
        id: `step-${offset + index + 1}`,
        sentences: [{ id: `sentence-${offset + index + 1}`, text: step.say }],
      })),
    },
  });
  const episodes = [
    ...(run.atStep > 0
      ? [episode(`${run.episodeId}-prefix`, run.steps.slice(0, run.atStep), 0)]
      : []),
    episode(run.episodeId, run.steps.slice(run.atStep), run.atStep),
  ];
  expect(await send(page, 'load', { episodes })).toContainEqual(
    expect.objectContaining({
      kind: 'loaded',
      episodeIds: episodes.map(({ episodeId }) => episodeId),
    }),
  );
}

// Observe the players' actual CAP callbacks on their original animation engine.
// Sampling again after an op equalizes the reference's idle inter-op waits.
const installCapture = `(() => {
  const tidy = (svg) => {
    const ids = new Map();
    return svg.replace(/(id="|url\\(#)(c\\d+)(?="|\\))/g, (_, start, old) => {
      if (!ids.has(old)) ids.set(old, 'clip-' + (ids.size + 1));
      return start + ids.get(old);
    });
  };
  let frames = [];
  let cap;
  const sample = () => {
    const svg = tidy(boardSVG(cap));
    if (frames.at(-1) !== svg) frames.push(svg);
  };
  const originalDoOp = doOp;
  window.conformanceCapture = {
    start(step, index) {
      frames = [];
      cap = {w: 800, title: 'Step ' + index + ' · ' + step.title, say: step.say};
      doOp = async (...args) => { await originalDoOp(...args); sample(); };
      CAP = {dt: 200, frame: sample};
      sample();
    },
    stop() {
      CAP = null;
      doOp = originalDoOp;
      sample();
      return this.snapshot(frames);
    },
    snapshot(frames = []) {
      const {episodeId, stepId, ...state} = window.__wb.getState();
      return {state, objectIds: [...window.__wb.objs.keys()], svg: tidy(boardSVG()), frames};
    }
  };
})()`;

function expectParity(expected: Observation, actual: Observation, boundary: string) {
  expect(actual.state, `${boundary} state`).toEqual(expected.state);
  expect(actual.objectIds, `${boundary} object IDs`).toEqual(expected.objectIds);
  expect(digest(actual.svg), `${boundary} step-end SVG`).toBe(digest(expected.svg));
  expect(actual.frames.map(digest), `${boundary} CAP frames`).toEqual(expected.frames.map(digest));
}

async function driveFixture(
  context: BrowserContext,
  episodeId: string,
  mutate?: (steps: PinnedStep[]) => void,
) {
  await serveDocuments(context);
  const reference = await context.newPage();
  const runtime = await context.newPage();
  const run = await openReference(reference, episodeId);
  const runtimeRun = structuredClone(run);
  mutate?.(runtimeRun.steps);
  await openRuntime(runtime, runtimeRun);
  await Promise.all([reference.evaluate(installCapture), runtime.evaluate(installCapture)]);

  expectParity(
    await reference.evaluate('window.conformanceCapture.snapshot()'),
    await runtime.evaluate('window.conformanceCapture.snapshot()'),
    `${episodeId} initial board`,
  );
  for (let index = run.atStep; index < run.steps.length; index += 1) {
    const step = run.steps[index]!;
    const start = `window.conformanceCapture.start(${JSON.stringify(step)}, ${index + 1})`;
    await Promise.all([reference.evaluate(start), runtime.evaluate(start)]);
    const [, messages] = await Promise.all([
      reference.evaluate('(async () => { await playStep(cursor, TOKEN); cursor++; })()'),
      send(runtime, 'sentence', {
        episodeId,
        sentenceId: `sentence-${index + 1}`,
        episodeTimeMs: 0,
      }),
    ]);
    expect(messages).toContainEqual(
      expect.objectContaining({ kind: 'painted', episodeId, sentenceId: `sentence-${index + 1}` }),
    );
    expectParity(
      await reference.evaluate('window.conformanceCapture.stop()'),
      await runtime.evaluate('window.conformanceCapture.stop()'),
      `${episodeId} step ${index + 1}`,
    );
  }
}

for (const fixture of fixtures) {
  test(`${fixture.id} matches the pinned player`, async ({ context }) => {
    await driveFixture(context, fixture.id);
  });
}

test('detects a changed stroke width', async ({ context }) => {
  await expect(
    driveFixture(context, 'r1-quadratic', (steps) => {
      steps.flatMap(({ ops }) => ops).find(({ id }) => id === 'box')!.width = 11;
    }),
  ).rejects.toThrow(/step 5 (state|step-end SVG)/);
});

test('detects a missing arrow head', async ({ context }) => {
  await expect(
    driveFixture(context, 'r1-quadratic', (steps) => {
      delete steps.flatMap(({ ops }) => ops).find(({ id }) => id === 'xaxis')!.arrow;
    }),
  ).rejects.toThrow(/step 6 (state|step-end SVG)/);
});

test('detects a changed erase target', async ({ context }) => {
  await expect(
    driveFixture(context, 'r1-quadratic', (steps) => {
      steps.flatMap(({ ops }) => ops).find(({ op }) => op === 'erase')!.ids = ['f2', 'faster'];
    }),
  ).rejects.toThrow(/step 3 state/);
});
