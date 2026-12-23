// Planner V3 (22 Dec 2026, owner decision D): what a teaching position must host comes from the
// units assigned to it, and a teaching fact nobody stated is neither invented nor denied.
import {
  buildMathPlannerPrompt,
  type MathPlannerObjective,
  type MathPlannerUnit,
} from '@openmaic/generation';
import { describe, expect, it } from 'vitest';
import { projectMathPlannerInput } from '@/lib/server/teaching-package/math-planner-projection';
import { requiredRolesOf } from '@/lib/server/teaching-package/math-planner-roles';
import { mathLesson } from '../fixtures/math-planner-lesson';

const objective = (n: number, teachingRoles: string[] = []): MathPlannerObjective => ({
  ref: `lo-${n}`,
  order: n,
  statement: `الهدف ${n}`,
  parts: [n],
  teachingPosition: 2 * n - 1,
  assessmentPosition: 2 * n,
  teachingRoles,
});
const unit = (id: string, change: Partial<MathPlannerUnit> = {}): MathPlannerUnit => ({
  id,
  order: 1,
  objectiveRef: 'lo-1',
  required: true,
  assignedRole: 'explanation',
  participation: 'none',
  figureIds: [],
  ...change,
});
/** The roles of the first of two objectives, so nothing closes its block. */
const rolesOf = (...units: MathPlannerUnit[]) =>
  requiredRolesOf([objective(1), objective(2)], units, ['summary'])[1]!.roles;

describe('requiredRolesOf', () => {
  it('reads each role off a unit assigned to the position', () => {
    expect(
      rolesOf(
        unit('idea'),
        unit('example', { assignedRole: 'worked_example' }),
        unit('lab', { assignedRole: 'activity' }),
      ),
    ).toEqual(['explanation', 'worked_example', 'activity']);
    expect(
      rolesOf(
        unit('idea', {
          embeddedChecks: [
            {
              taskId: 'idea-check-1',
              range: { startsWith: 'أ', endsWith: 'ب' },
              items: [],
              participation: 'required_attempt',
            },
          ],
        }),
      ),
    ).toEqual(['explanation', 'worked_example']);
  });

  it.each<[string, Partial<MathPlannerUnit>]>([
    ['an empty list of embedded checks', { assignedRole: 'heading', embeddedChecks: [] }],
    ['a note the plan may leave out', { required: false, assignedRole: 'activity' }],
    ['a unit of another objective', { objectiveRef: 'lo-2', assignedRole: 'activity' }],
    ['a unit of no objective', { objectiveRef: undefined, assignedRole: 'activity' }],
    ['an exercise', { element: 'exercise', assignedRole: 'worked_example' }],
    ['a word that is no teaching role', { assignedRole: 'recall' }],
  ])('takes no role from %s', (_name, change) => {
    expect(rolesOf(unit('idea'), unit('other', change))).toEqual(['explanation']);
  });

  it('asks a position with no assigned unit only for the one episode every objective has', () => {
    expect(rolesOf()).toEqual(['explanation']);
  });

  it('does not read the policy it is checked against', () => {
    const units = [unit('idea')];
    const of = (...roles: string[]) => requiredRolesOf([objective(1, roles)], units, ['summary']);
    expect(of('activity', 'practice')).toEqual(of());
    expect(of()).toEqual([
      { position: 0, roles: ['orientation'] },
      { position: 1, roles: ['explanation', 'summary'] },
    ]);
  });
});

describe('a gate, an opening recall and prior knowledge', () => {
  const lesson = mathLesson();
  const PROSE = 'ابدأ بمراجعة الدرس السابق، ولا تكمل قبل تسليم التقييم.';
  // The only place these appear today is the Flow's free text, which is no structured source.
  const told = projectMathPlannerInput({
    ...lesson.input,
    flow: lesson.input.flow.map((entry) => ({ ...entry, instructions: PROSE })),
  });

  it('are not made out of the free text of the Flow', () => {
    expect(told.input).toEqual(lesson.projection.input);
    expect(told.pools).toEqual(lesson.projection.pools);
  });

  it('are neither stated nor denied in the request', () => {
    for (const entry of told.input.objectiveMap)
      expect(Object.keys(entry).sort()).toEqual([
        'assessmentPosition',
        'order',
        'parts',
        'ref',
        'statement',
        'teachingPosition',
        'teachingRoles',
      ]);
    const { user } = buildMathPlannerPrompt(told.input, {
      authoritativeLanguageDirective: 'اشرح بالعربية.',
      skillPolicyText: '0. stage="lesson_opener"',
      sacredText: undefined,
      attachedFigures: [],
      maxSourceChars: 50_000,
    });
    expect(user).not.toContain(PROSE);
    // `"use": "recall"` is a solved check offered for the quiz: a fact the lesson does hold.
    const names = [...user.matchAll(/"(\w+)":/g)].map(([, name]) => name!);
    expect(names).toContain('teachingRoles');
    expect(names.filter((name) => /gate|recall|prior(?!ity)|prerequisite/i.test(name))).toEqual([]);
  });
});
