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
    // Truth table row 6: the successor copies the failed attempt's label,
    // whatever the admission default is. Here the default is the baseline.
    expect((await stored(second.id))[KEY]).toBe('profile-under-test');
  });

  it('labels a new attempt from the switch only, and only where a profile can apply', async () => {
    const generation = await import('@/lib/server/teaching-package/generation');
    const start = async (id: string, overrides: Record<string, unknown> = {}) => {
      const { attempt } = await generation.startGenerationAttempt(
        tx(),
        request({ learningItem: { type: 'lesson' as const, id }, ...overrides }),
      );
      return stored(attempt.id);
    };
    // No switch: the admission default, the newest profile of this build. Never on a
    // slide lesson or a pinned model, where nothing is written.
    vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', '');
    expect((await start('li-default'))[KEY]).toBe('math-board-3');
    expect(KEY in (await start('li-default-slide', { resolvedTeachingMode: 'slide' }))).toBe(false);
    expect(
      KEY in
        (await start('li-default-pinned', { teachingModel: { key: 'g5', version: 'g5.v15' } })),
    ).toBe(false);
    vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', 'math-board-0');
    expect((await start('li-switched'))[KEY]).toBe('math-board-0');
    expect(KEY in (await start('li-slide', { resolvedTeachingMode: 'slide' }))).toBe(false);
    expect(
      KEY in (await start('li-pinned', { teachingModel: { key: 'g5', version: 'g5.v15' } })),
    ).toBe(false);
    // Stepping back one profile at a time.
    vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', 'math-board-2');
    expect((await start('li-step-back-2'))[KEY]).toBe('math-board-2');
    vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', 'math-board-1');
    expect((await start('li-step-back-1'))[KEY]).toBe('math-board-1');
    // The rollback lever: baseline, and anything the build does not know.
    vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', 'baseline');
    expect(KEY in (await start('li-rollback'))).toBe(false);
    vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', 'math-board-999');
    expect(KEY in (await start('li-unknown'))).toBe(false);
  });

  it('keeps a labelled attempt on its own profile after the switch goes back to the baseline', async () => {
    const generation = await import('@/lib/server/teaching-package/generation');
    const persistence = await import('@/lib/persistence/teaching-package');
    const { openRecovery } =
      await import('@/lib/server/teaching-package/whiteboard-episode/recovery');
    vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', '');
    const { attempt: first } = await generation.startGenerationAttempt(tx(), request());
    expect((await stored(first.id))[KEY]).toBe('math-board-3');
    await db.query(
      "UPDATE teaching_package_generation_attempts SET status = 'running' WHERE id = $1",
      [first.id],
    );
    const running = await persistence.readAttemptById(tx(), first.id);
    const opened = await openRecovery(pool as never, running!, 'source');
    await opened.recovery.save('plan', JSON.stringify({ outlines: [{ id: 'axis' }] }));
    await generation.failGenerationAttempt(tx(), first.id, 'worker stopped');
    // The owner switches back to the baseline while the lesson is unfinished.
    vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', 'baseline');
    const { attempt: resumed } = await generation.startGenerationAttempt(
      tx(),
      request({ resumeFailedAttemptId: first.id }),
    );
    expect((await stored(resumed.id))[KEY]).toBe('math-board-3');
    // A lesson started after the switch gets today's instructions.
    const { attempt: fresh } = await generation.startGenerationAttempt(
      tx(),
      request({ learningItem: { type: 'lesson' as const, id: 'li-after-rollback' } }),
    );
    expect(KEY in (await stored(fresh.id))).toBe(false);
  });

  it('keeps an unlabelled attempt unlabelled on resume after the switch moves', async () => {
    const generation = await import('@/lib/server/teaching-package/generation');
    const persistence = await import('@/lib/persistence/teaching-package');
    const { openRecovery } =
      await import('@/lib/server/teaching-package/whiteboard-episode/recovery');
    // An attempt admitted on the baseline carries no label.
    vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', 'baseline');
    const { attempt: first } = await generation.startGenerationAttempt(tx(), request());
    expect(KEY in (await stored(first.id))).toBe(false);
    await db.query(
      "UPDATE teaching_package_generation_attempts SET status = 'running' WHERE id = $1",
      [first.id],
    );
    const running = await persistence.readAttemptById(tx(), first.id);
    const opened = await openRecovery(pool as never, running!, 'source');
    await opened.recovery.save('plan', JSON.stringify({ outlines: [{ id: 'axis' }] }));
    await generation.failGenerationAttempt(tx(), first.id, 'worker stopped');
    vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', 'math-board-0');
    const { attempt: second } = await generation.startGenerationAttempt(
      tx(),
      request({ resumeFailedAttemptId: first.id }),
    );
    expect(KEY in (await stored(second.id))).toBe(false);
  });
});

describe('the instruction profile in effect', () => {
  const math = {
    teachingModel: { key: 'g5', version: 'g5.v16' },
    subjectCode: 'MATH',
    teachingMode: 'whiteboard',
  };

  it('applies a known label to a mathematics g5.v16 whiteboard attempt only', async () => {
    const { effectiveWhiteboardProfile } =
      await import('@/lib/server/teaching-package/whiteboard-instruction-profile');
    expect(effectiveWhiteboardProfile('math-board-0', math)).toBe('math-board-0');
    // Rows 9 and 15: a package from an unlabelled attempt stays on the baseline.
    expect(effectiveWhiteboardProfile(undefined, math)).toBeUndefined();
    // An unknown label reads as the baseline and is never an error (row 13).
    expect(effectiveWhiteboardProfile('math-board-999', math)).toBeUndefined();
    expect(effectiveWhiteboardProfile({ name: 'math-board-0' }, math)).toBeUndefined();
    // Row 14: inert on another subject, on slides and on a pinned model.
    for (const scope of [
      { ...math, subjectCode: 'PHYSICS' },
      { ...math, subjectCode: null },
      { ...math, teachingMode: 'slide' },
      { ...math, teachingMode: undefined },
      { ...math, teachingModel: { key: 'g5', version: 'g5.v15' } },
    ])
      expect(effectiveWhiteboardProfile('math-board-0', scope)).toBeUndefined();
  });

  it('admits on the newest profile, and on the baseline or an earlier one by the switch', async () => {
    const { admissionWhiteboardProfile, WHITEBOARD_INSTRUCTION_PROFILE_ENV } =
      await import('@/lib/server/teaching-package/whiteboard-instruction-profile');
    const { whiteboardInstructionFeatures, whiteboardInstructionProfiles } =
      await import('@openmaic/generation');
    const env = (value?: string) => ({ [WHITEBOARD_INSTRUCTION_PROFILE_ENV]: value });
    // No switch, or an empty one: the default, which is the last profile of the table.
    for (const unset of [env(), env(''), env('  ')])
      expect(admissionWhiteboardProfile(unset)).toBe('math-board-3');
    expect(whiteboardInstructionProfiles().at(-1)).toBe('math-board-3');
    expect(whiteboardInstructionFeatures('math-board-3')).toMatchObject({
      teaching: true,
      drawing: true,
      thinkingStops: true,
    });
    for (const earlier of ['math-board-2', 'math-board-1'])
      expect(admissionWhiteboardProfile(env(earlier))).toBe(earlier);
    expect(admissionWhiteboardProfile(env('math-board-0'))).toBe('math-board-0');
    expect(admissionWhiteboardProfile(env(' math-board-0 '))).toBe('math-board-0');
    expect(admissionWhiteboardProfile(env('baseline'))).toBeNull();
    expect(admissionWhiteboardProfile(env('math-board-999'))).toBeNull();
  });
});
