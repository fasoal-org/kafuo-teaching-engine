import type { Queryable } from '@openmaic/storage/document/pg';
import { TEACHING_PACKAGE_STAGE_OWNER } from './owner';

/**
 * Called under the item's advisory lock in a NEW transaction. The stage lock
 * fences new references. Only an exact, live reservation made by this producer
 * can be discarded. A caller must wait for COMMIT before unlinking any files.
 */
export async function retireUnboundStage(tx: Queryable, stageId: string, producer: string) {
  const stage = await tx.query(
    `SELECT stage_id FROM stage_meta WHERE stage_id = $1 AND owner_id = $2
       AND deleted_at IS NULL FOR UPDATE`,
    [stageId, TEACHING_PACKAGE_STAGE_OWNER],
  );
  if (!stage.rows.length) return false;
  const retired = await tx.query(
    `UPDATE stage_meta SET deleted_at = CURRENT_TIMESTAMP
       WHERE stage_id = $1
         AND EXISTS (SELECT 1 FROM document_outlines
                     WHERE stage_id = $1 AND data->>'producerRef' = $2)
         AND NOT EXISTS (SELECT 1 FROM teaching_package_versions WHERE current_stage_id = $1)
         AND NOT EXISTS (SELECT 1 FROM teaching_package_generation_attempts
                         WHERE stage_id = $1 OR produced_stage_id = $1)
         AND NOT EXISTS (SELECT 1 FROM teaching_package_comparison_candidates WHERE stage_id = $1)
         AND NOT EXISTS (SELECT 1 FROM teaching_package_generation_checkpoints
                         WHERE reserved_stage_id = $1)
       RETURNING stage_id`,
    [stageId, producer],
  );
  return retired.rows.length === 1;
}
