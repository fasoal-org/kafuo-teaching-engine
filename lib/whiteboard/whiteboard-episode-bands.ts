import { BOARD_BASE, type PPTShapeElement, type WhiteboardEpisodeMeasuredBox } from '@openmaic/dsl';
import {
  boardRenderedRange,
  buildBoardBandIndex,
  lookupBoardBands,
  type BoardBandIndex,
  type BoardBandRange,
} from './board-band-index';

// The upstream SVG and the Camera sheet use the same aspect ratio in different units.
const SVG_SCALE = 1600 / BOARD_BASE.width;

/** Index the measured ink in Camera bands while leaving the native SVG geometry intact. */
export function buildWhiteboardEpisodeBandIndex(
  boxes: readonly WhiteboardEpisodeMeasuredBox[],
): BoardBandIndex {
  // The shared index accepts slide elements. Its unrotated shape span is the box itself.
  const spans = boxes.map(
    ({ id, x, y, w, h }): PPTShapeElement => ({
      type: 'shape',
      id,
      left: x / SVG_SCALE,
      top: y / SVG_SCALE,
      width: w / SVG_SCALE,
      height: h / SVG_SCALE,
      rotate: 0,
      viewBox: [0, 0],
      path: '',
      fill: '',
      fixedRatio: false,
    }),
  );
  return buildBoardBandIndex(spans);
}

export interface WhiteboardEpisodeBandWindow {
  /** Exact visible SVG window, in native units. */
  top: number;
  height: number;
  /** Overscanned band range, with edges in native units. */
  rendered: BoardBandRange;
  candidateIds: ReadonlySet<string>;
}

/** Find candidates across all covered bands without cutting or reordering any SVG ink. */
export function whiteboardEpisodeBandWindow(
  index: BoardBandIndex,
  top: number,
  height: number,
): WhiteboardEpisodeBandWindow {
  if (!Number.isFinite(top) || top < 0 || !(height > 0) || !Number.isFinite(top + height)) {
    throw new RangeError('Invalid SVG board viewport');
  }
  const band = boardRenderedRange(top / SVG_SCALE, (top + height) / SVG_SCALE);
  const rendered = {
    ...band,
    top: band.top * SVG_SCALE,
    bottom: band.bottom * SVG_SCALE,
  };
  return {
    top,
    height,
    rendered,
    candidateIds: lookupBoardBands(index, rendered.first, rendered.last),
  };
}
