import { describe, expect, it } from 'vitest';
import { buildSceneSourceContext } from '@openmaic/generation';
import type { WhiteboardProgram } from '@openmaic/dsl';
import type { SceneOutline } from '@/lib/types/generation';
import {
  eligibleTeachingTurns,
  checkedQuestions,
  nativeQuestionScope,
} from '@/lib/server/teaching-package/whiteboard-episode/questions';
import { hasTaskMarker } from '@/lib/server/teaching-package/whiteboard-profile-coverage';
const label = 'math-board-36';
const scope = { required: false, items: [], subject: 'MATH' };
function fixture(
  text: string,
  kind = 'CORE_CONCEPT',
  role: SceneOutline['teachingRole'] = 'explanation',
  support?: [string, string],
) {
  const units = [
    { id: 'unit', text, subtype: kind },
    ...(support ? [{ id: 'other', text: support[1], subtype: support[0] }] : []),
  ];
  const outline: SceneOutline = {
    id: 'topic',
    type: 'whiteboard-episode',
    order: 1,
    title: 'الزوايا',
    teachingRole: role,
    description: '',
    keyPoints: [],
    sourceContentUnitIds: units.map((u) => u.id),
  };
  const context = {
    readingSources: units,
    sourceContext: buildSceneSourceContext(outline, units, { includeCitations: true }),
    previousTitles: ['تحقق من فهمك: ارسم ثم اختبر نفسك'],
  };
  const questions = nativeQuestionScope(outline, undefined, units, 'MATH');
  return {
    outline,
    context,
    questions,
    eligible: eligibleTeachingTurns(questions, outline, context, label),
  };
}
describe('math-board-36 scope', () => {
  it('teaches a mathematical reading while protecting assigned practice', () => {
    expect(fixture('اختيار النظرية يعتمد على المعطيات والمطلوب.', 'MATH_READING').eligible).toBe(
      true,
    );
    expect(fixture('تدرب: أوجد قياس الزاوية.', 'MATH_READING').eligible).toBe(false);
    expect(fixture('اختيار النظرية', 'MATH_READING', 'worked_example').eligible).toBe(false);
  });
  it.each([
    '1.5 نظرية التماثل',
    '١٫٣ نظرية الزاويتين',
    'البرهان:\nالمبررات العبارات (1 معطيات (1 س = ص (2 تعريف (2 ص = س',
    'لماذا الزاويتان متطابقتان؟ لأنّ قياسيهما متساويان.',
  ])('teaches structural content %s', (text) => {
    expect(fixture(text).eligible).toBe(true);
  });
  it('keeps shared markers intact and uses actual role and assigned task boundaries', () => {
    expect(hasTaskMarker('لماذا؟')).toBe(true);
    const f = fixture('1.3 نظرية التتام', 'DEFINITION', 'explanation', [
      'LESSON_OPENER',
      'لماذا؟\nتلاحظ زاويتين متجاورتين.',
    ]);
    expect(f.eligible).toBe(true);
    expect(eligibleTeachingTurns(f.questions, f.outline, f.context, 'math-board-35')).toBe(false);
    expect(
      eligibleTeachingTurns(
        f.questions,
        { ...f.outline, prerequisiteQuizOutlineIds: ['quiz'] },
        f.context,
        label,
      ),
    ).toBe(false);
    for (const extra of [
      { required: true },
      { requireAnswer: true },
      { taskLines: ['سؤال'] },
      { items: [{ contentUnitId: 'unit' }] as never[] },
    ])
      expect(eligibleTeachingTurns({ ...scope, ...extra }, f.outline, f.context, label)).toBe(
        false,
      );
    expect(
      eligibleTeachingTurns(
        f.questions,
        f.outline,
        { ...f.context, sourceContext: { ...f.context.sourceContext, clippedUnitIds: ['unit'] } },
        label,
      ),
    ).toBe(false);
  });
  it.each(['ارسم', 'أوجد', 'احسب', 'استعمل', 'قارن', 'برهن'])(
    'contextualizes %s in an actual worked solution',
    (verb) => {
      expect(
        fixture(
          'الحل:\n' + verb + ' من المعطيات.\nإذن س = ٣',
          'REAL_WORLD_EXAMPLE',
          'worked_example',
          ['STUDY_GUIDANCE', 'فكرة مساعدة'],
        ).eligible,
      ).toBe(true);
      expect(fixture(verb + ' القيمة المطلوبة.', 'CORE_CONCEPT').eligible).toBe(false);
    },
  );
  it('protects tasks embedded in teaching, including a switch out of proof rows', () => {
    for (const t of [
      'نظرية 1.5\n2) احسب القياس.',
      'البرهان:\n1) معطى\n2) أوجد قياس الزاوية.',
      'المبررات العبارات (1 معطيات (1 س = ص\nتحقق من فهمك\nأوجد س',
      'ما قياس الزاوية؟',
      'لماذا؟\nما قياس الزاوية؟',
    ]) {
      expect(fixture(t).eligible).toBe(false);
    }
    expect(
      fixture('المثال المحلول\nتحقق من فهمك\nاحسب س', 'STANDARD_EXAMPLE', 'worked_example')
        .eligible,
    ).toBe(false);
    expect(fixture('أوجد قياس الزاوية.', 'REAL_WORLD_EXAMPLE', 'worked_example').eligible).toBe(
      false,
    );
    for (const k of ['CHECK_UNDERSTANDING', 'EXERCISE', 'INDEPENDENT_PRACTICE', 'UNKNOWN'])
      expect(fixture('نظرية', 'THEOREM', 'explanation', [k, 'س = ١']).eligible).toBe(false);
    expect(
      fixture('مسلمة', 'RULE', 'explanation', ['REAL_WORLD_LINK', 'احسب قيمة ص من المعطيات.'])
        .eligible,
    ).toBe(false);
    expect(
      fixture('مسلمة', 'RULE', 'explanation', ['REAL_WORLD_LINK', 'تلتقي الشوارع في نقطة.'])
        .eligible,
    ).toBe(true);
    for (const r of ['orientation', 'summary', 'practice', 'check_understanding'] as const)
      expect(fixture('مفهوم', 'CORE_CONCEPT', r).eligible).toBe(false);
  });
});
const invite = 'وش العلاقة بين الزاويتين؟ جرّب تحددها من الشكل.';
const help =
  'إذا لاحظت التجاور فأنت قريب. طالع علامة القائمة، لأن الزاويتين تكوّنان زاوية قائمة. إذن نستخدم التتام.';
function program(lines: string[], latex?: string) {
  return {
    episodeId: 'test',
    title: 'اختبار',
    lang: 'ar',
    steps: lines.map((say, i) => ({
      id: 's' + i,
      title: '',
      say,
      sentences: [{ id: 'n' + i, text: say }],
      ops:
        i === 0 && latex
          ? [
              {
                op: 'equation',
                id: 'eq',
                latex,
                cue: { sentenceId: 'n0', text: 'جرّب', occurrence: 1 },
              },
            ]
          : [],
    })),
  } as WhiteboardProgram;
}
function run(lines: string[], think = 'relationship', latex?: string) {
  return checkedQuestions(
    program(lines, latex),
    [{ afterStepId: 's0', think }],
    scope,
    false,
    label,
    true,
  );
}
describe('math-board-36 teaching turns', () => {
  it.each([
    ['relationship', 5000, invite],
    ['prediction', 5000, 'توقع العلاقة بين الزاويتين من الشكل.'],
    ['simpleCalculation', 10000, 'احسب مجموع قياسي الزاويتين.'],
    ['deeperReasoning', 15000, 'برّر العلاقة بين الزاويتين.'],
  ] as const)('accepts %s with a later clue', (kind, ms, text) => {
    expect(run([text, help], kind).checks.get('s0')).toMatchObject({
      type: 'pause',
      durationMs: ms,
      resume: 'auto',
    });
  });
  it.each([
    'جرّب.',
    'فكّر شوي.',
    'جاهز؟',
    'الحل هو سبعة. ' + invite,
    'هذه الزاويتان متجاورتان.',
    'وش العلاقة؟ الجواب هو التتام.',
  ])('rejects ungrounded or answered invitations %s', (text) => {
    expect(() => run([text, help])).toThrow();
  });
  it('rejects spoken and drawn disclosure, honors unknowns and keeps the existing manual check path', () => {
    expect(() => run([invite, help], 'relationship', '90-73=17')).toThrow();
    expect(() => run(['جرّب تحدد قيمة x من الشكل.', help], 'relationship', 'x=17')).toThrow();
    expect(run([invite, help], 'relationship', 'm\\angle 1=73').checks.size).toBe(1);
    expect(run([invite, help], 'relationship', 'x=?').checks.size).toBe(1);
    expect(() => run([invite, 'الإجابة هي التتام.'])).toThrow();
    expect(() => run([invite, help], 'recall')).toThrow();
    expect(() => run(['احسب مجموع الزاويتين.', help], 'prediction')).toThrow();
    expect(() => run(['برهن تطابق الزاويتين.', help], 'relationship')).toThrow();
    expect(
      checkedQuestions(
        program([invite, help]),
        [{ afterStepId: 's0', think: true }],
        { ...scope, required: true },
        false,
        label,
      ).checks.get('s0'),
    ).toMatchObject({ resume: 'learner' });
  });
  it('compares the requested variable and requires coaching on the actual attempt', () => {
    const q = 'جرّب تحدد قيمة x من الشكل.';
    const response =
      'إذا لاحظت علامة القائمة فأنت قريب. طالع الشكل، لأن الزاويتين متتامتان. إذن نطرح لإيجاد قيمة x.';
    expect(() => run(['x يساوي 17. ' + q, response])).toThrow(/relevant answer/);
    expect(run(['y يساوي 17. ' + q, response]).checks.size).toBe(1);
    expect(() => run([invite, 'يمكن. شوف الشكل، إذن نستخدم التتام.'])).toThrow();
    expect(() => run([invite, 'يمكن تسأل عن الزاويتين؟ شوف الشكل، إذن نستخدم التتام.'])).toThrow();
  });
  it('distinguishes a new decision from reciting the two sums already written', () => {
    const p = program(['كيف تميّز بينهما من المجموع؟ جرّب.', help + ' الفرق في المجموع.']);
    const first = p.steps[0]!;
    first.ops = ['مجموع قياسيهما يساوي 90 درجة', 'مجموع قياسيهما 180 درجة'].map(
      (text, i) =>
        ({
          op: 'write',
          id: 'sum' + i,
          text,
          cue: { sentenceId: 'n0', text: 'كيف', occurrence: 1 },
        }) as never,
    );
    const check = () =>
      checkedQuestions(
        p,
        [{ afterStepId: 's0', think: 'relationship' }],
        scope,
        false,
        label,
        true,
      );
    expect(check).toThrow(/relevant answer/);
    first.ops.pop();
    expect(check().checks.size).toBe(1);
    expect(() =>
      run([invite, 'إذا جاوبت صح، ممتاز. شوف الشكل، لأن الزاويتين متتامتان.']),
    ).toThrow();
  });
  it('checks separate named cases without counting numbered proof rows', () => {
    const source = fixture('الحالة الأولى: زاويتان متجاورتان.\nالحالة الثانية: زاويتان متقابلتان.')
      .context.sourceContext;
    const p = program(['الحالة الأولى. ' + invite, help, 'الحالة الثانية. ' + invite, help]);
    const check = (ids: string[]) =>
      checkedQuestions(
        p,
        ids.map((afterStepId) => ({ afterStepId, think: 'relationship' })),
        scope,
        false,
        label,
        true,
        source,
      );
    expect(check(['s0', 's2']).checks.size).toBe(2);
    expect(() => check(['s0'])).toThrow();
  });
  it('binds learner turns to printed cases rather than a total count', () => {
    const source = fixture(
      'أوجد في كل مما يأتي:\nf(1) (a\nf(2) (b',
      'STANDARD_EXAMPLE',
      'worked_example',
    ).context.sourceContext;
    const check = (letter: string, ids: string[]) =>
      checkedQuestions(
        program([
          'الفقرة إيه. ' + invite,
          help + ' الجواب سبعة.',
          'الفقرة ' + letter + '. ' + invite,
          help,
        ]),
        ids.map((afterStepId) => ({ afterStepId, think: 'prediction' })),
        scope,
        false,
        label,
        true,
        source,
      );
    expect(check('بي', ['s0', 's2']).checks.size).toBe(2);
    expect(() => check('بي', ['s0'])).toThrow();
    expect(() => check('إيه', ['s0', 's2'])).toThrow();
  });
});
