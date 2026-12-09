import type { WhiteboardOp } from '@openmaic/dsl';

const lineStyle = ['color', 'width', 'arrow', 'dash'] as const;
const fillStyle = ['color', 'width', 'fill'] as const;
const textStyle = ['x', 'y', 'size', 'color', 'anchor'] as const;

const properties = {
  write: ['text', ...textStyle, 'underline'],
  equation: ['latex', ...textStyle],
  line: ['x1', 'y1', 'x2', 'y2', ...lineStyle],
  rect: ['x', 'y', 'w', 'h', ...fillStyle],
  ellipse: ['cx', 'cy', 'rx', 'ry', 'rotate', ...fillStyle],
  path: [...lineStyle, 'fill'],
  table: ['x', 'y', 'size', 'color'],
  connector: lineStyle,
} as const;

type EditableKind = keyof typeof properties;
export type WhiteboardEditProperty = (typeof properties)[EditableKind][number];
export type EditableWhiteboardOperation = Extract<WhiteboardOp, { op: EditableKind }>;

export function whiteboardObjectProperties(
  operation: EditableWhiteboardOperation,
): readonly WhiteboardEditProperty[] {
  return properties[operation.op];
}

export function isEditableWhiteboardOperation(op: WhiteboardOp): op is EditableWhiteboardOperation {
  return Object.hasOwn(properties, op.op);
}
