import { describe, expect, it, vi } from 'vitest';
import type { WhiteboardProgramStep } from '@openmaic/dsl';
import { registerBoardMeasurement } from '@/lib/server/teaching-package/whiteboard-episode/checker';
import { resolveBoardPlacement } from '@/lib/server/teaching-package/whiteboard-episode/layout-engine';
import { createFrameMoveTracker } from '@/lib/server/teaching-package/whiteboard-episode/frame-moves';
import {
  boardContract,
  boardSchema,
} from '@/lib/server/teaching-package/whiteboard-episode/writer-output';

vi.mock('@/lib/server/teaching-package/whiteboard-episode/measured-layout', async (original) => {
  const real =
    await original<
      typeof import('@/lib/server/teaching-package/whiteboard-episode/measured-layout')
    >();
  return {
    ...real,
    measureBoardInk: async (entries: Parameters<typeof real.measureBoardInk>[0]) => {
      for (const { op } of entries)
        if (op.op === 'write') {
          const size = op.size ?? 40;
          registerBoardMeasurement(op, { width: (size * op.text.length) / 2, height: size * 1.1 });
        }
    },
  };
});
type Op = Record<string, unknown>;
const ctx = { episodeId: 'fig', blockLayout: true, semanticFigures: true };
const next = { relation: 'next', target: null };
const fig = {
  op: 'figure',
  id: 'tri',
  place: next,
  spec: {
    kind: 'right_triangle',
    vertices: ['A', 'B', 'C'],
    rightAngle: 'A',
    lengths: { AB: 4, AC: 3 },
  },
};
const show = (target = 'tri') => ({ op: 'reveal', target });
const move = { op: 'transform', kind: 'geometric', target: 'tri', dx: -80, dy: 70 };
function raw(ops: Op[]) {
  return JSON.stringify({
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: {
      episodeId: 'fig',
      title: 'المثلث',
      lang: 'ar-SA',
      steps: [{ id: 's', title: 'النقاط', sentences: [], ops }],
    },
  });
}
async function layout(...ops: Op[]) {
  const value = await resolveBoardPlacement(raw(ops), ctx);
  return JSON.parse(value).program.steps[0].ops as Op[];
}
describe('native semantic figure compilation', () => {
  it('translates a drawing inside a moving rectangle with its enclosing frame', async () => {
    const frame = { op: 'rect', id: 'box', x: 100, y: 100, w: 700, h: 520 };
    const child = { ...fig, place: { relation: 'inside', target: 'box' } };
    const ops = await layout(frame, child, show(), { ...move, target: 'box', dx: 300 });
    const transforms = ops.filter((op) => op.op === 'transform');
    const ink = ops.filter((op) => op.id);
    expect(transforms.map((op) => op.target)).toEqual(ink.map((op) => op.id));
    expect(new Set(ink.map((op) => op.groupId)).size).toBe(1);
  });
  it('keeps strict wire keys and blocks unsupported figures in the previous profile', async () => {
    const sample = JSON.parse(raw([fig, show()]));
    expect(boardSchema('episode_placed_blocks_figures').safeParse(sample).success).toBe(true);
    expect(boardSchema('episode_placed_blocks').safeParse(sample).success).toBe(false);
    const wire = await boardContract('episode_placed_blocks_figures_checks_reports').output
      .responseFormat;
    if (wire?.type !== 'json' || !wire.schema) throw Error('No wire schema');
    function visit(node: unknown) {
      if (!node || typeof node !== 'object') return;
      if ('properties' in node && node.properties)
        expect(node).toMatchObject({
          additionalProperties: false,
          required: Object.keys(node.properties),
        });
      for (const key of ['allOf', 'oneOf', 'prefixItems', 'if', 'then', 'else', '$schema'])
        expect(Object.hasOwn(node, key)).toBe(false);
      for (const child of Object.values(node)) visit(child);
    }
    visit(wire.schema);
  });
  it('reserves the whole footprint even if only a single side is shown', async () => {
    const below = {
      op: 'write',
      text: 'المثال التالي',
      id: 'caption',
      role: 'body',
      place: { relation: 'below', target: 'tri' },
    };
    const partial = await layout(fig, show('tri.AB'), below);
    const full = await layout(fig, show(), below);
    expect(partial).toHaveLength(2);
    expect(partial.at(-1)).toEqual(full.at(-1));
    expect(partial[0]).toMatchObject({ op: 'line', id: 'wbfig_tri.AB' });
    expect(await layout(fig, show(), below)).toEqual(full);
    expect(full.some((op) => op.text === '5')).toBe(false);
  });
  it('moves live ink together and applies prior motion to parts revealed later', async () => {
    const initial = await layout(fig, show());
    const ops = await layout(fig, show('tri.AB'), show('tri.AC'), move, show());
    const shifted = ops.find((op) => op.id === 'wbfig_tri.BC')!;
    const before = initial.find((op) => op.id === shifted.id)!;
    expect(shifted.x1).toBeCloseTo(Number(before.x1) - 80);
    expect(shifted.y1).toBeCloseTo(Number(before.y1) + 70);
    expect(ops.filter((op) => op.op === 'transform').map((op) => op.target)).toEqual([
      'wbfig_tri.AB',
      'wbfig_tri.AC',
    ]);
    expect(createFrameMoveTracker()({ ops } as unknown as WhiteboardProgramStep).get(2)).toEqual([
      3,
    ]);
  });
  it('preserves reveal and highlight cues and resolves later references after recolor', async () => {
    const cue = { sentenceId: 's', text: 'نرسم' };
    const ops = await layout(
      fig,
      { ...show('tri.AB'), cue },
      { op: 'recolor', target: 'tri.AB', color: 'blue' },
      { op: 'laser', target: 'tri.AB', cue },
      { op: 'refer', ids: ['tri'] },
      { op: 'erase', ids: ['tri.AB'] },
      show(),
    );
    expect(ops[0]).toMatchObject({ cue, id: 'wbfig_tri.AB' });
    expect(ops[1]).toMatchObject({ op: 'erase', ids: [ops[0]!.id] });
    expect(ops[2]).toMatchObject({ op: 'line', color: 'blue' });
    expect(ops[2]!.id).not.toBe(ops[0]!.id);
    expect(ops[3]).toMatchObject({ target: ops[2]!.id, cue });
    expect(ops[4]!.ids).toEqual([ops[2]!.id]);
    expect(ops[5]!.ids).toEqual([ops[2]!.id]);
    expect(ops.slice(6).some((o) => String(o.id).includes('.AB'))).toBe(false);
  });
  it.each(
    [
      [fig],
      [show()],
      [show(), fig],
      [fig, show('tri.wrong')],
      [fig, fig, show()],
      [fig, show(), show('tri.AB')],
      [fig, show('tri.AB'), { ...move, target: 'tri.AB' }],
      [fig, { op: 'laser', target: 'tri.AB' }, show()],
      [fig, show(), { op: 'erase', ids: ['tri'] }, show()],
      [{ ...fig, spec: { kind: 'anatomical_sketch' } }, show()],
      [{ ...fig, spec: { ...fig.spec, derivedAnswer: 5 } }, show()],
      [fig, { ...show(), color: 'blue' }],
      [fig, show(), { op: 'line', id: 'wbfig_tri.AB' }],
    ].map((ops) => ({ ops })),
  )('rejects unsupported, ambiguous or out-of-order ink %#', async ({ ops }) => {
    await expect(layout(...ops)).rejects.toMatchObject({
      code: 'WHITEBOARD_WRITER_INVALID_PROGRAM',
    });
  });
});
