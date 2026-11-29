/**
 * SCI-02 — Scientific Error Reporting During Generation: persistent store,
 * lifecycle reconciliation, deduplication, and tenant isolation.
 *
 * Reports live in their own table (`teaching_package_scientific_issue_reports`),
 * strictly separate from `AppScene.generationIssues` and confirmed
 * `StoredFinding`s. Authoritative ownership and lineage (`tenantId`,
 * `versionId`, `attemptId`, `stageId`, `sceneId`, `sceneDigest`) are always
 * bound server-side and never trusted from model output.
 */
import { createHash, randomBytes } from 'node:crypto';

import type { ScientificIssueCategory, ScientificIssueReportInput } from '@openmaic/generation';
import type { Queryable } from '@openmaic/storage/document/pg';

import { createLogger } from '@/lib/logger';
import { readVersion } from '@/lib/persistence/teaching-package';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import {
  loadReviewBookUnits,
  sceneEditDigest,
} from '@/lib/server/teaching-package/package-review-input';
import {
  readStageReview,
  type StoredFinding,
} from '@/lib/server/teaching-package/package-review-store';
import { readProducingAttemptId } from '@/lib/server/teaching-package/successor-model';
import type { AppScene } from '@/lib/types/stage';

const log = createLogger('ScientificIssueReports');

export const NO_REVIEW_POSSIBLE_VERIFICATION_NOTE =
  'No review can run for this version; verification inconclusive';

export type ScientificIssueReportStatus =
  | 'pending_verification'
  | 'confirmed'
  | 'rejected'
  | 'inconclusive'
  | 'obsolete';

export type ScientificIssueOriginPath =
  | 'initial_generation'
  | 'full_regeneration'
  | 'narration_regeneration'
  | 'auto_fix';

export interface StoredScientificIssueReport {
  id: string;
  tenantId: string;
  versionId: string;
  attemptId: string | null;
  stageId: string;
  sceneId: string;
  sceneDigest: string;
  originPath: ScientificIssueOriginPath;
  elementId: string | null;
  category: ScientificIssueCategory;
  suspectedContent: string;
  proposedCorrection: string;
  explanation: string;
  sourceEvidence: string | null;
  sourceUnitIds: string[];
  fingerprint: string;
  status: ScientificIssueReportStatus;
  linkedFindingId: string | null;
  linkedReviewId: string | null;
  verificationNote: string | null;
  autoTriggerBlocked: boolean;
  createdAt: number;
  updatedAt: number;
}

/** Candidate report payload handed to the Scientific Reviewer prompt. */
export interface CandidateScientificIssueReport {
  id: string;
  sceneId: string;
  elementId: string | null;
  category: ScientificIssueCategory;
  suspectedContent: string;
  proposedCorrection: string;
  explanation: string;
  sourceEvidence: string | null;
  sourceUnitIds: string[];
}

export function newScientificIssueReportId(): string {
  return `sir-${randomBytes(12).toString('base64url')}`;
}

function normalizeForFingerprint(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Deduplication fingerprint for a scientific issue report on a specific
 * `(sceneId, sceneDigest)`. Incorporates affected content, error category,
 * optional elementId, and sorted sourceUnitIds so:
 * - identical repeated reports deduplicate cleanly;
 * - two distinct S1 errors on the same slide (e.g. E07 and E08) stay distinct.
 */
export function scientificIssueFingerprint(input: {
  sceneId: string;
  sceneDigest: string;
  category: string;
  suspectedContent: string;
  elementId?: string | null;
  sourceUnitIds?: readonly string[];
}): string {
  const units = [
    ...new Set((input.sourceUnitIds ?? []).map((u) => u.trim()).filter(Boolean)),
  ].sort();
  const payload = [
    input.sceneId.trim(),
    input.sceneDigest.trim(),
    input.category.trim(),
    normalizeForFingerprint(input.suspectedContent),
    normalizeForFingerprint(input.elementId ?? ''),
    units.join(','),
  ].join('\u0000');
  return createHash('sha256').update(payload).digest('hex');
}

function rowToReport(row: Record<string, unknown>): StoredScientificIssueReport {
  const rawUnits = Array.isArray(row.source_unit_ids)
    ? (row.source_unit_ids as unknown[]).map(String)
    : [];
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    versionId: String(row.version_id),
    attemptId: typeof row.attempt_id === 'string' ? row.attempt_id : null,
    stageId: String(row.stage_id),
    sceneId: String(row.scene_id),
    sceneDigest: String(row.scene_digest),
    originPath: row.origin_path as ScientificIssueOriginPath,
    elementId: typeof row.element_id === 'string' ? row.element_id : null,
    category: row.category as ScientificIssueCategory,
    suspectedContent: String(row.suspected_content),
    proposedCorrection: String(row.proposed_correction),
    explanation: String(row.explanation),
    sourceEvidence: typeof row.source_evidence === 'string' ? row.source_evidence : null,
    sourceUnitIds: rawUnits,
    fingerprint: String(row.fingerprint),
    status: row.status as ScientificIssueReportStatus,
    linkedFindingId: typeof row.linked_finding_id === 'string' ? row.linked_finding_id : null,
    linkedReviewId: typeof row.linked_review_id === 'string' ? row.linked_review_id : null,
    verificationNote: typeof row.verification_note === 'string' ? row.verification_note : null,
    autoTriggerBlocked: row.auto_trigger_blocked === true,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

/**
 * Authoritative tenant ownership check: refuses any read or write for a
 * version that does not exist in `tenantId`.
 */
export async function assertTenantOwnsVersion(
  queryable: Queryable,
  tenantId: string,
  versionId: string,
): Promise<void> {
  if (!tenantId.trim() || !versionId.trim()) {
    throw new TeachingPackageError('NOT_FOUND', 'teaching package version not found');
  }
  const result = await queryable.query<{ found: number }>(
    `SELECT 1 AS found
       FROM teaching_package_versions
      WHERE id = $1 AND tenant_id = $2
      LIMIT 1`,
    [versionId, tenantId],
  );
  if (result.rows.length === 0) {
    throw new TeachingPackageError('NOT_FOUND', 'teaching package version not found');
  }
}

/**
 * SCI-02 (owner decision, 29 Nov 2026): "When a report is persisted on a version
 * that has no review and cannot schedule one, store it as `inconclusive` from the
 * start, not `pending_verification`."
 *
 * Pure read reusing `readVersion`, `readStageReview`, `readProducingAttemptId`,
 * and `loadReviewBookUnits`:
 * - Returns `true` when a Stage review row already exists, OR when one could be
 *   queued (edit successor with `currentAttemptId === null`, a producing attempt,
 *   and a non-empty book source).
 * - Returns `false` for legacy/non-Kafuo versions (`currentAttemptId !== null`
 *   with no review row) and edit successors with no producing attempt or no book
 *   source.
 */
export async function versionCanBeReviewed(
  queryable: Queryable,
  scope: { tenantId: string; versionId: string },
): Promise<boolean> {
  const version = await readVersion(queryable, scope.versionId, { tenantId: scope.tenantId });
  if (!version) return false;
  const existingReview = await readStageReview(queryable, {
    tenantId: scope.tenantId,
    versionId: version.id,
    stageId: version.currentStageId,
  });
  if (existingReview) return true;
  // A version with an attempt of its own and no review row was not reviewed on purpose.
  if (version.currentAttemptId !== null) return false;
  // Edit successor: queueStageReview requires a producing attempt and a book source.
  const producing = await readProducingAttemptId(queryable, version.id);
  if (!producing) return false;
  const book = await loadReviewBookUnits(queryable, {
    tenantId: scope.tenantId,
    attemptId: producing.attemptId,
  });
  return book.units.length > 0;
}

export interface PersistScientificIssueReportsScope {
  tenantId: string;
  versionId: string;
  attemptId?: string | null;
  stageId: string;
  sceneId: string;
  sceneDigest: string;
  originPath: ScientificIssueOriginPath;
  now?: number;
  /**
   * Optional existing findings on this review/scene (e.g. during `auto_fix`)
   * so reports matching an already-known finding link immediately without
   * spawning duplicate findings or a new correction cycle.
   */
  existingFindings?: readonly StoredFinding[];
  existingReviewId?: string | null;
  /** Test seam for `versionCanBeReviewed`. */
  canVersionBeReviewed?: typeof versionCanBeReviewed;
}

/**
 * Persist validated scientific issue reports for an ACCEPTED scene revision.
 * Enforces tenant ownership, authoritative lineage binding, deduplication,
 * and `auto_fix` loop protection (`autoTriggerBlocked = true`).
 */
export async function persistScientificIssueReports(
  queryable: Queryable,
  scope: PersistScientificIssueReportsScope,
  reports: readonly ScientificIssueReportInput[],
): Promise<StoredScientificIssueReport[]> {
  if (reports.length === 0) return [];
  await assertTenantOwnsVersion(queryable, scope.tenantId, scope.versionId);

  // SCI-02 (owner decision, 29 Nov 2026): check once per persist call whether a
  // review exists or can be queued for this version. Read-only; on error, fall
  // back to `pending_verification` and log without student data.
  let canReview = true;
  try {
    canReview = await (scope.canVersionBeReviewed ?? versionCanBeReviewed)(queryable, {
      tenantId: scope.tenantId,
      versionId: scope.versionId,
    });
  } catch (error) {
    log.warn(
      `version ${scope.versionId}: versionCanBeReviewed failed (${error instanceof Error ? error.name : 'Error'}); defaulting report status to pending_verification`,
    );
    canReview = true;
  }

  const now = scope.now ?? Date.now();
  const autoTriggerBlocked = scope.originPath === 'auto_fix';
  const stored: StoredScientificIssueReport[] = [];

  for (const report of reports) {
    const sourceUnitIds = [
      ...new Set((report.sourceUnitIds ?? []).map((u) => u.trim()).filter(Boolean)),
    ];
    const fingerprint = scientificIssueFingerprint({
      sceneId: scope.sceneId,
      sceneDigest: scope.sceneDigest,
      category: report.category,
      suspectedContent: report.suspectedContent,
      elementId: report.elementId ?? null,
      sourceUnitIds,
    });

    // Loop prevention & duplicate prevention: if this report already matches a
    // known finding on the same scene, link to it directly.
    const matchedExisting =
      scope.existingFindings && scope.existingFindings.length > 0
        ? matchReportToFinding(
            {
              sceneId: scope.sceneId,
              category: report.category,
              suspectedContent: report.suspectedContent,
              proposedCorrection: report.proposedCorrection,
              explanation: report.explanation,
              sourceEvidence: report.sourceEvidence ?? null,
              sourceUnitIds,
            },
            scope.existingFindings,
          )
        : null;

    const initialStatus: ScientificIssueReportStatus = matchedExisting
      ? 'confirmed'
      : canReview
        ? 'pending_verification'
        : 'inconclusive';
    const linkedFindingId = matchedExisting?.id ?? null;
    const linkedReviewId = matchedExisting ? (scope.existingReviewId ?? null) : null;
    const verificationNote = matchedExisting
      ? `Linked to existing finding ${matchedExisting.id}`
      : !canReview
        ? NO_REVIEW_POSSIBLE_VERIFICATION_NOTE
        : autoTriggerBlocked
          ? 'Captured during automatic correction; auto-trigger disabled'
          : null;

    const id = newScientificIssueReportId();
    const inserted = await queryable.query<Record<string, unknown>>(
      `INSERT INTO teaching_package_scientific_issue_reports (
         id, tenant_id, version_id, attempt_id, stage_id, scene_id, scene_digest,
         origin_path, element_id, category, suspected_content, proposed_correction,
         explanation, source_evidence, source_unit_ids, fingerprint, status,
         linked_finding_id, linked_review_id, verification_note,
         auto_trigger_blocked, created_at, updated_at
       )
       VALUES (
         $1, $2, $3, $4, $5, $6, $7,
         $8, $9, $10, $11, $12,
         $13, $14, $15::jsonb, $16, $17,
         $18, $19, $20,
         $21, $22, $22
       )
       ON CONFLICT (tenant_id, version_id, scene_id, scene_digest, fingerprint) DO NOTHING
       RETURNING *`,
      [
        id,
        scope.tenantId,
        scope.versionId,
        scope.attemptId ?? null,
        scope.stageId,
        scope.sceneId,
        scope.sceneDigest,
        scope.originPath,
        report.elementId ?? null,
        report.category,
        report.suspectedContent,
        report.proposedCorrection,
        report.explanation,
        report.sourceEvidence ?? null,
        JSON.stringify(sourceUnitIds),
        fingerprint,
        initialStatus,
        linkedFindingId,
        linkedReviewId,
        verificationNote,
        autoTriggerBlocked,
        now,
      ],
    );
    if (inserted.rows[0]) {
      stored.push(rowToReport(inserted.rows[0]));
    }
  }
  return stored;
}

/**
 * Mark reports for outdated content digests of one scene as `obsolete`.
 * Called when a scene is regenerated, edited, or restored.
 */
export async function markObsoleteScientificIssueReports(
  queryable: Queryable,
  input: {
    tenantId: string;
    versionId: string;
    sceneId: string;
    currentSceneDigest: string | null;
    now?: number;
  },
): Promise<number> {
  await assertTenantOwnsVersion(queryable, input.tenantId, input.versionId);
  const now = input.now ?? Date.now();
  const result = input.currentSceneDigest
    ? await queryable.query<{ id: string }>(
        `UPDATE teaching_package_scientific_issue_reports
            SET status = 'obsolete',
                verification_note = COALESCE(verification_note, 'Scene content revision changed'),
                updated_at = $5
          WHERE tenant_id = $1
            AND version_id = $2
            AND scene_id = $3
            AND scene_digest <> $4
            AND status IN ('pending_verification', 'inconclusive')
          RETURNING id`,
        [input.tenantId, input.versionId, input.sceneId, input.currentSceneDigest, now],
      )
    : await queryable.query<{ id: string }>(
        `UPDATE teaching_package_scientific_issue_reports
            SET status = 'obsolete',
                verification_note = COALESCE(verification_note, 'Scene removed or rolled back'),
                updated_at = $4
          WHERE tenant_id = $1
            AND version_id = $2
            AND scene_id = $3
            AND status IN ('pending_verification', 'inconclusive')
          RETURNING id`,
        [input.tenantId, input.versionId, input.sceneId, now],
      );
  return result.rows.length;
}

/**
 * Synchronize report obsolescence across all live scenes of a Stage: any
 * `pending_verification` or `inconclusive` report whose scene was removed or
 * whose `sceneDigest` no longer matches `sceneEditDigest(scene)` becomes `obsolete`.
 */
export async function markObsoleteReportsForStageScenes(
  queryable: Queryable,
  input: {
    tenantId: string;
    versionId: string;
    scenes: readonly AppScene[];
    now?: number;
  },
): Promise<number> {
  await assertTenantOwnsVersion(queryable, input.tenantId, input.versionId);
  const now = input.now ?? Date.now();
  const liveDigests = new Map(input.scenes.map((scene) => [scene.id, sceneEditDigest(scene)]));
  const openRows = await queryable.query<Record<string, unknown>>(
    `SELECT id, scene_id, scene_digest
       FROM teaching_package_scientific_issue_reports
      WHERE tenant_id = $1
        AND version_id = $2
        AND status IN ('pending_verification', 'inconclusive')`,
    [input.tenantId, input.versionId],
  );
  let obsoleted = 0;
  for (const row of openRows.rows) {
    const sceneId = String(row.scene_id);
    const sceneDigest = String(row.scene_digest);
    const liveDigest = liveDigests.get(sceneId);
    if (!liveDigest || liveDigest !== sceneDigest) {
      const updated = await queryable.query<{ id: string }>(
        `UPDATE teaching_package_scientific_issue_reports
            SET status = 'obsolete',
                verification_note = COALESCE(verification_note, 'Scene content revision changed'),
                updated_at = $3
          WHERE id = $1 AND tenant_id = $2
            AND status IN ('pending_verification', 'inconclusive')
          RETURNING id`,
        [String(row.id), input.tenantId, now],
      );
      obsoleted += updated.rows.length;
    }
  }
  return obsoleted;
}

/** Tenant-scoped read of all scientific issue reports for one version. */
export async function listScientificIssueReportsForVersion(
  queryable: Queryable,
  scope: { tenantId: string; versionId: string },
): Promise<StoredScientificIssueReport[]> {
  await assertTenantOwnsVersion(queryable, scope.tenantId, scope.versionId);
  const result = await queryable.query<Record<string, unknown>>(
    `SELECT *
       FROM teaching_package_scientific_issue_reports
      WHERE tenant_id = $1 AND version_id = $2
      ORDER BY created_at ASC, id ASC`,
    [scope.tenantId, scope.versionId],
  );
  return result.rows.map(rowToReport);
}

/**
 * Active `pending_verification` reports matching the live scenes' current
 * `sceneEditDigest`s — ready to hand to the Scientific Reviewer as unverified
 * candidates.
 */
export async function listActivePendingScientificIssueReports(
  queryable: Queryable,
  scope: {
    tenantId: string;
    versionId: string;
    scenes: readonly AppScene[];
  },
): Promise<StoredScientificIssueReport[]> {
  await assertTenantOwnsVersion(queryable, scope.tenantId, scope.versionId);
  const liveDigests = new Map(scope.scenes.map((scene) => [scene.id, sceneEditDigest(scene)]));
  const result = await queryable.query<Record<string, unknown>>(
    `SELECT *
       FROM teaching_package_scientific_issue_reports
      WHERE tenant_id = $1
        AND version_id = $2
        AND status = 'pending_verification'
      ORDER BY created_at ASC, id ASC`,
    [scope.tenantId, scope.versionId],
  );
  return result.rows
    .map(rowToReport)
    .filter((report) => liveDigests.get(report.sceneId) === report.sceneDigest);
}

/**
 * Active `pending_verification` reports matching the live scenes' current
 * `sceneEditDigest`s — used by the Submit/Approve refusal gate (`pending_verification`
 * means the scheduled review has not verified this revision yet).
 */
export async function listPendingScientificIssueReports(
  queryable: Queryable,
  scope: {
    tenantId: string;
    versionId: string;
    scenes: readonly AppScene[];
  },
): Promise<StoredScientificIssueReport[]> {
  return listActivePendingScientificIssueReports(queryable, scope);
}

/**
 * Active `inconclusive` reports matching the live scenes' current
 * `sceneEditDigest`s — used on g5.v12 by the Submit/Approve gate warning source
 * (`gate-warning-sources.ts`), never as a hard refusal.
 */
export async function listInconclusiveScientificIssueReports(
  queryable: Queryable,
  scope: {
    tenantId: string;
    versionId: string;
    scenes: readonly AppScene[];
  },
): Promise<StoredScientificIssueReport[]> {
  await assertTenantOwnsVersion(queryable, scope.tenantId, scope.versionId);
  const liveDigests = new Map(scope.scenes.map((scene) => [scene.id, sceneEditDigest(scene)]));
  const result = await queryable.query<Record<string, unknown>>(
    `SELECT *
       FROM teaching_package_scientific_issue_reports
      WHERE tenant_id = $1
        AND version_id = $2
        AND status = 'inconclusive'
      ORDER BY created_at ASC, id ASC`,
    [scope.tenantId, scope.versionId],
  );
  return result.rows
    .map(rowToReport)
    .filter((report) => liveDigests.get(report.sceneId) === report.sceneDigest);
}

/**
 * Transition every `pending_verification` report on a version to `inconclusive`
 * when its scheduled Package Review ends `unavailable` (any reason: exhausted
 * attempts, missing book source, stage unavailable, or model failure). Prevents
 * reports from staying stuck in `pending_verification` after an unavailable review.
 */
export async function markPendingReportsInconclusiveOnUnavailable(
  queryable: Queryable,
  input: {
    tenantId: string;
    versionId: string;
    reviewId: string;
    errorCode: string;
    now?: number;
  },
): Promise<number> {
  await assertTenantOwnsVersion(queryable, input.tenantId, input.versionId);
  const now = input.now ?? Date.now();
  const note = `Scientific review unavailable (${input.errorCode}); verification inconclusive`;
  const result = await queryable.query<{ id: string }>(
    `UPDATE teaching_package_scientific_issue_reports
        SET status = 'inconclusive',
            linked_review_id = $3,
            verification_note = $4,
            updated_at = $5
      WHERE tenant_id = $1
        AND version_id = $2
        AND status = 'pending_verification'
      RETURNING id`,
    [input.tenantId, input.versionId, input.reviewId, note, now],
  );
  return result.rows.length;
}

/**
 * SCI-02 (29 Nov 2026): returns true when the version has at least one active
 * `pending_verification` report matching a live scene's current `sceneEditDigest`
 * created at or after `afterMs` (e.g. a finished review's `reviewedAt`). Used by
 * `isReviewStaleOn` so a post-review report makes the finished verdict stale and
 * routes the teacher through `PACKAGE_REVIEW_STALE` → Regenerate flagged.
 */
export async function hasPendingScientificIssueReportAfter(
  queryable: Queryable,
  scope: {
    tenantId: string;
    versionId: string;
    afterMs: number;
    scenes: readonly AppScene[];
  },
): Promise<boolean> {
  if (scope.scenes.length === 0) return false;
  const pending = await listActivePendingScientificIssueReports(queryable, {
    tenantId: scope.tenantId,
    versionId: scope.versionId,
    scenes: scope.scenes,
  });
  return pending.some((report) => report.createdAt >= scope.afterMs);
}

/**
 * Unresolved reports (`pending_verification` or `inconclusive`) on the current
 * live scenes' digests — retained for diagnostic/audit queries.
 */
export async function listUnresolvedScientificIssueReports(
  queryable: Queryable,
  scope: {
    tenantId: string;
    versionId: string;
    scenes: readonly AppScene[];
  },
): Promise<StoredScientificIssueReport[]> {
  await assertTenantOwnsVersion(queryable, scope.tenantId, scope.versionId);
  const liveDigests = new Map(scope.scenes.map((scene) => [scene.id, sceneEditDigest(scene)]));
  const result = await queryable.query<Record<string, unknown>>(
    `SELECT *
       FROM teaching_package_scientific_issue_reports
      WHERE tenant_id = $1
        AND version_id = $2
        AND status IN ('pending_verification', 'inconclusive')
      ORDER BY created_at ASC, id ASC`,
    [scope.tenantId, scope.versionId],
  );
  return result.rows
    .map(rowToReport)
    .filter((report) => liveDigests.get(report.sceneId) === report.sceneDigest);
}

const SCIENTIFIC_CHECKS: ReadonlySet<string> = new Set(['S1', 'S2', 'S3', 'S6']);

function contentTokens(text: string): Set<string> {
  const normalized = normalizeForFingerprint(text);
  const parts = normalized.match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set(parts.filter((token) => token.length >= 2));
}

/**
 * Heuristic check for an E03-style false-positive narration finding: the
 * reviewer confirmed that the SLIDE is valid and ONLY the narration introduced
 * a wrong correction. Such a finding must NOT mark the slide error report as
 * `confirmed` — the report is `rejected` while the finding fixes the narration.
 */
function isNarrationOnlyFalsePositiveFinding(finding: StoredFinding): boolean {
  const text = `${finding.whatIsWrong}\n${finding.fixNote}`;
  const mentionsNarration = /(الشرح|السرد|النطق|narration|spoken)/i.test(text);
  const preservesSlide =
    /(الشريحة صحيحة|محتوى الشريحة صحيح|إبقاء الشريحة|أبقِ الشريحة|preserve the slide|slide is correct|keep the slide)/i.test(
      text,
    );
  return mentionsNarration && preservesSlide;
}

/**
 * Match a candidate scientific issue report to a confirmed `StoredFinding` on
 * the same scene. Uses content/evidence token overlap rather than `(sceneId,
 * check)` alone so two distinct S1 errors on the same slide (E07 and E08) match
 * their own findings independently.
 */
export function matchReportToFinding(
  report: Pick<
    StoredScientificIssueReport,
    | 'sceneId'
    | 'category'
    | 'suspectedContent'
    | 'proposedCorrection'
    | 'explanation'
    | 'sourceEvidence'
    | 'sourceUnitIds'
  >,
  findings: readonly StoredFinding[],
): StoredFinding | null {
  const sameScene = findings.filter(
    (finding) =>
      finding.targetId === report.sceneId &&
      SCIENTIFIC_CHECKS.has(finding.check) &&
      !isNarrationOnlyFalsePositiveFinding(finding),
  );
  if (sameScene.length === 0) return null;

  const reportTokens = contentTokens(
    [report.suspectedContent, report.proposedCorrection, report.sourceEvidence ?? ''].join(' '),
  );
  const reportUnitSet = new Set(report.sourceUnitIds);

  let best: { finding: StoredFinding; score: number } | null = null;
  for (const finding of sameScene) {
    const findingTokens = contentTokens(
      [finding.whatIsWrong, finding.fixNote, finding.bookEvidence.quote].join(' '),
    );
    let overlap = 0;
    for (const token of reportTokens) {
      if (findingTokens.has(token)) overlap += 1;
    }
    const unitBonus =
      finding.bookEvidence.unitId && reportUnitSet.has(finding.bookEvidence.unitId) ? 2 : 0;
    const score = overlap + unitBonus;
    if (score >= 2 && (!best || score > best.score)) {
      best = { finding, score };
    }
  }
  return best?.finding ?? null;
}

export interface ReconcileReportsAfterReviewInput {
  tenantId: string;
  versionId: string;
  reviewId: string;
  reports: readonly StoredScientificIssueReport[];
  findings: readonly StoredFinding[];
  scenes: readonly AppScene[];
  reviewedUnitIds: ReadonlySet<string>;
  bookTruncated: boolean;
  reviewUnavailable?: boolean;
  now?: number;
}

export interface ReconciledReportOutcome {
  reportId: string;
  status: ScientificIssueReportStatus;
  linkedFindingId: string | null;
  verificationNote: string | null;
}

/**
 * Reconcile active `pending_verification` reports after the Scientific Reviewer
 * completes (or ends unavailable). Every evaluated report transitions to a
 * clear outcome: `confirmed`, `rejected`, `inconclusive`, or `obsolete`.
 */
export async function reconcileScientificIssueReportsAfterReview(
  queryable: Queryable,
  input: ReconcileReportsAfterReviewInput,
): Promise<ReconciledReportOutcome[]> {
  if (input.reports.length === 0) return [];
  await assertTenantOwnsVersion(queryable, input.tenantId, input.versionId);

  const now = input.now ?? Date.now();
  const liveDigests = new Map(input.scenes.map((scene) => [scene.id, sceneEditDigest(scene)]));
  const outcomes: ReconciledReportOutcome[] = [];

  for (const report of input.reports) {
    let status: ScientificIssueReportStatus;
    let linkedFindingId: string | null = null;
    let verificationNote: string | null = null;

    const liveDigest = liveDigests.get(report.sceneId);
    if (!liveDigest || liveDigest !== report.sceneDigest) {
      status = 'obsolete';
      verificationNote = 'Scene content revision changed before verification completed';
    } else if (input.reviewUnavailable) {
      status = 'inconclusive';
      verificationNote = 'Scientific review unavailable; verification inconclusive';
    } else {
      const matched = matchReportToFinding(report, input.findings);
      if (matched) {
        status = 'confirmed';
        linkedFindingId = matched.id;
        verificationNote = `Confirmed by reviewer finding ${matched.id} (${matched.check})`;
      } else {
        const missingCitedUnit =
          report.sourceUnitIds.length > 0 &&
          report.sourceUnitIds.some((unitId) => !input.reviewedUnitIds.has(unitId));
        const noSourceAtAll = input.reviewedUnitIds.size === 0;
        if (input.bookTruncated || missingCitedUnit || noSourceAtAll) {
          status = 'inconclusive';
          verificationNote = noSourceAtAll
            ? 'Insufficient source evidence available to verify report'
            : missingCitedUnit
              ? 'Referenced Content Unit missing from reviewer source context'
              : 'Book source was truncated during review; verification inconclusive';
        } else {
          status = 'rejected';
          verificationNote = 'Independently verified by reviewer; slide content stands';
        }
      }
    }

    await queryable.query(
      `UPDATE teaching_package_scientific_issue_reports
          SET status = $3,
              linked_finding_id = $4,
              linked_review_id = $5,
              verification_note = $6,
              updated_at = $7
        WHERE id = $1 AND tenant_id = $2`,
      [report.id, input.tenantId, status, linkedFindingId, input.reviewId, verificationNote, now],
    );
    outcomes.push({ reportId: report.id, status, linkedFindingId, verificationNote });
  }

  return outcomes;
}
