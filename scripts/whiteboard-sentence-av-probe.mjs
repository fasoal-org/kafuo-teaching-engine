import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, extname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

const { values } = parseArgs({
  options: {
    root: { type: 'string' },
    list: { type: 'boolean' },
    artifact: { type: 'string' },
    audio: { type: 'string' },
    output: { type: 'string' },
  },
});
const rates = [0.75, 1, 1.5];
if (values.list) {
  for (const rate of rates)
    console.log(`${rate}×: one cold browser render, 30 labelled visible cues`);
  process.exit(0);
}

const root = resolve(values.root ?? process.cwd());
const requireRoot = createRequire(resolve(root, 'package.json'));
const requireVitest = createRequire(requireRoot.resolve('vitest/package.json'));
const requireVite = createRequire(requireVitest.resolve('vite/package.json'));
const { build } = requireVite('esbuild');
const { chromium } = requireRoot('@playwright/test');
const fixtureFile = resolve(root, 'e2e/whiteboard-runtime/staff-player.fixture.tsx');
const origin = 'http://127.0.0.1:39127';
const { getRuntimeDocument } = await import(
  pathToFileURL(resolve(root, 'packages/@openmaic/whiteboard-runtime/scripts/build-document.mjs'))
    .href
);
const runtime = getRuntimeDocument('native-effects');

function makeCase() {
  const episodeId = 'wave3-fixture-timing';
  const durationMs = 9000;
  const stepId = 'sentence-windows';
  const data = Array.from({ length: 10 }, (_, index) => ({
    sentenceId: `sentence-${index}`,
    objectId: `cue-${index}`,
    x: 60 + (index % 5) * 250,
    y: 100 + Math.floor(index / 5) * 250,
    w: 120,
    h: 100,
    startMs: index * 900,
    endMs: (index + 1) * 900,
  }));
  const scene = {
    id: 'timing-fixture',
    stageId: 'timing-fixture-stage',
    type: 'whiteboard-episode',
    title: 'شرح الأشكال',
    order: 0,
    content: {
      type: 'whiteboard-episode',
      formatVersion: 1,
      program: {
        episodeId,
        lang: 'ar',
        title: 'شرح الأشكال',
        steps: [
          {
            id: stepId,
            title: 'الأشكال',
            say: data.map(() => 'نرسم الشكل').join(' '),
            sentences: data.map(({ sentenceId }) => ({
              id: sentenceId,
              text: 'نرسم الشكل',
            })),
            ops: data.flatMap(({ sentenceId, objectId, x, y, w, h }) => {
              const cue = { sentenceId, text: 'الشكل' };
              return [
                { op: 'rect', id: objectId, x, y, w, h, cue },
                { op: 'spotlight', target: objectId, cue },
                { op: 'laser', target: objectId, cue },
              ];
            }),
          },
        ],
      },
    },
    actions: [],
  };
  const windows = data.map(({ sentenceId, startMs, endMs }) => ({
    sentenceId,
    startMs,
    endMs,
  }));
  const timeMap = {
    formatVersion: 1,
    episodeId,
    runs: [
      {
        durationMs,
        segments: windows.map(({ sentenceId, startMs, endMs }) => ({
          startMs,
          endMs,
          sentenceIds: [sentenceId],
        })),
        sentences: windows.map((window) => ({ ...window, source: 'segment' })),
      },
    ],
  };
  const cues = data.flatMap(({ objectId, x, y, w, h, startMs, endMs }) => [
    {
      id: `${objectId}/ink`,
      kind: 'ink',
      objectId,
      startMs,
      endMs: startMs + 300,
    },
    {
      id: `${objectId}/spotlight`,
      kind: 'spotlight',
      hole: [x - 12, y - 12, x + w + 12, y + h + 12],
      startMs: startMs + 300,
      endMs,
    },
    {
      id: `${objectId}/laser`,
      kind: 'laser',
      cx: x + w / 2,
      cy: y + h / 2,
      startMs: startMs + 600,
      endMs,
    },
  ]);
  return {
    name: 'synthetic PCM sentence windows',
    scene,
    run: { audioId: 'wave3-qa04-fixture', windows, canFinish: true },
    timeMap,
    cues,
    durationMs,
    audioDataUrl: null,
    audioDigest: null,
  };
}

let lessonName = 'synthetic PCM sentence windows';
let cases = [makeCase()];
if (values.artifact || values.audio) {
  assert(values.artifact, 'Supply the exact authorized artifact JSON');
  const manifest = JSON.parse(await readFile(values.artifact, 'utf8'));
  lessonName = manifest.name;
  cases = await Promise.all(
    (manifest.runs ?? [manifest]).map(async (item) => {
      const path = values.audio ?? resolve(dirname(values.artifact), item.audioFile);
      assert(
        !values.audio || !manifest.runs,
        'For several runs use each item’s audioFile, not --audio',
      );
      const bytes = await readFile(path);
      const contentType = {
        '.wav': 'audio/wav',
        '.mp3': 'audio/mpeg',
        '.ogg': 'audio/ogg',
        '.m4a': 'audio/mp4',
      }[extname(path).toLowerCase()];
      assert(contentType, 'Expected a locally saved WAV, MP3, OGG or M4A file');
      const audioDigest = createHash('sha256').update(bytes).digest('hex');
      if (item.expectedAudioSha256) assert.equal(audioDigest, item.expectedAudioSha256);
      assert(
        item.run.timeline,
        'Use the exact saved projected timeline for an authorized artifact',
      );
      return {
        ...item,
        audioDataUrl: `data:${contentType};base64,${bytes.toString('base64')}`,
        audioDigest,
      };
    }),
  );
}
const labels = cases.flatMap((item, i) => item.cues.map((cue) => `${i}:${cue.id}`));
assert(labels.length >= 30 && labels.length === new Set(labels).size);
const dslSource = {
  name: 'dsl-source',
  setup(plugin) {
    plugin.onResolve({ filter: /^@openmaic\/dsl$/ }, () => ({
      path: resolve(root, 'packages/@openmaic/dsl/src/index.ts'),
    }));
  },
};
if (!values.artifact) {
  const lesson = cases[0];
  const builder = await build({
    absWorkingDir: root,
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm',
    plugins: [dslSource],
    stdin: {
      loader: 'ts',
      resolveDir: root,
      contents:
        "export { buildWhiteboardEpisodeTimeline } from './lib/server/teaching-package/whiteboard-episode/timeline';",
    },
  });
  const mod = await import(
    `data:text/javascript;base64,${Buffer.from(builder.outputFiles[0].text).toString('base64')}`
  );
  lesson.run.timeline = mod.buildWhiteboardEpisodeTimeline(
    lesson.scene.content,
    lesson.timeMap,
  ).timeline;
}

// Append a fixture-only mount using the existing host, HTMLAudioElement and runtime bundle.
// The worktree and application sources stay untouched.
const extraMount = `
Object.assign(window, {
  mountSentenceTimingProbe(artifact, fixture, rate) {
    media.src = fixture.audioDataUrl ?? wavFixture(fixture.durationMs);
    document.documentElement.lang = 'ar';
    localStorage.setItem('locale', 'en-US');
    preview(createRoot(document.getElementById('fixture')!), artifact, fixture.scene,
      fixture.run, undefined, false, rate);
  },
});`;
const bundle = await build({
  absWorkingDir: root,
  entryPoints: [fixtureFile],
  bundle: true,
  write: false,
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [
    dslSource,
    {
      name: 'sentence-timing-fixture',
      setup(plugin) {
        plugin.onLoad({ filter: /staff-player\.fixture\.tsx$/ }, async ({ path }) => ({
          contents: (await readFile(path, 'utf8')) + extraMount,
          loader: 'tsx',
          resolveDir: resolve(root, 'e2e/whiteboard-runtime'),
        }));
      },
    },
  ],
});

function audioSampler() {
  const audio = window.fixtureMedia;
  const samples = [];
  const observe = () => {
    samples.push([performance.timeOrigin + performance.now(), audio.currentTime * 1000]);
    requestAnimationFrame(observe);
  };
  window.audioTimingProbe = samples;
  observe();
}

function visualSampler(cues) {
  const events = [],
    ongoing = new Set(),
    finishedInk = new Set();
  const visible = (element) => {
    if (!element) return false;
    const style = getComputedStyle(element);
    const bounds = element.getBoundingClientRect();
    return (
      style.visibility === 'visible' &&
      style.display !== 'none' &&
      Number(style.opacity) > 0.1 &&
      bounds.right >= 0 &&
      bounds.bottom >= 0 &&
      bounds.left < innerWidth &&
      bounds.top < innerHeight
    );
  };
  const sample = () => {
    const wall = performance.timeOrigin + performance.now();
    const spotlight = document.querySelector('#native-spotlight');
    const laser = document.querySelector('#native-laser');
    const showSpotlight = visible(spotlight),
      showLaser = visible(laser);
    const hole = spotlight
      ?.getAttribute('d')
      ?.match(/ M([\d.e+\-]+) ([\d.e+\-]+)H([\d.e+\-]+)V([\d.e+\-]+)H[\d.e+\-]+Z$/i)
      ?.slice(1)
      .map(Number);
    let matchedSpotlight = false,
      matchedLaser = false;
    for (const cue of cues) {
      let on, end;
      if (cue.kind === 'ink') {
        const shape = document.querySelector(
          `#layer > [data-id="${CSS.escape(cue.objectId)}"] path`,
        );
        const remaining = shape?.getAttribute('stroke-dashoffset');
        const seen = visible(shape);
        on = seen && (remaining === null || shape.getTotalLength() + 2 - Number(remaining) >= 1);
        end = seen && remaining === null && shape.getAttribute('stroke-dasharray') === null;
      } else if (cue.kind === 'spotlight') {
        on =
          showSpotlight &&
          hole?.every((coordinate, index) => Math.abs(coordinate - cue.hole[index]) < 0.1);
        matchedSpotlight ||= on;
        end = !on;
      } else {
        on =
          showLaser &&
          Math.abs(Number(laser.getAttribute('cx')) - cue.cx) < 0.1 &&
          Math.abs(Number(laser.getAttribute('cy')) - cue.cy) < 0.1;
        matchedLaser ||= on;
        end = !on;
      }
      if (on && !ongoing.has(cue.id) && !finishedInk.has(cue.id)) {
        ongoing.add(cue.id);
        events.push({ id: cue.id, edge: 'onset', wall });
      }
      if (end && ongoing.delete(cue.id)) {
        if (cue.kind === 'ink') finishedInk.add(cue.id);
        events.push({ id: cue.id, edge: 'end', wall });
      }
    }
    if (showSpotlight && !matchedSpotlight)
      events.push({ id: '#native-spotlight', edge: 'unknown', hole, wall });
    if (showLaser && !matchedLaser) events.push({ id: '#native-laser', edge: 'unknown', wall });
    requestAnimationFrame(sample);
  };
  window.renderTimingProbe = events;
  sample();
}

function mediaAt(wall, samples) {
  const afterIndex = samples.findIndex(([t]) => t >= wall);
  assert(afterIndex > 0, 'Rendered edge must be bracketed by clock samples');
  const [t0, m0] = samples[afterIndex - 1],
    [t1, m1] = samples[afterIndex];
  assert(t1 - t0 <= 125, `Clock sample gap ${t1 - t0} ms exceeds the measurement limit`);
  return m0 + (m1 - m0) * ((wall - t0) / (t1 - t0));
}

const browser = await chromium.launch();
const results = [];
try {
  for (const rate of rates) {
    for (const lesson of cases) {
      const context = await browser.newContext({
        locale: 'en-US',
        serviceWorkers: 'block',
        reducedMotion: 'no-preference',
      });
      try {
        const page = await context.newPage();
        const denied = [];
        await page.route('**/*', (route) => {
          const url = route.request().url();
          if (route.request().method() === 'GET' && url === `${origin}/`)
            return route.fulfill({
              contentType: 'text/html',
              body: '<!doctype html><meta charset="utf-8"><main id="fixture"></main><script src="/fixture.js"></script>',
            });
          if (route.request().method() === 'GET' && url === `${origin}/fixture.js`)
            return route.fulfill({
              contentType: 'text/javascript',
              body: bundle.outputFiles[0].text,
            });
          denied.push(url);
          return route.abort();
        });
        await page.goto(`${origin}/`);
        await page.evaluate(
          ({ artifact, fixture, speed }) =>
            window.mountSentenceTimingProbe(artifact, fixture, speed),
          {
            artifact: { html: runtime.html, sha256: runtime.sha256 },
            fixture: lesson,
            speed: rate,
          },
        );
        await page.locator('[data-whiteboard-host="ready"]').waitFor();
        await page.waitForFunction(() => Number.isFinite(window.fixtureMedia.duration));
        const actual = await page.evaluate(() => ({
          rate: window.fixtureMedia.playbackRate,
          durationMs: window.fixtureMedia.duration * 1000,
        }));
        assert.equal(actual.rate, rate);
        assert(
          Math.abs(actual.durationMs - lesson.durationMs) <= 5,
          'Pinned fixture duration does not match decoded audio',
        );
        const frame = await page
          .locator('iframe')
          .elementHandle()
          .then((handle) => handle.contentFrame());
        assert(frame, 'Missing isolated board iframe');
        await page.evaluate(audioSampler);
        await frame.evaluate(visualSampler, lesson.cues);
        await page.getByRole('button', { name: 'Play', exact: true }).click();
        if (rate === 1 && !values.artifact) {
          await page.waitForFunction(() => window.fixtureMedia.currentTime > 0.65);
          await page.getByRole('button', { name: 'Pause', exact: true }).click();
          const heldMs = await page.evaluate(() => window.fixtureMedia.currentTime * 1000);
          await new Promise((resolve) => setTimeout(resolve, 200));
          assert.equal(await page.evaluate(() => window.fixtureMedia.currentTime * 1000), heldMs);
          await page.getByRole('button', { name: 'Play', exact: true }).click();
        }
        await page.waitForFunction(() => window.fixtureMedia.ended, {
          timeout: 60_000,
        });
        await new Promise((resolve) => setTimeout(resolve, 90));
        const samples = await page.evaluate(() => window.audioTimingProbe);
        const events = await frame.evaluate(() => window.renderTimingProbe);
        const byCue = lesson.cues.map((cue) => {
          const onsets = events.filter((event) => event.id === cue.id && event.edge === 'onset');
          const ends = events.filter((event) => event.id === cue.id && event.edge === 'end');
          const onset = onsets[0],
            end = ends.at(-1);
          return {
            id: cue.id,
            expectedOnsetMs: cue.startMs,
            expectedEndMs: cue.endMs,
            onsetErrorMs: onset ? Math.round(mediaAt(onset.wall, samples) - cue.startMs) : null,
            endErrorMs: end ? Math.round(mediaAt(end.wall, samples) - cue.endMs) : null,
            gapsMs: onsets
              .slice(1)
              .map((edge, index) =>
                Math.round(mediaAt(edge.wall, samples) - mediaAt(ends[index].wall, samples)),
              ),
            reappearedAfterExpiry: onsets
              .slice(1)
              .some((edge) => mediaAt(edge.wall, samples) > cue.endMs),
          };
        });
        const unknown = events.filter(({ edge }) => edge === 'unknown');
        const obsolete = [
          ...new Set([
            ...unknown.map(({ id }) => id),
            ...byCue.filter((cue) => cue.reappearedAfterExpiry).map(({ id }) => id),
          ]),
        ];
        results.push({
          rate,
          name: lesson.name,
          mediaSha256: lesson.audioDigest,
          byCue,
          obsolete,
          denied: denied.length,
          unknown: unknown.map(({ id, hole }) => ({ id, hole })).slice(0, 25),
        });
      } finally {
        await context.close();
      }
    }
  }
} finally {
  await browser.close();
}
const summary = rates.map((rate) => {
  const groups = results.filter((result) => result.rate === rate);
  const byCue = groups.flatMap((result) => result.byCue);
  const count = byCue.length;
  const onsetPassCount = byCue.filter(
    ({ onsetErrorMs: n }) => n !== null && n >= -500 && n <= 300,
  ).length;
  const endPassCount = byCue.filter(({ endErrorMs: n }) => n !== null && Math.abs(n) <= 300).length;
  const hardOnsetBreaches = byCue.filter(
    ({ onsetErrorMs: n }) => n !== null && Math.abs(n) > 1000,
  ).length;
  const missing = byCue
    .filter(({ onsetErrorMs, endErrorMs }) => onsetErrorMs === null || endErrorMs === null)
    .map(({ id }) => id);
  const obsolete = groups.flatMap(({ obsolete }) => obsolete);
  const denied = groups.reduce((total, group) => total + group.denied, 0);
  return {
    rate,
    count,
    onsetPassCount,
    endPassCount,
    hardOnsetBreaches,
    missing,
    obsolete,
    denied,
    pass:
      count >= 30 &&
      onsetPassCount / count >= 0.9 &&
      endPassCount / count >= 0.9 &&
      !hardOnsetBreaches &&
      !missing.length &&
      !obsolete.length &&
      !denied,
  };
});
for (const group of summary) console.log(JSON.stringify(group));
const report = {
  lesson: lessonName,
  runtimeSha256: runtime.sha256,
  summary,
  results,
};
if (values.output) await writeFile(values.output, JSON.stringify(report, null, 2) + '\n');
if (summary.some((result) => !result.pass)) process.exitCode = 1;
