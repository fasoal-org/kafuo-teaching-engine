/**
 * The ONE rule for "does a Regenerate flagged press act on this open finding?"
 * (`seedRefixFindings`), shared with the teaching-intent gate (GTP Fix Plan V1.1 D2
 * review B1) so the gate never refuses Submit on a finding no press would touch.
 * Moved verbatim from `package-review-refix.ts`; behaviour unchanged.
 */
import { REREVIEW_FIGURES_HELD } from '@/lib/server/teaching-package/package-review-fix-loop';
import type { StoredFinding, StoredFix } from '@/lib/server/teaching-package/package-review-store';

/**
 * Reasons a press retries. Any other reason stays as it is — a teacher-only one, a
 * regeneration refused, or a slide whose content was fixed but whose audio failed (it has
 * its own "regenerate audio" remedy) -- except a re-check that could not run (dead end (b)).
 */
export const RETRIED_REASONS: ReadonlySet<string> = new Set([
  'STILL_WRONG',
  'NOT_ATTEMPTED',
  'VERSION_CHANGED',
]);

/** The newest fix entry of each finding (a later run's entry wins). */
export function fixesByFinding(fixes: readonly StoredFix[]): Map<string, StoredFix> {
  const fixOf = new Map<string, StoredFix>();
  for (const fix of fixes) for (const id of fix.findingIds) fixOf.set(id, fix);
  return fixOf;
}

/**
 * Dead end (b), 27 Nov 2026: what a `REREVIEW_UNAVAILABLE` finding waits for, read from the
 * finding (`heldFor`, kept across presses):
 * - `recheck`: re-checked only;
 * - `audio`: its narration audio failed too -- regenerated, so its audio is made again;
 * - `person`: a figure hold no retry cures (an unread or refused figure) -- left as it
 *   is, so no press pays for it again.
 * A row from before 27 Nov has no `heldFor`. Its fix entry's code is the audio failure
 * when there was one (any TeachingPackageError code), else `REREVIEW_UNAVAILABLE`; so
 * only that exact code is a plain re-check. A figure hold (`REREVIEW_FIGURES_HELD`)
 * kept no audio code: a curable one is regenerated (its audio may have failed), any
 * other waits for a person. Another code, or no fix entry: regenerated, the safe remedy.
 */
export function refixHeldFor(
  finding: StoredFinding,
  fixOf: ReadonlyMap<string, StoredFix>,
): NonNullable<StoredFinding['heldFor']> | null {
  if (finding.teacherReason !== 'REREVIEW_UNAVAILABLE') return null;
  if (finding.heldFor) return finding.heldFor;
  const fix = fixOf.get(finding.id);
  if (fix?.code === REREVIEW_FIGURES_HELD) {
    return (fix.retryForFigures ?? []).includes(finding.id) ? 'audio' : 'person';
  }
  return fix?.code === 'REREVIEW_UNAVAILABLE' ? 'recheck' : 'audio';
}

/**
 * Review of 97cc78c3..4f6f8ddb (H-2): whether a press acts on an open finding -- retried,
 * `VERSION_CHANGED` from an earlier press, held for a re-check or an audio retry, or (on a
 * slide a person edited since the review saw it) held for a person too.
 */
export function refixActsOn(
  finding: StoredFinding,
  fixOf: ReadonlyMap<string, StoredFix>,
  editedSlide: boolean,
): boolean {
  const held = refixHeldFor(finding, fixOf);
  return (
    finding.teacherReason === null ||
    RETRIED_REASONS.has(finding.teacherReason) ||
    // GTP Fix Plan V1.1 D2: an AP1 stored as a teaching note (before AP1 was regenerable)
    // gets its one regeneration on the next press, like any other open AP finding.
    (finding.check === 'AP1' && finding.teacherReason === 'TEACHING_NOTE') ||
    held === 'recheck' ||
    held === 'audio' ||
    (held === 'person' && editedSlide)
  );
}
