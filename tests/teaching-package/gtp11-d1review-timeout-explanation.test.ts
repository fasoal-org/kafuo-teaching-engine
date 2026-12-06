/**
 * GTP fix-plan V1.1 D1-review Minor 5 (6 Dec 2026), plan row "Blank, timeout: offer the
 * explanation": on a NON-held scene the TE grader returns the explanation of an unanswered
 * (blank or timed-out) activity when `reveal` is asked and the activity has its authority
 * (a verified binding, as for an answered one) — the panel offers it, never automatically.
 * A held scene stays governed by the owner matrix: its explanation is never returned before
 * release (unchanged). An unbound activity's generated explanation is never returned.
 */
import { describe, expect, it } from 'vitest';

import type { BindableGuideItem } from '@/lib/server/teaching-package/activity-key-authority';
import { expectedAnswersFromTeacherGuide } from '@/lib/server/teaching-package/attempt-boundary';
import { gradeActivityInScenes } from '@/lib/server/teaching-package/learner-activity';

const ITEM = '1A) أوجد طول ضلع المربع الذي محيطه 48 سم.';
const SECRET = 'نقسم المحيط على 4 فيكون الضلع 12 سم';
const GUIDE = {
  items: [
    {
      contentUnitId: 'u-1',
      status: 'approved',
      answer: { type: 'number' as const, value: 12, unit: 'سم' },
    },
  ],
};
const detector = {
  units: [{ contentUnitId: 'u-1', element: 'try_it', text: ITEM }],
  expectedAnswers: expectedAnswersFromTeacherGuide(GUIDE),
};
const guideItems: BindableGuideItem[] = [
  {
    contentUnitId: 'u-1',
    number: 1,
    letter: 'A',
    display: '1A',
    answer: { type: 'number', value: 12, unit: 'سم' },
    questionText: ITEM,
  },
];
const ACTIVITY = {
  id: 'act-1',
  type: 'activity',
  pattern: 'independent_application',
  prompt: 'حل السؤال 1A: ما طول ضلع المربع؟',
  inputType: 'numeric',
  evaluation: 'deterministic',
  key: { kind: 'numeric', value: '12', unit: 'سم' },
  authority: { source: 'guide_item', unitId: 'u-1', number: 1, letter: 'A' },
  help: { hint: 'تذكّر أن للمربع أربعة أضلاع متساوية', explanation: SECRET },
};
const sceneOf = (actions: unknown[]) => ({
  id: 'scene-1',
  type: 'slide',
  title: 'تطبيق',
  order: 1,
  sourceContentUnitIds: ['u-1'],
  content: {
    type: 'slide',
    canvas: { elements: [{ id: 'el-item', type: 'text', content: `<p>${ITEM}</p>` }] },
  },
  actions,
});
/** No try cue: never a held candidate. */
const OPEN = [sceneOf([{ id: 's-read', type: 'speech', text: 'نقرأ السؤال.' }, ACTIVITY])];
/** A try cue followed by the solution: held (the owner matrix governs it). */
const HELD = [
  sceneOf([
    { id: 's-read', type: 'speech', text: 'نقرأ السؤال: أوجد طول ضلع المربع الذي محيطه 48 سم.' },
    ACTIVITY,
    { id: 's-cue', type: 'speech', text: 'جرّب تحل بنفسك قبل ما نشوف الحل.' },
    { id: 's-sol', type: 'speech', text: SECRET },
  ]),
];

const grade = (
  scenes: unknown[],
  response: string | null,
  reveal: boolean,
  evidence: { guideItems?: BindableGuideItem[] } = { guideItems },
) =>
  gradeActivityInScenes(scenes as never, 'scene-1', 'act-1', response, reveal, detector, evidence);

describe('D1-review Minor 5: blank or timed out on a non-held scene — the explanation is offered', () => {
  it('non-held, unanswered, reveal: the explanation is returned', () => {
    const out = grade(OPEN, null, true);
    expect(out.result.status).toBe('unanswered');
    expect(out.explanation).toBe(SECRET);
  });

  it('without reveal: none (unchanged)', () => {
    expect(grade(OPEN, null, false)).not.toHaveProperty('explanation');
  });

  it('an unbound activity: its generated explanation is never returned', () => {
    expect(grade(OPEN, null, true, {})).not.toHaveProperty('explanation');
  });

  it('a held scene: never before release (owner matrix, unchanged)', () => {
    const out = grade(HELD, null, true);
    expect(out.result.status).toBe('unanswered');
    expect(out).not.toHaveProperty('explanation');
  });

  it('answered on the non-held scene: unchanged', () => {
    expect(grade(OPEN, '10 سم', true).explanation).toBe(SECRET);
  });
});
