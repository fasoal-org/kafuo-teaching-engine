import { afterAll, beforeAll, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import {
  createEvaluationSpendState,
  reserveEvaluationDispatch,
  withEvaluationSpendAttempt,
} from '@/lib/server/teaching-package/evaluation-spend';

const connectionString = process.env.WAVE3_LOCAL_RESERVATION_TEST_URL;
if (!connectionString) throw new Error('Set WAVE3_LOCAL_RESERVATION_TEST_URL for a fresh fixture');
const database = new URL(connectionString);
const name = '/openmaic_wave3_spend_proof_test';
if (
  database.protocol !== 'postgresql:' ||
  database.hostname !== '127.0.0.1' ||
  !database.port ||
  database.port === '5432' ||
  database.pathname !== name ||
  database.search ||
  database.hash
) {
  throw new Error('Expected a dedicated loopback PostgreSQL fixture');
}
const connect = () => new Pool({ connectionString: database.href, max: 1 });
const first = connect();
const second = connect();
const model = ['model', 'openai', 'test-model'] as const;
const voice = ['tts', 'qwen-tts', 'test-voice-model', 'test-voice'] as const;
const tenantId = 'wave3-spend-fixture';

beforeAll(async () => {
  const result = await first.query('SELECT current_database() AS name');
  expect(result.rows[0].name).toBe('openmaic_wave3_spend_proof_test');
  await first.query(
    'CREATE TABLE teaching_package_generation_attempts (id text PRIMARY KEY, tenant_id text NOT NULL, input_snapshot jsonb NOT NULL)',
  );
});

afterAll(async () => {
  await Promise.all([first.end(), second.end()]);
});

async function addAttempt(label: string, limitMicros: number) {
  const attemptId = label + randomUUID();
  const evaluationSpend = createEvaluationSpendState({
    evaluationId: 'pg-proof-test',
    limitMicros,
    requestBoundsMicros: {
      [JSON.stringify(model)]: 70,
      [JSON.stringify(voice)]: 70,
    },
  });
  await first.query('INSERT INTO teaching_package_generation_attempts VALUES ($1, $2, $3)', [
    attemptId,
    tenantId,
    { evaluationSpend, preserved: 'still here' },
  ]);
  return { attemptId, tenantId };
}

it('serializes model and voice claims from independent PostgreSQL sessions and preserves stop on reconnect', async () => {
  const scope = await addAttempt('parallel-sessions', 100);
  const [a, b] = await Promise.all([
    first.query('SELECT pg_backend_pid() AS pid'),
    second.query('SELECT pg_backend_pid() AS pid'),
  ]);
  expect(a.rows[0].pid).not.toEqual(b.rows[0].pid);
  let ready = 0;
  let unblock = () => {};
  const bothReady = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  const dispatch = async (pool: Pool, claim: string, route: typeof model | typeof voice) =>
    withEvaluationSpendAttempt(
      pool,
      scope,
      async () => {
        if (++ready === 2) unblock();
        await bothReady;
        await reserveEvaluationDispatch(scope, claim, route);
        return claim;
      },
      { requireMarker: true },
    );

  const outcomes = await Promise.allSettled([
    dispatch(first, 'model-fake-send', model),
    dispatch(second, 'voice-fake-send', voice),
  ]);
  expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
  expect(outcomes.find((outcome) => outcome.status === 'rejected')).toMatchObject({
    reason: { reason: 'limit_exceeded' },
  });
  const restarted = connect();
  try {
    const { rows } = await restarted.query(
      'SELECT input_snapshot FROM teaching_package_generation_attempts WHERE id=$1',
      [scope.attemptId],
    );
    expect(rows[0].input_snapshot).toMatchObject({
      preserved: 'still here',
      evaluationSpend: { reservedMicros: 70, stopped: 'limit_exceeded' },
    });
    expect(Object.keys(rows[0].input_snapshot.evaluationSpend.claims)).toHaveLength(1);
    let sent = false;
    await expect(
      withEvaluationSpendAttempt(restarted, scope, async () => {
        sent = true;
      }),
    ).rejects.toMatchObject({ reason: 'limit_exceeded' });
    expect(sent).toBe(false);
  } finally {
    await restarted.end();
  }
});

it('refuses a previously committed claim even with headroom and latches a missing route bound', async () => {
  const scope = await addAttempt('retry-and-fallback', 500);
  const run = (pool: Pool, claim: string, route: typeof model | undefined) =>
    withEvaluationSpendAttempt(pool, scope, () => reserveEvaluationDispatch(scope, claim, route), {
      requireMarker: true,
    });
  await run(first, 'already-claimed', model);
  await expect(run(second, 'already-claimed', model)).rejects.toMatchObject({
    reason: 'claim_replayed',
  });
  await expect(run(first, 'unknown-fallback', undefined)).rejects.toMatchObject({
    reason: 'bound_unavailable',
  });
  await expect(run(second, 'subsequent-call', model)).rejects.toMatchObject({
    reason: 'bound_unavailable',
  });
  const { rows } = await first.query(
    'SELECT input_snapshot FROM teaching_package_generation_attempts WHERE id=$1',
    [scope.attemptId],
  );
  expect(rows[0].input_snapshot.evaluationSpend).toMatchObject({
    reservedMicros: 70,
    claims: { 'already-claimed': 70 },
    stopped: 'bound_unavailable',
  });
});

it('refuses to call the provider if the database connection is lost before reservation', async () => {
  const scope = await addAttempt('storage-loss', 100);
  const disconnected = connect();
  let sent = false;
  await expect(
    withEvaluationSpendAttempt(
      disconnected,
      scope,
      async () => {
        await disconnected.end();
        await reserveEvaluationDispatch(scope, 'lost-connection', model);
        sent = true;
      },
      { requireMarker: true },
    ),
  ).rejects.toMatchObject({ reason: 'storage_unavailable' });
  expect(sent).toBe(false);
});
