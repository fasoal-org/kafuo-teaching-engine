import { describe, it, expect } from 'vitest';
import {
  bookAttemptQuestions,
  printedAttempt,
  isBookAttempt,
} from '@/lib/server/teaching-package/math-attempt-questions';
import type { AssessmentEvidence } from '@/lib/server/teaching-package/math-planner-evidence';
import { readAttempt } from '@/lib/server/teaching-package/math-planner-exercises';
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

describe('book wording before learner delivery', () => {
  const evidence: AssessmentEvidence = {
    unitTexts: media.evidence.unitTexts,
    factUnits: [],
    guideItems: [
      {
        contentUnitId: 'u',
        label: '4',
        status: 'approved',
        answer: { type: 'number', value: 45, unit: '°' },
      },
    ],
    guide: {
      keyed: [
        {
          contentUnitId: 'u',
          number: 4,
          label: '4',
          letter: null,
          display: 'س4',
          element: 'exercise',
          answer: { type: 'number', value: 45, unit: '°' },
        },
      ],
    },
  };
  it('matches a stored learner-first quiz with its standard weight and rejects changed points', () => {
    const built = bookAttemptQuestions(plan, evidence)!;
    const restored = JSON.parse(JSON.stringify(built.questions));
    expect(restored.map((q: { points: number }) => q.points)).toEqual([2, 2, 2]);
    expect(readAttempt(plan, restored, evidence).invalid).toBeUndefined();
    restored[1].points = 9;
    expect(readAttempt(plan, restored, evidence).invalid).toBe(1);
  });
  it('restores a repeated direction only when the entire printed row identifies one unit', () => {
    const direction = 'بسّط كل عبارة مما يأتي:';
    const left = String.raw`(x+2) \ (1) \qquad (x-1) \ (2)`;
    const right = String.raw`(a+2) \ (3) \qquad (a-1) \ (4)`;
    const scoped = {
      ...evidence,
      unitTexts: new Map([
        ['x', direction + '\n' + left],
        ['y', direction + '\n' + right],
      ]),
    };
    const assignment = {
      ...plan,
      sourceContentUnitIds: ['x', 'y'],
      keyPoints: [direction + ' ' + left, right],
    };
    const made = bookAttemptQuestions(assignment, scoped)!;
    expect(made.unresolved).toEqual([]);
    expect(made.questions.map((q) => q.question)).toEqual([
      direction + ' — 1) (x+2)',
      direction + ' — 2) (x-1)',
      direction + ' — 3) (a+2)',
      direction + ' — 4) (a-1)',
    ]);
    expect(
      bookAttemptQuestions(
        { ...assignment, keyPoints: [direction + ' ' + left, right.slice(0, -3)] },
        scoped,
      )?.unresolved,
    ).toContain(1);
  });
  it('derives only the original questions and keeps guide answers private', () => {
    const built = bookAttemptQuestions(plan, evidence)!;
    expect(built.unresolved).toEqual([]);
    expect(built.questions.map((q) => q.question)).toEqual(stems);
    expect(
      built.questions.every(
        (q) => q.type === 'short_answer' && !q.hasAnswer && !q.answer && !q.analysis && !q.options,
      ),
    ).toBe(true);
    expect(built.items.map((i) => i.status)).toEqual(['missing', 'approved', 'missing']);
    expect(built.items[1]).toMatchObject({
      provenance: 'teacher_guide',
      unitId: 'u',
      number: 4,
      answer: { value: 45 },
      solutionId: 'group-1',
    });
    expect(readAttempt(plan, built.questions, evidence)).toMatchObject({ lost: 0, forReview: 2 });
    expect(
      readAttempt(
        plan,
        [{ ...built.questions[0], answer: ['A'] }, ...built.questions.slice(1)],
        evidence,
      ).invalid,
    ).toBe(1);
    expect(attemptMediaFor(plan, built.questions, media, assets, stage, built.items)).toEqual([
      [assets[0]!.servingPath],
      [assets[0]!.servingPath],
      [assets[1]!.servingPath],
    ]);
    expect(
      attemptMediaFor(plan, built.questions, media, assets, stage, [...built.items].reverse()),
    ).toBeNull();
    expect(bookAttemptQuestions(plan, evidence)).toEqual(built);
  });
  const read = (text: string, source: AssessmentEvidence = evidence) => {
    const scoped = { ...source, unitTexts: new Map([['u', text]]) };
    const keyPoints = printedAttempt(['u'], scoped).printed.map((p) => p.statement);
    return bookAttemptQuestions({ ...plan, keyPoints }, scoped)!;
  };
  it('preserves proof and construction tasks and treats numerical keys as partial when reasoning is owed', () => {
    const source =
      '3) برهان: أثبت أن الزاويتين متطابقتان.\n4) أوجد قياس الزاوية واذكر النظريات التي تبرر حلك.\n5) ارسم مثلثًا متساوي الأضلاع.';
    const built = read(source);
    expect(built.questions.map((q) => q.question)).toEqual(source.split('\n'));
    expect(built.items.map((i) => i.kind)).toEqual(['proof', 'calculation', 'construction']);
    expect(built.items[1]).toMatchObject({ status: 'partial', answer: { value: 45 } });
  });
  it('delivers every part, including an unkeyed part, without losing its common instructions', () => {
    const text = '4) نفذ المطلوب:\na) احسب قياس الزاوية.\nb) ارسم الشكل.';
    const key = { ...evidence.guide!.keyed[0]!, letter: 'A', label: '4A' };
    const result = read(text, {
      ...evidence,
      guideItems: [{ ...evidence.guideItems[0]!, label: key.label }],
      guide: { keyed: [key] },
    });
    expect(result.items.map((i) => [i.letter, i.status])).toEqual([
      ['a', 'approved'],
      ['b', 'missing'],
    ]);
    expect(result.questions.map((q) => q.question)).toEqual([
      '4) نفذ المطلوب: a) احسب قياس الزاوية.',
      '4) نفذ المطلوب: b) ارسم الشكل.',
    ]);
  });
  it('preserves the original MCQ and each existing option without sampling distractors', () => {
    const built = read('4) اختر الإجابة الصحيحة: ما الناتج؟\nأ) ١٢\nب) ١٣\nج) ١٤\nد) ١٥');
    expect(built.unresolved).toEqual([]);
    expect(built.questions).toMatchObject([
      {
        type: 'single',
        question: '4) اختر الإجابة الصحيحة: ما الناتج؟',
        options: [
          { value: 'A', label: '١٢' },
          { value: 'B', label: '١٣' },
          { value: 'C', label: '١٤' },
          { value: 'D', label: '١٥' },
        ],
      },
    ]);
    expect(built.items[0]?.status).toBe('review');
    expect(read('4) اختر الإجابة الصحيحة: ما الناتج؟\nأ) ١٢\nج) ١٤').unresolved).toEqual([0]);
  });
  it('a settled or reference answer needs review, never becomes a quiz key', () => {
    const text = '4) أوجد قياس الزاوية.';
    const corrected = read(text, {
      ...evidence,
      guideItems: [{ ...evidence.guideItems[0]!, status: 'settled' }],
    });
    expect(corrected.items[0]).toMatchObject({
      status: 'review',
      provenance: 'teacher',
      answer: { value: 45 },
    });
    const model = { kind: 'proof' as const, text: 'teacher-only evidence' };
    const ref = read(text, {
      ...evidence,
      guide: null,
      guideItems: [{ contentUnitId: 'u', label: '4', status: 'reference', modelAnswer: model }],
    });
    expect(ref.items[0]).toMatchObject({ status: 'review', modelAnswer: model });
    expect(JSON.stringify(ref.questions)).not.toContain(model.text);
    expect(
      read(text, { ...evidence, guideItems: [...evidence.guideItems, ...evidence.guideItems] })
        .items[0],
    ).toMatchObject({ status: 'review' });
  });
  it('keeps a missing source out of a neighboring group, never substitutes by number', () => {
    const altered = { ...plan, keyPoints: [stems[0]!, '4) أوجد قياس زاوية أخرى.'] };
    const result = bookAttemptQuestions(altered, evidence)!;
    expect(result.unresolved).toEqual([1]);
    expect(result.questions.map((q) => q.question)).toEqual([stems[0]]);
    expect(bookAttemptQuestions({ ...plan, id: 'objective' }, evidence)).toBeNull();
    const origins = { planned: [], inserted: { [plan.id]: 'attempt' as const } };
    const unit = { contentUnitId: 'u', element: 'exercise', kind: null, required: true };
    expect(isBookAttempt(plan, origins, { units: [unit] })).toBe(true);
    expect(isBookAttempt(plan, origins, { units: [{ ...unit, element: 'try_it' }] })).toBe(false);
    expect(isBookAttempt(plan, { planned: [plan.id], inserted: {} }, { units: [unit] })).toBe(
      false,
    );
    const duplicate = bookAttemptQuestions(
      { ...plan, sourceContentUnitIds: ['u', 'v'] },
      {
        ...evidence,
        unitTexts: new Map([
          ['u', stems.join('\n')],
          ['v', stems.join('\n')],
        ]),
      },
    );
    expect(duplicate?.unresolved).toEqual([0, 1, 2]);
  });
  it('confines all approved figures to their original item, including recropped assets', () => {
    const built = bookAttemptQuestions(plan, evidence)!;
    const mapped = {
      ...media,
      tasks: media.tasks.map((task, i) => (i === 1 ? { ...task, figures: assets } : task)),
    };
    expect(attemptMediaFor(plan, built.questions, mapped, assets, stage, built.items)).toEqual([
      [assets[0]!.servingPath],
      assets.map((a) => a.servingPath),
      [assets[1]!.servingPath],
    ]);
    const stale = assets.map((asset, i) =>
      i === 1 ? { ...asset, sha256: '0'.repeat(64) } : asset,
    );
    expect(attemptMediaFor(plan, built.questions, mapped, stale, stage, built.items)).toBeNull();
    expect(
      attemptMediaFor(
        plan,
        built.questions,
        { ...mapped, isEngineAttempt: () => false },
        assets,
        stage,
        built.items,
      ),
    ).toBeNull();
  });
  it('never equates a numerical guide value with a proof, explanation or explanation by steps', () => {
    for (const task of [
      'برهن أن الزاويتين متطابقتان.',
      'بيّن أن الزاويتين متطابقتان.',
      'أوجد الزاوية واذكر السبب.',
      'Show that the angles are equal.',
    ]) {
      const source = read('4) ' + task);
      expect(source.items[0], task).toMatchObject({ status: 'partial', answer: { value: 45 } });
    }
  });
  it('keeps all selection text, mathematical notation and parts when a guide is corrected', () => {
    const text =
      '4) إذا كانت الزاويتان متطابقتين.\nأعطيت أن m\\angle 1 = 45^\\circ.\na) أوجد القياس.\nb) اشرح السبب.';
    const unitTexts = new Map([['u', text]]);
    const old = { ...evidence, unitTexts, guide: null };
    const keyPoints = printedAttempt(['u'], old).printed.map((p) => p.statement);
    const key = { ...evidence.guide!.keyed[0]!, letter: 'A', label: '4A' };
    const corrected = {
      ...evidence,
      unitTexts,
      guideItems: [{ ...evidence.guideItems[0]!, label: key.label }],
      guide: { keyed: [key] },
    };
    const next = bookAttemptQuestions({ ...plan, keyPoints }, corrected)!;
    expect(next.unresolved).toEqual([]);
    expect(next.questions).toHaveLength(2);
    expect(next.questions.every((q) => q.question.includes('m\\angle 1 = 45^\\circ'))).toBe(true);
    expect(next.items.map((i) => i.status)).toEqual(['approved', 'missing']);
    expect(bookAttemptQuestions({ ...plan, keyPoints }, corrected, null)?.unresolved).toEqual([0]);
  });
  it('keeps original MCQ options and a unique matching guide letter as private evidence', () => {
    const text = 'اختيار من متعدد\n4) ما حاصل جمع العددين ٣ و ٤؟\nأ) ٥\nب) ٧\nج) ٦';
    const answer = { type: 'choice' as const, value: 'ب' };
    const source = read(text, {
      ...evidence,
      guideItems: [{ ...evidence.guideItems[0]!, answer }],
      guide: { keyed: [{ ...evidence.guide!.keyed[0]!, answer }] },
    });
    expect(source.questions).toMatchObject([
      { type: 'single', options: [{ label: '٥' }, { label: '٧' }, { label: '٦' }] },
    ]);
    expect(source.items[0]).toMatchObject({ status: 'approved', answer });
    expect(source.questions[0]?.answer).toBeUndefined();
  });
});
