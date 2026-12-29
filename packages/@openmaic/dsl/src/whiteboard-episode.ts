/**
 * The board program contract (C1): the native content of a `whiteboard-episode`
 * scene, the Whiteboard-Only teaching format (FRD D05, FR04; carrier TC-01 route A,
 * a scene type of its own).
 *
 * One episode is one entry of the package's scene list. Its content carries one board
 * program in the upstream Whiteboard AI Tutor protocol (frozen v1 and the v1.1 widget
 * draft, pinned at `cfc65a86`): a title, a language and ordered steps, each with its
 * narration (`say`) and its operations (`ops`): `write`, `line`, `rect`, `ellipse`,
 * `path`, `erase` and `widget`. Kafuo adds, as compatible extensions:
 *
 * - the ops `equation`, `table`, `connector`, `transform`, `image` (a protected source
 *   image) and `refer` (a camera target reference);
 * - on every op, a word-anchored {@link WhiteboardCue}; on an op that draws an object, a
 *   `groupId`;
 * - stable ids: the program's `episodeId`, each step's `id`, and the `sentences` of a
 *   step, each with an `id` and an optional voice-delivery field.
 *
 * Compatibility rules:
 *
 * - An op of the upstream protocol, without Kafuo fields, gets exactly the verdict and
 *   the message the pinned player's `validateOp` gives it (player/index.html:180–204,
 *   with `widgetCheck` of player/widgets/runtime.js:20–25): {@link whiteboardOpError}.
 *   The Kafuo fields are optional and upstream ignores keys it does not know, so such
 *   an op reads the same in both. One deliberate difference: a colour or a widget kind
 *   is looked up among its own names only, so an inherited name (`constructor`,
 *   `toString` …), which upstream finds on the object prototype, is refused.
 * - The upstream benchmark limits (5–8 steps, 12 ops a step, `lang` `en` or `zh`, the
 *   1600 × 900 board) are not Kafuo limits (FRD U01, plan U-F15). None is encoded here.
 * - Object references (erase ids, connector ends, transform targets, camera targets)
 *   may name objects of an earlier episode of the continuous board, and upstream
 *   re-uses object ids on purpose (a widget op updates its widget by id; an erased id
 *   may be drawn again). Resolving references and object-id uniqueness therefore needs
 *   the lesson's board timeline, and belongs to the Technical Checker (WB-CK01), not to
 *   this contract. Episode, step and sentence ids are never erased: they are unique
 *   within the program, and checked here.
 *
 * Pure, dependency-free.
 *
 * ---
 * Upstream attribution: the upstream op rules and diagnostic messages in this module
 * reproduce `molly554/whiteboard-ai-tutor@cfc65a86cce9add1a16d58d0a1a6a5e3ff0f190e`
 * (`player/index.html` and `player/widgets/runtime.js`).
 *
 * Whiteboard AI Tutor — MIT License
 *
 * Copyright (c) 2026 Whiteboard AI Tutor contributors
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import type { BoardConnectorRelation, BoardGroupId, WbTransformAction } from './action.js';
import { BOARD_CONNECTOR_RELATIONS } from './board-connector.js';
import { BOARD_GROUP_ID } from './board-geometry.js';
import { resolveTextDirection } from './language.js';
import type { AssetRef } from './storage.js';
import { whiteboardBoardLinksError, type WhiteboardBoardLinks } from './whiteboard-board-links.js';
import {
  whiteboardBoardViewError,
  type WhiteboardBoardLayout,
  type WhiteboardBoardView,
} from './whiteboard-board-view.js';

/**
 * The version of the board program format inside {@link WhiteboardEpisodeContent}.
 * Any other value is refused: a newer format is never read by older code.
 */
export const WHITEBOARD_EPISODE_FORMAT_VERSION = 1;

// ---------------------------------------------------------------------------
// Vocabularies
// ---------------------------------------------------------------------------

/**
 * The colour names. The protocol offers `ink` (the default), `blue`, `red`, `green` and
 * `gray`; the pinned player adds `sun` for its widgets (player/index.html:114) and its
 * `validateOp` accepts it like the other five.
 */
export type WhiteboardColor = 'ink' | 'blue' | 'red' | 'green' | 'gray' | 'sun';

/** Every {@link WhiteboardColor}. */
export const WHITEBOARD_COLORS = [
  'ink',
  'blue',
  'red',
  'green',
  'gray',
  'sun',
] as const satisfies readonly WhiteboardColor[];

type _ColorsExhaustive = [WhiteboardColor] extends [(typeof WHITEBOARD_COLORS)[number]]
  ? true
  : never;
const _colorsExhaustive: _ColorsExhaustive = true;
void _colorsExhaustive;

/** Where the `x` of a text sits: its start (the default), middle or end. */
export type WhiteboardTextAnchor = 'start' | 'middle' | 'end';

/** Every {@link WhiteboardTextAnchor}. */
export const WHITEBOARD_TEXT_ANCHORS = [
  'start',
  'middle',
  'end',
] as const satisfies readonly WhiteboardTextAnchor[];

type _AnchorsExhaustive = [WhiteboardTextAnchor] extends [(typeof WHITEBOARD_TEXT_ANCHORS)[number]]
  ? true
  : never;
const _anchorsExhaustive: _AnchorsExhaustive = true;
void _anchorsExhaustive;

/** Arrow heads of a stroke: none (`false`, the default), at its end (`true`), or both ends. */
export type WhiteboardArrow = boolean | 'both';

/** The ops of the upstream protocol (v1, and `widget` of the v1.1 draft). */
export type WhiteboardUpstreamOpKind =
  | 'write'
  | 'line'
  | 'rect'
  | 'ellipse'
  | 'path'
  | 'erase'
  | 'widget';

/** Every {@link WhiteboardUpstreamOpKind}. */
export const WHITEBOARD_UPSTREAM_OP_KINDS = [
  'write',
  'line',
  'rect',
  'ellipse',
  'path',
  'erase',
  'widget',
] as const satisfies readonly WhiteboardUpstreamOpKind[];

type _UpstreamOpKindsExhaustive = [WhiteboardUpstreamOpKind] extends [
  (typeof WHITEBOARD_UPSTREAM_OP_KINDS)[number],
]
  ? true
  : never;
const _upstreamOpKindsExhaustive: _UpstreamOpKindsExhaustive = true;
void _upstreamOpKindsExhaustive;

/** The ops Kafuo adds to the protocol. */
export type WhiteboardExtensionOpKind =
  | 'equation'
  | 'table'
  | 'connector'
  | 'transform'
  | 'image'
  | 'refer'
  | 'spotlight'
  | 'laser'
  | 'mark';

/** Every {@link WhiteboardExtensionOpKind}. */
export const WHITEBOARD_EXTENSION_OP_KINDS = [
  'equation',
  'table',
  'connector',
  'transform',
  'image',
  'refer',
  'spotlight',
  'laser',
  'mark',
] as const satisfies readonly WhiteboardExtensionOpKind[];

type _ExtensionOpKindsExhaustive = [WhiteboardExtensionOpKind] extends [
  (typeof WHITEBOARD_EXTENSION_OP_KINDS)[number],
]
  ? true
  : never;
const _extensionOpKindsExhaustive: _ExtensionOpKindsExhaustive = true;
void _extensionOpKindsExhaustive;

/** Every op a board program may carry. */
export type WhiteboardOpKind = WhiteboardUpstreamOpKind | WhiteboardExtensionOpKind;

/**
 * The widget kinds the runtime registers. Upstream registers two
 * (player/widgets/supply-demand.js:60, seasons.js:50); a kind is added here when its
 * widget is added to the runtime.
 */
export type WhiteboardWidgetKind = 'supply-demand' | 'seasons';

/** Every {@link WhiteboardWidgetKind}. */
export const WHITEBOARD_WIDGET_KINDS = [
  'supply-demand',
  'seasons',
] as const satisfies readonly WhiteboardWidgetKind[];

type _WidgetKindsExhaustive = [WhiteboardWidgetKind] extends [
  (typeof WHITEBOARD_WIDGET_KINDS)[number],
]
  ? true
  : never;
const _widgetKindsExhaustive: _WidgetKindsExhaustive = true;
void _widgetKindsExhaustive;

/** What a `transform` turns its target into: the lecture board's four kinds (`wb_transform`). */
export type WhiteboardTransformKind = WbTransformAction['kind'];

/** Every {@link WhiteboardTransformKind}. */
export const WHITEBOARD_TRANSFORM_KINDS = [
  'equivalence',
  'approximation',
  'representation',
  'geometric',
] as const satisfies readonly WhiteboardTransformKind[];

type _TransformKindsExhaustive = [WhiteboardTransformKind] extends [
  (typeof WHITEBOARD_TRANSFORM_KINDS)[number],
]
  ? true
  : never;
const _transformKindsExhaustive: _TransformKindsExhaustive = true;
void _transformKindsExhaustive;

// ---------------------------------------------------------------------------
// The content format
// ---------------------------------------------------------------------------

/**
 * The content of a `whiteboard-episode` scene. The scene `type` and this `type` are bound
 * as for every content kind (`Scene`).
 */
export interface WhiteboardEpisodeContent {
  type: 'whiteboard-episode';
  /** The board program format, {@link WHITEBOARD_EPISODE_FORMAT_VERSION}. */
  formatVersion: typeof WHITEBOARD_EPISODE_FORMAT_VERSION;
  program: WhiteboardProgram;
}

/**
 * One episode's board program: the upstream lesson object (`title`, `lang`, `steps`) with
 * the Kafuo ids. It is the object the runtime plays, byte for byte.
 */
export interface WhiteboardProgram {
  /** The episode's stable id. */
  episodeId: string;
  title: string;
  /**
   * The language of the narration and the board text, as a BCP-47 tag (`ar`, `en` …).
   * Upstream lists `en` and `zh` only; that list is not a Kafuo limit.
   */
  lang: string;
  /** The saved program supports semantic teacher-pen gestures. */
  penGestures?: true;
  /** The saved program supports progressive equations and explicit inline math. */
  guidedBoard?: true;
  /** Trusted page origins for a measured, fixed-scale guided layout. */
  guidedViewTops?: number[];
  /**
   * The saved program names the exact sources of its new content. Present, even with no
   * link, it is the linked board capability: group marks need it too.
   */
  boardLinks?: WhiteboardBoardLinks;
  /** How the trusted placement presents this board. See {@link WhiteboardBoardView}. */
  boardView?: WhiteboardBoardView;
  /** The same operations placed for other board widths. */
  boardLayouts?: WhiteboardBoardLayout[];
  /**
   * The revision of the linked board this program was measured on. Absent is the first one:
   * its document never changes, so a saved lesson keeps looking the way it was approved.
   */
  boardRevision?: 2;
  /** The ordered steps. At least one; no upper limit. */
  steps: WhiteboardProgramStep[];
}

/** Split explicit inline math without changing the authored Arabic or LaTeX. */
export function whiteboardInlineMathRuns(
  text: string,
): { kind: 'text' | 'math'; value: string }[] | null {
  const runs: { kind: 'text' | 'math'; value: string }[] = [];
  let start = 0;
  let inMath = false;
  for (const match of text.matchAll(/\\[()]/g)) {
    const at = match.index!;
    if (at > 0 && text[at - 1] === '\\') return null;
    const opening = match[0] === '\\(';
    if (opening === inMath) return null;
    const value = text.slice(start, at);
    if (inMath && !value.trim()) return null;
    if (value) runs.push({ kind: inMath ? 'math' : 'text', value });
    inMath = opening;
    start = at + 2;
  }
  if (inMath) return null;
  if (start < text.length) runs.push({ kind: 'text', value: text.slice(start) });
  return runs;
}

/** One step: one idea, its narration and its ops, in order. */
export interface WhiteboardProgramStep {
  /** The step's stable id, unique within the program. */
  id: string;
  title: string;
  /**
   * The step's narration, as upstream shows it: exactly the texts of {@link sentences}
   * joined by single spaces.
   */
  say: string;
  /** The narration as sentences with stable ids, in spoken order. May be empty (a silent step). */
  sentences: WhiteboardProgramSentence[];
  /** The ops, in authored order. May be empty; no upper limit. */
  ops: WhiteboardOp[];
}

/** One sentence of a step's narration. */
export interface WhiteboardProgramSentence {
  /** The sentence's stable id, unique within the program. The time map is keyed by it. */
  id: string;
  /** The spoken text. A delivery direction never changes it. */
  text: string;
  /** How the sentence is voiced. */
  delivery?: WhiteboardVoiceDelivery;
}

/**
 * Voice-delivery directions for one sentence. Which directions exist is Product decision
 * PPD-03, so the contract carries them as named values (a string, a finite number or a
 * boolean) without closing their vocabulary. They never change the sentence text.
 */
export type WhiteboardVoiceDelivery = Record<string, string | number | boolean>;

/**
 * A word-anchored cue (any op): the op starts when the narration reaches the
 * `occurrence`-th appearance (1-based, default 1) of `text` in the sentence `sentenceId`
 * of the same step. Match whole words, including Arabic words with an attached
 * proclitic. An op with no cue is placed by the timeline within its step.
 */
export interface WhiteboardCue {
  sentenceId: string;
  /** The anchor words, as written in the sentence. */
  text: string;
  occurrence?: number;
}

/** An erase region: objects whose centre lies inside it are erased. */
export interface WhiteboardRegion {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface WhiteboardOpBase {
  /** Kafuo extension: the word the op starts at. */
  cue?: WhiteboardCue;
}

interface WhiteboardObjectOpBase extends WhiteboardOpBase {
  /**
   * The object's id: erasing, referring and editing name it. Any non-empty string, as
   * upstream. Its uniqueness on the board is the Checker's (see the module note).
   */
  id: string;
  /**
   * Kafuo extension: the educational group the object belongs to, in the lecture board's
   * group id form (`wbg_N`). Membership only: no position, no camera.
   */
  groupId?: BoardGroupId;
}

/** `write`: text; `x`, `y` is the top-left of the box (with `anchor: 'middle'`, `x` is its centre). */
export interface WhiteboardWriteOp extends WhiteboardObjectOpBase {
  op: 'write';
  x: number;
  y: number;
  /** `\n` breaks a line; a line is `size × 1.3` high. */
  text: string;
  /** Default 40. */
  size?: number;
  color?: WhiteboardColor;
  anchor?: WhiteboardTextAnchor;
  underline?: boolean;
}

/** `line`: a straight line or arrow. */
export interface WhiteboardLineOp extends WhiteboardObjectOpBase {
  op: 'line';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color?: WhiteboardColor;
  /** Default 5. */
  width?: number;
  arrow?: WhiteboardArrow;
  dash?: boolean;
}

/** `rect`: a rectangle. */
export interface WhiteboardRectOp extends WhiteboardObjectOpBase {
  op: 'rect';
  x: number;
  y: number;
  w: number;
  h: number;
  color?: WhiteboardColor;
  width?: number;
  /** Drawn as a light tint. */
  fill?: WhiteboardColor;
}

/** `ellipse`: an ellipse or a circle. */
export interface WhiteboardEllipseOp extends WhiteboardObjectOpBase {
  op: 'ellipse';
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  /** Degrees. */
  rotate?: number;
  color?: WhiteboardColor;
  width?: number;
  fill?: WhiteboardColor;
}

/** `path`: an SVG path in absolute commands (M L H V C Q A Z). */
export interface WhiteboardPathOp extends WhiteboardObjectOpBase {
  op: 'path';
  d: string;
  color?: WhiteboardColor;
  width?: number;
  fill?: WhiteboardColor;
  arrow?: WhiteboardArrow;
  dash?: boolean;
}

/** `erase`: fade out by ids, by a region (objects whose centre is inside), or all. Exactly one. */
export type WhiteboardEraseOp = WhiteboardOpBase & { op: 'erase' } & (
    | { ids: string[] }
    | { region: WhiteboardRegion }
    | { all: true }
  );

/**
 * `widget` (v1.1 draft): a ready-made interactive figure. Using the same `id` again updates
 * that widget: only the `params` given change.
 */
export interface WhiteboardWidgetOp extends WhiteboardObjectOpBase {
  op: 'widget';
  kind: WhiteboardWidgetKind;
  params?: Record<string, unknown>;
  /** What the widget shows after this op, so that it can be checked. */
  expect?: Record<string, unknown>;
}

/** Kafuo `equation`: a formula, written progressively like `write`. */
export interface WhiteboardEquationOp extends WhiteboardObjectOpBase {
  op: 'equation';
  x: number;
  y: number;
  /** The formula as TeX. */
  latex: string;
  size?: number;
  color?: WhiteboardColor;
  anchor?: WhiteboardTextAnchor;
}

/** Kafuo `table`: a grid of text cells with its top-left at `x`, `y`. */
export interface WhiteboardTableOp extends WhiteboardObjectOpBase {
  op: 'table';
  x: number;
  y: number;
  /** The cells, row by row; the first row is the header. Every row has the same length. */
  rows: string[][];
  size?: number;
  color?: WhiteboardColor;
}

/** Kafuo `connector`: a stroke bound to two objects; the runtime derives its endpoints. */
export interface WhiteboardConnectorOp extends WhiteboardObjectOpBase {
  op: 'connector';
  /** The object it starts at. */
  from: string;
  /** The object it ends at (the arrow head, when there is one). */
  to: string;
  relation?: BoardConnectorRelation;
  /** A short visible label beside it. */
  label?: string;
  color?: WhiteboardColor;
  width?: number;
  arrow?: WhiteboardArrow;
  dash?: boolean;
}

/**
 * Kafuo `transform`: turn an object on the board into its next form, in place. A
 * `geometric` transform moves it by `dx`, `dy`; any other kind gives the result as one
 * `text` or one `latex`.
 */
export interface WhiteboardTransformOp extends WhiteboardOpBase {
  op: 'transform';
  /** The object it transforms. */
  target: string;
  kind: WhiteboardTransformKind;
  text?: string;
  latex?: string;
  dx?: number;
  dy?: number;
}

/**
 * Kafuo `image`: a source image placed in a box. `src` is an asset reference resolved only
 * through the protected media route, never a URL.
 */
export interface WhiteboardImageOp extends WhiteboardObjectOpBase {
  /** Normalized visible portion of the original image box. Presentation only. */
  crop?: WhiteboardRegion;
  op: 'image';
  x: number;
  y: number;
  w: number;
  h: number;
  src: AssetRef;
  /** A text alternative. */
  alt?: string;
}

/**
 * Kafuo `refer`: a camera target reference. The explanation turns to objects already on
 * the board. It names them and nothing else (no coordinate, zoom or duration); it draws
 * nothing and changes no object.
 */
export interface WhiteboardReferOp extends WhiteboardOpBase {
  op: 'refer';
  /** The objects it refers to. Never empty. */
  ids: string[];
}

/** A logical selector on a live element, with optional engine-resolved geometry. */
export interface WhiteboardMarkTarget {
  id: string;
  text?: string;
  math?: string;
  occurrence?: number;
  row?: number;
  column?: number;
  region?: string;
  members?: string[];
  area?: WhiteboardRegion;
  path?: { x: number; y: number }[];
}

export const WHITEBOARD_MARK_STYLES = [
  'circle',
  'underline',
  'double_underline',
  'arrow',
  'box',
  'trace',
  'cancel',
  'brace',
  'distribution',
] as const;
export type WhiteboardMarkStyle = (typeof WHITEBOARD_MARK_STYLES)[number];
/** The styles with several targets. They need the saved `boardLinks` capability. */
export type WhiteboardGroupMarkStyle = 'brace' | 'distribution';
interface WhiteboardMarkBase {
  op: 'mark';
  id: string;
  persistence: 'temporary' | 'persistent';
  cue: WhiteboardCue;
}
export interface WhiteboardSingleMarkOp extends WhiteboardMarkBase {
  style: Exclude<WhiteboardMarkStyle, WhiteboardGroupMarkStyle>;
  target: WhiteboardMarkTarget;
  to?: WhiteboardMarkTarget;
  sourceStep?: string;
}
/** One brace over at least two distinct parts. */
export interface WhiteboardBraceMarkOp extends WhiteboardMarkBase {
  style: 'brace';
  targets: WhiteboardMarkTarget[];
}
/** One common part pointing to at least two distinct parts, in authored order. */
export interface WhiteboardDistributionMarkOp extends WhiteboardMarkBase {
  style: 'distribution';
  target: WhiteboardMarkTarget;
  destinations: WhiteboardMarkTarget[];
}
export type WhiteboardMarkOp =
  | WhiteboardSingleMarkOp
  | WhiteboardBraceMarkOp
  | WhiteboardDistributionMarkOp;

/** A transient effect on an object already visible on the board. */
export type WhiteboardNativeEffectOp = {
  /** Normalized rectangle in the measured target box. */
  focus?: WhiteboardRegion;
  target: string;
  cue: WhiteboardCue;
} & ({ op: 'spotlight' } | { op: 'laser'; part?: WhiteboardMarkTarget });

/** Every op of a board program. */
export type WhiteboardOp =
  | WhiteboardWriteOp
  | WhiteboardLineOp
  | WhiteboardRectOp
  | WhiteboardEllipseOp
  | WhiteboardPathOp
  | WhiteboardEraseOp
  | WhiteboardWidgetOp
  | WhiteboardEquationOp
  | WhiteboardTableOp
  | WhiteboardConnectorOp
  | WhiteboardTransformOp
  | WhiteboardImageOp
  | WhiteboardReferOp
  | WhiteboardNativeEffectOp
  | WhiteboardMarkOp;

type _OpUnionExhaustive = [WhiteboardOp['op']] extends [WhiteboardOpKind]
  ? [WhiteboardOpKind] extends [WhiteboardOp['op']]
    ? true
    : never
  : never;
const _opUnionExhaustive: _OpUnionExhaustive = true;
void _opUnionExhaustive;

// ---------------------------------------------------------------------------
// Op validation
// ---------------------------------------------------------------------------

type Fields = Record<string, unknown>;

function isPlainObject(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Upstream `isNum`: a finite number. */
function isNum(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** A value as a template literal writes it; never throws. */
function textOf(value: unknown): string {
  try {
    return String(value);
  } catch {
    return Object.prototype.toString.call(value);
  }
}

/** A value as `JSON.stringify` inside a template literal writes it; never throws. */
function jsonOf(value: unknown): string {
  try {
    return String(JSON.stringify(value));
  } catch {
    return textOf(value);
  }
}

/**
 * Upstream reads a colour or a widget kind as a property key of a plain object, so a
 * value is first converted to a key (`['ink']` reads as `'ink'`). Only own names count.
 */
function hasName(names: readonly string[], value: unknown): boolean {
  if (typeof value === 'symbol') return false;
  return names.includes(textOf(value));
}

/** Only validator-owned names and indexes. Values stay in the legacy message. */
export interface WhiteboardFieldFailure {
  subReason:
    | 'NUMBER_NOT_FINITE'
    | 'SIZE_NONPOSITIVE'
    | 'COLOR_INVALID'
    | 'FILL_INVALID'
    | 'ARROW_INVALID'
    | 'ANCHOR_INVALID'
    | 'GROUP_ID_FORMAT'
    | 'GROUP_ID_NOT_ALLOWED'
    | 'TABLE_SHAPE_INVALID'
    | 'TABLE_ROW_WIDTH_MISMATCH'
    | 'STEP_SHAPE_INVALID'
    | 'CROP_NULL_PLACEHOLDER'
    | 'CROP_OUT_OF_RANGE'
    | 'FOCUS_OUT_OF_RANGE'
    | 'AREA_SHAPE_INVALID'
    | 'TEXT_REQUIRED'
    | 'EFFECT_FIELDS_INVALID'
    | 'STYLE_BOOLEAN_INVALID'
    | 'UNKNOWN_FIELD_FAILURE';
  field?: string;
  operation?: WhiteboardOpKind;
  row?: number;
  column?: number;
}

type OpError = string | { message: string; failure: WhiteboardFieldFailure };
function problem(
  message: string,
  subReason: WhiteboardFieldFailure['subReason'],
  field: string,
  row?: number,
  column?: number,
): OpError {
  return { message, failure: { subReason, field, row, column } };
}

/** Upstream: the checks of the optional style fields, in upstream order. */
function styleError(op: Fields): OpError | null {
  if (op.color !== undefined && !hasName(WHITEBOARD_COLORS, op.color)) {
    return problem(
      `color ${textOf(op.color)} is not one of ink/blue/red/green/gray`,
      'COLOR_INVALID',
      'color',
    );
  }
  if (op.fill !== undefined && !hasName(WHITEBOARD_COLORS, op.fill)) {
    return problem(`invalid fill ${jsonOf(op.fill)}`, 'FILL_INVALID', 'fill');
  }
  if (op.size !== undefined && !(isNum(op.size) && op.size > 0))
    return problem(
      'size must be positive',
      isNum(op.size) ? 'SIZE_NONPOSITIVE' : 'NUMBER_NOT_FINITE',
      'size',
    );
  if (op.width !== undefined && !(isNum(op.width) && op.width > 0)) {
    return problem(
      'width must be positive',
      isNum(op.width) ? 'SIZE_NONPOSITIVE' : 'NUMBER_NOT_FINITE',
      'width',
    );
  }
  if (
    op.anchor !== undefined &&
    !(WHITEBOARD_TEXT_ANCHORS as readonly unknown[]).includes(op.anchor)
  ) {
    return problem('anchor must be start or middle or end', 'ANCHOR_INVALID', 'anchor');
  }
  if (op.arrow !== undefined && ![true, false, 'both'].includes(op.arrow as never)) {
    return problem('arrow must be true, false or "both"', 'ARROW_INVALID', 'arrow');
  }
  return null;
}

/** Upstream `widgetCheck` (player/widgets/runtime.js:20–25). */
function widgetError(op: Fields): string | null {
  if (typeof op.id !== 'string' || !op.id) return 'missing id';
  if (!hasName(WHITEBOARD_WIDGET_KINDS, op.kind)) {
    return `unknown widget kind ${jsonOf(op.kind)}`;
  }
  if (op.params !== undefined && !isPlainObject(op.params)) return 'params must be an object';
  return null;
}

const UPSTREAM_REQUIRED_NUMBERS: Readonly<Record<string, readonly string[]>> = {
  write: ['x', 'y'],
  line: ['x1', 'y1', 'x2', 'y2'],
  rect: ['x', 'y', 'w', 'h'],
  ellipse: ['cx', 'cy', 'rx', 'ry'],
  path: [],
};

/** Upstream `validateOp` (player/index.html:180–204), after its object check. */
function upstreamOpError(op: Fields): OpError | null {
  const kind = op.op;
  if (kind === 'widget') return widgetError(op);
  if (!['write', 'line', 'rect', 'ellipse', 'path', 'erase'].includes(kind as never)) {
    return `unknown op ${textOf(kind)}`;
  }
  if (kind === 'erase') {
    const given = (op.ids ? 1 : 0) + (op.region ? 1 : 0) + (op.all ? 1 : 0);
    if (given !== 1) return 'erase needs exactly one of ids / region / all';
    if (op.ids && !(Array.isArray(op.ids) && op.ids.every((id) => typeof id === 'string'))) {
      return 'ids must be an array of strings';
    }
    if (op.region) {
      const region = op.region as Fields;
      if (!['x', 'y', 'w', 'h'].every((field) => isNum(region[field]))) {
        return 'region needs numeric x, y, w, h';
      }
    }
    return null;
  }
  if (typeof op.id !== 'string' || !op.id) return 'missing id';
  for (const field of UPSTREAM_REQUIRED_NUMBERS[kind as string] ?? []) {
    if (!isNum(op[field]))
      return problem(`field ${field} must be a number`, 'NUMBER_NOT_FINITE', field);
  }
  if (kind === 'write' && (typeof op.text !== 'string' || !op.text))
    return problem('missing text', 'TEXT_REQUIRED', 'text');
  if (kind === 'path' && (typeof op.d !== 'string' || !op.d)) return 'missing d';
  return styleError(op);
}

/** A URL scheme (`https:`, `data:` …) or a protocol-relative `//`. */
const URL_LIKE = /^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/;

function nonEmptyText(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function transformError(op: Fields): OpError | null {
  if (typeof op.target !== 'string' || !op.target) return 'missing target';
  if (!(WHITEBOARD_TRANSFORM_KINDS as readonly unknown[]).includes(op.kind)) {
    return `transform kind must be one of ${WHITEBOARD_TRANSFORM_KINDS.join('/')}`;
  }
  for (const field of ['text', 'latex']) {
    if (op[field] !== undefined && !nonEmptyText(op[field])) {
      return `${field} must be a non-empty string`;
    }
  }
  for (const field of ['dx', 'dy']) {
    if (op[field] !== undefined && !isNum(op[field]))
      return problem(`field ${field} must be a number`, 'NUMBER_NOT_FINITE', field);
  }
  const hasText = op.text !== undefined;
  const hasLatex = op.latex !== undefined;
  const moves = op.dx !== undefined || op.dy !== undefined;
  if (op.kind === 'geometric') {
    if (hasText || hasLatex) return 'a geometric transform carries dx or dy, not text or latex';
    if (!moves) return 'a geometric transform needs dx or dy';
    return null;
  }
  if (moves) return 'only a geometric transform carries dx or dy';
  if (hasText === hasLatex) return 'a transform result is one text or one latex';
  return null;
}

function referError(op: Fields): string | null {
  const ids = op.ids;
  if (!Array.isArray(ids) || ids.length === 0) return 'refer needs a non-empty array of object ids';
  // By index, so that a hole of a sparse list is read (as `undefined`) and refused.
  for (let index = 0; index < ids.length; index += 1) {
    const id: unknown = ids[index];
    if (typeof id !== 'string' || !id) return 'refer needs a non-empty array of object ids';
  }
  return null;
}

function tableRowsError(rows: unknown): OpError | null {
  const shape = 'rows must be a non-empty array of non-empty arrays of strings';
  if (!Array.isArray(rows) || rows.length === 0)
    return problem(shape, 'TABLE_SHAPE_INVALID', 'rows');
  let width: number | undefined;
  for (let r = 0; r < rows.length; r += 1) {
    const row: unknown = rows[r];
    if (!Array.isArray(row) || row.length === 0)
      return problem(shape, 'TABLE_SHAPE_INVALID', 'rows', r);
    for (let c = 0; c < row.length; c += 1) {
      if (typeof row[c] !== 'string') return problem(shape, 'TABLE_SHAPE_INVALID', 'rows', r, c);
    }
    if (width !== undefined && row.length !== width) {
      return problem(
        'table rows must all have the same number of cells',
        'TABLE_ROW_WIDTH_MISMATCH',
        'rows',
        r,
      );
    }
    width = row.length;
  }
  return null;
}

/** The Kafuo extension ops. Messages follow the upstream wording. */
function areaError(value: unknown, field: 'crop' | 'focus'): OpError | null {
  const message = 'invalid normalized ' + field;
  if (field === 'crop' && value === null) return problem(message, 'CROP_NULL_PLACEHOLDER', field);
  if (!isPlainObject(value) || Object.keys(value).length !== 4)
    return problem(message, 'AREA_SHAPE_INVALID', field);
  const { x, y, w, h } = value;
  return [x, y, w, h].every((v) => typeof v === 'number' && Number.isFinite(v)) &&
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
    ? null
    : problem(
        message,
        [x, y, w, h].every(isNum)
          ? field === 'focus'
            ? 'FOCUS_OUT_OF_RANGE'
            : 'CROP_OUT_OF_RANGE'
          : 'AREA_SHAPE_INVALID',
        field,
      );
}

/** Validates saved mark selectors, including geometry resolved by the engine. */
export function whiteboardMarkTargetError(value: unknown): string | null {
  if (!isPlainObject(value) || !nonEmptyText(value.id)) return 'mark target needs a live object id';
  const allowed = [
    'id',
    'text',
    'math',
    'occurrence',
    'row',
    'column',
    'region',
    'members',
    'area',
    'path',
  ];
  if (Object.keys(value).some((key) => !allowed.includes(key)))
    return 'unexpected mark target field';
  const { text, math, occurrence, row, column, region, members, area, path } = value;
  for (const field of [text, math, region]) {
    if (field !== undefined && !nonEmptyText(field))
      return 'mark target selector must be non-empty';
  }
  if (text !== undefined && math !== undefined)
    return 'mark target text and math are mutually exclusive';
  if (
    region !== undefined &&
    [text, math, row, column, occurrence].some((field) => field !== undefined)
  )
    return 'image region cannot be combined with another selector';
  if (
    occurrence !== undefined &&
    (!Number.isSafeInteger(occurrence) ||
      (occurrence as number) < 1 ||
      (text === undefined && math === undefined))
  )
    return 'mark occurrence requires a text or math selector and a positive integer';
  if (region !== undefined && area === undefined)
    return 'saved image region requires resolved area';
  if (path !== undefined && (region === undefined || area === undefined))
    return 'saved image trace requires resolved region and area';
  for (const index of [row, column]) {
    if (index !== undefined && (!Number.isSafeInteger(index) || (index as number) < 0))
      return 'mark table indices are non-negative integers';
  }
  if (
    members !== undefined &&
    (!Array.isArray(members) ||
      !members.length ||
      !members.every(nonEmptyText) ||
      new Set(members).size !== members.length)
  )
    return 'mark members must be unique non-empty ids';
  if (
    area !== undefined &&
    (!isPlainObject(area) ||
      Object.keys(area).length !== 4 ||
      !isNum(area.x) ||
      !isNum(area.y) ||
      !isNum(area.w) ||
      !isNum(area.h) ||
      area.x < 0 ||
      area.y < 0 ||
      area.w <= 0 ||
      area.h <= 0 ||
      area.x + area.w > 1 ||
      area.y + area.h > 1)
  )
    return 'mark area must be normalized';
  if (
    path !== undefined &&
    (!Array.isArray(path) ||
      path.length < 2 ||
      path.length > 512 ||
      path.some(
        (point) =>
          !isPlainObject(point) ||
          Object.keys(point).length !== 2 ||
          !isNum(point.x) ||
          !isNum(point.y) ||
          point.x < 0 ||
          point.x > 1 ||
          point.y < 0 ||
          point.y > 1,
      ))
  )
    return 'mark path must be normalized points';
  return null;
}

/** A group mark names each of its parts once: two equal selectors are one part. */
function groupTargetsError(first: unknown[], rest: unknown): string | null {
  if (!Array.isArray(rest) || rest.length < 2) return 'a group mark needs at least two parts';
  const seen = new Set<string>();
  for (const part of [...first, ...rest]) {
    const error = whiteboardMarkTargetError(part);
    if (error) return error;
    const { id, text, math, occurrence, row, column, region } = part as WhiteboardMarkTarget;
    const exact = occurrence ?? (text === undefined && math === undefined ? undefined : 1);
    const key = JSON.stringify([id, text, math, exact, row, column, region]);
    if (seen.has(key)) return 'the parts of a group mark must be distinct';
    seen.add(key);
  }
  return null;
}

function markOpError(op: Fields): string | null {
  const selectors =
    op.style === 'brace'
      ? ['targets']
      : op.style === 'distribution'
        ? ['target', 'destinations']
        : ['target', 'to', 'sourceStep'];
  if (
    Object.keys(op).some(
      (key) => !['op', 'id', 'style', 'persistence', 'cue', ...selectors].includes(key),
    )
  )
    return 'unexpected mark field';
  if (!nonEmptyText(op.id) || op.cue === undefined) return 'mark needs an id and narration cue';
  if (!(WHITEBOARD_MARK_STYLES as readonly unknown[]).includes(op.style))
    return 'unknown mark style';
  if (op.persistence !== 'temporary' && op.persistence !== 'persistent')
    return 'unknown mark persistence';
  if (op.style === 'brace') return groupTargetsError([], op.targets);
  if (op.style === 'distribution') return groupTargetsError([op.target], op.destinations);
  const target = whiteboardMarkTargetError(op.target);
  if (target) return target;
  if (op.style === 'arrow') {
    const to = whiteboardMarkTargetError(op.to);
    if (to) return to;
  } else if (op.to !== undefined) return 'only an arrow mark can have a second target';
  if (
    op.style === 'trace' &&
    (op.target as WhiteboardMarkTarget).region !== undefined &&
    !(op.target as WhiteboardMarkTarget).path
  )
    return 'image trace needs an approved resolved path';
  if (op.style === 'cancel') {
    if (!nonEmptyText(op.sourceStep) || !nonEmptyText((op.target as WhiteboardMarkTarget).math))
      return 'cancel mark needs an approved source step and exact math term';
  } else if (op.sourceStep !== undefined) return 'only cancel marks can name a source step';
  return null;
}

function extensionOpError(op: Fields, kind: WhiteboardExtensionOpKind): OpError | null {
  if (kind === 'mark') return markOpError(op);
  if (kind === 'spotlight' || kind === 'laser') {
    const extras = Object.keys(op).filter(
      (key) =>
        !['op', 'target', 'cue', 'focus', ...(kind === 'laser' ? ['part'] : [])].includes(key),
    );
    if (extras.length) {
      const message = 'an effect accepts only its target and narration cue';
      return extras.length === 1 && extras[0] === 'groupId'
        ? problem(message, 'GROUP_ID_NOT_ALLOWED', 'groupId')
        : problem(message, 'EFFECT_FIELDS_INVALID', 'op');
    }
    if (op.focus !== undefined) {
      const area = areaError(op.focus, 'focus');
      if (area) return area;
    }
    if (!nonEmptyText(op.target)) return 'an effect needs a live object target';
    if (op.part !== undefined) {
      const partError = whiteboardMarkTargetError(op.part);
      if (partError) return partError;
      if ((op.part as WhiteboardMarkTarget).id !== op.target || op.focus !== undefined)
        return 'semantic laser selector must name its target and omit focus';
    }
    if (op.cue === undefined) return 'an effect needs a narration cue';
    return null;
  }
  if (kind === 'transform') return transformError(op);
  if (kind === 'refer') return referError(op);
  if (typeof op.id !== 'string' || !op.id) return 'missing id';
  if (kind === 'equation') {
    for (const field of ['x', 'y']) {
      if (!isNum(op[field]))
        return problem(`field ${field} must be a number`, 'NUMBER_NOT_FINITE', field);
    }
    if (!nonEmptyText(op.latex)) return problem('missing latex', 'TEXT_REQUIRED', 'latex');
  } else if (kind === 'table') {
    for (const field of ['x', 'y']) {
      if (!isNum(op[field]))
        return problem(`field ${field} must be a number`, 'NUMBER_NOT_FINITE', field);
    }
    const rows = tableRowsError(op.rows);
    if (rows) return rows;
  } else if (kind === 'connector') {
    if (typeof op.from !== 'string' || !op.from || typeof op.to !== 'string' || !op.to) {
      return 'connector needs from and to object ids';
    }
    if (op.from === op.to) return 'connector from and to must differ';
    if (op.relation !== undefined && !BOARD_CONNECTOR_RELATIONS.includes(op.relation as never)) {
      return `relation must be one of ${BOARD_CONNECTOR_RELATIONS.join('/')}`;
    }
    if (op.label !== undefined && !nonEmptyText(op.label)) {
      return 'label must be a non-empty string';
    }
  } else {
    for (const field of ['x', 'y', 'w', 'h']) {
      if (!isNum(op[field]))
        return problem(`field ${field} must be a number`, 'NUMBER_NOT_FINITE', field);
    }
    if ((op.w as number) <= 0 || (op.h as number) <= 0)
      return problem(
        'w and h must be positive',
        'SIZE_NONPOSITIVE',
        (op.w as number) <= 0 ? 'w' : 'h',
      );
    if (op.crop !== undefined) {
      const area = areaError(op.crop, 'crop');
      if (area) return area;
    }
    if (typeof op.src !== 'string' || !op.src) return 'missing src';
    if (URL_LIKE.test(op.src)) return 'src must be a protected asset reference, not a URL';
    if (op.alt !== undefined && typeof op.alt !== 'string') return 'alt must be a string';
  }
  return styleError(op);
}

/** The ops that draw an object, and so may carry a `groupId`. */
const OBJECT_OP_KINDS: ReadonlySet<unknown> = new Set<WhiteboardOpKind>([
  'write',
  'line',
  'rect',
  'ellipse',
  'path',
  'widget',
  'equation',
  'table',
  'connector',
  'image',
]);

/** The Kafuo fields any op may carry: `cue`, and `groupId` on an op that draws an object. */
function kafuoFieldError(op: Fields): OpError | null {
  const cue = op.cue;
  if (cue !== undefined) {
    if (!isPlainObject(cue)) return 'cue must be an object';
    if (typeof cue.sentenceId !== 'string' || !cue.sentenceId) return 'cue needs a sentenceId';
    if (!nonEmptyText(cue.text)) return 'cue needs its anchor text';
    if (
      cue.occurrence !== undefined &&
      !(Number.isInteger(cue.occurrence) && (cue.occurrence as number) >= 1)
    ) {
      return 'cue occurrence must be a positive integer';
    }
  }
  if (op.groupId !== undefined) {
    if (!OBJECT_OP_KINDS.has(op.op))
      return problem(
        `${textOf(op.op)} op must not carry groupId`,
        'GROUP_ID_NOT_ALLOWED',
        'groupId',
      );
    if (typeof op.groupId !== 'string' || !BOARD_GROUP_ID.test(op.groupId)) {
      return problem(
        `groupId must be a string matching ${BOARD_GROUP_ID.source}`,
        'GROUP_ID_FORMAT',
        'groupId',
      );
    }
  }
  return null;
}

/**
 * The validity of one board program op, as one pure function: `null` when it is valid,
 * otherwise the first problem found.
 *
 * - An upstream op (`write`, `line`, `rect`, `ellipse`, `path`, `erase`, `widget`) is
 *   checked by the pinned upstream rules, with upstream's message (see the module note
 *   for the one deliberate difference), then its Kafuo fields.
 * - An extension op (`equation`, `table`, `connector`, `transform`, `image`, `refer`) is
 *   checked by its own rules, worded as upstream words its own.
 *
 * Only the op itself is read: whether the objects it names exist, and whether its id is
 * free on the board, need the board's timeline (the Checker's).
 */
export function whiteboardOpError(op: unknown): string | null {
  const error = validateOp(op);
  return error && typeof error !== 'string' ? error.message : error;
}

function validateOp(op: unknown): OpError | null {
  if (!op || typeof op !== 'object') return 'not an object';
  const fields = op as Fields;
  const kind = fields.op;
  const error = (WHITEBOARD_EXTENSION_OP_KINDS as readonly unknown[]).includes(kind)
    ? extensionOpError(fields, kind as WhiteboardExtensionOpKind)
    : upstreamOpError(fields);
  return error ?? kafuoFieldError(fields);
}

// ---------------------------------------------------------------------------
// Content validation
// ---------------------------------------------------------------------------

/** One problem of a whiteboard episode content, at a path below the content. */
export interface WhiteboardEpisodeIssue {
  /** JSON-pointer-ish path below the content (`''` is the content itself). */
  path: string;
  message: string;
  failure?: WhiteboardFieldFailure;
}

/** Reports `key` unless it is a non-empty string; returns whether it is one. */
function requireText(
  doc: Fields,
  key: string,
  path: string,
  issues: WhiteboardEpisodeIssue[],
): boolean {
  if (nonEmptyText(doc[key])) return true;
  issues.push({ path: `${path}/${key}`, message: `expected non-empty string \`${key}\`` });
  return false;
}

const CUE_WORD_CHARACTER = String.raw`\p{L}\p{M}\p{N}\p{Pc}\u200C\u200D`;
// A conjunction, then a preposition, then the article. The article contracts
// after ل, as in للمعادلة. Marks on the attached letters stay in the match.
const ARABIC_CUE_PREFIX = String.raw`(?:[وف]\p{M}*)?(?:(?:[بك]\p{M}*)?(?:ا\p{M}*ل\p{M}*)?|ل\p{M}*(?:ل\p{M}*)?)`;

/** Find non-overlapping authored cue matches in UTF-16 sentence offsets. */
export function whiteboardCueSpans(
  sentence: string,
  anchor: string,
): Array<{ start: number; end: number }> {
  if (!anchor.trim()) return [];

  const literal = anchor.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const startsWithArabicLetter = /^\p{Script=Arabic}/u.test(anchor) && /^\p{L}/u.test(anchor);
  const prefix = startsWithArabicLetter ? ARABIC_CUE_PREFIX : '';
  const expression = new RegExp(
    `(^|[^${CUE_WORD_CHARACTER}])(${prefix}${literal})(?![${CUE_WORD_CHARACTER}])`,
    'gu',
  );

  return Array.from(sentence.matchAll(expression), (match) => {
    const start = match.index + match[1].length;
    return { start, end: start + match[2].length };
  });
}

/**
 * For a shape-validated step, map each backwards cue to the preceding cued
 * operation. Uncued operations keep their authored place and do not reset
 * the comparison. Equal spans are allowed for simultaneous actions.
 */
export function whiteboardCueOrderViolations(
  step: Pick<WhiteboardProgramStep, 'sentences' | 'ops'>,
): ReadonlyMap<number, number> {
  const sentences = new Map(step.sentences.map(({ id, text }, index) => [id, { index, text }]));
  const violations = new Map<number, number>();
  let prior: { op: number; sentence: number; start: number; end: number } | undefined;
  for (const [op, { cue }] of step.ops.entries()) {
    if (!cue) continue;
    const sentence = sentences.get(cue.sentenceId)!;
    const span = whiteboardCueSpans(sentence.text, cue.text)[(cue.occurrence ?? 1) - 1]!;
    if (
      prior &&
      (sentence.index < prior.sentence ||
        (sentence.index === prior.sentence && (span.start < prior.start || span.end < prior.end)))
    ) {
      violations.set(op, prior.op);
    }
    prior = { op, sentence: sentence.index, ...span };
  }
  return violations;
}

function checkDelivery(value: unknown, path: string, issues: WhiteboardEpisodeIssue[]): void {
  if (!isPlainObject(value)) {
    issues.push({ path, message: '`delivery` must be an object when present' });
    return;
  }
  for (const [key, direction] of Object.entries(value)) {
    if (typeof direction === 'string' || typeof direction === 'boolean' || isNum(direction)) {
      continue;
    }
    issues.push({
      path: `${path}/${key}`,
      message: 'a delivery direction must be a string, a finite number or a boolean',
    });
  }
}

/** Checks one sentence; returns its text when it is a usable string. */
function checkSentence(
  sentence: unknown,
  path: string,
  sentenceIds: Set<string>,
  issues: WhiteboardEpisodeIssue[],
): string | undefined {
  if (!isPlainObject(sentence)) {
    issues.push({ path, message: 'sentence must be an object' });
    return undefined;
  }
  if (requireText(sentence, 'id', path, issues)) {
    const id = sentence.id as string;
    if (sentenceIds.has(id)) {
      issues.push({ path: `${path}/id`, message: `duplicate sentence id ${JSON.stringify(id)}` });
    }
    sentenceIds.add(id);
  }
  if (sentence.delivery !== undefined) checkDelivery(sentence.delivery, `${path}/delivery`, issues);
  return requireText(sentence, 'text', path, issues) ? (sentence.text as string) : undefined;
}

function checkStep(
  step: unknown,
  path: string,
  stepIds: Set<string>,
  sentenceIds: Set<string>,
  issues: WhiteboardEpisodeIssue[],
): void {
  if (!isPlainObject(step)) {
    issues.push({
      path,
      message: 'step must be an object',
      failure: { subReason: 'STEP_SHAPE_INVALID', field: 'steps' },
    });
    return;
  }
  if (requireText(step, 'id', path, issues)) {
    const id = step.id as string;
    if (stepIds.has(id)) {
      issues.push({ path: `${path}/id`, message: `duplicate step id ${JSON.stringify(id)}` });
    }
    stepIds.add(id);
  }
  requireText(step, 'title', path, issues);
  if (typeof step.say !== 'string') {
    issues.push({ path: `${path}/say`, message: 'expected string `say`' });
  }

  // The sentences of this step, by id: a cue resolves within its own step only.
  const sentences = new Map<string, string>();
  if (!Array.isArray(step.sentences)) {
    issues.push({ path: `${path}/sentences`, message: 'expected array `sentences`' });
  } else {
    const texts: string[] = [];
    let complete = true;
    step.sentences.forEach((sentence: unknown, index: number) => {
      const text = checkSentence(sentence, `${path}/sentences/${index}`, sentenceIds, issues);
      if (text === undefined) {
        complete = false;
        return;
      }
      texts.push(text);
      const id = (sentence as Fields).id;
      if (typeof id === 'string' && id && !sentences.has(id)) sentences.set(id, text);
    });
    if (complete && typeof step.say === 'string' && step.say !== texts.join(' ')) {
      issues.push({
        path: `${path}/say`,
        message: '`say` must be the texts of `sentences` joined by single spaces',
      });
    }
  }

  if (!Array.isArray(step.ops)) {
    issues.push({ path: `${path}/ops`, message: 'expected array `ops`' });
    return;
  }
  step.ops.forEach((op: unknown, index: number) => {
    const opPath = `${path}/ops/${index}`;
    const error = validateOp(op);
    if (error !== null) {
      const kind = (op as Fields | null)?.op;
      const operation = [...WHITEBOARD_UPSTREAM_OP_KINDS, ...WHITEBOARD_EXTENSION_OP_KINDS].find(
        (k) => k === kind,
      );
      issues.push(
        typeof error === 'string'
          ? {
              path: opPath,
              message: error,
              failure: { subReason: 'UNKNOWN_FIELD_FAILURE', operation },
            }
          : { path: opPath, message: error.message, failure: { ...error.failure, operation } },
      );
      return;
    }
    const cue = (op as Fields).cue as WhiteboardCue | undefined;
    if (cue === undefined) return;
    const text = sentences.get(cue.sentenceId);
    if (text === undefined) {
      issues.push({
        path: `${opPath}/cue/sentenceId`,
        message: 'a cue names a sentence of its own step',
      });
    } else if (whiteboardCueSpans(text, cue.text).length < (cue.occurrence ?? 1)) {
      issues.push({
        path: `${opPath}/cue/text`,
        message: 'the cue text does not occur in its sentence as often as `occurrence` asks',
      });
    }
  });
}

/**
 * Every problem of a whiteboard episode content: the envelope, the program, its steps and
 * sentences with their ids, each op ({@link whiteboardOpError}), and each cue against the
 * sentences of its step. Reports only; never repairs. Unknown fields are ignored, as by
 * every structural validator of this package and by upstream.
 */
export function whiteboardEpisodeIssues(content: unknown): WhiteboardEpisodeIssue[] {
  return diagnoseWhiteboardEpisode(content).map(({ path, message }) => ({ path, message }));
}

/** Same validation order, with safe field attribution for writer corrections. */
export function diagnoseWhiteboardEpisode(content: unknown): WhiteboardEpisodeIssue[] {
  if (!isPlainObject(content)) {
    return [{ path: '', message: 'whiteboard episode content must be an object' }];
  }
  const issues: WhiteboardEpisodeIssue[] = [];
  if (content.type !== 'whiteboard-episode') {
    issues.push({ path: '/type', message: 'expected `whiteboard-episode` content type' });
  }
  if (content.formatVersion !== WHITEBOARD_EPISODE_FORMAT_VERSION) {
    issues.push({
      path: '/formatVersion',
      message: `unsupported board program format: expected \`formatVersion\` ${WHITEBOARD_EPISODE_FORMAT_VERSION}`,
    });
  }
  const program = content.program;
  if (!isPlainObject(program)) {
    issues.push({
      path: '/program',
      message: 'whiteboard episode content requires an object `program`',
    });
    return issues;
  }
  requireText(program, 'episodeId', '/program', issues);
  requireText(program, 'title', '/program', issues);
  if (program.penGestures !== undefined && program.penGestures !== true)
    issues.push({ path: '/program/penGestures', message: 'penGestures must be true when present' });
  if (
    program.guidedBoard !== undefined &&
    (program.guidedBoard !== true || program.penGestures !== true)
  )
    issues.push({
      path: '/program/guidedBoard',
      message: 'guidedBoard requires the saved penGestures capability',
    });
  if (
    program.boardRevision !== undefined &&
    (program.boardRevision !== 2 ||
      program.guidedBoard !== true)
  )
    issues.push({
      path: '/program/boardRevision',
      message: 'boardRevision must be 2 and requires the saved guidedBoard capability',
    });
  if (resolveTextDirection(program.lang) === undefined) {
    issues.push({ path: '/program/lang', message: '`lang` must be a BCP-47 language tag' });
  }
  const steps = program.steps;
  if (!Array.isArray(steps) || steps.length === 0) {
    issues.push({
      path: '/program/steps',
      message: 'a board program requires a non-empty `steps` array',
    });
    return issues;
  }
  const stepIds = new Set<string>();
  const sentenceIds = new Set<string>();
  const tops = program.guidedViewTops;
  if (tops !== undefined) {
    const pages = new Set<number>();
    if (Array.isArray(tops) && typeof tops[0] === 'number') {
      for (const step of steps) {
        if (!isPlainObject(step) || !Array.isArray(step.ops)) continue;
        for (const op of step.ops) {
          if (
            isPlainObject(op) &&
            (op.op === 'write' || op.op === 'equation') &&
            typeof op.y === 'number'
          )
            pages.add(Math.floor((op.y - tops[0]) / 900));
        }
      }
    }
    if (
      program.guidedBoard !== true ||
      !Array.isArray(tops) ||
      !tops.length ||
      tops.length !== pages.size ||
      !Array.from(tops).every(
        (top, i) =>
          Number.isFinite(top) &&
          top >= 0 &&
          Math.abs(top - tops[0] - i * 900) < 1e-6 &&
          pages.has(i),
      )
    )
      issues.push({
        path: '/program/guidedViewTops',
        message: 'Expected consecutive, occupied guided pages',
      });
  }
  steps.forEach((step: unknown, index: number) => {
    checkStep(step, `/program/steps/${index}`, stepIds, sentenceIds, issues);
    if (program.guidedBoard === true && isPlainObject(step) && Array.isArray(step.ops)) {
      step.ops.forEach((op, oi) => {
        if (
          isPlainObject(op) &&
          (op.op === 'write' || op.op === 'transform') &&
          typeof op.text === 'string' &&
          whiteboardInlineMathRuns(op.text) === null
        )
          issues.push({
            path: `/program/steps/${index}/ops/${oi}/text`,
            message: 'inline math delimiters must be balanced and nonempty',
          });
      });
    }
    if (
      program.penGestures !== true &&
      isPlainObject(step) &&
      Array.isArray(step.ops) &&
      step.ops.some(
        (op) =>
          isPlainObject(op) && (op.op === 'mark' || (op.op === 'laser' && op.part !== undefined)),
      )
    )
      issues.push({
        path: `/program/steps/${index}/ops`,
        message: 'semantic marks require the saved penGestures capability',
      });
    if (program.boardLinks === undefined && isPlainObject(step) && Array.isArray(step.ops))
      step.ops.forEach((op, oi) => {
        if (
          isPlainObject(op) &&
          op.op === 'mark' &&
          (op.style === 'brace' || op.style === 'distribution')
        )
          issues.push({
            path: `/program/steps/${index}/ops/${oi}`,
            message: 'group marks require the saved boardLinks capability',
          });
      });
  });
  // The links are read against the operations, so the operations are valid first.
  if (!issues.length) {
    const error = whiteboardBoardLinksError(program as unknown as WhiteboardProgram);
    if (error) issues.push({ path: '/program/boardLinks', message: error });
    const view = whiteboardBoardViewError(program as unknown as WhiteboardProgram);
    if (view) issues.push({ path: '/program/boardView', message: view });
  }
  return issues;
}

/** Structural guard for {@link WhiteboardEpisodeContent}: the content has no problem. */
export function isWhiteboardEpisodeContent(value: unknown): value is WhiteboardEpisodeContent {
  return diagnoseWhiteboardEpisode(value).length === 0;
}
