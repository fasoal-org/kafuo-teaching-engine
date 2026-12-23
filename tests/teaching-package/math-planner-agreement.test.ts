import { describe, expect, it } from 'vitest';

import {
  recordConflict,
  taskConflict,
  withoutListMarks,
  type TaskConflict,
} from '@/lib/server/teaching-package/math-planner-agreement';

const MEAN = 'أوجد متوسط القيم 2، 4، 6.';
const SUM = 'أوجد قيمة 2 + 2.';

/** A single-choice question with one explanation, and what is found in it. */
const found = (analysis: string, printed: string, approved: string) =>
  recordConflict(
    {
      question: printed,
      options: [
        { value: 'A', label: approved },
        { value: 'B', label: '99' },
      ],
      answer: ['A'],
      analysis,
    },
    printed,
    approved,
  );

describe('explicit answers in the explanation', () => {
  it.each([
    [
      'حل المعادلة 7x = 42',
      '6',
      'x = 5. ومنه x = 8.',
      'x = 6 لأن 7 × 6 = 42',
      'من الخطأ أن نكتب x = 8. الحل هو 6.',
    ],
    [
      'أوجد وسيط القيم 3، 6، 7، 9، 12',
      '7',
      'نرتب القيم 3، 7، 9، 12 ثم نأخذ الوسيط 7',
      'نرتب القيم 3، 6، 7، 9، 12 ثم نأخذ الوسيط 7',
    ],
    [
      'احسب مجموع 3 + 5 + 7',
      '15',
      'نجمع 3 + 5 = 15',
      'نجمع 3 + 5 + 7 فنحصل على 15',
      'نطرح 7 من 15 للتحقق من الجمع فنحصل على 8',
    ],
    ['أوجد محيط دائرة قطرها 6', '18.84', 'الناتج هو 8π ≈ 25.12', 'الناتج هو 6π ≈ 18.84'],
    ['احسب 25% من 80', '20', 'نحسب 75% من 80 فنحصل على 60', 'نحسب ربع 80 فنحصل على 20'],
    ['ما إحداثيات النقطة (3, 8)؟', '(3, 8)', 'الإجابة هي (8, 3)', 'الإجابة هي (3, 8)'],
    ['حل 2x < 12', 'x < 6', 'إذن x > 6', 'إذن x < 6'],
    ['احسب 3 + 4', '7', 'نستخدم الجمع ثم نضرب 3 × 4 = 12', 'نستخدم الجمع 3 + 4 = 7'],
  ])('compares the claim for %s', (printed, approved, wrong, ...controls) => {
    expect(found(wrong!, printed!, approved!)).not.toBeNull();
    for (const control of controls) expect(found(control, printed!, approved!), control).toBeNull();
  });
  it('distinguishes a wrong assignment from a valid intermediate calculation', () => {
    expect(found('x = 5. ومنه x = 6.', 'حل المعادلة 7x = 42', '6')).toBe('result');
    expect(found('2 × 3 + 4 = 10', 'احسب 2 × 3 + 4', '10')).toBeNull();
  });
  it('checks an approximation even on a different kind of task', () => {
    expect(found('الحل الصحيح هو 7π ≈ 21.99', '', '180 درجة')).toBe('result');
    expect(found('الحل الصحيح هو 7π ≈ 21.99', 'ما مجموع زوايا المثلث؟', '180°')).toBe('result');
  });
});

describe('a dash that opens a line', () => {
  it.each([
    ['a number', '- 4 + 3'],
    ['a variable', '- x + 3'],
    ['a bracket', '- (2 + 3)'],
    ['a fraction', '- \\frac{1}{2}'],
    ['a delimiter of mathematics', '- \\(x\\)'],
    ['a function', '- جا 30'],
    ['a sum in words', '- الطول + العرض'],
    ['a line inside mathematics', '\\[\n- area\n\\]'],
  ])('is a sign before %s', (_name, text) => {
    expect(withoutListMarks(text)).toBe(text);
  });

  it('is a mark before words, and before things that are counted in a list', () => {
    expect(withoutListMarks('- أوجد ناتج 4 + 3')).not.toContain('-');
    expect(withoutListMarks('- 3 أضلاع متطابقة\n- 4 زوايا قائمة')).not.toContain('-');
    // The mark goes and the sign after it stays.
    expect(withoutListMarks('- أوجد ناتج -4 + 3').match(/-/gu)).toHaveLength(1);
  });
});

describe('two texts of one task or of two', () => {
  it('R3-core tells another sign, operation, target, value or condition from a paraphrase', () => {
    const pairs: [asked: string, printed: string, conflict: TaskConflict | null][] = [
      ['أوجد قيمة x إذا كان\n\\(- 2x = 8\\)', 'أوجد قيمة x إذا كان 2x = 8', 'sign'],
      ['ما ناتج ضرب العددين 2 و 2؟', SUM, 'operation'],
      ['ما وسيط القيم 2، 4، 6؟', MEAN, 'target'],
      ['ما مدى القيم 2، 4، 6؟', MEAN, 'target'],
      ['ما نصف قيمة 6 + 2؟', 'أوجد قيمة 6 + 2.', 'target'],
      ['ما متوسط القيم 2، 4، 4، 6؟', MEAN, 'data'],
      ['ما حل المتباينة x < 3؟', 'حل المتباينة x > 3.', 'condition'],
      // The same tasks in other words.
      ['ما ناتج جمع العددين 2 و 2؟', SUM, null],
      ['ما ناتج طرح 3 من 5؟', 'أوجد قيمة 5 - 3.', null],
      ['- ما المتوسط الحسابي للقيم ٢، ٤، ٦؟', MEAN, null],
      ['ما القيمة الوسطى للقيم 2، 4، 6؟', 'أوجد وسيط القيم 2، 4، 6.', null],
      ['ما حل المتباينة 3 < x؟', 'حل المتباينة x > 3.', null],
    ];
    expect(pairs.map(([asked, printed]) => taskConflict(asked, printed))).toEqual(
      pairs.map(([, , conflict]) => conflict),
    );
  });

  it.each([
    ['a sum on its own line', 'أوجد ناتج\n- 4 + 3', 'أوجد ناتج 4 + 3'],
    ['a difference', 'أوجد ناتج - 12 - 5', 'أوجد ناتج 12 - 5'],
    ['Arabic digits and a true minus', 'أوجد ناتج − ٤ + ٣', 'أوجد ناتج ٤ + ٣'],
    ['a fraction', 'أوجد ناتج -\\frac{1}{2} + 3', 'أوجد ناتج \\frac{1}{2} + 3'],
    ['an inequality', 'حل المتباينة -2x < 8', 'حل المتباينة 2x < 8'],
    ['a power', 'بسط x^{-2}', 'بسط x^{2}'],
    [
      'a coordinate',
      'ما ميل المستقيم المار بالنقطتين (−1, 5) و (2, 3)؟',
      'ما ميل المستقيم المار بالنقطتين (1, 5) و (2, 3)؟',
    ],
  ])('sees the sign of %s in both directions', (_name, one, other) => {
    expect(taskConflict(one, other)).toBe('sign');
    expect(taskConflict(other, one)).toBe('sign');
    expect(taskConflict(one, one)).toBeNull();
  });
});

describe('another operation, and another spelling', () => {
  it('tells a square from a sum with the same value', () => {
    expect(taskConflict('ما مربع العدد 2؟', SUM)).toBe('operation');
  });

  it.each([
    ['grouped thousands', 'أوجد ناتج 1,500 + 2', 'أوجد ناتج 1500 + 2'],
    ['a mixed number', 'أوجد ناتج 11½ + 2', 'أوجد ناتج 11\\frac{1}{2} + 2'],
    ['a power', 'أوجد قيمة 5²', 'أوجد قيمة 5^2'],
    ['fractions in words', 'نصف وربع، كم يصيران؟', '½ و ¼، كم يصيران؟'],
    ['fractions in words that are added', 'أوجد مجموع نصف وربع', 'أوجد مجموع ½ و ¼'],
    ['a plus before the first number', 'أوجد ناتج +4 + 3', 'أوجد ناتج 4 + 3'],
    // One side names no quantity that is known here: nothing is shown.
    ['a target in words nobody listed', 'ما نصف العدد 8؟', 'اقسم العدد 8 على اثنين بالتساوي'],
    ['a target only one side names', 'ما وسيط القيم 2، 4، 6؟', 'أي قيمة تتوسط 2، 4، 6؟'],
  ])('takes %s for no other task, in both directions', (_name, one, other) => {
    expect(taskConflict(one, other)).toBeNull();
    expect(taskConflict(other, one)).toBeNull();
  });
});

describe('an explanation beside its question', () => {
  it.each<[string, string, string, string, TaskConflict]>([
    ['another final answer', 'الإجابة هي 5 لأن 2 + 3 = 5.', MEAN, '4', 'result'],
    ['the median', 'نرتب القيم 2، 4، 6 فيكون الوسيط 4.', MEAN, '4', 'target'],
    ['the range', 'مدى القيم 6 - 2 = 4.', MEAN, '4', 'target'],
    ['a value said twice', '(2 + 4 + 4 + 6) ÷ 4 = 4.', MEAN, '4', 'data'],
    ['a product', 'نضرب: 2 × 2 = 4.', SUM, '4', 'operation'],
    ['a square', 'نربع العدد 2: 2² = 4.', SUM, '4', 'operation'],
  ])('is of another task when it gives %s', (_name, analysis, printed, approved, conflict) => {
    expect(found(analysis, printed, approved)).toBe(conflict);
  });

  type Row = [analysis: string, printed: string, approved: string];
  const LINEAR = 'حل المعادلة 2x = 8.';
  const SLOPE = 'أوجد ميل المستقيم المار بالنقطتين (1, 2)، (3, 8).';
  const REPEATED = 'أوجد المتوسط للقيم 2، 4، 4، 6.';
  const PRODUCT = 'أوجد ناتج 3 × 4.';
  const SQUARE = 'أوجد قيمة 3^2.';
  const CIRCLE = 'أوجد محيط دائرة قطرها 3.';
  it.each<[string, TaskConflict, Row[], Row[]]>([
    [
      'another value of what is asked for',
      'result',
      [
        ['نقسم الطرفين على 2 فنحصل على x = -4', LINEAR, '4'],
        ['٢س = ٨\nس = −٤', LINEAR, '4'],
        ['إذن قيمة x تساوي خمسة.', 'أوجد قيمة x إذا كان 2x = 8.', '4'],
        ['نقسم على 4 فنحصل على x = 5.', 'حل المعادلة 4x = 16.', '4'],
        ['إذن الميل يساوي 5.', SLOPE, '3'],
      ],
      [
        ['x = 8 ÷ 2 = 4', LINEAR, '4'],
        ['ليس x = -4 بل x = 4', LINEAR, '4'],
        ['2x = 8 إذن x = 4', LINEAR, '4'],
        ['نجرب x = 3 فنجد أن 2 × 3 = 6، ثم نجرب x = 4.', LINEAR, '4'],
        ['يكتب بعضهم x = -4. هذا خطأ في الإشارة.', LINEAR, '4'],
        ['نقسم الطرفين على 2.', LINEAR, '4'],
        ['الميل = (8 - 2) ÷ (3 - 1) = 6 ÷ 2 = 3.', SLOPE, '3'],
        ['نجد x = 3 ثم نضرب في 5.', 'حل المعادلة 2x = 6 ثم أوجد 5x.', '15'],
        ['ميل المستقيم = 2 فنأخذ مقلوبه السالب.', 'أوجد ميل العمودي على y = 2x + 1.', '-1/2'],
      ],
    ],
    [
      'a repeated value taken once',
      'data',
      [
        ['المتوسط = (2 + 4 + 6) ÷ 3 = 4', REPEATED, '4'],
        ['نجمع ٢ + ٤ + ٦ = ١٢، ثم ١٢ ÷ ٣ = ٤.', REPEATED, '4'],
        ['نجمع 2 و 4 و 6 فنحصل على 12، ثم نقسم على ثلاثة.', REPEATED, '4'],
        ['المتوسط = \\frac{5 + 8}{2} = 6.5', 'أوجد متوسط القيم 5، 5، 8.', '6'],
      ],
      [
        ['المتوسط = \\frac{5 + 7}{2} = 6', 'أوجد متوسط القيم 5، 5، 7، 7.', '6'],
        ['(2 + 4 + 4 + 6) ÷ 4 = 4', REPEATED, '4'],
        ['(2 + 2×4 + 6) ÷ 4 = 4', REPEATED, '4'],
        ['نجمع 2 + 4 + 6 = 12، ثم نضيف 4 الأخرى فيصبح 16، ونقسم على 4.', REPEATED, '4'],
        ['من الأخطاء الشائعة (2 + 4 + 6) ÷ 3.', REPEATED, '4'],
      ],
    ],
    [
      'another operation on the same numbers',
      'operation',
      [
        ['نجمع العددين: 3 + 4 = 7', PRODUCT, '12'],
        ['نجمع ٣ و ٤ فنحصل على ٧.', PRODUCT, '12'],
        ['نضرب 3 × 2 = 6', SQUARE, '9'],
        ['نضرب 2 في 3 فنحصل على 6.', 'أوجد قيمة 2^3.', '8'],
        ['نطرح: 12 - 4 = 8', 'أوجد ناتج 12 ÷ 4.', '3'],
      ],
      [
        ['2 + 2 = 4', 'أوجد ناتج 2 × 2.', '4'],
        ['3 × 3 = 9', SQUARE, '9'],
        ['-(2 × 2) = -4', 'أوجد قيمة -2^2.', '-4'],
        ['3 + 3 + 3 + 3 = 12', PRODUCT, '12'],
        ['للتحقق نحسب 12 ÷ 4 = 3.', PRODUCT, '12'],
        ['لا نجمع العددين 3 + 4 = 7.', PRODUCT, '12'],
      ],
    ],
    [
      'another final answer beside one in terms of π',
      'result',
      [
        ['الإجابة هي 5', CIRCLE, '9.42'],
        ['الإجابة هي 5 لأن 2 + 3 = 5.', CIRCLE, '9.42'],
      ],
      [
        ['الإجابة هي \\(3\\pi \\approx 9.42\\)', CIRCLE, '9.42'],
        ['الجواب ٣π.', CIRCLE, '9.42'],
        ['المحيط = 3π ≈ 9.42', CIRCLE, '9.42'],
        ['الإجابة هي 3 درجات تحت الصفر.', 'أوجد درجة الحرارة.', '-3'],
      ],
    ],
  ])('shows %s, and leaves its sound neighbours alone', (_name, conflict, wrong, sound) => {
    const read = (rows: Row[]) => rows.map((row) => [row[0], found(...row)]);
    expect(read(wrong)).toEqual(wrong.map(([analysis]) => [analysis, conflict]));
    expect(read(sound)).toEqual(sound.map(([analysis]) => [analysis, null]));
  });

  it.each([
    ['nothing', '', MEAN, '4'],
    ['its steps', 'نجمع القيم: 2 + 4 + 6 = 12، ثم نقسم على 3 فنحصل على 4.', MEAN, '4'],
    ['a mistake to avoid', 'المتوسط هو مجموع القيم مقسومًا على عددها، وليس الوسيط.', MEAN, '4'],
    ['its own sum', 'العددان متساويان: 2 + 2 = 4.', SUM, '4'],
    ['its own answer', 'الإجابة هي 4.', SUM, '4'],
  ])('is left alone when it gives %s', (_name, analysis, printed, approved) => {
    expect(found(analysis, printed, approved)).toBeNull();
  });
});
