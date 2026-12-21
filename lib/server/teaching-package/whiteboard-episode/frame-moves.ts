import type { WhiteboardProgramStep } from '@openmaic/dsl';

// Layout emits one geometric transform per live member of a moving frame.
// Schedule the frame once, then give every member its exact window. This also
// keeps unaligned audio and subsequent pen strokes on their original clock.
export function createFrameMoveTracker() {
  const groups = new Map<string, string>();
  const frames = new Set<string>();
  return (step: WhiteboardProgramStep) => {
    const followers = new Map<number, number[]>();
    let lead = -1;
    for (const [index, op] of step.ops.entries()) {
      if ('id' in op && 'groupId' in op && op.groupId) {
        groups.set(op.id, op.groupId);
        if (op.op === 'rect' || op.id.startsWith('wbfig_')) frames.add(op.id);
      }
      const parent = step.ops[lead];
      if (
        op.op === 'transform' &&
        op.kind === 'geometric' &&
        parent?.op === 'transform' &&
        parent.kind === 'geometric' &&
        frames.has(parent.target) &&
        parent.target !== op.target &&
        groups.get(parent.target) === groups.get(op.target) &&
        (parent.dx ?? 0) === (op.dx ?? 0) &&
        (parent.dy ?? 0) === (op.dy ?? 0) &&
        parent.cue?.sentenceId === op.cue?.sentenceId &&
        parent.cue?.text === op.cue?.text &&
        parent.cue?.occurrence === op.cue?.occurrence
      ) {
        const members = followers.get(lead) ?? [];
        members.push(index);
        followers.set(lead, members);
      } else lead = index;
    }
    return followers;
  };
}
