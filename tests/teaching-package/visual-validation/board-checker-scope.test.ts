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

describe('the expandable format adds Whiteboard Checker codes only', () => {
  it('occlusion, the reference rule and the group rule are the checker’s; none is academic', () => {
    for (const code of ['WB_LAYOUT_OCCLUSION', 'WB_REFER_TARGET_INVALID', 'WB_GROUP_INVALID']) {
      expect([code, BOARD_CHECKER_CODES.has(code), ACADEMIC_BOARD_CODES.has(code)]).toEqual([
        code,
        true,
        false,
      ]);
    }
    expect([...ACADEMIC_BOARD_CODES].sort()).toEqual([
      'WB_APPROX_OUT_OF_TOLERANCE',
      'WB_CHAIN_UNITS',
      'WB_CHAIN_VALUE',
      'WB_FORMULA_NOT_SOURCE',
      'WB_NOTATION_ARABIC_VARIABLE',
      'WB_NOTATION_SYMBOL_NOT_IN_SOURCE',
      'WB_NOTATION_UNVERIFIED',
      'WB_REACTION_UNBALANCED',
      'WB_REACTION_UNREAD',
      'WB_STEP_NOT_EQUIVALENT',
      'WB_STEP_UNVERIFIED',
      'WB_TRANSFORM_NOT_EQUIVALENT',
      'WB_TRANSFORM_UNVERIFIED',
      'WB_UNIT_NOT_IN_SOURCE',
    ]);
  });

  it('no pre-flight code is a validator code: they are written outside this folder', () => {
    const codes = emittedCodes();
    expect(codes.filter((code) => code.startsWith('WB_PREFLIGHT_'))).toEqual([]);
    expect(codes).not.toContain('WB_LATEX_RENDER_FAILED');
    expect(codes.filter((code) => code.startsWith('WB_STANDALONE_'))).toEqual([]);
  });
});

/** The module specifiers a source file imports or re-exports from. */
function specifiersOf(source: string): string[] {
  return [...source.matchAll(/(?:^|\n)\s*(?:import|export)\b[^;]*?\bfrom\s+'([^']+)'/g)].map(
    (match) => match[1]!,
  );
}

/** Every module a file reaches: itself, and each local file it imports, and theirs. */
function importGraphOf(entry: string): { files: string[]; specifiers: string[] } {
  const root = process.cwd();
  const resolveLocal = (from: string, specifier: string): string | null => {
    const base = specifier.startsWith('@/')
      ? join(root, specifier.slice(2))
      : specifier.startsWith('.')
        ? join(from, '..', specifier)
        : null;
    if (!base) return null;
    for (const candidate of [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')]) {
      try {
        readFileSync(candidate, 'utf8');
        return candidate;
      } catch {
        // Not this candidate.
      }
    }
    return null;
  };
  const queue = [entry];
  const files = new Set<string>();
  const specifiers = new Set<string>();
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (files.has(file)) continue;
    files.add(file);
    for (const specifier of specifiersOf(readFileSync(file, 'utf8'))) {
      specifiers.add(specifier);
      const local = resolveLocal(file, specifier);
      if (local) queue.push(local);
    }
  }
  return { files: [...files], specifiers: [...specifiers].sort() };
}

describe('the checker’s detector is its own: the import graph', () => {
  const validators = readdirSync(VALIDATORS)
    .filter((name) => name.endsWith('.ts'))
    .map((name) => join(VALIDATORS, name));
  const relative = (file: string) => file.slice(process.cwd().length + 1);

  it('the occlusion detector reaches the shared predicates of the DSL and nothing of the board guard', () => {
    // Everything the detector's module can reach, through every local import, is these
    // three files and the DSL package. The guard and its layout code are in the generation
    // package, which is not among them.
    const graph = importGraphOf(join(VALIDATORS, 'board-layout.ts'));
    expect(graph.files.map(relative).sort()).toEqual([
      'lib/server/teaching-package/agent-read/layout.ts',
      'lib/server/teaching-package/visual-validation/board-layout.ts',
      'lib/server/teaching-package/visual-validation/types.ts',
    ]);
    expect(graph.specifiers).toEqual(['../agent-read/layout', './types', '@openmaic/dsl']);
  });

  it('no validator file imports the generation package, where the guard lives', () => {
    for (const file of validators) {
      expect([
        relative(file),
        specifiersOf(readFileSync(file, 'utf8')).filter((specifier) =>
          /@openmaic\/generation|whiteboard-(phase-guard|layout|guard)/.test(specifier),
        ),
      ]).toEqual([relative(file), []]);
    }
  });

  it('the DSL the detector shares with the guard imports nothing of the guard either', () => {
    const dsl = join(process.cwd(), 'packages/@openmaic/dsl/src');
    for (const name of ['board-geometry.ts', 'board-connector.ts', 'board-metrics.ts']) {
      expect([
        name,
        specifiersOf(readFileSync(join(dsl, name), 'utf8')).filter(
          (specifier) => !specifier.startsWith('./'),
        ),
      ]).toEqual([name, []]);
    }
  });

  it('walks the timeline itself: no validator calls the shared state fold', () => {
    for (const file of validators) {
      expect([
        relative(file),
        /\b(boardStateAt|applyBoardEvent|emptyBoardState)\b/.test(readFileSync(file, 'utf8')),
      ]).toEqual([relative(file), false]);
    }
  });

  it('reads no verdict of the guard: no guard finding reaches a validator', () => {
    for (const file of validators) {
      expect([relative(file), /guardFindings|BoardGuard/.test(readFileSync(file, 'utf8'))]).toEqual(
        [relative(file), false],
      );
    }
  });
});
