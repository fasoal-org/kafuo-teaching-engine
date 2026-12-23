import { isEqual } from 'lodash';
import type {
  WHITEBOARD_COLORS,
  WHITEBOARD_TEXT_ANCHORS,
  WhiteboardEpisodeContent,
  WhiteboardOp,
  WhiteboardProgram,
} from '@openmaic/dsl';
import { validateAppScene } from '@/lib/document-store/validators';
import { checkWhiteboardEpisode } from '@/lib/server/teaching-package/whiteboard-episode/checker';
import {
  isIncompleteBoardTex,
  strictTexError,
} from '@/lib/server/teaching-package/visual-validation/tex-check';
import {
  acceptsWhiteboardValue,
  changedOperation,
  isEditableWhiteboardOperation,
  measuredBoardChanges,
  whiteboardObjectProperties,
  whiteboardPropertyKind,
  type EditableWhiteboardOperation,
  type WhiteboardEditProperty,
} from '@/lib/edit/whiteboard-episode-properties';
import type { Scene } from '@/lib/types/stage';
import {
  carryBoardEdit,
  laterReferenceLost,
  operationAt,
} from '@/lib/whiteboard/whiteboard-board-edit';

import {
  parseWhiteboardHostMessage,
  whiteboardHostMessage,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';

export { isEditableWhiteboardOperation, whiteboardObjectProperties, whiteboardPropertyKind };
export type { EditableWhiteboardOperation, WhiteboardEditProperty };

export type WhiteboardEditScene = Extract<Scene, { type: 'whiteboard-episode' }>;
export interface WhiteboardObjectSelection {
  readonly stepId: string;
  readonly objectId: string;
  readonly opIndex: number;
}

type FieldValue = string | string[][] | number | boolean | undefined;
type NumericField = Exclude<
  WhiteboardEditProperty,
  | 'text'
  | 'latex'
  | 'd'
  | 'rows'
  | 'from'
  | 'to'
  | 'label'
  | 'color'
  | 'fill'
  | 'anchor'
  | 'arrow'
  | 'dash'
  | 'underline'
>;
export type WhiteboardPropertiesEdit = Partial<
  Record<NumericField, number | undefined> & {
    text: string;
    latex: string;
    d: string;
    rows: string[][];
    from: string;
    to: string;
    label: string | undefined;
    color: (typeof WHITEBOARD_COLORS)[number] | undefined;
    fill: (typeof WHITEBOARD_COLORS)[number] | undefined;
    anchor: (typeof WHITEBOARD_TEXT_ANCHORS)[number] | undefined;
    arrow: boolean | 'both' | undefined;
    dash: boolean | undefined;
    underline: boolean | undefined;
  }
>;

export function whiteboardPropertyValue(
  operation: EditableWhiteboardOperation,
  property: WhiteboardEditProperty,
): FieldValue {
  return (operation as unknown as Record<string, FieldValue>)[property];
}

export function whiteboardEditObjectId(operation: EditableWhiteboardOperation): string {
  return operation.op === 'transform' ? operation.target : operation.id;
}

export function findWhiteboardEditObject(
  content: WhiteboardEpisodeContent,
  selection: WhiteboardObjectSelection,
): EditableWhiteboardOperation | undefined {
  const step = content.program.steps.find(({ id }) => id === selection.stepId);
  const op = step?.ops[selection.opIndex];
  return op &&
    isEditableWhiteboardOperation(op) &&
    whiteboardEditObjectId(op) === selection.objectId
    ? op
    : undefined;
}

type EditResult =
  | { ok: true; content: WhiteboardEpisodeContent }
  | { ok: false; reason: 'selection' | 'invalid' };

/** The bound draft uses the same scene, delivery envelope and live-reference checks for all edits. */
export function isValidWhiteboardDraft(
  scene: WhiteboardEditScene,
  content: WhiteboardEpisodeContent,
  predecessors: readonly WhiteboardEpisodeContent[],
): boolean {
  const { program } = content;
  const command = whiteboardHostMessage('load', {
    episodes: [{ episodeId: program.episodeId, program }],
  });
  return (
    validateAppScene({ ...scene, content }).valid &&
    parseWhiteboardHostMessage(command) !== null &&
    checkWhiteboardEpisode(content, { predecessors }).verdict === 'pass'
  );
}

export function applyWhiteboardProperties(
  scene: WhiteboardEditScene,
  content: WhiteboardEpisodeContent,
  selection: WhiteboardObjectSelection,
  changes: WhiteboardPropertiesEdit,
  predecessors: readonly WhiteboardEpisodeContent[] = [],
  /** The episodes after this one. They can name its lines, and an edit never changes them. */
  successors: readonly WhiteboardEpisodeContent[] = [],
): EditResult {
  const operation = findWhiteboardEditObject(content, selection);
  if (!operation) return { ok: false, reason: 'selection' };

  const candidate = { ...operation };
  const fields = candidate as unknown as Record<string, FieldValue>;
  const allowed = whiteboardObjectProperties(operation) as readonly string[];
  let changed = false;
  for (const [property, value] of Object.entries(changes)) {
    if (
      !allowed.includes(property) ||
      !acceptsWhiteboardValue(property as WhiteboardEditProperty, value)
    )
      return { ok: false, reason: 'invalid' };
    if (isEqual(fields[property], value)) continue;
    changed = true;
    if (value === undefined) delete fields[property];
    else fields[property] = value;
  }
  if (!changed) return { ok: true, content };

  const put = (
    before: WhiteboardProgram,
    stepId: string,
    opIndex: number,
    next: WhiteboardOp,
  ): WhiteboardProgram | null =>
    carryBoardEdit(
      before,
      {
        ...before,
        steps: before.steps.map((step) =>
          step.id === stepId
            ? { ...step, ops: step.ops.map((op, i) => (i === opIndex ? next : op)) }
            : step,
        ),
      },
      stepId,
      opIndex,
    );
  // A measured board is always worked out again from the saved one. So several corrections, and
  // one taken back, come to the same board as their result.
  const changesSoFar = measuredBoardChanges(scene.content, content);
  let program: WhiteboardProgram | null = changesSoFar ? scene.content.program : content.program;
  for (const { stepId, opIndex, fields: set } of changesSoFar ?? []) {
    if (stepId === selection.stepId && opIndex === selection.opIndex) continue;
    const next = changedOperation(operationAt(scene.content.program, stepId, opIndex), set);
    program = next && program && put(program, stepId, opIndex, next);
  }
  program &&= put(program, selection.stepId, selection.opIndex, candidate as WhiteboardOp);
  if (
    !program ||
    (changesSoFar &&
      laterReferenceLost(
        scene.content.program,
        program,
        successors.map((later) => later.program),
      ))
  )
    return { ok: false, reason: 'invalid' };
  const next = { ...content, program };
  if (
    !isValidWhiteboardDraft(scene, next, predecessors) ||
    (typeof fields.latex === 'string' &&
      (operation.op === 'equation' || operation.op === 'transform') &&
      fields.latex !== operation.latex &&
      (isIncompleteBoardTex(fields.latex) || strictTexError(fields.latex)))
  ) {
    return { ok: false, reason: 'invalid' };
  }
  return { ok: true, content: next };
}
