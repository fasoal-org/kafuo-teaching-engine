import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import {
  graphParts,
  graphSpec,
} from '@/lib/server/teaching-package/whiteboard-episode/graph-engine';

const range = { min: -4, max: 4, step: 2 };
const y = { min: 0, max: 12, step: 3 };
describe('native mathematical graphs', () => {
  it('shows y=x at 45 degrees on equal ranges', () => {
    const parts = graphParts({
      kind: 'cartesian',
      x: range,
      y: range,
      xLabel: null,
      yLabel: null,
      points: [],
      vectors: [],
      curves: [{ kind: 'linear', m: 1, b: 0, label: null }],
    });
    const curve = parts[1]!.ink[0]!;
    if (curve.op !== 'line') throw Error('Expected straight line');
    expect(curve.x2 - curve.x1).toBeCloseTo(curve.y1 - curve.y2);
  });
  it('exposes a strict mathematical-only transport schema', () => {
    expect(() => z.toJSONSchema(graphSpec)).not.toThrow();
    const valid = { kind: 'number-line', range, points: [], intervals: [], inequalities: [] };
    expect(graphSpec.safeParse(valid).success).toBe(true);
    expect(graphSpec.safeParse({ ...valid, x: 42 }).success).toBe(false);
    expect(() => graphParts({ ...valid, range: { ...range, step: 0.01 } })).toThrow();
  });
  it('places number-line marks proportionally and keeps intervals and inequalities individually revealable', () => {
    const parts = graphParts({
      kind: 'number-line',
      range,
      points: [
        { value: -2, closed: true, label: null },
        { value: 2, closed: false, label: null },
      ],
      intervals: [{ start: -2, end: 2, startClosed: false, endClosed: true }],
      inequalities: [{ value: 1, relation: '>' }],
    });
    expect(parts.map((p) => p.key)).toEqual([
      'axes',
      'point-1',
      'point-2',
      'interval-1',
      'inequality-1',
    ]);
    const [a, b] = parts.slice(1, 3).map((p) => p.ink[0]);
    expect(a).toMatchObject({ op: 'ellipse', fill: 'ink' });
    expect(b).toMatchObject({ op: 'ellipse' });
    expect(b).not.toHaveProperty('fill');
    if (a?.op === 'ellipse' && b?.op === 'ellipse') {
      expect(b.cx - a.cx).toBeCloseTo((548 - 62) / 2);
    }
  });
  it('clips curves to the explicit axes and does not infer intersection markers', () => {
    const parts = graphParts({
      kind: 'cartesian',
      x: range,
      y: range,
      xLabel: null,
      yLabel: null,
      points: [],
      curves: [
        { kind: 'linear', m: 2, b: 0, label: null },
        { kind: 'quadratic', a: 1, b: 0, c: 0, label: null },
      ],
      vectors: [{ start: { x: 0, y: 0 }, end: { x: 1, y: 1 }, label: null }],
    });
    expect(parts.map((p) => p.key)).toEqual(['axes', 'curve-1', 'curve-2', 'vector-1']);
    expect(parts[1]?.ink).toHaveLength(1);
    for (const op of parts.slice(1, 3).flatMap((p) => p.ink)) {
      expect(op.op).toBe('line');
      if (op.op === 'line')
        for (const y of [op.y1, op.y2]) expect(y).toBeGreaterThanOrEqual(30 - 1e-6);
    }
  });
  it('renders bars with proportional heights', () => {
    const p = graphParts({
      kind: 'bars',
      y,
      yLabel: null,
      categories: [
        { label: 'A', value: 3 },
        { label: 'B', value: 9 },
      ],
    });
    const a = p[1]?.ink[0],
      b = p[2]?.ink[0];
    if (a?.op !== 'rect' || b?.op !== 'rect') throw Error('Expected bars');
    expect(b.h / a.h).toBeCloseTo(3);
    expect(b.y + b.h).toBeCloseTo(a.y + a.h);
  });
  it('uses actual histogram bin widths and rejects overlap', () => {
    const spec = {
      kind: 'histogram',
      x: range,
      y,
      xLabel: null,
      yLabel: null,
      bins: [
        { start: -4, end: -2, height: 3 },
        { start: -2, end: 2, height: 6 },
      ],
    };
    const p = graphParts(spec);
    const a = p[1]?.ink[0],
      b = p[2]?.ink[0];
    if (a?.op !== 'rect' || b?.op !== 'rect') throw Error('Expected bins');
    expect(b.w / a.w).toBeCloseTo(2);
    expect(b.x).toBeCloseTo(a.x + a.w);
    expect(() =>
      graphParts({ ...spec, bins: [...spec.bins, { start: 0, end: 4, height: 5 }] }),
    ).toThrow();
  });
  it('constructs proportionate pie sectors with bounded segment count', () => {
    const p = graphParts({
      kind: 'pie',
      categories: [
        { label: 'A', value: 1 },
        { label: 'B', value: 3 },
      ],
    });
    expect(p.map((v) => v.key)).toEqual(['slice-1', 'slice-2']);
    const radial = p[1]?.ink[0];
    expect(radial?.op).toBe('line');
    if (radial?.op === 'line') {
      expect(radial.x2 - radial.x1).toBeCloseTo(135);
      expect(radial.y2 - radial.y1).toBeCloseTo(0);
    }
    expect(p.flatMap((v) => v.ink).length).toBeLessThan(65);
  });
});
