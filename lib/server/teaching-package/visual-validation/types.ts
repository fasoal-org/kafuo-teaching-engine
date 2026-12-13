/**
 * Shared shapes of the DG4-WP1 pure board validators (GTP; DG4 TE-J prep §1.2, §6 B-3).
 *
 * The validators read plain data that exists on staging: the DSL `Action` union (identical
 * on staging and TE-J, prep G-12) plus two additive fields the TE-J landing adds, read here
 * without a DSL change: `region` on a drawing (WP5-T4) and the `wb_transform` action
 * (WP5-T3), typed locally as {@link BoardTransformAction}. No TE-J import.
 *
 * A finding carries a code and drawing ids only — never board text (prep §1.3, §5.11).
 */
import {
  boardFormatOf,
  type Action,
  type BoardFormat,
  type BoardOperation,
  type WbTransformAction,
} from '@openmaic/dsl';

export type FindingVerdict = 'fail' | 'unverifiable';
export type BoardVerdict = 'pass' | FindingVerdict;

/**
 * One material pair of `WB_LAYOUT_OCCLUSION`: the two drawings, the predicate that found
 * them and what it measured (a length inside for a stroke, a shared area for two boxes or
 * two hulls, the distance from the centre to the ink for a disc). Ids and numbers only.
 */
export interface BoardOcclusionPair {
  a: string;
  b: string;
  predicate:
    | 'stroke-box'
    | 'disc-box'
    | 'box-box'
    | 'hull-hull'
    | 'stroke-hull'
    | 'disc-hull'
    | 'connector-label';
  measure: number;
}

export interface BoardFinding {
  code: string;
  verdict: FindingVerdict;
  drawingIds: string[];
  /** `WB_LAYOUT_OCCLUSION` only: each pair with its predicate and its measure. */
  pairs?: BoardOcclusionPair[];
}

export interface BoardValidationContext {
  /** The source unit texts the generation call saw (prep §1.2.3). */
  sourceTexts: readonly string[];
  /** The slide's visible canvas lines (`canvasLines`, guide-answer-guard.ts). */
  canvasLines?: readonly string[];
  subjectCode?: string;
  /**
   * GTP V1.1 WB10: read layout overlap on the board as it stands at each cursor (the
   * g5.v16 enforce screen). Absent: the whole-phase check (every pinned run).
   */
  cursorLayout?: boolean;
  /**
   * GTP V1.1 E-review M2: a compare scale difference blocks only on a confirmed same basis
   * (the g5.v16 enforce screen). Absent: `WB_COMPARE_SCALE_MISMATCH` as before.
   */
  compareBasis?: boolean;
  /**
   * Owner, 7 Dec 2026 (the g5.v16 enforce screen only): a layout overlap counts only when
   * it is visible ({@link layoutFindings} `material`). Absent: the 100 px² area rule.
   */
  materialOverlap?: boolean;
  /**
   * Owner, 8 Dec 2026 (the g5.v16 enforce screen only): the Whiteboard Checker judges how
   * a board is drawn, laid out and rendered and the geometry of its graphs; what the board
   * teaches is the Academic Checker's. With it the academic rules do not run
   * (`ACADEMIC_BOARD_CODES`, `validate-board.ts`). Absent: every rule, for every pinned run.
   */
  boardCheckerOnly?: boolean;
}

/**
 * DG4-WP5-T3 `wb_transform`: the DSL type since GTP DG4-L6 (`@openmaic/dsl`), read
 * leniently (a model list may carry any `kind` and no id; the kind rules judge it).
 */
export type BoardTransformAction = Omit<WbTransformAction, 'id' | 'kind'> & {
  id?: string;
  kind: string;
};

export type BoardActionInput = Action | BoardTransformAction;

export type Region = 'reference' | 'work' | 'graph' | 'compare_right' | 'compare_left';
export const REGIONS: readonly Region[] = [
  'reference',
  'work',
  'graph',
  'compare_right',
  'compare_left',
];

type DrawAction<T extends Action['type']> = Extract<Action, { type: T }>;
export type LatexDrawing = DrawAction<'wb_draw_latex'>;
export type TextDrawing = DrawAction<'wb_draw_text'>;
export type LineDrawing = DrawAction<'wb_draw_line'>;
export type ShapeDrawing = DrawAction<'wb_draw_shape'>;
export type TableDrawing = DrawAction<'wb_draw_table'>;

/** One board operation in a phase, in order. */
export interface BoardItem {
  id: string;
  /** Position in the phase (0-based, board operations only). */
  index: number;
  /** Position in the action list the phases were read from (set by {@link boardPhases}). */
  position?: number;
  action: BoardActionInput;
  /** A known region; an unknown value is ignored, as the g5.v16 guard drops it. */
  region: Region | null;
}

/** One stored board action of a phase, at its position in the scene's action list. */
export interface BoardStoredOperation {
  position: number;
  action: BoardActionInput;
}

export interface BoardPhase {
  items: BoardItem[];
  /**
   * GTP V1.1 P6: item-count boundaries where a visible teaching beat (`speech`, `pause`,
   * `activity`, `discussion`) presents the board to the learner before subsequent
   * drawings or transforms occur. Used to validate graphs at intermediate teaching points.
   */
  teachingPoints?: number[];
  /**
   * The phase's format when it is not the legacy one (`boardFormatOf`, `@openmaic/dsl`):
   * `expandable` (every drawing carries a valid group id) or `mixed` (new-format input with
   * a missing, misplaced or invalid group field, or a reference with no grouped drawing).
   * Absent on a legacy-format phase, which every rule reads exactly as it always has.
   */
  format?: Exclude<BoardFormat, 'legacy'>;
  /**
   * A phase that is not in the legacy format: every stored `wb_*` action of it, a
   * reference and the control that ends it included, in stored order.
   */
  operations?: BoardStoredOperation[];
}

/** Whether the new rules of the expandable format apply to a phase (never to a legacy one). */
export const isExpandablePhase = (
  phase: BoardPhase,
): phase is BoardPhase & {
  format: Exclude<BoardFormat, 'legacy'>;
  operations: BoardStoredOperation[];
} => phase.format !== undefined;

export const isLatex = (item: BoardItem): item is BoardItem & { action: LatexDrawing } =>
  item.action.type === 'wb_draw_latex';
export const isText = (item: BoardItem): item is BoardItem & { action: TextDrawing } =>
  item.action.type === 'wb_draw_text';
export const isLine = (item: BoardItem): item is BoardItem & { action: LineDrawing } =>
  item.action.type === 'wb_draw_line';
export const isShape = (item: BoardItem): item is BoardItem & { action: ShapeDrawing } =>
  item.action.type === 'wb_draw_shape';
export const isTable = (item: BoardItem): item is BoardItem & { action: TableDrawing } =>
  item.action.type === 'wb_draw_table';
export const isTransform = (
  item: BoardItem,
): item is BoardItem & { action: BoardTransformAction } => item.action.type === 'wb_transform';

function regionOf(action: BoardActionInput): Region | null {
  const value = (action as { region?: unknown }).region;
  return typeof value === 'string' && (REGIONS as readonly string[]).includes(value)
    ? (value as Region)
    : null;
}

const isBoardOperation = (type: string): boolean =>
  type.startsWith('wb_draw_') || type === 'wb_transform' || type === 'wb_delete';

const isTeachingBeat = (type: string): boolean =>
  type === 'speech' || type === 'pause' || type === 'activity' || type === 'discussion';

/**
 * The board phases of an action list: a phase ends at `wb_clear` or `wb_close`; a list
 * without `wb_open` (a model list before the guard) is read as one phase.
 */
export function boardPhases(actions: readonly BoardActionInput[]): BoardPhase[] {
  const phases: BoardPhase[] = [];
  let current: BoardItem[] = [];
  let teachingPoints: number[] = [];
  let stored: BoardStoredOperation[] = [];
  const close = () => {
    // The format is read from the phase's own stored board actions. A legacy-format phase
    // is recorded exactly as it always was. Any other phase carries its format and its
    // stored operations, also when a reference is all it holds.
    const format = boardFormatOf(stored.map((entry) => entry.action as unknown as BoardOperation));
    if (current.length > 0 || format !== 'legacy') {
      phases.push({
        items: current,
        ...(teachingPoints.length > 0 ? { teachingPoints } : {}),
        ...(format !== 'legacy' ? { format, operations: stored } : {}),
      });
    }
    current = [];
    teachingPoints = [];
    stored = [];
  };
  actions.forEach((action, position) => {
    if (typeof action.type === 'string' && action.type.startsWith('wb_')) {
      stored.push({ position, action });
    }
    if (action.type === 'wb_clear' || action.type === 'wb_close') {
      close();
      return;
    }
    if (isTeachingBeat(action.type)) {
      if (current.length > 0 && teachingPoints[teachingPoints.length - 1] !== current.length) {
        teachingPoints.push(current.length);
      }
      return;
    }
    if (!isBoardOperation(action.type)) return;
    const named = (action as { elementId?: unknown }).elementId;
    const id =
      action.type !== 'wb_transform' &&
      action.type !== 'wb_delete' &&
      typeof named === 'string' &&
      named
        ? named
        : typeof action.id === 'string' && action.id
          ? action.id
          : `#${position}`;
    current.push({ id, index: current.length, position, action, region: regionOf(action) });
  });
  close();
  return phases;
}

/**
 * The ids that leave the board with an erased drawing, as the player erases them: the
 * drawing itself, every connector bound to it, and every connector bound to one of those.
 * `connectors` are the connectors on the board at that moment with their two ends.
 */
export function boardErasedWith(
  targetId: string,
  connectors: Iterable<{ id: string; from?: string; to?: string }>,
): string[] {
  const bound = [...connectors];
  const erased = [targetId];
  for (let at = 0; at < erased.length; at += 1) {
    const gone = erased[at]!;
    for (const connector of bound) {
      if (erased.includes(connector.id)) continue;
      if (connector.from === gone || connector.to === gone) erased.push(connector.id);
    }
  }
  return erased;
}

export const finding = (
  code: string,
  verdict: FindingVerdict,
  drawingIds: readonly string[],
): BoardFinding => ({ code, verdict, drawingIds: [...drawingIds] });

/** Worst verdict: fail > unverifiable > pass. */
export function worstVerdict(findings: readonly BoardFinding[]): BoardVerdict {
  if (findings.some((item) => item.verdict === 'fail')) return 'fail';
  return findings.length > 0 ? 'unverifiable' : 'pass';
}

/** Visible text of a board string (HTML tags dropped, entities for &, <, >, nbsp). */
export function plainText(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}
