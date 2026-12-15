import { normalizeBoardLatex } from '@/lib/server/teaching-package/whiteboard-episode/equation-normalization';
import { expect, it, vi } from 'vitest';
import {
  layoutEpisode,
  settleSavedEpisode,
  requireBoardRenderer,
  checkMeasuredEpisode,
  ensureBoardMeasurements,
  measureSavedBoards,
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

it('normalizes only whole math delimiters and equivalent polygon notation', () => {
  expect(normalizeBoardLatex('$$\\polygon{ABCD} \\cong \\polygon{EFGH}$$')).toBe(
    'ABCD \\cong EFGH',
  );
  expect(normalizeBoardLatex('\\(x^2\\)')).toBe('x^2');
  for (const expr of [
    '\\polygon ABC \\cong \\polygon EFGH',
    'x + \\polygon ABC',
    'x=\\$10',
    '\\triangle ABC \\cong \\triangle DEF',
    '\\unknown{X}',
  ])
    expect(normalizeBoardLatex(expr)).toBe(expr);
});

function board(latex: string): WhiteboardEpisodeContent {
  return {
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: {
      episodeId: 'demo',
      title: 'درس',
      lang: 'ar-SA',
      steps: [
        {
          id: 'step',
          title: 'درس',
          say: 'شرح.',
          sentences: [{ id: 'voice', text: 'شرح.' }],
          ops: [
            { op: 'write', text: 'نقرأ التطابق', x: 100, y: 100, id: 'label' },
            { op: 'equation', id: 'pair', x: 100, y: 230, latex },
          ],
        },
      ],
    },
  };
}

it.each([
  ['\\polygon ABCD \\cong \\polygon EFGH', 'WB_TEX_UNSUPPORTED_COMMAND'],
  ['\\frac{private', 'WB_TEX_PARSE_FAILED'],
])(
  'isolates %s before launching a browser and keeps content out of diagnostics',
  async (latex, fault) => {
    const { chromium } = await import('playwright-core');
    const launch = vi.spyOn(chromium, 'launch');
    try {
      const error = await ensureBoardMeasurements([board(latex)]).catch((e) => e);
      expect(error).toMatchObject({
        details: { fault, element: { position: 2, kind: 'equation' } },
      });
      expect(JSON.stringify(error)).not.toContain('private');
      expect(launch).not.toHaveBeenCalled();
    } finally {
      launch.mockRestore();
    }
  },
);

it('maps a failed batch position to its retained outline after skipping measured ink', async () => {
  const first = board('1+1');
  const last = board('\\unsupportedcommand');
  const label = first.program.steps[0]!.ops[0]!;
  if (label.op !== 'write') throw new Error();
  registerBoardMeasurement(label, { width: 80, height: 40 });
  await expect(
    measureSavedBoards([
      { outlineId: 'first', content: first },
      { outlineId: 'last', content: last },
    ]),
  ).rejects.toMatchObject({
    fault: 'WB_TEX_UNSUPPORTED_COMMAND',
    retainedOutlineId: 'last',
    element: { position: 3, kind: 'equation' },
  });
});

it('retries a transient browser error once, never retries a missing executable', async () => {
  const { chromium } = await import('playwright-core');
  const launch = vi.spyOn(chromium, 'launch').mockRejectedValue(new Error('browser timeout'));
  try {
    await expect(requireBoardRenderer('ar')).rejects.toMatchObject({
      details: { fault: 'WB_BROWSER_TIMEOUT', attempt: 2 },
    });
    expect(launch).toHaveBeenCalledTimes(2);
    launch.mockClear().mockRejectedValue(new Error('Executable does not exist'));
    await expect(requireBoardRenderer('ar')).rejects.toMatchObject({
      details: { fault: 'WB_CHROMIUM_UNAVAILABLE' },
    });
    expect(launch).toHaveBeenCalledOnce();
  } finally {
    launch.mockRestore();
  }
});

it.runIf(process.env.WHITEBOARD_RTL_BROWSER === '1')(
  'renders the repaired congruence in Chromium after a transient crash and passes the technical gate',
  async () => {
    const { chromium } = await import('playwright-core');
    const launch = vi
      .spyOn(chromium, 'launch')
      .mockRejectedValueOnce(new Error('browser has been closed'));
    try {
      const episode = board(normalizeBoardLatex('\\polygon ABCD \\cong \\polygon EFGH'));
      const placed = await layoutEpisode(episode, []);
      expect(launch).toHaveBeenCalledTimes(2);
      expect((await checkMeasuredEpisode(placed, [])).findings).toEqual([]);
      expect(placed.program.steps[0]!.ops[1]).toMatchObject({ latex: 'ABCD \\cong EFGH' });
    } finally {
      launch.mockRestore();
    }
  },
  30000,
);

it.each([
  ['WB_FONT_UNAVAILABLE', 'Board font unavailable'],
  ['WB_INVALID_DIMENSIONS', ''],
  ['WB_BROWSER_EVALUATION_FAILED', 'sensitive page details'],
])('reports %s with no partial metrics or source text', async (fault, message) => {
  const { chromium } = await import('playwright-core');
  const close = vi.fn().mockResolvedValue(undefined);
  const launch = vi.spyOn(chromium, 'launch').mockResolvedValue({
    newPage: async () => ({
      setDefaultTimeout: vi.fn(),
      setContent: vi.fn(),
      evaluate: async () => {
        if (message) throw new Error(message);
        return [
          { width: 180, height: 50, wrapped: 'changed' },
          { width: 0, height: 20 },
        ];
      },
    }),
    close,
  } as never);
  try {
    const content = board('1+1');
    const label = content.program.steps[0]!.ops[0]!;
    if (label.op !== 'write') throw new Error();
    const error = await ensureBoardMeasurements([content]).catch((e) => e);
    expect(error).toMatchObject({ details: { fault, attempt: 1 } });
    expect(JSON.stringify(error)).not.toContain('sensitive');
    expect(boardMeasurement(label)).toBeUndefined();
    expect(label.text).toBe('نقرأ التطابق');
    expect(launch).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  } finally {
    launch.mockRestore();
  }
});

it('keeps measured Arabic ink through heading and sibling moves on repeated resume', () => {
  const episode = (ops: WhiteboardOp[]) =>
    ({ type: 'whiteboard-episode', program: { steps: [{ ops }] } }) as WhiteboardEpisodeContent;
  const previous = episode([{ op: 'rect', id: 'earlier', x: 340, y: 110, w: 30, h: 40 }]);
  const heading = {
    op: 'write' as const,
    id: 'title',
    x: 600,
    y: 100,
    anchor: 'middle' as const,
    size: 50,
    text: 'تحقق من فهمك',
  };
  // Only the measured left edge (330) hits the earlier box. An estimate misses it.
  registerBoardMeasurement(heading, { width: 540, height: 65 });
  const saved = episode([
    heading,
    { op: 'path', id: 'triangle', d: 'M 500 200 L 600 100 L 700 200' },
  ]);
  const placed = settleSavedEpisode(saved, [previous]);
  const title = placed.program.steps[0]!.ops[0]!;
  if (title.op !== 'write') throw new Error('Missing heading');
  expect(layoutBox(title)).toEqual({ x: 330, y: 250, width: 540, height: 65 });
  expect(heading.y).toBe(100);
  expect(settleSavedEpisode(placed, [previous])).toEqual(placed);
  title.text += ' الآن';
  expect(boardMeasurement(title)).toBeUndefined();
});

it('reserves the title above a triangle and moves a retained summary below a recovered exercise', () => {
  const episode = (ops: WhiteboardOp[]) =>
    ({ type: 'whiteboard-episode', program: { steps: [{ ops }] } }) as WhiteboardEpisodeContent;
  const triangle = episode([
    { op: 'write', id: 'title', size: 52, x: 1250, y: 126, text: 'تحقق من فهمك', anchor: 'middle' },
    { op: 'path', id: 'tri', d: 'M 750 320 L 982 104 L 1170 320' },
    { op: 'write', id: 'label', x: 982, y: 50, text: 'N' },
  ]);
  const after = settleSavedEpisode(triangle, []);
  const ops = after.program.steps[0]!.ops;
  expect(ops[0]).toMatchObject({ y: 50 });
  expect(ops[2]).toMatchObject({ y: 166 });
  expect(settleSavedEpisode(after, [])).toEqual(after);
  const summary = episode([{ op: 'write', id: 'summary', x: 1020, y: 115, text: 'الملخص' }]);
  const next = settleSavedEpisode(summary, [after]);
  expect(next.program.steps[0]!.ops[0]).toMatchObject({ y: 536 });
  expect(settleSavedEpisode(next, [after])).toEqual(next);
});
