import { describe, expect, it } from 'vitest';

import {
  createMathPlannerAssessments,
  type AuthorizedAssessment,
} from '@/lib/server/teaching-package/math-planner-assessment';
import { sealed } from '@/lib/server/teaching-package/math-planner-evidence';
import {
  passesOverApplication,
  untestedSkillsOf,
} from '@/lib/server/teaching-package/math-planner-priority';
import type { SceneOutline } from '@/lib/types/generation';
import { mathLesson } from '@/tests/fixtures/math-planner-lesson';

const record = (
  ref: string,
  priority: 1 | 3 | 4 | 5,
  skillUnitId?: string,
  rest: Partial<AuthorizedAssessment> = {},
) => ({ ref, priority, ...(skillUnitId ? { skillUnitId } : {}), ...rest }) as AuthorizedAssessment;

const application = record('app-a', 1, 'skill-a');
const otherApplication = record('app-a2', 1, 'skill-a');
const required = record('fact-a', 3, 'skill-a', { required: true });
const optional = record('fact-a2', 3, 'skill-a');
const recall = record('recall-a', 4, 'skill-a');
const elsewhere = record('app-b', 1, 'skill-b');
const recallElsewhere = record('recall-b', 4, 'skill-b');
const concept = record('concept', 5);

describe('the approved order of one skill', () => {
  it.each<[string, AuthorizedAssessment[], AuthorizedAssessment[]]>([
    ['a recall while an application is offered', [recall], [application, recall]],
    [
      'an optional fact while an application is offered',
      [optional],
      [application, optional, required],
    ],
    // The application of another skill proves nothing about this one.
    [
      'a recall beside an application of another skill',
      [recall, elsewhere],
      [application, recall, elsewhere],
    ],
    [
      'a recall beside the mandatory fact, with an application offered',
      [required, recall],
      [application, required, recall],
    ],
    [
      'a recall while a fact of the same skill is offered and not owed',
      [recall],
      [optional, recall],
    ],
    ['the conceptual question while anything else is offered', [concept], [recall, concept]],
  ])('is passed over by %s', (_name, chosen, records) => {
    expect(passesOverApplication(chosen, { records })).toBe(true);
  });

  it.each<[string, AuthorizedAssessment[], AuthorizedAssessment[]]>([
    ['the application itself', [application], [application, required, recall]],
    [
      'an application with a recall beside it',
      [application, recall],
      [application, otherApplication, recall],
    ],
    // The server adds it whatever the plan chose: it is nobody's choice to pass over a skill.
    ['a mandatory fact alone', [required], [application, required]],
    ['a recall whose only better record is the mandatory fact', [recall], [required, recall]],
    ['a recall when nothing better is offered', [recall], [recall]],
    [
      'a recall when the application offered is of another skill',
      [recall, elsewhere],
      [recall, elsewhere],
    ],
    ['the conceptual question when it is the only record', [concept], [concept]],
    ['nothing', [], [application]],
  ])('is kept by %s', (_name, chosen, records) => {
    expect(passesOverApplication(chosen, { records })).toBe(false);
  });
});

describe('the application skills a quiz leaves untested', () => {
  it.each<[string, AuthorizedAssessment[], AuthorizedAssessment[], string[]]>([
    ['its own application left out', [required], [application, required], ['skill-a']],
    // A solved check proves recall. The skill has no unsolved application to prove more.
    ['a skill with a recall only', [recall], [recall], ['skill-a']],
    ['a skill nobody asks about', [application], [application, recallElsewhere], ['skill-b']],
    [
      'two records of one skill, once',
      [elsewhere],
      [application, otherApplication, elsewhere],
      ['skill-a'],
    ],
  ])('names %s', (_name, chosen, records, skills) => {
    expect(untestedSkillsOf(chosen, records)).toEqual(skills);
  });

  it.each<[string, AuthorizedAssessment[], AuthorizedAssessment[]]>([
    ['the application was chosen', [application], [application, otherApplication, recall]],
    // Knowing a printed fact is no application, so no application is missing.
    ['the objective has facts only', [required], [required, optional]],
    ['the conceptual question names no skill', [concept], [concept]],
  ])('names none when %s', (_name, chosen, records) => {
    expect(untestedSkillsOf(chosen, records)).toEqual([]);
  });
});

describe('the same order on every path that takes a choice', () => {
  const { pools } = mathLesson().projection;
  const [first] = pools.objectives;
  const refOf = (label: string) =>
    first!.records.find(({ identity }) => identity.kind === 'item' && identity.label === label)!;
  const quiz = (labels: string[]): SceneOutline =>
    ({
      id: 'q-1',
      type: 'quiz',
      title: 'اختبار',
      description: '',
      order: 1,
      keyPoints: labels.map((label) => `[${refOf(label).ref}] هدف`),
      sourceContentUnitIds: [...new Set(labels.flatMap((label) => refOf(label).unitIds))],
      quizConfig: { questionCount: labels.length, difficulty: 'medium', questionTypes: ['single'] },
    }) as SceneOutline;
  const problemsOf = (
    assessments: ReturnType<typeof createMathPlannerAssessments>,
    outlines: SceneOutline[],
  ) =>
    assessments.problemsOf(outlines).find(({ outlineId }) => outlineId === 'q-1')?.problems ?? [];

  it.each([
    [['1A'], true],
    [['7'], false],
  ])('judges a plan and a staff correction that chose %j alike', (labels, refused) => {
    for (const path of ['bind', 'resume'] as const) {
      const assessments = createMathPlannerAssessments(pools);
      const problems = problemsOf(assessments, assessments[path]([quiz(labels)]));
      expect(problems.includes('lower_priority_chosen'), path).toBe(refused);
    }
    // And a quiz bound so by an earlier run, taken up as it was retained.
    const [{ task: _task, skill: _skill, printed: _printed, required: _owed, ...item }] =
      labels.map(refOf) as [AuthorizedAssessment];
    const retained = sealed({
      outlineId: 'q-1',
      objectiveRef: first!.objectiveRef,
      assessmentPosition: first!.assessmentPosition,
      items: [item],
      points: ['هدف'],
    });
    const record = { ...createMathPlannerAssessments(pools).record(), bindings: [retained] };
    const resumed = createMathPlannerAssessments(pools, record);
    const outlines = resumed.resume([{ ...quiz(labels), keyPoints: ['هدف'] }]);
    expect(problemsOf(resumed, outlines)).toEqual(refused ? ['lower_priority_chosen'] : []);
  });
});
