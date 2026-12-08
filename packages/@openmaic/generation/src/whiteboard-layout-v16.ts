/**
 * The g5.v16 lecture board re-flow (owner, 7 Dec 2026: math 214 lost six boards to lines
 * the guard itself had laid on top of each other; revised 8 Dec 2026 on the real boards of
 * lesson 336, see `test/fixtures/whiteboard-guard-v16/lesson-336-boards.json`).
 *
 * The guard first places a board exactly as before. This module then measures the content
 * boxes (text, formula, table) with the shared estimate (`board-metrics.ts`, the numbers of
 * the Teaching Engine's layout screen) as playback builds the board: a drawing erased by
 * the writer's own `wb_delete` no longer counts. A board with no overlapping pair is
 * returned UNTOUCHED (one exception, rule L). Only on a real overlap:
 *
 * 0. a short text label beside a graph, written without a `width`, gets a box of its own
 *    width at the writer's own `x`/`y` (the 400-wide default box had been clamped away from
 *    its point);
 * a. a line is moved down under the lines it overlaps, by their real height, never back up
 *    onto an earlier one. A line that only reaches into the other half of the board, onto
 *    a line there, is moved sideways into its own half instead;
 * b. when its column is full the board continues in the next column (left half ↔ right
 *    half, `work` → right half, `reference` → `work`), never onto a graph or other content
 *    there. From then on every line that has no place continues under the last one, top
 *    down, in the order written. A heading and the formula it introduces (a text followed
 *    by a formula in the same step) move together, the heading first. A line of the first
 *    column whose box reaches into the second (a 400-wide formula written at x 180 ends at
 *    580, and the board draws it that wide) is moved sideways into its own half when that
 *    frees an earlier row, so the continuation leaves no gap;
 * c. otherwise the line stays where it is and is reported unresolved: the validation
 *    screen decides.
 *
 * L. A coordinate label written as a formula (`(0,8)`) beside a graph, with no size from the
 *    writer, takes a box of its own size at the written position, conflict or not: every
 *    player draws a formula in the middle of its box, so the default 400×80 box put the
 *    label 200 px from its point (and the Teaching Engine's own board scales a formula up
 *    to fill its box).
 *
 * A label beside a graph never leaves its point: it moves at most `LABEL_REACH`.
 *
 * Nothing is ever erased or removed to solve layout (owner, 8 Dec 2026: no loss of teaching
 * content; an earlier version erased finished lines and took a final answer and a heading
 * off two real boards). Fonts and written formula boxes are never shrunk. Pure: it only
 * moves `fields` in place and reports what it moved.
 */
import {
  boardBoxesOverlap,
  boardContentBox,
  boardOverlapArea,
  boardPlainText,
  boardTextLineWidth,
  effectiveTextHeight,
} from './board-metrics.js';

type Fields = Record<string, unknown>;

export interface BoardBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface BoardRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One kept board operation, in action order. */
export interface BoardLayoutOp {
  /** Index in the model's action list. */
  index: number;
  /** Ordinal of its kept step (0-based). */
  step: number;
  type: string;
  /** The rebuilt fields; moved in place. */
  fields: Fields;
  /** The writer's own params (after the guard's normalization). */
  model: Fields;
  /** Action indices this operation names: a connector's two ends, a transform's or delete's target. */
  targets: readonly number[];
}

export interface BoardLayoutMove {
  index: number;
  code: 'WB_LAYOUT_REFLOW' | 'WB_LAYOUT_UNRESOLVED';
  rule: string;
  reason: string;
  original: Record<string, unknown>;
  corrected: Record<string, unknown>;
}

export interface BoardLayoutResult {
  moves: BoardLayoutMove[];
}

export interface BoardLayoutContext {
  safe: BoardBounds;
  regions: Readonly<Record<string, BoardBounds>>;
  /** Whether a text is a graph coordinate label (never a comparison row). */
  isCoordinateLabel: (content: unknown) => boolean;
}

/** Space left between a moved line and the line above it. */
const GAP = 8;
/** A text of at most this many characters beside a graph is a label: it stays beside its point. */
const LABEL_CHARS = 16;
/**
 * A label is "beside a graph" when a line or a point marker is at most this far from it,
 * and a label is never moved further than this from where it was written.
 */
const LABEL_REACH = 40;
/** `BaseTextElement` pads a text box by 10 px on each side. */
const TEXT_PADDING = 20;
/** A coordinate pair written as a formula: `(0,8)`, `A(2, 9)`. */
const LATEX_COORDINATE = /^[A-Za-z]?\(-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?\)$/;
/**
 * The box of a coordinate label written as a formula: 36 high and 14 per character. The
 * mobile player draws a formula at its 16 px base size and only ever shrinks it to fit
 * (`BoxFit.scaleDown`): at that size a digit is 8 px wide and the line under 24 px high, so
 * this box never shrinks it. The Teaching Engine's board scales a formula to fill its box:
 * here that is a 36 px line, the size of the board's own text.
 */
const LATEX_LABEL_HEIGHT = 36;
const LATEX_LABEL_CHAR = 14;
const HALF = 500;
const num = (value: unknown): number => (typeof value === 'number' ? value : 0);
const clamp = (value: number, low: number, high: number): number =>
  Math.min(Math.max(value, low), Math.max(low, high));
const bottomOf = (rect: BoardRect): number => rect.y + rect.height;
const round = (value: number): number => Math.round(value * 10) / 10;
const finiteOr = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

interface Column {
  key: string;
  bounds: BoardBounds;
}

export function reflowBoardV16(
  ops: readonly BoardLayoutOp[],
  ctx: BoardLayoutContext,
): BoardLayoutResult {
  /** A text grows when a later `wb_transform` rewrites it: its box reserves the tallest. */
  const rewrites = new Map<number, string[]>();
  for (const op of ops) {
    if (op.type !== 'wb_transform' || typeof op.fields.content !== 'string') continue;
    const target = op.targets[0];
    if (target !== undefined) {
      rewrites.set(target, [...(rewrites.get(target) ?? []), op.fields.content]);
    }
  }
  const rectOf = (op: BoardLayoutOp): BoardRect | null => {
    const box = boardContentBox({ ...op.fields, type: op.type });
    if (!box) return null;
    let height = box.height;
    if (box.kind === 'text') {
      for (const content of rewrites.get(op.index) ?? []) {
        height = Math.max(
          height,
          effectiveTextHeight(
            boardPlainText(content),
            box.width,
            num(op.fields.height),
            num(op.fields.fontSize),
          ),
        );
      }
    }
    return { x: box.x, y: box.y, width: box.width, height };
  };

  /** The overlapping pairs `[later, earlier]`, read as playback builds the board. */
  const conflicts = (): [BoardLayoutOp, BoardLayoutOp][] => {
    const pairs: [BoardLayoutOp, BoardLayoutOp][] = [];
    let live: BoardLayoutOp[] = [];
    for (const op of ops) {
      if (op.type === 'wb_delete') {
        live = live.filter((other) => other.index !== op.targets[0]);
        continue;
      }
      const rect = rectOf(op);
      if (!rect) continue;
      for (const other of live) {
        if (boardBoxesOverlap(rect, rectOf(other)!)) pairs.push([op, other]);
      }
      live.push(op);
    }
    return pairs;
  };

  const snapshot = (op: BoardLayoutOp): Record<string, unknown> => ({
    x: num(op.fields.x),
    y: num(op.fields.y),
    width: num(op.fields.width),
    height: num(op.fields.height),
    ...(typeof op.fields.region === 'string' ? { region: op.fields.region } : {}),
  });
  const written = new Map<number, Record<string, unknown>>();
  for (const op of ops) if (rectOf(op)) written.set(op.index, snapshot(op));
  const moves = new Map<number, BoardLayoutMove>();
  const record = (
    op: BoardLayoutOp,
    rule: string,
    reason: string,
    code: BoardLayoutMove['code'] = 'WB_LAYOUT_REFLOW',
  ) => {
    moves.set(op.index, {
      index: op.index,
      code,
      rule,
      reason,
      original: written.get(op.index)!,
      corrected: snapshot(op),
    });
  };
  /** A label that only took its own box, with no later move. */
  const recordFits = (): void => {
    for (const op of ops) {
      const was = written.get(op.index);
      if (!was || moves.has(op.index)) continue;
      if (JSON.stringify(snapshot(op)) === JSON.stringify(was)) continue;
      record(
        op,
        'layout.label-fit',
        op.type === 'wb_draw_latex'
          ? 'The coordinate label had no size; a formula is drawn in the middle of its box, so the default 400×80 box put it far from its point. It took a box of its own size at the written position.'
          : 'The short label had no width; its 400-wide default box had been pushed away from its point, so it took a box of its own size at the written position.',
      );
    }
  };

  const regionBounds = (op: BoardLayoutOp): BoardBounds | undefined =>
    typeof op.fields.region === 'string' ? ctx.regions[op.fields.region] : undefined;
  const boundsOf = (op: BoardLayoutOp): BoardBounds => regionBounds(op) ?? ctx.safe;
  const chars = (op: BoardLayoutOp): number => [...boardPlainText(op.fields.content)].length;

  /** Lines and point markers: a graph a moved line must never cover. */
  const graphRects: BoardRect[] = ops.flatMap((op) => {
    const f = op.fields;
    if (op.type === 'wb_draw_line' && typeof f.startX === 'number') {
      const xs = [num(f.startX), num(f.endX)];
      const ys = [num(f.startY), num(f.endY)];
      const x = Math.min(...xs) - 6;
      const y = Math.min(...ys) - 6;
      return [{ x, y, width: Math.max(...xs) + 6 - x, height: Math.max(...ys) + 6 - y }];
    }
    if (op.type === 'wb_draw_shape') {
      return [
        { x: num(f.x) - 6, y: num(f.y) - 6, width: num(f.width) + 12, height: num(f.height) + 12 },
      ];
    }
    return [];
  });
  const besideGraph = (rect: BoardRect): boolean =>
    graphRects.some(
      (graph) =>
        Math.max(
          graph.x - (rect.x + rect.width),
          rect.x - (graph.x + graph.width),
          graph.y - (rect.y + rect.height),
          rect.y - (graph.y + graph.height),
        ) <= LABEL_REACH,
    );
  const coordinateTex = (op: BoardLayoutOp): string | null => {
    if (op.type !== 'wb_draw_latex' || typeof op.fields.latex !== 'string') return null;
    const tex = op.fields.latex.replace(/\s+/g, '');
    return LATEX_COORDINATE.test(tex) ? tex : null;
  };
  /** A label's own box at the writer's point (not yet kept inside the board). */
  const labelBox = (op: BoardLayoutOp): BoardRect | null => {
    const x = finiteOr(op.model.x, num(op.fields.x));
    const y = finiteOr(op.model.y, num(op.fields.y));
    if (op.type === 'wb_draw_text') {
      const fontSize = num(op.fields.fontSize);
      return {
        x,
        y,
        width: Math.max(48, Math.ceil(boardTextLineWidth(chars(op), fontSize)) + TEXT_PADDING),
        height: Math.ceil(fontSize * 1.5) + TEXT_PADDING,
      };
    }
    const tex = coordinateTex(op);
    if (tex === null) return null;
    return {
      x,
      y,
      width: Math.max(48, tex.length * LATEX_LABEL_CHAR + 8),
      height: LATEX_LABEL_HEIGHT,
    };
  };
  /**
   * The point labels of a graph. Every other text is a line of the board (a heading, a
   * sentence), and a coordinate pair with no graph beside it is a line too.
   */
  const labels = new Set<number>();
  for (const op of ops) {
    const box = labelBox(op);
    if (!box || !besideGraph(box)) continue;
    if (op.type === 'wb_draw_text') {
      if (chars(op) <= LABEL_CHARS || ctx.isCoordinateLabel(op.fields.content)) {
        labels.add(op.index);
      }
    } else if (op.model.width === undefined && op.model.height === undefined) {
      labels.add(op.index);
    }
  }
  const isLabel = (op: BoardLayoutOp): boolean => labels.has(op.index);

  // Rule L: a coordinate label written as a formula takes its own box, conflict or not.
  for (const op of ops) {
    if (op.type !== 'wb_draw_latex' || !isLabel(op)) continue;
    const box = labelBox(op)!;
    if (box.width >= num(op.fields.width) && box.height >= num(op.fields.height)) continue;
    const bounds = boundsOf(op);
    op.fields.width = box.width;
    op.fields.height = box.height;
    op.fields.x = clamp(box.x, bounds.left, bounds.right - box.width);
    op.fields.y = clamp(box.y, bounds.top, bounds.bottom - box.height);
  }

  const first = conflicts();
  if (first.length === 0) {
    recordFits();
    return { moves: [...moves.values()] };
  }

  /** Rule 0: a short text label without a `width` takes a box of its own size at the writer's point. */
  const fitLabel = (op: BoardLayoutOp): void => {
    if (op.type !== 'wb_draw_text' || !isLabel(op) || op.model.width !== undefined) return;
    const box = labelBox(op)!;
    if (box.width >= num(op.fields.width)) return;
    const bounds = boundsOf(op);
    const modelHeight = typeof op.model.height === 'number' && Number.isFinite(op.model.height);
    const height = modelHeight
      ? num(op.fields.height)
      : Math.min(num(op.fields.height), box.height);
    op.fields.width = box.width;
    op.fields.height = height;
    op.fields.x = clamp(box.x, bounds.left, bounds.right - box.width);
    op.fields.y = clamp(box.y, bounds.top, bounds.bottom - height);
  };
  for (const pair of first) pair.forEach(fitLabel);

  const hasReference = ops.some((op) => op.fields.region === 'reference' && rectOf(op));
  const halfTop = hasReference ? (ctx.regions.work?.top ?? 110) : 40;
  const halves: Record<'left' | 'right', Column> = {
    left: { key: 'left', bounds: { left: 40, top: halfTop, right: 480, bottom: ctx.safe.bottom } },
    right: {
      key: 'right',
      bounds: { left: 520, top: halfTop, right: 960, bottom: ctx.safe.bottom },
    },
  };
  const otherHalf = (column: Column): Column =>
    column.key === 'right' ? halves.left : halves.right;
  const columnOf = (op: BoardLayoutOp, rect: BoardRect): Column => {
    const region = typeof op.fields.region === 'string' ? op.fields.region : '';
    const bounds = ctx.regions[region];
    if (bounds) return { key: region, bounds };
    return rect.x + rect.width / 2 < HALF ? halves.left : halves.right;
  };
  /** Where a line starts in another column: the same indent as in its own, kept inside. */
  const xIn = (target: Column, op: BoardLayoutOp, rect: BoardRect): number =>
    clamp(
      target.bounds.left + (rect.x - columnOf(op, rect).bounds.left),
      target.bounds.left,
      target.bounds.right - rect.width,
    );
  /** A heading and the formula it introduces: a text line, then a formula, in the same step. */
  const isPair = (lead: BoardLayoutOp | undefined, formula: BoardLayoutOp | undefined): boolean =>
    !!lead &&
    !!formula &&
    lead.step === formula.step &&
    lead.type === 'wb_draw_text' &&
    formula.type === 'wb_draw_latex' &&
    !isLabel(lead) &&
    !isLabel(formula);

  /** The first free `y` for `rect` at `x` inside `bounds`, at or below `from`. */
  const freeSlot = (
    rect: BoardRect,
    x: number,
    bounds: BoardBounds,
    from: number,
    obstacles: readonly BoardRect[],
  ): number | null => {
    const candidates = [from, ...obstacles.map((other) => bottomOf(other) + GAP)]
      .filter((y) => y >= from && y + rect.height <= bounds.bottom)
      .sort((a, b) => a - b);
    for (const y of candidates) {
      const placed = { ...rect, x, y };
      if (obstacles.every((other) => boardOverlapArea(placed, other) === 0)) return y;
    }
    return null;
  };

  /** A placed line's nominal box is kept inside its bounds (a text box is taller than its text). */
  const settle = (op: BoardLayoutOp, x: number, y: number, bounds: BoardBounds): void => {
    op.fields.x = round(x);
    op.fields.y = round(y);
    if (op.type === 'wb_draw_text' && num(op.fields.y) + num(op.fields.height) > bounds.bottom) {
      op.fields.height = round(bounds.bottom - num(op.fields.y));
    }
  };

  const place = (): void => {
    let live: BoardLayoutOp[] = [];
    /** The column the board continues in once a line had no place, and the next free `y` there. */
    let flow: { column: Column; cursor: number } | null = null;
    /** Lines that continued in another column in this pass. */
    const continued = new Set<number>();
    ops.forEach((op, position) => {
      if (op.type === 'wb_delete') {
        live = live.filter((other) => other.index !== op.targets[0]);
        return;
      }
      const rect = rectOf(op);
      if (!rect) return;
      const blockers = (at: BoardRect, extra: readonly BoardRect[] = []) =>
        [...live.map((other) => rectOf(other)!), ...extra].filter((other) =>
          boardBoxesOverlap(at, other),
        );
      /** Rule a: the `y` under every line `at` overlaps, or null when the column ends first. */
      const stackDown = (
        at: BoardRect,
        bounds: BoardBounds,
        extra: readonly BoardRect[] = [],
      ): number | null => {
        let y = at.y;
        for (let guard = 0; guard <= live.length + extra.length; guard++) {
          const hit = blockers({ ...at, y }, extra);
          if (hit.length === 0) return y + at.height <= bounds.bottom ? y : null;
          y = Math.max(...hit.map(bottomOf)) + GAP;
          if (y + at.height > bounds.bottom) return null;
        }
        return null;
      };
      const previous = ops[position - 1];
      const next = ops[position + 1];
      /** The heading this formula belongs to, and whether that heading already left the column. */
      const lead = isPair(previous, op) ? previous! : null;
      const follows = lead !== null && continued.has(lead.index);
      if (!follows && blockers(rect).length === 0) {
        live.push(op);
        return;
      }
      const bounds = boundsOf(op);
      const label = isLabel(op);
      const column = columnOf(op, rect);
      const half = column.key === 'left' || column.key === 'right';
      if (!follows) {
        // A line that only reaches into the other half is moved sideways into its own
        // (not once the board continued in a column: then it continues under the last line).
        if (!label && half && !flow) {
          const x = clamp(rect.x, column.bounds.left, column.bounds.right - rect.width);
          if (
            x !== rect.x &&
            rect.width <= column.bounds.right - column.bounds.left &&
            blockers({ ...rect, x }).length === 0
          ) {
            settle(op, x, rect.y, bounds);
            record(
              op,
              'layout.column-fit',
              'The line reached into the other half of the board, onto a line there; it was moved sideways into its own half.',
            );
            live.push(op);
            return;
          }
        }
        // Rule a: down, under every line it overlaps. A heading stays only if the formula
        // it introduces still has a place under it; a label stays beside its point.
        const y = stackDown(rect, bounds);
        const formula = !label && isPair(op, next) ? next! : null;
        const stays =
          y !== null &&
          (!label || y - rect.y <= LABEL_REACH) &&
          (formula === null ||
            stackDown(rectOf(formula)!, boundsOf(formula), [{ ...rect, y }]) !== null);
        if (y !== null && stays) {
          settle(op, rect.x, y, bounds);
          record(
            op,
            'layout.stack-overlap',
            'The line overlapped the line above it and was moved down by that line’s real height.',
          );
          live.push(op);
          return;
        }
      }
      if (label) {
        // A label never leaves its point's side: the free place just above, or unresolved.
        const hit = blockers(rect);
        const above = Math.min(...hit.map((other) => other.y)) - GAP - rect.height;
        if (
          above >= bounds.top &&
          rect.y - above <= LABEL_REACH &&
          blockers({ ...rect, y: above }).length === 0
        ) {
          settle(op, rect.x, above, bounds);
          record(
            op,
            'layout.label-nudge',
            'The label overlapped another line and was moved to the free place just above it, beside its point.',
          );
          live.push(op);
          return;
        }
      } else {
        // Rule b: the column the board continues in.
        const toWork = column.key === 'reference' && ctx.regions.work !== undefined;
        const target: Column | null = toWork
          ? { key: 'work', bounds: ctx.regions.work! }
          : half || column.key === 'work'
            ? (flow?.column ?? otherHalf(column))
            : null;
        if (target && rect.width <= target.bounds.right - target.bounds.left) {
          const span = target.bounds;
          // Lines of the other half whose box reaches into this column: each may be moved
          // sideways into its own half, when nothing is in its way there.
          const pulls = new Map<BoardLayoutOp, number>();
          const pulled = (other: BoardLayoutOp): BoardRect => {
            const box = rectOf(other)!;
            return pulls.has(other) ? { ...box, x: pulls.get(other)! } : box;
          };
          if (!toWork) {
            const home = otherHalf(target).bounds;
            for (const other of live) {
              if (other === lead || isLabel(other) || typeof other.fields.region === 'string') {
                continue;
              }
              const box = rectOf(other)!;
              const reachesIn = box.x < span.right && box.x + box.width > span.left;
              const reachesHome = box.x < home.right && box.x + box.width > home.left;
              if (!reachesIn || !reachesHome || box.width > home.right - home.left) continue;
              const at = { ...box, x: target.key === 'right' ? home.right - box.width : home.left };
              const inTheWay =
                live.some((third) => third !== other && boardBoxesOverlap(at, pulled(third))) ||
                graphRects.some((graph) => boardOverlapArea(at, graph) > 0);
              if (!inTheWay) pulls.set(other, at.x);
            }
          }
          const laterLabels = toWork
            ? []
            : ops.slice(position + 1).flatMap((other) => {
                const box = isLabel(other) ? rectOf(other) : null;
                return box ? [box] : [];
              });
          const x = xIn(target, op, rect);
          /** The heading comes along when it is still in the column its formula leaves. */
          const leadRect = lead && !follows && live.includes(lead) ? rectOf(lead)! : null;
          const comesAlong =
            !toWork && leadRect !== null && columnOf(lead!, leadRect).key !== target.key;
          const cursor = flow && flow.column.key === target.key ? flow.cursor : span.top;
          /**
           * One try. `ordered`: under every line already in the column, so the column reads
           * top down in the order written; otherwise any free place under the last
           * continued line. `withPulls`: with the reaching lines moved into their own half.
           */
          const attempt = (ordered: boolean, withLead: boolean, withPulls: boolean) => {
            const others = live.filter((other) => !(withLead && other === lead));
            const boxes = others.map((other) => (withPulls ? pulled(other) : rectOf(other)!));
            const inColumn = boxes.filter((box) => {
              const centre = box.x + box.width / 2;
              return centre >= span.left && centre <= span.right;
            });
            const from = Math.max(
              span.top,
              cursor,
              ...(ordered ? inColumn.map((box) => bottomOf(box) + GAP) : []),
            );
            const obstacles = [...boxes, ...laterLabels, ...graphRects];
            let under = from;
            let leadAt: { x: number; y: number } | null = null;
            if (withLead) {
              const leadX = xIn(target, lead!, leadRect!);
              const leadY = freeSlot(leadRect!, leadX, span, from, obstacles);
              if (leadY === null) return null;
              leadAt = { x: leadX, y: leadY };
              obstacles.push({ ...leadRect!, ...leadAt });
              under = leadY + leadRect!.height + GAP;
            }
            const slot = freeSlot(rect, x, span, under, obstacles);
            return slot === null ? null : { slot, leadAt, withPulls, ordered };
          };
          let found: ReturnType<typeof attempt> = null;
          for (const withLead of comesAlong ? [true, false] : [false]) {
            for (const ordered of [true, false]) {
              const plain = attempt(ordered, withLead, false);
              const freed = pulls.size > 0 ? attempt(ordered, withLead, true) : null;
              found = freed && (!plain || freed.slot < plain.slot) ? freed : plain;
              if (found) break;
            }
            if (found) break;
          }
          if (found) {
            if (found.withPulls) {
              for (const [other, at] of pulls) {
                other.fields.x = round(at);
                record(
                  other,
                  'layout.column-fit',
                  'The line’s box reached into the next column, which the board now continues in; it was moved sideways into its own half.',
                );
              }
            }
            const unordered = found.ordered
              ? ''
              : ' No place was left under the lines already written there, so it took the free place above them.';
            if (found.leadAt) {
              delete lead!.fields.region;
              settle(lead!, found.leadAt.x, found.leadAt.y, span);
              record(
                lead!,
                'layout.column-overflow',
                `The formula this heading introduces had no place in the column; the heading continues in the next column with it.${unordered}`,
              );
              continued.add(lead!.index);
            }
            if (toWork) op.fields.region = 'work';
            else delete op.fields.region;
            settle(op, x, found.slot, span);
            record(
              op,
              'layout.column-overflow',
              follows
                ? `The heading of this formula continued in the next column; the formula follows under it.${unordered}`
                : `The column was full; the line continues in the next column, under the lines already continued there.${unordered}`,
            );
            if (!toWork) {
              flow = { column: target, cursor: found.slot + rect.height + GAP };
              continued.add(op.index);
            }
            live.push(op);
            return;
          }
        }
      }
      // Rule c: it stays where it is, nothing is erased; the validation screen decides.
      settle(op, rect.x, rect.y, bounds);
      record(
        op,
        'layout.no-room',
        label
          ? 'The label overlaps another line and has no free place beside its point; it was left where it was written.'
          : 'No free place was found for this line in its column or in the next column; it was left overlapping (nothing is erased to make room).',
        'WB_LAYOUT_UNRESOLVED',
      );
      live.push(op);
    });
  };

  /** Today's comparison rule, kept after a move: the k-th rows of both sides share the lower y. */
  const alignCompareRows = (): boolean => {
    const rows = (region: string) =>
      ops.filter(
        (op) =>
          op.fields.region === region &&
          (op.type === 'wb_draw_latex' ||
            (op.type === 'wb_draw_text' && !ctx.isCoordinateLabel(op.fields.content))),
      );
    const right = rows('compare_right');
    const left = rows('compare_left');
    let changed = false;
    for (let k = 0; k < Math.min(right.length, left.length); k++) {
      const y = Math.max(num(right[k]!.fields.y), num(left[k]!.fields.y));
      for (const op of [right[k]!, left[k]!]) {
        const next = Math.min(y, boundsOf(op).bottom - num(op.fields.height));
        if (next > num(op.fields.y)) {
          op.fields.y = next;
          changed = true;
          if (!moves.has(op.index))
            record(
              op,
              'layout.compare-row',
              'The matching comparison row was moved down, so this row moved with it.',
            );
          else moves.get(op.index)!.corrected = snapshot(op);
        }
      }
    }
    return changed;
  };

  for (let round = 0; round < 3; round++) {
    place();
    if (!alignCompareRows() || conflicts().length === 0) break;
  }
  recordFits();
  for (const [later] of conflicts()) {
    if (moves.get(later.index)?.code !== 'WB_LAYOUT_UNRESOLVED') {
      record(
        later,
        'layout.no-room',
        'The line still overlaps another line after the re-flow.',
        'WB_LAYOUT_UNRESOLVED',
      );
    }
  }
  return { moves: [...moves.values()] };
}
