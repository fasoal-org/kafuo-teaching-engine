/**
 * Evaluation and comparison of the shared deterministic evaluator (GTP DG5-WP3; DG4 prep
 * §1.2.6 E-3…E-7): `evaluate`, `compareExpressions`, `compareEquations`, `checkChain`.
 *
 * Sample points are fixed and ordered (E-3): variables sorted by code point, at most 6;
 * tuple j gives variable i the value `T16[(j + 5·i) mod 16]`; a tuple where either side is
 * undefined is skipped; fewer than 5 valid tuples → `TOO_FEW_POINTS`. Never throws.
 */
import { sameUnits, type Units } from '@/lib/server/teaching-package/agent-review-arithmetic';

import {
  add,
  div,
  equal,
  float,
  fromDecimal,
  integerOf,
  isZero,
  mul,
  negate,
  ONE,
  pow,
  rational,
  sqrt,
  sub,
  toNumber,
  type Num,
} from './numbers';
import {
  byCodePoint,
  parseMath,
  type MathNode,
  type ParseResult,
  type RelOp,
  type Syntax,
} from './parse';

export type Verdict = 'equivalent' | 'not_equivalent' | 'unverifiable';

export type ComparisonCode =
  | 'SAME'
  | 'CONSTANT_MULTIPLE'
  | 'SAME_ROOT'
  | 'DIFFERENT_VALUE'
  | 'DIFFERENT_ROOT'
  | 'WRONG_SOLUTION'
  | 'SOLUTION_SUBSET'
  | 'NONLINEAR_STEP'
  | 'RELATION'
  | 'TOO_FEW_POINTS'
  | 'TOO_MANY_VARIABLES'
  | 'VARIABLES_DIFFER'
  | 'PARSE';

export interface Comparison {
  verdict: Verdict;
  code: ComparisonCode;
  /** One sample where the sides differ, for a not_equivalent verdict (numbers only). */
  witness?: { at: Readonly<Record<string, number>>; left: number; right: number };
}

export interface ChainResult {
  verdict: 'pass' | 'fail' | 'unverifiable';
  code?: 'VALUE' | 'UNITS' | 'APPROX' | 'FREE_VARIABLE' | 'PARSE';
  members: ReadonlyArray<{ text: string; value?: number; units?: Units }>;
}

/** E-3 rule 2: the value table. */
export const T16: readonly string[] = [
  '-3',
  '-1.5',
  '-0.5',
  '0.25',
  '1',
  '2',
  '3.5',
  '7',
  '-2',
  '-0.75',
  '0.5',
  '1.5',
  '2.5',
  '4',
  '5',
  '-5',
];
const T16_VALUES: readonly Num[] = T16.map((text) => signedDecimal(text)!);
/** E-3 rule 1. */
export const MAX_VARIABLES = 6;
/** E-3 rule 4. */
export const MIN_VALID_TUPLES = 5;

function signedDecimal(text: string): Num | null {
  const negative = text.startsWith('-');
  const value = fromDecimal(negative ? text.slice(1) : text);
  return value && negative ? negate(value) : value;
}

type Quantity = { v: Num; u: Units };
type EvalError = 'UNBOUND' | 'UNDEFINED' | 'UNITS' | 'SYNTAX';
type Evaluated = Quantity | EvalError;
type Env = ReadonlyMap<string, Num>;

const NO_UNITS: Units = {};

function combineUnits(a: Units, b: Units, sign: 1 | -1): Units {
  const out: Record<string, number> = { ...a };
  for (const [unit, power] of Object.entries(b)) {
    const next = (out[unit] ?? 0) + sign * power;
    if (next === 0) delete out[unit];
    else out[unit] = next;
  }
  return out;
}

function scaleUnits(a: Units, by: number): Units {
  const out: Record<string, number> = {};
  for (const [unit, power] of Object.entries(a)) if (power * by !== 0) out[unit] = power * by;
  return out;
}

const hasUnits = (units: Units): boolean => Object.keys(units).length > 0;

function evalNode(node: MathNode, env: Env): Evaluated {
  const lift = (value: Num | null, units: Units): Evaluated =>
    value === null ? 'UNDEFINED' : { v: value, u: units };
  switch (node.t) {
    case 'num':
      return { v: node.value, u: NO_UNITS };
    case 'var': {
      const value = env.get(node.name);
      return value === undefined ? 'UNBOUND' : { v: value, u: NO_UNITS };
    }
    case 'pi':
      return lift(float(Math.PI), NO_UNITS);
    case 'unit':
      return { v: ONE, u: node.units };
    case 'neg': {
      const a = evalNode(node.a, env);
      return typeof a === 'string' ? a : { v: negate(a.v), u: a.u };
    }
    case 'pct': {
      const a = evalNode(node.a, env);
      return typeof a === 'string' ? a : lift(div(a.v, rational(BigInt(100))!), a.u);
    }
    case 'sqrt': {
      const a = evalNode(node.a, env);
      if (typeof a === 'string') return a;
      if (Object.values(a.u).some((power) => power % 2 !== 0)) return 'UNITS';
      return lift(sqrt(a.v), scaleUnits(a.u, 0.5));
    }
    case 'bin': {
      const a = evalNode(node.a, env);
      if (typeof a === 'string') return a;
      const b = evalNode(node.b, env);
      if (typeof b === 'string') return b;
      switch (node.op) {
        case '+':
        case '-':
          if (!sameUnits(a.u, b.u)) return 'UNITS';
          return lift(node.op === '+' ? add(a.v, b.v) : sub(a.v, b.v), a.u);
        case '*':
          return lift(mul(a.v, b.v), combineUnits(a.u, b.u, 1));
        case '/':
          return lift(div(a.v, b.v), combineUnits(a.u, b.u, -1));
        case '^': {
          if (hasUnits(b.u)) return 'UNITS';
          const whole = integerOf(b.v);
          if (hasUnits(a.u) && whole === null) return 'UNITS';
          return lift(pow(a.v, b.v), whole === null ? a.u : scaleUnits(a.u, Number(whole)));
        }
      }
      return 'SYNTAX';
    }
    default:
      return 'SYNTAX';
  }
}

/** A binding number as an exact rational when it is a plain decimal, else a float. */
function bindingNum(value: number): Num | null {
  if (!Number.isFinite(value)) return null;
  const text = String(value);
  return /^-?\d+(?:\.\d+)?$/.test(text) ? signedDecimal(text) : float(value);
}

/** Evaluate with bindings; exact rationals where every input is rational. */
export function evaluate(
  ast: MathNode,
  bindings: Readonly<Record<string, number>>,
): { ok: true; value: number; exact: boolean; units: Units } | { ok: false; code: string } {
  const env = new Map<string, Num>();
  for (const [name, value] of Object.entries(bindings)) {
    const num = bindingNum(value);
    if (num === null) return { ok: false, code: 'UNDEFINED' };
    env.set(name, num);
  }
  const result = evalNode(ast, env);
  if (typeof result === 'string') return { ok: false, code: result };
  return { ok: true, value: toNumber(result.v), exact: result.v.exact, units: { ...result.u } };
}

/**
 * GTP remediation round-3 fix 7: the exact rational value (lowest terms, positive
 * denominator) of a closed, unitless expression; `null` when it is not exact (π, an
 * irrational root), carries a unit or does not evaluate.
 */
export function evaluateExact(ast: MathNode): { n: bigint; d: bigint } | null {
  const result = evalNode(ast, new Map());
  if (typeof result === 'string' || !result.v.exact) return null;
  if (Object.values(result.u).some((power) => power !== 0)) return null;
  return { n: result.v.n, d: result.v.d };
}

/** E-3 rule 3: the j-th sample tuple over the sorted variables. */
function tuple(variables: readonly string[], j: number): Map<string, Num> {
  const env = new Map<string, Num>();
  variables.forEach((name, i) => env.set(name, T16_VALUES[(j + 5 * i) % 16]!));
  return env;
}

function envNumbers(env: Env): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [name, value] of env) out[name] = toNumber(value);
  return out;
}

function union(a: readonly string[], b: readonly string[]): string[] {
  return [...new Set([...a, ...b])].sort(byCodePoint);
}

/** Whether `node` changes when `variable` alone changes (E-4: "the extra variable cancels"). */
function dependsOn(node: MathNode, variable: string, variables: readonly string[]): boolean {
  const i = variables.indexOf(variable);
  let compared = 0;
  for (let j = 0; j < 16; j += 1) {
    const base = tuple(variables, j);
    const moved = new Map(base);
    moved.set(variable, T16_VALUES[(j + 5 * i + 8) % 16]!);
    const a = evalNode(node, base);
    const b = evalNode(node, moved);
    if (typeof a === 'string' || typeof b === 'string') continue;
    compared += 1;
    if (!equal(a.v, b.v) || !sameUnits(a.u, b.u)) return true;
  }
  return compared === 0;
}

type Parsed = Extract<ParseResult, { ok: true }>;

function parsedOf(input: string, syntax: Syntax): Parsed | null {
  const parsed = parseMath(input, syntax);
  return parsed.ok ? parsed : null;
}

const unverifiable = (code: ComparisonCode): Comparison => ({ verdict: 'unverifiable', code });

/** E-4 over two parsed expressions (any syntaxes). */
export function compareParsedExpressions(a: Parsed, b: Parsed): Comparison {
  if (a.kind !== 'expression' || b.kind !== 'expression') return unverifiable('PARSE');
  const variables = union(a.variables, b.variables);
  if (variables.length > MAX_VARIABLES) return unverifiable('TOO_MANY_VARIABLES');
  for (const name of a.variables)
    if (!b.variables.includes(name) && dependsOn(a.ast, name, variables))
      return unverifiable('VARIABLES_DIFFER');
  for (const name of b.variables)
    if (!a.variables.includes(name) && dependsOn(b.ast, name, variables))
      return unverifiable('VARIABLES_DIFFER');
  const samples: { env: Env; left: Quantity; right: Quantity }[] = [];
  for (let j = 0; j < 16; j += 1) {
    const env = tuple(variables, j);
    const left = evalNode(a.ast, env);
    const right = evalNode(b.ast, env);
    if (typeof left === 'string' || typeof right === 'string') continue;
    samples.push({ env, left, right });
  }
  if (samples.length < MIN_VALID_TUPLES) return unverifiable('TOO_FEW_POINTS');
  for (const sample of samples) {
    if (!sameUnits(sample.left.u, sample.right.u) || !equal(sample.left.v, sample.right.v)) {
      return {
        verdict: 'not_equivalent',
        code: 'DIFFERENT_VALUE',
        witness: {
          at: envNumbers(sample.env),
          left: toNumber(sample.left.v),
          right: toNumber(sample.right.v),
        },
      };
    }
  }
  return { verdict: 'equivalent', code: 'SAME' };
}

export function compareExpressions(a: string, b: string, o?: { syntax?: Syntax }): Comparison {
  const syntax = o?.syntax ?? 'board_tex';
  const pa = parsedOf(a, syntax);
  const pb = parsedOf(b, syntax);
  return pa && pb ? compareParsedExpressions(pa, pb) : unverifiable('PARSE');
}

type Affine = { slope: Num; intercept: Num };

/** The line through the samples of one side, or null when it is not affine in `x`. */
function affineIn(points: readonly { x: Num; y: Num }[]): Affine | null {
  const first = points[0];
  const second = points.find((point) => !equal(point.x, first!.x));
  if (!first || !second) return null;
  const dy = sub(second.y, first.y);
  const dx = sub(second.x, first.x);
  const slope = dy && dx ? div(dy, dx) : null;
  const offset = slope ? mul(slope, first.x) : null;
  const intercept = offset ? sub(first.y, offset) : null;
  if (!slope || !intercept) return null;
  for (const point of points) {
    const product = mul(slope, point.x);
    const at = product ? add(product, intercept) : null;
    if (!at || !equal(at, point.y)) return null;
  }
  return { slope, intercept };
}

function rootOf(line: Affine): Num | null {
  const value = div(line.intercept, line.slope);
  return value ? negate(value) : null;
}

function sidesAt(rel: Extract<MathNode, { t: 'rel' }>, env: Env): { left: number; right: number } {
  const left = evalNode(rel.members[0]!, env);
  const right = evalNode(rel.members[1]!, env);
  return {
    left: typeof left === 'string' ? Number.NaN : toNumber(left.v),
    right: typeof right === 'string' ? Number.NaN : toNumber(right.v),
  };
}

/** E-5 over two parsed equations (any syntaxes). */
export function compareParsedEquations(a: Parsed, b: Parsed): Comparison {
  if (a.kind === 'relation' || b.kind === 'relation') return unverifiable('RELATION');
  if (a.kind !== 'equation' || b.kind !== 'equation') return unverifiable('PARSE');
  const relA = a.ast as Extract<MathNode, { t: 'rel' }>;
  const relB = b.ast as Extract<MathNode, { t: 'rel' }>;
  const dA: MathNode = { t: 'bin', op: '-', a: relA.members[0]!, b: relA.members[1]! };
  const dB: MathNode = { t: 'bin', op: '-', a: relB.members[0]!, b: relB.members[1]! };
  const variables = union(a.variables, b.variables);
  if (variables.length > MAX_VARIABLES) return unverifiable('TOO_MANY_VARIABLES');

  const samples: { env: Env; da: Num; db: Num }[] = [];
  for (let j = 0; j < 16; j += 1) {
    const env = tuple(variables, j);
    const qa = evalNode(dA, env);
    const qb = evalNode(dB, env);
    if (typeof qa === 'string' || typeof qb === 'string') continue;
    samples.push({ env, da: qa.v, db: qb.v });
  }
  if (samples.length < MIN_VALID_TUPLES) return unverifiable('TOO_FEW_POINTS');

  // (1) dA = c·dB with one nonzero c on every valid tuple.
  let ratio: Num | null = null;
  let multiple = true;
  for (const sample of samples) {
    if (isZero(sample.db)) {
      if (!isZero(sample.da)) multiple = false;
      continue;
    }
    const r = div(sample.da, sample.db);
    if (!r) multiple = false;
    else if (ratio === null) ratio = r;
    else if (!equal(r, ratio)) multiple = false;
  }
  if (multiple && ratio === null) return { verdict: 'equivalent', code: 'SAME' };
  if (multiple && ratio !== null && !isZero(ratio))
    return { verdict: 'equivalent', code: 'CONSTANT_MULTIPLE' };

  // (2) Both degree ≤ 1 in the same single variable: solve exactly.
  if (a.variables.length === 1 && b.variables.length === 1 && a.variables[0] === b.variables[0]) {
    const name = a.variables[0]!;
    const lineA = affineIn(samples.map((s) => ({ x: s.env.get(name)!, y: s.da })));
    const lineB = affineIn(samples.map((s) => ({ x: s.env.get(name)!, y: s.db })));
    if (lineA && lineB && !isZero(lineA.slope) && !isZero(lineB.slope)) {
      const rootA = rootOf(lineA);
      const rootB = rootOf(lineB);
      if (rootA && rootB) {
        if (equal(rootA, rootB)) return { verdict: 'equivalent', code: 'SAME_ROOT' };
        const env = new Map([[name, rootB]]);
        return {
          verdict: 'not_equivalent',
          code: 'DIFFERENT_ROOT',
          witness: { at: envNumbers(env), ...sidesAt(relA, env) },
        };
      }
    }
  }

  // (3) B has the solved form `v = number`: substitute into dA.
  const solved = solvedForm(relB);
  if (solved && a.variables.every((name) => name === solved.name)) {
    const env = new Map([[solved.name, solved.value]]);
    const at = evalNode(dA, env);
    if (typeof at !== 'string') {
      if (isZero(at.v) || equal(at.v, rational(BigInt(0))!)) return unverifiable('SOLUTION_SUBSET');
      return {
        verdict: 'not_equivalent',
        code: 'WRONG_SOLUTION',
        witness: { at: envNumbers(env), ...sidesAt(relA, env) },
      };
    }
  }

  // (4) Otherwise.
  return unverifiable('NONLINEAR_STEP');
}

function solvedForm(rel: Extract<MathNode, { t: 'rel' }>): { name: string; value: Num } | null {
  const [left, right] = rel.members;
  const pick = (variable: MathNode | undefined, other: MathNode | undefined) => {
    if (variable?.t !== 'var' || !other) return null;
    const value = evalNode(other, new Map());
    return typeof value === 'string' || hasUnits(value.u)
      ? null
      : { name: variable.name, value: value.v };
  };
  return pick(left, right) ?? pick(right, left);
}

export function compareEquations(a: string, b: string, o?: { syntax?: Syntax }): Comparison {
  const syntax = o?.syntax ?? 'board_tex';
  const pa = parseMath(a, syntax);
  const pb = parseMath(b, syntax);
  if (!pa.ok || !pb.ok) return unverifiable('PARSE');
  return compareParsedEquations(pa, pb);
}

/**
 * The written number of a member that is a literal: exactly one number, optionally
 * negated, times or over unit factors (a unit's own exponent does not count). Else null.
 */
function literalText(node: MathNode): string | null {
  const found: string[] = [];
  const unitOnly = (n: MathNode): boolean =>
    n.t === 'unit' ||
    (n.t === 'bin' && (n.op === '*' || n.op === '/') && unitOnly(n.a) && unitOnly(n.b)) ||
    (n.t === 'bin' && n.op === '^' && unitOnly(n.a) && n.b.t === 'num');
  const walk = (n: MathNode): boolean => {
    if (n.t === 'num') {
      found.push(n.text);
      return true;
    }
    if (unitOnly(n)) return true;
    if (n.t === 'neg') return walk(n.a);
    if (n.t === 'bin' && (n.op === '*' || n.op === '/')) return walk(n.a) && walk(n.b);
    return false;
  };
  return walk(node) && found.length === 1 ? found[0]! : null;
}

/** Half the last written digit (`claimedWithTolerance`): `11` → 0.5, `3.14` → 0.005. */
function writtenTolerance(text: string): number {
  const decimals = text.includes('.') ? text.split('.')[1]!.length : 0;
  return 0.5 * 10 ** -decimals;
}

/**
 * E-7 / DG4 V5: every member with no free variable is evaluated; consecutive evaluated
 * members agree within half the last written digit of a literal member (exactly when both
 * are computed) and in units. `≈` between them → `APPROX`, else `VALUE`.
 */
export function checkChain(line: string, o?: { syntax?: Syntax }): ChainResult {
  const parsed = parseMath(line, o?.syntax ?? 'board_tex');
  if (!parsed.ok || (parsed.kind !== 'equation' && parsed.kind !== 'chain'))
    return { verdict: 'unverifiable', code: 'PARSE', members: [] };
  const rel = parsed.ast as Extract<MathNode, { t: 'rel' }>;
  const members: { text: string; value?: number; units?: Units }[] = [];
  const evaluated: { index: number; q: Quantity; literal: string | null }[] = [];
  for (const [index, member] of rel.members.entries()) {
    const text = rel.texts[index] ?? '';
    const free = parsedFree(member);
    if (free) {
      members.push({ text });
      continue;
    }
    const q = evalNode(member, new Map());
    if (q === 'UNITS') return { verdict: 'fail', code: 'UNITS', members };
    if (typeof q === 'string') return { verdict: 'unverifiable', code: 'PARSE', members };
    members.push({ text, value: toNumber(q.v), units: { ...q.u } });
    evaluated.push({ index, q, literal: literalText(member) });
  }
  if (evaluated.length < 2) return { verdict: 'unverifiable', code: 'FREE_VARIABLE', members };
  for (let k = 1; k < evaluated.length; k += 1) {
    const p = evaluated[k - 1]!;
    const q = evaluated[k]!;
    const between: readonly RelOp[] = rel.ops.slice(p.index, q.index);
    const approx = between.includes('approx');
    if (!sameUnits(p.q.u, q.q.u)) return { verdict: 'fail', code: 'UNITS', members };
    const literal = q.literal ?? p.literal;
    const agrees =
      literal === null
        ? equal(p.q.v, q.q.v)
        : Math.abs(toNumber(p.q.v) - toNumber(q.q.v)) <= writtenTolerance(literal) * (1 + 1e-9);
    if (!agrees) return { verdict: 'fail', code: approx ? 'APPROX' : 'VALUE', members };
  }
  return { verdict: 'pass', members };
}

function parsedFree(node: MathNode): boolean {
  if (node.t === 'var') return true;
  if (node.t === 'neg' || node.t === 'sqrt' || node.t === 'pct') return parsedFree(node.a);
  if (node.t === 'bin') return parsedFree(node.a) || parsedFree(node.b);
  return false;
}
