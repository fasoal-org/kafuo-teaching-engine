// Planner V3 (review 3, first blocker): a printed question is offered to a single-choice quiz only
// when it is complete, hides its answer, can be drawn on the page and asks what options can assess.
import { describe, expect, it } from 'vitest';

import {
  printedQuestionProblem,
  type QuestionProblem,
} from '@/lib/server/teaching-package/math-planner-eligibility';
import { lessonGuide, lessonUnits, mathLesson } from '@/tests/fixtures/math-planner-lesson';

const problems = (reason: QuestionProblem, printed: readonly (readonly [string, string?])[]) =>
  it.each(printed.map(([text, approved]) => [text, approved] as const))(
    `${reason}: «%s»`,
    (text, approved) => {
      expect(printedQuestionProblem(text, approved ?? null)).toBe(reason);
    },
  );
const sound = (printed: readonly (readonly [string, string?])[]) =>
  it.each(printed.map(([text, approved]) => [text, approved] as const))(
    'sound: «%s»',
    (text, approved) => {
      expect(printedQuestionProblem(text, approved ?? null)).toBeNull();
    },
  );

describe('a printed question that shows its answer', () => {
  problems('answer_shown', [
    ['أوجد قيمة ٢ + ٢؟ الحل ٤', '4'],
    ['أوجد قيمة ٢ + ٢؟ الحل ٤'],
    ['أوجد قيمة 2 + 2.\nالجواب: 4', '4'],
    ['أوجد قيمة 2 + 2؟ الإجابة هي 4 سم', '4'],
    ['أوجد قيمة 2 + 2 الناتج 4', '4'],
    ['حل المعادلة 2x = 8. الحل: x = 4', '4'],
    ['هل المستقيمان متوازيان؟ الجواب: نعم', 'نعم'],
    ['أوجد قيمة ٢ + ٢ = ٤', '4'],
    ['أوجد قيمة \\frac{1}{2} + \\frac{1}{4} = \\frac{3}{4}', '3/4'],
    ['أوجد قيمة 2 + 2؟ 4', '4'],
    ['إذا كان 2x = 8 فما قيمة x؟ x = 4', '4'],
    // The solution after the request.
    ['حل المعادلة 2x = 8؟ x = 4', '4'],
    ['حل المعادلة 2x = 8.\nx = 4'],
    ['ما قيمة س؟ س = ٤', '4'],
    ['أوجد س: ٢س = ٨. س = ٤', 'س = ٤'],
    ['حل المعادلة 2x = -1؟ x = -\\frac{1}{2}', '-1/2'],
    ['حل المعادلة x^2 = 16؟ x = 4 أو x = -4', '4، -4'],
    ['حل النظام x + y = 6، x - y = 2؟ x = 4، y = 2', '(4, 2)'],
    // A heading in its other spellings.
    ['أوجد قيمة ٢ + ٢؟ حل: ٤', '4'],
    ['أوجد قيمة ٢ + ٢؟ إجابة: ٤', '4'],
    ['أوجد قيمة ٢ + ٢؟ جواب: ٤', '4'],
    ['أوجد قيمة ٢ + ٢؟ الحـــل ٤', '4'],
    ['أوجد قيمة ٢ + ٢؟ الـــحَـــلُّ: ٤', '4'],
    ['أوجد قيمة ٢ + ٢؟ **الحل:** ٤', '4'],
    ['حل المعادلة 2x = 8.\nحل: x = 4', '4'],
  ]);
  sound([
    ['إذا كانت x = 4 فأوجد 2x', '8'],
    ['أوجد 2x؟ x = 4', '8'],
    ['حل المعادلة 2x + y = 12؟ y = 4', '4'],
    ['أوجد قيمة س إذا كانت ص = ٢س؟ ص = ٨', '4'],
    ['حل المعادلة: 2x = 8', '4'],
    ['حل: 2x = 8', '4'],
    ['أوجد ما يأتي.\nحل: 2x = 8', '2'],
    ['هل العدد 4 حل المعادلة 2x = 8؟'],
    ['أكمل: 5 + ـــــ = 8', '3'],
    ['أوجد قيمة ٢ + ٢', '4'],
    ['حل المعادلة 2x = 8', '4'],
    ['بيّن أن الحل x = 4 يحقق المعادلة 2x = 8'],
    ['إذا كان الحل 4 فأوجد قيمة k في المعادلة kx = 8', '2'],
    ['أوجد الناتج: 5 + 7', '12'],
    ['ضُرب عدد في 3. الناتج 12. ما العدد؟', '4'],
    ['صح أم خطأ: 2 + 2 = 4'],
    ['ما قيمة x + 2؟ x = 5', '7'],
    // The unknown stands before the first number.
    ['أوجد قيمة س: س + ٢ + ٣ = ٩', '4'],
    ['أوجد العدد المناسب: ___ + ٢ + ٣ = ٩', '4'],
    ['أوجد العدد المناسب: ؟ + ٢ + ٣ = ٩', '4'],
  ]);
});

describe('detached results and missing operands', () => {
  problems('answer_shown', [
    ['احسب 9 + 6 (15)', '15'],
    ['احسب 9 + 6 — ١٥', '15'],
    ['احسب 9 + 6. إذن 15.', '15'],
    ['احسب 9 + 6. يساوي 14.', '15'],
    ['حل المعادلة (أ): 3x=45، x=15', '15'],
  ]);
  problems('incomplete_expression', [['أوجد ناتج 3^ + 6'], ['أوجد ناتج 30/ + 6']]);
  sound([
    ['أوجد ناتج 3^-2 + 6'],
    ['احسب 3 + 4 × (5)', '23'],
    ['احسب 9 + 6 - 15', '0'],
    ['حل المعادلة (أ): 3x=45', '15'],
    ['أوجد ناتج 3^2 + 6', '15'],
    ['أوجد ناتج 30/5 + 6', '12'],
  ]);
});

describe('a printed question with a part missing', () => {
  problems('incomplete_expression', [
    ['أوجد ناتج 5 +'],
    ['أوجد ناتج ٥ ×.'],
    ['أوجد ناتج 5 +؟'],
    ['حل المعادلة الآتية: x ='],
    ['حل المعادلة الآتية: x = ؟'],
    ['حل المعادلة الآتية:'],
    ['حل المتباينة 2x >'],
    ['أوجد قيمة x إذا كان'],
    ['أوجد قيمة 6x + 17 إذا كان x'],
    ['أوجد قيمة \\frac{3}{} + 1'],
    ['أوجد قيمة 2(3 + 4'],
    ['أوجد قيمة'],
    // The left operand is lost.
    ['أوجد ناتج × ٥'],
    ['أوجد ناتج ÷ ٤'],
    ['احسب كلًا مما يأتي:\n× 5'],
    ['ما قيمة 5 + × 3؟'],
  ]);
  sound([
    ['أوجد ناتج الطول × 5'],
    ['أوجد ناتج -5 + 3'],
    ['أوجد ناتج +5 - 3'],
    ['أوجد قيمة √9 + 1'],
    ['أوجد ناتج 5 × -3'],
    ['س × ٥ = ٢٠، أوجد س'],
    ['استعمل القاعدة: × 5 لإيجاد ناتج العدد 3'],
    ['٢ + ٣ = ؟'],
    ['إذا كان 2x = 8 فإن x = ؟'],
    ['أكمل: 5 + ___ = 8'],
    ['5 + ؟ = 8'],
    // The place of the answer stands after a drawn formula.
    ['أوجد \\frac{1}{2} + \\frac{1}{4} = ؟'],
    ['أوجد ٢^٣ = ___'],
    ['أوجد 2^3 = ......'],
    ['أوجد \\(2^3 =\\) ؟'],
    ['اكتب الفترة [2, 5) على صورة متباينة'],
    ['ضع الإشارة المناسبة > أو < أو = بين 3 و 5'],
    ['2، 4، 6. ما العدد التالي؟'],
  ]);
});

describe('a printed question the page would not draw whole', () => {
  problems('not_displayable', [
    ['أوجد قيمة $x^٢$ عند x=2'],
    ['أوجد النسبة \\%20 من 50'],
    ['أوجد قيمة العدد^{2} + 5'],
    ['أوجد قيمة \\(x^2\\) + 5'],
    ['أوجد قيمة \\frac{1}{.'],
  ]);
  sound([
    ['أوجد قيمة $x^2$ عند x=2'],
    ['أوجد 20% من 50'],
    ['أوجد قيمة س^{2} + 5 عند س = 3'],
    ['أوجد ناتج ٣\\frac{١}{٢} + ٤'],
    ['أوجد ناتج ٢^٣ + ٤'],
  ]);
});

describe('a task that options cannot assess', () => {
  problems('not_a_choice_task', [
    ['مثّل بيانيًّا المستقيم y = 2x + 1'],
    ['ارسم مثلثًا أطوال أضلاعه 3 و 4 و 5'],
    ['اكتب معادلة المستقيم الذي ميله 2 ومقطعه 8، ثم مثّله بيانيًّا.'],
    ['اكتب معادلة المستقيم الذي ميله 2 ومقطعه 8، ثم مثله بيانياً.'],
    ['أنشئ جدولًا يبيّن قيم y = 2x'],
    ['أثبت أن مجموع زوايا المثلث 180'],
    ['برهان: اكتب برهانًا ذا عمودين.'],
    ['هل العددان 4 و 6 أوليان؟ برّر إجابتك.'],
    ['أوجد قيمة 2 + 2، وفسّر إجابتك.'],
    ['أوجد قيمة 2 + 2. وضّح إجابتك.'],
  ]);
  sound([
    ['ما ميل المستقيم الممثلة معادلته y = 2x + 1؟'],
    ['رسم الاشتراك 150 ريالًا، وكل كيس يكلف 40 ريالًا. ما تكلفة 3 أكياس؟'],
    ['اكتب معادلة تمثل تكلفة x كيسًا ثمن الكيس 40 ريالًا.'],
    ['أي عدد أولي مثل 3 يقع بين 6 و 10؟'],
    ['رسمت هند مستقيمًا يمر بالنقطتين (1, 2)، (3, 8). ما ميله؟'],
  ]);
});

it('takes mathematics alone for no request', () => {
  expect(printedQuestionProblem('(3, 5), (5, 11)')).toBe('missing_request');
  expect(printedQuestionProblem('x \\leq -3')).toBe('missing_request');
});

/** The lesson with `check-3` printed as `text`, whose approved answer is `value`. */
const printing = (text: string, value: string) => {
  const guide = lessonGuide();
  guide.items = guide.items.map((entry) =>
    entry.contentUnitId === 'check-3'
      ? { ...entry, answer: { type: 'text' as const, value } }
      : entry,
  );
  const units = lessonUnits().map((unit) => (unit.id === 'check-3' ? { ...unit, text } : unit));
  const { pools } = mathLesson({ units, guide }).projection;
  return {
    offered: pools.objectives.flatMap(({ records }) =>
      records.flatMap(({ identity }) => (identity.kind === 'item' ? [identity.unitId] : [])),
    ),
    reason: pools.withheld.find(({ unitId }) => unitId === 'check-3')?.reason,
  };
};

it('R3-core a check that prints its own answer is withheld, and its sound twin is offered', () => {
  const shown = printing('3) أوجد قيمة ٢ + ٢؟ الحل ٤', '4');
  expect(shown.reason).toBe('answer_shown');
  expect(shown.offered).not.toContain('check-3');
  const twin = printing('3) أوجد قيمة ٢ + ٢', '4');
  expect(twin.reason).toBeUndefined();
  expect(twin.offered).toContain('check-3');
});

it.each([
  ['3) أوجد ناتج 5 +', 'incomplete_expression'],
  ['3) أوجد قيمة $x^٢$ عند x=2', 'not_displayable'],
  ['3) أوجد قيمة 2 + 2، ثم فسّر إجابتك.', 'not_a_choice_task'],
])('withholds «%s» from the pool with its reason', (text, reason) => {
  const { offered, reason: given } = printing(text, '7');
  expect(given).toBe(reason);
  expect(offered).not.toContain('check-3');
});
