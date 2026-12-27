import { expect, it, vi } from 'vitest';
import {
  hasMissingCheckParts,
  bindMathImage,
  pendingMathScenes,
  readMathResolution,
  resolveQuestions,
} from '@/lib/server/teaching-package/math-source-resolution';
import { taskFigures } from '@/lib/server/teaching-package/math-planner-figures';
import { screenSourceImages } from '@/lib/server/teaching-package/source-visual-compliance';
import type { NormalizedSourceImage } from '@/lib/server/teaching-package/source-images';
import type { NormalizedLessonManifest } from '@/lib/server/teaching-package/normalized-content-resource';

const sha = 'a'.repeat(64);
const image = {
  id: 'src-1',
  providerImageId: 'original',
  sha256: sha,
  sourceBlockIds: ['picture'],
  sourceContentUnitIds: ['old'],
} as NormalizedSourceImage;
const task = {
  kind: 'check' as const,
  key: '1',
  status: 'linked' as const,
  unitId: 'next',
  blockId: 'question',
  page: 1,
  visualIds: ['diagram'],
};
const manifest = {
  contentSource: { checksumSha256: sha },
  parseRunId: 'parse',
  contentRevisionId: 'revision',
  contentUnits: [{ id: 'next', blocks: [{ id: 'question', page: 1, disposition: 'included' }] }],
  visuals: [{ id: 'diagram', providerVisualId: 'original', pageNumber: 1, checksumSha256: sha }],
  mathResolution: {
    version: 'math-layout-1',
    inputDigest: sha,
    sourceSha256: sha,
    parseRunId: 'parse',
    contentRevisionId: 'revision',
    tasks: [task],
  },
} as unknown as NormalizedLessonManifest;

it('resolver binds the actual bytes to the adjacent check and rejects stale provenance', () => {
  const layout = readMathResolution(manifest, [image]);
  expect(bindMathImage(image, layout)).toMatchObject({
    sourceContentUnitIds: ['next'],
    sourceBlockIds: ['picture', 'question'],
  });
  expect(image.sourceContentUnitIds).toEqual(['old']);
  expect(readMathResolution({ ...manifest, parseRunId: 'new' }, [image])).toBeUndefined();
  expect(
    readMathResolution(manifest, [{ ...image, sha256: 'b'.repeat(64) }])?.excluded.has(image.id),
  ).toBe(true);
  expect(readMathResolution({ ...manifest, contentRevisionId: 'new' }, [image])).toBeUndefined();
});
it('only binds several diagrams to one task after an explicit review of that set', () => {
  const other = { ...image, id: 'src-2', providerImageId: 'other' };
  for (const reviewedChoice of [false, true]) {
    const layout = readMathResolution(
      {
        ...manifest,
        visuals: [
          ...manifest.visuals,
          { ...manifest.visuals[0]!, id: 'other', providerVisualId: 'other' },
        ],
        mathResolution: {
          ...(manifest.mathResolution as object),
          tasks: [{ ...task, visualIds: ['diagram', 'other'], reviewedChoice }],
        },
      },
      [image, other],
    )!;
    expect(layout.excluded.size).toBe(reviewedChoice ? 0 : 2);
    expect(layout.owners.size).toBe(reviewedChoice ? 2 : 0);
  }
});

it('keeps the original quarantine when a different block fails validation', () => {
  const images = [image, { ...image, id: 'src-2', providerImageId: 'other' }];
  const book = {
    ...manifest,
    visuals: [
      ...manifest.visuals,
      { ...manifest.visuals[0]!, id: 'other', providerVisualId: 'other' },
    ],
  };
  for (const bad of [{ blockId: 'missing' }, { key: 'invalid' }]) {
    const result = readMathResolution(
      {
        ...book,
        mathResolution: {
          ...(manifest.mathResolution as object),
          tasks: [
            { ...task, status: 'review' },
            { ...task, key: '2', visualIds: ['other'], ...bad },
          ],
        },
      },
      images,
    );
    expect(result?.excluded).toEqual(new Set(['src-1', 'src-2']));
    expect(result?.owners.size).toBe(0);
    expect(result?.tasks[0]?.status).toBe('review');
  }
});
it('resolver abstains on an explicit conflicting caption, rejection or pending crop', () => {
  const passage = { kind: 'check' as const, from: 0, to: 12, keys: ['1'] };
  const unit = {
    id: 'next',
    text: 'تحقق من فهمك',
    layout: readMathResolution(manifest, [image])!.tasks,
    figures: [image],
  };
  const judge = (data: Parameters<typeof taskFigures>[2]) =>
    taskFigures([passage], [passage], data);
  expect(judge(unit)).toMatchObject({ needs: true, figureIds: ['src-1'] });
  expect(judge({ ...unit, figures: [{ ...image, caption: 'مثال 2' }] }).reason).toBe(
    'figure_unverified',
  );
  expect(judge({ ...unit, figures: [{ ...image, rejected: true }] }).reason).toBe(
    'figure_rejected',
  );
  expect(judge({ ...unit, layout: [{ ...unit.layout[0]!, status: 'review' }] }).reason).toBe(
    'figure_unverified',
  );
});
it('resolver uses a unique teaching heading while preserving the exact maths and its block', () => {
  const task = '1) أوجد ميل المستقيم';
  const title = 'تعريف الميل';
  const text = ['مثال 1', 'تحقق من فهمك', task, title, 'الميل هو معدل التغير.'].join('\n');
  const blocks = [
    { id: 'b', page: 1, text: task },
    { id: 't', page: 1, text: title, blockType: 'SectionHeader' },
  ];
  const [question] = resolveQuestions(text, blocks);
  expect(question?.span?.exact).toBe(true);
  expect(text.slice(question!.to, question!.end).trim()).toBe(task);
  expect(question?.references).toEqual([{ blockId: 'b', page: 1 }]);
  expect(resolveQuestions(text + '\n' + title, blocks)[0]?.span?.exact).toBe(false);
});
it('resolver keeps attempt, solution, gate and downstream board together', () => {
  const plan = [
    { id: 'q', sourceContentUnitIds: ['source'] },
    { id: 'q-attempt' },
    { id: 'gate', prerequisiteQuizOutlineIds: ['q-attempt'] },
    { id: 'dependent' },
    { id: 'free' },
  ];
  const edges = new Map([['dependent', ['gate']]]);
  expect([...pendingMathScenes(['source'], plan, edges)].sort()).toEqual([
    'dependent',
    'gate',
    'q',
    'q-attempt',
  ]);
  expect(pendingMathScenes(['lost'], plan, edges).size).toBe(5);
});
it('resolver never asks a vision model to approve a new crop', async () => {
  const screen = vi.fn().mockResolvedValue({ verdict: 'unresolved' });
  const result = await screenSourceImages(
    [{ ...image, recoveredMathCrop: true, data: Buffer.from('image') }],
    screen,
  );
  expect(screen.mock.calls[0]?.[2]).toStrictEqual({ vision: undefined });
  expect(result.approved).toEqual([]);
  expect(result.withheld).toHaveLength(1);
});

// Optional offline contract replay. Supply a local manifest + independently reviewed
// reference list. Neither the textbook nor its IDs belong to the matcher.
const replay = process.env.KAFUO_MATH_REPLAY_FILE;
it.skipIf(!replay)(
  'checks private textbook references through the actual passage matcher',
  async () => {
    const { readFileSync } = await import('node:fs');
    const { figurePassages } = await import('@/lib/server/teaching-package/math-planner-figures');
    const { manifest: book, reference } = JSON.parse(readFileSync(replay!, 'utf8')) as {
      manifest: NormalizedLessonManifest;
      reference: Array<{
        unitId: string;
        key: string;
        kind: 'example' | 'check' | 'question';
        referenceId: number | null;
        requiresReview: boolean;
      }>;
    };
    const images = book.visuals.map(
      (v, i) =>
        ({
          id: 'src-' + (i + 1),
          providerImageId: v.providerVisualId ?? v.id,
          sourceContentUnitIds: v.contentUnitIds,
          sourceBlockIds: [v.sourceBlockId],
          sha256: v.checksumSha256,
          figureLabel: v.figureLabel,
          caption: v.caption,
        }) as NormalizedSourceImage,
    );
    const layout = readMathResolution(book, images);
    expect(layout).toBeDefined();
    const approved = images
      .filter((i) => !layout!.excluded.has(i.id))
      .map((i) => bindMathImage(i, layout));
    expect(reference.length).toBeGreaterThan(0);
    for (const { unitId, key, kind, referenceId, requiresReview } of reference) {
      const u = book.contentUnits.find((u) => u.id === unitId)!;
      const text = u.blocks
        .filter((b) => b.role !== 'visual_description')
        .map((b) => b.text)
        .filter(Boolean)
        .join('\n');
      const parts = figurePassages(
        text,
        kind === 'question' ? 'exercise' : u.role === 'WORKED_EXAMPLE' ? 'example' : 'check',
      );
      const own = parts.filter(
        (p) => p.kind === kind && (kind !== 'question' || p.keys.includes(key)),
      );
      const target = own.length ? own : [{ kind, keys: [key], from: -1, to: -1 }];
      const result = taskFigures(target, parts, {
        id: unitId,
        text,
        layout: layout!.tasks.filter((t) => t.unitId === unitId),
        figures: approved.filter((i) => i.sourceContentUnitIds?.includes(unitId)),
      });
      const ids = result.figureIds.map((id) =>
        Number(book.visuals[images.findIndex((i) => i.id === id)]!.candidateId),
      );
      expect
        .soft({ ids, review: !!result.reason }, unitId + '/' + kind + '/' + key)
        .toEqual({ ids: requiresReview ? [] : [referenceId], review: requiresReview });
    }
  },
);

it('flags a missing interior subpart while allowing reversed RTL order and formulas', () => {
  expect(hasMissingCheckParts('3A) اقرأ الجدول\n(3D 3y + 6x = 18')).toBe(true);
  expect(hasMissingCheckParts('v(245) (6C  v(15) (6B  v(5) (6A')).toBe(false);
  expect(hasMissingCheckParts('m(2) = 6')).toBe(false);
});

function formulaCheck(lines: string[], after = 'يمكنك استعمال هذه القاعدة لاحقًا.') {
  const blocks = ['تحقق من فهمك', ...lines, after].map((text, i) => ({
    id: String(i),
    text,
    blockType: i === 0 ? 'heading' : i <= lines.length ? 'formula' : 'text',
  }));
  const raw = blocks.map((b) => b.text).join('\n');
  return { raw, q: resolveQuestions(raw, blocks)[0]! };
}

it('binds complete RTL subparts without including the next explanation', () => {
  for (const lines of [
    ['(0, 0), (1, 2) (3B', '(-4, 2), (8, 9) (3A'],
    [
      '(2B \\begin{vmatrix} 2 & 1 \\\\ 3 & 7 \\end{vmatrix}',
      '(2A \\begin{vmatrix} 4 & 5 \\\\ 6 & 9 \\end{vmatrix}',
    ],
    ['x^2 + 1 (\\mathbf{4B}) \\qquad 3x^2 + 9 (\\mathbf{4A})'],
    ['y = x^2 + 5 (3'],
  ]) {
    const { raw, q } = formulaCheck(lines);
    expect(q.span?.exact).toBe(true);
    expect(raw.slice(q.to, q.end).trim()).toBe(lines.join('\n'));
    expect(q.references.map((b) => b.blockId)).not.toContain(String(lines.length + 1));
  }
});
it('does not manufacture block evidence for gaps, malformed maths or a dangling question', () => {
  for (const lines of [
    ['x^2 (4B', '3x + 4 (4C'],
    ['x^2 (4A', '3x + 4 (5B'],
    ['x^2 (4A', '3x + 4 (4A'],
    ['x^2 (4A', '(x + 4 (4B'],
    ['y = x^2 + (3'],
    ['x^2 (4A', '3x + (4B'],
    [
      '(2B \\begin{vmatrix} 2 & 1 \\\\ 3 & \\end{vmatrix}',
      '(2A \\begin{vmatrix} 4 & 5 \\\\ 6 & 9 \\end{vmatrix}',
    ],
  ]) {
    expect(formulaCheck(lines).q.blockEnd).toBeUndefined();
  }
  expect(
    formulaCheck(['y = x^2 + 9 (5'], 'يمكنك استعمالها.\nأوجد الميل').q.blockEnd,
  ).toBeUndefined();
});

it('only treats the printed year series as complete when both columns and subparts survive', () => {
  const evaluate = (table: string, suffix = 'B) ضع تخمينًا.', withheld = false) => {
    const text = [
      'تحقق من فهمك',
      table,
      '2) يبين الجدول المجاور عدد السيارات.',
      'A) أنشئ التمثيل البياني الأنسب.',
      suffix,
    ].join('\n');
    const check = { kind: 'check' as const, keys: ['2'], from: 0, to: text.length };
    return taskFigures([check], [check], {
      id: 'u',
      text,
      layout: [],
      figures: [],
      withheld,
      blocks: [{ id: 't', text: table, order: 1, blockType: 'table' }],
    });
  };
  const full = 'السنة عدد السيارات 2020 16 2021 18 2022 21';
  expect(evaluate(full).needs).toBe(false);
  expect(evaluate(full + ' 2023').reason).toBeTruthy();
  expect(evaluate(full.replace('2021', '2020')).reason).toBeTruthy();
  expect(evaluate(full, 'C) ضع تخمينًا.').reason).toBeTruthy();
  expect(evaluate(full, 'B) استعمل الشكل المجاور.').reason).toBeTruthy();
  expect(evaluate(full, undefined, true).reason).toBeTruthy();
});
it('requires the exact source blocks for automatic comparison links', () => {
  const ids = ['left', 'right'];
  const images = ids.map((id, i) => ({
    ...image,
    id,
    providerImageId: id,
    sourceBlockIds: [id],
    sourceContentUnitIds: ['next'],
    sha256: String(i).repeat(64),
  }));
  const source = {
    ...manifest,
    contentUnits: [
      {
        id: 'next',
        blocks: ['question', ...ids].map((id) => ({
          id,
          page: 1,
          text: id === 'question' ? 'مثال 1 المضلّعان متطابقان' : '',
          disposition: 'included',
        })),
      },
    ],
    visuals: images.map((i) => ({
      id: i.id,
      providerVisualId: i.id,
      pageNumber: 1,
      sourceBlockId: i.id,
      checksumSha256: i.sha256,
      contentUnitIds: ['next'],
    })),
    mathResolution: {
      ...(manifest.mathResolution as object),
      tasks: [{ ...task, kind: 'example', key: '', visualIds: ids, pairedBlocks: ids }],
    },
  } as unknown as NormalizedLessonManifest;
  expect(readMathResolution(source, images)?.owners.size).toBe(2);
  expect(
    readMathResolution(
      source,
      images.map((v) => ({ ...v, sourceBlockIds: ['wrong'] })),
    )?.owners.size,
  ).toBe(0);
});

it('recognises concept crops without quarantining units or assigning images to questions', () => {
  const ref = 'math-crop-' + sha + '-p1';
  const source = {
    ...manifest,
    contentUnits: [
      ...manifest.contentUnits,
      {
        id: 'u',
        role: 'POSTULATE',
        blocks: [{ id: 'b', page: 1, disposition: 'included', text: 'استعمل المنقلة لقياس ∠ABC' }],
      },
    ],
    visuals: [
      ...manifest.visuals,
      {
        id: ref,
        pageNumber: 1,
        checksumSha256: sha,
        contentUnitIds: ['u'],
        sourceBlockId: 'b',
      },
    ],
    mathResolution: {
      ...(manifest.mathResolution as object),
      tasks: [
        task,
        {
          unitId: 'u',
          blockId: 'b',
          page: 1,
          kind: 'concept',
          purpose: 'protractor',
          status: 'linked',
          labels: [],
          visualIds: [ref],
          crop: { sha256: sha },
        },
      ],
    },
  } as unknown as NormalizedLessonManifest;
  const crop = { ...image, id: 'src-2', providerImageId: ref, recoveredMathCrop: true as const };
  const layout = readMathResolution(source, [image, crop])!;
  expect(layout.invalidUnitIds.has('u')).toBe(false);
  expect(layout.concepts).toMatchObject([{ imageId: 'src-2', angleName: 'ABC' }]);
  expect(layout.tasks).toHaveLength(1);
  expect(layout.owners.has('src-2')).toBe(false);
  for (const stale of [
    { ...crop, sha256: 'b'.repeat(64) },
    { ...crop, recoveredMathCrop: undefined },
  ]) {
    expect(readMathResolution(source, [image, stale])!.concepts[0]?.imageId).toBeUndefined();
  }
});
