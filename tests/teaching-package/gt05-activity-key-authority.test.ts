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
    expect(
      activityKeyAuthority(numeric('12', { unit: 'سم', tolerance: { relative: 0.005 } }), {
        guideItems,
      }),
    ).toBe('teacher_guide');
  });

  it('equivalent expressions and alternative notation have authority; non-equivalent ones none', () => {
    const guideItems = [item(text('2x+6'))];
    expect(activityKeyAuthority(expression('2(x+3)'), { guideItems })).toBe('teacher_guide');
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
    const chosen = activity({
      inputType: 'choice',
      options,
      key: { kind: 'choice', values: ['A'] },
    }) as ActivityAction;
    expect(activityKeyAuthority(chosen, { guideItems: [item(num(12, 'سم'))] })).toBe(
      'teacher_guide',
    );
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
    expect(activityKeyAuthority(calc('كم ناتج 1 ÷ 3؟', '0.33', { decimals: 2 }))).toBe(
      'deterministic_calculation',
    );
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

  it('keeps a source-backed key as a scored activity', () => {
    const gate = activityGateFor(V16, 'MATH', guardWith([num(12, 'سم')]), slide)!;
    const backed = numeric('12', { unit: 'سم' });
    expect(gate.check([backed])).toEqual([]);
    const step = { ...backed, pattern: 'step_completion' } as Action;
    expect(gate.check([step])).toEqual([]);
  });

  it('PHYSICS, CHEMISTRY, BIOLOGY: an unauthoritative key is kept acknowledged, key and explanation out, with no re-ask', async () => {
    for (const subject of ['PHYSICS', 'CHEMISTRY', 'BIOLOGY']) {
      const gate = activityGateFor(V16, subject, null, slide)!;
      const unproven = numeric('7', { unit: 'm/s' });
      const withHelp = { ...unproven, help: { hint: 'h', explanation: 'السرعة 7' } } as Action;
      const findings = gate.check([withHelp]);
      expect(findings).toEqual([
        { code: 'ACTIVITY_KEY_UNAUTHORITATIVE', index: 0, type: 'activity' },
      ]);
      expect(gate.reaskable(findings)).toBe(false);
      const reask = vi.fn();
      const onCodes = vi.fn();
      const onStripped = vi.fn();
      const kept = (await settleActivityGate(gate, [withHelp], reask, {
        onCodes,
        onStripped,
      })) as ActivityAction[];
      expect(reask).not.toHaveBeenCalled();
      expect(onCodes).toHaveBeenCalledWith(['ACTIVITY_KEY_UNAUTHORITATIVE']);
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

  it('MATH v6: an unproven step completion or guided discovery leaves (X3 / d-9 (c)), never becomes guided practice, with no re-ask', async () => {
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
        expect(gate.reaskable(findings)).toBe(false);
        const reask = vi.fn();
        expect(await settleActivityGate(gate, [speech(), step], reask)).toEqual([speech()]);
        expect(reask).not.toHaveBeenCalled();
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

const speechAction = { id: 's', type: 'speech', text: 'نص' } as Action;
function speech(): Action {
  return speechAction;
}
