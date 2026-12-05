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
