/**
 * DG4-WP1 V9 reaction balance, CHEMISTRY (GTP; DG4 TE-J prep §1.2 table, D4-7 — beyond
 * the WP row's list, kept as cheap and deterministic, run log R-128 / O-4).
 *
 * A board TeX line with `\rightarrow` or `\rightleftharpoons`: each element and the
 * charge are counted per side, with coefficients and subscripts (`\mathrm{El}_n`, `_{n}`,
 * `(…)_n`, `^{n±}`, element runs inside one `\mathrm{}` such as `NaCl` or `H2O`). State
 * symbols `(\mathrm{aq})`, `(s)`, `(l)`, `(g)` are ignored. Sides that differ → fail
 * `WB_REACTION_UNBALANCED`; a species the reader cannot read → unverifiable
 * `WB_REACTION_UNREAD`. Pure.
 */
import { finding, isLatex, type BoardFinding, type BoardPhase } from './types';

const ARROW = /\\(?:rightarrow|rightleftharpoons)(?![A-Za-z])/;
const STATES = new Set(['aq', 's', 'l', 'g']);

type Counts = Map<string, number>;
interface SideCount {
  atoms: Counts;
  charge: number;
}

class Unread extends Error {}

function addCounts(into: Counts, from: Counts, times: number): void {
  for (const [element, count] of from) into.set(element, (into.get(element) ?? 0) + count * times);
}

/** Split a side at top-level `+` signs (a `+` right after `^` is a charge). */
function splitSpecies(side: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < side.length; i += 1) {
    const c = side[i]!;
    if (c === '{' || c === '(') depth += 1;
    else if (c === '}' || c === ')') depth -= 1;
    else if (c === '+' && depth === 0 && side.slice(0, i).trimEnd().slice(-1) !== '^') {
      parts.push(side.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(side.slice(start));
  return parts.map((part) => part.trim());
}

function readNumber(text: string, at: number): { value: number; end: number } | null {
  const braced = /^_\{\s*(\d+)\s*\}/.exec(text.slice(at)) ?? /^_(\d)/.exec(text.slice(at));
  return braced ? { value: Number(braced[1]), end: at + braced[0].length } : null;
}

/** Elements and charge of one species (without its coefficient). */
function readSpecies(text: string): SideCount {
  const atoms: Counts = new Map();
  let charge = 0;
  let at = 0;
  while (at < text.length) {
    const rest = text.slice(at);
    const mathrm = /^\\mathrm\s*\{([A-Za-z0-9]+)\}/.exec(rest);
    const bare = /^([A-Z][a-z]?)/.exec(rest);
    const charged = /^\^\{?\s*(\d*)\s*([+-])\s*\}?/.exec(rest);
    if (mathrm) {
      const body = mathrm[1]!;
      if (!/^(?:[A-Z][a-z]?\d*)+$/.test(body)) throw new Unread();
      const group: Counts = new Map();
      let lastElement = '';
      for (const match of body.matchAll(/([A-Z][a-z]?)(\d*)/g)) {
        lastElement = match[1]!;
        group.set(lastElement, (group.get(lastElement) ?? 0) + Number(match[2] || 1));
      }
      at += mathrm[0].length;
      const sub = readNumber(text, at);
      if (sub) {
        group.set(lastElement, (group.get(lastElement) ?? 0) + (sub.value - 1) * countOfLast(body));
        at = sub.end;
      }
      addCounts(atoms, group, 1);
    } else if (rest.startsWith('(')) {
      const close = rest.indexOf(')');
      if (close < 0) throw new Unread();
      const inner = rest.slice(1, close).trim();
      const state =
        /^\\mathrm\s*\{([a-z]+)\}$/.exec(inner)?.[1] ?? (/^[a-z]+$/.test(inner) ? inner : null);
      at += close + 1;
      if (state !== null) {
        if (!STATES.has(state)) throw new Unread();
        continue;
      }
      const group = readSpecies(inner);
      const sub = readNumber(text, at);
      const times = sub ? sub.value : 1;
      if (sub) at = sub.end;
      addCounts(atoms, group.atoms, times);
      charge += group.charge * times;
    } else if (charged) {
      charge += (charged[2] === '+' ? 1 : -1) * Number(charged[1] || 1);
      at += charged[0].length;
    } else if (bare) {
      const group: Counts = new Map([[bare[1]!, 1]]);
      at += bare[0].length;
      const sub = readNumber(text, at);
      if (sub) {
        group.set(bare[1]!, sub.value);
        at = sub.end;
      }
      addCounts(atoms, group, 1);
    } else if (rest[0] === ' ') {
      at += 1;
    } else throw new Unread();
  }
  if (atoms.size === 0 && charge === 0) throw new Unread();
  return { atoms, charge };
}

/** How many times the last element of a `\mathrm{}` body is written (for `\mathrm{H}_2`). */
function countOfLast(body: string): number {
  const matches = [...body.matchAll(/([A-Z][a-z]?)(\d*)/g)];
  const lastMatch = matches[matches.length - 1];
  return lastMatch ? Number(lastMatch[2] || 1) : 1;
}

function readSide(side: string): SideCount {
  const total: SideCount = { atoms: new Map(), charge: 0 };
  for (const part of splitSpecies(side)) {
    const coefficient = /^(\d+)\s*/.exec(part);
    const times = coefficient ? Number(coefficient[1]) : 1;
    const species = readSpecies(part.slice(coefficient ? coefficient[0].length : 0).trim());
    addCounts(total.atoms, species.atoms, times);
    total.charge += species.charge * times;
  }
  return total;
}

export type ReactionVerdict = 'pass' | 'fail' | 'unverifiable';

/** V9 for one line; null when the line is not a reaction. */
export function checkReactionBalance(latex: string): ReactionVerdict | null {
  if (!ARROW.test(latex)) return null;
  const sides = latex.split(ARROW);
  if (sides.length !== 2) return 'unverifiable';
  try {
    const left = readSide(sides[0]!);
    const right = readSide(sides[1]!);
    const elements = new Set([...left.atoms.keys(), ...right.atoms.keys()]);
    const balanced =
      left.charge === right.charge &&
      [...elements].every(
        (element) => (left.atoms.get(element) ?? 0) === (right.atoms.get(element) ?? 0),
      );
    return balanced ? 'pass' : 'fail';
  } catch {
    return 'unverifiable';
  }
}

export function reactionFindings(phase: BoardPhase): BoardFinding[] {
  const failed: string[] = [];
  const unread: string[] = [];
  for (const item of phase.items.filter(isLatex)) {
    const verdict = checkReactionBalance(item.action.latex);
    if (verdict === 'fail') failed.push(item.id);
    else if (verdict === 'unverifiable') unread.push(item.id);
  }
  const findings: BoardFinding[] = [];
  if (failed.length > 0) findings.push(finding('WB_REACTION_UNBALANCED', 'fail', failed));
  if (unread.length > 0) findings.push(finding('WB_REACTION_UNREAD', 'unverifiable', unread));
  return findings;
}
