/**
 * R1-04 (D-5): a review copy inherits `teaching_mode` from its source draft when the
 * source has one (`slide` or `whiteboard`), while a legacy source with no mark leaves
 * both the copy and the source unmarked (NULL).
 */
import { randomUUID } from 'node:crypto';

import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ConnectableQueryable } from '@openmaic/storage/server/reference';

import type { AppStage } from '@/lib/document-store/persistence-types';
import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
import { createOwnerBoundDocumentStore } from '@/lib/persistence/owner-bound-document-store';
import {
  ensureTeachingPackageSchema,
  insertVersion,
  recordVersionTeachingMode,
} from '@/lib/persistence/teaching-package';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import { createReviewCopy, removeReviewCopy } from '@/lib/server/teaching-package/review-copy';
import { teachingPackageStageGuardFence } from '@/lib/server/teaching-package/stage-guard';
import type { AppScene } from '@/lib/types/stage';
import { makeDocument, makeSlideScene } from '../agent-runtime/_stage-fixtures';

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

describe('createReviewCopy teaching_mode inheritance (R1-04)', () => {
  let pool: PGlitePool;
  let counter = 0;
  const nextId = (prefix: string) => `${prefix}-rc-${(counter += 1)}`;
  const qp = () => pool as never;
  const txPool = () => pool as unknown as ConnectableQueryable;

  beforeEach(async () => {
    vi.resetModules();
    vi.unstubAllEnvs();
    vi.stubEnv('DATABASE_URL', `postgres://review-copy-mode-${randomUUID()}`);
    vi.stubEnv('ASSET_S3_BUCKET', '');
    vi.stubEnv('OPENMAIC_AGENT_RUNTIME_ENABLED', 'true');
    const db = new PGlite();
    await db.waitReady;
    pool = new PGlitePool(db);
    const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
    await getServerPersistenceProvider(process.env.DATABASE_URL!, () => pool as never);
    await ensureTeachingPackageSchema(qp());
  });

  afterEach(async () => {
    await pool.end();
    vi.unstubAllEnvs();
  });

  function store() {
    return createOwnerBoundDocumentStore<AppScene, AppStage>({
      pool,
      ownerId: TEACHING_PACKAGE_STAGE_OWNER,
      validateScene: validateAppScene,
      validateStage: validateAppStage,
      mutationFence: teachingPackageStageGuardFence(),
    });
  }

  async function seedDraft(mode: 'slide' | 'whiteboard' | null) {
    const stageId = nextId('stage');
    const doc = makeDocument(stageId, 'Review copy source', [
      makeSlideScene('scene-1', stageId, 1),
    ]);
    if (mode) {
      doc.stage.teachingMode = mode;
    }
    await store().saveDocument(doc);
    const versionId = nextId('tpv');
    await insertVersion(qp(), {
      id: versionId,
      aggregate: { tenantId: 'tenant-test', learningItem: { type: 'lesson', id: nextId('li') } },
      version: 1,
      status: 'draft',
      currentStageId: stageId,
      teachingModel: { key: 'g5', version: 'g5.v16' },
      now: 1,
    });
    if (mode) {
      await recordVersionTeachingMode(qp(), versionId, mode);
    }
    return { versionId, stageId };
  }

  async function readStoredTeachingMode(versionId: string): Promise<string | null> {
    const result = await pool.query(
      `SELECT teaching_mode FROM teaching_package_versions WHERE id = $1`,
      [versionId],
    );
    return (result.rows[0] as { teaching_mode?: string | null } | undefined)?.teaching_mode ?? null;
  }

  it.each(['after commit', 'before commit', 'reconciliation unavailable'])(
    'protects the isolated copy when a response is lost %s',
    async (mode) => {
      const source = await seedDraft('whiteboard');
      let lost = false;
      const failure = new Error('lost response');
      const wrapped = {
        query: pool.query.bind(pool),
        connect: async () => {
          if (lost && mode === 'reconciliation unavailable')
            throw new Error('database unavailable');
          return {
            release() {},
            query: async (sql: string, args?: unknown[]) => {
              if (!lost && sql === 'COMMIT') {
                lost = true;
                if (mode !== 'before commit') await pool.query(sql);
                throw failure;
              }
              return pool.query(sql, args);
            },
          };
        },
      };
      const result = createReviewCopy(wrapped as never, {
        tenantId: 'tenant-test',
        versionId: source.versionId,
        actorRef: 'staff-1',
      });
      if (mode === 'after commit') {
        const saved = await result;
        expect(saved.predecessorVersionId).toBe(source.versionId);
        expect(await store().loadDocument(saved.currentStageId)).not.toBeNull();
      } else {
        await expect(result).rejects.toBe(failure);
      }
      expect(lost).toBe(true);
      const copies = await pool.query(
        'SELECT m.deleted_at IS NULL AS live, v.id IS NOT NULL AS linked FROM stage_meta m LEFT JOIN teaching_package_versions v ON v.current_stage_id = m.stage_id WHERE m.stage_id <> $1',
        [source.stageId],
      );
      expect(copies.rows).toEqual([
        { live: mode !== 'before commit', linked: mode !== 'before commit' },
      ]);
      expect(await store().loadDocument(source.stageId)).not.toBeNull();
    },
  );

  it('inherits teaching_mode = whiteboard from a whiteboard draft and leaves the original untouched', async () => {
    const source = await seedDraft('whiteboard');
    const copy = await createReviewCopy(txPool(), {
      versionId: source.versionId,
      tenantId: 'tenant-test',
      actorRef: 'staff-1',
    });

    expect(copy.teachingMode).toBe('whiteboard');
    expect(await readStoredTeachingMode(copy.id)).toBe('whiteboard');
    expect(await readStoredTeachingMode(source.versionId)).toBe('whiteboard');
    expect((await store().loadDocument(copy.currentStageId))?.stage.teachingMode).toBe(
      'whiteboard',
    );

    await removeReviewCopy(txPool(), { versionId: copy.id, tenantId: 'tenant-test' });
    expect(await readStoredTeachingMode(source.versionId)).toBe('whiteboard');
  });

  it('inherits teaching_mode = slide from a slide draft', async () => {
    const source = await seedDraft('slide');
    const copy = await createReviewCopy(txPool(), {
      versionId: source.versionId,
      tenantId: 'tenant-test',
      actorRef: 'staff-1',
    });

    expect(copy.teachingMode).toBe('slide');
    expect(await readStoredTeachingMode(copy.id)).toBe('slide');
    expect((await store().loadDocument(copy.currentStageId))?.stage.teachingMode).toBe('slide');
  });

  it('leaves teaching_mode NULL on a review copy of a legacy draft with no mark', async () => {
    const source = await seedDraft(null);
    expect(await readStoredTeachingMode(source.versionId)).toBeNull();

    const copy = await createReviewCopy(txPool(), {
      versionId: source.versionId,
      tenantId: 'tenant-test',
      actorRef: 'staff-1',
    });

    expect(copy).not.toHaveProperty('teachingMode');
    expect(await readStoredTeachingMode(copy.id)).toBeNull();
    expect(await readStoredTeachingMode(source.versionId)).toBeNull();
    const clonedStage = (await store().loadDocument(copy.currentStageId))?.stage;
    expect(clonedStage).toBeDefined();
    expect('teachingMode' in clonedStage!).toBe(false);
  });
});
