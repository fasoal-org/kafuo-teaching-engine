import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import type { Queryable } from '@openmaic/storage/document/pg';
import { z } from 'zod';
import { WHITEBOARD_TIMEOUTS } from '../../teaching-model/whiteboard-timeouts';
import { WriterLimit } from '../../teaching-model/whiteboard-dispatch';
import { TeachingPackageError } from '../errors';

// Each window includes planning, speech and worker handoffs. Only a confirmed
// manual correction can start a new one, preserving all earlier reservations.
// Cost comparison is independent and comes from packageCostReport.
const part = 'generation-budget:v1';
const lifetime = 45 * 60_000;
const finalization = 120_000;
const retention = 7 * 86400_000;
const state = z.strictObject({
  start: z.int().positive(),
  lastChange: z.int().positive(),
  calls: z.array(z.enum(['model', 'speech', 'media', 'search'])),
  previousWindows: z
    .array(
      z.strictObject({
        start: z.int().positive(),
        lastChange: z.int().positive(),
        calls: z.int().nonnegative(),
        resumedRevision: z.int().nonnegative(),
      }),
    )
    .optional(),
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
    [id, part, payload, digest(id, tenant, payload), now + retention],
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
async function jobOrigin(job: Pick<Job, 'db' | 'id' | 'tenant'>) {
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
  return start;
}

async function seedLegacyClock(job: Job) {
  const start = await jobOrigin(job);
  if (start + retention <= job.clock()) throw new WriterLimit('WB_WRITER_TIME');
  const payload = JSON.stringify({ start, lastChange: start, calls: [] });
  await job.db.query(
    `INSERT INTO teaching_whiteboard_recovery(attempt_id,part,scope_hash,payload,checksum,expires_at)
  SELECT id,$3,$3,$4,$5,$6 FROM teaching_package_generation_attempts
  WHERE id=$1 AND status='running' AND run_claim_id=$2 FOR UPDATE
  ON CONFLICT(attempt_id,part) DO NOTHING`,
    [job.id, job.claim, part, payload, digest(job.id, job.tenant, payload), start + retention],
  );
}

function readBalance(job: Pick<Job, 'id' | 'tenant'>, row: { payload: string; checksum: string }) {
  if (!row.payload || digest(job.id, job.tenant, row.payload) !== row.checksum)
    throw new TeachingPackageError('STALE_STATE', 'Whiteboard job history unavailable');
  let book: Balance;
  try {
    book = state.parse(JSON.parse(row.payload));
  } catch {
    throw new TeachingPackageError('STALE_STATE', 'Whiteboard job history malformed');
  }
  return book;
}

function validClock(book: Balance, now: number) {
  return Number.isSafeInteger(now) && now >= book.lastChange && book.lastChange >= book.start;
}

/** Called only inside the successful staff resume transaction, after the revision CAS. */
export async function renewBoardWindow(
  db: Queryable,
  id: string,
  tenant: string,
  revision: number,
  now: number,
) {
  // The public snapshot deliberately strips evaluationSpend. Verify the private
  // pin and the exact queued revision under the attempt and checkpoint locks.
  const owner = await db.query<{ isolated: boolean }>(
    `SELECT a.input_snapshot ? 'evaluationSpend' AS isolated
     FROM teaching_package_generation_attempts a JOIN teaching_package_generation_checkpoints c
       ON c.attempt_id=a.id AND c.tenant_id=a.tenant_id
     WHERE a.id=$1 AND a.tenant_id=$2 AND a.status='queued' AND a.run_claim_id IS NULL
       AND a.last_resumed_at=$3 AND c.state='resumed' AND c.resumed_revision=$4 AND c.resumed_at=$3`,
    [id, tenant, now, revision],
  );
  if (!owner.rows.length)
    throw new TeachingPackageError('STALE_STATE', 'Whiteboard resume ownership changed');
  if (owner.rows[0]!.isolated) return;
  const result = await db.query<{
    payload: string;
    checksum: string;
    scope_hash: string;
    expires_at: string;
  }>(
    'SELECT payload,checksum,scope_hash,expires_at FROM teaching_whiteboard_recovery WHERE attempt_id=$1 AND part=$2 FOR UPDATE',
    [id, part],
  );
  const row = result.rows[0];
  let book: Balance;
  if (row) {
    if (row.scope_hash !== part || Number(row.expires_at) <= now)
      throw new TeachingPackageError('STALE_STATE', 'Whiteboard resume history expired or invalid');
    book = readBalance({ id, tenant }, row);
    if (!validClock(book, now))
      throw new TeachingPackageError('STALE_STATE', 'Whiteboard resume clock moved backwards');
  } else {
    // A paused job may predate the ledger. Anchor its TTL to the original admission.
    const start = await jobOrigin({ db, id, tenant });
    if (start > now || start + retention <= now)
      throw new TeachingPackageError('STALE_STATE', 'Whiteboard resume history expired or invalid');
    await seedBoardBudget(db, id, tenant, start);
    book = { start, lastChange: start, calls: [] };
  }
  const previous = (book.previousWindows ??= []);
  const calls = book.calls.length - previous.reduce((count, w) => count + w.calls, 0);
  if (calls < 0)
    throw new TeachingPackageError('STALE_STATE', 'Whiteboard resume history malformed');
  previous.push({
    start: book.start,
    lastChange: book.lastChange,
    calls,
    resumedRevision: revision,
  });
  const payload = JSON.stringify({ ...book, start: now, lastChange: now });
  // A sweep must not erase an active clock. Only this validated, content-free
  // budget row can outlive the original TTL, and only through the granted window.
  const saved = await db.query(
    `UPDATE teaching_whiteboard_recovery SET payload=$3,checksum=$4,expires_at=GREATEST(expires_at,$6)
     WHERE attempt_id=$1 AND part=$2 AND scope_hash=$2 AND expires_at>$5 RETURNING part`,
    [id, part, payload, digest(id, tenant, payload), now, now + lifetime],
  );
  if (!saved.rows.length)
    throw new TeachingPackageError('STALE_STATE', 'Whiteboard resume history unavailable');
}

// A plan can be saved later than its clock. Never advertise recovery beyond
// the point at which a confirmed manual resume could renew that clock.
export async function boardHistoryExpiry(db: Queryable, id: string) {
  const { rows } = await db.query<{ tenant_id: string; expires_at: string | null }>(
    `SELECT a.tenant_id,r.expires_at FROM teaching_package_generation_attempts a
     LEFT JOIN teaching_whiteboard_recovery r ON r.attempt_id=a.id AND r.part=$2
     WHERE a.id=$1`,
    [id, part],
  );
  const row = rows[0];
  if (!row) return 0;
  return row.expires_at === null
    ? (await jobOrigin({ db, id, tenant: row.tenant_id })) + retention
    : Number(row.expires_at);
}

async function ownedBalanceRow(job: Job) {
  const result = await job.db.query<{ payload: string; checksum: string }>(
    `SELECT r.payload,r.checksum FROM teaching_package_generation_attempts a
       LEFT JOIN teaching_whiteboard_recovery r ON a.id=r.attempt_id AND r.part=$2 AND r.scope_hash=$2
       WHERE a.id=$1 AND a.tenant_id=$3 AND a.run_claim_id=$4 AND a.status='running'`,
    [job.id, part, job.tenant, job.claim],
  );
  const row = result.rows[0];
  if (!row)
    throw new TeachingPackageError('STALE_STATE', 'Whiteboard generation ownership changed');
  return row;
}

// Read only. A failed package transfers its original window even when no
// complete scene survived. Only staff confirmation can renew that window.
export async function failedBoardWindow() {
  const job = current.getStore();
  if (!job) return;
  const row = await ownedBalanceRow(job);
  const start = row.payload === null ? await jobOrigin(job) : undefined;
  const book =
    start === undefined ? readBalance(job, row) : { start, lastChange: start, calls: [] };
  const now = job.clock();
  if (!validClock(book, now)) return 'WB_WRITER_CLOCK';
  if (now > book.start + lifetime - finalization - WHITEBOARD_TIMEOUTS.timeoutMs)
    return 'WB_WRITER_TIME';
}

async function change(job: Job, update: (book: Balance, now: number) => void) {
  // A single conditional write works even on a shared connection. A losing
  // reservation must re-read the winner's clock before it may dispatch.
  for (let retry = 0; retry < 64; retry++) {
    const row = await ownedBalanceRow(job);
    if (row.payload === null && retry === 0) {
      await seedLegacyClock(job);
      continue;
    }
    const now = job.clock();
    const book = readBalance(job, row);
    if (!validClock(book, now)) throw new WriterLimit('WB_WRITER_TIME', true);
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
    if (!Number.isSafeInteger(now) || now < reservedAt)
      throw new WriterLimit('WB_WRITER_TIME', true);
    if (now > latest) throw new WriterLimit('WB_WRITER_TIME');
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
