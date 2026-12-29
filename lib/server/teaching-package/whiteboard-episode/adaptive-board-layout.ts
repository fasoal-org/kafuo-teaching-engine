/**
 * Places one board in the order it is taught, from measured sizes and stored relationships.
 *
 * A student receives a board one sentence at a time, and a hold can stop it anywhere. So the
 * place of every line follows only from the sentences up to its own and from fixed measures:
 * written ink never moves for later work, and nothing about later work can be read from it.
 * Every legal place of a new line is scored on the board as it stands, and the best is taken.
 *
 * It sees no words, subject, lesson or device. The same input always gives the same board.
 */
import { WhiteboardWriterError } from '@openmaic/generation';
import { fitProgressiveGrid, selfContainedGrid } from './responsive-proof-table';
import { rowSources } from './board-links';
import { leastSize, type BoardPlanReport } from './board-view';
import { boardMeasurement } from './checker';
import type { Box, Element, Equation, MeasureOp, Node, Row, TextOp } from './layout-engine';
import { selectorRanges } from './selector-ranges';
import { cellWidths, OPEN_COLUMN, tableShape, type CellWay, type TableShape } from './wide-tables';

export type BoardPattern =
  | 'sequential'
  | 'branching'
  | 'comparison'
  | 'visual-explanation'
  | 'text-analysis'
  | 'table-data';

type Measured = { op: TextOp; maxWidth?: number; guidedBoard?: boolean };
export interface BoardInput {
  /** Paint order. */
  rows: readonly { row: Row; path: string }[];
  nodes: readonly Node[];
  /** Each with its first box and its natural sizes already measured. */
  elements: readonly Element[];
  width: number;
  height: number;
  margin: number;
  rtl: boolean;
  /** Headings and prose keep one right edge in each column instead of a centre of their own. */
  readingEdge?: boolean;
  /** Where the earlier board ends, or nothing. */
  priorBottom: number;
  /** Keep what could be placed when a later line has no place at this width. */
  partial: boolean;
  repairTables?: boolean;
  /** More room above a line, by its id: a teacher's line of the same sentence passes there. */
  roomier: ReadonlyMap<string, number>;
  /** Tables that are filled in while they are taught, with the text of each later cell. */
  tables: ReadonlyMap<Node, ProgressiveTable>;
  extentOf(op: MeasureOp): { l: number; r: number; h: number };
  boxOf(op: MeasureOp): Box | undefined;
  measure(entries: Measured[]): Promise<void>;
  fail(path: string, reason: BoardFailure): never;
}
export type BoardFailure =
  | 'width'
  | 'blockWidth'
  | 'margin'
  | 'overlap'
  | 'fit'
  | 'grow'
  | 'cell'
  | 'route';

export interface ProgressiveTable {
  /** What the table shows when it is drawn. */
  initial: readonly (readonly string[])[];
  /** Set by the plan: column widths in source order, and the height of a row in sizes. */
  columns?: number[];
  rowHeight?: number;
  stacked?: boolean;
  /** Set by the plan for a table with no room for its words as they are. */
  looks?: TableShape['looks'];
  blocks?: number[][];
  room?: number;
  scrollFirst?: true;
  cells: {
    t: number;
    row: number;
    column: number;
    text: string;
    look?: { text: string; size: number };
  }[];
}

export interface BoardPlan {
  /** The safe start of each view, and the paint index of the line that opened it. */
  tops: { top: number; t: number }[];
  /** The first paint index with no place at this width, and why. */
  stop?: { t: number; reason: WhiteboardWriterError };
  report: BoardPlanReport['clusters'];
  /** How far each coordinate drawing moved down to stay clear of the written work. */
  lifts: Map<Element, number>;
  /** The part of an authored movement that the board has room for. */
  moves: Map<number, number>;
}

/** One measured way to set a text: its size and its line breaks. */
interface Look {
  op: MeasureOp;
  l: number;
  r: number;
  h: number;
}
interface Fit {
  size: number;
  looks: Look[];
  l: number;
  r: number;
  w: number;
  h: number;
  lines: number;
  /** Wider than its room at the smallest readable size: it moves inside its own window. */
  scroll?: boolean;
}
/** Things that stand in one row. */
interface Shelf {
  lead: Node;
  nodes: Node[];
}
/** One reading column. */
interface Track {
  left: number;
  right: number;
  centre: number;
  /** The least width a line of mathematics is centred with, so its growth stays its own. */
  reserve: number;
  /** The width that short prose is read in. */
  reading: number;
  /** Where the mathematics of this column starts. */
  start?: number;
  shelves: Shelf[];
  band?: Band;
  frame?: Element;
  branch?: { family: Family; index: number };
  merged?: Family;
}
/** Columns that belong together, from left to right. */
interface Band {
  kind: 'branch' | 'column' | 'side';
  tracks: Track[];
  top: number;
}
/** Work that starts from parts of one earlier column. */
interface Family {
  source: Track;
  branches: Track[][];
  merged: Track[];
}
interface Link {
  node: Node;
  /** Where the part stands inside its line, 0 to 1 from the left. */
  at: number;
  /** How much of the line it is. */
  share: number;
  prose: boolean;
  drawn: boolean;
  /** Which of the released terms of the line it belongs to. */
  term: number;
  terms: number;
}

const EM = 40;
const CLEARANCE = 16;
const COLUMN_GAP = 72;
const PEER_GAP = 72;
const SIDE_GAP = 40;
const GROUP_GAP = 72;
/** Room above a line, so a view never starts on its ink. */
const HEADROOM = 44;
const GAPS = [1, 0.85, 0.7] as const;
/** The narrowest column that prose is still comfortable in. */
const COLUMN = 300;

const drawnNode = (node: Node) =>
  node.kind === 'image' || node.kind === 'figure' || node.kind === 'table';
const right = (box: Box) => box.x + box.width;
const bottom = (box: Box) => box.y + box.height;
const moved = (box: Box, dx: number, dy: number): Box => ({ ...box, x: box.x + dx, y: box.y + dy });
const touches = (a: Box, b: Box, gap: number) =>
  a.x < right(b) + gap && b.x < right(a) + gap && a.y < bottom(b) + gap && b.y < bottom(a) + gap;
const sideways = (a: Box, b: Box) => a.y < bottom(b) && b.y < bottom(a);
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high));
function union(boxes: readonly Box[]): Box | undefined {
  if (!boxes.length) return undefined;
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  return {
    x,
    y,
    width: Math.max(...boxes.map(right)) - x,
    height: Math.max(...boxes.map(bottom)) - y,
  };
}

/** The offsets at which another added or compared term of a line starts. */
function termStarts(latex: string): number[] {
  const starts = [0];
  let depth = 0;
  for (let i = 0; i < latex.length; i++) {
    const char = latex[i]!;
    if (char === '\\') {
      const command = /^\\[a-zA-Z]+/.exec(latex.slice(i))?.[0];
      i += (command?.length ?? 2) - 1;
      continue;
    }
    if ('({['.includes(char)) depth++;
    else if (')}]'.includes(char)) depth--;
    else if (!depth && '+-='.includes(char) && latex.slice(starts.at(-1), i).trim()) starts.push(i);
  }
  return starts;
}

export async function planBoard(board: BoardInput): Promise<BoardPlan> {
  const { rows, nodes, elements, rtl, fail } = board;
  const area = { left: board.margin, right: board.width - board.margin };
  const room = area.right - area.left;
  const middle = area.left + room / 2;
  /** Columns of related work need a board on which each is still easy to read. */
  const slots = room >= 1400 ? 3 : room >= 900 ? 2 : 1;
  const passage = slots > 2 ? room * 0.54 : room;
  const reading = Math.min(room, Math.max(room * 0.62, 640));
  const reserve = Math.min(460, room * 0.62);
  /** The smallest size that is still readable in this board's usual frame. */
  const least = leastSize(board.width);

  // ---- What is out together. A sentence is released as one.
  const step = (n: Node) => n.path.split('/')[3];
  const said = rows.map(({ row, path }, t) => {
    const cue = row.cue as { sentenceId?: unknown } | null | undefined;
    return typeof cue?.sentenceId === 'string'
      ? path.split('/')[3] + ':' + cue.sentenceId
      : '#' + t;
  });
  const ends = rows.map((_, t) => t);
  for (let t = rows.length - 2; t >= 0; t--) if (said[t] === said[t + 1]) ends[t] = ends[t + 1]!;

  // A given and its illustration released together should leave room for the question.
  // Look only inside the released sentence. A later answer must never affect this size.
  const captioned = new Set<Node>();
  for (const row of nodes) {
    const pic = row.targetElement?.node;
    if (
      pic?.kind === 'image' &&
      row.relation === 'below' &&
      row.kind === 'write' &&
      row.t <= ends[pic.t]!
    )
      captioned.add(pic);
  }

  // ---- Every way to set each text, measured in one batch.
  const wraps = [0.75, 0.62, 0.54, 0.46, 0.36, 0.28]
    .map((share) => Math.floor(room * share))
    .filter((width) => width >= 240);
  const batch: Measured[] = [];
  const looks = new Map<Node, { sizes: number[]; texts: Look[][][] }>();
  const pending: (() => void)[] = [];
  const look = (op: MeasureOp): Look => ({ op, ...board.extentOf(op) });
  const widthOf = ({ l, r }: Pick<Look, 'l' | 'r'>) => r - l;
  /** One text at one size, from its natural width to the narrowest column. */
  const setText = (into: Look[], natural: TextOp, known: boolean, widths: readonly number[]) => {
    if (!known) batch.push({ op: natural, guidedBoard: true });
    const wrapped = (natural.op === 'write' ? widths : []).map((width) => {
      const op = { ...natural } as TextOp;
      batch.push({ op, maxWidth: width, guidedBoard: true });
      return { op, width };
    });
    pending.push(() => {
      into.push(look(natural));
      for (const { op, width } of wrapped) {
        const next = look(op);
        if (widthOf(next) <= width + 1 && widthOf(next) < widthOf(into.at(-1)!) - 1)
          into.push(next);
      }
    });
  };
  const inner = new Map<Node, number>();
  for (const node of nodes) {
    const frame = node.group.container;
    if (frame) inner.set(node, node.group.right - node.group.left);
    if (node.measure.op === 'image' || node.measure.op === 'table') continue;
    const natural = [node.measure as TextOp, ...node.versions.map((v) => v.measure as TextOp)];
    // Inline math is indivisible. A sentence may fit across the board even when
    // its formula alone is wider than every standard prose column.
    const wideWrite =
      !frame && node.measure.op === 'write' && natural.some((op) => widthOf(look(op)) > room);
    const smaller =
      node.math || frame || wideWrite ? [node.size, Math.round(node.size * 0.85), least] : [];
    const sizes = [node.size, ...smaller].filter(
      (size, i, all) => (size >= least || !i) && all.indexOf(size) === i,
    );
    const widths = frame ? [...wraps, inner.get(node)!].sort((a, b) => b - a) : wraps;
    const texts = natural.map((op) =>
      sizes.map((size, i) => {
        const into: Look[] = [];
        // Try the full row last. setText retains it only if the usual wraps failed.
        const candidates = wideWrite ? (i ? [room] : [...widths, room]) : widths;
        setText(into, i ? { ...op, size } : op, !i, candidates);
        return into;
      }),
    );
    looks.set(node, { sizes, texts });
  }
  // A line that begins with "=" stands under the "=" of the line it follows.
  const signs = new Map<number, Equation>();
  const sign = (size: number) => {
    const known = signs.get(size);
    if (known) return known;
    const op = { op: 'equation', id: '#=', x: 0, y: 0, size, anchor: 'start', latex: '=' } as const;
    signs.set(size, { ...op });
    batch.push({ op: signs.get(size)! });
    return signs.get(size)!;
  };
  const probes = new Map<Node, Map<number, Equation>>();
  for (const node of nodes) {
    const above = node.relation === 'below' ? node.targetElement?.node : undefined;
    if (!above?.math || !node.math || !node.content.trim().startsWith('=')) continue;
    const version = above.versions.filter((v) => v.t < node.t).at(-1);
    const latex = version ? (version.math ? version.content : '') : above.content;
    const at = termStarts(latex).find((start) => latex[start] === '=');
    const equals = latex.trimStart().startsWith('=') ? latex.indexOf('=') : at;
    if (equals === undefined) continue;
    const bySize = new Map<number, Equation>();
    for (const size of looks.get(above)!.sizes) {
      const op = { ...sign(size), id: node.id + '#lhs', latex: latex.slice(0, equals + 1) };
      bySize.set(size, op);
      batch.push({ op });
    }
    for (const size of looks.get(node)!.sizes) sign(size);
    probes.set(node, bySize);
  }
  /** A table keeps one set of columns from the start, sized by what it shows then. */
  const tableLooks = new Map<Node, Look[]>();
  const cellLooks = new Map<ProgressiveTable['cells'][number], Look[]>();
  for (const node of nodes) {
    if (node.measure.op !== 'table') continue;
    const sizes = [node.size, least].filter((size, i, all) => all.indexOf(size) === i);
    const own = sizes.map((size, i) => {
      const op = i ? { ...node.measure, size } : node.measure;
      if (i) batch.push({ op: op as TextOp, guidedBoard: true });
      return op as TextOp;
    });
    pending.push(() => tableLooks.set(node, own.map(look)));
  }
  if (batch.length) await board.measure(batch);
  for (const finish of pending) finish();
  /** The shape of a table that has no room for its words as they are. */
  const wideTable = async (
    rows: readonly (readonly string[])[],
    sizes: readonly number[],
    available: number,
  ) => {
    const ways = new Map<string, Look[]>();
    const entries: Measured[] = [];
    const after: (() => void)[] = [];
    for (const size of sizes)
      for (const [r, row] of rows.entries())
        for (const [c, text] of row.entries()) {
          if (!text.trim()) continue;
          const own: Look[] = [];
          ways.set([r, c, size].join(':'), own);
          for (const maxWidth of [undefined, ...cellWidths(available)]) {
            const op = {
              op: 'write',
              id: '#cell',
              x: 0,
              y: 0,
              size,
              anchor: 'middle',
              text,
            } as TextOp;
            entries.push({ op, guidedBoard: true, ...(maxWidth && { maxWidth }) });
            after.push(() => {
              const next = look(op);
              if (!own.length || widthOf(next) < widthOf(own.at(-1)!) - 1) own.push(next);
            });
          }
        }
    await board.measure(entries);
    for (const finish of after) finish();
    return tableShape({
      rows,
      sizes,
      available,
      viewHeight: board.height,
      ways: (r, c, size): CellWay[] =>
        ways.get([r, c, size].join(':'))!.map((item) => {
          const { text } = item.op as Extract<TextOp, { op: 'write' }>;
          return { text, width: widthOf(item), lines: text.split('\n').length };
        }),
    });
  };
  const cellBatch: Measured[] = [];
  const cellPending: (() => void)[] = [];
  for (const [node, table] of board.tables) {
    const available = Math.min(room, inner.get(node) ?? room);
    const count = table.initial[0]!.length;
    const blank = Array.from({ length: count }, (_, c) => table.initial.some((r) => !r[c]!.trim()));
    const measured = tableLooks.get(node)!;
    let chosen = measured.find((item) => {
      const size = (item.op as TextOp).size!;
      const widths = columnWidths(table.initial, item.op as TextOp, item.r - item.l, size);
      const open = blank.filter(Boolean).length;
      const taken = widths.reduce((sum, width, c) => sum + (blank[c] ? 0 : width), 0);
      const share = Math.min(count > 2 ? 340 : 460, (available - taken) / open);
      const columns = widths.map((width, c) => (blank[c] ? Math.max(width, share) : width));
      const total = columns.reduce((sum, width) => sum + width, 0);
      if (total > available + 1 || (open && share < size * OPEN_COLUMN)) return false;
      table.columns = columns;
      // Two lines of the smaller text always fit, three where the columns are narrow.
      table.rowHeight = slots > 1 ? 2.5 : 4.1;
      return true;
    });
    let extent: Pick<Look, 'r' | 'h'> | undefined;
    if (!chosen) {
      const shape = await wideTable(
        table.initial,
        measured.map(({ op }) => (op as TextOp).size!),
        available,
      );
      if (!shape) return fail(node.path, 'blockWidth');
      chosen = measured.find(({ op }) => (op as TextOp).size === shape.size)!;
      const { columns, rowHeight, looks, blocks, room: own, scrollFirst } = shape;
      Object.assign(table, { columns, rowHeight, looks, blocks, room: own, scrollFirst });
      extent = { r: shape.width, h: shape.height };
    }
    const size = (chosen.op as TextOp).size!;
    const total = table.columns!.reduce((sum, width) => sum + width, 0);
    tableLooks.set(node, [
      {
        op: chosen.op,
        l: 0,
        ...(extent ?? { r: total, h: size * table.rowHeight! * table.initial.length }),
      },
    ]);
    for (const cell of table.cells) {
      const width = table.columns![cell.column]! - 20;
      const into: Look[] = [];
      cellLooks.set(cell, into);
      for (const at of [size, least].filter((s, i, all) => s <= size && all.indexOf(s) === i)) {
        const base = { op: 'write', id: '#cell', x: 0, y: 0, size: at, anchor: 'middle' } as const;
        const op = { ...base, text: cell.text } as TextOp;
        cellBatch.push({ op, maxWidth: width, guidedBoard: true });
        cellPending.push(() => into.push(look(op)));
      }
    }
  }
  if (cellBatch.length) await board.measure(cellBatch);
  for (const finish of cellPending) finish();

  // Successful placements (including saved episodes) never enter repair.
  if (board.repairTables)
    for (const [node, table] of board.tables) {
      const size = (tableLooks.get(node)![0]!.op as TextOp).size!;
      const tall = size * table.rowHeight! * table.initial.length > board.height - 20;
      if (
        !tall &&
        table.cells.every((cell) =>
          cellLooks
            .get(cell)!
            .some(
              (item) =>
                widthOf(item) <= table.columns![cell.column]! - 12 &&
                item.h <= size * table.rowHeight! - 6,
            ),
        )
      )
        continue;
      const fit = await fitProgressiveGrid(
        board,
        table,
        Math.min(room, inner.get(node) ?? room),
        size,
        least,
        selfContainedGrid(board.rows, node.id),
      );
      if (!fit) {
        if (tall && !table.room && !table.blocks && table.cells.length)
          return fail(node.path, 'blockWidth');
        continue;
      }
      table.stacked = fit.stacked;
      const { columns, height, looks } = fit;
      const main = tableLooks.get(node)![0]!;
      table.columns = columns;
      table.rowHeight = height / (size * table.initial.length);
      table.looks = new Map([...looks].map(([at, op]) => [at, { text: op.text, size: op.size! }]));
      for (const cell of table.cells) {
        const op = looks.get(cell.row + ':' + cell.column)!;
        cellLooks.set(cell, [look(op)]);
      }
      tableLooks.set(node, [
        {
          ...main,
          l: 0,
          r: fit.stacked ? columns[0]! : columns.reduce((a, b) => a + b, 0),
          h: height,
        },
      ]);
    }

  // ---- The board as it stands while the lesson is painted.
  const now = new Map<Element, Box>();
  const set = (element: Element, box: Box | undefined, t: number) => {
    const last = element.segments!.at(-1);
    if (last && last.to === Infinity) {
      if (last.from === t) element.segments!.pop();
      else last.to = t;
    }
    if (!box) return void now.delete(element);
    element.segments!.push({ box, from: t, to: Infinity, dx: 0, dy: 0 });
    now.set(element, box);
  };
  const boxOf = (node: Node) => now.get(node.element);
  const natural = new Map<Element, Box | undefined>();
  /** Earlier ink that moves in a room can reach out of the board. Only what shows counts. */
  const shown = (box: Box): Box => {
    const x = clamp(box.x, area.left, area.right - 1);
    return { ...box, x, width: Math.max(1, Math.min(right(box), area.right) - x) };
  };
  for (const element of elements) {
    const box = element.segments?.[0]?.box;
    const out = box && (box.x < 0 || right(box) > board.width);
    natural.set(element, out && element.kind === 'prior' ? shown(box) : box);
    element.segments = [];
    if (element.kind === 'prior' && natural.get(element))
      set(element, natural.get(element), element.created);
  }
  const changes = new Map<number, Element[]>();
  for (const element of elements)
    for (const { t } of element.changes)
      if (!changes.get(t)?.includes(element)) changes.set(t, [...(changes.get(t) ?? []), element]);

  const lifts = new Map<Element, number>();
  const moves = new Map<number, number>();
  const shelfOf = new Map<Node, Shelf>();
  const trackOf = new Map<Node, Track>();
  /** The last paint index whose content the place of this node already holds. */
  const settled = new Map<Node, number>();
  const tracks: Track[] = [];
  const bands: Band[] = [];
  const families: Family[] = [];
  const emptyBoard = !Number.isFinite(board.priorBottom);
  const first = emptyBoard ? 56 : Math.max(56, board.priorBottom + 100);
  let low = first;
  let last: { track: Track; shelf: Shelf } | undefined;
  let tops: BoardPlan['tops'] = [{ top: Math.max(0, first - HEADROOM), t: -1 }];

  const newTrack = (extra: Partial<Track> = {}): Track => {
    const track: Track = { ...area, centre: middle, reserve, reading, shelves: [], ...extra };
    tracks.push(track);
    return track;
  };
  const shelfBox = (shelf: Shelf) => union(shelf.nodes.flatMap((node) => boxOf(node) ?? []));
  const trackBox = (track: Track) => union(track.shelves.flatMap((shelf) => shelfBox(shelf) ?? []));
  // A title above explicitly compared equations spans the work. Only the columns'
  // own ink consumes horizontal space alongside them. Discover this at the column
  // cue, never by looking forward from the title into an unreleased sentence.
  const sharedTitles = new Set<Node>();
  const columnBox = (track: Track) =>
    union(
      track.shelves.flatMap((shelf) =>
        sharedTitles.has(shelf.lead) ? [] : (shelfBox(shelf) ?? []),
      ),
    );
  /** The room of a column between its neighbours as they stand. */
  const span = (track: Track) => {
    const own = { left: track.left, right: track.right };
    const at = track.band?.tracks.indexOf(track) ?? -1;
    track.band?.tracks.forEach((other, i) => {
      const box = i === at ? undefined : columnBox(other);
      if (box && i < at) own.left = Math.max(own.left, right(box) + COLUMN_GAP);
      if (box && i > at) own.right = Math.min(own.right, box.x - COLUMN_GAP);
    });
    return own;
  };

  /** The best way to set this node in `width`, holding all that is released with it. */
  const fitTo = (node: Node, width: number, end: number, scroll = false): Fit | undefined => {
    const whole = (size: number, chosen: Look[], extra: Partial<Fit> = {}): Fit => {
      const l = Math.min(...chosen.map((item) => item.l));
      const r = Math.max(...chosen.map((item) => item.r));
      const lines = Math.max(
        ...chosen.map(({ op }) => (op.op === 'write' ? op.text.split('\n').length : 1)),
      );
      const h = Math.max(...chosen.map((item) => item.h));
      return { size, looks: chosen, l, r, w: r - l, h, lines, ...extra };
    };
    if (node.measure.op === 'image') {
      const own = look(node.measure);
      if (captioned.has(node) && own.h > board.height * 0.4) {
        const cap = widthOf(own) * ((board.height * 0.4) / own.h);
        if (cap >= COLUMN) width = Math.min(width, cap);
      }
      if (widthOf(own) <= width) return whole(node.size, [own]);
      const scale = width / widthOf(own);
      if (node.kind === 'figure' || scale < 0.4) return undefined;
      return whole(node.size, [
        look({ ...node.measure, w: node.measure.w * scale, h: node.measure.h * scale }),
      ]);
    }
    if (node.measure.op === 'table') {
      const own = tableLooks.get(node)!.find((item) => widthOf(item) <= width + 1);
      return own && whole((own.op as TextOp).size!, [own]);
    }
    const { sizes, texts } = looks.get(node)!;
    const out = texts.slice(0, 1 + node.versions.filter((v) => v.t <= end).length);
    for (const [i, size] of sizes.entries()) {
      if (i && !scroll && !node.math && !node.group.container) break;
      const chosen = out.map((bySize) => bySize[i]!.find((item) => widthOf(item) <= width));
      if (chosen.every((item) => item !== undefined)) return whole(size, chosen);
    }
    if (!scroll || !node.math) return undefined;
    return whole(
      sizes.at(-1)!,
      out.map((bySize) => bySize.at(-1)![0]!),
      { scroll: true },
    );
  };
  /** Prose is set to a comfortable measure even where the board is wider. */
  const comfortable = (node: Node, width: number) =>
    node.math || drawnNode(node) || node.role === 'title' ? width : Math.min(width, passage);

  const followed = (node: Node) =>
    node.relation === 'below' ? node.targetElement?.node : undefined;
  /** The anchor point and top of a line where it stands now. */
  const anchorOf = ({ ax, y, shift }: Node) => ({
    x: ax! + (shift?.x ?? 0),
    y: y! + (shift?.y ?? 0),
  });
  /** The left edge of a line in its column. */
  const startOf = (node: Node, fit: Fit, track: Track, at: { left: number; right: number }) => {
    const inside = (x: number) => clamp(x, at.left, Math.max(at.left, at.right - fit.w));
    if (node.math) {
      const above = followed(node);
      const probe = above && probes.get(node)?.get(above.size);
      const lhs = probe && board.extentOf(probe);
      if (above && lhs && boxOf(above)) {
        const [theirs, own] = [sign(above.size), sign(fit.size)].map((op) => board.extentOf(op));
        const shift = lhs.r - widthOf(theirs!) / 2 - widthOf(own!) / 2;
        return inside(anchorOf(above).x + shift + fit.l);
      }
      const from = track.start ?? track.centre - Math.max(fit.w, track.reserve) / 2;
      return inside(from);
    }
    if (board.readingEdge && !drawnNode(node)) {
      // A frame, or the space under one term, has a reading width of its own.
      const bounded = track.frame || track.band?.kind === 'branch';
      const edge = bounded ? track.centre + track.reading / 2 : at.right;
      return inside(Math.min(edge, at.right) - fit.w);
    }
    if (node.role === 'title' || drawnNode(node)) return inside(track.centre - fit.w / 2);
    const above = followed(node);
    const box = above && boxOf(above);
    if (above && box && drawnNode(above)) return inside(box.x + (box.width - fit.w) / 2);
    if (above?.math && box) return inside(rtl ? right(box) - fit.w : box.x);
    // A text long enough to be read on its own starts at the reading edge of the board.
    const own = node.content.length >= 40 && !track.band && !track.frame ? room : track.reading;
    const half = Math.min(own, at.right - at.left) / 2;
    return inside(rtl ? track.centre + half - fit.w : track.centre - half);
  };

  const obstacles = (own?: Element, frame?: Element) =>
    [...now].filter(([element]) => element !== own && element !== frame);
  /** The first height from `top` down at which this box is clear of all other ink. */
  const clear = (box: Box, others: readonly (readonly [Element, Box])[]) => {
    let y = box.y;
    for (let tries = 0; tries < 200; tries++) {
      const hit = others.filter(([, other]) => touches({ ...box, y }, other, CLEARANCE));
      if (!hit.length) return y;
      y = Math.ceil(Math.min(...hit.map(([, other]) => bottom(other))) + CLEARANCE + 1);
    }
    return undefined;
  };
  const gapFor = (previous: Shelf | undefined, node: Node, fresh: boolean) => {
    const more = board.roomier.get(node.id) ?? 0;
    if (!previous) return more;
    const { lead } = previous;
    if (fresh) return GROUP_GAP + more;
    if (lead.role === 'title') return EM + more;
    if (node.role === 'result') return 1.25 * EM + more;
    if (lead.math && node.kind === 'write') return 1.1 * EM + more;
    if (lead.kind === 'write' && node.math) return 0.7 * EM + more;
    return 1.1 * EM + more;
  };
  const whole = (y: number, h: number, top: number) =>
    y >= top + 8 && y + h <= top + board.height - 12;
  /** The most work that one view shows under its usual space at the top. */
  const page = board.height - HEADROOM - 28;

  interface Seat {
    track: Track;
    fit: Fit;
    x: number;
    y: number;
    cost: number;
  }
  /** One legal place in a column, tightened a little when that keeps it in the same view. */
  const seat = (
    node: Node,
    track: Track,
    end: number,
    from: { top: number; gap: number; wide?: boolean; scroll?: boolean },
  ): Seat | undefined => {
    const at = from.wide ? { left: track.left, right: track.right } : span(track);
    const width = at.right - at.left;
    if (width < Math.min(COLUMN, room) && !track.frame) return undefined;
    const fit = fitTo(node, from.scroll ? width : comfortable(node, width), end, from.scroll);
    if (!fit) return undefined;
    const w = Math.min(fit.w, width);
    const x = startOf(node, fit, track, at);
    const others = obstacles(node.element, track.frame);
    let y: number | undefined;
    for (const tight of GAPS) {
      const next = clear(
        { x, y: Math.round(from.top + from.gap * tight), width: w, height: fit.h },
        others,
      );
      if (next === undefined) return undefined;
      y ??= next;
      if (!whole(next, fit.h, tops.at(-1)!.top)) continue;
      y = next;
      break;
    }
    // A line that a known view would cut goes to the start of that view.
    for (const { top } of tops)
      if (!track.frame && y! < top && y! + fit.h > top)
        y = clear({ x, y: Math.ceil(top) + 8, width: w, height: fit.h }, others) ?? y;
    return { track, fit, x, y: y!, cost: 0 };
  };

  // ---- Where a line's earlier work stands.
  const linksOf = (node: Node, end: number): Link[] =>
    nodes
      .filter((mate) => mate.group === node.group && mate.t >= node.t && mate.t <= end)
      .flatMap((mate) =>
        rowSources(mate.row).flatMap((source): Link[] => {
          const names = [source.id, source.id.split('.')[0]!];
          const found = [...now.keys()].findLast(
            (element) => names.includes(element.id) && element.node && element.node !== mate,
          )?.node;
          if (!found || found.group === node.group) return [];
          const base = { node: found, at: 0.5, share: 1, term: 0, terms: 1 };
          if (drawnNode(found)) return [{ ...base, prose: false, drawn: true }];
          const content =
            found.versions.filter((v) => v.t <= Math.max(settled.get(found)!, mate.t)).at(-1)
              ?.content ?? found.content;
          const part = selectorRanges(content, source)[(source.occurrence ?? 1) - 1];
          if (!part) return [{ ...base, prose: false, drawn: false }];
          const at = (part.start + part.end) / 2 / content.length;
          const starts = found.math ? termStarts(content) : [0];
          return [
            {
              node: found,
              // Arabic prose runs from the right, also around the mathematics inside it.
              at: found.math || !/[\u0590-\u08FF]/u.test(content) ? at : 1 - at,
              share: (part.end - part.start) / content.length,
              prose: source.text !== undefined,
              drawn: false,
              term: starts.findLastIndex((start) => start <= (part.start + part.end) / 2),
              terms: starts.length,
            },
          ];
        }),
      );
  /** Lower is better: one view, near the sources, a short board, the usual size. */
  const costOf = (found: Seat, links: readonly Link[], order: number, mates?: Box) => {
    const { fit, x, y } = found;
    const { top } = tops.at(-1)!;
    const elsewhere = tops.some((view) => whole(y, fit.h, view.top));
    // One small move of the view shows this work together with the work it stands beside.
    const near = mates && Math.max(y + fit.h, bottom(mates)) - Math.min(y, mates.y) <= page;
    let cost = whole(y, fit.h, top) ? 0 : near ? 40 : elsewhere ? 250 : 1000;
    for (const { node, at } of links) {
      const from = boxOf(node);
      if (!from) continue;
      const dx = x + fit.w / 2 - from.x - from.width * at;
      const dy = y - bottom(from);
      cost += Math.hypot(dx * 0.6, dy) / 12 / links.length;
      const path = { x: Math.min(x, x - dx), y: bottom(from), width: Math.abs(dx), height: dy };
      if (dy > 0)
        cost +=
          14 * [...now.values()].filter((box) => box !== from && touches(box, path, -1)).length;
    }
    return cost + Math.max(0, y + fit.h - low) / 8 + (fit.lines - 1) * 12 + order * 60;
  };

  const commit = (node: Node, found: Seat, end: number, shelf?: Shelf, opens = false) => {
    const { track, fit, y } = found;
    let { x } = found;
    const row = shelf ?? { lead: node, nodes: [] };
    const previous = shelf ? undefined : track.shelves.at(-1);
    if (!shelf) track.shelves.push(row);
    row.nodes.push(node);
    shelfOf.set(node, row);
    trackOf.set(node, track);
    settled.set(node, end);
    node.size = fit.size;
    node.measure = fit.looks[0]!.op;
    if (node.measure.op === 'write') node.content = node.measure.text;
    fit.looks.slice(1).forEach((item, i) => wrote(node, i, item));
    // Whole units, rounded inward so no line crosses a margin it was fitted to.
    node.ax = node.math ? Math.ceil(x - fit.l - 1e-6) : Math.floor(x - fit.l + 1e-6);
    x = node.ax + fit.l;
    node.x = x;
    node.y = Math.round(y);
    let box: Box = { x, y: node.y, width: fit.w, height: fit.h };
    if (fit.scroll) {
      const window = { left: area.left, right: area.right };
      node.clip = [window.left, window.right - window.left];
      box = { ...box, x: window.left, width: window.right - window.left };
    }
    set(node.element, box, node.t);
    if (node.math && track.start === undefined) track.start = x;
    if (!track.frame) {
      low = Math.max(low, bottom(box));
      last = { track, shelf: row };
      // Work that starts beside other work is seen together with it, if one view can hold both.
      const together =
        track.band && track.shelves.length === 1 && row.nodes.length === 1
          ? union(track.band.tracks.flatMap((mate) => trackBox(mate) ?? []))
          : undefined;
      if (together && together.height > box.height + 1 && together.height <= page)
        view(
          together,
          linksOf(node, end).map((link) => boxOf(link.node)),
          node.t,
        );
      view(
        box,
        [
          previous && !opens ? shelfBox(previous) : undefined,
          // If only the title has to scroll away, keep the picture and its givens together.
          // A revised board keeps the picture through all the work on it that one view can hold.
          ...track.shelves.flatMap(({ lead }) =>
            (
              board.readingEdge
                ? lead.kind === 'image' && lead.group === node.group
                : captioned.has(lead) && lead.group === node.group && step(lead) === step(node)
            )
              ? [boxOf(lead)]
              : [],
          ),
          ...linksOf(node, end).map((link) => boxOf(link.node)),
        ],
        node.t,
        opens ? [] : lineage(node, end).map(boxOf),
      );
    }
  };
  const wrote = (node: Node, i: number, item: Look) => {
    const version = node.versions[i]!;
    version.measure = item.op as TextOp;
    if (item.op.op !== 'write' || item.op.text === version.content) return;
    version.content = item.op.text;
    version.wrapped = true;
  };
  /** The lines this work has grown from: its own column, and the lines that column came from. */
  const lineage = (node: Node, end: number) => {
    const found = new Set([node]);
    for (const item of found) {
      const column = trackOf.get(item)?.shelves.flatMap((shelf) => shelf.nodes) ?? [];
      for (const earlier of [...column, ...linksOf(item, end).map((link) => link.node)])
        found.add(earlier);
    }
    return [...found];
  };
  /** Make sure one view shows this ink whole. A view opens between lines, never through one. */
  const view = (
    box: Box,
    earlier: readonly (Box | undefined)[],
    t: number,
    work: readonly (Box | undefined)[] = [],
  ) => {
    if (tops.some(({ top }) => whole(box.y, box.height, top))) return;
    const within = (boxes: readonly (Box | undefined)[], room: number) =>
      boxes.flatMap((item) => (item && bottom(box) - item.y <= room ? item.y : []));
    // What this line continues from or comes from stays in sight, as far as one view can hold it.
    // So does the work before that, in half of the view: the other half is for what comes next,
    // and another part of the same work can still stand beside this one.
    const from = Math.min(box.y, ...within(earlier, page), ...within(work, page / 2));
    const ink = [...now.values()];
    const best = [from - HEADROOM, from - 8, ...ink.flatMap((b) => [bottom(b) + 6, b.y - 8])]
      .map((top) => Math.max(0, Math.round(top)))
      .filter(
        (top) =>
          whole(box.y, box.height, top) && !ink.some((b) => b.y < top - 1 && bottom(b) > top + 1),
      )
      .sort((a, b) => Math.abs(a - from + HEADROOM) - Math.abs(b - from + HEADROOM))[0];
    const top = best ?? Math.max(0, Math.round(box.y - 8));
    if (tops.some((item) => Math.abs(item.top - top) < 1)) return;
    tops = [...tops, { top, t }].sort((a, b) => a.top - b.top);
  };

  /** Under the last line of a column. A line too wide for it takes the board below the band. */
  const under = (node: Node, track: Track, end: number, fresh: boolean): Seat | undefined => {
    const box = trackBox(track);
    const previous = track.shelves.findLast((shelf) => shelfBox(shelf));
    const from = { top: box ? bottom(box) : low, gap: gapFor(previous, node, fresh) };
    return (
      seat(node, track, end, from) ??
      (track.frame
        ? undefined
        : (seat(node, track, end, { ...from, wide: true }) ??
          seat(node, track, end, { ...from, wide: true, scroll: true })))
    );
  };
  const tooWide = (node: Node) =>
    fail(node.path, node.kind === 'table' ? 'blockWidth' : node.math ? 'width' : 'margin');

  /** A column beside a drawing, a table or a text, where the board leaves room for it. */
  const sideOf = (track: Track): Track | undefined => {
    if (track.band) {
      if (track.band.kind !== 'side') return undefined;
      return track.band.tracks.find((other) => other !== track);
    }
    // A title over the picture has a line of its own. It takes no space beside the picture.
    const box = board.readingEdge
      ? union(
          track.shelves.flatMap((shelf) =>
            shelf.lead.role === 'title' ? [] : (shelfBox(shelf) ?? []),
          ),
        )
      : trackBox(track);
    return box && sideAt(box);
  };
  const sideAt = (box: Box): Track | undefined => {
    if (slots < 2) return undefined;
    const after = area.right - right(box) - COLUMN_GAP;
    const before = box.x - COLUMN_GAP - area.left;
    // Prose is read first, from the language's own side.
    const toRight = after === before ? rtl : after > before;
    const wide = toRight ? after : before;
    if (wide < COLUMN) return undefined;
    const left = toRight ? area.right - wide : area.left;
    return {
      left,
      right: left + wide,
      centre: left + wide / 2,
      reserve: Math.min(reserve, wide * 0.62),
      reading: wide,
      shelves: [],
    };
  };
  const joinSide = (track: Track, side: Track) => {
    if (track.band) return;
    tracks.push(side);
    const pair = side.left > track.centre ? [track, side] : [side, track];
    const band: Band = { kind: 'side', tracks: pair, top: trackBox(track)!.y };
    track.band = side.band = band;
    bands.push(band);
  };
  const inSide = (
    node: Node,
    anchor: Node,
    end: number,
  ): (Seat & { join: () => void }) | undefined => {
    const track = trackOf.get(anchor)!;
    const side = sideOf(track);
    if (!side) return undefined;
    const found = trackBox(side)
      ? under(node, side, end, node.relation === 'next')
      : seat(node, side, end, { top: boxOf(anchor)!.y, gap: 0 });
    return found && { ...found, join: () => joinSide(track, side) };
  };

  // Use the measured line breaks and ink, including marks and formula widths. A short
  // name fits below its picture, even when its source contains a long TeX command.
  const prose = (node: Node, fit: Fit) =>
    node.kind === 'write' && node.role !== 'title' && (fit.lines > 1 || fit.w >= COLUMN);
  const readableSide = (node: Node, found?: Seat) =>
    !!found && !found.fit.scroll && found.fit.lines <= 3 && prose(node, found.fit);
  /** Test the same side seat the next write will use before committing a shifted picture. */
  const withExplanation = (node: Node, end: number, drawing: Seat) => {
    const mate = nodes.find((other) => other.t > node.t && other.t <= end);
    if (
      node.kind !== 'image' ||
      mate?.kind !== 'write' ||
      mate.targetElement?.node !== node ||
      (mate.relation !== 'below' && mate.relation !== 'label')
    )
      return false;
    const side = sideAt({
      x: drawing.x,
      y: drawing.y,
      width: drawing.fit.w,
      height: drawing.fit.h,
    });
    if (!side) return false;
    const candidate = seat(mate, side, end, { top: drawing.y, gap: 0 });
    return !!candidate && readableSide(mate, candidate) && candidate.y < drawing.y + drawing.fit.h;
  };
  /** Prose about a picture reads beside it where the board has a comfortable column left. */
  const explain = (node: Node, target: Node, end: number) => {
    if (!board.readingEdge || target.kind !== 'image' || node.kind !== 'write') return false;
    const found = inSide(node, target, end);
    if (!found || !readableSide(node, found) || found.y >= bottom(boxOf(target)!)) return false;
    found.join();
    commit(node, found, end);
    return true;
  };

  const isOpen = (track: Track) =>
    last !== undefined &&
    (last.track === track || (track.band !== undefined && last.track.band === track.band));

  // Reserve both columns before the first picture is committed. Only two consecutive
  // images explicitly compared in the same released sentence can share this decision.
  // Keep their actual column bounds for following captions and calculations.
  const reserved = new Map<Node, Seat>();
  const pair = (node: Node, end: number) => {
    if (node.kind !== 'image' || node.t >= end) return false;
    const mate = nodes.find((n) => n.t === node.t + 1);
    if (mate?.kind !== 'image' || mate.relation !== 'column' || mate.targetElement?.node !== node)
      return false;
    const width = Math.floor((room - COLUMN_GAP) / 2);
    const column = (left: number): Track => ({
      left,
      right: left + width,
      centre: left + width / 2,
      reserve: Math.min(reserve, width * 0.62),
      reading: width,
      shelves: [],
    });
    const left = column(area.left),
      right = column(area.right - width);
    const first = seat(node, rtl ? right : left, end, {
      top: low,
      gap: gapFor(last?.shelf, node, true),
    });
    if (!first) return false;
    const second = seat(mate, rtl ? left : right, end, { top: first.y, gap: 0 });
    if (
      !second ||
      second.y !== first.y ||
      [first, second].some(({ fit }) => fit.w < 155 || fit.h < 100)
    )
      return false;
    const band: Band = { kind: 'column', tracks: [left, right], top: first.y };
    left.band = right.band = band;
    bands.push(band);
    tracks.push(left, right);
    reserved.set(mate, second);
    commit(node, first, end);
    return true;
  };

  /** A new group: beside, under or after the work it comes from. */
  const start = (node: Node, end: number) => {
    const links = linksOf(node, end);
    const from = [...new Set(links.map((link) => trackOf.get(link.node)!))];
    const hit = new Set(from.flatMap((track) => track.branch ?? []).map((branch) => branch));
    const branches = [...hit].filter(
      (branch, i, all) =>
        all.findIndex((b) => b.family === branch.family && b.index === branch.index) === i,
    );
    const family = branches[0]?.family;
    const joins =
      branches.length > 1 && branches.every((branch) => branch.family === family)
        ? family
        : undefined;
    const merged = joins ?? from.find((track) => track.merged)?.merged;
    const options: (Seat & { join?: () => void })[] = [];
    const single = from.length === 1 ? from[0]! : undefined;
    const link = links[0];

    // Beside the drawing, table or text that it explains.
    const anchor =
      link && single && (link.drawn || (link.prose && !link.node.math))
        ? link.node
        : !links.length &&
            last &&
            node.kind === 'write' &&
            node.role !== 'title' &&
            drawnNode(last.shelf.lead) &&
            step(last.shelf.lead) === step(node)
          ? last.shelf.lead
          : undefined;
    if (anchor && isOpen(trackOf.get(anchor)!)) {
      const found = inSide(node, anchor, end);
      if (found) options.push({ ...found, cost: costOf(found, links, 0) });
    }

    const partial = link && single && !link.drawn && !link.prose && link.share < 0.7;
    const branch = branches.length === 1 && !joins ? branches[0] : undefined;
    let own: Family | undefined;
    if (single && !branch && !merged && links.length && !anchor) {
      own = families.find((item) => item.source === single);
      if (!own) {
        own = { source: single, branches: [], merged: [] };
        families.push(own);
      }
    }
    if (own && partial && slots > 1) {
      // Under its own term, beside the other parts of the same line that are already out.
      const columns = Math.min(slots, Math.max(2, link.terms));
      const slot =
        link.terms > 1
          ? Math.floor((link.term * columns) / link.terms)
          : Math.min(columns - 1, Math.floor(link.at * columns));
      const share = room / columns;
      const centre = area.left + share * (slot + 0.5);
      const open = bands.findLast(
        (band) => band.kind === 'branch' && own!.branches.flat().some((t) => t.band === band),
      );
      const track: Track = {
        ...area,
        centre,
        reserve: Math.min(300, share * 0.7),
        reading: share - COLUMN_GAP,
        shelves: [],
      };
      if (open && open.tracks.some(isOpen)) {
        const at = open.tracks.findIndex((other) => other.centre > centre + 1);
        const place = at < 0 ? open.tracks.length : at;
        const taken = open.tracks.some((other) => Math.abs(other.centre - centre) <= 1);
        track.band = { ...open, tracks: open.tracks.toSpliced(place, 0, track) };
        const found = taken ? undefined : seat(node, track, end, { top: open.top, gap: 0 });
        if (found && found.y - open.top < 2 * EM)
          options.push({
            ...found,
            cost: costOf(
              found,
              links,
              0,
              union(open.tracks.flatMap((mate) => trackBox(mate) ?? [])),
            ),
            join: () => {
              tracks.push(track);
              open.tracks.splice(place, 0, track);
              track.band = open;
            },
          });
      }
      const alone: Track = { ...track, band: undefined };
      const gap = gapFor(last?.shelf, node, true);
      const found = seat(node, alone, end, { top: low, gap });
      if (found)
        options.push({
          ...found,
          cost: costOf(found, links, open ? 1 : 0),
          join: () => {
            tracks.push(alone);
            alone.band = { kind: 'branch', tracks: [alone], top: found.y };
            bands.push(alone.band);
          },
        });
    }
    // On with the column that it continues. A remark stays with the work it was said in.
    const column =
      branch || (single && !partial && !anchor && !merged)
        ? (single ?? from.find((track) => track.branch === branch))
        : !links.length && node.kind === 'write' && node.role !== 'title' && last?.track.band
          ? last.track
          : undefined;
    if (column && isOpen(column) && !drawnNode(node)) {
      const found = under(node, column, end, true);
      if (found) options.push({ ...found, cost: costOf(found, links, 0) });
    }
    // After everything, in the middle of the board.
    if (!options.length || options.every((option) => option.cost > 200)) {
      const track: Track = { ...area, centre: middle, reserve, reading, shelves: [] };
      if (drawnNode(node) && slots > 1 && !board.readingEdge) {
        // Its explanation reads beside it, from the language's own side.
        const kept = room * 0.35;
        const wide = fitTo(node, room - kept - COLUMN_GAP, end);
        if (kept >= COLUMN && wide)
          track.centre = rtl ? area.left + (room - kept) / 2 : area.right - (room - kept) / 2;
      }
      const gap = gapFor(last?.shelf, node, true);
      let found =
        seat(node, track, end, { top: low, gap }) ??
        seat(node, track, end, { top: low, gap, scroll: true });
      if (board.readingEdge && node.kind === 'image' && slots > 1 && found) {
        // Test the usable width after scaling the picture. Keep the centred seat when the
        // adjacent work is a label, is too tall or can only be read under the drawing.
        const free = room - found.fit.w - COLUMN_GAP;
        if (free >= COLUMN) {
          const centre = rtl ? area.left + found.fit.w / 2 : area.right - found.fit.w / 2;
          const trial = seat(node, { ...track, centre }, end, { top: low, gap });
          if (trial && withExplanation(node, end, trial)) found = trial;
        }
      }
      if (found) {
        const chosen = found.track;
        options.push({
          ...found,
          cost: costOf(found, links, options.length ? 1 : 0),
          join: () => tracks.push(chosen),
        });
      }
    }
    const best = options.reduce<(typeof options)[number] | undefined>(
      (a, b) => (!a || b.cost < a.cost - 1e-6 ? b : a),
      undefined,
    );
    if (!best) return tooWide(node);
    best.join?.();
    const { track } = best;
    if (!track.branch && !track.merged) {
      if (merged) {
        track.merged = merged;
        merged.merged.push(track);
      } else if (branch || own) {
        const of = branch?.family ?? own!;
        const index = branch?.index ?? of.branches.length;
        track.branch = { family: of, index };
        (of.branches[index] ??= []).push(track);
      }
    }
    commit(node, best, end, undefined, node.role === 'title');
  };

  /** Another side of a comparison, in reading order. */
  const compare = (node: Node, target: Node, end: number) => {
    const track = trackOf.get(target)!;
    if (track.frame) return follow(node, track, end, true);
    const heading = followed(target);
    if (node.math && target.math && heading?.role === 'title' && trackOf.get(heading) === track)
      sharedTitles.add(heading);
    const known = track.band?.kind === 'column' ? track.band : undefined;
    const box = trackBox(track)!;
    const beside = known ? (rtl ? known.tracks[0]! : known.tracks.at(-1)!) : track;
    const edge = columnBox(beside) ?? box;
    const open = rtl
      ? { left: area.left, right: edge.x - COLUMN_GAP }
      : { left: right(edge) + COLUMN_GAP, right: area.right };
    const wide = open.right - open.left;
    if (slots > 1 && wide >= COLUMN && (!track.band || known)) {
      const reach = Math.min(wide, passage);
      const left = rtl ? open.right - reach : open.left;
      const next: Track = {
        left,
        right: left + reach,
        centre: left + reach / 2,
        reserve: Math.min(reserve, reach * 0.62),
        reading: reach,
        shelves: [],
      };
      const top = known?.top ?? edge.y;
      const found = seat(node, next, end, { top, gap: 0 });
      if (found && found.y - top < 2 * EM) {
        const band = known ?? { kind: 'column' as const, tracks: [track], top };
        if (!known) bands.push(band);
        track.band = next.band = band;
        if (rtl) band.tracks.unshift(next);
        else band.tracks.push(next);
        tracks.push(next);
        return commit(node, found, end);
      }
    }
    const next = newTrack();
    const gap = GROUP_GAP;
    const found =
      seat(node, next, end, { top: low, gap }) ??
      seat(node, next, end, { top: low, gap, scroll: true });
    return place(node, found, end);
  };
  const place = (node: Node, found: Seat | undefined, end: number) =>
    found ? commit(node, found, end) : tooWide(node);
  const follow = (node: Node, track: Track, end: number, fresh: boolean) => {
    if (track.frame) return inside(node, track.frame, end);
    let found = under(node, track, end, fresh);
    if (
      track.right - track.left < room &&
      ((!found && node.measure.op === 'write') ||
        // Work too wide for the space beside a picture takes the whole board under both.
        (board.readingEdge && !found && drawnNode(node)) ||
        (track.band?.kind === 'column' && (!found || found.fit.scroll)))
    ) {
      found = seat(node, newTrack(), end, { top: low, gap: GROUP_GAP, scroll: true }) ?? found;
    }
    return place(node, found, end);
  };

  /** In the row of its target, or on the next line of the same column. */
  const beside = (node: Node, target: Node, end: number) => {
    if (drawnNode(target)) {
      if (node.relation === 'label')
        return explain(node, target, end) ? undefined : caption(node, target, end);
      const found = inSide(node, target, end);
      if (!found) return follow(node, trackOf.get(target)!, end, false);
      found.join();
      return commit(node, found, end);
    }
    const track = trackOf.get(target)!;
    const shelf = shelfOf.get(target)!;
    const at = span(track);
    const mine = boxOf(target)!;
    const row = shelfBox(shelf)!;
    // Mathematics goes on to the right, with its Arabic explanation after it.
    const toRight = target.math || !rtl;
    const gap = node.math ? PEER_GAP : SIDE_GAP;
    const from = toRight ? right(row) + gap : row.x - gap;
    const wide = toRight ? at.right - from : from - at.left;
    const fit = wide > 0 ? fitTo(node, wide, end) : undefined;
    if (fit && fit.lines <= 2 && (fit.lines === 1 || wide >= COLUMN)) {
      const x = toRight ? from : from - fit.w;
      const y = Math.round(mine.y + (mine.height - fit.h) / 2);
      const others = obstacles(node.element, track.frame);
      const box = { x, y, width: fit.w, height: fit.h };
      if (y >= 0 && !others.some(([, other]) => touches(box, other, CLEARANCE)))
        return commit(node, { track, fit, x, y, cost: 0 }, end, shelf);
    }
    return follow(node, track, end, false);
  };
  const caption = (node: Node, target: Node, end: number) => {
    const box = boxOf(target)!;
    const track = trackOf.get(target)!;
    const at = span(track);
    const fit = fitTo(node, comfortable(node, at.right - at.left), end);
    if (!fit)
      return track.band?.kind === 'column' ? follow(node, track, end, false) : tooWide(node);
    // A name stays centred under its picture. A sentence starts at the edge of its column.
    const sentence = board.readingEdge && prose(node, fit) && track.band?.kind !== 'column';
    const x = sentence
      ? at.right - fit.w
      : clamp(box.x + (box.width - fit.w) / 2, at.left, at.right - fit.w);
    const from = { x, y: bottom(box) + CLEARANCE + 2, width: fit.w, height: fit.h };
    const y = clear(from, obstacles(node.element, track.frame));
    return place(node, y === undefined ? undefined : { track, fit, x, y, cost: 0 }, end);
  };

  const frames = new Map<Element, Track>();
  /** Inside a rect that was drawn at its own size. */
  const inside = (node: Node, frame: Element, end: number) => {
    const box = now.get(frame)!;
    let track = frames.get(frame);
    const bounds = { left: box.x + 32, right: right(box) - 32 };
    const wide = bounds.right - bounds.left;
    if (!track) {
      track = newTrack({ frame, reserve: 0, reading: wide });
      frames.set(frame, track);
    }
    Object.assign(track, { ...bounds, centre: box.x + box.width / 2 });
    const content = trackBox(track);
    const previous = track.shelves.at(-1);
    const top = content ? bottom(content) : box.y + 24;
    const { sizes } = looks.get(node) ?? { sizes: [node.size] };
    const known = looks.get(node);
    for (const size of sizes) {
      if (known) looks.set(node, narrowed(known, size));
      const found = seat(node, track, end, { top, gap: previous ? 18 : 0 });
      if (known) looks.set(node, known);
      if (!found) continue;
      const needed = Math.ceil(found.y + found.fit.h + 24 - box.y);
      if (needed <= box.height + 1) return commit(node, found, end);
      // A rect that is released together with its content is drawn as large as it needs.
      if (ends[frame.created]! < node.t || size !== sizes.at(-1)) continue;
      const grown = { ...box, height: needed };
      const reached = obstacles(frame).some(
        ([other, theirs]) =>
          other.node?.group !== node.group && touches(grown, theirs, 0) && !touches(box, theirs, 0),
      );
      if (reached) fail(frame.path ?? node.path, 'grow');
      frame.row!.h = needed;
      set(frame, grown, frame.created);
      return commit(node, found, end);
    }
    return fail(node.path, 'fit');
  };
  const narrowed = (known: { sizes: number[]; texts: Look[][][] }, size: number) => {
    const at = known.sizes.indexOf(size);
    return { sizes: [size], texts: known.texts.map((bySize) => [bySize[at]!]) };
  };

  // ---- Later changes of ink that is already on the board.
  /** The room of a line between its neighbours in the same row. */
  const free = (box: Box, element: Element) => {
    const frame = element.node?.group.container?.element;
    const outer = frame && now.get(frame);
    const own = outer ? { left: outer.x + 32, right: right(outer) - 32 } : { ...area };
    const before = now.get(element)!;
    for (const [, other] of obstacles(element, frame)) {
      if (!sideways(box, other)) continue;
      if (right(other) <= before.x + 1) own.left = Math.max(own.left, right(other) + CLEARANCE);
      else if (other.x >= right(before) - 1) own.right = Math.min(own.right, other.x - CLEARANCE);
    }
    return own;
  };
  const rewrite = (node: Node, t: number, end: number) => {
    if (t <= settled.get(node)!) return;
    const before = boxOf(node)!;
    const later = node.versions.flatMap((version, i) =>
      version.t > settled.get(node)! && version.t <= end ? [{ version, i }] : [],
    );
    settled.set(node, end);
    const { sizes, texts } = looks.get(node)!;
    const size = Math.max(0, sizes.indexOf(node.size));
    const all = later.map(({ i }) => texts[i + 1]![size]!);
    const high = Math.max(...all.map((ways) => ways[0]!.h));
    const own = free({ ...before, height: Math.max(before.height, high) }, node.element);
    const wide = own.right - own.left;
    const { x: ax, y } = anchorOf(node);
    const chosen = all.map((ways) =>
      ways.find((item) => ax + item.l >= own.left - 1 && ax + item.r <= own.right + 1),
    );
    if (chosen.every((item) => item !== undefined)) {
      later.forEach(({ i }, k) => wrote(node, i, chosen[k]!));
      const l = Math.min(...chosen.map((item) => item.l));
      const r = Math.max(...chosen.map((item) => item.r));
      const height = Math.max(...chosen.map((item) => item.h));
      return changed(node, { x: ax + l, y, width: r - l, height }, t);
    }
    // An equation that outgrew its room keeps its size and its row, and moves inside them.
    if (!later.every(({ version }) => version.math) || wide < Math.min(COLUMN, high * 4))
      return fail(rows[t]!.path, 'width');
    for (const { version, i } of later) {
      wrote(node, i, texts[i + 1]![size]![0]!);
      version.clip = [Math.round(own.left), Math.round(wide)];
    }
    const w = Math.max(...all.map((ways) => widthOf(ways[0]!)));
    const x = w >= wide ? own.left : Math.min(before.x, own.right - w);
    return changed(node, { x, y, width: Math.min(w, wide), height: high }, t);
  };
  const changed = (node: Node, box: Box, t: number) => {
    const frame = node.group.container?.element;
    const outer = frame && now.get(frame);
    const before = boxOf(node)!;
    if (outer && bottom(box) > bottom(outer) - 23) fail(rows[t]!.path, 'fit');
    const hit = obstacles(node.element, frame).some(
      ([, other]) => touches(box, other, -1) && !touches(before, other, -1),
    );
    if (hit) fail(rows[t]!.path, 'overlap');
    set(node.element, box, t);
    if (frame) return;
    low = Math.max(low, bottom(box));
    view(box, [], t);
  };
  /** An authored movement, as far along its own direction as the board has room. */
  const move = (t: number, touched: readonly Element[]) => {
    const shifts = touched.flatMap((element) => {
      const box = now.get(element);
      const by = element.changes.filter((change) => change.t === t && change.kind === 'move');
      if (!box || !by.length) return [];
      const dx = by.reduce((sum, change) => sum + (change.kind === 'move' ? change.dx : 0), 0);
      const dy = by.reduce((sum, change) => sum + (change.kind === 'move' ? change.dy : 0), 0);
      return [{ element, box, dx, dy }];
    });
    if (!shifts.length) return;
    const own = new Set(shifts.map(({ element }) => element));
    let reason: BoardFailure = 'margin';
    for (const share of [1, 0.75, 0.5, 0.25]) {
      const next = shifts.map((item) => ({
        ...item,
        to: moved(item.box, Math.round(item.dx * share), Math.round(item.dy * share)),
      }));
      const out = next.some(
        ({ element, to }) =>
          to.y < 0 ||
          (element.node
            ? to.x < area.left - 1 || right(to) > area.right + 1
            : to.x < 0 || right(to) > board.width),
      );
      const crosses = next.some(({ element, box, to }) =>
        [...now].some(
          ([other, theirs]) =>
            !own.has(other) &&
            (element.node || other.node) &&
            other.kind !== 'prior' &&
            touches(to, theirs, -1) &&
            !touches(box, theirs, -1),
        ),
      );
      if (out || crosses) {
        reason = crosses ? 'overlap' : 'margin';
        continue;
      }
      if (share < 1) moves.set(t, share);
      for (const { element, to } of next) {
        set(element, to, t);
        const { node } = element;
        if (!node) continue;
        node.shift = {
          x:
            (node.shift?.x ?? 0) +
            Math.round(shifts.find((s) => s.element === element)!.dx * share),
          y:
            (node.shift?.y ?? 0) +
            Math.round(shifts.find((s) => s.element === element)!.dy * share),
        };
        low = Math.max(low, bottom(to));
        view(to, [], t);
      }
      return;
    }
    fail(rows[t]!.path, reason);
  };

  /** A coordinate drawing stays as it was drawn, below the work that is already written. */
  const draw = (element: Element, t: number) => {
    const own = natural.get(element);
    if (!own) return;
    const written = [...now].filter(([other]) => other.node);
    const near = elements.filter(
      (other) =>
        other !== element &&
        lifts.has(other) &&
        now.has(other) &&
        natural.get(other) &&
        touches(own, natural.get(other)!, 60),
    );
    let lift = near.length ? lifts.get(near.at(-1)!)! : undefined;
    if (lift === undefined) {
      const together = elements.filter(
        (other) =>
          other.kind === 'drawing' &&
          other.created >= t &&
          other.created <= ends[t]! &&
          natural.get(other),
      );
      lift = 0;
      for (const other of together) {
        const y = clear(moved(natural.get(other)!, 0, lift), written);
        if (y !== undefined) lift = y - natural.get(other)!.y;
      }
    }
    const box = moved(own, 0, lift);
    if (written.some(([, other]) => touches(box, other, -1))) fail(element.path!, 'overlap');
    lifts.set(element, lift);
    set(element, box, t);
    view(box, [], t);
  };

  const paint = (t: number) => {
    const end = ends[t]!;
    const touched = changes.get(t) ?? [];
    for (const element of touched) {
      if (!now.has(element)) continue;
      const change = element.changes.find((item) => item.t === t)!;
      if (change.kind === 'erase') set(element, undefined, t);
      else if (change.kind === 'replace') {
        if (element.node) rewrite(element.node, t, end);
        else {
          const box = change.version.measure && board.boxOf(change.version.measure);
          const offset = moved(natural.get(element)!, 0, lifts.get(element) ?? 0);
          const at = now.get(element)!;
          if (box)
            set(
              element,
              moved(
                box,
                at.x - offset.x + (element.offset?.x ?? 0),
                at.y - natural.get(element)!.y + (element.offset?.y ?? 0),
              ),
              t,
            );
        }
      }
    }
    move(t, touched);
    const { row, path } = rows[t]!;
    if (row.op === 'cell')
      for (const table of board.tables.values())
        for (const cell of table.cells) {
          if (cell.t !== t) continue;
          const ways = cellLooks.get(cell)!;
          const tall = ((tableSize(table) ?? 32) * table.rowHeight!) / (table.stacked ? 2 : 1) - 6;
          const found = ways.find(
            (item) => widthOf(item) <= table.columns![cell.column]! - 12 && item.h <= tall,
          );
          if (!found) return fail(path, 'cell');
          const op = found.op as Extract<TextOp, { op: 'write' }>;
          cell.look = { text: op.text, size: op.size! };
        }
    const element = elements.find((item) => item.created === t);
    if (!element) return;
    if (!element.node) return draw(element, t);
    const { node } = element;
    const target = node.targetElement;
    const paired = reserved.get(node);
    if (paired) return commit(node, paired, end);
    if (node.relation === 'next' && pair(node, end)) return;
    if (node.relation === 'next') return start(node, end);
    if (node.relation === 'inside') return inside(node, target!, end);
    if (!target?.node) {
      // Under a drawing or the earlier board, in line with it.
      const box = target && now.get(target);
      if (!box) return start(node, end);
      const track = newTrack({ centre: clamp(box.x + box.width / 2, area.left, area.right) });
      if (node.math) track.start = clamp(box.x, area.left, area.right);
      else track.reading = Math.min(room, Math.max(box.width, COLUMN));
      const from = { top: bottom(box), gap: EM };
      return place(
        node,
        seat(node, track, end, from) ?? seat(node, track, end, { ...from, scroll: true }),
        end,
      );
    }
    if (node.relation === 'column') return compare(node, target.node, end);
    if (node.relation === 'below') {
      // A closing note attached to the shared title follows the longer side,
      // including when a narrow board had to stack the two sides.
      if (node.kind === 'write' && node.role === 'note' && sharedTitles.has(target.node)) {
        const found = seat(node, newTrack(), end, {
          top: low,
          gap: gapFor(last?.shelf, node, false),
        });
        if (found) return commit(node, found, end);
      }
      if (explain(node, target.node, end)) return;
      return follow(node, trackOf.get(target.node)!, end, false);
    }
    return beside(node, target.node, end);
  };
  const tableSize = (table: ProgressiveTable) => {
    const node = [...board.tables].find(([, item]) => item === table)?.[0];
    return node && node.size;
  };

  let stop: BoardPlan['stop'];
  for (let t = 0; t < rows.length && !stop; t++)
    try {
      paint(t);
    } catch (error) {
      if (!board.partial || !(error instanceof WhiteboardWriterError)) throw error;
      stop = { t: ends.indexOf(ends[t]!), reason: error };
    }

  // ---- What stands where, for the reports.
  const groupsIn = (list: readonly Track[]) =>
    new Set(list.flatMap((track) => track.shelves.flatMap((s) => s.nodes.map((n) => n.group))))
      .size;
  const across = (list: readonly Track[]) =>
    Math.max(1, ...bands.map((band) => list.filter((track) => track.band === band).length));
  const report: { t: number; item: BoardPlanReport['clusters'][number] }[] = [];
  const reported = new Set<Track>();
  const add = (pattern: BoardPattern | 'placed', list: readonly Track[]) => {
    for (const track of list) reported.add(track);
    const t = Math.min(...list.flatMap((track) => track.shelves.map((s) => s.lead.t)));
    const boxes = list.flatMap((track) => trackBox(track) ?? []);
    const height = union(boxes)?.height ?? 0;
    report.push({
      t,
      item: {
        pattern,
        groups: groupsIn(list),
        columns: across(list),
        views: Math.max(1, Math.ceil(height / board.height)),
      },
    });
  };
  for (const family of families)
    if (family.branches.length > 1) add('branching', family.branches.flat());
  for (const band of bands) {
    if (band.tracks.some((track) => reported.has(track)) || band.tracks.length < 2) continue;
    const anchor = band.tracks.flatMap((track) => track.shelves).find((s) => drawnNode(s.lead));
    if (band.kind === 'column') add('comparison', band.tracks);
    else if (!anchor) add('text-analysis', band.tracks);
    else add(anchor.lead.kind === 'table' ? 'table-data' : 'visual-explanation', band.tracks);
  }
  for (const track of tracks)
    if (!reported.has(track) && track.shelves.length)
      add(track.frame ? 'placed' : 'sequential', [track]);
  return {
    tops: tops.filter(({ t }) => !stop || t < stop.t),
    ...(stop && { stop }),
    report: report.sort((a, b) => a.t - b.t).map(({ item }) => item),
    lifts,
    moves,
  };
}

/** The natural width of each column of a measured table. */
function columnWidths(
  rows: readonly (readonly string[])[],
  op: TextOp,
  total: number,
  size: number,
): number[] {
  const known = boardMeasurement(op)?.columnWidths;
  if (known) return [...known];
  const widest = rows[0]!.map((_, c) => Math.max(1, ...rows.map((row) => [...row[c]!].length)));
  const sum = widest.reduce((a, b) => a + b, 0);
  return widest.map((width) => Math.max(size * 2, (total * width) / sum));
}
