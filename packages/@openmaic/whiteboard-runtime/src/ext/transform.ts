import type { WhiteboardBridgeOp } from '../host-protocol';
import type { WhiteboardTransformSource } from './types';

export function whiteboardTransformReplacement(
  op: Extract<WhiteboardBridgeOp, { op: 'transform' }>,
  source: WhiteboardTransformSource,
): WhiteboardBridgeOp {
  const { box, id, groupId, x = box.x, y = box.y, size, color, anchor } = source;
  const position = {
    id,
    x,
    y,
    ...(groupId === undefined ? {} : { groupId }),
    ...(size === undefined ? {} : { size }),
    ...(color === undefined ? {} : { color }),
    ...(anchor === undefined ? {} : { anchor }),
  };
  if (op.latex !== undefined) return { op: 'equation', ...position, latex: op.latex };
  if (op.text !== undefined) return { op: 'write', ...position, text: op.text };
  throw new Error(`Transform ${op.target} has no replacement form`);
}
