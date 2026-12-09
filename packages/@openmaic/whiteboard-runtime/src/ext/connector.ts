import type { WhiteboardBridgeOp } from '../host-protocol';
import type { WhiteboardExtensionDrawing, WhiteboardInkBox } from './types';

function connectorBoxEdge(box: WhiteboardInkBox, towardsX: number, towardsY: number) {
  const x = box.x + box.w / 2;
  const y = box.y + box.h / 2;
  const dx = towardsX - x;
  const dy = towardsY - y;
  const reach = Math.min(
    dx === 0 ? Infinity : box.w / (2 * Math.abs(dx)),
    dy === 0 ? Infinity : box.h / (2 * Math.abs(dy)),
  );
  return { x: x + dx * reach, y: y + dy * reach, reach };
}

export function drawWhiteboardConnector(
  op: Extract<WhiteboardBridgeOp, { op: 'connector' }>,
  drawing: WhiteboardExtensionDrawing,
): void {
  const from = drawing.boxOf(op.from);
  const to = drawing.boxOf(op.to);
  if (!from || !to) throw new Error(`Connector ${op.id} requires two drawn objects`);
  const [fx, fy] = [from.x + from.w / 2, from.y + from.h / 2];
  const [tx, ty] = [to.x + to.w / 2, to.y + to.h / 2];
  let start = connectorBoxEdge(from, tx, ty);
  let end = connectorBoxEdge(to, fx, fy);
  if (!Number.isFinite(start.reach + end.reach) || start.reach + end.reach >= 1) {
    // Route beside overlapping ink rather than back through either target.
    const x = Math.min(1580, Math.max(from.x + from.w, to.x + to.w) + 16);
    start = { x, y: fy, reach: 0 };
    end = { x, y: ty === fy ? ty + Math.max(to.h / 2, 16) : ty, reach: 0 };
  }
  drawing.stroke(`M ${start.x} ${start.y} L ${end.x} ${end.y}`, op.width ?? 5, {
    arrow: op.arrow,
    dash: op.dash,
  });
  if (op.label)
    drawing.write(op.label, (start.x + end.x) / 2 + 8, (start.y + end.y) / 2 - 8, 24, 'middle');
}
