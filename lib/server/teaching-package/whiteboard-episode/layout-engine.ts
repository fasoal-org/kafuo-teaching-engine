/**
 * Relational board layout. Version 8 places text and equations. Version 9 adds
 * tables, timed cell reveals, approved images and comparison columns.
 *
 * The teacher (the Writer) decides what to write, when it appears, which elements belong
 * together and how much each matters: a written element (write or equation) carries
 * `place: {relation, target}` and `role` instead of coordinates. This engine measures the
 * elements in the board font and in KaTeX, positions and aligns them and resolves
 * collisions, then hands the existing coordinate parser the very same operations with
 * coordinates, sizes, anchors and group ids. Attached content follows its container through
 * ordinary geometric transforms at the parent movement cue; original ids and narration stay.
 *
 * Vocabulary:
 * - next   starts a new group under everything already on the board;
 * - below  follows its target vertically, aligned with it, in its group;
 * - beside places related content in the target's row: Arabic text to the right of
 *          mathematics, guided equation peers continuing left to right in
 *          the order taught, other content continuing to the left;
 * - label  attaches a caption to its target, to the right of mathematics;
 * - inside places content in a rect drawn earlier in the episode.
 * Roles (title, body, step, result, note) choose the size.
 *
 * Arabic reads right to left, mathematics left to right. A group's Arabic column ends at
 * the right margin, its mathematics column sits to its left, a working line that begins
 * with "=" lines up under the "=" of the line it follows, and a caption that does not fit
 * beside its line moves to its own line. The board extends downward as before. The
 * mathematics is never edited: an equation wider than the board is set smaller down to a
 * floor, and past that the reply is rejected. "=" is aligned from the final sizes.
 *
 * The engine follows the live board in paint order: the prior ink, the coordinate
 * drawings, geometric transforms, content replacements (measured again) and erasures. An
 * element is placed against where its target is at that moment, clear of all other ink
 * for as long as both are on the board, and a last pass over the whole episode rejects any
 * overlap that involves placed ink or a grown container instead of accepting it.
 *
 * Under this profile a write or equation without place and role is accepted only as the
 * label of a drawn figure, in the form the approved instructions give it. A replayed
 * checkpoint keeps the form it was accepted in.
 *
 * Every element gets the group id of its group. The later layout passes (row alignment,
 * rewrapping, frame fitting) leave grouped ink where it is, and the existing episode flow
 * moves a whole episode only as one rigid translation, so the relations survive.
 */
import { createHash } from 'node:crypto';
import { SVGPathData } from 'svg-pathdata';
import {
  cutWhiteboardLayout,
  walkWhiteboardContent,
  whiteboardInlineMathRuns,
  whiteboardProgramAt,
  type WhiteboardBoardLayout,
  type WhiteboardBoardWindow,
  type WhiteboardOp,
  type WhiteboardProgram,
} from '@openmaic/dsl';
import { WhiteboardWriterError, type WhiteboardWriterOptions } from '@openmaic/generation';
import { boardMeasurement, layoutBox } from './checker';
import { continueGrid } from './responsive-proof-table';
import { prepareTableReveals } from './progressive-table';
import { prepareFigures } from './figure-engine';
import { rejectLink, storeBoardLinks } from './board-links';
import { compilePenTargets, preparePenTargets } from './pen-targets';
import type { MarkApprovalContext } from './mark-approvals';
import { measureBoardInk } from './measured-layout';
import { boardRoutes, type BlockedMark } from './board-routes';
import type { BoardRooms } from './board-replay';
import { PLACE_RELATIONS, PLACE_ROLES } from './writer-output';
import { arrangeGuidedPages, type GuidedPageRow } from './guided-page-layout';
import { planBoard, type BoardPlan, type ProgressiveTable } from './adaptive-board-layout';
import {
  BOARD_SIZES,
  boardLayoutFrom,
  boardLayoutPrefix,
  boardTones,
  drawnTables,
  leastSize,
  movePlace,
  scaleAuthoredDrawings,
  type BoardPlanReport,
} from './board-view';

type Drawing = Exclude<Extract<WhiteboardOp, { id: string }>, { op: 'mark' }>;
type Write = Extract<Drawing, { op: 'write' }>;
export type Equation = Extract<Drawing, { op: 'equation' }>;
export type TextOp = Extract<Drawing, { op: 'write' | 'equation' | 'table' }>;
type ImageOp = Extract<Drawing, { op: 'image' }>;
export type MeasureOp = TextOp | ImageOp;
export type Box = { x: number; y: number; width: number; height: number };
export type Row = Record<string, unknown>;
type Relation = (typeof PLACE_RELATIONS)[number] | 'column';
type Role = (typeof PLACE_ROLES)[number];

const BOARD_WIDTH = 1600;
const MARGIN = 56;
/** A narrow board keeps more of its width for the work itself. */
const NARROW_MARGIN = 28;
export const LAYOUT = {
  left: MARGIN,
  right: BOARD_WIDTH - MARGIN,
  /** Font size per visual role. */
  size: { title: 56, body: 40, step: 40, result: 44, note: 32 } satisfies Record<Role, number>,
  /** The smallest size an equation is set at to fit the board width. */
  minEquationSize: 28,
  tableSize: 32,
  minTableSize: 28,
  imageMaxWidth: 900,
  imageMaxHeight: 540,
  columnGap: 56,
  rowGap: 18,
  titleGap: 28,
  groupGap: 56,
  /** The existing flow leaves this gap between episodes. */
  episodeGap: 100,
  sideGap: 40,
  frameX: 32,
  frameY: 24,
  clearance: 16,
  /**
   * A figure label keeps the coordinate form: the approved label sizes (28–34, never below
   * 24), and how far outside its figure's box it may sit.
   */
  label: { min: 24, max: 34, reach: 48 },
} as const;

/** Fixed rejection reasons. No model text ever enters a corrective prompt. */
export const PLACEMENT_REASONS = {
  operation: 'Only write and equation take place and role',
  blockOperation: 'A table or image uses place without role or coordinates',
  guidedMarker: 'guidedBoard is assigned by the server, never by the Writer',
  blockTable: 'Give a table non-empty equal-length rows of strings',
  blockWidth: 'The table cannot fit at a readable size: split it into smaller tables',
  imageSource: 'Use the exact src of an approved source image',
  imageCrop: 'An image crop must be a positive normalized region within the source image',
  column: 'A column needs a live written element, table or image drawn earlier in this episode',
  blockRelation: 'place.relation must be next, below, beside, label, inside or column',
  id: 'A placed element needs a unique id',
  coordinates: 'A placed write or equation takes no x, y, size, anchor or groupId',
  role: 'A placed element needs place and a role of title, body, step, result or note',
  relation: 'place.relation must be next, below, beside, label or inside',
  target: 'place.target must name an element painted earlier and still on the board',
  episode: 'beside, label and inside need a target written earlier in this episode',
  container: 'inside needs a rect drawn earlier in this episode',
  width:
    'An equation is too wide for the board even at the smallest size: continue it on a new line placed below',
  label:
    'A write or equation without place and role is only a figure label, with x, y, anchor and a size from 24 to 34: give every other written element place and role',
  figure:
    'A figure label must sit inside its actual closed figure or near the stroke of a line, rect, ellipse or path drawn earlier in this episode: give every other written element place and role',
  grow: 'A rect grown to hold what is placed inside it would overlap other ink: draw the rect larger, with free space below it',
  fit: 'Content placed inside a rect would leave its inner bounds: draw the rect larger or correct the child movement',
  overlap:
    'A placed element would overlap other ink on the board at this point: erase or move that ink earlier, or start the element with next',
  margin:
    'An element would cross the board bounds after placement, movement or replacement: leave room for the movement or continue on a new line placed below',
} as const;

/**
 * Why the measured planner found no safe place. The words are not at fault and a new reply
 * would cost a call without a reason, so a person reviews the board instead.
 */
export const BOARD_PLAN_REASONS = {
  width: 'The board plan has no readable width left for this line',
  blockWidth: 'The board plan cannot set this table at a readable size',
  label: 'The board plan cannot set the labels of this drawing at a readable size',
  twin: 'The board plan of the phone width holds other work than the main one',
  margin: 'The board plan cannot keep this inside the board',
  overlap: 'The board plan cannot keep this clear of the ink that is already written',
  fit: 'The board plan cannot keep this inside its frame',
  grow: 'The board plan cannot give this frame the height that its content needs',
  cell: 'The board plan cannot set this cell readably in its column',
  route: 'The board plan has no free way for this teacher mark around the other work',
} as const;

export const isBoardPlanFailure = (error: unknown): boolean =>
  error instanceof WhiteboardWriterError &&
  (Object.values(BOARD_PLAN_REASONS) as string[]).includes(error.message);

export interface BoardPlacementContext {
  /** The live board the Writer saw, in paint order. */
  readonly predecessorBoard?: WhiteboardWriterOptions['predecessorBoard'];
  /** Stable per episode: the group ids this episode allocates start from it. */
  readonly episodeId: string;
  /** Exercise section of a merged episode, if any. */
  readonly sectionIndex?: number;
  /** Phase 2 only: tables, approved source images and comparison columns. */
  readonly blockLayout?: boolean;
  readonly semanticFigures?: boolean;
  readonly semanticMarks?: boolean;
  readonly guidedBoard?: boolean;
  /** New written content names its exact earlier sources, and the pen has group marks. */
  readonly boardLinks?: boolean;
  /** The linked board this program is measured on and played by. Absent is the first one. */
  readonly boardRevision?: 2;
  /** Board width in board units. The main placement is 1600. */
  readonly boardWidth?: number;
  /** Arrange independent groups by their measured sizes and stored relationships. */
  readonly adaptive?: boolean;
  readonly repairTables?: boolean;
  /** The height one view of this board comfortably shows. */
  readonly viewHeight?: number;
  readonly onBoardPlan?: (report: BoardPlanReport) => void;
  /** This width has no place for the work from here on, and why. */
  readonly onStop?: (reason: WhiteboardWriterError) => void;
  /** More room above a line, by its id, for a teacher's mark of the same sentence. */
  readonly roomier?: ReadonlyMap<string, number>;
  /** The earlier ink as it stands on another board width, when it has a place there. */
  readonly predecessorBoardAt?: {
    (width: number): WhiteboardWriterOptions['predecessorBoard'] | undefined;
    /** Where the wide work of the earlier ink moves on that width. */
    readonly rooms?: (width: number) => BoardRooms;
  };
  readonly markApprovals?: MarkApprovalContext;
  readonly approvedSourceAssets?: readonly {
    ref: string;
    alt?: string;
    width?: number;
    height?: number;
  }[];
  readonly normalizeText?: (text: string) => string;
  readonly normalizeLatex?: (latex: string) => string;
  /**
   * Only an exact current-prompt checkpoint may need linked moves recompiled
   * from coordinate labels. Historical coordinate programs are already final.
   */
  readonly replay?: boolean | 'current';
}

const record = (value: unknown): value is Row =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const arabic = /[ء-ي]/u;
const fail = (path: string, reason: keyof typeof PLACEMENT_REASONS): never => {
  throw new WhiteboardWriterError(
    'WHITEBOARD_WRITER_INVALID_PROGRAM',
    path,
    PLACEMENT_REASONS[reason],
  );
};

/** A later content of a written element, from a content transform. */
interface Version {
  t: number;
  row: Row;
  math: boolean;
  content: string;
  measure?: TextOp;
  wrapped?: boolean;
  /** The room this content moves inside, when it is wider: left edge and width. */
  clip?: [number, number];
}
type Change =
  | { t: number; kind: 'move'; dx: number; dy: number }
  | { t: number; kind: 'replace'; version: Version }
  | { t: number; kind: 'erase' };
/** Where an element is from one paint index up to (not including) another. */
interface Segment {
  box: Box;
  from: number;
  to: number;
  /** Cumulative displacement from the authored geometry. */
  dx: number;
  dy: number;
}
export interface Element {
  id: string;
  kind: 'prior' | 'drawing' | 'placed';
  /** Paint index; -1 for prior ink. */
  created: number;
  changes: Change[];
  path?: string;
  row?: Row;
  op?: Drawing;
  offset?: { x: number; y: number };
  node?: Node;
  /** Prior ink whose liveness a region erase left unverified: an obstacle, never a target. */
  uncertain?: boolean;
  /** A container rect: its box before it grew. */
  original?: Box;
  segments?: Segment[];
}

export interface Node {
  row: Row;
  path: string;
  id: string;
  kind: 'write' | 'equation' | 'table' | 'image' | 'figure';
  role: Role;
  relation: Relation;
  target?: string;
  targetElement?: Element;
  /** Paint index. */
  t: number;
  /** Normalised content, as the parser will store it. */
  content: string;
  size: number;
  math: boolean;
  measure: MeasureOp;
  versions: Version[];
  element: Element;
  /** Extent over every version of the element, relative to its anchor point. */
  ext: { l: number; r: number; h: number };
  group: Group;
  line: Line;
  /** Planned left edge, before the live board displaces it. */
  x?: number;
  /** Final anchor point and top. */
  ax?: number;
  y?: number;
  /** How far movements have carried it since. */
  shift?: { x: number; y: number };
  clip?: [number, number];
}

interface Group {
  number: number;
  /** Inner bounds of a container, otherwise the board margins. */
  left: number;
  right: number;
  container?: { row: Row; box: Box; element: Element };
  /** The fixed object (prior ink or a coordinate drawing) the group's first line follows. */
  fixedTarget?: Element;
  /** A group that follows a fixed box (a prior object or a coordinate drawing). */
  anchor?: { left: number; right: number; bottom: number };
  lines: Line[];
  mathLeft?: number;
  comparison?: Comparison;
}

interface Comparison {
  groups: Group[];
  sideBySide: boolean;
}

interface Line {
  lead: Node;
  group: Group;
  /** Additional equations in this mathematical row, in authored order. */
  mathPeers: Node[];
  /** Arabic captions to the right of a mathematics lead. */
  right: Node[];
  /** Content continuing to the left of the lead (reading order of an Arabic row). */
  left: Node[];
  /** The mathematics line it follows, for "=" alignment. */
  follows?: Node;
  /** Offset of the lead's anchor from the group's mathematics column. */
  rel: number;
  /** Lines moved down from this one because they did not fit beside it. */
  spill: Line[];
  top?: number;
  height?: number;
}

function parse(raw: string): Row | undefined {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?[\t ]*\r?\n([\s\S]*?)\r?\n```$/.exec(trimmed)?.[1];
  try {
    const value: unknown = JSON.parse(fenced ?? trimmed);
    return record(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Every operation row in paint order, with its path in the reply as written. */
function paintOrder(root: Row) {
  const rows: { row: Row; path: string; ops: unknown[] }[] = [];
  const program = root.program;
  if (!record(program) || !Array.isArray(program.steps)) return rows;
  program.steps.forEach((step, i) => {
    if (!record(step)) return;
    if (Array.isArray(step.sentences))
      step.sentences.forEach((sentence, si) => {
        if (!record(sentence) || !Array.isArray(sentence.parts)) return;
        sentence.parts.forEach((part, pi) => {
          if (!record(part) || !Array.isArray(part.ops)) return;
          part.ops.forEach((op, oi) => {
            if (record(op))
              rows.push({
                row: op,
                ops: part.ops as unknown[],
                path: `/program/steps/${i}/sentences/${si}/parts/${pi}/ops/${oi}`,
              });
          });
        });
      });
    if (Array.isArray(step.ops))
      step.ops.forEach((op, oi) => {
        if (record(op))
          rows.push({ row: op, ops: step.ops as unknown[], path: `/program/steps/${i}/ops/${oi}` });
      });
  });
  return rows;
}

const COORDINATE_FIELDS = ['x', 'y', 'size', 'anchor', 'groupId'];
const FIGURES = new Set(['line', 'rect', 'ellipse', 'path']);
const isPlaced = (row: Row) => 'place' in row || 'role' in row;

/** The top-level "=" of a LaTeX string, outside braces. */
function topLevelEquals(latex: string): number {
  let depth = 0;
  for (let i = 0; i < latex.length; i++) {
    const c = latex[i];
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === '=' && depth === 0) return i;
  }
  return -1;
}

const sha = (value: string) => createHash('sha256').update(value).digest('hex');

function fixedBox(op: Drawing): Box | undefined {
  const box = layoutBox(op);
  return box && [box.x, box.y, box.width, box.height].every(Number.isFinite) ? box : undefined;
}

const shifted = (box: Box, dx: number, dy: number): Box => ({
  ...box,
  x: box.x + dx,
  y: box.y + dy,
});

function overlaps(a: Box, b: Box, gap: number) {
  return (
    a.x < b.x + b.width + gap &&
    b.x < a.x + a.width + gap &&
    a.y < b.y + b.height + gap &&
    b.y < a.y + a.height + gap
  );
}

type Point = { x: number; y: number };
interface Outline {
  points: Point[];
  closed: boolean;
}

const center = (box: Box): Point => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });

function insidePoint(point: Point, polygon: readonly Point[]) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!;
    const b = polygon[j]!;
    if (
      a.y > point.y !== b.y > point.y &&
      point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x
    )
      inside = !inside;
  }
  return inside;
}

function segmentDistance(p: Point, a: Point, b: Point) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

function boxCorners(box: Box): Point[] {
  const { x, y, width, height } = box;
  return [
    { x, y },
    { x: x + width, y },
    { x: x + width, y: y + height },
    { x, y: y + height },
  ];
}

/** Minimum distance from the actual centerline to the measured label box. */
function segmentBoxDistance(a: Point, b: Point, box: Box) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let lo = 0;
  let hi = 1;
  for (const [start, delta, min, max] of [
    [a.x, dx, box.x, box.x + box.width],
    [a.y, dy, box.y, box.y + box.height],
  ] as const) {
    if (!delta) {
      if (start < min || start > max) lo = Infinity;
      continue;
    }
    const enter = (min - start) / delta;
    const exit = (max - start) / delta;
    lo = Math.max(lo, Math.min(enter, exit));
    hi = Math.min(hi, Math.max(enter, exit));
  }
  if (lo <= hi) return 0;
  const endpointDistance = (p: Point) =>
    Math.hypot(
      Math.max(box.x - p.x, 0, p.x - box.x - box.width),
      Math.max(box.y - p.y, 0, p.y - box.y - box.height),
    );
  return Math.min(
    endpointDistance(a),
    endpointDistance(b),
    ...boxCorners(box).map((p) => segmentDistance(p, a, b)),
  );
}

function figureOutlines(op: Drawing): Outline[] {
  if (op.op === 'line')
    return [
      {
        points: [
          { x: op.x1, y: op.y1 },
          { x: op.x2, y: op.y2 },
        ],
        closed: false,
      },
    ];
  if (op.op === 'rect')
    return [{ points: boxCorners({ x: op.x, y: op.y, width: op.w, height: op.h }), closed: true }];
  if (op.op === 'ellipse') {
    const rotation = ((op.rotate ?? 0) * Math.PI) / 180;
    const count = Math.max(32, Math.min(512, Math.ceil((Math.max(op.rx, op.ry) * Math.PI) / 8)));
    const points = Array.from({ length: count }, (_, i) => {
      const angle = (i * Math.PI * 2) / count;
      const x = op.rx * Math.cos(angle);
      const y = op.ry * Math.sin(angle);
      return {
        x: op.cx + x * Math.cos(rotation) - y * Math.sin(rotation),
        y: op.cy + x * Math.sin(rotation) + y * Math.cos(rotation),
      };
    });
    return [{ points, closed: true }];
  }
  if (op.op !== 'path') return [];
  try {
    const commands = new SVGPathData(op.d)
      .toAbs()
      .normalizeHVZ(false)
      .normalizeST()
      .qtToC()
      .aToC().commands;
    const outlines: Outline[] = [];
    let current: Outline | undefined;
    for (const command of commands) {
      if (command.type === SVGPathData.MOVE_TO) {
        current = { points: [{ x: command.x, y: command.y }], closed: false };
        outlines.push(current);
      } else if (current && command.type === SVGPathData.CLOSE_PATH) {
        current.closed = true;
        current = { points: [current.points[0]!], closed: false };
        outlines.push(current);
      } else if (current && command.type === SVGPathData.LINE_TO) {
        current.points.push({ x: command.x, y: command.y });
      } else if (current && command.type === SVGPathData.CURVE_TO) {
        const a = current.points.at(-1)!;
        const count = Math.max(
          8,
          Math.min(
            256,
            Math.ceil(
              (Math.hypot(command.x1 - a.x, command.y1 - a.y) +
                Math.hypot(command.x2 - command.x1, command.y2 - command.y1) +
                Math.hypot(command.x - command.x2, command.y - command.y2)) /
                8,
            ),
          ),
        );
        for (let i = 1; i <= count; i++) {
          const t = i / count;
          const u = 1 - t;
          current.points.push({
            x:
              u ** 3 * a.x +
              3 * u ** 2 * t * command.x1 +
              3 * u * t ** 2 * command.x2 +
              t ** 3 * command.x,
            y:
              u ** 3 * a.y +
              3 * u ** 2 * t * command.y1 +
              3 * u * t ** 2 * command.y2 +
              t ** 3 * command.y,
          });
        }
      }
    }
    return outlines.filter(({ points }) => points.length > 1);
  } catch {
    return [];
  }
}

function figureDistance(figure: Element, state: Segment, label: Box) {
  const box = shifted(label, -state.dx, -state.dy);
  let distance = Infinity;
  for (const { points, closed } of figureOutlines(figure.op!)) {
    if (closed && insidePoint(center(box), points)) return 0;
    const edges = closed ? points.length : points.length - 1;
    for (let i = 0; i < edges; i++)
      distance = Math.min(
        distance,
        segmentBoxDistance(points[i]!, points[(i + 1) % points.length]!, box),
      );
  }
  return distance;
}

function withinBoard(box: Box, left = 0, right = BOARD_WIDTH, board = BOARD_WIDTH) {
  return (
    box.x >= Math.max(0, left - 1) && box.x + box.width <= Math.min(board, right + 1) && box.y >= 0
  );
}

function withinContainer(child: Box, frame: Box) {
  return (
    child.x >= frame.x + LAYOUT.frameX - 1 &&
    child.x + child.width <= frame.x + frame.width - LAYOUT.frameX + 1 &&
    child.y >= frame.y + LAYOUT.frameY - 1 &&
    child.y + child.height <= frame.y + frame.height - LAYOUT.frameY + 1
  );
}

const together = (a: Segment, b: Segment) => a.from < b.to && b.from < a.to;

/** An element's boxes over its life, from its first box and its later changes. */
function timeline(
  first: Box,
  created: number,
  changes: readonly Change[],
  version: (v: Version, dx: number, dy: number) => Box | undefined,
): Segment[] {
  const segments: Segment[] = [];
  let box = first;
  let from = created;
  let dx = 0;
  let dy = 0;
  for (const change of changes) {
    if (change.t > from) segments.push({ box, from, to: change.t, dx, dy });
    if (change.kind === 'erase') return segments;
    if (change.kind === 'move') {
      dx += change.dx;
      dy += change.dy;
      box = shifted(box, change.dx, change.dy);
    } else box = version(change.version, dx, dy) ?? box;
    from = change.t;
  }
  segments.push({ box, from, to: Infinity, dx, dy });
  return segments;
}

/** The sum of an element's geometric moves painted after `after` and before `before`. */
function movesBetween(element: Element | undefined, after: number, before: number) {
  let x = 0;
  let y = 0;
  for (const change of element?.changes ?? [])
    if (change.kind === 'move' && change.t > after && change.t < before) {
      x += change.dx;
      y += change.dy;
    }
  return { x, y };
}

const segmentAt = (element: Element, t: number) =>
  element.segments?.find((s) => s.from <= t && t < s.to) ?? element.segments?.at(-1);

/**
 * Place one reply on one board width. A moving frame can require generated transforms
 * even when all its written elements are coordinate labels.
 */
async function placeBoard(raw: string, context: BoardPlacementContext): Promise<string> {
  const root = parse(raw);
  if (!root) return raw;
  const boardWidth = context.boardWidth ?? BOARD_WIDTH;
  const margin = boardWidth < 1000 ? NARROW_MARGIN : MARGIN;
  const EDGE = { left: margin, right: boardWidth - margin };
  const rows = paintOrder(root);
  if (record(root.program)) {
    if (
      'guidedViewTops' in root.program &&
      !(context.replay === true && root.program.guidedBoard === true && context.guidedBoard)
    )
      fail('/program/guidedViewTops', 'guidedMarker');
    if ('guidedBoard' in root.program) {
      if (context.replay === true && root.program.guidedBoard === true && context.guidedBoard)
        return raw;
      fail('/program/guidedBoard', 'guidedMarker');
    }
    if ('boardLinks' in root.program) rejectLink('/program/boardLinks', 'trusted');
    if (
      ['boardView', 'boardLayouts', 'boardRevision'].some((key) => key in (root.program as object))
    )
      rejectLink('/program/boardView', 'trusted');
    preparePenTargets(
      root.program,
      rows,
      context.semanticMarks === true,
      context.boardLinks === true,
    );
    if (context.guidedBoard) root.program.guidedBoard = true;
    if (context.boardRevision) root.program.boardRevision = context.boardRevision;
  }
  /** An Arabic board of the second revision: its rows, headings and prose read from the right. */
  const arabicBoard =
    context.boardRevision === 2 &&
    /^ar(?:-|$)/i.test(String((root.program as { lang?: unknown })?.lang));
  const readingEdge = context.adaptive === true && arabicBoard;
  const figures = context.semanticFigures
    ? await prepareFigures(rows, context.predecessorBoard)
    : undefined;
  const latex = (value: string) => context.normalizeLatex?.(value) ?? value;
  const normalizeProse = (value: string) => context.normalizeText?.(value) ?? value;
  const text = (value: string) => {
    if (!context.guidedBoard || !value.includes('\\(')) return normalizeProse(value);
    const runs = whiteboardInlineMathRuns(value);
    if (!runs) return normalizeProse(value); // strict authored parser gives the validation error
    return runs
      .map(({ kind, value }) =>
        kind === 'text' ? normalizeProse(value) : '\\(' + latex(value) + '\\)',
      )
      .join('');
  };
  const reveals = context.blockLayout
    ? prepareTableReveals(
        rows,
        context.boardLinks,
        context.adaptive,
        context.adaptive ? await wideTableIds(rows, text) : undefined,
      )
    : undefined;
  // Selectors resolve against the final ink in paint order. Only then are links stored.
  const compileTargets = () => {
    compilePenTargets(paintOrder(root), context);
    if (context.boardLinks && record(root.program)) storeBoardLinks(root.program);
  };
  const anyPlaced = rows.some(({ row }) => isPlaced(row));
  const isBlock = (kind: unknown) =>
    kind === 'table' || kind === 'image' || (context.semanticFigures && kind === 'figure');
  const coordinateText = rows.some(
    ({ row }) =>
      !isPlaced(row) &&
      (row.op === 'write' || row.op === 'equation' || (context.blockLayout && isBlock(row.op))),
  );
  if (!anyPlaced) {
    const moves = rows.some(({ row }) => row.op === 'transform' && row.kind === 'geometric');
    if (context.replay === true || (context.replay === 'current' && !moves && !context.blockLayout))
      return raw;
    if (!coordinateText && !rows.some(({ row }) => row.op === 'transform')) {
      if (!context.semanticMarks) return raw;
      compileTargets();
      return JSON.stringify(root);
    }
  }

  // ---- The live board: the prior ink the Writer saw, then this episode in paint order.
  const elements: Element[] = [];
  const live = new Map<string, Element>();
  for (const object of context.predecessorBoard ?? []) {
    if (!object.drawing) continue;
    let op = structuredClone(object.drawing) as Drawing;
    if (object.replacement && (op.op === 'write' || op.op === 'equation')) {
      op =
        'text' in object.replacement
          ? ({
              op: 'write',
              id: op.id,
              x: op.x,
              y: op.y,
              size: op.size,
              anchor: op.anchor,
              text: object.replacement.text,
            } as Write)
          : ({
              op: 'equation',
              id: op.id,
              x: op.x,
              y: op.y,
              size: op.size,
              anchor: op.anchor,
              latex: object.replacement.latex,
            } as Equation);
    }
    const element: Element = {
      id: object.id,
      kind: 'prior',
      created: -1,
      changes: [],
      op,
      offset: object.offset ?? { x: 0, y: 0 },
      uncertain: object.needsMeasurement === true,
    };
    elements.push(element);
    live.set(object.id, element);
  }

  const nodes: Node[] = [];
  const groups: Group[] = [];
  const containers = new Map<Element, Group>();
  const labels: Element[] = [];
  const usedGroups = new Set<number>();
  for (const object of context.predecessorBoard ?? [])
    if (object.drawing?.groupId) usedGroups.add(Number(object.drawing.groupId.slice(4)));
  for (const { row } of rows)
    if (typeof row.groupId === 'string' && /^wbg_\d+$/.test(row.groupId))
      usedGroups.add(Number(row.groupId.slice(4)));
  // Concurrent sibling episodes cannot see each other's groups: derive the numbers from
  // the episode itself, so siblings and repeated runs never share or shift a group.
  const base =
    (parseInt(sha(context.episodeId).slice(0, 8), 16) % 900000) * 10000 +
    Math.max(0, Math.min(99, context.sectionIndex ?? 0)) * 100;
  let nextGroup = 0;
  const allocateGroupNumber = () => {
    let number: number;
    do number = base + ++nextGroup;
    while (usedGroups.has(number));
    usedGroups.add(number);
    return number;
  };
  const newGroup = (extra: Partial<Group> = {}): Group => {
    const group: Group = {
      number: allocateGroupNumber(),
      left: EDGE.left,
      right: EDGE.right,
      lines: [],
      ...extra,
    };
    groups.push(group);
    return group;
  };
  const newLine = (lead: Node, group: Group): Line => {
    const line: Line = { lead, group, mathPeers: [], right: [], left: [], rel: 0, spill: [] };
    group.lines.push(line);
    return line;
  };
  const lineOrder: Line[] = [];
  const comparisons: Comparison[] = [];

  for (let t = 0; t < rows.length; t++) {
    const { row, path } = rows[t]!;
    const kind = row.op;
    if (kind === 'mark') continue;
    if (kind === 'erase') {
      // Erasing without ids clears the board: nothing earlier stays a valid target.
      const ids = Array.isArray(row.ids)
        ? row.ids.filter((id): id is string => typeof id === 'string')
        : [...live.keys()];
      for (const id of ids) {
        const element = live.get(id);
        if (!element) continue;
        element.changes.push({ t, kind: 'erase' });
        live.delete(id);
      }
      continue;
    }
    if (kind === 'transform') {
      // The parser and the checker own invalid transforms; the engine follows valid ones.
      const element = typeof row.target === 'string' ? live.get(row.target) : undefined;
      if (!element) continue;
      if (row.kind === 'geometric') {
        const dx = typeof row.dx === 'number' && Number.isFinite(row.dx) ? row.dx : 0;
        const dy = typeof row.dy === 'number' && Number.isFinite(row.dy) ? row.dy : 0;
        element.changes.push({ t, kind: 'move', dx, dy });
      } else if (typeof row.latex === 'string' || typeof row.text === 'string') {
        if (context.blockLayout && element.node && isBlock(element.node.kind))
          fail(path, 'blockOperation');
        const math = typeof row.latex === 'string';
        const version: Version = {
          t,
          row,
          math,
          content: math ? latex(row.latex as string) : text(row.text as string),
        };
        element.changes.push({ t, kind: 'replace', version });
        element.node?.versions.push(version);
      }
      continue;
    }
    if (!isPlaced(row)) {
      if (context.blockLayout && isBlock(kind) && context.replay !== true)
        fail(path, 'blockOperation');
      if (typeof row.id === 'string' && typeof kind === 'string') {
        const element: Element = {
          id: row.id,
          kind: 'drawing',
          created: t,
          changes: [],
          path,
          row,
          op: row as unknown as Drawing,
        };
        elements.push(element);
        live.set(row.id, element);
        // Every rect of a planned board is named as a group, so none tells what it will hold.
        if (context.adaptive && kind === 'rect') row.groupId ??= 'wbg_' + allocateGroupNumber();
        // A new written element without place and role is a figure label, in its form.
        if (kind === 'write' || kind === 'equation') {
          const size = row.size;
          if (
            typeof size !== 'number' ||
            !(size >= LAYOUT.label.min && size <= LAYOUT.label.max) ||
            (row.anchor !== 'start' && row.anchor !== 'middle')
          )
            fail(path, 'label');
          labels.push(element);
        }
      }
      continue;
    }
    const block = context.blockLayout && isBlock(kind);
    if (kind !== 'write' && kind !== 'equation' && !block) fail(path, 'operation');
    for (const key of block ? [...COORDINATE_FIELDS, 'w', 'h', 'role'] : COORDINATE_FIELDS)
      if (block ? Object.hasOwn(row, key) : row[key] !== undefined && row[key] !== null)
        fail(path, block ? 'blockOperation' : 'coordinates');
    const place = row.place;
    const role = block ? 'body' : (row.role as Role);
    if (!record(place) || !PLACE_ROLES.includes(role))
      fail(path + '/place', block ? 'blockOperation' : 'role');
    const relation = (place as Row).relation as Relation;
    if (
      relation === 'column'
        ? !context.blockLayout
        : !PLACE_RELATIONS.includes(relation as (typeof PLACE_RELATIONS)[number])
    )
      fail(path + '/place', context.blockLayout ? 'blockRelation' : 'relation');
    const target =
      relation === 'next' || typeof (place as Row).target !== 'string'
        ? undefined
        : ((place as Row).target as string);
    if (relation !== 'next' && !target) fail(path + '/place', 'target');
    if (typeof row.id !== 'string' || !row.id.trim()) fail(path, 'id');
    const id = row.id as string;
    const found = target === undefined ? undefined : live.get(target);
    if (target !== undefined && (!found || found.uncertain || target === id))
      fail(path + '/place', 'target');
    if (relation === 'column' && found?.kind !== 'placed') fail(path + '/place', 'column');
    if (relation !== 'below' && relation !== 'next' && found!.kind === 'prior')
      fail(path + '/place', 'episode');
    if (relation === 'inside' && (found!.kind !== 'drawing' || found!.op!.op !== 'rect'))
      fail(path + '/place', 'container');

    const isMath = kind === 'equation';
    const content = isMath
      ? latex(String(row.latex ?? ''))
      : kind === 'write'
        ? text(String(row.text ?? ''))
        : '';
    const size = kind === 'table' ? LAYOUT.tableSize : LAYOUT.size[role];
    let measure: MeasureOp;
    if (kind === 'table') {
      const cells = row.rows;
      if (
        !Array.isArray(cells) ||
        !cells.length ||
        !Array.isArray(cells[0]) ||
        !cells[0].length ||
        cells.some(
          (line) =>
            !Array.isArray(line) ||
            line.length !== cells[0].length ||
            line.some((cell) => typeof cell !== 'string'),
        )
      )
        fail(path + '/rows', 'blockTable');
      measure = {
        op: 'table',
        id,
        x: 0,
        y: 0,
        size,
        rows: (cells as string[][]).map((line) => line.map(text)),
      };
    } else if (kind === 'figure') {
      // Only the bounding box participates in placement. The native ink is
      // emitted at the later reveal cues after layout has resolved every move.
      const box = figures?.dimensions.get(id);
      if (!box) fail(path, 'blockOperation');
      measure = { op: 'image', id, x: 0, y: 0, w: box!.w, h: box!.h, src: '' };
    } else if (kind === 'image') {
      const source = context.approvedSourceAssets?.find((asset) => asset.ref === row.src);
      if (!source) fail(path + '/src', 'imageSource');
      if (row.crop !== undefined && row.crop !== null) {
        const crop = row.crop;
        if (
          !record(crop) ||
          !['x', 'y', 'w', 'h'].every(
            (key) => typeof crop[key] === 'number' && Number.isFinite(crop[key]),
          ) ||
          (crop.x as number) < 0 ||
          (crop.y as number) < 0 ||
          (crop.w as number) <= 0 ||
          (crop.h as number) <= 0 ||
          (crop.x as number) + (crop.w as number) > 1 ||
          (crop.y as number) + (crop.h as number) > 1
        )
          fail(path + '/crop', 'imageCrop');
      }
      const nativeWidth = source!.width;
      const nativeHeight = source!.height;
      const measured =
        nativeWidth &&
        nativeHeight &&
        Number.isFinite(nativeWidth) &&
        Number.isFinite(nativeHeight) &&
        nativeWidth > 0 &&
        nativeHeight > 0;
      const ratio = measured ? nativeWidth / nativeHeight : 4 / 3;
      const aspect = Number.isFinite(ratio) && ratio > 0 ? ratio : 4 / 3;
      const w = Math.min(
        LAYOUT.imageMaxWidth,
        EDGE.right - EDGE.left,
        LAYOUT.imageMaxHeight * aspect,
        // Avoid enlarging a small bitmap to fill the board. Keep a readable minimum
        // for tiny sources and leave unknown dimensions and crop geometry unchanged.
        context.adaptive && !row.crop && measured
          ? Math.max(nativeWidth * 1.5, 380, aspect * 190)
          : Infinity,
      );
      measure = { op: 'image', id, x: 0, y: 0, w, h: w / aspect, src: source!.ref };
    } else {
      measure = isMath
        ? { op: 'equation', id, x: 0, y: 0, size, anchor: 'start', latex: content }
        : {
            op: 'write',
            id,
            x: 0,
            y: 0,
            size,
            // Prose of a revised board hangs from its reading edge, also inside a wrapped text.
            anchor: readingEdge ? 'start' : 'middle',
            text: content,
          };
    }
    const node = {
      row,
      path,
      id,
      kind,
      role,
      relation,
      target,
      targetElement: found,
      t,
      content,
      size,
      math: isMath,
      measure,
      versions: [],
      ext: { l: 0, r: 0, h: 0 },
    } as unknown as Node;
    node.element = { id, kind: 'placed', created: t, changes: [], path, row, node };

    // Group and line membership.
    const targetNode = found?.kind === 'placed' ? found.node : undefined;
    if (relation === 'next') {
      node.group = newGroup();
      node.line = newLine(node, node.group);
      lineOrder.push(node.line);
    } else if (relation === 'column') {
      const targetGroup = targetNode!.group;
      if (targetGroup.container) {
        // A shared frame still owns the interior. Stack its sections within the frame.
        node.group = targetGroup;
      } else {
        const comparison = targetGroup.comparison ?? { groups: [targetGroup], sideBySide: false };
        if (!targetGroup.comparison) {
          targetGroup.comparison = comparison;
          comparisons.push(comparison);
        }
        node.group = newGroup({ comparison });
        comparison.groups.push(node.group);
      }
      node.line = newLine(node, node.group);
      lineOrder.push(node.line);
    } else if (relation === 'inside') {
      let group = containers.get(found!);
      if (!group) {
        const rect = found!.op as Extract<Drawing, { op: 'rect' }>;
        const box = { x: rect.x, y: rect.y, width: rect.w, height: rect.h };
        const ownGroup =
          typeof rect.groupId === 'string' && /^wbg_\d+$/.test(rect.groupId)
            ? Number(rect.groupId.slice(4))
            : undefined;
        group = newGroup({
          left: box.x + LAYOUT.frameX,
          right: box.x + box.width - LAYOUT.frameX,
          container: { row: found!.row!, box, element: found! },
        });
        if (ownGroup !== undefined) group.number = ownGroup;
        containers.set(found!, group);
      }
      node.group = group;
      node.line = newLine(node, group);
      lineOrder.push(node.line);
    } else if (targetNode && relation === 'below') {
      node.group = targetNode.group;
      node.line = newLine(node, node.group);
      if (targetNode.math && isMath && targetNode.line.lead === targetNode)
        node.line.follows = targetNode;
      lineOrder.push(node.line);
    } else if (targetNode) {
      // beside / label: the target's line.
      node.group = targetNode.group;
      node.line = targetNode.line;
      // A caption, and Arabic text beside mathematics, read first: they go to its right.
      const toRight =
        targetNode.math &&
        targetNode.line.lead === targetNode &&
        (relation === 'label' || (!isMath && arabic.test(content)));
      if (
        context.guidedBoard &&
        relation === 'beside' &&
        isMath &&
        targetNode.math &&
        node.line.lead.math
      )
        node.line.mathPeers.push(node);
      else (toRight ? node.line.right : node.line.left).push(node);
    } else {
      // A fixed target: a prior object (below only) or a coordinate drawing of this episode.
      // The element starts its own group, aligned with the target and under it.
      node.group = newGroup({ fixedTarget: found });
      node.line = newLine(node, node.group);
      lineOrder.push(node.line);
    }
    nodes.push(node);
    elements.push(node.element);
    live.set(id, node.element);
  }

  // Attachment is internal data derived from relations, never a model flag. Compile parent
  // moves into ordinary child transforms at the same cue. A later child starts at the
  // current parent position and sees only moves that occur after its own creation.
  const generatedMoves = new Map<Row, Row[]>();
  const lifeEnds = (element: Element) =>
    element.changes.find((change) => change.kind === 'erase')?.t ?? Infinity;
  const isLive = (element: Element, t: number) => element.created < t && t < lifeEnds(element);
  const attachments = new Map<Element, Element>();
  const attach = (child: Element, parent: Element) => {
    attachments.set(child, parent);
    const authoredChanges = child.changes.slice();
    for (const change of parent.changes) {
      if (change.kind !== 'move' || !isLive(child, change.t) || !isLive(parent, change.t)) continue;
      const authored = rows[change.t]!;
      const duplicate = authoredChanges.find(
        (other) =>
          other.kind === 'move' &&
          other.dx === change.dx &&
          other.dy === change.dy &&
          rows[other.t]?.ops === authored.ops &&
          JSON.stringify(rows[other.t]?.row.cue) === JSON.stringify(authored.row.cue),
      );
      if (duplicate) {
        child.changes.splice(child.changes.indexOf(duplicate), 1);
        authoredChanges.splice(authoredChanges.indexOf(duplicate), 1);
      }
      child.changes.push({ ...change });
      const following = generatedMoves.get(authored.row) ?? [];
      if (duplicate) {
        const duplicateRow = rows[duplicate.t]!;
        duplicateRow.ops.splice(duplicateRow.ops.indexOf(duplicateRow.row), 1);
        following.push(duplicateRow.row);
      } else following.push({ ...authored.row, target: child.id });
      generatedMoves.set(authored.row, following);
    }
    child.changes.sort((a, b) => a.t - b.t);
  };
  for (const node of nodes) {
    const parent = node.group.container?.element;
    if (parent) attach(node.element, parent);
  }
  // ---- Pass 1: natural measurements of everything that has a size, every version too.
  const measuredClone = new Map<Element, TextOp>();
  const batch: { op: TextOp; maxWidth?: number; guidedBoard?: boolean }[] = [];
  const priorGuided = new Set(
    (context.predecessorBoard ?? [])
      .filter((object) => object.guidedBoard === true)
      .map((object) => object.id),
  );
  const versionOp = (v: Version, at: Row, id: string): TextOp =>
    (v.math
      ? {
          op: 'equation',
          id,
          x: at.x,
          y: at.y,
          size: at.size,
          anchor: at.anchor,
          latex: v.content,
        }
      : {
          op: 'write',
          id,
          x: at.x,
          y: at.y,
          size: at.size,
          anchor: at.anchor,
          text: v.content,
        }) as TextOp;
  // Ink is measured as the player of this board draws it.
  const measureAll = (entries: Parameters<typeof measureBoardInk>[0]) =>
    measureBoardInk(entries, context.adaptive, arabicBoard);
  for (const element of elements) {
    if (element.kind === 'placed') {
      const node = element.node!;
      if (node.measure.op !== 'image')
        batch.push({ op: node.measure, guidedBoard: context.guidedBoard });
      node.versions.forEach((v, i) => {
        v.measure = versionOp(v, node.measure as unknown as Row, node.id + '#v' + i);
        batch.push({ op: v.measure, guidedBoard: context.guidedBoard });
      });
      continue;
    }
    const op = element.op!;
    if (op.op !== 'write' && op.op !== 'equation' && op.op !== 'table') continue;
    let clone = op as TextOp;
    if (element.kind === 'drawing') {
      clone = structuredClone(op) as TextOp;
      if (clone.op === 'write') clone.text = text(clone.text);
      else if (clone.op === 'equation') clone.latex = latex(clone.latex);
      else clone.rows = clone.rows.map((cells) => cells.map(text));
    }
    measuredClone.set(element, clone);
    batch.push({
      op: clone,
      guidedBoard: element.kind === 'prior' ? priorGuided.has(element.id) : context.guidedBoard,
    });
    if (clone.op === 'table') continue;
    let n = 0;
    for (const change of element.changes)
      if (change.kind === 'replace') {
        change.version.measure = versionOp(
          change.version,
          clone as unknown as Row,
          element.id + '#v' + n++,
        );
        batch.push({ op: change.version.measure, guidedBoard: context.guidedBoard });
      }
  }
  if (batch.length) await measureAll(batch);

  // ---- The fixed ink over its life: prior objects and this episode's coordinate drawings.
  let priorBottom = -Infinity;
  for (const element of elements) {
    if (element.kind === 'placed') continue;
    const drawn = fixedBox((measuredClone.get(element) ?? element.op!) as Drawing);
    if (!drawn) {
      element.segments = [];
      continue;
    }
    const { x: ox, y: oy } = element.offset ?? { x: 0, y: 0 };
    const first = shifted(drawn, ox, oy);
    element.segments = timeline(first, element.created, element.changes, (v, dx, dy) => {
      const box = v.measure && fixedBox(v.measure as Drawing);
      return box && shifted(box, ox + dx, oy + dy);
    });
    if (element.kind === 'prior' && !element.uncertain)
      priorBottom = Math.max(priorBottom, first.y + first.height);
  }

  // ---- Coordinate labels must associate with geometry that is actually live when painted.
  for (const label of labels) {
    const box = label.segments?.[0]?.box;
    let match: Element | undefined;
    let best = Infinity;
    let bestArea = Infinity;
    if (box)
      for (const figure of elements) {
        if (
          figure.kind !== 'drawing' ||
          !FIGURES.has(figure.op!.op) ||
          figure.created >= label.created
        )
          continue;
        const state = figure.segments?.find((s) => s.from <= label.created && label.created < s.to);
        if (!state) continue;
        const distance = figureDistance(figure, state, box);
        const area = state.box.width * state.box.height;
        if (distance < best || (distance === best && area < bestArea)) {
          match = figure;
          best = distance;
          bestArea = area;
        }
      }
    if (!box || !match || best > LAYOUT.label.reach) {
      // The authored board decides. A narrower one keeps the same labels, set no smaller.
      if (boardWidth === BOARD_WIDTH) fail(label.path!, 'figure');
      if (!match) continue;
    }
    if (match!.op!.op === 'rect') {
      attach(label, match!);
      if (context.adaptive) label.row!.groupId = match!.row!.groupId;
      else if (
        !containers.has(match!) &&
        match!.changes.some((change) => change.kind === 'move' && isLive(label, change.t))
      ) {
        const frame = match!.row!;
        frame.groupId ??= 'wbg_' + allocateGroupNumber();
        label.row!.groupId = frame.groupId;
      }
      label.segments = timeline(box!, label.created, label.changes, (v, dx, dy) => {
        const measured = v.measure && fixedBox(v.measure as Drawing);
        return measured && shifted(measured, dx, dy);
      });
    }
  }
  for (const element of elements) {
    if (element.kind === 'placed' || element.kind === 'prior' || context.adaptive) continue;
    if (
      element.changes.some((change) => change.kind === 'move' || change.kind === 'replace') &&
      element.segments?.some((state) => !withinBoard(state.box, 0, boardWidth, boardWidth))
    )
      fail(element.path ?? '/program', 'margin');
  }
  let boardPlan: BoardPlan | undefined;
  /** The spoken sentence that brings a row out, or its whole step when nothing cues it. */
  const releaseOf = (t: number) => {
    const { row, path } = rows[t]!;
    const program = root.program as { steps: { id: string }[] };
    const cue = row.cue as { sentenceId?: string } | null | undefined;
    return {
      step: program.steps[Number(path.split('/')[3])]!.id,
      ...(cue?.sentenceId && { sentence: cue.sentenceId }),
    };
  };
  const compileMoves = () => {
    for (const { row, ops } of rows) {
      const moves = generatedMoves.get(row);
      if (moves?.length) ops.splice(ops.indexOf(row) + 1, 0, ...moves);
    }
    // Include moves synthesized for a table inside another moving frame.
    if (reveals) reveals.expand(paintOrder(root), context.predecessorBoard);
    if (figures) figures.expand(paintOrder(root));
    if (context.semanticMarks) compileTargets();
    if (context.adaptive && record(root.program)) {
      const program = root.program as unknown as WhiteboardProgram;
      const results = new Set(nodes.filter(({ role }) => role === 'result').map(({ id }) => id));
      const tops = boardPlan?.tops ?? [{ top: 0, t: 0 }];
      const clips = new Map<unknown, [number, number] | undefined>(
        nodes.flatMap((node) => [node, ...node.versions].map((item) => [item.row, item.clip])),
      );
      const windows: WhiteboardBoardWindow[] = [];
      walkWhiteboardContent(program.steps, ({ id, version, op }) => {
        const clip = clips.get(op);
        if (clip) windows.push({ id, version, left: clip[0], width: clip[1] });
      });
      const wide = reveals?.wide() ?? [];
      program.boardView = {
        v: 1,
        width: boardWidth,
        height: context.viewHeight ?? 900,
        tones: boardTones(program, results),
        tops: tops.map(({ top }) => top),
        opens: tops.map(({ t }) => releaseOf(Math.max(0, t))),
        ...(windows.length && { windows }),
        ...(wide.length && { tables: wide }),
        bottom: Math.ceil(
          Math.max(
            0,
            ...elements.flatMap((element) =>
              element.created < 0
                ? []
                : (element.segments ?? []).map(({ box }) => box.y + box.height),
            ),
          ),
        ),
      };
      if (boardPlan?.stop) {
        // Everything from that sentence on has no place here. The earlier work keeps its own.
        const { row, path } = rows[boardPlan.stop.t]!;
        const step = Number(path.split('/')[3]);
        const op = program.steps[step]!.ops.findIndex(
          (item) => (item as unknown) === row || (!!item.cue && item.cue === row.cue),
        );
        (root as Row).cut = [step, op];
        context.onStop?.(boardPlan.stop.reason);
      }
      context.onBoardPlan?.({
        width: boardWidth,
        clusters: boardPlan?.report ?? [],
        ...(boardPlan?.stop && {
          fallback: boardPlan.stop.reason.path + ': ' + boardPlan.stop.reason.message,
        }),
      });
    }
    return JSON.stringify(root);
  };
  if (!nodes.length) return generatedMoves.size || context.semanticMarks ? compileMoves() : raw;

  // ---- Extents over every version, relative to the anchor point.
  const extentOf = (op: MeasureOp) => {
    const box = fixedBox(op as Drawing);
    return box
      ? {
          l: box.x - op.x,
          r: box.x - op.x + box.width,
          // Short MathML such as 40c can measure much less than a line of
          // Arabic. Reserve the line around its baseline as well as tall ink.
          h:
            context.guidedBoard && op.op === 'equation'
              ? Math.max(box.height, (op.size ?? LAYOUT.size.step) * 1.3)
              : box.height,
        }
      : { l: 0, r: 0, h: op.op === 'image' ? op.h : (op.size ?? 40) * 1.3 };
  };
  const refresh = (node: Node) => {
    const all = [node.measure, ...node.versions.map((v) => v.measure!)].map(extentOf);
    node.ext = {
      l: Math.min(...all.map((e) => e.l)),
      r: Math.max(...all.map((e) => e.r)),
      h: Math.max(...all.map((e) => e.h)),
    };
  };
  const width = (node: Node) => node.ext.r - node.ext.l;
  const heightOf = (node: Node) => node.ext.h;
  const span = (group: Group) => group.right - group.left;
  for (const node of nodes) refresh(node);
  const containerOf = (node: Node) => node.group.container?.element;

  // ---- Last check over the whole episode: no placed element overlaps other ink at any
  // moment, and none crosses its margins. Then the coordinates are written back.
  const complete = () => {
    // After the planner, a collision is a failed plan and not a fault of the reply. A
    // narrower board only ends at the sentence that no longer fits it.
    const refuse = (path: string, reason: 'margin' | 'fit' | 'overlap' | 'grow', t: number) => {
      if (!context.adaptive) return fail(path, reason);
      if (boardWidth === BOARD_WIDTH || !boardPlan) return failPlan(path, reason);
      const { step, sentence } = releaseOf(Math.max(0, t));
      const said = (i: number) => {
        const other = releaseOf(i);
        return other.step === step && other.sentence === sentence;
      };
      const at = sentence ? rows.findIndex((_, i) => said(i)) : Math.max(0, t);
      if (boardPlan.stop && boardPlan.stop.t <= at) return;
      const { tops } = boardPlan;
      boardPlan = {
        ...boardPlan,
        tops: tops.filter((top, i) => !i || top.t < at),
        stop: { t: at, reason: planError(path, reason) },
      };
    };
    for (const node of nodes) {
      const mine = node.element;
      const parent = containerOf(node);
      for (const state of mine.segments!) {
        const column = node.group.comparison?.sideBySide ? node.group : undefined;
        if (
          !withinBoard(
            state.box,
            parent ? 0 : (column?.left ?? EDGE.left),
            parent ? boardWidth : (column?.right ?? EDGE.right),
            boardWidth,
          )
        )
          refuse(node.path, 'margin', state.from);
        for (const frame of parent?.segments ?? [])
          if (together(state, frame) && !withinContainer(state.box, frame.box))
            refuse(node.path, 'fit', Math.max(state.from, frame.from));
      }
      for (const other of elements) {
        if (other === mine || other === containerOf(node)) continue;
        if (other.kind === 'placed' && other.created < mine.created) continue;
        for (const a of mine.segments!)
          for (const b of other.segments ?? [])
            if (together(a, b) && overlaps(a.box, b.box, -1))
              refuse(node.path, 'overlap', Math.max(a.from, b.from));
      }
    }
    for (const group of groups) {
      const element = group.container?.element;
      if (!element) continue;
      for (const other of elements) {
        if (other === element || other.node?.group === group) continue;
        const since = grewInto(element, other);
        if (since !== undefined) refuse(element.path!, 'grow', since);
      }
    }

    // Ids, cues, colours and paint order are untouched.
    for (const node of nodes) {
      const row = node.row;
      delete row.place;
      delete row.role;
      for (const key of ['color', 'underline']) if (row[key] === null) delete row[key];
      row.groupId = 'wbg_' + node.group.number;
      if (node.measure.op === 'image') {
        row.w = node.measure.w;
        row.h = node.measure.h;
        for (const key of ['crop', 'alt']) if (row[key] === null) delete row[key];
      } else {
        row.size = node.size;
        if (node.measure.op === 'table') {
          row.rows = node.measure.rows;
          if (!context.adaptive)
            reveals?.setWidths(node.id, boardMeasurement(node.measure)?.columnWidths);
        } else if (node.math) {
          row.latex = node.content;
          row.anchor = 'start';
        } else {
          row.text = node.content;
          row.anchor = readingEdge ? 'start' : 'middle';
        }
      }
      row.x = node.ax;
      row.y = node.y;
      // A replacement wrapped to fit carries its line breaks, as the element itself does.
      for (const v of node.versions) if (v.wrapped) v.row.text = v.content;
    }
    return compileMoves();
  };

  // ---- The board of a linked lesson is placed sentence by sentence, by its own planner.
  if (context.adaptive) {
    const program = root.program as Row;
    const tables = new Map<Node, ProgressiveTable>();
    for (const node of nodes) {
      const grid = node.kind === 'table' ? reveals?.grid(node.id) : undefined;
      if (!grid) continue;
      tables.set(node, {
        initial: grid.initial,
        cells: grid.cells.map(({ row, r, c, text: value }) => ({
          t: rows.findIndex((entry) => entry.row === row),
          row: r,
          column: c,
          text: text(value),
        })),
      });
    }
    boardPlan = await planBoard({
      rows,
      nodes,
      elements,
      width: boardWidth,
      height: context.viewHeight ?? 900,
      margin,
      rtl:
        typeof program.lang === 'string'
          ? /^(?:ar|fa|he|ur)\b/i.test(program.lang)
          : arabic.test(nodes[0]!.content),
      readingEdge,
      priorBottom,
      partial: boardWidth !== BOARD_WIDTH,
      repairTables: context.repairTables,
      roomier: context.roomier ?? new Map(),
      tables,
      extentOf,
      boxOf: (op) => fixedBox(op as Drawing),
      measure: measureAll,
      fail: failPlan,
    });
    for (const [
      node,
      { columns, rowHeight, stacked, cells, looks, blocks, room, scrollFirst },
    ] of tables)
      reveals!.setGrid(node.id, {
        columns,
        rowHeight,
        stacked,
        blocks,
        room,
        scrollFirst,
        looks: new Map([
          ...(looks ?? []),
          ...cells.flatMap(({ row, column, look }) =>
            look ? [[row + ':' + column, look] as const] : [],
          ),
        ]),
      });
    for (const [element, lift] of boardPlan.lifts)
      if (lift) Object.assign(element.row!, movePlace(element.row!, 1, 0, lift));
    for (const [t, share] of boardPlan.moves) {
      const { row } = rows[t]!;
      for (const move of [row, ...(generatedMoves.get(row) ?? [])])
        for (const key of ['dx', 'dy'])
          if (typeof move[key] === 'number') move[key] = Math.round(move[key] * share);
    }
    for (const node of nodes) {
      // Work with no place at this width is left out of its layout.
      node.ax ??= EDGE.left;
      node.y ??= 0;
    }
    return complete();
  }

  // A group that follows a fixed box takes its alignment from where that box is then.
  for (const group of groups) {
    if (!group.fixedTarget) continue;
    const box = segmentAt(group.fixedTarget, group.lines[0]!.lead.t)?.box;
    if (box)
      group.anchor = {
        left: Math.max(EDGE.left, box.x),
        right: Math.min(EDGE.right, box.x + box.width),
        bottom: box.y + box.height,
      };
  }
  const arabicRight = (group: Group) =>
    group.anchor && !group.container ? Math.max(group.left + 1, group.anchor.right) : group.right;

  // Comparison widths are assigned from measured ink before fitting. The first column is
  // on the right, and every below branch stays in its own column. If the minimum readable
  // widths do not fit together, the unchanged sections are stacked vertically.
  const minimumWidth = (node: Node) => {
    if (node.kind === 'equation')
      return Math.min(width(node), (width(node) * LAYOUT.minEquationSize * 1.02) / node.size);
    if (node.kind === 'table')
      return Math.min(width(node), (width(node) * LAYOUT.minTableSize * 1.02) / node.size);
    if (node.kind === 'image') return width(node) * 0.65;
    return width(node);
  };
  for (const comparison of comparisons) {
    if (comparison.groups.some((group) => group.anchor)) continue;
    const needs = comparison.groups.map((group) => {
      const members = nodes.filter((node) => node.group === group);
      const preferred = Math.ceil(Math.max(...members.map(width)));
      const minimum = Math.ceil(Math.max(...members.map(minimumWidth)));
      return { group, minimum, preferred };
    });
    const available = EDGE.right - EDGE.left - (needs.length - 1) * LAYOUT.columnGap;
    const totalMinimum = needs.reduce((total, entry) => total + entry.minimum, 0);
    if (totalMinimum > available) continue;
    comparison.sideBySide = true;
    const surplus = available - totalMinimum;
    const totalFlex = needs.reduce(
      (total, entry) => total + Math.max(0, entry.preferred - entry.minimum),
      0,
    );
    let right: number = EDGE.right;
    for (const entry of needs) {
      const flex = totalFlex
        ? (Math.min(surplus, totalFlex) * Math.max(0, entry.preferred - entry.minimum)) / totalFlex
        : 0;
      const extra = Math.max(0, surplus - totalFlex) / needs.length;
      const allocation = entry.minimum + Math.floor(flex + extra);
      entry.group.right = right;
      entry.group.left = right - allocation;
      right = entry.group.left - LAYOUT.columnGap;
    }
  }

  // ---- Widths: shrink a wide equation, wrap long Arabic text, in one second pass.
  const second: { op: TextOp; maxWidth?: number }[] = [];
  const wrap = (node: Node, maxWidth: number, into: { op: TextOp; maxWidth?: number }[]) => {
    if (node.measure.op !== 'write') return;
    if (extentOf(node.measure).r - extentOf(node.measure).l > maxWidth) {
      node.measure = { ...node.measure };
      into.push({ op: node.measure, maxWidth });
    }
    for (const v of node.versions) {
      const e = extentOf(v.measure!);
      if (v.math || e.r - e.l <= maxWidth) continue;
      v.measure = { ...v.measure! } as TextOp;
      v.wrapped = true;
      into.push({ op: v.measure, maxWidth });
    }
  };
  const settle = (node: Node) => {
    if (node.measure.op === 'write') node.content = node.measure.text;
    for (const v of node.versions)
      if (v.wrapped && v.measure!.op === 'write') v.content = v.measure!.text;
    refresh(node);
  };
  for (const node of nodes) {
    const available = node.math ? span(node.group) : arabicRight(node.group) - node.group.left;
    if (width(node) <= available) continue;
    if (node.measure.op === 'image') {
      if (node.kind === 'figure') fail(node.path, 'margin');
      const scale = available / width(node);
      if (!(scale > 0)) fail(node.path, 'margin');
      node.measure = { ...node.measure, w: node.measure.w * scale, h: node.measure.h * scale };
      refresh(node);
    } else if (node.math || node.measure.op === 'table') {
      const floor = node.math ? LAYOUT.minEquationSize : LAYOUT.minTableSize;
      const size = Math.max(floor, Math.floor(((node.size * available) / width(node)) * 0.98));
      if (size >= node.size) continue;
      node.size = size;
      node.measure = { ...node.measure, size };
      second.push({ op: node.measure });
      for (const v of node.versions) {
        v.measure = { ...v.measure!, size } as TextOp;
        second.push({ op: v.measure });
      }
    } else wrap(node, available, second);
  }
  if (second.length)
    await measureAll(second.map((entry) => ({ ...entry, guidedBoard: context.guidedBoard })));
  for (const node of nodes) {
    settle(node);
    if (node.math && width(node) > span(node.group)) fail(node.path, 'width');
    if (node.kind === 'table' && width(node) > arabicRight(node.group) - node.group.left)
      fail(node.path, 'blockWidth');
  }

  // ---- "=" alignment from the final sizes: the left-hand side of the followed line as it
  // stands when the new line is written, and the "=" of each line at its own size.
  const contentAt = (node: Node, t: number): string | undefined => {
    const version = node.versions.filter((v) => v.t < t).at(-1);
    if (!version) return node.content;
    return version.math ? version.content : undefined;
  };
  const probes = new Map<Node, { lhs: Equation; above: Equation; own: Equation }>();
  const sign = (id: string, size: number, value = '=') =>
    ({ op: 'equation', id, x: 0, y: 0, size, anchor: 'start', latex: value }) as Equation;
  for (const node of nodes) {
    const follows = node.line.lead === node ? node.line.follows : undefined;
    if (!follows || !node.content.trim().startsWith('=')) continue;
    const above = contentAt(follows, node.t);
    // A followed line that itself begins with "=" has its "=" first.
    const at = above === undefined ? -1 : topLevelEquals(above);
    if (at < 0) continue;
    probes.set(node, {
      lhs: sign(node.id + '#lhs', follows.size, above!.slice(0, at + 1)),
      above: sign(node.id + '#above', follows.size),
      own: sign(node.id + '#own', node.size),
    });
  }
  if (probes.size)
    await measureAll(
      [...probes.values()].flatMap(({ lhs, above, own }) => [
        { op: lhs },
        { op: above },
        { op: own },
      ]),
    );
  // The offset of a line's anchor from the anchor of the line it follows that puts the
  // centre of its leading "=" under the centre of the "=" above.
  const offset = (node: Node) => {
    const probe = probes.get(node);
    const lhs = probe && boardMeasurement(probe.lhs);
    const above = probe && boardMeasurement(probe.above);
    const own = probe && boardMeasurement(probe.own);
    return lhs && above && own ? lhs.width - above.width / 2 - own.width / 2 : 0;
  };
  for (const group of groups) {
    const relOf = new Map<Line, number>();
    let lo = Infinity;
    let hi = -Infinity;
    for (const line of group.lines) {
      const lead = line.lead;
      if (!lead.math) continue;
      const above = line.follows ? relOf.get(line.follows.line) : undefined;
      let rel = above === undefined ? 0 : above + offset(lead);
      // Alignment holds while the column fits; a line that would not fit starts the column.
      if (
        Math.max(hi, rel + lead.ext.r) - Math.min(lo, rel + lead.ext.l) > span(group) &&
        rel !== 0
      )
        rel = 0;
      line.rel = rel;
      relOf.set(line, rel);
      lo = Math.min(lo, rel + lead.ext.l);
      hi = Math.max(hi, rel + lead.ext.r);
    }
  }

  // One mathematics column and one caption column for the episode's board groups, so the
  // parts of a solution line up under one another. A group inside a container, or one that
  // follows a fixed object, keeps its own. A caption wider than a quarter of the board
  // does not set the column: it stays beside its line only where it still fits.
  const captionCap = Math.round((EDGE.right - EDGE.left) / 4);
  // Keep captions close to their target, but distinguish independent calculations.
  const peerGap = context.guidedBoard ? LAYOUT.size.step * 1.8 : LAYOUT.sideGap;
  const columns = new Map<Group, { mathLeft: number }>();
  const plan = (members: Group[]) => {
    const mathLines = members.flatMap((group) => group.lines.filter((line) => line.lead.math));
    const left = Math.max(...members.map((group) => group.left));
    const right = Math.min(...members.map((group) => group.right));
    let captions = 0;
    for (const line of mathLines) {
      if (!line.right.length) continue;
      const need =
        line.right.reduce((sum, n) => sum + width(n), 0) + (line.right.length - 1) * LAYOUT.sideGap;
      if (
        (context.guidedBoard || need <= captionCap) &&
        width(line.lead) + LAYOUT.sideGap + need <= right - left
      )
        captions = Math.max(captions, need);
    }
    const columnRight = right - (captions ? captions + LAYOUT.sideGap : 0);
    const maxRel = Math.max(0, ...mathLines.map((l) => l.rel + l.lead.ext.r));
    const minRel = Math.min(0, ...mathLines.map((l) => l.rel + l.lead.ext.l));
    const anchor = members.length === 1 ? members[0]!.anchor : undefined;
    let mathLeft = anchor ? anchor.left : columnRight - maxRel;
    if (context.guidedBoard && !anchor && mathLines.length) {
      // Center the full connected row extents, accounting for attached captions
      // and other equations on the same row. Reserve the accumulated version
      // widths, not only the currently visible prefix.
      let rowMin = minRel;
      let rowMax = maxRel;
      for (const line of mathLines) {
        const leadLeft = line.rel + line.lead.ext.l;
        const leadRight = line.rel + line.lead.ext.r;
        const leftNeed = line.left.reduce((sum, node) => sum + width(node) + peerGap, 0);
        const peerWidth = line.mathPeers.reduce((sum, node) => sum + width(node) + peerGap, 0);
        const rightNeed = line.right.reduce(
          (sum, node) => sum + width(node) + LAYOUT.sideGap,
          peerWidth,
        );
        if (leadRight - leadLeft + leftNeed + rightNeed > right - left) continue;
        const nextMin = Math.min(rowMin, leadLeft - leftNeed);
        const nextMax = Math.max(rowMax, leadRight + rightNeed);
        if (nextMax - nextMin <= right - left) {
          rowMin = nextMin;
          rowMax = nextMax;
        }
      }
      mathLeft = (left + right - rowMin - rowMax) / 2;
    }
    mathLeft = Math.max(left - minRel, Math.min(mathLeft, right - maxRel));
    for (const group of members) columns.set(group, { mathLeft });
  };
  const board = groups.filter((group) => !group.container && !group.anchor && !group.comparison);
  if (board.length && !context.guidedBoard) plan(board);
  for (const group of groups) if (!columns.has(group)) plan([group]);

  for (const group of groups) {
    const { mathLeft } = columns.get(group)!;
    group.mathLeft = mathLeft;

    for (const line of group.lines) {
      const lead = line.lead;
      let leftEdge: number;
      let rightEdge: number;
      if (lead.math) {
        leftEdge = Math.max(
          group.left,
          Math.min(mathLeft + line.rel + lead.ext.l, group.right - width(lead)),
        );
        rightEdge = leftEdge + width(lead);
        lead.x = leftEdge;
      } else {
        rightEdge = arabicRight(group);
        // An explicitly related note below mathematics stays beside its
        // solution column, even when the board has spare width on the right.
        const followed =
          context.guidedBoard && lead.relation === 'below' ? lead.targetElement?.node : undefined;
        if (
          context.guidedBoard &&
          lead.kind === 'write' &&
          lead.role === 'title' &&
          !group.anchor &&
          !group.container &&
          !group.comparison &&
          !line.left.length &&
          !line.right.length &&
          group.lines.some((row) => row.lead.math)
        ) {
          // A standalone heading belongs over its centered equation group.
          rightEdge = (group.left + group.right + width(lead)) / 2;
        } else if (followed?.math && followed.x !== undefined) {
          rightEdge = Math.min(
            group.right,
            Math.max(group.left + width(lead), followed.x + width(followed)),
          );
        }
        leftEdge = rightEdge - width(lead);
        lead.x = leftEdge;
      }
      // The next term goes after the entire reserved equation, including
      // suffixes that will appear later. Once a term wraps, subsequent terms
      // cannot jump back up ahead of it. Arabic captions stay outside the row.
      for (const [index, peer] of line.mathPeers.entries()) {
        if (rightEdge + peerGap + width(peer) > group.right) {
          for (const rest of line.mathPeers.splice(index)) line.spill.push(spillLine(rest, group));
          break;
        }
        peer.x = rightEdge + peerGap;
        rightEdge = peer.x + width(peer);
      }
      // Captions to the right, from the group's right edge inward, while they clear the lead.
      let edge = arabicRight(group);
      if (context.guidedBoard && lead.math && line.right.length) {
        const need = line.right.reduce((sum, node) => sum + width(node) + LAYOUT.sideGap, 0);
        edge = Math.min(edge, rightEdge + need);
      }
      const keptRight: Node[] = [];
      for (const node of line.right) {
        const w = width(node);
        if (edge - w >= rightEdge + LAYOUT.sideGap) {
          node.x = edge - w;
          edge = node.x - LAYOUT.sideGap;
          keptRight.push(node);
        } else line.spill.push(spillLine(node, group));
      }
      line.right = keptRight;
      // Content continuing to the left, in reading order.
      let cursor = leftEdge;
      const keptLeft: Node[] = [];
      for (let i = 0; i < line.left.length; i++) {
        const node = line.left[i]!;
        // An Arabic-led row can also contain a run of adjacent equations.
        // Reserve the run on the left of the prose, then lay it out LTR.
        if (context.guidedBoard && node.math && line.left[i + 1]?.math) {
          const first = i;
          let fits = first;
          while (line.left[i]?.math) {
            const peer = line.left[i]!;
            const next = cursor - peerGap - width(peer);
            if (fits === i && next >= group.left) {
              cursor = next;
              fits++;
            } else line.spill.push(spillLine(peer, group));
            i++;
          }
          let x = cursor;
          for (const peer of line.left.slice(first, fits)) {
            peer.x = x;
            x += width(peer) + peerGap;
            keptLeft.push(peer);
          }
          i--;
          continue;
        }
        const w = width(node);
        if (cursor - peerGap - w >= group.left) {
          node.x = cursor - peerGap - w;
          cursor = node.x;
          keptLeft.push(node);
        } else line.spill.push(spillLine(node, group));
      }
      line.left = keptLeft;
      for (const moved of line.spill) {
        const node = moved.lead;
        if (node.math)
          node.x = Math.max(
            group.left,
            Math.min(lead.math ? leftEdge : mathLeft, group.right - width(node)),
          );
        else if (context.guidedBoard && lead.math) {
          // Spill only when the caption cannot fit the connected row. Keep
          // its right edge near that equation, not at a distant board edge.
          node.x = Math.max(
            group.left,
            Math.min(group.right - width(node), rightEdge + LAYOUT.sideGap - width(node)),
          );
        } else node.x = arabicRight(group) - width(node);
      }
    }
  }
  // A spilled caption wider than its own line is wrapped there (a third, rare pass).
  const third: { op: TextOp; maxWidth?: number }[] = [];
  const spilled: Node[] = [];
  for (const group of groups)
    for (const line of group.lines)
      for (const moved of line.spill) {
        const node = moved.lead;
        if (node.math || width(node) <= arabicRight(group) - group.left) continue;
        wrap(node, arabicRight(group) - group.left, third);
        spilled.push(node);
      }
  if (third.length) {
    await measureAll(third.map((entry) => ({ ...entry, guidedBoard: context.guidedBoard })));
    for (const node of spilled) {
      settle(node);
      node.x =
        context.guidedBoard && node.targetElement?.node?.math
          ? Math.max(
              node.group.left,
              Math.min(
                node.group.right - width(node),
                node.targetElement.node.x! +
                  width(node.targetElement.node) +
                  LAYOUT.sideGap -
                  width(node),
              ),
            )
          : arabicRight(node.group) - width(node);
    }
  }

  // ---- Positions in time. A line is set at a top; each element then lives at its anchor
  // and moves, changes and disappears as the episode paints.
  const elementsOf = (line: Line) => [line.lead, ...line.mathPeers, ...line.right, ...line.left];
  const extentBox = (op: MeasureOp): Box => {
    const e = extentOf(op);
    return { x: e.l, y: 0, width: e.r - e.l, height: e.h };
  };
  /** A caption follows its target, and a child its container, when they move meanwhile. */
  const follow = (node: Node) => {
    if (node.group.container) return movesBetween(node.group.container.element, -2, node.t);
    if (node.line.lead === node || node.relation === 'below') return { x: 0, y: 0 };
    return movesBetween(node.targetElement, node.line.lead.t, node.t);
  };
  const place = (line: Line, top: number, xs: number) => {
    const all = elementsOf(line);
    const height = Math.max(...all.map(heightOf));
    line.top = top;
    line.height = height;
    for (const node of all) {
      const d = follow(node);
      node.y = Math.round(top + (height - heightOf(node)) / 2 + d.y);
      // Whole units, rounded inward so no element crosses a margin it was fitted to.
      const anchor = node.x! + xs + d.x - node.ext.l;
      node.ax = node.math ? Math.ceil(anchor - 1e-6) : Math.floor(anchor + 1e-6);
      const ax = node.ax;
      const ay = node.y;
      node.element.segments = timeline(
        shifted(extentBox(node.measure), ax, ay),
        node.t,
        node.element.changes,
        (v, dx, dy) => shifted(extentBox(v.measure!), ax + dx, ay + dy),
      );
    }
    return top + height;
  };
  const known: Element[] = elements.filter((element) => element.kind !== 'placed');
  /** How far a line must move down to keep clear of the given ink for as long as both live. */
  const clash = (line: Line, ink: readonly Element[]) => {
    let push = 0;
    for (const node of elementsOf(line))
      for (const mine of node.element.segments!)
        for (const other of ink) {
          if (other === node.element || other === containerOf(node)) continue;
          for (const theirs of other.segments ?? []) {
            if (!together(mine, theirs) || !overlaps(mine.box, theirs.box, LAYOUT.clearance))
              continue;
            push = Math.max(
              push,
              Math.ceil(theirs.box.y + theirs.box.height + LAYOUT.clearance + 1 - mine.box.y),
            );
          }
        }
    return push;
  };
  const settleLine = (line: Line, top: number, xs: number, ink: readonly Element[]) => {
    for (let tries = 0; ; tries++) {
      let bottom = place(line, Math.round(top), xs);
      if (!line.group.container) {
        const states = elementsOf(line).flatMap((node) => node.element.segments!);
        const min = Math.max(
          ...states.map(
            (state) =>
              (line.group.comparison?.sideBySide ? line.group.left : EDGE.left) - state.box.x,
          ),
        );
        const max = Math.min(
          ...states.map(
            (state) =>
              (line.group.comparison?.sideBySide ? line.group.right : EDGE.right) -
              state.box.x -
              state.box.width,
          ),
        );
        if (min > max + 1) fail(line.lead.path, 'margin');
        const shift = min > 1 ? Math.ceil(min) : max < -1 ? Math.floor(max) : 0;
        const rise = Math.max(0, Math.ceil(-Math.min(...states.map((state) => state.box.y))));
        if (shift || rise) {
          xs += shift;
          top += rise;
          bottom = place(line, Math.round(top), xs);
        }
      }
      const push = clash(line, ink);
      if (!push) return bottom;
      if (tries >= 200) fail(line.lead.path, 'overlap');
      top = Math.round(top) + push;
    }
  };
  const ordered = (group: Group) => group.lines.flatMap((line) => [line, ...line.spill]);

  // ---- Containers first: their rects grow to hold what is inside and then stand fixed.
  for (const group of groups) {
    if (!group.container) continue;
    const { box, row, element } = group.container;
    const original = { ...box };
    row.groupId = 'wbg_' + group.number;
    for (const [child, parent] of attachments)
      if (parent === element && child.kind === 'drawing' && child.row)
        child.row.groupId = row.groupId;
    // Ink already inside the rect (a figure label, say) is stepped around, not covered.
    const inside = known.filter(
      (other) => other !== element && other.segments?.some((s) => overlaps(s.box, original, 0)),
    );
    let cursor = box.y + LAYOUT.frameY;
    let first = true;
    for (const line of ordered(group)) {
      cursor = settleLine(line, first ? cursor : cursor + LAYOUT.rowGap, 0, inside);
      first = false;
      for (const node of elementsOf(line)) known.push(node.element);
    }
    let needed = Math.ceil(cursor + LAYOUT.frameY - box.y);
    for (const line of ordered(group)) {
      for (const node of elementsOf(line)) {
        for (const state of node.element.segments!) {
          for (const frame of element.segments ?? []) {
            if (!together(state, frame)) continue;
            needed = Math.max(
              needed,
              Math.ceil(state.box.y + state.box.height + LAYOUT.frameY - frame.box.y),
            );
          }
        }
      }
    }
    if (needed > box.height) {
      row.h = needed;
      box.height = needed;
    }
    element.original = original;
    const grown = fixedBox(element.op!)!;
    element.segments = timeline(grown, element.created, element.changes, () => undefined);
    if (
      element.changes.some((change) => change.kind === 'move') &&
      element.segments.some((state) => !withinBoard(state.box, 0, boardWidth, boardWidth))
    )
      fail(element.path!, 'margin');
    // The grown part must not reach ink the rect did not already touch.
    for (const other of known)
      if (other !== element && other.node?.group !== group && grewInto(element, other))
        fail(element.path!, 'grow');
  }

  // ---- Board lines in paint order, extending the board downward, each against the live
  // board: below an element where that element is at that moment.
  let cursor = Number.isFinite(priorBottom)
    ? Math.max(MARGIN, priorBottom + LAYOUT.episodeGap)
    : MARGIN;
  const rowSpacing = (previous: Line, current: Line) => {
    const separateGroup = previous.group !== current.group;
    if (!context.guidedBoard)
      return separateGroup
        ? LAYOUT.groupGap
        : previous.lead.role === 'title'
          ? LAYOUT.titleGap
          : LAYOUT.rowGap;
    // Distinguish a new problem, a description of the next operation and
    // a final answer. A label stays closer to the row it introduces.
    const em = LAYOUT.size.step;
    if (separateGroup) return 2 * em;
    if (previous.lead.role === 'title') return em;
    if (current.lead.role === 'result') return 1.25 * em;
    if (previous.lead.math && current.lead.kind === 'write') return 1.4 * em;
    if (previous.lead.kind === 'write' && current.lead.math) return 0.55 * em;
    return em;
  };
  // The optional organized layout only owns independent, uninterrupted worked groups.
  // Everything with explicit placement, movement, or other ink retains the ordinary planner.
  const canOrganize =
    context.guidedBoard &&
    groups.length > 0 &&
    groups.every(
      (group) =>
        !group.anchor &&
        !group.fixedTarget &&
        !group.container &&
        !group.comparison &&
        group.lines[0]?.lead.role === 'title' &&
        group.lines.every((line) => !line.spill.length),
    ) &&
    nodes.every(
      (node) =>
        (node.kind === 'write' || node.kind === 'equation') &&
        node.element.changes.every((change) => change.kind === 'replace'),
    ) &&
    elements.every(
      (element) =>
        element.kind === 'placed' ||
        (element.kind === 'prior' && !element.uncertain && !element.changes.length),
    ) &&
    groups.some((group) => group.lines.at(-1)?.lead.role === 'result') &&
    groups.every(
      (group, index) =>
        !index ||
        Math.max(
          ...nodes.filter((node) => node.group === groups[index - 1]).map((node) => node.t),
        ) < group.lines[0]!.lead.t,
    );

  const organize = async (larger: boolean) => {
    type Measured = { measure: TextOp; versions: TextOp[]; size: number; ext: Node['ext'] };
    const candidate = new Map<Node, Measured>();
    const batch: { op: TextOp; guidedBoard?: boolean }[] = [];
    for (const node of nodes) {
      const preferredSize =
        node.role === 'title'
          ? node.group.lines.length > 6
            ? 52
            : node.group.lines.length === 2
              ? 56
              : 48
          : node.role === 'result'
            ? 50
            : node.role === 'note'
              ? 38
              : 46;
      const size = larger ? preferredSize : node.size;
      const measure = { ...node.measure, size } as TextOp;
      const versions = node.versions.map((version) => ({ ...version.measure!, size }) as TextOp);
      candidate.set(node, { measure, versions, size, ext: node.ext });
      if (larger) {
        batch.push(
          { op: measure, guidedBoard: true },
          ...versions.map((op) => ({ op, guidedBoard: true })),
        );
      } else {
        // Keep the already measured objects, including the cache attached to them.
        candidate.set(node, {
          measure: node.measure as TextOp,
          versions: node.versions.map((v) => v.measure!),
          size,
          ext: node.ext,
        });
      }
    }
    const aligned = new Map<Node, { lhs: Equation; above: Equation; own: Equation }>();
    for (const [node, probe] of probes) {
      if (!larger) {
        aligned.set(node, probe);
        continue;
      }
      const aboveSize = candidate.get(node.line.follows!)!.size;
      const lhs = { ...probe.lhs, size: aboveSize };
      const above = { ...probe.above, size: aboveSize };
      const own = { ...probe.own, size: candidate.get(node)!.size };
      aligned.set(node, { lhs, above, own });
      batch.push({ op: lhs }, { op: above }, { op: own });
    }
    if (batch.length) await measureAll(batch);
    for (const data of candidate.values()) {
      const extents = [data.measure, ...data.versions].map(extentOf);
      data.ext = {
        l: Math.min(...extents.map((extent) => extent.l)),
        r: Math.max(...extents.map((extent) => extent.r)),
        h: Math.max(...extents.map((extent) => extent.h)),
      };
    }
    const rowOffsets = new Map<Node, number>();
    const measuredGroups = groups.map((group) =>
      group.lines.map((line, i): GuidedPageRow<Line> => {
        // The existing row planner established the reading order of math and prose.
        const members = elementsOf(line).sort((a, b) => a.x! - b.x!);
        let rowWidth = 0;
        let rowHeight = 0;
        for (const [index, member] of members.entries()) {
          if (index) rowWidth += member.math && members[index - 1]!.math ? peerGap : LAYOUT.sideGap;
          rowOffsets.set(member, rowWidth);
          const { ext } = candidate.get(member)!;
          rowWidth += ext.r - ext.l;
          rowHeight = Math.max(rowHeight, ext.h);
        }
        const lead = line.lead;
        const probe = aligned.get(lead);
        const followed = line.follows;
        const lhs = probe && boardMeasurement(probe.lhs);
        const above = probe && boardMeasurement(probe.above);
        const own = probe && boardMeasurement(probe.own);
        const align =
          followed && lhs && above && own && rowOffsets.has(followed)
            ? {
                row: followed.line,
                offset:
                  rowOffsets.get(followed)! -
                  candidate.get(followed)!.ext.l +
                  lhs.width -
                  (above.width + own.width) / 2 -
                  rowOffsets.get(lead)! +
                  candidate.get(lead)!.ext.l,
              }
            : undefined;
        return {
          row: line,
          width: rowWidth,
          height: rowHeight,
          role: lead.role,
          math: lead.math,
          single: members.length === 1,
          gapBefore: i ? rowSpacing(group.lines[i - 1]!, line) : 0,
          align,
        };
      }),
    );
    const firstTop = Number.isFinite(priorBottom)
      ? Math.max(0, Math.ceil(priorBottom + LAYOUT.episodeGap))
      : 0;
    const plan = arrangeGuidedPages(measuredGroups, firstTop);
    if (!plan) return;
    for (const [node, data] of candidate) {
      node.measure = data.measure;
      node.size = data.size;
      node.ext = data.ext;
      node.versions.forEach((version, i) => {
        version.measure = data.versions[i]!;
      });
    }
    for (const { row: line, left, top } of plan.positions) {
      for (const node of elementsOf(line)) node.x = left + rowOffsets.get(node)!;
      place(line, Math.round(top), 0);
    }
    return plan;
  };
  const organized = canOrganize ? ((await organize(true)) ?? (await organize(false))) : undefined;
  if (organized && record(root.program)) root.program.guidedViewTops = organized.tops;

  const placeBoardLine = (line: Line, at: number, previous?: Line) => {
    let bottom = at;
    const lead = line.lead;
    const target = lead.relation === 'below' ? lead.targetElement?.node : undefined;
    // A line under a moved element moves with it, inside the margins.
    let xs = 0;
    if (target) {
      const moved = movesBetween(target.element, target.t, lead.t);
      xs = target.ax! + target.ext.l - target.x! + moved.x;
      const nodesHere = [line, ...line.spill].flatMap(elementsOf);
      const lo = Math.min(...nodesHere.map((n) => n.x!));
      const hi = Math.max(...nodesHere.map((n) => n.x! + width(n)));
      if (hi + xs > line.group.right) xs = line.group.right - hi;
      if (lo + xs < line.group.left) xs = line.group.left - lo;
    }
    for (const current of [line, ...line.spill]) {
      let top = bottom;
      if (previous) top += rowSpacing(previous, current);
      if (current === line && line.group.anchor && line.group.lines[0] === line)
        top = Math.max(top, line.group.anchor.bottom + LAYOUT.rowGap);
      if (current === line && lead.targetElement && lead.relation === 'below') {
        const now = segmentAt(lead.targetElement, lead.t)?.box;
        if (now) top = Math.max(top, now.y + now.height + LAYOUT.rowGap);
      }
      bottom = settleLine(current, top, xs, known);
      previous = current;
      for (const node of elementsOf(current)) known.push(node.element);
    }
    return { bottom, previous };
  };
  let previous: Line | undefined;

  const completedComparisons = new Set<Comparison>();
  for (const line of organized ? [] : lineOrder) {
    if (line.group.container) continue;
    const comparison = line.group.comparison;
    if (!comparison) {
      ({ bottom: cursor, previous } = placeBoardLine(line, cursor, previous));
      continue;
    }
    if (completedComparisons.has(comparison)) continue;
    completedComparisons.add(comparison);
    const start = cursor + (previous ? LAYOUT.groupGap : 0);
    let deepest = start;
    for (const group of comparison.groups) {
      let groupCursor = comparison.sideBySide ? start : deepest;
      let last: Line | undefined;
      if (!comparison.sideBySide && group !== comparison.groups[0]) groupCursor += LAYOUT.groupGap;
      for (const member of group.lines)
        ({ bottom: groupCursor, previous: last } = placeBoardLine(member, groupCursor, last));
      deepest = Math.max(deepest, groupCursor);
      previous = last;
    }
    cursor = deepest;
  }

  return complete();
}

const planError = (path: string, reason: keyof typeof BOARD_PLAN_REASONS) =>
  new WhiteboardWriterError('WHITEBOARD_WRITER_INVALID_PROGRAM', path, BOARD_PLAN_REASONS[reason]);
const failPlan = (path: string, reason: keyof typeof BOARD_PLAN_REASONS): never => {
  throw planError(path, reason);
};

/** The reply with its coordinate drawings brought into a narrower board. */
function narrowDrawings(raw: string, width: number): string {
  const root = parse(raw);
  if (!root) return raw;
  const rows = paintOrder(root).map(({ row }) => row);
  const drawn = rows.filter((row) => FIGURES.has(String(row.op)) && !isPlaced(row));
  if (!drawn.length) return raw;
  const ids = new Set(drawn.map(({ id }) => id));
  const labels = rows.filter(
    (row) => (row.op === 'write' || row.op === 'equation') && !isPlaced(row),
  );
  const moves = rows.filter(
    (row) => row.op === 'transform' && row.kind === 'geometric' && ids.has(row.target),
  );
  scaleAuthoredDrawings([...drawn, ...labels, ...moves], width / BOARD_WIDTH, leastSize(width));
  return JSON.stringify(root);
}
/** The reply with every drawing label at a readable size. Unchanged when all of them are. */
function readableLabels(raw: string): string {
  const root = parse(raw);
  const least = leastSize(BOARD_WIDTH);
  const small = (root ? paintOrder(root) : []).filter(
    ({ row }) =>
      (row.op === 'write' || row.op === 'equation') &&
      !isPlaced(row) &&
      typeof row.size === 'number' &&
      row.size >= LAYOUT.label.min &&
      row.size < least,
  );
  for (const { row } of small) row.size = least;
  return small.length ? JSON.stringify(root) : raw;
}

/**
 * The tables that one of the board widths has no room for as they are. They are drawn as a grid
 * on every width, so all widths have the same ink.
 */
async function wideTableIds(rows: { row: Row }[], text: (value: string) => string) {
  const narrow = BOARD_SIZES.at(-1)!.width;
  const tables = rows.flatMap(({ row }) => {
    const cells = row.rows;
    const plain =
      row.op === 'table' &&
      typeof row.id === 'string' &&
      Array.isArray(cells) &&
      cells.every((line) => Array.isArray(line) && line.every((cell) => typeof cell === 'string'));
    if (!plain) return [];
    const op: TextOp = {
      op: 'table',
      id: row.id as string,
      x: 0,
      y: 0,
      size: leastSize(narrow),
      rows: (cells as string[][]).map((line) => line.map(text)),
    };
    return op.rows.length && op.rows[0]!.length ? [op] : [];
  });
  if (tables.length)
    await measureBoardInk(
      tables.map((op) => ({ op, guidedBoard: true })),
      true,
    );
  return new Set<unknown>(
    tables
      .filter((op) => (fixedBox(op as Drawing)?.width ?? 0) > narrow - 2 * NARROW_MARGIN)
      .map(({ id }) => id),
  );
}

/** How often one line may get more room before a person looks at the board. */
const ROUTE_TRIES = 3;
/**
 * The latest line first written in the sentence of an operation: of the line itself, or of the
 * later work that ran into it. Nothing earlier may move, and a movement alone has no line.
 */
function lineOfSentence(program: WhiteboardProgram, [step, op]: BlockedMark['at']) {
  const { ops } = program.steps[step]!;
  const sentence = ops[op]!.cue?.sentenceId;
  for (let i = op; i >= 0; i--) {
    const item = ops[i]!;
    if (i < op && (!sentence || (item.cue && item.cue.sentenceId !== sentence))) return undefined;
    if (['write', 'equation', 'table', 'image'].includes(item.op) && 'id' in item) return item.id;
  }
  return undefined;
}
/**
 * The ink of the earlier episodes as one of its own, with nothing of how it came there: where it
 * stands now, and then the teacher's lines that are still on it.
 */
function priorProgram(context: BoardPlacementContext): WhiteboardProgram[] {
  const drawn = (context.predecessorBoard ?? []).filter(({ drawing }) => drawing);
  const marks = new Map(drawn.flatMap((object) => (object.marks ?? []).map((op) => [op.id, op])));
  const ops = [
    ...drawn.map(({ drawing, replacement }) => ({ ...drawing, ...replacement })),
    ...drawn.flatMap(({ id, offset }) =>
      offset && (offset.x || offset.y)
        ? [{ op: 'transform', kind: 'geometric', target: id, dx: offset.x, dy: offset.y }]
        : [],
    ),
    ...[...marks.values()].map(({ cue: _cue, ...op }) => op),
  ] as unknown as WhiteboardOp[];
  if (!ops.length) return [];
  const step = { id: 'earlier', title: '', say: '', sentences: [{ id: 'earlier', text: '' }], ops };
  const width = context.boardWidth ?? BOARD_WIDTH;
  const rooms = context.predecessorBoardAt?.rooms?.(width);
  const ids = new Set(drawn.map(({ id }) => id));
  // Each object is drawn once here, with what it says now.
  const windows = rooms?.windows.filter(({ id }) => ids.has(id));
  const tables = rooms && drawnTables(rooms.tables, ids);
  const view = (windows?.length || tables?.length) && {
    boardView: {
      v: 1,
      width,
      height: context.viewHeight ?? 900,
      tones: [],
      tops: [0],
      ...(windows?.length && { windows: windows.map((item) => ({ ...item, version: 1 })) }),
      ...(tables?.length && { tables }),
    },
  };
  return [
    {
      episodeId: 'earlier',
      title: '',
      lang: 'ar',
      penGestures: true,
      guidedBoard: true,
      ...(view || {}),
      steps: [step],
    } as unknown as WhiteboardProgram,
  ];
}
/**
 * Place one width. Where a teacher's mark and other work would touch, the line written in the
 * sentence that brings them together gets more room and that board is planned again, without
 * another call to the Writer.
 */
async function placeClear<T extends { readonly shown: WhiteboardProgram }>(
  raw: string,
  context: BoardPlacementContext,
  routes: ReturnType<typeof boardRoutes>,
  read: (placed: string) => T | undefined,
) {
  const roomier = new Map<string, number>();
  for (let round = 0; ; round++) {
    let report: BoardPlanReport | undefined;
    let stopped: WhiteboardWriterError | undefined;
    const placed = await placeBoard(raw, {
      ...context,
      roomier,
      // A discarded spacing trial must not cut the accepted layout.
      onStop: (reason) => {
        stopped = reason;
      },
      onBoardPlan: (next) => {
        report = next;
      },
    });
    const board = placed === raw ? undefined : read(placed);
    const blocked = board && (await routes.first([...priorProgram(context), board.shown]));
    const line = blocked && lineOfSentence(board.shown, blocked.at);
    if (line && round < ROUTE_TRIES) {
      roomier.set(line, (roomier.get(line) ?? 0) + LAYOUT.size.step);
      continue;
    }
    if (stopped) context.onStop?.(stopped);
    if (report) context.onBoardPlan?.(report);
    return { placed, board, blocked };
  }
}

/**
 * Resolve the relational placement of a Writer reply into the coordinate form the parser
 * reads. With `adaptive`, the same reply is also placed for every other board width, and
 * the measured view is stored beside the steps.
 */
export async function resolveBoardPlacement(
  raw: string,
  context: BoardPlacementContext,
): Promise<string> {
  if (!context.adaptive) return placeBoard(raw, context);
  const routes = boardRoutes();
  try {
    try {
      return await placeWidths(raw, context, routes);
    } catch (error) {
      if (
        !context.repairTables ||
        !(error instanceof WhiteboardWriterError) ||
        !(
          error.message === BOARD_PLAN_REASONS.cell ||
          error.message === BOARD_PLAN_REASONS.blockWidth
        )
      )
        throw error;
      // Retry only this measured failure. Every candidate must pass the entire
      // normal placement, target and route validation at every width.
      for (const count of [6, 4, 2]) {
        const copy = parse(raw);
        if (!copy || !continueGrid(paintOrder(copy), error.path, count)) continue;
        try {
          return await placeWidths(JSON.stringify(copy), context, routes);
        } catch (retry) {
          if (!(retry instanceof WhiteboardWriterError)) throw retry;
        }
      }
      throw error;
    }
  } finally {
    await routes.close();
  }
}

async function placeWidths(
  raw: string,
  context: BoardPlacementContext,
  routes: ReturnType<typeof boardRoutes>,
): Promise<string> {
  const [main, ...others] = BOARD_SIZES;
  const placeMain = (reply: string) =>
    placeClear(
      reply,
      { ...context, boardWidth: main.width, viewHeight: main.height },
      routes,
      (text) => {
        const root = parse(text);
        const shown = record(root?.program)
          ? (root.program as unknown as WhiteboardProgram)
          : undefined;
        return root && shown?.boardView && !shown.boardLayouts ? { root, shown } : undefined;
      },
    );
  const reply = readableLabels(raw);
  const { placed, board, blocked } = await placeMain(reply).catch(async (error: unknown) => {
    // A larger label is the plan's own doing. When the reply passes as it was written, there is
    // nothing the Writer could do better.
    if (reply === raw || isBoardPlanFailure(error)) throw error;
    await placeMain(raw);
    return failPlan((error as WhiteboardWriterError).path, 'label');
  });
  // A replayed checkpoint keeps the placement it was accepted with.
  if (!board) return placed;
  if (blocked) {
    const mark = paintOrder(parse(raw)!).find(({ row }) => row.id === blocked.id);
    failPlan(mark?.path ?? '/program', 'route');
  }
  const { root, shown: program } = board;
  const layouts: WhiteboardBoardLayout[] = [];
  for (const size of others) {
    const prior = context.predecessorBoard?.length
      ? context.predecessorBoardAt?.(size.width)
      : context.predecessorBoard;
    // Earlier ink without a place at this width keeps the whole board at its main width.
    if (context.predecessorBoard?.length && !prior) {
      context.onBoardPlan?.({ width: size.width, clusters: [], fallback: 'earlier board' });
      continue;
    }
    // An upright phone has no other board to go to, so this one holds the whole lesson.
    const last = size === others.at(-1);
    let stopped: WhiteboardWriterError | undefined;
    const { board: narrow, blocked } = await placeClear(
      narrowDrawings(reply, size.width),
      {
        ...context,
        predecessorBoard: prior,
        boardWidth: size.width,
        viewHeight: size.height,
        onStop: (reason) => {
          stopped = reason;
        },
      },
      routes,
      (text) => {
        const twin = parse(text);
        const other = twin?.program as unknown as WhiteboardProgram | undefined;
        const layout =
          other?.boardView &&
          boardLayoutFrom(program, other, {
            ...size,
            tops: other.boardView.tops,
            opens: other.boardView.opens,
            ...(other.boardView.windows && { windows: other.boardView.windows }),
            ...(other.boardView.tables && { tables: other.boardView.tables }),
            bottom: other.boardView.bottom,
          });
        if (!layout) return undefined;
        const cut = twin!.cut as [number, number] | undefined;
        const kept = cut ? cutWhiteboardLayout(program, layout, ...cut) : layout;
        const { program: shown } = boardLayoutPrefix(
          { type: 'whiteboard-episode', formatVersion: 1, program },
          kept,
        );
        return {
          kept,
          shown: whiteboardProgramAt({ ...shown, boardLayouts: [kept] }, size.width),
        };
      },
    );
    // A margin failure can leave only a prefix on a phone. Never offer that
    // prefix as a complete view. Keep the verified wider board for review.
    if (last && narrow && stopped) {
      if (!blocked && stopped.message === BOARD_PLAN_REASONS.margin) continue;
      throw stopped;
    }
    if (!narrow) {
      if (last) failPlan('/program', 'twin');
      const fallback = 'the two placements hold different operations';
      context.onBoardPlan?.({ width: size.width, clusters: [], fallback });
      continue;
    }
    if (blocked && last) {
      const mark = paintOrder(parse(raw)!).find(({ row }) => row.id === blocked.id);
      failPlan(mark?.path ?? '/program', 'route');
    }
    if (blocked) {
      const [step, op] = blocked.at;
      const fallback = `/program/steps/${step}/ops/${op}: ${BOARD_PLAN_REASONS.route}`;
      context.onBoardPlan?.({ width: size.width, clusters: [], fallback });
    }
    layouts.push(blocked ? cutWhiteboardLayout(program, narrow.kept, ...blocked.at) : narrow.kept);
  }
  if (layouts.length) program.boardLayouts = layouts;
  return JSON.stringify(root);
}

/** Whether a container's growth reaches ink that its drawn box did not already touch. */
/** Since when the grown part of a frame covers this. */
function grewInto(container: Element, other: Element): number | undefined {
  const original = container.original;
  if (!original) return undefined;
  for (const a of container.segments ?? [])
    for (const b of other.segments ?? []) {
      if (!together(a, b) || !overlaps(a.box, b.box, -1)) continue;
      if (!overlaps({ ...a.box, height: original.height }, b.box, -1))
        return Math.max(a.from, b.from);
    }
  return undefined;
}

function spillLine(node: Node, group: Group): Line {
  return { lead: node, group, mathPeers: [], right: [], left: [], rel: 0, spill: [] };
}
