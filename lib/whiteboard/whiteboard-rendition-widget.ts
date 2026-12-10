import type { WhiteboardBridgeOp } from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';

type Widget = Extract<WhiteboardBridgeOp, { op: 'widget' }>;

const STATIC_PARTS = new Set(['axes', 'demand', 'supply']);
const AUTHORED_PARAMS = new Set(['show', 'demandShift', 'supplyShift', 'interactive', 'ask']);

/** A static chart replays authored curves with no prompt, feedback or response state. */
export function whiteboardRenditionWidget(op: Widget): Widget | null {
  if (op.kind !== 'supply-demand' || !op.params) return null;
  const { show, demandShift, supplyShift, interactive, ask } = op.params;
  if (
    Object.keys(op.params).some((key) => !AUTHORED_PARAMS.has(key)) ||
    !Array.isArray(show) ||
    !show.includes('demand') ||
    show.some((part) => typeof part !== 'string' || !STATIC_PARTS.has(part)) ||
    (ask !== undefined && ask !== null) ||
    (interactive !== undefined && interactive !== 'curves' && interactive !== 'none') ||
    [demandShift, supplyShift].some(
      (shift) =>
        shift !== undefined &&
        (typeof shift !== 'number' || !Number.isFinite(shift) || Math.abs(shift) > 3),
    )
  )
    return null;

  const { expect: _expect, ...drawing } = op;
  return { ...drawing, params: { ...op.params, interactive: 'none' } };
}
