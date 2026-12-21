import type { WhiteboardMarkOp, WhiteboardMarkTarget, WhiteboardOp } from '@openmaic/dsl';
export const physicalTargets = (t: WhiteboardMarkTarget) => t.members ?? [t.id];
export function markIds(op: WhiteboardMarkOp) {
  return [...physicalTargets(op.target), ...(op.to ? physicalTargets(op.to) : [])];
}
export function gestureIds(op: WhiteboardOp) {
  if (op.op === 'mark') return markIds(op);
  if (op.op === 'laser' && op.part) return physicalTargets(op.part);
  return [];
}
