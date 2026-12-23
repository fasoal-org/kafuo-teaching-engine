import { SVGPathData } from 'svg-pathdata';
import {
  walkWhiteboardContent,
  whiteboardContentTarget,
  whiteboardMarkSelectors,
  whiteboardSelectorPlaces,
  whiteboardTargetIds,
  whiteboardWrittenText,
  WHITEBOARD_PLACE_FIELDS,
  type WhiteboardMarkTarget,
  type WhiteboardOp,
  type WhiteboardOpPlace,
  type WhiteboardProgram,
  type WhiteboardTextRange,
} from '@openmaic/dsl';

type Row = Record<string, unknown>;
const POSITIONS = new Set(['x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy']);
/** They change how ink looks, never how much room it takes. */
const LOOKS = new Set(['color', 'fill', 'underline', 'dash', 'arrow']);
const WORDS = ['latex', 'text', 'rows'];

/** The fields a correction changed. */
export const changedFields = (old: object, now: object): string[] =>
  Object.keys({ ...old, ...now }).filter(
    (key) => JSON.stringify((old as Row)[key]) !== JSON.stringify((now as Row)[key]),
  );
/** Whether a correction changes only how the ink looks. */
export const onlyLooks = (old: object, now: object): boolean =>
  changedFields(old, now).every((key) => LOOKS.has(key));
/** Whether a correction changes what is written. */
export const changesWords = (old: object, now: object): boolean =>
  changedFields(old, now).some((key) => WORDS.includes(key));

/** What a player uses for a size, a pen or a move that is not stored. */
function valueOf(op: Row, key: string): number | undefined {
  if (typeof op[key] === 'number') return op[key];
  if (key === 'size') return op.op === 'table' ? 32 : 40;
  if (key === 'width') return 5;
  return key === 'dx' || key === 'dy' ? 0 : undefined;
}

/** Two neighbours change places in time. On every board each keeps its own place. */
export function swapBoardPlaces(
  program: WhiteboardProgram,
  stepId: string,
  a: number,
  b: number,
): WhiteboardProgram {
  if (!program.boardLayouts) return program;
  return {
    ...program,
    boardLayouts: program.boardLayouts.map((layout) => {
      const places = [...layout.steps[stepId]!];
      [places[a], places[b]] = [places[b]!, places[a]!];
      return { ...layout, steps: { ...layout.steps, [stepId]: places } };
    }),
  };
}

/**
 * Where an unchanged part stands after a correction. Null when the correction touches it, and
 * when the same new text can be read in two ways: a term added beside an equal one does not
 * say which of the two is the old one.
 */
function correctedRange(
  { start, end }: WhiteboardTextRange,
  before: string,
  after: string,
): WhiteboardTextRange | null {
  const shortest = Math.min(before.length, after.length);
  let head = 0;
  while (head < shortest && before[head] === after[head]) head++;
  let tail = 0;
  while (tail < shortest && before.at(-1 - tail) === after.at(-1 - tail)) tail++;
  const moved = (kept: number, rest: number) =>
    end <= kept ? 0 : start >= before.length - rest ? after.length - before.length : null;
  const by = moved(head, Math.min(tail, shortest - head));
  return by !== null && by === moved(Math.min(head, shortest - tail), tail)
    ? { start: start + by, end: end + by }
    : null;
}

/** The same authored part in the corrected content, or null when that is not certain. */
function correctedTarget(
  target: WhiteboardMarkTarget,
  old: WhiteboardOp,
  now: WhiteboardOp,
): WhiteboardMarkTarget | null {
  if (old.op === 'table' && now.op === 'table') {
    const shape = ({ rows }: { rows: string[][] }) => rows.map((row) => row.length).join();
    const cell = target.row !== undefined || target.column !== undefined;
    if ((cell || target.text !== undefined) && shape(old) !== shape(now)) return null;
  }
  const before = whiteboardSelectorPlaces(old, target);
  if (!before) return target;
  const range = target.members && target.members.length > 1 ? undefined : before;
  const part = range?.[(target.occurrence ?? 1) - 1];
  const next =
    part && correctedRange(part, whiteboardWrittenText(old)!, whiteboardWrittenText(now) ?? '');
  const after = whiteboardSelectorPlaces(now, target) ?? [];
  const index = after.findIndex(({ start, end }) => start === next?.start && end === next.end);
  if (index < 0) return null;
  return after.length === 1 && target.occurrence === undefined
    ? target
    : { ...target, occurrence: index + 1 };
}

/**
 * The stored origins, colours and marks of a board after other words in one operation. Each
 * keeps the exact part its author named. Null when one of them would name something else.
 */
export function carryBoardReferences(
  after: WhiteboardProgram,
  stepId: string,
  opIndex: number,
  old: WhiteboardOp,
  now: WhiteboardOp,
): WhiteboardProgram | null {
  let own: { id: string; version: number } | undefined;
  let refused = false;
  const live = new Map<string, number>();
  const versionAt = new Map<WhiteboardOp, ReadonlyMap<string, number>>();
  walkWhiteboardContent(after.steps, (item) => {
    if (after.steps[item.stepIndex]!.id === stepId && item.opIndex === opIndex) own = item;
    versionAt.set(item.op, new Map([[item.id, item.version]]));
  });
  if (!own) return after;
  const { id, version } = own;
  const corrected = <T extends WhiteboardMarkTarget>(target: T, at: number | undefined): T => {
    if (at !== version) return target;
    const next = correctedTarget(target, old, now);
    refused ||= !next;
    return (next ?? target) as T;
  };
  const at = (target: WhiteboardMarkTarget, versions: readonly (number | undefined)[]) =>
    versions[whiteboardTargetIds(target).indexOf(id)];

  const links = after.boardLinks?.links.map((link) => {
    const next = {
      ...link,
      sources: link.sources.map((source) => ({
        ...source,
        target: corrected(source.target, at(source.target, source.versions)),
      })),
    };
    if (!link.span || link.id !== id || link.version !== version) return next;
    // Only the appended end of this version is new. The line before it belongs to the version
    // before, which this correction does not change.
    const { start } = link.span;
    const [from, to] = [whiteboardWrittenText(old) ?? '', whiteboardWrittenText(now) ?? ''];
    refused ||= !to.startsWith(from.slice(0, start)) || to.length <= start;
    return { ...next, span: { start, end: to.length } };
  });
  const steps = after.steps.map((step) => ({
    ...step,
    ops: step.ops.map((op): WhiteboardOp => {
      for (const [key, value] of versionAt.get(op) ?? []) live.set(key, value);
      const seen = (target: WhiteboardMarkTarget) =>
        corrected(
          target,
          at(
            target,
            whiteboardTargetIds(target).map((key) => live.get(key)),
          ),
        );
      if (op.op === 'laser' && op.part) {
        const part = seen(op.part);
        return part === op.part ? op : { ...op, part };
      }
      if (op.op !== 'mark' || whiteboardMarkSelectors(op).every((t) => seen(t) === t)) return op;
      if (op.style === 'brace') return { ...op, targets: op.targets.map(seen) };
      if (op.style === 'distribution')
        return { ...op, target: seen(op.target), destinations: op.destinations.map(seen) };
      return { ...op, target: seen(op.target), ...(op.to && { to: seen(op.to) }) };
    }),
  }));
  const tones = after.boardView?.tones.map((tone) =>
    tone.part && tone.id === id ? { ...tone, part: corrected(tone.part, tone.version) } : tone,
  );
  if (refused) return null;
  return {
    ...after,
    steps,
    ...(links && { boardLinks: { ...after.boardLinks!, links } }),
    ...(tones && { boardView: { ...after.boardView!, tones } }),
  };
}

/** Break new words into lines about as long as the ones that were measured there. */
function rewrapped(text: string, before: string): string {
  const old = before.split('\n');
  const limit = Math.max(...old.map((row) => row.length));
  const rows: string[] = [];
  for (const word of text.replace(/\s+/gu, ' ').trim().split(' ')) {
    const joined = rows.length ? rows.at(-1) + ' ' + word : word;
    if (rows.length && joined.length <= limit) rows[rows.length - 1] = joined;
    else rows.push(word);
  }
  return rows.join('\n');
}

/** A drawn path on another width: the same change of form as the first one has there. */
function carriedPath(place: string, old: string, now: string): string {
  const box = (d: string) => {
    const { minX, minY, maxX, maxY } = new SVGPathData(d).getBounds();
    return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
  };
  const [from, to] = [box(old), box(place)];
  const scale = from.w > from.h ? to.w / from.w : to.h / from.h;
  if (!Number.isFinite(scale) || scale <= 0) return place;
  return new SVGPathData(now)
    .matrix(scale, 0, 0, scale, to.x - from.x * scale, to.y - from.y * scale)
    .encode()
    .replaceAll('z', 'Z');
}

/**
 * The place of one corrected operation on another width. A move follows in proportion, and so
 * does a new size. New words break as the old ones did there: only a measurement can say how
 * they really fit.
 */
export function carriedPlace(
  place: WhiteboardOpPlace,
  before: object,
  after: object,
  ratio: number,
): WhiteboardOpPlace {
  const [old, now] = [before as Row, after as Row];
  const next = { ...place };
  for (const key of changedFields(old, now)) {
    if (!WHITEBOARD_PLACE_FIELDS.has(key)) continue;
    if (key === 'text')
      next.text = rewrapped(String(now.text ?? ''), String(place.text ?? old.text ?? ''));
    else if (key === 'd')
      next.d = carriedPath(String(place.d ?? old.d), String(old.d), String(now.d));
    else if (typeof now[key] !== 'number') delete next[key];
    else {
      const [from, to] = [valueOf(old, key) ?? 0, now[key]];
      const at = valueOf({ ...old, ...place }, key) ?? 0;
      next[key] =
        POSITIONS.has(key) || !from
          ? at + Math.round((to - from) * ratio)
          : Math.round(((at * to) / from) * 100) / 100;
    }
  }
  return next;
}

/** The operation of a program at one place. */
export const operationAt = (
  program: Pick<WhiteboardProgram, 'steps'>,
  stepId: string,
  opIndex: number,
): WhiteboardOp | undefined => program.steps.find(({ id }) => id === stepId)?.ops[opIndex];

/**
 * A manual correction of one operation, shown on the rest of a measured board while it is a
 * draft. The server measures it, and gives it its real room, when it is saved. Null when an
 * origin, a colour or a mark could then name another part than its author meant.
 */
export function carryBoardEdit(
  before: WhiteboardProgram,
  after: WhiteboardProgram,
  stepId: string,
  opIndex: number,
): WhiteboardProgram | null {
  if (!before.boardView && !before.boardLinks) return after;
  const old = operationAt(before, stepId, opIndex)!;
  const now = operationAt(after, stepId, opIndex)!;
  if (onlyLooks(old, now)) return after;
  const program = changesWords(old, now)
    ? carryBoardReferences(after, stepId, opIndex, old, now)
    : after;
  const view = before.boardView;
  if (!program || !view || !program.boardLayouts) return program;
  return {
    ...program,
    boardLayouts: program.boardLayouts.map((layout) => {
      const places = [...layout.steps[stepId]!];
      const place = places[opIndex];
      if (!place) return layout;
      places[opIndex] = carriedPlace(place, old, now, layout.width / view.width);
      return { ...layout, steps: { ...layout.steps, [stepId]: places } };
    }),
  };
}

/** What stands on the board under each id when an episode is over. */
function finalContent(program: Pick<WhiteboardProgram, 'steps'>): Map<string, WhiteboardOp> {
  const live = new Map<string, WhiteboardOp>();
  for (const { ops } of program.steps)
    for (const op of ops) {
      if (op.op === 'erase') {
        if ('all' in op) live.clear();
        else if ('ids' in op) for (const id of op.ids) live.delete(id);
        continue;
      }
      const id = whiteboardContentTarget(op);
      if (id !== undefined) live.set(id, op);
    }
  return live;
}

/**
 * The first place in a later episode whose link, mark, pointer or longer line would no longer
 * name exactly the part of this board that its author named. A correction changes one episode,
 * so a later one can never be made to fit it.
 */
export function laterReferenceLost(
  before: Pick<WhiteboardProgram, 'steps'>,
  after: Pick<WhiteboardProgram, 'steps'>,
  later: readonly Pick<WhiteboardProgram, 'steps' | 'boardLinks'>[],
): { episode: number; stepId: string; opIndex: number } | null {
  const now = finalContent(after);
  const changed = new Map<string, { old: WhiteboardOp; now: WhiteboardOp | undefined }>();
  for (const [id, old] of finalContent(before)) {
    const next = now.get(id);
    if (!next || next.op !== old.op || whiteboardWrittenText(next) !== whiteboardWrittenText(old))
      changed.set(id, { old, now: next });
  }
  const kept = (target: WhiteboardMarkTarget, earlier: (id: string, i: number) => boolean) =>
    whiteboardTargetIds(target).every((id, i) => {
      const edit = earlier(id, i) ? changed.get(id) : undefined;
      if (!edit) return true;
      const next = edit.now && correctedTarget(target, edit.old, edit.now);
      return !!next && JSON.stringify(next) === JSON.stringify(target);
    });
  for (const [episode, { steps, boardLinks }] of later.entries()) {
    const versions = new Map<string, number>();
    for (const { id: stepId, ops } of steps)
      for (const [opIndex, op] of ops.entries()) {
        const lost = { episode, stepId, opIndex };
        const seen =
          op.op === 'mark' ? whiteboardMarkSelectors(op) : op.op === 'laser' ? [op.part] : [];
        if (seen.some((target) => target && !kept(target, () => true))) return lost;
        if (op.op === 'erase') {
          if ('all' in op) changed.clear();
          else if ('ids' in op) for (const id of op.ids) changed.delete(id);
          continue;
        }
        const id = whiteboardContentTarget(op);
        if (id === undefined) continue;
        const version = (versions.get(id) ?? 0) + 1;
        versions.set(id, version);
        const link = boardLinks?.links.find((item) => item.id === id && item.version === version);
        const cited = link?.sources.every(({ target, versions: at }) =>
          kept(target, (_, i) => at[i] === 0),
        );
        if (cited === false) return lost;
        const edit = changed.get(id);
        // A line that goes on from the corrected one writes its old words again.
        if (edit && op.op === 'transform') {
          const [old, next, whole] = [edit.old, edit.now, op].map(
            (item) => (item && whiteboardWrittenText(item)) ?? '',
          ) as [string, string, string];
          if (old && whole.startsWith(old) && !(next && whole.startsWith(next))) return lost;
        }
        changed.delete(id);
      }
  }
  return null;
}
