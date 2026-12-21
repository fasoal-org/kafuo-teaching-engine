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
const mixedCaption = () => ({
  op: 'write' as const,
  id: 'comparison',
  x: 760,
  y: 90,
  text: 'نقارن القيمتين في المثال الأول ونحسب الفرق بينهما\nABCDEFGHIJKLMNOPQRSTUVWXYZ123456789',
  cue: { sentenceId: 'voice', text: 'شرح' },
});
const figure = { op: 'image' as const, id: 'fig', src: '/a.jpg', x: 0, y: 50, w: 1600, h: 380 };

const graphGroup = 'wbg_7' as const;
const axis = {
  op: 'line' as const,
  id: 'axis',
  groupId: graphGroup,
  x1: -600,
  y1: 600,
  x2: 1800,
  y2: 600,
  arrow: 'both' as const,
  width: 10,
  cue: { sentenceId: 'voice', text: 'شرح' },
};

it('does not merge concentric rings, shallow secants, parallel diagonals or strokes near frame edges', async () => {
  const ring = {
    op: 'ellipse' as const,
    id: 'outer',
    groupId: graphGroup,
    cx: 800,
    cy: 1300,
    rx: 1200,
    ry: 1200,
    width: 5,
  };
  const diagonal = { ...axis, arrow: false, width: 5, y1: 100, y2: 2500 };
  const frame = {
    op: 'rect' as const,
    id: 'frame',
    groupId: graphGroup,
    x: -200,
    y: 300,
    w: 2400,
    h: 400,
    width: 5,
  };
  for (const ops of [
    [ring, { ...ring, id: 'inner', rx: 1194, ry: 1194 }],
    [ring, { ...diagonal, x1: -400, x2: 2000, y1: 106, y2: 106 }],
    [ring, { ...diagonal, x1: 800, x2: 2000, y1: 106, y2: 106 }],
    [
      { ...diagonal, x1: -400, x2: 2000, y1: 500, y2: 500 },
      { ...diagonal, id: 'cross', x1: -400, x2: 2000, y1: 494, y2: 506 },
    ],
    [diagonal, { ...diagonal, id: 'parallel', y1: 109, y2: 2509 }],
    // Crossing both sides does not justify merging into the top edge.
    [frame, { ...diagonal, x1: -400, x2: 2400, y1: 306, y2: 306 }],
    [{ ...ring, cx: -200, cy: 406, rx: 100, ry: 100 }, frame],
    [frame, { ...frame, id: 'other', x: -400, y: 306, w: 400, h: 200 }],
  ]) {
    const episode = board('x');
    episode.program.steps[0]!.ops = ops;
    expect(await layoutEpisode(episode, [], false, 'initial')).toEqual(episode);
  }
});

it('leaves saved geometry inside the absolute erase region of the following episode', async () => {
  const saved = board('x');
  const line = { ...axis, x1: 10, x2: 130, y1: 200, y2: 200, width: 4, arrow: false };
  saved.program.steps[0]!.ops = [line];
  const next = board('x');
  next.program.episodeId = 'after';
  next.program.steps[0]!.ops = [
    { op: 'erase', region: { x: 60, y: 190, w: 20, h: 20 } },
    { ...line, x1: 360, x2: 480 },
  ];
  const preserved = await layoutEpisode(saved, []);
  expect(checkWhiteboardEpisode(next, { predecessors: [preserved] }).findings).toEqual([]);
  expect(preserved).toEqual(saved);
  expect(await layoutEpisode(saved, [], false, 'saved')).toEqual(saved);
  expect(await layoutEpisode(saved, [], false, 'initial')).not.toEqual(saved);
});

it('fits grouped axes, ticks and circles with one scale, preserving local geometry and references', async () => {
  const episode = board('x');
  const step = episode.program.steps[0]!;
  step.ops = [
    axis,
    { ...axis, id: 'vertical', x1: 600, x2: 600, y1: -600, y2: 1800 },
    { ...axis, id: 'tick', x1: 900, x2: 900, y1: 580, y2: 620, width: 3, arrow: false },
    { op: 'ellipse', id: 'circle', groupId: graphGroup, cx: 900, cy: 300, rx: 300, ry: 300 },
    { op: 'rect', id: 'box', groupId: graphGroup, x: 600, y: 0, w: 600, h: 600 },
    { op: 'refer', ids: ['vertical', 'circle'] },
  ];
  const prior = board('x');
  prior.program.episodeId = 'previous';
  prior.program.steps[0]!.ops = [{ ...figure, y: 2000 }];
  const before = structuredClone(episode);
  const placed = await layoutEpisode(episode, [prior], false, 'initial');
  expect(episode).toEqual(before);
  // Plan-only recovery replays the raw Writer response against the same prefix.
  expect(await layoutEpisode(structuredClone(before), [prior], false, 'initial')).toEqual(placed);
  expect(checkWhiteboardEpisode(placed, { predecessors: [prior] }).findings).toEqual([]);
  const [x, y, tick, circle, square, refer] = placed.program.steps[0]!.ops;
  if (
    x?.op !== 'line' ||
    y?.op !== 'line' ||
    tick?.op !== 'line' ||
    circle?.op !== 'ellipse' ||
    square?.op !== 'rect'
  )
    throw new Error('lost the graph');
  expect(x).toMatchObject({
    id: axis.id,
    groupId: graphGroup,
    arrow: axis.arrow,
    width: 10,
    cue: axis.cue,
  });
  expect(refer).toEqual(step.ops.at(-1));
  expect(x.x1 - 43).toBeGreaterThanOrEqual(56);
  expect(x.x2 + 43).toBeLessThanOrEqual(1544);
  expect(y.y1 - 43).toBeGreaterThan(2380);
  expect(y.x1).toBe(y.x2);
  expect(x.y1).toBe(x.y2);
  expect(y.y2 - y.y1).toBeCloseTo(x.x2 - x.x1);
  expect(y.x1).toBeCloseTo((x.x1 + x.x2) / 2);
  expect(circle.rx).toBe(circle.ry);
  expect(circle.cx).toBeCloseTo(y.x1 + circle.rx);
  expect(circle.cy).toBeCloseTo(x.y1 - circle.ry);
  expect(square.w).toBeCloseTo(2 * circle.rx);
  expect(square.h).toBe(square.w);
  expect(tick.x1).toBeCloseTo(circle.cx);
  expect(tick.x2).toBe(tick.x1);
  expect((tick.y1 + tick.y2) / 2).toBeCloseTo(x.y1);
  expect(await layoutEpisode(placed, [prior], false, 'initial')).toEqual(placed);

  // A second tick has a one-unit gap at the original width. Its stroke
  // would merge with the first one under the requested fit.
  const firstTick = step.ops[2]!;
  if (firstTick.op !== 'line') throw new Error('lost tick');
  step.ops.push({ ...firstTick, id: 'close', x1: 904, x2: 904 });
  expect(await layoutEpisode(episode, [], false, 'initial')).toEqual(episode);
  expect(checkWhiteboardEpisode(episode).verdict).toBe('fail');
});

it('translates a vertical axis without stretching it and skips mixed or dynamic groups', async () => {
  const episode = board('x');
  const vertical = { ...axis, x1: -10, x2: -10, y1: 100, y2: 1100 };
  episode.program.steps[0]!.ops = [vertical];
  const placed = await layoutEpisode(episode, [], false, 'initial');
  const line = placed.program.steps[0]!.ops[0]!;
  if (line.op !== 'line') throw new Error('lost axis');
  expect(line.x1 - 43).toBeGreaterThanOrEqual(56);
  expect(line.x2).toBe(line.x1);
  expect(line.y2 - line.y1).toBe(1000);
  const earlier = board('x');
  earlier.program.episodeId = 'prior';
  earlier.program.steps[0]!.ops = [{ ...axis, id: 'earlier', x1: 200, x2: 400, y1: 10, y2: 10 }];
  expect(
    (await layoutEpisode(episode, [earlier], false, 'initial')).program.steps[0]!.ops[0],
  ).toMatchObject({
    x1: -10,
  });
  const unsupported: WhiteboardOp[] = [
    { ...axis, id: 'other', groupId: 'wbg_8' },
    { op: 'path', id: 'curve', groupId: graphGroup, d: 'M100 140L180 300' },
    { op: 'transform', kind: 'geometric', target: axis.id, dx: 10 },
    { op: 'erase', ids: [axis.id] },
    { op: 'refer', ids: ['earlier'] },
    { ...figure, groupId: graphGroup },
  ];
  for (const op of unsupported) {
    episode.program.steps[0]!.ops = [vertical, op];
    expect((await layoutEpisode(episode, [], false, 'initial')).program.steps[0]!.ops[0]).toEqual(
      vertical,
    );
  }
});

it.runIf(process.env.WHITEBOARD_RTL_BROWSER === '1')(
  'preserves measured negative graph labels and skips fits that would paint through a label',
  async () => {
    const episode = board('x');
    const label = {
      op: 'write' as const,
      id: 'value',
      groupId: graphGroup,
      x: -300,
      y: 740,
      text: '−٣',
      anchor: 'middle' as const,
      size: 36,
    };
    episode.program.steps[0]!.ops = [axis, label];
    const placed = await layoutEpisode(episode, [], false, 'initial');
    const [line, value] = placed.program.steps[0]!.ops;
    if (line?.op !== 'line' || value?.op !== 'write') throw new Error('lost axis label');
    expect(value).toMatchObject({
      text: label.text,
      size: 36,
      groupId: graphGroup,
      anchor: label.anchor,
    });
    expect(line.x1).toBeGreaterThan(56);
    expect((value.x - line.x1) / (line.x2 - line.x1)).toBeCloseTo(300 / 2400);
    expect(layoutBox(value)!.x).toBeGreaterThanOrEqual(56);
    expect((await checkMeasuredEpisode(structuredClone(placed), [])).findings).toEqual([]);
    const unsafe = board('x');
    unsafe.program.steps[0]!.ops = [axis, { ...label, y: 490 }];
    expect(await layoutEpisode(unsafe, [], false, 'initial')).toEqual(unsafe);
  },
  30000,
);

it('reserves measured columns together, including the tallest cell and repeated equation anchors', () => {
  const line = { op: 'equation' as const, id: 'line', latex: 'x+1=3', x: 1380, y: 100 };
  const note = { op: 'write' as const, id: 'note', text: 'نطرح من الطرفين', x: 1140, y: 100 };
  const result = { ...line, id: 'result', latex: 'x=2', y: 155 };
  const table = { op: 'table' as const, id: 'comparison', rows: [['قيمة', '٢']], x: 1140, y: 155 };
  registerBoardMeasurement(line, { width: 380, height: 100 });
  registerBoardMeasurement(note, { width: 320, height: 65 });
  registerBoardMeasurement(result, { width: 120, height: 70 });
  registerBoardMeasurement(table, { width: 410, height: 90 });
  const ops = [line, note, result, table];
  alignArabicRows(ops);
  expect(line.x).toBe(result.x);
  expect(note.x).toBe(table.x);
  expect(line.y).toBe(note.y);
  expect(table.y).toBe(result.y);
  expect(table.y).toBeGreaterThanOrEqual(line.y + 100 + 32);
  expect(line.x + 380).toBeLessThanOrEqual(1544);
  expect(table.x + 410 + 32).toBeLessThanOrEqual(result.x);
  const placed = structuredClone(ops);
  alignArabicRows(ops);
  expect(ops).toEqual(placed);
});

it('fits equal-width RTL headers when centering shrinks the whole comparison column', () => {
  const ops = [100, 900].flatMap((x) => {
    const heading = { op: 'write' as const, id: 'title' + x, x, y: 100, text: 'قيمة المتغير' };
    const equation = { op: 'equation' as const, id: 'value' + x, x, y: 200, latex: 'x+1=2' };
    registerBoardMeasurement(heading, {
      width: 400,
      height: 65,
      spans: {
        start: { left: -400, right: 0 },
        end: { left: 0, right: 400 },
        middle: { left: -200, right: 200 },
      },
    });
    registerBoardMeasurement(equation, { width: 400, height: 70 });
    return [heading, equation];
  });
  alignArabicRows(ops);
  for (const i of [0, 2]) {
    expect(ops[i]).toMatchObject({ anchor: 'middle', x: ops[i + 1]!.x });
    expect(layoutBox(ops[i]!)!.x).toBeGreaterThanOrEqual(56);
    expect(ops[i + 1]!.x + 400).toBeLessThanOrEqual(1544);
  }
  expect(ops[1]!.x + 432).toBeLessThanOrEqual(layoutBox(ops[2]!)!.x);
  const before = structuredClone(ops);
  alignArabicRows(ops);
  expect(ops).toEqual(before);
});

it('does not silently turn an unfit measured comparison into separate rows', () => {
  const first = { op: 'equation' as const, id: 'left', latex: 'x+1=2', x: 60, y: 90 };
  const second = { op: 'table' as const, id: 'right', rows: [['قياس', '١']], x: 760, y: 90 };
  registerBoardMeasurement(first, { width: 900, height: 80 });
  registerBoardMeasurement(second, { width: 810, height: 120 });
  const episode = board('x');
  const ops = [first, second];
  episode.program.steps[0]!.ops = ops;
  const before = structuredClone(ops);
  alignArabicRows(ops);
  expect(ops).toEqual(before);
  expect(checkWhiteboardEpisode(episode).findings).toContainEqual(
    expect.objectContaining({ code: 'WHITEBOARD_LAYOUT_OVERLAP', severity: 'warning' }),
  );
});

it.each([
  { op: 'equation' as const, id: 'math', latex: 'x+1=2', x: 1450, y: 110 },
  { op: 'table' as const, id: 'table', rows: [['معطيات', '١']], x: 1450, y: 110 },
])('fits a measured $op below an image on first placement', (op) => {
  registerBoardMeasurement(op, { width: 500, height: 70 });
  alignArabicRows([figure, op]);
  expect(layoutBox(op)).toMatchObject({ x: 1044, y: 454, width: 500 });
  const before = structuredClone(op);
  alignArabicRows([figure, op]);
  expect(op).toEqual(before);
});

it.runIf(process.env.WHITEBOARD_RTL_BROWSER === '1')(
  'keeps live measured Arabic captions, equations and tables in authored pairs after prior ink',
  async () => {
    const episode = board('x');
    const cue = { sentenceId: 'voice', text: 'شرح' };
    episode.program.steps[0]!.ops = [
      { op: 'equation', id: 'line', x: 1500, y: 100, latex: 'x+12=35', cue },
      { op: 'write', id: 'note', x: 1320, y: 100, text: 'نطرح من الطرفين', anchor: 'middle', cue },
      { op: 'equation', id: 'result', x: 1500, y: 144, latex: 'x=23', cue },
      {
        op: 'table',
        id: 'table',
        x: 1320,
        y: 144,
        rows: [
          ['المتغير', 'القيمة'],
          ['س', '٢٣'],
        ],
        cue,
      },
      { op: 'refer', ids: ['line', 'result'] },
    ];
    const prev = board('x');
    prev.program.episodeId = 'previous';
    prev.program.steps[0]!.ops = [{ ...figure, y: 5000 }];
    const before = structuredClone(episode);
    const placed = await layoutEpisode(episode, [prev], false, 'initial');
    expect(episode).toEqual(before);
    const ignorePosition = (value: WhiteboardEpisodeContent) =>
      JSON.stringify(value, (key, v) => (key === 'x' || key === 'y' ? 0 : v));
    expect(ignorePosition(placed)).toEqual(ignorePosition(before));
    const ops = placed.program.steps[0]!.ops;
    const boxes = ops.flatMap((op) => ('id' in op ? [layoutBox(op)!] : []));
    expect(boxes[0]!.y).toBeGreaterThan(5380);
    for (const i of [0, 2]) {
      const right = boxes[i]!,
        left = boxes[i + 1]!;
      expect(right.y).toBe(left.y);
      expect(left.x).toBeGreaterThanOrEqual(56);
      expect(left.x + left.width + 32).toBeLessThanOrEqual(right.x);
      expect(right.x + right.width).toBeLessThanOrEqual(1544);
    }
    expect(boxes[2]!.x).toBe(boxes[0]!.x);
    expect((await checkMeasuredEpisode(structuredClone(placed), [prev])).findings).toEqual([]);
    expect(await layoutEpisode(placed, [prev], false, 'initial')).toEqual(placed);
    expect(await layoutEpisode(placed, [prev])).toEqual(placed);
  },
  30000,
);

function measuredMixedCaption() {
  const caption = mixedCaption();
  registerBoardMeasurement(caption, {
    width: 980,
    height: 104,
    spans: {
      start: { left: -850, right: 980 },
      end: { left: -980, right: 850 },
      middle: { left: -490, right: 490 },
    },
  });
  expect(layoutBox(caption)!.width).toBe(1830);
  return caption;
}

it('retries a measured mixed comparison with a narrower anchor before reporting overflow', () => {
  const caption = measuredMixedCaption();
  const equation = { op: 'equation' as const, id: 'left', x: 100, y: 90, latex: 'x+1=2' };
  registerBoardMeasurement(equation, { width: 200, height: 65 });
  const ops = [equation, caption];
  alignArabicRows(ops);
  expect(layoutBox(equation)).toEqual({ x: 100, y: 90, width: 200, height: 65 });
  expect(layoutBox(caption)).toEqual({ x: 564, y: 90, width: 980, height: 104 });
  const placed = structuredClone(ops);
  alignArabicRows(ops);
  expect(ops).toEqual(placed);

  const wide = { ...equation };
  registerBoardMeasurement(wide, { width: 600, height: 65 });
  const unfit = [wide, measuredMixedCaption()];
  const before = structuredClone(unfit);
  alignArabicRows(unfit);
  expect(unfit).toEqual(before);
});

it('fits opposite-direction lines after moving below a figure on the first pass', () => {
  const caption = measuredMixedCaption();
  alignArabicRows([figure, caption]);
  expect(layoutBox(caption)).toEqual({ x: 564, y: 454, width: 980, height: 104 });
  const placed = structuredClone(caption);
  alignArabicRows([figure, caption]);
  expect(caption).toEqual(placed);
});

it.runIf(process.env.WHITEBOARD_RTL_BROWSER === '1')(
  'places measured mixed prose below a figure without clipping either language on first layout',
  async () => {
    const episode = board('x');
    const caption = mixedCaption();
    episode.program.steps[0]!.ops = [figure, caption];
    const placed = await layoutEpisode(episode, []);
    const [image, label] = placed.program.steps[0]!.ops;
    expect(image).toEqual(figure);
    if (label?.op !== 'write') throw new Error('missing comparison');
    expect(label.cue).toEqual(caption.cue);
    expect(label.text).toBe(caption.text);
    const box = layoutBox(label)!;
    expect(box.y).toBeGreaterThan(figure.y + figure.h);
    expect(box.x).toBeGreaterThanOrEqual(56);
    expect(box.x + box.width).toBeCloseTo(1544);
    expect(await layoutEpisode(placed, [])).toEqual(placed);
  },
  30000,
);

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

// Only numerical geometry is from the five saved scenes. No lesson content.
it('fits the eight observed spans, retaining both already-visible RTL starts', () => {
  const cases = [
    [1480, 1009.41, 1950.59, 'middle'],
    [1450, 1049.55, 1450, 'start'],
    [1490, 1187.38, 1792.62, 'middle'],
    [1490, 1366.34, 1613.66, 'middle'],
    [1510, 1345.08, 1675.28, 'middle'],
    [1470, 1342.73, 1925.13, 'start'],
    [1470, 1002.53, 1470, 'start'],
    [1470, 1470, 2395.91, 'start'],
  ] as const;
  for (const [x, left, right, anchor] of cases) {
    const label = { op: 'write' as const, id: 'a', x, y: 120, text: 'قيمة', anchor };
    const span = { left: left - x, right: right - x };
    registerBoardMeasurement(label, {
      width: right - left,
      height: 48,
      spans: { start: span, middle: span, end: span },
    });
    expect(layoutBox(label)!.x).toBeCloseTo(left);
    alignArabicRows([label]);
    const placed = layoutBox(label)!;
    expect(placed.x + placed.width).toBeCloseTo(right <= 1600 ? right : 1544);
    if (right <= 1600) expect(label.x).toBe(x);
    const once = { ...label };
    alignArabicRows([label]);
    expect(label).toEqual(once);
  }
});

it('keeps a blocked label and grouped ink for teacher review without stopping the episode', () => {
  const episode = board('x');
  const dot = { op: 'ellipse' as const, id: 'point', cx: 1490, cy: 100, rx: 6, ry: 6 };
  const label = {
    op: 'write' as const,
    id: 'caption',
    anchor: 'middle' as const,
    x: 1490,
    y: 114,
    text: 'نقطة',
  };
  const grouped = { ...label, id: 'fixed', y: 230, groupId: 'wbg_1' as const };
  const blocked = { ...label, id: 'near', y: 380 };
  const obstacle = { op: 'rect' as const, id: 'left', x: 980, y: 380, w: 220, h: 60 };
  const ops = [dot, label, grouped, obstacle, blocked];
  episode.program.steps[0]!.ops = ops;
  for (const item of [label, grouped, blocked])
    registerBoardMeasurement(item, { width: 400, height: 52 });
  const before = structuredClone(ops);
  alignArabicRows(ops);
  expect(ops).toEqual(before);
  const checked = checkWhiteboardEpisode(episode);
  expect(checked.verdict).toBe('pass');
  expect(
    checked.findings.filter(
      (f) => f.code === 'WHITEBOARD_OUT_OF_BOUNDS' && f.severity === 'warning',
    ),
  ).toHaveLength(3);
});

it.runIf(process.env.WHITEBOARD_RTL_BROWSER === '1')(
  'wraps overflowing grouped prose alone on a row without changing narration, cues or drawings',
  async () => {
    const episode = board('x');
    const prefix = 'الخطوة الأولى\nلاحظ معايا\n';
    const note = {
      op: 'write' as const,
      id: 'note',
      groupId: graphGroup,
      text: prefix + 'نجمع الأعداد في كل صف عشان نعرف عدد المربعات في الشكل كله. '.repeat(3).trim(),
      x: 800,
      y: 540,
      size: 32,
      anchor: 'middle' as const,
      cue: { sentenceId: 'voice', text: 'شرح' },
    };
    const step = episode.program.steps[0]!;
    step.ops = [figure, note, { op: 'spotlight', target: note.id, cue: note.cue }];
    const before = structuredClone(episode);
    const placed = await layoutEpisode(episode, [], false, 'initial');
    const wrapped = placed.program.steps[0]!.ops[1]!;
    if (wrapped.op !== 'write') throw Error();
    expect(wrapped.text.startsWith(prefix)).toBe(true);
    expect(wrapped.text.split('\n').length).toBeGreaterThan(3);
    expect(wrapped.text.replaceAll('\n', ' ')).toBe(note.text.replaceAll('\n', ' '));
    expect(episode).toEqual(before);
    before.program.steps[0]!.ops[1] = { ...note, text: wrapped.text };
    expect(placed).toEqual(before);
    const box = layoutBox(wrapped)!;
    expect(box.x).toBeGreaterThanOrEqual(56);
    expect(box.x + box.width).toBeLessThanOrEqual(1544);
    const replay = structuredClone(placed);
    const result = await checkMeasuredEpisode(replay, []);
    expect(result.findings.filter((f) => f.code === 'WHITEBOARD_OUT_OF_BOUNDS')).toEqual([]);
    expect(boardMeasurement(replay.program.steps[0]!.ops[1] as typeof note)).toEqual(
      boardMeasurement(wrapped),
    );
    expect(await layoutEpisode(placed, [], false, 'initial')).toEqual(placed);
    expect(await layoutEpisode(episode, [])).toEqual(episode);
  },
  30000,
);

it.runIf(process.env.WHITEBOARD_RTL_BROWSER === '1')(
  'retains grouped prose and warnings for shared groups, occupied rows and unbreakable words',
  async () => {
    const episode = board('x');
    const note = {
      op: 'write' as const,
      id: 'shared',
      groupId: graphGroup,
      text: 'نقارن بين الأعداد في كل صف من الصفوف. '.repeat(6).trim(),
      x: 800,
      y: 540,
      size: 32,
      anchor: 'middle' as const,
    };
    episode.program.steps[0]!.ops = [
      { ...figure, groupId: graphGroup },
      note,
      { ...note, id: 'blocked', groupId: 'wbg_8', y: 900 },
      { ...figure, id: 'lower', y: 970 },
      { ...note, id: 'word', groupId: 'wbg_9', y: 1500, text: 'كلمة ' + 'ع'.repeat(180) },
    ];
    const placed = await layoutEpisode(episode, [], false, 'initial');
    expect(placed).toEqual(episode);
    expect(
      (await checkMeasuredEpisode(placed, [])).findings
        .filter((f) => f.code === 'WHITEBOARD_OUT_OF_BOUNDS' && f.severity === 'warning')
        .flatMap((f) => f.objectIds),
    ).toEqual(['shared', 'blocked', 'word']);
  },
  30000,
);

it.runIf(process.env.WHITEBOARD_RTL_BROWSER === '1')(
  'uses SVG direction for each saved line and reflows only the overflowing standalone frame',
  async () => {
    const episode = board('x');
    const text = 'هذا شرح للخطوات الأولى في المثال مع توضيح الفكرة';
    const frame = { op: 'rect' as const, id: 'frame', x: 820, y: 1900, w: 680, h: 180 };
    const caption = {
      op: 'write' as const,
      id: 'caption',
      text,
      x: 1480,
      y: 1940,
      size: 38,
      anchor: 'middle' as const,
    };
    const rtl = {
      op: 'write' as const,
      id: 'rtl',
      text: 'القيمةالتجريبية',
      x: 1450,
      y: 2200,
      size: 38,
      anchor: 'start' as const,
    };
    const mixed = { ...rtl, id: 'mixed', text: 'القيمة\nABC123456789 قيمة', y: 2350 };
    const end = { ...rtl, id: 'end', x: 80, y: 2550, anchor: 'end' as const };
    episode.program.steps[0]!.ops = [frame, caption, rtl, mixed, end];
    const before = JSON.stringify(episode);
    const original = await checkMeasuredEpisode(episode, []);
    expect(
      original.findings
        .filter((f) => f.code === 'WHITEBOARD_OUT_OF_BOUNDS')
        .map((f) => f.objectIds),
    ).toEqual([['caption'], ['mixed']]);
    expect(layoutBox(rtl)!.x).toBeLessThan(1300);
    expect(layoutBox(mixed)!.x).toBeLessThan(mixed.x);
    expect(layoutBox(end)!.x).toBeCloseTo(80, 0);
    const placed = await layoutEpisode(episode, []);
    expect(JSON.stringify(episode)).toBe(before);
    const ops = placed.program.steps[0]!.ops;
    const wrapped = ops[1]!;
    if (wrapped.op !== 'write') throw Error();
    expect(wrapped.text).toContain('\n');
    expect(wrapped.text.replaceAll('\n', ' ')).toBe(text);
    const box = layoutBox(wrapped)!;
    expect(box.x).toBeGreaterThanOrEqual(frame.x + 31);
    expect(box.x + box.width).toBeCloseTo(1468, 0);
    expect(box.y + box.height).toBeLessThanOrEqual(frame.y + frame.h);
    expect(ops[2]).toEqual(rtl);
    expect(ops[4]).toEqual(end);
    expect((await checkMeasuredEpisode(structuredClone(placed), [])).findings).toEqual([]);
    expect(await layoutEpisode(placed, [])).toEqual(placed);
  },
  30000,
);
