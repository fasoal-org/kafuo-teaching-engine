import {
  whiteboardInlineMathRuns,
  whiteboardMarkSelectors,
  type WhiteboardMarkOp,
  type WhiteboardMarkTarget,
  type WhiteboardRegion,
} from '@openmaic/dsl';
import { WhiteboardWriterError } from '@openmaic/generation';
import type { BoardPlacementContext } from './layout-engine';
import { rejectLink, rowSources } from './board-links';
import { assertApprovedCancellation, resolveApprovedImageRegion } from './mark-approvals';
import { physicalTargets, markIds } from './pen-members';
import { selectorRanges } from './selector-ranges';

type Row = Record<string, unknown>;
type Entry = { row: Row; path: string };
export const PEN_REASONS = {
  target: 'A pen target must identify one visible object or one exact occurrence in it',
  trusted: 'The engine alone supplies resolved mark geometry, membership and capability',
  approval:
    'The mark must name an exact approved source image region or textbook cancellation step',
  conflict: 'Erase the persistent mark explicitly before removing or replacing its target',
  trace: 'Trace needs existing strokes or a verified path in an approved image region',
  identity: 'A mark needs a unique id that is not a drawing id',
  obsolete: 'Use a semantic mark or quick laser, without spotlight or manually estimated focus',
  group: 'A brace or a distribution needs at least two distinct exact parts',
} as const;
function reject(path: string, reason: keyof typeof PEN_REASONS): never {
  throw new WhiteboardWriterError('WHITEBOARD_WRITER_INVALID_PROGRAM', path, PEN_REASONS[reason]);
}
const isGroupMark = (row: Row) =>
  row.op === 'mark' && (row.style === 'brace' || row.style === 'distribution');
export function penTargets(row: Row): WhiteboardMarkTarget[] {
  const list = (value: unknown) => (Array.isArray(value) ? value : []);
  const targets =
    row.op === 'mark'
      ? row.style === 'brace'
        ? list(row.targets)
        : row.style === 'distribution'
          ? [row.target, ...list(row.destinations)]
          : [row.target, ...(row.to == null ? [] : [row.to])]
      : row.op === 'laser' && row.part
        ? [row.part]
        : [];
  return targets as WhiteboardMarkTarget[];
}
/** Every selector the engine resolves on one row: its gesture and the sources it names. */
export const rowTargets = (row: Row) => [...penTargets(row), ...rowSources(row)];
// Only the compiler can populate coordinates and physical membership. Check the
// raw model envelope before table and figure expansion, including on retries.
export function preparePenTargets(program: Row, rows: Entry[], enabled: boolean, linked = false) {
  if ('penGestures' in program) reject('/program/penGestures', 'trusted');
  if (enabled) program.penGestures = true;
  for (const { row, path } of rows) {
    if (isGroupMark(row)) {
      if (!linked) reject(path, 'trusted');
      const parts = row.style === 'brace' ? row.targets : row.destinations;
      if (!Array.isArray(parts) || parts.length < 2) reject(path, 'group');
    }
    if (!enabled) {
      if (row.op === 'mark' || (row.op === 'laser' && row.part)) reject(path, 'trusted');
      continue;
    }
    if (row.op === 'spotlight' || (row.op === 'laser' && row.focus != null))
      reject(path, 'obsolete');
    if (row.op === 'laser' && !row.part) row.part = { id: row.target };
    for (const t of penTargets(row)) {
      if (!t || typeof t.id !== 'string' || !t.id.trim()) reject(path, 'target');
      if ('members' in t || 'area' in t || 'path' in t) reject(path, 'trusted');
      if (row.op === 'laser' && t.id !== row.target) reject(path, 'target');
    }
  }
}

/** One selector names one place: the only one, or the occurrence it asks for. */
function checkOccurrence(
  values: readonly string[],
  t: WhiteboardMarkTarget,
  path: string,
  whole: boolean,
) {
  const count = values.reduce((total, value) => total + selectorRanges(value, t, whole).length, 0);
  if (t.occurrence === undefined ? count !== 1 : !(t.occurrence >= 1 && t.occurrence <= count))
    reject(path, 'target');
}

function validateSelector(
  t: WhiteboardMarkTarget,
  inks: Row[],
  path: string,
  guidedInk: ReadonlySet<string>,
  linked: boolean,
) {
  const first = inks[0]!;
  if (t.region !== undefined && first.op !== 'image') reject(path, 'target');
  // Words of a whole table are counted over its cells, as the page counts them.
  const anyCell = linked && first.op === 'table' && t.text !== undefined;
  if (t.row !== undefined || t.column !== undefined || anyCell) {
    if (first.op === 'table') {
      const cells = first.rows as string[][];
      if (
        (t.row !== undefined && !cells[t.row]) ||
        (t.column !== undefined && cells[0]?.[t.column] === undefined)
      )
        reject(path, 'target');
      if (t.text !== undefined) {
        const values = cells.flatMap((row, r) =>
          row.filter(
            (_, c) =>
              (t.row === undefined || r === t.row) && (t.column === undefined || c === t.column),
          ),
        );
        checkOccurrence(values, { text: t.text, occurrence: t.occurrence, id: t.id }, path, linked);
      }
    } else if (!t.members?.length) reject(path, 'target');
  }
  if (t.text !== undefined && first.op !== 'table') {
    const texts = inks
      .filter((ink) => ink.op === 'write')
      .flatMap((ink) => {
        if (typeof ink.id !== 'string' || !guidedInk.has(ink.id)) return [String(ink.text)];
        const runs = whiteboardInlineMathRuns(String(ink.text));
        if (!runs) reject(path, 'target');
        return runs.filter((run) => run.kind === 'text').map((run) => run.value);
      });
    if (!texts.length || typeof t.text !== 'string') reject(path, 'target');
    checkOccurrence(texts, { text: t.text, occurrence: t.occurrence, id: t.id }, path, linked);
  }
  if (t.math !== undefined) {
    const sources =
      first.op === 'equation'
        ? [String(first.latex)]
        : first.op === 'write' && typeof first.id === 'string' && guidedInk.has(first.id)
          ? inks.flatMap((ink) => {
              if (ink.op !== 'write' || typeof ink.id !== 'string' || !guidedInk.has(ink.id))
                return [];
              const runs = whiteboardInlineMathRuns(String(ink.text));
              if (!runs) reject(path, 'target');
              return runs.filter((run) => run.kind === 'math').map((run) => run.value);
            })
          : [];
    if (!sources.length || typeof t.math !== 'string' || !t.math.trim()) reject(path, 'target');
    // The actual MathML renderer owns structural resolution. Occurrences are
    // counted inside each independently rendered math span, in authored order.
    checkOccurrence(sources, t, path, linked);
  }
}

/** The same selector in the saved digit style, when that differs. */
function savedSelector(t: WhiteboardMarkTarget, context: BoardPlacementContext) {
  const text = t.text === undefined ? undefined : context.normalizeText?.(t.text);
  const math = t.math === undefined ? undefined : context.normalizeLatex?.(t.math);
  if (text !== undefined && text !== t.text) return { text };
  if (math !== undefined && math !== t.math) return { math };
  return undefined;
}

// Correct a selector type only when the live write proves the whole expression.
// Prose (even ambiguous prose) takes precedence. Never reinterpret a link or
// transfer an occurrence number between two different sets of matches.
function repairInlineMark(
  t: WhiteboardMarkTarget,
  ink: Row,
  path: string,
  guidedInk: ReadonlySet<string>,
  context: BoardPlacementContext,
) {
  if (
    !context.guidedBoard ||
    !context.boardLinks ||
    !guidedInk.has(t.id) ||
    ink.op !== 'write' ||
    typeof t.text !== 'string' ||
    !t.text.trim() ||
    (t.occurrence !== undefined && t.occurrence !== 1) ||
    Object.keys(t).some((key) => !['id', 'text', 'occurrence'].includes(key))
  )
    return false;
  const runs = whiteboardInlineMathRuns(String(ink.text));
  const math = (context.normalizeLatex?.(t.text) ?? t.text).trim();
  if (!runs?.some((run) => run.kind === 'math' && run.value.trim() === math)) return false;
  const saved = context.normalizeText?.(t.text) ?? t.text;
  if (
    runs.some(
      (run) =>
        run.kind === 'text' &&
        [t.text, saved].some((text) => selectorRanges(run.value, { text }, true).length > 0),
    )
  )
    return false;
  validateSelector({ id: t.id, math }, [ink], path, guidedInk, true);
  delete t.text;
  t.math = math;
  return true;
}

// This is called in paint order after expansion. It never consumes future
// answers, accepts a model-supplied region, or guesses the location of ink.
export function compilePenTargets(rows: Entry[], context: BoardPlacementContext) {
  const live = new Map<string, Row>();
  const attached = new Map<string, WhiteboardMarkOp>();
  const guidedInk = new Set<string>();
  for (const prior of context.predecessorBoard ?? []) {
    if (prior.drawing && !prior.needsMeasurement) {
      live.set(prior.id, { ...prior.drawing, ...prior.replacement });
      if (prior.guidedBoard) guidedInk.add(prior.id);
    }
    for (const mark of prior.marks ?? []) attached.set(mark.id, mark);
  }
  const used = new Set([...live.keys(), ...attached.keys()]);
  const markNames = new Set(attached.keys());
  // One selector against the ink that is live at this moment, with its approved region.
  const resolve = (t: WhiteboardMarkTarget, path: string, mark = false) => {
    const inks = physicalTargets(t).map((key) => live.get(key) ?? reject(path, 'target'));
    if (!inks.length) reject(path, 'target');
    const ink = inks[0]!;
    try {
      validateSelector(t, inks, path, guidedInk, context.boardLinks === true);
    } catch (error) {
      // The board text may be saved in the lesson's digit style. On the linked board an
      // exact selector that misses is read once more in that same style, never loosened.
      const saved = context.boardLinks ? savedSelector(t, context) : undefined;
      try {
        if (!saved) throw error;
        validateSelector({ ...t, ...saved }, inks, path, guidedInk, true);
        Object.assign(t, saved);
      } catch (miss) {
        if (!mark || !repairInlineMark(t, ink, path, guidedInk, context)) throw miss;
      }
    }
    if (t.region !== undefined) {
      try {
        const resolved = resolveApprovedImageRegion(
          context.markApprovals,
          String(ink.src),
          t.region,
          ink.crop as WhiteboardRegion | undefined,
        );
        Object.assign(t, resolved);
      } catch {
        reject(path, 'approval');
      }
    }
    return { inks, ink };
  };
  for (const { row, path } of rows) {
    const { op, id, target } = row;
    rowSources(row).forEach((source, i) => {
      try {
        resolve(source, path);
        // A source is a place on the board, never a stroke route.
        delete source.path;
      } catch (error) {
        if (error instanceof WhiteboardWriterError && error.message === PEN_REASONS.approval)
          throw error;
        rejectLink(path + '/from/' + i, 'source');
      }
    });
    if (op === 'mark' || op === 'laser') {
      for (const t of penTargets(row)) {
        const { inks, ink } = resolve(t, path, op === 'mark');
        if (
          row.style === 'trace' &&
          !t.path &&
          !inks.some((ink) => ['line', 'path', 'ellipse', 'rect'].includes(String(ink.op)))
        )
          reject(path, 'trace');
        if (row.style === 'cancel') {
          if (ink.op !== 'equation' || typeof ink.latex !== 'string') reject(path, 'target');
          try {
            assertApprovedCancellation(
              context.markApprovals,
              row.sourceStep as string | undefined,
              t,
              ink.latex,
            );
          } catch {
            reject(path, 'approval');
          }
        }
      }
      if (isGroupMark(row)) {
        const parts = penTargets(row).map((t) =>
          JSON.stringify([
            t.id,
            t.text,
            t.math,
            t.occurrence ?? (t.text === undefined && t.math === undefined ? undefined : 1),
            t.row,
            t.column,
            t.region,
          ]),
        );
        if (new Set(parts).size !== parts.length) reject(path, 'group');
      }
      if (op === 'mark') {
        if (typeof id !== 'string' || used.has(id)) reject(path, 'identity');
        used.add(id);
        markNames.add(id);
        if (row.persistence === 'persistent') attached.set(id, row as unknown as WhiteboardMarkOp);
      }
    } else if (op === 'erase') {
      if (Array.isArray(row.ids)) {
        const removed = new Set<string>(row.ids);
        for (const key of removed) attached.delete(key);
        for (const mark of attached.values())
          if (markIds(mark).some((k) => removed.has(k))) reject(path, 'conflict');
        for (const key of removed) {
          live.delete(key);
          guidedInk.delete(key);
        }
      } else if (row.all === true) {
        live.clear();
        guidedInk.clear();
        attached.clear();
      } else if (attached.size) reject(path, 'conflict');
    } else if (op === 'transform' && typeof target === 'string' && row.kind !== 'geometric') {
      const old = live.get(target);
      if (!old) continue;
      const updated: Row =
        typeof row.latex === 'string'
          ? { ...old, op: 'equation', latex: row.latex }
          : { ...old, op: 'write', text: row.text };
      live.set(target, updated);
      if (context.guidedBoard) guidedInk.add(target);
      for (const mark of attached.values()) {
        for (const t of whiteboardMarkSelectors(mark)) {
          if (!physicalTargets(t).includes(target)) continue;
          try {
            validateSelector(
              t,
              physicalTargets(t).map((k) => live.get(k) ?? reject(path, 'conflict')),
              path,
              guidedInk,
              context.boardLinks === true,
            );
            if (mark.style === 'cancel')
              assertApprovedCancellation(
                context.markApprovals,
                mark.sourceStep,
                t,
                String(updated.latex),
              );
          } catch {
            reject(path, 'conflict');
          }
        }
      }
    } else if (typeof id === 'string') {
      if (markNames.has(id)) reject(path, 'identity');
      used.add(id);
      live.set(id, row);
      if (context.guidedBoard) guidedInk.add(id);
    }
  }
}
