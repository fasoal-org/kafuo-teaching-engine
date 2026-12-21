import {
  advanceTeachingView,
  BOARD_BASE,
  whiteboardEpisodeGeometryAt,
  whiteboardEpisodeTeachingTarget,
  type TeachingTarget,
  type WhiteboardCue,
  type WhiteboardEpisodeMeasuredBox,
  type WhiteboardEpisodeOpPosition,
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
      ? [op.target, ...(op.to ? [op.to] : [])]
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
  const orderedTargets =
    target.elementIds.length > 1
      ? target.elementIds.map((id) => ({ elementIds: [id], box: geometry.objects.get(id)!.box }))
      : undefined;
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
      const page = guidedPageTop(box.y, box.y + box.height, viewportHeight, target.guidedViewTops);
      top =
        page !== undefined && page + viewportHeight <= extent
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

type CameraCueReply = Extract<WhiteboardRuntimeMessage, { kind: 'camera-cue' }>;
type PaintedViewReply = Extract<WhiteboardRuntimeMessage, { kind: 'view-painted' }>;

export interface WhiteboardEpisodeViewState {
  top: number;
  maxTop: number;
}

interface EpisodeCameraOptions {
  episode: WhiteboardBridgeEpisode;
  programs: readonly WhiteboardProgram[];
  send: (message: WhiteboardHostMessage) => void;
  onView: (view: WhiteboardEpisodeViewState) => void;
}

/** Follow the measured runtime independently of the media clock's playback control. */
export function createWhiteboardEpisodeCamera({
  episode,
  programs,
  send,
  onView,
}: EpisodeCameraOptions) {
  const identity = crypto.randomUUID();

  const windows = new Map<string, Map<number, WhiteboardBridgeTimelineEntry>>();
  for (const entry of episode.timeline?.entries ?? []) {
    let step = windows.get(entry.stepId);
    if (!step) windows.set(entry.stepId, (step = new Map()));
    step.set(entry.opIndex, entry);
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
  const base = WHITEBOARD_EPISODE_VIEW_HEIGHT;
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
  const authoredPageTop = (timeMs: number, review = false): number | undefined => {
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

  return {
    start(episodeTimeMs = 0) {
      if (disposed) return;
      const previousViewPending = pending !== null;
      clearPending();
      due = [];
      // A restart replaces any view a hold had queued. A hold still on screen is framed
      // again when its own step is measured.
      const opening = exploring ? taught : (authoredPageTop(episodeTimeMs) ?? openingTop);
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
      if (previousViewPending || height !== base) {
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
          const page = guidedPageTop(box.y, box.y + box.height, height, framed.guidedViewTops);
          if (page !== undefined) guidedExtent = Math.max(guidedExtent, page + height);
        }
      }
      remember(
        op?.op === 'refer' || op?.op === 'transform' || before ? 'named' : 'own',
        framed.target.box,
      );
      if (before) {
        const top = planWhiteboardEpisodeViews(shown, framed, height, availableExtent())[0]!;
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
      const views = planWhiteboardEpisodeViews(taught, framed, height, availableExtent());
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
      if (pageTops?.length) {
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
    explore(top: number) {
      if (disposed || !paused || !Number.isFinite(top)) return;
      exploring = true;
      setOverride(Math.min(maxTop(), Math.max(0, top)));
      pump();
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
