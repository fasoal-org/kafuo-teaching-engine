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

/**
 * A `wb_transform` result checked against its target, per kind (prep §3.4).
 *
 * `options.unboundedBelow` (a phase that is not in the legacy format): the board has no
 * bottom bound, so a move may end at any `y` at or below the top bound. The horizontal
 * bounds and the top bound stay.
 */
export function checkTransform(
  target: BoardItem | undefined,
  transform: BoardTransformAction,
  options: { unboundedBelow?: boolean } = {},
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
      ys.every((y) => y >= SAFE.top && (options.unboundedBelow === true || y <= SAFE.bottom));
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
    const result = checkTransform(target, item.action, {
      unboundedBelow: phase.format !== undefined,
    });
    if (result) findings.push(finding(result.code, result.verdict, [item.id]));
    if (target) {
      live.set(targetId, applyTransformState(target, item.action));
    }
  }
  return findings;
}
