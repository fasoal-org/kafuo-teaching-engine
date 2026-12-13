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
import {
  BOARD_ELEMENT_ID,
  BOARD_GROUP_DRAWING_TYPES,
  boardGroupIdOf,
  isBoardConnector,
  type BoardOperation,
} from '@openmaic/dsl';

import { graphFindings, type GraphFrame } from './board-graph';
import { layoutFindings } from './board-layout';
import { chainFindings, equivalenceFindings, transformFindings } from './board-math';
import { notationFindings, unitFindings } from './board-notation';
import { reactionFindings } from './reaction-balance';
import { isIncompleteBoardTex } from './tex-check';
import {
  boardErasedWith,
  boardPhases,
  finding,
  isExpandablePhase,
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

/**
 * Owner, 8 Dec 2026 (responsibility separation, g5.v16): what a board TEACHES — whether a
 * formula, a calculation, a derivation step, a final answer, a unit, a symbol or a reaction
 * is right or matches the book — belongs to the Academic Checker (the package review reads
 * the board in its `LECTURE BOARD` section). These are the validator codes of that kind;
 * with `ctx.boardCheckerOnly` their rules do not run.
 */
export const ACADEMIC_BOARD_CODES: ReadonlySet<string> = new Set([
  'WB_NOTATION_SYMBOL_NOT_IN_SOURCE',
  'WB_NOTATION_UNVERIFIED',
  'WB_NOTATION_ARABIC_VARIABLE',
  'WB_UNIT_NOT_IN_SOURCE',
  'WB_CHAIN_VALUE',
  'WB_CHAIN_UNITS',
  'WB_APPROX_OUT_OF_TOLERANCE',
  'WB_STEP_NOT_EQUIVALENT',
  'WB_STEP_UNVERIFIED',
  'WB_FORMULA_NOT_SOURCE',
  'WB_TRANSFORM_UNVERIFIED',
  'WB_TRANSFORM_NOT_EQUIVALENT',
  'WB_REACTION_UNBALANCED',
  'WB_REACTION_UNREAD',
]);

/**
 * What the Whiteboard Checker keeps: whether a drawing can be drawn and read (a complete
 * formula, a transform the player can apply), where it sits (overlap, size, contrast,
 * direction), and the geometry of a graph or a comparison (frame, axes, scale, points).
 * On a board that is not in the legacy format it also keeps what covers what
 * (`WB_LAYOUT_OCCLUSION`), whether a reference names a drawing that is on the board
 * (`WB_REFER_TARGET_INVALID`) and whether the stored group ids are whole
 * (`WB_GROUP_INVALID`).
 */
export const BOARD_CHECKER_CODES: ReadonlySet<string> = new Set([
  'WB_TEX_INCOMPLETE',
  'WB_REF_UNKNOWN',
  'WB_TRANSFORM_TARGET_KIND',
  'WB_TRANSFORM_GEOMETRY',
  'WB_LAYOUT_OVERLAP',
  'WB_LAYOUT_TOO_SMALL',
  'WB_LAYOUT_CONTRAST',
  'WB_TEXT_MIXED_DIRECTION',
  'WB_LAYOUT_OCCLUSION',
  'WB_REFER_TARGET_INVALID',
  'WB_GROUP_INVALID',
]);
const BOARD_CHECKER_PREFIXES = ['WB_GRAPH_', 'WB_COMPARE_', 'WB_DIAGRAM_'] as const;

/** Whether a validator code is the Whiteboard Checker's (never an academic one). */
export const isBoardCheckerCode = (code: string): boolean =>
  BOARD_CHECKER_CODES.has(code) || BOARD_CHECKER_PREFIXES.some((prefix) => code.startsWith(prefix));

/** V1b over the whole latex lines of a phase (never a formation prefix, D4-9). */
function completenessFindings(phase: BoardPhase): BoardFinding[] {
  const incomplete = phase.items
    .filter(isLatex)
    .filter((item) => isIncompleteBoardTex(item.action.latex))
    .map((item) => item.id);
  return incomplete.length > 0 ? [finding('WB_TEX_INCOMPLETE', 'fail', incomplete)] : [];
}

/** How a stored board action is named in a finding: a drawing by its stored id. */
function storedIdOf(operation: BoardOperation, position: number): string {
  const type = String(operation.type);
  const named = operation.elementId;
  if (type.startsWith('wb_draw_') && typeof named === 'string' && named) return named;
  return typeof operation.id === 'string' && operation.id ? operation.id : `#${position}`;
}

/**
 * References, on a phase that is not in the legacy format: a stored `wb_refer` names
 * drawings that are on the board at the reference's own position in stored order. An empty
 * or malformed list, a malformed id, a drawing stored later, an erased drawing and a
 * connector erased with it are all flagged. A drawing is named by its id; a reference with
 * no usable id is named by its own.
 */
function referenceFindings(phase: BoardPhase): BoardFinding[] {
  if (!isExpandablePhase(phase)) return [];
  const live = new Set<string>();
  const connectors = new Map<string, { id: string; from: string; to: string }>();
  const invalid: string[] = [];
  for (const { position, action } of phase.operations) {
    const operation = action as unknown as BoardOperation;
    const type = String(operation.type);
    if (type === 'wb_delete') {
      const target = operation.elementId;
      if (typeof target !== 'string' || !live.has(target)) continue;
      for (const gone of boardErasedWith(target, connectors.values())) {
        live.delete(gone);
        connectors.delete(gone);
      }
      continue;
    }
    if (type === 'wb_refer') {
      const own = storedIdOf(operation, position);
      const ids = operation.elementIds;
      if (!Array.isArray(ids) || ids.length === 0) {
        invalid.push(own);
        continue;
      }
      for (const id of ids) {
        if (typeof id === 'string' && BOARD_ELEMENT_ID.test(id) && live.has(id)) continue;
        invalid.push(typeof id === 'string' && id ? id : own);
      }
      continue;
    }
    if (!type.startsWith('wb_draw_')) continue;
    const id = operation.elementId;
    if (typeof id !== 'string' || id === '') continue;
    live.add(id);
    if (isBoardConnector(operation)) {
      connectors.set(id, { id, from: String(operation.from), to: String(operation.to) });
    }
  }
  return invalid.length > 0
    ? [finding('WB_REFER_TARGET_INVALID', 'fail', [...new Set(invalid)])]
    : [];
}

/**
 * Group identifiers: a phase whose new-format input is not whole (`mixed`). Named: every
 * drawing without a valid group id and every other operation that carries one; with
 * neither, the references of a phase that holds no grouped drawing. The board is still
 * checked under the expandable rules, and such a drawing is a group of one.
 */
function groupFindings(phase: BoardPhase): BoardFinding[] {
  if (!isExpandablePhase(phase) || phase.format !== 'mixed') return [];
  const offenders: string[] = [];
  const references: string[] = [];
  for (const { position, action } of phase.operations) {
    const operation = action as unknown as BoardOperation;
    const type = String(operation.type);
    if (type === 'wb_refer') references.push(storedIdOf(operation, position));
    if (BOARD_GROUP_DRAWING_TYPES.includes(type)) {
      if (boardGroupIdOf(operation) === null) offenders.push(storedIdOf(operation, position));
    } else if (operation.groupId !== undefined) {
      offenders.push(storedIdOf(operation, position));
    }
  }
  return [
    finding('WB_GROUP_INVALID', 'fail', [
      ...new Set(offenders.length > 0 ? offenders : references),
    ]),
  ];
}

/** Merge findings of the same code and verdict across phases. */
function merge(findings: readonly BoardFinding[]): BoardFinding[] {
  const byKey = new Map<string, BoardFinding>();
  for (const item of findings) {
    const key = `${item.code}|${item.verdict}`;
    const known = byKey.get(key);
    if (known) {
      known.drawingIds = [...new Set([...known.drawingIds, ...item.drawingIds])];
      // The pairs of an occlusion finding are kept one by one.
      if (item.pairs) known.pairs = [...(known.pairs ?? []), ...item.pairs];
    } else {
      byKey.set(key, {
        ...item,
        drawingIds: [...item.drawingIds],
        ...(item.pairs ? { pairs: [...item.pairs] } : {}),
      });
    }
  }
  return [...byKey.values()];
}

export function validateBoardActions(
  actions: readonly BoardActionInput[],
  ctx: BoardValidationContext,
): BoardValidation {
  const findings: BoardFinding[] = [];
  const frames: GraphFrame[] = [];
  // The checked board (g5.v16): the academic rules do not run, and a transform is judged
  // only on whether the player can apply it. Every pinned run keeps every rule.
  const academic = ctx.boardCheckerOnly !== true;
  for (const phase of boardPhases(actions)) {
    findings.push(
      ...completenessFindings(phase),
      ...(academic
        ? [
            ...notationFindings(phase, ctx),
            ...unitFindings(phase, ctx),
            ...chainFindings(phase),
            ...equivalenceFindings(phase, ctx),
          ]
        : []),
      ...transformFindings(phase).filter((item) => academic || isBoardCheckerCode(item.code)),
      ...layoutFindings(phase, {
        cursor: ctx.cursorLayout === true,
        material: ctx.materialOverlap === true,
      }),
      ...(academic ? reactionFindings(phase) : []),
      // The reference rule and the group rule: nothing on a legacy-format phase.
      ...referenceFindings(phase),
      ...groupFindings(phase),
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
