import { APICallError } from 'ai';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HELD_ANSWER_REPLY_AR } from '@/lib/server/tutor/held-answer-guard';
import { resetLedgerRetryQueueForTests } from '@/lib/server/teaching-model/ledger-retry-queue';
import { BASE_RATE_CARD } from '@/lib/server/teaching-model/rate-card';
import { resetTurnRateLimitForTests } from '@/lib/server/tutor/rate-limit';
import { setTutorRuntimeDepsForTests } from '@/lib/server/tutor/runtime-deps';
import { parseSseFrames } from '@/lib/server/tutor/sse';

import {
  asConnectable,
  createTutorPool,
  fakeKafuo,
  ok,
  RecordingPool,
  streamOf,
  studentBearer,
  T0_MS,
  USAGE,
  type FakeKafuo,
} from './tutor-test-harness';

/**
 * GTP final review fix 2 (R-286): a turn with a reply guard (TE Help on a held anchor)
 * streams nothing before the post-check, then the checked reply, or the fixed "try first"
 * reply, once, with no restart. A turn without one streams exactly as before.
 *
 * The real turn runner over the Free Chat route (PGlite, mocked LLM, fake Kafuo, as
 * `turn-accounting-w2-c3.test.ts`); the guard is attached to the prepared turn by wrapping
 * `runTutorTurn` (`guard.check` set = a held anchor; `null` = today's unguarded turn).
 */

const mocks = vi.hoisted(() => ({
  callLLM: vi.fn(),
  streamLLM: vi.fn(),
  events: [] as string[],
  guard: {
    check: null as null | ((reply: string) => boolean),
    /** F4-review: attach the real `answerFreeReplyGuard` (Help's empty guard set / A2-Q). */
    answerFree: false,
    /** The SSE text the client had read so far, and a copy taken when the guard is asked. */
    seen: '',
    seenAtCheck: null as string | null,
  },
}));

vi.mock('@/lib/ai/llm', () => ({ callLLM: mocks.callLLM, streamLLM: mocks.streamLLM }));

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

vi.mock('@/lib/server/tutor/turn-runner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/server/tutor/turn-runner')>();
  const { answerFreeReplyGuard } = await import('@/lib/server/tutor/held-answer-guard');
  return {
    ...actual,
    runTutorTurn: (
      plan: Parameters<typeof actual.runTutorTurn>[0],
      deps: Parameters<typeof actual.runTutorTurn>[1],
    ) =>
      actual.runTutorTurn(
        {
          ...plan,
          prepare: async (ctx) => {
            const prepared = await plan.prepare(ctx);
            if (mocks.guard.answerFree) return { ...prepared, replyGuard: answerFreeReplyGuard };
            const check = mocks.guard.check;
            if (!check) return prepared;
            return {
              ...prepared,
              replyGuard: (reply: string) => {
                mocks.guard.seenAtCheck = mocks.guard.seen;
                return check(reply);
              },
            };
          },
        },
        deps,
      ),
  };
});

const SERVICE_KEY = 'held-answer-stream-buffer-svc-key';
const ANSWER_PARTS = ['الحد التالي ', 'هو 12', '.'];

let pool: RecordingPool;
let kafuo: FakeKafuo;
let ids = 0;

function post(path: string, body: unknown) {
  return new NextRequest(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: studentBearer() },
    body: JSON.stringify(body),
  });
}

async function routes() {
  return {
    list: await import('@/app/api/tutor/conversations/route'),
    messages: await import('@/app/api/tutor/conversations/[id]/messages/route'),
  };
}

async function conversation(): Promise<string> {
  const r = await routes();
  const response = await r.list.POST(
    post('/api/tutor/conversations', { subjectCode: 'MATH', clientRequestId: `cr-${++ids}` }),
  );
  return ((await response.json()) as { conversation: { id: string } }).conversation.id;
}

async function send(conversationId: string) {
  const r = await routes();
  return r.messages.POST(
    post(`/api/tutor/conversations/${conversationId}/messages`, {
      clientMessageId: 'cm-1',
      text: 'ما الحد التالي في المتتالية 3، 6، 9؟',
    }),
    { params: Promise.resolve({ id: conversationId }) },
  );
}

/** Reads the whole SSE body while recording the frames seen when the guard is asked. */
async function readWhileGuarded(response: Response) {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    mocks.guard.seen += decoder.decode(chunk.value);
  }
  const atCheck = mocks.guard.seenAtCheck;
  return {
    frames: parseSseFrames(mocks.guard.seen),
    framesAtCheck: atCheck === null ? null : parseSseFrames(atCheck),
  };
}

/** A model answer in three deltas, with a pause after each so the reader keeps up. */
function slowAnswer() {
  return {
    fullStream: (async function* () {
      for (const text of ANSWER_PARTS) {
        yield { type: 'text-delta', text };
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      yield { type: 'finish', finishReason: 'stop' };
    })(),
    totalUsage: Promise.resolve(USAGE),
  };
}

const textDeltas = (frames: Array<{ event: string; data: unknown }>) =>
  frames.filter((frame) => frame.event === 'text_delta').map((frame) => frame.data);

beforeEach(async () => {
  vi.unstubAllEnvs();
  vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', SERVICE_KEY);
  vi.stubEnv('DATABASE_URL', 'postgres://held-answer-stream-buffer-test');
  vi.stubEnv('TUTOR_COMPACTION_ENABLED', 'false');
  mocks.callLLM.mockReset();
  mocks.streamLLM.mockReset();
  mocks.events.length = 0;
  mocks.guard.check = null;
  mocks.guard.answerFree = false;
  mocks.guard.seen = '';
  mocks.guard.seenAtCheck = null;
  resetLedgerRetryQueueForTests();
  resetTurnRateLimitForTests();
  ids = 0;
  pool = await createTutorPool(mocks.events);
  kafuo = fakeKafuo(mocks.events);
  mocks.callLLM.mockImplementation(async () => ok('متتالية'));
  setTutorRuntimeDepsForTests({
    pool: asConnectable(pool),
    kafuo: kafuo.client,
    now: () => T0_MS,
    workerId: 'host:1:test',
    idFactory: () => `id-${++ids}`,
    executor: {
      rateCard: BASE_RATE_CARD,
      completionRetryDelaysMs: [0, 0, 0],
      idFactory: () => `tma-${++ids}`,
    },
    heartbeatMs: 0,
    completionTxRetryDelaysMs: [0, 0],
  });
});

afterEach(async () => {
  setTutorRuntimeDepsForTests(undefined);
  await pool.end();
});

describe('fix 2: a guarded (held-anchor) turn streams nothing before the post-check', () => {
  it('a reply stating the held answer: no answer delta ever, the fixed reply once, no restart', async () => {
    mocks.guard.check = (reply) => reply.includes('12');
    mocks.streamLLM.mockImplementation(() => slowAnswer());
    const id = await conversation();
    const { frames, framesAtCheck } = await readWhileGuarded(await send(id));
    expect(framesAtCheck).not.toBeNull();
    expect(textDeltas(framesAtCheck!)).toEqual([]);
    expect(textDeltas(frames)).toEqual([{ delta: HELD_ANSWER_REPLY_AR }]);
    expect(frames.map((frame) => frame.event)).not.toContain('restart');
    expect(JSON.stringify(frames)).not.toContain('12');
    expect(frames.map((frame) => frame.event)).toContain('done');
  });

  it('a clean reply: nothing before the check, then the whole reply once', async () => {
    mocks.guard.check = () => false;
    mocks.streamLLM.mockImplementation(() => slowAnswer());
    const id = await conversation();
    const { frames, framesAtCheck } = await readWhileGuarded(await send(id));
    expect(textDeltas(framesAtCheck!)).toEqual([]);
    expect(textDeltas(frames)).toEqual([{ delta: ANSWER_PARTS.join('') }]);
    expect(frames.map((frame) => frame.event)).not.toContain('restart');
  });

  it('a model fallback after a partial answer: nothing of the first route reaches the client', async () => {
    mocks.guard.check = () => false;
    mocks.streamLLM
      .mockImplementationOnce(() =>
        streamOf([
          { type: 'text-delta', text: 'هو 12 من المسار الأول' },
          {
            type: 'error',
            error: new APICallError({
              message: 'HTTP 503',
              url: 'https://provider.example',
              requestBodyValues: {},
              statusCode: 503,
              isRetryable: true,
            }),
          },
        ]),
      )
      .mockImplementationOnce(() => slowAnswer());
    const id = await conversation();
    const { frames } = await readWhileGuarded(await send(id));
    expect(frames.map((frame) => frame.event)).not.toContain('restart');
    expect(JSON.stringify(frames)).not.toContain('المسار الأول');
  });
});

/**
 * GTP fix-plan V1.1 F4-review (owner ruling A2-Q): the answer-free mode (Help's empty guard
 * set, or the A2-Q fault view) replaces EVERY model reply with the fixed "try first" reply, so
 * the turn makes no model call and no meter reservation: the same reply, the same events
 * (turn_start → grounding → text_delta → done), no ledger row, no finalize row.
 */
describe('F4-review: the answer-free mode answers without a model call', () => {
  it('the fixed reply, byte-identical, with no model call, no reserve and no ledger row', async () => {
    mocks.guard.answerFree = true;
    mocks.streamLLM.mockImplementation(() => slowAnswer());
    const id = await conversation();
    mocks.events.length = 0;
    const { frames } = await readWhileGuarded(await send(id));
    expect(mocks.streamLLM).toHaveBeenCalledTimes(0);
    expect(kafuo.reserve).toHaveBeenCalledTimes(0);
    expect(kafuo.finalize).toHaveBeenCalledTimes(0);
    expect(mocks.events).not.toContain('ledger:insert');
    expect(mocks.events).not.toContain('outbox:insert');
    expect(frames.map((frame) => frame.event)).toEqual([
      'turn_start',
      'grounding',
      'text_delta',
      'done',
    ]);
    expect(textDeltas(frames)).toEqual([{ delta: HELD_ANSWER_REPLY_AR }]);
    expect(frames.find((frame) => frame.event === 'done')?.data).toMatchObject({
      servedBy: null,
      safety: { triggered: true, boundary: true, reason: 'held_answer' },
      accountingComplete: true,
    });
  });

  it('a held guard list that is not empty still asks the model (not widened)', async () => {
    mocks.guard.check = (reply) => reply.includes('12');
    mocks.streamLLM.mockImplementation(() => slowAnswer());
    const id = await conversation();
    const { frames } = await readWhileGuarded(await send(id));
    expect(mocks.streamLLM).toHaveBeenCalledTimes(1);
    expect(kafuo.reserve).toHaveBeenCalledTimes(1);
    expect(textDeltas(frames)).toEqual([{ delta: HELD_ANSWER_REPLY_AR }]);
  });
});

describe('fix 2: an unguarded turn (Free Chat, legacy Help) streams exactly as before', () => {
  it('every delta as it arrives, in order, and no restart', async () => {
    mocks.streamLLM.mockImplementation(() => slowAnswer());
    const id = await conversation();
    const { frames } = await readWhileGuarded(await send(id));
    expect(textDeltas(frames)).toEqual(ANSWER_PARTS.map((delta) => ({ delta })));
    expect(frames.map((frame) => frame.event)).not.toContain('restart');
    expect(frames.map((frame) => frame.event)).toContain('done');
  });
});
