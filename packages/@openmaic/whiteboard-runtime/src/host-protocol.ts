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
 * The board program inside `load` is the C1 contract (`@openmaic/dsl` `WhiteboardProgram`),
 * already checked by that contract where it is written. The bridge checks its identity and
 * shape only, so this package keeps no dependency on the DSL.
 *
 * Pure and dependency-free. The Flutter bridge (WB-FL02) applies the same rules.
 */

export const WHITEBOARD_BRIDGE_CHANNEL = 'kafuo-whiteboard';
export const WHITEBOARD_BRIDGE_VERSION = 1;

/** The longest id the bridge accepts. A longer id is refused, never cut. */
export const WHITEBOARD_BRIDGE_ID_MAX = 256;
/** Free text (an error message, a lint message) is cut to this many characters. */
export const WHITEBOARD_BRIDGE_TEXT_MAX = 1000;

interface Envelope<K extends string> {
  channel: typeof WHITEBOARD_BRIDGE_CHANNEL;
  v: typeof WHITEBOARD_BRIDGE_VERSION;
  kind: K;
}

/** The board program as the bridge sees it: the C1 `WhiteboardProgram`, by shape. */
export interface WhiteboardBridgeProgram {
  episodeId: string;
  title: string;
  lang: string;
  steps: unknown[];
  [field: string]: unknown;
}

/** One delivered episode: its program (only the steps this reader may see) and timeline. */
export interface WhiteboardBridgeEpisode {
  episodeId: string;
  program: WhiteboardBridgeProgram;
  /** The episode's timeline (the C2 contract), when the host has one. */
  timeline?: Record<string, unknown>;
}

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

/** The board state at the end of one step (the upstream `getState()` there). */
export interface WhiteboardStepSnapshot {
  stepId: string;
  state: Record<string, unknown>;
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
  from: unknown;
  to: unknown;
  result?: unknown;
  state?: unknown;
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
  /** A sentence starts at this episode time. */
  | (Envelope<'sentence'> & { episodeId: string; sentenceId: string; episodeTimeMs: number })
  /** A periodic clock reading. */
  | (Envelope<'clock'> & { episodeId: string; episodeTimeMs: number })
  | Envelope<'pause'>
  | Envelope<'resume'>
  /** The playback rate: any finite positive number (the approved set is the host's). */
  | (Envelope<'rate'> & { rate: number })
  /** The visible band of the board, in board units, driven by the host (the Camera). */
  | (Envelope<'view'> & { top: number; height: number })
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
  | (Envelope<'view-painted'> & { top: number; height: number })
  /** The height of the board's content, in board units (vertical growth). */
  | (Envelope<'size'> & { height: number })
  /** The answer to `request-state`. */
  | (Envelope<'state'> & { requestId: string; state: Record<string, unknown> })
  /** The answer to `request-evidence`: measured boxes, the runtime's lint, step-end states. */
  | (Envelope<'evidence'> & {
      requestId: string;
      episodeId: string;
      boxes: WhiteboardMeasuredBox[];
      lint: WhiteboardLintResult;
      snapshots: WhiteboardStepSnapshot[];
    })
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
  'size',
  'state',
  'evidence',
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

function isPlainObject(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isId(value: unknown): value is string {
  return (
    typeof value === 'string' && value.trim() !== '' && value.length <= WHITEBOARD_BRIDGE_ID_MAX
  );
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isTime(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0;
}

/** A value a structured clone carries as data: no function, symbol, bigint or non-finite number. */
function isData(value: unknown): boolean {
  if (value === undefined) return false;
  if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {
    return false;
  }
  return typeof value !== 'number' || Number.isFinite(value);
}

function text(value: unknown): string | null {
  return typeof value === 'string' ? value.slice(0, WHITEBOARD_BRIDGE_TEXT_MAX) : null;
}

function ids(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  // By index, so that a hole of a sparse list is read (as `undefined`) and refused.
  for (let index = 0; index < value.length; index += 1) {
    const id: unknown = value[index];
    if (!isId(id)) return null;
    out.push(id);
  }
  return out;
}

function episode(value: unknown): WhiteboardBridgeEpisode | null {
  if (!isPlainObject(value) || !isId(value.episodeId)) return null;
  const program = value.program;
  if (
    !isPlainObject(program) ||
    program.episodeId !== value.episodeId ||
    typeof program.title !== 'string' ||
    !isId(program.lang) ||
    !Array.isArray(program.steps)
  ) {
    return null;
  }
  if (value.timeline !== undefined && !isPlainObject(value.timeline)) return null;
  return {
    episodeId: value.episodeId,
    program: program as WhiteboardBridgeProgram,
    ...(value.timeline !== undefined ? { timeline: value.timeline as Fields } : {}),
  };
}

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
  if (!Number.isInteger(value.step) || (value.step as number) < 1) return null;
  const msg = text(value.msg);
  const entryIds = ids(value.ids);
  if (msg === null || entryIds === null) return null;
  return { code: value.code, step: value.step as number, msg, ids: entryIds };
}

function lint(value: unknown): WhiteboardLintResult | null {
  if (!isPlainObject(value) || !Array.isArray(value.hard) || !Array.isArray(value.soft)) {
    return null;
  }
  const hard = value.hard.map(lintEntry);
  const soft = value.soft.map(lintEntry);
  if (hard.some((entry) => entry === null) || soft.some((entry) => entry === null)) return null;
  return { hard: hard as WhiteboardLintEntry[], soft: soft as WhiteboardLintEntry[] };
}

function snapshot(value: unknown): WhiteboardStepSnapshot | null {
  if (!isPlainObject(value) || !isId(value.stepId) || !isPlainObject(value.state)) return null;
  return { stepId: value.stepId, state: value.state };
}

function widgetEvent(value: unknown): WhiteboardWidgetEvent | null {
  if (!isPlainObject(value)) return null;
  const { widgetId, kind, event, param, from, to, result, state } = value;
  if (!isId(widgetId) || !isId(kind) || !isId(event) || !isId(param)) return null;
  if (!isData(from) || !isData(to)) return null;
  if (result !== undefined && !isData(result)) return null;
  if (state !== undefined && !isData(state)) return null;
  return {
    widgetId,
    kind,
    event,
    param,
    from,
    to,
    ...(result !== undefined ? { result } : {}),
    ...(state !== undefined ? { state } : {}),
  };
}

/** The checked fields of one kind, or `null`. */
type FieldReader = (message: Fields) => Fields | null;

const HOST_FIELDS: Record<WhiteboardHostMessageKind, FieldReader> = {
  load: (m) => {
    if (!Array.isArray(m.episodes) || m.episodes.length === 0) return null;
    const episodes: WhiteboardBridgeEpisode[] = [];
    for (const raw of m.episodes) {
      const checked = episode(raw);
      if (!checked || episodes.some((e) => e.episodeId === checked.episodeId)) return null;
      episodes.push(checked);
    }
    return { episodes };
  },
  seek: (m) =>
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
  view: (m) =>
    isTime(m.top) && isFiniteNumber(m.height) && m.height > 0
      ? { top: m.top, height: m.height }
      : null,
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
    const episodeIds = ids(m.episodeIds);
    return episodeIds && episodeIds.length > 0 ? { episodeIds } : null;
  },
  painted: (m) =>
    isId(m.episodeId) && (m.sentenceId === null || isId(m.sentenceId))
      ? { episodeId: m.episodeId, sentenceId: m.sentenceId }
      : null,
  'view-painted': (m) =>
    isTime(m.top) && isFiniteNumber(m.height) && m.height > 0
      ? { top: m.top, height: m.height }
      : null,
  size: (m) => (isFiniteNumber(m.height) && m.height > 0 ? { height: m.height } : null),
  state: (m) =>
    isId(m.requestId) && isPlainObject(m.state) ? { requestId: m.requestId, state: m.state } : null,
  evidence: (m) => {
    if (!isId(m.requestId) || !isId(m.episodeId)) return null;
    if (!Array.isArray(m.boxes) || !Array.isArray(m.snapshots)) return null;
    const boxes = m.boxes.map(box);
    const snapshots = m.snapshots.map(snapshot);
    const checkedLint = lint(m.lint);
    if (boxes.some((entry) => entry === null) || checkedLint === null) return null;
    if (snapshots.some((entry) => entry === null)) return null;
    return {
      requestId: m.requestId,
      episodeId: m.episodeId,
      boxes,
      lint: checkedLint,
      snapshots,
    };
  },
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

type FieldsOf<M, K> = Omit<Extract<M, { kind: K }>, 'channel' | 'v' | 'kind'>;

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
