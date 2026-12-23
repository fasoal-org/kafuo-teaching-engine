import {
  isWhiteboardEpisodeContent,
  WHITEBOARD_EPISODE_FORMAT_VERSION,
  type WhiteboardProgram,
} from '@openmaic/dsl';
import type { WhiteboardBridgeEpisode } from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';

/** The delivered boards as the camera reads them, or null when one of them is not valid. */
export function whiteboardCameraPrograms(
  episode: WhiteboardBridgeEpisode,
  predecessors: readonly WhiteboardBridgeEpisode[] = [],
): WhiteboardProgram[] | null {
  // Replay boards carry no authored cues. Their transient effects do not change
  // Camera geometry and need no place in the authored-program validation.
  const previous = predecessors.map(({ program }) => ({
    ...program,
    steps: program.steps.map((step) => ({
      ...step,
      ops: step.ops.filter(({ op }) => op !== 'spotlight' && op !== 'laser' && op !== 'mark'),
    })),
  }));
  const current = {
    ...episode.program,
    steps: episode.program.steps.map((step, index) =>
      index === episode.program.steps.length - 1
        ? step
        : { ...step, ops: step.ops.filter((op) => op.op !== 'mark' || op.cue) },
    ),
  };
  const contents = [...previous, current].map((program) => ({
    type: 'whiteboard-episode',
    formatVersion: WHITEBOARD_EPISODE_FORMAT_VERSION,
    program,
  }));
  return contents.every(isWhiteboardEpisodeContent) ? contents.map(({ program }) => program) : null;
}
