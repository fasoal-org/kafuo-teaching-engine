import {
  isWhiteboardEpisodeContent,
  whiteboardLayoutWhole,
  whiteboardProgramAt,
  type WhiteboardProgram,
  type WhiteboardEpisodeContent,
  type WhiteboardOp,
} from '@openmaic/dsl';
import { writerBoardAt } from './board-replay';
import { boardLayoutFrom, movePlace } from './board-view';
import { boardMeasurement, layoutBox } from './checker';
import { WHITEBOARD_CHECKER_CODES } from './checker-codes';
import { diagramTouchesEdge } from './diagram-edge';
import { frameUnlocatedLasers, focusSplitAngle } from './math-board-focus';
import { checkMeasuredEpisode } from './measured-layout';
import type { TeacherCode } from './teacher-review';

type Program = WhiteboardProgram;
type Picture = Extract<WhiteboardOp, { op: 'image' }>;
type Line = Extract<WhiteboardOp, { op: 'write' | 'equation' }>;
const line = (o: WhiteboardOp): o is Line => o.op === 'write' || o.op === 'equation';
const picture = (o: WhiteboardOp): o is Picture => o.op === 'image';
const ordered = (p: Program) =>
  p.steps.flatMap((step, i) => step.ops.map((op, j) => ({ step, i, j, op })));
const unsafe = (o: WhiteboardOp) =>
  ['widget', 'erase', 'move', 'connector'].includes(o.op) ||
  (o.op === 'transform' && o.kind !== 'representation');

// Replace only the trailing camera stops belonging to the relocated work.
// Keep the original prefix, including the openings used by participation holds.
function page(p: Program, i: number, op: WhiteboardOp, top: number) {
  const v = p.boardView!;
  if (!op.cue || !v.opens || top <= v.tops[0]!) return false;
  const remove = v.tops.findIndex((y, k) => k > 0 && y >= top - 12);
  const at = remove < 0 ? v.tops.length : remove;
  v.tops.splice(at, Infinity, top);
  v.opens.splice(at, Infinity, { step: p.steps[i]!.id, sentence: op.cue.sentenceId });
  return true;
}

// A proof authored as independent columns has no table geometry. A reason
// belongs to the statement just taught, not the nth statement in the column.
// Keep unmatched rows empty. Never infer a mathematical justification.
function alignProof(p: Program, main: Program) {
  const v = p.boardView!;
  if (v.tables?.length || v.windows?.length) return false;
  const all = ordered(p);
  const start = all.findIndex(({ op }, k) => {
    const reason = all[k + 1]?.op;
    return (
      op.op === 'write' &&
      /^(?:العبارات|العبارة|statements?)$/iu.test(op.text.trim()) &&
      reason?.op === 'write' &&
      /^(?:المبررات|المبرر|reasons?|justifications?)$/iu.test(reason.text.trim()) &&
      reason.cue?.sentenceId === op.cue?.sentenceId
    );
  });
  if (start < 0) return false;
  const first = all[start]!;
  const tail = all.slice(start);
  if (tail.some(({ op }) => !line(op) && !['mark', 'refer', 'laser'].includes(op.op))) return false;
  const lines = tail.flatMap(({ op }) => (line(op) ? [op] : []));
  const [heading, reason] = lines;
  if (!heading || !reason || lines.length < 6 || !lines.some((o) => o.op === 'equation'))
    return false;
  const wide = new Map(
    ordered(main).flatMap(({ op }) => (line(op) ? [[op.id, op.x] as const] : [])),
  );
  const x = (op: Line) => wide.get(op.id) ?? op.x;
  const rtl = x(heading) > x(reason);
  const divider = (x(heading) + x(reason)) / 2;
  const rows: Line[][] = [];
  for (const op of lines) {
    const right = op.op === 'equation' || (rtl ? x(op) > divider : x(op) < divider);
    if (right) rows.push([op]);
    else {
      const row = rows.at(-1);
      if (!row || row.length !== 1 || !op.cue || op.cue.sentenceId !== row[0]?.cue?.sentenceId)
        return false;
      row.push(op);
    }
  }
  if (rows[0]?.[1] !== reason || rows.length > 12) return false;
  // Only repeat an existing definition when the same utterance explicitly
  // applies it to the same identity with different angle labels.
  const identity = (op: Line | undefined) =>
    op?.op === 'equation' &&
    /^m\\angle\d+\+m\\angle\d+=(90|180)\^\\circ$/.exec(op.latex.replace(/\s+/g, ''))?.[1];
  for (const [k, row] of rows.entries()) {
    const prev = rows[k - 1],
      now = row[0]!;
    const why = prev?.[1];
    if (
      row.length !== 1 ||
      !prev ||
      why?.op !== 'write' ||
      !now.cue ||
      !identity(now) ||
      identity(now) !== identity(prev[0]) ||
      why.cue?.sentenceId !== now.cue.sentenceId ||
      !/^تعريف /u.test(why.text)
    )
      continue;
    const entry = tail.find((x) => x.op === now)!;
    const said = entry.step.sentences.find((a) => a.id === now.cue!.sentenceId)?.text;
    if (!said?.includes('تعريف') || !said.includes('ومجموع')) continue;
    const copy = { ...why, id: now.id + '-reason', cue: now.cue };
    entry.step.ops.splice(entry.step.ops.indexOf(now) + 1, 0, copy);
    row.push(copy);
  }

  const top = heading.y - 44;
  if (!page(p, first.i, heading, top)) return false;
  const pitch = Math.min(118, Math.floor((v.height - 24) / rows.length));
  if (pitch < 96) return false;
  for (const [r, pair] of rows.entries()) {
    for (const [col, op] of pair.entries()) {
      const f = col === 1 ? 0.17 : 0.665;
      op.x = Math.round(v.width * (rtl ? f : 1 - f));
      op.y = top + 42 + r * pitch;
      op.anchor = 'middle';
      op.size = Math.min(
        op.size ?? 40,
        Math.round(Math.max(col ? 28 : 26, Math.min(col ? 34 : 38, v.width / (col ? 32 : 30)))),
      );
      if (
        col &&
        op.op === 'write' &&
        op.text.length > 14 &&
        v.width < 1250 &&
        !/[\\\n]/.test(op.text)
      ) {
        const words = op.text.split(' ');
        if (words.length >= 3) {
          const split = Math.ceil(words.length / 2);
          op.text = words.slice(0, split).join(' ') + '\n' + words.slice(split).join(' ');
        }
      }
    }
  }
  v.bottom = Math.max(v.bottom!, top + rows.length * pitch + 18);
  // If the goal was spilling to an empty page, show it with the givens.
  const prior = all.slice(0, start);
  const fig = prior.findLast(({ op }) => picture(op));
  if (fig && picture(fig.op) && fig.op.y + fig.op.h < top && top - fig.op.y < v.height - 45) {
    const k = v.tops.length - 2;
    if (k > 0 && v.tops[k]! > fig.op.y && fig.op.cue) {
      v.tops[k] = Math.max(v.tops[k - 1]! + 1, fig.op.y - 140);
      v.opens![k] = { step: fig.step.id, sentence: fig.op.cue.sentenceId };
    }
  }
  return true;
}

function translate(p: Program, start: number, dx: number, dy: number) {
  const v = p.boardView!;
  const later = new Set<string>();
  for (const s of p.steps.slice(start))
    for (const op of s.ops) {
      if ('id' in op) later.add(op.id);
      Object.assign(op, movePlace({ ...op }, 1, dx, dy));
    }
  for (const table of v.tables ?? []) {
    if (table.cells.some((c) => later.has(c.id) !== later.has(table.id))) return false;
    if (!later.has(table.id)) continue;
    if (table.room || table.repeats?.length) return false;
    for (const col of table.columns) {
      col.left += dx;
      col.top += dy;
    }
  }
  v.bottom! += dy;
  return true;
}

// A simultaneous reference and heading can mirror the whole previous exercise
// over the pen. Keep each equation's own link and cue. Only omit the collective
// preview if every item is immediately copied verbatim from the live board.
function repeatsOpening(p: Program, prior: readonly WhiteboardEpisodeContent[]) {
  const [ref, heading, ...rows] = p.steps[0]?.ops ?? [];
  const links = p.boardLinks?.links;
  if (
    !links ||
    ref?.op !== 'refer' ||
    !ref.cue ||
    heading?.op !== 'write' ||
    heading.cue?.sentenceId !== ref.cue.sentenceId ||
    heading.cue.text !== ref.cue.text ||
    (heading.cue.occurrence ?? 1) !== (ref.cue.occurrence ?? 1) ||
    rows[0]?.cue?.sentenceId !== ref.cue.sentenceId ||
    rows.length < 2 ||
    rows.length !== ref.ids.length ||
    new Set(ref.ids).size !== rows.length ||
    links.some((link) => link.id === heading.id)
  )
    return false;
  const ids = new Set(ref.ids);
  if (
    !rows.every((row, i) => {
      if (row.op !== 'equation' || !row.cue) return false;
      const link = links.find((item) => item.id === row.id && item.version === 1);
      const source = link?.sources[0];
      return (
        link?.sources.length === 1 &&
        !link.span &&
        source?.target.id === ref.ids[i] &&
        Object.keys(source.target).length === 1 &&
        source.versions.length === 1 &&
        source.versions[0] === 0
      );
    })
  )
    return false;
  const boardAt = writerBoardAt(
    prior.map((c) => c.program),
    (id) => ids.has(id),
  );
  return [p.boardView!, ...(p.boardLayouts ?? [])].every((view) => {
    const live = boardAt(view.width);
    return (
      live &&
      rows.every((row, i) => {
        const obj = live.find((item) => item.id === ref.ids[i]);
        return (
          obj &&
          !obj.needsMeasurement &&
          !obj.replacement &&
          !obj.marks?.length &&
          obj.drawing.op === 'equation' &&
          row.op === 'equation' &&
          obj.drawing.latex === row.latex
        );
      })
    );
  });
}

// Only a transient whole-picture box is interchangeable with an unfocused
// pointer. Preserve persistent annotations, part selectors and source links.
function overview(op: WhiteboardOp) {
  return op.op === 'mark' &&
    op.style === 'box' &&
    op.persistence === 'temporary' &&
    !op.to &&
    !op.sourceStep &&
    Object.keys(op.target).length === 1
    ? op.target
    : undefined;
}

function resumeComparison(ops: WhiteboardOp[], aliases: Map<string, string>) {
  const [ref, ...pointers] = ops;
  if (
    ref?.op !== 'refer' ||
    ref.ids.length !== 2 ||
    new Set(ref.ids).size !== 2 ||
    !ref.ids.every((id) => aliases.has(id))
  )
    return false;
  ref.ids = ref.ids.map((id) => aliases.get(id)!);
  for (const op of pointers) {
    const target = overview(op);
    if (target && aliases.has(target.id)) {
      target.id = aliases.get(target.id)!;
      continue;
    }
    if (
      op.op !== 'laser' ||
      op.focus ||
      !aliases.has(op.target) ||
      (op.part && (op.part.id !== op.target || op.part.members))
    )
      break;
    op.target = aliases.get(op.target)!;
    if (op.part) op.part.id = op.target;
  }
  return true;
}

// A stand-alone comparison refers to two already taught objects. Only use
// their own drawings, or the single unambiguous illustration of each step.
function comparison(p: Program) {
  const v = p.boardView!;
  if (v.windows?.length) return false;
  for (const [i, step] of p.steps.entries()) {
    const ref = step.ops.at(-1);
    if (ref?.op !== 'refer' || ref.ids.length !== 2 || !ref.cue) continue;
    const earlier = p.steps.slice(0, i + 1);
    if (
      step.ops.length > 1 &&
      !ref.ids.every((id) => earlier.some((s) => s.ops.some((o) => picture(o) && o.id === id)))
    )
      continue;
    const pair = ref.ids.map((id) => {
      const from = earlier.filter((s) => s.ops.some((o) => 'id' in o && o.id === id));
      if (from.length !== 1) return;
      const pics = from[0]!.ops.filter(picture);
      return pics.find((o) => o.id === id) ?? (pics.length === 1 ? pics[0] : undefined);
    });
    const [a, b] = pair;
    if (!a || !b || a.src === b.src) continue;
    const resume = p.steps[i + 1]?.ops ?? [];
    // A second pass must never create a comparison of comparison copies.
    // Resolve existing aliases only from this exact pair, never by URL alone.
    if (
      step.ops.at(-3) === a &&
      step.ops.at(-2) === b &&
      a.id.endsWith('-comparison') &&
      b.id.endsWith('-comparison')
    ) {
      const aliases = new Map<string, string>();
      for (const pic of [a, b]) {
        const originals = earlier
          .flatMap((s) => s.ops)
          .filter(picture)
          .filter(
            (o) => o.id + '-comparison' === pic.id && o.src === pic.src && !o.crop && !pic.crop,
          );
        if (originals.length === 1) aliases.set(originals[0]!.id, pic.id);
      }
      if (aliases.size === 2 && resumeComparison(resume, aliases)) return true;
      continue;
    }
    const next = p.steps.findIndex((s, j) => j > i && s.ops.some((o) => 'y' in o));
    if (next < 0) continue;
    const first = p.steps[next]!.ops.find((o) => 'y' in o);
    if (!first || !('y' in first) || !first.cue) continue;
    const y = first.y;
    const top = y - 32;
    const gap = v.height + 32;
    const old = v.tops.map((t, k) => ({ t, open: v.opens![k]! })).filter((e) => e.t > y + 12);
    if (!page(p, i, ref, top) || !translate(p, next, 0, gap)) return false;
    v.tops.push(top + gap, ...old.map((e) => e.t + gap));
    v.opens!.push(
      { step: p.steps[next]!.id, sentence: first.cue.sentenceId },
      ...old.map((e) => e.open),
    );
    const copies = [a, b].map((pic, k) => {
      const scale = Math.min((v.width * 0.437) / pic.w, (v.height - 118) / pic.h, 1.32);
      const w = pic.w * scale,
        h = pic.h * scale;
      const right = p.lang.startsWith('ar') ? k === 0 : k === 1;
      return {
        ...pic,
        id: pic.id + '-comparison',
        cue: ref.cue,
        x: v.width * (right ? 0.74 : 0.26) - w / 2,
        y: top + (v.height - h) / 2,
        w,
        h,
      };
    });
    if (copies.some((o) => o.w < 155 || o.h < 90)) return false;
    step.ops.splice(step.ops.length - 1, 0, ...copies);
    ref.ids = copies.map((o) => o.id);
    resumeComparison(resume, new Map([a, b].map((pic, k) => [pic.id, copies[k]!.id])));
    return true;
  }
  return false;
}

// A solution may start just after a whole-figure cue. Reuse only a
// unique, already introduced source. An intervening diagram in a proof
// is not the one requested by the final explicit reference.
function carrySolutionFigure(p: Program, main: Program) {
  const v = p.boardView!;
  if (p.boardRevision !== 2 || v.windows?.length) return false;
  const seen = new Map<string, Picture>();
  for (const [i, step] of p.steps.entries()) {
    const lead = step.ops[0];
    const prior = p.steps[i - 1]?.ops;
    if (step.ops.some(picture)) {
      for (const op of step.ops) if (picture(op)) seen.set(op.id, op);
      continue;
    }
    if (!lead?.cue || !prior?.length || !seen.size) continue;
    const table = lead.op === 'rect' && v.tables?.some((t) => t.id === lead.id);
    const ref = prior.at(-1)!;
    let source: Picture | undefined;
    if (table && ref.op === 'refer') {
      const figures = ref.ids.flatMap((id) => seen.get(id) ?? []);
      if (figures.length === 1) source = figures[0];
    } else if (
      lead.op === 'equation' &&
      ref.op === 'write' &&
      ref.groupId &&
      ref.groupId === lead.groupId
    ) {
      // On the first layout pass a whole-image pointer is still a laser.
      // Its temporary box is only created after the layout changes below.
      const pointer = prior.at(-2) ?? ref;
      const target =
        p.penGestures &&
        pointer.op === 'laser' &&
        !pointer.focus &&
        (!pointer.part ||
          (pointer.part.id === pointer.target && Object.keys(pointer.part).length === 1))
          ? { id: pointer.target }
          : overview(pointer);
      if (
        target &&
        p.boardLinks?.links.some(
          (link) =>
            link.id === ref.id &&
            link.sources.length === 1 &&
            link.sources[0]?.target.id === target.id &&
            Object.keys(link.sources[0].target).length === 1,
        )
      )
        source = seen.get(target.id);
    }
    if (!source || (lead.op !== 'rect' && lead.op !== 'equation')) continue;
    const tail = p.steps.slice(i).flatMap((s) => s.ops);
    if (tail.some((o) => picture(o) || unsafe(o))) continue;
    // Make the structural decision once, across all sizes. A width that
    // already fits must receive the same new operation at the same cue.
    const id = source.id;
    // Only retarget direct, single-object gestures. Composite marks and
    // regional approvals are tied to the original object's geometry.
    if (
      tail.some((op) => {
        if (op.op === 'laser' && op.target === id && op.part?.members) return true;
        if (op.op !== 'mark' || overview(op)?.id === id) return false;
        const targets =
          op.style === 'brace'
            ? op.targets
            : op.style === 'distribution'
              ? [op.target, ...op.destinations]
              : [op.target, op.to];
        return targets.some((target) => target?.id === id || target?.members?.includes(id));
      })
    )
      continue;
    const needsCopy = [main.boardView!, ...(main.boardLayouts ?? [])].some((size) => {
      const placed = whiteboardProgramAt(main, size.width);
      const original = placed.steps
        .slice(0, i)
        .flatMap((s) => s.ops)
        .find((o): o is Picture => picture(o) && o.id === id);
      return original && size.bottom! - original.y > size.height - 32;
    });
    if (!needsCopy) continue;
    const room = v.height - (v.bottom! - lead.y) - 88;
    const scale = Math.min(1, room / source.h, (v.width - 88) / source.w);
    const h = source.h * scale,
      w = source.w * scale;
    if (w < 146 || h < 96 || lead.y <= source.y + source.h) continue;
    const top = lead.y - 32;
    const copy = {
      ...source,
      id: id + '-recap-' + p.episodeId,
      cue: lead.cue,
      x: (v.width - w) / 2,
      y: lead.y,
      w,
      h,
    };
    if (!page(p, i, lead, top) || !translate(p, i, 0, Math.ceil(h) + 32)) return false;
    for (const op of tail) {
      const target = overview(op);
      if (target?.id === id) target.id = copy.id;
      if ((op.op === 'laser' || op.op === 'spotlight') && op.target === id) {
        op.target = copy.id;
        if (op.op === 'laser' && op.part) op.part.id = copy.id;
      }
      if (op.op === 'refer') op.ids = op.ids.map((key) => (key === id ? copy.id : key));
    }
    step.ops.unshift(copy);
    return true;
  }
  return false;
}

// Reuse an already-visible authorized picture only when the solution points
// back to it. The copy keeps the same crop and all normalized target areas.
function keepDiagram(p: Program, context: Map<string, Picture>) {
  const v = p.boardView!;
  if (v.windows?.length) return false;
  const earlier = new Map(context);
  for (const [i, step] of p.steps.entries()) {
    const laser = step.ops.find((o) => o.op === 'laser' && earlier.has(o.target));
    const source = laser?.op === 'laser' ? earlier.get(laser.target) : undefined;
    for (const o of step.ops) if (picture(o)) earlier.set(o.id, o);
    if (!source || !laser?.cue || step.ops.some(picture)) continue;
    const start = step.ops.find((o) => 'y' in o);
    const table = v.tables?.find((t) => start && 'id' in start && start.id === t.id);
    if (!start || !('y' in start) || (!table && start.op !== 'equation')) continue;
    const tail = p.steps.slice(i).flatMap((s) => s.ops);
    if (
      tail.some(
        (o) =>
          picture(o) ||
          unsafe(o) ||
          (o.op === 'laser' && earlier.has(o.target) && o.target !== source.id),
      )
    )
      continue;
    const y = start.y;
    const height = v.bottom! - y;
    if (y - source.y + height < v.height - 60 || height <= 0 || height > v.height - 55) continue;
    const top = y - 32;
    const side = v.width >= 1400;
    const room = side ? v.height - 105 : v.height - 80 - height;
    const size = Math.min(
      room / source.h,
      (side ? v.width * 0.3 : v.width * 0.65) / source.w,
      1.12,
    );
    const w = source.w * size,
      h = source.h * size;
    if (w < 146 || h < 96) continue;
    const dx = side ? Math.round(w / 2 + 18) : 0;
    const dy = side ? 0 : Math.ceil(h + 32);
    const id = source.id + '-recap-' + p.episodeId;
    const at = step.ops.findIndex(
      (o) =>
        o === laser ||
        overview(o)?.id === source.id ||
        (o.op === 'refer' && o.ids.includes(source.id)),
    );
    if (at < 0 || step.ops.indexOf(start) < at) continue;
    const lead = step.ops[at]!;
    if (!lead.cue) continue;
    const copy = {
      ...source,
      id,
      cue: lead.cue,
      w,
      h,
      x: side ? 44 : (v.width - w) / 2,
      y: top + (side ? (v.height - h) / 2 : 23),
    };
    if (!page(p, i, lead, top) || !translate(p, i, dx, dy)) return false;
    for (const op of tail) {
      if (op.op === 'laser' && op.target === source.id) {
        op.target = id;
        if (op.part?.id === source.id) op.part.id = id;
      }
      const target = overview(op);
      if (target?.id === source.id) target.id = id;
      if (op.op === 'refer' && op.ids.includes(source.id))
        op.ids = op.ids.map((key) => (key === source.id ? id : key));
    }
    step.ops.splice(at, 0, copy);
    return copy;
  }
  return false;
}

// The recap moves an entire solution towards the far edge. The checker treats
// clipped text as advisory, so use its actual ink before accepting that shift.
// Only the wide layout moves horizontally. Keep every narrower placement intact.
function fitRecapNotes(content: WhiteboardEpisodeContent, image: Picture) {
  const p = content.program;
  const view = p.boardView!;
  if (view.tables?.length || view.windows?.length) return;
  const all = ordered(p);
  const start = all.findIndex(({ op }) => picture(op) && op.id === image.id);
  if (start < 0) return;
  const tail = all.slice(start + 1);
  if (tail.some(({ op }) => !line(op) && !['mark', 'refer', 'laser', 'transform'].includes(op.op)))
    return;
  const lines = tail.flatMap(({ op, i, j }) => {
    if (!line(op) || !boardMeasurement(op)) return [];
    const box = layoutBox(op);
    return box ? [{ op, i, j, box }] : [];
  });
  if (lines.length !== tail.filter(({ op }) => line(op)).length) return;
  const right = Math.max(...lines.map(({ box }) => box.x + box.width));
  if (right <= view.width) return;
  const copy = structuredClone(content);
  const board = copy.program;
  const left = image.x + image.w + 32;
  const edge = view.width - 44;
  const shift = Math.ceil(right - edge);
  // Keep rows together when there is still room beside the picture.
  if (lines.every(({ box }) => box.x - shift >= left)) {
    for (const { i, j } of lines) {
      const row = board.steps[i]!.ops[j]!;
      if (line(row)) row.x -= shift;
    }
    return copy;
  }
  // Otherwise break only the measured side note on the same equation row.
  // Move the subsequent rows as a unit without changing cues, size or text.
  let dy = 0;
  for (const [k, { op, i, j, box }] of lines.entries()) {
    const row = board.steps[i]!.ops[j]!;
    if (!line(row)) return;
    row.y += dy;
    if (box.x + box.width <= view.width) continue;
    const above = lines[k - 1];
    if (
      op.op !== 'write' ||
      above?.op.op !== 'equation' ||
      above.i !== i ||
      !op.groupId ||
      op.groupId !== above.op.groupId ||
      box.x < above.box.x + above.box.width ||
      box.y >= above.box.y + above.box.height ||
      box.y + box.height <= above.box.y ||
      box.width > edge - left
    )
      return;
    const nextY = Math.ceil(above.box.y + above.box.height + 32);
    row.x += Math.round((left + edge - box.width) / 2 - box.x);
    row.y = nextY + dy;
    dy += nextY - box.y;
  }
  const v = board.boardView!;
  v.bottom! += dy;
  if (v.bottom! <= v.tops.at(-1)! + v.height - 24) return copy;
}

// When a question just overflows a page, recover space from its picture
// proportionally instead of panning away from it during the question.
function fitQuestion(p: Program) {
  const v = p.boardView!;
  const ops = p.steps.flatMap((s) => s.ops);
  const pics = ops.filter(picture);
  const pic = pics[0];
  if (
    !pic ||
    pics.length !== 1 ||
    !ops.some((o) => o.op === 'laser' && o.target === pic.id) ||
    !ops.every((o) => line(o) || picture(o) || ['laser', 'refer', 'mark'].includes(o.op))
  )
    return false;
  const overflow = v.bottom! - v.tops[0]! - v.height;
  if (overflow <= 0) return true;
  const dy = Math.ceil(overflow + 22);
  if (dy > pic.h * 0.32 || pic.h - dy < 175) return false;
  const below = ops.slice(ops.indexOf(pic) + 1).filter(line);
  if (!below.length || below.some((o) => o.y < pic.y + pic.h - 1)) return false;
  const w = (pic.w * (pic.h - dy)) / pic.h;
  pic.x += (pic.w - w) / 2;
  pic.w = w;
  pic.h -= dy;
  for (const o of below) o.y -= dy;
  v.bottom! -= dy;
  v.tops.splice(1);
  v.opens!.splice(1);
  return true;
}

function atAllWidths(
  content: WhiteboardEpisodeContent,
  change: (p: Program, main: Program) => boolean,
) {
  const program = content.program;
  const main = whiteboardProgramAt(structuredClone(program));
  if (!change(main, program)) return;
  main.boardLayouts = [];
  for (const layout of program.boardLayouts ?? []) {
    const other = whiteboardProgramAt(structuredClone(program), layout.width);
    other.boardView!.opens = structuredClone(layout.opens);
    if (!change(other, program)) return null;
    const { width, height, tops, opens, bottom, windows, tables } = other.boardView!;
    const twin = boardLayoutFrom(main, other, {
      width,
      height,
      tops,
      opens,
      bottom,
      ...(windows && { windows }),
      ...(tables && { tables }),
    });
    if (!twin || !whiteboardLayoutWhole(twin, main.steps)) return null;
    main.boardLayouts.push(twin);
  }
  if (!program.boardLayouts) delete main.boardLayouts;
  const next = { ...content, program: main };
  return isWhiteboardEpisodeContent(next) ? next : null;
}

export async function improveMathBoard(
  original: WhiteboardEpisodeContent,
  prior: readonly WhiteboardEpisodeContent[],
  approved: ReadonlySet<string> = new Set(),
  evidence: readonly { id: string; src: string }[] = [],
) {
  const warnings = new Set<TeacherCode>();
  const p = original.program;
  if (
    !p.boardView ||
    !p.boardView.bottom ||
    !p.boardView.opens ||
    p.boardLayouts?.some((l) => !l.opens || !l.bottom || !whiteboardLayoutWhole(l, p.steps))
  )
    return;
  let content = original;
  let recap: Picture | undefined;
  const ops = p.steps.flatMap((s) => s.ops);
  if (ops.some((o) => o.op === 'image' && o.crop) || (await diagramTouchesEdge(p, evidence)))
    warnings.add('WB_REVIEW_DIAGRAM_CROP');
  if (!ops.some(unsafe)) {
    const context = new Map<string, Picture>();
    const wanted = new Set(ops.flatMap((o) => (o.op === 'laser' ? [o.target] : [])));
    for (const prev of wanted.size && approved.size ? prior : [])
      for (const step of prev.program.steps)
        for (const op of step.ops) {
          if (unsafe(op)) context.clear();
          if (picture(op) && approved.has(op.src) && wanted.has(op.id)) context.set(op.id, op);
        }
    const changes: ((board: Program, main: Program) => boolean)[] = [];
    if (repeatsOpening(p, prior))
      changes.push((board) => {
        board.steps[0]!.ops.shift();
        return true;
      });
    if (
      ops.some(
        (o) => o.op === 'write' && /^(?:العبارات|العبارة|statements?)$/iu.test(o.text.trim()),
      )
    )
      changes.push(alignProof);
    if (ops.some((o) => o.op === 'laser' && o.part?.members)) changes.push(focusSplitAngle);
    if (ops.some(picture)) {
      if (p.boardView.tops.length > 1) changes.push(fitQuestion);
      changes.push(comparison);
      if (p.boardRevision === 2) changes.push(carrySolutionFigure);
    }
    if (wanted.size && (context.size || ops.some(picture)))
      changes.push((board) => {
        const copy = keepDiagram(board, context);
        if (copy && board.boardView!.width >= 1400) recap = copy;
        return !!copy;
      });
    for (const change of changes) {
      const next = atAllWidths(content, change);
      if (next) content = next;
      else if (next === null) warnings.add('WB_REVIEW_BOARD_LAYOUT');
    }
  }
  const framed = structuredClone(content);
  if (frameUnlocatedLasers(framed.program) && isWhiteboardEpisodeContent(framed)) {
    warnings.add('WB_REVIEW_DIAGRAM_FOCUS');
    content = framed;
  }
  if (content !== original) {
    const checked = await checkMeasuredEpisode(content, prior);
    if (checked.verdict !== 'fail') {
      if (
        recap &&
        checked.findings.some((f) => f.code === WHITEBOARD_CHECKER_CODES.OUT_OF_BOUNDS)
      ) {
        const fitted = fitRecapNotes(content, recap);
        if (fitted && isWhiteboardEpisodeContent(fitted)) {
          try {
            const retry = await checkMeasuredEpisode(fitted, prior);
            if (retry.verdict === 'pass' && !retry.findings.length)
              return { content: fitted, warnings, checked: retry };
          } catch {
            // Optional layout recovery must not invalidate an already checked board.
          }
        }
      }
      return { content, warnings, checked };
    }
    warnings.add('WB_REVIEW_BOARD_LAYOUT');
  }
  return { content: original, warnings };
}
