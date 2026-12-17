/** Real PostgreSQL (PGlite) contracts; no credentials, providers or live data. */
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureTeachingModelAttemptsSchema } from '@/lib/persistence/teaching-model-attempts';
import {
  observeMediaCall,
  ensureGenerationUsageSchema,
  finishGenerationUsage,
} from '@/lib/persistence/generation-usage';
import {
  queryAttemptVoiceUsage,
  queryConsumptionReport,
  type ReportFilter,
} from '@/lib/server/consumption/report';
import { authenticateServiceRequest } from '@/lib/server/teaching-package/service-auth';

const db = new PGlite();
const filter: ReportFilter = { tenant_id: '1', since: 100, until: 1000 };
async function attempt(id: string, tenant: string, patch: Record<string, unknown> = {}) {
  const row = {
    id,
    tenant_id: tenant,
    capability: 'free_chat',
    subject_code: 'MATH',
    policy_version: 'historical',
    stage: 'free-chat-reply',
    provider_id: 'openai',
    model_id: 'gpt-5.6-luna',
    model_string: 'openai:gpt-5.6-luna',
    role: 'primary',
    attempt_index: 1,
    accounting_status: 'complete',
    outcome: 'succeeded',
    input_tokens_total: 100,
    cache_read_tokens: 25,
    output_tokens_total: 40,
    reasoning_tokens: 10,
    cost_usd: '0.0001',
    cost_basis: 'full',
    rate_card_version: 'original-card',
    usage_available: true,
    started_at: 500,
    origin: 'openmaic_runtime',
    turn_id: `turn-${id}`,
    worker_id: 'test',
    created_at: 500,
    ...patch,
  };
  await db.query(
    `INSERT INTO teaching_model_attempts (${Object.keys(row).join(',')}) VALUES (${Object.keys(row)
      .map((_, i) => `$${i + 1}`)
      .join(',')})`,
    Object.values(row),
  );
}

beforeAll(async () => {
  await ensureTeachingModelAttemptsSchema(db);
  await db.exec(`CREATE TABLE teaching_package_generation_attempts (id text PRIMARY KEY,tenant_id text,version_id text,input_snapshot jsonb);
    CREATE TABLE tutor_help_sessions (id text PRIMARY KEY,tenant_id text,version_id text);
    CREATE TABLE teaching_package_versions (id text PRIMARY KEY,tenant_id text,learning_item_id text);`);
  await ensureGenerationUsageSchema(db);
  await attempt('original', '1');
  await attempt('retry', '1', {
    role: 'fallback',
    attempt_index: 2,
    outcome: 'provider_error',
    cost_usd: '0.0002',
    model_id: 'qwen-fallback',
    provider_id: 'qwen',
    turn_id: 'turn-original',
    origin: 'kafuo_backend',
  });
  await attempt('missing', '1', {
    cost_usd: null,
    cost_basis: null,
    input_tokens_total: null,
    cache_read_tokens: null,
    reasoning_tokens: null,
    output_tokens_total: null,
    usage_available: false,
    accounting_status: 'incomplete',
    outcome: null,
  });
  await attempt('other-tenant', '2');
  await attempt('upper', '1', {
    cost_usd: '0.0003',
    cost_basis: 'no_cache_detail',
    cache_read_tokens: null,
  });
  await db.query(
    `INSERT INTO generation_usage_events (id,tenant_id,created_at,category,feature,provider,model,request_id,status,accounting_status,characters) VALUES ('narration','1',600,'production','lesson_narration','cartesia','sonic-historical','tts-1','succeeded','complete',123),('unscoped',NULL,600,'production','lesson_narration','cartesia','sonic','tts-2','succeeded','complete',999)`,
  );
});
afterAll(async () => {
  await db.close();
});

describe('consumption read projection', () => {
  it('excludes only unsent generation requests and retains uncertain provider and runtime rows', async () => {
    const tenant_id = 'unsent-test';
    await attempt('model-unsent', tenant_id, {
      capability: 'package_generation',
      generation_attempt_id: 'build',
      turn_id: null,
      ttft_unavailable_reason: 'not_called',
      outcome: 'aborted',
      cost_usd: null,
    });
    await attempt('runtime-limit', tenant_id, {
      ttft_unavailable_reason: 'not_called',
      outcome: 'budget_assertion_failed',
      cost_usd: null,
    });
    await attempt('provider-failed', tenant_id, {
      capability: 'package_generation',
      generation_attempt_id: 'build',
      turn_id: null,
      outcome: 'provider_error',
      cost_usd: null,
    });
    const result = await queryConsumptionReport(db, { ...filter, tenant_id, mode: 'records' });
    expect((result.records as { id: string }[]).map((r) => r.id).sort()).toEqual([
      'engine:attempt:provider-failed',
      'engine:attempt:runtime-limit',
    ]);
  });
  it('counts each ledger attempt once including backend-origin fallback, excludes other tenant/unscoped events', async () => {
    await db.exec(
      "INSERT INTO generation_usage_events (id,tenant_id,created_at,category,feature,provider,request_id,status,accounting_status,characters) VALUES ('unsent-general','1',600,'production','lesson_narration','cartesia','tts-3','not_called','complete',999)",
    );
    const result = await queryConsumptionReport(db, filter);
    const t = result.totals as Record<string, unknown>;
    expect(t.attempts).toBe(5);
    expect(Number(t.recorded_cost_usd)).toBeCloseTo(0.0003);
    expect(Number(t.estimated_cost_usd)).toBeCloseTo(0.0003);
    expect(t.recorded_priced).toBe(2);
    expect(t.retries).toBe(1);
    expect(t.fallbacks).toBe(1);
    expect(t.incomplete).toBe(1);
    expect(t.unpriced).toBe(2);
    expect(Number(t.characters)).toBe(123);
    expect(t.credits).toBeNull();
  });
  it('does not add cache or reasoning subsets to inclusive totals', async () => {
    const result = await queryConsumptionReport(db, filter);
    const t = result.totals as Record<string, unknown>;
    expect(Number(t.input_tokens)).toBe(300);
    expect(Number(t.output_tokens)).toBe(120);
    expect(Number(t.cached_tokens)).toBe(50);
    expect(Number(t.reasoning_tokens)).toBe(30);
  });
  it('keeps historical model and rate card and never exposes content/error columns', async () => {
    const result = await queryConsumptionReport(db, { ...filter, mode: 'records' });
    const rows = result.records as Record<string, unknown>[];
    const row = rows.find((r) => r.id === 'engine:attempt:original')!;
    expect(row.model).toBe('gpt-5.6-luna');
    expect(row.rate_card_version).toBe('original-card');
    for (const field of [
      'error_message',
      'text',
      'context_summary',
      'title',
      'prompt',
      'input_snapshot',
    ])
      expect(row).not.toHaveProperty(field);
    expect(row.lesson_id).toBeNull(); // Learning Item id is not a Lesson id.
  });
  it('supports exact provider/model/feature/status filters without SQL interpolation', async () => {
    const result = await queryConsumptionReport(db, {
      ...filter,
      provider: 'qwen',
      model: 'qwen-fallback',
      status: 'provider_error',
    });
    expect((result.totals as Record<string, unknown>).attempts).toBe(1);
    const hostile = await queryConsumptionReport(db, {
      ...filter,
      provider: "qwen'; DROP TABLE teaching_model_attempts;--",
    });
    expect((hostile.totals as Record<string, unknown>).attempts).toBe(0);
  });
  it('pages deterministically through equal timestamps and does not duplicate records', async () => {
    const first = await queryConsumptionReport(db, { ...filter, mode: 'records', limit: 2 });
    const rows = first.records as { id: string; occurred_at: number }[];
    expect(rows).toHaveLength(3);
    const last = rows[1]!;
    const next = await queryConsumptionReport(db, {
      ...filter,
      mode: 'records',
      limit: 2,
      cursor_time: last.occurred_at,
      cursor_id: last.id,
    });
    expect(
      (next.records as { id: string }[]).some((r) => rows.slice(0, 2).some((a) => a.id === r.id)),
    ).toBe(false);
  });
  it('keeps incompatible units separate and group query is bounded', async () => {
    const result = await queryConsumptionReport(db, {
      ...filter,
      mode: 'groups',
      group_by: 'provider',
      limit: 1,
    });
    expect(result.groups).toHaveLength(2);
    const tts = await queryConsumptionReport(db, { ...filter, provider: 'cartesia' });
    expect(Number((tts.totals as Record<string, unknown>).characters)).toBe(123);
    expect((tts.totals as Record<string, unknown>).input_tokens).toBeNull();
  });
  it('rolls up actual partial voice usage by exact attempt and concrete mode', async () => {
    await db.exec(`
      INSERT INTO teaching_package_generation_attempts (id,tenant_id,version_id,input_snapshot) VALUES
        ('wb-a','voice-owner','v-wb','{"resolvedTeachingMode":"whiteboard","requirementPreview":"hidden"}'),
        ('wb-b','voice-owner','v-wb','{"resolvedTeachingMode":"whiteboard"}'),
        ('slides','voice-owner','v-slides','{"resolvedTeachingMode":"slide"}'),
        ('unresolved','voice-owner','v-old','{"teachingMode":"whiteboard","resolvedTeachingMode":"automatic"}'),
        ('cross-tenant','other-owner','v-wb','{"resolvedTeachingMode":"whiteboard"}');
    `);
    async function event(
      id: string,
      attemptId: string,
      {
        tenant = 'voice-owner',
        seconds,
        providerWorkMs,
        retry = false,
        status = 'succeeded',
        feature = 'lesson_narration',
        category = 'production',
        at = 600,
      }: {
        tenant?: string;
        seconds?: number;
        providerWorkMs?: number;
        retry?: boolean;
        status?: string;
        feature?: string;
        category?: string;
        at?: number;
      } = {},
    ) {
      await db.query(
        `INSERT INTO generation_usage_events
          (id,tenant_id,created_at,category,feature,provider,request_id,generation_attempt_id,characters,retry)
          VALUES ($1,$2,$3,$4,$5,'fixture-provider',$6,$7,80,$8)`,
        [id, tenant, at, category, feature, 'one-run', attemptId, retry],
      );
      await finishGenerationUsage({ id, pool: db }, status, {
        ...(seconds !== undefined ? { seconds } : {}),
        providerWorkMs,
        inputTokens: 12,
      });
    }
    await event('unsent-voice', 'wb-a', { status: 'not_called' });
    await event('voice-partial', 'wb-a', {
      seconds: 0.125,
      providerWorkMs: 120,
      status: 'unusable_output',
    });
    await event('voice-retry', 'wb-a', { seconds: 1.25, providerWorkMs: 0, retry: true });
    await event('voice-measurement-missing', 'wb-a', {
      seconds: Number.NaN,
      providerWorkMs: -100,
      status: 'provider_error',
    });
    await event('voice-slide', 'slides', { seconds: 4 });
    await event('voice-unresolved', 'unresolved');
    await event('voice-outside-window', 'wb-b', { seconds: 100, providerWorkMs: 100, at: 1000 });
    await event('voice-runtime', 'wb-b', {
      seconds: 100,
      category: 'runtime',
      feature: 'dynamic_tts',
    });
    await event('voice-image', 'wb-b', { seconds: 100, feature: 'package_image' });
    await event('voice-mismatched-event-tenant', 'wb-b', { tenant: 'other-owner', seconds: 100 });
    await event('voice-mismatched-attempt-tenant', 'cross-tenant', { seconds: 100 });

    const { attempts, byTeachingMode } = await queryAttemptVoiceUsage(db, {
      tenant_id: 'voice-owner',
      since: 100,
      until: 1000,
      attempt_ids: ['wb-a', 'wb-a', 'wb-b', 'slides', 'unresolved', 'cross-tenant', 'missing'],
    });
    expect(attempts.map((row) => row.generation_attempt_id)).toEqual([
      'slides',
      'unresolved',
      'wb-a',
      'wb-b',
    ]);
    expect(attempts[0]).toMatchObject({
      teaching_mode: 'slide',
      provider_calls: 1,
      measured_calls: 1,
      timed_calls: 0,
      provider_work_ms: null,
    });
    expect(attempts[1]).toMatchObject({
      teaching_mode: null,
      provider_calls: 1,
      measured_calls: 0,
      seconds: null,
    });
    expect(attempts[2]).toMatchObject({
      teaching_mode: 'whiteboard',
      provider_calls: 3,
      succeeded_calls: 1,
      retries: 1,
      measured_calls: 2,
      timed_calls: 2,
      provider_work_ms: 120,
      recorded_cost_usd: null,
    });
    expect(Number(attempts[2]?.seconds)).toBe(1.375);
    expect(Number(attempts[2]?.characters)).toBe(240);
    expect(Number(attempts[2]?.input_tokens)).toBe(36);
    expect(attempts[3]).toMatchObject({
      teaching_mode: 'whiteboard',
      provider_calls: 0,
      seconds: null,
      timed_calls: 0,
      provider_work_ms: null,
    });
    expect(byTeachingMode.map(({ teaching_mode }) => teaching_mode)).toEqual([
      'slide',
      'whiteboard',
      null,
    ]);
    expect(byTeachingMode[1]).not.toHaveProperty('generation_attempt_id');
    expect(Number(byTeachingMode[1]?.seconds)).toBe(1.375);
    expect(byTeachingMode[1]).toMatchObject({ timed_calls: 2, provider_work_ms: 120 });
    expect(Number(byTeachingMode[0]?.seconds)).toBe(4);
    expect(byTeachingMode[2]?.seconds).toBeNull();
    for (const row of [...attempts, ...byTeachingMode]) {
      expect(row).not.toHaveProperty('input_snapshot');
      expect(row).not.toHaveProperty('requirementPreview');
    }

    const legacy = await queryConsumptionReport(db, { ...filter, mode: 'records' });
    expect(legacy.records).toHaveLength(5);
    expect(legacy.records?.find((row) => row.id === 'engine:usage:narration')).toMatchObject({
      seconds: null,
      cost_usd: null,
      usage_basis: 'submitted_quantity',
    });
    for (const row of legacy.records ?? []) {
      expect(row).not.toHaveProperty('teaching_mode');
      expect(row).not.toHaveProperty('generation_attempt_id');
    }
  });

  it('requires service credential independently of browser access', () => {
    expect(() => authenticateServiceRequest({ headers: new Headers() })).toThrow();
  });
});

it('observational media wrapping preserves the provider result and failure', async () => {
  const input = {
    category: 'production' as const,
    feature: 'package_image',
    provider: 'test',
    model: 'test',
    requestId: 'test',
    retry: false,
    images: 1,
  };
  expect(await observeMediaCall(input, async () => 'image')).toBe('image');
  const error = new Error('provider unavailable');
  await expect(
    observeMediaCall(input, async () => {
      throw error;
    }),
  ).rejects.toBe(error);
});

it('measures one build across resumes, excluding unrelated attempts and unpriced totals', async () => {
  const { packageCostReport } = await import('@/lib/server/consumption/package-cost');
  await db.exec(`
 ALTER TABLE teaching_package_generation_attempts ADD COLUMN kind text DEFAULT 'initial', ADD COLUMN request_digest text DEFAULT 'same', ADD COLUMN status text, ADD COLUMN learning_item_id text, ADD COLUMN learning_item_type text, ADD COLUMN produced_stage_id text;
 CREATE TABLE document_scenes(stage_id text,data jsonb);
 INSERT INTO document_scenes VALUES('done','{"actions":[{"type":"speech","audioProvenance":{"measuredDurationMs":30000}}]}');
 INSERT INTO teaching_package_generation_attempts(id,tenant_id,version_id,status,learning_item_id,learning_item_type,input_snapshot,produced_stage_id) VALUES
 ('prev','own',null,'failed','214','lesson','{}',null),
 ('done','own','v','succeeded','214','lesson','{"resumeFailedAttemptId":"prev","teachingMode":"whiteboard"}','done'),
 ('fresh','own','v','failed','214','lesson','{}',null);
 INSERT INTO generation_usage_events(id,tenant_id,created_at,category,feature,provider,generation_attempt_id,request_id,status,accounting_status,characters)
 VALUES('unsent','own',1,'production','lesson_narration','cartesia-tts','prev','never','not_called','complete',2000),
 ('charge','own',1,'production','lesson_narration','cartesia-tts','prev','one','succeeded','complete',1000);
 `);
  for (const id of ['prev', 'done', 'fresh'])
    await attempt('cost-' + id, 'own', {
      generation_attempt_id: id,
      turn_id: null,
      stage: 'scene-actions',
      scene_id: 'scene',
      cost_usd: 1,
    });
  await attempt('pre-dispatch-abort', 'own', {
    generation_attempt_id: 'prev',
    turn_id: null,
    stage: 'scene-actions',
    scene_id: 'scene',
    started_at: 400,
    ttft_unavailable_reason: 'not_called',
    outcome: 'aborted',
    cost_usd: null,
  });
  expect(await packageCostReport(db, 'other', 'done')).toBeNull();
  const withoutRate = await packageCostReport(db, 'own', 'done');
  expect(withoutRate?.estimated_total_usd).toBeNull();
  expect(withoutRate?.priced_subtotal_usd).toBe(2);
  expect(withoutRate?.whiteboard_cost_comparison).toEqual({
    reference_usd: 5,
    scope: 'attributed_work',
    enforced: false,
    status: 'incomplete',
  });
  expect(
    (await packageCostReport(db, 'own', 'done', '3'))?.whiteboard_cost_comparison?.status,
  ).toBe('within');
  expect(
    (await packageCostReport(db, 'own', 'done', '3.01'))?.whiteboard_cost_comparison?.status,
  ).toBe('above');
  expect(await packageCostReport(db, 'own', 'fresh')).not.toHaveProperty(
    'whiteboard_cost_comparison',
  );
  const result = await packageCostReport(db, 'own', 'done', '0.05');
  expect(result).toMatchObject({
    recorded_model_usd: 2,
    estimated_total_usd: 2.05,
    estimated_usd_per_scene: 2.05,
    estimated_usd_per_spoken_minute: 4.1,
    size: { scenes: 1, spoken_seconds: 30 },
  });
  expect(result?.stages.filter((x) => x.repeat_usd === 1)).toHaveLength(1);
  await db.exec(
    "UPDATE teaching_package_generation_attempts SET request_digest='other' WHERE id='prev'",
  );
  expect(
    (await packageCostReport(db, 'own', 'done', '4'))?.whiteboard_cost_comparison?.status,
  ).toBe('incomplete');
  await db.exec(
    "UPDATE teaching_package_generation_attempts SET request_digest='same' WHERE id='prev'",
  );
  await attempt('cost-missing', 'own', {
    generation_attempt_id: 'done',
    turn_id: null,
    cost_usd: null,
  });
  expect((await packageCostReport(db, 'own', 'done', '0.05'))?.estimated_total_usd).toBeNull();
});
