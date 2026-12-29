/**
 * A staff member's correction of a measured board. The browser sends only what they changed.
 * Everything that follows from it is worked out here from the saved lesson and the real ink:
 * the origins, colours and marks, the place on every width, the rooms, the views and the end of
 * the board. What cannot be kept safe is refused with its exact place. Nothing is ever dropped,
 * shrunk or covered to make a correction fit.
 */
import {
  isWhiteboardEpisodeContent,
  whiteboardBoardWidths,
  whiteboardLayoutWhole,
  whiteboardProgramAt,
  whiteboardTargetIds,
  type WhiteboardBoardLayout,
  type WhiteboardBoardOpening,
  type WhiteboardBoardTable,
  type WhiteboardBoardWindow,
  type WhiteboardEpisodeContent,
  type WhiteboardOp,
  type WhiteboardOpPlace,
  type WhiteboardProgram,
} from '@openmaic/dsl';
import {
  changedOperation,
  type WhiteboardOperationChange,
} from '@/lib/edit/whiteboard-episode-properties';
import type { AppScene } from '@/lib/types/stage';
import {
  carriedPlace,
  carryBoardReferences,
  changedFields,
  changesWords,
  laterReferenceLost,
  onlyLooks,
} from '@/lib/whiteboard/whiteboard-board-edit';
import { isIncompleteBoardTex, strictTexError } from '../visual-validation/tex-check';
import {
  boardContentAt,
  boardLayoutFrom,
  boardWidthShared,
  leastSize,
  moveBoardTables,
  movePlace,
} from './board-view';
import {
  boardMeasurement,
  boardReplacementMeasurement,
  layoutBox,
  registerBoardMeasurement,
  registerBoardReplacementMeasurement,
} from './checker';
import { checkMeasuredEpisode, ensureBoardMeasurements, measureBoardInk } from './measured-layout';

type NativeScene = Extract<AppScene, { type: 'whiteboard-episode' }>;
type Row = Record<string, unknown>;
type Write = Extract<WhiteboardOp, { op: 'write' }>;
type Equation = Extract<WhiteboardOp, { op: 'equation' }>;
/** An operation that puts an object on the board. */
type Drawn = Exclude<Extract<WhiteboardOp, { id: string }>, { op: 'mark' }>;
interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const REASONS = {
  target: 'This operation cannot be changed this way.',
  equation: 'The equation cannot be drawn.',
  reference:
    'A source, a colour or a mark of this board would name another part than its author meant.',
  later_reference:
    'A later scene names a part of this line that would be lost or no longer be the only one.',
  room: 'The new ink has no room on this width.',
  readable: 'The new size is too small to read.',
  bounds: 'The new ink would leave the board.',
  overlap: 'The new ink would touch other work.',
  later_ink: 'The new ink would reach the work of a later scene.',
  check:
    'The board would no longer pass its own check, for example a teacher’s arrow would have no free way.',
} as const;
type Reason = keyof typeof REASONS;

/** Why a correction is not saved, and the exact place. */
export class BoardEditRefused extends Error {
  constructor(
    readonly reason: Reason,
    readonly place: { scene: AppScene; step?: number; op?: number; width?: number },
  ) {
    super(REASONS[reason]);
  }
  /** The place as staff read it elsewhere: scene, step and operation, counted from 1. */
  get at(): string {
    const { scene, step, op, width } = this.place;
    return [
      'WB_EDIT_' + this.reason.toUpperCase(),
      'P' + scene.order,
      ...(step === undefined ? [] : ['S' + (step + 1)]),
      ...(op === undefined ? [] : ['O' + (op + 1)]),
      ...(width === undefined ? [] : ['W' + width]),
    ].join('_');
  }
}

/** The clear space between two pieces of work, and the least room an equation can move in. */
const CLEARANCE = 16;
const CELL_EDGE = 8;
const LEAST_ROOM = 300;
const HEADROOM = 44;
const marginOf = (width: number) => (width < 1000 ? 28 : 56);

const right = (box: Box) => box.x + box.width;
const bottom = (box: Box) => box.y + box.height;
const across = (a: Box, b: Box) => Math.min(right(a), right(b)) - Math.max(a.x, b.x) > 1;
const touches = (a: Box, b: Box) =>
  across(a, b) && Math.min(bottom(a), bottom(b)) - Math.max(a.y, b.y) > 1;
const holds = (outer: Box, inner: Box) =>
  outer.x <= inner.x + 1 &&
  outer.y <= inner.y + 1 &&
  right(outer) >= right(inner) - 1 &&
  bottom(outer) >= bottom(inner) - 1;

/** One object as it stands between two moments of the lesson. */
interface Ink {
  episode: number;
  step: number;
  op: number;
  id: string;
  version: number;
  /** Written new here, and not a later version or a move of the same object. */
  created: boolean;
  from: number;
  to: number;
  box: Box | undefined;
  /** Where the same ink stands once more, over a later part of a wide table. */
  again: Box[];
  /** What is drawn, with its own place and size. */
  drawn: Drawn;
}

/** Every piece of ink of these episodes on one board, in paint order. */
function inkOf(programs: readonly Pick<WhiteboardProgram, 'steps' | 'boardView'>[]): Ink[] {
  const all: Ink[] = [];
  const live = new Map<string, Ink>();
  let time = 0;
  for (const [episode, { steps, boardView }] of programs.entries()) {
    const versions = new Map<string, number>();
    const tables = new Map(
      (boardView?.tables ?? []).flatMap((table) =>
        [table.id, ...table.lines, ...table.cells.map(({ id }) => id)].map(
          (id) => [id, table] as const,
        ),
      ),
    );
    /** What shows of a table that moves in its own room. */
    const shown = (id: string, box: Box | undefined): Box | undefined => {
      const room = tables.get(id)?.room;
      if (!box || !room) return box;
      const x = Math.max(box.x, room.left);
      const width = Math.min(right(box), room.left + room.width) - x;
      return width >= 0 ? { ...box, x, width } : undefined;
    };
    const add = (
      ink: Omit<Ink, 'episode' | 'from' | 'to' | 'version' | 'again'>,
      content: boolean,
    ) => {
      const version = (versions.get(ink.id) ?? 0) + (content ? 1 : 0);
      if (content) versions.set(ink.id, version);
      const room = boardView?.windows?.find((w) => w.id === ink.id && w.version === version);
      const before = live.get(ink.id);
      if (before) before.to = time;
      const next: Ink = {
        ...ink,
        episode,
        version,
        from: time,
        to: Infinity,
        box:
          ink.box && room
            ? { ...ink.box, x: room.left, width: room.width }
            : shown(ink.id, ink.box),
        again: (tables.get(ink.id)?.repeats ?? []).flatMap(({ id, dx, dy }) =>
          ink.box && id === ink.id ? [{ ...ink.box, x: ink.box.x + dx, y: ink.box.y + dy }] : [],
        ),
      };
      all.push(next);
      live.set(ink.id, next);
    };
    for (const [step, { ops }] of steps.entries())
      for (const [i, op] of ops.entries()) {
        time++;
        if (op.op === 'erase') {
          const gone = 'all' in op ? [...live.keys()] : 'ids' in op ? op.ids : [];
          for (const id of gone) {
            const ink = live.get(id);
            if (ink) ink.to = time;
            live.delete(id);
          }
        } else if (op.op === 'transform') {
          const target = live.get(op.target);
          if (!target) continue;
          const at = { step, op: i, id: op.target, created: false };
          if (op.kind === 'geometric') {
            const [dx, dy] = [op.dx ?? 0, op.dy ?? 0];
            const drawn: Drawn = movePlace({ ...target.drawn }, 1, dx, dy);
            const box = target.box && { ...target.box, x: target.box.x + dx, y: target.box.y + dy };
            keepMeasure(drawn, target.drawn);
            add({ ...at, box, drawn }, false);
          } else {
            const drawn = replacementOf(op, target.drawn);
            add({ ...at, box: layoutBox(drawn), drawn }, true);
          }
        } else if ('id' in op && op.op !== 'mark') {
          add({ step, op: i, id: op.id, created: true, box: layoutBox(op), drawn: op }, true);
        }
      }
  }
  return all;
}

/** The line that a new version draws, where the line it replaces stands. */
function replacementOf(
  op: Extract<WhiteboardOp, { op: 'transform' }>,
  target: WhiteboardOp,
): Write | Equation {
  const { x, y, size, anchor } = target as Write;
  const place = { id: op.target, x, y, size, anchor };
  const drawn =
    op.latex !== undefined
      ? ({ ...place, op: 'equation', latex: op.latex } as Equation)
      : ({ ...place, op: 'write', text: op.text! } as Write);
  const measured = boardReplacementMeasurement(op, drawn);
  if (measured) registerBoardMeasurement(drawn, measured);
  return drawn;
}

function keepMeasure(next: WhiteboardOp, from: WhiteboardOp): void {
  if (next.op !== 'write' && next.op !== 'equation' && next.op !== 'table') return;
  const measured = boardMeasurement(from as Write);
  if (measured) registerBoardMeasurement(next, measured);
}

/** One operation that a staff member changed. */
interface Edit {
  step: number;
  op: number;
  old: WhiteboardOp;
  now: WhiteboardOp;
}

/** The board on one width while a correction is worked out. */
interface Board {
  width: number;
  main: boolean;
  height: number;
  tops: number[];
  opens?: WhiteboardBoardOpening[];
  windows: WhiteboardBoardWindow[];
  tables: WhiteboardBoardTable[];
  /** As saved, and as it becomes. Both hold the same operations. */
  before: WhiteboardProgram;
  after: WhiteboardProgram;
  prior: WhiteboardProgram[];
  later: WhiteboardProgram[];
  laterBefore: WhiteboardProgram[];
}

const words = (text: string) => text.replace(/\s+/gu, ' ').trim();

export interface BoardEditResult {
  content: WhiteboardEpisodeContent;
  /** The operations a staff member changed, as saved and as they are now. */
  changes: { before: WhiteboardOp; after: WhiteboardOp }[];
  /** Other work that moved down as a whole to make room. */
  moved: ReadonlySet<string>;
}

/** The corrected board, or a refusal with its place. Nothing is written. */
export async function deriveBoardEdit(
  scenes: readonly AppScene[],
  sceneId: string,
  changes: readonly WhiteboardOperationChange[],
): Promise<BoardEditResult> {
  const boards = [...scenes]
    .sort((a, b) => a.order - b.order)
    .filter((entry): entry is NativeScene => entry.type === 'whiteboard-episode');
  const place = boards.findIndex(({ id }) => id === sceneId);
  const scene = boards[place]!;
  const refuse = (
    reason: Reason,
    at: { step?: number; op?: number; width?: number } = {},
  ): never => {
    throw new BoardEditRefused(reason, { scene, ...at });
  };
  const stored = scene.content.program;
  const later = boards.slice(place + 1);

  // ---- The staff member's own changes, and the parts that marks and origins name.
  let program: WhiteboardProgram = structuredClone(stored);
  const edits: Edit[] = [];
  for (const { stepId, opIndex, fields } of changes) {
    const step = program.steps.findIndex(({ id }) => id === stepId);
    const at = { step: Math.max(0, step), op: opIndex };
    const old = program.steps[step]?.ops[opIndex];
    const now = changedOperation(old, fields);
    if (!old || !now) return refuse('target', at);
    if (!changedFields(old, now).length) continue;
    const latex = 'latex' in now ? now.latex : undefined;
    if (
      latex !== undefined &&
      changesWords(old, now) &&
      (isIncompleteBoardTex(latex) || strictTexError(latex))
    )
      refuse('equation', at);
    const next = {
      ...program,
      steps: program.steps.map((item, i) =>
        i === step ? { ...item, ops: item.ops.map((op, k) => (k === opIndex ? now : op)) } : item,
      ),
    };
    const carried = changesWords(old, now)
      ? carryBoardReferences(next, stepId, opIndex, old, now)
      : next;
    if (!carried) return refuse('reference', at);
    program = carried;
    const known = edits.find((edit) => edit.step === step && edit.op === opIndex);
    if (known) known.now = now;
    else edits.push({ step, op: opIndex, old, now });
  }
  const lost = laterReferenceLost(
    stored,
    program,
    later.map(({ content }) => content.program),
  );
  if (lost) {
    const other = later[lost.episode]!;
    throw new BoardEditRefused('later_reference', {
      scene: other,
      step: other.content.program.steps.findIndex(({ id }) => id === lost.stepId),
      op: lost.opIndex,
    });
  }

  // ---- The same board on every width that has it.
  const view = stored.boardView;
  const own = edits.filter(({ old, now }) => changedFields(old, now).length);
  const open = (layout?: WhiteboardBoardLayout): Board => {
    const width = layout?.width ?? view?.width ?? 1600;
    const at = <P extends WhiteboardProgram>(p: P, places = layout) =>
      structuredClone(whiteboardProgramAt({ ...p, boardLayouts: places ? [places] : [] }, width));
    const steps = layout && structuredClone(layout.steps);
    for (const { step, op, old, now } of steps ? own : []) {
      const places = steps![stored.steps[step]!.id]!;
      const was = places[op];
      if (!was) continue;
      const next: WhiteboardOpPlace = carriedPlace(was, old, now, width / (view?.width ?? 1600));
      if (typeof next.size === 'number' && typeof was.size === 'number' && next.size < was.size)
        next.size = Math.max(next.size, Math.min(was.size, leastSize(width)));
      if (typeof next.text === 'string' && changesWords(old, now)) next.text = words(next.text);
      places[op] = next;
    }
    const [before, after] = [at(stored), at(program, layout && { ...layout, steps: steps! })];
    if (layout && !whiteboardLayoutWhole(layout, stored.steps))
      for (const board of [before, after])
        board.steps = board.steps.map((step) => ({
          ...step,
          ops: step.ops.map((op, i) =>
            layout.steps[step.id]![i] || !needsPlace(op) ? op : NOT_HERE,
          ),
        }));
    const shared = (list: readonly NativeScene[]) =>
      list
        .filter(({ content }) => !layout || whiteboardBoardWidths(content.program).includes(width))
        .map(({ content }) => boardContentAt(content, width).program);
    const others = shared(later);
    const size = layout ?? view;
    return {
      width,
      main: !layout,
      height: size?.height ?? 900,
      tops: [...(size?.tops ?? [0])],
      ...(size?.opens && { opens: [...size.opens] }),
      windows: structuredClone(size?.windows ?? []),
      tables: structuredClone(size?.tables ?? []),
      before,
      after,
      prior: shared(boards.slice(0, place)),
      later: structuredClone(others),
      laterBefore: others,
    };
  };
  const all = [open(), ...(stored.boardLayouts ?? []).map(open)];
  await measure(all);
  await setLines(all, own, refuse);
  const moved = new Set<string>();
  for (const board of all) {
    // The scenes that share this width stand in their own order after this one.
    const shared = later.filter(
      ({ content }) => board.main || whiteboardBoardWidths(content.program).includes(board.width),
    );
    const reached: Reached = ({ episode, step, op }) => {
      throw new BoardEditRefused('later_ink', {
        scene: shared[episode - board.prior.length - 1]!,
        step,
        op,
        width: board.width,
      });
    };
    for (const edit of own) settle(board, edit, moved, refuse, reached);
    verify(board, own, refuse, reached);
    coverViews(board);
  }

  // ---- The board to save, checked as a whole on every width and with the scenes after it.
  const [main, ...others] = all;
  const end = (board: Board, saved: number | undefined) =>
    saved === undefined ? {} : { bottom: endOf(board, saved) };
  const roomsOf = ({ windows, tables }: Board) => ({
    ...(windows.length && { windows }),
    ...(tables.length && { tables }),
  });
  const next: WhiteboardProgram = {
    ...program,
    steps: main!.after.steps,
    ...(view && {
      boardView: {
        ...without(without({ ...program.boardView! }, 'windows'), 'tables'),
        tops: main!.tops,
        ...(main!.opens && { opens: main!.opens }),
        ...roomsOf(main!),
        ...end(main!, view.bottom),
      },
    }),
  };
  delete next.boardLayouts;
  const layouts = others.map((board, i) => {
    const saved = stored.boardLayouts![i]!;
    return boardLayoutFrom(next, board.after, {
      ...without(without(without({ ...saved }, 'steps'), 'windows'), 'tables'),
      tops: board.tops,
      ...(board.opens && { opens: board.opens }),
      ...roomsOf(board),
      ...end(board, saved.bottom),
    } as Omit<WhiteboardBoardLayout, 'steps'>);
  });
  if (layouts.some((layout) => !layout)) refuse('check');
  if (stored.boardLayouts) next.boardLayouts = layouts as WhiteboardBoardLayout[];
  const content: WhiteboardEpisodeContent = JSON.parse(
    JSON.stringify({ ...scene.content, program: next }),
  );
  if (
    !isWhiteboardEpisodeContent(content) ||
    whiteboardBoardWidths(content.program).join() !== whiteboardBoardWidths(stored).join()
  )
    refuse('check', own[0]);
  const earlier = boards.slice(0, place).map((entry) => entry.content);
  await check(content, scene.content, earlier, earlier, scene);
  for (const [i, entry] of later.entries()) {
    const between = later.slice(0, i).map((item) => item.content);
    await check(
      entry.content,
      entry.content,
      [...earlier, content, ...between],
      [...earlier, scene.content, ...between],
      entry,
    );
  }
  return {
    content,
    changes: own.map(({ step, op }) => ({
      before: stored.steps[step]!.ops[op]!,
      after: content.program.steps[step]!.ops[op]!,
    })),
    moved,
  };
}

const without = <T extends object>(value: T, key: string): T => {
  const { [key as keyof T]: _gone, ...rest } = value;
  return rest as T;
};
const needsPlace = (op: WhiteboardOp) =>
  !whiteboardLayoutWhole({ steps: {} }, [{ id: '', title: '', say: '', sentences: [], ops: [op] }]);
/** It stands for work that a width never had a place for. */
const NOT_HERE = { op: 'erase', ids: [] } as unknown as WhiteboardOp;

/** Refuse a failure that the saved board does not have already. */
async function check(
  after: WhiteboardEpisodeContent,
  before: WhiteboardEpisodeContent,
  prior: readonly WhiteboardEpisodeContent[],
  priorBefore: readonly WhiteboardEpisodeContent[],
  scene: AppScene,
): Promise<void> {
  const failures = async (
    content: WhiteboardEpisodeContent,
    earlier: readonly WhiteboardEpisodeContent[],
  ) =>
    (await checkMeasuredEpisode(content, earlier)).findings.filter(
      ({ severity }) => severity === 'error',
    );
  if (!(await failures(after, prior)).length) return;
  // The report says each place once and names no width. A failure that the wide board has had
  // since before must not hide a new one on the phone, so each width is asked alone.
  for (const width of whiteboardBoardWidths(after.program)) {
    if (width !== after.program.boardView?.width && !boardWidthShared(prior, width)) continue;
    const alone = (content: WhiteboardEpisodeContent) => {
      const at = boardContentAt(content, width);
      return { ...at, program: without(at.program, 'boardLayouts') };
    };
    const now = await failures(alone(after), prior.map(alone));
    if (!now.length) continue;
    const key = ({ code, path, objectIds }: (typeof now)[number]) =>
      [code, path, ...(objectIds ?? [])].join(' ');
    const known = new Set((await failures(alone(before), priorBefore.map(alone))).map(key));
    const found = now.find((finding) => !known.has(key(finding)));
    if (!found) continue;
    const at = /^\/program\/steps\/(\d+)\/ops\/(\d+)/.exec(found.path);
    throw new BoardEditRefused('check', {
      scene,
      ...(at && { step: Number(at[1]), op: Number(at[2]) }),
      width,
    });
  }
}

/** Measure the saved and the corrected board on all widths in one browser. */
async function measure(boards: readonly Board[]): Promise<void> {
  const contents = boards.flatMap(({ prior, before, after, later, laterBefore }) => [
    ...prior,
    before,
    ...laterBefore,
    ...prior,
    after,
    ...later,
  ]);
  await ensureBoardMeasurements(
    contents.map((program) => ({ type: 'whiteboard-episode', formatVersion: 1, program })),
  );
}

const inkBefore = (board: Board) => inkOf([...board.prior, board.before, ...board.laterBefore]);
const inkAfter = (board: Board) =>
  inkOf([...board.prior, { ...board.after, boardView: viewWith(board) }, ...board.later]);
const viewWith = ({ after, windows, tables }: Board) =>
  after.boardView && { ...after.boardView, windows, tables };

/** The pieces of an edited object, from the edited operation until it is written anew. */
function piecesOf(ink: readonly Ink[], episode: number, { step, op }: Edit): number[] {
  const first = ink.findIndex(
    (item) => item.episode === episode && item.step === step && item.op === op,
  );
  if (first < 0) return [];
  const pieces: number[] = [];
  for (let i = first; i < ink.length; i++) {
    if (ink[i]!.id !== ink[first]!.id) continue;
    if (i > first && ink[i]!.created) break;
    pieces.push(i);
  }
  return pieces;
}

/** The column and row that hold a cell of a wide table. */
function cellOf({ tables }: Board, id: string): Box | undefined {
  for (const { cells, columns, rowHeight } of tables) {
    const cell = cells.find((item) => item.id === id);
    const column = cell && columns[cell.column];
    if (column)
      return {
        x: column.left,
        y: column.top + cell.row * rowHeight,
        width: column.width,
        height: rowHeight,
      };
  }
  return undefined;
}

/** The free space from side to side where a line stands, between its neighbours. */
function roomOf(board: Board, ink: readonly Ink[], own: readonly number[], at: Box, old: Box) {
  const cell = cellOf(board, ink[own[0]!]!.id);
  if (cell)
    return {
      left: Math.min(cell.x + CELL_EDGE, old.x),
      right: Math.max(right(cell) - CELL_EDGE, right(old)),
    };
  const margin = marginOf(board.width);
  const room = { left: margin, right: board.width - margin };
  const mine = new Set(own);
  const together = (item: Ink) => own.some((i) => item.from < ink[i]!.to && ink[i]!.from < item.to);
  for (const [i, item] of ink.entries()) {
    const { box, drawn } = item;
    if (mine.has(i) || !box || !together(item)) continue;
    if (drawn.op === 'rect' && holds(box, old)) {
      room.left = Math.max(room.left, box.x + CLEARANCE);
      room.right = Math.min(room.right, right(box) - CLEARANCE);
    } else if (Math.min(bottom(box), bottom(at)) - Math.max(box.y, at.y) > 1) {
      if (right(box) <= old.x + 1) room.left = Math.max(room.left, right(box) + CLEARANCE);
      else if (box.x >= right(old) - 1) room.right = Math.min(room.right, box.x - CLEARANCE);
    }
  }
  // It may stay as close to a neighbour as it was.
  return { left: Math.min(room.left, old.x), right: Math.max(room.right, right(old)) };
}

/** How wide a text can become around its own point before it leaves its room. */
function widthAround(x: number, box: Box, room: { left: number; right: number }): number {
  if (x - box.x < 1) return room.right - x;
  if (right(box) - x < 1) return x - room.left;
  return 2 * Math.min(x - room.left, room.right - x);
}

type Refuse = (reason: Reason, at?: { step?: number; op?: number; width?: number }) => never;

/** Break corrected words where they have to, by their real width. */
async function setLines(boards: readonly Board[], edits: readonly Edit[], refuse: Refuse) {
  const asked: {
    op: Write;
    maxWidth: number;
    /** The whole free space beside the line, when the line itself may move inside it. */
    room?: { left: number; right: number };
    source: WhiteboardOp;
    at: object;
  }[] = [];
  for (const board of boards) {
    const [old, now] = [inkBefore(board), inkAfter(board)];
    const episode = board.prior.length;
    for (const edit of edits) {
      const row = board.after.steps[edit.step]!.ops[edit.op];
      const fields = changedFields(edit.old, edit.now);
      if (!row || !(fields.includes('text') || fields.includes('size'))) continue;
      const own = piecesOf(now, episode, edit);
      for (const i of own) {
        const { drawn, step, op } = now[i]!;
        // The whole words, also where a table that moves in its room does not show them.
        const [box, was] = [layoutBox(drawn), old[i] && layoutBox(old[i]!.drawn)];
        if (drawn.op !== 'write' || !box || !was) continue;
        // Later versions of the line keep their own words. Only a new size reaches them.
        if (i !== own[0] && !fields.includes('size')) break;
        const room = roomOf(
          board,
          now,
          own,
          { ...box, height: Math.max(box.height, was.height) },
          was,
        );
        const lines = String((old[i]!.drawn as Write).text).split('\n').length;
        const fits = box.x >= room.left - 1 && right(box) <= room.right + 1;
        const limit = widthAround(drawn.x, box, room);
        // A paragraph keeps the measure it had. One line may use the free space beside it.
        const maxWidth = lines > 1 ? Math.min(limit, Math.max(was.width + 1, 1)) : limit;
        if (fits && (board.main || lines === 1 || box.width <= maxWidth)) continue;
        const source = board.after.steps[step]!.ops[op]!;
        asked.push({
          op: { ...drawn, text: words(drawn.text) },
          maxWidth,
          // Where a staff member put a line themselves, it stays.
          ...(source.op === 'write' &&
            !(board.main && fields.some((key) => MOVES.has(key))) && { room }),
          source,
          at: { step, op, width: board.width },
        });
      }
    }
  }
  if (!asked.length) return;
  const itemRows = boards.some(
    ({ after }) => after.boardRevision === 2 && /^ar(?:-|$)/i.test(after.lang),
  );
  await wrap(asked, itemRows);
  const wide = ({ op, maxWidth }: (typeof asked)[number]) =>
    (boardMeasurement(op)?.width ?? Infinity) > maxWidth + 1;
  // A word too long for the space around its own point may still fit in the whole room.
  const tight = asked.filter((item) => item.room && wide(item));
  for (const item of tight) {
    item.maxWidth = item.room!.right - item.room!.left;
    item.op.text = words(item.op.text);
  }
  if (tight.length) await wrap(tight, itemRows);
  for (const item of asked) {
    const { op, source, room, at } = item;
    if (wide(item)) refuse('room', at);
    (source as Write).text = op.text;
    if (source.op === 'transform') registerBoardReplacementMeasurement(source, op);
    if (source.op !== 'write') continue;
    keepMeasure(source, op);
    const box = layoutBox(source);
    if (!tight.includes(item) || !box) continue;
    if (box.x < room!.left) source.x += Math.ceil(room!.left - box.x);
    else if (right(box) > room!.right) source.x -= Math.ceil(right(box) - room!.right);
  }
}

/** Arabic and inline mathematics are broken by the measuring page. Other words are broken here. */
async function wrap(
  asked: readonly { op: Write; maxWidth: number }[],
  itemRows: boolean,
): Promise<void> {
  const page = asked.filter(({ op }) => /[ء-ي]/u.test(op.text) || op.text.includes('\\('));
  const plain = asked.filter((item) => !page.includes(item));
  if (page.length)
    await measureBoardInk(
      page.map(({ op, maxWidth }) => ({ op, maxWidth, guidedBoard: true })),
      true,
      itemRows,
    );
  if (!plain.length) return;
  const probe = (op: Write, text: string): Write => ({ ...op, text });
  const parts = plain.map(({ op }) => ({
    list: op.text.split(' ').map((word) => probe(op, word)),
    pair: probe(op, 'n n'),
    one: probe(op, 'n'),
  }));
  await measureBoardInk(
    parts.flatMap(({ list, pair, one }) =>
      [...list, pair, one].map((op) => ({ op, guidedBoard: true })),
    ),
    true,
  );
  const wide = (op: Write) => boardMeasurement(op)?.width ?? Infinity;
  let open = plain.map((item, i) => ({ ...item, ...parts[i]!, limit: item.maxWidth }));
  for (let round = 0; open.length && round < 4; round++) {
    for (const { op, list, pair, one, limit } of open) {
      const space = wide(pair) - 2 * wide(one);
      const lines: { text: string; width: number }[] = [];
      for (const word of list) {
        const last = lines.at(-1);
        if (last && last.width + space + wide(word) <= limit) {
          last.text += ' ' + word.text;
          last.width += space + wide(word);
        } else lines.push({ text: word.text, width: wide(word) });
      }
      op.text = lines.map(({ text }) => text).join('\n');
    }
    await measureBoardInk(
      open.map(({ op }) => ({ op, guidedBoard: true })),
      true,
    );
    // Letters can stand closer or wider together than word by word.
    open = open
      .filter(({ op, maxWidth }) => wide(op) > maxWidth + 1)
      .map((item) => ({ ...item, limit: item.limit * 0.95 }));
  }
}

/** Give one corrected operation its place on one width, and the work below it its own. */
function settle(
  board: Board,
  edit: Edit,
  moved: Set<string>,
  refuse: Refuse,
  reached: Reached,
): void {
  const episode = board.prior.length;
  const at = { step: edit.step, op: edit.op, width: board.width };
  const row = board.after.steps[edit.step]!.ops[edit.op] as unknown as Row | undefined;
  if (!row || onlyLooks(edit.old, edit.now)) return;
  const fields = changedFields(edit.old, edit.now);
  const old = inkBefore(board);
  let now = inkAfter(board);
  const own = piecesOf(now, episode, edit);
  if (!own.length) return;
  const { id: name } = now[own[0]!]!;
  // The frame and the lines of a wide table belong to its columns. They never move alone.
  if (board.tables.some(({ id, lines }) => id === name || lines.includes(name)))
    refuse('target', at);
  const cell = cellOf(board, name);
  const whole = (ink?: Ink) => ink && (cell ? layoutBox(ink.drawn) : ink.box);
  /** A cell of a wide table keeps to its own column and row. */
  const leaves = () =>
    !!cell &&
    own.some((i) => {
      const [is, was] = [whole(now[i]), whole(old[i])];
      return !!is && !holds(cell, is) && !(was && !holds(cell, was));
    });

  const size = (now[own[0]!]!.drawn as Partial<Write>).size ?? 40;
  const oldSize = (old[own[0]!]!.drawn as Partial<Write>).size ?? 40;
  if (fields.includes('size') && size < Math.min(oldSize, leastSize(board.width)))
    refuse('readable', at);

  // A move on the wide board is a wish for that board. Where another width has no room for it
  // among the work of this scene, the line keeps the place it has there.
  const next = reachedInk(board, old, now, own);
  if (next) reached(next);
  if (
    !board.main &&
    fields.some((key) => MOVES.has(key)) &&
    (leaves() || problemOf(board, old, now, own))
  ) {
    const saved = board.before.steps[edit.step]!.ops[edit.op] as unknown as Row;
    for (const key of fields) if (MOVES.has(key) && key !== 'anchor') row[key] = saved[key];
    now = inkAfter(board);
    const [is, was] = [now[own[0]!]!.box, old[own[0]!]!.box];
    if (fields.includes('anchor') && is && was && typeof row.x === 'number') {
      row.x += Math.round(was.x + was.width / 2 - (is.x + is.width / 2));
      now = inkAfter(board);
    }
  }

  // An equation that outgrew its room keeps its size and its row, and moves inside them.
  for (const i of own) {
    const { box, drawn, id, version } = now[i]!;
    const was = old[i]?.box;
    if (!box || !was || board.windows.some((w) => w.id === id && w.version === version)) continue;
    if (box.width <= was.width + 1) continue;
    if (drawn.op !== 'equation' && drawn.op !== 'table') continue;
    const room = roomOf(board, now, own, box, { ...was, x: box.x });
    if (box.x >= room.left - 1 && right(box) <= room.right + 1) continue;
    const [left, width] = [Math.round(room.left), Math.floor(room.right - room.left)];
    if (drawn.op === 'table' || width < Math.min(LEAST_ROOM, box.height * 4)) refuse('room', at);
    for (const k of own)
      if (k >= i && now[k]!.version > 0 && now[k]!.drawn.op === 'equation') {
        const { version: next } = now[k]!;
        if (!board.windows.some((w) => w.id === id && w.version === next))
          board.windows.push({ id, version: next, left, width });
      }
    now = inkAfter(board);
  }

  // More height: what stands below moves down by exactly that, when it is needed.
  const grown = own.flatMap((i) => {
    const [is, was] = [whole(now[i]), whole(old[i])];
    return is && was ? [{ is, cut: is.y + was.height }] : [];
  });
  if (!grown.length) return;
  const cut = Math.max(...grown.map((item) => item.cut));
  const end = Math.max(...grown.map(({ is }) => bottom(is)));
  const added = Math.ceil(end - cut - 0.01);
  if (added <= 0) {
    if (leaves()) refuse('room', at);
    return;
  }
  const mine = new Set(own);
  const with_ = (item: Ink) => own.some((i) => item.from < now[i]!.to && now[i]!.from < item.to);
  const frames = now.filter(
    ({ drawn, box }, i) =>
      !mine.has(i) &&
      drawn.op === 'rect' &&
      box &&
      grown.some(({ is, cut: to }) => holds(box, { ...is, height: to - is.y })),
  );
  if (cell || (frames.length && gridOf(now, frames))) {
    // The words of a cell stand in the middle of their row, whose height was fixed with the table.
    const row_ = row as { y?: number };
    if (typeof row_.y !== 'number') return refuse('room', at);
    row_.y -= added / 2;
    now = inkAfter(board);
    if (leaves() || problemOf(board, old, now, own)) refuse('room', at);
    return;
  }
  const near = (gap: number) => Math.max(0, Math.min(CLEARANCE, gap));
  // More lines of words read as one block, so nothing may come to stand beside them either.
  const lines = (item?: Ink) =>
    String((item?.drawn as Partial<Write>).text ?? '').split('\n').length;
  const longer = own.some((i) => lines(now[i]) > lines(old[i]));
  const crowded = now.some((item, i) => {
    const { box } = item;
    if (mine.has(i) || !box || !with_(item) || frames.includes(item)) return false;
    return (
      box.y >= cut - 1 &&
      (longer || grown.some(({ is }) => across(is, box))) &&
      box.y < end + near(box.y - cut)
    );
  });
  const tight = frames.some(({ box }) => bottom(box!) < end + near(bottom(box!) - cut));
  if (!crowded && !tight) return;

  for (const item of now) {
    const { box, created, id, step, op } = item;
    if (item.episode !== episode || !created || !box) continue;
    const drawn = board.after.steps[step]!.ops[op] as unknown as Row;
    if (frames.includes(item)) drawn.h = (drawn.h as number) + added;
    else if (box.y >= cut - 1 && !own.some((i) => now[i]!.id === id && now[i]!.from >= item.from)) {
      Object.assign(drawn, movePlace(drawn, 1, 0, added));
      moved.add(id);
    }
  }
  board.tables = board.tables.map((table) =>
    table.columns.every(({ top }) => top >= cut - 1) ? moveBoardTables([table], added)[0]! : table,
  );
  for (const [i, top] of board.tops.entries()) if (top >= cut - 2) board.tops[i] = top + added;
}
/** Whether lines are ruled from one side of a frame to the other, as in a table. */
const gridOf = (ink: readonly Ink[], frames: readonly Ink[]) =>
  ink.some(
    ({ drawn, box }) =>
      drawn.op === 'line' &&
      box &&
      frames.some(
        ({ box: frame }) =>
          frame &&
          holds(frame, box) &&
          (Math.abs(box.width - frame.width) < 2 || Math.abs(box.height - frame.height) < 2),
      ),
  );
/** They say where a line stands, never what it is. */
const MOVES = new Set(['x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'dx', 'dy', 'anchor']);

/** The first piece that touches, leaves or crosses something it did not before. */
function problemOf(
  board: Board,
  old: readonly Ink[],
  now: readonly Ink[],
  only?: readonly number[],
): { reason: Reason; ink: Ink; other?: Ink } | undefined {
  const same = (a?: Box, b?: Box) =>
    a &&
    b &&
    Math.abs(a.x - b.x) + Math.abs(a.y - b.y) < 0.01 &&
    Math.abs(a.width - b.width) + Math.abs(a.height - b.height) < 0.01;
  const touched = now.map((item, i) => !same(item.box, old[i]?.box));
  for (const [i, item] of now.entries()) {
    const [box, was] = [item.box, old[i]?.box];
    if (!touched[i] || !box || (only && !only.includes(i))) continue;
    const out = (b: Box) => b.x < -0.5 || b.y < -0.5 || right(b) > board.width + 0.5;
    if (out(box) && !(was && out(was))) return { reason: 'bounds', ink: item };
    for (const [k, other] of now.entries()) {
      const [next, before] = [other.box, old[k]?.box];
      if (k === i || !next || other.id === item.id) continue;
      if (!(item.from < other.to && other.from < item.to)) continue;
      const framed = other.drawn.op === 'rect' && was && before && holds(before, was);
      const meets = [next, ...other.again].some((o) =>
        [box, ...item.again].some((b) => touches(b, o)),
      );
      const met =
        was &&
        before &&
        [before, ...old[k]!.again].some((o) => [was, ...old[i]!.again].some((b) => touches(b, o)));
      if (framed ? !holds(next, box) : meets && !met)
        return { reason: 'overlap', ink: item, other };
    }
  }
  return undefined;
}

type Reached = (ink: Ink) => never;

/**
 * The first ink of a later scene that this scene reaches down to now, and did not before. Beside
 * it is too far already: the views of that scene would show work that is not its own.
 */
function reachedInk(
  board: Board,
  old: readonly Ink[],
  now: readonly Ink[],
  only?: readonly number[],
): Ink | undefined {
  const own = board.prior.length;
  for (const [i, { episode, box, id, from, to }] of now.entries()) {
    const was = old[i]?.box;
    if (episode !== own || !box || (only && !only.includes(i))) continue;
    const next = now.find(
      (other) =>
        other.episode > own &&
        other.id !== id &&
        other.box &&
        from < other.to &&
        other.from < to &&
        bottom(box) > other.box.y + 1 &&
        !(was && bottom(was) > other.box.y + 1),
    );
    if (next) return next;
  }
  return undefined;
}

function verify(board: Board, edits: readonly Edit[], refuse: Refuse, reached: Reached): void {
  const [old, now] = [inkBefore(board), inkAfter(board)];
  const own = board.prior.length;
  const found = problemOf(board, old, now);
  const next =
    reachedInk(board, old, now) ??
    [found?.ink, found?.other].find((item) => item && item.episode > own);
  if (next) reached(next);
  if (!found) return;
  const { ink } = found;
  const at = ink.episode === own ? ink : edits[0]!;
  refuse(found.reason, { step: at.step, op: at.op, width: board.width });
}

/**
 * Every line of this scene needs a view that shows it whole. A line that lost its view gets one,
 * by the rule of the planner: what it comes from stays in sight as far as one view can hold it,
 * and so does the line above it, in half of the view.
 */
function coverViews(board: Board): void {
  const own = board.prior.length;
  const before = inkBefore(board);
  const ink = inkAfter(board).flatMap(({ episode, box, id, version, from, step, op }, i) =>
    episode === own && box ? [{ box, id, version, from, step, op, was: before[i]?.box }] : [],
  );
  const whole = (box: Box, top: number) =>
    box.y >= top + 8 && bottom(box) <= top + board.height - 12;
  const cuts = (top: number) => ink.some(({ box }) => box.y < top - 1 && bottom(box) > top + 1);
  const page = board.height - HEADROOM - 28;
  for (const { box, id, version, from, step, op, was } of ink) {
    if (box.height > board.height - 20 || board.tops.some((top) => whole(box, top))) continue;
    if (was && was.y === box.y && was.height === box.height) continue;
    const cited = new Set(
      (board.after.boardLinks?.links ?? [])
        .filter((link) => link.id === id && link.version <= version)
        .flatMap(({ sources }) => sources.flatMap(({ target }) => whiteboardTargetIds(target))),
    );
    const earlier = ink.filter((item) => item.id !== id && item.from < from);
    const above = earlier.filter((item) => bottom(item.box) <= box.y);
    const nearest = Math.max(...above.map((item) => bottom(item.box)));
    const starts = [
      ...earlier.filter((item) => cited.has(item.id)).map((item) => [item.box.y, page] as const),
      ...above
        .filter((item) => bottom(item.box) === nearest)
        .map((item) => [item.box.y, page / 2] as const),
    ].flatMap(([y, room]) => (bottom(box) - y <= room ? [y] : []));
    const wish = Math.min(box.y, ...starts) - HEADROOM;
    const top =
      [wish, wish + HEADROOM - 8, ...ink.flatMap((o) => [bottom(o.box) + 6, o.box.y - 8])]
        .map((y) => Math.max(0, Math.round(y)))
        .filter((y) => whole(box, y) && !cuts(y))
        .sort((a, b) => Math.abs(a - wish) - Math.abs(b - wish))[0] ??
      Math.max(0, Math.round(box.y - 8));
    if (board.tops.includes(top)) continue;
    const at = board.tops.filter((y) => y < top).length;
    board.tops.splice(at, 0, top);
    const opener = board.after.steps[step]!;
    const sentence = opener.ops[op]!.cue?.sentenceId;
    board.opens?.splice(at, 0, { step: opener.id, ...(sentence && { sentence }) });
  }
}

/** Where the board ends now: as far as its last ink moved, and never above that ink. */
function endOf(board: Board, saved: number): number {
  const own = board.prior.length;
  const last = (ink: readonly Ink[]) =>
    Math.max(
      0,
      ...ink.flatMap(({ episode, box }) => (episode === own && box ? [bottom(box)] : [])),
    );
  const now = last(inkAfter(board));
  return Math.ceil(Math.max(now, saved + now - last(inkBefore(board))) - 0.01);
}
