/**
 * GTP DG5 (0.11.7, DG5 part): the `pause` and `activity` actions and the typed quiz
 * question types are additive contract members.
 */
import { describe, expect, it } from 'vitest';

import {
  ACTION_TYPES,
  ACTIVITY_EVALUATIONS,
  ACTIVITY_INPUT_TYPES,
  ACTIVITY_PATTERNS,
  FIRE_AND_FORGET_ACTIONS,
  PAUSE_PURPOSES,
  SLIDE_ONLY_ACTIONS,
  SYNC_ACTIONS,
  TYPED_QUIZ_QUESTION_TYPES,
  isActionType,
  validateAction,
} from '../src/index';

describe('DG5 interactive actions in the DSL', () => {
  it('appends pause and activity to the vocabulary as blocking (sync) actions', () => {
    // GTP DG4-L6 appended `wb_transform` after them, then the expandable board `wb_refer`
    // (never reordered).
    expect(ACTION_TYPES.slice(-4, -2)).toEqual(['pause', 'activity']);
    expect(isActionType('pause')).toBe(true);
    expect(isActionType('activity')).toBe(true);
    expect(SYNC_ACTIONS.slice(-3, -1)).toEqual(['pause', 'activity']);
    expect(FIRE_AND_FORGET_ACTIONS).not.toContain('pause');
    expect(SLIDE_ONLY_ACTIONS).not.toContain('activity');
  });

  it('pins the closed lists the runtime validates against', () => {
    expect(PAUSE_PURPOSES).toHaveLength(7);
    expect(ACTIVITY_PATTERNS).toHaveLength(11);
    expect([...ACTIVITY_INPUT_TYPES]).toEqual([
      'choice',
      'true_false',
      'numeric',
      'math_expression',
      'free_text',
    ]);
    expect([...ACTIVITY_EVALUATIONS]).toEqual(['ack', 'deterministic', 'graded']);
    expect([...TYPED_QUIZ_QUESTION_TYPES]).toEqual(['numeric', 'math_expression', 'true_false']);
  });

  it('validateAction requires their structural fields', () => {
    expect(
      validateAction({ id: 'p', type: 'pause', purpose: 'thinking', resume: 'learner' }),
    ).toEqual({ valid: true });
    expect(validateAction({ id: 'p', type: 'pause', resume: 'auto' }).valid).toBe(false);
    expect(
      validateAction({
        id: 'a',
        type: 'activity',
        pattern: 'reflection',
        prompt: 'What did you learn?',
        inputType: 'free_text',
        evaluation: 'ack',
      }),
    ).toEqual({ valid: true });
    expect(validateAction({ id: 'a', type: 'activity', prompt: 'x' }).valid).toBe(false);
  });
});
