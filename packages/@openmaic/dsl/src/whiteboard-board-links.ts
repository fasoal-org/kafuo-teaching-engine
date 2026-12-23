import {
  whiteboardMarkTargetError,
  type WhiteboardMarkOp,
  type WhiteboardMarkTarget,
  type WhiteboardOp,
  type WhiteboardProgram,
} from './whiteboard-episode.js';
import { whiteboardSelectorPlaces } from './whiteboard-selector-ranges.js';

/**
 * Which exact earlier work one new piece of board content comes from.
 *
 * The board writer names the sources. The server resolves and stores them beside the
 * steps, never on an operation, so every reader keeps its closed operation contract.
 *
 * A reference is an object id and its CONTENT VERSION. Each creation of an object and each
 * replacement of its text or LaTeX is the next version of that id, and the count goes on
 * after an erase and a new creation. A move changes no version. Version 0 is the content an
 * earlier episode left on the continuous board. So a reference survives a move, another
 * layout, a seek and a later use of the same id.
 */
export interface WhiteboardBoardLinks {
  v: 1;
  links: WhiteboardBoardLink[];
}

export interface WhiteboardBoardLink {
  /** The object that carries the new content. */
  id: string;
  /** The content version this link describes. Never 0. */
  version: number;
  /**
   * Set when only an appended part of an equation is new: its range in the LaTeX of this
   * version. Absent means the whole version is new.
   */
  span?: { start: number; end: number };
  sources: WhiteboardBoardSource[];
}

export interface WhiteboardBoardSource {
  target: WhiteboardMarkTarget;
  /** The version of each physical object of the target, in the order of its members. */
  versions: number[];
}

/** One new content version of one object, in paint order. */
export interface WhiteboardContentVersion {
  id: string;
  version: number;
  stepIndex: number;
  opIndex: number;
  op: WhiteboardOp;
}

type Steps = readonly { readonly ops: readonly WhiteboardOp[] }[];

/** The object ids one resolved selector stands for. */
export function whiteboardTargetIds(target: WhiteboardMarkTarget): string[] {
  return target.members ?? [target.id];
}

/** Every selector of a pen mark, in authored order, whatever its style. */
export function whiteboardMarkSelectors(op: WhiteboardMarkOp): WhiteboardMarkTarget[] {
  if (op.style === 'brace') return op.targets;
  if (op.style === 'distribution') return [op.target, ...op.destinations];
  return op.to ? [op.target, op.to] : [op.target];
}

/** The object whose content an operation creates or replaces, when it does. */
export function whiteboardContentTarget(op: WhiteboardOp): string | undefined {
  if (op.op === 'mark') return undefined;
  if (op.op === 'transform')
    return typeof op.latex === 'string' || typeof op.text === 'string' ? op.target : undefined;
  return 'id' in op && typeof op.id === 'string' ? op.id : undefined;
}

/**
 * Walk a program in paint order. `visit` sees each new content version before it counts as
 * live, so `live` answers what a new version can refer to.
 */
export function walkWhiteboardContent(
  steps: Steps,
  visit: (item: WhiteboardContentVersion, live: ReadonlyMap<string, number>) => void,
): void {
  const versions = new Map<string, number>();
  const live = new Map<string, number>();
  steps.forEach(({ ops }, stepIndex) =>
    ops.forEach((op, opIndex) => {
      if (op.op === 'erase') {
        if ('ids' in op) for (const id of op.ids) live.set(id, -1);
        else if ('all' in op) {
          // An earlier episode's object may still be named here. Mark every id as gone.
          for (const id of live.keys()) live.set(id, -1);
          live.set(ALL_ERASED, -1);
        }
        return;
      }
      const id = whiteboardContentTarget(op);
      if (id === undefined) return;
      const version = (versions.get(id) ?? 0) + 1;
      visit({ id, version, stepIndex, opIndex, op }, live);
      versions.set(id, version);
      live.set(id, version);
    }),
  );
}
const ALL_ERASED = '\u0000all';

/** The version of a live object, 0 for an earlier episode's ink, undefined when it is gone. */
export function liveWhiteboardVersion(
  live: ReadonlyMap<string, number>,
  id: string,
): number | undefined {
  const version = live.get(id) ?? (live.has(ALL_ERASED) ? -1 : 0);
  return version < 0 ? undefined : version;
}

const latexOf = (op: WhiteboardOp) =>
  op.op === 'equation' || op.op === 'transform' ? op.latex : undefined;

/** The first problem of stored links, or null. The program's own steps are already valid. */
export function whiteboardBoardLinksError(program: WhiteboardProgram): string | null {
  const value: unknown = program.boardLinks;
  if (value === undefined) return null;
  const record = (item: unknown): item is Record<string, unknown> =>
    item !== null && typeof item === 'object' && !Array.isArray(item);
  const only = (item: Record<string, unknown>, keys: readonly string[]) =>
    Object.keys(item).every((key) => keys.includes(key));
  if (
    !record(value) ||
    !only(value, ['v', 'links']) ||
    value.v !== 1 ||
    !Array.isArray(value.links)
  )
    return 'boardLinks must be a version 1 list';
  if (program.guidedBoard !== true) return 'boardLinks requires the saved guidedBoard capability';

  const links = new Map<string, Record<string, unknown>>();
  for (const link of value.links as unknown[]) {
    if (!record(link) || !only(link, ['id', 'version', 'span', 'sources']))
      return 'unexpected board link field';
    if (typeof link.id !== 'string' || !link.id || !Number.isSafeInteger(link.version))
      return 'a board link needs an object id and its content version';
    if (!Array.isArray(link.sources) || !link.sources.length)
      return 'a board link needs at least one source';
    const key = link.version + ':' + link.id;
    if (links.has(key)) return 'a content version has one board link';
    links.set(key, link);
  }

  let problem: string | null = null;
  const previous = new Map<string, string | undefined>();
  const contents = new Map<string, WhiteboardOp>();
  walkWhiteboardContent(program.steps, ({ id, version, op }, live) => {
    contents.set(version + ':' + id, op);
    const latex = latexOf(op);
    const before = previous.get(id);
    previous.set(id, latex);
    const key = version + ':' + id;
    const link = links.get(key);
    if (!link) return;
    links.delete(key);
    problem ??= linkProblem(link as unknown as WhiteboardBoardLink, live, latex, before);
  });
  if (problem) return problem;
  return links.size ? 'a board link names content that is not on the board' : null;

  function linkProblem(
    link: WhiteboardBoardLink,
    live: ReadonlyMap<string, number>,
    latex: string | undefined,
    before: string | undefined,
  ): string | null {
    const span: unknown = link.span;
    if (span !== undefined) {
      if (
        !record(span) ||
        !only(span, ['start', 'end']) ||
        !Number.isSafeInteger(span.start) ||
        latex === undefined ||
        span.end !== latex.length ||
        !((span.start as number) > 0 && (span.start as number) < latex.length)
      )
        return 'a board link span must be the appended end of its equation';
      if (before !== undefined && latex.slice(0, span.start as number) !== before)
        return 'a board link span must follow the earlier equation';
    }
    for (const source of link.sources as unknown[]) {
      if (!record(source) || !only(source, ['target', 'versions']))
        return 'unexpected board source field';
      const error = whiteboardMarkTargetError(source.target);
      if (error) return error;
      const ids = whiteboardTargetIds(source.target as WhiteboardMarkTarget);
      if (!Array.isArray(source.versions) || source.versions.length !== ids.length)
        return 'a board source needs the version of each of its objects';
      if (
        ids.some((id, i) => liveWhiteboardVersion(live, id) !== (source.versions as unknown[])[i])
      )
        return 'a board source must be visible when its result is written';
      // A part of an earlier episode or of several objects is checked where it is written.
      const target = source.target as WhiteboardMarkTarget;
      const written =
        ids.length === 1
          ? contents.get((source.versions as unknown[])[0] + ':' + ids[0])
          : undefined;
      const places = written && whiteboardSelectorPlaces(written, target);
      if (places && !places[(target.occurrence ?? 1) - 1])
        return 'a board source must name a part of the content it comes from';
    }
    return null;
  }
}
