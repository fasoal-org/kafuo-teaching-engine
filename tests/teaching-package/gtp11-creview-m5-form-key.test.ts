/**
 * GTP fix-plan V1.1 P4 (GT-05 / RN-44a, supersedes C-review M5 weakening per audit report 06
 * row 6): an explicit expression form stated by the source («بسّط», «فكّ», «حلّل») is ALWAYS
 * preserved on the task key — never dropped because a generated key conflicts. A key that
 * does not itself satisfy the stated form fails authority verification (`not_gradable`)
 * rather than silently loosening the task's form requirement.
 */
import { describe, expect, it } from 'vitest';

import {
  dropUnstatedTaskSemantics,
  taskKeyOf,
  verifyActivityBinding,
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

describe('P4 GT-05 / RN-44a: stated expression form is preserved and conflicting keys are rejected', () => {
  for (const expression of ['(x+1)/(x-1)', '2(x+3)', '(x+1)^2']) {
    it(`«بسّط» with conflicting key ${expression}: form stays 'simplified' and key is rejected (not_gradable)`, () => {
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
      expect(graded.result.status).toBe('not_gradable');
      expect(verifyActivityBinding(activityFor(expression) as never, [item])).toBeNull();
      // Task key preserves the stated form; authored stated form is never stripped.
      const verified = { item, binding: { source: 'guide_item' } } as never;
      expect(taskFormOf(activityFor(expression), verified)).toBe('simplified');
      const authored = activityFor(expression, 'simplified');
      dropUnstatedTaskSemantics(authored as never, verified);
      expect(authored.key).toHaveProperty('form', 'simplified');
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
