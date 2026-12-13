/**
 * Loader for the DG4 seeded-fault fixture file (`tests/fixtures/dg4-board-seeded-faults.v1.json`):
 * the DG4 TE-J prep Appendix A file (workspace `docs/frds/dg4-te-j-prep/`, sha256
 * `43a056c9…`) with the same JSON content, re-laid out by Prettier because CI runs
 * `prettier . --check` (run log R-209). A string action entry is a key of the top-level
 * `speech` map; every action gets the id `a<index>` (the file's `actionShape` rule).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import type { BoardActionInput } from '@/lib/server/teaching-package/visual-validation/types';

export interface SeededFixture {
  wp: 'WP1' | 'WP2' | 'WP5';
  version: string;
  id: string;
  subject: string;
  source?: string[];
  slideElements?: { id: string; type: string; latex?: string }[];
  actions?: (string | Record<string, unknown>)[];
  guarded?: (string | Record<string, unknown>)[] | null;
  expect: Record<string, unknown> & { verdict?: string; codes?: string[] };
}

export const FIXTURE_PATH = join(
  resolve(__dirname, '..', '..', '..'),
  'tests',
  'fixtures',
  'dg4-board-seeded-faults.v1.json',
);
/** This repository's copy (Prettier layout). */
export const FIXTURE_SHA256 = 'fe45d14300677f0e098e7b6ee8337986e0347d718a8647a19ada95b6f7ca58f6';
/** The prep document's Appendix A copy, when the workspace checkout is present (slot 1). */
export const PREP_COPY_PATH = join(
  resolve(__dirname, '..', '..', '..'),
  '..',
  'docs',
  'frds',
  'dg4-te-j-prep',
  'dg4-board-seeded-faults.v1.json',
);
export const PREP_COPY_SHA256 = '43a056c9c8b3e81e2615e106539f30a21bfcc869d79227951487116c37e6af23';

const RAW = readFileSync(FIXTURE_PATH);
const FILE = JSON.parse(RAW.toString('utf8')) as {
  schema: string;
  speech: Record<string, Record<string, unknown>>;
  fixtures: SeededFixture[];
};

export const fixtureSha256 = (): string => createHash('sha256').update(RAW).digest('hex');
export const FIXTURES: readonly SeededFixture[] = FILE.fixtures;
export const SCHEMA = FILE.schema;

export function fixture(id: string): SeededFixture {
  const found = FILE.fixtures.find((entry) => entry.id === id);
  if (!found) throw new Error(`no fixture ${id}`);
  return found;
}

/** Resolve speech keys and add `a<index>` ids. */
export function resolveActions(
  list: readonly (string | Record<string, unknown>)[],
): BoardActionInput[] {
  return list.map((entry, index) => {
    const base = typeof entry === 'string' ? FILE.speech[entry] : entry;
    if (!base) throw new Error(`unknown speech key ${String(entry)}`);
    return { ...base, id: `a${index}` } as unknown as BoardActionInput;
  });
}

/** The list the staging validators read: the recorded `guarded` output when present, else `actions`. */
export function boardInputOf(entry: SeededFixture): BoardActionInput[] {
  return resolveActions(entry.guarded ?? entry.actions ?? []);
}
