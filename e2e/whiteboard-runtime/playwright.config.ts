import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: 'conformance.spec.ts',
  workers: 1,
  retries: 0,
  reporter: 'list',
  outputDir: join(tmpdir(), 'openmaic-whiteboard-conformance'),
  use: {
    browserName: 'chromium',
    viewport: { width: 1440, height: 1000 },
    serviceWorkers: 'block',
  },
});
