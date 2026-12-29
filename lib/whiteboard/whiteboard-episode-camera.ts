import {
  advanceTeachingView,
  BOARD_BASE,
  whiteboardEpisodeGeometryAt,
  whiteboardEpisodeTeachingTarget,
  whiteboardMarkSelectors,
  whiteboardTargetIds,
  whiteboardContentTarget,
  type TeachingTarget,
  type WhiteboardCue,
  type WhiteboardEpisodeMeasuredBox,
  type WhiteboardEpisodeOpPosition,
  type WhiteboardMarkTarget,
  type WhiteboardOp,
  type WhiteboardProgram,
} from '@openmaic/dsl';
import {
  WHITEBOARD_BRIDGE_MAX_OPS,
  whiteboardHostMessage,
  type WhiteboardBridgeEpisode,
  type WhiteboardBridgeTimelineEntry,
  type WhiteboardHostMessage,
  type WhiteboardRuntimeMessage,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';

import {
  unionHoldSpan,
  whiteboardHoldTarget,
  type WhiteboardHoldDock,
  type WhiteboardHoldSpan,
} from '@/lib/playback/whiteboard-hold-card';

const SVG_SCALE = 1600 / BOARD_BASE.width;
export const WHITEBOARD_EPISODE_VIEW_HEIGHT = BOARD_BASE.height * SVG_SCALE;
const VIEW_ACK_TIMEOUT_MS = 350;

export interface WhiteboardEpisodeCameraFrame {
  /** The cue for which the host requested these live renderer measurements. */
  position: WhiteboardEpisodeOpPosition;
  boxes: readonly WhiteboardEpisodeMeasuredBox[];
  phase?: 'before' | 'after';
  targetBoxes?: readonly WhiteboardEpisodeMeasuredBox[];
}

export interface WhiteboardEpisodeCameraCueTarget {
  cue?: WhiteboardCue;
  target: TeachingTarget;
  orderedTargets?: readonly TeachingTarget[];
  /** Enhanced runtime uses exact live target geometry and avoids gratuitous moves. */
  enhanced?: boolean;
  /** Guided boards keep the active work in a comfortable vertical band. */
  guided?: boolean;
  /** Only measured, live ink from the connected group and current/related step. */
  guidedContext?: readonly TeachingTarget['box'][];
  /** Measured lines the top edge should avoid bisecting during a pan. */
  liveInk?: readonly TeachingTarget['box'][];
  /** Saved page origins from the current and earlier delivered episodes. */
  guidedViewTops?: readonly number[];
  /** Safe view starts of a measured board. A view stays while its work is still in it. */
  boardTops?: readonly number[];
  /** First safe page of this episode, after any earlier work. */
  episodeTop?: number;
}

/** Resolve an authored cue against its own frame for the existing Camera to follow. */
export function resolveWhiteboardEpisodeCameraCue(
  programs: readonly WhiteboardProgram[],
  position: WhiteboardEpisodeOpPosition,
  frame: WhiteboardEpisodeCameraFrame,
): WhiteboardEpisodeCameraCueTarget | null {
  if (
    frame.position.episodeId !== position.episodeId ||
    frame.position.stepId !== position.stepId ||
    frame.position.opIndex !== position.opIndex
  ) {
    return null;
  }

  const geometry = whiteboardEpisodeGeometryAt(programs, position, frame.boxes);
  if (!geometry) return null;
  const op = geometry.op;
  const semantic =
    op.op === 'mark'
      ? whiteboardMarkSelectors(op)
      : op.op === 'laser' && op.part
        ? [op.part]
        : null;
  let target: TeachingTarget | null;
  if (semantic) {
    if (frame.phase !== 'before' || !frame.targetBoxes?.length) return null;
    const ids = [...new Set(semantic.flatMap((value) => value.members ?? [value.id]))];
    if (ids.some((id) => !geometry.objects.has(id))) return null;
    const measured = frame.targetBoxes.map(({ x, y, w, h }) => ({ x, y, width: w, height: h }));
    if (
      measured.some(
        (box) =>
          ![box.x, box.y, box.width, box.height].every(Number.isFinite) ||
          box.width < 0 ||
          box.height < 0,
      )
    )
      return null;
    const box = union(measured);
    if (!box) return null;
    target = { elementIds: ids, box };
  } else {
    if (frame.phase === 'before') return null;
    target = whiteboardEpisodeTeachingTarget(geometry);
  }
  if (!target) return null;
  const program = programs.find(({ episodeId }) => episodeId === position.episodeId);
  const guided = program?.guidedBoard === true;
  let guidedContext: Box[] | undefined;
  if (frame.phase) {
    const named = target.elementIds
      .map((id) => geometry.objects.get(id))
      .filter((object) => object !== undefined);
    const groups = new Set(named.map(({ groupId }) => groupId).filter(Boolean));
    const contextBoxes = [...geometry.objects.values()]
      .filter(({ groupId }) => groupId !== undefined && groups.has(groupId))
      .map(({ box }) => box);
    const previous = program?.steps;
    const index = previous?.findIndex(({ id }) => id === position.stepId) ?? -1;
    // Adjacent, still-painted context matters only when there is a connection
    // through a target, an educational group, or an already visible step.
    const priorIds =
      index > 0
        ? previous![index - 1]!.ops.flatMap((entry) =>
            'id' in entry && entry.op !== 'mark' ? [entry.id] : [],
          )
        : [];
    if (
      priorIds.some(
        (id) => target!.elementIds.includes(id) || groups.has(geometry.objects.get(id)?.groupId),
      )
    ) {
      for (const id of priorIds) {
        const previous = geometry.objects.get(id);
        if (previous) contextBoxes.push(previous.box);
      }
    }
    const group = union([target.box, ...named.map(({ box }) => box), ...contextBoxes]);
    if (group) target = { ...target, group };
    if (guided) {
      guidedContext = [...contextBoxes, ...named.map(({ box }) => box)];
      const current = previous?.[index];
      for (const entry of current?.ops.slice(0, position.opIndex + 1) ?? []) {
        if (!('id' in entry) || entry.op === 'mark') continue;
        const object = geometry.objects.get(entry.id);
        if (object) guidedContext.push(object.box);
      }
    }
  }
  const guidedViewTops = guided
    ? programs
        .slice(0, programs.indexOf(program!) + 1)
        .flatMap((entry) => entry.guidedViewTops ?? [])
    : [];
  const boardTops = program?.boardView
    ? programs
        .slice(0, programs.indexOf(program) + 1)
        .flatMap((entry) => entry.boardView?.tops ?? entry.guidedViewTops ?? [])
    : [];
  const orderedTargets =
    target.elementIds.length > 1
      ? target.elementIds.map((id) => ({ elementIds: [id], box: geometry.objects.get(id)!.box }))
      : undefined;
  // A final question about a proof and one distant premise must finish
  // on the proof. Keep both views when they cannot be framed together.
  if (
    program?.boardView &&
    op.op === 'refer' &&
    orderedTargets?.length === 2 &&
    program.steps.find((s) => s.id === position.stepId)?.ops.at(-1) === op &&
    program.boardView.tables?.some((t) => t.id === op.ids[0]) &&
    !program.boardView.tables.some((t) => t.id === op.ids[1])
  ) {
    orderedTargets.reverse();
  }
  return {
    target,
    ...(geometry.op.cue ? { cue: geometry.op.cue } : {}),
    ...(orderedTargets && !semantic ? { orderedTargets } : {}),
    ...(frame.phase ? { enhanced: true } : {}),
    ...(guided
      ? {
          guided: true,
          guidedContext,
          liveInk: [...geometry.objects.values()].map((o) => o.box),
          ...(guidedViewTops.length ? { guidedViewTops } : {}),
          ...(boardTops.length ? { boardTops, episodeTop: program?.boardView?.tops[0] } : {}),
        }
      : {}),
  };
}

type Box = TeachingTarget['box'];

function union(boxes: readonly Box[]): Box | null {
  if (!boxes.length) return null;
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  return {
    x,
    y,
    width: Math.max(...boxes.map((box) => box.x + box.width)) - x,
    height: Math.max(...boxes.map((box) => box.y + box.height)) - y,
  };
}

/** Use a saved full-board page only when its whole measured target fits. */
function guidedPageTop(
  y: number,
  bottom: number,
  height: number,
  tops: readonly number[] = [],
): number | undefined {
  let page: number | undefined;
  for (const top of tops) {
    if (y >= top && bottom <= top + height && (page === undefined || top > page)) page = top;
  }
  return page;
}

/**
 * The space under the last line of a view, so the outline of a boxed answer is not cut in a
 * low window. The planner leaves at least as much. The phone uses the same.
 */
const VIEW_FOOT = 10;

/**
 * The view of a measured board: the same one while the work is inside it, else the nearest
 * safe start that shows all of it. The nearest one keeps the most of what was just taught in
 * a window taller than the planned one. Undefined when no safe start shows it.
 */
export function boardViewTop(
  start: number,
  y: number,
  bottom: number,
  height: number,
  tops: readonly number[],
): number | undefined {
  const last = height - VIEW_FOOT;
  if (y >= start - 1 && bottom <= start + last) return start;
  let nearest: number | undefined;
  for (const top of tops) {
    if (y < top || bottom > top + last) continue;
    if (nearest === undefined || Math.abs(top - start) < Math.abs(nearest - start)) nearest = top;
  }
  return nearest;
}

// When returning from a quoted theorem, prefer a page belonging to the
// current exercise. An overlapping page of an earlier exercise can carry
// different values for the same symbols. Explicit older targets still work.
function measuredPage(
  start: number,
  box: Box,
  height: number,
  frame: WhiteboardEpisodeCameraCueTarget,
) {
  const { episodeTop, boardTops = [] } = frame;
  if (episodeTop !== undefined && start < episodeTop && box.y >= episodeTop) {
    const clean = boardViewTop(
      episodeTop,
      box.y,
      box.y + box.height,
      height,
      boardTops.filter((y) => y >= episodeTop),
    );
    if (clean !== undefined) return clean;
  }
  return boardViewTop(start, box.y, box.y + box.height, height, boardTops);
}

function guidedTargets(
  target: WhiteboardEpisodeCameraCueTarget,
  height: number,
): readonly TeachingTarget[] {
  return target.target.box.height > height && target.orderedTargets?.length
    ? target.orderedTargets
    : [target.target];
}

function cameraBox({ x, y, width, height }: Box): Box {
  return {
    x: x / SVG_SCALE,
    y: y / SVG_SCALE,
    width: width / SVG_SCALE,
    height: height / SVG_SCALE,
  };
}

function advanceNativeView(view: number, target: TeachingTarget, height: number, extent: number) {
  const scaled = {
    elementIds: target.elementIds,
    box: cameraBox(target.box),
    ...(target.group ? { group: cameraBox(target.group) } : {}),
    ...(target.first ? { first: cameraBox(target.first) } : {}),
  };
  const move = advanceTeachingView(
    view / SVG_SCALE,
    scaled,
    { height: height / SVG_SCALE },
    extent / SVG_SCALE,
  );
  return { top: move.view * SVG_SCALE, limitation: move.limitation };
}

/**
 * Guided camera has a small dead band near the viewport edges. Move only when
 * the active ink approaches an edge, then leave room for the next line. Keep
 * connected measured ink in view when it fits, without sacrificing the current
 * target. No scale or horizontal coordinate participates in the decision.
 */
function guidedNativeView(
  start: number,
  active: Box,
  context: readonly Box[],
  height: number,
  extent: number,
  liveInk: readonly Box[] = [],
): number {
  const limit = Math.max(0, extent - height);
  const clamp = (top: number, low = 0, high = limit) => Math.max(low, Math.min(high, top));
  const bottom = active.y + active.height;
  if (!(height > 0) || active.height > height)
    return advanceNativeView(start, { elementIds: [], box: active }, height, extent).top;
  const margin = Math.min(height * 0.1, (height - active.height) / 2);
  if (
    active.y >= start + (start > 0 ? margin : 0) &&
    bottom <= start + height - (start < limit ? margin : 0)
  )
    return clamp(start);
  const low = Math.max(0, bottom - height + margin);
  const high = Math.min(limit, active.y - margin);
  if (low > high)
    return clamp(advanceNativeView(start, { elementIds: [], box: active }, height, extent).top);
  // Keep more room below than above while teaching forward. This
  // prevents several succeeding cues from nudging the viewport separately.
  const desired = active.y + active.height / 2 - height * 0.56;
  let band = active;
  const nearest = [...context].sort(
    (a, b) =>
      Math.abs(a.y + a.height / 2 - active.y - active.height / 2) -
      Math.abs(b.y + b.height / 2 - active.y - active.height / 2),
  );
  for (const related of nearest) {
    const candidate = union([band, related])!;
    const contextLow = Math.max(low, candidate.y + candidate.height - height);
    const contextHigh = Math.min(high, candidate.y);
    if (contextLow <= contextHigh) band = candidate;
  }
  const minTop = Math.max(low, band.y + band.height - height);
  const maxTop = Math.min(high, band.y);
  const top = clamp(desired, minTop, maxTop);
  // At an already necessary pan, use a nearby row gap if possible. A
  // previous line's frame can extend past its measured glyphs.
  const pad = Math.min(18, height * 0.025);
  const edges = liveInk
    .filter((b) => b.height < height / 2)
    .map((b) => [b.y - pad, b.y + b.height + pad] as const)
    .sort((a, b) => a[0] - b[0]);
  let from = top,
    to = top;
  for (const [a, b] of edges) if (a < to && b > to) to = b;
  for (let i = edges.length - 1; i >= 0; i--) {
    const [a, b] = edges[i]!;
    if (a < from && b > from) from = a;
  }
  if (from >= minTop && (to > maxTop || top - from <= to - top)) return from;
  return to <= maxTop ? to : top;
}

/** Keep the shared Camera's fit/hold/move rule. An oversized named sequence
 * gets one target per authored reference in the original order. */
export function planWhiteboardEpisodeViews(
  start: number,
  target: WhiteboardEpisodeCameraCueTarget,
  viewportHeight: number,
  extent: number,
): number[] {
  if (target.guided) {
    let top = start;
    return guidedTargets(target, viewportHeight).map(({ box }) => {
      const page = target.boardTops
        ? measuredPage(top, box, viewportHeight, target)
        : guidedPageTop(box.y, box.y + box.height, viewportHeight, target.guidedViewTops);
      top =
        page !== undefined && (target.boardTops || page + viewportHeight <= extent)
          ? page
          : guidedNativeView(
              top,
              box,
              target.guidedContext ??
                (target.target.box.height <= viewportHeight && target.target.group
                  ? [target.target.group]
                  : []),
              viewportHeight,
              extent,
              target.liveInk,
            );
      return top;
    });
  }
  // A live target already visible should never scroll just to improve peripheral context.
  if (
    target.enhanced &&
    target.target.box.y >= start &&
    target.target.box.y + target.target.box.height <= start + viewportHeight
  )
    return [start];
  const group = advanceNativeView(start, target.target, viewportHeight, extent);
  if (group.limitation !== 'camera.unsequenced' || !target.orderedTargets) return [group.top];
  let top = start;
  return target.orderedTargets.map((part) => {
    top = advanceNativeView(top, part, viewportHeight, extent).top;
    return top;
  });
}

type AuthoredBand = { y: number; h: number };

/**
 * Where an object of a measured board stands, by its own place. Its views follow from this alone,
 * so a jump, for which nothing is measured yet, opens the view that teaching reaches. The `y` of
 * a line is its top edge, and the numbers are what the runtime measures for one line of each kind.
 */
function authoredBand(op: WhiteboardOp): AuthoredBand | null {
  switch (op.op) {
    case 'write': {
      const size = op.size ?? 40;
      const rows = (op.text.split('\n').length - 1) * size * 1.3;
      return op.text.includes('\\(')
        ? { y: op.y, h: rows + size * 1.3 }
        : { y: op.y - size * 0.29, h: rows + size * 1.67 };
    }
    case 'equation': {
      const size = op.size ?? 40;
      return op.latex.includes('frac')
        ? { y: op.y + size * 0.11, h: size * 1.37 }
        : { y: op.y + size * 0.2, h: size * 1.175 };
    }
    case 'table':
      return { y: op.y, h: op.rows.length * (op.size ?? 40) * 1.7 };
    case 'line':
      return { y: Math.min(op.y1, op.y2), h: Math.abs(op.y2 - op.y1) };
    case 'ellipse':
      return { y: op.cy - op.ry, h: op.ry * 2 };
    case 'rect':
    case 'image':
      return { y: op.y, h: op.h };
    default:
      return null;
  }
}

/** The places after one operation: drawn, rewritten, moved or erased. */
function placeInk(
  ink: Map<string, { op: WhiteboardOp; band: AuthoredBand }>,
  op: WhiteboardOp,
): void {
  if (op.op === 'erase') {
    if ('all' in op) ink.clear();
    if ('ids' in op) for (const id of op.ids) ink.delete(id);
  } else if (op.op === 'transform') {
    const held = ink.get(op.target);
    if (!held) return;
    const next = {
      ...held.op,
      ...(op.latex !== undefined && 'latex' in held.op && { latex: op.latex }),
      ...(op.text !== undefined && 'text' in held.op && { text: op.text }),
    } as WhiteboardOp;
    const [was, now] = [authoredBand(held.op), authoredBand(next)];
    if (!was || !now) return;
    ink.set(op.target, {
      op: next,
      band: { y: now.y + (held.band.y - was.y) + (op.dy ?? 0), h: now.h },
    });
  } else if ('id' in op && op.op !== 'mark') {
    const band = authoredBand(op);
    if (band) ink.set(op.id, { op, band });
  }
}

/** Keep the scale, passing only through clear gaps at both edges of the window. */
function referenceTop(
  current: number,
  height: number,
  active: Box,
  sources: readonly string[],
  ink: ReadonlyMap<string, { band: AuthoredBand }>,
  proof?: { band: AuthoredBand; tops: readonly number[] },
): number | undefined {
  let first = active.y;
  let bottom = first + active.height;
  for (const id of sources) {
    const band = ink.get(id)?.band;
    if (!band) return;
    first = Math.min(first, band.y);
    bottom = Math.max(bottom, band.y + band.h);
  }
  if (first >= current && bottom <= current + height - VIEW_FOOT) return current;
  // On returning from a distant premise, a gap just above the linked
  // rows can hide the figure on the same measured page as the proof.
  if (proof) {
    const page = boardViewTop(
      current,
      Math.min(first, proof.band.y),
      Math.max(bottom, proof.band.y + proof.band.h),
      height,
      proof.tops,
    );
    if (page !== undefined) return page;
  }
  const low = Math.max(0, bottom + VIEW_FOOT - height);
  const high = Math.max(0, first - VIEW_FOOT);
  if (low > high || first < 0) return;
  const up = current > high;
  // Make room for subsequent algebra without reading any future cue.
  // If the extra room would cut live ink, retain the old nearest safe gap.
  const edges = [...ink.values()].flatMap(({ band: { y, h } }) => [
    { start: y, end: y + h },
    { start: y - height, end: y + h - height },
  ]);
  edges.sort((a, b) => (up ? b.end - a.end : a.start - b.start));
  const gap = (start: number) => {
    let top = start;
    for (const edge of edges) {
      if (top > edge.start && top < edge.end) {
        top = up ? edge.start - VIEW_FOOT : edge.end + VIEW_FOOT;
        if (top < low || top > high) return;
      }
    }
    return top;
  };
  if (up) return gap(high);
  return gap(Math.min(high, low + height / 4)) ?? gap(low);
}

type CameraCueReply = Extract<WhiteboardRuntimeMessage, { kind: 'camera-cue' }>;
type PaintedViewReply = Extract<WhiteboardRuntimeMessage, { kind: 'view-painted' }>;

export interface WhiteboardEpisodeViewState {
  top: number;
  maxTop: number;
}

/**
 * Where a learner has scrolled to, by the line that stands there: the `line`th thing written,
 * and how far from it the window starts. So it is the same place on a board of another width.
 */
export interface WhiteboardOwnView {
  readonly line: number;
  readonly offset: number;
}

interface EpisodeCameraOptions {
  episode: WhiteboardBridgeEpisode;
  programs: readonly WhiteboardProgram[];
  send: (message: WhiteboardHostMessage) => void;
  onView: (view: WhiteboardEpisodeViewState) => void;
  /** The part of a measured board the window shows, in board units. */
  viewHeight?: number;
}

/** Follow the measured runtime independently of the media clock's playback control. */
export function createWhiteboardEpisodeCamera({
  episode,
  programs,
  send,
  onView,
  viewHeight,
}: EpisodeCameraOptions) {
  const identity = crypto.randomUUID();

  const windows = new Map<string, Map<number, WhiteboardBridgeTimelineEntry>>();
  for (const entry of episode.timeline?.entries ?? []) {
    let step = windows.get(entry.stepId);
    if (!step) windows.set(entry.stepId, (step = new Map()));
    step.set(entry.opIndex, entry);
  }
  // An inline reference can be followed immediately by the actual working line.
  // Keep its geometry for holds, but don't flash distant pages for a fraction
  // of a second. Use the same rule for playback, seeking and clip re-entry.
  const inlineReferences = new Set<WhiteboardBridgeTimelineEntry>();
  if (episode.program.boardView) {
    const entries = episode.timeline?.entries ?? [];
    const steps = new Map(episode.program.steps.map((step) => [step.id, step]));
    for (const [i, entry] of entries.entries()) {
      const next = entries[i + 1];
      if (!next || next.sentenceId !== entry.sentenceId) continue;
      const op = steps.get(entry.stepId)?.ops[entry.opIndex];
      const gap = next.startMs - entry.startMs;
      if (op?.op === 'refer' && gap >= 0 && gap < 1200) inlineReferences.add(entry);
    }
  }
  const stepOrder = new Map(episode.program.steps.map(({ id }, index) => [id, index]));
  // On direct entry, a completed board or an uncued title needs a view
  // even before the first measured word. Earlier episodes share this SVG.
  const opening =
    programs.length > 1
      ? programs
          .at(-1)
          ?.steps.flatMap((step) => step.ops)
          .find((op) => 'y' in op || op.op === 'line' || op.op === 'ellipse')
      : undefined;
  const legacyOpeningTop = Math.max(
    0,
    (opening && 'y' in opening
      ? opening.y
      : opening?.op === 'line'
        ? Math.min(opening.y1, opening.y2)
        : opening?.op === 'ellipse'
          ? opening.cy - opening.ry
          : 0) - (opening?.op === 'write' ? Math.max(40, (opening.size ?? 40) + 8) : 40),
  );
  // A title uses a baseline while a textbook figure uses its upper edge.
  // Fit the complete figure when it just exceeds the page. Long sections
  // still scroll at the regular scale instead of shrinking the whole lesson.
  const boardTops = programs.at(-1)?.boardView?.tops;
  const base = (boardTops && viewHeight) || WHITEBOARD_EPISODE_VIEW_HEIGHT;
  const height =
    episode.program.penGestures === true
      ? base
      : episode.program.steps.reduce(
          (fit, step) =>
            step.ops.reduce((h, op) => {
              if (op.op !== 'image') return h;
              const required = Math.ceil(op.y + op.h - legacyOpeningTop);
              return required <= base * 1.15 ? Math.max(h, required) : h;
            }, fit),
          base,
        );
  const pageTops = episode.program.guidedViewTops;
  const sentenceOrder = new Map(
    episode.program.steps
      .flatMap((step) => step.sentences ?? [])
      .map(({ id }, index) => [id, index] as const),
  );
  /**
   * Each recording starts its own clock at zero, so an earlier sentence is always over. A
   * signed delivery times only its current step: earlier ink has no entry, and its own cue
   * names its sentence.
   */
  const reached = (
    op: WhiteboardOp,
    entry: WhiteboardBridgeTimelineEntry | undefined,
    timeMs: number,
    sentenceId: string | null | undefined,
  ) => {
    const at = sentenceId ? sentenceOrder.get(sentenceId) : undefined;
    const own = sentenceOrder.get(entry?.sentenceId ?? op.cue?.sentenceId ?? '');
    return at === undefined || own === undefined || own === at
      ? entry !== undefined && entry.startMs <= timeMs
      : own < at;
  };
  const tables = new Map(
    programs.flatMap(({ boardView }) =>
      (boardView?.tables ?? []).map((table) => [table.id, table] as const),
    ),
  );
  // Resolve exact versions once, in paint order. A reused id, a transform,
  // or a wide table with its own camera must not inherit a previous band.
  const references = new Map<WhiteboardOp, string[]>();
  const current = programs.at(-1);
  if (current?.guidedBoard && current.boardView) {
    const links = new Map(
      current.boardLinks?.links.map((link) => [link.version + ':' + link.id, link.sources]),
    );
    const versions = new Map<string, number>();
    const live = new Map<string, number>();
    const pictures = new Map<string, Extract<WhiteboardOp, { op: 'image' }>>();
    for (const step of current.steps) {
      const local = new Set<string>();
      for (const [opIndex, op] of step.ops.entries()) {
        if (op.op === 'erase') {
          if ('ids' in op) for (const name of op.ids) live.delete(name);
          else live.clear();
          continue;
        }
        if (op.op === 'transform') live.delete(op.target);
        const id = whiteboardContentTarget(op);
        if (!id) continue;
        const version = (versions.get(id) ?? 0) + 1;
        versions.set(id, version);
        if (op.op === 'write' || op.op === 'equation') {
          const previous = step.ops[opIndex - 1];
          const from = windows.get(step.id)?.get(opIndex - 1);
          const to = windows.get(step.id)?.get(opIndex);
          const sources = links.get(version + ':' + id);
          let ids: string[] = [];
          if (
            previous?.op === 'refer' &&
            from &&
            inlineReferences.has(from) &&
            previous.cue?.sentenceId === from.sentenceId &&
            op.cue?.sentenceId === from.sentenceId &&
            to?.sentenceId === from.sentenceId &&
            to.startMs >= from.startMs &&
            to.startMs - from.startMs < 1200
          ) {
            ids = previous.ids;
          } else if (
            sources?.every(({ target, versions }) =>
              whiteboardTargetIds(target).every((name, i) => live.get(name) === versions[i]),
            )
          ) {
            ids = sources.flatMap(({ target }) => whiteboardTargetIds(target));
          }
          if (ids.length && ids.every((name) => name !== id && live.has(name))) {
            // A recap already painted in this step is also used by the pen.
            // Keep semantic link IDs intact. Never substitute a different crop,
            // a reused ID, or an ambiguous copy for the referenced picture.
            references.set(
              op,
              ids.map((name) => {
                const src = pictures.get(name);
                if (!src?.groupId || live.get(name) !== 1 || local.has(name)) return name;
                const copies = [...local].filter((key) => {
                  const copy = pictures.get(key);
                  return (
                    live.get(key) === 1 &&
                    copy?.groupId === src.groupId &&
                    copy?.src === src.src &&
                    JSON.stringify(copy.crop) === JSON.stringify(src.crop)
                  );
                });
                return copies.length === 1 ? copies[0]! : name;
              }),
            );
          }
        }
        if (op.op === 'image') {
          local.add(id);
          pictures.set(id, op);
        }
        if (authoredBand(op) && !tables.has(id)) live.set(id, version);
        else live.delete(id);
      }
    }
  }
  /**
   * Where a row or a column of a table stands, from the table's own measures, as the page takes
   * them. In parts a row has a place in each. Null for any other part of the board.
   */
  const tableBands = (
    { id, members, row, column, text, math }: WhiteboardMarkTarget,
    ink: ReadonlyMap<string, { op: WhiteboardOp; band: { y: number; h: number } }>,
  ) => {
    const table = tables.get(id);
    const frame = ink.get(id);
    if (!table || frame?.op.op !== 'rect' || (row === undefined && column === undefined))
      return null;
    // The frame stands for its cells. Words and single cells have ink of their own.
    if (text !== undefined || math !== undefined || (members && members.join() !== id)) return null;
    const { y } = frame.op;
    const all = column === undefined ? table.columns : table.columns.slice(column, column + 1);
    const tops = table.room && column === undefined ? [y] : all.map(({ top }) => top);
    return [...new Set(tops)].map((top) => ({
      y: top + frame.band.y - y + (row ?? 0) * table.rowHeight,
      h: row === undefined ? frame.band.h : table.rowHeight,
    }));
  };
  /**
   * The views of a measured board, one operation after the other. `reaches` says whether the
   * teaching has come to an operation. The last operation it did come to gives the views.
   */
  const boardViews = (
    reaches: (stepId: string, opIndex: number, op: WhiteboardOp) => boolean,
    onPreview?: (top: number, previous: number) => void,
  ): number[] => {
    const ink: Parameters<typeof placeInk>[0] = new Map();
    // `boardTops` belong to the last program: the taught one, after the boards before it.
    for (const { steps } of programs.slice(0, -1))
      for (const { ops } of steps) for (const op of ops) placeInk(ink, op);
    let top = boardTops![0]!;
    let views = [top];
    let bottom = top;
    let shownTo = top + height;
    let started = false;
    for (const step of programs.at(-1)!.steps)
      for (const [opIndex, op] of step.ops.entries()) {
        // During a short diagram reference between two equations, the pen
        // can otherwise start below the fold. Pre-frame only the next line's
        // geometry, keeping the already painted equation fully visible.
        const preview = started && !reaches(step.id, opIndex, op);
        const prior = step.ops[opIndex - 2];
        const ref = step.ops[opIndex - 1];
        if (preview) {
          const at = windows.get(step.id)?.get(opIndex - 1);
          const image = ref?.op === 'refer' && ref.ids.length === 1 ? ink.get(ref.ids[0]!) : null;
          const band = authoredBand(op);
          if (
            !at ||
            !inlineReferences.has(at) ||
            ref?.op !== 'refer' ||
            !reaches(step.id, opIndex - 1, ref) ||
            prior?.op !== 'equation' ||
            op.op !== 'equation' ||
            !op.groupId ||
            prior.groupId !== op.groupId ||
            op.cue?.text !== ref.cue?.text ||
            (op.cue?.occurrence ?? 1) !== (ref.cue?.occurrence ?? 1) ||
            image?.op.op !== 'image' ||
            image.band.y + image.band.h > top ||
            references.get(op)?.[0] !== ref.ids[0] ||
            !band ||
            band.y + band.h <= top + height - VIEW_FOOT
          )
            return views;
        }
        const timing = windows.get(step.id)?.get(opIndex);
        if (timing && inlineReferences.has(timing)) continue;
        placeInk(ink, op);
        const semantic =
          op.op === 'mark'
            ? whiteboardMarkSelectors(op)
            : op.op === 'laser' && 'part' in op && op.part
              ? [op.part]
              : null;
        if (op.op === 'erase' || op.op === 'spotlight' || (op.op === 'laser' && !semantic))
          continue;
        const box = (id: string) => {
          const held = ink.get(id);
          return held ? [{ id, x: 0, y: held.band.y, w: 1, h: held.band.h }] : [];
        };
        const position = { episodeId: episode.episodeId, stepId: step.id, opIndex };
        const framed = resolveWhiteboardEpisodeCameraCue(programs, position, {
          position,
          boxes: [...ink.keys()].flatMap(box),
          phase: semantic ? 'before' : 'after',
          ...(semantic && {
            targetBoxes: semantic.flatMap(
              (target) =>
                tableBands(target, ink)?.map((band) => ({ id: target.id, x: 0, w: 1, ...band })) ??
                (target.members ?? [target.id]).flatMap(box),
            ),
          }),
        });
        if (!framed) {
          if (preview) return views;
          continue;
        }
        started = true;
        bottom = Math.max(bottom, framed.target.box.y + framed.target.box.height);
        for (const { box } of guidedTargets(framed, height)) {
          const page = measuredPage(top, box, height, framed);
          if (page !== undefined) shownTo = Math.max(shownTo, page + height);
        }
        const extent = Math.max(shownTo, bottom + height * 0.4);
        const sources = references.get(op);
        const view = current?.boardRevision === 2 ? current.boardView : undefined;
        const table =
          sources && (op.op === 'write' || op.op === 'equation')
            ? view?.tables?.find(({ cells }) =>
                [op.id, ...sources].every((id) => cells.some((cell) => cell.id === id)),
              )
            : undefined;
        const frame = table && ink.get(table.id);
        const shared =
          sources &&
          referenceTop(
            top,
            height,
            framed.target.box,
            sources,
            ink,
            view && frame?.op.op === 'rect' ? { band: frame.band, tops: view.tops } : undefined,
          );
        const next =
          shared === undefined ? planWhiteboardEpisodeViews(top, framed, height, extent) : [shared];
        if (preview) {
          const line = prior && authoredBand(prior);
          const from = next[0];
          if (
            line &&
            from !== undefined &&
            from > top &&
            line.y >= from &&
            line.y + line.h <= top + height &&
            framed.target.box.y + framed.target.box.height <= from + height
          ) {
            onPreview?.(from, top);
            return next;
          }
          return views;
        }
        views = next;
        top = views.at(-1) ?? top;
      }
    return views;
  };
  /** The view uninterrupted teaching has reached on a measured board at one moment. */
  const taughtBoardTop = (timeMs: number, review: boolean, sentenceId?: string | null) =>
    boardViews(
      (stepId, opIndex, op) =>
        review || reached(op, windows.get(stepId)?.get(opIndex), timeMs, sentenceId),
    ).at(-1)!;
  /**
   * The views of one live cue, by the same decisions as a jump to it. Null when one of them would
   * leave the measured ink outside the window. Then what was measured decides.
   */
  const cueViews = (
    stepId: string,
    opIndex: number,
    framed: WhiteboardEpisodeCameraCueTarget,
    measured: CameraCueReply['boxes'],
  ): number[] | null => {
    if (!framed.boardTops) return null;
    const targets = guidedTargets(framed, height);
    const at = stepOrder.get(stepId)!;
    const views = boardViews((id, index) => {
      const step = stepOrder.get(id)!;
      return step < at || (step === at && index <= opIndex);
    });
    // A live write normally reports only its own box. If the renderer also
    // measured a source, never let an authored estimate overrule the real ink.
    const op = current?.steps[at]?.ops[opIndex];
    const sources = op && references.get(op);
    const top = views[0];
    if (
      sources &&
      top !== undefined &&
      measured.some(
        ({ id, y, h }) => sources.includes(id) && (y < top - 1 || y + h > top + height + 1),
      )
    )
      return null;
    const shows = (top: number, { box }: TeachingTarget) =>
      box.height > height || (box.y >= top - 1 && box.y + box.height <= top + height + 1);
    return views.length === targets.length && targets.every((target, i) => shows(views[i]!, target))
      ? views
      : null;
  };
  const authoredPageTop = (
    timeMs: number,
    review = false,
    sentenceId?: string | null,
  ): number | undefined => {
    if (boardTops?.length)
      // Without a sentence, the lesson stands at the first one its timeline times.
      return taughtBoardTop(timeMs, review, sentenceId ?? episode.timeline?.entries[0]?.sentenceId);
    if (!pageTops?.length) return undefined;
    let first: number | undefined;
    let active: number | undefined;
    for (const step of episode.program.steps) {
      for (const [index, op] of step.ops.entries()) {
        if (op.op !== 'write' && op.op !== 'equation') continue;
        const top = guidedPageTop(op.y, op.y, height, pageTops);
        if (top === undefined) continue;
        const timing = windows.get(step.id)?.get(index);
        if (review || timing) {
          first ??= top;
          if (review || (timing && timing.startMs <= timeMs)) active = top;
        }
      }
    }
    return active ?? first ?? pageTops[0];
  };
  const openingTop = authoredPageTop(0) ?? legacyOpeningTop;
  // The runtime measures only ink painted so far. Reserve the opening
  // viewport so the first word cannot pull the view up to the prior diagram.
  const minimumExtent = openingTop + height;
  let extent = minimumExtent;
  let guidedBottom = openingTop;
  let guidedExtent = minimumExtent;
  const availableExtent = () =>
    episode.program.guidedBoard === true
      ? Math.max(extent, guidedBottom + height * 0.4, guidedExtent)
      : extent;
  let shown = 0;
  let taught = 0;
  let currentMs = 0;
  let paused = false;
  let exploring = false;
  let explored = 0;
  let disposed = false;
  let ordinal = -1;
  let serial = 0;
  let scope = '';
  let override: number | undefined;
  let due: { top: number; atMs: number }[] = [];
  let pending: { requestId: string; top: number; timer: ReturnType<typeof setTimeout> } | null =
    null;
  // Learner holds (D14). Per step, the measured span of the ink it painted and of the live
  // objects it named, gathered as its own cues arrived. Later steps are never read.
  const spans = new Map<string, { own?: WhiteboardHoldSpan; named?: WhiteboardHoldSpan }>();
  let holding = false;
  // What the host asked to keep in view while a hold is on screen. Kept so a measurement
  // that arrives late (the step's own cue, a resize) frames the same hold again.
  let held: { stepId: string; covered: number; coveredAbove: number } | undefined;
  // The queued `override` is a hold's own. A hold that ends before it is shown takes it
  // back, so no stale hold framing is painted after the lesson went on.
  let holdOverride = false;
  let dock: WhiteboardHoldDock = 'bottom';
  // The host of the hold on screen (second review R2-08). Told when the camera frames
  // that hold again by itself, on a measurement that arrived after the hold opened, so
  // the card is moved to the side the camera chose and not only the view under it.
  let holdWatcher: (() => void) | undefined;
  const lateHold = () => {
    if (frameHold()) holdWatcher?.();
  };

  const nextId = () => 'camera-' + identity + '-' + ++serial;
  const maxTop = () => Math.max(0, availableExtent() - height);
  const lines = () =>
    programs.flatMap(({ steps }) => steps.flatMap(({ ops }) => ops.map(authoredBand)));
  const present = () => onView({ top: shown, maxTop: maxTop() });
  const clearPending = () => {
    if (pending) clearTimeout(pending.timer);
    pending = null;
  };
  /** Any view that is not a hold's replaces a queued hold view. */
  const setOverride = (top: number | undefined) => {
    override = top;
    holdOverride = false;
  };

  /**
   * Frame the held step in the band the card leaves free. The card docks below by
   * default. When the board cannot scroll far enough to lift the step's ink above it (the
   * ink sits at the bottom of a board no taller than the window), the card docks above
   * instead and the band is the lower part of the window. Never scaled, never a later
   * step, and a learner who is looking elsewhere is left alone.
   */
  function frameHold(): boolean {
    if (disposed || exploring || !held) return false;
    const measured = spans.get(held.stepId);
    const limit = maxTop();
    const frameUnder = (hidden: number, above: number) => {
      const visible = height - hidden;
      const target =
        measured &&
        whiteboardHoldTarget(measured.own, measured.named, height - Math.min(hidden, above));
      if (!target) return undefined;
      const place = (span: WhiteboardHoldSpan) => {
        const below = Math.min(
          limit,
          Math.max(
            0,
            advanceNativeView(
              shown,
              {
                elementIds: [],
                box: { x: 0, y: span.top, width: 1, height: span.bottom - span.top },
              },
              visible,
              availableExtent(),
            ).top,
          ),
        );
        const clear = span.top >= below && span.bottom <= below + visible;
        if (clear || hidden === 0) return { top: below, dock: 'bottom' as const, clear };
        // Card above: the free band is [top + hidden, top + height].
        const lowest = Math.max(0, span.bottom - height);
        const highest = Math.min(limit, span.top - above);
        return lowest <= highest
          ? { top: Math.min(highest, Math.max(lowest, shown)), dock: 'top' as const, clear: true }
          : { top: below, dock: 'bottom' as const, clear: false };
      };
      let found = place(target.span);
      // The question with its figure cannot be cleared either way: the question alone.
      if (!found.clear && measured?.own && target.scope === 'question-and-figure') {
        const alone = place(measured.own);
        if (alone.clear) found = alone;
      }
      return found;
    };
    const covered = Math.max(0, held.covered);
    // The band the card really hides (second review R2-08): a card over half the window
    // was always counted as half, so ink that fits beside it could be placed under it.
    // When nothing fits beside the card as measured, the reading is not trusted beyond
    // half a window, as before.
    const above = Math.max(0, held.coveredAbove);
    let placed = frameUnder(Math.min(covered, height), Math.min(above, height));
    if (!placed?.clear && Math.max(above, covered) > height / 2)
      placed = frameUnder(Math.min(covered, height / 2), Math.min(above, height / 2));
    if (!placed) return false;
    dock = placed.dock;
    holding = true;
    override = placed.top;
    holdOverride = true;
    pump();
    return true;
  }

  const issue = (top: number, force = false) => {
    if (!force && top === shown) return;
    const requestId = nextId();
    pending = {
      requestId,
      top,
      timer: setTimeout(() => {
        // A missing presentation signal does not stop the audio or future cues.
        pending = null;
        pump();
      }, VIEW_ACK_TIMEOUT_MS),
    };
    send(whiteboardHostMessage('view', { top, height, requestId }));
  };

  function pump() {
    if (disposed || pending) return;
    if (override !== undefined) {
      const top = override;
      setOverride(undefined);
      issue(top);
      if (pending) return;
    }
    while (!paused && due[0] && due[0].atMs <= currentMs && !pending) {
      taught = due.shift()!.top;
      issue(taught);
    }
  }

  function explore(top: number) {
    if (disposed || !paused || !Number.isFinite(top)) return;
    exploring = true;
    explored = Math.min(maxTop(), Math.max(0, top));
    setOverride(explored);
    pump();
  }

  return {
    /** `sentenceId` tells which recording a seek time belongs to. */
    start(episodeTimeMs = 0, sentenceId?: string | null) {
      if (disposed) return;
      const previousViewPending = pending !== null;
      clearPending();
      due = [];
      // A restart replaces any view a hold had queued. A hold still on screen is framed
      // again when its own step is measured.
      const opening = exploring
        ? taught
        : (authoredPageTop(episodeTimeMs, false, sentenceId) ?? openingTop);
      setOverride(opening);
      currentMs = 0;
      ordinal = -1;
      guidedBottom = opening;
      guidedExtent = opening + height;
      taught = opening;
      exploring = false;
      scope = nextId();
      send(
        whiteboardHostMessage('camera-follow', { episodeId: episode.episodeId, requestId: scope }),
      );
      // A measured board has the window's own height, which the runtime cannot know.
      if (previousViewPending || height !== base || boardTops) {
        issue(opening, true);
        setOverride(undefined);
      }
      pump();
      present();
    },
    tick(episodeTimeMs: number) {
      if (disposed || !Number.isFinite(episodeTimeMs) || episodeTimeMs < currentMs) return;
      currentMs = episodeTimeMs;
      pump();
    },
    cue(reply: CameraCueReply) {
      if (disposed || reply.requestId !== scope || reply.episodeId !== episode.episodeId) return;
      const { episodeId, stepId, opIndex } = reply;
      const step = stepOrder.get(stepId);
      if (step === undefined) return;
      const order = step * WHITEBOARD_BRIDGE_MAX_OPS + opIndex;
      if (order <= ordinal) return;
      const position = { episodeId, stepId, opIndex };
      const timing = windows.get(stepId)?.get(opIndex);
      const op = episode.program.steps[step]?.ops[opIndex];
      const remember = (kind: 'own' | 'named', box: { y: number; height: number }) => {
        const measured = spans.get(stepId) ?? {};
        measured[kind] = unionHoldSpan([
          measured[kind],
          { top: box.y, bottom: box.y + box.height },
        ]);
        spans.set(stepId, measured);
      };
      // A pointer is not a camera target and moves nothing, exactly as before. The object
      // it points at is still part of what a hold on this step should keep in view.
      if (op?.op === 'spotlight' || (op?.op === 'laser' && !('part' in op))) {
        const pointed =
          timing && op.cue?.sentenceId === timing.sentenceId
            ? whiteboardEpisodeGeometryAt(programs, position, reply.boxes)?.objects.get(op.target)
            : undefined;
        if (pointed) remember('named', pointed.box);
        // A hold already on screen for this step is framed again with what it now knows.
        if (pointed && held?.stepId === stepId) lateHold();
        return;
      }
      const framed = resolveWhiteboardEpisodeCameraCue(programs, position, {
        position,
        boxes: reply.boxes,
        phase: reply.phase,
        targetBoxes: reply.targetBoxes,
      });
      if (!framed?.cue || !timing || framed.cue.sentenceId !== timing.sentenceId) return;
      const before = reply.phase === 'before';
      ordinal = order;
      extent = Math.max(extent, reply.height);
      if (framed.guided) {
        guidedBottom = Math.max(guidedBottom, framed.target.box.y + framed.target.box.height);
        for (const { box } of guidedTargets(framed, height)) {
          const page = framed.boardTops
            ? measuredPage(taught, box, height, framed)
            : guidedPageTop(box.y, box.y + box.height, height, framed.guidedViewTops);
          if (page !== undefined) guidedExtent = Math.max(guidedExtent, page + height);
        }
      }
      remember(
        op?.op === 'refer' || op?.op === 'transform' || before ? 'named' : 'own',
        framed.target.box,
      );
      // The last two freshly painted images and their explicit joint
      // reference form one comparison. Don't pan back to the old copy
      // just because the preceding explanation shared this step.
      const ops = episode.program.steps[step]!.ops;
      if (
        boardTops &&
        op?.op === 'refer' &&
        opIndex === ops.length - 1 &&
        opIndex >= 2 &&
        op.ids.length === 2 &&
        op.ids[0] !== op.ids[1] &&
        framed.target.box.height <= height &&
        ops
          .slice(-3, -1)
          .every(
            (item) =>
              item.op === 'image' &&
              item.cue?.sentenceId === timing.sentenceId &&
              op.ids.includes(item.id),
          )
      ) {
        const { y, height: h } = framed.target.box;
        spans.set(stepId, { own: { top: y, bottom: y + h } });
      }
      if (inlineReferences.has(timing)) {
        const next = ops[opIndex + 1];
        if (!holding && !exploring && !paused && next?.op === 'equation') {
          // A rejected preview returns the previous authored view, which
          // can differ from the measured one. Only accept an explicit match.
          boardViews(
            (id, index) => {
              const at = stepOrder.get(id)!;
              return at < step || (at === step && index <= opIndex);
            },
            (top, previous) => {
              if (Math.abs(previous - taught) > 1) return;
              due = [{ top, atMs: timing.startMs }];
              currentMs = Math.max(currentMs, timing.startMs);
              pump();
            },
          );
        }
        if (held?.stepId === stepId) lateHold();
        return;
      }
      if (before) {
        // Right after a jump the window still shows the old view. A measured board plans
        // from the taught one, or the gesture would keep the old view.
        const from = framed.boardTops ? taught : shown;
        const top = (cueViews(stepId, opIndex, framed, reply.boxes) ??
          planWhiteboardEpisodeViews(from, framed, height, availableExtent()))[0]!;
        // Preflight is measured on the decoder clock ahead of a gesture. Its
        // view must be sent now, never queued for the gesture's spoken word.
        // Keep manual/hold exploration intact; replay can reframe on return.
        taught = top;
        due = [];
        if (!exploring && !holding) {
          clearPending();
          setOverride(undefined);
          issue(top, true);
        }
        present();
        return;
      }
      const views =
        cueViews(stepId, opIndex, framed, reply.boxes) ??
        planWhiteboardEpisodeViews(taught, framed, height, availableExtent());
      // The runtime sampled this cue on the audio clock. Preserve the author's
      // order and distribute the remaining targets within that same C2 window.
      currentMs = Math.max(currentMs, timing.startMs);
      due = views.map((top, i) => ({
        top,
        atMs: timing.startMs + ((timing.endMs - timing.startMs) * i) / views.length,
      }));
      present();
      pump();
      // The held step was measured after its hold opened (a late cue): frame it now. Only
      // the held step's own cue does this, never a later step's.
      if (held?.stepId === stepId) lateHold();
    },
    size(nextExtent: number) {
      if (disposed || !Number.isFinite(nextExtent) || nextExtent <= 0) return;
      extent = Math.max(minimumExtent, nextExtent);
      if (
        ordinal < 0 &&
        taught === openingTop &&
        !exploring &&
        openingTop > 0 &&
        shown !== openingTop &&
        !pending
      ) {
        issue(openingTop);
      }
      present();
    },
    painted(reply: PaintedViewReply) {
      if (
        disposed ||
        !pending ||
        reply.requestId !== pending.requestId ||
        reply.top !== pending.top ||
        reply.height !== height
      )
        return;
      shown = reply.top;
      clearPending();
      present();
      pump();
    },
    setPaused(next: boolean) {
      if (disposed) return;
      paused = next;
      if (!paused && exploring) {
        setOverride(taught);
        exploring = false;
      }
      pump();
    },
    frameReview() {
      if (disposed || !paused || exploring) return;
      if (pageTops?.length || boardTops?.length) {
        if (ordinal < 0) {
          const reviewTop = authoredPageTop(0, true);
          if (reviewTop !== undefined) {
            guidedExtent = Math.max(guidedExtent, reviewTop + height);
            taught = reviewTop;
            setOverride(taught);
            pump();
            present();
          }
        }
        return;
      }
      // Include the preceding work when the last topic is just a short conclusion.
      if (openingTop === 0 || taught !== openingTop) return;
      const ink = episode.program.steps
        .flatMap((step) => step.ops)
        .filter((op) => !['refer', 'spotlight', 'laser'].includes(op.op));
      if (ink.length !== 1 || ink[0]?.op !== 'write') return;
      taught = Math.max(0, openingTop - Math.round(height * 0.65));
      setOverride(taught);
      pump();
    },
    returnToTeacher() {
      if (disposed || !exploring) return;
      exploring = false;
      setOverride(taught);
      pump();
    },
    explore,
    /** The learner's own place, or null while they see what the lesson shows. */
    get ownView(): WhiteboardOwnView | null {
      if (disposed || !exploring) return null;
      let own: WhiteboardOwnView | null = null;
      for (const [line, band] of lines().entries()) {
        const offset = band && explored - band.y;
        if (offset !== null && (!own || Math.abs(offset) < Math.abs(own.offset)))
          own = { line, offset };
      }
      return own;
    },
    showOwnView({ line, offset }: WhiteboardOwnView) {
      const band = lines()[line];
      if (band) explore(band.y + offset);
    },
    /** The window's height in board units. The scale never changes. */
    get viewHeight() {
      return height;
    },
    /**
     * Frame a learner hold: the hold step's ink together with the objects it pointed at
     * when both fit above the card, otherwise its own ink. `covered` is the part of the
     * window a docked card hides, in board units, counted once. Returns false and leaves
     * today's view when the step was never measured (direct entry, an initial pause).
     *
     * The request is remembered until `release`: when the step is measured later, or the
     * host measures the card again after a resize or a rotation and calls this again, the
     * same hold is framed again. `holdDock` then says which side the card must sit on.
     */
    hold(stepId: string | null | undefined, covered = 0, coveredAbove = covered) {
      if (disposed) return false;
      if (!stepId) {
        held = undefined;
        return false;
      }
      held = {
        stepId,
        covered: Number.isFinite(covered) ? covered : 0,
        coveredAbove: Number.isFinite(coveredAbove) ? coveredAbove : 0,
      };
      return frameHold();
    },
    /**
     * Where the card must dock so it does not cover the held ink: below, or above when
     * the board cannot scroll far enough to lift that ink over a card docked below.
     */
    get holdDock(): WhiteboardHoldDock {
      return dock;
    },
    /**
     * The host that shows the hold's card. It is called when the camera frames the hold on
     * screen again by itself (the held step was measured after the hold opened), so the
     * host can move the card to `holdDock` and measure it there. Never called for a hold
     * the host framed itself, and never after `release` or `dispose`.
     */
    watchHold(watcher: (() => void) | undefined) {
      holdWatcher = disposed ? undefined : watcher;
    },
    /**
     * The hold ended (released, skipped, the scene changed or the view was unmounted).
     * A hold view that was still queued is taken back, so it is never painted after the
     * lesson went on. The next authored cue moves the view again, as before the hold.
     */
    release() {
      holding = false;
      held = undefined;
      holdWatcher = undefined;
      dock = 'bottom';
      if (holdOverride) setOverride(undefined);
    },
    get holding() {
      return holding;
    },
    dispose() {
      disposed = true;
      held = undefined;
      holdWatcher = undefined;
      holding = false;
      setOverride(undefined);
      clearPending();
    },
  };
}
