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
  type WhiteboardHoldSpan,
} from '@/lib/playback/whiteboard-hold-card';

const SVG_SCALE = 1600 / BOARD_BASE.width;
export const WHITEBOARD_EPISODE_VIEW_HEIGHT = BOARD_BASE.height * SVG_SCALE;
const VIEW_ACK_TIMEOUT_MS = 350;

export interface WhiteboardEpisodeCameraFrame {
  /** The cue for which the host requested these live renderer measurements. */
  position: WhiteboardEpisodeOpPosition;
  boxes: readonly WhiteboardEpisodeMeasuredBox[];
}

export interface WhiteboardEpisodeCameraCueTarget {
  cue?: WhiteboardCue;
  target: TeachingTarget;
  orderedTargets?: readonly TeachingTarget[];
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
  const target = whiteboardEpisodeTeachingTarget(geometry);
  if (!target) return null;
  const orderedTargets =
    target.elementIds.length > 1
      ? target.elementIds.map((id) => ({ elementIds: [id], box: geometry.objects.get(id)!.box }))
      : undefined;
  return {
    target,
    ...(geometry.op.cue ? { cue: geometry.op.cue } : {}),
    ...(orderedTargets ? { orderedTargets } : {}),
  };
}

type Box = TeachingTarget['box'];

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

/** Keep the shared Camera's fit/hold/move rule. An oversized named sequence
 * gets one target per authored reference in the original order. */
export function planWhiteboardEpisodeViews(
  start: number,
  target: WhiteboardEpisodeCameraCueTarget,
  viewportHeight: number,
  extent: number,
): number[] {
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
  const openingTop = Math.max(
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
  const height = episode.program.steps.reduce(
    (fit, step) =>
      step.ops.reduce((h, op) => {
        if (op.op !== 'image') return h;
        const required = Math.ceil(op.y + op.h - openingTop);
        return required <= base * 1.15 ? Math.max(h, required) : h;
      }, fit),
    base,
  );
  // The runtime measures only ink painted so far. Reserve the opening
  // viewport so the first word cannot pull the view up to the prior diagram.
  const minimumExtent = openingTop + height;
  let extent = minimumExtent;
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

  const nextId = () => 'camera-' + identity + '-' + ++serial;
  const maxTop = () => Math.max(0, extent - height);
  const present = () => onView({ top: shown, maxTop: maxTop() });
  const clearPending = () => {
    if (pending) clearTimeout(pending.timer);
    pending = null;
  };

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
      override = undefined;
      issue(top);
      if (pending) return;
    }
    while (!paused && due[0] && due[0].atMs <= currentMs && !pending) {
      taught = due.shift()!.top;
      issue(taught);
    }
  }

  return {
    start() {
      if (disposed) return;
      const previousViewPending = pending !== null;
      clearPending();
      due = [];
      override = exploring ? taught : openingTop;
      currentMs = 0;
      ordinal = -1;
      taught = override;
      exploring = false;
      scope = nextId();
      send(
        whiteboardHostMessage('camera-follow', { episodeId: episode.episodeId, requestId: scope }),
      );
      if (previousViewPending || height !== base) {
        issue(override, true);
        override = undefined;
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
      if (op?.op === 'spotlight' || op?.op === 'laser') {
        const pointed =
          timing && op.cue?.sentenceId === timing.sentenceId
            ? whiteboardEpisodeGeometryAt(programs, position, reply.boxes)?.objects.get(op.target)
            : undefined;
        if (pointed) remember('named', pointed.box);
        return;
      }
      const framed = resolveWhiteboardEpisodeCameraCue(programs, position, {
        position,
        boxes: reply.boxes,
      });
      if (!framed?.cue || !timing || framed.cue.sentenceId !== timing.sentenceId) return;
      ordinal = order;
      extent = Math.max(extent, reply.height);
      remember(op?.op === 'refer' || op?.op === 'transform' ? 'named' : 'own', framed.target.box);
      const views = planWhiteboardEpisodeViews(taught, framed, height, extent);
      // The runtime sampled this cue on the audio clock. Preserve the author's
      // order and distribute the remaining targets within that same C2 window.
      currentMs = Math.max(currentMs, timing.startMs);
      due = views.map((top, i) => ({
        top,
        atMs: timing.startMs + ((timing.endMs - timing.startMs) * i) / views.length,
      }));
      present();
      pump();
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
        override = taught;
        exploring = false;
      }
      pump();
    },
    frameReview() {
      // Include the preceding work when the last topic is just a short conclusion.
      if (disposed || !paused || exploring || openingTop === 0 || taught !== openingTop) return;
      const ink = episode.program.steps
        .flatMap((step) => step.ops)
        .filter((op) => !['refer', 'spotlight', 'laser'].includes(op.op));
      if (ink.length !== 1 || ink[0]?.op !== 'write') return;
      taught = Math.max(0, openingTop - Math.round(height * 0.65));
      override = taught;
      pump();
    },
    returnToTeacher() {
      if (disposed || !exploring) return;
      exploring = false;
      override = taught;
      pump();
    },
    explore(top: number) {
      if (disposed || !paused || !Number.isFinite(top)) return;
      exploring = true;
      override = Math.min(maxTop(), Math.max(0, top));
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
     */
    hold(stepId: string | null | undefined, covered = 0) {
      if (disposed || exploring || !stepId) return false;
      const measured = spans.get(stepId);
      const visible = height - Math.min(Math.max(0, covered), height / 2);
      const target = measured && whiteboardHoldTarget(measured.own, measured.named, visible);
      if (!target) return false;
      const { top, bottom } = target.span;
      const move = advanceNativeView(
        shown,
        { elementIds: [], box: { x: 0, y: top, width: 1, height: bottom - top } },
        visible,
        extent,
      );
      holding = true;
      override = Math.min(maxTop(), Math.max(0, move.top));
      pump();
      return true;
    },
    /** The hold ended. The next authored cue moves the view again, as before the hold. */
    release() {
      holding = false;
    },
    get holding() {
      return holding;
    },
    dispose() {
      disposed = true;
      clearPending();
    },
  };
}
