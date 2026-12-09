import { execFileSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';

const origin = 'http://127.0.0.1:39127';
let bundle: { html: string; sha256: string; script: string } | undefined;

function fixtureBundle() {
  return (bundle ??= JSON.parse(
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
          "define: { 'process.env.NODE_ENV': '\"production\"' },",
          '});',
          'process.stdout.write(JSON.stringify({ ...getRuntimeDocument(), script: result.outputFiles[0].text }));',
        ].join('\n'),
      ],
      { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
    ),
  ));
}

async function openFixture(page: Page, fault?: 'digest' | 'raster', continuousIndex?: number) {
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
      return route.fulfill({ contentType: 'text/javascript', body: script });
    }
    denied.push(url);
    return route.abort();
  });
  await page.goto(origin + '/');
  await page.evaluate(
    ({ html, sha256, fault, continuousIndex }) => {
      localStorage.setItem('locale', 'en-US');
      const fixture = window as unknown as {
        mountWhiteboardFixture: (
          artifact: { html: string; sha256: string },
          fault?: 'digest' | 'raster',
        ) => void;
        mountContinuousWhiteboardFixture: (
          artifact: { html: string; sha256: string },
          index: number,
        ) => void;
      };
      if (continuousIndex === undefined) fixture.mountWhiteboardFixture({ html, sha256 }, fault);
      else fixture.mountContinuousWhiteboardFixture({ html, sha256 }, continuousIndex);
    },
    { html, sha256: fault === 'digest' ? '0'.repeat(64) : sha256, fault, continuousIndex },
  );
  return denied;
}

test.use({ locale: 'en-US', contextOptions: { reducedMotion: 'reduce' } });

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
  const denied = await openFixture(page, undefined, 0);
  const host = previewHost(page);
  await expect(host).toHaveAttribute('data-whiteboard-host', 'ready');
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

  expect(await page.evaluate('window.retireWhiteboardFrame()')).toBe(true);
  await selectPreview(page, 2, 'replacement-stage');
  await expect.poll(() => page.evaluate('window.pendingWhiteboardLoads()')).toEqual(['episode-3']);
  expect(await page.evaluate('window.retireWhiteboardFrame()')).toBe(false);
  await page.evaluate('window.acknowledgeFromRetiredFrame()');
  await expect(host).toHaveAttribute('data-whiteboard-host', 'loading');
  await page.evaluate('window.releaseWhiteboardLoad("episode-3")');
  await expect(host).toHaveAttribute('data-whiteboard-host', 'ready');
  expect(await playedAudio(page)).toEqual([]);
  expect(denied).toEqual([]);
});

test('shows unavailable for an invalid artifact while local fixture narration continues', async ({
  page,
}) => {
  const denied = await openFixture(page, 'digest');
  await expect(page.getByRole('status')).toHaveText('The whiteboard is unavailable.');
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
  const denied = await openFixture(page, 'raster');
  await expect(page.locator('[data-whiteboard-host]')).toHaveAttribute(
    'data-whiteboard-host',
    'ready',
  );
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('The whiteboard is unavailable.');
  await expect(page.locator('iframe')).toHaveCount(0);
  await expect(page.locator('body')).toHaveAttribute('data-speech', 'second');
  await page.evaluate('window.recoverWhiteboardFixture()');
  await expect(previewHost(page)).toHaveAttribute('data-whiteboard-host', 'ready');
  await expect(previewInk(page).locator(':scope > g')).toHaveCount(0);
  expect(await playedAudio(page)).toEqual(['local-narration']);
  expect(denied).toEqual([]);
});
