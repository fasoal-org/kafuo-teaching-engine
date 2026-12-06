/**
 * GTP Fix Plan V1.1 E6 (L3 snapshots): one PNG per playback cursor, built only from
 * existing parts. The per-cursor state comes from the snapshot writer in
 * `tests/playback/e6-cursor-snapshots.test.ts` (a `jumpToAction` silent prefix replay →
 * `lectureBoardElements` + `lectureMarksBefore` + `effectsAliveAt`); this script feeds each
 * cursor's board elements to the eval page (`/eval/whiteboard`, `__setElements`) through
 * the whiteboard-layout capture and writes `<name>.png` next to each JSON. No model call.
 *
 * Usage (a running dev server; the eval page's access gate applies):
 *   GTP_E6_SNAPSHOT_DIR=<dir> pnpm exec vitest run tests/playback/e6-cursor-snapshots.test.ts
 *   pnpm exec tsx eval/lecture-snapshots/capture-cursors.ts --dir <dir> --base-url http://localhost:3005
 */
import { readFileSync, readdirSync, statSync } from 'fs';
import { basename, dirname, join } from 'path';
import { parseArgs } from 'util';
import type { PPTElement } from '@openmaic/dsl';

import { captureWhiteboard, closeCapture, initCapture } from '../whiteboard-layout/capture';

const { values: args } = parseArgs({
  options: {
    dir: { type: 'string' },
    'base-url': { type: 'string', default: 'http://localhost:3005' },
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

async function main(): Promise<void> {
  const dir = args.dir;
  if (!dir) throw new Error('--dir <snapshot dir> is required');
  const files = snapshotFiles(dir);
  if (files.length === 0) throw new Error(`no cursor snapshots under ${dir}`);
  await initCapture(args['base-url']!);
  try {
    for (const file of files) {
      const snapshot = JSON.parse(readFileSync(file, 'utf8')) as {
        open?: boolean;
        elements?: PPTElement[];
      };
      // A closed board shows the slide: capture an empty board for that cursor.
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
}

void main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
