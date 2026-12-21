import type { BoardBox, WhiteboardOp } from '@openmaic/dsl';
import { boardMeasurement, layoutBox } from './checker';
import type { FigureInk, FigurePart } from './figure-types';
import { measureBoardInk } from './measured-layout';

type Drawing = Exclude<Extract<WhiteboardOp, { id: string }>, { op: 'mark' }>;
type Label = Extract<WhiteboardOp, { op: 'write' }>;
type Stroke = Exclude<FigureInk, { op: 'write' }>;
type Segment = { x1: number; y1: number; x2: number; y2: number; padding: number };

export function shiftInk(ink: FigureInk, dx: number, dy: number): FigureInk {
  switch (ink.op) {
    case 'line':
      return { ...ink, x1: ink.x1 + dx, x2: ink.x2 + dx, y1: ink.y1 + dy, y2: ink.y2 + dy };
    case 'ellipse':
      return { ...ink, cx: ink.cx + dx, cy: ink.cy + dy };
    case 'rect':
    case 'write':
      return { ...ink, x: ink.x + dx, y: ink.y + dy };
  }
}

const shiftedBox = (box: BoardBox, dx: number, dy: number): BoardBox => ({
  ...box,
  x: box.x + dx,
  y: box.y + dy,
});

const padded = (box: BoardBox, horizontal: number, vertical = horizontal): BoardBox => ({
  x: box.x - horizontal,
  y: box.y - vertical,
  width: box.width + 2 * horizontal,
  height: box.height + 2 * vertical,
});

const overlaps = (a: BoardBox, b: BoardBox) =>
  a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

function footprint(op: Drawing): BoardBox {
  const box = layoutBox(op);
  if (!box || ![box.x, box.y, box.width, box.height].every(Number.isFinite))
    throw new Error('Figure contains invalid geometry');
  return box;
}

// This is the same rounded-cap and arrowhead allowance used by board validation.
const strokeReach = (ink: Stroke) => {
  const width = ink.width ?? 5;
  return width / 2 + (ink.op === 'line' && ink.arrow ? 16 + 2.2 * width : 0);
};

function outline(ink: Stroke): Segment[] {
  const padding = (ink.width ?? 5) / 2;
  const segment = (x1: number, y1: number, x2: number, y2: number, reach = padding): Segment => ({
    x1,
    y1,
    x2,
    y2,
    padding: reach,
  });
  if (ink.op === 'line') {
    const segments = [segment(ink.x1, ink.y1, ink.x2, ink.y2)];
    if (ink.arrow) {
      const head = strokeReach(ink);
      const length = Math.hypot(ink.x2 - ink.x1, ink.y2 - ink.y1);
      if (length) {
        const dx = (ink.x2 - ink.x1) / length;
        const dy = (ink.y2 - ink.y1) / length;
        const arrowhead = (x: number, y: number, sign: number) =>
          [-1, 1].map((side) =>
            segment(
              x,
              y,
              x - sign * dx * head - (side * dy * head) / 2,
              y - sign * dy * head + (side * dx * head) / 2,
            ),
          );
        segments.push(...arrowhead(ink.x2, ink.y2, 1));
        if (ink.arrow === 'both') segments.push(...arrowhead(ink.x1, ink.y1, -1));
      }
    }
    return segments;
  }
  if (ink.op === 'rect') {
    const { x, y, w, h } = ink;
    return [
      segment(x, y, x + w, y),
      segment(x + w, y, x + w, y + h),
      segment(x + w, y + h, x, y + h),
      segment(x, y + h, x, y),
    ];
  }
  const turn = ((ink.rotate ?? 0) * Math.PI) / 180;
  const points = Array.from({ length: 65 }, (_, index) => {
    const angle = (index * 2 * Math.PI) / 64;
    const x = ink.rx * Math.cos(angle);
    const y = ink.ry * Math.sin(angle);
    return [
      ink.cx + x * Math.cos(turn) - y * Math.sin(turn),
      ink.cy + x * Math.sin(turn) + y * Math.cos(turn),
    ] as const;
  });
  return points.slice(1).map((point, index) => segment(...points[index]!, ...point));
}

// Clip a segment against a label's padded rectangle. This preserves empty
// interiors of circles, boxes, and graph regions for intentionally placed text.
function hits(segment: Segment, box: BoardBox) {
  const b = padded(box, segment.padding);
  const dx = segment.x2 - segment.x1;
  const dy = segment.y2 - segment.y1;
  let start = 0;
  let end = 1;
  for (const [p, q] of [
    [-dx, segment.x1 - b.x],
    [dx, b.x + b.width - segment.x1],
    [-dy, segment.y1 - b.y],
    [dy, b.y + b.height - segment.y1],
  ] as const) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    if (p < 0) start = Math.max(start, q / p);
    else end = Math.min(end, q / p);
    if (start > end) return false;
  }
  return true;
}

function containsCentre(shape: Stroke, box: BoardBox) {
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  if (shape.op === 'rect')
    return x > shape.x && x < shape.x + shape.w && y > shape.y && y < shape.y + shape.h;
  if (shape.op === 'ellipse') {
    const angle = (-(shape.rotate ?? 0) * Math.PI) / 180;
    const dx = x - shape.cx;
    const dy = y - shape.cy;
    const u = dx * Math.cos(angle) - dy * Math.sin(angle);
    const v = dy * Math.cos(angle) + dx * Math.sin(angle);
    return (u / shape.rx) ** 2 + (v / shape.ry) ** 2 < 1;
  }
  return false;
}

const offsets = Array.from({ length: 19 }, (_, index) => (index - 9) * 8)
  .flatMap((x, _, list) => list.map((y) => ({ dx: x, dy: y })))
  .sort((a, b) => Math.hypot(a.dx, a.dy) - Math.hypot(b.dx, b.dy));

/** Measure every native label in one browser batch and normalize each figure in
 * its own coordinate system. Only text anchors move during collision avoidance. */
export async function measureFigures(figures: FigurePart[][]): Promise<{ w: number; h: number }[]> {
  const labels = new Map<FigureInk, Label>();
  for (const parts of figures)
    for (const part of parts)
      for (const ink of part.ink)
        if (ink.op === 'write') {
          const label: Label = { ...ink, id: 'figure_label_' + labels.size, size: ink.size ?? 40 };
          labels.set(ink, label);
        }
  if (labels.size) await measureBoardInk([...labels.values()].map((op) => ({ op })));

  return figures.map((parts) => {
    const strokes = parts
      .flatMap((part) => part.ink)
      .filter((ink): ink is Stroke => ink.op !== 'write');
    const outlines = strokes.flatMap(outline);
    const settled: BoardBox[] = [];
    const bounds: BoardBox[] = strokes.map((ink) =>
      padded(footprint({ ...ink, id: 'figure_stroke' }), strokeReach(ink)),
    );
    for (const part of parts) {
      part.ink = part.ink.map((ink) => {
        if (ink.op !== 'write') return ink;
        const label = labels.get(ink)!;
        if (!boardMeasurement(label)) throw new Error('Figure label measurement unavailable');
        const base = footprint(label);
        const container = part.ink.find(
          (shape): shape is Stroke => shape.op !== 'write' && containsCentre(shape, base),
        );
        const candidate = offsets.find(({ dx, dy }) => {
          const box = shiftedBox(base, dx, dy);
          return (
            (!container || containsCentre(container, box)) &&
            !settled.some((other) => overlaps(padded(box, 3), other)) &&
            !outlines.some((edge) => hits(edge, padded(box, 2)))
          );
        });
        if (!candidate) throw new Error('Figure label cannot fit near its intended position');
        const { dx, dy } = candidate;
        const box = shiftedBox(base, dx, dy);
        settled.push(padded(box, 3));
        bounds.push(padded(box, 4, (label.size ?? 40) / 2));
        return shiftInk({ ...ink, size: label.size }, dx, dy);
      });
    }
    if (!bounds.length) throw new Error('Figure has no visible ink');
    const left = Math.min(...bounds.map((box) => box.x));
    const top = Math.min(...bounds.map((box) => box.y));
    const right = Math.max(...bounds.map((box) => box.x + box.width));
    const bottom = Math.max(...bounds.map((box) => box.y + box.height));
    const margin = 4;
    for (const part of parts)
      part.ink = part.ink.map((ink) => shiftInk(ink, margin - left, margin - top));
    return { w: right - left + 2 * margin, h: bottom - top + 2 * margin };
  });
}
