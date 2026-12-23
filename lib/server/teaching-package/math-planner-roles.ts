/**
 * The teaching roles a mathematics Planner V3 lesson needs at each position, from its own
 * assigned work and never from the policy they are checked against.
 *
 * Owner decision D (22 Dec 2026): only explicit evidence counts. A submission gate, an opening
 * recall and prior knowledge have no structured source today, only the free text of the
 * Flow. They are therefore neither derived here nor reported to be absent.
 */
import type {
  MathPlannerObjective,
  MathPlannerTail,
  MathPlannerUnit,
  MathPlannerV3Input,
} from '@openmaic/generation';

/** The assigned roles that teach. The others only say what a unit is. */
const TEACHING_ROLES: ReadonlySet<string> = new Set(['explanation', 'worked_example', 'activity']);
/** The printed kinds the content source files under its ACTIVITY role: the learner does them. */
export const ACTIVITY_KINDS: ReadonlySet<string> = new Set([
  'ACTIVITY',
  'INVESTIGATION',
  'SELF_REFLECTION',
  'PRODUCTION_TASK',
]);

/**
 * The teaching roles the assigned work itself needs, by flow position: the opener, then for
 * each objective what its own required units are taught as. The groups and the one summary
 * close the last block. Nothing here reads the policy it is checked against.
 */
export function requiredRolesOf(
  objectives: readonly MathPlannerObjective[],
  units: readonly MathPlannerUnit[],
  tail: MathPlannerTail,
): MathPlannerV3Input['requiredRoles'] {
  const blocks = objectives.map((objective, index) => {
    const assigned = units.filter(
      (unit) =>
        unit.objectiveRef === objective.ref &&
        unit.element !== 'exercise' &&
        (unit.required || unit.participation !== 'none'),
    );
    const roles = new Set(
      assigned.flatMap((unit) => [
        ...(TEACHING_ROLES.has(unit.assignedRole) ? [unit.assignedRole] : []),
        ...(unit.embeddedChecks?.length ? ['worked_example'] : []),
      ]),
    );
    // Not evidence about the lesson: every objective has at least one teaching episode.
    if (roles.size === 0) roles.add('explanation');
    if (index === objectives.length - 1)
      tail.forEach((part) => roles.add(part === 'summary' ? 'summary' : 'worked_example'));
    return { position: objective.teachingPosition, roles: [...roles] };
  });
  return [{ position: 0, roles: ['orientation'] }, ...blocks];
}
