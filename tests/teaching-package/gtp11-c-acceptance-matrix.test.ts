/**
 * GTP fix-plan V1.1 §5, the C acceptance matrix (6 Dec 2026; in-slide activities, g5.v16
 * only). Every row is a test in BOTH directions (no false acceptance, no false rejection),
 * through the production paths: the key authority (`activityKeyAuthority`,
 * `verifyActivityBinding`), the trusted grader (`gradeActivityInScenes`, reading the stored
 * binding and its source) and the generation gate (`settleActivityGate`, stubbed re-ask).
 * Book choice: lead ruling 6 (6 Dec 2026) keeps it unauthorized (the guide gives only the
 * letter), so both of its rows assert NO authority. Pure: no model, grader or TTS call.
 */
import { describe, expect, it, vi } from 'vitest';

import type { Action, ActivityAction } from '@openmaic/dsl';

import {
  activityGateFor,
  settleActivityGate,
} from '@/lib/server/teaching-package/activity-generation-gate';
import {
  activityKeyAuthority,
  verifyActivityBinding,
  type BindableGuideItem,
} from '@/lib/server/teaching-package/activity-key-authority';
import { LESSON_BUDGET_V16_TEACHING_MODEL } from '@/lib/server/teaching-package/book-coverage';
import type { GuideAnswerGuard } from '@/lib/server/teaching-package/guide-answer-guard';
import { gradeActivityInScenes } from '@/lib/server/teaching-package/learner-activity';
import type { SceneOutline } from '@/lib/types/generation';

type Item = BindableGuideItem;
const item = (number: number, answer: Item['answer'], questionText: string, over = {}): Item => ({
  contentUnitId: 'u-1',
  number,
  letter: null,
  display: String(number),
  answer,
  questionText,
  ...over,
});

const activity = (over: Record<string, unknown>): ActivityAction =>
  ({
    id: 'act-1',
    type: 'activity',
    pattern: 'independent_application',
    evaluation: 'deterministic',
    ...over,
  }) as unknown as ActivityAction;

const bound = (number: number, over: Record<string, unknown>) =>
  activity({ authority: { source: 'guide_item', unitId: 'u-1', number }, ...over });

function grade(act: ActivityAction, response: string, items: Item[] = []) {
  return gradeActivityInScenes(
    [{ id: 'scene-1', type: 'slide', actions: [act] }] as never,
    'scene-1',
    'act-1',
    response,
    false,
    {},
    { guideItems: items },
  );
}
const statusOf = (act: ActivityAction, response: string, items: Item[] = []) => {
  const { result } = grade(act, response, items);
  return result.code ? `${result.status}:${result.code}` : result.status;
};

const calc = (prompt: string, key: Record<string, unknown>) =>
  activity({ prompt, inputType: 'numeric', key: { kind: 'numeric', ...key } });

describe('C matrix: arithmetic authority (R3-07, both directions)', () => {
  it('key 0.0000001 for 1 ÷ 10000000: accepted (no exponent false rejection)', () => {
    expect(activityKeyAuthority(calc('احسب 1 ÷ 10000000', { value: '0.0000001' }))).toBe(
      'deterministic_calculation',
    );
    expect(activityKeyAuthority(calc('احسب 1 ÷ 10000000', { value: '0.000001' }))).toBeNull();
  });

  it('1000000001.33 for 3000000001 ÷ 3 at 2 places: rejected (no scale false acceptance)', () => {
    const prompt = 'احسب 3000000001 ÷ 3 مقربًا لأقرب جزء من مئة';
    expect(activityKeyAuthority(calc(prompt, { value: '1000000001.33', decimals: 2 }))).toBeNull();
    expect(activityKeyAuthority(calc(prompt, { value: '1000000000.33', decimals: 2 }))).toBe(
      'deterministic_calculation',
    );
  });

  it('the same scale rule on a guide answer: 1000000001.33 never binds 1000000000.33', () => {
    const big = item(3, { type: 'number', value: 1000000000.33 }, '3) أوجد الناتج.');
    const keyed = (value: string) =>
      bound(3, { prompt: 'حل السؤال 3', inputType: 'numeric', key: { kind: 'numeric', value } });
    expect(verifyActivityBinding(keyed('1000000001.33'), [big])).toBeNull();
    expect(verifyActivityBinding(keyed('1000000000.33'), [big])).not.toBeNull();
  });
});

describe('C matrix: units (C3, both directions)', () => {
  const SPEED = item(4, { type: 'number', value: 90, unit: 'كم' }, '4) أوجد سرعة السيارة.');
  const speed = (key: Record<string, unknown>) =>
    bound(4, {
      // L3 correction B1 (changed fixture, labelled): the prompt now asks the item's own task
      // in the item's words. The earlier prompt («كم كيلومترًا تقطع السيارة في ساعة؟») shared too
      // little wording with «أوجد سرعة السيارة» to establish the task and now has no authority
      // (`gtp11-b1-task-binding.test.ts` pins that).
      prompt: 'حل السؤال 4: ما سرعة السيارة؟',
      inputType: 'numeric',
      key: { kind: 'numeric', value: '90', unit: 'كم', ...key },
    });

  it('a task-required unit left out is re-asked, even when the key said unitRequired: false', () => {
    expect(statusOf(speed({ unitRequired: false }), '90', [SPEED])).toBe('invalid:MISSING_UNIT');
    expect(statusOf(speed({ unitRequired: false }), '90 كم', [SPEED])).toBe('correct:MATCH');
  });

  it('a unit alias is accepted (كم = كيلومتر); another unit is wrong', () => {
    expect(statusOf(speed({}), '90 كيلومتر', [SPEED])).toBe('correct:MATCH');
    expect(statusOf(speed({}), '90 م', [SPEED])).toBe('incorrect:WRONG_UNIT');
  });
});

describe('C matrix: written form (C4, both directions, any term or factor order)', () => {
  const EXPAND = item(5, { type: 'text', value: 'x^2+3x+2' }, '5) فك الأقواس: (x+1)(x+2)');
  const FACTOR = item(6, { type: 'text', value: '(x+1)(x+2)' }, '6) حلّل: x^2+3x+2');
  const expand = bound(5, {
    prompt: 'حل السؤال 5: فك الأقواس (x+1)(x+2)',
    inputType: 'math_expression',
    key: { kind: 'math_expression', expression: 'x^2+3x+2' },
  });
  // The key in the OTHER factor order still binds (structural, order-independent).
  const factor = bound(6, {
    prompt: 'حل السؤال 6: حلّل x^2+3x+2',
    inputType: 'math_expression',
    key: { kind: 'math_expression', expression: '(x+2)(x+1)' },
  });

  it('"Expand (x+1)(x+2)": the unexpanded answer is rejected (form); terms in any order pass', () => {
    expect(statusOf(expand, '(x+1)(x+2)', [EXPAND])).toBe('incorrect:FORM');
    expect(statusOf(expand, 'x^2+3x+2', [EXPAND])).toBe('correct:EQUIVALENT');
    expect(statusOf(expand, '2+3x+x^2', [EXPAND])).toBe('correct:EQUIVALENT');
  });

  it('"Factor x²+3x+2": the expanded answer is rejected (form); factors in any order pass', () => {
    expect(verifyActivityBinding(factor, [FACTOR])).not.toBeNull();
    expect(statusOf(factor, 'x^2+3x+2', [FACTOR])).toBe('incorrect:FORM');
    expect(statusOf(factor, '(x+2)(x+1)', [FACTOR])).toBe('correct:EQUIVALENT');
    expect(statusOf(factor, '(x+1)(x+2)', [FACTOR])).toBe('correct:EQUIVALENT');
  });

  it('no form stated: any equivalent answer passes (form is never invented)', () => {
    const plain = item(5, { type: 'text', value: 'x^2+3x+2' }, '5) أوجد ناتج (x+1)(x+2)');
    expect(statusOf(expand, '(x+1)(x+2)', [plain])).toBe('correct:EQUIVALENT');
  });

  const numberTask = (number: number, text: string) =>
    item(number, { type: 'number', value: 0.75 }, text);
  const quarter = (number: number) =>
    bound(number, {
      prompt: `حل السؤال ${number}`,
      inputType: 'numeric',
      key: { kind: 'numeric', value: '0.75' },
    });

  it('a fraction answer 3/4 where the task allows fractions is accepted', () => {
    expect(statusOf(quarter(7), '3/4', [numberTask(7, '7) أوجد ناتج 3 ÷ 4')])).toBe(
      'correct:MATCH',
    );
    const asFraction = numberTask(7, '7) اكتب ناتج 3 ÷ 4 في صورة كسر');
    expect(statusOf(quarter(7), '3/4', [asFraction])).toBe('correct:MATCH');
    expect(statusOf(quarter(7), '0.75', [asFraction])).toBe('incorrect:FORM');
  });

  it('a fraction answer where the task asks for a decimal is rejected (form)', () => {
    const asDecimal = numberTask(8, '8) اكتب ناتج 3 ÷ 4 في صورة عدد عشري');
    expect(statusOf(quarter(8), '3/4', [asDecimal])).toBe('incorrect:FORM');
    expect(statusOf(quarter(8), '0.75', [asDecimal])).toBe('correct:MATCH');
  });

  it('rounding required: the required precision only; "at least" accepts more places', () => {
    const required = item(9, { type: 'number', value: 3.24 }, '9) قرّب 3.238 لأقرب جزء من مئة');
    const atLeast = item(
      9,
      { type: 'number', value: 3.24 },
      '9) اكتب 3.238 مقربًا لأقرب جزء من مئة على الأقل',
    );
    const rounded = bound(9, {
      prompt: 'حل السؤال 9',
      inputType: 'numeric',
      key: { kind: 'numeric', value: '3.24' },
    });
    expect(statusOf(rounded, '3.24', [required])).toBe('correct:MATCH');
    expect(statusOf(rounded, '3.240', [required])).toBe('incorrect:PRECISION');
    expect(statusOf(rounded, '3.238', [required])).toBe('incorrect:WRONG_VALUE');
    expect(statusOf(rounded, '3.238', [atLeast])).toBe('correct:MATCH');
    expect(statusOf(rounded, '3.2', [atLeast])).toBe('incorrect:WRONG_VALUE');
    // The author's copy of the stated rounding binds; the same rounding on an item that does
    // not state it never does (its `decimals` would widen an exact guide answer).
    const copied = bound(9, {
      prompt: 'حل السؤال 9',
      inputType: 'numeric',
      key: { kind: 'numeric', value: '3.24', decimals: 2, rounding: 'required' },
    });
    expect(verifyActivityBinding(copied, [required])).not.toBeNull();
    expect(statusOf(copied, '3.24', [required])).toBe('correct:MATCH');
    const unstated = item(9, { type: 'number', value: 3.24 }, '9) أوجد 3.24');
    expect(
      verifyActivityBinding(
        bound(9, {
          prompt: 'حل السؤال 9',
          inputType: 'numeric',
          key: { kind: 'numeric', value: '3.24', decimals: 2 },
        }),
        [unstated],
      ),
    ).toBeNull();
  });

  it('a form or rounding the source does not state is taken off the key at generation', () => {
    const PLAIN = item(5, { type: 'text', value: 'x^2+3x+2' }, '5) أوجد ناتج (x+1)(x+2)');
    const invented = bound(5, {
      prompt: 'حل السؤال 5',
      inputType: 'math_expression',
      key: { kind: 'math_expression', expression: 'x^2+3x+2', form: 'expanded' },
    });
    const guard = {
      planOf: () => ({ role: 'try', items: [{ ...PLAIN, label: '5', element: 'try_it' }] }),
      checkNarration: () => [],
      itemQuestionText: () => PLAIN.questionText,
    } as unknown as GuideAnswerGuard;
    const gate = activityGateFor(
      { key: LESSON_BUDGET_V16_TEACHING_MODEL.key, version: 'g5.v16' },
      'MATH',
      guard,
      { id: 'o1', type: 'slide', title: 'T', order: 1 } as unknown as SceneOutline,
    )!;
    gate.check([invented as Action]);
    expect((invented.key as { form?: string }).form).toBeUndefined();
    const stated = bound(6, {
      prompt: 'حل السؤال 6',
      inputType: 'math_expression',
      key: { kind: 'math_expression', expression: '(x+1)(x+2)', form: 'factored' },
    });
    const FACTORED = item(6, { type: 'text', value: '(x+1)(x+2)' }, '6) حلّل: x^2+3x+2');
    const factorGuard = {
      planOf: () => ({ role: 'try', items: [{ ...FACTORED, label: '6', element: 'try_it' }] }),
      checkNarration: () => [],
      itemQuestionText: () => FACTORED.questionText,
    } as unknown as GuideAnswerGuard;
    activityGateFor(
      { key: LESSON_BUDGET_V16_TEACHING_MODEL.key, version: 'g5.v16' },
      'MATH',
      factorGuard,
      { id: 'o1', type: 'slide', title: 'T', order: 1 } as unknown as SceneOutline,
    )!.check([stated as Action]);
    expect((stated.key as { form?: string }).form).toBe('factored');
  });
});

describe('C matrix: true/false and book choice', () => {
  // The item's own question text, as `guideItemQuestionText` reads it (its label out).
  const TRUTH = item(10, { type: 'bool', value: false }, 'العدد 12 عدد فردي.');
  const truth = (over: Record<string, unknown> = {}) =>
    bound(10, {
      pattern: 'understanding_check',
      prompt: 'صح أم خطأ: العدد 12 عدد فردي.',
      inputType: 'true_false',
      key: { kind: 'true_false', value: false },
      ...over,
    });

  it('bound to a guide bool item the prompt restates: right and wrong graded correctly', () => {
    expect(statusOf(truth(), 'خطأ', [TRUTH])).toBe('correct:MATCH');
    expect(statusOf(truth(), 'صح', [TRUTH])).toBe('incorrect:WRONG_VALUE');
  });

  it('with no bound item: no authority (C-R path), never graded', () => {
    const unbound = truth({ authority: undefined });
    expect(verifyActivityBinding(unbound, [TRUTH], { requireBinding: true })).toBeNull();
    expect(grade(unbound, 'خطأ', [TRUTH]).result.status).toBe('not_gradable');
  });

  // P4 GT-05c (replaces prior residual lead ruling 6): book choice verifies ONLY when trusted
  // option-text mapping exists (here, the item's own printed book options map «ب» → «4»);
  // unmapped letters still fail closed (never letter-only grading).
  const CHOICE = item(11, { type: 'choice', value: 'ب' }, '11) أي الأعداد زوجي؟ أ) 3 ب) 4 ج) 5');
  const choice = (options: Array<{ label: string; value: string }>) =>
    bound(11, {
      pattern: 'understanding_check',
      prompt: 'حل السؤال 11: أي الأعداد زوجي؟',
      inputType: 'choice',
      options,
      key: { kind: 'choice', values: ['B'] },
    });

  it('book choice whose option texts map one-to-one verifies and grades via trusted option text (P4 GT-05c)', () => {
    const mapped = choice([
      { label: '3', value: 'A' },
      { label: '4', value: 'B' },
      { label: '5', value: 'C' },
    ]);
    expect(verifyActivityBinding(mapped, [CHOICE])?.authority).toBe('teacher_guide');
    expect(grade(mapped, 'B', [CHOICE]).result.status).toBe('correct');
    expect(grade(mapped, 'A', [CHOICE]).result.status).toBe('incorrect');
  });

  it('book choice with unmapped letters: no authority (C-R path)', () => {
    const unmapped = choice([
      { label: 'سبعة', value: 'A' },
      { label: 'ثمانية', value: 'B' },
    ]);
    expect(verifyActivityBinding(unmapped, [CHOICE])).toBeNull();
  });
});

describe('C matrix: open text and the refusal path', () => {
  it('open text bound to a guide item: the grader context is the guide answer (no grader call)', () => {
    const OPEN = item(12, undefined, '12) لماذا يجف الماء في الشمس أسرع؟', {
      modelAnswer: { kind: 'possible', text: 'لأن التبخر يحتاج طاقة حرارية' },
    });
    const open = bound(12, {
      pattern: 'reasoning_challenge',
      prompt: 'السؤال 12: لماذا يجف الماء في الشمس أسرع؟',
      inputType: 'free_text',
      evaluation: 'graded',
      help: { explanation: 'شرح مولَّد' },
    });
    const bound12 = grade(open, 'بسبب الحرارة', [OPEN]);
    expect(bound12.result.status).toBe('pending_review');
    expect(bound12.gradingContext?.modelAnswer).toBe('لأن التبخر يحتاج طاقة حرارية');
    expect(grade({ ...open, authority: undefined } as never, 'x', [OPEN])).not.toHaveProperty(
      'gradingContext',
    );
  });

  it('an unbound assessment after the one re-ask: labelled practice or a visible issue, never silent', async () => {
    const guard = {
      planOf: () => ({ role: 'try', items: [] }),
      checkNarration: () => [],
      itemQuestionText: () => '',
    } as unknown as GuideAnswerGuard;
    const gate = () =>
      activityGateFor(
        { key: LESSON_BUDGET_V16_TEACHING_MODEL.key, version: 'g5.v16' },
        'PHYSICS',
        guard,
        { id: 'o1', type: 'slide', title: 'T', order: 1 } as unknown as SceneOutline,
      )!;
    const unbound = (pattern: string) =>
      activity({
        pattern,
        prompt: 'ما طول الضلع؟',
        inputType: 'numeric',
        key: { kind: 'numeric', value: '12' },
      }) as Action;
    const codes: string[] = [];
    const optional = await settleActivityGate(
      gate(),
      [unbound('understanding_check')],
      vi.fn(async () => [unbound('understanding_check')]),
      { onCodes: (found) => void codes.push(...found) },
    );
    expect((optional[0] as ActivityAction & { practice?: string }).practice).toBe('ungraded');
    expect(codes).toContain('ACTIVITY_UNGRADED_PRACTICE');
    const missing: unknown[] = [];
    await settleActivityGate(
      gate(),
      [unbound('independent_application')],
      vi.fn(async () => [unbound('independent_application')]),
      { onAuthorityMissing: (found) => void missing.push(...found) },
    );
    expect(missing).toHaveLength(1);
  });
});
