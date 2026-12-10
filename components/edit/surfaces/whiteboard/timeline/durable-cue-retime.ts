import type { WhiteboardCue, WhiteboardEpisodeContent, WhiteboardOp } from '@openmaic/dsl';
import { isEqual } from 'lodash';

import { isEditableWhiteboardOperation } from '@/lib/edit/whiteboard-episode-properties';
import type { WhiteboardEditScene } from '../whiteboard-edit-properties';
import {
  measuredRunIndex,
  readWhiteboardDraftTiming,
  whiteboardDraftWindows,
  type WhiteboardDraftTiming,
} from './draft-timing';
import { applyWhiteboardSequenceChange, type WhiteboardSequenceLocation } from './sequence-edits';

interface CueRetime {
  location: WhiteboardSequenceLocation;
  before: WhiteboardCue;
  after: WhiteboardCue;
}

/** Identify one existing drawing cue whose words and occurrence stay exact. */
export function whiteboardCueRetimeDelta(
  before: WhiteboardEpisodeContent,
  after: WhiteboardEpisodeContent,
): CueRetime | null {
  let retime: CueRetime | null = null;
  const steps = after.program.steps.map((step, stepIndex) => {
    const originalStep = before.program.steps[stepIndex];
    const ops = step.ops.map((operation, opIndex): WhiteboardOp => {
      const original = originalStep?.ops[opIndex];
      if (
        retime ||
        !original ||
        (!isEditableWhiteboardOperation(original) && original.op !== 'widget')
      )
        return operation;
      const cue = original.cue;
      const next = operation.cue;
      if (
        !cue ||
        !next ||
        cue.sentenceId === next.sentenceId ||
        cue.text !== next.text ||
        (cue.occurrence ?? 1) !== (next.occurrence ?? 1)
      )
        return operation;
      retime = {
        location: { stepId: step.id, opIndex, operation: original },
        before: cue,
        after: next,
      };
      return { ...operation, cue };
    });
    return { ...step, ops };
  });
  return retime && isEqual(before, { ...after, program: { ...after.program, steps } })
    ? retime
    : null;
}

/** Reuse C1 and AU04 on the authored operations and the scene’s saved sentence measurements. */
export async function verifyWhiteboardCueRetime(
  source: WhiteboardEditScene,
  candidate: WhiteboardEpisodeContent,
  retime: CueRetime,
  predecessors: readonly WhiteboardEpisodeContent[],
): Promise<WhiteboardDraftTiming | null> {
  const timing = await readWhiteboardDraftTiming(source);
  if (!timing) return null;
  const runIndex = measuredRunIndex(timing, retime.before.sentenceId);
  if (runIndex < 0 || runIndex !== measuredRunIndex(timing, retime.after.sentenceId)) return null;

  const rebuilt = applyWhiteboardSequenceChange(
    source,
    source.content,
    retime.location,
    { kind: 'cue', cue: retime.after },
    predecessors,
    timing,
  );
  if (!rebuilt.ok || !isEqual(rebuilt.content, candidate)) return null;

  const matches = ({ stepId, opIndex }: { stepId: string; opIndex: number }) =>
    stepId === retime.location.stepId && opIndex === retime.location.opIndex;
  const before = whiteboardDraftWindows(source.content, timing)?.timeline.entries;
  const after = whiteboardDraftWindows(candidate, timing)?.timeline.entries;
  const oldWindow = before?.find(matches);
  const newWindow = after?.find(matches);
  if (
    !before ||
    !after ||
    !oldWindow ||
    !newWindow ||
    oldWindow.sentenceId !== retime.before.sentenceId ||
    newWindow.sentenceId !== retime.after.sentenceId ||
    newWindow.endMs <= newWindow.startMs ||
    oldWindow.endMs <= oldWindow.startMs ||
    isEqual([oldWindow.startMs, oldWindow.endMs], [newWindow.startMs, newWindow.endMs]) ||
    !isEqual(
      before.filter((entry) => !matches(entry)),
      after.filter((entry) => !matches(entry)),
    )
  )
    return null;
  return timing;
}
