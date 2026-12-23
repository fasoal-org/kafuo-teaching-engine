/**
 * Paths for marks over several exact parts, and for lines that must go around other ink.
 *
 * Pure geometry on measured boxes, in board units. The board runtime draws these paths and
 * the server's planner uses the same functions to keep their room free, so both agree.
 */
export interface LinkedBox {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface LinkedPath {
  d: string;
}
/** What a mark draws. It is clear when its strokes and arrowheads touch no other ink and stay on the board. */
export interface LinkedMark {
  paths: LinkedPath[];
  clear: boolean;
}
interface LinkedPoint {
  x: number;
  y: number;
}
type LinkedSide = 'top' | 'bottom' | 'left' | 'right';

const LINKED_GAP = 6;
/** A line keeps this far from other ink. It starts and ends a little further from its own. */
const LINKED_CLEAR = 6;
const linkedRound = (value: number) => Math.round(value * 100) / 100;
const linkedAt = ({ x, y }: LinkedPoint) => linkedRound(x) + ' ' + linkedRound(y);

export function linkedUnion(boxes: readonly LinkedBox[]): LinkedBox {
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  return {
    x,
    y,
    w: Math.max(...boxes.map((box) => box.x + box.w)) - x,
    h: Math.max(...boxes.map((box) => box.y + box.h)) - y,
  };
}

function linkedOverlap(a: LinkedBox, b: LinkedBox): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}
const linkedBlocked = (box: LinkedBox, ink: readonly LinkedBox[]) =>
  ink.reduce((sum, item) => sum + linkedOverlap(box, item), 0);

const linkedCubic = (
  a: LinkedPoint,
  b: LinkedPoint,
  c: LinkedPoint,
  d: LinkedPoint,
  t: number,
): LinkedPoint => {
  const u = 1 - t;
  const at = (p: number, q: number, r: number, s: number) =>
    u * u * u * p + 3 * u * u * t * q + 3 * u * t * t * r + t * t * t * s;
  return { x: at(a.x, b.x, c.x, d.x), y: at(a.y, b.y, c.y, d.y) };
};

/** Points along a drawn path, at most four units apart. Every path here has absolute commands. */
function linkedPoints(d: string): LinkedPoint[] {
  const out: LinkedPoint[] = [];
  let at: LinkedPoint = { x: 0, y: 0 };
  let bend = at;
  for (const [, kind, rest] of d.matchAll(/([MLCQT])([^MLCQT]*)/g)) {
    const n = (rest!.match(/-?[\d.]+/g) ?? []).map(Number);
    const p = (i: number): LinkedPoint => ({ x: n[i * 2]!, y: n[i * 2 + 1]! });
    const end = p(n.length / 2 - 1);
    if (kind === 'M') {
      out.push(end);
      at = bend = end;
      continue;
    }
    if (kind === 'Q') bend = p(0);
    else if (kind === 'T') bend = { x: 2 * at.x - bend.x, y: 2 * at.y - bend.y };
    const toward = (a: LinkedPoint, b: LinkedPoint, k: number) => ({
      x: a.x + (b.x - a.x) * k,
      y: a.y + (b.y - a.y) * k,
    });
    const [c1, c2] =
      kind === 'C'
        ? [p(0), p(1)]
        : kind === 'L'
          ? [toward(at, end, 1 / 3), toward(at, end, 2 / 3)]
          : [toward(at, bend, 2 / 3), toward(end, bend, 2 / 3)];
    const long = [c1, c2, end].reduce(
      ({ sum, from }, to) => ({ sum: sum + Math.hypot(to.x - from.x, to.y - from.y), from: to }),
      { sum: 0, from: at },
    ).sum;
    const steps = Math.max(1, Math.ceil(long / 4));
    for (let i = 1; i <= steps; i++) out.push(linkedCubic(at, c1, c2, end, i / steps));
    if (kind === 'L' || kind === 'C') bend = end;
    at = end;
  }
  return out;
}

/** Half of the widest stroke. */
const LINKED_STROKE = 2;
/** Whether nothing of these strokes touches the ink or leaves the sides or the top of the board. */
export function linkedClear(
  paths: readonly LinkedPath[],
  ink: readonly LinkedBox[],
  width: number,
  pad = LINKED_STROKE,
): boolean {
  return paths.every(({ d }) =>
    linkedPoints(d).every(
      ({ x, y }) =>
        x >= pad &&
        x <= width - pad &&
        y >= pad &&
        !ink.some(
          (box) =>
            x > box.x - pad &&
            x < box.x + box.w + pad &&
            y > box.y - pad &&
            y < box.y + box.h + pad,
        ),
    ),
  );
}
/** The first clear way to draw a mark. Without one it is still the usual way, and not clear. */
function linkedFirst(
  ways: readonly LinkedPath[][],
  ink: readonly LinkedBox[],
  width: number,
): LinkedMark {
  const paths = ways.find((way) => linkedClear(way, ink, width));
  return { paths: paths ?? ways[0]!, clear: !!paths };
}

/** An arrowhead whose tip is `tip`, on a line that arrives in direction `angle`. */
function linkedHead(tip: LinkedPoint, angle: number, length = 15): LinkedPath {
  const spread = 0.44;
  const wing = (turn: number) => ({
    x: tip.x - length * Math.cos(angle + turn),
    y: tip.y - length * Math.sin(angle + turn),
  });
  return { d: `M ${linkedAt(wing(-spread))} L ${linkedAt(tip)} L ${linkedAt(wing(spread))}` };
}

/**
 * One brace over exact parts. Stacked parts get a vertical brace beside them, parts of one
 * line a horizontal brace under them. When other ink lies between the parts, each part gets
 * its own arm to the shared tip, so the ink in between is not braced. The other side and a
 * flatter brace are tried before a brace touches anything. Stacked parts with neighbours on
 * both sides are joined through the free room between their lines.
 */
export function linkedBracePaths(
  parts: readonly LinkedBox[],
  ink: readonly LinkedBox[],
  width: number,
): LinkedMark {
  const all = linkedUnion(parts);
  const centers = (axis: 'x' | 'y', size: 'w' | 'h') => {
    const values = parts.map((part) => part[axis] + part[size] / 2);
    return Math.max(...values) - Math.min(...values);
  };
  const tallest = Math.max(...parts.map((part) => part.h));
  const vertical = centers('y', 'h') > Math.max(tallest * 0.6, centers('x', 'w') * 0.35);
  const usual = Math.max(16, Math.min(30, (vertical ? all.h : all.w) * 0.16));
  const near = (after: boolean): LinkedBox =>
    vertical
      ? {
          x: after ? all.x + all.w + LINKED_GAP : all.x - LINKED_GAP - usual,
          y: all.y,
          w: usual,
          h: all.h,
        }
      : {
          x: all.x,
          y: after ? all.y + all.h + LINKED_GAP - 2 : all.y - LINKED_GAP - usual,
          w: all.w,
          h: usual,
        };
  const spans = parts
    .map((part) => (vertical ? [part.y, part.y + part.h] : [part.x, part.x + part.w]))
    .sort((a, b) => a[0]! - b[0]!);
  const start = spans[0]![0]!;
  const end = Math.max(...spans.map((span) => span[1]!));
  const tip = (start + end) / 2;
  const between = spans.slice(1).some((span, i) => {
    const gap: LinkedBox = vertical
      ? { x: all.x, y: spans[i]![1]!, w: all.w, h: span[0]! - spans[i]![1]! }
      : { x: spans[i]![1]!, y: all.y, w: span[0]! - spans[i]![1]!, h: all.h };
    return gap.w > 0 && gap.h > 0 && linkedBlocked(gap, ink) > gap.w * gap.h * 0.08;
  });
  const draw = (after: boolean, depth: number): LinkedPath[] => {
    // Work on one axis: `s` runs along the parts, `t` away from them.
    const from = vertical
      ? after
        ? all.x + all.w + LINKED_GAP
        : all.x - LINKED_GAP
      : after
        ? all.y + all.h + LINKED_GAP - 2
        : all.y - LINKED_GAP;
    const sign = after ? 1 : -1;
    const point = (s: number, t: number): LinkedPoint =>
      vertical ? { x: from + sign * t, y: s } : { x: s, y: from + sign * t };
    const half = depth / 2;
    if (between)
      return spans.flatMap(([a, b]) => {
        const mid = (a! + b!) / 2;
        return [
          {
            d: `M ${linkedAt(point(a!, 0))} Q ${linkedAt(point(a!, half))} ${linkedAt(point(mid, half))} Q ${linkedAt(point(b!, half))} ${linkedAt(point(b!, 0))}`,
          },
          {
            d: `M ${linkedAt(point(mid, half))} Q ${linkedAt(point(mid, depth))} ${linkedAt(point(mid + (tip - mid) * 0.5, depth))} T ${linkedAt(point(tip, depth + half))}`,
          },
        ];
      });
    const bend = Math.min(half * 1.6, (end - start) / 4);
    return [
      {
        d: [
          `M ${linkedAt(point(start, 0))}`,
          `Q ${linkedAt(point(start, half))} ${linkedAt(point(start + bend, half))}`,
          `L ${linkedAt(point(tip - bend, half))}`,
          `Q ${linkedAt(point(tip, half))} ${linkedAt(point(tip, depth))}`,
          `Q ${linkedAt(point(tip, half))} ${linkedAt(point(tip + bend, half))}`,
          `L ${linkedAt(point(end - bend, half))}`,
          `Q ${linkedAt(point(end, half))} ${linkedAt(point(end, 0))}`,
        ].join(' '),
      },
    ];
  };
  /** A flat brace under each part and over the next, with their tips joined. */
  const joined = (): LinkedPath[][] => {
    const rows = [...parts].sort((a, b) => a.y - b.y);
    const pairs = rows.slice(1).map((low, i) => ({ high: rows[i]!, low }));
    const base = LINKED_GAP - 2;
    const room = Math.min(...pairs.map(({ high, low }) => low.y - high.y - high.h - 2 * base));
    if (!vertical || room < 20) return [];
    const depth = Math.min(18, room / 2);
    const flat = (box: LinkedBox, under: boolean) => {
      const from = under ? box.y + box.h + base : box.y - base;
      const at = (x: number, t: number) => linkedAt({ x, y: from + (under ? t : -t) });
      const middle = box.x + box.w / 2;
      const half = depth / 2;
      const bend = Math.min(half * 1.6, box.w / 4);
      return {
        tip: { x: middle, y: from + (under ? depth : -depth) },
        d: [
          `M ${at(box.x, 0)}`,
          `Q ${at(box.x, half)} ${at(box.x + bend, half)}`,
          `L ${at(middle - bend, half)}`,
          `Q ${at(middle, half)} ${at(middle, depth)}`,
          `Q ${at(middle, half)} ${at(middle + bend, half)}`,
          `L ${at(box.x + box.w - bend, half)}`,
          `Q ${at(box.x + box.w, half)} ${at(box.x + box.w, 0)}`,
        ].join(' '),
      };
    };
    return [
      pairs.flatMap(({ high, low }) => {
        const a = flat(high, true);
        const b = flat(low, false);
        const y = (a.tip.y + b.tip.y) / 2;
        const line = `M ${linkedAt(a.tip)} C ${linkedAt({ x: a.tip.x, y })} ${linkedAt({ x: b.tip.x, y })} ${linkedAt(b.tip)}`;
        const apart = Math.hypot(a.tip.x - b.tip.x, a.tip.y - b.tip.y) > 1;
        return [{ d: a.d }, ...(apart ? [{ d: line }] : []), { d: b.d }];
      }),
    ];
  };
  const side = linkedBlocked(near(true), ink) <= linkedBlocked(near(false), ink);
  const depths = [usual, Math.max(14, usual * 0.8), Math.max(12, usual * 0.6)];
  return linkedFirst(
    [...depths.flatMap((depth) => [draw(side, depth), draw(!side, depth)]), ...joined()],
    [...ink, ...parts],
    width,
  );
}

/** Ordered curved arrows from one shared part to each part it is applied to. */
export function linkedDistributionPaths(
  source: LinkedBox,
  destinations: readonly LinkedBox[],
  ink: readonly LinkedBox[],
  width: number,
): LinkedMark {
  const routed = (): LinkedMark => {
    const ways = destinations.map((box) =>
      linkedRoute(source, box, [...ink, ...destinations.filter((other) => other !== box)], width),
    );
    return { paths: ways.flatMap(({ paths }) => paths), clear: ways.every(({ clear }) => clear) };
  };
  const line = (box: LinkedBox) =>
    Math.abs(box.y + box.h / 2 - source.y - source.h / 2) < Math.max(source.h, box.h) * 0.75;
  if (!destinations.every(line)) return routed();
  const sx = source.x + source.w / 2;
  const reach = destinations.map((box) => Math.abs(box.x + box.w / 2 - sx));
  const rises = reach.map((distance) => Math.max(18, Math.min(64, 12 + distance * 0.26)));
  const highest = Math.max(...rises);
  const span = linkedUnion([source, ...destinations]);
  const room = (above: boolean): LinkedBox => ({
    x: span.x,
    y: above ? span.y - LINKED_GAP - highest : span.y + span.h + LINKED_GAP,
    w: span.w,
    h: highest,
  });
  const draw = (above: boolean, share: number): LinkedPath[] =>
    destinations.flatMap((box, i) => {
      const base = (part: LinkedBox) => (above ? part.y - 3 : part.y + part.h + 3);
      const ex = box.x + box.w / 2;
      const from = { x: sx, y: base(source) };
      const to = { x: ex, y: base(box) };
      const lift = (above ? -1 : 1) * Math.max(18, rises[i]! * share) * 1.32;
      const c1 = { x: from.x + (to.x - from.x) * 0.18, y: from.y + lift };
      const c2 = { x: to.x - (to.x - from.x) * 0.18, y: to.y + lift };
      return [
        { d: `M ${linkedAt(from)} C ${linkedAt(c1)} ${linkedAt(c2)} ${linkedAt(to)}` },
        linkedHead(to, Math.atan2(to.y - c2.y, to.x - c2.x), 12),
      ];
    });
  const side = linkedBlocked(room(true), ink) <= linkedBlocked(room(false), ink);
  const arcs = linkedFirst(
    [1, 0.75, 0.5].flatMap((share) => [draw(side, share), draw(!side, share)]),
    [...ink, source, ...destinations],
    width,
  );
  if (arcs.clear) return arcs;
  const other = routed();
  return other.clear ? other : arcs;
}

interface LinkedWay {
  paths: LinkedPath[];
  /** How much of the line comes closer to other ink than it should. */
  near: number;
  cost: number;
}

/**
 * The curves from one measured part to another, best first. Each side of both boxes and three
 * bends are tried in a fixed order: other ink first, then length. Same input, same line.
 */
function linkedCurves(
  from: LinkedBox,
  to: LinkedBox,
  ink: readonly LinkedBox[],
  width: number,
): LinkedWay[] {
  const sides: readonly LinkedSide[] = ['bottom', 'top', 'right', 'left'];
  const normal = { top: [0, -1], bottom: [0, 1], left: [-1, 0], right: [1, 0] } as const;
  const port = (box: LinkedBox, side: LinkedSide, gap: number): LinkedPoint => ({
    x: box.x + (side === 'left' ? -gap : side === 'right' ? box.w + gap : box.w / 2),
    y: box.y + (side === 'top' ? -gap : side === 'bottom' ? box.h + gap : box.h / 2),
  });
  const pad = LINKED_CLEAR;
  const ways: LinkedWay[] = [];
  for (const a of sides)
    for (const b of sides) {
      const start = port(from, a, 7);
      const end = port(to, b, 7);
      const distance = Math.hypot(end.x - start.x, end.y - start.y);
      for (const bend of [0.35, 0.6, 0.95]) {
        const pull = Math.max(22, Math.min(260, distance * bend));
        const [ax, ay] = normal[a];
        const [bx, by] = normal[b];
        const c1 = { x: start.x + ax * pull, y: start.y + ay * pull };
        const c2 = { x: end.x + bx * pull, y: end.y + by * pull };
        let near = 0;
        let length = 0;
        let outside = 0;
        let previous = start;
        for (let i = 1; i <= 28; i++) {
          const point = linkedCubic(start, c1, c2, end, i / 28);
          length += Math.hypot(point.x - previous.x, point.y - previous.y);
          previous = point;
          if (point.x < 10 || point.x > width - 10 || point.y < 4) outside++;
          if (
            ink.some(
              (box) =>
                point.x > box.x - pad &&
                point.x < box.x + box.w + pad &&
                point.y > box.y - pad &&
                point.y < box.y + box.h + pad,
            )
          )
            near++;
        }
        ways.push({
          near,
          cost: (near + outside * 4) * 900 + length + (bend - 0.35) * 40,
          paths: [
            { d: `M ${linkedAt(start)} C ${linkedAt(c1)} ${linkedAt(c2)} ${linkedAt(end)}` },
            linkedHead(end, Math.atan2(end.y - c2.y, end.x - c2.x)),
          ],
        });
      }
    }
  return ways.sort((a, b) => a.cost - b.cost);
}

/** Neighbouring symbols of one line as one block, so a line never slips between two terms. */
export function linkedInkBlocks(ink: readonly LinkedBox[]): LinkedBox[] {
  const blocks: LinkedBox[] = [];
  for (const box of [...ink].sort((a, b) => a.y - b.y || a.x - b.x)) {
    let merged: LinkedBox = { x: box.x, y: box.y, w: box.w, h: box.h };
    for (let i = blocks.length - 1; i >= 0; i--) {
      const block = blocks[i]!;
      const shared = Math.min(merged.y + merged.h, block.y + block.h) - Math.max(merged.y, block.y);
      const gap = Math.max(merged.x, block.x) - Math.min(merged.x + merged.w, block.x + block.w);
      if (shared <= Math.min(merged.h, block.h) * 0.3 || gap > 30) continue;
      merged = linkedUnion([merged, block]);
      blocks.splice(i, 1);
      i = blocks.length;
    }
    blocks.push(merged);
  }
  return blocks;
}

/** Straight runs through free lanes, best first, for parts that no single clear curve can join. */
function linkedLanes(
  from: LinkedBox,
  to: LinkedBox,
  ink: readonly LinkedBox[],
  width: number,
): LinkedWay[] {
  const step = 14;
  const blocks = linkedInkBlocks(ink);
  const lanes = [
    ...new Set(
      [...blocks, from, to]
        .flatMap((box) => [box.x - step, box.x + box.w + step])
        .filter((x) => x >= 12 && x <= width - 12)
        .map(linkedRound),
    ),
  ].sort((a, b) => a - b);
  // Leave or reach a box from its side, or through the free row above or below it.
  const ends = (box: LinkedBox): LinkedPoint[][] => {
    const cx = box.x + box.w / 2;
    const cy = box.y + box.h / 2;
    const bottom = box.y + box.h;
    return [
      [{ x: box.x + box.w + 7, y: cy }],
      [{ x: box.x - 7, y: cy }],
      [
        { x: cx, y: box.y - 7 },
        { x: cx, y: box.y - 7 - step },
      ],
      [
        { x: cx, y: bottom + 7 },
        { x: cx, y: bottom + 7 + step },
      ],
    ];
  };
  const solid = [
    ...blocks.map((box) => ({ ...box, pad: LINKED_CLEAR })),
    { ...from, pad: 3 },
    { ...to, pad: 3 },
  ];
  const covered = (a: LinkedPoint, b: LinkedPoint) => {
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    const w = Math.abs(a.x - b.x);
    const h = Math.abs(a.y - b.y);
    return solid.reduce((sum, box) => {
      const over = Math.min(x + w, box.x + box.w + box.pad) - Math.max(x, box.x - box.pad);
      const down = Math.min(y + h, box.y + box.h + box.pad) - Math.max(y, box.y - box.pad);
      return over >= 0 && down >= 0 ? sum + Math.max(over, down, 1) : sum;
    }, 0);
  };
  const ways: { points: LinkedPoint[]; near: number; cost: number }[] = [];
  for (const start of ends(from))
    for (const end of ends(to))
      for (const lane of lanes) {
        const points = [
          ...start,
          { x: lane, y: start.at(-1)!.y },
          { x: lane, y: end.at(-1)!.y },
          ...[...end].reverse(),
        ].filter(
          (point, i, all) =>
            !i || Math.hypot(point.x - all[i - 1]!.x, point.y - all[i - 1]!.y) > 0.5,
        );
        if (points.length < 2) continue;
        let length = 0;
        let near = 0;
        for (let i = 1; i < points.length; i++) {
          const a = points[i - 1]!;
          const b = points[i]!;
          length += Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
          near += covered(a, b);
        }
        ways.push({ points, near, cost: near * 40 + length + points.length * 24 });
      }
  return ways
    .sort((a, b) => a.cost - b.cost)
    .slice(0, 48)
    .map(({ points, near, cost }) => {
      const tip = points.at(-1)!;
      const before = points.at(-2)!;
      return {
        near,
        cost,
        paths: [
          { d: linkedRounded(points) },
          linkedHead(tip, Math.atan2(tip.y - before.y, tip.x - before.x)),
        ],
      };
    });
}

function linkedRounded(points: readonly LinkedPoint[]): string {
  const toward = (a: LinkedPoint, b: LinkedPoint) => {
    const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const part = Math.min(16, length / 2) / length;
    return { x: a.x + (b.x - a.x) * part, y: a.y + (b.y - a.y) * part };
  };
  return points
    .map((point, i) => {
      const before = points[i - 1];
      const after = points[i + 1];
      if (!before) return `M ${linkedAt(point)}`;
      if (!after) return `L ${linkedAt(point)}`;
      return `L ${linkedAt(toward(point, before))} Q ${linkedAt(point)} ${linkedAt(toward(point, after))}`;
    })
    .join(' ');
}

/**
 * One arrow from a measured part to another, around other ink: a free curve, else free lanes,
 * else the nearest line that still touches nothing.
 */
export function linkedRoute(
  from: LinkedBox,
  to: LinkedBox,
  ink: readonly LinkedBox[],
  width: number,
): LinkedMark {
  const solid = [...ink, from, to];
  const clear = ({ paths }: LinkedWay) => linkedClear(paths, solid, width);
  const curves = linkedCurves(from, to, ink, width);
  const free = (way: LinkedWay) => !way.near && clear(way);
  const curve = curves.find(free);
  if (curve) return { paths: curve.paths, clear: true };
  const lanes = linkedLanes(from, to, ink, width);
  const found = lanes.find(free) ?? curves.find(clear) ?? lanes.find(clear);
  if (found) return { paths: found.paths, clear: true };
  const [best] = curves;
  const [lane] = lanes;
  return { paths: (lane && lane.near < best!.near * 8 ? lane : best!).paths, clear: false };
}

/** The straight arrow stays unless other ink is in its way. */
export function linkedArrow(
  straight: LinkedPath[] | null,
  from: LinkedBox,
  to: LinkedBox,
  ink: readonly LinkedBox[],
  width: number,
): LinkedMark {
  // The hand of the teacher bends a straight line a little.
  return straight && linkedClear(straight, [...ink, from, to], width, LINKED_STROKE + 1.5)
    ? { paths: straight, clear: true }
    : linkedRoute(from, to, ink, width);
}
