/**
 * The approved assessment priorities of the mathematics Planner V3 (plan D-2), judged for each
 * skill on any choice of records: the Planner's own, a person's in a correction, or a retained
 * one that a resume takes up again.
 *
 * Per skill the first eligible record is due: 1 an unsolved application, 3 a printed fact, 4 a
 * solved check as recall. The conceptual question (5) is due only when the objective has
 * nothing else. Priority 2 is not enabled and no record has it.
 */
import type { AuthorizedAssessment } from '@/lib/server/teaching-package/math-planner-pools';

type Ranked = Pick<AuthorizedAssessment, 'ref' | 'priority' | 'skillUnitId' | 'required'>;

/**
 * Whether a choice takes a lower record of a skill whose better one it leaves. A mandatory
 * fact is the server's own addition: it never counts as such a choice, and it always stands
 * in the quiz.
 */
export function passesOverApplication(
  chosen: readonly Ranked[],
  pool: { records: readonly Ranked[] },
): boolean {
  const taken = new Set(chosen.map(({ ref }) => ref));
  return chosen.some((record) => {
    if (record.required) return false;
    // A record of no skill stands for the whole objective, so everything offered is before it.
    const same = pool.records.filter(
      ({ skillUnitId }) => record.skillUnitId === undefined || skillUnitId === record.skillUnitId,
    );
    const due = Math.min(...same.map(({ priority }) => priority), record.priority);
    return (
      due < record.priority &&
      !same.some(({ ref, priority, required }) => priority === due && (required || taken.has(ref)))
    );
  });
}

/**
 * The application skills of an objective that no unsolved application in its quiz tests. A
 * skill offered only as a solved check is one of them: a recall does not prove independent
 * application.
 */
export function untestedSkillsOf(
  items: readonly Pick<AuthorizedAssessment, 'priority' | 'skillUnitId'>[],
  records: readonly Pick<AuthorizedAssessment, 'priority' | 'skillUnitId'>[],
): string[] {
  const tested = new Set(items.map((item) => (item.priority === 1 ? item.skillUnitId : null)));
  return [
    ...new Set(
      records
        .filter(
          ({ priority, skillUnitId }) =>
            (priority === 1 || priority === 4) && !tested.has(skillUnitId),
        )
        .flatMap(({ skillUnitId }) => skillUnitId ?? []),
    ),
  ];
}
