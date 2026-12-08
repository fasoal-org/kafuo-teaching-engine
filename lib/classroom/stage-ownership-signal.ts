/**
 * "We do not know whether this viewer owns this course" — the third ownership
 * state, carried beside the store rather than inside it (the reference's
 * `ownership-signal.ts`, trimmed to what this branch's classroom needs).
 *
 * The stage-meta sidecar answers THREE outcomes; the store holds only booleans.
 * `isOwner === false` must therefore never be read as "this is a stranger's
 * course" when the sidecar never answered: the classroom's edit gate fails
 * closed, but the destructive "visitor" conclusions (cleanup, hydration) must
 * not fire on a misjudged owner. This module records which outcome a load
 * actually got, so consumers can tell "not the owner" from "we do not know".
 *
 * The reference's full module adds per-load probe-id ordering to resolve
 * overlapping A → B → A loads; this branch's classroom has no destructive
 * visitor path, so a plain per-stage last-write record is sufficient.
 */

import type { LectureBoardRuntime } from '@/lib/action/lecture-board';

import type { StageMetaResult } from './stage-meta-client';

export interface StageAccessSignal {
  isOwner: boolean;
  /** DG1-WP1 F08: held through a learner grant (server-derived); absent = not known. */
  learnerDelivery?: boolean;
  /**
   * GTP fix-plan V1.1 B2 (M03): the Stage learner grant's own learner key (stage-meta), the
   * binding every learner post carries. Absent outside a learner grant.
   */
  learnerKey?: string | null;
  /**
   * Vertical expandable whiteboard (plan §4.14): the stage-meta answer selected the
   * expandable player runtime for this session (an authoring grant on a g5.v16 package).
   * Absent = not selected. Every stage-meta answer states it again, so an answer without
   * it clears an earlier one. Read only through {@link lectureBoardRuntimeFor}.
   */
  lectureBoardRuntime?: 'expandable';
}

/**
 * Vertical expandable whiteboard (plan §4.14, §4.9): the player runtime the server selected
 * for the session on `stageId`. The ONE reader of the session's selection: the engines'
 * runtime provider calls it when a board lifetime starts, and nothing else decides a
 * runtime. Nothing reads a value of that name from a document, a scene or a URL.
 *
 * `expandable` only when the most recent stage-meta answer for the Stage carried the
 * selection. No answer yet, an answer that could not be fetched, a 404 and an answer without
 * the field are all `legacy`. Read now, never remembered by a caller: an answer that arrives
 * after a board lifetime started applies from the next lifetime.
 *
 * A Staff Preview session (a learner grant) gets no selection from stage-meta. Its selection
 * is its document read's (plan §4.10), which joins this reader as a second source recorded
 * on its own: the stage-meta record is replaced by every stage-meta answer, so a selection
 * kept inside it would be lost to the next one.
 */
export function lectureBoardRuntimeFor(stageId: string): LectureBoardRuntime {
  return getStageAccessSignal(stageId)?.lectureBoardRuntime === 'expandable'
    ? 'expandable'
    : 'legacy';
}

/**
 * Whether the classroom for `stageId` runs under a learner grant, as the stage-meta
 * sidecar reported it. Unknown (no answer yet) is `false`; callers combine it with
 * the delivered question shape, which a learner read always strips.
 */
export function isLearnerDeliveryStage(stageId: string): boolean {
  return stageOwnership.get(stageId)?.access?.learnerDelivery === true;
}

/**
 * GTP fix-plan V1.1 B2: the learner key of the Stage's learner grant as stage-meta reported
 * it last; `null` when unknown or not a learner delivery.
 */
export function stageLearnerKey(stageId: string): string | null {
  const access = stageOwnership.get(stageId)?.access;
  return access?.learnerDelivery === true && typeof access.learnerKey === 'string'
    ? access.learnerKey
    : null;
}

/**
 * GTP V1.1 P3 (GT-04): the Stages the most recent load of this page reported as held through
 * a LEARNER grant — the ones whose learner can change under a mounted panel.
 */
export function learnerDeliveryStages(): string[] {
  const out: string[] = [];
  for (const [stageId, recorded] of stageOwnership) {
    if (recorded.access?.learnerDelivery === true) out.push(stageId);
  }
  return out;
}

const stageOwnership = new Map<string, { resolved: boolean; access: StageAccessSignal | null }>();
const ownershipListeners = new Set<() => void>();

/** B2: be told when a recorded outcome changes (the learner panels re-mount on a new key). */
export function subscribeStageOwnership(listener: () => void): () => void {
  ownershipListeners.add(listener);
  return () => ownershipListeners.delete(listener);
}

/**
 * Record what the most recent load of `stageId` learned about ownership.
 *
 * `resolved: true` for any load that got an answer (owner or not), which
 * clears a previous outage. `access` is the answer for a 200; `null` for a
 * definite 404 (the sidecar says no such course for this viewer).
 */
export function noteStageOwnership(
  stageId: string,
  resolved: boolean,
  access: StageAccessSignal | null = null,
): void {
  stageOwnership.set(stageId, { resolved, access });
  for (const listener of [...ownershipListeners]) listener();
}

/** True when the most recent load of `stageId` could not establish ownership. */
export function isStageOwnershipUnknown(stageId: string): boolean {
  return stageOwnership.get(stageId)?.resolved === false;
}

/** Latest resolved sidecar access, including when the document read was absent. */
export function getStageAccessSignal(stageId: string): StageAccessSignal | null {
  const recorded = stageOwnership.get(stageId);
  return recorded?.resolved ? recorded.access : null;
}

/**
 * Access defaults for a classroom load. This branch has no live-mode session
 * model and the classroom serves local-only courses without a sidecar row, so
 * the fallback keeps the upstream single-user default (`isOwner: true`) when
 * the sidecar had no answer — a course that was never probed stays editable,
 * and the server's owner-scoped writes remain the authority that actually
 * enforces ownership.
 */
export function resolveStageFallbackAccess(stageId: string): StageAccessSignal {
  return getStageAccessSignal(stageId) ?? { isOwner: true };
}

/** Test hook: forget every recorded outcome. */
export function resetStageOwnershipSignals(): void {
  stageOwnership.clear();
}

/**
 * What a load learned about the viewer, in the four states the sidecar's three
 * outcomes actually produce.
 *
 * `'owner'` and `'not-owner'` are the two halves of a definite answer.
 * `'ownerless'` is the sidecar's 404: no ownership record exists for this id,
 * because the course was never persisted or because it was tombstoned. It is
 * kept distinct from `'unresolved'` — the ABSENCE of an answer, whether not
 * asked yet or asked and nothing usable came back — so the two cannot be
 * silently collapsed, even though the gate refuses both.
 */
export type ClassroomGenerationOwnership = 'owner' | 'not-owner' | 'ownerless' | 'unresolved';

/** Map a sidecar result onto the generation gate's view of the viewer. */
export function classroomGenerationOwnership(
  result: StageMetaResult,
): ClassroomGenerationOwnership {
  if (result.outcome === 'found') return result.meta.isOwner ? 'owner' : 'not-owner';
  return result.outcome === 'absent' ? 'ownerless' : 'unresolved';
}

/**
 * May this browser start generation for this course?
 *
 * Generation spends the operator's provider budget, and under server-backed
 * persistence a course is shared and any visitor may open it, so the gate
 * admits exactly one state: a viewer the sidecar named as the owner. Every
 * other answer refuses, including the two that are not "somebody else owns
 * this" — a 404 and a silent sidecar are both "this browser has no reason to
 * believe it may spend", which is the only reading that keeps a visitor from
 * billing the operator. A viewer therefore sees unresolved placeholders and no
 * generation; the owner's own load, which does get an answer, converges them.
 * Browser-only mode has one viewer who is by construction the author, so the
 * gate is inert there and behaviour is unchanged.
 */
export function mayStartOwnerGeneration(
  serverBackedMedia: boolean,
  ownership: ClassroomGenerationOwnership,
): boolean {
  if (!serverBackedMedia) return true;
  return ownership === 'owner';
}

/**
 * How long to wait before asking the sidecar again, or `null` to stop.
 *
 * Only an unresolved answer is worth repeating. `not-owner` and `ownerless` are
 * answers -- they refuse, and asking again would not change that -- while
 * `unresolved` is the absence of one, and it is indistinguishable from a 5xx or
 * a dropped connection. A surface that asks once per load turns one such blip
 * into a load with no owner at all: no resume, no Retry affordance, no legacy
 * narration converted, and nothing to change it short of a full reload.
 *
 * Bounded, and short. The gate stays closed the whole time, so asking again can
 * only ever open it for someone who is entitled to it; and a sidecar that is
 * still silent after a few seconds is an outage rather than a blip, which the
 * next load will discover anyway.
 */
const OWNERSHIP_RETRY_DELAYS_MS = [500, 2_000, 5_000] as const;

export function stageOwnershipRetryDelay(
  ownership: ClassroomGenerationOwnership,
  attempt: number,
): number | null {
  if (ownership !== 'unresolved') return null;
  return OWNERSHIP_RETRY_DELAYS_MS[attempt] ?? null;
}

export interface OwnershipRetryOptions {
  /** False once the course this was asked for is no longer the one on screen. */
  readonly isCurrent: () => boolean;
  /** @internal Test seam for the timer. */
  readonly schedule?: (run: () => void, delayMs: number) => void;
}

/**
 * Ask until the sidecar says something, or until the attempts run out.
 *
 * `ask` performs one round trip and records whatever it learned; it returns the
 * generation ownership that round trip established so this can decide whether
 * there is anything left to find out. An `ask` that throws is treated as
 * unresolved, which is the same fail-closed reading every other non-answer
 * gets.
 */
export async function retryWhileOwnershipUnresolved(
  ask: () => Promise<ClassroomGenerationOwnership>,
  { isCurrent, schedule = (run, delayMs) => void setTimeout(run, delayMs) }: OwnershipRetryOptions,
): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    if (!isCurrent()) return;
    const ownership = await ask().catch(() => 'unresolved' as const);
    if (!isCurrent()) return;
    const delay = stageOwnershipRetryDelay(ownership, attempt);
    if (delay === null) return;
    await new Promise<void>((resolve) => schedule(resolve, delay));
  }
}
