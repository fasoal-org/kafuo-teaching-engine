import { expect, it, vi } from 'vitest';
import { nodePostgresTransaction as sessionTransaction } from '@/lib/server/agent-runtime/store';
import { nodePostgresTransaction as skillTransaction } from '@/lib/server/agent-runtime/user-skill-store';
import { createOwnerBoundDocumentStore } from '@/lib/persistence/owner-bound-document-store';
import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';

const mocks = vi.hoisted(() => ({ pool: {} }));
vi.mock('@/lib/persistence/server-provider', () => ({
  getServerPersistenceProvider: async () => ({ pool: mocks.pool }),
}));
vi.mock('@/lib/server/teaching-package/service-auth', () => ({ authenticateServiceRequest() {} }));

function fixture() {
  const first = new Error('original');
  const query = vi.fn(async (sql: string) => {
    if (sql.startsWith('BEGIN') || sql.startsWith('SET LOCAL')) return { rows: [] };
    if (sql === 'ROLLBACK') throw new Error('disconnected');
    throw first;
  });
  const release = vi.fn();
  const pool = { connect: async () => ({ query, release }) };
  return { pool, first, release, query };
}

it.each([
  ['session', sessionTransaction],
  ['skill', skillTransaction],
] as const)(
  'discards a disconnected %s client without masking its first failure',
  async (_, tx) => {
    const { pool, first, release } = fixture();
    await expect(tx(pool as never)((client) => client.query('SELECT 1'))).rejects.toBe(first);
    expect(release).toHaveBeenCalledExactlyOnceWith(true);
  },
);

it('discards a disconnected document client and preserves the original error', async () => {
  const { pool, first, release, query } = fixture();
  const store = createOwnerBoundDocumentStore({
    pool,
    ownerId: 'test',
    validateScene: validateAppScene,
    validateStage: validateAppStage,
  });
  await expect(store.loadDocument('stage-test')).rejects.toBe(first);
  expect(query).toHaveBeenCalledWith('BEGIN ISOLATION LEVEL READ COMMITTED');
  expect(release).toHaveBeenCalledExactlyOnceWith(true);
});

it('discards a disconnected read-only consumption client', async () => {
  const { pool, release, query } = fixture();
  mocks.pool = pool;
  const { GET } = await import('@/app/api/teaching-packages/consumption/route');
  const response = await GET({
    nextUrl: new URL('http://local.invalid/?tenant_id=1&since=1&until=2'),
  } as never);
  expect(response.status).toBe(503);
  expect(query).toHaveBeenCalledWith('BEGIN READ ONLY');
  expect(release).toHaveBeenCalledExactlyOnceWith(true);
});
