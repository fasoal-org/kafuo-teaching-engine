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
 */
import type { Action } from '@openmaic/dsl';
import { BOARD_CONNECTOR_RELATIONS, boardConnectorEndpoints, type BoardBox } from '@openmaic/dsl';
import { nanoid } from 'nanoid';

import { findInternalLeaks } from './learner-facing.js';
import { noopGenerationLogger, type GenerationLogger } from './logger.js';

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
/** GTP DG4-L6 (g5.v16 profile): the step operations, drawings plus the owned delete. */
const V16_OPERATIONS: ReadonlySet<string> = new Set([...DRAWINGS, 'wb_delete', 'wb_transform']);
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
    // never applied to a prefix). A text prefix passes the board text rules.
    const ok =
      type === 'wb_draw_latex'
        ? isBoardTex(prefix) && findInternalLeaks([prefix]).length === 0
        : boardString(prefix, 1, 120) !== null;
    if (!ok) return { code: 'WB_FORMATION_PREFIX' };
  }
  return { formation: { parts, partMs: FORMATION_PART_MS } };
}

/**
 * GTP DG4-L6 T1 (prep §3.2): an element-bound connector. `from`/`to` are phase-local names
 * (resolved to minted ids later); the endpoints are computed from the final boxes, so the
 * model's coordinates are not read. A bad relation or label fails the projection.
 */
function projectConnector(p: Fields): { fields: Fields } | { strip: string } {
  const from = typeof p.from === 'string' ? p.from.trim() : '';
  const to = typeof p.to === 'string' ? p.to.trim() : '';
  if (!from || !to) return { strip: 'WB_GUARD_PROJECTION' };
  if (from === to) return { strip: 'WB_CONNECTOR_SELF' };
  const relation = p.relation;
  if (
    relation !== undefined &&
    !(BOARD_CONNECTOR_RELATIONS as readonly unknown[]).includes(relation)
  ) {
    return { strip: 'WB_GUARD_PROJECTION' };
  }
  const label = p.label === undefined ? undefined : boardString(p.label, 1, 40);
  if (label === null) return { strip: 'WB_GUARD_PROJECTION' };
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

/** GTP DG4-L6 T4 (prep §3.5): the region boxes, inside the safe zone. */
type Bounds = { left: number; top: number; right: number; bottom: number };
const REGION_BOXES: Readonly<Record<string, Bounds>> = {
  reference: { left: 20, top: 20, right: 980, bottom: 100 },
  work: { left: 40, top: 110, right: 480, bottom: 542 },
  graph: { left: 520, top: 110, right: 960, bottom: 542 },
  compare_right: { left: 510, top: 110, right: 960, bottom: 542 },
  compare_left: { left: 40, top: 110, right: 490, bottom: 542 },
};
const regionOf = (fields: Fields | undefined): Bounds | undefined =>
  typeof fields?.region === 'string' ? REGION_BOXES[fields.region] : undefined;

/** A projected drawing kept inside its region box (a line: its endpoints). In place. */
function placeInRegion(fields: Fields, bounds: Bounds): void {
  if (fields.startX !== undefined) {
    fields.startX = clamp(fields.startX as number, bounds.left, bounds.right);
    fields.endX = clamp(fields.endX as number, bounds.left, bounds.right);
    fields.startY = clamp(fields.startY as number, bounds.top, bounds.bottom);
    fields.endY = clamp(fields.endY as number, bounds.top, bounds.bottom);
    return;
  }
  const width = Math.min(fields.width as number, bounds.right - bounds.left);
  const height = Math.min(fields.height as number, bounds.bottom - bounds.top);
  fields.width = width;
  fields.height = height;
  fields.x = clamp(fields.x as number, bounds.left, bounds.right - width);
  fields.y = clamp(fields.y as number, bounds.top, bounds.bottom - height);
}

/** V3's coordinate label (`(1، 11)`): a graph label, never moved by the comparison rows. */
const COORDINATE_LABEL = /^\(\s*-?\d+(?:\.\d+)?\s*[،,]\s*-?\d+(?:\.\d+)?\s*\)$/;
const isCoordinateLabel = (content: unknown): boolean =>
  typeof content === 'string' &&
  COORDINATE_LABEL.test(
    content.replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660)).trim(),
  );

/**
 * GTP DG4-L6 T4: lines one under another are spaced within their own region (a drawing
 * without a region keeps today's rule), then kept inside it; with both compare regions,
 * the k-th text or formula line on each side shares the lower of the two y values
 * (coordinate labels excluded).
 */
function spaceByRegion(order: readonly number[], rebuilt: Map<number, Fields>): void {
  const groups = new Map<string, number[]>();
  for (const index of order) {
    const key = (rebuilt.get(index)?.region as string | undefined) ?? '';
    groups.set(key, [...(groups.get(key) ?? []), index]);
  }
  for (const [key, group] of groups) {
    spaceStackedLines(group, (index) => rebuilt.get(index));
    const bounds = REGION_BOXES[key];
    if (bounds) group.forEach((index) => placeInRegion(rebuilt.get(index)!, bounds));
  }
  const rows = (region: string) =>
    (groups.get(region) ?? [])
      .map((index) => rebuilt.get(index)!)
      .filter(
        (fields) =>
          fields.latex !== undefined ||
          (fields.content !== undefined && !isCoordinateLabel(fields.content)),
      );
  const right = rows('compare_right');
  const left = rows('compare_left');
  for (let k = 0; k < Math.min(right.length, left.length); k++) {
    const y = Math.max(right[k]!.y as number, left[k]!.y as number);
    for (const fields of [right[k]!, left[k]!]) {
      fields.y = Math.min(y, regionOf(fields)!.bottom - (fields.height as number));
    }
  }
}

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
function projectTransform(p: Fields): { fields: Fields } | { strip: string } {
  const elementId = typeof p.elementId === 'string' ? p.elementId.trim() : '';
  if (!elementId || !TRANSFORM_KINDS.includes(p.kind)) return { strip: 'WB_GUARD_PROJECTION' };
  if (p.kind === 'geometric') {
    const dx = p.dx === undefined ? 0 : p.dx;
    const dy = p.dy === undefined ? 0 : p.dy;
    if (!finite(dx) || !finite(dy) || Math.abs(dx) > 960 || Math.abs(dy) > 522) {
      return { strip: 'WB_GUARD_PROJECTION' };
    }
    return { fields: { elementId, kind: p.kind, dx, dy } };
  }
  if (typeof p.latex === 'string' && p.content === undefined) {
    const latex = p.latex.trim();
    return isBoardTex(latex) && findInternalLeaks([latex]).length === 0
      ? { fields: { elementId, kind: p.kind, latex } }
      : { strip: 'WB_GUARD_PROJECTION' };
  }
  const content = p.latex === undefined ? boardString(p.content, 1, 120) : null;
  return content === null
    ? { strip: 'WB_GUARD_PROJECTION' }
    : { fields: { elementId, kind: p.kind, content } };
}

/**
 * GTP V1.1 P6 (RN-55, g5.v16 profile only): preserve a model-authored quoted-words
 * `anchor` (`{ text }`) on board operations so the Teaching Engine's E3 cue-placement
 * screen (`placeAuthoredCues`) can split narration at the intended phrase before TTS.
 */
function checkedBoardAnchor(value: unknown): { text: string } | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const text = (value as { text?: unknown }).text;
  if (typeof text !== 'string') return undefined;
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 160) return undefined;
  return { text: trimmed };
}

function withBoardAnchor(
  result: { fields: Fields } | { strip: string },
  anchor: { text: string } | undefined,
): { fields: Fields } | { strip: string } {
  if (!anchor || 'strip' in result) return result;
  return { fields: { ...result.fields, anchor } };
}

/**
 * GTP DG4-L5/L6: the g5.v16 projection. The default projection (or a connector), then the
 * checked `formation` of a text or formula line (a formation code is logged only, never
 * reported as a strip). A failure names the strip code.
 */
function projectDrawingV16(
  action: Action,
  log: GenerationLogger,
): { fields: Fields } | { strip: string } {
  const p = action as unknown as Fields;
  const anchor = checkedBoardAnchor(p.anchor);
  if (action.type === 'wb_draw_line' && (p.from !== undefined || p.to !== undefined)) {
    return withBoardAnchor(projectConnector(p), anchor);
  }
  if (action.type === 'wb_transform') return withBoardAnchor(projectTransform(p), anchor);
  if (action.type === 'wb_delete') {
    // T5 (prep §3.6): an owned erase; its name is resolved to an earlier kept drawing.
    return withBoardAnchor(
      typeof p.elementId === 'string' && p.elementId.trim()
        ? { fields: { elementId: p.elementId.trim() } }
        : { strip: 'WB_GUARD_PROJECTION' },
      anchor,
    );
  }
  const fields = projectDrawing(action);
  if (!fields) return { strip: 'WB_GUARD_PROJECTION' };
  const { formation, code } = checkedFormation(action.type, p.formation, fields);
  if (code) log.warn(`[Lecture board] ${code}`);
  // T4 (prep §3.5): a known region places the drawing inside its box; an unknown value
  // is dropped (repaired, logged only).
  if (p.region !== undefined) {
    const bounds = typeof p.region === 'string' ? REGION_BOXES[p.region] : undefined;
    if (bounds) {
      placeInRegion(fields, bounds);
      fields.region = p.region;
    } else {
      log.warn('[Lecture board] WB_REGION_UNKNOWN');
    }
  }
  return withBoardAnchor({ fields: formation ? { ...fields, formation } : fields }, anchor);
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

/**
 * GTP DG4-L6 §3.1: phase-local references. A kept drawing whose model `elementId` is a
 * board name registers it (a name used twice → `WB_REF_DUPLICATE`). A connector's
 * `from`/`to` and a delete's or transform's `elementId` must name a drawing EARLIER in the
 * phase that is still on the board; they are rewritten to its minted id. A delete may not
 * remove a drawing of the last step (`WB_DELETE_FINAL`). Returns the failure code, or null.
 */
function resolveBoardRefs(
  actions: readonly Action[],
  order: readonly number[],
  lastStep: ReadonlySet<number>,
  rebuilt: Map<number, Fields>,
  mintedIds: ReadonlyMap<number, string>,
): string | null {
  const declared = new Map<string, number>();
  for (const index of order) {
    const name = (actions[index] as unknown as Fields).elementId;
    if (!mintedIds.has(index) || typeof name !== 'string' || !BOARD_NAME.test(name)) continue;
    if (declared.has(name)) return 'WB_REF_DUPLICATE';
    declared.set(name, index);
  }
  const deleted = new Set<string>();
  const resolve = (name: unknown, at: number): number | string => {
    if (typeof name !== 'string' || !declared.has(name)) return 'WB_REF_UNKNOWN';
    const target = declared.get(name)!;
    if (target >= at) return 'WB_REF_FORWARD';
    if (deleted.has(name)) return 'WB_REF_DELETED';
    return target;
  };
  for (const index of order) {
    const fields = rebuilt.get(index)!;
    const type: string = actions[index]!.type;
    if (type === 'wb_draw_line' && fields.from !== undefined) {
      for (const key of ['from', 'to'] as const) {
        const target = resolve(fields[key], index);
        if (typeof target === 'string') return target;
        fields[key] = mintedIds.get(target);
      }
    } else if (type === 'wb_delete' || type === 'wb_transform') {
      const name = fields.elementId;
      const target = resolve(name, index);
      if (typeof target === 'string') return target;
      if (type === 'wb_delete') {
        if (lastStep.has(target)) return 'WB_DELETE_FINAL';
        deleted.add(name as string);
      }
      fields.elementId = mintedIds.get(target);
    }
  }
  return null;
}

/** GTP DG4-L6 T1: each connector's endpoints from its two targets' final (moved) boxes. */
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
    fields.startX = clamp(segment.startX, SAFE.left, SAFE.right);
    fields.startY = clamp(segment.startY, SAFE.top, SAFE.bottom);
    fields.endX = clamp(segment.endX, SAFE.left, SAFE.right);
    fields.endY = clamp(segment.endY, SAFE.top, SAFE.bottom);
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
 */
export function checkLectureBoardPhase(
  actions: readonly Action[],
  options: { profile?: 'g5.v16' } = {},
): string[] {
  // GTP DG4-L6 (prep §3.1): on the g5.v16 profile a `wb_delete` / `wb_transform` is a
  // step operation like a drawing; without the profile the rule is unchanged.
  const DRAWINGS = options.profile === 'g5.v16' ? V16_OPERATIONS : DEFAULT_DRAWINGS;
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
  if (steps > MAX_STEPS || drawings > MAX_DRAWINGS) issues.push('WB_PHASE_CAP');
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

/** The guard's own strip codes (GTP DG4-L2, g5.v16 profile; codes only, never text). */
export interface LectureBoardGuardFindings {
  codes: string[];
}

export interface NormalizeLectureBoardOptions {
  eligible: boolean;
  logger?: GenerationLogger;
  /**
   * GTP DG4-L2 (owner d-14): `g5.v16` — the checked board's profile, which never deletes
   * speech. Absent → the default profile, byte for byte as before.
   */
  profile?: 'g5.v16';
  /** g5.v16 profile: the codes of what the guard removed, on every call (`[]` when none). */
  onBoardFindings?: (findings: LectureBoardGuardFindings) => void;
}

/**
 * GTP DG4-L2: the g5.v16 guard profile. The same phase rules as the default profile, but
 * the narration always stands (D-5): whatever fails, only `wb_*` Actions are removed.
 * - ineligible slide, a video before the phase, or an invalid final sequence → every
 *   `wb_*` goes, speech kept;
 * - any drawing that does not project, or a step with more than 4 drawings → the whole
 *   board goes, speech kept (lead R-310 Q4);
 * - a drawing run with no speech after it, a step after the phase's cue, or a step past
 *   the caps → that step's drawings go, its speech stays.
 */
function normalizeLectureBoardV16(
  actions: readonly Action[],
  options: NormalizeLectureBoardOptions,
): Action[] {
  const log = options.logger ?? noopGenerationLogger;
  const codes: string[] = [];
  const speechOnly = (code: string): Action[] => {
    const hadBoard = actions.some(isBoard);
    if (hadBoard) codes.push(code);
    return actions.filter((action) => !isBoard(action));
  };
  // Reported on EVERY call, empty codes included, so a clean corrective retry or trim
  // replaces an earlier attempt's codes (the screen reads empty codes as no guard strip).
  const report = (result: Action[]): Action[] => {
    if (codes.length > 0) log.warn(`[Lecture board] ${codes.join(',')}`);
    options.onBoardFindings?.({ codes: [...codes] });
    return result;
  };

  const steps = stepsOf(actions);
  if (!options.eligible) return report(speechOnly('WB_GUARD_INELIGIBLE'));

  const rebuilt = new Map<number, Fields>();
  for (const step of steps) {
    if (step.drawings.length > MAX_STEP_DRAWINGS) {
      return report(speechOnly('WB_GUARD_STEP_TOO_LONG'));
    }
    for (const index of step.drawings) {
      const projected = projectDrawingV16(actions[index]!, log);
      if ('strip' in projected) return report(speechOnly(projected.strip));
      rebuilt.set(index, projected.fields);
    }
  }

  let kept = steps.filter((step) => step.speech.length > 0);
  if (kept.length < steps.length) codes.push('WB_GUARD_NO_SPEECH');
  const start = kept[0]?.drawings[0];
  if (start !== undefined) {
    if (actions.slice(0, start).some((action) => action.type === 'play_video')) {
      return report(speechOnly('WB_GUARD_VIDEO_BEFORE'));
    }
    const end = actions.findIndex((a, i) => i > start && a.type !== 'speech' && !isBoard(a));
    const inPhase = kept.filter((step) => end === -1 || step.drawings[0]! < end);
    if (inPhase.length < kept.length) codes.push('WB_GUARD_AFTER_CUE');
    kept = inPhase;
    let drawings = 0;
    const capped = kept.findIndex(
      (step, n) => n >= MAX_STEPS || (drawings += step.drawings.length) > MAX_DRAWINGS,
    );
    if (capped !== -1) {
      codes.push('WB_GUARD_CAP');
      kept = kept.slice(0, capped);
    }
  }

  // Only board Actions are ever removed: every model wb_* goes, the kept steps' drawings
  // come back rebuilt.
  const removed = new Set<number>();
  actions.forEach((action, index) => isBoard(action) && removed.add(index));
  kept.forEach((step) => step.drawings.forEach((index) => removed.delete(index)));
  const keptDrawings = kept.flatMap((step) => step.drawings);
  // A drawing gets its minted `wb_N` id; a delete or a transform names its target's.
  const mintedIds = new Map<number, string>();
  for (const index of keptDrawings) {
    if (actions[index]!.type.startsWith('wb_draw_')) {
      mintedIds.set(index, `wb_${mintedIds.size + 1}`);
    }
  }
  const refCode = resolveBoardRefs(
    actions,
    keptDrawings,
    new Set(kept.at(-1)?.drawings ?? []),
    rebuilt,
    mintedIds,
  );
  if (refCode) return report(speechOnly(refCode));
  spaceByRegion(keptDrawings, rebuilt);
  shiftOverlappingLines(keptDrawings, (index) => rebuilt.get(index));
  placeConnectors(keptDrawings, rebuilt, new Map([...mintedIds].map(([index, id]) => [id, index])));

  const first = kept[0]?.drawings[0];
  const last = kept.length > 0 ? kept[kept.length - 1]!.speech.at(-1) : undefined;
  const result: Action[] = [];
  actions.forEach((action, index) => {
    if (index === first) result.push(minted('wb_open'));
    if (!removed.has(index)) {
      const fields = rebuilt.get(index);
      const id = mintedIds.get(index);
      result.push(
        fields ? minted(action.type, { ...fields, ...(id ? { elementId: id } : {}) }) : action,
      );
    }
    if (index === last) result.push(minted('wb_clear'), minted('wb_close'));
  });

  if (checkLectureBoardPhase(result, { profile: 'g5.v16' }).length > 0) {
    codes.push('WB_GUARD_SEQUENCE_INVALID');
    return report(result.filter((action) => !isBoard(action)));
  }
  log.info(`[Lecture board] v16 steps=${kept.length} drawings=${mintedIds.size}`);
  return report(result);
}

/** §5.4 steps 1–9 on a board-taught slide's parsed Actions. */
export function normalizeLectureBoard(
  actions: readonly Action[],
  options: NormalizeLectureBoardOptions,
): Action[] {
  if (options.profile === 'g5.v16') return normalizeLectureBoardV16(actions, options);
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
