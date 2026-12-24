import { describe, it, expect } from 'vitest';
import {
  attemptMediaFor,
  type AttemptMedia,
} from '@/lib/server/teaching-package/math-attempt-figures';
import { sanitizeLearnerDelivery } from '@/lib/server/teaching-package/learner-quiz-delivery';
import { attemptText } from '@/lib/server/teaching-package/math-planner-values';

const stage = 'stage-test';
const assets = ['a', 'b'].map((v, i) => ({
  id: 'src-' + (i + 1),
  sha256: v.repeat(64),
  servingPath:
    '/api/classroom-media/' + stage + '/media/src_' + (i + 1) + '_' + v.repeat(8) + '.png',
}));
const stems = ['3) عيّن الزاوية الكبرى.', '4) أوجد قياس الزاوية.', '5) احسب طول الضلع.'];
const plan = {
  id: 'group-1-attempt',
  type: 'quiz' as const,
  keyPoints: stems,
  sourceContentUnitIds: ['u'],
};
const media: AttemptMedia = {
  isEngineAttempt: () => true,
  evidence: { unitTexts: new Map([['u', stems.join('\n')]]), guide: null },
  tasks: [0, 0, 1].map((asset, i) => ({
    unitId: 'u',
    taskId: 'u/' + (i + 3),
    groupTitles: ['test'],
    attempt: false,
    figures: [assets[asset]!],
  })),
};
const ask = (ids: number[]) => ids.map((i) => ({ question: stems[i]! }));
describe('printed exercise diagrams', () => {
  it('two stems share a figure and a reordered third stem uses its own', () => {
    expect(attemptMediaFor(plan, ask([2, 0, 1]), media, assets, stage)).toEqual([
      [assets[1]!.servingPath],
      [assets[0]!.servingPath],
      [assets[0]!.servingPath],
    ]);
    expect(attemptMediaFor(plan, ask([1]), media, assets, stage)).toEqual([
      [assets[0]!.servingPath],
    ]);
  });
  it('does not silently substitute an unverified stem, competing image, foreign stage or guide', () => {
    expect(
      attemptMediaFor(plan, [{ question: '4) أوجد المحيط.' }], media, assets, stage),
    ).toBeNull();
    expect(
      attemptMediaFor(
        plan,
        ask([0]),
        { ...media, tasks: [...media.tasks, { ...media.tasks[0]!, figures: [assets[1]!] }] },
        assets,
        stage,
      ),
    ).toBeNull();
    for (const replacement of [
      { sha256: 'f'.repeat(64) },
      { servingPath: assets[0]!.servingPath.replace('src_', 'guide_') },
      { servingPath: assets[0]!.servingPath.replace(stage, 'foreign') },
    ]) {
      expect(
        attemptMediaFor(plan, ask([0]), media, [{ ...assets[0]!, ...replacement }], stage),
      ).toBeNull();
    }
    expect(attemptMediaFor(plan, ask([0]), media, [], stage)).toBeNull();
    expect(
      attemptMediaFor(plan, ask([0]), { ...media, isEngineAttempt: () => false }, assets, stage),
    ).toEqual([[]]);
  });
  it('only a local source path survives learner delivery, never a nested solution', () => {
    const project = (src: string, outlineId = plan.id) =>
      sanitizeLearnerDelivery({
        scenes: [
          {
            type: 'quiz',
            stageId: stage,
            outlineId,
            content: {
              type: 'quiz',
              questions: [
                {
                  id: 'q',
                  question: 'أوجد س',
                  answer: ['secret'],
                  analysis: 'secret',
                  attemptFigures: [{ src, caption: 'secret', answer: 'secret' }],
                },
              ],
            },
          },
        ],
      });
    const url = assets[1]!.servingPath;
    const safe = JSON.stringify(project(url));
    expect(safe).toContain(url);
    expect(safe).not.toContain('secret');
    for (const invalid of [
      url + '?answer=A',
      url.replace(stage, 'other'),
      url.replace('src_', 'guide_'),
      'https://example.org/image',
      'data:image/jpeg;base64,AAAA',
    ]) {
      expect(JSON.stringify(project(invalid))).not.toContain('attemptFigures');
    }
    expect(JSON.stringify(project(url, 'objective'))).not.toContain('attemptFigures');
  });
  it('keeps the second given in each RTL angle column and the proof goal with its own givens', () => {
    const lines = [
      'أوجد قياس الزوايا الآتية',
      'm\\angle 2 = (x+5)^\\circ \\quad (7)',
      'm\\angle 8 = (2x-3)^\\circ \\quad (8)',
      'm\\angle 3 = (4x-1)^\\circ',
      'm\\angle 9 = (x+3)^\\circ',
      'برهان:',
      '(9) المعطيات: \\angle ABC قائمة.',
      '(10) المعطيات: \\angle 4 قائمة.',
      'المطلوب: \\angle XYZ قائمة.',
      'المطلوب: \\angle 5 قائمة.',
    ];
    const output = attemptText(lines.join('\n')).split('\n');
    expect(output[1]).toBe('(7) m\\angle 2 = (x+5)^\\circ، ' + lines[3]);
    expect(output[2]).toBe('(8) m\\angle 8 = (2x-3)^\\circ، ' + lines[4]);
    expect(output[4]).toBe(lines[6] + ' ' + lines[8]);
    const mixed = lines.slice(0, 5).reverse().join('\n');
    expect(attemptText(mixed)).toBe(mixed);
  });
});

it('preserves the printed comparison condition and keeps a provider caption out of the attempt', async () => {
  const { attemptBookTexts } = await import('@/lib/server/teaching-package/math-planner-values');
  const direction = 'في الشكلين المجاورين، إذا كان \\triangle ABC \\cong \\triangle XYZ فأوجد:';
  const caption = 'A diagram of a tall bicycle on a ramp beside a line with a label.';
  const book = new Map([
    ['a', direction],
    ['b', 'المثال 4\n(7) قيمة x.\n(8) قيمة y.'],
    ['c', '(9) احسب الطول.\n' + caption + '\n(10) احسب المحيط.'],
  ]);
  const read = attemptBookTexts(book);
  expect(read.get('b')).toContain(direction);
  expect(read.get('c')).toBe('(9) احسب الطول.\n(10) احسب المحيط.');
  expect(book.get('c')).toContain(caption);
});
it('a self-contained determinant does not borrow a different exercise’s map', () => {
  const title = 'أوجد قيمة كل محددة مما يأتي:';
  const matrix = '\\begin{vmatrix} 5 & 2 \\\\ 3 & 4 \\end{vmatrix}';
  const text =
    title +
    '\n' +
    matrix +
    ' \\quad \\textbf{(1)}\n' +
    matrix +
    ' \\quad \\textbf{(2)}\n3) استعمل الخريطة المجاورة.';
  const question = title + ' — 1) ' + matrix;
  expect(
    attemptMediaFor(
      { ...plan, keyPoints: [question] },
      [{ question }],
      { ...media, evidence: { guide: null, unitTexts: new Map([['u', text]]) } },
      assets,
      stage,
    ),
  ).toEqual([[]]);
});
