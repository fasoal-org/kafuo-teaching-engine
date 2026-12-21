// Offline W4a comparison. Annotations stay outside the native program.
// Call once per hold-bounded block with the measured live prefix at ordered commit.
import type { WhiteboardEpisodeContent } from '@openmaic/dsl';
import {
  boardMeasurement,
  layoutBox,
  translateEpisode,
} from '../lib/server/teaching-package/whiteboard-episode/checker';

type Box = NonNullable<ReturnType<typeof layoutBox>>;
type Relation =
  | { kind: 'next_row' }
  | { kind: 'under' | 'beside' | 'annotate'; target: string }
  | { kind: 'connect'; from: string; to: string };
const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
const left = 56,
  right = 1600 - left,
  gap = 32;
export function placeMeasuredBlock(
  content: WhiteboardEpisodeContent,
  relations: ReadonlyMap<string, Relation>,
  occupied: readonly Box[],
  holdsAfter: ReadonlySet<string>,
) {
  // Either a planned step or the last sentence before a question can
  // identify a boundary. Only a boundary at the end of this block is safe.
  if (holdsAfter.size) {
    const last = content.program.steps.at(-1);
    const boundaries = content.program.steps.flatMap((step) => [
      step.id,
      ...step.sentences.map((sentence) => sentence.id),
    ]);
    for (const id of holdsAfter) {
      if (
        !id ||
        (id !== last?.id && id !== last?.sentences.at(-1)?.id) ||
        boundaries.filter((candidate) => candidate === id).length !== 1
      )
        return { failure: 'hold' } as const;
    }
  }
  // Limit the rehearsal to one static, unlabelled arrow per hold-bounded
  // block. The native runtime still derives its path from the two object IDs.
  let link: { id: string; from: string; to: string } | undefined;
  for (const step of content.program.steps)
    for (const op of step.ops) {
      if (op.op === 'connector') {
        const binding = relations.get(op.id);
        if (
          link ||
          binding?.kind !== 'connect' ||
          op.groupId ||
          op.label !== undefined ||
          op.arrow !== true ||
          op.width !== undefined
        )
          return { failure: 'unsupported', kind: op.op } as const;
        if (binding.from !== op.from || binding.to !== op.to || op.from === op.to)
          return { failure: 'target', id: op.id } as const;
        link = { id: op.id, from: op.from, to: op.to };
        continue;
      }
      if (op.op !== 'write' && op.op !== 'equation' && op.op !== 'table')
        return { failure: 'unsupported', kind: op.op } as const;
      // A row annotation cannot authorize moving one member of a diagram.
      if (op.groupId) return { failure: 'grouped', id: op.id } as const;
    }
  const placed = translateEpisode(content, 0);
  const known = new Map<string, Box>();
  let bottom = left - gap;
  let currentRow = -1;
  const valid = (b: Box) =>
    [b.x, b.y, b.width, b.height, b.x + b.width, b.y + b.height].every(Number.isFinite) &&
    b.width > 0 &&
    b.height > 0;
  for (const box of occupied) {
    if (!valid(box)) return { failure: 'invalid_prefix' } as const;
    bottom = Math.max(bottom, box.y + box.height);
  }
  for (const step of placed.program.steps) {
    for (const op of step.ops) {
      if (op.op === 'connector') {
        if (!known.has(op.from) || !known.has(op.to))
          return { failure: 'target', id: op.id } as const;
        continue;
      }
      if (op.op !== 'write' && op.op !== 'equation' && op.op !== 'table')
        return { failure: 'unsupported', kind: op.op } as const;
      const measurement = boardMeasurement(op);
      if (!measurement) return { failure: 'unmeasured', id: op.id } as const;
      const box = layoutBox(op);
      if (!box || !valid(box)) return { failure: 'invalid_box', id: op.id } as const;
      const relation = relations.get(op.id);
      if (
        !relation ||
        relation.kind === 'connect' ||
        !['next_row', 'beside', 'under', 'annotate'].includes(relation.kind) ||
        known.has(op.id)
      )
        return { failure: 'annotation', id: op.id } as const;
      const target = relation.kind === 'next_row' ? undefined : known.get(relation.target);
      if (relation.kind !== 'next_row' && !target) return { failure: 'target', id: op.id } as const;
      const adjacent = relation.kind === 'beside' || relation.kind === 'annotate';
      if (adjacent && target!.y !== currentRow)
        return { failure: 'comparison_row', id: op.id } as const;
      const edge = adjacent ? target!.x - gap : target ? target.x + target.width : right;
      const x = edge - box.width;
      if (x < left) {
        const availableWidth = Math.max(0, edge - left);
        const middle = op.op === 'write' ? measurement.spans?.middle : undefined;
        const centeredWidth = middle ? middle.right - middle.left : 0;
        return {
          failure: adjacent ? 'comparison_width' : 'row_width',
          id: op.id,
          kind: op.op,
          relation: relation.kind,
          measuredWidth: box.width,
          availableWidth,
          // Preserve required comparisons, including their relative order.
          correction: adjacent
            ? 'revise_comparison'
            : op.op === 'equation'
              ? 'split_equation'
              : op.op === 'table'
                ? 'split_table'
                : centeredWidth > 0 && centeredWidth <= availableWidth
                  ? 'center_prose'
                  : 'rewrap_prose',
        } as const;
      }
      if (!adjacent) currentRow = bottom + gap;
      op.x += x - box.x;
      op.y = currentRow;
      const result = layoutBox(op)!;
      if (!valid(result) || result.x < left || result.x + result.width > right || result.y < left)
        return { failure: 'bounds', id: op.id } as const;
      for (const other of [...occupied, ...known.values()]) {
        if (overlaps(result, other)) return { failure: 'overlap', id: op.id } as const;
      }
      known.set(op.id, result);
      bottom = Math.max(bottom, result.y + result.height);
    }
  }
  if (link) {
    const from = known.get(link.from)!;
    const to = known.get(link.to)!;
    const forward = relations.get(link.to);
    const reverse = relations.get(link.from);
    const bound = (r: Relation | undefined, target: string) =>
      r &&
      (r.kind === 'under' || r.kind === 'beside' || r.kind === 'annotate') &&
      r.target === target;
    if (!bound(forward, link.from) && !bound(reverse, link.to))
      return { failure: 'relationship', id: link.id } as const;
    // Reject any third drawing in the entire enclosing rectangle, even a
    // later one. No guess about which part of that rectangle is safe for ink.
    const x = Math.min(from.x, to.x),
      y = Math.min(from.y, to.y);
    const region = {
      x,
      y,
      width: Math.max(from.x + from.width, to.x + to.width) - x,
      height: Math.max(from.y + from.height, to.y + to.height) - y,
    };
    for (const [id, box] of known) {
      if (id !== link.from && id !== link.to && overlaps(region, box))
        return { failure: 'connector_overlap', id: link.id } as const;
    }
  }
  if (known.size + (link ? 1 : 0) !== relations.size) return { failure: 'annotation' } as const;
  return { placed } as const;
}
