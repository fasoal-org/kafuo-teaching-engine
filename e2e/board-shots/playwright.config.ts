import os from 'node:os';
import path from 'node:path';

import { defineConfig, devices } from '@playwright/test';

import { loopbackOrigin } from './loopback-origin';

/**
 * Lecture-whiteboard screenshot capture (evidence tool, not a test suite).
 *
 * Separate from the repo's `playwright.config.ts` on purpose: that one boots a second
 * `pnpm dev` on port 3002. This one starts NO server; it drives the Teaching Engine that
 * is already running (`TE_BASE_URL`, default http://localhost:3005).
 *
 * Privileged local authoring evidence (`README.md`): it runs only against this machine.
 * Any `TE_BASE_URL` that is not a loopback origin fails here, before a browser starts.
 *
 * Run (from the OpenMAIC repo root):
 *   BOARD_STAGE_ID=<stageId> pnpm exec playwright test e2e/board-shots/capture-boards.spec.ts -c e2e/board-shots/playwright.config.ts
 */
const baseURL = loopbackOrigin(process.env.TE_BASE_URL ?? 'http://localhost:3005');

export default defineConfig({
  testDir: '.',
  testMatch: 'capture-boards.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  // Playwright's own artifacts stay out of the repo.
  outputDir: path.join(os.tmpdir(), 'te-board-shots-playwright'),
  use: {
    baseURL,
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        // Wide enough for the board with the scene sidebar and the Notes panel both open.
        viewport: { width: 1920, height: 1080 },
        deviceScaleFactor: 2,
      },
    },
  ],
});
