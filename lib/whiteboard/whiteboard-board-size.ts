/**
 * Which of a board's measured widths fits a window, and how much of that board the window
 * shows. The board is never zoomed: its scale follows only the window's own size. The Flutter
 * player has the same rule (`runner_whiteboard_board_size.dart`); the shared cases in
 * `tests/fixtures/whiteboard-episode/board-sizes.json` keep both equal.
 */
import { whiteboardBoardWidths, type WhiteboardProgram } from '@openmaic/dsl';

export interface WhiteboardBoardSize {
  /** One of the program's measured widths. */
  readonly width: number;
  /** The height of the window in board units. */
  readonly viewHeight: number;
  /** Screen pixels for one board unit. */
  readonly scale: number;
}

/**
 * 13 pixels on a screen is still readable. The smallest writing is 31 units on the board of an
 * upright phone and 28 on the others, as the server plans them. Below that scale a window takes
 * a narrower board, or shows less of the planned view.
 */
const readableScale = (width: number) => 13 / (width < 1000 ? 31 : 28);

/** The board shape a window is closest to: wide, near square, or tall. */
function wanted(aspect: number): number {
  if (aspect >= 1.25) return 1600;
  return aspect >= 0.85 ? 1100 : 760;
}

/** The widths every episode on one board was measured for, widest first. */
export function sharedBoardWidths(
  programs: readonly Pick<WhiteboardProgram, 'boardView' | 'boardLayouts' | 'steps'>[],
): number[] {
  const [first, ...rest] = programs.map(whiteboardBoardWidths);
  return (first ?? []).filter((width) => rest.every((widths) => widths.includes(width)));
}

/** Null when no board is readable in this window. It is never made smaller than that. */
export function fitWhiteboardBoard(
  sizes: readonly { readonly width: number; readonly height: number }[],
  window: { readonly width: number; readonly height: number },
): WhiteboardBoardSize | null {
  if (!sizes.length || !(window.width > 0) || !(window.height > 0)) return null;
  const readable = [...sizes]
    .sort((a, b) => b.width - a.width)
    .filter(({ width }) => window.width / width >= readableScale(width));
  const aim = wanted(window.width / window.height);
  // Without a board of that shape, the nearest wider one that is still readable.
  const fit = readable.find(({ width }) => width <= aim) ?? readable.at(-1);
  if (!fit) return null;
  const { width, height } = fit;
  const scale = Math.min(
    window.width / width,
    Math.max(window.height / height, readableScale(width)),
  );
  // The SVG fits both dimensions. Rounding the height up must never reduce
  // the actual text scale below the minimum.
  const viewHeight = Math.min(
    Math.round(window.height / scale),
    Math.floor(window.height / readableScale(width)),
  );
  if (viewHeight < 1) return null;
  return { width, viewHeight, scale: Math.min(window.width / width, window.height / viewHeight) };
}

/** A point of the window, on the board. Null outside the board. */
export function boardPointAt(
  size: WhiteboardBoardSize,
  window: { readonly width: number; readonly height: number },
  point: { readonly x: number; readonly y: number },
  top: number,
): { x: number; y: number } | null {
  const x = (point.x - (window.width - size.width * size.scale) / 2) / size.scale;
  const y = point.y / size.scale;
  return x >= 0 && x <= size.width && y >= 0 && y <= size.viewHeight ? { x, y: y + top } : null;
}
