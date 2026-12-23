import {
  walkWhiteboardContent,
  whiteboardCueOrderViolations,
  whiteboardEpisodeIssues,
  type BoardBox,
  type WhiteboardBoardTable,
  type WhiteboardBoardWindow,
  type WhiteboardEpisodeContent,
  type WhiteboardOp,
  type WhiteboardRegion,
  type WhiteboardWidgetOp,
} from '@openmaic/dsl';

import { SVGPathData } from 'svg-pathdata';

import { getSvgPathRange, parseSvgPath } from '@/lib/export/svg-path-parser';
import { MIN_OVERLAP_AREA_PX } from '@/lib/server/teaching-package/agent-read/layout';
import { MATERIAL_OVERLAP_PX } from '@/lib/server/teaching-package/visual-validation/board-layout';
import { strictTexError } from '@/lib/server/teaching-package/visual-validation/tex-check';
import { WHITEBOARD_CHECKER_CODES as CODE, type WhiteboardCheckerCode } from './checker-codes';
import { createFrameMoveTracker } from './frame-moves';
import { gestureIds } from './pen-members';
import { GUIDED_PAGE_HEIGHT } from './guided-page-layout';
import { boardContentAt, boardWidthShared, moveBoardLayout, moveBoardTables } from './board-view';

const BOARD_WIDTH = 1600;
const PATH_COMMANDS = new Set(['M', 'L', 'H', 'V', 'C', 'Q', 'A', 'Z']);

export interface WhiteboardCheckerFinding {
  code: WhiteboardCheckerCode;
  severity: 'error' | 'warning';
  episodeId: string | null;
  path: string;
  message: string;
  objectIds?: readonly string[];
}

export interface WhiteboardCheckerResult {
  verdict: 'pass' | 'fail';
  findings: WhiteboardCheckerFinding[];
}

type Report = (
  code: WhiteboardCheckerCode,
  message: string,
  objectIds?: readonly string[],
  severity?: WhiteboardCheckerFinding['severity'],
) => void;

type Drawing = Exclude<Extract<WhiteboardOp, { id: string }>, { op: 'mark' }>;
/** The width of the board being checked, when it is not the usual one. */
const boardWidths = new WeakMap<ReadonlyMap<string, LiveObject>, number>();
/** Equations that are wider than their room move inside it, so their ink never leaves it. */
const boardWindows = new WeakMap<WhiteboardOp, WhiteboardBoardWindow>();
/** The ink of a wide table moves inside this room, so it never leaves it either. */
const tableRooms = new WeakMap<WhiteboardOp, NonNullable<WhiteboardBoardTable['room']>>();
/** The part of a box that stands in its room at rest. */
function inRoom(box: BoardBox, op: WhiteboardOp): BoardBox {
  const room = tableRooms.get(op);
  if (!room) return box;
  const x = Math.min(room.left + room.width, Math.max(room.left, box.x));
  const end = Math.min(room.left + room.width, Math.max(room.left, box.x + box.width));
  return { ...box, x, width: end - x };
}
const attachedMarks = new WeakMap<Map<string, LiveObject>, Map<string, string[]>>();
type TextDrawing = Extract<Drawing, { op: 'write' | 'equation' | 'table' }>;

interface Footprint {
  box: BoardBox;
  /** Text/table estimates may flag layout but never prove regional erasure. */
  estimated: boolean;
}

interface LiveObject {
  op: Drawing;
  footprint?: Footprint;
  uncertain?: boolean;
  dx?: number;
  dy?: number;
}

const WIDGET_SCHEMA = {
  'supply-demand': {
    show: ['axes', 'demand', 'supply', 'equilibrium', 'readout'],
    interactive: ['curves', 'none'],
    ask: ['equilibrium', null],
    expect: { price: ['up', 'down', 'same'], quantity: ['up', 'down', 'same'] },
  },
  seasons: {
    show: ['orbit', 'labels', 'zoom', 'readout', 'note'],
    interactive: ['earth', 'none'],
    ask: ['north-summer', 'south-summer', null],
    expect: {
      north: ['summer', 'winter', 'spring', 'autumn'],
      sun_overhead: ['north', 'south', 'equator'],
    },
  },
} as const;

export function widgetParameterError(op: WhiteboardWidgetOp): string | undefined {
  const schema = WIDGET_SCHEMA[op.kind];
  const accepts = (values: readonly unknown[], value: unknown) => values.includes(value);
  for (const [name, value] of Object.entries(op.params ?? {})) {
    switch (name) {
      case 'show':
        if (Array.isArray(value) && value.every((item) => accepts(schema.show, item))) continue;
        break;
      case 'interactive':
        if (accepts(schema.interactive, value)) continue;
        break;
      case 'ask':
        if (accepts(schema.ask, value)) continue;
        break;
      case 'demandShift':
      case 'supplyShift':
        if (
          op.kind === 'supply-demand' &&
          typeof value === 'number' &&
          Number.isFinite(value) &&
          value >= -3 &&
          value <= 3
        )
          continue;
        break;
      case 'position':
        if (
          op.kind === 'seasons' &&
          accepts(['winter-solstice', 'spring-equinox', 'summer-solstice', 'autumn-equinox'], value)
        )
          continue;
        break;
    }
    return `invalid ${op.kind} parameter ${JSON.stringify(name)}`;
  }
  if (op.expect !== undefined) {
    const expected = Object.entries(schema.expect);
    if (
      op.expect === null ||
      typeof op.expect !== 'object' ||
      Array.isArray(op.expect) ||
      Object.keys(op.expect).length !== expected.length ||
      expected.some(
        ([name, values]) => !Object.hasOwn(op.expect!, name) || !accepts(values, op.expect![name]),
      )
    )
      return `invalid ${op.kind} expectation fields`;
  }
  return undefined;
}

function textWidth(text: string, size: number): number {
  return Array.from(text).reduce(
    (width, char) => width + size * (/[\u3400-\u9fff]/u.test(char) ? 1 : 0.5),
    0,
  );
}

// Never trust model-provided metrics. A change to text, size or table cells
// invalidates the measurement even if the editor reused the operation object.
type Metrics = {
  width: number;
  height: number;
  /** Logical (source-order) column widths for a table at its final font size. */
  columnWidths?: readonly number[];
  // Measured relative to x=0. Reflow can change the anchor without changing the glyphs.
  spans?: Record<'start' | 'middle' | 'end', { left: number; right: number }>;
};
const measuredText = new WeakMap<TextDrawing, { key: string; size: Metrics }>();
const measurementKey = (op: TextDrawing) =>
  JSON.stringify([
    op.op,
    op.size,
    op.op === 'write' ? op.text : op.op === 'table' ? op.rows : op.latex,
  ]);

export function registerBoardMeasurement(op: TextDrawing, size: Metrics) {
  if (
    Number.isFinite(size.width) &&
    Number.isFinite(size.height) &&
    size.width > 0 &&
    size.height > 0
  )
    measuredText.set(op, { key: measurementKey(op), size });
}

export function boardMeasurement(op: TextDrawing) {
  const cached = measuredText.get(op);
  return cached && cached.key === measurementKey(op) ? cached.size : undefined;
}

type Replacement = Extract<WhiteboardOp, { op: 'transform' }>;
const measuredReplacements = new WeakMap<Replacement, { key: string; size: Metrics }>();

/** Measurement of a guided semantic replacement, made with its actual target size. */
export function registerBoardReplacementMeasurement(op: Replacement, replacement: TextDrawing) {
  const size = boardMeasurement(replacement);
  if (size) measuredReplacements.set(op, { key: measurementKey(replacement), size });
}

export function boardReplacementMeasurement(op: Replacement, replacement: TextDrawing) {
  const cached = measuredReplacements.get(op);
  return cached && cached.key === measurementKey(replacement) ? cached.size : undefined;
}

function textFootprint(op: TextDrawing): BoardBox {
  const measured = boardMeasurement(op);
  if (measured) {
    const anchor = op.op === 'table' ? 'start' : op.anchor;
    const span = measured.spans?.[anchor ?? 'start'];
    if (span)
      return {
        x: op.x + span.left,
        y: op.y,
        width: span.right - span.left,
        height: measured.height,
      };
    const offset = anchor === 'middle' ? measured.width / 2 : anchor === 'end' ? measured.width : 0;
    return { x: op.x - offset, y: op.y, ...measured };
  }
  const size = op.size ?? (op.op === 'table' ? 32 : 40);
  if (op.op === 'table') {
    const widths = op.rows[0]!.map((_value, column) =>
      op.rows.reduce(
        (width, row) => Math.max(width, textWidth(row[column]!, size) + size),
        size * 2,
      ),
    );
    return {
      x: op.x,
      y: op.y,
      width: widths.reduce((sum, width) => sum + width, 0),
      height: size * 1.65 * op.rows.length,
    };
  }
  const lines = (op.op === 'write' ? op.text : op.latex).split('\n');
  const width = lines.reduce((max, line) => Math.max(max, textWidth(line, size)), 0);
  const anchorOffset = op.anchor === 'end' ? width : op.anchor === 'middle' ? width / 2 : 0;
  const height = size * 1.3 * lines.length;
  return { x: op.x - anchorOffset, y: op.y, width, height };
}

function pathFootprint(d: string): BoardBox | undefined {
  try {
    const commands = parseSvgPath(d);
    if (
      commands[0]?.type !== 'M' ||
      d.includes('z') ||
      commands.some(
        (command) =>
          !PATH_COMMANDS.has(command.type) || ('relative' in command && command.relative),
      ) ||
      !commands.some(({ type }) => type !== 'M' && type !== 'Z')
    )
      return undefined;

    const { minX, minY, maxX, maxY } = getSvgPathRange(d);
    if (!(maxX > minX || maxY > minY)) return undefined;
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  } catch {
    return undefined;
  }
}

function isTextDrawing(op: Drawing): op is TextDrawing {
  return op.op === 'write' || op.op === 'equation' || op.op === 'table';
}

function declaredFootprint(op: Drawing, report: Report): Footprint | undefined {
  let box: BoardBox;
  const window = boardWindows.get(op);
  switch (op.op) {
    case 'write':
    case 'equation':
    case 'table':
      return {
        box: inRoom(
          { ...textFootprint(op), ...(window && { x: window.left, width: window.width }) },
          op,
        ),
        estimated: true,
      };
    case 'line':
      if (op.x1 === op.x2 && op.y1 === op.y2) {
        report(CODE.GEOMETRY_INVALID, 'line endpoints must differ', [op.id]);
        return undefined;
      }
      box = {
        x: Math.min(op.x1, op.x2),
        y: Math.min(op.y1, op.y2),
        width: Math.abs(op.x2 - op.x1),
        height: Math.abs(op.y2 - op.y1),
      };
      break;
    case 'rect':
    case 'image':
      if (op.w <= 0 || op.h <= 0) {
        report(CODE.GEOMETRY_INVALID, 'width and height must be positive', [op.id]);
        return undefined;
      }
      box = { x: op.x, y: op.y, width: op.w, height: op.h };
      break;
    case 'ellipse': {
      if (op.rx <= 0 || op.ry <= 0 || (op.rotate !== undefined && !Number.isFinite(op.rotate))) {
        report(CODE.GEOMETRY_INVALID, 'ellipse needs positive radii and finite rotation', [op.id]);
        return undefined;
      }
      const angle = (((op.rotate ?? 0) % 360) * Math.PI) / 180;
      const dx = Math.hypot(op.rx * Math.cos(angle), op.ry * Math.sin(angle));
      const dy = Math.hypot(op.rx * Math.sin(angle), op.ry * Math.cos(angle));
      box = { x: op.cx - dx, y: op.cy - dy, width: 2 * dx, height: 2 * dy };
      break;
    }
    case 'path': {
      const parsed = pathFootprint(op.d);
      if (!parsed) {
        report(CODE.PATH_INVALID, 'path must draw with the supported absolute SVG commands', [
          op.id,
        ]);
        return undefined;
      }
      box = parsed;
      break;
    }
    default:
      // Connectors and widget expansion use rendered geometry.
      return undefined;
  }
  return { box: inRoom(box, op), estimated: false };
}

function reportFootprint(
  object: LiveObject,
  live: ReadonlyMap<string, LiveObject>,
  report: Report,
) {
  const { op, footprint } = object;
  if (!footprint) return;
  const { box, estimated } = footprint;
  const { x, y, width, height } = box;
  const boardWidth = boardWidths.get(live) ?? BOARD_WIDTH;
  if (![x, y, width, height, x + width, y + height].every(Number.isFinite)) {
    report(CODE.GEOMETRY_INVALID, 'drawing extent must be finite', [op.id]);
    return;
  }
  if (x < 0 || y < 0 || x + width > boardWidth) {
    report(
      CODE.OUT_OF_BOUNDS,
      'drawing extends beyond the board width or above its origin',
      [op.id],
      estimated ? 'warning' : 'error',
    );
  }
  if (isTextDrawing(op)) {
    const anchorX = tableRooms.has(op) ? x : op.x + (object.dx ?? 0);
    const anchorY = op.y + (object.dy ?? 0);
    if (anchorX < 0 || anchorX > boardWidth || anchorY < 0) {
      report(CODE.OUT_OF_BOUNDS, 'declared text anchor is outside the board', [op.id]);
    }
    for (const other of live.values()) {
      if (
        !other.uncertain &&
        other.footprint &&
        other.op.op === 'rect' &&
        !other.op.fill &&
        !other.op.groupId &&
        other.op.w >= 480 &&
        op.op === 'write' &&
        !op.groupId &&
        op.anchor === 'middle' &&
        Math.abs(op.x - other.op.x - other.op.w / 2) <= 2 &&
        op.y >= other.op.y &&
        op.y < other.op.y + other.op.h &&
        (x < other.op.x ||
          x + width > other.op.x + other.op.w ||
          y + height > other.op.y + other.op.h ||
          y < other.op.y)
      ) {
        report(
          CODE.LAYOUT_OVERLAP,
          'centered text crosses its frame',
          [other.op.id, op.id],
          'warning',
        );
      }
      if (other.uncertain || other.op.id === op.id || !other.footprint || !isTextDrawing(other.op))
        continue;
      const prior = other.footprint.box;
      const dx = Math.min(x + width, prior.x + prior.width) - Math.max(x, prior.x);
      const dy = Math.min(y + height, prior.y + prior.height) - Math.max(y, prior.y);
      if (
        dx >= MATERIAL_OVERLAP_PX.x &&
        dy >= MATERIAL_OVERLAP_PX.y &&
        dx * dy > MIN_OVERLAP_AREA_PX
      ) {
        report(
          CODE.LAYOUT_OVERLAP,
          'declared text placement may overlap another drawing',
          [other.op.id, op.id],
          'warning',
        );
      }
    }
  }
}

function liveReference(
  id: string,
  live: ReadonlyMap<string, LiveObject>,
  report: Report,
): LiveObject | undefined {
  const object = live.get(id);
  if (!object || object.op.op === 'widget') {
    report(CODE.REFERENCE_NOT_LIVE, 'reference does not name a live target for this operation', [
      id,
    ]);
    return undefined;
  }
  if (object.uncertain) {
    report(CODE.REFERENCE_UNVERIFIABLE, 'regional erasure left this target’s liveness unverified', [
      id,
    ]);
    return undefined;
  }
  return object;
}

function eraseRegion(
  region: WhiteboardRegion,
  live: Map<string, LiveObject>,
  removed: Set<string>,
  uncertain: Set<string>,
  report: Report,
): void {
  const right = region.x + region.w;
  const bottom = region.y + region.h;
  if (region.w <= 0 || region.h <= 0 || !Number.isFinite(right) || !Number.isFinite(bottom)) {
    report(CODE.GEOMETRY_INVALID, 'erase region needs positive dimensions and finite extent');
    return;
  }
  for (const [id, { footprint }] of live) {
    if (!footprint || footprint.estimated) {
      uncertain.add(id);
      continue;
    }
    const { x, y, width, height } = footprint.box;
    const cx = x + width / 2;
    const cy = y + height / 2;
    if (cx >= region.x && cx <= right && cy >= region.y && cy <= bottom) removed.add(id);
  }
}

function erase(
  op: Extract<WhiteboardOp, { op: 'erase' }>,
  live: Map<string, LiveObject>,
  report: Report,
) {
  if ('all' in op) {
    if (op.all !== true) {
      report(CODE.GEOMETRY_INVALID, 'erase all must be true');
      return;
    }
    live.clear();
    return;
  }

  const removed = new Set<string>();
  const uncertain = new Set<string>();
  if ('ids' in op) {
    for (const id of new Set(op.ids)) {
      if (attachedMarks.get(live)?.delete(id)) continue;
      if (liveReference(id, live, report)) removed.add(id);
    }
  } else {
    eraseRegion(op.region, live, removed, uncertain, report);
  }

  // Runtime connectors only name earlier drawings. One authored pass
  // propagates the erasure or uncertainty to every dependent connector.
  for (const [id, { op: drawing }] of live) {
    if (drawing.op !== 'connector') continue;
    if (removed.has(drawing.from) || removed.has(drawing.to)) removed.add(id);
    else if (uncertain.has(drawing.from) || uncertain.has(drawing.to)) uncertain.add(id);
  }
  for (const [mark, ids] of attachedMarks.get(live) ?? [])
    if (ids.some((id) => removed.has(id)))
      report(CODE.REFERENCE_UNVERIFIABLE, 'Erase a persistent mark before erasing its target', [
        mark,
      ]);
  for (const id of removed) live.delete(id);
  for (const id of uncertain) {
    const object = live.get(id);
    if (object) live.set(id, { ...object, uncertain: true });
  }
}

function transform(
  op: Extract<WhiteboardOp, { op: 'transform' }>,
  live: Map<string, LiveObject>,
  report: Report,
) {
  const target = liveReference(op.target, live, report);
  if (!target) return;
  if (op.latex !== undefined && strictTexError(op.latex) === 'TEX_PARSE_ERROR') {
    report(CODE.EQUATION_SYNTAX, 'the replacement equation cannot be parsed', [op.target]);
    return;
  }
  if (op.kind === 'geometric') {
    const dx = op.dx ?? 0;
    const dy = op.dy ?? 0;
    const moved = { ...target, dx: (target.dx ?? 0) + dx, dy: (target.dy ?? 0) + dy };
    if (!Number.isFinite(moved.dx) || !Number.isFinite(moved.dy)) {
      report(CODE.GEOMETRY_INVALID, 'cumulative transform offsets must be finite', [op.target]);
      return;
    }
    if (target.footprint) {
      const { box } = target.footprint;
      moved.footprint = { ...target.footprint, box: { ...box, x: box.x + dx, y: box.y + dy } };
    }
    reportFootprint(moved, live, report);
    live.set(op.target, moved);
    return;
  }

  const position = {
    id: op.target,
    x: ('x' in target.op ? target.op.x + (target.dx ?? 0) : target.footprint?.box.x) ?? 0,
    y: ('y' in target.op ? target.op.y + (target.dy ?? 0) : target.footprint?.box.y) ?? 0,
    ...('size' in target.op ? { size: target.op.size } : {}),
    ...('anchor' in target.op ? { anchor: target.op.anchor } : {}),
  };
  const replacement: TextDrawing =
    op.latex !== undefined
      ? { ...position, op: 'equation', latex: op.latex }
      : { ...position, op: 'write', text: op.text! };
  const window = boardWindows.get(op);
  if (window) boardWindows.set(replacement, window);
  const room = tableRooms.get(target.op);
  if (room) tableRooms.set(replacement, room);
  const measurement = boardReplacementMeasurement(op, replacement);
  if (measurement) registerBoardMeasurement(replacement, measurement);
  const updated = {
    op: replacement,
    ...('x' in target.op || target.footprint
      ? { footprint: declaredFootprint(replacement, report) }
      : {}),
  };
  reportFootprint(updated, live, report);
  live.set(op.target, updated);
}

function applyOp(
  op: WhiteboardOp,
  live: Map<string, LiveObject>,
  widgets: Map<string, WhiteboardWidgetOp>,
  report: Report,
): void {
  if (op.op === 'mark' || (op.op === 'laser' && op.part)) {
    const ids = gestureIds(op);
    for (const id of ids) liveReference(id, live, report);
    if (op.op === 'mark') {
      const marks = attachedMarks.get(live) ?? new Map<string, string[]>();
      if (live.has(op.id) || marks.has(op.id))
        report(CODE.DUPLICATE_OBJECT_ID, 'A mark needs a unique id', [op.id]);
      if (op.persistence === 'persistent') marks.set(op.id, ids);
      attachedMarks.set(live, marks);
    }
    return;
  }
  if (op.op === 'erase' && 'all' in op) attachedMarks.delete(live);
  if (op.op === 'refer') {
    for (const id of new Set(op.ids)) liveReference(id, live, report);
    return;
  }
  if (op.op === 'spotlight' || op.op === 'laser') {
    liveReference(op.target, live, report);
    return;
  }
  if (op.op === 'erase') return erase(op, live, report);
  if (op.op === 'transform') return transform(op, live, report);

  if (!op.id.trim()) {
    report(CODE.OBJECT_ID_INVALID, 'drawing ID must not be blank', [op.id]);
    return;
  }
  const prior = live.get(op.id);
  const previousWidget = widgets.get(op.id);
  const isSameWidget = op.op === 'widget' && previousWidget?.kind === op.kind;
  if (prior?.uncertain && !isSameWidget) {
    report(CODE.REFERENCE_UNVERIFIABLE, 'regional erasure left this ID’s availability unverified', [
      op.id,
    ]);
    return;
  }
  if ((prior || previousWidget) && !isSameWidget) {
    report(
      CODE.DUPLICATE_OBJECT_ID,
      'drawing ID already belongs to a live object or retained widget',
      [op.id],
    );
    return;
  }
  if (
    [...widgets.keys()].some((id) => op.id.startsWith(`${id}.`)) ||
    (op.op === 'widget' && [...live.keys()].some((id) => id.startsWith(`${op.id}.`)))
  ) {
    report(CODE.DUPLICATE_OBJECT_ID, 'drawing ID overlaps the runtime widget child namespace', [
      op.id,
    ]);
    return;
  }

  if (op.op === 'widget') {
    const problem = widgetParameterError(op);
    if (problem) {
      report(CODE.WIDGET_INVALID, problem, [op.id]);
      return;
    }
    const updated = { ...op, params: { ...previousWidget?.params, ...op.params } };
    widgets.set(op.id, updated);
    live.set(op.id, { op: updated });
    return;
  }
  if (op.op === 'connector') {
    const from = liveReference(op.from, live, report);
    const to = liveReference(op.to, live, report);
    if (!from || !to) return;
  }
  if (op.op === 'equation' && strictTexError(op.latex) === 'TEX_PARSE_ERROR') {
    report(CODE.EQUATION_SYNTAX, 'the equation cannot be parsed', [op.id]);
    return;
  }

  const footprint = declaredFootprint(op, report);
  const drawing = { op, footprint };
  reportFootprint(drawing, live, report);
  if (footprint || op.op === 'connector') live.set(op.id, drawing);
}

function widenPaint(box: BoardBox, x: number, y = x): BoardBox {
  return { x: box.x - x, y: box.y - y, width: box.width + 2 * x, height: box.height + 2 * y };
}

function strokeReach(width: number, arrow: unknown): number {
  // Painted rounded caps extend half the stroke width. The runtime arrow
  // extends another 16 + 2.2 stroke widths in an arbitrary direction.
  return width / 2 + (arrow ? 16 + 2.2 * width : 0);
}

function supportedPaintText(value: string): boolean {
  // The bundled Arabic and ordinary Latin typefaces are bounded generously.
  // Other scripts or stacked combining marks can require unfamiliar fallback metrics.
  return /^[ -~\n\u0600-\u06ff\u00a0-\u00ff×÷−–—…]+$/u.test(value) && !/\p{M}{3}/u.test(value);
}

function conservativeTextPaint(object: LiveObject & { op: TextDrawing }): BoardBox | null {
  const { op, dx = 0, dy = 0 } = object;
  const size = op.size ?? (op.op === 'table' ? 32 : 40);
  if (!Number.isFinite(size) || size <= 0) return null;
  const x = op.x + dx;
  const y = op.y + dy;
  if (op.op === 'table') {
    if (
      op.rows.some((row) =>
        row.some((cell) => cell.includes('\n') || (cell !== '' && !supportedPaintText(cell))),
      )
    )
      return null;
    const width = op.rows[0]!.reduce((sum, _, column) => {
      const characters = op.rows.reduce(
        (largest, row) => Math.max(largest, Array.from(row[column]!).length),
        0,
      );
      return sum + size * Math.max(2, 2 * characters + 1);
    }, 0);
    // The table renderer uses 1.65 em per row. Include ink spilling past cell baselines
    // and rounded border caps, even when a cell is bold or contains a right-to-left word.
    return widenPaint({ x, y, width, height: size * 1.65 * op.rows.length }, 2 * size);
  }
  if (op.op === 'equation') {
    // A bounded subset of inline MathML has no author-controlled lengths or
    // multiline environments. Reserve extra height for each script, fraction,
    // and root. Complex commands stay unproven and keep the existing refusal.
    const operators = /\\(?:frac|dfrac|tfrac|sqrt)(?![A-Za-z])|[_^]/gu;
    const extraRows = Array.from(op.latex.matchAll(operators)).length;
    const simple = op.latex.replace(
      /\\(?:frac|dfrac|tfrac|sqrt|times|cdot|div|pm|le|leq|ge|geq|ne|neq|approx|pi|theta|alpha|beta|infty)(?![A-Za-z])/gu,
      '',
    );
    if (!/^[A-Za-z0-9 =+\-*/.,:(){}\[\]^_<>|]*$/u.test(simple)) return null;
    // SVG foreignObject anchors at its measured top. Use both horizontal directions
    // so middle and end anchoring are covered as well.
    const reach = 3 * size * Math.max(1, op.latex.length);
    return { x: x - reach, y, width: 2 * reach, height: size * (3 + 3 * extraRows) };
  }
  if (!supportedPaintText(op.text)) return null;
  const lines = op.text.split('\n');
  const longest = lines.reduce((max, line) => Math.max(max, Array.from(line).length), 0);
  const reach = size * (2 * longest + 1);
  // The baseline starts at .82 em and advances 1.3 em per line. The envelope
  // includes font overhangs and underlines in either writing direction.
  return {
    x: x - reach,
    y: y - 2 * size,
    width: 2 * reach,
    height: size * (4 + 1.3 * (lines.length - 1)) + 4,
  };
}

function conservativePaintBounds(
  object: LiveObject,
  known: ReadonlyMap<string, BoardBox>,
): BoardBox | null {
  const { op, footprint, uncertain } = object;
  if (uncertain) return null;
  if (isTextDrawing(op)) return conservativeTextPaint({ ...object, op });
  if (op.op === 'connector') {
    const from = known.get(op.from);
    const to = known.get(op.to);
    const lineWidth = op.width ?? 5;
    if (
      !from ||
      !to ||
      !Number.isFinite(lineWidth) ||
      lineWidth <= 0 ||
      (op.label && (op.label.includes('\n') || !supportedPaintText(op.label)))
    )
      return null;
    const right = Math.max(from.x + from.width, to.x + to.width);
    const routedX = Math.min(1580, right + 16);
    const x = Math.min(from.x, to.x, routedX);
    const y = Math.min(from.y, to.y);
    const width = Math.max(right, routedX) - x;
    const height = Math.max(from.y + from.height, to.y + to.height) + 16 - y;
    const stroke = strokeReach(lineWidth, op.arrow);
    // The runtime reroutes a line beside overlapping targets and paints its
    // optional 24px label just above the midpoint. Include fallback and overhang.
    return widenPaint(
      { x, y, width, height },
      8 +
        (op.label ? 48 * Array.from(op.label).length + 24 : 0) +
        stroke +
        Math.abs(object.dx ?? 0),
      (op.label ? 56 : 0) + stroke + Math.abs(object.dy ?? 0),
    );
  }
  if (!footprint || footprint.estimated) return null;
  if (op.op === 'image') return footprint.box;
  if (op.op !== 'rect' && op.op !== 'ellipse' && op.op !== 'line' && op.op !== 'path') return null;
  const width = op.width || 5;
  if (!(width > 0) || !Number.isFinite(width)) return null;
  return widenPaint(footprint.box, strokeReach(width, 'arrow' in op && op.arrow));
}

function disjointPaint(a: BoardBox, b: BoardBox): boolean {
  return a.x + a.width < b.x || b.x + b.width < a.x || a.y + a.height < b.y || b.y + b.height < a.y;
}

// Reuse the checker's ordered replay when exact edits changed the occupied
// prefix. Regional erasure, replacement text and runtime-only geometry still
// use the original conservative reservation until their bounds are proven.
function placementPrefix(episodes: readonly WhiteboardEpisodeContent[], replay: boolean) {
  const ops = episodes.flatMap(({ program }) => program.steps.flatMap((step) => step.ops));
  if (
    replay &&
    ops.some((op) => op.op === 'erase' || op.op === 'transform') &&
    !ops.some(
      (op) =>
        op.op === 'widget' ||
        op.op === 'connector' ||
        (op.op === 'erase' && 'region' in op) ||
        (op.op === 'transform' && op.kind !== 'geometric'),
    )
  ) {
    const live = new Map<string, LiveObject>();
    const widgets = new Map<string, WhiteboardWidgetOp>();
    let valid = true;
    for (const op of ops) {
      applyOp(op, live, widgets, (_code, _message, _ids, severity) => {
        if (severity !== 'warning') valid = false;
      });
      if (!valid) break;
    }
    if (valid) return [...live.values()];
  }
  return ops.flatMap((op) =>
    'id' in op && op.op !== 'mark' ? [{ op, footprint: declaredFootprint(op, () => {}) }] : [],
  );
}

/**
 * Sibling Writers cannot see one another's ink. Move a self-contained drawing
 * as a unit only when it hits an earlier sibling in this same batch. Leave
 * cross-episode connectors, erasures and unsupported drawings for review.
 * References by ID do not move the earlier drawing.
 */
export function placeIndependentEpisode(
  content: WhiteboardEpisodeContent,
  siblings: readonly WhiteboardEpisodeContent[],
): WhiteboardEpisodeContent {
  if (!siblings.length) return content;
  const occupied: BoardBox[] = [];
  const known = new Set<string>();
  for (const { op, footprint } of placementPrefix(siblings, true)) {
    known.add(op.id);
    if (footprint) occupied.push(footprint.box);
  }
  const local = new Set<string>();
  let top = Infinity;
  let collision = false;
  for (const { ops } of content.program.steps) {
    for (const op of ops) {
      if (op.op === 'mark') {
        if (gestureIds(op).some((id) => !local.has(id) && !known.has(id))) return content;
        continue;
      }
      if (op.op === 'refer') {
        if (op.ids.some((id) => !local.has(id) && !known.has(id))) return content;
      } else if (op.op === 'spotlight' || op.op === 'laser') {
        if (!local.has(op.target) && !known.has(op.target)) return content;
      } else if ('id' in op) {
        if (op.op === 'connector') {
          if (!local.has(op.from) || !local.has(op.to)) return content;
        } else {
          const footprint = declaredFootprint(op, () => {});
          if (!footprint || footprint.box.y < 0) return content;
          top = Math.min(top, footprint.box.y);
          collision ||= occupied.some((box) => !disjointPaint(box, footprint.box));
        }
        local.add(op.id);
      } else return content;
    }
  }
  if (!collision) return content;
  const bottom = occupied.reduce((max, box) => Math.max(max, box.y + box.height), 0);
  const dy = Math.ceil(bottom + 100 - top);
  return translateEpisode(content, dy);
}

export function layoutBox(op: Extract<WhiteboardOp, { id: string }>) {
  if (op.op === 'mark') return undefined;
  return declaredFootprint(op, () => {})?.box;
}

type FigurePart = Extract<Drawing, { op: 'line' | 'ellipse' | 'rect' | 'write' | 'equation' }>;

// Check each edge separately. A line crossing two sides of a rectangle may
// still lose its clearance to a third side when the pen stays the same size.
function safeFigureContact(a: FigurePart, b: FigurePart, scale: number): boolean {
  if (a.op === 'write' || a.op === 'equation' || b.op === 'write' || b.op === 'equation')
    return false;
  type Segment = [number, number, number, number];
  // Compare raw centerlines, reserving the final pen widths in those units.
  const gap =
    (strokeReach(a.width ?? 5, a.op === 'line' && a.arrow) +
      strokeReach(b.width ?? 5, b.op === 'line' && b.arrow)) /
    scale;
  // Keep endpoints which were visibly separate from the other stroke
  // separate after fitting. A crossing of centerlines alone is insufficient.
  const pen = ((a.width ?? 5) + (b.width ?? 5)) / 2;
  const closesGap = (distance: number) => distance > pen && distance * scale <= pen;
  const losesEndpoint = ([x, y, u, v]: Segment, [p, q, r, s]: Segment) => {
    const dx = r - p,
      dy = s - q;
    const distance = (px: number, py: number) => {
      const t = Math.max(0, Math.min(1, ((px - p) * dx + (py - q) * dy) / (dx * dx + dy * dy)));
      return Math.hypot(px - p - t * dx, py - q - t * dy);
    };
    return closesGap(distance(x, y)) || closesGap(distance(u, v));
  };
  const bounds = ([x, y, u, v]: Segment): BoardBox => ({
    x: Math.min(x, u),
    y: Math.min(y, v),
    width: Math.abs(u - x),
    height: Math.abs(v - y),
  });
  const edges = (op: FigurePart): Segment[] => {
    if (op.op === 'line') return [[op.x1, op.y1, op.x2, op.y2]];
    if (op.op !== 'rect') return [];
    const { x, y, w, h } = op;
    return [
      [x, y, x + w, y],
      [x + w, y, x + w, y + h],
      [x + w, y + h, x, y + h],
      [x, y + h, x, y],
    ];
  };
  const circle = a.op === 'ellipse' ? a : b.op === 'ellipse' ? b : undefined;
  if (circle) {
    const { cx, cy, rx, ry } = circle;
    const segments = edges(circle === a ? b : a);
    if (rx !== ry || !segments.length) return false;
    const reserved = widenPaint({ x: cx - rx, y: cy - ry, width: 2 * rx, height: 2 * ry }, gap);
    return segments.every((segment) => {
      if (disjointPaint(bounds(segment), reserved)) return true;
      const [x, y, u, v] = segment;
      const dx = u - x,
        dy = v - y;
      const start = Math.hypot(x - cx, y - cy);
      const end = Math.hypot(u - cx, v - cy);
      if (closesGap(Math.abs(start - rx)) || closesGap(Math.abs(end - rx))) return false;
      const t = Math.max(0, Math.min(1, ((cx - x) * dx + (cy - y) * dy) / (dx * dx + dy * dy)));
      // Preserve tangency, but don't fill the thin cap between two crossings.
      const depth = rx - Math.hypot(x + t * dx - cx, y + t * dy - cy);
      if (t > 0 && t < 1 && depth > 0 && depth <= gap) return false;
      return depth >= 0 && Math.max(start, end) >= rx;
    });
  }
  return edges(a).every((first) =>
    edges(b).every((second) => {
      const left = bounds(first),
        right = bounds(second);
      if (disjointPaint(widenPaint(left, gap), right)) return true;
      if (losesEndpoint(first, second) || losesEndpoint(second, first)) return false;
      const [x, y, u, v] = first,
        [p, q, r, s] = second;
      const dx = u - x,
        dy = v - y,
        ex = r - p,
        ey = s - q;
      const determinant = dx * ey - dy * ex;
      if (!Number.isFinite(determinant)) return false;
      if (!determinant) return (p - x) * dy === (q - y) * dx && !disjointPaint(left, right);
      const t = ((p - x) * ey - (q - y) * ex) / determinant;
      const k = ((p - x) * dy - (q - y) * dx) / determinant;
      return t >= 0 && t <= 1 && k >= 0 && k <= 1;
    }),
  );
}

function figureInk(op: FigurePart) {
  const box = layoutBox(op);
  if (!box) return;
  if (op.op === 'write' || op.op === 'equation') {
    if (!boardMeasurement(op)) return;
    return widenPaint(box, 4, (op.size ?? 40) / 2);
  }
  return widenPaint(box, strokeReach(op.width ?? 5, op.op === 'line' && op.arrow));
}

/** Fit one self-contained, explicitly grouped figure. Only display coordinates
 * change. Labels, strokes, arrowheads and normalized effect targets keep their size. */
export function fitMeasuredFigure(
  content: WhiteboardEpisodeContent,
  prior: readonly WhiteboardEpisodeContent[],
  margin: number,
) {
  const ops = content.program.steps.flatMap((step) => step.ops);
  const first = ops[0];
  if (!first || !('id' in first) || first.op === 'mark' || !first.groupId) return content;
  const local = new Map<string, FigurePart>();
  let left = Infinity,
    right = -Infinity,
    top = Infinity,
    bottom = -Infinity;
  let padding = 0;
  let hasShape = false;
  for (const op of ops) {
    if (op.op === 'refer') {
      if (op.ids.some((id) => !local.has(id))) return content;
      continue;
    }
    if (op.op === 'spotlight' || op.op === 'laser') {
      if (!local.has(op.target)) return content;
      continue;
    }
    if (
      (op.op !== 'line' &&
        op.op !== 'ellipse' &&
        op.op !== 'rect' &&
        op.op !== 'write' &&
        op.op !== 'equation') ||
      op.groupId !== first.groupId ||
      local.has(op.id)
    )
      return content;
    const box = figureInk(op);
    if (!box) return content;
    local.set(op.id, op);
    left = Math.min(left, box.x);
    right = Math.max(right, box.x + box.width);
    top = Math.min(top, box.y);
    bottom = Math.max(bottom, box.y + box.height);
    if (op.op === 'write' || op.op === 'equation') {
      padding = Math.max(padding, op.x - box.x, box.x + box.width - op.x);
    } else {
      hasShape = true;
      padding = Math.max(padding, strokeReach(op.width ?? 5, op.op === 'line' && op.arrow));
    }
  }
  if (!hasShape || (left >= margin && right <= BOARD_WIDTH - margin && top >= margin))
    return content;
  let floor = margin;
  for (const earlier of prior) {
    for (const step of earlier.program.steps) {
      for (const op of step.ops) {
        if (op.op === 'transform' || op.op === 'erase') return content;
        if (!('id' in op) || op.op === 'mark') continue;
        if (op.groupId === first.groupId || local.has(op.id)) return content;
        if (op.op === 'path' || op.op === 'widget' || op.op === 'connector') return content;
        if (op.op === 'table' && !boardMeasurement(op)) return content;
        const box = op.op === 'image' || op.op === 'table' ? layoutBox(op) : figureInk(op);
        if (!box) return content;
        floor = Math.max(floor, box.y + box.height + 100);
      }
    }
  }
  // A common normalization length keeps angles and circles intact even when
  // one axis has zero extent. Reserve fixed-size ink before scaling down.
  const span = Math.max(right - left, bottom - top);
  const available = BOARD_WIDTH - 2 * margin;
  const scale = right - left <= available ? 1 : (available - 2 * padding - 2) / (right - left);
  if (!(scale > 0 && span > 0 && Number.isFinite(span))) return content;
  const x0 =
    scale === 1
      ? Math.max(margin, Math.min(left, BOARD_WIDTH - margin - (right - left)))
      : margin + padding + 1;
  const y0 = Math.max(top, floor + (scale < 1 ? padding + 1 : 0));
  const project = (value: number, from: number, to: number) =>
    scale === 1 ? value + (to - from) : to + ((value - from) / span) * (span * scale);
  const x = (value: number) => project(value, left, x0);
  const y = (value: number) => project(value, top, y0);
  const placed = translateEpisode(content, 0);
  const projected: { box: BoardBox; original: FigurePart }[] = [];
  for (const step of placed.program.steps) {
    for (const op of step.ops) {
      if (op.op === 'line') {
        op.x1 = x(op.x1);
        op.x2 = x(op.x2);
        op.y1 = y(op.y1);
        op.y2 = y(op.y2);
        if (Math.hypot(op.x2 - op.x1, op.y2 - op.y1) <= 2 * strokeReach(op.width ?? 5, op.arrow))
          return content;
      } else if (op.op === 'ellipse') {
        op.cx = x(op.cx);
        op.cy = y(op.cy);
        op.rx *= scale;
        op.ry *= scale;
        if (Math.min(op.rx, op.ry) <= (op.width ?? 5) / 2) return content;
      } else if (op.op === 'rect' || op.op === 'write' || op.op === 'equation') {
        op.x = x(op.x);
        op.y = y(op.y);
        if (op.op === 'rect') {
          op.w *= scale;
          op.h *= scale;
          if (Math.min(op.w, op.h) <= (op.width ?? 5)) return content;
        }
      } else continue;
      const box = figureInk(op);
      if (
        !box ||
        !(
          box.x >= margin &&
          box.x + box.width <= BOARD_WIDTH - margin &&
          box.y >= floor &&
          Number.isFinite(box.y + box.height)
        )
      )
        return content;
      // Fixed pen widths can merge nearby ticks. Keep intentional crossings,
      // but reject any newly touching boxes or scaled label overlap.
      if (scale < 1) {
        const original = local.get(op.id)!;
        if (
          projected.some(
            (peer) =>
              !disjointPaint(box, peer.box) && !safeFigureContact(original, peer.original, scale),
          )
        )
          return content;
        projected.push({ box, original });
      }
    }
  }
  return placed;
}

export function translateEpisode(content: WhiteboardEpisodeContent, dy: number) {
  const placed = structuredClone(content);
  if (placed.program.guidedViewTops)
    placed.program.guidedViewTops = placed.program.guidedViewTops.map((top) => top + dy);
  if (placed.program.boardView) {
    const { tops, bottom, tables, ...view } = placed.program.boardView;
    placed.program.boardView = {
      ...view,
      tops: tops.map((top) => Math.max(0, top + dy)),
      ...(tables && { tables: moveBoardTables(tables, dy) }),
      ...(bottom !== undefined && { bottom: bottom + dy }),
    };
  }
  for (const [stepIndex, { ops }] of placed.program.steps.entries()) {
    const original = content.program.steps[stepIndex]!.ops;
    for (const [index, op] of ops.entries()) {
      // Translation preserves glyph sizes. Carry only live, server-measured
      // dimensions across the clone so the next placement sees the same ink.
      if ('id' in op && op.op !== 'mark' && isTextDrawing(op)) {
        const source = original[index]!;
        if ('id' in source && source.op !== 'mark' && isTextDrawing(source)) {
          const size = boardMeasurement(source);
          if (size) registerBoardMeasurement(op, size);
        }
      }
      if (op.op === 'line') {
        op.y1 += dy;
        op.y2 += dy;
      } else if (op.op === 'ellipse') op.cy += dy;
      else if (op.op === 'path') {
        // svg-pathdata emits lowercase closepath even for absolute input.
        // Preserve the board protocol without changing any coordinates.
        op.d = new SVGPathData(op.d).translate(0, dy).encode().replaceAll('z', 'Z');
      } else if ('y' in op) op.y += dy;
    }
  }
  return placed;
}

/**
 * A planned board keeps its own arrangement. Each stored width moves as a whole below the
 * earlier ink of that same width, and a width the earlier ink does not have is dropped.
 */
export function flowPlannedEpisode(
  content: WhiteboardEpisodeContent,
  predecessors: readonly WhiteboardEpisodeContent[],
): WhiteboardEpisodeContent {
  const shift = (top: number, earlier: readonly WhiteboardEpisodeContent[]) => {
    let end = 0;
    for (const previous of earlier) {
      const { boardView, guidedViewTops } = previous.program;
      const last = guidedViewTops?.at(-1);
      if (boardView?.bottom !== undefined) {
        end = Math.max(end, boardView.bottom);
        // A board corrected before the server measured it can have ink below its stored end. Ink
        // without a measurement here is at least as high as its own letters.
        for (const { op, footprint } of placementPrefix([previous], true))
          if (footprint)
            end = Math.max(
              end,
              footprint.box.y +
                (!footprint.estimated
                  ? footprint.box.height
                  : isTextDrawing(op)
                    ? (op.size ?? 40)
                    : 0),
            );
      } else if (last !== undefined) end = Math.max(end, last + GUIDED_PAGE_HEIGHT);
      else
        for (const { footprint } of placementPrefix([previous], true))
          if (footprint) end = Math.max(end, footprint.box.y + footprint.box.height);
    }
    return Math.max(0, Math.ceil(end - top));
  };
  const { boardView, boardLayouts } = content.program;
  const dy = shift(boardView!.tops[0]!, predecessors);
  const layouts = boardLayouts?.flatMap((layout) =>
    boardWidthShared(predecessors, layout.width)
      ? moveBoardLayout(
          layout,
          shift(
            layout.tops[0]!,
            predecessors.map((previous) => boardContentAt(previous, layout.width)),
          ),
        )
      : [],
  );
  const same =
    layouts?.length === boardLayouts?.length &&
    (layouts ?? []).every((layout, i) => layout === boardLayouts![i]);
  if (!dy && same) return content;
  const placed = translateEpisode(content, dy);
  if (layouts?.length) placed.program.boardLayouts = layouts;
  else delete placed.program.boardLayouts;
  return placed;
}

/** Pure drawing episodes can flow down one long board. References and effects
 * address objects by ID, so the referenced ink stays in its original position.
 * Leave absolute edits, region erasures and unknown geometry for manual review. */
export function flowWhiteboardEpisode(
  content: WhiteboardEpisodeContent,
  predecessors: readonly WhiteboardEpisodeContent[],
  compact = false,
  measuredLayout = false,
): WhiteboardEpisodeContent {
  const result = structuredClone(content);
  const ops = result.program.steps.flatMap((step) => step.ops);
  if (content.program.boardView) {
    const placed = flowPlannedEpisode(content, predecessors);
    return placed === content ? result : placed;
  }
  // Move the complete page grid together, including its margins. Representation
  // changes and marks reference the same IDs and need no coordinate rewrite.
  if (content.program.guidedViewTops?.length) {
    let start = 0;
    for (const previous of predecessors) {
      const last = previous.program.guidedViewTops?.at(-1);
      if (last !== undefined) start = Math.max(start, last + GUIDED_PAGE_HEIGHT);
    }
    for (const { footprint } of placementPrefix(predecessors, true))
      if (footprint) start = Math.max(start, footprint.box.y + footprint.box.height);
    const dy = Math.ceil(start - content.program.guidedViewTops[0]!);
    return dy > 0 ? translateEpisode(content, dy) : result;
  }
  if (ops.some((op) => ['erase', 'widget', 'transform'].includes(op.op))) return content;
  const drawings = ops.filter((op): op is Drawing => 'id' in op && op.op !== 'mark');
  const ids = new Set(drawings.map((op) => op.id));
  if (drawings.some((op) => op.op === 'connector' && (!ids.has(op.from) || !ids.has(op.to))))
    return content;
  const box = (op: Drawing) => declaredFootprint(op, () => {})?.box;
  let bottom = -100;
  for (const { footprint } of placementPrefix(predecessors, measuredLayout)) {
    if (footprint) bottom = Math.max(bottom, footprint.box.y + footprint.box.height);
  }
  if (!compact && !measuredLayout) {
    // The writer specifies left-edge coordinates. SVG start on Arabic text
    // extends LEFT instead. Use a direction-independent centre for these labels.
    for (const op of drawings) {
      if (op.op !== 'write' || !/[ء-ي]/u.test(op.text)) continue;
      // The board paints literal SVG text, without a Markdown interpreter.
      op.text = op.text.replace(/\*\*([^*\n]+)\*\*/gu, '$1');
      const size = op.size ?? 40;
      const width = textFootprint(op).width;
      if (!width) continue;
      let room = BOARD_WIDTH - 80;
      if (!op.anchor || op.anchor === 'start') {
        room = Math.max(0, BOARD_WIDTH - op.x - 40);
        if (!room) continue;
        op.x += Math.min(width, room) / 2;
        op.anchor = 'middle';
      }
      if (op.anchor !== 'middle') continue;
      room = Math.min(room, 2 * Math.min(op.x - 20, BOARD_WIDTH - op.x - 20));
      // Columns on the same row must not borrow each other's space.
      for (const peer of drawings) {
        if (
          peer === op ||
          peer.op !== 'write' ||
          peer.anchor !== 'middle' ||
          Math.abs(peer.y - op.y) > 8 ||
          peer.x === op.x
        )
          continue;
        room = Math.min(room, Math.abs(peer.x - op.x) - 24);
      }
      if (room > 0 && width > room) {
        const fit = Math.floor((size * room) / width);
        if (fit >= 22) op.size = fit;
        else if (op.text.includes('\n')) {
          const limit = Math.max(1, Math.floor(room / 12));
          op.text = op.text
            .split('\n')
            .map((line) => {
              const lines = [''];
              for (const word of line.split(' ')) {
                const last = lines.length - 1;
                if (lines[last] && lines[last]!.length + word.length + 1 > limit) lines.push(word);
                else lines[last] += (lines[last] ? ' ' : '') + word;
              }
              return lines.join('\n');
            })
            .join('\n');
          op.size = 24;
        }
      }
    }
    // Leave a gutter between a graph label and its axis, or adjacent
    // equation columns. Preserve the coordinates of the graph itself.
    for (const op of drawings) {
      if (op.op !== 'equation' || (op.anchor && op.anchor !== 'start')) continue;
      const a = textFootprint(op);
      for (const peer of drawings) {
        if (peer === op || (peer.op !== 'equation' && peer.op !== 'write')) continue;
        const b = textFootprint(peer);
        if (disjointPaint(a, b)) continue;
        if (
          peer.op === 'write' &&
          peer.anchor === 'middle' &&
          op.latex.length === 1 &&
          b.x < a.x &&
          a.x + 65 + b.width < BOARD_WIDTH
        ) {
          peer.x = a.x + 65 + b.width / 2;
        }
        if (peer.op === 'equation' && b.x - a.x > 400) {
          const fit = Math.floor(((op.size ?? 40) * (b.x - a.x - 30)) / a.width);
          if (fit >= 26) op.size = Math.min(op.size ?? 40, fit);
        }
      }
    }
  }
  let top = Infinity;
  for (const op of drawings) {
    if (op.op === 'connector') continue;
    const b = box(op);
    if (!b || b.y < 0) return content;
    top = Math.min(top, b.y);
  }
  if (!Number.isFinite(top)) return result;
  const dy = Math.ceil((compact ? Math.max(80, bottom + 100) : bottom + 100) - top);
  return dy > 0 || (compact && dy < 0) ? translateEpisode(result, dy) : result;
}

/** Reuse the C1 board replay to prove two adjacent drawings cannot alter live ink. */
export function independentWhiteboardPaint(
  episode: WhiteboardEpisodeContent,
  predecessors: readonly WhiteboardEpisodeContent[],
  stepId: string,
  opIndex: number,
): boolean {
  const live = new Map<string, LiveObject>();
  const widgets = new Map<string, WhiteboardWidgetOp>();
  const ignore: Report = () => {};
  for (const entry of [...predecessors, episode]) {
    for (const step of entry.program.steps) {
      for (const [index, op] of step.ops.entries()) {
        if (entry !== episode || step.id !== stepId || index !== opIndex) {
          applyOp(op, live, widgets, ignore);
          continue;
        }
        const next = step.ops[index + 1];
        const measurable = (
          entry: WhiteboardOp | undefined,
        ): entry is Extract<Drawing, { op: 'rect' | 'ellipse' | 'line' }> =>
          entry?.op === 'rect' || entry?.op === 'ellipse' || entry?.op === 'line';
        if (!measurable(op) || !measurable(next)) return false;
        const known = new Map<string, BoardBox>();
        const first = conservativePaintBounds(
          { op, footprint: declaredFootprint(op, ignore) },
          known,
        );
        const second = conservativePaintBounds(
          { op: next, footprint: declaredFootprint(next, ignore) },
          known,
        );
        if (!first || !second || !disjointPaint(first, second)) return false;
        for (const box of [first, second]) {
          if (box.x < 0 || box.y < 0 || box.x + box.width > BOARD_WIDTH) return false;
        }
        for (const drawing of live.values()) {
          const box = conservativePaintBounds(drawing, known);
          if (
            !box ||
            ![box.x, box.y, box.x + box.width, box.y + box.height].every(Number.isFinite) ||
            !disjointPaint(first, box) ||
            !disjointPaint(second, box)
          )
            return false;
          known.set(drawing.op.id, box);
        }
        return true;
      }
    }
  }
  return false;
}

function coverage(live: ReadonlyMap<string, LiveObject>, id: string, anchorId: string): number {
  const drawing = live.get(id);
  const anchor = live.get(anchorId);
  if (!drawing?.footprint || !anchor?.footprint) return 0;
  const { op } = drawing;
  if ((op.op !== 'rect' && op.op !== 'ellipse' && op.op !== 'path') || !op.fill) return 0;
  const a = drawing.footprint.box;
  const b = anchor.footprint.box;
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (width < MATERIAL_OVERLAP_PX.x || height < MATERIAL_OVERLAP_PX.y) return 0;
  // Existing SVG groups keep their drawing order across transforms.
  for (const drawn of live.keys()) {
    if (drawn === id) return 0;
    if (drawn === anchorId) return width * height;
  }
  return 0;
}

/** Detect new declared coverage of protected ink using the live board, including transforms. */
export function expandsProtectedAnchorCoverage(
  before: readonly WhiteboardEpisodeContent[],
  after: readonly WhiteboardEpisodeContent[],
  editedIds: ReadonlySet<string>,
  protectedIds: ReadonlySet<string>,
): boolean {
  if (protectedIds.size === 0 || editedIds.size === 0) return false;
  const oldLive = new Map<string, LiveObject>();
  const newLive = new Map<string, LiveObject>();
  const oldWidgets = new Map<string, WhiteboardWidgetOp>();
  const newWidgets = new Map<string, WhiteboardWidgetOp>();
  const ignoreFindings: Report = () => {};

  for (const [index, candidate] of after.entries()) {
    for (const [stepIndex, { ops }] of candidate.program.steps.entries()) {
      for (const [opIndex, op] of ops.entries()) {
        applyOp(
          before[index]!.program.steps[stepIndex]!.ops[opIndex]!,
          oldLive,
          oldWidgets,
          ignoreFindings,
        );
        applyOp(op, newLive, newWidgets, ignoreFindings);
        for (const id of editedIds) {
          for (const anchorId of protectedIds) {
            const next = coverage(newLive, id, anchorId);
            if (next >= MIN_OVERLAP_AREA_PX && next > coverage(oldLive, id, anchorId)) return true;
          }
        }
      }
    }
  }
  return false;
}

function episodeIdOf(content: unknown): string | null {
  const id = (content as { program?: { episodeId?: unknown } } | null)?.program?.episodeId;
  return typeof id === 'string' ? id : null;
}

/**
 * Check authored technical behavior against the ordered predecessor programs
 * supplied by the caller. No drawing is changed, and layout estimates are
 * advisory until the renderer can report measured ink.
 */
export function checkWhiteboardEpisode(
  content: unknown,
  options: { predecessors?: readonly WhiteboardEpisodeContent[] } = {},
): WhiteboardCheckerResult {
  const findings: WhiteboardCheckerFinding[] = [];
  const live = new Map<string, LiveObject>();
  const widgets = new Map<string, WhiteboardWidgetOp>();
  const seenEpisodes = new Set<string>();
  const width = (content as Partial<WhiteboardEpisodeContent> | null)?.program?.boardView?.width;
  if (typeof width === 'number') boardWidths.set(live, width);

  for (const candidate of [...(options.predecessors ?? []), content]) {
    const episodeId = episodeIdOf(candidate);
    const shapeIssues = whiteboardEpisodeIssues(candidate);
    if (shapeIssues.length) {
      for (const { path, message } of shapeIssues) {
        findings.push({ code: CODE.CONTENT_INVALID, severity: 'error', episodeId, path, message });
      }
      break;
    }
    const { program } = candidate as WhiteboardEpisodeContent;
    if (seenEpisodes.has(program.episodeId)) {
      findings.push({
        code: CODE.DUPLICATE_EPISODE_ID,
        severity: 'error',
        episodeId,
        path: '/program/episodeId',
        message: 'episode ID is repeated in the authored sequence',
      });
      break;
    }
    seenEpisodes.add(program.episodeId);
    const windows = program.boardView?.windows;
    if (windows)
      walkWhiteboardContent(program.steps, ({ id, version, op }) => {
        const own = windows.find((item) => item.id === id && item.version === version);
        if (own) boardWindows.set(op, own);
      });
    for (const { id, lines, cells, room } of program.boardView?.tables ?? []) {
      if (!room) continue;
      const own = new Set([id, ...lines, ...cells.map((cell) => cell.id)]);
      walkWhiteboardContent(program.steps, (item) => {
        if (own.has(item.id)) tableRooms.set(item.op, room);
      });
    }

    const frameMoves = createFrameMoveTracker();
    for (const [stepIndex, step] of program.steps.entries()) {
      const followers = frameMoves(step);
      const pending = new Set<string>();
      const backwards = whiteboardCueOrderViolations(step);
      for (const [opIndex, op] of step.ops.entries()) {
        for (const index of followers.get(opIndex) ?? []) {
          const member = step.ops[index]!;
          if (member.op === 'transform') pending.add(member.target);
        }
        if (op.op === 'transform') pending.delete(op.target);
        const path = `/program/steps/${stepIndex}/ops/${opIndex}`;
        const report: Report = (code, message, objectIds, severity = 'error') => {
          if (severity === 'warning' && candidate !== content) return;
          // A member still at its old position will be checked against the
          // moved ink at its final position in this same frame.
          if (code === CODE.LAYOUT_OVERLAP && objectIds?.some((id) => pending.has(id))) return;
          findings.push({
            code,
            severity,
            episodeId,
            path,
            message,
            ...(objectIds ? { objectIds } : {}),
          });
        };
        if (backwards.has(opIndex)) {
          report(CODE.NARRATION_ORDER, 'cue precedes the prior authored cue in the narration');
        }
        applyOp(op, live, widgets, report);
      }
    }
    if (candidate !== content && findings.some(({ severity }) => severity === 'error')) break;
  }

  return {
    verdict: findings.some(({ severity }) => severity === 'error') ? 'fail' : 'pass',
    findings,
  };
}
