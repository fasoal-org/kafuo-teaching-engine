/**
 * GTP fix-plan V1.1 C-review m5 (6 Dec 2026): a `graded` (open-text) activity with no verified
 * binding is `not_gradable` at grade time — never `pending_review`, which would tell the
 * learner the answer went to a review that has no authority to run. The learner sees the
 * truthful "cannot be graded now" line, and no explanation is revealed.
 */
import { describe, expect, it } from 'vitest';

import { feedbackFor } from '@/lib/interaction/feedback';
import { gradeActivityInScenes } from '@/lib/server/teaching-package/learner-activity';

const open = (authority?: unknown) => ({
  id: 'act-open',
  type: 'activity',
  pattern: 'reasoning_challenge',
  prompt: 'لماذا يجف الماء في الشمس أسرع؟',
  inputType: 'free_text',
  evaluation: 'graded',
  help: { explanation: 'شرح مولَّد' },
  ...(authority ? { authority } : {}),
});

const scenesWith = (activity: unknown) => [
  { id: 'scene-1', type: 'slide', actions: [{ id: 's', type: 'speech', text: 'سؤال' }, activity] },
];

describe('C-review m5: an unbound graded activity is not_gradable', () => {
  it('no binding, or one that does not verify: not_gradable, no explanation, no context', () => {
    for (const activity of [
      open(),
      open({ source: 'guide_item', unitId: 'u-1', number: 4, letter: null }),
    ]) {
      const graded = gradeActivityInScenes(
        scenesWith(activity) as never,
        'scene-1',
        'act-open',
        'بسبب الحرارة',
        true,
        {},
        { guideItems: [] },
      );
      expect(graded.result).toMatchObject({ status: 'not_gradable', code: 'KEY_INVALID' });
      expect(graded).not.toHaveProperty('explanation');
      expect(graded).not.toHaveProperty('gradingContext');
    }
  });

  it('a blank answer stays unanswered', () => {
    const graded = gradeActivityInScenes(
      scenesWith(open()) as never,
      'scene-1',
      'act-open',
      '',
      false,
      {},
      {},
    );
    expect(graded.result.status).toBe('unanswered');
  });

  it('the learner copy is the truthful "cannot grade now" line', () => {
    expect(feedbackFor('answered', 'not_gradable', 'reasoning_challenge').key).toBe(
      'activity.feedback.unavailable',
    );
  });
});
