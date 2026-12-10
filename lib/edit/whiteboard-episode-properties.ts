import type { WhiteboardEpisodeContent, WhiteboardOp } from '@openmaic/dsl';
import { isEqual } from 'lodash';

const lineStyle = ['color', 'width', 'arrow', 'dash'] as const;
const fillStyle = ['color', 'width', 'fill'] as const;
const textStyle = ['x', 'y', 'size', 'color', 'anchor'] as const;

const properties = {
  write: ['text', ...textStyle, 'underline'],
  equation: ['latex', ...textStyle],
  line: ['x1', 'y1', 'x2', 'y2', ...lineStyle],
  rect: ['x', 'y', 'w', 'h', ...fillStyle],
  ellipse: ['cx', 'cy', 'rx', 'ry', 'rotate', ...fillStyle],
  path: ['d', ...lineStyle, 'fill'],
  table: ['rows', 'x', 'y', 'size', 'color'],
  connector: ['from', 'to', 'label', ...lineStyle],
  transform: ['dx', 'dy', 'text', 'latex'],
} as const;

type EditableKind = keyof typeof properties;
export type WhiteboardEditProperty = (typeof properties)[EditableKind][number];
export type EditableWhiteboardOperation = Extract<WhiteboardOp, { op: EditableKind }>;

export function whiteboardObjectProperties(
  operation: EditableWhiteboardOperation,
): readonly WhiteboardEditProperty[] {
  if (operation.op === 'transform') {
    if (operation.kind === 'geometric') return ['dx', 'dy'];
    return operation.latex === undefined ? ['text'] : ['latex'];
  }
  return properties[operation.op];
}

export function isEditableWhiteboardOperation(op: WhiteboardOp): op is EditableWhiteboardOperation {
  return Object.hasOwn(properties, op.op);
}

type WhiteboardVisualDelta =
  | { kind: 'visual'; changes: { before: WhiteboardOp; after: WhiteboardOp }[] }
  | { kind: 'episode' | 'step' | 'operation' };

function immutableOpFields(op: WhiteboardOp, editable: readonly string[]) {
  return Object.fromEntries(Object.entries(op).filter(([key]) => !editable.includes(key)));
}

/** The same structural check gates the browser Save and the settled server write. */
export function whiteboardVisualDelta(
  before: WhiteboardEpisodeContent,
  after: WhiteboardEpisodeContent,
): WhiteboardVisualDelta {
  const { program: oldProgram, ...oldContent } = before;
  const { program: newProgram, ...newContent } = after;
  const { steps: oldSteps, ...oldSequence } = oldProgram;
  const { steps: newSteps, ...newSequence } = newProgram;
  if (
    !isEqual(oldContent, newContent) ||
    !isEqual(oldSequence, newSequence) ||
    oldSteps.length !== newSteps.length
  ) {
    return { kind: 'episode' };
  }

  const changes: { before: WhiteboardOp; after: WhiteboardOp }[] = [];
  for (const [stepIndex, { ops: oldOps, ...oldStep }] of oldSteps.entries()) {
    const { ops: newOps, ...newStep } = newSteps[stepIndex]!;
    if (!isEqual(oldStep, newStep) || oldOps.length !== newOps.length) return { kind: 'step' };
    for (const [opIndex, oldOp] of oldOps.entries()) {
      const newOp = newOps[opIndex]!;
      if (isEqual(oldOp, newOp)) continue;
      const editable = isEditableWhiteboardOperation(oldOp)
        ? whiteboardObjectProperties(oldOp)
        : [];
      if (!isEqual(immutableOpFields(oldOp, editable), immutableOpFields(newOp, editable))) {
        return { kind: 'operation' };
      }
      changes.push({ before: oldOp, after: newOp });
    }
  }
  return { kind: 'visual', changes };
}
