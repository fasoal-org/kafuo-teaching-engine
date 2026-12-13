/**
 * GT-05 (audit PA-04 / VIX-05): an in-slide activity key must never verify itself. A
 * graded activity needs authoritative evidence (the teacher guide's approved answer of an
 * item on the slide, or a supported deterministic calculation of what the prompt states
 * in full); without it the activity is not scored: it is acknowledged (the key and the
 * generated explanation leave), or, for a MATH step completion or guided discovery (X3 /
 * d-9 (c)), it leaves the slide. Pure: stubs only, no model call.
 */
import { describe, expect, it, vi } from 'vitest';

import type { Action, ActivityAction } from '@openmaic/dsl';
import { screenNonDevelopmentActions } from '@openmaic/generation';

import { assessActivityKey } from '@/lib/interaction/activity';
import { verifyCheckQuizKeys } from '@/lib/server/teaching-package/check-quiz-keys';
import {
  bindableGuideItemsOf,
  gradeActivityInScenes,
} from '@/lib/server/teaching-package/learner-activity';
import {
  activityGateFor,
  activityGateIssue,
  removalFindings,
  settleActivityGate,
} from '@/lib/server/teaching-package/activity-generation-gate';
import {
  activityKeyAuthority,
  promptCalculationValue,
} from '@/lib/server/teaching-package/activity-key-authority';
import { LESSON_BUDGET_V16_TEACHING_MODEL } from '@/lib/server/teaching-package/book-coverage';
import type { GuideAnswerGuard } from '@/lib/server/teaching-package/guide-answer-guard';
import type { KeyedGuideItem } from '@/lib/server/teaching-package/guide-answers';
import type { SceneOutline } from '@/lib/types/generation';

const V16 = { key: LESSON_BUDGET_V16_TEACHING_MODEL.key, version: 'g5.v16' };
const slide = { id: 'o1', type: 'slide', title: 'T', order: 1 } as unknown as SceneOutline;

const activity = (overrides: Partial<ActivityAction>): Action =>
  ({
    id: 'a1',
    type: 'activity',
    pattern: 'understanding_check',
    prompt: 'كم ناتج 15 ÷ 3؟',
    inputType: 'numeric',
    evaluation: 'deterministic',
    key: { kind: 'numeric', value: '5' },
    ...overrides,
  }) as Action;

describe('GT-05 reproduction: a self-consistent wrong key is admitted today', () => {
  it('MATH v6: a step completion keyed 6 for «15 ÷ 3» is not admitted as verified', () => {
    const gate = activityGateFor(V16, 'MATH', null, slide)!;
    const wrong = activity({ pattern: 'step_completion', key: { kind: 'numeric', value: '6' } });
    const codes = gate.check([wrong]).map((finding) => finding.code);
    expect(codes).toContain('ACTIVITY_MATH_STEP_KEY_UNVERIFIED');
    expect(gate.strip([wrong], gate.check([wrong]))).toEqual([]);
  });

  it('PHYSICS: a deterministic key with no authority is never kept as a scored activity', () => {
    const gate = activityGateFor(V16, 'PHYSICS', null, slide)!;
    const wrong = activity({
      prompt: 'ما سرعة الجسم بعد ثانيتين؟',
      key: { kind: 'numeric', value: '7', unit: 'm/s' },
    });
    const kept = gate.strip([wrong], gate.check([wrong])) as ActivityAction[];
    expect(kept.every((action) => action.evaluation !== 'deterministic')).toBe(true);
  });
});

type Answer = KeyedGuideItem['answer'];
const item = (answer: Answer) => ({ answer });
const num = (value: number, unit?: string): Answer => ({
  type: 'number',
  value,
  ...(unit ? { unit } : {}),
});
const text = (value: string): Answer => ({ type: 'text', value });

const numeric = (value: string, extra: Record<string, unknown> = {}): ActivityAction =>
  activity({
    prompt: 'ما طول الضلع؟',
    key: { kind: 'numeric', value, ...extra } as ActivityAction['key'],
  }) as ActivityAction;
const expression = (value: string): ActivityAction =>
  activity({
    prompt: 'اكتب العبارة بصورة أخرى',
    inputType: 'math_expression',
    key: { kind: 'math_expression', expression: value },
  }) as ActivityAction;

describe('GT-05 adversarial fixtures: teacher-guide authority', () => {
  it('a valid source-backed key has authority; a structurally valid wrong one has none', () => {
    expect(
      activityKeyAuthority(numeric('12', { unit: 'سم' }), { guideItems: [item(num(12, 'سم'))] }),
    ).toBe('teacher_guide');
    expect(
      activityKeyAuthority(numeric('13', { unit: 'سم' }), { guideItems: [item(num(12, 'سم'))] }),
    ).toBeNull();
  });

  it('wrong units, wrong sign and a wider tolerance than the approved answer have none', () => {
    const guideItems = [item(num(12, 'سم'))];
    expect(activityKeyAuthority(numeric('12', { unit: 'م' }), { guideItems })).toBeNull();
    // The same unit through its alias is the approved answer.
    expect(activityKeyAuthority(numeric('12', { unit: 'cm' }), { guideItems })).toBe(
      'teacher_guide',
    );
    expect(activityKeyAuthority(numeric('5'), { guideItems: [item(num(-5))] })).toBeNull();
    expect(
      activityKeyAuthority(numeric('12', { unit: 'سم', tolerance: { absolute: 2 } }), {
        guideItems,
      }),
    ).toBeNull();
    // Challenge 2 (correction, not a weakening): an exact approved answer allows no width,
    // so even a 0.5 % tolerance marks a response the book does not give correct.
    expect(
      activityKeyAuthority(numeric('12', { unit: 'سم', tolerance: { relative: 0.005 } }), {
        guideItems,
      }),
    ).toBeNull();
  });

  it('equivalent expressions and alternative notation have authority; non-equivalent ones none', () => {
    const guideItems = [item(text('2x+6'))];
    // Challenge 2 (correction, not a weakening): the key must be the approved answer as
    // written (terms in any order); an unexpanded 2(x+3) is not the key of «expand → 2x+6».
    expect(activityKeyAuthority(expression('2(x+3)'), { guideItems })).toBeNull();
    expect(activityKeyAuthority(expression('6+2x'), { guideItems })).toBe('teacher_guide');
    expect(activityKeyAuthority(expression('2x+3'), { guideItems })).toBeNull();
    // Arabic-Indic digits and decimal separator: the same approved number.
    expect(activityKeyAuthority(numeric('٣٫٥'), { guideItems: [item(num(3.5))] })).toBe(
      'teacher_guide',
    );
  });

  it('an ambiguous binding (two items share the answer), a book choice and a true/false key have none', () => {
    expect(
      activityKeyAuthority(numeric('12'), { guideItems: [item(num(12)), item(num(12))] }),
    ).toBeNull();
    const options = [
      { label: '12 سم', value: 'A' },
      { label: '15 سم', value: 'B' },
    ];
    // Challenge 2 fixture correction: the default prompt («كم ناتج 15 ÷ 3؟») computes 5,
    // which contradicts a key of 12 (P2); this fixture asks for the length instead.
    const chosen = activity({
      prompt: 'ما طول الضلع؟',
      inputType: 'choice',
      options,
      key: { kind: 'choice', values: ['A'] },
    }) as ActivityAction;
    expect(activityKeyAuthority(chosen, { guideItems: [item(num(12, 'سم'))] })).toBe(
      'teacher_guide',
    );
    // On the calculation prompt the same key contradicts the computed 5: none.
    expect(
      activityKeyAuthority(
        { ...chosen, prompt: 'كم ناتج 15 ÷ 3؟' },
        { guideItems: [item(num(12, 'سم'))] },
      ),
    ).toBeNull();
    // The keyed option is not the approved one, or another option states it too.
    expect(
      activityKeyAuthority(
        { ...chosen, key: { kind: 'choice', values: ['B'] } },
        {
          guideItems: [item(num(12, 'سم'))],
        },
      ),
    ).toBeNull();
    expect(
      activityKeyAuthority(
        { ...chosen, options: [options[0]!, { label: '12 سم تقريبًا', value: 'B' }] },
        { guideItems: [item(num(12, 'سم'))] },
      ),
    ).toBeNull();
    expect(
      activityKeyAuthority(chosen, { guideItems: [item({ type: 'choice', value: 'أ' })] }),
    ).toBeNull();
    const truth = activity({
      inputType: 'true_false',
      key: { kind: 'true_false', value: true },
    }) as ActivityAction;
    expect(
      activityKeyAuthority(truth, { guideItems: [item({ type: 'bool', value: true })] }),
    ).toBeNull();
  });

  it('missing authority: no guide item and no calculation', () => {
    expect(activityKeyAuthority(numeric('12'))).toBeNull();
    expect(activityKeyAuthority(numeric('12'), { guideItems: [] })).toBeNull();
  });
});

describe('GT-05 adversarial fixtures: deterministic calculation from the prompt', () => {
  const calc = (prompt: string, value: string, extra: Record<string, unknown> = {}) =>
    activity({
      prompt,
      key: { kind: 'numeric', value, ...extra } as ActivityAction['key'],
    }) as ActivityAction;

  it('computes one closed calculation behind a supported cue', () => {
    expect(promptCalculationValue('كم ناتج 15 ÷ 3؟')).toBe(5);
    expect(promptCalculationValue('احسب: ٢ × (٣ + ٤)')).toBe(14);
    expect(activityKeyAuthority(calc('كم ناتج 15 ÷ 3؟', '5'))).toBe('deterministic_calculation');
    expect(activityKeyAuthority(calc('كم ناتج 15 ÷ 3؟', '6'))).toBeNull();
    expect(activityKeyAuthority(calc('كم ناتج 15 ÷ 3؟', '-5'))).toBeNull();
  });

  it('rounding only to the decimals the key states, never a wider tolerance', () => {
    expect(activityKeyAuthority(calc('كم ناتج 1 ÷ 3؟', '0.33'))).toBeNull();
    // GTP fix-plan V1.1 C4 (R3-07, changed expectation, labelled): the precision of a
    // non-terminating result is the TASK's — the rounding the prompt states — never the key's
    // own `decimals`. Was: `decimals: 2` alone authorized 0.33.
    expect(activityKeyAuthority(calc('كم ناتج 1 ÷ 3؟', '0.33', { decimals: 2 }))).toBeNull();
    expect(
      activityKeyAuthority(calc('كم ناتج 1 ÷ 3 مقربًا لأقرب جزء من مئة؟', '0.33', { decimals: 2 })),
    ).toBe('deterministic_calculation');
    expect(activityKeyAuthority(calc('كم ناتج 7 ÷ 2؟', '4'))).toBeNull();
    expect(
      activityKeyAuthority(calc('كم ناتج 15 ÷ 3؟', '5', { tolerance: { absolute: 1 } })),
    ).toBeNull();
    // A unit on the key: the calculation has none, so it cannot be told.
    expect(activityKeyAuthority(calc('كم ناتج 15 ÷ 3؟', '5', { unit: 'سم' }))).toBeNull();
  });

  it('an ambiguous task, an unsupported expression or a variable is not a supported calculation', () => {
    expect(promptCalculationValue('ما ضعف ناتج 15 ÷ 3؟')).toBeNull();
    expect(activityKeyAuthority(calc('ما ضعف ناتج 15 ÷ 3؟', '5'))).toBeNull();
    expect(promptCalculationValue('احسب 3 ± 2')).toBeNull();
    expect(promptCalculationValue('ما قيمة س + 2؟')).toBeNull();
    expect(promptCalculationValue('كم ناتج 15 ÷ 3 = 5؟')).toBeNull();
    expect(promptCalculationValue('15 ÷ 3')).toBeNull();
    expect(promptCalculationValue('كم ناتج 15 سم + 3 سم؟')).toBeNull();
  });
});

describe('GT-05 at the gate (g5.v16): unscored, never scored on self-agreement', () => {
  const guardWith = (answers: Answer[]) =>
    ({
      planOf: (id: string) =>
        id === 'o1' ? { role: 'try', items: answers.map((answer) => ({ answer })) } : undefined,
      checkNarration: () => [],
    }) as unknown as GuideAnswerGuard;

  // GTP fix-plan V1.1 C2 (changed expectation, labelled): a source-backed key is scored only
  // through its binding — the author names the item («1A») and the prompt cites it; the
  // same key with no binding (value matching alone) has no authority.
  it('keeps a source-backed key as a scored activity (C2: only when bound)', () => {
    const bound = {
      contentUnitId: 'u-1',
      label: '1A',
      element: 'try_it',
      number: 1,
      letter: 'A',
      display: '1A',
      answer: num(12, 'سم'),
    };
    const guard = {
      planOf: (id: string) => (id === 'o1' ? { role: 'try', items: [bound] } : undefined),
      checkNarration: () => [],
      // L3 correction B1 (changed fixture, labelled): the item's own book question. With an
      // unknown question text a cited prompt that adds words of its own has no authority.
      itemQuestionText: () => 'أوجد طول ضلع المربع.',
    } as unknown as GuideAnswerGuard;
    const gate = activityGateFor(V16, 'MATH', guard, slide)!;
    const backed = {
      ...numeric('12', { unit: 'سم' }),
      prompt: 'ما طول الضلع في السؤال 1A؟',
      authority: { source: 'guide_item', item: '1A' },
    } as unknown as Action;
    expect(gate.check([backed])).toEqual([]);
    const step = { ...backed, pattern: 'step_completion' } as Action;
    expect(gate.check([step])).toEqual([]);
    const unbound = { ...numeric('12', { unit: 'سم' }), prompt: 'ما طول الضلع في السؤال 1A؟' };
    expect(gate.check([unbound as Action]).map((finding) => finding.code)).toContain(
      'ACTIVITY_KEY_UNAUTHORITATIVE',
    );
  });

  // GTP fix-plan V1.1 C1-refusal (owner ruling C-R, changed expectation): the missing
  // authority now joins the single bounded re-ask (was: never re-asked); still failing after
  // it, the optional activity is kept acknowledged as before, labelled ungraded practice.
  it('PHYSICS, CHEMISTRY, BIOLOGY: an unauthoritative key gets the one re-ask, then is kept acknowledged, key and explanation out', async () => {
    for (const subject of ['PHYSICS', 'CHEMISTRY', 'BIOLOGY']) {
      const gate = activityGateFor(V16, subject, null, slide)!;
      const unproven = numeric('7', { unit: 'm/s' });
      const withHelp = { ...unproven, help: { hint: 'h', explanation: 'السرعة 7' } } as Action;
      const findings = gate.check([withHelp]);
      expect(findings).toEqual([
        { code: 'ACTIVITY_KEY_UNAUTHORITATIVE', index: 0, type: 'activity' },
      ]);
      expect(gate.reaskable(findings)).toBe(true);
      const reask = vi.fn(async () => [withHelp]);
      const onCodes = vi.fn();
      const onStripped = vi.fn();
      const kept = (await settleActivityGate(gate, [withHelp], reask, {
        onCodes,
        onStripped,
      })) as ActivityAction[];
      expect(reask).toHaveBeenCalledTimes(1);
      expect(onCodes).toHaveBeenCalledWith(['ACTIVITY_KEY_UNAUTHORITATIVE']);
      expect(onCodes).toHaveBeenCalledWith(['ACTIVITY_UNGRADED_PRACTICE']);
      expect(kept).toHaveLength(1);
      expect(kept[0]!.evaluation).toBe('ack');
      expect(kept[0]!.key).toBeUndefined();
      expect(kept[0]!.help).toEqual({ hint: 'h' });
      expect(gate.check(kept)).toEqual([]);
      // Recorded as codes only: nothing was removed, so no scene issue (never blocks Submit).
      expect(onStripped).not.toHaveBeenCalled();
      expect(removalFindings(findings)).toEqual([]);
    }
  });

  it('a removal beside an unscored activity is the only scene issue', async () => {
    const gate = activityGateFor(V16, 'PHYSICS', null, slide)!;
    const unproven = numeric('7');
    const leaky = activity({ id: 'leak', prompt: 'الجواب 5 ، اكتبه' });
    const onStripped = vi.fn();
    const kept = await settleActivityGate(
      gate,
      [unproven as Action, leaky],
      async () => [unproven as Action, leaky],
      { onStripped },
    );
    expect(kept.map((action) => (action as ActivityAction).evaluation)).toEqual(['ack']);
    const removed = onStripped.mock.calls[0]![0] as Array<{ index: number }>;
    expect(removed.every((finding) => finding.index === 1)).toBe(true);
    expect(activityGateIssue(removed as never).message).toContain('ACTIVITY_ANSWER_LEAK');
  });

  it('a graded open activity is kept acknowledged (its only reference is generated)', () => {
    const gate = activityGateFor(V16, 'PHYSICS', null, slide)!;
    const open = activity({
      pattern: 'reasoning_challenge',
      inputType: 'free_text',
      evaluation: 'graded',
      key: undefined,
      help: { explanation: 'لأن …' },
    });
    const kept = gate.strip([open], gate.check([open])) as ActivityAction[];
    expect(kept.map((action) => action.evaluation)).toEqual(['ack']);
    expect(kept[0]!.help).toBeUndefined();
  });

  // GTP fix-plan V1.1 C1-refusal (changed expectation): the one bounded re-ask now covers the
  // missing authority too (was: never re-asked); a step still unproven after it still leaves
  // (X3 / d-9 (c) and the Math guided-practice restriction unchanged).
  it('MATH v6: an unproven step completion or guided discovery leaves (X3 / d-9 (c)), never becomes guided practice, after the one re-ask', async () => {
    const gate = activityGateFor(V16, 'MATH', guardWith([num(3)]), slide)!;
    // Wrong and right intermediate steps alike: the guide states only the final answer.
    for (const value of ['7', '6']) {
      for (const pattern of ['step_completion', 'guided_discovery'] as const) {
        const step = activity({
          pattern,
          prompt: '2x + 4 = 10 ، إذن 2x = ؟',
          key: { kind: 'numeric', value },
        });
        const findings = gate.check([step]);
        expect(gate.reaskable(findings)).toBe(true);
        const reask = vi.fn(async () => [speech(), step]);
        expect(await settleActivityGate(gate, [speech(), step], reask)).toEqual([speech()]);
        expect(reask).toHaveBeenCalledTimes(1);
      }
    }
    // A leak beside the missing authority still gets its one re-ask (existing rule).
    const leaky = activity({
      pattern: 'step_completion',
      prompt: 'الجواب 6 ، اكتبه',
      key: { kind: 'numeric', value: '6' },
    });
    expect(gate.reaskable(gate.check([leaky]))).toBe(true);
  });

  it('a MATH understanding check without authority is kept acknowledged (the pattern permits it)', () => {
    const gate = activityGateFor(V16, 'MATH', null, slide)!;
    const check = activity({ prompt: 'ما مساحة المربع؟', key: { kind: 'numeric', value: '9' } });
    const kept = gate.strip([check], gate.check([check])) as ActivityAction[];
    expect(kept.map((action) => action.evaluation)).toEqual(['ack']);
  });
});

describe('GT-05 challenge 2: the key is the approved answer, never close to it', () => {
  const probe = (prompt: string, key: Record<string, unknown>): ActivityAction =>
    activity({
      pattern: 'reasoning_challenge',
      prompt,
      key: { kind: 'numeric', ...key } as ActivityAction['key'],
    }) as ActivityAction;

  it('P1 / P1b: a key inside the guide reading closeness (1 %, 5 %) is not the approved answer', () => {
    const p1 = probe('ما مساحة المستطيل في التمرين؟', { value: '12.1' });
    expect(activityKeyAuthority(p1, { guideItems: [item(num(12))] })).toBeNull();
    const p1b = probe('قدّر الناتج', { value: '75' });
    expect(
      activityKeyAuthority(p1b, {
        guideItems: [item({ type: 'number', value: 71.9, approximate: true })],
      }),
    ).toBeNull();
    // The approved value itself keeps its authority.
    expect(
      activityKeyAuthority(probe('ما مساحة المستطيل في التمرين؟', { value: '12' }), {
        guideItems: [item(num(12))],
      }),
    ).toBe('teacher_guide');
  });

  it('P2: a key that contradicts the prompt calculation has no authority, guide or not', () => {
    const p2 = probe('احسب 3 × 5', { value: '12' });
    expect(activityKeyAuthority(p2, { guideItems: [item(num(12)), item(num(40))] })).toBeNull();
    const right = probe('احسب 3 × 5', { value: '15' });
    expect(activityKeyAuthority(right, { guideItems: [item(num(15)), item(num(40))] })).toBe(
      'teacher_guide',
    );
  });

  it('P3 / P12: rounding or a tolerance wider than the approved answer has none', () => {
    expect(
      activityKeyAuthority(probe('كم عدد الطلاب؟', { value: '12', decimals: 0 }), {
        guideItems: [item(num(12))],
      }),
    ).toBeNull();
    expect(
      activityKeyAuthority(probe('أوجد', { value: '100', tolerance: { absolute: 1 } }), {
        guideItems: [item(num(100))],
      }),
    ).toBeNull();
    // An approximate approved answer keeps the guide's own approximate reading as its width.
    expect(
      activityKeyAuthority(probe('قدّر الناتج', { value: '71.9', tolerance: { relative: 0.01 } }), {
        guideItems: [item({ type: 'number', value: 71.9, approximate: true })],
      }),
    ).toBe('teacher_guide');
  });

  it('P4: rounding never covers a different value in a calculation', () => {
    expect(activityKeyAuthority(probe('احسب 0.4 + 0.3', { value: '1', decimals: 0 }))).toBeNull();
    expect(activityKeyAuthority(probe('احسب 0.4 + 0.3', { value: '0.7', decimals: 1 }))).toBeNull();
    expect(activityKeyAuthority(probe('احسب 3 × 4', { value: '12', decimals: 0 }))).toBeNull();
    expect(activityKeyAuthority(probe('احسب 0.4 + 0.3', { value: '0.7' }))).toBe(
      'deterministic_calculation',
    );
    // A result with no finite decimal form is keyed rounded to the places the PROMPT states.
    // GTP fix-plan V1.1 C4 (changed expectation, labelled): was the key's own decimals.
    expect(
      activityKeyAuthority(probe('كم ناتج 2 ÷ 3؟', { value: '0.67', decimals: 2 })),
    ).toBeNull();
    expect(
      activityKeyAuthority(
        probe('كم ناتج 2 ÷ 3 مقربًا لأقرب جزء من مئة؟', { value: '0.67', decimals: 2 }),
      ),
    ).toBe('deterministic_calculation');
  });

  // GTP remediation round-3 fix 7: a closed calculation is compared as an exact rational: a
  // finite decimal (denominator of 2s and 5s only) is keyed exactly, whatever its size or
  // number of places; only a non-terminating one is keyed rounded to the key's decimals.
  it('round-3 fix 7: exact rational calculation (large values, finite decimals past 9 places)', () => {
    const calc = (prompt: string, key: Record<string, unknown>) =>
      activityKeyAuthority(probe(prompt, key));
    // 2000000001 ÷ 2 = 1000000000.5: a key off by 0.5 has no authority.
    expect(calc('احسب 2000000001 ÷ 2', { value: '1000000001' })).toBeNull();
    expect(calc('احسب 2000000001 ÷ 2', { value: '1000000000' })).toBeNull();
    expect(calc('احسب 2000000001 ÷ 2', { value: '1000000000.5' })).toBe(
      'deterministic_calculation',
    );
    expect(calc('احسب 4000000002 ÷ 2', { value: '2000000001' })).toBe('deterministic_calculation');
    // 1 ÷ 1024 = 0.0009765625 (finite): never keyed rounded.
    expect(calc('احسب 1 ÷ 1024', { value: '0.001', decimals: 3 })).toBeNull();
    expect(calc('احسب 1 ÷ 1024', { value: '0.0009765625' })).toBe('deterministic_calculation');
    // Unchanged: float noise. GTP fix-plan V1.1 C4 (changed expectation, labelled): a
    // non-terminating value is keyed rounded to the places the PROMPT states (was: the key's).
    expect(calc('احسب 0.1 + 0.2', { value: '0.3' })).toBe('deterministic_calculation');
    expect(calc('كم ناتج 1 ÷ 3؟', { value: '0.33', decimals: 2 })).toBeNull();
    expect(calc('كم ناتج 1 ÷ 3 لأقرب جزء من مئة؟', { value: '0.33', decimals: 2 })).toBe(
      'deterministic_calculation',
    );
    expect(calc('كم ناتج 1 ÷ 3؟', { value: '0.33' })).toBeNull();
  });

  it('P5: decimals must be a whole number of 0 or more (structurally invalid otherwise)', () => {
    const p5 = probe('احسب 7 × 8', { value: '56', decimals: -2, tolerance: { absolute: 50 } });
    expect(activityKeyAuthority(p5)).toBeNull();
    expect(assessActivityKey(p5).structural).toBe(false);
    expect(assessActivityKey(probe('احسب 7 × 8', { value: '56', decimals: 1.5 })).structural).toBe(
      false,
    );
    expect(assessActivityKey(probe('احسب 7 × 8', { value: '56', decimals: 0 })).structural).toBe(
      true,
    );
  });

  it('P7: an approved unit needs the key to state the same unit', () => {
    const guide = { guideItems: [item(num(12, 'سم'))] };
    expect(activityKeyAuthority(probe('ما الطول؟', { value: '12' }), guide)).toBeNull();
    expect(activityKeyAuthority(probe('ما الطول؟', { value: '12', unit: 'm' }), guide)).toBeNull();
    expect(activityKeyAuthority(probe('ما الطول؟', { value: '12', unit: 'سم' }), guide)).toBe(
      'teacher_guide',
    );
  });

  // GTP remediation round-3 fix 5: authority needs the SAME unit (normalizeGuideUnit
  // equality), never a unit that only starts with it; a unitless approved answer never
  // authorizes a key that requires a unit.
  it('round-3 fix 5: the key unit equals the approved unit; a required unit needs an approved one', () => {
    const km = { guideItems: [item(num(12, 'كم'))] };
    for (const unit of ['كم في الساعة', 'كم لكل ساعة', 'كم/ساعة', 'm per s', 'سم']) {
      expect(
        activityKeyAuthority(probe('ما المسافة؟', { value: '12', unit }), km),
        unit,
      ).toBeNull();
    }
    for (const unit of ['كم', 'كيلومتر']) {
      expect(activityKeyAuthority(probe('ما المسافة؟', { value: '12', unit }), km), unit).toBe(
        'teacher_guide',
      );
    }
    const unitless = { guideItems: [item(num(12))] };
    expect(
      activityKeyAuthority(
        probe('ما عدد الطلاب؟', { value: '12', unit: 'سم', unitRequired: true }),
        unitless,
      ),
    ).toBeNull();
    expect(activityKeyAuthority(probe('ما عدد الطلاب؟', { value: '12' }), unitless)).toBe(
      'teacher_guide',
    );
  });

  it('P9: an ambiguous expression is not a closed calculation', () => {
    for (const prompt of [
      'احسب 6 ÷ 2(1 + 2)',
      'احسب 6/2(1+2)',
      'احسب 6 ÷ (2)(3)',
      'احسب -3^2',
      'احسب −3^2',
      'احسب 2 × -3^2',
      'احسب 10 % 3',
      'احسب 10 ٪ 3',
    ]) {
      expect(promptCalculationValue(prompt), prompt).toBeNull();
    }
    // Unambiguous neighbours are still computed.
    expect(promptCalculationValue('احسب 6 ÷ 2 × (1 + 2)')).toBe(9);
    expect(promptCalculationValue('احسب 5 - 3^2')).toBe(-4);
    expect(promptCalculationValue('احسب (-3)^2')).toBe(9);
    expect(promptCalculationValue('احسب 2(1 + 2) ÷ 6')).toBe(1);
  });

  // GTP remediation round-3 fix 3: two numbers separated only by whitespace (a mixed number,
  // a stray space) are not a closed calculation: never read as a multiplication.
  it('round-3 fix 3: numbers separated only by whitespace are ambiguous (mixed numbers, Arabic-Indic digits)', () => {
    for (const prompt of [
      'احسب 2 1/2 + 1',
      'احسب 12 3 + 1',
      'احسب 3 1/4 × 4',
      'احسب ٢ ١/٢ + ١',
      'احسب ١٢ ٣ + ١',
      'احسب 2.5 1',
    ]) {
      expect(promptCalculationValue(prompt), prompt).toBeNull();
    }
    // A mixed-number prompt authorizes no key by calculation (key 2 was authorized).
    const mixed = (value: string) =>
      ({
        id: 'a1',
        type: 'activity',
        pattern: 'reasoning_challenge',
        prompt: 'احسب 2 1/2 + 1',
        inputType: 'numeric',
        evaluation: 'deterministic',
        key: { kind: 'numeric', value },
      }) as unknown as ActivityAction;
    expect(activityKeyAuthority(mixed('2'))).toBeNull();
    expect(activityKeyAuthority(mixed('3.5'))).toBeNull();
    // Unambiguous neighbours are still computed.
    expect(promptCalculationValue('احسب 3 × 4')).toBe(12);
    expect(promptCalculationValue('احسب ٣٫٥ + ١')).toBe(4.5);
    expect(promptCalculationValue('احسب 1٬000 + 5')).toBe(1005);
    expect(promptCalculationValue('كم ناتج ١٥ ÷ ٣؟')).toBe(5);
    expect(promptCalculationValue('احسب 2 + 1/2')).toBe(2.5);
  });

  it('P13: a text key on a number item states the approved number exactly', () => {
    const typed = (accepted: string[]) =>
      ({
        ...activity({}),
        pattern: 'reasoning_challenge',
        prompt: 'اكتب',
        inputType: 'free_text',
        key: { kind: 'text', accepted },
      }) as ActivityAction;
    expect(activityKeyAuthority(typed(['12.1']), { guideItems: [item(num(12))] })).toBeNull();
    expect(activityKeyAuthority(typed(['12']), { guideItems: [item(num(12))] })).toBe(
      'teacher_guide',
    );
  });

  it('a choice key on a number item: the keyed option states the approved number exactly', () => {
    const options = [
      { label: '12.1 سم', value: 'A' },
      { label: '15 سم', value: 'B' },
    ];
    const chosen = activity({
      inputType: 'choice',
      options,
      key: { kind: 'choice', values: ['A'] },
    }) as ActivityAction;
    expect(activityKeyAuthority(chosen, { guideItems: [item(num(12, 'سم'))] })).toBeNull();
  });

  it('P14: the typed check-quiz path never verifies 12.1 against 12 (g5.v16 only)', () => {
    const reference = {
      tag: 'ITEM_1',
      item: { number: 1, answer: { type: 'number', value: 12 } },
      question: null,
    } as never;
    const question = (answer: string) =>
      ({
        id: 'q1',
        type: 'numeric',
        question: 'ما المساحة؟',
        answer: [answer],
        reference: 'ITEM_1',
      }) as never;
    const wrong = verifyCheckQuizKeys([question('12.1')], [reference], { typedAnswers: true });
    expect(wrong.verified).toHaveLength(0);
    expect(wrong.failed[0]!.reason).toBe('its key is not the approved answer');
    const right = verifyCheckQuizKeys([question('12')], [reference], { typedAnswers: true });
    expect(right.verified).toHaveLength(1);
    // Pinned path (typedAnswers off): unchanged, a typed question cannot be checked.
    const pinned = verifyCheckQuizKeys([question('12')], [reference]);
    expect(pinned.failed[0]!.reason).toBe('a numeric question cannot be checked');
  });
});

describe('GT-05 challenge 2 (g): the grader re-checks key authority at grade time', () => {
  const explanation = 'الطول 12 سم لأن';
  // GTP fix-plan V1.1 C2 (changed fixtures, labelled): the grader reads the activity's
  // stored binding against the guide items (no unit-wide answers, no plan rebuild).
  const BINDING = { source: 'guide_item', unitId: 'u-1', number: 1, letter: 'A' };
  const scene = (
    key: Record<string, unknown>,
    prompt = 'ما طول الضلع في السؤال 1A؟',
    authority: unknown = BINDING,
  ) => ({
    id: 'scene-1',
    type: 'slide',
    title: 'الطول',
    sourceContentUnitIds: ['u-1'],
    content: { type: 'slide', canvas: { elements: [{ id: 'el', type: 'text' }] } },
    actions: [
      { id: 's', type: 'speech', text: 'نقيس' },
      {
        id: 'act-1',
        type: 'activity',
        pattern: 'understanding_check',
        prompt,
        inputType: 'numeric',
        evaluation: 'deterministic',
        key: { kind: 'numeric', ...key },
        ...(authority ? { authority } : {}),
        help: { hint: 'قِس', explanation },
      },
    ],
  });
  const bindable = (answer: KeyedGuideItem['answer'], number = 1, letter: string | null = 'A') => ({
    contentUnitId: 'u-1',
    number,
    letter,
    display: `${number}${letter ?? ''}`,
    answer,
    // L3 correction B1 (changed fixture, labelled): the item's own book question (was '':
    // a cited prompt with words of its own cannot be bound to an unknown question).
    questionText: 'أوجد طول ضلع المربع.',
  });
  const guideItems = [bindable({ type: 'number' as const, value: 12, unit: 'سم' })];

  it('a key authorized at generation still grades through its stored binding', () => {
    const scenes = [scene({ value: '12', unit: 'سم' })] as never;
    const right = gradeActivityInScenes(
      scenes,
      'scene-1',
      'act-1',
      '12 سم',
      true,
      {},
      {
        guideItems,
      },
    );
    expect(right.result.status).toBe('correct');
    expect(right.explanation).toBe(explanation);
    const wrong = gradeActivityInScenes(
      scenes,
      'scene-1',
      'act-1',
      '13 سم',
      false,
      {},
      {
        guideItems,
      },
    );
    expect(wrong.result.status).toBe('incorrect');
  });

  it('a key without authority (a pre-fix Stage, a workbench patch) is not_gradable, never right or wrong, and reveals nothing', () => {
    for (const key of [{ value: '12.1', unit: 'سم' }, { value: '12' }, { value: '7' }]) {
      const scenes = [scene(key)] as never;
      for (const response of ['12.1 سم', '12', '7', '13']) {
        const graded = gradeActivityInScenes(
          scenes,
          'scene-1',
          'act-1',
          response,
          true,
          {},
          {
            guideItems,
          },
        );
        expect(graded.result.status).toBe('not_gradable');
        expect(graded).not.toHaveProperty('explanation');
      }
      // A blank stays unanswered (the backend's existence check posts a null response).
      expect(
        gradeActivityInScenes(scenes, 'scene-1', 'act-1', null, true, {}, { guideItems }).result
          .status,
      ).toBe('unanswered');
    }
    // C2: a calculation grades only with its stored `calculation` binding.
    const calc = [scene({ value: '5' }, 'كم ناتج 15 ÷ 3؟', { source: 'calculation' })] as never;
    expect(gradeActivityInScenes(calc, 'scene-1', 'act-1', '5', false).result.status).toBe(
      'correct',
    );
    const unboundCalc = [scene({ value: '5' }, 'كم ناتج 15 ÷ 3؟', null)] as never;
    expect(gradeActivityInScenes(unboundCalc, 'scene-1', 'act-1', '5', false).result.status).toBe(
      'not_gradable',
    );
    const wrongCalc = [
      scene({ value: '6' }, 'كم ناتج 15 ÷ 3؟', { source: 'calculation' }),
    ] as never;
    expect(gradeActivityInScenes(wrongCalc, 'scene-1', 'act-1', '6', false).result.status).toBe(
      'not_gradable',
    );
  });

  // GTP fix-plan V1.1 C2 (supersedes round-3 fix 2, labelled): the binding names ONE item,
  // so another item of the unit sharing the answer never matters, and the grader neither
  // rebuilds the plan nor reads the unit-wide answers (R3-02).
  it('C2: the binding names one item; another unit item sharing the answer never matters', () => {
    const twelve = { type: 'number' as const, value: 12 };
    const items = [
      bindable(twelve, 3, null),
      bindable(twelve, 5, null),
      bindable({ type: 'number' as const, value: 12.1 }, 6, null),
    ];
    const bound = (number: number) =>
      [
        scene({ value: '12' }, 'ما ناتج السؤال 3 ؟', {
          source: 'guide_item',
          unitId: 'u-1',
          number,
        }),
      ] as never;
    const grade = (scenes: never, response: string, evidence: { guideItems?: never[] }) =>
      gradeActivityInScenes(scenes, 'scene-1', 'act-1', response, false, {}, evidence).result
        .status;
    expect(grade(bound(3), '12', { guideItems: items as never[] })).toBe('correct');
    expect(grade(bound(3), '13', { guideItems: items as never[] })).toBe('incorrect');
    // The binding names item 6 (12.1): the key 12 is not its approved answer.
    expect(grade(bound(6), '12', { guideItems: items as never[] })).toBe('not_gradable');
    // An unknown item, or no guide items loaded: fail closed.
    expect(grade(bound(9), '12', { guideItems: items as never[] })).toBe('not_gradable');
    expect(grade(bound(3), '12', {})).toBe('not_gradable');
  });

  it('C2: the bindable guide items are read from the retained run like generation read them', () => {
    const snapshot = {
      bookStructure: {
        templateVersionId: '3',
        rules: [],
        units: [
          {
            contentUnitId: '6234',
            kind: 'UNDERSTANDING_CHECK',
            element: 'try_it',
            required: true,
            partIndex: 1,
          },
        ],
      },
      teacherGuide: {
        guideId: 'tg-1',
        items: [
          {
            contentUnitId: '6234',
            label: '1A',
            status: 'approved',
            answer: { type: 'number', value: 12 },
          },
        ],
      },
    };
    const outlines = [
      {
        id: 'o-try',
        type: 'slide',
        order: 1,
        title: 'جرّب',
        description: 'd',
        keyPoints: ['a'],
        slideType: 'content',
        contentRole: 'check_understanding',
        sourceContentUnitIds: ['6234'],
      },
    ];
    const units = [{ unitId: '6234', normalizedText: '1A) الأعداد 3، 6، 9 … ما الحد التالي؟' }];
    // C2 (labelled): the grader reads the guide's bindable items (no plan rebuild): the item,
    // its label and its own question text, from the retained run as generation read them.
    void outlines;
    const input = { teachingModel: V16, guideSource: { snapshot, units }, language: 'ar' };
    const items = bindableGuideItemsOf(input);
    expect(items?.map((entry) => [entry.contentUnitId, entry.number, entry.letter])).toEqual([
      ['6234', 1, 'A'],
    ]);
    expect(items?.[0]?.answer).toEqual({ type: 'number', value: 12 });
    expect(items?.[0]?.questionText).toContain('ما الحد التالي');
    // No guide context (a pinned non-guide model, no retained run): undefined.
    expect(
      bindableGuideItemsOf({ ...input, teachingModel: { key: 'g5', version: 'g5.v8' } }),
    ).toBeUndefined();
    expect(bindableGuideItemsOf({ ...input, guideSource: undefined })).toBeUndefined();
  });

  it('pinned versions never carry an activity: the parse screen drops it', () => {
    const actions = scene({ value: '7' }).actions;
    expect(screenNonDevelopmentActions(actions).map((action) => action.type)).toEqual(['speech']);
  });
});

const speechAction = { id: 's', type: 'speech', text: 'نص' } as Action;
function speech(): Action {
  return speechAction;
}
