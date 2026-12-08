/**
 * The lecture whiteboard guard (whiteboard plan rev 4 §5.4–§5.5, W1,
 * `lesson-whiteboard-explanation-plan-te-only-2026-11-18.md`).
 *
 * A board-taught slide's parsed Actions become at most ONE phase:
 * `wb_open, (1–4 drawings, then speech)×1..6, wb_clear, wb_close`, with every board
 * Action rebuilt from allowlisted, checked fields and given an app-minted id. The
 * `[open, close]` interval is the ownership record: a learner read removes every
 * `wb_*` Action and the speech still teaches each step (owner decision D-5).
 * Positions are list indices; a model `action_id` is never used for a board Action.
 * Diagnostics carry codes and counts only.
 *
 * The g5.v16 profile (`runLectureBoardV16`) is the checked board of the vertical expandable
 * whiteboard (plan v1.4 §4.2, §4.4). It applies no count cap and no bottom. Up to its fourth
 * stage it moves nothing: every valid drawing has the normalised authored geometry, where
 * the Writer wrote it. Then the groups are resolved and the layout sequence applies its four
 * movements (`whiteboard-layout-v16.ts`); a connector's two ends are derived from the final
 * boxes; one final pass reports what no movement could settle; and the findings carry an
 * evidence summary. The limits above are the default profile's, which every pinned Teaching
 * Model version keeps byte for byte.
 */
import type { Action } from '@openmaic/dsl';
import {
  applyBoardEvent,
  BOARD_BASE,
  BOARD_CONNECTOR_RELATIONS,
  boardConnectorEndpoints,
  cameraLimitationsOf,
  emptyBoardState,
  type BoardBox,
  type BoardState,
} from '@openmaic/dsl';
import { nanoid } from 'nanoid';

import { boardContentBox } from './board-metrics.js';
import {
  describeBoardTexProblemV16,
  hasEatenTexCommand,
  isBoardTexV16,
  normalizeBoardTexV16,
} from './board-tex-v16.js';
import { findInternalLeaks } from './learner-facing.js';
import { noopGenerationLogger, type GenerationLogger } from './logger.js';
import {
  hasNonFiniteNumber,
  jsonSafeRecord,
  listBoardGuardDetails,
  summarizeBoardGuardEvidence,
  type BoardGuardCount,
  type BoardGuardSummaryEntry,
} from './whiteboard-guard-evidence.js';
import {
  finalBoardFindingsV16,
  layoutBoardV16,
  type BoardLayoutOp,
} from './whiteboard-layout-v16.js';

const MAX_STEPS = 6;
const MAX_DRAWINGS = 12;
const MAX_STEP_DRAWINGS = 4;
/** The safe zone of the 1000 × 562.5 board. */
const SAFE = { left: 20, top: 20, right: 980, bottom: 542 } as const;
const CONTROLS: ReadonlySet<string> = new Set(['wb_open', 'wb_clear', 'wb_close']);
const DRAWINGS: ReadonlySet<string> = new Set([
  'wb_draw_text',
  'wb_draw_latex',
  'wb_draw_table',
  'wb_draw_line',
  'wb_draw_shape',
]);
const DEFAULT_DRAWINGS = DRAWINGS;
/**
 * GTP DG4-L6 (g5.v16 profile): the step operations, drawings plus the owned delete, the
 * transform and the teaching-target reference (expandable whiteboard plan v1.4 §4.3). A
 * reference is an operation of its step and not a drawing: it creates no element.
 */
const V16_OPERATIONS: ReadonlySet<string> = new Set([
  ...DRAWINGS,
  'wb_delete',
  'wb_transform',
  'wb_refer',
]);
/** GTP DG4-L6 §3.1: a phase-local board name a later connector, delete or transform uses. */
const BOARD_NAME = /^[a-z][a-z0-9_]{0,15}$/;
const HEX = /^#[0-9a-fA-F]{6}$/;
/** §5.5: a control character, `://`, `\`, `$`, `^{`, `_{`, `&`, a `<…>` span, ﴾ or ﴿. */
const FORBIDDEN_TEXT = /[\u0000-\u001f\u007f-\u009f\\$&﴾﴿]|:\/\/|\^\{|_\{|<[\s\S]*>/;
const LINE_POINTS = [
  ['', ''],
  ['', 'arrow'],
  ['arrow', ''],
  ['arrow', 'arrow'],
] as const;
// W4 (physics and chemistry, 23 Nov 2026): the Greek letters of their formulas and the
// equilibrium arrow; a charge is a braced script (`^{2-}`), a unit `\mathrm{m}/\mathrm{s}`.
const TEX_SYMBOLS: ReadonlySet<string> = new Set(
  [
    'times div cdot pm le ge ne approx rightarrow % circ pi',
    'rightleftharpoons Delta alpha beta theta lambda mu rho omega Omega',
  ]
    .join(' ')
    .split(' '),
);

type Fields = Record<string, unknown>;

const isBoard = (action: Action): boolean => action.type.startsWith('wb_');
const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const clamp = (value: number, low: number, high: number): number =>
  Math.min(Math.max(value, low), high);
const colour = (key: string, value: unknown): Fields =>
  typeof value === 'string' && HEX.test(value) ? { [key]: value } : {};

/** A learner-visible board string under the §5.5 text rules, trimmed; null when rejected. */
function boardString(value: unknown, min: number, max: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (text.length < min || text.length > max || FORBIDDEN_TEXT.test(text)) return null;
  return findInternalLeaks([text]).length === 0 ? text : null;
}

/** Defaults first, then the box is clamped inside the safe zone; null on a bad number. */
function box(x: unknown, y: unknown, width: unknown, height: unknown, fallback: [number, number]) {
  const w = width === undefined ? fallback[0] : width;
  const h = height === undefined ? fallback[1] : height;
  if (!finite(x) || !finite(y) || !finite(w) || !finite(h) || w <= 0 || h <= 0) return null;
  const boxWidth = Math.min(w, SAFE.right - SAFE.left);
  const boxHeight = Math.min(h, SAFE.bottom - SAFE.top);
  return {
    x: clamp(x, SAFE.left, SAFE.right - boxWidth),
    y: clamp(y, SAFE.top, SAFE.bottom - boxHeight),
    width: boxWidth,
    height: boxHeight,
  };
}

/** 2–6 rows of 1–4 cells, every row the same length, every cell 0–40 characters. */
function tableData(value: unknown): string[][] | null {
  if (!Array.isArray(value) || value.length < 2 || value.length > 6) return null;
  const width = Array.isArray(value[0]) ? value[0].length : 0;
  if (width < 1 || width > 4) return null;
  const rows: string[][] = [];
  for (const row of value) {
    if (!Array.isArray(row) || row.length !== width) return null;
    const cells = row.map((cell) => boardString(cell, 0, 40));
    if (cells.some((cell) => cell === null)) return null;
    rows.push(cells as string[]);
  }
  return rows;
}

/**
 * §5.5 TeX grammar: atoms (a digit run, one Latin letter, a balanced `( )`, `[ ]` or
 * `{ }` group, an allowlisted command), the operators `+ - = < > , . /`, at most one
 * `_` and one `^` per atom, `\frac{A}{B}`, `\sqrt{A}` and `\mathrm{…}`. Everything else
 * is rejected, Arabic letters included: the web board shows TeX left to right.
 */
export function isBoardTex(tex: string): boolean {
  if (tex.length === 0 || tex.length > 160 || /<[\s\S]*>/.test(tex)) return false;
  let i = 0;
  const skip = () => {
    while (tex[i] === ' ') i++;
  };
  const command = (): string | null => {
    const match = /^\\([A-Za-z]+|%)/.exec(tex.slice(i));
    if (!match) return null;
    i += match[0].length;
    return match[1]!;
  };
  const group = (close: string): boolean => {
    i++;
    return expression(close);
  };
  const braced = (): boolean => {
    skip();
    return tex[i] === '{' && group('}');
  };
  const atom = (): boolean => {
    const c = tex[i] ?? '';
    if (/[0-9]/.test(c)) {
      while (/[0-9]/.test(tex[i] ?? '')) i++;
      return true;
    }
    if (/[A-Za-z]/.test(c)) {
      i++;
      return true;
    }
    if (c === '(') return group(')');
    if (c === '[') return group(']');
    if (c === '{') return group('}');
    if (c !== '\\') return false;
    const name = command();
    if (name === null) return false;
    if (TEX_SYMBOLS.has(name)) return true;
    if (name === 'frac') return braced() && braced();
    if (name === 'sqrt') return braced();
    const mathrm = name === 'mathrm' ? /^\{[A-Za-z0-9]+\}/.exec(tex.slice(i)) : null;
    if (mathrm) i += mathrm[0].length;
    return mathrm !== null;
  };
  // One character, a `{}` group or a symbol command; `x^10` must be `x^{10}`.
  const scriptArgument = (): boolean => {
    skip();
    const c = tex[i] ?? '';
    if (c === '{') return group('}');
    if (c === '\\') return TEX_SYMBOLS.has(command() ?? '');
    if (!/[0-9A-Za-z]/.test(c)) return false;
    i++;
    return !(/[0-9]/.test(c) && /[0-9]/.test(tex[i] ?? ''));
  };
  const term = (): boolean => {
    if (!atom()) return false;
    const used = new Set<string>();
    for (;;) {
      skip();
      const c = tex[i] ?? '';
      if (c !== '_' && c !== '^') return true;
      if (used.has(c)) return false;
      used.add(c);
      i++;
      if (!scriptArgument()) return false;
    }
  };
  function expression(close: string | null): boolean {
    for (;;) {
      skip();
      if (i >= tex.length) return close === null;
      const c = tex[i]!;
      if (c === close) {
        i++;
        return true;
      }
      if (')]}'.includes(c)) return false;
      if ('+-=<>,./'.includes(c)) i++;
      else if (!term()) return false;
    }
  }
  return expression(null);
}

/** One allowed drawing rebuilt from allowlisted, checked fields (id and elementId later). */
function projectDrawing(action: Action): Fields | null {
  const p = action as unknown as Fields;
  if (action.type === 'wb_draw_text') {
    const content = boardString(p.content, 1, 120);
    const at = box(p.x, p.y, p.width, p.height, [400, 100]);
    if (content === null || !at) return null;
    const size = p.fontSize;
    const fontSize = Number.isInteger(size) && (size as number) >= 16 && (size as number) <= 32;
    return { content, ...at, fontSize: fontSize ? size : 24, ...colour('color', p.color) };
  }
  if (action.type === 'wb_draw_latex') {
    const latex = typeof p.latex === 'string' ? p.latex.trim() : '';
    const at = box(p.x, p.y, p.width, p.height, [400, 80]);
    if (!isBoardTex(latex) || findInternalLeaks([latex]).length > 0 || !at) return null;
    return { latex, ...at, ...colour('color', p.color) };
  }
  if (action.type === 'wb_draw_table') {
    const data = tableData(p.data);
    if (!data || (p.height !== undefined && !finite(p.height))) return null;
    const height = Math.max(finite(p.height) ? p.height : 0, data.length * 36);
    const at = box(p.x, p.y, p.width, height, [400, height]);
    return at ? { ...at, data } : null;
  }
  if (action.type === 'wb_draw_line') {
    const ends = [p.startX, p.startY, p.endX, p.endY];
    if (!ends.every(finite)) return null;
    const [startX, startY, endX, endY] = ends as number[];
    const given: unknown[] = Array.isArray(p.points) ? p.points : [];
    const points = LINE_POINTS.find((pair) => pair[0] === given[0] && pair[1] === given[1]);
    return {
      startX: clamp(startX!, SAFE.left, SAFE.right),
      startY: clamp(startY!, SAFE.top, SAFE.bottom),
      endX: clamp(endX!, SAFE.left, SAFE.right),
      endY: clamp(endY!, SAFE.top, SAFE.bottom),
      width: finite(p.width) ? clamp(p.width, 1, 4) : 2,
      style: p.style === 'dashed' ? 'dashed' : 'solid',
      points: [...(points ?? LINE_POINTS[0])],
      ...colour('color', p.color),
    };
  }
  if (action.type === 'wb_draw_shape') {
    // A point marker only: a circle 8–24 wide, width equal to height.
    const size = p.width;
    if (p.shape !== 'circle' || !finite(size) || size !== p.height || size < 8 || size > 24) {
      return null;
    }
    const at = box(p.x, p.y, size, size, [size, size]);
    return at ? { shape: 'circle', ...at, ...colour('fillColor', p.fillColor) } : null;
  }
  return null;
}

/**
 * GTP DG4-WP2 (g5.v16 profile only): the provisional part duration of progressive writing
 * (prep §2.1 T1, provisional 700 ms). A model `partMs` is ignored; the guard writes this.
 */
const FORMATION_PART_MS = 700;
const FORMATION_TYPES: ReadonlySet<string> = new Set(['wb_draw_text', 'wb_draw_latex']);
const withoutSpace = (text: string): string => text.replace(/\s+/g, '');

/**
 * GTP DG4-WP2 §2.2: a drawing's `formation`, checked against its projected final value.
 * Formation is presentational: a violation drops the field only (the drawing stays) and
 * returns its code for the log; it is never a strip finding.
 */
function checkedFormation(
  type: string,
  given: unknown,
  fields: Fields,
): { formation?: { parts: string[]; partMs: number }; code?: string } {
  if (given === undefined) return {};
  if (!FORMATION_TYPES.has(type)) return { code: 'WB_FORMATION_TYPE' };
  const raw = (given as { parts?: unknown } | null)?.parts;
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > 6) {
    return { code: 'WB_FORMATION_CAP' };
  }
  const parts = raw.map((part) => (typeof part === 'string' ? part.trim() : ''));
  if (parts.some((part) => part.length === 0)) return { code: 'WB_FORMATION_CAP' };
  const whole = type === 'wb_draw_latex' ? (fields.latex as string) : (fields.content as string);
  if (withoutSpace(parts.join('')) !== withoutSpace(whole)) {
    return { code: 'WB_FORMATION_MISMATCH' };
  }
  for (let k = 1; k <= parts.length; k++) {
    const prefix = parts.slice(0, k).join(' ');
    // A latex prefix passes the TeX grammar only: `y =` is unfinished on purpose (V1b is
    // never applied to a prefix). A text prefix passes the board text rules. The grammar is
    // the g5.v16 one (a superset): only that profile reads a formation.
    const ok =
      type === 'wb_draw_latex'
        ? isBoardTexV16(prefix) && findInternalLeaks([prefix]).length === 0
        : boardString(prefix, 1, 120) !== null;
    if (!ok) return { code: 'WB_FORMATION_PREFIX' };
  }
  return { formation: { parts, partMs: FORMATION_PART_MS } };
}

/**
 * Why the g5.v16 guard refused one board operation (owner, 7 Dec 2026): the strip `code`
 * as before, plus the exact sub-rule and one short English sentence. Evidence only: the
 * text goes to `onBoardFindings` details, never to a log line.
 */
interface Refusal {
  code: string;
  rule: string;
  reason: string;
}
type Projected = { fields: Fields } | { refusal: Refusal };
const refuse = (
  rule: string,
  reason: string,
  code: string = 'WB_GUARD_PROJECTION',
): { refusal: Refusal } => ({ refusal: { code, rule, reason } });

/** What {@link FORBIDDEN_TEXT} found, in words. */
function describeForbiddenText(text: string): string {
  if (/[\u0000-\u001f\u007f-\u009f]/.test(text)) {
    return 'The text holds a control character (a tab, a line break or an eaten backslash).';
  }
  if (text.includes('\\')) return 'The text holds a backslash; TeX belongs in wb_draw_latex.';
  if (text.includes('$')) return 'The text holds a `$`.';
  if (text.includes('&')) return 'The text holds an `&`.';
  if (/\^\{|_\{/.test(text)) return 'The text holds a TeX script (`^{` or `_{`).';
  if (text.includes('://')) return 'The text holds a link.';
  if (/[﴾﴿]/.test(text)) return 'The text holds a Quran verse bracket.';
  return 'The text holds an HTML-like `<…>` span.';
}

/** Why {@link boardString} refuses a value; null when it accepts it. */
function textRefusal(value: unknown, min: number, max: number): Refusal | null {
  if (typeof value !== 'string') {
    return refuse('text.missing', 'The text is missing or is not a string.').refusal;
  }
  const text = value.trim();
  if (text.length < min) return refuse('text.empty', 'The text is empty.').refusal;
  if (text.length > max) {
    return refuse('text.length', `The text is ${text.length} characters; the limit is ${max}.`)
      .refusal;
  }
  if (FORBIDDEN_TEXT.test(text))
    return refuse('text.forbidden', describeForbiddenText(text)).refusal;
  if (findInternalLeaks([text]).length > 0) {
    return refuse('text.internal-leak', 'The text reads out an internal identifier.').refusal;
  }
  return null;
}

/** Why the g5.v16 grammar refuses a formula; null when it accepts it. */
function texRefusal(value: unknown): Refusal | null {
  if (typeof value !== 'string') {
    return refuse('latex.missing', 'The formula is missing or is not a string.').refusal;
  }
  // A backslash eaten by JSON leaves a control character and the rest of the word: at an
  // end the trim below would hide it and the rest would read as plain letters.
  if (hasEatenTexCommand(value)) {
    return refuse('latex.grammar', 'A backslash command lost its backslash (a JSON escape).')
      .refusal;
  }
  const tex = value.trim();
  if (tex.length === 0) return refuse('latex.empty', 'The formula is empty.').refusal;
  if (tex.length > 160) {
    return refuse('latex.length', `The formula is ${tex.length} characters; the limit is 160.`)
      .refusal;
  }
  if (!isBoardTexV16(tex)) return refuse('latex.grammar', describeBoardTexProblemV16(tex)).refusal;
  if (findInternalLeaks([tex]).length > 0) {
    return refuse('latex.internal-leak', 'The formula reads out an internal identifier.').refusal;
  }
  return null;
}

/** Why {@link box} and {@link boxV16} refuse their numbers; null when they accept them. */
function boxRefusal(
  p: Fields,
  keys: readonly string[] = ['x', 'y', 'width', 'height'],
): Refusal | null {
  for (const key of keys) {
    const value = p[key];
    const optional = key === 'width' || key === 'height';
    if (optional && value === undefined) continue;
    if (!finite(value) || (optional && value <= 0)) {
      return refuse(
        'box.coordinates',
        value === undefined
          ? `The drawing has no "${key}".`
          : `The drawing's "${key}" is not a usable number.`,
      ).refusal;
    }
  }
  return null;
}

/**
 * The sub-rule a standard drawing breaks, replayed in the order of {@link projectDrawing},
 * which {@link projectDrawingV16} keeps.
 */
function diagnoseDrawing(type: string, p: Fields): Refusal {
  const unknown = refuse(
    'projection.unknown',
    'The drawing did not pass the board checks.',
  ).refusal;
  if (type === 'wb_draw_text') return textRefusal(p.content, 1, 120) ?? boxRefusal(p) ?? unknown;
  if (type === 'wb_draw_latex') return texRefusal(p.latex) ?? boxRefusal(p) ?? unknown;
  if (type === 'wb_draw_table') {
    const data = p.data;
    if (!Array.isArray(data) || data.length < 2 || data.length > 6) {
      return refuse('table.shape', 'A table needs 2–6 rows.').refusal;
    }
    const width = Array.isArray(data[0]) ? data[0].length : 0;
    if (width < 1 || width > 4) return refuse('table.shape', 'A table needs 1–4 columns.').refusal;
    for (const [r, row] of data.entries()) {
      if (!Array.isArray(row) || row.length !== width) {
        return refuse('table.shape', `Row ${r + 1} does not have ${width} cells.`).refusal;
      }
      const c = row.findIndex((cell) => boardString(cell, 0, 40) === null);
      if (c !== -1) {
        const why = textRefusal(row[c], 0, 40);
        return refuse(
          'table.cell',
          `Cell ${r + 1}×${c + 1} is not a short plain string. ${why?.reason ?? ''}`.trim(),
        ).refusal;
      }
    }
    return boxRefusal(p) ?? unknown;
  }
  if (type === 'wb_draw_line') {
    return refuse('line.endpoints', 'A line needs four finite numbers: startX, startY, endX, endY.')
      .refusal;
  }
  if (type === 'wb_draw_shape') {
    const size = p.width;
    if (p.shape !== 'circle' || !finite(size) || size !== p.height || size < 8 || size > 24) {
      return refuse(
        'shape.kind',
        'The only board shape is a point marker: a circle 8–24 wide with width equal to height.',
      ).refusal;
    }
    return boxRefusal(p) ?? unknown;
  }
  return refuse('type.unsupported', `"${type.slice(0, 32)}" is not a lecture board drawing.`)
    .refusal;
}

/**
 * GTP DG4-L6 T1 (prep §3.2): an element-bound connector. `from`/`to` are phase-local names
 * (resolved to minted ids later); the endpoints are computed from the final boxes, so the
 * model's coordinates are not read. A bad relation or label fails the projection.
 */
function projectConnector(p: Fields): Projected {
  const from = typeof p.from === 'string' ? p.from.trim() : '';
  const to = typeof p.to === 'string' ? p.to.trim() : '';
  if (!from || !to) {
    return refuse('connector.endpoints', 'A connector needs both a "from" and a "to" name.');
  }
  if (from === to) {
    return refuse('connector.self', 'A connector joins a drawing to itself.', 'WB_CONNECTOR_SELF');
  }
  const relation = p.relation;
  if (
    relation !== undefined &&
    !(BOARD_CONNECTOR_RELATIONS as readonly unknown[]).includes(relation)
  ) {
    return refuse('connector.relation', 'The connector relation is not one of the four known.');
  }
  const label = p.label === undefined ? undefined : boardString(p.label, 1, 40);
  if (label === null) {
    const why = textRefusal(p.label, 1, 40);
    return refuse('connector.label', `The connector label is refused. ${why?.reason ?? ''}`.trim());
  }
  const given: unknown[] = Array.isArray(p.points) ? p.points : [];
  const points = LINE_POINTS.find((pair) => pair[0] === given[0] && pair[1] === given[1]);
  return {
    fields: {
      from,
      to,
      ...(relation !== undefined ? { relation } : {}),
      ...(label !== undefined ? { label } : {}),
      width: finite(p.width) ? clamp(p.width, 1, 4) : 2,
      style: p.style === 'dashed' ? 'dashed' : 'solid',
      points: [...(points ?? LINE_POINTS[1])],
      ...colour('color', p.color),
    },
  };
}

/**
 * GTP DG4-L6 T4 (prep §3.5): the region boxes. A region places nothing (expandable
 * whiteboard plan v1.4 §4.4.2): a known one is recorded on its drawing, and its top-left
 * corner is the default position of a text, a formula or a table written without one.
 */
type Bounds = { left: number; top: number; right: number; bottom: number };
const REGION_BOXES: Readonly<Record<string, Bounds>> = {
  reference: { left: 20, top: 20, right: 980, bottom: 100 },
  work: { left: 40, top: 110, right: 480, bottom: 542 },
  graph: { left: 520, top: 110, right: 960, bottom: 542 },
  compare_right: { left: 510, top: 110, right: 960, bottom: 542 },
  compare_left: { left: 40, top: 110, right: 490, bottom: 542 },
};
/** A region's box, for one of the five regions only (an own key, never an Object member). */
const regionOf = (fields: Fields | undefined): Bounds | undefined =>
  typeof fields?.region === 'string' && Object.hasOwn(REGION_BOXES, fields.region)
    ? REGION_BOXES[fields.region]
    : undefined;

/**
 * V3's coordinate label (`(1، 11)`): a graph label. The label rule of the group layout reads
 * it (expandable whiteboard plan v1.4 §4.4.1): a coordinate pair is label-class content,
 * whatever its length.
 */
const COORDINATE_LABEL = /^\(\s*-?\d+(?:\.\d+)?\s*[،,]\s*-?\d+(?:\.\d+)?\s*\)$/;
const isCoordinateLabel = (content: unknown): boolean =>
  typeof content === 'string' &&
  COORDINATE_LABEL.test(
    content.replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660)).trim(),
  );

const TRANSFORM_KINDS: readonly unknown[] = [
  'equivalence',
  'approximation',
  'representation',
  'geometric',
];

/**
 * GTP DG4-L6 T3 (prep §3.4): a `wb_transform` rebuilt from checked fields. Its target name
 * is resolved later; whether the result fits the target and the kind (equivalence,
 * tolerance, target kind) is the validation screen's (`board-math` `checkTransform`).
 */
function projectTransform(p: Fields): Projected {
  const elementId = typeof p.elementId === 'string' ? p.elementId.trim() : '';
  if (!elementId) return refuse('transform.target', 'A transform needs the name of its drawing.');
  if (!TRANSFORM_KINDS.includes(p.kind)) {
    return refuse('transform.kind', 'The transform kind is not one of the four known.');
  }
  if (p.kind === 'geometric') {
    const dx = p.dx === undefined ? 0 : p.dx;
    const dy = p.dy === undefined ? 0 : p.dy;
    // `|dx| ≤ 960` is a field limit. `dy` has none: the board has no bottom (expandable
    // whiteboard plan v1.4 §4.2), and where the move ends belongs to its group's bounds.
    if (!finite(dx) || !finite(dy) || Math.abs(dx) > 960) {
      return refuse('transform.geometry', 'The move is not a finite distance inside the board.');
    }
    return { fields: { elementId, kind: p.kind, dx, dy } };
  }
  if (typeof p.latex === 'string' && p.content === undefined) {
    const why = texRefusal(p.latex);
    return why ? { refusal: why } : { fields: { elementId, kind: p.kind, latex: p.latex.trim() } };
  }
  if (p.latex !== undefined) {
    return refuse('transform.result', 'A transform result is one formula or one text, not both.');
  }
  const content = boardString(p.content, 1, 120);
  return content === null
    ? {
        refusal:
          textRefusal(p.content, 1, 120) ??
          refuse('transform.result', 'The transform result is refused.').refusal,
      }
    : { fields: { elementId, kind: p.kind, content } };
}

/**
 * GTP V1.1 P6 (RN-55, g5.v16 profile only): preserve a model-authored quoted-words
 * `anchor` (`{ text }`) on board operations so the Teaching Engine's E3 cue-placement
 * screen can split narration at the intended phrase before TTS.
 */
function checkedBoardAnchor(value: unknown): { text: string } | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const text = (value as { text?: unknown }).text;
  if (typeof text !== 'string') return undefined;
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 160) return undefined;
  return { text: trimmed };
}

const isConnector = (type: string, p: Fields): boolean =>
  type === 'wb_draw_line' && (p.from !== undefined || p.to !== undefined);
const isStandardDrawing = (type: string, p: Fields): boolean =>
  type !== 'wb_transform' && type !== 'wb_delete' && type !== 'wb_refer' && !isConnector(type, p);

/**
 * The names a `wb_refer` was written with (expandable whiteboard plan v1.4 §4.3): its
 * `elementIds`, then its single `elementId`, each once and in that order. A string is
 * trimmed, as the name of a transform or a delete is, and a blank one is no entry. Any
 * other value that is not a name stays in the list: it is refused where the names are
 * resolved.
 */
function referNames(p: Fields): unknown[] {
  const list = Array.isArray(p.elementIds)
    ? p.elementIds
    : p.elementIds === undefined
      ? []
      : [p.elementIds];
  const names: unknown[] = [];
  for (const written of [...list, ...(p.elementId === undefined ? [] : [p.elementId])]) {
    const name: unknown = typeof written === 'string' ? written.trim() : written;
    // A blank string names nothing: it is not an entry of the list.
    if (name !== '' && !names.includes(name)) names.push(name);
  }
  return names;
}

/**
 * The g5.v16 projection of a position (expandable whiteboard plan v1.4 §4.2, §4.4.2 guard
 * stage 2): the defaults and the refusals of {@link box}, then the box exactly where the
 * Writer wrote it. `x` and `y` are not clamped and the height has no limit; the width of
 * one box stays at most 960, a field limit. Null on a bad number.
 */
function boxV16(
  x: unknown,
  y: unknown,
  width: unknown,
  height: unknown,
  fallback: [number, number],
) {
  const w = width === undefined ? fallback[0] : width;
  const h = height === undefined ? fallback[1] : height;
  if (!finite(x) || !finite(y) || !finite(w) || !finite(h) || w <= 0 || h <= 0) return null;
  return { x, y, width: Math.min(w, SAFE.right - SAFE.left), height: h };
}

/**
 * One standard drawing of the g5.v16 profile (a text, a table, a straight line or a point
 * marker; a formula is projected in {@link projectOperationV16}), rebuilt from the same
 * allowlisted, checked fields as {@link projectDrawing} and in its order, with the position
 * kept as written: a box through {@link boxV16}, a line's four ends with no clamp.
 */
function projectDrawingV16(type: string, p: Fields): Fields | null {
  if (type === 'wb_draw_text') {
    const content = boardString(p.content, 1, 120);
    const at = boxV16(p.x, p.y, p.width, p.height, [400, 100]);
    if (content === null || !at) return null;
    const size = p.fontSize;
    const fontSize = Number.isInteger(size) && (size as number) >= 16 && (size as number) <= 32;
    return { content, ...at, fontSize: fontSize ? size : 24, ...colour('color', p.color) };
  }
  if (type === 'wb_draw_table') {
    const data = tableData(p.data);
    if (!data || (p.height !== undefined && !finite(p.height))) return null;
    const height = Math.max(finite(p.height) ? p.height : 0, data.length * 36);
    const at = boxV16(p.x, p.y, p.width, height, [400, height]);
    return at ? { ...at, data } : null;
  }
  if (type === 'wb_draw_line') {
    const ends = [p.startX, p.startY, p.endX, p.endY];
    if (!ends.every(finite)) return null;
    const [startX, startY, endX, endY] = ends as number[];
    const given: unknown[] = Array.isArray(p.points) ? p.points : [];
    const points = LINE_POINTS.find((pair) => pair[0] === given[0] && pair[1] === given[1]);
    return {
      startX,
      startY,
      endX,
      endY,
      width: finite(p.width) ? clamp(p.width, 1, 4) : 2,
      style: p.style === 'dashed' ? 'dashed' : 'solid',
      points: [...(points ?? LINE_POINTS[0])],
      ...colour('color', p.color),
    };
  }
  if (type === 'wb_draw_shape') {
    // A point marker only: a circle 8–24 wide, width equal to height.
    const size = p.width;
    if (p.shape !== 'circle' || !finite(size) || size !== p.height || size < 8 || size > 24) {
      return null;
    }
    const at = boxV16(p.x, p.y, size, size, [size, size]);
    return at ? { shape: 'circle', ...at, ...colour('fillColor', p.fillColor) } : null;
  }
  return null;
}

/**
 * GTP DG4-L5/L6: the g5.v16 projection of one operation from its params: a connector, a
 * transform, an owned erase, a teaching-target reference, a formula under the g5.v16
 * grammar (a superset of the default one), or one of the other standard drawings. A
 * position is kept as written ({@link boxV16}). Pure; a refusal names its sub-rule.
 */
function projectOperationV16(type: string, p: Fields): Projected {
  if (type === 'wb_refer') {
    // §4.3: `elementId` is normalised to `elementIds`, and no other field is rebuilt. The
    // names are resolved later, against the board at the reference's own position.
    const names = referNames(p);
    return names.length > 0
      ? { fields: { elementIds: names } }
      : refuse(
          'refer.missing',
          'A reference needs the name of at least one drawing.',
          'WB_REF_UNKNOWN',
        );
  }
  if (isConnector(type, p)) return projectConnector(p);
  if (type === 'wb_transform') return projectTransform(p);
  if (type === 'wb_delete') {
    // T5 (prep §3.6): an owned erase; its name is resolved to an earlier kept drawing.
    return typeof p.elementId === 'string' && p.elementId.trim()
      ? { fields: { elementId: p.elementId.trim() } }
      : refuse('delete.target', 'A delete needs the name of its drawing.');
  }
  if (type === 'wb_draw_latex') {
    const latex = typeof p.latex === 'string' ? p.latex.trim() : '';
    const at = boxV16(p.x, p.y, p.width, p.height, [400, 80]);
    const eaten = typeof p.latex === 'string' && hasEatenTexCommand(p.latex);
    return !eaten && isBoardTexV16(latex) && findInternalLeaks([latex]).length === 0 && at
      ? { fields: { latex, ...at, ...colour('color', p.color) } }
      : { refusal: diagnoseDrawing(type, p) };
  }
  const fields = projectDrawingV16(type, p);
  return fields ? { fields } : { refusal: diagnoseDrawing(type, p) };
}

/**
 * A board text made safe without touching its words: tabs and line breaks become one
 * space, and `$` math delimiters are dropped (a wrapping pair around something that reads
 * as math, or one stray `$` at an end that is not beside a digit). Null when nothing safe
 * changes it, or when it holds a backslash command eaten by JSON (that is TeX, not text).
 */
function tidyBoardText(value: unknown): string | null {
  if (typeof value !== 'string' || hasEatenTexCommand(value)) return null;
  let text = value.replace(/[\t\n\r]+/g, ' ');
  const dollars = text.match(/\$/g)?.length ?? 0;
  const pair = dollars === 2 ? /\$([^$]*)\$/.exec(text) : null;
  if (pair && /[=A-Za-z]/.test(pair[1]!)) text = text.replace(/\$/g, '');
  else if (dollars === 1 && /^\s*\$(?!\s*\d)|(?<!\d\s*)\$\s*$/.test(text)) {
    text = text.replace('$', '');
  }
  text = text.replace(/ {2,}/g, ' ').trim();
  return text === value.trim() ? null : text;
}

const numberFromString = (value: unknown): unknown =>
  typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))
    ? Number(value)
    : value;
const PLACED_BY_DEFAULT: ReadonlySet<string> = new Set([
  'wb_draw_text',
  'wb_draw_latex',
  'wb_draw_table',
]);

/**
 * Owner, 7 Dec 2026 (correction before removal): the meaning-preserving repair of the
 * params that broke `rule`, or null when there is none. Never academic content: a formula
 * is only re-spelled into the grammar, a table number becomes its own digits as a string,
 * a text keeps every word, and a missing position takes the region's top-left corner (or
 * the next free row of its half) for the layout step to space.
 */
function correctOperationV16(
  type: string,
  p: Fields,
  rule: string,
  freeRow: (x: number) => number,
): { params: Fields; rules: string[] } | null {
  const next: Fields = { ...p };
  const rules: string[] = [];
  if (rule.startsWith('latex.')) {
    if (typeof p.latex !== 'string') return null;
    const normal = normalizeBoardTexV16(p.latex);
    if (normal.rules.length === 0) return null;
    next.latex = normal.tex;
    rules.push(...normal.rules);
    // The formation parts are re-spelled the same way, or they would no longer join to
    // the corrected line.
    const formation = p.formation as { parts?: unknown } | null | undefined;
    if (formation && Array.isArray(formation.parts)) {
      next.formation = {
        ...formation,
        parts: formation.parts.map((part) =>
          typeof part === 'string' ? normalizeBoardTexV16(part).tex : part,
        ),
      };
    }
  } else if (rule.startsWith('text.') || rule === 'connector.label') {
    const key = rule === 'connector.label' ? 'label' : 'content';
    const tidy = tidyBoardText(p[key]);
    if (tidy === null) return null;
    next[key] = tidy;
    rules.push('text.whitespace-and-delimiters');
  } else if (rule === 'table.cell' && Array.isArray(p.data)) {
    next.data = p.data.map((row: unknown) =>
      Array.isArray(row)
        ? row.map((cell: unknown) => {
            if (typeof cell === 'number' && Number.isFinite(cell)) return String(cell);
            if (cell === null) return '';
            return (boardString(cell, 0, 40) === null ? tidyBoardText(cell) : null) ?? cell;
          })
        : row,
    );
    if (JSON.stringify(next.data) === JSON.stringify(p.data)) return null;
    rules.push('table.cell-to-string');
  } else if (rule === 'box.coordinates' || rule === 'line.endpoints') {
    for (const key of ['x', 'y', 'width', 'height', 'startX', 'startY', 'endX', 'endY']) {
      const value = numberFromString(next[key]);
      if (value !== next[key]) {
        next[key] = value;
        if (!rules.includes('box.numeric-string')) rules.push('box.numeric-string');
      }
    }
    if (PLACED_BY_DEFAULT.has(type)) {
      for (const key of ['width', 'height']) {
        const value = next[key];
        if (value !== undefined && !(finite(value) && value > 0)) {
          delete next[key];
          if (!rules.includes('box.size-default')) rules.push('box.size-default');
        }
      }
      if (!finite(next.x) || !finite(next.y)) {
        const bounds = regionOf(next);
        const x = finite(next.x) ? next.x : (bounds?.left ?? 60);
        next.y = finite(next.y) ? next.y : (bounds?.top ?? freeRow(x));
        next.x = x;
        rules.push(bounds ? 'box.region-default' : 'box.next-free-row');
      }
    }
  }
  return rules.length > 0 ? { params: next, rules } : null;
}

/**
 * One operation projected, corrected where a repair exists, and projected again
 * (detect → correct → revalidate). `fixes` holds each sub-rule that was broken and repaired.
 */
function projectCorrectedV16(
  type: string,
  model: Fields,
  freeRow: (x: number) => number,
): { fields: Fields; params: Fields; fixes: Refusal[] } | { refusal: Refusal } {
  let params = model;
  const fixes: Refusal[] = [];
  for (let round = 0; round < 5; round++) {
    const projected = projectOperationV16(type, params);
    if ('fields' in projected) return { fields: projected.fields, params, fixes };
    const { refusal } = projected;
    const fix = round < 4 ? correctOperationV16(type, params, refusal.rule, freeRow) : null;
    if (!fix) return { refusal };
    fixes.push({ ...refusal, reason: `${refusal.reason} Corrected by: ${fix.rules.join(', ')}.` });
    params = fix.params;
  }
  return refuse('projection.unknown', 'The drawing did not pass the board checks.');
}

/** A projected drawing's box (a line's is its bounding box). */
function boxOf(fields: Fields): BoardBox {
  if (fields.startX !== undefined) {
    const xs = [fields.startX as number, fields.endX as number];
    const ys = [fields.startY as number, fields.endY as number];
    return {
      x: Math.min(...xs),
      y: Math.min(...ys),
      width: Math.max(Math.max(...xs) - Math.min(...xs), 1),
      height: Math.max(Math.max(...ys) - Math.min(...ys), 1),
    };
  }
  return {
    x: fields.x as number,
    y: fields.y as number,
    width: fields.width as number,
    height: fields.height as number,
  };
}

/** The window the shared fold is given here. Only the camera view reads it. */
const FOLD_WINDOW = { height: BOARD_BASE.height } as const;
/**
 * A drawing's id while names are resolved: its place in the action list, in the form of a
 * stored id, so the shared fold reads it as the player reads a minted one (a connector with
 * such an id owns its label). The stored ids are minted once the kept drawings are known.
 */
const provisionalId = (index: number): string => `wb_${index + 1}`;

/** The names of one `wb_refer`, resolved: the drawings it keeps, and why each other name went. */
interface ReferenceResolution {
  kept: number[];
  refused: Refusal[];
}

/**
 * GTP DG4-L6 §3.1: phase-local references. A kept drawing whose model `elementId` is a
 * board name registers it; a name used twice keeps its FIRST declaration (the second
 * drawing stays, unnamed: `duplicates`). A connector's `from`/`to`, a delete's or
 * transform's `elementId` and each name of a `wb_refer` must name a drawing EARLIER in the
 * list, in an earlier step or earlier in the same step, that is still on the board. A delete
 * may not remove a drawing of the last step (`WB_DELETE_FINAL`).
 *
 * Expandable whiteboard (plan v1.4 §4.3, §4.7): "still on the board" is read from the one
 * state fold the player uses (`applyBoardEvent`, `@openmaic/dsl`), walked over the kept
 * operations in stored order. Each name is checked against the board at its operation's own
 * position, before that operation lands. A delete therefore also takes the connectors bound
 * to the erased drawing, transitively, and a later name of one of them is refused
 * (`WB_REF_DELETED`). The name rules pick the drawing and the code; the fold decides only
 * whether that drawing is on the board.
 *
 * Owner, 7 Dec 2026: a reference that does not resolve drops only the operation that made
 * it (`drops`), and so does a reference to a drawing that was itself dropped (`goneNames`,
 * rule `ref.dropped-target`). A `wb_refer` is not in `drops`: `references` holds what each
 * one keeps, and the caller removes one that keeps nothing. Pure: `targets` and `kept` hold
 * the resolved action indices and nothing is rewritten here.
 */
function resolveBoardRefsV16(
  actions: readonly Action[],
  order: readonly number[],
  lastStep: ReadonlySet<number>,
  rebuilt: ReadonlyMap<number, Fields>,
  goneNames: ReadonlySet<string>,
): {
  drops: [number, Refusal][];
  targets: Map<number, number[]>;
  duplicates: number[];
  references: Map<number, ReferenceResolution>;
} {
  const nameOf = (index: number): string | null => {
    const name = (actions[index] as unknown as Fields).elementId;
    return actions[index]!.type.startsWith('wb_draw_') &&
      typeof name === 'string' &&
      BOARD_NAME.test(name)
      ? name
      : null;
  };
  const declared = new Map<string, number>();
  const duplicates: number[] = [];
  for (const index of order) {
    const name = nameOf(index);
    if (name === null) continue;
    if (declared.has(name)) duplicates.push(index);
    else declared.set(name, index);
  }
  const gone = new Set(goneNames);
  /** The board at the current position, as the player has it there. */
  let board: BoardState = emptyBoardState();
  const land = (index: number, operation: Fields): void => {
    board = applyBoardEvent(board, {
      type: 'land',
      index,
      action: operation,
      window: FOLD_WINDOW,
    });
  };
  /** The drawings an authored delete named; any other drawing that left went with one of them. */
  const erased = new Set<number>();
  const resolve = (name: unknown, at: number): number | Refusal => {
    const shown = typeof name === 'string' ? name.slice(0, 32) : '';
    if (typeof name === 'string' && gone.has(name)) {
      return refuse(
        'ref.dropped-target',
        `The drawing named "${shown}" was dropped, so this action has nothing to act on.`,
        'WB_REF_UNKNOWN',
      ).refusal;
    }
    if (typeof name !== 'string' || !declared.has(name)) {
      return refuse('ref.unknown', `No drawing on the board is named "${shown}".`, 'WB_REF_UNKNOWN')
        .refusal;
    }
    const target = declared.get(name)!;
    if (target >= at) {
      return refuse(
        'ref.forward',
        `The drawing named "${shown}" is drawn later than this action.`,
        'WB_REF_FORWARD',
      ).refusal;
    }
    if (!board.live.has(provisionalId(target))) {
      return refuse(
        'ref.deleted',
        erased.has(target)
          ? `The drawing named "${shown}" was already erased.`
          : `The drawing named "${shown}" left the board with a drawing that was erased.`,
        'WB_REF_DELETED',
      ).refusal;
    }
    return target;
  };
  const drops: [number, Refusal][] = [];
  const targets = new Map<number, number[]>();
  const references = new Map<number, ReferenceResolution>();
  const fail = (index: number, refusal: Refusal) => {
    drops.push([index, refusal]);
    // A named connector that goes takes its name with it.
    const own = nameOf(index);
    if (own !== null && declared.get(own) === index) {
      declared.delete(own);
      gone.add(own);
    }
  };
  for (const index of order) {
    const fields = rebuilt.get(index)!;
    const type: string = actions[index]!.type;
    if (type === 'wb_refer') {
      // Each name on its own; a reference changes nothing on the board, so nothing lands.
      const reference: ReferenceResolution = { kept: [], refused: [] };
      for (const name of fields.elementIds as unknown[]) {
        const target = resolve(name, index);
        if (typeof target !== 'number') reference.refused.push(target);
        else if (!reference.kept.includes(target)) reference.kept.push(target);
      }
      references.set(index, reference);
    } else if (type === 'wb_draw_line' && fields.from !== undefined) {
      const ends = [resolve(fields.from, index), resolve(fields.to, index)];
      const bad = ends.find((end): end is Refusal => typeof end !== 'number');
      if (bad) {
        fail(index, bad);
        continue;
      }
      const [from, to] = ends as number[];
      targets.set(index, [from!, to!]);
      land(index, {
        ...fields,
        type,
        elementId: provisionalId(index),
        from: provisionalId(from!),
        to: provisionalId(to!),
      });
    } else if (type === 'wb_delete' || type === 'wb_transform') {
      const target = resolve(fields.elementId, index);
      if (typeof target !== 'number') {
        fail(index, target);
      } else if (type === 'wb_delete' && lastStep.has(target)) {
        fail(
          index,
          refuse(
            'delete.final-step',
            'A drawing of the last step is the result on the board and is never erased.',
            'WB_DELETE_FINAL',
          ).refusal,
        );
      } else {
        if (type === 'wb_delete') erased.add(target);
        targets.set(index, [target]);
        land(index, { ...fields, type, elementId: provisionalId(target) });
      }
    } else {
      land(index, { ...fields, type, elementId: provisionalId(index) });
    }
  }
  return { drops, targets, duplicates, references };
}

/**
 * GTP DG4-L6 T1: each connector's endpoints from the boxes of its two targets. Derived
 * geometry: the ends are written as the shared route gives them, with no clamp (expandable
 * whiteboard plan v1.4 §4.4.2).
 */
function placeConnectors(
  order: readonly number[],
  rebuilt: Map<number, Fields>,
  ids: Map<string, number>,
) {
  for (const index of order) {
    const fields = rebuilt.get(index)!;
    if (fields.from === undefined) continue;
    const from = rebuilt.get(ids.get(fields.from as string)!)!;
    const to = rebuilt.get(ids.get(fields.to as string)!)!;
    const segment = boardConnectorEndpoints(boxOf(from), boxOf(to));
    fields.startX = segment.startX;
    fields.startY = segment.startY;
    fields.endX = segment.endX;
    fields.endY = segment.endY;
  }
}

/**
 * Owner, 22 Nov 2026 (formulas written one under another touched on the board): a text or
 * formula line that overlaps an earlier one in the same column starts at least `LINE_GAP`
 * below it. Lines side by side, lines and circles are never moved.
 */
const LINE_GAP = 80;
function spaceStackedLines(
  order: readonly number[],
  fieldsAt: (index: number) => Fields | undefined,
) {
  const placed: Fields[] = [];
  for (const index of order) {
    const line = fieldsAt(index);
    if (!line || (line.content === undefined && line.latex === undefined)) continue;
    // A `wb_transform` carries its result text but no box of its own: it is not a line.
    if (!finite(line.y) || !finite(line.height)) continue;
    for (let moved = true, guard = 0; moved && guard < placed.length + 1; guard++) {
      moved = false;
      for (const above of placed) {
        const sideBySide =
          (line.x as number) >= (above.x as number) + (above.width as number) ||
          (above.x as number) >= (line.x as number) + (line.width as number);
        const lineY = line.y as number;
        const aboveY = above.y as number;
        if (!sideBySide && lineY >= aboveY - LINE_GAP / 2 && lineY < aboveY + LINE_GAP) {
          line.y = aboveY + LINE_GAP;
          moved = true;
        }
      }
    }
    line.y = Math.min(line.y as number, SAFE.bottom - (line.height as number));
    placed.push(line);
  }
}

/**
 * Owner, 22 Nov 2026 (the rise arrow was drawn on top of the y-axis and could not be
 * seen): a straight line that lies along an earlier one (both vertical or both
 * horizontal, within 3 of each other, overlapping) moves `LINE_SHIFT` beside it, a
 * vertical line to the right and a horizontal line upwards.
 */
const LINE_SHIFT = 10;
function shiftOverlappingLines(
  order: readonly number[],
  fieldsAt: (index: number) => Fields | undefined,
) {
  const n = (fields: Fields, key: string) => fields[key] as number;
  const vertical = (f: Fields) => Math.abs(n(f, 'startX') - n(f, 'endX')) <= 2;
  const horizontal = (f: Fields) => Math.abs(n(f, 'startY') - n(f, 'endY')) <= 2;
  const overlaps = (a0: number, a1: number, b0: number, b1: number) =>
    Math.min(Math.max(a0, a1), Math.max(b0, b1)) > Math.max(Math.min(a0, a1), Math.min(b0, b1));
  const drawn: Fields[] = [];
  for (const index of order) {
    const line = fieldsAt(index);
    if (!line || line.startX === undefined) continue;
    for (const earlier of drawn) {
      if (
        vertical(line) &&
        vertical(earlier) &&
        Math.abs(n(line, 'startX') - n(earlier, 'startX')) <= 3 &&
        overlaps(n(line, 'startY'), n(line, 'endY'), n(earlier, 'startY'), n(earlier, 'endY'))
      ) {
        const x = Math.min(n(line, 'startX') + LINE_SHIFT, SAFE.right);
        line.startX = x;
        line.endX = x;
      } else if (
        horizontal(line) &&
        horizontal(earlier) &&
        Math.abs(n(line, 'startY') - n(earlier, 'startY')) <= 3 &&
        overlaps(n(line, 'startX'), n(line, 'endX'), n(earlier, 'startX'), n(earlier, 'endX'))
      ) {
        const y = Math.max(n(line, 'startY') - LINE_SHIFT, SAFE.top);
        line.startY = y;
        line.endY = y;
      }
    }
    drawn.push(line);
  }
}

/**
 * §5.4 step 9: 0 or 1 phase; `open < (drawing | speech)… < clear < close` with nothing
 * else inside; every `wb_*` inside that interval; at most 6 steps and 12 drawings; no
 * phase after a `play_video`; board ids unique across the scene. Returns issue codes.
 *
 * The g5.v16 profile has no count cap (expandable whiteboard plan v1.4 §4.2): the check
 * never returns `WB_PHASE_CAP` for it. Without the profile the caps stand.
 */
export function checkLectureBoardPhase(
  actions: readonly Action[],
  options: { profile?: 'g5.v16' } = {},
): string[] {
  // GTP DG4-L6 (prep §3.1): on the g5.v16 profile a `wb_delete` / `wb_transform` is a
  // step operation like a drawing, and so is a `wb_refer` (expandable whiteboard plan v1.4
  // §4.3); without the profile the rule is unchanged and each of them is a foreign action.
  const DRAWINGS = options.profile === 'g5.v16' ? V16_OPERATIONS : DEFAULT_DRAWINGS;
  const hasCaps = options.profile !== 'g5.v16';
  const board = actions.flatMap((action, index) => (isBoard(action) ? [index] : []));
  if (board.length === 0) return [];
  const open = board[0]!;
  const close = board[board.length - 1]!;
  const issues: string[] = [];
  if (actions[open]!.type !== 'wb_open' || actions[close]!.type !== 'wb_close') {
    issues.push('WB_PHASE_BOUNDS');
  } else if (close - 2 <= open || actions[close - 1]!.type !== 'wb_clear') {
    issues.push('WB_PHASE_CLEAR');
  }
  let steps = 0;
  let drawings = 0;
  for (let index = open + 1; index < close - 1; index++) {
    const type = actions[index]!.type;
    if (DRAWINGS.has(type)) {
      drawings += 1;
      if (!DRAWINGS.has(actions[index - 1]!.type)) steps += 1;
    } else if (type !== 'speech') issues.push('WB_PHASE_FOREIGN_ACTION');
  }
  if (hasCaps && (steps > MAX_STEPS || drawings > MAX_DRAWINGS)) issues.push('WB_PHASE_CAP');
  if (actions.slice(0, open).some((action) => action.type === 'play_video')) {
    issues.push('WB_PHASE_AFTER_VIDEO');
  }
  const ids = actions.map((action) => action.id);
  const shared = (id: string) => ids.filter((other) => other === id).length !== 1;
  if (board.some((index) => !ids[index] || shared(ids[index]!))) {
    issues.push('WB_PHASE_ID');
  }
  return [...new Set(issues)];
}

interface Step {
  drawings: number[];
  speech: number[];
}

/** §5.4 step 1: a run of drawing verbs plus the speech that follows it. */
function stepsOf(actions: readonly Action[]): Step[] {
  const steps: Step[] = [];
  let current: Step | null = null;
  actions.forEach((action, index) => {
    if (action.type === 'speech') {
      current?.speech.push(index);
    } else if (isBoard(action) && !CONTROLS.has(action.type)) {
      if (!current || current.speech.length > 0)
        steps.push((current = { drawings: [], speech: [] }));
      current.drawings.push(index);
    } else {
      // A cue or a model open/clear/close: the speech after it is not a step's.
      current = null;
    }
  });
  return steps;
}

const minted = (type: string, fields: Fields = {}): Action =>
  ({ ...fields, id: `action_${nanoid(8)}`, type }) as unknown as Action;

/**
 * One thing the g5.v16 guard corrected or removed, with its evidence (owner, 7 Dec 2026:
 * correction before removal, and every correction or removal recorded). Carried to the
 * caller through `onBoardFindings` only; a log line never holds this text.
 */
export interface LectureBoardGuardDetail {
  /** The strip code as before, or a correction code (`WB_LAYOUT_REFLOW`, …). */
  code: string;
  /** The exact sub-rule, a stable id (`latex.grammar`, `box.coordinates`, `ref.unknown`, …). */
  rule: string;
  /** One short English sentence: what was wrong. */
  reason: string;
  /** Index in the action list given to the guard. */
  actionIndex: number;
  actionType: string;
  /** The model's phase-local name, if it gave one. */
  elementId?: string;
  outcome: 'corrected' | 'dropped' | 'board-removed';
  /** A JSON-safe copy of the model's action params (a layout move: the box before it). */
  original: Record<string, unknown>;
  /** The rebuilt fields when `outcome` is `corrected`. */
  corrected?: Record<string, unknown>;
  /**
   * The minted id (`wb_N`) of the drawing, when the board keeps it. The validators name a
   * drawing by this id, so a detail that carries it joins their findings.
   */
  mintedId?: string;
}

/** One code of the guard's evidence summary (see `summary` below). */
export type LectureBoardGuardSummaryEntry = BoardGuardSummaryEntry;

/**
 * The guard's findings (GTP DG4-L2, g5.v16 profile). `codes` is what the guard REMOVED
 * (a dropped drawing, a pruned step, the whole board), `[]` when nothing was removed. A
 * pure correction adds a `details` entry and no code. `details` is absent when empty.
 */
export interface LectureBoardGuardFindings {
  codes: string[];
  details?: LectureBoardGuardDetail[];
  /**
   * Owner, 8 Dec 2026 (a whole board is never removed silently): when the guard removed
   * EVERY `wb_*` Action, the removed Actions themselves, JSON-safe and in their order, so
   * the original board is kept as evidence. Absent whenever a board is left.
   */
  removedBoard?: Record<string, unknown>[];
  /**
   * The evidence summary (expandable whiteboard plan v1.4 §4.5): for each code an exact
   * count, the rules seen, the first minted ids concerned and the strongest outcome. It is
   * built before `details` is limited, and it counts what is never listed (a drawing the
   * Writer left without a group). The status of a slide is read from it. Absent when the
   * guard found nothing.
   */
  summary?: LectureBoardGuardSummaryEntry[];
}

/** One `wb_*` Action as evidence; an Action that cannot be read keeps its type only. */
function boardEvidenceOf(action: Action): Record<string, unknown> {
  try {
    return jsonSafeRecord(action);
  } catch {
    return { type: action.type };
  }
}

/**
 * The `wb_*` Actions of a list as evidence, when `result` kept none of them. A list whose
 * only board Actions were references held no board, so it reports none removed.
 */
function removedBoardOf(
  actions: readonly Action[],
  result: readonly Action[],
): Record<string, unknown>[] | null {
  if (result.some(isBoard)) return null;
  const board = actions.filter(isBoard);
  return board.some((action) => action.type !== 'wb_refer') ? board.map(boardEvidenceOf) : null;
}

export interface NormalizeLectureBoardOptions {
  eligible: boolean;
  logger?: GenerationLogger;
  /**
   * GTP DG4-L2 (owner d-14): `g5.v16` — the checked board's profile, which never deletes
   * speech. Absent → the default profile, byte for byte as before.
   */
  profile?: 'g5.v16';
  /**
   * g5.v16 profile: what the guard removed (`codes`, `[]` when none) and the evidence of
   * every correction and removal (`details`), on every call.
   */
  onBoardFindings?: (findings: LectureBoardGuardFindings) => void;
}

const MAX_DETAILS = 48;
const NON_FINITE: Refusal = {
  code: 'WB_GUARD_NON_FINITE',
  rule: 'numeric.non-finite',
  reason: 'A rebuilt number of this drawing was not finite.',
};
const FORMATION_REASONS: Readonly<Record<string, string>> = {
  WB_FORMATION_TYPE: 'Only a text or formula line can be written part by part.',
  WB_FORMATION_CAP: 'A formation needs 2–6 non-empty parts.',
  WB_FORMATION_MISMATCH: 'The formation parts do not join to the whole line.',
  WB_FORMATION_PREFIX: 'A formation part ends where the line is not valid.',
};

interface GuardRun {
  result: Action[];
  codes: string[];
  details: LectureBoardGuardDetail[];
  warnings: string[];
  info: string | null;
  /** Action indices whose rebuilt fields held a non-finite number (the final sweep). */
  nonFinite: number[];
  /** Findings that are counted in the summary and never listed. */
  counted: BoardGuardCount[];
}

/**
 * One pass of the g5.v16 guard. `banned` holds the operations an earlier pass's final
 * sweep found with a non-finite number: they are dropped like any refused drawing.
 */
function runLectureBoardV16(
  actions: readonly Action[],
  eligible: boolean,
  banned: ReadonlyMap<number, Refusal>,
): GuardRun {
  const codes: string[] = [];
  const details: LectureBoardGuardDetail[] = [];
  const warnings: string[] = [];
  const addCode = (code: string) => {
    if (!codes.includes(code)) codes.push(code);
  };
  const paramsAt = (index: number): Fields => actions[index] as unknown as Fields;
  const detail = (
    index: number,
    refusal: Refusal,
    outcome: LectureBoardGuardDetail['outcome'],
    corrected?: Record<string, unknown>,
    original?: Record<string, unknown>,
  ) => {
    const name = paramsAt(index).elementId;
    details.push({
      code: refusal.code,
      rule: refusal.rule,
      reason: refusal.reason,
      actionIndex: index,
      actionType: actions[index]!.type.slice(0, 64),
      ...(typeof name === 'string' && name ? { elementId: name.slice(0, 64) } : {}),
      outcome,
      original: original ?? jsonSafeRecord(actions[index], ['id', 'type']),
      ...(corrected ? { corrected: jsonSafeRecord(corrected) } : {}),
    });
  };
  const counted: BoardGuardCount[] = [];
  const finish = (
    result: Action[],
    info: string | null = null,
    nonFinite: number[] = [],
  ): GuardRun => ({ result, codes, details, warnings, info, nonFinite, counted });
  const speechOnly = (): Action[] => actions.filter((action) => !isBoard(action));
  const boardRemoved = (code: string, rule: string, reason: string, at: number) => {
    addCode(code);
    details.push({
      code,
      rule,
      reason,
      actionIndex: at,
      actionType: actions[at]!.type.slice(0, 64),
      outcome: 'board-removed',
      original: { boardActions: actions.filter(isBoard).length },
    });
  };
  const isReference = (index: number): boolean => actions[index]!.type === 'wb_refer';
  /**
   * A structural rule that is not about one drawing: every `wb_*` goes, speech stays. A list
   * whose only board Actions are references holds no board content, so nothing is removed
   * from a board: each reference is recorded as a correction and no code is added (below).
   */
  const removeBoard = (code: string, rule: string, reason: string): GuardRun => {
    const board = actions.flatMap((action, index) => (isBoard(action) ? [index] : []));
    const content = board.find((index) => !isReference(index));
    if (content === undefined) {
      board.forEach((index) => detail(index, { code, rule, reason }, 'corrected'));
    } else {
      // The removal is recorded on the first operation that is not a reference.
      boardRemoved(code, rule, reason, content);
    }
    return finish(speechOnly());
  };

  if (!eligible) {
    return removeBoard(
      'WB_GUARD_INELIGIBLE',
      'board.ineligible',
      'This slide is not taught on the whiteboard.',
    );
  }

  const dropped = new Map<number, Refusal>();
  /**
   * The references that left the list (expandable whiteboard plan v1.4 §4.3). A reference
   * draws nothing, so one that goes removes no content and is not a board failure: its
   * finding is recorded as a correction and its code is never added to the removed codes,
   * whatever rule took it.
   */
  const droppedReferences = new Set<number>();
  const drop = (index: number, refusal: Refusal) => {
    if (dropped.has(index) || droppedReferences.has(index)) return;
    if (isReference(index)) {
      droppedReferences.add(index);
      detail(index, refusal, 'corrected');
      return;
    }
    dropped.set(index, refusal);
    addCode(refusal.code);
    detail(index, refusal, 'dropped');
  };
  const dropStep = (step: Step, code: string, rule: string, reason: string) =>
    step.drawings.forEach((index) => drop(index, { code, rule, reason }));

  // 1. Whole steps, by rules that do not look at a drawing: no speech after the run, a
  //    video before the phase, a step after the phase's cue.
  const steps = stepsOf(actions);
  let kept = steps.filter((step) => step.speech.length > 0);
  for (const step of steps) {
    if (step.speech.length === 0) {
      dropStep(
        step,
        'WB_GUARD_NO_SPEECH',
        'step.no-speech',
        'No narration follows these drawings, so they are not a board step.',
      );
    }
  }
  // The phase starts at the first operation that is not a reference. A reference draws
  // nothing, so it never opens the phase: a step of references alone that stands before
  // the first drawing stays in the list, names nothing that is on the board yet, and is
  // left out by resolution as a correction (§4.3: a dropped reference removes nothing else).
  const start = kept.flatMap((step) => step.drawings).find((index) => !isReference(index));
  if (start !== undefined) {
    if (actions.slice(0, start).some((action) => action.type === 'play_video')) {
      return removeBoard(
        'WB_GUARD_VIDEO_BEFORE',
        'board.video-before',
        'A video plays before the board phase.',
      );
    }
    const end = actions.findIndex((a, i) => i > start && a.type !== 'speech' && !isBoard(a));
    for (const step of kept) {
      if (end !== -1 && step.drawings[0]! >= end) {
        dropStep(
          step,
          'WB_GUARD_AFTER_CUE',
          'step.after-cue',
          'The step comes after a cue that ended the board phase.',
        );
      }
    }
    kept = kept.filter((step) => end === -1 || step.drawings[0]! < end);
  }
  const aliveOf = (step: Step): number[] =>
    step.drawings.filter((index) => !dropped.has(index) && !droppedReferences.has(index));

  // 2. One drawing at a time: project, correct what has a safe repair, project again; a
  //    drawing that still fails goes alone. A position is kept as written.
  const rebuilt = new Map<number, Fields>();
  /**
   * The group name the Writer gave a drawing (expandable whiteboard plan v1.4 §4.4.1). It is
   * the input of group resolution (guard stage 4) and is never stored: the stored `groupId`
   * is the minted one.
   */
  const authoredGroups = new Map<number, string>();
  /** The drawings written with no `groupId` at all: detection decides their group. */
  const ungrouped: number[] = [];
  /** Whether the Writer wrote a usable size: a label with none takes its own (stage 5). */
  const sizes = new Map<number, { width: boolean; height: boolean }>();
  const correction = (
    index: number,
    code: string,
    rule: string,
    reason: string,
    fields: Fields,
  ) => {
    warnings.push(`[Lecture board] ${code}`);
    detail(index, { code, rule, reason }, 'corrected', fields);
  };
  const freeRow = (x: number): number => {
    let y = 40;
    for (const [index, fields] of rebuilt) {
      const placed = boardContentBox({ ...fields, type: actions[index]!.type });
      const leftHalf = placed !== null && placed.x + placed.width / 2 < 500;
      if (placed && leftHalf === x < 500) {
        // A bottom that is not finite (a box of finite numbers whose sum is not) gives no
        // row: height is never a reason to refuse the drawing that asks for one (§4.13).
        const bottom = Math.round(placed.y + placed.height);
        if (Number.isFinite(bottom)) y = Math.max(y, bottom);
      }
    }
    return y;
  };
  for (const index of kept.flatMap((step) => step.drawings)) {
    const type = actions[index]!.type;
    const banReason = banned.get(index);
    if (banReason) {
      drop(index, banReason);
      continue;
    }
    const outcome = projectCorrectedV16(type, paramsAt(index), freeRow);
    if ('refusal' in outcome) {
      drop(index, outcome.refusal);
      continue;
    }
    const p = outcome.params;
    let fields = outcome.fields;
    if (isStandardDrawing(type, p)) {
      const { formation, code } = checkedFormation(type, p.formation, fields);
      if (code) {
        warnings.push(`[Lecture board] ${code}`);
        detail(
          index,
          {
            code,
            rule: `formation.${code.slice('WB_FORMATION_'.length).toLowerCase()}`,
            reason: FORMATION_REASONS[code] ?? 'The formation was refused.',
          },
          'corrected',
          fields,
        );
      }
      // T4 (prep §3.5): a known region is recorded on the drawing and places nothing; an
      // unknown value is dropped (repaired, logged only).
      if (p.region !== undefined) {
        if (typeof p.region === 'string' && Object.hasOwn(REGION_BOXES, p.region)) {
          fields.region = p.region;
        } else {
          warnings.push('[Lecture board] WB_REGION_UNKNOWN');
          detail(
            index,
            {
              code: 'WB_REGION_UNKNOWN',
              rule: 'region.unknown',
              reason: 'The region is not a known one; the drawing keeps its own position.',
            },
            'corrected',
            fields,
          );
        }
      }
      if (formation) fields = { ...fields, formation };
    }
    // The raw group name (plan §4.4.1, guard stage 3). Only a drawing carries one, a
    // connector included, and its form is the board name grammar. A value that is not a
    // name is dropped and the drawing is kept as it is; the field is never kept on a
    // transform, a delete or a reference. Recorded as `WB_REGION_UNKNOWN` is.
    if (p.groupId === undefined) {
      if (type.startsWith('wb_draw_')) ungrouped.push(index);
    } else if (!type.startsWith('wb_draw_')) {
      correction(
        index,
        'WB_GROUP_ID_INVALID',
        'group.misplaced',
        'Only a drawing carries a group name; the field was left out.',
        fields,
      );
    } else if (typeof p.groupId === 'string' && BOARD_NAME.test(p.groupId)) {
      authoredGroups.set(index, p.groupId);
    } else {
      correction(
        index,
        'WB_GROUP_ID_INVALID',
        'group.invalid',
        'The group name is not a board name; the drawing is kept and its group is found from the board.',
        fields,
      );
    }
    sizes.set(index, {
      width: finite(p.width) && p.width > 0,
      height: finite(p.height) && p.height > 0,
    });
    if (type === 'wb_refer') {
      // §4.3: a reference never carries an anchor of its own: it would cut the speech once
      // more. It lands with the drawing before it, or at the start of its sentence.
      if (p.anchor !== undefined) {
        correction(
          index,
          'WB_REFER_ANCHOR_DROPPED',
          'refer.anchor',
          'A reference carries no anchor of its own; the anchor was left out.',
          fields,
        );
      }
    } else {
      const anchor = checkedBoardAnchor(p.anchor);
      if (anchor) fields = { ...fields, anchor };
    }
    rebuilt.set(index, fields);
    for (const fix of outcome.fixes) detail(index, fix, 'corrected', fields);
  }

  // No count cap (expandable whiteboard plan v1.4 §4.2): a step keeps every drawing that
  // passed, and the board keeps every step. A step with no drawing left keeps its speech
  // and is simply not a board step.
  let live = kept.filter((step) => aliveOf(step).length > 0);

  // 3. References, one operation at a time, until nothing more goes (a dropped drawing
  //    takes with it the connector, transform or delete that names it). Names are resolved
  //    against the shared state fold, in stored order (`resolveBoardRefsV16`).
  /**
   * The last step for `WB_DELETE_FINAL`: the last one that holds an operation other than a
   * reference. A reference is not a drawing, so a closing step of references only never
   * makes the step before it erasable.
   */
  const lastStepOf = (steps: readonly Step[]): number[] => {
    for (let k = steps.length - 1; k >= 0; k--) {
      const operations = aliveOf(steps[k]!).filter((index) => !isReference(index));
      if (operations.length > 0) return operations;
    }
    return [];
  };
  const firstNamed = new Map<string, number>();
  actions.forEach((action, index) => {
    const name = paramsAt(index).elementId;
    if (
      action.type.startsWith('wb_draw_') &&
      typeof name === 'string' &&
      BOARD_NAME.test(name) &&
      !firstNamed.has(name)
    ) {
      firstNamed.set(name, index);
    }
  });
  let targets = new Map<number, number[]>();
  let duplicates: number[] = [];
  let references = new Map<number, ReferenceResolution>();
  for (let guard = 0; guard <= actions.length; guard++) {
    live = live.filter((step) => aliveOf(step).length > 0);
    const goneNames = new Set(
      [...firstNamed].filter(([, index]) => dropped.has(index)).map(([name]) => name),
    );
    const resolved = resolveBoardRefsV16(
      actions,
      live.flatMap(aliveOf),
      new Set(lastStepOf(live)),
      rebuilt,
      goneNames,
    );
    targets = resolved.targets;
    duplicates = resolved.duplicates;
    references = resolved.references;
    if (resolved.drops.length === 0) break;
    resolved.drops.forEach(([index, refusal]) => drop(index, refusal));
  }
  // A reference that keeps no name leaves the list. It changes nothing on the board, so no
  // other operation is resolved again for it.
  for (const [index, reference] of references) {
    if (reference.kept.length === 0) droppedReferences.add(index);
  }
  live = live.filter((step) => aliveOf(step).length > 0);
  const order = live.flatMap(aliveOf);
  // Ids: a drawing gets its minted `wb_N`, in the order of the kept drawings.
  const mintedIds = new Map<number, string>();
  for (const index of order) {
    if (actions[index]!.type.startsWith('wb_draw_')) {
      mintedIds.set(index, `wb_${mintedIds.size + 1}`);
    }
  }
  for (const index of duplicates) {
    detail(
      index,
      {
        code: 'WB_REF_DUPLICATE',
        rule: 'ref.duplicate-name',
        reason:
          'The name was already used by an earlier drawing; this drawing stays, unnamed, and later references go to the first one.',
      },
      'corrected',
      { elementId: null },
    );
  }
  // §4.3: each name a reference lost, with the reference as it is stored (an empty list:
  // no name was left and the reference itself went). A correction, never a removal code.
  for (const [index, reference] of references) {
    const stored = { elementIds: reference.kept.map((target) => mintedIds.get(target)!) };
    reference.refused.forEach((refusal, k) => {
      const last = k === reference.refused.length - 1 && reference.kept.length === 0;
      detail(
        index,
        last
          ? {
              ...refusal,
              reason: `${refusal.reason} No name of this reference is on the board, so the reference was left out.`,
            }
          : refusal,
        'corrected',
        stored,
      );
    });
  }
  if (order.length === 0) {
    // Nothing drawable is left: the board goes, as before.
    if (dropped.size > 0) {
      boardRemoved(
        'WB_GUARD_EMPTY',
        'board.empty',
        'No drawing passed the board checks, so the slide is taught without the board.',
        actions.findIndex((action, index) => isBoard(action) && !isReference(index)),
      );
    }
    return finish(speechOnly());
  }

  // 4. The minted ids replace the names: a connector's two ends, the target of a delete or
  //    a transform, and the drawings a reference keeps.
  for (const [index, ends] of targets) {
    const fields = rebuilt.get(index)!;
    if (fields.from !== undefined) {
      fields.from = mintedIds.get(ends[0]!);
      fields.to = mintedIds.get(ends[1]!);
    } else {
      fields.elementId = mintedIds.get(ends[0]!);
    }
  }
  for (const [index, reference] of references) {
    if (droppedReferences.has(index)) continue;
    rebuilt.get(index)!.elementIds = reference.kept.map((target) => mintedIds.get(target)!);
  }

  // 5. Groups and the layout sequence (expandable whiteboard plan v1.4 §4.4, guard stages
  //    4 and 5). Up to here every drawing stands where the Writer wrote it. Layout resolves
  //    the groups and applies its four movements, and nothing else moves a drawing.
  const stepOf = new Map<number, number>();
  live.forEach((step, n) => aliveOf(step).forEach((index) => stepOf.set(index, n)));
  const layoutOps: BoardLayoutOp[] = order.map((index) => ({
    index,
    step: stepOf.get(index)!,
    type: actions[index]!.type,
    fields: rebuilt.get(index)!,
    id: mintedIds.get(index) ?? null,
    groupName: authoredGroups.get(index) ?? null,
    sized: sizes.get(index) ?? { width: false, height: false },
  }));
  const layout = layoutBoardV16(layoutOps, { safe: SAFE, isCoordinateLabel });
  // Every drawing stores the minted id of its group, a group of one included.
  for (const [index, groupId] of layout.groupIds) rebuilt.get(index)!.groupId = groupId;
  const keptSet = new Set(order);

  // 6. Derived parts (guard stage 6): each connector's two ends from the final boxes of
  //    the drawings it joins. Never moved by a rule and never clamped.
  placeConnectors(order, rebuilt, new Map([...mintedIds].map(([index, id]) => [id, index])));

  // The final sweep: no non-finite number leaves the guard. Layout never writes one; a
  // connector whose ends cannot be derived as finite numbers has no stored form, so it is
  // dropped alone (with its dependents) in another pass, never the whole board.
  const nonFinite = order.filter((index) => hasNonFiniteNumber(rebuilt.get(index)));
  if (nonFinite.length > 0) return finish(speechOnly(), null, nonFinite);

  // 7. Final validation (guard stage 7): one detection over the finished board, the
  //    connectors and their labels included. A material unintended pair that no rule of the
  //    layout sequence already names is recorded here; nothing is moved.
  for (const finding of [...layout.findings, ...finalBoardFindingsV16(layoutOps, layout)]) {
    detail(
      finding.index,
      finding,
      'corrected',
      finding.corrected,
      jsonSafeRecord(finding.original),
    );
  }

  // Only board Actions are ever removed: every model wb_* goes, the kept drawings come
  // back rebuilt. Open before the first drawing; clear, close after the last step's speech.
  const first = order[0]!;
  const last = live[live.length - 1]!.speech.at(-1);
  const result: Action[] = [];
  /** The action each stored one was rebuilt from; -1 for the open, the clear and the close. */
  const sources: number[] = [];
  const store = (action: Action, source: number): void => {
    result.push(action);
    sources.push(source);
  };
  actions.forEach((action, index) => {
    if (index === first) store(minted('wb_open'), -1);
    if (!isBoard(action)) {
      store(action, index);
    } else if (keptSet.has(index)) {
      const id = mintedIds.get(index);
      store(
        minted(action.type, { ...rebuilt.get(index)!, ...(id ? { elementId: id } : {}) }),
        index,
      );
    }
    if (index === last) {
      store(minted('wb_clear'), -1);
      store(minted('wb_close'), -1);
    }
  });

  if (checkLectureBoardPhase(result, { profile: 'g5.v16' }).length > 0) {
    boardRemoved(
      'WB_GUARD_SEQUENCE_INVALID',
      'board.sequence-invalid',
      'The rebuilt board phase did not pass the phase check.',
      first,
    );
    return finish(result.filter((action) => !isBoard(action)));
  }

  // The camera limitations of the stored board (plan §4.5, §4.6), as generation evidence:
  // where the teaching view has no sub-target to follow, in the base window of 1000 × 562.5.
  // Routine: recorded once for the element or the reference, and never a flag.
  const limited = new Set<string>();
  for (const limitation of cameraLimitationsOf(result as unknown as Fields[], FOLD_WINDOW)) {
    const source = sources[limitation.index] ?? -1;
    const key =
      limitation.rule === 'camera.unsequenced'
        ? `${limitation.rule}|${limitation.index}`
        : `${limitation.rule}|${limitation.elementIds[0] ?? limitation.index}`;
    if (source < 0 || limited.has(key)) continue;
    limited.add(key);
    detail(
      source,
      {
        code: 'WB_CAMERA_TARGET_OVERSIZED',
        rule: limitation.rule,
        reason:
          limitation.rule === 'camera.unsequenced'
            ? 'One reference names several drawings that do not fit the window together; the view follows the first one.'
            : 'The drawing is taller than the window; the view shows the part of it nearest to where it was.',
      },
      'corrected',
      { elementIds: limitation.elementIds },
    );
  }

  // A detail names its drawing by the minted id too, so it joins the validators' findings.
  for (const entry of details) {
    const id = mintedIds.get(entry.actionIndex);
    if (id && keptSet.has(entry.actionIndex)) entry.mintedId = id;
  }
  // A drawing the Writer left without a group name is not a fault: it is counted, never
  // listed (`WB_GROUP_FALLBACK`, rule `group.missing`). Detection decided its group.
  const leftToDetection = ungrouped.filter((index) => keptSet.has(index));
  counted.push({
    code: 'WB_GROUP_FALLBACK',
    rule: 'group.missing',
    count: leftToDetection.length,
    elementIds: leftToDetection.flatMap((index) => mintedIds.get(index) ?? []),
  });
  return finish(result, `[Lecture board] v16 steps=${live.length} drawings=${mintedIds.size}`);
}

/**
 * GTP DG4-L2: the g5.v16 guard profile. The same phase rules as the default profile, but
 * the narration always stands (D-5): whatever fails, only `wb_*` Actions are removed.
 *
 * Owner, 7 Dec 2026 (math 214: correction before removal). Detect → correct → revalidate →
 * drop the one element:
 * - an ineligible slide, a video before the phase, or an invalid final sequence → every
 *   `wb_*` goes, speech kept (structural rules, not about one drawing);
 * - a drawing run with no speech after it, or a step after the phase's cue → that step's
 *   drawings go, its speech stays;
 * - a drawing that does not project is first corrected where a meaning-preserving repair
 *   exists; if it still fails, ONLY it goes, with the connector, transform or delete that
 *   names it. An unresolvable reference drops only the operation that made it. Everything
 *   valid stays, in its order;
 * - every correction and removal is reported with its evidence (`onBoardFindings` details).
 *
 * Vertical expandable whiteboard (plan v1.4 §4.2, §4.4.2, guard stages 1 and 2). No count
 * cap is applied: not on the drawings of a step, not on the steps or the drawings of the
 * board. No bottom is applied, and normalising moves nothing: no position and no line end is
 * clamped, and a `region` is recorded and places nothing. Its result is the normalised
 * authored geometry (defaults applied, a box at most 960 wide).
 *
 * Groups, layout and evidence (plan v1.4 §4.4, §4.5, guard stages 4 to 7):
 * - every drawing is put in a group, by its authored group name or by detection, and stores
 *   the minted id of that group, `wbg_N`. The authored name is never stored;
 * - the layout sequence moves a drawing by its four movements only (a label's own size, a
 *   label nudged up by at most 40, row offsets inside a group, one vector for a whole
 *   group). Nothing is clamped, dropped, erased or shrunk for its place, and no number is
 *   bounded;
 * - each connector's two ends are derived from the final boxes of the two drawings it joins;
 * - what no movement could settle stays as written and is recorded, `WB_LAYOUT_UNRESOLVED`
 *   with its rule and the drawings concerned. A connector whose two ends cannot be derived
 *   as finite numbers has no stored form, so it alone is dropped (`WB_GUARD_NON_FINITE`);
 *   a drawing is never dropped for the size of its numbers;
 * - the findings carry a summary that counts every finding before the detail list is
 *   limited, the list shows what is not routine first, and a detail names its stored
 *   drawing by its minted id.
 *
 * Names, references and dependencies (plan v1.4 §4.3, §4.4.1, guard stage 3):
 * - a `wb_refer` is an operation of its step. It is stored as `elementIds` alone, with the
 *   minted ids of the drawings it names; an `anchor` on it is left out
 *   (`WB_REFER_ANCHOR_DROPPED`), and so is every other field;
 * - every name (a reference's, a connector's two ends, the target of a transform or a
 *   delete) is resolved against the board at its own position in stored order, read from
 *   the state fold the player uses, so a delete also takes the connectors bound to what it
 *   erases. A name may point to a drawing earlier in the same step, never to a later one;
 * - a name that does not resolve leaves its reference, and a reference with no name left
 *   leaves the list. That removes no content: it is a `corrected` detail and adds no code,
 *   so a board whose only finding is a dropped reference is not a stripped board;
 * - a `groupId` that is a board name is the input of the group resolution (stage 4); any
 *   other, and one on a transform, a delete or a reference, is `WB_GROUP_ID_INVALID`.
 */
function normalizeLectureBoardV16(
  actions: readonly Action[],
  options: NormalizeLectureBoardOptions,
): Action[] {
  const log = options.logger ?? noopGenerationLogger;
  const banned = new Map<number, Refusal>();
  let run = runLectureBoardV16(actions, options.eligible, banned);
  for (let pass = 0; run.nonFinite.length > 0 && pass < 3; pass++) {
    run.nonFinite.forEach((index) => banned.set(index, NON_FINITE));
    run = runLectureBoardV16(actions, options.eligible, banned);
  }
  if (run.nonFinite.length > 0) {
    // Unreachable in practice: three passes each dropped a drawing and one still remains.
    run.codes.push(NON_FINITE.code);
    run.details.push({
      ...NON_FINITE,
      actionIndex: run.nonFinite[0]!,
      actionType: actions[run.nonFinite[0]!]!.type.slice(0, 64),
      outcome: 'board-removed',
      original: { boardActions: actions.filter(isBoard).length },
    });
  }
  run.warnings.forEach((line) => log.warn(line));
  if (run.info) log.info(run.info);
  // Reported on EVERY call, empty codes included, so a clean corrective retry or trim
  // replaces an earlier attempt's findings (the screen reads empty codes as no guard
  // strip). Diagnostics carry codes only; the evidence text goes to the caller alone.
  if (run.codes.length > 0) log.warn(`[Lecture board] ${run.codes.join(',')}`);
  // The evidence summary counts every finding, before the list is limited (plan §4.5): the
  // status of the slide is read from it, so a finding the limit leaves out still counts.
  // The list itself shows what is not routine first.
  const summary = summarizeBoardGuardEvidence(run.details, run.counted);
  const details = listBoardGuardDetails(run.details, MAX_DETAILS);
  const removedBoard = removedBoardOf(actions, run.result);
  options.onBoardFindings?.({
    codes: [...run.codes],
    ...(details.length > 0 ? { details } : {}),
    ...(removedBoard ? { removedBoard } : {}),
    ...(summary.length > 0 ? { summary } : {}),
  });
  return run.result;
}

/** §5.4 steps 1–9 on a board-taught slide's parsed Actions. */
export function normalizeLectureBoard(
  actions: readonly Action[],
  options: NormalizeLectureBoardOptions,
): Action[] {
  if (options.profile === 'g5.v16') {
    try {
      return normalizeLectureBoardV16(actions, options);
    } catch {
      // An unexpected guard error never fails the lesson: the board goes, every other
      // Action stays, and the removal is reported with its code (never silent).
      const firstBoard = actions.findIndex(isBoard);
      if (firstBoard !== -1) {
        (options.logger ?? noopGenerationLogger).warn('[Lecture board] WB_GUARD_INTERNAL');
      }
      options.onBoardFindings?.(
        firstBoard === -1
          ? { codes: [] }
          : {
              codes: ['WB_GUARD_INTERNAL'],
              details: [
                {
                  code: 'WB_GUARD_INTERNAL',
                  rule: 'guard.internal-error',
                  reason: 'The board guard stopped on an unexpected error; the board was removed.',
                  actionIndex: firstBoard,
                  actionType: actions[firstBoard]!.type,
                  outcome: 'board-removed',
                  original: { type: actions[firstBoard]!.type },
                },
              ],
              removedBoard: actions.filter(isBoard).map(boardEvidenceOf),
            },
      );
      return actions.filter((action) => !isBoard(action));
    }
  }
  const log = options.logger ?? noopGenerationLogger;
  const steps = stepsOf(actions);
  const removed = new Set<number>();
  const drop = (step: Step) => [...step.drawings, ...step.speech].forEach((i) => removed.add(i));
  actions.forEach((action, index) => isBoard(action) && removed.add(index));
  if (!options.eligible) {
    steps.forEach(drop);
    if (steps.length > 0) log.warn(`[Lecture board] WB_INELIGIBLE steps=${steps.length}`);
    return actions.filter((_, index) => !removed.has(index));
  }

  const rebuilt = new Map<number, Fields>();
  let kept = steps.filter((step) => {
    const projected = step.drawings.map((index) => projectDrawing(actions[index]!));
    projected.forEach((fields, n) => fields && rebuilt.set(step.drawings[n]!, fields));
    return (
      step.speech.length > 0 &&
      step.drawings.length <= MAX_STEP_DRAWINGS &&
      projected.every((fields) => fields !== null)
    );
  });
  const start = kept[0]?.drawings[0];
  if (start !== undefined) {
    // Step 4: the phase ends at the first cue after it; step 5: one phase, never after a video.
    const end = actions.findIndex((a, i) => i > start && a.type !== 'speech' && !isBoard(a));
    const videoBefore = actions.slice(0, start).some((action) => action.type === 'play_video');
    kept = videoBefore ? [] : kept.filter((step) => end === -1 || step.drawings[0]! < end);
    // Step 6: the first step past a cap goes, with every later step.
    let drawings = 0;
    const capped = kept.findIndex(
      (step, n) => n >= MAX_STEPS || (drawings += step.drawings.length) > MAX_DRAWINGS,
    );
    if (capped !== -1) kept = kept.slice(0, capped);
  }
  const keptSet = new Set(kept);
  steps.filter((step) => !keptSet.has(step)).forEach(drop);
  kept.forEach((step) => step.drawings.forEach((index) => removed.delete(index)));
  const keptDrawings = kept.flatMap((step) => step.drawings);
  spaceStackedLines(keptDrawings, (index) => rebuilt.get(index));
  shiftOverlappingLines(keptDrawings, (index) => rebuilt.get(index));

  // Step 8: open before the first drawing; clear, close after the last step's last speech.
  const first = kept[0]?.drawings[0];
  const last = kept.length > 0 ? kept[kept.length - 1]!.speech.at(-1) : undefined;
  const result: Action[] = [];
  let element = 0;
  actions.forEach((action, index) => {
    if (index === first) result.push(minted('wb_open'));
    if (!removed.has(index)) {
      const fields = rebuilt.get(index);
      result.push(
        fields ? minted(action.type, { ...fields, elementId: `wb_${++element}` }) : action,
      );
    }
    if (index === last) result.push(minted('wb_clear'), minted('wb_close'));
  });

  const issues = checkLectureBoardPhase(result);
  if (issues.length > 0) {
    log.warn(`[Lecture board] WB_SEQUENCE_INVALID ${issues.join(',')}`);
    const open = result.findIndex((action) => action.type === 'wb_open');
    const close = result.findIndex((action) => action.type === 'wb_close');
    return result.filter(
      (action, index) => !isBoard(action) && !(open !== -1 && index > open && index < close),
    );
  }
  log.info(
    `[Lecture board] steps=${kept.length} drawings=${element} removedSteps=${steps.length - kept.length}`,
  );
  return result;
}
