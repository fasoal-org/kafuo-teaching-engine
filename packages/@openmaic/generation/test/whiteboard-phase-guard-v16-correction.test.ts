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

  // Expandable whiteboard P2a (plan v1.4 §4.4.2): a missing position takes its default, the
  // region's top-left corner, and nothing is spaced afterwards. Was: the second `work` line
  // was spaced to y 190 and no overlap was left. The group layout gives the two lines their
  // rows again (P2c).
  it('a region without coordinates takes the region’s top-left corner, and nothing is spaced', () => {
    const input = [
      speech('S0'),
      op('wb_draw_latex', { latex: 'y = mx + b', region: 'reference' }),
      op('wb_draw_latex', { latex: 'y = 3x + 8', region: 'work' }),
      op('wb_draw_latex', { latex: 'y = 11', region: 'work' }),
      speech('S1'),
    ];
    const { out, codes, details, drawn } = guard(input);
    expect(codes).toEqual([]);
    expect(drawn('wb_draw_latex').map((f) => [f.region, f.x, f.y])).toEqual([
      ['reference', 20, 20],
      ['work', 40, 110],
      ['work', 40, 110],
    ]);
    expect(details.map((d) => [d.rule, d.outcome])).toEqual([
      ['box.coordinates', 'corrected'],
      ['box.coordinates', 'corrected'],
      ['box.coordinates', 'corrected'],
    ]);
    expect(details[0]!.reason).toContain('box.region-default');
    expect(overlaps(out)).toEqual([['wb_2', 'wb_3']]);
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

  it('a clean board reports no details key at all; a log line never carries evidence text', () => {
    const findings: unknown[] = [];
    normalizeLectureBoard([speech('a'), latex('y = 1'), speech('b')], {
      eligible: true,
      profile: 'g5.v16',
      onBoardFindings: (f) => findings.push(f),
    });
    expect(findings).toEqual([{ codes: [] }]);
    const { warnings } = guard([
      speech('S0'),
      latex('\\text{secret words}', 40),
      latex('x ≤ 3', 120),
      speech('S1'),
    ]);
    expect(warnings).toEqual(['[Lecture board] WB_GUARD_PROJECTION']);
  });
});

// Expandable whiteboard P2a: the re-flow is disconnected and the guard lays nothing out until
// the group layout of P2c. Each case below keeps its input; where it expected a move, a clamp
// or a layout finding, it now expects the written geometry and no finding, and it states the
// overlap the writer's own positions hold (P2c separates them again).
describe('D. layout: one size estimate; the written geometry is kept (no layout until P2c)', () => {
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

  // Expandable whiteboard P2a. Was: the two formulas were re-flowed down to y 148 and 236
  // (two `layout.stack-overlap` details) and no overlap was left.
  it('a long text line and the formulas under it keep their written places', () => {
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
    expect(drawn('wb_draw_text')[0]).toMatchObject({ y: 40, height: 100 });
    expect(drawn('wb_draw_latex').map((f) => f.y)).toEqual([120, 200]);
    expect(details).toEqual([]);
    // More than 60 characters at 24 px fill three lines, so the text is its whole 100 px
    // box, down to y 140: 20 px into the formula written at y 120.
    expect(overlaps(out)).toEqual([['wb_1', 'wb_2']]);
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

  // Expandable whiteboard P2a. Was: the second `reference` line was clamped into the band,
  // onto the first, and the re-flow moved it to the `work` region at (80, 110) and the third
  // line down to y 198 (`layout.column-overflow`, `layout.stack-overlap`).
  it('a second line in the reference band keeps its region and its written place', () => {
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
    expect(drawn('wb_draw_latex').map((f) => [f.region, f.x, f.y])).toEqual([
      ['reference', 60, 20],
      ['reference', 60, 60],
      ['work', 60, 120],
    ]);
    expect(details).toEqual([]);
    // Formulas 80 high written 40 and 60 apart: each one reaches into the next.
    expect(overlaps(out)).toEqual([
      ['wb_1', 'wb_2'],
      ['wb_2', 'wb_3'],
    ]);
  });

  // Expandable whiteboard P2a. Was: the table was re-flowed from y 80 to 128, under the
  // formula, and the last formula from y 200 to 256.
  it('a table keeps its written place', () => {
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
    expect(drawn('wb_draw_table')[0]).toMatchObject({ x: 60, y: 80, width: 300, height: 120 });
    expect(drawn('wb_draw_latex')[1]).toMatchObject({ y: 200 });
    expect(details).toEqual([]);
    // The formula ends at y 120 and the table starts at y 80; the table ends at y 200,
    // where the last formula starts.
    expect(overlaps(out)).toEqual([['wb_1', 'wb_2']]);
  });

  // Expandable whiteboard P2a. Was: each 400 × 100 default box was clamped to x ≤ 580 and
  // y ≤ 442, then the re-flow gave each label a box of its own size, (x, 486, 100, 56), with
  // three `layout.label-fit` details. Label fit returns with the group layout (P2c).
  it('short graph labels written without a size keep their written x and y and the default box', () => {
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
      [560, 490, 400, 100, 24],
      [700, 490, 400, 100, 24],
      [840, 490, 400, 100, 24],
    ]);
    expect(details).toEqual([]);
    // Three 400-wide boxes written 140 apart share their one line of text, pair by pair.
    expect(overlaps(out)).toEqual([
      ['wb_2', 'wb_3'],
      ['wb_2', 'wb_4'],
      ['wb_3', 'wb_4'],
    ]);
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

  // Expandable whiteboard P2a. Was: the label's 400 × 80 default box was clamped to x 580,
  // then the re-flow gave it its own box, (712, 280, 78, 36), with one `layout.label-fit`
  // detail. Label fit returns with the group layout (P2c).
  it('a coordinate label written as a formula keeps its written position and the default box', () => {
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
      // The written x, with no clamp: the default box reaches x 1112.
      ['(2, 9)', 712, 280, 400, 80],
      ['(200,90)', 60, 200, 400, 80],
    ]);
    expect(details).toEqual([]);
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

  // Expandable whiteboard P2a. Was: the label's default box was clamped to x 580, the
  // re-flow gave it its own box, (712, 290, 108, 50), and reported it
  // `WB_LAYOUT_UNRESOLVED` / `layout.no-room` because no free place was within 40 px.
  it('a label beside a dot keeps its written position and the default box', () => {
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
    expect(drawn('wb_draw_text')[0]).toMatchObject({ x: 712, y: 290, width: 400, height: 100 });
    expect(details).toEqual([]);
    // The label was written on the formula's box (x 560–860, y 250–350).
    expect(overlaps(out)).toEqual([['wb_1', 'wb_3']]);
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

  // Expandable whiteboard P2a. Was: the g5.v16 output equalled the default profile's, which
  // spaces the second formula from y 100 to 120. The default profile is unchanged; the
  // g5.v16 guard keeps the written 100.
  it('a clean board keeps what the writer wrote, with no detail; the default profile still spaces the second formula', () => {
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
    expect(details).toEqual([]);
    const byDefault = strip(normalizeLectureBoard(input, { eligible: true }));
    expect(byDefault.find((a) => a.latex === 'y = 3(0) + 8')).toMatchObject({ y: 120 });
    // Apart from that one y the two profiles build the same Actions.
    expect(strip(out)).toEqual(
      byDefault.map((a) => (a.latex === 'y = 3(0) + 8' ? { ...a, y: 100 } : a)),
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
