'use client';

import {
  useRef,
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
  useMemo,
  useSyncExternalStore,
  memo,
  forwardRef,
  useImperativeHandle,
} from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { ScreenElement } from '@/components/slide-renderer/Editor/ScreenElement';
import { normalizeWhiteboardViewportRatio } from '@/lib/whiteboard/viewport';
import type { PPTElement, Whiteboard } from '@openmaic/dsl';
import { useI18n } from '@/lib/hooks/use-i18n';
import { wbClearMs } from '@/lib/choreography/timing';
import { createLogger } from '@/lib/logger';
import {
  lectureBoardFramePresented,
  lectureBoardPresentationEnded,
} from '@/lib/action/lecture-board';
import type { LectureBoardState } from '@/lib/store/canvas';
import {
  boardBandOf,
  boardElementSpan,
  boardRenderedRange,
  buildBoardBandIndex,
  lookupBoardBands,
  projectBoardElement,
  type BoardBandIndex,
  type BoardBandRange,
  type BoardRenderWindow,
} from '@/lib/whiteboard/board-band-index';

const log = createLogger('WhiteboardCanvas');

export type WhiteboardCanvasHandle = {
  resetView: () => void;
};

type InteractiveWhiteboardCanvasProps = {
  canvasHeight: number;
  canvasWidth: number;
  containerWidth: number;
  containerHeight: number;
  containerScale: number;
  elements: PPTElement[];
  isClearing: boolean;
  onViewModifiedChange?: (modified: boolean) => void;
  readyHintText: string;
  readyText: string;
};

function AnimatedElementBase({
  element,
  index,
  isClearing,
  totalElements,
}: {
  element: PPTElement;
  index: number;
  isClearing: boolean;
  totalElements: number;
}) {
  const clearDelay = isClearing ? (totalElements - 1 - index) * 0.055 : 0;
  const clearRotate = isClearing ? (index % 2 === 0 ? 1 : -1) * (2 + index * 0.4) : 0;

  return (
    <motion.div
      layout={false}
      initial={{ opacity: 0, scale: 0.92, y: 8, filter: 'blur(4px)' }}
      animate={
        isClearing
          ? {
              opacity: 0,
              scale: 0.35,
              y: -35,
              rotate: clearRotate,
              filter: 'blur(8px)',
              transition: {
                duration: 0.38,
                delay: clearDelay,
                ease: [0.5, 0, 1, 0.6],
              },
            }
          : {
              opacity: 1,
              scale: 1,
              y: 0,
              rotate: 0,
              filter: 'blur(0px)',
              transition: {
                duration: 0.45,
                ease: [0.16, 1, 0.3, 1],
                delay: index * 0.05,
              },
            }
      }
      exit={{
        opacity: 0,
        scale: 0.85,
        transition: { duration: 0.2 },
      }}
      className="absolute inset-0"
      style={{ pointerEvents: isClearing ? 'none' : undefined }}
    >
      <div style={{ pointerEvents: 'auto' }}>
        <ScreenElement elementInfo={element} elementIndex={index} animate />
      </div>
    </motion.div>
  );
}

/**
 * GTP DG4-L6 T3: a lecture element a `wb_transform` just changed in animated play carries
 * `transformFrom`; keying on it lets the old value leave (exit fade) while the new one
 * enters, a cross-fade in place. Every other element keeps its id as the key.
 */
function transformKey(element: PPTElement): string {
  const from = (element as { transformFrom?: unknown }).transformFrom;
  if (typeof from !== 'string' || from === '') return element.id;
  let hash = 5381;
  for (let i = 0; i < from.length; i++) hash = ((hash << 5) + hash + from.charCodeAt(i)) | 0;
  return `${element.id}~${(hash >>> 0).toString(36)}`;
}

// Memoized so whiteboard pan/zoom state changes (which rerender the parent
// on every pointer/wheel event) do not cascade into ScreenElement rerenders.
// Without this, motion's projection system inside CodeLineRow remeasures
// against the panning parent transform and animates the diff, making code
// content visibly lag behind the surrounding element box during a pan.
const AnimatedElement = memo(AnimatedElementBase);

const InteractiveWhiteboardCanvas = forwardRef<
  WhiteboardCanvasHandle,
  InteractiveWhiteboardCanvasProps
>(function InteractiveWhiteboardCanvas(
  {
    canvasHeight,
    canvasWidth,
    containerWidth,
    containerHeight,
    containerScale,
    elements,
    isClearing,
    onViewModifiedChange,
    readyHintText,
    readyText,
  },
  ref,
) {
  const [viewZoom, setViewZoom] = useState(1);
  const [panX, setPanX] = useState(0);
  const [panY, setPanY] = useState(0);
  const [isPanning, setIsPanning] = useState(false);
  const [isResetting, setIsResetting] = useState(false);
  const panStartRef = useRef({ x: 0, y: 0, panX: 0, panY: 0 });
  const prevElementsLengthRef = useRef(elements.length);
  const resetTimerRef = useRef<number | null>(null);
  const viewportRef = useRef<HTMLDivElement>(null);

  const isViewModified = viewZoom !== 1 || panX !== 0 || panY !== 0;

  // Zoom-aware pan boundary: ensure at least an edge of the canvas stays visible
  const clampPan = useCallback(
    (x: number, y: number, zoom: number) => {
      const totalScale = containerScale * zoom;
      const maxPanX = canvasWidth / 2 + containerWidth / (2 * totalScale);
      const maxPanY = canvasHeight / 2 + containerHeight / (2 * totalScale);
      return {
        x: Math.max(-maxPanX, Math.min(maxPanX, x)),
        y: Math.max(-maxPanY, Math.min(maxPanY, y)),
      };
    },
    [canvasWidth, canvasHeight, containerWidth, containerHeight, containerScale],
  );

  const resetView = useCallback((animate: boolean) => {
    setIsPanning(false);
    setIsResetting(animate);
    setViewZoom(1);
    setPanX(0);
    setPanY(0);

    if (resetTimerRef.current) {
      window.clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }

    if (!animate) {
      return;
    }

    resetTimerRef.current = window.setTimeout(() => {
      setIsResetting(false);
      resetTimerRef.current = null;
    }, 250);
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      resetView: () => resetView(true),
    }),
    [resetView],
  );

  // Notify parent when view modified state changes
  useEffect(() => {
    onViewModifiedChange?.(isViewModified);
  }, [isViewModified, onViewModifiedChange]);

  // Always-on drag/pan — no toggle needed
  const handlePointerDown = useCallback(
    (e: React.PointerEvent) => {
      if (e.button !== 0) {
        return;
      }

      e.preventDefault();
      setIsPanning(true);
      panStartRef.current = { x: e.clientX, y: e.clientY, panX, panY };
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    },
    [panX, panY],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent) => {
      if (!isPanning) {
        return;
      }

      const dx = e.clientX - panStartRef.current.x;
      const dy = e.clientY - panStartRef.current.y;
      // Convert screen-space drag to canvas-space (accounts for both container scale and zoom)
      const effectiveScale = Math.max(containerScale * viewZoom, 0.001);

      const newPanX = panStartRef.current.panX + dx / effectiveScale;
      const newPanY = panStartRef.current.panY + dy / effectiveScale;
      const clamped = clampPan(newPanX, newPanY, viewZoom);
      setPanX(clamped.x);
      setPanY(clamped.y);
    },
    [containerScale, viewZoom, isPanning, clampPan],
  );

  const handlePointerUp = useCallback((e: React.PointerEvent) => {
    if ((e.currentTarget as HTMLElement).hasPointerCapture(e.pointerId)) {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    }

    setIsPanning(false);
  }, []);

  // Zoom toward cursor
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) {
      return;
    }

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (elements.length === 0) {
        return;
      }

      const zoomFactor = e.deltaY > 0 ? 0.9 : 1.1;

      setViewZoom((prevZoom) => {
        const newZoom = Math.min(5, Math.max(0.2, prevZoom * zoomFactor));

        // Adjust pan to keep the point under the cursor stationary
        const rect = el.getBoundingClientRect();
        const cursorX = e.clientX - rect.left;
        const cursorY = e.clientY - rect.top;

        const oldScale = containerScale * prevZoom;
        const newScale = containerScale * newZoom;
        const scaleDiff = 1 / newScale - 1 / oldScale;

        setPanX((prevPanX) => {
          const newPanX = prevPanX + (cursorX - containerWidth / 2) * scaleDiff;
          const maxPX = canvasWidth / 2 + containerWidth / (2 * newScale);
          return Math.max(-maxPX, Math.min(maxPX, newPanX));
        });

        setPanY((prevPanY) => {
          const newPanY = prevPanY + (cursorY - containerHeight / 2) * scaleDiff;
          const maxPY = canvasHeight / 2 + containerHeight / (2 * newScale);
          return Math.max(-maxPY, Math.min(maxPY, newPanY));
        });

        return newZoom;
      });
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [elements.length, containerScale, containerWidth, containerHeight, canvasWidth, canvasHeight]);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current) {
        window.clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const prevLength = prevElementsLengthRef.current;
    const nextLength = elements.length;
    prevElementsLengthRef.current = nextLength;

    const clearedBoard = prevLength > 0 && nextLength === 0;
    const firstContentLoaded = prevLength === 0 && nextLength > 0;
    if (!clearedBoard && !firstContentLoaded) {
      return;
    }

    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        resetView(false);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [elements.length, resetView]);

  const handleDoubleClick = useCallback(
    (e?: React.MouseEvent) => {
      e?.preventDefault();
      resetView(true);
    },
    [resetView],
  );

  // Canvas position: centered in workspace, offset by pan, scaled by containerScale * viewZoom
  const totalScale = containerScale * viewZoom;
  const canvasScreenX = (containerWidth - canvasWidth * totalScale) / 2 + panX * totalScale;
  const canvasScreenY = (containerHeight - canvasHeight * totalScale) / 2 + panY * totalScale;
  const canvasTransform = `translate(${canvasScreenX}px, ${canvasScreenY}px) scale(${totalScale})`;

  return (
    /* Viewport — fills workspace, handles pointer events, no clipping.
       `dir="ltr"`: whiteboard elements sit at absolute coordinates (RTL page safe). */
    <div
      ref={viewportRef}
      dir="ltr"
      className="w-full h-full relative select-none"
      style={{
        cursor: isPanning ? 'grabbing' : 'grab',
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onDoubleClick={handleDoubleClick}
    >
      {/* Bounded canvas — white background, positioned and scaled. No overflow-hidden so elements can spill into transparent space. */}
      <div
        className="absolute bg-white shadow-2xl rounded-lg border border-gray-200 dark:border-gray-600"
        style={{
          width: canvasWidth,
          height: canvasHeight,
          left: 0,
          top: 0,
          transform: canvasTransform,
          transformOrigin: '0 0',
          transition: isResetting ? 'transform 0.25s ease-out' : undefined,
        }}
      >
        {/* Empty state placeholder */}
        <AnimatePresence>
          {elements.length === 0 && !isClearing && (
            <motion.div
              key="placeholder"
              initial={{ opacity: 0 }}
              animate={{
                opacity: 1,
                transition: { delay: 0.25, duration: 0.4 },
              }}
              exit={{ opacity: 0, transition: { duration: 0.15 } }}
              className="absolute inset-0 flex items-center justify-center"
            >
              <div className="text-center text-gray-400">
                <p className="text-lg font-medium">{readyText}</p>
                <p className="text-sm mt-1">{readyHintText}</p>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Content layer — elements rendered at their raw coordinates */}
        <div className="absolute inset-0">
          <AnimatePresence mode="popLayout">
            {elements.map((element, index) => (
              <AnimatedElement
                key={transformKey(element)}
                element={element}
                index={index}
                isClearing={isClearing}
                totalElements={elements.length}
              />
            ))}
          </AnimatePresence>
        </div>
      </div>
    </div>
  );
});

// ==================== The expandable lecture board ====================
//
// A lecture board whose record says `runtime: 'expandable'` is drawn below and nowhere
// else. Its presentation is the size of the viewport: the board's height is a number in
// the state that decides how far the view can go, never a style value. Every position is
// taken relative to the render origin, the top of the bands being drawn, so the numbers
// the browser is given are small however tall the board is.

/** The eased camera move, a technical default. Under `prefers-reduced-motion` it is instant. */
const CAMERA_MOVE_MS = 450;
/** One animation frame at 60 Hz. A camera move bounded below it is set, not eased. */
const FRAME_MS = 17;
/** How long a drawing that left the board takes to fade out. */
const LEAVE_MS = 200;
/** One element's clear animation, and the most the cascade waits between two elements. */
const CLEAR_FADE_S = 0.38;
const CLEAR_STEP_S = 0.055;
/** The manual zoom's range. */
const MIN_ZOOM = 0.2;
const MAX_ZOOM = 5;
/**
 * The sheet's border, in logical units. The elements are laid out inside it, so each one
 * starts this far in from the sheet's edge.
 */
const SHEET_BORDER = 1;

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

function subscribeReducedMotion(onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  const query = window.matchMedia(REDUCED_MOTION);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

function reducedMotionNow(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia(REDUCED_MOTION).matches
  );
}

/** The container and the board it shows. */
interface BoardFrame {
  width: number;
  height: number;
  /** The fit of the base sheet. It does not depend on the board's height. */
  fit: number;
  sheetWidth: number;
  extent: number;
}

/**
 * Where the board is on screen: the logical point `(x, y)` is drawn at
 * `insetX + (x − left) × scale`, `insetY + (y − top) × scale`.
 */
interface Presentation {
  /** The total scale: the fit, times the manual zoom. */
  scale: number;
  /** The visible top and left, inside the board. */
  top: number;
  left: number;
  /** The room around a board the container shows whole on that axis: it centres the board. */
  insetX: number;
  insetY: number;
}

/**
 * The presentation at a zoom, with the visible top and left as close to the asked ones as
 * the board allows: the top stays in `0 … max(0, extent − visible height)` and the left in
 * `0 … max(0, sheet width − visible width)`. On an axis where the container shows at
 * least the whole board, the board is centred. So every position is a valid one, and every
 * part of the board can be reached at every zoom.
 */
function presentationAt(frame: BoardFrame, zoom: number, top: number, left: number): Presentation {
  const scale = frame.fit * zoom;
  return {
    scale,
    top: Math.min(Math.max(top, 0), Math.max(0, frame.extent - frame.height / scale)),
    left: Math.min(Math.max(left, 0), Math.max(0, frame.sheetWidth - frame.width / scale)),
    insetX: Math.max(0, (frame.width - frame.sheetWidth * scale) / 2),
    insetY: Math.max(0, (frame.height - frame.extent * scale) / 2),
  };
}

const samePresentation = (a: Presentation, b: Presentation): boolean =>
  Object.is(a.scale, b.scale) &&
  Object.is(a.top, b.top) &&
  Object.is(a.left, b.left) &&
  Object.is(a.insetX, b.insetX) &&
  Object.is(a.insetY, b.insetY);

/** The logical range the container shows, on each axis. */
function visibleRange(at: Presentation, frame: BoardFrame) {
  const top = at.top - at.insetY / at.scale;
  const left = at.left - at.insetX / at.scale;
  return { top, bottom: top + frame.height / at.scale, left, right: left + frame.width / at.scale };
}

/**
 * The layer's place for a presentation, against a render origin: the inset, plus the
 * origin's distance from the visible top at the total scale. Both are bounded by the
 * rendered range.
 */
const layerPlace = (at: Presentation, origin: number): string =>
  `translate(${at.insetX - at.left * at.scale}px, ${at.insetY + (origin - at.top) * at.scale}px) scale(${at.scale})`;

/** The viewer's own pan and zoom while the lecture is not playing. Never the teaching view. */
interface ManualView {
  boardId: string | undefined;
  zoom: number;
  top: number;
  left: number;
}

function manualAt(
  frame: BoardFrame,
  boardId: string | undefined,
  zoom: number,
  top: number,
  left: number,
): ManualView {
  const at = presentationAt(frame, zoom, top, left);
  return { boardId, zoom, top: at.top, left: at.left };
}

/** A zoom step that keeps the logical point under the cursor where it is. */
function zoomedAt(
  frame: BoardFrame,
  from: ManualView,
  factor: number,
  cursorX: number,
  cursorY: number,
): ManualView {
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, from.zoom * factor));
  const before = presentationAt(frame, from.zoom, from.top, from.left);
  const after = presentationAt(frame, zoom, 0, 0);
  const x = before.left + (cursorX - before.insetX) / before.scale;
  const y = before.top + (cursorY - before.insetY) / before.scale;
  return manualAt(
    frame,
    from.boardId,
    zoom,
    y - (cursorY - after.insetY) / after.scale,
    x - (cursorX - after.insetX) / after.scale,
  );
}

/** One animated change of the presentation, from a stated start to a stated end. */
interface CameraMove {
  from: Presentation;
  to: Presentation;
  /** How long it is eased for: the default, or less when the engine bounded it. */
  ms: number;
}

interface Camera {
  boardId: string | undefined;
  /** The container the presentation was computed for. A resize is never animated. */
  frame: string;
  /** Where the presentation is, or where the move in flight ends. */
  at: Presentation;
  move: CameraMove | null;
  /**
   * A presentation that would leave the earlier one unseen, held back for one frame: the
   * earlier move is finished at its destination and painted there first, and this one is
   * taken on the next frame.
   */
  next: { target: Presentation; ms: number } | null;
  /** The record's teaching view the camera took last, as it was written. */
  view: number;
  /**
   * A move ended at `at`, and no frame has been painted with the camera at rest there yet.
   * Absent everywhere else: a presentation that was set, and the one a board starts with,
   * are at rest from their first frame.
   */
  unpainted?: true;
}

/**
 * The camera once the presentation it should show has become `target`. `bound` is how long
 * its move may be eased for; 0 sets it, and so does a bound under one frame, since no
 * frame of so short a move is sure to be painted.
 *
 * - `instant` (a manual pan or zoom, reduced motion), another board, or another container:
 *   the presentation is set. Nothing is animated and nothing is held back.
 * - Otherwise it moves there. A target that arrives while a move is in flight finishes that
 *   move at its destination: the new move starts from there, so its first frame paints
 *   the earlier destination.
 * - A move longer than two windows is set one window before its end, on the side it comes
 *   from, and only that last window is eased. Such a jump, and a presentation that is set
 *   with no move, show nothing of where they come from: when the earlier destination has
 *   not been painted at rest yet (a move in flight, a presentation already held back, or
 *   a move that ended since the last painted frame), the camera rests there for one frame
 *   and takes this one on the next.
 */
function cameraAfter(
  camera: Camera,
  target: Presentation,
  boardId: string | undefined,
  frame: string,
  windowHeight: number,
  instant: boolean,
  bound: number,
  view: number,
): Camera {
  if (instant || camera.boardId !== boardId || camera.frame !== frame) {
    return { boardId, frame, at: target, move: null, next: null, view };
  }
  const ms = bound < FRAME_MS ? 0 : bound;
  const from = camera.at;
  const distance =
    target.top - target.insetY / target.scale - (from.top - from.insetY / from.scale);
  const long = Math.abs(distance) > 2 * windowHeight;
  if (long || ms <= 0) {
    if (camera.move !== null || camera.next !== null || camera.unpainted) {
      return { boardId, frame, at: from, move: null, next: { target, ms }, view };
    }
    if (ms <= 0) return { boardId, frame, at: target, move: null, next: null, view };
    const start = { ...target, top: target.top - Math.sign(distance) * windowHeight };
    return { boardId, frame, at: target, move: { from: start, to: target, ms }, next: null, view };
  }
  return { boardId, frame, at: target, move: { from, to: target, ms }, next: null, view };
}

/**
 * Runs `callback` once the commit it is asked in has been painted: two animation frames
 * on, since the first one fires before that paint. Returns the cancel.
 */
function afterPaint(callback: () => void): () => void {
  if (typeof requestAnimationFrame !== 'function') {
    const timer = setTimeout(callback, 0);
    return () => clearTimeout(timer);
  }
  let second = 0;
  const first = requestAnimationFrame(() => {
    second = requestAnimationFrame(callback);
  });
  return () => {
    cancelAnimationFrame(first);
    cancelAnimationFrame(second);
  };
}

/** One drawing of the board, under the key its element is mounted with. */
interface Drawing {
  key: string;
  element: PPTElement;
  /** Its place in the board's stored order, which is its paint order. */
  index: number;
}

/**
 * What the canvas knows of the board from the render before: which drawings were on it,
 * which of them have just landed, and which have just left.
 */
interface BoardTrack {
  boardId: string | undefined;
  elements: readonly PPTElement[];
  /** The rendered bands the entrances below were decided for. */
  bands: string;
  drawings: ReadonlyMap<string, Drawing>;
  /**
   * The drawings that landed in the last change of the board and are mounted. Only these
   * animate their entrance. It is emptied as soon as the rendered bands change, so an
   * element the view reaches later is shown in its final state at once.
   */
  entering: ReadonlySet<string>;
  /** The drawings that left the board and are still fading out. */
  leaving: readonly Drawing[];
}

const NO_KEYS: ReadonlySet<string> = new Set();
const NO_DRAWINGS: readonly Drawing[] = [];

function drawingsOf(elements: readonly PPTElement[]): Map<string, Drawing> {
  const drawings = new Map<string, Drawing>();
  elements.forEach((element, index) => {
    const key = transformKey(element);
    drawings.set(key, { key, element, index });
  });
  return drawings;
}

/** Whether an element's span touches the bands `first … last` (always, when it has no span). */
function meetsBands(element: PPTElement, bands: BoardBandRange): boolean {
  const span = boardElementSpan(element);
  return !span || (boardBandOf(span.top) <= bands.last && boardBandOf(span.bottom) >= bands.first);
}

/**
 * The track after the board, its elements or the rendered bands changed.
 *
 * - Another board (a new lecture board, or one published by a reconstruction): every
 *   drawing on it is shown in its final state. Nothing enters and nothing fades out.
 * - The same board with other elements: a key that was not on the board has landed, and
 *   enters when it is mounted; a key that is gone fades out when it was in the range.
 * - Only the bands changed: whatever mounts now was reached by the view. Nothing enters.
 */
function trackAfter(
  track: BoardTrack,
  boardId: string | undefined,
  elements: readonly PPTElement[],
  bands: BoardBandRange,
  mounted: ReadonlySet<string>,
): BoardTrack {
  const bandsKey = `${bands.first}:${bands.last}`;
  if (track.boardId !== boardId) {
    return {
      boardId,
      elements,
      bands: bandsKey,
      drawings: drawingsOf(elements),
      entering: NO_KEYS,
      leaving: NO_DRAWINGS,
    };
  }
  if (track.elements === elements) return { ...track, bands: bandsKey, entering: NO_KEYS };
  const drawings = drawingsOf(elements);
  const entering = new Set<string>();
  for (const [key, drawing] of drawings) {
    if (!track.drawings.has(key) && mounted.has(drawing.element.id)) entering.add(key);
  }
  const left = [...track.drawings.values()].filter(
    (drawing) => !drawings.has(drawing.key) && meetsBands(drawing.element, bands),
  );
  const leaving =
    left.length === 0 && track.leaving.every((drawing) => !drawings.has(drawing.key))
      ? track.leaving
      : [...track.leaving.filter((drawing) => !drawings.has(drawing.key)), ...left];
  return { boardId, elements, bands: bandsKey, drawings, entering, leaving };
}

const ENTRANCE_FROM = { opacity: 0, scale: 0.92, y: 8, filter: 'blur(4px)' };
/** The entrance starts at the landing: no delay that depends on the element's index. */
const PRESENT = {
  opacity: 1,
  scale: 1,
  y: 0,
  rotate: 0,
  filter: 'blur(0px)',
  transition: { duration: 0.45, ease: [0.16, 1, 0.3, 1] as [number, number, number, number] },
};
const LEAVING = { opacity: 0, scale: 0.85, transition: { duration: LEAVE_MS / 1000 } };

type ExpandableElementProps = {
  element: PPTElement;
  /** The element's place in the board's stored order. */
  index: number;
  origin: number;
  renderWindow: BoardRenderWindow;
  /** The element has just landed in linear play. Read when it mounts, and never again. */
  entrance: boolean;
  phase: 'present' | 'clearing' | 'leaving';
  clearDelay: number;
  clearRotate: number;
  /** The point the entrance, the leaving and the clear are scaled about, in local units. */
  pivot: string;
};

function ExpandableElementBase({
  element,
  index,
  origin,
  renderWindow,
  entrance,
  phase,
  clearDelay,
  clearRotate,
  pivot,
}: ExpandableElementProps) {
  // An element the view reached, or one a reconstruction published, is shown in its final
  // state at once: no entrance, no stroke drawing, no formation.
  const [landed] = useState(entrance);
  const projection = useMemo(
    () => projectBoardElement(element, renderWindow, origin),
    [element, renderWindow, origin],
  );
  const unrepresentable = projection.kind === 'unrepresentable';
  useEffect(() => {
    // The drawing stays on the board as it is; only this fragment is not drawn.
    if (unrepresentable) log.warn('WB_DRAW_INVALID');
  }, [unrepresentable]);

  if (projection.kind !== 'element') return null;
  return (
    <motion.div
      layout={false}
      initial={landed ? ENTRANCE_FROM : false}
      animate={
        phase === 'leaving'
          ? LEAVING
          : phase === 'clearing'
            ? {
                opacity: 0,
                scale: 0.35,
                y: -35,
                rotate: clearRotate,
                filter: 'blur(8px)',
                transition: {
                  duration: CLEAR_FADE_S,
                  delay: clearDelay,
                  ease: [0.5, 0, 1, 0.6],
                },
              }
            : PRESENT
      }
      className="absolute inset-0"
      style={{ transformOrigin: pivot, pointerEvents: phase === 'present' ? undefined : 'none' }}
    >
      <div style={{ pointerEvents: 'auto' }}>
        <ScreenElement elementInfo={projection.element} elementIndex={index} animate={landed} />
      </div>
    </motion.div>
  );
}

// `entrance` is read at the mount only, so a later value is no reason to render again.
const ExpandableElement = memo(
  ExpandableElementBase,
  (a, b) =>
    a.element === b.element &&
    a.index === b.index &&
    a.origin === b.origin &&
    a.renderWindow === b.renderWindow &&
    a.phase === b.phase &&
    a.clearDelay === b.clearDelay &&
    a.clearRotate === b.clearRotate &&
    a.pivot === b.pivot,
);

type ExpandableWhiteboardCanvasProps = {
  boardId: string | undefined;
  canvasHeight: number;
  canvasWidth: number;
  containerWidth: number;
  containerHeight: number;
  containerScale: number;
  elements: PPTElement[];
  /** The board's height and teaching view, from the state. Never computed here. */
  extent: number | undefined;
  view: number | undefined;
  /** The longest the eased move to `view` may take, when the engine bounded it. */
  moveLimit: number | undefined;
  /** The band index kept with the record. Built from the elements when the record has none. */
  index: BoardBandIndex | undefined;
  isClearing: boolean;
  /** The lecture is not playing: drag, wheel and double-click act. */
  navigable: boolean;
  onViewModifiedChange?: (modified: boolean) => void;
  readyHintText: string;
  readyText: string;
};

const ExpandableWhiteboardCanvas = forwardRef<
  WhiteboardCanvasHandle,
  ExpandableWhiteboardCanvasProps
>(function ExpandableWhiteboardCanvas(
  {
    boardId,
    canvasHeight,
    canvasWidth,
    containerWidth,
    containerHeight,
    containerScale,
    elements,
    extent: storedExtent,
    view: storedView,
    moveLimit,
    index,
    isClearing,
    navigable,
    onViewModifiedChange,
    readyHintText,
    readyText,
  },
  ref,
) {
  const [manual, setManual] = useState<ManualView | null>(null);
  const [isPanning, setIsPanning] = useState(false);
  const dragRef = useRef<{ x: number; y: number; from: ManualView } | null>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const reducedMotion = useSyncExternalStore(subscribeReducedMotion, reducedMotionNow, () => false);

  // A record with no height or no view yet is the base sheet seen from its top.
  const extent =
    typeof storedExtent === 'number' && Number.isFinite(storedExtent) && storedExtent > canvasHeight
      ? storedExtent
      : canvasHeight;
  const view = typeof storedView === 'number' && Number.isFinite(storedView) ? storedView : 0;
  const frame = useMemo<BoardFrame>(
    () => ({
      width: containerWidth,
      height: containerHeight,
      fit: containerScale,
      sheetWidth: canvasWidth,
      extent,
    }),
    [containerWidth, containerHeight, containerScale, canvasWidth, extent],
  );
  const frameKey = `${containerWidth}x${containerHeight}x${containerScale}`;

  // The manual pan and zoom live only while this board is navigable. A resume, or another
  // board, clears them, and the presentation returns to the teaching view.
  if (manual !== null && (!navigable || manual.boardId !== boardId)) setManual(null);
  const held = navigable && manual !== null && manual.boardId === boardId ? manual : null;

  const teaching = useMemo(() => presentationAt(frame, 1, view, 0), [frame, view]);
  const target = useMemo(
    () => (held ? presentationAt(frame, held.zoom, held.top, held.left) : teaching),
    [frame, held, teaching],
  );

  const [camera, setCamera] = useState<Camera>(() => ({
    boardId,
    frame: frameKey,
    at: target,
    move: null,
    next: null,
    view,
  }));
  let shown = camera;
  if (
    camera.boardId !== boardId ||
    camera.frame !== frameKey ||
    !samePresentation(camera.next?.target ?? camera.at, target)
  ) {
    // The engine's bound belongs to the view it was written with: it limits the move to a
    // teaching view the camera has not taken yet, and no other move (a return on resume).
    const bounded =
      held === null && camera.view !== view && typeof moveLimit === 'number' && moveLimit >= 0;
    shown = cameraAfter(
      camera,
      target,
      boardId,
      frameKey,
      frame.height / target.scale,
      held !== null || reducedMotion,
      bounded ? Math.min(CAMERA_MOVE_MS, moveLimit) : CAMERA_MOVE_MS,
      held === null ? view : camera.view,
    );
    setCamera(shown);
  } else if (held === null && camera.view !== view) {
    // A view the board's own range brings to the presentation already shown: taken, unmoved.
    shown = { ...camera, view };
    setCamera(shown);
  }
  const move = shown.move;

  // A presentation that was held back so the earlier destination is painted at rest first:
  // that frame is on screen now, and the camera takes the presentation it held back.
  const heldBack = shown.next;
  const windowHeight = frame.height / target.scale;
  useEffect(() => {
    if (!heldBack) return;
    return afterPaint(() => {
      setCamera((current) =>
        current.next === heldBack
          ? cameraAfter(
              { ...current, next: null },
              heldBack.target,
              current.boardId,
              current.frame,
              windowHeight,
              false,
              heldBack.ms,
              current.view,
            )
          : current,
      );
    });
  }, [heldBack, windowHeight]);

  // The rendered range: the bands that cover what is on screen, plus one above and one
  // below. A move mounts everything from its start to its end for as long as it runs, so
  // the range, and the render origin with it, is fixed for the whole move.
  const { rows, columns } = useMemo(() => {
    const seen = (move ? [move.from, move.to] : [shown.at]).map((at) => visibleRange(at, frame));
    return {
      rows: boardRenderedRange(
        Math.min(...seen.map((range) => range.top)),
        Math.max(...seen.map((range) => range.bottom)),
      ),
      columns: boardRenderedRange(
        Math.min(...seen.map((range) => range.left)),
        Math.max(...seen.map((range) => range.right)),
      ),
    };
  }, [move, shown.at, frame]);
  const origin = rows.top;
  const renderWindow = useMemo<BoardRenderWindow>(
    () => ({ top: rows.top, bottom: rows.bottom, left: columns.top, right: columns.bottom }),
    [rows.top, rows.bottom, columns.top, columns.bottom],
  );

  // The mounted set: what the index returns for the rendered range. The board state keeps
  // every drawing; mounting is a rendering choice only.
  const bandIndex = useMemo(() => index ?? buildBoardBandIndex(elements), [index, elements]);
  const mountedIds = useMemo(
    () => lookupBoardBands(bandIndex, rows.first, rows.last),
    [bandIndex, rows.first, rows.last],
  );
  const mounted = useMemo(
    () =>
      elements.flatMap((element, at): Drawing[] =>
        mountedIds.has(element.id) ? [{ key: transformKey(element), element, index: at }] : [],
      ),
    [elements, mountedIds],
  );

  const [track, setTrack] = useState<BoardTrack>(() => ({
    boardId,
    elements,
    bands: `${rows.first}:${rows.last}`,
    drawings: drawingsOf(elements),
    entering: NO_KEYS,
    leaving: NO_DRAWINGS,
  }));
  let tracked = track;
  if (
    track.boardId !== boardId ||
    track.elements !== elements ||
    track.bands !== `${rows.first}:${rows.last}`
  ) {
    tracked = trackAfter(track, boardId, elements, rows, mountedIds);
    setTrack(tracked);
  }
  const { entering, leaving } = tracked;

  useEffect(() => {
    if (leaving.length === 0) return;
    const timer = window.setTimeout(() => {
      setTrack((current) => ({
        ...current,
        leaving: current.leaving.filter((drawing) => !leaving.includes(drawing)),
      }));
    }, LEAVE_MS);
    return () => window.clearTimeout(timer);
  }, [leaving]);

  // The camera move: one animation of the layer's place with a stated start value and a
  // stated end value, both taken against this move's render origin. Choosing the origin at
  // the start of a move therefore moves nothing on screen.
  const place = layerPlace(shown.at, origin);
  const moveStart = move ? layerPlace(move.from, origin) : null;
  useLayoutEffect(() => {
    if (!move || moveStart === null) return;
    const layer = layerRef.current;
    const animation =
      layer && typeof layer.animate === 'function'
        ? layer.animate([{ transform: moveStart }, { transform: place }], {
            duration: move.ms,
            easing: 'ease-out',
          })
        : null;
    const timer = window.setTimeout(() => {
      // The move is over: the range becomes the end range, and the layer's place is
      // computed again against the new origin in the same commit. Its destination has not
      // been painted at rest yet.
      setCamera((current) =>
        current.move === move ? { ...current, move: null, unpainted: true } : current,
      );
    }, move.ms);
    return () => {
      window.clearTimeout(timer);
      animation?.cancel();
    };
  }, [move, moveStart, place]);

  // A move has ended: once that commit is painted, its destination has been seen at rest,
  // and a jump or a set may leave it at once.
  const unpainted = shown.unpainted === true ? shown.at : null;
  useEffect(() => {
    if (!unpainted) return;
    return afterPaint(() => {
      setCamera((current) => {
        if (current.at !== unpainted || !current.unpainted) return current;
        const { unpainted: _painted, ...rested } = current;
        return rested;
      });
    });
  }, [unpainted]);

  // What the engine cannot see, reported once the commit is painted: the window the board
  // is shown in, and the teaching view this frame was drawn for. A presentation that is
  // held back, or the viewer's own pan and zoom, is not a frame of that view.
  const takesView = held === null && shown.next === null && samePresentation(shown.at, teaching);
  const reportedWindow = containerHeight > 0 ? containerHeight / containerScale : 0;
  useEffect(() => {
    if (boardId === undefined || !takesView) return;
    return afterPaint(() =>
      lectureBoardFramePresented({ boardId, view, windowHeight: reportedWindow }),
    );
  }, [boardId, takesView, view, reportedWindow]);
  useEffect(() => {
    if (boardId === undefined) return;
    return () => lectureBoardPresentationEnded(boardId);
  }, [boardId]);

  const isViewModified = held !== null && !samePresentation(target, teaching);
  useEffect(() => {
    onViewModifiedChange?.(isViewModified);
  }, [isViewModified, onViewModifiedChange]);

  // The header's reset button and a double-click: the manual pan and zoom are cleared and
  // the presentation moves back to the teaching view.
  const returnToTeaching = useCallback(() => {
    dragRef.current = null;
    setIsPanning(false);
    setManual(null);
  }, []);

  useImperativeHandle(ref, () => ({ resetView: returnToTeaching }), [returnToTeaching]);

  const start = useMemo<ManualView>(
    () => held ?? { boardId, zoom: 1, top: teaching.top, left: teaching.left },
    [held, boardId, teaching],
  );

  const handlePointerDown = (e: React.PointerEvent) => {
    if (!navigable || e.button !== 0) return;
    e.preventDefault();
    dragRef.current = { x: e.clientX, y: e.clientY, from: start };
    setIsPanning(true);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag || !navigable) return;
    // A drag moves the board with the pointer: the screen distance at the total scale.
    const scale = Math.max(frame.fit * drag.from.zoom, 0.001);
    setManual(
      manualAt(
        frame,
        boardId,
        drag.from.zoom,
        drag.from.top - (e.clientY - drag.y) / scale,
        drag.from.left - (e.clientX - drag.x) / scale,
      ),
    );
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if ((e.currentTarget as HTMLElement).hasPointerCapture(e.pointerId)) {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    }
    dragRef.current = null;
    setIsPanning(false);
  };

  const handleDoubleClick = (e: React.MouseEvent) => {
    e.preventDefault();
    if (navigable) returnToTeaching();
  };

  // What the wheel listener reads: the state of the last commit.
  const live = useRef({ navigable, frame, start, drawn: elements.length > 0 });
  useLayoutEffect(() => {
    live.current = { navigable, frame, start, drawn: elements.length > 0 };
  });

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const now = live.current;
      if (!now.navigable || !now.drawn) return;
      const rect = el.getBoundingClientRect();
      const cursorX = e.clientX - rect.left;
      const cursorY = e.clientY - rect.top;
      const factor = e.deltaY > 0 ? 0.9 : 1.1;
      setManual((previous) =>
        zoomedAt(
          now.frame,
          previous !== null && previous.boardId === now.start.boardId ? previous : now.start,
          factor,
          cursorX,
          cursorY,
        ),
      );
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // The sheet: the part of the logical sheet `0 … extent` inside the rendered range. Its top
  // edge is drawn only where the range reaches 0, its bottom edge only where it reaches the
  // extent; a cut lies a whole band outside what is on screen.
  const sheetTop = Math.max(0, rows.top);
  const sheetBottom = Math.min(extent, rows.bottom);
  // The part of the sheet the teaching view shows: its window, or the whole board where
  // the board is shorter than the window.
  const viewedHeight = Math.min(
    extent - teaching.top,
    containerHeight > 0 ? containerHeight / containerScale : canvasHeight,
  );
  // The empty board's note sits in the middle of it. It is drawn only while the rendered
  // range meets that part, so its place is never further from the origin than the range.
  const noteInRange = teaching.top < rows.bottom && teaching.top + viewedHeight > rows.top;
  // An element's entrance, leaving and clear are scaled about the middle of that part of
  // the sheet, as the base sheet scales them about its own middle. The point is a place on
  // the board, so a re-base does not move it; it is kept inside the rendered range, so it
  // stays near the origin when the viewer pans far from the teaching view.
  const pivotY =
    Math.min(Math.max(teaching.top + viewedHeight / 2, rows.top), rows.bottom) -
    origin -
    SHEET_BORDER;
  const pivot = `${canvasWidth / 2 - SHEET_BORDER}px ${pivotY}px`;

  // The clear cascade runs over the mounted elements only, last drawn first, and its step
  // is shortened until the last element has left when the executor's wait ends.
  const clearStep =
    mounted.length > 1
      ? Math.min(
          CLEAR_STEP_S,
          Math.max(0, wbClearMs(elements.length) / 1000 - CLEAR_FADE_S) / (mounted.length - 1),
        )
      : 0;

  // A drawing that is fading out keeps the place it had in the paint order.
  const painted = mounted.map((drawing, position) => ({ drawing, position, gone: false }));
  if (leaving.length > 0) {
    painted.push(...leaving.map((drawing) => ({ drawing, position: 0, gone: true })));
    painted.sort((a, b) => a.drawing.index - b.drawing.index || Number(b.gone) - Number(a.gone));
  }

  return (
    /* Viewport — fills the workspace and handles the pointer. `dir="ltr"`: whiteboard
       elements sit at absolute coordinates (RTL page safe). */
    <div
      ref={viewportRef}
      dir="ltr"
      className="w-full h-full relative select-none"
      style={{ cursor: navigable ? (isPanning ? 'grabbing' : 'grab') : undefined }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onDoubleClick={handleDoubleClick}
    >
      {/* The one layer: the sheet rectangle and the mounted elements, as high as the rendered range. */}
      <div
        ref={layerRef}
        data-board-layer=""
        className="absolute"
        style={{
          width: canvasWidth,
          height: rows.bottom - rows.top,
          left: 0,
          top: 0,
          transform: place,
          transformOrigin: '0 0',
        }}
      >
        {sheetBottom > sheetTop && (
          <div
            data-board-sheet=""
            className={`absolute bg-white shadow-2xl border-x border-gray-200 dark:border-gray-600${
              rows.top <= 0 ? ' border-t rounded-t-lg' : ''
            }${rows.bottom >= extent ? ' border-b rounded-b-lg' : ''}`}
            style={{
              left: 0,
              top: sheetTop - origin,
              width: canvasWidth,
              height: sheetBottom - sheetTop,
            }}
          />
        )}

        {/* Empty state placeholder */}
        <AnimatePresence>
          {elements.length === 0 && !isClearing && noteInRange && (
            <motion.div
              key="placeholder"
              initial={{ opacity: 0 }}
              animate={{
                opacity: 1,
                transition: { delay: 0.25, duration: 0.4 },
              }}
              exit={{ opacity: 0, transition: { duration: 0.15 } }}
              className="absolute flex items-center justify-center"
              style={{
                left: 0,
                top: teaching.top - origin,
                width: canvasWidth,
                height: viewedHeight,
              }}
            >
              <div className="text-center text-gray-400">
                <p className="text-lg font-medium">{readyText}</p>
                <p className="text-sm mt-1">{readyHintText}</p>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Content — each element at its place relative to the render origin */}
        <div
          className="absolute"
          style={{
            left: SHEET_BORDER,
            top: SHEET_BORDER,
            right: SHEET_BORDER,
            bottom: SHEET_BORDER,
          }}
        >
          {painted.map(({ drawing, position, gone }) => (
            <ExpandableElement
              key={drawing.key}
              element={drawing.element}
              index={drawing.index}
              origin={origin}
              renderWindow={renderWindow}
              entrance={entering.has(drawing.key)}
              phase={gone ? 'leaving' : isClearing ? 'clearing' : 'present'}
              clearDelay={isClearing && !gone ? (mounted.length - 1 - position) * clearStep : 0}
              clearRotate={
                isClearing && !gone ? (position % 2 === 0 ? 1 : -1) * (2 + position * 0.4) : 0
              }
              pivot={pivot}
            />
          ))}
        </div>
      </div>
    </div>
  );
});

/**
 * Whiteboard canvas with pan, zoom, auto-fit, and bounded viewport.
 */
export type WhiteboardCanvasProps = {
  whiteboard?: Whiteboard | null;
  /** The shown board's clear animation (whiteboard plan rev 4 §5.7 W2: lecture or tutor). */
  clearing?: boolean;
  onViewModifiedChange?: (modified: boolean) => void;
  /**
   * The lecture board's record, when the shown board is the lecture's. Its `runtime` is
   * the canvas's runtime: only a record that says `expandable` is drawn by the expandable
   * branch. Without a record, or with one of the legacy runtime, the canvas draws as before.
   */
  lectureBoard?: LectureBoardState | null;
};

export const WhiteboardCanvas = forwardRef<WhiteboardCanvasHandle, WhiteboardCanvasProps>(
  function WhiteboardCanvas(
    { whiteboard, clearing: isClearing = false, onViewModifiedChange, lectureBoard },
    ref,
  ) {
    const { t } = useI18n();
    const containerRef = useRef<HTMLDivElement>(null);
    const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });

    const rawElements = whiteboard?.elements;
    const elements = useMemo(() => rawElements ?? [], [rawElements]);

    const canvasWidth = whiteboard?.viewportSize ?? 1000;
    // viewportRatio is height/width; normalize into the plausible band so an
    // inverted persisted ratio (16:9 written as width/height) can never render
    // a sheet taller than it is wide, even if it bypassed the runtime repair.
    const canvasHeight =
      canvasWidth * normalizeWhiteboardViewportRatio(whiteboard?.viewportRatio ?? 0.5625);

    const containerScale = useMemo(() => {
      if (containerSize.width === 0 || containerSize.height === 0) return 1;
      return Math.min(containerSize.width / canvasWidth, containerSize.height / canvasHeight);
    }, [containerSize.width, containerSize.height, canvasWidth, canvasHeight]);

    useEffect(() => {
      const container = containerRef.current;
      if (!container) {
        return;
      }

      const observer = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (entry) {
          setContainerSize({
            width: entry.contentRect.width,
            height: entry.contentRect.height,
          });
        }
      });
      observer.observe(container);

      // Initial measurement
      setContainerSize({ width: container.clientWidth, height: container.clientHeight });

      return () => observer.disconnect();
    }, []);

    // The expandable branch: entered only for a lecture board record of that runtime.
    if (lectureBoard?.runtime === 'expandable') {
      return (
        <div ref={containerRef} className="w-full h-full overflow-hidden">
          <ExpandableWhiteboardCanvas
            ref={ref}
            boardId={whiteboard?.id}
            canvasHeight={canvasHeight}
            canvasWidth={canvasWidth}
            containerWidth={containerSize.width}
            containerHeight={containerSize.height}
            containerScale={containerScale}
            elements={elements}
            extent={lectureBoard.extent}
            view={lectureBoard.view}
            moveLimit={lectureBoard.viewMoveMs}
            index={lectureBoard.index}
            isClearing={isClearing}
            navigable={lectureBoard.navigable === true}
            onViewModifiedChange={onViewModifiedChange}
            readyHintText={t('whiteboard.readyHint')}
            readyText={t('whiteboard.ready')}
          />
        </div>
      );
    }

    return (
      <div ref={containerRef} className="w-full h-full overflow-hidden">
        <InteractiveWhiteboardCanvas
          ref={ref}
          canvasHeight={canvasHeight}
          canvasWidth={canvasWidth}
          containerWidth={containerSize.width}
          containerHeight={containerSize.height}
          containerScale={containerScale}
          elements={elements}
          isClearing={isClearing}
          onViewModifiedChange={onViewModifiedChange}
          readyHintText={t('whiteboard.readyHint')}
          readyText={t('whiteboard.ready')}
        />
      </div>
    );
  },
);
