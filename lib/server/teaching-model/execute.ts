/**
 * Teaching model executor (Kafuo R1 contracts §7, plan §7.3, §7.7, §8.7).
 *
 * The ONLY caller of `callLLM` / `streamLLM` for teaching stages. Per subject
 * policy it runs Primary → (Fallback) with, per provider call:
 *
 *   started ledger row (awaited, BEFORE the call)
 *     → one provider call (`maxRetries: 0`, `AbortSignal.any([caller, timeout])`,
 *       `maxOutputTokens` from the registry, thinking from the policy)
 *     → classification (classify-failure.ts, ROUTE-02)
 *     → completion update (awaited, BEFORE the result is released)
 *
 * There is NO same-model retry: each provider call is one attempt and one
 * ledger row; the fallback is the retry. Failures that are our defect
 * (`request_rejected`), a safety refusal, or a caller abort never fall back.
 *
 * Budget assertion (contracts §0 H1): ONLY for the conversational
 * capabilities (`free_chat`, `help`), the final messages are re-counted with
 * the target's counter; over the effective cap → `budget_assertion_failed`
 * on the started row and `BudgetAssertionError`, no provider call. Ordinary
 * generation keeps those columns NULL. Lesson 214 checks the request's
 * maximum charge separately before reserving spend.
 *
 * Accounting: the started row failing to insert (after one retry) means NO
 * provider call and `AccountingUnavailableError`. The completion goes through
 * the caller's `completeAttempt` hook when supplied (a conversational turn
 * joins its own transaction), else directly with 3 inline retries; a write
 * that still fails is queued in the bounded in-memory retry and the row
 * stays `started` for the sweeper.
 *
 * Nothing here touches the local filesystem, and no prompt or student text is
 * ever logged.
 */
import { randomUUID } from 'node:crypto';

import {
  jsonSchema,
  NoObjectGeneratedError,
  Output,
  wrapLanguageModel,
  type JSONValue,
  type ModelMessage,
  type SystemModelMessage,
} from 'ai';
import type { Queryable } from '@openmaic/storage/document/pg';

import { callLLM, resolveThinkingProviderOptions, streamLLM } from '@/lib/ai/llm';
import { createLogger } from '@/lib/logger';
import {
  saveStreamDiagnostic,
  saveWriterRejection,
} from '@/lib/persistence/whiteboard-stream-diagnostics';
import type { BoardContract } from '../teaching-package/whiteboard-episode/writer-output';
import {
  beginWriterDispatch,
  checkWriterDispatch,
  reserveWriterRetry,
  repeatableWriterFailure,
  WriterLimit,
} from './whiteboard-dispatch';
import {
  reserveBoardWork,
  withBoardModel,
} from '../teaching-package/whiteboard-episode/job-budget';
import { BOARD_TEXT_IDLE_MS } from './whiteboard-timeouts';
import { WhiteboardStreamMonitor } from './whiteboard-stream-monitor';
import { getServerPersistenceProvider } from '@/lib/persistence/server-provider';
import {
  completeAttempt,
  insertStartedAttempt,
  raiseCalibrationRatio,
  readCalibration,
  type AttemptAssociation,
  type AttemptBudgetColumns,
  type AttemptCompletionInput,
  type AttemptOutcome,
  type AttemptRole,
  type TeachingCapability,
  type TeachingOrigin,
} from '@/lib/persistence/teaching-model-attempts';
import { attributeUsage, type AttributedUsage, USAGE_MISSING } from '@/lib/usage/attribute';
import { normalizeUsage } from '@/lib/usage/normalize';
import {
  classifyError,
  classifyResult,
  type Classification,
  type FinishReason,
} from '@/lib/server/teaching-model/classify-failure';
import { evaluationModelRequestMicros } from '@/lib/server/teaching-model/evaluation-request-cost';
import { enqueueLedgerCompletion } from '@/lib/server/teaching-model/ledger-retry-queue';
import { loadRateCard, type RateCard } from '@/lib/server/teaching-model/rate-card';
import { checkStructuredOutput, isRenderableText } from '@/lib/server/teaching-model/renderability';
import type {
  ResolvedSubjectPolicy,
  ResolvedTarget,
} from '@/lib/server/teaching-model/resolve-policy';
import { currentWorkerId } from '@/lib/server/teaching-model/worker-id';
import {
  assertEvaluationSpendNotStopped,
  evaluationSpendGuardRequired,
  reserveEvaluationDispatch,
  withReservedEvaluationModel,
} from '@/lib/server/teaching-package/evaluation-spend';
import {
  budgetMessagesOf,
  countExactTokens,
  countTokens,
  effectiveCap,
  HARD_CAP,
  resolveProxyRatio,
  type ProxyRatioReader,
} from '@/lib/server/tutor/token-budget';

const log = createLogger('TeachingModelExecutor');

// ---------------------------------------------------------------------------
// Contract types
// ---------------------------------------------------------------------------

export type { TeachingCapability, TeachingOrigin };
export type GenerationAssociation = Extract<AttemptAssociation, { kind: 'generation' }>;
export type TurnAssociation = Extract<AttemptAssociation, { kind: 'turn' }>;

export interface TeachingCallContext {
  tenantId: string;
  capability: TeachingCapability;
  /** Ledger `stage` and the `callLLM` source label (contracts §1). */
  stage: string;
  origin: TeachingOrigin;
  association: GenerationAssociation | TurnAssociation;
  /** The assembler's estimate (conversational only); informational — the executor re-counts. */
  budget?: { estimate: number; counterKind: 'exact' | 'proxy'; effectiveCap: number };
  signal?: AbortSignal;
  /**
   * Conversational turns: run the completion UPDATE inside the caller's own
   * transaction (contracts §7). Absent, the executor writes directly.
   */
  completeAttempt?: (attemptId: string, completion: AttemptCompletionInput) => Promise<void>;
}

export type StructuredOutputSpec = {
  /** Select the board schema independently for the primary and fallback models. */
  boardContract?: BoardContract;
  nativeJson?: boolean;
  kind: 'json';
  validate(text: string): unknown;
  /**
   * The JSON schema sent to the provider as native structured output
   * (ai-reviewer-layer plan §4.2). Anthropic targets only: `@ai-sdk/anthropic`
   * 3.0.71 does not know `claude-opus-5-5` and would otherwise emulate the
   * schema with a forced `json` tool, which Opus 5.5 answers with a 400. Other
   * providers keep text mode; `validate` remains the authority either way.
   */
  jsonSchema?: Record<string, unknown>;
};

export interface TeachingCallParams {
  system?: string;
  messages?: ModelMessage[];
  prompt?: string;
  maxOutputTokens?: number;
  output?: 'text' | StructuredOutputSpec;
}

export interface TeachingCallOptions {
  /** Only cap a primary that has an eligible fallback. */
  primaryTimeoutMs?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Source visuals attached to the call: the target must have vision (AMB-08). */
  images?: ReadonlyArray<unknown>;
  /**
   * AI reviewer calls only (ai-reviewer-layer plan O-3): a `safety_refused`
   * answer from the primary falls back instead of ending the call. Generation
   * never sets it, so its refusals stay final.
   */
  fallbackOnRefusal?: boolean;
  /** Pin a reviewer or native writer request to the primary alone. */
  primaryOnly?: boolean;
  // --- dependency seams (tests, or a caller that already holds a client) ---
  queryable?: Queryable;
  now?: () => number;
  workerId?: string;
  rateCard?: RateCard;
  proxyRatioReader?: ProxyRatioReader;
  idFactory?: () => string;
  completionRetryDelaysMs?: readonly number[];
}

export interface TeachingCallTimings {
  /** Epoch ms when the first attempt started. */
  startedAt: number;
  ttftMs: number | null;
  totalMs: number;
  primaryFailureMs: number | null;
}

export interface TeachingCallOutcome {
  retriedTransport?: boolean;
  interrupted?: boolean;
  requestTooLarge?: boolean;
  role: AttemptRole;
  outcome: AttemptOutcome;
  modelString: string;
}

export interface TeachingCallResult {
  text: string;
  parsed?: unknown;
  servedBy: AttemptRole;
  attemptIds: string[];
  /**
   * Every attempt of this call, in order (the AI reviewer reads the primary's).
   * Always set by the executor; optional so existing fakes stay valid.
   */
  outcomes?: TeachingCallOutcome[];
  usage: AttributedUsage | null;
  timings: TeachingCallTimings;
  /** Only for a completed OpenAI board response later rejected by the Writer. */
  captureBoardRejection?: () => Promise<void>;
}

export interface TeachingStreamSink {
  onDelta(text: string): void;
  /** A post-delta failure: the client discards partial text; the fallback streams from scratch. */
  onRestart(): void;
  onFinish(result: TeachingCallResult): void | Promise<void>;
}

export const DEFAULT_TIMEOUT_MS = 110_000;
const COMPLETION_RETRY_DELAYS_MS = [100, 300, 900] as const;
const CONVERSATIONAL: ReadonlySet<TeachingCapability> = new Set(['free_chat', 'help']);

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

type FailedCallOutcome = Omit<TeachingCallOutcome, 'modelString'> & { modelString?: string };

export class TeachingModelUnavailableError extends Error {
  readonly code = 'TEACHING_MODEL_UNAVAILABLE' as const;
  readonly status = 503;
  readonly retryable: boolean;
  readonly attemptIds: string[];
  readonly outcomes: FailedCallOutcome[];

  constructor(
    message: string,
    options: {
      attemptIds: string[];
      outcomes: FailedCallOutcome[];
      retryable: boolean;
    },
  ) {
    super(message);
    this.name = 'TeachingModelUnavailableError';
    this.attemptIds = options.attemptIds;
    this.outcomes = options.outcomes;
    this.retryable = options.retryable;
  }
}

export class AccountingUnavailableError extends Error {
  readonly code = 'ACCOUNTING_UNAVAILABLE' as const;
  readonly status = 503;
  readonly retryable = true;

  constructor(message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'AccountingUnavailableError';
  }
}

export class BudgetAssertionError extends Error {
  readonly code = 'BUDGET_ASSERTION_FAILED' as const;
  readonly status = 503;
  readonly retryable = true;
  readonly attemptId: string;
  readonly estimate: number;
  readonly effectiveCap: number;
  readonly counterKind: 'exact' | 'proxy';

  constructor(options: {
    attemptId: string;
    estimate: number;
    effectiveCap: number;
    counterKind: 'exact' | 'proxy';
    modelString: string;
  }) {
    super(
      `budget assertion failed: ${options.estimate} ${options.counterKind} tokens > effective cap ${options.effectiveCap} for ${options.modelString}`,
    );
    this.name = 'BudgetAssertionError';
    this.attemptId = options.attemptId;
    this.estimate = options.estimate;
    this.effectiveCap = options.effectiveCap;
    this.counterKind = options.counterKind;
  }
}

export class TeachingCallAbortedError extends Error {
  readonly code = 'ABORTED' as const;
  readonly attemptIds: string[];

  constructor(attemptIds: string[]) {
    super('teaching call aborted by the caller');
    this.name = 'TeachingCallAbortedError';
    this.attemptIds = attemptIds;
  }
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

interface Deps {
  queryable: Queryable;
  now: () => number;
  workerId: string;
  rateCard: RateCard;
  proxyRatioReader: ProxyRatioReader;
  newId: () => string;
  completionRetryDelaysMs: readonly number[];
}

async function resolveDeps(opts: TeachingCallOptions): Promise<Deps> {
  const queryable =
    opts.queryable ??
    ((await getServerPersistenceProvider(process.env.DATABASE_URL ?? ''))
      .pool as unknown as Queryable);
  return {
    queryable,
    now: opts.now ?? Date.now,
    workerId: opts.workerId ?? currentWorkerId(),
    rateCard: opts.rateCard ?? loadRateCard(),
    proxyRatioReader:
      opts.proxyRatioReader ??
      (async (modelString) => (await readCalibration(queryable, modelString))?.proxyRatio ?? null),
    newId: opts.idFactory ?? (() => `tma-${randomUUID()}`),
    completionRetryDelaysMs: opts.completionRetryDelaysMs ?? COMPLETION_RETRY_DELAYS_MS,
  };
}

interface PlannedTarget {
  target: ResolvedTarget;
  /** Set when the target was chosen before any call (e.g. the primary lacks vision). */
  preCallFallbackReason: string | null;
}

function needsVision(params: TeachingCallParams, opts: TeachingCallOptions): boolean {
  if (opts.images && opts.images.length > 0) return true;
  for (const message of params.messages ?? []) {
    if (typeof message.content === 'string') continue;
    for (const part of message.content as ReadonlyArray<{ type?: string }>) {
      if (part.type === 'image' || part.type === 'file') return true;
    }
  }
  return false;
}

/**
 * Primary → Fallback, unless the call carries visuals and the primary cannot
 * see them (AMB-08): then the fallback is chosen deterministically before
 * any call, with `fallback_reason = 'primary_lacks_vision'` on its row.
 */
function planTargets(
  policy: ResolvedSubjectPolicy,
  vision: boolean,
  primaryOnly = false,
): PlannedTarget[] {
  const hasVision = (t: ResolvedTarget) => t.modelInfo.capabilities?.vision === true;
  if (primaryOnly) {
    return !vision || hasVision(policy.primary)
      ? [{ target: policy.primary, preCallFallbackReason: null }]
      : [];
  }
  if (!vision) {
    return [
      { target: policy.primary, preCallFallbackReason: null },
      { target: policy.fallback, preCallFallbackReason: null },
    ];
  }
  const plan: PlannedTarget[] = [];
  if (hasVision(policy.primary)) plan.push({ target: policy.primary, preCallFallbackReason: null });
  if (hasVision(policy.fallback)) {
    plan.push({
      target: policy.fallback,
      preCallFallbackReason: hasVision(policy.primary) ? null : 'primary_lacks_vision',
    });
  }
  return plan;
}

function callerSignalOf(
  ctx: TeachingCallContext,
  opts: TeachingCallOptions,
): AbortSignal | undefined {
  return ctx.signal ?? opts.signal;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Step 1: the started row. One immediate retry, then refuse — no row, no call. */
async function startRow(
  deps: Deps,
  id: string,
  ctx: TeachingCallContext,
  policy: ResolvedSubjectPolicy,
  target: ResolvedTarget,
  attemptIndex: number,
  budget: AttemptBudgetColumns | null,
  fallbackReason: string | null,
  startedAtMs: number,
): Promise<void> {
  const row = {
    id,
    tenantId: ctx.tenantId,
    capability: ctx.capability,
    subjectCode: policy.subjectCode,
    policyVersion: policy.policyVersion,
    stage: ctx.stage,
    providerId: target.providerId,
    modelId: target.modelId,
    modelString: target.modelString,
    thinkingLabel: target.thinkingLabel,
    role: target.role,
    attemptIndex,
    origin: ctx.origin,
    association: ctx.association,
    budget,
    fallbackReason,
    workerId: deps.workerId,
    startedAt: startedAtMs / 1000,
  };
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await insertStartedAttempt(deps.queryable, row);
      return;
    } catch (error) {
      lastError = error;
    }
  }
  log.error(
    JSON.stringify({
      event: 'teaching_model.started_row_failed',
      stage: ctx.stage,
      capability: ctx.capability,
    }),
  );
  throw new AccountingUnavailableError(
    'the ledger started row could not be written; no model call was made',
    lastError,
  );
}

/**
 * Step 2: the completion. Through the caller's transaction hook when given
 * (its failure is the caller's turn failure and propagates); else directly
 * with inline retries, then the in-memory queue.
 */
async function finishRow(
  deps: Deps,
  ctx: TeachingCallContext,
  attemptId: string,
  completion: AttemptCompletionInput,
): Promise<void> {
  if (ctx.completeAttempt) {
    await ctx.completeAttempt(attemptId, completion);
    return;
  }
  const write = async () => {
    const result = await completeAttempt(deps.queryable, attemptId, completion);
    if (result.lateCompletion) {
      log.warn(JSON.stringify({ event: 'teaching_model.late_completion', attemptId }));
    }
  };
  let lastError: unknown;
  for (let attempt = 0; attempt <= deps.completionRetryDelaysMs.length; attempt += 1) {
    try {
      await write();
      return;
    } catch (error) {
      lastError = error;
      const delay = deps.completionRetryDelaysMs[attempt];
      if (delay !== undefined) await sleep(delay);
    }
  }
  log.error(
    JSON.stringify({
      event: 'teaching_model.ledger_completion_deferred',
      attemptId,
      error: lastError instanceof Error ? lastError.name : 'Error',
    }),
  );
  enqueueLedgerCompletion(attemptId, write, { now: deps.now() });
}

interface AttemptOutcomeRecord {
  normalizedBoardText?: string;
  classification: Classification;
  text: string;
  parsed?: unknown;
  usage: AttributedUsage;
  finishReason: FinishReason;
  ttftMs: number | null;
  ttftUnavailableReason: string | null;
  totalMs: number;
  /** Streaming: visible deltas reached the sink before the outcome was known. */
  deltasEmitted: boolean;
  /** The provider's own ids (S8-O2), NULL when it sent none. */
  providerIds: ProviderIds;
  boardMetrics?: ReturnType<WhiteboardStreamMonitor['summary']> & {
    firstEventMs: number | null;
    lastTextMs: number | null;
    abortCause: string | null;
    providerFailureCode: string | null;
    finishReason: FinishReason;
  };
}

interface ProviderIds {
  requestId: string | null;
  responseId: string | null;
}

const NO_PROVIDER_IDS: ProviderIds = { requestId: null, responseId: null };

/**
 * The response headers that carry a provider's request id (S5.5 / S8-O2):
 * Anthropic sends `request-id`; OpenAI and OpenAI-compatible endpoints send
 * `x-request-id`. Any other header is ignored, and a provider that sends
 * neither leaves the column NULL.
 */
const PROVIDER_REQUEST_ID_HEADERS = ['request-id', 'x-request-id'] as const;

/**
 * The AI SDK fills `response.id` with its own `aitxt-…` id when the provider's
 * body names none (`generateText` / `streamText`); that id is ours, not the
 * provider's, so it is never recorded as one.
 */
const SDK_GENERATED_RESPONSE_ID = /^aitxt-/;

function providerIdsOf(
  response: { id?: unknown; headers?: unknown } | null | undefined,
): ProviderIds {
  if (!response || typeof response !== 'object') return NO_PROVIDER_IDS;
  let requestId: string | null = null;
  const headers = response.headers;
  if (headers && typeof headers === 'object') {
    const byName = new Map<string, unknown>();
    for (const [name, value] of Object.entries(headers as Record<string, unknown>)) {
      byName.set(name.toLowerCase(), value);
    }
    for (const name of PROVIDER_REQUEST_ID_HEADERS) {
      const value = byName.get(name);
      if (typeof value === 'string' && value.trim() !== '') {
        requestId = value.trim();
        break;
      }
    }
  }
  const id = response.id;
  const responseId =
    typeof id === 'string' && id.trim() !== '' && !SDK_GENERATED_RESPONSE_ID.test(id)
      ? id.trim()
      : null;
  return { requestId, responseId };
}

/** A failed call's request id, from the provider error's response headers (APICallError). */
function providerIdsOfError(error: unknown): ProviderIds {
  if (!error || typeof error !== 'object') return NO_PROVIDER_IDS;
  const headers = (error as { responseHeaders?: unknown }).responseHeaders;
  return { requestId: providerIdsOf({ headers }).requestId, responseId: null };
}

interface CallPlan {
  attemptId: string;
  hasNext: boolean;
  target: ResolvedTarget;
  params: TeachingCallParams;
  timeoutMs: number;
  callerSignal: AbortSignal | undefined;
  stage: string;
  associationKind: AttemptAssociation['kind'];
}

const ANTHROPIC_EPHEMERAL_CACHE = {
  anthropic: { cacheControl: { type: 'ephemeral' as const } },
};

type ProviderCallParams = Parameters<typeof callLLM>[0];

/**
 * Mark the system prompt for Anthropic ephemeral prompt caching on generation
 * calls (narration-prompt-size-and-cache-plan Wave 2). Uses the same SDK shape
 * as `reviewer-call.ts`; OpenAI, Qwen and non-generation calls are unchanged.
 */
function systemParam(
  system: string | undefined,
  plan: CallPlan,
): { system: string | SystemModelMessage } | Record<string, never> {
  if (system === undefined) return {};
  if (
    plan.target.providerId === 'anthropic' &&
    plan.associationKind === 'generation' &&
    system.length > 0
  ) {
    return {
      system: {
        role: 'system',
        content: system,
        providerOptions: ANTHROPIC_EPHEMERAL_CACHE,
      },
    };
  }
  return { system };
}

function selectedBoardContract(structured: StructuredOutputSpec, target: ResolvedTarget) {
  const contract = structured.boardContract;
  return structured.nativeJson && contract?.supports(target.providerId, target.modelId)
    ? contract
    : undefined;
}

/**
 * Native structured output for an Anthropic target whose call carries a JSON
 * schema (`StructuredOutputSpec.jsonSchema`, ai-reviewer-layer plan §4.2).
 *
 * `structuredOutputMode: 'outputFormat'` makes the SDK send the schema as
 * `output_config.format` instead of a forced `json` tool. Setting
 * `providerOptions` here stops `callLLM` from injecting the thinking options
 * itself, so the policy's own (adaptive thinking + effort) are merged in.
 */
function nativeStructuredOutput(
  params: TeachingCallParams,
  target: ResolvedTarget,
): Record<string, unknown> {
  const structured = params.output && params.output !== 'text' ? params.output : null;
  if (structured?.nativeJson) {
    const contract = selectedBoardContract(structured, target);
    if (contract) return { output: contract.output };
    if (target.providerId === 'openai' || target.modelString === 'qwen:qwen3.7-flash') {
      return { output: Output.json() };
    }
  }
  if (!structured?.jsonSchema || target.providerId !== 'anthropic') return {};
  const thinkingOptions = resolveThinkingProviderOptions(target.model, target.thinking) ?? {};
  const anthropic = (thinkingOptions as { anthropic?: Record<string, JSONValue | undefined> })
    .anthropic;
  return {
    output: Output.object({ schema: jsonSchema(structured.jsonSchema as never) }),
    providerOptions: {
      ...thinkingOptions,
      anthropic: { ...(anthropic ?? {}), structuredOutputMode: 'outputFormat' },
    },
  };
}

/**
 * The exact provider request: the policy's model, the caller's prompt or
 * messages, the registry's output window, NO SDK retries (the fallback is the
 * retry), and the combined abort signal. The AI SDK's `Prompt` is a union
 * (`prompt` XOR `messages`), hence the two explicit branches.
 */
function providerParams(plan: CallPlan, abortSignal: AbortSignal): ProviderCallParams {
  const { params, target } = plan;
  // The evaluation prices Standard processing. Do not inherit an OpenAI
  // project's automatic service tier for the isolated run.
  const standardEvaluationTier =
    target.providerId === 'openai' && evaluationSpendGuardRequired()
      ? {
          providerOptions: {
            openai: {
              ...resolveThinkingProviderOptions(target.model, target.thinking)?.openai,
              serviceTier: 'default',
            },
          },
        }
      : {};
  const settings = {
    model: target.model,
    ...systemParam(params.system, plan),
    maxOutputTokens: params.maxOutputTokens ?? target.modelInfo.outputWindow,
    maxRetries: 0,
    abortSignal,
    ...nativeStructuredOutput(params, target),
    ...standardEvaluationTier,
  };
  return params.messages
    ? { ...settings, messages: params.messages }
    : { ...settings, prompt: params.prompt ?? '' };
}

function judgeOutput(
  { params, target }: CallPlan,
  text: string,
  finishReason: FinishReason,
): {
  classification: Classification;
  parsed?: unknown;
  normalizedBoardText?: string;
} {
  const structured = params.output && params.output !== 'text' ? params.output : null;
  if (structured) {
    const check = checkStructuredOutput(text, structured.validate);
    const classification = classifyResult({
      text,
      finishReason,
      renderable: true,
      structuredValid: check.ok,
      structuredError: check.ok ? null : check.error,
    });
    if (!check.ok) return { classification };
    const contract = selectedBoardContract(structured, target);
    if (!contract) return { classification, parsed: check.parsed };
    // Normalize optional fields for both streamed and buffered responses.
    // Preserve the raw response separately for rejection diagnostics.
    const parsed = contract.normalize(check.parsed);
    return {
      classification,
      parsed,
      normalizedBoardText: parsed !== check.parsed ? JSON.stringify(parsed) : undefined,
    };
  }
  return {
    classification: classifyResult({
      text,
      finishReason,
      renderable: isRenderableText(text),
      structuredValid: null,
    }),
  };
}

function usageFrom(rawUsage: unknown, target: ResolvedTarget, rateCard: RateCard): AttributedUsage {
  const normalized = rawUsage ? normalizeUsage(rawUsage as never) : null;
  return attributeUsage(normalized, target.providerId, target.modelString, rateCard);
}

/** One non-streaming provider call, classified. Never throws for provider failures. */
async function runCall(plan: CallPlan, deps: Deps): Promise<AttemptOutcomeRecord> {
  const startedAt = deps.now();
  const timeoutSignal = AbortSignal.timeout(plan.timeoutMs);
  const abortSignal = plan.callerSignal
    ? AbortSignal.any([plan.callerSignal, timeoutSignal])
    : timeoutSignal;
  const context = () => ({
    timedOut: timeoutSignal.aborted,
    callerAborted: plan.callerSignal?.aborted === true,
  });
  try {
    const result = await callLLM(
      providerParams(plan, abortSignal),
      plan.stage,
      undefined,
      plan.target.thinking,
    );
    const text = typeof result.text === 'string' ? result.text : '';
    const finishReason = result.finishReason as FinishReason;
    const usage = usageFrom(result.totalUsage ?? result.usage, plan.target, deps.rateCard);
    return {
      ...judgeOutput(plan, text, finishReason),
      text,
      usage,
      finishReason,
      ttftMs: null,
      ttftUnavailableReason: 'non_streaming',
      totalMs: deps.now() - startedAt,
      deltasEmitted: false,
      providerIds: providerIdsOf(result.response),
    };
  } catch (error) {
    // A buffered structured response may fail inside the SDK before callLLM
    // returns. Apply the same JSON checks as streaming, without logging its text.
    const output = plan.params.output;
    if (
      !abortSignal.aborted &&
      plan.stage === 'scene-actions' &&
      output &&
      output !== 'text' &&
      selectedBoardContract(output, plan.target) &&
      NoObjectGeneratedError.isInstance(error) &&
      (error.finishReason === 'stop' || error.finishReason === 'length') &&
      error.text?.trim()
    ) {
      const judged = judgeOutput(plan, error.text, error.finishReason);
      if (judged.classification.outcome === 'unusable_output')
        judged.classification.errorMessage = 'Invalid whiteboard JSON';
      return {
        ...judged,
        text: error.text,
        usage: usageFrom(error.usage, plan.target, deps.rateCard),
        finishReason: error.finishReason,
        ttftMs: null,
        ttftUnavailableReason: 'non_streaming',
        totalMs: deps.now() - startedAt,
        deltasEmitted: false,
        providerIds: providerIdsOf(error.response),
      };
    }
    return {
      classification: classifyError(error, context()),
      text: '',
      usage: attributeUsage(null, plan.target.providerId, plan.target.modelString, deps.rateCard),
      finishReason: 'error',
      ttftMs: null,
      ttftUnavailableReason: 'failed_before_response',
      totalMs: deps.now() - startedAt,
      deltasEmitted: false,
      providerIds: providerIdsOfError(error),
    };
  }
}

// stream.response can reject before finish-step. Observe the provider's
// headers and response.created metadata as soon as the adapter exposes them.
// The wrapper and id holder belong to one attempt, even for concurrent scenes.
function observeBoardIds(model: ResolvedTarget['model'], ids: ProviderIds) {
  if (typeof model === 'string' || model.specificationVersion !== 'v3') return model;
  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: 'v3',
      async wrapStream({ doStream }) {
        const result = await doStream();
        ids.requestId = providerIdsOf(result.response).requestId;
        return {
          ...result,
          stream: result.stream.pipeThrough(
            new TransformStream({
              transform(part, controller) {
                if (part.type === 'response-metadata')
                  ids.responseId ??= providerIdsOf(part).responseId;
                controller.enqueue(part);
              },
            }),
          ),
        };
      },
    },
  });
}

interface StreamPartShape {
  type: string;
  usage?: unknown;
  totalUsage?: unknown;
  response?: { id?: unknown; headers?: unknown };
  text?: string;
  error?: unknown;
  finishReason?: FinishReason;
}

interface StreamResultShape {
  fullStream: AsyncIterable<unknown>;
  totalUsage?: PromiseLike<unknown>;
  usage?: PromiseLike<unknown>;
  finishReason?: PromiseLike<unknown>;
  /** The final step's response metadata (`id`, `headers`), settled with `totalUsage`. */
  response?: PromiseLike<unknown>;
}

// Some adapters neither reject a pending next() nor finish the SDK's
// deferred metadata on abort. Keep each wait under this attempt's signal.
async function boardRead<T>(signal: AbortSignal, read: () => PromiseLike<T> | T) {
  signal.throwIfAborted();
  const pending = Promise.withResolvers<T>();
  const abort = () => pending.reject(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  try {
    Promise.resolve(read()).then(pending.resolve, pending.reject);
  } catch (error) {
    pending.reject(error);
  }
  try {
    return await pending.promise;
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

async function* boardParts(source: AsyncIterable<unknown>, signal: AbortSignal) {
  const iterator = source[Symbol.asyncIterator]();
  let closed = false;
  try {
    while (true) {
      const part = await boardRead(signal, () => iterator.next());
      if (part.done) {
        closed = true;
        return;
      }
      yield part.value;
    }
  } finally {
    // An async iterator can queue return() behind the very read that stalled.
    if (!closed)
      void Promise.resolve()
        .then(() => iterator.return?.())
        .catch(() => {});
  }
}

async function boardMetadata(
  stream: StreamResultShape,
  signal: AbortSignal,
  interrupted: boolean,
  field: 'totalUsage' | 'response' | 'finishReason',
) {
  try {
    if (interrupted || signal.aborted) {
      // Never trigger lazy SDK getters after a broken stream. Adapters with
      // already-settled data properties can still contribute usage and IDs.
      const eager: unknown =
        Object.getOwnPropertyDescriptor(stream, field)?.value ??
        (field === 'totalUsage'
          ? Object.getOwnPropertyDescriptor(stream, 'usage')?.value
          : undefined);
      return await Promise.race([eager, undefined]);
    }
    return await boardRead(signal, () =>
      field === 'totalUsage' ? (stream.totalUsage ?? stream.usage) : stream[field],
    );
  } catch {
    return undefined;
  }
}

/**
 * One streaming provider call. Visible text deltas go to `onDelta` as they
 * arrive; TTFT is the first NON-EMPTY visible text delta (reasoning deltas
 * excluded). Without a sink, buffer the board privately until a clean finish.
 */
async function runStream(
  plan: CallPlan,
  deps: Deps,
  onDelta?: (text: string) => void,
): Promise<AttemptOutcomeRecord> {
  const startedAt = deps.now();
  const timeoutSignal = AbortSignal.timeout(plan.timeoutMs);
  const board = !onDelta;
  let monitor = board ? new WhiteboardStreamMonitor() : undefined;
  let providerFailureCode: string | null = null;
  const earlyIds = { ...NO_PROVIDER_IDS };
  // Keep the hard ceiling even when text keeps arriving. A single eligible
  // route (e.g. a vision request) retains its entire window.
  const idle = board && plan.hasNext ? new AbortController() : undefined;
  const signals = [timeoutSignal];
  if (plan.callerSignal) signals.push(plan.callerSignal);
  if (idle) signals.push(idle.signal);
  const abortSignal = AbortSignal.any(signals);
  let drainingError = false;
  const context = () => ({
    timedOut: !drainingError && (timeoutSignal.aborted || idle?.signal.aborted === true),
    callerAborted: plan.callerSignal?.aborted === true,
  });

  let text = '';
  let ttftMs: number | null = null;
  let deltasEmitted = false;
  let streamError: unknown;
  let sawError = false;
  let finishReason: FinishReason;
  let stream: StreamResultShape | undefined;
  let rawUsage: unknown;
  let firstEventMs: number | null = null;
  let lastTextMs: number | null = null;
  const idleTimer = idle ? setTimeout(() => idle.abort(), BOARD_TEXT_IDLE_MS) : undefined;

  try {
    const params = providerParams(plan, abortSignal) as Parameters<typeof streamLLM>[0];
    stream = streamLLM(
      board
        ? {
            ...params,
            model: observeBoardIds(plan.target.model, earlyIds),
            // Preserve the selected wire schema. Parsing a partial board on every token
            // would delay deltas and repeatedly parse the growing document.
            output: {
              ...(params.output ?? Output.json()),
              parsePartialOutput: Output.text().parsePartialOutput,
            },
            // The error part below is classified without printing provider payloads.
            onError: () => {},
          }
        : params,
      plan.stage,
      plan.target.thinking,
    ) as unknown as StreamResultShape;
    const parts = board ? boardParts(stream.fullStream, abortSignal) : stream.fullStream;
    for await (const raw of parts) {
      const part = raw as StreamPartShape;
      if (board && part.type === 'start-step') firstEventMs ??= deps.now() - startedAt;
      if (board && part.type === 'finish-step') {
        const ids = providerIdsOf(part.response);
        earlyIds.requestId ??= ids.requestId;
        earlyIds.responseId ??= ids.responseId;
        rawUsage = part.usage ?? rawUsage;
        // A single-step board refusal is final. A step-level stop is not.
        if (part.finishReason === 'content-filter') {
          finishReason = part.finishReason;
          break;
        }
      }
      // OpenAI may yield an error before flushing its usage and response IDs.
      // Drain only accounting events under the original deadline. Extra deltas
      // neither enter the buffer nor extend the idle timer.
      if (drainingError && part.type !== 'finish') continue;
      if (part.type === 'text-delta') {
        const delta = part.text ?? '';
        if (delta.length === 0) continue;
        // Keep whitespace in the raw response and diagnostics, but it is
        // not progress toward a complete board.
        if (idleTimer && /\S/.test(delta)) idleTimer.refresh();
        if (monitor) {
          lastTextMs = deps.now() - startedAt;
          try {
            monitor.observe(delta, lastTextMs);
          } catch {
            monitor = undefined;
            log.warn('Whiteboard observation unavailable', { attemptId: plan.attemptId });
          }
        }
        if (!deltasEmitted) {
          deltasEmitted = true;
          ttftMs = lastTextMs ?? deps.now() - startedAt;
        }
        text += delta;
        onDelta?.(delta);
      } else if (part.type === 'error') {
        sawError = true;
        streamError = part.error;
        drainingError = board && !abortSignal.aborted;
        // The Responses adapter puts late failures under response.error.
        // Observe only the code, leaving classification and fallback untouched.
        if (monitor && part.error && typeof part.error === 'object') {
          const event = part.error as { type?: string; response?: { error?: { code?: unknown } } };
          const code = event.type === 'response.failed' && event.response?.error?.code;
          if (typeof code === 'string' && /^[a-z0-9_]{1,64}$/i.test(code))
            providerFailureCode = code;
        }
      } else if (part.type === 'abort') {
        sawError = true;
        streamError =
          streamError ?? Object.assign(new Error('stream aborted'), { name: 'AbortError' });
      } else if (part.type === 'finish') {
        finishReason = part.finishReason;
        if (board) rawUsage = part.totalUsage ?? rawUsage;
      }
      if (
        board &&
        (part.type === 'abort' ||
          finishReason === 'content-filter' ||
          (drainingError && part.type === 'finish'))
      )
        break;
    }
  } catch (error) {
    sawError = true;
    if (!drainingError) streamError = error;
  } finally {
    clearTimeout(idleTimer);
  }

  if (board && stream) {
    const interrupted = sawError || finishReason === 'content-filter';
    const [usage, response, reason] = await Promise.all([
      boardMetadata(stream, abortSignal, interrupted, 'totalUsage'),
      boardMetadata(stream, abortSignal, interrupted, 'response'),
      finishReason === undefined
        ? boardMetadata(stream, abortSignal, interrupted, 'finishReason')
        : undefined,
    ]);
    rawUsage = usage ?? rawUsage;
    const ids = providerIdsOf(response as StreamPartShape['response']);
    earlyIds.requestId = ids.requestId ?? earlyIds.requestId;
    earlyIds.responseId = ids.responseId ?? earlyIds.responseId;
    finishReason ??= reason as FinishReason;
  }
  const totalMs = deps.now() - startedAt;
  const abortCause = !abortSignal.aborted
    ? null
    : plan.callerSignal?.aborted
      ? 'caller'
      : idle?.signal.aborted
        ? 'text_idle'
        : 'deadline';
  if (
    board &&
    abortSignal.aborted &&
    (abortCause === 'caller' || (!drainingError && finishReason !== 'content-filter'))
  ) {
    sawError = true;
    streamError = abortSignal.reason;
    log.warn(
      JSON.stringify({
        event: 'whiteboard.writer.stream_aborted',
        attemptId: plan.attemptId,
        cause: abortCause,
        firstEventMs,
        ttftMs,
        lastTextMs,
        totalMs,
      }),
    );
  }
  let providerIds: ProviderIds = sawError ? providerIdsOfError(streamError) : NO_PROVIDER_IDS;
  if (stream && !board) {
    try {
      rawUsage = await (stream.totalUsage ?? stream.usage);
    } catch {
      rawUsage = undefined;
    }
    // The SDK creates a new promise on each getter access. Read it only
    // once, inside the catch, including when the first step was aborted.
    try {
      const response = (await stream.response) as { id?: unknown; headers?: unknown } | undefined;
      if (response) {
        const fromResponse = providerIdsOf(response);
        providerIds = {
          requestId: fromResponse.requestId ?? providerIds.requestId,
          responseId: fromResponse.responseId,
        };
      }
    } catch {
      /* no finished step: the error's headers (if any) stand */
    }
    if (finishReason === undefined) {
      try {
        finishReason = (await stream.finishReason) as FinishReason;
      } catch {
        /* unavailable */
      }
    }
  }
  const usage = usageFrom(rawUsage, plan.target, deps.rateCard);
  const ttftUnavailableReason = deltasEmitted ? null : 'no_visible_delta';

  providerIds = {
    requestId: providerIds.requestId ?? earlyIds.requestId,
    responseId: providerIds.responseId ?? earlyIds.responseId,
  };
  let boardMetrics: AttemptOutcomeRecord['boardMetrics'];
  if (monitor) {
    try {
      boardMetrics = {
        ...monitor.summary(text, totalMs),
        firstEventMs,
        lastTextMs,
        abortCause,
        finishReason,
        providerFailureCode,
      };
    } catch {
      log.warn('Whiteboard stream summary unavailable', { attemptId: plan.attemptId });
    }
  }

  // The adapter may announce response.failed before confirming a refusal.
  // Keep the error's accounting evidence without making a refusal retryable.
  const refused = board && finishReason === 'content-filter' && !plan.callerSignal?.aborted;
  // A dropped connection can leave syntactically valid JSON in the buffer.
  // Only a normal stop may be committed. Preserve the existing refusal path.
  const incomplete =
    board && !sawError && finishReason !== 'stop' && finishReason !== 'content-filter';
  if (incomplete) {
    sawError = true;
    streamError = new Error('Incomplete whiteboard response stream');
  }
  if (sawError && !refused) {
    return {
      classification:
        incomplete &&
        plan.params.output &&
        plan.params.output !== 'text' &&
        plan.params.output.boardContract
          ? {
              outcome: 'unusable_output',
              fallbackEligible: false,
              errorCode: 'truncated',
              errorStatus: null,
              errorMessage: 'Incomplete whiteboard response stream',
            }
          : classifyError(streamError, context()),
      text,
      usage,
      finishReason: 'error',
      ttftMs,
      ttftUnavailableReason,
      totalMs,
      deltasEmitted,
      providerIds,
      boardMetrics,
    };
  }
  return {
    ...(refused
      ? {
          classification: classifyResult({
            text,
            finishReason,
            renderable: false,
            structuredValid: null,
          }),
        }
      : judgeOutput(plan, text, finishReason)),
    text,
    usage,
    finishReason,
    ttftMs,
    ttftUnavailableReason,
    totalMs,
    deltasEmitted,
    providerIds,
    boardMetrics,
  };
}

/**
 * Budget assertion for conversational calls: the target's counter over the
 * FINAL messages. Returns the columns for the started row and whether the
 * request must be refused.
 */
async function assertBudget(
  deps: Deps,
  ctx: TeachingCallContext,
  target: ResolvedTarget,
  params: TeachingCallParams,
): Promise<{ columns: AttemptBudgetColumns; exactCount: number; overCap: boolean } | null> {
  if (!CONVERSATIONAL.has(ctx.capability)) return null;
  const messages = budgetMessagesOf(params);
  const exactCount = countExactTokens(messages);
  const proxyRatio =
    target.counterKind === 'proxy'
      ? await resolveProxyRatio(target.modelString, deps.proxyRatioReader)
      : undefined;
  const estimate = countTokens(messages, target.counterKind, target.modelString, { proxyRatio });
  const cap = effectiveCap(target.counterKind);
  return {
    columns: { estimateTokens: estimate, counterKind: target.counterKind, effectiveCap: cap },
    exactCount,
    overCap: estimate > cap,
  };
}

/** Post-call verification (plan §8.7): breach → loud log + proxy ratio tightening. */
async function verifyBudget(
  deps: Deps,
  ctx: TeachingCallContext,
  target: ResolvedTarget,
  attemptId: string,
  budget: { exactCount: number } | null,
  usage: AttributedUsage,
): Promise<boolean | null> {
  if (!budget) return null;
  const reported = usage.classes.inputTokensTotal;
  if (reported === null) return null;
  const breach = reported > HARD_CAP;
  if (!breach) return false;
  log.error(
    JSON.stringify({
      event: 'teaching_model.budget_breach',
      attemptId,
      stage: ctx.stage,
      modelString: target.modelString,
      reported,
      hardCap: HARD_CAP,
    }),
  );
  if (target.counterKind === 'proxy' && budget.exactCount > 0) {
    const ratio = (reported / budget.exactCount) * 1.05;
    try {
      await raiseCalibrationRatio(deps.queryable, target.modelString, {
        ratio,
        now: deps.now() / 1000,
      });
    } catch (error) {
      log.error('proxy ratio tightening failed:', error instanceof Error ? error.name : 'Error');
    }
  }
  return true;
}

function completionOf(
  record: AttemptOutcomeRecord,
  options: {
    fallbackTriggered: boolean;
    fallbackReason: string | null;
    primaryFailureMs: number | null;
    budgetBreach: boolean | null;
    completedAtMs: number;
  },
): AttemptCompletionInput {
  const c = record.classification;
  return {
    outcome: c.outcome,
    fallbackTriggered: options.fallbackTriggered,
    fallbackReason: options.fallbackReason,
    error:
      c.outcome === 'succeeded'
        ? null
        : { code: c.errorCode, status: c.errorStatus, message: c.errorMessage },
    usage: record.usage.classes,
    cost: record.usage.cost,
    budgetBreach: options.budgetBreach,
    ttftMs: record.ttftMs,
    ttftUnavailableReason: record.ttftUnavailableReason,
    totalMs: record.totalMs,
    primaryFailureMs: options.primaryFailureMs,
    completedAt: options.completedAtMs / 1000,
    providerRequestId: record.providerIds.requestId,
    providerResponseId: record.providerIds.responseId,
  };
}

type AttemptRunner = (plan: CallPlan) => Promise<AttemptOutcomeRecord>;

/**
 * The Primary → Fallback loop shared by both entry points. `run` performs one
 * provider call; `onRestart` is invoked when a streaming attempt failed after
 * visible deltas and another attempt follows.
 */
async function execute(
  policy: ResolvedSubjectPolicy,
  ctx: TeachingCallContext,
  params: TeachingCallParams,
  opts: TeachingCallOptions,
  deps: Deps,
  run: AttemptRunner,
  onRestart?: () => void,
): Promise<TeachingCallResult> {
  const writer =
    ctx.association.kind === 'generation' &&
    ctx.stage === 'scene-actions' &&
    !!(params.output && params.output !== 'text' && params.output.boardContract);
  if (writer && (policy.primary.providerId !== 'openai' || !/^gpt-/i.test(policy.primary.modelId)))
    throw new WriterLimit('WB_WRITER_UNAVAILABLE');
  const plan = planTargets(policy, needsVision(params, opts), writer || opts.primaryOnly === true);
  if (writer && !plan.length) throw new WriterLimit('WB_WRITER_IMAGE');
  if (plan.length === 0) {
    throw new TeachingModelUnavailableError(
      `subject ${policy.subjectCode}: no route in the policy can see the call's source visuals`,
      { attemptIds: [], outcomes: [], retryable: false },
    );
  }
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const callerSignal = callerSignalOf(ctx, opts);
  const attemptIds: string[] = [];
  const outcomes: TeachingCallOutcome[] = [];
  const firstStartedAt = deps.now();
  let primaryFailureMs: number | null = null;

  for (let index = 0; index < plan.length; index += 1) {
    const { target, preCallFallbackReason } = plan[index]!;
    const hasNext = index < plan.length - 1;
    const attemptIndex = index + 1;
    const startedAtMs = deps.now();

    // Budget assertion first (conversational only): a refused request still
    // proves the attempt happened, so it gets a started row and a completion.
    const budget = await assertBudget(deps, ctx, target, params);
    const requestTimeout =
      hasNext && opts.primaryTimeoutMs !== undefined
        ? Math.min(timeoutMs, opts.primaryTimeoutMs)
        : timeoutMs;
    const window = await reserveBoardWork({ kind: 'model', timeoutMs: requestTimeout });
    if (writer) {
      if (callerSignal?.aborted) throw new TeachingCallAbortedError(attemptIds);
      await beginWriterDispatch();
    }
    const attemptId = deps.newId();
    const scope =
      ctx.association.kind === 'generation'
        ? { tenantId: ctx.tenantId, attemptId: ctx.association.generationAttemptId }
        : undefined;
    const evaluation = evaluationSpendGuardRequired();
    const minimumMicros = evaluation ? evaluationModelRequestMicros(target, params) : 0;
    const dispatch = await reserveEvaluationDispatch(
      scope,
      attemptId,
      minimumMicros === null ? undefined : ['model', target.providerId, target.modelString],
      minimumMicros ?? 0,
    );
    await startRow(
      deps,
      attemptId,
      ctx,
      policy,
      target,
      attemptIndex,
      budget?.columns ?? null,
      preCallFallbackReason,
      startedAtMs,
    );
    attemptIds.push(attemptId);

    if (budget?.overCap) {
      const now = deps.now();
      await finishRow(deps, ctx, attemptId, {
        outcome: 'budget_assertion_failed',
        fallbackTriggered: false,
        fallbackReason: preCallFallbackReason,
        error: {
          code: 'budget_assertion_failed',
          status: null,
          message: `${budget.columns.estimateTokens} ${budget.columns.counterKind} tokens > cap ${budget.columns.effectiveCap}`,
        },
        usage: { ...USAGE_MISSING },
        cost: {
          rateCardVersion: null,
          costUsd: null,
          costBasis: null,
          costUnavailableReason: 'usage_missing',
        },
        budgetBreach: null,
        ttftMs: null,
        ttftUnavailableReason: 'not_called',
        totalMs: now - startedAtMs,
        primaryFailureMs,
        completedAt: now / 1000,
      });
      throw new BudgetAssertionError({
        attemptId,
        estimate: budget.columns.estimateTokens,
        effectiveCap: budget.columns.effectiveCap,
        counterKind: budget.columns.counterKind,
        modelString: target.modelString,
      });
    }

    try {
      if (window) await window.confirm();
      if (writer) checkWriterDispatch();
    } catch (error) {
      const now = deps.now();
      await finishRow(deps, ctx, attemptId, {
        outcome: 'aborted',
        fallbackTriggered: false,
        fallbackReason: preCallFallbackReason,
        error: { code: 'aborted', status: null, message: 'Generation stopped before dispatch' },
        usage: { ...USAGE_MISSING },
        cost: {
          rateCardVersion: null,
          costUsd: null,
          costBasis: null,
          costUnavailableReason: 'usage_missing',
        },
        budgetBreach: null,
        ttftMs: null,
        ttftUnavailableReason: 'not_called',
        totalMs: now - startedAtMs,
        primaryFailureMs,
        completedAt: now / 1000,
      });
      throw error;
    }
    const record = await withBoardModel(window, () =>
      withReservedEvaluationModel(dispatch, () =>
        run({
          attemptId,
          hasNext,
          target,
          params,
          timeoutMs: requestTimeout,
          callerSignal,
          stage: ctx.stage,
          associationKind: ctx.association.kind,
        }),
      ),
    );
    await assertEvaluationSpendNotStopped();
    const succeeded = record.classification.outcome === 'succeeded';
    const refusalFallsBack =
      opts.fallbackOnRefusal === true && record.classification.outcome === 'safety_refused';
    const willFallBack =
      !succeeded && (record.classification.fallbackEligible || refusalFallsBack) && hasNext;
    const budgetBreach = await verifyBudget(deps, ctx, target, attemptId, budget, record.usage);
    const completedAtMs = deps.now();

    await finishRow(
      deps,
      ctx,
      attemptId,
      completionOf(record, {
        fallbackTriggered: willFallBack,
        fallbackReason: willFallBack ? record.classification.outcome : preCallFallbackReason,
        primaryFailureMs: target.role === 'fallback' ? primaryFailureMs : null,
        budgetBreach,
        completedAtMs,
      }),
    );
    // Separate from accounting and replay. Start the best-effort write without
    // delaying a fallback. No successful body is stored on the normal path.
    const observation =
      record.boardMetrics &&
      saveStreamDiagnostic(
        deps.queryable,
        attemptId,
        completedAtMs / 1000,
        record.boardMetrics,
        succeeded ? undefined : record.text,
      );
    outcomes.push({
      role: target.role,
      outcome: record.classification.outcome,
      ...(writer && record.classification.errorStatus === 413 ? { requestTooLarge: true } : {}),
      ...(writer && record.classification.errorCode === 'truncated' ? { interrupted: true } : {}),
      modelString: target.modelString,
    });

    if (succeeded) {
      return {
        // Keep the raw stream for diagnostics. The writer consumes the normalized object.
        text: record.normalizedBoardText ?? record.text,
        ...(observation
          ? {
              captureBoardRejection: async () => {
                await observation;
                await saveWriterRejection(deps.queryable, attemptId, record.text);
              },
            }
          : {}),
        ...(record.parsed !== undefined ? { parsed: record.parsed } : {}),
        servedBy: target.role,
        attemptIds,
        outcomes,
        usage: record.usage.classes.usageAvailable ? record.usage : null,
        timings: {
          startedAt: firstStartedAt,
          ttftMs: record.ttftMs,
          totalMs: completedAtMs - firstStartedAt,
          primaryFailureMs,
        },
      };
    }

    log.warn(
      JSON.stringify({
        event: 'teaching_model.attempt_failed',
        attemptId,
        stage: ctx.stage,
        role: target.role,
        modelString: target.modelString,
        outcome: record.classification.outcome,
        errorCode: record.classification.errorCode,
        errorStatus: record.classification.errorStatus,
        fallback: willFallBack,
      }),
    );

    // Repeat only a known transport failure or a visibly incomplete answer.
    // Another primary attempt gets its own ledger row, never a fallback role.
    if (writer && !callerSignal?.aborted) {
      if (repeatableWriterFailure(record.classification) && (await reserveWriterRetry())) {
        outcomes.at(-1)!.retriedTransport = true;
        plan.push({ target, preCallFallbackReason: null });
        continue;
      }
    }
    if (willFallBack) {
      primaryFailureMs = completedAtMs - startedAtMs;
      if (record.deltasEmitted) onRestart?.();
      continue;
    }
    if (record.classification.outcome === 'aborted') throw new TeachingCallAbortedError(attemptIds);
    break;
  }

  const last = outcomes[outcomes.length - 1]!;
  // A safety refusal or our own bad request is not "try again later".
  const retryable = last.outcome !== 'safety_refused' && last.outcome !== 'request_rejected';
  throw new TeachingModelUnavailableError(
    `subject ${policy.subjectCode} (${ctx.stage}): ${outcomes.map((o) => `${o.role}=${o.outcome}`).join(', ')}`,
    { attemptIds, outcomes, retryable },
  );
}

// ---------------------------------------------------------------------------
// Public entry points (contracts §7)
// ---------------------------------------------------------------------------

export async function executeTeachingCall(
  policy: ResolvedSubjectPolicy,
  ctx: TeachingCallContext,
  params: TeachingCallParams,
  opts: TeachingCallOptions = {},
): Promise<TeachingCallResult> {
  const deps = await resolveDeps(opts);
  return execute(policy, ctx, params, opts, deps, (plan) =>
    plan.associationKind === 'generation' &&
    plan.stage === 'scene-actions' &&
    plan.target.providerId === 'openai' &&
    params.output &&
    params.output !== 'text' &&
    params.output.nativeJson
      ? runStream(plan, deps)
      : runCall(plan, deps),
  );
}

export async function executeTeachingStream(
  policy: ResolvedSubjectPolicy,
  ctx: TeachingCallContext,
  params: TeachingCallParams,
  sink: TeachingStreamSink,
  opts: TeachingCallOptions = {},
): Promise<TeachingCallResult> {
  const deps = await resolveDeps(opts);
  const result = await execute(
    policy,
    ctx,
    params,
    opts,
    deps,
    (plan) => runStream(plan, deps, (delta) => sink.onDelta(delta)),
    () => sink.onRestart(),
  );
  await sink.onFinish(result);
  return result;
}
