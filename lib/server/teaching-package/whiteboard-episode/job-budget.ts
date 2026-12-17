import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import type { Queryable } from '@openmaic/storage/document/pg';
import { z } from 'zod';
import { WriterLimit } from '../../teaching-model/whiteboard-dispatch';
import { TeachingPackageError } from '../errors';

// The generation clock includes planning, speech and worker handoffs.
// Cost comparison is independent and comes from packageCostReport.
const part = 'generation-budget:v1';
const lifetime = 45 * 60_000;
const finalization = 120_000;
const state = z.strictObject({
  start: z.int().positive(),
  lastChange: z.int().positive(),
  calls: z.array(z.enum(['model', 'speech', 'media', 'search'])),
});
type Balance = z.infer<typeof state>;
type Job = { db: Queryable; tenant: string; id: string; claim: string; clock: () => number };
const globals = globalThis as typeof globalThis & { __openmaicBoardJob?: AsyncLocalStorage<Job> };
const current = (globals.__openmaicBoardJob ??= new AsyncLocalStorage<Job>());
const digest = (id: string, tenant: string, payload: string) =>
  createHash('sha256')
    .update(JSON.stringify([id, tenant, part, payload]))
    .digest('hex');
export async function seedBoardBudget(
  db: Queryable,
  id: string,
  tenant: string,
  now: number,
  previous?: string,
) {
  if (previous) {
    // transferRecovery already checked tenant, aggregate, version and request digest
    // and moved all retained parts within the admission transaction.
    const { rows } = await db.query<{ checksum: string; payload: string }>(
      'SELECT checksum,payload FROM teaching_whiteboard_recovery WHERE attempt_id=$1 AND part=$2 FOR UPDATE',
      [id, part],
    );
    const row = rows[0];
    if (!row) return; // Older jobs derive their original start at first dispatch.
    if (digest(previous, tenant, row.payload) !== row.checksum)
      throw new TeachingPackageError('INVALID_REQUEST', 'Whiteboard budget unavailable for resume');
    await db.query(
      'UPDATE teaching_whiteboard_recovery SET checksum=$3 WHERE attempt_id=$1 AND part=$2',
      [id, part, digest(id, tenant, row.payload)],
    );
    return;
  }
  const payload = JSON.stringify({ start: now, lastChange: now, calls: [] });
  await db.query(
    `INSERT INTO teaching_whiteboard_recovery(attempt_id,part,scope_hash,payload,checksum,expires_at)
 VALUES ($1,$2,$2,$3,$4,$5)`,
    [id, part, payload, digest(id, tenant, payload), now + 7 * 86400_000],
  );
}
export function withBoardJob<T>(job: Job, run: () => Promise<T>) {
  return current.run(job, run);
}
export function boardJobActive() {
  return !!current.getStore();
}

// Old checkpoints predate the clock. Reuse the original admission time, never
// the latest claim or the time at which a saved lesson was reopened.
async function seedLegacyClock(job: Job) {
  const { rows } = await job.db.query<{ created_at: number }>(
    `
 WITH RECURSIVE lineage AS (
   SELECT id,learning_item_id,learning_item_type,version_id,request_digest,kind,created_at,input_snapshot->>'resumeFailedAttemptId' AS parent
   FROM teaching_package_generation_attempts WHERE id=$1 AND tenant_id=$2
   UNION
   SELECT a.id,a.learning_item_id,a.learning_item_type,a.version_id,a.request_digest,a.kind,a.created_at,a.input_snapshot->>'resumeFailedAttemptId'
   FROM teaching_package_generation_attempts a JOIN lineage l ON a.id=l.parent
   WHERE a.tenant_id=$2 AND a.request_digest=l.request_digest AND a.kind=l.kind AND a.status='failed'
     AND a.learning_item_id=l.learning_item_id AND a.learning_item_type=l.learning_item_type
     AND a.version_id IS NOT DISTINCT FROM l.version_id)
 SELECT created_at FROM lineage WHERE parent IS NULL`,
    [job.id, job.tenant],
  );
  const start = Number(rows[0]?.created_at);
  if (!Number.isSafeInteger(start) || start <= 0)
    throw new TeachingPackageError('STALE_STATE', 'Missing whiteboard job origin');
  const payload = JSON.stringify({ start, lastChange: start, calls: [] });
  await job.db.query(
    `INSERT INTO teaching_whiteboard_recovery(attempt_id,part,scope_hash,payload,checksum,expires_at)
  SELECT id,$3,$3,$4,$5,$6 FROM teaching_package_generation_attempts
  WHERE id=$1 AND status='running' AND run_claim_id=$2 FOR UPDATE
  ON CONFLICT(attempt_id,part) DO NOTHING`,
    [
      job.id,
      job.claim,
      part,
      payload,
      digest(job.id, job.tenant, payload),
      job.clock() + 7 * 86400_000,
    ],
  );
}

async function change(job: Job, update: (book: Balance, now: number) => void) {
  // A single conditional write works even on a shared connection. A losing
  // reservation must re-read the winner's clock before it may dispatch.
  for (let retry = 0; retry < 64; retry++) {
    const result = await job.db.query<{ payload: string; checksum: string }>(
      `SELECT r.payload,r.checksum FROM teaching_package_generation_attempts a
       LEFT JOIN teaching_whiteboard_recovery r ON a.id=r.attempt_id AND r.part=$2 AND r.scope_hash=$2
       WHERE a.id=$1 AND a.tenant_id=$3 AND a.run_claim_id=$4 AND a.status='running'`,
      [job.id, part, job.tenant, job.claim],
    );
    const row = result.rows[0];
    if (!row)
      throw new TeachingPackageError('STALE_STATE', 'Whiteboard generation ownership changed');
    if (row.payload === null && retry === 0) {
      await seedLegacyClock(job);
      continue;
    }
    if (!row.payload || digest(job.id, job.tenant, row.payload) !== row.checksum)
      throw new TeachingPackageError('STALE_STATE', 'Whiteboard job history unavailable');
    let book: Balance;
    try {
      book = state.parse(JSON.parse(row.payload));
    } catch {
      throw new TeachingPackageError('STALE_STATE', 'Whiteboard job history malformed');
    }
    const now = job.clock();
    if (!Number.isSafeInteger(now) || now < book.lastChange || book.lastChange < book.start)
      throw new WriterLimit('WB_WRITER_TIME');
    update(book, now);
    book.lastChange = now;
    const payload = JSON.stringify(book);
    const saved = await job.db.query<{ updated: boolean }>(
      `
      WITH active AS (SELECT id FROM teaching_package_generation_attempts
      WHERE id=$1 AND status='running' AND run_claim_id=$2 FOR UPDATE),
      changed AS (UPDATE teaching_whiteboard_recovery r SET payload=$4,checksum=$5
      FROM active WHERE r.attempt_id=active.id AND part=$3 AND scope_hash=$3 AND checksum=$6
      RETURNING attempt_id)
      SELECT EXISTS(SELECT 1 FROM changed) AS updated FROM active`,
      [job.id, job.claim, part, payload, digest(job.id, job.tenant, payload), row.checksum],
    );
    if (!saved.rows.length)
      throw new TeachingPackageError('STALE_STATE', 'Whiteboard generation ownership changed');
    if (saved.rows[0]?.updated) return;
  }
  throw new TeachingPackageError('STALE_STATE', 'Whiteboard admission contention');
}

type Work = { kind: Balance['calls'][number]; timeoutMs: number; remainingMs?: number };
export async function reserveBoardWork(work: Work) {
  const job = current.getStore();
  if (!job) return;
  const { kind, timeoutMs, remainingMs = 0 } = work;
  let latest = 0;
  let reservedAt = 0;
  await change(job, (book, now) => {
    latest = book.start + lifetime - timeoutMs - remainingMs - finalization;
    reservedAt = now;
    if (
      !Number.isSafeInteger(timeoutMs) ||
      timeoutMs <= 0 ||
      !Number.isSafeInteger(remainingMs) ||
      remainingMs < 0 ||
      now > latest
    )
      throw new WriterLimit('WB_WRITER_TIME');
    book.calls.push(kind);
  });
  const ready = () => {
    const now = job.clock();
    if (!Number.isSafeInteger(now) || now < reservedAt || now > latest)
      throw new WriterLimit('WB_WRITER_TIME');
  };
  ready();
  const confirm = async () => {
    const owner = await job.db.query(
      "SELECT id FROM teaching_package_generation_attempts WHERE tenant_id=$1 AND id=$2 AND run_claim_id=$3 AND status='running'",
      [job.tenant, job.id, job.claim],
    );
    if (!owner.rows.length)
      throw new TeachingPackageError('STALE_STATE', 'Whiteboard generation ownership changed');
    ready();
  };
  return { ready, confirm };
}

const modelGlobals = globalThis as typeof globalThis & {
  __openmaicBoardModel?: AsyncLocalStorage<{ ready: () => void }>;
};
const modelWindow = (modelGlobals.__openmaicBoardModel ??= new AsyncLocalStorage<{
  ready: () => void;
}>());
export function withBoardModel<T>(window: { ready: () => void } | undefined, call: () => T) {
  if (!window) return call();
  window.ready();
  return modelWindow.run(window, call);
}
export async function directBoardWindow() {
  if (!current.getStore()) return;
  const outer = modelWindow.getStore();
  if (outer) {
    outer.ready();
    return;
  }
  const timeoutMs = 120_000;
  await reserveBoardWork({ kind: 'model', timeoutMs });
  return AbortSignal.timeout(timeoutMs);
}
