/**
 * GTP fix-plan V1.1 D1-review (6 Dec 2026), from the backend F4 review Minor 4: the option-
 * rationale trust boundary is the TE's. At the g5.v16 gate a WRONG option's rationale that
 * names the correct option (its letter — value, key or position — its whole label, or at
 * least 60% of a label of four words or more beyond the prompt's, the m9 rule) or states the
 * bound guide model answer is DROPPED in place: the activity stays, nothing is re-asked, the
 * run records the advisory ACTIVITY_OPTION_RATIONALE_DROPPED. A rationale that explains the
 * misconception without giving the answer is kept. At grade time only the CHOSEN wrong
 * option's rationale is returned. Pure: stubbed guard, no model call.
 */
import { describe, expect, it, vi } from 'vitest';

import type { Action, ActivityAction } from '@openmaic/dsl';

import {
  ACTIVITY_OPTION_RATIONALE_DROPPED,
  activityGateFor,
  gateTrimmedNarration,
  settleActivityGate,
  stripActivityGate,
} from '@/lib/server/teaching-package/activity-generation-gate';
import {
  rationaleRevealsAnswer,
  type BindableGuideItem,
} from '@/lib/server/teaching-package/activity-key-authority';
import { LESSON_BUDGET_V16_TEACHING_MODEL } from '@/lib/server/teaching-package/book-coverage';
import type { GuideAnswerGuard } from '@/lib/server/teaching-package/guide-answer-guard';
import { gradeActivityInScenes } from '@/lib/server/teaching-package/learner-activity';
import type { SceneOutline } from '@/lib/types/generation';

const V16 = { key: LESSON_BUDGET_V16_TEACHING_MODEL.key, version: 'g5.v16' };
const slide = { id: 'o1', type: 'slide', title: 'T', order: 1 } as unknown as SceneOutline;
const QUESTION = '1A) أي طريقة نستخدم لتسهيل الضرب؟';
const MODEL = 'نوزع العدد على مجموع العشرات والآحاد ثم نجمع الناتجين معا';
const ITEM: BindableGuideItem = {
  contentUnitId: 'u-1',
  number: 1,
  letter: 'A',
  display: '1A',
  answer: { type: 'text', value: 'خاصية التوزيع' },
  modelAnswer: { kind: 'possible', text: MODEL },
  questionText: QUESTION,
};
const guard = {
  planOf: (id: string) =>
    id === 'o1' ? { role: 'try', items: [{ ...ITEM, label: '1A', element: 'try_it' }] } : undefined,
  checkNarration: () => [],
  itemQuestionText: () => QUESTION,
} as unknown as GuideAnswerGuard;
const gate = () => activityGateFor(V16, 'MATH', guard, slide)!;

const choice = (rationaleB: string, rationaleA?: string): ActivityAction =>
  ({
    id: 'a1',
    type: 'activity',
    pattern: 'decision_making',
    prompt: 'في السؤال 1A: أي طريقة نستخدم لتسهيل الضرب؟',
    inputType: 'choice',
    evaluation: 'deterministic',
    options: [
      { label: 'خاصية التوزيع', value: 'A', ...(rationaleA ? { rationale: rationaleA } : {}) },
      { label: 'الجمع المتكرر', value: 'B', rationale: rationaleB },
      { label: 'التقريب ثم التعديل', value: 'C' },
    ],
    key: { kind: 'choice', values: ['A'] },
    authority: { source: 'guide_item', unitId: 'u-1', number: 1, letter: 'A' },
  }) as unknown as ActivityAction;

const rationaleOf = (activity: ActivityAction, value: string) =>
  (activity.options ?? []).find((option) => option.value === value)?.rationale;

const KEEP = 'الجمع المتكرر صحيح لكنه طويل ولا يسهّل الضرب.';

describe('D1-review (F4 Minor 4): a wrong option rationale never gives the answer away', () => {
  // F7-followup (EXPECTATION CHANGED, labelled; was the bare 'هذا خطأ، الصحيح هو A.'): a
  // letter names an option only in an option-reference form.
  it.each([
    ['its letter (value / key)', 'هذا خطأ، الصحيح هو (A).'],
    ['its Arabic position letter', 'الجواب الصحيح هو الخيار أ وليس هذا.'],
    ['its whole label', 'الجمع المتكرر طويل، والأسهل خاصية التوزيع.'],
    ['the bound guide model answer', `الأسهل أن ${MODEL}.`],
  ])('names the correct option by %s: dropped in place, the activity stays', (_why, leak) => {
    const activity = choice(leak);
    const actions = [activity as Action];
    expect(gate().rationaleLeaks(actions)).toBe(true);
    const findings = gate().check(actions);
    expect(findings).toEqual([]);
    expect(rationaleOf(activity, 'B')).toBeUndefined();
    expect(gate().strip(actions, findings)).toBe(actions);
  });

  it('most of a long correct label (≥60% of four words or more beyond the prompt)', () => {
    const correct = [{ label: 'نضرب العدد الخارجي في كل حد داخل القوسين', value: 'A', index: 0 }];
    const prompt = 'كيف نفك الأقواس؟';
    expect(
      rationaleRevealsAnswer('الصواب أن نضرب العدد الخارجي داخل القوسين', correct, prompt),
    ).toBe(true);
    // two of its own words only: no
    expect(rationaleRevealsAnswer('لا تنس العدد الخارجي', correct, prompt)).toBe(false);
  });

  it('a rationale that explains the misconception is kept (no code)', () => {
    const activity = choice(KEEP);
    const actions = [activity as Action];
    expect(gate().rationaleLeaks(actions)).toBe(false);
    expect(gate().check(actions)).toEqual([]);
    expect(rationaleOf(activity, 'B')).toBe(KEEP);
  });

  it('the correct option’s own rationale is not judged (only wrong options)', () => {
    const own = 'خاصية التوزيع تسهّل الضرب.';
    const activity = choice(KEEP, own);
    gate().check([activity as Action]);
    expect(rationaleOf(activity, 'A')).toBe(own);
  });

  it('a letter names an option only in an option-reference form (English and Arabic)', () => {
    const first = [{ label: 'distributive property', value: 'A', index: 0 }];
    const reveals = (text: string) => rationaleRevealsAnswer(text, first, 'Which method?');
    for (const named of [
      'The right one is A) because it splits the number.',
      'Pick (A) instead.',
      'Look at option A again.',
      'The answer A is easier.',
      'الخيار أ هو الأسهل.',
      'الإجابة (أ) أسهل.',
      'أ) هي الطريقة الأسهل.',
    ]) {
      expect(reveals(named), named).toBe(true);
    }
    for (const bare of [
      'A common mistake is to add the numbers again and again.',
      'This takes A lot of steps.',
      'The answer a student gives first is often a sum.',
      'حرف أ وحده لا يعني شيئًا هنا.',
    ]) {
      expect(reveals(bare), bare).toBe(false);
    }
  });

  it('the advisory code is recorded on every gate path; never a re-ask', async () => {
    const onCodes = vi.fn();
    const reask = vi.fn(async () => [] as Action[]);
    const settled = await settleActivityGate(gate(), [choice('الصحيح هو (A)') as Action], reask, {
      onCodes,
    });
    expect(reask).not.toHaveBeenCalled();
    expect(onCodes).toHaveBeenCalledWith([ACTIVITY_OPTION_RATIONALE_DROPPED]);
    expect(rationaleOf(settled[0] as ActivityAction, 'B')).toBeUndefined();

    const trimmed = gateTrimmedNarration(gate(), [choice('الصحيح هو (A)') as Action]);
    expect(trimmed.codes).toContain(ACTIVITY_OPTION_RATIONALE_DROPPED);
    const stripped = stripActivityGate(gate(), [choice('الصحيح هو (A)') as Action]);
    expect(stripped.rationalesDropped).toBe(true);
    expect(stripActivityGate(gate(), [choice(KEEP) as Action]).rationalesDropped).toBe(false);
  });

  it('grade time: only the CHOSEN wrong option’s rationale is returned', () => {
    const RC = 'التقريب يغيّر العدد ثم يحتاج تعديلًا.';
    const both = choice(KEEP) as unknown as { options: Array<Record<string, unknown>> };
    both.options[2] = { ...both.options[2], rationale: RC };
    const scenes = [{ id: 'scene-1', type: 'slide', actions: [both] }];
    const grade = (response: string) =>
      gradeActivityInScenes(
        scenes as never,
        'scene-1',
        'a1',
        response,
        true,
        {},
        {
          guideItems: [ITEM],
        },
      );
    expect(grade('B').rationale).toBe(KEEP);
    expect(grade('C').rationale).toBe(RC);
    expect(grade('A')).not.toHaveProperty('rationale');
  });
});
