import { describe, it, expect, vi } from 'vitest';
import sharp from 'sharp';
import {
  type WhiteboardOp,
  type WhiteboardEpisodeContent,
  type WhiteboardProgramStep,
  whiteboardProgramAt,
  isWhiteboardEpisodeContent,
} from '@openmaic/dsl';
import { boardLayoutFrom } from '@/lib/server/teaching-package/whiteboard-episode/board-view';
import { improveMathBoard } from '@/lib/server/teaching-package/whiteboard-episode/math-board-continuity';
import {
  focusMathLasers,
  focusSplitAngle,
} from '@/lib/server/teaching-package/whiteboard-episode/math-board-focus';
import { diagramTouchesEdge } from '@/lib/server/teaching-package/whiteboard-episode/diagram-edge';
import { separateMathDecision } from '@/lib/server/teaching-package/whiteboard-episode/math-decision-pause';
import { episodeActions } from '@/lib/server/teaching-package/whiteboard-episode/questions';
import { checkMeasuredEpisode } from '@/lib/server/teaching-package/whiteboard-episode/measured-layout';
vi.mock('@/lib/server/teaching-package/whiteboard-episode/measured-layout', () => ({
  checkMeasuredEpisode: vi.fn(async () => ({ verdict: 'pass', findings: [] })),
}));
const cue = (sentenceId: string, text = 'look') => ({ sentenceId, text, occurrence: 1 });
const photo = (id: string, y = 110): Extract<WhiteboardOp, { op: 'image' }> => ({
  op: 'image',
  id,
  alt: 'diagram',
  src: '/api/classroom-media/sample/media/' + id + '.png',
  x: 80,
  y,
  w: 360,
  h: 270,
  cue: cue(id),
});
function step(id: string, ops: WhiteboardOp[], text = 'look here'): WhiteboardProgramStep {
  return { id, title: id, say: text, sentences: [{ id, text }], ops };
}
function lesson(...steps: WhiteboardProgramStep[]): WhiteboardEpisodeContent {
  return {
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: {
      episodeId: 'angles',
      title: 'Geometry',
      lang: 'en',
      guidedBoard: true,
      penGestures: true,
      boardView: {
        v: 1,
        width: 1600,
        height: 900,
        tones: [],
        opens: [{ step: steps[0]!.id }],
        tops: [0],
        bottom: 1490,
      },
      steps,
    },
  };
}
const draw = (id: string, s: string, x: number, y: number, text: string): WhiteboardOp => ({
  op: 'write',
  text,
  x,
  y,
  id,
  cue: cue(s),
  size: 36,
  anchor: 'middle',
});
const eq = (id: string, s: string, y: number): WhiteboardOp => ({
  op: 'equation',
  latex: 'y=3',
  id,
  x: 925,
  y,
  size: 36,
  anchor: 'middle',
  cue: cue(s),
});
const laser = (id: string, s: string, text = 'look'): Extract<WhiteboardOp, { op: 'laser' }> => ({
  op: 'laser',
  target: id,
  part: { id },
  cue: cue(s, text),
});

describe('new math boards', () => {
  it('keeps a missing reason blank instead of shifting the next one up', async () => {
    const c = lesson(
      step('rows', [
        draw('head', 'rows', 900, 640, 'Statements'),
        draw('why', 'rows', 280, 640, 'Reasons'),
        eq('one', 'rows', 750),
        draw('whyOne', 'rows', 200, 750, 'Given'),
        eq('two', 'rows', 860),
        eq('three', 'rows', 970),
        draw('whyThree', 'rows', 210, 860, 'Substitution'),
      ]),
    );
    expect(isWhiteboardEpisodeContent(c)).toBe(true);
    const result = await improveMathBoard(c, []);
    const ops = result!.content.program.steps[0]!.ops;
    expect(ops[6]).toMatchObject({ y: (ops[5] as { y: number }).y });
    expect(ops[6]).not.toMatchObject({ y: (ops[4] as { y: number }).y });
    expect(c.program.steps[0]!.ops[6]).toMatchObject({ y: 860 });
  });
  it('keeps a comparison together without introducing a new source', async () => {
    const c = lesson(
      step('pink', [photo('pink')]),
      step('green', [photo('green', 490)]),
      step('ask', [{ op: 'refer', ids: ['pink', 'green'], cue: cue('ask') }]),
      step('solve', [eq('answer', 'solve', 1020)]),
    );
    const review = await improveMathBoard(c, []);
    const pair = review!.content.program.steps[2]!.ops;
    expect(pair.map((o) => o.op)).toEqual(['image', 'image', 'refer']);
    expect(pair[0]).toMatchObject({ src: photo('pink').src });
    expect(pair[1]).toMatchObject({ src: photo('green').src });
    expect(c.program.steps[2]!.ops).toHaveLength(1);
  });
  it('does not reuse a preceding picture unless it is also authorized here', async () => {
    const before = lesson(step('triangle', [photo('triangle')]));
    const after = lesson(
      step('algebra', [
        { op: 'refer', ids: ['triangle'], cue: cue('algebra') },
        laser('triangle', 'algebra'),
        eq('line', 'algebra', 1010),
      ]),
    );
    const closed = await improveMathBoard(after, [before]);
    expect(closed!.content.program.steps[0]!.ops[0]!.op).toBe('refer');
    const open = await improveMathBoard(after, [before], new Set([photo('triangle').src]));
    const ops = open!.content.program.steps[0]!.ops;
    expect(ops[0]).toMatchObject({ op: 'image', src: photo('triangle').src });
    expect(ops[1]).toMatchObject({ op: 'refer', ids: ['triangle-recap-angles'] });
    expect(ops[2]).toMatchObject({ op: 'mark', target: { id: 'triangle-recap-angles' } });
  });
  it('introduces the recap before a temporary box that leads its pointer', async () => {
    const board = lesson(
      step('shape', [photo('shape')]),
      step('solution', [
        {
          op: 'mark',
          style: 'box',
          id: 'box',
          persistence: 'temporary',
          target: { id: 'shape' },
          cue: cue('solution'),
        },
        laser('shape', 'solution'),
        eq('answer', 'solution', 1010),
      ]),
    );
    const result = await improveMathBoard(board, []);
    const [picture, box, pointer] = result!.content.program.steps[1]!.ops;
    expect(picture).toMatchObject({ op: 'image', id: 'shape-recap-angles' });
    for (const op of [box, pointer])
      expect(op).toMatchObject({ op: 'mark', target: { id: 'shape-recap-angles' } });
  });
  it('uses the original layout and a teacher warning if measurement rejects the change', async () => {
    const c = lesson(step('circle', [photo('circle'), laser('circle', 'circle')]));
    vi.mocked(checkMeasuredEpisode).mockResolvedValueOnce({
      verdict: 'fail',
      findings: [],
    } as Awaited<ReturnType<typeof checkMeasuredEpisode>>);
    const review = await improveMathBoard(c, []);
    expect(review!.content).toBe(c);
    expect(review!.warnings.has('WB_REVIEW_BOARD_LAYOUT')).toBe(true);
  });
  it('selects a unique reviewed angle in crop coordinates', () => {
    const image = { ...photo('pink'), crop: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 } };
    const l = laser('pink', 'pink', 'الزاوية');
    const p = lesson(step('pink', [image, l], 'انظر إلى الزاوية ٧')).program;
    focusMathLasers(p, {
      imageRegions: [
        { assetRef: image.src, region: 'angle-7', area: { x: 0.5, y: 0.5, w: 0.1, h: 0.1 } },
      ],
    });
    expect(l.part?.area).toMatchObject({ x: 0.5, y: 0.5, w: 0.2, h: 0.2 });
  });
  it('retains approved horizontal and vertical regions on repeated default-first cues', () => {
    const image = photo('axes');
    const horizontal = laser('axes', 'axes', 'horizontal axis');
    const vertical = laser('axes', 'vertical', 'vertical axis');
    delete horizontal.cue.occurrence;
    delete vertical.cue.occurrence;
    const p = lesson(
      step('axes', [image, horizontal], 'horizontal axis, horizontal axis'),
      step('vertical', [vertical], 'vertical axis, vertical axis'),
    ).program;
    focusMathLasers(p, {
      imageRegions: [
        { assetRef: image.src, region: 'horizontal', area: { x: 0, y: 0.4, w: 1, h: 0.1 } },
        { assetRef: image.src, region: 'vertical', area: { x: 0.4, y: 0, w: 0.1, h: 1 } },
      ],
    });
    expect(horizontal.part?.region).toBe('horizontal');
    expect(vertical.part?.region).toBe('vertical');
  });

  it('does not fabricate or import a region from a different picture', () => {
    const l = laser('a', 'a', 'angle');
    const p = lesson(step('a', [photo('a'), l], 'angle 7')).program;
    focusMathLasers(p, {
      imageRegions: [
        { assetRef: photo('b').src, region: 'angle-7', area: { x: 0.2, y: 0.2, w: 0.1, h: 0.1 } },
      ],
    });
    expect(l.part?.area).toBeUndefined();
  });
  it('flags ink cut off at the source edge and ignores unrelated assets', async () => {
    const data = Buffer.alloc(80 * 80, 255);
    for (let i = 60; i < 80; i++) data.fill(0, i * 80 + 33, i * 80 + 37);
    const png = await sharp(data, { raw: { width: 80, height: 80, channels: 1 } })
      .png()
      .toBuffer();
    const src = 'data:image/png;base64,' + png.toString('base64');
    const p = lesson(step('a', [photo('a')])).program;
    expect(await diagramTouchesEdge(p, [{ id: photo('a').src, src }])).toBe(true);
    expect(await diagramTouchesEdge(p, [{ id: photo('b').src, src }])).toBe(false);
  });
  it('warns about a coloured stroke or a divider that the crop cuts, not a tip, frame or photo', async () => {
    const p = lesson(step('a', [photo('a')])).program;
    const drawn = async (shape: string) => {
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="140">';
      const png = await sharp(
        Buffer.from(svg + '<rect width="200" height="140" fill="#f4fbff"/>' + shape + '</svg>'),
      )
        .png()
        .toBuffer();
      const src = 'data:image/png;base64,' + png.toString('base64');
      return diagramTouchesEdge(p, [{ id: photo('a').src, src }]);
    };
    const ray = 'stroke="#0070c0" stroke-width="4"';
    expect(await drawn(`<path d="M100 60L160 160" ${ray}/>`)).toBe(true);
    expect(await drawn('<path d="M0 1H200" stroke="#444" stroke-width="2"/>')).toBe(true);
    expect(
      await drawn(`<path d="M20 70H186" ${ray}/><path d="M184 62L200 70L184 78Z" fill="#0070c0"/>`),
    ).toBe(false);
    expect(
      await drawn(
        '<rect x="1" y="1" width="198" height="138" fill="none" stroke="#444" stroke-width="2"/>',
      ),
    ).toBe(false);
    expect(await drawn('<rect y="70" width="200" height="70" fill="#7ab648"/>')).toBe(false);
  });
  it('identifies the shared ray geometrically despite unordered members', () => {
    const ray = (id: string, x2: number, y2: number): WhiteboardOp => ({
      op: 'line',
      id,
      x1: 200,
      y1: 500,
      x2,
      y2,
      cue: cue('fan'),
    });
    const l = laser('rays', 'fan', 'shared ray');
    l.part!.members = ['lower', 'middle', 'upper'];
    const p = lesson(
      step(
        'fan',
        [ray('upper', 200, 150), ray('middle', 400, 300), ray('lower', 500, 500), l],
        'look at the shared ray',
      ),
    ).program;
    expect(focusSplitAngle(p)).toBe(true);
    expect(l.target).toBe('middle');
  });
  function decision(text: string) {
    const a = eq('first', 'choice', 150),
      b = eq('second', 'choice', 270);
    a.cue = cue('prior');
    b.cue = cue('choice', 'No');
    const row = step('choice', [a, b], text);
    row.sentences.unshift({ id: 'prior', text: 'look here.' });
    row.say = 'look here. ' + text;
    return { content: lesson(row), scientificIssueReports: [] };
  }
  it('uses a standard five-second hold before the answer with no change to spoken text', () => {
    const original = decision('Do we add the lengths? No, divide.');
    const split = separateMathDecision(original, 'scene');
    const actions = episodeActions('scene', split);
    expect(actions.map((a) => a.type)).toEqual(['speech', 'pause', 'speech']);
    expect(actions[1]).toMatchObject({ purpose: 'thinking', durationMs: 5000 });
    expect(actions[2]).toMatchObject({ text: 'No, divide.' });
    expect(split.content.program.steps[0]!.ops).toHaveLength(1);
    expect(split.content.program.steps.map((s) => s.say).join(' ')).toBe(
      original.content.program.steps[0]!.say,
    );
    expect(separateMathDecision(split, 'scene')).toBe(split);
  });
  it('keeps a rhetorical question intact', () => {
    const original = decision('look. Ready? No, wait.');
    expect(separateMathDecision(original, 'scene')).toBe(original);
  });
});

describe('existing geometry and reviewed image features', () => {
  function fan(text: string, cueText: string, straight = false) {
    const lines = [
      ['outer1', 200, 500],
      ['inner', 300, 250],
      ['outer2', straight ? 600 : 400, straight ? 500 : 200],
    ].map(([id, x2, y2]) => ({
      op: 'line' as const,
      id: String(id),
      cue: cue('fan', text.split(' ')[0]),
      x1: 400,
      y1: 500,
      x2: Number(x2),
      y2: Number(y2),
    }));
    const l = laser('rays', 'fan', cueText);
    l.part!.members = ['inner', 'outer1', 'outer2'];
    return lesson(step('fan', [...lines, l], text)).program;
  }

  it.each([false, true])(
    'traces only verified outer rays of a split angle (straight %s)',
    (straight) => {
      const p = fan('شوف الضلعين غير المشتركين', 'الضلعين', straight);
      expect(focusSplitAngle(p)).toBe(true);
      expect(p.steps[0]!.ops[3]).toMatchObject({
        op: 'mark',
        persistence: 'temporary',
        style: 'trace',
        target: { members: ['outer1', 'outer2'] },
      });
      expect(
        isWhiteboardEpisodeContent({ type: 'whiteboard-episode', formatVersion: 1, program: p }),
      ).toBe(true);
    },
  );

  it('does not trace coincident rays or a future feature named later in the sentence', () => {
    const p = fan('شوف الضلعين الخارجيين', 'الضلعين');
    Object.assign(p.steps[0]!.ops[1]!, { x2: 200, y2: 500 });
    expect(focusSplitAngle(p)).toBe(false);
    expect(focusSplitAngle(fan('هنا الزاوية، وبعدها الضلعين الخارجيين', 'هنا'))).toBe(false);
  });

  it('selects the named vertex only when its label and geometric point agree', () => {
    const p = fan('بي رأس الزاوية', 'بي');
    const step = p.steps[0]!;
    const l = step.ops[3]!;
    if (l.op !== 'laser') throw new Error('missing test laser');
    l.part!.members!.push('point', 'label');
    step.ops.splice(
      3,
      0,
      { op: 'ellipse', id: 'point', cx: 400, cy: 500, rx: 4, ry: 4, cue: cue('fan') },
      draw('label', 'fan', 390, 490, 'A'),
    );
    expect(focusSplitAngle(p)).toBe(false);
    Object.assign(step.ops[4]!, { text: 'B' });
    expect(focusSplitAngle(p)).toBe(true);
    expect(l).toMatchObject({ target: 'point', part: { id: 'point' } });
  });

  it('requires a unique in-crop approved feature named at the spoken cue', () => {
    const image = photo('diagram');
    const area = { x: 0.6, y: 0.4, w: 0.1, h: 0.1 };
    const region = { assetRef: image.src, area, region: 'non-shared-sides' };
    const check = (text: string, word: string, imageRegions = [region]) => {
      const l = laser(image.id, 'diagram', word);
      focusMathLasers(lesson(step('diagram', [image, l], text)).program, { imageRegions });
      return l.part!.area;
    };
    expect(check('بص على الضلعين غير المشتركين', 'الضلعين')).toEqual(area);
    expect(check('الضلعان غير المشتركين', 'الضلعان', [region, region])).toBeUndefined();
    expect(check('هنا والضلعان غير المشتركين', 'هنا')).toBeUndefined();
    image.crop = { x: 0, y: 0, w: 0.4, h: 1 };
    expect(check('الضلعان غير المشتركين', 'الضلعان')).toBeUndefined();
  });
});

describe('linked equation restatements', () => {
  function recap() {
    const before = lesson(step('source', [eq('alpha', 'source', 90), eq('beta', 'source', 190)]));
    before.program.episodeId = 'previous';
    const ids = ['alpha', 'beta'];
    const board = lesson(
      step('opening', [
        { op: 'refer', ids, cue: cue('opening') },
        draw('title', 'opening', 800, 1600, 'Compare'),
        eq('first', 'opening', 1700),
        eq('second', 'opening', 1800),
      ]),
    );
    board.program.boardLinks = {
      v: 1,
      links: ['first', 'second'].map((id, i) => ({
        id,
        version: 1,
        sources: [{ target: { id: ids[i]! }, versions: [0] }],
      })),
    };
    return { before, board };
  }
  it('drops only the simultaneous group preview of exact live copies and keeps line links', async () => {
    const { before, board } = recap();
    const result = (await improveMathBoard(board, [before]))!.content;
    expect(result.program.steps[0]!.ops).toEqual(board.program.steps[0]!.ops.slice(1));
    expect(result.program.steps[0]!.sentences).toEqual(board.program.steps[0]!.sentences);
    expect(result.program.boardLinks).toEqual(board.program.boardLinks);
    expect(board.program.steps[0]!.ops[0]!.op).toBe('refer');
    expect((await improveMathBoard(result, [before]))!.content).toEqual(result);
  });
  it.each(['different', 'partial', 'version', 'earlier', 'unavailable', 'selected'])(
    'preserves a %s reference',
    async (kind) => {
      const { before, board } = recap();
      const ops = board.program.steps[0]!.ops;
      const source = board.program.boardLinks!.links[1]!.sources[0]!;
      if (kind === 'different') Object.assign(ops[3]!, { latex: 'y=-3' });
      if (kind === 'partial') ops.pop();
      if (kind === 'version') source.versions[0] = 1;
      if (kind === 'earlier') ops[1]!.cue!.text = 'here';
      if (kind === 'selected') source.target.math = '3';
      const result = await improveMathBoard(board, kind === 'unavailable' ? [] : [before]);
      expect(result!.content).toBe(board);
    },
  );
});

it('repeats only the previously linked figure at the solution cue across widths', async () => {
  const c = lesson(
    step('shape', [photo('shape')]),
    step('plan', [
      {
        op: 'mark',
        style: 'box',
        id: 'box',
        persistence: 'temporary',
        target: { id: 'shape' },
        cue: cue('plan'),
      },
      { ...draw('planLine', 'plan', 600, 820, 'Plan'), groupId: 'wbg_1001' } as WhiteboardOp,
    ]),
    step('work', [
      { ...eq('answer', 'work', 1010), groupId: 'wbg_1001' } as WhiteboardOp,
      { op: 'spotlight', target: 'shape', cue: cue('work') },
    ]),
  );
  const program = c.program;
  program.boardRevision = 2;
  program.boardLinks = {
    v: 1,
    links: [{ id: 'planLine', version: 1, sources: [{ target: { id: 'shape' }, versions: [1] }] }],
  };
  program.boardLayouts = [
    [1100, 1180],
    [760, 920],
  ].map(
    ([width, height]) =>
      boardLayoutFrom(program, program, {
        width: width!,
        height: height!,
        tops: [0],
        opens: [{ step: 'shape' }],
        bottom: 1490,
      })!,
  );
  expect(isWhiteboardEpisodeContent(c)).toBe(true);
  const before = structuredClone(c);
  const result = await improveMathBoard(c, []);
  const [copy, work] = result!.content.program.steps[2]!.ops;
  expect(copy).toMatchObject({ op: 'image', src: photo('shape').src, cue: cue('work') });
  expect(work).toMatchObject({ id: 'answer', cue: cue('work') });
  for (const width of [1600, 1100, 760]) {
    const at = whiteboardProgramAt(result!.content.program, width);
    expect(at.steps[2]!.ops.map((op) => op.op)).toEqual(['image', 'equation', 'spotlight']);
    expect(at.steps[2]!.ops[2]).toMatchObject({ target: 'shape-recap-angles' });
    expect(at.boardView!.bottom!).toBeLessThanOrEqual(
      at.boardView!.tops.at(-1)! + at.boardView!.height,
    );
  }
  expect(c).toEqual(before);
  // Fresh authoring still has the pointer, while a measured draft has its box.
  const raw = structuredClone(c);
  raw.program.steps[1]!.ops[0] = laser('shape', 'plan');
  expect(isWhiteboardEpisodeContent(raw)).toBe(true);
  const firstPass = (await improveMathBoard(raw, []))!.content;
  for (const width of [1600, 1100, 760]) {
    expect(whiteboardProgramAt(firstPass.program, width).steps[2]).toEqual(
      whiteboardProgramAt(result!.content.program, width).steps[2],
    );
  }
  expect((await improveMathBoard(firstPass, []))!.content).toEqual(firstPass);
  delete program.boardLinks;
  expect((await improveMathBoard(c, []))!.content.program.steps[2]!.ops).toEqual(
    c.program.steps[2]!.ops,
  );
});
