/**
 * GTP DG5-WP3 T3 (+ DG4 prep §1.2.6 E-8): the shared deterministic evaluator against the
 * language-neutral vector file `tests/fixtures/math-evaluator-vectors.v1.json`, which is
 * byte-identical in zakrly-backend (`tests/fixtures/`). The `answers` group is the
 * near-miss suite (tolerance, precision, units, sign, decimal slips, Arabic-Indic digits,
 * blank and invalid input, true/false words).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  booleanFromWord,
  checkChain,
  compareAnswer,
  compareEquations,
  compareExpressions,
  evaluate,
  normalizeDigits,
  parseMath,
  parseSingleNumber,
  type AnswerKey,
  type Syntax,
} from '@/lib/math-evaluator';

interface Vector {
  id: string;
  fn: 'compareEquations' | 'compareExpressions' | 'checkChain' | 'parseMath';
  a?: string;
  b?: string;
  line?: string;
  input?: string;
  syntax?: Syntax;
  verdict?: string;
  code?: string;
  ok?: boolean;
  kind?: string;
  variables?: string[];
}

interface AnswerVector {
  id: string;
  key: AnswerKey;
  response: string;
  outcome: string;
  code: string;
}

const REPO_ROOT = resolve(__dirname, '..', '..');
const VECTORS_PATH = join(REPO_ROOT, 'tests', 'fixtures', 'math-evaluator-vectors.v1.json');
const VECTORS = JSON.parse(readFileSync(VECTORS_PATH, 'utf8')) as {
  contract: string;
  dg4: Vector[];
  evaluator: Vector[];
  answers: AnswerVector[];
  normalize: { id: string; input: string; digits: string; number: number | null }[];
  booleans: { id: string; input: string; value: boolean | null }[];
};
/** The backend mirror, when the sibling checkout is present (slot 1); absent in worktrees. */
const BACKEND_MIRROR = join(
  REPO_ROOT,
  '..',
  'zakrly-backend',
  'tests',
  'fixtures',
  'math-evaluator-vectors.v1.json',
);

function run(vector: Vector): Record<string, unknown> {
  const options = vector.syntax ? { syntax: vector.syntax } : undefined;
  switch (vector.fn) {
    case 'compareEquations':
      return { ...compareEquations(vector.a!, vector.b!, options) };
    case 'compareExpressions':
      return { ...compareExpressions(vector.a!, vector.b!, options) };
    case 'checkChain':
      return { ...checkChain(vector.line!, options) };
    case 'parseMath': {
      const parsed = parseMath(vector.input!, vector.syntax ?? 'board_tex');
      return parsed.ok
        ? { ok: true, kind: parsed.kind, variables: [...parsed.variables] }
        : { ok: false, code: parsed.code };
    }
  }
}

describe('math evaluator vector file', () => {
  it('is the shared contract with every group present', () => {
    expect(VECTORS.contract).toBe('kafuo.math-evaluator-vectors.v1');
    expect(VECTORS.dg4).toHaveLength(17);
    expect(VECTORS.evaluator.length).toBeGreaterThanOrEqual(40);
    expect(VECTORS.answers.length).toBeGreaterThanOrEqual(60);
    expect(VECTORS.normalize.length).toBeGreaterThanOrEqual(15);
    expect(VECTORS.booleans.length).toBeGreaterThanOrEqual(20);
  });

  it.skipIf(!existsSync(BACKEND_MIRROR))('is byte-identical to the backend mirror', () => {
    expect(readFileSync(BACKEND_MIRROR)).toEqual(readFileSync(VECTORS_PATH));
  });
});

describe.each([
  ['dg4', VECTORS.dg4],
  ['evaluator', VECTORS.evaluator],
])('%s vectors', (_group, vectors) => {
  it.each(vectors.map((vector) => [vector.id, vector] as const))('%s', (_id, vector) => {
    const actual = run(vector);
    if (vector.fn === 'parseMath') {
      const expected: Record<string, unknown> = { ok: vector.ok };
      if (vector.ok) {
        expected.kind = vector.kind;
        expected.variables = vector.variables;
      } else expected.code = vector.code;
      expect(actual).toEqual(expected);
      return;
    }
    expect(actual.verdict).toBe(vector.verdict);
    if (vector.code !== undefined) expect(actual.code).toBe(vector.code);
    else expect(actual.code).toBeUndefined();
  });
});

describe('answers (near-miss suite)', () => {
  it.each(VECTORS.answers.map((vector) => [vector.id, vector] as const))('%s', (_id, vector) => {
    const verdict = compareAnswer(vector.response, vector.key);
    expect({ outcome: verdict.outcome, code: verdict.code }).toEqual({
      outcome: vector.outcome,
      code: vector.code,
    });
  });

  it('never marks an unverifiable comparison correct', () => {
    for (const vector of VECTORS.answers) {
      const verdict = compareAnswer(vector.response, vector.key);
      if (verdict.outcome === 'correct') {
        expect(['MATCH', 'WITHIN_TOLERANCE', 'EQUIVALENT']).toContain(verdict.code);
      }
    }
  });
});

describe('normalize mirror (backend normalize_digits + parse_number)', () => {
  it.each(VECTORS.normalize.map((vector) => [vector.id, vector] as const))('%s', (_id, vector) => {
    expect(normalizeDigits(vector.input)).toBe(vector.digits);
    expect(parseSingleNumber(vector.input)).toBe(vector.number);
  });
});

describe('booleans mirror (backend bool_from_word)', () => {
  it.each(VECTORS.booleans.map((vector) => [vector.id, vector] as const))('%s', (_id, vector) => {
    expect(booleanFromWord(vector.input)).toBe(vector.value);
  });
});

describe('evaluator binding rules (E-1, E-3)', () => {
  it('refuses more than 400 tokens with TOO_LONG and never throws', () => {
    const long = Array.from({ length: 201 }, () => '1').join('+');
    expect(parseMath(long, 'plain')).toEqual({ ok: false, code: 'TOO_LONG' });
    for (const input of ['\\frac{', '}}', '((((', '^^', '\\sqrt', '=', 'x =', '\u0000', '٫٫']) {
      expect(() => parseMath(input, 'board_tex')).not.toThrow();
      expect(() => parseMath(input, 'plain')).not.toThrow();
      expect(() => compareEquations(input, input)).not.toThrow();
      expect(() => checkChain(input)).not.toThrow();
    }
  });

  it('gives a numeric witness for a not_equivalent verdict', () => {
    const result = compareExpressions('2x + 1', '2x + 2');
    expect(result.verdict).toBe('not_equivalent');
    expect(result.witness).toEqual({ at: { x: -3 }, left: -5, right: -4 });
  });

  it('evaluates exactly over rationals and tracks units', () => {
    const parsed = parseMath('\\frac{1}{3} + \\frac{1}{6}', 'board_tex');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(evaluate(parsed.ast, {})).toEqual({ ok: true, value: 0.5, exact: true, units: {} });
    const speed = parseMath('\\frac{100\\mathrm{m}}{20\\mathrm{s}}', 'board_tex');
    if (!speed.ok) throw new Error('parse');
    expect(evaluate(speed.ast, {})).toEqual({
      ok: true,
      value: 5,
      exact: true,
      units: { m: 1, s: -1 },
    });
    const root = parseMath('\\sqrt{x}', 'board_tex');
    if (!root.ok) throw new Error('parse');
    expect(evaluate(root.ast, { x: -4 })).toEqual({ ok: false, code: 'UNDEFINED' });
    expect(evaluate(root.ast, {})).toEqual({ ok: false, code: 'UNBOUND' });
  });
});
