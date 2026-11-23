/**
 * Lecture whiteboard plan rev 4 W4 (§5.9, R3-10), the pre-audio sacred screen. Before
 * physics and chemistry get the board: a Scene whose board drawings show a verse or a
 * hadith loses its whole board (every `wb_*` Action), and keeps its speech, which
 * stands alone by D-5 and is repaired by `stripSacredNarration` after this. It runs in
 * the three generation paths after every list rewrite and before S-6, TTS and the
 * alignment stamp, so a board quote never reaches audio, a stamp or a package.
 */
import { createLogger } from '@/lib/logger';
import { withoutLectureBoard } from '@/lib/whiteboard/lecture-board-delivery';
import { lectureBoardShowsSacredText, type SacredQuote } from './sacred-text';

const log = createLogger('LectureBoardSacredScreen');

/** Removes the Scene's board when it shows a verse or hadith; true when it did. */
export function screenLectureBoardSacredText(
  scene: { actions?: unknown },
  quotes: readonly SacredQuote[],
): boolean {
  if (!Array.isArray(scene.actions) || !lectureBoardShowsSacredText(scene.actions, quotes)) {
    return false;
  }
  // The same removal as a learner read and the video export (D-5).
  scene.actions = withoutLectureBoard(scene).actions;
  // §5.11: a code only, never the board text.
  log.warn('WB_SACRED_TEXT_REMOVED');
  return true;
}
