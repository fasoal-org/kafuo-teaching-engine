/**
 * What a whole mathematics Planner V3 plan owes beside its quizzes and its printed checks: one
 * orientation that opens it, one summary of the lesson, and the learner's attempt before every
 * exercise group.
 *
 * One judgement for the first plan, the correction editor and the resume. Each finding is a
 * person's to correct and never refuses the answer as a whole.
 */
import type { OutlineDiagnostic } from '@openmaic/generation';

import { isTeachingScene, teachingRoleOf } from '@/lib/server/teaching-package/teaching-scene';
import type { SceneOutline } from '@/lib/types/generation';
import type { TeachingFlowEntry } from '@/lib/types/teaching-package';

/** The lesson does not open as its Planner had to open it. */
export const LESSON_OPENER_INVALID = 'LESSON_OPENER_INVALID';
/** The plan has no summary of the lesson, or more than one. */
export const LESSON_SUMMARY_COUNT = 'LESSON_SUMMARY_COUNT';
/** An episode shows a group's exercises in a role that gets no attempt before it. */
export const EXERCISE_GROUP_ROLE = 'EXERCISE_GROUP_ROLE';

export const PLANNER_PLAN_CODES: ReadonlySet<string> = new Set([
  LESSON_OPENER_INVALID,
  LESSON_SUMMARY_COUNT,
  EXERCISE_GROUP_ROLE,
]);

/**
 * Whether a person may go on without settling the finding: only where no episode of the plan
 * can, since no operation adds a summary. It is then their recorded decision.
 */
export const mayGoOnWithout = ({ code, outlineId }: OutlineDiagnostic) =>
  !PLANNER_PLAN_CODES.has(code) || (code === LESSON_SUMMARY_COUNT && outlineId === undefined);

const isText = (value: unknown) => typeof value === 'string' && value.trim() !== '';
const isSkill = (value: unknown) => {
  const { skillId, version } = (value ?? {}) as { skillId?: unknown; version?: unknown };
  return isText(skillId) && isText(version);
};

/** The Skills an opener has to carry, as the reader of the first plan asks for them. */
function hasOpenerSkills(outline: SceneOutline): boolean {
  const skills = outline.teachingSkills as
    | { classification?: unknown; primary?: unknown; supporting?: unknown }
    | null
    | undefined;
  return (
    skills?.classification === 'instructional' &&
    isSkill(skills.primary) &&
    (!('supporting' in skills) ||
      (Array.isArray(skills.supporting) && skills.supporting.every(isSkill)))
  );
}

export function plannerPlanIssues(
  outlines: readonly SceneOutline[],
  context: {
    /** The units an exercise group solves (`AssessmentPools.groupedUnitIds`). */
    groupedUnitIds: readonly string[];
    flow: readonly TeachingFlowEntry[];
  },
): OutlineDiagnostic[] {
  if (outlines.length === 0) return [];
  const grouped = new Set(context.groupedUnitIds);
  const unitsOf = (outline: SceneOutline) => (outline.sourceContentUnitIds ?? []).map(String);
  const solvesGroup = (outline: SceneOutline) => unitsOf(outline).some((id) => grouped.has(id));
  const finding = (
    code: string,
    outline: SceneOutline | undefined,
    message: string,
    rest: Partial<OutlineDiagnostic>,
  ): OutlineDiagnostic => ({
    code,
    disposition: 'admin_correctable',
    ...(outline ? { outlineId: outline.id, outlineIndex: outlines.indexOf(outline) } : {}),
    ...rest,
    message,
  });
  const issues: OutlineDiagnostic[] = [];

  const [first, ...later] = outlines as [SceneOutline, ...SceneOutline[]];
  const orientation = later.find((outline) => teachingRoleOf(outline) === 'orientation');
  if (teachingRoleOf(first) !== 'orientation' && orientation) {
    issues.push(
      finding(LESSON_OPENER_INVALID, orientation, 'the orientation has to open the lesson', {
        field: 'order',
      }),
    );
  } else {
    if (first.type !== 'whiteboard-episode' || teachingRoleOf(first) !== 'orientation')
      issues.push(
        finding(LESSON_OPENER_INVALID, first, 'the lesson has to open with its orientation', {
          field: 'contentRole',
          allowedValues: ['orientation'],
        }),
      );
    if (!hasOpenerSkills(first)) {
      const allowed = context.flow[0]?.skillPolicy?.allowed ?? [];
      issues.push(
        finding(
          LESSON_OPENER_INVALID,
          first,
          'the opener has to be instructional and name its primary Teaching Skill',
          {
            field: 'teachingSkills',
            ...(allowed.length > 0
              ? { allowedValues: allowed.map(({ skillId, version }) => `${skillId}@${version}`) }
              : {}),
          },
        ),
      );
    }
  }

  const episodes = outlines.filter(isTeachingScene);
  for (const outline of episodes) {
    if (!solvesGroup(outline) || teachingRoleOf(outline) === 'worked_example') continue;
    issues.push(
      finding(
        EXERCISE_GROUP_ROLE,
        outline,
        'an episode that cites the exercises of a group is its solution, and the learner tries them before it',
        // The opener keeps its role: the exercises are what does not belong there.
        outline === first
          ? { field: 'sourceContentUnitIds' }
          : { field: 'contentRole', allowedValues: ['worked_example'] },
      ),
    );
  }

  // A group in the role of a summary is a group, and was named above.
  const others = episodes.filter((outline) => outline !== first && !solvesGroup(outline));
  const summaries = others.filter((outline) => teachingRoleOf(outline) === 'summary');
  summaries.slice(0, -1).forEach((outline) =>
    issues.push(
      finding(LESSON_SUMMARY_COUNT, outline, 'the lesson has more than one summary', {
        field: 'contentRole',
        allowedValues: ['explanation', 'worked_example'],
      }),
    ),
  );
  if (summaries.length === 0) {
    // Only an episode that teaches nothing of its own can close the lesson instead.
    const closing = others.findLast((outline, at) => {
      const before = new Set(others.slice(0, at).flatMap(unitsOf));
      return unitsOf(outline).length > 0 && unitsOf(outline).every((id) => before.has(id));
    });
    issues.push(
      finding(LESSON_SUMMARY_COUNT, closing, 'the lesson has no summary', {
        field: 'contentRole',
        allowedValues: ['summary'],
      }),
    );
  }
  return issues;
}
