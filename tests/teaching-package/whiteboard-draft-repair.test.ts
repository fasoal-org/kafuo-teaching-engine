import { it, expect } from 'vitest';
import type { WhiteboardOp, WhiteboardEpisodeContent } from '@openmaic/dsl';
import { flowWhiteboardEpisode } from '@/lib/server/teaching-package/whiteboard-episode/checker';
import {
  draftRepairSchema,
  repairDraft,
} from '@/lib/server/teaching-package/whiteboard-episode/draft-repair';

function episode(id: string, ops: WhiteboardOp[]): WhiteboardEpisodeContent {
  return {
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: {
      episodeId: id,
      title: id,
      lang: 'ar',
      steps: [{ id: 'step', title: id, say: '', sentences: [], ops }],
    },
  };
}
it('places new ink below earlier raster bounds without moving or losing references', () => {
  const prev = episode('a', [
    { op: 'image', id: 'img', src: '/test.jpg', x: 70, y: 160, w: 900, h: 620 },
  ]);
  const next = episode('b', [
    { op: 'refer', ids: ['img'] },
    { op: 'write', id: 'label', text: '**التكلفة** بالريال', size: 32, x: 100, y: 45 },
  ]);
  const after = flowWhiteboardEpisode(next, [prev]);
  expect(after.program.steps[0]!.ops).toMatchObject([
    { ids: ['img'] },
    { anchor: 'middle', text: 'التكلفة بالريال', y: 880 },
  ]);
  expect(next.program.steps[0]!.ops[1]).toMatchObject({ y: 45 });
  expect(flowWhiteboardEpisode(after, [prev])).toEqual(after);
});
it('leaves explicit edits in their own coordinate system', () => {
  const a = episode('a', [{ op: 'line', id: 'l', x1: 0, y1: 100, x2: 100, y2: 100 }]);
  const b = episode('b', [{ op: 'transform', target: 'l', kind: 'geometric', dy: 25 }]);
  expect(flowWhiteboardEpisode(b, [a])).toBe(b);
});
it('rejects attempts to replace a source image or inject a program', () => {
  expect(
    draftRepairSchema.safeParse({
      revision: 1,
      edits: [
        { sceneId: 's', id: 'i', kind: 'image', previousText: 'a', text: 'b', src: '/other' },
      ],
    }).success,
  ).toBe(false);
  expect(draftRepairSchema.safeParse({ revision: 1, edits: [], program: {} }).success).toBe(false);
});
it('refuses an unrelated stage before preparing a draft', async () => {
  const input = {
    pool: { query: async () => ({ rows: [] }) },
    grant: { stageId: 's', versionId: 'v', capability: 'write' },
  };
  await expect(repairDraft(input as never, { revision: 1, edits: [] })).rejects.toMatchObject({
    code: 'NOT_FOUND',
  });
});
