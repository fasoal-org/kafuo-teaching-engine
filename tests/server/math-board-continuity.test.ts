import { describe, it, expect, vi } from 'vitest';
import sharp from 'sharp';
import {
  type WhiteboardOp,
  type WhiteboardEpisodeContent,
  type WhiteboardProgramStep,
  isWhiteboardEpisodeContent,
} from '@openmaic/dsl';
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
