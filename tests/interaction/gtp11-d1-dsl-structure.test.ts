/**
 * GTP fix-plan V1.1 D1 (6 Dec 2026; DSL 0.11.8, g5.v16 only): the optional activity fields
 * D1 reads — an option `rationale` (why that choice is wrong or right; a grading secret,
 * never delivered before the attempt) and `conditional: { after, when: 'incorrect' }` (an
 * authored recheck, skipped in the normal flow; delivered, so the learner engine skips it).
 *
 * Structure: a conditional names another activity, is never the required
 * independent_application, is never `ack` (a recheck needs a verdict), and sits DIRECTLY
 * after the non-conditional activity it names (so "continue at the authored next point" is
 * the next action, and no chain or loop exists).
 */
import { describe, expect, it } from 'vitest';

import { ACTIVITY_CONDITIONAL_WHEN } from '@openmaic/dsl';

import { learnerActivityAction } from '@/lib/delivery/interactive-compatibility';
import {
  activityStructureProblems,
  conditionalPlacementProblems,
} from '@/lib/interaction/activity';
import { validateSceneActionStructure } from '@/lib/server/teaching-package/action-validation';
import type { AppScene } from '@/lib/types/stage';

const original = {
  id: 'a1',
  type: 'activity',
  pattern: 'understanding_check',
  prompt: 'أي العبارات صحيحة؟',
  inputType: 'choice',
  evaluation: 'deterministic',
  options: [
    { label: 'الأولى', value: 'A', rationale: 'هذه تخلط بين الكتلة والوزن.' },
    { label: 'الثانية', value: 'B' },
  ],
  key: { kind: 'choice', values: ['B'] },
};
const recheck = {
  ...original,
  id: 'a1-recheck',
  prompt: 'أي العبارات صحيحة الآن؟',
  options: [
    { label: 'الثالثة', value: 'A' },
    { label: 'الرابعة', value: 'B' },
  ],
  conditional: { after: 'a1', when: 'incorrect' },
};
const speech = { id: 's1', type: 'speech', text: 'شرح' };

describe('D1 DSL: rationale and conditional', () => {
  it('the conditional trigger is `incorrect` only', () => {
    expect([...ACTIVITY_CONDITIONAL_WHEN]).toEqual(['incorrect']);
  });

  it('a valid option rationale and a valid conditional pass the structure check', () => {
    expect(activityStructureProblems(original)).toEqual([]);
    expect(activityStructureProblems(recheck)).toEqual([]);
  });

  it('a blank rationale is a structure problem', () => {
    const bad = {
      ...original,
      options: [{ label: 'x', value: 'A', rationale: '  ' }, original.options[1]],
    };
    expect(activityStructureProblems(bad).map((p) => p.path)).toContain('/options');
  });

  it.each([
    ['an unknown trigger', { ...recheck, conditional: { after: 'a1', when: 'correct' } }],
    ['no `after`', { ...recheck, conditional: { when: 'incorrect' } }],
    ['itself as `after`', { ...recheck, conditional: { after: 'a1-recheck', when: 'incorrect' } }],
    ['not an object', { ...recheck, conditional: 'a1' }],
    ['an `ack` recheck', { ...recheck, evaluation: 'ack', key: undefined }],
    ['the required pattern', { ...recheck, pattern: 'independent_application' }],
  ])('a conditional with %s is a structure problem', (_name, action) => {
    const problems = activityStructureProblems(action as Record<string, unknown>);
    expect(problems.map((p) => p.path)).toContain('/conditional');
  });

  it('placement: directly after the activity it names', () => {
    expect(conditionalPlacementProblems([speech, original, recheck], 2)).toEqual([]);
    // not adjacent
    expect(conditionalPlacementProblems([original, speech, recheck], 2)).not.toEqual([]);
    // names another activity
    const other = { ...original, id: 'a0' };
    expect(conditionalPlacementProblems([other, recheck], 1)).not.toEqual([]);
    // first action of the scene
    expect(conditionalPlacementProblems([recheck], 0)).not.toEqual([]);
    // after another conditional (no chain)
    const second = {
      ...recheck,
      id: 'a1-r2',
      conditional: { after: 'a1-recheck', when: 'incorrect' },
    };
    expect(conditionalPlacementProblems([original, recheck, second], 2)).not.toEqual([]);
    // a non-conditional action has no placement rule
    expect(conditionalPlacementProblems([speech, original], 1)).toEqual([]);
  });

  it('scene validation reports a misplaced recheck (and accepts a placed one)', () => {
    const scene = (actions: unknown[]) =>
      ({
        id: 'sc1',
        type: 'slide',
        content: { type: 'slide', canvas: { elements: [] } },
        actions,
      }) as unknown as AppScene;
    const placed = validateSceneActionStructure([scene([speech, original, recheck])]);
    expect(placed).toEqual([]);
    const misplaced = validateSceneActionStructure([scene([original, speech, recheck])]);
    expect(misplaced.map((f) => [f.code, f.actionId, f.path])).toEqual([
      ['ACTION_STRUCTURE_INVALID', 'a1-recheck', '/conditional/after'],
    ]);
  });

  it('the learner delivery carries `conditional` and never a rationale', () => {
    const delivered = learnerActivityAction(original);
    expect(JSON.stringify(delivered)).not.toContain('rationale');
    expect(JSON.stringify(delivered)).not.toContain('الكتلة');
    expect(learnerActivityAction(recheck).conditional).toEqual({ after: 'a1', when: 'incorrect' });
    // a second pass (a held scene's delivered form) keeps it
    expect(learnerActivityAction(learnerActivityAction(recheck)).conditional).toEqual({
      after: 'a1',
      when: 'incorrect',
    });
    // an unknown trigger is not delivered
    const odd = { ...recheck, conditional: { after: 'a1', when: 'always' } };
    expect('conditional' in learnerActivityAction(odd)).toBe(false);
  });
});
