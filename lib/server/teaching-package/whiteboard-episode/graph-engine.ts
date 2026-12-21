import { z } from 'zod';
import type { FigurePart, FigureInk } from './figure-types';

const num = z.number().min(-1e6).max(1e6);
const positive = z.number().min(1e-6).max(1e6);
const label = z.string().min(1).max(60).nullable();
const range = z.strictObject({ min: num, max: num, step: positive });
const xy = z.strictObject({ x: num, y: num });
const point = z.strictObject({ ...xy.shape, label });
const numberPoint = z.strictObject({ value: num, label, closed: z.boolean() });
const interval = z.strictObject({
  start: num,
  end: num,
  startClosed: z.boolean(),
  endClosed: z.boolean(),
});
const inequality = z.strictObject({ value: num, relation: z.enum(['<', '<=', '>', '>=']) });
const curve = z.union([
  z.strictObject({ kind: z.literal('linear'), m: num, b: num, label }),
  z.strictObject({ kind: z.literal('quadratic'), a: num, b: num, c: num, label }),
  z.strictObject({ kind: z.literal('sampled'), points: z.array(xy).min(2).max(80), label }),
]);
const vector = z.strictObject({ start: xy, end: xy, label });
const category = z.strictObject({
  label: z.string().min(1).max(40),
  value: z.number().min(0).max(1e6),
});
const bin = z.strictObject({ start: num, end: num, height: z.number().min(0).max(1e6) });

export const graphSpec = z.union([
  z.strictObject({
    kind: z.literal('number-line'),
    range,
    points: z.array(numberPoint).max(20),
    intervals: z.array(interval).max(10),
    inequalities: z.array(inequality).max(10),
  }),
  z.strictObject({
    kind: z.literal('cartesian'),
    x: range,
    y: range,
    xLabel: label,
    yLabel: label,
    points: z.array(point).max(20),
    curves: z.array(curve).max(4),
    vectors: z.array(vector).max(10),
  }),
  z.strictObject({
    kind: z.literal('bars'),
    y: range,
    yLabel: label,
    categories: z.array(category).min(1).max(12),
  }),
  z.strictObject({
    kind: z.literal('histogram'),
    x: range,
    y: range,
    xLabel: label,
    yLabel: label,
    bins: z.array(bin).min(1).max(20),
  }),
  z.strictObject({
    kind: z.literal('pie'),
    categories: z.array(category).min(1).max(12),
  }),
]);

type Range = z.infer<typeof range>;
type XY = z.infer<typeof xy>;

const left = 62;
const right = 548;
const top = 30;
const bottom = 330;
const line = (
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  arrow: boolean | 'both' = false,
): FigureInk => ({ op: 'line', x1, y1, x2, y2, ...(arrow && { arrow }) });
const write = (text: string, x: number, y: number): FigureInk => ({
  op: 'write',
  text,
  x,
  y,
  size: 24,
  anchor: 'middle',
});
const marker = (x: number, y: number, closed: boolean): FigureInk => ({
  op: 'ellipse',
  cx: x,
  cy: y,
  rx: 4,
  ry: 4,
  ...(closed && { fill: 'ink' as const }),
});
const rect = (x: number, y: number, w: number, h: number): FigureInk => ({
  op: 'rect',
  x,
  y,
  w,
  h,
});
const keyed = (prefix: string, index: number, ink: FigureInk[]): FigurePart => ({
  key: prefix + '-' + (index + 1),
  ink,
});

function validateRange(r: Range) {
  if (r.max <= r.min || (r.max - r.min) / r.step > 20 || r.step > r.max - r.min) {
    throw new Error('Invalid axis range or tick count');
  }
}

function within(v: number, r: Range) {
  if (v < r.min || v > r.max) throw new Error('Graph value outside axis range');
}
function tickValues(r: Range) {
  const count = Math.floor((r.max - r.min) / r.step + 1e-8);
  return Array.from({ length: count + 1 }, (_, i) => r.min + i * r.step);
}
function tickText(value: number) {
  return String(Number(value.toPrecision(10)));
}
function scale(r: Range, from: number, to: number) {
  return (value: number) => from + ((value - r.min) * (to - from)) / (r.max - r.min);
}
function axisValue(r: Range) {
  return Math.max(r.min, Math.min(r.max, 0));
}

function boardAxes(
  x: Range,
  y: Range,
  xLabel: string | null,
  yLabel: string | null,
  base = bottom,
) {
  validateRange(x);
  validateRange(y);
  const sx = scale(x, left, right);
  const sy = scale(y, base, top);
  const ax = sx(axisValue(x));
  const ay = sy(axisValue(y));
  const ink = [line(left, ay, right, ay, true), line(ax, base, ax, top, true)];
  for (const value of tickValues(x)) {
    const pos = sx(value);
    ink.push(line(pos, ay - 4, pos, ay + 4), write(tickText(value), pos, ay + 8));
  }
  for (const value of tickValues(y)) {
    const pos = sy(value);
    ink.push(line(ax - 4, pos, ax + 4, pos));
    if (value !== 0) ink.push(write(tickText(value), ax - 27, pos - 8));
  }
  if (xLabel) ink.push(write(xLabel, right + 15, ay + 8));
  if (yLabel) ink.push(write(yLabel, ax, top - 26));
  return { sx, sy, axes: { key: 'axes', ink } };
}

// Clip each segment to the visible mathematical domain before converting it to
// coordinates. No extrapolated points or inferred roots are marked.
function clip(a: XY, b: XY, x: Range, y: Range): [XY, XY] | undefined {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let lo = 0;
  let hi = 1;
  for (const [p, q] of [
    [-dx, a.x - x.min],
    [dx, x.max - a.x],
    [-dy, a.y - y.min],
    [dy, y.max - a.y],
  ]) {
    if (p === 0) {
      if (q < 0) return;
      continue;
    }
    const ratio = q / p;
    if (p < 0) lo = Math.max(lo, ratio);
    else hi = Math.min(hi, ratio);
    if (hi < lo) return;
  }
  if (hi <= lo || (dx === 0 && dy === 0)) return;
  return [
    { x: a.x + lo * dx, y: a.y + lo * dy },
    { x: a.x + hi * dx, y: a.y + hi * dy },
  ];
}

export function graphParts(input: unknown): FigurePart[] {
  const spec = graphSpec.parse(input);
  switch (spec.kind) {
    case 'number-line': {
      validateRange(spec.range);
      const sx = scale(spec.range, left, right);
      const y = 100;
      const axes: FigurePart = { key: 'axes', ink: [line(left, y, right, y, 'both')] };
      for (const value of tickValues(spec.range)) {
        axes.ink.push(
          line(sx(value), y - 5, sx(value), y + 5),
          write(tickText(value), sx(value), y + 10),
        );
      }
      const points = spec.points.map((p, i) => {
        within(p.value, spec.range);
        const xx = sx(p.value);
        return keyed('point', i, [
          marker(xx, y, p.closed),
          ...(p.label ? [write(p.label, xx, y - 26)] : []),
        ]);
      });
      const intervals = spec.intervals.map((v, i) => {
        within(v.start, spec.range);
        within(v.end, spec.range);
        if (v.start >= v.end) throw new Error('Interval endpoints must be increasing');
        const yy = y - 25 - i * 14;
        return keyed('interval', i, [
          line(
            sx(v.start) + Math.min(4, (sx(v.end) - sx(v.start)) / 3),
            yy,
            sx(v.end) - Math.min(4, (sx(v.end) - sx(v.start)) / 3),
            yy,
          ),
          marker(sx(v.start), yy, v.startClosed),
          marker(sx(v.end), yy, v.endClosed),
        ]);
      });
      const inequalities = spec.inequalities.map((v, i) => {
        within(v.value, spec.range);
        const end = v.relation.startsWith('<') ? spec.range.min : spec.range.max;
        if (end === v.value) throw new Error('Inequality has no visible extent');
        const yy = y - 25 - (spec.intervals.length + i) * 14;
        return keyed('inequality', i, [
          line(
            sx(v.value) +
              Math.sign(end - v.value) * Math.min(4, Math.abs(sx(end) - sx(v.value)) / 3),
            yy,
            sx(end),
            yy,
            true,
          ),
          marker(sx(v.value), yy, v.relation.endsWith('=')),
        ]);
      });
      return [axes, ...points, ...intervals, ...inequalities];
    }
    case 'cartesian': {
      // Equal axis ranges should show equal units, especially for slope and vectors.
      const base =
        spec.x.max - spec.x.min === spec.y.max - spec.y.min ? top + right - left : bottom;
      const { sx, sy, axes } = boardAxes(spec.x, spec.y, spec.xLabel, spec.yLabel, base);
      const curves = spec.curves.map((v, i) => {
        if (v.kind === 'quadratic' && v.a === 0)
          throw new Error('Quadratic coefficient must be nonzero');
        const samples =
          v.kind === 'sampled'
            ? v.points
            : Array.from({ length: v.kind === 'linear' ? 2 : 81 }, (_, j) => {
                const x =
                  spec.x.min + (j * (spec.x.max - spec.x.min)) / (v.kind === 'linear' ? 1 : 80);
                return { x, y: v.kind === 'linear' ? v.m * x + v.b : (v.a * x + v.b) * x + v.c };
              });
        const ink: FigureInk[] = [];
        let last: XY | undefined;
        for (let j = 1; j < samples.length; j++) {
          const segment = clip(samples[j - 1]!, samples[j]!, spec.x, spec.y);
          if (!segment) continue;
          const [a, b] = segment;
          ink.push(line(sx(a.x), sy(a.y), sx(b.x), sy(b.y)));
          last = b;
        }
        if (!last) throw new Error('Curve has no visible segment');
        if (v.label) ink.push(write(v.label, sx(last.x), sy(last.y) - 24));
        return keyed('curve', i, ink);
      });
      const points = spec.points.map((p, i) => {
        within(p.x, spec.x);
        within(p.y, spec.y);
        return keyed('point', i, [
          marker(sx(p.x), sy(p.y), true),
          ...(p.label ? [write(p.label, sx(p.x), sy(p.y) - 24)] : []),
        ]);
      });
      const vectors = spec.vectors.map((v, i) => {
        for (const p of [v.start, v.end]) {
          within(p.x, spec.x);
          within(p.y, spec.y);
        }
        if (v.start.x === v.end.x && v.start.y === v.end.y)
          throw new Error('Zero vector has no visible direction');
        return keyed('vector', i, [
          line(sx(v.start.x), sy(v.start.y), sx(v.end.x), sy(v.end.y), true),
          ...(v.label ? [write(v.label, sx(v.end.x), sy(v.end.y) - 24)] : []),
        ]);
      });
      return [axes, ...curves, ...points, ...vectors];
    }
    case 'bars': {
      validateRange(spec.y);
      if (spec.y.min !== 0) throw new Error('Bar axis must begin at zero');
      const sy = scale(spec.y, bottom, top);
      const axes: FigurePart = {
        key: 'axes',
        ink: [line(left, bottom, right, bottom, true), line(left, bottom, left, top, true)],
      };
      for (const v of tickValues(spec.y))
        axes.ink.push(
          line(left - 4, sy(v), left + 4, sy(v)),
          write(tickText(v), left - 27, sy(v) - 8),
        );
      if (spec.yLabel) axes.ink.push(write(spec.yLabel, left, top - 26));
      const spacing = (right - left) / spec.categories.length;
      const bars = spec.categories.map((c, i) => {
        within(c.value, spec.y);
        const x = left + spacing * (i + 0.5);
        return keyed('bar', i, [
          ...(c.value > 0
            ? [rect(x - spacing * 0.3, sy(c.value), spacing * 0.6, bottom - sy(c.value))]
            : [line(x - spacing * 0.3, bottom, x + spacing * 0.3, bottom)]),
          write(c.label, x, bottom + 10),
        ]);
      });
      return [axes, ...bars];
    }
    case 'histogram': {
      const { sx, sy, axes } = boardAxes(spec.x, spec.y, spec.xLabel, spec.yLabel);
      if (spec.y.min !== 0) throw new Error('Histogram axis must begin at zero');
      const sorted = [...spec.bins].sort((a, b) => a.start - b.start);
      for (let i = 0; i < sorted.length; i++) {
        const b = sorted[i]!;
        if (b.start >= b.end || (i > 0 && sorted[i - 1]!.end > b.start))
          throw new Error('Invalid or overlapping histogram bin');
      }
      return [
        axes,
        ...spec.bins.map((b, i) => {
          within(b.start, spec.x);
          within(b.end, spec.x);
          within(b.height, spec.y);
          return keyed('bin', i, [
            b.height > 0
              ? rect(sx(b.start), sy(b.height), sx(b.end) - sx(b.start), bottom - sy(b.height))
              : line(sx(b.start), bottom, sx(b.end), bottom),
          ]);
        }),
      ];
    }
    case 'pie': {
      const total = spec.categories.reduce((sum, c) => sum + c.value, 0);
      if (total <= 0 || spec.categories.some((c) => c.value === 0))
        throw new Error('Pie requires positive sector values');
      const cx = 300,
        cy = 180,
        radius = 135;
      const pos = (angle: number, r = radius) => ({
        x: cx + r * Math.cos(angle),
        y: cy + r * Math.sin(angle),
      });
      let start = -Math.PI / 2;
      return spec.categories.map((c, i) => {
        const end = start + (2 * Math.PI * c.value) / total;
        const count = Math.max(2, Math.ceil((end - start) / (Math.PI / 24)));
        const first = pos(start);
        const last = pos(end);
        const ink = [line(cx, cy, first.x, first.y)];
        for (let j = 1; j <= count; j++) {
          const a = pos(start + ((end - start) * (j - 1)) / count);
          const b = pos(start + ((end - start) * j) / count);
          ink.push(line(a.x, a.y, b.x, b.y));
        }
        ink.push(line(last.x, last.y, cx, cy));
        const caption = pos((start + end) / 2, radius + 26);
        ink.push(write(c.label, caption.x, caption.y));
        start = end;
        return keyed('slice', i, ink);
      });
    }
  }
}
