// Planner V3 (23 Dec 2026): what a whole plan owes beside its quizzes. The first plan, the
// correction editor and the resume ask one function, so a person cannot leave behind what the
// Planner is refused for.
import { readMathPlannerAnswer } from '@openmaic/generation';
import { describe, expect, it } from 'vitest';

import { insertAttemptQuizzes } from '@/lib/server/teaching-package/attempt-quizzes';
import { isIgnorableIssue } from '@/lib/server/teaching-package/outline-correction';
import {
  EXERCISE_GROUP_ROLE,
  LESSON_OPENER_INVALID,
  LESSON_SUMMARY_COUNT,
  plannerPlanIssues,
} from '@/lib/server/teaching-package/math-planner-plan';
import type { SceneOutline } from '@/lib/types/generation';
import { mathLesson } from '../fixtures/math-planner-lesson';
import { v3PlanFor } from '../fixtures/math-planner-replies';

const lesson = mathLesson();
const { input, pools } = lesson.projection;
const context = { groupedUnitIds: pools.groupedUnitIds, flow: lesson.flow };
type Entry = Record<string, unknown>;
/** The plan a careful Planner writes, after one change to it. */
const planned = (change: (plan: Entry[]) => Entry[] | void = () => {}) => {
  const { outlines } = v3PlanFor(input);
  return (change(outlines) ?? outlines) as unknown as SceneOutline[];
};
const set = (id: string, fields: Entry) => (plan: Entry[]) => {
  Object.assign(plan.find((entry) => entry.id === id)!, fields);
};
const without = (id: string) => (plan: Entry[]) => plan.filter((entry) => entry.id !== id);
const issuesOf = (outlines: SceneOutline[]) => plannerPlanIssues(outlines, context);
const named = (outlines: SceneOutline[]) =>
  issuesOf(outlines).map(({ code, outlineId, field }) => [code, outlineId, field]);

const SKILL = { skillId: 'understanding-by-design', version: 'v1' };
const OPENERS: [string, Entry][] = [
  ['as it should be', {}],
  ['another role', { teachingRole: 'explanation' }],
  ['no role', { teachingRole: undefined }],
  ['no Skills', { teachingSkills: undefined }],
  ['Skills set to null', { teachingSkills: null }],
  ['another classification', { teachingSkills: { classification: 'non-instructional' } }],
  ['no primary Skill', { teachingSkills: { classification: 'instructional' } }],
  [
    'a primary Skill without its version',
    { teachingSkills: { classification: 'instructional', primary: { skillId: 'x' } } },
  ],
  [
    'a supporting Skill',
    { teachingSkills: { classification: 'instructional', primary: SKILL, supporting: [SKILL] } },
  ],
  [
    'a supporting Skill that names nothing',
    { teachingSkills: { classification: 'instructional', primary: SKILL, supporting: [{}] } },
  ],
];

describe('the plan as a whole', () => {
  it('has nothing to say of a plan that keeps the contract', () => {
    expect(issuesOf(planned())).toEqual([]);
  });

  it.each(OPENERS)(
    'judges the opener as the reader of the first plan does: %s',
    (_name, change) => {
      const outlines = planned(set('open', change));
      const refused = readMathPlannerAnswer(
        { courseTitle: 'درس', outlines },
        input,
      ).problems.filter((problem) => /opener|teachingSkills|teachingRole/.test(problem));
      const issues = issuesOf(outlines);
      expect(issues.length > 0).toBe(refused.length > 0);
      for (const issue of issues) {
        expect(issue).toMatchObject({ code: LESSON_OPENER_INVALID, outlineId: 'open' });
        expect(isIgnorableIssue(issue)).toBe(false);
      }
    },
  );

  it('says what puts the opener right', () => {
    expect(issuesOf(planned(set('open', { teachingRole: 'explanation' })))).toEqual([
      expect.objectContaining({ field: 'contentRole', allowedValues: ['orientation'] }),
    ]);
    const [skills] = issuesOf(planned(set('open', { teachingSkills: null })));
    expect(skills).toMatchObject({ field: 'teachingSkills' });
    expect(skills!.allowedValues).toContain('understanding-by-design@v1');
  });

  it('does not take another Scene for the opener', () => {
    expect(named(planned(without('open')))).toEqual([
      [LESSON_OPENER_INVALID, 'u-rule-1', 'contentRole'],
      [LESSON_OPENER_INVALID, 'u-rule-1', 'teachingSkills'],
    ]);
    const moved = planned(([open, first, ...rest]) => [first!, open!, ...rest]);
    expect(named(moved)).toEqual([[LESSON_OPENER_INVALID, 'open', 'order']]);
  });

  it('asks for one summary of the lesson', () => {
    // Its units are taught before it, so an episode that lost the role can take it back.
    const [lost] = issuesOf(planned(set('summary', { teachingRole: 'explanation' })));
    expect(lost).toMatchObject({
      code: LESSON_SUMMARY_COUNT,
      outlineId: 'summary',
      field: 'contentRole',
      allowedValues: ['summary'],
    });
    expect(isIgnorableIssue(lost!)).toBe(false);

    const twice = planned((plan) => {
      const at = plan.findIndex(({ id }) => id === 'summary');
      return [...plan.slice(0, at), { ...plan[at], id: 'recap' }, ...plan.slice(at)];
    });
    const [extra, ...rest] = issuesOf(twice);
    expect(rest).toEqual([]);
    expect(extra).toMatchObject({ code: LESSON_SUMMARY_COUNT, outlineId: 'recap' });
    expect(isIgnorableIssue(extra!)).toBe(false);
  });

  it('leaves a person a way on when no episode of the plan can be the summary', () => {
    const [missing, ...rest] = issuesOf(planned(without('summary')));
    expect(rest).toEqual([]);
    expect(missing).toMatchObject({ code: LESSON_SUMMARY_COUNT });
    expect(missing).not.toHaveProperty('outlineId');
    expect(isIgnorableIssue(missing!)).toBe(true);
  });

  it.each(['explanation', 'summary', 'check_understanding', 'activity'])(
    'keeps the learner’s attempt before a group: its solution is no %s',
    (teachingRole) => {
      const outlines = planned(set('group-1', { teachingRole }));
      const attempts = (plan: SceneOutline[]) =>
        insertAttemptQuizzes(plan, lesson.book, {
          facts: lesson.book.unitFacts!,
          unitTexts: new Map(lesson.units.map(({ id, text }) => [id, text])),
          bookTextOnly: true,
          inlineQuestions: true,
          lessonBudget: true,
          oneSlideChecks: true,
        }).map(({ id }) => id);
      expect(attempts(planned())).toContain('group-1-attempt');
      expect(attempts(outlines)).not.toContain('group-1-attempt');
      // One finding, and never beside one that asks for the opposite.
      expect(issuesOf(outlines)).toEqual([
        expect.objectContaining({
          code: EXERCISE_GROUP_ROLE,
          outlineId: 'group-1',
          field: 'contentRole',
          allowedValues: ['worked_example'],
        }),
      ]);
      expect(isIgnorableIssue(issuesOf(outlines)[0]!)).toBe(false);
    },
  );

  it('asks nothing of the quizzes and attempts that cite a group’s exercises', () => {
    const plan = planned((entries) => [
      ...entries,
      { id: 'group-1-attempt', type: 'quiz', sourceContentUnitIds: pools.groupedUnitIds },
    ]);
    expect(issuesOf(plan)).toEqual([]);
  });
});
