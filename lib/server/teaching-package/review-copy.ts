/**
 * GTP fix-plan V1.1 F9(a) (Phase 9 entry prerequisite, GT-11): an isolated DRAFT copy of a
 * draft package version, so the seeded-reviewer check (P-2) can inject faults and review
 * them without touching the original. Staff only: the service-key route
 * `app/api/teaching-packages/[id]/review-copy`.
 *
 * - The Stage is cloned by the successor cloner (`cloneStageForSuccessor`, new Stage id,
 *   scene ids kept, media references copied verbatim); its outline names the source
 *   (`producerRef: review-copy:<source version id>`).
 * - The version row is a draft under its OWN synthetic learning item
 *   (`review-copy:<source>:<nonce>`, same tenant and item type), so no item-keyed read
 *   ever sees it: the item's current/active/approved version, the auto-build dispatch, the
 *   reconciliation aggregate. `predecessor_version_id` points at the source, so the review
 *   reads the source's producing attempt (book units, Teaching Model) read-only, like an
 *   edit successor's Stage review; `current_attempt_id` stays null.
 * - Never published or assigned: submit and discard refuse a copy (`lifecycle.ts`), so it
 *   stays a draft forever and no learner handoff opens it (approved/superseded only); no
 *   webhook is ever enqueued for its item (`webhook-events.ts`), so the Backend never sees
 *   it. Creating it writes no review event, attempt or webhook row.
 * - Removing it is the rollback: its own rows only (its reviews, its version row, its
 *   Stage and Stage-keyed rows). Refused once an append-only review event names it (a
 *   slide regeneration or insertion on the copy writes one), and while any attempt or
 *   learner Help session names it.
 */
import { lockStageThenVersion } from './stage-version-lock';
import { retireUnboundStage } from './orphan-stage';
import { itemLockKey } from './lifecycle';
import { randomBytes } from 'node:crypto';

import type { Queryable } from '@openmaic/storage/document/pg';
import {
  nodePostgresTransaction,
  type ConnectableQueryable,
} from '@openmaic/storage/server/reference';

import {
  insertVersion,
  readVersion,
  readVersionForUpdate,
} from '@/lib/persistence/teaching-package';
import { getOwnerScopedDocumentStore } from '@/lib/server/agent-runtime/owner-scoped-documents';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import { cloneStageForSuccessor } from '@/lib/server/teaching-package/stage-clone';
import type { TeachingPackageVersion } from '@/lib/types/teaching-package';
import { isReviewCopyItem, reviewCopyItemId } from '@/lib/server/teaching-package/review-copy-item';

export {
  isReviewCopyItem,
  REVIEW_COPY_ITEM_PREFIX,
  reviewCopyItemId,
  reviewCopySourceOf,
} from '@/lib/server/teaching-package/review-copy-item';

const ACTOR_REF_MAX_LENGTH = 256;

function assertTenant(tenantId: string): void {
  if (typeof tenantId !== 'string' || tenantId.trim() === '') {
    throw new TeachingPackageError(
      'TENANT_REQUIRED',
      'tenantContext.tenantId must be a non-empty string',
    );
  }
}

/** Delete a Stage no version references (a clone whose version was never written). */
async function deleteStageRows(queryable: Queryable, stageId: string): Promise<void> {
  // Outlines, scenes and stage_meta go with the Stage by their FK cascades. The revision
  // rows and runtime sessions carry no FK; they go after, because the storage's triggers
  // bump the revisions as the cascade removes the scenes.
  await queryable.query('DELETE FROM document_stages WHERE id = $1', [stageId]);
  await queryable.query('DELETE FROM document_scene_revision WHERE stage_id = $1', [stageId]);
  await queryable.query('DELETE FROM document_stage_revision WHERE stage_id = $1', [stageId]);
  await queryable.query('DELETE FROM runtime_sessions WHERE stage_id = $1', [stageId]);
}

/**
 * Copy one DRAFT version into a new isolated draft (see the module comment). Throws
 * `NOT_FOUND`, `INVALID_TRANSITION` (not a draft, or itself a copy) or `STAGE_NOT_LIVE`.
 */
export async function createReviewCopy(
  pool: ConnectableQueryable,
  command: { versionId: string; tenantId: string; actorRef: string },
  deps: { now?: () => number } = {},
): Promise<TeachingPackageVersion> {
  const actorRef = command.actorRef?.trim();
  if (!actorRef || actorRef.length > ACTOR_REF_MAX_LENGTH) {
    throw new TeachingPackageError('ACTOR_REQUIRED', 'actorRef must be a non-empty string');
  }
  assertTenant(command.tenantId);
  const source = await readVersion(pool, command.versionId, { tenantId: command.tenantId });
  if (!source) {
    throw new TeachingPackageError('NOT_FOUND', `teaching package ${command.versionId} not found`);
  }
  if (isReviewCopyItem(source.learningItem)) {
    throw new TeachingPackageError('INVALID_TRANSITION', 'a review copy cannot be copied again');
  }
  if (source.status !== 'draft') {
    throw new TeachingPackageError(
      'INVALID_TRANSITION',
      `only a draft version can be copied for review (this one is ${source.status})`,
    );
  }

  const now = (deps.now ?? Date.now)();
  const store = await getOwnerScopedDocumentStore(TEACHING_PACKAGE_STAGE_OWNER);
  const { stageId } = await cloneStageForSuccessor(store, source.currentStageId, {
    producerRef: `review-copy:${source.id}`,
    now,
  });
  const copyId = `tpv-${randomBytes(9).toString('base64url')}`;
  const itemId = reviewCopyItemId(source.id, randomBytes(6).toString('base64url'));
  const withTransaction = nodePostgresTransaction(pool);
  const lockSource = (tx: Queryable) =>
    tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [itemLockKey(source)]);
  try {
    return await withTransaction(async (tx: Queryable) => {
      await lockSource(tx);
      const locked = await readVersionForUpdate(tx, source.id, { tenantId: command.tenantId });
      if (!locked || locked.status !== 'draft' || locked.currentStageId !== source.currentStageId) {
        throw new TeachingPackageError('INVALID_TRANSITION', 'the source is no longer a draft');
      }
      const created = await insertVersion(tx, {
        id: copyId,
        aggregate: {
          tenantId: locked.tenantId,
          learningItem: {
            type: locked.learningItem.type,
            id: itemId,
          },
        },
        version: 1,
        status: 'draft',
        currentStageId: stageId,
        currentAttemptId: null,
        teachingModel: locked.teachingModel,
        teachingMode: locked.teachingMode,
        predecessorVersionId: locked.id,
        now,
      });
      return created;
    });
  } catch (error) {
    // The insert may already have committed. Reconcile its exact identity on
    // a fresh checkout, and never delete a stage on an uncertain outcome.
    const recovered = await withTransaction(async (tx) => {
      await lockSource(tx);
      const saved = await readVersion(tx, copyId, { tenantId: command.tenantId });
      if (saved) {
        return saved.predecessorVersionId === source.id &&
          saved.currentStageId === stageId &&
          saved.learningItem.id === itemId
          ? saved
          : null;
      }
      await retireUnboundStage(tx, stageId, `review-copy:${source.id}`);
      return null;
    }).catch(() => null);
    if (recovered) return recovered;
    throw error;
  }
}

const COPY_OWNED_TABLES = [
  'teaching_package_reviews',
  'teaching_package_scene_regenerations',
  'teaching_package_scene_insertions',
  'teaching_package_scientific_issue_reports',
  'teaching_question_reviews',
  'teaching_package_agent_reviews',
  'teaching_package_agent_ops',
] as const;

/**
 * Remove one review copy: only its own rows. Throws `NOT_FOUND`, or `INVALID_TRANSITION`
 * when the version is not a copy or an append-only review event, an attempt or a Help
 * session names it. F4-review: `PACKAGE_REVIEW_IN_PROGRESS` while a review job runs on it.
 */
export async function removeReviewCopy(
  pool: ConnectableQueryable,
  command: { versionId: string; tenantId: string; now?: number },
): Promise<void> {
  assertTenant(command.tenantId);
  await nodePostgresTransaction(pool)(async (tx: Queryable) => {
    const { version: copy } = await lockStageThenVersion(tx, command);
    if (!copy) {
      throw new TeachingPackageError(
        'NOT_FOUND',
        `teaching package ${command.versionId} not found`,
      );
    }
    if (!isReviewCopyItem(copy.learningItem)) {
      throw new TeachingPackageError(
        'INVALID_TRANSITION',
        `version ${copy.id} is not a review copy; only a copy can be removed`,
      );
    }
    // GTP fix-plan V1.1 F4-review (optional item): never under a review job that is running on
    // the copy (a `running` row whose lease is live): its worker still writes to the copy's
    // rows. A queued row or a lapsed lease is the copy's own and leaves with it.
    const running = await tx.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM teaching_package_reviews
        WHERE version_id = $1 AND status = 'running'
          AND lease_until IS NOT NULL AND lease_until >= $2`,
      [copy.id, command.now ?? Date.now()],
    );
    if ((running.rows[0]?.n ?? 0) > 0) {
      throw new TeachingPackageError(
        'PACKAGE_REVIEW_IN_PROGRESS',
        'a review is running on this review copy; remove it after the review ends',
      );
    }
    // The tutor schema (`tutor_help_sessions`) may be absent: a missing table in a sub-select
    // fails the whole statement at parse time, so it is probed first and counted only if there.
    const helpTable = await tx.query<{ present: boolean }>(
      `SELECT to_regclass('tutor_help_sessions') IS NOT NULL AS present`,
    );
    const helpCount = helpTable.rows[0]?.present
      ? '(SELECT count(*)::int FROM tutor_help_sessions WHERE version_id = $1)'
      : '0';
    const blockers = await tx.query<{ events: number; attempts: number; help: number }>(
      `SELECT
         (SELECT count(*)::int FROM teaching_package_review_events
           WHERE version_id = $1 OR related_version_id = $1) AS events,
         (SELECT count(*)::int FROM teaching_package_generation_attempts
           WHERE version_id = $1) AS attempts,
         ${helpCount} AS help`,
      [copy.id],
    );
    const blocked = blockers.rows[0] ?? { events: 0, attempts: 0, help: 0 };
    if (blocked.events > 0 || blocked.attempts > 0 || blocked.help > 0) {
      throw new TeachingPackageError(
        'INVALID_TRANSITION',
        'this review copy has append-only history (review events, attempts or Help sessions) and cannot be removed',
        blocked,
      );
    }
    for (const table of COPY_OWNED_TABLES) {
      await tx.query(`DELETE FROM ${table} WHERE version_id = $1`, [copy.id]);
    }
    await tx.query('DELETE FROM teaching_package_versions WHERE id = $1', [copy.id]);
    await deleteStageRows(tx, copy.currentStageId);
  });
}
