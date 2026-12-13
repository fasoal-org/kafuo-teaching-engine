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
 *   and stale when it is not (a text edit, a reordered, added or deleted slide). A native
 *   episode always compares its full review input because the runtime can change between
 *   deployments without incrementing the document revision.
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
import { teacherOnlyReason } from '@/lib/server/teaching-package/package-review-fix-loop';
import {
  reviewInputDigest,
  reviewSlidesOf,
  type ReviewSlide,
} from '@/lib/server/teaching-package/package-review-input';
import { fixesByFinding, refixActsOn } from '@/lib/server/teaching-package/refix-press-rule';
import {
  readStageReview,
  type PackageReview,
  type StoredFinding,
  type StoredFix,
} from '@/lib/server/teaching-package/package-review-store';
import { hasPendingScientificIssueReportAfter } from '@/lib/server/teaching-package/scientific-issue-reports';
import {
  whiteboardAcademicReviewContext,
  type WhiteboardAcademicReviewContext,
} from '@/lib/server/teaching-package/whiteboard-episode/review-projection';
import type { AppScene } from '@/lib/types/stage';
import type { TeachingPackageVersion } from '@/lib/types/teaching-package';

type ReviewVersion = Pick<
  TeachingPackageVersion,
  'id' | 'tenantId' | 'currentStageId' | 'teachingMode'
>;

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

/** Native review source scope, read on the existing connection under the caller's fence. */
export async function readWhiteboardReviewContextOn(
  tx: Queryable,
  stageId: string,
  scenes: readonly AppScene[],
): Promise<WhiteboardAcademicReviewContext | null> {
  const { rows } = await tx.query<{ teaching_mode: unknown; outline: unknown }>(
    `SELECT stage.data->>'teachingMode' AS teaching_mode, outline.data AS outline
       FROM document_stages stage
       LEFT JOIN document_outlines outline ON outline.stage_id = stage.id
      WHERE stage.id = $1`,
    [stageId],
  );
  const row = rows[0];
  if (row?.teaching_mode !== 'whiteboard') return null;
  const outline = typeof row.outline === 'string' ? JSON.parse(row.outline) : row.outline;
  return whiteboardAcademicReviewContext(stageId, outline, scenes);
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
  version: ReviewVersion,
): Promise<boolean> {
  if (!VERDICT_STATUSES.has(review.status)) return false;
  if (review.reviewedStageRev === null || review.reviewedStageDigest === null) return true;
  const scenes = await readStageScenesOn(tx, version.currentStageId).catch((error: unknown) => {
    if (version.teachingMode === 'whiteboard' || review.reviewedStageRev !== currentRev)
      throw error;
    // Keep the legacy equal-revision path's best-effort SCI-02 read.
    return null;
  });
  if (!scenes) return false;
  if (scenes.some(({ type }) => type === 'whiteboard-episode')) {
    const context = await readWhiteboardReviewContextOn(tx, version.currentStageId, scenes);
    if (
      !context?.runtimeSha256 ||
      reviewInputDigest(scenes, context) !== review.reviewedStageDigest
    )
      return true;
  } else if (await reviewIsStale(review, currentRev, async () => reviewInputDigest(scenes))) {
    return true;
  }
  try {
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
 * GTP Fix Plan V1.1 D2 (teaching-intent preservation): the `package-review-v16` checks
 * whose open finding is a semantic intent loss -- AP1 (a question the lesson opens and
 * never answers) and AP4 (a joke or analogy that changes the meaning). Only the g5.v16
 * rubric reports them, so no other Teaching Model is affected.
 */
export const INTENT_LOSS_CHECKS: ReadonlySet<string> = new Set(['AP1', 'AP4']);

/** Whether a review status is a finished verdict (the stale and intent gates read only those). */
export function isFinishedVerdict(status: PackageReview['status']): boolean {
  return VERDICT_STATUSES.has(status);
}

/**
 * GTP Fix Plan V1.1 D2 (follow-up and review B1/M2): what the gate does with one open
 * AP1/AP4 finding.
 *
 * - `refuse` (`PACKAGE_REVIEW_INTENT_OPEN`): the next "Regenerate flagged" press acts on it
 *   -- the ONE press rule (`refixActsOn`, `refix-press-rule.ts`) and not teacher-only
 *   (`teacherOnlyReason`) -- and it was not tried once already;
 * - `warn` (an accepted-warnings gate warning, `teaching-intent-warnings.ts`): it was tried
 *   once (`STILL_WRONG` after its one regeneration, or a re-check-only press whose re-check
 *   failed, `recheckFailed`), or no press acts on it at all -- so no version is blocked
 *   forever;
 * - `none`: its content was fixed but its narration audio failed
 *   (`NARRATION_AUDIO_FAILED`): the slide's own audio mark refuses Submit, with its own
 *   "regenerate audio" remedy.
 */
export function intentFindingGate(
  finding: StoredFinding,
  fixes: readonly StoredFix[],
  slides: readonly ReviewSlide[],
): 'refuse' | 'warn' | 'none' {
  if (finding.teacherReason === 'NARRATION_AUDIO_FAILED') return 'none';
  const triedOnce = finding.teacherReason === 'STILL_WRONG' || finding.recheckFailed === true;
  if (triedOnce) return 'warn';
  const pressed =
    refixActsOn(finding, fixesByFinding(fixes), false) &&
    teacherOnlyReason({ ...finding, teacherReason: null }, slides) === null;
  return pressed ? 'refuse' : 'warn';
}

/** The open AP1/AP4 findings of a review. */
export function openIntentFindings(review: Pick<PackageReview, 'findings'>): StoredFinding[] {
  return review.findings.filter(
    (finding) => finding.status === 'open' && INTENT_LOSS_CHECKS.has(finding.check),
  );
}

/** How a refusal or a warning names a finding's slide: its stored position and title. */
export function intentFindingSlide(finding: StoredFinding): string {
  return `slide ${finding.targetOrder ?? '?'} ("${finding.targetTitle}")`;
}

/**
 * Refuse `PACKAGE_REVIEW_INTENT_OPEN` (409, ids only in `details`) when a FRESH finished
 * verdict keeps an open AP1 or AP4 that "Regenerate flagged" can still fix: where the
 * review runs, the loss blocks Submit and Approve instead of only being reported. A review
 * still queued or running, an `unavailable` one and a version with no review gate nothing
 * here (`teaching-intent-warnings.ts` raises their warnings; the structural
 * `INTENT_DROPPED` mark still refuses).
 */
async function refuseOpenIntentFindings(
  tx: Queryable,
  review: Pick<PackageReview, 'status' | 'findings' | 'fixes'>,
  version: { status: string; currentStageId: string },
): Promise<void> {
  if (!VERDICT_STATUSES.has(review.status)) return;
  const candidates = openIntentFindings(review);
  if (candidates.length === 0) return;
  const slides = reviewSlidesOf(await readStageScenesOn(tx, version.currentStageId));
  const open = candidates.filter(
    (finding) => intentFindingGate(finding, review.fixes, slides) === 'refuse',
  );
  if (open.length === 0) return;
  const inReview = version.status === 'in_review';
  const named = [...new Set(open.map(intentFindingSlide))].join(', ');
  throw new TeachingPackageError(
    'PACKAGE_REVIEW_INTENT_OPEN',
    inReview
      ? `The AI review found a question the lesson never answers, or an analogy that changes the meaning, on ${named}. Start an edit, press Regenerate flagged to fix it, then submit.`
      : `The AI review found a question the lesson never answers, or an analogy that changes the meaning, on ${named}. Press Regenerate flagged to fix it, then submit.`,
    {
      findingIds: open.map((finding) => finding.id),
      checks: [...new Set(open.map((finding) => finding.check))],
      sceneIds: [...new Set(open.map((finding) => finding.targetId))],
      remedy: inReview ? 'start_edit_then_regenerate_flagged' : 'regenerate_flagged',
    },
  );
}

/**
 * Refuse `PACKAGE_REVIEW_STALE` (409, `{ reviewedStageRev, currentRev }`) when the version's
 * newest review of its current Stage is a finished verdict on what the reviewer no longer
 * sees; on a fresh verdict, `PACKAGE_REVIEW_INTENT_OPEN` (GTP V1.1 D2) when it keeps an open
 * AP1 or AP4. For `submitForReview` and `approve`, inside their transaction, under the
 * aggregate lock, with the revision they just read (and the submit-validation preview).
 */
export async function refuseStaleReview(
  tx: Queryable,
  version: ReviewVersion & { status: string },
  currentRev: number,
): Promise<void> {
  const review = await readStageReview(tx, {
    tenantId: version.tenantId,
    versionId: version.id,
    stageId: version.currentStageId,
  });
  if (!review) return;
  const stale = await isReviewStaleOn(tx, review, currentRev, version);
  if (!stale) {
    await refuseOpenIntentFindings(tx, review, version);
    return;
  }
  // Review MEDIUM-1: the refusal names the remedy that applies to this status -- a version
  // in review (an Approve) takes Start Edit first, since a press asks again only for a
  // draft or a rejected version.
  const inReview = version.status === 'in_review';
  const earlier =
    version.teachingMode === 'whiteboard'
      ? 'the AI review is of an earlier version of this whiteboard lesson'
      : 'the AI review is of an earlier version of these slides';
  const again =
    version.teachingMode === 'whiteboard'
      ? 'press Regenerate flagged to review it again'
      : 'press Regenerate flagged to review them again';
  throw new TeachingPackageError(
    'PACKAGE_REVIEW_STALE',
    inReview ? `${earlier}; start an edit, ${again}, then submit` : `${earlier}; ${again}`,
    {
      reviewedStageRev: review.reviewedStageRev,
      currentRev,
      remedy: inReview ? 'start_edit_then_regenerate_flagged' : 'regenerate_flagged',
    },
  );
}
