import { classifyError, type Classification } from './classify-failure';
import { singleBoardSignal } from './whiteboard-timeouts';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import type { BoardFormat } from '../teaching-package/whiteboard-episode/writer-output';

export const BOARD_ATTEMPTS = 4;
export class WriterLimit extends Error {
  constructor(
    readonly code:
      | 'WB_WRITER_EXHAUSTED'
      | 'WB_WRITER_TIMEOUT'
      | 'WB_WRITER_EMPTY'
      | 'WB_WRITER_INTERRUPTED'
      | 'WB_WRITER_REFUSAL'
      | 'WB_WRITER_REQUEST_REJECTED'
      | 'WB_WRITER_TOO_LARGE'
      | 'WHITEBOARD_WRITER_INVALID_JSON'
      | 'WB_WRITER_IMAGE'
      | 'WB_WRITER_UNAVAILABLE'
      | 'WB_WRITER_TIME'
      | 'WB_WRITER_COST',
    private readonly clockFault = false,
    readonly timeoutOnly = false,
  ) {
    super(code);
  }

  // Keep the existing dispatch stop code. Staff need the precise cause.
  get reasonCode() {
    return this.clockFault && this.code === 'WB_WRITER_TIME' ? 'WB_WRITER_CLOCK' : this.code;
  }
}

type Kind = 'initial' | 'transport' | 'field' | 'register' | 'rewrite';
type Charge = { section: number; kind: Kind; request: string };
export type DispatchLog = { plan: string; sections: number; calls: Charge[] };
export type SaveDispatch = (update: (prior: unknown) => DispatchLog) => Promise<void>;
const digest = (input: unknown) => createHash('sha256').update(JSON.stringify(input)).digest('hex');
type WriterScope = {
  claim: (retry: boolean) => Promise<void>;
  check: () => void;
  started: boolean;
};
const globalScopes = globalThis as typeof globalThis & {
  __openmaicBoardDispatch?: AsyncLocalStorage<WriterScope>;
};
const active = (globalScopes.__openmaicBoardDispatch ??= new AsyncLocalStorage<WriterScope>());
export function checkWriterDispatch() {
  active.getStore()?.check();
}
export async function beginWriterDispatch() {
  const scope = active.getStore();
  if (!scope) return;
  scope.check();
  if (!scope.started) {
    await scope.claim(false);
    scope.started = true;
  }
  scope.check();
}

// Share three extra physical calls across all sections. The first pass of a
// different section stays available even when another section used all three.
export function writerAllowance(
  ids: readonly string[],
  save?: SaveDispatch,
  check: () => void = () => {},
) {
  const plan = digest(ids);
  let local: DispatchLog | undefined;
  return async (
    section: number,
    format: BoardFormat,
    system: string,
    user: string,
    send: () => Promise<string>,
  ) => {
    const request = digest([format, system, user]);
    const claim = async (transport: boolean) => {
      const update = (value: unknown): DispatchLog => {
        const prior = value as DispatchLog | undefined;
        if (
          prior !== undefined &&
          (prior?.plan !== plan || prior.sections !== ids.length || !Array.isArray(prior.calls))
        )
          throw new Error('Incompatible whiteboard dispatch history');
        const calls = prior?.calls ?? [];
        const used = new Set(calls.map((c) => c.section));
        if (
          !Number.isSafeInteger(section) ||
          section < 0 ||
          section >= ids.length ||
          calls.some(
            (c) => !Number.isSafeInteger(c.section) || c.section < 0 || c.section >= ids.length,
          )
        )
          throw new Error('Invalid whiteboard section');
        const first = !used.has(section);
        if (!first && calls.length - used.size >= BOARD_ATTEMPTS - 1)
          throw new WriterLimit('WB_WRITER_EXHAUSTED');
        const kind = first
          ? 'initial'
          : transport
            ? 'transport'
            : format === 'speech'
              ? 'register'
              : format.startsWith('episode')
                ? 'rewrite'
                : 'field';
        return { plan, sections: ids.length, calls: [...calls, { section, kind, request }] };
      };
      if (save) await save(update);
      else local = update(local);
    };
    // Wait until the pooled request reaches its dispatch slot before charging.
    // Plain in-memory callbacks have no executor or persistent worker.
    if (!save) await claim(false);
    return active.run({ claim, check, started: !save }, send);
  };
}

export function repeatableWriterFailure({ outcome, errorCode }: Classification) {
  return (
    outcome === 'timeout' ||
    outcome === 'empty_output' ||
    (outcome === 'unusable_output' && errorCode === 'truncated') ||
    (outcome === 'provider_error' && !!errorCode && !['unknown', 'config'].includes(errorCode))
  );
}

// The non-subject route has no executor. Keep its exact resolved model for
// every physical call and never turn a partial response into a program.
export async function directWriter<T extends { text: string; finishReason?: string }>(
  provider: string,
  model: string,
  send: (signal: AbortSignal) => Promise<T>,
  caller?: AbortSignal,
) {
  if (provider !== 'openai' || !/^gpt-/i.test(model))
    throw new WriterLimit('WB_WRITER_UNAVAILABLE');
  caller?.throwIfAborted();
  await beginWriterDispatch();
  let timeoutOnly = true;
  for (;;) {
    caller?.throwIfAborted();
    checkWriterDispatch();
    const signal = singleBoardSignal(caller);
    let reply: T;
    try {
      reply = await send(signal);
      signal.throwIfAborted();
    } catch (error) {
      caller?.throwIfAborted();
      const cause = classifyError(error, { timedOut: signal.aborted, callerAborted: false });
      if (cause.outcome !== 'timeout') timeoutOnly = false;
      if (repeatableWriterFailure(cause) && (await reserveWriterRetry())) continue;
      if (cause.outcome === 'timeout')
        throw new WriterLimit('WB_WRITER_TIMEOUT', false, timeoutOnly);
      if (cause.outcome === 'empty_output') throw new WriterLimit('WB_WRITER_EMPTY');
      if (cause.outcome === 'request_rejected')
        throw new WriterLimit(
          cause.errorStatus === 413 ? 'WB_WRITER_TOO_LARGE' : 'WB_WRITER_REQUEST_REJECTED',
        );
      throw error;
    }
    if (reply.finishReason === 'content-filter') throw new WriterLimit('WB_WRITER_REFUSAL');
    if (reply.finishReason === 'stop' && reply.text.trim()) return reply;
    timeoutOnly = false;
    if (!(await reserveWriterRetry()))
      throw new WriterLimit(reply.text.trim() ? 'WB_WRITER_INTERRUPTED' : 'WB_WRITER_EMPTY');
  }
}

// The executor can only repeat the active request. No new allowance is
// created by a transport failure, and the original error survives exhaustion.
export async function reserveWriterRetry() {
  const scope = active.getStore();
  if (!scope?.started) return false;
  scope.check();
  try {
    await scope.claim(true);
    scope.check();
    return true;
  } catch (error) {
    if (error instanceof WriterLimit && error.code === 'WB_WRITER_EXHAUSTED') return false;
    throw error;
  }
}
