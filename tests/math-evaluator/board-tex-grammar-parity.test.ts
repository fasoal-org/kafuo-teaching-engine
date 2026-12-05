/**
 * GTP DG4 R-201 (lead R-310 Q5): the board TeX grammar lives twice — in the generation
 * package's guard (`isBoardTex`) and in the app's evaluator copy
 * (`lib/math-evaluator/board-tex-grammar.ts`) — with no cross-import. This parity test runs
 * both over every TeX string in the DG4 seeded-fault fixtures and the shared math evaluator
 * vectors, plus a fixed set of edge cases, and asserts they always agree.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isBoardTex as packageIsBoardTex } from '@openmaic/generation';

import { isBoardTex as appIsBoardTex } from '@/lib/math-evaluator/board-tex-grammar';

/** Every string value found at a `latex` / `expression` / `value` key, recursively. */
function texStrings(value: unknown, into: Set<string>, key = ''): Set<string> {
  if (typeof value === 'string') {
    if (['latex', 'expression', 'tex', 'value', 'final'].includes(key)) into.add(value);
  } else if (Array.isArray(value)) {
    for (const entry of value) texStrings(entry, into, key);
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) texStrings(v, into, k);
  }
  return into;
}

const read = (file: string) =>
  JSON.parse(readFileSync(join(process.cwd(), 'tests', 'fixtures', file), 'utf8')) as unknown;

const EDGE_CASES = [
  'y = \\frac{3}{4}x + 2',
  'x^{10}',
  'x^2^3',
  '\\sqrt{a}',
  '\\text{slope} = 3',
  '\\left( x \\right)',
  '2\\mathrm{H}_2 + \\mathrm{O}_2 \\rightarrow 2\\mathrm{H}_2\\mathrm{O}',
  '\\Delta v = 3',
  '$x$',
  'a & b',
  '\\frac{1}{',
  '',
];

describe('board TeX grammar parity (R-201)', () => {
  const strings = new Set<string>(EDGE_CASES);
  texStrings(read('dg4-board-seeded-faults.v1.json'), strings);
  texStrings(read('math-evaluator-vectors.v1.json'), strings);

  it('reads a meaningful corpus', () => {
    expect(strings.size).toBeGreaterThan(20);
  });

  it('the package guard and the app evaluator accept and refuse the same strings', () => {
    const disagreements = [...strings].filter(
      (tex) => packageIsBoardTex(tex) !== appIsBoardTex(tex),
    );
    expect(disagreements).toEqual([]);
  });
});
