import type { Queryable } from '@openmaic/storage/document/pg';
import { expect } from 'vitest';

import type { TeachingModelAttemptRow } from '@/lib/persistence/teaching-model-attempts';

export type WhiteboardLedgerRow = Pick<
  TeachingModelAttemptRow,
  | 'id'
  | 'tenant_id'
  | 'generation_attempt_id'
  | 'generation_run'
  | 'version_id'
  | 'capability'
  | 'stage'
  | 'scene_id'
  | 'scene_regeneration_id'
  | 'scene_insertion_id'
  | 'accounting_status'
  | 'outcome'
>;

export async function readWhiteboardLedger(queryable: Queryable): Promise<WhiteboardLedgerRow[]> {
  const { rows } = await queryable.query<WhiteboardLedgerRow>(`
    SELECT id, tenant_id, generation_attempt_id, generation_run, version_id, capability,
           stage, scene_id, scene_regeneration_id, scene_insertion_id, accounting_status, outcome
      FROM teaching_model_attempts
     ORDER BY started_at, attempt_index, id`);
  return rows;
}

/** The database belongs to one fixture and every row must name its owning attempt. */
export async function requireWhiteboardLedger(
  queryable: Queryable,
  scope: { tenantId: string; attemptId: string },
  testName?: string,
): Promise<WhiteboardLedgerRow[]> {
  const rows = await readWhiteboardLedger(queryable);
  const slideRows = rows.filter(({ stage }) => stage === 'scene-content:slide');
  if (slideRows.length > 0) {
    throw new Error(
      `WB-EF01 unexpected scene-content:slide ledger row: ${slideRows.map(({ id }) => id).join(', ')}`,
    );
  }
  for (const row of rows) {
    expect(row).toMatchObject({
      tenant_id: scope.tenantId,
      generation_attempt_id: scope.attemptId,
      accounting_status: 'complete',
    });
  }
  if (testName && process.env.WBTM_EF01_TRACE === '1') {
    process.stdout.write('WB-EF01 ' + JSON.stringify({ testName, rows }) + '\n');
  }
  return rows;
}
