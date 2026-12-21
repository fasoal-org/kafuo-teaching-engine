import {
  whiteboardInlineMathRuns,
  type WhiteboardMarkOp,
  type WhiteboardMarkTarget,
  type WhiteboardRegion,
} from '@openmaic/dsl';
import { WhiteboardWriterError } from '@openmaic/generation';
import type { BoardPlacementContext } from './layout-engine';
import { assertApprovedCancellation, resolveApprovedImageRegion } from './mark-approvals';
import { physicalTargets, markIds } from './pen-members';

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
} as const;
function reject(path: string, reason: keyof typeof PEN_REASONS): never {
  throw new WhiteboardWriterError('WHITEBOARD_WRITER_INVALID_PROGRAM', path, PEN_REASONS[reason]);
}
export function penTargets(row: Row): WhiteboardMarkTarget[] {
  const targets =
    row.op === 'mark'
      ? [row.target, ...(row.to == null ? [] : [row.to])]
      : row.op === 'laser' && row.part
        ? [row.part]
        : [];
  return targets as WhiteboardMarkTarget[];
}
// Only the compiler can populate coordinates and physical membership. Check the
// raw model envelope before table and figure expansion, including on retries.
export function preparePenTargets(program: Row, rows: Entry[], enabled: boolean) {
  if ('penGestures' in program) reject('/program/penGestures', 'trusted');
  if (enabled) program.penGestures = true;
  for (const { row, path } of rows) {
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

function checkText(value: string, t: WhiteboardMarkTarget, path: string) {
  if (typeof t.text !== 'string') reject(path, 'target');
  const vocalized = /[\u064B-\u065F\u0670]/u.test(t.text);
  const fold = (s: string) =>
    s
      .normalize('NFC')
      .replace(/[\u064B-\u065F\u0670]/gu, (match) => (vocalized ? match : ''))
      .replace(/\s+/gu, ' ');
  const wanted = fold(t.text!);
  if (!wanted.trim()) reject(path, 'target');
  const count = fold(value).split(wanted).length - 1;
  if (t.occurrence === undefined ? count !== 1 : !(t.occurrence >= 1 && t.occurrence <= count))
    reject(path, 'target');
}

function validateSelector(
  t: WhiteboardMarkTarget,
  inks: Row[],
  path: string,
  guidedInk: ReadonlySet<string>,
) {
  const first = inks[0]!;
  if (t.region !== undefined && first.op !== 'image') reject(path, 'target');
  if (t.row !== undefined || t.column !== undefined) {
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
        checkText(values.join('\u0000'), t, path);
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
    checkText(texts.join('\u0000'), t, path);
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
    const clean = (s: string) =>
      s.replace(/\s+/gu, '').replace(/\\(?:left|right)(?![a-zA-Z])/g, '');
    const math = clean(t.math);
    if (!math) reject(path, 'target');
    const count = sources.reduce((total, latex) => {
      const source = clean(latex);
      if (/^(?:\p{L}|\p{N}+(?:\.\p{N}+)?)$/u.test(math)) {
        const tokens = source.match(/\\[a-zA-Z]+|\p{N}+(?:\.\p{N}+)?|\p{L}/gu) ?? [];
        return total + tokens.filter((k) => k === math).length;
      }
      return total + source.split(math).length - 1;
    }, 0);
    if (t.occurrence === undefined ? count !== 1 : !(t.occurrence >= 1 && t.occurrence <= count))
      reject(path, 'target');
  }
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
  for (const { row, path } of rows) {
    const { op, id, target } = row;
    if (op === 'mark' || op === 'laser') {
      for (const t of penTargets(row)) {
        const inks = physicalTargets(t).map((key) => live.get(key) ?? reject(path, 'target'));
        if (!inks.length) reject(path, 'target');
        const ink = inks[0]!;
        validateSelector(t, inks, path, guidedInk);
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
        for (const t of [mark.target, mark.to]) {
          if (!t || !physicalTargets(t).includes(target)) continue;
          try {
            validateSelector(
              t,
              physicalTargets(t).map((k) => live.get(k) ?? reject(path, 'conflict')),
              path,
              guidedInk,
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
