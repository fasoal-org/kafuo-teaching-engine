import type { WhiteboardOp } from '@openmaic/dsl';
import { WhiteboardWriterError } from '@openmaic/generation';
import { penTargets } from './pen-targets';

type Row = Record<string, unknown>;
type Table = Extract<WhiteboardOp, { op: 'table' }>;
type Entry = { row: Row; ops: unknown[]; path: string };
interface Plan {
  initial: string[][];
  full: string[][];
  start: Entry;
  placed?: Table;
  columns?: readonly number[];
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

/** Build a private measurement copy. The parser and player only receive
 * the initial grid and ordinary writes at their own later teaching cues. */
export function prepareTableReveals(source: Entry[]) {
  if (!source.some(({ row }) => row.op === 'cell')) return;
  const live = new Map<string, Plan>();
  const planned = new Map<string, Plan>();
  const targets = new Set(
    source.filter(({ row }) => row.op === 'cell').map(({ row }) => row.target),
  );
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
      row.rows = plan.full;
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
        Object.keys(row).some(
          (key) => !['op', 'target', 'row', 'column', 'text', 'cue'].includes(key),
        )
      )
        invalid(path, PROGRESSIVE_TABLE_REASONS.cell);
      plan.full[r]![c] = row.text;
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
    expand(placed: Entry[], previous?: readonly { id: string }[]) {
      expandReveals(planned, placed, previous);
    },
  };
}

function expandReveals(
  planned: Map<string, Plan>,
  placed: Entry[],
  previous: readonly { id: string }[] = [],
) {
  const ids = new Set([...placed.map(({ row }) => row.id), ...previous.map(({ id }) => id)]);
  const cells = new Map<Plan, Map<string, string>>();
  const allocate = (base: string) => {
    let id = base;
    let suffix = 0;
    while (ids.has(id)) id = base + '_' + ++suffix;
    ids.add(id);
    return id;
  };
  function write(plan: Plan, r: number, c: number, text: string, cue: unknown): Row {
    const table = plan.placed!;
    const columns = plan.columns!;
    const rtl = /^[^\p{Letter}]*\p{Script=Arabic}/u.test(plan.full[0]!.join(' '));
    const before = (rtl ? columns.slice(c + 1) : columns.slice(0, c)).reduce((a, b) => a + b, 0);
    const size = table.size ?? 32;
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
      text,
      size,
      anchor: 'middle',
      x: table.x + before + columns[c]! / 2 + plan.dx,
      y: table.y + size * (1.65 * r + 0.15) + plan.dy,
    };
  }

  const active = new Map<string, Plan>();
  for (const { row, ops, path } of placed) {
    const plan = planned.get(String(row.id));
    for (const t of penTargets(row)) {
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
      const rtl = /^[^\p{Letter}]*\p{Script=Arabic}/u.test(source.full[0]!.join(' '));
      const sum = (a: readonly number[]) => a.reduce((acc, v) => acc + v, 0);
      const total = sum(widths);
      if (t.text !== undefined) {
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
      const w = columns.reduce((a, b) => a + b, 0);
      const h = size * 1.65 * plan.initial.length;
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
      };
      let x = table.x;
      const rtl = /^[^\p{Letter}]*\p{Script=Arabic}/u.test(plan.full[0]!.join(' '));
      const ordered = rtl ? [...columns].reverse() : columns;
      for (const width of ordered.slice(0, -1)) {
        x += width;
        line(x, table.y, x, table.y + h);
      }
      for (let r = 1; r < plan.initial.length; r++) {
        const y = table.y + r * size * 1.65;
        line(table.x, y, table.x + w, y);
      }
      plan.initial.forEach((cells, r) =>
        cells.forEach((value, c) => {
          if (value.trim()) replacement!.push(write(plan, r, c, value, row.cue));
        }),
      );
      active.set(table.id, plan);
    } else if (row.op === 'cell') {
      const target = active.get(String(row.target));
      if (!target) invalid(path, PROGRESSIVE_TABLE_REASONS.resolvedTarget);
      replacement = [
        write(target, row.row as number, row.column as number, row.text as string, row.cue),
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
}
