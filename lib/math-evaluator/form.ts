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
    case 'sqrt':
    case 'pct':
      return holdsUnexpandedSum(node.a);
    case 'bin':
      if (node.op === '*' && (isSum(node.a) || isSum(node.b))) return true;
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

/** Whether `node` is written in `form` (any order). `any`: always. */
export function hasExpressionForm(node: MathNode, form: ExpressionForm | undefined): boolean {
  switch (form) {
    case 'expanded':
      return !holdsUnexpandedSum(node);
    case 'factored': {
      let top = strip(node);
      if (top.t === 'bin' && top.op === '/') top = strip(top.a);
      return top.t === 'bin' && (top.op === '*' || top.op === '^');
    }
    case 'simplified': {
      if (holdsUnexpandedSum(node)) return false;
      const signatures = new Set<string>();
      for (const term of termsOf(node, 1, [])) {
        const factors = factorsOf(strip(term.node), []);
        if (factors.filter(isNumber).length > 1) return false;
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
