import {
  WHITEBOARD_COLORS,
  WHITEBOARD_TEXT_ANCHORS,
  type WhiteboardEpisodeContent,
  type WhiteboardOp,
} from '@openmaic/dsl';
import { validateAppScene } from '@/lib/document-store/validators';
import { checkWhiteboardEpisode } from '@/lib/server/teaching-package/whiteboard-episode/checker';
import {
  isIncompleteBoardTex,
  strictTexError,
} from '@/lib/server/teaching-package/visual-validation/tex-check';
import type { Scene } from '@/lib/types/stage';
import {
  parseWhiteboardHostMessage,
  whiteboardHostMessage,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';

export type WhiteboardEditScene = Extract<Scene, { type: 'whiteboard-episode' }>;
export interface WhiteboardObjectSelection {
  readonly stepId: string;
  readonly objectId: string;
  readonly opIndex: number;
}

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

type FieldValue = string | number | boolean | undefined;
type NumericField = Exclude<
  WhiteboardEditProperty,
  'text' | 'latex' | 'color' | 'fill' | 'anchor' | 'arrow' | 'dash' | 'underline'
>;
export type WhiteboardPropertiesEdit = Partial<
  Record<NumericField, number | undefined> & {
    text: string;
    latex: string;
    color: (typeof WHITEBOARD_COLORS)[number] | undefined;
    fill: (typeof WHITEBOARD_COLORS)[number] | undefined;
    anchor: (typeof WHITEBOARD_TEXT_ANCHORS)[number] | undefined;
    arrow: boolean | 'both' | undefined;
    dash: boolean | undefined;
    underline: boolean | undefined;
  }
>;

type FieldKind = 'text' | 'number' | 'color' | 'anchor' | 'toggle' | 'arrow';

export function whiteboardPropertyKind(property: WhiteboardEditProperty): FieldKind {
  switch (property) {
    case 'text':
    case 'latex':
      return 'text';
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

function acceptedValue(property: WhiteboardEditProperty, value: FieldValue): boolean {
  const kind = whiteboardPropertyKind(property);
  if (kind === 'text') return typeof value === 'string';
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

export function whiteboardObjectProperties(
  operation: EditableWhiteboardOperation,
): readonly WhiteboardEditProperty[] {
  return properties[operation.op];
}

export function whiteboardPropertyValue(
  operation: EditableWhiteboardOperation,
  property: WhiteboardEditProperty,
): FieldValue {
  return (operation as unknown as Record<string, FieldValue>)[property];
}

export function isEditableWhiteboardOperation(op: WhiteboardOp): op is EditableWhiteboardOperation {
  return Object.hasOwn(properties, op.op);
}

export function findWhiteboardEditObject(
  content: WhiteboardEpisodeContent,
  selection: WhiteboardObjectSelection,
): EditableWhiteboardOperation | undefined {
  const step = content.program.steps.find(({ id }) => id === selection.stepId);
  const op = step?.ops[selection.opIndex];
  return op && isEditableWhiteboardOperation(op) && op.id === selection.objectId ? op : undefined;
}

type EditResult =
  | { ok: true; content: WhiteboardEpisodeContent }
  | { ok: false; reason: 'selection' | 'invalid' };

export function applyWhiteboardProperties(
  scene: WhiteboardEditScene,
  content: WhiteboardEpisodeContent,
  selection: WhiteboardObjectSelection,
  changes: WhiteboardPropertiesEdit,
  predecessors: readonly WhiteboardEpisodeContent[] = [],
): EditResult {
  const operation = findWhiteboardEditObject(content, selection);
  if (!operation) return { ok: false, reason: 'selection' };

  const candidate = { ...operation };
  const fields = candidate as unknown as Record<string, FieldValue>;
  const allowed = whiteboardObjectProperties(operation) as readonly string[];
  let changed = false;
  for (const [property, value] of Object.entries(changes)) {
    if (!allowed.includes(property) || !acceptedValue(property as WhiteboardEditProperty, value))
      return { ok: false, reason: 'invalid' };
    if (Object.is(fields[property], value)) continue;
    changed = true;
    if (value === undefined) delete fields[property];
    else fields[property] = value;
  }
  if (!changed) return { ok: true, content };

  const program = {
    ...content.program,
    steps: content.program.steps.map((step) =>
      step.id === selection.stepId
        ? {
            ...step,
            ops: step.ops.map((op, index) => (index === selection.opIndex ? candidate : op)),
          }
        : step,
    ),
  };
  const next = { ...content, program };
  const command = whiteboardHostMessage('load', {
    episodes: [{ episodeId: program.episodeId, program }],
  });
  if (
    !validateAppScene({ ...scene, content: next }).valid ||
    !parseWhiteboardHostMessage(command) ||
    checkWhiteboardEpisode(next, { predecessors }).verdict === 'fail' ||
    (candidate.op === 'equation' &&
      operation.op === 'equation' &&
      candidate.latex !== operation.latex &&
      (isIncompleteBoardTex(candidate.latex) || strictTexError(candidate.latex)))
  ) {
    return { ok: false, reason: 'invalid' };
  }
  return { ok: true, content: next };
}
