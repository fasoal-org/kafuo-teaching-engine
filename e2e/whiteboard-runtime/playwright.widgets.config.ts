import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { defineConfig } from '@playwright/test';

import conformance from './playwright.config';

export default defineConfig({
  ...conformance,
  testMatch: 'widgets.spec.ts',
  outputDir: join(tmpdir(), 'openmaic-whiteboard-widgets'),
});
