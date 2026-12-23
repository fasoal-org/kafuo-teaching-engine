import { describe, expect, it } from 'vitest';

import type { BookFact, FactUnit } from '@/lib/server/teaching-package/book-fact-coverage';
import {
  factQuizReferences,
  verifyCheckQuizKeys,
} from '@/lib/server/teaching-package/check-quiz-keys';
import type {
  BoundAssessment,
  QuizBinding,
} from '@/lib/server/teaching-package/math-planner-assessment';
import {
  boundQuizReferences,
  boundQuizSourceUnits,
  evidenceOf,
  sealed,
  type AssessmentEvidence,
} from '@/lib/server/teaching-package/math-planner-evidence';
import type { KeyedGuideItem } from '@/lib/server/teaching-package/guide-answers';
import type { AssessmentFigure } from '@/lib/server/teaching-package/math-planner-figures';
import {
  askedItem,
  askedReference,
  asksConcept,
  explainReference,
  keyedOnReference,
} from '@/lib/server/teaching-package/math-planner-identity';
import { shortDigest } from '@/lib/server/teaching-package/math-planner-items';
import { mathLesson } from '@/tests/fixtures/math-planner-lesson';

const lesson = mathLesson();
const evidence: AssessmentEvidence = lesson.evidence;

const OWNER = { objectiveRef: 'lo-1', assessmentPosition: 2 };
/** An entry bound the way the pools authorize it: the whole entry, by the one reading of it. */
const bound = (
  ref: string,
  entry: Omit<BoundAssessment, 'ref' | 'evidence'>,
  from: AssessmentEvidence = evidence,
): BoundAssessment => ({ ref, ...entry, evidence: evidenceOf(entry, OWNER, from)!.digest });
const boundItem = (unitId: string, label: string, from?: AssessmentEvidence) =>
  bound(
    `ref-${unitId}-${label}`,
    {
      priority: 1,
      use: 'application',
      unitIds: [unitId],
      identity: { kind: 'item', unitId, label },
      part: 1,
    },
    from,
  );
const bindingOf = (...items: BoundAssessment[]): QuizBinding =>
  sealed({
    outlineId: 'q-1',
    ...OWNER,
    items,
    points: items.map((_, index) => `purpose ${index + 1}`),
  });
const choice = (question: string, right: string, ...wrong: string[]) => ({
  id: 'x',
  type: 'single' as const,
  question,
  options: [right, ...wrong].map((label, index) => ({ value: 'ABCD'[index]!, label })),
  answer: ['A'],
});
const slope = (points: string, right = '3') =>
  choice(`ما ميل المستقيم المار بالنقطتين ${points}؟`, right, '4', '5');

describe('whether a question asks its own item', () => {
  /** Instruction, the item's own words, the other items of the unit. */
  type Item = readonly [instruction: string, own: string, others?: readonly string[]];
  const value: Item = ['أوجد قيمة كل مما يأتي:', '2 + 3', ['2 × 2 + 1', '3 - 2']];
  const line: Item = [
    'اكتب بصيغة الميل والمقطع معادلة المستقيم المعطى ميله ومقطع المحور y له في كل مما يأتي، ثم مثله بيانيا:',
    'm = -\\frac{3}{2}, b = 5',
    ['m = \\frac{1}{2}, b = -1', 'm = 4, b = -3'],
  ];
  const angles: Item = [
    '',
    'إذا كانت \\angle 3 و \\angle 4 متقابلتين بالرأس، وكان m\\angle 3 = (6x + 2)^\\circ و m\\angle 4 = (8x - 14)^\\circ، فأوجد m\\angle 3 و m\\angle 4. برر خطوات حلك.',
  ];
  const two: Item = ['', 'إذا كان 2x + y = 7 و x - y = 2، فأوجد قيمة x.'];
  const club: Item = [
    'يدفع سلمان بموجب العرض الأول اشتراكا قدره 100 ريال بالإضافة إلى 10 ريالات عن كل زيارة.',
    'اكتب معادلة تمثل التكلفة الشهرية.',
  ];
  const parallel: Item = [
    '',
    'اكتب بصيغة الميل والمقطع معادلة المستقيم الذي يمر بالنقطة (-1, 5)، ويوازي المستقيم الذي معادلته y = 4x - 5.',
    ['اكتب بصيغة الميل والمقطع معادلة المستقيم العمودي على y = -2x + 6، والمار بالنقطة (2, 3).'],
  ];
  const condition: Item = [
    'اكتب جميع الزوايا المرقمة التي تحقق الشرط المعطى في كل مما يأتي:',
    'قياساتها أقل من m\\angle 4.',
    ['قياساتها أكبر من m\\angle 4.', 'قياساتها أقل من m\\angle 9.'],
  ];
  const evaluate: Item = [
    'إذا كانت f(x) = \\frac{2x + 3}{x^2 - 2x + 1}، فأوجد قيمة الدالة في كل مما يأتي:',
    'f(6x)',
    ['f(12)', 'f(-3a + 8)'],
  ];
  const figure: Item = [
    '',
    'في الشكل المجاور إذا كان \\triangle RSV \\cong \\triangle TVS، فأوجد قيمة كل من x, y.',
  ];
  const interval: Item = [
    'اكتب كلا من المجموعات الآتية باستعمال رمز الفترة:',
    '-4 \\le y < -1',
    ['a \\ge -3'],
  ];
  const domain: Item = ['حدد مجال كل من الدوال الآتية:', 'g(x) = \\frac{8x}{\\sqrt{2x + 6}}'];
  const words: Item = [
    '',
    'أي العبارات الآتية تصف العلاقة بين قطري المستطيل وأضلاعه المتجاورة؟',
    ['أي العبارات الآتية تصف العلاقة بين قطري المعين وزواياه المتقابلة؟'],
  ];

  it.each<[string, Item, string]>([
    ['the item’s own expression', value, 'ما قيمة 2 + 3؟'],
    ['Arabic-Indic digits and no spaces', value, 'أوجد قيمة ٢+٣'],
    [
      'plain fractions and any minus',
      line,
      'ما معادلة المستقيم بصيغة الميل والمقطع إذا كان m = −3/2 وb = 5؟',
    ],
    ['words for the symbols', line, 'ما معادلة المستقيم الذي ميله -3/2 ومقطع المحور y له 5؟'],
    [
      'its givens in another order',
      line,
      'مستقيم مقطع المحور y له 5 وميله $-\\frac{3}{2}$. اكتب معادلته بصيغة الميل والمقطع.',
    ],
    [
      'words for angle notation',
      angles,
      'إذا كانت الزاويتان 3 و4 متقابلتين بالرأس، وكان قياس الزاوية 3 يساوي (6x + 2)°، وقياس الزاوية 4 يساوي (8x – 14)°، فما قياس كل منهما؟',
    ],
    ['Arabic variables', two, 'إذا كان ٢س + ص = ٧، وكان س − ص = ٢، فما قيمة س؟'],
    [
      'a story in fewer words',
      club,
      'يدفع سلمان في العرض الأول 100 ريال اشتراكا، و10 ريالات عن كل زيارة. ما المعادلة التي تمثل التكلفة الشهرية؟',
    ],
    [
      'a relation as a symbol',
      parallel,
      'ما معادلة المستقيم المار بالنقطة (−1، 5) والموازي للمستقيم y = 4x − 5 بصيغة الميل والمقطع؟',
    ],
    [
      'a condition as its request',
      condition,
      'ما جميع الزوايا المرقمة التي قياساتها أقل من قياس ∠4؟',
    ],
    ['a function’s value', evaluate, 'إذا كانت f(x) = (2x + 3)/(x² − 2x + 1)، فما قيمة f(6x)؟'],
    ['its question number', value, '(3) أوجد قيمة 2 + 3.'],
    [
      'words alone, nearly as printed',
      words,
      'أي عبارة مما يأتي تصف العلاقة بين قطري المستطيل وأضلاعه المتجاورة؟',
    ],
    // A set («المجموعة») is no sum («المجموع»).
    ['a set in interval notation', interval, 'ما رمز الفترة للمجموعة −4 ≤ y < −1؟'],
    [
      'a printed inequality called one',
      interval,
      'اكتب مجموعة قيم المتباينة −4 ≤ y < −1 باستعمال رمز الفترة.',
    ],
    ['a root under a slash', domain, 'ما مجال الدالة g(x) = 8x/√(2x + 6)؟'],
  ])('accepts %s', (_name, [instruction, own, others = []], stem) => {
    expect(askedItem(stem, own, others, instruction)).toBe('bound');
  });

  it.each<[string, Item, string]>([
    ['another expression of the same value', value, 'ما قيمة 2 × 2 + 1؟'],
    ['the same numbers with another operation', value, 'ما قيمة 2 × 3؟'],
    ['the same numbers the other way round', ['أوجد قيمة:', '7 - 3'], 'ما قيمة 3 - 7؟'],
    ['another sign', line, 'ما معادلة المستقيم الذي ميله 3/2 ومقطع المحور y له 5؟'],
    ['the other bound of a set', interval, 'ما رمز الفترة للمجموعة −4 < y ≤ −1؟'],
    ['a root of something else', domain, 'ما مجال الدالة g(x) = 8x/√(2x − 6)؟'],
    ['the whole under the root', domain, 'ما مجال الدالة g(x) = √(8x/(2x + 6))؟'],
    [
      'its values on each other’s quantities',
      line,
      'ما معادلة المستقيم الذي ميله 5 ومقطع المحور y له -3/2؟',
    ],
    ['another variable', two, 'إذا كان 2x + y = 7 و x - y = 2، فما قيمة y؟'],
    ['another target', line, 'ما ميل المستقيم الذي m = -3/2 و b = 5؟'],
    [
      'one of its two targets',
      angles,
      'إذا كانت الزاويتان 3 و4 متقابلتين بالرأس، وكان قياس الزاوية 3 يساوي (6x + 2)°، وقياس الزاوية 4 يساوي (8x - 14)°، فما قياس الزاوية 3؟',
    ],
    [
      'the way, not the value',
      angles,
      'إذا كانت الزاويتان 3 و4 متقابلتين بالرأس، وكان قياس الزاوية 3 يساوي (6x + 2)°، وقياس الزاوية 4 يساوي (8x - 14)°، فكيف نجد قياس كل منهما؟',
    ],
    [
      'another relation',
      angles,
      'إذا كانت الزاويتان 3 و4 متكاملتين، وكان قياس الزاوية 3 يساوي (6x + 2)°، وقياس الزاوية 4 يساوي (8x - 14)°، فما قياس كل منهما؟',
    ],
    [
      'the same relation of two other angles',
      angles,
      'إذا كانت الزاويتان 3 و5 متقابلتين بالرأس، وكان قياس الزاوية 3 يساوي (6x + 2)°، وقياس الزاوية 4 يساوي (8x - 14)°، فما قياس كل منهما؟',
    ],
    [
      'one of two offers in place of both',
      [
        'يقارن سلمان بين عرضين: يدفع في العرض الأول 100 ريال اشتراكا، ويدفع في العرض الثاني 150 ريالا.',
        'أوجد الفرق بين العرضين.',
      ],
      'يدفع سلمان في العرض الثاني 100 ريال اشتراكا، ويدفع في العرض الثاني 150 ريالا. أوجد الفرق بين العرضين.',
    ],
    [
      'perpendicular for parallel',
      parallel,
      'ما معادلة المستقيم المار بالنقطة (-1, 5) والعمودي على المستقيم y = 4x - 5 بصيغة الميل والمقطع؟',
    ],
    [
      'another form',
      parallel,
      'ما معادلة المستقيم المار بالنقطة (-1, 5) والموازي للمستقيم y = 4x - 5 بصيغة الميل ونقطة؟',
    ],
    [
      'a point the other way round',
      parallel,
      'ما معادلة المستقيم المار بالنقطة (5, -1) والموازي للمستقيم y = 4x - 5 بصيغة الميل والمقطع؟',
    ],
    ['the opposite condition', condition, 'ما جميع الزوايا المرقمة التي قياساتها أكبر من قياس ∠4؟'],
    [
      'another unit',
      club,
      'يدفع سلمان في العرض الأول 100 دقيقة اشتراكا، و10 ريالات عن كل زيارة. ما المعادلة التي تمثل التكلفة الشهرية؟',
    ],
    [
      'a story’s values changed over',
      club,
      'يدفع سلمان في العرض الأول اشتراكا قدره 10 ريالات بالإضافة إلى 100 ريال عن كل زيارة. ما المعادلة التي تمثل التكلفة الشهرية؟',
    ],
    ['a given left out', two, 'إذا كان 2x + y = 7، فما قيمة x؟'],
    ['a given of its own', value, 'ما قيمة 2 + 3 إذا كان x = 4؟'],
    ['a sibling’s expression', evaluate, 'إذا كانت f(x) = (2x + 3)/(x² − 2x + 1)، فما قيمة f(12)؟'],
    ['a sibling’s words', words, 'أي العبارات تصف العلاقة بين قطري المعين وزواياه المتقابلة؟'],
    [
      'an added negation',
      words,
      'أي العبارات الآتية لا تصف العلاقة بين قطري المستطيل وأضلاعه المتجاورة؟',
    ],
  ])('refuses %s', (_name, [instruction, own, others = []], stem) => {
    expect(askedItem(stem, own, others, instruction)).not.toBe('bound');
  });

  it('says it cannot prove what the item does not print', () => {
    // Values read off a picture: nobody here can say they are the picture's.
    expect(
      askedItem(
        'إذا كان المثلثان RSV وTVS متطابقين، وكان RS = 2y - 1 وTV = 24، فما قيمتا x وy؟',
        figure[1],
        [],
      ),
    ).toBe('unproven');
    // Words only, and none of its own words kept.
    expect(askedItem('أي العبارات صحيحة؟', 'قارن بين الميلين المعطيين', [])).not.toBe('bound');
    // Bare givens with no request printed anywhere.
    expect(
      askedItem('ما ميل المستقيم المار بالنقطتين (1, 2)، (3, 8)؟', '(1, 2)، (3, 8)', []),
    ).not.toBe('bound');
  });
});

/** One approved item, alone in its unit, checked the way a run checks a written quiz. */
function oneItem(
  text: string,
  answer: KeyedGuideItem['answer'],
  figures: readonly AssessmentFigure[] = [],
) {
  const from: AssessmentEvidence = {
    guide: {
      keyed: [
        {
          contentUnitId: '77',
          label: '1',
          element: 'try_it',
          number: 1,
          letter: null,
          display: '1',
          answer,
        },
      ],
    },
    guideItems: [{ contentUnitId: '77', label: '1', status: 'approved', answer }],
    unitTexts: new Map([['77', `تحقق من فهمك\n1) ${text}`]]),
    factUnits: [],
    figures,
  };
  const references = boundQuizReferences(bindingOf(boundItem('77', '1', from)), from);
  const [reference] = references;
  return {
    reference: reference!,
    /** The questions a run keeps of these. */
    kept: (question: ReturnType<typeof choice>, analysis = '') => {
      const written = { ...question, analysis, reference: 'ITEM_1' };
      return verifyCheckQuizKeys([written], references, {
        identityOf: (stem, entry, whole) => askedReference(stem, entry, from, whole),
      }).verified.length;
    },
    read: (stem: string, entry = reference!) => explainReference(stem, entry, from),
  };
}

describe('a changed question with the approved answer', () => {
  it.each<[string, string, number, string, string]>([
    [
      'says one of the data twice',
      'أوجد متوسط القيم 2، 4، 6.',
      4,
      'ما متوسط القيم 2، 4، 6؟',
      'ما متوسط القيم 2، 4، 4، 6؟',
    ],
    [
      'drops the unit of measure',
      'أوجد طول ضلع مربع مساحته 16 سم².',
      4,
      'ما طول ضلع مربع مساحته 16 سم²؟',
      'ما طول ضلع مربع مساحته 16؟',
    ],
    [
      'adds a unit of measure',
      'أوجد طول ضلع مربع مساحته 16.',
      4,
      'ما طول ضلع مربع مساحته 16؟',
      'ما طول ضلع مربع مساحته 16 سم²؟',
    ],
    [
      'changes the power of the unit',
      'أوجد طول ضلع مربع مساحته 16 سم².',
      4,
      'ما طول ضلع مربع مساحته 16 سنتيمترًا مربعًا؟',
      'ما طول ضلع مربع مساحته 16 سم؟',
    ],
    [
      'adds an assumption in words nobody listed',
      'أوجد محيط مربع طول ضلعه 1.',
      4,
      'ما محيط مربع طول ضلعه 1؟',
      'ما محيط مربع طول ضلعه 1 بعد تكبيره؟',
    ],
    [
      'writes another operation of the same value',
      'أوجد قيمة 2 + 2.',
      4,
      'ما ناتج جمع العددين 2 و 2؟',
      'ما ناتج ضرب العددين 2 و 2؟',
    ],
  ])('is not kept when it %s', (_name, text, answer, right, wrong) => {
    const { kept } = oneItem(text, { type: 'number', value: answer });
    expect(kept(choice(right, String(answer), '5', '6'))).toBe(1);
    expect(kept(choice(wrong, String(answer), '5', '6'))).toBe(0);
  });

  it('R3-core keeps the sign of an expression, and reads a list mark as none', () => {
    const items: [printed: string, answer: number, turned: string[], same: string[]][] = [
      [
        'أوجد قيمة x إذا كان 2x = 8.',
        4,
        ['أوجد قيمة x إذا كان\n\\(- 2x = 8\\)', 'أوجد قيمة x إذا كان\n- 2x = 8'],
        ['أوجد قيمة x إذا كان\n\\(2x = 8\\)', '- أوجد قيمة x إذا كان 2x = 8'],
      ],
      [
        'أوجد ناتج 4 + 3.',
        7,
        ['أوجد ناتج\n\\(- 4 + 3\\)', 'أوجد ناتج\n- 4 + 3', 'أوجد ناتج − ٤ + ٣'],
        ['أوجد ناتج\n\\(4 + 3\\)', '- أوجد ناتج 4 + 3', '• أوجد ناتج ٤ + ٣'],
      ],
      [
        'أوجد ناتج 12 - 5.',
        7,
        ['أوجد ناتج\n\\(- 12 - 5\\)', 'أوجد ناتج - ١٢ - ٥'],
        ['أوجد ناتج\n\\(12 - 5\\)', '- أوجد ناتج ١٢ - ٥'],
      ],
    ];
    for (const [printed, value, turned, same] of items) {
      const { kept } = oneItem(printed, { type: 'number', value });
      const count = (stem: string) => kept(choice(stem, String(value), '15', '16'));
      expect(turned.map(count)).toEqual(turned.map(() => 0));
      expect(same.map(count)).toEqual(same.map(() => 1));
    }
  });

  it('takes a dash after the question’s number for its label only before a word', () => {
    const own = 'إذا كان x + 2 = 8، فأوجد قيمة x';
    expect(askedItem(`Q 5 - ${own}`, own, [])).toBe('bound');
    expect(askedItem('Q 5 - x + 2 = 8، أوجد قيمة x', own, [])).not.toBe('bound');
  });

  it('reads the sign before a bracket of words', () => {
    const own = 'أوجد قيمة (الطول + العرض)';
    expect(askedItem(own, own, [])).toBe('bound');
    expect(askedItem('أوجد قيمة -(الطول + العرض)', own, [])).not.toBe('bound');
  });

  it('R3-core refuses the right question and key beside an explanation of another task', () => {
    const mean = oneItem('أوجد متوسط القيم 2، 4، 6.', { type: 'number', value: 4 });
    const sum = oneItem('أوجد قيمة 2 + 2.', { type: 'number', value: 4 });
    const asMean = (analysis: string) =>
      mean.kept(choice('ما متوسط القيم 2، 4، 6؟', '4', '5', '6'), analysis);
    const asSum = (analysis: string) =>
      sum.kept(choice('ما ناتج جمع العددين 2 و 2؟', '4', '5', '6'), analysis);
    expect(
      [
        'نرتب القيم 2، 4، 6 فيكون الوسيط 4.',
        'مدى القيم 6 - 2 = 4.',
        '(2 + 4 + 4 + 6) ÷ 4 = 4.',
        'الإجابة هي 5 لأن 2 + 3 = 5.',
      ].map(asMean),
    ).toEqual([0, 0, 0, 0]);
    expect(['نضرب: 2 × 2 = 4.', 'الإجابة هي 5.'].map(asSum)).toEqual([0, 0]);
    // Sound explanations, in steps, in words, with a mistake to avoid, or none at all.
    expect(
      [
        'نجمع القيم: 2 + 4 + 6 = 12، ثم نقسم على 3 فنحصل على 4.',
        'المتوسط هو مجموع القيم مقسومًا على عددها، وليس الوسيط.',
        '',
      ].map(asMean),
    ).toEqual([1, 1, 1]);
    expect(['العددان متساويان: 2 + 2 = 4.', 'الإجابة هي 4.'].map(asSum)).toEqual([1, 1]);
  });

  it('keeps a sum asked in words, its numbers in either order', () => {
    const { read } = oneItem('أوجد قيمة 2 + 3.', { type: 'number', value: 5 });
    for (const stem of ['ما ناتج جمع العددين 2 و 3؟', 'ما ناتج جمع 3 و2؟', 'ما قيمة 3 + 2؟'])
      expect(read(stem).verdict).toBe('bound');
    // Which is taken from which is not said, and a sign after a sign is another expression.
    for (const stem of ['ما الفرق بين 2 و 3؟', 'ما قيمة 2 - (-3)؟'])
      expect(read(stem).verdict).not.toBe('bound');
  });

  describe('about a figure', () => {
    const text =
      'في الشكل المجاور إذا كانت \\angle 3 و \\angle 4 متقابلتين بالرأس، وكان m\\angle 3 = 50^\\circ، فأوجد m\\angle 4.';
    const stem = (extra: string) =>
      `في الشكل المجاور إذا كانت الزاويتان 3 و4 متقابلتين بالرأس${extra}، وكان قياس الزاوية 3 يساوي 50°، فما قياس الزاوية 4؟`;
    const answer = { type: 'number' as const, value: 50, unit: '°' };
    const figure = (rest: Partial<AssessmentFigure>): AssessmentFigure => ({
      id: 'fig-1',
      sha256: 'a',
      sourceContentUnitIds: ['77'],
      ...rest,
    });
    const named = 'تمرين 1: الزوايا 1 و2 و3 و4';

    it.each<[string, readonly AssessmentFigure[], string, string]>([
      ['its own words', [], '', 'bound'],
      ['an angle no figure is there to show', [], '، والزاويتان 1 و2', 'unproven'],
      ['an angle its figure does not name', [figure({})], '، والزاويتان 1 و2', 'unproven'],
      [
        'an angle its own caption names',
        [figure({ caption: named })],
        '، والزاويتان 1 و2',
        'bound',
      ],
      [
        'an angle only another item’s caption names',
        [figure({ caption: named.replace('تمرين 1', 'تمرين 9') })],
        '، والزاويتان 1 و2',
        'unproven',
      ],
      [
        'an angle only another unit’s figure names',
        [figure({ caption: named, sourceContentUnitIds: ['78'] })],
        '، والزاويتان 1 و2',
        'unproven',
      ],
      // The number 12 is not the numbers 1 and 2.
      [
        'an angle spelled with the caption’s digits',
        [figure({ caption: named })],
        '، والزاوية 12',
        'unproven',
      ],
    ])('reads %s', (_name, figures, extra, verdict) => {
      expect(oneItem(text, answer, figures).read(stem(extra)).verdict).toBe(verdict);
    });

    it('takes a name from the caption and never a relation', () => {
      const { read, kept } = oneItem(text, answer, [figure({ caption: `${named}، ∠99 قائمة` })]);
      for (const extra of ['، وكانت ∠99 قائمة', '، وكانت ∠3 قائمة', '، وكانت ∠1 و∠2 متكاملتين'])
        expect(read(stem(extra)).verdict).not.toBe('bound');
      expect(kept(choice(stem(''), '50°', '40°'))).toBe(1);
      expect(kept(choice(stem('، وكانت ∠99 قائمة'), '50°', '40°'))).toBe(0);
    });

    it('reads the figure the item was bound with when the reference names it', () => {
      const { read, reference } = oneItem(text, answer, [
        figure({ caption: 'الزوايا 1 و2 و3 و4' }),
      ]);
      expect(read(stem('، والزاويتان 1 و2')).verdict).toBe('unproven');
      const withFigure = { ...reference, figureIds: ['fig-1'] };
      expect(read(stem('، والزاويتان 1 و2'), withFigure).verdict).toBe('bound');
      expect(read(stem('، والزاويتان 1 و2'), { ...reference, figureIds: ['fig-2'] }).verdict).toBe(
        'unproven',
      );
    });
  });
});

describe('the key of a bound question', () => {
  const keyed = (answer: KeyedGuideItem['answer'], ...options: [string, ...string[]]) => {
    const { reference } = oneItem('أوجد قيمة x.', answer);
    return (rest: { answer?: string[]; values?: string[] } = {}) => {
      const question = choice('ما قيمة x؟', ...options);
      return keyedOnReference(
        {
          ...question,
          options: question.options.map((option, index) => ({
            ...option,
            value: rest.values?.[index] ?? option.value,
          })),
          answer: rest.answer ?? question.answer,
        },
        reference,
      );
    };
  };

  it('is one option that is exactly the approved answer', () => {
    const three = keyed({ type: 'number', value: 3 }, '3', '4', '5');
    expect(three()).toBe(true);
    expect(three({ answer: ['B'] })).toBe(false);
    expect(three({ answer: [] })).toBe(false);
    expect(three({ answer: ['A', 'B'] })).toBe(false);
    // A second key that names no option is still a second key.
    expect(three({ answer: ['A', 'Z'] })).toBe(false);
    expect(three({ values: ['A', 'A', 'B'] })).toBe(false);
  });

  it.each<[string, KeyedGuideItem['answer'], string, string]>([
    ['a number near it', { type: 'number', value: 100 }, '100', '100.5'],
    ['its unit missing', { type: 'number', value: 5, unit: 'سم' }, '5 سم', '5'],
    ['another unit', { type: 'number', value: 5, unit: 'سم' }, '5 cm', '5 م'],
    ['a unit it does not have', { type: 'number', value: 5 }, '5', '5 سم'],
    [
      'an interval closed at the other end',
      { type: 'text', value: '[-4, -1)' },
      '[-4, -1)',
      '(-4, -1]',
    ],
    ['a point for a line', { type: 'text', value: 'n' }, 'n', 'N'],
    [
      'an equation of another sign',
      { type: 'text', value: 'y = 4x - 3' },
      'y = 4x - 3',
      'y = 4x + 3',
    ],
    ['the number without its sign', { type: 'number', value: -5 }, '- 5', '5'],
    ['a sign the number does not have', { type: 'number', value: 5 }, '5', '\\(- 5\\)'],
    [
      'a fraction without its sign',
      { type: 'number', value: -0.5 },
      '\\(-\\frac{1}{2}\\)',
      '\\(\\frac{1}{2}\\)',
    ],
    ['a relation turned round', { type: 'text', value: 'x \\le 3' }, 'x \\le 3', 'x \\ge 3'],
  ])('does not take %s', (_name, answer, right, wrong) => {
    expect(keyed(answer, right, 'الإجابة غير موجودة')()).toBe(true);
    expect(keyed(answer, wrong, 'الإجابة غير موجودة')()).toBe(false);
  });

  it('is alone: no other option states the answer in another form', () => {
    const answer = { type: 'text' as const, value: 'y = 4x + 9' };
    expect(keyed(answer, 'y = 4x + 9', 'y = 4x - 9')()).toBe(true);
    expect(keyed(answer, 'y = 4x + 9', 'y = 9 + 4x')()).toBe(false);
    // The other relation is a wrong option, and the same one read from its other end is not.
    const most = { type: 'text' as const, value: 'x \\le 3' };
    expect(keyed(most, 'x \\le 3', 'x \\ge 3', 'x < 3')()).toBe(true);
    expect(keyed(most, 'x \\le 3', '3 \\ge x')()).toBe(false);
    // The same words of other things are another answer.
    const words = { type: 'text' as const, value: 'X أفضل لأقل من 5، وY أفضل لأكثر من 5' };
    expect(keyed(words, words.value, 'Y أفضل لأقل من 5، وX أفضل لأكثر من 5')()).toBe(true);
  });
});

describe('a conceptual question against its passages', () => {
  const passages = [
    'المستقيمات المتوازية\nللمستقيمات المتوازية الميل نفسه، وهذه الفكرة أساس الدرس كله.',
  ];
  it.each<[string, string, string, string]>([
    ['one on what they teach', 'ما العلاقة بين ميلي مستقيمين متوازيين؟', 'الميل نفسه', 'bound'],
    ['one on nothing they teach', 'عاصمة فرنسا؟', 'باريس', 'other'],
    [
      'a sentence of theirs before another question',
      'للمستقيمات المتوازية الميل نفسه. ما عاصمة فرنسا؟',
      'باريس',
      'other',
    ],
    ['everyday words alone', 'ما فكرة الدرس؟', 'الفكرة', 'unproven'],
    ['an answer from elsewhere', 'أي العبارات الآتية صحيحة؟', 'باريس عاصمة فرنسا', 'other'],
    ['an idea they do not teach', 'ما ميل المستقيمات المتعامدة؟', 'الميل نفسه', 'other'],
    // A number of the writer's own is an example or another question: nothing here says which.
    ['a value of its own', 'إذا كان ميل مستقيم 3، فما ميل المستقيمات المتوازية؟', '3', 'unproven'],
  ])('reads %s', (_name, stem, right, verdict) => {
    expect(asksConcept(choice(stem, right, 'x', 'z'), passages)).toBe(verdict);
  });
  it('takes a line for what a passage on its slope speaks of', () => {
    const form = ['صيغة الميل والمقطع\nتكتب المعادلة على صورة الميل والمقطع.'];
    const asked = (stem: string) => asksConcept(choice(stem, 'صورة الميل والمقطع', 'x'), form);
    expect(asked('على أي صورة تكتب معادلة المستقيم إذا عرفنا ميله ومقطعه؟')).toBe('unproven');
    expect(asked('على أي صورة تكتب مساحة المثلث؟')).toBe('other');
  });
  // The passage says parallel lines have one slope. It mentions slopes and lines, and it
  // teaches neither what a slope is nor how one is found.
  it.each<[string, string, string, string]>([
    ['the relation it teaches', 'ما العلاقة بين ميلي مستقيمين متوازيين؟', 'الميل نفسه', 'bound'],
    ['its subject, told by the relation', 'أي المستقيمات لها الميل نفسه؟', 'المتوازية', 'bound'],
    ['a slope from two points', 'ما ميل المستقيم المار بالنقطتين (1, 2)، (3, 8)؟', '3', 'unproven'],
    ['a slope alone', 'ما ميل المستقيم؟', '3', 'unproven'],
    ['its title alone', 'ما المستقيمات المتوازية؟', 'المستقيمات', 'unproven'],
  ])(
    'reads a question on %s against a passage on parallel lines',
    (_name, stem, right, verdict) => {
      const rule = evidence.unitTexts.get('rule-3')!;
      expect(rule).toContain('للمستقيمات المتوازية الميل نفسه');
      expect(asksConcept(choice(stem, right, 'x', 'z'), [rule])).toBe(verdict);
    },
  );
  it('takes no mention in a passage on something else for its subject', () => {
    const asked = choice('ما ميل المستقيم؟', '3', '4');
    const mentions = 'المستقيمات المتوازية\nللمستقيمات المتوازية الميل نفسه.\nنحسب ميل المستقيم.';
    expect(asksConcept(asked, [mentions])).toBe('unproven');
  });
  it('needs one right option', () => {
    const question = choice('ما العلاقة بين ميلي مستقيمين متوازيين؟', 'الميل نفسه', 'مختلفان');
    expect(asksConcept({ ...question, answer: [] }, passages)).toBe('other');
    expect(asksConcept({ ...question, answer: ['A', 'B'] }, passages)).toBe('other');
  });
});

describe('the final question against its reference', () => {
  const references = boundQuizReferences(bindingOf(boundItem('practice-1', '8')), evidence);
  const identityOf = (
    stem: string,
    reference: (typeof references)[number],
    question?: Parameters<typeof askedReference>[3],
  ) => askedReference(stem, reference, evidence, question);
  const tagged = (question: ReturnType<typeof choice>) => ({ ...question, reference: 'ITEM_1' });

  it('refuses a question about another item although both answers are the same', () => {
    const own = tagged(slope('(41, 43)، (42, 46)'));
    // Item 7 has the same answer, 3: the key alone cannot tell them apart.
    const other = tagged(slope('(31, 33)، (32, 36)'));
    expect(verifyCheckQuizKeys([own], references, { identityOf }).verified).toHaveLength(1);
    expect(verifyCheckQuizKeys([other], references).verified).toHaveLength(1);
    const checked = verifyCheckQuizKeys([other], references, { identityOf });
    expect(checked.verified).toHaveLength(0);
    expect(checked.failed).toEqual([
      { index: 0, tag: 'ITEM_1', reason: 'it asks another book item' },
    ]);
  });

  it('refuses a question whose option brings in another item', () => {
    const question = {
      ...slope('(41, 43)، (42, 46)'),
      options: [
        { value: 'A', label: '3' },
        { value: 'B', label: 'ميل المستقيم المار بالنقطتين (31, 33)، (32, 36)' },
      ],
    };
    expect(askedReference(question.question, references[0]!, evidence, question)).toBe('other');
  });

  it('reads an English question of an Arabic item', () => {
    const [reference] = references;
    const ask = (points: string) =>
      askedReference(`Find the slope of the line through ${points}.`, reference!, evidence);
    expect(ask('(41, 43) and (42, 46)')).toBe('bound');
    expect(ask('(31, 33) and (32, 36)')).toBe('other');
  });

  const sentence = 'الزاوية القائمة قياسها 90° والزاوية المستقيمة قياسها 180°.';
  const fact = (text: string, kind: BookFact['kind'], from = sentence): BookFact => ({
    kind,
    text,
    aliases: [],
    key: text,
    groupIndex: 0,
    sentence: from,
    examinable: true,
    match: { type: 'phrase' } as unknown as BookFact['match'],
  });
  const factsEvidence: AssessmentEvidence = {
    guide: null,
    guideItems: [],
    unitTexts: new Map([['rule', `${sentence}\nتقاس الزوايا بالمنقلة.`]]),
    factUnits: [
      {
        unit: { contentUnitId: 'rule', element: 'key_concept', required: true, partIndex: 1 },
        facts: [
          fact('90°', 'number'),
          fact('180°', 'percent' as BookFact['kind']),
          fact('المنقلة', 'instrument', 'تقاس الزوايا بالمنقلة.'),
        ],
      } as unknown as FactUnit,
    ],
  };
  const factReference = (text: string) => ({
    item: {
      contentUnitId: 'rule',
      display: 'printed fact' as const,
      number: null,
      answer: { type: 'text' as const, value: text },
    },
    question: null,
    fact: { unitId: 'rule', kind: 'number', text },
  });
  it.each([
    ['its own fact', '90°', 'ما قياس الزاوية القائمة؟', '90°', 'bound'],
    ['the other fact of the sentence', '90°', 'ما قياس الزاوية المستقيمة؟', '180°', 'other'],
    ['the other fact with this one’s key', '90°', 'ما قياس الزاوية المستقيمة؟', '90°', 'other'],
    ['half of its value', '90°', 'ما نصف قياس الزاوية القائمة؟', '90°', 'other'],
    ['nothing the book states with it', '90°', 'ما ناتج جمع العددين؟', '90°', 'other'],
    [
      'a value the book does not print',
      '90°',
      'ما قياس الزاوية القائمة إذا كان نصفها 45°؟',
      '90°',
      'unproven',
    ],
    ['the opposite', '90°', 'أي قياس ليس قياس الزاوية القائمة؟', '90°', 'other'],
    [
      'a condition the book does not print',
      '90°',
      'ما قياس الزاوية القائمة في المثلث المنفرج؟',
      '90°',
      'other',
    ],
    ['its value in another unit', '90°', 'أي زاوية قائمة قياسها 90 سم؟', '90°', 'other'],
    [
      'a gap its own value fills',
      '90°',
      'الزاوية القائمة قياسها …… والزاوية المستقيمة قياسها 180°.',
      '90°',
      'bound',
    ],
    [
      'a gap of underscores',
      '90°',
      'أكمل: الزاوية القائمة قياسها ____ والزاوية المستقيمة قياسها 180°',
      '90°',
      'bound',
    ],
    [
      'a gap another value fills',
      '90°',
      'الزاوية القائمة قياسها …… والزاوية المستقيمة قياسها 180°.',
      '180°',
      'other',
    ],
    [
      'a gap in another place',
      '90°',
      'الزاوية القائمة قياسها 90° والزاوية المستقيمة قياسها ……',
      '90°',
      'other',
    ],
    [
      'two gaps',
      '90°',
      'الزاوية القائمة قياسها …… والزاوية المستقيمة قياسها ……',
      '90°',
      'unproven',
    ],
    [
      'a gap in a changed sentence',
      '90°',
      'الزاوية الحادة قياسها …… والزاوية المستقيمة قياسها 180°.',
      '90°',
      'other',
    ],
  ])('reads a printed fact asked by %s', (_name, text, stem, right, verdict) => {
    const question = choice(stem, right, '30°', '45°');
    expect(askedReference(stem, factReference(text), factsEvidence, question)).toBe(verdict);
  });

  it('refuses a printed fact whose explanation states another answer', () => {
    const question = choice('ما قياس الزاوية القائمة؟', '90°', '30°', '45°');
    const verdict = (analysis: string) =>
      askedReference(question.question, factReference('90°'), factsEvidence, {
        ...question,
        analysis,
      });
    expect(verdict('الإجابة هي 90°.')).toBe('bound');
    expect(verdict('الإجابة هي 45°.')).toBe('other');
  });

  it('proves no fact from a stem alone', () => {
    const stem = 'ما قياس الزاوية القائمة؟';
    expect(askedReference(stem, factReference('90°'), factsEvidence)).toBe('unproven');
  });

  it('binds a fact by its own words and gives the passage that states it', () => {
    const [reference] = factQuizReferences(factsEvidence.factUnits, new Set());
    const binding = bindingOf(
      bound(
        'ref-fact',
        {
          priority: 3,
          use: 'printed_fact',
          unitIds: ['rule'],
          identity: { kind: 'fact', unitId: 'rule', fact: shortDigest(reference!.fact!.text) },
          part: 1,
        },
        factsEvidence,
      ),
    );
    const text = `${sentence}\nتحقق من فهمك\n1) أوجد قياس الزاوية x.`;
    expect(boundQuizReferences(binding, factsEvidence)).toEqual([{ ...reference, tag: 'FACT_1' }]);
    const [unit] = boundQuizSourceUnits(binding, [{ id: 'rule', text }], factsEvidence);
    expect(unit!.text).toContain(sentence);
    expect(unit!.text).not.toContain('أوجد قياس');
  });
});
