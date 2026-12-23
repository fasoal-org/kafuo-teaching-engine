import type { WhiteboardCue, WhiteboardEpisodeContent, WhiteboardOp } from '@openmaic/dsl';
import { isEqual } from 'lodash';
import { swapBoardPlaces } from '@/lib/whiteboard/whiteboard-board-edit';
import { isValidWhiteboardDraft, type WhiteboardEditScene } from '../whiteboard-edit-properties';
import {
  measuredRunIndex,
  whiteboardDraftWindows,
  type WhiteboardDraftTiming,
} from './draft-timing';

export interface WhiteboardSequenceLocation {
  readonly stepId: string;
  readonly opIndex: number;
  /** Exact occurrence from the mounted draft. An object id can recur after erase. */
  readonly operation: WhiteboardOp;
}

export type WhiteboardSequenceChange =
  | { readonly kind: 'move'; readonly direction: -1 | 1 }
  | { readonly kind: 'cue'; readonly cue: WhiteboardCue }
  | { readonly kind: 'camera-target'; readonly targetId: string };

export type WhiteboardSequenceFailure = 'sequence' | 'timing';

type SequenceEditResult =
  | { ok: true; content: WhiteboardEpisodeContent }
  | { ok: false; reason: WhiteboardSequenceFailure };

function changesWidgetLifecycle(first: WhiteboardOp, second: WhiteboardOp): boolean {
  if (first.op === 'widget' && second.op === 'widget') return first.id === second.id;
  // A clear or region erase can change which widget state a following operation uses.
  return (
    (first.op === 'widget' && second.op === 'erase') ||
    (second.op === 'widget' && first.op === 'erase')
  );
}

function writtenObject(op: WhiteboardOp): string | WhiteboardOp {
  if (op.op === 'transform') return op.target;
  return op.op === 'write' || op.op === 'equation' ? op.id : op;
}

function keepsMeasuredRuns(
  before: WhiteboardEpisodeContent,
  after: WhiteboardEpisodeContent,
  timing: WhiteboardDraftTiming,
  { stepId, opIndex }: WhiteboardSequenceLocation,
  destination: number,
): boolean {
  const original = whiteboardDraftWindows(before, timing);
  const edited = whiteboardDraftWindows(after, timing);
  if (!original || !edited) return false;

  const originalRuns = new Map(
    original.timeline.entries
      .filter((entry) => entry.stepId === stepId)
      .map((entry) => [entry.opIndex, measuredRunIndex(timing, entry.sentenceId)]),
  );
  const editedEntries = edited.timeline.entries.filter((entry) => entry.stepId === stepId);
  return (
    editedEntries.length === originalRuns.size &&
    editedEntries.every((entry) => {
      const index =
        entry.opIndex === destination
          ? opIndex
          : entry.opIndex === opIndex
            ? destination
            : entry.opIndex;
      return originalRuns.get(index) === measuredRunIndex(timing, entry.sentenceId);
    })
  );
}

/** Existing shapes known to have finished drawing before this reference. */
export function whiteboardCameraTargets(
  content: WhiteboardEpisodeContent,
  { stepId, opIndex, operation }: WhiteboardSequenceLocation,
  timing: WhiteboardDraftTiming,
): string[] {
  const step = content.program.steps.find(({ id }) => id === stepId);
  if (
    !step ||
    step.ops[opIndex] !== operation ||
    operation.op !== 'refer' ||
    operation.ids.length !== 1
  )
    return [];
  const windows = whiteboardDraftWindows(content, timing)?.timeline.entries ?? [];
  const stepWindows = new Map(
    windows.filter((entry) => entry.stepId === stepId).map((entry) => [entry.opIndex, entry]),
  );
  const reference = stepWindows.get(opIndex);
  if (!reference) return [];
  const run = measuredRunIndex(timing, reference.sentenceId);
  if (run < 0) return [];
  const targets = new Set<string>();
  for (const [index, op] of step.ops.slice(0, opIndex).entries()) {
    if (op.op === 'erase') {
      if ('ids' in op) op.ids.forEach((id) => targets.delete(id));
      else targets.clear();
    } else if (op.op === 'transform') {
      targets.delete(op.target);
    } else if ('id' in op) {
      const window = stepWindows.get(index);
      if (
        (op.op === 'rect' || op.op === 'ellipse' || (op.op === 'line' && !op.arrow)) &&
        !op.groupId &&
        window &&
        measuredRunIndex(timing, window.sentenceId) === run &&
        window.startMs < window.endMs &&
        window.endMs <= reference.startMs
      ) {
        targets.add(op.id);
      } else {
        targets.delete(op.id);
      }
    }
  }
  return targets.has(operation.ids[0]!) ? [...targets] : [];
}

export function widgetCueRetimeEligible(
  source: WhiteboardEditScene,
  content: WhiteboardEpisodeContent,
  { stepId, opIndex, operation }: WhiteboardSequenceLocation,
): boolean {
  if (
    operation.op !== 'widget' ||
    !operation.cue ||
    operation.groupId ||
    operation.expect ||
    operation.params?.ask ||
    (operation.params?.interactive !== undefined && operation.params.interactive !== 'none') ||
    source.actions?.some(
      (action) =>
        action.type === 'activity' && action.whiteboardWidgetInput?.widgetId === operation.id,
    )
  )
    return false;
  const stepIndex = content.program.steps.findIndex(({ id }) => id === stepId);
  if (stepIndex < 0) return false;
  const preceding = [
    ...content.program.steps.slice(0, stepIndex).flatMap(({ ops }) => ops),
    ...content.program.steps[stepIndex]!.ops.slice(0, opIndex),
  ];
  const initial = preceding.findLastIndex((op) => op.op === 'widget' && op.id === operation.id);
  const prior = preceding[initial];
  if (
    prior?.op !== 'widget' ||
    prior.kind !== operation.kind ||
    prior.groupId ||
    prior.expect ||
    prior.params?.ask ||
    prior.params?.interactive !== 'none'
  )
    return false;
  const owns = (id: string) => id === operation.id || id.startsWith(`${operation.id}.`);
  return preceding.slice(initial + 1).every((op) => {
    if (op.op !== 'erase') return true;
    return 'ids' in op && !op.ids.some(owns);
  });
}

export function applyWhiteboardSequenceChange(
  source: WhiteboardEditScene,
  content: WhiteboardEpisodeContent,
  location: WhiteboardSequenceLocation,
  change: WhiteboardSequenceChange,
  predecessors: readonly WhiteboardEpisodeContent[],
  boundTiming: WhiteboardDraftTiming | null,
): SequenceEditResult {
  const { stepId, opIndex, operation } = location;
  const step = content.program.steps.find(({ id }) => id === stepId);
  if (!step || step.ops[opIndex] !== operation) return { ok: false, reason: 'sequence' };

  const timing = boundTiming?.source === source ? boundTiming : null;
  const ops = [...step.ops];
  let destination = opIndex;

  if (change.kind === 'move') {
    destination += change.direction;
    const adjacent = ops[destination];
    if (
      Math.abs(change.direction) !== 1 ||
      !adjacent ||
      changesWidgetLifecycle(operation, adjacent) ||
      // The stored origins name each writing of one object in order.
      (content.program.boardLinks && writtenObject(operation) === writtenObject(adjacent))
    )
      return { ok: false, reason: 'sequence' };

    const actions = source.actions ?? [];
    if (
      !timing &&
      step.sentences.length > 0 &&
      (actions.some(({ type }) => type === 'pause' || type === 'activity') ||
        actions.filter(({ type }) => type === 'speech').length > 1)
    )
      return { ok: false, reason: 'timing' };

    ops[opIndex] = adjacent;
    ops[destination] = operation;
  } else if (change.kind === 'camera-target') {
    if (!timing) return { ok: false, reason: 'timing' };
    if (
      operation.op !== 'refer' ||
      !whiteboardCameraTargets(content, location, timing).includes(change.targetId)
    )
      return { ok: false, reason: 'sequence' };
    if (operation.ids[0] === change.targetId) return { ok: true, content };
    ops[opIndex] = { ...operation, ids: [change.targetId] };
  } else {
    const before = operation.cue;
    const after = change.cue;
    if (!before || !timing) return { ok: false, reason: 'timing' };
    if (
      operation.op === 'widget' &&
      (!widgetCueRetimeEligible(source, content, location) ||
        before.text !== after.text ||
        (before.occurrence ?? 1) !== (after.occurrence ?? 1))
    )
      return { ok: false, reason: 'sequence' };
    if (
      before.sentenceId === after.sentenceId &&
      before.text === after.text &&
      (before.occurrence ?? 1) === (after.occurrence ?? 1)
    )
      return { ok: true, content };

    ops[opIndex] = {
      ...operation,
      cue: {
        sentenceId: after.sentenceId,
        text: after.text,
        ...(after.occurrence !== undefined ? { occurrence: after.occurrence } : {}),
      },
    };
  }

  const program = {
    ...content.program,
    steps: content.program.steps.map((item) => (item === step ? { ...item, ops } : item)),
  };
  const next = {
    ...content,
    program:
      destination === opIndex ? program : swapBoardPlaces(program, stepId, opIndex, destination),
  };
  if (!isValidWhiteboardDraft(source, next, predecessors)) return { ok: false, reason: 'sequence' };
  if (timing && !keepsMeasuredRuns(content, next, timing, location, destination))
    return { ok: false, reason: 'timing' };
  if (timing && change.kind === 'cue' && operation.op === 'widget') {
    const otherWindows = (value: WhiteboardEpisodeContent) =>
      whiteboardDraftWindows(value, timing)?.timeline.entries.filter(
        (entry) => entry.stepId !== stepId || entry.opIndex !== opIndex,
      );
    if (!isEqual(otherWindows(content), otherWindows(next))) return { ok: false, reason: 'timing' };
  }
  return { ok: true, content: next };
}
