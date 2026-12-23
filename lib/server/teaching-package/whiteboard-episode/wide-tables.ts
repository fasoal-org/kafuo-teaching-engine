/**
 * A table that is wider than its board keeps its words, its order and a readable size. Its cells
 * are wrapped first. If that is not enough it stands in parts, one below the other, and if parts
 * would not read as one table, it moves inside its own room. Everything is decided from the table
 * as it is first shown, so nothing here tells of a cell that is still to come.
 */

/** One way to set the words of a cell: from the widest to the narrowest. */
export interface CellWay {
  text: string;
  width: number;
  lines: number;
}

export interface TableShape {
  size: number;
  /** By authored column. */
  columns: number[];
  /** In font sizes. */
  rowHeight: number;
  /** The chosen words of each cell that has some, by `row:column`. */
  looks: Map<string, { text: string; size: number }>;
  /** The authored columns of each part. The first column names the rows, so it is in all. */
  blocks?: number[][];
  /** The width of the room it moves in. */
  room?: number;
  scrollFirst?: true;
  /** What the board has to hold. */
  width: number;
  height: number;
}

/** The room on both sides of the words of a cell. */
export const CELL_PADDING = 24;
/** Between two parts of one table, in board units. */
export const PART_GAP = 40;
const LINE = 1.3;
/** A later cell gets the room of three lines, and a column that a phrase fits, in font sizes. */
const OPEN_LINES = 3;
export const OPEN_COLUMN = 9;
/** The first column stays in view, and leaves most of the room to the others. */
const FIXED_SHARE = 0.42;
const FIXED_LIMIT = 0.6;

const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);

/** The widths a column can be wrapped to, and the words of every cell at each of them. */
export const cellWidths = (room: number) =>
  [0.7, 0.5, 0.36, 0.27, 0.2, 0.15].map((share) => Math.max(90, Math.floor(room * share)));

/** The widest columns that fit together: each no wider than it needs, none below its minimum. */
export function shareWidth(
  natural: readonly number[],
  least: readonly number[],
  available: number,
): number[] | undefined {
  if (sum(natural) <= available) return [...natural];
  if (sum(least) > available) return undefined;
  const at = (cap: number) => natural.map((want, i) => Math.max(least[i]!, Math.min(want, cap)));
  let [low, high] = [0, Math.max(...natural)];
  for (let i = 0; i < 40; i++) {
    const middle = (low + high) / 2;
    if (sum(at(middle)) <= available) low = middle;
    else high = middle;
  }
  return at(low);
}

export function tableShape(input: {
  rows: readonly (readonly string[])[];
  /** Largest first. The last one is the smallest that is readable on this board. */
  sizes: readonly number[];
  available: number;
  viewHeight: number;
  /** The ways of one cell at one size. Never empty for a cell with words. */
  ways(row: number, column: number, size: number): readonly CellWay[];
}): TableShape | undefined {
  const { rows, sizes, available, viewHeight, ways } = input;
  const count = rows[0]!.length;
  const all = Array.from({ length: count }, (_, c) => c);
  const blank = all.map((c) => rows.some((row) => !row[c]!.trim()));
  const open = blank.some(Boolean);
  const fits = viewHeight - 60;

  const needs = (size: number) => {
    const of = (pick: (list: readonly CellWay[]) => number) =>
      all.map((c) =>
        Math.max(
          size * 2,
          ...rows.flatMap((row, r) =>
            row[c]!.trim() ? [pick(ways(r, c, size)) + CELL_PADDING] : [],
          ),
        ),
      );
    const natural = of((list) => list[0]!.width);
    const least = of((list) => list.at(-1)!.width);
    return {
      natural: natural.map((width, c) => (blank[c] ? Math.max(width, size * OPEN_COLUMN) : width)),
      least: least.map((width, c) => (blank[c] ? Math.max(width, size * OPEN_COLUMN) : width)),
    };
  };
  /** The words at these widths, or nothing when a cell would need more lines than that. */
  const set = (size: number, columns: readonly number[], limit: number, shown = all) => {
    const looks: TableShape['looks'] = new Map();
    let lines = open ? OPEN_LINES : 1;
    for (const [r, row] of rows.entries())
      for (const c of shown) {
        if (!row[c]!.trim()) continue;
        const own = ways(r, c, size);
        const way = own.find(({ width }) => width <= columns[c]! - CELL_PADDING + 1) ?? own.at(-1)!;
        lines = Math.max(lines, way.lines);
        looks.set(r + ':' + c, { text: way.text, size });
      }
    return lines <= limit ? { looks, rowHeight: lines * LINE + 0.4 } : undefined;
  };

  // Wrapped, and still one table that a view shows whole.
  for (const size of sizes) {
    const { natural, least } = needs(size);
    const columns = shareWidth(natural, least, available);
    const words = columns && set(size, columns, 4);
    const height = words ? rows.length * words.rowHeight * size : Infinity;
    if (words && height <= fits) return { size, columns, ...words, width: sum(columns), height };
  }

  // In parts. Each keeps the names of its rows and of its columns, and one view shows them all.
  const named = (cells: readonly string[]) =>
    cells.every((cell) => cell.trim()) &&
    new Set(cells.map((cell) => cell.trim())).size === cells.length;
  const parted =
    !open &&
    count >= 5 &&
    rows.length > 1 &&
    named(rows[0]!.slice(1)) &&
    named(rows.slice(1).map((row) => row[0]!));
  if (parted)
    for (const size of sizes) {
      const { natural, least } = needs(size);
      const first = Math.max(least[0]!, Math.min(natural[0]!, available * 0.3));
      for (const parts of [2, 3]) {
        const each = Math.ceil((count - 1) / parts);
        const groups = Array.from({ length: parts }, (_, i) =>
          all.slice(1 + i * each, 1 + (i + 1) * each),
        );
        if (groups.some((group) => group.length < 2)) break;
        const shared = groups.map((group) =>
          shareWidth(
            group.map((c) => natural[c]!),
            group.map((c) => least[c]!),
            available - first,
          ),
        );
        if (shared.some((widths) => !widths)) continue;
        // Every part is as wide as the widest, so its frame and its first column are the same.
        const wide = Math.max(...shared.map((widths) => sum(widths!)));
        const columns = [first];
        groups.forEach((group, i) => {
          const extra = (wide - sum(shared[i]!)) / group.length;
          group.forEach((c, k) => (columns[c] = shared[i]![k]! + extra));
        });
        const words = set(size, columns, 3);
        if (!words) continue;
        const height = parts * rows.length * words.rowHeight * size + (parts - 1) * PART_GAP;
        if (height > fits) continue;
        const blocks = groups.map((group) => [0, ...group]);
        return { size, columns, ...words, blocks, width: first + wide, height };
      }
    }

  // Try every readable size before giving up the fixed row labels. When they
  // alone would fill the room, the first column must travel with the others.
  if (!sizes.length || available <= 0) return undefined;
  for (const size of sizes) {
    const { natural, least } = needs(size);
    const first = Math.max(least[0]!, Math.min(natural[0]!, available * FIXED_SHARE));
    const scrollFirst = first > available * FIXED_LIMIT || count === 1;
    if (scrollFirst && size !== sizes.at(-1)) continue;
    const moving = scrollFirst ? available : available - first;
    const columns = all.map((c) => {
      if (!c && !scrollFirst) return first;
      const wide = blank[c] ? Math.max(natural[c]!, size * 12) : natural[c]!;
      return Math.max(least[c]!, Math.min(wide, moving * 0.9, size * 14));
    });
    const { looks, rowHeight } = set(size, columns, Infinity)!;
    const height = rows.length * rowHeight * size;
    return {
      size,
      columns,
      looks,
      rowHeight,
      room: available,
      width: available,
      height,
      ...(scrollFirst && { scrollFirst: true as const }),
    };
  }
  return undefined;
}
