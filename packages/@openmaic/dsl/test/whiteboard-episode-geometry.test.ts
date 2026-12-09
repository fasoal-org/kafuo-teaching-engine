import { describe, expect, it } from 'vitest';
import type { WhiteboardOp, WhiteboardProgram } from '../src/whiteboard-episode';
import {
  whiteboardEpisodeGeometryAt,
  whiteboardEpisodeTeachingTarget,
  type WhiteboardEpisodeMeasuredBox,
} from '../src/whiteboard-episode-geometry';

const groupId = 'wbg_3';

function labeledProgram(episodeId: string, ops: WhiteboardOp[]): WhiteboardProgram {
  return {
    episodeId,
    title: episodeId,
    lang: 'en',
    steps: [
      {
        id: 'step',
        title: 'Work',
        say: 'Look here.',
        sentences: [{ id: 's', text: 'Look here.' }],
        ops,
      },
    ],
  };
}

const drawing = (id: string): WhiteboardOp => ({ op: 'write', id, groupId, x: 0, y: 0, text: id });
const box = (id: string, y: number, w = 40, h = 20): WhiteboardEpisodeMeasuredBox => ({
  id,
  x: 10,
  y,
  w,
  h,
});

function targetAt(
  programs: readonly WhiteboardProgram[],
  opIndex: number,
  boxes: readonly WhiteboardEpisodeMeasuredBox[],
) {
  const geometry = whiteboardEpisodeGeometryAt(
    programs,
    { episodeId: 'current', stepId: 'step', opIndex },
    boxes,
  );
  return geometry && whiteboardEpisodeTeachingTarget(geometry);
}

describe('whiteboard geometry at a teaching cue', () => {
  it('maps measured boxes to authored ids and preserves reference, first and group bounds', () => {
    const earlier = labeledProgram('earlier', [drawing('prior')]);
    const current = labeledProgram('current', [
      drawing('upper'),
      drawing('lower'),
      { op: 'refer', ids: ['lower', 'prior', 'lower'] },
      drawing('not-yet-drawn'),
    ]);
    const later = labeledProgram('later', [drawing('later-object')]);
    expect(
      targetAt([earlier, current, later], 2, [
        box('prior', 1400),
        box('upper', 1200),
        box('lower', 1600),
        box('not-yet-drawn', 30_000),
        box('later-object', 20_000),
      ]),
    ).toEqual({
      elementIds: ['lower', 'prior'],
      box: { x: 10, y: 1400, width: 40, height: 220 },
      first: { x: 10, y: 1600, width: 40, height: 20 },
      group: { x: 10, y: 1200, width: 40, height: 420 },
    });
  });

  it.each(['missing', 'forward', 'foreign', 'next-episode'] as const)(
    'rejects an entire reference when one id is %s',
    (id) => {
      const current = labeledProgram('current', [
        drawing('visible'),
        { op: 'refer', ids: ['visible', id] },
        drawing('forward'),
      ]);
      const later = labeledProgram('later', [drawing('next-episode')]);
      const measurements = [
        box('visible', 100),
        box('forward', 300),
        box('foreign', 500),
        box('next-episode', 700),
      ];
      expect(targetAt([current, later], 1, measurements)).toBeNull();
    },
  );

  it('excludes explicitly erased ids, but allows a new drawing with the same id', () => {
    const current = labeledProgram('current', [
      drawing('reuse'),
      { op: 'erase', ids: ['reuse'] },
      { op: 'refer', ids: ['reuse'] },
      drawing('reuse'),
      { op: 'refer', ids: ['reuse'] },
      { op: 'erase', all: true },
      { op: 'refer', ids: ['reuse'] },
    ]);
    const measured = [box('reuse', 500)];
    expect(targetAt([current], 2, measured)).toBeNull();
    expect(targetAt([current], 4, measured)?.box.y).toBe(500);
    expect(targetAt([current], 6, measured)).toBeNull();
  });

  it('uses the live measurement after region erases and transforms', () => {
    const current = labeledProgram('current', [
      drawing('gone'),
      drawing('moved'),
      { op: 'erase', region: { x: 0, y: 50, w: 100, h: 100 } },
      { op: 'refer', ids: ['gone'] },
      { op: 'transform', kind: 'geometric', target: 'moved', dy: 100 },
    ]);
    const measured = [box('moved', 80)];
    expect(targetAt([current], 3, measured)).toBeNull();
    expect(targetAt([current], 4, measured)).toMatchObject({
      elementIds: ['moved'],
      box: { y: 80 },
    });
  });

  it('holds on a region or all erase and uses before-erasure boxes for an authored id', () => {
    const current = labeledProgram('current', [
      drawing('target'),
      { op: 'erase', ids: ['target'] },
      { op: 'erase', all: true },
    ]);
    const measured = [box('target', 80)];
    expect(targetAt([current], 1, measured)).toMatchObject({
      elementIds: ['target'],
      box: { y: 80 },
    });
    expect(targetAt([current], 2, measured)).toBeNull();
  });

  it('aggregates widget children under the authored id and keeps its group across updates', () => {
    const current = labeledProgram('current', [
      { op: 'widget', id: 'supply', kind: 'supply-demand', groupId },
      drawing('caption'),
      { op: 'widget', id: 'supply', kind: 'supply-demand', params: { shift: 2 } },
      { op: 'refer', ids: ['supply'] },
    ]);
    const measured = [box('caption', 800), box('supply.path', 900), box('supply.label', 990)];
    expect(targetAt([current], 3, measured)).toEqual({
      elementIds: ['supply'],
      box: { x: 10, y: 900, width: 40, height: 110 },
      group: { x: 10, y: 800, width: 40, height: 210 },
    });
  });

  it('rejects ambiguous widget children and duplicate or non-finite bounds', () => {
    const current = labeledProgram('current', [
      { op: 'widget', id: 'supply', kind: 'supply-demand' },
      drawing('supply.path'),
      drawing('single'),
      { op: 'refer', ids: ['supply'] },
      { op: 'refer', ids: ['single'] },
    ]);
    expect(targetAt([current], 3, [box('supply.path', 300), box('supply.axis', 350)])).toBeNull();
    expect(targetAt([current], 4, [box('single', 100), box('single', 200)])).toBeNull();
    expect(targetAt([current], 4, [box('single', Infinity)])).toBeNull();
    expect(targetAt([current], 4, [box('single', 50, -1)])).toBeNull();
    expect(
      targetAt([current], 4, [box('single', Number.MAX_VALUE, 1, Number.MAX_VALUE)]),
    ).toBeNull();
  });

  it('adapts a zero-height measured stroke, and refuses invalid cue positions', () => {
    const current = labeledProgram('current', [
      { op: 'line', id: 'flat', x1: 0, x2: 40, y1: 0, y2: 0 },
    ]);
    expect(targetAt([current], 0, [box('flat', 2500, 40, 0)])).toMatchObject({
      box: { y: 2500, height: 0 },
    });
    expect(targetAt([current], 0.5, [])).toBeNull();
    expect(targetAt([current], 50, [])).toBeNull();
  });
});
