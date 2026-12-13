import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { renderComparisonView } from '../../components/compare/comparison-view';

const origin = 'http://127.0.0.1:39127';
type FixtureBundle = { html: string; sha256: string; script: string };
const bundles = new Map<string, FixtureBundle>();

function fixtureBundle(profile = 'default') {
  const cached = bundles.get(profile);
  if (cached) return cached;
  const bundle = JSON.parse(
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
          "const vitest = createRequire(root.resolve('vitest/package.json'));",
          "const vite = createRequire(vitest.resolve('vite/package.json'));",
          "const esbuild = vite('esbuild');",
          'const result = await esbuild.build({',
          "entryPoints: ['e2e/whiteboard-runtime/staff-player.fixture.tsx'], bundle: true, write: false, jsx: 'automatic',",
          "plugins: [{ name: 'dsl-source', setup(build) {",
          "  build.onResolve({ filter: /^@openmaic\\/dsl$/ }, () => ({ path: process.cwd() + '/packages/@openmaic/dsl/src/index.ts' }));",
          '}}],',
          "define: { 'process.env.NODE_ENV': '\"production\"' },",
          '});',
          'process.stdout.write(JSON.stringify({ ...getRuntimeDocument(process.argv[1]), script: result.outputFiles[0].text }));',
        ].join('\n'),
        profile,
      ],
      { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
    ),
  ) as FixtureBundle;
  bundles.set(profile, bundle);
  return bundle;
}

async function openFixture(
  page: Page,
  fault?: 'digest' | 'raster',
  continuousIndex?: number | 'camera',
  requestedRate?: number,
) {
  const { html, sha256, script } = fixtureBundle();
  const denied: string[] = [];
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (url === origin + '/') {
      return route.fulfill({
        contentType: 'text/html',
        body: '<!DOCTYPE html><html><body><main id="fixture"></main><script src="/fixture.js"></script></body></html>',
      });
    }
    if (url === origin + '/fixture.js') {
      return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script });
    }
    denied.push(url);
    return route.abort();
  });
  await page.goto(origin + '/');
  await page.evaluate(
    ({ html, sha256, fault, continuousIndex, requestedRate }) => {
      localStorage.setItem('locale', 'en-US');
      const fixture = window as unknown as {
        mountWhiteboardFixture: (
          artifact: { html: string; sha256: string },
          fault?: 'digest' | 'raster',
          requestedRate?: number,
        ) => void;
        mountContinuousWhiteboardFixture: (
          artifact: { html: string; sha256: string },
          index: number,
          requestedRate?: number,
        ) => void;
        mountWhiteboardCameraFixture(artifact: { html: string; sha256: string }): void;
      };
      if (continuousIndex === undefined)
        fixture.mountWhiteboardFixture({ html, sha256 }, fault, requestedRate);
      else if (continuousIndex === 'camera') fixture.mountWhiteboardCameraFixture({ html, sha256 });
      else
        fixture.mountContinuousWhiteboardFixture({ html, sha256 }, continuousIndex, requestedRate);
    },
    {
      html,
      sha256: fault === 'digest' ? '0'.repeat(64) : sha256,
      fault,
      continuousIndex,
      requestedRate,
    },
  );
  return denied;
}

test.use({ locale: 'en-US', contextOptions: { reducedMotion: 'reduce' } });

test('comparison panes keep their runtime, ink and decoded audio controls independent', async ({
  page,
}) => {
  const { html, sha256, script } = fixtureBundle();
  const galleryPath = '/api/teaching-packages/compare';
  const panes = [
    {
      teachingMode: 'slide',
      versionId: 'v1',
      versionNumber: 1,
      stageId: 'candidate-a',
      revision: 4,
    },
    {
      teachingMode: 'whiteboard',
      versionId: 'v1',
      versionNumber: 1,
      stageId: 'candidate-b',
      revision: 7,
    },
  ] as const;
  await page.route('**/*', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === galleryPath) {
      return route.fulfill({
        contentType: 'text/html',
        body: renderComparisonView(
          panes.map((candidate) => ({ candidate, review: null })),
          'en',
        ),
      });
    }
    if (path === '/fixture.js') {
      return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script });
    }
    if (panes.some(({ stageId }) => path === `/classroom/${stageId}`)) {
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><main id="fixture"></main><script src="/fixture.js"></script>',
      });
    }
    return route.abort();
  });

  await page.goto(origin + galleryPath);
  const frames = await Promise.all(
    panes.map(async ({ stageId }) => {
      const iframe = await page.locator(`iframe[src^="/classroom/${stageId}"]`).elementHandle();
      const frame = await iframe!.contentFrame();
      expect(frame).not.toBeNull();
      await frame!.waitForFunction(() => 'mountWhiteboardFixture' in window);
      await frame!.evaluate(
        (artifact) =>
          (
            window as unknown as {
              mountWhiteboardFixture: (runtime: { html: string; sha256: string }) => void;
            }
          ).mountWhiteboardFixture(artifact),
        { html, sha256 },
      );
      await expect(frame!.locator('[data-whiteboard-host]')).toHaveAttribute(
        'data-whiteboard-host',
        'ready',
      );
      return frame!;
    }),
  );
  const [left, right] = frames;
  const ink = (frame: (typeof frames)[number]) =>
    frame.frameLocator('[data-whiteboard-host] iframe').locator('[data-id="first"]');
  const time = (frame: (typeof frames)[number]) =>
    frame.evaluate(
      () => (window as unknown as { fixtureMedia: HTMLAudioElement }).fixtureMedia.currentTime,
    );
  await left.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(ink(left)).toBeAttached();
  await expect(ink(right)).toHaveCount(0);
  expect(await time(right)).toBe(0);
  await left.getByRole('button', { name: 'Pause', exact: true }).click();
  const leftPaused = await time(left);
  await right.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(ink(right)).toBeAttached();
  await expect.poll(() => time(right)).toBeGreaterThan(0);
  expect(await time(left)).toBe(leftPaused);
});

test('plays just the signed current step and rechecks the server at the end of each clip', ({
  page,
}) => exerciseSignedStep(page));

test('W2-06 replays only the authorized signed step when the board cannot load', ({ page }) =>
  exerciseSignedStep(page, true));

async function exerciseSignedStep(page: Page, failedRuntime = false) {
  const { html, sha256, script } = fixtureBundle();
  const diagnostics = failureDiagnostics(page);
  const scenePath = '/api/persistence/documents/preview/scenes/scene';
  const audioUrl = (step: number) =>
    `/api/classroom-media/preview/audio/tts-step-${step}.wav?wbAudio=clip${step}.${'a'.repeat(64)}`;
  const requestedAudio: string[] = [];
  let authorizedStep = 1;
  let scene: Record<string, unknown> | undefined;
  let clips: Buffer[];
  await page.context().addCookies([
    {
      name: 'teaching_package_grant',
      value: 'signed-fixture-grant',
      domain: new URL(origin).hostname,
      path: '/api',
      httpOnly: true,
    },
  ]);
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.href === origin + '/') {
      return route.fulfill({
        contentType: 'text/html',
        body: '<!DOCTYPE html><html><body><main id="fixture"></main><script src="/fixture.js"></script></body></html>',
      });
    }
    if (url.href === origin + '/fixture.js') {
      return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script });
    }
    if (url.href === origin + '/api/teaching-packages/whiteboard-runtime/preview') {
      expect(route.request().headers()['x-learner-key']).toBe('tp:fixture-learner');
      return route.fulfill({
        contentType: 'text/plain',
        headers: { 'x-kafuo-whiteboard-runtime-sha256': sha256 },
        body: failedRuntime ? html + '\n' : html,
      });
    }
    if (url.origin === origin && url.pathname === scenePath && scene) {
      expect(route.request().headers()['x-learner-key']).toBe('tp:fixture-learner');
      if (url.searchParams.get('whiteboardFallback') === '1') {
        expect(JSON.parse(route.request().headers()['x-kafuo-whiteboard-completion']!)).toEqual({
          audioUrl: audioUrl(2),
          sentenceId: 'second',
        });
        return route.fulfill({
          json: {
            stepId: 'step-second',
            boardHeight: 1,
            bands: [
              {
                top: 0,
                width: 1600,
                height: 1,
                pngBase64:
                  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a11sAAAAASUVORK5CYII=',
              },
            ],
          },
        });
      }
      expect(route.request().headers()['x-kafuo-client-capabilities']).toContain(
        `whiteboard_runtime_sha256:${sha256}`,
      );
      const first = authorizedStep === 1 ? 'first' : 'second';
      const stepId = `step-${first}`;
      const content = scene.content as { program: { steps: object[] } };
      return route.fulfill({
        json: {
          ...scene,
          content: {
            ...content,
            program: { ...content.program, steps: content.program.steps.slice(0, authorizedStep) },
            narration: {
              stepId,
              audioUrl: audioUrl(authorizedStep),
              durationMs: 1100,
              sentences: [{ sentenceId: first, startMs: 0, endMs: 1100, source: 'segment' }],
              timeline: {
                formatVersion: 1,
                episodeId: 'episode',
                entries: [
                  { kind: 'op', stepId, opIndex: 0, sentenceId: first, startMs: 350, endMs: 900 },
                ],
              },
            },
          },
        },
      });
    }
    if (url.origin === origin && url.pathname.startsWith('/api/classroom-media/')) {
      const path = url.pathname + url.search;
      requestedAudio.push(path);
      expect((await route.request().allHeaders()).cookie).toContain(
        'teaching_package_grant=signed-fixture-grant',
      );
      if (path === audioUrl(authorizedStep)) {
        const bytes = clips[authorizedStep - 1]!;
        return route.fulfill({
          status: 206,
          contentType: 'audio/wav',
          body: bytes,
          headers: { 'content-range': `bytes 0-${bytes.length - 1}/${bytes.length}` },
        });
      }
      return route.fulfill({ status: 404 });
    }
    return route.abort();
  });
  await page.goto(origin + '/');
  const fixture = await page.evaluate(() => {
    localStorage.setItem('locale', 'en-US');
    document.cookie = 'teaching_package_learner_key=tp:fixture-learner; Path=/';
    const hooks = window as unknown as {
      signedWhiteboardFixtureScene: Record<string, unknown>;
      signedWhiteboardFixtureWav: (durationMs: number, frequency: number) => string;
    };
    return {
      scene: hooks.signedWhiteboardFixtureScene,
      clips: [440, 660].map(
        (frequency) => hooks.signedWhiteboardFixtureWav(1100, frequency).split(',')[1]!,
      ),
    };
  });
  scene = fixture.scene;
  clips = fixture.clips.map((base64) => Buffer.from(base64, 'base64'));
  await page.evaluate(() => {
    const hooks = window as unknown as { mountSignedWhiteboardFixture: () => void };
    hooks.mountSignedWhiteboardFixture();
  });

  const host = page.locator('[data-whiteboard-host]');
  const board = page.frameLocator('iframe');
  const first = board.locator('[data-id="first"] path');
  const second = board.locator('[data-id="second"] path');
  const play = page.getByRole('button', { name: 'Play', exact: true });
  if (failedRuntime) {
    await expect(page.getByRole('status')).toHaveText('The whiteboard is unavailable.');
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toContain('"code":"artifact_invalid"');
    await expect(page.locator('iframe, img[src^="data:image/png"]')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Finished board' })).toHaveCount(0);
    expect(requestedAudio).toEqual([]);
    await play.click();
    await expect(page.locator('body')).toHaveAttribute('data-mode', 'finished');
    await page.getByRole('button', { name: 'Restart', exact: true }).click();
    await expect(page.locator('body')).toHaveAttribute('data-mode', 'finished');
    await expect(page.locator('body')).not.toHaveAttribute('data-observed-sentence', /.+/);
    await expect(page.locator('[data-signed-step]')).toHaveAttribute(
      'data-signed-step',
      'step-first',
    );
    expect(requestedAudio).toEqual([audioUrl(1), audioUrl(1)]);
    return;
  }

  await expect(host).toHaveAttribute('data-whiteboard-host', 'ready');
  expect(requestedAudio).toEqual([]);
  const held = page.waitForResponse(origin + scenePath);
  await expect(page.locator('body')).not.toHaveAttribute('data-observed-sentence', /.+/);
  await play.click();
  await expect(first).toBeAttached();
  await expect(second).toHaveCount(0);
  await expect(page.locator('body')).toHaveAttribute('data-mode', 'finished');
  await expect(page.locator('body')).toHaveAttribute('data-observed-sentence', 'first');
  await held;
  expect(requestedAudio).toEqual([audioUrl(1)]);
  await expect(second).toHaveCount(0);

  const refreshed = page.waitForResponse(origin + scenePath);
  const replayed = page.waitForResponse(origin + audioUrl(1));
  await play.click();
  expect((await replayed).status()).toBe(206);
  authorizedStep = 2;
  await expect(second).toHaveCount(0);
  await refreshed;
  await expect(page.locator('[data-signed-step]')).toHaveAttribute(
    'data-signed-step',
    'step-second',
  );
  await expect(page.locator('body')).not.toHaveAttribute('data-observed-sentence', /.+/);
  await expect(first).toBeAttached();
  await expect(second).toHaveCount(0);
  expect(requestedAudio).toEqual([audioUrl(1), audioUrl(1)]);
  await play.click();
  await expect(first).toBeAttached();
  await expect(second).toBeAttached();
  await expect(page.locator('body')).toHaveAttribute('data-mode', 'finished');
  expect(requestedAudio).toEqual([audioUrl(1), audioUrl(1), audioUrl(2)]);
  await expect(page.locator('body')).toHaveAttribute('data-observed-sentence', 'second');
  await page
    .frames()
    .at(-1)!
    .evaluate(() =>
      parent.postMessage(
        {
          channel: 'kafuo-whiteboard',
          v: 1,
          kind: 'error',
          code: 'sentence_failed',
          message: 'Fixture rendering failure',
        },
        '*',
      ),
    );
  await expect(page.locator('img[src^="data:image/png"]')).toBeVisible();
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.locator('[data-whiteboard-host]')).toHaveAttribute(
    'data-whiteboard-host',
    'ready',
  );
  await expect(page.locator('img[src^="data:image/png"]')).toHaveCount(0);
}

for (const mode of ['pause', 'activity', 'comparison', 'runtime failure'] as const) {
  const failedRuntime = mode === 'runtime failure';
  const title =
    mode === 'comparison'
      ? 'staff comparison opens the next measured run only after Play is pressed at its hold'
      : failedRuntime
        ? 'W2-06 keeps author narration and its authored pause after the board fails'
        : `author playback opens the next measured run only after its authored ${mode}`;
  test(title, async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    const { html, sha256, script } = fixtureBundle();
    const comparison = mode === 'comparison';
    const path = comparison
      ? '/api/teaching-packages/whiteboard-comparison/preview/scene'
      : '/api/persistence/documents/preview/scenes/scene';
    const requestedRuns: string[] = [];
    const played: string[] = [];
    const durationMs = 650;
    const ids = ['first', 'second'];
    const kind = mode === 'pause' || failedRuntime ? 'pause' : 'activity';
    const hold =
      kind === 'pause'
        ? { id: 'reflect', type: kind, purpose: 'observation', resume: 'learner' }
        : {
            id: 'reflect',
            type: kind,
            pattern: 'understanding_check',
            prompt: 'What is 1 + 1?',
            inputType: 'numeric',
            evaluation: 'deterministic',
            key: { kind: 'numeric', value: '2' },
            authority: { source: 'calculation' },
          };
    const windows = ids.map((sentenceId) => ({ sentenceId, startMs: 0, endMs: durationMs }));
    const timeline = {
      formatVersion: 1,
      episodeId: 'episode',
      entries: ids.map((sentenceId) => ({
        kind: 'op',
        stepId: `step-${sentenceId}`,
        opIndex: 0,
        sentenceId,
        startMs: 100,
        endMs: 500,
      })),
      participation: [{ kind, actionId: hold.id, runBoundary: 1, atMs: durationMs }],
    };
    const timeMap = {
      formatVersion: 1,
      episodeId: 'episode',
      runs: windows.map((window) => ({
        durationMs,
        segments: [{ startMs: 0, endMs: durationMs, sentenceIds: [window.sentenceId] }],
        sentences: [{ ...window, source: 'segment' }],
      })),
    };
    const makeRun = (index: number) => ({
      audioId: `/api/classroom-media/preview/audio/tts-${ids[index]}.wav`,
      startSentenceId: ids[index],
      canFinish: false,
      timeline,
      windows: [windows[index]],
    });
    let scene: unknown;
    let bytes: Buffer;
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/')
        return route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><main id="fixture"></main><script src="/fixture.js"></script>',
        });
      if (url.pathname === '/fixture.js')
        return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script });
      if (url.pathname === '/api/stages/preview/scene-revisions')
        return route.fulfill({ json: { rev: 3, scenes: [{ id: 'scene', order: 0, rev: 2 }] } });
      if (url.pathname === path) {
        expect(url.searchParams.get('revision')).toBe('3');
        if (comparison) expect(url.searchParams.get('version')).toBe('fixture-version');
        const selected = url.searchParams.get('run');
        if (selected !== null) {
          requestedRuns.push(selected);
          return route.fulfill({
            json: {
              runIndex: Number(selected),
              speechActionId: ids[Number(selected)],
              run: makeRun(Number(selected)),
            },
          });
        }
        return route.fulfill({
          json: {
            artifact: { html, sha256 },
            scene,
            run: makeRun(0),
            predecessors: [],
            teachingModel: { key: 'g5', version: 'g5.v16' },
            participation: { timeMap, timeline, speechActionIds: ids, actions: [hold] },
          },
        });
      }
      if (url.pathname === makeRun(0).audioId || url.pathname === makeRun(1).audioId) {
        played.push(url.pathname);
        return route.fulfill({ contentType: 'audio/wav', body: bytes });
      }
      return route.abort();
    });
    await page.goto(origin + '/');
    expect(pageErrors).toEqual([]);
    const input = await page.evaluate((duration) => {
      localStorage.setItem('locale', 'en-US');
      const hooks = window as unknown as {
        signedWhiteboardFixtureScene: unknown;
        signedWhiteboardFixtureWav: (ms: number) => string;
      };
      return {
        scene: hooks.signedWhiteboardFixtureScene,
        base64: hooks.signedWhiteboardFixtureWav(duration).split(',')[1]!,
      };
    }, durationMs);
    scene = input.scene;
    bytes = Buffer.from(input.base64, 'base64');
    await page.evaluate((comparison) => {
      (
        window as unknown as { mountAuthorWhiteboardFixture: (comparison: boolean) => void }
      ).mountAuthorWhiteboardFixture(comparison);
    }, comparison);
    const board = page.frameLocator('[data-whiteboard-host] iframe');
    await expect(page.locator('[data-whiteboard-host]')).toHaveAttribute(
      'data-whiteboard-host',
      'ready',
    );
    if (failedRuntime) {
      await page.locator('[data-whiteboard-host] iframe').dispatchEvent('error');
      await expect(page.getByRole('status')).toHaveText('The whiteboard is unavailable.');
      await expect(page.locator('iframe')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Restart', exact: true })).toBeEnabled();
    }
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    const activityPanel = page.getByTestId('dg5-activity-panel');
    const holdControl = comparison
      ? page.getByRole('button', { name: 'Play', exact: true })
      : kind === 'pause'
        ? page.getByRole('button', { name: 'Continue hold' })
        : activityPanel.getByRole('button', { name: 'Continue', exact: true });
    if (comparison) {
      await expect(page.locator('body')).toHaveAttribute('data-mode', 'paused');
      await expect(activityPanel).toHaveCount(0);
    } else if (kind === 'pause') await expect(holdControl).toBeVisible();
    else {
      await expect(activityPanel).toHaveAttribute('data-phase', 'answering');
      await activityPanel.getByRole('textbox').fill('2');
      await expect(activityPanel).toHaveAttribute('data-phase', 'answering');
      await activityPanel.getByRole('button', { name: 'Submit', exact: true }).click();
      await expect(activityPanel).toHaveAttribute('data-phase', 'evaluated');
    }
    if (!failedRuntime) {
      await expect(board.locator('[data-id="first"]')).toBeAttached();
      await expect(board.locator('[data-id="second"]')).toHaveCount(0);
    }
    expect(requestedRuns).toEqual(['0']);
    expect(played).toEqual([makeRun(0).audioId]);
    await holdControl.click();
    if (!failedRuntime) {
      await expect(board.locator('[data-id="first"]')).toBeAttached();
      await expect(board.locator('[data-id="second"]')).toBeAttached();
    }
    await expect(page.locator('body')).toHaveAttribute('data-mode', 'finished');
    expect(requestedRuns).toEqual(['0', '1']);
    expect(played).toEqual(ids.map((_id, index) => makeRun(index).audioId));
  });
}

test('drives native markup with decoded local audio through the sandbox and Kafuo controls', async ({
  page,
}) => {
  const denied = await openFixture(page);
  const host = page.locator('[data-whiteboard-host]');
  const board = page.frameLocator('iframe');
  await expect(host).toHaveAttribute('data-whiteboard-host', 'ready');
  await expect(page.locator('iframe')).toHaveAttribute('sandbox', 'allow-scripts');
  await page.getByLabel('Auto-advance').uncheck();
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(board.locator('[data-id="first"] path')).toBeAttached();
  await expect(board.locator('[data-id="first"] path')).not.toHaveAttribute('stroke-dasharray');
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  const mediaTime = () =>
    page.evaluate(
      () => (window as unknown as { fixtureMedia: HTMLAudioElement }).fixtureMedia.currentTime,
    );
  const stopped = await mediaTime();
  await expect.poll(mediaTime).toBe(stopped);
  expect(stopped).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(page.locator('body')).toHaveAttribute('data-mode', 'paused');
  await expect(board.locator('[data-id="second"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Next step' }).click();
  await expect(board.locator('[data-id="second"]')).toBeAttached();
  await page.getByRole('button', { name: 'Restart' }).click();
  await expect(board.locator('[data-id="second"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Finished board' }).click();
  await expect(board.locator('#layer > g')).toHaveCount(2);
  await expect(page.locator('body')).toHaveAttribute('data-mode', 'finished');
  expect(denied).toEqual([]);
});

test('paints verified inline rasters from the signed step without requesting a raster URL', async ({
  page,
}) => {
  const { html, sha256, script } = fixtureBundle('native-rasters');
  const scenePath = '/api/persistence/documents/preview/scenes/scene';
  const audioPath = `/api/classroom-media/preview/audio/tts-step-1.wav?wbAudio=clip1.${'a'.repeat(64)}`;
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const imageDigest = createHash('sha256').update(Buffer.from(png, 'base64')).digest('hex');
  const unexpected: string[] = [];
  let valid = true;
  let clip: Buffer | undefined;
  await page.context().addCookies([
    {
      name: 'teaching_package_grant',
      value: 'signed-fixture-grant',
      domain: new URL(origin).hostname,
      path: '/api',
      httpOnly: true,
    },
  ]);
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.href === origin + '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><main id="fixture"></main><script src="/fixture.js"></script>',
      });
    if (url.href === origin + '/fixture.js')
      return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script });
    if (url.href === origin + '/api/teaching-packages/whiteboard-runtime/preview')
      return route.fulfill({
        contentType: 'text/plain',
        headers: { 'x-kafuo-whiteboard-runtime-sha256': sha256 },
        body: html,
      });
    if (url.href === origin + scenePath) {
      expect(route.request().headers()['x-kafuo-client-capabilities']).toContain(
        `whiteboard_runtime_sha256:${sha256}`,
      );
      return route.fulfill({
        json: {
          id: 'scene',
          stageId: 'preview',
          type: 'whiteboard-episode',
          title: 'الصورة',
          order: 0,
          content: {
            type: 'whiteboard-episode',
            formatVersion: 1,
            program: {
              episodeId: 'episode',
              title: 'الصورة',
              lang: 'ar',
              steps: [
                {
                  id: 'step',
                  title: 'الصورة',
                  say: 'نقرأ الصورة.',
                  sentences: [{ id: 'spoken', text: 'نقرأ الصورة.' }],
                  ops: [
                    {
                      op: 'image',
                      id: 'approved-raster',
                      src: 'src-1',
                      x: 100,
                      y: 150,
                      w: 320,
                      h: 300,
                    },
                  ],
                },
              ],
            },
            rasters: [
              {
                ref: 'src-1',
                mime: 'image/png',
                sha256: valid ? imageDigest : '0'.repeat(64),
                base64: png,
              },
            ],
            narration: {
              stepId: 'step',
              audioUrl: audioPath,
              durationMs: 1000,
              sentences: [{ sentenceId: 'spoken', startMs: 0, endMs: 1000 }],
              timeline: {
                formatVersion: 1,
                episodeId: 'episode',
                entries: [
                  {
                    kind: 'op',
                    stepId: 'step',
                    opIndex: 0,
                    sentenceId: 'spoken',
                    startMs: 100,
                    endMs: 700,
                  },
                ],
              },
            },
          },
        },
      });
    }
    if (url.href === origin + audioPath && clip)
      return route.fulfill({
        status: 206,
        contentType: 'audio/wav',
        body: clip,
        headers: { 'content-range': `bytes 0-${clip.length - 1}/${clip.length}` },
      });
    unexpected.push(url.href);
    return route.abort();
  });
  await page.goto(origin + '/');
  const audio = await page.evaluate(() => {
    localStorage.setItem('locale', 'en-US');
    document.cookie = 'teaching_package_learner_key=tp:fixture-learner; Path=/';
    const fixture = window as unknown as {
      signedWhiteboardFixtureWav: (durationMs: number, frequency: number) => string;
      mountSignedWhiteboardFixture: () => void;
    };
    fixture.mountSignedWhiteboardFixture();
    return fixture.signedWhiteboardFixtureWav(1000, 440).split(',')[1]!;
  });
  clip = Buffer.from(audio, 'base64');
  await expect(page.locator('[data-whiteboard-host]')).toHaveAttribute(
    'data-whiteboard-host',
    'ready',
  );
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  const raster = page.frameLocator('iframe').locator('[data-id="approved-raster"] image');
  await expect(raster).toBeVisible();
  await expect(raster).toHaveAttribute('href', `data:image/png;base64,${png}`);
  expect(
    await raster.evaluate(async (element) => {
      const image = new Image();
      image.src = element.getAttribute('href')!;
      await image.decode();
      return [image.naturalWidth, image.naturalHeight];
    }),
  ).toEqual([1, 1]);
  valid = false;
  const invalid = page.waitForResponse(origin + scenePath);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await invalid;
  await expect(page.locator('iframe')).toHaveCount(0);
  expect(unexpected).toEqual([]);
});

const previewHost = (page: Page) => page.locator('[data-whiteboard-host]');
const previewInk = (page: Page) =>
  page.frameLocator('[data-whiteboard-host] iframe').locator('#layer');

async function selectPreview(page: Page, index: number, stageId?: string) {
  await page.evaluate(
    ({ index, stageId }) => {
      const fixture = window as unknown as {
        selectWhiteboardFixture(index: number, stageId?: string): void;
      };
      fixture.selectWhiteboardFixture(index, stageId);
    },
    { index, stageId },
  );
  await expect(page.locator('body')).toHaveAttribute(
    'data-preview-episode',
    'episode-' + (index + 1),
  );
}

function playedAudio(page: Page) {
  return page.evaluate(
    () => (window as unknown as { fixturePlayedAudio: string[] }).fixturePlayedAudio,
  );
}

async function playbackRates(page: Page) {
  const audio = await page.evaluate(
    () => (window as unknown as { fixtureMedia: HTMLAudioElement }).fixtureMedia.playbackRate,
  );
  const board = await page
    .frameLocator('iframe')
    .locator('html')
    .evaluate(
      () => (window as unknown as { __wb: { playback: { speed: number } } }).__wb.playback.speed,
    );
  return { audio, board };
}

test('uses only the approved native rates for decoded audio and board playback', async ({
  page,
}) => {
  const denied = await openFixture(page, undefined, undefined, 2);
  const speeds = page.getByRole('combobox', { name: 'Playback speed' });
  await expect(speeds.locator('option')).toHaveText(['0.75×', '1×', '1.5×']);
  await expect(speeds).toHaveValue('1');
  await expect(previewHost(page)).toHaveAttribute('data-whiteboard-host', 'ready');
  await expect.poll(() => playbackRates(page)).toEqual({ audio: 1, board: 1 });

  await speeds.selectOption('0.75');
  await expect.poll(() => playbackRates(page)).toEqual({ audio: 0.75, board: 0.75 });
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(previewInk(page).locator('[data-id="first"]')).toHaveCount(1);
  await expect(page.locator('body')).toHaveAttribute('data-mode', 'playing');
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(page.locator('body')).toHaveAttribute('data-mode', 'paused');
  await expect(previewInk(page).locator('[data-id="second"]')).toHaveCount(0);
  const time = () =>
    page.evaluate(
      () => (window as unknown as { fixtureMedia: HTMLAudioElement }).fixtureMedia.currentTime,
    );
  const pausedAt = await time();
  expect(pausedAt).toBeGreaterThan(0);

  await speeds.selectOption('1.5');
  await expect.poll(() => playbackRates(page)).toEqual({ audio: 1.5, board: 1.5 });
  expect(await time()).toBe(pausedAt);
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(previewInk(page).locator('[data-id="second"]')).toHaveCount(1);
  await expect(page.locator('body')).toHaveAttribute('data-mode', 'finished');
  expect(await playedAudio(page)).toEqual(['local-narration']);

  await speeds.selectOption('1');
  await page.getByRole('button', { name: 'Restart' }).click();
  await expect.poll(() => playbackRates(page)).toEqual({ audio: 1, board: 1 });
  await expect(previewInk(page).locator('[data-id="second"]')).toHaveCount(0);
  await expect(page.locator('body')).toHaveAttribute('data-speech', 'first');
  expect(await playedAudio(page)).toEqual(['local-narration', 'local-narration']);
  expect(denied).toEqual([]);
});

const playerLanguageKey = 'whiteboard-player-ui-locale';

test('switches only native controls and remembers the language across stage changes and reload', async ({
  page,
}) => {
  await page.addInitScript((key) => {
    if (window !== window.top) return;
    if (!localStorage.getItem(key)) localStorage.setItem(key, 'not-a-player-language');
  }, playerLanguageKey);
  const denied = await openFixture(page, undefined, 0);
  const host = previewHost(page);
  const ink = previewInk(page);
  const frameDocument = page.frameLocator('iframe').locator('html');
  const english = page.getByRole('combobox', { name: 'Controls language' });
  await expect(english).toHaveValue('en-US');
  await expect(english.locator('option')).toHaveText(['简体中文', 'English', 'العربية']);
  await expect(host).toHaveAttribute('data-whiteboard-host', 'ready');
  await frameDocument.evaluate((element) => {
    element.dataset.languageCheck = 'same-document';
  });

  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(ink.locator('[data-id="axis"]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  const audioTime = () =>
    page.evaluate(
      () => (window as unknown as { fixtureMedia: HTMLAudioElement }).fixtureMedia.currentTime,
    );
  const pausedAt = await audioTime();
  const pausedInk = await ink.innerHTML();
  expect(pausedAt).toBeGreaterThan(0);

  await english.selectOption('ar-SA');
  const arabic = page.getByRole('combobox', { name: 'لغة أدوات التحكم' });
  await expect(arabic).toHaveValue('ar-SA');
  await expect(page.getByRole('combobox', { name: 'سرعة التشغيل' })).toHaveValue('1');
  await expect(page.locator('[lang="ar-SA"]').filter({ has: arabic })).toHaveAttribute(
    'dir',
    'rtl',
  );
  await expect(page.locator('iframe')).toHaveAttribute('title', 'سبورة الشرح');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en-US');
  await expect(frameDocument).toHaveAttribute('lang', 'en');
  await expect(frameDocument).toHaveAttribute('data-language-check', 'same-document');
  await expect(page.locator('body')).toHaveAttribute(
    'data-speech',
    'Draw the axis and its temporary mark.',
  );
  expect(await audioTime()).toBe(pausedAt);
  expect(await ink.innerHTML()).toBe(pausedInk);
  expect(await playedAudio(page)).toEqual(['local-episode-1']);

  await arabic.selectOption('zh-CN');
  const chinese = page.getByRole('combobox', { name: '控件语言' });
  await expect(chinese).toHaveValue('zh-CN');
  await expect(page.getByRole('combobox', { name: '播放速度' })).toHaveValue('1');
  await expect(page.locator('iframe')).toHaveAttribute('title', '教学白板');
  await selectPreview(page, 1, 'language-test-stage');
  await expect(chinese).toHaveValue('zh-CN');
  await expect(host).toHaveAttribute('data-whiteboard-host', 'ready');
  await expect(page.getByRole('button', { name: '播放', exact: true })).toBeVisible();
  expect(await playedAudio(page)).toEqual(['local-episode-1']);

  await page.reload();
  const { html, sha256 } = fixtureBundle();
  await page.evaluate(
    (artifact) => {
      const fixture = window as unknown as {
        mountContinuousWhiteboardFixture(
          artifact: { html: string; sha256: string },
          index: number,
        ): void;
      };
      fixture.mountContinuousWhiteboardFixture(artifact, 1);
    },
    { html, sha256 },
  );
  await expect(chinese).toHaveValue('zh-CN');
  await expect(host).toHaveAttribute('data-whiteboard-host', 'ready');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en-US');
  expect(
    await page.evaluate(
      ({ key }) => ({
        app: localStorage.getItem('locale'),
        player: localStorage.getItem(key),
      }),
      { key: playerLanguageKey },
    ),
  ).toEqual({ app: 'en-US', player: 'zh-CN' });
  expect(await playedAudio(page)).toEqual([]);
  expect(denied).toEqual([]);
});

test('uses the inherited controls language when preference storage is unavailable', async ({
  page,
}) => {
  await page.addInitScript((key) => {
    if (window !== window.top) return;
    const { getItem, setItem } = Storage.prototype;
    Storage.prototype.getItem = function (name) {
      if (name === key) throw new Error('Blocked player preference');
      return getItem.call(this, name);
    };
    Storage.prototype.setItem = function (name, value) {
      if (name === key) throw new Error('Blocked player preference');
      setItem.call(this, name, value);
    };
  }, playerLanguageKey);

  const denied = await openFixture(page, 'digest');
  const fallback = page.getByRole('combobox', { name: 'Controls language' });
  await expect(fallback).toHaveValue('en-US');
  await expect(page.getByRole('status')).toHaveText('The whiteboard is unavailable.');
  await fallback.selectOption('ar-SA');
  await expect(page.getByRole('combobox', { name: 'لغة أدوات التحكم' })).toHaveValue('ar-SA');
  await expect(page.getByRole('status')).toHaveText('السبورة غير متاحة.');
  expect(await playedAudio(page)).toEqual([]);
  expect(denied).toEqual([]);
});

test('preserves one board across three native previews and rebuilds the same episode-three prefix on reload', async ({
  page,
}) => {
  const denied = await openFixture(page, undefined, 0);
  const host = previewHost(page);
  const ink = previewInk(page);
  const document = page.frameLocator('[data-whiteboard-host] iframe').locator('html');
  await expect(host).toHaveAttribute('data-whiteboard-host', 'ready');
  await document.evaluate((element) => {
    element.dataset.continuity = 'same-document';
  });
  await page.getByRole('button', { name: 'Finished board' }).click();
  await expect(ink.locator('[data-id="temporary"]')).toHaveCount(1);

  await selectPreview(page, 1);
  await expect(host).toHaveAttribute('data-whiteboard-host', 'ready');
  await expect(ink.locator('[data-id="axis"]')).toHaveCount(1);
  await expect(ink.locator('[data-id="temporary"]')).toHaveCount(1);
  await expect(ink.locator('[data-id="example"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Finished board' }).click();
  await expect(ink.locator(':scope > g')).toHaveCount(2);
  await expect(ink.locator('[data-id="axis"]')).toHaveCount(1);
  await expect(ink.locator('[data-id="temporary"]')).toHaveCount(0);
  await expect(ink.locator('[data-id="example"]')).toHaveCount(1);

  await selectPreview(page, 2);
  await expect(host).toHaveAttribute('data-whiteboard-host', 'ready');
  await expect(document).toHaveAttribute('data-continuity', 'same-document');
  const prefix = await ink.innerHTML();
  expect(prefix).toContain('data-id="axis"');
  expect(prefix).toContain('data-id="example"');
  expect(prefix).not.toContain('data-id="temporary"');
  expect(prefix).not.toContain('data-id="redrawn"');
  expect(await playedAudio(page)).toEqual([]);

  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(ink.locator('[data-id="axis"]')).toHaveAttribute('transform', 'translate(80 20)');
  await expect(ink.locator('[data-id="redrawn"]')).toHaveCount(1);
  await expect(ink.locator(':scope > g')).toHaveCount(1);
  const final = await ink.innerHTML();
  expect(await playedAudio(page)).toEqual(['local-episode-3']);

  await page.reload();
  const { html, sha256 } = fixtureBundle();
  await page.evaluate(
    ({ html, sha256 }) => {
      const fixture = window as unknown as {
        mountContinuousWhiteboardFixture(
          artifact: { html: string; sha256: string },
          index: number,
        ): void;
      };
      fixture.mountContinuousWhiteboardFixture({ html, sha256 }, 2);
    },
    { html, sha256 },
  );
  await expect(host).toHaveAttribute('data-whiteboard-host', 'ready');
  expect(await ink.innerHTML()).toBe(prefix);
  expect(await playedAudio(page)).toEqual([]);
  await page.getByRole('button', { name: 'Finished board' }).click();
  await expect(ink.locator(':scope > g')).toHaveCount(1);
  expect(await ink.innerHTML()).toBe(final);
  expect(await playedAudio(page)).toEqual([]);
  expect(denied).toEqual([]);
});

test('serializes pending scopes and ignores a stale opaque iframe acknowledgment on Stage replacement', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const blocked = new Set(['episode-2', 'episode-3']);
    const pending = new Map<string, MessageEvent>();
    let retired: Window | null = null;
    const source = () =>
      document.querySelector<HTMLIFrameElement>('[data-whiteboard-host] iframe')?.contentWindow;
    window.addEventListener(
      'message',
      (event) => {
        const data = event.data;
        const id = data?.kind === 'loaded' ? data.episodeIds.at(-1) : undefined;
        if (id && event.source === source() && blocked.has(id)) {
          pending.set(id, event);
          event.stopImmediatePropagation();
        }
      },
      true,
    );
    Object.assign(window, {
      rememberWhiteboardFrame() {
        retired = source() ?? null;
      },
      pendingWhiteboardLoads: () => [...pending.keys()],
      releaseWhiteboardLoad(id: string) {
        const event = pending.get(id)!;
        blocked.delete(id);
        pending.delete(id);
        dispatchEvent(
          new MessageEvent('message', {
            data: event.data,
            origin: event.origin,
            source: event.source,
          }),
        );
      },
      retireWhiteboardFrame() {
        blocked.add('episode-3');
        return source() === retired;
      },
      acknowledgeFromRetiredFrame() {
        dispatchEvent(
          new MessageEvent('message', {
            origin: 'null',
            source: retired,
            data: {
              channel: 'kafuo-whiteboard',
              v: 1,
              kind: 'loaded',
              episodeIds: ['episode-1', 'episode-2', 'episode-3'],
            },
          }),
        );
      },
    });
  });
  const denied = await openFixture(page, undefined, 0, 2);
  const host = previewHost(page);
  const speed = page.getByRole('combobox', { name: 'Playback speed' });
  await expect(host).toHaveAttribute('data-whiteboard-host', 'ready');
  await expect.poll(() => playbackRates(page)).toEqual({ audio: 1, board: 1 });
  await speed.selectOption('1.5');
  await page.evaluate('window.rememberWhiteboardFrame()');

  await selectPreview(page, 1);
  await expect.poll(() => page.evaluate('window.pendingWhiteboardLoads()')).toEqual(['episode-2']);
  await selectPreview(page, 2);
  await expect(host).toHaveAttribute('data-whiteboard-host', 'loading');
  expect(await page.evaluate('window.pendingWhiteboardLoads()')).toEqual(['episode-2']);
  await page.evaluate('window.releaseWhiteboardLoad("episode-2")');
  await expect.poll(() => page.evaluate('window.pendingWhiteboardLoads()')).toEqual(['episode-3']);
  await expect(host).toHaveAttribute('data-whiteboard-host', 'loading');
  await page.evaluate('window.releaseWhiteboardLoad("episode-3")');
  await expect(host).toHaveAttribute('data-whiteboard-host', 'ready');

  await expect(speed).toHaveValue('1.5');
  await expect.poll(() => playbackRates(page)).toEqual({ audio: 1.5, board: 1.5 });

  expect(await page.evaluate('window.retireWhiteboardFrame()')).toBe(true);
  await selectPreview(page, 2, 'replacement-stage');
  await expect.poll(() => page.evaluate('window.pendingWhiteboardLoads()')).toEqual(['episode-3']);
  expect(await page.evaluate('window.retireWhiteboardFrame()')).toBe(false);
  await page.evaluate('window.acknowledgeFromRetiredFrame()');
  await expect(host).toHaveAttribute('data-whiteboard-host', 'loading');
  await page.evaluate('window.releaseWhiteboardLoad("episode-3")');
  await expect(host).toHaveAttribute('data-whiteboard-host', 'ready');
  await expect(speed).toHaveValue('1');
  await expect.poll(() => playbackRates(page)).toEqual({ audio: 1, board: 1 });
  expect(await playedAudio(page)).toEqual([]);
  expect(denied).toEqual([]);
});

function failureDiagnostics(page: Page) {
  const logs: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'warning' && message.text().includes('whiteboard_episode_failure')) {
      logs.push(message.text());
    }
  });
  return logs;
}

test('retires a timed-out prior delivery and ignores its late acknowledgment', async ({ page }) => {
  const diagnostics = failureDiagnostics(page);
  await page.clock.install();
  await page.addInitScript(() => {
    let held: MessageEvent | undefined;
    let replaying = false;
    window.addEventListener(
      'message',
      (event) => {
        if (
          !replaying &&
          event.origin === 'null' &&
          event.data?.channel === 'kafuo-whiteboard' &&
          event.data.kind === 'loaded' &&
          event.data.episodeIds.at(-1) === 'episode-2'
        ) {
          held = event;
          event.stopImmediatePropagation();
        }
      },
      true,
    );
    Object.assign(window, {
      whiteboardWaitingOnPrior: () => Boolean(held),
      whiteboardReplayPrior() {
        if (!held) throw new Error('expected prior delivery acknowledgment');
        replaying = true;
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: held.origin,
            source: held.source,
            data: held.data,
          }),
        );
      },
    });
  });
  const denied = await openFixture(page, undefined, 0);
  const host = previewHost(page);
  await expect(host).toHaveAttribute('data-whiteboard-host', 'ready');
  await selectPreview(page, 1);
  await expect.poll(() => page.evaluate('window.whiteboardWaitingOnPrior()')).toBe(true);
  await selectPreview(page, 2);
  await expect(host).toHaveAttribute('data-whiteboard-host', 'loading');
  await expect(page.locator('iframe')).toBeHidden();
  await page.clock.fastForward(8_001);
  await expect(host).toHaveAttribute('data-whiteboard-host', 'ready');
  const prefix = await previewInk(page).innerHTML();
  await page.evaluate('window.whiteboardReplayPrior()');
  await expect(host).toHaveAttribute('data-whiteboard-host', 'ready');
  expect(await previewInk(page).innerHTML()).toBe(prefix);
  expect(prefix).toContain('data-id="example"');
  expect(prefix).not.toContain('data-id="redrawn"');
  expect(await playedAudio(page)).toEqual([]);
  expect(diagnostics).toEqual([]);
  expect(denied).toEqual([]);
});

test('times out an inert bootstrap without releasing any board state', async ({ page }) => {
  const diagnostics = failureDiagnostics(page);
  await page.clock.install();
  await page.addInitScript(() => {
    window.addEventListener(
      'message',
      (event) => {
        if (
          event.origin === 'null' &&
          event.data?.channel === 'kafuo-whiteboard' &&
          event.data.kind === 'ready'
        ) {
          event.stopImmediatePropagation();
        }
      },
      true,
    );
  });
  const denied = await openFixture(page);
  await expect(previewHost(page)).toHaveAttribute('data-whiteboard-host', 'loading');
  await expect(page.locator('iframe')).toBeAttached();
  await expect(page.locator('iframe')).toBeHidden();
  await page.clock.fastForward(8_001);
  await expect(page.getByRole('status')).toHaveText('The whiteboard is unavailable.');
  await expect(page.locator('iframe')).toHaveCount(0);
  expect(diagnostics).toHaveLength(1);
  expect(diagnostics[0]).toContain('"code":"bootstrap_timeout"');
  expect(denied).toEqual([]);
});

test('shows unavailable for an invalid artifact while local fixture narration continues', async ({
  page,
}) => {
  const diagnostics = failureDiagnostics(page);
  const denied = await openFixture(page, 'digest');
  await expect(page.getByRole('status')).toHaveText('The whiteboard is unavailable.');
  expect(diagnostics).toHaveLength(1);
  expect(diagnostics[0]).toContain('"code":"artifact_invalid"');
  await expect(page.locator('iframe')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Finished board' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(page.locator('body')).toHaveAttribute('data-speech', 'second');
  await expect(page.locator('body')).toHaveAttribute('data-mode', 'finished');
  expect(denied).toEqual([]);
});

test('removes the board on a renderer error, keeps narration and recovers on a new preview delivery', async ({
  page,
}) => {
  const diagnostics = failureDiagnostics(page);
  const denied = await openFixture(page, 'raster');
  await expect(previewHost(page)).toHaveAttribute('data-whiteboard-host', 'ready');
  await previewInk(page).evaluate((ink) => {
    const futureInk = '[data-id="second"], [data-id="held-answer"]';
    new MutationObserver((records) => {
      for (const { addedNodes } of records) {
        for (const node of addedNodes) {
          if (
            node instanceof Element &&
            (node.matches(futureInk) || node.querySelector(futureInk))
          ) {
            window.parent.postMessage({ observedFutureInk: true }, '*');
          }
        }
      }
    }).observe(ink, { childList: true, subtree: true });
  });
  await page.evaluate(() => {
    const frame = document.querySelector('iframe')!;
    const retired = frame.contentWindow!;
    const observations: Array<{ concealed: boolean; inert: boolean; attached: boolean }> = [];
    let lateInk = false;
    window.addEventListener('message', (event) => {
      if (event.source !== retired || event.origin !== 'null') return;
      if (event.data?.observedFutureInk) lateInk = true;
      if (event.data?.channel === 'kafuo-whiteboard' && event.data.kind === 'error') {
        observations.push({
          concealed: frame.style.visibility === 'hidden',
          inert: frame.inert,
          attached: frame.isConnected,
        });
      }
    });
    Object.assign(window, {
      whiteboardFailureProbe: () => ({ observations, lateInk }),
      retiredWhiteboardError: () => {
        dispatchEvent(
          new MessageEvent('message', {
            source: retired,
            origin: 'null',
            data: {
              channel: 'kafuo-whiteboard',
              v: 1,
              kind: 'error',
              code: 'sentence_failed',
              message: 'secret held answer',
            },
          }),
        );
      },
    });
  });
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('The whiteboard is unavailable.');
  await expect(page.locator('iframe')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Finished board' })).toHaveCount(0);
  expect(await page.evaluate('window.whiteboardFailureProbe()')).toEqual({
    observations: [{ concealed: true, inert: true, attached: true }],
    lateInk: false,
  });
  expect(diagnostics).toHaveLength(1);
  expect(diagnostics[0]).toContain('"code":"sentence_failed"');
  expect(diagnostics[0]).toContain('"sceneId":"scene"');
  expect(diagnostics[0]).not.toContain('unreleased-raster');
  await expect(page.locator('body')).toHaveAttribute('data-speech', 'second');
  await expect(page.locator('body')).toHaveAttribute('data-mode', 'finished');
  await expect(page.locator('iframe')).toHaveCount(0);

  await page.evaluate('window.recoverWhiteboardFixture()');
  await expect(previewHost(page)).toHaveAttribute('data-whiteboard-host', 'ready');
  await page.evaluate('window.retiredWhiteboardError()');
  await expect(previewHost(page)).toHaveAttribute('data-whiteboard-host', 'ready');
  await expect(previewInk(page).locator(':scope > g')).toHaveCount(0);
  expect(diagnostics).toHaveLength(1);
  expect(await playedAudio(page)).toEqual(['local-narration']);
  expect(denied).toEqual([]);
});

interface CameraProbe {
  kind: string;
  top?: number;
  opIndex?: number;
  stepId?: string;
  atMs: number;
  boxes?: { id: string; y: number; h: number }[];
}

function cameraProbes(page: Page) {
  return page.evaluate(() => (window as unknown as { cameraProbes: CameraProbe[] }).cameraProbes);
}

async function installCameraProbe(page: Page, discardPresentation: boolean) {
  await page.addInitScript(
    ({ discardPresentation }) => {
      const cameraProbes: CameraProbe[] = [];
      Object.assign(window, { cameraProbes });
      window.addEventListener(
        'message',
        (event) => {
          const reply = event.data;
          if (
            reply?.channel !== 'kafuo-whiteboard' ||
            (reply.kind !== 'camera-cue' && (reply.kind !== 'view-painted' || !reply.requestId))
          )
            return;
          const media = (window as unknown as { fixtureMedia?: HTMLAudioElement }).fixtureMedia;
          cameraProbes.push({ ...reply, atMs: (media?.currentTime ?? 0) * 1000 });
          if (discardPresentation && reply.kind === 'view-painted')
            event.stopImmediatePropagation();
        },
        true,
      );
    },
    { discardPresentation },
  );
}

test('Camera follows the authored sub-target order, lets the paused viewer explore, and restores the taught view', async ({
  page,
}) => {
  await installCameraProbe(page, false);
  const denied = await openFixture(page, undefined, 'camera');
  const board = page.frameLocator('[data-whiteboard-host] iframe').locator('#board');
  await expect(previewHost(page)).toHaveAttribute('data-whiteboard-host', 'ready');
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  const painted = async () =>
    (await cameraProbes(page)).filter(({ kind }) => kind === 'view-painted');
  await expect.poll(async () => (await painted()).length).toBe(3);
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(page.locator('body')).toHaveAttribute('data-mode', 'paused');
  const cues = (await cameraProbes(page)).filter(({ kind }) => kind === 'camera-cue');
  expect(cues).toHaveLength(1);
  expect(cues[0]).toMatchObject({ stepId: 'camera-episode-step-1', opIndex: 0 });
  expect(cues[0]!.atMs).toBeGreaterThanOrEqual(800);
  expect(cues[0]!.atMs).toBeLessThan(1050);
  const views = await painted();
  for (const [index, id] of ['end', 'start', 'middle'].entries()) {
    const measured = cues[0]!.boxes!.find((box) => box.id === id)!;
    const top = views[index]!.top!;
    expect(top).toBeLessThanOrEqual(measured.y);
    expect(top + 900).toBeGreaterThanOrEqual(measured.y + measured.h);
  }
  const taught = await board.getAttribute('viewBox');
  expect(taught).toBe('0 ' + views[2]!.top + ' 1600 900');
  const explore = page.getByRole('slider', { name: 'Explore the board' });
  await explore.focus();
  await explore.press('Home');
  await expect(board).toHaveAttribute('viewBox', '0 0 1600 900');
  await page.getByRole('combobox', { name: 'Playback speed' }).selectOption('0.75');
  await expect.poll(() => playbackRates(page)).toEqual({ audio: 0.75, board: 0.75 });
  await expect(board).toHaveAttribute('viewBox', '0 0 1600 900');
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(board).toHaveAttribute('viewBox', taught!);
  await expect(page.locator('body')).toHaveAttribute('data-mode', 'finished');
  expect(await playedAudio(page)).toEqual(['local-camera-episode']);
  expect(denied).toEqual([]);
});

test('Camera presents a smooth move and cannot stall narration when every paint acknowledgment is dropped', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await installCameraProbe(page, true);
  const denied = await openFixture(page, undefined, 'camera');
  await expect(previewHost(page)).toHaveAttribute('data-whiteboard-host', 'ready');
  const board = page.frameLocator('[data-whiteboard-host] iframe').locator('#board');
  await board.evaluate((element) => {
    const history: number[] = [];
    new MutationObserver(() => {
      const top = Number(element.getAttribute('viewBox')?.split(' ')[1]);
      if (top !== history.at(-1)) history.push(top);
      element.setAttribute('data-view-history', JSON.stringify(history));
    }).observe(element, { attributeFilter: ['viewBox'] });
  });
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(page.locator('body')).toHaveAttribute(
    'data-speech',
    'The narration carries on after the camera movement.',
  );
  await expect(page.locator('body')).toHaveAttribute('data-mode', 'finished');
  const history = JSON.parse((await board.getAttribute('data-view-history'))!) as number[];
  const target = (await cameraProbes(page)).find(({ kind }) => kind === 'view-painted')!.top!;
  expect(history.filter((top) => top > 0 && top < target).length).toBeGreaterThan(2);
  expect(await playedAudio(page)).toEqual(['local-camera-episode']);
  expect(denied).toEqual([]);
});
