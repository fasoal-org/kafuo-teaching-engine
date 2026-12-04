/**
 * DG4-WP1 V3 graph consistency, DG4-WP2 V10 diagram order and DG4-WP5 V11 comparison
 * (GTP; DG4 TE-J prep §1.2.2, §2.2, §3.5). Pixel frame 1000 × 562.5, y down.
 *
 * V3 runs only where a phase (or a compare region) has circle point markers; without them
 * there is nothing to verify. Steps:
 * 1. Axes: the longest horizontal line (|Δy| ≤ 2) and the longest vertical one (|Δx| ≤ 2),
 *    each at least {@link MIN_AXIS_PX} long; they must cross. None →
 *    `WB_GRAPH_FRAME_UNKNOWN` (unverifiable).
 * 2. Labelled points: a `wb_draw_text` whose whole content is `(a ، b)` / `(a, b)` (Arabic-
 *    Indic digits read through `normalizeArithmetic`) binds to the nearest circle centre
 *    within 40 px of the label's top-left corner.
 * 3. Scale: `sx = (px − Ox)/a`, `sy = (Oy − py)/b`; none on an axis → frame unknown; two
 *    values on one axis more than 5% apart → `WB_GRAPH_SCALE_INCONSISTENT`.
 * 4. Joined line: the longest non-axis line with no arrow; every bound centre within 6 px
 *    of it, else `WB_GRAPH_LINE_MISSES_POINT`.
 * 5. Equation: a board `y = f(x)` latex; every bound point satisfies it within half the
 *    last written digit of `b`, else `WB_GRAPH_POINT_OFF_EQUATION` (evaluator, condition 6).
 * 6. Slope arrows (only with a consistent scale and a linear f): a non-axis horizontal and
 *    vertical arrow sharing an endpoint within 4 px; `(rise/sy)/(run/sx)` must equal
 *    `|f(1) − f(0)|` within 5% (run log R-207), else `WB_GRAPH_SLOPE_ARROWS`. Lengths
 *    only, because the guard may shift an arrow 10 px off an axis.
 *
 * V10: with crossing axes, a point marker or the joined line drawn before both axes, or a
 * label drawn before its point → `WB_DIAGRAM_ORDER` (unverifiable: teaching order).
 * V11: one compare region without the other → `WB_COMPARE_UNPAIRED`; two inferred frames
 * whose scales differ by more than 5% → `WB_COMPARE_SCALE_MISMATCH` (both unverifiable).
 */
import { evaluate, parseMath, type MathNode } from '@/lib/math-evaluator';
import { normalizeArithmetic } from '@/lib/server/teaching-package/agent-review-arithmetic';

import {
  finding,
  isLatex,
  isLine,
  isShape,
  isText,
  plainText,
  type BoardFinding,
  type BoardItem,
  type BoardPhase,
  type LineDrawing,
  type Region,
} from './types';

export const SCALE_TOLERANCE = 0.05;
export const LINE_DISTANCE_PX = 6;
export const LABEL_BIND_PX = 40;
export const ARROW_JOIN_PX = 4;
export const SLOPE_TOLERANCE = 0.05;
/**
 * An axis is at least this long (run log R-208): without it, the rise and run arrows of a
 * graph drawn with no axes (U-GRAPH-01) cross each other and read as a tiny frame.
 */
export const MIN_AXIS_PX = 150;

export interface GraphFrame {
  region: Region | null;
  origin: [number, number];
  sx: number;
  sy: number;
}

type LineItem = BoardItem & { action: LineDrawing };

const lineOf = (item: BoardItem): LineItem | null => (isLine(item) ? item : null);
const isHorizontal = (line: LineDrawing): boolean => Math.abs(line.endY - line.startY) <= 2;
const isVertical = (line: LineDrawing): boolean => Math.abs(line.endX - line.startX) <= 2;
const lengthOf = (line: LineDrawing): number =>
  Math.hypot(line.endX - line.startX, line.endY - line.startY);
const hasArrow = (line: LineDrawing): boolean =>
  Array.isArray(line.points) && (line.points as readonly string[]).includes('arrow');

function longest(lines: readonly LineItem[]): LineItem | null {
  return lines.reduce<LineItem | null>(
    (best, line) => (best === null || lengthOf(line.action) > lengthOf(best.action) ? line : best),
    null,
  );
}

interface Axes {
  x: LineItem;
  y: LineItem;
  origin: [number, number];
}

function axesOf(items: readonly BoardItem[]): Axes | null {
  const lines = items
    .map(lineOf)
    .filter((line): line is LineItem => line !== null && lengthOf(line.action) >= MIN_AXIS_PX);
  const x = longest(lines.filter((line) => isHorizontal(line.action)));
  const y = longest(lines.filter((line) => isVertical(line.action)));
  if (!x || !y) return null;
  const ox = (y.action.startX + y.action.endX) / 2;
  const oy = (x.action.startY + x.action.endY) / 2;
  const crosses =
    ox >= Math.min(x.action.startX, x.action.endX) - 2 &&
    ox <= Math.max(x.action.startX, x.action.endX) + 2 &&
    oy >= Math.min(y.action.startY, y.action.endY) - 2 &&
    oy <= Math.max(y.action.startY, y.action.endY) + 2;
  return crosses ? { x, y, origin: [ox, oy] } : null;
}

interface Point {
  circle: BoardItem;
  label: BoardItem;
  center: [number, number];
  a: number;
  b: number;
  bText: string;
}

const PAIR = /^\(\s*(-?\d+(?:\.\d+)?)\s*[،,]\s*(-?\d+(?:\.\d+)?)\s*\)$/;

/** A coordinate label's values, or null when the text is not a bare coordinate pair. */
export function coordinateLabel(content: unknown): { a: number; b: number; bText: string } | null {
  const match = PAIR.exec(normalizeArithmetic(plainText(content)));
  return match ? { a: Number(match[1]), b: Number(match[2]), bText: match[2]! } : null;
}

function circleCenter(item: BoardItem): [number, number] | null {
  if (!isShape(item) || item.action.shape !== 'circle') return null;
  const { x, y, width, height } = item.action;
  return [x + width / 2, y + height / 2];
}

function boundPoints(items: readonly BoardItem[]): Point[] {
  const circles = items
    .map((item) => ({ item, center: circleCenter(item) }))
    .filter(
      (entry): entry is { item: BoardItem; center: [number, number] } => entry.center !== null,
    );
  const points: Point[] = [];
  for (const label of items.filter(isText)) {
    const value = coordinateLabel(label.action.content);
    if (!value) continue;
    let best: { item: BoardItem; center: [number, number]; distance: number } | null = null;
    for (const circle of circles) {
      const distance = Math.hypot(
        circle.center[0] - label.action.x,
        circle.center[1] - label.action.y,
      );
      if (distance <= LABEL_BIND_PX && (best === null || distance < best.distance))
        best = { ...circle, distance };
    }
    if (best) points.push({ circle: best.item, label, center: best.center, ...value });
  }
  return points;
}

const inconsistent = (values: readonly number[]): boolean => {
  if (values.length < 2) return false;
  if (values.some((value) => value <= 0)) return true;
  return Math.max(...values) / Math.min(...values) - 1 > SCALE_TOLERANCE;
};
const mean = (values: readonly number[]): number =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

/** `y = f(x)` from a board latex line: the right-hand side, or null. */
function graphEquation(items: readonly BoardItem[]): MathNode | null {
  for (const item of items.filter(isLatex)) {
    const parsed = parseMath(item.action.latex, 'board_tex');
    if (!parsed.ok || parsed.kind !== 'equation' || parsed.ast.t !== 'rel') continue;
    const [left, right] = parsed.ast.members;
    if (left?.t !== 'var' || left.name !== 'y' || !right) continue;
    if (parsed.variables.every((name) => name === 'x' || name === 'y')) return right;
  }
  return null;
}

function f(rhs: MathNode, x: number): number | null {
  const result = evaluate(rhs, { x });
  return result.ok ? result.value : null;
}

function distanceToLine(point: [number, number], line: LineDrawing): number {
  const dx = line.endX - line.startX;
  const dy = line.endY - line.startY;
  const length = Math.hypot(dx, dy);
  if (length === 0) return Math.hypot(point[0] - line.startX, point[1] - line.startY);
  return Math.abs(dx * (point[1] - line.startY) - dy * (point[0] - line.startX)) / length;
}

const endpoints = (line: LineDrawing): [number, number][] => [
  [line.startX, line.startY],
  [line.endX, line.endY],
];
const near = (p: [number, number], q: [number, number], px: number): boolean =>
  Math.hypot(p[0] - q[0], p[1] - q[1]) <= px;

interface GroupAnalysis {
  findings: BoardFinding[];
  frame: GraphFrame | null;
  axes: Axes | null;
  points: Point[];
  joined: LineItem | null;
}

function analyse(items: readonly BoardItem[], region: Region | null): GroupAnalysis | null {
  const circles = items.filter((item) => circleCenter(item) !== null);
  if (circles.length === 0) return null;
  const findings: BoardFinding[] = [];
  const axes = axesOf(items);
  const result: GroupAnalysis = { findings, frame: null, axes, points: [], joined: null };
  if (!axes) {
    findings.push(
      finding(
        'WB_GRAPH_FRAME_UNKNOWN',
        'unverifiable',
        circles.map((item) => item.id),
      ),
    );
    return result;
  }
  const points = boundPoints(items);
  result.points = points;
  const lines = items.map(lineOf).filter((line): line is LineItem => line !== null);
  const nonAxis = lines.filter((line) => line !== axes.x && line !== axes.y);
  result.joined = longest(nonAxis.filter((line) => !hasArrow(line.action)));
  if (points.length === 0) return result;

  const [ox, oy] = axes.origin;
  const sxs = points.filter((p) => p.a !== 0).map((p) => (p.center[0] - ox) / p.a);
  const sys = points.filter((p) => p.b !== 0).map((p) => (oy - p.center[1]) / p.b);
  if (sxs.length === 0 || sys.length === 0) {
    findings.push(
      finding(
        'WB_GRAPH_FRAME_UNKNOWN',
        'unverifiable',
        points.map((p) => p.circle.id),
      ),
    );
    return result;
  }
  const scaleOk = !inconsistent(sxs) && !inconsistent(sys);
  if (!scaleOk)
    findings.push(
      finding(
        'WB_GRAPH_SCALE_INCONSISTENT',
        'fail',
        points.map((p) => p.circle.id),
      ),
    );
  else result.frame = { region, origin: [ox, oy], sx: mean(sxs), sy: mean(sys) };

  if (result.joined) {
    const joined = result.joined;
    const missed = points.filter((p) => distanceToLine(p.center, joined.action) > LINE_DISTANCE_PX);
    if (missed.length > 0)
      findings.push(
        finding('WB_GRAPH_LINE_MISSES_POINT', 'fail', [
          joined.id,
          ...missed.map((p) => p.circle.id),
        ]),
      );
  }

  const rhs = graphEquation(items);
  if (rhs) {
    const off = points.filter((p) => {
      const value = f(rhs, p.a);
      const decimals = p.bText.includes('.') ? p.bText.split('.')[1]!.length : 0;
      return value === null || Math.abs(value - p.b) > 0.5 * 10 ** -decimals * (1 + 1e-9);
    });
    if (off.length > 0)
      findings.push(
        finding(
          'WB_GRAPH_POINT_OFF_EQUATION',
          'fail',
          off.map((p) => p.circle.id),
        ),
      );

    const f0 = f(rhs, 0);
    const f1 = f(rhs, 1);
    const f2 = f(rhs, 2);
    const linear =
      f0 !== null &&
      f1 !== null &&
      f2 !== null &&
      Math.abs(f2 - f1 - (f1 - f0)) <= 1e-9 * Math.max(1, Math.abs(f1));
    if (scaleOk && linear && result.frame) {
      const frame = result.frame;
      const runs = nonAxis.filter((line) => hasArrow(line.action) && isHorizontal(line.action));
      const rises = nonAxis.filter((line) => hasArrow(line.action) && isVertical(line.action));
      const slope = Math.abs(f1! - f0!);
      for (const run of runs) {
        const rise = rises.find((candidate) =>
          endpoints(run.action).some((p) =>
            endpoints(candidate.action).some((q) => near(p, q, ARROW_JOIN_PX)),
          ),
        );
        if (!rise) continue;
        const ratio = lengthOf(rise.action) / frame.sy / (lengthOf(run.action) / frame.sx);
        if (Math.abs(ratio - slope) > SLOPE_TOLERANCE * Math.max(1, slope))
          findings.push(finding('WB_GRAPH_SLOPE_ARROWS', 'fail', [run.id, rise.id]));
        break;
      }
    }
  }
  return result;
}

const COMPARE: readonly Region[] = ['compare_right', 'compare_left'];

/** The graph groups of a phase: everything outside the compare regions, then each compare region. */
function groupsOf(phase: BoardPhase): { region: Region | null; items: BoardItem[] }[] {
  const outside = phase.items.filter((item) => !COMPARE.includes(item.region as Region));
  const groups: { region: Region | null; items: BoardItem[] }[] = [];
  if (outside.length > 0) groups.push({ region: null, items: outside });
  for (const region of COMPARE) {
    const items = phase.items.filter((item) => item.region === region);
    if (items.length > 0) groups.push({ region, items });
  }
  return groups;
}

export interface GraphValidation {
  findings: BoardFinding[];
  frames: GraphFrame[];
}

/** V3 + V10 + V11 over one phase. */
export function graphFindings(phase: BoardPhase): GraphValidation {
  const findings: BoardFinding[] = [];
  const frames: GraphFrame[] = [];
  const order: string[] = [];
  const analyses = new Map<Region | null, GroupAnalysis>();
  for (const group of groupsOf(phase)) {
    const analysis = analyse(group.items, group.region);
    if (analysis) {
      analyses.set(group.region, analysis);
      findings.push(...analysis.findings);
      if (analysis.frame) frames.push(analysis.frame);
    }
    // V10 diagram order (needs crossing axes; point markers optional).
    const axes = analysis?.axes ?? axesOf(group.items);
    if (axes) {
      const axesDrawn = Math.max(axes.x.index, axes.y.index);
      for (const item of group.items)
        if (circleCenter(item) !== null && item.index < axesDrawn) order.push(item.id);
      const joined =
        analysis?.joined ??
        longest(
          group.items
            .map(lineOf)
            .filter((line): line is LineItem => line !== null && line !== axes.x && line !== axes.y)
            .filter((line) => !hasArrow(line.action)),
        );
      if (joined && joined.index < axesDrawn) order.push(joined.id);
      for (const point of analysis?.points ?? [])
        if (point.label.index < point.circle.index) order.push(point.label.id);
    }
  }
  if (order.length > 0)
    findings.push(finding('WB_DIAGRAM_ORDER', 'unverifiable', [...new Set(order)]));

  // V11 comparison.
  const present = COMPARE.filter((region) => phase.items.some((item) => item.region === region));
  if (present.length === 1) {
    findings.push(
      finding(
        'WB_COMPARE_UNPAIRED',
        'unverifiable',
        phase.items.filter((item) => item.region === present[0]).map((item) => item.id),
      ),
    );
  } else if (present.length === 2) {
    const right = analyses.get('compare_right')?.frame;
    const left = analyses.get('compare_left')?.frame;
    if (right && left) {
      const differ = (a: number, b: number) =>
        Math.max(a, b) / Math.min(a, b) - 1 > SCALE_TOLERANCE;
      if (differ(right.sx, left.sx) || differ(right.sy, left.sy))
        findings.push(
          finding(
            'WB_COMPARE_SCALE_MISMATCH',
            'unverifiable',
            phase.items
              .filter((item) => COMPARE.includes(item.region as Region))
              .map((item) => item.id),
          ),
        );
    }
  }
  return { findings, frames };
}
