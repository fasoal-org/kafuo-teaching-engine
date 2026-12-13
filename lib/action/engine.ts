/**
 * ActionEngine — Unified execution layer for all agent actions.
 *
 * Replaces the 28 Vercel AI SDK tools in ai-tools.ts with a single engine
 * that both online (streaming) and offline (playback) paths share.
 *
 * Two execution modes:
 * - Fire-and-forget: spotlight, laser — dispatch and return immediately
 * - Synchronous: speech, whiteboard, discussion — await completion
 */

import type { StageStore } from '@/lib/api/stage-api';
import { createStageAPI } from '@/lib/api/stage-api';
import { useCanvasStore } from '@/lib/store/canvas';
import { useWhiteboardHistoryStore } from '@/lib/store/whiteboard-history';
import { useMediaGenerationStore, type MediaTask } from '@/lib/store/media-generation';
import type { AudioPlayer } from '@/lib/utils/audio-player';
import type { LegacySpeechAction } from '@/lib/types/action';
import type {
  Action,
  SpotlightAction,
  LaserAction,
  SpeechAction,
  PlayVideoAction,
  WbDrawTextAction,
  WbDrawShapeAction,
  WbDrawChartAction,
  WbDrawLatexAction,
  WbDrawTableAction,
  WbDeleteAction,
  WbTransformAction,
  WbDrawLineAction,
  WbDrawCodeAction,
  WbEditCodeAction,
  WidgetHighlightAction,
  WidgetSetStateAction,
  WidgetAnnotationAction,
  WidgetRevealAction,
  AnnotateAction,
  RevealAction,
} from '@/lib/types/action';
import type { CodeLine, PPTElement, PPTVideoElement, WbReferAction } from '@openmaic/dsl';
import {
  BOARD_CONNECTOR_LABEL_SIZE,
  BOARD_CONNECTOR_RELATIONS,
  BOARD_ELEMENT_ID,
  boardConnectorEndpoints,
  boardConnectorLabelBox,
  boardConnectorLabelId,
  type BoardBox,
  type BoardFormat,
} from '@openmaic/dsl';
import { applyLectureMark, resetLectureMarks } from '@/lib/store/lecture-marks';
import {
  resolveVideoMediaForElement,
  type VideoMediaTaskResolution,
} from '@/lib/media/media-task-resolution';
import {
  EFFECT_FALLBACK_MS,
  type EffectKind,
  MAX_VIDEO_WAIT_MS,
  WB_OPEN_MS,
  WB_DRAW_MS,
  WB_EDIT_MS,
  WB_DELETE_MS,
  WB_CLOSE_MS,
  WIDGET_MS,
  wbDrawCodeMs,
  wbClearMs,
} from '@/lib/choreography';
import katex from 'katex';
import { createLogger } from '@/lib/logger';
import {
  addLectureBoardElement,
  closeLectureBoard,
  deleteLectureBoardElement,
  emptyLectureBoard,
  endLectureBoard,
  isLectureBoardOpen,
  LECTURE_WB_OPEN_MS,
  lectureBoardElements,
  lectureBoardEpoch,
  lectureBoardFailed,
  lectureBoardTakes,
  legacyLectureBoardRuntime,
  openLectureBoard,
  setLectureBoardClearing,
  updateLectureBoardElement,
  type LectureBoardDraft,
  type LectureBoardRuntime,
  type LectureBoardRuntimeProvider,
  type LectureBoardScope,
  type LectureBoardToken,
} from './lecture-board';
import { lectureFormationOf } from './lecture-board-formation';

/**
 * The board one Action writes to (whiteboard plan rev 4 §5.7 W2): the lecture's own board
 * for a lecture-origin Action, the Stage's (tutor) board otherwise.
 */
interface BoardTarget {
  readonly elements: readonly PPTElement[];
  add(element: PPTElement): void;
  update(element: PPTElement): void;
  remove(elementId: string): void;
  find(elementId: string): PPTElement | undefined;
  empty(): void;
  setClearing(clearing: boolean): void;
}

const log = createLogger('ActionEngine');

// ==================== SVG Paths for Shapes ====================

const SHAPE_PATHS: Record<string, string> = {
  rectangle: 'M 0 0 L 1000 0 L 1000 1000 L 0 1000 Z',
  circle: 'M 500 0 A 500 500 0 1 1 499 0 Z',
  triangle: 'M 500 0 L 1000 1000 L 0 1000 Z',
};

// ==================== Helpers ====================

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const COMMON_LATEX_COMMAND =
  /\\(?:alpha|beta|cdot|delta|dfrac|frac|gamma|infty|int|lambda|left|lim|mu|neq|omega|pi|pm|prod|rightarrow|right|sigma|sqrt|sum|text|tfrac|theta|times)\b/;

function getDelimitedLatex(content: string): string | null {
  const trimmed = content.trim();

  if (trimmed.length > 4 && trimmed.startsWith('$$') && trimmed.endsWith('$$')) {
    return trimmed.slice(2, -2).trim();
  }
  if (
    trimmed.length > 2 &&
    trimmed.startsWith('$') &&
    trimmed.endsWith('$') &&
    !trimmed.startsWith('$$') &&
    !trimmed.endsWith('$$')
  ) {
    return trimmed.slice(1, -1).trim();
  }

  return null;
}

function getLikelyLatexMath(content: string): string | null {
  const trimmed = content.trim();
  if (!trimmed || trimmed.startsWith('<')) return null;

  const delimitedLatex = getDelimitedLatex(trimmed);
  if (delimitedLatex !== null) return delimitedLatex;
  if (/^[A-Za-z]:\\/.test(trimmed)) return null;
  if (COMMON_LATEX_COMMAND.test(trimmed) || /[_^]\{/.test(trimmed)) return trimmed;

  const commands = trimmed.match(/\\[A-Za-z]+/g) ?? [];
  if (commands.length === 0) return null;
  if (commands.length === 1) {
    return /\\[A-Za-z]+\s*\{[^{}]*\}/.test(trimmed) ? trimmed : null;
  }
  if (!/[=+\-*/^_{}]/.test(trimmed)) return null;

  const commandCharacters = commands.reduce((total, command) => total + command.length, 0);
  return commandCharacters / trimmed.length >= 0.15 ? trimmed : null;
}

// ==================== Lecture-origin board values (whiteboard plan rev 4 §5.6) ====================

const HEX_COLOUR = /^#[0-9a-fA-F]{6}$/;
const LINE_POINTS = new Set(['|', '|arrow', 'arrow|', 'arrow|arrow']);

/** Lecture text is always text: `& < > " '` are escaped before any HTML sink. */
function escapeBoardText(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

const colourOr = (value: unknown, fallback: string): string =>
  typeof value === 'string' && HEX_COLOUR.test(value) ? value : fallback;

/** Every required geometry field finite, and every optional one absent or finite. */
function finiteGeometry(action: object, required: string[], optional: string[] = []): boolean {
  const fields = action as Record<string, unknown>;
  const finite = (key: string) => typeof fields[key] === 'number' && Number.isFinite(fields[key]);
  return (
    required.every(finite) && optional.every((key) => fields[key] === undefined || finite(key))
  );
}

/**
 * GTP DG4-L6 T1: the id of a connector's label element (owned by the connector): the
 * shared `boardConnectorLabelId` of `@openmaic/dsl`, which the state fold lists it under.
 */
const connectorLabelId = boardConnectorLabelId;

/** GTP DG4-L6 T1: a drawn board element's box (a line's bounding box), or null. */
function elementBox(element: PPTElement | undefined): BoardBox | null {
  if (!element) return null;
  const el = element as unknown as Record<string, unknown>;
  const n = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : NaN);
  if (element.type === 'line') {
    const start = Array.isArray(el.start) ? el.start : [];
    const end = Array.isArray(el.end) ? el.end : [];
    const xs = [n(el.left) + n(start[0]), n(el.left) + n(end[0])];
    const ys = [n(el.top) + n(start[1]), n(el.top) + n(end[1])];
    if ([...xs, ...ys].some(Number.isNaN)) return null;
    return {
      x: Math.min(...xs),
      y: Math.min(...ys),
      width: Math.max(Math.abs(xs[0]! - xs[1]!), 1),
      height: Math.max(Math.abs(ys[0]! - ys[1]!), 1),
    };
  }
  const box = { x: n(el.left), y: n(el.top), width: n(el.width), height: n(el.height) };
  return Object.values(box).some(Number.isNaN) ? null : box;
}

/** A line segment in board coordinates. */
interface LineSegment {
  startX: number;
  startY: number;
  endX: number;
  endY: number;
}

/** A line element's placement: left/top at the minimum, start/end relative to it. */
function linePlacement(segment: LineSegment): {
  left: number;
  top: number;
  start: [number, number];
  end: [number, number];
} {
  const left = Math.min(segment.startX, segment.endX);
  const top = Math.min(segment.startY, segment.endY);
  return {
    left,
    top,
    start: [segment.startX - left, segment.startY - top],
    end: [segment.endX - left, segment.endY - top],
  };
}

/**
 * GTP DG4-L6 T1: a connector label's place, beside the connector's midpoint (the shared
 * placement of `@openmaic/dsl`, `boardConnectorLabelBox`).
 */
function connectorLabelPlace(segment: LineSegment): { left: number; top: number } {
  const box = boardConnectorLabelBox(segment);
  return { left: box.x, top: box.y };
}

/** Where the label `labelId` of a connector drawn along `segment` is placed. */
type LabelPlace = (labelId: string, segment: LineSegment) => { left: number; top: number };

/** A drawn line element's segment in board coordinates, or null. */
function lineSegmentOf(element: PPTElement | undefined): LineSegment | null {
  if (element?.type !== 'line') return null;
  const el = element as unknown as Record<string, unknown>;
  const start = Array.isArray(el.start) ? el.start : [];
  const end = Array.isArray(el.end) ? el.end : [];
  const values = [
    Number(el.left) + Number(start[0]),
    Number(el.top) + Number(start[1]),
    Number(el.left) + Number(end[0]),
    Number(el.top) + Number(end[1]),
  ];
  if (values.some((value) => !Number.isFinite(value))) return null;
  const [startX, startY, endX, endY] = values as [number, number, number, number];
  return { startX, startY, endX, endY };
}

/**
 * GT-10 (VIX-08): the targets a lecture connector is bound to, kept on its line element
 * when it is drawn, so a later move of a target can re-route it.
 */
interface ConnectorBinding {
  from: string;
  to: string;
}

function connectorBindingOf(element: PPTElement | undefined): ConnectorBinding | null {
  if (element?.type !== 'line') return null;
  const binding = (element as unknown as { connector?: Partial<ConnectorBinding> }).connector;
  return binding && typeof binding.from === 'string' && typeof binding.to === 'string'
    ? { from: binding.from, to: binding.to }
    : null;
}

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * GT-10 (VIX-08): the board elements that change after `movedId` changed in place.
 * - Every connector bound to it is re-routed from its targets' current boxes, by the same
 *   rule as when it was drawn (`boardConnectorEndpoints`); its owned label follows.
 * - A re-routed connector can itself be a target, so this repeats (each element once).
 * - A connector whose other target is gone stays as drawn.
 * - A connector that moved by itself keeps its new place; its owned label goes with it.
 * Pure: the same input gives the same result, so linear play, a seek replay and a resume
 * rebuild reach the same geometry.
 *
 * `labelPlace` is where a followed label goes: the legacy place beside the midpoint unless
 * the caller gives another (the expandable runtime, for a board not in the legacy format).
 */
function connectorsFollowing(
  elements: readonly PPTElement[],
  movedId: string,
  labelPlace: LabelPlace = (_labelId, segment) => connectorLabelPlace(segment),
): PPTElement[] {
  const current = new Map(elements.map((element) => [element.id, element]));
  const changed = new Map<string, PPTElement>();
  const write = (element: PPTElement) => {
    current.set(element.id, element);
    changed.set(element.id, element);
  };
  const placeLabelOf = (line: PPTElement) => {
    const label = current.get(connectorLabelId(line.id));
    const segment = lineSegmentOf(line);
    if (!label || !segment) return;
    const place = labelPlace(label.id, segment);
    const was = label as unknown as { left: number; top: number };
    if (was.left !== place.left || was.top !== place.top) {
      write({ ...label, ...place } as PPTElement);
    }
  };
  const moved = current.get(movedId);
  if (moved && connectorBindingOf(moved)) placeLabelOf(moved);
  const queue = [movedId];
  const visited = new Set<string>();
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (visited.has(id)) continue;
    visited.add(id);
    for (const element of [...current.values()]) {
      const binding = connectorBindingOf(element);
      if (!binding || visited.has(element.id)) continue;
      if (binding.from !== id && binding.to !== id) continue;
      const from = elementBox(current.get(binding.from));
      const to = elementBox(current.get(binding.to));
      if (!from || !to) continue;
      const placement = linePlacement(boardConnectorEndpoints(from, to));
      const el = element as unknown as Record<string, unknown>;
      if (
        el.left === placement.left &&
        el.top === placement.top &&
        sameJson(el.start, placement.start) &&
        sameJson(el.end, placement.end)
      ) {
        continue;
      }
      const next = { ...element, ...placement } as PPTElement;
      write(next);
      placeLabelOf(next);
      queue.push(element.id);
    }
  }
  return [...changed.values()];
}

/** A rectangular table of strings, checked before any row is mapped. */
function isStringTable(data: unknown): data is string[][] {
  if (!Array.isArray(data) || data.length === 0 || !Array.isArray(data[0])) return false;
  const width = (data[0] as unknown[]).length;
  return data.every(
    (row) =>
      Array.isArray(row) && row.length === width && row.every((cell) => typeof cell === 'string'),
  );
}

/** Convert raw code string to CodeLine array with unique IDs */
function codeToLines(code: string): CodeLine[] {
  return code.split('\n').map((content, i) => ({
    id: `L${i + 1}`,
    content,
  }));
}

let lineIdCounter = 0;
/** Generate unique line IDs for newly inserted lines */
function generateLineIds(count: number): string[] {
  return Array.from({ length: count }, () => `L_${++lineIdCounter}_${Date.now().toString(36)}`);
}

/** Resolve the video element and its renderer-equivalent media binding for an action. */
export function resolveActionVideoMedia(
  stageStore: StageStore,
  tasks: Readonly<Record<string, MediaTask>>,
  elementId: string,
): VideoMediaTaskResolution<MediaTask> | undefined {
  const { stage, scenes, currentSceneId } = stageStore.getState();
  const orderedScenes = currentSceneId
    ? [
        scenes.find((scene) => scene.id === currentSceneId),
        ...scenes.filter((scene) => scene.id !== currentSceneId),
      ]
    : scenes;

  for (const scene of orderedScenes) {
    if (!scene || scene.content.type !== 'slide') continue;
    const element = scene.content.canvas.elements.find(
      (candidate): candidate is PPTVideoElement =>
        candidate.id === elementId && candidate.type === 'video',
    );
    if (element) return resolveVideoMediaForElement(tasks, element, stage?.id);
  }
  return undefined;
}

/**
 * Renderer-aligned playability: a task is playable only once its bytes exist
 * (`done` + objectUrl). A deferred restore is `done` without an objectUrl and
 * the renderer still treats it as pending (`resolveMediaRef` maps it to
 * 'pending'), so starting playback in that state would set
 * playingVideoElementId while no <video> exists — and the later hydration
 * would not retrigger play, leaving the action stuck until its timeout.
 */
function isPlayableVideoTask(task: MediaTask): boolean {
  return task.status === 'done' && !!task.objectUrl;
}

// ==================== ActionEngine ====================

/** Callback for sending messages to widget iframe */
export type WidgetMessageCallback = (type: string, payload: Record<string, unknown>) => void;

/**
 * How long a spotlight / laser stays (DG1-WP2), decided by the caller from the action
 * list (`planEffectLifetime`). Without it an effect keeps the fixed fallback.
 */
export interface EffectLifetimeOptions {
  /** Cleared by `releaseSpeechHeldEffects()` (the end of the following speech). */
  holdUntilSpeechEnd: boolean;
  /** Media-time cap (ms) from now, or `null` for none. */
  capMs: number | null;
  /** Playback speed; a cap lasts `capMs / speed` of wall time. Default 1. */
  speed?: number;
}

export interface ActionExecutionOptions {
  silent?: boolean;
  signal?: AbortSignal;
  effectLifetime?: EffectLifetimeOptions;
  /**
   * Set only by `PlaybackEngine` (whiteboard plan rev 4 §5.6): lecture board Actions
   * render from checked values and escaped text, and own the board (§5.7). The chat
   * engine never sets it, so its rendering is unchanged.
   */
  origin?: 'lecture';
  /**
   * GTP DG4-L5 (WP2): set only by `PlaybackEngine` when linear play draws a lecture
   * drawing. A lecture text or formula with a checked `formation` is then written with
   * its pre-rendered frames, and (GTP DG4-L6 T3) a `wb_transform` keeps the value it
   * replaced for the cross-fade; a silent replay, a flush or the chat engine never sets
   * it, so the element is final at once.
   */
  formation?: 'animate';
  /**
   * GTP V1.1 E2 (WB01): the wall ms per formation part, fitted by `PlaybackEngine` to the
   * clip the drawing lands in and to the playback speed. Absent: the authored `partMs`.
   */
  formationPartMs?: number;
  /**
   * GTP V1.1 E2: the playback speed, set by `PlaybackEngine` on a lecture `wb_open`, whose
   * open wait is media time (`LECTURE_WB_OPEN_MS ÷ speed`). Absent: 1.
   */
  speed?: number;
  /**
   * Set only by `PlaybackEngine`, on every lecture board operation of a board lifetime of
   * the expandable runtime. Absent: the legacy runtime, whose executors are unchanged.
   */
  expandable?: ExpandableBoardOperation;
}

/** What a lecture board operation of the expandable runtime carries. */
export interface ExpandableBoardOperation {
  /**
   * The format of the board the operation belongs to. Only the derived placement of a
   * connector's label reads it: a stored `groupId` changes no drawing's geometry.
   */
  format: BoardFormat;
  /**
   * A reconstruction's draft. The operation reads and writes that record and never the
   * store: its board target, its open and close, and its read of the open state.
   */
  draft?: LectureBoardDraft;
  /**
   * The operation's token: where and when the playback engine started it. Every write of
   * the operation to the lecture board carries it, its open and its close included, and a
   * write whose token is no longer current for the board is dropped. So nothing an
   * operation does after a wait lands on a board that replaced its own.
   */
  token?: LectureBoardToken;
  /**
   * Where the state fold puts a connector's label once this operation has landed, by the
   * label's id. The fold places it against what is on the board when its connector appears
   * and again when the connector is routed again. Read for a board that is not in the
   * legacy format; a legacy-format board keeps the legacy place.
   */
  labelBox?: (labelId: string) => BoardBox | null;
}

/** The wall ms per part a formed lecture element animates with (E2 WB01). */
function formationPartMs(authored: number, options: ActionExecutionOptions): number {
  const fitted = options.formationPartMs;
  return typeof fitted === 'number' && Number.isFinite(fitted) && fitted > 0 ? fitted : authored;
}

/**
 * GTP V1.1 E2 (media-time authority): the active narration clip, read by the playback
 * engine from `AudioPlayer.getCurrentTime()`. `clip` identifies one clip; `ms` is its
 * media position. `null` when no clip plays (reading timer, gaps, live chat).
 */
export type MediaClock = () => { clip: number; ms: number } | null;

/** One live effect's lifetime: its speech hold and its pausable cap timer. */
interface LiveEffect {
  token: number;
  held: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  /**
   * MEDIA ms left on the cap at `startedAt` (kept while paused), or `null` for no cap.
   * GTP V1.1 E2: media, not wall, so a speed change (also while paused) only changes the
   * divisor the next timer uses.
   */
  remainingMs: number | null;
  /** Wall time the remaining cap was last measured at. */
  startedAt: number;
  /** The playback speed the running timer was armed with. */
  speed: number;
  /** The clip position the remaining cap was last measured at, when a clip played. */
  clipAt: { clip: number; ms: number } | null;
}

/** A cap timer that fires this close to its media deadline clears (clock granularity). */
const MEDIA_CAP_TOLERANCE_MS = 20;

export class ActionEngine {
  private stageStore: StageStore;
  private stageAPI: ReturnType<typeof createStageAPI>;
  private audioPlayer: AudioPlayer | null;
  // DG1-WP2: each effect kind has its own lifetime (a spotlight and a laser coexist).
  // `effectToken` fences timers: a callback whose token is stale changes nothing.
  private liveEffects: Partial<Record<EffectKind, LiveEffect>> = {};
  private effectToken = 0;
  private effectsPaused = false;
  /** GTP V1.1 E-review: the live effects' clip is loading (`holdEffectClocks`). */
  private effectClocksHeld = false;
  /** GTP V1.1 E2: the playback speed live caps run at (set by `setEffectSpeed`). */
  private effectSpeed = 1;
  /** GTP V1.1 E2: the active clip's media clock, set by `PlaybackEngine` only. */
  private mediaClock: MediaClock | null = null;
  private widgetMessageCallback: WidgetMessageCallback | null = null;
  /**
   * The scene this playback engine plays (whiteboard plan §5.7 W2). The previous scene's
   * engine keeps playing for a moment after a switch, until the new scene stops it: its
   * lecture writes never land once another scene is current. Null for the chat engine.
   */
  private lectureSceneId: string | null;
  /** Says which runtime a lecture board lifetime runs; the default answers `legacy`. */
  private lectureBoardRuntime: LectureBoardRuntimeProvider;
  /** The runtime of the lecture board lifetime in progress. */
  private lectureRuntime: LectureBoardRuntime = 'legacy';

  constructor(
    stageStore: StageStore,
    audioPlayer?: AudioPlayer | null,
    widgetMessageCallback?: WidgetMessageCallback | null,
    lectureSceneId?: string | null,
    lectureBoardRuntime: LectureBoardRuntimeProvider = legacyLectureBoardRuntime,
  ) {
    this.stageStore = stageStore;
    this.stageAPI = createStageAPI(stageStore);
    this.audioPlayer = audioPlayer ?? null;
    this.widgetMessageCallback = widgetMessageCallback ?? null;
    this.lectureSceneId = lectureSceneId ?? null;
    this.lectureBoardRuntime = lectureBoardRuntime;
  }

  /**
   * A lecture board lifetime starts (a slide entry, a seek, a replay, a resume): the runtime
   * provider is called once and its answer is kept until the next lifetime starts. Called by
   * `PlaybackEngine`, which starts the lifetime, when its own provider answered `expandable`.
   * A board operation is of the expandable runtime only when it says so and this answer is
   * `expandable` too; in every other case the engine is the legacy runtime.
   */
  beginLectureBoardLifetime(): LectureBoardRuntime {
    this.lectureRuntime = this.lectureBoardRuntime() === 'expandable' ? 'expandable' : 'legacy';
    return this.lectureRuntime;
  }

  /** What `options` carries of the expandable runtime, when this operation runs on it. */
  private expandableOperation(options: ActionExecutionOptions): ExpandableBoardOperation | null {
    return options.origin === 'lecture' && this.lectureRuntime === 'expandable'
      ? (options.expandable ?? null)
      : null;
  }

  private currentSceneId(): string | null {
    return this.stageStore.getState()?.currentSceneId ?? null;
  }

  /** A lecture write of a scene that is no longer current (see `lectureSceneId`). */
  private isStaleLectureScene(): boolean {
    return this.lectureSceneId !== null && this.lectureSceneId !== this.currentSceneId();
  }

  /**
   * Whether the scene this engine plays is still the one shown. `PlaybackEngine` asks it on
   * the expandable runtime before it publishes or fails a board that is not in the store yet.
   */
  lectureSceneIsCurrent(): boolean {
    return !this.isStaleLectureScene();
  }

  /**
   * Where an operation of the expandable runtime writes and under which token: its draft
   * in a reconstruction, else the store's board, which checks the token. Null for the
   * legacy runtime, whose writes take no scope.
   */
  private lectureScope(options: ActionExecutionOptions): LectureBoardScope | null {
    const expandable = this.expandableOperation(options);
    if (!expandable) return null;
    return {
      ...(expandable.draft ? { draft: expandable.draft } : {}),
      ...(expandable.token ? { token: expandable.token } : {}),
    };
  }

  /**
   * One validity line of a board executor: a code, never content. An operation of the
   * expandable runtime that carries a token logs only while its lifetime is the current
   * one: an operation of a lifetime that has ended, or that a release or a refused re-read
   * made stale, logs nothing. Every other operation logs as before.
   */
  private warnBoard(options: ActionExecutionOptions, code: string): void {
    const token = this.expandableOperation(options)?.token;
    if (token && !lectureBoardTakes(token)) return;
    log.warn(code);
  }

  /** Set callback for sending messages to widget iframe */
  setWidgetMessageCallback(callback: WidgetMessageCallback | null): void {
    this.widgetMessageCallback = callback;
  }

  /** Clean up timers when the engine is no longer needed */
  dispose(): void {
    this.dropEffectLifetimes();
  }

  /**
   * Execute a single action.
   * Fire-and-forget actions return immediately.
   * Synchronous actions return a Promise that resolves when the action is complete.
   */
  async execute(action: Action, options: ActionExecutionOptions = {}): Promise<void> {
    if (options.silent) {
      if (action.type === 'speech' || action.type === 'spotlight' || action.type === 'laser') {
        return;
      }
      if (action.type === 'discussion' || action.type === 'play_video') {
        return;
      }
      if (action.type.startsWith('widget_')) {
        return;
      }
    }

    // A reference draws nothing, so it is handled before the auto-open: it never opens a
    // board, on either runtime.
    if (action.type === 'wb_refer') {
      this.executeWbRefer(action, options);
      return;
    }

    // Expandable runtime: a board that failed takes no lecture board action for the rest
    // of its lifetime. Nothing opens it, and nothing waits for it.
    if (action.type.startsWith('wb_')) {
      const expandable = this.expandableOperation(options);
      if (expandable && !expandable.draft && lectureBoardFailed()) return;
    }

    // Auto-open whiteboard if a draw/clear/delete action is attempted while it's closed
    if (
      action.type.startsWith('wb_') &&
      action.type !== 'wb_open' &&
      action.type !== 'wb_close' &&
      // GTP DG4-L6 T3: a transform is lecture-only; the chat engine never opens a board for it.
      (action.type !== 'wb_transform' || options.origin === 'lecture')
    ) {
      const fence = lectureBoardEpoch();
      await this.ensureWhiteboardOpen(options);
      // §5.7: a lecture drawing whose auto-open wait was fenced (seek, interrupt, scene
      // switch) never lands on the rebuilt or next board.
      if (options.origin === 'lecture' && fence !== lectureBoardEpoch()) return;
    }

    switch (action.type) {
      // Fire-and-forget
      case 'spotlight':
        this.executeSpotlight(action, options.effectLifetime);
        return;
      case 'laser':
        this.executeLaser(action, options.effectLifetime);
        return;
      // Synchronous — Video
      case 'play_video':
        return this.executePlayVideo(action as PlayVideoAction, options);

      // Synchronous
      case 'speech':
        return this.executeSpeech(action);
      case 'wb_open':
        return this.executeWbOpen(options);
      case 'wb_draw_text':
        return this.executeWbDrawText(action, options);
      case 'wb_draw_shape':
        return this.executeWbDrawShape(action, options);
      case 'wb_draw_chart':
        return this.executeWbDrawChart(action, options);
      case 'wb_draw_latex':
        return this.executeWbDrawLatex(action, options);
      case 'wb_draw_table':
        return this.executeWbDrawTable(action, options);
      case 'wb_draw_line':
        return this.executeWbDrawLine(action as WbDrawLineAction, options);
      case 'wb_draw_code':
        return this.executeWbDrawCode(action as WbDrawCodeAction, options);
      case 'wb_edit_code':
        return this.executeWbEditCode(action as WbEditCodeAction, options);
      case 'wb_clear':
        return this.executeWbClear(options);
      case 'wb_delete':
        return this.executeWbDelete(action as WbDeleteAction, options);
      case 'wb_transform':
        return this.executeWbTransform(action, options);
      case 'wb_close':
        return this.executeWbClose(options);
      case 'discussion':
        // Discussion lifecycle is managed externally via engine callbacks
        return;

      // Widget actions — post message to iframe
      case 'widget_highlight':
        return this.executeWidgetHighlight(action as WidgetHighlightAction);
      case 'widget_setState':
        return this.executeWidgetSetState(action as WidgetSetStateAction);
      case 'widget_annotation':
        return this.executeWidgetAnnotation(action as WidgetAnnotationAction);
      case 'widget_reveal':
        return this.executeWidgetReveal(action as WidgetRevealAction);

      // GTP DG4: scene-scoped lecture marks (instant, non-blocking).
      case 'annotate':
      case 'reveal':
        this.executeLectureMark(action);
        return;
    }
  }

  /** Clear all active visual effects */
  clearEffects(): void {
    this.dropEffectLifetimes();
    this.effectsPaused = false;
    this.effectClocksHeld = false;
    useCanvasStore.getState().clearAllEffects();
  }

  /**
   * The speech that followed the held effects has ended (DG1-WP2): clear them. Effects
   * with only a cap keep running.
   */
  releaseSpeechHeldEffects(): void {
    for (const kind of Object.keys(this.liveEffects) as EffectKind[]) {
      if (this.liveEffects[kind]?.held) this.clearEffect(kind);
    }
  }

  /**
   * GTP V1.1 P6 (V11-03): clear every live effect governed by a media-time cap (a laser,
   * or a spotlight without a following speech) at an unbounded interactive wait boundary
   * (activity, learner pause, discussion, play_video), so linear playback after short
   * waits (~200 ms) matches `effectsAliveAt` seek semantics exactly while preserving
   * uncapped speech-held spotlights across learner pauses.
   */
  clearCappedEffects(): void {
    for (const kind of Object.keys(this.liveEffects) as EffectKind[]) {
      const live = this.liveEffects[kind];
      if (live && live.remainingMs !== null) this.clearEffect(kind);
    }
  }

  /**
   * The following speech will not end normally (a learner interrupt): a held effect gets
   * the fixed fallback from now instead, as before the hold rule, so it never lingers.
   */
  releaseSpeechHoldsToFallback(): void {
    for (const kind of Object.keys(this.liveEffects) as EffectKind[]) {
      const live = this.liveEffects[kind];
      if (!live?.held) continue;
      live.held = false;
      if (live.remainingMs === null) {
        // GTP V1.1 E2: the fallback is media time like every cap (÷ playback speed).
        this.armEffectTimer(kind, live, EFFECT_FALLBACK_MS);
      }
    }
  }

  /**
   * GTP V1.1 E2: the media clock of the active narration clip. Set by `PlaybackEngine`;
   * the chat engine has none, so its caps count wall time × speed as before.
   */
  setMediaClock(clock: MediaClock | null): void {
    this.mediaClock = clock;
  }

  /**
   * GTP V1.1 E2 (FR-DG1-03, WB03/WB04): the playback speed changed. Every live cap keeps the
   * media time it has left and runs on at the new speed; while paused, only the speed its
   * resume uses changes.
   */
  setEffectSpeed(speed: number): void {
    const next = speed > 0 && Number.isFinite(speed) ? speed : 1;
    this.effectSpeed = next;
    useCanvasStore.getState().setEffectPlaybackRate?.(next);
    for (const kind of Object.keys(this.liveEffects) as EffectKind[]) {
      const live = this.liveEffects[kind];
      if (!live) continue;
      if (live.timer) {
        this.measureEffect(live);
        live.speed = next;
        this.armEffectTimer(kind, live, live.remainingMs ?? 0);
      } else {
        live.speed = next;
      }
    }
  }

  /**
   * GTP V1.1 E2: a new narration clip started. Running caps are measured up to now and from
   * here on counted on that clip's media clock (`getCurrentTime`), not on the wall clock.
   */
  rebaseEffectClocks(): void {
    for (const kind of Object.keys(this.liveEffects) as EffectKind[]) {
      const live = this.liveEffects[kind];
      if (!live?.timer || live.remainingMs === null) continue;
      this.measureEffect(live);
      this.armEffectTimer(kind, live, live.remainingMs);
    }
  }

  /** Media ms a running cap has used since it was last measured. */
  private elapsedMediaMs(live: LiveEffect, now: number): number {
    const clock = this.mediaClock?.() ?? null;
    if (live.clipAt && clock && clock.clip === live.clipAt.clip) {
      return Math.max(0, clock.ms - live.clipAt.ms);
    }
    return Math.max(0, (now - live.startedAt) * live.speed);
  }

  /** Brings a running cap's remaining media time up to now. */
  private measureEffect(live: LiveEffect): void {
    if (live.remainingMs === null) return;
    const now = Date.now();
    live.remainingMs = Math.max(0, live.remainingMs - this.elapsedMediaMs(live, now));
    live.startedAt = now;
    live.clipAt = this.mediaClock?.() ?? null;
  }

  /** Whether cap timers are stopped (playback paused, or the effects' clip is loading). */
  private effectClocksStopped(): boolean {
    return this.effectsPaused || this.effectClocksHeld;
  }

  /** Stops every running cap timer, keeping the media time it has left. */
  private stopEffectClocks(): void {
    for (const live of Object.values(this.liveEffects)) {
      if (!live?.timer || live.remainingMs === null) continue;
      clearTimeout(live.timer);
      this.measureEffect(live);
      live.timer = null;
    }
  }

  /** Re-arms every stopped cap with the media time it has left. */
  private startEffectClocks(): void {
    for (const kind of Object.keys(this.liveEffects) as EffectKind[]) {
      const live = this.liveEffects[kind];
      if (live && !live.timer && live.remainingMs !== null) {
        this.armEffectTimer(kind, live, live.remainingMs);
      }
    }
  }

  /** Playback paused: cap timers stop counting (DG1-WP2 D3). */
  pauseEffects(): void {
    if (this.effectsPaused) return;
    const wasStopped = this.effectClocksStopped();
    this.effectsPaused = true;
    if (!wasStopped) this.stopEffectClocks();
  }

  /** Playback resumed: cap timers continue with the time they had left. */
  resumeEffects(): void {
    if (!this.effectsPaused) return;
    this.effectsPaused = false;
    if (!this.effectClocksStopped()) this.startEffectClocks();
  }

  /**
   * GTP V1.1 E-review (load-time residual, lead ruling 6 Dec): the narration clip the live
   * effects belong to is loading (`true`) or has started or failed (`false`). While it
   * loads no cap runs: the effect's media time is 0 before its clip starts. A failed load
   * releases the hold, so the missing-audio path counts as before.
   */
  holdEffectClocks(held: boolean): void {
    if (this.effectClocksHeld === held) return;
    const wasStopped = this.effectClocksStopped();
    this.effectClocksHeld = held;
    const stopped = this.effectClocksStopped();
    if (stopped && !wasStopped) this.stopEffectClocks();
    else if (!stopped && wasStopped) this.startEffectClocks();
  }

  private dropEffectLifetimes(): void {
    this.effectToken += 1;
    for (const live of Object.values(this.liveEffects)) {
      if (live?.timer) clearTimeout(live.timer);
    }
    this.liveEffects = {};
  }

  private clearEffect(kind: EffectKind): void {
    const live = this.liveEffects[kind];
    if (live?.timer) clearTimeout(live.timer);
    delete this.liveEffects[kind];
    const canvas = useCanvasStore.getState();
    // The last live effect clears the way the shared timer always did (`clearAllEffects`,
    // which also drops highlight / zoom); while the other kind lives, only this one goes.
    if (Object.keys(this.liveEffects).length === 0) canvas.clearAllEffects();
    else if (kind === 'spotlight') canvas.clearSpotlight();
    else canvas.clearLaser();
  }

  /**
   * Arms a cap of `mediaMs` media time from now. GTP V1.1 E2: the timer is a wall estimate
   * (`mediaMs / speed`); when it fires the cap is measured on the active clip, and a clip
   * that has not reached the deadline yet (a stall, a slow start) re-arms for the rest.
   */
  private armEffectTimer(kind: EffectKind, live: LiveEffect, mediaMs: number): void {
    if (live.timer) clearTimeout(live.timer);
    live.timer = null;
    live.remainingMs = mediaMs;
    live.startedAt = Date.now();
    live.clipAt = this.mediaClock?.() ?? null;
    if (this.effectClocksStopped()) return;
    live.timer = setTimeout(
      () => {
        if (this.liveEffects[kind]?.token !== live.token) return; // replaced or cleared
        this.measureEffect(live);
        if ((live.remainingMs ?? 0) > MEDIA_CAP_TOLERANCE_MS) {
          this.armEffectTimer(kind, live, live.remainingMs as number);
          return;
        }
        this.clearEffect(kind);
      },
      Math.max(0, mediaMs / live.speed),
    );
  }

  resetPlaybackVisualState(): void {
    this.clearEffects();
    resetLectureMarks(); // GTP DG4: a no-op when no scene has marks

    useCanvasStore.getState().pauseVideo();
    useCanvasStore.getState().setWhiteboardOpen(false);
    useCanvasStore.getState().setWhiteboardClearing(false);
    // A seek (W2, F-6): only the lecture board is dropped, fenced so no lecture write still
    // waiting lands on the rebuilt one. The tutor's drawings stay saved.
    endLectureBoard();
  }

  private board(options: ActionExecutionOptions): BoardTarget | null {
    if (options.origin === 'lecture') {
      // The expandable runtime: the operation's board is its draft in a reconstruction, and
      // the store's board otherwise, where each write carries the operation's token.
      const scope = this.lectureScope(options);
      if (scope) {
        const scoped = this.isStaleLectureScene() ? null : lectureBoardElements(scope);
        if (!scoped) return null;
        return {
          elements: scoped,
          add: (element) => addLectureBoardElement(element, scope),
          update: (element) => updateLectureBoardElement(element, scope),
          remove: (elementId) => deleteLectureBoardElement(elementId, scope),
          find: (elementId) => scoped.find((el) => el.id === elementId),
          empty: () => emptyLectureBoard(scope),
          setClearing: (clearing) => setLectureBoardClearing(clearing, scope),
        };
      }
      const elements = this.isStaleLectureScene() ? null : lectureBoardElements();
      if (!elements) return null;
      return {
        elements,
        add: addLectureBoardElement,
        update: updateLectureBoardElement,
        remove: deleteLectureBoardElement,
        find: (elementId) => elements.find((el) => el.id === elementId),
        empty: emptyLectureBoard,
        setClearing: setLectureBoardClearing,
      };
    }
    const wb = this.stageAPI.whiteboard.get();
    if (!wb.success || !wb.data) return null;
    const id = wb.data.id;
    const api = this.stageAPI.whiteboard;
    return {
      elements: wb.data.elements ?? [],
      add: (element) => api.addElement(element, id),
      update: (element) => api.updateElement(element, id),
      remove: (elementId) => api.deleteElement(elementId, id),
      find: (elementId) => {
        const found = api.getElement(elementId, id);
        return found.success ? found.data : undefined;
      },
      empty: () => api.update({ elements: [] }, id),
      setClearing: (clearing) => useCanvasStore.getState().setWhiteboardClearing(clearing),
    };
  }

  /**
   * Start the lifetime of a just-shown effect, replacing that kind's previous one.
   * Without options (live chat actions) the effect keeps the fixed fallback.
   */
  private scheduleEffectClear(kind: EffectKind, lifetime?: EffectLifetimeOptions): void {
    const previous = this.liveEffects[kind];
    if (previous?.timer) clearTimeout(previous.timer);
    this.effectToken += 1;
    const plan = lifetime ?? { holdUntilSpeechEnd: false, capMs: EFFECT_FALLBACK_MS };
    const speed = plan.speed && plan.speed > 0 ? plan.speed : this.effectSpeed;
    // GTP V1.1 P6 blocker 1: the overlay's exit fade runs at the speed this effect lives
    // at. Set here, not only on a speed change: a playback that STARTS above 1× never calls
    // `setEffectSpeed`, so the fade stayed at wall-clock length and ended late in media time.
    useCanvasStore.getState().setEffectPlaybackRate?.(speed);
    const live: LiveEffect = {
      token: this.effectToken,
      held: plan.holdUntilSpeechEnd,
      timer: null,
      remainingMs: null,
      startedAt: Date.now(),
      speed,
      clipAt: null,
    };
    this.liveEffects[kind] = live;
    // GTP V1.1 E2: caps are media time; the timer divides by the live speed.
    if (plan.capMs !== null) {
      this.armEffectTimer(kind, live, plan.capMs);
    } else if (!plan.holdUntilSpeechEnd) {
      // Neither a hold nor a cap would never clear: keep the fallback.
      this.armEffectTimer(kind, live, EFFECT_FALLBACK_MS);
    }
  }

  // ==================== Fire-and-forget ====================

  private executeSpotlight(action: SpotlightAction, lifetime?: EffectLifetimeOptions): void {
    useCanvasStore.getState().setSpotlight(action.elementId, {
      dimness: action.dimOpacity ?? 0.5,
      // GTP DG4-WP3: a subpart target rides on the effect (cleared with it). Absent on
      // every existing action, so the call is unchanged for them.
      ...(action.target ? { target: action.target } : {}),
    });
    this.scheduleEffectClear('spotlight', lifetime);
  }

  private executeLaser(action: LaserAction, lifetime?: EffectLifetimeOptions): void {
    useCanvasStore.getState().setLaser(action.elementId, {
      color: action.color ?? '#ff0000',
      ...(action.target ? { target: action.target } : {}),
    });
    this.scheduleEffectClear('laser', lifetime);
  }

  // ==================== Lecture marks (GTP DG4-WP3 / WP4) ====================

  /**
   * An `annotate` mark or a `reveal`: scene-scoped state (not an effect), applied for the
   * current scene. Also applied when `silent`, because a jump rebuilds it from the prefix.
   */
  private executeLectureMark(action: AnnotateAction | RevealAction): void {
    const sceneId = this.stageStore.getState().currentSceneId;
    if (sceneId) applyLectureMark(sceneId, action);
  }

  // ==================== Synchronous — Speech ====================

  private async executeSpeech(action: SpeechAction): Promise<void> {
    if (!this.audioPlayer) return;

    return new Promise<void>((resolve) => {
      this.audioPlayer!.onEnded(() => resolve());
      // The legacy URL of an unconverted pair rides along as the fallback of
      // last resort; converted documents carry no audioUrl.
      this.audioPlayer!.play(action.audioId || '', (action as LegacySpeechAction).audioUrl)
        .then((audioStarted) => {
          if (!audioStarted) resolve();
        })
        .catch(() => resolve());
    });
  }

  // ==================== Synchronous — Video ====================

  private async executePlayVideo(
    action: PlayVideoAction,
    options: ActionExecutionOptions = {},
  ): Promise<void> {
    if (options.signal?.aborted) return;
    const resolveBinding = () =>
      resolveActionVideoMedia(
        this.stageStore,
        useMediaGenerationStore.getState().tasks,
        action.elementId,
      );
    const binding = resolveBinding();

    if (binding?.task) {
      // Wait while the task is not yet playable: pending/generating, or a
      // deferred restore that is done but still byte-less.
      if (!isPlayableVideoTask(binding.task) && binding.task.status !== 'failed') {
        // Wait for media to be playable (or fail)
        await new Promise<void>((resolve) => {
          let unsubscribe = () => {};
          const finish = () => {
            unsubscribe();
            options.signal?.removeEventListener('abort', finish);
            resolve();
          };
          unsubscribe = useMediaGenerationStore.subscribe((state) => {
            const t = resolveActionVideoMedia(this.stageStore, state.tasks, action.elementId)?.task;
            if (!t || isPlayableVideoTask(t) || t.status === 'failed') {
              finish();
            }
          });
          options.signal?.addEventListener('abort', finish, { once: true });
          // Check again in case it resolved between getState and subscribe
          const current = resolveBinding()?.task;
          if (!current || isPlayableVideoTask(current) || current.status === 'failed') {
            finish();
          }
        });

        if (options.signal?.aborted) return;
      }

      // If failed, skip playback
      if (resolveBinding()?.task?.status === 'failed') {
        return;
      }
    }

    if (options.signal?.aborted) return;
    useCanvasStore.getState().playVideo(action.elementId);

    // Wait until the video finishes playing, with a safety timeout to prevent
    // the playback engine from hanging indefinitely if the video element is
    // invalid or the state change is missed.
    return new Promise<void>((resolve) => {
      let finished = false;
      let unsubscribe = () => {};
      const finish = () => {
        if (finished) return;
        finished = true;
        clearTimeout(timeout);
        unsubscribe();
        options.signal?.removeEventListener('abort', abortPlayback);
        resolve();
      };
      const abortPlayback = () => {
        if (useCanvasStore.getState().playingVideoElementId === action.elementId) {
          useCanvasStore.getState().pauseVideo();
        }
        finish();
      };
      const timeout = setTimeout(() => {
        log.warn(`[playVideo] Timeout waiting for video ${action.elementId} to finish`);
        finish();
      }, MAX_VIDEO_WAIT_MS);
      unsubscribe = useCanvasStore.subscribe((state) => {
        if (state.playingVideoElementId !== action.elementId) {
          finish();
        }
      });
      options.signal?.addEventListener('abort', abortPlayback, { once: true });
      if (useCanvasStore.getState().playingVideoElementId !== action.elementId) {
        finish();
      }
    });
  }

  // ==================== Synchronous — Whiteboard ====================

  /** Auto-open the whiteboard if it's not already open */
  private async ensureWhiteboardOpen(options: ActionExecutionOptions = {}): Promise<void> {
    const scope = this.lectureScope(options);
    const open =
      options.origin === 'lecture'
        ? scope
          ? isLectureBoardOpen(scope)
          : isLectureBoardOpen()
        : useCanvasStore.getState().whiteboardOpen;
    // GTP V1.1 E2 (lead ruling, 6 Dec): a lecture operation reopening a board a slide cue
    // closed does not wait for the open animation (a reopening drawing never did): the
    // board opens while it is written, so no wall-clock gap enters the lecture.
    if (!open)
      await this.executeWbOpen(
        options.origin === 'lecture' ? { ...options, silent: true } : options,
      );
  }

  private async executeWbOpen(options: ActionExecutionOptions = {}): Promise<void> {
    if (options.origin === 'lecture') {
      // W2 (F-20): the lecture never creates or writes a Stage whiteboard.
      if (this.isStaleLectureScene()) return;
      // The lifetime's runtime is handed to the record here: a board the expandable runtime
      // opens says so, in the store or in a reconstruction's draft, and is owned by the
      // token of the operation that opened it.
      const scope = this.lectureScope(options);
      if (scope) {
        openLectureBoard(this.lectureSceneId ?? this.currentSceneId(), 'expandable', scope);
      } else openLectureBoard(this.lectureSceneId ?? this.currentSceneId());
    } else {
      // Ensure a whiteboard exists
      this.stageAPI.whiteboard.get();
      useCanvasStore.getState().setWhiteboardOpen(true);
    }
    if (options.silent) return;
    // Wait for open animation to complete (slow spring: stiffness 120, damping 18, mass 1.2).
    // The lecture starts writing sooner, so the teacher is not silent while it opens.
    // GTP V1.1 E2: the lecture's open wait is media time (÷ the playback speed).
    const speed =
      typeof options.speed === 'number' && Number.isFinite(options.speed) && options.speed > 0
        ? options.speed
        : 1;
    await delay(options.origin === 'lecture' ? Math.round(LECTURE_WB_OPEN_MS / speed) : WB_OPEN_MS);
  }

  private async executeWbDrawText(
    action: WbDrawTextAction,
    options: ActionExecutionOptions = {},
  ): Promise<void> {
    const lecture = options.origin === 'lecture';
    if (
      lecture &&
      (typeof action.content !== 'string' ||
        !finiteGeometry(action, ['x', 'y'], ['width', 'height']))
    ) {
      this.warnBoard(options, 'WB_DRAW_INVALID');
      return;
    }
    let htmlContent = action.content ?? '';
    if (!htmlContent) return; // nothing to draw

    // Lecture text is never re-read as TeX: the guard sends formulas as wb_draw_latex.
    const latex = lecture ? null : getLikelyLatexMath(htmlContent);
    if (latex !== null) {
      return this.executeWbDrawLatex(
        {
          ...action,
          type: 'wb_draw_latex',
          latex,
        },
        options,
      );
    }

    const board = this.board(options);
    if (!board) return;

    const size = action.fontSize;
    const lectureSize =
      typeof size === 'number' && Number.isInteger(size) && size >= 16 && size <= 32 ? size : 18;
    const fontSize = lecture ? lectureSize : (action.fontSize ?? 18);
    const paragraph = (text: string) =>
      `<p style="font-size: ${fontSize}px;">${escapeBoardText(text)}</p>`;
    if (lecture) {
      htmlContent = paragraph(htmlContent);
    } else if (!htmlContent.startsWith('<')) {
      htmlContent = `<p style="font-size: ${fontSize}px;">${htmlContent}</p>`;
    }
    // GTP DG4-L5: animated linear play only; the last frame is the final content itself.
    const formation =
      lecture && options.formation === 'animate' ? lectureFormationOf(action) : null;
    const frames = formation
      ? [
          ...formation.parts.slice(0, -1).map((_, k) =>
            paragraph(
              formation.parts
                .slice(0, k + 1)
                .map((part) => part.trim())
                .join(' '),
            ),
          ),
          htmlContent,
        ]
      : null;

    board.add({
      id: action.elementId || '',
      type: 'text',
      content: htmlContent,
      left: action.x,
      top: action.y,
      width: action.width ?? 400,
      height: action.height ?? 100,
      rotate: 0,
      defaultFontName: 'Microsoft YaHei',
      defaultColor: lecture ? colourOr(action.color, '#333333') : (action.color ?? '#333333'),
      ...(frames && formation
        ? { formation: { frames, partMs: formationPartMs(formation.partMs, options) } }
        : {}),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);

    if (!options.silent) {
      // Wait for element fade-in animation
      await delay(WB_DRAW_MS);
    }
  }

  private async executeWbDrawShape(
    action: WbDrawShapeAction,
    options: ActionExecutionOptions = {},
  ): Promise<void> {
    const lecture = options.origin === 'lecture';
    if (lecture && !finiteGeometry(action, ['x', 'y', 'width', 'height'])) {
      this.warnBoard(options, 'WB_DRAW_INVALID');
      return;
    }
    const board = this.board(options);
    if (!board) return;

    board.add({
      id: action.elementId || '',
      type: 'shape',
      viewBox: [1000, 1000] as [number, number],
      path: SHAPE_PATHS[action.shape] ?? SHAPE_PATHS.rectangle,
      left: action.x,
      top: action.y,
      width: action.width,
      height: action.height,
      rotate: 0,
      fill: lecture ? colourOr(action.fillColor, '#5b9bd5') : (action.fillColor ?? '#5b9bd5'),
      fixedRatio: false,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);

    if (!options.silent) {
      // Wait for element fade-in animation
      await delay(WB_DRAW_MS);
    }
  }

  private async executeWbDrawChart(
    action: WbDrawChartAction,
    options: ActionExecutionOptions = {},
  ): Promise<void> {
    const board = this.board(options);
    if (!board) return;

    board.add({
      id: action.elementId || '',
      type: 'chart',
      left: action.x,
      top: action.y,
      width: action.width,
      height: action.height,
      rotate: 0,
      chartType: action.chartType,
      data: action.data,
      themeColors: action.themeColors ?? ['#5b9bd5', '#ed7d31', '#a5a5a5', '#ffc000', '#4472c4'],
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);

    if (!options.silent) await delay(WB_DRAW_MS);
  }

  private async executeWbDrawLatex(
    action: WbDrawLatexAction,
    options: ActionExecutionOptions = {},
  ): Promise<void> {
    const lecture = options.origin === 'lecture';
    if (
      lecture &&
      (typeof action.latex !== 'string' || !finiteGeometry(action, ['x', 'y'], ['width', 'height']))
    ) {
      this.warnBoard(options, 'WB_DRAW_INVALID');
      return;
    }
    const board = this.board(options);
    if (!board) return;

    try {
      const render = (latex: string) =>
        katex.renderToString(latex, {
          throwOnError: false,
          displayMode: true,
          output: 'html',
        });
      const html = render(action.latex);
      // GTP DG4-L5: animated linear play only; the cumulative prefixes (parts joined by one
      // space), the last frame being the final html itself.
      const formation =
        lecture && options.formation === 'animate' ? lectureFormationOf(action) : null;
      const frames = formation
        ? [
            ...formation.parts.slice(0, -1).map((_, k) =>
              render(
                formation.parts
                  .slice(0, k + 1)
                  .map((part) => part.trim())
                  .join(' '),
              ),
            ),
            html,
          ]
        : null;

      board.add({
        id: action.elementId || '',
        type: 'latex',
        left: action.x,
        top: action.y,
        width: action.width ?? 400,
        height: action.height ?? 80,
        rotate: 0,
        latex: action.latex,
        html,
        color: lecture ? colourOr(action.color, '#000000') : (action.color ?? '#000000'),
        fixedRatio: true,
        ...(frames && formation
          ? { formation: { frames, partMs: formationPartMs(formation.partMs, options) } }
          : {}),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any);
    } catch (err) {
      // §5.11: a lecture formula is never logged, only the code.
      if (lecture) this.warnBoard(options, 'WB_LATEX_RENDER_FAILED');
      else log.warn(`Failed to render latex "${action.latex}":`, err);
      return;
    }

    if (!options.silent) await delay(WB_DRAW_MS);
  }

  private async executeWbDrawTable(
    action: WbDrawTableAction,
    options: ActionExecutionOptions = {},
  ): Promise<void> {
    const lecture = options.origin === 'lecture';
    if (
      lecture &&
      (!isStringTable(action.data) || !finiteGeometry(action, ['x', 'y', 'width', 'height']))
    ) {
      this.warnBoard(options, 'WB_TABLE_INVALID');
      return;
    }
    const board = this.board(options);
    if (!board) return;

    const rows = action.data.length;
    const cols = rows > 0 ? action.data[0].length : 0;
    if (rows === 0 || cols === 0) return;

    // Build colWidths: equal distribution
    const colWidths = Array(cols).fill(1 / cols);

    // Build TableCell[][] from string[][]
    let cellId = 0;
    const tableData = action.data.map((row) =>
      row.map((text) => ({
        id: `cell_${cellId++}`,
        colspan: 1,
        rowspan: 1,
        text: lecture ? escapeBoardText(text) : text,
      })),
    );
    // A lecture table always has the default outline and no theme.
    const outline = lecture ? undefined : action.outline;
    const theme = lecture ? undefined : action.theme;

    board.add({
      id: action.elementId || '',
      type: 'table',
      left: action.x,
      top: action.y,
      width: action.width,
      height: action.height,
      rotate: 0,
      colWidths,
      cellMinHeight: 36,
      data: tableData,
      outline: outline ?? {
        width: 2,
        style: 'solid',
        color: '#eeece1',
      },
      theme: theme
        ? {
            color: theme.color,
            rowHeader: true,
            rowFooter: false,
            colHeader: false,
            colFooter: false,
          }
        : undefined,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);

    if (!options.silent) await delay(WB_DRAW_MS);
  }

  private async executeWbDrawLine(
    given: WbDrawLineAction,
    options: ActionExecutionOptions = {},
  ): Promise<void> {
    const lecture = options.origin === 'lecture';
    let action = given;
    const connector = lecture && (given.from !== undefined || given.to !== undefined);
    if (connector) {
      // GTP V1.1 E7 (WB07): a connector joins two different drawings with a relation of
      // the board vocabulary (absent = unstated); anything else is a no-op with its code.
      if (String(given.from) === String(given.to)) {
        this.warnBoard(options, 'WB_CONNECTOR_SELF');
        return;
      }
      const relation = (given as { relation?: unknown }).relation;
      if (
        relation !== undefined &&
        !(BOARD_CONNECTOR_RELATIONS as readonly unknown[]).includes(relation)
      ) {
        this.warnBoard(options, 'WB_CONNECTOR_RELATION_UNKNOWN');
        return;
      }
      // GTP DG4-L6 T1: an element-bound connector follows its targets as drawn now.
      const found = this.board(options);
      const from = elementBox(found?.find(String(given.from)));
      const to = elementBox(found?.find(String(given.to)));
      if (!from || !to) {
        this.warnBoard(options, 'WB_CONNECTOR_TARGET_MISSING');
        return;
      }
      action = { ...given, ...boardConnectorEndpoints(from, to) };
    }
    if (lecture && !finiteGeometry(action, ['startX', 'startY', 'endX', 'endY'], ['width'])) {
      this.warnBoard(options, 'WB_DRAW_INVALID');
      return;
    }
    const board = this.board(options);
    if (!board) return;
    const points = Array.isArray(action.points) ? action.points.join('|') : '';

    // Bounding box at the minimum of start/end; start/end relative to it.
    const { left, top, start, end } = linePlacement(action);

    board.add({
      id: action.elementId || '',
      type: 'line',
      left,
      top,
      width: action.width ?? 2,
      start,
      end,
      style: lecture && action.style !== 'dashed' ? 'solid' : (action.style ?? 'solid'),
      color: lecture ? colourOr(action.color, '#333333') : (action.color ?? '#333333'),
      points: lecture && !LINE_POINTS.has(points) ? ['', ''] : (action.points ?? ['', '']),
      // GT-10: a connector keeps its targets, so a later move of one re-routes it.
      ...(connector ? { connector: { from: String(given.from), to: String(given.to) } } : {}),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);
    if (connector && typeof action.label === 'string' && action.label.trim() && action.elementId) {
      // The label is escaped text beside the connector's midpoint (owned with it).
      board.add({
        id: connectorLabelId(action.elementId),
        type: 'text',
        content: `<p style="font-size: 18px;">${escapeBoardText(action.label.trim())}</p>`,
        ...this.labelPlace(options)(connectorLabelId(action.elementId), action),
        width: BOARD_CONNECTOR_LABEL_SIZE.width,
        height: BOARD_CONNECTOR_LABEL_SIZE.height,
        rotate: 0,
        defaultFontName: 'Microsoft YaHei',
        defaultColor: colourOr(action.color, '#333333'),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any);
    }

    if (!options.silent) {
      // Wait for element fade-in animation
      await delay(WB_DRAW_MS);
    }
  }

  private async executeWbDrawCode(
    action: WbDrawCodeAction,
    options: ActionExecutionOptions = {},
  ): Promise<void> {
    const board = this.board(options);
    if (!board) return;

    const lines = codeToLines(action.code);
    const suppliedLineIds = (action as WbDrawCodeAction & { lineIds?: string[] }).lineIds;
    if (suppliedLineIds?.length === lines.length) {
      lines.forEach((line, index) => {
        line.id = suppliedLineIds[index];
      });
    }

    board.add({
      id: action.elementId || '',
      type: 'code',
      language: action.language,
      lines,
      fileName: action.fileName,
      showLineNumbers: true,
      fontSize: 14,
      left: action.x,
      top: action.y,
      width: action.width ?? 500,
      height: action.height ?? 300,
      rotate: 0,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);

    if (!options.silent) {
      // Wait for typing animation (base 800ms + 50ms/line, capped at 3s)
      const animMs = wbDrawCodeMs(lines.length);
      await delay(animMs);
    }
  }

  private async executeWbEditCode(
    action: WbEditCodeAction,
    options: ActionExecutionOptions = {},
  ): Promise<void> {
    const board = this.board(options);
    if (!board) return;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const element = board.find(action.elementId) as any;
    if (!element || element.type !== 'code') return;

    let lines: CodeLine[] = [...element.lines];
    const newContentLines = action.content ? action.content.split('\n') : [];
    const suppliedLineIds = (action as WbEditCodeAction & { newLineIds?: string[] }).newLineIds;
    const newLineIds =
      suppliedLineIds?.length === newContentLines.length
        ? suppliedLineIds
        : generateLineIds(newContentLines.length);

    switch (action.operation) {
      case 'insert_after': {
        const idx = lines.findIndex((l) => l.id === action.lineId);
        if (idx === -1) return;
        const newLines = newContentLines.map((content, i) => ({ id: newLineIds[i], content }));
        lines.splice(idx + 1, 0, ...newLines);
        break;
      }
      case 'insert_before': {
        const idx = lines.findIndex((l) => l.id === action.lineId);
        if (idx === -1) return;
        const newLines = newContentLines.map((content, i) => ({ id: newLineIds[i], content }));
        lines.splice(idx, 0, ...newLines);
        break;
      }
      case 'delete_lines': {
        if (!action.lineIds?.length) return;
        const deleteSet = new Set(action.lineIds);
        lines = lines.filter((l) => !deleteSet.has(l.id));
        break;
      }
      case 'replace_lines': {
        if (!action.lineIds?.length) return;
        const replaceIds = action.lineIds;
        const firstIdx = lines.findIndex((l) => l.id === replaceIds[0]);
        if (firstIdx === -1) return;
        const deleteSet = new Set(replaceIds);
        lines = lines.filter((l) => !deleteSet.has(l.id));
        const newLines = newContentLines.map((content, i) => ({
          id: i < replaceIds.length ? replaceIds[i] : newLineIds[i],
          content,
        }));
        lines.splice(firstIdx, 0, ...newLines);
        break;
      }
    }

    board.update(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      { ...element, lines } as any,
    );

    if (!options.silent) {
      // Wait for edit animation
      await delay(WB_EDIT_MS);
    }
  }

  private async executeWbDelete(
    action: WbDeleteAction,
    options: ActionExecutionOptions = {},
  ): Promise<void> {
    const board = this.board(options);
    if (!board) return;

    if (options.origin === 'lecture') {
      // GTP DG4-L6 T5 (prep §3.6): the lecture erases only a drawing on its own board (the
      // tutor board is unreachable by construction); anything else is a no-op with the
      // code. An older stage's own element ids keep working: only a missing one is refused.
      const id = action.elementId;
      if (typeof id !== 'string' || !board.find(id)) {
        this.warnBoard(options, 'WB_DELETE_INVALID');
      } else {
        // GTP V1.1 E7 (WB11): a connector bound to the erased drawing is erased with it (and
        // its owned label), never left pointing at nothing. Linear play and a seek replay
        // run this same path, so both reach the same board. GTP V1.1 E-review: transitive —
        // a connector bound to an erased connector goes too.
        const erasedIds = [id];
        for (let i = 0; i < erasedIds.length; i++) {
          const target = erasedIds[i];
          for (const element of board.elements) {
            const binding = connectorBindingOf(element);
            if (
              binding !== null &&
              !erasedIds.includes(element.id) &&
              (binding.from === target || binding.to === target)
            )
              erasedIds.push(element.id);
          }
        }
        for (const erased of erasedIds) {
          board.remove(erased);
          // A guard-minted connector owns its label element.
          if (BOARD_ELEMENT_ID.test(erased) && board.find(connectorLabelId(erased))) {
            board.remove(connectorLabelId(erased));
          }
        }
      }
    } else {
      board.remove(action.elementId);
    }
    if (!options.silent) await delay(WB_DELETE_MS);
  }

  /**
   * GTP DG4-L6 T3 (prep §3.4): a lecture drawing becomes its next form in place (a new
   * formula or text, or a translated line or point). Animated linear play keeps the value
   * it replaced as `transformFrom` for the whiteboard's cross-fade; a silent replay writes
   * the final state. Only the lecture uses it; a missing target is a no-op with the code.
   */
  private async executeWbTransform(
    action: WbTransformAction,
    options: ActionExecutionOptions = {},
  ): Promise<void> {
    if (options.origin !== 'lecture') return;
    const board = this.board(options);
    if (!board) return;
    const target = board.find(String(action.elementId));
    if (!target) {
      this.warnBoard(options, 'WB_TRANSFORM_TARGET_MISSING');
      return;
    }
    const {
      formation: _formation,
      transformFrom: _from,
      ...base
    } = target as PPTElement & {
      formation?: unknown;
      transformFrom?: unknown;
    };
    const animate = options.formation === 'animate';
    let next: PPTElement | null = null;
    if (action.kind === 'geometric') {
      const dx = action.dx ?? 0;
      const dy = action.dy ?? 0;
      if (Number.isFinite(dx) && Number.isFinite(dy)) {
        next = { ...base, left: base.left + dx, top: base.top + dy } as PPTElement;
      }
    } else if (base.type === 'latex' && typeof action.latex === 'string') {
      try {
        const html = katex.renderToString(action.latex, {
          throwOnError: false,
          displayMode: true,
          output: 'html',
        });
        next = {
          ...base,
          latex: action.latex,
          html,
          ...(animate && base.html ? { transformFrom: base.html } : {}),
        } as PPTElement;
      } catch {
        this.warnBoard(options, 'WB_LATEX_RENDER_FAILED');
        return;
      }
    } else if (base.type === 'text' && typeof action.content === 'string') {
      const size = /font-size: (\d+)px/.exec(base.content)?.[1] ?? '24';
      next = {
        ...base,
        content: `<p style="font-size: ${size}px;">${escapeBoardText(action.content)}</p>`,
        ...(animate ? { transformFrom: base.content } : {}),
      } as PPTElement;
    }
    if (!next) {
      this.warnBoard(options, 'WB_TRANSFORM_INVALID');
      return;
    }
    board.update(next);
    // GT-10 (VIX-08): connectors bound to the moved drawing follow it at once (live, seek
    // replay and resume rebuild alike: every path replays this same transform).
    const moved = this.board(options);
    if (moved) {
      const followed = this.expandableOperation(options)
        ? connectorsFollowing(moved.elements, next.id, this.labelPlace(options))
        : connectorsFollowing(moved.elements, next.id);
      for (const element of followed) moved.update(element);
    }
    if (!options.silent) await delay(WB_DRAW_MS);
  }

  /**
   * Where a connector's label goes. The legacy runtime, and a legacy-format board on the
   * expandable runtime, keep the legacy place beside the connector's midpoint. Any other
   * board on the expandable runtime takes the place the state fold gives the label: the
   * shared readable placement, against what is on the board when the connector appears
   * and again when it is routed again.
   */
  private labelPlace(options: ActionExecutionOptions): LabelPlace {
    const expandable = this.expandableOperation(options);
    const readable = expandable && expandable.format !== 'legacy' ? expandable.labelBox : undefined;
    return (labelId, segment) => {
      const box = readable?.(labelId);
      return box ? { left: box.x, top: box.y } : connectorLabelPlace(segment);
    };
  }

  /**
   * A reference names earlier drawings of this slide's own board. It draws nothing and
   * changes no element. On the expandable runtime each named id is resolved against the
   * drawings on the lecture board now: an id that is malformed or not on the board is
   * ignored, and one line is logged for the reference. On the legacy runtime, and for the
   * chat engine, a reference does nothing at all.
   *
   * `PlaybackEngine` does not hand its references here on the expandable runtime: a
   * drawing's element is written a moment after its landing, so it resolves a reference in
   * the board's state, where every earlier landing already stands, and logs there. This is
   * the rule an engine applies when it is handed a reference directly, and the one the
   * render pre-flight's predicate mirrors.
   */
  private executeWbRefer(action: WbReferAction, options: ActionExecutionOptions): void {
    if (!this.expandableOperation(options) || this.isStaleLectureScene()) return;
    const board = this.board(options);
    const ids: readonly unknown[] = Array.isArray(action.elementIds) ? action.elementIds : [];
    const live = ids.filter(
      (id) => typeof id === 'string' && BOARD_ELEMENT_ID.test(id) && board?.find(id) !== undefined,
    );
    if (ids.length === 0 || live.length < ids.length) {
      this.warnBoard(options, 'WB_REFER_TARGET_MISSING');
    }
  }

  private async executeWbClear(options: ActionExecutionOptions = {}): Promise<void> {
    const board = this.board(options);
    if (!board) return;

    const elementCount = board.elements.length;
    if (elementCount === 0) return;

    if (options.silent) {
      board.empty();
      board.setClearing(false);
      return;
    }

    // Save snapshot before AI clear (mirrors UI handleClear in index.tsx). W2: the tutor's
    // history never holds lecture drawings.
    if (options.origin !== 'lecture') {
      useWhiteboardHistoryStore.getState().pushSnapshot([...board.elements]);
    }

    // Trigger cascade exit animation
    board.setClearing(true);

    // Wait for cascade (base 380ms + 55ms/element, capped at 1400ms)
    const animMs = wbClearMs(elementCount);
    const fence = lectureBoardEpoch();
    await delay(animMs);
    // F-4: a lecture clear fenced by a seek, interrupt or scene switch never empties
    // the board that was drawn after it.
    if (options.origin === 'lecture' && fence !== lectureBoardEpoch()) return;

    // Actually remove elements
    board.empty();
    board.setClearing(false);
  }

  private async executeWbClose(options: ActionExecutionOptions = {}): Promise<void> {
    if (options.origin === 'lecture') {
      const scope = this.lectureScope(options);
      if (this.isStaleLectureScene()) {
        // A scene that is no longer current closes nothing.
      } else if (scope) closeLectureBoard(scope);
      else closeLectureBoard();
    } else useCanvasStore.getState().setWhiteboardOpen(false);
    if (options.silent) return;
    // Wait for close animation (500ms ease-out tween)
    await delay(WB_CLOSE_MS);
  }

  // ==================== Widget Actions ====================

  /** Send message to widget iframe */
  private sendWidgetMessage(type: string, payload: Record<string, unknown>): void {
    if (this.widgetMessageCallback) {
      this.widgetMessageCallback(type, payload);
    } else {
      log.warn(`Widget message callback not set, cannot send: ${type}`);
    }
  }

  /** Execute widget highlight action (quick visual change) */
  private async executeWidgetHighlight(action: WidgetHighlightAction): Promise<void> {
    this.sendWidgetMessage('HIGHLIGHT_ELEMENT', {
      target: action.target,
      content: action.content,
    });
    // Quick delay for visual effect
    await delay(WIDGET_MS);
  }

  /** Execute widget setState action */
  private async executeWidgetSetState(action: WidgetSetStateAction): Promise<void> {
    this.sendWidgetMessage('SET_WIDGET_STATE', { state: action.state, content: action.content });
    // Quick delay for state change to propagate
    await delay(WIDGET_MS);
  }

  /** Execute widget annotation action */
  private async executeWidgetAnnotation(action: WidgetAnnotationAction): Promise<void> {
    this.sendWidgetMessage('ANNOTATE_ELEMENT', {
      target: action.target,
      content: action.content,
    });
    await delay(WIDGET_MS);
  }

  /** Execute widget reveal action */
  private async executeWidgetReveal(action: WidgetRevealAction): Promise<void> {
    this.sendWidgetMessage('REVEAL_ELEMENT', { target: action.target, content: action.content });
    await delay(WIDGET_MS);
  }
}
