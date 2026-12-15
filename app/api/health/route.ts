import { nodePostgresTransaction } from '@openmaic/storage/server/reference';
import type { Queryable } from '@openmaic/storage/document/pg';
import { apiError, apiSuccess } from '@/lib/server/api-response';
import { getServerPersistenceProvider } from '@/lib/persistence/server-provider';
import { isTeachingPackageApiConfigured } from '@/lib/config/feature-flags';
import {
  getServerWebSearchProviders,
  getServerImageProviders,
  getServerVideoProviders,
  getServerTTSProviders,
} from '@/lib/server/provider-config';
import {
  accountingSweeperStatus,
  countStartedRowsPastDeadline,
} from '@/lib/server/teaching-model/accounting-sweeper';
import { getMeterOutboxSweeper } from '@/lib/server/teaching-model/sweep-registry';
import { kafuoGroundingHealth } from '@/lib/server/tutor/grounding/pg-grounding-reader';

const version = process.env.npm_package_version || '0.1.0';

// Bound both the SQL work and the HTTP wait. The provider has a finite
// connection timeout. A request that expires in the queue must not issue its
// delayed SELECT after the database recovers.
async function timedRead<T>(
  connection: string,
  deadline: number,
  read: (tx: Queryable) => Promise<T>,
): Promise<T> {
  const { pool } = await getServerPersistenceProvider(connection);
  return nodePostgresTransaction(
    pool,
    'BEGIN READ ONLY',
  )(async (tx) => {
    const ms = Math.floor(deadline - Date.now());
    if (ms <= 0) throw new Error('Health probe expired');
    await tx.query(`SET LOCAL statement_timeout = ${ms}`);
    return read(tx);
  });
}

// A timed-out HTTP request can still be waiting for a client. Share its work
// until it settles, so repeated checks cannot fill the pool's queue.
let probe: Promise<boolean> | undefined;
let accounting: ReturnType<typeof accountingBlock> | undefined;

async function persistenceReady(): Promise<boolean> {
  const connection = process.env.DATABASE_URL?.trim();
  if (!connection) return process.env.NEXT_PUBLIC_PERSISTENCE !== '1';
  probe ??= timedRead(connection, Date.now() + 2500, async (tx) => {
    await tx.query('SELECT 1 FROM document_stages LIMIT 1');
    return true;
  }).finally(() => {
    probe = undefined;
  });
  return (await within(probe, 3000)) === true;
}

async function within<T>(work: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), ms);
      }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Accounting sweeper visibility (Kafuo R1 plan §9.1): a deployment whose
 * sweepers are not running (§9.4) shows up here as a stale `lastLedgerSweepAt`
 * and a growing `startedRowsOlderThanDeadline`; Kafuo's health poll alerts on
 * `lastMeterSweepAt` older than 5 min. Every field is `null` when unknown —
 * health never fails because the ledger cannot be read, and the meter fields
 * stay `null` until the meter outbox sweeper (P5) registers.
 */
async function accountingBlock(readDatabase: boolean) {
  const status = accountingSweeperStatus();
  let startedRowsOlderThanDeadline: number | null = null;
  let lastMeterSweepAt: number | null = null;
  let pendingFinalizes: number | null = null;
  let oldestPendingFinalizeAgeS: number | null = null;
  const connection = process.env.DATABASE_URL?.trim();
  if (readDatabase && connection && isTeachingPackageApiConfigured()) {
    const deadline = Date.now() + 800;
    try {
      startedRowsOlderThanDeadline = await timedRead(connection, deadline, (tx) =>
        countStartedRowsPastDeadline({ queryable: tx }),
      );
    } catch {
      startedRowsOlderThanDeadline = null;
    }
    const meter = getMeterOutboxSweeper();
    if (meter) {
      try {
        const health = await timedRead(connection, deadline, (tx) =>
          meter.readMeterOutboxHealth(tx),
        );
        lastMeterSweepAt = health.lastMeterSweepAt;
        pendingFinalizes = health.pendingFinalizes;
        oldestPendingFinalizeAgeS = health.oldestPendingFinalizeAgeS;
      } catch {
        /* reported as unknown */
      }
    }
  }
  return {
    lastLedgerSweepAt: status.lastLedgerSweepAt,
    lastMeterSweepAt,
    pendingFinalizes,
    oldestPendingFinalizeAgeS,
    startedRowsOlderThanDeadline,
  };
}

async function currentAccounting() {
  accounting ??= accountingBlock(true).finally(() => {
    accounting = undefined;
  });
  return (await within(accounting, 1000)) ?? accountingBlock(false);
}

export async function GET() {
  if (!(await persistenceReady())) {
    const unavailable = apiError('INTERNAL_ERROR', 503, 'Persistence unavailable');
    unavailable.headers.set('Cache-Control', 'no-store');
    return unavailable;
  }
  const response = apiSuccess({
    status: 'ok',
    version,
    capabilities: {
      // A capability is available only when at least one provider is enabled —
      // force-disabled providers (disabled: true) do not count (#665).
      webSearch: Object.values(getServerWebSearchProviders()).some((info) => !info.disabled),
      imageGeneration: Object.values(getServerImageProviders()).some((info) => !info.disabled),
      videoGeneration: Object.values(getServerVideoProviders()).some((info) => !info.disabled),
      tts: Object.values(getServerTTSProviders()).some((info) => !info.disabled),
    },
    accounting: await currentAccounting(),
    // Free Chat direct grounding reader (discovery-first P6): pool counts and
    // the last error code. `null` counts until the lazy pool exists; never the DSN.
    kafuoGrounding: kafuoGroundingHealth(),
  });
  response.headers.set('Cache-Control', 'no-store');
  return response;
}
