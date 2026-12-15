import type { Queryable } from '@openmaic/storage/document/pg';

import {
  readComparisonCandidates,
  readVersion,
  stageBelongsToTenant,
  stageBelongsToVersionLesson,
  stageIsArchivedComparisonCandidate,
} from '@/lib/persistence/teaching-package';
import { getServerPersistenceProvider } from '@/lib/persistence/server-provider';
import { readStageMeta } from '@/lib/persistence/stage-meta';
import { hasClassroomMediaReference } from '@/lib/server/teaching-package/classroom-media-signature';
import {
  isComparisonRevision,
  readEditorGrants,
  type VerifiedEditorGrant,
} from '@/lib/server/teaching-package/editor-grant';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import { isReviewCopyItem } from '@/lib/server/teaching-package/review-copy-item';

export interface ComparisonPreviewSelector {
  stageId: string;
  revision: number;
}

export function parseComparisonPreview(value: unknown): ComparisonPreviewSelector {
  const { stageId, revision } = (value ?? {}) as Partial<ComparisonPreviewSelector>;
  if (
    typeof stageId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,200}$/.test(stageId) ||
    !isComparisonRevision(revision)
  ) {
    throw new TeachingPackageError(
      'INVALID_REQUEST',
      'a comparison preview needs a Stage and revision',
    );
  }
  return { stageId, revision };
}

/** One read proves the tenant, aggregate, version, Stage liveness and exact live revision. */
export async function matchesComparisonPreview(
  queryable: Queryable,
  tenantId: string,
  versionId: string,
  { stageId, revision }: ComparisonPreviewSelector,
): Promise<boolean> {
  const { rows } = await queryable.query<{ matches: boolean }>(
    `SELECT EXISTS(
       SELECT 1 FROM teaching_package_comparison_candidates c
       JOIN teaching_package_versions v
         ON v.id = c.version_id AND v.tenant_id = c.tenant_id
        AND v.learning_item_type = c.learning_item_type AND v.learning_item_id = c.learning_item_id
       JOIN stage_meta m ON m.stage_id = c.stage_id
       LEFT JOIN document_stage_revision r ON r.stage_id = c.stage_id
      WHERE c.tenant_id = $1 AND c.version_id = $2 AND c.stage_id = $3 AND c.revision = $4
        AND COALESCE(r.rev, 0) = c.revision AND m.owner_id = $5 AND m.deleted_at IS NULL
     ) AS matches`,
    [tenantId, versionId, stageId, revision, TEACHING_PACKAGE_STAGE_OWNER],
  );
  return rows[0]?.matches === true;
}

export async function requireComparisonPreview(
  tenantId: string,
  versionId: string,
  selector: ComparisonPreviewSelector,
): Promise<void> {
  const { pool } = await getServerPersistenceProvider(process.env.DATABASE_URL ?? '');
  if (!(await matchesComparisonPreview(pool, tenantId, versionId, selector))) {
    throw new TeachingPackageError(
      'STALE_STATE',
      'the comparison Stage or revision is no longer available',
    );
  }
}

export function editorGrantCoversStage(
  queryable: Queryable,
  grant: VerifiedEditorGrant,
): Promise<boolean> {
  if (grant.comparisonRevision === undefined) {
    return stageBelongsToTenant(queryable, grant.stageId, grant.tenantId);
  }
  return matchesComparisonPreview(queryable, grant.tenantId, grant.versionId, {
    stageId: grant.stageId,
    revision: grant.comparisonRevision,
  });
}

/** Raw document aliases leave archived previews to the governed persistence response. */
export async function isArchivedComparisonStage(stageId: string): Promise<boolean> {
  const connection = process.env.DATABASE_URL;
  if (!connection) return false;
  const { pool } = await getServerPersistenceProvider(connection);
  return stageIsArchivedComparisonCandidate(pool, stageId);
}

/** A boolean applies the exact preview boundary. Null leaves the ordinary gate in place. */
export async function comparisonStageRequestAllowed(
  headers: Headers,
  stageId: string,
): Promise<boolean | null> {
  const connection = process.env.DATABASE_URL;
  if (!connection) return null;
  const { pool } = await getServerPersistenceProvider(connection);
  const previews = readEditorGrants(headers).filter(
    (grant) => grant.stageId === stageId && grant.comparisonRevision !== undefined,
  );
  for (const grant of previews) {
    if (await editorGrantCoversStage(pool, grant)) return true;
  }
  if (previews.length > 0 || (await stageIsArchivedComparisonCandidate(pool, stageId)))
    return false;
  // Retained files may survive retirement if post-commit cleanup fails.
  const meta = await readStageMeta(pool, stageId);
  return meta?.ownerId === TEACHING_PACKAGE_STAGE_OWNER && meta.deletedAt ? false : null;
}

export async function stageReferencesMedia(
  pool: Queryable,
  sourceStageId: string,
  revision: number | undefined,
  mediaStageId: string,
  segments: readonly string[],
): Promise<boolean> {
  const { rows } = await pool.query<{ content: unknown }>(
    `SELECT jsonb_build_array(s.data->'whiteboard', s.data->'mediaTasks', (
         SELECT jsonb_agg(jsonb_build_array(d.data->'content', d.data->'actions'))
           FROM document_scenes d WHERE d.stage_id = s.id
       )) AS content
       FROM document_stages s
       JOIN stage_meta m ON m.stage_id = s.id AND m.deleted_at IS NULL
       LEFT JOIN document_stage_revision r ON r.stage_id = s.id
      WHERE s.id = $1 AND ($2::bigint IS NULL OR COALESCE(r.rev, 0) = $2)`,
    [sourceStageId, revision ?? null],
  );
  return hasClassroomMediaReference(rows[0]?.content, mediaStageId, segments);
}

type MediaAccess = 'ordinary' | 'preview' | 'review-copy' | 'refused';

/** Compare grants cover only files referenced by their exact Stage revision. */
export async function comparisonMediaAccess(
  headers: Headers,
  stageId: string,
  segments: readonly string[],
  ordinaryAccess: boolean,
): Promise<MediaAccess> {
  const connection = process.env.DATABASE_URL;
  if (!connection) return 'ordinary';
  const { pool } = await getServerPersistenceProvider(connection);
  const archived = await stageIsArchivedComparisonCandidate(pool, stageId);
  const grants = readEditorGrants(headers);
  let namedComparison = false;
  for (const grant of grants) {
    const revision = grant.comparisonRevision;
    if (revision === undefined) continue;
    namedComparison ||= grant.stageId === stageId;
    if (!(await editorGrantCoversStage(pool, grant))) continue;
    if (grant.stageId !== stageId) {
      const sameLesson = await stageBelongsToVersionLesson(
        pool,
        stageId,
        grant.versionId,
        grant.tenantId,
      );
      if (!sameLesson) {
        if (!archived) continue;
        const version = await readVersion(pool, grant.versionId, { tenantId: grant.tenantId });
        if (
          !version ||
          !(await readComparisonCandidates(pool, version)).some(
            (candidate) => candidate.stageId === stageId,
          )
        )
          continue;
      }
    }
    if (await stageReferencesMedia(pool, grant.stageId, revision, stageId, segments))
      return 'preview';
  }
  if (namedComparison) return 'refused';
  if (archived) {
    // An isolated draft review copy already carries its exact predecessor and
    // uses the existing access cookie (or the deployment's open media gate).
    if (ordinaryAccess) {
      for (const grant of grants) {
        if (
          grant.comparisonRevision !== undefined ||
          grant.purpose === 'learner' ||
          grant.stageId === stageId
        )
          continue;
        const copy = await readVersion(pool, grant.versionId, { tenantId: grant.tenantId });
        if (
          !copy?.predecessorVersionId ||
          copy.currentStageId !== grant.stageId ||
          !isReviewCopyItem(copy.learningItem)
        )
          continue;
        const origin = await readVersion(pool, copy.predecessorVersionId, {
          tenantId: grant.tenantId,
        });
        if (!origin) continue;
        const candidates = await readComparisonCandidates(pool, origin);
        if (
          candidates.some(
            (candidate) => candidate.versionId === origin.id && candidate.stageId === stageId,
          ) &&
          (await stageReferencesMedia(pool, copy.currentStageId, undefined, stageId, segments))
        )
          return 'review-copy';
      }
    }
    return 'refused';
  }
  const meta = await readStageMeta(pool, stageId);
  return meta?.ownerId === TEACHING_PACKAGE_STAGE_OWNER && meta.deletedAt ? 'refused' : 'ordinary';
}
