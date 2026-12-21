import { it, expect } from 'vitest';
import {
  whiteboardEpisodeIssues,
  type WhiteboardEpisodeContent,
  type WhiteboardOp,
} from '@openmaic/dsl';
import {
  layoutBox,
  registerBoardMeasurement,
} from '@/lib/server/teaching-package/whiteboard-episode/checker';
import { placeMeasuredBlock } from '../../scripts/whiteboard-placement-replay';
import { ensureBoardMeasurements } from '@/lib/server/teaching-package/whiteboard-episode/measured-layout';

const relations: Parameters<typeof placeMeasuredBlock>[1] = new Map([
  ['line', { kind: 'next_row' }],
  ['note', { kind: 'annotate', target: 'line' }],
  ['second', { kind: 'under', target: 'line' }],
  ['comparison', { kind: 'beside', target: 'second' }],
] as const);
const prefix = [{ x: 56, y: 5000, width: 1460, height: 90 }];
function fixture(width = 500) {
  const cue = { sentenceId: 'spoken', text: 'نطرح' };
  const line = {
    op: 'equation' as const,
    id: 'line',
    latex: 'x+2=5',
    anchor: 'middle' as const,
    x: 1680,
    y: 0,
    cue,
  };
  const note = { op: 'write' as const, id: 'note', text: 'نطرح من الطرفين', x: 0, y: 0, cue };
  const second = {
    ...line,
    id: 'second',
    latex: 'x=3',
    cue: { sentenceId: 'answer', text: 'النتيجة' },
  };
  const comparison = {
    op: 'table' as const,
    id: 'comparison',
    rows: [
      ['الطرف', 'القيمة'],
      ['س', '٣'],
    ],
    x: 1600,
    y: 0,
  };
  for (const op of [line, second]) registerBoardMeasurement(op, { width: 320, height: 70 });
  registerBoardMeasurement(note, {
    width: 420,
    height: 90,
    spans: {
      start: { left: -420, right: 0 },
      middle: { left: -210, right: 210 },
      end: { left: 0, right: 420 },
    },
  });
  registerBoardMeasurement(comparison, { width, height: 160 });
  const content: WhiteboardEpisodeContent = {
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: {
      episodeId: 'synthetic',
      lang: 'ar-SA',
      title: 'مقارنة',
      steps: [
        {
          id: 's1',
          title: 'التساوي',
          say: note.text,
          sentences: [{ id: 'spoken', text: note.text }],
          ops: [line, note],
        },
        {
          id: 's2',
          title: 'الحل',
          say: 'النتيجة',
          sentences: [{ id: 'answer', text: 'النتيجة' }],
          ops: [second, comparison],
        },
      ],
    },
  };
  return content;
}
it('places measured RTL comparisons under a live prefix without changing speech, anchors or pen order', () => {
  const original = fixture();
  const before = structuredClone(original);
  const result = placeMeasuredBlock(original, relations, prefix, new Set());
  expect(original).toEqual(before);
  if (!result.placed) throw Error(result.failure);
  expect(result.placed.program.steps[0]!.ops[1]).toMatchObject({ x: 1192 });
  expect(whiteboardEpisodeIssues(result.placed)).toEqual([]);
  const boxes = result.placed.program.steps.flatMap((s) =>
    s.ops.map((op) => ('id' in op ? layoutBox(op) : undefined)),
  );
  expect(boxes).toEqual([
    { x: 1224, y: 5122, width: 320, height: 70 },
    { x: 772, y: 5122, width: 420, height: 90 },
    { x: 1224, y: 5244, width: 320, height: 70 },
    { x: 692, y: 5244, width: 500, height: 160 },
  ]);
  const normalize = (value: WhiteboardEpisodeContent) =>
    JSON.stringify(value, (key, v) => (['x', 'y'].includes(key) ? 0 : v));
  expect(normalize(result.placed)).toEqual(normalize(before));
});
it('refuses to flatten an oversized comparison, guess missing metrics or cross a hold', () => {
  expect(placeMeasuredBlock(fixture(1300), relations, [], new Set())).toMatchObject({
    failure: 'comparison_width',
    id: 'comparison',
    kind: 'table',
    relation: 'beside',
    measuredWidth: 1300,
    availableWidth: 1136,
    correction: 'revise_comparison',
  });
  expect(placeMeasuredBlock(structuredClone(fixture()), relations, [], new Set()).failure).toBe(
    'unmeasured',
  );
  expect(placeMeasuredBlock(fixture(), relations, [], new Set(['s1'])).failure).toBe('hold');
  const unsupported = new Map(relations);
  unsupported.set('note', JSON.parse('{"kind":"connect","target":"line"}'));
  expect(placeMeasuredBlock(fixture(), unsupported, [], new Set()).failure).toBe('annotation');
  for (const target of ['missing', 'second', 'line'])
    expect(
      placeMeasuredBlock(
        fixture(),
        new Map(relations).set('line', { kind: 'under', target }),
        [],
        new Set(),
      ).failure,
    ).toBe('target');
});
it.each([
  [980, 'center_prose'],
  [1520, 'rewrap_prose'],
  [undefined, 'rewrap_prose'],
] as const)(
  'suggests centering only when the measured middle span fits (width %s)',
  (width, correction) => {
    const original = fixture();
    const note = original.program.steps[0]!.ops[1]!;
    if (note.op !== 'write') throw new Error('missing caption');
    note.text = 'نقارن القيمتين\nABCDEFGHIJKLMNOPQRSTUVWXYZ123456789';
    note.anchor = 'start';
    registerBoardMeasurement(note, {
      width: width ?? 1830,
      height: 104,
      spans:
        width === undefined
          ? undefined
          : {
              start: { left: -850, right: 980 },
              end: { left: -980, right: 850 },
              middle: { left: -width / 2, right: width / 2 },
            },
    });
    const before = structuredClone(original);
    const rows = new Map(relations).set('note', { kind: 'next_row' });
    expect(placeMeasuredBlock(original, rows, prefix, new Set())).toMatchObject({
      failure: 'row_width',
      id: 'note',
      measuredWidth: 1830,
      availableWidth: 1488,
      correction,
    });
    expect(original).toEqual(before);
  },
);
it('retains grouped drawings in place until their relative geometry can be preserved', () => {
  const original = fixture();
  for (const op of original.program.steps[0]!.ops) {
    if (op.op === 'equation' || op.op === 'write') op.groupId = 'wbg_1';
  }
  const before = structuredClone(original);
  expect(placeMeasuredBlock(original, relations, prefix, new Set())).toEqual({
    failure: 'grouped',
    id: 'line',
  });
  expect(original).toEqual(before);
});

it.runIf(process.env.WHITEBOARD_RTL_BROWSER === '1')(
  'replays measured Arabic notes, MathML and tables, returning precise oversized row corrections',
  async () => {
    // Cloning discards hand-assigned metrics so every dimension comes from Chromium.
    const original = structuredClone(fixture());
    const linked = structuredClone(fixture());
    linked.program.steps[0]!.ops.push({
      ...arrow,
      from: 'note',
      to: 'line',
      cue: { sentenceId: 'spoken', text: 'نطرح' },
    });
    const equation = structuredClone(fixture());
    const table = structuredClone(fixture());
    const long = equation.program.steps[0]!.ops[0]!;
    const wide = table.program.steps[1]!.ops[1]!;
    if (long.op !== 'equation' || wide.op !== 'table') throw new Error('unexpected fixture');
    long.latex = 'x+'.repeat(70) + '1';
    wide.rows[0]![0] = 'العنوان '.repeat(35);
    await ensureBoardMeasurements([original, equation, table, linked]);
    const pointers = new Map(relations).set('next', { kind: 'connect', from: 'note', to: 'line' });
    const linkedResult = placeMeasuredBlock(linked, pointers, prefix, new Set());
    if (!linkedResult.placed) throw Error(linkedResult.failure);
    expect(whiteboardEpisodeIssues(linkedResult.placed)).toEqual([]);
    expect(linkedResult.placed.program.steps[0]!.ops.at(-1)).toEqual(
      linked.program.steps[0]!.ops.at(-1),
    );
    const { placed } = placeMeasuredBlock(original, relations, prefix, new Set());
    if (!placed) throw new Error('expected measured block');
    expect(whiteboardEpisodeIssues(placed)).toEqual([]);
    const boxes = placed.program.steps.flatMap((step) =>
      step.ops.map((op) => {
        if (!('id' in op)) throw new Error('missing drawing');
        return layoutBox(op)!;
      }),
    );
    const [line, note, second, comparison] = boxes;
    expect(line!.y).toBe(5122);
    expect(note!.x + note!.width + 32).toBeCloseTo(line!.x);
    expect(second!.x + second!.width).toBeCloseTo(line!.x + line!.width);
    expect(comparison!.x + comparison!.width + 32).toBeCloseTo(second!.x);
    for (const [input, id, correction] of [
      [equation, 'line', 'split_equation'],
      [table, 'comparison', 'split_table'],
    ] as const) {
      const before = structuredClone(input);
      const rows = new Map(relations).set(id, { kind: 'next_row' });
      const result = placeMeasuredBlock(input, rows, prefix, new Set());
      expect(result).toMatchObject({ failure: 'row_width', id, availableWidth: 1488, correction });
      expect(result.measuredWidth).toBeGreaterThan(1488);
      expect(input).toEqual(before);
    }
  },
  30000,
);
const arrow = {
  op: 'connector',
  id: 'next',
  from: 'line',
  to: 'second',
  arrow: true,
  cue: { sentenceId: 'answer', text: 'النتيجة' },
} as const;
const connected = new Map(relations).set('next', { kind: 'connect', from: 'line', to: 'second' });

it('keeps the arrow direction, spoken result and order between two equation steps', () => {
  const original = fixture();
  original.program.steps[1]!.ops.push(arrow);
  const result = placeMeasuredBlock(original, connected, prefix, new Set());
  if (!result.placed) throw Error(result.failure);
  expect(whiteboardEpisodeIssues(result.placed)).toEqual([]);
  expect(result.placed.program.steps[1]!.ops.at(-1)).toEqual(arrow);
  const [start, end] = result.placed.program.steps.map((step) =>
    layoutBox(step.ops[0]! as Parameters<typeof layoutBox>[0]),
  );
  expect(start).toMatchObject({ x: 1224, y: 5122 });
  expect(end).toMatchObject({ x: 1224, y: 5244 });
  for (const id of ['s1', 'spoken', 'unknown']) {
    expect(placeMeasuredBlock(original, connected, prefix, new Set([id])).failure).toBe('hold');
  }
  for (const id of ['s2', 'answer']) {
    expect(placeMeasuredBlock(original, connected, prefix, new Set([id])).placed).toEqual(
      result.placed,
    );
  }
  const finalStep = original.program.steps[1]!;
  finalStep.sentences.unshift({ id: 'before-result', text: 'نفكر' });
  expect(placeMeasuredBlock(original, connected, prefix, new Set(['before-result'])).failure).toBe(
    'hold',
  );
  finalStep.sentences.shift();
  const reversed = new Map(relations).set('next', { kind: 'connect', from: 'second', to: 'line' });
  expect(placeMeasuredBlock(original, reversed, prefix, new Set()).failure).toBe('target');
  original.program.steps[1]!.ops.pop();
  original.program.steps[0]!.ops.push(arrow);
  expect(placeMeasuredBlock(original, connected, prefix, new Set()).failure).toBe('target');
});

it('keeps a later note out of the space reserved between linked steps', () => {
  const original = fixture();
  const second = original.program.steps[1]!.ops[0]!;
  if (second.op !== 'equation') throw Error('fixture');
  registerBoardMeasurement(second, { width: 180, height: 70 });
  original.program.steps[1]!.ops.splice(1, 0, arrow);
  const before = structuredClone(original);
  expect(placeMeasuredBlock(original, connected, prefix, new Set())).toMatchObject({
    failure: 'connector_overlap',
    id: 'next',
  });
  expect(original).toEqual(before);
});

it.each(['repair after erasure', 'moving connector'] as const)(
  'preserves the full %s for the existing renderer',
  (scenario) => {
    const original = fixture();
    if (scenario === 'repair after erasure') {
      original.program.steps[1]!.ops.unshift({ op: 'erase', ids: ['line'] });
    } else {
      original.program.steps[1]!.ops.push(arrow, {
        op: 'transform',
        target: 'line',
        kind: 'geometric',
        dx: 120,
      });
    }
    const before = structuredClone(original);
    expect(placeMeasuredBlock(original, connected, prefix, new Set())).toMatchObject({
      failure: 'unsupported',
      kind: scenario === 'repair after erasure' ? 'erase' : 'transform',
    });
    expect(original).toEqual(before);
  },
);

it('leaves movement, erasure, widgets and unannotated connectors out of automatic placement', () => {
  const special: WhiteboardOp[] = [
    { op: 'transform', target: 'line', kind: 'geometric', dx: 120 },
    { op: 'erase', ids: ['line'] },
    { op: 'widget', kind: 'seasons', id: 'earth' },
    { op: 'connector', id: 'next', from: 'line', to: 'second', arrow: true },
  ];
  for (const op of special) {
    const original = fixture();
    original.program.steps[1]!.ops.push(op);
    const saved = structuredClone(original);
    expect(placeMeasuredBlock(original, relations, [], new Set())).toMatchObject({
      failure: 'unsupported',
      kind: op.op,
    });
    expect(original).toEqual(saved);
  }
});
