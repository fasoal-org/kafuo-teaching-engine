/**
 * What an attempt is pinned to, and what of its teacher guide a mathematics Planner V3 lesson
 * may use. Small on purpose: readers of a retained attempt import it without the run's modules.
 */
import { MATH_PLANNER_V3 } from '@openmaic/generation';

import type { GenerationInputSnapshot, KafuoTeacherGuide } from '@/lib/types/teaching-package';

type Pinned = Pick<GenerationInputSnapshot, 'mathPlannerPromptVersion'>;

/**
 * What an attempt is pinned to, for every reader after its run. Only the exact label is V3:
 * V3-only data on an unlabelled attempt means nothing, and a label this build does not know is
 * neither today's lesson nor a V3 one.
 */
export function mathPlannerPin(snapshot: Pinned | null | undefined): 'none' | 'v3' | 'unknown' {
  const label: unknown = snapshot?.mathPlannerPromptVersion;
  if (label === undefined || label === null || label === '') return 'none';
  return label === MATH_PLANNER_V3 ? 'v3' : 'unknown';
}

/**
 * The teacher guide a lesson is written, checked and graded with (owner, 22 Dec 2026). In a V3
 * lesson an answer that is only `settled` is nobody's approval: the record stays, held and
 * without its answer, so no solution, key or grade is made from it. Every other lesson gets
 * its guide exactly as it is.
 */
export function plannerGuideOf(
  snapshot: (Pinned & { teacherGuide?: KafuoTeacherGuide | null }) | null | undefined,
): KafuoTeacherGuide | undefined {
  const guide = snapshot?.teacherGuide ?? undefined;
  if (!guide || mathPlannerPin(snapshot) !== 'v3') return guide;
  return {
    ...guide,
    items: guide.items.map((item) => {
      if (item.status !== 'settled' || item.answer === undefined) return item;
      const { answer: _unapproved, ...record } = item;
      return record;
    }),
  };
}
