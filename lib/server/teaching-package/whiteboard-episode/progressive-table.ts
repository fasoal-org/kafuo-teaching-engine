import type { WhiteboardBoardTable, WhiteboardOp } from '@openmaic/dsl';
import { WhiteboardWriterError } from '@openmaic/generation';
import { rowSources } from './board-links';
import { rowTargets } from './pen-targets';
import { PART_GAP } from './wide-tables';

type Row = Record<string, unknown>;
type Table = Extract<WhiteboardOp, { op: 'table' }>;
type Entry = { row: Row; ops: unknown[]; path: string };
interface Plan {
  initial: string[][];
  full: string[][];
  start: Entry;
  placed?: Table;
  columns?: readonly number[];
  /** Row height in font sizes, fixed before any later cell is known. */
  rowHeight?: number;
  stacked?: boolean;
  /** The cells as they were fitted to their fixed column. */
  looks?: ReadonlyMap<string, { text: string; size: number }>;
  /** A table in parts: the authored columns of each. */
  blocks?: readonly (readonly number[])[];
  /** The width of the room a table moves in. */
  room?: number;
  scrollFirst?: true;
  /** The table as the player of a planned board needs to know it. */
  wide?: WhiteboardBoardTable;
  children: string[];
  dx: number;
  dy: number;
}
const record = (value: unknown): value is Row =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function sameCue(a: unknown, b: unknown) {
  return (
    record(a) &&
    record(b) &&
    a.sentenceId === b.sentenceId &&
    a.text === b.text &&
    (a.occurrence ?? 1) === (b.occurrence ?? 1)
  );
}

export const PROGRESSIVE_TABLE_REASONS = {
  uniqueId: 'A progressive table id must be unique',
  rows: 'A progressive table must have rectangular string rows',
  target: 'cell.target must name a live earlier table',
  cue: 'Reveal a cell at a later teaching cue',
  cell: 'cell must reveal a blank logical row and column exactly once with non-empty text',
  geometry: 'Could not place progressive table',
  measurement: 'Could not measure progressive table column',
  resolvedTarget: 'Could not resolve cell target after placement',
} as const;

function invalid(path: string, reason: string): never {
  throw new WhiteboardWriterError('WHITEBOARD_WRITER_INVALID_PROGRAM', path, reason);
}

const ROW_HEIGHT = 1.65;
const rtlGrid = (rows: readonly (readonly string[])[]) =>
  /^[^\p{Letter}]*\p{Script=Arabic}/u.test(rows[0]!.join(' '));
const hasBlank = (rows: unknown) =>
  Array.isArray(rows) &&
  rows.some((cells) => Array.isArray(cells) && cells.some((cell) => cell === ''));

/**
 * Build a private measurement copy. The parser and player only receive the initial grid and
 * ordinary writes at their own later teaching cues.
 *
 * With `causal`, the grid is sized by what it shows at first, and every table with a blank
 * cell is drawn as such a grid. Neither its size nor its form then tells what is still to come.
 * A table that is `wide` for one of its boards is drawn that way on all of them.
 */
export function prepareTableReveals(
  source: Entry[],
  linked = false,
  causal = false,
  wide: ReadonlySet<unknown> = new Set(),
) {
  const cellKeys = ['op', 'target', 'row', 'column', 'text', 'cue', ...(linked ? ['from'] : [])];
  const targets = new Set(
    source.flatMap(({ row }) =>
      row.op === 'cell'
        ? [row.target]
        : causal && row.op === 'table' && (hasBlank(row.rows) || wide.has(row.id))
          ? [row.id]
          : [],
    ),
  );
  if (!targets.size) return;
  const live = new Map<string, Plan>();
  const planned = new Map<string, Plan>();
  const later = new Map<string, { row: Row; r: number; c: number; text: string }[]>();
  for (const entry of source) {
    const { row, path } = entry;
    if (row.op === 'table' && typeof row.id === 'string' && targets.has(row.id)) {
      if (planned.has(row.id)) invalid(path, PROGRESSIVE_TABLE_REASONS.uniqueId);
      const rows = row.rows;
      if (
        !Array.isArray(rows) ||
        !rows.length ||
        !Array.isArray(rows[0]) ||
        !rows[0].length ||
        rows.some(
          (cells) =>
            !Array.isArray(cells) ||
            cells.length !== rows[0].length ||
            cells.some((cell) => typeof cell !== 'string'),
        )
      )
        invalid(path, PROGRESSIVE_TABLE_REASONS.rows);
      const plan: Plan = {
        initial: structuredClone(rows),
        full: structuredClone(rows),
        start: entry,
        children: [],
        dx: 0,
        dy: 0,
      };
      live.set(row.id, plan);
      planned.set(row.id, plan);
      later.set(row.id, []);
      if (!causal) row.rows = plan.full;
    } else if (row.op === 'cell') {
      const plan = typeof row.target === 'string' ? live.get(row.target) : undefined;
      if (!plan) invalid(path, PROGRESSIVE_TABLE_REASONS.target);
      if (
        entry.ops === plan.start.ops &&
        (!record(row.cue) || sameCue(row.cue, plan.start.row.cue))
      )
        invalid(path, PROGRESSIVE_TABLE_REASONS.cue);
      const r = row.row as number;
      const c = row.column as number;
      if (
        !Number.isInteger(r) ||
        !Number.isInteger(c) ||
        plan.full[r]?.[c] !== '' ||
        typeof row.text !== 'string' ||
        !row.text.trim() ||
        Object.keys(row).some((key) => !cellKeys.includes(key))
      )
        invalid(path, PROGRESSIVE_TABLE_REASONS.cell);
      plan.full[r]![c] = row.text;
      later.get(row.target as string)!.push({ row, r, c, text: row.text });
    } else if (row.op === 'erase') {
      if (Array.isArray(row.ids)) row.ids.forEach((id) => live.delete(id));
      else live.clear();
    }
  }

  return {
    setWidths(id: string, widths: readonly number[] | undefined) {
      const plan = planned.get(id);
      if (plan) plan.columns = widths;
    },
    /** The grid as it is first shown, and each cell that a later sentence fills in. */
    grid(id: string) {
      const plan = planned.get(id);
      return plan && { initial: plan.initial, cells: later.get(id)! };
    },
    setGrid(
      id: string,
      grid: Pick<Plan, 'columns' | 'stacked' | 'rowHeight' | 'looks' | 'blocks' | 'room' | 'scrollFirst'>,
    ) {
      Object.assign(planned.get(id)!, grid);
    },
    /** The tables of a planned board, once they are drawn. */
    wide: () => [...planned.values()].flatMap((plan) => plan.wide ?? []),
    expand(placed: Entry[], previous?: readonly { id: string }[]) {
      if (causal) for (const plan of planned.values()) plan.full = plan.initial;
      expandReveals(planned, placed, previous, causal);
    },
  };
}

function expandReveals(
  planned: Map<string, Plan>,
  placed: Entry[],
  previous: readonly { id: string }[] = [],
  causal = false,
) {
  const ids = new Set(previous.map(({ id }) => id));
  const authored = new Map(previous.map(({ id }) => [id, id] as const));
  if (!causal) for (const { row } of placed) if (typeof row.id === 'string') ids.add(row.id);
  const cells = new Map<Plan, Map<string, string>>();
  const allocate = (base: string) => {
    let id = base;
    let suffix = 0;
    while (ids.has(id)) id = base + '_' + ++suffix;
    ids.add(id);
    return id;
  };
  /** Where an authored column stands inside the drawn table, and in which of its parts. */
  const columnAt = (plan: Plan, c: number) => {
    const columns = plan.columns!;
    const blocks = plan.blocks ?? [columns.map((_, i) => i)];
    const part = Math.max(
      0,
      blocks.findIndex((block) => block.includes(c)),
    );
    const order = rtlGrid(plan.full) ? [...blocks[part]!].reverse() : blocks[part]!;
    const before = plan.stacked ? 0 : order.slice(0, order.indexOf(c)).reduce((sum, i) => sum + columns[i]!, 0);
    return { before, part };
  };
  const partHeight = (plan: Plan) =>
    (plan.placed!.size ?? 32) * (plan.rowHeight ?? ROW_HEIGHT) * plan.initial.length;
  function write(plan: Plan, r: number, c: number, text: string, cue: unknown): Row {
    const table = plan.placed!;
    const columns = plan.columns!;
    const { before, part } = columnAt(plan, c);
    const size = table.size ?? 32;
    const look = plan.looks?.get(r + ':' + c) ?? { text, size };
    const lines = look.text.split('\n').length;
    const id = allocate(table.id + '_cell_' + r + '_' + c);
    const mapped = cells.get(plan) ?? new Map<string, string>();
    mapped.set(r + ':' + c, id);
    cells.set(plan, mapped);
    plan.children.push(id);
    return {
      op: 'write',
      id,
      groupId: table.groupId,
      color: table.color,
      cue,
      ...look,
      anchor: 'middle',
      x: table.x + before + columns[c]! / 2 + plan.dx,
      y:
        table.y +
        (plan.rowHeight
          ? size * plan.rowHeight * (r + (plan.stacked ? (c + 0.5) / 2 : 0.5)) -
            look.size * lines * 0.65
          : size * (ROW_HEIGHT * r + 0.15)) +
        part * (partHeight(plan) + PART_GAP) +
        plan.dy,
    };
  }

  const active = new Map<string, Plan>();
  for (const { row, ops, path } of placed) {
    const plan = planned.get(String(row.id));
    // Allocate in paint order. A future authored object must yield to a cell
    // that was already shown. Resolve only authored references, before the
    // generated physical members of a selector are attached.
    if (causal) {
      const resolve = (id: string) => authored.get(id) ?? id;
      if (typeof row.target === 'string') row.target = resolve(row.target);
      if (Array.isArray(row.ids)) row.ids = row.ids.map(resolve);
      for (const target of new Set(rowTargets(row))) target.id = resolve(target.id);
      if (typeof row.id === 'string') {
        const id = row.id;
        if (!authored.has(id)) authored.set(id, allocate(id));
        row.id = resolve(id);
      }
    }
    const named = new Set(rowSources(row));
    for (const t of rowTargets(row)) {
      const source = active.get(t.id);
      if (!source) continue;
      const widths = source.columns!;
      const rows = source.initial.length;
      const { row: r, column: c } = t;
      if (
        (r !== undefined && !(r >= 0 && r < rows)) ||
        (c !== undefined && !(c >= 0 && c < widths.length))
      )
        invalid(path, PROGRESSIVE_TABLE_REASONS.cell);
      const rtl = rtlGrid(source.full);
      const sum = (a: readonly number[]) => a.reduce((acc, v) => acc + v, 0);
      const total = sum(widths);
      // A mathematical part of a revealed cell lives on its inline write, not the
      // grid rectangle. Resolve in paint order, then validate the exact math span.
      const cellMath =
        !named.has(t) && t.math !== undefined && r !== undefined && c !== undefined;
      if (t.text !== undefined || cellMath || named.has(t)) {
        const names: string[] = [];
        source.initial.forEach((line, ri) =>
          line.forEach((_, ci) => {
            if ((r !== undefined && r !== ri) || (c !== undefined && c !== ci)) return;
            const name = cells.get(source)?.get(ri + ':' + ci);
            if (name) names.push(name);
          }),
        );
        if (!names.length) invalid(path, PROGRESSIVE_TABLE_REASONS.cell);
        t.members = names;
        // A source is the writing in those cells, each written at its own cue.
        if (t.text === undefined && !cellMath) {
          delete t.row;
          delete t.column;
          if (r === undefined && c === undefined) t.members.unshift(t.id);
        }
      } else {
        t.members = [t.id];
        if (r !== undefined || c !== undefined) {
          const x =
            c === undefined ? 0 : sum(rtl ? widths.slice(c + 1) : widths.slice(0, c)) / total;
          const y = r === undefined ? 0 : r / rows;
          t.area = {
            x,
            y,
            w: c === undefined ? 1 : Math.min(1 - x, widths[c]! / total),
            h: r === undefined ? 1 : Math.min(1 - y, 1 / rows),
          };
        }
      }
    }
    let replacement: Row[] | undefined;
    if (row.op === 'table' && plan) {
      if (typeof row.x !== 'number' || typeof row.y !== 'number')
        invalid(path, PROGRESSIVE_TABLE_REASONS.geometry);
      if (
        !plan.columns ||
        plan.columns.length !== plan.full[0]!.length ||
        plan.columns.some((w) => !Number.isFinite(w) || w <= 0)
      )
        invalid(path, PROGRESSIVE_TABLE_REASONS.measurement);
      const table = row as unknown as Table;
      plan.placed = table;
      const size = table.size ?? 32;
      const columns = plan.columns!;
      const blocks = plan.blocks ?? [columns.map((_, i) => i)];
      const w = plan.stacked ? columns[0]! : blocks[0]!.reduce((total, c) => total + columns[c]!, 0);
      const high = size * (plan.rowHeight ?? ROW_HEIGHT);
      const h = high * plan.initial.length;
      const rtl = rtlGrid(plan.full);
      const room = plan.room && {
        left: table.x,
        width: plan.room,
        side: rtl ? 'right' : 'left',
        ...(plan.scrollFirst && { scrollFirst: true }),
      };
      // The side of the first column is in its room from the start.
      if (room && rtl) table.x += plan.room! - w;
      const style = {
        groupId: table.groupId,
        color: table.color,
        width: Math.max(1, size / 16),
        cue: row.cue,
      };
      replacement = [{ op: 'rect', id: table.id, x: table.x, y: table.y, w, h, ...style }];
      const line = (x1: number, y1: number, x2: number, y2: number) => {
        const id = allocate(table.id + '_grid_' + plan.children.length);
        plan.children.push(id);
        replacement!.push({ op: 'line', id, x1, y1, x2, y2, ...style });
        return id;
      };
      // One line for each column after the first, whatever part it is in. So every board has the
      // same ink, and only its places differ.
      blocks.forEach((block, part) => {
        const top = table.y + part * (h + PART_GAP);
        const ordered = rtl ? [...block].reverse() : block;
        let x = table.x;
        for (const c of ordered.slice(0, -1)) {
          x += columns[c]!;
          if (plan.stacked) line(table.x + w * 0.2, top + high / 2, table.x + w * 0.8, top + high / 2);
          else line(x, top, x, top + h);
        }
      });
      const rules: string[] = [];
      for (let r = 1; r < plan.initial.length; r++) {
        const y = table.y + r * high;
        rules.push(line(table.x, y, table.x + w, y));
      }
      if (causal)
        plan.wide = {
          id: table.id,
          lines: [...plan.children],
          cells: [],
          columns: columns.map((width, c) => {
            const { before, part } = columnAt(plan, c);
            return { left: table.x + before, top: table.y + part * (h + PART_GAP), width };
          }),
          rowHeight: high,
          ...(room && { room: room as NonNullable<WhiteboardBoardTable['room']> }),
        };
      plan.initial.forEach((cells, r) =>
        cells.forEach((value, c) => {
          if (value.trim()) replacement!.push(write(plan, r, c, value, row.cue));
        }),
      );
      if (plan.wide && plan.blocks) {
        const names = plan.initial.flatMap((_, r) => cells.get(plan)?.get(r + ':0') ?? []);
        plan.wide.repeats = plan.blocks.slice(1).flatMap((_, i) =>
          [table.id, ...rules, ...names].map((id) => ({
            id,
            dx: 0,
            dy: (i + 1) * (h + PART_GAP),
          })),
        );
      }
      active.set(table.id, plan);
    } else if (row.op === 'cell') {
      const target = active.get(String(row.target));
      if (!target) invalid(path, PROGRESSIVE_TABLE_REASONS.resolvedTarget);
      replacement = [
        {
          ...write(target, row.row as number, row.column as number, row.text as string, row.cue),
          // The cell is ordinary ink from here on. Its earlier sources go with it.
          ...('from' in row && { from: row.from }),
        },
      ];
    } else if (row.op === 'transform' && row.kind === 'geometric') {
      const target = active.get(String(row.target));
      if (target) {
        target.dx += Number(row.dx ?? 0);
        target.dy += Number(row.dy ?? 0);
        replacement = [row, ...target.children.map((id) => ({ ...row, target: id }))];
      }
    } else if (row.op === 'erase') {
      if (Array.isArray(row.ids)) {
        const expanded = new Set(row.ids);
        for (const id of row.ids) {
          active.get(id)?.children.forEach((child) => expanded.add(child));
          active.delete(id);
        }
        row.ids = [...expanded];
      } else active.clear();
    }
    if (replacement) ops.splice(ops.indexOf(row), 1, ...replacement);
  }
  for (const [plan, own] of cells)
    if (plan.wide)
      plan.wide.cells = [...own].map(([at, id]) => {
        const [row, column] = at.split(':').map(Number);
        return { id, row: row!, column: column! };
      });
}
