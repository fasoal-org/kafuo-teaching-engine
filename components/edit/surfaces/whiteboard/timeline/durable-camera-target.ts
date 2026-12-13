import type { WhiteboardEpisodeContent } from '@openmaic/dsl';
import { isEqual } from 'lodash';
import type { WhiteboardEditScene } from '../whiteboard-edit-properties';
import { readWhiteboardDraftTiming, whiteboardDraftWindows } from './draft-timing';
import { applyWhiteboardSequenceChange, type WhiteboardSequenceLocation } from './sequence-edits';

interface CameraRetarget {
  location: WhiteboardSequenceLocation;
  targetId: string;
}

/** Match exactly one authored single-target Camera edit. The cue stays intact. */
export function whiteboardCameraTargetDelta(
  before: WhiteboardEpisodeContent,
  after: WhiteboardEpisodeContent,
): CameraRetarget | null {
  let change: CameraRetarget | null = null;
  const steps = after.program.steps.map((step, stepIndex) => ({
    ...step,
    ops: step.ops.map((operation, opIndex) => {
      const prior = before.program.steps[stepIndex]?.ops[opIndex];
      if (
        change ||
        prior?.op !== 'refer' ||
        operation.op !== 'refer' ||
        prior.ids.length !== 1 ||
        operation.ids.length !== 1 ||
        prior.ids[0] === operation.ids[0]
      )
        return operation;
      change = {
        location: { stepId: step.id, opIndex, operation: prior },
        targetId: operation.ids[0]!,
      };
      return { ...operation, ids: prior.ids };
    }),
  }));
  return change && isEqual(before, { ...after, program: { ...after.program, steps } })
    ? change
    : null;
}

export async function verifyWhiteboardCameraTarget(
  source: WhiteboardEditScene,
  candidate: WhiteboardEpisodeContent,
  change: CameraRetarget,
  predecessors: readonly WhiteboardEpisodeContent[],
) {
  const timing = await readWhiteboardDraftTiming(source);
  if (!timing) return null;
  const applied = applyWhiteboardSequenceChange(
    source,
    source.content,
    change.location,
    { kind: 'camera-target', targetId: change.targetId },
    predecessors,
    timing,
  );
  const previous = whiteboardDraftWindows(source.content, timing);
  const updated = whiteboardDraftWindows(candidate, timing);
  return applied.ok && isEqual(applied.content, candidate) && previous && isEqual(previous, updated)
    ? timing
    : null;
}
