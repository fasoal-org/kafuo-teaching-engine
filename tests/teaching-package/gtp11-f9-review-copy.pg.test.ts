/**
 * GTP fix-plan V1.1 F9(a) on a REAL PostgreSQL database: an isolated draft copy of a
 * g5.v16 package for the Phase 9 seeded-reviewer check (P-2).
 *
 * copy → the original is byte-identical (digest) → a package review runs on the copy (a
 * stub reviewer: no provider is called, no usage is recorded) → remove → the original is
 * still byte-identical and no row of any version- or Stage-keyed table names the copy.
 *
 * Gate: `PG_CONTRACT_URL` (and `DATABASE_URL` on the SAME database: the document store
 * resolves its pool from it). Private databases only.
 */
import { createHash } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ensureDocumentSchema } from '@openmaic/storage/document/pg';
import type { ConnectableQueryable } from '@openmaic/storage/server/reference';

import type { AppStage } from '@/lib/document-store/persistence-types';
import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
import { createOwnerBoundDocumentStore } from '@/lib/persistence/owner-bound-document-store';
import { ensureStageMetaSchema } from '@/lib/persistence/stage-meta';
import {
  ensureTeachingPackageSchema,
  insertAttempt,
  insertVersion,
  listVersionsByItem,
  readActiveVersion,
  readVersion,
  upsertContentUnits,
} from '@/lib/persistence/teaching-package';
import { discardSuccessor, submitForReview } from '@/lib/server/teaching-package/lifecycle';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import { runPackageReview } from '@/lib/server/teaching-package/package-review';
import { queueSuccessorStageReview } from '@/lib/server/teaching-package/package-review-refix';
import { claimReview } from '@/lib/server/teaching-package/package-review-store';
import {
  createReviewCopy,
  isReviewCopyItem,
  removeReviewCopy,
} from '@/lib/server/teaching-package/review-copy';
import { teachingPackageStageGuardFence } from '@/lib/server/teaching-package/stage-guard';
import type { AppScene } from '@/lib/types/stage';
import type { LearningItemRef } from '@/lib/types/teaching-package';
import { makeDocument, makeSlideScene } from '../agent-runtime/_stage-fixtures';

const contractUrl = process.env.PG_CONTRACT_URL;
const TENANT = 'tenant-f9copy';
const V16 = { key: 'g5', version: 'g5.v16' };
const TIMEOUT_MS = 30_000;

describe.skipIf(!contractUrl)('F9(a) isolated review copy on PostgreSQL', () => {
  let pool: Pool;
  const run = `${process.pid}-${Date.now().toString(36)}`;
  const qp = () => pool as unknown as ConnectableQueryable;

  beforeAll(async () => {
    process.env.DATABASE_URL = contractUrl;
    pool = new Pool({ connectionString: contractUrl, max: 10 });
    await ensureDocumentSchema(qp());
    await ensureStageMetaSchema(qp());
    await ensureTeachingPackageSchema(qp());
  }, 60_000);

  afterAll(async () => {
    await pool.end();
  });

  function documentStore() {
    return createOwnerBoundDocumentStore<AppScene, AppStage>({
      pool: pool as never,
      ownerId: TEACHING_PACKAGE_STAGE_OWNER,
      validateScene: validateAppScene,
      validateStage: validateAppStage,
      mutationFence: teachingPackageStageGuardFence(),
    });
  }

  /** A draft g5.v16 version with its Stage and its producing attempt. */
  async function seedDraft(status: 'draft' | 'approved' = 'draft', suffix = '') {
    const tag = `${run}-${status}${suffix}`;
    const stageId = `stage-f9-${tag}`;
    const learningItem: LearningItemRef = { type: 'lesson', id: `li-f9-${tag}` };
    const scenes = [makeSlideScene('s1', stageId, 1), makeSlideScene('s2', stageId, 2)];
    await documentStore().saveDocument(makeDocument(stageId, 'F9 source', scenes as AppScene[]));
    const versionId = `tpv-f9-${tag}`;
    await insertVersion(qp(), {
      id: versionId,
      aggregate: { tenantId: TENANT, learningItem },
      version: 1,
      status,
      currentStageId: stageId,
      teachingModel: V16,
      now: 1,
    });
    const attemptId = `tpa-f9-${tag}`;
    await insertAttempt(qp(), {
      id: attemptId,
      aggregate: { tenantId: TENANT, learningItem },
      kind: 'initial',
      status: 'succeeded',
      requestedByActorRef: 'actor-f9',
      teachingModel: V16,
      inputSnapshot: {
        learningItem,
        teachingModel: V16,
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
      now: 1,
    });
    await pool.query(`UPDATE teaching_package_versions SET current_attempt_id = $2 WHERE id = $1`, [
      versionId,
      attemptId,
    ]);
    await pool.query(
      `UPDATE teaching_package_generation_attempts SET version_id = $2 WHERE id = $1`,
      [attemptId, versionId],
    );
    // The book the review reads (the source attempt's retained units).
    await upsertContentUnits(qp(), {
      tenantId: TENANT,
      attemptId,
      units: [
        {
          unitId: 'cu-1',
          orderIndex: 0,
          role: 'explanation',
          normalizedText: 'السرعة هي المسافة على الزمن.',
        },
      ],
    });
    return { versionId, stageId, attemptId, learningItem };
  }

  /** Canonical digest of every row the original owns, plus its event and webhook counts. */
  async function digestOf(source: Awaited<ReturnType<typeof seedDraft>>): Promise<string> {
    const rows = async (sql: string, params: unknown[]) => (await pool.query(sql, params)).rows;
    const parts = {
      version: await rows('SELECT * FROM teaching_package_versions WHERE id = $1', [
        source.versionId,
      ]),
      stage: await rows('SELECT * FROM document_stages WHERE id = $1', [source.stageId]),
      scenes: await rows('SELECT * FROM document_scenes WHERE stage_id = $1 ORDER BY id', [
        source.stageId,
      ]),
      outline: await rows('SELECT * FROM document_outlines WHERE stage_id = $1', [source.stageId]),
      meta: await rows('SELECT * FROM stage_meta WHERE stage_id = $1', [source.stageId]),
      stageRevision: await rows('SELECT * FROM document_stage_revision WHERE stage_id = $1', [
        source.stageId,
      ]),
      attempt: await rows('SELECT * FROM teaching_package_generation_attempts WHERE id = $1', [
        source.attemptId,
      ]),
      units: await rows(
        'SELECT * FROM teaching_package_content_units WHERE attempt_id = $1 ORDER BY 1',
        [source.attemptId],
      ),
      contexts: await rows(
        'SELECT * FROM teaching_package_source_contexts WHERE attempt_id = $1 ORDER BY 1',
        [source.attemptId],
      ),
      reviews: await rows('SELECT * FROM teaching_package_reviews WHERE version_id = $1', [
        source.versionId,
      ]),
      events: await rows(
        'SELECT count(*)::int AS n FROM teaching_package_review_events WHERE version_id = $1',
        [source.versionId],
      ),
      webhooks: await rows(
        `SELECT count(*)::int AS n FROM teaching_package_webhook_deliveries
          WHERE tenant_id = $1 AND learning_item_id = $2`,
        [TENANT, source.learningItem.id],
      ),
    };
    return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  }

  /** Rows of every version- or Stage-keyed table (found in the catalogue) naming an id. */
  async function rowsNaming(versionId: string, stageId: string): Promise<string[]> {
    const columns = await pool.query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND column_name IN ('version_id', 'related_version_id', 'predecessor_version_id',
                              'superseded_by_version_id', 'stage_id', 'current_stage_id',
                              'produced_stage_id', 'id')
          AND table_name IN (SELECT table_name FROM information_schema.columns
                              WHERE table_schema = current_schema()
                                AND column_name IN ('version_id', 'stage_id', 'current_stage_id'))
        ORDER BY 1, 2`,
    );
    const found: string[] = [];
    for (const { table_name: table, column_name: column } of columns.rows) {
      const result = await pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM "${table}" WHERE "${column}"::text IN ($1, $2)`,
        [versionId, stageId],
      );
      if ((result.rows[0]?.n ?? 0) > 0) found.push(`${table}.${column}`);
    }
    const stage = await pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM document_stages WHERE id = $1',
      [stageId],
    );
    if ((stage.rows[0]?.n ?? 0) > 0) found.push('document_stages.id');
    return found;
  }

  it(
    'copy → original unchanged → review on the copy (stub, 0 paid calls) → remove → original unchanged, no orphans',
    async () => {
      const source = await seedDraft();
      const before = await digestOf(source);

      const copy = await createReviewCopy(qp(), {
        versionId: source.versionId,
        tenantId: TENANT,
        actorRef: 'staff-f9',
      });
      expect(copy).toMatchObject({
        tenantId: TENANT,
        status: 'draft',
        version: 1,
        currentAttemptId: null,
        predecessorVersionId: source.versionId,
        teachingModel: V16,
      });
      expect(copy.id).not.toBe(source.versionId);
      expect(copy.currentStageId).not.toBe(source.stageId);
      expect(isReviewCopyItem(copy.learningItem)).toBe(true);
      expect(copy.learningItem.id).toContain(source.versionId);
      expect(await digestOf(source)).toBe(before);

      // The copy's Stage: the source's scenes (ids kept), marked as a copy of the source.
      const cloned = await documentStore().loadDocument(copy.currentStageId);
      expect(cloned?.scenes.map((scene) => scene.id)).toEqual(['s1', 's2']);
      expect(cloned?.outline).toMatchObject({ producerRef: `review-copy:${source.versionId}` });

      // Never the item's version: the source's item reads see the source only.
      const aggregate = { tenantId: TENANT, learningItem: source.learningItem };
      expect((await listVersionsByItem(qp(), aggregate)).map((v) => v.id)).toEqual([
        source.versionId,
      ]);
      expect((await readActiveVersion(qp(), aggregate))?.id).toBe(source.versionId);

      // Never published, never discarded through the successor path.
      await expect(
        submitForReview(qp(), { tenantId: TENANT, versionId: copy.id, actorRef: 'staff-f9' }),
      ).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
      await expect(
        discardSuccessor(qp(), { tenantId: TENANT, versionId: copy.id, actorRef: 'staff-f9' }),
      ).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });

      // The review runs on the copy with a stub reviewer.
      const queued = await queueSuccessorStageReview(qp(), {
        tenantId: TENANT,
        versionId: copy.id,
      });
      expect(queued).not.toBeNull();
      let reviewerCalls = 0;
      const ran = await runPackageReview(queued!.id, {
        pool: qp(),
        workerId: 'w-f9',
        callReviewer: async () => {
          reviewerCalls += 1;
          return {
            answer: { summary: 'الشرائح سليمة.', findings: [] },
            call: { provider: 'openai', modelString: 'openai:stub', usage: null },
          };
        },
      });
      expect(ran).toMatchObject({ versionId: copy.id, status: 'passed' });
      expect(reviewerCalls).toBeGreaterThan(0);
      expect(await digestOf(source)).toBe(before);

      // Nothing was recorded for the copy that a remove could not take back.
      const counts = await pool.query<{ events: number; webhooks: number; usage: number }>(
        `SELECT
           (SELECT count(*)::int FROM teaching_package_review_events
             WHERE version_id = $1 OR related_version_id = $1) AS events,
           (SELECT count(*)::int FROM teaching_package_webhook_deliveries
             WHERE tenant_id = $2 AND learning_item_id = $3) AS webhooks,
           (SELECT count(*)::int FROM generation_usage_events WHERE version_id = $1) AS usage`,
        [copy.id, TENANT, copy.learningItem.id],
      );
      expect(counts.rows[0]).toEqual({ events: 0, webhooks: 0, usage: 0 });

      await removeReviewCopy(qp(), { versionId: copy.id, tenantId: TENANT });
      expect(await rowsNaming(copy.id, copy.currentStageId)).toEqual([]);
      expect(await readVersion(qp(), copy.id, { tenantId: TENANT })).toBeNull();
      expect(await digestOf(source)).toBe(before);
    },
    TIMEOUT_MS,
  );

  // GTP fix-plan V1.1 F4-review (optional item): a copy is never removed under a running
  // review job (a live lease); once the lease lapses the copy is removed as before.
  it(
    'F4-review: refuses to remove a copy while a review job runs on it (live lease)',
    async () => {
      const source = await seedDraft('draft', '-running');
      const copy = await createReviewCopy(qp(), {
        versionId: source.versionId,
        tenantId: TENANT,
        actorRef: 'staff-f9',
      });
      const queued = await queueSuccessorStageReview(qp(), {
        tenantId: TENANT,
        versionId: copy.id,
      });
      expect(queued).not.toBeNull();
      const now = Date.now();
      const claimed = await claimReview(qp(), queued!.id, {
        workerId: 'w-f9-live',
        now,
        leaseMs: 60_000,
      });
      expect(claimed?.status).toBe('running');
      await expect(
        removeReviewCopy(qp(), { versionId: copy.id, tenantId: TENANT, now }),
      ).rejects.toMatchObject({ code: 'PACKAGE_REVIEW_IN_PROGRESS' });
      expect((await readVersion(qp(), copy.id, { tenantId: TENANT }))?.id).toBe(copy.id);
      // The lease lapsed (a crashed worker): the copy and its review row leave together.
      await removeReviewCopy(qp(), { versionId: copy.id, tenantId: TENANT, now: now + 120_000 });
      expect(await rowsNaming(copy.id, copy.currentStageId)).toEqual([]);
    },
    TIMEOUT_MS,
  );

  it(
    'refuses to copy an approved version and to remove a version that is not a copy',
    async () => {
      const approved = await seedDraft('approved');
      await expect(
        createReviewCopy(qp(), {
          versionId: approved.versionId,
          tenantId: TENANT,
          actorRef: 'staff-f9',
        }),
      ).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
      await expect(
        removeReviewCopy(qp(), { versionId: approved.versionId, tenantId: TENANT }),
      ).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
      expect((await readVersion(qp(), approved.versionId, { tenantId: TENANT }))?.status).toBe(
        'approved',
      );
    },
    TIMEOUT_MS,
  );
});
