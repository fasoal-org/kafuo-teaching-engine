import { create } from 'zustand';
import {
  makeScene,
  type PBLContent,
  type Stage,
  type Scene,
  type SceneContent,
  type ScenePatch,
  type StageMode,
  type GeneratedAgentConfig,
} from '@/lib/types/stage';
import { createSelectors } from '@/lib/utils/create-selectors';
import type { ChatSession } from '@/lib/types/chat';
import type { SceneOutline } from '@/lib/types/generation';
import { createLogger } from '@/lib/logger';
import { useCanvasStore } from '@/lib/store/canvas';
import { useSettingsStore } from '@/lib/store/settings';
import type { StageManifest } from '@/lib/workbench/stage-freshness';
import { applyGeneratedAgentsToRegistry } from '@/lib/orchestration/registry/store';
import { migrateScene } from '@/lib/edit/slide-schema';
import { preparePBLScenesForDocumentPersistence } from '@/lib/pbl/v2/runtime/document-persistence';
import { hydratePBLScenesFromRuntime } from '@/lib/pbl/v2/runtime/hydration';
import type { ChatStorageSnapshot } from '@/lib/utils/chat-storage';
import type { DocumentProducer } from '@/lib/document-store/persistence-types';
import type { PendingChange, StaleDroppedSave, StageStoreData } from '@/lib/utils/stage-storage';
import { collectStageAssetRefs } from '@/lib/media/collect-stage-asset-refs';
import { reconcileSceneMediaAllocations } from '@/lib/media/reconcile-scene-media';
import {
  isGrantReadOnlyRefusal,
  isTeachingPackageGrantSession,
} from '@/lib/persistence/grant-session';
import {
  bindStageSceneRevs,
  clearStageSceneRevs,
  setSceneRev,
  stageSceneRevs,
} from '@/lib/persistence/scene-revision-registry';
import {
  isStageDeleted,
  isStageDeletionInFlight,
  isStageWriteStale,
  stageDeletionEpoch,
  stageDeletionSettled,
} from '@/lib/utils/deleted-stages';

const log = createLogger('StageStore');

/** Virtual scene ID used when the user navigates to a page still being generated */
export const PENDING_SCENE_ID = '__pending__';

export type StageSceneLoadToken = number;

let latestStageSceneLoadToken = 0;

type PendingEntry = { change: PendingChange; revision: number };

let pendingStageId: string | null = null;
let pendingRevision = 0;
const pendingChanges = new Map<string, PendingEntry>();
let saveTimer: ReturnType<typeof setTimeout> | null = null;
type FlushRound = {
  stageId: string;
  dirtySnapshot: ReadonlyMap<string, PendingEntry>;
  promise: Promise<Set<string>>;
};
let flushInFlight: FlushRound | null = null;

/**
 * Single-slide regeneration (single-slide-regeneration-plan §12.3). While a
 * regeneration of a Scene runs, its Stage's autosave is held (the barrier) so
 * this tab's own whole-document save cannot bump the Scene's revision and
 * waste the paid run; the Scene itself is locked (the dialog is modal, and a
 * programmatic mark of a locked Scene is logged).
 */
const regenerationBarriers = new Map<string, number>();
const regenerationLocks = new Set<string>();

/**
 * Reviewer-generated slide insertion (reviewer-generated-slide plan §5.1).
 *
 * - `directDocumentSaves`: every running direct aggregate save
 *   (`saveToStorage`), registered synchronously before its first await and
 *   removed when it settles, so a Stage-wide durability proof can see it.
 * - `insertionWriteHolds`: Stages whose insertion has called `holdWrites()`;
 *   while set, a new `saveToStorage` defers into full-aggregate dirt instead
 *   of writing (the flush scheduler is held by `regenerationBarriers`).
 * - `stageEditingLocks`: the Stage-wide editing lock the editor's mutation
 *   entry points honour while an insertion prepares and runs.
 * - `currentInsertions`: the Stage's current insertion operation; a newer one
 *   supersedes it.
 */
const directDocumentSaves = new Map<string, Set<Promise<boolean>>>();
const insertionWriteHolds = new Map<string, number>();
const stageEditingLocks = new Map<string, number>();
// Bumped on every lock change so `useStageEditingLocked` re-reads. A zustand store, not
// React's `useSyncExternalStore`: server API routes import this module, and Next refuses
// a client-only React hook import in a server module (the build fails).
const useStageEditingLockVersion = create<{ version: number }>(() => ({ version: 0 }));
const currentInsertions = new Map<string, string>();
let insertionOperationCounter = 0;

/** The pending-change kinds that write the document (`currentScene` / `chats` do not). */
export const DOCUMENT_CHANGE_KINDS: ReadonlySet<PendingChange['kind']> = new Set<
  PendingChange['kind']
>(['scene', 'structure', 'stage', 'outline']);

/** Register a running direct aggregate save until it settles (plan §5.1 API 2). */
function trackDirectDocumentSave(stageId: string, save: Promise<boolean>): void {
  let saves = directDocumentSaves.get(stageId);
  if (!saves) {
    saves = new Set();
    directDocumentSaves.set(stageId, saves);
  }
  const registered = saves;
  registered.add(save);
  const unregister = () => {
    registered.delete(save);
    if (registered.size === 0 && directDocumentSaves.get(stageId) === registered) {
      directDocumentSaves.delete(stageId);
    }
  };
  save.then(unregister, unregister);
}

function regenerationLockKey(stageId: string, sceneId: string): string {
  return `${stageId}\u0000${sceneId}`;
}

/** A save outcome the server refused on its revision precondition (§11.5). */
/**
 * ED-3 (critical items, 27 Nov 2026): the server refused a save that took the only page
 * of a lesson flow position away. Terminal like a 428: the server's copy (with the page)
 * replaces the local one, and the rail says why the page came back.
 */
export const FLOW_POSITION_REFUSAL_CODE = 'SCENE_DELETE_EMPTIES_FLOW_POSITION';

/**
 * GTP final closure (fix pass): the server refused a save that removed the slide a
 * required assessment lives on (`assessment-authority-fence.ts`). Terminal like the
 * flow-position refusal: the server's copy (with the slide) replaces the local one.
 */
export const REQUIRED_ASSESSMENT_REFUSAL_CODE = 'REQUIRED_ASSESSMENT_SCENE_REMOVED';

/**
 * GTP final closure (fix pass, round 2): the server refused a save that removed (or
 * replaced under another id) a slide that still carries a blocking mark only regenerating
 * or repairing it can clear. Terminal in the same way.
 */
export const BLOCKING_ISSUE_REFUSAL_CODE = 'BLOCKING_ISSUE_SCENE_REMOVED';

type StageSaveConflictCode =
  | 'SCENE_REVISION_CONFLICT'
  | 'PRECONDITION_REQUIRED'
  | typeof FLOW_POSITION_REFUSAL_CODE
  | typeof REQUIRED_ASSESSMENT_REFUSAL_CODE
  | typeof BLOCKING_ISSUE_REFUSAL_CODE;

type RevisionConflictSave = {
  kind: 'revision-conflict';
  code: StageSaveConflictCode;
  sceneIds: string[];
};

export interface StageSaveConflict {
  stageId: string;
  code: StageSaveConflictCode;
  sceneIds: string[];
}

const saveConflictListeners = new Set<(conflict: StageSaveConflict) => void>();

/** Subscribe to "a slide changed elsewhere; the local copy was replaced" notices. */
export function onStageSaveConflict(listener: (conflict: StageSaveConflict) => void): () => void {
  saveConflictListeners.add(listener);
  return () => saveConflictListeners.delete(listener);
}

function revisionConflictOf(error: unknown): RevisionConflictSave | null {
  for (let current: unknown = error, depth = 0; current && depth < 5; depth += 1) {
    if (typeof current !== 'object') return null;
    const candidate = current as {
      status?: unknown;
      code?: unknown;
      details?: unknown;
      cause?: unknown;
    };
    if (candidate.status === 409 && candidate.code === 'SCENE_REVISION_CONFLICT') {
      const scenes = (candidate.details as { scenes?: Array<{ id?: unknown }> } | undefined)
        ?.scenes;
      return {
        kind: 'revision-conflict',
        code: 'SCENE_REVISION_CONFLICT',
        sceneIds: (scenes ?? []).flatMap((scene) =>
          typeof scene.id === 'string' ? [scene.id] : [],
        ),
      };
    }
    if (candidate.status === 428 && candidate.code === 'PRECONDITION_REQUIRED') {
      return { kind: 'revision-conflict', code: 'PRECONDITION_REQUIRED', sceneIds: [] };
    }
    if (candidate.status === 422 && candidate.code === FLOW_POSITION_REFUSAL_CODE) {
      // Never retried as-is: the same write would be refused forever, and every later
      // edit of this tab rides the same whole-document save.
      return { kind: 'revision-conflict', code: FLOW_POSITION_REFUSAL_CODE, sceneIds: [] };
    }
    if (candidate.status === 422 && candidate.code === REQUIRED_ASSESSMENT_REFUSAL_CODE) {
      // The same: retrying the write as-is would be refused forever.
      return { kind: 'revision-conflict', code: REQUIRED_ASSESSMENT_REFUSAL_CODE, sceneIds: [] };
    }
    if (candidate.status === 422 && candidate.code === BLOCKING_ISSUE_REFUSAL_CODE) {
      return { kind: 'revision-conflict', code: BLOCKING_ISSUE_REFUSAL_CODE, sceneIds: [] };
    }
    current = candidate.cause;
  }
  return null;
}
let stageStorageModulePromise: Promise<typeof import('@/lib/utils/stage-storage')> | null = null;

/**
 * ## Document-write access — the classroom's fail-closed persistence gate
 *
 * A Teaching Package Preview (and a learner handoff) opens the classroom under
 * a READ editor grant. The server already refuses every document mutation made
 * under one with `403 GRANT_READ_ONLY`; this gate is the client half, so those
 * requests are never issued in the first place.
 *
 * It is a TRI-state, not a boolean, because of a genuine ordering problem. The
 * only grant fact a page script can observe synchronously is "this tab is in a
 * grant session" (the readable `tp:<nonce>` companion cookie — see
 * `lib/persistence/grant-session.ts`); the grant's CAPABILITY is a server fact
 * that arrives later, on the stage-meta sidecar round trip. The classroom
 * meanwhile performs load-time self-healing that marks the document dirty — the
 * lazy generated-agent roster migration is the confirmed one — inside exactly
 * that window.
 *
 * So:
 *
 * - `'writable'`  — the default OUTSIDE a grant session, which is every
 *   ordinary locally owned classroom. Nothing about their autosave changes.
 * - `'unresolved'` — the default INSIDE a grant session, until the sidecar
 *   answers. Mutations are still RECORDED (a write grant's edits must survive
 *   the window) but nothing is scheduled or flushed, so no request is issued.
 * - `'read-only'` — the sidecar said this viewer may not write, or a write came
 *   back `GRANT_READ_ONLY`. Parked dirt for the stage is discarded and further
 *   marks are refused outright.
 *
 * Scoped per stage id: resolving one classroom read-only says nothing about the
 * next one, which re-enters `'unresolved'` and earns its own answer.
 *
 * This gate covers the DOCUMENT seam only. Runtime/learner session writes go
 * through `HttpRuntimeStore` under their own `GRANT_RUNTIME_SCOPE`
 * authorization and are deliberately untouched — read-only playback still
 * records the runtime state its grant permits.
 */
export type StageDocumentWriteAccess = 'writable' | 'unresolved' | 'read-only';

let documentAccessStageId: string | null = null;
let documentAccessState: StageDocumentWriteAccess = 'writable';
/** Memoized per page load: the cookie can only appear via a redeem navigation. */
let grantSessionProbe: boolean | null = null;

function defaultDocumentWriteAccess(): StageDocumentWriteAccess {
  grantSessionProbe ??= isTeachingPackageGrantSession();
  return grantSessionProbe ? 'unresolved' : 'writable';
}

/** This viewer's document-write standing for `stageId`. */
export function stageDocumentWriteAccess(
  stageId: string | null | undefined,
): StageDocumentWriteAccess {
  if (!stageId) return defaultDocumentWriteAccess();
  return documentAccessStageId === stageId ? documentAccessState : defaultDocumentWriteAccess();
}

function mayWriteStageDocument(stageId: string | null | undefined): boolean {
  return stageDocumentWriteAccess(stageId) === 'writable';
}

/**
 * A Teaching Package grant can expire while an editor tab is still open. In
 * that case the persistence route no longer sees a grant and the document
 * store returns its ordinary 403 `FORBIDDEN_DOCUMENTS` response instead of
 * `GRANT_READ_ONLY`. For a page that started as a grant session this is just as
 * terminal as a read-only grant: retrying cannot renew the capability.
 *
 * Keep this scoped to a known grant session. The same response in an ordinary
 * local classroom is a real authorization error and must remain visible and
 * retryable rather than being silently converted to read-only.
 */
function isTerminalGrantDocumentRefusal(error: unknown): boolean {
  if (isGrantReadOnlyRefusal(error)) return true;
  grantSessionProbe ??= isTeachingPackageGrantSession();
  if (!grantSessionProbe) return false;

  for (let current: unknown = error, depth = 0; current && depth < 5; depth += 1) {
    if (typeof current !== 'object') return false;
    const candidate = current as { status?: unknown; code?: unknown; cause?: unknown };
    if (candidate.status === 403 && candidate.code === 'FORBIDDEN_DOCUMENTS') return true;
    current = candidate.cause;
  }
  return false;
}

/**
 * Resolve a stage's document-write standing.
 *
 * `'read-only'` DISCARDS whatever was parked for the stage rather than parking
 * it further: the write can never be accepted, and leaving it in the pending
 * map would let the departing-stage flush in `setStage` carry it into a later
 * navigation. `'writable'` releases the window — anything recorded while the
 * answer was outstanding is scheduled now, which is what keeps an editable
 * handoff's load-time work durable.
 */
export function applyStageDocumentWriteAccess(
  stageId: string,
  access: 'writable' | 'read-only',
): void {
  documentAccessStageId = stageId;
  documentAccessState = access;
  if (access === 'read-only') {
    if (pendingStageId === stageId) resetPendingChanges(stageId);
    return;
  }
  if (pendingStageId === stageId && pendingChanges.size > 0) schedulePendingSave();
}

/**
 * A write this client had already queued was refused because its grant is
 * read-only or has expired.
 *
 * Terminal by construction — a grant's capability is fixed for the session — so
 * this neither retries nor reports success: it logs ONCE, converts the session
 * to read-only (which drops the pending dirt and disarms the backoff timer), and
 * mirrors the fact into the viewer-access fields the UI reads. The first refusal
 * is what makes a session that reached this state self-correcting, instead of
 * re-issuing the same refused write on an ever-growing backoff.
 */
function noteGrantReadOnlyRefusal(stageId: string): void {
  if (stageDocumentWriteAccess(stageId) === 'read-only') return;
  log.warn(
    `Stage ${stageId} refused a document write because its editor grant is read-only or expired; this classroom is now read-only and its autosave is disabled.`,
  );
  applyStageDocumentWriteAccess(stageId, 'read-only');
  if (useStageStore.getState().stage?.id === stageId) {
    useStageStore.setState({ isOwner: false, readOnly: true });
  }
}

/** Test hook: forget the resolved standing and re-probe the grant cookie. */
export function resetStageDocumentWriteAccess(): void {
  documentAccessStageId = null;
  documentAccessState = 'writable';
  grantSessionProbe = null;
}

const DEPARTING_STAGE_RETRY_DELAY_MS = 100;

const SAVE_DEBOUNCE_MS = 500;
const SAVE_BACKOFF_MAX_MS = 30_000;
let consecutiveFlushFailures = 0;

function nextSaveDelayMs(): number {
  if (consecutiveFlushFailures === 0) return SAVE_DEBOUNCE_MS;
  return Math.min(SAVE_DEBOUNCE_MS * 2 ** consecutiveFlushFailures, SAVE_BACKOFF_MAX_MS);
}

function recordFlushOutcome(failed: boolean): void {
  consecutiveFlushFailures = failed ? consecutiveFlushFailures + 1 : 0;
}

function pendingChangeKey(change: PendingChange): string {
  return change.kind === 'scene' ? `scene:${change.sceneId}` : change.kind;
}

function cancelScheduledSave(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
}

function resetPendingChanges(stageId: string | null = null): void {
  cancelScheduledSave();
  pendingChanges.clear();
  pendingStageId = stageId;
  consecutiveFlushFailures = 0;
}

/**
 * Autosave holds (critical items ED-5 / ED-9, 27 Nov 2026): while a Stage holds one, its
 * debounced autosave arms no timer, so an intermediate state is never saved on its own:
 * - a rail drag (ED-5): the order mid-drag, before the drop is checked and maybe put back;
 * - a regeneration's restore window (ED-9): this tab's own write of the regenerated
 *   slide (the editor's text auto-height pass) would bump its revision and the
 *   «Restore previous» would be refused.
 * Only the debounce is held: an explicit drain (`flushStageSave`: an insertion or a
 * regeneration starting, the tab hiding or closing) still writes, so nothing is lost.
 * Releasing the last hold schedules whatever is pending.
 */
const autosaveHolds = new Map<string, number>();

export interface StageAutosaveHold {
  /** Lift the hold (idempotent) and schedule what is pending. */
  release(): void;
}

export function holdStageAutosave(stageId: string): StageAutosaveHold {
  autosaveHolds.set(stageId, (autosaveHolds.get(stageId) ?? 0) + 1);
  if (pendingStageId === stageId) cancelScheduledSave();
  let released = false;
  return {
    release() {
      if (released) return;
      released = true;
      const remaining = (autosaveHolds.get(stageId) ?? 1) - 1;
      if (remaining > 0) autosaveHolds.set(stageId, remaining);
      else autosaveHolds.delete(stageId);
      if (pendingStageId === stageId && pendingChanges.size > 0) schedulePendingSave();
    },
  };
}

/** True while a drag or a restore window holds the Stage's debounced autosave. */
export function isStageAutosaveHeld(stageId: string): boolean {
  return autosaveHolds.has(stageId);
}

function schedulePendingSave(): void {
  // Fail closed until this viewer is known to be allowed to write the document.
  // An unresolved grant session keeps its dirt recorded but arms no timer, so a
  // read-only Preview issues no request at all during the ownership window.
  if (!mayWriteStageDocument(pendingStageId)) return;
  // A drag or a restore window holds the debounce; its release schedules.
  if (pendingStageId && autosaveHolds.has(pendingStageId)) {
    cancelScheduledSave();
    return;
  }
  // Once a write has failed, keep the already-armed backoff timer. Streaming
  // chat mutations are already represented by the dirty descriptor; rearming
  // per delta would collapse the backoff to the base cadence or starve it.
  if (consecutiveFlushFailures > 0 && saveTimer) return;
  cancelScheduledSave();
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void flushStageSave().catch(() => {
      // flushStageSave logs once and retains the pending entries for retry.
    });
  }, nextSaveDelayMs());
}

function markPendingChanges(stageId: string | undefined, ...changes: PendingChange[]): void {
  if (!stageId || isStageDeleted(stageId)) return;
  // A resolved read-only classroom records nothing: the mark would only ever
  // become a refused request. An UNRESOLVED grant session still records (the
  // window must not cost an editable handoff its load-time work) — what it does
  // not do is schedule, which `schedulePendingSave` enforces below.
  if (stageDocumentWriteAccess(stageId) === 'read-only') return;
  if (pendingStageId !== stageId) resetPendingChanges(stageId);
  for (const change of changes) {
    if (
      change.kind === 'scene' &&
      regenerationLocks.has(regenerationLockKey(stageId, change.sceneId))
    ) {
      log.warn(
        `Scene ${change.sceneId} changed while it is being regenerated; the regenerated slide replaces it`,
      );
    }
    pendingRevision += 1;
    pendingChanges.set(pendingChangeKey(change), { change, revision: pendingRevision });
  }
  schedulePendingSave();
}

/**
 * Persistence seam for production code that must use the raw Zustand
 * setState API. Normal store actions mark their own logical changes.
 */
export function markStagePersistenceDirty(changes: PendingChange[]): void {
  markPendingChanges(useStageStore.getState().stage?.id, ...changes);
}

/**
 * Drop any pending persistence work for a deleted stage. Called by the stage
 * deletion path (which marks the deletion first, bumping the stage's deletion
 * epoch — see `lib/utils/deleted-stages.ts`) so a mutation still sitting in
 * the debounce window cannot flush after the delete and resurrect the removed
 * document. Work already outside the pending map — an in-flight flush round's
 * snapshot and the departing-stage snapshot held by `setStage` — is fenced by
 * the deletion-epoch checks in `persistDirtySnapshot` and the storage layer
 * instead.
 */
export function discardPendingStageChanges(stageId: string): void {
  if (pendingStageId === stageId) resetPendingChanges();
}

/**
 * Snapshot the logical changes a deletion is about to throw away: everything
 * still queued for the stage plus the in-flight flush round's dirt (whose
 * write the deletion fence will drop). Taken by the deletion path BEFORE the
 * deletion is marked, so a deletion that fails while the document still
 * exists can hand the snapshot back to `restorePendingStageChanges` — without
 * it, the pre-delete edits would silently live only in memory.
 *
 * A direct aggregate save (`saveToStorage`) in flight at this moment is
 * invisible here — it runs outside the pending map and the flush round.
 * `restorePendingStageChanges` closes that gap by re-marking the full
 * aggregate on top of this snapshot.
 */
export function snapshotPendingStageChangesForDeletion(stageId: string): PendingChange[] {
  const byKey = new Map<string, PendingChange>();
  if (flushInFlight?.stageId === stageId) {
    for (const { change } of flushInFlight.dirtySnapshot.values()) {
      byKey.set(pendingChangeKey(change), change);
    }
  }
  if (pendingStageId === stageId) {
    for (const { change } of pendingChanges.values()) {
      byKey.set(pendingChangeKey(change), change);
    }
  }
  return [...byKey.values()];
}

/**
 * Recovery path for a deletion that failed before removing the document:
 * put the discarded persistence work back on the retry path so it reaches
 * durability again through the normal scheduler. Only meaningful after the
 * deleted flag was lifted; no-ops when the store has since moved to another
 * stage (the departing-stage snapshot owns that world).
 *
 * The recovery set is the snapshot descriptors UNION a full re-mark of the
 * aggregate. The snapshot only sees scheduler-tracked dirt — the pending map
 * plus an in-flight flush round's descriptors. Direct aggregate saves
 * (`saveToStorage`: generation completion, server-restore hydration) are
 * tracked in neither: when the deletion epoch fences one mid-flight, its
 * content survives only in memory with no descriptor anywhere to restore,
 * and without a re-mark a later reload would lose it. Re-marking every
 * logical unit of the aggregate is the one recovery that cannot miss such
 * content: the next flush recaptures the CURRENT store state under the
 * CURRENT epoch, and that state necessarily contains whatever the fenced
 * aggregate save carried. The same recapture also covers edits attempted
 * DURING the deletion window (refused by `markPendingChanges`, hence in no
 * snapshot) — they, too, live in the current store state. Cost: one full
 * re-persist after a failed deletion, a rare path priced for correctness.
 *
 * Epoch note: the failed delete bumped the stage's deletion epoch, so every
 * write captured before it is permanently stale. Restoring here is still
 * safe: this function re-queues change DESCRIPTORS — the next flush round
 * captures a fresh snapshot of the CURRENT store state under the CURRENT
 * epoch. It never replays the pre-delete data capture, so the restored dirt
 * cannot be dropped as epoch-stale.
 */
export function restorePendingStageChanges(
  stageId: string,
  changes: readonly PendingChange[],
): void {
  const state = useStageStore.getState();
  if (state.stage?.id !== stageId) return;
  markPendingChanges(stageId, ...changes, ...fullAggregateChanges(state));
}

/**
 * Every logical unit of the aggregate, as change descriptors: the re-mark
 * that recaptures the CURRENT store state on the next flush. Shared by the
 * failed-deletion restore and the insertion-hold deferral of `saveToStorage`.
 */
function fullAggregateChanges(state: Pick<StageState, 'scenes'>): PendingChange[] {
  return [
    { kind: 'structure' },
    { kind: 'stage' },
    { kind: 'outline' },
    { kind: 'currentScene' },
    { kind: 'chats' },
    ...state.scenes.map((scene): PendingChange => ({ kind: 'scene', sceneId: scene.id })),
  ];
}

/** The empty store shape shared by every reset path (epoch bump included). */
function clearedStageState(state: Pick<StageState, 'generationEpoch'>) {
  return {
    stage: null,
    scenes: [],
    currentSceneId: null,
    chats: [],
    chatSnapshot: { sessions: [], restoreMarker: null },
    outlines: [],
    generationComplete: false,
    generationEpoch: state.generationEpoch + 1,
    generationStatus: 'idle' as const,
    currentGeneratingOrder: -1,
    failedOutlines: [],
    generatingOutlines: [],
  };
}

/**
 * Evict a deleted stage from the in-memory store. Called by the deletion path
 * after the cascade succeeds: a warm store would otherwise keep rendering the
 * deleted classroom from memory — `loadFromStorage` short-circuits on it, the
 * server-restore path never runs, and every edit is silently dropped (the
 * back-button-to-a-deleted-classroom trap). No-ops when the store has since
 * moved to another stage.
 */
export function clearStoreForDeletedStage(stageId: string): void {
  if (useStageStore.getState().stage?.id !== stageId) return;
  // Re-check the deleted flag at eviction time: if a same-id restore
  // completed (and unmarked the deletion) inside the cascade-tail window,
  // the warm state is the RESTORED classroom, not the deleted ghost —
  // clearing it would discard the restore and its post-restore edits.
  if (!isStageDeleted(stageId)) return;
  // Evict WITHOUT claiming a new load token (unlike clearStore): a load that
  // is parked on this very cascade's settlement — the mid-deletion warm
  // branch in `loadFromStorage` — must remain the current load so it can run
  // the cold reload that hands the emptied route to the server-restore path.
  // Ghost re-materialization by an in-flight load is prevented by the
  // read-side isStageDeleted re-checks before its store writes, not by token
  // invalidation.
  resetPendingChanges();
  useStageStore.setState((state) => clearedStageState(state));
  log.info('Evicted deleted stage from the store:', stageId);
}

export function claimStageSceneLoadToken(): StageSceneLoadToken {
  latestStageSceneLoadToken += 1;
  return latestStageSceneLoadToken;
}

export function isCurrentStageSceneLoadToken(token: StageSceneLoadToken): boolean {
  return token === latestStageSceneLoadToken;
}

type ToolbarState = 'design' | 'ai';

function mergeSceneContentForUpdate(
  current: SceneContent,
  incoming: SceneContent | undefined,
): SceneContent | undefined {
  if (!incoming) return incoming;
  if (current.type !== 'pbl' || incoming.type !== 'pbl') return incoming;
  const currentPBL = current as PBLContent;
  const incomingPBL = incoming as PBLContent;
  return {
    ...currentPBL,
    ...incomingPBL,
    ...(incomingPBL.projectV2 || !currentPBL.projectV2 ? {} : { projectV2: currentPBL.projectV2 }),
  };
}

interface StageState {
  // Stage info
  stage: Stage | null;

  // Scenes
  scenes: Scene[];
  currentSceneId: string | null;

  // Chats
  chats: ChatSession[];
  chatSnapshot: ChatStorageSnapshot;

  // Mode
  mode: StageMode;

  // UI state
  toolbarState: ToolbarState;

  // Transient generation state (not persisted)
  generatingOutlines: SceneOutline[];

  // Persisted outlines for resume-on-refresh
  outlines: SceneOutline[];

  // Persisted (with outlines): true once generation finished for this stage.
  // Gates resume-on-mount so an edited finished deck is not regenerated.
  generationComplete: boolean;

  /**
   * Viewer-facing ownership facts resolved from the stage-meta sidecar (the
   * reference's classroom access fields). Defaults are the upstream single-user
   * ones — `isOwner: true`, `readOnly: false` — so a course that was never
   * probed (no server sidecar row) stays editable exactly as before; the
   * sidecar probe overrides them when it answers. These are viewer-scoped and
   * deliberately NOT persisted with the document.
   */
  isOwner: boolean;
  readOnly: boolean;

  /**
   * Who produced the current outline ('client' absent / 'server-job'), written
   * by the workbench stage-freshness sync's delegated initial read. Absent
   * from the host's original store; the reference carries it so a server-owned
   * course can be told apart from a client-authored one.
   */
  outlineProducer: DocumentProducer | null;

  // Transient generation tracking (not persisted)
  generationEpoch: number;
  generationStatus: 'idle' | 'generating' | 'paused' | 'completed' | 'error';
  currentGeneratingOrder: number;
  failedOutlines: SceneOutline[];

  // Workbench canvas-freshness projections (Mono #1960 Part 2 port).
  // The workbench stage-freshness sync records the manifest this browser has
  // actually rendered (`serverManifestByStage`) and the store's save paths may
  // bump `stageSyncRequest` when a refused write must converge the baseline
  // before the next save is judged. Both are written by
  // `lib/workbench/use-workbench-session.ts` / future ownership slices; the
  // upstream host's own save paths do not consume them yet.
  serverManifestByStage: Record<string, StageManifest>;
  stageSyncRequest: number;

  // Actions
  setStage: (stage: Stage) => void;
  setScenes: (scenes: Scene[]) => void;
  addScene: (scene: Scene) => void;
  insertSceneAfter: (anchorSceneId: string, scene: Scene) => void;
  updateScene: (sceneId: string, updates: ScenePatch) => void;
  deleteScene: (sceneId: string) => void;
  setCurrentSceneId: (sceneId: string | null) => void;
  setChats: (chats: ChatSession[]) => void;
  setMode: (mode: StageMode) => void;
  setToolbarState: (state: ToolbarState) => void;
  setStageAgents: (configs: GeneratedAgentConfig[]) => void;
  /**
   * SATTS D-4b: the Stage-level narration reading mode (owners/editors). Only
   * the Stage document changes; audio becomes stale (reason `mode`) and is
   * regenerated by the next explicit pass, never at playback.
   */
  setSpeechReadingMode: (mode: 'natural' | 'accessible') => void;
  setGeneratingOutlines: (outlines: SceneOutline[]) => void;
  setOutlines: (outlines: SceneOutline[]) => void;
  setGenerationComplete: (complete: boolean) => void;
  /** Mark generation complete iff every outline has a scene and none failed. */
  markGenerationCompleteIfDone: () => void;
  /**
   * Apply the stage-meta sidecar's per-viewer facts. `readOnly` follows the
   * reference's classroom rule: a visitor who is not the owner gets a
   * read-only classroom.
   */
  setViewerAccess: (access: { isOwner: boolean; stageId?: string }) => void;
  setGenerationStatus: (status: 'idle' | 'generating' | 'paused' | 'completed' | 'error') => void;
  setCurrentGeneratingOrder: (order: number) => void;
  bumpGenerationEpoch: () => void;
  addFailedOutline: (outline: SceneOutline) => void;
  clearFailedOutlines: () => void;
  retryFailedOutline: (outlineId: string) => void;

  // Getters
  getCurrentScene: () => Scene | null;
  getSceneById: (sceneId: string) => Scene | null;
  getSceneIndex: (sceneId: string) => number;

  // Storage
  saveToStorage: () => Promise<boolean>;
  loadFromStorage: (stageId: string, loadToken?: StageSceneLoadToken) => Promise<void>;
  clearStore: () => void;
}

function isDeckComplete({
  outlines,
  scenes,
  failedOutlines,
}: Pick<StageState, 'outlines' | 'scenes' | 'failedOutlines'>): boolean {
  return (
    outlines.length > 0 &&
    failedOutlines.length === 0 &&
    outlines.every((o) => scenes.some((s) => s.order === o.order))
  );
}

type StagePersistenceSnapshot = Pick<
  StageState,
  | 'stage'
  | 'scenes'
  | 'currentSceneId'
  | 'chats'
  | 'chatSnapshot'
  | 'outlines'
  | 'generationComplete'
>;

function persistenceSnapshot(state: StageState): StagePersistenceSnapshot {
  const { stage, scenes, currentSceneId, chats, chatSnapshot, outlines, generationComplete } =
    state;
  return { stage, scenes, currentSceneId, chats, chatSnapshot, outlines, generationComplete };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * A write the route refused as read-only. Propagated as an OUTCOME rather than
 * thrown, for the same reason `'stale-dropped'` is: callers must be able to
 * tell "refused, permanently" from both a verified write and a retryable
 * failure. It is neither — nothing landed, and nothing may be retried.
 */
type ReadOnlyRefusedSave = 'read-only-refused';

async function persistDirtySnapshot(
  stageId: string,
  dirtySnapshot: ReadonlyMap<string, PendingEntry>,
  snapshot: StagePersistenceSnapshot,
  capturedEpoch: number,
): Promise<Set<string> | StaleDroppedSave | ReadOnlyRefusedSave | RevisionConflictSave> {
  if (!snapshot.stage) return new Set();
  // A stale capture is dropped, not retried: this covers snapshots that
  // escaped `discardPendingStageChanges` because they already left the
  // pending map (an in-flight flush round, or the departing-stage retry in
  // setStage). `capturedEpoch` is the deletion epoch recorded when `snapshot`
  // was taken; a deletion after that moment permanently invalidates this
  // write, even if a same-id restore has since lifted the deleted flag.
  if (isStageWriteStale(stageId, capturedEpoch)) return 'stale-dropped';
  stageStorageModulePromise ??= import('@/lib/utils/stage-storage');
  const { saveStageDataIncremental } = await stageStorageModulePromise;
  // Only terminal grant refusals are absorbed into an outcome here; every
  // other failure keeps throwing, so a genuinely transient error still
  // reaches the retry path untouched.
  const result = await saveStageDataIncremental(
    stageId,
    [...dirtySnapshot.values()].map(({ change }) => change),
    {
      stage: snapshot.stage,
      scenes: snapshot.scenes,
      currentSceneId: snapshot.currentSceneId,
      chats: snapshot.chats,
      chatSnapshot: snapshot.chatSnapshot,
      outline: {
        outlines: snapshot.outlines,
        generationComplete: snapshot.generationComplete,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    },
    capturedEpoch,
  ).catch((error: unknown) => {
    if (isTerminalGrantDocumentRefusal(error)) return 'read-only-refused' as const;
    const conflict = revisionConflictOf(error);
    if (conflict) return conflict;
    throw error;
  });
  // A stale drop persisted nothing, and also leaves nothing to retry: the
  // fence is permanent for this capture (the deletion epoch outlives any
  // restore). What a failed delete restores is scoped to what the deletion
  // path snapshotted — the pending map plus an in-flight flush round's dirt;
  // a departing-stage snapshot is outside that capture and is dropped by
  // design (navigation is not a durability barrier — see setStage).
  // The status is PROPAGATED, not folded into an
  // empty failure set, because callers must be able to tell "verified write"
  // from "fenced drop": success bookkeeping (the chatSnapshot rebind in
  // startFlushRound) after a drop would bind the baseline to chats that never
  // landed. Pending-map handling may still treat a drop as "no failures" —
  // the revision guards keep any restored (re-queued) descriptors, since
  // restores mint fresh revisions.
  if (result === 'stale-dropped') return 'stale-dropped';
  if (result === 'read-only-refused') return 'read-only-refused';
  if (result && typeof result === 'object' && 'kind' in result) return result;
  return new Set(
    ((result as { failedChanges?: PendingChange[] } | undefined)?.failedChanges ?? []).map(
      pendingChangeKey,
    ),
  );
}

const useStageStoreBase = create<StageState>()((set, get) => ({
  // Initial state
  stage: null,
  scenes: [],
  currentSceneId: null,
  chats: [],
  chatSnapshot: { sessions: [], restoreMarker: null },
  mode: 'playback',
  toolbarState: 'ai',
  generatingOutlines: [],
  outlines: [],
  generationComplete: false,
  outlineProducer: null,
  isOwner: true,
  readOnly: false,
  generationEpoch: 0,
  generationStatus: 'idle' as const,
  currentGeneratingOrder: -1,
  failedOutlines: [],
  serverManifestByStage: {},
  stageSyncRequest: 0,

  // Actions
  setStage: (stage) => {
    claimStageSceneLoadToken();
    const departingState = get();
    if (
      departingState.stage?.id &&
      pendingStageId === departingState.stage.id &&
      pendingChanges.size > 0 &&
      // Navigating away from a classroom this viewer may not write must not
      // turn parked dirt into the one request that escapes the gate.
      mayWriteStageDocument(departingState.stage.id)
    ) {
      const departingStageId = departingState.stage.id;
      const departingDirty = new Map(pendingChanges);
      const departingSnapshot = persistenceSnapshot(departingState);
      // The deletion epoch travels with the snapshot: a deletion during the
      // retry window permanently invalidates both attempts, even if a
      // same-id restore lands before the retry fires.
      const departingEpoch = stageDeletionEpoch(departingStageId);
      /**
       * Navigation is intentionally not a durability barrier. The immutable
       * departing snapshot is attempted immediately, retried once after a
       * short delay, then logged and dropped so it cannot leak into the next
       * document or block navigation indefinitely.
       */
      void (async () => {
        let lastFailedKeys = new Set<string>();
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            const result = await persistDirtySnapshot(
              departingStageId,
              departingDirty,
              departingSnapshot,
              departingEpoch,
            );
            // A fenced drop has nothing to retry: the deletion epoch outlives
            // any restore, so the retry would be dropped identically. This
            // departing snapshot is NOT covered by the deletion path's
            // failed-delete restore (that restore is scoped to the pending
            // map and an in-flight flush round, which this dirt already
            // left) — on a failed delete it is fenced and dropped, an
            // accepted consequence of navigation not being a durability
            // barrier.
            if (result === 'stale-dropped') return;
            if (result === 'read-only-refused') {
              noteGrantReadOnlyRefusal(departingStageId);
              return;
            }
            if ('kind' in result) {
              // The departing Stage is no longer in the store: its conflicted
              // Scenes are simply not written (the server copy stands).
              log.warn(
                `Departing stage ${departingStageId}: ${result.code}; its unsaved slide changes were not written`,
              );
              return;
            }
            lastFailedKeys = result;
            if (lastFailedKeys.size === 0) return;
          } catch (error) {
            if (attempt === 1) throw error;
          }
          await delay(DEPARTING_STAGE_RETRY_DELAY_MS);
        }
        log.warn(
          `Departing stage ${departingStageId} dropped failed changes after one retry: ${[...lastFailedKeys].join(', ')}`,
        );
      })().catch((error) => {
        log.error(
          `Failed to flush departing stage ${departingStageId} after one retry; changes were dropped:`,
          error,
        );
      });
    }
    resetPendingChanges(stage.id);
    set((s) => ({
      stage,
      scenes: [],
      currentSceneId: null,
      chats: [],
      chatSnapshot: { sessions: [], restoreMarker: null },
      generationComplete: false,
      generationEpoch: s.generationEpoch + 1,
    }));
    markPendingChanges(stage.id, { kind: 'structure' }, { kind: 'stage' });
  },

  setScenes: (scenes) => {
    // Funnel through migrateScene so any incoming slide content lacking
    // a schemaVersion (API / snapshot / legacy) is normalized once at
    // the store boundary.
    const migrated = scenes.map(migrateScene);
    const previousCurrentSceneId = get().currentSceneId;
    const currentSceneId =
      !previousCurrentSceneId && migrated.length > 0 ? migrated[0].id : previousCurrentSceneId;
    set({ scenes: migrated, currentSceneId });
    markPendingChanges(
      get().stage?.id,
      { kind: 'structure' },
      ...(currentSceneId !== previousCurrentSceneId
        ? ([{ kind: 'currentScene' }] as PendingChange[])
        : []),
    );
  },

  addScene: (scene) => {
    const currentStage = get().stage;
    // Ignore scenes from different stages (prevents race condition during generation)
    if (!currentStage || scene.stageId !== currentStage.id) {
      log.warn(
        `Ignoring scene "${scene.title}" - stageId mismatch (scene: ${scene.stageId}, current: ${currentStage?.id})`,
      );
      return;
    }
    // Before anything else: a scene whose media was stored while it was still
    // being built carries placeholders that already have allocated ids waiting
    // for them. Applying them here, ahead of the structure mark below, is what
    // keeps the placeholder out of the scene's very first save.
    reconcileSceneMediaAllocations(scene);
    const scenes = [...get().scenes, migrateScene(scene)];
    // Remove the matching outline from generatingOutlines (match by order)
    const generatingOutlines = get().generatingOutlines.filter((o) => o.order !== scene.order);
    // Auto-switch from pending page to the newly generated scene
    const shouldSwitch = get().currentSceneId === PENDING_SCENE_ID;
    set({
      scenes,
      generatingOutlines,
      ...(shouldSwitch ? { currentSceneId: scene.id } : {}),
    });
    markPendingChanges(
      currentStage.id,
      { kind: 'structure' },
      ...(shouldSwitch ? ([{ kind: 'currentScene' }] as PendingChange[]) : []),
    );
  },

  insertSceneAfter: (anchorSceneId, scene) => {
    // Pro mode slide management entry point — inserts after the anchor and
    // rebalances `order` so PPTX export / array position stay consistent.
    // Regeneration is gated by the regen lease, so no outline matcher is
    // racing us here; cross-tab `order` collisions are last-write-wins.
    const currentStage = get().stage;
    if (!currentStage || scene.stageId !== currentStage.id) {
      log.warn(
        `insertSceneAfter ignored "${scene.title}" - stageId mismatch (scene: ${scene.stageId}, current: ${currentStage?.id})`,
      );
      return;
    }
    const current = get().scenes;
    const anchorIndex = current.findIndex((s) => s.id === anchorSceneId);
    const insertIndex = anchorIndex < 0 ? current.length : anchorIndex + 1;
    const migrated = migrateScene(scene);
    const next = [...current.slice(0, insertIndex), migrated, ...current.slice(insertIndex)];
    const rebalanced = next.map((s, i) => (s.order === i + 1 ? s : { ...s, order: i + 1 }));
    set({ scenes: rebalanced });
    markPendingChanges(currentStage.id, { kind: 'structure' });
  },

  updateScene: (sceneId, updates) => {
    const scenes = get().scenes.map((scene) => {
      if (scene.id !== sceneId) return scene;
      const content = mergeSceneContentForUpdate(scene.content, updates.content) ?? scene.content;
      // Rebind `type` to the merged content's kind (a type-only patch can no
      // longer desync the discriminant from the content).
      return makeScene({ ...scene, ...updates }, content);
    });
    set({ scenes });
    markPendingChanges(get().stage?.id, { kind: 'scene', sceneId });
  },

  deleteScene: (sceneId) => {
    // A deck that is complete right now (every outline has a scene) stays
    // complete after a deletion. Capture that BEFORE removing the scene so the
    // completion (end) page and resume-suppression survive even for decks whose
    // generationComplete flag was never recorded — e.g. generated before the
    // flag existed, or edited without a reload so loadFromStorage's self-heal
    // never ran. Without this, the deletion breaks the scenes===outlines count
    // and the "Course complete" page disappears.
    const state = get();
    const wasComplete = !state.generationComplete && isDeckComplete(state);

    const scenes = state.scenes.filter((scene) => scene.id !== sceneId);
    const currentSceneId = get().currentSceneId;
    const provisionalAfter = state.stage ? { stage: state.stage, scenes } : null;
    const beforeRefs = collectStageAssetRefs(
      state.stage ? { stage: state.stage, scenes: state.scenes } : null,
      { mediaRows: [], audioRows: [] },
    );
    const afterRefs = collectStageAssetRefs(provisionalAfter, { mediaRows: [], audioRows: [] });
    const detachedRefs = new Set(
      [...beforeRefs.referenced].filter((ref) => !afterRefs.referenced.has(ref)),
    );
    let nextStage = state.stage;
    if (nextStage?.videoManifest && detachedRefs.size > 0) {
      const nextManifest = Object.fromEntries(
        Object.entries(nextStage.videoManifest).filter(([ref]) => !detachedRefs.has(ref)),
      );
      if (Object.keys(nextManifest).length !== Object.keys(nextStage.videoManifest).length) {
        nextStage = { ...nextStage, videoManifest: nextManifest };
      }
    }

    // If deleted scene was current, select next or previous
    if (currentSceneId === sceneId) {
      const index = get().getSceneIndex(sceneId);
      const newIndex = index < scenes.length ? index : scenes.length - 1;
      set({
        stage: nextStage,
        scenes,
        currentSceneId: scenes[newIndex]?.id || null,
      });
    } else {
      set({ stage: nextStage, scenes });
    }

    if (wasComplete) get().setGenerationComplete(true);

    markPendingChanges(
      get().stage?.id,
      { kind: 'structure' },
      ...(nextStage !== state.stage ? ([{ kind: 'stage' }] as PendingChange[]) : []),
      ...(currentSceneId === sceneId ? ([{ kind: 'currentScene' }] as PendingChange[]) : []),
    );
  },

  setCurrentSceneId: (sceneId) => {
    set({ currentSceneId: sceneId });
    markPendingChanges(get().stage?.id, { kind: 'currentScene' });
  },

  setChats: (chats) => {
    set({ chats });
    markPendingChanges(get().stage?.id, { kind: 'chats' });
  },

  setMode: (mode) => {
    const previousMode = get().mode;
    set({ mode });

    if (previousMode === 'edit' && mode !== 'edit') {
      useCanvasStore.getState().resetCanvasState();
    }
  },

  setToolbarState: (toolbarState) => set({ toolbarState }),

  setSpeechReadingMode: (mode) => {
    const stage = get().stage;
    if (!stage) return;
    const next = { ...stage };
    if (mode === 'accessible') next.speechReadingMode = 'accessible';
    else delete next.speechReadingMode;
    set({ stage: next });
    markPendingChanges(stage.id, { kind: 'stage' });
  },

  setStageAgents: (configs) => {
    const stage = get().stage;
    if (!stage) return;
    set({ stage: { ...stage, generatedAgentConfigs: configs } });
    // The roster is part of the stage document — persistence rides the shared
    // pending-change scheduler like every other stage mutation. The registry
    // and selection updates below are synchronous in-memory mirrors only.
    markPendingChanges(stage.id, { kind: 'stage' });
    applyGeneratedAgentsToRegistry(stage.id, configs);
    // Selection mirror honors provenance (same semantics as
    // restoreAgentSelection): a stage-derived selection tracks the roster
    // wholesale; a user's explicit auto choice is handled by cases below. A
    // user-set preset selection references non-generated agents only, so a
    // roster edit does not concern it.
    const settings = useSettingsStore.getState();
    const nextRosterIds = configs.map((a) => a.id);
    if (!settings.agentSelectionIsUserSet) {
      settings.setSelectedAgentIds(nextRosterIds);
    } else if (settings.agentMode === 'auto') {
      // The AgentBar's auto toggle snapshots the whole roster as the user's
      // selection, so "selection === pre-edit full roster" means the intent
      // was "everyone", not "this exact subset" — keep tracking the roster
      // wholesale (newcomers included). A genuine subset is only narrowed:
      // departed agents are dropped, newcomers are never auto-selected.
      const previousRosterIds = new Set((stage.generatedAgentConfigs ?? []).map((a) => a.id));
      const selectionWasFullRoster =
        settings.selectedAgentIds.length > 0 &&
        settings.selectedAgentIds.length === previousRosterIds.size &&
        settings.selectedAgentIds.every((id) => previousRosterIds.has(id));
      const rosterIds = new Set(nextRosterIds);
      const retained = selectionWasFullRoster
        ? nextRosterIds
        : settings.selectedAgentIds.filter((id) => rosterIds.has(id));
      if (retained.length === 0) {
        // Narrowed to nothing (every pick left the roster, or the roster was
        // rebuilt). `restoreAgentSelection` refuses an empty user-set
        // selection (`length > 0` gate) and falls back to the stage-derived
        // full roster — mirror that here instead of running the classroom
        // with zero agents until reload.
        settings.setSelectedAgentIds(nextRosterIds);
        settings.setAgentSelectionIsUserSet(false);
      } else if (
        retained.length !== settings.selectedAgentIds.length ||
        retained.some((id, index) => id !== settings.selectedAgentIds[index])
      ) {
        settings.setSelectedAgentIds(retained);
      }
    }
  },

  setGeneratingOutlines: (generatingOutlines) => set({ generatingOutlines }),

  setOutlines: (outlines) => {
    set({ outlines });
    markPendingChanges(get().stage?.id, { kind: 'outline' });
  },

  setGenerationComplete: (generationComplete) => {
    set({ generationComplete });
    // Final scenes and the completion barrier commit in the same aggregate write.
    void get().saveToStorage();
  },

  markGenerationCompleteIfDone: () => {
    const { outlines, scenes, failedOutlines, generationComplete } = get();
    if (generationComplete) return;
    if (isDeckComplete({ outlines, scenes, failedOutlines })) get().setGenerationComplete(true);
  },

  setViewerAccess: ({ isOwner, stageId }) => {
    const currentStageId = get().stage?.id;
    // The probe may answer before the document has landed in the store; the
    // viewer-facing fields still belong to the stage it was asked about.
    if (!stageId || !currentStageId || stageId === currentStageId) {
      set({ isOwner, readOnly: !isOwner });
    }
    const target = stageId ?? currentStageId;
    // The same answer that decides the read-only UI decides whether the
    // document may be written — this is where a grant session's persistence
    // window closes, one way or the other.
    if (target) applyStageDocumentWriteAccess(target, isOwner ? 'writable' : 'read-only');
  },

  setGenerationStatus: (generationStatus) => set({ generationStatus }),

  setCurrentGeneratingOrder: (currentGeneratingOrder) => set({ currentGeneratingOrder }),

  bumpGenerationEpoch: () => set((s) => ({ generationEpoch: s.generationEpoch + 1 })),

  addFailedOutline: (outline) => {
    const existed = get().failedOutlines.some((o) => o.id === outline.id);
    if (existed) return;
    set({ failedOutlines: [...get().failedOutlines, outline] });
  },

  clearFailedOutlines: () => set({ failedOutlines: [] }),

  retryFailedOutline: (outlineId) => {
    set({
      failedOutlines: get().failedOutlines.filter((o) => o.id !== outlineId),
    });
  },

  // Getters
  getCurrentScene: () => {
    const { scenes, currentSceneId } = get();
    if (!currentSceneId) return null;
    return scenes.find((s) => s.id === currentSceneId) || null;
  },

  getSceneById: (sceneId) => {
    return get().scenes.find((s) => s.id === sceneId) || null;
  },

  getSceneIndex: (sceneId) => {
    return get().scenes.findIndex((s) => s.id === sceneId);
  },

  // Storage methods. Returns true on a verified write so callers that gate on
  // durability (e.g. setGenerationComplete) can avoid recording state that
  // outruns the scene data.
  saveToStorage: () => {
    const { stage, scenes, currentSceneId, chats, chatSnapshot, outlines, generationComplete } =
      get();
    if (!stage?.id) {
      log.warn('Cannot save: stage.id is required');
      return Promise.resolve(false);
    }
    // The aggregate save bypasses the pending map entirely, so the scheduler
    // gate above cannot see it. Both of its load-time callers — the
    // generation-complete self-heal in `loadFromStorage` and the server-restore
    // apply in `applyClassroomStageAndScenes` — fire during a read-only
    // Preview's load, and each would otherwise be a refused document write.
    if (!mayWriteStageDocument(stage.id)) {
      log.info(`Skipping save for ${stage.id}: this classroom is not writable by this viewer`);
      return Promise.resolve(false);
    }
    // An AI slide insertion holds this Stage's writes (plan §5.1 API 5): no
    // direct write may start until it releases. The aggregate is re-marked
    // instead, so the normal flush writes the CURRENT state after the release.
    if (insertionWriteHolds.has(stage.id)) {
      markPendingChanges(stage.id, ...fullAggregateChanges(get()));
      log.info(`Deferred the aggregate save of ${stage.id}: a slide insertion holds its writes`);
      return Promise.resolve(false);
    }

    const stageId = stage.id;
    const save = (async (): Promise<boolean> => {
      // Epoch captured with the state read above: a deletion during the PBL
      // preparation await below permanently invalidates this write.
      const capturedEpoch = stageDeletionEpoch(stage.id);
      const pendingAtStart = new Map(pendingChanges);
      try {
        const persistedScenes = await preparePBLScenesForDocumentPersistence(stage.id, scenes);
        const { saveStageData } = await import('@/lib/utils/stage-storage');
        const result = await saveStageData(
          stage.id,
          {
            stage,
            scenes: persistedScenes,
            currentSceneId,
            chats,
            chatSnapshot,
            outline: {
              outlines,
              generationComplete,
              createdAt: Date.now(),
              updatedAt: Date.now(),
            },
          },
          capturedEpoch,
        );

        // An epoch-stale drop persisted nothing: skip every piece of success
        // bookkeeping. The chatSnapshot must not rebind to a snapshot that
        // never landed, and the pending map must keep its dirt (the deletion
        // path owns its discard/restore). Report the write as not durable.
        if (result === 'stale-dropped') {
          log.info(`Save dropped by deletion fence for stage ${stage.id}; nothing persisted`);
          return false;
        }

        const failedKeys = new Set((result?.failedChanges ?? []).map(pendingChangeKey));
        if (
          failedKeys.has('chats') &&
          pendingStageId === stage.id &&
          !pendingChanges.has('chats') &&
          get().stage?.id === stage.id &&
          get().chats === chats
        ) {
          markPendingChanges(stage.id, { kind: 'chats' });
        }
        // Bind future saves to the exact chat snapshot this successful write
        // represented. Keep the restore marker unchanged: a stale no-op after a
        // restore must remain stale until the editor reloads.
        if (!failedKeys.has('chats') && get().stage?.id === stage.id && get().chats === chats) {
          set({
            chatSnapshot: {
              sessions: structuredClone(chats),
              restoreMarker: chatSnapshot.restoreMarker,
            },
          });
        }
        if (pendingStageId === stage.id) {
          for (const [key, entry] of pendingAtStart) {
            if (!failedKeys.has(key) && pendingChanges.get(key)?.revision === entry.revision) {
              pendingChanges.delete(key);
            }
          }
          if (pendingChanges.size === 0) cancelScheduledSave();
          else schedulePendingSave();
        }

        return true;
      } catch (error) {
        if (isTerminalGrantDocumentRefusal(error)) {
          noteGrantReadOnlyRefusal(stage.id);
          return false;
        }
        log.error('Failed to save to storage:', error);
        return false;
      }
    })();
    // Registered in the same synchronous turn as the call, before anything
    // else can run: a Stage-wide durability proof sees this write from its
    // first await until it settles (plan §5.1 API 2).
    trackDirectDocumentSave(stageId, save);
    return save;
  },

  loadFromStorage: async (stageId: string, loadToken?: StageSceneLoadToken) => {
    try {
      const token = loadToken ?? claimStageSceneLoadToken();
      // Deletion handling keys on stage IDENTITY alone, deliberately BEFORE
      // any scene-count shortcut: a warm ghost of a deleted classroom with
      // zero scenes (a scene-less stage whose cascade failed after removing
      // the document, so the eviction never ran) is still a ghost. Skipping
      // the settlement handling for it would leave the ghost in the store
      // after the cold load finds nothing, and the classroom loader's
      // server-fallback gate (`!getCurrentStage()`) would then never restore
      // the route — the same silently-uneditable trap as the scened case.
      const currentState = get();
      if (currentState.stage?.id === stageId) {
        if (!isStageDeleted(stageId)) {
          // Skip the IndexedDB load if the store already has this stage with
          // scenes (e.g. navigated from generation-preview with fresh
          // in-memory data). A zero-scene warm copy is not worth keeping:
          // fall through to the cold load, which simply re-reads the document.
          if (currentState.scenes.length > 0) {
            log.info('Stage already loaded in memory, skipping IndexedDB load:', stageId);
            return;
          }
        } else {
          // While the deletion cascade is still unsettled, neither branch can
          // be taken yet: on failure the warm state (plus the pending dirt the
          // failure path restores) is the only copy of the pre-delete edits and
          // must be KEPT, while on success the ghost must be discarded for a
          // cold reload. Completing the load NOW would expose the classroom
          // inside that window — edits would be refused by markPendingChanges
          // (recovered only via the failure path's full-aggregate re-mark; on
          // success they are wiped with the eviction), and on success the
          // settlement eviction would blank an already-completed route with
          // nothing left to trigger a reload. So park until the outcome is
          // known, then branch.
          // No deadlock: this load holds no document lock while parked, and
          // the cascade never waits on a load to settle.
          if (isStageDeletionInFlight(stageId)) {
            log.info('Warm stage is mid-deletion; waiting for the cascade to settle:', stageId);
            await stageDeletionSettled(stageId);
            // Settlement can resolve long after the user navigated elsewhere;
            // the usual token discipline keeps this parked load from touching
            // the store the newer navigation now owns. (The success-path
            // eviction deliberately does NOT claim a token, so it cannot trip
            // this guard — see clearStoreForDeletedStage.)
            if (!isCurrentStageSceneLoadToken(token)) {
              log.info('Newer stage load started during deletion settlement, skipping:', stageId);
              return;
            }
            if (!isStageDeleted(stageId)) {
              // The deletion failed before removing the document and lifted the
              // flag: the warm state IS the live classroom again (the failure
              // path re-queued the discarded dirt before settling) — keep it.
              // Mirror of the success-path identity guard below: a tokenless
              // store writer (applyClassroomStageAndScenes via a database
              // import) can replace the stage during the park without claiming
              // the load token, and then there is no warm state of THIS stage
              // left to keep — fall through to the cold load instead of
              // reporting a classroom the store no longer holds as live.
              if (get().stage?.id === stageId) {
                log.info('Deletion failed; keeping warm stage state:', stageId);
                return;
              }
              log.info(
                'Deletion failed but the store no longer holds the parked stage; reloading:',
                stageId,
              );
            }
            // Deletion succeeded: the settlement eviction has cleared the warm
            // ghost (it runs synchronously before this microtask resumes).
            // Fall through to the settled-deleted handling below and run the
            // full cold load so the server-restore path can recover the route.
          }
          // The warm copy is a ghost of a DELETED classroom whose deletion has
          // SETTLED with the document removed (deletion evicts the store, but a
          // partially failed cascade — or any future caller — can leave one).
          // Short-circuiting here would starve the restore path: the classroom
          // loader's server-fallback gate checks `getCurrentStage()`, so a warm
          // ghost renders a fully editable classroom whose every edit is
          // silently dropped. Discard the ghost (without claiming a new load
          // token — the caller's token must stay current) and fall through to a
          // full load, which finds no local data and lets the server-restore
          // path run and lift the deletion. (Skipped when a failed deletion
          // lifted the flag above: the document still exists, so the cold load
          // below simply re-reads it.)
          if (isStageDeleted(stageId)) {
            log.info('Warm stage is deleted; discarding ghost and reloading:', stageId);
            if (get().stage?.id === stageId) {
              resetPendingChanges();
              set((s) => clearedStageState(s));
            }
          }
        }
      }

      const { loadStageData } = await import('@/lib/utils/stage-storage');
      const data = await loadStageData(stageId);

      const outlinesRecord = data?.outline;
      const outlines = outlinesRecord?.outlines || [];
      const persistedComplete = outlinesRecord?.generationComplete ?? false;

      if (data) {
        // Normalize legacy slide content (missing schemaVersion) at the load
        // boundary, same as setScenes/addScene — IndexedDB snapshots predate
        // the schema field, so they must be migrated on the way in.
        const migrated = await hydratePBLScenesFromRuntime(stageId, data.scenes.map(migrateScene));
        if (!isCurrentStageSceneLoadToken(token)) {
          log.info('Newer stage load started during IndexedDB hydration, skipping load:', stageId);
          return;
        }
        const latestState = get();
        if (latestState.stage?.id === stageId && latestState.scenes.length > 0) {
          log.info('Stage appeared in memory during IndexedDB hydration, skipping load:', stageId);
          return;
        }
        // Read-side mirror of the write fence's "re-check immediately before
        // landing": in lock-free environments `loadStageData` can read the
        // document mid-cascade, before `deleteDocument` lands. Landing that
        // read would re-materialize a ghost of the deleted classroom (whose
        // edits `markPendingChanges` refuses) until the eviction blanks it.
        if (isStageDeleted(stageId)) {
          log.info('Stage was deleted during hydration, skipping load:', stageId);
          return;
        }

        // Self-heal decks generated before generationComplete was tracked: if
        // every outline already has a matching scene and none failed,
        // generation must have finished, so treat the deck as complete and
        // persist the flag. This prevents a pre-existing finished deck from
        // regenerating a slide the user deletes before the flag was ever
        // recorded.
        //
        // Matching is by `order`, consistent with the rest of the resume
        // pipeline. For a never-edited deck order is a faithful key; the only
        // way it diverges is Pro-mode insert/reorder, which is blocked while
        // outlines are still pending (see stage-mode edit gating), so an
        // interrupted deck cannot be edited into a false "all materialized".
        const inMemoryState = get();
        const failedOutlines =
          inMemoryState.stage?.id === stageId ? inMemoryState.failedOutlines : [];
        const generationComplete =
          persistedComplete ||
          isDeckComplete({
            outlines,
            scenes: migrated,
            failedOutlines,
          });
        set({
          stage: data.stage,
          scenes: migrated,
          currentSceneId: data.currentSceneId,
          chats: data.chats,
          chatSnapshot: data.chatSnapshot ?? { sessions: [], restoreMarker: undefined },
          outlines,
          generationComplete,
          // Compute generatingOutlines from persisted outlines minus completed
          // scenes. Once generation is complete the deck is frozen for editing,
          // so an orphaned outline (e.g. from a deleted slide) must NOT surface
          // as a pending placeholder or drive resume regeneration.
          generatingOutlines: generationComplete
            ? []
            : outlines.filter((o) => !migrated.some((s) => s.order === o.order)),
          // `mode` is transient UI state, not persisted with the stage.
          // Reset to 'playback' on every load so SPA navigation between
          // classrooms doesn't carry Pro-mode state across — e.g. user
          // enters edit in A, navigates to B → B was inheriting
          // mode='edit'. Refresh already reset via initial store value;
          // this normalises the SPA path to match.
          mode: 'playback',
        });
        // Bound in the same synchronous step as the content, under the same
        // load token: the revisions describe exactly what was just applied.
        if (data.sceneRevs) bindStageSceneRevs(stageId, data.sceneRevs);
        else clearStageSceneRevs(stageId);
        resetPendingChanges(stageId);
        if (generationComplete && !persistedComplete) void get().saveToStorage();
        log.info('Loaded from storage:', stageId);
      } else {
        log.warn('No data found for stage:', stageId);
      }
    } catch (error) {
      log.error('Failed to load from storage:', error);
      throw error;
    }
  },

  clearStore: () => {
    claimStageSceneLoadToken();
    resetPendingChanges();
    set((s) => clearedStageState(s));
    log.info('Store cleared');
  },
}));

export const useStageStore = createSelectors(useStageStoreBase);

// ==================== Debounced Save ====================

const MAX_FLUSH_DRAIN_ROUNDS = 20;

function startFlushRound(): FlushRound | null {
  if (flushInFlight) return flushInFlight;
  if (!pendingStageId || pendingChanges.size === 0) return null;

  const stageId = pendingStageId;
  // The single choke point every flush path funnels through — the debounce
  // timer, an explicit drain, and the visibilitychange/beforeunload kick alike.
  if (!mayWriteStageDocument(stageId)) return null;
  // A slide regeneration holds this Stage's writes until it settles; its
  // release schedules what was held.
  if (regenerationBarriers.has(stageId)) return null;
  const dirtySnapshot = new Map(pendingChanges);
  const state = useStageStore.getState();
  if (state.stage?.id !== stageId) {
    resetPendingChanges(state.stage?.id ?? null);
    return null;
  }
  const snapshot = persistenceSnapshot(state);
  // Capture the deletion epoch WITH the data snapshot: the pair is what the
  // storage layer validates immediately before each write.
  const capturedEpoch = stageDeletionEpoch(stageId);

  const run = (async () => {
    try {
      const result = await persistDirtySnapshot(stageId, dirtySnapshot, snapshot, capturedEpoch);
      // Terminal: nothing landed and nothing may be retried. Reported as an
      // empty failure set so the drain stops cleanly, but taken through the
      // refusal handler (which discards the dirt and disarms the timer) and
      // deliberately NOT through the success bookkeeping below — a chatSnapshot
      // rebind here would mark chats durable that the route refused.
      if (result === 'read-only-refused') {
        noteGrantReadOnlyRefusal(stageId);
        recordFlushOutcome(false);
        return new Set<string>();
      }
      // The server refused on its revision precondition: those Scenes were
      // changed elsewhere (409) or this tab has no revisions for the Stage
      // (428). Terminal for them — never retried as-is: the server copy
      // replaces the local one, their pending entries are dropped, and the
      // rest of the queue is retried by the finally below.
      if (typeof result === 'object' && 'kind' in result) {
        recordFlushOutcome(false);
        return reconcileRevisionConflict(stageId, result, dirtySnapshot);
      }
      // A fenced drop persisted nothing. For the pending map that is
      // equivalent to "no failures" (nothing to retry; the deletion path owns
      // the discard/restore, and restored descriptors survive the clearing
      // loop below via their fresh revisions). The chat success bookkeeping
      // below is NOT equivalent: rebinding chatSnapshot to chats that never
      // landed would make the next saveChatSessions no-op-skip them as
      // already durable and corrupt the cross-tab conflict baseline — mirror
      // of the stale-dropped handling in saveToStorage.
      const staleDropped = result === 'stale-dropped';
      const failedKeys = result === 'stale-dropped' ? new Set<string>() : result;
      if (pendingStageId === stageId) {
        for (const [key, entry] of dirtySnapshot) {
          if (!failedKeys.has(key) && pendingChanges.get(key)?.revision === entry.revision) {
            pendingChanges.delete(key);
          }
        }
      }
      if (
        !staleDropped &&
        dirtySnapshot.has('chats') &&
        !failedKeys.has('chats') &&
        useStageStore.getState().stage?.id === stageId &&
        useStageStore.getState().chats === snapshot.chats
      ) {
        useStageStore.setState({
          chatSnapshot: {
            sessions: structuredClone(snapshot.chats),
            restoreMarker: snapshot.chatSnapshot.restoreMarker,
          },
        });
      }
      recordFlushOutcome(failedKeys.size > 0);
      return failedKeys;
    } catch (error) {
      log.error(`Failed to flush pending stage changes for ${stageId}:`, error);
      recordFlushOutcome(true);
      throw error;
    } finally {
      flushInFlight = null;
      // Successive mutations and failed writes both leave durable work queued.
      // Always restore the retry timer so dirt is never stranded.
      if (pendingChanges.size > 0 && pendingStageId) schedulePendingSave();
    }
  })();
  const round = { stageId, dirtySnapshot, promise: run };
  flushInFlight = round;
  return round;
}

function roundCoversEntry(
  round: FlushRound,
  entrySnapshot: ReadonlyMap<string, PendingEntry>,
): boolean {
  for (const [key, entry] of entrySnapshot) {
    const pending = pendingChanges.get(key);
    if (!pending || pending.revision < entry.revision) continue;
    const attempted = round.dirtySnapshot.get(key);
    if (!attempted || attempted.revision < entry.revision) return false;
  }
  return true;
}

/**
 * Drain every mutation visible to the caller, including one that lands after
 * an in-flight round captured its snapshot. Chat-store failures are reported
 * as retained dirt and retried by the debounce without rolling back a
 * successful document commit.
 */
export async function flushStageSave(): Promise<void> {
  const entryStageId = pendingStageId;
  const entryRevision = pendingRevision;
  const entrySnapshot = new Map(
    [...pendingChanges].filter(([, entry]) => entry.revision <= entryRevision),
  );

  for (let round = 0; round < MAX_FLUSH_DRAIN_ROUNDS; round += 1) {
    cancelScheduledSave();
    const stillPendingAtEntry = [...entrySnapshot].some(([key, entry]) => {
      const pending = pendingChanges.get(key);
      return (
        pendingStageId === entryStageId &&
        pending !== undefined &&
        pending.revision >= entry.revision
      );
    });
    if (!entryStageId || entrySnapshot.size === 0 || !stillPendingAtEntry) return;

    const flushRound = startFlushRound();
    if (!flushRound) return;
    const coversEntry = roundCoversEntry(flushRound, entrySnapshot);
    try {
      const failedKeys = await flushRound.promise;
      if (coversEntry && failedKeys.size > 0) return;
    } catch (error) {
      if (coversEntry) throw error;
    }
  }
  throw new Error(`Stage persistence did not quiesce after ${MAX_FLUSH_DRAIN_ROUNDS} flush rounds`);
}

// ==================== Revision preconditions & slide regeneration ====================

function sortedByOrder(scenes: Scene[]): Scene[] {
  return [...scenes].sort((a, b) => a.order - b.order);
}

/**
 * Replace Scenes with the server's copy WITHOUT marking them dirty, and bind
 * their revisions (single-slide-regeneration-plan §11.5). `'all'` re-reads
 * the whole Stage (a 428: this tab holds no revisions for it). Reads go
 * through the same load sandwich as a cold load, so content and revisions
 * always belong together. No-op when the store has moved to another Stage.
 */
export async function resyncStageScenesFromServer(
  stageId: string,
  sceneIds: readonly string[] | 'all',
): Promise<void> {
  stageStorageModulePromise ??= import('@/lib/utils/stage-storage');
  const { loadStageData } = await stageStorageModulePromise;
  const data = await loadStageData(stageId);
  const state = useStageStore.getState();
  if (!data || state.stage?.id !== stageId) return;
  const serverScenes = data.scenes.map(migrateScene);
  let scenes: Scene[];
  if (sceneIds === 'all') {
    scenes = serverScenes;
    // Bind only what the sandwich proved; an unknown binding stays unbound
    // (an empty map would make every later whole save conflict).
    if (data.sceneRevs) bindStageSceneRevs(stageId, data.sceneRevs);
    else clearStageSceneRevs(stageId);
  } else {
    scenes = [...state.scenes];
    for (const sceneId of sceneIds) {
      const server = serverScenes.find((scene) => scene.id === sceneId);
      const index = scenes.findIndex((scene) => scene.id === sceneId);
      if (server && index >= 0) scenes[index] = server;
      else if (server) scenes.push(server);
      else if (index >= 0) scenes.splice(index, 1);
      setSceneRev(stageId, sceneId, data.sceneRevs?.[sceneId] ?? null);
    }
    scenes = sortedByOrder(scenes);
  }
  const currentSceneId = scenes.some((scene) => scene.id === state.currentSceneId)
    ? state.currentSceneId
    : (scenes[0]?.id ?? null);
  useStageStore.setState({ scenes, currentSceneId });
}

async function reconcileRevisionConflict(
  stageId: string,
  conflict: RevisionConflictSave,
  dirtySnapshot: ReadonlyMap<string, PendingEntry>,
): Promise<Set<string>> {
  const all =
    conflict.code === 'PRECONDITION_REQUIRED' ||
    conflict.code === FLOW_POSITION_REFUSAL_CODE ||
    conflict.sceneIds.length === 0;
  const dropped = new Set<string>();
  for (const [key, entry] of dirtySnapshot) {
    const isScene = entry.change.kind === 'scene';
    const conflicted = all
      ? isScene || entry.change.kind === 'structure' || entry.change.kind === 'outline'
      : isScene && conflict.sceneIds.includes((entry.change as { sceneId: string }).sceneId);
    if (!conflicted) continue;
    if (pendingStageId === stageId && pendingChanges.get(key)?.revision === entry.revision) {
      pendingChanges.delete(key);
    }
    dropped.add(key);
  }
  log.warn(
    `Stage ${stageId}: ${conflict.code} for ${all ? 'the whole stage' : conflict.sceneIds.join(', ')}; replacing the local copy with the server's`,
  );
  try {
    await resyncStageScenesFromServer(stageId, all ? 'all' : conflict.sceneIds);
  } catch (error) {
    log.error(`Stage ${stageId}: re-sync after a revision conflict failed`, error);
  }
  for (const listener of saveConflictListeners) {
    listener({ stageId, code: conflict.code, sceneIds: all ? [] : [...conflict.sceneIds] });
  }
  // Reported as the dropped keys: nothing of them landed, and none may be
  // retried as-is.
  return dropped;
}

/**
 * True when nothing of `sceneId` is waiting to be written: no pending entry
 * for it, no in-flight round for its Stage, and no structure/outline dirt
 * (both of which save the whole document, the Scene included).
 */
export function isSceneDurable(stageId: string, sceneId: string): boolean {
  if (flushInFlight?.stageId === stageId) return false;
  if (pendingStageId !== stageId) return true;
  return (
    !pendingChanges.has(`scene:${sceneId}`) &&
    !pendingChanges.has('structure') &&
    !pendingChanges.has('outline')
  );
}

/**
 * Apply the server's copy of one Scene without marking it dirty (it IS what
 * the database holds), drop any pending write of it, keep the selection, and
 * record its revision.
 */
export function replaceSceneFromServer(stageId: string, scene: Scene, rev: number): Scene | null {
  const state = useStageStore.getState();
  if (state.stage?.id !== stageId) return null;
  const migrated = migrateScene(scene);
  const index = state.scenes.findIndex((candidate) => candidate.id === scene.id);
  const scenes =
    index >= 0
      ? state.scenes.map((candidate) => (candidate.id === scene.id ? migrated : candidate))
      : sortedByOrder([...state.scenes, migrated]);
  if (pendingStageId === stageId) pendingChanges.delete(`scene:${scene.id}`);
  setSceneRev(stageId, scene.id, rev);
  useStageStore.setState({ scenes });
  return migrated;
}

function warnBeforeUnload(event: BeforeUnloadEvent): void {
  event.preventDefault();
  event.returnValue = '';
}

export interface SceneRegenerationHandle {
  /** Hold the Stage's autosave (call AFTER the pre-submit drain proved the Scene durable). */
  holdWrites(): void;
  /** Lift the lock and the hold, then explicitly schedule whatever was held. */
  release(): void;
}

/**
 * Lock one Scene for a regeneration (single-slide-regeneration-plan §12.3).
 * The lock is taken at once; the Stage's autosave is held only from
 * `holdWrites()` on, so the pre-submit drain can still flush. `release`
 * explicitly schedules what was held — a held edit with no later mutation
 * would otherwise wait for one forever.
 */
export function beginSceneRegeneration(stageId: string, sceneId: string): SceneRegenerationHandle {
  const key = regenerationLockKey(stageId, sceneId);
  regenerationLocks.add(key);
  let holding = false;
  let released = false;
  return {
    holdWrites() {
      if (holding || released) return;
      holding = true;
      regenerationBarriers.set(stageId, (regenerationBarriers.get(stageId) ?? 0) + 1);
      if (typeof window !== 'undefined') window.addEventListener('beforeunload', warnBeforeUnload);
    },
    release() {
      if (released) return;
      released = true;
      regenerationLocks.delete(key);
      if (holding) {
        const remaining = (regenerationBarriers.get(stageId) ?? 1) - 1;
        if (remaining > 0) regenerationBarriers.set(stageId, remaining);
        else regenerationBarriers.delete(stageId);
        if (typeof window !== 'undefined' && regenerationBarriers.size === 0) {
          window.removeEventListener('beforeunload', warnBeforeUnload);
        }
      }
      if (pendingStageId && pendingChanges.size > 0) schedulePendingSave();
    },
  };
}

export function isSceneRegenerationLocked(stageId: string, sceneId: string): boolean {
  return regenerationLocks.has(regenerationLockKey(stageId, sceneId));
}

/** True while a slide or audio regeneration, or an insertion, holds the Stage's autosave. */
export function isStageWritesHeld(stageId: string): boolean {
  return regenerationBarriers.has(stageId);
}

// ==================== Reviewer-generated slide insertion (plan §5.1) ====================
//
// The no-write invariant is scoped to the insertion handle while it is
// CURRENT (V3.1-2): from the re-prove until `release()`, this tab starts no
// flush round for the Stage (the barrier) and no direct aggregate save (the
// deferral). Navigation is the documented exception: `setStage` claims a new
// load token BEFORE its departing-stage `persistDirtySnapshot`, so the handle
// is already not current when that write starts, and the late result is
// discarded as `'stale'`. That departure write keeps its existing semantics
// (attempted, retried once, a revision conflict is logged and dropped — never
// a durability barrier); the server's T2 sandwich/fence rebuild (before the
// commit) and the revision preconditions (after it) guard what it can touch.
// The same holds for the other writers outside the scheduler and
// `saveToStorage` (media-reference persistence, stage rename, delete and
// restore in `lib/utils/database.ts`): they are not part of this invariant.

/**
 * Stage-wide durability: no flush round in flight, no registered direct
 * aggregate save, a writable viewer, and no pending change of a document kind
 * (`currentScene` / `chats` never block). Unlike `isSceneDurable`, another
 * Scene's pending entry makes it false. Only this check is proof — a resolved
 * drain is not (`flushStageSave` resolves even when its round failed).
 */
export function isStageDocumentDurable(stageId: string): boolean {
  if (flushInFlight?.stageId === stageId) return false;
  if ((directDocumentSaves.get(stageId)?.size ?? 0) > 0) return false;
  if (stageDocumentWriteAccess(stageId) !== 'writable') return false;
  return pendingStageDocumentKeys(stageId).length === 0;
}

/** The Stage's pending document-kind keys (what a "not saved yet" refusal names). */
export function pendingStageDocumentKeys(stageId: string): string[] {
  if (pendingStageId !== stageId) return [];
  return [...pendingChanges].flatMap(([key, { change }]) =>
    DOCUMENT_CHANGE_KINDS.has(change.kind) ? [key] : [],
  );
}

/** True while a direct aggregate save of the Stage is running (diagnostics, tests). */
export function hasDirectDocumentSave(stageId: string): boolean {
  return (directDocumentSaves.get(stageId)?.size ?? 0) > 0;
}

/**
 * Await this tab's tracked document writes of the Stage: the registered direct
 * aggregate saves, then the scheduler flush — at most two rounds, stopping as
 * soon as the Stage is durable. Proves nothing: the caller must check
 * `isStageDocumentDurable` afterwards.
 */
export async function drainStageDocumentWrites(stageId: string): Promise<void> {
  for (let round = 0; round < 2; round += 1) {
    if (isStageDocumentDurable(stageId)) return;
    await Promise.allSettled([...(directDocumentSaves.get(stageId) ?? [])]);
    await flushStageSave().catch(() => {});
  }
}

/** The current pending-change revision: every later mark has a higher one. */
export function pendingDocumentRevisionMark(): number {
  return pendingRevision;
}

/** Document-kind keys of the Stage marked after `mark`, computed at call time. */
export function documentDirtSince(stageId: string, mark: number): string[] {
  if (pendingStageId !== stageId) return [];
  return [...pendingChanges].flatMap(([key, { change, revision }]) =>
    revision > mark && DOCUMENT_CHANGE_KINDS.has(change.kind) ? [key] : [],
  );
}

/** Read the scene-load token without claiming one. */
export function peekStageSceneLoadToken(): StageSceneLoadToken {
  return latestStageSceneLoadToken;
}

function notifyStageEditingLockListeners(): void {
  useStageEditingLockVersion.setState((state) => ({ version: state.version + 1 }));
}

/** True while an insertion holds the Stage's editing lock: mutation entry points refuse. */
export function isStageEditingLocked(stageId: string | null | undefined): boolean {
  return Boolean(stageId) && (stageEditingLocks.get(stageId!) ?? 0) > 0;
}

/** React view of {@link isStageEditingLocked}. */
export function useStageEditingLocked(stageId: string | null | undefined): boolean {
  return useStageEditingLockVersion(() => isStageEditingLocked(stageId));
}

/** What the Stage looked like when it was proven durable (plan §5.1 step 7). */
export interface StageInsertionBaseline {
  /** `pendingRevision` at that moment: later dirt arrived during the run. */
  mark: number;
  /** The Scene ids the tab held. */
  sceneIds: ReadonlySet<string>;
  /** The revision each was bound to (durable, so exactly the server's then). */
  revs: Readonly<Record<string, number>>;
}

export interface StageInsertionHandle {
  readonly stageId: string;
  /** Unique per run; a newer insertion on the Stage supersedes this one. */
  readonly operationId: string;
  /** The Stage-wide editing lock (taken at once; read by `isStageEditingLocked`). */
  lock(): void;
  /** Hold the Stage's flush rounds and defer its direct saves (call AFTER the prove). */
  holdWrites(): void;
  /** The mark and baseline (call right after the re-prove). */
  captureBaseline(): StageInsertionBaseline;
  /** Not released, still the Stage's insertion, same Stage, no navigation/reload since. */
  isCurrent(): boolean;
  /** Lift the lock, the hold and the deferral, then schedule whatever was held. */
  release(): void;
}

/**
 * Start one insertion's client protocol for a Stage. Records the scene-load
 * token now: any later `setStage` / `loadFromStorage` / `clearStore` (or a
 * classroom loader) claims a new one, which makes the handle not current.
 */
export function beginStageInsertion(stageId: string): StageInsertionHandle {
  insertionOperationCounter += 1;
  const operationId = `insertion-${insertionOperationCounter}`;
  currentInsertions.set(stageId, operationId);
  const loadToken = latestStageSceneLoadToken;
  let locked = false;
  let holding = false;
  let released = false;
  return {
    stageId,
    operationId,
    lock() {
      if (locked || released) return;
      locked = true;
      stageEditingLocks.set(stageId, (stageEditingLocks.get(stageId) ?? 0) + 1);
      notifyStageEditingLockListeners();
    },
    holdWrites() {
      if (holding || released) return;
      holding = true;
      regenerationBarriers.set(stageId, (regenerationBarriers.get(stageId) ?? 0) + 1);
      insertionWriteHolds.set(stageId, (insertionWriteHolds.get(stageId) ?? 0) + 1);
      if (typeof window !== 'undefined') window.addEventListener('beforeunload', warnBeforeUnload);
    },
    captureBaseline() {
      const state = useStageStore.getState();
      return {
        mark: pendingRevision,
        sceneIds: new Set(state.stage?.id === stageId ? state.scenes.map((scene) => scene.id) : []),
        revs: stageSceneRevs(stageId) ?? {},
      };
    },
    isCurrent() {
      return (
        !released &&
        currentInsertions.get(stageId) === operationId &&
        useStageStore.getState().stage?.id === stageId &&
        latestStageSceneLoadToken === loadToken
      );
    },
    release() {
      if (released) return;
      released = true;
      if (currentInsertions.get(stageId) === operationId) currentInsertions.delete(stageId);
      if (locked) {
        const remaining = (stageEditingLocks.get(stageId) ?? 1) - 1;
        if (remaining > 0) stageEditingLocks.set(stageId, remaining);
        else stageEditingLocks.delete(stageId);
        notifyStageEditingLockListeners();
      }
      if (holding) {
        const holds = (insertionWriteHolds.get(stageId) ?? 1) - 1;
        if (holds > 0) insertionWriteHolds.set(stageId, holds);
        else insertionWriteHolds.delete(stageId);
        const barriers = (regenerationBarriers.get(stageId) ?? 1) - 1;
        if (barriers > 0) regenerationBarriers.set(stageId, barriers);
        else regenerationBarriers.delete(stageId);
        if (typeof window !== 'undefined' && regenerationBarriers.size === 0) {
          window.removeEventListener('beforeunload', warnBeforeUnload);
        }
      }
      if (pendingStageId && pendingChanges.size > 0) schedulePendingSave();
    },
  };
}

/** The insertion's own result, as the server recorded it. */
export interface InsertionResultInput {
  newSceneId: string;
  /**
   * Per Scene the insertion's write rewrote: its revision in the snapshot the
   * write was built from (`before`) and right after the write (`after`).
   */
  revTransitions: Readonly<Record<string, { before: number; after: number }>>;
}

export type InsertionApplyOutcome = 'applied' | 'merged' | 'stale' | 'unbound';

interface InsertionMerge {
  scenes: Scene[];
  /** Per-Scene revision bindings to apply (`null` = forget the Scene). */
  bindings: Map<string, number | null>;
}

/**
 * The local-wins merge over the UNION of local and server Scene ids
 * (plan §5.1 step 9, V3.1-1). Pure: the caller applies it synchronously.
 *
 * A Scene's server revision is bound only when the merged Scene carries the
 * server's content, or when nobody but the insertion touched it since the
 * baseline (its bound revision is the write's `before` and the server's is
 * the write's `after`) — revision lineage, not byte comparison, because the
 * storage layer may legitimately normalize a Scene's stored bytes.
 */
function mergeInsertionScenes(
  local: readonly Scene[],
  server: readonly Scene[],
  revs: Readonly<Record<string, number>>,
  baseline: StageInsertionBaseline,
  input: InsertionResultInput,
  dirty: readonly string[],
): InsertionMerge {
  const dirtySceneIds = new Set(
    dirty.flatMap((key) => (key.startsWith('scene:') ? [key.slice('scene:'.length)] : [])),
  );
  const structureDirty = dirty.includes('structure');
  const localById = new Map(local.map((scene) => [scene.id, scene]));
  const serverById = new Map(server.map((scene) => [scene.id, scene]));
  const bindings = new Map<string, number | null>();
  const bindServer = (id: string) => {
    if (revs[id] !== undefined) bindings.set(id, revs[id]!);
  };
  const onlyInsertionTouched = (id: string): boolean => {
    const transition = input.revTransitions[id];
    return (
      transition !== undefined &&
      baseline.revs[id] === transition.before &&
      revs[id] === transition.after
    );
  };
  // On both sides: a dirty Scene keeps its local content (its pending entry
  // stays, so the next save writes it on top); a clean one takes the server's.
  const resolveShared = (localScene: Scene, serverScene: Scene): Scene => {
    if (!dirtySceneIds.has(localScene.id)) {
      bindServer(serverScene.id);
      return serverScene;
    }
    // Rebound only when the insertion's shift was the sole server change;
    // otherwise the old expectation stays and the next save meets the
    // existing 409 path (a genuine concurrent edit is never overwritten).
    if (onlyInsertionTouched(localScene.id)) bindServer(localScene.id);
    return { ...localScene, order: serverScene.order };
  };
  // Local only — absent from the fetched snapshot.
  const resolveLocalOnly = (localScene: Scene): Scene | null => {
    // Deleted elsewhere while edited here: kept, with its pending entry and
    // its OLD expected revision, so the next save is refused by the
    // precondition (409) and the existing conflict path replaces it with its
    // notice — never dropped silently, never re-created by a binding removal.
    if (dirtySceneIds.has(localScene.id)) return localScene;
    // Deleted elsewhere and clean here: removed, and its binding with it.
    if (baseline.sceneIds.has(localScene.id)) {
      bindings.set(localScene.id, null);
      return null;
    }
    // Created here after the mark (with structure dirt): kept, unbound.
    return localScene;
  };

  const merged: Scene[] = [];
  if (!structureDirty) {
    for (const serverScene of server) {
      const localScene = localById.get(serverScene.id);
      if (localScene) {
        merged.push(resolveShared(localScene, serverScene));
      } else {
        // The new Scene, or one created elsewhere (nothing was deleted here:
        // a deletion marks `structure`).
        bindServer(serverScene.id);
        merged.push(serverScene);
      }
    }
    for (const localScene of local) {
      if (serverById.has(localScene.id)) continue;
      const kept = resolveLocalOnly(localScene);
      if (kept) merged.push(kept);
    }
    return { scenes: sortedByOrder(merged), bindings };
  }

  // Structure dirt: the local list (its order, its deletions, its creations)
  // wins; the new Scene is placed next to its server neighbours.
  for (const localScene of local) {
    const serverScene = serverById.get(localScene.id);
    const kept = serverScene
      ? resolveShared(localScene, serverScene)
      : resolveLocalOnly(localScene);
    if (kept) merged.push(kept);
  }
  for (const serverScene of server) {
    if (localById.has(serverScene.id) || serverScene.id === input.newSceneId) continue;
    if (baseline.sceneIds.has(serverScene.id)) {
      // Deleted here during the run: it stays deleted. Its expectation moves
      // to the server revision only when nobody else touched it, so the next
      // whole save deletes exactly what this tab saw.
      if (onlyInsertionTouched(serverScene.id)) bindServer(serverScene.id);
    }
    // Created elsewhere: not added and not bound — the next whole save meets
    // the existing 409 recovery, which pulls it in.
  }
  const fresh = serverById.get(input.newSceneId);
  if (fresh) {
    const at = server.findIndex((scene) => scene.id === input.newSceneId);
    const previousAt = at > 0 ? merged.findIndex((scene) => scene.id === server[at - 1]!.id) : -1;
    const nextAt =
      at >= 0 && at + 1 < server.length
        ? merged.findIndex((scene) => scene.id === server[at + 1]!.id)
        : -1;
    const insertAt =
      previousAt >= 0
        ? previousAt + 1
        : nextAt >= 0
          ? nextAt
          : Math.min(Math.max(at, 0), merged.length);
    merged.splice(insertAt, 0, fresh);
    bindServer(fresh.id);
  }
  return {
    scenes: merged.map((scene, index) =>
      scene.order === index + 1 ? scene : { ...scene, order: index + 1 },
    ),
    bindings,
  };
}

/**
 * Apply an insertion's fetched result (plan §5.1 API 9, V3-1). SYNCHRONOUS:
 * nothing awaits between the checks below and the state and revision writes,
 * so no mutation can land in between. In order: the handle must be current
 * (else `'stale'`, nothing changes); the snapshot must carry the revisions
 * its read sandwich proved (else `'unbound'`, nothing changes — the next
 * save's 409 recovery delivers the new Scene); then the Stage's document dirt
 * is recomputed NOW. None → clean apply (server Scenes + whole binding).
 * Some → the local-wins merge over the union of local and server ids. Pending
 * entries are never touched: local dirt stays queued for the next save.
 */
export function applyInsertionResult(
  handle: StageInsertionHandle,
  serverData: Pick<StageStoreData, 'scenes' | 'sceneRevs'>,
  baseline: StageInsertionBaseline,
  input: InsertionResultInput,
): InsertionApplyOutcome {
  if (!handle.isCurrent()) return 'stale';
  const revs = serverData.sceneRevs;
  if (!revs) return 'unbound';
  const { stageId } = handle;
  const state = useStageStore.getState();
  const serverScenes = sortedByOrder(serverData.scenes.map(migrateScene));
  const dirty = documentDirtSince(stageId, baseline.mark);
  const select = (scenes: readonly Scene[]) =>
    scenes.some((scene) => scene.id === input.newSceneId)
      ? input.newSceneId
      : scenes.some((scene) => scene.id === state.currentSceneId)
        ? state.currentSceneId
        : (scenes[0]?.id ?? null);
  if (dirty.length === 0) {
    useStageStore.setState({ scenes: serverScenes, currentSceneId: select(serverScenes) });
    bindStageSceneRevs(stageId, revs);
    return 'applied';
  }
  const merge = mergeInsertionScenes(state.scenes, serverScenes, revs, baseline, input, dirty);
  useStageStore.setState({ scenes: merge.scenes, currentSceneId: select(merge.scenes) });
  for (const [sceneId, rev] of merge.bindings) setSceneRev(stageId, sceneId, rev);
  return 'merged';
}

if (typeof window !== 'undefined') {
  const kickPendingSave = () => {
    void flushStageSave().catch(() => {
      // Best effort during page shutdown; pending dirt remains for a live retry.
    });
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') kickPendingSave();
  });
  window.addEventListener('beforeunload', kickPendingSave);
}
