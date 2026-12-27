import { OUTLINE_EPISODE_SEMANTICS_ERROR, type OutlineDiagnostic } from '@openmaic/generation';
import type { SceneOutline } from '@/lib/types/generation';

// Keep the shared planner strict outside the governed whiteboard review workflow.
export function figureForTeacher(issue: OutlineDiagnostic): boolean {
  return (
    issue.code === OUTLINE_EPISODE_SEMANTICS_ERROR &&
    issue.field === 'sourceFigureIds' &&
    (issue.approvedFigureUnitMismatch === true ||
      /^figure "(?:[^"\\]|\\.)+" was not supplied in the approved source$/.test(issue.message))
  );
}

// Only cross-objective citations. An early check, a missing unit, and a broken
// dependency are still errors. The same distinction applies to the live Stage.
export function mixedBoardParts(issue: OutlineDiagnostic, entry?: SceneOutline): boolean {
  return (
    entry?.type === 'whiteboard-episode' &&
    issue.code === 'SLIDE_OUT_OF_BOOK_ORDER' &&
    issue.field === 'sourceContentUnitIds'
  );
}
