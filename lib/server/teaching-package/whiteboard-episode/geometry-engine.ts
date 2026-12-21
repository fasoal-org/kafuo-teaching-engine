/** Declarative Euclidean constructions in mathematical units, compiled into board ink. */
import { z } from 'zod';
import type { FigurePart } from './figure-types';

type Ink = FigurePart['ink'][number];
const name = z.string().min(1).max(16);
const scalar = z.number().min(-1_000_000).max(1_000_000);
const positive = z.number().positive().max(1_000_000);
const degrees = z.number().min(-36000).max(36000);
const angleDegrees = z.number().gt(0).lt(180);
const point = z.strictObject({ name, x: scalar, y: scalar });
const names = (count: number) => z.array(name).length(count);
const points = (count: number) => z.array(point).length(count);
const edge = z.strictObject({ from: name, to: name });
const edgeLabel = z.strictObject({ ...edge.shape, text: z.string().min(1).max(40) });
const markings = z
  .array(
    z.union([
      z.strictObject({
        kind: z.literal('equal_sides'),
        sides: z.array(edge).min(2).max(10),
        ticks: z.int().min(1).max(3),
      }),
      z.strictObject({
        kind: z.literal('parallel'),
        sides: z.array(edge).min(2).max(10),
        arrows: z.int().min(1).max(2),
      }),
      z.strictObject({ kind: z.literal('right_angle'), at: name }),
    ]),
  )
  .max(10);
const polygonDetail = { labels: z.array(edgeLabel).max(16), marks: markings };
const polar = z.strictObject({ name, angle: degrees });
const featureLabel = z.string().min(1).max(40).nullable();
const circleFeature = z.union([
  z.strictObject({ kind: z.literal('radius'), point: polar, label: featureLabel }),
  z.strictObject({
    kind: z.enum(['diameter', 'chord']),
    from: polar,
    to: polar,
    label: featureLabel,
  }),
  z.strictObject({
    kind: z.literal('tangent'),
    point: polar,
    label: featureLabel,
    mark: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal('arc'),
    from: polar,
    to: polar,
    direction: z.enum(['ccw', 'cw']),
    label: featureLabel,
  }),
]);
const transformShape = {
  vertices: z.array(point).min(1).max(10),
  imageNames: z.array(name).min(1).max(10),
};

/** Closed, coordinate-in-mathematical-units contract. Every object key is required on the wire. */
export const geometrySpec = z.union([
  z.strictObject({
    kind: z.literal('right_triangle'),
    vertices: names(3),
    rightAngle: name,
    lengths: z.strictObject({ AB: positive, AC: positive }),
  }),
  z.strictObject({
    kind: z.literal('right_triangle'),
    vertices: names(3),
    rightAngle: name,
    lengths: z.strictObject({ leg1: positive, leg2: positive }),
  }),
  z.strictObject({ kind: z.literal('points'), points: z.array(point).min(1).max(16) }),
  z.strictObject({
    kind: z.literal('midpoint'),
    endpoints: points(2),
    midpoint: name,
    markEqual: z.boolean(),
  }),
  z.strictObject({ kind: z.enum(['line', 'segment', 'ray']), points: points(2) }),
  z.strictObject({
    kind: z.enum(['parallel', 'perpendicular', 'intersection']),
    lines: z.array(points(2)).length(2),
    intersection: name.nullable(),
    mark: z.boolean(),
  }),
  z.strictObject({
    kind: z.enum(['angle', 'acute_angle', 'right_angle', 'obtuse_angle']),
    points: points(3),
    degrees: angleDegrees.nullable(),
    mark: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal('adjacent_angles'),
    points: points(4),
    degrees: z.array(angleDegrees.nullable()).length(2),
    marks: z.array(z.boolean()).length(2),
  }),
  z.strictObject({ kind: z.literal('triangle'), vertices: points(3), ...polygonDetail }),
  z.strictObject({
    kind: z.literal('isosceles_triangle'),
    vertices: names(3),
    apex: name,
    baseLength: positive,
    legLength: positive,
    ...polygonDetail,
  }),
  z.strictObject({
    kind: z.literal('equilateral_triangle'),
    vertices: names(3),
    sideLength: positive,
    ...polygonDetail,
  }),
  z.strictObject({
    kind: z.literal('square'),
    vertices: names(4),
    sideLength: positive,
    ...polygonDetail,
  }),
  z.strictObject({
    kind: z.literal('rectangle'),
    vertices: names(4),
    width: positive,
    height: positive,
    ...polygonDetail,
  }),
  z.strictObject({
    kind: z.literal('parallelogram'),
    vertices: names(4),
    baseLength: positive,
    height: positive,
    offset: scalar,
    ...polygonDetail,
  }),
  z.strictObject({
    kind: z.literal('rhombus'),
    vertices: names(4),
    sideLength: positive,
    angle: angleDegrees,
    ...polygonDetail,
  }),
  z.strictObject({
    kind: z.literal('trapezoid'),
    vertices: names(4),
    bottomLength: positive,
    topLength: positive,
    height: positive,
    offset: scalar,
    ...polygonDetail,
  }),
  z.strictObject({
    kind: z.literal('regular_polygon'),
    vertices: z.array(name).min(3).max(12),
    sideLength: positive,
    ...polygonDetail,
  }),
  z.strictObject({
    kind: z.enum(['polygon', 'irregular_polygon']),
    vertices: z.array(point).min(3).max(12),
    ...polygonDetail,
  }),
  z.strictObject({
    kind: z.literal('circle'),
    center: point,
    radius: positive,
    features: z.array(circleFeature).max(8),
  }),
  z.strictObject({
    kind: z.literal('construction'),
    vertices: z.array(point).min(2).max(12),
    outline: z.boolean(),
    segments: z
      .array(z.strictObject({ ...edge.shape, dashed: z.boolean(), label: featureLabel }))
      .max(16),
    altitudes: z
      .array(z.strictObject({ from: name, base: edge, foot: name, mark: z.boolean() }))
      .max(4),
  }),
  z.strictObject({ kind: z.literal('reflection'), ...transformShape, axis: points(2) }),
  z.strictObject({ kind: z.literal('rotation'), ...transformShape, center: point, angle: degrees }),
  z.strictObject({
    kind: z.literal('translation'),
    ...transformShape,
    vector: z.strictObject({ dx: scalar, dy: scalar }),
    showVector: z.boolean(),
  }),
  z.strictObject({ kind: z.literal('dilation'), ...transformShape, center: point, factor: scalar }),
]);

type Spec = z.infer<typeof geometrySpec>;
type Point = { x: number; y: number };
type Vertex = Point & { name: string };
type Edge = z.infer<typeof edge>;
type Mark = z.infer<typeof markings>[number];
type EdgeLabel = z.infer<typeof edgeLabel>;
type LineStyle = Pick<Extract<Ink, { op: 'line' }>, 'arrow' | 'dash' | 'color' | 'width'>;
type Color = Extract<Ink, { op: 'line' }>['color'];

const TAU = Math.PI * 2;
const EPS = 1e-7;
const invalid = (message: string): never => {
  throw new Error('Invalid geometry: ' + message);
};
const add = (a: Point, b: Point): Point => ({ x: a.x + b.x, y: a.y + b.y });
const subtract = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
const scale = (a: Point, n: number): Point => ({ x: a.x * n, y: a.y * n });
const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y;
const cross = (a: Point, b: Point) => a.x * b.y - a.y * b.x;
const norm = (a: Point) => Math.hypot(a.x, a.y);
const distance = (a: Point, b: Point) => norm(subtract(a, b));
const average = (a: Point, b: Point) => scale(add(a, b), 0.5);
const radians = (n: number) => (n * Math.PI) / 180;
const direction = (r: number): Point => ({ x: Math.cos(r), y: Math.sin(r) });
const near = (a: number, b: number) =>
  Math.abs(a - b) <= EPS * Math.max(Math.abs(a), Math.abs(b), 1e-9);
function numericLabel(value: string) {
  const normalized = value
    .trim()
    .replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) % 16))
    .replace('٫', '.');
  const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(?:\s*(?:cm|mm|m|km|سم|مم|م|كم))?$/u.exec(
    normalized,
  );
  return match ? Number(match[1]) : undefined;
}
function validateLengthLabel(value: string, length: number) {
  const number = numericLabel(value);
  if (number !== undefined && !near(number, length))
    invalid('length label disagrees with its segment');
}

const unit = (p: Point): Point => {
  const length = norm(p);
  if (!Number.isFinite(length) || length <= 0) return invalid('coincident points');
  return scale(p, 1 / length);
};
const perpendicular = (p: Point): Point => ({ x: -p.y, y: p.x });
const parallel = (a: Point, b: Point) => Math.abs(cross(unit(a), unit(b))) <= EPS;
const orthogonal = (a: Point, b: Point) => Math.abs(dot(unit(a), unit(b))) <= EPS;
const centroid = (vertices: readonly Point[]): Point =>
  scale(vertices.reduce(add, { x: 0, y: 0 }), 1 / vertices.length);
const get = (vertices: readonly Vertex[], key: string): Vertex =>
  vertices.find((vertex) => vertex.name === key) ?? invalid('unknown point ' + key);
const keyName = (key: string) => {
  if (!/^[\p{L}\p{M}\p{N}_′']{1,16}$/u.test(key))
    invalid('point names use letters, numbers or prime marks');
  return key;
};
const edgeKey = (a: Vertex, b: Vertex) =>
  [...a.name].length === 1 && [...b.name].length === 1
    ? a.name + b.name
    : 'edge_' + a.name + '_' + b.name;
const outward = (at: Point, center: Point) =>
  distance(at, center) === 0 ? { x: 0, y: 1 } : unit(subtract(at, center));
const polarPoint = (center: Point, radius: number, angle: number) =>
  add(center, scale(direction(angle), radius));

function ensureVertices(vertices: readonly Vertex[]) {
  const names = new Set<string>();
  for (const vertex of vertices) {
    keyName(vertex.name);
    if (!Number.isFinite(vertex.x) || !Number.isFinite(vertex.y) || names.has(vertex.name))
      invalid('duplicate or invalid vertex');
    names.add(vertex.name);
  }
  for (let i = 0; i < vertices.length; i++)
    for (let j = i + 1; j < vertices.length; j++)
      if (distance(vertices[i]!, vertices[j]!) === 0) invalid('vertices must be distinct');
}

function named(vertices: readonly string[], positions: readonly Point[]): Vertex[] {
  if (vertices.length !== positions.length) invalid('vertex count differs from the construction');
  const result = vertices.map((label, i) => ({ ...positions[i]!, name: label }));
  ensureVertices(result);
  return result;
}

function angleDelta(a: Point, vertex: Point, b: Point) {
  const u = unit(subtract(a, vertex));
  const v = unit(subtract(b, vertex));
  const delta = Math.atan2(cross(u, v), dot(u, v));
  if (Math.abs(delta) < EPS || Math.abs(Math.abs(delta) - Math.PI) <= EPS)
    invalid('angle must be strictly between 0 and 180 degrees');
  return delta;
}

function crossing(a: Point, b: Point, c: Point, d: Point) {
  const u = subtract(b, a);
  const v = subtract(d, c);
  if (parallel(u, v)) return undefined;
  const t = cross(subtract(c, a), v) / cross(u, v);
  return add(a, scale(u, t));
}

function projection(p: Point, a: Point, b: Point) {
  const u = subtract(b, a);
  return add(a, scale(u, dot(subtract(p, a), u) / dot(u, u)));
}

// All construction tests are made in world units, before the single shared board scaling.
function orientation(a: Point, b: Point, c: Point) {
  const u = subtract(b, a);
  const v = subtract(c, a);
  const determinant = cross(u, v);
  const bound = EPS * norm(u) * norm(v);
  return Math.abs(determinant) <= bound ? 0 : Math.sign(determinant);
}
function onSegment(a: Point, b: Point, p: Point) {
  const span = distance(a, b);
  return orientation(a, b, p) === 0 && distance(a, p) + distance(p, b) <= span * (1 + EPS);
}
function intersects(a: Point, b: Point, c: Point, d: Point) {
  const abC = orientation(a, b, c),
    abD = orientation(a, b, d);
  const cdA = orientation(c, d, a),
    cdB = orientation(c, d, b);
  return (
    (abC * abD < 0 && cdA * cdB < 0) ||
    onSegment(a, b, c) ||
    onSegment(a, b, d) ||
    onSegment(c, d, a) ||
    onSegment(c, d, b)
  );
}
function verifyPolygon(vertices: readonly Vertex[]) {
  ensureVertices(vertices);
  const count = vertices.length;
  for (let i = 0; i < count; i++) {
    const a = vertices[i]!,
      b = vertices[(i + 1) % count]!;
    if (orientation(a, b, vertices[(i + 2) % count]!) === 0)
      invalid('polygon has a straight or degenerate vertex');
    for (let j = i + 2; j < count; j++) {
      if (i === 0 && j === count - 1) continue;
      if (intersects(a, b, vertices[j]!, vertices[(j + 1) % count]!))
        invalid('polygon has intersecting edges');
    }
  }
}
function regular(vertices: readonly Vertex[]) {
  const firstSide = distance(vertices[0]!, vertices[1]!);
  const firstTurn = orientation(vertices[0]!, vertices[1]!, vertices[2]!);
  const firstAngle = Math.abs(angleDelta(vertices.at(-1)!, vertices[0]!, vertices[1]!));
  return vertices.every((vertex, i) => {
    const prev = vertices[(i + vertices.length - 1) % vertices.length]!,
      next = vertices[(i + 1) % vertices.length]!;
    return (
      near(distance(vertex, next), firstSide) &&
      orientation(prev, vertex, next) === firstTurn &&
      near(Math.abs(angleDelta(prev, vertex, next)), firstAngle)
    );
  });
}

// Draw data remains in mathematical space until the entire construction's bounds are known.
// Points, text and conventional mark sizes are assigned in board units after scaling so that
// tiny input coordinates cannot produce unreadably small labels.
type Atom =
  | { kind: 'line'; a: Point; b: Point; style: LineStyle }
  | { kind: 'circle'; center: Point; radius: number; color?: Color }
  | { kind: 'dot'; at: Point; color?: Color }
  | { kind: 'label'; at: Point; away: Point; text: string; color?: Color; offset?: number }
  | { kind: 'angle'; vertex: Point; u: Point; v: Point; right: boolean; radius: number }
  | { kind: 'ticks'; a: Point; b: Point; count: number; arrow: boolean };
const linear = (a: Point, b: Point, style: LineStyle = {}): Atom => ({ kind: 'line', a, b, style });
const label = (at: Point, away: Point, text: string, color?: Color, offset?: number): Atom => ({
  kind: 'label',
  at,
  away,
  text,
  color,
  offset,
});

class Figure {
  private readonly parts: { key: string; atoms: Atom[] }[] = [];
  private readonly vertices = new Map<string, Vertex>();
  private readonly keys = new Set<string>();

  has(key: string) {
    return this.keys.has(key);
  }

  part(key: string, atoms: Atom[]) {
    if (!atoms.length || this.keys.has(key)) invalid('duplicate or empty part ' + key);
    this.keys.add(key);
    this.parts.push({ key, atoms });
  }

  point(vertex: Vertex, away: Point = { x: 0, y: 1 }, color?: Color) {
    keyName(vertex.name);
    const saved = this.vertices.get(vertex.name);
    if (saved) {
      if (distance(saved, vertex) > EPS)
        invalid('point name has two different positions: ' + vertex.name);
      return;
    }
    const coincident = [...this.vertices.values()].filter(
      (other) => distance(other, vertex) <= EPS,
    ).length;
    if (coincident) away = direction(Math.atan2(away.y, away.x) + (coincident * Math.PI) / 2);
    this.vertices.set(vertex.name, vertex);
    this.part(vertex.name, [
      { kind: 'dot', at: vertex, color },
      label(vertex, away, vertex.name, color),
    ]);
  }

  segment(a: Vertex, b: Vertex, style: LineStyle = {}, part = edgeKey(a, b)) {
    if (distance(a, b) <= 0) invalid('zero-length segment');
    this.part(part, [linear(a, b, style)]);
  }

  sideLabel(a: Vertex, b: Vertex, center: Point, value: string, part = 'label_' + edgeKey(a, b)) {
    validateLengthLabel(value, distance(a, b));
    const at = average(a, b);
    const normal = perpendicular(unit(subtract(b, a)));
    const away = dot(normal, subtract(at, center)) < 0 ? scale(normal, -1) : normal;
    this.part(part, [label(at, away, value)]);
  }

  angle(key: string, a: Point, vertex: Point, b: Point, right = false) {
    const u = unit(subtract(a, vertex)),
      v = unit(subtract(b, vertex));
    if (right && !orthogonal(u, v)) invalid('right-angle mark disagrees with the construction');
    this.part(key, [
      {
        kind: 'angle',
        vertex,
        u,
        v,
        right,
        radius: Math.min(distance(a, vertex), distance(b, vertex)),
      },
    ]);
  }

  angleLabel(key: string, a: Point, vertex: Point, b: Point, value: number) {
    const delta = angleDelta(a, vertex, b);
    if (!near((Math.abs(delta) * 180) / Math.PI, value))
      invalid('angle label disagrees with its rays');
    const u = unit(subtract(a, vertex));
    const halfway = direction(Math.atan2(u.y, u.x) + delta / 2);
    this.part(key, [label(vertex, halfway, String(value) + '°', undefined, 24)]);
  }

  ticks(key: string, a: Point, b: Point, count: number, arrow: boolean) {
    this.part(key, [{ kind: 'ticks', a, b, count, arrow }]);
  }

  finish(): FigurePart[] {
    const bounds = this.parts.flatMap(({ atoms }) =>
      atoms.flatMap((atom): Point[] => {
        switch (atom.kind) {
          case 'line':
            return [atom.a, atom.b];
          case 'circle':
            return [
              add(atom.center, { x: -atom.radius, y: -atom.radius }),
              add(atom.center, { x: atom.radius, y: atom.radius }),
            ];
          case 'dot':
          case 'label':
            return [atom.at];
          case 'angle':
            return [atom.vertex];
          case 'ticks':
            return [atom.a, atom.b];
        }
      }),
    );
    if (!bounds.length) invalid('construction is empty');
    const minX = Math.min(...bounds.map((p) => p.x)),
      maxX = Math.max(...bounds.map((p) => p.x));
    const minY = Math.min(...bounds.map((p) => p.y)),
      maxY = Math.max(...bounds.map((p) => p.y));
    const sx = maxX - minX,
      sy = maxY - minY;
    const factor =
      sx === 0 && sy === 0 ? 1 : Math.min(sx ? 520 / sx : Infinity, sy ? 320 / sy : Infinity);
    if (!Number.isFinite(factor) || factor <= 0) invalid('construction cannot be scaled');
    const board = (p: Point): Point => ({
      x: 40 + (p.x - minX) * factor,
      y: 40 + (maxY - p.y) * factor,
    });
    const inkLine = (a: Point, b: Point, style: LineStyle = {}): Ink => ({
      op: 'line',
      x1: a.x,
      y1: a.y,
      x2: b.x,
      y2: b.y,
      ...style,
    });
    const convert = (atom: Atom): Ink[] => {
      switch (atom.kind) {
        case 'line':
          return [inkLine(board(atom.a), board(atom.b), atom.style)];
        case 'circle': {
          const center = board(atom.center);
          return [
            {
              op: 'ellipse',
              cx: center.x,
              cy: center.y,
              rx: atom.radius * factor,
              ry: atom.radius * factor,
              ...(atom.color ? { color: atom.color } : {}),
            },
          ];
        }
        case 'dot': {
          const at = board(atom.at);
          return [
            {
              op: 'ellipse',
              cx: at.x,
              cy: at.y,
              rx: 4,
              ry: 4,
              width: 1,
              fill: atom.color ?? 'ink',
              ...(atom.color ? { color: atom.color } : {}),
            },
          ];
        }
        case 'label': {
          const at = board(atom.at),
            away = unit(atom.away);
          const room =
            22 + (atom.offset ?? 0) + Math.abs(away.x) * Math.min(45, [...atom.text].length * 6);
          return [
            {
              op: 'write',
              text: atom.text,
              x: at.x + away.x * room,
              y: at.y - away.y * room - 14,
              size: 28,
              anchor: 'middle',
              ...(atom.color ? { color: atom.color } : {}),
            },
          ];
        }
        case 'angle': {
          const at = board(atom.vertex),
            u = { x: atom.u.x, y: -atom.u.y },
            v = { x: atom.v.x, y: -atom.v.y };
          const radius = Math.min(atom.right ? 26 : 38, atom.radius * factor * 0.28);
          if (atom.right) {
            const first = add(at, scale(u, radius)),
              last = add(at, scale(v, radius)),
              corner = add(first, scale(v, radius));
            return [inkLine(first, corner, { width: 3 }), inkLine(corner, last, { width: 3 })];
          }
          const start = Math.atan2(u.y, u.x),
            sweep = Math.atan2(cross(u, v), dot(u, v));
          const steps = Math.max(4, Math.ceil(Math.abs(sweep) / (Math.PI / 12)));
          return Array.from({ length: steps }, (_, i) =>
            inkLine(
              polarPoint(at, radius, start + (sweep * i) / steps),
              polarPoint(at, radius, start + (sweep * (i + 1)) / steps),
              { width: 3 },
            ),
          );
        }
        case 'ticks': {
          const a = board(atom.a),
            b = board(atom.b),
            axis = unit(subtract(b, a)),
            normal = perpendicular(axis);
          const middle = average(a, b);
          const half = Math.min(11, distance(a, b) / (atom.count * 4));
          return Array.from({ length: atom.count }, (_, i) => {
            const at = add(middle, scale(axis, (i - (atom.count - 1) / 2) * half * 1.4));
            if (atom.arrow) {
              const back = subtract(at, scale(axis, half));
              return [
                inkLine(add(back, scale(normal, half * 0.6)), at, { width: 3 }),
                inkLine(add(back, scale(normal, -half * 0.6)), at, { width: 3 }),
              ];
            }
            return [
              inkLine(add(at, scale(normal, half)), add(at, scale(normal, -half)), { width: 3 }),
            ];
          }).flat();
        }
      }
    };
    const result = this.parts.map(({ key, atoms }) => ({ key, ink: atoms.flatMap(convert) }));
    if (result.reduce((count, part) => count + part.ink.length, 0) > 400)
      invalid('construction needs too many drawing operations');
    return result;
  }
}

function edgeOf(vertices: readonly Vertex[], descriptor: Edge) {
  const a = get(vertices, descriptor.from),
    b = get(vertices, descriptor.to);
  const i = vertices.indexOf(a),
    j = vertices.indexOf(b);
  if (Math.abs(i - j) !== 1 && Math.abs(i - j) !== vertices.length - 1)
    invalid('marked or labelled segment is not a polygon side');
  return [a, b] as const;
}
function polygonDetails(
  figure: Figure,
  vertices: readonly Vertex[],
  labels: readonly EdgeLabel[],
  marks: readonly Mark[],
) {
  const center = centroid(vertices);
  for (const { text, ...edge } of labels) {
    const [a, b] = edgeOf(vertices, edge);
    const canonical =
      Math.abs(vertices.indexOf(a) - vertices.indexOf(b)) === 1
        ? vertices.indexOf(a) < vertices.indexOf(b)
          ? [a, b]
          : [b, a]
        : vertices.indexOf(a) === vertices.length - 1
          ? [a, b]
          : [b, a];
    figure.sideLabel(canonical[0]!, canonical[1]!, center, text);
  }
  marks.forEach((mark, index) => {
    if (mark.kind === 'right_angle') {
      const vertex = get(vertices, mark.at),
        i = vertices.indexOf(vertex);
      figure.angle(
        'rightAngle_' + mark.at,
        vertices[(i + vertices.length - 1) % vertices.length]!,
        vertex,
        vertices[(i + 1) % vertices.length]!,
        true,
      );
      return;
    }
    const sides = mark.sides.map((side) => edgeOf(vertices, side));
    const [first, second] = sides[0]!;
    const direction = subtract(second, first);
    const seen = new Set<string>();
    sides.forEach(([a, b], j) => {
      const sideKey = [a.name, b.name].sort().join('|');
      if (seen.has(sideKey)) invalid('duplicate side in marking');
      seen.add(sideKey);
      if (
        mark.kind === 'equal_sides'
          ? !near(distance(a, b), distance(first, second))
          : !parallel(subtract(b, a), direction)
      )
        invalid('side marking disagrees with the construction');
      // Consistent chevron direction on parallel lines, regardless of polygon traversal.
      const aligned =
        mark.kind === 'parallel' && dot(subtract(b, a), direction) < 0 ? [b, a] : [a, b];
      figure.ticks(
        'mark_' + index + '_' + j,
        aligned[0]!,
        aligned[1]!,
        mark.kind === 'parallel' ? mark.arrows : mark.ticks,
        mark.kind === 'parallel',
      );
    });
  });
}
function outline(figure: Figure, vertices: readonly Vertex[], color?: Color) {
  ensureVertices(vertices);
  if (vertices.length > 2) verifyPolygon(vertices);
  const center = centroid(vertices);
  const edgeCount = vertices.length === 2 ? 1 : vertices.length > 2 ? vertices.length : 0;
  for (let i = 0; i < edgeCount; i++) {
    const a = vertices[i]!;
    const b = vertices[(i + 1) % vertices.length]!;
    const key = edgeKey(a, b);
    figure.segment(a, b, color ? { color } : {}, color && figure.has(key) ? 'image_' + key : key);
  }
  for (const vertex of vertices) figure.point(vertex, outward(vertex, center), color);
}
function polygon(
  figure: Figure,
  vertices: readonly Vertex[],
  labels: readonly EdgeLabel[],
  marks: readonly Mark[],
) {
  outline(figure, vertices);
  polygonDetails(figure, vertices, labels, marks);
}

function rightTriangle(figure: Figure, input: Extract<Spec, { kind: 'right_triangle' }>) {
  if ('leg1' in input.lengths) {
    if (new Set(input.vertices).size !== 3 || !input.vertices.includes(input.rightAngle))
      invalid('right angle must name one of three distinct vertices');
    const others = input.vertices.filter((vertex) => vertex !== input.rightAngle);
    const { leg1, leg2 } = input.lengths;
    const [right, first, second] = named(
      [input.rightAngle, ...others],
      [
        { x: 0, y: 0 },
        { x: leg1, y: 0 },
        { x: 0, y: leg2 },
      ],
    ) as [Vertex, Vertex, Vertex];
    const vertices = [right, first, second];
    figure.segment(right, first);
    figure.segment(right, second);
    figure.segment(first, second);
    figure.angle('rightAngle', first, right, second, true);
    const center = centroid(vertices);
    input.vertices.forEach((key) => {
      const vertex = get(vertices, key);
      figure.point(vertex, outward(vertex, center));
    });
    figure.sideLabel(right, first, center, String(leg1));
    figure.sideLabel(right, second, center, String(leg2));
    return;
  }
  if (
    new Set(input.vertices).size !== 3 ||
    !['A', 'B', 'C'].every((vertex) => input.vertices.includes(vertex))
  )
    invalid('AB and AC lengths require vertices A, B and C');
  const { AB, AC } = input.lengths;
  let coords: [Point, Point, Point];
  switch (input.rightAngle) {
    case 'A':
      coords = [
        { x: 0, y: 0 },
        { x: AB, y: 0 },
        { x: 0, y: AC },
      ];
      break;
    case 'B': {
      if (AC <= AB) invalid('AC is the hypotenuse and must exceed AB');
      coords = [
        { x: 0, y: 0 },
        { x: AB, y: 0 },
        { x: AB, y: Math.sqrt((AC - AB) * (AC + AB)) },
      ];
      break;
    }
    case 'C': {
      if (AB <= AC) invalid('AB is the hypotenuse and must exceed AC');
      coords = [
        { x: 0, y: 0 },
        { x: Math.sqrt((AB - AC) * (AB + AC)), y: AC },
        { x: 0, y: AC },
      ];
      break;
    }
    default:
      return invalid('right angle must name one of the triangle vertices');
  }
  const [a, b, c] = named(['A', 'B', 'C'], coords) as [Vertex, Vertex, Vertex];
  figure.segment(a, b, {}, 'AB');
  figure.segment(a, c, {}, 'AC');
  figure.segment(b, c, {}, 'BC');
  const vertices = [a, b, c],
    right = get(vertices, input.rightAngle),
    others = vertices.filter((vertex) => vertex !== right);
  figure.angle('rightAngle', others[0]!, right, others[1]!, true);
  const center = centroid(vertices);
  vertices.forEach((vertex) => figure.point(vertex, outward(vertex, center)));
  figure.sideLabel(a, b, center, String(AB), 'label_AB');
  figure.sideLabel(a, c, center, String(AC), 'label_AC');
}

function extendedLine(a: Vertex, b: Vertex, extent = distance(a, b) * 0.3, forwardOnly = false) {
  const axis = unit(subtract(b, a));
  return [forwardOnly ? a : subtract(a, scale(axis, extent)), add(b, scale(axis, extent))] as const;
}
function lineRelationship(
  figure: Figure,
  input: Extract<Spec, { kind: 'parallel' | 'perpendicular' | 'intersection' }>,
) {
  const [[a, b], [c, d]] = input.lines as [[Vertex, Vertex], [Vertex, Vertex]];
  ensureVertices([a, b]);
  ensureVertices([c, d]);
  const u = subtract(b, a),
    v = subtract(d, c),
    isParallel = parallel(u, v);
  const point = crossing(a, b, c, d);
  if (input.kind === 'parallel') {
    if (!isParallel || orientation(a, b, c) === 0 || input.intersection !== null)
      invalid('parallel lines must be distinct and have no intersection');
  } else {
    if (!point) return invalid('intersecting lines cannot be parallel');
    if (input.kind === 'perpendicular' && !orthogonal(u, v)) invalid('lines are not perpendicular');
    if (input.kind === 'intersection' && input.mark)
      invalid('a plain intersection has no right-angle mark');
  }
  for (const [from, to, key] of [
    [a, b, edgeKey(a, b)],
    [c, d, edgeKey(c, d)],
  ] as const) {
    const axis = unit(subtract(to, from));
    const run = distance(from, to),
      relative = point ? dot(subtract(point, from), axis) : 0;
    const lo = Math.min(0, relative) - run * 0.25,
      hi = Math.max(run, relative) + run * 0.25;
    if (hi - lo > 50 * Math.max(distance(a, b), distance(c, d)))
      invalid('intersection lies too far outside the specified figure');
    figure.part(key, [
      linear(add(from, scale(axis, lo)), add(from, scale(axis, hi)), { arrow: 'both' }),
    ]);
  }
  for (const vertex of [a, b, c, d]) figure.point(vertex);
  if (point && input.intersection !== null)
    figure.point({ ...point, name: input.intersection }, { x: 1, y: 1 });
  if (input.mark && input.kind === 'parallel') {
    figure.ticks('parallel_1', a, b, 1, true);
    const aligned = dot(u, v) < 0 ? [d, c] : [c, d];
    figure.ticks('parallel_2', aligned[0]!, aligned[1]!, 1, true);
  }
  if (input.mark && input.kind === 'perpendicular' && point) {
    const arm = Math.min(distance(a, b), distance(c, d)) / 2;
    figure.angle(
      'rightAngle',
      add(point, scale(unit(u), arm)),
      point,
      add(point, scale(unit(v), arm)),
      true,
    );
  }
}

function renderAngle(
  figure: Figure,
  a: Vertex,
  vertex: Vertex,
  b: Vertex,
  degree: number | null,
  mark: boolean,
  key: string,
  kind: 'angle' | 'acute_angle' | 'right_angle' | 'obtuse_angle',
) {
  const delta = angleDelta(a, vertex, b),
    actual = (Math.abs(delta) * 180) / Math.PI;
  if (
    (kind === 'acute_angle' && actual >= 90 - EPS) ||
    (kind === 'right_angle' && !near(actual, 90)) ||
    (kind === 'obtuse_angle' && actual <= 90 + EPS)
  )
    invalid('angle classification disagrees with its rays');
  if (mark) figure.angle(key, a, vertex, b, kind === 'right_angle' || near(actual, 90));
  if (degree !== null) figure.angleLabel('label_' + key, a, vertex, b, degree);
}

function polarVertex(center: Vertex, radius: number, ref: z.infer<typeof polar>): Vertex {
  return { ...polarPoint(center, radius, radians(ref.angle)), name: ref.name };
}
function circle(figure: Figure, input: Extract<Spec, { kind: 'circle' }>) {
  const { center, radius } = input;
  figure.part('circle', [{ kind: 'circle', center, radius }]);
  figure.point(center, { x: 0, y: 1 });
  for (const feature of input.features) {
    if (feature.kind === 'radius' || feature.kind === 'tangent') {
      const vertex = polarVertex(center, radius, feature.point);
      const axis = unit(subtract(vertex, center));
      const key = feature.kind + '_' + vertex.name;
      if (feature.kind === 'radius') {
        figure.segment(center, vertex, {}, key);
        if (feature.label !== null)
          figure.sideLabel(center, vertex, center, feature.label, 'label_' + key);
      } else {
        const tangent = perpendicular(axis),
          a = subtract(vertex, scale(tangent, radius * 0.9)),
          b = add(vertex, scale(tangent, radius * 0.9));
        figure.part(key, [linear(a, b, { arrow: 'both' })]);
        if (feature.label !== null) {
          if (numericLabel(feature.label) !== undefined)
            invalid('an unbounded tangent has no finite length');
          figure.part('label_' + key, [label(average(vertex, b), axis, feature.label)]);
        }
        if (feature.mark) figure.angle('mark_' + key, center, vertex, b, true);
      }
      figure.point(vertex, axis);
      continue;
    }
    const a = polarVertex(center, radius, feature.from),
      b = polarVertex(center, radius, feature.to);
    if (a.name === b.name || distance(a, b) <= radius * EPS)
      invalid('circle feature endpoints must differ');
    const key = feature.kind + '_' + a.name + '_' + b.name;
    if (feature.kind === 'arc') {
      const start = radians(feature.from.angle),
        end = radians(feature.to.angle);
      const ccw = (((end - start) % TAU) + TAU) % TAU;
      const sweep = feature.direction === 'ccw' ? ccw : ccw - TAU;
      const count = Math.max(4, Math.ceil(Math.abs(sweep) / (Math.PI / 16)));
      figure.part(
        key,
        Array.from({ length: count }, (_, i) =>
          linear(
            polarPoint(center, radius, start + (sweep * i) / count),
            polarPoint(center, radius, start + (sweep * (i + 1)) / count),
            { color: 'blue', width: 6 },
          ),
        ),
      );
      if (feature.label !== null) {
        const degreeText = /^(.*)°\s*$/u.exec(feature.label);
        const suppliedDegrees = degreeText ? numericLabel(degreeText[1]!) : undefined;
        if (
          suppliedDegrees !== undefined &&
          !near(suppliedDegrees, (Math.abs(sweep) * 180) / Math.PI)
        )
          invalid('arc degree label disagrees with its endpoints');
        const middle = start + sweep / 2;
        figure.part('label_' + key, [
          label(polarPoint(center, radius, middle), direction(middle), feature.label),
        ]);
      }
    } else {
      if (feature.kind === 'diameter' && !near(distance(a, b), 2 * radius))
        invalid('diameter endpoints must be opposite');
      figure.segment(a, b, {}, key);
      if (feature.label !== null) figure.sideLabel(a, b, center, feature.label, 'label_' + key);
    }
    figure.point(a, outward(a, center));
    figure.point(b, outward(b, center));
  }
}

function construction(figure: Figure, input: Extract<Spec, { kind: 'construction' }>) {
  const vertices = input.vertices.slice();
  ensureVertices(vertices);
  const sides = new Set<string>();
  const side = (a: Vertex, b: Vertex) => [a.name, b.name].sort().join('|');
  if (input.outline)
    for (let i = 0; i < (vertices.length === 2 ? 1 : vertices.length); i++)
      sides.add(side(vertices[i]!, vertices[(i + 1) % vertices.length]!));
  if (input.outline) outline(figure, vertices);
  else for (const vertex of vertices) figure.point(vertex, outward(vertex, centroid(vertices)));
  input.segments.forEach((segment, i) => {
    const a = get(vertices, segment.from),
      b = get(vertices, segment.to);
    const key = 'aux_' + i;
    if (sides.has(side(a, b))) invalid('construction repeats a segment');
    sides.add(side(a, b));
    figure.segment(a, b, { dash: segment.dashed }, key);
    if (segment.label !== null)
      figure.sideLabel(a, b, centroid(vertices), segment.label, 'label_' + key);
  });
  input.altitudes.forEach((altitude, i) => {
    const apex = get(vertices, altitude.from),
      a = get(vertices, altitude.base.from),
      b = get(vertices, altitude.base.to);
    if (a === b || apex === a || apex === b) invalid('altitude needs a point and a distinct base');
    const foot: Vertex = { ...projection(apex, a, b), name: altitude.foot };
    if (distance(apex, foot) <= EPS * distance(a, b)) invalid('altitude is degenerate');
    const key = 'altitude_' + i;
    if (!sides.has(side(a, b))) {
      figure.segment(a, b, {}, 'base_' + i);
      sides.add(side(a, b));
    }
    figure.segment(apex, foot, { dash: true }, key);
    if (!onSegment(a, b, foot)) {
      const end = distance(a, foot) < distance(b, foot) ? a : b;
      figure.part('extension_' + i, [linear(end, foot, { dash: true })]);
    }
    figure.point(foot, outward(foot, centroid(vertices)));
    if (altitude.mark) {
      const end = distance(a, foot) > distance(b, foot) ? a : b;
      figure.angle('rightAngle_' + i, apex, foot, end, true);
    }
    const existing = vertices.find((vertex) => vertex.name === foot.name);
    if (!existing) vertices.push(foot);
  });
}

function transformation(
  figure: Figure,
  input: Extract<Spec, { kind: 'reflection' | 'rotation' | 'translation' | 'dilation' }>,
) {
  ensureVertices(input.vertices);
  if (input.vertices.length > 2) verifyPolygon(input.vertices);
  if (input.vertices.length !== input.imageNames.length)
    invalid('each transformed point needs its supplied image name');
  const original = input.vertices;
  let move: (p: Point) => Point;
  switch (input.kind) {
    case 'reflection': {
      const [a, b] = input.axis as [Vertex, Vertex];
      ensureVertices([a, b]);
      move = (p) => subtract(scale(projection(p, a, b), 2), p);
      break;
    }
    case 'rotation': {
      const angle = radians(input.angle),
        sin = Math.sin(angle),
        cos = Math.cos(angle);
      move = (p) => {
        const d = subtract(p, input.center);
        return add(input.center, { x: d.x * cos - d.y * sin, y: d.x * sin + d.y * cos });
      };
      break;
    }
    case 'translation':
      move = (p) => add(p, { x: input.vector.dx, y: input.vector.dy });
      break;
    case 'dilation': {
      if (input.factor === 0) invalid('dilation factor cannot be zero');
      move = (p) => add(input.center, scale(subtract(p, input.center), input.factor));
      break;
    }
  }
  const image = named(input.imageNames, original.map(move));
  outline(figure, original);
  // If a fixed point uses its original name, draw its label just once. The
  // rest of the image uses independently revealable, teacher-supplied names.
  outline(figure, image, 'blue');
  if (input.kind === 'reflection') {
    const [a, b] = input.axis as [Vertex, Vertex];
    const axis = unit(subtract(b, a)),
      values = [...original, ...image, a, b].map((p) => dot(subtract(p, a), axis));
    const pad = Math.max(distance(a, b), Math.max(...values) - Math.min(...values)) * 0.15;
    figure.part('axis', [
      linear(
        add(a, scale(axis, Math.min(...values) - pad)),
        add(a, scale(axis, Math.max(...values) + pad)),
        { dash: true, color: 'gray', arrow: 'both' },
      ),
    ]);
    figure.point(a);
    figure.point(b);
  } else if (input.kind === 'rotation' || input.kind === 'dilation') figure.point(input.center);
  else if (input.kind === 'translation' && input.showVector) {
    if (distance(original[0]!, image[0]!) === 0)
      invalid('a zero translation has no nonzero vector arrow');
    figure.part('vector', [
      linear(original[0]!, image[0]!, { arrow: true, dash: true, color: 'gray' }),
    ]);
  }
}

/** Construct an independently revealable figure using only the supplied mathematical facts. */
export function geometryParts(value: unknown): FigurePart[] {
  const input = geometrySpec.parse(value);
  const figure = new Figure();
  switch (input.kind) {
    case 'right_triangle':
      rightTriangle(figure, input);
      break;
    case 'points':
      ensureVertices(input.points);
      input.points.forEach((point) => figure.point(point));
      break;
    case 'midpoint': {
      const [a, b] = input.endpoints as [Vertex, Vertex];
      ensureVertices([a, b]);
      const midpoint: Vertex = { ...average(a, b), name: input.midpoint };
      ensureVertices([a, b, midpoint]);
      figure.segment(a, b);
      figure.point(a);
      figure.point(b);
      figure.point(midpoint);
      if (input.markEqual) {
        figure.ticks('equal_1', a, midpoint, 1, false);
        figure.ticks('equal_2', midpoint, b, 1, false);
      }
      break;
    }
    case 'line':
    case 'segment':
    case 'ray': {
      const [a, b] = input.points as [Vertex, Vertex];
      ensureVertices([a, b]);
      if (input.kind === 'segment') figure.segment(a, b);
      else {
        const [from, to] = extendedLine(a, b, distance(a, b) * 0.35, input.kind === 'ray');
        figure.part(edgeKey(a, b), [
          linear(from, to, { arrow: input.kind === 'line' ? 'both' : true }),
        ]);
      }
      figure.point(a);
      figure.point(b);
      break;
    }
    case 'parallel':
    case 'perpendicular':
    case 'intersection':
      lineRelationship(figure, input);
      break;
    case 'angle':
    case 'acute_angle':
    case 'right_angle':
    case 'obtuse_angle': {
      const [a, vertex, b] = input.points as [Vertex, Vertex, Vertex];
      ensureVertices([a, vertex, b]);
      figure.segment(vertex, a);
      figure.segment(vertex, b);
      renderAngle(figure, a, vertex, b, input.degrees, input.mark, 'angle', input.kind);
      figure.point(vertex, outward(vertex, centroid([a, vertex, b])));
      figure.point(a, outward(a, centroid([a, vertex, b])));
      figure.point(b, outward(b, centroid([a, vertex, b])));
      break;
    }
    case 'adjacent_angles': {
      const [a, vertex, shared, b] = input.points as [Vertex, Vertex, Vertex, Vertex];
      ensureVertices([a, vertex, shared, b]);
      const u = subtract(shared, vertex);
      if (cross(u, subtract(a, vertex)) * cross(u, subtract(b, vertex)) >= 0)
        invalid('adjacent angles must lie on opposite sides of their common ray');
      for (const end of [a, shared, b]) figure.segment(vertex, end);
      renderAngle(
        figure,
        a,
        vertex,
        shared,
        input.degrees[0]!,
        input.marks[0]!,
        'angle_1',
        'angle',
      );
      renderAngle(
        figure,
        shared,
        vertex,
        b,
        input.degrees[1]!,
        input.marks[1]!,
        'angle_2',
        'angle',
      );
      [a, vertex, shared, b].forEach((p) =>
        figure.point(p, outward(p, centroid([a, vertex, shared, b]))),
      );
      break;
    }
    case 'triangle':
    case 'polygon':
    case 'irregular_polygon': {
      verifyPolygon(input.vertices);
      if (input.kind === 'irregular_polygon' && regular(input.vertices))
        invalid('polygon is regular');
      polygon(figure, input.vertices, input.labels, input.marks);
      break;
    }
    case 'isosceles_triangle': {
      if (input.baseLength >= 2 * input.legLength)
        invalid('isosceles side lengths violate the triangle inequality');
      if (!input.vertices.includes(input.apex)) invalid('apex must be one of the vertices');
      const half = input.baseLength / 2,
        height = Math.sqrt((input.legLength - half) * (input.legLength + half));
      const base = input.vertices.filter((vertex) => vertex !== input.apex);
      const vertices = named(
        [base[0]!, base[1]!, input.apex],
        [
          { x: 0, y: 0 },
          { x: input.baseLength, y: 0 },
          { x: half, y: height },
        ],
      );
      polygon(figure, vertices, input.labels, input.marks);
      break;
    }
    case 'equilateral_triangle': {
      const s = input.sideLength;
      polygon(
        figure,
        named(input.vertices, [
          { x: 0, y: 0 },
          { x: s, y: 0 },
          { x: s / 2, y: (s * Math.sqrt(3)) / 2 },
        ]),
        input.labels,
        input.marks,
      );
      break;
    }
    case 'square':
    case 'rectangle':
    case 'parallelogram':
    case 'rhombus':
    case 'trapezoid': {
      let width: number, height: number, offset: number, top: number;
      if (input.kind === 'square') {
        width = top = height = input.sideLength;
        offset = 0;
      } else if (input.kind === 'rectangle') {
        width = top = input.width;
        height = input.height;
        offset = 0;
      } else if (input.kind === 'parallelogram') {
        width = top = input.baseLength;
        height = input.height;
        offset = input.offset;
      } else if (input.kind === 'rhombus') {
        width = top = input.sideLength;
        height = input.sideLength * Math.sin(radians(input.angle));
        offset = input.sideLength * Math.cos(radians(input.angle));
      } else {
        width = input.bottomLength;
        top = input.topLength;
        height = input.height;
        offset = input.offset;
        if (near(width, top)) invalid('trapezoid must have exactly one pair of parallel sides');
      }
      polygon(
        figure,
        named(input.vertices, [
          { x: 0, y: 0 },
          { x: width, y: 0 },
          { x: offset + top, y: height },
          { x: offset, y: height },
        ]),
        input.labels,
        input.marks,
      );
      break;
    }
    case 'regular_polygon': {
      const total = input.vertices.length,
        radius = input.sideLength / (2 * Math.sin(Math.PI / total));
      polygon(
        figure,
        named(
          input.vertices,
          input.vertices.map((_, i) =>
            polarPoint({ x: 0, y: 0 }, radius, Math.PI / 2 + (i * TAU) / total),
          ),
        ),
        input.labels,
        input.marks,
      );
      break;
    }
    case 'circle':
      circle(figure, input);
      break;
    case 'construction':
      construction(figure, input);
      break;
    case 'reflection':
    case 'rotation':
    case 'translation':
    case 'dilation':
      transformation(figure, input);
      break;
  }
  return figure.finish();
}
