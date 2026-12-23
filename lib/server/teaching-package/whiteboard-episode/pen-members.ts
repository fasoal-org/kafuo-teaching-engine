import {
  whiteboardMarkSelectors,
  whiteboardTargetIds,
  type WhiteboardMarkOp,
  type WhiteboardOp,
} from '@openmaic/dsl';
import type { WhiteboardBridgeAnyMark } from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
export const physicalTargets = whiteboardTargetIds;
/** Every object a mark names. The delivered form of a mark has the same selectors. */
export function markIds(op: WhiteboardMarkOp | WhiteboardBridgeAnyMark) {
  return whiteboardMarkSelectors(op as WhiteboardMarkOp).flatMap(physicalTargets);
}
export function gestureIds(op: WhiteboardOp) {
  if (op.op === 'mark') return markIds(op);
  if (op.op === 'laser' && op.part) return physicalTargets(op.part);
  return [];
}
