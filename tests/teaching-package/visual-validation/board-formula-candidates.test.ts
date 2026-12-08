/**
 * Owner, 7 Dec 2026 (math 214, issue 2): the board-formula rule of the checked board.
 * Equation candidates are read out of Arabic prose with embedded math; a board equation
 * is compared with the candidates of the slide's own source units (trusted), never judged
 * wrong because a DIFFERENT equation has the same left symbol; the slide's canvas lines
 * are never proof. Every pinned (warn-only) run keeps the old rule.
 */
import { describe, expect, it } from 'vitest';

import {
  compareStepPair,
  equivalenceFindings,
  formulaDecisions,
} from '@/lib/server/teaching-package/visual-validation/board-math';
import {
  equationCandidatesOf,
  extractEquationCandidates,
} from '@/lib/server/teaching-package/visual-validation/source-equations';
import {
  boardPhases,
  type BoardActionInput,
  type BoardValidationContext,
} from '@/lib/server/teaching-package/visual-validation/types';
import { validateBoardActions } from '@/lib/server/teaching-package/visual-validation/validate-board';
import { V16_ADDED_TEX_SYMBOLS, isBoardTexV16 } from '@openmaic/generation';

import { boardInputOf, fixture } from './fixture-loader';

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
  formulaCandidates: true,
  ...patch,
});
const decide = (latex: string, patch: Partial<BoardValidationContext>) =>
  formulaDecisions(board(latex), ctxOf(patch))[0];
const findings = (latex: string[], patch: Partial<BoardValidationContext>) =>
  equivalenceFindings(board(...latex), ctxOf(patch)).map((item) => [
    item.code,
    item.verdict,
    item.drawingIds,
  ]);

describe('equation candidates out of source text', () => {
  it('reads the equations of Arabic prose with embedded math, chains and comma lists', () => {
    expect(extractEquationCandidates(UNIT_214).map((candidate) => candidate.latex)).toEqual([
      'm = \\frac{y_2 - y_1}{x_2 - x_1}',
      'm = \\frac{-4 - 4}{9 - (-7)}',
      'm = \\frac{-8}{16}',
      'm = -\\frac{1}{2}',
      'y = mx + b',
      '4 = -\\frac{1}{2}(-7) + b',
      'b = \\frac{1}{2}',
      'y = -\\frac{1}{2}x + \\frac{1}{2}',
      'y = 2x + 3',
      'b = 3',
      'm = 2',
    ]);
  });

  it('drops what is not an equation and never guesses', () => {
    expect(extractEquationCandidates('الميل هو التغير الرأسي على التغير الأفقي')).toEqual([]);
    expect(extractEquationCandidates('النقطة (2, 3) تقع على المستقيم')).toEqual([]);
    expect(extractEquationCandidates('x = ')).toEqual([]);
    expect(extractEquationCandidates('2x + 3 < 7')).toEqual([]);
    // A decimal comma is not a list of equations.
    expect(extractEquationCandidates('y = 2,5')).toEqual([]);
  });

  it('accepts `$…$`, `\\left( \\right)`, `\\dfrac`, Unicode signs and Arabic-Indic digits', () => {
    const latex = (text: string) => extractEquationCandidates(text).map((item) => item.latex);
    expect(latex('إذن $y = \\dfrac{1}{2}x − 3$.')).toEqual(['y = \\frac{1}{2}x - 3']);
    expect(latex('A = \\left( x + 1 \\right)\\left( x - 1 \\right)')).toEqual([
      'A = ( x + 1 )( x - 1 )',
    ]);
    expect(latex('ص = ٢ ، y = ٢x + ٣')).toEqual(['y = 2x + 3']);
    expect(latex('C = 0.35t + 20 \\qquad C = 0.30t + 30')).toEqual([
      'C = 0.35t + 20',
      'C = 0.30t + 30',
    ]);
  });

  it('keeps every candidate once across several texts', () => {
    expect(
      equationCandidatesOf(['y = 2x + 3', 'المعادلة y = 2x + 3', 'y = 3 + 2x']).map(
        (item) => item.latex,
      ),
    ).toEqual(['y = 2x + 3', 'y = 3 + 2x']);
  });
});

describe('the candidate table (enforce only)', () => {
  const trusted = { trustedSourceTexts: [UNIT_214] };

  it('two equations with the same left symbol: the board may copy either one', () => {
    expect(decide('y = 2x + 3', trusted)?.decision).toBe('match');
    expect(decide('y = -\\frac{1}{2}x + \\frac{1}{2}', trusted)?.decision).toBe('match');
    expect(findings(['y = 2x + 3'], trusted)).toEqual([]);
    expect(findings(['y = -\\frac{1}{2}x + \\frac{1}{2}'], trusted)).toEqual([]);
  });

  it('equivalent forms pass (`3 + 2x`, `0.5` for `\\frac{1}{2}`)', () => {
    expect(decide('y = 3 + 2x', trusted)?.decision).toBe('match');
    expect(decide('y = -0.5x + 0.5', trusted)?.decision).toBe('match');
    expect(decide('y = \\frac{1 - x}{2}', trusted)?.decision).toBe('match');
  });

  it('several different trusted equations and the board matches none: unverifiable, kept', () => {
    expect(decide('y = 2x + 5', trusted)?.decision).toBe('unmatched');
    expect(findings(['y = 2x + 5'], trusted)).toEqual([
      ['WB_FORMULA_UNMATCHED', 'unverifiable', ['wb_1']],
    ]);
  });

  it('ONE trusted formula and the board contradicts it: still a fail, with the book formula', () => {
    expect(decide('m = \\frac{x_2 - x_1}{y_2 - y_1}', trusted)).toEqual({
      id: 'wb_1',
      decision: 'not-source',
      trustedLatex: 'm = \\frac{y_2 - y_1}{x_2 - x_1}',
    });
    expect(findings(['m = \\frac{x_2 - x_1}{y_2 - y_1}'], trusted)).toEqual([
      ['WB_FORMULA_NOT_SOURCE', 'fail', ['wb_1']],
    ]);
    // The same formula written in two forms is still ONE formula.
    expect(
      decide('A = l + w', { trustedSourceTexts: ['A = lw', 'المساحة A = wl'] })?.decision,
    ).toBe('not-source');
  });

  // Math 214 real build, 8 Dec 2026 (slide 22, "the parallel line"): the book gives the
  // line `y = -3/4 x + 3`; the answer is the parallel line through (-3, 6),
  // `y = -3/4 x + 15/4`. The first candidate rule failed the answer and wrote the given
  // line over it.
  it('ONE trusted equation with one variable is an instance: a different line is never a fail', () => {
    const given = {
      trustedSourceTexts: ['اكتب معادلة المستقيم الموازي للمستقيم\ny = -\\frac{3}{4}x + 3'],
    };
    const answer = 'y=-\\frac{3}{4}x+\\frac{15}{4}';
    expect(decide(answer, given)).toEqual({ id: 'wb_1', decision: 'unmatched' });
    expect(findings([answer], given)).toEqual([['WB_FORMULA_UNMATCHED', 'unverifiable', ['wb_1']]]);
    // The given line itself still matches.
    expect(decide('y = 3 - \\frac{3}{4}x', given)?.decision).toBe('match');
    // A cost rule is an instance too.
    expect(decide('C = 0.30t + 30', { trustedSourceTexts: ['C = 0.35t + 20'] })?.decision).toBe(
      'unmatched',
    );
  });

  // The mirror of slide 22: the book prints only the general formula and the board writes a
  // worked example. The variables differ, so the two are never compared and never replaced.
  it('a general formula never overwrites a worked example of it', () => {
    for (const [general, example] of [
      ['y = mx + b', 'y = 3x + 8'],
      ['C = mt + b', 'C = 0.35t + 20'],
      ['y - y_1 = m(x - x_1)', 'y - 5 = -2(x - 3)'],
    ] as const) {
      const only = { trustedSourceTexts: [general] };
      expect(decide(example, only)?.decision ?? 'none', example).not.toBe('not-source');
      expect(
        findings([example], only).filter(([code]) => code === 'WB_FORMULA_NOT_SOURCE'),
        example,
      ).toEqual([]);
    }
  });

  it('a numeric right side is a computed instance: never judged by this rule', () => {
    for (const latex of ['m = 2', 'm = 7', 'b = \\frac{1}{2}', 'b = 0.5', 'm = \\frac{-8}{16}']) {
      expect(decide(latex, trusted)?.decision, latex).toBe('instance');
      expect(findings([latex], trusted), latex).toEqual([]);
    }
  });

  it('canvas lines are never proof: they cannot fail a board and cannot clear one', () => {
    // No trusted equation with this signature: a canvas mismatch is unverifiable only.
    const canvasOnly = { trustedSourceTexts: ['نص بلا معادلات'], canvasLines: ['C = 0.35t + 20'] };
    expect(decide('C = 0.35t + 20', canvasOnly)?.decision).toBe('slide-match');
    expect(findings(['C = 0.35t + 20'], canvasOnly)).toEqual([]);
    expect(findings(['C = 0.53t + 20'], canvasOnly)).toEqual([
      ['WB_FORMULA_SLIDE_MISMATCH', 'unverifiable', ['wb_1']],
    ]);
    // A wrong formula copied onto the slide too does not clear the board against the book.
    expect(
      decide('m = \\frac{x_2 - x_1}{y_2 - y_1}', {
        ...trusted,
        canvasLines: ['m = \\frac{x_2 - x_1}{y_2 - y_1}'],
      })?.decision,
    ).toBe('not-source');
    // Nothing to compare with: no finding.
    expect(decide('P = 2l + 2w', { trustedSourceTexts: ['نص'] })?.decision).toBe('none');
  });

  it('the trusted texts are the slide’s own units; all units only without them', () => {
    const whole = { sourceTexts: ['A = lw'], trustedSourceTexts: ['نص بلا معادلات'] };
    expect(decide('A = l + w', whole)?.decision).toBe('none');
    expect(decide('A = l + w', { sourceTexts: ['A = lw'] })?.decision).toBe('not-source');
  });

  it('the seeded cases hold under the candidate rule too', () => {
    const run = (id: string) => {
      const entry = fixture(id);
      return equivalenceFindings(boardPhases(boardInputOf(entry))[0]!, {
        sourceTexts: entry.source ?? [],
        formulaCandidates: true,
      }).map((item) => [item.code, item.verdict, item.drawingIds]);
    };
    expect(run('F-EQ-03')).toEqual([['WB_FORMULA_NOT_SOURCE', 'fail', ['wb_1']]]);
    expect(run('N-EQ-02')).toEqual([]);
    expect(run('F-NOT-01')).toEqual([]);
  });

  it('every pinned run keeps the old rule: Arabic source text is not read, canvas can fail', () => {
    const legacy = (latex: string, ctx: BoardValidationContext) =>
      equivalenceFindings(board(latex), ctx).map((item) => item.code);
    // The 7 Dec behaviour, unchanged without the flag: two `y = …` lines on the slide fail
    // a board that copies one of them, and an Arabic source unit is never compared.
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
      { sourceTexts: [UNIT_214], formulaCandidates: true, materialOverlap: true },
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
        formulaCandidates: true,
        materialOverlap: true,
      },
    );
    expect(result.findings.filter((item) => item.verdict === 'fail')).toEqual([]);
  });
});
