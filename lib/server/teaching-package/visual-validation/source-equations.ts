/**
 * Equation candidates read out of book or slide text (owner, 7 Dec 2026: math 214).
 *
 * A source unit is Arabic prose with its equations on their own lines or inside a line,
 * as bare LaTeX with `\text{…}`, `\quad`, `\left(` and the like. Passed whole to the
 * evaluator it never parses, so the book was in practice never compared with the board.
 * This helper reads each line, drops what is not math (`\text{…}`, spacing commands,
 * Arabic words and the punctuation around them), splits a comma list (`b = 3, m = 2`) and
 * an equality chain (`m = A = B` → `m = A`, `m = B`), and keeps every piece the board
 * evaluator reads as ONE equation. Nothing is guessed: a piece that does not parse is
 * dropped.
 *
 * Pure; no I/O; the returned LaTeX always passes the board TeX grammar.
 */
import { parseMath, type ParseResult } from '@/lib/math-evaluator';

type Parsed = Extract<ParseResult, { ok: true }>;

export interface EquationCandidate {
  /** The equation as cleaned board TeX (`a = b`). */
  latex: string;
  parsed: Parsed;
}

/** A private separator: never part of a formula. */
const CUT = '\u0001';
const ARABIC_RUN = /[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]+/g;
const ARABIC_INDIC = '٠١٢٣٤٥٦٧٨٩';
const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const MAX_LINE = 2000;
const MAX_CANDIDATES = 200;

function withoutTextGroups(line: string): string {
  // `\text{…}` and its siblings hold words, never math: a cut between two formulas.
  let out = line;
  for (let pass = 0; pass < 4; pass += 1) {
    const next = out.replace(/\\(?:text|textrm|textbf|textit|mbox|hbox)\s*\{[^{}]*\}/g, CUT);
    if (next === out) break;
    out = next;
  }
  return out;
}

/** One line with its non-math dropped and its aliases written as the board grammar reads them. */
function cleanedLine(line: string): string {
  let out = line.slice(0, MAX_LINE);
  out = out.replace(/[٠-٩]/g, (digit) => String(ARABIC_INDIC.indexOf(digit)));
  out = out.replace(/[۰-۹]/g, (digit) => String(PERSIAN_DIGITS.indexOf(digit)));
  out = out.replace(/٫/g, '.');
  out = withoutTextGroups(out);
  out = out
    .replace(/\$\$?|\\\(|\\\)|\\\[|\\\]/g, CUT)
    .replace(/\\(?:qquad|quad)(?![A-Za-z])/g, CUT)
    .replace(/\\(?:displaystyle|textstyle|limits)(?![A-Za-z])/g, ' ')
    .replace(/\\[,;:!]|\\ |~/g, ' ')
    .replace(/\\(?:left|right|big|Big|bigg|Bigg)(?![A-Za-z])/g, '')
    .replace(/\\[dt]frac(?![A-Za-z])/g, '\\frac')
    .replace(/\\leq(?![A-Za-z])/g, '\\le')
    .replace(/\\geq(?![A-Za-z])/g, '\\ge')
    .replace(/\\neq(?![A-Za-z])/g, '\\ne')
    .replace(/[−–]/g, '-')
    .replace(/×/g, '\\times ')
    .replace(/÷/g, '\\div ')
    .replace(/[·⋅]/g, '\\cdot ')
    .replace(/[‎‏‪-‮⁦-⁩]/g, '');
  // Arabic words, with the Arabic punctuation inside the same block, are prose.
  out = out.replace(ARABIC_RUN, CUT);
  return out.replace(/[:;]/g, CUT);
}

/** Split at `separator` outside every `{}`, `()` and `[]`. */
function topLevelParts(fragment: string, separator: ',' | '='): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < fragment.length; i += 1) {
    const c = fragment[i]!;
    if ('{(['.includes(c)) depth += 1;
    else if ('})]'.includes(c)) depth = Math.max(0, depth - 1);
    else if (c === separator && depth === 0) {
      parts.push(fragment.slice(from, i));
      from = i + 1;
    }
  }
  parts.push(fragment.slice(from));
  return parts;
}

const trimmed = (piece: string): string =>
  piece
    .replace(/\s+/g, ' ')
    .replace(/^[\s.,]+/, '')
    .replace(/[\s.,]+$/, '');

function equationOf(latex: string): EquationCandidate | null {
  if (latex.length === 0 || latex.length > 160) return null;
  const parsed = parseMath(latex, 'board_tex');
  return parsed.ok && parsed.kind === 'equation' ? { latex, parsed } : null;
}

/** The equations of one cleaned piece: itself, or the links of an `=` chain. */
function equationsOfPiece(piece: string): EquationCandidate[] {
  const members = topLevelParts(piece, '=').map(trimmed);
  if (members.length < 2 || members.some((member) => member === '')) return [];
  if (members.length === 2) {
    const single = equationOf(`${members[0]} = ${members[1]}`);
    return single ? [single] : [];
  }
  // `m = A = B = C`: the first member equals each later one (read link by link, so the
  // grammar's 160-character limit never hides the book's formula in a long chain).
  const out: EquationCandidate[] = [];
  for (let k = 1; k < members.length; k += 1) {
    const link = equationOf(`${members[0]} = ${members[k]}`);
    if (link) out.push(link);
  }
  return out;
}

/**
 * Every equation a text holds, in reading order, without repeats. `text` may be a whole
 * source unit (several lines of prose and math) or one slide line.
 */
export function extractEquationCandidates(text: string): EquationCandidate[] {
  const seen = new Set<string>();
  const out: EquationCandidate[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.includes('=')) continue;
    for (const fragment of cleanedLine(line).split(CUT)) {
      if (!fragment.includes('=')) continue;
      const parts = topLevelParts(fragment, ',');
      // A comma list is split only when every part is an equation of its own.
      const pieces =
        parts.length > 1 && parts.every((part) => part.includes('=')) ? parts : [fragment];
      for (const piece of pieces) {
        for (const candidate of equationsOfPiece(piece)) {
          if (seen.has(candidate.latex)) continue;
          seen.add(candidate.latex);
          out.push(candidate);
          if (out.length >= MAX_CANDIDATES) return out;
        }
      }
    }
  }
  return out;
}

/** {@link extractEquationCandidates} over several texts, without repeats. */
export function equationCandidatesOf(texts: readonly string[]): EquationCandidate[] {
  const seen = new Set<string>();
  const out: EquationCandidate[] = [];
  for (const text of texts) {
    for (const candidate of extractEquationCandidates(text)) {
      if (seen.has(candidate.latex)) continue;
      seen.add(candidate.latex);
      out.push(candidate);
      if (out.length >= MAX_CANDIDATES) return out;
    }
  }
  return out;
}
