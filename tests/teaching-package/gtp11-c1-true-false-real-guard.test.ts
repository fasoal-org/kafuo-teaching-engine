/**
 * GTP fix-plan V1.1 C1, lead ruling 5 (6 Dec 2026; g5.v16 only): a bound true/false activity
 * restates the book's own statement, and that statement is the QUESTION, never a leak. Read
 * against the REAL guide-answer guard (no `checkNarration` stub): a statement whose words
 * read as a truth value («كل عدد صحيح …», «integer») must not trip ACTIVITY_GUIDE_ANSWER_LEAK
 * and strip the bound key; a real announcement beside it («العبارة صحيحة») still does.
 * Pure: no model call.
 */
import { describe, expect, it } from 'vitest';

import type { Action, ActivityAction } from '@openmaic/dsl';

import {
  activityGateFor,
  settleActivityGate,
} from '@/lib/server/teaching-package/activity-generation-gate';
import { LESSON_BUDGET_V16_TEACHING_MODEL } from '@/lib/server/teaching-package/book-coverage';
import { createGuideAnswerGuard } from '@/lib/server/teaching-package/guide-answer-guard';
import type { KeyedGuideItem } from '@/lib/server/teaching-package/guide-answers';
import type { SceneOutline } from '@/lib/types/generation';

const V16 = { key: LESSON_BUDGET_V16_TEACHING_MODEL.key, version: 'g5.v16' };

const ODD: KeyedGuideItem = {
  contentUnitId: '6234',
  label: '1C',
  element: 'try_it',
  number: 1,
  letter: 'C',
  display: '1C',
  answer: { type: 'bool', value: false },
};
const INTEGER: KeyedGuideItem = {
  ...ODD,
  label: '1D',
  letter: 'D',
  display: '1D',
  answer: { type: 'bool', value: true },
};
const UNIT_TEXTS = new Map([
  ['6234', '1C) العدد 12 عدد فردي.\n1D) كل عدد صحيح سالب أصغر من الصفر.'],
]);

const outline = { id: 'o1', type: 'slide', title: 'T', order: 1 } as unknown as SceneOutline;

function gate() {
  const guard = createGuideAnswerGuard({ unitTexts: UNIT_TEXTS, onSettled: () => undefined });
  guard.usePlans(new Map([['o1', { role: 'attempt', items: [ODD, INTEGER] }]]));
  return activityGateFor(V16, 'MATH', guard, outline)!;
}

const truthActivity = (
  item: string,
  value: boolean,
  prompt: string,
  over: Record<string, unknown> = {},
): ActivityAction =>
  ({
    id: `a-${item}`,
    type: 'activity',
    pattern: 'understanding_check',
    prompt,
    inputType: 'true_false',
    evaluation: 'deterministic',
    key: { kind: 'true_false', value },
    authority: { source: 'guide_item', item },
    ...over,
  }) as unknown as ActivityAction;

const codes = (activity: ActivityAction) =>
  gate()
    .check([activity as Action])
    .map((finding) => finding.code);

describe('C1 ruling 5: a bound true/false restates its statement without leaking', () => {
  it('a plain statement passes the real guard', () => {
    expect(codes(truthActivity('1C', false, 'صح أم خطأ: العدد 12 عدد فردي.'))).toEqual([]);
  });

  it('a statement whose own words read as «true» («عدد صحيح» = integer) is the question, not a leak', () => {
    expect(codes(truthActivity('1D', true, 'صح أم خطأ: كل عدد صحيح سالب أصغر من الصفر.'))).toEqual(
      [],
    );
  });

  it('the settled activity keeps its bound key (never stripped to practice)', async () => {
    const activity = truthActivity('1D', true, 'صح أم خطأ: كل عدد صحيح سالب أصغر من الصفر.');
    const out = await settleActivityGate(gate(), [activity as Action], async () => [
      activity as Action,
    ]);
    expect((out[0] as ActivityAction).evaluation).toBe('deterministic');
    expect((out[0] as ActivityAction).key).toEqual({ kind: 'true_false', value: true });
  });

  it('a real announcement beside the statement still leaks (prompt or hint)', () => {
    expect(
      codes(truthActivity('1D', true, 'كل عدد صحيح سالب أصغر من الصفر. العبارة صحيحة.')),
    ).toContain('ACTIVITY_GUIDE_ANSWER_LEAK');
    expect(
      codes(
        truthActivity('1D', true, 'صح أم خطأ: كل عدد صحيح سالب أصغر من الصفر.', {
          help: { hint: 'العبارة صحيحة' },
        }),
      ),
    ).toContain('ACTIVITY_GUIDE_ANSWER_LEAK');
  });

  it('an unbound restatement gets no exemption (the statement text alone is still read)', () => {
    expect(
      codes(
        truthActivity('1D', true, 'صح أم خطأ: كل عدد صحيح سالب أصغر من الصفر.', {
          authority: undefined,
        }),
      ),
    ).toContain('ACTIVITY_GUIDE_ANSWER_LEAK');
  });
});
