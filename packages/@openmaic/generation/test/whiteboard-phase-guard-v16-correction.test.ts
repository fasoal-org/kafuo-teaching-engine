/**
 * Lecture whiteboard corrections (owner, 7 Dec 2026; math 214 build report): the g5.v16
 * guard corrects before it removes, drops one element instead of the board, records the
 * evidence of every correction and removal, and re-flows lines it had laid on top of each
 * other. The default profile is untouched (`whiteboard-phase-guard.test.ts`).
 *
 * Vertical expandable whiteboard, P2a (plan v1.4 §4.2, §4.4.2): the guard applies no count
 * cap and no bottom, clamps and moves nothing, and runs no layout until the group layout of
 * P2c. Every expectation here that changed for it carries a comment that starts with
 * "Expandable whiteboard P2a" and says what it was.
 */
import { describe, expect, it } from 'vitest';

import type { Action } from '@openmaic/dsl';
import {
  boardBoxesOverlap,
  boardContentBox,
  checkLectureBoardPhase,
  effectiveTextHeight,
  isBoardTex,
  isBoardTexV16,
  LATEX_DEFAULT,
  normalizeBoardTexV16,
  normalizeLectureBoard,
  TEXT_DEFAULT,
  type LectureBoardGuardDetail,
} from '@openmaic/generation';

import { hasNonFiniteNumber, jsonSafeRecord } from '../src/whiteboard-guard-evidence.js';

type Fields = Record<string, unknown>;

let n = 0;
const speech = (text: string): Action => ({ id: `s${++n}`, type: 'speech', text });
const op = (type: string, fields: Fields): Action =>
  ({ id: `m${++n}`, type, ...fields }) as unknown as Action;
const latex = (tex: unknown, y = 40, extra: Fields = {}): Action =>
  op('wb_draw_latex', { latex: tex, x: 60, y, ...extra });
const text = (content: unknown, y = 40, extra: Fields = {}): Action =>
  op('wb_draw_text', { content, x: 60, y, ...extra });
const cue = (): Action => op('spotlight', { elementId: 'rule' });

function guard(input: Action[]) {
  let codes: string[] = [];
  let details: LectureBoardGuardDetail[] = [];
  const warnings: string[] = [];
  const out = normalizeLectureBoard(input, {
    eligible: true,
    profile: 'g5.v16',
    logger: { debug() {}, info() {}, error() {}, warn: (line) => warnings.push(line) },
    onBoardFindings: (findings) => {
      codes = findings.codes;
      details = findings.details ?? [];
    },
  });
  const board = out.filter((a) => a.type.startsWith('wb_')) as unknown as Fields[];
  const drawn = (type: string) => board.filter((a) => a.type === type);
  return { out, codes, details, warnings, board, drawn };
}
const speechOf = (actions: readonly Action[]) => actions.filter((a) => a.type === 'speech');
const valid = (out: readonly Action[]) => checkLectureBoardPhase(out, { profile: 'g5.v16' });

/** Overlapping content pairs, read as playback builds the board (an erased drawing is gone). */
function overlaps(actions: readonly Action[]): [string, string][] {
  const live = new Map<string, NonNullable<ReturnType<typeof boardContentBox>>>();
  const pairs: [string, string][] = [];
  for (const action of actions as unknown as Fields[]) {
    const id = String(action.elementId ?? '');
    if (action.type === 'wb_delete') live.delete(id);
    const box = boardContentBox(action);
    if (!box) continue;
    for (const [other, placed] of live) if (boardBoxesOverlap(box, placed)) pairs.push([other, id]);
    live.set(id, box);
  }
  return pairs;
}

describe('B. no non-finite number leaves the guard (math 214 issue 1)', () => {
  it('a transform, a delete and a connector have no coordinates of their own: every number is finite', () => {
    const input = [
      speech('S0'),
      latex('2x + 4 = 10', 40, { elementId: 'eq1' }),
      op('wb_draw_table', {
        elementId: 'tb',
        data: [
          ['x', 'y'],
          ['0', '8'],
        ],
        x: 560,
        y: 60,
        width: 300,
      }),
      text('نطرح 4', 140, { elementId: 'note', fontSize: 20 }),
      speech('S1'),
      op('wb_draw_line', { from: 'eq1', to: 'tb', label: 'قيم' }),
      op('wb_transform', { elementId: 'eq1', kind: 'equivalence', latex: '2x = 6' }),
      op('wb_transform', { elementId: 'note', kind: 'representation', content: 'نطرح أربعة' }),
      op('wb_delete', { elementId: 'note' }),
      speech('S2'),
      latex('x = 3', 240),
      speech('S3'),
    ];
    const { out, codes, drawn } = guard(input);
    expect(codes).toEqual([]);
    expect(hasNonFiniteNumber(out)).toBe(false);
    expect(JSON.parse(JSON.stringify(out))).toEqual(out);
    // The valid transforms are kept with their target reference.
    expect(drawn('wb_transform').map((t) => t.elementId)).toEqual(['wb_1', 'wb_3']);
    expect(drawn('wb_delete')[0]).toMatchObject({ elementId: 'wb_3' });
    expect(drawn('wb_draw_line')[0]).toMatchObject({ from: 'wb_1', to: 'wb_2' });
    for (const key of ['startX', 'startY', 'endX', 'endY']) {
      expect(Number.isFinite(drawn('wb_draw_line')[0]![key])).toBe(true);
    }
    expect(valid(out)).toEqual([]);
  });

  it('a non-finite model number is reported as a string and corrected or dropped alone', () => {
    const input = [
      speech('S0'),
      latex('x = 1', 40, { x: Number.NaN }),
      op('wb_draw_line', { startX: 100, startY: Number.POSITIVE_INFINITY, endX: 300, endY: 480 }),
      latex('x = 2', 200),
      speech('S1'),
    ];
    const { out, codes, details, drawn } = guard(input);
    expect(codes).toEqual(['WB_GUARD_PROJECTION']);
    expect(drawn('wb_draw_latex').map((f) => [f.latex, f.x, f.y])).toEqual([
      ['x = 1', 60, 40],
      ['x = 2', 60, 200],
    ]);
    expect(details.map((d) => [d.rule, d.outcome])).toEqual([
      ['box.coordinates', 'corrected'],
      ['line.endpoints', 'dropped'],
    ]);
    expect(details[0]!.original.x).toBe('NaN');
    expect(details[1]!.original.startY).toBe('Infinity');
    expect(hasNonFiniteNumber([out, details])).toBe(false);
    expect(JSON.parse(JSON.stringify(details))).toEqual(details);
  });

  it('the evidence helpers: plain JSON only, long strings cut, deep values capped', () => {
    const safe = jsonSafeRecord({
      id: 'x',
      a: Number.NaN,
      b: -Infinity,
      c: 'x'.repeat(900),
      d: undefined,
      e: () => 1,
      f: Array.from({ length: 80 }, (_, k) => k),
      g: { h: { i: { j: { k: { l: 1 } } } } },
    });
    expect(safe).toMatchObject({ id: 'x', a: 'NaN', b: '-Infinity' });
    expect((safe.c as string).length).toBe(500);
    expect(safe).not.toHaveProperty('d');
    expect(safe).not.toHaveProperty('e');
    expect((safe.f as unknown[]).length).toBe(24);
    expect(JSON.parse(JSON.stringify(safe))).toEqual(safe);
    expect(jsonSafeRecord({ id: 'x', type: 't', y: 1 }, ['id', 'type'])).toEqual({ y: 1 });
    expect(hasNonFiniteNumber({ a: [1, { b: Number.NaN }] })).toBe(true);
    expect(hasNonFiniteNumber({ a: [1, { b: '2' }] })).toBe(false);
  });
});

describe('C. a formula is corrected into the grammar before it is refused', () => {
  const FF = '\u000c';
  const TAB = '\u0009';
  const LF = '\u000a';
  const CR = '\u000d';
  const BS = '\u0008';
  it.each([
    // A backslash eaten by JSON.
    ['json \\f', `y = ${FF}rac{3}{4}x`, 'y = \\frac{3}{4}x', 'latex.json-escape'],
    ['json \\t times', `3 ${TAB}imes 4`, '3 \\times 4', 'latex.json-escape'],
    ['json \\t theta', `${TAB}heta = 30`, '\\theta = 30', 'latex.json-escape'],
    ['json \\n', `x ${LF}e 2`, 'x \\ne 2', 'latex.json-escape'],
    ['json \\r arrow', `a ${CR}ightarrow b`, 'a \\rightarrow b', 'latex.json-escape'],
    ['json \\r rho', `${CR}ho = 2`, '\\rho = 2', 'latex.json-escape'],
    ['json \\b', `${BS}eta = 2`, '\\beta = 2', 'latex.json-escape'],
    ['json \\n then alias', `x ${LF}eq 2`, 'x \\ne 2', 'latex.json-escape'],
    // Aliases.
    ['\\leq', 'x \\leq 3', 'x \\le 3', 'latex.command-aliases'],
    ['\\geq', 'x \\geq 3', 'x \\ge 3', 'latex.command-aliases'],
    ['\\neq', 'x \\neq 3', 'x \\ne 3', 'latex.command-aliases'],
    ['\\to', 'a \\to b', 'a \\rightarrow b', 'latex.command-aliases'],
    ['\\dfrac', 'y = \\dfrac{1}{2}x', 'y = \\frac{1}{2}x', 'latex.command-aliases'],
    ['\\tfrac', 'y = \\tfrac{1}{2}x', 'y = \\frac{1}{2}x', 'latex.command-aliases'],
    ['\\cdotp', '2 \\cdotp 3', '2 \\cdot 3', 'latex.command-aliases'],
    // \left / \right before a bracket.
    ['\\left \\right', '\\left( x + 1 \\right)^{2}', '( x + 1 )^{2}', 'latex.left-right'],
    ['\\left[ \\right]', '\\left[ 1, 2 \\right]', '[ 1, 2 ]', 'latex.left-right'],
    // Wrapping math delimiters.
    ['$…$', '$y = 2x$', 'y = 2x', 'latex.math-delimiters'],
    ['\\(…\\)', '\\(y = 2x\\)', 'y = 2x', 'latex.math-delimiters'],
    // Unicode signs.
    ['−', 'x − 3 = 1', 'x - 3 = 1', 'latex.unicode-signs'],
    ['×', '2 × 3', '2 \\times 3', 'latex.unicode-signs'],
    ['× before a letter', '2×x', '2\\times x', 'latex.unicode-signs'],
    ['÷', '6 ÷ 2', '6 \\div 2', 'latex.unicode-signs'],
    ['≤', 'x ≤ 3', 'x \\le 3', 'latex.unicode-signs'],
    ['≥', 'x ≥ 3', 'x \\ge 3', 'latex.unicode-signs'],
    ['≠', 'x ≠ 3', 'x \\ne 3', 'latex.unicode-signs'],
    ['≈', 'x ≈ 3', 'x \\approx 3', 'latex.unicode-signs'],
    ['·', '2 · 3', '2 \\cdot 3', 'latex.unicode-signs'],
    ['π', 'C = 2πr', 'C = 2\\pi r', 'latex.unicode-signs'],
    ['°', '90°', '90^{\\circ}', 'latex.unicode-signs'],
    // Arabic-Indic digits, the Arabic comma, thin and no-break spaces, spacing commands.
    ['Arabic-Indic digits', '٣x + ٥ = ١١', '3x + 5 = 11', 'latex.arabic-digits'],
    ['Arabic comma', '(1، 2)', '(1, 2)', 'latex.arabic-punctuation'],
    ['spaces', 'x = 2', 'x = 2', 'latex.spaces'],
    ['\\,', '5\\,\\mathrm{m}', '5 \\mathrm{m}', 'latex.spacing-commands'],
  ])('%s: corrected, revalidated, recorded', (_name, raw, fixed, rule) => {
    const input = [speech('S0'), latex(raw), speech('S1')];
    const { out, codes, details, drawn } = guard(input);
    expect(codes).toEqual([]);
    expect(drawn('wb_draw_latex').map((f) => f.latex)).toEqual([fixed]);
    // Revalidated: the corrected line passes the DEFAULT grammar too (no g5.v16 notation).
    expect(isBoardTex(fixed)).toBe(true);
    expect(isBoardTexV16(fixed)).toBe(true);
    expect(valid(out)).toEqual([]);
    expect(details).toHaveLength(1);
    expect(details[0]).toMatchObject({
      code: 'WB_GUARD_PROJECTION',
      rule: 'latex.grammar',
      actionIndex: 1,
      actionType: 'wb_draw_latex',
      outcome: 'corrected',
      original: { latex: raw, x: 60, y: 40 },
      corrected: { latex: fixed, x: 60, y: 40, width: 400, height: 80 },
    });
    expect(details[0]!.reason).toContain(rule);
    expect(normalizeBoardTexV16(raw)).toMatchObject({ tex: fixed });
    expect(normalizeBoardTexV16(raw).rules).toContain(rule);
  });

  it.each([
    ['a different arrow is never guessed', 'a \\Rightarrow b', '\\Rightarrow'],
    ['a missing brace is never guessed', 'y = \\frac{1}{2', 'not well formed'],
    ['words stay out of a formula', '\\text{slope} = 3', '\\text'],
    ['an indexed root is not in the grammar', '\\sqrt[3]{8} = 2', 'not well formed'],
    ['a line break between two equations is never joined', 'x = 1\ny = 2', 'control character'],
  ])('%s: only that formula is dropped, with the exact rule', (_name, raw, hint) => {
    const input = [speech('S0'), latex('y = 1'), latex(raw, 120), speech('S1')];
    const { out, codes, details, drawn } = guard(input);
    expect(codes).toEqual(['WB_GUARD_PROJECTION']);
    expect(drawn('wb_draw_latex').map((f) => f.latex)).toEqual(['y = 1']);
    expect(speechOf(out)).toEqual(speechOf(input));
    expect(details).toHaveLength(1);
    expect(details[0]).toMatchObject({ rule: 'latex.grammar', outcome: 'dropped', actionIndex: 2 });
    expect(details[0]!.reason).toContain(hint);
    expect(details[0]).not.toHaveProperty('corrected');
  });

  it('a formula over 160 characters is dropped by its own rule', () => {
    const long = Array.from({ length: 60 }, (_, k) => `x_${k % 10}`).join(' + ');
    const { details } = guard([speech('S0'), latex('y = 1'), latex(long, 120), speech('S1')]);
    expect(details[0]).toMatchObject({ rule: 'latex.length', outcome: 'dropped' });
    expect(details[0]!.reason).toContain('160');
  });

  it('a transform result and the formation parts are corrected the same way', () => {
    const input = [
      speech('S0'),
      latex('2x \\leq 6', 40, { elementId: 'eq1', formation: { parts: ['2x', '\\leq 6'] } }),
      speech('S1'),
      op('wb_transform', { elementId: 'eq1', kind: 'equivalence', latex: 'x ≤ 3' }),
      speech('S2'),
    ];
    const { codes, drawn, warnings } = guard(input);
    expect(codes).toEqual([]);
    expect(warnings).toEqual([]);
    expect(drawn('wb_draw_latex')[0]).toMatchObject({
      latex: '2x \\le 6',
      formation: { parts: ['2x', '\\le 6'], partMs: 700 },
    });
    expect(drawn('wb_transform')[0]).toMatchObject({ elementId: 'wb_1', latex: 'x \\le 3' });
  });
});

describe('C. the g5.v16 grammar: curriculum notation the renderers draw', () => {
  const ADDED = [
    '|x - 3| = 5',
    '|x| + |y|',
    '\\sin x = 0',
    '\\cos^{2} x + \\sin^{2} x = 1',
    '\\tan \\theta',
    '\\log_2 8 = 3',
    '\\ln x',
    '\\angle A = 90^{\\circ}',
    '\\triangle ABC',
    'AB \\parallel CD',
    'AB \\perp CD',
    'x \\rightarrow \\infty',
    "f'(x) = 2x",
    "y'' + y = 0",
    "A'B'",
  ];
  it.each(ADDED)('%s is drawn as written, with no correction', (tex) => {
    expect(isBoardTex(tex)).toBe(false);
    expect(isBoardTexV16(tex)).toBe(true);
    const { codes, details, drawn } = guard([speech('S0'), latex(tex), speech('S1')]);
    expect(codes).toEqual([]);
    expect(details).toEqual([]);
    expect(drawn('wb_draw_latex')[0]!.latex).toBe(tex);
  });

  it('the default profile still refuses the g5.v16 notation', () => {
    const input = [speech('S0'), latex('|x| = 2'), speech('S1')];
    const out = normalizeLectureBoard(input, { eligible: true });
    expect(out.filter((a) => a.type.startsWith('wb_'))).toEqual([]);
  });

  it.each([
    '|x',
    'x | y',
    "f^{2}'",
    "x''''",
    '\\sqrt[3]{8}',
    '\\sinh x',
    '\\lim x',
    'x^\\sqrt{2}',
    '\\text{a}',
  ])('%s stays refused', (tex) => {
    expect(isBoardTexV16(tex)).toBe(false);
  });

  it('is a superset of the default grammar: whatever the default accepts, g5.v16 accepts', () => {
    const corpus = [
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
      'y - y_1 = m(x - x_1)',
      '\\mathrm{SO}_4^{2-}',
      '50 \\%',
      'N_2 + 3H_2 \\rightleftharpoons 2NH_3',
      'x_{10}^{2}',
      '[1, 2]',
      '<b>x</b>',
      'x'.repeat(161),
    ];
    for (const tex of corpus) {
      if (isBoardTex(tex)) expect(isBoardTexV16(tex), tex).toBe(true);
      // Without the added notation the two grammars agree exactly.
      expect(isBoardTexV16(tex), tex).toBe(isBoardTex(tex));
    }
  });
});

describe('C. tables, positions and text: safe repairs only', () => {
  it('numeric table cells become strings; the table is kept', () => {
    const input = [
      speech('S0'),
      op('wb_draw_table', {
        data: [
          ['x', 'y'],
          [0, 8],
          [1, 11.5],
          [' 2 ', null],
        ],
        x: 60,
        y: 40,
        width: 300,
      }),
      speech('S1'),
    ];
    const { codes, details, drawn } = guard(input);
    expect(codes).toEqual([]);
    expect(drawn('wb_draw_table')[0]!.data).toEqual([
      ['x', 'y'],
      ['0', '8'],
      ['1', '11.5'],
      ['2', ''],
    ]);
    expect(details[0]).toMatchObject({ rule: 'table.cell', outcome: 'corrected' });
    expect(details[0]!.reason).toContain('table.cell-to-string');
  });

  it('a ragged table has no safe repair: only it is dropped', () => {
    const input = [
      speech('S0'),
      latex('y = 1'),
      op('wb_draw_table', { data: [['x', 'y'], ['0']], x: 560, y: 60 }),
      speech('S1'),
    ];
    const { codes, details, drawn } = guard(input);
    expect(codes).toEqual(['WB_GUARD_PROJECTION']);
    expect(drawn('wb_draw_latex')).toHaveLength(1);
    expect(details[0]).toMatchObject({ rule: 'table.shape', outcome: 'dropped' });
  });

  // Expandable whiteboard P2c (plan v1.4 §4.4.2). A missing position takes its default, the
  // region's top-left corner (stage 2), so the two `work` lines take the same corner. The
  // three lines are one group (same step, same lane), and the row offsets (step 3) put the
  // third one 8 under the second: 110 + 80 + 8 = 198. (P2a: both at 110, overlapping;
  // before P2a: 190.)
  it('a region without coordinates takes the region’s top-left corner; two lines on one corner become two rows', () => {
    const input = [
      speech('S0'),
      op('wb_draw_latex', { latex: 'y = mx + b', region: 'reference' }),
      op('wb_draw_latex', { latex: 'y = 3x + 8', region: 'work' }),
      op('wb_draw_latex', { latex: 'y = 11', region: 'work' }),
      speech('S1'),
    ];
    const { out, codes, details, drawn } = guard(input);
    expect(codes).toEqual([]);
    expect(drawn('wb_draw_latex').map((f) => [f.region, f.x, f.y, f.groupId])).toEqual([
      ['reference', 20, 20, 'wbg_1'],
      ['work', 40, 110, 'wbg_1'],
      ['work', 40, 198, 'wbg_1'],
    ]);
    // What is not routine is listed first; the row offset is routine.
    expect(details.map((d) => [d.mintedId, d.rule, d.outcome])).toEqual([
      ['wb_1', 'box.coordinates', 'corrected'],
      ['wb_2', 'box.coordinates', 'corrected'],
      ['wb_3', 'box.coordinates', 'corrected'],
      ['wb_3', 'layout.flow-spacing', 'corrected'],
    ]);
    expect(details[0]!.reason).toContain('box.region-default');
    expect(details[3]).toMatchObject({
      code: 'WB_LAYOUT_REFLOW',
      original: { x: 40, y: 110, width: 400, height: 80 },
      corrected: { x: 40, y: 198, width: 400, height: 80, groupId: 'wbg_1' },
    });
    expect(overlaps(out)).toEqual([]);
  });

  it('no region and no coordinates: the next free row of the left half', () => {
    const input = [
      speech('S0'),
      latex('y = 3x + 8', 40),
      op('wb_draw_latex', { latex: 'y = 11' }),
      op('wb_draw_text', { content: 'النتيجة', x: '60', y: '300' }),
      speech('S1'),
    ];
    const { out, codes, details, drawn } = guard(input);
    expect(codes).toEqual([]);
    expect(drawn('wb_draw_latex').map((f) => [f.x, f.y])).toEqual([
      [60, 40],
      [60, 120],
    ]);
    expect(drawn('wb_draw_text')[0]).toMatchObject({ x: 60, y: 300 });
    expect(details.map((d) => d.reason.split('Corrected by: ')[1])).toEqual([
      'box.next-free-row.',
      'box.numeric-string.',
    ]);
    expect(overlaps(out)).toEqual([]);
  });

  it('a point marker or a line with no position has no safe repair: only it is dropped', () => {
    const input = [
      speech('S0'),
      latex('y = 1'),
      op('wb_draw_shape', { shape: 'circle', width: 10, height: 10 }),
      op('wb_draw_shape', { shape: 'rectangle', x: 10, y: 10, width: 100, height: 60 }),
      op('wb_draw_chart', { x: 10, y: 10, width: 100, height: 60 }),
      speech('S1'),
    ];
    const { codes, details, drawn } = guard(input);
    expect(codes).toEqual(['WB_GUARD_PROJECTION']);
    expect(drawn('wb_draw_latex')).toHaveLength(1);
    expect(details.map((d) => [d.rule, d.outcome])).toEqual([
      ['box.coordinates', 'dropped'],
      ['shape.kind', 'dropped'],
      ['type.unsupported', 'dropped'],
    ]);
  });

  it('text: whitespace is collapsed and wrapping `$` dropped; nothing is truncated or reworded', () => {
    const long = 'كلمة '.repeat(30).trim();
    const input = [
      speech('S0'),
      text('نقطة\tالمقطع:\n(0، 8)', 40),
      text('$x = 2$', 140),
      speech('S1'),
      text(long, 240),
      text('3 \u0009imes 4', 340),
      text('الثمن 5$', 440),
      speech('S2'),
    ];
    const { out, codes, details, drawn } = guard(input);
    expect(codes).toEqual(['WB_GUARD_PROJECTION']);
    expect(drawn('wb_draw_text').map((f) => f.content)).toEqual(['نقطة المقطع: (0، 8)', 'x = 2']);
    expect(details.map((d) => [d.actionIndex, d.rule, d.outcome])).toEqual([
      [1, 'text.forbidden', 'corrected'],
      [2, 'text.forbidden', 'corrected'],
      [4, 'text.length', 'dropped'],
      [5, 'text.forbidden', 'dropped'],
      [6, 'text.forbidden', 'dropped'],
    ]);
    expect(details[2]!.reason).toContain('149');
    expect(speechOf(out)).toEqual(speechOf(input));
    expect(valid(out)).toEqual([]);
  });
});

describe('C. one element goes, never the board', () => {
  it('an invalid drawing takes only its dependents; the rest, the order and all speech stay', () => {
    const input = [
      speech('S0'),
      latex('x = 1', 40, { elementId: 'a' }),
      latex('\\text{no}', 120, { elementId: 'bad' }),
      speech('S1'),
      op('wb_draw_line', { from: 'a', to: 'bad' }),
      op('wb_transform', { elementId: 'bad', kind: 'equivalence', latex: 'x = 2' }),
      op('wb_delete', { elementId: 'bad' }),
      latex('x = 3', 200, { elementId: 'c' }),
      speech('S2'),
      op('wb_draw_line', { from: 'a', to: 'c' }),
      speech('S3'),
    ];
    const { out, codes, details, board } = guard(input);
    expect(codes).toEqual(['WB_GUARD_PROJECTION', 'WB_REF_UNKNOWN']);
    expect(speechOf(out)).toEqual(speechOf(input));
    expect(board.map((a) => a.type)).toEqual([
      'wb_open',
      'wb_draw_latex',
      'wb_draw_latex',
      'wb_draw_line',
      'wb_clear',
      'wb_close',
    ]);
    expect(board[3]).toMatchObject({ from: 'wb_1', to: 'wb_2' });
    expect(details.map((d) => [d.actionIndex, d.code, d.rule, d.outcome])).toEqual([
      [2, 'WB_GUARD_PROJECTION', 'latex.grammar', 'dropped'],
      [4, 'WB_REF_UNKNOWN', 'ref.dropped-target', 'dropped'],
      [5, 'WB_REF_UNKNOWN', 'ref.dropped-target', 'dropped'],
      [6, 'WB_REF_UNKNOWN', 'ref.dropped-target', 'dropped'],
    ]);
    expect(details[0]).toMatchObject({
      actionType: 'wb_draw_latex',
      elementId: 'bad',
      original: { latex: '\\text{no}', x: 60, y: 120, elementId: 'bad' },
    });
    expect(valid(out)).toEqual([]);
    expect(JSON.parse(JSON.stringify(out))).toEqual(out);
  });

  it('a named connector that goes takes the connector that names it', () => {
    const input = [
      speech('S0'),
      latex('x = 1', 40, { elementId: 'a' }),
      op('wb_draw_line', { from: 'a', to: 'zz', elementId: 'link' }),
      op('wb_draw_line', { from: 'a', to: 'link' }),
      speech('S1'),
    ];
    const { codes, details, drawn } = guard(input);
    expect(codes).toEqual(['WB_REF_UNKNOWN']);
    expect(drawn('wb_draw_line')).toEqual([]);
    expect(details.map((d) => d.rule)).toEqual(['ref.unknown', 'ref.dropped-target']);
  });

  // Expandable whiteboard P2a (plan v1.4 §4.2): a step has no drawing cap. Was: the fifth
  // drawing that passed (`x = 5`) went with `WB_GUARD_STEP_TOO_LONG`, rule
  // `step.max-drawings`.
  it('a step with 5 drawings that pass keeps every one; only the refused drawing is recorded', () => {
    const input = [
      speech('S0'),
      latex('x = 1', 40),
      latex('\\text{no}', 120),
      latex('x = 2', 120),
      latex('x = 3', 200),
      latex('x = 4', 280),
      latex('x = 5', 360),
      speech('S1'),
    ];
    const { out, codes, details, drawn } = guard(input);
    expect(codes).toEqual(['WB_GUARD_PROJECTION']);
    expect(drawn('wb_draw_latex').map((f) => f.latex)).toEqual([
      'x = 1',
      'x = 2',
      'x = 3',
      'x = 4',
      'x = 5',
    ]);
    expect(details).toHaveLength(1);
    expect(details[0]).toMatchObject({
      code: 'WB_GUARD_PROJECTION',
      rule: 'latex.grammar',
      outcome: 'dropped',
      actionIndex: 2,
    });
    expect(valid(out)).toEqual([]);
  });

  it('a refused drawing in a step that is pruned anyway causes no other removal', () => {
    const input = [
      speech('S0'),
      latex('x = 1', 40),
      speech('S1'),
      cue(),
      latex('\\text{no}', 120),
      speech('S2'),
      latex('\\text{never said}', 200),
    ];
    const { out, codes, details, drawn } = guard(input);
    expect(codes).toEqual(['WB_GUARD_NO_SPEECH', 'WB_GUARD_AFTER_CUE']);
    expect(drawn('wb_draw_latex')).toHaveLength(1);
    expect(details.map((d) => [d.actionIndex, d.rule])).toEqual([
      [6, 'step.no-speech'],
      [4, 'step.after-cue'],
    ]);
    expect(speechOf(out)).toEqual(speechOf(input));
  });

  it('nothing drawable left: the board goes, with the element evidence and a board-removed detail', () => {
    const input = [speech('S0'), latex('\\text{no}'), speech('S1')];
    const { out, codes, details } = guard(input);
    expect(out).toEqual(speechOf(input));
    expect(codes).toEqual(['WB_GUARD_PROJECTION', 'WB_GUARD_EMPTY']);
    expect(details.map((d) => [d.code, d.rule, d.outcome])).toEqual([
      ['WB_GUARD_PROJECTION', 'latex.grammar', 'dropped'],
      ['WB_GUARD_EMPTY', 'board.empty', 'board-removed'],
    ]);
  });

  it('the structural whole-board rules stay, now with a board-removed detail', () => {
    const video = [op('play_video', { elementId: 'v' }), speech('a'), latex('y = 1'), speech('b')];
    const afterVideo = guard(video);
    expect(afterVideo.codes).toEqual(['WB_GUARD_VIDEO_BEFORE']);
    expect(afterVideo.out.filter((a) => a.type.startsWith('wb_'))).toEqual([]);
    expect(afterVideo.details).toEqual([
      expect.objectContaining({
        code: 'WB_GUARD_VIDEO_BEFORE',
        rule: 'board.video-before',
        outcome: 'board-removed',
        original: { boardActions: 1 },
      }),
    ]);
    let details: LectureBoardGuardDetail[] = [];
    normalizeLectureBoard([speech('a'), latex('y = 1'), speech('b')], {
      eligible: false,
      profile: 'g5.v16',
      onBoardFindings: (f) => (details = f.details ?? []),
    });
    expect(details).toEqual([
      expect.objectContaining({
        code: 'WB_GUARD_INELIGIBLE',
        rule: 'board.ineligible',
        outcome: 'board-removed',
      }),
    ]);
  });

  // P2c: the findings carry an evidence summary. A drawing the Writer left without a group
  // name is counted there (`WB_GROUP_FALLBACK`, `group.missing`: routine, counted only) and
  // is never a detail. With a group name on every drawing nothing at all is reported.
  it('a clean board reports no details key at all; a log line never carries evidence text', () => {
    const findings: unknown[] = [];
    normalizeLectureBoard([speech('a'), latex('y = 1'), speech('b')], {
      eligible: true,
      profile: 'g5.v16',
      onBoardFindings: (f) => findings.push(f),
    });
    expect(findings).toEqual([
      {
        codes: [],
        summary: [
          {
            code: 'WB_GROUP_FALLBACK',
            count: 1,
            rules: ['group.missing'],
            elementIds: ['wb_1'],
            outcome: 'corrected',
          },
        ],
      },
    ]);
    const grouped: unknown[] = [];
    normalizeLectureBoard([speech('a'), latex('y = 1', 40, { groupId: 'steps' }), speech('b')], {
      eligible: true,
      profile: 'g5.v16',
      onBoardFindings: (f) => grouped.push(f),
    });
    expect(grouped).toEqual([{ codes: [] }]);
    const { warnings } = guard([
      speech('S0'),
      latex('\\text{secret words}', 40),
      latex('x ≤ 3', 120),
      speech('S1'),
    ]);
    expect(warnings).toEqual(['[Lecture board] WB_GUARD_PROJECTION']);
  });
});

// Expandable whiteboard P2c (plan v1.4 §4.4.2): the group layout. Each case below keeps the
// input it had before P2a and states, by hand, what the four movements give: a label takes
// its own size, rows move down inside a group by one running offset (8 under the row before),
// a group moves down whole under a placed group it covers (8 under its bounds), and nothing
// else moves. There is no bottom, no clamp and no second column to continue in.
describe('D. layout: one size estimate; rows, labels and groups (the group layout of P2c)', () => {
  it('the shared estimate holds the layout screen’s numbers', () => {
    expect(TEXT_DEFAULT).toEqual({ width: 400, height: 100, fontSize: 18 });
    expect(LATEX_DEFAULT).toEqual({ width: 400, height: 80 });
    // min(height, lines × fontSize × 1.4 + 8), lines = ceil(chars × fontSize × 0.55 / width)
    expect(effectiveTextHeight('x'.repeat(10), 400, 100, 24)).toBeCloseTo(41.6);
    expect(effectiveTextHeight('x'.repeat(40), 400, 100, 24)).toBeCloseTo(75.2);
    expect(effectiveTextHeight('x'.repeat(70), 400, 100, 24)).toBe(100);
    expect(boardContentBox({ type: 'wb_draw_latex', x: 1, y: 2 })).toEqual({
      kind: 'latex',
      x: 1,
      y: 2,
      width: 400,
      height: 80,
    });
    expect(
      boardContentBox({ type: 'wb_draw_text', content: '<p>ab&amp;c</p>', x: 1, y: 2 }),
    ).toEqual({ kind: 'text', x: 1, y: 2, width: 400, height: 18 * 1.4 + 8 });
    expect(boardContentBox({ type: 'wb_draw_line', x: 1, y: 2 })).toBeNull();
  });

  // More than 60 characters at 24 px fill three lines, so the text is its whole 100 px box,
  // down to y 140: 20 px into the formula written at y 120. The text heads that formula
  // (signal 4), so the two are one group and the formula is the next row: 140 + 8 = 148,
  // down to 228. The last formula is another step's, a group of its own; written at y 200
  // it covers the first group, so it moves down whole, under its bounds: 228 + 8 = 236.
  // (P2a: 120 and 200, overlapping. Before P2a: 148 and 236 too.)
  it('a long text line: the formula it heads is the next row, and the next step’s group moves under both', () => {
    const long = 'نعوّض قيمة س في المعادلة ثم نجمع الحدود المتشابهة ونبسّط الناتج خطوة بعد خطوة';
    const input = [
      speech('S0'),
      text(long, 40, { fontSize: 24 }),
      latex('y = 3(1) + 8', 120),
      speech('S1'),
      latex('y = 11', 200),
      speech('S2'),
    ];
    expect([...long].length).toBeGreaterThan(60);
    const { out, codes, details, drawn } = guard(input);
    expect(codes).toEqual([]);
    expect(drawn('wb_draw_text')[0]).toMatchObject({ y: 40, height: 100, groupId: 'wbg_1' });
    expect(drawn('wb_draw_latex').map((f) => [f.y, f.groupId])).toEqual([
      [148, 'wbg_1'],
      [236, 'wbg_2'],
    ]);
    expect(details.map((d) => [d.mintedId, d.code, d.rule, d.outcome])).toEqual([
      ['wb_2', 'WB_LAYOUT_REFLOW', 'layout.flow-spacing', 'corrected'],
      ['wb_3', 'WB_LAYOUT_GROUP_MOVE', 'layout.group-down', 'corrected'],
    ]);
    expect(details[1]).toMatchObject({
      original: { x: 60, y: 200, width: 400, height: 80 },
      corrected: { x: 60, y: 236, width: 400, height: 80, groupId: 'wbg_2', dx: 0, dy: 36 },
    });
    expect(overlaps(out)).toEqual([]);
    expect(valid(out)).toEqual([]);
  });

  // Expandable whiteboard P2a. Was: y 520 and 600 were clamped to 462, on the 6th line, and
  // the re-flow continued both at the top of the right half, (540, 40) and (540, 128), with
  // two `layout.column-overflow` details.
  it('the 7th and 8th lines stay under the 6th, below the old bottom: the board has no bottom', () => {
    const input: Action[] = [speech('S0')];
    for (let k = 0; k < 8; k += 2) {
      input.push(latex(`y = ${k}`, 40 + k * 80), latex(`y = ${k + 1}`, 120 + k * 80));
      input.push(speech(`S${k}`));
    }
    const { out, codes, details, drawn } = guard(input);
    expect(codes).toEqual([]);
    expect(overlaps(out)).toEqual([]);
    expect(drawn('wb_draw_latex').map((f) => [f.x, f.y])).toEqual([
      [60, 40],
      [60, 120],
      [60, 200],
      [60, 280],
      [60, 360],
      [60, 440],
      [60, 520],
      [60, 600],
    ]);
    expect(details).toEqual([]);
    expect(valid(out)).toEqual([]);
  });

  // Formulas 80 high written 40 and 60 apart: each one reaches into the next. The two
  // `reference` lines are one group (same step, same lane): the second is the next row,
  // 20 + 80 + 8 = 108, down to 188. The `work` line is the next step's group and moves
  // under that group: 188 + 8 = 196. A region moves nothing: each line keeps its region and
  // its x. (P2a: 60 and 120, overlapping. Before P2a: the second line went to the `work`
  // region at (80, 110) and the third to y 198.)
  it('a second line in the reference band is the next row, and the work line moves under the two', () => {
    const input = [
      speech('S0'),
      latex('y = mx + b', 20, { region: 'reference' }),
      latex('m = \\frac{y_2 - y_1}{x_2 - x_1}', 60, { region: 'reference' }),
      speech('S1'),
      latex('y = 3x + 8', 120, { region: 'work' }),
      speech('S2'),
    ];
    const { out, codes, details, drawn } = guard(input);
    expect(codes).toEqual([]);
    expect(drawn('wb_draw_latex').map((f) => [f.region, f.x, f.y, f.groupId])).toEqual([
      ['reference', 60, 20, 'wbg_1'],
      ['reference', 60, 108, 'wbg_1'],
      ['work', 60, 196, 'wbg_2'],
    ]);
    expect(details.map((d) => [d.mintedId, d.code, d.rule])).toEqual([
      ['wb_2', 'WB_LAYOUT_REFLOW', 'layout.flow-spacing'],
      ['wb_3', 'WB_LAYOUT_GROUP_MOVE', 'layout.group-down'],
    ]);
    expect(overlaps(out)).toEqual([]);
  });

  // The formula ends at y 120 and the table was written at y 80, inside it. The two are one
  // group (same step, same lane) and the table is the next row: 120 + 8 = 128, down to 248.
  // The last formula is the next step's group; written at y 200 it covers the table, so it
  // moves under the first group: 248 + 8 = 256. (P2a: 80 and 200. Before P2a: 128 and 256.)
  it('a table written on the formula before it is the next row, and the next group moves under it', () => {
    const input = [
      speech('S0'),
      latex('y = 3x + 8', 40),
      op('wb_draw_table', {
        data: [
          ['x', 'y'],
          ['0', '8'],
          ['1', '11'],
        ],
        x: 60,
        y: 80,
        width: 300,
        height: 120,
      }),
      speech('S1'),
      latex('y = 11', 200),
      speech('S2'),
    ];
    const { out, codes, details, drawn } = guard(input);
    expect(codes).toEqual([]);
    expect(drawn('wb_draw_table')[0]).toMatchObject({
      x: 60,
      y: 128,
      width: 300,
      height: 120,
      groupId: 'wbg_1',
    });
    expect(drawn('wb_draw_latex').map((f) => [f.y, f.groupId])).toEqual([
      [40, 'wbg_1'],
      [256, 'wbg_2'],
    ]);
    expect(details.map((d) => [d.mintedId, d.code, d.rule])).toEqual([
      ['wb_2', 'WB_LAYOUT_REFLOW', 'layout.flow-spacing'],
      ['wb_3', 'WB_LAYOUT_GROUP_MOVE', 'layout.group-down'],
    ]);
    expect(overlaps(out)).toEqual([]);
  });

  // Three labels under an axis, written with no size: their 400 × 100 default boxes, 140
  // apart, share their one line of text pair by pair. Each is a label of the axis' group
  // (6 characters, within 40 of the line), so each takes its own box at the written x and y
  // (label fit, plan §4.4.2 step 3): 6 characters × 24 × 0.55 = 79.2, ⌈79.2⌉ + 20 = 100
  // wide; min(100, ⌈1.5 × 24⌉ + 20) = 56 high. No clamp: y stays 490 (before P2a: 486,
  // clamped; P2a: the default box, overlapping).
  it('short graph labels written without a size take their own box at the written x and y', () => {
    const input = [
      speech('S0'),
      op('wb_draw_line', { startX: 540, startY: 480, endX: 940, endY: 480 }),
      op('wb_draw_text', { content: '(0، 0)', x: 560, y: 490 }),
      op('wb_draw_text', { content: '(2، 0)', x: 700, y: 490 }),
      op('wb_draw_text', { content: '(4، 0)', x: 840, y: 490 }),
      speech('S1'),
    ];
    const { out, codes, details, drawn } = guard(input);
    expect(codes).toEqual([]);
    expect(drawn('wb_draw_text').map((f) => [f.x, f.y, f.width, f.height, f.fontSize])).toEqual([
      [560, 490, 100, 56, 24],
      [700, 490, 100, 56, 24],
      [840, 490, 100, 56, 24],
    ]);
    expect(details.map((d) => [d.mintedId, d.code, d.rule, d.outcome])).toEqual([
      ['wb_2', 'WB_LAYOUT_REFLOW', 'layout.label-fit', 'corrected'],
      ['wb_3', 'WB_LAYOUT_REFLOW', 'layout.label-fit', 'corrected'],
      ['wb_4', 'WB_LAYOUT_REFLOW', 'layout.label-fit', 'corrected'],
    ]);
    expect(details[0]).toMatchObject({
      original: { x: 560, y: 490, width: 400, height: 100 },
      corrected: { x: 560, y: 490, width: 100, height: 56, groupId: 'wbg_1' },
    });
    // The axis and its three labels are one group, and the axis did not move.
    expect(drawn('wb_draw_line')[0]).toMatchObject({
      startX: 540,
      startY: 480,
      endX: 940,
      endY: 480,
      groupId: 'wbg_1',
    });
    expect(drawn('wb_draw_text').map((f) => f.groupId)).toEqual(['wbg_1', 'wbg_1', 'wbg_1']);
    expect(overlaps(out)).toEqual([]);
  });

  // Expandable whiteboard P2a. Was: `y = 6`, written at y 520, was clamped to 462, onto the
  // 6th line, and reported `WB_LAYOUT_UNRESOLVED` / `layout.no-room` with the overlap
  // [wb_6, wb_9] left for the validation screen.
  it('a line written under a full column keeps its place: the board has no bottom (nothing is erased, owner 8 Dec 2026)', () => {
    const input: Action[] = [speech('S0')];
    for (let k = 0; k < 6; k += 2) {
      input.push(latex(`y = ${k}`, 40 + k * 80), latex(`y = ${k + 1}`, 120 + k * 80));
      input.push(speech(`S${k}`));
    }
    input.push(
      op('wb_draw_line', { startX: 560, startY: 480, endX: 940, endY: 480 }),
      op('wb_draw_line', { startX: 600, startY: 520, endX: 600, endY: 30 }),
      latex('y = 6', 520),
      speech('S6'),
    );
    const { out, codes, details, board, drawn } = guard(input);
    expect(codes).toEqual([]);
    // No finished line is erased and no `wb_delete` is minted.
    expect(drawn('wb_delete')).toEqual([]);
    expect(drawn('wb_draw_latex').map((f) => f.latex)).toEqual([
      'y = 0',
      'y = 1',
      'y = 2',
      'y = 3',
      'y = 4',
      'y = 5',
      'y = 6',
    ]);
    // The 6th line ends at y 520, where this one starts.
    expect(drawn('wb_draw_latex').at(-1)).toMatchObject({ latex: 'y = 6', x: 60, y: 520 });
    expect(details).toEqual([]);
    expect(overlaps(out)).toEqual([]);
    expect(
      board.filter((a) => !['wb_open', 'wb_clear', 'wb_close'].includes(a.type as string)),
    ).toHaveLength(9);
    expect(valid(out)).toEqual([]);
  });

  // Expandable whiteboard P2a. Was: `a = 6`, written at y 520, was clamped to 462 and
  // reported `WB_LAYOUT_UNRESOLVED` / `layout.no-room`, with one overlap left.
  it('a line written under a full column joined by connectors keeps its place too', () => {
    // The left half is full, a graph fills the right half, every line is joined by a
    // connector (never erased) and the last step already holds four operations.
    const full = [
      speech('S0'),
      latex('a = 0', 40, { elementId: 'e0' }),
      latex('a = 1', 120, { elementId: 'e1' }),
      latex('a = 2', 200, { elementId: 'e2' }),
      latex('a = 3', 280, { elementId: 'e3' }),
      speech('S1'),
      latex('a = 4', 360, { elementId: 'e4' }),
      latex('a = 5', 440, { elementId: 'e5' }),
      op('wb_draw_line', { startX: 560, startY: 480, endX: 940, endY: 480 }),
      op('wb_draw_line', { startX: 600, startY: 520, endX: 600, endY: 30 }),
      speech('S2'),
      op('wb_draw_line', { from: 'e0', to: 'e1' }),
      op('wb_draw_line', { from: 'e2', to: 'e3' }),
      op('wb_draw_line', { from: 'e4', to: 'e5' }),
      latex('a = 6', 520),
      speech('S3'),
    ];
    const { out, codes, details, drawn } = guard(full);
    expect(codes).toEqual([]);
    expect(drawn('wb_draw_latex')).toHaveLength(7);
    expect(drawn('wb_delete')).toEqual([]);
    expect(drawn('wb_draw_latex').at(-1)).toMatchObject({ latex: 'a = 6', x: 60, y: 520 });
    expect(details).toEqual([]);
    expect(overlaps(out)).toEqual([]);
    expect(valid(out)).toEqual([]);
  });

  // A coordinate pair written as a formula, with no size, beside a point of a graph: a label.
  // A formula is drawn in the middle of its box, so the label always takes its own box at the
  // written x and y (label fit): `(2,9)` is 5 characters, max(48, 14 × 5 + 8) = 78 wide and
  // 36 high. (P2a: the 400 × 80 default box, reaching x 1112.)
  it('a coordinate label written as a formula takes its own box at the written position', () => {
    const input = [
      speech('S0'),
      latex('y = 3x + 8', 40),
      speech('S1'),
      op('wb_draw_line', { startX: 560, startY: 480, endX: 940, endY: 480 }),
      op('wb_draw_shape', { shape: 'circle', x: 695, y: 295, width: 10, height: 10 }),
      op('wb_draw_latex', { latex: '(2, 9)', x: 712, y: 280 }),
      speech('S2'),
      // A coordinate pair with no graph beside it is a line of the derivation.
      latex('(200,90)', 200),
      speech('S3'),
    ];
    const { out, codes, details, drawn } = guard(input);
    expect(codes).toEqual([]);
    expect(overlaps(out)).toEqual([]);
    expect(drawn('wb_draw_latex').map((f) => [f.latex, f.x, f.y, f.width, f.height])).toEqual([
      ['y = 3x + 8', 60, 40, 400, 80],
      ['(2, 9)', 712, 280, 78, 36],
      // No line and no marker is in its group: a line of the board, not a label.
      ['(200,90)', 60, 200, 400, 80],
    ]);
    expect(details.map((d) => [d.mintedId, d.code, d.rule, d.outcome])).toEqual([
      ['wb_4', 'WB_LAYOUT_REFLOW', 'layout.label-fit', 'corrected'],
    ]);
    expect(details[0]).toMatchObject({
      original: { x: 712, y: 280, width: 400, height: 80 },
      corrected: { x: 712, y: 280, width: 78, height: 36, groupId: 'wbg_2' },
    });
    // A size the writer gave is kept.
    const sized = guard([
      speech('S0'),
      op('wb_draw_shape', { shape: 'circle', x: 695, y: 295, width: 10, height: 10 }),
      op('wb_draw_latex', { latex: '(2, 9)', x: 712, y: 280, width: 120, height: 48 }),
      speech('S1'),
    ]);
    expect(sized.details).toEqual([]);
    expect(sized.drawn('wb_draw_latex')[0]).toMatchObject({
      x: 712,
      y: 280,
      width: 120,
      height: 48,
    });
  });

  // A dot and its label, written on a formula of an earlier step (x 560–860, y 250–350). The
  // dot and the label are one group (a label of the dot), and the whole group moves; the
  // dot and the label keep the vector between them.
  // - The label has no width, so its box is the 400-wide default, x 712–1112. Inside its own
  //   group that box covers nothing, so no label fit applies (the fit of a text is for a
  //   box in a material pair). The group's bounds reach x 1112, past 980, and the group is
  //   417 wide: it is translated whole by 980 − 1112 = −132 (step 5a).
  // - There it covers the formula, so it moves down whole, under it: the group's top, 290,
  //   goes to 350 + 8 = 358, by 68 (step 5b). One vector, (−132, 68), on both drawings.
  // (P2a: kept on the formula, overlapping. Before P2a: the label was fitted and reported
  // `layout.no-room`.)
  it('a dot and its label written on a formula move as one group: into the width, then under the formula', () => {
    const input = [
      speech('S0'),
      op('wb_draw_latex', { latex: 'y = 2x', x: 560, y: 250, width: 300, height: 100 }),
      speech('S1'),
      op('wb_draw_shape', { shape: 'circle', x: 695, y: 295, width: 10, height: 10 }),
      op('wb_draw_text', { content: 'النقطة أ', x: 712, y: 290, fontSize: 20 }),
      speech('S2'),
    ];
    const { out, codes, details, drawn } = guard(input);
    expect(codes).toEqual([]);
    expect(drawn('wb_draw_latex')[0]).toMatchObject({ x: 560, y: 250, groupId: 'wbg_1' });
    expect(drawn('wb_draw_shape')[0]).toMatchObject({
      x: 695 - 132,
      y: 295 + 68,
      width: 10,
      height: 10,
      groupId: 'wbg_2',
    });
    expect(drawn('wb_draw_text')[0]).toMatchObject({
      x: 712 - 132,
      y: 290 + 68,
      width: 400,
      height: 100,
      groupId: 'wbg_2',
    });
    // The two parts of the one vector, each under its own rule, on the group's first drawing.
    expect(details.map((d) => [d.mintedId, d.code, d.rule, d.outcome])).toEqual([
      ['wb_2', 'WB_LAYOUT_GROUP_MOVE', 'layout.group-fit', 'corrected'],
      ['wb_2', 'WB_LAYOUT_GROUP_MOVE', 'layout.group-down', 'corrected'],
    ]);
    expect(details.map((d) => [d.corrected!.dx, d.corrected!.dy])).toEqual([
      [-132, 0],
      [0, 68],
    ]);
    expect(details[1]).toMatchObject({
      original: { x: 695, y: 295, width: 10, height: 10 },
      corrected: { x: 563, y: 363, width: 10, height: 10, groupId: 'wbg_2' },
    });
    expect(overlaps(out)).toEqual([]);
  });

  // Expandable whiteboard P2a. Was: the formula's y 520 was clamped to 462, and the re-flow
  // continued the heading and the formula in the right half, at (540, 40) and (540, 84),
  // with two `layout.column-overflow` details.
  it('a heading and the formula it introduces keep their written places under a full column', () => {
    const input: Action[] = [speech('S0')];
    for (let k = 0; k < 5; k++) input.push(latex(`y = ${k}`, 40 + k * 80), speech(`S${k}`));
    input.push(text('التحقق من الحل', 440, { fontSize: 20 }), latex('3(2) + 8 = 14', 520));
    input.push(speech('S5'));
    const { out, codes, details, drawn } = guard(input);
    expect(codes).toEqual([]);
    // The fifth line ends at y 440, where the heading starts; the heading's one line is
    // 20 × 1.4 + 8 = 36 high, and its formula starts at y 520.
    expect(overlaps(out)).toEqual([]);
    expect(drawn('wb_draw_text')[0]).toMatchObject({ x: 60, y: 440 });
    expect(drawn('wb_draw_latex').at(-1)).toMatchObject({ latex: '3(2) + 8 = 14', x: 60, y: 520 });
    expect(details).toEqual([]);
    expect(valid(out)).toEqual([]);
  });

  // The second formula was written at y 100, 20 into the first (y 40–120). The three lines of
  // the first step are one group, in three rows with one running offset: the second row goes
  // to 120 + 8 = 128 (offset 28) and the text row follows with the same offset, 200 + 28 =
  // 228. The axis and the point of the second step are another group and do not move. The
  // default profile is unchanged: it puts the second formula at 120 and leaves the text.
  it('rows that share a place are spaced with one running offset; the default profile keeps its own spacing', () => {
    const input = [
      speech('S0'),
      latex('y = 3x + 8', 40),
      latex('y = 3(0) + 8', 100),
      text('نقطة المقطع: (0، 8)', 200, { fontSize: 24 }),
      speech('S1'),
      op('wb_draw_line', { startX: 560, startY: 480, endX: 940, endY: 480, points: ['', 'arrow'] }),
      op('wb_draw_shape', { shape: 'circle', x: 595, y: 395, width: 10, height: 10 }),
      speech('S2'),
    ];
    const strip = (actions: readonly Action[]) =>
      actions.map(({ id: _id, ...rest }) => rest as Fields);
    const { out, codes, details } = guard(input);
    expect(codes).toEqual([]);
    expect(details.map((d) => [d.mintedId, d.code, d.rule, d.original.y, d.corrected!.y])).toEqual([
      ['wb_2', 'WB_LAYOUT_REFLOW', 'layout.flow-spacing', 100, 128],
      ['wb_3', 'WB_LAYOUT_REFLOW', 'layout.flow-spacing', 200, 228],
    ]);
    const byDefault = strip(normalizeLectureBoard(input, { eligible: true }));
    expect(byDefault.find((a) => a.latex === 'y = 3(0) + 8')).toMatchObject({ y: 120 });
    // Apart from those two y values and the group id of each drawing the two profiles build
    // the same Actions.
    const groupOf = (a: Fields): string | null =>
      a.type === 'wb_draw_latex' || a.type === 'wb_draw_text'
        ? 'wbg_1'
        : a.type === 'wb_draw_line' || a.type === 'wb_draw_shape'
          ? 'wbg_2'
          : null;
    expect(strip(out)).toEqual(
      byDefault.map((a) => ({
        ...a,
        ...(a.latex === 'y = 3(0) + 8' ? { y: 128 } : {}),
        ...(a.type === 'wb_draw_text' ? { y: 228 } : {}),
        ...(groupOf(a) ? { groupId: groupOf(a) } : {}),
      })),
    );
  });
});

describe('g5.v16 guard: an unexpected error never fails the lesson', () => {
  it('removes the board, keeps every other action, and reports it', () => {
    const broken = latex('y = 2x', 40);
    Object.defineProperty(broken, 'latex', {
      enumerable: true,
      get() {
        throw new Error('unexpected');
      },
    });
    const input = [speech('S0'), broken, speech('S1'), cue()];
    const { out, codes, details } = guard(input);
    expect(out).toEqual(input.filter((a) => !a.type.startsWith('wb_')));
    expect(codes).toEqual(['WB_GUARD_INTERNAL']);
    expect(details).toEqual([
      expect.objectContaining({
        code: 'WB_GUARD_INTERNAL',
        rule: 'guard.internal-error',
        outcome: 'board-removed',
        actionIndex: 1,
        actionType: 'wb_draw_latex',
      }),
    ]);
  });
});

describe('g5.v16 guard: a whole board is never removed silently (owner, 8 Dec 2026)', () => {
  const removedOf = (input: Action[], eligible = true) => {
    let removed: Fields[] | undefined;
    const out = normalizeLectureBoard(input, {
      eligible,
      profile: 'g5.v16',
      onBoardFindings: (findings) => (removed = findings.removedBoard),
    });
    return { out, removed };
  };

  it('a board the player cannot draw: the removed Actions are reported as they were written', () => {
    const input = [speech('S0'), latex('\\text{no}', 40), speech('S1')];
    const { out, removed } = removedOf(input);
    expect(out.some((a) => a.type.startsWith('wb_'))).toBe(false);
    expect(removed).toEqual([
      expect.objectContaining({ type: 'wb_draw_latex', latex: '\\text{no}', x: 60, y: 40 }),
    ]);
    expect(JSON.parse(JSON.stringify(removed))).toEqual(removed);
  });

  it('a structural whole-board removal keeps the academic content of every line', () => {
    const input = [speech('S0'), latex('y = 2x + 1', 40), latex('y = 7', 100), speech('S1')];
    const { out, removed } = removedOf(input, false);
    expect(out.some((a) => a.type.startsWith('wb_'))).toBe(false);
    expect(removed?.map((a) => a.latex)).toEqual(['y = 2x + 1', 'y = 7']);
  });

  it('an unexpected guard error still reports the board it removed', () => {
    const broken = latex('y = 2x', 40);
    Object.defineProperty(broken, 'latex', {
      enumerable: true,
      get() {
        throw new Error('unexpected');
      },
    });
    const { out, removed } = removedOf([speech('S0'), broken, latex('y = 4', 100), speech('S1')]);
    expect(out.some((a) => a.type.startsWith('wb_'))).toBe(false);
    expect(removed).toEqual([
      { type: 'wb_draw_latex' },
      expect.objectContaining({ type: 'wb_draw_latex', latex: 'y = 4' }),
    ]);
  });

  it('a board that is kept reports no removed board', () => {
    const { out, removed } = removedOf([speech('S0'), latex('y = 2x + 1', 40), speech('S1')]);
    expect(out.some((a) => a.type === 'wb_draw_latex')).toBe(true);
    expect(removed).toBeUndefined();
  });
});
