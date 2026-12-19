// Mathematics teaching experience plan (20 Dec 2026), P0-T06: an optional key in
// the attempt snapshot survives create, read, patch, resume admission and the
// recovery transfer. The key used here is the one the instruction profile takes.
import { randomUUID } from 'node:crypto';

import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ConnectableQueryable } from '@openmaic/storage/server/reference';

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

class PGlitePool {
  constructor(readonly db: PGlite) {}
  query(text: string, params?: unknown[]) {
    return this.db.query(text, params);
  }
  async connect() {
    return {
      query: (text: string, params?: unknown[]) => this.db.query(text, params),
      release() {},
    };
  }
}

const KEY = 'whiteboardInstructionProfile';

describe('attempt snapshot: an optional key', () => {
  let db: PGlite;
  let pool: PGlitePool;
  const tx = () => pool as unknown as ConnectableQueryable;

  beforeEach(async () => {
    vi.resetModules();
    vi.stubEnv('DATABASE_URL', `postgres://tp-profile-${randomUUID()}`);
    db = new PGlite();
    await db.waitReady;
    pool = new PGlitePool(db);
    const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
    await getServerPersistenceProvider(process.env.DATABASE_URL!, () => pool as never);
  });

  afterEach(async () => {
    await db.close();
    vi.unstubAllEnvs();
  });

  const request = (overrides: Record<string, unknown> = {}) => ({
    tenantId: 'tenant-profile',
    learningItem: { type: 'lesson' as const, id: 'li-profile' },
    teachingModel: { key: 'g5', version: 'g5.v16' },
    generation: { requirement: 'Teach the lesson' },
    actorRef: 'actor-1',
    requestDigest: 'b'.repeat(64),
    ...overrides,
  });

  const stored = async (id: string) =>
    (
      await db.query<{ input_snapshot: Record<string, unknown> }>(
        'SELECT input_snapshot FROM teaching_package_generation_attempts WHERE id = $1',
        [id],
      )
    ).rows[0]!.input_snapshot;

  it('survives create, read, patch, resume admission and the recovery transfer', async () => {
    const generation = await import('@/lib/server/teaching-package/generation');
    const persistence = await import('@/lib/persistence/teaching-package');
    const { openRecovery, recoverySummary } =
      await import('@/lib/server/teaching-package/whiteboard-episode/recovery');

    const { attempt: first } = await generation.startGenerationAttempt(tx(), request());
    await db.query(
      `UPDATE teaching_package_generation_attempts
          SET input_snapshot = input_snapshot || $2::jsonb, status = 'running' WHERE id = $1`,
      [first.id, JSON.stringify({ [KEY]: 'profile-under-test' })],
    );

    // Read: the attempt record keeps a key its type does not name.
    const read = await persistence.readAttemptById(tx(), first.id);
    expect((read!.inputSnapshot as unknown as Record<string, unknown>)[KEY]).toBe(
      'profile-under-test',
    );

    // Patch: the runner's snapshot writes merge and never replace the object.
    await generation.recordEngineBuild(tx(), first.id, { sha: null, resumed: false });
    await generation.recordSpeechRegister(tx(), first.id, {
      policyVersion: 'ar-speech-register-4',
      register: 'saudi-white-spoken',
      directiveDigest: '0'.repeat(64),
    });
    expect(await stored(first.id)).toMatchObject({
      [KEY]: 'profile-under-test',
      engineBuild: { sha: null },
      speechRegister: { register: 'saudi-white-spoken' },
    });

    // Resume admission and transfer: the failed attempt keeps its key, and its rows move.
    const opened = await openRecovery(pool as never, read!, 'source');
    await opened.recovery.save('plan', JSON.stringify({ outlines: [{ id: 'axis' }] }));
    await generation.failGenerationAttempt(tx(), first.id, 'worker stopped');
    const { attempt: second } = await generation.startGenerationAttempt(
      tx(),
      request({ resumeFailedAttemptId: first.id }),
    );
    expect(second.inputSnapshot.resumeFailedAttemptId).toBe(first.id);
    expect((await stored(first.id))[KEY]).toBe('profile-under-test');
    expect(await recoverySummary(pool as never, first.id)).toBeUndefined();
    expect(await recoverySummary(pool as never, second.id)).toBeDefined();
    // Before the profile mechanism exists nothing copies the key to the successor.
    expect(KEY in (await stored(second.id))).toBe(false);
  });
});
