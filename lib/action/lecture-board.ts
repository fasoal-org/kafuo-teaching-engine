/**
 * Lecture whiteboard ownership, W1 (whiteboard plan rev 4 §5.7). The lecture draws on
 * the shared `stage.whiteboard` like chat does; this module only records whether a
 * lecture phase holds the board (`active`) and a fence `epoch` that a delayed lecture
 * write rechecks. Module state, no store change. W2 replaces it with a lecture board.
 */
import { useCanvasStore } from '@/lib/store/canvas';

let active = false;
let epoch = 0;
/** Empties the board through the ActionEngine that opened it (its own Stage API). */
let emptyBoard: (() => void) | null = null;

/** The current fence; a lecture write after a wait skips when it changed. */
export function lectureBoardEpoch(): number {
  return epoch;
}

/** A lecture-origin open, explicit or implicit. */
export function markLectureBoardOpen(empty: () => void): void {
  active = true;
  emptyBoard = empty;
}

/** A lecture-origin close. */
export function markLectureBoardClosed(): void {
  active = false;
}

/** Seek and interrupt: no earlier lecture write lands after this point. */
export function fenceLectureBoard(): void {
  epoch += 1;
  useCanvasStore.getState().setWhiteboardClearing(false);
}

/** Scene entry and engine stop: fence, then close and empty a board the lecture holds. */
export function endLectureBoard(): void {
  fenceLectureBoard();
  if (!active) return;
  active = false;
  useCanvasStore.getState().setWhiteboardOpen(false);
  emptyBoard?.();
}
