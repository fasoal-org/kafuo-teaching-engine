import {
  whiteboardEpisodeGeometryAt,
  whiteboardEpisodeTeachingTarget,
  type TeachingTarget,
  type WhiteboardCue,
  type WhiteboardEpisodeMeasuredBox,
  type WhiteboardEpisodeOpPosition,
  type WhiteboardProgram,
} from '@openmaic/dsl';

export interface WhiteboardEpisodeCameraFrame {
  /** The cue for which the host requested these live renderer measurements. */
  position: WhiteboardEpisodeOpPosition;
  boxes: readonly WhiteboardEpisodeMeasuredBox[];
}

export interface WhiteboardEpisodeCameraCueTarget {
  cue?: WhiteboardCue;
  target: TeachingTarget;
}

/** Resolve an authored cue against its own frame for the existing Camera to follow. */
export function resolveWhiteboardEpisodeCameraCue(
  programs: readonly WhiteboardProgram[],
  position: WhiteboardEpisodeOpPosition,
  frame: WhiteboardEpisodeCameraFrame,
): WhiteboardEpisodeCameraCueTarget | null {
  if (
    frame.position.episodeId !== position.episodeId ||
    frame.position.stepId !== position.stepId ||
    frame.position.opIndex !== position.opIndex
  ) {
    return null;
  }

  const geometry = whiteboardEpisodeGeometryAt(programs, position, frame.boxes);
  if (!geometry) return null;
  const target = whiteboardEpisodeTeachingTarget(geometry);
  if (!target) return null;
  return { target, ...(geometry.op.cue ? { cue: geometry.op.cue } : {}) };
}
