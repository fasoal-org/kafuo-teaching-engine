/**
 * GTP fix-plan V1.1 C4: the WRITTEN form of an expression, read on the math-evaluator AST
 * in any term or factor order. Pure; never throws; server- and client-safe.
 *
 * - {@link canonicalForm}: the expression as written, sums and products sorted (flattened,
 *   signs kept), so «(x+2)(x+1)» is «(x+1)(x+2)» and «6+2x» is «2x+6», while «2(x+3)» is
 *   never «2x+6». Key authority compares a key with the guide's written answer by it.
 * - {@link hasExpressionForm}: the task forms — `expanded` (no product, quotient or power of
 *   a sum), `factored` (a product or power at the top), `simplified` (expanded, one term per
 *   like-term signature, at most one number per term). `simplified` is conservative: it
 *   reads polynomial-like terms only.
 */
import type { MathNode, Syntax } from './parse';
import { parseMath } from './parse';

export type ExpressionForm = 'any' | 'expanded' | 'factored' | 'simplified';

function strip(node: MathNode): MathNode {
  return node.t === 'neg' ? strip(node.a) : node;
}

function isSum(node: MathNode): boolean {
  const bare = strip(node);
  return bare.t === 'bin' && (bare.op === '+' || bare.op === '-');
}

function termsOf(node: MathNode, sign: 1 | -1, out: Array<{ sign: 1 | -1; node: MathNode }>) {
  if (node.t === 'bin' && node.op === '+') {
    termsOf(node.a, sign, out);
    termsOf(node.b, sign, out);
  } else if (node.t === 'bin' && node.op === '-') {
    termsOf(node.a, sign, out);
    termsOf(node.b, sign === 1 ? -1 : 1, out);
  } else if (node.t === 'neg') {
    termsOf(node.a, sign === 1 ? -1 : 1, out);
  } else {
    out.push({ sign, node });
  }
  return out;
}

function factorsOf(node: MathNode, out: MathNode[]): MathNode[] {
  if (node.t === 'bin' && node.op === '*') {
    factorsOf(node.a, out);
    factorsOf(node.b, out);
  } else {
    out.push(node);
  }
  return out;
}

function numberText(node: Extract<MathNode, { t: 'num' }>): string {
  const value = node.value;
  return value.exact ? `${value.n}/${value.d}` : String(value.v);
}

/** The expression as written, term and factor order aside. */
export function canonicalForm(node: MathNode): string {
  switch (node.t) {
    case 'num':
      return `n:${numberText(node)}`;
    case 'var':
      return `v:${node.name}`;
    case 'pi':
      return 'pi';
    case 'unit':
      return `u:${JSON.stringify(Object.entries(node.units).sort())}`;
    case 'neg':
      return `S(${sumText(node)})`;
    case 'sqrt':
      return `R(${canonicalForm(node.a)})`;
    case 'pct':
      return `C(${canonicalForm(node.a)})`;
    case 'rel':
      return `Q(${node.members.map(canonicalForm).join(`|${node.ops.join(',')}|`)})`;
    case 'reaction':
      return `X(${node.text})`;
    case 'bin':
      switch (node.op) {
        case '+':
        case '-':
          return `S(${sumText(node)})`;
        case '*':
          return `P(${factorsOf(node, []).map(canonicalForm).sort().join('*')})`;
        case '/':
          return `D(${canonicalForm(node.a)},${canonicalForm(node.b)})`;
        default:
          return `E(${canonicalForm(node.a)},${canonicalForm(node.b)})`;
      }
  }
}

function sumText(node: MathNode): string {
  return termsOf(node, 1, [])
    .map((term) => `${term.sign < 0 ? '-' : '+'}${canonicalForm(term.node)}`)
    .sort()
    .join('');
}

/** A product, quotient or power of a sum anywhere: not expanded. */
function holdsUnexpandedSum(node: MathNode): boolean {
  switch (node.t) {
    case 'neg':
      // C-review m1: a negated sum `-(x+1)` is not expanded (`-x+1` negates `x` only).
      return isSum(node.a) || holdsUnexpandedSum(node.a);
    case 'sqrt':
    case 'pct':
      return holdsUnexpandedSum(node.a);
    case 'bin':
      if (node.op === '*' && (isSum(node.a) || isSum(node.b))) return true;
      // C-review m1 (same class): a subtracted sum `x-(y+1)`; parentheses alone make it so.
      if (node.op === '-' && isSum(node.b)) return true;
      if ((node.op === '/' || node.op === '^') && isSum(node.a)) return true;
      return holdsUnexpandedSum(node.a) || holdsUnexpandedSum(node.b);
    case 'rel':
      return node.members.some(holdsUnexpandedSum);
    default:
      return false;
  }
}

function isNumber(node: MathNode): boolean {
  const bare = strip(node);
  return bare.t === 'num' || (bare.t === 'bin' && isNumber(bare.a) && isNumber(bare.b));
}

/** A written whole-number literal's value («3», never «0.5»), else null. */
function integerLiteral(node: MathNode): bigint | null {
  const bare = strip(node);
  if (bare.t !== 'num' || !bare.value.exact || bare.value.d !== BigInt(1)) return null;
  return /^\d+$/.test(bare.text.trim()) ? (bare.value.n < 0 ? -bare.value.n : bare.value.n) : null;
}

const isOne = (node: MathNode) => integerLiteral(node) === BigInt(1);

function gcd(a: bigint, b: bigint): bigint {
  return b === BigInt(0) ? a : gcd(b, a % b);
}

/** The product of a term's whole-number literal factors (1 when it has none). */
function integerCoefficient(node: MathNode): bigint {
  return factorsOf(strip(node), []).reduce((product, factor) => {
    const value = integerLiteral(factor);
    return value === null ? product : product * value;
  }, BigInt(1));
}

/**
 * C-review m1: a quotient anywhere whose whole-number coefficients share a factor (`3/6`,
 * `6/3`, `3x/6`) or whose denominator is 1: not reduced.
 */
function holdsUnreducedQuotient(node: MathNode): boolean {
  switch (node.t) {
    case 'neg':
    case 'sqrt':
    case 'pct':
      return holdsUnreducedQuotient(node.a);
    case 'rel':
      return node.members.some(holdsUnreducedQuotient);
    case 'bin':
      if (node.op === '/') {
        const denominator = integerCoefficient(node.b);
        if (isOne(node.b)) return true;
        if (denominator > BigInt(1) && gcd(integerCoefficient(node.a), denominator) > BigInt(1))
          return true;
      }
      return holdsUnreducedQuotient(node.a) || holdsUnreducedQuotient(node.b);
    default:
      return false;
  }
}

/** The base a factor raises (`x` for `x^2`), as written. */
function baseOf(factor: MathNode): string {
  const bare = strip(factor);
  return canonicalForm(bare.t === 'bin' && bare.op === '^' ? bare.a : bare);
}

/** Whether `node` is written in `form` (any order). `any`: always. */
export function hasExpressionForm(node: MathNode, form: ExpressionForm | undefined): boolean {
  switch (form) {
    case 'expanded':
      return !holdsUnexpandedSum(node);
    case 'factored': {
      let top = strip(node);
      if (top.t === 'bin' && top.op === '/') top = strip(top.a);
      if (top.t !== 'bin') return false;
      // C-review m1: a trivial factor `1*(…)` or power `(…)^1` is not a factorization.
      if (top.op === '*') return !factorsOf(top, []).some(isOne);
      if (top.op === '^') return !isOne(top.b);
      return false;
    }
    case 'simplified': {
      if (holdsUnexpandedSum(node)) return false;
      // C-review m1: an unreduced number fraction (`3/6`).
      if (holdsUnreducedQuotient(node)) return false;
      const signatures = new Set<string>();
      for (const term of termsOf(node, 1, [])) {
        const factors = factorsOf(strip(term.node), []);
        if (factors.filter(isNumber).length > 1) return false;
        // C-review m1: a repeated factor (`x*x`, `x*x^2`) is not simplified.
        const bases = factors.filter((factor) => !isNumber(factor)).map(baseOf);
        if (new Set(bases).size !== bases.length) return false;
        const signature = factors
          .filter((factor) => !isNumber(factor))
          .map(canonicalForm)
          .sort()
          .join('*');
        if (signatures.has(signature)) return false;
        signatures.add(signature);
      }
      return true;
    }
    default:
      return true;
  }
}

/**
 * Whether two written expressions (or equations) are the same as written, in any term or
 * factor order. False when either cannot be parsed.
 */
export function sameWrittenStructure(
  a: string,
  aSyntax: Syntax,
  b: string,
  bSyntax: Syntax,
): boolean {
  const left = parseMath(a, aSyntax);
  const right = parseMath(b, bSyntax);
  if (!left.ok || !right.ok || left.kind !== right.kind) return false;
  return canonicalForm(left.ast) === canonicalForm(right.ast);
}
