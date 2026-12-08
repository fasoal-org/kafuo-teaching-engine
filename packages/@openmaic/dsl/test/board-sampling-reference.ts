/**
 * A test-only reference for the lecture board's material predicates, written apart from
 * `board-geometry.ts` and built on point sampling: it clips nothing and solves nothing. It
 * measures what each rule compares (a shared width, a length inside, a span) by counting
 * sample points, to the resolution of its step.
 *
 * A sampled measure cannot decide a pair that sits exactly on a threshold, so the tests
 * compare the measures with the hand-stated ones and never use this file as the verdict.
 */

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A measure counted from samples is this close to the true one. */
export const SAMPLING_TOLERANCE = 0.05;

const STEP = 0.01;

/** The ink region by its definition: inset by the smallest of 8, a quarter of each side. */
export function sampledInkRegion(box: Box): Box {
  let inset = 8;
  if (box.width / 4 < inset) inset = box.width / 4;
  if (box.height / 4 < inset) inset = box.height / 4;
  return {
    x: box.x + inset,
    y: box.y + inset,
    width: box.width - inset - inset,
    height: box.height - inset - inset,
  };
}

/** How much of one axis two ranges share, by counting the sample points inside both. */
function sharedSpan(fromA: number, toA: number, fromB: number, toB: number): number {
  const start = Math.min(fromA, fromB);
  const end = Math.max(toA, toB);
  let inside = 0;
  for (let at = start + STEP / 2; at < end; at += STEP) {
    if (at > fromA && at < toA && at > fromB && at < toB) inside += 1;
  }
  return inside * STEP;
}

/** The shared width, height and area of two boxes. */
export function sampledBoxOverlap(
  a: Box,
  b: Box,
): { sharedWidth: number; sharedHeight: number; area: number } {
  const sharedWidth = sharedSpan(a.x, a.x + a.width, b.x, b.x + b.width);
  const sharedHeight = sharedSpan(a.y, a.y + a.height, b.y, b.y + b.height);
  return { sharedWidth, sharedHeight, area: sharedWidth * sharedHeight };
}

/** The Euclidean distance from a point to a rectangle (0 inside it). */
function distanceToBox(px: number, py: number, box: Box): number {
  const nearestX = Math.min(Math.max(px, box.x), box.x + box.width);
  const nearestY = Math.min(Math.max(py, box.y), box.y + box.height);
  return Math.sqrt((px - nearestX) ** 2 + (py - nearestY) ** 2);
}

/**
 * The length of a stroke's centre line within half its width of a box's ink region: the
 * sample points of the centre line that are that close, times the step.
 */
export function sampledStrokeLengthInInk(
  stroke: { startX: number; startY: number; endX: number; endY: number; width: number },
  box: Box,
): number {
  const ink = sampledInkRegion(box);
  const length = Math.sqrt((stroke.endX - stroke.startX) ** 2 + (stroke.endY - stroke.startY) ** 2);
  if (length === 0) return 0;
  const steps = Math.round(length / STEP);
  let inside = 0;
  for (let k = 0; k < steps; k += 1) {
    const t = (k + 0.5) / steps;
    const px = stroke.startX + (stroke.endX - stroke.startX) * t;
    const py = stroke.startY + (stroke.endY - stroke.startY) * t;
    if (distanceToBox(px, py, ink) <= stroke.width / 2) inside += 1;
  }
  return (inside * length) / steps;
}

/**
 * A disc against a box's ink region: the distance from its centre to the region, and how
 * far the sample points that are inside both spread on each axis.
 */
export function sampledDiscInInk(
  disc: { cx: number; cy: number; r: number },
  box: Box,
): { distance: number; spanX: number; spanY: number } {
  const ink = sampledInkRegion(box);
  const distance = distanceToBox(disc.cx, disc.cy, ink);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const fromX = Math.max(ink.x, disc.cx - disc.r);
  const toX = Math.min(ink.x + ink.width, disc.cx + disc.r);
  const fromY = Math.max(ink.y, disc.cy - disc.r);
  const toY = Math.min(ink.y + ink.height, disc.cy + disc.r);
  for (let px = fromX; px <= toX; px += STEP) {
    for (let py = fromY; py <= toY; py += STEP) {
      if ((px - disc.cx) ** 2 + (py - disc.cy) ** 2 > disc.r ** 2) continue;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
  }
  return {
    distance,
    spanX: maxX >= minX ? maxX - minX : 0,
    spanY: maxY >= minY ? maxY - minY : 0,
  };
}
