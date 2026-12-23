import {
  WHITEBOARD_COLORS,
  WHITEBOARD_TEXT_ANCHORS,
  type WhiteboardEpisodeContent,
  type WhiteboardOp,
} from '@openmaic/dsl';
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

type FieldKind = 'text' | 'rows' | 'number' | 'color' | 'anchor' | 'toggle' | 'arrow';

export function whiteboardPropertyKind(property: WhiteboardEditProperty): FieldKind {
  switch (property) {
    case 'text':
    case 'latex':
    case 'd':
    case 'from':
    case 'to':
    case 'label':
      return 'text';
    case 'rows':
      return 'rows';
    case 'color':
    case 'fill':
      return 'color';
    case 'anchor':
      return 'anchor';
    case 'dash':
    case 'underline':
      return 'toggle';
    case 'arrow':
      return 'arrow';
    default:
      return 'number';
  }
}

/** Whether a property may hold this value. The editor and the server ask the same. */
export function acceptsWhiteboardValue(property: WhiteboardEditProperty, value: unknown): boolean {
  const kind = whiteboardPropertyKind(property);
  if (kind === 'text') {
    return typeof value === 'string' || (property === 'label' && value === undefined);
  }
  if (kind === 'rows') {
    return (
      Array.isArray(value) &&
      value.every((row) => Array.isArray(row) && row.every((cell) => typeof cell === 'string'))
    );
  }
  if (value === undefined) return true;
  switch (kind) {
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'color':
      return WHITEBOARD_COLORS.some((color) => color === value);
    case 'anchor':
      return WHITEBOARD_TEXT_ANCHORS.some((anchor) => anchor === value);
    case 'toggle':
      return typeof value === 'boolean';
    case 'arrow':
      return typeof value === 'boolean' || value === 'both';
  }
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

/** What a staff member changed in one operation. Null takes an optional property away. */
export interface WhiteboardOperationChange {
  stepId: string;
  opIndex: number;
  fields: Record<string, unknown>;
}

/** The origins, colours and widths of this board follow from it. Only the server may set them. */
export const isMeasuredBoard = ({ program }: WhiteboardEpisodeContent): boolean =>
  program.boardView !== undefined;

/**
 * The staff member's own changes of a measured board, in the order of the lesson. It compares
 * the draft with the saved board, so it is the same however many edits led there. Null when
 * the draft holds anything else, such as a new order of its drawings.
 */
export function measuredBoardChanges(
  before: WhiteboardEpisodeContent,
  after: WhiteboardEpisodeContent,
): WhiteboardOperationChange[] | null {
  if (!isMeasuredBoard(before)) return null;
  const own = ({ program, ...content }: WhiteboardEpisodeContent) => {
    const { steps, boardView: _view, boardLinks: _links, boardLayouts: _widths, ...rest } = program;
    return { steps, rest: { content, rest } };
  };
  const [old, now] = [own(before), own(after)];
  if (!isEqual(old.rest, now.rest) || old.steps.length !== now.steps.length) return null;
  const changes: WhiteboardOperationChange[] = [];
  for (const [i, { ops: oldOps, ...oldStep }] of old.steps.entries()) {
    const { ops: newOps, ...newStep } = now.steps[i]!;
    if (!isEqual(oldStep, newStep) || oldOps.length !== newOps.length) return null;
    for (const [opIndex, oldOp] of oldOps.entries()) {
      const newOp = newOps[opIndex]!;
      if (isEqual(oldOp, newOp)) continue;
      // A mark follows the words it points at. It is no change of its own.
      if (oldOp.op === 'mark' || oldOp.op === 'laser') {
        if (!isEqual(withoutOccurrences(oldOp), withoutOccurrences(newOp))) return null;
        continue;
      }
      if (!isEditableWhiteboardOperation(oldOp)) return null;
      const editable = whiteboardObjectProperties(oldOp);
      if (!isEqual(immutableOpFields(oldOp, editable), immutableOpFields(newOp, editable)))
        return null;
      const [was, is] = [oldOp, newOp] as unknown as [
        Record<string, unknown>,
        Record<string, unknown>,
      ];
      const fields = Object.fromEntries(
        editable
          .filter((key) => !isEqual(was[key], is[key]))
          .map((key) => [key, is[key] ?? null] as const),
      );
      if (Object.keys(fields).length) changes.push({ stepId: oldStep.id, opIndex, fields });
    }
  }
  return changes;
}

const withoutOccurrences = (op: WhiteboardOp): unknown =>
  JSON.parse(
    JSON.stringify(op, (key, value: unknown) => (key === 'occurrence' ? undefined : value)),
  );

/** One operation after a change, or null when this change is not a staff member's to make. */
export function changedOperation(
  op: WhiteboardOp | undefined,
  fields: Readonly<Record<string, unknown>>,
): WhiteboardOp | null {
  if (!op || !isEditableWhiteboardOperation(op)) return null;
  const allowed = whiteboardObjectProperties(op) as readonly string[];
  const next = { ...op } as unknown as Record<string, unknown>;
  for (const [key, sent] of Object.entries(fields)) {
    const value = sent ?? undefined;
    if (!allowed.includes(key) || !acceptsWhiteboardValue(key as WhiteboardEditProperty, value))
      return null;
    if (value === undefined) delete next[key];
    else next[key] = value;
  }
  return next as unknown as WhiteboardOp;
}
