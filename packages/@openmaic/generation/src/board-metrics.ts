/**
 * The lecture board's ONE size estimate lives in `@openmaic/dsl` (`board-metrics.ts`), the
 * package the board guard, the Teaching Engine's layout screen and the player all share.
 * Re-exported so every importer of this module keeps its import.
 */
export {
  BOARD_MIN_OVERLAP_AREA_PX,
  LATEX_DEFAULT,
  TEXT_DEFAULT,
  boardBoxesOverlap,
  boardContentBox,
  boardOverlapArea,
  boardPlainText,
  boardTextLineWidth,
  effectiveTextHeight,
} from '@openmaic/dsl';
export type { BoardContentBox, BoardContentKind } from '@openmaic/dsl';
