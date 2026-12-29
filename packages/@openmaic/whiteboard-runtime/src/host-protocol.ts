/**
 * The bridge message catalogue (C3, WB-C05): every message between a host — the Web host
 * (`WhiteboardRuntimeHost`) or the Flutter host (`whiteboard_runtime_host.dart`) — and the
 * whiteboard runtime document, as one set of types shared by both, with one field-by-field
 * validator for each direction.
 *
 * - Envelope: `{ channel: 'kafuo-whiteboard', v: 1, kind, ...fields }`.
 * - A message is accepted only when its channel, version, kind and every field of its kind
 *   check. It is rebuilt from the known fields of its kind (an allowlist, as the interactive
 *   host rebuilds its picker messages); text is cut to its limit, an id never is. Anything
 *   else, an unknown kind or a kind of the other direction included, is dropped: `null`.
 * - Checking where a message comes from (`event.source` on the Web, the channel in Flutter)
 *   stays with the host, as it does for the interactive host today.
 *
 * Time on the bridge is episode time (`episodeTimeMs`): the position on the episode's own
 * timeline, which the host derives from its audio clock (the host owns audio and the clock;
 * the runtime follows). The runtime only ever receives what `load` delivers.
 *
 * Neutral on the open decisions, by construction:
 * - TC-03 (where rendered evidence is captured): the runtime answers `request-evidence` with
 *   `evidence` whoever hosts it, the authoring or review browser or a controlled browser job.
 * - TC-04 (an asset per hold boundary, or one file per episode with range protection) and
 *   PPD-04 (where timestamps come from): no message names an audio asset, a byte range or a
 *   timestamp source; the host maps its media position to episode time.
 * - PPD-07 (the approved rate set): `rate` carries any finite positive rate; which rates a
 *   host offers is the host's.
 *
 * The board program inside `load` is the C1 contract (`@openmaic/dsl` `WhiteboardProgram`) and
 * its optional timeline is the C2 contract (`WhiteboardTimeline`), already checked where they are
 * written. The bridge validates and bounds every nested payload by shape — reconstructing each
 * object and array through an allowlist so no raw, unbounded or prototype-polluting payload crosses
 * the boundary — while keeping no dependency on `@openmaic/dsl`.
 *
 * Pure and dependency-free. The Flutter bridge (WB-FL02) applies the same rules.
 */

export const WHITEBOARD_BRIDGE_CHANNEL = 'kafuo-whiteboard';
export const WHITEBOARD_BRIDGE_VERSION = 1;

/** The longest id the bridge accepts. A longer id is refused, never cut. */
export const WHITEBOARD_BRIDGE_ID_MAX = 256;
/** Free text (an error message, a lint message) is cut to this many characters. */
export const WHITEBOARD_BRIDGE_TEXT_MAX = 1000;
/** Upper bound on program text strings (titles, narration, op text, TeX, SVG paths). */
export const WHITEBOARD_BRIDGE_PROGRAM_TEXT_MAX = 16_384;
/** Upper bound on strings inside bounded JSON payloads (widget events, widget params, state). */
export const WHITEBOARD_BRIDGE_JSON_STRING_MAX = 4_096;

/** Structural collection bounds enforced on every message crossing the bridge. */
export const WHITEBOARD_BRIDGE_MAX_EPISODES = 64;
export const WHITEBOARD_BRIDGE_MAX_STEPS = 256;
export const WHITEBOARD_BRIDGE_MAX_SENTENCES = 512;
export const WHITEBOARD_BRIDGE_MAX_OPS = 512;
export const WHITEBOARD_BRIDGE_MAX_IDS = 256;
export const WHITEBOARD_BRIDGE_MAX_TIMELINE_ENTRIES = 8_192;
export const WHITEBOARD_BRIDGE_MAX_BOXES = 4_096;
export const WHITEBOARD_BRIDGE_MAX_SNAPSHOTS = 256;
export const WHITEBOARD_BRIDGE_MAX_LINT_ENTRIES = 1_024;
export const WHITEBOARD_BRIDGE_MAX_WIDGETS = 128;
export const WHITEBOARD_BRIDGE_MAX_STUDENT_EVENTS = 128;
export const WHITEBOARD_BRIDGE_MAX_TABLE_ROWS = 64;
export const WHITEBOARD_BRIDGE_MAX_TABLE_COLS = 32;
export const WHITEBOARD_BRIDGE_MAX_DELIVERY_KEYS = 32;

/** Recursive bounds enforced on arbitrary JSON payloads (widget values, widget params/state). */
export const WHITEBOARD_BRIDGE_JSON_MAX_DEPTH = 6;
export const WHITEBOARD_BRIDGE_JSON_MAX_KEYS = 64;
export const WHITEBOARD_BRIDGE_JSON_MAX_ARRAY = 256;
export const WHITEBOARD_BRIDGE_JSON_MAX_NODES = 512;

interface Envelope<K extends string> {
  channel: typeof WHITEBOARD_BRIDGE_CHANNEL;
  v: typeof WHITEBOARD_BRIDGE_VERSION;
  kind: K;
}

/** A bounded, plain JSON data value carried across the bridge. */
export type WhiteboardJsonValue =
  | null
  | boolean
  | number
  | string
  | WhiteboardJsonValue[]
  | { [key: string]: WhiteboardJsonValue };

/** A word-anchored cue on an op. */
export interface WhiteboardBridgeCue {
  sentenceId: string;
  text: string;
  occurrence?: number;
}

/** Allowed colour names on board ops. */
export type WhiteboardBridgeColor = 'ink' | 'blue' | 'red' | 'green' | 'gray' | 'sun';
export type WhiteboardBridgeTextAnchor = 'start' | 'middle' | 'end';
export type WhiteboardBridgeArrow = boolean | 'both';
export type WhiteboardBridgeTransformKind =
  | 'equivalence'
  | 'approximation'
  | 'representation'
  | 'geometric';
export type WhiteboardBridgeConnectorRelation = 'causal' | 'logical' | 'spatial' | 'procedural';

interface BridgeOpBase {
  cue?: WhiteboardBridgeCue;
}

interface BridgeObjectOpBase extends BridgeOpBase {
  id: string;
  groupId?: string;
}

/** One validated board program op, matching the C1 contract by shape. */
// native-regions:begin
function isUnitArea(value: unknown): value is { x: number; y: number; w: number; h: number } {
  if (!isPlainObject(value) || Object.keys(value).length !== 4) return false;
  const { x, y, w, h } = value;
  return (
    [x, y, w, h].every((v) => typeof v === 'number' && Number.isFinite(v)) &&
    typeof x === 'number' &&
    typeof y === 'number' &&
    typeof w === 'number' &&
    typeof h === 'number' &&
    x >= 0 &&
    y >= 0 &&
    w >= 0.001 &&
    h >= 0.001 &&
    x + w <= 1 &&
    y + h <= 1
  );
}
type UnitArea = { x: number; y: number; w: number; h: number };
// native-regions:end
// semantic-marks:begin
export interface WhiteboardBridgeMarkTarget {
  id: string;
  text?: string;
  math?: string;
  occurrence?: number;
  row?: number;
  column?: number;
  region?: string;
  members?: string[];
  area?: { x: number; y: number; w: number; h: number };
  path?: { x: number; y: number }[];
}
export type WhiteboardBridgeMarkStyle = 'circle' | 'underline' | 'double_underline' | 'arrow' | 'box' | 'trace' | 'cancel';
export type WhiteboardBridgeMark = BridgeOpBase & { op:'mark';id:string;style:WhiteboardBridgeMarkStyle;persistence:'temporary'|'persistent';target:WhiteboardBridgeMarkTarget;to?:WhiteboardBridgeMarkTarget;sourceStep?:string };
// linked-board:begin
/** Marks over several exact parts. They exist only on a board that stores its links. */
export type WhiteboardBridgeGroupMark = BridgeOpBase & {
  op: 'mark';
  id: string;
  persistence: 'temporary' | 'persistent';
} & (
    | { style: 'brace'; targets: WhiteboardBridgeMarkTarget[] }
    | {
        style: 'distribution';
        target: WhiteboardBridgeMarkTarget;
        destinations: WhiteboardBridgeMarkTarget[];
      }
  );
export type WhiteboardBridgeAnyMark = WhiteboardBridgeMark | WhiteboardBridgeGroupMark;
/** The stored sources of new work, by object and content version (the DSL's shape). */
export interface WhiteboardBridgeBoardLinks {
  v: 1;
  links: WhiteboardBridgeBoardLink[];
}
export interface WhiteboardBridgeBoardLink {
  id: string;
  version: number;
  span?: { start: number; end: number };
  sources: { target: WhiteboardBridgeMarkTarget; versions: number[] }[];
}
/** What a part of the board is for. The runtime owns the colour and the line of each. */
export type WhiteboardBridgeTone = string;
/** The room of one equation version that is wider than it. Only that equation moves in it. */
export interface WhiteboardBridgeBoardWindow {
  id: string;
  version: number;
  left: number;
  width: number;
}
/**
 * One table that is wider than the board: its frame, lines and cells by id, and where each
 * authored column stands. It moves inside its room, where its first column stays, or stands in
 * parts that repeat some of its ink.
 */
export interface WhiteboardBridgeBoardTable {
  id: string;
  lines: string[];
  cells: { id: string; row: number; column: number }[];
  columns: { left: number; top: number; width: number }[];
  rowHeight: number;
  room?: { left: number; width: number; side: 'left' | 'right'; scrollFirst?: true };
  repeats?: { id: string; dx: number; dy: number }[];
}
/** One exact part and its tone: a whole version, its appended span, or a selected part. */
export interface WhiteboardBridgeToneItem {
  id: string;
  version: number;
  tone: WhiteboardBridgeTone;
  part?: WhiteboardBridgeMarkTarget;
}
/** Presentation the server derived from checked structure. Never authored. */
export interface WhiteboardBridgeBoardView {
  v: 1;
  /** Board width and page height, in board units. */
  width: number;
  height: number;
  tones: WhiteboardBridgeToneItem[];
  /** Where each view of the board safely starts, from the top down. */
  tops: number[];
  windows?: WhiteboardBridgeBoardWindow[];
  tables?: WhiteboardBridgeBoardTable[];
}
/** The place of one operation on another board width: position and size only. */
export type WhiteboardBridgePlace = Record<string, number | string | number[]>;
/** The same operations placed for another board width. The host applies one before `load`. */
export interface WhiteboardBridgeBoardLayout {
  width: number;
  height: number;
  tops: number[];
  windows?: WhiteboardBridgeBoardWindow[];
  tables?: WhiteboardBridgeBoardTable[];
  steps: Record<string, (WhiteboardBridgePlace | null)[]>;
}
/** One part of the visible board whose origin can be shown. */
export interface WhiteboardTraceItem {
  episodeId: string;
  id: string;
  version: number;
  /** The rendered text of the part, for a control's name. */
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface WhiteboardTraceSource {
  id: string;
  version: number;
  label: string;
  /** False when the source is no longer on the visible board. */
  live: boolean;
  /** Where a live source stands, in board units. */
  x?: number;
  y?: number;
  w?: number;
  h?: number;
}
export interface WhiteboardTraceSelection extends WhiteboardTraceItem {
  sources: WhiteboardTraceSource[];
}
// linked-board:end
// semantic-marks:end
export type WhiteboardBridgeOp =
  | (BridgeObjectOpBase & {
      op: 'write';
      x: number;
      y: number;
      text: string;
      size?: number;
      color?: WhiteboardBridgeColor;
      anchor?: WhiteboardBridgeTextAnchor;
      underline?: boolean;
    })
  | (BridgeObjectOpBase & {
      op: 'line';
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      color?: WhiteboardBridgeColor;
      width?: number;
      arrow?: WhiteboardBridgeArrow;
      dash?: boolean;
    })
  | (BridgeObjectOpBase & {
      op: 'rect';
      x: number;
      y: number;
      w: number;
      h: number;
      color?: WhiteboardBridgeColor;
      width?: number;
      fill?: WhiteboardBridgeColor;
    })
  | (BridgeObjectOpBase & {
      op: 'ellipse';
      cx: number;
      cy: number;
      rx: number;
      ry: number;
      rotate?: number;
      color?: WhiteboardBridgeColor;
      width?: number;
      fill?: WhiteboardBridgeColor;
    })
  | (BridgeObjectOpBase & {
      op: 'path';
      d: string;
      color?: WhiteboardBridgeColor;
      width?: number;
      fill?: WhiteboardBridgeColor;
      arrow?: WhiteboardBridgeArrow;
      dash?: boolean;
    })
  | (BridgeOpBase & { op: 'erase' } & (
        | { ids: string[] }
        | { region: { x: number; y: number; w: number; h: number } }
        | { all: true }
      ))
  | (BridgeObjectOpBase & {
      op: 'widget';
      kind: string;
      params?: Record<string, unknown>;
      expect?: Record<string, unknown>;
    })
  | (BridgeObjectOpBase & {
      op: 'equation';
      x: number;
      y: number;
      latex: string;
      size?: number;
      color?: WhiteboardBridgeColor;
      anchor?: WhiteboardBridgeTextAnchor;
    })
  | (BridgeObjectOpBase & {
      op: 'table';
      x: number;
      y: number;
      rows: string[][];
      size?: number;
      color?: WhiteboardBridgeColor;
    })
  | (BridgeObjectOpBase & {
      op: 'connector';
      from: string;
      to: string;
      relation?: WhiteboardBridgeConnectorRelation;
      label?: string;
      color?: WhiteboardBridgeColor;
      width?: number;
      arrow?: WhiteboardBridgeArrow;
      dash?: boolean;
    })
  | (BridgeOpBase & {
      op: 'transform';
      target: string;
      kind: WhiteboardBridgeTransformKind;
      text?: string;
      latex?: string;
      dx?: number;
      dy?: number;
    })
  | (BridgeObjectOpBase & {
      op: 'image';
      x: number;
      y: number;
      w: number;
      h: number;
      src: string;
      alt?: string;
      // native-regions:begin
      crop?: UnitArea;
      // native-regions:end
    })
  // native-effects:begin
  // native-regions:begin
  | (BridgeOpBase & { op: 'spotlight' | 'laser'; target: string; focus: UnitArea })
  // native-regions:end
  | (BridgeOpBase & { op: 'spotlight' | 'laser'; target: string })
  // native-effects:end
  // semantic-marks:begin
  | WhiteboardBridgeMark
  // linked-board:begin
  | WhiteboardBridgeGroupMark
  // linked-board:end
  | (BridgeOpBase & { op: 'laser'; target: string; part: WhiteboardBridgeMarkTarget })
  // semantic-marks:end
  | (BridgeOpBase & {
      op: 'refer';
      ids: string[];
    });

/** One narration sentence of a step on the bridge. */
export interface WhiteboardBridgeSentence {
  id: string;
  text: string;
  delivery?: Record<string, string | number | boolean>;
}

/** One step of a board program on the bridge. */
export interface WhiteboardBridgeStep {
  id: string;
  title: string;
  say: string;
  sentences: WhiteboardBridgeSentence[];
  ops: WhiteboardBridgeOp[];
}

/** The board program as the bridge sees it: the C1 `WhiteboardProgram`, by shape. */
export interface WhiteboardBridgeProgram {
  episodeId: string;
  title: string;
  lang: string;
  steps: WhiteboardBridgeStep[];
  // semantic-marks:begin
  penGestures?: true;
  // semantic-marks:end
  // guided-board:begin
  guidedBoard?: true;
  // host-camera:begin
  guidedViewTops?: number[];
  // host-camera:end
  // guided-board:end
  // linked-board:begin
  boardLinks?: WhiteboardBridgeBoardLinks;
  boardView?: WhiteboardBridgeBoardView;
  boardLayouts?: WhiteboardBridgeBoardLayout[];
  // linked-board-2:begin
  /** The linked runtime revision this board was measured on. Absent is the first. */
  boardRevision?: 2;
  // linked-board-2:end
  // linked-board:end
}

/** One op-timing entry of a timeline on the bridge (C2 `WhiteboardOpTimelineEntry`). */
export interface WhiteboardBridgeTimelineEntry {
  kind: 'op';
  stepId: string;
  opIndex: number;
  sentenceId: string;
  startMs: number;
  endMs: number;
}

/** The episode timeline as the bridge sees it (C2 `WhiteboardTimeline`, by shape). */
export interface WhiteboardBridgeTimeline {
  formatVersion?: 1;
  episodeId?: string;
  entries: WhiteboardBridgeTimelineEntry[];
}

/** One delivered episode: its program (only the steps this reader may see) and timeline. */
export interface WhiteboardBridgeEpisode {
  episodeId: string;
  program: WhiteboardBridgeProgram;
  /** The episode's timeline (the C2 contract), when the host has one. */
  timeline?: WhiteboardBridgeTimeline;
  // native-rasters:begin
  /** Inline bytes bound to the exact logical image refs in this delivery. */
  rasters?: WhiteboardBridgeRaster[];
  // native-rasters:end
}

// native-rasters:begin
export interface WhiteboardBridgeRaster {
  ref: string;
  mime: 'image/png' | 'image/jpeg' | 'image/webp';
  sha256: string;
  base64: string;
}

export const WHITEBOARD_RASTER_LIMITS = {
  imageBytes: 1_000_000,
  current: { count: 8, bytes: 2_000_000 },
  predecessors: { count: 16, bytes: 4_000_000 },
} as const;
const MAX_RASTER_BASE64 = Math.ceil(WHITEBOARD_RASTER_LIMITS.imageBytes / 3) * 4;
const RASTER_REF = /^[A-Za-z0-9_-]{1,128}$/u;
const RASTER_MIMES = new Set<unknown>(['image/png', 'image/jpeg', 'image/webp']);

function rasterByteLength(value: string): number {
  return (value.length / 4) * 3 - (value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0);
}

function rasterRefs(program: WhiteboardBridgeProgram): Set<string> {
  const refs = new Set<string>();
  for (const { ops } of program.steps) {
    for (const op of ops) if (op.op === 'image') refs.add(op.src);
  }
  return refs;
}

function parseRasters(
  value: unknown,
  program: WhiteboardBridgeProgram,
): WhiteboardBridgeRaster[] | null {
  if (!Array.isArray(value) || value.length > WHITEBOARD_RASTER_LIMITS.predecessors.count)
    return null;
  const refs = rasterRefs(program);
  const rasters: WhiteboardBridgeRaster[] = [];
  for (const item of value) {
    if (!isPlainObject(item) || Object.keys(item).length !== 4) return null;
    const { ref, mime, sha256, base64 } = item;
    if (
      typeof ref !== 'string' ||
      !RASTER_REF.test(ref) ||
      !refs.delete(ref) ||
      !RASTER_MIMES.has(mime) ||
      typeof sha256 !== 'string' ||
      !/^[0-9a-f]{64}$/u.test(sha256) ||
      typeof base64 !== 'string' ||
      base64.length === 0 ||
      base64.length > MAX_RASTER_BASE64 ||
      base64.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]+={0,2}$/u.test(base64) ||
      rasterByteLength(base64) > WHITEBOARD_RASTER_LIMITS.imageBytes
    ) {
      return null;
    }
    rasters.push({ ref, mime: mime as WhiteboardBridgeRaster['mime'], sha256, base64 });
  }
  return refs.size === 0 ? rasters : null;
}

function validRasterLoad(episodes: WhiteboardBridgeEpisode[]): boolean {
  if (episodes.every(({ rasters }) => rasters === undefined)) return true;
  let count = 0;
  let bytes = 0;
  // long-history:begin
  // Reserve the current episode first. Earlier episodes may borrow its unused
  // attachment slots only. Per-episode, byte and total limits still apply.
  const reserved = episodes.at(-1)?.rasters?.length ?? 0;
  count -= Math.max(0, WHITEBOARD_RASTER_LIMITS.current.count - reserved);
  // long-history:end
  const byRef = new Map<string, WhiteboardBridgeRaster>();
  for (const [index, { program, rasters }] of episodes.entries()) {
    const isCurrent = index === episodes.length - 1;
    const limit = isCurrent
      ? WHITEBOARD_RASTER_LIMITS.current
      : WHITEBOARD_RASTER_LIMITS.predecessors;
    if (isCurrent) {
      count = 0;
      bytes = 0;
    }
    if (rasters === undefined && rasterRefs(program).size) return false;
    for (const raster of rasters ?? []) {
      count++;
      bytes += rasterByteLength(raster.base64);
      if (count > limit.count || bytes > limit.bytes) return false;
      const prior = byRef.get(raster.ref);
      if (
        prior &&
        (prior.mime !== raster.mime ||
          prior.sha256 !== raster.sha256 ||
          prior.base64 !== raster.base64)
      )
        return false;
      byRef.set(raster.ref, raster);
    }
  }
  return true;
}

/** Accepts only a raster already checked by parseWhiteboardHostMessage. */
export function decodeWhiteboardRasterBytes(
  raster: WhiteboardBridgeRaster,
): Uint8Array<ArrayBuffer> {
  const binary = atob(raster.base64);
  return Uint8Array.from(binary, (byte) => byte.charCodeAt(0));
}
// native-rasters:end
/** A measured box of one board object, in board units. */
export interface WhiteboardMeasuredBox {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One finding of the runtime's own lint, as the upstream player reports it. */
export interface WhiteboardLintEntry {
  code: string;
  /** 1-based step number. */
  step: number;
  msg: string;
  ids: string[];
}

export interface WhiteboardLintResult {
  hard: WhiteboardLintEntry[];
  soft: WhiteboardLintEntry[];
}

/** One visible board object reported by `getState()`. */
export interface WhiteboardBoardStateObject {
  id: string;
  type: string;
  bbox?: [number, number, number, number];
  color?: string;
  step?: number;
  text?: string;
  groupId?: string;
}

/** One widget entry reported by `getState()`. */
export interface WhiteboardBoardWidgetState {
  id: string;
  kind: string;
  params?: Record<string, WhiteboardJsonValue>;
  state?: WhiteboardJsonValue;
}

/** One recorded student widget event inside `getState().student_events`. */
export interface WhiteboardBoardStudentEvent {
  t?: string;
  widget?: string;
  widgetId?: string;
  kind: string;
  event: string;
  param: string;
  from: WhiteboardJsonValue;
  to: WhiteboardJsonValue;
  result?: WhiteboardJsonValue;
  state?: WhiteboardJsonValue;
}

/** Bounded snapshot of the board state (upstream `getState()` plus Kafuo cursors). */
export interface WhiteboardBoardState {
  script?: string | null;
  episodeId?: string;
  stepId?: string | null;
  sentenceId?: string | null;
  atStep?: number;
  midStep?: boolean;
  objects: WhiteboardBoardStateObject[];
  widgets?: WhiteboardBoardWidgetState[];
  student_events?: WhiteboardBoardStudentEvent[];
}

/** The board state at the end of one step (the upstream `getState()` there). */
export interface WhiteboardStepSnapshot {
  stepId: string;
  state: WhiteboardBoardState;
}

/** One thing a student did with a widget (the upstream `student_events` entry). */
export interface WhiteboardWidgetEvent {
  widgetId: string;
  /** The widget kind. */
  kind: string;
  /** What happened, e.g. `drag`. */
  event: string;
  /** The parameter the student changed. */
  param: string;
  from: WhiteboardJsonValue;
  to: WhiteboardJsonValue;
  result?: WhiteboardJsonValue;
  state?: WhiteboardJsonValue;
}

// ---------------------------------------------------------------------------
// The catalogue
// ---------------------------------------------------------------------------

/** Host → runtime. */
export type WhiteboardHostMessage =
  /** Deliver the episodes the runtime may show, predecessors first; replaces what it had. */
  | (Envelope<'load'> & { episodes: WhiteboardBridgeEpisode[] })
  /** Rebuild the board to the start of a sentence (`null`: the episode's start). */
  | (Envelope<'seek'> & { episodeId: string; sentenceId: string | null })
  // semantic-marks:begin
  | (Envelope<'seek'> & { episodeId: string; sentenceId: string | null; episodeTimeMs: number })
  // semantic-marks:end
  /** A sentence starts at this episode time. */
  | (Envelope<'sentence'> & { episodeId: string; sentenceId: string; episodeTimeMs: number })
  /** A periodic clock reading. */
  | (Envelope<'clock'> & { episodeId: string; episodeTimeMs: number })
  | Envelope<'pause'>
  | Envelope<'resume'>
  /** The playback rate: any finite positive number (the approved set is the host's). */
  | (Envelope<'rate'> & { rate: number })
  /** The visible band of the board, in board units, driven by the host (the Camera). */
  | (Envelope<'view'> & { top: number; height: number; requestId?: string })
  /** Opt in to live cue geometry for the active, delivered episode. */
  | (Envelope<'camera-follow'> & { episodeId: string; requestId: string })
  // widget-input:begin
  /** Restore a draft scalar on an exact painted instance. No grading or Widget Event. */
  | (Envelope<'restore-widget-input'> & {
      episodeId: string;
      stepId: string;
      opIndex: number;
      widgetId: string;
      value: number;
    })
  // widget-input:end
  // linked-board:begin
  /**
   * Show where a visible part came from. `list` names every traceable part, `at` picks the
   * part under a point (`reach` is the touch allowance), `select` picks one by its content
   * version and `clear` removes the student's overlay. `show` frames one stored `source`, the
   * exact part and versions of it, for a review of the board as it was. `pan` moves the
   * equation under a point inside its own room, when it is wider than it. `look` does it for
   * one source of the picked part, by its place in the list. The teacher's ink never changes.
   */
  | (Envelope<'trace'> & {
      requestId: string;
      episodeId: string;
      action: 'list' | 'at' | 'select' | 'show' | 'pan' | 'look' | 'clear';
      x?: number;
      y?: number;
      dx?: number;
      reach?: number;
      id?: string;
      version?: number;
      index?: number;
      source?: WhiteboardBridgeBoardLink['sources'][number];
    })
  // linked-board:end
  /** Reduced motion: final states without animation, with the same holds. */
  | (Envelope<'motion'> & { reduced: boolean })
  /** Ask for the board state (bounded to what was delivered). */
  | (Envelope<'request-state'> & { requestId: string })
  /** Ask for the rendered evidence of one episode. */
  | (Envelope<'request-evidence'> & { requestId: string; episodeId: string });

/** Runtime → host. */
export type WhiteboardRuntimeMessage =
  /** The document is loaded and listens. */
  | Envelope<'ready'>
  /** A `load` was accepted. */
  | (Envelope<'loaded'> & { episodeIds: string[] })
  /** The board for this point is painted (after a `seek` or a `sentence`). */
  | (Envelope<'painted'> & { episodeId: string; sentenceId: string | null })
  /**
   * A frame for this view has been painted (the acknowledgment the Camera waits for, as the
   * lecture board's `LectureBoardFrame` reports its teaching view and window height).
   */
  | (Envelope<'view-painted'> & { top: number; height: number; requestId?: string })
  /** Measured geometry at one authored operation's cue on the active board. */
  | (Envelope<'camera-cue'> & {
      requestId: string;
      episodeId: string;
      stepId: string;
      opIndex: number;
      height: number;
      boxes: WhiteboardMeasuredBox[];
      // semantic-marks:begin
      phase?: 'before' | 'after';
      targetBoxes?: WhiteboardMeasuredBox[];
      // semantic-marks:end
    })
  /** The height of the board's content, in board units (vertical growth). */
  | (Envelope<'size'> & { height: number })
  /** The answer to `request-state`. */
  | (Envelope<'state'> & { requestId: string; state: WhiteboardBoardState })
  /** The answer to `request-evidence`: measured boxes, the runtime's lint, step-end states. */
  | (Envelope<'evidence'> & {
      requestId: string;
      episodeId: string;
      boxes: WhiteboardMeasuredBox[];
      lint: WhiteboardLintResult;
      snapshots: WhiteboardStepSnapshot[];
    })
  // linked-board:begin
  /**
   * The answer to `trace`. `items` has every part for `list`, and the equally plausible
   * parts for an unclear `at`: the host then asks the student which one.
   */
  | (Envelope<'traced'> & {
      requestId: string;
      episodeId: string;
      items: WhiteboardTraceItem[];
      selection?: WhiteboardTraceSelection;
    })
  // linked-board:end
  /** A student acted on a widget. */
  | (Envelope<'widget-event'> & { episodeId: string; event: WhiteboardWidgetEvent })
  /** The runtime failed; the host shows its unavailable state. */
  | (Envelope<'error'> & { code: string; message: string });

export type WhiteboardHostMessageKind = WhiteboardHostMessage['kind'];
export type WhiteboardRuntimeMessageKind = WhiteboardRuntimeMessage['kind'];

/** Every host → runtime kind. */
export const WHITEBOARD_HOST_MESSAGE_KINDS = [
  'load',
  'seek',
  'sentence',
  'clock',
  'pause',
  'resume',
  'rate',
  'view',
  'camera-follow',
  // widget-input:begin
  'restore-widget-input',
  // widget-input:end
  // linked-board:begin
  'trace',
  // linked-board:end
  'motion',
  'request-state',
  'request-evidence',
] as const satisfies readonly WhiteboardHostMessageKind[];

/** Every runtime → host kind. */
export const WHITEBOARD_RUNTIME_MESSAGE_KINDS = [
  'ready',
  'loaded',
  'painted',
  'view-painted',
  'camera-cue',
  'size',
  'state',
  'evidence',
  // linked-board:begin
  'traced',
  // linked-board:end
  'widget-event',
  'error',
] as const satisfies readonly WhiteboardRuntimeMessageKind[];

type _HostKindsExhaustive = [WhiteboardHostMessageKind] extends [
  (typeof WHITEBOARD_HOST_MESSAGE_KINDS)[number],
]
  ? true
  : never;
const _hostKindsExhaustive: _HostKindsExhaustive = true;
void _hostKindsExhaustive;

type _RuntimeKindsExhaustive = [WhiteboardRuntimeMessageKind] extends [
  (typeof WHITEBOARD_RUNTIME_MESSAGE_KINDS)[number],
]
  ? true
  : never;
const _runtimeKindsExhaustive: _RuntimeKindsExhaustive = true;
void _runtimeKindsExhaustive;

// ---------------------------------------------------------------------------
// Field checks
// ---------------------------------------------------------------------------

type Fields = Record<string, unknown>;

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const BRIDGE_COLORS: ReadonlySet<unknown> = new Set<WhiteboardBridgeColor>([
  'ink',
  'blue',
  'red',
  'green',
  'gray',
  'sun',
]);
const BRIDGE_ANCHORS: ReadonlySet<unknown> = new Set<WhiteboardBridgeTextAnchor>([
  'start',
  'middle',
  'end',
]);
const BRIDGE_TRANSFORM_KINDS: ReadonlySet<unknown> = new Set<WhiteboardBridgeTransformKind>([
  'equivalence',
  'approximation',
  'representation',
  'geometric',
]);
const BRIDGE_CONNECTOR_RELATIONS: ReadonlySet<unknown> = new Set<WhiteboardBridgeConnectorRelation>(
  ['causal', 'logical', 'spatial', 'procedural'],
);
/** A URL scheme (`https:`, `data:` …) or a protocol-relative `//`. */
const URL_LIKE = /^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/;
/** Internal sentinel distinguishing an invalid value from a valid JSON `null`. */
const INVALID = Symbol('invalid');

function hasForbiddenOwnKey(value: Fields): boolean {
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_KEYS.has(key)) return true;
  }
  return false;
}

function isPlainObject(value: unknown): value is Fields {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  return !hasForbiddenOwnKey(value as Fields);
}

function isId(value: unknown): value is string {
  return (
    typeof value === 'string' && value.trim() !== '' && value.length <= WHITEBOARD_BRIDGE_ID_MAX
  );
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isPositiveNumber(value: unknown): value is number {
  return isFiniteNumber(value) && value > 0;
}

function isNonNegInt(value: unknown, max = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max;
}

function isPosInt(value: unknown, max = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= max;
}

function isTime(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0;
}

function isProgramString(value: unknown): value is string {
  return typeof value === 'string' && value.length <= WHITEBOARD_BRIDGE_PROGRAM_TEXT_MAX;
}

function isNonEmptyString(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max;
}

function isNonBlankProgramString(value: unknown): value is string {
  return isProgramString(value) && value.trim() !== '';
}

function isColor(value: unknown): value is WhiteboardBridgeColor {
  return BRIDGE_COLORS.has(value);
}

function isAnchor(value: unknown): value is WhiteboardBridgeTextAnchor {
  return BRIDGE_ANCHORS.has(value);
}

function isArrow(value: unknown): value is WhiteboardBridgeArrow {
  return value === true || value === false || value === 'both';
}

function text(value: unknown): string | null {
  return typeof value === 'string' ? value.slice(0, WHITEBOARD_BRIDGE_TEXT_MAX) : null;
}

function ids(value: unknown, maxLength: number): string[] | null {
  if (!Array.isArray(value) || value.length > maxLength) return null;
  const out: string[] = [];
  // By index, so that a hole of a sparse list is read (as `undefined`) and refused.
  for (let index = 0; index < value.length; index += 1) {
    const id: unknown = value[index];
    if (!isId(id)) return null;
    out.push(id);
  }
  return out;
}

/**
 * Reconstructs a bounded, plain JSON value. Rejects functions, symbols, bigints, `undefined`,
 * non-finite numbers, non-plain objects, prototype-pollution keys, sparse arrays, oversized
 * strings/arrays/objects, excessive nesting depth and node-count blowups.
 */
function parseJsonValueInner(
  value: unknown,
  depth: number,
  budget: { remaining: number },
): WhiteboardJsonValue | typeof INVALID {
  if (budget.remaining <= 0) return INVALID;
  budget.remaining -= 1;

  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : INVALID;
  if (typeof value === 'string') {
    return value.length <= WHITEBOARD_BRIDGE_JSON_STRING_MAX ? value : INVALID;
  }

  if (Array.isArray(value)) {
    if (
      depth >= WHITEBOARD_BRIDGE_JSON_MAX_DEPTH ||
      value.length > WHITEBOARD_BRIDGE_JSON_MAX_ARRAY
    ) {
      return INVALID;
    }
    const out: WhiteboardJsonValue[] = [];
    for (let index = 0; index < value.length; index += 1) {
      const item = parseJsonValueInner(value[index], depth + 1, budget);
      if (item === INVALID) return INVALID;
      out.push(item);
    }
    return out;
  }

  if (!isPlainObject(value)) return INVALID;
  if (depth >= WHITEBOARD_BRIDGE_JSON_MAX_DEPTH) return INVALID;
  const keys = Object.keys(value);
  if (keys.length > WHITEBOARD_BRIDGE_JSON_MAX_KEYS) return INVALID;
  const out: { [key: string]: WhiteboardJsonValue } = {};
  for (const key of keys) {
    if (key.length > WHITEBOARD_BRIDGE_ID_MAX || FORBIDDEN_KEYS.has(key)) return INVALID;
    const item = parseJsonValueInner(value[key], depth + 1, budget);
    if (item === INVALID) return INVALID;
    out[key] = item;
  }
  return out;
}

function parseJsonValue(value: unknown): WhiteboardJsonValue | typeof INVALID {
  return parseJsonValueInner(value, 0, { remaining: WHITEBOARD_BRIDGE_JSON_MAX_NODES });
}

function parseJsonObject(value: unknown): Record<string, WhiteboardJsonValue> | null {
  if (!isPlainObject(value)) return null;
  const parsed = parseJsonValue(value);
  if (
    parsed === INVALID ||
    parsed === null ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed)
  ) {
    return null;
  }
  return parsed;
}

// ---------------------------------------------------------------------------
// Program & timeline parsers (C1 / C2 shapes)
// ---------------------------------------------------------------------------

function parseCue(value: unknown): WhiteboardBridgeCue | null {
  if (!isPlainObject(value)) return null;
  if (!isId(value.sentenceId) || !isNonBlankProgramString(value.text)) return null;
  if (value.occurrence !== undefined && !isPosInt(value.occurrence)) return null;
  return {
    sentenceId: value.sentenceId,
    text: value.text,
    ...(value.occurrence !== undefined ? { occurrence: value.occurrence } : {}),
  };
}

function parseDelivery(value: unknown): Record<string, string | number | boolean> | null {
  if (!isPlainObject(value)) return null;
  const keys = Object.keys(value);
  if (keys.length > WHITEBOARD_BRIDGE_MAX_DELIVERY_KEYS) return null;
  const out: Record<string, string | number | boolean> = {};
  for (const key of keys) {
    if (!isId(key) || FORBIDDEN_KEYS.has(key)) return null;
    const direction = value[key];
    if (typeof direction === 'string') {
      if (direction.length > WHITEBOARD_BRIDGE_JSON_STRING_MAX) return null;
      out[key] = direction;
    } else if (typeof direction === 'boolean' || isFiniteNumber(direction)) {
      out[key] = direction;
    } else {
      return null;
    }
  }
  return out;
}

function parseSentence(value: unknown): WhiteboardBridgeSentence | null {
  if (!isPlainObject(value)) return null;
  if (!isId(value.id) || !isProgramString(value.text)) return null;
  let delivery: Record<string, string | number | boolean> | undefined;
  if (value.delivery !== undefined) {
    const parsed = parseDelivery(value.delivery);
    if (!parsed) return null;
    delivery = parsed;
  }
  return {
    id: value.id,
    text: value.text,
    ...(delivery !== undefined ? { delivery } : {}),
  };
}

function parseTableRows(value: unknown): string[][] | null {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > WHITEBOARD_BRIDGE_MAX_TABLE_ROWS
  ) {
    return null;
  }
  const out: string[][] = [];
  let width: number | undefined;
  for (let r = 0; r < value.length; r += 1) {
    const row: unknown = value[r];
    if (!Array.isArray(row) || row.length === 0 || row.length > WHITEBOARD_BRIDGE_MAX_TABLE_COLS) {
      return null;
    }
    if (width !== undefined && row.length !== width) return null;
    width = row.length;
    const cells: string[] = [];
    for (let c = 0; c < row.length; c += 1) {
      const cell: unknown = row[c];
      if (typeof cell !== 'string' || cell.length > WHITEBOARD_BRIDGE_JSON_STRING_MAX) return null;
      cells.push(cell);
    }
    out.push(cells);
  }
  return out;
}

function parseOptionalObjectFields(
  raw: Fields,
): { cue?: WhiteboardBridgeCue; groupId?: string } | null {
  const out: { cue?: WhiteboardBridgeCue; groupId?: string } = {};
  if (raw.cue !== undefined) {
    const cue = parseCue(raw.cue);
    if (!cue) return null;
    out.cue = cue;
  }
  if (raw.groupId !== undefined) {
    if (!isId(raw.groupId)) return null;
    out.groupId = raw.groupId;
  }
  return out;
}

// semantic-marks:begin
const SEMANTIC_MARK_STYLES = new Set(['circle','underline','double_underline','arrow','box','trace','cancel']);
function parseMarkTarget(raw: unknown): WhiteboardBridgeMarkTarget | null {
  if (!isPlainObject(raw) || !isId(raw.id) || Object.keys(raw).some(key=>!['id','text','math','occurrence','row','column','region','members','area','path'].includes(key))) return null;
  const out: WhiteboardBridgeMarkTarget = { id: raw.id };
  for (const selector of ['text','math','region'] as const) {
    if (raw[selector] !== undefined) {
      if (!isNonBlankProgramString(raw[selector])) return null;
      out[selector] = raw[selector] as string;
    }
  }
  if (out.text && out.math || out.region && (out.text || out.math || raw.row !== undefined || raw.column !== undefined)) return null;
  if (raw.occurrence!==undefined) {
    if (!isNonNegInt(raw.occurrence,WHITEBOARD_BRIDGE_PROGRAM_TEXT_MAX) || raw.occurrence===0 || !(out.text||out.math)) return null;
    out.occurrence=raw.occurrence;
  }
  if (raw.row!==undefined) { if(!isNonNegInt(raw.row,WHITEBOARD_BRIDGE_MAX_TABLE_ROWS-1)) return null; out.row=raw.row; }
  if (raw.column!==undefined) { if(!isNonNegInt(raw.column,WHITEBOARD_BRIDGE_MAX_TABLE_COLS-1)) return null; out.column=raw.column; }
  if (raw.members!==undefined) {
    const members=ids(raw.members,WHITEBOARD_BRIDGE_MAX_IDS);
    if(!members||!members.length||new Set(members).size!==members.length) return null;
    out.members=members;
  }
  if(raw.area!==undefined) { if(!isUnitArea(raw.area)) return null; out.area=raw.area; }
  if(raw.path!==undefined) {
    if(!Array.isArray(raw.path)||raw.path.length<2||raw.path.length>WHITEBOARD_BRIDGE_MAX_OPS) return null;
    const path: {x:number;y:number}[]= [];
    for(const point of raw.path) {
      if(!isPlainObject(point)||Object.keys(point).length!==2||!isFiniteNumber(point.x)||!isFiniteNumber(point.y)||point.x<0||point.x>1||point.y<0||point.y>1) return null;
      path.push({x:point.x,y:point.y});
    }
    if(path.every(point=>point.x===path[0]!.x&&point.y===path[0]!.y)) return null;
    out.path=path;
  }
  if(out.region&&!out.area&&!out.path || out.path && !out.region || out.area&&(out.text||out.math)) return null;
  return out;
}
// linked-board:begin
function parseMarkTargets(raw: unknown, least: number): WhiteboardBridgeMarkTarget[] | null {
  if (!Array.isArray(raw) || raw.length < least || raw.length > WHITEBOARD_BRIDGE_MAX_IDS) return null;
  const out: WhiteboardBridgeMarkTarget[] = [];
  for (const item of raw) {
    const target = parseMarkTarget(item);
    if (!target) return null;
    out.push(target);
  }
  // Two equal parts cannot be told apart on the board.
  return new Set(out.map((target) => JSON.stringify(target))).size === out.length ? out : null;
}
function parseGroupMark(raw: Fields, cue?: WhiteboardBridgeCue): WhiteboardBridgeGroupMark | null {
  const brace = raw.style === 'brace';
  const keys = ['op', 'id', 'style', 'persistence', 'cue', ...(brace ? ['targets'] : ['target', 'destinations'])];
  if (!isId(raw.id) || Object.keys(raw).some((key) => !keys.includes(key))) return null;
  if (raw.persistence !== 'temporary' && raw.persistence !== 'persistent') return null;
  const parts = parseMarkTargets(brace ? raw.targets : raw.destinations, 2);
  if (!parts) return null;
  const persistence: 'temporary' | 'persistent' = raw.persistence;
  const base = { op: 'mark' as const, id: raw.id, persistence, ...(cue ? { cue } : {}) };
  if (brace) return { ...base, style: 'brace', targets: parts };
  const target = parseMarkTarget(raw.target);
  return target ? { ...base, style: 'distribution', target, destinations: parts } : null;
}
function parseBoardSource(raw: unknown): WhiteboardBridgeBoardLink['sources'][number] | null {
  if (!isPlainObject(raw) || Object.keys(raw).length !== 2 || !Array.isArray(raw.versions)) return null;
  const target = parseMarkTarget(raw.target);
  if (!target || raw.versions.length !== (target.members ?? [target.id]).length) return null;
  const versions: number[] = [];
  for (const version of raw.versions) {
    if (!isNonNegInt(version, WHITEBOARD_BRIDGE_MAX_TIMELINE_ENTRIES)) return null;
    versions.push(version);
  }
  return { target, versions };
}
function parseBoardLinks(raw: unknown): WhiteboardBridgeBoardLinks | null {
  if (!isPlainObject(raw) || raw.v !== 1 || !Array.isArray(raw.links)) return null;
  if (Object.keys(raw).length !== 2 || raw.links.length > WHITEBOARD_BRIDGE_MAX_TIMELINE_ENTRIES) return null;
  const links: WhiteboardBridgeBoardLink[] = [];
  const seen = new Set<string>();
  for (const item of raw.links) {
    if (!isPlainObject(item) || !isId(item.id) || !isNonNegInt(item.version, WHITEBOARD_BRIDGE_MAX_TIMELINE_ENTRIES) || !item.version) return null;
    if (Object.keys(item).some((key) => !['id', 'version', 'span', 'sources'].includes(key))) return null;
    const key = item.version + ':' + item.id;
    if (seen.has(key) || !Array.isArray(item.sources) || !item.sources.length || item.sources.length > WHITEBOARD_BRIDGE_MAX_IDS) return null;
    seen.add(key);
    const sources: WhiteboardBridgeBoardLink['sources'] = [];
    for (const raw of item.sources) {
      const source = parseBoardSource(raw);
      if (!source) return null;
      sources.push(source);
    }
    const link: WhiteboardBridgeBoardLink = { id: item.id, version: item.version, sources };
    if (item.span !== undefined) {
      const span = item.span;
      if (!isPlainObject(span) || Object.keys(span).length !== 2) return null;
      if (!isNonNegInt(span.start, WHITEBOARD_BRIDGE_PROGRAM_TEXT_MAX) || !isNonNegInt(span.end, WHITEBOARD_BRIDGE_PROGRAM_TEXT_MAX)) return null;
      if (!span.start || span.end <= span.start) return null;
      link.span = { start: span.start, end: span.end };
    }
    links.push(link);
  }
  return { v: 1, links };
}
/** Branches are named `a` to `z`, then `aa` and on. */
const BRIDGE_TONE = /^(?:[a-z]{1,2}|result)$/;
function parseBoardWindows(raw: unknown): WhiteboardBridgeBoardWindow[] | null {
  if (!Array.isArray(raw) || raw.length > WHITEBOARD_BRIDGE_MAX_TIMELINE_ENTRIES) return null;
  const windows: WhiteboardBridgeBoardWindow[] = [];
  for (const item of raw) {
    if (!isPlainObject(item) || Object.keys(item).length !== 4) return null;
    const { id, version, left, width } = item;
    if (!isId(id) || !isPosInt(version, WHITEBOARD_BRIDGE_MAX_TIMELINE_ENTRIES)) return null;
    if (!isFiniteNumber(left) || left < 0 || !isFiniteNumber(width) || width <= 0 || left + width > 4096) return null;
    windows.push({ id, version, left, width });
  }
  return windows;
}
/** Every item of a list read by `read`, or null when one is refused. */
function parseList<T>(raw: unknown, limit: number, read: (item: Fields) => T | null): T[] | null {
  if (!Array.isArray(raw) || raw.length > limit) return null;
  const out: T[] = [];
  for (const item of raw) {
    const value = isPlainObject(item) ? read(item) : null;
    if (value === null) return null;
    out.push(value);
  }
  return out;
}
const hasOnly = (raw: Fields, keys: readonly string[]) => Object.keys(raw).every((key) => keys.includes(key));
function parseBoardTables(raw: unknown, board: number): WhiteboardBridgeBoardTable[] | null {
  return parseList(raw, WHITEBOARD_BRIDGE_MAX_OPS, (item) => {
    if (!hasOnly(item, ['id', 'lines', 'cells', 'columns', 'rowHeight', 'room', 'repeats'])) return null;
    const { id, rowHeight, room: space } = item;
    if (!isId(id) || !isFiniteNumber(rowHeight) || rowHeight <= 0) return null;
    if (!Array.isArray(item.lines) || item.lines.length > WHITEBOARD_BRIDGE_MAX_OPS || !item.lines.every(isId)) return null;
    const lines = item.lines as string[];
    const columns = parseList(item.columns, WHITEBOARD_BRIDGE_MAX_TABLE_COLS, (column) => {
      const { left, top, width } = column;
      if (!hasOnly(column, ['left', 'top', 'width'])) return null;
      return isFiniteNumber(left) && isFiniteNumber(top) && isFiniteNumber(width) && width > 0 ? { left, top, width } : null;
    });
    if (!columns?.length) return null;
    const cells = parseList(item.cells, WHITEBOARD_BRIDGE_MAX_OPS, (cell) => {
      const { id, row, column } = cell;
      if (!hasOnly(cell, ['id', 'row', 'column']) || !isId(id)) return null;
      return isNonNegInt(row, WHITEBOARD_BRIDGE_MAX_TABLE_ROWS - 1) && isNonNegInt(column, columns.length - 1) ? { id, row, column } : null;
    });
    if (!cells) return null;
    const own = new Set([id, ...lines, ...cells.map((cell) => cell.id)]);
    if (own.size !== 1 + lines.length + cells.length) return null;
    let room: WhiteboardBridgeBoardTable['room'];
    if (space !== undefined) {
      if (!isPlainObject(space) || !hasOnly(space, ['left', 'width', 'side', 'scrollFirst'])) return null;
      if ('scrollFirst' in space && space.scrollFirst !== true) return null;
      const { left, width, side } = space;
      if (!isFiniteNumber(left) || left < 0 || !isFiniteNumber(width) || left + width > board) return null;
      if (width <= (space.scrollFirst ? 0 : columns[0]!.width) || (side !== 'left' && side !== 'right')) return null;
      room = { left, width, side, ...(space.scrollFirst === true && { scrollFirst: true as const }) };
    }
    const repeats = item.repeats === undefined ? undefined : parseList(item.repeats, WHITEBOARD_BRIDGE_MAX_OPS, (repeat) => {
      const { id, dx, dy } = repeat;
      if (!hasOnly(repeat, ['id', 'dx', 'dy']) || !isId(id) || !own.has(id)) return null;
      return isFiniteNumber(dx) && isFiniteNumber(dy) ? { id, dx, dy } : null;
    });
    if (repeats === null) return null;
    return { id, lines, cells, columns, rowHeight, ...(room ? { room } : {}), ...(repeats ? { repeats } : {}) };
  });
}
/** The size of one board view and the safe start of each. */
function parseViewSize(raw: Fields): { width: number; height: number; tops: number[] } | null {
  const { width, height } = raw;
  if (!isFiniteNumber(width) || width < 320 || width > 4096) return null;
  if (!isFiniteNumber(height) || height < 320 || height > 8192) return null;
  if (!Array.isArray(raw.tops) || !raw.tops.length || raw.tops.length > WHITEBOARD_BRIDGE_MAX_TIMELINE_ENTRIES) return null;
  const tops: number[] = [];
  for (const top of raw.tops) {
    if (!isFiniteNumber(top) || top < 0 || (tops.length && top <= tops[tops.length - 1]!)) return null;
    tops.push(top);
  }
  return { width, height, tops };
}
function parseBoardView(raw: unknown): WhiteboardBridgeBoardView | null {
  if (!isPlainObject(raw) || raw.v !== 1 || Object.keys(raw).some((key) => !['v', 'width', 'height', 'tones', 'tops', 'bottom', 'opens', 'windows', 'tables'].includes(key))) return null;
  const size = parseViewSize(raw);
  if (!size) return null;
  const windows = raw.windows === undefined ? undefined : parseBoardWindows(raw.windows);
  const tables = raw.tables === undefined ? undefined : parseBoardTables(raw.tables, size.width);
  if (windows === null || tables === null) return null;
  if (!Array.isArray(raw.tones) || raw.tones.length > WHITEBOARD_BRIDGE_MAX_TIMELINE_ENTRIES) return null;
  const tones: WhiteboardBridgeToneItem[] = [];
  for (const item of raw.tones) {
    if (!isPlainObject(item) || !isId(item.id) || typeof item.tone !== 'string' || !BRIDGE_TONE.test(item.tone)) return null;
    if (!isPosInt(item.version, WHITEBOARD_BRIDGE_MAX_TIMELINE_ENTRIES)) return null;
    if (Object.keys(item).some((key) => !['id', 'version', 'tone', 'part', 'links'].includes(key))) return null;
    const part = item.part === undefined ? undefined : parseMarkTarget(item.part);
    if (part === null) return null;
    tones.push({ id: item.id, version: item.version, tone: item.tone, ...(part ? { part } : {}) });
  }
  return { v: 1, ...size, tones, ...(windows ? { windows } : {}), ...(tables ? { tables } : {}) };
}
const BRIDGE_PLACE_FIELDS: ReadonlySet<string> = new Set([
  'x', 'y', 'w', 'h', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'rx', 'ry', 'dx', 'dy', 'size', 'width', 'd', 'text', 'columnWidths',
]);
function parsePlace(raw: unknown): WhiteboardBridgePlace | null {
  if (!isPlainObject(raw)) return null;
  for (const [key, value] of Object.entries(raw)) {
    if (!BRIDGE_PLACE_FIELDS.has(key)) return null;
    const list = key === 'columnWidths';
    const words = key === 'd' || key === 'text';
    if (list ? !Array.isArray(value) || !value.every(isFiniteNumber) : words ? typeof value !== 'string' || value.length > WHITEBOARD_BRIDGE_PROGRAM_TEXT_MAX : !isFiniteNumber(value)) return null;
  }
  return { ...raw } as WhiteboardBridgePlace;
}
function parseBoardLayouts(raw: unknown, steps: readonly { id: string; ops: readonly unknown[] }[]): WhiteboardBridgeBoardLayout[] | null {
  if (!Array.isArray(raw) || raw.length > 4) return null;
  const layouts: WhiteboardBridgeBoardLayout[] = [];
  for (const item of raw) {
    if (!isPlainObject(item) || !isPlainObject(item.steps)) return null;
    if (Object.keys(item).some((key) => !['width', 'height', 'tops', 'bottom', 'opens', 'windows', 'tables', 'steps'].includes(key))) return null;
    const size = parseViewSize(item);
    if (!size || Object.keys(item.steps).length !== steps.length) return null;
    const windows = item.windows === undefined ? undefined : parseBoardWindows(item.windows);
    const tables = item.tables === undefined ? undefined : parseBoardTables(item.tables, size.width);
    if (windows === null || tables === null) return null;
    const places: WhiteboardBridgeBoardLayout['steps'] = {};
    for (const { id, ops } of steps) {
      const list = Object.hasOwn(item.steps, id) ? item.steps[id] : null;
      if (!Array.isArray(list) || list.length !== ops.length) return null;
      const parsed = list.map((place) => (place === null ? null : parsePlace(place)));
      if (parsed.some((place, i) => !place && list[i] !== null)) return null;
      places[id] = parsed;
    }
    layouts.push({ ...size, ...(windows ? { windows } : {}), ...(tables ? { tables } : {}), steps: places });
  }
  return layouts;
}
// linked-board:end
// semantic-marks:end
function parseOp(raw: unknown): WhiteboardBridgeOp | null {
  if (!isPlainObject(raw) || typeof raw.op !== 'string') return null;
  const kind = raw.op;

  let cue: WhiteboardBridgeCue | undefined;
  if (raw.cue !== undefined) {
    const parsedCue = parseCue(raw.cue);
    if (!parsedCue) return null;
    cue = parsedCue;
  }

  // semantic-marks:begin
  // linked-board:begin
  if (kind === 'mark' && (raw.style === 'brace' || raw.style === 'distribution')) {
    return parseGroupMark(raw, cue);
  }
  // linked-board:end
  if(kind==='mark') {
    if(!isId(raw.id)||!SEMANTIC_MARK_STYLES.has(String(raw.style))||!(raw.persistence==='temporary'||raw.persistence==='persistent')||Object.keys(raw).some(key=>!['op','id','style','target','to','persistence','sourceStep','cue'].includes(key))) return null;
    const target=parseMarkTarget(raw.target);
    if(!target) return null;
    const base={op:'mark' as const,id:raw.id,target,persistence:raw.persistence as 'temporary'|'persistent',...(cue?{cue}:{})};
    if(raw.style==='arrow') {
      const to=parseMarkTarget(raw.to);
      if(!to||raw.sourceStep!==undefined) return null;
      return {...base,style:'arrow',to};
    }
    if(raw.style==='cancel') {
      if(!isId(raw.sourceStep)||raw.to!==undefined) return null;
      return {...base,style:'cancel',sourceStep:raw.sourceStep};
    }
    if(raw.to!==undefined||raw.sourceStep!==undefined) return null;
    return {...base,style:raw.style as Exclude<WhiteboardBridgeMarkStyle,'arrow'|'cancel'>};
  }
  if(kind==='laser'&&raw.part!==undefined) {
    if(!isId(raw.target)||!cue||Object.keys(raw).some(key=>!['op','target','part','cue'].includes(key))) return null;
    const part=parseMarkTarget(raw.part);
    if(!part||part.id!==raw.target) return null;
    return {op:'laser',target:raw.target,part,cue};
  }
  // semantic-marks:end
  if (kind === 'erase') {
    const hasIds = raw.ids !== undefined;
    const hasRegion = raw.region !== undefined;
    const hasAll = raw.all !== undefined;
    if (Number(hasIds) + Number(hasRegion) + Number(hasAll) !== 1) return null;
    if (hasIds) {
      const list = ids(raw.ids, WHITEBOARD_BRIDGE_MAX_IDS);
      if (!list) return null;
      return { op: 'erase', ids: list, ...(cue ? { cue } : {}) };
    }
    if (hasRegion) {
      if (!isPlainObject(raw.region)) return null;
      const { x, y, w, h } = raw.region;
      if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(w) || !isFiniteNumber(h)) {
        return null;
      }
      return { op: 'erase', region: { x, y, w, h }, ...(cue ? { cue } : {}) };
    }
    if (raw.all !== true) return null;
    return { op: 'erase', all: true, ...(cue ? { cue } : {}) };
  }

  if (kind === 'transform') {
    if (!isId(raw.target) || !BRIDGE_TRANSFORM_KINDS.has(raw.kind)) return null;
    const tKind = raw.kind as WhiteboardBridgeTransformKind;
    const hasText = raw.text !== undefined;
    const hasLatex = raw.latex !== undefined;
    const hasDx = raw.dx !== undefined;
    const hasDy = raw.dy !== undefined;
    if (hasText && !isNonBlankProgramString(raw.text)) return null;
    if (hasLatex && !isNonBlankProgramString(raw.latex)) return null;
    if (hasDx && !isFiniteNumber(raw.dx)) return null;
    if (hasDy && !isFiniteNumber(raw.dy)) return null;
    if (tKind === 'geometric') {
      if (hasText || hasLatex || (!hasDx && !hasDy)) return null;
      return {
        op: 'transform',
        target: raw.target,
        kind: tKind,
        ...(hasDx ? { dx: raw.dx as number } : {}),
        ...(hasDy ? { dy: raw.dy as number } : {}),
        ...(cue ? { cue } : {}),
      };
    }
    if (hasDx || hasDy || hasText === hasLatex) return null;
    return {
      op: 'transform',
      target: raw.target,
      kind: tKind,
      ...(hasText ? { text: raw.text as string } : {}),
      ...(hasLatex ? { latex: raw.latex as string } : {}),
      ...(cue ? { cue } : {}),
    };
  }

  if (kind === 'refer') {
    const list = ids(raw.ids, WHITEBOARD_BRIDGE_MAX_IDS);
    if (!list || list.length === 0) return null;
    return { op: 'refer', ids: list, ...(cue ? { cue } : {}) };
  }
  // native-effects:begin
  if (kind === 'spotlight' || kind === 'laser') {
    // native-regions:begin
    if (raw.focus !== undefined) {
      if (
        !isId(raw.target) ||
        !isUnitArea(raw.focus) ||
        Object.keys(raw).some((k) => !['op', 'target', 'cue', 'focus'].includes(k))
      )
        return null;
      return { op: kind, target: raw.target, focus: raw.focus, ...(cue ? { cue } : {}) };
    }
    // native-regions:end
    if (!isId(raw.target) || Object.keys(raw).some((key) => !['op', 'target', 'cue'].includes(key)))
      return null;
    return { op: kind, target: raw.target, ...(cue ? { cue } : {}) };
  }
  // native-effects:end

  if (!isId(raw.id)) return null;
  const base = parseOptionalObjectFields(raw);
  if (!base) return null;

  if (kind === 'write') {
    if (
      !isFiniteNumber(raw.x) ||
      !isFiniteNumber(raw.y) ||
      !isNonEmptyString(raw.text, WHITEBOARD_BRIDGE_PROGRAM_TEXT_MAX)
    ) {
      return null;
    }
    if (raw.size !== undefined && !isPositiveNumber(raw.size)) return null;
    if (raw.color !== undefined && !isColor(raw.color)) return null;
    if (raw.anchor !== undefined && !isAnchor(raw.anchor)) return null;
    if (raw.underline !== undefined && typeof raw.underline !== 'boolean') return null;
    return {
      op: 'write',
      id: raw.id,
      x: raw.x,
      y: raw.y,
      text: raw.text,
      ...(raw.size !== undefined ? { size: raw.size } : {}),
      ...(raw.color !== undefined ? { color: raw.color } : {}),
      ...(raw.anchor !== undefined ? { anchor: raw.anchor } : {}),
      ...(raw.underline !== undefined ? { underline: raw.underline } : {}),
      ...base,
    };
  }

  if (kind === 'line') {
    if (
      !isFiniteNumber(raw.x1) ||
      !isFiniteNumber(raw.y1) ||
      !isFiniteNumber(raw.x2) ||
      !isFiniteNumber(raw.y2)
    ) {
      return null;
    }
    if (raw.color !== undefined && !isColor(raw.color)) return null;
    if (raw.width !== undefined && !isPositiveNumber(raw.width)) return null;
    if (raw.arrow !== undefined && !isArrow(raw.arrow)) return null;
    if (raw.dash !== undefined && typeof raw.dash !== 'boolean') return null;
    return {
      op: 'line',
      id: raw.id,
      x1: raw.x1,
      y1: raw.y1,
      x2: raw.x2,
      y2: raw.y2,
      ...(raw.color !== undefined ? { color: raw.color } : {}),
      ...(raw.width !== undefined ? { width: raw.width } : {}),
      ...(raw.arrow !== undefined ? { arrow: raw.arrow } : {}),
      ...(raw.dash !== undefined ? { dash: raw.dash } : {}),
      ...base,
    };
  }

  if (kind === 'rect') {
    if (
      !isFiniteNumber(raw.x) ||
      !isFiniteNumber(raw.y) ||
      !isFiniteNumber(raw.w) ||
      !isFiniteNumber(raw.h)
    ) {
      return null;
    }
    if (raw.color !== undefined && !isColor(raw.color)) return null;
    if (raw.width !== undefined && !isPositiveNumber(raw.width)) return null;
    if (raw.fill !== undefined && !isColor(raw.fill)) return null;
    return {
      op: 'rect',
      id: raw.id,
      x: raw.x,
      y: raw.y,
      w: raw.w,
      h: raw.h,
      ...(raw.color !== undefined ? { color: raw.color } : {}),
      ...(raw.width !== undefined ? { width: raw.width } : {}),
      ...(raw.fill !== undefined ? { fill: raw.fill } : {}),
      ...base,
    };
  }

  if (kind === 'ellipse') {
    if (
      !isFiniteNumber(raw.cx) ||
      !isFiniteNumber(raw.cy) ||
      !isFiniteNumber(raw.rx) ||
      !isFiniteNumber(raw.ry)
    ) {
      return null;
    }
    if (raw.rotate !== undefined && !isFiniteNumber(raw.rotate)) return null;
    if (raw.color !== undefined && !isColor(raw.color)) return null;
    if (raw.width !== undefined && !isPositiveNumber(raw.width)) return null;
    if (raw.fill !== undefined && !isColor(raw.fill)) return null;
    return {
      op: 'ellipse',
      id: raw.id,
      cx: raw.cx,
      cy: raw.cy,
      rx: raw.rx,
      ry: raw.ry,
      ...(raw.rotate !== undefined ? { rotate: raw.rotate } : {}),
      ...(raw.color !== undefined ? { color: raw.color } : {}),
      ...(raw.width !== undefined ? { width: raw.width } : {}),
      ...(raw.fill !== undefined ? { fill: raw.fill } : {}),
      ...base,
    };
  }

  if (kind === 'path') {
    if (!isNonEmptyString(raw.d, WHITEBOARD_BRIDGE_PROGRAM_TEXT_MAX)) return null;
    if (raw.color !== undefined && !isColor(raw.color)) return null;
    if (raw.width !== undefined && !isPositiveNumber(raw.width)) return null;
    if (raw.fill !== undefined && !isColor(raw.fill)) return null;
    if (raw.arrow !== undefined && !isArrow(raw.arrow)) return null;
    if (raw.dash !== undefined && typeof raw.dash !== 'boolean') return null;
    return {
      op: 'path',
      id: raw.id,
      d: raw.d,
      ...(raw.color !== undefined ? { color: raw.color } : {}),
      ...(raw.width !== undefined ? { width: raw.width } : {}),
      ...(raw.fill !== undefined ? { fill: raw.fill } : {}),
      ...(raw.arrow !== undefined ? { arrow: raw.arrow } : {}),
      ...(raw.dash !== undefined ? { dash: raw.dash } : {}),
      ...base,
    };
  }

  if (kind === 'widget') {
    if (!isId(raw.kind)) return null;
    let params: Record<string, WhiteboardJsonValue> | undefined;
    if (raw.params !== undefined) {
      const parsed = parseJsonObject(raw.params);
      if (!parsed) return null;
      params = parsed;
    }
    let expect: Record<string, WhiteboardJsonValue> | undefined;
    if (raw.expect !== undefined) {
      const parsed = parseJsonObject(raw.expect);
      if (!parsed) return null;
      expect = parsed;
    }
    return {
      op: 'widget',
      id: raw.id,
      kind: raw.kind,
      ...(params !== undefined ? { params } : {}),
      ...(expect !== undefined ? { expect } : {}),
      ...base,
    };
  }

  if (kind === 'equation') {
    if (!isFiniteNumber(raw.x) || !isFiniteNumber(raw.y) || !isNonBlankProgramString(raw.latex)) {
      return null;
    }
    if (raw.size !== undefined && !isPositiveNumber(raw.size)) return null;
    if (raw.color !== undefined && !isColor(raw.color)) return null;
    if (raw.anchor !== undefined && !isAnchor(raw.anchor)) return null;
    return {
      op: 'equation',
      id: raw.id,
      x: raw.x,
      y: raw.y,
      latex: raw.latex,
      ...(raw.size !== undefined ? { size: raw.size } : {}),
      ...(raw.color !== undefined ? { color: raw.color } : {}),
      ...(raw.anchor !== undefined ? { anchor: raw.anchor } : {}),
      ...base,
    };
  }

  if (kind === 'table') {
    if (!isFiniteNumber(raw.x) || !isFiniteNumber(raw.y)) return null;
    const rows = parseTableRows(raw.rows);
    if (!rows) return null;
    if (raw.size !== undefined && !isPositiveNumber(raw.size)) return null;
    if (raw.color !== undefined && !isColor(raw.color)) return null;
    return {
      op: 'table',
      id: raw.id,
      x: raw.x,
      y: raw.y,
      rows,
      ...(raw.size !== undefined ? { size: raw.size } : {}),
      ...(raw.color !== undefined ? { color: raw.color } : {}),
      ...base,
    };
  }

  if (kind === 'connector') {
    if (!isId(raw.from) || !isId(raw.to) || raw.from === raw.to) return null;
    if (raw.relation !== undefined && !BRIDGE_CONNECTOR_RELATIONS.has(raw.relation)) return null;
    if (raw.label !== undefined && !isNonBlankProgramString(raw.label)) return null;
    if (raw.color !== undefined && !isColor(raw.color)) return null;
    if (raw.width !== undefined && !isPositiveNumber(raw.width)) return null;
    if (raw.arrow !== undefined && !isArrow(raw.arrow)) return null;
    if (raw.dash !== undefined && typeof raw.dash !== 'boolean') return null;
    return {
      op: 'connector',
      id: raw.id,
      from: raw.from,
      to: raw.to,
      ...(raw.relation !== undefined
        ? { relation: raw.relation as WhiteboardBridgeConnectorRelation }
        : {}),
      ...(raw.label !== undefined ? { label: raw.label } : {}),
      ...(raw.color !== undefined ? { color: raw.color } : {}),
      ...(raw.width !== undefined ? { width: raw.width } : {}),
      ...(raw.arrow !== undefined ? { arrow: raw.arrow } : {}),
      ...(raw.dash !== undefined ? { dash: raw.dash } : {}),
      ...base,
    };
  }

  if (kind === 'image') {
    if (
      !isFiniteNumber(raw.x) ||
      !isFiniteNumber(raw.y) ||
      !isPositiveNumber(raw.w) ||
      !isPositiveNumber(raw.h) ||
      !isId(raw.src) ||
      URL_LIKE.test(raw.src)
    ) {
      return null;
    }
    // native-regions:begin
    if (raw.crop !== undefined && !isUnitArea(raw.crop)) return null;
    // native-regions:end
    if (raw.alt !== undefined && !isProgramString(raw.alt)) return null;
    return {
      op: 'image',
      id: raw.id,
      x: raw.x,
      y: raw.y,
      w: raw.w,
      h: raw.h,
      src: raw.src,
      // native-regions:begin
      ...(raw.crop !== undefined ? { crop: raw.crop } : {}),
      // native-regions:end
      ...(raw.alt !== undefined ? { alt: raw.alt } : {}),
      ...base,
    };
  }

  return null;
}

function parseStep(value: unknown, seenSentenceIds: Set<string>): WhiteboardBridgeStep | null {
  if (!isPlainObject(value)) return null;
  if (!isId(value.id) || !isProgramString(value.title) || !isProgramString(value.say)) return null;
  if (!Array.isArray(value.sentences) || value.sentences.length > WHITEBOARD_BRIDGE_MAX_SENTENCES) {
    return null;
  }
  if (!Array.isArray(value.ops) || value.ops.length > WHITEBOARD_BRIDGE_MAX_OPS) return null;

  const sentences: WhiteboardBridgeSentence[] = [];
  for (let index = 0; index < value.sentences.length; index += 1) {
    const parsed = parseSentence(value.sentences[index]);
    if (!parsed || seenSentenceIds.has(parsed.id)) return null;
    seenSentenceIds.add(parsed.id);
    sentences.push(parsed);
  }

  const ops: WhiteboardBridgeOp[] = [];
  for (let index = 0; index < value.ops.length; index += 1) {
    const parsed = parseOp(value.ops[index]);
    if (!parsed) return null;
    ops.push(parsed);
  }

  return {
    id: value.id,
    title: value.title,
    say: value.say,
    sentences,
    ops,
  };
}

function parseProgram(value: unknown, expectedEpisodeId: string): WhiteboardBridgeProgram | null {
  if (!isPlainObject(value)) return null;
  if (
    value.episodeId !== expectedEpisodeId ||
    !isProgramString(value.title) ||
    !isId(value.lang) ||
    !Array.isArray(value.steps) ||
    value.steps.length > WHITEBOARD_BRIDGE_MAX_STEPS
  ) {
    return null;
  }
  const steps: WhiteboardBridgeStep[] = [];
  const seenStepIds = new Set<string>();
  const seenSentenceIds = new Set<string>();
  for (let index = 0; index < value.steps.length; index += 1) {
    const parsed = parseStep(value.steps[index], seenSentenceIds);
    if (!parsed || seenStepIds.has(parsed.id)) return null;
    seenStepIds.add(parsed.id);
    steps.push(parsed);
  }
  // semantic-marks:begin
  if(value.penGestures!==undefined&&value.penGestures!==true) return null;
  if(value.penGestures!==true&&steps.some(step=>step.ops.some(op=>op.op==='mark'||op.op==='laser'&&'part' in op))) return null;
  // semantic-marks:end
  // guided-board:begin
  if(value.guidedBoard!==undefined&&(value.guidedBoard!==true||value.penGestures!==true))return null;
  // host-camera:begin
  const tops = value.guidedViewTops;
  if (tops !== undefined) {
    if (value.guidedBoard !== true || !Array.isArray(tops) || !tops.length || !Number.isFinite(tops[0])) return null;
    const pages = new Set<number>();
    for (const step of steps) for (const op of step.ops) {
      if (op.op === 'write' || op.op === 'equation') pages.add(Math.floor((op.y - tops[0]) / 900));
    }
    if (tops.length !== pages.size || !Array.from(tops).every((top, i) =>
      Number.isFinite(top) && top >= 0 && Math.abs(top - tops[0] - i * 900) < 1e-6 && pages.has(i))) return null;
  }
  // host-camera:end
  // guided-board:end
  // linked-board:begin
  const boardLinks = value.boardLinks === undefined ? undefined : parseBoardLinks(value.boardLinks);
  if (boardLinks === null || (boardLinks && value.guidedBoard !== true)) return null;
  const grouped = steps.some(({ ops }) =>
    ops.some((op) => op.op === 'mark' && (op.style === 'brace' || op.style === 'distribution')),
  );
  if (grouped && !boardLinks) return null;
  const boardView = value.boardView === undefined ? undefined : parseBoardView(value.boardView);
  if (boardView === null || (boardView && value.guidedBoard !== true)) return null;
  const boardLayouts = value.boardLayouts === undefined ? undefined : parseBoardLayouts(value.boardLayouts, steps);
  if (boardLayouts === null || (boardLayouts && !boardView)) return null;
  // linked-board-2:begin
  if (value.boardRevision !== undefined && (value.boardRevision !== 2 || value.guidedBoard !== true)) return null;
  // linked-board-2:end
  // linked-board:end
  return {
    episodeId: expectedEpisodeId,
    title: value.title,
    lang: value.lang,
    steps,
    // semantic-marks:begin
    ...(value.penGestures===true?{penGestures:true as const}:{}),
    // semantic-marks:end
    // guided-board:begin
    ...(value.guidedBoard===true?{guidedBoard:true as const}:{}),
    // host-camera:begin
    ...(tops ? { guidedViewTops: [...tops] } : {}),
    // host-camera:end
    // guided-board:end
    // linked-board:begin
    ...(boardLinks ? { boardLinks } : {}),
    ...(boardView ? { boardView } : {}),
    ...(boardLayouts ? { boardLayouts } : {}),
    // linked-board-2:begin
    ...(value.boardRevision === 2 ? { boardRevision: 2 as const } : {}),
    // linked-board-2:end
    // linked-board:end
  };
}

function parseTimelineEntry(value: unknown): WhiteboardBridgeTimelineEntry | null {
  if (!isPlainObject(value)) return null;
  if (value.kind !== 'op') return null;
  if (
    !isId(value.stepId) ||
    !isNonNegInt(value.opIndex, WHITEBOARD_BRIDGE_MAX_OPS - 1) ||
    !isId(value.sentenceId) ||
    !isTime(value.startMs) ||
    !isTime(value.endMs) ||
    value.endMs < value.startMs
  ) {
    return null;
  }
  return {
    kind: 'op',
    stepId: value.stepId,
    opIndex: value.opIndex,
    sentenceId: value.sentenceId,
    startMs: value.startMs,
    endMs: value.endMs,
  };
}

function parseTimeline(value: unknown, expectedEpisodeId: string): WhiteboardBridgeTimeline | null {
  if (!isPlainObject(value)) return null;
  if (value.formatVersion !== undefined && value.formatVersion !== 1) return null;
  if (value.episodeId !== undefined && value.episodeId !== expectedEpisodeId) return null;
  if (
    !Array.isArray(value.entries) ||
    value.entries.length > WHITEBOARD_BRIDGE_MAX_TIMELINE_ENTRIES
  ) {
    return null;
  }
  const entries: WhiteboardBridgeTimelineEntry[] = [];
  for (let index = 0; index < value.entries.length; index += 1) {
    const parsed = parseTimelineEntry(value.entries[index]);
    if (!parsed) return null;
    entries.push(parsed);
  }
  return {
    ...(value.formatVersion !== undefined ? { formatVersion: 1 as const } : {}),
    ...(value.episodeId !== undefined ? { episodeId: expectedEpisodeId } : {}),
    entries,
  };
}

function episode(value: unknown): WhiteboardBridgeEpisode | null {
  if (!isPlainObject(value) || !isId(value.episodeId)) return null;
  const program = parseProgram(value.program, value.episodeId);
  if (!program) return null;
  let timeline: WhiteboardBridgeTimeline | undefined;
  if (value.timeline !== undefined) {
    const parsed = parseTimeline(value.timeline, value.episodeId);
    if (!parsed) return null;
    timeline = parsed;
  }
  // native-rasters:begin
  const rasters = value.rasters === undefined ? undefined : parseRasters(value.rasters, program);
  if (rasters === null) return null;
  // native-rasters:end
  return {
    episodeId: value.episodeId,
    program,
    ...(timeline !== undefined ? { timeline } : {}),
    // native-rasters:begin
    ...(rasters !== undefined ? { rasters } : {}),
    // native-rasters:end
  };
}

// ---------------------------------------------------------------------------
// Runtime state, evidence & widget-event parsers
// ---------------------------------------------------------------------------

function box(value: unknown): WhiteboardMeasuredBox | null {
  if (!isPlainObject(value) || !isId(value.id)) return null;
  const { x, y, w, h } = value;
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(w) || !isFiniteNumber(h)) {
    return null;
  }
  if (w < 0 || h < 0) return null;
  return { id: value.id, x, y, w, h };
}

function lintEntry(value: unknown): WhiteboardLintEntry | null {
  if (!isPlainObject(value) || !isId(value.code)) return null;
  if (!isPosInt(value.step)) return null;
  const msg = text(value.msg);
  const entryIds = ids(value.ids, WHITEBOARD_BRIDGE_MAX_IDS);
  if (msg === null || entryIds === null) return null;
  return { code: value.code, step: value.step, msg, ids: entryIds };
}

function lintList(value: unknown): WhiteboardLintEntry[] | null {
  if (!Array.isArray(value) || value.length > WHITEBOARD_BRIDGE_MAX_LINT_ENTRIES) return null;
  const out: WhiteboardLintEntry[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const entry = lintEntry(value[index]);
    if (!entry) return null;
    out.push(entry);
  }
  return out;
}

function lint(value: unknown): WhiteboardLintResult | null {
  if (!isPlainObject(value)) return null;
  const hard = lintList(value.hard);
  const soft = lintList(value.soft);
  if (!hard || !soft) return null;
  return { hard, soft };
}

function parseBoardStateObject(value: unknown): WhiteboardBoardStateObject | null {
  if (!isPlainObject(value) || !isId(value.id) || !isId(value.type)) return null;
  let bbox: [number, number, number, number] | undefined;
  if (value.bbox !== undefined) {
    if (!Array.isArray(value.bbox) || value.bbox.length !== 4) return null;
    const x: unknown = value.bbox[0];
    const y: unknown = value.bbox[1];
    const w: unknown = value.bbox[2];
    const h: unknown = value.bbox[3];
    if (
      !isFiniteNumber(x) ||
      !isFiniteNumber(y) ||
      !isFiniteNumber(w) ||
      !isFiniteNumber(h) ||
      w < 0 ||
      h < 0
    ) {
      return null;
    }
    bbox = [x, y, w, h];
  }
  if (value.color !== undefined && !isId(value.color)) return null;
  if (
    value.step !== undefined &&
    !isNonNegInt(value.step, WHITEBOARD_BRIDGE_MAX_STEPS * WHITEBOARD_BRIDGE_MAX_EPISODES)
  ) {
    return null;
  }
  // The renderer copies authored text here, so use the same bound as the program.
  if (value.text !== undefined && !isProgramString(value.text)) return null;
  if (value.groupId !== undefined && !isId(value.groupId)) return null;
  return {
    id: value.id,
    type: value.type,
    ...(bbox !== undefined ? { bbox } : {}),
    ...(value.color !== undefined ? { color: value.color } : {}),
    ...(value.step !== undefined ? { step: value.step } : {}),
    ...(value.text !== undefined ? { text: value.text } : {}),
    ...(value.groupId !== undefined ? { groupId: value.groupId } : {}),
  };
}

function parseBoardWidgetState(value: unknown): WhiteboardBoardWidgetState | null {
  if (!isPlainObject(value) || !isId(value.id) || !isId(value.kind)) return null;
  let params: Record<string, WhiteboardJsonValue> | undefined;
  if (value.params !== undefined) {
    const parsed = parseJsonObject(value.params);
    if (!parsed) return null;
    params = parsed;
  }
  let state: WhiteboardJsonValue | undefined;
  if (value.state !== undefined) {
    const parsed = parseJsonValue(value.state);
    if (parsed === INVALID) return null;
    state = parsed;
  }
  return {
    id: value.id,
    kind: value.kind,
    ...(params !== undefined ? { params } : {}),
    ...(state !== undefined ? { state } : {}),
  };
}

function parseBoardStudentEvent(value: unknown): WhiteboardBoardStudentEvent | null {
  if (!isPlainObject(value)) return null;
  const { t, widget, widgetId, kind, event, param, from, to, result, state } = value;
  if (t !== undefined && !isId(t)) return null;
  if (widget !== undefined && !isId(widget)) return null;
  if (widgetId !== undefined && !isId(widgetId)) return null;
  if (widget === undefined && widgetId === undefined) return null;
  if (!isId(kind) || !isId(event) || !isId(param)) return null;
  const parsedFrom = parseJsonValue(from);
  const parsedTo = parseJsonValue(to);
  if (parsedFrom === INVALID || parsedTo === INVALID) return null;
  let parsedResult: WhiteboardJsonValue | undefined;
  if (result !== undefined) {
    const candidate = parseJsonValue(result);
    if (candidate === INVALID) return null;
    parsedResult = candidate;
  }
  let parsedState: WhiteboardJsonValue | undefined;
  if (state !== undefined) {
    const candidate = parseJsonValue(state);
    if (candidate === INVALID) return null;
    parsedState = candidate;
  }
  return {
    ...(t !== undefined ? { t } : {}),
    ...(widget !== undefined ? { widget } : {}),
    ...(widgetId !== undefined ? { widgetId } : {}),
    kind,
    event,
    param,
    from: parsedFrom,
    to: parsedTo,
    ...(parsedResult !== undefined ? { result: parsedResult } : {}),
    ...(parsedState !== undefined ? { state: parsedState } : {}),
  };
}

function parseBoardState(value: unknown): WhiteboardBoardState | null {
  if (!isPlainObject(value)) return null;
  if (value.script !== undefined && value.script !== null && !isId(value.script)) return null;
  if (value.episodeId !== undefined && !isId(value.episodeId)) return null;
  if (value.stepId !== undefined && value.stepId !== null && !isId(value.stepId)) return null;
  if (value.sentenceId !== undefined && value.sentenceId !== null && !isId(value.sentenceId)) {
    return null;
  }
  if (
    value.atStep !== undefined &&
    !isNonNegInt(value.atStep, WHITEBOARD_BRIDGE_MAX_STEPS * WHITEBOARD_BRIDGE_MAX_EPISODES)
  ) {
    return null;
  }
  if (value.midStep !== undefined && typeof value.midStep !== 'boolean') return null;

  if (!Array.isArray(value.objects) || value.objects.length > WHITEBOARD_BRIDGE_MAX_BOXES) {
    return null;
  }
  const objects: WhiteboardBoardStateObject[] = [];
  for (let index = 0; index < value.objects.length; index += 1) {
    const obj = parseBoardStateObject(value.objects[index]);
    if (!obj) return null;
    objects.push(obj);
  }

  let widgets: WhiteboardBoardWidgetState[] | undefined;
  if (value.widgets !== undefined) {
    if (!Array.isArray(value.widgets) || value.widgets.length > WHITEBOARD_BRIDGE_MAX_WIDGETS) {
      return null;
    }
    widgets = [];
    for (let index = 0; index < value.widgets.length; index += 1) {
      const w = parseBoardWidgetState(value.widgets[index]);
      if (!w) return null;
      widgets.push(w);
    }
  }

  let studentEvents: WhiteboardBoardStudentEvent[] | undefined;
  if (value.student_events !== undefined) {
    if (
      !Array.isArray(value.student_events) ||
      value.student_events.length > WHITEBOARD_BRIDGE_MAX_STUDENT_EVENTS
    ) {
      return null;
    }
    studentEvents = [];
    for (let index = 0; index < value.student_events.length; index += 1) {
      const ev = parseBoardStudentEvent(value.student_events[index]);
      if (!ev) return null;
      studentEvents.push(ev);
    }
  }

  return {
    ...(value.script !== undefined ? { script: value.script } : {}),
    ...(value.episodeId !== undefined ? { episodeId: value.episodeId } : {}),
    ...(value.stepId !== undefined ? { stepId: value.stepId } : {}),
    ...(value.sentenceId !== undefined ? { sentenceId: value.sentenceId } : {}),
    ...(value.atStep !== undefined ? { atStep: value.atStep } : {}),
    ...(value.midStep !== undefined ? { midStep: value.midStep } : {}),
    objects,
    ...(widgets !== undefined ? { widgets } : {}),
    ...(studentEvents !== undefined ? { student_events: studentEvents } : {}),
  };
}

function snapshot(value: unknown): WhiteboardStepSnapshot | null {
  if (!isPlainObject(value) || !isId(value.stepId)) return null;
  const state = parseBoardState(value.state);
  if (!state) return null;
  return { stepId: value.stepId, state };
}

function widgetEvent(value: unknown): WhiteboardWidgetEvent | null {
  if (!isPlainObject(value)) return null;
  const { widgetId, kind, event, param, from, to, result, state } = value;
  if (!isId(widgetId) || !isId(kind) || !isId(event) || !isId(param)) return null;
  const parsedFrom = parseJsonValue(from);
  const parsedTo = parseJsonValue(to);
  if (parsedFrom === INVALID || parsedTo === INVALID) return null;
  let parsedResult: WhiteboardJsonValue | undefined;
  if (result !== undefined) {
    const candidate = parseJsonValue(result);
    if (candidate === INVALID) return null;
    parsedResult = candidate;
  }
  let parsedState: WhiteboardJsonValue | undefined;
  if (state !== undefined) {
    const candidate = parseJsonValue(state);
    if (candidate === INVALID) return null;
    parsedState = candidate;
  }
  return {
    widgetId,
    kind,
    event,
    param,
    from: parsedFrom,
    to: parsedTo,
    ...(parsedResult !== undefined ? { result: parsedResult } : {}),
    ...(parsedState !== undefined ? { state: parsedState } : {}),
  };
}

// linked-board:begin
function traceItem(value: unknown): WhiteboardTraceItem | null {
  if (!isPlainObject(value) || !isId(value.episodeId)) return null;
  const measured = box(value);
  const label = text(value.label);
  if (!measured || label === null) return null;
  if (!isPosInt(value.version, WHITEBOARD_BRIDGE_MAX_TIMELINE_ENTRIES)) return null;
  return { episodeId: value.episodeId, version: value.version, label, ...measured };
}
function traceSelection(value: unknown): WhiteboardTraceSelection | null {
  const item = traceItem(value);
  const raw = isPlainObject(value) ? value.sources : null;
  if (!item || !Array.isArray(raw) || !raw.length || raw.length > WHITEBOARD_BRIDGE_MAX_IDS) return null;
  const sources: WhiteboardTraceSource[] = [];
  for (const source of raw) {
    if (!isPlainObject(source) || !isId(source.id) || typeof source.live !== 'boolean') return null;
    const label = text(source.label);
    if (label === null || !isNonNegInt(source.version, WHITEBOARD_BRIDGE_MAX_TIMELINE_ENTRIES)) return null;
    const at = source.x === undefined ? {} : box(source);
    if (!at) return null;
    sources.push({ ...at, id: source.id, version: source.version, label, live: source.live });
  }
  return { ...item, sources };
}
// linked-board:end
/** The checked fields of one kind, or `null`. */
type FieldReader = (message: Fields) => Fields | null;

function viewport(m: Fields): Fields | null {
  const { top, height, requestId } = m;
  if (
    !isTime(top) ||
    !isFiniteNumber(height) ||
    height <= 0 ||
    (requestId !== undefined && !isId(requestId))
  ) {
    return null;
  }
  return { top, height, ...(requestId !== undefined ? { requestId } : {}) };
}

const HOST_FIELDS: Record<WhiteboardHostMessageKind, FieldReader> = {
  load: (m) => {
    if (
      !Array.isArray(m.episodes) ||
      m.episodes.length === 0 ||
      m.episodes.length > WHITEBOARD_BRIDGE_MAX_EPISODES
    ) {
      return null;
    }
    const episodes: WhiteboardBridgeEpisode[] = [];
    const seen = new Set<string>();
    for (let index = 0; index < m.episodes.length; index += 1) {
      const checked = episode(m.episodes[index]);
      if (!checked || seen.has(checked.episodeId)) return null;
      seen.add(checked.episodeId);
      episodes.push(checked);
    }
    // semantic-marks:begin
    if(episodes.some((episode,ei)=>episode.program.steps.some((step,si)=>step.ops.some(op=>op.op==='mark'&&!op.cue&&(op.persistence!=='persistent'||(ei===episodes.length-1&&si===episode.program.steps.length-1)))))) return null;
    // semantic-marks:end
    // native-rasters:begin
    if (!validRasterLoad(episodes)) return null;
    // native-rasters:end
    return { episodes };
  },
  seek: (m) =>
    // semantic-marks:begin
    m.episodeTimeMs !== undefined ? (isId(m.episodeId) && (m.sentenceId===null||isId(m.sentenceId)) && isTime(m.episodeTimeMs) ? {episodeId:m.episodeId,sentenceId:m.sentenceId,episodeTimeMs:m.episodeTimeMs} : null) :
    // semantic-marks:end
    isId(m.episodeId) && (m.sentenceId === null || isId(m.sentenceId))
      ? { episodeId: m.episodeId, sentenceId: m.sentenceId }
      : null,
  sentence: (m) =>
    isId(m.episodeId) && isId(m.sentenceId) && isTime(m.episodeTimeMs)
      ? { episodeId: m.episodeId, sentenceId: m.sentenceId, episodeTimeMs: m.episodeTimeMs }
      : null,
  clock: (m) =>
    isId(m.episodeId) && isTime(m.episodeTimeMs)
      ? { episodeId: m.episodeId, episodeTimeMs: m.episodeTimeMs }
      : null,
  pause: () => ({}),
  resume: () => ({}),
  rate: (m) => (isFiniteNumber(m.rate) && m.rate > 0 ? { rate: m.rate } : null),
  view: viewport,
  'camera-follow': (m) =>
    isId(m.episodeId) && isId(m.requestId)
      ? { episodeId: m.episodeId, requestId: m.requestId }
      : null,
  // widget-input:begin
  'restore-widget-input': (m) => {
    const { episodeId, stepId, opIndex, widgetId, value } = m;
    if (
      !isId(episodeId) ||
      !isId(stepId) ||
      !isNonNegInt(opIndex, WHITEBOARD_BRIDGE_MAX_OPS - 1) ||
      !isId(widgetId) ||
      !isFiniteNumber(value) ||
      value < -3 ||
      value > 3
    ) {
      return null;
    }
    return { episodeId, stepId, opIndex, widgetId, value };
  },
  // widget-input:end
  // linked-board:begin
  trace: (m) => {
    const { requestId, episodeId, action, x, y, reach, id, version } = m;
    if (!isId(requestId) || !isId(episodeId)) return null;
    if (action === 'list' || action === 'clear') return { requestId, episodeId, action };
    if (action === 'at')
      return isFiniteNumber(x) && isFiniteNumber(y) && isFiniteNumber(reach) && reach >= 0 && reach <= 200
        ? { requestId, episodeId, action, x, y, reach }
        : null;
    if (action === 'pan')
      return isFiniteNumber(x) && isFiniteNumber(y) && isFiniteNumber(m.dx) && Math.abs(m.dx) <= 4096
        ? { requestId, episodeId, action, x, y, dx: m.dx }
        : null;
    if (action === 'show') {
      const source = parseBoardSource(m.source);
      return source ? { requestId, episodeId, action, source } : null;
    }
    if (!isId(id) || !isPosInt(version, WHITEBOARD_BRIDGE_MAX_TIMELINE_ENTRIES)) return null;
    if (action === 'look')
      return isNonNegInt(m.index, WHITEBOARD_BRIDGE_MAX_OPS - 1)
        ? { requestId, episodeId, action, id, version, index: m.index }
        : null;
    return action === 'select' ? { requestId, episodeId, action, id, version } : null;
  },
  // linked-board:end
  motion: (m) => (typeof m.reduced === 'boolean' ? { reduced: m.reduced } : null),
  'request-state': (m) => (isId(m.requestId) ? { requestId: m.requestId } : null),
  'request-evidence': (m) =>
    isId(m.requestId) && isId(m.episodeId)
      ? { requestId: m.requestId, episodeId: m.episodeId }
      : null,
};

const RUNTIME_FIELDS: Record<WhiteboardRuntimeMessageKind, FieldReader> = {
  ready: () => ({}),
  loaded: (m) => {
    const episodeIds = ids(m.episodeIds, WHITEBOARD_BRIDGE_MAX_EPISODES);
    if (!episodeIds || episodeIds.length === 0) return null;
    if (new Set(episodeIds).size !== episodeIds.length) return null;
    return { episodeIds };
  },
  painted: (m) =>
    isId(m.episodeId) && (m.sentenceId === null || isId(m.sentenceId))
      ? { episodeId: m.episodeId, sentenceId: m.sentenceId }
      : null,
  'view-painted': viewport,
  'camera-cue': (m) => {
    const { requestId, episodeId, stepId, opIndex, height } = m;
    if (
      !isId(requestId) ||
      !isId(episodeId) ||
      !isId(stepId) ||
      !isNonNegInt(opIndex, WHITEBOARD_BRIDGE_MAX_OPS - 1) ||
      !isFiniteNumber(height) ||
      height <= 0 ||
      !Array.isArray(m.boxes) ||
      !m.boxes.length ||
      m.boxes.length > WHITEBOARD_BRIDGE_MAX_BOXES
    ) {
      return null;
    }
    const boxes: WhiteboardMeasuredBox[] = [];
    const seen = new Set<string>();
    for (const raw of m.boxes) {
      const measured = box(raw);
      if (
        !measured ||
        seen.has(measured.id) ||
        !Number.isFinite(measured.x + measured.w) ||
        !Number.isFinite(measured.y + measured.h)
      )
        return null;
      seen.add(measured.id);
      boxes.push(measured);
    }
    // semantic-marks:begin
    if(m.phase!==undefined||m.targetBoxes!==undefined){
      if(m.phase==='after'&&m.targetBoxes===undefined) return {requestId,episodeId,stepId,opIndex,height,boxes,phase:'after'};
      if(m.phase!=='before'||!Array.isArray(m.targetBoxes)||!m.targetBoxes.length||m.targetBoxes.length>WHITEBOARD_BRIDGE_MAX_BOXES) return null;
      const targetBoxes: WhiteboardMeasuredBox[]=[];
      for(const raw of m.targetBoxes){const measured=box(raw);if(!measured||!Number.isFinite(measured.x+measured.w)||!Number.isFinite(measured.y+measured.h)) return null;targetBoxes.push(measured);}
      return {requestId,episodeId,stepId,opIndex,height,boxes,phase:'before',targetBoxes};
    }
    // semantic-marks:end
    return { requestId, episodeId, stepId, opIndex, height, boxes };
  },
  size: (m) => (isFiniteNumber(m.height) && m.height > 0 ? { height: m.height } : null),
  state: (m) => {
    if (!isId(m.requestId)) return null;
    const state = parseBoardState(m.state);
    return state ? { requestId: m.requestId, state } : null;
  },
  evidence: (m) => {
    if (!isId(m.requestId) || !isId(m.episodeId)) return null;
    if (
      !Array.isArray(m.boxes) ||
      m.boxes.length > WHITEBOARD_BRIDGE_MAX_BOXES ||
      !Array.isArray(m.snapshots) ||
      m.snapshots.length > WHITEBOARD_BRIDGE_MAX_SNAPSHOTS
    ) {
      return null;
    }
    const boxes: WhiteboardMeasuredBox[] = [];
    for (let index = 0; index < m.boxes.length; index += 1) {
      const checked = box(m.boxes[index]);
      if (!checked) return null;
      boxes.push(checked);
    }
    const checkedLint = lint(m.lint);
    if (!checkedLint) return null;
    const snapshots: WhiteboardStepSnapshot[] = [];
    const seenSteps = new Set<string>();
    for (let index = 0; index < m.snapshots.length; index += 1) {
      const checked = snapshot(m.snapshots[index]);
      if (!checked || seenSteps.has(checked.stepId)) return null;
      seenSteps.add(checked.stepId);
      snapshots.push(checked);
    }
    return {
      requestId: m.requestId,
      episodeId: m.episodeId,
      boxes,
      lint: checkedLint,
      snapshots,
    };
  },
  // linked-board:begin
  traced: (m) => {
    if (!isId(m.requestId) || !isId(m.episodeId)) return null;
    if (!Array.isArray(m.items) || m.items.length > WHITEBOARD_BRIDGE_MAX_BOXES) return null;
    const items: WhiteboardTraceItem[] = [];
    for (const raw of m.items) {
      const item = traceItem(raw);
      if (!item) return null;
      items.push(item);
    }
    const selection = m.selection === undefined ? undefined : traceSelection(m.selection);
    if (selection === null) return null;
    return { requestId: m.requestId, episodeId: m.episodeId, items, ...(selection ? { selection } : {}) };
  },
  // linked-board:end
  'widget-event': (m) => {
    const event = widgetEvent(m.event);
    return isId(m.episodeId) && event ? { episodeId: m.episodeId, event } : null;
  },
  error: (m) => {
    const message = text(m.message);
    return isId(m.code) && message !== null ? { code: m.code, message } : null;
  },
};

function parse<M>(data: unknown, readers: Record<string, FieldReader>): M | null {
  if (!isPlainObject(data)) return null;
  if (data.channel !== WHITEBOARD_BRIDGE_CHANNEL || data.v !== WHITEBOARD_BRIDGE_VERSION) {
    return null;
  }
  const kind = data.kind;
  if (typeof kind !== 'string' || !Object.prototype.hasOwnProperty.call(readers, kind)) {
    return null;
  }
  const fields = readers[kind]!(data);
  if (!fields) return null;
  return {
    channel: WHITEBOARD_BRIDGE_CHANNEL,
    v: WHITEBOARD_BRIDGE_VERSION,
    kind,
    ...fields,
  } as M;
}

/** A host → runtime message, checked field by field; anything else is dropped (`null`). */
export function parseWhiteboardHostMessage(data: unknown): WhiteboardHostMessage | null {
  return parse<WhiteboardHostMessage>(data, HOST_FIELDS);
}

/** A runtime → host message, checked field by field; anything else is dropped (`null`). */
export function parseWhiteboardRuntimeMessage(data: unknown): WhiteboardRuntimeMessage | null {
  return parse<WhiteboardRuntimeMessage>(data, RUNTIME_FIELDS);
}

// Distribute over each variant so a precise seek retains its media time.
type FieldsOf<M, K> = M extends { kind: K } ? Omit<M, 'channel' | 'v' | 'kind'> : never;

/** Build a host → runtime message with its envelope. */
export function whiteboardHostMessage<K extends WhiteboardHostMessageKind>(
  kind: K,
  fields: FieldsOf<WhiteboardHostMessage, K>,
): Extract<WhiteboardHostMessage, { kind: K }> {
  return {
    channel: WHITEBOARD_BRIDGE_CHANNEL,
    v: WHITEBOARD_BRIDGE_VERSION,
    kind,
    ...fields,
  } as unknown as Extract<WhiteboardHostMessage, { kind: K }>;
}

/** Build a runtime → host message with its envelope. */
export function whiteboardRuntimeMessage<K extends WhiteboardRuntimeMessageKind>(
  kind: K,
  fields: FieldsOf<WhiteboardRuntimeMessage, K>,
): Extract<WhiteboardRuntimeMessage, { kind: K }> {
  return {
    channel: WHITEBOARD_BRIDGE_CHANNEL,
    v: WHITEBOARD_BRIDGE_VERSION,
    kind,
    ...fields,
  } as unknown as Extract<WhiteboardRuntimeMessage, { kind: K }>;
}
