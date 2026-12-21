import type { WhiteboardOp } from '@openmaic/dsl';

type LocalInk<T> = T extends { op: 'line' | 'ellipse' | 'rect' | 'write' }
  ? Omit<T, 'id' | 'groupId' | 'cue'>
  : never;

/** Native strokes and labels in the figure's local coordinate system. */
export type FigureInk = LocalInk<WhiteboardOp>;
export interface FigurePart {
  key: string;
  ink: FigureInk[];
}
