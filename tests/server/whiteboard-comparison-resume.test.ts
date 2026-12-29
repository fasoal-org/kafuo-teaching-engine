import { expect, it, vi } from 'vitest';
import type { WhiteboardEpisodeContent, WhiteboardOp } from '@openmaic/dsl';
import { improveMathBoard } from '@/lib/server/teaching-package/whiteboard-episode/math-board-continuity';
vi.mock('@/lib/server/teaching-package/whiteboard-episode/measured-layout', () => ({
  checkMeasuredEpisode: vi.fn(async () => ({ verdict: 'pass', findings: [] })),
}));
it('keeps paired references and pointers on the same comparison until new ink', async () => {
  const cue = (sentenceId: string) => ({ sentenceId, text: 'look', occurrence: 1 });
  const pic = (id: string, y: number): WhiteboardOp => ({
    op: 'image',
    id,
    x: 80,
    y,
    w: 330,
    h: 240,
    src: '/api/classroom-media/sample/media/' + id + '.png',
    cue: cue(id),
  });
  const step = (id: string, ...ops: WhiteboardOp[]) => ({
    id,
    title: id,
    say: 'look here',
    sentences: [{ id, text: 'look here' }],
    ops,
  });
  const ref = (id: string): WhiteboardOp => ({ op: 'refer', ids: ['a', 'b'], cue: cue(id) });
  const laser = (target: string): WhiteboardOp => ({
    op: 'laser',
    target,
    part: { id: target },
    cue: cue('resume'),
  });
  const original: WhiteboardEpisodeContent = {
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: {
      episodeId: 'lesson',
      title: 'Comparison',
      lang: 'en',
      guidedBoard: true,
      penGestures: true,
      boardView: {
        v: 1,
        width: 1600,
        height: 900,
        tones: [],
        opens: [{ step: 'a' }],
        tops: [0],
        bottom: 1300,
      },
      steps: [
        step('a', pic('a', 100)),
        step('b', pic('b', 450)),
        step('ask', ref('ask')),
        step(
          'resume',
          ref('resume'),
          laser('a'),
          laser('b'),
          {
            op: 'equation',
            id: 'new',
            x: 800,
            y: 1060,
            size: 40,
            latex: 'x=2',
            cue: cue('resume'),
          },
          ref('resume'),
        ),
      ],
    },
  };
  const result = await improveMathBoard(original, []);
  const ops = result!.content.program.steps[3]!.ops;
  expect(ops[0]).toMatchObject({ ids: ['a-comparison', 'b-comparison'] });
  expect(ops[1]).toMatchObject({ op: 'mark', target: { id: 'a-comparison' } });
  expect(ops[2]).toMatchObject({ op: 'mark', target: { id: 'b-comparison' } });
  expect(ops.at(-1)).toMatchObject({ ids: ['a', 'b'] });
  expect(original.program.steps[3]!.ops[0]).toEqual(ref('resume'));
  const layout = result!.content;
  expect((await improveMathBoard(layout, []))!.content).toEqual(layout);
  // Older compiled pointers may still name the originals in the same order
  // as a reversed reference. Resolve aliases by identity, not by position.
  const saved = structuredClone(layout);
  const resume = saved.program.steps[3]!.ops;
  resume[0] = { op: 'refer', ids: ['b', 'a'], cue: cue('resume') };
  for (const [i, id] of ['a', 'b'].entries()) Object.assign(resume[i + 1]!, { target: { id } });
  const updated = (await improveMathBoard(saved, []))!.content.program;
  expect(updated.steps[2]).toEqual(layout.program.steps[2]);
  expect(updated.steps[3]!.ops[0]).toMatchObject({ ids: ['b-comparison', 'a-comparison'] });
  expect(updated.steps[3]!.ops.slice(1)).toEqual(ops.slice(1));
  const scoped = structuredClone(saved);
  Object.assign(scoped.program.steps[3]!.ops[1]!, { persistence: 'persistent' });
  const checked = (await improveMathBoard(scoped, []))!.content.program;
  expect(checked.steps[3]!.ops.slice(1)).toEqual(scoped.program.steps[3]!.ops.slice(1));
  const changed = structuredClone(saved);
  Object.assign(changed.program.steps[0]!.ops[0]!, { crop: { x: 0, y: 0, w: 0.5, h: 1 } });
  expect((await improveMathBoard(changed, []))!.content).toEqual(changed);
});
