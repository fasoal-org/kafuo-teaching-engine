/**
 * DG4-WP1 V7 layout geometry (GTP; DG4 TE-J prep §1.2.5, G-4, G-5, D4-8).
 *
 * - **Overlap:** text, latex and table boxes through `findLayoutOverlaps` (the slide
 *   check, ≥ 100 px²). A text box uses its EFFECTIVE height
 *   `min(height, lines × fontSize × 1.4 + 8)`, `lines = ceil(chars × fontSize × 0.55 / width)`,
 *   because the guard's 400×100 default and the snippet's 80 px line gap would otherwise
 *   make every normal stack overlap (G-5). Latex and tables use the declared box. Missing
 *   sizes take the guard defaults (text 400×100, latex 400×80, text font 18).
 * - **Minimum size:** latex `height < 32` or `width < 48`; text font below 16; a table row
 *   below 36 px.
 * - **Contrast** (WCAG, against the board's `#ffffff`): text < 24 px and latex ≥ 4.5; text
 *   ≥ 24 px ≥ 3; lines and shapes ≥ 3. Only EXPLICIT colours are checked (run log R-206:
 *   the DSL's implicit shape fill `#5b9bd5` is 2.95:1 and would flag every default shape).
 * - **Direction:** a `wb_draw_text` holding Arabic letters and a Latin equation fragment
 *   (`[A-Za-z]\s*=` or `=\s*[A-Za-z]`): bidi reorders it; it belongs in `wb_draw_latex`.
 *
 * - **Occlusion** (a phase that is not in the legacy format only): every other material
 *   unintended pair, found by this file's own walk of the stored board and its own pair
 *   iteration over the shared predicates of `@openmaic/dsl` ({@link cursorPhaseOcclusions}).
 *
 * Pure; codes and drawing ids only.
 */
import {
  boardConnectorEndpoints,
  boardConnectorLabelId,
  boardDrawingKindOf,
  boardGroupIdOf,
  boardOverlapArea,
  connectorLabelObstruction,
  effectiveTextHeight,
  geometryOf,
  groupPairVerdict,
  inkRegionOf,
  LATEX_DEFAULT,
  pairVerdict,
  readableConnectorLabelBox,
  rigidHullOf,
  rigidMembersOf,
  strokeLengthInRegion,
  TEXT_DEFAULT,
  type BoardBox,
  type BoardGeometry,
  type BoardMember,
  type BoardOperation,
} from '@openmaic/dsl';

import { findLayoutOverlaps, MIN_OVERLAP_AREA_PX } from '../agent-read/layout';
import {
  boardErasedWith,
  finding,
  isExpandablePhase,
  isLatex,
  isLine,
  isShape,
  isTable,
  isText,
  isTransform,
  plainText,
  type BoardFinding,
  type BoardItem,
  type BoardOcclusionPair,
  type BoardPhase,
} from './types';

/**
 * The board's ONE size estimate (owner, 7 Dec 2026): the g5.v16 guard places lines with
 * these numbers and this screen measures with them (`@openmaic/dsl` `board-metrics.ts`,
 * which `@openmaic/generation` re-exports; the values are this file's of 7 Dec 2026,
 * unchanged). Re-exported so every reader of this module keeps its import.
 */
export { effectiveTextHeight, LATEX_DEFAULT, TEXT_DEFAULT };
export const BOARD_BACKGROUND = '#ffffff';

/**
 * A VISIBLE overlap on the checked board (owner, 7 Dec 2026; g5.v16 enforce only): two
 * content boxes must share at least this much in BOTH axes, on top of the 100 px² area of
 * the slide check. The area rule alone calls a quarter-pixel contact of two 400-wide lines
 * an overlap. 8 px is the blank band a text box carries on every edge: its rendered height
 * is `lines × fontSize × 1.4 + 8`, so above and below the ink there is
 * `(0.4 × fontSize + 8) / 2` ≥ 7.2 px at the smallest allowed font (16 px), and the board
 * pads a text box by 10 px on each side. Ink meets ink only past the two margins together
 * (≥ 14.4 px), so a contact under 8 px is never visible and 8 px reports early, on the
 * safe side. A formula keeps
 * its declared box (no ink estimate exists for it), so for two formulas 8 px is a
 * tolerance: a quarter of the smallest formula height the screen allows (32 px).
 */
export const MATERIAL_OVERLAP_PX = { x: 8, y: 8 } as const;

const finite = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

/** The pairs of `boxes` the slide check reports, narrowed to the visible ones on request. */
function overlappingPairs(
  boxes: readonly Record<string, unknown>[],
  material: boolean,
): [string, string][] {
  const pairs = findLayoutOverlaps(boxes, MIN_OVERLAP_AREA_PX).map((pair): [string, string] => [
    pair.a,
    pair.b,
  ]);
  if (!material) return pairs;
  const byId = new Map(boxes.map((box) => [String(box.id ?? ''), box]));
  return pairs.filter(([a, b]) => {
    const first = byId.get(a);
    const second = byId.get(b);
    if (!first || !second) return true;
    const left = (box: Record<string, unknown>) => finite(box.left, 0);
    const top = (box: Record<string, unknown>) => finite(box.top, 0);
    const shared = (from: number, to: number) => Math.max(0, to - from);
    const dx = shared(
      Math.max(left(first), left(second)),
      Math.min(left(first) + finite(first.width, 0), left(second) + finite(second.width, 0)),
    );
    const dy = shared(
      Math.max(top(first), top(second)),
      Math.min(top(first) + finite(first.height, 0), top(second) + finite(second.height, 0)),
    );
    return dx >= MATERIAL_OVERLAP_PX.x && dy >= MATERIAL_OVERLAP_PX.y;
  });
}

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number | null {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return null;
  const digits = match[1]!.length === 3 ? [...match[1]!].map((d) => d + d).join('') : match[1]!;
  const [r, g, b] = [0, 2, 4].map((at) => parseInt(digits.slice(at, at + 2), 16));
  return 0.2126 * channel(r!) + 0.7152 * channel(g!) + 0.0722 * channel(b!);
}

/** WCAG contrast ratio of `color` against `background`; null for an unreadable colour. */
export function contrastRatio(color: string, background: string = BOARD_BACKGROUND): number | null {
  const a = luminance(color);
  const b = luminance(background);
  if (a === null || b === null) return null;
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** The content boxes of a phase in the slide-layout shape `findLayoutOverlaps` reads. */
function layoutBoxes(phase: BoardPhase): Record<string, unknown>[] {
  return phase.items.flatMap((item) => {
    if (isText(item)) {
      const width = finite(item.action.width, TEXT_DEFAULT.width);
      const fontSize = finite(item.action.fontSize, TEXT_DEFAULT.fontSize);
      const height = effectiveTextHeight(
        plainText(item.action.content),
        width,
        finite(item.action.height, TEXT_DEFAULT.height),
        fontSize,
      );
      return [
        { id: item.id, type: 'text', left: item.action.x, top: item.action.y, width, height },
      ];
    }
    if (isLatex(item)) {
      const width = finite(item.action.width, LATEX_DEFAULT.width);
      const height = finite(item.action.height, LATEX_DEFAULT.height);
      return [
        { id: item.id, type: 'latex', left: item.action.x, top: item.action.y, width, height },
      ];
    }
    if (isTable(item)) {
      const { x, y, width, height } = item.action;
      return [{ id: item.id, type: 'table', left: x, top: y, width, height }];
    }
    return [];
  });
}

/** The overlapping pairs (prep F-LAY-01 / F-LAY-05 `pairs`). */
export function overlapPairs(phase: BoardPhase): [string, string][] {
  return overlappingPairs(layoutBoxes(phase), false);
}

/**
 * GTP Fix Plan V1.1 E5/E6 (WB10): the overlapping content boxes among the elements ON the
 * board at one playback cursor (the lecture board after a jump's silent prefix replay), so
 * a drawing erased before the cursor never counts and a moved one counts where it stands.
 * A text element uses its effective height (the font size read from its paragraph, else
 * the default); latex and tables keep their box; lines and shapes are not content (as V7).
 */
export function cursorOverlapPairs(
  elements: readonly Record<string, unknown>[],
  options: { material?: boolean } = {},
): [string, string][] {
  const boxes = elements.map((element) => {
    if (element.type !== 'text') return element;
    const content = typeof element.content === 'string' ? element.content : '';
    const size = /font-size:\s*(\d+(?:\.\d+)?)px/.exec(content)?.[1];
    const width = finite(element.width, TEXT_DEFAULT.width);
    const height = effectiveTextHeight(
      plainText(content),
      width,
      finite(element.height, TEXT_DEFAULT.height),
      size ? Number(size) : TEXT_DEFAULT.fontSize,
    );
    return { ...element, width, height };
  });
  return overlappingPairs(boxes, options.material === true);
}

/**
 * GTP Fix Plan V1.1 WB10 (lead ruling, 6 Dec): the overlap pairs of a phase read on the
 * board as it stands after every operation, as playback builds it: a drawing adds its box,
 * `wb_delete` removes it, a `geometric` `wb_transform` moves it, a text transform rewrites
 * it. Each state is checked with {@link cursorOverlapPairs}; a pair counts only when both
 * drawings are on the board together (an erased line and its replacement never are).
 * Every intermediate state is read, so an overlap seen at any cursor is still found.
 */
export function cursorPhaseOverlapPairs(
  phase: BoardPhase,
  options: { material?: boolean } = {},
): [string, string][] {
  const board = new Map<string, Record<string, unknown>>();
  const found = new Map<string, [string, string]>();
  const targetOf = (item: BoardItem): string | null => {
    const id = (item.action as { elementId?: unknown }).elementId;
    return typeof id === 'string' && id ? id : null;
  };
  for (const item of phase.items) {
    if (item.action.type === 'wb_delete') {
      const target = targetOf(item);
      if (target) board.delete(target);
      continue;
    }
    if (isTransform(item)) {
      const target = targetOf(item);
      const element = target ? board.get(target) : undefined;
      if (!target || !element) continue;
      const action = item.action;
      if (action.kind === 'geometric') {
        board.set(target, {
          ...element,
          left: finite(element.left, 0) + finite(action.dx, 0),
          top: finite(element.top, 0) + finite(action.dy, 0),
        });
      } else if (element.type === 'text' && typeof action.content === 'string') {
        const size = /font-size:\s*(\d+(?:\.\d+)?)px/.exec(String(element.content))?.[1];
        board.set(target, {
          ...element,
          content: `<p style="font-size: ${size ?? TEXT_DEFAULT.fontSize}px;">${action.content}</p>`,
        });
      }
    } else {
      const box = layoutBoxes({ items: [item] })[0];
      if (!box) continue;
      const fontSize = isText(item) ? finite(item.action.fontSize, TEXT_DEFAULT.fontSize) : null;
      board.set(item.id, {
        ...box,
        ...(isText(item)
          ? {
              height: finite(item.action.height, TEXT_DEFAULT.height),
              content: `<p style="font-size: ${fontSize}px;">${String(item.action.content ?? '')}</p>`,
            }
          : {}),
      });
    }
    for (const pair of cursorOverlapPairs([...board.values()], options))
      if (!found.has(pair.join('|'))) found.set(pair.join('|'), pair);
  }
  return [...found.values()];
}

/** One drawing on the board at one moment of the occlusion walk. */
interface Standing extends BoardMember {
  /** The stored drawing as it stands now: after each transform, a connector as routed. */
  operation: BoardOperation;
}

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/** A text, a formula or a table: the kinds whose pairs `WB_LAYOUT_OVERLAP` already reads. */
const CONTENT_KINDS: ReadonlySet<string> = new Set(['text', 'latex', 'table']);

const rounded = (value: number): number => Math.round(value * 1000) / 1000;

/** The box a connector is routed from: the element's box as the player draws it. */
function routingBox(operation: BoardOperation): BoardBox | null {
  if (operation.type === 'wb_draw_line') {
    const { startX, startY, endX, endY } = operation;
    if (
      !isFiniteNumber(startX) ||
      !isFiniteNumber(startY) ||
      !isFiniteNumber(endX) ||
      !isFiniteNumber(endY)
    ) {
      return null;
    }
    // A drawn line is at least 1 unit wide and high.
    return {
      x: Math.min(startX, endX),
      y: Math.min(startY, endY),
      width: Math.max(Math.abs(startX - endX), 1),
      height: Math.max(Math.abs(startY - endY), 1),
    };
  }
  const defaults =
    operation.type === 'wb_draw_text'
      ? TEXT_DEFAULT
      : operation.type === 'wb_draw_latex'
        ? LATEX_DEFAULT
        : null;
  const { x, y } = operation;
  const width = operation.width ?? defaults?.width;
  const height = operation.height ?? defaults?.height;
  return isFiniteNumber(x) && isFiniteNumber(y) && isFiniteNumber(width) && isFiniteNumber(height)
    ? { x, y, width, height }
    : null;
}

function standingOf(operation: BoardOperation, id: string): Standing {
  const kind = boardDrawingKindOf(operation);
  // The shared shape of a content box stands at 0 for a coordinate that is not a number.
  // Such a drawing has no box on the board, so it has no shape here.
  const placed = !CONTENT_KINDS.has(kind) || routingBox(operation) !== null;
  return {
    id,
    kind,
    geometry: placed ? geometryOf(operation) : null,
    groupId: boardGroupIdOf(operation),
    ...(kind === 'connector' ? { from: String(operation.from), to: String(operation.to) } : {}),
    operation,
  };
}

/** A connector's line from its two ends where both are on the board, else as stored. */
function routedConnector(
  operation: BoardOperation,
  live: ReadonlyMap<string, Standing>,
): BoardOperation {
  const from = live.get(String(operation.from));
  const to = live.get(String(operation.to));
  const fromBox = from ? routingBox(from.operation) : null;
  const toBox = to ? routingBox(to.operation) : null;
  if (!fromBox || !toBox || String(operation.from) === String(operation.to)) return operation;
  return { ...operation, ...boardConnectorEndpoints(fromBox, toBox) };
}

/** A stored drawing as a transform leaves it, or `null` when it changes nothing. */
function transformedOperation(
  target: Standing,
  action: { kind?: unknown; dx?: unknown; dy?: unknown; latex?: unknown; content?: unknown },
): BoardOperation | null {
  const { operation } = target;
  if (action.kind === 'geometric') {
    const dx = action.dx ?? 0;
    const dy = action.dy ?? 0;
    if (!isFiniteNumber(dx) || !isFiniteNumber(dy)) return null;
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
  if (target.kind === 'latex' && typeof action.latex === 'string') {
    return { ...operation, latex: action.latex };
  }
  if (target.kind === 'text' && typeof action.content === 'string') {
    return { ...operation, content: action.content };
  }
  return null;
}

const sameSegment = (a: BoardOperation, b: BoardOperation): boolean =>
  a.startX === b.startX && a.startY === b.startY && a.endX === b.endX && a.endY === b.endY;

/** The distance from a point to a box (0 inside it). */
function distanceToBox(cx: number, cy: number, box: BoardBox): number {
  const dx = Math.max(box.x - cx, cx - (box.x + box.width), 0);
  const dy = Math.max(box.y - cy, cy - (box.y + box.height), 0);
  return Math.hypot(dx, dy);
}

/** What a material pair measured: a stroke by its length inside, a disc by its distance, two boxes by their shared area. */
function pairMeasure(covering: BoardGeometry, box: BoardBox, inset: boolean): number {
  if (covering.shape === 'box') return rounded(boardOverlapArea(covering.box, box));
  const region = inset ? inkRegionOf(box) : box;
  if (covering.shape === 'stroke') return rounded(strokeLengthInRegion(covering.stroke, region));
  return rounded(distanceToBox(covering.disc.cx, covering.disc.cy, region));
}

/**
 * The material unintended pairs of a phase that `WB_LAYOUT_OVERLAP` does not read, on the
 * board as it stands after every operation. A phase that is not in the legacy format only.
 *
 * This is the Whiteboard Checker's own detector. It reads the stored operations and nothing
 * else: the stored geometry, the stored `groupId` and a connector's stored `from` and `to`.
 * It walks the timeline itself (a drawing adds its shape; a transform moves or rewrites
 * its target, and the connectors bound to a moved drawing are routed again with their
 * labels; a delete removes its target and the connectors bound to it) and compares the
 * pairs itself. The shapes, the predicates with their thresholds, the rigid hull, the
 * verdict and the place of a connector's label are the shared functions of `@openmaic/dsl`,
 * so the checker and the board guard accept and refuse the same pairs.
 *
 * Reported: a line or a marker over a text, formula or table; a connector over any content
 * box, its own end boxes past their edge included; a connector's label over a drawing, or
 * still covered by its own connector; the overlap of two groups' diagrams; one line or
 * marker of a group on another group's diagram. Never reported: two stored content boxes
 * (`WB_LAYOUT_OVERLAP` reads those), lines that cross, a point on a line, markers that
 * touch, and a connector over a line, a marker or a diagram.
 *
 * Two drawings are compared only while both are on the board. A drawing without a valid
 * group id is a group of one. Nothing is moved.
 */
export function cursorPhaseOcclusions(phase: BoardPhase): BoardOcclusionPair[] {
  /** The stored drawings on the board, by id, in the order they were drawn. */
  const live = new Map<string, Standing>();
  /** Each labelled connector's label, by the connector's id. */
  const labels = new Map<string, Standing>();
  const found = new Map<string, BoardOcclusionPair>();

  const record = (
    a: string,
    b: string,
    predicate: BoardOcclusionPair['predicate'],
    measure: number,
  ): void => {
    const key = `${predicate}|${[a, b].sort().join('|')}`;
    if (!found.has(key)) found.set(key, { a, b, predicate, measure });
  };

  const shapesExcept = (connectorId: string): BoardGeometry[] => {
    const shapes: BoardGeometry[] = [];
    for (const drawing of live.values()) {
      if (drawing.id !== connectorId && drawing.geometry) shapes.push(drawing.geometry);
    }
    for (const [owner, label] of labels) {
      if (owner !== connectorId && label.geometry) shapes.push(label.geometry);
    }
    return shapes;
  };

  /**
   * Places a connector's label where the player draws one (a label that is not blank, on a
   * connector with a stored id), against what is on the board at that moment.
   */
  const placeLabel = (connector: Standing): Standing | null => {
    labels.delete(connector.id);
    const { operation } = connector;
    const stroke = connector.geometry?.shape === 'stroke' ? connector.geometry.stroke : null;
    if (connector.kind !== 'connector' || !stroke) return null;
    if (typeof operation.label !== 'string' || operation.label.trim() === '') return null;
    if (typeof operation.elementId !== 'string' || operation.elementId === '') return null;
    const points = Array.isArray(operation.points) ? operation.points : [];
    const arrows = { start: points[0] === 'arrow', end: points[1] === 'arrow' };
    const placed = readableConnectorLabelBox({
      stroke,
      arrows,
      live: shapesExcept(connector.id),
    });
    if (!placed) return null;
    const label: Standing = {
      id: boardConnectorLabelId(connector.id),
      kind: 'label',
      geometry: { shape: 'box', box: placed.box },
      groupId: connector.groupId,
      connector: connector.id,
      operation,
    };
    labels.set(connector.id, label);
    // The label's own connector: its stroke or an arrowhead still meets the label's ink.
    const own = connectorLabelObstruction(placed.box, { stroke, arrows, live: [] });
    if (!own.clear) record(connector.id, label.id, 'connector-label', rounded(own.covered));
    return label;
  };

  const comparePair = (one: Standing, other: Standing): void => {
    if (one === other || !one.geometry || !other.geometry) return;
    // A connector with its own label is read where the label is placed.
    if (one.connector === other.id || other.connector === one.id) return;
    if (CONTENT_KINDS.has(one.kind) && CONTENT_KINDS.has(other.kind)) return;
    const verdict = pairVerdict(one, other, 'expandable');
    if (!verdict.unintended || verdict.predicate === 'none') return;
    // The covering shape first: a stroke or a disc before the box it covers, a label before
    // a stored box, and two labels in the order of their ids.
    const swap =
      one.geometry.shape === 'box' &&
      (other.geometry.shape !== 'box' ||
        (other.kind === 'label' && (one.kind !== 'label' || other.id < one.id)));
    const [covering, covered] = swap ? [other, one] : [one, other];
    if (covered.geometry?.shape !== 'box' || !covering.geometry) return;
    record(
      covering.id,
      covered.id,
      verdict.predicate,
      pairMeasure(covering.geometry, covered.geometry.box, true),
    );
  };

  /** The diagrams of every two groups, read again after each change of the board. */
  const compareGroups = (): void => {
    const groups = new Map<string, Standing[]>();
    for (const drawing of live.values()) {
      const key = drawing.groupId ?? `#${drawing.id}`;
      const members = groups.get(key);
      if (members) members.push(drawing);
      else groups.set(key, [drawing]);
    }
    // A diagram whose hull is not finite is not compared: the shared group verdict reads
    // the hull of each side, and a hull that cannot be formed gives it nothing to read.
    const diagrams = [...groups.values()].filter((members) => {
      if (rigidMembersOf(members).length === 0) return false;
      const hull = rigidHullOf(members);
      return hull !== null && Number.isFinite(hull.width) && Number.isFinite(hull.height);
    });
    for (const [at, first] of diagrams.entries()) {
      for (const second of diagrams.slice(at + 1)) {
        const verdict = groupPairVerdict(first, second);
        if (!verdict.material) continue;
        if (verdict.test === 'hull-hull') {
          record(
            rigidMembersOf(first)[0]!.id,
            rigidMembersOf(second)[0]!.id,
            'hull-hull',
            rounded(boardOverlapArea(rigidHullOf(first)!, rigidHullOf(second)!)),
          );
          continue;
        }
        if (verdict.test !== 'member-hull') continue;
        const [lone, diagram] = first.some((member) => member.id === verdict.member)
          ? [first, second]
          : [second, first];
        const member = lone.find((entry) => entry.id === verdict.member)!;
        const geometry = member.geometry!;
        record(
          member.id,
          rigidMembersOf(diagram)[0]!.id,
          geometry.shape === 'stroke' ? 'stroke-hull' : 'disc-hull',
          pairMeasure(geometry, rigidHullOf(diagram)!, false),
        );
      }
    }
  };

  const compare = (changed: readonly Standing[]): void => {
    const standing = [...live.values(), ...labels.values()];
    for (const one of changed) for (const other of standing) comparePair(one, other);
    compareGroups();
  };

  /** Routes the connectors bound to a moved drawing again, and those bound to them. */
  const follow = (movedId: string): Standing[] => {
    const changed: Standing[] = [];
    const queue = [movedId];
    const visited = new Set<string>();
    while (queue.length > 0) {
      const id = queue.shift()!;
      if (visited.has(id)) continue;
      visited.add(id);
      for (const connector of [...live.values()]) {
        if (connector.kind !== 'connector' || visited.has(connector.id)) continue;
        if (connector.from !== id && connector.to !== id) continue;
        const operation = routedConnector(connector.operation, live);
        if (sameSegment(operation, connector.operation)) continue;
        const next = standingOf(operation, connector.id);
        live.set(next.id, next);
        changed.push(next);
        const label = placeLabel(next);
        if (label) changed.push(label);
        queue.push(next.id);
      }
    }
    return changed;
  };

  for (const item of phase.items) {
    const action = item.action as unknown as BoardOperation;
    if (action.type === 'wb_delete') {
      const target = action.elementId;
      if (typeof target !== 'string') continue;
      // A label is erased by its own id too, as any element of the board is.
      for (const [owner, label] of labels) if (label.id === target) labels.delete(owner);
      if (!live.has(target)) continue;
      const connectors = [...live.values()].filter((drawing) => drawing.kind === 'connector');
      for (const gone of boardErasedWith(target, connectors)) {
        live.delete(gone);
        labels.delete(gone);
      }
      compareGroups();
      continue;
    }
    if (isTransform(item)) {
      const target = live.get(String(action.elementId));
      const operation = target ? transformedOperation(target, item.action) : null;
      if (!target || !operation) continue;
      const next = standingOf(operation, target.id);
      live.set(next.id, next);
      const changed = [next];
      const label = next.kind === 'connector' ? placeLabel(next) : null;
      if (label) changed.push(label);
      changed.push(...follow(next.id));
      compare(changed);
      continue;
    }
    // A drawing stored under an id that is already on the board stands beside it.
    const id = live.has(item.id) ? `${item.id}#${item.position ?? item.index}` : item.id;
    const connector = boardDrawingKindOf(action) === 'connector';
    const drawn = standingOf(connector ? routedConnector(action, live) : action, id);
    live.set(id, drawn);
    const label = placeLabel(drawn);
    compare(label ? [drawn, label] : [drawn]);
  }
  return [...found.values()];
}

const ARABIC = /[ء-ي]/;
const LATIN_EQUATION = /[A-Za-z]\s*=|=\s*[A-Za-z]/;

/**
 * `options.cursor` (GTP V1.1 WB10, the g5.v16 enforce screen only): overlap on the board as
 * it stands at each cursor ({@link cursorPhaseOverlapPairs}); otherwise the whole-phase
 * check, unchanged for every pinned (warn-only) run. `options.material` (owner, 7 Dec 2026,
 * the same screen only): an overlap counts only when it is visible
 * ({@link MATERIAL_OVERLAP_PX}); absent, the 100 px² area rule as before.
 */
export function layoutFindings(
  phase: BoardPhase,
  options: { cursor?: boolean; material?: boolean } = {},
): BoardFinding[] {
  const small: string[] = [];
  const contrast: string[] = [];
  const direction: string[] = [];
  const lowContrast = (color: string | undefined, minimum: number): boolean => {
    const ratio = color ? contrastRatio(color) : null;
    return ratio !== null && ratio < minimum;
  };

  for (const item of phase.items) {
    if (isText(item)) {
      const fontSize = finite(item.action.fontSize, TEXT_DEFAULT.fontSize);
      const text = plainText(item.action.content);
      if (fontSize < 16) small.push(item.id);
      if (lowContrast(item.action.color, fontSize < 24 ? 4.5 : 3)) contrast.push(item.id);
      if (ARABIC.test(text) && LATIN_EQUATION.test(text)) direction.push(item.id);
    } else if (isLatex(item)) {
      const width = finite(item.action.width, LATEX_DEFAULT.width);
      const height = finite(item.action.height, LATEX_DEFAULT.height);
      if (height < 32 || width < 48) small.push(item.id);
      if (lowContrast(item.action.color, 4.5)) contrast.push(item.id);
    } else if (isTable(item)) {
      const rows = Array.isArray(item.action.data) ? item.action.data.length : 0;
      if (rows > 0 && finite(item.action.height, 0) / rows < 36) small.push(item.id);
    } else if (isLine(item)) {
      if (lowContrast(item.action.color, 3)) contrast.push(item.id);
    } else if (isShape(item)) {
      if (lowContrast(item.action.fillColor, 3)) contrast.push(item.id);
    }
  }

  const findings: BoardFinding[] = [];
  const material = options.material === true;
  const pairs = options.cursor
    ? cursorPhaseOverlapPairs(phase, { material })
    : overlappingPairs(layoutBoxes(phase), material);
  if (pairs.length > 0)
    findings.push(finding('WB_LAYOUT_OVERLAP', 'fail', [...new Set(pairs.flat())]));
  if (small.length > 0) findings.push(finding('WB_LAYOUT_TOO_SMALL', 'fail', small));
  if (contrast.length > 0) findings.push(finding('WB_LAYOUT_CONTRAST', 'fail', contrast));
  if (direction.length > 0) findings.push(finding('WB_TEXT_MIXED_DIRECTION', 'fail', direction));
  if (isExpandablePhase(phase)) {
    const occlusions = cursorPhaseOcclusions(phase);
    if (occlusions.length > 0) {
      findings.push({
        ...finding('WB_LAYOUT_OCCLUSION', 'fail', [
          ...new Set(occlusions.flatMap((pair) => [pair.a, pair.b])),
        ]),
        pairs: occlusions,
      });
    }
  }
  return findings;
}
