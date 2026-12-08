import { create } from 'zustand';
import { createSelectors } from '@/lib/utils/create-selectors';
import type { TextAttrs } from '@/lib/prosemirror/utils';
import { defaultRichTextAttrs } from '@/lib/prosemirror/utils';
import type { TextFormatPainter, ShapeFormatPainter, CreatingElement } from '@/lib/types/edit';
import type { ActionTarget, PercentageGeometry } from '@/lib/types/action';
import type { BoardBandIndex } from '@/lib/whiteboard/board-band-index';
import type { Whiteboard } from '@openmaic/dsl';

/**
 * Spotlight options
 */
export interface SpotlightOptions {
  radius?: number; // Spotlight radius (pixels)
  dimness?: number; // Background dimming level (0-1)
  transition?: number; // Transition animation duration (milliseconds)
  /** GTP DG4-WP3: a subpart of the element, drawn by the lecture overlay. */
  target?: ActionTarget;
}

/**
 * Highlight overlay options
 */
export interface HighlightOverlayOptions {
  color?: string; // Highlight color
  opacity?: number; // Highlight opacity (0-1)
  borderWidth?: number; // Border width
  animated?: boolean; // Whether to animate
}

/**
 * Laser pointer options
 */
export interface LaserOptions {
  color?: string; // Laser pointer color, default red
  duration?: number; // Duration (milliseconds)
  /** GTP DG4-WP3: a subpart of the element; the lecture overlay points at it instead. */
  target?: ActionTarget;
}

/**
 * What a lecture board operation of the expandable runtime carries: where and when it
 * started. A record keeps the token it was created under as its owner, and a write whose
 * token is not current for that owner is dropped.
 */
export interface LectureBoardToken {
  /** The playback generation of the engine when the operation started. */
  generation: number;
  /** The lecture board epoch then. */
  epoch: number;
  /** The scene the engine plays. */
  sceneId: string | null;
}

/**
 * The lecture's own board (whiteboard plan rev 4 §5.7 W2). Playback-local: it is never
 * written to `stage.whiteboard`, so a seek, a minimize or a Stage save never touches the
 * tutor's board, and the tutor's board never covers it.
 */
export interface LectureBoardState {
  sceneId: string | null;
  whiteboard: Whiteboard;
  /** A lecture phase holds the board (lecture `wb_open` until its `wb_close`). */
  open: boolean;
  clearing: boolean;
  /** The learner hid it; the slide shows until they bring it back or the phase reopens. */
  minimized: boolean;
  /**
   * GTP DG4-L5: bumped by a fence, the board's end and a playback pause; an element still
   * forming part by part completes to its final value when it changes.
   */
  settle: number;
  /**
   * The runtime that opened the board: `expandable`, or absent for the legacy runtime. Only
   * a record that says `expandable` holds the fields below and is drawn by the expandable
   * branch of the canvas. Playback-local like the whole record: never persisted, never sent.
   */
  runtime?: 'expandable';
  /** The board's height in logical units, from the state fold. Never less than the base sheet. */
  extent?: number;
  /** The teaching view: the top of the window, a logical `y`, from the state fold. */
  view?: number;
  /**
   * The longest the eased move to `view` may take, in ms: the engine bounds it by the next
   * landing it knows of, so the destination is painted before that landing. Absent: the
   * canvas's own default.
   */
  viewMoveMs?: number;
  /** The viewer may pan and zoom: true whenever the lecture is not playing. */
  navigable?: boolean;
  /** Which elements meet a vertical range, kept by the same write that changes an element. */
  index?: BoardBandIndex;
  /**
   * The token under which the record was created (an open, or a reconstruction's
   * publication) or re-owned. Only an operation whose token is current for it writes.
   */
  owner?: LectureBoardToken;
  /**
   * A board fault ended this board: it is not shown for the rest of its lifetime, and no
   * board operation opens it or writes to it. It goes with the record.
   */
  failed?: boolean;
}

/** Canvas selection intent shared by the narration timeline and edit dock. */
export type PickTarget =
  | { purpose: 'cue'; stageId: string; sceneId: string; actionId: string; cueType: string }
  | {
      purpose: 'element-ref';
      stageId: string;
      sceneId: string;
      ownerSessionId: string;
    };

/**
 * Canvas Store - Manages all UI state of the Canvas editor
 *
 * Responsibilities:
 * - Element selection state (selected, handling, editing)
 * - Canvas viewport state (zoom, drag, ruler, grid)
 * - Toolbar and panel state
 * - Element being created
 * - Rich text editing state
 * - Format painter state
 *
 * Note: Does not manage slide data (elements, background, etc.), which is managed by Scene Context
 */

// ==================== Store Interface ====================

interface CanvasState {
  // ===== Element selection state =====
  activeElementIdList: string[]; // Currently selected element IDs
  handleElementId: string; // Element being operated (drag, resize, etc.)
  activeGroupElementId: string; // Selected child element within a group
  editingElementId: string; // Element being edited (e.g., text editing)
  hiddenElementIdList: string[]; // Hidden element IDs

  // ===== Teaching feature state =====
  spotlightElementId: string; // Element focused by spotlight
  spotlightOptions: SpotlightOptions | null; // Spotlight configuration
  spotlightMode: 'pixel' | 'percentage'; // Spotlight mode: pixel or percentage
  spotlightPercentageGeometry: PercentageGeometry | null; // Percentage mode geometry info
  highlightedElementIds: string[]; // Highlighted element IDs
  highlightOptions: HighlightOverlayOptions | null; // Highlight configuration
  laserElementId: string; // Element focused by laser pointer
  laserOptions: LaserOptions | null; // Laser pointer configuration
  /** Playback rate (> 1 scales pointer/spotlight exit fades to preserve media-time retirement). */
  effectPlaybackRate: number;
  zoomTarget: { elementId: string; scale: number } | null; // Zoom target
  // Timeline "pick element on canvas" mode: when set, the editor canvas lets the
  // user click an element to bind it to the given scene action (ActionsBar cue).
  // Keyed by actionId (not a positional index) so reorder/delete while armed
  // can't rebind the wrong action.
  pickTarget: PickTarget | null;

  // ===== Canvas viewport state =====
  canvasScale: number; // Canvas actual zoom scale
  canvasPercentage: number; // Canvas percentage (used to calculate canvasScale)
  viewportSize: number; // Viewport width base (default 1000px)
  viewportRatio: number; // Viewport aspect ratio (default 0.5625, i.e. 16:9)
  canvasDragged: boolean; // Whether canvas is being dragged

  // ===== Display aids =====
  showRuler: boolean; // Show ruler
  gridLineSize: number; // Grid line size (0 means hidden)

  // ===== Toolbar and panels =====
  toolbarState: 'design' | 'ai' | 'elAnimation'; // Right toolbar state
  showSelectPanel: boolean; // Selection panel
  showSearchPanel: boolean; // Find and replace panel

  // ===== Element creation =====
  creatingElement: CreatingElement | null; // Element being created (needs draw-to-insert)
  creatingCustomShape: boolean; // Drawing custom shape (arbitrary polygon)

  // ===== Editing state =====
  isScaling: boolean; // Element scaling in progress
  clipingImageElementId: string; // Image being cropped
  richTextAttrs: TextAttrs; // Rich text editing state

  // ===== Format painter =====
  textFormatPainter: TextFormatPainter | null; // Text format painter
  shapeFormatPainter: ShapeFormatPainter | null; // Shape format painter

  // ===== Video playback =====
  playingVideoElementId: string; // Video element currently playing

  // ===== Whiteboard =====
  whiteboardOpen: boolean; // Whether whiteboard is open
  whiteboardClearing: boolean; // Whiteboard clear animation in progress
  whiteboardManualVisibilityRevision: number;
  runtimeWhiteboardProjection: {
    stageId: string;
    lastSeq: number | null;
    whiteboard: Whiteboard | null;
  } | null;
  runtimeWhiteboardProjectionGeneration: number;
  /** The lecture's own board (whiteboard plan rev 4 §5.7 W2); never part of the Stage. */
  lectureBoard: LectureBoardState | null;

  // ===== Other =====
  thumbnailsFocus: boolean; // Whether left thumbnail area is focused
  editorAreaFocus: boolean; // Whether editor area is focused
  disableHotkeys: boolean; // Whether hotkeys are disabled
  selectedTableCells: string[]; // Selected table cells

  // ===== Actions =====

  // ----- Element selection -----
  setActiveElementIdList: (ids: string[]) => void;
  setHandleElementId: (id: string) => void;
  setActiveGroupElementId: (id: string) => void;
  setEditingElementId: (id: string) => void;
  setHiddenElementIdList: (ids: string[]) => void;
  clearSelection: () => void; // Clear all selections

  // ----- Canvas viewport -----
  setCanvasScale: (scale: number) => void;
  setCanvasPercentage: (percentage: number) => void;
  setViewportSize: (size: number) => void;
  setViewportRatio: (ratio: number) => void;
  setCanvasDragged: (dragged: boolean) => void;

  // ----- Display aids -----
  setRulerState: (show: boolean) => void;
  setGridLineSize: (size: number) => void;

  // ----- Toolbar and panels -----
  setToolbarState: (state: 'design' | 'ai') => void;
  setSelectPanelState: (show: boolean) => void;
  setSearchPanelState: (show: boolean) => void;

  // ----- Element creation -----
  setCreatingElement: (element: CreatingElement | null) => void;
  setCreatingCustomShapeState: (creating: boolean) => void;

  // ----- Editing state -----
  setScalingState: (isScaling: boolean) => void;
  setClipingImageElementId: (id: string) => void;
  setRichtextAttrs: (attrs: TextAttrs) => void;

  // ----- Format painter -----
  setTextFormatPainter: (painter: TextFormatPainter | null) => void;
  setShapeFormatPainter: (painter: ShapeFormatPainter | null) => void;

  // ----- Video playback -----
  playVideo: (elementId: string) => void;
  pauseVideo: () => void;

  // ----- Whiteboard -----
  setWhiteboardOpen: (open: boolean) => void;
  setWhiteboardOpenManually: (open: boolean) => void;
  setWhiteboardClearing: (clearing: boolean) => void;
  beginRuntimeWhiteboardProjection: (stageId: string) => number;
  setRuntimeWhiteboardProjection: (projection: {
    stageId: string;
    lastSeq: number | null;
    whiteboard: Whiteboard | null;
  }) => void;
  clearRuntimeWhiteboardProjection: () => void;
  setLectureBoard: (board: LectureBoardState | null) => void;

  // ----- Other -----
  setThumbnailsFocus: (focus: boolean) => void;
  setEditorAreaFocus: (focus: boolean) => void;
  setDisableHotkeysState: (disable: boolean) => void;
  setSelectedTableCells: (cells: string[]) => void;

  // ----- Teaching features -----
  setSpotlight: (elementId: string, options?: SpotlightOptions) => void;
  clearSpotlight: () => void;
  setSpotlightPercentage: (
    elementId: string,
    geometry: PercentageGeometry,
    options?: SpotlightOptions,
  ) => void;
  setHighlight: (elementIds: string[], options?: HighlightOverlayOptions) => void;
  clearHighlight: () => void;
  setLaser: (elementId: string, options?: LaserOptions) => void;
  clearLaser: () => void;
  setEffectPlaybackRate: (rate: number) => void;
  setPickTarget: (target: PickTarget | null) => void;
  setZoom: (elementId: string, scale: number) => void;
  clearZoom: () => void;
  clearAllEffects: () => void;

  // ----- Batch operations -----
  resetCanvasState: () => void; // Reset Canvas state (used when switching scenes)
}

// ==================== Initial State ====================

const initialState = {
  // Element selection
  activeElementIdList: [],
  handleElementId: '',
  activeGroupElementId: '',
  editingElementId: '',
  hiddenElementIdList: [],

  // Canvas viewport
  canvasScale: 1,
  canvasPercentage: 90,
  viewportSize: 1000,
  viewportRatio: 0.5625, // 16:9
  canvasDragged: false,

  // Display aids
  showRuler: false,
  gridLineSize: 0,

  // Toolbar and panels
  toolbarState: 'ai' as const,
  showSelectPanel: false,
  showSearchPanel: false,

  // Element creation
  creatingElement: null,
  creatingCustomShape: false,

  // Editing state
  isScaling: false,
  clipingImageElementId: '',
  richTextAttrs: defaultRichTextAttrs,

  // Format painter
  textFormatPainter: null,
  shapeFormatPainter: null,

  // Video playback
  playingVideoElementId: '',

  // Whiteboard
  whiteboardOpen: false,
  whiteboardClearing: false,
  whiteboardManualVisibilityRevision: 0,
  runtimeWhiteboardProjection: null,
  runtimeWhiteboardProjectionGeneration: 0,
  lectureBoard: null,

  // Other: false,
  editorAreaFocus: false,
  thumbnailsFocus: false,
  disableHotkeys: false,
  selectedTableCells: [],

  // Teaching features
  spotlightElementId: '',
  spotlightOptions: null,
  spotlightMode: 'pixel' as const,
  spotlightPercentageGeometry: null,
  highlightedElementIds: [],
  highlightOptions: null,
  laserElementId: '',
  laserOptions: null,
  effectPlaybackRate: 1,
  zoomTarget: null,
  pickTarget: null,
};

// ==================== Store Implementation ====================

const useCanvasStoreBase = create<CanvasState>((set, get) => ({
  ...initialState,

  // ===== Element Selection Actions =====

  setActiveElementIdList: (ids) => {
    set({ activeElementIdList: ids });
    // Auto-set handleElementId: set to that element for single select, empty for multi-select or none
    if (ids.length === 1) {
      set({ handleElementId: ids[0] });
    } else if (ids.length === 0) {
      set({ handleElementId: '' });
    }
    // Auto-switch to design panel when elements are selected
    if (ids.length > 0) {
      set({ toolbarState: 'design' });
    }
  },

  setHandleElementId: (id) => set({ handleElementId: id }),

  setActiveGroupElementId: (id) => set({ activeGroupElementId: id }),

  setEditingElementId: (id) => set({ editingElementId: id }),

  setHiddenElementIdList: (ids) => set({ hiddenElementIdList: ids }),

  clearSelection: () => {
    set({
      activeElementIdList: [],
      handleElementId: '',
      activeGroupElementId: '',
      editingElementId: '',
    });
  },

  // ===== Canvas Viewport Actions =====

  setCanvasScale: (scale) => set({ canvasScale: scale }),

  setCanvasPercentage: (percentage) => set({ canvasPercentage: percentage }),

  setViewportSize: (size) => set({ viewportSize: size }),

  setViewportRatio: (ratio) => set({ viewportRatio: ratio }),

  setCanvasDragged: (dragged) => set({ canvasDragged: dragged }),

  // ===== Display Aids Actions =====

  setRulerState: (show) => set({ showRuler: show }),

  setGridLineSize: (size) => set({ gridLineSize: size }),

  // ===== Toolbar and Panel Actions =====

  setToolbarState: (toolbarState) => set({ toolbarState }),

  setSelectPanelState: (show) => set({ showSelectPanel: show }),

  setSearchPanelState: (show) => set({ showSearchPanel: show }),

  // ===== Element Creation Actions =====

  setCreatingElement: (element) => set({ creatingElement: element }),

  setCreatingCustomShapeState: (creating) => set({ creatingCustomShape: creating }),

  // ===== Editing State Actions =====

  setScalingState: (isScaling) => set({ isScaling }),

  setClipingImageElementId: (id) => set({ clipingImageElementId: id }),

  setRichtextAttrs: (attrs) => set({ richTextAttrs: attrs }),

  // ===== Format Painter Actions =====

  setTextFormatPainter: (painter) => set({ textFormatPainter: painter }),

  setShapeFormatPainter: (painter) => set({ shapeFormatPainter: painter }),

  // ===== Video Playback Actions =====

  playVideo: (elementId) => set({ playingVideoElementId: elementId }),

  pauseVideo: () => set({ playingVideoElementId: '' }),

  // ===== Whiteboard Actions =====

  setWhiteboardOpen: (open) => set({ whiteboardOpen: open }),
  setWhiteboardOpenManually: (open) =>
    set((state) => ({
      whiteboardOpen: open,
      whiteboardManualVisibilityRevision: state.whiteboardManualVisibilityRevision + 1,
    })),
  setWhiteboardClearing: (clearing) => set({ whiteboardClearing: clearing }),
  beginRuntimeWhiteboardProjection: (stageId) => {
    const generation = get().runtimeWhiteboardProjectionGeneration + 1;
    set((state) => ({
      runtimeWhiteboardProjectionGeneration: generation,
      ...(state.runtimeWhiteboardProjection?.stageId === stageId
        ? {}
        : { runtimeWhiteboardProjection: null }),
    }));
    return generation;
  },
  setRuntimeWhiteboardProjection: (projection) => set({ runtimeWhiteboardProjection: projection }),
  clearRuntimeWhiteboardProjection: () =>
    set((state) => ({
      runtimeWhiteboardProjection: null,
      runtimeWhiteboardProjectionGeneration: state.runtimeWhiteboardProjectionGeneration + 1,
    })),
  setLectureBoard: (board) => set({ lectureBoard: board }),
  setEffectPlaybackRate: (rate) =>
    set({ effectPlaybackRate: rate > 0 && Number.isFinite(rate) ? rate : 1 }),

  // ===== Other Actions =====

  setThumbnailsFocus: (focus) => set({ thumbnailsFocus: focus }),

  setEditorAreaFocus: (focus) => set({ editorAreaFocus: focus }),

  setDisableHotkeysState: (disable) => set({ disableHotkeys: disable }),

  setSelectedTableCells: (cells) => set({ selectedTableCells: cells }),

  // ===== Teaching Feature Actions =====

  setSpotlight: (elementId, options = {}) => {
    set({
      spotlightElementId: elementId,
      spotlightMode: 'pixel',
      spotlightOptions: {
        radius: 200,
        dimness: 0.7,
        transition: 300,
        ...options,
      },
      spotlightPercentageGeometry: null,
    });
  },

  setSpotlightPercentage: (elementId, geometry, options = {}) => {
    set({
      spotlightElementId: elementId,
      spotlightMode: 'percentage',
      spotlightPercentageGeometry: geometry,
      spotlightOptions: {
        dimness: 0.7,
        transition: 300,
        ...options,
      },
    });
  },

  clearSpotlight: () => {
    set({
      spotlightElementId: '',
      spotlightOptions: null,
      spotlightMode: 'pixel',
      spotlightPercentageGeometry: null,
    });
  },

  setHighlight: (elementIds, options = {}) => {
    set({
      highlightedElementIds: elementIds,
      highlightOptions: {
        color: '#ff6b6b',
        opacity: 0.3,
        borderWidth: 3,
        animated: true,
        ...options,
      },
    });
  },

  clearHighlight: () => {
    set({
      highlightedElementIds: [],
      highlightOptions: null,
    });
  },

  setLaser: (elementId, options = {}) => {
    set({
      laserElementId: elementId,
      laserOptions: {
        color: '#ff0000',
        duration: 3000,
        ...options,
      },
    });
  },

  clearLaser: () => {
    set({
      laserElementId: '',
      laserOptions: null,
    });
  },

  setPickTarget: (target) => set({ pickTarget: target }),

  setZoom: (elementId, scale) => {
    set({
      zoomTarget: { elementId, scale },
    });
  },

  clearZoom: () => {
    set({
      zoomTarget: null,
    });
  },

  clearAllEffects: () => {
    set({
      spotlightElementId: '',
      spotlightOptions: null,
      spotlightMode: 'pixel',
      spotlightPercentageGeometry: null,
      highlightedElementIds: [],
      highlightOptions: null,
      laserElementId: '',
      laserOptions: null,
      zoomTarget: null,
      pickTarget: null,
      // Note: playingVideoElementId intentionally NOT cleared here.
      // Video playback has its own lifecycle (playVideo/pauseVideo/onEnded)
      // and must not be interrupted by visual effect auto-clear timers.
    });
  },

  // ===== Batch Operations =====

  resetCanvasState: () => {
    const runtimeWhiteboardProjection = get().runtimeWhiteboardProjection;
    const runtimeWhiteboardProjectionGeneration = get().runtimeWhiteboardProjectionGeneration;
    const whiteboardManualVisibilityRevision = get().whiteboardManualVisibilityRevision;
    set({
      ...initialState,
      // Preserve viewport settings
      viewportSize: get().viewportSize,
      viewportRatio: get().viewportRatio,
      runtimeWhiteboardProjection,
      runtimeWhiteboardProjectionGeneration,
      whiteboardManualVisibilityRevision,
    });
  },
}));

// Enhance store with selectors, supporting store.use.xxx() syntax
export const useCanvasStore = createSelectors(useCanvasStoreBase);
