/**
 * GTP fix-plan V1.1 C-review m7 (6 Dec 2026): the grader holds exactly what the delivery holds
 * — THE held set (`stageHeldSet` / `resolveHeldSet`) minus the activities the backend
 * released for this learner. Once a scene is released (delivered whole), its other
 * activities are gradable and its proof's explanation comes back; before, only the proof is
 * graded, explanation-free. With no learner scope the released set is empty (fail closed:
 * today's behaviour). The release read is a stub; no backend call.
 */
import { describe, expect, it, vi } from 'vitest';

import { expectedAnswersFromTeacherGuide } from '@/lib/server/teaching-package/attempt-boundary';
import type { BindableGuideItem } from '@/lib/server/teaching-package/activity-key-authority';
import {
  guideAnswersByUnit,
  type StageReleaseContext,
} from '@/lib/server/teaching-package/learner-attempt-hold';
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
const context = (): StageReleaseContext => ({
  detector: {
    units: [{ contentUnitId: 'u-1', element: 'try_it', text: ITEM }],
    expectedAnswers: expectedAnswersFromTeacherGuide(GUIDE),
  },
  subjectCode: 'MATH',
  unitTexts: new Map([['u-1', ITEM]]),
  guideAnswers: guideAnswersByUnit(GUIDE),
});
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
const PROOF = {
  id: 'act-proof',
  type: 'activity',
  pattern: 'independent_application',
  prompt: 'حل السؤال 1A: ما طول ضلع المربع؟',
  inputType: 'numeric',
  evaluation: 'deterministic',
  key: { kind: 'numeric', value: '12', unit: 'سم' },
  authority: { source: 'guide_item', unitId: 'u-1', number: 1, letter: 'A' },
  help: { explanation: SECRET },
};
const OTHER = {
  id: 'act-other',
  type: 'activity',
  pattern: 'reflection',
  prompt: 'ما الذي تعلمته؟',
  inputType: 'free_text',
  evaluation: 'ack',
};
const SCENES = [
  {
    id: 'scene-1',
    type: 'slide',
    title: 'تطبيق مستقل',
    order: 1,
    sourceContentUnitIds: ['u-1'],
    content: {
      type: 'slide',
      canvas: { elements: [{ id: 'el-item', type: 'text', content: `<p>${ITEM}</p>` }] },
    },
    actions: [
      { id: 's-read', type: 'speech', text: 'نقرأ السؤال: أوجد طول ضلع المربع الذي محيطه 48 سم.' },
      PROOF,
      OTHER,
      { id: 's-cue', type: 'speech', text: 'جرّب تحل بنفسك قبل ما نشوف الحل.' },
      { id: 's-sol', type: 'speech', text: SECRET },
    ],
  },
];
const HELD_ID = 'independent_attempt:scene-1';

const grade = (activityId: string, response: string, released?: ReadonlySet<string>) =>
  gradeActivityInScenes(
    SCENES as never,
    'scene-1',
    activityId,
    response,
    true,
    context().detector,
    { guideItems },
    { subjectCode: 'MATH', ...(released ? { released } : {}) },
  );

describe('C-review m7: the grader reads the delivery held set and the released set', () => {
  it('held, nothing released: only the proof, explanation-free', () => {
    expect(grade('act-proof', '12 سم').result.status).toBe('correct');
    expect(grade('act-proof', '12 سم')).not.toHaveProperty('explanation');
    expect(() => grade('act-other', 'تعلمت')).toThrow(/no such activity/);
  });

  it('released: another activity is gradable and the proof explanation comes back', () => {
    const released = new Set([HELD_ID]);
    expect(grade('act-other', 'تعلمت', released).result.status).toBe('acknowledged');
    expect(grade('act-proof', '12 سم', released)).toMatchObject({
      result: { status: 'correct' },
      explanation: SECRET,
    });
  });

  it('a release for another activity id releases nothing', () => {
    expect(() => grade('act-other', 'تعلمت', new Set(['slide_try:scene-1']))).toThrow(
      /no such activity/,
    );
  });
});

describe('C-review m7: gradeLearnerActivity reads the release with the learner scope', () => {
  it('passes the learner scope to the release read; none without it', async () => {
    vi.resetModules();
    const releases = vi.fn(async () => [
      { sceneId: 'scene-1', activityId: HELD_ID, reason: 'verified_attempt' as const },
    ]);
    const { releasedForGrade } = await import('@/lib/server/teaching-package/learner-activity');
    const held = [
      {
        sceneId: 'scene-1',
        activityId: HELD_ID,
        activityClass: 'independent_attempt' as const,
        proofActivityId: 'act-proof',
        detection: {} as never,
      },
    ];
    const withScope = await releasedForGrade(
      held,
      { versionId: 'v-1', tenantId: 't-1', learner: { learningItemId: 'li-1', studentRef: 's-1' } },
      { releases },
      'MATH',
    );
    expect([...withScope]).toEqual([HELD_ID]);
    expect(releases).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: 't-1', learningItemId: 'li-1', studentRef: 's-1' }),
    );
    releases.mockClear();
    const without = await releasedForGrade(
      held,
      { versionId: 'v-1', tenantId: 't-1' },
      { releases },
      'MATH',
    );
    expect(without.size).toBe(0);
    expect(releases).not.toHaveBeenCalled();
  });
});
