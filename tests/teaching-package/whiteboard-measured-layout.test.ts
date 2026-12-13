import { expect, it } from 'vitest';
import {
  layoutEpisode,
  alignArabicRows,
} from '@/lib/server/teaching-package/whiteboard-episode/measured-layout';
import {
  checkWhiteboardEpisode,
  layoutBox,
  registerBoardMeasurement,
} from '@/lib/server/teaching-package/whiteboard-episode/checker';
import type { WhiteboardEpisodeContent, WhiteboardOp } from '@openmaic/dsl';

it('moves overlapping prose below images, preserves diagram coordinates and is stable on reflow', () => {
  const image = { op: 'image' as const, id: 'fig', src: '/a.jpg', x: 0, y: 50, w: 1600, h: 380 };
  const first = { op: 'write' as const, id: 'one', text: 'شرح المثلث', x: 250, y: 60 };
  const next = { ...first, id: 'two', y: 66 };
  const ops = [image, first, next];
  registerBoardMeasurement(first, { width: 550, height: 52 });
  registerBoardMeasurement(next, { width: 550, height: 52 });
  alignArabicRows(ops);
  const placed = structuredClone(ops);
  alignArabicRows(ops);
  expect(ops).toEqual(placed);
  expect(image.y).toBe(50);
  expect(first.y).toBeGreaterThan(430);
  expect(next.y).toBeGreaterThan(first.y + 52);
});
it.runIf(process.env.WHITEBOARD_RTL_BROWSER === '1')(
  'measures Arabic and math using the player font and rendered MathML',
  async () => {
    const ops: WhiteboardOp[] = [
      { op: 'rect', x: 80, y: 80, w: 1440, h: 175, id: 'frame' },
      { op: 'write', x: 120, y: 100, size: 38, id: 'heading', text: 'تعريف المضلعات المتطابقة' },
      {
        op: 'write',
        x: 120,
        y: 170,
        size: 40,
        id: 'body',
        text: 'يتطابق مضلعان إذا وفقط إذا كانت عناصرهما المتناظرة متطابقة.',
      },
      {
        op: 'equation',
        x: 800,
        y: 345,
        id: 'formula',
        latex: '\\triangle BCA \\cong \\triangle JKH',
      },
      { op: 'refer', ids: ['heading'] },
    ];
    const content: WhiteboardEpisodeContent = {
      type: 'whiteboard-episode',
      formatVersion: 1,
      program: {
        episodeId: 'first',
        lang: 'ar-SA',
        title: 'درس',
        steps: [
          { id: 's', title: 'درس', say: 'شرح.', sentences: [{ id: 'a', text: 'شرح.' }], ops },
        ],
      },
    };
    const result = await layoutEpisode(content, []);
    const placed = result.program.steps[0]!.ops;
    for (const i of [1, 2]) {
      const op = placed[i]!;
      if (op.op !== 'write') throw new Error();
      const box = layoutBox(op)!;
      expect(box.x + box.width).toBeCloseTo(1488);
    }
    expect(placed[3]).toMatchObject({ latex: '\\triangle BCA \\cong \\triangle JKH' });
    expect(placed[4]).toEqual(ops[4]);
    expect(ops[1]).toMatchObject({ x: 120 });
    expect(checkWhiteboardEpisode(result).findings).toEqual([]);
  },
  30000,
);
