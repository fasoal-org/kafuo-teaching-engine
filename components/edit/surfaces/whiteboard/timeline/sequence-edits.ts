import type { WhiteboardCue, WhiteboardEpisodeContent, WhiteboardOp } from '@openmaic/dsl';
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
  | { readonly kind: 'cue'; readonly cue: WhiteboardCue };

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
      changesWidgetLifecycle(operation, adjacent)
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
  } else {
    const before = operation.cue;
    const after = change.cue;
    if (!before || !timing) return { ok: false, reason: 'timing' };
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

  const next = {
    ...content,
    program: {
      ...content.program,
      steps: content.program.steps.map((item) => (item === step ? { ...item, ops } : item)),
    },
  };
  if (!isValidWhiteboardDraft(source, next, predecessors)) return { ok: false, reason: 'sequence' };
  if (timing && !keepsMeasuredRuns(content, next, timing, location, destination))
    return { ok: false, reason: 'timing' };
  return { ok: true, content: next };
}
