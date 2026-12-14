import { expect, it } from 'vitest';
import {
  layoutEpisode,
  requireBoardRenderer,
  checkMeasuredEpisode,
  ensureBoardMeasurements,
  alignArabicRows,
} from '@/lib/server/teaching-package/whiteboard-episode/measured-layout';
import {
  checkWhiteboardEpisode,
  layoutBox,
  boardMeasurement,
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
    const saved = JSON.stringify(result);
    const restored: WhiteboardEpisodeContent = JSON.parse(saved);
    const label = restored.program.steps[0]!.ops[1]!;
    if (label.op !== 'write') throw new Error();
    expect(boardMeasurement(label)).toBeUndefined();
    expect((await checkMeasuredEpisode(restored, [])).findings).toEqual([]);
    expect(JSON.stringify(restored)).toBe(saved);
    expect(layoutBox(label)).toEqual(layoutBox(placed[1] as typeof label));
    label.text = 'تعريف طويل جدا '.repeat(30);
    expect(boardMeasurement(label)).toBeUndefined();
    const exact = JSON.stringify(restored);
    const oversized = await checkMeasuredEpisode(restored, []);
    expect(oversized.findings.some((f) => f.code === 'WHITEBOARD_OUT_OF_BOUNDS')).toBe(true);
    expect(JSON.stringify(restored)).toBe(exact);
    const predecessor = JSON.parse(saved);
    await ensureBoardMeasurements([predecessor]);
    expect(boardMeasurement(predecessor.program.steps[0].ops[1])).toBeDefined();
  },
  30000,
);

it('refuses missing Chromium before Arabic generation and leaves other languages alone', async () => {
  const original = process.env.WHITEBOARD_CHROMIUM_PATH;
  try {
    process.env.WHITEBOARD_CHROMIUM_PATH = '/nonexistent/whiteboard-chromium';
    await expect(requireBoardRenderer('en')).resolves.toBeUndefined();
    await expect(requireBoardRenderer('ar-SA')).rejects.toMatchObject({
      code: 'SCENE_RUNTIME_UNAVAILABLE',
    });
  } finally {
    if (original === undefined) delete process.env.WHITEBOARD_CHROMIUM_PATH;
    else process.env.WHITEBOARD_CHROMIUM_PATH = original;
  }
});

it('keeps parallel headings in their own columns and axis labels fixed on repeated layouts', () => {
  const left = {
    op: 'write' as const,
    id: 'left',
    text: 'عبارة صحيحة',
    x: 230,
    y: 70,
    anchor: 'middle' as const,
  };
  const right = { ...left, id: 'right', text: 'عبارة غير صحيحة', x: 990 };
  const axis = { op: 'equation' as const, id: 'axis', x: 40, y: 300, latex: 'y' };
  const rows = [left, right, axis];
  registerBoardMeasurement(left, { width: 200, height: 52 });
  registerBoardMeasurement(right, { width: 270, height: 52 });
  alignArabicRows(rows);
  expect(left.x + 100).toBeLessThan(800);
  expect(right.x + 135).toBe(1544);
  expect(axis.x).toBe(40);
  const once = structuredClone(rows);
  alignArabicRows(rows);
  expect(rows).toEqual(once);
});

it('keeps ungrouped Arabic multiword captions at small plotted points across RTL reflow', () => {
  const dots = [220, 550, 1030].map((cx) => ({
    op: 'ellipse' as const,
    id: 'dot' + cx,
    cx,
    cy: 370,
    rx: 7,
    ry: 7,
  }));
  const labels = dots.map(({ cx }, i) => ({
    op: 'write' as const,
    id: 'label' + cx,
    x: cx,
    y: 390,
    anchor: 'middle' as const,
    text: ['الأصل', 'الموقع الابتدائي', 'الموقع النهائي'][i]!,
  }));
  for (const label of labels) registerBoardMeasurement(label, { width: 180, height: 39 });
  for (let i = 0; i < 2; i++) alignArabicRows([...dots, ...labels]);
  expect(labels.map((l) => [l.x, l.y])).toEqual([
    [220, 390],
    [550, 390],
    [1030, 390],
  ]);
});
