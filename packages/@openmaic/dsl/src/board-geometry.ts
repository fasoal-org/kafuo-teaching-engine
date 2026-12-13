/**
 * The lecture board's shared geometry: the shapes of its drawings, the predicates that say
 * when one drawing materially covers another, the verdict on such a pair, the step run of a
 * speech, and the readers of the stored group ids and of a phase's format.
 *
 * The board guard (which lays a board out), the Whiteboard Checker (which reads a stored
 * board) and the player all call these functions, so all three accept and refuse the same
 * pairs. Each detector keeps its own pair iteration, its own walk of the timeline and its
 * own data source; nothing here iterates a board.
 *
 * There is no number bound of any kind. A derived value is tested with `Number.isFinite`
 * where it is formed, and the caller decides what a non-finite result means.
 *
 * Pure and dependency-free.
 */
import {
  boardConnectorLabelBox,
  boardConnectorLabelCandidates,
  placeBoardConnectorLabel,
  type BoardBox,
  type BoardConnectorLabelObstruction,
  type BoardConnectorLabelPlacement,
  type BoardSegment,
} from './board-connector.js';
import { BOARD_MIN_OVERLAP_AREA_PX, boardContentBox, boardOverlapArea } from './board-metrics.js';

/** The sheet a board starts as. A board grows downward from it and never shrinks. */
export const BOARD_BASE = { width: 1000, height: 562.5 } as const;
/** The clear band kept below the lowest drawing when the board's height is derived. */
export const BOARD_BOTTOM_MARGIN = 20.5;

/**
 * A stored drawing id, as the board guard mints it. The digits are the ASCII ones, written
 * out so that the generated schema states the same set to a validator of any language.
 */
export const BOARD_ELEMENT_ID = /^wb_[0-9]+$/;
/** A stored group id, as the board guard mints it. The two patterns never match each other. */
export const BOARD_GROUP_ID = /^wbg_[0-9]+$/;

/** The drawing types that may carry `groupId`. */
export const BOARD_GROUP_DRAWING_TYPES: readonly string[] = [
  'wb_draw_text',
  'wb_draw_shape',
  'wb_draw_latex',
  'wb_draw_table',
  'wb_draw_line',
];
const GROUP_DRAWING_TYPES: ReadonlySet<string> = new Set(BOARD_GROUP_DRAWING_TYPES);

/** What a step of the lecture is built from: drawings, transforms and references. */
const STEP_RUN_TYPES: ReadonlySet<string> = new Set([
  ...BOARD_GROUP_DRAWING_TYPES,
  'wb_transform',
  'wb_refer',
]);

/** Two shapes share material space from this much on: a width, a height, a length. */
const MATERIAL_SPAN = 8;
/** A text's ink stands this far inside its box, where the box is large enough. */
const INK_INSET = 8;

/** One stored board action, read field by field. */
export type BoardOperation = Readonly<Record<string, unknown>>;

/** A line's centre line and its stroke width. */
export interface BoardStroke extends BoardSegment {
  width: number;
}

/** A point marker: its centre and its radius. */
export interface BoardDisc {
  cx: number;
  cy: number;
  r: number;
}

/** The shape of one drawing, as the material predicates read it. */
export type BoardGeometry =
  | { shape: 'box'; box: BoardBox }
  | { shape: 'stroke'; stroke: BoardStroke }
  | { shape: 'disc'; disc: BoardDisc };

export type BoardDrawingKind =
  | 'text'
  | 'latex'
  | 'table'
  | 'label'
  | 'line'
  | 'connector'
  | 'marker'
  | 'other';

/** One drawing on the board at one moment, as a detector or the state hands it over. */
export interface BoardMember {
  id: string;
  kind: BoardDrawingKind;
  /** `null`: a kind the board has no shape for (a chart, a code block, another shape). */
  geometry: BoardGeometry | null;
  groupId: string | null;
  /** A connector's two ends. */
  from?: string;
  to?: string;
  /** A label's connector. */
  connector?: string;
}

export type BoardFormat = 'expandable' | 'legacy' | 'mixed';

const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/** Whether a stored line is an element-bound connector (the player's own test). */
export function isBoardConnector(operation: BoardOperation): boolean {
  return (
    operation.type === 'wb_draw_line' &&
    (operation.from !== undefined || operation.to !== undefined)
  );
}

/** The kind of one stored drawing. */
export function boardDrawingKindOf(operation: BoardOperation): BoardDrawingKind {
  switch (operation.type) {
    case 'wb_draw_text':
      return 'text';
    case 'wb_draw_latex':
      return 'latex';
    case 'wb_draw_table':
      return 'table';
    case 'wb_draw_line':
      return isBoardConnector(operation) ? 'connector' : 'line';
    case 'wb_draw_shape':
      return discOf(operation) ? 'marker' : 'other';
    default:
      return 'other';
  }
}

function strokeOf(operation: BoardOperation): BoardStroke | null {
  const { startX, startY, endX, endY, width } = operation;
  if (!finite(startX) || !finite(startY) || !finite(endX) || !finite(endY)) return null;
  // The player draws a line without a width 2 units wide.
  return { startX, startY, endX, endY, width: finite(width) ? width : 2 };
}

function discOf(operation: BoardOperation): BoardDisc | null {
  const { x, y, width, height } = operation;
  if (operation.shape !== 'circle') return null;
  if (!finite(x) || !finite(y) || !finite(width) || !finite(height)) return null;
  // A point marker is as wide as it is high; any other shape is not a disc.
  if (width !== height || !(width > 0)) return null;
  return { cx: x + width / 2, cy: y + height / 2, r: width / 2 };
}

/**
 * The shape of one drawing.
 *
 * - A text, a formula or a table: its content box, by the shared size estimate.
 * - A line or a connector: a stroke, its segment with its stroke width.
 * - A circular point marker: a disc, its centre with the radius `size / 2`.
 * - `part: 'label'`: the box of a labelled connector's label at its legacy place (an
 *   expandable-format board places it with {@link readableConnectorLabelBox}).
 *
 * `null` for anything else, and for a drawing whose place is not a finite number: the `x`
 * or `y` of a text, a formula or a table (the size estimate alone would put it at 0), or
 * any number of a line or a marker.
 */
export function geometryOf(
  operation: BoardOperation,
  part: 'drawing' | 'label' = 'drawing',
): BoardGeometry | null {
  if (part === 'label') {
    const stroke = isBoardConnector(operation) ? strokeOf(operation) : null;
    const label = operation.label;
    if (!stroke || typeof label !== 'string' || label.trim() === '') return null;
    return { shape: 'box', box: boardConnectorLabelBox(stroke) };
  }
  const content = boardContentBox(operation);
  if (content) {
    if (!finite(operation.x) || !finite(operation.y)) return null;
    const { x, y, width, height } = content;
    return { shape: 'box', box: { x, y, width, height } };
  }
  if (operation.type === 'wb_draw_line') {
    const stroke = strokeOf(operation);
    return stroke ? { shape: 'stroke', stroke } : null;
  }
  if (operation.type === 'wb_draw_shape') {
    const disc = discOf(operation);
    return disc ? { shape: 'disc', disc } : null;
  }
  return null;
}

/**
 * The ink region of a content box: the box inset on each side by
 * `min(8, width / 4, height / 4)`. Each inset is at most a quarter of its dimension, so the
 * region keeps at least half of the width and half of the height.
 */
export function inkRegionOf(box: BoardBox): BoardBox {
  const inset = Math.max(0, Math.min(INK_INSET, box.width / 4, box.height / 4));
  return {
    x: box.x + inset,
    y: box.y + inset,
    width: box.width - 2 * inset,
    height: box.height - 2 * inset,
  };
}

/**
 * Two content boxes (the boxes, not their ink regions): shared width ≥ 8 and shared height
 * ≥ 8 and shared area ≥ 100, all inclusive.
 */
export function boxBoxMaterial(a: BoardBox, b: BoardBox): boolean {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return (
    width >= MATERIAL_SPAN && height >= MATERIAL_SPAN && width * height >= BOARD_MIN_OVERLAP_AREA_PX
  );
}

const halfWidthOf = (stroke: BoardStroke): number =>
  Number.isFinite(stroke.width) && stroke.width > 0 ? stroke.width / 2 : 0;

/** `sqrt(r² − d²)`: how far a disc of radius `r` reaches at the distance `d` from its centre. */
const reachAt = (r: number, d: number): number => (d === 0 ? r : Math.sqrt(r * r - d * d));

/** The part `[0, 1]` of a segment inside an axis-aligned rectangle, as two parameters. */
function clipToRect(
  stroke: BoardSegment,
  left: number,
  top: number,
  right: number,
  bottom: number,
): [number, number] | null {
  let low = 0;
  let high = 1;
  const axes: [number, number, number, number][] = [
    [stroke.startX, stroke.endX - stroke.startX, left, right],
    [stroke.startY, stroke.endY - stroke.startY, top, bottom],
  ];
  for (const [from, delta, min, max] of axes) {
    if (delta === 0) {
      if (from < min || from > max) return null;
      continue;
    }
    const a = (min - from) / delta;
    const b = (max - from) / delta;
    low = Math.max(low, Math.min(a, b));
    high = Math.min(high, Math.max(a, b));
    if (low > high) return null;
  }
  return [low, high];
}

/** The part `[0, 1]` of a segment inside a disc, as two parameters. */
function clipToDisc(
  stroke: BoardSegment,
  cx: number,
  cy: number,
  r: number,
): [number, number] | null {
  const dx = stroke.endX - stroke.startX;
  const dy = stroke.endY - stroke.startY;
  const fx = stroke.startX - cx;
  const fy = stroke.startY - cy;
  const a = dx * dx + dy * dy;
  const b = 2 * (fx * dx + fy * dy);
  const c = fx * fx + fy * fy - r * r;
  const root = b * b - 4 * a * c;
  if (!(a > 0) || !(root >= 0)) return null;
  const low = Math.max(0, (-b - Math.sqrt(root)) / (2 * a));
  const high = Math.min(1, (-b + Math.sqrt(root)) / (2 * a));
  return low > high ? null : [low, high];
}

/**
 * The length of a stroke's centre line that lies inside `region` widened by half the
 * stroke's width: every point within that Euclidean distance of the region, so the widened
 * region has rounded corners. 0 for a stroke of no length, and for a number that is not
 * finite.
 */
export function strokeLengthInRegion(stroke: BoardStroke, region: BoardBox): number {
  const r = halfWidthOf(stroke);
  const left = region.x;
  const top = region.y;
  const right = region.x + region.width;
  const bottom = region.y + region.height;
  if (!(right >= left) || !(bottom >= top)) return 0;
  const ends = [stroke.startX, stroke.startY, stroke.endX, stroke.endY];
  if (![...ends, left, top, right, bottom].every(Number.isFinite)) return 0;
  const dx = stroke.endX - stroke.startX;
  const dy = stroke.endY - stroke.startY;

  // A stroke along an axis is measured in board units directly, so a length that equals a
  // threshold is exact.
  if (dx === 0 || dy === 0) {
    const along = dx === 0 ? 'y' : 'x';
    const fixed = along === 'y' ? stroke.startX : stroke.startY;
    const [nearMin, nearMax] = along === 'y' ? [left, right] : [top, bottom];
    const [farMin, farMax] = along === 'y' ? [top, bottom] : [left, right];
    const away = fixed < nearMin ? nearMin - fixed : fixed > nearMax ? fixed - nearMax : 0;
    if (!(away <= r)) return 0;
    const reach = reachAt(r, away);
    const from = along === 'y' ? stroke.startY : stroke.startX;
    const to = along === 'y' ? stroke.endY : stroke.endX;
    const length =
      Math.min(Math.max(from, to), farMax + reach) - Math.max(Math.min(from, to), farMin - reach);
    return length > 0 ? length : 0;
  }

  const total = Math.hypot(dx, dy);
  if (!Number.isFinite(total) || total === 0) return 0;
  // The widened region is convex, so the parts inside its pieces join into one stretch.
  const pieces = [
    clipToRect(stroke, left - r, top, right + r, bottom),
    clipToRect(stroke, left, top - r, right, bottom + r),
    clipToDisc(stroke, left, top, r),
    clipToDisc(stroke, right, top, r),
    clipToDisc(stroke, left, bottom, r),
    clipToDisc(stroke, right, bottom, r),
  ];
  let low = Infinity;
  let high = -Infinity;
  for (const piece of pieces) {
    if (!piece) continue;
    low = Math.min(low, piece[0]);
    high = Math.max(high, piece[1]);
  }
  const length = (high - low) * total;
  return length > 0 ? length : 0;
}

/**
 * A stroke against a region, with no inset: the length of its centre line inside the
 * region widened by half its width is at least `min(8, shorter side of the widened
 * region)`. A region with no width or no height holds no ink and is never covered.
 */
export function strokeRegionMaterial(stroke: BoardStroke, region: BoardBox): boolean {
  if (!(region.width > 0) || !(region.height > 0)) return false;
  const widened = 2 * halfWidthOf(stroke);
  const threshold = Math.min(MATERIAL_SPAN, region.width + widened, region.height + widened);
  return strokeLengthInRegion(stroke, region) >= threshold;
}

/** A stroke against a content box: {@link strokeRegionMaterial} on the box's ink region. */
export function strokeBoxMaterial(stroke: BoardStroke, box: BoardBox): boolean {
  return strokeRegionMaterial(stroke, inkRegionOf(box));
}

/**
 * A disc against a region, with no inset: the distance from its centre to the region is
 * less than its radius (strict; 0 when the centre is inside), and the part of the disc that
 * is inside the region spans at least `min(8, region width)` on x and `min(8, region
 * height)` on y.
 */
export function discRegionMaterial(disc: BoardDisc, region: BoardBox): boolean {
  if (!(region.width > 0) || !(region.height > 0) || !(disc.r > 0)) return false;
  const left = region.x;
  const top = region.y;
  const right = region.x + region.width;
  const bottom = region.y + region.height;
  const awayX = disc.cx < left ? left - disc.cx : disc.cx > right ? disc.cx - right : 0;
  const awayY = disc.cy < top ? top - disc.cy : disc.cy > bottom ? disc.cy - bottom : 0;
  if (!(Math.hypot(awayX, awayY) < disc.r)) return false;
  const reachX = reachAt(disc.r, awayY);
  const reachY = reachAt(disc.r, awayX);
  const spanX = Math.min(right, disc.cx + reachX) - Math.max(left, disc.cx - reachX);
  const spanY = Math.min(bottom, disc.cy + reachY) - Math.max(top, disc.cy - reachY);
  return (
    spanX >= Math.min(MATERIAL_SPAN, region.width) &&
    spanY >= Math.min(MATERIAL_SPAN, region.height)
  );
}

/** A disc against a content box: {@link discRegionMaterial} on the box's ink region. */
export function discBoxMaterial(disc: BoardDisc, box: BoardBox): boolean {
  return discRegionMaterial(disc, inkRegionOf(box));
}

/** The bounding box of a shape, stroke width and radius included. */
function inkBoundsOf(geometry: BoardGeometry): BoardBox {
  if (geometry.shape === 'box') return geometry.box;
  if (geometry.shape === 'disc') {
    const { cx, cy, r } = geometry.disc;
    return { x: cx - r, y: cy - r, width: 2 * r, height: 2 * r };
  }
  const { stroke } = geometry;
  const half = halfWidthOf(stroke);
  const left = Math.min(stroke.startX, stroke.endX) - half;
  const top = Math.min(stroke.startY, stroke.endY) - half;
  return {
    x: left,
    y: top,
    width: Math.max(stroke.startX, stroke.endX) + half - left,
    height: Math.max(stroke.startY, stroke.endY) + half - top,
  };
}

/** The rigid members of a group: its free lines and its markers. Connectors are not rigid. */
export function rigidMembersOf(group: readonly BoardMember[]): BoardMember[] {
  return group.filter(
    (member) =>
      (member.kind === 'line' && member.geometry?.shape === 'stroke') ||
      (member.kind === 'marker' && member.geometry?.shape === 'disc'),
  );
}

/**
 * The rigid hull of a group at one moment: the bounding box of the lines and markers in
 * `group` (the members on the board at that moment, at the place they have then), stroke
 * width and radius included. Connectors and connector labels are not part of it. `null`
 * for a group with no rigid member, and for one whose bounds are not finite.
 */
export function rigidHullOf(group: readonly BoardMember[]): BoardBox | null {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const member of rigidMembersOf(group)) {
    const bounds = inkBoundsOf(member.geometry!);
    left = Math.min(left, bounds.x);
    top = Math.min(top, bounds.y);
    right = Math.max(right, bounds.x + bounds.width);
    bottom = Math.max(bottom, bounds.y + bounds.height);
  }
  if (![left, top, right, bottom].every(Number.isFinite)) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Two rigid hulls overlap by the rule of two boxes. */
export function hullsOverlap(a: BoardBox, b: BoardBox): boolean {
  return boxBoxMaterial(a, b);
}

/** The criterion between the diagrams of two groups. */
export type BoardGroupVerdict =
  /** Each group has two or more rigid members: two diagrams. Unintended when material. */
  | { test: 'hull-hull'; material: boolean }
  /**
   * One group has exactly one rigid member (`member`) and the other two or more: one line
   * or one point on a diagram. Reported when material, and never a reason to move.
   */
  | { test: 'member-hull'; material: boolean; member: string }
  /** No test applies between the rigid members of these two groups. */
  | { test: 'none'; material: false };

/**
 * The diagrams of two different groups at one moment. Lines and markers have no pair rule
 * of their own, so two diagrams are compared by their rigid hulls; one lone line or marker
 * is compared with the other group's hull as the region, with no inset. The rule reads the
 * number of rigid members only, so it gives the same answer on a second pass. It is never
 * applied inside one group. A hull that cannot be formed (a number that is not finite) is
 * no diagram to compare: no test applies.
 */
export function groupPairVerdict(
  a: readonly BoardMember[],
  b: readonly BoardMember[],
): BoardGroupVerdict {
  const rigidA = rigidMembersOf(a);
  const rigidB = rigidMembersOf(b);
  if (rigidA.length >= 2 && rigidB.length >= 2) {
    const hullA = rigidHullOf(a);
    const hullB = rigidHullOf(b);
    if (!hullA || !hullB) return { test: 'none', material: false };
    return { test: 'hull-hull', material: hullsOverlap(hullA, hullB) };
  }
  const [lone, diagram] =
    rigidA.length === 1 && rigidB.length >= 2
      ? [rigidA[0]!, b]
      : rigidB.length === 1 && rigidA.length >= 2
        ? [rigidB[0]!, a]
        : [null, null];
  if (!lone || !diagram) return { test: 'none', material: false };
  const hull = rigidHullOf(diagram);
  if (!hull) return { test: 'none', material: false };
  const geometry = lone.geometry!;
  const material =
    geometry.shape === 'stroke'
      ? strokeRegionMaterial(geometry.stroke, hull)
      : geometry.shape === 'disc' && discRegionMaterial(geometry.disc, hull);
  return { test: 'member-hull', material, member: lone.id };
}

export interface BoardPairVerdict {
  /** The predicate the two shapes are compared with; `none`: never material by themselves. */
  predicate: 'box-box' | 'stroke-box' | 'disc-box' | 'none';
  material: boolean;
  /** A material pair the board must not show. Never true for a pair that is not material. */
  unintended: boolean;
}

const isOwnLabel = (connector: BoardMember, label: BoardMember): boolean =>
  connector.kind === 'connector' && label.kind === 'label' && label.connector === connector.id;

type PredicateResult = [BoardPairVerdict['predicate'], boolean];
const NEVER_MATERIAL: PredicateResult = ['none', false];

/** One shape against a content box, by the predicate of its kind. */
function againstBox(geometry: BoardGeometry, box: BoardBox): PredicateResult {
  if (geometry.shape === 'box') return ['box-box', boxBoxMaterial(geometry.box, box)];
  if (geometry.shape === 'stroke') return ['stroke-box', strokeBoxMaterial(geometry.stroke, box)];
  return ['disc-box', discBoxMaterial(geometry.disc, box)];
}

/**
 * The verdict on two drawings that are on the board at the same moment. It is
 * pair-specific: it never comes from the kind of the drawings alone and never from
 * `groupId`.
 *
 * - A box with a box, a stroke with a box and a disc with a box are compared with their
 *   predicate, and a material pair is unintended, in one group or in two. That holds for a
 *   line or a marker over a label of its own group, for a connector over any text, formula
 *   or table, and for a connector whose line enters the ink of one of its own end boxes:
 *   meeting that box at its edge is not material, and ink beyond the edge is never exempt.
 * - A connector's line over its own label is unintended when material on an
 *   expandable-format board. A legacy-format board keeps the label where it has always
 *   been drawn, on the line or not, and reports nothing for it.
 * - A stroke with a stroke, a disc with a stroke and a disc with a disc are never material
 *   by themselves: lines that cross, a point on a plotted line, markers that touch.
 *
 * The same `groupId` makes exactly two things irrelevant inside the group, the pairs of the
 * last row and the overlap of hulls ({@link groupPairVerdict}); it grants nothing else, and
 * this function does not read it.
 */
export function pairVerdict(
  a: BoardMember,
  b: BoardMember,
  format: BoardFormat = 'expandable',
): BoardPairVerdict {
  const first = a.geometry;
  const second = b.geometry;
  if (!first || !second) return { predicate: 'none', material: false, unintended: false };
  const [predicate, material] =
    first.shape === 'box'
      ? againstBox(second, first.box)
      : second.shape === 'box'
        ? againstBox(first, second.box)
        : NEVER_MATERIAL;
  const keptAsDrawn = format === 'legacy' && (isOwnLabel(a, b) || isOwnLabel(b, a));
  return { predicate, material, unintended: material && !keptAsDrawn };
}

/** The entries of one step: `actions[start]` … `actions[end - 1]`, before the speech at `end`. */
export interface LectureStepRun {
  start: number;
  end: number;
}

/** Whether an action can be an entry of a step: a drawing, a transform or a reference. */
export function isLectureStepEntry(action: BoardOperation | undefined): boolean {
  return action !== undefined && STEP_RUN_TYPES.has(action.type as string);
}

/**
 * The step of the speech at `speechIndex`: the unbroken run of drawings, transforms and
 * references right before it, in stored order. A `wb_refer` does not break the run. A
 * `wb_delete` is not part of a run: it is dispatched on its own. With no run, and for an
 * index that holds no speech, `start` equals `speechIndex`.
 */
export function lectureStepRun(
  actions: readonly BoardOperation[],
  speechIndex: number,
): LectureStepRun {
  let start = speechIndex;
  if (actions[speechIndex]?.type === 'speech') {
    while (start > 0 && isLectureStepEntry(actions[start - 1])) start -= 1;
  }
  return { start, end: speechIndex };
}

/** The drawings of one stored group, as positions in the operation list. */
export interface BoardGroup {
  /** `null`: a drawing without a valid group id, which is a group of one. */
  groupId: string | null;
  members: number[];
}

/**
 * The groups of the drawings stored before `uptoIndex`, in the order of their first
 * drawing. It reads the stored `groupId` of each drawing and detects nothing: detection
 * runs once, in the board guard. A drawing without a valid id is a group of one. A delete
 * does not change the answer: which drawings are on the board is the state's question.
 */
export function boardGroupsOf(
  operations: readonly BoardOperation[],
  uptoIndex: number = operations.length,
): BoardGroup[] {
  const groups: BoardGroup[] = [];
  const byId = new Map<string, BoardGroup>();
  const end = Math.min(uptoIndex, operations.length);
  for (let index = 0; index < end; index += 1) {
    const operation = operations[index]!;
    if (!GROUP_DRAWING_TYPES.has(operation.type as string)) continue;
    const groupId = boardGroupIdOf(operation);
    const known = groupId === null ? undefined : byId.get(groupId);
    if (known) {
      known.members.push(index);
      continue;
    }
    const group: BoardGroup = { groupId, members: [index] };
    groups.push(group);
    if (groupId !== null) byId.set(groupId, group);
  }
  return groups;
}

/** The valid stored group id of one drawing, or `null`. */
export function boardGroupIdOf(operation: BoardOperation): string | null {
  const groupId = operation.groupId;
  return GROUP_DRAWING_TYPES.has(operation.type as string) &&
    typeof groupId === 'string' &&
    BOARD_GROUP_ID.test(groupId)
    ? groupId
    : null;
}

/**
 * The format of a board phase, read from its stored board actions.
 *
 * - `legacy`: no board action carries a `groupId`, and none is a `wb_refer`. Every board
 *   stored before the group field existed is in this format.
 * - `expandable`: at least one drawing that may carry the field exists, every one of them
 *   carries a valid group id, and no other board action carries one.
 * - `mixed`: anything else (a missing, malformed or misplaced group id, or a reference in
 *   a phase with no grouped drawing).
 *
 * A group id is present when its key holds anything other than `undefined`.
 */
export function boardFormatOf(phase: readonly BoardOperation[]): BoardFormat {
  let drawings = 0;
  let grouped = 0;
  let marked = false;
  let misplaced = false;
  for (const operation of phase) {
    const type = operation.type;
    if (typeof type !== 'string' || !type.startsWith('wb_')) continue;
    const present = operation.groupId !== undefined;
    if (present || type === 'wb_refer') marked = true;
    if (GROUP_DRAWING_TYPES.has(type)) {
      drawings += 1;
      if (boardGroupIdOf(operation) !== null) grouped += 1;
    } else if (present) {
      misplaced = true;
    }
  }
  if (!marked) return 'legacy';
  return drawings > 0 && grouped === drawings && !misplaced ? 'expandable' : 'mixed';
}

/** What a connector's label is placed against on an expandable-format board. */
export interface BoardConnectorLabelContext {
  /** The connector's own line, after every placement that moves its ends. */
  stroke: BoardStroke;
  /** The ends of the line that carry an arrowhead. */
  arrows?: { start?: boolean; end?: boolean };
  /**
   * The drawings on the board when the label appears: the connector's end boxes, the other
   * content, lines and markers, and the labels placed before it.
   */
  live: readonly BoardGeometry[];
}

/** An arrowhead as the renderer draws it: a mark three stroke widths across, 6 at least. */
function arrowheadOf(stroke: BoardStroke, end: 'start' | 'end'): BoardDisc {
  const size = Math.max(2, 2 * halfWidthOf(stroke));
  return {
    cx: end === 'start' ? stroke.startX : stroke.endX,
    cy: end === 'start' ? stroke.startY : stroke.endY,
    r: size * 1.5,
  };
}

const squareOf = (disc: BoardDisc): BoardBox => ({
  x: disc.cx - disc.r,
  y: disc.cy - disc.r,
  width: 2 * disc.r,
  height: 2 * disc.r,
});

/**
 * What stands in one candidate place of a connector's label.
 *
 * Not clear when the label's ink meets the connector's own stroke or one of its arrowheads
 * at all, or when the label is in a material pair with a live drawing by the shared
 * predicates. `covered` is the ink area taken there: a box by its shared area, a stroke by
 * its length inside times its width, a disc by its bounding square.
 */
export function connectorLabelObstruction(
  candidate: BoardBox,
  context: BoardConnectorLabelContext,
): BoardConnectorLabelObstruction {
  const ink = inkRegionOf(candidate);
  let clear = true;
  let covered = 0;

  const own = strokeLengthInRegion(context.stroke, ink);
  if (own > 0) {
    clear = false;
    covered += own * 2 * halfWidthOf(context.stroke);
  }
  for (const end of ['start', 'end'] as const) {
    if (!context.arrows?.[end]) continue;
    const arrowhead = arrowheadOf(context.stroke, end);
    const awayX = Math.max(ink.x - arrowhead.cx, arrowhead.cx - (ink.x + ink.width), 0);
    const awayY = Math.max(ink.y - arrowhead.cy, arrowhead.cy - (ink.y + ink.height), 0);
    if (Math.hypot(awayX, awayY) < arrowhead.r) clear = false;
    covered += boardOverlapArea(ink, squareOf(arrowhead));
  }
  for (const geometry of context.live) {
    if (geometry.shape === 'box') {
      if (boxBoxMaterial(candidate, geometry.box)) clear = false;
      covered += boardOverlapArea(ink, geometry.box);
    } else if (geometry.shape === 'stroke') {
      if (strokeBoxMaterial(geometry.stroke, candidate)) clear = false;
      covered += strokeLengthInRegion(geometry.stroke, ink) * 2 * halfWidthOf(geometry.stroke);
    } else {
      if (discBoxMaterial(geometry.disc, candidate)) clear = false;
      covered += boardOverlapArea(ink, squareOf(geometry.disc));
    }
  }
  return { clear, covered };
}

/**
 * Expandable format: where a connector's label stands. The guard, the checker and the
 * player call this one function with the same inputs: the first clear candidate of the
 * fixed order (`boardConnectorLabelCandidates`), and with none the least covered one, which
 * the caller reports. `null` for a stroke with a number that is not finite.
 */
export function readableConnectorLabelBox(
  context: BoardConnectorLabelContext,
): BoardConnectorLabelPlacement | null {
  return placeBoardConnectorLabel(
    boardConnectorLabelCandidates(context.stroke, context.stroke.width),
    (candidate) => connectorLabelObstruction(candidate, context),
  );
}
