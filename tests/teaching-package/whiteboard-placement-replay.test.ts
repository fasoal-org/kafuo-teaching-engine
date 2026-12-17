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
  expect(placeMeasuredBlock(fixture(1300), relations, [], new Set()).failure).toBe(
    'comparison_width',
  );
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
it('leaves movement, erasure, widgets and connected transformations out of automatic placement', () => {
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
