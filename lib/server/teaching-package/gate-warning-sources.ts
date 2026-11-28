/**
 * Where a gate's warnings come from, and the one place the gates ask about them
 * (warning acceptance design, 28 Nov 2026).
 *
 * Owner, 28 Nov 2026: the code does not have the last word. A check that finds a problem
 * it cannot fix raises a **warning** (`GateWarning`) instead of refusing; a person fixes it
 * or waives it with a reason, and the waiver is recorded in Kafuo's backend. The rule that
 * says whether a waiver still counts is `gate-warnings.ts`; this module runs a gate's
 * sources through it.
 *
 * Both registries are EMPTY today. No real check is converted by the mechanism itself: each
 * of the owner's decisions (package auto-refusal review, 1–5 and 7) adds a source here, or
 * calls `resolveGateWarnings` where it sits in the gate. The sources are the seam the
 * gate tests use with fake warnings.
 *
 * A source MUST be a pure read of the Stage: no paid call, no write, no lock. The resolve
 * read answers a person's «سيبها كده» and the reviewer's list, and Submit runs its sources
 * on every attempt.
 *
 * g5.v12 only (`isBookPartPlacementModel`). Every other Teaching Model keeps today's
 * refusals, raises no warning, and never reads an acceptance.
 */
import type { Queryable } from '@openmaic/storage/document/pg';

import { isBookPartPlacementModel } from '@/lib/server/teaching-package/book-coverage';
import {
  resolveGateWarnings,
  warningAcceptanceRequired,
  type GateWarning,
  type ResolvedWarning,
  type WarningAcceptanceRef,
  type WarningGate,
} from '@/lib/server/teaching-package/gate-warnings';
import type { TeachingPackageVersion } from '@/lib/types/teaching-package';

/** What a source is given: the gate it serves, the version, and a read-only queryable. */
export interface WarningContext {
  gate: WarningGate;
  version: TeachingPackageVersion;
  /** The pool outside a transaction, the transaction inside one: read-only either way. */
  queryable: Queryable;
}

/** The current warnings of one gate for one version. Empty when it has none. */
export type WarningSource = (context: WarningContext) => Promise<GateWarning[]>;

/**
 * Each gate's warning sources, in the order the gate reads them. Empty until a check is
 * converted; the gate tests add a fake and clear it again.
 */
export const WARNING_SOURCES: Record<WarningGate, WarningSource[]> = {
  submit: [],
  approve: [],
};

async function resolveGate(
  queryable: Queryable,
  gate: WarningGate,
  version: TeachingPackageVersion,
  acceptances: readonly WarningAcceptanceRef[],
): Promise<ResolvedWarning[]> {
  if (!isBookPartPlacementModel(version.teachingModel)) return [];
  const context: WarningContext = { gate, version, queryable };
  const raised = await Promise.all(
    WARNING_SOURCES[gate].map(async (source) => (await source(context)) ?? []),
  );
  return resolveGateWarnings(raised.flat(), acceptances);
}

/**
 * Every current warning of both gates, each with the recorded decision in force that
 * covers it: the answer of the resolve read, for Kafuo's backend.
 */
export async function resolveVersionWarnings(
  queryable: Queryable,
  version: TeachingPackageVersion,
  acceptances: readonly WarningAcceptanceRef[] = [],
): Promise<ResolvedWarning[]> {
  const submit = await resolveGate(queryable, 'submit', version, acceptances);
  const approve = await resolveGate(queryable, 'approve', version, acceptances);
  return [...submit, ...approve];
}

/**
 * The gate's refusal. `WARNING_ACCEPTANCE_REQUIRED` names every warning of `gate` that no
 * valid acceptance covers, so a person sees the whole list and decides each one. A warning
 * whose acceptance went stale (its scope changed) is refused again. Nothing is thrown when
 * every warning is covered, and never off g5.v12.
 *
 * The one entry point of `submitForReview`, `submitBlockers` and `approve`, so the refusal
 * and the blocker list are the same warnings in the same order.
 */
export async function refuseUnacceptedGateWarnings(
  queryable: Queryable,
  gate: WarningGate,
  version: TeachingPackageVersion,
  acceptances: readonly WarningAcceptanceRef[] = [],
): Promise<void> {
  const resolved = await resolveGate(queryable, gate, version, acceptances);
  const blocking = resolved.filter((warning) => !warning.accepted);
  if (blocking.length > 0) throw warningAcceptanceRequired(gate, blocking);
}
