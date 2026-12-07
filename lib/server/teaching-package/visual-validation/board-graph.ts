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
 * whose scales differ by more than 5% → `WB_COMPARE_SCALE_MISMATCH` (both unverifiable;
 * the enforce screen blocks them on g5.v16, GTP Fix Plan V1.1 E5 WB09). GTP V1.1 E-review
 * M2: with `compareBasis` (the g5.v16 screen) a scale difference keeps that code only when
 * the same-basis check confirms both axes (same quantity and unit in both frames); else it
 * is `WB_COMPARE_SCALE_UNCONFIRMED` (unverifiable, not blocking).
 *
 * GTP Fix Plan V1.1 E5:
 * - WB02 (V10): the joined line drawn before every one of its bound points is out of order
 *   (axes → points → geometry), unverifiable like the rest of V10. GTP V1.1 E-review: the
 *   intercepts (a point with a zero coordinate) do not count: the curve first, then its
 *   intercepts, is a legitimate teaching order.
 * - WB09 same basis: an axis label is a non-coordinate text or latex line within
 *   {@link AXIS_LABEL_PX} of an axis's far end (x: right end, y: top end). With both compare
 *   frames labelled on the same axis, two different bracketed units →
 *   `WB_COMPARE_BASIS_MISMATCH` (fail: the scales cannot be compared); two different
 *   quantity names (a function name of the same variable, `f(x)` / `g(x)`, reads the same)
 *   → `WB_COMPARE_LABEL_MISMATCH` (unverifiable, flagged for review).
 * - FR-E3-02 science (PHYSICS, CHEMISTRY, BIOLOGY): where axes and a graph (point markers
 *   or a joined line) exist, an axis without a label → `WB_GRAPH_AXIS_LABEL_MISSING`, a
 *   label without a bracketed unit → `WB_GRAPH_AXIS_UNIT_MISSING` (both unverifiable: an
 *   incomplete graph, not a known-incorrect one). Units against the source vocabulary stay
 *   with `unitFindings` (board-notation.ts).
 */
import { evaluate, parseMath, type MathNode } from '@/lib/math-evaluator';
import { normalizeArithmetic } from '@/lib/server/teaching-package/agent-review-arithmetic';

import { applyTransformState } from './board-math';
import { normalizeUnit } from './board-notation';
import {
  finding,
  isLatex,
  isLine,
  isShape,
  isText,
  isTransform,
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
/** GTP V1.1 E5: an axis label's box lies within this distance of the axis's far end. */
export const AXIS_LABEL_PX = 40;
/** GTP V1.1 E5 FR-E3-02: the subjects whose graphs need labelled axes with units. */
export const SCIENCE_SUBJECTS: readonly string[] = ['PHYSICS', 'CHEMISTRY', 'BIOLOGY'];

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

const UNIT = /[([]\s*([^()[\]]+?)\s*[)\]]\s*$/;
/** `f(x)`: a function of one variable, written without a space (not a unit). */
const FUNCTION_OF = /^[a-zA-Z]\([a-zA-Z]\)$/;

/** GTP V1.1 E5: the bracketed unit at the end of an axis label (`t (s)` → `s`), or null. */
export function axisUnitOf(label: string): string | null {
  const trimmed = label.trim();
  if (FUNCTION_OF.test(trimmed)) return null;
  const match = UNIT.exec(trimmed);
  return match ? match[1]!.replace(/\s+/g, '') : null;
}

/** The visible text of a text or latex board line. */
function labelTextOf(item: BoardItem): string {
  if (isText(item)) return plainText(item.action.content);
  if (isLatex(item))
    return item.action.latex
      .replace(/\\(?:mathrm|text|textrm)\s*\{([^{}]*)\}/g, '$1')
      .replace(/\\[,;:! ]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  return '';
}

function distanceToBox(point: [number, number], item: BoardItem): number {
  const box = item.action as { x?: unknown; y?: unknown; width?: unknown; height?: unknown };
  const x = Number(box.x);
  const y = Number(box.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return Number.POSITIVE_INFINITY;
  const width = Number.isFinite(Number(box.width)) ? Math.max(0, Number(box.width)) : 0;
  const height = Number.isFinite(Number(box.height)) ? Math.max(0, Number(box.height)) : 0;
  const dx = Math.max(x - point[0], 0, point[0] - (x + width));
  const dy = Math.max(y - point[1], 0, point[1] - (y + height));
  return Math.hypot(dx, dy);
}

interface AxisLabels {
  x: BoardItem | null;
  y: BoardItem | null;
}

/** A tick value: a bare number (Arabic-Indic digits, a sign, a decimal or a fraction). */
const TICK = /^[-−+]?\d+(?:[.,٫]\d+)?(?:\/\d+)?$/;
/** The most words an axis label has outside its unit; a longer line is a title. */
const AXIS_LABEL_MAX_WORDS = 3;

/**
 * GTP V1.1 E-review: whether a line can be an axis label — not a tick number, and not a
 * title (more than {@link AXIS_LABEL_MAX_WORDS} words outside the bracketed unit).
 */
function isAxisLabelText(text: string): boolean {
  if (TICK.test(normalizeArithmetic(text).replace(/\s+/g, ''))) return false;
  const words = text.replace(UNIT, ' ').trim().split(/\s+/).filter(Boolean);
  return words.length <= AXIS_LABEL_MAX_WORDS;
}

/**
 * The labels of a frame's axes: the nearest non-coordinate line to each far end (GTP V1.1
 * E-review: never a tick number or a title).
 */
function axisLabelsOf(items: readonly BoardItem[], axes: Axes): AxisLabels {
  const xEnd: [number, number] = [
    Math.max(axes.x.action.startX, axes.x.action.endX),
    (axes.x.action.startY + axes.x.action.endY) / 2,
  ];
  const yEnd: [number, number] = [
    (axes.y.action.startX + axes.y.action.endX) / 2,
    Math.min(axes.y.action.startY, axes.y.action.endY),
  ];
  const candidates = items
    .filter((item) => isText(item) || isLatex(item))
    .map((item) => ({ item, text: labelTextOf(item) }))
    .filter(
      ({ item, text }) =>
        text !== '' && !(isText(item) && coordinateLabel(text)) && isAxisLabelText(text),
    )
    .map(({ item }) => ({ item, dx: distanceToBox(xEnd, item), dy: distanceToBox(yEnd, item) }));
  const nearest = (axis: 'dx' | 'dy', other: 'dx' | 'dy'): BoardItem | null => {
    let best: { item: BoardItem; distance: number } | null = null;
    for (const entry of candidates) {
      // A line nearer the other axis's end labels that axis, not this one.
      if (entry[axis] > AXIS_LABEL_PX || entry[other] < entry[axis]) continue;
      if (best === null || entry[axis] < best.distance)
        best = { item: entry.item, distance: entry[axis] };
    }
    return best?.item ?? null;
  };
  return { x: nearest('dx', 'dy'), y: nearest('dy', 'dx') };
}

/** A label's quantity name; a function of one variable reads as that variable's image. */
function quantityOf(label: string): string {
  const trimmed = label.trim();
  if (FUNCTION_OF.test(trimmed)) return `f${trimmed.slice(1)}`;
  return trimmed.replace(UNIT, '').replace(/\s+/g, '');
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
  if (values.some((value) => !Number.isFinite(value) || value <= 0)) return true;
  if (values.length < 2) return false;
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

/** GTP V1.1 E5 FR-E3-02: a science graph's axes carry a label with a unit. */
function scienceAxisFindings(axes: Axes, labels: AxisLabels): BoardFinding[] {
  const unlabelled = [labels.x ? null : axes.x.id, labels.y ? null : axes.y.id].filter(
    (id): id is string => id !== null,
  );
  const unitless = [labels.x, labels.y]
    .filter((label): label is BoardItem => label !== null)
    .filter((label) => axisUnitOf(labelTextOf(label)) === null)
    .map((label) => label.id);
  return [
    ...(unlabelled.length > 0
      ? [finding('WB_GRAPH_AXIS_LABEL_MISSING', 'unverifiable', unlabelled)]
      : []),
    ...(unitless.length > 0
      ? [finding('WB_GRAPH_AXIS_UNIT_MISSING', 'unverifiable', unitless)]
      : []),
  ];
}

/** How one axis of the two compare frames reads (GTP V1.1 E-review M2). */
type AxisBasis = 'same' | 'unlabelled' | 'name-differs' | 'unit-differs' | 'unit-unverified';

function axisBasis(a: BoardItem | null, b: BoardItem | null): AxisBasis {
  if (!a || !b) return 'unlabelled';
  const textA = labelTextOf(a);
  const textB = labelTextOf(b);
  if (quantityOf(textA) !== quantityOf(textB)) return 'name-differs';
  const unitA = axisUnitOf(textA);
  const unitB = axisUnitOf(textB);
  if (unitA === null && unitB === null) return 'same';
  if (unitA === null || unitB === null) return 'unit-unverified';
  const canonicalA = normalizeUnit(unitA);
  const canonicalB = normalizeUnit(unitB);
  if (canonicalA !== null && canonicalB !== null)
    return canonicalA === canonicalB ? 'same' : 'unit-differs';
  return unitA === unitB ? 'same' : 'unit-unverified';
}

/**
 * GTP V1.1 E5 WB09: the two compare frames measure the same quantities in the same units.
 * GTP V1.1 E-review M2: units are compared after normalisation (`normalizeUnit`: Arabic and
 * Latin symbols, TeX and text forms); only the same quantity in two known, different units
 * fails (`t (s)` beside `t (min)`). Different quantity names (`x–t` beside `v–t`, `f` beside
 * `f′`) are flagged for review only, whatever their units; a unit outside the vocabulary or
 * on one side only is unverifiable. `confirmed`: both axes are labelled in both frames with
 * the same quantity and unit — only then is a scale difference a known-incorrect comparison.
 */
function basisFindings(
  right: AxisLabels,
  left: AxisLabels,
): { findings: BoardFinding[]; confirmed: boolean } {
  const units: string[] = [];
  const unverified: string[] = [];
  const names: string[] = [];
  let confirmed = true;
  for (const axis of ['x', 'y'] as const) {
    const a = right[axis];
    const b = left[axis];
    const basis = axisBasis(a, b);
    if (basis !== 'same') confirmed = false;
    if (!a || !b) continue;
    if (basis === 'unit-differs') units.push(a.id, b.id);
    else if (basis === 'unit-unverified') unverified.push(a.id, b.id);
    else if (basis === 'name-differs') names.push(a.id, b.id);
  }
  return {
    confirmed,
    findings: [
      ...(units.length > 0 ? [finding('WB_COMPARE_BASIS_MISMATCH', 'fail', units)] : []),
      ...(unverified.length > 0
        ? [finding('WB_COMPARE_BASIS_MISMATCH', 'unverifiable', unverified)]
        : []),
      ...(names.length > 0 ? [finding('WB_COMPARE_LABEL_MISMATCH', 'unverifiable', names)] : []),
    ],
  };
}

/**
 * GTP V1.1 P6 (GT-10a): compose cumulative `wb_transform` and `wb_delete` operations over
 * a graph item prefix up to `upToCount` (in phase item-index space) so every visible
 * teaching point — before and after transforms — is validated in its exact composed
 * rendered geometry.
 */
function composePrefix(items: readonly BoardItem[], upToPhaseIndex: number): BoardItem[] {
  const live = new Map<string, BoardItem>();
  const order: string[] = [];
  for (const item of items) {
    if (item.index >= upToPhaseIndex) break;
    if (item.action.type === 'wb_delete') {
      const targetId = (item.action as { elementId?: unknown }).elementId;
      if (typeof targetId === 'string' && live.delete(targetId))
        order.splice(order.indexOf(targetId), 1);
      continue;
    }
    if (isTransform(item)) {
      // One composition rule with `transformFindings` (board-math.ts).
      const target = live.get(item.action.elementId);
      if (target) live.set(target.id, applyTransformState(target, item.action));
      continue;
    }
    if (!live.has(item.id)) order.push(item.id);
    live.set(item.id, item);
  }
  return order.flatMap((id) => {
    const entry = live.get(id);
    return entry ? [entry] : [];
  });
}

const isMutation = (item: BoardItem): boolean =>
  isTransform(item) || item.action.type === 'wb_delete';

/** The joined line of a frame, as `analyse` picks it: the longest non-axis line, no arrow. */
function joinedOf(items: readonly BoardItem[], axes: Axes): LineItem | null {
  return longest(
    items
      .map(lineOf)
      .filter((line): line is LineItem => line !== null && line !== axes.x && line !== axes.y)
      .filter((line) => !hasArrow(line.action)),
  );
}

/**
 * GTP V1.1 P6 blocker 2: the points BEFORE the finished phase at which the learner sees a
 * graph as taught, in phase item-index space (a prefix of that many items):
 * - every teaching beat (`phase.teachingPoints`: the drawings before a speech, a pause, an
 *   activity or a discussion have landed when it ends);
 * - the state just before each run of transforms or deletes: the change itself is shown,
 *   so what it changes was on screen as drawn, with or without a beat in between.
 * The finished phase is checked as before, on its composed state.
 */
function taughtBoundaries(
  items: readonly BoardItem[],
  phaseItemCount: number,
  teachingPoints: readonly number[] | undefined,
): number[] {
  const boundaries = new Set<number>(teachingPoints ?? []);
  items.forEach((item, position) => {
    const previous = items[position - 1];
    if (isMutation(item) && previous && !isMutation(previous)) boundaries.add(item.index);
  });
  return [...boundaries]
    .filter((point) => point > 0 && point < phaseItemCount)
    .sort((a, b) => a - b);
}

/**
 * GTP V1.1 P6 blocker 2: the known-incorrect (`fail`) findings of a graph at its taught
 * intermediate points; a later correction never clears them. An in-progress drawing is
 * left to finish:
 * - only `fail` counts here: "incomplete" (`unverifiable`) is judged on the finished phase;
 * - a point is judged only in the finished graph's own frame (the same two axes), so a
 *   line that is the longest only until the real axis is drawn decides nothing;
 * - a line that misses a point counts only for the finished graph's joined line, so a
 *   helper segment drawn before the curve is not read as the curve.
 */
function taughtFailures(
  items: readonly BoardItem[],
  region: Region | null,
  phaseItemCount: number,
  teachingPoints: readonly number[] | undefined,
): BoardFinding[] {
  const boundaries = taughtBoundaries(items, phaseItemCount, teachingPoints);
  if (boundaries.length === 0) return [];
  const drawn = items.filter((item) => !isMutation(item));
  const settledAxes = axesOf(drawn);
  if (!settledAxes) return [];
  const settledJoined = joinedOf(drawn, settledAxes);
  const failures: BoardFinding[] = [];
  for (const boundary of boundaries) {
    const taught = analyse(composePrefix(items, boundary), region);
    if (
      !taught?.axes ||
      taught.axes.x.id !== settledAxes.x.id ||
      taught.axes.y.id !== settledAxes.y.id
    )
      continue;
    for (const found of taught.findings) {
      if (found.verdict !== 'fail') continue;
      if (found.code === 'WB_GRAPH_LINE_MISSES_POINT' && taught.joined?.id !== settledJoined?.id)
        continue;
      failures.push(found);
    }
  }
  return failures;
}

/** V3 + V10 + V11 over one phase (+ the GTP V1.1 E5 checks, see the header). */
export function graphFindings(
  phase: BoardPhase,
  ctx?: { subjectCode?: string | null; compareBasis?: boolean },
): GraphValidation {
  const findings: BoardFinding[] = [];
  const frames: GraphFrame[] = [];
  const order: string[] = [];
  const analyses = new Map<Region | null, GroupAnalysis>();
  const labelsByRegion = new Map<Region | null, AxisLabels>();
  const science = SCIENCE_SUBJECTS.includes(ctx?.subjectCode ?? '');
  const phaseItemCount = phase.items.length;
  for (const group of groupsOf(phase)) {
    const finalItems = group.items.some(isMutation)
      ? composePrefix(group.items, phaseItemCount)
      : group.items;
    const analysis = analyse(finalItems, group.region);
    const groupFindings = [...(analysis?.findings ?? [])];
    // A failure taught at an earlier point joins the finished graph's finding of the same
    // code (one finding per code and graph, as before), or stands on its own.
    for (const taught of taughtFailures(
      group.items,
      group.region,
      phaseItemCount,
      phase.teachingPoints,
    )) {
      const same = groupFindings.find(
        (item) => item.code === taught.code && item.verdict === 'fail',
      );
      if (same) same.drawingIds = [...new Set([...same.drawingIds, ...taught.drawingIds])];
      else groupFindings.push(taught);
    }
    findings.push(...groupFindings);
    if (analysis) {
      analyses.set(group.region, analysis);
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
      // GTP V1.1 E5 WB02: geometry after its points (the joined line before every point).
      // GTP V1.1 E-review: an intercept (a point on an axis) may be marked after the curve
      // (curve first, then its intercepts); only the points that define the line count.
      const pointIndexes = (analysis?.points ?? [])
        .filter((point) => point.a !== 0 && point.b !== 0)
        .map((point) => point.circle.index);
      if (joined && pointIndexes.length > 0 && joined.index < Math.min(...pointIndexes))
        order.push(joined.id);
      const labels = axisLabelsOf(group.items, axes);
      labelsByRegion.set(group.region, labels);
      if (science && (analysis !== null || joined !== null))
        findings.push(...scienceAxisFindings(axes, labels));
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
    const rightLabels = labelsByRegion.get('compare_right');
    const leftLabels = labelsByRegion.get('compare_left');
    const basis =
      rightLabels && leftLabels
        ? basisFindings(rightLabels, leftLabels)
        : { findings: [], confirmed: false };
    if (right && left) {
      const differ = (a: number, b: number) =>
        Math.max(a, b) / Math.min(a, b) - 1 > SCALE_TOLERANCE;
      if (differ(right.sx, left.sx) || differ(right.sy, left.sy))
        findings.push(
          finding(
            // GTP V1.1 E-review M2: on the g5.v16 screen (`compareBasis`) only a comparison
            // on a confirmed same basis keeps the blocking code; any other is for review.
            ctx?.compareBasis && !basis.confirmed
              ? 'WB_COMPARE_SCALE_UNCONFIRMED'
              : 'WB_COMPARE_SCALE_MISMATCH',
            'unverifiable',
            phase.items
              .filter((item) => COMPARE.includes(item.region as Region))
              .map((item) => item.id),
          ),
        );
    }
    findings.push(...basis.findings);
  }
  return { findings, frames };
}
