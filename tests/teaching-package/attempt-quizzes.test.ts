/**
 * g5.v10 (learner-first plan W1, owner D-1 A and D-11): the engine places a keyed
 * single-choice practice quiz after every try-it slide and before every exercise slide.
 */
import { describe, expect, it } from 'vitest';

import {
  ATTEMPT_OUTLINE_SUFFIX,
  canGroupSmallSamePartChecks,
  insertAttemptQuizzes,
  isAttemptOutline,
  planAttemptQuizCount,
  type PlanAttemptQuizBook,
} from '@/lib/server/teaching-package/attempt-quizzes';
import { selectExercises } from '@/lib/server/teaching-package/exercise-selection';
import { isBankCheckQuizOutline } from '@/lib/server/teaching-package/bank-quiz-scene';
import { withoutSacredItems } from '@/lib/server/teaching-package/sacred-text';
import type { SceneOutline } from '@/lib/types/generation';
import type { KafuoBookStructure } from '@/lib/types/teaching-package';

const STAGE = { key: 'outcome_visual_explanations', flowIndex: 2 } as never;

const slide = (id: string, contentRole: string, units: string[], keyPoints: string[] = ['x']) =>
  ({
    id,
    type: 'slide',
    title: id,
    description: '',
    keyPoints,
    order: 0,
    contentRole,
    teachingStage: STAGE,
    sourceContentUnitIds: units,
  }) as unknown as SceneOutline;

const BOOK: Pick<KafuoBookStructure, 'units'> = {
  units: [
    {
      contentUnitId: '6230',
      kind: 'WORKED_EXAMPLE',
      element: 'worked_example',
      required: true,
      partIndex: 1,
    },
    {
      contentUnitId: '6234',
      kind: 'UNDERSTANDING_CHECK',
      element: 'try_it',
      required: true,
      partIndex: 1,
    },
    {
      contentUnitId: '6247',
      kind: 'GUIDED_PRACTICE',
      element: 'exercise',
      required: false,
      partIndex: 2,
    },
  ],
};

const OUTLINES = [
  slide('ex1', 'worked_example', ['6230']),
  slide('try1', 'check_understanding', ['6234'], ['١أ', '١ب', '١ج']),
  slide('sol1', 'worked_example', ['6234']),
  slide('exer1', 'worked_example', ['6247']),
  slide('summary', 'summary', []),
];

describe('engine-placed attempt quizzes', () => {
  it('puts an attempt after each try-it slide and before each exercise slide', () => {
    const result = insertAttemptQuizzes(OUTLINES, BOOK, {
      facts: {
        '6234': { itemLabels: ['1A', '1B', '1C'], hiddenSteps: [] },
        '6247': { itemLabels: [], hiddenSteps: [], questionNumbers: [1, 2] },
      },
    });
    expect(result.map((outline) => outline.id)).toEqual([
      'ex1',
      'try1',
      `try1${ATTEMPT_OUTLINE_SUFFIX}`,
      'sol1',
      `exer1${ATTEMPT_OUTLINE_SUFFIX}`,
      'exer1',
      'summary',
    ]);
    expect(result.map((outline) => outline.order)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    const attempt = result[2]!;
    expect(attempt).toMatchObject({
      type: 'quiz',
      title: 'جرّب بنفسك',
      keyPoints: ['١أ', '١ب', '١ج'],
      sourceContentUnitIds: ['6234'],
      teachingStage: STAGE,
      quizConfig: { questionCount: 3, difficulty: 'easy', questionTypes: ['single'] },
    });
    expect(attempt.description).toContain('never graded for marks');
    // Item 208 (16 Nov 2026): the try keyed 51.8 by averaging. D-18: the attempt names no
    // method of its own ("add the last difference" keyed 24 for 2, 4, 8, 16).
    expect(attempt.description).toContain(
      "The key and the explanation use the lesson's own method; never an average change.",
    );
    expect(attempt.description).not.toContain('last difference');
    expect(result[4]!.quizConfig?.questionCount).toBe(2);
    expect(isAttemptOutline(attempt)).toBe(true);
    expect(isAttemptOutline(result[1]!)).toBe(false);
    // Never a bank placeholder: it sits at the objective position, not the check one.
    expect(isBankCheckQuizOutline(attempt)).toBe(false);
  });

  it("carries the slide's Teaching Skills so a governed Submit reads it like its slide (review HIGH-1)", () => {
    const skills = { classification: 'instructional', primary: { skillId: 'math', version: 'v1' } };
    const withSkills = OUTLINES.map((outline) =>
      outline.id === 'try1' ? ({ ...outline, teachingSkills: skills } as SceneOutline) : outline,
    );
    const attempt = insertAttemptQuizzes(withSkills, BOOK).find((o) => o.id === 'try1-attempt')!;
    expect(attempt.teachingSkills).toEqual(skills);
  });

  it("asks an exercise attempt from the book's question lines, never the solving slide's working (review LOW-10)", () => {
    const solving = [
      slide(
        'exer1',
        'worked_example',
        ['6247'],
        ['التكلفة: 4.50، 6.75، 9.00 → نضيف 2.25؛ الحد التالي 11.25'],
      ),
    ];
    const unitTexts = new Map([
      [
        '6247',
        [
          'تأكد',
          'المثال 1 اكتب تخمينًا يصف النمط في كل متتابعة مما يأتي:',
          '(1 التكلفة: 4.50 ريالات، 6.75 ريالات، 9.00 ريالات،',
          '(2 مواعيد انطلاق الحافلات: 10:15 صباحًا، 11:00 صباحًا، 11:45 صباحًا،',
          '(5 3, 3, 6, 9, 15,',
        ].join('\n'),
      ],
    ]);
    const [attempt] = insertAttemptQuizzes(solving, BOOK, {
      unitTexts,
      exerciseSlideQuestions: [{ '6247': [1, 2] }],
    });
    // Review of f5df1233: each question carries the unit's shared task; «تأكد» is dropped.
    const task = 'المثال 1 اكتب تخمينًا يصف النمط في كل متتابعة مما يأتي:';
    expect(attempt!.keyPoints).toEqual([
      `${task} — (1 التكلفة: 4.50 ريالات، 6.75 ريالات، 9.00 ريالات،`,
      `${task} — (2 مواعيد انطلاق الحافلات: 10:15 صباحًا، 11:00 صباحًا، 11:45 صباحًا،`,
    ]);
    expect(attempt!.keyPoints.join(' ')).not.toContain('11.25');
    expect(attempt!.quizConfig?.questionCount).toBe(2);
    // Without the book text: the slide title only, never its working.
    const [bare] = insertAttemptQuizzes(solving, BOOK);
    expect(bare!.keyPoints).toEqual(['exer1']);
  });

  it('g5.v12: an attempt asks from the book text only, and is left out when the book gives none (owner, 26 Nov 2026)', () => {
    // The production case: a slide whose key points are only a title, and a model that
    // then invented «س + 5 = 12» in a physics lesson.
    const titled = (outline: SceneOutline, title: string) => ({ ...outline, title });
    const titleOnly = [
      titled(
        slide('try1', 'check_understanding', ['6234'], ['إيجاد القيم المجهولة']),
        'إيجاد القيم المجهولة',
      ),
      titled(slide('exer1', 'worked_example', ['6247'], ['تمارين']), 'تمارين'),
    ];
    const unitTexts = new Map([
      ['6234', 'تحقق من فهمك:\nاحسب تسارع جسم كتلته 2 kg تؤثر فيه قوة محصلة 10 N.'],
      // The book prints no question number: the unit is one question, its own text.
      ['6247', 'ما القوة المحصلة المؤثرة في صندوق يُدفع بقوتين متعاكستين؟'],
    ]);
    const withText = insertAttemptQuizzes(titleOnly, BOOK, { unitTexts, bookTextOnly: true });
    const tryAttempt = withText.find((o) => o.id === `try1${ATTEMPT_OUTLINE_SUFFIX}`)!;
    // The check's own book line (its box title dropped), one question as the check has.
    expect(tryAttempt.keyPoints).toEqual(['احسب تسارع جسم كتلته 2 kg تؤثر فيه قوة محصلة 10 N.']);
    expect(tryAttempt.quizConfig?.questionCount).toBe(1);
    const exerciseAttempt = withText.find((o) => o.id === `exer1${ATTEMPT_OUTLINE_SUFFIX}`)!;
    expect(exerciseAttempt.keyPoints).toEqual([
      'ما القوة المحصلة المؤثرة في صندوق يُدفع بقوتين متعاكستين؟',
    ]);
    // Numbered questions picked for this slide but none readable: no attempt, never a
    // title or another slide's questions.
    const picked = insertAttemptQuizzes([titleOnly[1]!], BOOK, {
      unitTexts,
      bookTextOnly: true,
      exerciseSlideQuestions: [{ '6247': [31] }],
    });
    expect(picked.some((o) => o.id === `exer1${ATTEMPT_OUTLINE_SUFFIX}`)).toBe(false);
    // A check whose items all went with the sacred-text rule gives no line and no attempt.
    const sacred = insertAttemptQuizzes([titleOnly[0]!], BOOK, {
      unitTexts,
      bookTextOnly: true,
      facts: { '6234': { itemLabels: [], noItemsLeft: true } as never },
    });
    expect(sacred.some((o) => o.id === `try1${ATTEMPT_OUTLINE_SUFFIX}`)).toBe(false);
    expect(withText.filter(isAttemptOutline).flatMap((o) => o.keyPoints)).not.toContain(
      'إيجاد القيم المجهولة',
    );
    // No book text: no attempt at all, never one asked from a title.
    expect(insertAttemptQuizzes(titleOnly, BOOK, { bookTextOnly: true })).toBe(titleOnly);
    // Real key points (the items the slide states) keep v11's attempt exactly.
    const stated = [slide('try1', 'check_understanding', ['6234'], ['١أ', '١ب'])];
    const v12 = insertAttemptQuizzes(stated, BOOK, { unitTexts, bookTextOnly: true });
    expect(v12).toEqual(insertAttemptQuizzes(stated, BOOK, { unitTexts }));
    // Every earlier model keeps today's attempts.
    const before = insertAttemptQuizzes(titleOnly, BOOK);
    expect(before.find((o) => o.id === `try1${ATTEMPT_OUTLINE_SUFFIX}`)!.keyPoints).toEqual([
      'إيجاد القيم المجهولة',
    ]);
  });

  it('is idempotent: a resumed outline that holds its attempts is returned as is', () => {
    const once = insertAttemptQuizzes(OUTLINES, BOOK);
    expect(insertAttemptQuizzes(once, BOOK)).toBe(once);
  });

  it('adds nothing without a book map or without check and exercise slides', () => {
    expect(insertAttemptQuizzes(OUTLINES, undefined)).toBe(OUTLINES);
    const plain = [slide('a', 'explanation', ['6230'])];
    expect(insertAttemptQuizzes(plain, BOOK)).toBe(plain);
  });

  it('quality plan W4: a check with bare «A) B) C)» under «3)» gets three tries (item 208 unit 6241)', () => {
    const unitTexts = new Map([
      [
        '6234',
        [
          '✓ تحقق من فهمك',
          '3) أسعار: يبين الجدول المجاور سعر',
          'منتج خلال السنوات من 1419هـ إلى 1444هـ.',
          'A) أنشئ التمثيل البياني الأنسب لعرض هذه البيانات.',
          'B) ضع تخمينًا لسعر المنتج عام 1449هـ.',
          'C) هل من المنطقي القول بأن هذا النمط سيستمر بمرور الزمن؟',
        ].join('\n'),
      ],
    ]);
    const check = [slide('try3', 'check_understanding', ['6234'], ['تمرين 1: أسعار'])];
    const [, attempt] = insertAttemptQuizzes(check, BOOK, {
      unitTexts,
      facts: { '6234': { itemLabels: ['3'] } as never },
    });
    expect(attempt!.quizConfig?.questionCount).toBe(3);
    expect(attempt!.keyPoints).toContain(
      'C) هل من المنطقي القول بأن هذا النمط سيستمر بمرور الزمن؟',
    );
    // A check whose labels the facts already split keeps its count.
    const [, labelled] = insertAttemptQuizzes(check, BOOK, {
      unitTexts,
      facts: { '6234': { itemLabels: ['3A', '3B'] } as never },
    });
    expect(labelled!.quizConfig?.questionCount).toBe(2);
    expect(labelled!.keyPoints).toEqual(['تمرين 1: أسعار']);
    // Review LOW-MED-8: a multiple-choice check's options are not items.
    const choices = new Map([['6234', '2) أي مما يلي عدد أولي؟\nA) 5 B) 8 C) 9 D) 12']]);
    const [, single] = insertAttemptQuizzes(check, BOOK, {
      unitTexts: choices,
      facts: { '6234': { itemLabels: ['2'] } as never },
    });
    expect(single!.quizConfig?.questionCount).toBe(1);
  });

  it('quality plan W4: «المثال 3 11)» is question 11 (item 208 unit 6249)', () => {
    const unitTexts = new Map([
      [
        '6247',
        [
          '8) خمّن العلاقة بين a و b إذا كان a + b = 0',
          'المثال 3 11) إنتاج مصنع: استعمل الجدول المجاور الذي يبين عدد القطع المنتجة.',
          'عدد القطع المنتجة لمصنع عدد القطع (بالملايين) السنة 5 2017 7.2 2018 9.2 2019',
          'a) أنشئ التمثيل البياني الأنسب لعرض هذه البيانات.',
          '12) الزاويتان A و B متتامتان',
        ].join('\n'),
      ],
    ]);
    const solving = [slide('exer2', 'worked_example', ['6247'])];
    const [attempt] = insertAttemptQuizzes(solving, BOOK, {
      unitTexts,
      exerciseSlideQuestions: [{ '6247': [8, 11, 12] }],
    });
    expect(attempt!.keyPoints).toHaveLength(3);
    expect(attempt!.keyPoints[0]).toBe('8) خمّن العلاقة بين a و b إذا كان a + b = 0');
    // Follow-up (item 208 Q11): Q11 carries its table row and its «a)» line.
    expect(attempt!.keyPoints[1]).toContain('المثال 3 11) إنتاج مصنع');
    expect(attempt!.keyPoints[1]).toContain('5 2017 7.2 2018');
    expect(attempt!.keyPoints[1]).toContain('a) أنشئ التمثيل البياني الأنسب');
    expect(attempt!.keyPoints[2]).toBe('12) الزاويتان A و B متتامتان');
    expect(attempt!.quizConfig?.questionCount).toBe(3);
  });

  it('quality plan follow-up: the exact unit 6249 Q11 text keeps its table and both parts (item 208)', () => {
    const unitTexts = new Map([
      [
        '6249',
        [
          'المثال 3 11) إنتاج مصنع: استعمل الجدول المجاور الذي يبين عدد القطع المنتجة في مصنع لبعض السنوات.',
          'عدد القطع المنتجة لمصنع عدد القطع (بالملايين) السنة 5 2017 7.2 2018 9.2 2019 14.1 2020 19.7 2021 28.4 2022',
          'a) أنشئ التمثيل البياني الأنسب لعرض هذه البيانات.',
          'b) ضع تخمينًا لعدد القطع في سنة 2027م.',
          '12) الزاويتان A و B متتامتان',
        ].join('\n'),
      ],
    ]);
    const book: Pick<KafuoBookStructure, 'units'> = {
      units: [{ ...BOOK.units[2]!, contentUnitId: '6249' }],
    };
    const solving = [slide('exer11', 'worked_example', ['6249'])];
    const [attempt] = insertAttemptQuizzes(solving, book, {
      unitTexts,
      exerciseSlideQuestions: [{ '6249': [11] }],
    });
    expect(attempt!.keyPoints).toHaveLength(1);
    expect(attempt!.keyPoints[0]).toContain('5 2017 7.2 2018 9.2 2019 14.1 2020');
    expect(attempt!.keyPoints[0]).toContain('ضع تخمينًا لعدد القطع في سنة 2027م');
    expect(attempt!.keyPoints[0]).not.toContain('الزاويتان');
    expect(attempt!.quizConfig?.questionCount).toBe(1);
  });

  describe('review of f5df1233: the exact dev-DB unit texts (item 208)', () => {
    // `select id, to_json(text) from content_units where id in (…)`, 15 Nov 2026.
    const DB_UNITS: Record<string, string> = {
      '6247':
        'تأكد\n\nالمثال 1 اكتب تخمينًا يصف النمط في كل متتابعة مما يأتي، ثم استعمله لإيجاد الحد التالي في كلّ منها:\n\n(1 التكلفة: 4.50 ريالات، 6.75 ريالات، 9.00 ريالات،\n\n(2 مواعيد انطلاق الحافلات: 10:15 صباحًا، 11:00 صباحًا، 11:45 صباحًا،\n\n(3\n\n(4\n\n(5 3, 3, 6, 9, 15,\n\n(6 2, 6, 14, 30, 62,',
      '6248':
        'المثال 2 ضع تخمينًا لكل قيمة أو علاقة هندسية مما يأتي:\n\n(7 ناتج ضرب عددين زوجيين.\n\n(8 العلاقة بين العددين a و b إذا كان a + b = 0.\n\n(9 العلاقة بين مجموعة النقاط في المستوى التي تبعد المسافة نفسها عن النقطة A.\n\n(10 العلاقة بين \\overline{AP} و \\overline{PB} إذا كانت M نقطة منتصف \\overline{AB} والنقطة P نقطة منتصف \\overline{AM}.',
      '6249':
        'المثال 3 11) إنتاج مصنع: استعمل الجدول المجاور الذي يبين عدد القطع المنتجة في مصنع لبعض السنوات.\n\nعدد القطع المنتجة لمصنع عدد القطع (بالملايين) السنة 5 2017 7.2 2018 9.2 2019 14.1 2020 19.7 2021 28.4 2022\n\na) أنشئ التمثيل البياني الأنسب لعرض هذه البيانات.\n\nb) ضع تخمينًا لعدد القطع في سنة 2027م.',
      '6250':
        'المثال 4 أعطِ مثالاً مضادًّا يبين أن كلًّا من التخمينات الآتية خاطئة.\n\n12) إذا كانت \\angle A و \\angle B متتامتين، فإن لهما ضلعًا مشتركًا.\n\n13) إذا قطع نصف مستقيم قطعةً مستقيمةً عند منتصفها، فإنه يعامدها.',
      '6253':
        'المثال 3\n\n(34 مدارس: يبين الجدول المجاور عدد الطلاب في إحدى المدارس الثانوية خلال الفترة من 1445 إلى 1448هـ.\n\n(a أنشئ التمثيل البياني الأنسب لعرض هذه البيانات.\n\n(b ضع تخمينًا معتمدًا على بيانات الجدول، واشرح كيف يؤيّد تمثيلك البياني هذا التخمين.\n\nالسنة عدد الطلاب 1445 190 1446 210 1447 240 1448 260\n\nحدد ما إذا كان أيٌّ من التخمينات الآتية صحيحًا أو خاطئًا، وإذا كان التخمين خاطئًا، فأعط مثالًا مضادًّا.',
      '6258':
        'مراجعة تراكمية\n\n(49) أحواض سمك: اشترى باسم حوض سمكٍ صغير على شكل أسطوانة دائرية قائمة، طول قطر قاعدتها 25 cm، وارتفاعها 35 cm، أوجد حجم الماء اللازم لملء الحوض. (مهارة سابقة)\n\nأوجد محيط \\triangle ABC إذا أُعطيت إحداثيات رؤوسه في كلّ مما يأتي: (مهارة سابقة)\n\n(51) A(-3, 2), B(2, -9), C(0, -10)\n\n(50) A(1, 6), B(1, 2), C(3, 2)\n\n(52) جبر: قياس زاويتين متتامتين يساوي (16z - 9)^\\circ و (4z + 3)^\\circ. أوجد قياس كلّ منهما. (مهارة سابقة)\n\n(53) جبر: إذا علمت أن: x = 3 و y = -4 و z = -5، فأوجد قيمة: 5|x + y| - 3|2 - z|. (مهارة سابقة)',
    };
    const unitTexts = new Map(Object.entries(DB_UNITS));
    const linesOf = (id: string) => DB_UNITS[id]!.split('\n\n');
    const book: Pick<KafuoBookStructure, 'units'> = {
      units: Object.keys(DB_UNITS).map((id) => ({ ...BOOK.units[2]!, contentUnitId: id })),
    };
    const tryOf = (units: string[], questions?: Record<string, number[]>) =>
      insertAttemptQuizzes([slide('exer', 'worked_example', units)], book, {
        unitTexts,
        ...(questions ? { exerciseSlideQuestions: [questions] } : {}),
      })[0]!;

    it('6247 + 6248: Q1, Q2, Q7 carry their own unit task; the bare «(3» «(4» stay out', () => {
      const [, task47, q1, q2] = linesOf('6247');
      const [task48, q7] = linesOf('6248');
      expect(task47).toBe(
        'المثال 1 اكتب تخمينًا يصف النمط في كل متتابعة مما يأتي، ثم استعمله لإيجاد الحد التالي في كلّ منها:',
      );
      const attempt = tryOf(['6247', '6248'], { '6247': [1, 2], '6248': [7] });
      expect(attempt.keyPoints).toEqual([
        `${task47} — ${q1}`,
        `${task47} — ${q2}`,
        `${task48} — ${q7}`,
      ]);
      expect(attempt.keyPoints[1]).not.toContain('(3');
      expect(attempt.quizConfig?.questionCount).toBe(3);
      // Every question of 6247: the figure-only 3 and 4 give no statement; «تأكد» is dropped.
      const all = tryOf(['6247']);
      expect(all.keyPoints.map((point) => point.split(' — ')[1])).toEqual(
        [2, 3, 6, 7].map((index) => linesOf('6247')[index]),
      );
      expect(all.keyPoints.join(' ')).not.toContain('تأكد');
    });

    it('6249: Q11 keeps its table and both parts', () => {
      const attempt = tryOf(['6249'], { '6249': [11] });
      expect(attempt.keyPoints).toEqual([linesOf('6249').join(' ')]);
      expect(attempt.keyPoints[0]).toContain('5 2017 7.2 2018 9.2 2019 14.1 2020');
    });

    it('6253: Q34 keeps its parts and table, never the Q35–41 task', () => {
      const [, q34, a, b, table] = linesOf('6253');
      const attempt = tryOf(['6253'], { '6253': [34] });
      expect(attempt.keyPoints).toEqual([[q34, a, b, table].join(' ')]);
      expect(attempt.keyPoints[0]).not.toContain('حدد ما إذا كان');
      expect(attempt.keyPoints[0]).not.toContain('المثال 3');
    });

    it('6250: both counterexample questions carry the unit task', () => {
      const [task, q12, q13] = linesOf('6250');
      expect(tryOf(['6250']).keyPoints).toEqual([`${task} — ${q12}`, `${task} — ${q13}`]);
    });

    it('6258: the perimeter stem is the task of Q51, Q50 only, never Q49, Q52 or Q53', () => {
      const [, q49, stem, q51, q50, q52, q53] = linesOf('6258');
      const attempt = tryOf(['6258']);
      expect(attempt.keyPoints).toEqual([q49, `${stem} — ${q51}`, `${stem} — ${q50}`, q52, q53]);
      expect(attempt.quizConfig?.questionCount).toBe(4);
    });
  });

  it('review of f5df1233: margin headers, a bare «(٤)», titles, and verse orphans', () => {
    const tryOf = (text: string, questions?: number[]) =>
      insertAttemptQuizzes([slide('exer', 'worked_example', ['6247'])], BOOK, {
        unitTexts: new Map([['6247', text]]),
        ...(questions ? { exerciseSlideQuestions: [{ '6247': questions }] } : {}),
      })[0]!.keyPoints;
    // «المثالان N، M» and «الأمثلة N–M» before a number, like «المثال N».
    expect(
      tryOf(['المثالان 1، 2 (3 أوجد الحد التالي', '(٤)', 'الأمثلة 4–6 7) أوجد المجموع'].join('\n')),
    ).toEqual(['المثالان 1، 2 (3 أوجد الحد التالي', 'الأمثلة 4–6 7) أوجد المجموع']);
    // A section title ends the shared task and joins nothing.
    expect(
      tryOf(['اكتب كل عدد مما يأتي:', '(1 خمسة', 'مهارات التفكير العليا', '(2 تبرير'].join('\n')),
    ).toEqual(['اكتب كل عدد مما يأتي: — (1 خمسة', '(2 تبرير']);
    // A verse question's numbered line is removed with its verse; its parts stay orphaned.
    const verse = '﴿قُلْ هُوَ اللَّهُ أَحَدٌ﴾';
    const gap = withoutSacredItems(
      [
        '(4 عيّن الفاعل في الجملة: كتب الطالبُ الدرسَ.',
        `(5 ${verse}`,
        '(a استخرج المبتدأ.',
        '(b استخرج الخبر.',
        '(6 عيّن المفعول به في الجملة: قرأ عليٌّ الكتابَ.',
      ].join('\n'),
    );
    expect(gap).not.toContain('(5');
    expect(tryOf(gap, [4])).toEqual(['(4 عيّن الفاعل في الجملة: كتب الطالبُ الدرسَ.']);
    const last = withoutSacredItems(
      [
        '(6 عيّن في الجملة: قرأ عليٌّ الكتابَ.',
        'a) الفعل.',
        'b) الفاعل.',
        `(7 ${verse}`,
        'a) استخرج المبتدأ.',
        'b) استخرج الخبر.',
      ].join('\n'),
    );
    expect(tryOf(last)).toEqual(['(6 عيّن في الجملة: قرأ عليٌّ الكتابَ. a) الفعل. b) الفاعل.']);
  });

  it('caps an attempt at four questions and falls back to the slide key points', () => {
    const many = [slide('t', 'check_understanding', ['6234'], ['1', '2', '3', '4', '5', '6'])];
    const [, attempt] = insertAttemptQuizzes(many, BOOK);
    expect(attempt!.quizConfig?.questionCount).toBe(4);
  });

  it('never inserts an attempt a resumed run already dropped (g5.v11 review finding 9)', () => {
    const lesson = [slide('t', 'check_understanding', ['6234'])];
    expect(insertAttemptQuizzes(lesson, BOOK).map((outline) => outline.id)).toEqual([
      't',
      `t${ATTEMPT_OUTLINE_SUFFIX}`,
    ]);
    const resumed = insertAttemptQuizzes(lesson, BOOK, {
      skipAttemptIds: new Set([`t${ATTEMPT_OUTLINE_SUFFIX}`]),
    });
    expect(resumed).toBe(lesson);
  });

  it('W4 (g5.v13): injects attempt quiz before solution slide from book lines when no check slide exists', () => {
    const solOnly = [slide('sol1', 'worked_example', ['6234'], ['الحل السري: 42'])];
    const withAttempt = insertAttemptQuizzes(solOnly, BOOK, {
      lessonBudget: true,
      bookTextOnly: true,
      unitTexts: new Map([['6234', '1A) اكتب معادلة المستقيم بصيغة الميل والمقطع.']]),
    });
    expect(withAttempt.map((o) => `${o.type}:${o.id}`)).toEqual([
      `quiz:sol1${ATTEMPT_OUTLINE_SUFFIX}`,
      'slide:sol1',
    ]);
    // Must take items from book lines, never from the solution slide's keyPoints
    expect(withAttempt[0]!.keyPoints.join(' ')).toContain('اكتب معادلة المستقيم');
    expect(withAttempt[0]!.keyPoints.join(' ')).not.toContain('42');
  });

  it('W4 (g5.v13): groups two consecutive small checks of the same book part into one attempt quiz', () => {
    const twoCheckBook = {
      units: [
        {
          contentUnitId: 'c1',
          kind: 'CHECK',
          element: 'try_it' as const,
          required: true,
          partIndex: 0,
        },
        {
          contentUnitId: 'c2',
          kind: 'CHECK',
          element: 'try_it' as const,
          required: true,
          partIndex: 0,
        },
        {
          contentUnitId: 'c3',
          kind: 'CHECK',
          element: 'try_it' as const,
          required: true,
          partIndex: 1,
        },
      ],
    };
    const samePart = [
      slide('sol1', 'worked_example', ['c1'], ['حل 1']),
      slide('sol2', 'worked_example', ['c2'], ['حل 2']),
    ];
    const grouped = insertAttemptQuizzes(samePart, twoCheckBook, {
      lessonBudget: true,
      bookTextOnly: true,
      unitTexts: new Map([
        ['c1', 'سؤال التحقق الأول'],
        ['c2', 'سؤال التحقق الثاني'],
      ]),
    });
    // One shared attempt quiz before sol1, then sol1 and sol2 each stay separate
    expect(grouped.map((o) => `${o.type}:${o.id}`)).toEqual([
      `quiz:sol1${ATTEMPT_OUTLINE_SUFFIX}`,
      'slide:sol1',
      'slide:sol2',
    ]);
    expect(grouped[0]!.sourceContentUnitIds).toEqual(['c1', 'c2']);

    // Across different parts: never grouped
    const diffPart = [
      slide('sol1', 'worked_example', ['c1'], ['حل 1']),
      slide('sol3', 'worked_example', ['c3'], ['حل 3']),
    ];
    const separate = insertAttemptQuizzes(diffPart, twoCheckBook, {
      lessonBudget: true,
      bookTextOnly: true,
      unitTexts: new Map([
        ['c1', 'سؤال 1'],
        ['c3', 'سؤال 3'],
      ]),
    });
    expect(separate.map((o) => `${o.type}:${o.id}`)).toEqual([
      `quiz:sol1${ATTEMPT_OUTLINE_SUFFIX}`,
      'slide:sol1',
      `quiz:sol3${ATTEMPT_OUTLINE_SUFFIX}`,
      'slide:sol3',
    ]);
  });

  it('F5 (g5.v13): lesson-187 shape (2 try_it checks + 6-question exercise split into 2 slides) has reserved === injected === 4', () => {
    const lesson187Book: PlanAttemptQuizBook = {
      units: [
        {
          contentUnitId: '6808',
          kind: 'CONCEPT_DEVELOPMENT',
          element: 'key_concept',
          required: true,
          partIndex: 2,
        },
        {
          contentUnitId: '6809',
          kind: 'UNDERSTANDING_CHECK',
          element: 'try_it',
          required: true,
          partIndex: 2,
        },
        {
          contentUnitId: '6812',
          kind: 'CONCEPT_DEVELOPMENT',
          element: 'key_concept',
          required: true,
          partIndex: 3,
        },
        {
          contentUnitId: '6813',
          kind: 'UNDERSTANDING_CHECK',
          element: 'try_it',
          required: true,
          partIndex: 3,
        },
        {
          contentUnitId: '6816',
          kind: 'SECTION_ASSESSMENT',
          element: 'exercise',
          required: false,
          partIndex: 4,
          exerciseUsable: false,
          exerciseUnusableReason: 'instructions_only',
        },
        {
          contentUnitId: '6818',
          kind: 'SECTION_ASSESSMENT',
          element: 'exercise',
          required: false,
          partIndex: 4,
        },
      ],
      exercisePolicy: {
        maxExercises: 6,
        minExercises: 4,
        maxExerciseSlides: 3,
        minExerciseSlides: 2,
      },
    };
    const facts = {
      '6809': { itemLabels: [], hiddenSteps: [] },
      '6813': { itemLabels: [], hiddenSteps: [] },
      '6818': { itemLabels: [], hiddenSteps: [], questionNumbers: [1, 2, 3, 4, 5, 6] },
    };
    const unitTexts = new Map([
      ['6809', 'ماذا قرأت؟ حدّد أين تتكون طبقة الأوزون في الغلاف الجوي.'],
      ['6813', 'ماذا قرأت؟ لماذا اعتُقد أن مركبات الكلوروفلوروكربون آمنة للبيئة؟'],
      [
        '6818',
        [
          'التقويم',
          '1) وضّح سبب أهمية طبقة الأوزون للكائنات الحية.',
          '2) قارن بين الأكسجين والأوزون.',
          '3) اذكر استعمالين لمركبات الكلوروفلوروكربون.',
          '4) صف كيف يتكون الأوزون في الستراتوسفير.',
          '5) فسّر المقصود بثقب الأوزون.',
          '6) استنتج سبب ارتفاع تركيز مركبات CFCs في الغلاف الجوي.',
        ].join('\n'),
      ],
    ]);

    const selection = selectExercises(lesson187Book, facts)!;
    expect(selection.slides).toEqual([['6818'], ['6818']]);

    const outlines = [
      slide('c2', 'explanation', ['6808']),
      slide('sol-6809', 'worked_example', ['6809'], ['الحل: في الستراتوسفير']),
      slide('c3', 'explanation', ['6812']),
      slide('sol-6813', 'worked_example', ['6813'], ['الحل: لأنها مستقرة وغير سامة']),
      slide('ex-1', 'worked_example', ['6818'], ['حل 1–3']),
      slide('ex-2', 'worked_example', ['6818'], ['حل 4–6']),
    ];

    const withAttempts = insertAttemptQuizzes(outlines, lesson187Book, {
      lessonBudget: true,
      bookTextOnly: true,
      facts,
      unitTexts,
      exerciseSlideQuestions: selection.slideQuestions,
    });
    const injectedCount = withAttempts.filter(isAttemptOutline).length;
    const reservedWithFacts = planAttemptQuizCount(lesson187Book, { facts, lessonBudget: true });
    const reservedFromTexts = planAttemptQuizCount(lesson187Book, {
      unitTexts,
      lessonBudget: true,
    });

    expect(injectedCount).toBe(4);
    expect(reservedWithFacts).toBe(injectedCount);
    expect(reservedFromTexts).toBe(injectedCount);
  });

  it('F5 (g5.v13): planAttemptQuizCount matches W4 grouped same-part checks and keeps cross-part checks separate', () => {
    const samePartBook: PlanAttemptQuizBook = {
      units: [
        { contentUnitId: 'u1', kind: 'CORE', element: 'key_concept', required: true, partIndex: 0 },
        { contentUnitId: 'c1', kind: 'CHECK', element: 'try_it', required: true, partIndex: 0 },
        { contentUnitId: 'c2', kind: 'CHECK', element: 'try_it', required: true, partIndex: 0 },
      ],
    };
    const samePartTexts = new Map([
      ['c1', 'سؤال التحقق الأول'],
      ['c2', 'سؤال التحقق الثاني'],
    ]);
    const samePartOutlines = [
      slide('u1-slide', 'explanation', ['u1']),
      slide('sol1', 'worked_example', ['c1'], ['حل 1']),
      slide('sol2', 'worked_example', ['c2'], ['حل 2']),
    ];
    const injectedSamePart = insertAttemptQuizzes(samePartOutlines, samePartBook, {
      lessonBudget: true,
      bookTextOnly: true,
      unitTexts: samePartTexts,
    }).filter(isAttemptOutline).length;
    const reservedSamePart = planAttemptQuizCount(samePartBook, {
      unitTexts: samePartTexts,
      lessonBudget: true,
    });
    expect(injectedSamePart).toBe(1);
    expect(reservedSamePart).toBe(injectedSamePart);

    // Large check (> 2 items) in the same part cannot be grouped -> stays 2
    const largeCheckFacts = {
      c1: { itemLabels: ['1A', '1B', '1C'], hiddenSteps: [] },
      c2: { itemLabels: ['2A'], hiddenSteps: [] },
    };
    const partMap = new Map<string, number | undefined>([
      ['c1', 0],
      ['c2', 0],
    ]);
    expect(canGroupSmallSamePartChecks(['c1'], ['c2'], partMap, largeCheckFacts)).toBe(false);
    const injectedLarge = insertAttemptQuizzes(samePartOutlines, samePartBook, {
      lessonBudget: true,
      bookTextOnly: true,
      facts: largeCheckFacts,
      unitTexts: samePartTexts,
    }).filter(isAttemptOutline).length;
    expect(planAttemptQuizCount(samePartBook, { facts: largeCheckFacts, lessonBudget: true })).toBe(
      injectedLarge,
    );
    expect(injectedLarge).toBe(2);

    // Across different parts: never grouped -> reserved === injected === 2
    const diffPartBook: PlanAttemptQuizBook = {
      units: [
        { contentUnitId: 'c1', kind: 'CHECK', element: 'try_it', required: true, partIndex: 0 },
        { contentUnitId: 'c3', kind: 'CHECK', element: 'try_it', required: true, partIndex: 1 },
      ],
    };
    const diffPartTexts = new Map([
      ['c1', 'سؤال 1'],
      ['c3', 'سؤال 3'],
    ]);
    const diffPartOutlines = [
      slide('sol1', 'worked_example', ['c1'], ['حل 1']),
      slide('sol3', 'worked_example', ['c3'], ['حل 3']),
    ];
    const injectedDiffPart = insertAttemptQuizzes(diffPartOutlines, diffPartBook, {
      lessonBudget: true,
      bookTextOnly: true,
      unitTexts: diffPartTexts,
    }).filter(isAttemptOutline).length;
    const reservedDiffPart = planAttemptQuizCount(diffPartBook, {
      unitTexts: diffPartTexts,
      lessonBudget: true,
    });
    expect(injectedDiffPart).toBe(2);
    expect(reservedDiffPart).toBe(injectedDiffPart);
  });
});

it('math-board-37 and later send only the independent invitation budget to an inserted quiz', () => {
  const solution: SceneOutline = {
    ...OUTLINES[3]!,
    pacing: {
      targetDurationSeconds: 90,
      explanationDepth: 'detailed',
      focusOn: 'private',
      highlight: { kind: 'figure', target: 'private label' },
      thinkingPauses: [],
      examples: [{
        exampleIndex: 1, exampleGroupId: 'g1', sourceContentUnitId: 'a', explanationDepth: 'concise',
        targetDurationSeconds: 80, focusOn: 'private', highlight: null, thinkingPauses: [],
        firstUse: { outlineId: 'private', exampleIndex: 1, focusOn: 'private' },
        postAttemptRecall: 'private method',
      }],
      attempt: { targetDurationSeconds: 7, explanationDepth: 'concise' },
    },
  };
  const [quiz, after] = insertAttemptQuizzes([solution], BOOK);
  expect(quiz?.pacing).toEqual({
    ...solution.pacing!.attempt,
    focusOn: '',
    highlight: null,
    examples: [],
  });
  expect(JSON.stringify(quiz)).not.toContain('private');
  expect(after).toEqual({ ...solution, order: 2 });
});
