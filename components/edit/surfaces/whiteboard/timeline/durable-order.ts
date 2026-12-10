import type { WhiteboardEpisodeContent, WhiteboardOp } from '@openmaic/dsl';
import { isEqual } from 'lodash';

import { independentWhiteboardPaint } from '@/lib/server/teaching-package/whiteboard-episode/checker';
import type { WhiteboardEditScene } from '../whiteboard-edit-properties';
import {
  measuredRunIndex,
  readWhiteboardDraftTiming,
  whiteboardDraftWindows,
  type WhiteboardDraftTiming,
} from './draft-timing';
import { applyWhiteboardSequenceChange, type WhiteboardSequenceLocation } from './sequence-edits';

type Rectangle = Extract<WhiteboardOp, { op: 'rect' }>;

interface AdjacentSwap {
  location: WhiteboardSequenceLocation;
  rectangles: readonly [Rectangle, Rectangle];
}

function independentRectangle(op: WhiteboardOp | undefined): op is Rectangle {
  return op?.op === 'rect' && !op.fill && !op.cue && !op.groupId;
}

/** Match an exact adjacent exchange without changing any stored drawing, step or sentence. */
export function whiteboardAdjacentOrderDelta(
  before: WhiteboardEpisodeContent,
  after: WhiteboardEpisodeContent,
): AdjacentSwap | null {
  let result: AdjacentSwap | null = null;
  const steps = after.program.steps.map((step, index) => {
    const original = before.program.steps[index];
    const at = step.ops.findIndex((op, opIndex) => !isEqual(op, original?.ops[opIndex]));
    if (result || at < 0) return step;
    const first = original?.ops[at];
    const second = original?.ops[at + 1];
    if (
      !independentRectangle(first) ||
      !independentRectangle(second) ||
      first.id === second.id ||
      !isEqual(step.ops[at], second) ||
      !isEqual(step.ops[at + 1], first)
    )
      return step;
    const ops = [...step.ops];
    [ops[at], ops[at + 1]] = [first, second];
    result = {
      location: { stepId: step.id, opIndex: at, operation: first },
      rectangles: [first, second],
    };
    return { ...step, ops };
  });
  return result && isEqual(before, { ...after, program: { ...after.program, steps } })
    ? result
    : null;
}

function usesSwappedIdentity(op: WhiteboardOp, ids: ReadonlySet<string>): boolean {
  switch (op.op) {
    case 'refer':
      return op.ids.some((id) => ids.has(id));
    case 'erase':
      return 'ids' in op && op.ids.some((id) => ids.has(id));
    case 'connector':
      return ids.has(op.from) || ids.has(op.to);
    case 'transform':
    case 'spotlight':
    case 'laser':
      return ids.has(op.target);
    default:
      return 'id' in op && ids.has(op.id);
  }
}

export async function verifyWhiteboardAdjacentOrder(
  source: WhiteboardEditScene,
  candidate: WhiteboardEpisodeContent,
  swap: AdjacentSwap,
  predecessors: readonly WhiteboardEpisodeContent[],
  successors: readonly WhiteboardEpisodeContent[],
): Promise<WhiteboardDraftTiming | null> {
  const actions = source.actions ?? [];
  const firstRun = actions.findIndex(({ type }) => type === 'speech');
  if (
    firstRun < 0 ||
    actions.slice(0, firstRun).some(({ type }) => type === 'pause' || type === 'activity')
  ) {
    return null;
  }
  const timing = await readWhiteboardDraftTiming(source);
  const step = source.content.program.steps.find(({ id }) => id === swap.location.stepId);
  if (
    !timing ||
    !step?.sentences.length ||
    step.sentences.some(({ id }) => measuredRunIndex(timing, id) !== 0)
  )
    return null;
  const ids = new Set(swap.rectangles.map(({ id }) => id));
  for (const episode of [...predecessors, source.content, ...successors]) {
    for (const { id, ops } of episode.program.steps) {
      for (const [opIndex, op] of ops.entries()) {
        const selected =
          episode === source.content &&
          id === step.id &&
          (opIndex === swap.location.opIndex || opIndex === swap.location.opIndex + 1);
        if (!selected && usesSwappedIdentity(op, ids)) return null;
      }
    }
  }

  const applied = applyWhiteboardSequenceChange(
    source,
    source.content,
    swap.location,
    { kind: 'move', direction: 1 },
    predecessors,
    timing,
  );
  if (
    !applied.ok ||
    !isEqual(applied.content, candidate) ||
    !independentWhiteboardPaint(source.content, predecessors, step.id, swap.location.opIndex)
  )
    return null;

  const original = whiteboardDraftWindows(source.content, timing)?.timeline.entries;
  const updated = whiteboardDraftWindows(candidate, timing)?.timeline.entries;
  const first = original?.find(
    ({ stepId, opIndex }) => stepId === step.id && opIndex === swap.location.opIndex,
  );
  const second = original?.find(
    ({ stepId, opIndex }) => stepId === step.id && opIndex === swap.location.opIndex + 1,
  );
  if (
    !first ||
    !second ||
    first.sentenceId !== second.sentenceId ||
    first.endMs > second.startMs ||
    first.startMs >= first.endMs ||
    second.startMs >= second.endMs ||
    !isEqual(original, updated)
  )
    return null;
  return timing;
}
