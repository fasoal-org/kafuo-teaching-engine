/**
 * The two front ends and one grammar core of the shared deterministic evaluator
 * (GTP DG5-WP3; DG4 prep §1.2.6 E-1, E-2, E-6, E-7).
 *
 * - `board_tex`: the input must first pass the copied board grammar ({@link isBoardTex});
 *   identifiers are ONE Latin letter with an optional subscript (`x_1` = `x_{1}`), and the
 *   Greek commands of the grammar are variables spelled `\name`.
 * - `plain`: `normalizeArithmetic` (Arabic-Indic digits, `٫`, `×`/`÷`, superscripts), Arabic
 *   diacritics and tatweel dropped; identifiers are ONE Latin letter or ONE Arabic letter
 *   (U+0621–U+063A, U+0641–U+064A), with an optional subscript. The board's TeX commands are
 *   accepted too, plus `π √ ≤ ≥ ≠ ≈ %`.
 *
 * Both: juxtaposed atoms multiply, with the SAME precedence as `×`/`÷`, left to right
 * (`1/2x` = (1/2)·x); `\pi`/`π` is the constant; `\mathrm{U}` is a unit quantity of value 1
 * (units as in `agent-review-arithmetic.ts`); `\%`/`%` divides by 100; `\pm`, `\circ`, `,`
 * and every unknown command are `UNSUPPORTED_TOKEN`. A line with `\rightarrow` /
 * `\rightleftharpoons` (or `→`/`⇌`) is a `reaction` and is never parsed further.
 *
 * Never throws, never `eval`, no property access on input, at most 400 tokens.
 */
import {
  normalizeArithmetic,
  parseUnits,
  type Units,
} from '@/lib/server/teaching-package/agent-review-arithmetic';

import { isBoardTex, TEX_SYMBOLS } from './board-tex-grammar';
import { fromDecimal, type Num } from './numbers';

export type Syntax = 'board_tex' | 'plain';
export type RelOp = '=' | '<' | '>' | 'le' | 'ge' | 'ne' | 'approx';
export type { Units };

export type MathNode =
  | { readonly t: 'num'; readonly value: Num; readonly text: string }
  | { readonly t: 'var'; readonly name: string }
  | { readonly t: 'pi' }
  | { readonly t: 'unit'; readonly units: Units }
  | { readonly t: 'neg'; readonly a: MathNode }
  | {
      readonly t: 'bin';
      readonly op: '+' | '-' | '*' | '/' | '^';
      readonly a: MathNode;
      readonly b: MathNode;
    }
  | { readonly t: 'sqrt'; readonly a: MathNode }
  | { readonly t: 'pct'; readonly a: MathNode }
  | {
      readonly t: 'rel';
      readonly ops: readonly RelOp[];
      readonly members: readonly MathNode[];
      /** Each member as written (after the `plain` normalisation). */
      readonly texts: readonly string[];
    }
  | { readonly t: 'reaction'; readonly text: string };

export type ParseKind = 'expression' | 'equation' | 'relation' | 'chain' | 'reaction';
export type ParseErrorCode = 'EMPTY' | 'TOO_LONG' | 'UNSUPPORTED_TOKEN' | 'UNBALANCED' | 'SYNTAX';

export type ParseResult =
  | { ok: true; kind: ParseKind; ast: MathNode; variables: readonly string[] }
  | { ok: false; code: ParseErrorCode };

/** E-1: more tokens than this → `TOO_LONG`. */
export const MAX_TOKENS = 400;

const GREEK = new Set(['Delta', 'alpha', 'beta', 'theta', 'lambda', 'mu', 'rho', 'omega', 'Omega']);
const ARABIC_LETTER = /[ء-غف-ي]/;
/** Harakat, Quranic marks and tatweel (the backend `normalization.py` `_DIACRITICS` + tatweel). */
const ARABIC_MARKS = /[ؐ-ًؚ-ٰٟۖ-ۜ۟-۪ۨ-ۭـ]/g;
const REACTION_TEX = /\\(?:rightarrow|rightleftharpoons)(?![A-Za-z])/;
const REACTION_PLAIN = /[→⇌]/;

type Token = { start: number; end: number } & (
  | { k: 'num'; text: string }
  | { k: 'id'; name: string }
  | { k: 'pi' }
  | { k: 'unit'; units: Units }
  | { k: 'op'; v: string }
  | { k: 'rel'; v: RelOp }
  | { k: 'frac' }
  | { k: 'sqrt' }
);

class Fail extends Error {
  constructor(readonly code: ParseErrorCode) {
    super(code);
  }
}

const TEX_RELATIONS: Readonly<Record<string, RelOp>> = {
  le: 'le',
  leq: 'le',
  ge: 'ge',
  geq: 'ge',
  ne: 'ne',
  neq: 'ne',
  approx: 'approx',
};
const PLAIN_RELATIONS: Readonly<Record<string, RelOp>> = {
  '=': '=',
  '<': '<',
  '>': '>',
  '≤': 'le',
  '≥': 'ge',
  '≠': 'ne',
  '≈': 'approx',
};

/** A subscript after `_`: one Latin letter or digit, or a `{…}` group of them. */
function readSubscript(text: string, at: number): { sub: string; end: number } {
  if (text[at] === '{') {
    const close = text.indexOf('}', at + 1);
    const inner = close < 0 ? '' : text.slice(at + 1, close).replace(/\s+/g, '');
    if (!/^[A-Za-z0-9]+$/.test(inner)) throw new Fail(close < 0 ? 'UNBALANCED' : 'SYNTAX');
    return { sub: inner, end: close + 1 };
  }
  if (/[A-Za-z0-9]/.test(text[at] ?? '')) return { sub: text[at]!, end: at + 1 };
  throw new Fail('SYNTAX');
}

function tokenize(text: string, syntax: Syntax): Token[] {
  const tokens: Token[] = [];
  let at = 0;
  const push = (token: Token) => {
    tokens.push(token);
    if (tokens.length > MAX_TOKENS) throw new Fail('TOO_LONG');
  };
  while (at < text.length) {
    const c = text[at]!;
    const rest = text.slice(at);
    if (/\s/.test(c)) {
      at += 1;
      continue;
    }
    const number = /^(?:\d+(?:\.\d+)?|\.\d+)/.exec(rest);
    if (number) {
      push({ k: 'num', text: number[0], start: at, end: at + number[0].length });
      at += number[0].length;
      continue;
    }
    if (/[A-Za-z]/.test(c) || (syntax === 'plain' && ARABIC_LETTER.test(c))) {
      let name = c;
      let end = at + 1;
      if (text[end] === '_') {
        const sub = readSubscript(text, end + 1);
        name = `${c}_${sub.sub}`;
        end = sub.end;
      }
      push({ k: 'id', name, start: at, end });
      at = end;
      continue;
    }
    if (c === '\\') {
      const match = /^\\([A-Za-z]+|%|,|;|!| )/.exec(rest);
      if (!match) throw new Fail('UNSUPPORTED_TOKEN');
      const name = match[1]!;
      const end = at + match[0].length;
      if (name === ',' || name === ';' || name === '!' || name === ' ') {
        at = end;
        continue;
      }
      if (name === 'frac' || name === 'sqrt') push({ k: name, start: at, end });
      else if (name === 'times' || name === 'cdot') push({ k: 'op', v: '*', start: at, end });
      else if (name === 'div') push({ k: 'op', v: '/', start: at, end });
      else if (name === '%') push({ k: 'op', v: '%', start: at, end });
      else if (name === 'pi') push({ k: 'pi', start: at, end });
      else if (TEX_RELATIONS[name]) push({ k: 'rel', v: TEX_RELATIONS[name]!, start: at, end });
      else if (GREEK.has(name)) {
        let id = `\\${name}`;
        let stop = end;
        if (text[stop] === '_') {
          const sub = readSubscript(text, stop + 1);
          id = `${id}_${sub.sub}`;
          stop = sub.end;
        }
        push({ k: 'id', name: id, start: at, end: stop });
        at = stop;
        continue;
      } else if (name === 'mathrm') {
        const unit = /^\{([A-Za-z0-9]+)\}/.exec(text.slice(end));
        if (!unit) throw new Fail('UNSUPPORTED_TOKEN');
        const units = parseUnits(unit[1]!);
        if (units === null) throw new Fail('UNSUPPORTED_TOKEN');
        push({ k: 'unit', units, start: at, end: end + unit[0].length });
        at = end + unit[0].length;
        continue;
      } else throw new Fail('UNSUPPORTED_TOKEN');
      at = end;
      continue;
    }
    if ('+-*/^()[]{}'.includes(c)) {
      push({ k: 'op', v: c, start: at, end: at + 1 });
      at += 1;
      continue;
    }
    if (c === '=' || c === '<' || c === '>') {
      push({ k: 'rel', v: PLAIN_RELATIONS[c]!, start: at, end: at + 1 });
      at += 1;
      continue;
    }
    if (syntax === 'plain') {
      if (PLAIN_RELATIONS[c]) {
        push({ k: 'rel', v: PLAIN_RELATIONS[c]!, start: at, end: at + 1 });
        at += 1;
        continue;
      }
      if (c === 'π') {
        push({ k: 'pi', start: at, end: at + 1 });
        at += 1;
        continue;
      }
      if (c === '√' || c === '%') {
        push({ k: 'op', v: c, start: at, end: at + 1 });
        at += 1;
        continue;
      }
    }
    if (c === '_' || c === '.') throw new Fail('SYNTAX');
    throw new Fail('UNSUPPORTED_TOKEN');
  }
  return tokens;
}

function checkBalance(tokens: readonly Token[]): void {
  const pairs: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
  const stack: string[] = [];
  for (const token of tokens) {
    if (token.k !== 'op') continue;
    if (token.v === '(' || token.v === '[' || token.v === '{') stack.push(token.v);
    else if (pairs[token.v]) {
      if (stack.pop() !== pairs[token.v]) throw new Fail('UNBALANCED');
    }
  }
  if (stack.length > 0) throw new Fail('UNBALANCED');
}

const ATOM_STARTS = new Set(['num', 'id', 'pi', 'unit', 'frac', 'sqrt']);

function parseTokens(tokens: readonly Token[], source: string): MathNode {
  let at = 0;
  const peek = (): Token | undefined => tokens[at];
  const isOp = (token: Token | undefined, value: string): boolean =>
    token?.k === 'op' && token.v === value;
  const expectOp = (value: string): void => {
    if (!isOp(tokens[at], value)) throw new Fail('SYNTAX');
    at += 1;
  };
  const startsAtom = (token: Token | undefined): boolean =>
    token !== undefined &&
    (ATOM_STARTS.has(token.k) ||
      (token.k === 'op' &&
        (token.v === '(' || token.v === '[' || token.v === '{' || token.v === '√')));

  const braced = (): MathNode => {
    expectOp('{');
    const inner = expr();
    expectOp('}');
    return inner;
  };
  const atom = (): MathNode => {
    const token = tokens[at];
    if (!token) throw new Fail('SYNTAX');
    at += 1;
    switch (token.k) {
      case 'num': {
        const value = fromDecimal(token.text);
        if (!value) throw new Fail('SYNTAX');
        return { t: 'num', value, text: token.text };
      }
      case 'id':
        return { t: 'var', name: token.name };
      case 'pi':
        return { t: 'pi' };
      case 'unit':
        return { t: 'unit', units: token.units };
      case 'frac': {
        const a = braced();
        const b = braced();
        return { t: 'bin', op: '/', a, b };
      }
      case 'sqrt':
        return { t: 'sqrt', a: braced() };
      case 'op': {
        const close = token.v === '(' ? ')' : token.v === '[' ? ']' : token.v === '{' ? '}' : null;
        if (close) {
          const inner = expr();
          expectOp(close);
          return inner;
        }
        if (token.v === '√') return { t: 'sqrt', a: power() };
        throw new Fail('SYNTAX');
      }
      default:
        throw new Fail('SYNTAX');
    }
  };
  const postfix = (): MathNode => {
    let node = atom();
    while (isOp(peek(), '%')) {
      at += 1;
      node = { t: 'pct', a: node };
    }
    return node;
  };
  const exponent = (): MathNode => {
    if (isOp(peek(), '-')) {
      at += 1;
      return { t: 'neg', a: exponent() };
    }
    if (isOp(peek(), '+')) {
      at += 1;
      return exponent();
    }
    const base = postfix();
    if (isOp(peek(), '^')) {
      at += 1;
      return { t: 'bin', op: '^', a: base, b: exponent() };
    }
    return base;
  };
  function power(): MathNode {
    const base = postfix();
    if (isOp(peek(), '^')) {
      at += 1;
      return { t: 'bin', op: '^', a: base, b: exponent() };
    }
    return base;
  }
  const signed = (): MathNode => {
    if (isOp(peek(), '-')) {
      at += 1;
      return { t: 'neg', a: signed() };
    }
    if (isOp(peek(), '+')) {
      at += 1;
      return signed();
    }
    return power();
  };
  const term = (): MathNode => {
    let left = signed();
    for (;;) {
      const token = peek();
      if (isOp(token, '*') || isOp(token, '/')) {
        at += 1;
        left = { t: 'bin', op: isOp(token, '*') ? '*' : '/', a: left, b: signed() };
      } else if (startsAtom(token)) {
        left = { t: 'bin', op: '*', a: left, b: power() };
      } else return left;
    }
  };
  function expr(): MathNode {
    let left = term();
    for (;;) {
      const token = peek();
      if (!isOp(token, '+') && !isOp(token, '-')) return left;
      at += 1;
      left = { t: 'bin', op: isOp(token, '+') ? '+' : '-', a: left, b: term() };
    }
  }

  const members: MathNode[] = [];
  const texts: string[] = [];
  const ops: RelOp[] = [];
  for (;;) {
    const first = at;
    members.push(expr());
    texts.push(at > first ? source.slice(tokens[first]!.start, tokens[at - 1]!.end).trim() : '');
    const token = peek();
    if (token === undefined) break;
    if (token.k !== 'rel') throw new Fail('SYNTAX');
    ops.push(token.v);
    at += 1;
  }
  return ops.length === 0 ? members[0]! : { t: 'rel', ops, members, texts };
}

/** Every variable name in the tree, deduplicated, sorted by code point (E-3 rule 1). */
export function variablesOf(node: MathNode): string[] {
  const names = new Set<string>();
  const walk = (n: MathNode): void => {
    switch (n.t) {
      case 'var':
        names.add(n.name);
        return;
      case 'neg':
      case 'sqrt':
      case 'pct':
        walk(n.a);
        return;
      case 'bin':
        walk(n.a);
        walk(n.b);
        return;
      case 'rel':
        n.members.forEach(walk);
        return;
      default:
        return;
    }
  };
  walk(node);
  return [...names].sort(byCodePoint);
}

export function byCodePoint(a: string, b: string): number {
  const x = [...a];
  const y = [...b];
  for (let i = 0; i < Math.min(x.length, y.length); i += 1) {
    const diff = x[i]!.codePointAt(0)! - y[i]!.codePointAt(0)!;
    if (diff !== 0) return diff;
  }
  return x.length - y.length;
}

function kindOf(node: MathNode): ParseKind {
  if (node.t !== 'rel') return 'expression';
  if (node.ops.some((op) => op === '<' || op === '>' || op === 'le' || op === 'ge' || op === 'ne'))
    return 'relation';
  return node.ops.length === 1 && node.ops[0] === '=' ? 'equation' : 'chain';
}

/** The `plain` normalisation: `normalizeArithmetic`, then Arabic marks and tatweel dropped. */
export function normalizePlain(input: string): string {
  return normalizeArithmetic(input.normalize('NFKC')).replace(ARABIC_MARKS, '');
}

function parseCore(text: string, syntax: Syntax): ParseResult {
  try {
    const tokens = tokenize(text, syntax);
    if (tokens.length === 0) return { ok: false, code: 'EMPTY' };
    checkBalance(tokens);
    const ast = parseTokens(tokens, text);
    return { ok: true, kind: kindOf(ast), ast, variables: variablesOf(ast) };
  } catch (error) {
    return { ok: false, code: error instanceof Fail ? error.code : 'SYNTAX' };
  }
}

/** Parse one line in either syntax. Never throws. */
export function parseMath(input: string, syntax: Syntax): ParseResult {
  if (typeof input !== 'string' || input.trim() === '') return { ok: false, code: 'EMPTY' };
  if (syntax === 'board_tex') {
    if (!isBoardTex(input.trim())) {
      // The grammar refuses it; report the core's own reason when it has one.
      const own = parseCore(input, 'board_tex');
      return own.ok ? { ok: false, code: 'SYNTAX' } : own;
    }
    if (REACTION_TEX.test(input))
      return { ok: true, kind: 'reaction', ast: { t: 'reaction', text: input }, variables: [] };
    return parseCore(input, 'board_tex');
  }
  const text = normalizePlain(input);
  if (REACTION_PLAIN.test(text) || REACTION_TEX.test(text))
    return { ok: true, kind: 'reaction', ast: { t: 'reaction', text }, variables: [] };
  return parseCore(text, 'plain');
}

/** Exported for the board validators, which reuse the copied grammar. */
export { isBoardTex, TEX_SYMBOLS };
