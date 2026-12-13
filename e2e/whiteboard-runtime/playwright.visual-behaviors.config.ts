import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from '@playwright/test';
import config from './playwright.config';

export default defineConfig({
  ...config,
  testMatch: 'visual-behaviors.spec.ts',
  outputDir: join(tmpdir(), 'openmaic-whiteboard-visual-behaviors'),
});
