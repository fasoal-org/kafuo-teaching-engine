import { getEventListeners } from 'node:events';
import { PGlite } from '@electric-sql/pglite';
import { APICallError } from 'ai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  BOARD_TEXT_IDLE_MS,
  WHITEBOARD_TIMEOUTS,
  singleBoardSignal,
} from '@/lib/server/teaching-model/whiteboard-timeouts';
import { replayAdmission, type ReplayCall } from '../../scripts/whiteboard-writer-replay';
import { boardContract } from '@/lib/server/teaching-package/whiteboard-episode/writer-output';
import { getModelInfo } from '@/lib/ai/providers';
import {
  ensureTeachingModelAttemptsSchema,
  readAttempt,
  readCalibration,
  type TeachingModelAttemptRow,
} from '@/lib/persistence/teaching-model-attempts';
import { BASE_RATE_CARD } from '@/lib/server/teaching-model/rate-card';
import {
  ledgerRetryQueueSize,
  resetLedgerRetryQueueForTests,
  tickLedgerRetryQueue,
} from '@/lib/server/teaching-model/ledger-retry-queue';
import { countExactTokens, effectiveCap, HARD_CAP } from '@/lib/server/tutor/token-budget';

/**
 * Executor contract (contracts §7, plan §7.3/§7.7/§8.7, P3 test list).
 *
 * `@/lib/ai/llm` is mocked so the EXACT params handed to callLLM / streamLLM
 * are captured; `@/lib/server/resolve-model` is mocked so the policy resolves
 * against the real registry without provider clients; the ledger is a real
 * PGlite database wrapped to record the ORDER of started-row insert, provider
 * call and completion update.
 */

const mocks = vi.hoisted(() => ({
  callLLM: vi.fn(),
  streamLLM: vi.fn(),
  events: [] as string[],
}));

vi.mock('@/lib/ai/llm', () => ({
  callLLM: mocks.callLLM,
  streamLLM: mocks.streamLLM,
  // The real mapping for a mocked model: Anthropic adaptive thinking + effort.
  resolveThinkingProviderOptions: (model: { provider?: string }, thinking?: { effort?: string }) =>
    model.provider === 'anthropic' && thinking
      ? { anthropic: { thinking: { type: 'adaptive' }, effort: thinking.effort } }
      : undefined,
}));

vi.mock('@/lib/server/resolve-model', async () => {
  const providers = await import('@/lib/ai/providers');
  return {
    resolveModel: async ({ modelString }: { modelString: string }) => {
      const { providerId, modelId } = providers.parseModelString(modelString);
      return {
        model: { provider: providerId, modelId },
        modelInfo: providers.getModelInfo(providerId, modelId),
        modelString,
        providerId,
        modelId,
        apiKey: 'k',
      };
    },
  };
});

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

/** PGlite with an event recorder and fault injection on the two ledger writes. */
class RecordingPool {
  failInsert = false;
  failUpdate = false;
  constructor(
    readonly db: PGlite,
    readonly events: string[],
  ) {}
  async query<Row extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    params?: unknown[],
  ) {
    if (/^\s*INSERT INTO teaching_model_attempts/i.test(text)) {
      this.events.push('insert');
      if (this.failInsert) throw new Error('ledger down (insert)');
    }
    if (/^\s*UPDATE teaching_model_attempts SET\s+accounting_status = 'complete'/i.test(text)) {
      this.events.push('update');
      if (this.failUpdate) throw new Error('ledger down (update)');
    }
    return this.db.query<Row>(text, params);
  }
  async end() {
    await this.db.close();
  }
}

const T0 = 1_800_000_000_000;
let t = T0;
const now = () => t;
const tick = (ms: number) => {
  t += ms;
};

function apiError(
  statusCode: number,
  extra: Partial<ConstructorParameters<typeof APICallError>[0]> = {},
) {
  return new APICallError({
    message: `HTTP ${statusCode}`,
    url: 'https://provider.example',
    requestBodyValues: {},
    statusCode,
    isRetryable: statusCode === 429 || statusCode >= 500,
    ...extra,
  });
}

const USAGE = { inputTokens: 1000, outputTokens: 50, inputTokenDetails: { cacheReadTokens: 0 } };

function ok(text: string, overrides: Record<string, unknown> = {}) {
  return { text, finishReason: 'stop', usage: USAGE, totalUsage: USAGE, ...overrides };
}

type Part = { type: string; text?: string; error?: unknown; finishReason?: string; at?: number };
function streamOf(parts: Part[], usage: unknown = USAGE) {
  return {
    fullStream: (async function* () {
      for (const part of parts) {
        if (part.at) tick(part.at);
        yield part;
      }
    })(),
    totalUsage: Promise.resolve(usage),
  };
}

const turnCtx = {
  tenantId: '1',
  capability: 'free_chat' as const,
  stage: 'free-chat-turn',
  origin: 'openmaic_runtime' as const,
  association: {
    kind: 'turn' as const,
    turnId: 'turn-1',
    conversationId: 'conv-1',
    studentRef: 'stu-1',
  },
};

const generationCtx = {
  tenantId: '1',
  capability: 'package_generation' as const,
  stage: 'scene-content:slide',
  origin: 'openmaic_runtime' as const,
  association: { kind: 'generation' as const, generationAttemptId: 'ga-1', generationRun: 1 },
};

const SMALL = {
  system: 'أنت معلم.',
  messages: [{ role: 'user' as const, content: 'ما هو التبرير الاستقرائي؟' }],
};

const SIZED_REQUEST = { prompt: 'abc', maxOutputTokens: 10 };
// OpenAI Luna's rounded Standard maximum: 325 input × 0.25 + 10 output × 0.50.
const SIZED_LUNA_MICROS = 87;

describe('executeTeachingCall / executeTeachingStream', () => {
  let pool: RecordingPool;
  let ids: number;
  let policy: Awaited<
    ReturnType<
      typeof import('@/lib/server/teaching-model/resolve-policy').resolveSubjectModelPolicy
    >
  >;
  let execute: typeof import('@/lib/server/teaching-model/execute');

  const opts = () => ({
    queryable: pool,
    now,
    idFactory: () => `tma-${++ids}`,
    completionRetryDelaysMs: [0, 0, 0],
    rateCard: BASE_RATE_CARD,
    workerId: 'host:1:test',
  });

  const rows = async (...idList: string[]) => {
    const out: TeachingModelAttemptRow[] = [];
    for (const id of idList) out.push((await readAttempt(pool, id))!);
    return out;
  };

  beforeEach(async () => {
    vi.resetModules();
    mocks.callLLM.mockReset();
    mocks.streamLLM.mockReset();
    mocks.events.length = 0;
    resetLedgerRetryQueueForTests();
    t = T0;
    ids = 0;
    const db = new PGlite();
    await db.waitReady;
    pool = new RecordingPool(db, mocks.events);
    await ensureTeachingModelAttemptsSchema(pool);
    const { resolveSubjectModelPolicy } =
      await import('@/lib/server/teaching-model/resolve-policy');
    policy = await resolveSubjectModelPolicy('MATH'); // primary gpt-6-luna (exact, vision) → fallback qwen (proxy, no vision)
    execute = await import('@/lib/server/teaching-model/execute');
  });

  afterEach(async () => {
    resetLedgerRetryQueueForTests();
    await pool.end();
  });

  async function seedEvaluation(limitMicros: number, requestBoundsMicros: Record<string, number>) {
    const { createEvaluationSpendState, withEvaluationSpendAttempt } =
      await import('@/lib/server/teaching-package/evaluation-spend');
    const state = createEvaluationSpendState({
      evaluationId: 'isolated-model-retry',
      limitMicros,
      requestBoundsMicros,
    });
    const scope = {
      tenantId: generationCtx.tenantId,
      attemptId: generationCtx.association.generationAttemptId,
    };
    await pool.db.exec(`CREATE TABLE teaching_package_generation_attempts
      (id text, tenant_id text, input_snapshot jsonb)`);
    await pool.query(
      'INSERT INTO teaching_package_generation_attempts VALUES ($1, $2, $3::jsonb)',
      [scope.attemptId, scope.tenantId, JSON.stringify({ evaluationSpend: state })],
    );
    const spendPool = {
      query: pool.query.bind(pool),
      connect: async () => ({ query: pool.query.bind(pool), release() {} }),
    };
    return <T>(work: () => Promise<T>) => withEvaluationSpendAttempt(spendPool, scope, work);
  }

  async function evaluationSnapshot() {
    const { rows } = await pool.query<{ spend: unknown }>(
      `SELECT input_snapshot -> 'evaluationSpend' AS spend FROM teaching_package_generation_attempts`,
    );
    return rows[0]?.spend;
  }

  function terraFallback() {
    return {
      ...policy.primary,
      role: 'fallback' as const,
      modelString: 'openai:gpt-6.1-terra',
      modelId: 'gpt-6.1-terra',
      modelInfo: getModelInfo('openai', 'gpt-6.1-terra')!,
    };
  }

  const modelReservation = (modelString: string) =>
    JSON.stringify(['model', 'openai', modelString]);

  it('reserves the failed primary and stops before dispatching an over-cap fallback', async () => {
    const fallback = terraFallback();
    const guarded = await seedEvaluation(986, {
      [modelReservation(policy.primary.modelString)]: SIZED_LUNA_MICROS,
      [modelReservation(fallback.modelString)]: 900,
    });
    mocks.callLLM.mockRejectedValueOnce(apiError(429));
    await expect(
      guarded(() =>
        execute.executeTeachingCall({ ...policy, fallback }, generationCtx, SIZED_REQUEST, opts()),
      ),
    ).rejects.toMatchObject({ reason: 'limit_exceeded' });
    expect(mocks.callLLM).toHaveBeenCalledTimes(1);
    expect(await readAttempt(pool, 'tma-2')).toBeNull();
    expect(await evaluationSnapshot()).toMatchObject({
      reservedMicros: SIZED_LUNA_MICROS,
      stopped: 'limit_exceeded',
    });
  });

  it('refuses a request whose measured input exceeds its route reservation before dispatch', async () => {
    const guarded = await seedEvaluation(1000, {
      [modelReservation(policy.primary.modelString)]: SIZED_LUNA_MICROS,
    });
    await expect(
      guarded(() =>
        execute.executeTeachingCall(
          policy,
          generationCtx,
          { ...SIZED_REQUEST, prompt: 'abcdefgh' },
          opts(),
        ),
      ),
    ).rejects.toMatchObject({ reason: 'bound_unavailable' });
    expect(mocks.callLLM).not.toHaveBeenCalled();
    expect(await readAttempt(pool, 'tma-1')).toBeNull();
    expect(await evaluationSnapshot()).toMatchObject({
      reservedMicros: 0,
      stopped: 'bound_unavailable',
    });
  });

  it('admits a request at the exact route and cumulative bound with Standard processing', async () => {
    const guarded = await seedEvaluation(SIZED_LUNA_MICROS, {
      [modelReservation(policy.primary.modelString)]: SIZED_LUNA_MICROS,
    });
    mocks.callLLM.mockResolvedValueOnce(ok('الجواب الصحيح هو ٤.'));
    await expect(
      guarded(() => execute.executeTeachingCall(policy, generationCtx, SIZED_REQUEST, opts())),
    ).resolves.toMatchObject({ servedBy: 'primary' });
    expect(mocks.callLLM.mock.calls[0]?.[0]).toMatchObject({
      maxOutputTokens: 10,
      maxRetries: 0,
      providerOptions: { openai: { serviceTier: 'default' } },
    });
    expect(await evaluationSnapshot()).toMatchObject({
      reservedMicros: SIZED_LUNA_MICROS,
      stopped: null,
    });
  });

  it('checks the same input again at the fallback route prices and stops before its dispatch', async () => {
    const fallback = terraFallback();
    const guarded = await seedEvaluation(2000, {
      [modelReservation(policy.primary.modelString)]: SIZED_LUNA_MICROS,
      [modelReservation(fallback.modelString)]: SIZED_LUNA_MICROS,
    });
    mocks.callLLM.mockRejectedValueOnce(apiError(429));
    await expect(
      guarded(() =>
        execute.executeTeachingCall({ ...policy, fallback }, generationCtx, SIZED_REQUEST, opts()),
      ),
    ).rejects.toMatchObject({ reason: 'bound_unavailable' });
    expect(mocks.callLLM).toHaveBeenCalledTimes(1);
    expect(await readAttempt(pool, 'tma-2')).toBeNull();
    expect(await evaluationSnapshot()).toMatchObject({
      reservedMicros: SIZED_LUNA_MICROS,
      stopped: 'bound_unavailable',
    });
  });

  it('requests native JSON for opted-in board calls on both targets without SDK retries', async () => {
    mocks.callLLM.mockRejectedValueOnce(apiError(429)).mockResolvedValueOnce(ok('{"value":20}'));
    await execute.executeTeachingCall(
      policy,
      turnCtx,
      { ...SMALL, output: { kind: 'json', nativeJson: true, validate: JSON.parse } },
      opts(),
    );
    expect(mocks.callLLM).toHaveBeenCalledTimes(2);
    for (const [request] of mocks.callLLM.mock.calls) {
      expect(await request.output.responseFormat).toMatchObject({ type: 'json' });
      expect(request.maxRetries).toBe(0);
    }
  });

  it('primary 429 → fallback: two rows sharing turn_id, maxRetries 0, per-target thinking, primary_failure_ms', async () => {
    mocks.callLLM
      .mockImplementationOnce(async () => {
        mocks.events.push('call');
        tick(300);
        throw apiError(429);
      })
      .mockImplementationOnce(async () => {
        mocks.events.push('call');
        tick(500);
        return ok('الجواب الصحيح هو ٤.');
      });

    const result = await execute.executeTeachingCall(policy, turnCtx, SMALL, opts());

    expect(result).toMatchObject({
      text: 'الجواب الصحيح هو ٤.',
      servedBy: 'fallback',
      attemptIds: ['tma-1', 'tma-2'],
    });
    expect(result.timings.primaryFailureMs).toBe(300);
    expect(result.usage?.classes.inputTokensTotal).toBe(1000);
    expect(result.usage?.cost.costBasis).toBe('full');

    expect(mocks.callLLM).toHaveBeenCalledTimes(2);
    const [primaryParams, primarySource, , primaryThinking] = mocks.callLLM.mock.calls[0]!;
    const [fallbackParams, , , fallbackThinking] = mocks.callLLM.mock.calls[1]!;
    expect(primaryParams).toMatchObject({
      model: { provider: 'openai', modelId: 'gpt-6-luna' },
      system: SMALL.system,
      messages: SMALL.messages,
      maxRetries: 0,
      maxOutputTokens: getModelInfo('openai', 'gpt-6-luna')!.outputWindow,
    });
    expect(primaryParams.abortSignal).toBeInstanceOf(AbortSignal);
    expect(primarySource).toBe('free-chat-turn');
    expect(primaryThinking).toEqual({ mode: 'enabled', effort: 'low' });
    expect(fallbackParams).toMatchObject({
      model: { provider: 'qwen', modelId: 'qwen3.7-flash' },
      maxRetries: 0,
      maxOutputTokens: getModelInfo('qwen', 'qwen3.7-flash')!.outputWindow,
    });
    expect(fallbackThinking).toEqual({ mode: 'disabled' });

    const [primary, fallback] = await rows('tma-1', 'tma-2');
    expect(primary).toMatchObject({
      role: 'primary',
      attempt_index: 1,
      accounting_status: 'complete',
      outcome: 'rate_limited',
      fallback_triggered: true,
      fallback_reason: 'rate_limited',
      error_status: 429,
      usage_available: false,
      cost_unavailable_reason: 'usage_missing',
      total_ms: 300,
      primary_failure_ms: null,
      turn_id: 'turn-1',
      worker_id: 'host:1:test',
      budget_counter_kind: 'exact',
      budget_effective_cap: 30_080,
      thinking_label: 'low',
    });
    expect(fallback).toMatchObject({
      role: 'fallback',
      attempt_index: 2,
      accounting_status: 'complete',
      outcome: 'succeeded',
      fallback_triggered: false,
      primary_failure_ms: 300,
      total_ms: 500,
      turn_id: 'turn-1',
      cache_read_reported: true,
      cost_basis: 'full',
      budget_counter_kind: 'proxy',
      budget_effective_cap: 25_600,
      budget_breach: false,
      thinking_label: 'nothink',
      ttft_unavailable_reason: 'non_streaming',
    });
    expect(Number(fallback!.cache_read_tokens)).toBe(0);
    expect(Number(fallback!.cost_usd)).toBeGreaterThan(0);
  });

  describe('AI reviewer options (ai-reviewer-layer plan §4.2, §4.5, O-3)', () => {
    const reviewerPolicy = async () => {
      const { resolveReviewerRoute } = await import('@/lib/server/teaching-model/reviewer-policy');
      return resolveReviewerRoute('MATH', 'opus');
    };
    const reviewCtx = {
      tenantId: '1',
      capability: 'package_review' as const,
      stage: 'package-review',
      origin: 'openmaic_runtime' as const,
      association: {
        kind: 'generation' as const,
        generationAttemptId: 'ga-1',
        versionId: 'tpv-1',
        reviewId: 'tpr-1',
      },
    };
    const SCHEMA = {
      type: 'object',
      properties: { ok: { type: 'boolean' } },
      required: ['ok'],
      additionalProperties: false,
    };
    const jsonOutput = {
      kind: 'json' as const,
      validate: (text: string) => JSON.parse(text) as unknown,
      jsonSchema: SCHEMA,
    };

    it('result.outcomes lists every attempt with its model; the ledger row carries the review id', async () => {
      const route = await reviewerPolicy();
      mocks.callLLM
        .mockImplementationOnce(async () => {
          throw apiError(402, {
            url: 'https://api.anthropic.com/v1/messages',
            responseBody: JSON.stringify({
              type: 'error',
              error: { type: 'billing_error', message: 'billing' },
            }),
          });
        })
        .mockResolvedValueOnce(ok('{"ok":true}'));
      const result = await execute.executeTeachingCall(
        route.policy,
        reviewCtx,
        { prompt: 'p', output: jsonOutput },
        opts(),
      );
      expect(result.servedBy).toBe('fallback');
      expect(result.parsed).toEqual({ ok: true });
      expect(result.outcomes).toEqual([
        {
          role: 'primary',
          outcome: 'provider_credit_exhausted',
          modelString: 'anthropic:claude-opus-5-5',
        },
        { role: 'fallback', outcome: 'succeeded', modelString: 'openai:gpt-6-sol' },
      ]);
      const [primary, fallback] = await rows('tma-1', 'tma-2');
      expect(primary).toMatchObject({
        capability: 'package_review',
        outcome: 'provider_credit_exhausted',
        fallback_triggered: true,
        review_id: 'tpr-1',
        policy_version: 'reviewer-2026-11',
        model_string: 'anthropic:claude-opus-5-5',
        thinking_label: 'high',
      });
      expect(fallback).toMatchObject({ outcome: 'succeeded', model_string: 'openai:gpt-6-sol' });
    });

    it('Anthropic target + jsonSchema: native structured output, thinking merged, no forced tool', async () => {
      const route = await reviewerPolicy();
      mocks.callLLM.mockResolvedValueOnce(ok('{"ok":true}'));
      await execute.executeTeachingCall(
        route.policy,
        reviewCtx,
        { prompt: 'p', output: jsonOutput },
        opts(),
      );
      const [params] = mocks.callLLM.mock.calls[0]!;
      expect(params.providerOptions).toEqual({
        anthropic: {
          thinking: { type: 'adaptive' },
          effort: 'high',
          structuredOutputMode: 'outputFormat',
        },
      });
      expect(params.output).toBeDefined();
      expect(params.toolChoice).toBeUndefined();
      expect(params.tools).toBeUndefined();
    });

    it('an OpenAI target with the same spec stays in text mode (validate is the authority)', async () => {
      mocks.callLLM.mockResolvedValueOnce(ok('{"ok":true}'));
      await execute.executeTeachingCall(
        policy,
        generationCtx,
        { prompt: 'p', output: jsonOutput },
        opts(),
      );
      const [params] = mocks.callLLM.mock.calls[0]!;
      expect(params.output).toBeUndefined();
      expect(params.providerOptions).toBeUndefined();
    });

    it('O-3: fallbackOnRefusal turns a primary refusal into a fallback; without it the refusal is final', async () => {
      const route = await reviewerPolicy();
      mocks.callLLM
        .mockResolvedValueOnce(ok('', { finishReason: 'content-filter' }))
        .mockResolvedValueOnce(ok('{"ok":true}'));
      const result = await execute.executeTeachingCall(
        route.policy,
        reviewCtx,
        { prompt: 'p', output: jsonOutput },
        { ...opts(), fallbackOnRefusal: true },
      );
      expect(result.servedBy).toBe('fallback');
      expect((await rows('tma-1'))[0]).toMatchObject({
        outcome: 'safety_refused',
        fallback_triggered: true,
        fallback_reason: 'safety_refused',
      });

      mocks.callLLM.mockReset();
      mocks.callLLM.mockResolvedValueOnce(ok('', { finishReason: 'content-filter' }));
      await expect(
        execute.executeTeachingCall(
          route.policy,
          reviewCtx,
          { prompt: 'p', output: jsonOutput },
          opts(),
        ),
      ).rejects.toMatchObject({ code: 'TEACHING_MODEL_UNAVAILABLE', retryable: false });
      expect(mocks.callLLM).toHaveBeenCalledTimes(1);
    });

    it('primaryOnly: one target, no fallback attempt', async () => {
      const route = await reviewerPolicy();
      mocks.callLLM.mockRejectedValueOnce(apiError(503));
      await expect(
        execute.executeTeachingCall(
          route.policy,
          reviewCtx,
          { prompt: 'p', output: jsonOutput },
          { ...opts(), primaryOnly: true },
        ),
      ).rejects.toMatchObject({ code: 'TEACHING_MODEL_UNAVAILABLE' });
      expect(mocks.callLLM).toHaveBeenCalledTimes(1);
    });
  });

  it('ORDER: started row → provider call → completion, and the completion is awaited before return', async () => {
    mocks.callLLM.mockImplementationOnce(async () => {
      mocks.events.push('call');
      return ok('نعم.');
    });
    const result = await execute.executeTeachingCall(policy, turnCtx, SMALL, opts());
    expect(mocks.events).toEqual(['insert', 'call', 'update']);
    expect((await rows('tma-1'))[0]!.accounting_status).toBe('complete');
    expect(result.servedBy).toBe('primary');
    expect(result.attemptIds).toEqual(['tma-1']);
  });

  it('primary empty output → fallback', async () => {
    mocks.callLLM.mockResolvedValueOnce(ok('   ')).mockResolvedValueOnce(ok('الشرح.'));
    const result = await execute.executeTeachingCall(policy, turnCtx, SMALL, opts());
    expect(result.servedBy).toBe('fallback');
    expect((await rows('tma-1'))[0]).toMatchObject({
      outcome: 'empty_output',
      fallback_triggered: true,
    });
  });

  it('primary unparsable JSON → fallback, NO same-model retry; fallback parsable → parsed result', async () => {
    mocks.callLLM
      .mockResolvedValueOnce(ok('{"scenes": ['))
      .mockResolvedValueOnce(ok('{"scenes": [1]}'));
    const result = await execute.executeTeachingCall(
      policy,
      generationCtx,
      { ...SMALL, output: { kind: 'json', validate: (text) => JSON.parse(text) } },
      opts(),
    );
    expect(mocks.callLLM).toHaveBeenCalledTimes(2);
    expect(mocks.callLLM.mock.calls[0]![0].model.modelId).toBe('gpt-6-luna');
    expect(mocks.callLLM.mock.calls[1]![0].model.modelId).toBe('qwen3.7-flash');
    expect(result.parsed).toEqual({ scenes: [1] });
    const [primary, fallback] = await rows('tma-1', 'tma-2');
    expect(primary).toMatchObject({
      outcome: 'unusable_output',
      error_code: 'unparsable',
      fallback_triggered: true,
    });
    expect(fallback).toMatchObject({
      outcome: 'succeeded',
      generation_attempt_id: 'ga-1',
      turn_id: null,
    });
    // Generation calls are never budget-asserted: budget columns NULL.
    expect(primary!.budget_estimate_tokens).toBeNull();
    expect(primary!.budget_breach).toBeNull();
  });

  it('parsable-but-weak output → success on the primary, no fallback (never a quality comparison)', async () => {
    mocks.callLLM.mockResolvedValueOnce(ok('نعم.'));
    const result = await execute.executeTeachingCall(policy, turnCtx, SMALL, opts());
    expect(result.servedBy).toBe('primary');
    expect(mocks.callLLM).toHaveBeenCalledTimes(1);
  });

  it('fallback unparsable too → TEACHING_MODEL_UNAVAILABLE (retryable) with both rows complete', async () => {
    mocks.callLLM.mockResolvedValueOnce(ok('<div></div>')).mockResolvedValueOnce(ok('```\n```'));
    await expect(execute.executeTeachingCall(policy, turnCtx, SMALL, opts())).rejects.toMatchObject(
      {
        name: 'TeachingModelUnavailableError',
        code: 'TEACHING_MODEL_UNAVAILABLE',
        status: 503,
        retryable: true,
        attemptIds: ['tma-1', 'tma-2'],
        outcomes: [
          { role: 'primary', outcome: 'unusable_output' },
          { role: 'fallback', outcome: 'unusable_output' },
        ],
      },
    );
    const [primary, fallback] = await rows('tma-1', 'tma-2');
    expect(primary!.accounting_status).toBe('complete');
    expect(fallback).toMatchObject({
      accounting_status: 'complete',
      fallback_triggered: false,
      primary_failure_ms: 0,
    });
  });

  it('output content-filter → safety_refused, no fallback, non-retryable', async () => {
    mocks.callLLM.mockResolvedValueOnce(ok('', { finishReason: 'content-filter' }));
    await expect(execute.executeTeachingCall(policy, turnCtx, SMALL, opts())).rejects.toMatchObject(
      {
        code: 'TEACHING_MODEL_UNAVAILABLE',
        retryable: false,
        outcomes: [{ role: 'primary', outcome: 'safety_refused' }],
      },
    );
    expect(mocks.callLLM).toHaveBeenCalledTimes(1);
    expect((await rows('tma-1'))[0]).toMatchObject({
      outcome: 'safety_refused',
      fallback_triggered: false,
    });
  });

  it('request_rejected (400 context too long) → no fallback, non-retryable', async () => {
    mocks.callLLM.mockRejectedValueOnce(apiError(400, { message: 'context length exceeded' }));
    await expect(execute.executeTeachingCall(policy, turnCtx, SMALL, opts())).rejects.toMatchObject(
      {
        code: 'TEACHING_MODEL_UNAVAILABLE',
        retryable: false,
      },
    );
    expect(mocks.callLLM).toHaveBeenCalledTimes(1);
    expect((await rows('tma-1'))[0]).toMatchObject({
      outcome: 'request_rejected',
      error_status: 400,
    });
  });

  it('DashScope input inspection → provider_content_filter → fallback', async () => {
    mocks.callLLM
      .mockRejectedValueOnce(
        apiError(400, { responseBody: '{"error":{"code":"DataInspectionFailed"}}' }),
      )
      .mockResolvedValueOnce(ok('الكيمياء العضوية...'));
    const result = await execute.executeTeachingCall(policy, turnCtx, SMALL, opts());
    expect(result.servedBy).toBe('fallback');
    expect((await rows('tma-1'))[0]).toMatchObject({
      outcome: 'provider_content_filter',
      error_code: 'DataInspectionFailed',
      fallback_triggered: true,
      fallback_reason: 'provider_content_filter',
    });
  });

  it('caller abort → aborted, no fallback, TeachingCallAbortedError', async () => {
    const controller = new AbortController();
    mocks.callLLM.mockImplementationOnce(async () => {
      controller.abort();
      throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
    });
    await expect(
      execute.executeTeachingCall(policy, { ...turnCtx, signal: controller.signal }, SMALL, opts()),
    ).rejects.toMatchObject({
      name: 'TeachingCallAbortedError',
      code: 'ABORTED',
      attemptIds: ['tma-1'],
    });
    expect(mocks.callLLM).toHaveBeenCalledTimes(1);
    expect((await rows('tma-1'))[0]).toMatchObject({
      outcome: 'aborted',
      accounting_status: 'complete',
    });
  });

  it('caps only the primary when fallback is available and preserves its full budget', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    try {
      mocks.callLLM
        .mockImplementationOnce(async (params: { abortSignal: AbortSignal }) => {
          await new Promise<void>((resolve) =>
            params.abortSignal.addEventListener('abort', () => resolve()),
          );
          throw Object.assign(new Error('timeout'), { name: 'AbortError' });
        })
        .mockResolvedValueOnce(ok('الجواب.'));
      const result = await execute.executeTeachingCall(policy, turnCtx, SMALL, {
        ...opts(),
        primaryTimeoutMs: 20,
        timeoutMs: 3500,
      });
      expect(result.servedBy).toBe('fallback');
      expect(timeout).toHaveBeenCalledWith(20);
      expect(timeout).toHaveBeenCalledWith(3500);
    } finally {
      timeout.mockRestore();
    }
  });

  it('keeps the full timeout for a single eligible route', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    try {
      mocks.callLLM.mockResolvedValueOnce(ok('نعم.'));
      await execute.executeTeachingCall(policy, turnCtx, SMALL, {
        ...opts(),
        primaryOnly: true,
        primaryTimeoutMs: 20,
        timeoutMs: 3500,
      });
      expect(timeout).not.toHaveBeenCalledWith(20);
      expect(timeout).toHaveBeenCalledWith(3500);
    } finally {
      timeout.mockRestore();
    }
  });
  it('timeout: our AbortSignal.timeout fired → timeout → fallback', async () => {
    mocks.callLLM
      .mockImplementationOnce(async (params: { abortSignal: AbortSignal }) => {
        // Wait for the executor's own timeout signal, as the SDK would.
        await new Promise<void>((resolve) =>
          params.abortSignal.addEventListener('abort', () => resolve()),
        );
        throw Object.assign(new Error('timeout'), { name: 'AbortError' });
      })
      .mockResolvedValueOnce(ok('الجواب.'));
    const result = await execute.executeTeachingCall(policy, turnCtx, SMALL, {
      ...opts(),
      timeoutMs: 20,
    });
    expect(result.servedBy).toBe('fallback');
    expect((await rows('tma-1'))[0]).toMatchObject({
      outcome: 'timeout',
      fallback_triggered: true,
    });
  });

  it('started-row insert failure (after one retry) → no provider call, ACCOUNTING_UNAVAILABLE', async () => {
    pool.failInsert = true;
    await expect(execute.executeTeachingCall(policy, turnCtx, SMALL, opts())).rejects.toMatchObject(
      {
        name: 'AccountingUnavailableError',
        code: 'ACCOUNTING_UNAVAILABLE',
        status: 503,
        retryable: true,
      },
    );
    expect(mocks.events).toEqual(['insert', 'insert']);
    expect(mocks.callLLM).not.toHaveBeenCalled();
  });

  it('completion write failure → in-memory retry queue, row stays started, result still released', async () => {
    mocks.callLLM.mockResolvedValueOnce(ok('الجواب.'));
    pool.failUpdate = true;
    const result = await execute.executeTeachingCall(policy, turnCtx, SMALL, opts());
    expect(result.servedBy).toBe('primary');
    expect(mocks.events.filter((e) => e === 'update')).toHaveLength(4); // 1 + 3 inline retries
    expect((await rows('tma-1'))[0]!.accounting_status).toBe('started');
    expect(ledgerRetryQueueSize()).toBe(1);
    // The ledger recovers: the queued write completes the row.
    pool.failUpdate = false;
    const tickResult = await tickLedgerRetryQueue();
    expect(tickResult.succeeded).toEqual(['tma-1']);
    expect((await rows('tma-1'))[0]).toMatchObject({
      accounting_status: 'complete',
      outcome: 'succeeded',
      late_completion: false,
    });
  });

  it('completeAttempt hook: the completion joins the caller transaction instead of a direct write', async () => {
    mocks.callLLM.mockImplementationOnce(async () => {
      mocks.events.push('call');
      return ok('الجواب.');
    });
    const hook = vi.fn(async (_attemptId: string, _completion: unknown) => {
      mocks.events.push('hook');
    });
    const result = await execute.executeTeachingCall(
      policy,
      { ...turnCtx, completeAttempt: hook },
      SMALL,
      opts(),
    );
    expect(result.attemptIds).toEqual(['tma-1']);
    expect(mocks.events).toEqual(['insert', 'call', 'hook']);
    expect(hook).toHaveBeenCalledWith(
      'tma-1',
      expect.objectContaining({ outcome: 'succeeded', fallbackTriggered: false }),
    );
    // The hook owns the write: the executor did not update the row itself.
    expect((await rows('tma-1'))[0]!.accounting_status).toBe('started');
  });

  it('budget assertion refuses an over-cap conversational request WITHOUT calling the provider', async () => {
    let big = 'الاستنتاج المنطقي من الملاحظات المتكررة يسمى تبريراً استقرائياً. ';
    while (countExactTokens([{ role: 'user', content: big }]) < effectiveCap('exact') + 1000)
      big += big;
    const params = { system: SMALL.system, messages: [{ role: 'user' as const, content: big }] };
    await expect(
      execute.executeTeachingCall(policy, turnCtx, params, opts()),
    ).rejects.toMatchObject({
      name: 'BudgetAssertionError',
      code: 'BUDGET_ASSERTION_FAILED',
      retryable: true,
      attemptId: 'tma-1',
      counterKind: 'exact',
      effectiveCap: 30_080,
    });
    expect(mocks.callLLM).not.toHaveBeenCalled();
    expect(mocks.streamLLM).not.toHaveBeenCalled();
    const [row] = await rows('tma-1');
    expect(row).toMatchObject({
      accounting_status: 'complete',
      outcome: 'budget_assertion_failed',
      budget_counter_kind: 'exact',
      budget_effective_cap: 30_080,
      usage_available: false,
      ttft_unavailable_reason: 'not_called',
    });
    expect(row!.budget_estimate_tokens).toBeGreaterThan(30_080);
    expect(mocks.events).toEqual(['insert', 'update']);
  });

  it('a generation-capability call over 32K is NOT refused (H1: budget is per conversational request)', async () => {
    let big = 'نص الدرس الكامل مع كل الأمثلة والتمارين. ';
    while (countExactTokens([{ role: 'user', content: big }]) < HARD_CAP + 2000) big += big;
    mocks.callLLM.mockResolvedValueOnce(ok('المخطط.'));
    const result = await execute.executeTeachingCall(
      policy,
      generationCtx,
      { system: SMALL.system, messages: [{ role: 'user' as const, content: big }] },
      opts(),
    );
    expect(result.servedBy).toBe('primary');
    expect(mocks.callLLM).toHaveBeenCalledTimes(1);
    expect((await rows('tma-1'))[0]).toMatchObject({
      outcome: 'succeeded',
      budget_estimate_tokens: null,
      budget_counter_kind: null,
      budget_breach: null,
    });
  });

  it('post-call budget breach → budget_breach=true, loud, proxy ratio tightened', async () => {
    // The proxy ratio tightens only on a proxy-counter target, so the Qwen
    // fallback must serve the call: the Luna primary fails with a 429 first.
    const reported = HARD_CAP + 1000;
    mocks.callLLM
      .mockImplementationOnce(async () => {
        throw apiError(429);
      })
      .mockResolvedValueOnce(
        ok('الجواب.', {
          usage: { inputTokens: reported, outputTokens: 5 },
          totalUsage: { inputTokens: reported, outputTokens: 5 },
        }),
      );
    await execute.executeTeachingCall(policy, turnCtx, SMALL, opts());
    const [primary, fallback] = await rows('tma-1', 'tma-2');
    expect(primary).toMatchObject({ outcome: 'rate_limited', fallback_triggered: true });
    expect(fallback).toMatchObject({ role: 'fallback', outcome: 'succeeded', budget_breach: true });
    const calibration = await readCalibration(pool, 'qwen:qwen3.7-flash');
    const exact = countExactTokens([{ role: 'system', content: SMALL.system }, ...SMALL.messages]);
    expect(calibration?.proxyRatio).toBeCloseTo((reported / exact) * 1.05, 6);
    expect(calibration?.sampleCount).toBe(1);
  });

  it('primary lacks vision + images → pre-call fallback with fallback_reason=primary_lacks_vision', async () => {
    // No approved R1 route pairs a visionless primary with a vision-capable
    // fallback anymore, so the AMB-08 planning is exercised by overriding the
    // resolved targets' vision flags: primary Luna (no vision) → fallback Qwen
    // (vision). The executor only ever reads these flags from modelInfo.
    const overrideVision = (vision: boolean, t: typeof policy.primary) => ({
      ...t,
      modelInfo: {
        ...t.modelInfo,
        capabilities: { ...t.modelInfo.capabilities, vision },
      },
    });
    const visionlessPrimary = {
      ...policy,
      primary: overrideVision(false, policy.primary),
      fallback: overrideVision(true, policy.fallback),
    };
    mocks.callLLM.mockResolvedValueOnce(ok('وصف الصورة.'));
    const result = await execute.executeTeachingCall(visionlessPrimary, generationCtx, SMALL, {
      ...opts(),
      images: [{}],
    });
    expect(result.servedBy).toBe('fallback');
    expect(mocks.callLLM).toHaveBeenCalledTimes(1);
    expect(mocks.callLLM.mock.calls[0]![0].model.modelId).toBe('qwen3.7-flash');
    const [row] = await rows('tma-1');
    expect(row).toMatchObject({
      role: 'fallback',
      attempt_index: 1,
      outcome: 'succeeded',
      fallback_reason: 'primary_lacks_vision',
      fallback_triggered: false,
    });
    expect(await readAttempt(pool, 'tma-2')).toBeNull();
  });

  it('usage missing on a succeeded call → usage NULL columns, result.usage null', async () => {
    mocks.callLLM.mockResolvedValueOnce({ text: 'الجواب.', finishReason: 'stop' });
    const result = await execute.executeTeachingCall(policy, turnCtx, SMALL, opts());
    expect(result.usage).toBeNull();
    expect((await rows('tma-1'))[0]).toMatchObject({
      outcome: 'succeeded',
      usage_available: false,
      input_tokens_total: null,
      cost_unavailable_reason: 'usage_missing',
      budget_breach: null,
    });
  });

  describe('provider request and response ids (S5.5 / S8-O2)', () => {
    it('records the provider ids and the Scene; an SDK-generated id is not a provider id', async () => {
      mocks.callLLM.mockResolvedValueOnce(
        ok('نص الشريحة.', {
          response: {
            id: 'chatcmpl-abc123',
            headers: { 'x-request-id': 'req_openai_1', 'content-type': 'application/json' },
          },
        }),
      );
      const ctx = {
        ...generationCtx,
        association: { ...generationCtx.association, sceneId: 'scene_s1' },
      };
      await execute.executeTeachingCall(policy, ctx, SMALL, opts());
      const [row] = await rows('tma-1');
      expect(row).toMatchObject({
        scene_id: 'scene_s1',
        provider_request_id: 'req_openai_1',
        provider_response_id: 'chatcmpl-abc123',
      });

      // Anthropic names its header `request-id`; the AI SDK's own `aitxt-` id is dropped.
      mocks.callLLM.mockResolvedValueOnce(
        ok('نص.', {
          response: {
            id: 'aitxt-0123456789abcdefghijklmn',
            headers: { 'request-id': 'req_ant_2' },
          },
        }),
      );
      await execute.executeTeachingCall(policy, generationCtx, SMALL, opts());
      const [second] = await rows('tma-2');
      expect(second).toMatchObject({
        scene_id: null,
        provider_request_id: 'req_ant_2',
        provider_response_id: null,
      });
    });

    it('a failed call keeps the request id its error response carried, and no response id', async () => {
      mocks.callLLM
        .mockRejectedValueOnce(
          apiError(503, { responseHeaders: { 'x-request-id': 'req_failed_1' } }),
        )
        .mockResolvedValueOnce(ok('الجواب.'));
      await execute.executeTeachingCall(policy, generationCtx, SMALL, opts());
      const [primary, fallback] = await rows('tma-1', 'tma-2');
      expect(primary).toMatchObject({
        outcome: 'provider_error',
        provider_request_id: 'req_failed_1',
        provider_response_id: null,
      });
      // No response metadata at all: both NULL.
      expect(fallback).toMatchObject({ provider_request_id: null, provider_response_id: null });
    });

    it('a stream records the final step’s response id and request id', async () => {
      mocks.streamLLM.mockImplementationOnce(() => ({
        ...streamOf([
          { type: 'text-delta', text: 'الجواب.' },
          { type: 'finish', finishReason: 'stop' },
        ]),
        response: Promise.resolve({
          id: 'msg_01Stream',
          headers: { 'request-id': 'req_stream_1' },
        }),
      }));
      const sink = { onDelta: vi.fn(), onRestart: vi.fn(), onFinish: vi.fn() };
      await execute.executeTeachingStream(policy, turnCtx, SMALL, sink, opts());
      const [row] = await rows('tma-1');
      expect(row).toMatchObject({
        provider_request_id: 'req_stream_1',
        provider_response_id: 'msg_01Stream',
      });
    });
  });

  describe('buffered OpenAI board streaming', () => {
    const ctx = { ...generationCtx, stage: 'scene-actions' };
    const params = {
      ...SMALL,
      output: { kind: 'json' as const, nativeJson: true, validate: JSON.parse },
    };

    it('records the first text only and validates the fully assembled JSON once', async () => {
      const validate = vi.fn(JSON.parse);
      mocks.streamLLM.mockReturnValueOnce({
        ...streamOf([
          { type: 'start-step', at: 10 },
          { type: 'reasoning-delta', text: 'private', at: 30 },
          { type: 'text-delta', text: '', at: 10 },
          { type: 'text-delta', text: '{"title":"', at: 30 },
          { type: 'text-delta', text: 'تطابق"}', at: 80 },
          { type: 'finish', finishReason: 'stop', at: 20 },
        ]),
        response: Promise.resolve({ id: 'resp_board', headers: { 'x-request-id': 'req_board' } }),
      });
      const result = await execute.executeTeachingCall(
        policy,
        ctx,
        { ...params, output: { ...params.output, validate } },
        opts(),
      );
      expect(result.parsed).toEqual({ title: 'تطابق' });
      expect(validate).toHaveBeenCalledOnce();
      expect(mocks.callLLM).not.toHaveBeenCalled();
      expect(mocks.streamLLM).toHaveBeenCalledOnce();
      expect(mocks.streamLLM.mock.calls[0]![0].maxRetries).toBe(0);
      expect(await mocks.streamLLM.mock.calls[0]![0].output.responseFormat).toMatchObject({
        type: 'json',
      });
      expect((await rows('tma-1'))[0]).toMatchObject({
        outcome: 'succeeded',
        ttft_ms: 80,
        total_ms: 180,
        provider_request_id: 'req_board',
        provider_response_id: 'resp_board',
        usage_available: true,
      });
    });

    it('never substitutes a fallback on a rejected board correction', async () => {
      mocks.streamLLM.mockReturnValueOnce(
        streamOf([{ type: 'error', error: apiError(429), at: 1 }]),
      );
      const request = {
        ...params,
        output: { ...params.output, boardContract: boardContract('coordinate') },
      };
      await expect(execute.executeTeachingCall(policy, ctx, request, opts())).rejects.toMatchObject(
        { outcomes: [{ role: 'primary', outcome: 'rate_limited' }] },
      );
      expect(await mocks.streamLLM.mock.calls[0]![0].output.responseFormat).toMatchObject({
        name: 'kafuo_whiteboard_coordinate',
        schema: { required: ['value'], additionalProperties: false },
      });
      expect(mocks.callLLM).not.toHaveBeenCalled();
      await expect(
        execute.executeTeachingCall(
          {
            ...policy,
            primary: {
              ...policy.primary,
              modelInfo: {
                ...policy.primary.modelInfo,
                capabilities: { ...policy.primary.modelInfo.capabilities, vision: false },
              },
            },
          },
          ctx,
          request,
          { ...opts(), images: [{}] },
        ),
      ).rejects.toMatchObject({ code: 'WB_WRITER_IMAGE' });
      await expect(
        execute.executeTeachingCall({ ...policy, primary: policy.fallback }, ctx, request, opts()),
      ).rejects.toMatchObject({ code: 'WB_WRITER_UNAVAILABLE' });
      expect(mocks.streamLLM).toHaveBeenCalledOnce();
    });

    // Sample the signal in the same fake timer turn that fires it. The
    // executor now returns on abort without waiting for another iterator turn.
    it.each([false, true])(
      'switches after 30s of silence, discarding any partial output (started=%s)',
      async (started) => {
        const aborted: boolean[] = [];
        mocks.streamLLM.mockImplementationOnce(({ abortSignal }) => ({
          fullStream: (async function* () {
            vi.advanceTimersByTime(29_000);
            aborted.push(abortSignal.aborted);
            tick(29_000);
            if (started) yield { type: 'text-delta', text: '{"unsafe":1}' };
            else yield { type: 'reasoning-delta', text: 'private' };
            vi.advanceTimersByTime(1000);
            aborted.push(abortSignal.aborted);
            if (started) vi.advanceTimersByTime(29_000);
            aborted.push(abortSignal.aborted);
            yield { type: 'abort' };
          })(),
        }));
        mocks.callLLM.mockResolvedValueOnce(ok('{"safe":2}'));
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
          const result = await execute.executeTeachingCall(policy, ctx, params, opts());
          expect(aborted).toEqual([false, !started, true]);
          expect(result.text).toBe('{"safe":2}');
          const observed = await pool.query(
            'SELECT attempt_id, failure_text, metrics FROM teaching_whiteboard_stream_diagnostics',
          );
          expect(observed.rows).toMatchObject([
            {
              attempt_id: 'tma-1',
              failure_text: started ? '{"unsafe":1}' : null,
              metrics: { abortCause: 'text_idle' },
            },
          ]);
          expect(JSON.stringify(observed.rows)).not.toContain('private');
          expect(result.servedBy).toBe('fallback');
          expect(mocks.callLLM).toHaveBeenCalledOnce();
          expect(await rows('tma-1', 'tma-2')).toMatchObject([
            { outcome: 'timeout', ttft_ms: started ? 29_000 : null, fallback_triggered: true },
            { outcome: 'succeeded', ttft_unavailable_reason: 'non_streaming' },
          ]);
        } finally {
          vi.useRealTimers();
        }
      },
    );

    it('does not let whitespace mask 30s of idle time outside the native writer', async () => {
      const aborted: boolean[] = [];
      mocks.streamLLM.mockImplementationOnce(({ abortSignal }) => ({
        fullStream: (async function* () {
          vi.advanceTimersByTime(7770);
          tick(7770);
          yield { type: 'text-delta', text: '{"program":' };
          for (const ms of [10000, 10000, 9999, 1]) {
            vi.advanceTimersByTime(ms);
            tick(ms);
            aborted.push(abortSignal.aborted);
            if (!abortSignal.aborted) yield { type: 'text-delta', text: ' \t\n'.repeat(500) };
          }
          yield { type: 'abort' };
        })(),
      }));
      mocks.callLLM.mockResolvedValueOnce(ok('{"complete":true}'));
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const result = await execute.executeTeachingCall(policy, ctx, params, opts());
        expect(result.servedBy).toBe('fallback');
        expect(aborted).toEqual([false, false, false, true]);
        expect(await rows('tma-1', 'tma-2')).toMatchObject([
          { outcome: 'timeout', fallback_triggered: true, total_ms: 37770 },
          { outcome: 'succeeded' },
        ]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('observes repeated and whitespace output without cancelling, switching or editing a valid response', async () => {
      const text = JSON.stringify({ text: 'عربي'.repeat(90) });
      const padding = ' '.repeat(300);
      mocks.streamLLM.mockReturnValueOnce(
        streamOf([
          { type: 'text-delta', text: text.slice(0, 10), at: 2 },
          { type: 'text-delta', text: text.slice(10), at: 35000 },
          { type: 'text-delta', text: padding, at: 40000 },
          { type: 'finish', finishReason: 'stop' },
        ]),
      );
      const result = await execute.executeTeachingCall(policy, ctx, params, opts());
      expect(result.text).toBe(text + padding);
      expect(result.servedBy).toBe('primary');
      expect(mocks.callLLM).not.toHaveBeenCalled();
      expect(
        (
          await pool.query(
            'SELECT failure_text, metrics FROM teaching_whiteboard_stream_diagnostics',
          )
        ).rows,
      ).toMatchObject([
        {
          failure_text: null,
          metrics: {
            flags: { repetition: true, whitespace: true, afterJson: true, structureStall: true },
          },
        },
      ]);
    });

    it('ignores a diagnostic write failure and preserves the original fallback', async () => {
      await pool.query('DROP TABLE teaching_whiteboard_stream_diagnostics');
      mocks.streamLLM.mockReturnValueOnce(streamOf([{ type: 'text-delta', text: '{"partial":' }]));
      mocks.callLLM.mockResolvedValueOnce(ok('{"complete":true}'));
      const result = await execute.executeTeachingCall(policy, ctx, params, opts());
      expect(result.servedBy).toBe('fallback');
      expect(result.parsed).toEqual({ complete: true });
      expect(result.captureBoardRejection).toBeUndefined();
    });

    it('caps a continuously streaming primary at 120s and gives its fallback 120s', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const deadlines = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
        const controller = new AbortController();
        setTimeout(() => controller.abort(new DOMException('Deadline', 'TimeoutError')), ms);
        return controller.signal;
      });
      const observations: boolean[] = [];
      mocks.streamLLM.mockImplementationOnce(({ abortSignal }) => ({
        fullStream: (async function* () {
          for (const elapsed of [20_000, 20_000, 20_000, 20_000, 20_000, 19_999, 1]) {
            vi.advanceTimersByTime(elapsed);
            tick(elapsed);
            observations.push(abortSignal.aborted);
            if (abortSignal.aborted) break;
            yield { type: 'text-delta', text: 'partial' };
          }
          yield { type: 'abort' };
        })(),
      }));
      mocks.callLLM.mockResolvedValueOnce(ok('{"complete":true}'));
      try {
        const result = await execute.executeTeachingCall(policy, ctx, params, {
          ...opts(),
          ...WHITEBOARD_TIMEOUTS,
        });
        expect(observations).toEqual([false, false, false, false, false, false, true]);
        expect(deadlines).toHaveBeenCalledWith(WHITEBOARD_TIMEOUTS.primaryTimeoutMs);
        expect(deadlines).toHaveBeenCalledWith(120_000);
        expect(result.servedBy).toBe('fallback');
        expect(result.parsed).toEqual({ complete: true });
        const diag = await pool.query(
          "SELECT metrics FROM teaching_whiteboard_stream_diagnostics WHERE attempt_id = 'tma-1'",
        );
        expect(diag.rows[0]).toMatchObject({ metrics: { abortCause: 'deadline' } });
      } finally {
        deadlines.mockRestore();
        vi.useRealTimers();
      }
    });

    // Exercise the same executor with one eligible target. The offline replay
    // owns the retry loop. Production routing and its idle guard stay unchanged.
    it.each([1, 2, 3, 4, 'never'] as const)(
      'replays a slow Arabic explanation with primary-only success at %s',
      async (successAt) => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const deadlines = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
          const controller = new AbortController();
          setTimeout(() => controller.abort(new DOMException('Deadline', 'TimeoutError')), ms);
          return controller.signal;
        });
        const calls: ReplayCall[] = [];
        const speech = 'بما إن الضلعين متساويين، الزاويتين اللي قدامهم متساويتين كمان.';
        const validate = vi.fn(JSON.parse);
        const observations: boolean[] = [];
        try {
          for (let i = 1; i <= 5; i++) {
            const next = {
              id: 'dispatch-' + i,
              section: 0,
              pin: policy.primary.modelString,
              request: 'same-input',
              kind: i === 1 ? ('initial' as const) : ('transport' as const),
            };
            const elapsedMs = now() - T0;
            const decision = replayAdmission(
              {
                pin: next.pin,
                sections: 1,
                calls,
                status: 'owned',
                elapsedMs,
                hostRemainingMs: 45 * 60000 - elapsedMs,
                waitMs: 0,
                remainingWorkMs: 0,
                committedMicros: calls.length * 250000,
                outstandingMicros: 0,
                remainingWorkMicros: 1000000,
                boundMicros: 250000,
              },
              next,
            );
            if (i === 5) {
              expect(decision).toBe('exhausted');
              break;
            }
            expect(decision).toBe('fits');
            mocks.streamLLM.mockImplementationOnce(({ abortSignal }) => ({
              fullStream: (async function* () {
                const wait = async (ms: number) => {
                  vi.advanceTimersByTime(ms);
                  tick(ms);
                  observations.push(abortSignal.aborted);
                };
                await wait(20_000);
                yield { type: 'text-delta', text: '{"speech":"' };
                await wait(BOARD_TEXT_IDLE_MS);
                if (i === successAt) {
                  await wait(1000);
                  yield { type: 'text-delta', text: speech + '"}' };
                  yield { type: 'finish', finishReason: 'stop' };
                } else {
                  await wait(119999 - 20000 - BOARD_TEXT_IDLE_MS);
                  await wait(1);
                  yield { type: 'abort' };
                }
              })(),
              totalUsage: Promise.resolve(USAGE),
            }));
            const result = execute.executeTeachingCall(
              policy,
              ctx,
              { ...params, output: { ...params.output, validate } },
              { ...opts(), ...WHITEBOARD_TIMEOUTS, primaryOnly: true },
            );
            if (i === successAt) {
              await expect(result).resolves.toMatchObject({
                parsed: { speech },
                servedBy: 'primary',
                timings: { totalMs: 51000 },
              });
              calls.push({ ...next, result: 'succeeded' });
            } else {
              await expect(result).rejects.toMatchObject({
                outcomes: [{ role: 'primary', outcome: 'timeout' }],
              });
              calls.push({ ...next, result: 'timeout' });
            }
            expect(observations.splice(0)).toEqual(
              i === successAt ? [false, false, false] : [false, false, false, true],
            );
            if (i === successAt) break;
          }
          expect(validate).toHaveBeenCalledTimes(successAt === 'never' ? 0 : 1);
          expect(mocks.callLLM).not.toHaveBeenCalled();
          expect(mocks.streamLLM).toHaveBeenCalledTimes(successAt === 'never' ? 4 : successAt);
          const ledger = await rows(...calls.map((_, i) => 'tma-' + (i + 1)));
          expect(ledger).toMatchObject(
            calls.map((c) => ({ model_string: c.pin, outcome: c.result })),
          );
          for (const [request] of mocks.streamLLM.mock.calls) expect(request.maxRetries).toBe(0);
        } finally {
          deadlines.mockRestore();
          vi.useRealTimers();
        }
      },
    );

    it('finishes an active board before the primary deadline', async () => {
      mocks.streamLLM.mockImplementationOnce(() => ({
        fullStream: (async function* () {
          for (const text of ['{"title":', '"تطابق"', '}']) {
            await vi.advanceTimersByTimeAsync(19_000);
            tick(19_000);
            yield { type: 'text-delta', text };
          }
          yield { type: 'finish', finishReason: 'stop' };
        })(),
      }));
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const result = await execute.executeTeachingCall(policy, ctx, params, {
          ...opts(),
          ...WHITEBOARD_TIMEOUTS,
        });
        expect(result.parsed).toEqual({ title: 'تطابق' });
        expect(result.timings).toMatchObject({ ttftMs: 19_000, totalMs: 57_000 });
        expect(mocks.callLLM).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('keeps the single-route deadline and forwards cancellation when routing is off', () => {
      const timeout = vi.spyOn(AbortSignal, 'timeout');
      try {
        const caller = new AbortController();
        const signal = singleBoardSignal(caller.signal);
        expect(timeout).toHaveBeenCalledWith(120_000);
        expect(signal.aborted).toBe(false);
        caller.abort();
        expect(signal.aborted).toBe(true);
      } finally {
        timeout.mockRestore();
      }
    });

    it('keeps the full window without an eligible fallback and honors caller cancellation', async () => {
      const controller = new AbortController();
      mocks.streamLLM.mockImplementationOnce(({ abortSignal }) => ({
        fullStream: (async function* () {
          await vi.advanceTimersByTimeAsync(65_000);
          expect(abortSignal.aborted).toBe(false);
          yield { type: 'text-delta', text: '{"ok":true}' };
          controller.abort();
          yield { type: 'abort' };
        })(),
      }));
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        await expect(
          execute.executeTeachingCall(policy, ctx, params, {
            ...opts(),
            ...WHITEBOARD_TIMEOUTS,
            primaryOnly: true,
            signal: controller.signal,
          }),
        ).rejects.toBeInstanceOf(execute.TeachingCallAbortedError);
        expect(mocks.callLLM).not.toHaveBeenCalled();
        expect((await rows('tma-1'))[0]).toMatchObject({
          outcome: 'aborted',
          fallback_triggered: false,
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it.each([undefined, 'length', 'error', 'other'])(
      'never accepts a JSON prefix without a clean end (%s)',
      async (reason) => {
        mocks.streamLLM.mockReturnValueOnce(
          streamOf([
            { type: 'text-delta', text: '{"partial":true}' },
            ...(reason ? [{ type: 'finish', finishReason: reason }] : []),
          ]),
        );
        mocks.callLLM.mockResolvedValueOnce(ok('{"complete":true}'));
        const result = await execute.executeTeachingCall(policy, ctx, params, opts());
        expect(result.parsed).toEqual({ complete: true });
        expect(result.servedBy).toBe('fallback');
      },
    );

    it.each(['timeout', 'empty reply', 'empty error'] as const)(
      'identifies a direct timeout-only failure after an initial %s',
      async (first) => {
        const { writerAllowance, directWriter } =
          await import('@/lib/server/teaching-model/whiteboard-dispatch');
        const send = vi.fn().mockRejectedValue(new DOMException('deadline', 'TimeoutError'));
        if (first === 'empty reply') send.mockResolvedValueOnce({ text: '', finishReason: 'stop' });
        if (first === 'empty error')
          send.mockRejectedValueOnce(
            Object.assign(new Error('private'), { name: 'AI_NoContentGeneratedError' }),
          );
        const run = async () => (await directWriter('openai', 'gpt-6.1-terra', send)).text;
        await expect(writerAllowance(['a'])(0, 'episode', 's', 'u', run)).rejects.toMatchObject({
          code: 'WB_WRITER_TIMEOUT',
          timeoutOnly: first === 'timeout',
        });
        expect(send).toHaveBeenCalledTimes(4);
      },
    );

    it('charges every direct board retry to the same allowance and refuses a substitute', async () => {
      const { writerAllowance, directWriter } =
        await import('@/lib/server/teaching-model/whiteboard-dispatch');
      const scope = writerAllowance(['a']);
      const send = vi
        .fn()
        .mockRejectedValueOnce({ statusCode: 503 })
        .mockResolvedValueOnce({ text: '{}', finishReason: 'length' })
        .mockResolvedValueOnce({ text: '{}' })
        .mockResolvedValueOnce({ text: 'ok', finishReason: 'stop' });
      const run = async () => (await directWriter('openai', 'gpt-6.1-terra', send)).text;
      await expect(directWriter('qwen', 'qwen4-max', send)).rejects.toMatchObject({
        code: 'WB_WRITER_UNAVAILABLE',
      });
      await expect(scope(0, 'episode', 'system', 'user', run)).resolves.toBe('ok');
      await expect(scope(0, 'speech', 's', 'u', run)).rejects.toMatchObject({
        code: 'WB_WRITER_EXHAUSTED',
      });
      expect(send).toHaveBeenCalledTimes(4);
      const refuse = vi.fn().mockResolvedValue({ text: '', finishReason: 'content-filter' });
      await expect(
        writerAllowance(['a'])(
          0,
          'episode',
          's',
          'u',
          async () => (await directWriter('openai', 'gpt-6.1-terra', refuse)).text,
        ),
      ).rejects.toMatchObject({ code: 'WB_WRITER_REFUSAL' });
      expect(refuse).toHaveBeenCalledOnce();
    });
    it.each([undefined, 'length', 'other', 'error'])(
      'retries only the primary after an incomplete native stream (%s)',
      async (reason) => {
        const { writerAllowance } = await import('@/lib/server/teaching-model/whiteboard-dispatch');
        const send = writerAllowance(['lesson']);
        for (let i = 0; i < 3; i++) {
          mocks.streamLLM.mockReturnValueOnce(
            streamOf([
              { type: 'text-delta', text: '{"partial":true}' },
              ...(reason ? [{ type: 'finish', finishReason: reason }] : []),
            ]),
          );
        }
        mocks.streamLLM.mockReturnValueOnce(
          streamOf([
            { type: 'text-delta', text: '{"complete":true}' },
            { type: 'finish', finishReason: 'stop' },
          ]),
        );
        const validate = vi.fn(JSON.parse);
        const call = async () =>
          (
            await execute.executeTeachingCall(
              policy,
              ctx,
              {
                ...params,
                output: { ...params.output, validate, boardContract: boardContract('episode') },
              },
              opts(),
            )
          ).text;
        expect(await send(0, 'episode', 'system', 'user', call)).toBe('{"complete":true}');
        await expect(send(0, 'speech', 'system', 'correction', call)).rejects.toMatchObject({
          code: 'WB_WRITER_EXHAUSTED',
        });
        expect(validate).toHaveBeenCalledOnce();
        expect(mocks.streamLLM).toHaveBeenCalledTimes(4);
        expect(mocks.callLLM).not.toHaveBeenCalled();
      },
    );

    it('preserves the interruption reason on the final truncated native stream', async () => {
      const { writerAllowance } = await import('@/lib/server/teaching-model/whiteboard-dispatch');
      for (let i = 0; i < 4; i++)
        mocks.streamLLM.mockReturnValueOnce(
          streamOf([
            { type: 'text-delta', text: '{"private":true}' },
            { type: 'finish', finishReason: 'length' },
          ]),
        );
      const send = async () =>
        (
          await execute.executeTeachingCall(
            policy,
            ctx,
            {
              ...params,
              output: { ...params.output, boardContract: boardContract('episode') },
            },
            opts(),
          )
        ).text;
      await expect(writerAllowance(['scene'])(0, 'episode', 's', 'u', send)).rejects.toMatchObject({
        outcomes: Array.from({ length: 4 }, () => ({
          role: 'primary',
          outcome: 'unusable_output',
          interrupted: true,
        })),
      });
      expect(mocks.streamLLM).toHaveBeenCalledTimes(4);
    });
    it('retries an interrupted board socket on the same primary without reading lazy SDK metadata', async () => {
      const { writerAllowance } = await import('@/lib/server/teaching-model/whiteboard-dispatch');
      const lazy = vi.fn(() => new Promise<never>(() => {}));
      const response = { id: 'resp_early', headers: { 'x-request-id': 'req_early' } };
      mocks.streamLLM
        .mockReturnValueOnce({
          fullStream: (async function* () {
            yield { type: 'text-delta', text: '{"partial":true}' };
            yield { type: 'finish-step', usage: USAGE, response };
            throw new TypeError('terminated', {
              cause: Object.assign(new Error('socket closed'), { code: 'UND_ERR_SOCKET' }),
            });
          })(),
          get totalUsage() {
            return lazy();
          },
          get response() {
            return lazy();
          },
          get finishReason() {
            return lazy();
          },
        })
        .mockReturnValueOnce(
          streamOf([
            { type: 'text-delta', text: '{"complete":true}' },
            { type: 'finish', finishReason: 'stop' },
          ]),
        );
      const validate = vi.fn(JSON.parse);
      const call = async () =>
        (
          await execute.executeTeachingCall(
            policy,
            ctx,
            {
              ...params,
              output: { ...params.output, validate, boardContract: boardContract('episode') },
            },
            opts(),
          )
        ).text;
      const send = writerAllowance(['lesson']);
      expect(await send(0, 'episode', 'system', 'user', call)).toBe('{"complete":true}');
      expect(lazy).not.toHaveBeenCalled();
      expect(validate).toHaveBeenCalledOnce();
      expect(mocks.callLLM).not.toHaveBeenCalled();
      expect(mocks.streamLLM).toHaveBeenCalledTimes(2);
      expect(await rows('tma-1', 'tma-2')).toMatchObject([
        {
          outcome: 'provider_error',
          model_string: policy.primary.modelString,
          usage_available: true,
          provider_request_id: 'req_early',
          provider_response_id: 'resp_early',
          fallback_triggered: false,
        },
        { outcome: 'succeeded', model_string: policy.primary.modelString },
      ]);
      for (const [request] of mocks.streamLLM.mock.calls)
        expect(getEventListeners(request.abortSignal, 'abort')).toHaveLength(0);
    });

    it('drains a yielded board error for late usage without accepting later deltas or SDK getters', async () => {
      const lazy = vi.fn(() => new Promise<never>(() => {}));
      const validate = vi.fn(JSON.parse);
      mocks.streamLLM.mockReturnValueOnce({
        fullStream: (async function* () {
          yield { type: 'text-delta', text: '{"before":true}' };
          yield { type: 'error', error: apiError(429) };
          yield { type: 'text-delta', text: 'not part of the failure' };
          yield { type: 'error', error: apiError(500) };
          yield {
            type: 'finish-step',
            finishReason: 'error',
            usage: USAGE,
            response: { id: 'resp_late' },
          };
          yield { type: 'finish', finishReason: 'error' };
          await new Promise<never>(() => {});
        })(),
        get totalUsage() {
          return lazy();
        },
        get response() {
          return lazy();
        },
        get finishReason() {
          return lazy();
        },
      });
      await expect(
        execute.executeTeachingCall(
          policy,
          ctx,
          { ...params, output: { ...params.output, validate } },
          { ...opts(), primaryOnly: true },
        ),
      ).rejects.toMatchObject({
        outcomes: [{ outcome: 'rate_limited' }],
      });
      expect(validate).not.toHaveBeenCalled();
      expect(lazy).not.toHaveBeenCalled();
      const [row] = await rows('tma-1');
      expect(row).toMatchObject({
        outcome: 'rate_limited',
        usage_available: true,
        provider_response_id: 'resp_late',
      });
      expect(Number(row!.input_tokens_total)).toBe(USAGE.inputTokens);
      const stored = await pool.query(
        "SELECT failure_text FROM teaching_whiteboard_stream_diagnostics WHERE attempt_id='tma-1'",
      );
      expect(stored.rows).toEqual([{ failure_text: '{"before":true}' }]);
    });

    it.each(['caller', 'deadline'] as const)(
      'bounds a yielded board error drain and preserves precedence on %s',
      async (cause) => {
        const blocked = Promise.withResolvers<void>();
        const caller = new AbortController();
        const deadline = new AbortController();
        const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
        try {
          mocks.streamLLM.mockReturnValueOnce({
            fullStream: (async function* () {
              yield { type: 'error', error: apiError(429) };
              blocked.resolve();
              await new Promise<never>(() => {});
            })(),
          });
          const result = execute.executeTeachingCall(policy, ctx, params, {
            ...opts(),
            primaryOnly: true,
            signal: caller.signal,
          });
          const failure =
            cause === 'caller'
              ? expect(result).rejects.toBeInstanceOf(execute.TeachingCallAbortedError)
              : expect(result).rejects.toMatchObject({ outcomes: [{ outcome: 'rate_limited' }] });
          await blocked.promise;
          (cause === 'caller' ? caller : deadline).abort();
          await failure;
          expect((await rows('tma-1'))[0]?.outcome).toBe(
            cause === 'caller' ? 'aborted' : 'rate_limited',
          );
          expect(mocks.streamLLM).toHaveBeenCalledOnce();
        } finally {
          timeout.mockRestore();
        }
      },
    );

    it.each(['finish-step', 'finish', 'caller'] as const)(
      'a board refusal after a provider error never spends another retry (%s)',
      async (where) => {
        const { writerAllowance } = await import('@/lib/server/teaching-model/whiteboard-dispatch');
        const caller = new AbortController();
        const validate = vi.fn(JSON.parse);
        mocks.streamLLM.mockReturnValueOnce({
          fullStream: (async function* () {
            yield { type: 'text-delta', text: '{"partial":true}' };
            yield {
              type: 'error',
              error:
                where === 'finish-step'
                  ? {
                      type: 'response.failed',
                      response: {
                        error: { code: 'content_filter' },
                        incomplete_details: { reason: 'content_filter' },
                      },
                    }
                  : apiError(500),
            };
            yield {
              type: 'finish-step',
              finishReason: where === 'finish-step' ? 'content-filter' : 'error',
              usage: USAGE,
              response: { id: 'resp_filter', headers: { 'x-request-id': 'req_filter' } },
            };
            if (where !== 'finish-step')
              yield {
                type: 'finish',
                get finishReason() {
                  if (where === 'caller') caller.abort();
                  return 'content-filter';
                },
                totalUsage: USAGE,
              };
            await new Promise<never>(() => {});
          })(),
        });
        const result = writerAllowance(['scene'])(
          0,
          'episode',
          'system',
          'user',
          async () =>
            (
              await execute.executeTeachingCall(
                policy,
                ctx,
                {
                  ...params,
                  output: { ...params.output, validate, boardContract: boardContract('episode') },
                },
                { ...opts(), signal: caller.signal },
              )
            ).text,
        );
        if (where === 'caller')
          await expect(result).rejects.toBeInstanceOf(execute.TeachingCallAbortedError);
        else
          await expect(result).rejects.toMatchObject({
            retryable: false,
            outcomes: [{ role: 'primary', outcome: 'safety_refused' }],
          });
        expect(validate).not.toHaveBeenCalled();
        expect(mocks.streamLLM).toHaveBeenCalledOnce();
        expect(mocks.callLLM).not.toHaveBeenCalled();
        expect((await rows('tma-1'))[0]).toMatchObject({
          outcome: where === 'caller' ? 'aborted' : 'safety_refused',
          provider_request_id: 'req_filter',
          provider_response_id: 'resp_filter',
          usage_available: true,
          fallback_triggered: false,
        });
      },
    );

    it.each(['content-filter', 'stop'] as const)(
      'respects a board finish-step %s without a final finish',
      async (reason) => {
        const validate = vi.fn(JSON.parse);
        mocks.streamLLM.mockReturnValueOnce({
          fullStream: (async function* () {
            yield { type: 'text-delta', text: '{"partial":true}' };
            yield { type: 'finish-step', finishReason: reason, usage: USAGE };
            if (reason === 'content-filter') await new Promise<never>(() => {});
          })(),
        });
        await expect(
          execute.executeTeachingCall(
            policy,
            ctx,
            {
              ...params,
              output: { ...params.output, validate, boardContract: boardContract('episode') },
            },
            opts(),
          ),
        ).rejects.toMatchObject({
          outcomes: [
            { outcome: reason === 'content-filter' ? 'safety_refused' : 'unusable_output' },
          ],
        });
        expect(validate).not.toHaveBeenCalled();
        expect((await rows('tma-1'))[0]?.usage_available).toBe(true);
        expect(mocks.streamLLM).toHaveBeenCalledOnce();
      },
    );

    it.each(['next', 'metadata', 'caller'] as const)(
      'stops a stalled board %s even when the adapter ignores abort',
      async (where) => {
        const deadline = new AbortController();
        const caller = new AbortController();
        const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
        const blocked = Promise.withResolvers<void>();
        const never = new Promise<never>(() => {});
        const close = vi.fn(() => never);
        const stall = () => {
          blocked.resolve();
          return never;
        };
        const validate = vi.fn(JSON.parse);
        mocks.streamLLM.mockReturnValueOnce({
          fullStream:
            where === 'next'
              ? {
                  [Symbol.asyncIterator]: () => ({ next: stall, return: close }),
                }
              : streamOf([
                  { type: 'text-delta', text: '{"partial":true}' },
                  { type: 'finish', finishReason: 'stop' },
                ]).fullStream,
          totalUsage: Promise.resolve(USAGE),
          get response() {
            return stall();
          },
          finishReason: never,
        });
        try {
          const pending = execute.executeTeachingCall(
            policy,
            ctx,
            { ...params, output: { ...params.output, validate } },
            {
              ...opts(),
              ...WHITEBOARD_TIMEOUTS,
              primaryOnly: true,
              signal: caller.signal,
            },
          );
          const failure =
            where === 'caller'
              ? expect(pending).rejects.toBeInstanceOf(execute.TeachingCallAbortedError)
              : expect(pending).rejects.toMatchObject({
                  outcomes: [{ role: 'primary', outcome: 'timeout' }],
                });
          await blocked.promise;
          if (where === 'caller') caller.abort();
          else {
            tick(120000);
            deadline.abort(new DOMException('deadline', 'TimeoutError'));
          }
          await failure;
          expect(validate).not.toHaveBeenCalled();
          expect(close).toHaveBeenCalledTimes(where === 'next' ? 1 : 0);
          expect(mocks.callLLM).not.toHaveBeenCalled();
          expect(mocks.streamLLM).toHaveBeenCalledOnce();
          expect(
            getEventListeners(mocks.streamLLM.mock.calls[0]![0].abortSignal, 'abort'),
          ).toHaveLength(0);
          expect((await rows('tma-1'))[0]).toMatchObject({
            outcome: where === 'caller' ? 'aborted' : 'timeout',
            usage_available: true,
            fallback_triggered: false,
          });
        } finally {
          timeout.mockRestore();
        }
      },
    );

    it('keeps a refusal terminal even with stalled board metadata', async () => {
      const lazy = vi.fn(() => new Promise<never>(() => {}));
      mocks.streamLLM.mockReturnValueOnce({
        ...streamOf([{ type: 'finish', finishReason: 'content-filter' }]),
        get response() {
          return lazy();
        },
      });
      await expect(execute.executeTeachingCall(policy, ctx, params, opts())).rejects.toMatchObject({
        retryable: false,
      });
      expect(lazy).not.toHaveBeenCalled();
      expect((await rows('tma-1'))[0]).toMatchObject({
        outcome: 'safety_refused',
        usage_available: true,
      });
      expect(mocks.callLLM).not.toHaveBeenCalled();
    });

    it('preserves hard refusals and does not send the board to another provider', async () => {
      mocks.streamLLM.mockReturnValueOnce(
        streamOf([{ type: 'finish', finishReason: 'content-filter' }]),
      );
      await expect(execute.executeTeachingCall(policy, ctx, params, opts())).rejects.toMatchObject({
        retryable: false,
      });
      expect((await rows('tma-1'))[0]?.outcome).toBe('safety_refused');
      expect(mocks.callLLM).not.toHaveBeenCalled();
    });
  });

  describe('streaming', () => {
    const sink = () => ({ onDelta: vi.fn(), onRestart: vi.fn(), onFinish: vi.fn() });

    it('pre-delta failure → transparent fallback (no restart)', async () => {
      mocks.streamLLM
        .mockImplementationOnce(() => streamOf([{ type: 'error', error: apiError(503) }]))
        .mockImplementationOnce(() =>
          streamOf([
            { type: 'text-delta', text: 'الجواب ', at: 120 },
            { type: 'text-delta', text: 'هو ٤.' },
            { type: 'finish', finishReason: 'stop' },
          ]),
        );
      const s = sink();
      const result = await execute.executeTeachingStream(policy, turnCtx, SMALL, s, opts());
      expect(result).toMatchObject({ text: 'الجواب هو ٤.', servedBy: 'fallback' });
      expect(s.onRestart).not.toHaveBeenCalled();
      expect(s.onDelta.mock.calls.map((c) => c[0])).toEqual(['الجواب ', 'هو ٤.']);
      expect(s.onFinish).toHaveBeenCalledWith(result);
      expect(mocks.streamLLM.mock.calls[0]![0]).toMatchObject({ maxRetries: 0 });
      expect(mocks.streamLLM.mock.calls[0]![2]).toEqual({ mode: 'enabled', effort: 'low' });
      const [primary, fallback] = await rows('tma-1', 'tma-2');
      expect(primary).toMatchObject({
        outcome: 'provider_error',
        error_status: 503,
        ttft_unavailable_reason: 'no_visible_delta',
        fallback_triggered: true,
      });
      expect(fallback).toMatchObject({ outcome: 'succeeded', ttft_ms: 120 });
      expect(result.timings.ttftMs).toBe(120);
    });

    it('post-delta failure → onRestart, then the fallback streams from scratch', async () => {
      mocks.streamLLM
        .mockImplementationOnce(() =>
          streamOf([
            { type: 'text-delta', text: 'بداية', at: 80 },
            {
              type: 'error',
              error: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
            },
          ]),
        )
        .mockImplementationOnce(() =>
          streamOf([
            { type: 'text-delta', text: 'كامل', at: 90 },
            { type: 'finish', finishReason: 'stop' },
          ]),
        );
      const s = sink();
      const result = await execute.executeTeachingStream(policy, turnCtx, SMALL, s, opts());
      expect(result.text).toBe('كامل');
      expect(s.onRestart).toHaveBeenCalledTimes(1);
      expect(s.onDelta.mock.calls.map((c) => c[0])).toEqual(['بداية', 'كامل']);
      const [primary] = await rows('tma-1');
      // The partial delta still gives the failed primary a TTFT; its outcome is technical.
      expect(primary).toMatchObject({
        outcome: 'provider_error',
        error_code: 'ECONNRESET',
        ttft_ms: 80,
        fallback_triggered: true,
      });
    });

    it('stream completing with unrenderable text → restart + fallback', async () => {
      mocks.streamLLM
        .mockImplementationOnce(() =>
          streamOf([
            { type: 'text-delta', text: '<br/>' },
            { type: 'finish', finishReason: 'stop' },
          ]),
        )
        .mockImplementationOnce(() =>
          streamOf([
            { type: 'text-delta', text: 'الشرح.' },
            { type: 'finish', finishReason: 'stop' },
          ]),
        );
      const s = sink();
      const result = await execute.executeTeachingStream(policy, turnCtx, SMALL, s, opts());
      expect(result.servedBy).toBe('fallback');
      expect(s.onRestart).toHaveBeenCalledTimes(1);
      expect((await rows('tma-1'))[0]).toMatchObject({
        outcome: 'unusable_output',
        error_code: 'unrenderable',
      });
    });

    it('TTFT is the first NON-EMPTY visible text delta; reasoning deltas are excluded', async () => {
      mocks.streamLLM.mockImplementationOnce(() =>
        streamOf([
          { type: 'reasoning-delta', text: 'thinking…', at: 100 },
          { type: 'text-delta', text: '', at: 50 },
          { type: 'text-delta', text: 'الجواب', at: 100 },
          { type: 'finish', finishReason: 'stop' },
        ]),
      );
      const s = sink();
      const result = await execute.executeTeachingStream(policy, turnCtx, SMALL, s, opts());
      expect(result.timings.ttftMs).toBe(250);
      expect(s.onDelta.mock.calls.map((c) => c[0])).toEqual(['الجواب']);
      expect((await rows('tma-1'))[0]).toMatchObject({ ttft_ms: 250, outcome: 'succeeded' });
    });

    it('both streams fail → TEACHING_MODEL_UNAVAILABLE and onFinish is never called', async () => {
      mocks.streamLLM
        .mockImplementationOnce(() => streamOf([{ type: 'error', error: apiError(500) }]))
        .mockImplementationOnce(() => streamOf([{ type: 'error', error: apiError(502) }]));
      const s = sink();
      await expect(
        execute.executeTeachingStream(policy, turnCtx, SMALL, s, opts()),
      ).rejects.toMatchObject({
        code: 'TEACHING_MODEL_UNAVAILABLE',
        retryable: true,
      });
      expect(s.onFinish).not.toHaveBeenCalled();
    });

    it('budget assertion applies to streams too: over-cap help turn → no streamLLM call', async () => {
      let big = 'نص طويل جداً. ';
      while (countExactTokens([{ role: 'user', content: big }]) < effectiveCap('exact') + 500)
        big += big;
      const s = sink();
      await expect(
        execute.executeTeachingStream(
          policy,
          { ...turnCtx, capability: 'help', stage: 'help-turn' },
          { messages: [{ role: 'user' as const, content: big }] },
          s,
          opts(),
        ),
      ).rejects.toMatchObject({ code: 'BUDGET_ASSERTION_FAILED' });
      expect(mocks.streamLLM).not.toHaveBeenCalled();
      expect(s.onDelta).not.toHaveBeenCalled();
    });
  });

  describe('Anthropic generation prompt caching (Wave 2)', () => {
    const anthropicGenerationPolicy = async () => {
      const sonnetInfo = getModelInfo('anthropic', 'claude-sonnet-5-5')!;
      return {
        ...policy,
        primary: {
          ...policy.primary,
          providerId: 'anthropic',
          modelId: 'claude-sonnet-5-5',
          modelString: 'anthropic:claude-sonnet-5-5',
          model: { provider: 'anthropic', modelId: 'claude-sonnet-5-5' } as never,
          modelInfo: sonnetInfo,
        },
      };
    };

    it('marks the system block with ephemeral cacheControl on Anthropic generation calls, leaving OpenAI and Qwen unchanged', async () => {
      const sonnetPolicy = await anthropicGenerationPolicy();
      mocks.callLLM.mockResolvedValueOnce(ok('الشرح.'));
      await execute.executeTeachingCall(
        sonnetPolicy,
        { ...generationCtx, stage: 'scene-actions' },
        { system: SMALL.system, prompt: 'Slide 1' },
        opts(),
      );

      expect(mocks.callLLM).toHaveBeenCalledTimes(1);
      const [anthropicReq, stage, , thinking] = mocks.callLLM.mock.calls[0]!;
      expect(stage).toBe('scene-actions');
      expect(anthropicReq.system).toEqual({
        role: 'system',
        content: SMALL.system,
        providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } },
      });
      expect(anthropicReq.prompt).toBe('Slide 1');
      expect(anthropicReq.model).toEqual({ provider: 'anthropic', modelId: 'claude-sonnet-5-5' });
      expect(thinking).toEqual(sonnetPolicy.primary.thinking);

      // OpenAI generation call: system stays a plain string.
      mocks.callLLM.mockResolvedValueOnce(ok('الشرح.'));
      await execute.executeTeachingCall(
        policy,
        { ...generationCtx, stage: 'scene-actions' },
        { system: SMALL.system, prompt: 'Slide 1' },
        opts(),
      );
      const [openaiReq] = mocks.callLLM.mock.calls[1]!;
      expect(openaiReq.system).toBe(SMALL.system);

      // Qwen generation call (primary fails → fallback Qwen): system stays a plain string.
      mocks.callLLM.mockRejectedValueOnce(apiError(503)).mockResolvedValueOnce(ok('الشرح.'));
      await execute.executeTeachingCall(
        policy,
        { ...generationCtx, stage: 'scene-actions' },
        { system: SMALL.system, prompt: 'Slide 1' },
        opts(),
      );
      const [qwenReq] = mocks.callLLM.mock.calls[3]!;
      expect(qwenReq.model.modelId).toBe('qwen3.7-flash');
      expect(qwenReq.system).toBe(SMALL.system);
    });

    it('records cache_read_tokens and cache_write_tokens in the ledger and prices them with the Sonnet rate card', async () => {
      const sonnetPolicy = await anthropicGenerationPolicy();
      const cachedUsage = {
        inputTokens: 17_000,
        outputTokens: 800,
        inputTokenDetails: {
          cacheReadTokens: 10_000,
          cacheWriteTokens: 5_000,
        },
      };
      mocks.callLLM.mockResolvedValueOnce(
        ok('الشرح.', { usage: cachedUsage, totalUsage: cachedUsage }),
      );

      const result = await execute.executeTeachingCall(
        sonnetPolicy,
        { ...generationCtx, stage: 'scene-actions' },
        { system: SMALL.system, prompt: 'Slide 2' },
        opts(),
      );

      const sonnetRate = BASE_RATE_CARD.entries['anthropic:claude-sonnet-5-5']!;
      // fresh = 17_000 - 10_000 - 5_000 = 2_000
      const expectedCostUsd =
        (2_000 * sonnetRate.inputPerM +
          10_000 * sonnetRate.cachedInputPerM +
          5_000 * sonnetRate.cacheWritePerM! +
          800 * sonnetRate.outputPerM) /
        1_000_000;

      expect(result.usage?.classes).toMatchObject({
        inputTokensTotal: 17_000,
        freshInputTokens: 2_000,
        cacheReadTokens: 10_000,
        cacheWriteTokens: 5_000,
        outputTokensTotal: 800,
      });
      expect(result.usage?.cost.costBasis).toBe('full');
      expect(result.usage?.cost.costUsd).toBeCloseTo(expectedCostUsd, 8);

      const [row] = await rows('tma-1');
      expect(row).toMatchObject({
        provider_id: 'anthropic',
        model_id: 'claude-sonnet-5-5',
        cost_basis: 'full',
      });
      expect(Number(row!.input_tokens_total)).toBe(17_000);
      expect(Number(row!.fresh_input_tokens)).toBe(2_000);
      expect(Number(row!.cache_read_tokens)).toBe(10_000);
      expect(Number(row!.cache_write_tokens)).toBe(5_000);
      expect(Number(row!.cost_usd)).toBeCloseTo(expectedCostUsd, 8);
    });
  });
});
