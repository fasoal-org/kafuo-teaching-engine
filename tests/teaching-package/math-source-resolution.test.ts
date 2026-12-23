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
  expect(readMathResolution(manifest, [{ ...image, sha256: 'b'.repeat(64) }])).toBeUndefined();
  expect(readMathResolution({ ...manifest, contentRevisionId: 'new' }, [image])).toBeUndefined();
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
