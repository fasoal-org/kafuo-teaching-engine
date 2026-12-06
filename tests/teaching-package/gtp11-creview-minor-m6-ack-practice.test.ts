/**
 * GTP fix-plan V1.1 C-review m6 (6 Dec 2026; g5.v16 only): an OPTIONAL assessment pattern
 * (`understanding_check`, `knowledge_recall`, …) that the writer authored as `ack` from the
 * start is ungraded practice too: it carries `practice: 'ungraded'` (the learner label),
 * exactly like one the gate converted. An ack-only pattern (prediction, self-explanation,
 * reflection) is never labelled; a required one keeps its blocking path.
 */
import { describe, expect, it, vi } from 'vitest';

import type { Action, ActivityAction } from '@openmaic/dsl';

import {
  activityGateFor,
  settleActivityGate,
} from '@/lib/server/teaching-package/activity-generation-gate';
import { LESSON_BUDGET_V16_TEACHING_MODEL } from '@/lib/server/teaching-package/book-coverage';
import type { GuideAnswerGuard } from '@/lib/server/teaching-package/guide-answer-guard';
import type { SceneOutline } from '@/lib/types/generation';

const V16 = { key: LESSON_BUDGET_V16_TEACHING_MODEL.key, version: 'g5.v16' };
const V15 = { key: LESSON_BUDGET_V16_TEACHING_MODEL.key, version: 'g5.v15' };
const slide = { id: 'o1', type: 'slide', title: 'T', order: 1 } as unknown as SceneOutline;
const guard = {
  planOf: () => undefined,
  checkNarration: () => [],
} as unknown as GuideAnswerGuard;
const speech = { id: 's', type: 'speech', text: 'شرح' } as Action;

const ackActivity = (pattern: string): ActivityAction =>
  ({
    id: 'a1',
    type: 'activity',
    pattern,
    prompt: 'ما الذي يحدث للماء عند تسخينه؟',
    inputType: 'free_text',
    evaluation: 'ack',
  }) as unknown as ActivityAction;

const settled = async (model: typeof V16, pattern: string) => {
  const reask = vi.fn(async () => [speech, ackActivity(pattern) as Action]);
  const out = await settleActivityGate(
    activityGateFor(model, 'PHYSICS', guard, slide),
    [speech, ackActivity(pattern) as Action],
    reask,
  );
  return { activity: out[1] as ActivityAction & { practice?: string }, reask };
};

describe('C-review m6: an optional assessment authored as ack is labelled practice', () => {
  it('understanding_check / knowledge_recall authored ack: practice ungraded, no re-ask', async () => {
    for (const pattern of ['understanding_check', 'knowledge_recall', 'reasoning_challenge']) {
      const { activity, reask } = await settled(V16, pattern);
      expect(activity.evaluation).toBe('ack');
      expect(activity.practice).toBe('ungraded');
      expect(reask).not.toHaveBeenCalled();
    }
  });

  it('an ack-only pattern is never labelled practice', async () => {
    for (const pattern of ['prediction', 'self_explanation', 'reflection']) {
      expect((await settled(V16, pattern)).activity.practice).toBeUndefined();
    }
  });

  it('a required pattern authored ack is not labelled (its blocking path stays)', async () => {
    const { activity, reask } = await settled(V16, 'independent_application');
    expect(activity.practice).toBeUndefined();
    expect(reask).toHaveBeenCalledTimes(1);
  });

  it('g5.v15 is unchanged (no gate)', async () => {
    expect((await settled(V15, 'understanding_check')).activity.practice).toBeUndefined();
  });
});
