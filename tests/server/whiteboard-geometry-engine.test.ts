import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  geometryParts,
  geometrySpec,
} from '@/lib/server/teaching-package/whiteboard-episode/geometry-engine';
import type {
  FigurePart,
  FigureInk,
} from '@/lib/server/teaching-package/whiteboard-episode/figure-types';

type Line = Extract<FigureInk, { op: 'line' }>;
type Ellipse = Extract<FigureInk, { op: 'ellipse' }>;
const p = (name: string, x: number, y: number) => ({ name, x, y });
const v = (x: number, y: number) => ({ x, y });
const subtract = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  v(a.x - b.x, a.y - b.y);
const length = (d: { x: number; y: number }) => Math.hypot(d.x, d.y);
const dot = (a: { x: number; y: number }, b: { x: number; y: number }) => a.x * b.x + a.y * b.y;
const cross = (a: { x: number; y: number }, b: { x: number; y: number }) => a.x * b.y - a.y * b.x;
const map = (parts: FigurePart[]) => new Map(parts.map((part) => [part.key, part.ink]));
const line = (parts: FigurePart[], key: string): Line =>
  map(parts)
    .get(key)!
    .find((ink): ink is Line => ink.op === 'line')!;
const dir = (e: Line) => v(e.x2 - e.x1, e.y2 - e.y1);
const point = (parts: FigurePart[], key: string) => {
  const o = map(parts)
    .get(key)!
    .find((ink): ink is Ellipse => ink.op === 'ellipse')!;
  return v(o.cx, o.cy);
};
const texts = (parts: FigurePart[]) =>
  parts.flatMap((part) => part.ink.flatMap((ink) => (ink.op === 'write' ? [ink.text] : [])));
const bare = { labels: [], marks: [] };
function invariants(parts: FigurePart[]) {
  expect(new Set(parts.map((part) => part.key)).size).toBe(parts.length);
  expect(parts.every((part) => part.ink.length > 0)).toBe(true);
  for (const ink of parts.flatMap((part) => part.ink)) {
    expect(['line', 'ellipse', 'rect', 'write']).toContain(ink.op);
    expect(ink).not.toHaveProperty('id');
    expect(ink).not.toHaveProperty('cue');
    expect(ink).not.toHaveProperty('groupId');
    expect(
      Object.values(ink)
        .filter((value) => typeof value === 'number')
        .every(Number.isFinite),
    ).toBe(true);
    if (ink.op === 'line') expect(length(dir(ink))).toBeGreaterThan(0);
  }
}

const right = {
  kind: 'right_triangle',
  vertices: ['A', 'B', 'C'],
  rightAngle: 'A',
  lengths: { AB: 4, AC: 3 },
};

describe('mathematical figure geometry', () => {
  it('builds an exact 3-4-5 right triangle with independently revealable supplied labels only', () => {
    const resolved = geometryParts(right);
    expect(resolved.map((part) => part.key)).toEqual([
      'AB',
      'AC',
      'BC',
      'rightAngle',
      'A',
      'B',
      'C',
      'label_AB',
      'label_AC',
    ]);
    const ab = dir(line(resolved, 'AB')),
      ac = dir(line(resolved, 'AC')),
      bc = dir(line(resolved, 'BC'));
    expect(dot(ab, ac)).toBeCloseTo(0, 7);
    expect(length(ab) / length(ac)).toBeCloseTo(4 / 3, 9);
    expect(length(bc) / length(ac)).toBeCloseTo(5 / 3, 9);
    const square = map(resolved).get('rightAngle') as Line[];
    expect(square).toHaveLength(2);
    expect(dot(dir(square[0]!), dir(square[1]!))).toBeCloseTo(0, 7);
    expect(texts(resolved)).toEqual(['A', 'B', 'C', '4', '3']);
    expect(texts(resolved)).not.toContain('5');
    expect(geometryParts(right)).toEqual(resolved);
    invariants(resolved);
  });

  it('validates named right angles and the hypotenuse when a different vertex is right', () => {
    const atB = geometryParts({ ...right, rightAngle: 'B', lengths: { AB: 3, AC: 5 } });
    expect(dot(dir(line(atB, 'AB')), dir(line(atB, 'BC')))).toBeCloseTo(0, 7);
    expect(length(dir(line(atB, 'BC'))) / length(dir(line(atB, 'AB')))).toBeCloseTo(4 / 3, 8);
    expect(() => geometryParts({ ...right, rightAngle: 'B' })).toThrow(/hypotenuse/);
    expect(() => geometryParts({ ...right, rightAngle: 'D' })).toThrow(/right angle/);
  });

  it('uses explicit legs and arbitrary Arabic vertex names without supplying a hypotenuse label', () => {
    const parts = geometryParts({
      kind: 'right_triangle',
      vertices: ['أ', 'ب', 'ج'],
      rightAngle: 'ب',
      lengths: { leg1: 4, leg2: 3 },
    });
    expect(parts.map((part) => part.key)).toEqual([
      'بأ',
      'بج',
      'أج',
      'rightAngle',
      'أ',
      'ب',
      'ج',
      'label_بأ',
      'label_بج',
    ]);
    const first = dir(line(parts, 'بأ')),
      second = dir(line(parts, 'بج'));
    expect(dot(first, second)).toBeCloseTo(0, 8);
    expect(length(first) / length(second)).toBeCloseTo(4 / 3, 8);
    expect(texts(parts)).toEqual(['أ', 'ب', 'ج', '4', '3']);
    invariants(parts);
  });

  it('preserves points, computes a midpoint, and distinguishes segment, ray and infinite line', () => {
    const points = [p('A', 0, 0), p('B', 8, 2)];
    const middle = geometryParts({
      kind: 'midpoint',
      endpoints: points,
      midpoint: 'M',
      markEqual: true,
    });
    const a = point(middle, 'A'),
      b = point(middle, 'B'),
      m = point(middle, 'M');
    expect(m.x).toBeCloseTo((a.x + b.x) / 2, 8);
    expect(m.y).toBeCloseTo((a.y + b.y) / 2, 8);
    expect(map(middle).has('equal_1')).toBe(true);
    expect(
      map(
        geometryParts({ kind: 'midpoint', endpoints: points, midpoint: 'M', markEqual: false }),
      ).has('equal_1'),
    ).toBe(false);
    const plain = geometryParts({ kind: 'points', points });
    expect(plain.map((part) => part.key)).toEqual(['A', 'B']);
    const segment = geometryParts({ kind: 'segment', points });
    expect(line(segment, 'AB').arrow).toBeUndefined();
    const ray = geometryParts({ kind: 'ray', points });
    expect(line(ray, 'AB').arrow).toBe(true);
    expect(line(ray, 'AB').x1).toBe(point(ray, 'A').x);
    const infinite = geometryParts({ kind: 'line', points });
    expect(line(infinite, 'AB').arrow).toBe('both');
    expect(line(infinite, 'AB').x1).toBeLessThan(point(infinite, 'A').x);
    invariants(middle);
    invariants(ray);
  });

  it('tests line relationships and marks geometry only when explicitly requested', () => {
    const horizontal = [p('A', -2, 0), p('B', 2, 0)];
    const vertical = [p('C', 0, -2), p('D', 0, 2)];
    const parts = geometryParts({
      kind: 'perpendicular',
      lines: [horizontal, vertical],
      intersection: 'O',
      mark: true,
    });
    expect(dot(dir(line(parts, 'AB')), dir(line(parts, 'CD')))).toBeCloseTo(0, 8);
    expect(point(parts, 'O').x).toBe(line(parts, 'CD').x1);
    expect(point(parts, 'O').y).toBe(line(parts, 'AB').y1);
    expect(map(parts).has('rightAngle')).toBe(true);
    const parallel = [p('C', -2, 2), p('D', 2, 2)];
    const lines = geometryParts({
      kind: 'parallel',
      lines: [horizontal, parallel],
      intersection: null,
      mark: false,
    });
    expect(cross(dir(line(lines, 'AB')), dir(line(lines, 'CD')))).toBeCloseTo(0, 8);
    expect(map(lines).has('parallel_1')).toBe(false);
    const crossed = geometryParts({
      kind: 'intersection',
      lines: [horizontal, [p('C', -1, -1), p('D', 1, 1)]],
      intersection: 'X',
      mark: false,
    });
    expect(map(crossed).has('X')).toBe(true);
    expect(() =>
      geometryParts({
        kind: 'parallel',
        lines: [horizontal, vertical],
        intersection: null,
        mark: false,
      }),
    ).toThrow(/parallel/);
    expect(() =>
      geometryParts({
        kind: 'perpendicular',
        lines: [horizontal, [p('C', -1, -1), p('D', 1, 1)]],
        intersection: null,
        mark: true,
      }),
    ).toThrow(/perpendicular/);
    invariants(parts);
    invariants(lines);
    invariants(crossed);
  });

  it('validates acute, right, obtuse and adjacent angle values against the rays', () => {
    const a = p('A', 1, 0),
      o = p('O', 0, 0),
      b = p('B', 1, 1),
      c = p('C', -1, 1),
      d = p('D', 0, 1);
    for (const [kind, endpoint, degrees] of [
      ['acute_angle', b, 45],
      ['right_angle', d, 90],
      ['obtuse_angle', c, 135],
    ] as const) {
      const parts = geometryParts({ kind, points: [a, o, endpoint], degrees, mark: true });
      expect(texts(parts)).toContain(degrees + '°');
      expect(map(parts).has('angle')).toBe(true);
      invariants(parts);
    }
    expect(() =>
      geometryParts({ kind: 'acute_angle', points: [a, o, b], degrees: 60, mark: true }),
    ).toThrow(/angle label/);
    expect(() =>
      geometryParts({ kind: 'right_angle', points: [a, o, b], degrees: null, mark: false }),
    ).toThrow(/classification/);
    const adjacent = geometryParts({
      kind: 'adjacent_angles',
      points: [a, o, d, p('C', -1, 0)],
      degrees: [90, 90],
      marks: [true, false],
    });
    expect(map(adjacent).has('angle_1')).toBe(true);
    expect(map(adjacent).has('angle_2')).toBe(false);
    expect(map(adjacent).has('label_angle_2')).toBe(true);
    invariants(adjacent);
    expect(() =>
      geometryParts({
        kind: 'adjacent_angles',
        points: [a, o, d, b],
        degrees: [null, null],
        marks: [false, false],
      }),
    ).toThrow(/opposite sides/);
  });

  it('constructs general, isosceles and equilateral triangles from declared mathematical units', () => {
    const general = geometryParts({
      kind: 'triangle',
      vertices: [p('A', 0, 0), p('B', 4, 0), p('C', 1, 3)],
      ...bare,
    });
    expect(general.filter((part) => part.ink[0]?.op === 'line')).toHaveLength(3);
    const iso = geometryParts({
      kind: 'isosceles_triangle',
      vertices: ['A', 'B', 'C'],
      apex: 'C',
      baseLength: 6,
      legLength: 5,
      ...bare,
    });
    expect(length(dir(line(iso, 'BC'))) / length(dir(line(iso, 'CA')))).toBeCloseTo(1, 8);
    expect(length(dir(line(iso, 'AB'))) / length(dir(line(iso, 'BC')))).toBeCloseTo(6 / 5, 8);
    const equal = geometryParts({
      kind: 'equilateral_triangle',
      vertices: ['A', 'B', 'C'],
      sideLength: 7,
      ...bare,
    });
    const sides = ['AB', 'BC', 'CA'].map((key) => length(dir(line(equal, key))));
    expect(sides[0]).toBeCloseTo(sides[1]!, 8);
    expect(sides[1]).toBeCloseTo(sides[2]!, 8);
    expect(() =>
      geometryParts({
        kind: 'isosceles_triangle',
        vertices: ['A', 'B', 'C'],
        apex: 'C',
        baseLength: 7,
        legLength: 3,
        ...bare,
      }),
    ).toThrow(/triangle inequality/);
    invariants(general);
    invariants(iso);
    invariants(equal);
  });

  it('constructs quadrilaterals, and refuses misleading marks and numeric side labels', () => {
    const vertices = ['A', 'B', 'C', 'D'];
    const square = geometryParts({ kind: 'square', vertices, sideLength: 4, ...bare });
    const rectangle = geometryParts({ kind: 'rectangle', vertices, width: 4, height: 3, ...bare });
    const parallelogram = geometryParts({
      kind: 'parallelogram',
      vertices,
      baseLength: 4,
      height: 3,
      offset: 2,
      ...bare,
    });
    const rhombus = geometryParts({ kind: 'rhombus', vertices, sideLength: 4, angle: 60, ...bare });
    const trapezoid = geometryParts({
      kind: 'trapezoid',
      vertices,
      bottomLength: 6,
      topLength: 3,
      height: 4,
      offset: 2,
      ...bare,
    });
    for (const shape of [square, rectangle, parallelogram, rhombus, trapezoid]) {
      expect(cross(dir(line(shape, 'AB')), dir(line(shape, 'CD')))).toBeCloseTo(0, 8);
      invariants(shape);
    }
    expect(dot(dir(line(rectangle, 'AB')), dir(line(rectangle, 'BC')))).toBeCloseTo(0, 8);
    expect(length(dir(line(rectangle, 'AB'))) / length(dir(line(rectangle, 'BC')))).toBeCloseTo(
      4 / 3,
      8,
    );
    expect(length(dir(line(rhombus, 'AB')))).toBeCloseTo(length(dir(line(rhombus, 'BC'))), 8);
    expect(cross(dir(line(trapezoid, 'BC')), dir(line(trapezoid, 'DA')))).not.toBeCloseTo(0, 8);
    expect(
      square
        .map((part) => part.key)
        .some((key) => key.startsWith('mark_') || key.startsWith('rightAngle')),
    ).toBe(false);
    const labelled = geometryParts({
      kind: 'rectangle',
      vertices,
      width: 4,
      height: 3,
      labels: [{ from: 'A', to: 'B', text: '٤ سم' }],
      marks: [{ kind: 'right_angle', at: 'A' }],
    });
    expect(texts(labelled)).toContain('٤ سم');
    expect(map(labelled).has('rightAngle_A')).toBe(true);
    expect(() =>
      geometryParts({
        kind: 'rectangle',
        vertices,
        width: 4,
        height: 3,
        labels: [{ from: 'A', to: 'B', text: '5' }],
        marks: [],
      }),
    ).toThrow(/length label/);
    expect(() =>
      geometryParts({
        kind: 'rectangle',
        vertices,
        width: 4,
        height: 3,
        labels: [],
        marks: [
          {
            kind: 'equal_sides',
            sides: [
              { from: 'A', to: 'B' },
              { from: 'B', to: 'C' },
            ],
            ticks: 1,
          },
        ],
      }),
    ).toThrow(/side marking/);
    expect(() =>
      geometryParts({
        kind: 'trapezoid',
        vertices,
        bottomLength: 4,
        topLength: 4,
        height: 3,
        offset: 1,
        ...bare,
      }),
    ).toThrow(/exactly one/);
  });

  it('keeps regular polygon sides equal and rejects a crossing or falsely irregular polygon', () => {
    const parts = geometryParts({
      kind: 'regular_polygon',
      vertices: ['A', 'B', 'C', 'D', 'E'],
      sideLength: 4,
      ...bare,
    });
    const sizes = ['AB', 'BC', 'CD', 'DE', 'EA'].map((key) => length(dir(line(parts, key))));
    sizes.forEach((value) => expect(value).toBeCloseTo(sizes[0]!, 8));
    const irregular = geometryParts({
      kind: 'irregular_polygon',
      vertices: [p('A', 0, 0), p('B', 4, 0), p('C', 2, 1), p('D', 0, 3)],
      ...bare,
    });
    invariants(parts);
    invariants(irregular);
    expect(() =>
      geometryParts({
        kind: 'polygon',
        vertices: [p('A', 0, 0), p('B', 3, 3), p('C', 0, 3), p('D', 3, 0)],
        ...bare,
      }),
    ).toThrow(/intersecting/);
    expect(() =>
      geometryParts({
        kind: 'irregular_polygon',
        vertices: [p('A', 0, 0), p('B', 3, 0), p('C', 3, 3), p('D', 0, 3)],
        ...bare,
      }),
    ).toThrow(/regular/);
  });

  it('preserves circle radius, diameter, chord, tangent and arc relationships', () => {
    const a = { name: 'A', angle: 0 },
      b = { name: 'B', angle: 180 },
      c = { name: 'C', angle: 90 };
    const parts = geometryParts({
      kind: 'circle',
      center: p('O', 0, 0),
      radius: 4,
      features: [
        { kind: 'radius', point: a, label: '4' },
        { kind: 'diameter', from: a, to: b, label: '8' },
        { kind: 'chord', from: a, to: c, label: null },
        { kind: 'tangent', point: a, label: 't', mark: true },
        { kind: 'arc', from: a, to: c, direction: 'ccw', label: '90°' },
      ],
    });
    const circle = map(parts).get('circle')![0] as Ellipse;
    expect(circle.rx).toBeCloseTo(circle.ry, 10);
    expect(length(dir(line(parts, 'radius_A')))).toBeCloseTo(circle.rx, 8);
    expect(length(dir(line(parts, 'diameter_A_B')))).toBeCloseTo(2 * circle.rx, 8);
    expect(length(dir(line(parts, 'chord_A_C')))).toBeCloseTo(Math.sqrt(2) * circle.rx, 8);
    expect(dot(dir(line(parts, 'radius_A')), dir(line(parts, 'tangent_A')))).toBeCloseTo(0, 8);
    for (const edge of map(parts).get('arc_A_C') as Line[]) {
      expect(length(subtract(v(edge.x1, edge.y1), v(circle.cx, circle.cy)))).toBeCloseTo(
        circle.rx,
        8,
      );
      expect(length(subtract(v(edge.x2, edge.y2), v(circle.cx, circle.cy)))).toBeCloseTo(
        circle.rx,
        8,
      );
    }
    expect(texts(parts)).toEqual(expect.arrayContaining(['4', '8', 't', '90°']));
    expect(() =>
      geometryParts({
        kind: 'circle',
        center: p('O', 0, 0),
        radius: 4,
        features: [{ kind: 'diameter', from: a, to: c, label: null }],
      }),
    ).toThrow(/opposite/);
    invariants(parts);
  });

  it('constructs a perpendicular altitude and an extension when its foot lies outside the base', () => {
    const parts = geometryParts({
      kind: 'construction',
      vertices: [p('A', 0, 0), p('B', 4, 0), p('C', 5, 3)],
      outline: true,
      segments: [],
      altitudes: [{ from: 'C', base: { from: 'A', to: 'B' }, foot: 'H', mark: true }],
    });
    expect(dot(dir(line(parts, 'AB')), dir(line(parts, 'altitude_0')))).toBeCloseTo(0, 8);
    expect(point(parts, 'H').x).toBeGreaterThan(point(parts, 'B').x);
    expect(point(parts, 'H').y).toBeCloseTo(point(parts, 'B').y, 8);
    expect(map(parts).has('extension_0')).toBe(true);
    expect(map(parts).has('rightAngle_0')).toBe(true);
    invariants(parts);
  });

  it('computes reflection, rotation, translation and dilation in one shared coordinate system', () => {
    const vertices = [p('A', 1, 1), p('B', 3, 1), p('C', 1, 2)],
      imageNames = ['P', 'Q', 'R'];
    const reflection = geometryParts({
      kind: 'reflection',
      vertices,
      imageNames,
      axis: [p('U', 0, -1), p('V', 0, 3)],
    });
    const axisX = line(reflection, 'axis').x1;
    expect((point(reflection, 'A').x + point(reflection, 'P').x) / 2).toBeCloseTo(axisX, 8);
    expect(point(reflection, 'A').y).toBeCloseTo(point(reflection, 'P').y, 8);
    const rotation = geometryParts({
      kind: 'rotation',
      vertices,
      imageNames,
      center: p('O', 0, 0),
      angle: 90,
    });
    const center = point(rotation, 'O'),
      a = subtract(point(rotation, 'A'), center),
      b = subtract(point(rotation, 'P'), center);
    expect(dot(a, b)).toBeCloseTo(0, 7);
    expect(length(a)).toBeCloseTo(length(b), 8);
    expect(cross(a, b)).toBeLessThan(0);
    const translation = geometryParts({
      kind: 'translation',
      vertices,
      imageNames,
      vector: { dx: 5, dy: -2 },
      showVector: true,
    });
    const delta1 = subtract(point(translation, 'P'), point(translation, 'A')),
      delta2 = subtract(point(translation, 'Q'), point(translation, 'B'));
    expect(delta1.x).toBeCloseTo(delta2.x, 8);
    expect(delta1.y).toBeCloseTo(delta2.y, 8);
    expect(delta1.y / delta1.x).toBeCloseTo(2 / 5, 9);
    const dilation = geometryParts({
      kind: 'dilation',
      vertices,
      imageNames,
      center: p('O', 0, 0),
      factor: 2,
    });
    expect(length(dir(line(dilation, 'PQ'))) / length(dir(line(dilation, 'AB')))).toBeCloseTo(2, 8);
    for (const parts of [reflection, rotation, translation, dilation]) invariants(parts);
    expect(() =>
      geometryParts({ kind: 'dilation', vertices, imageNames, center: p('O', 0, 0), factor: 0 }),
    ).toThrow(/zero/);
  });

  it('has a strict provider-compatible JSON schema and rejects undeclared fields and degenerate geometry', () => {
    const json = z.toJSONSchema(geometrySpec);
    const jsonText = JSON.stringify(json);
    expect(jsonText).not.toContain('prefixItems');
    expect(jsonText).not.toContain('oneOf');
    function check(node: unknown) {
      if (!node || typeof node !== 'object') return;
      const value = node as Record<string, unknown>;
      if (value.type === 'object') {
        expect(value.additionalProperties).toBe(false);
        expect(new Set(value.required as string[])).toEqual(
          new Set(Object.keys(value.properties as object)),
        );
      }
      Object.values(value).forEach(check);
    }
    check(json);
    expect(() => geometryParts({ ...right, hypotenuse: 5 })).toThrow();
    expect(() => geometryParts({ kind: 'segment', points: [p('A', 0, 0), p('B', 0, 0)] })).toThrow(
      /distinct/,
    );
    expect(() => geometryParts({ kind: 'points', points: [p('A', 0, 0), p('A', 1, 0)] })).toThrow(
      /duplicate/,
    );
    expect(() =>
      geometryParts({ kind: 'midpoint', endpoints: [p('A', 0, 0), p('B', 1, 1)], midpoint: 'M' }),
    ).toThrow();
  });
});
