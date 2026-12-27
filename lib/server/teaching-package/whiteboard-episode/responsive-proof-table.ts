import type { BoardInput, ProgressiveTable } from './adaptive-board-layout';
import type { Row, TextOp } from './layout-engine';

type Write = Extract<TextOp, { op: 'write' }>;
type Cell = { row: number; column: number; text: string };
type Probe = { op: Write; maxWidth: number; guidedBoard: true };

/**
 * A last resort for a progressive grid that the ordinary plan rejected. Try a
 * small, fixed vocabulary of column proportions. Never put an answer in the
 * header, change a reveal, or derive the exact length of an answer from a
 * column. Measure the same inline runs as playback, with math kept atomic.
 */
export async function fitProgressiveGrid(
  board: BoardInput,
  table: ProgressiveTable,
  room: number,
  size: number,
  least: number,
  allowStack = false,
) {
  const count = table.initial[0]!.length;
  if (count < 2 || count > 3 || room <= 0 || table.blocks || table.room) return;
  const cells: Cell[] = [
    ...table.initial.flatMap((line, row) =>
      line.flatMap((text, column) => (text.trim() ? [{ row, column, text }] : [])),
    ),
    ...table.cells,
  ];
  if (cells.length > 96) return;
  const layouts: number[][] = [];
  for (let i = 2; i <= 8; i++) {
    if (count === 2) layouts.push([i, 10 - i]);
    else for (let j = 2; j <= 8 - i; j++) layouts.push([i, j, 10 - i - j]);
  }
  const probes = new Map<string, Probe>();
  const measure = (text: string, at: number, width: number) => {
    const key = JSON.stringify([text, at, width]);
    if (!probes.has(key))
      probes.set(key, {
        op: { op: 'write', id: '#cell', x: 0, y: 0, size: at, anchor: 'middle', text },
        maxWidth: width - 20,
        guidedBoard: true,
      });
    return probes.get(key)!;
  };
  const sizes = [...new Set([size, least])].filter((at) => at >= least);
  const plans = layouts.map((shares) => shares.map((share) => Math.floor((share * room) / 10)));
  // A stacked row has two full-width bands in the original order. Keep this
  // out of grids whose selectors require a specific rectangular column.
  if (allowStack && count === 2 && board.width < 1000 && table.initial[0]!.every((t) => t.trim()))
    plans.push([room, room]);
  for (const columns of plans)
    for (const cell of cells) for (const at of sizes) measure(cell.text, at, columns[cell.column]!);
  if (probes.size > 1024) return;
  await board.measure([...probes.values()]);
  const readings = [...probes.values()].map(({ op }) => [op, board.extentOf(op)] as const);
  const extents = new Map(readings);
  let best:
    | {
        stacked: boolean;
        score: number;
        columns: number[];
        height: number;
        looks: Map<string, Write>;
      }
    | undefined;
  for (const columns of plans) {
    const stacked = columns[0] === room;
    if (stacked && best) break;
    const bands = stacked ? 2 : 1;
    const looks = new Map<string, Write>();
    let high = 0;
    let cost = 0;
    for (const cell of cells) {
      const width = columns[cell.column]!;
      const ways = sizes.map((at) => measure(cell.text, at, width).op);
      const op = ways.find((w) => {
        const { l, r, h } = extents.get(w)!;
        return (
          r - l <= width - 16 &&
          (Math.ceil(h) + 12) * bands <= (board.height - 72) / table.initial.length &&
          w.text.replace(/\s+/gu, ' ') === cell.text.replace(/\s+/gu, ' ')
        );
      });
      if (!op) break;
      const { h } = extents.get(op)!;
      high = Math.max(high, Math.ceil(h) + 12);
      cost += op.text.split('\n').length * 4 + (size - op.size!);
      looks.set(cell.row + ':' + cell.column, op);
    }
    const height = high * table.initial.length * bands;
    if (looks.size !== cells.length || height > board.height - 72) continue;
    const score = cost + height / 24 + (Math.max(...columns) - Math.min(...columns)) / room;
    if (!best || score < best.score) best = { stacked, score, columns, height, looks };
  }
  return best;
}

type Entry = { row: Row; path: string; ops: unknown[] };
function mentions(obj: unknown, id: string): boolean {
  return (
    obj === id ||
    (obj !== null && typeof obj === 'object' && Object.values(obj).some((x) => mentions(x, id)))
  );
}

/** A new physical arrangement is unsafe for spatial targets, transformations
 * or a whole-table dependency. Ordinary cell updates are the only exception. */
export function selfContainedGrid(rows: readonly { row: Row }[], id: string) {
  return rows.every(({ row }) => {
    if (row.op === 'table' && row.id === id) return !mentions(row.from, id);
    if (row.op === 'cell' && row.target === id) return !mentions(row.from, id);
    return !mentions(row, id);
  });
}

/** Continue a failed grid in a private copy of the authored reply. Repeating
 * only its existing header is safe when complete rows arrive consecutively,
 * no object depends on the whole grid and the first cell on a new page has
 * no linked source. The repeated header is painted at that cell's own cue.
 * Never move the reveal to an earlier sentence or rewrite a semantic link. */
export function continueGrid(rows: Entry[], path: string, perPage: number) {
  const item = rows.find((entry) => entry.path === path)?.row;
  const id = item?.op === 'table' ? item.id : item?.op === 'cell' ? item.target : null;
  if (typeof id !== 'string' || !selfContainedGrid(rows, id)) return false;
  const table = rows.find(({ row }) => row.op === 'table' && row.id === id)?.row;
  const data = table?.rows;
  if (
    !table ||
    !Array.isArray(data) ||
    data.length <= perPage + 1 ||
    data.length > 49 ||
    !Array.isArray(data[0]) ||
    data[0].length < 2 ||
    data[0].length > 3 ||
    table.from != null ||
    (table.place as Row)?.relation !== 'next' ||
    data[0].some((x) => typeof x !== 'string' || !x.trim()) ||
    data
      .slice(1)
      .some((r) => !Array.isArray(r) || r.length !== data[0].length || r.some((x) => x !== ''))
  )
    return false;
  const cells = rows.filter(({ row }) => row.op === 'cell' && row.target === id);
  const count = data[0].length;
  if (
    cells.length !== (data.length - 1) * count ||
    cells.some(
      ({ row }, i) =>
        row.row !== Math.floor(i / count) + 1 ||
        row.column !== i % count ||
        typeof row.text !== 'string' ||
        !row.text.trim() ||
        !row.cue ||
        Object.keys(row).some(
          (k) => !['op', 'target', 'row', 'column', 'text', 'cue', 'from'].includes(k),
        ),
    )
  )
    return false;
  const pages: { start: number; name: string; header: Row; first: Entry[] }[] = [];
  for (let start = perPage; start < data.length - 1; start += perPage) {
    const name = id + '_page_' + (pages.length + 2);
    if (name.length > 64 || rows.some(({ row }) => mentions(row, name))) return false;
    const head = cells[start * count]!;
    if (
      head.row.from != null ||
      (head.row.cue as Row).sentenceId === (cells[start * count - 1]!.row.cue as Row).sentenceId
    )
      return false;
    const page = [data[0], ...data.slice(start + 1, start + 1 + perPage).map((r) => [...r])];
    const first: Entry[] = [];
    for (const entry of cells.slice(start * count, start * count + count)) {
      if (entry.ops !== head.ops || JSON.stringify(entry.row.cue) !== JSON.stringify(head.row.cue))
        break;
      if (
        entry.row.from != null ||
        head.ops.indexOf(entry.row) !== head.ops.indexOf(head.row) + first.length
      )
        return false;
      page[1][first.length] = entry.row.text;
      first.push(entry);
    }
    pages.push({
      start,
      name,
      first,
      header: { ...table, id: name, rows: page, cue: head.row.cue },
    });
  }
  table.rows = data.slice(0, perPage + 1);
  for (const { start, name, first, header } of pages) {
    const { ops, row } = first[0]!;
    ops.splice(ops.indexOf(row), first.length, header);
    for (const entry of cells.slice(start * count + first.length, (start + perPage) * count)) {
      entry.row.target = name;
      entry.row.row = Number(entry.row.row) - start;
    }
  }
  return true;
}
