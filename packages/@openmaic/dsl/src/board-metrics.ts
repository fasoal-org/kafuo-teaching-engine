/**
 * The lecture board's ONE size estimate (owner, 7 Dec 2026: math 214 lost boards because the
 * guard placed lines with one size and the validation screen measured them with another).
 *
 * The g5.v16 board guard places content with these numbers and the Teaching Engine's layout
 * screen (`lib/server/teaching-package/visual-validation/board-layout.ts`) measures with
 * them, so a board the guard calls free of overlap is one the screen passes. The numbers
 * are exactly the screen's of 7 Dec 2026: text 400 × 100 at font 18 when a field is
 * missing, formula 400 × 80, a table by its own box, and a text box's rendered height
 * `min(height, lines × fontSize × 1.4 + 8)` with `lines = ceil(chars × fontSize × 0.55 / width)`.
 *
 * Pure and dependency-free.
 */

export const TEXT_DEFAULT = { width: 400, height: 100, fontSize: 18 } as const;
export const LATEX_DEFAULT = { width: 400, height: 80 } as const;
/** Two content boxes overlap when they share at least this area (the slide check's value). */
export const BOARD_MIN_OVERLAP_AREA_PX = 100;

export type BoardContentKind = 'text' | 'latex' | 'table';

export interface BoardContentBox {
  kind: BoardContentKind;
  x: number;
  y: number;
  width: number;
  height: number;
}

const finiteOr = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

/** Visible text of a board string (HTML tags dropped, entities for &, <, >, nbsp). */
export function boardPlainText(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The rendered height of a text box. */
export function effectiveTextHeight(
  content: string,
  width: number,
  height: number,
  fontSize: number,
): number {
  const chars = [...content].length;
  const lines = Math.max(1, Math.ceil((chars * fontSize * 0.55) / Math.max(width, 1)));
  return Math.min(height, lines * fontSize * 1.4 + 8);
}

/** The width one line of `chars` characters needs at `fontSize` (the same 0.55 factor). */
export function boardTextLineWidth(chars: number, fontSize: number): number {
  return chars * fontSize * 0.55;
}

/**
 * The content box of one board drawing as the layout screen measures it: a `wb_draw_text`
 * (effective height), a `wb_draw_latex` (declared box, defaults 400 × 80) or a
 * `wb_draw_table` (its own box). Anything else (a line, a shape, a transform, a delete) is
 * not content: null.
 */
export function boardContentBox(action: {
  type?: unknown;
  content?: unknown;
  x?: unknown;
  y?: unknown;
  width?: unknown;
  height?: unknown;
  fontSize?: unknown;
}): BoardContentBox | null {
  const x = finiteOr(action.x, 0);
  const y = finiteOr(action.y, 0);
  if (action.type === 'wb_draw_text') {
    const width = finiteOr(action.width, TEXT_DEFAULT.width);
    const height = effectiveTextHeight(
      boardPlainText(action.content),
      width,
      finiteOr(action.height, TEXT_DEFAULT.height),
      finiteOr(action.fontSize, TEXT_DEFAULT.fontSize),
    );
    return { kind: 'text', x, y, width, height };
  }
  if (action.type === 'wb_draw_latex') {
    return {
      kind: 'latex',
      x,
      y,
      width: finiteOr(action.width, LATEX_DEFAULT.width),
      height: finiteOr(action.height, LATEX_DEFAULT.height),
    };
  }
  if (action.type === 'wb_draw_table') {
    return {
      kind: 'table',
      x,
      y,
      width: finiteOr(action.width, 0),
      height: finiteOr(action.height, 0),
    };
  }
  return null;
}

type Rect = { x: number; y: number; width: number; height: number };

/** The shared area of two boxes (0 when they only touch). */
export function boardOverlapArea(a: Rect, b: Rect): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > 0 && height > 0 ? width * height : 0;
}

/** Whether two content boxes overlap as the layout screen counts it. */
export function boardBoxesOverlap(a: Rect, b: Rect): boolean {
  return boardOverlapArea(a, b) >= BOARD_MIN_OVERLAP_AREA_PX;
}
