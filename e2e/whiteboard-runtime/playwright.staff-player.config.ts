import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from '@playwright/test';
import config from './playwright.config';

export default defineConfig({
  ...config,
  testMatch: 'staff-player.spec.ts',
  outputDir: join(tmpdir(), 'openmaic-whiteboard-staff-player'),
});
