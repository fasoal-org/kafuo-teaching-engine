/**
 * GTP fix-plan V1.1 C-review m9 (6 Dec 2026; g5.v16 gate): the hint and help of an open-text
 * activity bound to a teacher-guide model answer (a proof or possible answer) are delivered
 * before the attempt — also on a held scene — so they are compared with THAT model answer:
 * a hint that states it (whole, or most of its own words beyond the question's) is a guide
 * answer leak. Pure: stubbed guard, no model call.
 */
import { describe, expect, it } from 'vitest';

import type { Action, ActivityAction } from '@openmaic/dsl';

import { activityGateFor } from '@/lib/server/teaching-package/activity-generation-gate';
import type { BindableGuideItem } from '@/lib/server/teaching-package/activity-key-authority';
import { LESSON_BUDGET_V16_TEACHING_MODEL } from '@/lib/server/teaching-package/book-coverage';
import type { GuideAnswerGuard } from '@/lib/server/teaching-package/guide-answer-guard';
import type { SceneOutline } from '@/lib/types/generation';

const V16 = { key: LESSON_BUDGET_V16_TEACHING_MODEL.key, version: 'g5.v16' };
const slide = { id: 'o1', type: 'slide', title: 'T', order: 1 } as unknown as SceneOutline;
const QUESTION = 'برهن أن الزاويتين المتقابلتين بالرأس متطابقتان';
const PROOF = 'كل زاوية منهما تكمل الزاوية المجاورة لها إلى مئة وثمانين درجة فهما متطابقتان';

const proofItem: BindableGuideItem = {
  contentUnitId: 'u-1',
  number: 3,
  letter: null,
  display: '3',
  modelAnswer: { kind: 'proof', text: PROOF },
  questionText: QUESTION,
};
const guard = {
  planOf: (id: string) =>
    id === 'o1'
      ? { role: 'try', modelAnswers: [{ ...proofItem, label: '3', element: 'try_it' }] }
      : undefined,
  checkNarration: () => [],
  itemQuestionText: () => QUESTION,
} as unknown as GuideAnswerGuard;

const proof = (help: Record<string, string>): ActivityAction =>
  ({
    id: 'a1',
    type: 'activity',
    pattern: 'independent_application',
    prompt: `السؤال 3: ${QUESTION}`,
    inputType: 'free_text',
    evaluation: 'graded',
    authority: { source: 'guide_item', unitId: 'u-1', number: 3 },
    help,
  }) as unknown as ActivityAction;

const codes = (activity: ActivityAction) =>
  activityGateFor(V16, 'MATH', guard, slide)!
    .check([activity as Action])
    .map((finding) => finding.code);

describe('C-review m9: hint/help vs the bound open-text model answer', () => {
  it('a hint or help that states the model answer is a guide answer leak', () => {
    expect(codes(proof({ hint: PROOF }))).toContain('ACTIVITY_GUIDE_ANSWER_LEAK');
    expect(codes(proof({ help: `فكّر هكذا: ${PROOF}` }))).toContain('ACTIVITY_GUIDE_ANSWER_LEAK');
    // Most of its own words (beyond the question's), reworded around them.
    expect(
      codes(proof({ hint: 'لاحظ أن كل زاوية تكمل المجاورة لها إلى مئة وثمانين درجة' })),
    ).toContain('ACTIVITY_GUIDE_ANSWER_LEAK');
  });

  it('a hint that only points the way is no leak', () => {
    expect(codes(proof({ hint: 'ابدأ بما تعرفه عن الزوايا على خط مستقيم' }))).toEqual([]);
    // Repeating the question's own words is no leak.
    expect(codes(proof({ hint: `تذكّر المطلوب: ${QUESTION}` }))).toEqual([]);
  });
});
