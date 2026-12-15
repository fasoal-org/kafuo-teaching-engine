import { EventEmitter } from 'node:events';
/**
 * Review of the 8 Dec 2026 board baseline (B2): the lecture board diagnostics table is
 * optional. A failure to create it never fails the server persistence provider and never
 * closes its pool, and the one log line it leaves names a code only. A failure of any other
 * schema of the same bootstrap still fails initialization and ends the pool, as before.
 *
 * `@/lib/persistence/board-diagnostics` is the real module here; every other schema of the
 * bootstrap is stubbed (the pattern of `route.test.ts`).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Stands for board text that a database error could echo back. */
const MARKER = 'BOARD-TEXT y = 2x + 3';
const PROVIDER_STATE_KEY = Symbol.for('openmaic.persistence.provider');

const warnings: string[] = [];
const ensureGenerationUsageSchema = vi.fn();
const ensureTutorRuntimeSchema = vi.fn();
const ensureAssetSchema = vi.fn();

/** A pool whose diagnostics DDL fails (or not); nothing else reaches it, the rest is stubbed. */
function fakePool(diagnosticsError?: unknown) {
  return {
    query: vi.fn(async (statement: string) => {
      if (diagnosticsError !== undefined && statement.includes('board_diagnostics')) {
        throw diagnosticsError;
      }
      return { rows: [] };
    }),
    end: vi.fn().mockResolvedValue(undefined),
  };
}

describe('server persistence provider: the optional board diagnostics schema', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllEnvs();
    vi.stubEnv('ASSET_S3_BUCKET', '');
    // The provider is cached on `globalThis`, which outlives `vi.resetModules()`.
    delete (globalThis as Record<symbol, unknown>)[PROVIDER_STATE_KEY];
    warnings.length = 0;
    for (const stub of [ensureGenerationUsageSchema, ensureTutorRuntimeSchema, ensureAssetSchema]) {
      stub.mockReset().mockResolvedValue(undefined);
    }
    vi.doMock('@/lib/logger', () => ({
      createLogger: () => ({
        info: vi.fn(),
        warn: (message: string) => warnings.push(message),
        error: vi.fn(),
        debug: vi.fn(),
      }),
    }));
    vi.doMock('@openmaic/storage/runtime/pg', () => ({
      ensureSchema: vi.fn().mockResolvedValue(undefined),
      PgRuntimeStore: class {},
    }));
    vi.doMock('@openmaic/storage/document/pg', () => ({
      ensureDocumentSchema: vi.fn().mockResolvedValue(undefined),
      PgDocumentStore: class {},
    }));
    vi.doMock('@openmaic/storage/asset/pg', () => ({ ensureAssetSchema, PgAssetStore: class {} }));
    vi.doMock('@openmaic/storage/asset/pg-bytes', () => ({ PgAssetByteStore: class {} }));
    vi.doMock('@openmaic/storage/server/reference', () => ({
      nodePostgresTransaction: vi.fn(() => vi.fn()),
    }));
    vi.doMock('@/lib/persistence/stage-meta', () => ({
      ensureStageMetaSchema: vi.fn().mockResolvedValue(undefined),
    }));
    vi.doMock('@/lib/persistence/owner-materials', () => ({
      ensureOwnerMaterialSchema: vi.fn().mockResolvedValue(undefined),
    }));
    vi.doMock('@/lib/persistence/teaching-package', () => ({
      ensureTeachingPackageSchema: vi.fn().mockResolvedValue(undefined),
    }));
    vi.doMock('@/lib/persistence/teaching-model-attempts', () => ({
      ensureTeachingModelAttemptsSchema: vi.fn().mockResolvedValue(undefined),
    }));
    vi.doMock('@/lib/persistence/generation-usage', () => ({ ensureGenerationUsageSchema }));
    vi.doMock('@/lib/persistence/tutor-runtime', () => ({ ensureTutorRuntimeSchema }));
    vi.doMock('@/lib/persistence/meter-finalize-outbox', () => ({
      ensureMeterFinalizeOutboxSchema: vi.fn().mockResolvedValue(undefined),
    }));
    vi.doMock('@/lib/persistence/legacy-help-turns', () => ({
      ensureLegacyHelpTurnsSchema: vi.fn().mockResolvedValue(undefined),
    }));
    vi.doMock('@/lib/server/tutor/handoff-nonce-store', () => ({
      ensureHandoffNonceSchema: vi.fn().mockResolvedValue(undefined),
    }));
  });

  it('handles idle disconnects without logging connection details or closing the pool', async () => {
    const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
    const pool = Object.assign(new EventEmitter(), fakePool());
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await getServerPersistenceProvider('postgres://fixture', () => pool as never);
      pool.emit('error', new Error(MARKER), { connectionParameters: { password: MARKER } });
      expect(warn).toHaveBeenCalledExactlyOnceWith('persistence_connection_unavailable');
      expect(pool.end).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('creates the diagnostics schema at boot, silently, when the database accepts it', async () => {
    const { BOARD_DIAGNOSTICS_SCHEMA } = await import('@/lib/persistence/board-diagnostics');
    const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
    const pool = fakePool();

    const provider = await getServerPersistenceProvider(
      'postgres://diagnostics-ok',
      () => pool as never,
    );

    expect(provider.pool).toBe(pool);
    expect(pool.query.mock.calls.map(([statement]) => statement)).toEqual([
      ...BOARD_DIAGNOSTICS_SCHEMA,
    ]);
    expect(pool.end).not.toHaveBeenCalled();
    expect(warnings).toEqual([]);
  });

  it('is still created, with its pool open, when the diagnostics DDL throws', async () => {
    const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
    const pool = fakePool(
      Object.assign(new Error(`permission denied near ${MARKER}`), {
        code: '42501',
        detail: MARKER,
      }),
    );

    const provider = await getServerPersistenceProvider(
      'postgres://diagnostics-ddl-fails',
      () => pool as never,
    );

    expect(provider.pool).toBe(pool);
    expect(provider.runtimeStore).toBeDefined();
    expect(provider.documentStore).toBeDefined();
    expect(provider.assetStore).toBeDefined();
    expect(pool.query).toHaveBeenCalled();
    expect(pool.end).not.toHaveBeenCalled();
    // The schemas before and after the diagnostics step were all still ensured.
    expect(ensureGenerationUsageSchema).toHaveBeenCalledOnce();
    expect(ensureTutorRuntimeSchema).toHaveBeenCalledOnce();
    expect(ensureAssetSchema).toHaveBeenCalledOnce();
    // One log line: a fixed code and the SQLSTATE, never the database message.
    expect(warnings).toEqual(['BOARD_DIAGNOSTICS_SCHEMA_UNAVAILABLE code=42501']);
    expect(warnings.join('\n')).not.toContain(MARKER);
  });

  it.each([
    ['before the diagnostics step', ensureGenerationUsageSchema, 'usage-schema-down'],
    ['after the diagnostics step', ensureTutorRuntimeSchema, 'tutor-schema-down'],
  ] as const)(
    'a failure of another schema %s still fails initialization and ends the pool',
    async (_where, stub, message) => {
      stub.mockReset().mockRejectedValue(new Error(message));
      const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
      const pool = fakePool();

      await expect(
        getServerPersistenceProvider(`postgres://${message}`, () => pool as never),
      ).rejects.toThrow(message);

      expect(pool.end).toHaveBeenCalledOnce();
      expect(ensureAssetSchema).not.toHaveBeenCalled();
      expect(warnings).toEqual([]);
    },
  );
});
