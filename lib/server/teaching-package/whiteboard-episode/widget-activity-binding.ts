import type {
  ActivityAction,
  WhiteboardEpisodeContent,
  WhiteboardOp,
  WhiteboardOpTimelineEntry,
  WhiteboardParticipationEntry,
  WhiteboardTimeMap,
} from '@openmaic/dsl';

import { WHITEBOARD_BRIDGE_ID_MAX } from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import { widgetParameterError } from './checker';

function bindingId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= WHITEBOARD_BRIDGE_ID_MAX &&
    value.trim() === value
  );
}

function changesWidget(op: WhiteboardOp, ownsId: (id: string) => boolean): boolean {
  if (op.op === 'erase') return !('ids' in op) || op.ids.some(ownsId);
  if (op.op === 'transform') return ownsId(op.target);
  return 'id' in op && ownsId(op.id);
}

/** Resolve only the exact authored widget known to be painted before this numeric hold. */
export function resolveWhiteboardWidgetActivityInput(
  action: ActivityAction,
  content: WhiteboardEpisodeContent,
  timeMap: WhiteboardTimeMap,
  entries: readonly WhiteboardOpTimelineEntry[],
  runBoundary: number,
): NonNullable<WhiteboardParticipationEntry['widgetInput']> | null {
  const input = action.whiteboardWidgetInput;
  if (
    !input ||
    Object.keys(input).length !== 2 ||
    !bindingId(input.stepId) ||
    !bindingId(input.widgetId) ||
    action.inputType !== 'numeric' ||
    action.evaluation === 'ack' ||
    !action.authority ||
    action.practice ||
    action.unvalidated ||
    (action.key?.kind === 'numeric' && action.key.unit)
  ) {
    return null;
  }

  const step = content.program.steps.find(({ id }) => id === input.stepId);
  if (!step) return null;
  const occurrences = step.ops.flatMap((op, index) =>
    op.op === 'widget' && op.id === input.widgetId ? [index] : [],
  );
  if (occurrences.length !== 1) return null;
  const opIndex = occurrences[0]!;
  const widget = step.ops[opIndex];
  if (
    widget?.op !== 'widget' ||
    widget.kind !== 'supply-demand' ||
    widgetParameterError(widget) ||
    widget.params?.interactive === 'none' ||
    widget.params?.ask ||
    (Array.isArray(widget.params?.show) && !widget.params.show.includes('demand'))
  ) {
    return null;
  }

  const paintedSentences = new Set(
    timeMap.runs
      .slice(0, runBoundary)
      .flatMap((run) => run.sentences.map(({ sentenceId }) => sentenceId)),
  );
  const authoredWindows = new Map<string, Map<number, WhiteboardOpTimelineEntry>>();
  for (const entry of entries) {
    const windows = authoredWindows.get(entry.stepId) ?? new Map();
    windows.set(entry.opIndex, entry);
    authoredWindows.set(entry.stepId, windows);
  }
  const widgetWindow = authoredWindows.get(step.id)?.get(opIndex);
  if (!widgetWindow || !paintedSentences.has(widgetWindow.sentenceId)) return null;

  const ownsId = (id: string) => id === widget.id || id.startsWith(`${widget.id}.`);
  let passedWidget = false;
  for (const boardStep of content.program.steps) {
    const windows = authoredWindows.get(boardStep.id);
    for (const [index, op] of boardStep.ops.entries()) {
      if (boardStep === step && index === opIndex) {
        passedWidget = true;
        continue;
      }
      const window = windows?.get(index);
      if (window && !paintedSentences.has(window.sentenceId)) continue;
      if (passedWidget ? changesWidget(op, ownsId) : 'id' in op && ownsId(op.id)) return null;
    }
  }
  return { stepId: step.id, widgetId: widget.id, opIndex };
}
