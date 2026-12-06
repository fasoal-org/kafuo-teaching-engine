/**
 * GTP fix-plan V1.1 C-review M5 (6 Dec 2026): a form the book item states is kept on the key
 * only when the key's OWN written expression satisfies it (at the gate and at grade time).
 * «بسّط» on an item whose approved answer is `(x+1)/(x-1)`, `2(x+3)` or `(x+1)^2` (none of
 * which the conservative `simplified` reading accepts): the form is dropped, and the key
 * written verbatim grades correct.
 */
import { describe, expect, it } from 'vitest';

import {
  dropUnstatedTaskSemantics,
  taskKeyOf,
} from '@/lib/server/teaching-package/activity-key-authority';
import type { BindableGuideItem } from '@/lib/server/teaching-package/activity-key-authority';
import { gradeActivityInScenes } from '@/lib/server/teaching-package/learner-activity';

const itemFor = (answer: string): BindableGuideItem => ({
  contentUnitId: 'u-1',
  number: 1,
  letter: 'A',
  display: '1A',
  answer: { type: 'text', value: answer },
  questionText: 'بسّط العبارة',
});

const activityFor = (expression: string, form?: string) => ({
  id: 'act-1',
  type: 'activity',
  pattern: 'understanding_check',
  prompt: 'في السؤال 1A: بسّط العبارة',
  inputType: 'math_expression',
  evaluation: 'deterministic',
  key: { kind: 'math_expression', expression, ...(form ? { form } : {}) },
  authority: { source: 'guide_item', unitId: 'u-1', number: 1, letter: 'A' },
});

/** The task key's form (grade time). */
const taskFormOf = (activity: unknown, verified: unknown) =>
  (
    taskKeyOf(activity as Parameters<typeof taskKeyOf>[0], verified as never).key as
      | { form?: string }
      | undefined
  )?.form;

describe('C-review M5: a stated form the key itself does not satisfy is not imposed', () => {
  for (const expression of ['(x+1)/(x-1)', '2(x+3)', '(x+1)^2']) {
    it(`«بسّط» with the key ${expression}: the key verbatim grades correct`, () => {
      const item = itemFor(expression);
      const scenes = [{ id: 'scene-1', type: 'slide', actions: [activityFor(expression)] }];
      const graded = gradeActivityInScenes(
        scenes as never,
        'scene-1',
        'act-1',
        expression,
        false,
        {},
        {
          guideItems: [item],
        },
      );
      expect(graded.result.status).toBe('correct');
      // Grade time: no form on the task key; the gate drops an authored one.
      const verified = { item, binding: { source: 'guide_item' } } as never;
      expect(taskFormOf(activityFor(expression), verified)).toBeUndefined();
      const authored = activityFor(expression, 'simplified');
      dropUnstatedTaskSemantics(authored as never, verified);
      expect(authored.key).not.toHaveProperty('form');
    });
  }

  it('a key that satisfies the stated form keeps it (another form of the answer is FORM)', () => {
    const item = itemFor('5x+2');
    const verified = { item, binding: { source: 'guide_item' } } as never;
    expect(taskFormOf(activityFor('5x+2'), verified)).toBe('simplified');
    const scenes = [{ id: 'scene-1', type: 'slide', actions: [activityFor('5x+2')] }];
    const graded = gradeActivityInScenes(
      scenes as never,
      'scene-1',
      'act-1',
      '2x+3x+2',
      false,
      {},
      {
        guideItems: [item],
      },
    );
    expect(graded.result).toMatchObject({ status: 'incorrect', code: 'FORM' });
  });
});
