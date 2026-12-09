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

async function openFixture(page: Page, fault?: 'digest' | 'raster') {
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
    ({ html, sha256, fault }) => {
      localStorage.setItem('locale', 'en-US');
      const fixture = window as unknown as {
        mountWhiteboardFixture: (
          artifact: { html: string; sha256: string },
          fault?: 'digest' | 'raster',
        ) => void;
      };
      fixture.mountWhiteboardFixture({ html, sha256 }, fault);
    },
    { html, sha256: fault === 'digest' ? '0'.repeat(64) : sha256, fault },
  );
  return denied;
}

test.use({ locale: 'en-US', reducedMotion: 'reduce' });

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

test('removes the board on a renderer error while decoded narration continues', async ({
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
  expect(denied).toEqual([]);
});
