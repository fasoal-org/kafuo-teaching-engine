/**
 * A-34 (27 Nov 2026), A-34b: a finished AI review is a verdict on what its reviewer READ
 * of the Stage. A teacher who changes that after a `passed` review must not keep the
 * verdict, so Approve never passes on content nobody reviewed. TE only: nothing new goes
 * on the wire.
 *
 * - The review row keeps the Stage revision it finished at (`reviewed_stage_rev`) and the
 *   digest of the review input it read (`reviewed_stage_digest`, `reviewInputDigest`),
 *   both set only when the Stage was still what the review saw.
 * - A verdict is stale only when what the reviewer would SEE changed (A-34b): the same
 *   revision is fresh at once; a revision that moved is fresh when the live Stage's
 *   review input is unchanged (an editor auto-height pass, a save that changed nothing),
 *   and stale when it is not (a text edit, a reordered, added or deleted slide).
 * - A row with no revision or no digest (from before A-34, or one whose Stage changed
 *   under its run) is stale: fail closed.
 * - Submit and Approve refuse `PACKAGE_REVIEW_STALE`; Regenerate flagged asks one fresh
 *   review that only reviews (`queueFlaggedSlideRefix`).
 *
 * Every Teaching Model: this is approval safety, not planner text. A review still queued or
 * running, an `unavailable` one (Kafuo's own rule decides those) and a version with no
 * review at all are not this gate's to refuse.
 *
 * Coverage (review of 911b5e58..febbdcd9): the gate sees exactly what the reviewer reads
 * (`reviewInputDigest`). What a learner sees and the reviewer never reads is outside both
 * the review and this gate, so a change to it keeps the verdict: sub- and superscript
 * (`<sub>` / `<sup>`: H₂O and H²O read alike), whiteboard actions (`wb_draw_text` and the
 * like), which non-book image a slide shows, visible text past the reviewer's 6,000
 * characters per slide, and scenes that are neither a slide nor a quiz.
 */
import type { Queryable } from '@openmaic/storage/document/pg';

import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import { reviewInputDigest } from '@/lib/server/teaching-package/package-review-input';
import {
  readStageReview,
  type PackageReview,
} from '@/lib/server/teaching-package/package-review-store';
import { hasPendingScientificIssueReportAfter } from '@/lib/server/teaching-package/scientific-issue-reports';
import type { AppScene } from '@/lib/types/stage';

/** The finished verdicts a Stage revision belongs to. */
const VERDICT_STATUSES: ReadonlySet<PackageReview['status']> = new Set([
  'passed',
  'fixed',
  'needs_teacher',
]);

/**
 * Whether a review's verdict no longer holds for the Stage at `currentRev`. `liveDigest`
 * (the live Stage's `reviewInputDigest`) is asked for only when the revision moved.
 */
export async function reviewIsStale(
  review: Pick<PackageReview, 'status' | 'reviewedStageRev' | 'reviewedStageDigest'>,
  currentRev: number,
  liveDigest: () => Promise<string>,
): Promise<boolean> {
  if (!VERDICT_STATUSES.has(review.status)) return false;
  if (review.reviewedStageRev === null || review.reviewedStageDigest === null) return true;
  if (review.reviewedStageRev === currentRev) return false;
  return (await liveDigest()) !== review.reviewedStageDigest;
}

/** The live slides of a Stage, read on the caller's transaction (no second connection). */
export async function readStageScenesOn(tx: Queryable, stageId: string): Promise<AppScene[]> {
  const result = await tx.query<{ data: unknown }>(
    `SELECT data FROM document_scenes WHERE stage_id = $1 ORDER BY scene_order ASC, id ASC`,
    [stageId],
  );
  return result.rows.map(
    (row) => (typeof row.data === 'string' ? JSON.parse(row.data) : row.data) as AppScene,
  );
}

/**
 * SCI-02 (29 Nov 2026): shared staleness check used by Submit, Approve, and
 * Regenerate flagged. A finished verdict is stale when either:
 * 1. `reviewIsStale` is true (the review input changed since the verdict), OR
 * 2. an active `pending_verification` scientific issue report exists on a live
 *    scene digest created at or after the review's `reviewedAt` (so a post-review
 *    regeneration report leads the teacher to `PACKAGE_REVIEW_STALE` → fresh review).
 */
export async function isReviewStaleOn(
  tx: Queryable,
  review: Pick<PackageReview, 'status' | 'reviewedStageRev' | 'reviewedStageDigest' | 'reviewedAt'>,
  currentRev: number,
  version: { id: string; tenantId: string; currentStageId: string },
): Promise<boolean> {
  if (!VERDICT_STATUSES.has(review.status)) return false;
  let cachedScenes: AppScene[] | null = null;
  const loadScenes = async (): Promise<AppScene[]> => {
    cachedScenes ??= await readStageScenesOn(tx, version.currentStageId);
    return cachedScenes;
  };
  const inputStale = await reviewIsStale(review, currentRev, async () =>
    reviewInputDigest(await loadScenes()),
  );
  if (inputStale) return true;
  try {
    const scenes = await loadScenes();
    return await hasPendingScientificIssueReportAfter(tx, {
      tenantId: version.tenantId,
      versionId: version.id,
      afterMs: review.reviewedAt ?? 0,
      scenes,
    });
  } catch {
    return false;
  }
}

/**
 * Refuse `PACKAGE_REVIEW_STALE` (409, `{ reviewedStageRev, currentRev }`) when the version's
 * newest review of its current Stage is a finished verdict on what the reviewer no longer
 * sees. For `submitForReview` and `approve`, inside their transaction, under the aggregate
 * lock, with the revision they just read.
 */
export async function refuseStaleReview(
  tx: Queryable,
  version: { id: string; tenantId: string; currentStageId: string; status: string },
  currentRev: number,
): Promise<void> {
  const review = await readStageReview(tx, {
    tenantId: version.tenantId,
    versionId: version.id,
    stageId: version.currentStageId,
  });
  if (!review) return;
  const stale = await isReviewStaleOn(tx, review, currentRev, version);
  if (!stale) return;
  // Review MEDIUM-1: the refusal names the remedy that applies to this status -- a version
  // in review (an Approve) takes Start Edit first, since a press asks again only for a
  // draft or a rejected version.
  const inReview = version.status === 'in_review';
  throw new TeachingPackageError(
    'PACKAGE_REVIEW_STALE',
    inReview
      ? 'the AI review is of an earlier version of these slides; start an edit, press Regenerate flagged to review them again, then submit'
      : 'the AI review is of an earlier version of these slides; press Regenerate flagged to review them again',
    {
      reviewedStageRev: review.reviewedStageRev,
      currentRev,
      remedy: inReview ? 'start_edit_then_regenerate_flagged' : 'regenerate_flagged',
    },
  );
}
