import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readStageFreshnessManifest } from '@openmaic/storage';
import {
  nodePostgresTransaction,
  type ConnectableQueryable,
} from '@openmaic/storage/server/reference';

import type { AppStage } from '@/lib/document-store/persistence-types';
import type { AppScene } from '@/lib/types/stage';
import type { GenerationInputSnapshot } from '@/lib/types/teaching-package';
import { makeSlideScene } from '../agent-runtime/_stage-fixtures';

const mocks = vi.hoisted(() => ({
  generateClassroom: vi.fn(),
  resolveModel: vi.fn(),
}));

// The runner drives the mocked pipeline; the REAL persistence sink runs inside
// it, so success/failure paths exercise the actual Stage writes.
vi.mock('@/lib/server/classroom-generation', () => ({
  generateClassroom: mocks.generateClassroom,
}));
vi.mock('@/lib/server/resolve-model', () => ({
  resolveModel: mocks.resolveModel,
}));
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

  async end() {
    await this.db.close();
  }
}

const OUTLINE = {
  id: 'outline-1',
  type: 'slide',
  title: 'Generated scene',
  description: '',
  keyPoints: [],
  order: 1,
};

function slideSceneWithMedia(stageId: string, order = 1): AppScene {
  const scene = makeSlideScene(`scene-${order}`, stageId, order, 'Generated');
  (scene.content as { canvas: { elements: unknown[] } }).canvas.elements.push({
    id: `el-image-${order}`,
    type: 'image',
    src: `/api/classroom-media/${stageId}/media/generated-abc${order}.png`,
  });
  scene.actions = [
    {
      id: `a${order}`,
      type: 'speech',
      text: 'Welcome to the lesson',
      audioId: `tts_s${order}_a${order}`,
      audioUrl: `/api/classroom-media/${stageId}/audio/tts_s${order}_a${order}.mp3`,
    },
  ] as never;
  return scene;
}

/** The default mock: reserve → persist through the real sink, like the pipeline. */
function mockSuccessfulGeneration(teachingMode?: 'whiteboard'): void {
  mocks.generateClassroom.mockImplementation(async (_execution, options) => {
    const reserved = await options.persistence.reserve((id: string) => ({
      id,
      name: 'Generated course',
      createdAt: 1,
      updatedAt: 1,
      ...(teachingMode ? { teachingMode } : {}),
    }));
    const scenes = [slideSceneWithMedia(reserved.id)];
    const persisted = await options.persistence.persist(
      {
        id: reserved.id,
        stage: reserved.stage,
        scenes,
        outlines: [OUTLINE] as never,
      },
      options.baseUrl,
    );
    return {
      id: persisted.id,
      url: persisted.url,
      stage: persisted.stage,
      scenes: persisted.scenes,
      scenesCount: persisted.scenes.length,
      createdAt: persisted.createdAt,
    };
  });
}

function executionInput() {
  return {
    requirement: 'Teach photosynthesis with examples REQMARKER.',
    pdfContent: { text: 'PDFTEXTMARKERXYZ full pdf body', images: ['data:image/png;base64,AAA'] },
    enableWebSearch: true,
    webSearchProviderId: 'tavily' as const,
    webSearchApiKey: 'sk-super-secret-key-123',
    webSearchModelId: 'search-model-x',
    enableImageGeneration: true,
    enableVideoGeneration: true,
    enableTTS: true,
    agentMode: 'generate' as const,
  };
}

const TENANT = 'tenant-gen';
const attemptStaleWindow = () => 30 * 60 * 1000;

describe('teaching package generation', () => {
  let pool: PGlitePool;
  let classroomsDir: string;
  let counter = 0;
  const unique = (prefix: string) => `${prefix}-gen-${(counter += 1)}`;
  const qp = () => pool as never;
  const txPool = () => pool as unknown as ConnectableQueryable;

  async function freshModules() {
    const generation = await import('@/lib/server/teaching-package/generation');
    const runner = await import('@/lib/server/teaching-package/generation-runner');
    return { generation, runner };
  }

  async function startAndRun(
    request: Parameters<
      Awaited<ReturnType<typeof freshModules>>['generation']['startGenerationAttempt']
    >[1],
  ) {
    const { generation, runner } = await freshModules();
    const started = await generation.startGenerationAttempt(txPool(), request);
    await runner.runGenerationAttempt(started.attempt.id, started.execution);
    return started;
  }

  beforeEach(async () => {
    vi.resetModules();
    vi.unstubAllEnvs();
    vi.stubEnv('DATABASE_URL', `postgres://tp-gen-${randomUUID()}`);
    // Media lands in a per-test temp directory instead of the repo's
    // `data/classrooms`, so stage-media cleanup can be asserted on directly.
    classroomsDir = await fs.mkdtemp(path.join(tmpdir(), 'tp-gen-classrooms-'));
    vi.stubEnv('OPENMAIC_CLASSROOMS_DIR', classroomsDir);
    vi.stubEnv('ASSET_S3_BUCKET', '');
    vi.stubEnv('OPENMAIC_AGENT_RUNTIME_ENABLED', 'true');
    mocks.generateClassroom.mockReset();
    mocks.resolveModel.mockReset();
    mocks.resolveModel.mockResolvedValue({
      model: { id: 'language-model' },
      modelInfo: {},
      modelString: 'test:model',
      providerId: 'test',
      apiKey: '',
    });
    mockSuccessfulGeneration();

    const db = new PGlite();
    await db.waitReady;
    pool = new PGlitePool(db);
    const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
    await getServerPersistenceProvider(process.env.DATABASE_URL!, () => pool as never);
  });

  afterEach(async () => {
    await pool.end();
    await fs.rm(classroomsDir, { recursive: true, force: true }).catch(() => undefined);
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  /** The service-owned document store, guard fence included. */
  async function teachingPackageStoreAsync() {
    const { teachingPackageStageGuardFence } =
      await import('@/lib/server/teaching-package/stage-guard');
    const { createOwnerBoundDocumentStore } =
      await import('@/lib/persistence/owner-bound-document-store');
    const { validateAppScene, validateAppStage } = await import('@/lib/document-store/validators');
    return createOwnerBoundDocumentStore<AppScene, AppStage>({
      pool,
      ownerId: 'service:teaching-package',
      validateScene: validateAppScene,
      validateStage: validateAppStage,
      mutationFence: teachingPackageStageGuardFence(),
    });
  }

  /**
   * Every Stage still live in this test's database. Each test gets a fresh
   * PGlite instance, so this is the whole world: the invariant "exactly one
   * live Stage per draft version" is checkable as a plain list.
   */
  async function liveStageIds(): Promise<string[]> {
    const result = await pool.query(
      'SELECT stage_id FROM stage_meta WHERE deleted_at IS NULL ORDER BY stage_id',
    );
    return (result.rows as Array<{ stage_id: string }>).map((row) => row.stage_id);
  }

  /** Plant a media directory for a Stage, as a real generation run would. */
  async function seedStageMediaDir(stageId: string): Promise<void> {
    await fs.mkdir(path.join(classroomsDir, stageId, 'media'), { recursive: true });
    await fs.writeFile(path.join(classroomsDir, stageId, 'media', 'generated-abc1.png'), 'png');
  }

  async function mediaDirExists(stageId: string): Promise<boolean> {
    return fs
      .stat(path.join(classroomsDir, stageId))
      .then(() => true)
      .catch(() => false);
  }

  function baseRequest(overrides: Record<string, unknown> = {}) {
    return {
      tenantId: TENANT,
      learningItem: { type: 'lesson' as const, id: unique('li') },
      teachingModel: { key: 'g5', version: 'g5.v1' },
      generation: executionInput(),
      actorRef: 'actor-1',
      ...overrides,
    };
  }

  describe('initial generation', () => {
    it('isolates rejected writer responses, redacts credentials and never replays them', async () => {
      const { sceneRecovery } =
        await import('@/lib/server/teaching-package/whiteboard-episode/recovery');
      const parts = new Map<string, string>();
      const store = {
        read: async (k: string) => parts.get(k) ?? null,
        save: async (k: string, v: string) => {
          parts.set(k, v);
        },
        discard: async (k: string) => {
          parts.delete(k);
        },
      };
      const scene = sceneRecovery(store, 2, 'stage');
      const issue = {
        code: 'WHITEBOARD_WRITER_INVALID_PROGRAM',
        path: '/checks',
        reason: 'Missing native checks',
        field: undefined,
        attempt: 1,
        mode: 'episode',
        next: 'patch',
      } as const;
      await scene.captureRejected(
        issue,
        '{"text":"bad","id":"algebra-task-1","key":"sk-sensitive","asset":"https://example.org/?token=private","auth":"Bearer secret"}',
      );
      expect(parts.get('rejected:2:1')).not.toMatch(/private|secret|sensitive/);
      expect(parts.get('rejected:2:1')).toContain('algebra-task-1');
      expect(parts.get('rejected:2:1')).toContain('bad');
      expect(await scene.reuse('anything')).toBeNull();
      expect(parts.has('scene:2')).toBe(false);
      vi.stubEnv('NODE_ENV', 'production');
      try {
        await scene.captureRejected({ ...issue, attempt: 2 }, 'rejected');
      } finally {
        vi.unstubAllEnvs();
      }
      expect(parts.has('rejected:2:2')).toBe(false);
    });

    it('replays quiz review and narration in order across repeated interruptions', async () => {
      const { sceneRecovery } =
        await import('@/lib/server/teaching-package/whiteboard-episode/recovery');
      const parts = new Map<string, string>();
      const store = {
        read: async (part: string) => parts.get(part) ?? null,
        save: async (part: string, value: string) => {
          parts.set(part, value);
        },
        discard: async (part: string) => {
          parts.delete(part);
        },
      };
      const original = sceneRecovery(store, 1, 'old');
      original.record(['quiz'], 'question');
      original.record(['audit'], 'accepted');
      original.record(['narration'], '/api/classroom-media/old/media/audio');
      await original.commit();
      const first = sceneRecovery(store, 1, 'next');
      expect(await first.replayQuizCall(['quiz'])).toBe('question');
      await first.commit();
      const second = sceneRecovery(store, 1, 'current');
      expect(await second.replayQuizCall(['quiz'])).toBe('question');
      expect(await second.replayQuizCall(['audit'])).toBe('accepted');
      expect(await second.replayQuizCall(['changed'])).toBeNull();
      expect(await second.replayQuizCall(['narration'])).toBe(
        '/api/classroom-media/current/media/audio',
      );
      expect(await second.replayQuizCall(['narration'])).toBeNull();
    });

    it('isolates recovery by attempt when a transcript is malformed but storage errors stay fatal', async () => {
      const { sceneRecovery } =
        await import('@/lib/server/teaching-package/whiteboard-episode/recovery');
      const store = { read: vi.fn(), save: vi.fn(), discard: vi.fn() };
      for (const invalid of ['{broken', 'null', '[null]', '[{"key":null}]']) {
        store.read.mockResolvedValueOnce(invalid);
        const transcript = sceneRecovery(store, 1, 'stage');
        expect(await transcript.reuse(['prompt'])).toBeNull();
        expect(await transcript.reuse(['prompt'])).toBeNull();
      }
      expect(store.read).toHaveBeenCalledTimes(4);
      store.read.mockRejectedValueOnce(new Error('storage unavailable'));
      await expect(sceneRecovery(store, 1, 'stage').reuse(['prompt'])).rejects.toThrow(
        'storage unavailable',
      );
    });

    it.each([true, false])(
      'stops offering a late recovery plan after its clock history expires (legacy %s)',
      async (legacy) => {
        const { generation } = await freshModules();
        const { openRecovery, recoverySummary } =
          await import('@/lib/server/teaching-package/whiteboard-episode/recovery');
        const req = {
          ...baseRequest(),
          requestDigest: 'f'.repeat(64),
          teachingMode: 'whiteboard' as const,
        };
        const { attempt } = await generation.startGenerationAttempt(txPool(), req);
        await pool.query(
          "UPDATE teaching_package_generation_attempts SET status='running' WHERE id=$1",
          [attempt.id],
        );
        if (legacy)
          await pool.query(
            "DELETE FROM teaching_whiteboard_recovery WHERE attempt_id=$1 AND part='generation-budget:v1'",
            [attempt.id],
          );
        const { recovery } = await openRecovery(qp(), attempt, 'source');
        const deadline = attempt.createdAt + 7 * 86400_000;
        const now = vi.spyOn(Date, 'now').mockReturnValue(attempt.createdAt + 60000);
        try {
          await recovery.save('plan', JSON.stringify({ outlines: [{ id: 'one' }] }));
          await generation.failGenerationAttempt(txPool(), attempt.id, 'interrupted');
          expect((await recoverySummary(qp(), attempt.id))?.expiresAt).toBe(deadline);
          now.mockReturnValue(deadline);
          expect(await recoverySummary(qp(), attempt.id)).toBeUndefined();
          await expect(
            generation.startGenerationAttempt(txPool(), {
              ...req,
              resumeFailedAttemptId: attempt.id,
            }),
          ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
        } finally {
          now.mockRestore();
        }
      },
    );

    it('reserves the whole whiteboard job across handoffs, concurrent speech, and a failed attempt resume', async () => {
      const { generation } = await freshModules();
      const { withBoardJob, reserveBoardWork } =
        await import('@/lib/server/teaching-package/whiteboard-episode/job-budget');
      const { openRecovery } =
        await import('@/lib/server/teaching-package/whiteboard-episode/recovery');
      const req = {
        ...baseRequest(),
        requestDigest: 'f'.repeat(64),
        teachingMode: 'whiteboard' as const,
      };
      const { attempt } = await generation.startGenerationAttempt(txPool(), req);
      let now = attempt.createdAt;
      const claim = async (id: string) => {
        const token = randomUUID();
        await pool.query(
          "UPDATE teaching_package_generation_attempts SET status='running',run_claim_id=$2 WHERE id=$1",
          [id, token],
        );
        return { db: qp(), tenant: TENANT, id, claim: token, clock: () => now };
      };
      const a = await claim(attempt.id);
      // A queued build from the earlier release has no clock yet.
      await pool.query(
        "DELETE FROM teaching_whiteboard_recovery WHERE attempt_id=$1 AND part='generation-budget:v1'",
        [attempt.id],
      );
      now += 60000;
      const recovery = await openRecovery(qp(), attempt, 'source', undefined, false, a.claim);
      await recovery.recovery.save('plan', JSON.stringify({ outlines: [{ id: 'one' }] }));
      const reserve = (job: typeof a) =>
        withBoardJob(job, () => reserveBoardWork({ kind: 'model', timeoutMs: 120000 }));
      expect(await reserveBoardWork({ kind: 'speech', timeoutMs: 120000 })).toBeUndefined();
      const held = await reserve(a);
      const b = await claim(attempt.id);
      await expect(held!.confirm()).rejects.toMatchObject({ code: 'STALE_STATE' });
      await expect(reserve(a)).rejects.toMatchObject({ code: 'STALE_STATE' });
      await Promise.all([
        reserve(b),
        withBoardJob(b, () => reserveBoardWork({ kind: 'speech', timeoutMs: 30000 })),
      ]);
      const { rows } = await pool.query(
        "SELECT payload FROM teaching_whiteboard_recovery WHERE attempt_id=$1 AND part='generation-budget:v1'",
        [attempt.id],
      );
      expect(JSON.parse((rows[0] as { payload: string }).payload).calls.sort()).toEqual([
        'model',
        'model',
        'speech',
      ]);
      await pool.query(
        'UPDATE teaching_package_generation_attempts SET run_claim_id=NULL WHERE id=$1',
        [attempt.id],
      );
      await generation.failGenerationAttempt(txPool(), attempt.id, 'interrupted');
      const next = await generation.startGenerationAttempt(txPool(), {
        ...req,
        resumeFailedAttemptId: attempt.id,
      });
      const c = await claim(next.attempt.id);
      now += 40 * 60_000;
      const delay = await reserve(c);
      now--;
      await expect(reserve(c)).rejects.toMatchObject({ code: 'WB_WRITER_TIME' });
      await expect(reserve(c)).rejects.toMatchObject({ reasonCode: 'WB_WRITER_CLOCK' });
      expect(() => delay!.ready()).toThrow(
        expect.objectContaining({ reasonCode: 'WB_WRITER_CLOCK' }),
      );
      now += 2;
      expect(() => delay!.ready()).toThrow('WB_WRITER_TIME');
      await expect(reserve(c)).rejects.toMatchObject({ code: 'WB_WRITER_TIME' });
      const { callLLM } = await import('@/lib/ai/llm');
      const fetchStub = vi.fn().mockRejectedValue(new Error('unexpected dispatch'));
      vi.stubGlobal('fetch', fetchStub);
      try {
        await withBoardJob(c, async () => {
          await expect(
            callLLM({ model: {} as never, prompt: 'test' }, 'test'),
          ).rejects.toMatchObject({ code: 'WB_WRITER_TIME' });
          now += 120000;
          await expect(
            reserveBoardWork({ kind: 'speech', timeoutMs: 30000 }),
          ).rejects.toMatchObject({ code: 'WB_WRITER_TIME' });
        });
        expect(fetchStub).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('fences the shared writer allowance across competing sections and a worker handoff', async () => {
      const { generation } = await freshModules();
      const { openRecovery } =
        await import('@/lib/server/teaching-package/whiteboard-episode/recovery');
      const { writerAllowance, reserveWriterRetry, beginWriterDispatch } =
        await import('@/lib/server/teaching-model/whiteboard-dispatch');
      const { attempt } = await generation.startGenerationAttempt(txPool(), {
        ...baseRequest(),
        requestDigest: 'b'.repeat(64),
      });
      const claim = async (revision?: number) => {
        const id = randomUUID();
        await pool.query(
          "UPDATE teaching_package_generation_attempts SET status='running',run_claim_id=$2 WHERE id=$1",
          [attempt.id, id],
        );
        return (await openRecovery(qp(), attempt, 'source', undefined, true, id, revision))
          .recovery;
      };
      const a = await claim();
      const ids = ['a', 'b', 'c'];
      const spend = writerAllowance(ids, a.reserveWriter!(0));
      const delivered = vi.fn(async () => 'ok');
      const send = async () => {
        await beginWriterDispatch();
        return delivered();
      };
      await spend(0, 'episode', 'private', 'instruction', async () => {
        await beginWriterDispatch();
        expect(await reserveWriterRetry()).toBe(true);
        return send();
      });
      await spend(1, 'episode', 'private', 'instruction', send);
      await spend(0, 'speech', 'private', 'edit', send);
      const b = await claim();
      await expect(spend(1, 'coordinate', 'private', 'correction', send)).rejects.toMatchObject({
        code: 'STALE_STATE',
      });
      const again = writerAllowance(ids, b.reserveWriter!(0));
      const results = await Promise.allSettled([
        again(0, 'speech', 'private', 'edit2', send),
        again(1, 'coordinate', 'private', 'correction', send),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.find((r) => r.status === 'rejected')).toMatchObject({
        reason: { code: 'WB_WRITER_EXHAUSTED' },
      });
      await again(2, 'episode', 'private', 'instruction', send);
      const raw = (await b.read('dispatch:0'))!;
      expect(raw).not.toContain('private');
      expect(JSON.parse(raw).calls).toHaveLength(6);
      expect(delivered).toHaveBeenCalledTimes(5);
      await expect(
        writerAllowance(['changed'], b.reserveWriter!(0))(0, 'episode', 'private', 'other', send),
      ).rejects.toThrow(/Incompatible/);
      await pool.query(
        "UPDATE teaching_whiteboard_recovery SET checksum='bad' WHERE attempt_id=$1 AND part='dispatch:0'",
        [attempt.id],
      );
      await expect(again(2, 'speech', 'private', 'edit', send)).rejects.toMatchObject({
        code: 'STALE_STATE',
      });
      const resumed = await claim(7);
      await writerAllowance(ids, resumed.reserveWriter!(0))(
        2,
        'episode',
        'private',
        'corrected',
        send,
      );
      const handoff = await claim(7);
      expect(JSON.parse((await handoff.read('dispatch:0:resume:7'))!).calls).toHaveLength(1);
      expect(delivered).toHaveBeenCalledTimes(6);
    });

    it('fences checkpoint edits and reads after a worker handoff without changing reusable inputs', async () => {
      const { generation } = await freshModules();
      const { openRecovery, sceneRecovery } =
        await import('@/lib/server/teaching-package/whiteboard-episode/recovery');
      const { attempt } = await generation.startGenerationAttempt(txPool(), {
        ...baseRequest(),
        requestDigest: 'b'.repeat(64),
      });
      const claim = async () => {
        const id = randomUUID();
        await pool.query(
          "UPDATE teaching_package_generation_attempts SET status='running',run_claim_id=$2 WHERE id=$1",
          [attempt.id, id],
        );
        return id;
      };
      const a = await claim();
      const before = (await openRecovery(qp(), attempt, 'source', undefined, true, a)).recovery;
      await before.save('scene:1', 'saved');
      const pending = sceneRecovery(before, 1, 'old');
      pending.record(['prepared'], 'late');
      const b = await claim();
      const after = (await openRecovery(qp(), attempt, 'source', undefined, true, b)).recovery;
      expect(await after.read('scene:1')).toBe('saved');
      await after.save('scene:1', 'replacement');
      for (const operation of [
        () => before.read('scene:1'),
        () => before.save('scene:1', 'late'),
        () => before.discard('scene:1'),
        () => pending.commit(),
      ]) {
        await expect(operation()).rejects.toMatchObject({ code: 'STALE_STATE' });
      }
      const changed = (await openRecovery(qp(), attempt, 'changed', undefined, true, b)).recovery;
      await changed.discard('scene:1');
      expect(await after.read('scene:1')).toBe('replacement');
      await after.discard('scene:1');
      await after.discard('scene:1');
      expect(await after.read('scene:1')).toBeNull();
      await pool.query(
        "UPDATE teaching_package_generation_attempts SET status='failed' WHERE id=$1",
        [attempt.id],
      );
      await expect(after.save('scene:1', 'late')).rejects.toMatchObject({ code: 'STALE_STATE' });
    });

    it.each(['sections', 'liability', 'handoff', 'integrity', 'clock', 'wait'] as const)(
      'rehearses a shared writer budget across restarts (%s)',
      async (scenario) => {
        const { generation } = await freshModules();
        const { openRecovery } =
          await import('@/lib/server/teaching-package/whiteboard-episode/recovery');
        const { replayReservation, reservationPart } =
          await import('../../scripts/whiteboard-writer-reservations');
        const { attempt } = await generation.startGenerationAttempt(txPool(), {
          ...baseRequest(),
          requestDigest: 'b'.repeat(64),
        });
        const claim = randomUUID();
        const switchOwner = (owner: string) =>
          pool.query(
            "UPDATE teaching_package_generation_attempts SET status='running',run_claim_id=$2 WHERE id=$1",
            [attempt.id, owner],
          );
        await switchOwner(claim);
        const recovery = (await openRecovery(qp(), attempt, 'source', undefined, true, claim))
          .recovery;
        let now = 1000;
        const pin = 'c'.repeat(64);
        const job = {
          startedAt: now,
          hostDeadline: now + 2700000,
          lastChange: now,
          otherMicros: scenario === 'liability' ? 3750000 : 2000000,
          scenes: [
            { pin, sections: 2 },
            { pin: 'b'.repeat(64), sections: 1 },
          ],
          calls: [],
        };
        await recovery.save(reservationPart, JSON.stringify(job));
        type Command = Parameters<typeof replayReservation>[5];
        const apply = (cmd: Command, owner = claim, scope = 'source') =>
          replayReservation(
            nodePostgresTransaction(txPool()),
            attempt,
            scope,
            owner,
            () => now,
            cmd,
          );
        const first = {
          scene: 0,
          id: randomUUID(),
          pin,
          section: 0,
          request: 'e'.repeat(64),
          kind: 'initial' as const,
        };
        const second = { ...first, id: randomUUID(), scene: 1, pin: 'b'.repeat(64) };
        const reserve = {
          waitMs: scenario === 'wait' ? 10000 : 0,
          remainingWorkMs: 0,
          remainingWorkMicros: 1000000,
          boundMicros: 250000,
        };
        const begin = { ...first, status: 'owned' as const, reserve };
        const other = { ...begin, ...second };
        const timeout = { result: 'timeout' as const, actualMicros: null };
        const retry = () => ({ ...begin, kind: 'transport' as const, id: randomUUID() });
        const settle = { ...first, settle: timeout };
        expect(await apply(begin)).toBe('reserved');
        // A lost commit reply followed by another handle never creates a second permit.
        expect(await apply(begin)).toBe('duplicate');
        expect(await apply({ ...other, id: first.id })).toBe('duplicate');
        expect(await apply(retry())).toBe('already_claimed');
        if (scenario === 'sections') {
          expect(await apply(settle)).toBe('settled');
          expect(await apply(settle)).toBe('duplicate');
          for (let n = 0; n < 3; n++) {
            const call = retry();
            expect(await apply(call)).toBe('reserved');
            expect(await apply({ ...first, kind: call.kind, id: call.id, settle: timeout })).toBe(
              'settled',
            );
          }
          expect(await apply(retry())).toBe('exhausted');
          expect(await apply({ ...begin, section: 1, id: randomUUID() })).toBe('reserved');
          expect(await apply(other)).toBe('reserved');
          const saved = JSON.parse((await recovery.read(reservationPart))!);
          expect(saved.calls).toHaveLength(6);
          expect(saved.calls.filter((c: { scene: number }) => c.scene === 0)).toHaveLength(5);
        } else if (scenario === 'liability') {
          expect(await apply(other)).toBe('cost');
          expect(await apply({ ...second, settle: timeout, id: first.id })).toBe('incompatible');
          expect(
            await apply({ ...first, settle: { result: 'succeeded', actualMicros: 100000 } }),
          ).toBe('settled');
          expect(await apply({ ...other, reserve: { ...reserve, boundMicros: 150001 } })).toBe(
            'cost',
          );
          expect(await apply({ ...other, reserve: { ...reserve, boundMicros: 150000 } })).toBe(
            'reserved',
          );
          expect(
            await apply({ ...second, settle: { result: 'timeout', actualMicros: 150001 } }),
          ).toBe('overrun');
          expect(
            await apply({
              ...begin,
              id: randomUUID(),
              section: 1,
              reserve: { ...reserve, remainingWorkMicros: 0 },
            }),
          ).toBe('cost');
        } else if (scenario === 'handoff') {
          const successor = randomUUID();
          await switchOwner(successor);
          expect(await apply(settle)).toBe('ownership_lost');
          expect(await apply(settle, successor)).toBe('ownership_lost');
          expect(await apply(retry(), successor)).toBe('already_claimed');
          expect(await apply(other, successor)).toBe('reserved');
        } else if (scenario === 'wait') {
          expect(await apply(settle)).toBe('early');
          now += 130000;
          expect(await apply(settle)).toBe('settled');
          expect(await apply(other)).toBe('reserved');
          now += 130001;
          expect(await apply({ ...second, settle: timeout })).toBe('late');
        } else if (scenario === 'integrity') {
          for (const status of ['fits', 'reserved'])
            expect(await apply({ ...other, status } as Command)).toBe('incompatible');
          expect(await apply({ ...other, settle: timeout })).toBe('incompatible');
          const original = JSON.parse((await recovery.read(reservationPart))!);
          await recovery.save(
            reservationPart,
            JSON.stringify({ ...original, calls: [...original.calls, ...original.calls] }),
          );
          expect(await apply(other)).toBe('unavailable');
          await recovery.save(reservationPart, JSON.stringify(original));
          expect(await apply(other, claim, 'new source')).toBe('unavailable');
          expect(await apply({ ...other, pin })).toBe('incompatible');
          expect(await apply({ ...other, status: 'cancelled' })).toBe('cancelled');
          await pool.query(
            "UPDATE teaching_whiteboard_recovery SET payload='corrupt' WHERE part=$1",
            [reservationPart],
          );
          expect(await apply(other)).toBe('unavailable');
          await recovery.save(reservationPart, '{}');
          expect(await apply(other)).toBe('unavailable');
        } else {
          now--;
          expect(await apply(other)).toBe('clock_invalid');
          now = job.startedAt + 120001;
          expect(await apply(settle)).toBe('late');
          expect(await apply(retry())).toBe('already_claimed');
          now = job.hostDeadline - 239999;
          expect(await apply(other)).toBe('deadline');
        }
      },
    );

    it('isolates recovery by attempt, rejects drift, rebinds assets and expires checkpoints', async () => {
      const { generation } = await freshModules();
      const { openRecovery, sceneRecovery, recoverySummary, cleanRecovery } =
        await import('@/lib/server/teaching-package/whiteboard-episode/recovery');
      const req = { ...baseRequest(), requestDigest: 'b'.repeat(64) };
      const start = async (request: typeof req & { resumeFailedAttemptId?: string }) => {
        const { attempt } = await generation.startGenerationAttempt(txPool(), request);
        await pool.query(
          "UPDATE teaching_package_generation_attempts SET status='running' WHERE id=$1",
          [attempt.id],
        );
        return attempt;
      };
      const first = await start(req);
      const a = await openRecovery(qp(), first, 'source');
      await a.recovery.save('plan', JSON.stringify({ outlines: [{ id: 'axis' }] }));
      const scene = sceneRecovery(a.recovery, 1, 'old');
      scene.record(
        ['prior', '/api/classroom-media/old/media/a'],
        '/api/classroom-media/old/media/a',
      );
      await scene.commit();
      const resumed = await openRecovery(qp(), first, 'source', undefined, true);
      expect(await resumed.recovery.read('scene:1')).toBeTruthy();
      const stale = await openRecovery(qp(), first, 'changed', undefined, true);
      expect(await stale.recovery.read('scene:1')).toBeNull();
      await generation.failGenerationAttempt(txPool(), first.id, 'disconnected');
      expect(await recoverySummary(qp(), first.id)).toMatchObject({ scenes: 1 });
      const retry = { ...req, resumeFailedAttemptId: first.id };
      await expect(start({ ...retry, requestDigest: 'c'.repeat(64) })).rejects.toMatchObject({
        code: 'INVALID_REQUEST',
      });
      // A second interruption during acquisition must not orphan the first checkpoint.
      const interrupted = await start(retry);
      expect(await recoverySummary(qp(), interrupted.id)).toMatchObject({ scenes: 1 });
      expect(await recoverySummary(qp(), first.id)).toBeUndefined();
      await generation.failGenerationAttempt(txPool(), interrupted.id, 'connection lost');
      const second = await start({ ...retry, resumeFailedAttemptId: interrupted.id });
      await expect(openRecovery(qp(), second, 'changed', interrupted.id)).rejects.toMatchObject({
        code: 'INVALID_REQUEST',
      });
      const b = await openRecovery(qp(), second, 'source', interrupted.id);
      expect(b.plan?.outlines[0]?.id).toBe('axis');
      const restored = sceneRecovery(b.recovery, 1, 'new');
      expect(await restored.reuse(['changed'])).toBeNull();
      expect(await restored.reuse(['prior', '/api/classroom-media/new/media/a'])).toBe(
        '/api/classroom-media/new/media/a',
      );
      await pool.query(
        "UPDATE teaching_whiteboard_recovery SET payload='corrupt' WHERE part='scene:1'",
      );
      expect(await b.recovery.read('scene:1')).toBeNull();
      await pool.query('UPDATE teaching_whiteboard_recovery SET expires_at=0');
      await cleanRecovery(qp());
      expect(await recoverySummary(qp(), second.id)).toBeUndefined();
    });

    it('binds the isolated evaluation to one pinned command and keeps its spend state private', async () => {
      const { startGenerationAttempt } = await import('@/lib/server/teaching-package/generation');
      const requestDigest = 'a'.repeat(64);
      vi.stubEnv('DATABASE_URL', 'postgresql://unused@127.0.0.1:1/openmaic_wave3_lesson214');
      vi.stubEnv('ASSET_S3_BUCKET', '');
      vi.stubEnv('WAVE3_LESSON214_EVALUATION', undefined);

      const request = {
        tenantId: '7',
        learningItem: { type: 'lesson' as const, id: '214' },
        teachingModel: { key: 'g5', version: 'g5.v16' },
        generation: {
          requirement: 'Teach one lesson',
          enableTTS: true,
          agentMode: 'default' as const,
        },
        actorRef: '5',
        requestId: 'fixture-command',
        requestDigest,
        contentResource: { id: 'approved-resource', mimeType: 'application/pdf' },
        teachingSkillsContract: 'teaching_skills.v1',
        teachingMode: 'whiteboard' as const,
        resolvedTeachingMode: 'whiteboard' as const,
      };

      await expect(startGenerationAttempt(qp(), request)).rejects.toMatchObject({
        code: 'INTEGRATION_NOT_CONFIGURED',
      });
      vi.stubEnv(
        'WAVE3_LESSON214_EVALUATION',
        JSON.stringify({
          requestDigest,
          actorRef: '5',
          limitMicros: 8,
          requestBoundsMicros: {
            '["model","fixture","fixture:model"]': 3,
            '["tts","fixture","fixture-model","fixture-voice"]': 2,
          },
        }),
      );
      await expect(
        startGenerationAttempt(qp(), { ...request, actorRef: '6' }),
      ).rejects.toMatchObject({
        code: 'INVALID_REQUEST',
      });
      await expect(
        startGenerationAttempt(qp(), { ...request, requestDigest: 'b'.repeat(64) }),
      ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });

      const { attempt, created } = await startGenerationAttempt(qp(), request);
      expect(created).toBe(true);
      expect(attempt.inputSnapshot).not.toHaveProperty('evaluationSpend');
      const { rows } = await pool.query(
        `SELECT input_snapshot ? 'evaluationSpend' AS guarded
           FROM teaching_package_generation_attempts WHERE id = $1`,
        [attempt.id],
      );
      expect(rows).toEqual([{ guarded: true }]);
      const replay = await startGenerationAttempt(qp(), request);
      expect(replay).toMatchObject({ attempt: { id: attempt.id }, created: false });

      await pool.query(
        `UPDATE teaching_package_generation_attempts SET status = 'failed' WHERE id = $1`,
        [attempt.id],
      );
      await expect(
        startGenerationAttempt(qp(), { ...request, requestId: 'new-command' }),
      ).rejects.toMatchObject({
        code: 'IDEMPOTENCY_CONFLICT',
      });
    });

    it('writes the concrete mode to the version read and generation webhook for each Stage binding', async () => {
      const { readAttempt, readVersion } = await import('@/lib/persistence/teaching-package');
      const request = baseRequest({
        teachingMode: 'automatic',
        resolvedTeachingMode: 'whiteboard',
      });
      mockSuccessfulGeneration('whiteboard');
      const { attempt } = await startAndRun(request);
      const completed = await readAttempt(qp(), attempt.id, { tenantId: TENANT });
      const versionId = completed!.versionId!;

      const readEventVersions = async () => {
        const { rows } = await pool.query(
          `SELECT payload FROM teaching_package_webhook_deliveries
            WHERE event_type = 'teaching_package.generation_succeeded' ORDER BY sequence`,
        );
        return rows.map((row) => (row as { payload: { version: unknown } }).payload.version);
      };

      expect(await readVersion(qp(), versionId, { tenantId: TENANT })).toMatchObject({
        teachingMode: 'whiteboard',
      });
      expect((await readEventVersions()).at(-1)).toMatchObject({
        id: versionId,
        teachingMode: 'whiteboard',
      });

      const rebuild = {
        tenantId: TENANT,
        learningItem: request.learningItem,
        teachingModel: request.teachingModel,
        generation: { requirement: 'Rebuild the same version' },
        versionId,
        actorRef: 'actor-2',
      };
      mockSuccessfulGeneration();
      await startAndRun({ ...rebuild, teachingMode: 'slide', resolvedTeachingMode: 'slide' });
      expect(await readVersion(qp(), versionId, { tenantId: TENANT })).toMatchObject({
        teachingMode: 'slide',
      });
      expect((await readEventVersions()).at(-1)).toMatchObject({
        id: versionId,
        teachingMode: 'slide',
      });

      await startAndRun(rebuild);
      expect(await readVersion(qp(), versionId, { tenantId: TENANT })).not.toHaveProperty(
        'teachingMode',
      );
      const legacyVersion = (await readEventVersions()).at(-1);
      expect(legacyVersion).toMatchObject({ id: versionId });
      expect(legacyVersion).not.toHaveProperty('teachingMode');
    });

    it('creates v1 draft linked to the persisted stage, with the created event', async () => {
      const request = baseRequest();
      const queries = vi.spyOn(pool, 'query');
      const { attempt } = await startAndRun(request);
      expect(queries.mock.calls.some(([sql]) => sql.includes('evaluationSpend'))).toBe(false);

      const after = (await (
        await import('@/lib/persistence/teaching-package')
      ).readAttempt(qp(), attempt.id, { tenantId: TENANT }))!;
      expect(after.status).toBe('succeeded');
      expect(after.kind).toBe('initial');
      expect(after.versionId).toMatch(/^tpv-/);
      expect(after.producedStageId).toBe(after.stageId);
      expect(after.producedStageId).toMatch(/^stage-/);

      const { readVersion } = await import('@/lib/persistence/teaching-package');
      const version = (await readVersion(qp(), after.versionId!, { tenantId: TENANT }))!;
      expect(version).toMatchObject({
        version: 1,
        status: 'draft',
        currentStageId: after.stageId,
        currentAttemptId: attempt.id,
        teachingModel: { key: 'g5', version: 'g5.v1' },
      });

      const { listReviewEvents } = await import('@/lib/persistence/teaching-package');
      const events = await listReviewEvents(qp(), version.id);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        eventType: 'created',
        toStatus: 'draft',
        actorRef: 'actor-1',
        data: { attemptId: attempt.id, stageId: after.stageId },
      });
    });

    it('passes Kafuo’s generation object through unchanged with baseUrl empty', async () => {
      const generation = executionInput();
      await startAndRun(baseRequest({ generation }));

      expect(mocks.generateClassroom).toHaveBeenCalledTimes(1);
      const [input, options] = mocks.generateClassroom.mock.calls[0]!;
      expect(input).toEqual(generation);
      // The non-Kafuo path never adds a subject: only Kafuo carries one.
      expect(input).not.toHaveProperty('subjectCode');
      expect(options.baseUrl).toBe('');
      expect(options.persistence).toBeDefined();
    });

    it('normalizes narration so audioId is the concrete media path', async () => {
      const request = baseRequest({ generation: { ...executionInput(), enableTTS: true } });
      const { attempt } = await startAndRun(request);

      const { getOwnerScopedDocumentStore } =
        await import('@/lib/server/agent-runtime/owner-scoped-documents');
      const { TEACHING_PACKAGE_STAGE_OWNER } = await import('@/lib/server/teaching-package/owner');
      const store = await getOwnerScopedDocumentStore(TEACHING_PACKAGE_STAGE_OWNER);
      const { readAttempt } = await import('@/lib/persistence/teaching-package');
      const stageId = (await readAttempt(qp(), attempt.id, { tenantId: TENANT }))!.stageId!;
      const document = await store.loadDocument(stageId);
      expect(document).not.toBeNull();
      const action = document!.scenes[0]!.actions![0]! as {
        audioId?: string;
        audioUrl?: string;
      };
      expect(action.audioUrl).toMatch(/^\/api\/classroom-media\/[^/]+\/audio\/.+\.mp3$/);
      expect(action.audioId).toBe(action.audioUrl);
    });

    it('stores media paths verbatim and keeps the model lineage', async () => {
      const { attempt } = await startAndRun(baseRequest());
      const { readAttempt, readVersion } = await import('@/lib/persistence/teaching-package');
      const after = (await readAttempt(qp(), attempt.id, { tenantId: TENANT }))!;
      const version = (await readVersion(qp(), after.versionId!, { tenantId: TENANT }))!;

      const { getOwnerScopedDocumentStore } =
        await import('@/lib/server/agent-runtime/owner-scoped-documents');
      const { TEACHING_PACKAGE_STAGE_OWNER } = await import('@/lib/server/teaching-package/owner');
      const store = await getOwnerScopedDocumentStore(TEACHING_PACKAGE_STAGE_OWNER);
      const document = await store.loadDocument(after.stageId!);
      const slide = document!.scenes[0] as {
        content: { canvas: { elements: Array<{ src?: string }> } };
      };
      expect(slide.content.canvas.elements[0]!.src).toBe(
        `/api/classroom-media/${after.stageId}/media/generated-abc1.png`,
      );
      expect(version.teachingModel).toEqual({ key: 'g5', version: 'g5.v1' });
      expect(after.teachingModel).toEqual({ key: 'g5', version: 'g5.v1' });
    });

    it('fails without creating a version or any live stage when generation throws', async () => {
      mocks.generateClassroom.mockRejectedValue(new Error('provider exploded'));
      const request = baseRequest();
      const { attempt } = await startAndRun(request);

      const { readAttempt } = await import('@/lib/persistence/teaching-package');
      const after = (await readAttempt(qp(), attempt.id, { tenantId: TENANT }))!;
      expect(after.status).toBe('failed');
      expect(after.error).toContain('provider exploded');
      expect(after.versionId).toBeNull();
      expect(after.stageId).toBeNull();
      const live = await pool.query(
        `SELECT COUNT(*)::int AS n FROM stage_meta WHERE deleted_at IS NULL`,
      );
      expect((live.rows[0] as { n: number }).n).toBe(0);
    });

    it.each(['progress', 'failure', 'binding', 'cleanup'])(
      'ignores stale worker %s after a new claim on the same attempt',
      async (action) => {
        const { generation } = await freshModules();
        const { attempt } = await generation.startGenerationAttempt(txPool(), baseRequest());
        const { claimQueuedAttemptForRun, readAttemptById, recordRunningProgress } =
          await import('@/lib/persistence/teaching-package');
        const owner = (await claimQueuedAttemptForRun(qp(), attempt.id, Date.now()))!;
        const { createTeachingPackagePersistenceSink } =
          await import('@/lib/server/teaching-package/stage-persistence-sink');
        const sink = createTeachingPackagePersistenceSink(attempt.id);
        const stage = await sink.reserve(
          (id) => ({ id, name: 'fixture', createdAt: 1, updatedAt: 1 }) as never,
        );
        await sink.persist(
          {
            ...stage,
            scenes: [slideSceneWithMedia(stage.id)] as never,
            outlines: [OUTLINE] as never,
          },
          '',
        );
        await seedStageMediaDir(stage.id);
        const next = randomUUID();
        const takeOver = () =>
          pool.query(
            'UPDATE teaching_package_generation_attempts SET run_claim_id=$2 WHERE id=$1',
            [attempt.id, next],
          );
        if (action !== 'cleanup') await takeOver();
        if (action === 'progress') {
          expect(
            await recordRunningProgress(qp(), attempt.id, { progress: 99 }, owner.runClaimId),
          ).toBe(false);
        } else if (action === 'failure') {
          await generation.failGenerationAttempt(txPool(), attempt.id, 'late', {
            runClaimId: owner.runClaimId,
          });
        } else {
          let rollbacks = 0;
          const connect = pool.connect.bind(pool);
          if (action === 'cleanup') {
            vi.spyOn(pool, 'connect').mockImplementation(async () => {
              const client = await connect();
              return {
                ...client,
                query: async (sql: string, params?: unknown[]) => {
                  if (sql === 'COMMIT' && rollbacks < 2) throw new Error('binding interrupted');
                  const result = await client.query(sql, params);
                  if (sql === 'ROLLBACK' && ++rollbacks === 2) await takeOver();
                  return result;
                },
              };
            });
          }
          await generation.completeGenerationAttempt(txPool(), attempt.id, stage.id, {
            runClaimId: owner.runClaimId,
          });
          if (action === 'cleanup') expect(rollbacks).toBe(2);
        }
        expect(await readAttemptById(qp(), attempt.id)).toMatchObject({
          status: 'running',
          error: null,
          versionId: null,
        });
        expect((await pool.query('SELECT id FROM teaching_package_versions')).rows).toEqual([]);
        expect(
          (await pool.query('SELECT event_type FROM teaching_package_webhook_deliveries')).rows,
        ).toEqual([]);
        expect(await liveStageIds()).toEqual([stage.id]);
        expect(await mediaDirExists(stage.id)).toBe(true);
        expect(await recordRunningProgress(qp(), attempt.id, { progress: 50 }, next)).toBe(true);
        expect(
          await generation.completeGenerationAttempt(txPool(), attempt.id, stage.id, {
            runClaimId: next,
          }),
        ).toMatchObject({ status: 'succeeded' });
      },
    );

    it.each(['lost reply', 'before commit', 'unavailable reconciliation', 'borrowed reservation'])(
      'protects the binding and media on %s',
      async (fault) => {
        const { generation } = await freshModules();
        const { attempt } = await generation.startGenerationAttempt(txPool(), baseRequest());
        const { claimQueuedAttemptForRun, readAttemptById } =
          await import('@/lib/persistence/teaching-package');
        const owner = (await claimQueuedAttemptForRun(qp(), attempt.id, Date.now()))!;
        const { createTeachingPackagePersistenceSink } =
          await import('@/lib/server/teaching-package/stage-persistence-sink');
        const sink = createTeachingPackagePersistenceSink(attempt.id);
        const reserved = await sink.reserve(
          (id) => ({ id, name: 'fixture', createdAt: 1, updatedAt: 1 }) as never,
        );
        const { id } = reserved;
        await sink.persist(
          { ...reserved, scenes: [slideSceneWithMedia(id)] as never, outlines: [OUTLINE] as never },
          '',
        );
        await seedStageMediaDir(id);
        let commits = 0;
        const faulty = {
          query: pool.query.bind(pool),
          connect: async () => {
            if (commits && fault === 'unavailable reconciliation') throw Error('offline');
            return {
              release() {},
              query: async (sql: string, params?: unknown[]) => {
                if (sql === 'COMMIT') {
                  ++commits;
                  if (commits === 1 || (fault === 'borrowed reservation' && commits === 2)) {
                    if (fault === 'lost reply') await pool.query(sql, params);
                    throw Error('interrupted');
                  }
                }
                return pool.query(sql, params);
              },
            };
          },
        } as unknown as ConnectableQueryable;
        const outcome = generation.completeGenerationAttempt(faulty, attempt.id, id, {
          runClaimId: owner.runClaimId,
          preservedStageId: fault === 'borrowed reservation' ? id : undefined,
        });
        if (fault === 'borrowed reservation') await expect(outcome).rejects.toThrow('interrupted');
        else if (fault === 'unavailable reconciliation') await expect(outcome).resolves.toBeNull();
        else {
          await expect(outcome).resolves.toMatchObject({
            status: 'succeeded',
            producedStageId: id,
          });
          await generation.failGenerationAttempt(txPool(), attempt.id, 'late worker error');
          expect(await readAttemptById(qp(), attempt.id)).toMatchObject({ status: 'succeeded' });
          expect(
            (await pool.query('SELECT current_stage_id FROM teaching_package_versions')).rows,
          ).toEqual([{ current_stage_id: id }]);
          expect(
            (await pool.query('SELECT event_type FROM teaching_package_webhook_deliveries')).rows,
          ).toEqual([{ event_type: 'teaching_package.generation_succeeded' }]);
        }
        expect(await liveStageIds()).toEqual([id]);
        expect(await mediaDirExists(id)).toBe(true);
      },
    );

    it('tombstones the stage and fails the attempt when the completion transaction loses', async () => {
      const request = baseRequest();
      const { generation } = await freshModules();
      const started = await generation.startGenerationAttempt(txPool(), request);

      // A racing initial attempt wins v1 while this one is running: the
      // completion transaction then refuses and must tombstone our stage.
      const { insertVersion } = await import('@/lib/persistence/teaching-package');
      const racedStage = unique('stage');
      await pool.query(
        `INSERT INTO document_stages (id, name, created_at, updated_at, data)
         VALUES ($1, 'raced', 1, 1, '{}'::jsonb)`,
        [racedStage],
      );
      const { claimStageMeta } = await import('@/lib/persistence/stage-meta');
      const { TEACHING_PACKAGE_STAGE_OWNER } = await import('@/lib/server/teaching-package/owner');
      await claimStageMeta(qp(), racedStage, TEACHING_PACKAGE_STAGE_OWNER);
      await insertVersion(qp(), {
        id: 'tpv-raced',
        aggregate: { tenantId: TENANT, learningItem: request.learningItem },
        version: 1,
        status: 'draft',
        currentStageId: racedStage,
        teachingModel: { key: 'g5', version: 'g5.v1' },
        now: 1,
      });

      const { runner } = await freshModules();
      await runner.runGenerationAttempt(started.attempt.id, started.execution);

      const { readAttempt } = await import('@/lib/persistence/teaching-package');
      const after = (await readAttempt(qp(), started.attempt.id, { tenantId: TENANT }))!;
      expect(after.status).toBe('failed');
      // Our generated stage was tombstoned; only the racing stage stays live.
      expect(after.stageId).toBeNull();
      const live = await pool.query(
        `SELECT COUNT(*)::int AS n FROM stage_meta WHERE deleted_at IS NULL`,
      );
      expect((live.rows[0] as { n: number }).n).toBe(1);
    });
  });

  describe('lineage and snapshot safety', () => {
    it('persists neither the web-search key nor the pdf text, keeping flags', async () => {
      const { attempt } = await startAndRun(baseRequest());
      const raw = await pool.query(
        `SELECT input_snapshot::text AS snapshot
        FROM teaching_package_generation_attempts WHERE id = $1`,
        [attempt.id],
      );
      const snapshotText = (raw.rows[0] as { snapshot: string }).snapshot;
      expect(snapshotText).not.toContain('sk-super-secret-key-123');
      expect(snapshotText).not.toContain('PDFTEXTMARKERXYZ');
      // The requirement preview IS persisted by design; only the raw PDF body
      // and secrets are excluded.
      expect(snapshotText).toContain('REQMARKER');

      const { readAttempt } = await import('@/lib/persistence/teaching-package');
      const after = (await readAttempt(qp(), attempt.id, { tenantId: TENANT }))!;
      expect(after.inputSnapshot.generationOptions).toMatchObject({
        enableWebSearch: true,
        webSearchProviderId: 'tavily',
        webSearchModelId: 'search-model-x',
        enableImageGeneration: true,
        enableVideoGeneration: true,
        enableTTS: true,
        agentMode: 'generate',
      });
      expect(after.inputSnapshot.pdfContentSummary).toMatchObject({
        present: true,
        textLength: 'PDFTEXTMARKERXYZ full pdf body'.length,
        imageCount: 1,
      });
      expect(after.inputSnapshot.requirementPreview).toContain('Teach photosynthesis');
      expect(after.inputSnapshot.requirementDigest).toMatch(/^[0-9a-f]{64}$/);
      // The one runner-writable key was patched.
      expect(after.inputSnapshot.resolvedLlmModel).toBe('test:model');
    });

    it('rejects snapshots that carry secrets or raw source content at insert time', async () => {
      const { insertAttempt } = await import('@/lib/persistence/teaching-package');
      const base = {
        learningItem: { type: 'lesson' as const, id: 'li-insert' },
        teachingModel: { key: 'g5', version: 'g5.v1' },
        learningObjectives: [],
        contentUnitRefs: [],
        sourceRefs: [],
        generationContext: {},
        generationOptions: {},
        requirementDigest: '0'.repeat(64),
        requirementPreview: 'p',
        pdfContentSummary: null,
        requestedAt: 1,
      };
      await expect(
        insertAttempt(qp(), {
          id: 'tpa-bad-1',
          aggregate: { tenantId: TENANT, learningItem: base.learningItem },
          kind: 'initial',
          status: 'queued',
          requestedByActorRef: 'actor',
          teachingModel: base.teachingModel,
          inputSnapshot: { ...base, webSearchApiKey: 'sk-x' } as GenerationInputSnapshot,
          now: 1,
        }),
      ).rejects.toThrow(/webSearchApiKey/);
      await expect(
        insertAttempt(qp(), {
          id: 'tpa-bad-2',
          aggregate: { tenantId: TENANT, learningItem: base.learningItem },
          kind: 'initial',
          status: 'queued',
          requestedByActorRef: 'actor',
          teachingModel: base.teachingModel,
          inputSnapshot: { ...base, pdfContent: { text: 'raw' } } as GenerationInputSnapshot,
          now: 1,
        }),
      ).rejects.toThrow(/pdfContent/);
      await expect(
        insertAttempt(qp(), {
          id: 'tpa-bad-3',
          aggregate: { tenantId: TENANT, learningItem: base.learningItem },
          kind: 'initial',
          status: 'queued',
          requestedByActorRef: 'actor',
          teachingModel: base.teachingModel,
          inputSnapshot: {
            ...base,
            generationContext: { apiKey: 'x' },
          } as GenerationInputSnapshot,
          now: 1,
        }),
      ).rejects.toThrow(/secret/);
    });

    it('refuses secret-looking generationContext keys at request validation', async () => {
      const { generation } = await freshModules();
      await expect(
        generation.startGenerationAttempt(
          txPool(),
          baseRequest({ generationContext: { apiToken: 'x' } }),
        ),
      ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    });

    it('refuses updateAttempt on producedStageId', async () => {
      const { attempt } = await startAndRun(baseRequest());
      const { updateAttempt } = await import('@/lib/persistence/teaching-package');
      await expect(
        updateAttempt(qp(), attempt.id, { producedStageId: 'stage-forged' } as never),
      ).rejects.toThrow(/producedStageId/);
    });
  });

  describe('regeneration', () => {
    async function seedInitialDraft() {
      const request = baseRequest();
      const started = await startAndRun(request);
      return { request, first: started.attempt };
    }

    it('keeps the exact other-mode Stage and media, and changes only the successfully regenerated mode', async () => {
      const { request, first } = await seedInitialDraft();
      const { readAttempt, readVersion, readComparisonCandidates } =
        await import('@/lib/persistence/teaching-package');
      const stageA = (await readAttempt(qp(), first.id, { tenantId: TENANT }))!.stageId!;
      const versionId = (await readAttempt(qp(), first.id, { tenantId: TENANT }))!.versionId!;
      const scope = { tenantId: TENANT, learningItem: request.learningItem };
      expect(await readComparisonCandidates(qp(), scope)).toEqual([]);
      const store = await teachingPackageStoreAsync();
      await store.putScene(stageA, makeSlideScene('scene-2', stageA, 2));
      const revisionA = (await readStageFreshnessManifest(stageA, qp())).rev;
      await seedStageMediaDir(stageA);

      const rebuild = {
        ...request,
        versionId,
        teachingMode: 'whiteboard' as const,
        resolvedTeachingMode: 'whiteboard' as const,
      };
      mockSuccessfulGeneration('whiteboard');
      const { attempt: second } = await startAndRun(rebuild);
      const stageB = (await readAttempt(qp(), second.id, { tenantId: TENANT }))!.stageId!;
      const revisionB = (await readStageFreshnessManifest(stageB, qp())).rev;
      const slide = {
        teachingMode: 'slide',
        versionId,
        versionNumber: 1,
        stageId: stageA,
        revision: revisionA,
      };
      const whiteboard = {
        teachingMode: 'whiteboard',
        versionId,
        versionNumber: 1,
        stageId: stageB,
        revision: revisionB,
      };
      const eventData = async () => {
        const result = await pool.query(
          `SELECT payload FROM teaching_package_webhook_deliveries
           WHERE event_type = 'teaching_package.generation_succeeded' ORDER BY sequence`,
        );
        return result.rows.map((row) => (row as { payload: Record<string, unknown> }).payload);
      };
      expect((await eventData())[0]).not.toHaveProperty('comparisonCandidates');
      expect((await eventData()).at(-1)?.comparisonCandidates).toEqual([slide, whiteboard]);
      await expect(liveStageIds()).resolves.toEqual([stageA, stageB].sort());
      await expect(mediaDirExists(stageA)).resolves.toBe(true);
      await expect(store.loadDocument(stageA)).resolves.not.toBeNull();
      await expect(store.deleteDocument(stageA)).rejects.toMatchObject({ reason: 'package-owned' });

      mocks.generateClassroom.mockRejectedValueOnce(new Error('generation failed'));
      await startAndRun(rebuild);
      expect(await readComparisonCandidates(qp(), scope)).toEqual([slide, whiteboard]);
      expect((await readVersion(qp(), versionId, { tenantId: TENANT }))?.currentStageId).toBe(
        stageB,
      );

      mockSuccessfulGeneration();
      const { attempt: third } = await startAndRun({
        ...rebuild,
        teachingMode: 'slide',
        resolvedTeachingMode: 'slide',
      });
      const stageC = (await readAttempt(qp(), third.id, { tenantId: TENANT }))!.stageId!;
      const revisionC = (await readStageFreshnessManifest(stageC, qp())).rev;
      expect((await eventData()).at(-1)?.comparisonCandidates).toEqual([
        { ...slide, stageId: stageC, revision: revisionC },
        whiteboard,
      ]);
      await expect(liveStageIds()).resolves.toEqual([stageB, stageC].sort());
      await expect(mediaDirExists(stageA)).resolves.toBe(false);
    });

    it('refuses comparison when an unmarked outgoing version has conflicting native Stage evidence', async () => {
      const { request, first } = await seedInitialDraft();
      const { readAttempt, readComparisonCandidates, readVersion } =
        await import('@/lib/persistence/teaching-package');
      const initial = (await readAttempt(qp(), first.id, { tenantId: TENANT }))!;
      const stageId = initial.stageId!;
      await seedStageMediaDir(stageId);
      await pool.query(
        `UPDATE document_stages SET data = data || '{"teachingMode":"whiteboard"}'::jsonb WHERE id = $1`,
        [stageId],
      );
      mockSuccessfulGeneration('whiteboard');
      const { attempt: replacement } = await startAndRun({
        ...request,
        versionId: initial.versionId!,
        teachingMode: 'whiteboard',
        resolvedTeachingMode: 'whiteboard',
      });
      expect((await readAttempt(qp(), replacement.id, { tenantId: TENANT }))?.status).toBe(
        'failed',
      );
      expect(
        (await readVersion(qp(), initial.versionId!, { tenantId: TENANT }))?.currentStageId,
      ).toBe(stageId);
      await expect(liveStageIds()).resolves.toEqual([stageId]);
      await expect(mediaDirExists(stageId)).resolves.toBe(true);
      expect(
        await readComparisonCandidates(qp(), {
          tenantId: TENANT,
          learningItem: request.learningItem,
        }),
      ).toEqual([]);
    });

    it('replaces the current stage in place and retires the old one, leaving exactly one live stage', async () => {
      const { request, first } = await seedInitialDraft();
      const { readAttempt, readVersion } = await import('@/lib/persistence/teaching-package');
      const firstAfter = (await readAttempt(qp(), first.id, { tenantId: TENANT }))!;
      const versionBefore = (await readVersion(qp(), firstAfter.versionId!, { tenantId: TENANT }))!;
      const snapshotBefore = JSON.stringify(firstAfter.inputSnapshot);
      const stageA = versionBefore.currentStageId;
      await seedStageMediaDir(stageA);

      const regenerationInput = {
        ...executionInput(),
        requirement: 'Improved version REQMARKER2.',
      };
      delete (regenerationInput as { pdfContent?: unknown }).pdfContent;
      const second = await startAndRun({
        tenantId: TENANT,
        learningItem: request.learningItem,
        teachingModel: { key: 'g5', version: 'g5.v2' },
        generation: regenerationInput,
        versionId: versionBefore.id,
        actorRef: 'actor-2',
      });

      const secondAfter = (await readAttempt(qp(), second.attempt.id, { tenantId: TENANT }))!;
      const versionAfter = (await readVersion(qp(), versionBefore.id, { tenantId: TENANT }))!;
      expect(versionAfter.version).toBe(1); // same version number (BR-051)
      expect(versionAfter.currentStageId).not.toBe(stageA);
      expect(versionAfter.currentStageId).toBe(secondAfter.stageId);
      expect(versionAfter.currentAttemptId).toBe(second.attempt.id);
      expect(secondAfter.producedStageId).toBe(secondAfter.stageId);

      expect(versionAfter.status).toBe('draft');

      // Lineage survives — the attempt row keeps its stage ids, its displaced
      // marker and its input snapshot — but it no longer RETAINS the stage.
      const firstFinal = (await readAttempt(qp(), first.id, { tenantId: TENANT }))!;
      expect(firstFinal.displacedAt).not.toBeNull();
      expect(firstFinal.stageId).toBe(stageA);
      expect(firstFinal.producedStageId).toBe(stageA);
      expect(firstFinal.stageReleasedAt).not.toBeNull();
      expect(JSON.stringify(firstFinal.inputSnapshot)).toBe(snapshotBefore);

      // The old stage is soft-deleted, not kept as a live displaced stage:
      // neither the document nor its scenes answer any more, and a write is
      // refused as tombstoned rather than merely guard-locked.
      const store = await teachingPackageStoreAsync();
      await expect(store.loadDocument(stageA)).resolves.toBeNull();
      await expect(store.getScene(stageA, 'scene-1')).resolves.toBeNull();
      await expect(
        store.putScene(stageA, makeSlideScene('scene-9', stageA, 9)),
      ).rejects.toMatchObject({ refusal: 'tombstoned' });

      // …while the new one is fully live.
      await expect(store.loadDocument(versionAfter.currentStageId)).resolves.not.toBeNull();

      // Exactly one live stage remains — no retained displaced stage.
      await expect(liveStageIds()).resolves.toEqual([versionAfter.currentStageId]);

      // The retired stage's media directory is gone.
      await expect(mediaDirExists(stageA)).resolves.toBe(false);

      const { listReviewEvents } = await import('@/lib/persistence/teaching-package');
      const events = await listReviewEvents(qp(), versionBefore.id);
      expect(events.at(-1)).toMatchObject({
        eventType: 'stage_replaced',
        data: { previousStageId: stageA, newStageId: secondAfter.stageId },
      });
    });

    it('keeps the previous stage current when regeneration fails', async () => {
      const { request, first } = await seedInitialDraft();
      const { readAttempt, readVersion } = await import('@/lib/persistence/teaching-package');
      const firstAfter = (await readAttempt(qp(), first.id, { tenantId: TENANT }))!;
      const version = (await readVersion(qp(), firstAfter.versionId!, { tenantId: TENANT }))!;

      await seedStageMediaDir(version.currentStageId);
      mocks.generateClassroom.mockRejectedValue(new Error('regeneration exploded'));
      await startAndRun({
        tenantId: TENANT,
        learningItem: request.learningItem,
        teachingModel: { key: 'g5', version: 'g5.v2' },
        generation: { requirement: 'again' },
        versionId: version.id,
        actorRef: 'actor-2',
      });

      const versionAfter = (await readVersion(qp(), version.id, { tenantId: TENANT }))!;
      expect(versionAfter.currentStageId).toBe(version.currentStageId);
      expect(versionAfter.status).toBe('draft');
      expect(versionAfter.currentAttemptId).toBe(version.currentAttemptId);

      // The existing stage is untouched and still usable — a failed
      // regeneration must never cost the version the classroom it already has.
      const store = await teachingPackageStoreAsync();
      await expect(store.loadDocument(version.currentStageId)).resolves.not.toBeNull();
      await expect(mediaDirExists(version.currentStageId)).resolves.toBe(true);

      // …and no second live stage is left behind by the failed run.
      await expect(liveStageIds()).resolves.toEqual([version.currentStageId]);
    });

    it('returns a rejected version to draft when regeneration succeeds', async () => {
      const { request, first } = await seedInitialDraft();
      const { readAttempt, readVersion, updateVersionStatus, listReviewEvents } =
        await import('@/lib/persistence/teaching-package');
      const firstAfter = (await readAttempt(qp(), first.id, { tenantId: TENANT }))!;
      const versionBefore = (await readVersion(qp(), firstAfter.versionId!, { tenantId: TENANT }))!;
      const stageA = versionBefore.currentStageId;
      await seedStageMediaDir(stageA);
      // Drive it to `rejected` directly: the review path has its own suite, and
      // what matters here is the status regeneration starts from.
      await updateVersionStatus(qp(), versionBefore.id, { status: 'rejected', now: 2 });

      const second = await startAndRun({
        tenantId: TENANT,
        learningItem: request.learningItem,
        teachingModel: { key: 'g5', version: 'g5.v2' },
        generation: { requirement: 'Rework after rejection REQMARKER3.' },
        versionId: versionBefore.id,
        actorRef: 'actor-3',
      });
      const secondAfter = (await readAttempt(qp(), second.attempt.id, { tenantId: TENANT }))!;
      const versionAfter = (await readVersion(qp(), versionBefore.id, { tenantId: TENANT }))!;

      // Same version identity, now editable again on the new stage.
      expect(versionAfter.id).toBe(versionBefore.id);
      expect(versionAfter.version).toBe(versionBefore.version);
      expect(versionAfter.status).toBe('draft');
      expect(versionAfter.currentStageId).toBe(secondAfter.stageId);

      // The succeeded webhook names the version as the relink left it: the new Stage,
      // `draft`, this attempt -- never the Stage it just retired.
      const delivered = await pool.query(
        `SELECT payload FROM teaching_package_webhook_deliveries
          WHERE event_type = 'teaching_package.generation_succeeded' ORDER BY sequence`,
      );
      const event = (delivered.rows.at(-1) as { payload: Record<string, unknown> }).payload as {
        data?: Record<string, unknown>;
      };
      const sentVersion = ((event.data ?? event) as { version: Record<string, unknown> }).version;
      expect(sentVersion).toMatchObject({
        id: versionBefore.id,
        status: 'draft',
        currentStageId: secondAfter.stageId,
        currentAttemptId: second.attempt.id,
      });

      // The rejected → draft transition is recorded on the replacement event
      // itself, so the audit trail carries it without a new event type.
      const events = await listReviewEvents(qp(), versionBefore.id);
      expect(events.at(-1)).toMatchObject({
        eventType: 'stage_replaced',
        fromStatus: 'rejected',
        toStatus: 'draft',
        data: { previousStageId: stageA, newStageId: secondAfter.stageId },
      });

      // The old stage is retired exactly as in the draft case.
      const store = await teachingPackageStoreAsync();
      await expect(store.loadDocument(stageA)).resolves.toBeNull();
      await expect(store.getScene(stageA, 'scene-1')).resolves.toBeNull();
      await expect(liveStageIds()).resolves.toEqual([versionAfter.currentStageId]);
      await expect(mediaDirExists(stageA)).resolves.toBe(false);
    });

    it('does not relink or retire anything when a stale attempt is reclaimed', async () => {
      const { request, first } = await seedInitialDraft();
      const { readAttempt, readVersion } = await import('@/lib/persistence/teaching-package');
      const firstAfter = (await readAttempt(qp(), first.id, { tenantId: TENANT }))!;
      const version = (await readVersion(qp(), firstAfter.versionId!, { tenantId: TENANT }))!;
      const stageA = version.currentStageId;
      await seedStageMediaDir(stageA);

      const { generation } = await freshModules();
      const started = await generation.startGenerationAttempt(txPool(), {
        tenantId: TENANT,
        learningItem: request.learningItem,
        teachingModel: { key: 'g5', version: 'g5.v2' },
        generation: { requirement: 'stale runner' },
        versionId: version.id,
        actorRef: 'actor-4',
      });
      // The runner crashed; a later admission reclaimed the row. Its late
      // completion must be a no-op — this is the path that, if it relinked,
      // would tombstone the live stage the version is still serving.
      await pool.query(
        `UPDATE teaching_package_generation_attempts
            SET status = 'failed', error = 'stale', error_code = 'ATTEMPT_RECLAIMED_STALE'
          WHERE id = $1`,
        [started.attempt.id],
      );

      const orphanStageId = unique('stage-orphan');
      await generation.completeGenerationAttempt(txPool(), started.attempt.id, orphanStageId);

      const versionAfter = (await readVersion(qp(), version.id, { tenantId: TENANT }))!;
      expect(versionAfter.currentStageId).toBe(stageA);
      expect(versionAfter.currentAttemptId).toBe(version.currentAttemptId);

      const store = await teachingPackageStoreAsync();
      await expect(store.loadDocument(stageA)).resolves.not.toBeNull();
      await expect(mediaDirExists(stageA)).resolves.toBe(true);
      await expect(liveStageIds()).resolves.toEqual([stageA]);
    });

    it('invalidates a handoff minted for the replaced stage and admits one for the new stage', async () => {
      vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'generation-test-service-key');
      const { request, first } = await seedInitialDraft();
      const { readAttempt, readVersion } = await import('@/lib/persistence/teaching-package');
      const firstAfter = (await readAttempt(qp(), first.id, { tenantId: TENANT }))!;
      const versionBefore = (await readVersion(qp(), firstAfter.versionId!, { tenantId: TENANT }))!;
      const stageA = versionBefore.currentStageId;

      await startAndRun({
        tenantId: TENANT,
        learningItem: request.learningItem,
        teachingModel: { key: 'g5', version: 'g5.v2' },
        generation: { requirement: 'replace for grant check' },
        versionId: versionBefore.id,
        actorRef: 'actor-5',
      });
      const versionAfter = (await readVersion(qp(), versionBefore.id, { tenantId: TENANT }))!;

      const { mintEditorHandoffToken } = await import('@/lib/server/teaching-package/editor-grant');
      const { GET } = await import('@/app/api/teaching-packages/editor-handoff/route');
      const { NextRequest } = await import('next/server');
      const redeem = (token: string) =>
        GET(
          new NextRequest(
            `http://localhost/api/teaching-packages/editor-handoff?token=${encodeURIComponent(token)}`,
          ),
        );

      // A preview token minted before the replacement names a Stage the version
      // has left; the redeem route's stage-identity check refuses it. This is
      // the existing invalidation path — regeneration simply makes it fire.
      const stale = mintEditorHandoffToken({
        tenantId: TENANT,
        versionId: versionBefore.id,
        stageId: stageA,
        capability: 'read',
        purpose: 'preview',
      });
      const staleResponse = await redeem(stale.token);
      expect(staleResponse.status).toBe(409);
      await expect(staleResponse.json()).resolves.toMatchObject({
        error: { code: 'STALE_STATE' },
      });

      // A freshly minted one resolves to the new Stage.
      const fresh = mintEditorHandoffToken({
        tenantId: TENANT,
        versionId: versionBefore.id,
        stageId: versionAfter.currentStageId,
        capability: 'read',
        purpose: 'preview',
      });
      const freshResponse = await redeem(fresh.token);
      expect(freshResponse.status).toBe(302);
      expect(freshResponse.headers.get('location')).toContain(
        `/classroom/${versionAfter.currentStageId}`,
      );
    });

    it('persists the replacement stage’s source visuals as concrete media paths', async () => {
      const { request, first } = await seedInitialDraft();
      const { readAttempt, readVersion } = await import('@/lib/persistence/teaching-package');
      const firstAfter = (await readAttempt(qp(), first.id, { tenantId: TENANT }))!;
      const versionBefore = (await readVersion(qp(), firstAfter.versionId!, { tenantId: TENANT }))!;

      await startAndRun({
        tenantId: TENANT,
        learningItem: request.learningItem,
        teachingModel: { key: 'g5', version: 'g5.v2' },
        generation: { requirement: 'replace and keep resolved visuals' },
        versionId: versionBefore.id,
        actorRef: 'actor-6',
      });
      const versionAfter = (await readVersion(qp(), versionBefore.id, { tenantId: TENANT }))!;

      const store = await teachingPackageStoreAsync();
      const document = await store.loadDocument(versionAfter.currentStageId);
      expect(document).not.toBeNull();
      const serialized = JSON.stringify(document!.scenes);
      // Replacement inherits the resolved-image contract: concrete served paths,
      // never a bare `src-<n>` Teaching Package visual id left unresolved.
      expect(serialized).toContain(`/api/classroom-media/${versionAfter.currentStageId}/media/`);
      expect(serialized).not.toMatch(/"src-\d+"/);
    });

    it('is idempotent when a completed regeneration is completed again', async () => {
      const { request, first } = await seedInitialDraft();
      const { readAttempt, readVersion, listReviewEvents } =
        await import('@/lib/persistence/teaching-package');
      const firstAfter = (await readAttempt(qp(), first.id, { tenantId: TENANT }))!;
      const versionBefore = (await readVersion(qp(), firstAfter.versionId!, { tenantId: TENANT }))!;
      const stageA = versionBefore.currentStageId;

      const second = await startAndRun({
        tenantId: TENANT,
        learningItem: request.learningItem,
        teachingModel: { key: 'g5', version: 'g5.v2' },
        generation: { requirement: 'replace once' },
        versionId: versionBefore.id,
        actorRef: 'actor-7',
      });
      const secondAfter = (await readAttempt(qp(), second.attempt.id, { tenantId: TENANT }))!;
      const eventsAfterFirst = await listReviewEvents(qp(), versionBefore.id);

      // A retried completion for the same attempt must be a no-op: the attempt
      // is no longer `running`, so nothing relinks and the current Stage is not
      // deleted a second time.
      const { generation } = await freshModules();
      await generation.completeGenerationAttempt(txPool(), second.attempt.id, secondAfter.stageId!);

      const versionAfter = (await readVersion(qp(), versionBefore.id, { tenantId: TENANT }))!;
      expect(versionAfter.currentStageId).toBe(secondAfter.stageId);
      expect(versionAfter.status).toBe('draft');
      await expect(liveStageIds()).resolves.toEqual([secondAfter.stageId]);
      // No duplicate replacement event.
      const eventsAfterRetry = await listReviewEvents(qp(), versionBefore.id);
      expect(eventsAfterRetry.length).toBe(eventsAfterFirst.length);
      void stageA;
    });

    it('keeps one live stage across a chain of regenerations', async () => {
      const { request, first } = await seedInitialDraft();
      const { readAttempt, readVersion } = await import('@/lib/persistence/teaching-package');
      const firstAfter = (await readAttempt(qp(), first.id, { tenantId: TENANT }))!;
      const version = (await readVersion(qp(), firstAfter.versionId!, { tenantId: TENANT }))!;

      const retired: string[] = [version.currentStageId];
      for (let round = 0; round < 3; round += 1) {
        await startAndRun({
          tenantId: TENANT,
          learningItem: request.learningItem,
          teachingModel: { key: 'g5', version: `g5.v${round + 2}` },
          generation: { requirement: `round ${round}` },
          versionId: version.id,
          actorRef: 'actor-loop',
        });
        const current = (await readVersion(qp(), version.id, { tenantId: TENANT }))!;
        // One live stage after every round, never an accumulating set of
        // displaced ones.
        await expect(liveStageIds()).resolves.toEqual([current.currentStageId]);
        expect(retired).not.toContain(current.currentStageId);
        retired.push(current.currentStageId);
      }

      const finalVersion = (await readVersion(qp(), version.id, { tenantId: TENANT }))!;
      expect(finalVersion.version).toBe(1);
      expect(finalVersion.status).toBe('draft');
    });

    it.each(['in_review', 'approved', 'superseded', 'discarded'] as const)(
      'refuses regeneration on a %s version',
      async (status) => {
        const item = { type: 'lesson' as const, id: unique('li') };
        const stageId = unique('stage');
        await pool.query(
          `INSERT INTO document_stages (id, name, created_at, updated_at, data)
           VALUES ($1, 'seed', 1, 1, '{}'::jsonb)`,
          [stageId],
        );
        const { claimStageMeta } = await import('@/lib/persistence/stage-meta');
        const { TEACHING_PACKAGE_STAGE_OWNER } =
          await import('@/lib/server/teaching-package/owner');
        await claimStageMeta(qp(), stageId, TEACHING_PACKAGE_STAGE_OWNER);
        const { insertVersion } = await import('@/lib/persistence/teaching-package');
        await insertVersion(qp(), {
          id: unique('tpv'),
          aggregate: { tenantId: TENANT, learningItem: item },
          version: 1,
          status,
          currentStageId: stageId,
          teachingModel: { key: 'g5', version: 'g5.v1' },
          now: 1,
        });
        const { generation } = await freshModules();
        const versions = await (
          await import('@/lib/persistence/teaching-package')
        ).listVersionsByItem(qp(), { tenantId: TENANT, learningItem: item });
        await expect(
          generation.startGenerationAttempt(txPool(), {
            tenantId: TENANT,
            learningItem: item,
            teachingModel: { key: 'g5', version: 'g5.v2' },
            generation: { requirement: 'x' },
            versionId: versions[0]!.id,
            actorRef: 'actor-1',
          }),
        ).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
      },
    );

    it('supports releasing and hard-deleting a displaced stage with lineage intact', async () => {
      const { request, first } = await seedInitialDraft();
      const { readAttempt, readVersion } = await import('@/lib/persistence/teaching-package');
      const firstAfter = (await readAttempt(qp(), first.id, { tenantId: TENANT }))!;
      const version = (await readVersion(qp(), firstAfter.versionId!, { tenantId: TENANT }))!;
      const stageA = version.currentStageId;

      await startAndRun({
        tenantId: TENANT,
        learningItem: request.learningItem,
        teachingModel: { key: 'g5', version: 'g5.v2' },
        generation: { requirement: 'v2' },
        versionId: version.id,
        actorRef: 'actor-2',
      });
      const firstFinal = (await readAttempt(qp(), first.id, { tenantId: TENANT }))!;
      expect(firstFinal.stageId).toBe(stageA);

      const { releaseDisplacedStage } = await import('@/lib/persistence/teaching-package');
      await releaseDisplacedStage(qp(), first.id, Date.now());
      await pool.query(`DELETE FROM document_stages WHERE id = $1`, [stageA]);

      const released = (await readAttempt(qp(), first.id, { tenantId: TENANT }))!;
      expect(released.stageId).toBeNull();
      expect(released.producedStageId).toBe(stageA);
    });
  });

  describe('attempt admission', () => {
    it('refuses a second in-flight attempt with GENERATION_IN_PROGRESS', async () => {
      const { generation } = await freshModules();
      const request = baseRequest();
      await generation.startGenerationAttempt(txPool(), request);
      await expect(generation.startGenerationAttempt(txPool(), request)).rejects.toMatchObject({
        code: 'GENERATION_IN_PROGRESS',
        status: 409,
      });
    });

    it('returns the same attempt for a replayed requestId, marked as a replay', async () => {
      const { generation } = await freshModules();
      const request = baseRequest({ requestId: 'kafuo-req-1' });
      const first = await generation.startGenerationAttempt(txPool(), request);
      const second = await generation.startGenerationAttempt(txPool(), { ...request });
      expect(second.attempt.id).toBe(first.attempt.id);
      expect(second.recoverQueued).toBe(true);
      const changed = await generation.startGenerationAttempt(txPool(), {
        ...request,
        generation: { ...request.generation, requirement: 'different request' },
      });
      expect(changed.recoverQueued).toBeUndefined();
      expect(first.created).toBe(true);
      expect(second.created).toBe(false);
    });

    it('marks a replay of a TERMINAL attempt as a replay and leaves it terminal', async () => {
      const { generation } = await freshModules();
      const { readAttempt } = await import('@/lib/persistence/teaching-package');
      const request = baseRequest({ requestId: 'kafuo-req-terminal' });
      const first = await generation.startGenerationAttempt(txPool(), request);
      // Drive it to a terminal state, as a real failed run would.
      await generation.failGenerationAttempt(txPool(), first.attempt.id, 'boom', {
        code: 'CLASSROOM_GENERATION_FAILED',
      });
      const terminal = (await readAttempt(qp(), first.attempt.id, { tenantId: TENANT }))!;

      const replay = await generation.startGenerationAttempt(txPool(), { ...request });

      expect(replay.created).toBe(false);
      expect(replay.attempt.id).toBe(first.attempt.id);
      // Returned unchanged — the replay rewrites nothing.
      expect(replay.attempt.status).toBe('failed');
      expect(replay.attempt.completedAt).toBe(terminal.completedAt);
      expect(replay.attempt.error).toBe(terminal.error);
      expect(replay.attempt.errorCode).toBe(terminal.errorCode);
    });

    it('claims a queued attempt for a run exactly once', async () => {
      const { claimQueuedAttemptForRun, readAttempt } =
        await import('@/lib/persistence/teaching-package');
      const { generation } = await freshModules();
      const started = await generation.startGenerationAttempt(txPool(), baseRequest());

      const first = await claimQueuedAttemptForRun(qp(), started.attempt.id, 111);
      expect(first).toMatchObject({ status: 'running', startedAt: 111 });

      // A second runner invocation claims nothing — the predicate is in the
      // UPDATE, so this is atomic rather than a read-then-write.
      const second = await claimQueuedAttemptForRun(qp(), started.attempt.id, 222);
      expect(second).toBeNull();
      const after = (await readAttempt(qp(), started.attempt.id, { tenantId: TENANT }))!;
      expect(after.startedAt).toBe(111);
    });

    it.each([
      'before update',
      'lost reply',
      'lost readback',
      'competing worker',
      'reclaimed',
      'double loss',
    ])('reconciles a worker claim (%s) without admitting a second owner', async (fault) => {
      const { claimQueuedAttemptForRun, readAttemptById, reclaimStaleAttempts } =
        await import('@/lib/persistence/teaching-package');
      const { generation } = await freshModules();
      const { attempt } = await generation.startGenerationAttempt(txPool(), baseRequest());
      // Equal timestamps cannot identify a worker.
      const now = Date.now();
      const claim = () => claimQueuedAttemptForRun(qp(), attempt.id, now);
      const disconnected = Object.assign(new Error('lost claim response'), { code: 'ECONNRESET' });
      let droppedReply = false;
      let droppedRead = false;
      let rivalClaimed = false;
      const interrupted = {
        async query(sql: string, params: unknown[]) {
          if (
            (!droppedReply || fault === 'double loss' || fault === 'competing worker') &&
            sql.includes("SET status = 'running'")
          ) {
            droppedReply = true;
            if (fault === 'competing worker' && !rivalClaimed) {
              rivalClaimed = (await claim())?.status === 'running';
            } else if (fault !== 'before update') {
              await pool.query(sql, params);
              if (fault === 'reclaimed') await reclaimStaleAttempts(qp(), null, now + 1);
            }
            throw disconnected;
          }
          if (fault === 'lost readback' && !droppedRead && sql.trim().startsWith('SELECT')) {
            droppedRead = true;
            throw disconnected;
          }
          return pool.query(sql, params);
        },
      };
      const owner = await claimQueuedAttemptForRun(interrupted as never, attempt.id, now);
      expect(droppedReply).toBe(true);
      expect(droppedRead).toBe(fault === 'lost readback');
      expect(rivalClaimed).toBe(fault === 'competing worker');
      if (fault === 'competing worker' || fault === 'reclaimed') expect(owner).toBeNull();
      else expect(owner).toMatchObject({ status: 'running', startedAt: now });
      expect(await claim()).toBeNull();
      expect(await readAttemptById(qp(), attempt.id)).toMatchObject({
        status: fault === 'reclaimed' ? 'failed' : 'running',
        startedAt: now,
      });
    });

    it('keeps the queued worker claim replayable after two failed writes', async () => {
      const { claimQueuedAttemptForRun } = await import('@/lib/persistence/teaching-package');
      const { generation } = await freshModules();
      const { attempt } = await generation.startGenerationAttempt(txPool(), baseRequest());
      const interrupted = {
        async query(sql: string, params: unknown[]) {
          if (sql.includes("SET status = 'running'")) throw new Error('write unavailable');
          return pool.query(sql, params);
        },
      };
      await expect(
        claimQueuedAttemptForRun(interrupted as never, attempt.id, Date.now()),
      ).rejects.toThrow('write unavailable');
      expect(await claimQueuedAttemptForRun(qp(), attempt.id, Date.now())).toMatchObject({
        status: 'running',
      });
    });

    it.each(['succeeded', 'failed'] as const)(
      'never admits a %s attempt into a run, and rewrites nothing',
      async (status) => {
        const { claimQueuedAttemptForRun, readAttempt } =
          await import('@/lib/persistence/teaching-package');
        const { generation } = await freshModules();
        const started = await generation.startGenerationAttempt(txPool(), baseRequest());
        await pool.query(
          `UPDATE teaching_package_generation_attempts
              SET status = $2, started_at = 10, completed_at = 20,
                  stage_id = NULL, error = 'recorded', error_code = 'RECORDED'
            WHERE id = $1`,
          [started.attempt.id, status],
        );
        const before = (await readAttempt(qp(), started.attempt.id, { tenantId: TENANT }))!;

        await expect(claimQueuedAttemptForRun(qp(), started.attempt.id, 999)).resolves.toBeNull();

        // Terminal stays terminal: status, timings, stage binding and error
        // information are all untouched.
        const after = (await readAttempt(qp(), started.attempt.id, { tenantId: TENANT }))!;
        expect(after).toMatchObject({
          status,
          startedAt: before.startedAt,
          completedAt: before.completedAt,
          stageId: before.stageId,
          producedStageId: before.producedStageId,
          error: before.error,
          errorCode: before.errorCode,
        });
      },
    );

    it('does not re-run a replayed terminal attempt handed to the runner', async () => {
      // End-to-end of the reported failure, minus the routes: a terminal
      // attempt that reaches the runner anyway must stay exactly as it was.
      const { readAttempt } = await import('@/lib/persistence/teaching-package');
      const { generation, runner } = await freshModules();
      const started = await generation.startGenerationAttempt(txPool(), baseRequest());
      await runner.runGenerationAttempt(started.attempt.id, started.execution);
      const succeeded = (await readAttempt(qp(), started.attempt.id, { tenantId: TENANT }))!;
      expect(succeeded.status).toBe('succeeded');

      mocks.generateClassroom.mockClear();
      await runner.runGenerationAttempt(started.attempt.id, started.execution);

      // No second generation, and the attempt is byte-for-byte what it was.
      expect(mocks.generateClassroom).not.toHaveBeenCalled();
      const after = (await readAttempt(qp(), started.attempt.id, { tenantId: TENANT }))!;
      expect(after).toEqual(succeeded);
    });

    it('refuses an empty tenant with TENANT_REQUIRED', async () => {
      const { generation } = await freshModules();
      await expect(
        generation.startGenerationAttempt(txPool(), { ...baseRequest(), tenantId: '' }),
      ).rejects.toMatchObject({ code: 'TENANT_REQUIRED', status: 400 });
    });

    it('refuses a Kafuo-shaped request without a semantic digest', async () => {
      const { generation } = await freshModules();
      await expect(
        generation.startGenerationAttempt(
          txPool(),
          baseRequest({
            contentResource: { id: 'cs-1', mimeType: 'application/pdf' },
          }),
        ),
      ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    });

    it('returns the same attempt for a same-digest requestId replay', async () => {
      const { generation } = await freshModules();
      const request = baseRequest({
        requestId: 'kafuo-digest-1',
        requestDigest: 'a'.repeat(64),
        contentResource: { id: 'cs-1', mimeType: 'application/pdf' },
      });
      const first = await generation.startGenerationAttempt(txPool(), request);
      const second = await generation.startGenerationAttempt(txPool(), { ...request });
      expect(second.attempt.id).toBe(first.attempt.id);
      expect(second.attempt.requestDigest).toBe('a'.repeat(64));
      expect(first.created).toBe(true);
      expect(second.created).toBe(false);
    });

    it('raises IDEMPOTENCY_CONFLICT for a same requestId with a different digest', async () => {
      const { generation } = await freshModules();
      const request = baseRequest({
        requestId: 'kafuo-digest-2',
        requestDigest: 'b'.repeat(64),
        contentResource: { id: 'cs-1', mimeType: 'application/pdf' },
      });
      await generation.startGenerationAttempt(txPool(), request);
      await expect(
        generation.startGenerationAttempt(txPool(), {
          ...request,
          requestDigest: 'c'.repeat(64),
        }),
      ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT', status: 409 });
    });

    it('raises IDEMPOTENCY_CONFLICT when a digest replay hits a null-digest legacy attempt', async () => {
      const { generation } = await freshModules();
      const item = { type: 'lesson' as const, id: unique('li') };
      await generation.startGenerationAttempt(
        txPool(),
        baseRequest({ learningItem: item, requestId: 'legacy-9' }),
      );
      await expect(
        generation.startGenerationAttempt(
          txPool(),
          baseRequest({
            learningItem: item,
            requestId: 'legacy-9',
            requestDigest: 'd'.repeat(64),
            contentResource: { id: 'cs-1', mimeType: 'application/pdf' },
          }),
        ),
      ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT', status: 409 });
    });

    it('reclaims a stale queued attempt (after() never ran) with ATTEMPT_RECLAIMED_STALE', async () => {
      const item = { type: 'lesson' as const, id: unique('li') };
      const staleAge = 31 * 60 * 1000;
      const { insertAttempt } = await import('@/lib/persistence/teaching-package');
      await insertAttempt(qp(), {
        id: 'tpa-queued-stale',
        aggregate: { tenantId: TENANT, learningItem: item },
        kind: 'initial',
        status: 'queued',
        requestedByActorRef: 'actor-1',
        teachingModel: { key: 'g5', version: 'g5.v1' },
        inputSnapshot: {
          learningItem: item,
          teachingModel: { key: 'g5', version: 'g5.v1' },
          learningObjectives: [],
          contentUnitRefs: [],
          sourceRefs: [],
          generationContext: {},
          generationOptions: {},
          requirementDigest: '0'.repeat(64),
          requirementPreview: 'p',
          pdfContentSummary: null,
          requestedAt: 1,
        },
        now: Date.now() - staleAge,
      });
      await pool.query(
        `UPDATE teaching_package_generation_attempts SET created_at = $2 WHERE id = $1`,
        ['tpa-queued-stale', Date.now() - staleAge],
      );

      const { generation } = await freshModules();
      const started = await generation.startGenerationAttempt(
        txPool(),
        baseRequest({ learningItem: item }),
      );
      expect(started.attempt.id).not.toBe('tpa-queued-stale');
      const { readAttempt } = await import('@/lib/persistence/teaching-package');
      expect((await readAttempt(qp(), 'tpa-queued-stale', { tenantId: TENANT }))!).toMatchObject({
        status: 'failed',
        error: 'stale',
        errorCode: 'ATTEMPT_RECLAIMED_STALE',
        errorRetryable: true,
      });
    });

    it('reclaimStaleAttempts with a null scope reclaims across aggregates and returns the rows', async () => {
      const staleAge = 31 * 60 * 1000;
      const { insertAttempt, reclaimStaleAttempts } =
        await import('@/lib/persistence/teaching-package');
      const snapshotFor = (id: string) => ({
        learningItem: { type: 'lesson' as const, id },
        teachingModel: { key: 'g5', version: 'g5.v1' },
        learningObjectives: [],
        contentUnitRefs: [],
        sourceRefs: [],
        generationContext: {},
        generationOptions: {},
        requirementDigest: '0'.repeat(64),
        requirementPreview: 'p',
        pdfContentSummary: null,
        requestedAt: 1,
      });
      await insertAttempt(qp(), {
        id: 'tpa-sweep-1',
        aggregate: { tenantId: 'tenant-one', learningItem: { type: 'lesson', id: 'li-a' } },
        kind: 'initial',
        status: 'running',
        requestedByActorRef: 'actor-1',
        teachingModel: { key: 'g5', version: 'g5.v1' },
        inputSnapshot: snapshotFor('li-a'),
        now: 1,
      });
      await insertAttempt(qp(), {
        id: 'tpa-sweep-2',
        aggregate: { tenantId: 'tenant-two', learningItem: { type: 'section', id: 'li-b' } },
        kind: 'initial',
        status: 'queued',
        requestedByActorRef: 'actor-1',
        teachingModel: { key: 'g5', version: 'g5.v1' },
        inputSnapshot: snapshotFor('li-b'),
        now: 1,
      });
      await pool.query(
        `UPDATE teaching_package_generation_attempts SET created_at = $1 WHERE id LIKE 'tpa-sweep-%'`,
        [Date.now() - staleAge],
      );

      const reclaimed = await reclaimStaleAttempts(qp(), null, Date.now() - attemptStaleWindow());
      expect(reclaimed.map((attempt) => attempt.id).sort()).toEqual(['tpa-sweep-1', 'tpa-sweep-2']);
      for (const attempt of reclaimed) {
        expect(attempt.errorCode).toBe('ATTEMPT_RECLAIMED_STALE');
        expect(attempt.status).toBe('failed');
      }
    });

    it('refuses an initial attempt once any version exists', async () => {
      const item = { type: 'lesson' as const, id: unique('li') };
      const stageId = unique('stage');
      await pool.query(
        `INSERT INTO document_stages (id, name, created_at, updated_at, data)
         VALUES ($1, 'seed', 1, 1, '{}'::jsonb)`,
        [stageId],
      );
      const { claimStageMeta } = await import('@/lib/persistence/stage-meta');
      const { TEACHING_PACKAGE_STAGE_OWNER } = await import('@/lib/server/teaching-package/owner');
      await claimStageMeta(qp(), stageId, TEACHING_PACKAGE_STAGE_OWNER);
      const { insertVersion } = await import('@/lib/persistence/teaching-package');
      await insertVersion(qp(), {
        id: 'tpv-existing',
        aggregate: { tenantId: TENANT, learningItem: item },
        version: 1,
        status: 'approved',
        currentStageId: stageId,
        teachingModel: { key: 'g5', version: 'g5.v1' },
        now: 1,
      });
      const { generation } = await freshModules();
      await expect(
        generation.startGenerationAttempt(txPool(), baseRequest({ learningItem: item })),
      ).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    });
  });

  it('matches a committed stage in storage order without ignoring actual scene changes', async () => {
    const { stagePersistenceDigest } =
      await import('@/lib/server/teaching-package/stage-persistence-sink');
    const first = { id: 'a', order: 1, title: 'one' };
    const second = { id: 'b', order: 2, title: 'two' };
    const document = { stage: { id: 's' }, scenes: [second, first], outline: { createdAt: 1 } };
    const expected = stagePersistenceDigest(document);
    const digest = (scenes: typeof document.scenes) =>
      stagePersistenceDigest({ ...document, scenes });
    expect(document.scenes).toEqual([second, first]);
    expect(digest([first, second])).toBe(expected);
    expect(digest([first, { ...second, title: 'edited' }])).not.toBe(expected);
    expect(
      digest([
        { ...first, order: 2 },
        { ...second, order: 1 },
      ]),
    ).not.toBe(expected);
  });

  describe('sink id-collision retry', () => {
    it('re-mints the id, rewrites media paths, and renames the media directory', async () => {
      // The seam mints only on collision; its first answer must be the free id.
      const ids = ['stage-final'];
      const { createTeachingPackagePersistenceSink } =
        await import('@/lib/server/teaching-package/stage-persistence-sink');
      const sink = createTeachingPackagePersistenceSink('tpa-collide', {
        createStageId: () => ids.shift()!,
      });

      // The first minted id exists in document_stages without a meta claim —
      // exactly the `reserved-document` shape.
      await pool.query(
        `INSERT INTO document_stages (id, name, created_at, updated_at, data)
         VALUES ('stage-collide', 'Occupied', 1, 1, '{}'::jsonb)`,
      );
      const rename = vi.spyOn(fs, 'rename').mockResolvedValue(undefined as never);

      const stage = { id: 'stage-collide', name: 'C', createdAt: 1, updatedAt: 1 };
      const scenes = [slideSceneWithMedia('stage-collide')];
      const persisted = await sink.persist(
        {
          id: 'stage-collide',
          stage: stage as never,
          scenes: scenes as never[],
          outlines: [OUTLINE] as never[],
        },
        '',
      );

      expect(persisted.id).toBe('stage-final');
      expect(rename).toHaveBeenCalledTimes(1);
      const [from, to] = rename.mock.calls[0]! as [string, string];
      expect(from).toContain('stage-collide');
      expect(to).toContain('stage-final');

      const { getOwnerScopedDocumentStore } =
        await import('@/lib/server/agent-runtime/owner-scoped-documents');
      const { TEACHING_PACKAGE_STAGE_OWNER } = await import('@/lib/server/teaching-package/owner');
      const store = await getOwnerScopedDocumentStore(TEACHING_PACKAGE_STAGE_OWNER);
      const document = await store.loadDocument('stage-final');
      expect(document).not.toBeNull();
      const slide = document!.scenes[0] as {
        stageId: string;
        content: { canvas: { elements: Array<{ src?: string }> } };
        actions: Array<{ audioId?: string; audioUrl?: string }>;
      };
      expect(slide.stageId).toBe('stage-final');
      expect(slide.content.canvas.elements[0]!.src).toBe(
        '/api/classroom-media/stage-final/media/generated-abc1.png',
      );
      expect(slide.actions[0]!.audioUrl).toBe(
        '/api/classroom-media/stage-final/audio/tts_s1_a1.mp3',
      );
      expect(slide.actions[0]!.audioId).toBe(slide.actions[0]!.audioUrl);
    });
  });
});
