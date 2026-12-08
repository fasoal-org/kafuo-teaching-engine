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
import { readGrantLearnerKeyCookie } from '@/lib/persistence/grant-session';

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
 * Two server answers can select:
 *
 * - the Stage's latest document read carried the runtime header (a Staff Preview session,
 *   plan §4.10), recorded below by {@link settleDocumentRuntimeRead}. It is kept on its own,
 *   never inside the stage-meta record: every stage-meta answer replaces that record, and
 *   stage-meta never selects for a learner grant;
 * - the most recent stage-meta answer for the Stage carried the selection (an authoring
 *   session). No answer yet, an answer that could not be fetched, a 404 and an answer
 *   without the field select nothing.
 *
 * The stage-meta selection is the answer to ONE grant session. A document read made in
 * another session is newer knowledge of who holds the Stage now, and then that read decides
 * alone: the header, or legacy. So a Stage that was opened earlier as an authoring session,
 * and is read now under another handoff, does not keep the earlier session's selection.
 * The session is the one thing a page can see of a handoff, its readable companion cookie.
 * An authoring session's own document reads never carry the header and are made in the
 * session of its stage-meta answer, so its selection stands.
 *
 * Read now, never remembered by a caller: an answer that arrives after a board lifetime
 * started applies from the next lifetime.
 */
export function lectureBoardRuntimeFor(stageId: string): LectureBoardRuntime {
  const counted = documentRuntimeReads.get(stageId)?.counted ?? null;
  if (counted?.selected) return 'expandable';
  const recorded = stageOwnership.get(stageId);
  const access = recorded?.resolved ? recorded.access : null;
  if (access?.lectureBoardRuntime !== 'expandable' || access.learnerDelivery === true) {
    return 'legacy';
  }
  return counted === null || counted.session === recorded?.session ? 'expandable' : 'legacy';
}

/**
 * The document read's selection, per Stage (plan §4.10, §4.14).
 *
 * `latest`: the generation of the latest document read that was STARTED for the Stage, and
 * the session it was started in. `counted`: what the latest read that ended while it was
 * still the latest one selected, and its session; `null` before any read has counted.
 */
const documentRuntimeReads = new Map<
  string,
  {
    latest: number;
    latestSession: string | undefined;
    counted: { selected: boolean; session: string | undefined } | null;
  }
>();
/** Never reused, so a read that started before a clear cannot pass for a later one. */
let documentRuntimeReadClock = 0;

/**
 * A document read of `stageId` starts: its request generation. The read that holds the
 * Stage's latest generation when it ends is the one whose answer counts. Until then the
 * Stage keeps what its last counted read selected.
 */
export function claimDocumentRuntimeRead(stageId: string): number {
  documentRuntimeReadClock += 1;
  documentRuntimeReads.set(stageId, {
    latest: documentRuntimeReadClock,
    latestSession: readGrantLearnerKeyCookie(),
    counted: documentRuntimeReads.get(stageId)?.counted ?? null,
  });
  return documentRuntimeReadClock;
}

/**
 * The document read of `generation` ended. `expandable`: its response carried the runtime
 * header, which RECORDS the selection. `null`: no header, a refusal or a read that failed,
 * which CLEARS it, so a session whose later read is no longer selected keeps no older
 * selection. A read that is no longer the Stage's latest changes nothing: a stale response
 * cannot install a selection, and cannot clear a newer one.
 */
export function settleDocumentRuntimeRead(
  stageId: string,
  generation: number,
  runtime: 'expandable' | null,
  /**
   * The read was REFUSED: access has ended (the server answered 401, 403 or 404). Besides
   * clearing the selection, a refusal of the Stage's current read is announced
   * ({@link watchLectureBoardRuntimeRevoked}), so the board that is shown is invalidated at
   * once and not only at its next lifetime.
   */
  refused = false,
): void {
  const read = documentRuntimeReads.get(stageId);
  if (!read || read.latest !== generation) return;
  read.counted = { selected: runtime === 'expandable', session: read.latestSession };
  if (refused) announceLectureBoardRuntimeRevoked(stageId);
}

/**
 * What the re-read of a released scene remembers when it STARTS: the Stage's read generation
 * (0: no read was started) and the grant session. See {@link adoptReleasedRuntimeRead}.
 */
export interface ReleasedRuntimeReadMark {
  generation: number;
  session: string | undefined;
}

export function markReleasedRuntimeRead(stageId: string): ReleasedRuntimeReadMark {
  return {
    generation: documentRuntimeReads.get(stageId)?.latest ?? 0,
    session: readGrantLearnerKeyCookie(),
  };
}

/**
 * A released scene is adopted, and with it what its own read selected (plan §4.10, §4.14):
 * the pair. Its read counts as the Stage's latest only if, since `mark`:
 *
 * - NO read of the Stage was started (a newer read decides instead), and nothing cleared the
 *   Stage's selection (a scope change);
 * - the grant session is still the one the read was answered in.
 *
 * Otherwise nothing is recorded and `false` is answered. `expandable` records the selection
 * and `null` clears it, as for a document read. A scene that is still held, and a re-read
 * that failed, are never adopted and change nothing. Never announced: an adoption is not a
 * refusal, and it applies from the next board lifetime.
 */
export function adoptReleasedRuntimeRead(
  stageId: string,
  mark: ReleasedRuntimeReadMark,
  runtime: 'expandable' | null,
): boolean {
  const now = markReleasedRuntimeRead(stageId);
  if (now.generation !== mark.generation || now.session !== mark.session) return false;
  settleDocumentRuntimeRead(stageId, claimDocumentRuntimeRead(stageId), runtime);
  return true;
}

/**
 * The scope of the session changed: the learner of this page changed (a sign-out, another
 * learner's sign-in), stage-meta says the viewer holds no such Stage any more, or a re-read
 * was refused. The document read's selection of `stageId`, or of EVERY Stage when none is
 * named, is cleared. A read that was started before the clear no longer counts when it ends,
 * so it cannot install the selection of the learner who left. What stands in its place is
 * "not selected, in the session of now".
 *
 * It is announced ({@link watchLectureBoardRuntimeRevoked}) unless `announce` is false, which
 * is for the caller that has already invalidated the shown board itself.
 */
export function clearDocumentRuntimeRead(stageId?: string, announce = true): void {
  const session = readGrantLearnerKeyCookie();
  for (const [id, read] of documentRuntimeReads) {
    if (stageId !== undefined && id !== stageId) continue;
    documentRuntimeReadClock += 1;
    read.latest = documentRuntimeReadClock;
    read.latestSession = session;
    read.counted = { selected: false, session };
  }
  if (announce) announceLectureBoardRuntimeRevoked(stageId ?? null);
}

const runtimeRevokedListeners = new Set<(stageId: string | null) => void>();

/**
 * Be told when a session's access to a Stage has ended or changed scope, at once: a refused
 * document read of the Stage, or a scope change ({@link clearDocumentRuntimeRead}). `null`
 * names every Stage. The player uses it to invalidate the board that is shown (plan §4.14:
 * "a current refusal or scope change invalidates the active board immediately"); the engines
 * themselves ask for the selection only when a board lifetime starts. Returns the unsubscribe.
 */
export function watchLectureBoardRuntimeRevoked(
  listener: (stageId: string | null) => void,
): () => void {
  runtimeRevokedListeners.add(listener);
  return () => runtimeRevokedListeners.delete(listener);
}

function announceLectureBoardRuntimeRevoked(stageId: string | null): void {
  for (const listener of [...runtimeRevokedListeners]) {
    try {
      listener(stageId);
    } catch {
      // A listener that fails never undoes the clear, nor stops the other listeners.
    }
  }
}

/**
 * The Stages whose stage-meta record holds the runtime selection: the authoring sessions of
 * this page. Never a learner delivery, which stage-meta does not select for.
 */
export function stageMetaRuntimeStages(): string[] {
  const out: string[] = [];
  for (const [stageId, recorded] of stageOwnership) {
    const access = recorded.resolved ? recorded.access : null;
    if (access?.lectureBoardRuntime === 'expandable' && access.learnerDelivery !== true) {
      out.push(stageId);
    }
  }
  return out;
}

/**
 * A stage-meta answer asked again for ONE fact, the runtime selection of `stageId`: the
 * selection is stated again in the session of now, and nothing else of the record moves
 * (`isOwner`, `learnerDelivery` and the learner key stay as recorded). A Stage with no
 * resolved record is left alone.
 *
 * An answer that DROPS a selection the record held is a change of that Stage's scope, now
 * known: it is announced for the Stage ({@link watchLectureBoardRuntimeRevoked}), after the
 * record is written, so the board that is shown is stopped at that moment. An answer that
 * keeps the selection, and one for a record that held none, announce nothing.
 */
export function restateStageMetaRuntime(stageId: string, selected: boolean): void {
  const recorded = stageOwnership.get(stageId);
  if (!recorded?.resolved || !recorded.access) return;
  const { lectureBoardRuntime: earlier, ...kept } = recorded.access;
  const held = earlier === 'expandable' && kept.learnerDelivery !== true;
  stageOwnership.set(stageId, {
    resolved: true,
    access: selected ? { ...kept, lectureBoardRuntime: 'expandable' } : kept,
    session: readGrantLearnerKeyCookie(),
  });
  if (held && !selected) announceLectureBoardRuntimeRevoked(stageId);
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

const stageOwnership = new Map<
  string,
  {
    resolved: boolean;
    access: StageAccessSignal | null;
    /**
     * The grant session the record was written in (the readable companion cookie of a
     * handoff, `undefined` outside one). Read only by {@link lectureBoardRuntimeFor}.
     */
    session: string | undefined;
  }
>();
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
  stageOwnership.set(stageId, { resolved, access, session: readGrantLearnerKeyCookie() });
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
  documentRuntimeReads.clear();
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
