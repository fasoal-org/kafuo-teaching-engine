/**
 * GTP fix-plan V1.1 Phase 0 (F1): deterministic provider stubs. TEST-ONLY; never paid.
 *
 * One stub per TE provider port, each with a call counter and fault switches:
 * - LLM: a `MockLanguageModelV3` (`ai/test`), generate and stream, scripted text;
 * - grader proxy: a `fetch` for `KafuoIntegrationClient({ fetchImpl })`, so the REAL client's
 *   signing and error mapping run (`/quiz-grades`, `/learner-stage/*`, `/activity-releases`, …);
 * - TTS: a `generateTTS`-shaped function returning deterministic bytes.
 *
 * Faults (`setFault`): `timeout` (never answers until the caller's signal aborts),
 * `unknown_outcome` (grader: 409 `teaching_stage_quiz_outcome_uncertain`, `recordState:
 * 'uncertain'`; LLM/TTS: the call throws after starting), `5xx` (503), `slow` (answers after
 * `slowMs`, honouring the caller's signal), or `null` (healthy).
 */
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';

export type ProviderFault = 'timeout' | 'unknown_outcome' | '5xx' | 'slow' | null;

export interface FaultSwitch {
  fault: ProviderFault;
  slowMs: number;
}

export interface StubControls {
  /** Number of calls received (every call counts, faulted ones included). */
  readonly calls: number;
  setFault(fault: ProviderFault, options?: { slowMs?: number }): void;
  reset(): void;
}

function abortError(signal: AbortSignal | undefined): Error {
  const reason = signal?.reason;
  if (reason instanceof Error) return reason;
  const error = new Error('The operation was aborted');
  error.name = 'AbortError';
  return error;
}

/** Resolves after `ms`, or rejects when `signal` aborts first (never leaves a timer behind). */
function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError(signal));
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError(signal));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Never resolves; rejects when `signal` aborts (a provider that hangs). */
function hang(signal?: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (!signal) return;
    if (signal.aborted) return reject(abortError(signal));
    signal.addEventListener('abort', () => reject(abortError(signal)), { once: true });
  });
}

function controls(state: FaultSwitch & { calls: number }): StubControls {
  return {
    get calls() {
      return state.calls;
    },
    setFault(fault, options = {}) {
      state.fault = fault;
      if (options.slowMs !== undefined) state.slowMs = options.slowMs;
    },
    reset() {
      state.calls = 0;
      state.fault = null;
      state.slowMs = 50;
    },
  };
}

/** Applies the switch before a healthy answer. Returns normally only for `null` / `slow`. */
async function applyFault(
  state: FaultSwitch,
  signal: AbortSignal | undefined,
  provider: string,
): Promise<void> {
  if (state.fault === 'timeout') await hang(signal);
  if (state.fault === 'slow') await delay(state.slowMs, signal);
  if (state.fault === 'unknown_outcome') {
    throw new Error(`${provider} stub: outcome unknown after start`);
  }
  if (state.fault === '5xx') throw new Error(`${provider} stub: HTTP 503`);
}

// ── LLM ─────────────────────────────────────────────────────────────────────────────────

const USAGE = {
  inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 0, text: 0, reasoning: 0 },
};

export interface LlmStub extends StubControls {
  model: MockLanguageModelV3;
  /** Replies replayed in order (the last one repeats). */
  setReplies(...replies: string[]): void;
}

export function createLlmStub(...replies: string[]): LlmStub {
  const state = { calls: 0, fault: null as ProviderFault, slowMs: 50 };
  let script = replies.length > 0 ? replies : ['stub reply'];
  let index = 0;
  const next = () => script[Math.min(index++, script.length - 1)]!;
  const model = new MockLanguageModelV3({
    doGenerate: async (options) => {
      state.calls++;
      await applyFault(state, options.abortSignal, 'llm');
      return {
        content: [{ type: 'text' as const, text: next() }],
        finishReason: { unified: 'stop' as const, raw: 'stop' },
        usage: USAGE,
        warnings: [],
      };
    },
    doStream: async (options) => {
      state.calls++;
      await applyFault(state, options.abortSignal, 'llm');
      const text = next();
      return {
        stream: simulateReadableStream({
          chunks: [
            { type: 'stream-start' as const, warnings: [] },
            { type: 'text-start' as const, id: 't0' },
            { type: 'text-delta' as const, id: 't0', delta: text },
            { type: 'text-end' as const, id: 't0' },
            {
              type: 'finish' as const,
              finishReason: { unified: 'stop' as const, raw: 'stop' },
              usage: USAGE,
            },
          ],
        }),
      };
    },
  });
  const base = controls(state);
  return {
    get calls() {
      return state.calls;
    },
    setFault: base.setFault,
    reset() {
      base.reset();
      index = 0;
    },
    model,
    setReplies(...next) {
      script = next.length > 0 ? next : ['stub reply'];
      index = 0;
    },
  };
}

// ── grader proxy (Kafuo integration surface) ────────────────────────────────────────────

export interface GraderRequestRecord {
  path: string;
  body: unknown;
}

export type GraderHandler = (path: string, body: unknown) => { status: number; body: unknown };

export interface GraderFetchStub extends StubControls {
  /** Pass as `new KafuoIntegrationClient({ baseUrl, secret, fetchImpl })`. */
  fetchImpl: typeof fetch;
  baseUrl: string;
  /** Every request received, in order (bodies parsed). */
  requests: GraderRequestRecord[];
  /** Calls per path (`/quiz-grades`, `/activity-releases`, …). */
  callsTo(path: string): number;
  /** Replaces the answer of one path (default: 200 `{}`). */
  on(path: string, handler: GraderHandler): void;
}

export function createGraderFetchStub(
  baseUrl = 'http://kafuo.stub.invalid/internal/teaching-engine',
): GraderFetchStub {
  const state = { calls: 0, fault: null as ProviderFault, slowMs: 50 };
  const handlers = new Map<string, GraderHandler>();
  const requests: GraderRequestRecord[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    state.calls++;
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const path = url.startsWith(baseUrl) ? url.slice(baseUrl.length) : new URL(url).pathname;
    let body: unknown = null;
    try {
      body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    } catch {
      body = null;
    }
    requests.push({ path, body });
    const signal = init?.signal ?? undefined;
    if (state.fault === 'timeout') await hang(signal);
    if (state.fault === 'slow') await delay(state.slowMs, signal);
    if (state.fault === '5xx') {
      return new Response(JSON.stringify({ error: { code: 'stub_unavailable' } }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (state.fault === 'unknown_outcome') {
      return new Response(
        JSON.stringify({
          error: { code: 'teaching_stage_quiz_outcome_uncertain', recordState: 'uncertain' },
        }),
        { status: 409, headers: { 'content-type': 'application/json' } },
      );
    }
    const handler = handlers.get(path);
    const answer = handler ? handler(path, body) : { status: 200, body: {} };
    return new Response(answer.body === undefined ? null : JSON.stringify(answer.body), {
      status: answer.status,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  const base = controls(state);
  return {
    get calls() {
      return state.calls;
    },
    setFault: base.setFault,
    reset() {
      base.reset();
      requests.length = 0;
      handlers.clear();
    },
    fetchImpl,
    baseUrl,
    requests,
    callsTo: (path) => requests.filter((request) => request.path === path).length,
    on: (path, handler) => {
      handlers.set(path, handler);
    },
  };
}

// ── TTS ─────────────────────────────────────────────────────────────────────────────────

export interface TtsStub extends StubControls {
  /** `generateTTS`-shaped: deterministic bytes per text (no provider, no cost). */
  generateTTS(
    config: { providerId?: string; signal?: AbortSignal },
    text: string,
  ): Promise<{ audio: Uint8Array; format: string }>;
  /** The texts synthesized, in order. */
  texts: string[];
}

export function createTtsStub(): TtsStub {
  const state = { calls: 0, fault: null as ProviderFault, slowMs: 50 };
  const texts: string[] = [];
  const base = controls(state);
  return {
    get calls() {
      return state.calls;
    },
    setFault: base.setFault,
    reset() {
      base.reset();
      texts.length = 0;
    },
    texts,
    async generateTTS(config, text) {
      state.calls++;
      texts.push(text);
      await applyFault(state, config.signal, 'tts');
      return { audio: new TextEncoder().encode(`stub-audio:${text}`), format: 'mp3' };
    },
  };
}
