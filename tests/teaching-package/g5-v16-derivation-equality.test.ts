/**
 * g5.v16 derivation proof and diff ledger (GTP DG2, prep doc §1.5). Every g5.v16 cell of the
 * committed effective-instruction snapshot (`tests/fixtures/effective-instructions`, written
 * by `effective-instruction-inventory.test.ts` with the g5.v16 write scope only) is compared
 * with its g5.v15 cell after replacing the version string `g5.v16` → `g5.v15`.
 *
 * At C0 g5.v16 is g5.v15 exactly, except the lecture board (owner O-3 / d-10, BIOLOGY by
 * d-13): the narration system prompt of a board slide (explanation, worked example, check
 * solution) on a board subject carries the board section. From C1 on this file is the
 * ledger: every other difference is named by its checkpoint id, appears only in the cells
 * that entry selects, and is exactly that entry's text change.
 */
import { describe, expect, it } from 'vitest';

import { cellText, readSnapshot } from './effective-instructions/inventory';

const snapshot = readSnapshot();
const V16_KEYS = Object.keys(snapshot.manifest.cells).filter(
  (key) => key.split('/')[1] === 'g5.v16',
);
const asV15 = (key: string) => key.replace('/g5.v16/', '/g5.v15/');
const normalized = (text: string) => text.split('g5.v16').join('g5.v15');

/** One ledger entry: which cells it may change, and how it turns g5.v15 text into g5.v16. */
interface LedgerEntry {
  id: string;
  selects: (key: string) => boolean;
  /** Applies this entry's change to a g5.v15 cell (after earlier entries). */
  apply: (v15: string, key: string) => string;
}

const BOARD_SUBJECTS = ['MATH', 'PHYSICS', 'CHEMISTRY', 'BIOLOGY'];
const BOARD_ROLES = ['explanation-definition', 'worked-example', 'check-solution'];
const BOARD_HEADING = '## Lecture Whiteboard (this slide)';

/** The board section a v16 cell carries: from its heading to the next `## Design` heading. */
function boardSectionOf(key: string): string {
  const v16 = normalized(cellText(snapshot, key) ?? '');
  const start = v16.indexOf(BOARD_HEADING);
  const end = v16.indexOf('## Design Requirements', start);
  if (start < 0 || end < 0) throw new Error(`${key}: no board section`);
  return v16.slice(start, end);
}

export const LEDGER: LedgerEntry[] = [
  {
    id: 'C0-board (O-3, d-10, d-13)',
    selects: (key) => {
      const [, , subject, recipient, role, part] = key.split('/');
      return (
        BOARD_SUBJECTS.includes(subject ?? '') &&
        recipient === 'narration' &&
        BOARD_ROLES.includes(role ?? '') &&
        part === 'system'
      );
    },
    // A replacer function: the board text holds `$` sequences a replacement string reads.
    apply: (v15, key) =>
      v15.replace('## Design Requirements', (heading) => `${boardSectionOf(key)}${heading}`),
  },
];

describe('g5.v16 derivation (C0) and diff ledger', () => {
  it('has exactly the g5.v15 cells, one for one', () => {
    const v15 = Object.keys(snapshot.manifest.cells)
      .filter((key) => key.split('/')[1] === 'g5.v15')
      .sort();
    expect(V16_KEYS.length).toBeGreaterThan(0);
    expect(V16_KEYS.map(asV15).sort()).toEqual(v15);
  });

  it('every g5.v16 cell is its g5.v15 cell with only the ledger entries applied', () => {
    for (const key of V16_KEYS) {
      const v15 = cellText(snapshot, asV15(key))!;
      const expected = LEDGER.reduce(
        (text, entry) => (entry.selects(key) ? entry.apply(text, key) : text),
        v15,
      );
      expect(normalized(cellText(snapshot, key)!), key).toBe(expected);
    }
  });

  it('every ledger entry changes at least one cell (no stale entry)', () => {
    for (const entry of LEDGER) {
      const changed = V16_KEYS.filter(
        (key) =>
          entry.selects(key) &&
          normalized(cellText(snapshot, key)!) !== cellText(snapshot, asV15(key)),
      );
      expect(changed.length, entry.id).toBeGreaterThan(0);
    }
  });

  it('the C0 board section is the whiteboard snippet only', () => {
    const section = boardSectionOf('gen/g5.v16/BIOLOGY/narration/explanation-definition/system');
    expect(section.startsWith(BOARD_HEADING)).toBe(true);
    expect(section.endsWith('\n\n---\n\n')).toBe(true);
    expect(section).not.toContain('## Design');
  });
});
