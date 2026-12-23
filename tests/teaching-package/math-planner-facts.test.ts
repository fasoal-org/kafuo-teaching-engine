import { describe, expect, it } from 'vitest';

import { conceptConflict, factConflict } from '@/lib/server/teaching-package/math-planner-facts';

// Review 3 (23 Dec 2026), fifth blocker: a question with another answer than the printed fact,
// and an unrelated one behind a sentence of the lesson, both passed as «not proved».

it('checks the request after a condition and subtraction from a fact', () => {
  const passage = ['للمستقيمات المتوازية الميل نفسه.'];
  expect(conceptConflict('إذا كان المستقيمان متوازيين، فأي عبارة صحيحة؟', passage)).toBe(false);
  expect(conceptConflict('إذا كان المستقيمان متوازيين، فأي مدينة عاصمة فرنسا؟', passage)).toBe(true);
  expect(
    conceptConflict('إذا كان للمستقيمات المتوازية الميل نفسه، فأين تقع مدينة طنجة؟', passage),
  ).toBe(true);
  expect(conceptConflict('إذا كان المستقيمان متوازيين فما العلاقة بين ميليهما؟', passage)).toBe(
    false,
  );
  for (const stem of [
    'ما قياس الزاوية القائمة بعد إنقاص عشر درجات؟',
    'ما قياس الزاوية القائمة إذا طرحنا منها 5 درجات؟',
  ])
    expect(factConflict(stem, '90°', RIGHT)).toBe(true);
});
const RIGHT = 'الزاوية القائمة قياسها 90°.';
/** The same value printed again, for a sum the book states itself. */
const UNIT = [
  'الزاوية القائمة قياسها 90° والزاوية المستقيمة قياسها 180°.',
  'الزاويتان المتتامتان مجموع قياسيهما 90°.',
].join('\n');
const changed = (stems: readonly string[], fact = RIGHT, unit = UNIT) =>
  stems.filter((stem) => factConflict(stem, fact, unit));

describe('a question on a printed fact', () => {
  it('R3-core: is another question for a changed value, and never for a sound rewording', () => {
    const others = [
      'ما نصف قياس الزاوية القائمة؟',
      'ما ضعف قياس الزاوية القائمة؟',
      'ما متممة الزاوية القائمة؟',
      'ما مجموع قياسي زاويتين قائمتين؟',
      'ما قياس الزاوية القائمة بالراديان؟',
    ];
    expect(changed(others)).toEqual(others);
    const sound = [
      'ما قياس الزاوية القائمة؟',
      'كم درجة قياس الزاوية القائمة؟',
      'كم يبلغ قياس الزاوية القائمة بالدرجات؟',
      'الزاوية التي قياسها 90° تسمى؟',
      'ما الزاوية التي نصف قياسها 45°؟',
      'ما مجموع قياسي زاويتين متتامتين؟',
    ];
    expect(changed(sound)).toEqual([]);
  });

  it('may be asked with every change that the fact states itself', () => {
    const own: [string, string][] = [
      ['متممة الزاوية 30° قياسها 60°.', 'ما قياس متممة الزاوية 30°؟'],
      ['مكملة الزاوية 30° قياسها 150°.', 'كم قياس مكملة الزاوية 30°؟'],
      ['نصف قياس الزاوية القائمة 45°.', 'ما نصف قياس الزاوية القائمة؟'],
      ['مجموع قياسات زوايا المثلث 180°.', 'ما مجموع قياسات زوايا المثلث؟'],
    ];
    for (const [fact, stem] of own) expect(factConflict(stem, fact)).toBe(false);
  });

  it('is another one for a third, a square, a difference or a value further on', () => {
    const others = [
      'ما ثلث قياس الزاوية القائمة؟',
      'ما مربع قياس الزاوية القائمة؟',
      'ما الفرق بين قياسي الزاوية المستقيمة والقائمة؟',
      'ما مكملة الزاوية القائمة؟',
      'ما قياس الزاوية التي تزيد على القائمة بـ 10°؟',
      'إذا كانت الزاوية قائمة، فما نصف قياسها؟',
    ];
    expect(changed(others)).toEqual(others);
  });

  it('reads no change into words that only look like one', () => {
    const fact = 'نصف قطر الدائرة 5 سم.';
    expect(changed(['ما طول نصف قطر الدائرة؟', 'كم سم نصف القطر؟'], fact, fact)).toEqual([]);
    const square = 'محيط مربع طول ضلعه 3 سم يساوي 12 سم.';
    expect(changed(['ما محيط مربع طول ضلعه 3 سم؟'], square, square)).toEqual([]);
  });

  it('is another one for another quantity, a longer unit or a ratio turned round', () => {
    expect(factConflict('ما مساحة الدائرة؟', 'محيط الدائرة 12 سم.')).toBe(true);
    expect(factConflict('كم مترًا طول الضلع؟', 'طول الضلع 300 سم.')).toBe(true);
    const ratio = 'الميل نسبة التغير الرأسي إلى الأفقي.';
    expect(factConflict('ما نسبة التغير الأفقي إلى الرأسي؟', ratio)).toBe(true);
    expect(factConflict('ما نسبة التغير الرأسي إلى التغير الأفقي؟', ratio)).toBe(false);
  });

  it('is another one behind a sentence it quotes', () => {
    expect(factConflict(`${RIGHT} ما عاصمة فرنسا؟`, RIGHT, UNIT)).toBe(true);
    expect(factConflict(`${RIGHT} ما نوعها؟`, RIGHT, UNIT)).toBe(false);
  });
});

describe('a conceptual question', () => {
  const PASSAGES = ['المستقيمات المتوازية\nللمستقيمات المتوازية الميل نفسه.'];
  const unrelated = (stems: readonly string[], passages = PASSAGES) =>
    stems.filter((stem) => conceptConflict(stem, passages));

  it('R3-core: is judged by its request alone, and a sound one in new words is never refused', () => {
    const others = [
      'للمستقيمات المتوازية الميل نفسه. ما عاصمة فرنسا؟',
      'في درس الميل، ما لون الموز؟',
      'كم يساوي 5 + 7 في درس الميل؟',
      'ما عاصمة فرنسا؟',
    ];
    expect(unrelated(others)).toEqual(others);
    const sound = [
      'ما العلاقة بين ميلي مستقيمين متوازيين؟',
      'لو توازى مستقيمان، فماذا تتوقع عن الميل نفسه لكل منهما؟',
      'للمستقيمات المتوازية الميل نفسه. ماذا نستنتج؟',
      'للمستقيمات المتوازية الميل نفسه. هل هذا صحيح؟',
      'للمستقيمات المتوازية الميل نفسه. لماذا؟',
      'في درس الميل، كيف تصف انحدار خطين لا يلتقيان؟',
      'أي العبارات الآتية صحيحة؟',
    ];
    expect(unrelated(sound)).toEqual([]);
  });

  it('may calculate with what its passages give', () => {
    const given = ['ميل المستقيم الأول 5 وميل المستقيم الثاني 7.'];
    expect(unrelated(['كم يساوي 5 + 7؟'], given)).toEqual([]);
    expect(unrelated(['ما ناتج جمع 5 و9؟'], given)).toHaveLength(1);
  });

  it('is another one for a bare calculation, whatever place it leaves for the result', () => {
    const calculations = [
      'للمستقيمات المتوازية الميل نفسه. ما ناتج 5 + 7 = ؟',
      'للمستقيمات المتوازية الميل نفسه. 5 + 7 = ؟',
      'للمستقيمات المتوازية الميل نفسه. ما ناتج 5 + 7؟',
      'ما ناتج 5 + 7 =',
      'أكمل: 5 + 7 = …',
      'أكمل: 5 + 7 = ____',
      'أكمل: ____ = 5 + 7',
      'احسب: 5 + 7',
      '٥ + ٧ = كم؟',
      '5 + 7 يساوي كم؟',
      'ما حاصل ضرب 5 في 7 = ؟',
      'ما ناتج 5 زائد 7؟',
      'كم يساوي خمسة زائد سبعة؟',
      'ما ناتج جمع خمسة وسبعة؟',
    ];
    expect(unrelated(calculations)).toEqual(calculations);
    const given = ['ميل المستقيم الأول 5 وميل المستقيم الثاني 7.'];
    expect(unrelated(calculations, given)).toEqual([]);
  });

  it('may hold a number or an equation, and leave a place for its answer', () => {
    const sound = [
      'إذا كان ميل المستقيم 5، فما ميل مستقيم يوازيه؟',
      'إذا كان ميل المستقيم 5، فإن ميل مستقيم يوازيه = ؟',
      'ما ميل المستقيم الذي يوازي y = 2x + 3؟',
      'ميل المستقيم الموازي للمستقيم y = 2x + 3 يساوي ____',
      'للمستقيمات المتوازية الميل نفسه. ما ميل المستقيم الموازي = ؟',
      'أي خاصية توضحها المساواة 3 + 4 = 4 + 3؟',
    ];
    expect(unrelated(sound)).toEqual([]);
    expect(changed(['ما قياس الزاوية القائمة = ؟', 'قياس الزاوية القائمة = ____'])).toEqual([]);
    expect(changed([`${RIGHT} ما ناتج 5 + 7 = ؟`])).toHaveLength(1);
  });
});
