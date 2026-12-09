import { randomUUID } from 'node:crypto';

import { PGlite } from '@electric-sql/pglite';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ensureDocumentSchema, ensureStageMetaSchema } from './helpers';

class PGlitePool {
  constructor(readonly db: PGlite) {}

  query(text: string, params?: unknown[]) {
    return this.db.query(text, params);
  }

  async connect() {
    return { query: (t: string, p?: unknown[]) => this.db.query(t, p), release() {} };
  }

  async end() {
    await this.db.close();
  }
}

describe('aggregate reconciliation read (plan §4.4.4)', () => {
  let pool: PGlitePool;
  const qp = () => pool as never;

  beforeEach(async () => {
    vi.unstubAllEnvs();
    const db = new PGlite();
    await db.waitReady;
    pool = new PGlitePool(db);
    await ensureDocumentSchema(qp());
    await ensureStageMetaSchema(qp());
    const { ensureTeachingPackageSchema } = await import('@/lib/persistence/teaching-package');
    await ensureTeachingPackageSchema(qp());
  });

  afterEach(async () => {
    await pool.end();
    vi.unstubAllEnvs();
  });

  it('returns approved + working versions, latest attempt, and the sequence watermark', async () => {
    const { insertVersion, insertAttempt, insertWebhookDelivery, recordComparisonCandidate } =
      await import('@/lib/persistence/teaching-package');
    const agg = { tenantId: 'tenant-agg', learningItem: { type: 'lesson' as const, id: 'li-agg' } };
    for (const stageId of ['stage-none-1', 'stage-none-2']) {
      await pool.query(
        `INSERT INTO document_stages (id, name, created_at, updated_at, data)
         VALUES ($1, 'seed', 1, 1, '{}'::jsonb)`,
        [stageId],
      );
    }
    const approved = await insertVersion(qp(), {
      id: 'tpv-agg-1',
      aggregate: agg,
      version: 1,
      status: 'approved',
      currentStageId: 'stage-none-1',
      teachingModel: { key: 'g5', version: 'g5.v1' },
      now: 1,
    });
    const working = await insertVersion(qp(), {
      id: 'tpv-agg-2',
      aggregate: agg,
      version: 2,
      status: 'draft',
      currentStageId: 'stage-none-2',
      predecessorVersionId: 'tpv-agg-1',
      teachingModel: { key: 'g5', version: 'g5.v1' },
      now: 2,
    });
    await insertAttempt(qp(), {
      id: 'tpa-agg-1',
      aggregate: agg,
      kind: 'initial',
      status: 'succeeded',
      requestedByActorRef: 'a',
      teachingModel: { key: 'g5', version: 'g5.v1' },
      inputSnapshot: {
        learningItem: agg.learningItem,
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
      now: 3,
    });
    await insertWebhookDelivery(qp(), {
      id: 'tpe-1',
      aggregate: agg,
      sequence: 1,
      eventType: 'teaching_package.status_changed',
      occurredAt: 4,
      payload: {},
      now: 4,
    });
    await insertWebhookDelivery(qp(), {
      id: 'tpe-2',
      aggregate: agg,
      sequence: 2,
      eventType: 'teaching_package.generation_succeeded',
      occurredAt: 5,
      payload: {},
      now: 5,
    });

    vi.stubEnv('DATABASE_URL', `postgres://tp-aggregate-${randomUUID()}`);
    vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'aggregate-test-key');
    vi.stubEnv('OPENMAIC_AGENT_RUNTIME_ENABLED', 'true');
    const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
    await getServerPersistenceProvider(process.env.DATABASE_URL!, () => pool as never);
    const { GET } = await import('@/app/api/teaching-packages/aggregate/route');
    const request = new NextRequest(
      'https://example.test/api/teaching-packages/aggregate?tenantId=tenant-agg&learningItemType=lesson&learningItemId=li-agg',
      { headers: { authorization: 'Bearer aggregate-test-key' } },
    );
    const legacy = await GET(request);
    expect(legacy.status).toBe(200);
    expect(await legacy.json()).not.toHaveProperty('comparisonCandidates');
    await recordComparisonCandidate(qp(), approved, {
      teachingMode: 'slide',
      stageId: 'stage-none-1',
      revision: 7,
    });
    await recordComparisonCandidate(qp(), working, {
      teachingMode: 'whiteboard',
      stageId: 'stage-none-2',
      revision: 9,
    });
    const response = await GET(request);
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result.approvedVersion?.id).toBe('tpv-agg-1');
    expect(result.workingVersion?.id).toBe('tpv-agg-2');
    expect(result.latestAttempt?.id).toBe('tpa-agg-1');
    expect(result.latestAggregateSequence).toBe(2);
    expect(result.comparisonCandidates).toEqual([
      {
        teachingMode: 'slide',
        versionId: 'tpv-agg-1',
        versionNumber: 1,
        stageId: 'stage-none-1',
        revision: 7,
      },
      {
        teachingMode: 'whiteboard',
        versionId: 'tpv-agg-2',
        versionNumber: 2,
        stageId: 'stage-none-2',
        revision: 9,
      },
    ]);
    // No Stage/Scene/history document rides along.
    expect(JSON.stringify(result)).not.toContain('scenes');
  });
});

describe('safe error descriptors (plan §4.4.6)', () => {
  it('extracts name/code/status and drops messages', async () => {
    const { describeErrorSafely } = await import('@/lib/server/teaching-package/safe-error');
    const error = new Error('https://r2.example.test/lesson.pdf?X-Amz-Signature=SECRET leaked');
    (error as Error & { code?: string }).code = 'CONTENT_RESOURCE_DOWNLOAD_FAILED';
    const descriptor = describeErrorSafely(error);
    expect(descriptor).toEqual({
      name: 'Error',
      code: 'CONTENT_RESOURCE_DOWNLOAD_FAILED',
    });
    expect(JSON.stringify(descriptor)).not.toContain('X-Amz-Signature');
    expect(describeErrorSafely('a string')).toEqual({ name: 'Error' });
    expect(describeErrorSafely({ name: 'FetchError', status: 502 })).toEqual({
      name: 'FetchError',
      status: 502,
    });
  });
});

import { validateTeachingEngineIntegrationConfig } from '@/lib/server/teaching-package/safe-error';

describe('teaching engine integration fail-fast config (plan §4.4.6)', () => {
  const base = {
    serviceKey: 'svc-key',
    isProduction: true,
    allowInsecureLoopbackWebhook: false,
    databaseUrl: 'postgres://configured',
    webhookUrl: 'https://kafuo.test/hook',
    webhookSecret: 'whsec-distinct',
  };

  it('accepts a fully configured production deployment', () => {
    expect(() => validateTeachingEngineIntegrationConfig({ ...base })).not.toThrow();
  });

  it('allows an explicitly opted-in loopback webhook for a local production build', () => {
    expect(() =>
      validateTeachingEngineIntegrationConfig({
        ...base,
        allowInsecureLoopbackWebhook: true,
        webhookUrl: 'http://localhost:8000/webhooks',
      }),
    ).not.toThrow();
    expect(() =>
      validateTeachingEngineIntegrationConfig({
        ...base,
        allowInsecureLoopbackWebhook: true,
        webhookUrl: 'http://kafuo.internal/webhooks',
      }),
    ).toThrow(/must be an https URL/);
  });

  it('refuses the missing webhook URL, missing secret and shared secret combinations', () => {
    expect(() => validateTeachingEngineIntegrationConfig({ ...base, webhookUrl: '' })).toThrow(
      /TEACHING_ENGINE_WEBHOOK_URL/,
    );
    expect(() => validateTeachingEngineIntegrationConfig({ ...base, webhookSecret: '' })).toThrow(
      /TEACHING_ENGINE_WEBHOOK_SECRET/,
    );
    expect(() =>
      validateTeachingEngineIntegrationConfig({ ...base, webhookSecret: base.serviceKey }),
    ).toThrow(/must differ/);
    expect(() => validateTeachingEngineIntegrationConfig({ ...base, databaseUrl: '' })).toThrow(
      /DATABASE_URL/,
    );
  });
});
