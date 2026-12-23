import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it, vi } from 'vitest';
import { getModel, getModelInfo } from '@/lib/ai/providers';
import {
  ensureTeachingModelAttemptsSchema,
  readAttempt,
} from '@/lib/persistence/teaching-model-attempts';
import { executeTeachingCall } from '@/lib/server/teaching-model/execute';
import type { ResolvedTarget } from '@/lib/server/teaching-model/resolve-policy';
import { boardOutput } from '@/lib/server/teaching-package/whiteboard-episode/writer-repair';

vi.mock('@/lib/server/usage-storage', () => ({ recordUsage: vi.fn() }));

/** Exercise the installed Responses SDK down to the wire, with no provider traffic. */
describe('OpenAI board transport', () => {
  it.each(['complete', 'truncated', 'stalled', 'rejected', 'partial', 'failed'])(
    'reads %s SSE through the production SDK',
    async (mode) => {
      const db = new PGlite();
      try {
        await db.waitReady;
        await ensureTeachingModelAttemptsSchema(db as never);
        const raw = JSON.stringify({
          type: 'whiteboard-episode',
          formatVersion: 1,
          program: {
            episodeId: 'ep',
            title: 'التطابق',
            lang: 'ar-SA',
            steps: [
              {
                id: 'step',
                title: 'التطابق',
                sentences: [{ id: 'a', parts: [{ text: 'التطابق', ops: [] }] }],
              },
            ],
          },
          checks: [],
          scientificIssueReports: null,
        });
        const modelId = 'gpt-6-luna';
        const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
          const headers = { 'x-request-id': 'req_board' };
          if (mode === 'rejected')
            return Response.json(
              { error: { message: 'Request blocked.', type: 'invalid_request_error' } },
              { status: 400, headers },
            );
          const item = { type: 'message', id: 'msg_1' };
          const events = [
            {
              type: 'response.created',
              response: { id: 'resp_board', created_at: 1, model: modelId },
            },
            { type: 'response.output_item.added', output_index: 0, item },
            { type: 'response.output_text.delta', item_id: item.id, delta: raw.slice(0, 10) },
            { type: 'response.output_text.delta', item_id: item.id, delta: raw.slice(10) },
            { type: 'response.output_item.done', output_index: 0, item },
          ];
          if (mode === 'partial' || mode === 'failed') events.splice(3);
          const body = new ReadableStream({
            start(controller) {
              const send = (event: unknown) =>
                controller.enqueue(
                  new TextEncoder().encode('data: ' + JSON.stringify(event) + '\n\n'),
                );
              for (const event of events) send(event);
              if (mode === 'stalled' || mode === 'partial') {
                init!.signal!.addEventListener(
                  'abort',
                  () => controller.error(init!.signal!.reason),
                  { once: true },
                );
                return;
              }
              if (mode === 'failed')
                send({
                  type: 'response.failed',
                  sequence_number: 3,
                  response: {
                    error: { code: 'invalid_prompt', message: 'Private provider error' },
                  },
                });
              if (mode === 'complete')
                send({
                  type: 'response.completed',
                  response: { id: 'resp_board', usage: { input_tokens: 30, output_tokens: 8 } },
                });
              controller.close();
            },
          });
          return new Response(body, {
            headers: { ...headers, 'content-type': 'text/event-stream' },
          });
        });
        const { model } = getModel({
          providerId: 'openai',
          modelId,
          apiKey: 'test-only',
          fetchImpl,
        });
        const primary: ResolvedTarget = {
          role: 'primary',
          modelString: 'openai:' + modelId,
          providerId: 'openai',
          modelId,
          model,
          modelInfo: getModelInfo('openai', modelId)!,
          thinking: { mode: 'enabled', effort: 'low' },
          thinkingLabel: 'low',
          counterKind: 'exact',
        };
        const call = executeTeachingCall(
          {
            subjectCode: 'MATH',
            policyVersion: 'fixture',
            primary,
            fallback: { ...primary, role: 'fallback' },
          },
          {
            tenantId: '1',
            capability: 'package_generation',
            stage: 'scene-actions',
            origin: 'openmaic_runtime',
            association: { kind: 'generation', generationAttemptId: 'ga-1', generationRun: 1 },
          },
          { prompt: 'Return a JSON object', output: boardOutput('episode_checks_reports') },
          {
            queryable: db as never,
            workerId: 'w',
            idFactory: () => 'tma-1',
            primaryOnly: true,
            timeoutMs: mode === 'stalled' || mode === 'partial' ? 500 : 5000,
          },
        );
        if (mode === 'complete') {
          await expect(call).resolves.toMatchObject({
            parsed: { program: { title: 'التطابق' }, checks: [] },
          });
        } else {
          await expect(call).rejects.toMatchObject({ attemptIds: ['tma-1'] });
        }
        expect(fetchImpl).toHaveBeenCalledOnce();
        expect(String(fetchImpl.mock.calls[0]![0])).toMatch(/\/responses$/);
        expect(JSON.parse(String(fetchImpl.mock.calls[0]![1]?.body))).toMatchObject({
          stream: true,
          max_output_tokens: 128000,
          model: modelId,
          text: {
            format: {
              type: 'json_schema',
              name: 'kafuo_whiteboard_episode_checks_reports',
              strict: true,
              schema: {
                type: 'object',
                additionalProperties: false,
                required: ['type', 'formatVersion', 'program', 'checks', 'scientificIssueReports'],
              },
            },
          },
          reasoning: { effort: 'low' },
        });
        const row = await readAttempt(db as never, 'tma-1');
        const {
          rows: [diagnostic],
        } = await db.query(
          "SELECT failure_text, metrics FROM teaching_whiteboard_stream_diagnostics WHERE attempt_id = 'tma-1'",
        );
        if (mode === 'partial' || mode === 'stalled') {
          expect(row).toMatchObject({
            provider_response_id: 'resp_board',
            provider_request_id: 'req_board',
          });
          expect(diagnostic).toMatchObject({
            failure_text: mode === 'partial' ? raw.slice(0, 10) : raw,
            metrics: { abortCause: 'deadline', deltas: mode === 'partial' ? 1 : 2 },
          });
        }
        if (mode === 'complete') {
          expect(diagnostic).toMatchObject({
            failure_text: null,
            metrics: { deltas: 2, abortCause: null },
          });
          const result = await call;
          expect(JSON.parse(result.text)).not.toHaveProperty('scientificIssueReports');
          await result.captureBoardRejection?.();
          expect(
            (await db.query('SELECT failure_text FROM teaching_whiteboard_stream_diagnostics'))
              .rows,
          ).toEqual([{ failure_text: raw }]);
        }
        if (mode === 'truncated')
          expect(row).toMatchObject({ outcome: 'unusable_output', error_code: 'truncated' });
        if (mode === 'failed') {
          expect(diagnostic).toMatchObject({
            failure_text: raw.slice(0, 10),
            metrics: { providerFailureCode: 'invalid_prompt' },
          });
          expect(JSON.stringify(diagnostic)).not.toContain('Private provider error');
        }
        if (mode === 'rejected') {
          expect(row).toMatchObject({
            outcome: 'request_rejected',
            error_status: 400,
            provider_request_id: 'req_board',
            ttft_ms: null,
          });
        } else {
          expect(row?.ttft_ms).toEqual(expect.any(Number));
          expect(row?.outcome).toBe(
            mode === 'complete'
              ? 'succeeded'
              : mode === 'stalled' || mode === 'partial'
                ? 'timeout'
                : mode === 'truncated'
                  ? 'unusable_output'
                  : 'provider_error',
          );
          if (mode === 'complete')
            expect(row).toMatchObject({
              provider_response_id: 'resp_board',
              provider_request_id: 'req_board',
              input_tokens_total: 30,
              output_tokens_total: 8,
            });
        }
      } finally {
        await db.close();
      }
    },
  );
});

describe('Qwen board transport', () => {
  it.each([
    ['qwen3.7-flash', false, false],
    ['qwen4-max', true, false],
    ['qwen3.7-flash', false, true],
  ] as const)(
    'handles %s strict replies through the SDK (thinking=%s, malformed=%s)',
    async (modelId, thinking, malformed) => {
      const db = new PGlite();
      try {
        await db.waitReady;
        await ensureTeachingModelAttemptsSchema(db as never);
        const episode = {
          type: 'whiteboard-episode',
          formatVersion: 1,
          program: {
            episodeId: 'ep',
            title: 'الميل',
            lang: 'ar-SA',
            steps: [
              {
                id: 'step',
                title: 'الميل',
                sentences: [{ id: 's', parts: [{ text: 'الميل', ops: [] }] }],
              },
            ],
          },
          checks: [],
        };
        const fetchImpl = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
          Response.json({
            model: modelId,
            choices: [
              {
                index: 0,
                finish_reason: 'stop',
                message: {
                  role: 'assistant',
                  content: malformed
                    ? '{"program":'
                    : JSON.stringify({ ...episode, scientificIssueReports: null }),
                },
              },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
          }),
        );
        const { model } = getModel({
          providerId: 'qwen',
          modelId,
          apiKey: 'test-only',
          baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
          fetchImpl,
        });
        const primary: ResolvedTarget = {
          role: 'primary',
          modelString: 'qwen:' + modelId,
          providerId: 'qwen',
          modelId,
          model,
          modelInfo: getModelInfo('qwen', modelId)!,
          thinking: { mode: thinking ? 'enabled' : 'disabled' },
          thinkingLabel: thinking ? 'on' : 'off',
          counterKind: 'proxy',
        };
        const dispatch = (generation: boolean) =>
          executeTeachingCall(
            {
              subjectCode: 'MATH',
              policyVersion: 'fixture',
              primary,
              fallback: { ...primary, role: 'fallback' },
            },
            {
              tenantId: '1',
              capability: generation ? 'package_generation' : 'free_chat',
              stage: 'scene-actions',
              origin: 'openmaic_runtime',
              association: generation
                ? { kind: 'generation', generationAttemptId: 'ga-1', generationRun: 1 }
                : { kind: 'turn', turnId: 'adapter-test' },
            },
            { prompt: 'Return JSON', output: boardOutput('episode_checks_reports') },
            { queryable: db as never, workerId: 'w', idFactory: () => 'tma-1', primaryOnly: true },
          );
        // The generation policy rejects this provider before dispatch. Exercise the
        // underlying SDK contract separately with a synthetic non-generation context.
        await expect(dispatch(true)).rejects.toMatchObject({ code: 'WB_WRITER_UNAVAILABLE' });
        expect(fetchImpl).not.toHaveBeenCalled();
        expect((await db.query('SELECT * FROM teaching_model_attempts')).rows).toEqual([]);
        const request = dispatch(false);
        if (malformed) {
          await expect(request).rejects.toMatchObject({
            outcomes: [{ outcome: 'unusable_output' }],
          });
          expect(fetchImpl).toHaveBeenCalledOnce();
          const { rows } = await db.query(
            'SELECT outcome, error_message, usage_available FROM teaching_model_attempts',
          );
          expect(rows).toEqual([
            {
              outcome: 'unusable_output',
              error_message: 'Invalid whiteboard JSON',
              usage_available: true,
            },
          ]);
          return;
        }
        const result = await request;
        expect(fetchImpl).toHaveBeenCalledOnce();
        const [url, init] = fetchImpl.mock.calls[0]!;
        expect(String(url)).toMatch(/\/compatible-mode\/v1\/chat\/completions$/);
        expect(JSON.parse(String(init?.body))).toMatchObject({
          model: modelId,
          enable_thinking: thinking,
          response_format: {
            type: 'json_schema',
            json_schema: {
              name: 'kafuo_whiteboard_episode_checks_reports',
              strict: true,
              schema: { additionalProperties: false, properties: { program: {}, checks: {} } },
            },
          },
        });
        expect(JSON.parse(result.text)).toEqual(episode);
        expect(result.parsed).toEqual(episode);
      } finally {
        await db.close();
      }
    },
    15000,
  );
});
