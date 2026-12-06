/**
 * `validateBoardActions` — the DG4-WP1 deterministic board validators V1b–V11 composed
 * over one action list (GTP; DG4 TE-J prep §1.2, §6 B-3).
 *
 * Input: plain DSL actions (a guarded list with `wb_open`/`wb_close`, or a model list),
 * plus the source texts. Output: the worst verdict, the findings (codes and drawing ids
 * only, never board text) and the inferred graph frames. V8 (answer and sacred text) is
 * the existing guide-answer guard and sacred screen — no new logic here.
 *
 * UNWIRED on staging: the TE-J validation screen (`lecture-board-validation-screen.ts`,
 * landing step L1) is its first caller; until then nothing in generation, delivery or
 * playback calls it, so no behaviour changes.
 */
import { graphFindings, type GraphFrame } from './board-graph';
import { layoutFindings } from './board-layout';
import { chainFindings, equivalenceFindings, transformFindings } from './board-math';
import { notationFindings, unitFindings } from './board-notation';
import { reactionFindings } from './reaction-balance';
import { isIncompleteBoardTex } from './tex-check';
import {
  boardPhases,
  finding,
  isLatex,
  worstVerdict,
  type BoardActionInput,
  type BoardFinding,
  type BoardPhase,
  type BoardValidationContext,
  type BoardVerdict,
} from './types';

export interface BoardValidation {
  verdict: BoardVerdict;
  findings: BoardFinding[];
  frames: GraphFrame[];
}

/** V1b over the whole latex lines of a phase (never a formation prefix, D4-9). */
function completenessFindings(phase: BoardPhase): BoardFinding[] {
  const incomplete = phase.items
    .filter(isLatex)
    .filter((item) => isIncompleteBoardTex(item.action.latex))
    .map((item) => item.id);
  return incomplete.length > 0 ? [finding('WB_TEX_INCOMPLETE', 'fail', incomplete)] : [];
}

/** Merge findings of the same code and verdict across phases. */
function merge(findings: readonly BoardFinding[]): BoardFinding[] {
  const byKey = new Map<string, BoardFinding>();
  for (const item of findings) {
    const key = `${item.code}|${item.verdict}`;
    const known = byKey.get(key);
    if (known) known.drawingIds = [...new Set([...known.drawingIds, ...item.drawingIds])];
    else byKey.set(key, { ...item, drawingIds: [...item.drawingIds] });
  }
  return [...byKey.values()];
}

export function validateBoardActions(
  actions: readonly BoardActionInput[],
  ctx: BoardValidationContext,
): BoardValidation {
  const findings: BoardFinding[] = [];
  const frames: GraphFrame[] = [];
  for (const phase of boardPhases(actions)) {
    findings.push(
      ...completenessFindings(phase),
      ...notationFindings(phase, ctx),
      ...unitFindings(phase, ctx),
      ...chainFindings(phase),
      ...equivalenceFindings(phase, ctx),
      ...transformFindings(phase),
      ...layoutFindings(phase, { cursor: ctx.cursorLayout === true }),
      ...reactionFindings(phase),
    );
    const graph = graphFindings(phase, {
      subjectCode: ctx.subjectCode,
      compareBasis: ctx.compareBasis === true,
    });
    findings.push(...graph.findings);
    frames.push(...graph.frames);
  }
  const merged = merge(findings);
  return { verdict: worstVerdict(merged), findings: merged, frames };
}
