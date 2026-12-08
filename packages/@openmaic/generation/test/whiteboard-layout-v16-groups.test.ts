/**
 * Vertical expandable whiteboard, P2c (plan v1.4 §4.4, §4.5, §4.13; guard stages 4 to 7): the
 * groups of a g5.v16 lecture board, the layout sequence, the final detection pass and the
 * evidence.
 *
 * Every expectation is stated by hand from the plan's rules, with its arithmetic beside it.
 * Where a case turns on whether two drawings cover each other, the measure it turns on (a
 * shared width, a length inside a region, a span) is also taken by a point-sampling
 * reference written here, which reads no geometry function of the product.
 *
 * Conventions of the cases. A formula's box is exactly the box it is written with. `at(name)`
 * is the stored drawing of the written name. Each inner list of `lay([...])` is one board
 * step: its drawings, then a sentence.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  BOARD_ELEMENT_ID,
  BOARD_GROUP_ID,
  boardStateAt,
  type Action,
  type BoardBox,
} from '@openmaic/dsl';
import * as generation from '@openmaic/generation';
import {
  checkLectureBoardPhase,
  isRoutineBoardGuardCode,
  normalizeLectureBoard,
  type LectureBoardGuardDetail,
  type LectureBoardGuardFindings,
  type LectureBoardGuardSummaryEntry,
} from '@openmaic/generation';

// The layout itself is not a part of the package's surface: this test reads it from the source.
import { boardMaterialPairKeysV16 } from '../src/whiteboard-layout-v16.js';

type Fields = Record<string, unknown>;

let n = 0;
const speech = (): Action => ({ id: `s${++n}`, type: 'speech', text: 'نشرح هذه الخطوة.' });
const op = (type: string, fields: Fields): Action =>
  ({ id: `m${++n}`, type, ...fields }) as unknown as Action;
/** A formula `width` × `height` (400 × 80 when not given) at (x, y). */
const formula = (name: string, x: number, y: number, extra: Fields = {}): Action =>
  op('wb_draw_latex', { elementId: name, latex: 'x = 1', x, y, ...extra });
const text = (name: string, content: string, x: number, y: number, extra: Fields = {}): Action =>
  op('wb_draw_text', { elementId: name, content, x, y, ...extra });
const line = (
  name: string,
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  extra: Fields = {},
): Action => op('wb_draw_line', { elementId: name, startX, startY, endX, endY, ...extra });
/** A point marker `size` across whose box starts at (x, y). */
const dot = (name: string, x: number, y: number, size = 10, extra: Fields = {}): Action =>
  op('wb_draw_shape', {
    elementId: name,
    shape: 'circle',
    x,
    y,
    width: size,
    height: size,
    ...extra,
  });
const link = (name: string, from: string, to: string, extra: Fields = {}): Action =>
  op('wb_draw_line', { elementId: name, from, to, ...extra });
const refer = (...names: string[]): Action => op('wb_refer', { elementIds: names });

const MOVE = 'WB_LAYOUT_GROUP_MOVE';
const REFLOW = 'WB_LAYOUT_REFLOW';
const UNRESOLVED = 'WB_LAYOUT_UNRESOLVED';
const AMBIGUOUS = 'WB_GROUP_AMBIGUOUS';
const FALLBACK = 'WB_GROUP_FALLBACK';
const CAMERA = 'WB_CAMERA_TARGET_OVERSIZED';
const LAYOUT_EVIDENCE = /^WB_(LAYOUT|GROUP|CAMERA)_/;

function guard(input: readonly Action[]) {
  let findings: LectureBoardGuardFindings = { codes: [] };
  const out = normalizeLectureBoard(input, {
    eligible: true,
    profile: 'g5.v16',
    onBoardFindings: (found) => {
      findings = found;
    },
  });
  return { out, findings, stored: out as unknown as Fields[] };
}

/** A board of steps through the guard, read back by the written names. */
function lay(steps: readonly (readonly Action[])[]) {
  const input: Action[] = [speech()];
  for (const step of steps) input.push(...step, speech());
  const { out, findings, stored } = guard(input);
  const details: LectureBoardGuardDetail[] = findings.details ?? [];
  const dropped = new Set(details.filter((d) => d.outcome === 'dropped').map((d) => d.actionIndex));
  const names = (input as unknown as Fields[])
    .filter((a, index) => String(a.type).startsWith('wb_draw_') && !dropped.has(index))
    .map((a) => String(a.elementId));
  const drawn = stored.filter((a) => String(a.type).startsWith('wb_draw_'));
  expect(drawn).toHaveLength(names.length);
  const at = (name: string): Fields => drawn[names.indexOf(name)]!;
  const nameOf = (id: unknown): string =>
    names[drawn.findIndex((a) => a.elementId === id)] ?? String(id);
  /** `[name, code, rule, …]` of the group and layout evidence, in the order it is listed. */
  const evidence = details
    .filter((d) => LAYOUT_EVIDENCE.test(d.code))
    .map((d): unknown[] => {
      const corrected = d.corrected ?? {};
      const row: unknown[] = [nameOf(d.mintedId), d.code, d.rule];
      if (d.code === MOVE) row.push([corrected.dx, corrected.dy]);
      else if (Array.isArray(corrected.elementIds)) row.push(corrected.elementIds.map(nameOf));
      return row;
    });
  return {
    input,
    out,
    stored,
    findings,
    details,
    evidence,
    at,
    nameOf,
    /** `[x, y, width, height]` of a text, a formula, a table or a marker. */
    box: (name: string): number[] =>
      ['x', 'y', 'width', 'height'].map((key) => at(name)[key] as number),
    /** `[startX, startY, endX, endY]` of a line or a connector. */
    ends: (name: string): number[] =>
      ['startX', 'startY', 'endX', 'endY'].map((key) => at(name)[key] as number),
    group: (name: string): unknown => at(name).groupId,
    groups: Object.fromEntries(names.map((name, k) => [name, drawn[k]!.groupId])),
    summary: findings.summary ?? [],
  };
}
const valid = (out: readonly Action[]) => checkLectureBoardPhase(out, { profile: 'g5.v16' });
/** Minted action ids differ from run to run; nothing else may. */
const withoutIds = (value: unknown): string =>
  JSON.stringify(value).replace(/"id":"[^"]*"/g, '"id":"#"');

// ── The point-sampling reference ────────────────────────────────────────────────────────
// It answers "how much of this is inside that" by testing points one by one. It shares no
// code with the product's predicates: only the definitions of the plan's shape table.

/** The ink region of a content box: inset by `min(8, width ÷ 4, height ÷ 4)` on each side. */
const inkOf = (box: BoardBox): BoardBox => {
  const m = Math.min(8, box.width / 4, box.height / 4);
  return { x: box.x + m, y: box.y + m, width: box.width - 2 * m, height: box.height - 2 * m };
};
const inside = (box: BoardBox, x: number, y: number): boolean =>
  x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height;
const distanceTo = (box: BoardBox, x: number, y: number): number =>
  Math.hypot(
    Math.max(box.x - x, 0, x - (box.x + box.width)),
    Math.max(box.y - y, 0, y - (box.y + box.height)),
  );
/** The shared width, height and area of two boxes, counted on a grid of 0.1. */
function sampledShare(a: BoardBox, b: BoardBox): { width: number; height: number; area: number } {
  const step = 0.1;
  const columns = new Set<number>();
  const rows = new Set<number>();
  let cells = 0;
  for (let i = 0; i * step < a.width; i += 1) {
    for (let j = 0; j * step < a.height; j += 1) {
      // The centre of one cell of `a`.
      const x = a.x + (i + 0.5) * step;
      const y = a.y + (j + 0.5) * step;
      if (!inside(b, x, y)) continue;
      columns.add(i);
      rows.add(j);
      cells += 1;
    }
  }
  return { width: columns.size * step, height: rows.size * step, area: cells * step * step };
}
/** The length of a stroke's centre line within `half` of `region`, walked in steps of 0.01. */
function sampledLength(
  [startX, startY, endX, endY]: readonly number[],
  half: number,
  region: BoardBox,
): number {
  const total = Math.hypot(endX! - startX!, endY! - startY!);
  const steps = Math.round(total / 0.01);
  let within = 0;
  for (let k = 0; k < steps; k += 1) {
    const t = (k + 0.5) / steps;
    const x = startX! + (endX! - startX!) * t;
    const y = startY! + (endY! - startY!) * t;
    if (distanceTo(region, x, y) <= half) within += 1;
  }
  return (within * total) / steps;
}
/** The spans on x and on y of the part of a disc that lies inside `region`, on a grid of 0.01. */
function sampledDisc(
  cx: number,
  cy: number,
  r: number,
  region: BoardBox,
): { x: number; y: number } {
  const step = 0.01;
  let [left, right, top, bottom] = [Infinity, -Infinity, Infinity, -Infinity];
  for (let x = cx - r; x <= cx + r; x += step) {
    for (let y = cy - r; y <= cy + r; y += step) {
      if (Math.hypot(x - cx, y - cy) > r || !inside(region, x, y)) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  return right < left ? { x: 0, y: 0 } : { x: right - left, y: bottom - top };
}

describe('P2c membership: one candidate rule, six signals in priority order (plan §4.4.1)', () => {
  it('signal 1 (declared region) decides before signal 6 (same step, same lane)', () => {
    const board = lay([
      [formula('f', 60, 40)],
      [line('ax', 560, 480, 940, 480, { region: 'graph' })],
      // `t` stands in the left half of this step, where `h` already started a group
      // (signal 6), and it declares the region of the axis (signal 1): the axis wins.
      [
        formula('h', 60, 300),
        text('t', 'ميل', 60, 400, { region: 'graph', width: 120, height: 40, fontSize: 20 }),
      ],
    ]);
    expect(board.groups).toEqual({ f: 'wbg_1', ax: 'wbg_2', h: 'wbg_3', t: 'wbg_2' });
    expect(board.evidence).toEqual([]);
    expect(board.box('t')).toEqual([60, 400, 120, 40]);
  });

  it('signal 2 (authored connector) decides before signal 6', () => {
    const board = lay([
      [formula('e', 60, 40)],
      // `d` stands in the right half with `y`, and it is an end of a connector from `e`.
      [formula('y', 560, 40), formula('d', 560, 200), link('to_d', 'e', 'd')],
    ]);
    expect(board.groups).toEqual({ e: 'wbg_1', y: 'wbg_2', d: 'wbg_1', to_d: 'wbg_1' });
    expect(board.evidence).toEqual([]);
  });

  it('signal 3 (label of a point) decides before signal 6', () => {
    const board = lay([
      [dot('p', 600, 200)],
      // `lab` is one character, 4 units right of the point, in the step and half of `q`.
      [formula('q', 560, 300), text('lab', 'أ', 615, 195, { width: 40, height: 30, fontSize: 18 })],
    ]);
    expect(board.groups).toEqual({ p: 'wbg_1', q: 'wbg_2', lab: 'wbg_1' });
    expect(board.evidence).toEqual([]);
  });

  it('signal 4 (heading) decides before signal 6', () => {
    const board = lay([
      // The heading `t` is in the right half; the formula right after it is in the left
      // half, where `x1` already stands.
      [
        formula('x1', 60, 40),
        text('t', 'العنوان', 560, 40, { width: 400, height: 40, fontSize: 20 }),
        formula('f', 60, 200),
      ],
    ]);
    expect(board.groups).toEqual({ x1: 'wbg_1', t: 'wbg_2', f: 'wbg_2' });
    expect(board.evidence).toEqual([]);
  });

  it('signal 5 (geometry on a diagram) decides before signal 6', () => {
    const board = lay([
      [line('ax', 560, 480, 940, 480)],
      // `ay` crosses the first axis; in its own step it stands in the half of `z`.
      [formula('z', 560, 40), line('ay', 600, 500, 600, 300)],
    ]);
    expect(board.groups).toEqual({ ax: 'wbg_1', z: 'wbg_2', ay: 'wbg_1' });
    expect(board.evidence).toEqual([]);
  });

  const twoPoints = [[dot('m1', 100, 100)], [dot('m2', 300, 100)]];
  it('inside one signal the nearest candidate wins; the other group stays its own', () => {
    // The points' boxes are x 100–110 and x 300–310. The line's box, its width included, is
    // x 129–271: 19 from the first point and 29 from the second, both within 40.
    const board = lay([...twoPoints, [line('l', 130, 105, 270, 105)]]);
    expect(board.groups).toEqual({ m1: 'wbg_1', m2: 'wbg_2', l: 'wbg_1' });
    expect(board.evidence).toEqual([]);
  });

  it('an exact tie joins none: a group of one, and WB_GROUP_AMBIGUOUS (not routine)', () => {
    // x 119–291: 9 from each point.
    const board = lay([...twoPoints, [line('l', 120, 105, 290, 105)]]);
    expect(board.groups).toEqual({ m1: 'wbg_1', m2: 'wbg_2', l: 'wbg_3' });
    expect(board.evidence).toEqual([['l', AMBIGUOUS, 'group.tie']]);
    expect(isRoutineBoardGuardCode(AMBIGUOUS)).toBe(false);
    // Nothing moved, and the detail shows the drawing and its group.
    expect(board.ends('l')).toEqual([120, 105, 290, 105]);
    expect(board.details[0]).toMatchObject({
      outcome: 'corrected',
      mintedId: 'wb_3',
      corrected: { startX: 120, startY: 105, endX: 290, endY: 105, groupId: 'wbg_3' },
    });
  });

  it('one unit nearer to one side is no tie', () => {
    // x 119–290: 9 from the first point, 10 from the second.
    const board = lay([...twoPoints, [line('l', 120, 105, 289, 105)]]);
    expect(board.groups.l).toBe('wbg_1');
    expect(board.evidence).toEqual([]);
  });

  it('a region with no group yet starts one, and later drawings of that region find it, in any step and any half', () => {
    const board = lay([
      [line('ax', 560, 480, 940, 480, { region: 'graph' })],
      [formula('f', 60, 40)],
      // 28 characters, in the left half, two steps later: not a label, not in the lane.
      [
        text('note', 'ملاحظة طويلة عن الرسم البياني', 60, 300, {
          region: 'graph',
          width: 400,
          height: 40,
          fontSize: 20,
        }),
      ],
      [formula('l1', 60, 400, { region: 'compare_left' })],
      // Either comparison region finds the group of the other.
      [formula('r1', 560, 400, { region: 'compare_right' })],
    ]);
    expect(board.groups).toEqual({
      ax: 'wbg_1',
      f: 'wbg_2',
      note: 'wbg_1',
      l1: 'wbg_3',
      r1: 'wbg_3',
    });
    expect(board.evidence).toEqual([]);
  });

  it('a heading: a reference between the two does not count; another step, or no formula after it, is no heading', () => {
    const across = lay([
      [formula('x', 60, 40)],
      [
        text('t', 'عنوان', 560, 40, { width: 400, height: 40, fontSize: 20 }),
        refer('x'),
        formula('f', 60, 200),
      ],
    ]);
    // Without the heading `f` would start a group of its own in the left half of its step.
    expect(across.groups).toEqual({ x: 'wbg_1', t: 'wbg_2', f: 'wbg_2' });

    const twoSteps = lay([
      [text('t', 'عنوان', 560, 40, { width: 400, height: 40, fontSize: 20 })],
      [formula('f', 60, 200)],
    ]);
    expect(twoSteps.groups).toEqual({ t: 'wbg_1', f: 'wbg_2' });

    // A table is headed as a formula is.
    const table = lay([
      [
        text('t', 'جدول القيم', 560, 40, { width: 400, height: 40, fontSize: 20 }),
        op('wb_draw_table', {
          elementId: 'tb',
          data: [
            ['x', 'y'],
            ['0', '8'],
          ],
          x: 60,
          y: 200,
        }),
      ],
    ]);
    expect(table.groups).toEqual({ t: 'wbg_1', tb: 'wbg_1' });
  });

  it('label-class content: a text of 16 characters or a coordinate pair; 17 characters is a line of the board', () => {
    // A text in a later step, 10 right of a point: only label-class content joins the point.
    const beside = (content: string) =>
      lay([
        [dot('p', 300, 300)],
        [text('t', content, 320, 290, { width: 300, height: 30, fontSize: 18 })],
      ]).groups;
    expect(beside('abcdefghijklmnop')).toEqual({ p: 'wbg_1', t: 'wbg_1' });
    expect(beside('abcdefghijklmnopq')).toEqual({ p: 'wbg_1', t: 'wbg_2' });
    // A coordinate pair of 19 characters is still a coordinate pair.
    expect(beside('(1234567، 12345678)')).toEqual({ p: 'wbg_1', t: 'wbg_1' });
  });

  it('each connector row: both ends in one group; two groups; an explicit group', () => {
    // Both ends in one group: that group.
    const inside1 = lay([[formula('a', 60, 40), formula('b', 60, 200), link('ab', 'a', 'b')]]);
    expect(inside1.groups).toEqual({ a: 'wbg_1', b: 'wbg_1', ab: 'wbg_1' });
    // Two drawings with no name that a connector joins are one group by signal 2, in any
    // step and any half, so the connector between them is in it too.
    const joined = lay([[formula('a', 60, 40)], [formula('b', 560, 40)], [link('ab', 'a', 'b')]]);
    expect(joined.groups).toEqual({ a: 'wbg_1', b: 'wbg_1', ab: 'wbg_1' });
    // Ends in two groups (here: two names): a group of its own. It joins neither and merges
    // nothing.
    const between = lay([
      [formula('a', 60, 40, { groupId: 'left' })],
      [formula('b', 560, 40, { groupId: 'right' })],
      [link('ab', 'a', 'b')],
    ]);
    expect(between.groups).toEqual({ a: 'wbg_1', b: 'wbg_2', ab: 'wbg_3' });
    expect(between.evidence).toEqual([]);
    // An explicit group that holds a drawing, with one end in another group: the connector
    // is in the group it names, and the span is recorded (routine).
    const spanning = lay([
      [
        formula('a', 60, 40, { groupId: 'first' }),
        formula('b', 60, 200, { groupId: 'second' }),
        link('ab', 'a', 'b', { groupId: 'second' }),
      ],
    ]);
    expect(spanning.groups).toEqual({ a: 'wbg_1', b: 'wbg_2', ab: 'wbg_2' });
    expect(spanning.evidence).toEqual([['ab', FALLBACK, 'group.connector-span']]);
    expect(isRoutineBoardGuardCode(FALLBACK)).toBe(true);
    // Every drawing has a name here, so the summary holds the span alone.
    expect(spanning.summary).toEqual([
      {
        code: FALLBACK,
        count: 1,
        rules: ['group.connector-span'],
        elementIds: ['wb_3'],
        outcome: 'corrected',
      },
    ]);
    // A connector alone under its name records nothing, though both ends are outside it.
    const alone = lay([
      [formula('a', 60, 40), formula('b', 60, 200), link('ab', 'a', 'b', { groupId: 'solo' })],
    ]);
    expect(alone.groups).toEqual({ a: 'wbg_1', b: 'wbg_1', ab: 'wbg_2' });
    expect(alone.evidence).toEqual([]);
  });

  it('the order among the first three signals: a region before a connector, a connector before a label, a region before a diagram', () => {
    // 1 before 2: `d` declares the region of the axis and is an end of a connector from `e`.
    const region = lay([
      [line('ax', 560, 480, 940, 480, { region: 'graph' })],
      [formula('e', 60, 40)],
      [formula('d', 60, 300, { region: 'graph' }), link('ed', 'e', 'd')],
    ]);
    // The connector's two ends are then in two groups: it is a group of its own.
    expect(region.groups).toEqual({ ax: 'wbg_1', e: 'wbg_2', d: 'wbg_1', ed: 'wbg_3' });

    // 2 before 3: `t` is a one-character label 4 right of the point, and an end of a
    // connector from `e`.
    const connected = lay([
      [formula('e', 60, 40)],
      [dot('p', 600, 300)],
      [text('t', 'أ', 615, 295, { width: 40, height: 30, fontSize: 18 }), link('et', 'e', 't')],
    ]);
    expect(connected.groups).toEqual({ e: 'wbg_1', p: 'wbg_2', t: 'wbg_1', et: 'wbg_1' });

    // 1 before 5: a line that crosses the diagram of two named lines and declares the region
    // of another line.
    const declared = lay([
      [
        line('a1', 100, 300, 300, 300, { groupId: 'left' }),
        line('a2', 100, 300, 100, 100, { groupId: 'left' }),
      ],
      [line('gx', 600, 480, 900, 480, { region: 'graph' })],
      [line('l', 150, 200, 250, 200, { region: 'graph' })],
    ]);
    expect(declared.groups).toEqual({ a1: 'wbg_1', a2: 'wbg_1', gx: 'wbg_2', l: 'wbg_2' });
  });

  it('explicit membership is authoritative: detection never splits a named group, never merges two, and may add to one', () => {
    const board = lay([
      [
        // A heading and its formula under two names: detection would join them.
        text('t', 'عنوان', 60, 40, { width: 400, height: 40, fontSize: 20, groupId: 'alpha' }),
        formula('f', 60, 100, { groupId: 'beta' }),
        // No name, in their half of the step: both named groups are candidates (signal 6).
        // `f` ends at y 180, 120 above it; the nearest drawing of `alpha` is `t`, which
        // ends at y 80, 220 above it. It joins the nearer one.
        formula('u', 60, 300),
      ],
      // A point far from `t`, under its name: one group with it, whatever the distance.
      [dot('p', 900, 500, 10, { groupId: 'alpha' })],
    ]);
    expect(board.groups).toEqual({ t: 'wbg_1', f: 'wbg_2', u: 'wbg_2', p: 'wbg_1' });
    expect(board.evidence).toEqual([]);
    // Only the one drawing with no name is counted as left to detection.
    expect(board.summary).toEqual([
      {
        code: FALLBACK,
        count: 1,
        rules: ['group.missing'],
        elementIds: ['wb_3'],
        outcome: 'corrected',
      },
    ]);
  });
});

describe('P2c signal 5: geometry on a diagram (plan §4.4.1, L-2)', () => {
  // The two axes: their boxes, stroke width included, are x 559–941 at y 479–481 and
  // x 599–601 at y 99–501. The hull of the two is x 559–941, y 99–501.
  const axes = [line('ax', 560, 480, 940, 480), line('ay', 600, 500, 600, 100)];

  it('axes in step 1, a plotted line in step 2 and a point in step 3, with no names and no regions: one group, and nothing moves', () => {
    const board = lay([axes, [line('plot', 580, 460, 900, 140)], [dot('p', 745, 290)]]);
    expect(board.groups).toEqual({ ax: 'wbg_1', ay: 'wbg_1', plot: 'wbg_1', p: 'wbg_1' });
    expect(board.evidence).toEqual([]);
    expect(board.ends('ax')).toEqual([560, 480, 940, 480]);
    expect(board.ends('ay')).toEqual([600, 500, 600, 100]);
    expect(board.ends('plot')).toEqual([580, 460, 900, 140]);
    expect(board.box('p')).toEqual([745, 290, 10, 10]);
    // The four were left to detection: counted, and nothing else is reported.
    expect(board.findings).toEqual({
      codes: [],
      summary: [
        {
          code: FALLBACK,
          count: 4,
          rules: ['group.missing'],
          elementIds: ['wb_1', 'wb_2', 'wb_3', 'wb_4'],
          outcome: 'corrected',
        },
      ],
    });
  });

  it('a free line 40 units under the hull joins it; 41 units under it does not', () => {
    // The hull ends at y 501. A line 2 wide at y 542 has its box at y 541–543: 40 away. At
    // y 543 its box is y 542–544: 41 away.
    const near = lay([axes, [line('l', 600, 542, 800, 542)]]);
    expect(near.groups.l).toBe('wbg_1');
    const far = lay([axes, [line('l', 600, 543, 800, 543)]]);
    expect(far.groups).toEqual({ ax: 'wbg_1', ay: 'wbg_1', l: 'wbg_2' });
    expect(far.evidence).toEqual([]);
    expect(far.ends('l')).toEqual([600, 543, 800, 543]);
  });

  it('a line equally near two hulls is a group of one with WB_GROUP_AMBIGUOUS', () => {
    // Two diagrams under two names; a line with no name that crosses a line of each: 0 from
    // each group's nearest member.
    const board = lay([
      [
        line('a1', 100, 300, 300, 300, { groupId: 'left' }),
        line('a2', 100, 300, 100, 100, { groupId: 'left' }),
      ],
      [
        line('b1', 600, 300, 800, 300, { groupId: 'right' }),
        line('b2', 600, 300, 600, 100, { groupId: 'right' }),
      ],
      [line('across', 50, 200, 650, 200)],
    ]);
    expect(board.groups).toEqual({
      a1: 'wbg_1',
      a2: 'wbg_1',
      b1: 'wbg_2',
      b2: 'wbg_2',
      across: 'wbg_3',
    });
    // The tie, and then what a line alone on two diagrams is: reported on each of them,
    // and never moved. Inside the first hull (x 99–301) it runs x 98–302, 204 units; inside
    // the second (x 599–801) x 598–650, 52 units.
    expect(board.evidence).toEqual([
      ['across', AMBIGUOUS, 'group.tie'],
      ['across', UNRESOLVED, 'layout.diagram-overlap', ['across', 'a1']],
      ['across', UNRESOLVED, 'layout.diagram-overlap', ['across', 'b1']],
    ]);
    expect(board.ends('across')).toEqual([50, 200, 650, 200]);
    const hull = (x: number): BoardBox => ({ x, y: 99, width: 202, height: 202 });
    expect(sampledLength([50, 200, 650, 200], 1, hull(99))).toBeCloseTo(204, 1);
    expect(sampledLength([50, 200, 650, 200], 1, hull(599))).toBeCloseTo(52, 1);
  });

  it('a line that crosses one diagram and is 98 from the other joins the one it crosses', () => {
    const board = lay([
      [
        line('a1', 100, 300, 300, 300, { groupId: 'left' }),
        line('a2', 100, 300, 100, 100, { groupId: 'left' }),
      ],
      [
        line('b1', 600, 300, 800, 300, { groupId: 'right' }),
        line('b2', 600, 300, 600, 100, { groupId: 'right' }),
      ],
      // It crosses `b2` (0 away) and both hulls; the nearest line of `left` is `a1`, 98 under it.
      [line('across', 250, 200, 650, 200)],
    ]);
    expect(board.groups.across).toBe('wbg_2');
    // With that line the second diagram's hull starts at x 249 and shares 52 × 202 with the
    // first one (x 99–301): two diagrams over each other. The later group moves down whole,
    // under the first one's bounds: its top, 100, goes to 300 + 8 = 308, by 208.
    expect(board.evidence).toEqual([['b1', MOVE, 'layout.group-down', [0, 208]]]);
    expect(board.ends('b1')).toEqual([600, 508, 800, 508]);
    expect(board.ends('b2')).toEqual([600, 508, 600, 308]);
    expect(board.ends('across')).toEqual([250, 408, 650, 408]);
    expect(board.ends('a1')).toEqual([100, 300, 300, 300]);
  });
});

const LONG = 'نعوّض قيمة س في المعادلة ثم نجمع الحدود المتشابهة ونبسّط الناتج خطوة بعد خطوة';

describe('P2c movement (i) and (ii): a label takes its own size, and is nudged up by at most 40 (plan §4.4.2, step 3)', () => {
  // An axis at y 480, 2 wide: its top is 479. A label 40 high that it covers has one
  // candidate place: its top at 479 − 8 − 40 = 431.
  const axis = line('ax', 560, 480, 940, 480);
  const label = (name: string, x: number, y: number, extra: Fields = {}) =>
    text(name, '(0، 1)', x, y, { width: 100, height: 40, fontSize: 24, ...extra });

  it('a label with a written size is not fitted; covered by its axis, it is nudged to the free place just above', () => {
    // Written at y 470: its ink (8 inside) is y 478–502, and the axis runs through it.
    const board = lay([[axis, label('t', 600, 470)]]);
    expect(board.box('t')).toEqual([600, 431, 100, 40]);
    expect(board.ends('ax')).toEqual([560, 480, 940, 480]);
    expect(board.evidence).toEqual([['t', REFLOW, 'layout.label-nudge']]);
    expect(board.details[0]).toMatchObject({
      original: { x: 600, y: 470, width: 100, height: 40 },
      corrected: { x: 600, y: 431, width: 100, height: 40, groupId: 'wbg_1' },
    });
  });

  it('the nudge is up by at most 40: exactly 40 is taken, 41 is not, and the label is then kept and reported', () => {
    // From y 471 the free place is 40 up.
    expect(lay([[axis, label('t', 600, 471)]]).box('t')).toEqual([600, 431, 100, 40]);
    // From y 472 (ink y 480–504, the axis still inside its widened edge) it is 41 up.
    const far = lay([[axis, label('t', 600, 472)]]);
    expect(far.box('t')).toEqual([600, 472, 100, 40]);
    expect(far.evidence).toEqual([['t', UNRESOLVED, 'layout.label-no-room', ['ax', 't']]]);
  });

  it('the nudge is only into a free place: with a second line through the place above, the label stays and is reported', () => {
    const board = lay([[axis, line('upper', 560, 450, 940, 450), label('t', 600, 470)]]);
    // At y 431 its ink would be y 439–463, and the upper line runs through it.
    expect(board.box('t')).toEqual([600, 470, 100, 40]);
    expect(board.evidence).toEqual([['t', UNRESOLVED, 'layout.label-no-room', ['ax', 't']]]);
  });

  it('labels are taken in authored order, and a nudged label counts at its new place for the next one', () => {
    const board = lay([
      [
        axis,
        line('lower', 560, 530, 940, 530),
        label('l1', 600, 470),
        // Covered by the lower line (top 529): its place is 529 − 8 − 40 = 481, x 650–750.
        // That place shares 50 × 29 with where `l1` was written (y 470–510), and nothing
        // with where `l1` stands after its own nudge (y 431–471).
        label('l2', 650, 520),
      ],
    ]);
    expect(board.box('l1')).toEqual([600, 431, 100, 40]);
    expect(board.box('l2')).toEqual([650, 481, 100, 40]);
    expect(board.evidence).toEqual([
      ['l1', REFLOW, 'layout.label-nudge'],
      ['l2', REFLOW, 'layout.label-nudge'],
    ]);
    expect(
      sampledShare(
        { x: 650, y: 481, width: 100, height: 40 },
        { x: 600, y: 470, width: 100, height: 40 },
      ),
    ).toMatchObject({
      width: expect.closeTo(50, 1),
      height: expect.closeTo(29, 1),
    });
  });

  // Review of P2c, finding 1. The other order: the nudge of a LATER label frees the place an
  // earlier label was refused. The labels still covered are taken again until a round moves
  // none, so the first pass already gives what a second pass would.
  it('a later label’s nudge frees the place an earlier label was refused: both stand clear after one pass, and a second pass moves nothing', () => {
    const board = lay([
      [
        axis,
        // A second line at y 420: its top is 419.
        line('up', 560, 420, 940, 420),
        // Covered by the axis: its place is y 431–471, x 600–700.
        label('l1', 600, 470),
        // Covered by `up`: its place is 419 − 8 − 40 = 371, x 650–750. That place is free.
        text('l2', '(0، 2)', 650, 400, { width: 100, height: 40, fontSize: 24 }),
      ],
    ]);
    // In its turn `l1` is refused: at y 431–471 it would share 50 × 9 with `l2` as written
    // (y 400–440). Then `l2` goes up to 371, and `l1` is taken again: its place is free now.
    expect(
      sampledShare(
        { x: 600, y: 431, width: 100, height: 40 },
        { x: 650, y: 400, width: 100, height: 40 },
      ),
    ).toMatchObject({
      width: expect.closeTo(50, 1),
      height: expect.closeTo(9, 1),
    });
    expect(board.box('l2')).toEqual([650, 371, 100, 40]);
    expect(board.box('l1')).toEqual([600, 431, 100, 40]);
    expect(board.ends('ax')).toEqual([560, 480, 940, 480]);
    expect(board.ends('up')).toEqual([560, 420, 940, 420]);
    // Each label moved once, in the order the moves were made; nothing is left to report.
    expect(board.evidence).toEqual([
      ['l2', REFLOW, 'layout.label-nudge'],
      ['l1', REFLOW, 'layout.label-nudge'],
    ]);
    // The same board again: every field is the same, and no movement is recorded.
    const again = guard(board.out);
    expect(withoutIds(again.out)).toBe(withoutIds(board.out));
    expect((again.findings.details ?? []).filter((d) => LAYOUT_EVIDENCE.test(d.code))).toEqual([]);
  });

  it('a label that no round can place stays covered and is reported once, however many labels move around it', () => {
    const board = lay([
      [
        axis,
        line('up', 560, 420, 940, 420),
        // Its place above the axis (y 431–471) is crossed by a third line at y 450.
        line('mid', 560, 450, 940, 450),
        label('l1', 600, 470),
        text('l2', '(0، 2)', 650, 400, { width: 100, height: 40, fontSize: 24 }),
      ],
    ]);
    expect(board.box('l2')).toEqual([650, 371, 100, 40]);
    expect(board.box('l1')).toEqual([600, 470, 100, 40]);
    expect(board.evidence).toEqual([
      ['l1', UNRESOLVED, 'layout.label-no-room', ['ax', 'l1']],
      ['l2', REFLOW, 'layout.label-nudge'],
    ]);
  });

  it('a text label with no width takes its own size only when its default box covers something of its group', () => {
    // One label, alone beside its point: the 400-wide default box covers nothing, and stays.
    const alone = lay([[dot('p', 300, 300), text('t', 'أ', 320, 290, { fontSize: 20 })]]);
    expect(alone.box('t')).toEqual([320, 290, 400, 100]);
    expect(alone.evidence).toEqual([]);
    // Two such labels 100 apart on one line of text: their default boxes share 300 × 36.
    // Each takes its own box: one character, max(48, ⌈1 × 20 × 0.55⌉ + 20) = 48 wide and
    // min(100, ⌈1.5 × 20⌉ + 20) = 50 high.
    const two = lay([
      [
        dot('p', 300, 300),
        text('t', 'أ', 320, 290, { fontSize: 20 }),
        text('u', 'ب', 420, 290, { fontSize: 20 }),
      ],
    ]);
    expect(two.box('t')).toEqual([320, 290, 48, 50]);
    expect(two.box('u')).toEqual([420, 290, 48, 50]);
    expect(two.evidence).toEqual([
      ['t', REFLOW, 'layout.label-fit'],
      ['u', REFLOW, 'layout.label-fit'],
    ]);
    // A written height is kept: only the width is the label's own.
    const tall = lay([
      [
        dot('p', 300, 300),
        text('t', 'أ', 320, 290, { fontSize: 20, height: 70 }),
        text('u', 'ب', 420, 290, { fontSize: 20, height: 70 }),
      ],
    ]);
    expect(tall.box('t')).toEqual([320, 290, 48, 70]);
  });

  it('a label is a label in a Coordinate group only: the same short text with no line and no marker is a line of the board', () => {
    // Two short texts on one place and nothing else: a Stacked group, so the second is the
    // next row, 8 under the first (one line of 20 px: 20 × 1.4 + 8 = 36 high).
    const board = lay([
      [text('t', 'أ', 320, 290, { fontSize: 20 }), text('u', 'ب', 420, 290, { fontSize: 20 })],
    ]);
    expect(board.box('t')).toEqual([320, 290, 400, 100]);
    expect(board.box('u')).toEqual([420, 290 + 36 + 8, 400, 100]);
    expect(board.evidence).toEqual([['u', REFLOW, 'layout.flow-spacing']]);
  });

  // Whether a text is a label decides what layout may move, never the verdict on the pair:
  // the same line over the same box is unintended both times.
  it('a line over a text of its own group: a label is nudged clear; a text that is no label is kept and reported', () => {
    const under = (content: string) =>
      lay([
        [
          line('l', 560, 300, 900, 300),
          // y 285–315: its ink is y 293–307, and the line at y 300 runs through all of it.
          text('t', content, 600, 285, { width: 300, height: 30, fontSize: 18 }),
        ],
      ]);
    // 16 characters: a label. 299 − 8 − 30 = 261, 24 up.
    const label = under('abcdefghijklmnop');
    expect(label.box('t')).toEqual([600, 261, 300, 30]);
    expect(label.evidence).toEqual([['t', REFLOW, 'layout.label-nudge']]);
    // 20 characters: a line of the board. Nothing in a Coordinate group moves it.
    const sentence = under('abcdefghijklmnopqrst');
    expect(sentence.box('t')).toEqual([600, 285, 300, 30]);
    expect(sentence.ends('l')).toEqual([560, 300, 900, 300]);
    expect(sentence.evidence).toEqual([['t', UNRESOLVED, 'layout.line-over-content', ['l', 't']]]);
    expect(sentence.groups).toEqual({ l: 'wbg_1', t: 'wbg_1' });
  });
});

describe('P2c movement (iii): row offsets, in authored order, downward only (plan §4.4.2, step 3)', () => {
  it('a later row written above an earlier one moves down, below it: order is restored with no upward move', () => {
    const board = lay([[formula('a', 60, 300), formula('b', 60, 40)]]);
    // `a` keeps y 300–380; `b` goes to 380 + 8.
    expect(board.box('a')).toEqual([60, 300, 400, 80]);
    expect(board.box('b')).toEqual([60, 388, 400, 80]);
    expect(board.evidence).toEqual([['b', REFLOW, 'layout.flow-order']]);
  });

  it('one running offset that never decreases: a row that shared no place still moves with the rows before it', () => {
    const board = lay([[formula('a', 60, 40), formula('b', 60, 100), formula('c', 60, 400)]]);
    // `b` (y 100, 20 into `a`) goes to 128: the offset is 28, and `c` takes it too.
    expect(board.box('b')).toEqual([60, 128, 400, 80]);
    expect(board.box('c')).toEqual([60, 428, 400, 80]);
    expect(board.evidence).toEqual([
      ['b', REFLOW, 'layout.flow-spacing'],
      ['c', REFLOW, 'layout.flow-spacing'],
    ]);
  });

  it('an annotation stays beside the line it explains: one row, one offset, and no x changes', () => {
    const board = lay([
      [
        formula('a', 60, 40, { width: 300 }),
        formula('b', 60, 100, { width: 300 }),
        // To the right of `b`, inside its height: its row.
        text('note', 'ملاحظة', 380, 110, { width: 80, height: 40, fontSize: 18 }),
      ],
    ]);
    expect(board.box('b')).toEqual([60, 128, 300, 80]);
    expect(board.box('note')).toEqual([380, 138, 80, 40]);
    expect(board.evidence).toEqual([
      ['b', REFLOW, 'layout.flow-spacing'],
      ['note', REFLOW, 'layout.flow-spacing'],
    ]);
  });

  it('a row is as tall as its text ever is: a line under a text that a later transform makes longer starts under the long text', () => {
    const short = text('t', 'سطر', 60, 40, { width: 400, height: 100, fontSize: 24 });
    const rewrite = op('wb_transform', { elementId: 't', kind: 'representation', content: LONG });
    // One line of 24 px is 24 × 1.4 + 8 = 41.6 high: the formula at y 90 is under it.
    const as1 = lay([[short, formula('f', 60, 90)]]);
    expect(as1.box('f')).toEqual([60, 90, 400, 80]);
    expect(as1.evidence).toEqual([]);
    // Rewritten in the next step to more than 60 characters, the text fills its 100 px box,
    // down to y 140. The formula is placed under that: 148.
    expect([...LONG].length).toBeGreaterThan(60);
    const grown = lay([[short, formula('f', 60, 90)], [rewrite]]);
    expect(grown.box('f')).toEqual([60, 148, 400, 80]);
    expect(grown.evidence).toEqual([['f', REFLOW, 'layout.flow-spacing']]);
    expect(grown.stored.filter((a) => a.type === 'wb_transform')).toHaveLength(1);
  });

  it('a comparison: the two sides of a row stand level at the lower one, one offset serves both sides, and a member of neither side is a row of its own', () => {
    const board = lay([
      [
        formula('l1', 60, 40, { region: 'compare_left' }),
        formula('r1', 560, 60, { region: 'compare_right' }),
        formula('l2', 60, 100, { region: 'compare_left' }),
        formula('r2', 560, 200, { region: 'compare_right' }),
        formula('free', 60, 250),
      ],
    ]);
    // Row pair 1: y 40 and 60 → 60. Row pair 2: y 100 and 200 → 200. `free`, written at
    // y 250 inside the second pair (y 200–280), is the next row: 288.
    expect(board.box('l1')).toEqual([60, 60, 400, 80]);
    expect(board.box('r1')).toEqual([560, 60, 400, 80]);
    expect(board.box('l2')).toEqual([60, 200, 400, 80]);
    expect(board.box('r2')).toEqual([560, 200, 400, 80]);
    expect(board.box('free')).toEqual([60, 288, 400, 80]);
    expect(board.evidence).toEqual([
      ['l1', REFLOW, 'layout.compare-row'],
      ['l2', REFLOW, 'layout.compare-row'],
      ['free', REFLOW, 'layout.flow-spacing'],
    ]);
    expect(new Set(Object.values(board.groups))).toEqual(new Set(['wbg_1']));
  });

  it('the two sides of one comparison row that cover each other cannot be separated by a row offset: kept and reported', () => {
    const board = lay([
      [
        formula('l1', 60, 40, { region: 'compare_left', width: 500 }),
        formula('r1', 460, 40, { region: 'compare_right' }),
      ],
    ]);
    // x 60–560 and x 460–860: 100 × 80 shared.
    expect(board.box('l1')).toEqual([60, 40, 500, 80]);
    expect(board.box('r1')).toEqual([460, 40, 400, 80]);
    expect(board.evidence).toEqual([['r1', UNRESOLVED, 'layout.rigid-overlap', ['l1', 'r1']]]);
  });

  it('a named group that mixes a line with derivation lines is a Coordinate group: geometry wins, and lines that share a place are reported, not spaced', () => {
    const board = lay([
      [
        line('ax', 560, 480, 940, 480, { groupId: 'g' }),
        formula('a', 60, 40, { groupId: 'g' }),
        formula('b', 60, 100, { groupId: 'g' }),
      ],
    ]);
    expect(board.box('a')).toEqual([60, 40, 400, 80]);
    expect(board.box('b')).toEqual([60, 100, 400, 80]);
    expect(board.evidence).toEqual([['b', UNRESOLVED, 'layout.rigid-overlap', ['a', 'b']]]);
    // The same two formulas with no line in their group are two rows.
    const stacked = lay([
      [formula('a', 60, 40, { groupId: 'g' }), formula('b', 60, 100, { groupId: 'g' })],
    ]);
    expect(stacked.box('b')).toEqual([60, 128, 400, 80]);
  });
});

describe('P2c the live timeline: a drawing counts at every place and content it takes (plan §4.4.2)', () => {
  const crossing = (content: string) =>
    lay([
      [
        line('l', 560, 300, 900, 300),
        text('t', content, 600, 250, { width: 300, height: 30, fontSize: 18 }),
      ],
      // The line moves up to y 265: through the text's ink (y 258–272).
      [op('wb_transform', { elementId: 'l', kind: 'geometric', dy: -35 })],
    ]);

  it('a pair that is material only after a written transform: a label is nudged clear of the later place too', () => {
    const board = crossing('(1، 2)');
    // The line's highest place is y 265, top 264: 264 − 8 − 30 = 226, 24 up.
    expect(board.box('t')).toEqual([600, 226, 300, 30]);
    expect(board.evidence).toEqual([['t', REFLOW, 'layout.label-nudge']]);
    expect(board.ends('l')).toEqual([560, 300, 900, 300]);
  });

  it('the same pair with a text that is no label: kept, and reported as a collision after a transform', () => {
    const board = crossing('abcdefghijklmnopqrst');
    expect(board.box('t')).toEqual([600, 250, 300, 30]);
    expect(board.ends('l')).toEqual([560, 300, 900, 300]);
    expect(board.evidence).toEqual([['t', UNRESOLVED, 'layout.transform-collision', ['l', 't']]]);
    // The transform is stored as written.
    expect(board.stored.find((a) => a.type === 'wb_transform')).toMatchObject({ dx: 0, dy: -35 });
  });

  it('a line that a later transform moves onto another group is seen there, and its group moves so that both places are clear', () => {
    const board = lay([
      [formula('f', 560, 200, { width: 300, height: 80 })],
      [line('l', 560, 400, 900, 400)],
      // Up to y 240: through the formula (ink y 208–272).
      [op('wb_transform', { elementId: 'l', kind: 'geometric', dy: -160 })],
    ]);
    // The line's bounds over its two places start at y 240. Under the formula's group
    // (bottom 280): 288, by 48. The line is written at 448 and moves to 288.
    expect(board.ends('l')).toEqual([560, 448, 900, 448]);
    expect(board.evidence).toEqual([['l', MOVE, 'layout.group-down', [0, 48]]]);
    expect(board.stored.find((a) => a.type === 'wb_transform')).toMatchObject({ dx: 0, dy: -160 });
  });

  it('positions are final before playback: a group that grows in a later step does not move then, the later group moves instead', () => {
    const board = lay([
      [formula('a', 60, 40, { groupId: 'proof' })],
      // Written where the second line of `proof` will stand.
      [formula('x', 60, 200)],
      [formula('b', 60, 240, { groupId: 'proof' })],
    ]);
    // `proof` is the first group and is placed first, with both its lines (y 40–120 and
    // 240–320). `x` (y 200–280) covers its second line and moves under the whole group.
    expect(board.box('a')).toEqual([60, 40, 400, 80]);
    expect(board.box('b')).toEqual([60, 240, 400, 80]);
    expect(board.box('x')).toEqual([60, 328, 400, 80]);
    expect(board.groups).toEqual({ a: 'wbg_1', x: 'wbg_2', b: 'wbg_1' });
    expect(board.evidence).toEqual([['x', MOVE, 'layout.group-down', [0, 128]]]);
    // One stored position for each drawing: nothing is minted to move one later.
    expect(board.stored.filter((a) => /^wb_(transform|delete)$/.test(String(a.type)))).toEqual([]);
  });
});

describe('P2c movement (iv), step 5a: a group is fitted whole into x 20–980 and y 20 or more (plan §4.4.2)', () => {
  it('a group outside the width and at most 960 wide is translated whole: one vector, every internal vector kept', () => {
    const board = lay([
      [line('ax', 900, 480, 1000, 480), dot('p', 950, 300), formula('f', 600, 100, { width: 300 })],
    ]);
    // The bounds are x 600–1000: by 980 − 1000 = −20.
    expect(board.ends('ax')).toEqual([880, 480, 980, 480]);
    expect(board.box('p')).toEqual([930, 300, 10, 10]);
    expect(board.box('f')).toEqual([580, 100, 300, 80]);
    expect(board.evidence).toEqual([['ax', MOVE, 'layout.group-fit', [-20, 0]]]);
  });

  it('a group wider than 960 is kept as written and reported; no member is clamped', () => {
    const board = lay([[line('ax', 10, 480, 990, 480), dot('p', 500, 300)]]);
    expect(board.ends('ax')).toEqual([10, 480, 990, 480]);
    expect(board.box('p')).toEqual([500, 300, 10, 10]);
    expect(board.evidence).toEqual([['ax', UNRESOLVED, 'layout.group-too-wide']]);
  });

  it('a group above the top moves down as one unit', () => {
    const board = lay([[formula('f', 60, 5), formula('g', 60, 100)]]);
    expect(board.box('f')).toEqual([60, 20, 400, 80]);
    expect(board.box('g')).toEqual([60, 115, 400, 80]);
    expect(board.evidence).toEqual([['f', MOVE, 'layout.group-fit', [0, 15]]]);
  });

  it('exactly on the bounds is inside: a line that ends at x 980, a box that starts at y 20', () => {
    const board = lay([[line('ax', 20, 480, 980, 480), formula('f', 20, 20, { width: 960 })]]);
    expect(board.ends('ax')).toEqual([20, 480, 980, 480]);
    expect(board.box('f')).toEqual([20, 20, 960, 80]);
    expect(board.evidence).toEqual([]);
  });
});

describe('P2c movement (iv), step 5b: a group moves straight down under the placed groups it covers (plan §4.4.2)', () => {
  it('one move per placed group: a group that covers two placed groups goes under the lower one at once', () => {
    const board = lay([[formula('a', 60, 40)], [formula('b', 60, 128)], [formula('c', 60, 100)]]);
    // `c` (y 100–180) shares 20 with `a` and 52 with `b` (y 128–208): 208 + 8 = 216, by 116.
    expect(board.box('c')).toEqual([60, 216, 400, 80]);
    expect(board.evidence).toEqual([['c', MOVE, 'layout.group-down', [0, 116]]]);
    expect([board.box('a')[1], board.box('b')[1]]).toEqual([40, 128]);
  });

  it('a placed group never moves for a later one, and a later group is compared with a group that was moved', () => {
    const board = lay([
      [formula('a', 60, 40)],
      [formula('b', 60, 60)],
      // Written under `b`'s written place; `b` is moved to y 128–208, onto it.
      [formula('c', 60, 150)],
    ]);
    expect(board.box('a')).toEqual([60, 40, 400, 80]);
    expect(board.box('b')).toEqual([60, 128, 400, 80]);
    expect(board.box('c')).toEqual([60, 216, 400, 80]);
    expect(board.evidence).toEqual([
      ['b', MOVE, 'layout.group-down', [0, 68]],
      ['c', MOVE, 'layout.group-down', [0, 66]],
    ]);
  });

  it('a move whose result is not finite is not applied: nothing moves, and the group says so', () => {
    // One group whose top is far above the board and whose other line is as far below it:
    // the fit would add 1.7e308 to both, and the second sum is not a finite number.
    const board = lay([
      [formula('a', 60, -1.7e308, { groupId: 'g' }), formula('b', 60, 1.7e308, { groupId: 'g' })],
    ]);
    expect(board.box('a')).toEqual([60, -1.7e308, 400, 80]);
    expect(board.box('b')).toEqual([60, 1.7e308, 400, 80]);
    expect(board.evidence).toEqual([['a', UNRESOLVED, 'layout.non-finite']]);
    expect(board.findings.codes).toEqual([]);
  });

  it('a group whose bounds are not finite is not moved, and a group that covers it is not moved either: both are kept, the pair is reported', () => {
    // 1e308 high from y 1e308: the bottom is not a finite number.
    const board = lay([
      [formula('a', 60, 1e308, { height: 1e308 })],
      [formula('b', 60, 1e308, { height: 1e308 })],
    ]);
    expect(board.box('a')).toEqual([60, 1e308, 400, 1e308]);
    expect(board.box('b')).toEqual([60, 1e308, 400, 1e308]);
    expect(board.evidence).toEqual([
      ['a', UNRESOLVED, 'layout.non-finite'],
      ['b', UNRESOLVED, 'layout.non-finite', ['a', 'b']],
      // Routine: each is taller than any window, so the view shows a part of it.
      ['a', CAMERA, 'camera.oversized-element', ['a']],
      ['b', CAMERA, 'camera.oversized-element', ['b']],
    ]);
    expect(board.findings.codes).toEqual([]);
    expect(JSON.parse(JSON.stringify(board.out))).toEqual(board.out);
  });

  it('a group of connectors alone is never a candidate and never moved; what its line crosses is reported', () => {
    const board = lay([
      [formula('a', 60, 40, { groupId: 'top' })],
      [formula('b', 60, 400, { groupId: 'bottom' })],
      [formula('c', 60, 200, { groupId: 'middle' })],
      [link('ab', 'a', 'b')],
    ]);
    expect(board.groups).toEqual({ a: 'wbg_1', b: 'wbg_2', c: 'wbg_3', ab: 'wbg_4' });
    // From 6 under `a` to 6 above `b`, at the centres' x: through the whole of `c`.
    expect(board.ends('ab')).toEqual([260, 126, 260, 394]);
    expect(board.box('c')).toEqual([60, 200, 400, 80]);
    expect(board.evidence).toEqual([['ab', UNRESOLVED, 'layout.connector-crossing', ['c', 'ab']]]);
  });
});

describe('P2c predicates: every row of the pair table, with its boundary cases (plan §4.4.2)', () => {
  // The first group is one formula, `a`. The second group is the drawing under test. A
  // material pair is unintended, so the second group moves down under `a` (to 8 under its
  // bottom); a pair that is not material moves nothing and records nothing.
  const A: BoardBox = { x: 100, y: 100, width: 200, height: 60 };
  const THIN: BoardBox = { x: 100, y: 300, width: 200, height: 12 };
  const against = (drawing: Action, first: BoardBox = A) =>
    lay([
      [formula('a', first.x, first.y, { width: first.width, height: first.height, groupId: 'a' })],
      [drawing],
    ]);
  const second = (x: number, y: number): BoardBox => ({ x, y, width: 100, height: 40 });
  const box = (b: BoardBox) =>
    formula('b', b.x, b.y, { width: b.width, height: b.height, groupId: 'b' });

  it('the ink region is the box inset by min(8, width ÷ 4, height ÷ 4)', () => {
    expect(inkOf(A)).toEqual({ x: 108, y: 108, width: 184, height: 44 });
    // 12 high: inset 3, so the ink is 6 high and never empty.
    expect(inkOf(THIN)).toEqual({ x: 103, y: 303, width: 194, height: 6 });
  });

  it.each([
    // [what is shared, the second box, shared width, shared height, material]
    ['8 × 12.5 (area 100)', second(292, 147.5), 8, 12.5, true],
    ['8 × 12.4', second(292, 147.6), 8, 12.4, false],
    ['7.9 × 40', second(292.1, 110), 7.9, 40, false],
    ['100 × 7.9', second(150, 152.1), 100, 7.9, false],
  ] as const)('box–box, two boxes sharing %s', (_name, b, width, height, material) => {
    const shared = sampledShare(b, A);
    expect(shared.width).toBeCloseTo(width, 1);
    expect(shared.height).toBeCloseTo(height, 1);
    // Width ≥ 8 and height ≥ 8 and area ≥ 100, all inclusive.
    expect(width >= 8 && height >= 8 && width * height >= 100).toBe(material);
    const board = against(box(b));
    expect(board.box('b')).toEqual([b.x, material ? 168 : b.y, 100, 40]);
    expect(board.evidence).toEqual(
      material ? [['b', MOVE, 'layout.group-down', [0, 168 - b.y]]] : [],
    );
    expect(board.box('a')).toEqual([100, 100, 200, 60]);
  });

  it.each([
    // [the case, the stroke's ends, its width, the box, the length inside, material]
    // 1.5 outside the ink's top edge (y 108), along it for 8 units.
    ['width 4, 1.5 outside the ink, parallel for 8', [150, 106.5, 158, 106.5], 4, A, 8, true],
    // The same centre line with half a width of 1: the widened region ends 1 out.
    ['width 2, the same line', [150, 106.5, 158, 106.5], 2, A, 0, false],
    // Through the square corner (106–108) of a rectangular widening, on x + y = 212.5:
    // 2.47 from the ink's corner (108, 108), outside the rounded widening of 2.
    ['width 4, through the square corner only', [90, 122.5, 122.5, 90], 4, A, 0, false],
    // Down into the box at x 200: the widened region starts at y 107.
    ['width 2, 7.9 inside', [200, 90, 200, 114.9], 2, A, 7.9, false],
    ['width 2, 8 inside', [200, 90, 200, 115], 2, A, 8, true],
    // The thin box: the widened region is y 302.5–309.5, 7 high, so the threshold is 7.
    ['width 1, across a box 12 high (ink 6 high)', [200, 290, 200, 320], 1, THIN, 7, true],
    ['width 1, 6.9 of that box', [200, 290, 200, 309.4], 1, THIN, 6.9, false],
  ] as const)('stroke–box, %s', (_name, ends, width, first, length, material) => {
    const ink = inkOf(first);
    expect(sampledLength(ends, width / 2, ink)).toBeCloseTo(length, 1);
    // The threshold: min(8, the shorter side of the widened region).
    const threshold = Math.min(8, ink.width + width, ink.height + width);
    expect(length >= threshold).toBe(material);
    const board = against(
      line('l', ends[0], ends[1], ends[2], ends[3], { width, groupId: 'l' }),
      first,
    );
    // The line's group moves by its top to 8 under the box's bottom, or does not move.
    const top = Math.min(ends[1], ends[3]);
    const down = material ? first.y + first.height + 8 - top : 0;
    expect(board.ends('l')).toEqual([ends[0], ends[1] + down, ends[2], ends[3] + down]);
    expect(board.evidence).toEqual(material ? [['l', MOVE, 'layout.group-down', [0, down]]] : []);
  });

  it.each([
    // [the case, the marker's box corner, its size, the box, span x, span y, material]
    // Centred on the ink's corner (108, 108): a quarter of the disc is inside.
    ['size 16 on a corner of the ink', [100, 100], 16, A, 8, 8, true],
    ['size 12 on the same corner', [102, 102], 12, A, 6, 6, false],
    // Centre (200, 102.1): 5.9 above the ink's top edge, radius 6.
    ['size 12, its centre 5.9 outside', [194, 96.1], 12, A, 2.2, 0.1, false],
    // Centred on the thin box: the whole ink height, 6, is the threshold on y.
    ['size 8 centred on a box 12 high', [196, 302], 8, THIN, 8, 6, true],
  ] as const)('disc–box, a marker of %s', (_name, corner, size, first, spanX, spanY, material) => {
    const ink = inkOf(first);
    const [cx, cy, r] = [corner[0] + size / 2, corner[1] + size / 2, size / 2];
    const spans = sampledDisc(cx, cy, r, ink);
    expect(spans.x).toBeCloseTo(spanX, 0);
    expect(spans.y).toBeCloseTo(spanY, 0);
    // The centre is nearer to the ink than the radius (strict), and the part inside spans
    // min(8, ink width) on x and min(8, ink height) on y.
    const near = distanceTo(ink, cx, cy) < r;
    expect(near && spanX >= Math.min(8, ink.width) && spanY >= Math.min(8, ink.height)).toBe(
      material,
    );
    const board = against(dot('m', corner[0], corner[1], size, { groupId: 'm' }), first);
    const down = material ? first.y + first.height + 8 - corner[1] : 0;
    expect(board.box('m')).toEqual([corner[0], corner[1] + down, size, size]);
    expect(board.evidence).toEqual(material ? [['m', MOVE, 'layout.group-down', [0, down]]] : []);
  });

  it('stroke–stroke, disc–stroke and disc–disc are never material: two groups of one line or one point each move nothing', () => {
    const crossing = lay([
      [line('h', 100, 200, 300, 200, { groupId: 'h' })],
      [line('v', 200, 100, 200, 300, { groupId: 'v' })],
      // A point on the first line, and a point that touches it.
      [dot('p', 195, 195, 10, { groupId: 'p' })],
      [dot('q', 200, 195, 10, { groupId: 'q' })],
    ]);
    expect(crossing.evidence).toEqual([]);
    expect(crossing.ends('v')).toEqual([200, 100, 200, 300]);
    expect(crossing.box('p')).toEqual([195, 195, 10, 10]);
    expect(crossing.box('q')).toEqual([200, 195, 10, 10]);
    expect(crossing.groups).toEqual({ h: 'wbg_1', v: 'wbg_2', p: 'wbg_3', q: 'wbg_4' });
  });
});

describe('P2c the criterion between the diagrams of two groups (plan §4.4.2, the group table)', () => {
  // A diagram of two lines: its hull, stroke width included, is x 99–301, y 99–301. Its
  // bounds (no stroke width) end at y 300.
  const first = [
    line('a1', 100, 100, 300, 100, { groupId: 'one' }),
    line('a2', 100, 100, 100, 300, { groupId: 'one' }),
  ];
  const HULL: BoardBox = { x: 99, y: 99, width: 202, height: 202 };
  const diagramAt = (y: number) => [
    line('b1', 200, y, 400, y, { groupId: 'two' }),
    line('b2', 200, y, 200, y + 200, { groupId: 'two' }),
  ];

  it.each([
    // The second hull starts at y − 1: it shares 301 − (y − 1) of height and 102 of width.
    ['8 high', 294, 8, true],
    ['7.9 high', 294.1, 7.9, false],
  ] as const)('hull–hull: two diagrams whose hulls share %s', (_name, y, height, material) => {
    const shared = sampledShare({ x: 199, y: y - 1, width: 202, height: 202 }, HULL);
    expect(shared.height).toBeCloseTo(height, 1);
    expect(shared.width).toBeCloseTo(102, 1);
    const board = lay([first, diagramAt(y)]);
    // Material: the later diagram moves down whole, its top to 300 + 8.
    const down = material ? 308 - y : 0;
    expect(board.ends('b1')).toEqual([200, y + down, 400, y + down]);
    expect(board.ends('b2')).toEqual([200, y + down, 200, y + 200 + down]);
    expect(board.evidence).toEqual(
      material
        ? [['b1', MOVE, 'layout.group-down', [0, down]]]
        : // Not two diagrams over each other. But `b1` is drawn first, and until `b2` is
          // drawn it is one line that runs 102 units inside the first diagram's hull: that
          // moment is reported, as the checker reads it, and nothing moves for it.
          [['b1', UNRESOLVED, 'layout.diagram-overlap', ['b1', 'a1']]],
    );
    expect(board.ends('a1')).toEqual([100, 100, 300, 100]);
  });

  it('the first line of a second diagram does not hold its group: once both lines are drawn the two hulls are compared, and the group moves', () => {
    // Deep inside the first diagram: `b1` alone is one line on a diagram, and the two
    // hulls share 102 × 102. The group moves down whole, and nothing is left to report.
    const board = lay([first, diagramAt(200)]);
    expect(board.ends('b1')).toEqual([200, 308, 400, 308]);
    expect(board.ends('b2')).toEqual([200, 308, 200, 508]);
    expect(board.evidence).toEqual([['b1', MOVE, 'layout.group-down', [0, 108]]]);
  });

  it.each([
    // A line alone in its group that enters the hull from the right at y 200. The hull is
    // the region, with no inset, widened by half the line's width: it ends at x 302.
    ['8 inside', 294, 8, true],
    ['7.9 inside', 294.1, 7.9, false],
  ] as const)(
    'one line on a diagram, %s: reported when material, and never moved',
    (_name, x, length, material) => {
      expect(sampledLength([x, 200, 500, 200], 1, HULL)).toBeCloseTo(length, 1);
      const board = lay([first, [line('l', x, 200, 500, 200, { groupId: 'solo' })]]);
      expect(board.ends('l')).toEqual([x, 200, 500, 200]);
      expect(board.ends('a1')).toEqual([100, 100, 300, 100]);
      expect(board.evidence).toEqual(
        material ? [['l', UNRESOLVED, 'layout.diagram-overlap', ['l', 'a1']]] : [],
      );
    },
  );

  it('a content box inside the hull of another group’s diagram is no test: the hull is not ink', () => {
    // Inside the hull, and touching neither line.
    const board = lay([
      first,
      [formula('f', 150, 150, { width: 100, height: 40, groupId: 'inner' })],
    ]);
    expect(board.box('f')).toEqual([150, 150, 100, 40]);
    expect(board.evidence).toEqual([]);
  });

  // Review of P2c, finding 4. A diagram is read where a line appears or moves, and also
  // where one LEAVES: after a delete the diagram is another one.
  it('a delete leaves one line of a diagram alone on another diagram: read at that moment, reported, and nothing moves', () => {
    const steps = (withDelete: boolean): Action[][] => [
      // Hull, stroke width included: x 99–201, y 299–501.
      [
        line('a1', 100, 300, 200, 300, { groupId: 'one' }),
        line('a2', 100, 500, 200, 500, { groupId: 'one' }),
      ],
      [line('b1', 420, 305, 600, 305, { groupId: 'two' })],
      [line('b2', 150, 305, 400, 305, { groupId: 'two' })],
      withDelete ? [op('wb_delete', { elementId: 'b1' })] : [],
      [formula('f', 60, 700)],
    ];
    // With both of its lines the hull of `two` is x 149–601, y 304–306: it shares 52 × 2
    // with the first hull, which is not material. `b1` alone is 219 units from that hull.
    const kept = lay(steps(false));
    expect(kept.evidence).toEqual([]);
    expect(
      sampledShare(
        { x: 149, y: 304, width: 452, height: 2 },
        { x: 99, y: 299, width: 102, height: 202 },
      ),
    ).toMatchObject({ width: expect.closeTo(52, 1), height: expect.closeTo(2, 1) });
    // After the delete `two` is the one line `b2`, and 52 units of it run inside the first
    // hull (x 150–202).
    expect(
      sampledLength([150, 305, 400, 305], 1, { x: 99, y: 299, width: 102, height: 202 }),
    ).toBeCloseTo(52, 1);
    const board = lay(steps(true));
    expect(board.evidence).toEqual([['b2', UNRESOLVED, 'layout.diagram-overlap', ['b2', 'a1']]]);
    expect(board.ends('b2')).toEqual([150, 305, 400, 305]);
    expect(board.ends('b1')).toEqual([420, 305, 600, 305]);
    expect(board.ends('a1')).toEqual([100, 300, 200, 300]);
    expect(board.box('f')).toEqual([60, 700, 400, 80]);
    expect(board.findings.codes).toEqual([]);
    // The same board again reports the same line, and moves nothing.
    const again = guard(board.out);
    expect(withoutIds(again.out)).toBe(withoutIds(board.out));
    expect((again.findings.details ?? []).map((d) => [d.code, d.rule])).toEqual([
      [UNRESOLVED, 'layout.diagram-overlap'],
    ]);
  });
});

describe('P2c one line or one point on another group’s diagram: reported, and neither group moves (plan §4.4.2, L-2)', () => {
  // A graph under its name. Its hull is x 559–941, y 99–501.
  const graph = [
    line('ax', 560, 480, 940, 480, { groupId: 'graph' }),
    line('ay', 600, 500, 600, 100, { groupId: 'graph' }),
  ];

  it('a plotted line, and a point, under another name than their graph', () => {
    const curve = lay([graph, [line('plot', 580, 460, 900, 140, { groupId: 'curve' })]]);
    expect(curve.groups).toEqual({ ax: 'wbg_1', ay: 'wbg_1', plot: 'wbg_2' });
    expect(curve.ends('plot')).toEqual([580, 460, 900, 140]);
    expect(curve.ends('ax')).toEqual([560, 480, 940, 480]);
    expect(curve.evidence).toEqual([
      ['plot', UNRESOLVED, 'layout.diagram-overlap', ['plot', 'ax']],
    ]);

    const point = lay([graph, [dot('p', 745, 290, 10, { groupId: 'pt' })]]);
    expect(point.box('p')).toEqual([745, 290, 10, 10]);
    expect(point.evidence).toEqual([['p', UNRESOLVED, 'layout.diagram-overlap', ['p', 'ax']]]);
    expect(point.details[0]).toMatchObject({
      mintedId: 'wb_3',
      outcome: 'corrected',
      corrected: { groupId: 'wbg_2', elementIds: ['wb_3', 'wb_1'] },
    });
  });

  // An interpretation (reported): the plan's table of step 5b names the case where the line
  // on the diagram is the ONLY conflict. Here the group of that line also covers a label of
  // the graph. Moving the group down would take the plotted line off its axes, which the
  // rule exists to prevent, so the group is held where it stands and the pair is reported
  // under the same rule.
  it('the group of that line also covers something of the graph: still nothing moves, and the pair is reported with it', () => {
    const board = lay([
      [
        ...graph,
        text('xl', 'س', 900, 440, { width: 40, height: 30, fontSize: 18, groupId: 'graph' }),
      ],
      [
        line('plot', 580, 460, 900, 140, { groupId: 'curve' }),
        // x 880–940, y 430–480: it shares 40 × 30 with the label (x 900–940, y 440–470).
        formula('fx', 880, 430, { width: 60, height: 50, groupId: 'curve' }),
      ],
    ]);
    expect(board.ends('plot')).toEqual([580, 460, 900, 140]);
    expect(board.box('fx')).toEqual([880, 430, 60, 50]);
    expect(board.box('xl')).toEqual([900, 440, 40, 30]);
    expect(board.evidence).toEqual([
      ['fx', UNRESOLVED, 'layout.diagram-overlap', ['xl', 'fx']],
      ['plot', UNRESOLVED, 'layout.diagram-overlap', ['plot', 'ax']],
    ]);
  });

  // The fit of step 5a is about the board's bounds and is applied first; the comparison of
  // step 5b reads the place after it. Here the fit itself brings the line onto the diagram.
  it('the fit into the width brings a line onto a diagram: the fit stays, the group is held there, and both findings are reported', () => {
    const board = lay([
      [
        ...graph,
        text('lb', 'ص', 900, 200, { width: 40, height: 30, fontSize: 18, groupId: 'graph' }),
      ],
      [
        // x 950–1010: right of the hull (which ends at x 941), and past x 980.
        line('p2', 950, 300, 1010, 300, { groupId: 'extra' }),
        // x 935–995: 5 wide over the label (x 900–940), which is not material.
        formula('fz', 935, 195, { width: 60, height: 40, groupId: 'extra' }),
      ],
    ]);
    // The group's bounds are x 935–1010: by 980 − 1010 = −30.
    expect(board.ends('p2')).toEqual([920, 300, 980, 300]);
    expect(board.box('fz')).toEqual([905, 195, 60, 40]);
    // There the line runs 22 units inside the hull (x 920–942), and the formula shares
    // 35 × 30 with the label. No move down follows.
    expect(
      sampledLength([920, 300, 980, 300], 1, { x: 559, y: 99, width: 382, height: 402 }),
    ).toBeCloseTo(22, 1);
    expect(board.evidence).toEqual([
      ['fz', UNRESOLVED, 'layout.diagram-overlap', ['lb', 'fz']],
      ['p2', UNRESOLVED, 'layout.diagram-overlap', ['p2', 'ax']],
      ['p2', MOVE, 'layout.group-fit', [-30, 0]],
    ]);
    expect(board.ends('ax')).toEqual([560, 480, 940, 480]);
  });

  // Review of P2c, finding 2. The case above is a line the FIT brings onto the diagram. A
  // line that is on the diagram where it was written is part of that picture already: the
  // fit would move it against the diagram's own lines, so no part of a move is applied.
  it('a plotted line that runs past x 980 and is on its graph as written is not fitted: kept, and reported', () => {
    const board = lay([graph, [line('plot', 700, 300, 1000, 300, { groupId: 'curve' })]]);
    // 242 units of it run inside the hull (x 700–942). A fit by 980 − 1000 = −20 would put
    // the plotted line 20 units off its axes.
    expect(
      sampledLength([700, 300, 1000, 300], 1, { x: 559, y: 99, width: 382, height: 402 }),
    ).toBeCloseTo(242, 1);
    expect(board.ends('plot')).toEqual([700, 300, 1000, 300]);
    expect(board.ends('ax')).toEqual([560, 480, 940, 480]);
    expect(board.ends('ay')).toEqual([600, 500, 600, 100]);
    // The group itself, once, because it stays outside the board; then its line on the graph.
    expect(board.evidence).toEqual([
      ['plot', UNRESOLVED, 'layout.diagram-overlap'],
      ['plot', UNRESOLVED, 'layout.diagram-overlap', ['plot', 'ax']],
    ]);
    expect(board.details[0]).toMatchObject({
      outcome: 'corrected',
      original: { startX: 700, startY: 300, endX: 1000, endY: 300 },
      corrected: { startX: 700, startY: 300, endX: 1000, endY: 300, groupId: 'wbg_2' },
    });
    expect(board.findings.codes).toEqual([]);
    // The same board again: stored the same, and reported the same.
    const again = guard(board.out);
    expect(withoutIds(again.out)).toBe(withoutIds(board.out));
    expect((again.findings.details ?? []).map((d) => [d.code, d.rule])).toEqual([
      [UNRESOLVED, 'layout.diagram-overlap'],
      [UNRESOLVED, 'layout.diagram-overlap'],
    ]);
  });

  it('the one line of a group that also holds a formula, on a graph as written and past x 980: the whole group is kept as written', () => {
    const board = lay([
      graph,
      [
        line('plot', 700, 300, 1000, 300, { groupId: 'curve' }),
        // Its formula, clear of everything: x 60–460, y 600–680.
        formula('note', 60, 600, { groupId: 'curve' }),
      ],
    ]);
    expect(board.ends('plot')).toEqual([700, 300, 1000, 300]);
    expect(board.box('note')).toEqual([60, 600, 400, 80]);
    expect(board.evidence).toEqual([
      ['plot', UNRESOLVED, 'layout.diagram-overlap'],
      ['plot', UNRESOLVED, 'layout.diagram-overlap', ['plot', 'ax']],
    ]);
  });

  it('a point alone beside a graph as written and past x 980: 40 units from the hull it is not fitted, 41 units from it it is fitted as any group', () => {
    // The hull ends at x 941. A marker 10 across whose box starts at x 981 is 40 from it and
    // ends at x 991.
    const beside = lay([graph, [dot('p', 981, 300, 10, { groupId: 'pt' })]]);
    expect(beside.box('p')).toEqual([981, 300, 10, 10]);
    // It is not on the hull, so the only report is the group itself, outside the board.
    expect(beside.evidence).toEqual([['p', UNRESOLVED, 'layout.diagram-overlap']]);
    // One unit further it is no part of that picture: by 980 − 992 = −12.
    const apart = lay([graph, [dot('p', 982, 300, 10, { groupId: 'pt' })]]);
    expect(apart.box('p')).toEqual([970, 300, 10, 10]);
    expect(apart.evidence).toEqual([['p', MOVE, 'layout.group-fit', [-12, 0]]]);
  });

  // The other way round is not that case. The lone line belongs to the PLACED group (the
  // underline of a heading), and the group that stands outside the board is a whole graph
  // drawn over it: the graph is fitted as any group, and the underline on it is reported.
  it('a later graph past x 980 over a placed heading’s underline is fitted as before: the lone line is not its own', () => {
    const board = lay([
      [
        // A heading, x 700–950, y 270–310, and its underline at y 330.
        text('h', 'عنوان الدرس الجديد اليوم', 700, 270, {
          width: 250,
          height: 40,
          groupId: 'head',
        }),
        line('u', 700, 330, 950, 330, { groupId: 'head' }),
      ],
      [
        // Its hull as written is x 639–1001, y 249–421: the whole underline lies inside it.
        line('g1', 640, 400, 1000, 400, { groupId: 'graph2' }),
        line('g2', 660, 420, 660, 250, { groupId: 'graph2' }),
      ],
    ]);
    // The bounds of the graph are x 640–1000: by 980 − 1000 = −20, both lines alike.
    expect(board.ends('g1')).toEqual([620, 400, 980, 400]);
    expect(board.ends('g2')).toEqual([640, 420, 640, 250]);
    expect(board.box('h')).toEqual([700, 270, 250, 40]);
    expect(board.ends('u')).toEqual([700, 330, 950, 330]);
    expect(board.evidence).toEqual([
      ['u', UNRESOLVED, 'layout.diagram-overlap', ['u', 'g1']],
      ['g1', MOVE, 'layout.group-fit', [-20, 0]],
    ]);
  });
});

// Owner's ruling on O-1 (the plan contradicts itself there: the criterion table's row 4
// against the reason of its row 2). A group that is ONE line or ONE marker and nothing else,
// and that crosses a placed group's rigid hull or lies within 40 units of it (the relation of
// detection signal 5, read where both stand at placement), is not moved; what it covers is
// reported under `layout.diagram-overlap`. It is the slope arrow that a tie left out of its
// graph: moving it under the graph would take it off its triangle.
describe('P2c one line or one marker alone, on or beside a placed diagram, is never moved off it (ruling O-1)', () => {
  // A diagram of two lines (its hull: x 99–301, y 99–301), and a formula of another group
  // under it: x 350–650, y 320–400 (its ink: x 358–642, y 328–392).
  const diagram = [
    line('d1', 100, 100, 300, 100, { groupId: 'd' }),
    line('d2', 100, 100, 100, 300, { groupId: 'd' }),
  ];
  const under = formula('f', 350, 320, { width: 300, height: 80, groupId: 'f' });

  it('the fixture U-GRAPH-01: the slope arrow stays on its triangle, with the two ties and the pair reported', () => {
    const board = FIXTURE_BOARDS.find((entry) => entry.id === 'U-GRAPH-01')!;
    const { stored, findings } = guard(board.input);
    const byId = new Map(stored.map((a) => [String(a.elementId), a]));
    // The arrow `wb_7` (x 590, y 240 up to 150) is where it was written. It touches the
    // short line `wb_6` of the first point's group (0 away from that group's hull).
    expect(byId.get('wb_7')).toMatchObject({ startX: 590, startY: 240, endX: 590, endY: 150 });
    // The first label was nudged 34 up, clear of the short line of its own group.
    expect(byId.get('wb_3')).toMatchObject({ x: 575, y: 191 });
    expect(
      (findings.details ?? []).map((d) => [
        d.mintedId,
        d.code,
        d.rule,
        ...(d.corrected?.elementIds ? [d.corrected.elementIds] : []),
      ]),
    ).toEqual([
      ['wb_7', AMBIGUOUS, 'group.tie'],
      ['wb_8', AMBIGUOUS, 'group.tie'],
      // The arrow runs through the whole ink of the nudged label (y 199–223).
      ['wb_7', UNRESOLVED, 'layout.diagram-overlap', ['wb_3', 'wb_7']],
      ['wb_8', UNRESOLVED, 'layout.diagram-overlap', ['wb_8', 'wb_2']],
      ['wb_3', REFLOW, 'layout.label-nudge'],
    ]);
    // 24 high, widened by half the line's width on each side: 26 units of the line.
    expect(
      sampledLength([590, 240, 590, 150], 1, inkOf({ x: 575, y: 191, width: 120, height: 40 })),
    ).toBeCloseTo(26, 1);
    expect(findings.codes).toEqual([]);
  });

  it('a line alone 40 units from a hull is held and reported; 41 units from it, it still moves under what it covers', () => {
    // Under the hull (bottom 301) and across the formula. At y 342 its box, 2 wide, starts at
    // y 341: 40 away.
    const near = lay([diagram, [under], [line('l', 250, 342, 600, 342, { groupId: 'solo' })]]);
    expect(near.ends('l')).toEqual([250, 342, 600, 342]);
    expect(near.evidence).toEqual([['l', UNRESOLVED, 'layout.diagram-overlap', ['f', 'l']]]);
    // It runs through the formula's ink from x 357 to x 600.
    expect(
      sampledLength([250, 342, 600, 342], 1, inkOf({ x: 350, y: 320, width: 300, height: 80 })),
    ).toBeCloseTo(243, 1);
    // At y 343 it is 41 away: a line of its own, and the group that covers a placed group
    // moves down whole (row 4), its top to 400 + 8.
    const far = lay([diagram, [under], [line('l', 250, 343, 600, 343, { groupId: 'solo' })]]);
    expect(far.ends('l')).toEqual([250, 408, 600, 408]);
    expect(far.evidence).toEqual([['l', MOVE, 'layout.group-down', [0, 65]]]);
    expect(far.box('f')).toEqual([350, 320, 300, 80]);
  });

  it('a marker alone on a hull, and one beside it, stay where they are', () => {
    // A graph with a label inside its hull; a marker of another name sits on that label.
    const on = lay([
      [
        line('ax', 560, 480, 940, 480, { groupId: 'graph' }),
        line('ay', 600, 500, 600, 100, { groupId: 'graph' }),
        text('xl', 'س', 900, 440, { width: 40, height: 30, fontSize: 18, groupId: 'graph' }),
      ],
      // Centre (920, 455), radius 8: inside the label's ink (x 907.5–932.5, y 447.5–462.5).
      [dot('m', 912, 447, 16, { groupId: 'pt' })],
    ]);
    expect(on.box('m')).toEqual([912, 447, 16, 16]);
    expect(on.evidence).toEqual([
      ['m', UNRESOLVED, 'layout.diagram-overlap', ['xl', 'm']],
      ['m', UNRESOLVED, 'layout.diagram-overlap', ['m', 'ax']],
    ]);

    // The label stands right of the graph, outside its hull (which ends at x 901), and the
    // marker on it is 21 from the hull: not on the diagram by the hull test, and within 40.
    const beside = lay([
      [
        line('ax', 560, 480, 900, 480, { groupId: 'graph' }),
        line('ay', 600, 500, 600, 100, { groupId: 'graph' }),
        text('xr', 'س', 910, 465, { width: 40, height: 30, fontSize: 18, groupId: 'graph' }),
      ],
      // Centre (930, 480), radius 8: inside the label's ink (x 917.5–942.5, y 472.5–487.5).
      [dot('m', 922, 472, 16, { groupId: 'pt' })],
    ]);
    expect(beside.box('m')).toEqual([922, 472, 16, 16]);
    expect(beside.evidence).toEqual([['m', UNRESOLVED, 'layout.diagram-overlap', ['xr', 'm']]]);
    const spans = sampledDisc(930, 480, 8, inkOf({ x: 910, y: 465, width: 40, height: 30 }));
    expect(spans.x).toBeCloseTo(16, 0);
    expect(spans.y).toBeCloseTo(15, 0);
  });

  it('a group of two lines is not held by this rule: it moves under what it covers, whole', () => {
    // The same place as the held line, 40 under the hull, with a second line 18 under it.
    const board = lay([
      diagram,
      [under],
      [
        line('l1', 250, 342, 600, 342, { groupId: 'two' }),
        line('l2', 250, 360, 600, 360, { groupId: 'two' }),
      ],
    ]);
    // Its top, 342, goes to 400 + 8, by 66; the two lines keep the 18 between them.
    expect(board.ends('l1')).toEqual([250, 408, 600, 408]);
    expect(board.ends('l2')).toEqual([250, 426, 600, 426]);
    expect(board.evidence).toEqual([['l1', MOVE, 'layout.group-down', [0, 66]]]);
  });

  it('a line alone that covers something with no diagram near it moves as any group does', () => {
    // No line and no marker is placed: there is no hull to be on.
    const board = lay([[under], [line('l', 250, 342, 600, 342, { groupId: 'solo' })]]);
    expect(board.ends('l')).toEqual([250, 408, 600, 408]);
    expect(board.evidence).toEqual([['l', MOVE, 'layout.group-down', [0, 66]]]);
  });
});

describe('P2c derived geometry: a connector and its label are never moved, and what they cover is reported (plan §4.4.2, guard stages 6 and 7)', () => {
  it('a connector follows the final boxes of its two ends, after every movement', () => {
    const board = lay([[formula('a', 60, 40), formula('b', 60, 100), link('ab', 'a', 'b')]]);
    // `b` is the second row, at y 128: the side route runs at x 460 + 12 from the centre of
    // `a` (y 80) to the centre of `b` (y 168).
    expect(board.box('b')).toEqual([60, 128, 400, 80]);
    expect(board.ends('ab')).toEqual([472, 80, 472, 168]);
    expect(board.evidence).toEqual([['b', REFLOW, 'layout.flow-spacing']]);
  });

  // Ruling R-2. The side route of two stacked boxes runs 12 right of them and never past
  // x 970. With a right edge past 958 that puts the line inside both boxes: here at x 970,
  // 2 inside the ink of each (which ends at x 972). The route is the DSL's and is not
  // changed; the guard reports the crossing.
  it('the side route capped at x 970 runs through the ink of its own end boxes: reported as a crossing of each', () => {
    const board = lay([[formula('a', 580, 40), formula('b', 580, 128), link('ab', 'a', 'b')]]);
    expect(board.ends('ab')).toEqual([970, 80, 970, 168]);
    expect(board.box('a')).toEqual([580, 40, 400, 80]);
    expect(board.box('b')).toEqual([580, 128, 400, 80]);
    expect(board.evidence).toEqual([
      ['ab', UNRESOLVED, 'layout.connector-crossing', ['a', 'ab']],
      ['ab', UNRESOLVED, 'layout.connector-crossing', ['b', 'ab']],
    ]);
    // Inside the ink of `a` (y 48–112, widened by 1) it runs from y 80 to y 113: 33 units.
    expect(
      sampledLength([970, 80, 970, 168], 1, inkOf({ x: 580, y: 40, width: 400, height: 80 })),
    ).toBeCloseTo(33, 1);
    // Two boxes whose right edge is at x 958 or less are not touched by their side route.
    const clear = lay([[formula('a', 558, 40), formula('b', 558, 128), link('ab', 'a', 'b')]]);
    expect(clear.ends('ab')).toEqual([970, 80, 970, 168]);
    expect(clear.evidence).toEqual([]);
  });

  /** The label of a stored connector, as the shared fold places it, just before the board is cleared. */
  const labelOf = (board: ReturnType<typeof lay>, name: string): BoardBox | null | undefined => {
    const before = board.stored.findIndex((a) => a.type === 'wb_clear');
    return boardStateAt(board.stored, before, { height: 562.5 }).live.get(
      `${String(board.at(name).elementId)}_label`,
    )?.box;
  };

  it('a connector’s label takes the first clear place: beside the line, clear of it and of its end boxes', () => {
    const board = lay([
      [formula('a', 60, 40), formula('b', 60, 128), link('ab', 'a', 'b', { label: 'ثم' })],
    ]);
    // The line is x 472, y 80–168. The first place is to the right of its middle (y 124):
    // 1 for half the stroke and 8 clear of it, so x 481; 36 high around y 124.
    expect(labelOf(board, 'ab')).toEqual({ x: 481, y: 106, width: 160, height: 36 });
    expect(board.evidence).toEqual([]);
  });

  it('a label with no clear place takes the least covered one and is reported with each drawing it covers', () => {
    const board = lay([
      [formula('a', 60, 40), formula('b', 60, 128)],
      // It fills every place to the right of the line.
      [formula('c', 480, 60, { width: 400, height: 160 })],
      [link('ab', 'a', 'b', { label: 'ثم' })],
    ]);
    // Left of the middle: x 472 − 9 − 160 = 303, over the last 14 px of `a` and the first
    // 14 px of `b`. The places beside the quarter points lie wholly inside one box.
    expect(labelOf(board, 'ab')).toEqual({ x: 303, y: 106, width: 160, height: 36 });
    expect(board.evidence).toEqual([
      ['ab', UNRESOLVED, 'layout.connector-label-covered', ['a', 'wb_4_label']],
      ['ab', UNRESOLVED, 'layout.connector-label-covered', ['b', 'wb_4_label']],
    ]);
    // Nothing moved for it.
    expect(board.ends('ab')).toEqual([472, 80, 472, 168]);
    expect(board.box('c')).toEqual([480, 60, 400, 160]);
  });

  it('a label that can only stand on its own connector is reported for that too', () => {
    const board = lay([
      [formula('a', 20, 200, { width: 200 })],
      [formula('b', 700, 200, { width: 200 })],
      // Above and below the line that will join `a` and `b` at y 240: every place beside it.
      [formula('c', 250, 185, { width: 420, height: 50 })],
      [formula('d', 250, 245, { width: 420, height: 50 })],
      [link('ab', 'a', 'b', { label: 'ثم' })],
    ]);
    expect(board.ends('ab')).toEqual([226, 240, 694, 240]);
    // The six places above and below the line are inside `c` or `d`. The last place, beside
    // the middle on the line itself, is the least covered one.
    expect(labelOf(board, 'ab')).toEqual({ x: 468, y: 222, width: 160, height: 36 });
    expect(board.evidence).toEqual([
      ['ab', UNRESOLVED, 'layout.connector-label-covered', ['c', 'wb_5_label']],
      ['ab', UNRESOLVED, 'layout.connector-label-covered', ['d', 'wb_5_label']],
      ['ab', UNRESOLVED, 'layout.connector-label-covered', ['ab', 'wb_5_label']],
    ]);
    expect([board.box('c'), board.box('d')]).toEqual([
      [250, 185, 420, 50],
      [250, 245, 420, 50],
    ]);
  });
});

describe('P2c evidence: the summary counts everything, the list shows what is not routine first (plan §4.5)', () => {
  it('the routine codes, by name', () => {
    for (const code of [
      REFLOW,
      MOVE,
      FALLBACK,
      CAMERA,
      'WB_REFER_ANCHOR_DROPPED',
      'WB_FORMATION_CAP',
    ]) {
      expect(isRoutineBoardGuardCode(code), code).toBe(true);
    }
    for (const code of [
      UNRESOLVED,
      AMBIGUOUS,
      'WB_GROUP_ID_INVALID',
      'WB_REF_UNKNOWN',
      'WB_GUARD_PROJECTION',
      'WB_REGION_UNKNOWN',
    ]) {
      expect(isRoutineBoardGuardCode(code), code).toBe(false);
    }
  });

  // The guard side of §4.5 is on the package's surface for the integration test: the
  // routine list and the type of a summary entry. Nothing of the layout is.
  it('the package exports the routine list and the summary entry type, and nothing of the layout', () => {
    expect(generation.isRoutineBoardGuardCode).toBe(isRoutineBoardGuardCode);
    const entry: LectureBoardGuardSummaryEntry = {
      code: UNRESOLVED,
      count: 1,
      rules: ['layout.group-too-wide'],
      elementIds: ['wb_1'],
      outcome: 'corrected',
    };
    expect(lay([[line('ax', 10, 480, 990, 480, { groupId: 'g' })]]).summary).toEqual([entry]);
    const exported = Object.keys(generation);
    for (const name of [
      'layoutBoardV16',
      'finalBoardFindingsV16',
      'boardMaterialPairs',
      'boardMaterialPairKeysV16',
      'summarizeBoardGuardEvidence',
      'listBoardGuardDetails',
    ]) {
      expect(exported, name).not.toContain(name);
    }
  });

  it('a finding that is not routine and that the detail limit leaves out is still counted in the summary', () => {
    // 49 references to names no drawing has: 49 details that are not routine. Then a line
    // 980 wide, which the layout reports after them: the 50th. The list holds 48.
    const references = Array.from({ length: 49 }, (_, k) => refer(`nope${k + 1}`));
    const board = lay([[line('ax', 10, 480, 990, 480)], references]);
    expect(board.details).toHaveLength(48);
    expect(new Set(board.details.map((d) => d.code))).toEqual(new Set(['WB_REF_UNKNOWN']));
    expect(board.summary).toEqual([
      {
        code: 'WB_REF_UNKNOWN',
        count: 49,
        rules: ['ref.unknown'],
        elementIds: [],
        outcome: 'corrected',
      },
      {
        code: UNRESOLVED,
        count: 1,
        rules: ['layout.group-too-wide'],
        elementIds: ['wb_1'],
        outcome: 'corrected',
      },
      {
        code: FALLBACK,
        count: 1,
        rules: ['group.missing'],
        elementIds: ['wb_1'],
        outcome: 'corrected',
      },
    ]);
    // Nothing was removed: no code, and the line is stored as written.
    expect(board.findings.codes).toEqual([]);
    expect(board.ends('ax')).toEqual([10, 480, 990, 480]);
  });

  it('routine corrections never push a finding that is not routine out of the list, however many they are', () => {
    // 60 formulas on one place: 59 row offsets, recorded first. Then a line 980 wide.
    const stack = Array.from({ length: 60 }, (_, k) => formula(`f${k}`, 60, 40));
    const board = lay([stack, [line('ax', 10, 6000, 990, 6000)]]);
    expect(board.details).toHaveLength(48);
    expect(board.details[0]).toMatchObject({
      code: UNRESOLVED,
      rule: 'layout.group-too-wide',
      mintedId: 'wb_61',
    });
    expect(board.details.slice(1).every((d) => d.code === REFLOW)).toBe(true);
    expect(board.summary.map((entry) => [entry.code, entry.count, entry.rules])).toEqual([
      [REFLOW, 59, ['layout.flow-spacing']],
      [UNRESOLVED, 1, ['layout.group-too-wide']],
      [FALLBACK, 61, ['group.missing']],
    ]);
    // A summary entry names the first eight drawings only; its count is never cut.
    expect(board.summary[0]!.elementIds).toEqual(
      Array.from({ length: 8 }, (_, k) => `wb_${k + 2}`),
    );
    // The last row: 40 + 59 × (80 + 8).
    expect(board.box('f59')).toEqual([60, 5232, 400, 80]);
  });

  it('a detail carries the minted id of its drawing when the drawing is stored, beside the written name', () => {
    const board = lay([
      [
        formula('kept', 60, 40),
        formula('gone', 60, 300, { latex: '\\text{no}' }),
        formula('row', 60, 100),
      ],
    ]);
    expect(board.details.map((d) => [d.elementId, d.mintedId, d.code, d.outcome])).toEqual([
      ['gone', undefined, 'WB_GUARD_PROJECTION', 'dropped'],
      // The third written drawing is the second stored one.
      ['row', 'wb_2', REFLOW, 'corrected'],
    ]);
  });

  it('a drawing taller than the window is recorded once as a camera limitation (routine), with the base window of 562.5', () => {
    const board = lay([
      [formula('tall', 60, 40, { height: 700 }), formula('fits', 560, 40, { height: 562 })],
      // Naming it again is the same limitation of the same drawing.
      [refer('tall')],
    ]);
    expect(board.evidence).toEqual([['tall', CAMERA, 'camera.oversized-element', ['tall']]]);
    expect(board.details[0]).toMatchObject({ outcome: 'corrected', mintedId: 'wb_1' });
    expect(board.box('tall')).toEqual([60, 40, 400, 700]);
  });

  it('one reference to several drawings that do not fit the window together: the view follows the first, and that is recorded', () => {
    const board = lay([[formula('a', 60, 40)], [formula('b', 60, 900)], [refer('a', 'b')]]);
    // y 40 to y 980: 940 high, more than 562.5; the two are not one group.
    const limitation = board.details.find((d) => d.rule === 'camera.unsequenced')!;
    expect(limitation).toMatchObject({
      code: CAMERA,
      actionType: 'wb_refer',
      outcome: 'corrected',
      corrected: { elementIds: ['wb_1', 'wb_2'] },
    });
    expect(board.details).toHaveLength(1);
    // The reference is stored with both names.
    expect(board.stored.find((a) => a.type === 'wb_refer')).toMatchObject({
      elementIds: ['wb_1', 'wb_2'],
    });
  });
});

describe('P2c identity: minted group ids (plan §4.4.1)', () => {
  it('groups are numbered by their first surviving drawing: a dropped member does not hold a number', () => {
    const board = lay([
      [
        // Outside the grammar: dropped. It was the first drawing of `alpha`.
        formula('d1', 60, 40, { latex: '\\text{no}', groupId: 'alpha' }),
        formula('d2', 60, 200, { groupId: 'beta' }),
        formula('d3', 560, 40, { groupId: 'alpha' }),
      ],
    ]);
    expect(board.findings.codes).toEqual(['WB_GUARD_PROJECTION']);
    expect(board.at('d2')).toMatchObject({ elementId: 'wb_1', groupId: 'wbg_1' });
    expect(board.at('d3')).toMatchObject({ elementId: 'wb_2', groupId: 'wbg_2' });
  });

  it('a name used by one drawing is a group of one; the same name on two boards is two unrelated groups', () => {
    const first = lay([[formula('a', 60, 40, { groupId: 'steps' })]]);
    const other = lay([[formula('z', 60, 40), formula('a', 560, 40, { groupId: 'steps' })]]);
    expect(first.groups).toEqual({ a: 'wbg_1' });
    expect(other.groups).toEqual({ z: 'wbg_1', a: 'wbg_2' });
  });

  it('the two minted patterns never match each other, and both are valid board names', () => {
    const board = lay([[formula('a', 60, 40), line('l', 560, 300, 900, 300)]]);
    for (const drawing of board.stored.filter((a) => String(a.type).startsWith('wb_draw_'))) {
      expect(drawing.elementId).toMatch(BOARD_ELEMENT_ID);
      expect(drawing.groupId).toMatch(BOARD_GROUP_ID);
      expect(String(drawing.elementId)).not.toMatch(BOARD_GROUP_ID);
      expect(String(drawing.groupId)).not.toMatch(BOARD_ELEMENT_ID);
      // Invariant I5: a minted id is a name the guard accepts when it reads its own output.
      expect(String(drawing.elementId)).toMatch(/^[a-z][a-z0-9_]{0,15}$/);
      expect(String(drawing.groupId)).toMatch(/^[a-z][a-z0-9_]{0,15}$/);
    }
  });
});

interface FixtureBoard {
  id: string;
  input: Action[];
}
const fixture = (name: string) =>
  JSON.parse(
    readFileSync(
      fileURLToPath(new URL(`./fixtures/whiteboard-guard-v16/${name}`, import.meta.url)),
      'utf8',
    ),
  );
const FIXTURE_BOARDS: FixtureBoard[] = [
  ...(fixture('baseline.json') as FixtureBoard[]),
  ...(
    fixture('lesson-336-boards.json') as { boards: { scene: number; input: Action[] }[] }
  ).boards.map((board) => ({ id: `lesson-336 scene ${board.scene}`, input: board.input })),
];

/** Boards of this file that take every movement and every unresolved route, as inputs. */
const inlineBoards = (): FixtureBoard[] => {
  const label = (name: string, x: number, y: number) =>
    text(name, '(0، 1)', x, y, { width: 100, height: 40, fontSize: 24 });
  const graph = [
    line('ax', 560, 480, 940, 480, { groupId: 'graph' }),
    line('ay', 600, 500, 600, 100, { groupId: 'graph' }),
  ];
  const boards: Record<string, Action[][]> = {
    'label fit and a nudge': [
      [
        line('ax', 560, 480, 940, 480),
        label('t', 600, 470),
        op('wb_draw_latex', { elementId: 'c', latex: '(2, 9)', x: 700, y: 300 }),
      ],
    ],
    'a label with no room': [[line('ax', 560, 480, 940, 480), label('t', 600, 472)]],
    'text labels fitted': [
      [
        dot('p', 300, 300),
        text('t', 'أ', 320, 290, { fontSize: 20 }),
        text('u', 'ب', 420, 290, { fontSize: 20 }),
      ],
    ],
    'rows, order and an annotation': [
      [formula('a', 60, 300), formula('b', 60, 40), formula('c', 60, 60, { width: 300 })],
      [text('n', 'ملاحظة', 380, 70, { width: 80, height: 40, fontSize: 18 })],
    ],
    'a comparison': [
      [
        formula('l1', 60, 40, { region: 'compare_left' }),
        formula('r1', 560, 60, { region: 'compare_right' }),
        formula('l2', 60, 100, { region: 'compare_left' }),
        formula('r2', 560, 200, { region: 'compare_right' }),
        formula('free', 60, 250),
      ],
    ],
    'a fit, then a move down': [
      [formula('f', 560, 250, { width: 300, height: 100 })],
      [dot('p', 695, 295), text('t', 'النقطة أ', 712, 290, { fontSize: 20 })],
    ],
    'a fit of a graph': [
      [line('ax', 900, 480, 1000, 480), dot('p', 950, 300), formula('f', 600, 5, { width: 300 })],
    ],
    'too wide': [[line('ax', 10, 480, 990, 480), dot('p', 500, 300)], [formula('f', 60, 470)]],
    'moves under two groups': [
      [formula('a', 60, 40)],
      [formula('b', 60, 60)],
      [formula('c', 60, 150)],
    ],
    'a transform onto another group': [
      [formula('f', 560, 200, { width: 300, height: 80 })],
      [line('l', 560, 400, 900, 400)],
      [op('wb_transform', { elementId: 'l', kind: 'geometric', dy: -160 })],
    ],
    'a collision after a transform': [
      [
        line('l', 560, 300, 900, 300),
        text('t', 'abcdefghijklmnopqrst', 600, 250, { width: 300, height: 30, fontSize: 18 }),
      ],
      [op('wb_transform', { elementId: 'l', kind: 'geometric', dy: -35 })],
    ],
    'a tie': [[dot('m1', 100, 100)], [dot('m2', 300, 100)], [line('l', 120, 105, 290, 105)]],
    'a line over a text of its group that is no label': [
      [
        line('l', 560, 300, 900, 300),
        text('t', 'abcdefghijklmnopqrst', 600, 285, { width: 300, height: 30, fontSize: 18 }),
      ],
    ],
    'a named group of a line and two lines of text on one place': [
      [
        line('ax', 560, 480, 940, 480, { groupId: 'g' }),
        formula('a', 60, 40, { groupId: 'g' }),
        formula('b', 60, 100, { groupId: 'g' }),
      ],
    ],
    'one reference to two drawings a window apart': [
      [formula('a', 60, 40)],
      [formula('b', 60, 900)],
      [refer('a', 'b')],
    ],
    'one line on a diagram, held': [
      [
        ...graph,
        text('xl', 'س', 900, 440, { width: 40, height: 30, fontSize: 18, groupId: 'graph' }),
      ],
      [
        line('plot', 580, 460, 900, 140, { groupId: 'curve' }),
        formula('fx', 880, 430, { width: 60, height: 50, groupId: 'curve' }),
      ],
    ],
    'a fit that brings a line onto a diagram': [
      [
        ...graph,
        text('lb', 'ص', 900, 200, { width: 40, height: 30, fontSize: 18, groupId: 'graph' }),
      ],
      [
        line('p2', 950, 300, 1010, 300, { groupId: 'extra' }),
        formula('fz', 935, 195, { width: 60, height: 40, groupId: 'extra' }),
      ],
    ],
    'a label on its own connector': [
      [formula('a', 20, 200, { width: 200 })],
      [formula('b', 700, 200, { width: 200 })],
      [formula('c', 250, 185, { width: 420, height: 50 })],
      [formula('d', 250, 245, { width: 420, height: 50 })],
      [link('ab', 'a', 'b', { label: 'ثم' })],
    ],
    'two diagrams': [
      [
        line('a1', 100, 100, 300, 100, { groupId: 'one' }),
        line('a2', 100, 100, 100, 300, { groupId: 'one' }),
      ],
      [
        line('b1', 200, 200, 400, 200, { groupId: 'two' }),
        line('b2', 200, 200, 200, 400, { groupId: 'two' }),
      ],
    ],
    'a line alone 40 under a diagram, held; and one 41 under it, moved': [
      [
        line('d1', 100, 100, 300, 100, { groupId: 'd' }),
        line('d2', 100, 100, 100, 300, { groupId: 'd' }),
      ],
      [formula('f', 350, 320, { width: 300, height: 80, groupId: 'f' })],
      [line('l', 250, 342, 600, 342, { groupId: 'solo' })],
      [line('m', 250, 343, 600, 343, { groupId: 'other' })],
    ],
    'a marker alone 21 from a diagram, held': [
      [
        line('ax', 560, 480, 900, 480, { groupId: 'graph' }),
        line('ay', 600, 500, 600, 100, { groupId: 'graph' }),
        text('xr', 'س', 910, 465, { width: 40, height: 30, fontSize: 18, groupId: 'graph' }),
      ],
      [dot('m', 922, 472, 16, { groupId: 'pt' })],
    ],
    'a connector through a box, and a covered label': [
      [formula('a', 60, 40), formula('b', 60, 128)],
      [formula('c', 480, 60, { width: 400, height: 160 })],
      [link('ab', 'a', 'b', { label: 'ثم' })],
      [formula('d', 580, 400), formula('e', 580, 488), link('de', 'd', 'e')],
    ],
    'numbers that are not finite when added': [
      [formula('a', 60, -1.7e308, { groupId: 'g' }), formula('b', 60, 1.7e308, { groupId: 'g' })],
      [formula('c', 600, 1e308, { height: 1e308 })],
      [formula('d', 600, 1e308, { height: 1e308 })],
      [formula('e', -1.7e308, 40)],
    ],
    'a connector span, references and a delete': [
      [
        formula('a', 60, 40, { groupId: 'first' }),
        formula('b', 60, 100, { groupId: 'second' }),
        link('ab', 'a', 'b', { groupId: 'second' }),
      ],
      [refer('a', 'b', 'ab'), op('wb_delete', { elementId: 'a' })],
      [formula('z', 60, 60), refer('z', 'b')],
    ],
    // The three boards of the P2c review (findings 1, 2 and 4).
    'a later label frees the place an earlier label was refused': [
      [
        line('ax', 560, 480, 940, 480),
        line('up', 560, 420, 940, 420),
        label('l1', 600, 470),
        label('l2', 650, 400),
      ],
    ],
    'a plotted line past x 980, on its graph as written': [
      graph,
      [line('plot', 700, 300, 1000, 300, { groupId: 'curve' })],
    ],
    'a delete leaves one line of a diagram alone on another diagram': [
      [
        line('a1', 100, 300, 200, 300, { groupId: 'one' }),
        line('a2', 100, 500, 200, 500, { groupId: 'one' }),
      ],
      [line('b1', 420, 305, 600, 305, { groupId: 'two' })],
      [line('b2', 150, 305, 400, 305, { groupId: 'two' })],
      [op('wb_delete', { elementId: 'b1' })],
      [formula('f', 60, 700)],
    ],
  };
  return Object.entries(boards).map(([id, steps]) => {
    const input: Action[] = [speech()];
    for (const step of steps) input.push(...step, speech());
    return { id, input };
  });
};

describe('P2c a second pass through the guard changes nothing: guard(guard(x)) = guard(x) (plan §4.4.1, invariants I1 to I6)', () => {
  const keyOf = (d: LectureBoardGuardDetail): string =>
    [d.code, d.rule, d.mintedId, JSON.stringify(d.corrected?.elementIds ?? null)].join('|');
  // What only a first pass can record: a movement, a tie, an invalid name, and a drawing
  // left to detection. (A connector in a named group with an end outside it is a fact of the
  // stored board and is recorded on every pass, with nothing changed.)
  const FIRST_PASS_ONLY = [REFLOW, MOVE, AMBIGUOUS, 'WB_GROUP_ID_INVALID'];
  const firstPassOnly = (entry: { code: string; rule?: string; rules?: string[] }): boolean =>
    FIRST_PASS_ONLY.includes(entry.code) ||
    entry.rule === 'group.missing' ||
    (entry.rules ?? []).includes('group.missing');

  /** One board through the guard twice; returns what the first pass did, for the totals. */
  function twice(board: FixtureBoard) {
    const first = guard(board.input);
    const second = guard(first.out);
    // Every field of every action, ids, group ids and coordinates; only the random action
    // `id` differs.
    expect(withoutIds(second.out)).toBe(withoutIds(first.out));
    // I1 and I2: every drawing carries a minted group id, numbered by first appearance.
    const groupIds = first.stored
      .filter((a) => String(a.type).startsWith('wb_draw_'))
      .map((a) => String(a.groupId));
    const seen = [...new Set(groupIds)];
    expect(seen).toEqual(seen.map((_, at) => `wbg_${at + 1}`));
    // The second pass removes nothing and corrects nothing: no code, no movement, no tie,
    // nothing left to detection. Its evidence is a part of the first pass's.
    const firstDetails = first.findings.details ?? [];
    const secondDetails = second.findings.details ?? [];
    expect(second.findings.codes).toEqual([]);
    expect(secondDetails.filter(firstPassOnly)).toEqual([]);
    expect((second.findings.summary ?? []).filter(firstPassOnly)).toEqual([]);
    const firstKeys = new Set(firstDetails.map(keyOf));
    expect(secondDetails.map(keyOf).filter((key) => !firstKeys.has(key))).toEqual([]);
    // What could not be settled is reported again, under the same rule, for the same drawings.
    const unresolved = (details: readonly LectureBoardGuardDetail[]) =>
      details
        .filter((d) => d.code === UNRESOLVED)
        .map(keyOf)
        .sort();
    expect(unresolved(secondDetails)).toEqual(unresolved(firstDetails));
    return {
      moved: firstDetails.filter((d) => d.code === REFLOW || d.code === MOVE).length,
      unresolved: firstDetails.filter((d) => d.code === UNRESOLVED).length,
    };
  }

  it.each(FIXTURE_BOARDS.map((board) => [board.id, board] as const))('fixture %s', (_id, board) => {
    twice(board);
  });

  it.each(inlineBoards().map((board) => [board.id, board] as const))('%s', (_id, board) => {
    twice(board);
  });

  it('the boards are a meaningful corpus (counted here, whatever ran before)', () => {
    expect(FIXTURE_BOARDS).toHaveLength(78);
    const totalOf = (boards: readonly FixtureBoard[]) => {
      const total = { moved: 0, unresolved: 0 };
      for (const board of boards) {
        const counted = twice(board);
        total.moved += counted.moved;
        total.unresolved += counted.unresolved;
      }
      return total;
    };
    // The fixtures: 25 recorded movements (N-CONN-01 1, N-REG-01 1, U-GRAPH-01 1, F-LAY-05
    // 1; lesson 336: scene 8 2, 12 8, 21 3, 22 1, 24 3, 25 4) and 18 unresolved findings
    // (seven slope triangles × 2, U-GRAPH-01 2, scene 8 2).
    expect(totalOf(FIXTURE_BOARDS)).toEqual({ moved: 25, unresolved: 18 });
    // The boards of this file add every movement and every unresolved route several times.
    const inline = totalOf(inlineBoards());
    expect(inline.moved).toBeGreaterThanOrEqual(15);
    expect(inline.unresolved).toBeGreaterThanOrEqual(10);
  });

  // The evidence codes of the sequence, with every rule the plan names for them (§4.4.2,
  // §4.4.1, §4.5), and no other. The four movements are the five rules of the first code
  // (in step 3 of the sequence) and the two of the second (in its step 5).
  it('every rule of the plan’s tables is reached by a board here, and no other rule is ever recorded', () => {
    const PLAN: Record<string, string[]> = {
      [REFLOW]: [
        'layout.compare-row',
        'layout.flow-order',
        'layout.flow-spacing',
        'layout.label-fit',
        'layout.label-nudge',
      ],
      [MOVE]: ['layout.group-down', 'layout.group-fit'],
      [UNRESOLVED]: [
        'layout.connector-crossing',
        'layout.connector-label-covered',
        'layout.diagram-overlap',
        'layout.group-too-wide',
        'layout.label-no-room',
        'layout.line-over-content',
        'layout.no-progress',
        'layout.non-finite',
        'layout.rigid-overlap',
        'layout.transform-collision',
      ],
      [AMBIGUOUS]: ['group.tie'],
      [FALLBACK]: ['group.connector-span', 'group.missing'],
      [CAMERA]: ['camera.oversized-element', 'camera.unsequenced'],
    };
    const seen = new Map<string, Set<string>>();
    const note = (code: string, rule: string): void => {
      if (!LAYOUT_EVIDENCE.test(code)) return;
      seen.set(code, (seen.get(code) ?? new Set()).add(rule));
    };
    for (const board of [...FIXTURE_BOARDS, ...inlineBoards()]) {
      const { findings } = guard(board.input);
      for (const detail of findings.details ?? []) note(detail.code, detail.rule);
      for (const entry of findings.summary ?? [])
        for (const rule of entry.rules) note(entry.code, rule);
    }
    expect(Object.fromEntries([...seen].map(([code, rules]) => [code, [...rules].sort()]))).toEqual(
      PLAN,
    );
  });
});

describe('P2c movement on every fixture, authored against stored (plan §4.4.2, "What every step preserves")', () => {
  const isDrawing = (a: Fields) => String(a.type).startsWith('wb_draw_');
  const isConnector = (a: Fields) => a.from !== undefined || a.to !== undefined;

  function authoredAgainstStored(board: FixtureBoard) {
    const { stored, findings } = guard(board.input);
    const details = findings.details ?? [];
    const dropped = new Set(
      details.filter((d) => d.outcome === 'dropped').map((d) => d.actionIndex),
    );
    const written = (board.input as unknown as Fields[]).filter(
      (a, index) => isDrawing(a) && !dropped.has(index),
    );
    const drawn = stored.filter(isDrawing);
    expect(drawn.map((a) => a.type)).toEqual(written.map((a) => a.type));
    const counted = { moved: 0, resized: 0, repaired: 0 };
    // A drawing whose content the guard repaired before any layout (stage 2: a TeX repair).
    const repaired = new Set(
      details
        .filter((d) => d.outcome === 'corrected' && d.code === 'WB_GUARD_PROJECTION')
        .map((d) => d.actionIndex),
    );
    const indices = (board.input as unknown as Fields[]).flatMap((a, index) =>
      isDrawing(a) && !dropped.has(index) ? [index] : [],
    );
    const offsets = new Map<string, { rigid: boolean; dx: number; dy: number }[]>();
    drawn.forEach((now, k) => {
      const was = written[k]!;
      if (isConnector(was)) return;
      // Layout writes positions and one size default: every formula, text and table cell is
      // byte-identical (a stage 2 repair of the content aside).
      if (repaired.has(indices[k]!)) counted.repaired += 1;
      else for (const key of ['latex', 'content', 'data']) expect(now[key]).toEqual(was[key]);
      let offset: { dx: number; dy: number };
      if (now.type === 'wb_draw_line') {
        offset = {
          dx: (now.startX as number) - (was.startX as number),
          dy: (now.startY as number) - (was.startY as number),
        };
        // A line keeps its own vector: both ends move by the same amount.
        expect([
          (now.endX as number) - (was.endX as number),
          (now.endY as number) - (was.endY as number),
        ]).toEqual([offset.dx, offset.dy]);
      } else {
        if (typeof was.x !== 'number' || typeof was.y !== 'number') return;
        offset = { dx: (now.x as number) - was.x, dy: (now.y as number) - was.y };
        // A size changes only where none was written (the label fit), and a written font
        // size is never changed.
        if (was.width !== undefined) expect(now.width).toBe(Math.min(was.width as number, 960));
        if (was.height !== undefined && now.type !== 'wb_draw_table') {
          expect(now.height).toBe(was.height);
        }
        if (was.fontSize !== undefined) expect(now.fontSize).toBe(was.fontSize);
        const fallback = now.type === 'wb_draw_text' ? [400, 100] : [400, 80];
        if (
          now.type !== 'wb_draw_table' &&
          now.type !== 'wb_draw_shape' &&
          (now.width !== ((was.width as number | undefined) ?? fallback[0]) ||
            now.height !== ((was.height as number | undefined) ?? fallback[1]))
        ) {
          counted.resized += 1;
        }
      }
      // An upward move is a label's nudge: a text or a formula, by at most 40.
      if (offset.dy < 0) {
        expect(['wb_draw_text', 'wb_draw_latex']).toContain(now.type);
        expect(offset.dy).toBeGreaterThanOrEqual(-40);
      }
      if (offset.dx !== 0 || offset.dy !== 0) counted.moved += 1;
      const rigid = now.type === 'wb_draw_line' || now.type === 'wb_draw_shape';
      const list = offsets.get(String(now.groupId)) ?? [];
      list.push({ rigid, ...offset });
      offsets.set(String(now.groupId), list);
    });
    for (const members of offsets.values()) {
      // No drawing moves sideways alone: one horizontal offset for the whole group.
      expect(new Set(members.map((member) => member.dx)).size).toBe(1);
      // A rigid group keeps every internal vector: its lines and markers share one offset.
      const rigid = members.filter((member) => member.rigid);
      expect(new Set(rigid.map((member) => `${member.dx}|${member.dy}`)).size).toBeLessThanOrEqual(
        1,
      );
    }
    return counted;
  }

  it.each(FIXTURE_BOARDS.map((board) => [board.id, board] as const))('%s', (_id, board) => {
    authoredAgainstStored(board);
  });

  it('the totals of the two fixtures: 24 drawings moved, 2 labels resized, and none sideways', () => {
    const total = { moved: 0, resized: 0, repaired: 0 };
    for (const board of FIXTURE_BOARDS) {
      const counted = authoredAgainstStored(board);
      total.moved += counted.moved;
      total.resized += counted.resized;
      total.repaired += counted.repaired;
    }
    // Moved: N-CONN-01 1, N-REG-01 1, U-GRAPH-01 1 (its label; the slope arrow stays),
    // F-LAY-05 1; lesson 336: scene 12 8, scene 21 3, scene 22 1, scene 24 4, scene 25 4.
    // Resized: the two labels of scene 8. Repaired before layout: the `\quad` of lesson 336
    // scene 12 (`wb_3`).
    expect(total).toEqual({ moved: 24, resized: 2, repaired: 1 });
  });
});

describe('P2c resources: the indexed comparison, the stress boards, and no provider (plan §4.13)', () => {
  const provider = vi.fn(() => {
    throw new Error('the board guard must not call a provider or the network');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** A stored board of boxes: `[x, y, width, height]` each, every one a group of its own. */
  const storedBoxes = (boxes: readonly (readonly number[])[]): Fields[] => [
    { type: 'wb_open' },
    ...boxes.map(([x, y, width, height], k) => ({
      type: 'wb_draw_latex',
      elementId: `wb_${k + 1}`,
      groupId: `wbg_${k + 1}`,
      latex: 'x = 1',
      x,
      y,
      width,
      height,
    })),
  ];

  it('the indexed comparison and the plain pair-by-pair comparison give the same pairs, stated by hand on a small board', () => {
    const stored = storedBoxes([
      [0, 0, 100, 100],
      // Shares 50 × 50 with the first.
      [50, 50, 100, 100],
      // Under both, touching the second at y 150.
      [50, 150, 100, 100],
      // Shares 7 of height with the third: not material.
      [50, 243, 100, 100],
    ]);
    expect(boardMaterialPairKeysV16(stored, false)).toEqual(['wb_1|wb_2']);
    expect(boardMaterialPairKeysV16(stored, true)).toEqual(['wb_1|wb_2']);
  });

  it('a tall box that starts above everything stays a candidate for all it meets; a line from top to bottom too', () => {
    const boxes: number[][] = [[0, 0, 100, 9000]];
    // 40 boxes down the board, every second one over the tall box.
    for (let k = 0; k < 40; k += 1) boxes.push([k % 2 === 0 ? 50 : 300, 100 + 220 * k, 200, 100]);
    const stored = [
      ...storedBoxes(boxes),
      {
        type: 'wb_draw_line',
        elementId: 'wb_42',
        groupId: 'wbg_42',
        startX: 400,
        startY: 0,
        endX: 400,
        endY: 9000,
        width: 2,
      },
    ];
    const plain = boardMaterialPairKeysV16(stored, false);
    expect(boardMaterialPairKeysV16(stored, true)).toEqual(plain);
    // The 20 boxes at x 50 share 50 × 100 with the tall box; the 20 at x 300–500 are
    // crossed by the line at x 400.
    expect(plain.filter((key) => key.startsWith('wb_1|'))).toHaveLength(20);
    expect(plain.filter((key) => key.endsWith('|wb_42'))).toHaveLength(20);
    expect(plain).toHaveLength(40);
  });

  it('many boxes scattered over one band, and boxes whose top is not a number: the two comparisons agree', () => {
    // A fixed pseudo-random sequence (no clock, no Math.random).
    let seed = 20261208;
    const next = (): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const boxes: number[][] = [];
    for (let k = 0; k < 240; k += 1) {
      boxes.push([
        Math.round(next() * 900),
        Math.round(next() * 600),
        40 + Math.round(next() * 160),
        20 + Math.round(next() * 120),
      ]);
    }
    boxes.push([100, 1e308, 400, 1e308], [100, 1e308, 400, 1e308]);
    const stored = storedBoxes(boxes);
    const plain = boardMaterialPairKeysV16(stored, false);
    expect(plain.length).toBeGreaterThan(1000);
    expect(boardMaterialPairKeysV16(stored, true)).toEqual(plain);
    // The two boxes whose bottom is not finite cover each other, and both comparisons say so.
    expect(plain).toContain('wb_241|wb_242');
  });

  it('on every fixture the two comparisons give the same pairs, and every pair that is left was reported', () => {
    let pairs = 0;
    for (const board of [...FIXTURE_BOARDS, ...inlineBoards()]) {
      const { stored, findings } = guard(board.input);
      const plain = boardMaterialPairKeysV16(stored, false);
      expect(boardMaterialPairKeysV16(stored, true), board.id).toEqual(plain);
      // Guard stage 7 leaves no silent pair: each one is named by an unresolved finding.
      const named = (findings.details ?? [])
        .filter((d) => d.code === UNRESOLVED)
        .map((d) =>
          [...((d.corrected?.elementIds as string[] | undefined) ?? [])].sort().join('|'),
        );
      for (const key of plain) {
        expect(named, `${board.id}: ${key}`).toContain(key.split('|').sort().join('|'));
      }
      if (FIXTURE_BOARDS.includes(board)) pairs += plain.length;
    }
    // The fixtures: the seven slope triangles (two lines over one label each), the two
    // labels of lesson 336 scene 8 on their axis, and the slope arrow of U-GRAPH-01, which
    // is held on its diagram over the label it crosses.
    expect(pairs).toBe(7 * 2 + 2 + 1);
  });

  const stress: [string, () => Action[][], (board: ReturnType<typeof lay>) => void][] = [
    [
      '60 operations over about 3,000 units',
      () =>
        Array.from({ length: 30 }, (_, s) => [
          formula(`l${s}`, 60, 40 + 100 * s),
          formula(`r${s}`, 540, 40 + 100 * s),
        ]),
      (board) => {
        expect(board.evidence).toEqual([]);
        expect(board.box('r29')).toEqual([540, 2940, 400, 80]);
      },
    ],
    [
      '300 operations, dense: each written 50 under the one before, over about 26,000 units once spaced',
      () => Array.from({ length: 300 }, (_, s) => [formula(`f${s}`, 60, 40 + 50 * s)]),
      (board) => {
        // Each one is a group and goes under the one before it: 88 apart.
        expect(board.box('f1')).toEqual([60, 128, 400, 80]);
        expect(board.box('f299')).toEqual([60, 40 + 88 * 299, 400, 80]);
        expect(board.summary.find((entry) => entry.code === MOVE)).toMatchObject({
          count: 299,
          rules: ['layout.group-down'],
        });
        expect(board.details).toHaveLength(48);
      },
    ],
    [
      'many boxes in one horizontal band',
      () =>
        Array.from({ length: 120 }, (_, k) => [
          formula(`b${k}`, 20 + 106 * (k % 9), 40, { width: 100, height: 40 }),
        ]),
      (board) => {
        // Nine columns; each box goes under the ones written before it in its column.
        expect(board.box('b8')).toEqual([868, 40, 100, 40]);
        expect(board.box('b9')).toEqual([20, 88, 100, 40]);
        expect(board.box('b119')).toEqual([20 + 106 * 2, 40 + 48 * 13, 100, 40]);
      },
    ],
    [
      'one element 9,000 units tall, and a line from the top of the board to its bottom',
      () => [
        [formula('tall', 60, 40, { height: 9000 })],
        [line('rule', 500, 20, 500, 9000)],
        ...Array.from({ length: 20 }, (_, k) => [formula(`s${k}`, 560, 40 + 450 * k)]),
      ],
      (board) => {
        expect(board.box('tall')).toEqual([60, 40, 400, 9000]);
        expect(board.ends('rule')).toEqual([500, 20, 500, 9000]);
        expect(board.box('s19')).toEqual([560, 8590, 400, 80]);
        expect(board.details.every((d) => isRoutineBoardGuardCode(d.code))).toBe(true);
      },
    ],
    [
      'very large finite coordinates, and sums that stop being finite',
      () => [
        [formula('a', 60, -1.7e308, { groupId: 'g' }), formula('b', 60, 1.7e308, { groupId: 'g' })],
        [formula('c', 600, 1e308, { height: 1e308 })],
        [formula('d', 600, 1e308, { height: 1e308 })],
        [formula('e', 60, 1e300), formula('f', 60, 1e300)],
      ],
      (board) => {
        // Every drawing is kept exactly as written, and nothing is dropped for its size.
        expect(board.findings.codes).toEqual([]);
        expect(board.box('a')).toEqual([60, -1.7e308, 400, 80]);
        expect(board.box('b')).toEqual([60, 1.7e308, 400, 80]);
        expect(board.box('d')).toEqual([600, 1e308, 400, 1e308]);
        expect([board.box('e'), board.box('f')]).toEqual([
          [60, 1e300, 400, 80],
          [60, 1e300, 400, 80],
        ]);
        const rules = new Set(
          board.details.filter((d) => d.code === UNRESOLVED).map((d) => d.rule),
        );
        expect(rules).toEqual(new Set(['layout.non-finite']));
      },
    ],
  ];

  it.each(stress)('stress: %s', (_name, steps, check) => {
    vi.stubGlobal('fetch', provider);
    const board = lay(steps());
    // Complete: every drawing kept, speech and phase valid, plain JSON, nothing removed.
    expect(valid(board.out)).toEqual([]);
    expect(board.out.filter((a) => a.type === 'speech')).toEqual(
      board.input.filter((a) => a.type === 'speech'),
    );
    expect(JSON.parse(JSON.stringify(board.out))).toEqual(board.out);
    check(board);
    // The same board again, and the indexed comparison against the plain one.
    expect(withoutIds(guard(board.out).out)).toBe(withoutIds(board.out));
    expect(boardMaterialPairKeysV16(board.stored, true)).toEqual(
      boardMaterialPairKeysV16(board.stored, false),
    );
    expect(provider).not.toHaveBeenCalled();
  });
});
