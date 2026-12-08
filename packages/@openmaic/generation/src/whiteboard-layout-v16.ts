/**
 * The g5.v16 lecture board: groups, the layout sequence and the final detection pass
 * (vertical expandable whiteboard plan v1.4 §4.4; guard stages 4 to 7).
 *
 * The guard hands over the kept operations with their normalised authored geometry: every
 * default applied, every coordinate where the Writer wrote it. Nothing has moved yet.
 *
 * Stage 4, groups. Drawings with the same authored group name are one group. Every other
 * drawing is decided once, in declaration order, by one candidate rule: the first of six
 * signals that yields a candidate group decides, the nearest candidate wins, and an exact
 * tie leaves the drawing alone (`WB_GROUP_AMBIGUOUS`). Every drawing then stores a minted
 * group id, `wbg_N`, numbered by the first drawing of its group.
 *
 * Stage 5, the layout sequence. Only four movements exist:
 * (i)   label fit: a label of a graph that was written with no size takes its own size at
 *       the written `x`, `y`;
 * (ii)  label nudge: a label that is still covered moves up, by at most 40, to the free
 *       place just above what covers it. A label moves once; the labels still covered are
 *       taken again while a round moves one, since a nudge can free another label's place;
 * (iii) row offsets: inside a group of lines, rows move down, in authored order, by one
 *       running offset;
 * (iv)  whole-group translation: one vector for every movable member of a group, to bring
 *       it inside x 20–980 and y 20 or more, or straight down under the groups it covers.
 * No drawing moves sideways alone, none is clamped, dropped, erased or shrunk, and a line
 * or a marker never moves against another line or marker of its group. What these four
 * cannot settle stays exactly as written and is reported (`WB_LAYOUT_UNRESOLVED`).
 *
 * Groups are placed in the order of their first drawing, and a placed group never moves
 * again. A group that covers a placed group moves under it, with three exceptions that
 * leave it where it stands: a move that would not clear what caused it or would not bring
 * the group inside the board (`layout.no-progress`), a number that would not be finite
 * (`layout.non-finite`), and a group whose one line or point lies on another group's diagram
 * (`layout.diagram-overlap`: moving either would take it off the picture it is drawn on).
 * The last one also holds a group that is one line or one marker and nothing else when it
 * crosses a placed group's rigid hull or lies within 40 units of it: the slope arrow that a
 * tie left out of its graph stays on its triangle (owner's ruling, 9 Dec 2026). Where such
 * a line or point stands on the diagram as it was written, the fit into the board's bounds
 * is not applied to it either: it is kept and reported, also outside x 20–980.
 * Two diagrams are read at each moment of the timeline, as the checker reads them: where a
 * line or a marker appears or takes a new place, and where one leaves the board.
 *
 * Stage 7, the final pass ({@link finalBoardFindingsV16}). One detection over the finished
 * board, the connectors and their labels included, so that no material unintended pair
 * leaves the guard without a rule.
 *
 * Whether two drawings cover each other is never decided here: the shapes, the predicates
 * with their thresholds, the rigid hull and the verdict are the shared functions of
 * `@openmaic/dsl`, which the Whiteboard Checker and the player also call. This module only
 * walks the board: over the shared state fold for what is on the board at each moment, and
 * over its own sweep for which pairs to ask about.
 *
 * Pure. No number is bounded: a derived value that is not finite is not applied, and the
 * content stays as written (`layout.non-finite`).
 */
import {
  applyBoardEvent,
  BOARD_BASE,
  boardDrawingKindOf,
  connectorLabelObstruction,
  emptyBoardState,
  geometryOf,
  groupPairVerdict,
  pairVerdict,
  rigidHullOf,
  type BoardBox,
  type BoardGeometry,
  type BoardLiveDrawing,
  type BoardMember,
  type BoardState,
} from '@openmaic/dsl';

import { boardPlainText, boardTextLineWidth } from './board-metrics.js';

type Fields = Record<string, unknown>;

export interface BoardBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** One kept board operation, in stored order. */
export interface BoardLayoutOp {
  /** Index in the model's action list. */
  index: number;
  /** Ordinal of its kept board step (0-based). */
  step: number;
  type: string;
  /** The rebuilt fields, ids minted. Layout writes positions and label sizes in place. */
  fields: Fields;
  /** The minted id of a drawing; null for a transform, a delete and a reference. */
  id: string | null;
  /** The group name the Writer gave this drawing, when it is a valid board name. */
  groupName: string | null;
  /** Whether the Writer wrote a usable `width` and `height`. */
  sized: { width: boolean; height: boolean };
}

export interface BoardLayoutContext {
  /** The valid area: x `left`–`right`, y `top` or more. `bottom` is not read. */
  safe: BoardBounds;
  /** Whether a text is a coordinate pair, `(1، 11)`. */
  isCoordinateLabel: (content: unknown) => boolean;
}

export type BoardLayoutCode =
  | 'WB_LAYOUT_REFLOW'
  | 'WB_LAYOUT_GROUP_MOVE'
  | 'WB_LAYOUT_UNRESOLVED'
  | 'WB_GROUP_AMBIGUOUS'
  | 'WB_GROUP_FALLBACK';

/** One thing layout did or could not do, as evidence. */
export interface BoardLayoutFinding {
  /** The action index of the drawing the finding is recorded on. */
  index: number;
  code: BoardLayoutCode;
  rule: string;
  reason: string;
  /** The drawing's geometry before. */
  original: Record<string, unknown>;
  /** Its geometry after, with the group id and the other drawings concerned. */
  corrected: Record<string, unknown>;
}

/** What stage 5 leaves for the guard and for the final pass. */
export interface BoardLayout {
  findings: BoardLayoutFinding[];
  /** The minted group id of every drawing, by action index. */
  groupIds: Map<number, string>;
  /** The rule that stopped a group's move, by group id. */
  stops: Map<string, string>;
  /** The pairs a finding of stage 5 already names. */
  carried: Set<string>;
  /** The minted ids of the labels. */
  labels: Set<string>;
}

/** Space left under what a moved row, label or group stands below. */
const GAP = 8;
/** A text of at most this many characters is label-class. */
const LABEL_CHARS = 16;
/** A label is "beside" a line or a marker within this distance, and is nudged at most this far. */
const LABEL_REACH = 40;
/** A line or a marker this near a diagram is part of it. */
const DIAGRAM_REACH = 40;
/** `BaseTextElement` pads a text box by 10 on each side. */
const TEXT_PADDING = 20;
/** A coordinate pair written as a formula: `(0,8)`, `A(2, 9)`. */
const LATEX_COORDINATE = /^[A-Za-z]?\(-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?\)$/;
/** The own-size box of a coordinate label written as a formula: 36 high, 14 a character. */
const LATEX_LABEL_HEIGHT = 36;
const LATEX_LABEL_CHAR = 14;
/** The lane of a drawing: its centre left of this is the left half. */
const HALF = 500;
/** One group is translated whole when it is at most this wide. */
const MAX_GROUP_WIDTH = 960;
/** The window the shared fold is given here. Only the camera view reads it. */
const WINDOW = { height: BOARD_BASE.height } as const;

const num = (value: unknown): number => (typeof value === 'number' ? value : NaN);
const finite = (...values: number[]): boolean => values.every(Number.isFinite);

type Kind = 'text' | 'latex' | 'table' | 'line' | 'marker' | 'connector';
type GroupKind = 'coordinate' | 'comparison' | 'stacked' | 'derived';

/** A drawing as it stands during one stretch of the timeline. */
interface Segment {
  /** The stored position it starts at, and the one it ends before. */
  start: number;
  end: number;
  /** The stored drawing as the fold has it then, before any layout offset. */
  operation: Fields;
}

interface Member {
  op: BoardLayoutOp;
  id: string;
  kind: Kind;
  /** Its place among the kept operations. */
  position: number;
  segments: Segment[];
  /** The one offset layout gives it; every stretch of its timeline moves by it. */
  dx: number;
  dy: number;
  /** The size a label fit gives it. */
  width?: number;
  height?: number;
  group: Group;
  label: boolean;
}

interface Group {
  members: Member[];
  name: string | null;
  id: string;
  kind: GroupKind;
}

/** One shape on the board during one stretch of the timeline, as the sweep reads it. */
export interface BoardSweepItem {
  shape: BoardMember;
  start: number;
  end: number;
}

const storedForm = (op: BoardLayoutOp): Fields => ({
  ...op.fields,
  type: op.type,
  ...(op.id ? { elementId: op.id } : {}),
});

/** The bounding box of a shape, stroke width and radius included. */
function inkBounds(geometry: BoardGeometry): BoardBox {
  if (geometry.shape === 'box') return geometry.box;
  // A lone line or marker is its own rigid hull: the shared function gives its ink bounds.
  const hull = rigidHullOf([
    { id: '', kind: geometry.shape === 'stroke' ? 'line' : 'marker', geometry, groupId: null },
  ]);
  if (hull) return hull;
  if (geometry.shape === 'disc') {
    const { cx, cy, r } = geometry.disc;
    return { x: cx - r, y: cy - r, width: 2 * r, height: 2 * r };
  }
  const { startX, startY, endX, endY } = geometry.stroke;
  return {
    x: Math.min(startX, endX),
    y: Math.min(startY, endY),
    width: Math.abs(startX - endX),
    height: Math.abs(startY - endY),
  };
}

/** The gap between two boxes: 0 when they touch or overlap. */
function gapBetween(a: BoardBox, b: BoardBox): number {
  return Math.max(
    0,
    a.x - (b.x + b.width),
    b.x - (a.x + a.width),
    a.y - (b.y + b.height),
    b.y - (a.y + a.height),
  );
}

const unintendedPair = (a: BoardMember, b: BoardMember): boolean =>
  pairVerdict(a, b, 'expandable').unintended;

/**
 * Whether two items form a material unintended pair: both on the board at the same time,
 * one of them a content box. `one` is the item that stands earlier in its list.
 */
function materialTogether(
  one: BoardSweepItem,
  other: BoardSweepItem,
  unintended: (a: BoardMember, b: BoardMember) => boolean,
): boolean {
  if (one.shape.id === other.shape.id) return false;
  if (!(one.start < other.end && other.start < one.end)) return false;
  const first = one.shape.geometry;
  const second = other.shape.geometry;
  if (!first || !second) return false;
  if (first.shape !== 'box' && second.shape !== 'box') return false;
  return unintended(one.shape, other.shape);
}

/**
 * The material unintended pairs among `items`, as index pairs `[earlier, later]` in the
 * order of the list. Two items are compared only where both are on the board at the same
 * time, and only when one of them is a content box: a line with a line, a marker with a
 * line and two markers are never material by themselves.
 *
 * `indexed` sweeps the items in the order of their top and keeps those whose bottom has not
 * been passed, so a tall box stays a candidate for everything its span meets. Without it
 * every pair is asked. The two give the same pairs.
 */
export function boardMaterialPairs(
  items: readonly BoardSweepItem[],
  indexed = true,
  unintended: (a: BoardMember, b: BoardMember) => boolean = unintendedPair,
): [number, number][] {
  const bounds = items.map((item) => (item.shape.geometry ? inkBounds(item.shape.geometry) : null));
  const together = (a: number, b: number): boolean =>
    materialTogether(items[a]!, items[b]!, unintended);
  const pairs: [number, number][] = [];
  if (!indexed) {
    for (let a = 0; a < items.length; a += 1) {
      for (let b = a + 1; b < items.length; b += 1) if (together(a, b)) pairs.push([a, b]);
    }
    return pairs;
  }
  // An item with no shape is never material; one whose top is not a number cannot be
  // ordered, so it is asked against every other item.
  const unordered: number[] = [];
  const ordered: number[] = [];
  bounds.forEach((box, at) => {
    if (!box) return;
    if (Number.isNaN(box.y) || Number.isNaN(box.height)) unordered.push(at);
    else ordered.push(at);
  });
  ordered.sort((a, b) => bounds[a]!.y - bounds[b]!.y || a - b);
  let open: number[] = [];
  for (const at of ordered) {
    const top = bounds[at]!.y;
    open = open.filter((other) => bounds[other]!.y + bounds[other]!.height >= top);
    for (const other of open) {
      const [a, b] = other < at ? [other, at] : [at, other];
      if (together(a, b)) pairs.push([a, b]);
    }
    open.push(at);
  }
  for (const at of unordered) {
    for (let other = 0; other < items.length; other += 1) {
      if (other === at || (unordered.includes(other) && other < at)) continue;
      const [a, b] = other < at ? [other, at] : [at, other];
      if (together(a, b)) pairs.push([a, b]);
    }
  }
  return pairs.sort((one, other) => one[0] - other[0] || one[1] - other[1]);
}

/** The stages 4 and 5 of the guard: groups, then the layout sequence. */
export function layoutBoardV16(
  ops: readonly BoardLayoutOp[],
  ctx: BoardLayoutContext,
): BoardLayout {
  const findings: BoardLayoutFinding[] = [];
  const stops = new Map<string, string>();
  const carried = new Set<string>();

  // The drawings, and the timeline of each one from the shared fold: where it stands and
  // what it holds after each transform, and when a delete takes it.
  const members: Member[] = [];
  const byId = new Map<string, Member>();
  ops.forEach((op, position) => {
    if (!op.id) return;
    const kind = boardDrawingKindOf(storedForm(op));
    if (kind === 'other' || kind === 'label') return;
    const member: Member = {
      op,
      id: op.id,
      kind,
      position,
      segments: [],
      dx: 0,
      dy: 0,
      group: undefined as unknown as Group,
      label: false,
    };
    members.push(member);
    byId.set(member.id, member);
  });
  let board: BoardState = emptyBoardState();
  ops.forEach((op, at) => {
    const action = storedForm(op);
    board = applyBoardEvent(board, { type: 'land', index: at, action, window: WINDOW });
    if (op.id) {
      byId.get(op.id)?.segments.push({ start: at, end: Infinity, operation: action });
    } else if (op.type === 'wb_transform') {
      const target = byId.get(String(op.fields.elementId));
      const open = target?.segments.at(-1);
      const now = target ? board.live.get(target.id)?.operation : undefined;
      if (target && open && open.end === Infinity && now && now !== open.operation) {
        open.end = at;
        target.segments.push({ start: at, end: Infinity, operation: now as Fields });
      }
    } else if (op.type === 'wb_delete') {
      for (const member of members) {
        const open = member.segments.at(-1);
        if (open && open.end === Infinity && !board.live.has(member.id)) open.end = at;
      }
    }
  });

  /** A stretch of a member's timeline where layout has put it. */
  const placedOperation = (member: Member, segment: Segment): Fields => {
    const o = segment.operation;
    if (member.kind === 'line') {
      if (member.dx === 0 && member.dy === 0) return o;
      return {
        ...o,
        startX: num(o.startX) + member.dx,
        startY: num(o.startY) + member.dy,
        endX: num(o.endX) + member.dx,
        endY: num(o.endY) + member.dy,
      };
    }
    return {
      ...o,
      x: num(o.x) + member.dx,
      y: num(o.y) + member.dy,
      ...(member.width !== undefined ? { width: member.width } : {}),
      ...(member.height !== undefined ? { height: member.height } : {}),
    };
  };
  const shapeOf = (member: Member, segment: Segment): BoardMember => ({
    id: member.id,
    kind: member.kind,
    geometry: geometryOf(placedOperation(member, segment)),
    groupId: null,
  });
  const itemsOf = (list: readonly Member[]): (BoardSweepItem & { member: Member })[] =>
    list.flatMap((member) =>
      member.kind === 'connector'
        ? []
        : member.segments.map((segment) => ({
            member,
            shape: shapeOf(member, segment),
            start: segment.start,
            end: segment.end,
          })),
    );
  /** The material unintended pairs among the members of `list`, as member pairs. */
  const pairsAmong = (list: readonly Member[]): [Member, Member][] => {
    const items = itemsOf(list);
    const seen = new Set<string>();
    const pairs: [Member, Member][] = [];
    for (const [a, b] of boardMaterialPairs(items)) {
      const [one, other] =
        items[a]!.member.position < items[b]!.member.position
          ? [items[a]!.member, items[b]!.member]
          : [items[b]!.member, items[a]!.member];
      const key = `${one.id}|${other.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      pairs.push([one, other]);
    }
    return pairs;
  };

  /** A member's geometry where it was written (its first stretch), with its ink bounds. */
  const authored = (member: Member): BoardGeometry | null =>
    member.segments[0] ? geometryOf(member.segments[0].operation) : null;
  const authoredBounds = (member: Member): BoardBox | null => {
    const geometry = authored(member);
    return geometry ? inkBounds(geometry) : null;
  };
  const snapshot = (member: Member): Record<string, unknown> => {
    const first = member.segments[0];
    const o = first ? placedOperation(member, first) : member.op.fields;
    return member.kind === 'line' || member.kind === 'connector'
      ? { startX: o.startX, startY: o.startY, endX: o.endX, endY: o.endY }
      : { x: o.x, y: o.y, width: o.width, height: o.height };
  };
  const record = (
    member: Member,
    code: BoardLayoutCode,
    rule: string,
    reason: string,
    original: Record<string, unknown>,
    extra: Record<string, unknown> = {},
  ): void => {
    findings.push({
      index: member.op.index,
      code,
      rule,
      reason,
      original,
      corrected: { ...snapshot(member), groupId: member.group?.id, ...extra },
    });
  };

  // ── Stage 4: groups ─────────────────────────────────────────────────────────────────
  const drawings = members.filter((member) => member.kind !== 'connector');
  const connectors = members.filter((member) => member.kind === 'connector');
  const freeRigid = drawings.filter((member) => member.kind === 'line' || member.kind === 'marker');
  const regionOf = (member: Member): string =>
    typeof member.op.fields.region === 'string' ? member.op.fields.region : '';
  const chars = (member: Member): number => [...boardPlainText(member.op.fields.content)].length;
  const coordinateTex = (member: Member): string | null => {
    if (member.kind !== 'latex' || typeof member.op.fields.latex !== 'string') return null;
    const tex = member.op.fields.latex.replace(/\s+/g, '');
    return LATEX_COORDINATE.test(tex) ? tex : null;
  };
  /** A label's own box at the written position. */
  const ownBox = (member: Member): BoardBox | null => {
    const x = num(member.op.fields.x);
    const y = num(member.op.fields.y);
    if (member.kind === 'text') {
      const fontSize = num(member.op.fields.fontSize);
      return {
        x,
        y,
        width: Math.max(48, Math.ceil(boardTextLineWidth(chars(member), fontSize)) + TEXT_PADDING),
        height: Math.ceil(fontSize * 1.5) + TEXT_PADDING,
      };
    }
    const tex = coordinateTex(member);
    if (tex === null) return null;
    return {
      x,
      y,
      width: Math.max(48, tex.length * LATEX_LABEL_CHAR + 8),
      height: LATEX_LABEL_HEIGHT,
    };
  };
  /**
   * Label-class content (§4.4.1): a text of at most 16 characters or a coordinate pair; a
   * formula that is a coordinate pair and has no authored size, or the size of its own box.
   * It reads the content only, never a distance.
   */
  const labelClass = (member: Member): boolean => {
    if (member.kind === 'text') {
      return chars(member) <= LABEL_CHARS || ctx.isCoordinateLabel(member.op.fields.content);
    }
    if (member.kind !== 'latex') return false;
    const own = ownBox(member);
    if (!own) return false;
    if (!member.op.sized.width && !member.op.sized.height) return true;
    return member.op.fields.width === own.width && member.op.fields.height === own.height;
  };
  /** The lines and markers a label-class drawing stands beside, by the rule of the old re-flow. */
  const besideLabel = (member: Member): Member[] => {
    const own = labelClass(member) ? ownBox(member) : null;
    if (!own) return [];
    return freeRigid.filter((rigid) => {
      const o = rigid.op.fields;
      const rect: BoardBox =
        rigid.kind === 'line'
          ? {
              x: Math.min(num(o.startX), num(o.endX)) - 6,
              y: Math.min(num(o.startY), num(o.endY)) - 6,
              width: Math.abs(num(o.startX) - num(o.endX)) + 12,
              height: Math.abs(num(o.startY) - num(o.endY)) + 12,
            }
          : {
              x: num(o.x) - 6,
              y: num(o.y) - 6,
              width: num(o.width) + 12,
              height: num(o.height) + 12,
            };
      return gapBetween(own, rect) <= LABEL_REACH;
    });
  };
  /** The other half of a heading pair: a text and the formula or table right after it. */
  const headingPartner = new Map<Member, Member>();
  {
    const stepDrawings = ops.flatMap((op) =>
      op.type === 'wb_refer' ? [] : [op.id ? (byId.get(op.id) ?? null) : null],
    );
    stepDrawings.forEach((lead, at) => {
      const next = stepDrawings[at + 1];
      if (!lead || !next || lead.kind !== 'text') return;
      if (next.kind !== 'latex' && next.kind !== 'table') return;
      if (lead.op.step !== next.op.step) return;
      if (besideLabel(lead).length > 0 || besideLabel(next).length > 0) return;
      headingPartner.set(lead, next);
      headingPartner.set(next, lead);
    });
  }
  const laneOf = (member: Member): 'left' | 'right' | null => {
    const bounds = authoredBounds(member);
    if (!bounds) return null;
    return bounds.x + bounds.width / 2 < HALF ? 'left' : 'right';
  };

  const groups: Group[] = [];
  const startGroup = (member: Member, name: string | null = null): Group => {
    const group: Group = { members: [member], name, id: '', kind: 'stacked' };
    member.group = group;
    groups.push(group);
    return group;
  };
  const join = (member: Member, group: Group): void => {
    member.group = group;
    group.members.push(member);
  };
  const grouped = (member: Member | undefined): Group | null => member?.group ?? null;

  // 1. Explicit groups: the same authored name is one group, whole from the start.
  const named = new Map<string, Group>();
  for (const member of members) {
    const name = member.op.groupName;
    if (name === null) continue;
    const group = named.get(name);
    if (group) join(member, group);
    else named.set(name, startGroup(member, name));
  }

  // 2. Every other drawing, one at a time, in declaration order.
  const distanceTo = (member: Member, group: Group): number => {
    const own = authoredBounds(member);
    let nearest = Infinity;
    if (!own) return nearest;
    for (const other of group.members) {
      if (other === member || other.kind === 'connector') continue;
      const bounds = authoredBounds(other);
      if (bounds) nearest = Math.min(nearest, gapBetween(own, bounds));
    }
    return nearest;
  };
  const unique = (list: (Group | null)[]): Group[] => [
    ...new Set(list.filter((group): group is Group => group !== null)),
  ];
  const holding = (test: (other: Member) => boolean, except: Member): Group[] =>
    groups.filter((group) =>
      group.members.some((other) => other !== except && other.kind !== 'connector' && test(other)),
    );
  for (const member of drawings) {
    if (grouped(member)) continue;
    const region = regionOf(member);
    const signals: (() => Group[])[] = [
      // 1 Declared region.
      () =>
        region === 'graph'
          ? holding((other) => regionOf(other) === 'graph', member)
          : region === 'compare_left' || region === 'compare_right'
            ? holding(
                (other) => ['compare_left', 'compare_right'].includes(regionOf(other)),
                member,
              )
            : [],
      // 2 Authored connector: the groups of the other ends.
      () =>
        unique(
          connectors.flatMap((connector) => {
            const from = byId.get(String(connector.op.fields.from));
            const to = byId.get(String(connector.op.fields.to));
            if (from === member) return [grouped(to)];
            if (to === member) return [grouped(from)];
            return [];
          }),
        ),
      // 3 Label of a point or a line.
      () => unique(besideLabel(member).map((rigid) => grouped(rigid))),
      // 4 Heading.
      () => unique([grouped(headingPartner.get(member))]),
      // 5 Geometry on a diagram: it crosses a group's rigid hull or lies within 40 of it.
      () => {
        if (member.kind !== 'line' && member.kind !== 'marker') return [];
        const own = authoredBounds(member);
        if (!own) return [];
        return groups.filter((group) => {
          const hull = rigidHullOf(
            group.members
              .filter((other) => other !== member)
              .map((other) => ({
                id: other.id,
                kind: other.kind,
                geometry: authored(other),
                groupId: null,
              })),
          );
          return hull !== null && gapBetween(own, hull) <= DIAGRAM_REACH;
        });
      },
      // 6 Same board step, same lane.
      () => {
        const lane = laneOf(member);
        return lane === null
          ? []
          : holding((other) => other.op.step === member.op.step && laneOf(other) === lane, member);
      },
    ];
    let candidates: Group[] = [];
    for (const signal of signals) {
      candidates = signal();
      if (candidates.length > 0) break;
    }
    if (candidates.length === 0) {
      startGroup(member);
      continue;
    }
    const distances = candidates.map((group) => distanceTo(member, group));
    const nearest = Math.min(...distances);
    const winners = candidates.filter((_, at) => distances[at] === nearest);
    if (winners.length === 1) {
      join(member, winners[0]!);
      continue;
    }
    // An exact tie: the engine does not guess between two equal claims.
    startGroup(member);
    findings.push({
      index: member.op.index,
      code: 'WB_GROUP_AMBIGUOUS',
      rule: 'group.tie',
      reason: 'Two groups are equally near this drawing; it was left as a group of its own.',
      original: snapshot(member),
      corrected: snapshot(member),
    });
  }

  // 3. Connectors: no geometry of their own, so no distance.
  const spans: Member[] = [];
  for (const connector of connectors) {
    const from = grouped(byId.get(String(connector.op.fields.from)));
    const to = grouped(byId.get(String(connector.op.fields.to)));
    if (grouped(connector)) {
      const group = connector.group;
      const outside = from !== group || to !== group;
      if (outside && group.members.some((other) => other.kind !== 'connector'))
        spans.push(connector);
      continue;
    }
    if (from && from === to) join(connector, from);
    else startGroup(connector);
  }

  // Kinds, and the ids: numbered by the first drawing of each group.
  for (const group of groups) {
    const parts = group.members.filter((member) => member.kind !== 'connector');
    const regions = new Set(parts.map(regionOf));
    group.kind =
      parts.length === 0
        ? 'derived'
        : parts.some((member) => member.kind === 'line' || member.kind === 'marker') ||
            regions.has('graph')
          ? 'coordinate'
          : regions.has('compare_left') && regions.has('compare_right')
            ? 'comparison'
            : 'stacked';
    group.members.sort((a, b) => a.position - b.position);
  }
  groups.sort((a, b) => a.members[0]!.position - b.members[0]!.position);
  groups.forEach((group, at) => {
    group.id = `wbg_${at + 1}`;
  });
  for (const connector of spans) {
    record(
      connector,
      'WB_GROUP_FALLBACK',
      'group.connector-span',
      'The connector is in the group it names, and one of its ends is in another group.',
      snapshot(connector),
    );
  }
  for (const finding of findings) {
    if (finding.code !== 'WB_GROUP_AMBIGUOUS') continue;
    const member = members.find((entry) => entry.op.index === finding.index)!;
    finding.corrected = { ...finding.corrected, groupId: member.group.id };
  }
  for (const group of groups) {
    if (group.kind !== 'coordinate') continue;
    for (const member of group.members) {
      member.label = (member.kind === 'text' || member.kind === 'latex') && labelClass(member);
    }
  }

  // ── Stage 5: the layout sequence ────────────────────────────────────────────────────
  const partsOf = (group: Group): Member[] =>
    group.members.filter((member) => member.kind !== 'connector');
  /** A member's content box at one stretch, where layout has put it. */
  const boxAt = (member: Member, segment: Segment): BoardBox | null => {
    const geometry = geometryOf(placedOperation(member, segment));
    return geometry?.shape === 'box' ? geometry.box : null;
  };
  /** Every coordinate a member holds, where layout has put it: must stay finite. */
  const coordinatesOf = (member: Member, dx: number, dy: number): number[] =>
    member.segments.flatMap((segment) => {
      const o = placedOperation(member, segment);
      return member.kind === 'line'
        ? [num(o.startX) + dx, num(o.startY) + dy, num(o.endX) + dx, num(o.endY) + dy]
        : [num(o.x) + dx, num(o.y) + dy];
    });

  // Step 3, a graph: its lines and markers are never touched. A label takes its own size
  // (i), and one that is still covered is nudged up (ii).
  const fitLabels = (group: Group): void => {
    const labels = partsOf(group).filter((member) => member.label);
    for (const label of labels) {
      if (label.kind !== 'latex' || label.op.sized.width || label.op.sized.height) continue;
      const own = ownBox(label)!;
      if (label.op.fields.width === own.width && label.op.fields.height === own.height) continue;
      const before = snapshot(label);
      label.width = own.width;
      label.height = own.height;
      record(
        label,
        'WB_LAYOUT_REFLOW',
        'layout.label-fit',
        'The coordinate label had no size; a formula is drawn in the middle of its box, so it took a box of its own size at the written position.',
        before,
      );
    }
    const covered = new Set(pairsAmong(partsOf(group)).flat());
    for (const label of labels) {
      if (label.kind !== 'text' || label.op.sized.width || !covered.has(label)) continue;
      const own = ownBox(label)!;
      const width = num(label.op.fields.width);
      if (!(own.width < width)) continue;
      const before = snapshot(label);
      label.width = own.width;
      if (!label.op.sized.height) {
        label.height = Math.min(num(label.op.fields.height), own.height);
      }
      record(
        label,
        'WB_LAYOUT_REFLOW',
        'layout.label-fit',
        'The short label had no width and its default box covered another drawing; it took a box of its own size at the written position.',
        before,
      );
    }
    /** The nudge (ii) of one covered label; whether it moved. */
    const nudge = (label: Member): boolean => {
      const parts = partsOf(group);
      const hits = pairsAmong(parts)
        .filter((pair) => pair.includes(label))
        .map((pair) => (pair[0] === label ? pair[1] : pair[0]));
      if (hits.length === 0) return false;
      const own = boxAt(label, label.segments[0]!);
      if (!own) return false;
      let top = Infinity;
      for (const hit of hits) {
        for (const segment of hit.segments) {
          const geometry = geometryOf(placedOperation(hit, segment));
          if (!geometry) continue;
          if (geometry.shape === 'box') top = Math.min(top, geometry.box.y);
          else if (geometry.shape === 'disc')
            top = Math.min(top, geometry.disc.cy - geometry.disc.r);
          else {
            const { startY, endY, width } = geometry.stroke;
            top = Math.min(top, Math.min(startY, endY) - width / 2);
          }
        }
      }
      let height = own.height;
      for (const segment of label.segments)
        height = Math.max(height, boxAt(label, segment)?.height ?? 0);
      const above = top - GAP - height;
      const rise = own.y - above;
      if (!(rise > 0 && rise <= LABEL_REACH) || !finite(...coordinatesOf(label, 0, -rise)))
        return false;
      const before = snapshot(label);
      const written = label.dy;
      label.dy -= rise;
      if (pairsAmong(parts).some((pair) => pair.includes(label))) {
        label.dy = written;
        return false;
      }
      record(
        label,
        'WB_LAYOUT_REFLOW',
        'layout.label-nudge',
        'The label was covered and moved to the free place just above, beside its point.',
        before,
      );
      return true;
    };
    // The labels are taken in authored order. A label that moved is free, so it moves once.
    // The nudge of a later label can free the place an earlier one was refused, so the
    // labels that are still covered are taken again until a round moves none: the result
    // then no longer depends on a second reading of the board.
    const nudged = new Set<Member>();
    for (let moved = true; moved; ) {
      moved = false;
      for (const label of labels) {
        if (nudged.has(label) || !nudge(label)) continue;
        nudged.add(label);
        moved = true;
      }
    }
  };

  /** A member's row box: its content box where it was written, at its tallest. */
  const rowBox = (member: Member): BoardBox | null => {
    const first = member.segments[0];
    const box = first ? boxAt(member, first) : null;
    if (!box) return null;
    let height = box.height;
    for (const segment of member.segments) {
      height = Math.max(height, boxAt(member, segment)?.height ?? 0);
    }
    return { ...box, height };
  };
  interface Row {
    members: Member[];
    boxes: BoardBox[];
  }
  /**
   * Rows, in authored order. A member joins the first row it lies beside (their vertical
   * spans overlap by more than half of the smaller height) without sharing horizontal
   * space with any member of it; otherwise it starts a row.
   */
  const rowsOf = (list: readonly Member[]): Row[] => {
    const rows: Row[] = [];
    for (const member of list) {
      const box = rowBox(member);
      if (!box) continue;
      const row = rows.find(
        (entry) =>
          entry.boxes.some((other) => {
            const shared =
              Math.min(box.y + box.height, other.y + other.height) - Math.max(box.y, other.y);
            return shared > Math.min(box.height, other.height) / 2;
          }) &&
          entry.boxes.every(
            (other) =>
              !(Math.min(box.x + box.width, other.x + other.width) - Math.max(box.x, other.x) > 0),
          ),
      );
      if (row) {
        row.members.push(member);
        row.boxes.push(box);
      } else {
        rows.push({ members: [member], boxes: [box] });
      }
    }
    return rows;
  };
  const topOf = (row: Row): number => Math.min(...row.boxes.map((box) => box.y));
  const bottomOf = (row: Row): number => Math.max(...row.boxes.map((box) => box.y + box.height));

  /**
   * Step 3, lines of text: rows move down, in authored order, by one running offset (iii).
   * `units` are the rows in the order of their first member; a unit of two rows is one row
   * pair of a comparison, placed level at the lower of its two places.
   */
  const flow = (group: Group, units: Row[][]): void => {
    const moves = new Map<Member, { dy: number; rule: string }>();
    let delta = 0;
    let previousBottom = -Infinity;
    let previousTop = -Infinity;
    for (const unit of units) {
      const top = Math.max(...unit.map(topOf));
      let placed = top + delta;
      let rule = 'layout.compare-row';
      if (placed < previousBottom) {
        rule = top < previousTop ? 'layout.flow-order' : 'layout.flow-spacing';
        delta += previousBottom + GAP - placed;
        placed = previousBottom + GAP;
      } else if (delta !== 0) {
        rule = 'layout.flow-spacing';
      }
      let bottom = -Infinity;
      for (const row of unit) {
        const dy = placed - topOf(row);
        bottom = Math.max(bottom, bottomOf(row) + dy);
        if (dy !== 0) for (const member of row.members) moves.set(member, { dy, rule });
      }
      previousBottom = bottom;
      previousTop = top;
    }
    if (moves.size === 0) return;
    const safe = [...moves].every(([member, move]) => finite(...coordinatesOf(member, 0, move.dy)));
    if (!safe) {
      stops.set(group.id, 'layout.non-finite');
      record(
        partsOf(group)[0]!,
        'WB_LAYOUT_UNRESOLVED',
        'layout.non-finite',
        'Spacing the rows of this group would give a number that is not finite; every row was left as written.',
        snapshot(partsOf(group)[0]!),
      );
      return;
    }
    for (const [member, move] of moves) {
      const before = snapshot(member);
      member.dy += move.dy;
      record(
        member,
        'WB_LAYOUT_REFLOW',
        move.rule,
        move.rule === 'layout.compare-row'
          ? 'The matching row of the comparison stands lower, so this row moved down to be level with it.'
          : move.rule === 'layout.flow-order'
            ? 'The row was written above an earlier row; it moved down, below it, so the rows read in the order written.'
            : 'The row shared its place with the row before it and moved down, with the rows after it.',
        before,
      );
    }
  };
  const firstPosition = (unit: Row[]): number =>
    Math.min(...unit.flatMap((row) => row.members.map((member) => member.position)));

  for (const group of groups) {
    const parts = partsOf(group);
    if (group.kind === 'coordinate') fitLabels(group);
    else if (group.kind === 'stacked')
      flow(
        group,
        rowsOf(parts).map((row) => [row]),
      );
    else if (group.kind === 'comparison') {
      const left = rowsOf(parts.filter((member) => regionOf(member) === 'compare_left'));
      const right = rowsOf(parts.filter((member) => regionOf(member) === 'compare_right'));
      const units: Row[][] = [];
      for (let k = 0; k < Math.max(left.length, right.length); k += 1) {
        units.push([left[k], right[k]].filter((row): row is Row => row !== undefined));
      }
      for (const member of parts) {
        if (['compare_left', 'compare_right'].includes(regionOf(member))) continue;
        for (const row of rowsOf([member])) units.push([row]);
      }
      flow(
        group,
        units.sort((a, b) => firstPosition(a) - firstPosition(b)),
      );
    }
  }

  // Step 4: the bounds of a group, over every place its movable members take. A content
  // box by its box, a line by its two ends, a marker by its box; no stroke width.
  const boundsOf = (group: Group): BoardBounds | null => {
    const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
    const grow = (x: number, y: number): void => {
      bounds.left = Math.min(bounds.left, x);
      bounds.right = Math.max(bounds.right, x);
      bounds.top = Math.min(bounds.top, y);
      bounds.bottom = Math.max(bounds.bottom, y);
    };
    for (const member of partsOf(group)) {
      for (const segment of member.segments) {
        const o = placedOperation(member, segment);
        if (member.kind === 'line') {
          grow(num(o.startX), num(o.startY));
          grow(num(o.endX), num(o.endY));
          continue;
        }
        const box = member.kind === 'marker' ? null : boxAt(member, segment);
        const width = box ? box.width : num(o.width);
        const height = box ? box.height : num(o.height);
        grow(num(o.x), num(o.y));
        grow(num(o.x) + width, num(o.y) + height);
      }
    }
    return finite(bounds.left, bounds.top, bounds.right, bounds.bottom) ? bounds : null;
  };
  const shift = (group: Group, dx: number, dy: number): void => {
    for (const member of partsOf(group)) {
      member.dx += dx;
      member.dy += dy;
    }
  };
  /** The offsets of a group's members, to put back exactly when a move is not applied. */
  const offsetsOf = (group: Group): [number, number][] =>
    partsOf(group).map((member) => [member.dx, member.dy]);
  const restore = (group: Group, offsets: readonly [number, number][]): void => {
    partsOf(group).forEach((member, at) => {
      [member.dx, member.dy] = offsets[at]!;
    });
  };
  /** The rigid members of a group that are on the board at one moment, as the verdict reads them. */
  const rigidAt = (group: Group, moment: number): BoardMember[] =>
    partsOf(group).flatMap((member) => {
      if (member.kind !== 'line' && member.kind !== 'marker') return [];
      const segment = member.segments.find((entry) => entry.start <= moment && moment < entry.end);
      return segment ? [shapeOf(member, segment)] : [];
    });
  /**
   * The moments the diagrams of two groups are read at: where a line or a marker of either
   * appears or takes a new place, and where one leaves the board. A diagram that loses a line
   * to a delete is another diagram from then on, as the Whiteboard Checker reads it.
   */
  const momentsOf = (one: Group, other: Group): number[] => [
    ...new Set(
      [...partsOf(one), ...partsOf(other)]
        .filter((member) => member.kind === 'line' || member.kind === 'marker')
        .flatMap((member) =>
          member.segments.flatMap((segment) =>
            Number.isFinite(segment.end) ? [segment.start, segment.end] : [segment.start],
          ),
        ),
    ),
  ];
  interface Conflict {
    group: Group;
    /** `pair`: two drawings; `hull`: two diagrams; `member`: one line or point on a diagram. */
    kind: 'pair' | 'hull' | 'member';
    key: string;
    ids: string[];
    on: Member;
    /**
     * `member` only: the line or point is the one rigid member its group ever has, not the
     * first line of a diagram that is still being drawn.
     */
    alone?: boolean;
  }
  const rigidCount = (group: Group): number =>
    partsOf(group).filter((member) => member.kind === 'line' || member.kind === 'marker').length;
  /** A member's shape where layout has put it, as it first appears. */
  const placedGeometry = (member: Member): BoardGeometry | null =>
    member.segments[0] ? geometryOf(placedOperation(member, member.segments[0])) : null;
  /**
   * Whether a group is one line or one marker and nothing else, standing on a placed
   * group's diagram by the relation of detection signal 5, read where both stand now: it
   * crosses that group's rigid hull or lies within 40 units of it. Such a line or point is
   * its own group only by a tie or by its name, and the picture it belongs to is there.
   */
  const aloneOnDiagram = (group: Group, placed: readonly Group[]): boolean => {
    const parts = partsOf(group);
    const lone = parts.length === 1 ? parts[0]! : null;
    if (!lone || (lone.kind !== 'line' && lone.kind !== 'marker')) return false;
    const geometry = placedGeometry(lone);
    if (!geometry) return false;
    const own = inkBounds(geometry);
    return placed.some((other) => {
      const hull = rigidHullOf(
        partsOf(other).map((member) => ({
          id: member.id,
          kind: member.kind,
          geometry: placedGeometry(member),
          groupId: null,
        })),
      );
      return hull !== null && gapBetween(own, hull) <= DIAGRAM_REACH;
    });
  };
  /** One stretch of a drawing, with the vertical span of its ink (`null`: it has no shape). */
  interface SpannedItem extends BoardSweepItem {
    member: Member;
    span: { top: number; bottom: number; ordered: boolean } | null;
  }
  const spannedItemsOf = (list: readonly Member[]): SpannedItem[] =>
    itemsOf(list).map((item) => {
      const box = item.shape.geometry ? inkBounds(item.shape.geometry) : null;
      return {
        ...item,
        span: box && {
          top: box.y,
          bottom: box.y + box.height,
          ordered: !Number.isNaN(box.y) && !Number.isNaN(box.height),
        },
      };
    });
  // What step 5 has placed. A placed group never moves again, so its stretches, the bottom
  // of its bounds and whether it holds a line or a marker are read once, when it is placed.
  const placed: Group[] = [];
  const placedItems: SpannedItem[] = [];
  const placedDiagrams: Group[] = [];
  const placedBottom = new Map<Group, number>();
  /**
   * What `candidate` covers of the groups already placed, where it stands now. Only a
   * drawing of the candidate against a drawing of a placed group is asked: two placed
   * drawings were settled when the later of them was placed. The pairs, and their order,
   * are those the sweep of `boardMaterialPairs` gives for the placed drawings followed by
   * the candidate's: a pair is asked where the vertical spans of the two meet.
   */
  const conflictsWith = (candidate: Group): Conflict[] => {
    const conflicts: Conflict[] = [];
    const own = spannedItemsOf(partsOf(candidate));
    const asked = new Set<string>();
    for (const theirs of placedItems) {
      if (!theirs.span) continue;
      for (const mine of own) {
        if (!mine.span) continue;
        if (theirs.span.ordered && mine.span.ordered) {
          // The one whose top comes first (the placed one when the tops are equal) must
          // reach down to the top of the other.
          const meet =
            theirs.span.top <= mine.span.top
              ? theirs.span.bottom >= mine.span.top
              : mine.span.bottom >= theirs.span.top;
          if (!meet) continue;
        }
        if (!materialTogether(theirs, mine, unintendedPair)) continue;
        const key = `pair|${[theirs.member.id, mine.member.id].sort().join('|')}`;
        if (asked.has(key)) continue;
        asked.add(key);
        conflicts.push({
          group: theirs.member.group,
          kind: 'pair',
          key,
          ids: [theirs.member.id, mine.member.id],
          on: mine.member,
        });
      }
    }
    // The diagrams: only where both groups hold a line or a marker.
    for (const group of rigidCount(candidate) > 0 ? placedDiagrams : []) {
      const seen = new Set<string>();
      for (const moment of momentsOf(candidate, group)) {
        const mine = rigidAt(candidate, moment);
        const theirs = rigidAt(group, moment);
        if (mine.length === 0 || theirs.length === 0) continue;
        const verdict = groupPairVerdict(mine, theirs);
        if (!verdict.material) continue;
        let conflict: Conflict;
        if (verdict.test === 'hull-hull') {
          conflict = {
            group,
            kind: 'hull',
            key: `hull|${[candidate.id, group.id].sort().join('|')}`,
            ids: [theirs[0]!.id, mine[0]!.id],
            on: byId.get(mine[0]!.id)!,
          };
        } else if (verdict.test === 'member-hull') {
          // The lone line or point may be of either group; the diagram is the other one.
          const lone = verdict.member;
          const ownLone = mine.some((entry) => entry.id === lone);
          conflict = {
            group,
            kind: 'member',
            key: `member|${lone}|${ownLone ? group.id : candidate.id}`,
            ids: [lone, (ownLone ? theirs : mine)[0]!.id],
            on: byId.get(lone)!,
            alone: rigidCount(ownLone ? candidate : group) === 1,
          };
        } else continue;
        if (seen.has(conflict.key)) continue;
        seen.add(conflict.key);
        conflicts.push(conflict);
      }
    }
    return conflicts;
  };

  // Step 5: groups are placed in the order of their first drawing. A placed group never
  // moves again, and a group of connectors alone is never a candidate.
  const STOP_REASONS: Readonly<Record<string, string>> = {
    'layout.group-too-wide':
      'The group is wider than the board allows; it was kept as written, not moved and not clamped.',
    'layout.no-progress':
      'Moving the group down would not take it clear of what it covers; it was left as written.',
    'layout.non-finite':
      'Moving the group would give a number that is not finite; it was left as written.',
    'layout.diagram-overlap':
      'One line or point lies on another group’s diagram, so neither group was moved; what else they cover stays as written.',
  };
  for (const group of groups) {
    if (group.kind === 'derived') continue;
    const parts = partsOf(group);
    const lead = parts[0]!;
    const before = snapshot(lead);
    /** Where step 3 left the members: a move that is not applied puts every one back here. */
    const afterStep3 = offsetsOf(group);
    let stop: string | null = stops.get(group.id) ?? null;
    /** The sentence of a stop that is not the usual one of its rule. */
    let stopReason: string | null = null;
    let dx = 0;
    let dy = 0;
    let fitted = false;
    let lowered = false;
    /**
     * Whether the group is, where it stands now, the line or the point of a placed group's
     * diagram: the one rigid member its group ever has lies materially on that diagram, or
     * the group is one line or one marker alone on it or within 40 units of it.
     */
    const onDiagram = (found: readonly Conflict[]): boolean =>
      found.some((conflict) => conflict.kind === 'member' && conflict.alone) ||
      aloneOnDiagram(group, placed);
    /**
     * Whether the group's OWN line or point is that, where the group was written: the one
     * rigid member it ever has lies on a placed diagram, or the group is one line or one
     * marker alone on it or beside it. A placed group's lone line on this group's diagram
     * (an underline under a later graph) is not this case: the later graph is fitted.
     */
    const ownOnDiagram = (found: readonly Conflict[]): boolean =>
      found.some(
        (conflict) => conflict.kind === 'member' && conflict.alone && conflict.on.group === group,
      ) || aloneOnDiagram(group, placed);
    /** It is that where it was written, and stands outside the bounds: it is not fitted. */
    let heldOutside = false;

    // 5a: fit into the width and the top.
    const bounds = boundsOf(group);
    if (!bounds) stop = 'layout.non-finite';
    else if (
      bounds.left < ctx.safe.left ||
      bounds.right > ctx.safe.right ||
      bounds.top < ctx.safe.top
    ) {
      if (bounds.right - bounds.left > MAX_GROUP_WIDTH) stop = stop ?? 'layout.group-too-wide';
      else if (!stop && ownOnDiagram(conflictsWith(group))) {
        // A line or a point drawn on a diagram is part of that picture where it was written.
        // The fit would move it against the diagram's own lines, so no part of a move is
        // applied to it: it is kept as written and reported.
        heldOutside = true;
      } else if (!stop) {
        // The smallest vector that brings the bounds inside. A sum can miss its target by
        // the last digit, so the bounds are read again until they hold.
        for (let round = 0; round < 4; round += 1) {
          const now = boundsOf(group);
          if (!now) break;
          const stepX =
            now.left < ctx.safe.left
              ? ctx.safe.left - now.left
              : now.right > ctx.safe.right
                ? ctx.safe.right - now.right
                : 0;
          const stepY = now.top < ctx.safe.top ? ctx.safe.top - now.top : 0;
          if (stepX === 0 && stepY === 0) break;
          shift(group, stepX, stepY);
          dx += stepX;
          dy += stepY;
        }
        fitted = dx !== 0 || dy !== 0;
        const after = boundsOf(group);
        const inside =
          after !== null &&
          after.left >= ctx.safe.left &&
          after.right <= ctx.safe.right &&
          after.top >= ctx.safe.top;
        if (!parts.every((member) => finite(...coordinatesOf(member, 0, 0))) || !after) {
          stop = 'layout.non-finite';
        } else if (!inside) {
          // The one vector cannot bring the group inside: its numbers are so large that the
          // sum no longer holds the last units. A fit that does not fit is not applied.
          stop = 'layout.no-progress';
          stopReason =
            'The group stands outside the board, and its numbers are too large for one move to bring it inside; it was left as written.';
        }
        if (stop) {
          restore(group, afterStep3);
          dx = 0;
          dy = 0;
          fitted = false;
        }
      }
    }

    /** The part of the vector the fit of 5a gave. */
    const fit = { dx, dy };

    // 5b: straight down, as one unit, under the placed groups it covers.
    let conflicts = conflictsWith(group);
    // One line or one point on a diagram is never a reason to move, and where it stands it
    // is a reason not to move down: that would take the line or the point away from the
    // picture it is drawn on. The group is placed where it stands, and what else it covers
    // is reported. This holds for a group whose one line or point it is, not for the first
    // line of a second diagram, which is on the first one only until its own diagram is
    // drawn. It holds too for a group that is one line or one marker alone and stands on a
    // placed diagram or within 40 units of it (a slope arrow that a tie left out of its
    // graph), also when the line is not materially on the hull itself.
    //
    // Where the group stood on the diagram as it was written, the fit of 5a was not applied
    // either (`heldOutside`). Where it stands on the diagram only after that fit, the fit
    // is about the board's bounds alone and stays.
    const covers = conflicts.some((conflict) => conflict.kind !== 'member');
    const held = !stop && (heldOutside || (covers && onDiagram(conflicts)));
    if (!stop && !held) {
      for (let round = 0; round <= placed.length; round += 1) {
        const causes = conflicts.filter((conflict) => conflict.kind !== 'member');
        if (causes.length === 0) break;
        const top = boundsOf(group)?.top ?? NaN;
        const target =
          Math.max(...causes.map((conflict) => placedBottom.get(conflict.group) ?? NaN)) + GAP;
        const down = target - top;
        if (!finite(top, target, down)) {
          stop = 'layout.non-finite';
          break;
        }
        if (!(down > 0 && top + down > top)) {
          stop = 'layout.no-progress';
          break;
        }
        if (!parts.every((member) => finite(...coordinatesOf(member, 0, down)))) {
          stop = 'layout.non-finite';
          break;
        }
        shift(group, 0, down);
        const after = conflictsWith(group);
        if (after.some((conflict) => causes.some((cause) => cause.key === conflict.key))) {
          stop = 'layout.no-progress';
          break;
        }
        dy += down;
        lowered = true;
        conflicts = after;
      }
      // Each move puts the group under a placed group, so the rounds above settle it.
      if (!stop && conflicts.some((conflict) => conflict.kind !== 'member')) {
        stop = 'layout.no-progress';
      }
    }
    if (stop) {
      // A move that is not applied is not applied in any part, the fit included: every
      // member is back where step 3 left it.
      restore(group, afterStep3);
      dx = 0;
      dy = 0;
      fitted = false;
      lowered = false;
      conflicts = conflictsWith(group);
    }

    if (stop) {
      stops.set(group.id, stop);
      const remaining = conflicts.filter((conflict) => conflict.kind !== 'member');
      // The group itself, once: always when it stays outside the board (too wide, or a fit
      // that does not fit), and otherwise when no pair is left to carry the rule.
      const alreadySaid = findings.some(
        (entry) => entry.index === lead.op.index && entry.rule === stop,
      );
      const outside = stop === 'layout.group-too-wide' || stopReason !== null;
      if (!alreadySaid && (outside || remaining.length === 0)) {
        record(lead, 'WB_LAYOUT_UNRESOLVED', stop, stopReason ?? STOP_REASONS[stop]!, before);
      }
      // A pair with a placed group that stays because this group was not moved.
      for (const conflict of remaining) {
        if (carried.has(conflict.key)) continue;
        carried.add(conflict.key);
        record(
          conflict.on,
          'WB_LAYOUT_UNRESOLVED',
          stop,
          STOP_REASONS[stop]!,
          snapshot(conflict.on),
          { elementIds: conflict.ids },
        );
      }
    } else {
      // One vector moved every member. Its two parts are recorded apart, each under its own
      // rule, so a sideways part is never read as a move down.
      if (fitted) {
        record(
          lead,
          'WB_LAYOUT_GROUP_MOVE',
          'layout.group-fit',
          'The group stood outside the board’s width or above its top and moved as one unit, inside.',
          before,
          { dx: fit.dx, dy: fit.dy },
        );
      }
      if (lowered) {
        record(
          lead,
          'WB_LAYOUT_GROUP_MOVE',
          'layout.group-down',
          'The group covered a group placed before it and moved down as one unit, under it.',
          before,
          { dx: 0, dy: dy - fit.dy },
        );
      }
      if (held) {
        stops.set(group.id, 'layout.diagram-overlap');
        // The group itself, once, when it stays outside the board.
        if (heldOutside) {
          record(
            lead,
            'WB_LAYOUT_UNRESOLVED',
            'layout.diagram-overlap',
            'One line or point stands on another group’s diagram and outside the board’s width or above its top; fitting it inside would move it against that diagram, so it was kept as written.',
            before,
          );
        }
        // The pairs that stay because the group was not moved down.
        for (const conflict of conflicts) {
          if (conflict.kind === 'member' || carried.has(conflict.key)) continue;
          carried.add(conflict.key);
          record(
            conflict.on,
            'WB_LAYOUT_UNRESOLVED',
            'layout.diagram-overlap',
            STOP_REASONS['layout.diagram-overlap']!,
            snapshot(conflict.on),
            { elementIds: conflict.ids },
          );
        }
      }
    }
    // One line or one point on another group's diagram: reported, never a reason to move.
    for (const conflict of conflicts) {
      if (conflict.kind !== 'member' || carried.has(conflict.key)) continue;
      carried.add(conflict.key);
      record(
        byId.get(conflict.ids[0]!) ?? conflict.on,
        'WB_LAYOUT_UNRESOLVED',
        'layout.diagram-overlap',
        'One line or point of a group lies on another group’s diagram; moving it could break the picture, so it was kept.',
        snapshot(byId.get(conflict.ids[0]!) ?? conflict.on),
        { elementIds: conflict.ids },
      );
    }
    placed.push(group);
    placedItems.push(...spannedItemsOf(parts));
    if (rigidCount(group) > 0) placedDiagrams.push(group);
    placedBottom.set(group, boundsOf(group)?.bottom ?? NaN);
  }

  // The result is written back: one offset for each member, and a label's own size.
  for (const member of members) {
    if (member.kind === 'connector') continue;
    const fields = member.op.fields;
    if (member.kind === 'line') {
      if (member.dx !== 0 || member.dy !== 0) {
        fields.startX = num(fields.startX) + member.dx;
        fields.startY = num(fields.startY) + member.dy;
        fields.endX = num(fields.endX) + member.dx;
        fields.endY = num(fields.endY) + member.dy;
      }
      continue;
    }
    if (member.dx !== 0) fields.x = num(fields.x) + member.dx;
    if (member.dy !== 0) fields.y = num(fields.y) + member.dy;
    if (member.width !== undefined) fields.width = member.width;
    if (member.height !== undefined) fields.height = member.height;
  }
  // A finding shows the drawing where it stands in the end.
  for (const finding of findings) {
    const member = members.find((entry) => entry.op.index === finding.index);
    if (member) finding.corrected = { ...finding.corrected, ...snapshot(member) };
  }

  return {
    findings,
    groupIds: new Map(members.map((member) => [member.op.index, member.group.id])),
    stops,
    carried,
    labels: new Set(members.filter((member) => member.label).map((member) => member.id)),
  };
}

/** One drawing on the finished board during one stretch of its timeline. */
interface Standing extends BoardSweepItem {
  drawing: BoardLiveDrawing;
  /** Whether this is the drawing as it first appeared (no transform, no re-route yet). */
  initial: boolean;
}

/** The finished board's timeline, from the shared fold: every drawing, connector and label. */
function standingOf(stored: readonly Fields[]): Standing[] {
  let board: BoardState = emptyBoardState('expandable');
  const open = new Map<string, Standing>();
  const seen = new Set<string>();
  const items: Standing[] = [];
  stored.forEach((action, at) => {
    board = applyBoardEvent(board, { type: 'land', index: at, action, window: WINDOW });
    for (const [id, item] of open) {
      if (board.live.get(id) === item.drawing) continue;
      item.end = at;
      open.delete(id);
    }
    for (const [id, drawing] of board.live) {
      if (open.has(id)) continue;
      const item: Standing = {
        drawing,
        shape: drawing,
        start: at,
        end: Infinity,
        initial: !seen.has(id),
      };
      seen.add(id);
      open.set(id, item);
      items.push(item);
    }
  });
  return items;
}

const ownLabel = (a: BoardMember, b: BoardMember): boolean =>
  (a.kind === 'label' && a.connector === b.id) || (b.kind === 'label' && b.connector === a.id);

/**
 * The material unintended pairs of a stored board, as `earlier|later` id pairs: every
 * drawing, connector and label, over the whole timeline. A connector with its own label is
 * not a pair here (the label's place is read on its own). `indexed` chooses the sweep or
 * the plain pair-by-pair comparison; the two give the same pairs.
 */
export function boardMaterialPairKeysV16(stored: readonly Fields[], indexed = true): string[] {
  const items = standingOf(stored);
  const keys = new Set<string>();
  for (const [a, b] of boardMaterialPairs(
    items,
    indexed,
    (one, other) => !ownLabel(one, other) && pairVerdict(one, other, 'expandable').unintended,
  )) {
    keys.add(`${items[a]!.shape.id}|${items[b]!.shape.id}`);
  }
  return [...keys].sort();
}

/**
 * Guard stage 7: one detection over the finished board, derived geometry included. Every
 * material unintended pair that stage 5 did not already name is recorded here with the
 * rule of its row; nothing is moved.
 *
 * `ops` are the kept operations after the connectors were routed, with their group ids.
 */
export function finalBoardFindingsV16(
  ops: readonly BoardLayoutOp[],
  layout: BoardLayout,
): BoardLayoutFinding[] {
  const findings: BoardLayoutFinding[] = [];
  const stored = ops.map(storedForm);
  const items = standingOf(stored);
  const indexOf = new Map<string, number>();
  const opOf = new Map<string, BoardLayoutOp>();
  ops.forEach((op) => {
    if (!op.id) return;
    indexOf.set(op.id, op.index);
    opOf.set(op.id, op);
  });
  /** The stored drawing an id belongs to: a label (`<connector id>_label`) is its connector's. */
  const ownerOfId = (id: string): string => (id.endsWith('_label') ? id.slice(0, -6) : id);
  const order = (id: string): number => indexOf.get(id) ?? -1;
  const groupOrder = (groupId: string | null): number =>
    groupId ? Number(groupId.slice('wbg_'.length)) : Infinity;
  const snapshot = (id: string): Record<string, unknown> => {
    const fields = opOf.get(id)?.fields ?? {};
    return fields.startX !== undefined
      ? { startX: fields.startX, startY: fields.startY, endX: fields.endX, endY: fields.endY }
      : { x: fields.x, y: fields.y, width: fields.width, height: fields.height };
  };
  const seen = new Set<string>();
  const report = (key: string, on: string, rule: string, reason: string, ids: string[]): void => {
    if (seen.has(key) || layout.carried.has(key)) return;
    seen.add(key);
    const owner = opOf.has(on) ? on : ids.map(ownerOfId).find((id) => opOf.has(id));
    if (owner === undefined) return;
    findings.push({
      index: indexOf.get(owner)!,
      code: 'WB_LAYOUT_UNRESOLVED',
      rule,
      reason,
      original: snapshot(owner),
      corrected: {
        ...snapshot(owner),
        groupId: opOf.get(owner)?.fields.groupId,
        elementIds: ids,
      },
    });
  };
  const REASONS: Readonly<Record<string, string>> = {
    'layout.rigid-overlap':
      'Two drawings of one group cover each other and no movement may separate them; both were kept as written.',
    'layout.label-no-room':
      'The label is covered and has no free place within reach above; it was kept as written.',
    'layout.line-over-content':
      'A line or a marker covers a text, formula or table of its own group; both were kept as written.',
    'layout.transform-collision':
      'Two drawings of one group cover each other only after a written transform; both were kept as written.',
    'layout.connector-crossing':
      'The connector’s line crosses a text, formula or table; a connector follows its two ends and is never moved.',
    'layout.connector-label-covered':
      'The connector’s label has no clear place: its own line or another drawing still covers it.',
    'layout.diagram-overlap':
      'One line or point of a group lies on another group’s diagram; moving it could break the picture, so it was kept.',
    'layout.group-too-wide':
      'The group is wider than the board allows; it was kept as written, not moved and not clamped.',
    'layout.no-progress':
      'Moving the group down would not take it clear of what it covers; it was left as written.',
    'layout.non-finite':
      'Moving the group would give a number that is not finite; it was left as written.',
  };

  // Pairs of two shapes, one of them a content box or a label.
  const pairs = boardMaterialPairs(
    items,
    true,
    (one, other) => !ownLabel(one, other) && pairVerdict(one, other, 'expandable').unintended,
  );
  /** Whether a pair is material while both drawings are still as they first appeared. */
  const fromTheStart = new Set<string>();
  const pairKey = (a: BoardMember, b: BoardMember): string =>
    `pair|${[a.id, b.id].sort().join('|')}`;
  for (const [a, b] of pairs) {
    if (items[a]!.initial && items[b]!.initial) {
      fromTheStart.add(pairKey(items[a]!.shape, items[b]!.shape));
    }
  }
  for (const [a, b] of pairs) {
    const one = items[a]!.shape;
    const other = items[b]!.shape;
    const key = pairKey(one, other);
    const ids = [one.id, other.id].sort((x, y) => order(ownerOfId(x)) - order(ownerOfId(y)));
    const later = ownerOfId(ids[1]!);
    let rule: string;
    if (one.kind === 'label' || other.kind === 'label') rule = 'layout.connector-label-covered';
    else if (one.kind === 'connector' || other.kind === 'connector')
      rule = 'layout.connector-crossing';
    else if (one.groupId !== other.groupId) {
      // Two groups: the pair is left because the later group was not moved.
      const candidate =
        groupOrder(one.groupId) > groupOrder(other.groupId) ? one.groupId : other.groupId;
      rule =
        layout.stops.get(candidate ?? '') ??
        (one.geometry?.shape === 'box' && other.geometry?.shape === 'box'
          ? 'layout.rigid-overlap'
          : 'layout.line-over-content');
    } else if (layout.stops.get(one.groupId ?? '') === 'layout.non-finite') {
      // The rows of this group could not be spaced.
      rule = 'layout.non-finite';
    } else if (!fromTheStart.has(key)) rule = 'layout.transform-collision';
    else if (layout.labels.has(one.id) || layout.labels.has(other.id))
      rule = 'layout.label-no-room';
    else if (one.geometry?.shape === 'box' && other.geometry?.shape === 'box') {
      rule = 'layout.rigid-overlap';
    } else rule = 'layout.line-over-content';
    // A label with no room is recorded on the label, whichever of the two was drawn later.
    const on = rule === 'layout.label-no-room' && !layout.labels.has(later) ? ids[0]! : later;
    report(key, on, rule, REASONS[rule]!, ids);
  }

  // A connector's label against its own line and arrowheads.
  for (const label of items) {
    if (label.shape.kind !== 'label' || label.shape.geometry?.shape !== 'box') continue;
    for (const connector of items) {
      if (connector.shape.id !== label.shape.connector) continue;
      if (!(connector.start < label.end && label.start < connector.end)) continue;
      const stroke =
        connector.shape.geometry?.shape === 'stroke' ? connector.shape.geometry.stroke : null;
      if (!stroke) continue;
      const points = Array.isArray(connector.drawing.operation.points)
        ? connector.drawing.operation.points
        : [];
      const obstruction = connectorLabelObstruction(label.shape.geometry.box, {
        stroke,
        arrows: { start: points[0] === 'arrow', end: points[1] === 'arrow' },
        live: [],
      });
      if (obstruction.clear) continue;
      report(
        `own-label|${connector.shape.id}`,
        connector.shape.id,
        'layout.connector-label-covered',
        REASONS['layout.connector-label-covered']!,
        [connector.shape.id, label.shape.id],
      );
    }
  }

  // The diagrams of every two groups, at each moment one of their lines or markers appears,
  // takes a new place or leaves the board.
  const rigid = items.filter((item) => item.shape.kind === 'line' || item.shape.kind === 'marker');
  const byGroup = new Map<string, Standing[]>();
  for (const item of rigid) {
    const key = item.shape.groupId ?? `#${item.shape.id}`;
    const list = byGroup.get(key);
    if (list) list.push(item);
    else byGroup.set(key, [item]);
  }
  const diagrams = [...byGroup];
  for (const [at, [firstId, first]] of diagrams.entries()) {
    for (const [secondId, second] of diagrams.slice(at + 1)) {
      const moments = [
        ...new Set(
          [...first, ...second].flatMap((item) =>
            Number.isFinite(item.end) ? [item.start, item.end] : [item.start],
          ),
        ),
      ];
      for (const moment of moments) {
        const one = first.filter((item) => item.start <= moment && moment < item.end);
        const other = second.filter((item) => item.start <= moment && moment < item.end);
        if (one.length === 0 || other.length === 0) continue;
        const verdict = groupPairVerdict(
          one.map((item) => item.shape),
          other.map((item) => item.shape),
        );
        if (!verdict.material) continue;
        if (verdict.test === 'hull-hull') {
          const candidate = groupOrder(firstId) > groupOrder(secondId) ? firstId : secondId;
          const rule = layout.stops.get(candidate) ?? 'layout.no-progress';
          const ids = [one[0]!.shape.id, other[0]!.shape.id].sort((x, y) => order(x) - order(y));
          report(
            `hull|${[firstId, secondId].sort().join('|')}`,
            ids[1]!,
            rule,
            REASONS[rule]!,
            ids,
          );
        } else if (verdict.test === 'member-hull') {
          const lone = one.some((item) => item.shape.id === verdict.member);
          const diagram = lone ? other : one;
          report(
            `member|${verdict.member}|${lone ? secondId : firstId}`,
            verdict.member,
            'layout.diagram-overlap',
            REASONS['layout.diagram-overlap']!,
            [verdict.member, diagram[0]!.shape.id],
          );
        }
      }
    }
  }
  return findings;
}
