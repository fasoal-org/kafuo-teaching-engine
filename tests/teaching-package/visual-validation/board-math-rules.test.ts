/**
 * The board math rules on real lesson 214 material (owner, 7 Dec 2026): the board-formula
 * rule as every run has it, the step rule on a real derivation, and the g5.v16 notation the
 * evaluator does not read (never a hard failure).
 */
import { describe, expect, it } from 'vitest';

import {
  compareStepPair,
  equivalenceFindings,
} from '@/lib/server/teaching-package/visual-validation/board-math';
import {
  boardPhases,
  type BoardActionInput,
  type BoardValidationContext,
} from '@/lib/server/teaching-package/visual-validation/types';
import { validateBoardActions } from '@/lib/server/teaching-package/visual-validation/validate-board';
import { V16_ADDED_TEX_SYMBOLS, isBoardTexV16 } from '@openmaic/generation';

/** A real source unit of lesson 214 (example 3), as the book parts store it. */
const UNIT_214 = [
  'مثال 3: اكتب معادلة المستقيم المار بالنقطتين (-7, 4) و (9, -4).',
  '\\text{الخطوة 1:} \\quad m = \\frac{y_2 - y_1}{x_2 - x_1} = \\frac{-4 - 4}{9 - (-7)} = \\frac{-8}{16} = -\\frac{1}{2}',
  'الخطوة 2: نعوض في الصيغة',
  '',
  'y = mx + b',
  '',
  '4 = -\\frac{1}{2}(-7) + b',
  '',
  'b = \\frac{1}{2}',
  '',
  'y = -\\frac{1}{2}x + \\frac{1}{2} \\quad \\text{لذا}',
  'وفي المثال السابق كانت المعادلة y = 2x + 3 حيث b = 3, m = 2',
].join('\n');

const board = (...latex: string[]) =>
  boardPhases(
    latex.map((line, k) => ({
      type: 'wb_draw_latex',
      latex: line,
      x: 60,
      y: 40 + 80 * k,
      elementId: `wb_${k + 1}`,
    })) as unknown as BoardActionInput[],
  )[0]!;
const ctxOf = (patch: Partial<BoardValidationContext>): BoardValidationContext => ({
  sourceTexts: [],
  ...patch,
});
const findings = (latex: string[], patch: Partial<BoardValidationContext>) =>
  equivalenceFindings(board(...latex), ctxOf(patch)).map((item) => [
    item.code,
    item.verdict,
    item.drawingIds,
  ]);

describe('the board-formula rule', () => {
  it('Arabic source text is not read, canvas can fail', () => {
    const legacy = (latex: string, ctx: BoardValidationContext) =>
      equivalenceFindings(board(latex), ctx).map((item) => item.code);
    // Two `y = …` lines on the slide fail a board that copies one of them, and an Arabic
    // source unit is never compared.
    expect(
      legacy('y = 2x + 3', {
        sourceTexts: [UNIT_214],
        canvasLines: ['y = 2x + 3', 'y = -\\frac{1}{2}x + \\frac{1}{2}'],
      }),
    ).toEqual(['WB_FORMULA_NOT_SOURCE']);
    expect(legacy('m = \\frac{x_2 - x_1}{y_2 - y_1}', { sourceTexts: [UNIT_214] })).toEqual([]);
  });
});

describe('the step rule on a real derivation (unchanged)', () => {
  const derivation = [
    'm = \\frac{-4 - 4}{9 - (-7)}',
    'm = \\frac{-8}{16}',
    'm = -\\frac{1}{2}',
    'y = mx + b',
    '4 = -\\frac{1}{2}(-7) + b',
    'b = \\frac{1}{2}',
    'y = -\\frac{1}{2}x + \\frac{1}{2}',
  ];

  it('no valid intermediate step fails; a substituted instance is at most unverified', () => {
    const verdicts = derivation.slice(1).map((line, k) => {
      const pair = compareStepPair(derivation[k]!, line);
      return pair.status === 'compared' ? pair.comparison.verdict : pair.reason;
    });
    expect(verdicts).not.toContain('not_equivalent');
    expect(verdicts).toEqual([
      'equivalent',
      'equivalent',
      // A value stated before the formula it goes into, then the formula with the values
      // in: not equivalence steps. The evaluator cannot decide them: kept and flagged.
      'unverifiable',
      'unverifiable',
      'equivalent',
      'NO_SHARED_VARIABLE',
    ]);
    const result = validateBoardActions(
      derivation.map((latex, k) => ({
        type: 'wb_draw_latex',
        latex,
        x: 60 + 440 * Math.floor(k / 5),
        y: 40 + 90 * (k % 5),
        elementId: `wb_${k + 1}`,
      })) as unknown as BoardActionInput[],
      { sourceTexts: [UNIT_214], materialOverlap: true },
    );
    expect(result.findings.filter((item) => item.verdict === 'fail')).toEqual([]);
    expect(result.findings.map((item) => item.code)).toEqual(['WB_STEP_UNVERIFIED']);
  });

  it('a wrong step still fails (`100 = 20t` → `t = 4`)', () => {
    expect(findings(['d = vt', '100 = 20t', 't = 4'], {})).toEqual([
      ['WB_STEP_NOT_EQUIVALENT', 'fail', ['wb_3']],
      ['WB_STEP_UNVERIFIED', 'unverifiable', ['wb_2']],
    ]);
  });
});

describe('g5.v16 notation the evaluator does not read (guard grammar `isBoardTexV16`)', () => {
  const lines = [
    ...V16_ADDED_TEX_SYMBOLS.map((name) =>
      ['angle', 'triangle'].includes(name)
        ? `\\${name} A = 90`
        : ['parallel', 'perp'].includes(name)
          ? `a \\${name} b`
          : name === 'infty'
            ? 'x < \\infty'
            : `y = \\${name} x`,
    ),
    '|x| = 3',
    "f'(x) = 2x",
    'y = |x - 2| + 1',
  ];

  it.each(lines)('%s is never a hard failure of the math rules', (latex) => {
    expect(isBoardTexV16(latex)).toBe(true);
    const result = validateBoardActions(
      [
        { type: 'wb_open' },
        { type: 'wb_draw_latex', latex, x: 60, y: 40, width: 400, height: 80, elementId: 'wb_1' },
        { type: 'speech', text: 'نشرح.' },
        { type: 'wb_clear' },
        { type: 'wb_close' },
      ] as unknown as BoardActionInput[],
      {
        sourceTexts: [`المعادلة ${latex} حيث a و b و A و f و x و y`],
        subjectCode: 'MATH',
        cursorLayout: true,
        compareBasis: true,
        materialOverlap: true,
      },
    );
    expect(result.findings.filter((item) => item.verdict === 'fail')).toEqual([]);
  });
});
