/**
 * DG4-WP1 V5 numeric chain, V6 transformation equivalence and the DG4-WP5-T3 transform
 * kind rules (GTP; DG4 TE-J prep §1.2 table, §1.2.4, §3.4), all through the shared
 * deterministic evaluator (`lib/math-evaluator`, DG5-WP3; condition 6).
 *
 * "Not applicable" is never a finding: a line the evaluator cannot read (incomplete, a
 * reaction, a coordinate pair), a single equation with free variables, or a pair that does
 * not share a variable gives nothing. Only a decided disagreement fails; an undecidable
 * step is `unverifiable`.
 *
 * V6 refinement (run log R-205): a pair whose second line is the solved form `v = number`
 * while the first has other free variables is a substitution instruction, not a step.
 */
import {
  checkChain,
  compareParsedEquations,
  compareParsedExpressions,
  parseMath,
  type Comparison,
  type MathNode,
  type ParseResult,
} from '@/lib/math-evaluator';

import { equationCandidatesOf, type EquationCandidate } from './source-equations';
import { isIncompleteBoardTex } from './tex-check';
import {
  finding,
  isLatex,
  isLine,
  isShape,
  isText,
  isTransform,
  type BoardFinding,
  type BoardItem,
  type BoardPhase,
  type BoardTransformAction,
  type BoardValidationContext,
} from './types';

type Parsed = Extract<ParseResult, { ok: true }>;
type Rel = Extract<MathNode, { t: 'rel' }>;

/** The board safe zone (guard `SAFE`): x 20–980, y 20–542. */
export const SAFE = { left: 20, top: 20, right: 980, bottom: 542 } as const;

function parsedLine(latex: string): Parsed | null {
  if (isIncompleteBoardTex(latex)) return null;
  const parsed = parseMath(latex, 'board_tex');
  return parsed.ok ? parsed : null;
}

/** V5 over every board latex line (drawings and transform results). */
export function chainFindings(phase: BoardPhase): BoardFinding[] {
  const byCode = new Map<string, string[]>();
  for (const item of phase.items) {
    const latex = isLatex(item)
      ? item.action.latex
      : isTransform(item) && typeof item.action.latex === 'string'
        ? item.action.latex
        : null;
    if (latex === null || !parsedLine(latex)) continue;
    const result = checkChain(latex);
    if (result.verdict !== 'fail') continue;
    const code =
      result.code === 'UNITS'
        ? 'WB_CHAIN_UNITS'
        : result.code === 'APPROX'
          ? 'WB_APPROX_OUT_OF_TOLERANCE'
          : 'WB_CHAIN_VALUE';
    byCode.set(code, [...(byCode.get(code) ?? []), item.id]);
  }
  return [...byCode].map(([code, ids]) => finding(code, 'fail', ids));
}

const singleSymbol = (node: MathNode): string | null => (node.t === 'var' ? node.name : null);

function solvedSubstitution(prev: Parsed, next: Parsed): boolean {
  const rel = next.ast as Rel;
  const [left, right] = rel.members;
  const solved =
    (left?.t === 'var' && right && next.variables.length === 1) ||
    (right?.t === 'var' && left && next.variables.length === 1);
  return solved === true && prev.variables.some((name) => !next.variables.includes(name));
}

export type StepPair =
  | {
      status: 'skipped';
      reason: 'UNREADABLE' | 'NOT_EQUATION' | 'NO_SHARED_VARIABLE' | 'SUBSTITUTION';
    }
  | { status: 'compared'; comparison: Comparison };

/** The V6 rule for one pair of consecutive board lines (also the WP5-T2 spike's rule). */
export function compareStepPair(prevLatex: string, nextLatex: string): StepPair {
  const prev = parsedLine(prevLatex);
  const next = parsedLine(nextLatex);
  if (!prev || !next) return { status: 'skipped', reason: 'UNREADABLE' };
  if (prev.kind !== 'equation' || next.kind !== 'equation')
    return { status: 'skipped', reason: 'NOT_EQUATION' };
  if (!prev.variables.some((name) => next.variables.includes(name)))
    return { status: 'skipped', reason: 'NO_SHARED_VARIABLE' };
  if (solvedSubstitution(prev, next)) return { status: 'skipped', reason: 'SUBSTITUTION' };
  return { status: 'compared', comparison: compareParsedEquations(prev, next) };
}

/** V6: consecutive single equations sharing a variable, and board formulas vs source formulas. */
export function equivalenceFindings(
  phase: BoardPhase,
  ctx: BoardValidationContext,
): BoardFinding[] {
  const findings: BoardFinding[] = [];
  const latexItems = phase.items.filter(isLatex);
  const lines = latexItems.map((item) => ({ item, parsed: parsedLine(item.action.latex) }));

  const notEquivalent: string[] = [];
  const unverified: string[] = [];
  for (let k = 1; k < latexItems.length; k += 1) {
    const pair = compareStepPair(latexItems[k - 1]!.action.latex, latexItems[k]!.action.latex);
    if (pair.status !== 'compared') continue;
    if (pair.comparison.verdict === 'not_equivalent') notEquivalent.push(latexItems[k]!.id);
    else if (pair.comparison.verdict === 'unverifiable') unverified.push(latexItems[k]!.id);
  }
  if (notEquivalent.length > 0)
    findings.push(finding('WB_STEP_NOT_EQUIVALENT', 'fail', notEquivalent));
  if (unverified.length > 0)
    findings.push(finding('WB_STEP_UNVERIFIED', 'unverifiable', unverified));

  if (ctx.formulaCandidates === true) {
    // The checked board (owner, 7 Dec 2026): the candidate table of `formulaDecisions`.
    const byCode = new Map<string, { verdict: 'fail' | 'unverifiable'; ids: string[] }>();
    for (const decision of formulaDecisions(phase, ctx)) {
      const verdict = FORMULA_VERDICTS[decision.decision];
      if (!verdict) continue;
      const known = byCode.get(verdict.code) ?? { verdict: verdict.verdict, ids: [] };
      known.ids.push(decision.id);
      byCode.set(verdict.code, known);
    }
    for (const [code, entry] of byCode) findings.push(finding(code, entry.verdict, entry.ids));
    return findings;
  }

  // A board formula `S = …` against a source formula with the same LHS symbol and the same
  // free variables on the right.
  const sources = [...ctx.sourceTexts, ...(ctx.canvasLines ?? [])]
    .map((text) => {
      const parsed = parseMath(text, 'board_tex');
      return parsed.ok ? parsed : null;
    })
    .filter((parsed): parsed is Parsed => parsed?.kind === 'equation');
  const offSource: string[] = [];
  for (const { item, parsed } of lines) {
    if (parsed?.kind !== 'equation') continue;
    const rel = parsed.ast as Rel;
    const symbol = singleSymbol(rel.members[0]!);
    if (!symbol) continue;
    const rhs = rhsOf(parsed);
    for (const source of sources) {
      const sourceRel = source.ast as Rel;
      if (singleSymbol(sourceRel.members[0]!) !== symbol) continue;
      const sourceRhs = rhsOf(source);
      if (sourceRhs.variables.join() !== rhs.variables.join()) continue;
      if (compareParsedExpressions(rhs, sourceRhs).verdict === 'not_equivalent') {
        offSource.push(item.id);
        break;
      }
    }
  }
  if (offSource.length > 0) findings.push(finding('WB_FORMULA_NOT_SOURCE', 'fail', offSource));
  return findings;
}

/**
 * The board-formula rule of the checked board (owner, 7 Dec 2026: math 214 lost five good
 * boards to "formula differs from the book").
 *
 * A board equation with ONE symbol on the left and variables V on the right is compared
 * only with candidates of the same symbol and the same V. TRUSTED candidates are the
 * equations of the slide's own source units (`ctx.trustedSourceTexts`, else
 * `ctx.sourceTexts`); the slide's canvas lines come from the same model as the board and
 * are never proof.
 *
 * | Situation                                                         | Decision         |
 * | ----------------------------------------------------------------- | ---------------- |
 * | right side has no variable (`m = 2`): a computed instance         | `instance`       |
 * | equivalent to ANY trusted candidate                               | `match`          |
 * | ONE trusted GENERAL formula (2+ variables on the right), board is | `not-source`     |
 * |   not that one                                                    |                  |
 * | ONE trusted equation with one variable (an instance), board is    | `unmatched`      |
 * |   not that one                                                    |                  |
 * | trusted candidates are ONE formula, the comparison is undecidable | `unmatched`      |
 * | trusted candidates are several different equations, none matches  | `unmatched`      |
 * | no trusted candidate; equivalent to a canvas candidate            | `slide-match`    |
 * | no trusted candidate; canvas candidates exist, none matches       | `slide-mismatch` |
 * | nothing to compare with                                           | `none`           |
 *
 * `not-source` is the only failure (`WB_FORMULA_NOT_SOURCE`); it carries the book's own
 * LaTeX (`trustedLatex`), the one unambiguous correction. `unmatched`
 * (`WB_FORMULA_UNMATCHED`) and `slide-mismatch` (`WB_FORMULA_SLIDE_MISMATCH`) are
 * unverifiable: the board is kept and flagged. An `instance` is never judged here: its
 * arithmetic is the chain rule's and the step rule's, and a book prints a different value
 * of the same symbol in every example, so a difference proves nothing.
 */
export type FormulaDecisionKind =
  | 'instance'
  | 'match'
  | 'not-source'
  | 'unmatched'
  | 'slide-match'
  | 'slide-mismatch'
  | 'none';

export interface FormulaDecision {
  /** The board drawing (`BoardItem.id`). */
  id: string;
  decision: FormulaDecisionKind;
  /** `not-source` only: the book's formula as board TeX. */
  trustedLatex?: string;
}

const FORMULA_VERDICTS: Readonly<
  Partial<Record<FormulaDecisionKind, { code: string; verdict: 'fail' | 'unverifiable' }>>
> = {
  'not-source': { code: 'WB_FORMULA_NOT_SOURCE', verdict: 'fail' },
  unmatched: { code: 'WB_FORMULA_UNMATCHED', verdict: 'unverifiable' },
  'slide-mismatch': { code: 'WB_FORMULA_SLIDE_MISMATCH', verdict: 'unverifiable' },
};

interface SignedCandidate {
  latex: string;
  rhs: Parsed;
}

const signatureOf = (symbol: string, rhs: Parsed): string =>
  `${symbol}|${[...rhs.variables].sort().join(',')}`;

/** Candidates with one symbol on the left and a variable on the right, by signature. */
function signedCandidates(
  candidates: readonly EquationCandidate[],
): Map<string, SignedCandidate[]> {
  const bySignature = new Map<string, SignedCandidate[]>();
  for (const candidate of candidates) {
    const symbol = singleSymbol((candidate.parsed.ast as Rel).members[0]!);
    if (!symbol) continue;
    const rhs = rhsOf(candidate.parsed);
    if (rhs.variables.length === 0) continue;
    const key = signatureOf(symbol, rhs);
    bySignature.set(key, [...(bySignature.get(key) ?? []), { latex: candidate.latex, rhs }]);
  }
  return bySignature;
}

/** The decision of the board-formula rule for every latex drawing it applies to. */
export function formulaDecisions(
  phase: BoardPhase,
  ctx: BoardValidationContext,
): FormulaDecision[] {
  const trusted = signedCandidates(equationCandidatesOf(ctx.trustedSourceTexts ?? ctx.sourceTexts));
  const canvas = signedCandidates(equationCandidatesOf(ctx.canvasLines ?? []));
  const decisions: FormulaDecision[] = [];
  for (const item of phase.items.filter(isLatex)) {
    const parsed = parsedLine(item.action.latex);
    if (parsed?.kind !== 'equation') continue;
    const symbol = singleSymbol((parsed.ast as Rel).members[0]!);
    if (!symbol) continue;
    const rhs = rhsOf(parsed);
    if (rhs.variables.length === 0) {
      decisions.push({ id: item.id, decision: 'instance' });
      continue;
    }
    const key = signatureOf(symbol, rhs);
    const verdictWith = (candidate: SignedCandidate) =>
      compareParsedExpressions(rhs, candidate.rhs).verdict;
    const books = trusted.get(key) ?? [];
    if (books.length > 0) {
      const verdicts = books.map(verdictWith);
      if (verdicts.includes('equivalent')) {
        decisions.push({ id: item.id, decision: 'match' });
        continue;
      }
      const oneFormula = books.every(
        (candidate) =>
          candidate === books[0] ||
          compareParsedExpressions(books[0]!.rhs, candidate.rhs).verdict === 'equivalent',
      );
      // Math 214 real build (8 Dec 2026, slide 22): the book gave ONE line `y = -3/4 x + 3`
      // and the board's answer was the parallel line `y = -3/4 x + 15/4`, a different and
      // correct equation. With one variable on the right, an equation is an instance (a
      // given line, a cost rule), so a difference is never a contradiction. Only a general
      // formula (two or more variables on the right: `m = (y_2 - y_1)/(x_2 - x_1)`,
      // `y = mx + b`) names one relation that a different board formula contradicts.
      const generalFormula = rhs.variables.length >= 2;
      if (
        generalFormula &&
        oneFormula &&
        verdicts.every((verdict) => verdict === 'not_equivalent')
      ) {
        decisions.push({ id: item.id, decision: 'not-source', trustedLatex: books[0]!.latex });
      } else {
        decisions.push({ id: item.id, decision: 'unmatched' });
      }
      continue;
    }
    const slides = canvas.get(key) ?? [];
    if (slides.length === 0) decisions.push({ id: item.id, decision: 'none' });
    else if (slides.some((candidate) => verdictWith(candidate) === 'equivalent'))
      decisions.push({ id: item.id, decision: 'slide-match' });
    else decisions.push({ id: item.id, decision: 'slide-mismatch' });
  }
  return decisions;
}

function rhsOf(parsed: Parsed): Parsed {
  const rhs = (parsed.ast as Rel).members[1]!;
  const variables = new Set<string>();
  const walk = (node: MathNode): void => {
    if (node.t === 'var') variables.add(node.name);
    else if (node.t === 'neg' || node.t === 'sqrt' || node.t === 'pct') walk(node.a);
    else if (node.t === 'bin') {
      walk(node.a);
      walk(node.b);
    }
  };
  walk(rhs);
  return {
    ok: true,
    kind: 'expression',
    ast: rhs,
    variables: parsed.variables.filter((name) => variables.has(name)),
  };
}

/** A `wb_transform` result checked against its target, per kind (prep §3.4). */
export function checkTransform(
  target: BoardItem | undefined,
  transform: BoardTransformAction,
): { code: string; verdict: 'fail' | 'unverifiable' } | null {
  if (!target) return { code: 'WB_REF_UNKNOWN', verdict: 'fail' };
  const kind = transform.kind;
  if (kind === 'geometric') {
    if (!isLine(target) && !(isShape(target) && target.action.shape === 'circle'))
      return { code: 'WB_TRANSFORM_TARGET_KIND', verdict: 'fail' };
    const dx = transform.dx ?? 0;
    const dy = transform.dy ?? 0;
    if (!Number.isFinite(dx) || !Number.isFinite(dy))
      return { code: 'WB_TRANSFORM_GEOMETRY', verdict: 'fail' };
    const xs = isLine(target)
      ? [target.action.startX + dx, target.action.endX + dx]
      : [target.action.x + dx, target.action.x + target.action.width + dx];
    const ys = isLine(target)
      ? [target.action.startY + dy, target.action.endY + dy]
      : [target.action.y + dy, target.action.y + target.action.height + dy];
    const inside =
      xs.every((x) => x >= SAFE.left && x <= SAFE.right) &&
      ys.every((y) => y >= SAFE.top && y <= SAFE.bottom);
    return inside ? null : { code: 'WB_TRANSFORM_GEOMETRY', verdict: 'fail' };
  }
  if (kind !== 'equivalence' && kind !== 'approximation' && kind !== 'representation')
    return { code: 'WB_TRANSFORM_TARGET_KIND', verdict: 'fail' };

  if (kind === 'representation' && isText(target)) {
    // A text result is not numeric: nothing to compare deterministically.
    return { code: 'WB_TRANSFORM_UNVERIFIED', verdict: 'unverifiable' };
  }
  if (!isLatex(target)) return { code: 'WB_TRANSFORM_TARGET_KIND', verdict: 'fail' };
  const result = typeof transform.latex === 'string' ? transform.latex : '';
  if (isIncompleteBoardTex(result)) return { code: 'WB_TEX_INCOMPLETE', verdict: 'fail' };
  const before = parseMath(target.action.latex, 'board_tex');
  const after = parseMath(result, 'board_tex');
  if (!before.ok || !after.ok) return { code: 'WB_TRANSFORM_UNVERIFIED', verdict: 'unverifiable' };

  if (kind === 'approximation') {
    const chain = checkChain(`${target.action.latex} \\approx ${result}`);
    if (chain.verdict === 'fail') return { code: 'WB_APPROX_OUT_OF_TOLERANCE', verdict: 'fail' };
    return chain.verdict === 'pass'
      ? null
      : { code: 'WB_TRANSFORM_UNVERIFIED', verdict: 'unverifiable' };
  }
  if (kind === 'representation' && (before.variables.length > 0 || after.variables.length > 0))
    return { code: 'WB_TRANSFORM_UNVERIFIED', verdict: 'unverifiable' };
  const comparison =
    before.kind === 'equation' && after.kind === 'equation'
      ? compareParsedEquations(before, after)
      : before.kind === 'expression' && after.kind === 'expression'
        ? compareParsedExpressions(before, after)
        : null;
  if (!comparison || comparison.verdict === 'unverifiable')
    return { code: 'WB_TRANSFORM_UNVERIFIED', verdict: 'unverifiable' };
  return comparison.verdict === 'not_equivalent'
    ? { code: 'WB_TRANSFORM_NOT_EQUIVALENT', verdict: 'fail' }
    : null;
}

/**
 * Apply one `wb_transform` onto its current target state so chained transformations in
 * the same phase are validated against the composed state runtime builds (GTP V1.1 P6 /
 * GT-10a, audit V1.1-V02).
 */
export function applyTransformState(target: BoardItem, transform: BoardTransformAction): BoardItem {
  if (transform.kind === 'geometric') {
    const dx = Number.isFinite(transform.dx) ? (transform.dx ?? 0) : 0;
    const dy = Number.isFinite(transform.dy) ? (transform.dy ?? 0) : 0;
    if (isLine(target)) {
      return {
        ...target,
        action: {
          ...target.action,
          startX: target.action.startX + dx,
          startY: target.action.startY + dy,
          endX: target.action.endX + dx,
          endY: target.action.endY + dy,
        },
      };
    }
    if (isShape(target)) {
      return {
        ...target,
        action: {
          ...target.action,
          x: target.action.x + dx,
          y: target.action.y + dy,
        },
      };
    }
    return target;
  }
  if (isLatex(target) && typeof transform.latex === 'string') {
    return {
      ...target,
      action: { ...target.action, latex: transform.latex },
    };
  }
  if (isText(target) && typeof transform.content === 'string') {
    return {
      ...target,
      action: { ...target.action, content: transform.content },
    };
  }
  return target;
}

/**
 * The transform rules over a phase: each transform's target is the current accumulated
 * state of its earlier drawing (including prior transforms and deletions), matching
 * runtime composition (`ActionEngine.executeWbTransform`).
 */
export function transformFindings(phase: BoardPhase): BoardFinding[] {
  const findings: BoardFinding[] = [];
  const live = new Map<string, BoardItem>();
  for (const item of phase.items) {
    if (item.action.type === 'wb_delete') {
      const targetId = (item.action as { elementId?: unknown }).elementId;
      if (typeof targetId === 'string' && targetId) live.delete(targetId);
      continue;
    }
    if (!isTransform(item)) {
      live.set(item.id, item);
      continue;
    }
    const targetId = item.action.elementId;
    const target = live.get(targetId);
    const result = checkTransform(target, item.action);
    if (result) findings.push(finding(result.code, result.verdict, [item.id]));
    if (target) {
      live.set(targetId, applyTransformState(target, item.action));
    }
  }
  return findings;
}
