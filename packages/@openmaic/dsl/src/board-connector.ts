/**
 * GTP DG4-WP5 T1 (prep §3.2): the geometry of an element-bound board connector, shared by
 * the g5.v16 board guard (which writes the endpoints from the drawings' final boxes) and
 * the lecture action engine (which recomputes them from the drawn elements). Pure.
 *
 * - Boxes stacked one over the other (their x ranges overlap) with a vertical gap under
 *   24 px take a side route: a vertical segment at `x = min(970, max(right edges) + 12)`
 *   from the first box's centre y to the second's.
 * - Otherwise the segment joins the two box centres, clipped at each box edge with a 6 px
 *   gap (the arrow sits at `to`).
 *
 * A connector's label is derived geometry too, and its placement is here:
 * - a legacy-format board keeps the label beside the connector's midpoint
 *   ({@link boardConnectorLabelBox}), where the lecture action engine has always drawn it;
 * - an expandable-format board takes the first clear place of a fixed candidate order
 *   ({@link boardConnectorLabelCandidates}, {@link placeBoardConnectorLabel}).
 */
import type { BoardConnectorRelation } from './action.js';

export interface BoardBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BoardSegment {
  startX: number;
  startY: number;
  endX: number;
  endY: number;
}

export const BOARD_CONNECTOR_RELATIONS: readonly BoardConnectorRelation[] = [
  'causal',
  'logical',
  'spatial',
  'procedural',
];

const EDGE_GAP = 6;
const STACKED_GAP = 24;
const SIDE_OFFSET = 12;
const SIDE_MAX_X = 970;

const centre = (box: BoardBox): [number, number] => [box.x + box.width / 2, box.y + box.height / 2];
const round = (value: number): number => Math.round(value * 10) / 10;

/** How far along `(dx, dy)` from the box centre the ray leaves the box (1 = the full step). */
function exitAt(box: BoardBox, dx: number, dy: number): number {
  const tx = dx === 0 ? Infinity : box.width / 2 / Math.abs(dx);
  const ty = dy === 0 ? Infinity : box.height / 2 / Math.abs(dy);
  return Math.min(tx, ty);
}

export function boardConnectorEndpoints(from: BoardBox, to: BoardBox): BoardSegment {
  const [fx, fy] = centre(from);
  const [tx, ty] = centre(to);
  const overlapX = Math.min(from.x + from.width, to.x + to.width) > Math.max(from.x, to.x);
  const gapY = Math.max(from.y, to.y) - Math.min(from.y + from.height, to.y + to.height);
  if ((overlapX && gapY < STACKED_GAP) || (fx === tx && fy === ty)) {
    const x = Math.min(SIDE_MAX_X, Math.max(from.x + from.width, to.x + to.width) + SIDE_OFFSET);
    return { startX: round(x), startY: round(fy), endX: round(x), endY: round(ty) };
  }
  const dx = tx - fx;
  const dy = ty - fy;
  const length = Math.hypot(dx, dy);
  const ux = dx / length;
  const uy = dy / length;
  const out = exitAt(from, dx, dy);
  const into = exitAt(to, dx, dy);
  return {
    startX: round(fx + dx * out + ux * EDGE_GAP),
    startY: round(fy + dy * out + uy * EDGE_GAP),
    endX: round(tx - dx * into - ux * EDGE_GAP),
    endY: round(ty - dy * into - uy * EDGE_GAP),
  };
}

/** The box of a connector's label, the same in both formats. */
export const BOARD_CONNECTOR_LABEL_SIZE = { width: 160, height: 36 } as const;

const BOARD_WIDTH = 1000;
/** A label stands this far from the midpoint (legacy) or from the stroke's edge (expandable). */
const LABEL_GAP = 8;
/** The points of the stroke a label is tried at: the middle, then each quarter. */
const LABEL_POSITIONS = [0.5, 0.25, 0.75] as const;

/** The id of a connector's label element (owned by the connector). */
export function boardConnectorLabelId(connectorId: string): string {
  return `${connectorId}_label`;
}

/**
 * Legacy format: the label's box beside the connector's midpoint, kept left of the board's
 * right edge and below its top edge.
 */
export function boardConnectorLabelBox(segment: BoardSegment): BoardBox {
  return {
    x: Math.min(
      (segment.startX + segment.endX) / 2 + LABEL_GAP,
      BOARD_WIDTH - BOARD_CONNECTOR_LABEL_SIZE.width,
    ),
    y: Math.max((segment.startY + segment.endY) / 2 - BOARD_CONNECTOR_LABEL_SIZE.height / 2, 0),
    width: BOARD_CONNECTOR_LABEL_SIZE.width,
    height: BOARD_CONNECTOR_LABEL_SIZE.height,
  };
}

/**
 * Expandable format: the places a connector's label is tried at, in order.
 *
 * - The stroke's midpoint first, then its quarter point and its three-quarter point.
 * - At each point, one side of the stroke and then the other: the side to the right first,
 *   and for a horizontal stroke the side above. A stroke of no length has no sides, so its
 *   point is tried to the right, to the left, above and below.
 * - A label is axis-aligned and stands 8 units clear of the stroke's edge.
 * - A candidate that leaves the board's width or its top edge is left out. Nothing bounds
 *   it below.
 * - The last candidate is the legacy place with its left edge kept on the board, so the
 *   list is never empty for a stroke of finite numbers.
 *
 * A stroke with a number that is not finite has no candidate.
 */
export function boardConnectorLabelCandidates(
  segment: BoardSegment,
  strokeWidth: number,
): BoardBox[] {
  const { startX, startY, endX, endY } = segment;
  if (![startX, startY, endX, endY].every(Number.isFinite)) return [];
  const { width, height } = BOARD_CONNECTOR_LABEL_SIZE;
  const half = Number.isFinite(strokeWidth) && strokeWidth > 0 ? strokeWidth / 2 : 0;
  const dx = endX - startX;
  const dy = endY - startY;
  const length = Math.hypot(dx, dy);

  const sides: [number, number][] = [];
  if (length > 0) {
    const nx = -dy / length;
    const ny = dx / length;
    const first: [number, number] = nx > 0 || (nx === 0 && ny < 0) ? [nx, ny] : [-nx, -ny];
    sides.push(first, [-first[0], -first[1]]);
  } else {
    sides.push([1, 0], [-1, 0], [0, -1], [0, 1]);
  }

  const candidates: BoardBox[] = [];
  const add = (x: number, y: number): void => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < 0 || x + width > BOARD_WIDTH || y < 0) return;
    if (candidates.some((placed) => placed.x === x && placed.y === y)) return;
    candidates.push({ x, y, width, height });
  };
  for (const position of length > 0 ? LABEL_POSITIONS : [LABEL_POSITIONS[0]]) {
    const anchorX = startX + dx * position;
    const anchorY = startY + dy * position;
    for (const [nx, ny] of sides) {
      const reach = (width / 2) * Math.abs(nx) + (height / 2) * Math.abs(ny) + half + LABEL_GAP;
      add(round(anchorX + nx * reach - width / 2), round(anchorY + ny * reach - height / 2));
    }
  }
  const legacy = boardConnectorLabelBox(segment);
  // The legacy place adds the two ends before it halves them, and two finite ends can add
  // up past the largest number. Their halves cannot, so this candidate is always finite.
  const top = Number.isFinite(legacy.y)
    ? legacy.y
    : Math.max(startY / 2 + endY / 2 - height / 2, 0);
  add(Math.max(legacy.x, 0), top);
  return candidates;
}

/** What stands in a candidate place of a connector's label. */
export interface BoardConnectorLabelObstruction {
  /** Nothing the placement rule refuses a place for. */
  clear: boolean;
  /** How much of the label's ink is covered there, for the ranking when no place is clear. */
  covered: number;
}

export interface BoardConnectorLabelPlacement {
  box: BoardBox;
  /** The place's position in the candidate order. */
  candidate: number;
  /** False when every candidate was obstructed and the least covered one was taken. */
  clear: boolean;
}

/**
 * The label's place among `candidates`: the first clear one; with none, the least covered
 * one, and the earliest of those on a tie. `null` only for an empty list. `obstructionAt`
 * is the caller's reading of the board at the moment the label appears; a covered measure
 * that is not finite ranks last.
 */
export function placeBoardConnectorLabel(
  candidates: readonly BoardBox[],
  obstructionAt: (candidate: BoardBox) => BoardConnectorLabelObstruction,
): BoardConnectorLabelPlacement | null {
  let least: { box: BoardBox; candidate: number; covered: number } | null = null;
  for (const [candidate, box] of candidates.entries()) {
    const obstruction = obstructionAt(box);
    if (obstruction.clear) return { box, candidate, clear: true };
    const covered = Number.isFinite(obstruction.covered) ? obstruction.covered : Infinity;
    if (least === null || covered < least.covered) least = { box, candidate, covered };
  }
  return least === null ? null : { box: least.box, candidate: least.candidate, clear: false };
}
