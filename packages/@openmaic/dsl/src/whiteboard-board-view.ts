import { walkWhiteboardContent } from './whiteboard-board-links.js';
import {
  whiteboardMarkTargetError,
  type WhiteboardMarkTarget,
  type WhiteboardProgram,
} from './whiteboard-episode.js';

/**
 * How one measured board is presented. The trusted placement step derives all of it from the
 * authored groups, their stored sources and the measured ink. The writer never supplies it.
 *
 * The operations of a program carry its main placement. `boardLayouts` holds the same
 * operations placed for other board widths, so every width has one set of ids, cues, words
 * and spans, and one narration.
 */
export interface WhiteboardBoardView {
  v: 1;
  /** The board width and the height one view comfortably shows, in board units. */
  width: number;
  height: number;
  tones: WhiteboardBoardToneItem[];
  /** The safe start of each view, from the top of the board down. */
  tops: number[];
  /** What brought each view out. Server only: a hold names no view of later work. */
  opens?: WhiteboardBoardOpening[];
  /** Equations that are wider than their room at the smallest readable size. */
  windows?: WhiteboardBoardWindow[];
  /** Tables that are drawn as a grid of ordinary ink. */
  tables?: WhiteboardBoardTable[];
  /** Where the ink ends. Server only: an earlier hold never tells how much is still to come. */
  bottom?: number;
}

/**
 * The room that one version of an equation moves inside, from left to right. The equation keeps
 * its size and its row, and only it moves: the board around it stays where it is.
 */
export interface WhiteboardBoardWindow {
  id: string;
  /** The content version, counted as in the stored links. */
  version: number;
  left: number;
  width: number;
}

/**
 * One table whose ink is ordinary ink: a frame, its lines and its cells. When it is wider than
 * the board, even with its words wrapped, it stands in parts, one below the other, or moves in
 * its own room. Everything follows from the table as it is first shown, so it says nothing of a
 * cell that is still to come. A cell, a row or a column is found here by its authored place.
 */
export interface WhiteboardBoardTable {
  /** The frame, which has the id of the table. */
  id: string;
  lines: string[];
  /** Each cell that has words, by its row and column in authored order. */
  cells: { id: string; row: number; column: number }[];
  /** Where each authored column stands, whatever direction the table is read in. */
  columns: { left: number; top: number; width: number }[];
  rowHeight: number;
  /** It moves inside this room. The first column names the rows, so it stays at its side. */
  room?: { left: number; width: number; side: 'left' | 'right'; scrollFirst?: true };
  /** Ink that stands once more over a later part: the frame, the lines and the first column. */
  repeats?: { id: string; dx: number; dy: number }[];
}

/** The spoken sentence that opens a view, or the whole step when no sentence cues it. */
export interface WhiteboardBoardOpening {
  step: string;
  sentence?: string;
}

/**
 * What a part of the board is for: `result`, or the branch it belongs to, in the order the
 * branches started: `a` to `z`, then `aa`, `ab` and so on. The player owns the colour and the
 * line of each.
 */
export type WhiteboardBoardTone = string;

/** The tone of one branch, counted from 0. */
export function whiteboardBranchTone(index: number): WhiteboardBoardTone {
  const letter = String.fromCharCode(97 + (index % 26));
  return index < 26 ? letter : whiteboardBranchTone(Math.floor(index / 26) - 1) + letter;
}

export interface WhiteboardBoardToneItem {
  id: string;
  /** The content version, counted as in the stored links. */
  version: number;
  tone: WhiteboardBoardTone;
  /** One exact part. Absent means all new content of this version. */
  part?: WhiteboardMarkTarget;
  /**
   * The stored links this emphasis follows from. Server only: a hold sends the emphasis once
   * all of them are out, so a colour never tells of a relationship that is still to come.
   */
  links?: { id: string; version: number }[];
}

/** The place of one operation on another board width: only {@link WHITEBOARD_PLACE_FIELDS}. */
export type WhiteboardOpPlace = Record<string, number | string | number[]>;

export interface WhiteboardBoardLayout {
  width: number;
  height: number;
  tops: number[];
  opens?: WhiteboardBoardOpening[];
  windows?: WhiteboardBoardWindow[];
  tables?: WhiteboardBoardTable[];
  bottom?: number;
  /**
   * By step id: one entry for each operation of the step, null when it has no place. From the
   * first work that this width has no room for, every later operation has none either.
   */
  steps: Record<string, (WhiteboardOpPlace | null)[]>;
}

/** Every field that says where or how large an operation is, never what it says. */
export const WHITEBOARD_PLACE_FIELDS: ReadonlySet<string> = new Set([
  'x',
  'y',
  'w',
  'h',
  'x1',
  'y1',
  'x2',
  'y2',
  'cx',
  'cy',
  'rx',
  'ry',
  'dx',
  'dy',
  'size',
  'width',
  'd',
  'text',
  'columnWidths',
]);

/** A wrapped line may break elsewhere. The words themselves never differ. */
export const sameWhiteboardWords = (a: string, b: string) =>
  a.replace(/\s+/gu, ' ').trim() === b.replace(/\s+/gu, ' ').trim();

type Placed = Pick<WhiteboardProgram, 'boardView' | 'boardLayouts' | 'steps'>;

/** Whether a layout has a place for every one of these operations that needs one. */
export const whiteboardLayoutWhole = (
  layout: Pick<WhiteboardBoardLayout, 'steps'>,
  steps: WhiteboardProgram['steps'],
): boolean =>
  steps.every(({ id, ops }) =>
    ops.every(
      (op, i) =>
        layout.steps[id]?.[i] ||
        !Object.keys(op).some(
          (key) =>
            key !== 'text' &&
            WHITEBOARD_PLACE_FIELDS.has(key) &&
            (op as unknown as Record<string, unknown>)[key] !== undefined,
        ),
    ),
  );

/**
 * A width that has no place for the operation at `step` and `op`. It keeps the places of every
 * earlier sentence, so a student sees it until that work is out, and nothing before says that
 * it ends.
 */
export function cutWhiteboardLayout(
  main: Pick<WhiteboardProgram, 'steps'>,
  layout: WhiteboardBoardLayout,
  step: number,
  op: number,
): WhiteboardBoardLayout {
  const { ops } = main.steps[step]!;
  const sentence = ops[op]?.cue?.sentenceId;
  const first = sentence ? ops.findIndex(({ cue }) => cue?.sentenceId === sentence) : op;
  return {
    ...layout,
    steps: Object.fromEntries(
      main.steps.map(({ id }, i) => [
        id,
        layout.steps[id]!.map((place, k) => (i < step || (i === step && k < first) ? place : null)),
      ]),
    ),
  };
}

/** The board widths that have a place for all of this program, widest first. */
export function whiteboardBoardWidths(program: Placed): number[] {
  if (!program.boardView) return [];
  return [
    program.boardView.width,
    ...(program.boardLayouts ?? [])
      .filter((layout) => whiteboardLayoutWhole(layout, program.steps))
      .map(({ width }) => width),
  ].sort((a, b) => b - a);
}

/**
 * The same program placed for one of its widths. Without that width, or for a program with
 * no measured view, the main placement is returned.
 */
export function whiteboardProgramAt<P extends Placed>(program: P, width?: number): P {
  if (!program.boardLayouts) return program;
  const { boardLayouts, ...main } = program;
  const layout = boardLayouts.find((item) => item.width === width);
  if (!layout || !program.boardView) return main as unknown as P;
  return {
    ...main,
    boardView: {
      v: program.boardView.v,
      tones: program.boardView.tones,
      width: layout.width,
      height: layout.height,
      tops: layout.tops,
      ...(layout.windows && { windows: layout.windows }),
      ...(layout.tables && { tables: layout.tables }),
      ...(layout.bottom !== undefined && { bottom: layout.bottom }),
    },
    steps: program.steps.map((step) => ({
      ...step,
      ops: step.ops.map((op, i) => ({ ...op, ...layout.steps[step.id]?.[i] })),
    })),
  } as unknown as P;
}

const record = (item: unknown): item is Record<string, unknown> =>
  item !== null && typeof item === 'object' && !Array.isArray(item);
const only = (item: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(item).every((key) => keys.includes(key));
const finite = (item: unknown): item is number => typeof item === 'number' && Number.isFinite(item);
const TONE = /^(?:[a-z]{1,2}|result)$/;

/** The players refuse a table with more. */
const TABLE_COLUMNS = 32;
const TABLE_ROWS = 64;

/** `kinds` gives the operation that first drew each object. */
function tableError(item: unknown, board: number, kinds: ReadonlyMap<string, string>): boolean {
  if (
    !record(item) ||
    !only(item, ['id', 'lines', 'cells', 'columns', 'rowHeight', 'room', 'repeats']) ||
    kinds.get(item.id as string) !== 'rect' ||
    !Array.isArray(item.lines) ||
    !Array.isArray(item.cells) ||
    !Array.isArray(item.columns) ||
    !item.columns.length ||
    item.columns.length > TABLE_COLUMNS ||
    !finite(item.rowHeight) ||
    item.rowHeight <= 0
  )
    return true;
  const ids = new Set<unknown>([item.id, ...item.lines]);
  if (!item.lines.every((id) => kinds.get(id as string) === 'line')) return true;
  if (ids.size !== 1 + item.lines.length) return true;
  const { length } = item.columns;
  for (const cell of item.cells as unknown[]) {
    if (
      !record(cell) ||
      !only(cell, ['id', 'row', 'column']) ||
      kinds.get(cell.id as string) !== 'write' ||
      ids.has(cell.id) ||
      !Number.isSafeInteger(cell.row) ||
      (cell.row as number) < 0 ||
      (cell.row as number) >= TABLE_ROWS ||
      !Number.isSafeInteger(cell.column) ||
      (cell.column as number) < 0 ||
      (cell.column as number) >= length
    )
      return true;
    ids.add(cell.id);
  }
  const placed = (column: unknown) =>
    record(column) &&
    only(column, ['left', 'top', 'width']) &&
    finite(column.left) &&
    finite(column.top) &&
    finite(column.width) &&
    column.width > 0;
  if (!item.columns.every(placed)) return true;
  const { room, repeats } = item;
  if (
    room !== undefined &&
    (!record(room) ||
      !only(room, ['left', 'width', 'side', 'scrollFirst']) ||
      ('scrollFirst' in room && room.scrollFirst !== true) ||
      !finite(room.left) ||
      !finite(room.width) ||
      room.left < 0 ||
      room.width <= (room.scrollFirst ? 0 : (item.columns[0] as { width: number }).width) ||
      room.left + room.width > board ||
      (room.side !== 'left' && room.side !== 'right'))
  )
    return true;
  return (
    repeats !== undefined &&
    (!Array.isArray(repeats) ||
      !repeats.every(
        (repeat: unknown) =>
          record(repeat) &&
          only(repeat, ['id', 'dx', 'dy']) &&
          ids.has(repeat.id) &&
          finite(repeat.dx) &&
          finite(repeat.dy),
      ))
  );
}

/** `equations` names every content version that is an equation. */
function sizeError(
  item: Record<string, unknown>,
  equations: ReadonlySet<string>,
  kinds: ReadonlyMap<string, string>,
): string | null {
  if (!finite(item.width) || item.width < 320 || item.width > 4096)
    return 'a board width must be 320 to 4096 units';
  if (!finite(item.height) || item.height < 320 || item.height > 8192)
    return 'a board view height must be 320 to 8192 units';
  if (
    !Array.isArray(item.tops) ||
    !item.tops.length ||
    !item.tops.every((top, i, all) => finite(top) && top >= 0 && (!i || top > all[i - 1]))
  )
    return 'board views must start in order from the top';
  if (item.bottom !== undefined && (!finite(item.bottom) || item.bottom < 0))
    return 'the end of a board must be finite';
  if (
    item.opens !== undefined &&
    (!Array.isArray(item.opens) ||
      item.opens.length !== item.tops.length ||
      !item.opens.every(
        (opener: unknown) =>
          record(opener) &&
          only(opener, ['step', 'sentence']) &&
          typeof opener.step === 'string' &&
          (opener.sentence === undefined || typeof opener.sentence === 'string'),
      ))
  )
    return 'each board view names what opened it';
  if (
    item.windows !== undefined &&
    (!Array.isArray(item.windows) ||
      !item.windows.every(
        (window: unknown) =>
          record(window) &&
          only(window, ['id', 'version', 'left', 'width']) &&
          equations.has(window.version + ':' + window.id) &&
          finite(window.left) &&
          finite(window.width) &&
          window.left >= 0 &&
          window.width > 0 &&
          window.left + window.width <= (item.width as number),
      ))
  )
    return 'a board window holds one equation inside the board';
  if (
    item.tables !== undefined &&
    (!Array.isArray(item.tables) ||
      item.tables.some((table) => tableError(table, item.width as number, kinds)))
  )
    return 'a wide board table names its own ink, its columns and its room';
  return null;
}

/** The first problem of a stored view, or null. The program's own steps are already valid. */
export function whiteboardBoardViewError(program: WhiteboardProgram): string | null {
  const view: unknown = program.boardView;
  const layouts: unknown = program.boardLayouts;
  if (view === undefined)
    return layouts === undefined ? null : 'boardLayouts require the saved boardView';
  if (
    !record(view) ||
    view.v !== 1 ||
    !only(view, ['v', 'width', 'height', 'tones', 'tops', 'opens', 'windows', 'tables', 'bottom'])
  )
    return 'boardView must be a version 1 view';
  if (program.guidedBoard !== true) return 'boardView requires the saved guidedBoard capability';
  const content = new Set<string>();
  const equations = new Set<string>();
  const kinds = new Map<string, string>();
  walkWhiteboardContent(program.steps, ({ id, version, op }) => {
    content.add(version + ':' + id);
    if (version === 1) kinds.set(id, op.op);
    if ('latex' in op && op.latex !== undefined) equations.add(version + ':' + id);
  });
  const size = sizeError(view, equations, kinds);
  if (size) return size;
  if (!Array.isArray(view.tones)) return 'boardView needs its list of tones';
  for (const tone of view.tones as unknown[]) {
    if (
      !record(tone) ||
      !only(tone, ['id', 'version', 'tone', 'part', 'links']) ||
      typeof tone.tone !== 'string' ||
      !TONE.test(tone.tone)
    )
      return 'unexpected board tone';
    if (!content.has(tone.version + ':' + tone.id))
      return 'a board tone names content that is not on the board';
    if (tone.part !== undefined) {
      const error = whiteboardMarkTargetError(tone.part);
      if (error) return error;
      if ((tone.part as WhiteboardMarkTarget).id !== tone.id)
        return 'a board tone part belongs to its own content';
    }
    if (
      tone.links !== undefined &&
      (!Array.isArray(tone.links) ||
        !tone.links.every(
          (link: unknown) =>
            record(link) &&
            only(link, ['id', 'version']) &&
            program.boardLinks?.links.some(
              ({ id, version }) => id === link.id && version === link.version,
            ),
        ))
    )
      return 'a board tone follows from stored links only';
  }
  if (layouts === undefined) return null;
  if (!Array.isArray(layouts) || layouts.length > 4) return 'boardLayouts must be a short list';
  const widths = new Set<unknown>([view.width]);
  for (const layout of layouts as unknown[]) {
    if (
      !record(layout) ||
      !only(layout, ['width', 'height', 'tops', 'opens', 'windows', 'tables', 'bottom', 'steps'])
    )
      return 'unexpected board layout field';
    const error = sizeError(layout, equations, kinds);
    if (error) return error;
    if (widths.has(layout.width)) return 'each board width has one layout';
    widths.add(layout.width);
    if (!record(layout.steps) || Object.keys(layout.steps).length !== program.steps.length)
      return 'a board layout places every step';
    for (const step of program.steps) {
      const places = layout.steps[step.id];
      if (!Array.isArray(places) || places.length !== step.ops.length)
        return 'a board layout places every operation of a step';
      for (const [i, place] of places.entries()) {
        if (place === null) continue;
        const op = step.ops[i] as unknown as Record<string, unknown>;
        if (!record(place)) return 'unexpected board place';
        for (const [key, value] of Object.entries(place)) {
          if (!WHITEBOARD_PLACE_FIELDS.has(key) || typeof value !== typeof op[key])
            return 'a board place changes only position and size';
          if (key === 'text' && !sameWhiteboardWords(value as string, op.text as string))
            return 'a board place never changes the words';
          if (typeof value === 'number' && !finite(value)) return 'a board place is finite';
        }
      }
    }
  }
  return null;
}
