import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ensureGenerationUsageSchema } from '@/lib/persistence/generation-usage';
import {
  ensureTeachingModelAttemptsSchema,
  insertStartedAttempt,
  type StartedAttemptInput,
  type TeachingModelAttemptRow,
} from '@/lib/persistence/teaching-model-attempts';
import {
  ensureTeachingPackageSchema,
  insertAttempt,
  insertVersion,
} from '@/lib/persistence/teaching-package';
import { insertQueuedReview } from '@/lib/server/teaching-package/package-review-store';
import {
  buildPairedTeachingModelReport,
  parsePairedReportArgs,
  renderPairedTeachingModelReport,
} from '@/lib/server/teaching-model/report';
import { ensureDocumentSchema, ensureStageMetaSchema } from '../teaching-package/helpers';

const tenantId = 'tenant-pair';
const learningItem = { type: 'lesson', id: 'algebra' } as const;
const aggregate = { tenantId, learningItem };
const filter = {
  tenantId,
  attemptIds: ['slides', 'whiteboard'] as const,
  since: 1_000,
  until: 2_000,
};
const teachingModel = { key: 'g5', version: 'g5.v16' };
const versionId = 'fixture-version';

function args(extra: string[] = []) {
  return [
    '--paired',
    '--tenant',
    tenantId,
    '--attempt',
    'slides',
    '--attempt',
    'whiteboard',
    '--since',
    '2026-12-09',
    '--until',
    '2026-12-10T00:00:00Z',
    ...extra,
  ];
}

describe('paired report arguments', () => {
  it('activates only on explicit paired mode and keeps the ordinary reporting flags', () => {
    expect(parsePairedReportArgs(['--tenant', tenantId, '--json'])).toBeNull();
    expect(parsePairedReportArgs(args(['--json']))).toEqual({
      tenantId,
      attemptIds: filter.attemptIds,
      since: Date.parse('2026-12-09') / 1000,
      until: Date.parse('2026-12-10') / 1000,
      json: true,
    });
  });

  it.each([
    [['--attempt', 'slides'], '--attempt requires --paired'],
    [args(['--tenant', 'other']), '--tenant may only be specified once'],
    [args().filter((_, i) => i !== 5 && i !== 6), 'Specify --attempt exactly twice'],
    [
      args().map((value) => (value === 'whiteboard' ? 'slides' : value)),
      'two distinct attempt IDs',
    ],
    [args().map((value) => (value === tenantId ? '' : value)), 'exact tenant ID'],
    [
      args().map((value) => (value === '2026-12-09' ? '2026-12-09T10:00:00' : value)),
      'explicit offset',
    ],
    [args().map((value) => (value === '2026-12-09' ? '2026-02-30' : value)), 'valid ISO date'],
    [args().map((value) => (value === '2026-12-09' ? '2026-12-11' : value)), 'since before until'],
  ])('refuses invalid selection %#', (command, message) => {
    expect(() => parsePairedReportArgs(command)).toThrow(message);
  });
});

describe('tenant-scoped paired teaching-model report', () => {
  let db: PGlite;
  async function sourceAttempt(
    id: string,
    mode: string,
    owner = tenantId,
    itemId: string = learningItem.id,
    type: 'lesson' | 'section' = 'lesson',
  ) {
    await insertAttempt(db, {
      id,
      kind: 'initial',
      status: 'succeeded',
      requestedByActorRef: 'fixture-author',
      teachingModel,
      aggregate: { tenantId: owner, learningItem: { id: itemId, type } },
      inputSnapshot: { resolvedTeachingMode: mode } as never,
      now: 900_000,
    });
  }

  async function ledger(
    id: string,
    attemptId: string,
    input: Partial<Omit<StartedAttemptInput, 'association'>> = {},
    association: Partial<Extract<StartedAttemptInput['association'], { kind: 'generation' }>> = {},
    result?: Partial<TeachingModelAttemptRow>,
  ) {
    await insertStartedAttempt(db, {
      id,
      tenantId,
      capability: 'package_generation',
      subjectCode: 'MATH',
      policyVersion: 'fixture',
      stage: 'scene-actions',
      providerId: 'test',
      modelId: 'synthetic',
      modelString: 'test:synthetic',
      thinkingLabel: null,
      role: 'primary',
      attemptIndex: 1,
      origin: 'openmaic_runtime',
      startedAt: 1_000,
      workerId: 'fixture-worker',
      ...input,
      association: {
        kind: 'generation',
        generationAttemptId: attemptId,
        versionId,
        generationRun: 1,
        ...association,
      },
    });
    if (!result) return;
    const columns = {
      accounting_status: 'complete',
      outcome: 'succeeded',
      usage_available: true,
      total_ms: 120,
      input_tokens_total: 600,
      output_tokens_total: 90,
      cache_read_reported: true,
      cache_read_tokens: 0,
      rate_card_version: 'synthetic-tariff-free-fixture',
      cost_basis: 'full',
      cost_usd: '0.01000000',
      ...result,
    };
    const names = Object.keys(columns);
    await db.query(
      `UPDATE teaching_model_attempts SET ${names.map((name, i) => `${name} = $${i + 2}`).join(', ')} WHERE id = $1`,
      [id, ...Object.values(columns)],
    );
  }

  async function voice(id: string, patch: Record<string, unknown>) {
    const record = {
      id,
      tenant_id: tenantId,
      created_at: 1_090,
      category: 'production',
      feature: 'lesson_narration',
      provider: 'fixture',
      model: 'voice',
      request_id: id,
      generation_attempt_id: 'whiteboard',
      status: 'succeeded',
      accounting_status: 'complete',
      seconds: '1.25',
      characters: 41,
      input_tokens: 90,
      output_tokens: 16,
      ...patch,
    };
    const keys = Object.keys(record);
    await db.query(
      `INSERT INTO generation_usage_events (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')})`,
      Object.values(record),
    );
  }

  beforeAll(async () => {
    db = new PGlite();
    await db.waitReady;
    await ensureDocumentSchema(db);
    await ensureStageMetaSchema(db);
    await ensureTeachingPackageSchema(db);
    await ensureTeachingModelAttemptsSchema(db);
    await ensureGenerationUsageSchema(db);
    await db.query(
      "INSERT INTO document_stages (id, name, created_at, updated_at, data) VALUES ('paired-stage', 'Fixture', 1, 1, '{}')",
    );
    await insertVersion(db, {
      id: versionId,
      aggregate,
      version: 1,
      status: 'draft',
      currentStageId: 'paired-stage',
      teachingModel,
      now: 1,
    });
    await sourceAttempt('slides', 'slide');
    await sourceAttempt('whiteboard', 'whiteboard');
    await sourceAttempt('other-slide', 'slide');
    await sourceAttempt('unresolved', 'automatic');
    await sourceAttempt('foreign', 'whiteboard', 'other-tenant');
    await sourceAttempt('other-lesson', 'whiteboard', tenantId, 'fractions');
    await sourceAttempt('section', 'whiteboard', tenantId, learningItem.id, 'section');
    await db.query(
      "UPDATE teaching_package_generation_attempts SET generation_runs=2, started_at=1000000, completed_at=1009900 WHERE id='whiteboard'",
    );
    await db.query(
      "UPDATE teaching_package_generation_attempts SET generation_runs=1, started_at=1000000, completed_at=1009100 WHERE id='slides'",
    );
    await insertQueuedReview(db, {
      id: 'linked-review',
      aggregate,
      versionId,
      attemptId: 'whiteboard',
      stageId: 'paired-stage',
      subjectCode: 'MATH',
      now: 1_000_000,
    });
    await db.query(
      "UPDATE teaching_package_reviews SET status='unavailable' WHERE id='linked-review'",
    );
    await db.query(
      `INSERT INTO teaching_package_scene_regenerations
      (id, tenant_id, version_id, stage_id, scene_id, scene_order, idempotency_key, request_digest,
       instruction, reason, actor_ref, status, attempt_token, lease_expires_at, base_scene_rev, previous_scene, requested_at)
      VALUES ('linked-correction', $1, $2, 'paired-stage', 'scene', 1, 'fixture-correction', 'digest',
       'private instruction', 'private reason', 'editor', 'failed', 'token', 1, 1, '{}', 1000000)`,
      [tenantId, versionId],
    );

    await ledger(
      'slide-success',
      'slides',
      {},
      {},
      { cache_write_reported: true, cache_write_tokens: 4 },
    );
    await ledger(
      'native-initial',
      'whiteboard',
      {},
      {},
      {
        outcome: 'provider_error',
        cost_usd: '0.12000000',
        total_ms: 100,
        cache_read_tokens: 200,
        cache_write_reported: true,
        cache_write_tokens: 120,
      },
    );
    await ledger(
      'native-fallback',
      'whiteboard',
      { attemptIndex: 2, role: 'fallback' },
      { generationRun: 2 },
      {
        cost_basis: 'no_cache_detail',
        cost_usd: '0.03000000',
        total_ms: 200,
        cache_read_reported: false,
        cache_read_tokens: null,
      },
    );
    await ledger(
      'native-review',
      'whiteboard',
      { capability: 'package_review', stage: 'package-review' },
      { reviewId: 'linked-review' },
      { cost_usd: '0.04000000', total_ms: 400 },
    );
    await ledger(
      'native-correction',
      'whiteboard',
      { capability: 'scene_regeneration' },
      { sceneRegenerationId: 'linked-correction' },
      { cost_usd: '0.02000000', total_ms: 70 },
    );
    await ledger(
      'native-insert',
      'whiteboard',
      { capability: 'scene_insertion' },
      {},
      {
        outcome: 'timeout',
        cost_usd: null,
        cost_basis: null,
        usage_available: false,
        total_ms: 60,
        input_tokens_total: null,
        output_tokens_total: null,
        cache_read_tokens: null,
        cache_read_reported: false,
      },
    );
    await ledger('native-started', 'whiteboard');
    await ledger('other-attempt', 'other-slide', {}, {}, { cost_usd: '9.99' });
    await ledger(
      'wrong-tenant',
      'whiteboard',
      { tenantId: 'other-tenant' },
      {},
      { cost_usd: '9.99' },
    );
    await ledger('outside-window', 'whiteboard', { startedAt: 2_000 }, {}, { cost_usd: '9.99' });
    await ledger('unrelated-help', 'whiteboard', { capability: 'help' }, {}, { cost_usd: '9.99' });

    await voice('native-voice-ok', { provider_work_ms: 100 });
    await voice('native-voice-failed', {
      status: 'provider_error',
      retry: true,
      seconds: '0.25',
      characters: 51,
      provider_work_ms: 250,
    });
    await voice('native-voice-started', {
      status: 'started',
      accounting_status: 'started',
      seconds: null,
      characters: 6,
    });
    await voice('slide-voice', { generation_attempt_id: 'slides', seconds: '1.0' });
    await voice('wrong-owner-voice', { tenant_id: 'other-tenant', seconds: '500' });
    await voice('outside-voice', { created_at: 2_000, seconds: '500' });
    await voice('other-attempt-voice', { generation_attempt_id: 'other-slide', seconds: '500' });
    await voice('dynamic-voice', { category: 'runtime', feature: 'dynamic_tts', seconds: '500' });
  });

  afterAll(async () => db?.close());

  it('reports model costs once, separates failed work and keeps unknown voice billing visible', async () => {
    const report = await buildPairedTeachingModelReport(db, filter);
    expect(report).toMatchObject({
      tenantId,
      lessonId: 'algebra',
      window: { since: 1000, until: 2000 },
      combinedCostComparison: null,
      slide: {
        attemptId: 'slides',
        mode: 'slide',
        model: { totals: { attempts: 1, recordedModelUsd: '0.01000000' } },
      },
      whiteboard: {
        attemptId: 'whiteboard',
        mode: 'whiteboard',
        generationRuns: 2,
        elapsed: { queuedToFinishMs: 109900, lastClaimToFinishMs: 9900 },
        combinedUsd: null,
        audioReuse: null,
        voiceProviderWorkMs: 350,
        model: {
          totals: {
            attempts: 6,
            succeeded: 3,
            failedWork: 4,
            incomplete: 1,
            providerRetries: 1,
            providerFallbacks: 1,
            laterRuns: 1,
            recordedCostRows: 3,
            upperBoundRows: 1,
            unpricedCompleteRows: 1,
            recordedModelUsd: '0.18000000',
            cacheUpperBoundUsd: '0.03000000',
            failedRecordedModelUsd: '0.18000000',
            failedCacheUpperBoundUsd: null,
            cacheReadReported: 3,
            cacheWriteReported: 1,
            cacheReadTokens: '200',
            cacheWriteTokens: '120',
            usageUnavailable: 1,
            timedCalls: 5,
            providerWorkMs: 830,
            callP50Ms: 100,
            callP95Ms: 360,
          },
        },
        voice: {
          provider_calls: 3,
          succeeded_calls: 1,
          failed_calls: 1,
          incomplete_calls: 1,
          measured_calls: 2,
          timed_calls: 2,
          retries: 1,
          recorded_cost_usd: null,
        },
      },
    });
    expect(Number(report.whiteboard.voice.seconds)).toBe(1.5);
    expect(Number(report.whiteboard.voice.characters)).toBe(98);
    const { phases, stages } = report.whiteboard.model;
    expect(phases.map(({ phase, attempts, failedWork }) => [phase, attempts, failedWork])).toEqual([
      ['corrections', 2, 2],
      ['generation', 3, 1],
      ['review', 1, 1],
    ]);
    expect(stages.map(({ phase, stage }) => [phase, stage])).toEqual([
      ['corrections', 'scene-actions'],
      ['generation', 'scene-actions'],
      ['review', 'package-review'],
    ]);
    const markdown = renderPairedTeachingModelReport(report);
    expect(markdown).toContain('Combined USD and the paired cost verdict are unavailable');
    expect(markdown).toContain('830 ms over 5/6 timed rows');
    expect(markdown).toContain('1.50 audio seconds');
    expect(markdown).toContain('Voice provider work is 350 ms over 2/3 timed rows');
    expect(markdown).not.toContain('private instruction');
    if (process.env.WBTM_EF02_TRACE === '1') {
      process.stdout.write('WB-EF02 ' + JSON.stringify({ report, markdown }) + '\n');
    }
  });

  it('keeps an empty capture distinct from zero measured cost or work', async () => {
    const report = await buildPairedTeachingModelReport(db, {
      ...filter,
      since: 3_000,
      until: 4_000,
    });
    expect(report.whiteboard.model.totals).toMatchObject({
      attempts: 0,
      providerWorkMs: null,
      recordedModelUsd: null,
      cacheUpperBoundUsd: null,
      cacheReadTokens: null,
      callP50Ms: null,
      callP95Ms: null,
    });
    expect(report.whiteboard.model.phases).toEqual([]);
    expect(report.whiteboard.model.stages).toEqual([]);
    expect(report.whiteboard.voice).toMatchObject({
      provider_calls: 0,
      seconds: null,
      timed_calls: 0,
      recorded_cost_usd: null,
    });
    expect(report.whiteboard.voiceProviderWorkMs).toBeNull();
    expect(report.slide.combinedUsd).toBeNull();
  });

  it.each([
    ['foreign', 'tenant-owned attempts'],
    ['other-lesson', 'same lesson'],
    ['section', 'tenant-owned attempts'],
    ['missing', 'tenant-owned attempts'],
    ['other-slide', 'opposite resolved teaching modes'],
    ['unresolved', 'opposite resolved teaching modes'],
    ['slides', 'two distinct attempt IDs'],
  ])('rejects the invalid pair for %s', async (otherId, message) => {
    await expect(
      buildPairedTeachingModelReport(db, { ...filter, attemptIds: ['slides', otherId] }),
    ).rejects.toThrow(message);
  });
});
