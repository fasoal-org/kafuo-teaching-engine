import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import type { Queryable } from '@openmaic/storage/document/pg';
import { z } from 'zod';
import { WriterLimit } from '../../teaching-model/whiteboard-dispatch';
import { TeachingPackageError } from '../errors';

// One balance for the generation, including its planning and speech. Recovery
// transfers the row atomically, so neither reclaim nor resume grants new money.
const part = 'generation-budget:v1';
const lifetime = 45 * 60_000;
const finalization = 120_000;
const ceiling = 5_000_000;
const micros = z.int().nonnegative();
const state = z.strictObject({
  start: z.int().positive(),
  lastChange: z.int().positive(),
  calls: z.array(
    z.strictObject({
      id: z.string().uuid(),
      kind: z.enum(['model', 'speech', 'media', 'search']),
      reserved: micros.positive(),
      charged: micros.optional(),
    }),
  ),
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
    if (!row || digest(previous, tenant, row.payload) !== row.checksum)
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

async function change(job: Job, update: (book: Balance, now: number) => void) {
  // A single conditional write works even on a shared connection. A losing
  // reservation must re-read the winner's balance before it may dispatch.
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
    if (!row.payload || digest(job.id, job.tenant, row.payload) !== row.checksum)
      throw new WriterLimit('WB_WRITER_COST');
    let book: Balance;
    try {
      book = state.parse(JSON.parse(row.payload));
    } catch {
      throw new WriterLimit('WB_WRITER_COST');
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

export type Work = {
  kind: Balance['calls'][number]['kind'];
  bound: number | null;
  timeoutMs: number;
  remainingMs?: number;
  remainingMicros?: number;
};
export async function reserveBoardWork(work: Work) {
  const job = current.getStore();
  if (!job) return;
  const id = randomUUID();
  const { kind, bound, timeoutMs, remainingMs = 0, remainingMicros = 0 } = work;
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
      now - book.start + timeoutMs + remainingMs + finalization > lifetime
    )
      throw new WriterLimit('WB_WRITER_TIME');
    const held = book.calls.reduce((sum, c) => sum + (c.charged ?? c.reserved), 0);
    if (
      !bound ||
      !Number.isSafeInteger(bound) ||
      bound < 0 ||
      !Number.isSafeInteger(remainingMicros) ||
      remainingMicros < 0 ||
      book.calls.some((c) => c.charged !== undefined && c.charged > c.reserved) ||
      held + bound + remainingMicros > ceiling
    )
      throw new WriterLimit('WB_WRITER_COST');
    book.calls.push({ id, kind, reserved: bound });
  });
  const ready = () => {
    const now = job.clock();
    if (!Number.isSafeInteger(now) || now < reservedAt || now > latest)
      throw new WriterLimit('WB_WRITER_TIME');
  };
  ready();
  // Missing usage (including a lost response) leaves the entire bound held.
  const settle = async (charged: number | null) => {
    if (charged === null || !Number.isSafeInteger(charged) || charged < 0) return;
    await change(job, (book) => {
      const call = book.calls.find((c) => c.id === id);
      if (!call || call.charged !== undefined) throw new WriterLimit('WB_WRITER_COST');
      call.charged = charged;
    });
    if (charged > bound!) throw new WriterLimit('WB_WRITER_COST');
  };
  return Object.assign(settle, { ready });
}
