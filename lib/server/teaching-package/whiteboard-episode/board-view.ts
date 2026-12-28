import { SVGPathData } from 'svg-pathdata';
import {
  cutWhiteboardLayout,
  sameWhiteboardWords,
  walkWhiteboardContent,
  whiteboardBoardWidths,
  whiteboardBranchTone,
  whiteboardLayoutWhole,
  whiteboardProgramAt,
  whiteboardTargetIds,
  WHITEBOARD_PLACE_FIELDS,
  type WhiteboardBoardLayout,
  type WhiteboardBoardLink,
  type WhiteboardBoardTable,
  type WhiteboardBoardToneItem,
  type WhiteboardBoardView,
  type WhiteboardEpisodeContent,
  type WhiteboardOpPlace,
  type WhiteboardProgram,
} from '@openmaic/dsl';
import type { BoardPattern } from './adaptive-board-layout';
import { visibleBoardLinks } from './visible-links';
import { selectorRanges } from './selector-ranges';

/**
 * The board widths every measured program is placed for. The first is the main placement
 * that older readers know. A host picks one by the room it really has, so the same words
 * stand in columns on a wide board and one below the other on a narrow one.
 */
export const BOARD_SIZES = [
  { width: 1600, height: 900 },
  { width: 1100, height: 1180 },
  { width: 760, height: 920 },
] as const;

/**
 * The smallest writing on a board of this width. It is 13 pixels in the smallest window that the
 * players show this board in. They have the same rule: `whiteboard-board-size.ts` on the Web and
 * `runner_whiteboard_board_size.dart` on the phone.
 */
export const leastSize = (width: number) => (width < 1000 ? 31 : 28);

/** Why a group of work stands as it does. Sizes and structure only, never lesson words. */
export interface BoardPlanReport {
  width: number;
  clusters: {
    pattern: BoardPattern | 'placed';
    groups: number;
    columns: number;
    views: number;
  }[];
  /** Set when this width has no place for some of the work, with the exact reason. */
  fallback?: string;
}

type Row = Record<string, unknown>;

/** The parts of one object's words and the content version that wrote each. */
interface Written {
  latex?: string;
  color?: unknown;
  parts: { version: number; start: number; end: number }[];
}

/** One branch of the work on one shared expression, by the order in which it started. */
interface Branch {
  shared: string;
  index: number;
}

const PLAIN = new Set<unknown>([undefined, null, 'ink']);

/**
 * Stable emphasis from checked relationships alone. Work that starts from one shared
 * expression is a branch of it. Once a line brings two branches together, each piece of that
 * line, what the piece came from and the term its branch works out share one tone. There is
 * no limit to the number of branches.
 *
 * The walk goes once through the program in the order it is painted, and each tone names the
 * links it follows from. So a tone, and the lack of one, says nothing of the work after it.
 */
export function boardTones(
  program: Pick<WhiteboardProgram, 'steps' | 'boardLinks'>,
  results: ReadonlySet<string>,
): WhiteboardBoardToneItem[] {
  const links = new Map(
    (program.boardLinks?.links ?? []).map((link) => [link.version + ':' + link.id, link] as const),
  );
  const items: WhiteboardBoardToneItem[] = [];
  const seen = new Set<string>();
  const written = new Map<string, Written>();
  /** The one branch that a content version belongs to. Work of several, or of none, has none. */
  const branchOf = new Map<string, Branch>();
  /** By shared object: what shows the term of each of its branches, in the order they started. */
  const started = new Map<string, ((why: Reason) => void)[]>();
  /** By shared object: the links that first brought two of its branches together. */
  const met = new Map<string, Reason>();
  type Reason = readonly WhiteboardBoardLink[];
  type Source = WhiteboardBoardLink['sources'][number];

  const add = (item: Omit<WhiteboardBoardToneItem, 'links'>, why?: Reason) => {
    // Ink of an earlier episode keeps its own look. An authored colour already means something.
    const known = written.get(item.id);
    if (!known || (item.tone !== 'result' && !PLAIN.has(known.color))) return;
    const key = JSON.stringify([item.id, item.version, item.part ?? null]);
    if (seen.has(key)) return;
    seen.add(key);
    items.push({
      ...item,
      ...(why && { links: [...new Set(why)].map(({ id, version }) => ({ id, version })) }),
    });
  };
  /** The versions that wrote the cited part of one object, as the board is now. */
  const versionsIn = ({ target, versions }: Source, id: string, i: number): number[] => {
    const known = written.get(id);
    if (!known || versions[i] === 0) return [];
    if (target.text !== undefined) return [versions[i]!];
    if (target.math === undefined || known.latex === undefined)
      return known.parts.map(({ version }) => version);
    const at = selectorRanges(known.latex, target)[(target.occurrence ?? 1) - 1];
    const own = at && known.parts.filter((part) => part.start < at.end && at.start < part.end);
    return own?.length ? own.map(({ version }) => version) : [versions[i]!];
  };
  const branchesIn = (source: Source) => {
    const found = new Map<string, Branch>();
    whiteboardTargetIds(source.target).forEach((id, i) => {
      for (const version of versionsIn(source, id, i)) {
        const branch = branchOf.get(version + ':' + id);
        if (branch) found.set(branch.shared + ':' + branch.index, branch);
      }
    });
    return [...found.values()];
  };
  /** The cited part itself. The last version that wrote some of it shows it whole. */
  const cited = (source: Source, branch: Branch, why: Reason) => {
    const { target } = source;
    if (target.members || (target.math === undefined && target.text === undefined)) return;
    const version = versionsIn(source, target.id, 0).at(-1);
    // A piece that already has its tone needs no second line under it.
    if (version === undefined || seen.has(JSON.stringify([target.id, version, null]))) return;
    add({ id: target.id, version, tone: whiteboardBranchTone(branch.index), part: target }, why);
  };
  /** From here on, every branch of this shared expression shows. */
  const meet = (shared: string, why: Reason): Reason => {
    const known = met.get(shared);
    if (known) return known;
    met.set(shared, why);
    for (const show of started.get(shared) ?? []) show(why);
    return why;
  };

  walkWhiteboardContent(program.steps, ({ id, version, op }) => {
    const before = written.get(id);
    const latex = 'latex' in op ? op.latex : undefined;
    const link = links.get(version + ':' + id);
    const sources = (link?.sources ?? []).map((source) => ({ source, own: branchesIn(source) }));
    const all = new Map(
      sources.flatMap(({ own }) =>
        own.map((item) => [item.shared + ':' + item.index, item] as const),
      ),
    );
    const grown =
      op.op === 'transform' &&
      before?.latex !== undefined &&
      latex !== undefined &&
      latex.startsWith(before.latex) &&
      latex.length > before.latex.length;
    const start = grown ? before.latex!.length : 0;
    written.set(id, {
      latex,
      color: op.op === 'transform' ? before?.color : (op as unknown as Row).color,
      parts: [...(grown ? before.parts : []), { version, start, end: latex?.length ?? 0 }],
    });
    if (
      results.has(id) &&
      (PLAIN.has(written.get(id)!.color) || written.get(id)!.color === 'green')
    )
      add({ id, version: written.get(id)!.parts[0]!.version, tone: 'result' });
    if (!link) return;

    let branch = all.size === 1 ? [...all.values()][0] : undefined;
    const givers = new Set(link.sources.map(({ target }) => target.id));
    if (!all.size && givers.size === 1 && !givers.has(id)) {
      // Work that comes from one expression which belongs to no branch starts a new one.
      const [shared] = [...givers];
      const list = started.get(shared!) ?? [];
      started.set(shared!, list);
      branch = { shared: shared!, index: list.length };
      const own = branch;
      const show = (why: Reason) =>
        link.sources.forEach((source) => cited(source, own, [...why, link]));
      list.push(show);
      const why = met.get(shared!);
      if (why) show(why);
    }
    if (branch) branchOf.set(version + ':' + id, branch);

    // A single piece can cite two branches of one expression.
    const families = new Map<string, Branch[]>();
    for (const item of all.values())
      families.set(item.shared, [...(families.get(item.shared) ?? []), item]);
    for (const [shared, list] of families) {
      if (list.length < 2) continue;
      const why = [...meet(shared, [link]), link];
      for (const { source, own } of sources)
        if (own.length === 1 && own[0]!.shared === shared) cited(source, own[0]!, why);
    }
    // Or a line brings them together piece by piece.
    if (results.has(id)) return;
    const pieces = written.get(id)!.parts.flatMap((part) => {
      const own = branchOf.get(part.version + ':' + id);
      const from = links.get(part.version + ':' + id);
      return own && from ? [{ version: part.version, own, from }] : [];
    });
    for (const shared of new Set(pieces.map(({ own }) => own.shared))) {
      const list = pieces.filter(({ own }) => own.shared === shared);
      const first = list[0]!;
      const second = list.find(({ own }) => own.index !== first.own.index);
      if (!second) continue;
      const together = [first.from, second.from];
      const why = [...meet(shared, together), ...together];
      for (const { version: at, own, from } of list) {
        add({ id, version: at, tone: whiteboardBranchTone(own.index) }, [...why, from]);
        for (const source of from.sources)
          if (branchesIn(source).length) cited(source, own, [...why, from]);
      }
    }
  });
  return items;
}

/** Whether two values say the same, apart from rounding of a measured proportion. */
function alike(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= 0.03;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((item, i) => alike(item, b[i]));
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keys = Object.keys(a);
    // A table has its own column widths on every board, so the share of a cell differs. The player
    // finds the cell by its row and column.
    const cell = 'row' in a || 'column' in a;
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => (cell && key === 'area') || alike((a as Row)[key], (b as Row)[key]))
    );
  }
  return a === b;
}

function placeOf(op: Row): WhiteboardOpPlace | null {
  const place: WhiteboardOpPlace = {};
  for (const [key, value] of Object.entries(op))
    if (
      WHITEBOARD_PLACE_FIELDS.has(key) &&
      (typeof value === 'number' ||
        (key === 'd' && typeof value === 'string') ||
        (key === 'columnWidths' && Array.isArray(value)))
    )
      place[key] = value as number | string | number[];
  return Object.keys(place).length ? place : null;
}

/**
 * The placement of `other` for the operations of `main`. Every operation, cue, word and order
 * must match. From the first sentence that does not, this width has no place: the work before
 * it is the same, and says nothing of what follows. Null when even that work does not match.
 */
export function boardLayoutFrom(
  main: Pick<WhiteboardProgram, 'steps'>,
  other: Pick<WhiteboardProgram, 'steps'>,
  size: Omit<WhiteboardBoardLayout, 'steps'>,
): WhiteboardBoardLayout | null {
  const same = (own: Row, placed: Row | undefined) =>
    placed !== undefined &&
    [...new Set([...Object.keys(own), ...Object.keys(placed)])].every((key) =>
      key === 'text' && typeof own.text === 'string'
        ? typeof placed.text === 'string' && sameWhiteboardWords(own.text, placed.text)
        : WHITEBOARD_PLACE_FIELDS.has(key)
          ? typeof own[key] === typeof placed[key]
          : alike(own[key], placed[key]),
    );
  const steps: WhiteboardBoardLayout['steps'] = {};
  let differs: [step: number, op: number] | undefined;
  for (const [i, step] of main.steps.entries()) {
    const twin = other.steps[i]?.id === step.id ? other.steps[i] : undefined;
    steps[step.id] = step.ops.map((op, k) => {
      const own = op as unknown as Row;
      const placed = twin?.ops[k] as unknown as Row | undefined;
      if (!same(own, placed)) differs ??= [i, k];
      if (differs) return null;
      const place = placeOf(placed!);
      return typeof placed!.text === 'string' && placed!.text !== own.text
        ? { ...place, text: placed!.text }
        : place;
    });
    if (twin && twin.ops.length > step.ops.length)
      differs ??= [i, Math.max(0, step.ops.length - 1)];
  }
  const layout = { ...size, steps };
  if (!differs) return layout;
  const kept = cutWhiteboardLayout(main, layout, ...differs);
  return Object.values(kept.steps).some((places) => places.some(Boolean)) ? kept : null;
}

/** Move and scale one operation's place. Drawn paths stay exact. */
export function movePlace<T extends Row>(place: T, scale: number, dx: number, dy: number): T {
  const out: Row = { ...place };
  const set = (key: string, value: (n: number) => number) => {
    if (typeof out[key] === 'number') out[key] = value(out[key] as number);
  };
  for (const key of ['x', 'x1', 'x2', 'cx']) set(key, (n) => n * scale + dx);
  for (const key of ['y', 'y1', 'y2', 'cy']) set(key, (n) => n * scale + dy);
  for (const key of ['w', 'h', 'rx', 'ry', 'dx', 'dy', 'size', 'width']) set(key, (n) => n * scale);
  if (typeof out.d === 'string')
    out.d = new SVGPathData(out.d).matrix(scale, 0, 0, scale, dx, dy).encode().replaceAll('z', 'Z');
  return out as T;
}

/** The part of an episode that a width has places for. The rest is not on that board. */
export function boardLayoutPrefix(
  content: WhiteboardEpisodeContent,
  layout: WhiteboardBoardLayout,
): WhiteboardEpisodeContent {
  const { program } = content;
  if (whiteboardLayoutWhole(layout, program.steps)) return content;
  const last = program.steps.findIndex((step) => !whiteboardLayoutWhole(layout, [step]));
  const step = program.steps[last]!;
  const end = step.ops.findIndex(
    (op, i) =>
      !whiteboardLayoutWhole({ steps: { [step.id]: [layout.steps[step.id]![i]!] } }, [
        { ...step, ops: [op] },
      ]),
  );
  const steps = [
    ...program.steps.slice(0, last),
    ...(end ? [{ ...step, ops: step.ops.slice(0, end) }] : []),
  ];
  const out = new Set<string>();
  const ids = new Set<string>();
  walkWhiteboardContent(steps, ({ id, version }) => {
    out.add(version + ':' + id);
    ids.add(id);
  });
  const { boardLinks: _links, ...rest } = program;
  const { tones: _tones, windows: _windows, tables: _tables, ...view } = program.boardView!;
  return {
    ...content,
    program: {
      ...rest,
      boardView: { ...view, tones: [] },
      boardLayouts: [
        {
          ...layout,
          windows: layout.windows?.filter(({ id, version }) => out.has(version + ':' + id)),
          tables: layout.tables && drawnTables(layout.tables, ids),
          steps: Object.fromEntries(
            steps.map(({ id, ops }) => [id, layout.steps[id]!.slice(0, ops.length)]),
          ),
        },
      ],
      steps,
    },
  };
}

/** Wide tables with only the ink that is on the board. */
export const drawnTables = (
  tables: readonly WhiteboardBoardTable[],
  ids: ReadonlySet<string>,
): WhiteboardBoardTable[] =>
  tables
    .filter(({ id }) => ids.has(id))
    .map((table) => ({
      ...table,
      lines: table.lines.filter((id) => ids.has(id)),
      cells: table.cells.filter(({ id }) => ids.has(id)),
      ...(table.repeats && { repeats: table.repeats.filter(({ id }) => ids.has(id)) }),
    }));

/** Wide tables, moved down with the rest of their board. */
export const moveBoardTables = (
  tables: readonly WhiteboardBoardTable[],
  dy: number,
): WhiteboardBoardTable[] =>
  tables.map((table) => ({
    ...table,
    columns: table.columns.map((column) => ({ ...column, top: column.top + dy })),
  }));

export function moveBoardLayout(layout: WhiteboardBoardLayout, dy: number): WhiteboardBoardLayout {
  if (!dy) return layout;
  return {
    ...layout,
    tops: layout.tops.map((top) => Math.max(0, top + dy)),
    ...(layout.tables && { tables: moveBoardTables(layout.tables, dy) }),
    ...(layout.bottom !== undefined && { bottom: layout.bottom + dy }),
    steps: Object.fromEntries(
      Object.entries(layout.steps).map(([id, places]) => [
        id,
        places.map((place) => place && movePlace(place, 1, 0, dy)),
      ]),
    ),
  };
}

const placedAt = new WeakMap<WhiteboardProgram, Map<number, WhiteboardEpisodeContent>>();
/** One episode as it stands on another of its board widths. Its measurements are kept. */
export function boardContentAt(
  content: WhiteboardEpisodeContent,
  width: number,
): WhiteboardEpisodeContent {
  const { program } = content;
  if (!program.boardLayouts || program.boardView?.width === width) return content;
  const known = placedAt.get(program) ?? new Map<number, WhiteboardEpisodeContent>();
  placedAt.set(program, known);
  const placed = known.get(width) ?? {
    ...content,
    program: structuredClone(whiteboardProgramAt(program, width)),
  };
  known.set(width, placed);
  return placed;
}

/** Whether all earlier ink also has a place on this board width. */
export const boardWidthShared = (prior: readonly WhiteboardEpisodeContent[], width: number) =>
  prior.every(({ program }) => whiteboardBoardWidths(program).includes(width));

type Delivered = Pick<WhiteboardProgram, 'boardView' | 'boardLayouts' | 'boardLinks' | 'steps'>;
/**
 * The view of a delivered prefix. It names no later content, says nothing of how much is
 * still to come, and keeps one place for each delivered operation. `sources` gives, for each
 * delivered step, the position of each of its operations in the full step.
 */
export function visibleBoardView(
  program: Delivered,
  delivered: Pick<WhiteboardProgram, 'steps'>['steps'],
  sources?: ReadonlyMap<string, readonly number[]>,
  predecessors?: ReadonlySet<string>,
  projection: 'prefix' | 'raster' = 'prefix',
): Pick<WhiteboardProgram, 'boardView' | 'boardLayouts'> {
  const { boardView, boardLayouts } = program;
  if (!boardView) return {};
  const content = new Set<string>();
  const ids = new Set<string>();
  walkWhiteboardContent(delivered, ({ id, version }) => {
    content.add(version + ':' + id);
    ids.add(id);
  });
  const out = new Set(
    visibleBoardLinks(program, delivered, predecessors)?.links.map(
      ({ id, version }) => version + ':' + id,
    ),
  );
  const stepsOut = new Map(delivered.map((step) => [step.id, step]));
  // Raster resolution only filters ops on an already released prefix. Its private
  // openers were stripped on first projection. Never reuse tops on a shorter cut.
  const sameRelease =
    projection === 'raster' &&
    delivered.length === program.steps.length &&
    delivered.every(
      (step, i) =>
        step.id === program.steps[i]?.id && step.sentences === program.steps[i]?.sentences,
    );
  /** A view is named once the sentence that opened it is out. */
  const seen = ({ tops, opens }: Pick<WhiteboardBoardView, 'tops' | 'opens'>) =>
    tops.filter((_, i) => {
      const opener = opens?.[i];
      if (!i || (sameRelease && !opens)) return true;
      const step = opener && stepsOut.get(opener.step);
      if (!step) return false;
      const all = program.steps.find(({ id }) => id === opener.step)!.sentences;
      return opener.sentence === undefined
        ? step.sentences.length === all.length
        : step.sentences.some(({ id }) => id === opener.sentence);
    });
  const windowsOf = ({ windows }: Pick<WhiteboardBoardView, 'windows'>) => {
    const released = windows?.filter(({ id, version }) => content.has(version + ':' + id));
    return released?.length ? { windows: released } : {};
  };
  const tablesOf = ({ tables }: Pick<WhiteboardBoardView, 'tables'>) => {
    const released = tables && drawnTables(tables, ids);
    return released?.length ? { tables: released } : {};
  };
  const { bottom: _bottom, opens: _opens, windows: _windows, tables: _tables, ...view } = boardView;
  const layouts = (boardLayouts ?? []).flatMap((full) => {
    const { bottom: _end, opens, windows, tables, ...layout } = full;
    const steps: WhiteboardBoardLayout['steps'] = {};
    for (const step of delivered) {
      const places = layout.steps[step.id];
      const indices = sources?.get(step.id) ?? step.ops.map((_, i) => i);
      if (!places || indices.length !== step.ops.length) return [];
      steps[step.id] = indices.map((index) => places[index] ?? null);
    }
    // A width without a place for released work is withdrawn with that work, never before.
    if (!whiteboardLayoutWhole({ steps }, delivered)) return [];
    return [
      {
        ...layout,
        tops: seen({ tops: layout.tops, opens }),
        ...windowsOf({ windows }),
        ...tablesOf({ tables }),
        steps,
      },
    ];
  });
  return {
    boardView: {
      ...view,
      // A tone with no recorded reason may come from later work, so it stays on the server.
      tones: view.tones.flatMap(({ links, ...tone }) =>
        content.has(tone.version + ':' + tone.id) &&
        (tone.tone === 'result' || links?.every(({ id, version }) => out.has(version + ':' + id)))
          ? [tone]
          : [],
      ),
      tops: seen(boardView),
      ...windowsOf(boardView),
      ...tablesOf(boardView),
    },
    ...(layouts.length && { boardLayouts: layouts }),
  };
}

/**
 * Coordinate drawings are authored for the wide board. A narrower one shows all of them at one
 * fixed scale, so the size of a first stroke never tells how large the whole drawing becomes.
 */
export function scaleAuthoredDrawings(ops: readonly Row[], scale: number, label: number): void {
  for (const op of ops) {
    const size = op.size;
    Object.assign(op, movePlace(op, scale, 0, 0));
    if (typeof size === 'number') op.size = Math.max(label, size * scale);
  }
}
