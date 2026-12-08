/**
 * The lecture board's state at a position of one scene's action list, and the one function
 * that moves it.
 *
 * Linear play calls {@link applyBoardEvent} once for each event as it happens. A seek, a
 * replay and a resume call {@link boardStateAt}, which folds the same function over the
 * same list. There is no second set of rules, so the two reach the same state at the same
 * position: the drawings on the board with their geometry, the connectors bound to them,
 * what an authored delete removed, the board's height, and the teaching view.
 *
 * The state follows the stored list, not the player's checks: a drawing counts as landed
 * whether or not an executor would refuse it as invalid, and a drawing of a kind with no
 * shape here is still on the board under its id.
 *
 * - The height (`extent`) is a high-water mark. Nothing lowers it while the slide lives.
 * - The teaching view is the top of the window, a logical `y`. It moves once for each
 *   landing, by the rules of {@link advanceTeachingView}, and never changes the scale.
 *
 * There is no number bound here. A derived value is tested with `Number.isFinite` where it
 * is formed; a value that is not finite is not applied and the last valid one is kept.
 *
 * Pure and dependency-free.
 */
import {
  boardConnectorEndpoints,
  boardConnectorLabelBox,
  boardConnectorLabelId,
  type BoardBox,
} from './board-connector.js';
import {
  BOARD_BASE,
  BOARD_BOTTOM_MARGIN,
  BOARD_ELEMENT_ID,
  boardDrawingKindOf,
  boardFormatOf,
  boardGroupIdOf,
  geometryOf,
  isLectureStepEntry,
  readableConnectorLabelBox,
  type BoardFormat,
  type BoardGeometry,
  type BoardMember,
  type BoardOperation,
} from './board-geometry.js';
import { LATEX_DEFAULT, TEXT_DEFAULT } from './board-metrics.js';

/** The part of the board the container shows at the fit scale: full width, this high. */
export interface BoardWindow {
  height: number;
}

/** One drawing on the board, with what the state needs to move it later. */
export interface BoardLiveDrawing extends BoardMember {
  /**
   * The element's box as the player draws it: a line by the box of its two ends. `null`
   * when a number it is formed from is not finite.
   */
  box: BoardBox | null;
  /** The stored drawing as it stands now, after every transform and re-route. */
  operation: BoardOperation;
}

/** The two drawings a connector is attached to. */
export interface BoardBinding {
  from: string;
  to: string;
}

/** Where the camera has no sub-target to follow. */
export type BoardCameraLimitation = 'camera.oversized-element' | 'camera.unsequenced';

/**
 * What one landing asks the camera to show. It does not depend on the window, so the same
 * events give the view of any window.
 */
export interface TeachingTarget {
  /** The drawings concerned: a drawing's own id, or the live ids a reference names. */
  elementIds: string[];
  /** A reference whose named drawings lie in one group: that group as drawn so far. */
  group?: BoardBox;
  /** The drawing's box; for a reference, the union of the named boxes. */
  box: BoardBox;
  /** A reference that names several drawings: the first named one. */
  first?: BoardBox;
}

/** One camera event: one landing and what the camera did at it. */
export interface BoardCameraEvent {
  /** The landed action's position in the stored list. */
  index: number;
  /** `null`: nothing to follow (a reference with no live target, a skipped operation). */
  target: TeachingTarget | null;
  /** The board's height at the landing, which bounds the view. */
  extent: number;
  /** The teaching view after the landing. */
  view: number;
  limitation?: BoardCameraLimitation;
  /** The ids of a reference that are malformed or not on the board. */
  missing?: string[];
}

export interface BoardState {
  format: BoardFormat;
  lifecycle: 'closed' | 'open';
  /**
   * The drawings on the board, by id, in the order they were drawn. A connector's label is
   * listed under its own id, `<connector id>_label`: also the label of a connector that is
   * itself in `unnamed` because its stored id was already on the board, when the label's
   * id is free.
   */
  live: ReadonlyMap<string, BoardLiveDrawing>;
  /**
   * The drawings on the board the player cannot address by a stored id: one stored without
   * an id, or under an id that was already on the board. They are compared by count. A
   * label is never listed here.
   */
  unnamed: readonly BoardLiveDrawing[];
  /** Which connector is attached to which drawings. */
  bindings: ReadonlyMap<string, BoardBinding>;
  /** The ids an authored delete removed, with the connectors and labels removed with them. */
  deleted: ReadonlySet<string>;
  /** The high-water height of this slide's board. Never less than the base sheet. */
  extent: number;
  /** The current teaching target, as the camera framed it. */
  target: BoardBox | null;
  /** The teaching view: the top of the window. */
  view: number;
  /** The ordered camera events so far. */
  events: readonly BoardCameraEvent[];
}

export type BoardEvent =
  /**
   * The start of a step (the cue): the height is raised to hold every stored box of the
   * step, the place each transform ends included. Nothing lands.
   */
  | { type: 'reserve'; entries: readonly BoardOperation[] }
  /** One stored action lands. A board operation that the camera follows is one camera event. */
  | { type: 'land'; index: number; action: BoardOperation; window: BoardWindow };

/** The margin kept around a target the view moves to, where the window has room for it. */
const VIEW_MARGIN = 24;

/** What the player draws for a missing size (the code block's are its own). */
const CODE_DEFAULT = { width: 500, height: 300 } as const;

const DRAWING_TYPES: ReadonlySet<string> = new Set([
  'wb_draw_text',
  'wb_draw_shape',
  'wb_draw_chart',
  'wb_draw_latex',
  'wb_draw_table',
  'wb_draw_line',
  'wb_draw_code',
]);

/** The landings the camera follows. */
const CAMERA_TYPES: ReadonlySet<string> = new Set([
  ...DRAWING_TYPES,
  'wb_transform',
  'wb_delete',
  'wb_refer',
]);

const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/** A new slide's board: closed, empty, the base sheet, the view at the top. */
export function emptyBoardState(format: BoardFormat = 'legacy'): BoardState {
  return {
    format,
    lifecycle: 'closed',
    live: new Map(),
    unnamed: [],
    bindings: new Map(),
    deleted: new Set(),
    extent: BOARD_BASE.height,
    target: null,
    view: 0,
    events: [],
  };
}

/** The box the player gives a drawn element, from the stored fields and its defaults. */
function elementBoxOf(operation: BoardOperation): BoardBox | null {
  const { type, x, y } = operation;
  if (type === 'wb_draw_line') {
    const { startX, startY, endX, endY } = operation;
    if (!finite(startX) || !finite(startY) || !finite(endX) || !finite(endY)) return null;
    return {
      x: Math.min(startX, endX),
      y: Math.min(startY, endY),
      width: Math.abs(startX - endX),
      height: Math.abs(startY - endY),
    };
  }
  if (!finite(x) || !finite(y)) return null;
  const sized = (width: unknown, height: unknown): BoardBox | null =>
    finite(width) && finite(height) ? { x, y, width, height } : null;
  if (type === 'wb_draw_text') {
    return sized(operation.width ?? TEXT_DEFAULT.width, operation.height ?? TEXT_DEFAULT.height);
  }
  if (type === 'wb_draw_latex') {
    return sized(operation.width ?? LATEX_DEFAULT.width, operation.height ?? LATEX_DEFAULT.height);
  }
  if (type === 'wb_draw_code') {
    return sized(operation.width ?? CODE_DEFAULT.width, operation.height ?? CODE_DEFAULT.height);
  }
  return sized(operation.width, operation.height);
}

/** The box a connector is routed from: a line is at least 1 unit wide and high, as drawn. */
function routingBoxOf(drawing: BoardLiveDrawing | undefined): BoardBox | null {
  const box = drawing?.box;
  if (!box) return null;
  return drawing.operation.type === 'wb_draw_line'
    ? { x: box.x, y: box.y, width: Math.max(box.width, 1), height: Math.max(box.height, 1) }
    : box;
}

const storedIdOf = (operation: BoardOperation): string | null =>
  typeof operation.elementId === 'string' && operation.elementId !== ''
    ? operation.elementId
    : null;

/** A connector's line as it is routed now: from its two ends where both are on the board. */
function routed(
  operation: BoardOperation,
  live: ReadonlyMap<string, BoardLiveDrawing>,
): BoardOperation {
  const from = routingBoxOf(live.get(String(operation.from)));
  const to = routingBoxOf(live.get(String(operation.to)));
  if (!from || !to || String(operation.from) === String(operation.to)) return operation;
  return { ...operation, ...boardConnectorEndpoints(from, to) };
}

/** The drawing a stored operation is on the board, with its box and its shape. */
function drawingOf(operation: BoardOperation, id: string): BoardLiveDrawing {
  const kind = boardDrawingKindOf(operation);
  return {
    id,
    kind,
    geometry: geometryOf(operation),
    groupId: boardGroupIdOf(operation),
    ...(kind === 'connector' ? { from: String(operation.from), to: String(operation.to) } : {}),
    box: elementBoxOf(operation),
    operation,
  };
}

/** The shapes on the board, for a label that is placed against them. */
function shapesOf(state: BoardState, except: ReadonlySet<string>): BoardGeometry[] {
  const shapes: BoardGeometry[] = [];
  for (const drawing of [...state.live.values(), ...state.unnamed]) {
    if (drawing.geometry && !except.has(drawing.id)) shapes.push(drawing.geometry);
  }
  return shapes;
}

/**
 * A connector's label, where the player draws one: the connector has a label that is not
 * blank and a stored id. A legacy-format board keeps the legacy place; any other board
 * takes the readable place against what is on the board at that moment, except the
 * drawings listed under the ids of `own`: the connector itself and the label it replaces.
 */
function labelOf(
  connector: BoardLiveDrawing,
  state: BoardState,
  own: ReadonlySet<string> = new Set([connector.id, boardConnectorLabelId(connector.id)]),
): BoardLiveDrawing | null {
  const { operation } = connector;
  const text = operation.label;
  if (connector.kind !== 'connector' || typeof text !== 'string' || text.trim() === '') return null;
  const id = boardConnectorLabelId(connector.id);
  const stroke = connector.geometry?.shape === 'stroke' ? connector.geometry.stroke : null;
  let box: BoardBox | null = null;
  if (stroke) {
    const points = Array.isArray(operation.points) ? operation.points : [];
    box =
      state.format === 'legacy'
        ? boardConnectorLabelBox(stroke)
        : (readableConnectorLabelBox({
            stroke,
            arrows: { start: points[0] === 'arrow', end: points[1] === 'arrow' },
            live: shapesOf(state, own),
          })?.box ?? null);
  }
  return {
    id,
    kind: 'label',
    geometry: box ? { shape: 'box', box } : null,
    groupId: connector.groupId,
    connector: connector.id,
    box,
    operation,
  };
}

/** The height that holds `drawings`, never below the height so far. */
function raised(extent: number, drawings: readonly (BoardLiveDrawing | null)[]): number {
  let next = extent;
  for (const drawing of drawings) {
    if (!drawing?.box) continue;
    const bottom = drawing.box.y + drawing.box.height + BOARD_BOTTOM_MARGIN;
    if (Number.isFinite(bottom) && bottom > next) next = bottom;
  }
  return next;
}

/**
 * A stored drawing as its transform leaves it, or `null` when the transform changes nothing
 * (a result of the wrong kind, a move that is not finite). A label is derived from its
 * connector, so a transform that names a label changes nothing here.
 */
function transformed(drawing: BoardLiveDrawing, action: BoardOperation): BoardOperation | null {
  const { operation } = drawing;
  if (drawing.kind === 'label') return null;
  if (action.kind === 'geometric') {
    const dx = action.dx ?? 0;
    const dy = action.dy ?? 0;
    if (!finite(dx) || !finite(dy)) return null;
    if (operation.type === 'wb_draw_line') {
      return {
        ...operation,
        startX: (operation.startX as number) + dx,
        startY: (operation.startY as number) + dy,
        endX: (operation.endX as number) + dx,
        endY: (operation.endY as number) + dy,
      };
    }
    return { ...operation, x: (operation.x as number) + dx, y: (operation.y as number) + dy };
  }
  if (drawing.kind === 'latex' && typeof action.latex === 'string') {
    return { ...operation, latex: action.latex };
  }
  if (drawing.kind === 'text' && typeof action.content === 'string') {
    return { ...operation, content: action.content };
  }
  return null;
}

interface Board {
  live: Map<string, BoardLiveDrawing>;
  unnamed: BoardLiveDrawing[];
}

/**
 * The connectors that follow `movedId` after it changed in place, by the player's own rule:
 * every connector bound to it is routed again from its two ends, a re-routed connector can
 * itself be an end, a connector whose other end is gone stays as drawn, and a label follows
 * its connector. Returns the drawings it changed.
 */
function follow(board: Board, state: BoardState, movedId: string): BoardLiveDrawing[] {
  const changed: BoardLiveDrawing[] = [];
  const placeLabel = (connector: BoardLiveDrawing): void => {
    const id = boardConnectorLabelId(connector.id);
    if (!board.live.has(id)) return;
    const label = labelOf(connector, { ...state, live: board.live, unnamed: board.unnamed });
    if (!label) return;
    board.live.set(id, label);
    changed.push(label);
  };
  const moved = board.live.get(movedId);
  if (moved?.kind === 'connector') placeLabel(moved);
  const queue = [movedId];
  const visited = new Set<string>();
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const bound = [...board.live.values(), ...board.unnamed].filter(
      (drawing) =>
        drawing.kind === 'connector' &&
        !visited.has(drawing.id) &&
        (drawing.from === id || drawing.to === id),
    );
    for (const connector of bound) {
      const operation = routed(connector.operation, board.live);
      if (
        operation === connector.operation ||
        (operation.startX === connector.operation.startX &&
          operation.startY === connector.operation.startY &&
          operation.endX === connector.operation.endX &&
          operation.endY === connector.operation.endY)
      ) {
        continue;
      }
      const next = drawingOf(operation, connector.id);
      changed.push(next);
      const at = board.unnamed.indexOf(connector);
      if (at >= 0) {
        board.unnamed[at] = next;
        continue;
      }
      board.live.set(next.id, next);
      placeLabel(next);
      queue.push(next.id);
    }
  }
  return changed;
}

/** The board change of one landed action: lifecycle, drawings, bindings, deletes, height. */
function landed(state: BoardState, action: BoardOperation): BoardState {
  const type = action.type;
  if (typeof type !== 'string' || type === 'speech') return state;
  if (!type.startsWith('wb_')) {
    // A slide cue inside a board phase closes the board; its drawings stay for a reopen.
    return state.lifecycle === 'open' ? { ...state, lifecycle: 'closed' } : state;
  }
  if (type === 'wb_close') {
    return state.lifecycle === 'closed' ? state : { ...state, lifecycle: 'closed' };
  }
  // A reference changes no element and opens nothing.
  if (type === 'wb_refer') return state;
  // Every other board operation opens a closed board before it lands.
  const open: BoardState = state.lifecycle === 'open' ? state : { ...state, lifecycle: 'open' };
  if (type === 'wb_clear') {
    if (open.live.size === 0 && open.unnamed.length === 0) return open;
    return { ...open, live: new Map(), unnamed: [], bindings: new Map() };
  }

  if (DRAWING_TYPES.has(type)) {
    const stored = storedIdOf(action);
    const connector = boardDrawingKindOf(action) === 'connector';
    const operation = connector ? routed(action, open.live) : action;
    if (stored === null || open.live.has(stored)) {
      const drawing = drawingOf(operation, stored ?? '');
      // The player cannot address this drawing: the stored id finds the drawing that was
      // there first. It still draws the label of a labelled connector that has a stored
      // id, under `<stored id>_label`, so the label is listed as it is drawn:
      // - The label's id is free: the label is the only drawing under it. It is listed in
      //   `live`, addressable like the label of any connector and with the same box, placed
      //   against everything on the board, the first drawing under the stored id included
      //   (it is another drawing, not this connector). A delete of the stored id removes it
      //   by the rule of every label: a minted id owns its label. It stays where it lands:
      //   a connector in `unnamed` is routed again without it.
      // - The label's id is on the board (as when the first drawing is a connector that
      //   still has its label): the player draws a second element under it that nothing
      //   addresses. `live` holds one drawing for an id and `unnamed` is counted without
      //   labels, so that second label is not listed.
      const label =
        stored !== null && !open.live.has(boardConnectorLabelId(stored))
          ? labelOf(drawing, open, new Set())
          : null;
      return {
        ...open,
        ...(label ? { live: new Map(open.live).set(label.id, label) } : {}),
        unnamed: [...open.unnamed, drawing],
        extent: raised(open.extent, [drawing, label]),
      };
    }
    const drawing = drawingOf(operation, stored);
    const label = labelOf(drawing, open);
    const live = new Map(open.live).set(stored, drawing);
    if (label) live.set(label.id, label);
    return {
      ...open,
      live,
      bindings: connector
        ? new Map(open.bindings).set(stored, { from: drawing.from!, to: drawing.to! })
        : open.bindings,
      extent: raised(open.extent, [drawing, label]),
    };
  }

  if (type === 'wb_transform') {
    const target = open.live.get(String(action.elementId));
    const operation = target ? transformed(target, action) : null;
    if (!target || !operation) return open;
    const board: Board = { live: new Map(open.live), unnamed: [...open.unnamed] };
    const next = drawingOf(operation, target.id);
    board.live.set(next.id, next);
    const changed = follow(board, open, next.id);
    return {
      ...open,
      live: board.live,
      unnamed: board.unnamed,
      extent: raised(open.extent, [next, ...changed]),
    };
  }

  if (type === 'wb_delete') {
    const id = action.elementId;
    if (typeof id !== 'string' || !open.live.has(id)) return open;
    // A connector bound to an erased drawing goes with it, and so does a connector bound
    // to that connector.
    const erased = [id];
    const live = new Map(open.live);
    let unnamed = open.unnamed;
    for (let at = 0; at < erased.length; at += 1) {
      const gone = erased[at]!;
      for (const drawing of live.values()) {
        if (drawing.kind !== 'connector' || erased.includes(drawing.id)) continue;
        if (drawing.from === gone || drawing.to === gone) erased.push(drawing.id);
      }
      unnamed = unnamed.filter(
        (drawing) =>
          storedIdOf(drawing.operation) !== gone &&
          !(drawing.kind === 'connector' && (drawing.from === gone || drawing.to === gone)),
      );
    }
    const deleted = new Set(open.deleted);
    const bindings = new Map(open.bindings);
    for (const gone of erased) {
      live.delete(gone);
      bindings.delete(gone);
      deleted.add(gone);
      // A connector with a minted id owns its label.
      const label = boardConnectorLabelId(gone);
      if (BOARD_ELEMENT_ID.test(gone) && live.delete(label)) deleted.add(label);
    }
    return { ...open, live, unnamed, bindings, deleted };
  }

  return open;
}

function unionOf(boxes: readonly BoardBox[]): BoardBox {
  const left = Math.min(...boxes.map((box) => box.x));
  const top = Math.min(...boxes.map((box) => box.y));
  const right = Math.max(...boxes.map((box) => box.x + box.width));
  const bottom = Math.max(...boxes.map((box) => box.y + box.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** A reference's named drawings that are on the board, and the named ids that are not. */
function resolved(
  entry: BoardOperation,
  state: BoardState,
): { named: BoardLiveDrawing[]; missing: string[] } {
  const named: BoardLiveDrawing[] = [];
  const missing: string[] = [];
  const ids = Array.isArray(entry.elementIds) ? entry.elementIds : [];
  for (const id of ids) {
    const drawing =
      typeof id === 'string' && BOARD_ELEMENT_ID.test(id) ? state.live.get(id) : undefined;
    if (!drawing) missing.push(String(id));
    else if (!named.includes(drawing)) named.push(drawing);
  }
  return { named, missing };
}

/**
 * What the entry that lands next asks the camera to show. `state` is the board at the
 * moment of the landing, before the entry's own change.
 *
 * - A drawing: its own box. A connector: the box of its line as it is routed then.
 * - A transform: its target's box after the change.
 * - A delete: the named drawing's box before it is removed.
 * - A reference: its named drawings that are on the board. Every earlier entry of its step
 *   has landed, so it may name a drawing of its own step. A malformed id and an id that is
 *   not on the board are ignored.
 *
 * `null` when there is nothing to follow: no named id is on the board, a target is missing
 * or has no box, or the action is not a board operation the camera follows.
 */
export function teachingTargetOf(entry: BoardOperation, state: BoardState): TeachingTarget | null {
  const type = entry.type;
  if (typeof type !== 'string') return null;
  if (DRAWING_TYPES.has(type)) {
    const stored = storedIdOf(entry);
    const connector = boardDrawingKindOf(entry) === 'connector';
    const box = elementBoxOf(connector ? routed(entry, state.live) : entry);
    return box ? { elementIds: stored === null ? [] : [stored], box } : null;
  }
  if (type === 'wb_transform') {
    const target = state.live.get(String(entry.elementId));
    const operation = target ? transformed(target, entry) : null;
    const box = operation ? elementBoxOf(operation) : null;
    return target && box ? { elementIds: [target.id], box } : null;
  }
  if (type === 'wb_delete') {
    const target =
      typeof entry.elementId === 'string' ? state.live.get(entry.elementId) : undefined;
    return target?.box ? { elementIds: [target.id], box: target.box } : null;
  }
  if (type !== 'wb_refer') return null;

  const named = resolved(entry, state).named.filter((drawing) => drawing.box !== null);
  if (named.length === 0) return null;
  const boxes = named.map((drawing) => drawing.box!);
  const groupId = named[0]!.groupId;
  const oneGroup = groupId !== null && named.every((drawing) => drawing.groupId === groupId);
  const members = oneGroup
    ? [...state.live.values()].filter((drawing) => drawing.groupId === groupId && drawing.box)
    : [];
  return {
    elementIds: named.map((drawing) => drawing.id),
    ...(members.length > 0 ? { group: unionOf(members.map((drawing) => drawing.box!)) } : {}),
    box: unionOf(boxes),
    ...(boxes.length > 1 ? { first: boxes[0]! } : {}),
  };
}

/** The teaching view after one camera event. */
export interface TeachingViewMove {
  view: number;
  /** The box the camera framed; `null` when it had nothing to follow. */
  box: BoardBox | null;
  limitation?: BoardCameraLimitation;
}

/**
 * The teaching view after one camera event. `extent` is the board's height at that moment.
 *
 * The framed box is the first of these that is not higher than the window: a reference's
 * group as drawn so far, then the union of what it names; failing both, the first drawing
 * of a reference that names several (`camera.unsequenced`: one reference names them at one
 * moment, so nothing orders them in time), or else the one box that is higher than the
 * window.
 *
 * 1. Fit: a box fits when it is not higher than the window. The margin is not part of the
 *    test.
 * 2. Hold: a box fully inside the window leaves the view where it is.
 * 3. Smallest move: otherwise the view moves the smallest distance that brings the box
 *    fully inside, with a margin of `min(24, (window height − box height) / 2)` on the
 *    side it enters from.
 * 4. Valid range: the result stays inside `0 … max(0, extent − window height)`. A result
 *    that is not finite keeps the view it had.
 * 5. The scale never changes.
 * 6. One box higher than the window (`camera.oversized-element`): the view holds when the
 *    window already lies inside the box's vertical span, and otherwise moves the smallest
 *    distance that puts the window inside it. Nothing else: no sweep, no guess.
 */
export function advanceTeachingView(
  view: number,
  target: TeachingTarget | null,
  window: BoardWindow,
  extent: number,
): TeachingViewMove {
  if (!target) return { view, box: null };
  const height = window.height;
  if (!(height > 0)) return { view, box: target.box };
  const fits = (box: BoardBox | undefined): box is BoardBox =>
    box !== undefined && box.height <= height;

  let box = target.box;
  let limitation: BoardCameraLimitation | undefined;
  if (fits(target.group)) box = target.group;
  else if (!fits(target.box) && target.first) {
    box = target.first;
    limitation = 'camera.unsequenced';
  }

  const top = box.y;
  const bottom = box.y + box.height;
  let next = view;
  if (fits(box)) {
    const margin = Math.min(VIEW_MARGIN, (height - box.height) / 2);
    if (top < view) next = top - margin;
    else if (bottom > view + height) next = bottom + margin - height;
  } else {
    limitation ??= 'camera.oversized-element';
    if (view < top) next = top;
    else if (view + height > bottom) next = bottom - height;
  }
  next = Math.min(Math.max(next, 0), Math.max(0, extent - height));
  return {
    view: Number.isFinite(next) ? next : view,
    box,
    ...(limitation ? { limitation } : {}),
  };
}

/**
 * The state after one event.
 *
 * - `reserve` raises the height to what the step's entries will reach once they have all
 *   landed, and changes nothing else: the new area is empty until each drawing lands.
 * - `land` applies the action's board change (an open, a close, a clear, a drawing, a
 *   transform with the connectors that follow it, a delete with the connectors and labels
 *   that go with it; a slide cue closes an open board) and, for a drawing, a transform, a
 *   delete or a reference, records one camera event: the target, then the view by
 *   {@link advanceTeachingView}.
 *
 * The same state object is returned when nothing changes.
 */
export function applyBoardEvent(state: BoardState, event: BoardEvent): BoardState {
  if (event.type === 'reserve') {
    let step = state;
    for (const entry of event.entries) step = landed(step, entry);
    return step.extent > state.extent ? { ...state, extent: step.extent } : state;
  }
  const { action, index, window } = event;
  if (!CAMERA_TYPES.has(action.type as string)) return landed(state, action);

  const target = teachingTargetOf(action, state);
  const missing = action.type === 'wb_refer' ? resolved(action, state).missing : [];
  const next = landed(state, action);
  const move = advanceTeachingView(next.view, target, window, next.extent);
  const cameraEvent: BoardCameraEvent = {
    index,
    target,
    extent: next.extent,
    view: move.view,
    ...(move.limitation ? { limitation: move.limitation } : {}),
    ...(missing.length > 0 ? { missing } : {}),
  };
  return {
    ...next,
    // With nothing to follow the view holds and the target stays what it was.
    target: move.box ?? next.target,
    view: move.view,
    events: [...next.events, cameraEvent],
  };
}

/**
 * The state just before `actions[position]` is dispatched: every earlier action has landed,
 * in stored order, and the step of each earlier run that a speech follows was reserved at
 * its first entry. `window` is the window the view is folded for.
 */
export function boardStateAt(
  actions: readonly BoardOperation[],
  position: number,
  window: BoardWindow,
): BoardState {
  let state = emptyBoardState(boardFormatOf(actions));
  const end = Math.min(Math.max(position, 0), actions.length);
  for (let index = 0; index < end; index += 1) {
    const entries = stepStartingAt(actions, index);
    if (entries) state = applyBoardEvent(state, { type: 'reserve', entries });
    state = applyBoardEvent(state, { type: 'land', index, action: actions[index]!, window });
  }
  return state;
}

/**
 * The entries of the step whose first entry is `actions[index]`, or `null`. A run that a
 * speech follows is a step; any other run lands one operation at a time, with no cue.
 */
function stepStartingAt(
  actions: readonly BoardOperation[],
  index: number,
): readonly BoardOperation[] | null {
  if (!isLectureStepEntry(actions[index]) || isLectureStepEntry(actions[index - 1])) return null;
  let speech = index;
  while (isLectureStepEntry(actions[speech])) speech += 1;
  return actions[speech]?.type === 'speech' ? actions.slice(index, speech) : null;
}

/** The teaching view the same camera events give in another window (a resized container). */
export function teachingViewOf(events: readonly BoardCameraEvent[], window: BoardWindow): number {
  let view = 0;
  for (const event of events) {
    view = advanceTeachingView(view, event.target, window, event.extent).view;
  }
  return view;
}

/** One position where the camera has no sub-target to follow. */
export interface BoardCameraLimitationAt {
  index: number;
  rule: BoardCameraLimitation;
  elementIds: string[];
}

/**
 * The positions of a stored list where the camera has no sub-target to follow in `window`:
 * one drawing higher than the window, or one reference that names several drawings which
 * fit neither as a group nor together. Every position is returned; who reports one decides
 * how often.
 */
export function cameraLimitationsOf(
  actions: readonly BoardOperation[],
  window: BoardWindow,
): BoardCameraLimitationAt[] {
  const limitations: BoardCameraLimitationAt[] = [];
  for (const event of boardStateAt(actions, actions.length, window).events) {
    if (!event.limitation) continue;
    limitations.push({
      index: event.index,
      rule: event.limitation,
      elementIds: event.target?.elementIds ?? [],
    });
  }
  return limitations;
}
