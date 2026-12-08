/**
 * The band index of the expandable lecture board, the ranges its presentation is built
 * from, and the bounded projection of one element.
 *
 * The expandable board is drawn the size of the viewport whatever its height. Three pure
 * pieces make that possible:
 *
 * - **Bands and ranges.** A band is a horizontal strip of 562.5 logical units. The rendered
 *   range is the bands that cover what is on screen, plus one band above and one below.
 *   Every position the presentation hands to the browser is taken relative to the top of
 *   that range (the render origin), so it stays small however far down the board is.
 * - **The index.** It answers one question: which elements meet a range of bands. An
 *   element is registered in every band its vertical span touches, so a tall element that
 *   starts above a range is found through any band it passes. An element that touches many
 *   bands is stored once, in an interval tree, with the same lookup result. An element
 *   whose span cannot be computed is returned by every lookup: the index never hides one.
 * - **The projection.** An element no larger than a fixed size is handed to the renderer
 *   as stored, moved to local coordinates. A larger one is cut to a bounded fragment that
 *   draws the same ink inside the window, so no box, offset or SVG dimension grows with the
 *   element's height or with its distance from the top of the board.
 *
 * Nothing here is a limit on content. The numbers decide how an element is stored and
 * drawn, never whether it is.
 *
 * Pure: no store, no DOM.
 */
import { BOARD_BASE, boardPlainText } from '@openmaic/dsl';
import type {
  PPTElement,
  PPTLatexElement,
  PPTLineElement,
  PPTShapeElement,
  PPTTableElement,
  PPTTextElement,
  TableCell,
} from '@openmaic/dsl';

/** The height of one band: the base sheet's height. */
export const BOARD_BAND = BOARD_BASE.height;

/**
 * An element that touches more bands than this is stored once, in the interval tree,
 * instead of once in each band. A storage choice with the same lookup result.
 */
export const BOARD_TALL_BANDS = 8;

/**
 * The largest height (and, for a line, width) the renderer is given as stored. A larger
 * element is projected to a fragment. The same number as the tall list, in logical units.
 */
export const BOARD_BOUNDED_SIZE = BOARD_TALL_BANDS * BOARD_BAND;

/**
 * How far outside the window a fragment is cut, so that a cut edge, with its border, never
 * lies inside the window. A line adds its stroke and its arrowhead to it.
 */
export const BOARD_FRAGMENT_PAD = 64;

const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

// ==================== Bands and ranges ====================

/** The band a logical `y` lies in: band `k` covers `k × 562.5 … (k + 1) × 562.5`. */
export function boardBandOf(y: number): number {
  const band = Math.floor(y / BOARD_BAND);
  // The division can round across a boundary; the product decides.
  if (band * BOARD_BAND > y) return band - 1;
  if ((band + 1) * BOARD_BAND <= y) return band + 1;
  return band;
}

/** A run of bands, with the logical range they cover. */
export interface BoardBandRange {
  first: number;
  last: number;
  /** `first × 562.5`: the render origin when this is the rendered range. */
  top: number;
  /** `(last + 1) × 562.5`. */
  bottom: number;
}

/**
 * The rendered range of a visible range: the bands that cover it, plus one band above and
 * one below. A visible range that ends exactly on a boundary does not reach the band under
 * that boundary.
 */
export function boardRenderedRange(visibleTop: number, visibleBottom: number): BoardBandRange {
  const start = boardBandOf(Math.min(visibleTop, visibleBottom));
  const end = Math.max(visibleTop, visibleBottom);
  const endBand = boardBandOf(end);
  const covered = endBand > start && endBand * BOARD_BAND === end ? endBand - 1 : endBand;
  const first = start - 1;
  const last = covered + 1;
  return { first, last, top: first * BOARD_BAND, bottom: (last + 1) * BOARD_BAND };
}

// ==================== Spans ====================

/** The vertical range an element's ink can reach, in logical units. */
export interface BoardSpan {
  top: number;
  bottom: number;
}

/** How far an arrowhead or a dot reaches from the end it is drawn at (`LinePointMarker`). */
const markerReach = (width: number): number => 1.5 * Math.max(2, width);

/** The room a line's stroke and end markers take around its centre line. */
function strokeReach(line: PPTLineElement): number {
  const width = finite(line.width) ? Math.max(0, line.width) : 0;
  const marked = Array.isArray(line.points) && line.points.some((point) => point !== '');
  return Math.max(width / 2, marked ? markerReach(width) : 0);
}

/** Every point a line's path is drawn through, relative to the element's own place. */
function linePoints(line: PPTLineElement): [number, number][] | null {
  const points: unknown[] = [line.start, line.end];
  if (line.broken) points.push(line.broken);
  if (line.broken2) points.push(line.broken2);
  if (line.curve) points.push(line.curve);
  if (line.cubic) points.push(line.cubic[0], line.cubic[1]);
  for (const point of points) {
    if (!Array.isArray(point) || !finite(point[0]) || !finite(point[1])) return null;
  }
  return points as [number, number][];
}

/**
 * The height a text's content needs, by the board's own size estimate (0.55 of the font
 * size for each character), with the renderer's padding, line height and paragraph space.
 * It is what lets a text that runs past its stored box stay mounted while that part shows.
 *
 * The lines are counted block by block: every paragraph, list item, line break and `div`
 * starts a line of its own, however short its text, so many short paragraphs are as high
 * as their number and not as high as their characters put end to end.
 */
function textInkHeight(text: PPTTextElement): number {
  if (text.vertical || typeof text.content !== 'string' || !finite(text.width)) return 0;
  let fontSize = 0;
  for (const match of text.content.matchAll(/font-size:\s*([0-9.]+)px/g)) {
    fontSize = Math.max(fontSize, Number(match[1]));
  }
  if (!(fontSize > 0)) fontSize = 16;
  const usable = Math.max(text.width - 20, 1);
  let lines = 0;
  text.content.split(/<(?=(?:p|li|br|div)\b)/i).forEach((block, at) => {
    // Every part but the first starts inside the tag it was cut at.
    const chars = [...boardPlainText(at === 0 ? block : `<${block}`)].length;
    if (at > 0 || chars > 0) lines += Math.max(1, Math.ceil((chars * fontSize * 0.55) / usable));
  });
  const paragraphs = Math.max(1, text.content.split(/<p\b/i).length - 1);
  const lineHeight = finite(text.lineHeight) && text.lineHeight > 0 ? text.lineHeight : 1.5;
  const space = finite(text.paragraphSpace) ? Math.max(0, text.paragraphSpace) : 5;
  return Math.max(1, lines) * fontSize * lineHeight + paragraphs * space + 20;
}

/** The height a table gives a row that has none of its own (`StaticTable`). */
const tableRowMinimum = (table: PPTTableElement): number =>
  finite(table.cellMinHeight) && table.cellMinHeight >= 0 ? table.cellMinHeight : 40;

/** The height each row of a table is given before the box is shared out (`StaticTable`). */
function tableRowWeights(table: PPTTableElement): number[] {
  const rows = Array.isArray(table.data) ? table.data.length : 0;
  const heights = Array.isArray(table.rowHeights) ? table.rowHeights : [];
  const minimum = tableRowMinimum(table);
  return Array.from({ length: rows }, (_, row) => {
    const height = heights[row];
    return finite(height) && height >= 0 ? height : minimum;
  });
}

/**
 * The vertical span of one element as it is stored on the board, widened to what it can
 * draw: a box from its top to its bottom (a rotated box by its turned corners; a text and
 * a table by the height their content needs when that is more than the box); a line by its
 * two ends and control points, widened by half its stroke and by its end markers.
 *
 * `null` when a number the span is formed from is not finite.
 */
export function boardElementSpan(element: PPTElement): BoardSpan | null {
  if (!finite(element.top)) return null;
  if (element.type === 'line') {
    const points = linePoints(element);
    if (!points || !finite(element.width)) return null;
    const ys = points.map((point) => point[1]);
    const reach = strokeReach(element);
    const span = {
      top: element.top + Math.min(...ys) - reach,
      bottom: element.top + Math.max(...ys) + reach,
    };
    return finite(span.top) && finite(span.bottom) ? span : null;
  }
  const { top, height } = element;
  if (!finite(height)) return null;
  let low = Math.min(top, top + height);
  let high = Math.max(top, top + height);
  const rotate = (element as { rotate?: unknown }).rotate;
  if (finite(rotate) && rotate % 180 !== 0) {
    if (!finite(element.width)) return null;
    const angle = (rotate * Math.PI) / 180;
    const half =
      (Math.abs(element.width * Math.sin(angle)) + Math.abs(height * Math.cos(angle))) / 2;
    const centre = top + height / 2;
    low = Math.min(low, centre - half);
    high = Math.max(high, centre + half);
  }
  if (element.type === 'text') high = Math.max(high, top + textInkHeight(element));
  if (element.type === 'table') {
    high = Math.max(high, top + tableRowWeights(element).reduce((sum, row) => sum + row, 0));
  }
  return finite(low) && finite(high) ? { top: low, bottom: high } : null;
}

/** The smallest span that holds both; `null` (not computable) when either is. */
function hull(a: BoardSpan | null, b: BoardSpan | null): BoardSpan | null {
  if (!a || !b) return null;
  return { top: Math.min(a.top, b.top), bottom: Math.max(a.bottom, b.bottom) };
}

// ==================== The interval tree of tall elements ====================

/**
 * One tall element in a treap ordered by its first band, then its id. `reach` is the
 * greatest last band of the subtree, which lets a query leave out every subtree that ends
 * before the range. Nodes are never changed: an update builds the path it touches again.
 */
interface TallNode {
  readonly id: string;
  readonly first: number;
  readonly last: number;
  readonly priority: number;
  readonly left: TallNode | null;
  readonly right: TallNode | null;
  readonly reach: number;
}

/** A stable priority from the id, so the same elements always build the same tree. */
function priorityOf(id: string): number {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function tallNode(
  entry: Pick<TallNode, 'id' | 'first' | 'last' | 'priority'>,
  left: TallNode | null,
  right: TallNode | null,
): TallNode {
  return {
    id: entry.id,
    first: entry.first,
    last: entry.last,
    priority: entry.priority,
    left,
    right,
    reach: Math.max(entry.last, left?.reach ?? -Infinity, right?.reach ?? -Infinity),
  };
}

const keyOrder = (node: TallNode, first: number, id: string): number =>
  node.first !== first ? (node.first < first ? -1 : 1) : node.id < id ? -1 : node.id > id ? 1 : 0;

/** The nodes before the key (and the key itself with `through`), and the rest. */
function splitTall(
  node: TallNode | null,
  first: number,
  id: string,
  through: boolean,
): [TallNode | null, TallNode | null] {
  if (!node) return [null, null];
  const order = keyOrder(node, first, id);
  if (order < 0 || (through && order === 0)) {
    const [before, rest] = splitTall(node.right, first, id, through);
    return [tallNode(node, node.left, before), rest];
  }
  const [before, rest] = splitTall(node.left, first, id, through);
  return [before, tallNode(node, rest, node.right)];
}

function mergeTall(a: TallNode | null, b: TallNode | null): TallNode | null {
  if (!a) return b;
  if (!b) return a;
  return a.priority >= b.priority
    ? tallNode(a, a.left, mergeTall(a.right, b))
    : tallNode(b, mergeTall(a, b.left), b.right);
}

function insertTall(root: TallNode | null, id: string, first: number, last: number) {
  const [before, rest] = splitTall(root, first, id, false);
  const leaf = tallNode({ id, first, last, priority: priorityOf(id) }, null, null);
  return mergeTall(mergeTall(before, leaf), rest);
}

function removeTall(root: TallNode | null, id: string, first: number): TallNode | null {
  const [before, rest] = splitTall(root, first, id, false);
  const [, after] = splitTall(rest, first, id, true);
  return mergeTall(before, after);
}

/** Every tall element whose bands meet `first … last`. */
function queryTall(node: TallNode | null, first: number, last: number, out: Set<string>): void {
  if (!node || node.reach < first) return;
  queryTall(node.left, first, last, out);
  // The tree is ordered by first band: past the range, nothing to the right starts in it.
  if (node.first > last) return;
  if (node.last >= first) out.add(node.id);
  queryTall(node.right, first, last, out);
}

function listTall(node: TallNode | null, out: [string, number, number][]): void {
  if (!node) return;
  listTall(node.left, out);
  out.push([node.id, node.first, node.last]);
  listTall(node.right, out);
}

// ==================== The index ====================

/**
 * Which elements meet a range of bands. A value: every update returns a new index and
 * leaves the one it was given as it is, sharing every band it did not touch.
 */
export interface BoardBandIndex {
  /** Band number to the ids registered in it. Only bands that hold an id are listed. */
  readonly bands: ReadonlyMap<number, ReadonlySet<string>>;
  /** The elements that touch more than {@link BOARD_TALL_BANDS} bands, each stored once. */
  readonly tall: TallNode | null;
  /** The ids whose span cannot be computed. Every lookup returns them. */
  readonly always: ReadonlySet<string>;
  /**
   * The span each id is registered under: the hull of the elements that carry the id (a
   * board can hold two drawings under one id), or `null` when it cannot be computed.
   */
  readonly spans: ReadonlyMap<string, BoardSpan | null>;
}

export const EMPTY_BOARD_BAND_INDEX: BoardBandIndex = {
  bands: new Map(),
  tall: null,
  always: new Set(),
  spans: new Map(),
};

/** An index being changed: its maps are copies, and a band's set is copied when touched. */
interface Draft {
  bands: Map<number, ReadonlySet<string>>;
  tall: TallNode | null;
  always: Set<string>;
  spans: Map<string, BoardSpan | null>;
}

function draftOf(index: BoardBandIndex): Draft {
  return {
    bands: new Map(index.bands),
    tall: index.tall,
    always: new Set(index.always),
    spans: new Map(index.spans),
  };
}

const isTall = (first: number, last: number): boolean => last - first + 1 > BOARD_TALL_BANDS;

/**
 * The bands `first … last`, by count. At a very large band number `band + 1` is `band`
 * again, so a loop on the band itself would never end.
 */
function eachBand(first: number, last: number, visit: (band: number) => void): void {
  const count = last - first;
  for (let step = 0; step <= count; step += 1) visit(first + step);
}

function unregister(draft: Draft, id: string): void {
  if (!draft.spans.has(id)) return;
  const span = draft.spans.get(id) ?? null;
  draft.spans.delete(id);
  if (!span) {
    draft.always.delete(id);
    return;
  }
  const first = boardBandOf(span.top);
  const last = boardBandOf(span.bottom);
  if (isTall(first, last)) {
    draft.tall = removeTall(draft.tall, id, first);
    return;
  }
  eachBand(first, last, (band) => {
    const ids = new Set(draft.bands.get(band));
    ids.delete(id);
    if (ids.size > 0) draft.bands.set(band, ids);
    else draft.bands.delete(band);
  });
}

function register(draft: Draft, id: string, span: BoardSpan | null): void {
  draft.spans.set(id, span);
  if (!span) {
    draft.always.add(id);
    return;
  }
  const first = boardBandOf(span.top);
  const last = boardBandOf(span.bottom);
  if (isTall(first, last)) {
    draft.tall = insertTall(draft.tall, id, first, last);
    return;
  }
  eachBand(first, last, (band) => {
    draft.bands.set(band, new Set(draft.bands.get(band)).add(id));
  });
}

/**
 * The index after one element is added to the board. An id the board already holds keeps
 * its registration and is widened to hold the new element too.
 */
export function addToBoardBandIndex(index: BoardBandIndex, element: PPTElement): BoardBandIndex {
  const draft = draftOf(index);
  const span = boardElementSpan(element);
  const joined = draft.spans.has(element.id) ? hull(draft.spans.get(element.id)!, span) : span;
  unregister(draft, element.id);
  register(draft, element.id, joined);
  return draft;
}

/**
 * The index after the board's drawing of that id has become `element` (a transform, a
 * re-routed connector, any other update): the id is registered again under the new span.
 */
export function replaceInBoardBandIndex(
  index: BoardBandIndex,
  element: PPTElement,
): BoardBandIndex {
  const draft = draftOf(index);
  unregister(draft, element.id);
  register(draft, element.id, boardElementSpan(element));
  return draft;
}

/** The index after the id has left the board. */
export function removeFromBoardBandIndex(index: BoardBandIndex, id: string): BoardBandIndex {
  if (!index.spans.has(id)) return index;
  const draft = draftOf(index);
  unregister(draft, id);
  return draft;
}

/** The index of a list of elements, registered in the order they are stored. */
export function buildBoardBandIndex(elements: readonly PPTElement[]): BoardBandIndex {
  const draft = draftOf(EMPTY_BOARD_BAND_INDEX);
  for (const element of elements) {
    const span = boardElementSpan(element);
    const joined = draft.spans.has(element.id) ? hull(draft.spans.get(element.id)!, span) : span;
    unregister(draft, element.id);
    register(draft, element.id, joined);
  }
  return draft;
}

/**
 * The ids of the elements registered in bands `first … last`: every element whose span
 * touches one of those bands, and every element whose span cannot be computed.
 */
export function lookupBoardBands(index: BoardBandIndex, first: number, last: number): Set<string> {
  const found = new Set<string>(index.always);
  if (!(last >= first)) return found;
  if (last - first + 1 > index.bands.size) {
    // A range wider than the bands in use: read those, not every band of the range.
    for (const [band, ids] of index.bands) {
      if (band >= first && band <= last) for (const id of ids) found.add(id);
    }
  } else {
    eachBand(first, last, (band) => {
      const ids = index.bands.get(band);
      if (ids) for (const id of ids) found.add(id);
    });
  }
  queryTall(index.tall, first, last, found);
  return found;
}

/** The index as plain sorted lists: two indexes that hold the same registrations are equal. */
export function boardBandIndexDump(index: BoardBandIndex): {
  bands: [number, string[]][];
  tall: [string, number, number][];
  always: string[];
  spans: [string, BoardSpan | null][];
} {
  const tall: [string, number, number][] = [];
  listTall(index.tall, tall);
  const byId = (a: [string, ...unknown[]], b: [string, ...unknown[]]) =>
    a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
  return {
    bands: [...index.bands]
      .map(([band, ids]): [number, string[]] => [band, [...ids].sort()])
      .sort((a, b) => a[0] - b[0]),
    tall: tall.sort(byId),
    always: [...index.always].sort(),
    spans: [...index.spans].sort(byId),
  };
}

// ==================== The projection of one element ====================

/** The part of the board a fragment is cut to, in logical units. */
export interface BoardRenderWindow {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export type BoardProjection =
  /** What the renderer draws, in local coordinates: `top` is relative to the origin. */
  | { kind: 'element'; element: PPTElement }
  /** No part of the element lies in the window. Nothing is drawn. */
  | { kind: 'outside' }
  /**
   * A finite element with no bounded fragment that draws the same ink. Nothing is drawn
   * and the element stays on the board as it is.
   */
  | { kind: 'unrepresentable' };

const OUTSIDE: BoardProjection = { kind: 'outside' };
const UNREPRESENTABLE: BoardProjection = { kind: 'unrepresentable' };

const drawn = (element: PPTElement): BoardProjection =>
  finite(element.top) ? { kind: 'element', element } : UNREPRESENTABLE;

/** A box the renderer is given as stored: its height is bounded, or is not a number. */
const bounded = (height: number): boolean =>
  !finite(height) || Math.abs(height) <= BOARD_BOUNDED_SIZE;

/** The length of one dash and its gap, as `BaseLineElement` draws them. 0 for a solid line. */
function dashPeriod(line: PPTLineElement): number {
  const size = line.width;
  if (line.style === 'dashed') return size <= 8 ? size * 7.5 : size * 6.5;
  if (line.style === 'dotted') return size <= 8 ? size * 3.4 : size * 2.7;
  return 0;
}

/**
 * A straight line longer or wider than the bounded size: the part of it inside the window,
 * as a line of its own.
 *
 * - The two ends are the stored ones, cut where the line leaves the window widened by the
 *   pad, the stroke and the arrowhead, so a cut never shows.
 * - A dashed line is cut at a whole number of dash periods from its stored start, so the
 *   dashes fall where they fall on the whole line.
 * - An arrowhead or a dot is kept only at an end that is a stored end.
 */
function projectLine(line: PPTLineElement, window: BoardRenderWindow, top: number) {
  const points = linePoints(line);
  if (!points || !finite(line.left) || !finite(line.width)) return drawn({ ...line, top });
  const xs = points.map((point) => point[0]);
  const ys = points.map((point) => point[1]);
  const wide = Math.max(...xs) - Math.min(...xs);
  const high = Math.max(...ys) - Math.min(...ys);
  if (wide <= BOARD_BOUNDED_SIZE && high <= BOARD_BOUNDED_SIZE) return drawn({ ...line, top });
  if (points.length > 2) return UNREPRESENTABLE;

  const pad = BOARD_FRAGMENT_PAD + strokeReach(line);
  const ax = line.left + line.start[0];
  const ay = top + line.start[1];
  const dx = line.end[0] - line.start[0];
  const dy = line.end[1] - line.start[1];
  // Liang–Barsky: the part of `a + t·d`, `t` in 0 … 1, inside the widened window.
  let enter = 0;
  let leave = 1;
  const edges: [number, number][] = [
    [-dx, ax - (window.left - pad)],
    [dx, window.right + pad - ax],
    [-dy, ay - (window.top - pad)],
    [dy, window.bottom + pad - ay],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return OUTSIDE;
      continue;
    }
    const t = q / p;
    if (p < 0) enter = Math.max(enter, t);
    else leave = Math.min(leave, t);
  }
  if (!(enter <= leave)) return OUTSIDE;

  const length = Math.hypot(dx, dy);
  const period = dashPeriod(line);
  if (enter > 0 && period > 0 && finite(length) && length > 0) {
    enter = (Math.floor((enter * length) / period) * period) / length;
  }
  const from: [number, number] = enter > 0 ? [ax + enter * dx, ay + enter * dy] : [ax, ay];
  const to: [number, number] = leave < 1 ? [ax + leave * dx, ay + leave * dy] : [ax + dx, ay + dy];
  const left = Math.min(from[0], to[0]);
  const localTop = Math.min(from[1], to[1]);
  const fragment: PPTLineElement = {
    ...line,
    left,
    top: localTop,
    start: [from[0] - left, from[1] - localTop],
    end: [to[0] - left, to[1] - localTop],
    points: [enter > 0 ? '' : line.points[0], leave < 1 ? '' : line.points[1]],
  };
  return [...fragment.start, ...fragment.end].every(finite) ? drawn(fragment) : UNREPRESENTABLE;
}

/**
 * A text box higher than the bounded size. Its content is laid out from the box's top at
 * the stored width, whatever the height, so:
 *
 * - while the content can reach the window, the box keeps its top and is cut below the
 *   window: the text is where it was, wrapped as it was;
 * - further down only the box's fill and outline show, and the fragment is that part with
 *   no content. A text with neither has nothing to draw there.
 */
function projectText(text: PPTTextElement, window: BoardRenderWindow, top: number) {
  if (bounded(text.height)) return drawn({ ...text, top });
  if (text.height < 0 || text.vertical || (finite(text.rotate) && text.rotate % 360 !== 0)) {
    return UNREPRESENTABLE;
  }
  const cutTop = window.top - BOARD_FRAGMENT_PAD;
  const cutBottom = window.bottom + BOARD_FRAGMENT_PAD;
  const bottom = Math.min(top + text.height, cutBottom);
  if (top > cutBottom || top + text.height < cutTop) return OUTSIDE;
  if (top + textInkHeight(text) >= cutTop) return drawn({ ...text, top, height: bottom - top });
  if (!text.fill && !text.outline) return OUTSIDE;
  const { formation: _formation, ...shell } = text;
  return drawn({ ...shell, content: '', top: cutTop, height: bottom - cutTop });
}

/**
 * A formula box higher than the bounded size. The renderer fits the formula to the box
 * (the smaller of width ÷ natural width and height ÷ natural height) and centres it on the
 * box's middle line, so the fragment is a box of the bounded height on that same middle
 * line. The formula keeps its place. It keeps its scale whenever the formula as drawn is
 * no higher than the bounded size: fitted by its width, or by a height up to that size.
 *
 * A formula drawn higher than the bounded size (a stored box that fits it by a height
 * above that size) is fitted to the bounded box instead, so it is drawn smaller. Keeping
 * its scale would need the renderer to show a cut of the formula: its natural size is
 * known only once it is laid out, and no box of the bounded height can hold it.
 */
function projectLatex(latex: PPTLatexElement, window: BoardRenderWindow, top: number) {
  if (bounded(latex.height)) return drawn({ ...latex, top });
  if (latex.height < 0 || !latex.html || (finite(latex.rotate) && latex.rotate % 360 !== 0)) {
    return UNREPRESENTABLE;
  }
  const shellTop = top + latex.height / 2 - BOARD_BOUNDED_SIZE / 2;
  if (
    shellTop > window.bottom + BOARD_FRAGMENT_PAD ||
    shellTop + BOARD_BOUNDED_SIZE < window.top - BOARD_FRAGMENT_PAD
  ) {
    return OUTSIDE;
  }
  return drawn({ ...latex, top: shellTop, height: BOARD_BOUNDED_SIZE });
}

/**
 * A table box higher than the bounded size. The box is shared out over the rows in
 * proportion to the height each row is given, so the row boundaries are known without a
 * layout. The fragment holds the rows that meet the window, each with its cells and ids:
 *
 * - a row that lies inside the window is whole;
 * - a row cut by the window keeps its text when the row's middle, where the text is drawn,
 *   is in the window: the fragment row is then the same distance above and below that
 *   middle, so the text does not move;
 * - otherwise the row is cut to the window and drawn without its text;
 * - a cut that leaves less of a row than the table's row minimum is left out. The browser
 *   draws a row at least as high as its border and padding, so a sliver would push every
 *   row after it down. The fragment then starts at the next row's boundary, which is
 *   still outside the window: the minimum counts for no more than the pad.
 *
 * The cuts lie outside the window, so no cut edge shows as a border.
 */
function projectTable(table: PPTTableElement, window: BoardRenderWindow, top: number) {
  if (bounded(table.height)) return drawn({ ...table, top });
  const weights = tableRowWeights(table);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const spans = (cell: TableCell | undefined) => finite(cell?.rowspan) && cell.rowspan > 1;
  if (
    table.height < 0 ||
    weights.length === 0 ||
    (finite(table.rotate) && table.rotate % 360 !== 0) ||
    table.data.some((row) => !Array.isArray(row) || row.some(spans))
  ) {
    return UNREPRESENTABLE;
  }
  const cutTop = window.top - BOARD_FRAGMENT_PAD;
  const cutBottom = window.bottom + BOARD_FRAGMENT_PAD;
  if (top > cutBottom || top + table.height < cutTop) return OUTSIDE;

  const rows: TableCell[][] = [];
  const heights: number[] = [];
  const sliver = Math.min(tableRowMinimum(table), BOARD_FRAGMENT_PAD);
  let firstRow = -1;
  let fragmentTop = 0;
  let before = 0;
  // The boundary under `sum` of the weights (under `row` rows when no row has a weight).
  const edge = (sum: number, row: number): number =>
    top + table.height * (total > 0 ? sum / total : row / weights.length);
  for (let row = 0; row < weights.length; row++) {
    const rowTop = edge(before, row);
    before += weights[row]!;
    const rowBottom = edge(before, row + 1);
    if (rowBottom < cutTop || rowTop > cutBottom) continue;
    const middle = (rowTop + rowBottom) / 2;
    let from = Math.max(rowTop, cutTop);
    let to = Math.min(rowBottom, cutBottom);
    let cells = table.data[row]!;
    if (from > rowTop || to < rowBottom) {
      if (middle >= cutTop && middle <= cutBottom) {
        const half = Math.min(
          (rowBottom - rowTop) / 2,
          Math.max(middle - cutTop, cutBottom - middle),
        );
        from = middle - half;
        to = middle + half;
      } else {
        if (to - from < sliver) continue;
        cells = cells.map((cell) => ({ ...cell, text: '' }));
      }
    }
    if (firstRow < 0) {
      firstRow = row;
      fragmentTop = from;
    }
    rows.push(cells);
    heights.push(to - from);
  }
  if (rows.length === 0) return OUTSIDE;
  // A theme colours a row by its place in the whole table: a fragment that leaves rows out
  // cannot keep the colours. (A truth table reads left to right because of its header row.
  // The board is laid out left to right in any case, so a fragment without that row keeps
  // its columns in order; only the per-cell direction of its cells is the board's.)
  if (rows.length < weights.length && table.theme) return UNREPRESENTABLE;
  return drawn({
    ...table,
    top: fragmentTop,
    height: heights.reduce((sum, height) => sum + height, 0),
    data: rows,
    rowHeights: heights,
  });
}

const pathOf = (shape: PPTShapeElement): string => shape.path.replace(/\s+/g, ' ').trim();

/** The path of a shape that fills its whole box. */
const isFullRectangle = (shape: PPTShapeElement): boolean =>
  Array.isArray(shape.viewBox) &&
  pathOf(shape) ===
    `M 0 0 L ${shape.viewBox[0]} 0 L ${shape.viewBox[0]} ${shape.viewBox[1]} L 0 ${shape.viewBox[1]} Z`;

/** The circle and the triangle the board draws, in their 1000 × 1000 view box. */
const CIRCLE_PATH = 'M 500 0 A 500 500 0 1 1 499 0 Z';
const TRIANGLE_PATH = 'M 500 0 L 1000 1000 L 0 1000 Z';

/**
 * The circle's path is an arc of radius 500 from (500, 0) round to (499, 0): a circle
 * about (499.5, √(500² − 0.5²)), not about the middle of the view box. Stretched over the
 * box it is an ellipse with this centre, as a part of the box's width and height.
 */
const CIRCLE_CENTRE = { x: 0.4995, y: Math.sqrt(500 * 500 - 0.25) / 1000 };

/**
 * The part of a triangle between two horizontal lines: the corners of the polygon, in
 * order. Each line cuts the edges that cross it (Sutherland–Hodgman, one line at a time).
 */
function cutPolygon(points: [number, number][], from: number, to: number): [number, number][] {
  const keep = (inside: (y: number) => boolean, line: number, polygon: [number, number][]) => {
    const kept: [number, number][] = [];
    polygon.forEach((point, at) => {
      const next = polygon[(at + 1) % polygon.length]!;
      if (inside(point[1])) kept.push(point);
      if (inside(point[1]) !== inside(next[1])) {
        const t = (line - point[1]) / (next[1] - point[1]);
        kept.push([point[0] + t * (next[0] - point[0]), line]);
      }
    });
    return kept;
  };
  return keep(
    (y) => y <= to,
    to,
    keep((y) => y >= from, from, points),
  );
}

/**
 * The path of a circle or a triangle between the two cut lines `from` and `to`, measured
 * from the top of the shape's box, in logical units from the fragment's own top left
 * corner. `null` for any other path; an empty path when the shape has no part there.
 *
 * - A triangle between two horizontal lines is a polygon: its own two sides, and the cuts.
 * - An ellipse between two horizontal lines is two arcs of that ellipse and the two
 *   chords: `A rx ry 0 0 1`, each arc the short way round, clockwise, down the right side
 *   and up the left.
 *
 * A flip is drawn into the path, because the renderer would turn a fragment about its own
 * middle and not about the shape's.
 */
function cutShapePath(shape: PPTShapeElement, from: number, to: number): string | null {
  const { width, height } = shape;
  if (!Array.isArray(shape.viewBox) || shape.viewBox[0] !== 1000 || shape.viewBox[1] !== 1000) {
    return null;
  }
  const x = (part: number) => (shape.flipH ? 1 - part : part) * width;
  const y = (part: number) => (shape.flipV ? 1 - part : part) * height;
  if (pathOf(shape) === TRIANGLE_PATH) {
    const corners = cutPolygon(
      [
        [x(0.5), y(0)],
        [x(1), y(1)],
        [x(0), y(1)],
      ],
      from,
      to,
    );
    if (corners.length < 3) return '';
    return `M ${corners.map((corner) => `${corner[0]} ${corner[1] - from}`).join(' L ')} Z`;
  }
  if (pathOf(shape) !== CIRCLE_PATH) return null;
  const cx = x(CIRCLE_CENTRE.x);
  const cy = y(CIRCLE_CENTRE.y);
  const rx = width / 2;
  const ry = height / 2;
  const upper = Math.max(from, cy - ry);
  const lower = Math.min(to, cy + ry);
  if (!(lower > upper)) return '';
  /** Half the ellipse's width at a height. */
  const half = (at: number) => rx * Math.sqrt(Math.max(0, 1 - ((at - cy) / ry) ** 2));
  const arc = `A ${rx} ${ry} 0 0 1`;
  return (
    `M ${cx - half(upper)} ${upper - from} L ${cx + half(upper)} ${upper - from} ` +
    `${arc} ${cx + half(lower)} ${lower - from} L ${cx - half(lower)} ${lower - from} ` +
    `${arc} ${cx - half(upper)} ${upper - from} Z`
  );
}

/**
 * A shape higher than the bounded size, with a plain fill.
 *
 * - A rectangle that fills its box is the same rectangle on any part of the box: it is cut
 *   to the window.
 * - A circle and a triangle are drawn as the part of them between the two cuts, as a shape
 *   with a path and a view box of its own in logical units, so the renderer draws it at
 *   scale 1 where the whole shape has it: the same place, scale, fill and outline.
 *
 * The cuts close the fragment's path 64 units outside the window, so an outline along a
 * cut is never inside it; the shape's own edges are stroked as stored. A dashed outline
 * starts its dashes at the fragment's first point: the renderer has no dash offset.
 *
 * Any other path, and a gradient, a pattern or a text in the box, would be redrawn to the
 * cut box and change: no fragment.
 */
function projectShape(shape: PPTShapeElement, window: BoardRenderWindow, top: number) {
  if (bounded(shape.height)) return drawn({ ...shape, top });
  if (
    shape.height < 0 ||
    shape.gradient ||
    shape.pattern ||
    shape.text?.content ||
    (finite(shape.rotate) && shape.rotate % 360 !== 0)
  ) {
    return UNREPRESENTABLE;
  }
  const from = Math.max(top, window.top - BOARD_FRAGMENT_PAD);
  const to = Math.min(top + shape.height, window.bottom + BOARD_FRAGMENT_PAD);
  if (isFullRectangle(shape)) {
    return to >= from ? drawn({ ...shape, top: from, height: to - from }) : OUTSIDE;
  }
  // A shadow is cast in the direction the flip turns it to: a path that holds the flip
  // would cast it the other way.
  if (!(shape.width > 0) || (shape.shadow && (shape.flipH || shape.flipV))) return UNREPRESENTABLE;
  if (!(to > from)) return OUTSIDE;
  const path = cutShapePath(shape, from - top, to - top);
  if (path === null) return UNREPRESENTABLE;
  if (path === '') return OUTSIDE;
  const { flipH: _flipH, flipV: _flipV, ...unturned } = shape;
  return drawn({
    ...unturned,
    top: from,
    height: to - from,
    viewBox: [shape.width, to - from],
    path,
  });
}

/**
 * What the renderer is given for one element of the board.
 *
 * `window` is the part of the board being drawn (the rendered range, or the range a camera
 * move sweeps) and `origin` the logical `y` that local coordinates start from. Positions
 * are taken relative to the origin before anything is scaled, so they are as exact at the
 * bottom of a very tall board as at its top.
 *
 * An element no larger than the bounded size is returned as stored, with a local `top`. A
 * larger one is returned as a bounded fragment of the same kind and the same id, or as
 * `unrepresentable` when its kind has none. The element itself is never changed.
 */
export function projectBoardElement(
  element: PPTElement,
  window: BoardRenderWindow,
  origin: number,
): BoardProjection {
  // No span, no place to move it to: it is drawn as stored, as the index never hides it.
  if (!finite(element.top)) return { kind: 'element', element };
  const top = element.top - origin;
  const local: BoardRenderWindow = {
    top: window.top - origin,
    bottom: window.bottom - origin,
    left: window.left,
    right: window.right,
  };
  if (![top, local.top, local.bottom].every(finite)) return UNREPRESENTABLE;
  const span = boardElementSpan(element);
  if (
    span &&
    (span.bottom - origin < local.top - BOARD_FRAGMENT_PAD ||
      span.top - origin > local.bottom + BOARD_FRAGMENT_PAD)
  ) {
    return OUTSIDE;
  }
  switch (element.type) {
    case 'line':
      return projectLine(element, local, top);
    case 'text':
      return projectText(element, local, top);
    case 'latex':
      return projectLatex(element, local, top);
    case 'table':
      return projectTable(element, local, top);
    case 'shape':
      return projectShape(element, local, top);
    default:
      return bounded(element.height) ? drawn({ ...element, top } as PPTElement) : UNREPRESENTABLE;
  }
}
