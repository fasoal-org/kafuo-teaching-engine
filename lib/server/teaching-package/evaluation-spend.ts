import { AsyncLocalStorage } from 'node:async_hooks';

import {
  nodePostgresTransaction,
  type ConnectableQueryable,
} from '@openmaic/storage/server/reference';
import type { Queryable } from '@openmaic/storage/document/pg';
import { isLesson214EvaluationLane } from './evaluation-admission';

type AttemptScope = { tenantId: string; attemptId: string };
export type EvaluationSpendRoute =
  | readonly ['model', provider: string, model: string]
  | readonly ['tts', provider: string, model: string, voice: string];

/** Operator-verified worst-case USD micros for one request on each exact route. */
export interface EvalSpendPin {
  evaluationId: string;
  limitMicros: number;
  requestBoundsMicros: Record<string, number>;
}

type StopReason = 'bound_unavailable' | 'limit_exceeded';
type SpendFailure = StopReason | 'scope_invalid' | 'storage_unavailable' | 'claim_replayed';

export class EvaluationSpendError extends Error {
  readonly code = 'EVALUATION_SPEND_REFUSED';

  constructor(
    readonly reason: SpendFailure,
    cause?: unknown,
  ) {
    super(`Evaluation dispatch refused (${reason})`, { cause });
    this.name = 'EvaluationSpendError';
  }
}

interface SpendState extends EvalSpendPin {
  reservedMicros: number;
  claims: Record<string, number>;
  stopped: StopReason | null;
}

interface SpendContext {
  pool: ConnectableQueryable;
  scope: AttemptScope;
  evaluationId: string;
  localFailure?: EvaluationSpendError;
}

interface ModelPermit {
  context: SpendContext;
  provider: string;
  used: boolean;
}

export interface EvaluationDispatchPermit {
  readonly context: SpendContext;
  readonly route: EvaluationSpendRoute;
  used: boolean;
}

// Next can evaluate the worker and route modules in separate bundles in the same process.
const globals = globalThis as typeof globalThis & {
  __openmaicEvaluationSpend?: AsyncLocalStorage<SpendContext>;
  __openmaicEvaluationModelPermit?: AsyncLocalStorage<ModelPermit>;
};
const spendContext = (globals.__openmaicEvaluationSpend ??= new AsyncLocalStorage());
const modelPermit = (globals.__openmaicEvaluationModelPermit ??= new AsyncLocalStorage());

const positiveMicros = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

function validRouteKey(key: string): boolean {
  try {
    const route: unknown = JSON.parse(key);
    return (
      Array.isArray(route) &&
      route.every((value) => typeof value === 'string' && value.length > 0) &&
      ((route[0] === 'model' && route.length === 3) ||
        (route[0] === 'tts' && route.length === 4)) &&
      JSON.stringify(route) === key
    );
  } catch {
    return false;
  }
}

function validPin<T extends Partial<EvalSpendPin>>(pin: T): pin is T & EvalSpendPin {
  const bounds = pin.requestBoundsMicros;
  return (
    typeof pin.evaluationId === 'string' &&
    pin.evaluationId.trim().length > 0 &&
    positiveMicros(pin.limitMicros) &&
    bounds !== null &&
    typeof bounds === 'object' &&
    !Array.isArray(bounds) &&
    Object.entries(bounds).every(([key, micros]) => validRouteKey(key) && positiveMicros(micros))
  );
}

export function createEvaluationSpendState(pin: EvalSpendPin): SpendState {
  if (!validPin(pin)) throw new EvaluationSpendError('scope_invalid');
  return { ...pin, reservedMicros: 0, claims: {}, stopped: null };
}

function readState(value: unknown): SpendState {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new EvaluationSpendError('scope_invalid');
  }
  const state = value as Partial<SpendState>;
  if (
    !validPin(state) ||
    typeof state.reservedMicros !== 'number' ||
    !Number.isSafeInteger(state.reservedMicros) ||
    state.reservedMicros < 0 ||
    state.reservedMicros > state.limitMicros ||
    !state.claims ||
    typeof state.claims !== 'object' ||
    Array.isArray(state.claims) ||
    (state.stopped !== null &&
      state.stopped !== 'bound_unavailable' &&
      state.stopped !== 'limit_exceeded')
  ) {
    throw new EvaluationSpendError('scope_invalid');
  }
  let total = 0;
  for (const micros of Object.values(state.claims)) {
    if (!positiveMicros(micros)) throw new EvaluationSpendError('scope_invalid');
    total += micros;
  }
  if (total !== state.reservedMicros) throw new EvaluationSpendError('scope_invalid');
  return state as SpendState;
}

async function readAttemptSpend(
  queryable: Queryable,
  scope: AttemptScope,
  lock = false,
): Promise<SpendState | null> {
  const { rows } = await queryable.query<{ has_spend: boolean; spend: unknown }>(
    `SELECT input_snapshot ? 'evaluationSpend' AS has_spend,
            input_snapshot -> 'evaluationSpend' AS spend
       FROM teaching_package_generation_attempts
      WHERE id = $1 AND tenant_id = $2${lock ? ' FOR UPDATE' : ''}`,
    [scope.attemptId, scope.tenantId],
  );
  if (!rows[0]) throw new EvaluationSpendError('scope_invalid');
  return rows[0].has_spend ? readState(rows[0].spend) : null;
}

function sameAttempt(left: AttemptScope, right: AttemptScope): boolean {
  return left.attemptId === right.attemptId && left.tenantId === right.tenantId;
}

export async function withEvaluationSpendAttempt<T>(
  pool: ConnectableQueryable,
  scope: AttemptScope,
  run: () => Promise<T>,
  options?: { requireMarker?: boolean },
): Promise<T> {
  const existing = spendContext.getStore();
  if (existing) {
    if (!sameAttempt(existing.scope, scope)) throw new EvaluationSpendError('scope_invalid');
    return run();
  }
  const state = await readAttemptSpend(pool, scope);
  if (!state) {
    if (options?.requireMarker) throw new EvaluationSpendError('scope_invalid');
    return run();
  }
  if (state.stopped) throw new EvaluationSpendError(state.stopped);
  return spendContext.run({ pool, scope, evaluationId: state.evaluationId }, run);
}

export function evaluationSpendGuardRequired(): boolean {
  return spendContext.getStore() !== undefined || isLesson214EvaluationLane();
}

function stopLocally(context: SpendContext, error: EvaluationSpendError): never {
  context.localFailure ??= error;
  throw context.localFailure;
}

export function assertNoUnguardedEvaluationDispatch(): void {
  const context = spendContext.getStore();
  if (context) stopLocally(context, new EvaluationSpendError('bound_unavailable'));
  if (isLesson214EvaluationLane()) throw new EvaluationSpendError('scope_invalid');
}

export async function assertEvaluationSpendNotStopped(): Promise<void> {
  const context = spendContext.getStore();
  if (!context) return assertNoUnguardedEvaluationDispatch();
  if (context.localFailure) throw context.localFailure;
  try {
    const state = await readAttemptSpend(context.pool, context.scope);
    if (!state || state.evaluationId !== context.evaluationId) {
      throw new EvaluationSpendError('scope_invalid');
    }
    if (state.stopped) throw new EvaluationSpendError(state.stopped);
  } catch (error) {
    stopLocally(
      context,
      error instanceof EvaluationSpendError
        ? error
        : new EvaluationSpendError('storage_unavailable', error),
    );
  }
}

/** Reserve before calling the provider. A committed claim is never refunded or replayed. */
export async function reserveEvaluationDispatch(
  scope: AttemptScope | undefined,
  claimId: string,
  route: EvaluationSpendRoute | undefined,
  minimumMicros = 0,
): Promise<EvaluationDispatchPermit | undefined> {
  const context = spendContext.getStore();
  if (!context) {
    assertNoUnguardedEvaluationDispatch();
    return;
  }
  if (context.localFailure) throw context.localFailure;
  if (!scope || !sameAttempt(context.scope, scope) || !claimId) {
    stopLocally(context, new EvaluationSpendError('scope_invalid'));
  }

  let refusal: StopReason | 'claim_replayed' | null;
  try {
    refusal = await nodePostgresTransaction(context.pool)(async (tx) => {
      const state = await readAttemptSpend(tx, context.scope, true);
      if (!state || state.evaluationId !== context.evaluationId) {
        throw new EvaluationSpendError('scope_invalid');
      }
      if (state.stopped) return state.stopped;
      if (Object.hasOwn(state.claims, claimId)) return 'claim_replayed';

      const key = route ? JSON.stringify(route) : '';
      const bound = Object.hasOwn(state.requestBoundsMicros, key)
        ? state.requestBoundsMicros[key]
        : undefined;
      if (!positiveMicros(bound) || !Number.isSafeInteger(minimumMicros) || minimumMicros > bound) {
        state.stopped = 'bound_unavailable';
      } else if (bound > state.limitMicros - state.reservedMicros) state.stopped = 'limit_exceeded';
      else {
        state.reservedMicros += bound;
        state.claims = { ...state.claims, [claimId]: bound };
      }

      await tx.query(
        `UPDATE teaching_package_generation_attempts
            SET input_snapshot = jsonb_set(input_snapshot, '{evaluationSpend}', $3::jsonb)
          WHERE id = $1 AND tenant_id = $2`,
        [context.scope.attemptId, context.scope.tenantId, JSON.stringify(state)],
      );
      return state.stopped;
    });
  } catch (error) {
    stopLocally(
      context,
      error instanceof EvaluationSpendError
        ? error
        : new EvaluationSpendError('storage_unavailable', error),
    );
  }

  if (refusal) stopLocally(context, new EvaluationSpendError(refusal));
  if (!route) return stopLocally(context, new EvaluationSpendError('bound_unavailable'));
  return { context, route, used: false };
}

function consumeDispatchPermit(
  permit: EvaluationDispatchPermit | undefined,
  kind: EvaluationSpendRoute[0],
): SpendContext | undefined {
  const context = spendContext.getStore();
  if (!context) {
    assertNoUnguardedEvaluationDispatch();
    return;
  }
  if (context.localFailure) throw context.localFailure;
  if (!permit || permit.context !== context || permit.route[0] !== kind || permit.used) {
    return stopLocally(context, new EvaluationSpendError('scope_invalid'));
  }
  permit.used = true;
  return context;
}

/** The resolved model SDK is permitted a single transport request per reserved call. */
export function withReservedEvaluationModel<T>(
  permit: EvaluationDispatchPermit | undefined,
  run: () => T,
): T {
  const context = consumeDispatchPermit(permit, 'model');
  return context && permit
    ? modelPermit.run({ context, provider: permit.route[1], used: false }, run)
    : run();
}

/** Paid synthesis admits only the single provider/model/voice that was reserved. */
export function evaluationTtsRedirect(
  permit: EvaluationDispatchPermit | undefined,
  provider: string,
  model: string | undefined,
  voice: string,
): 'error' | undefined {
  const context = consumeDispatchPermit(permit, 'tts');
  if (!context) return;
  if (permit?.route[1] !== provider || permit.route[2] !== model || permit.route[3] !== voice) {
    stopLocally(context, new EvaluationSpendError('scope_invalid'));
  }
  return 'error';
}

export function assertEvaluationModelCallPermitted(): void {
  const context = spendContext.getStore();
  if (!context || modelPermit.getStore()?.context !== context) {
    assertNoUnguardedEvaluationDispatch();
  }
}

/** Return true for a guarded request so the transport can refuse redirects. */
export function claimEvaluationModelTransport(url: string): boolean {
  const context = spendContext.getStore();
  if (!context) {
    assertNoUnguardedEvaluationDispatch();
    return false;
  }
  if (context.localFailure) throw context.localFailure;
  const permit = modelPermit.getStore();
  const target = new URL(url);
  const providerHost = permit?.provider === 'openai' ? 'api.openai.com' : 'api.anthropic.com';
  if (
    !permit ||
    permit.context !== context ||
    permit.used ||
    target.protocol !== 'https:' ||
    providerHost !== target.host
  ) {
    return stopLocally(context, new EvaluationSpendError('bound_unavailable'));
  }
  permit.used = true;
  return true;
}
