/**
 * GTP Fix Plan V1.1 E6 (L3 snapshots — completed in P6): one PNG per playback cursor,
 * built only from existing parts.
 *
 * - Default mode (`classroom`): feeds the complete per-cursor classroom state (slide
 *   elements, slide marks `annotate`/`reveal`, live pointer effects `spotlight`/`laser`,
 *   and open/closed lecture whiteboard) into `/eval/classroom` (`__setClassroomSnapshot`)
 *   and writes `<name>.png` next to each JSON. Zero model calls.
 * - Legacy board-only mode (`--mode board`): feeds only board elements into
 *   `/eval/whiteboard` (`__setElements`).
 *
 * Usage (a running dev server; the eval page's access gate applies):
 *   GTP_E6_SNAPSHOT_DIR=<dir> pnpm exec vitest run tests/playback/e6-cursor-snapshots.test.ts
 *   pnpm exec tsx eval/lecture-snapshots/capture-cursors.ts --dir <dir> --base-url http://localhost:3005
 */
import { mkdirSync, readFileSync, readdirSync, statSync } from 'fs';
import { basename, dirname, join } from 'path';
import { parseArgs } from 'util';
import { chromium, type Browser, type Page } from '@playwright/test';
import type { PPTElement } from '@openmaic/dsl';

import { captureWhiteboard, closeCapture, initCapture } from '../whiteboard-layout/capture';

const VIEWPORT = { width: 1000, height: 563 };

const { values: args } = parseArgs({
  options: {
    dir: { type: 'string' },
    'base-url': { type: 'string', default: 'http://localhost:3005' },
    mode: { type: 'string', default: 'classroom' },
  },
});

/** Every cursor JSON under `dir`, sorted (scene folders, then cursor order). */
export function snapshotFiles(dir: string): string[] {
  return readdirSync(dir)
    .sort()
    .flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return snapshotFiles(path);
      return name.endsWith('.json') ? [path] : [];
    });
}

async function captureClassroomSnapshots(files: readonly string[], baseUrl: string): Promise<void> {
  const browser: Browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: VIEWPORT });
    const page: Page = await context.newPage();
    await page.goto(`${baseUrl}/eval/classroom`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
      () => (window as unknown as Record<string, unknown>).__evalClassroomReady === true,
      null,
      { timeout: 30_000 },
    );
    // The Next.js dev indicator (a badge in the corner on `next dev`) is the dev server's,
    // not the classroom's: kept out of the PNGs.
    await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
    for (const file of files) {
      const snapshot = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      await page.evaluate((payload) => {
        const setter = (
          window as unknown as Record<string, (data: Record<string, unknown>) => void>
        ).__setClassroomSnapshot;
        setter(payload);
      }, snapshot);
      // Allow fonts, KaTeX, SVG masks, and overlays to settle.
      await page.waitForTimeout(450);
      const outDir = dirname(file);
      mkdirSync(outDir, { recursive: true });
      const png = join(outDir, `${basename(file, '.json')}.png`);
      await page.screenshot({ path: png, clip: { x: 0, y: 0, width: 1000, height: 563 } });
      process.stdout.write(`${png}\n`);
    }
  } finally {
    await browser.close();
  }
}

async function main(): Promise<void> {
  const dir = args.dir;
  if (!dir) throw new Error('--dir <snapshot dir> is required');
  const files = snapshotFiles(dir);
  if (files.length === 0) throw new Error(`no cursor snapshots under ${dir}`);
  if (args.mode === 'board') {
    await initCapture(args['base-url']!);
    try {
      for (const file of files) {
        const snapshot = JSON.parse(readFileSync(file, 'utf8')) as {
          open?: boolean;
          elements?: PPTElement[];
        };
        const elements = snapshot.open === false ? [] : (snapshot.elements ?? []);
        const png = await captureWhiteboard(
          elements,
          dirname(file),
          `${basename(file, '.json')}.png`,
        );
        process.stdout.write(`${png}\n`);
      }
    } finally {
      await closeCapture();
    }
    return;
  }
  await captureClassroomSnapshots(files, args['base-url']!);
}

void main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
