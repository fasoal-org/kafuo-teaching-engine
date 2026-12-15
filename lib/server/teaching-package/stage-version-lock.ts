import type { Queryable } from '@openmaic/storage/document/pg';
import { readVersion, readVersionForUpdate } from '@/lib/persistence/teaching-package';
import { TeachingPackageError } from './errors';

/**
 * Writers of both rows must lock the stage before the version, just like
 * evidence and scene writes. Resolve the pointer after any item-lock wait.
 * Report liveness separately so status refusals keep their normal precedence.
 */
export async function lockStageThenVersion(
  tx: Queryable,
  { versionId, tenantId }: { versionId: string; tenantId: string },
) {
  const observed = await readVersion(tx, versionId, { tenantId });
  if (!observed) return { version: null, live: false };
  const stage = await tx.query<{ deleted_at: unknown }>(
    'SELECT deleted_at FROM stage_meta WHERE stage_id = $1 FOR UPDATE',
    [observed.currentStageId],
  );
  const version = await readVersionForUpdate(tx, versionId, { tenantId });
  if (version && version.currentStageId !== observed.currentStageId) {
    throw new TeachingPackageError('STALE_STATE', 'the version stage changed during locking');
  }
  return { version, live: stage.rows[0]?.deleted_at === null };
}
