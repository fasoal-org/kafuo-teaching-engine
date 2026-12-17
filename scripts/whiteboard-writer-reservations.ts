// W1 offline only. A fixture seeds one job before the first dispatch. No code
// here can open a database, start a provider or grant a production permit.
import type { WithTransaction } from '@openmaic/storage/document/pg';
import { z } from 'zod';
import { ATTEMPT_OUTCOMES } from '@/lib/persistence/teaching-model-attempts';
import { openRecovery } from '@/lib/server/teaching-package/whiteboard-episode/recovery';
import type { GenerationAttempt } from '@/lib/types/teaching-package';
import { WHITEBOARD_TIMEOUTS } from '@/lib/server/teaching-model/whiteboard-timeouts';
import { replayAdmission } from './whiteboard-writer-replay';

export const reservationPart = 'replay-budget:v2';
const integer = z.number().int().nonnegative();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const identity = z.strictObject({
  scene: integer,
  id: z.uuid(),
  pin: digest,
  section: integer,
  request: digest,
  kind: z.enum(['initial', 'transport', 'field', 'register', 'rewrite']),
});
const outcome = z.enum([
  ...ATTEMPT_OUTCOMES,
  'field_rejected',
  'register_rejected',
  'rewrite_required',
] as const);
const receipt = z.strictObject({
  result: outcome,
  repeatable: z.enum(['transient_transport', 'incomplete_stream']).optional(),
  // A missing bill never releases a reservation.
  actualMicros: integer.nullable(),
});
const reservation = identity.extend({
  owner: z.uuid(),
  reservedAt: integer,
  waitMs: integer,
  boundMicros: integer.positive(),
  receipt: receipt.optional(),
});
const book = z.strictObject({
  startedAt: integer,
  hostDeadline: integer,
  lastChange: integer,
  // Includes already committed planning and non-writer work, never just this scene.
  otherMicros: integer,
  scenes: z.array(z.strictObject({ pin: digest, sections: integer.positive() })).nonempty(),
  calls: z.array(reservation),
});
const headroom = z.strictObject({
  waitMs: integer,
  remainingWorkMs: integer,
  remainingWorkMicros: integer,
  boundMicros: integer.positive().nullable(),
});
const commandSchema = z.union([
  identity.extend({
    reserve: headroom,
    status: z.enum([
      'owned',
      'cancelled',
      'ownership_lost',
      'storage_unavailable',
      'outage',
      'unsupported_image',
      'unavailable',
    ]),
  }),
  identity.extend({ settle: receipt }),
]);
type Command = z.infer<typeof commandSchema>;
export function replayReservation(
  transaction: WithTransaction,
  attempt: GenerationAttempt,
  inputs: unknown,
  claim: string,
  clock: () => number,
  command: Command,
) {
  // Freeze caller data before waiting on another worker.
  const parsed = commandSchema.safeParse(command);
  return transaction(async (tx) => {
    if (!parsed.success) return 'incompatible';
    const next = parsed.data;
    const lock = await tx.query(
      "SELECT id FROM teaching_package_generation_attempts WHERE id=$1 AND status='running' AND run_claim_id=$2 FOR UPDATE",
      [attempt.id, claim],
    );
    if (!lock.rows.length) return 'ownership_lost';
    const { recovery } = await openRecovery(tx, attempt, inputs, undefined, true, claim);
    const raw = await recovery.read(reservationPart);
    if (!raw) return 'unavailable';
    let decoded: unknown;
    try {
      decoded = JSON.parse(raw);
    } catch {
      return 'unavailable';
    }
    const stored = book.safeParse(decoded);
    if (!stored.success) return 'unavailable';
    const job = stored.data;
    const ids = new Set<string>();
    for (const call of job.calls) {
      const scene = job.scenes[call.scene];
      if (
        !scene ||
        call.section >= scene.sections ||
        call.pin !== scene.pin ||
        ids.has(call.id) ||
        call.reservedAt < job.startedAt ||
        call.reservedAt > job.lastChange ||
        call.reservedAt + call.waitMs + WHITEBOARD_TIMEOUTS.timeoutMs > job.hostDeadline
      )
        return 'unavailable';
      ids.add(call.id);
    }
    const now = clock();
    if (!integer.safeParse(now).success || now < job.lastChange || job.lastChange < job.startedAt)
      return 'clock_invalid';
    const { scene, id, pin, section, request, kind } = next;
    const key = { scene, id, pin, section, request, kind };
    const plan = job.scenes[scene];
    if (!plan || plan.pin !== pin || section >= plan.sections) return 'incompatible';
    const previous = job.calls.find((c) => c.id === id);
    const persist = async () => {
      job.lastChange = now;
      await recovery.save(reservationPart, JSON.stringify(book.parse(job)));
    };
    if ('settle' in next) {
      if (
        !previous ||
        previous.scene !== scene ||
        previous.pin !== pin ||
        previous.section !== section ||
        previous.kind !== kind ||
        previous.request !== request
      )
        return 'incompatible';
      if (previous.owner !== claim) return 'ownership_lost';
      if (previous.receipt) return 'duplicate';
      const dispatchedAt = previous.reservedAt + previous.waitMs;
      if (now < dispatchedAt) return 'early';
      if (
        now >= job.hostDeadline ||
        now - job.startedAt >= 45 * 60000 ||
        now - dispatchedAt > WHITEBOARD_TIMEOUTS.timeoutMs
      )
        return 'late';
      previous.receipt = next.settle;
      await persist();
      return (previous.receipt.actualMicros ?? 0) > previous.boundMicros ? 'overrun' : 'settled';
    }
    if (previous) return 'duplicate';
    let committedMicros = job.otherMicros;
    let outstandingMicros = 0;
    for (const call of job.calls) {
      const actual = call.receipt?.actualMicros;
      if (actual == null) outstandingMicros += call.boundMicros;
      else if (actual > call.boundMicros) return 'cost';
      else committedMicros += actual;
    }
    const bounds = next.reserve;
    if (bounds.boundMicros === null) return 'cost';
    const decision = replayAdmission(
      {
        ...plan,
        ...bounds,
        status: next.status,
        elapsedMs: now - job.startedAt,
        hostRemainingMs: job.hostDeadline - now,
        committedMicros,
        outstandingMicros,
        calls: job.calls
          .filter((c) => c.scene === scene)
          .map((c) => ({
            ...c,
            result: c.receipt?.result ?? 'in_flight',
            repeatable: c.receipt?.repeatable,
          })),
      },
      key,
    );
    if (decision !== 'fits') return decision;
    job.calls.push({
      ...key,
      owner: claim,
      reservedAt: now,
      waitMs: next.reserve.waitMs,
      boundMicros: bounds.boundMicros,
    });
    await persist();
    return 'reserved';
  });
}
