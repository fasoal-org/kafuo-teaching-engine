import { expect, it, vi } from 'vitest';
import type { WhiteboardEpisodeContent } from '@openmaic/dsl';
import {
  allowConceptMedia,
  linkRestoredConcepts,
  restoreConceptDiagrams,
} from '@/lib/server/teaching-package/whiteboard-episode/concept-diagrams';
import { checkMeasuredEpisode } from '@/lib/server/teaching-package/whiteboard-episode/measured-layout';

vi.mock('@/lib/server/teaching-package/whiteboard-episode/measured-layout', () => ({
  checkMeasuredEpisode: vi.fn(async () => ({ verdict: 'pass' })),
}));

const sha = 'c'.repeat(64);
const d = {
  purpose: 'angles' as const,
  labels: ['1', '2'],
  unitId: 'u',
  blockId: 'b',
  page: 2,
  sha256: sha,
  imageId: 'src-8',
};
const assets = [
  {
    id: d.imageId,
    sha256: sha,
    sourceContentUnitIds: ['u'],
    sourceBlockIds: ['b'],
    pageNumber: 2,
    servingPath: '/api/classroom-media/stage/media/src_8_cccccccc.png',
    width: 520,
    height: 320,
  },
] as unknown as Parameters<typeof restoreConceptDiagrams>[2];
function board(width: number) {
  const step = (id: string, text: string, y: number) => ({
    id,
    sentences: [{ id, text }],
    ops: [
      {
        op: 'write',
        id: 'title-' + id,
        x: 130,
        y,
        text,
        size: 36,
        cue: { sentenceId: id, text },
      },
    ],
  });
  return {
    type: 'whiteboard-episode',
    program: {
      episodeId: 'e',
      guidedBoard: true,
      steps: [step('intro', 'عنوان', 90), step('pair', 'الزاويتان ∠1 و ∠2', 280)],
      boardView: {
        v: 1,
        tones: [],
        width,
        height: 900,
        tops: [0],
        opens: [{ step: 'intro', sentence: 'intro' }],
        bottom: 390,
      },
    },
  } as unknown as WhiteboardEpisodeContent;
}
it.each([760, 1100, 1600])(
  'reserves space at the active sentence without moving earlier ink at width %i',
  async (width) => {
    const original = board(width);
    const { content, issue } = await restoreConceptDiagrams(original, [d], assets, []);
    expect(issue).toBeUndefined();
    expect(content.program.steps[0]).toEqual(original.program.steps[0]);
    expect(original.program.steps[1]!.ops).toHaveLength(1);
    const [pic, line] = content.program.steps[1]!.ops;
    if (pic?.op !== 'image' || line?.op !== 'write')
      throw new Error('missing book diagram or line');
    expect(pic.cue).toEqual(line.cue);
    expect(pic.x + pic.w).toBeLessThan(width);
    expect(pic.y + pic.h).toBeLessThan(line.y);
    expect((await restoreConceptDiagrams(content, [d], assets, [])).content).toBe(content);
  },
);
it('keeps the validated board and requests review for ambiguous, unapproved or unsafe placements', async () => {
  const original = board(1600);
  for (const rows of [
    [d, d],
    [d, { ...d, labels: ['2', '1'], imageId: 'src-9' }],
    [{ ...d, imageId: undefined }],
    [{ ...d, sha256: 'b'.repeat(64) }],
    [{ ...d, labels: ['1', '3'] }],
  ]) {
    const r = await restoreConceptDiagrams(original, rows, assets, []);
    expect(r.content).toBe(original);
    expect(r.issue?.code).toBe('WB_CONCEPT_DIAGRAM_REVIEW');
  }
  vi.mocked(checkMeasuredEpisode).mockRejectedValueOnce(new Error('layout unsafe'));
  const blocked = await restoreConceptDiagrams(original, [d], assets, []);
  expect(blocked.content).toBe(original);
  expect(blocked.issue).toBeDefined();
});

it('reserves the band above a frame but reveals its image at the example cue', async () => {
  const first = board(1600);
  const row = first.program.steps[1]!;
  row.sentences.unshift({ id: 'before', text: 'قبل' });
  row.ops.unshift({
    op: 'rect',
    id: 'frame',
    x: 100,
    y: 210,
    w: 700,
    h: 160,
    cue: { sentenceId: 'before', text: 'قبل', occurrence: 1 },
  });
  const result = await restoreConceptDiagrams(first, [d], assets, []);
  expect(result.issue).toBeUndefined();
  const [frame, image, caption] = result.content.program.steps[1]!.ops;
  expect(image?.op).toBe('image');
  expect(image?.cue).toEqual(caption?.cue);
  if (image?.op === 'image' && frame?.op === 'rect')
    expect(image.y + image.h).toBeLessThan(frame.y);
  expect(first.program.steps[1]!.ops).toHaveLength(2);
});

it('recalls only the verified live panel for a full spoken label set', async () => {
  const saved = await restoreConceptDiagrams(board(1600), [d], assets, []);
  const second = board(1600);
  const row = second.program.steps[1]!;
  row.sentences[0]!.text = 'الزاويتان واحد واثنين';
  Object.assign(row.ops[0]!, {
    text: 'مقارنة',
    cue: { sentenceId: 'pair', text: 'واحد', occurrence: 1 },
  });
  const out = await restoreConceptDiagrams(second, [d], assets, [saved.content]);
  expect(out.issue).toBeUndefined();
  expect(out.content.program.steps[1]!.ops.some((o) => o.op === 'refer')).toBe(true);
  for (const text of ['الزاويتان واحد وثلاثة', 'الزاويتان واحد واثنين وثلاثة', 'النظرية 1.2']) {
    row.sentences[0]!.text = text;
    expect(
      (await restoreConceptDiagrams(second, [d], assets, [saved.content])).issue,
    ).toBeDefined();
  }
});

it('places a protractor only at the matching named angle', async () => {
  const original = board(1100);
  const op = original.program.steps[1]!.ops[0]!;
  if (op.op !== 'write') throw new Error('fixture');
  op.text = 'المنقلة وقياس ∠ABC';
  const protractor = {
    ...d,
    purpose: 'protractor' as const,
    labels: [],
    angleName: 'ABC',
  };
  const placed = await restoreConceptDiagrams(original, [protractor], assets, []);
  expect(placed.content.program.steps[1]!.ops[0]?.op).toBe('image');
  op.text = 'المنقلة وقياس ∠DEF';
  expect((await restoreConceptDiagrams(original, [protractor], assets, [])).issue).toBeDefined();
});

it.each(['math-board-36', 'math-board-37', 'math-board-38', 'math-board-39'])(
  'protects assessed and learner holds on %s',
  (profile) => {
    const timed = new Map([
      ['turn', { type: 'pause', purpose: 'thinking', resume: 'auto', durationMs: 5000 }],
    ]);
    expect(allowConceptMedia(profile, undefined, timed)).toBe(true);
    expect(allowConceptMedia('math-board-35', undefined, timed)).toBe(false);
    expect(allowConceptMedia(profile, {}, timed)).toBe(false);
    expect(allowConceptMedia(profile, undefined, new Map([['a', { type: 'activity' }]]))).toBe(
      false,
    );
    expect(
      allowConceptMedia(profile, undefined, new Map([['a', { type: 'pause', resume: 'learner' }]])),
    ).toBe(false);
  },
);
it.each([
  ['الزوايا ١ و٢ و٣ و٤', true],
  ['الزوايا ١ و٢ و٣ و٤ و٥', false],
  ['نظرية 1.2', false],
])('matches only a complete printed panel %s', async (text, ok) => {
  const b = board(1100);
  Object.assign(b.program.steps[1]!.ops[0]!, { text });
  const r = await restoreConceptDiagrams(b, [{ ...d, labels: ['1', '2', '3', '4'] }], assets, []);
  expect(!r.issue).toBe(ok);
});

it('persists only the exact restored source and keeps planned figures on resume', async () => {
  const outline = {
    type: 'whiteboard-episode',
    teachingRole: 'explanation',
    sourceFigureIds: ['src-2'],
    sourceContentUnitIds: ['u'],
  } as Parameters<typeof linkRestoredConcepts>[0];
  const original = board(1600);
  const { content } = await restoreConceptDiagrams(original, [d], assets, []);
  const linked = linkRestoredConcepts(outline, content, [d], assets);
  expect(linked.sourceFigureIds).toEqual(['src-2', 'src-8']);
  expect(linkRestoredConcepts(linked, content, [d], assets)).toBe(linked);
  expect(linkRestoredConcepts(outline, original, [d], assets)).toBe(outline);
  expect(linkRestoredConcepts(outline, content, [{ ...d, sha256: '0'.repeat(64) }], assets)).toBe(
    outline,
  );
  expect(linkRestoredConcepts(outline, content, [d], [...assets, ...assets])).toBe(outline);
  expect(linkRestoredConcepts(outline, content, [{ ...d, blockId: 'other' }], assets)).toBe(
    outline,
  );
  expect(linkRestoredConcepts(outline, content, [{ ...d, unitId: 'other' }], assets)).toBe(outline);
});

it('places a protractor for a uniquely named angle in the same step on a separate row', async () => {
  const original = board(1600);
  const row = original.program.steps[1]!;
  const op = row.ops[0]!;
  if (op.op !== 'write') throw new Error('fixture');
  op.text = '∠ABC';
  row.ops.push({ ...op, id: 'read', text: 'صفر المنقلة', y: 400 });
  original.program.boardView!.bottom = 520;
  const item = { ...d, purpose: 'protractor' as const, labels: [], angleName: 'ABC' };
  expect((await restoreConceptDiagrams(original, [item], assets, [])).issue).toBeUndefined();
  op.text = '∠ABC و ∠DEF';
  expect((await restoreConceptDiagrams(original, [item], assets, [])).issue).toBeDefined();
});

it('shows the authorized instrument with the initial angle, keeping earlier parallel prose fixed', async () => {
  const p = board(1600);
  const first = p.program.steps[0]!;
  const a = first.ops[0]!;
  if (a.op !== 'write') throw Error('fixture');
  a.text = '∠ABC';
  first.ops.push({ ...a, id: 'zero', text: 'صفر المنقلة', y: 150 });
  const answer = p.program.steps[1]!.ops[0]!;
  if (answer.op !== 'write') throw Error('fixture');
  answer.text = 'المنقلة وقياس ∠ABC';
  const head = {
    ...first,
    id: 'title',
    sentences: [{ id: 'title', text: 'definition' }],
    ops: [
      {
        ...a,
        id: 'title',
        text: 'definition',
        x: 1050,
        cue: { sentenceId: 'title', text: 'definition', occurrence: 1 },
      },
    ],
  };
  p.program.steps.unshift(head);
  p.program.boardView!.opens = [{ step: 'title', sentence: 'title' }];
  const item = { ...d, purpose: 'protractor' as const, labels: [], angleName: 'ABC' };
  const { content } = await restoreConceptDiagrams(p, [item], assets, []);
  expect(content.program.steps[0]).toEqual(head);
  expect(content.program.steps[1]!.ops[0]?.op).toBe('image');
  expect(content.program.steps[2]!.ops).toHaveLength(1);
  expect((await restoreConceptDiagrams(content, [item], assets, [])).content).toBe(content);
});

it('shows a complete spoken panel with the given before the written result and falls back if unsafe', async () => {
  const p = board(1600);
  const row = p.program.steps[0]!;
  row.sentences[0]!.text = 'المثال عن الزاويتين واحد واثنين';
  const { content } = await restoreConceptDiagrams(p, [d], assets, []);
  expect(content.program.steps[0]!.ops[0]?.op).toBe('image');
  expect(content.program.steps[1]!.ops).toHaveLength(1);
  vi.mocked(checkMeasuredEpisode).mockRejectedValueOnce(new Error('bad placement'));
  const fallback = await restoreConceptDiagrams(p, [d], assets, []);
  expect(fallback.content.program.steps[1]!.ops[0]?.op).toBe('image');
  row.sentences[0]!.text = 'المثال عن الزاويتين واحد وثلاثة';
  expect((await restoreConceptDiagrams(p, [d], assets, [])).content.program.steps[0]).toEqual(row);
});
