import { describe, it, expect, expectTypeOf } from 'vitest';
import {
  SCENE_TYPES,
  WHITEBOARD_COLORS,
  WHITEBOARD_EPISODE_FORMAT_VERSION,
  WHITEBOARD_EXTENSION_OP_KINDS,
  WHITEBOARD_TRANSFORM_KINDS,
  WHITEBOARD_UPSTREAM_OP_KINDS,
  WHITEBOARD_WIDGET_KINDS,
  isSceneType,
  isWhiteboardEpisodeContent,
  normalizeScene,
  validateScene,
  validateWhiteboardEpisodeContent,
  whiteboardCueOrderViolations,
  whiteboardCueSpans,
  whiteboardEpisodeIssues,
  whiteboardOpError,
  type Action,
  type QuizContent,
  type Scene,
  type SceneContent,
  type SceneType,
  type SlideContent,
  type WhiteboardEpisodeContent,
  type WhiteboardOp,
  type WhiteboardOpKind,
  type WhiteboardProgramStep,
  type WhiteboardTransformOp,
} from '@openmaic/dsl';

/**
 * WB-C02: the board program contract (C1). The upstream op rules are reproduced from the
 * pinned Whiteboard AI Tutor player (`cfc65a86`); the Kafuo extensions, the stable ids and
 * the `whiteboard-episode` scene type (TC-01 route A) are added beside them, and every
 * legacy scene validates exactly as before.
 */

// ---------------------------------------------------------------------------
// Reference: the pinned upstream rules, transcribed with types added and nothing else.
// cfc65a86 player/index.html:113–114 (COLORS) and :180–204 (validateOp);
// player/widgets/runtime.js:20–25 (widgetCheck) with the two registered kinds
// (supply-demand.js:60, seasons.js:50). Plain objects, as upstream.
//
// Whiteboard AI Tutor — MIT License
//
// Copyright (c) 2026 Whiteboard AI Tutor contributors
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.
// ---------------------------------------------------------------------------
type Loose = Record<string, unknown>;
const COLORS: Record<string, string> = {
  ink: '#1d1d1f',
  blue: '#1f4fd8',
  red: '#d32f2f',
  green: '#1b8a4a',
  gray: '#9a9a9a',
};
COLORS.sun = '#d98f00';
const WIDGETS: Record<string, object> = { 'supply-demand': {}, seasons: {} };
const isNum = (v: unknown) => typeof v === 'number' && isFinite(v);
function widgetCheck(op: Loose): string | null {
  if (typeof op.id !== 'string' || !op.id) return 'missing id';
  if (!WIDGETS[op.kind as string]) return `unknown widget kind ${JSON.stringify(op.kind)}`;
  if (
    op.params !== undefined &&
    (typeof op.params !== 'object' || op.params === null || Array.isArray(op.params))
  )
    return 'params must be an object';
  return null;
}
function upstreamValidateOp(input: unknown): string | null {
  const op = input as Loose;
  if (!op || typeof op !== 'object') return 'not an object';
  const k = op.op;
  if (k === 'widget') return widgetCheck(op);
  if (!['write', 'line', 'rect', 'ellipse', 'path', 'erase'].includes(k as string))
    return `unknown op ${k}`;
  if (k === 'erase') {
    const n = (op.ids ? 1 : 0) + (op.region ? 1 : 0) + (op.all ? 1 : 0);
    if (n !== 1) return 'erase needs exactly one of ids / region / all';
    if (op.ids && !(Array.isArray(op.ids) && op.ids.every((s) => typeof s === 'string')))
      return 'ids must be an array of strings';
    if (op.region && !['x', 'y', 'w', 'h'].every((f) => isNum((op.region as Loose)[f])))
      return 'region needs numeric x, y, w, h';
    return null;
  }
  if (typeof op.id !== 'string' || !op.id) return 'missing id';
  const need: Record<string, string[]> = {
    write: ['x', 'y'],
    line: ['x1', 'y1', 'x2', 'y2'],
    rect: ['x', 'y', 'w', 'h'],
    ellipse: ['cx', 'cy', 'rx', 'ry'],
    path: [],
  };
  for (const f of need[k as string]) if (!isNum(op[f])) return `field ${f} must be a number`;
  if (k === 'write' && (typeof op.text !== 'string' || !op.text)) return 'missing text';
  if (k === 'path' && (typeof op.d !== 'string' || !op.d)) return 'missing d';
  if (op.color !== undefined && !COLORS[op.color as string])
    return `color ${op.color} is not one of ink/blue/red/green/gray`;
  if (op.fill !== undefined && !COLORS[op.fill as string])
    return `invalid fill ${JSON.stringify(op.fill)}`;
  if (op.size !== undefined && !(isNum(op.size) && (op.size as number) > 0))
    return 'size must be positive';
  if (op.width !== undefined && !(isNum(op.width) && (op.width as number) > 0))
    return 'width must be positive';
  if (op.anchor !== undefined && !['start', 'middle'].includes(op.anchor as string))
    return 'anchor must be start or middle';
  if (op.arrow !== undefined && ![true, false, 'both'].includes(op.arrow as boolean))
    return 'arrow must be true, false or "both"';
  return null;
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const W = { op: 'write', id: 't', x: 60, y: 40, text: 'Hi' };
const L = { op: 'line', id: 'l', x1: 0, y1: 0, x2: 10, y2: 10 };
const R = { op: 'rect', id: 'r', x: 0, y: 0, w: 10, h: 10 };
const E = { op: 'ellipse', id: 'e', cx: 5, cy: 5, rx: 3, ry: 2 };
const P = { op: 'path', id: 'p', d: 'M 0 0 L 10 10' };
const G = { op: 'widget', id: 'sd', kind: 'supply-demand' };

function without(op: Loose, field: string): Loose {
  const copy = { ...op };
  delete copy[field];
  return copy;
}

const COLOUR = 'is not one of ink/blue/red/green/gray';
const ERASE_ONE = 'erase needs exactly one of ids / region / all';
const REGION = 'region needs numeric x, y, w, h';
const ARROW = 'arrow must be true, false or "both"';

/** Every `validateOp` rejection of the pinned player, with upstream's exact message. */
const UPSTREAM_REJECTIONS: [string, unknown, string][] = [
  ['null', null, 'not an object'],
  ['undefined', undefined, 'not an object'],
  ['zero', 0, 'not an object'],
  ['a number', 5, 'not an object'],
  ['an empty string', '', 'not an object'],
  ['a string', 'write', 'not an object'],
  ['false', false, 'not an object'],
  ['true', true, 'not an object'],
  ['an array, which upstream reads as an object', [], 'unknown op undefined'],
  ['no op', {}, 'unknown op undefined'],
  ['an unknown op', { op: 'circle' }, 'unknown op circle'],
  ['an op name in another case', { ...W, op: 'Write' }, 'unknown op Write'],
  ['a numeric op', { op: 7 }, 'unknown op 7'],
  ['erase with nothing', { op: 'erase' }, ERASE_ONE],
  ['erase with ids and all', { op: 'erase', ids: ['a'], all: true }, ERASE_ONE],
  [
    'erase with a region and all',
    { op: 'erase', region: { x: 0, y: 0, w: 1, h: 1 }, all: true },
    ERASE_ONE,
  ],
  ['erase with all: 0', { op: 'erase', all: 0 }, ERASE_ONE],
  ['erase with ids: ""', { op: 'erase', ids: '' }, ERASE_ONE],
  ['erase with ids as a string', { op: 'erase', ids: 'a' }, 'ids must be an array of strings'],
  ['erase with a numeric id', { op: 'erase', ids: ['a', 1] }, 'ids must be an array of strings'],
  ['erase with ids as an object', { op: 'erase', ids: {} }, 'ids must be an array of strings'],
  ['erase with a region missing h', { op: 'erase', region: { x: 0, y: 0, w: 1 } }, REGION],
  [
    'erase with a string in the region',
    { op: 'erase', region: { x: '0', y: 0, w: 1, h: 1 } },
    REGION,
  ],
  [
    'erase with an infinite region',
    { op: 'erase', region: { x: 0, y: 0, w: Infinity, h: 1 } },
    REGION,
  ],
  ['erase with region: true', { op: 'erase', region: true }, REGION],
  ['write with no id', without(W, 'id'), 'missing id'],
  ['write with an empty id', { ...W, id: '' }, 'missing id'],
  ['line with a numeric id', { ...L, id: 3 }, 'missing id'],
  ['path with no id', without(P, 'id'), 'missing id'],
  ['write with no x', without(W, 'x'), 'field x must be a number'],
  ['write with a string y', { ...W, y: '40' }, 'field y must be a number'],
  ['line with no x2', without(L, 'x2'), 'field x2 must be a number'],
  ['line with NaN y1', { ...L, y1: NaN }, 'field y1 must be a number'],
  ['rect with no h', without(R, 'h'), 'field h must be a number'],
  ['rect with a null w', { ...R, w: null }, 'field w must be a number'],
  ['ellipse with an infinite ry', { ...E, ry: Infinity }, 'field ry must be a number'],
  ['ellipse with no cx', without(E, 'cx'), 'field cx must be a number'],
  ['write with no text', without(W, 'text'), 'missing text'],
  ['write with an empty text', { ...W, text: '' }, 'missing text'],
  ['write with a numeric text', { ...W, text: 5 }, 'missing text'],
  ['path with no d', without(P, 'd'), 'missing d'],
  ['path with an empty d', { ...P, d: '' }, 'missing d'],
  ['an unknown colour', { ...W, color: 'purple' }, `color purple ${COLOUR}`],
  ['a null colour', { ...R, color: null }, `color null ${COLOUR}`],
  ['a hex colour', { ...L, color: '#ff0000' }, `color #ff0000 ${COLOUR}`],
  ['an unknown fill', { ...R, fill: 'pink' }, 'invalid fill "pink"'],
  ['a null fill', { ...E, fill: null }, 'invalid fill null'],
  ['a boolean fill', { ...P, fill: true }, 'invalid fill true'],
  ['size 0', { ...W, size: 0 }, 'size must be positive'],
  ['a negative size', { ...W, size: -40 }, 'size must be positive'],
  ['a string size', { ...W, size: '40' }, 'size must be positive'],
  ['width 0', { ...L, width: 0 }, 'width must be positive'],
  ['a null width', { ...R, width: null }, 'width must be positive'],
  ['anchor left', { ...W, anchor: 'left' }, 'anchor must be start or middle'],
  ['arrow "start"', { ...L, arrow: 'start' }, ARROW],
  ['arrow 1', { ...P, arrow: 1 }, ARROW],
  ['arrow null', { ...L, arrow: null }, ARROW],
  ['a widget with no id', { op: 'widget', kind: 'seasons' }, 'missing id'],
  ['a widget with an empty id', { ...G, id: '' }, 'missing id'],
  ['a widget of an unknown kind', { ...G, kind: 'pie-chart' }, 'unknown widget kind "pie-chart"'],
  ['a widget with no kind', without(G, 'kind'), 'unknown widget kind undefined'],
  ['a widget with params as a list', { ...G, params: [] }, 'params must be an object'],
  ['a widget with null params', { ...G, params: null }, 'params must be an object'],
  ['a widget with params as a string', { ...G, params: 'show' }, 'params must be an object'],
  // The first problem wins, in upstream's order.
  ['no id before a bad field', { op: 'write', x: '0', text: '', color: 'pink' }, 'missing id'],
  [
    'a field before the text',
    { op: 'write', id: 't', x: '0', y: 0, text: '' },
    'field x must be a number',
  ],
  ['the text before the colour', { ...W, text: '', color: 'pink' }, 'missing text'],
  ['the colour before the fill', { ...R, color: 'pink', fill: 'pink' }, `color pink ${COLOUR}`],
  ['the fill before the size', { ...R, fill: 'pink', size: 0 }, 'invalid fill "pink"'],
  ['the size before the width', { ...W, size: 0, width: 0 }, 'size must be positive'],
  ['the width before the anchor', { ...L, width: 0, anchor: 'end' }, 'width must be positive'],
  [
    'the anchor before the arrow',
    { ...L, anchor: 'left', arrow: 'x' },
    'anchor must be start or middle',
  ],
  ['the widget id before its kind', { op: 'widget', kind: 'pie', params: [] }, 'missing id'],
  [
    'the widget kind before its params',
    { ...G, kind: 'pie', params: [] },
    'unknown widget kind "pie"',
  ],
  ['the erase count before its ids', { op: 'erase', ids: 'a', all: true }, ERASE_ONE],
];

/** Upstream ops the pinned `validateOp` accepts, including the cases it leaves unchecked. */
const UPSTREAM_ACCEPTED: [string, unknown][] = [
  ['a minimal write', W],
  [
    'every write field',
    { ...W, text: 'a\nb', size: 54, color: 'ink', anchor: 'middle', underline: true },
  ],
  ['every line field', { ...L, color: 'red', width: 4, arrow: 'both', dash: true }],
  ['a line with arrow true', { ...L, arrow: true }],
  ['a line with arrow false', { ...L, arrow: false }],
  ['every rect field', { ...R, color: 'green', width: 2, fill: 'blue' }],
  ['every ellipse field', { ...E, rotate: 30, color: 'gray', width: 3, fill: 'red' }],
  ['every path field', { ...P, color: 'blue', width: 2, fill: 'gray', arrow: true, dash: false }],
  ['erase by ids', { op: 'erase', ids: ['a', 'b'] }],
  ['erase by region', { op: 'erase', region: { x: 0, y: 0, w: 1600, h: 900 } }],
  ['erase all', { op: 'erase', all: true }],
  ['erase of an id that is not on the board', { op: 'erase', ids: ['ghost'] }],
  ['erase with an empty ids list and all: false', { op: 'erase', ids: [], all: false }],
  ['erase with all: "yes"', { op: 'erase', all: 'yes' }],
  [
    'erase with an id and style fields of its own',
    { op: 'erase', all: true, id: 'x', color: 'purple' },
  ],
  ['the colour sun', { ...W, color: 'sun' }],
  ['the fill sun', { ...R, fill: 'sun' }],
  ['a colour written as a one-item list', { ...W, color: ['blue'] }],
  ['negative rect sizes', { ...R, w: -10, h: -5 }],
  ['negative and zero ellipse radii', { ...E, rx: -3, ry: 0 }],
  ['anchor and arrow on a rect, checked by value only', { ...R, anchor: 'middle', arrow: 'both' }],
  ['an unchecked rotate', { ...E, rotate: 'x' }],
  ['an unchecked dash', { ...L, dash: 'yes' }],
  ['an unchecked underline', { ...W, underline: 'no' }],
  ['a path d that upstream does not parse', { ...P, d: 'not a path' }],
  ['a coordinate beyond the 1600 × 900 board', { ...W, x: 1700, y: 2400 }],
  ['unknown fields', { ...W, note: 'x', layer: 3 }],
  ['a widget with no params', G],
  ['a seasons widget', { op: 'widget', id: 'earth', kind: 'seasons' }],
  [
    'a widget with params and expect',
    { ...G, params: { show: ['axes'] }, expect: { price: 'up' } },
  ],
  ['a widget ignores style fields', { ...G, color: 'purple', size: -1 }],
  ['a widget kind written as a one-item list', { ...G, kind: ['seasons'] }],
];

/**
 * The one deliberate difference: upstream looks colours and widget kinds up on plain
 * objects, where an inherited name (`constructor`, `toString` …) is found. Only own names
 * count here.
 */
const INHERITED_NAMES: [string, unknown, string][] = [
  ['an inherited colour name', { ...W, color: 'constructor' }, `color constructor ${COLOUR}`],
  ['an inherited fill name', { ...R, fill: 'toString' }, 'invalid fill "toString"'],
  [
    'an inherited widget kind',
    { ...G, kind: 'hasOwnProperty' },
    'unknown widget kind "hasOwnProperty"',
  ],
];

describe('whiteboardOpError — the pinned upstream rules', () => {
  it.each(UPSTREAM_REJECTIONS)('rejects %s, with the upstream message', (_name, op, message) => {
    expect(upstreamValidateOp(op)).toBe(message);
    const nativeMessage =
      message === 'anchor must be start or middle' ? message + ' or end' : message;
    expect(whiteboardOpError(op)).toBe(nativeMessage);
  });

  it.each(UPSTREAM_ACCEPTED)('accepts %s, as upstream does', (_name, op) => {
    expect(upstreamValidateOp(op)).toBeNull();
    expect(whiteboardOpError(op)).toBeNull();
  });

  it.each(INHERITED_NAMES)(
    'refuses %s, which upstream finds on the prototype',
    (_name, op, message) => {
      expect(upstreamValidateOp(op)).toBeNull();
      expect(whiteboardOpError(op)).toBe(message);
    },
  );

  it('gives the upstream verdict on every op without Kafuo fields', () => {
    const corpus = [...UPSTREAM_REJECTIONS, ...UPSTREAM_ACCEPTED].map(([, op]) => op);
    for (const op of corpus) {
      const message = upstreamValidateOp(op);
      expect(whiteboardOpError(op)).toBe(
        message === 'anchor must be start or middle' ? message + ' or end' : message,
      );
    }
  });

  it('accepts the Kafuo end anchor for writing', () => {
    expect(whiteboardOpError({ ...W, anchor: 'end' })).toBeNull();
  });

  it('never throws, even on values JSON cannot carry', () => {
    for (const op of [
      { op: Symbol('x') },
      { op: Object.create(null) },
      { ...W, fill: BigInt(1) },
    ]) {
      expect(() => whiteboardOpError(op)).not.toThrow();
      expect(whiteboardOpError(op)).not.toBeNull();
    }
  });
});

// ---------------------------------------------------------------------------
// Kafuo extensions
// ---------------------------------------------------------------------------

const EQ = { op: 'equation', id: 'eq', x: 100, y: 200, latex: 'x^2 + 3x - 4 = 0' };
const TB = {
  op: 'table',
  id: 'tb',
  x: 100,
  y: 300,
  rows: [
    ['x', 'y'],
    ['1', '2'],
  ],
};
const CN = { op: 'connector', id: 'cn', from: 'eq', to: 'tb' };
const TF = { op: 'transform', target: 'eq', kind: 'equivalence', latex: '(x+4)(x-1)=0' };
const IM = {
  op: 'image',
  id: 'im',
  x: 900,
  y: 200,
  w: 400,
  h: 300,
  src: '/api/classroom-media/stage-1/media/src-1.png',
};
const RF = { op: 'refer', ids: ['eq', 'tb'] };

const EXTENSION_ACCEPTED: [string, unknown][] = [
  ['an equation', EQ],
  ['an equation anchored at its end', { ...EQ, anchor: 'end' }],
  ['an equation with every field', { ...EQ, size: 44, color: 'blue', anchor: 'middle' }],
  ['a table', TB],
  [
    'a one-cell table with empty and Arabic cells',
    { ...TB, rows: [['س', '']], size: 32, color: 'ink' },
  ],
  ['a connector', CN],
  [
    'a connector with every field',
    {
      ...CN,
      relation: 'causal',
      label: 'يؤدي إلى',
      color: 'gray',
      width: 3,
      arrow: 'both',
      dash: true,
    },
  ],
  ['an equivalence transform to latex', TF],
  [
    'a representation transform to text',
    { op: 'transform', target: 't', kind: 'representation', text: 'ثلث' },
  ],
  [
    'an approximation transform',
    { op: 'transform', target: 'eq', kind: 'approximation', latex: '\\approx 3.14' },
  ],
  ['a geometric transform', { op: 'transform', target: 'im', kind: 'geometric', dx: 0, dy: 120 }],
  [
    'a geometric transform with dx only',
    { op: 'transform', target: 'im', kind: 'geometric', dx: -40 },
  ],
  ['an image', IM],
  ['an image with alt text', { ...IM, alt: 'شكل من الكتاب' }],
  ['an image by an opaque asset id', { ...IM, src: 'asset_7f3a' }],
  ['a camera target reference', RF],
  ['a camera target reference to one object', { op: 'refer', ids: ['eq'] }],
];

const EXTENSION_REJECTIONS: [string, unknown, string][] = [
  ['an equation with no id', without(EQ, 'id'), 'missing id'],
  ['an equation with no x', without(EQ, 'x'), 'field x must be a number'],
  ['an equation with no latex', without(EQ, 'latex'), 'missing latex'],
  ['an equation with a blank latex', { ...EQ, latex: '  ' }, 'missing latex'],
  ['an equation with an unknown colour', { ...EQ, color: 'pink' }, `color pink ${COLOUR}`],
  ['a table with no id', without(TB, 'id'), 'missing id'],
  ['a table with a string y', { ...TB, y: '1' }, 'field y must be a number'],
  [
    'a table with no rows',
    without(TB, 'rows'),
    'rows must be a non-empty array of non-empty arrays of strings',
  ],
  [
    'a table with an empty row list',
    { ...TB, rows: [] },
    'rows must be a non-empty array of non-empty arrays of strings',
  ],
  [
    'a table with an empty row',
    { ...TB, rows: [[]] },
    'rows must be a non-empty array of non-empty arrays of strings',
  ],
  [
    'a table with a numeric cell',
    { ...TB, rows: [['a', 1]] },
    'rows must be a non-empty array of non-empty arrays of strings',
  ],
  [
    'a ragged table',
    { ...TB, rows: [['a', 'b'], ['c']] },
    'table rows must all have the same number of cells',
  ],
  ['a table with a bad size', { ...TB, size: 0 }, 'size must be positive'],
  ['a connector with no id', without(CN, 'id'), 'missing id'],
  ['a connector with no to', without(CN, 'to'), 'connector needs from and to object ids'],
  ['a connector with an empty from', { ...CN, from: '' }, 'connector needs from and to object ids'],
  ['a connector to itself', { ...CN, to: 'eq' }, 'connector from and to must differ'],
  [
    'a connector with an unknown relation',
    { ...CN, relation: 'causes' },
    'relation must be one of causal/logical/spatial/procedural',
  ],
  ['a connector with an empty label', { ...CN, label: '' }, 'label must be a non-empty string'],
  ['a connector with a bad arrow', { ...CN, arrow: 'start' }, ARROW],
  ['a transform with no target', without(TF, 'target'), 'missing target'],
  [
    'a transform of an unknown kind',
    { ...TF, kind: 'rotation' },
    'transform kind must be one of equivalence/approximation/representation/geometric',
  ],
  [
    'a transform with an empty text',
    { op: 'transform', target: 't', kind: 'representation', text: '' },
    'text must be a non-empty string',
  ],
  [
    'a transform with a string dx',
    { op: 'transform', target: 'im', kind: 'geometric', dx: '4' },
    'field dx must be a number',
  ],
  [
    'a geometric transform with a result',
    { op: 'transform', target: 'im', kind: 'geometric', dx: 1, latex: 'x' },
    'a geometric transform carries dx or dy, not text or latex',
  ],
  [
    'a geometric transform that does not move',
    { op: 'transform', target: 'im', kind: 'geometric' },
    'a geometric transform needs dx or dy',
  ],
  ['an equivalence that moves', { ...TF, dy: 10 }, 'only a geometric transform carries dx or dy'],
  [
    'a transform with two results',
    { ...TF, text: 'x' },
    'a transform result is one text or one latex',
  ],
  [
    'a transform with no result',
    without(TF, 'latex'),
    'a transform result is one text or one latex',
  ],
  ['an image with no id', without(IM, 'id'), 'missing id'],
  ['an image with no h', without(IM, 'h'), 'field h must be a number'],
  ['an image with a zero width', { ...IM, w: 0 }, 'w and h must be positive'],
  ['an image with no src', without(IM, 'src'), 'missing src'],
  [
    'an image from a public URL',
    { ...IM, src: 'https://example.com/a.png' },
    'src must be a protected asset reference, not a URL',
  ],
  [
    'an image from a data URL',
    { ...IM, src: 'data:image/png;base64,AAAA' },
    'src must be a protected asset reference, not a URL',
  ],
  [
    'an image from a protocol-relative URL',
    { ...IM, src: '//cdn.example.com/a.png' },
    'src must be a protected asset reference, not a URL',
  ],
  ['an image with a numeric alt', { ...IM, alt: 5 }, 'alt must be a string'],
  ['a reference with no ids', { op: 'refer' }, 'refer needs a non-empty array of object ids'],
  [
    'a reference with an empty list',
    { op: 'refer', ids: [] },
    'refer needs a non-empty array of object ids',
  ],
  [
    'a reference with an empty id',
    { op: 'refer', ids: ['eq', ''] },
    'refer needs a non-empty array of object ids',
  ],
  [
    'a reference with a numeric id',
    { op: 'refer', ids: [1] },
    'refer needs a non-empty array of object ids',
  ],
  [
    'a reference with a hole',
    { op: 'refer', ids: [, 'eq'] },
    'refer needs a non-empty array of object ids',
  ],
];

const CUE = { sentenceId: 's-1', text: 'المعادلة' };

const KAFUO_FIELDS_ACCEPTED: [string, unknown][] = [
  ['a cue on a write', { ...W, cue: CUE }],
  ['a cue with an occurrence', { ...L, cue: { ...CUE, occurrence: 2 } }],
  ['a cue on an erase', { op: 'erase', all: true, cue: CUE }],
  ['a cue on a widget', { ...G, cue: CUE }],
  ['a cue on a transform', { ...TF, cue: CUE }],
  ['a cue on a camera target reference', { ...RF, cue: CUE }],
  ['a group id on a write', { ...W, groupId: 'wbg_1' }],
  ['a group id on a path', { ...P, groupId: 'wbg_12' }],
  ['a group id on an equation', { ...EQ, groupId: 'wbg_2' }],
  ['a group id on a widget', { ...G, groupId: 'wbg_3' }],
];

const KAFUO_FIELD_REJECTIONS: [string, unknown, string][] = [
  ['a cue that is not an object', { ...W, cue: 's-1' }, 'cue must be an object'],
  ['a cue as a list', { ...W, cue: [CUE] }, 'cue must be an object'],
  ['a cue with no sentence', { ...W, cue: { text: 'x' } }, 'cue needs a sentenceId'],
  [
    'a cue with blank text',
    { ...W, cue: { sentenceId: 's-1', text: '  ' } },
    'cue needs its anchor text',
  ],
  [
    'a cue with occurrence 0',
    { ...W, cue: { ...CUE, occurrence: 0 } },
    'cue occurrence must be a positive integer',
  ],
  [
    'a cue with a fractional occurrence',
    { ...W, cue: { ...CUE, occurrence: 1.5 } },
    'cue occurrence must be a positive integer',
  ],
  [
    'a group id outside the minted form',
    { ...W, groupId: 'g1' },
    'groupId must be a string matching ^wbg_[0-9]+$',
  ],
  ['a numeric group id', { ...R, groupId: 1 }, 'groupId must be a string matching ^wbg_[0-9]+$'],
  ['a null group id', { ...R, groupId: null }, 'groupId must be a string matching ^wbg_[0-9]+$'],
  [
    'a group id on an erase',
    { op: 'erase', all: true, groupId: 'wbg_1' },
    'erase op must not carry groupId',
  ],
  ['a group id on a transform', { ...TF, groupId: 'wbg_1' }, 'transform op must not carry groupId'],
  [
    'a group id on a camera target reference',
    { ...RF, groupId: 'wbg_1' },
    'refer op must not carry groupId',
  ],
  // An upstream problem is reported before a Kafuo field's.
  ['an upstream problem first', { ...W, text: '', cue: 5, groupId: 'x' }, 'missing text'],
];

describe('whiteboardOpError — the Kafuo extensions', () => {
  it.each(EXTENSION_ACCEPTED)('accepts %s', (_name, op) => {
    expect(whiteboardOpError(op)).toBeNull();
  });

  it.each(EXTENSION_REJECTIONS)('rejects %s', (_name, op, message) => {
    expect(whiteboardOpError(op)).toBe(message);
  });

  it.each(KAFUO_FIELDS_ACCEPTED)('accepts %s', (_name, op) => {
    expect(whiteboardOpError(op)).toBeNull();
  });

  it.each(KAFUO_FIELD_REJECTIONS)('rejects %s', (_name, op, message) => {
    expect(whiteboardOpError(op)).toBe(message);
  });

  it('is an unknown op to upstream, so it is never played by an unpatched runtime', () => {
    for (const [, op] of EXTENSION_ACCEPTED) {
      expect(upstreamValidateOp(op)).toBe(`unknown op ${(op as Loose).op}`);
    }
  });
});

// ---------------------------------------------------------------------------
// The program: every op, every extension, stable ids
// ---------------------------------------------------------------------------

const STEP_1: WhiteboardProgramStep = {
  id: 'step-1',
  title: 'المعادلة والشكل',
  say: 'نكتب المعادلة أولا. ثم نرسم الشكل ونربط المعادلة بالجدول.',
  sentences: [
    {
      id: 's-1',
      text: 'نكتب المعادلة أولا.',
      delivery: { mode: 'focused-explanation', rate: 0.95, emphasis: true },
    },
    { id: 's-2', text: 'ثم نرسم الشكل ونربط المعادلة بالجدول.' },
  ],
  ops: [
    {
      op: 'write',
      id: 'title',
      x: 1540,
      y: 40,
      text: 'حل المعادلة\nالخطوة الأولى',
      size: 54,
      color: 'blue',
      anchor: 'start',
      underline: true,
      groupId: 'wbg_1',
      cue: { sentenceId: 's-1', text: 'المعادلة' },
    },
    {
      op: 'line',
      id: 'l1',
      x1: 60,
      y1: 140,
      x2: 1540,
      y2: 140,
      color: 'red',
      width: 4,
      arrow: 'both',
      dash: true,
    },
    { op: 'rect', id: 'r1', x: 80, y: 180, w: 300, h: 160, color: 'ink', width: 3, fill: 'green' },
    {
      op: 'ellipse',
      id: 'e1',
      cx: 600,
      cy: 260,
      rx: 90,
      ry: 60,
      rotate: 30,
      color: 'blue',
      width: 2,
      fill: 'gray',
    },
    {
      op: 'path',
      id: 'p1',
      d: 'M 100 400 C 150 350 200 450 250 400 Q 300 350 350 400 A 20 20 0 0 1 390 400 L 400 420 H 420 V 440 Z',
      color: 'green',
      width: 2,
      fill: 'red',
      arrow: true,
      dash: false,
      groupId: 'wbg_1',
    },
    {
      op: 'equation',
      id: 'eq1',
      x: 800,
      y: 500,
      latex: 'x^2 + 3x - 4 = 0',
      size: 44,
      color: 'ink',
      anchor: 'middle',
      groupId: 'wbg_2',
      cue: { sentenceId: 's-2', text: 'المعادلة' },
    },
    {
      op: 'table',
      id: 't1',
      x: 800,
      y: 620,
      rows: [
        ['س', 'ص'],
        ['١', '٢'],
      ],
      size: 32,
      color: 'ink',
      groupId: 'wbg_2',
    },
    {
      op: 'connector',
      id: 'c1',
      from: 'eq1',
      to: 't1',
      relation: 'logical',
      label: 'نعوض',
      color: 'gray',
      width: 3,
      arrow: true,
      dash: true,
      cue: { sentenceId: 's-2', text: 'نربط' },
    },
    {
      op: 'image',
      id: 'img1',
      x: 1100,
      y: 500,
      w: 400,
      h: 300,
      src: '/api/classroom-media/stage-1/media/src-1.png',
      alt: 'شكل من الكتاب',
      cue: { sentenceId: 's-2', text: 'الشكل' },
    },
  ],
};

const STEP_2: WhiteboardProgramStep = {
  id: 'step-2',
  title: 'التحليل',
  say: 'نحلل المعادلة إلى عاملين. ننظر إلى العاملين معا.',
  sentences: [
    { id: 's-3', text: 'نحلل المعادلة إلى عاملين.' },
    { id: 's-4', text: 'ننظر إلى العاملين معا.', delivery: { pace: 'slow' } },
  ],
  ops: [
    {
      op: 'transform',
      target: 'eq1',
      kind: 'equivalence',
      latex: '(x+4)(x-1) = 0',
      cue: { sentenceId: 's-3', text: 'نحلل', occurrence: 1 },
    },
    { op: 'transform', target: 'title', kind: 'representation', text: 'التحليل' },
    { op: 'transform', target: 'img1', kind: 'geometric', dx: 0, dy: 1200 },
    { op: 'refer', ids: ['eq1', 't1'], cue: { sentenceId: 's-4', text: 'العاملين' } },
    { op: 'spotlight', target: 'eq1', cue: { sentenceId: 's-4', text: 'العاملين' } },
    { op: 'laser', target: 't1', cue: { sentenceId: 's-4', text: 'معا' } },
    { op: 'erase', ids: ['l1'] },
    // An erased id may be drawn again (upstream: "you may erase or rewrite").
    { op: 'line', id: 'l1', x1: 60, y1: 2400, x2: 1540, y2: 2400 },
    { op: 'erase', region: { x: 0, y: 160, w: 700, h: 300 } },
    {
      op: 'widget',
      id: 'sd',
      kind: 'supply-demand',
      params: { show: ['axes', 'demand', 'supply'], demandShift: 2 },
      expect: { price: 'up', quantity: 'up' },
    },
    // The same widget id again updates the widget.
    { op: 'widget', id: 'sd', kind: 'supply-demand', params: { ask: 'equilibrium' } },
    {
      op: 'widget',
      id: 'earth',
      kind: 'seasons',
      params: { position: 'summer-solstice' },
      expect: { north: 'summer', sun_overhead: 'north' },
    },
    { op: 'erase', all: true, cue: { sentenceId: 's-4', text: 'العاملين', occurrence: 1 } },
  ],
};

const CONTENT: WhiteboardEpisodeContent = {
  type: 'whiteboard-episode',
  formatVersion: WHITEBOARD_EPISODE_FORMAT_VERSION,
  program: {
    episodeId: 'episode-214-1',
    title: 'حل المعادلة التربيعية',
    lang: 'ar',
    steps: [STEP_1, STEP_2],
  },
};

const ALL_OPS: WhiteboardOp[] = [...STEP_1.ops, ...STEP_2.ops];

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function issuesOf(content: unknown): { path: string; message: string }[] {
  return whiteboardEpisodeIssues(content);
}

function withStep(step: Loose, index = 0): Loose {
  const content = clone(CONTENT) as unknown as { program: { steps: Loose[] } };
  content.program.steps[index] = { ...content.program.steps[index], ...step };
  return content as unknown as Loose;
}

function withProgram(fields: Loose): Loose {
  return { ...CONTENT, program: { ...CONTENT.program, ...fields } };
}

describe('whiteboardCueOrderViolations', () => {
  const sentences = [
    { id: 'z', text: 'نرسم المستقيم ثم نحدد الميل ونرسم نقطة ثانية.' },
    { id: 'a', text: 'هنا.' },
  ];
  const at = (text: string, occurrence = 1, sentenceId = 'z'): WhiteboardOp => ({
    op: 'refer',
    ids: ['axis'],
    cue: { sentenceId, text, occurrence },
  });

  it('allows tied cues, later Arabic occurrences and sentence order independent of IDs', () => {
    const ops = [at('نرسم'), at('الميل'), at('الميل'), at('نرسم', 2), at('هنا', 1, 'a')];
    expect(whiteboardCueOrderViolations({ sentences, ops }).size).toBe(0);
  });

  it('tracks backwards ends, repeated words across uncued ops and sentence regressions', () => {
    const ops: WhiteboardOp[] = [
      at('نرسم المستقيم'),
      at('نرسم'),
      at('الميل'),
      { op: 'refer', ids: ['axis'] },
      at('نرسم'),
      at('هنا', 1, 'a'),
      at('نرسم', 2),
    ];
    expect([...whiteboardCueOrderViolations({ sentences, ops })]).toEqual([
      [1, 0],
      [4, 2],
      [6, 5],
    ]);
  });
});

describe('the board program', () => {
  it('carries every upstream op and every historical extension', () => {
    const kinds = new Set(ALL_OPS.map((op) => op.op));
    expect([...kinds].sort()).toEqual(
      [
        ...WHITEBOARD_UPSTREAM_OP_KINDS,
        ...WHITEBOARD_EXTENSION_OP_KINDS.filter((kind) => kind !== 'mark'),
      ].sort(),
    );
    const transforms = STEP_2.ops.filter(
      (op): op is WhiteboardTransformOp => op.op === 'transform',
    );
    expect(new Set(transforms.map((op) => op.kind))).toEqual(
      new Set(['equivalence', 'representation', 'geometric']),
    );
    expect(ALL_OPS.some((op) => 'cue' in op && op.cue !== undefined)).toBe(true);
    expect(ALL_OPS.some((op) => 'groupId' in op && op.groupId !== undefined)).toBe(true);
    expect(STEP_1.sentences[0].delivery).toBeDefined();
  });

  it('validates without a problem, and without changing its input', () => {
    const frozen = deepFreeze(clone(CONTENT));
    expect(issuesOf(frozen)).toEqual([]);
    expect(isWhiteboardEpisodeContent(frozen)).toBe(true);
    expect(validateWhiteboardEpisodeContent(frozen)).toEqual({ valid: true });
    expect(frozen).toEqual(CONTENT);
  });

  it('round-trips through JSON without loss and stays valid', () => {
    const text = JSON.stringify(CONTENT);
    const back = JSON.parse(text) as WhiteboardEpisodeContent;
    expect(back).toEqual(CONTENT);
    expect(JSON.stringify(back)).toBe(text);
    expect(issuesOf(back)).toEqual([]);
  });

  it.each(ALL_OPS.map((op, index) => [`${index} ${op.op}`, op] as const))(
    'round-trips op %s without loss and stays valid',
    (_name, op) => {
      expect(whiteboardOpError(op)).toBeNull();
      const back = clone(op);
      expect(back).toEqual(op);
      expect(JSON.stringify(back)).toBe(JSON.stringify(op));
      expect(whiteboardOpError(back)).toBeNull();
    },
  );

  it('keeps the episode, step, sentence and object ids it was given', () => {
    const back = clone(CONTENT);
    expect(back.program.episodeId).toBe('episode-214-1');
    expect(back.program.steps.map((step) => step.id)).toEqual(['step-1', 'step-2']);
    expect(back.program.steps.flatMap((step) => step.sentences.map((s) => s.id))).toEqual([
      's-1',
      's-2',
      's-3',
      's-4',
    ]);
    expect(back.program.steps[0].ops.map((op) => ('id' in op ? op.id : null))).toEqual([
      'title',
      'l1',
      'r1',
      'e1',
      'p1',
      'eq1',
      't1',
      'c1',
      'img1',
    ]);
  });
});

describe('the board program — no upstream benchmark limit', () => {
  const step = (
    index: number,
    ops: WhiteboardOp[] = [W as WhiteboardOp],
  ): WhiteboardProgramStep => ({
    id: `step-${index}`,
    title: `Step ${index}`,
    say: `Sentence ${index}.`,
    sentences: [{ id: `s-${index}`, text: `Sentence ${index}.` }],
    ops,
  });

  it('accepts one step, and nine steps', () => {
    expect(issuesOf(withProgram({ steps: [step(1)] }))).toEqual([]);
    expect(issuesOf(withProgram({ steps: Array.from({ length: 9 }, (_, i) => step(i)) }))).toEqual(
      [],
    );
  });

  it('accepts more than twelve ops in a step', () => {
    const ops = Array.from({ length: 13 }, (_, i) => ({ ...W, id: `t${i}` }) as WhiteboardOp);
    expect(issuesOf(withProgram({ steps: [step(1, ops)] }))).toEqual([]);
  });

  it('accepts a narration-only step and a silent step', () => {
    expect(issuesOf(withProgram({ steps: [step(1, [])] }))).toEqual([]);
    expect(issuesOf(withStep({ say: '', sentences: [], ops: [W as WhiteboardOp] }, 1))).toEqual([]);
  });

  it.each(['ar', 'ar-SA', 'en', 'zh', 'fr', 'ur'])('accepts the language %s', (lang) => {
    expect(issuesOf(withProgram({ lang }))).toEqual([]);
  });
});

describe('the board program — refusals', () => {
  it.each([
    [
      'content that is not an object',
      null,
      [{ path: '', message: 'whiteboard episode content must be an object' }],
    ],
    [
      'content of another type',
      { ...CONTENT, type: 'slide' },
      [{ path: '/type', message: 'expected `whiteboard-episode` content type' }],
    ],
    [
      'a newer format',
      { ...CONTENT, formatVersion: 2 },
      [
        {
          path: '/formatVersion',
          message: 'unsupported board program format: expected `formatVersion` 1',
        },
      ],
    ],
    [
      'no format version',
      without(CONTENT as unknown as Loose, 'formatVersion'),
      [
        {
          path: '/formatVersion',
          message: 'unsupported board program format: expected `formatVersion` 1',
        },
      ],
    ],
    [
      'no program',
      without(CONTENT as unknown as Loose, 'program'),
      [{ path: '/program', message: 'whiteboard episode content requires an object `program`' }],
    ],
    [
      'an empty episode id',
      withProgram({ episodeId: '' }),
      [{ path: '/program/episodeId', message: 'expected non-empty string `episodeId`' }],
    ],
    [
      'no program title',
      withProgram({ title: undefined }),
      [{ path: '/program/title', message: 'expected non-empty string `title`' }],
    ],
    [
      'a language name instead of a tag',
      withProgram({ lang: 'Arabic' }),
      [{ path: '/program/lang', message: '`lang` must be a BCP-47 language tag' }],
    ],
    [
      'no language',
      withProgram({ lang: undefined }),
      [{ path: '/program/lang', message: '`lang` must be a BCP-47 language tag' }],
    ],
    [
      'no steps',
      withProgram({ steps: [] }),
      [{ path: '/program/steps', message: 'a board program requires a non-empty `steps` array' }],
    ],
    [
      'steps that are not a list',
      withProgram({ steps: {} }),
      [{ path: '/program/steps', message: 'a board program requires a non-empty `steps` array' }],
    ],
    [
      'a step that is not an object',
      withProgram({ steps: [STEP_1, 'step'] }),
      [{ path: '/program/steps/1', message: 'step must be an object' }],
    ],
    [
      'a repeated step id',
      withStep({ id: 'step-1' }, 1),
      [{ path: '/program/steps/1/id', message: 'duplicate step id "step-1"' }],
    ],
    [
      'a step with no title',
      withStep({ title: '' }),
      [{ path: '/program/steps/0/title', message: 'expected non-empty string `title`' }],
    ],
    [
      'a step with no say',
      withStep({ say: undefined }),
      [{ path: '/program/steps/0/say', message: 'expected string `say`' }],
    ],
    [
      'a step with no sentences',
      withStep({ sentences: undefined }),
      [
        { path: '/program/steps/0/sentences', message: 'expected array `sentences`' },
        {
          path: '/program/steps/0/ops/0/cue/sentenceId',
          message: 'a cue names a sentence of its own step',
        },
        {
          path: '/program/steps/0/ops/5/cue/sentenceId',
          message: 'a cue names a sentence of its own step',
        },
        {
          path: '/program/steps/0/ops/7/cue/sentenceId',
          message: 'a cue names a sentence of its own step',
        },
        {
          path: '/program/steps/0/ops/8/cue/sentenceId',
          message: 'a cue names a sentence of its own step',
        },
      ],
    ],
    [
      'a step with no ops',
      withStep({ ops: undefined }),
      [{ path: '/program/steps/0/ops', message: 'expected array `ops`' }],
    ],
    [
      'narration that differs from the sentences',
      withStep({ say: 'نكتب المعادلة أولا.' }),
      [
        {
          path: '/program/steps/0/say',
          message: '`say` must be the texts of `sentences` joined by single spaces',
        },
      ],
    ],
    [
      'sentences joined by two spaces',
      withStep({ say: 'نكتب المعادلة أولا.  ثم نرسم الشكل ونربط المعادلة بالجدول.' }),
      [
        {
          path: '/program/steps/0/say',
          message: '`say` must be the texts of `sentences` joined by single spaces',
        },
      ],
    ],
  ])('refuses %s', (_name, content, expected) => {
    expect(issuesOf(content)).toEqual(expected);
  });

  it('refuses a sentence id repeated in another step', () => {
    const content = withStep(
      {
        sentences: [
          { id: 's-1', text: 'نحلل المعادلة إلى عاملين.' },
          { id: 's-4', text: 'ننظر إلى العاملين معا.' },
        ],
      },
      1,
    );
    expect(issuesOf(content)).toEqual([
      { path: '/program/steps/1/sentences/0/id', message: 'duplicate sentence id "s-1"' },
      {
        path: '/program/steps/1/ops/0/cue/sentenceId',
        message: 'a cue names a sentence of its own step',
      },
    ]);
  });

  it('refuses a malformed sentence and a malformed delivery direction', () => {
    const content = withStep({
      say: 'x',
      sentences: [
        'x',
        { id: '', text: '', delivery: { mode: null, rate: Number.NaN, list: ['a'] } },
        { id: 'k', text: 'x', delivery: 'calm' },
      ],
      ops: [],
    });
    expect(issuesOf(content)).toEqual([
      { path: '/program/steps/0/sentences/0', message: 'sentence must be an object' },
      { path: '/program/steps/0/sentences/1/id', message: 'expected non-empty string `id`' },
      {
        path: '/program/steps/0/sentences/1/delivery/mode',
        message: 'a delivery direction must be a string, a finite number or a boolean',
      },
      {
        path: '/program/steps/0/sentences/1/delivery/rate',
        message: 'a delivery direction must be a string, a finite number or a boolean',
      },
      {
        path: '/program/steps/0/sentences/1/delivery/list',
        message: 'a delivery direction must be a string, a finite number or a boolean',
      },
      { path: '/program/steps/0/sentences/1/text', message: 'expected non-empty string `text`' },
      {
        path: '/program/steps/0/sentences/2/delivery',
        message: '`delivery` must be an object when present',
      },
    ]);
  });

  it('reports an invalid op at its path, with the op rule message', () => {
    const ops = [...STEP_1.ops];
    ops[1] = { ...L, color: 'purple' } as unknown as WhiteboardOp;
    ops[3] = { op: 'erase' } as unknown as WhiteboardOp;
    expect(issuesOf(withStep({ ops }))).toEqual([
      { path: '/program/steps/0/ops/1', message: `color purple ${COLOUR}` },
      { path: '/program/steps/0/ops/3', message: ERASE_ONE },
    ]);
  });

  it('resolves a cue within its own step, at the authored occurrence', () => {
    const cueAt = (cue: Loose): Loose =>
      withStep({ ops: [{ ...W, cue } as unknown as WhiteboardOp] });
    // 's-2' says «المعادلة» once; 's-3' belongs to the next step.
    expect(issuesOf(cueAt({ sentenceId: 's-2', text: 'المعادلة' }))).toEqual([]);
    expect(issuesOf(cueAt({ sentenceId: 's-2', text: 'المعادلة', occurrence: 2 }))).toEqual([
      {
        path: '/program/steps/0/ops/0/cue/text',
        message: 'the cue text does not occur in its sentence as often as `occurrence` asks',
      },
    ]);
    expect(issuesOf(cueAt({ sentenceId: 's-2', text: 'الدائرة' }))).toEqual([
      {
        path: '/program/steps/0/ops/0/cue/text',
        message: 'the cue text does not occur in its sentence as often as `occurrence` asks',
      },
    ]);
    expect(issuesOf(cueAt({ sentenceId: 's-3', text: 'نحلل' }))).toEqual([
      {
        path: '/program/steps/0/ops/0/cue/sentenceId',
        message: 'a cue names a sentence of its own step',
      },
    ]);
    expect(issuesOf(cueAt({ sentenceId: 'nowhere', text: 'x' }))).toEqual([
      {
        path: '/program/steps/0/ops/0/cue/sentenceId',
        message: 'a cue names a sentence of its own step',
      },
    ]);
    const twice = withStep({
      say: 'العاملين ثم العاملين.',
      sentences: [{ id: 's-1', text: 'العاملين ثم العاملين.' }],
      ops: [
        {
          ...W,
          cue: { sentenceId: 's-1', text: 'العاملين', occurrence: 2 },
        } as unknown as WhiteboardOp,
      ],
    });
    expect(issuesOf(twice)).toEqual([]);
  });

  it('counts whole authored cue words with attached Arabic proclitics', () => {
    const say = 'نربطها، نربط، ونربط، فَنربط، سينربط.';
    const matchedWords = whiteboardCueSpans(say, 'نربط').map(({ start, end }) =>
      say.slice(start, end),
    );
    expect(matchedWords).toEqual(['نربط', 'ونربط', 'فَنربط']);

    const cueAt = (occurrence: number) =>
      withStep({
        say,
        sentences: [{ id: 's-1', text: say }],
        ops: [{ ...W, cue: { sentenceId: 's-1', text: 'نربط', occurrence } }],
      });
    expect(issuesOf(cueAt(3))).toEqual([]);
    expect(issuesOf(cueAt(4))).toMatchObject([{ path: '/program/steps/0/ops/0/cue/text' }]);
  });

  it('recognizes article and preposition combinations and keeps Latin anchors literal', () => {
    const say = 'المعادلة وبالمعادلة كالمعادلة وللمعادلة معادلتنا';
    expect(
      whiteboardCueSpans(say, 'معادلة').map(({ start, end }) => say.slice(start, end)),
    ).toEqual(['المعادلة', 'وبالمعادلة', 'كالمعادلة', 'وللمعادلة']);
    expect(whiteboardCueSpans('x+y, x-y, xx+y', 'x+y')).toEqual([{ start: 0, end: 3 }]);
    expect(whiteboardCueSpans('prefix fix fixable', 'fix')).toEqual([{ start: 7, end: 10 }]);
  });

  it('leaves object references and object-id reuse to the Checker', () => {
    // Earlier episodes of the continuous board own these ids.
    const ops = [
      { op: 'erase', ids: ['from-episode-1'] },
      { op: 'connector', id: 'c', from: 'from-episode-1', to: 'also-earlier' },
      { op: 'transform', target: 'from-episode-1', kind: 'geometric', dy: 40 },
      { op: 'refer', ids: ['from-episode-1'] },
      { ...W, id: 'same' },
      { ...W, id: 'same' },
    ] as unknown as WhiteboardOp[];
    expect(issuesOf(withStep({ ops }))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The scene type (TC-01 route A) and the legacy documents
// ---------------------------------------------------------------------------

const episodeScene = {
  id: 'sc-ep',
  stageId: 'st',
  type: 'whiteboard-episode',
  title: 'Episode 1',
  order: 2,
  content: CONTENT,
  actions: [{ id: 'a1', type: 'speech', text: 'نكتب المعادلة أولا.' }],
};

const slideScene = {
  id: 'sc-slide',
  stageId: 'st',
  type: 'slide',
  title: 'Intro',
  order: 0,
  content: {
    type: 'slide',
    canvas: {
      id: 'c',
      viewportSize: 1920,
      viewportRatio: 0.5625,
      theme: { themeColors: [], fontColor: '#000', fontName: 'Arial', backgroundColor: '#fff' },
      elements: [],
    },
  },
};

const LEGACY_SCENES: [string, Loose][] = [
  ['slide', slideScene],
  [
    'quiz',
    {
      id: 'sc-quiz',
      stageId: 'st',
      type: 'quiz',
      title: 'Check',
      order: 1,
      content: { type: 'quiz', questions: [{ id: 'q1', type: 'single', question: '2 + 2?' }] },
    },
  ],
  [
    'interactive',
    {
      id: 'sc-int',
      stageId: 'st',
      type: 'interactive',
      title: 'Sim',
      order: 3,
      content: { type: 'interactive', html: '<!doctype html><p>x</p>', widgetType: 'simulation' },
    },
  ],
  [
    'pbl',
    {
      id: 'sc-pbl',
      stageId: 'st',
      type: 'pbl',
      title: 'Project',
      order: 4,
      content: { type: 'pbl', projectConfig: { projectInfo: { title: 't', description: 'd' } } },
    },
  ],
];

describe('validateScene — the whiteboard-episode scene type', () => {
  it('accepts an episode scene, and it round-trips without loss', () => {
    expect(validateScene(episodeScene)).toEqual({ valid: true });
    const back = clone(episodeScene);
    expect(back).toEqual(episodeScene);
    expect(validateScene(back)).toEqual({ valid: true });
  });

  it('passes through normalizeScene unchanged', () => {
    const scene = clone(episodeScene) as unknown as Scene<Action, WhiteboardEpisodeContent>;
    expect(normalizeScene(scene)).toEqual(episodeScene);
  });

  it('reports a content problem below /content', () => {
    const scene = clone(episodeScene);
    (scene.content.program.steps[0].ops[0] as unknown as Loose).color = 'purple';
    scene.content.program.episodeId = '';
    expect(validateScene(scene)).toEqual({
      valid: false,
      errors: [
        { path: '/content/program/episodeId', message: 'expected non-empty string `episodeId`' },
        { path: '/content/program/steps/0/ops/0', message: `color purple ${COLOUR}` },
      ],
    });
  });

  it('binds the scene type to its content in both directions', () => {
    expect(validateScene({ ...episodeScene, content: slideScene.content })).toEqual({
      valid: false,
      errors: [
        {
          path: '/content/type',
          message: 'content type "slide" does not match scene type "whiteboard-episode"',
        },
      ],
    });
    expect(validateScene({ ...slideScene, content: CONTENT })).toEqual({
      valid: false,
      errors: [
        {
          path: '/content/type',
          message: 'content type "whiteboard-episode" does not match scene type "slide"',
        },
      ],
    });
  });

  it('reports a standalone content problem at the root path', () => {
    expect(validateWhiteboardEpisodeContent('episode')).toEqual({
      valid: false,
      errors: [{ path: '/', message: 'whiteboard episode content must be an object' }],
    });
  });

  it.each(LEGACY_SCENES)('validates a legacy %s scene exactly as before', (_type, scene) => {
    expect(validateScene(scene)).toEqual({ valid: true });
  });

  it('still refuses an unknown scene type with the same message', () => {
    expect(validateScene({ ...slideScene, type: 'whiteboard' })).toEqual({
      valid: false,
      errors: [{ path: '/type', message: 'unknown scene type: "whiteboard"' }],
    });
  });
});

describe('the type surface', () => {
  it('adds whiteboard-episode as the fifth scene type', () => {
    expect([...SCENE_TYPES]).toEqual(['slide', 'quiz', 'interactive', 'pbl', 'whiteboard-episode']);
    expect(isSceneType('whiteboard-episode')).toBe(true);
    expect(isSceneType('whiteboard')).toBe(false);
    expectTypeOf<SceneType>().toEqualTypeOf<
      'slide' | 'quiz' | 'interactive' | 'pbl' | 'whiteboard-episode'
    >();
  });

  it('keeps the default scene content the slide/quiz subset', () => {
    expectTypeOf<SceneContent>().toEqualTypeOf<SlideContent | QuizContent>();
    expectTypeOf<Scene['type']>().toEqualTypeOf<'slide' | 'quiz'>();
  });

  it('composes the episode content through the Scene generic', () => {
    type EpisodeScene = Scene<Action, WhiteboardEpisodeContent>;
    expectTypeOf<EpisodeScene['type']>().toEqualTypeOf<'whiteboard-episode'>();
    expectTypeOf<EpisodeScene['content']>().toEqualTypeOf<WhiteboardEpisodeContent>();
    expectTypeOf<WhiteboardOp['op']>().toEqualTypeOf<WhiteboardOpKind>();
  });

  it('exports the vocabularies', () => {
    expect(WHITEBOARD_EPISODE_FORMAT_VERSION).toBe(1);
    expect([...WHITEBOARD_UPSTREAM_OP_KINDS]).toEqual([
      'write',
      'line',
      'rect',
      'ellipse',
      'path',
      'erase',
      'widget',
    ]);
    expect([...WHITEBOARD_EXTENSION_OP_KINDS]).toEqual([
      'equation',
      'table',
      'connector',
      'transform',
      'image',
      'refer',
      'spotlight',
      'laser',
      'mark',
    ]);
    expect([...WHITEBOARD_COLORS]).toEqual(['ink', 'blue', 'red', 'green', 'gray', 'sun']);
    expect([...WHITEBOARD_WIDGET_KINDS]).toEqual(['supply-demand', 'seasons']);
    expect([...WHITEBOARD_TRANSFORM_KINDS]).toEqual([
      'equivalence',
      'approximation',
      'representation',
      'geometric',
    ]);
  });
});
