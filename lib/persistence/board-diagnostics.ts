/**
 * Lecture board diagnostics that survive a failed generation attempt (owner, 7 Dec 2026:
 * math 214 failed at the package save and every board finding of the run was lost).
 *
 * One row per screened scene that has evidence: what the g5.v16 board guard and the board
 * validators corrected, removed or flagged, element by element (`SceneBoardEvidence`).
 * Written right after the validation screen runs for the scene, on its own statement,
 * OUTSIDE the package save: a run that fails later keeps its rows. The write is
 * best-effort (`recordBoardDiagnosticsSafely` never throws), so losing evidence can never
 * fail a generation. The table is optional too: the server bootstrap creates it through
 * `ensureBoardDiagnosticsSchemaSafely`, which never throws, so shared persistence starts
 * (and its pool stays open) without it.
 *
 * Standalone table: no foreign key (an attempt row may be released while its diagnostics
 * are still read), tenant-scoped, append-only by use. Reviewer and engineer facing only:
 * no learner route reads it. Every stored value is a plain JSON value.
 */
import { randomUUID } from 'node:crypto';

import type { Queryable } from '@openmaic/storage/document/pg';

import { createLogger } from '@/lib/logger';
import { jsonSafe } from '@/lib/server/teaching-package/visual-validation/json-safe';

const log = createLogger('BoardDiagnostics');

export const BOARD_DIAGNOSTIC_OPERATIONS = [
  'generation',
  'scene_regeneration',
  'scene_insertion',
] as const;
export type BoardDiagnosticOperation = (typeof BOARD_DIAGNOSTIC_OPERATIONS)[number];

export const BOARD_DIAGNOSTICS_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS teaching_package_board_diagnostics (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) > 0),
  operation TEXT NOT NULL CHECK (operation IN ('generation','scene_regeneration','scene_insertion')),
  attempt_id TEXT,
  operation_id TEXT,
  learning_item_type TEXT,
  learning_item_id TEXT,
  stage_id TEXT,
  outline_id TEXT,
  scene_id TEXT,
  scene_order INTEGER,
  scene_title TEXT,
  outcome TEXT NOT NULL,
  codes JSONB NOT NULL DEFAULT '[]'::jsonb,
  record JSONB NOT NULL,
  created_at DOUBLE PRECISION NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS tpbd_tenant_attempt_idx
  ON teaching_package_board_diagnostics (tenant_id, attempt_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS tpbd_tenant_stage_scene_idx
  ON teaching_package_board_diagnostics (tenant_id, stage_id, scene_id, created_at)`,
] as const;

export async function ensureBoardDiagnosticsSchema(queryable: Queryable): Promise<void> {
  for (const statement of BOARD_DIAGNOSTICS_SCHEMA) await queryable.query(statement);
}

/**
 * All a log line may say about a failure here: the five-character SQLSTATE the database
 * gave (`code=42501`), else the error's class (`error=TypeError`). Never the message: a
 * database message can echo the statement's values, and the values of this table are
 * stored authoring evidence. Bounded, and it never throws (it runs inside a `catch`).
 */
function failureLabel(error: unknown): string {
  try {
    const code = (error as { code?: unknown } | null | undefined)?.code;
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return `code=${code}`;
    const name = (error as { constructor?: { name?: unknown } } | null | undefined)?.constructor
      ?.name;
    const safe = typeof name === 'string' ? name.replace(/[^A-Za-z0-9_]/g, '').slice(0, 40) : '';
    if (safe) return `error=${safe}`;
  } catch {
    // An error that cannot be read still gets a fixed label.
  }
  return 'error=unknown';
}

/** A scene or outline id as a log line may carry it: id characters only, bounded. */
const logId = (value: unknown): string =>
  (typeof value === 'string' ? value.replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 80) : '') || '?';

/**
 * {@link ensureBoardDiagnosticsSchema} that never throws. The diagnostics table is optional:
 * when it cannot be created the failure is logged (a fixed code and {@link failureLabel}
 * only) and the caller goes on, so it can never fail or close shared persistence. Returns
 * whether the schema is in place; without it every later write is skipped the same way by
 * {@link recordBoardDiagnosticsSafely}.
 */
export async function ensureBoardDiagnosticsSchemaSafely(queryable: Queryable): Promise<boolean> {
  try {
    await ensureBoardDiagnosticsSchema(queryable);
    return true;
  } catch (error) {
    log.warn(`BOARD_DIAGNOSTICS_SCHEMA_UNAVAILABLE ${failureLabel(error)}`);
    return false;
  }
}

export interface BoardDiagnosticInput {
  tenantId: string;
  operation: BoardDiagnosticOperation;
  /** The generation attempt (`teaching_package_generation_attempts.id`), when there is one. */
  attemptId?: string | null;
  /** The scene regeneration / insertion id, when the caller has one. */
  operationId?: string | null;
  learningItemType?: string | null;
  learningItemId?: string | null;
  stageId?: string | null;
  outlineId?: string | null;
  sceneId?: string | null;
  sceneOrder?: number | null;
  sceneTitle?: string | null;
  outcome: string;
  codes: readonly string[];
  /** The evidence entries; stored JSON-safe whatever they hold. */
  evidence: readonly unknown[];
}

export interface BoardDiagnosticRow {
  id: string;
  tenantId: string;
  operation: BoardDiagnosticOperation;
  attemptId: string | null;
  operationId: string | null;
  learningItemType: string | null;
  learningItemId: string | null;
  stageId: string | null;
  outlineId: string | null;
  sceneId: string | null;
  sceneOrder: number | null;
  sceneTitle: string | null;
  outcome: string;
  codes: string[];
  record: { evidence: unknown[] };
  createdAt: number;
}

const text = (value: unknown, limit = 200): string | null =>
  typeof value === 'string' && value.length > 0
    ? (jsonSafe(value.slice(0, limit)) as string)
    : null;

/** Insert one scene's board diagnostics. Throws on a database error (see the safe variant). */
export async function recordBoardDiagnostics(
  queryable: Queryable,
  input: BoardDiagnosticInput,
  now: () => number = () => Date.now() / 1000,
): Promise<string> {
  if (!input.tenantId) throw new Error('board diagnostics need a tenant');
  const id = `tpbd-${randomUUID()}`;
  const order =
    typeof input.sceneOrder === 'number' && Number.isInteger(input.sceneOrder)
      ? input.sceneOrder
      : null;
  await queryable.query(
    `INSERT INTO teaching_package_board_diagnostics (
       id, tenant_id, operation, attempt_id, operation_id, learning_item_type,
       learning_item_id, stage_id, outline_id, scene_id, scene_order, scene_title,
       outcome, codes, record, created_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15::jsonb,$16)`,
    [
      id,
      input.tenantId,
      input.operation,
      text(input.attemptId),
      text(input.operationId),
      text(input.learningItemType),
      text(input.learningItemId),
      text(input.stageId),
      text(input.outlineId),
      text(input.sceneId),
      order,
      text(input.sceneTitle, 300),
      text(input.outcome, 40) ?? 'unknown',
      JSON.stringify(jsonSafe([...input.codes].map(String))),
      JSON.stringify({ evidence: jsonSafe([...input.evidence]) }),
      now(),
    ],
  );
  return id;
}

/**
 * {@link recordBoardDiagnostics} that never throws: a failure to keep evidence is logged
 * (the scene or outline id and {@link failureLabel} only: never the error's message, never
 * a value, never board text) and the caller goes on.
 */
export async function recordBoardDiagnosticsSafely(
  queryable: () => Promise<Queryable> | Queryable,
  inputs: readonly BoardDiagnosticInput[],
): Promise<number> {
  let written = 0;
  for (const input of inputs) {
    try {
      await recordBoardDiagnostics(await queryable(), input);
      written += 1;
    } catch (error) {
      const scene = logId(input.sceneId ?? input.outlineId);
      log.warn(`BOARD_DIAGNOSTICS_NOT_RECORDED scene=${scene} ${failureLabel(error)}`);
    }
  }
  return written;
}

interface RawRow extends Record<string, unknown> {
  id: string;
  tenant_id: string;
  operation: string;
  attempt_id: string | null;
  operation_id: string | null;
  learning_item_type: string | null;
  learning_item_id: string | null;
  stage_id: string | null;
  outline_id: string | null;
  scene_id: string | null;
  scene_order: number | string | null;
  scene_title: string | null;
  outcome: string;
  codes: unknown;
  record: unknown;
  created_at: number | string;
}

const parsed = (value: unknown): unknown => (typeof value === 'string' ? JSON.parse(value) : value);

/** The diagnostics of one attempt (tenant-scoped), oldest first. */
export async function listBoardDiagnostics(
  queryable: Queryable,
  scope: { tenantId: string; attemptId: string },
): Promise<BoardDiagnosticRow[]> {
  const result = await queryable.query<RawRow>(
    `SELECT * FROM teaching_package_board_diagnostics
      WHERE tenant_id = $1 AND attempt_id = $2
      ORDER BY created_at, id`,
    [scope.tenantId, scope.attemptId],
  );
  return result.rows.map((row) => ({
    id: row.id,
    tenantId: row.tenant_id,
    operation: row.operation as BoardDiagnosticOperation,
    attemptId: row.attempt_id,
    operationId: row.operation_id,
    learningItemType: row.learning_item_type,
    learningItemId: row.learning_item_id,
    stageId: row.stage_id,
    outlineId: row.outline_id,
    sceneId: row.scene_id,
    sceneOrder: row.scene_order === null ? null : Number(row.scene_order),
    sceneTitle: row.scene_title,
    outcome: row.outcome,
    codes: (parsed(row.codes) as string[]) ?? [],
    record: (parsed(row.record) as { evidence: unknown[] }) ?? { evidence: [] },
    createdAt: Number(row.created_at),
  }));
}
