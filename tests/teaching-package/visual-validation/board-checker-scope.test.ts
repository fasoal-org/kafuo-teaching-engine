/**
 * Responsibility separation (owner, 8 Dec 2026; g5.v16): the Whiteboard Checker judges how
 * a board is drawn, laid out and rendered and the geometry of its graphs. What the board
 * teaches (formulas, calculations, derivations, final answers, units, symbols, reactions)
 * is the Academic Checker's. Every validator code belongs to exactly one of the two, and
 * with `boardCheckerOnly` no academic rule runs.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  ACADEMIC_BOARD_CODES,
  BOARD_CHECKER_CODES,
  isBoardCheckerCode,
  validateBoardActions,
} from '@/lib/server/teaching-package/visual-validation/validate-board';
import type { BoardActionInput } from '@/lib/server/teaching-package/visual-validation/types';

const VALIDATORS = join(process.cwd(), 'lib/server/teaching-package/visual-validation');

/** Every `WB_*` code written in the validator sources (a bare prefix such as `WB_GRAPH_` is not a code). */
function emittedCodes(): string[] {
  const codes = new Set<string>();
  for (const file of readdirSync(VALIDATORS).filter((name) => name.endsWith('.ts'))) {
    for (const match of readFileSync(join(VALIDATORS, file), 'utf8').matchAll(/'(WB_[A-Z_]+)'/g)) {
      if (!match[1]!.endsWith('_')) codes.add(match[1]!);
    }
  }
  return [...codes].sort();
}

const latex = (id: string, value: string, y: number): BoardActionInput =>
  ({ id, type: 'wb_draw_latex', elementId: id, latex: value, x: 60, y }) as BoardActionInput;

describe('board validator codes: one owner each', () => {
  it('every code a validator can emit is academic or the Whiteboard Checker’s, never both', () => {
    const codes = emittedCodes();
    expect(codes.length).toBeGreaterThan(30);
    for (const code of codes) {
      expect([code, ACADEMIC_BOARD_CODES.has(code) !== isBoardCheckerCode(code)]).toEqual([
        code,
        true,
      ]);
    }
    for (const code of [...ACADEMIC_BOARD_CODES, ...BOARD_CHECKER_CODES]) {
      expect(codes).toContain(code);
    }
  });

  it('no academic code is a Whiteboard Checker code', () => {
    expect([...ACADEMIC_BOARD_CODES].filter(isBoardCheckerCode)).toEqual([]);
  });
});

describe('validateBoardActions with boardCheckerOnly (the g5.v16 enforce screen)', () => {
  // A wrong calculation, a step that does not follow, a symbol and a unit the book never
  // uses, and an unbalanced reaction: every academic rule has something to say.
  const board: BoardActionInput[] = [
    { id: 'open', type: 'wb_open' },
    latex('a', '2 + 3 = 6', 40),
    latex('b', 'x + 2 = 5', 100),
    latex('c', 'x = 9', 160),
    latex('d', 'F = 5\\,\\text{kg}', 220),
    latex('e', 'H_2 + O_2 \\rightarrow H_2O', 280),
    { id: 's1', type: 'speech', text: 'شرح' },
    { id: 'close', type: 'wb_close' },
  ] as BoardActionInput[];
  const ctx = { sourceTexts: ['y = 2x + 1'], subjectCode: 'chemistry' };

  it('every pinned run keeps the academic rules', () => {
    const codes = validateBoardActions(board, ctx).findings.map((item) => item.code);
    expect(codes.filter((code) => ACADEMIC_BOARD_CODES.has(code)).length).toBeGreaterThan(0);
  });

  it('the checked board reports no academic code', () => {
    const result = validateBoardActions(board, { ...ctx, boardCheckerOnly: true });
    expect(
      result.findings.map((item) => item.code).filter((code) => !isBoardCheckerCode(code)),
    ).toEqual([]);
  });

  it('technical and layout rules still run on the checked board', () => {
    const technical: BoardActionInput[] = [
      { id: 'open', type: 'wb_open' },
      latex('a', '\\frac{1}{', 40),
      latex('b', 'y = 2x + 1', 100),
      latex('c', 'y = 5', 100),
      { id: 't', type: 'wb_transform', elementId: 'missing', kind: 'geometric', dx: 10, dy: 0 },
      { id: 's1', type: 'speech', text: 'شرح' },
      { id: 'close', type: 'wb_close' },
    ] as BoardActionInput[];
    const codes = validateBoardActions(technical, {
      sourceTexts: [],
      boardCheckerOnly: true,
    }).findings.map((item) => item.code);
    expect(codes).toEqual(
      expect.arrayContaining(['WB_TEX_INCOMPLETE', 'WB_LAYOUT_OVERLAP', 'WB_REF_UNKNOWN']),
    );
  });
});
