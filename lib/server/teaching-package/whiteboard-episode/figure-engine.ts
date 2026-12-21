import { WhiteboardWriterError } from '@openmaic/generation';
import {
  WHITEBOARD_BRIDGE_ID_MAX,
  WHITEBOARD_BRIDGE_MAX_IDS,
  WHITEBOARD_BRIDGE_MAX_OPS,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import { BoardMeasurementError } from './measured-layout';
import { penTargets } from './pen-targets';
import { geometryParts, geometrySpec } from './geometry-engine';
import { graphParts, graphSpec } from './graph-engine';
import { scientificParts } from './scientific-diagrams';
import { measureFigures, shiftInk } from './figure-labels';
import type { FigurePart } from './figure-types';

type Row = Record<string, unknown>;
type Entry = { row: Row; path: string; ops: unknown[] };
type Part = FigurePart & { live: string[]; drawn: boolean; revision: number; color?: string };
interface Plan {
  id: string;
  path: string;
  row: Row;
  parts: Part[];
  active: boolean;
  shown: boolean;
  dx: number;
  dy: number;
}
type Selection = { plan: Plan; parts: Part[] };

export const FIGURE_REASONS = {
  spec: 'Use a supported, consistent figure spec with explicit textbook data or the approved textbook image',
  id: 'Use unique figure ids and part keys, avoiding the reserved wbfig_ prefix',
  fit: 'Figure labels must fit legibly without covering one another',
  target: 'Name an earlier figure or a valid part of it',
  reveal: 'Reveal each figure at a teaching cue and each part at most once',
  visible: 'Target only visible figure parts',
  move: 'Move the whole figure by id to keep its parts attached',
  limit: 'Split a complex figure across teaching steps or use the approved textbook image',
} as const;
function invalid(path: string, reason: keyof typeof FIGURE_REASONS): never {
  throw new WhiteboardWriterError(
    'WHITEBOARD_WRITER_INVALID_PROGRAM',
    path,
    FIGURE_REASONS[reason],
  );
}

function construct(spec: unknown, path: string) {
  try {
    if (geometrySpec.safeParse(spec).success) return geometryParts(spec);
    if (graphSpec.safeParse(spec).success) return graphParts(spec);
    return scientificParts(spec);
  } catch {
    return invalid(path + '/spec', 'spec');
  }
}

// Plan the entire footprint before any ink is displayed. Only native ops, at
// the cues of the corresponding reveals, leave this compiler.
export async function prepareFigures(rows: Entry[], prior: readonly { id: string }[] = []) {
  if (!rows.some(({ row }) => ['figure', 'reveal', 'recolor'].includes(String(row.op)))) return;
  const used = new Set(prior.map((p) => p.id));
  const selections = new Map<string, Selection>();
  const plans: Plan[] = [];
  for (const { row, path } of rows) {
    if (row.op === 'figure' || row.op === 'reveal' || row.op === 'recolor') {
      const fields =
        row.op === 'figure'
          ? ['id', 'place', 'spec']
          : row.op === 'recolor'
            ? ['target', 'color']
            : ['target'];
      if (Object.keys(row).some((k) => k !== 'op' && k !== 'cue' && !fields.includes(k)))
        invalid(path, 'spec');
      if (
        row.op === 'recolor' &&
        !['ink', 'blue', 'red', 'green', 'gray'].includes(String(row.color))
      )
        invalid(path, 'spec');
    }
    if (row.op !== 'figure') {
      if (typeof row.id === 'string') {
        if (row.id.startsWith('wbfig_') || selections.has(row.id)) invalid(path, 'id');
        used.add(row.id);
      }
      continue;
    }
    const id = row.id;
    if (typeof id !== 'string' || !id.trim() || id.includes('.') || id.startsWith('wbfig_'))
      invalid(path, 'id');
    const parts = construct(row.spec, path).map((p) => ({
      ...p,
      live: [],
      drawn: false,
      revision: 0,
    }));
    const plan: Plan = { id, path, row, parts, active: false, shown: false, dx: 0, dy: 0 };
    const register = (name: string, selected: Part[]) => {
      if (used.has(name) || selections.has(name)) invalid(path, 'id');
      selections.set(name, { plan, parts: selected });
    };
    register(id, parts);
    for (const part of parts) {
      if (!part.key || !part.ink.length) invalid(path, 'spec');
      register(id + '.' + part.key, [part]);
    }
    plans.push(plan);
  }
  if (!plans.length)
    invalid(rows.find(({ row }) => row.op === 'reveal' || row.op === 'recolor')!.path, 'target');
  const sizes = await measureFigures(plans.map((p) => p.parts)).catch((error: unknown) => {
    // Measurement infrastructure errors should be retried by the existing service.
    if (error instanceof BoardMeasurementError) throw error;
    return invalid(plans[0]!.path, 'fit');
  });
  const dimensions = new Map(plans.map((p, i) => [p.id, sizes[i]!]));
  return {
    dimensions,
    expand(entries: Entry[]) {
      const counts = new Map<string, number>();
      for (const { path } of entries) {
        const step = path.split('/').slice(0, 4).join('/');
        counts.set(step, (counts.get(step) ?? 0) + 1);
      }
      for (const { row, path, ops } of entries) {
        const { op, target, cue } = row;
        const step = path.split('/').slice(0, 4).join('/');
        const emit = (output: Row[]) => {
          counts.set(step, counts.get(step)! + output.length - 1);
          ops.splice(ops.indexOf(row), 1, ...output);
        };
        const lookup = (key: unknown) => {
          if (typeof key !== 'string') return;
          if (key.startsWith('wbfig_') && !prior.some((p) => p.id === key)) invalid(path, 'target');
          const selection = selections.get(key);
          if (selection && !selection.plan.active) invalid(path, 'target');
          if (!selection && selections.has(key.split('.')[0]!)) invalid(path, 'target');
          return selection;
        };
        const visible = (selection: Selection) => {
          const ids = selection.parts.flatMap((p) => p.live);
          if (!ids.length) invalid(path, 'visible');
          return ids;
        };
        if (op === 'figure') {
          selections.get(row.id as string)!.plan.active = true;
          emit([]);
          continue;
        }
        if (op === 'erase' || op === 'refer') {
          if (!Array.isArray(row.ids)) {
            if (op === 'erase') for (const plan of plans) plan.active = false;
            continue;
          }
          const ids = new Set<string>();
          for (const key of row.ids) {
            const selection = lookup(key);
            if (!selection) {
              ids.add(key);
              continue;
            }
            for (const id of visible(selection)) ids.add(id);
            if (op === 'erase') {
              for (const part of selection.parts) part.live = [];
              if (selection.plan.id === key) selection.plan.active = false;
            }
          }
          if (ids.size > WHITEBOARD_BRIDGE_MAX_IDS) invalid(path, 'limit');
          row.ids = [...ids];
          continue;
        }
        if (op === 'mark' || (op === 'laser' && row.part)) {
          for (const t of penTargets(row)) {
            const parts = lookup(t.id);
            if (parts) {
              if (t.row !== undefined || t.column !== undefined) invalid(path, 'target');
              t.members = visible(parts);
            }
          }
          continue;
        }
        const selection = lookup(target);
        if (!selection) {
          if (op === 'reveal' || op === 'recolor') invalid(path, 'target');
          continue;
        }
        const { plan, parts } = selection;
        if (op === 'laser' || op === 'spotlight') {
          row.target = visible(selection)[0];
          continue;
        }
        if (op === 'transform') {
          if (target !== plan.id || row.kind !== 'geometric') invalid(path, 'move');
          plan.dx += Number(row.dx ?? 0);
          plan.dy += Number(row.dy ?? 0);
          emit(visible(selection).map((id) => ({ ...row, target: id })));
          continue;
        }
        if (op !== 'reveal' && op !== 'recolor') invalid(path, 'target');
        const output: Row[] = [];
        const chosen = parts.filter((p) => (op === 'reveal' ? !p.drawn : p.live.length > 0));
        if (!chosen.length) invalid(path, op === 'reveal' ? 'reveal' : 'visible');
        if (op === 'recolor') {
          const ids = visible(selection);
          if (ids.length > WHITEBOARD_BRIDGE_MAX_IDS) invalid(path, 'limit');
          output.push({ op: 'erase', ids, cue });
        }
        for (const part of chosen) {
          if (op === 'recolor') {
            part.revision++;
            part.color = row.color as string;
          }
          plan.shown = part.drawn = true;
          part.live = part.ink.map((ink, i) => {
            const base = 'wbfig_' + plan.id + '.' + part.key;
            let id = base + (i ? '_' + (i + 1) : '') + (part.revision ? '_v' + part.revision : '');
            while (used.has(id)) id += '_';
            if (id.length > WHITEBOARD_BRIDGE_ID_MAX) invalid(path, 'id');
            used.add(id);
            const shifted = shiftInk(
              ink,
              Number(plan.row.x) + plan.dx,
              Number(plan.row.y) + plan.dy,
            );
            output.push({
              ...shifted,
              id,
              groupId: plan.row.groupId,
              cue,
              ...(part.color ? { color: part.color } : {}),
            });
            return id;
          });
        }
        emit(output);
      }
      for (const [step, count] of counts)
        if (count > WHITEBOARD_BRIDGE_MAX_OPS) invalid(step, 'limit');
      for (const plan of plans) if (!plan.shown) invalid(plan.path, 'reveal');
    },
  };
}
