/**
 * Teaching Package lifecycle service (plan §5). One exported entry point per
 * command; every command runs one `nodePostgresTransaction(pool)` that takes
 * the locks in the fixed order, validates against the locked row, mutates,
 * and appends the review event(s) INSIDE the same transaction, so state and
 * history can never diverge.
 *
 * LOCK ORDER INVARIANT (§15, mandatory):
 *   pg_advisory_xact_lock(item) → stage_meta(stage ids ascending) FOR UPDATE
 *   → teaching_package_versions(version ids) FOR UPDATE → writes → events.
 * The stage guard reads versions FOR SHARE while holding stage_meta; it never
 * takes the advisory lock, so both orders are `stage_meta → versions` and no
 * lock cycle exists.
 *
 * Routes never contain transition logic; they parse and call one command.
 */
import { lockStageThenVersion } from './stage-version-lock';
import type { SceneOutline } from '@openmaic/generation';
import { readStageFreshnessManifest } from '@openmaic/storage';
import type { Queryable } from '@openmaic/storage/document/pg';
import {
  nodePostgresTransaction,
  type ConnectableQueryable,
} from '@openmaic/storage/server/reference';

import {
  appendReviewEvent,
  insertVersion,
  markAttemptDisplaced,
  releaseStageRetention,
  nextVersionNumber,
  readActiveVersion,
  readApprovedVersion,
  readStageReferences,
  stageBelongsToVersionLesson,
  readVersion,
  readVersionForUpdate,
  recordComparisonCandidate,
  relinkVersionStage,
  updateVersionStatus,
  type ComparisonCandidate,
} from '@/lib/persistence/teaching-package';
import { retireUnboundStage } from './orphan-stage';
import { tombstoneStageMeta } from '@/lib/persistence/stage-meta';
import { createLogger } from '@/lib/logger';
import { isPgUniqueViolation, TeachingPackageError } from '@/lib/server/teaching-package/errors';
import { listPendingScientificIssueReports } from '@/lib/server/teaching-package/scientific-issue-reports';
import {
  readStageScenesOn,
  refuseStaleReview,
} from '@/lib/server/teaching-package/package-review-freshness';
import { refuseUnacceptedGateWarnings } from '@/lib/server/teaching-package/gate-warning-sources';
import type { WarningAcceptanceRef } from '@/lib/server/teaching-package/gate-warnings';
import { isDevelopmentTeachingModel } from './book-coverage';
import { isBoardReviewIssue } from './whiteboard-episode/review-issues';
import { refuseBrokenWhiteboardRenderedEvidence } from '@/lib/server/teaching-package/whiteboard-episode/warning-source';
import { describeErrorSafely } from '@/lib/server/teaching-package/safe-error';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import { getOwnerScopedDocumentStore } from '@/lib/server/agent-runtime/owner-scoped-documents';
import { cloneStageForSuccessor } from '@/lib/server/teaching-package/stage-clone';
import { refuseReviewCopy } from '@/lib/server/teaching-package/review-copy-item';
import {
  allowsDevelopmentVisualActions,
  assertWhiteboardModelForMode,
} from '@/lib/server/teaching-package/development-visual-actions';
import {
  droppedCheckQuizPositions,
  type ExactFlowViolation,
  readDroppedCheckQuizOutlineIds,
  readFlowForVersion,
  readTeachingSkillsGovernanceForVersion,
  type TeachingSkillsGovernance,
  validateExactTeachingFlow,
} from '@/lib/server/teaching-package/exact-flow';
import { flowProblemDetails } from '@/lib/server/teaching-package/plan-auto-fixes';
import { findGameScenesOutsideFlow } from '@/lib/server/teaching-package/kafuo-game-deferral';
import {
  compareSuccessorMaterialScenes,
  isCloneOnlySuccessor,
  readProducingAttemptTeachingModel,
  teachingModelLineageDrift,
} from '@/lib/server/teaching-package/successor-model';
import { uncoveredUnits } from './whiteboard-episode/live-teacher-warnings';
import { reviewableSequence } from './whiteboard-episode/teacher-review';
import {
  bookOrderRefusal,
  checkSubmitBookRules,
  plannerDeliveryRefusal,
  readSubmitPlanner,
  uncoveredSectionsRefusal,
} from '@/lib/server/teaching-package/submit-book-rules';

import { scenePlayPositions } from '@/lib/server/teaching-package/scene-position';
import { deriveSceneAlignment } from '@/lib/server/teaching-package/alignment';
import { validateSceneActionStructure } from '@/lib/server/teaching-package/action-validation';
import { collectStageVisualFindings } from '@/lib/server/visual-compliance/stage-gate';
import { resolveImageTextPolicy } from '@/lib/server/visual-compliance/prompt-policy';
import {
  toTeachingPackageError,
  validateFlowPolicySatisfiability,
  validateFlowSkillPolicies,
  validateRequiredSkillSatisfaction,
  validateSceneClassifications,
  validateSkillAssignmentStructure,
  validateSkillReferencesResolve,
} from '@/lib/server/teaching-package/skill-validators';
import type { TeachingFlowEntry } from '@/lib/types/teaching-package';
import { enqueueWebhookEvent } from '@/lib/server/teaching-package/webhook-events';
import { randomBytes } from 'node:crypto';
import type {
  GenerationAttempt,
  GenerationInputSnapshot,
  ReviewEventType,
  TeachingPackageAggregateKey,
  TeachingPackageStatus,
  TeachingPackageVersion,
} from '@/lib/types/teaching-package';
import type { AppScene } from '@/lib/types/stage';
import { isAdvisorySceneIssue } from '@/lib/server/teaching-package/definition-verbatim-guard';
import {
  lockedStageWithDerivedAuthorityIssues,
  withDerivedAuthorityIssues,
} from '@/lib/server/teaching-package/assessment-authority-fence';
import {
  INTENT_DROPPED,
  intentMarkIds,
  withLiveIntentMarks,
} from '@/lib/server/teaching-package/intent-preservation';

const log = createLogger('TeachingPackageLifecycle');

const ACTOR_REF_MAX_LENGTH = 256;
const COMMENT_MAX_LENGTH = 4000;
const REASON_MAX_LENGTH = 4000;

export interface LifecycleCommandContext {
  versionId: string;
  /**
   * Caller's effective tenant (plan §4.1.2): every read/write below is scoped
   * by it, and a version of another tenant behaves exactly like an absent one
   * (non-enumerating NOT_FOUND).
   */
  tenantId: string;
  actorRef: string;
  /** When supplied, must equal the locked row's status (409 STALE_STATE). */
  expectedStatus?: TeachingPackageStatus;
  comment?: string;
  /**
   * The warnings a person accepted on this version («سيبها كده», owner, 28 Nov 2026), as
   * Kafuo's backend recorded them. Read by Submit and Approve on g5.v12 only: a warning
   * one of them still covers does not block; every other action ignores the field.
   */
  acceptedWarnings?: readonly WarningAcceptanceRef[];
}

function assertActorRef(actorRef: string): string {
  const trimmed = actorRef?.trim();
  if (!trimmed) {
    throw new TeachingPackageError('ACTOR_REQUIRED', 'actorRef must be a non-empty string');
  }
  if (trimmed.length > ACTOR_REF_MAX_LENGTH) {
    throw new TeachingPackageError(
      'ACTOR_REQUIRED',
      `actorRef must be at most ${ACTOR_REF_MAX_LENGTH} characters`,
    );
  }
  return trimmed;
}

function assertComment(comment: string | undefined): string | undefined {
  if (comment === undefined) return undefined;
  if (comment.length > COMMENT_MAX_LENGTH) {
    throw new TeachingPackageError(
      'INVALID_REQUEST',
      `comment must be at most ${COMMENT_MAX_LENGTH} characters`,
    );
  }
  return comment;
}

function itemLockKey(aggregate: TeachingPackageAggregateKey): string {
  return `teaching-package:${aggregate.tenantId}:${aggregate.learningItem.type}:${aggregate.learningItem.id}`;
}

interface StageMetaLockRow extends Record<string, unknown> {
  owner_id: string;
  deleted_at: Date | string | null;
}

/** Lock one Stage's meta row and require it live (deleted_at IS NULL). */
async function lockStageMetaLive(tx: Queryable, stageId: string): Promise<void> {
  const result = await tx.query<StageMetaLockRow>(
    `SELECT owner_id, deleted_at FROM stage_meta WHERE stage_id = $1 FOR UPDATE`,
    [stageId],
  );
  assertLiveStage(stageId, result.rows[0]?.deleted_at === null);
}

function assertLiveStage(stageId: string, live: boolean): void {
  if (!live) {
    throw new TeachingPackageError('STAGE_NOT_LIVE', `stage ${stageId} is not live`);
  }
}

/** Lock several Stages' meta rows in ascending id order (fixed lock order). */
async function lockStageMetaLiveSorted(tx: Queryable, stageIds: string[]): Promise<void> {
  for (const stageId of [...stageIds].sort()) {
    await lockStageMetaLive(tx, stageId);
  }
}

function invalidTransition(from: TeachingPackageStatus, to: string): TeachingPackageError {
  return new TeachingPackageError('INVALID_TRANSITION', `cannot ${to} from status "${from}"`, {
    from,
  });
}

/**
 * Shared command runner: actor validation, transaction, advisory item lock,
 * expectedStatus check, then the command body against the locked row.
 */
async function runTransition<T>(
  pool: ConnectableQueryable,
  command: LifecycleCommandContext,
  body: (
    tx: Queryable,
    locked: TeachingPackageVersion,
    actorRef: string,
    now: number,
    stageLive: boolean,
  ) => Promise<T>,
): Promise<T> {
  const actorRef = assertActorRef(command.actorRef);
  assertComment(command.comment);
  if (typeof command.tenantId !== 'string' || command.tenantId.trim() === '') {
    throw new TeachingPackageError(
      'TENANT_REQUIRED',
      'tenantContext.tenantId must be a non-empty string',
    );
  }
  const withTransaction = nodePostgresTransaction(pool);
  return withTransaction(async (tx) => {
    // The advisory lock key needs the Learning Item, which only the row knows;
    // this plain read takes no lock, and every decision below re-reads FOR
    // UPDATE after the advisory lock is held. The tenant scope makes a
    // cross-tenant id behave exactly like an absent one.
    const current = await readVersion(tx, command.versionId, { tenantId: command.tenantId });
    if (!current) {
      throw new TeachingPackageError(
        'NOT_FOUND',
        `teaching package ${command.versionId} not found`,
      );
    }
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      itemLockKey({ tenantId: current.tenantId, learningItem: current.learningItem }),
    ]);

    const { version: locked, live } = await lockStageThenVersion(tx, command);
    if (!locked) {
      throw new TeachingPackageError(
        'NOT_FOUND',
        `teaching package ${command.versionId} not found`,
      );
    }
    if (command.expectedStatus !== undefined && command.expectedStatus !== locked.status) {
      throw new TeachingPackageError(
        'STALE_STATE',
        `expected status "${command.expectedStatus}" but the version is "${locked.status}"`,
        { currentStatus: locked.status },
      );
    }
    return body(tx, locked, actorRef, Date.now(), live);
  });
}

/** Emit `teaching_package.status_changed` inside the transition transaction. */
async function emitStatusChanged(
  tx: import('@openmaic/storage/document/pg').Queryable,
  version: TeachingPackageVersion,
  previousStatus: TeachingPackageStatus | null,
  actorRef: string,
  now: number,
): Promise<void> {
  if (previousStatus === null) return; // created/successor_created are not status transitions
  await enqueueWebhookEvent(
    tx,
    { tenantId: version.tenantId, learningItem: version.learningItem },
    'teaching_package.status_changed',
    () => ({
      version: {
        id: version.id,
        version: version.version,
        previousStatus,
        status: version.status,
        currentStageId: version.currentStageId,
        teachingModel: version.teachingModel,
        ...(version.teachingMode ? { teachingMode: version.teachingMode } : {}),
        updatedAt: version.updatedAt || now,
      },
      actorRef,
    }),
  );
}

function appendEvent(
  tx: Queryable,
  event: {
    versionId: string;
    eventType: ReviewEventType;
    fromStatus: TeachingPackageStatus | null;
    toStatus: TeachingPackageStatus;
    actorRef: string;
    reason?: string | null;
    comment?: string | null;
    relatedVersionId?: string | null;
    data?: Record<string, unknown> | null;
    createdAt: number;
  },
): Promise<unknown> {
  return appendReviewEvent(tx, event);
}

/**
 * What the pre-submit exact-flow gate proved, and the Stage identity it proved
 * it against. `flow === null` means the version records no Kafuo Teaching Model
 * Flow (a legacy version), so the gate does not apply.
 *
 * `governance` is the Teaching Skills discriminator read beside the flow
 * (Module 2 W6, plan §B.13/§M): derived here on the advisory read AND
 * re-derived inside the aggregate-lock transaction below — a single advisory
 * derivation would let a concurrent write slip a governed package past a
 * future Skill gate. The Skill checks themselves are Wave 17; W6 delivers the
 * discriminator and its lock-safe derivation only.
 */
interface PreparedSubmitValidation {
  flow: readonly unknown[] | null;
  /** Teaching Skills governance as proven by the advisory read. */
  governance: TeachingSkillsGovernance | null;
  stageId: string;
  /** Stage revision the validated document was read at. */
  rev: number;
  /**
   * W13: the advisory read proved this legacy-derived successor clone-only
   * (§M correction 2). Tier-A legacy successors have no flow, so the flow
   * proof below cannot pin that comparison — the locked transaction pins it
   * to this revision instead, exactly the way the flow gate pins its own proof.
   */
  legacySuccessorChecked: boolean;
}

/**
 * Prove the exact flow OUTSIDE any transaction, then report the Stage identity
 * and revision the proof belongs to.
 *
 * WHY OUTSIDE (the PostgreSQL deadlock this replaced): the owner-bound document
 * store opens its own transaction on its own pool connection, and a read there
 * takes `stage_meta ... FOR SHARE` (owner-bound-document-store.ts). Calling it
 * from inside the lifecycle transaction — which already holds `FOR UPDATE` on
 * that same `stage_meta` row via `lockStageMetaLive` — made the second
 * connection wait on a lock the first would only release once the second
 * returned. The holder sat `idle in transaction` (`wait_event Client/ClientRead`,
 * no blocking pid) awaiting a promise, so it was never a database deadlock and
 * PostgreSQL's detector could not break it: the request hung until the client
 * timed out. On a cold provider the second connection blocks even harder, on
 * `ensureStageMetaSchema`'s `ALTER TABLE stage_meta` (ACCESS EXCLUSIVE), which
 * then queues every later `stage_meta` reader behind it.
 *
 * PGlite hid this because its pool hands every caller one connection, making
 * both statements the same transaction.
 *
 * `createSuccessor` already used this shape (store work before the transaction);
 * this is the same restructuring applied to submit.
 */
/**
 * W13 · §M correction 2 — a materially edited legacy-derived successor is NOT
 * submit-ready. Clone-only may preserve legacy state; the moment a Scene's R-6
 * material fields (content · actions · title · description) differ from its
 * same-id predecessor Scene — or a Scene was added or removed — the successor
 * is current work that only authoritative current governance can validate, and
 * a legacy chain has no Teaching Skill Policy to validate against. The outcome
 * is a refusal naming the supported path (regeneration under a Module-2
 * request), never exemption and never backfill; the historical predecessor is
 * only ever read.
 */
async function assertLegacySuccessorCloneOnly(
  pool: ConnectableQueryable,
  version: TeachingPackageVersion,
  successorScenes: readonly AppScene[],
): Promise<void> {
  const predecessor = await readVersion(pool, version.predecessorVersionId!, {
    tenantId: version.tenantId,
  });
  if (!predecessor) {
    // The successor row names a predecessor that does not exist under this
    // tenant — an integrity violation, not a legacy state. Loud, never silent.
    throw new TeachingPackageError(
      'STALE_STATE',
      `successor ${version.id} names predecessor ${version.predecessorVersionId}, which cannot be read`,
    );
  }
  const store = await getOwnerScopedDocumentStore(TEACHING_PACKAGE_STAGE_OWNER);
  const predecessorDocument = await store.loadDocument(predecessor.currentStageId);
  if (!predecessorDocument) {
    throw new TeachingPackageError(
      'STAGE_NOT_LIVE',
      `predecessor stage ${predecessor.currentStageId} is not live`,
    );
  }
  const comparison = compareSuccessorMaterialScenes(successorScenes, predecessorDocument.scenes);
  if (isCloneOnlySuccessor(comparison)) return;
  const offendingSceneIds = [...comparison.editedSceneIds, ...comparison.addedSceneIds];
  throw new TeachingPackageError(
    'STALE_STATE',
    `this successor of a legacy package was materially edited (${comparison.editedSceneIds.length} edited, ${comparison.addedSceneIds.length} added, ${comparison.removedSceneIds.length} removed Scene(s)), and a legacy package has no authoritative Teaching Skill Policy to validate the edit against — regenerate under a Teaching Skills-governed request before submitting`,
    {
      reason: 'legacy_successor_materially_edited',
      offendingSceneIds,
      removedSceneIds: comparison.removedSceneIds,
      predecessorVersionId: predecessor.id,
    },
  );
}

/**
 * The essential-section coverage gate. Generation no longer pauses on an
 * untaught section: the package finishes as a draft, the editor's lesson parts
 * show the section uncovered, and Submit — the only way to `in_review`, which
 * `approve` requires at this same Stage revision — refuses until every
 * essential section has a teaching slide. A section the plan left untaught
 * counts only once "Generate slide" built a slide for it. Packages generated
 * before the gate recorded no coverage authority and pass unchanged.
 */
function teacherDecides(version: Pick<TeachingPackageVersion, 'teachingMode' | 'teachingModel'>) {
  return version.teachingMode === 'whiteboard' && isDevelopmentTeachingModel(version.teachingModel);
}

async function assertEssentialSectionsCovered(
  pool: ConnectableQueryable,
  versionId: string,
  scenes: readonly AppScene[],
  outline: unknown,
): Promise<void> {
  const untaught = await uncoveredUnits(pool, versionId, scenes, outline);
  if (untaught.length > 0) {
    throw new TeachingPackageError(
      'ESSENTIAL_SECTION_UNCOVERED',
      `${untaught.length} essential lesson section(s) are not taught by any slide; generate a slide for each from the lesson parts panel before submitting`,
      { unitIds: untaught },
    );
  }
}

/**
 * Slides the live Stage still holds with a generation issue (21 Nov 2026, owner-approved
 * business change: a slide kept with a problem can no longer be submitted or approved as
 * is). Each is named by 1-based play position and title — ids are not readable (owner).
 * Reject and discard are never gated, and published versions are untouched.
 */
export function slidesNeedingRegeneration(
  stored: readonly AppScene[],
  outlines: readonly SceneOutline[] = [],
  version?: Pick<TeachingPackageVersion, 'teachingMode' | 'teachingModel'>,
): Array<{ position: number; title: string; codes: string[] }> {
  return slidesNeedingRegenerationNamed(stored, outlines, version).map(
    ({ intentIds: _named, ...slide }) => slide,
  );
}

/** {@link slidesNeedingRegeneration}, each with the intent ids its blocking mark still names. */
function slidesNeedingRegenerationNamed(
  stored: readonly AppScene[],
  outlines: readonly SceneOutline[],
  version?: Pick<TeachingPackageVersion, 'teachingMode' | 'teachingModel'>,
): Array<{ position: number; title: string; codes: string[]; intentIds: string[] }> {
  const boardReview =
    version?.teachingMode === 'whiteboard' && isDevelopmentTeachingModel(version.teachingModel);
  // GTP V1.1 D2-review B2: the intent word check re-runs on what is saved (the Stage's
  // plan), so a person's own narration fix clears `INTENT_DROPPED`.
  const scenes = withLiveIntentMarks(stored, outlines);
  // The same play position the review findings name (`scenePlayPositions`).
  const positions = scenePlayPositions(scenes);
  // Owner decision (2 Dec 2026, experiment C5.11): a note-only issue
  // (`DEFINITION_NOT_VERBATIM`) never refuses Submit or Approve.
  const blocking = (scene: AppScene) =>
    (scene.generationIssues ?? []).filter(
      (issue) =>
        !isAdvisorySceneIssue(issue) && !(boardReview && isBoardReviewIssue(scene, issue.code)),
    );
  return scenes
    .filter((scene) => blocking(scene).length > 0)
    .map((scene) => ({
      position: positions.get(scene.id)!,
      title: scene.title,
      codes: blocking(scene).map((issue) => issue.code),
      intentIds: intentMarkIds(scene, INTENT_DROPPED),
    }))
    .sort((a, b) => a.position - b.position);
}

/** A loaded Stage document's plan entries (none when it has no readable plan). */
export function planOutlinesOf(document: { outline?: unknown }): SceneOutline[] {
  const outlines = (document.outline as { outlines?: unknown } | null | undefined)?.outlines;
  return Array.isArray(outlines) ? (outlines as SceneOutline[]) : [];
}

/**
 * The gate as a command-level check (21 Nov 2026): advisory — read outside any
 * transaction, never a second connection inside one. Safe against races because both
 * commands re-prove the stage revision under their lock: any scene edit (a generation
 * issue included) bumps the revision, and approve refuses with STAGE_CHANGED_SINCE_
 * SUBMISSION before promoting anything the gate did not see.
 *
 * GTP final closure (fix pass): on a development-model (g5.v16) version the assessment
 * authority marks are DERIVED from the persisted draft first (`withDerivedAuthorityIssues`:
 * a required assessment that is missing, unscored or keyed without authority; a checked
 * optional activity without authority), so a draft a writer left without its mark is still
 * refused, and a mark whose obligation is met again no longer refuses. Every pinned
 * version reads the stored issues exactly as before.
 */
async function refuseStageWithGenerationIssues(
  pool: ConnectableQueryable,
  version: Pick<
    TeachingPackageVersion,
    'id' | 'tenantId' | 'teachingModel' | 'currentStageId' | 'teachingMode'
  >,
): Promise<void> {
  const store = await getOwnerScopedDocumentStore(TEACHING_PACKAGE_STAGE_OWNER);
  const document = await store.loadDocument(version.currentStageId);
  if (!document) return;
  refuseSlidesNeedingRegeneration(
    await withDerivedAuthorityIssues(pool as unknown as Queryable, version, document),
    version,
  );
}

/**
 * SCI-02 publication safety gate (updated 29 Nov 2026): refuses Submit and
 * Approve ONLY while active `pending_verification` scientific issue reports
 * remain on the live Stage's current scene revisions (meaning the scheduled
 * review has not run yet).
 *
 * `inconclusive` reports do NOT refuse here: on g5.v12 they surface as
 * acceptable gate warnings through `gate-warning-sources.ts` so a person can
 * fix the slide or waive the warning with a reason; on every other Teaching
 * Model an `inconclusive` report neither refuses nor warns and stays visible
 * to the reviewer.
 */
export async function refuseUnverifiedScientificIssueReports(
  queryable: Queryable,
  scope: { tenantId: string; versionId: string; stageId: string; scenes?: readonly AppScene[] },
): Promise<void> {
  const scenes =
    scope.scenes ??
    (
      await (
        await getOwnerScopedDocumentStore(TEACHING_PACKAGE_STAGE_OWNER)
      ).loadDocument(scope.stageId)
    )?.scenes;
  if (!scenes || scenes.length === 0) return;
  const pending = await listPendingScientificIssueReports(queryable, {
    tenantId: scope.tenantId,
    versionId: scope.versionId,
    scenes,
  });
  if (pending.length === 0) return;
  const positions = scenePlayPositions(scenes);
  const byId = new Map(scenes.map((scene) => [scene.id, scene]));
  const items = pending.map((report) => ({
    reportId: report.id,
    sceneId: report.sceneId,
    position: positions.get(report.sceneId) ?? null,
    title: byId.get(report.sceneId)?.title ?? '',
    status: report.status,
    category: report.category,
  }));
  throw new TeachingPackageError(
    'UNVERIFIED_SCIENTIFIC_ISSUE_REPORTS',
    `لا يمكن إرسال أو اعتماد الحزمة قبل التحقق من ${pending.length} بلاغ علمي معلّق`,
    { reports: items },
  );
}

/** Throws the 409 `SLIDES_NEED_REGENERATION` refusal when any scene still carries one. */
function refuseSlidesNeedingRegeneration(
  document: {
    scenes: readonly AppScene[];
    outline?: unknown;
  },
  version: Pick<TeachingPackageVersion, 'teachingMode' | 'teachingModel'>,
): void {
  const named = slidesNeedingRegenerationNamed(document.scenes, planOutlinesOf(document), version);
  if (named.length === 0) return;
  // D2-rereview minor 1: an intent mark names the question/thread ids still missing.
  const codesOf = (slide: (typeof named)[number]) =>
    slide.codes
      .map((code) =>
        code === INTENT_DROPPED && slide.intentIds.length > 0
          ? `${code}: ${slide.intentIds.join(', ')}`
          : code,
      )
      .join(', ');
  const listed = named
    .map((slide) => `الشريحة ${slide.position}: «${slide.title}» (${codesOf(slide)})`)
    .join('؛ ');
  const slides = named.map(({ intentIds: _named, ...slide }) => slide);
  throw new TeachingPackageError(
    'SLIDES_NEED_REGENERATION',
    `لا يمكن إرسال الحزمة قبل إعادة توليد هذه الشرائح: ${listed}`,
    { slides },
  );
}

/**
 * ED-1: a flow-mismatch refusal names what the teacher must fix — the slides out of
 * place and the empty flow pages (with the slide each belongs after) — the same
 * details an insertion refusal gives. `offendingSceneIds` stays: the admin reads it.
 * A dropped check quiz's empty position (g5.v12, A-32) is never named as missing.
 */
function flowMismatchDetails(
  violation: ExactFlowViolation,
  scenes: readonly AppScene[],
  flow: Parameters<typeof flowProblemDetails>[1],
  outlines: Parameters<typeof droppedCheckQuizPositions>[1],
  droppedCheckQuizIds: ReadonlySet<string>,
): Record<string, unknown> {
  return {
    reason: violation.reason,
    offendingSceneIds: violation.offendingSceneIds,
    ...flowProblemDetails(
      scenes,
      flow,
      droppedCheckQuizPositions(flow, outlines, droppedCheckQuizIds),
    ),
  };
}

async function prepareSubmitValidation(
  pool: ConnectableQueryable,
  versionId: string,
  tenantId: string,
  acceptedWarnings: readonly WarningAcceptanceRef[] = [],
): Promise<PreparedSubmitValidation | null> {
  const version = await readVersion(pool, versionId, { tenantId });
  // Absent/cross-tenant: let the locked transaction raise the one NOT_FOUND.
  if (!version) return null;
  // Not submittable by this (unlocked, advisory) read: skip the document load and let
  // the locked transaction raise the authoritative refusal. This keeps the ERROR
  // PRECEDENCE the command had before the gate moved out: an approved/superseded/
  // discarded version answers `409 INVALID_TRANSITION` from the status check, not
  // `422 STAGE_NOT_LIVE` from a tombstoned stage it was never going to submit. If this
  // read is stale the other way (says approved, the locked row says draft), the
  // absent proof is treated as drift and re-proved under the lock.
  if (version.status !== 'draft' && version.status !== 'rejected') return null;
  // The generation-issue gate (21 Nov 2026), before any other: a slide kept with a
  // generation issue can no longer be submitted as is, whatever backs the version.
  await refuseStageWithGenerationIssues(pool, version);
  // Mathematics Planner V3 only: refused before anything else is judged when this build does
  // not know the Planner that made it.
  const planner = await readSubmitPlanner(pool as unknown as Queryable, version);
  const flow = await readFlowForVersion(pool, version.id);
  const governance = await readTeachingSkillsGovernanceForVersion(pool, version.id);
  // Check 2 — the legacy/Module-2 discriminator (§M): the durable persisted
  // marker decides, never Skill-field absence. Legacy skips the Skill checks
  // (4–10); tier B keeps the exact-flow gate below.
  const governed = !!governance?.contract;
  if (governed && (!flow || flow.length === 0)) {
    // A governed attempt always carries flow + policy (the parse seam refuses
    // otherwise); a governed version with no resolvable flow is corrupt
    // lineage — fail closed, never degrade to the legacy path (BR-TS-048).
    throw new TeachingPackageError(
      'SKILL_POLICY_REQUIRED',
      'the governed version records no Teaching Model Flow to validate Skills against',
      { versionId: version.id },
    );
  }

  // W13 · §M correction 2: only a legacy-derived SUCCESSOR can be refused for
  // material edits — a v1 legacy package stays legacy however it is edited
  // (§28.5), and governed successors answer to the Skill gate instead.
  const legacySuccessor = !governed && version.predecessorVersionId !== null;

  if (!flow || flow.length === 0) {
    if (!legacySuccessor) {
      return {
        flow: null,
        governance,
        stageId: version.currentStageId,
        rev: -1,
        legacySuccessorChecked: false,
      };
    }
    // Tier-A legacy successor (no flow anywhere in the chain): prove the
    // successor clone-only against the predecessor's Scenes, and pin that proof
    // to the stage revision — there is no flow proof to carry it.
    const store = await getOwnerScopedDocumentStore(TEACHING_PACKAGE_STAGE_OWNER);
    const document = await store.loadDocument(version.currentStageId);
    if (!document) {
      throw new TeachingPackageError('STAGE_NOT_LIVE', 'the version’s stage is not live');
    }
    await assertLegacySuccessorCloneOnly(pool, version, document.scenes);
    const manifest = await store.readFreshnessManifest(version.currentStageId);
    return {
      flow: null,
      governance,
      stageId: version.currentStageId,
      rev: manifest?.rev ?? 0,
      legacySuccessorChecked: true,
    };
  }
  const store = await getOwnerScopedDocumentStore(TEACHING_PACKAGE_STAGE_OWNER);
  // Planner V3: the revision from before the Stage is read, so a save that lands while it is
  // judged is seen as drift under the lock and judged as well.
  const judgedRev = planner
    ? ((await store.readFreshnessManifest(version.currentStageId))?.rev ?? 0)
    : null;
  const document = await store.loadDocument(version.currentStageId);
  if (!document) {
    throw new TeachingPackageError('STAGE_NOT_LIVE', 'the version’s stage is not live');
  }
  // Check 3 — exact flow first: its error precedence over everything Module 2
  // adds is established behavior, preserved deliberately (§L ordering).
  const outlineRecord = document.outline as
    | { outlines?: Array<{ id: string; teachingStage?: { key: string; flowIndex: number } }> }
    | undefined;
  // g5.v12 (A-32): only the check quizzes the run itself dropped may leave a gap.
  const droppedCheckQuizIds = await readDroppedCheckQuizOutlineIds(pool, version);
  const check = validateExactTeachingFlow(
    document.scenes,
    flow,
    outlineRecord?.outlines,
    droppedCheckQuizIds,
  );
  if (!check.valid && !(teacherDecides(version) && reviewableSequence(check))) {
    throw new TeachingPackageError(
      'TEACHING_MODEL_FLOW_MISMATCH',
      `the scene sequence does not cover the exact Teaching Model Flow (${check.violation.reason})`,
      flowMismatchDetails(
        check.violation,
        document.scenes,
        flow,
        outlineRecord?.outlines,
        droppedCheckQuizIds,
      ),
    );
  }
  // Kafuo Release 1 defers generated games: under a policy-carrying flow
  // (g5.v5+) a game Scene may sit only at a position whose own pinned policy
  // permits one. A g5.v5 draft's game at its game position is history and
  // passes; a game inserted into a game-free g5.v6 package (editor save,
  // agent tool) is refused here; approval requires that same revision unchanged.
  const misplacedGames = findGameScenesOutsideFlow(document.scenes, flow);
  if (misplacedGames.length > 0) {
    throw new TeachingPackageError(
      'GAME_GENERATION_DEFERRED',
      `${misplacedGames.length} learning game Scene(s) sit at a Teaching Model Flow position that does not allow a game; Kafuo Release 1 does not include learning games, so remove them before submitting`,
      { offendingSceneIds: misplacedGames },
    );
  }
  if (!teacherDecides(version)) {
    await assertEssentialSectionsCovered(pool, version.id, document.scenes, document.outline);
    // g5.v12 (EN-6, critical items 27 Nov 2026): the book's coverage and order, re-checked
    // on the live Stage a person edited since the plan's gates. The same two refusals the
    // collect-all reader lists, in the same order; every other model is not checked.
    const bookRules = await checkSubmitBookRules(pool, version, document.scenes, document.outline);
    const uncoveredBook = uncoveredSectionsRefusal(bookRules);
    if (uncoveredBook) throw uncoveredBook;
    const bookOrder = bookOrderRefusal(bookRules);
    if (bookOrder) throw bookOrder;
  }
  const undelivered = await plannerDeliveryRefusal(
    pool as unknown as Queryable,
    version,
    planner,
    document,
  );
  if (undelivered) throw undelivered;
  if (legacySuccessor) {
    await assertLegacySuccessorCloneOnly(pool, version, document.scenes);
  }
  if (governed) {
    // Module 3/4 W3 — the Action gate (plan §7.3/§9.1, point B): an
    // independent re-proof of the PERSISTED current Stage, protecting against
    // post-generation editor / mutation / persistence changes the generation
    // gate cannot see. Sits after exact-flow (whose error precedence is
    // established and stays first) and before the Skill gate; each gate
    // throws its own code with its own offendingSceneIds and none consults
    // another's success (TAE-RQ-022). The whole proof is re-proved under the
    // aggregate advisory lock against submittedStageRev, so this check
    // inherits the flow proof's concurrency protection (TAE-RQ-024).
    // Applicability per §9.3: enforced for governed versions only — tier-A/B
    // legacy and clone-only successors never reach this branch, and a
    // materially edited legacy successor was refused above.
    const actionFindings = validateSceneActionStructure(document.scenes, {
      stage: document.stage,
    });
    if (actionFindings.length > 0) {
      const first = actionFindings[0]!;
      throw new TeachingPackageError(
        first.code,
        `${first.message} (+${actionFindings.length - 1} more Action finding(s))`,
        {
          offendingSceneIds: [...new Set(actionFindings.map((finding) => finding.sceneId))],
          // Identity only (TAE-RQ-027): no narration, content, or source text.
          findings: actionFindings.map((finding) => ({
            sceneId: finding.sceneId,
            actionId: finding.actionId,
            actionType: finding.actionType,
            path: finding.path,
            category: finding.category,
            code: finding.code,
          })),
        },
      );
    }
    // RSS 7.5.6 — the visual approval gate. Every learner-visible image must
    // hold an `approved` compliance verdict; `rejected` / `unresolved` blocks
    // the transition (fail closed) with an actionable scene + element list.
    const visualFindings = await collectStageVisualFindings(document.scenes, {
      textPolicy: resolveImageTextPolicy(document.stage.textDirection),
      allowInherited: (id) => stageBelongsToVersionLesson(pool, id, version.id, version.tenantId),
    });
    if (visualFindings.length > 0) {
      throw new TeachingPackageError(
        'VISUAL_COMPLIANCE_UNAPPROVED',
        `${visualFindings.length} learner-visible image(s) do not hold an approved visual-compliance verdict; replace or regenerate them before submitting`,
        {
          offendingSceneIds: [...new Set(visualFindings.map((finding) => finding.sceneId))],
          findings: visualFindings,
        },
      );
    }
    await enforceGovernedSkillGate(document.scenes, flow, version, pool);
  }
  // Owner, 28 Nov 2026 (the code does not have the last word): last of all, the warnings a
  // person may accept. Every refusal above is a hard one and comes first; only a package
  // with nothing else wrong reaches its warnings. The same point in `submitBlockers`.
  // Native warnings are resolved with the exact review inputs under the Stage lock.
  if (version.teachingMode !== 'whiteboard') {
    await refuseUnacceptedGateWarnings(
      pool as unknown as Queryable,
      'submit',
      version,
      acceptedWarnings,
    );
  }
  // The revision the proof is tied to. Read through the same store so the read
  // stays owner-scoped; the transaction re-reads it and refuses a mismatch.
  const manifest = await store.readFreshnessManifest(version.currentStageId);
  return {
    flow,
    governance,
    stageId: version.currentStageId,
    rev: judgedRev ?? manifest?.rev ?? 0,
    legacySuccessorChecked: legacySuccessor,
  };
}

/**
 * Round 2 (review finding 8): the readiness blocker of a development-model draft whose
 * retained guide could not be read (`submitBlockers` only; Submit itself fails on that read).
 */
export const ASSESSMENT_AUTHORITY_UNVERIFIED = 'ASSESSMENT_AUTHORITY_UNVERIFIED';

/** One reason Submit would refuse, as the refusal's own code, message and details. */
export interface SubmitBlocker {
  code: string;
  message: string;
  details?: unknown;
}

/**
 * Every Submit blocker of a version, collected instead of thrown (Kafuo Agent
 * API plan §1.5, A3) — the read behind `agent-read/readiness`. It mirrors
 * `prepareSubmitValidation` branch for branch and calls the SAME predicates in
 * the SAME order (the generation-issue gate, the governed-without-flow refusal,
 * the legacy tier-A path, STAGE_NOT_LIVE, exact flow, game deferral, essential
 * coverage, legacy successor clone-only, the governed Action, visual and Skill
 * gates) plus the locked transaction's status and live-stage checks and, last, its
 * A-34 stale-review refusal (`PACKAGE_REVIEW_STALE`), so its
 * FIRST blocker is the refusal `submitForReview` throws. Gate granularity: each
 * gate contributes at most one blocker (the Skill gate its first failure).
 * `submitForReview` and `prepareSubmitValidation` are not changed by it.
 *
 * Read-only: no lock, no transaction, no write. The one divergence: the visual
 * gate reads stored compliance verdicts only (no vision call, no verdict write),
 * so a never-screened image reads as unresolved here — fail closed.
 *
 * Owner, 28 Nov 2026: the warnings a person may accept are listed like every other
 * blocker, at the same point where Submit refuses on them. Given the same acceptances as
 * Submit, the FIRST blocker is still the refusal `submitForReview` throws. Without any (the
 * agent-read readiness, whose caller can waive nothing) a warning is a blocker: it says a
 * person must decide.
 */
export interface SubmitBlockersOptions {
  /** The acceptances `submitForReview` would be given. */
  acceptedWarnings?: readonly WarningAcceptanceRef[];
}

export async function submitBlockers(
  pool: ConnectableQueryable,
  versionId: string,
  tenantId: string,
  options: SubmitBlockersOptions = {},
): Promise<SubmitBlocker[]> {
  const version = await readVersion(pool, versionId, { tenantId });
  if (!version) {
    throw new TeachingPackageError('NOT_FOUND', `teaching package ${versionId} not found`);
  }
  if (version.status !== 'draft' && version.status !== 'rejected') {
    const refusal = invalidTransition(version.status, 'submit for review');
    return [{ code: refusal.code, message: refusal.message, details: refusal.details }];
  }
  const blockers: SubmitBlocker[] = [];
  const collect = async (gate: () => unknown): Promise<void> => {
    try {
      await gate();
    } catch (error) {
      if (!(error instanceof TeachingPackageError)) throw error;
      blockers.push({
        code: error.code,
        message: error.message,
        ...(error.details === undefined ? {} : { details: error.details }),
      });
    }
  };
  const stageNotLive = () =>
    new TeachingPackageError('STAGE_NOT_LIVE', 'the version’s stage is not live');
  // The transaction's `lockStageMetaLive`, as a plain read (no FOR UPDATE).
  const stageMetaLive = async () => {
    const result = await pool.query<StageMetaLockRow>(
      `SELECT owner_id, deleted_at FROM stage_meta WHERE stage_id = $1`,
      [version.currentStageId],
    );
    const row = result.rows[0];
    if (!row || row.deleted_at !== null) {
      throw new TeachingPackageError(
        'STAGE_NOT_LIVE',
        `stage ${version.currentStageId} is not live`,
      );
    }
  };
  // A-34: the transaction's stale-review refusal, as a plain read (after the live check,
  // as in Submit).
  const reviewFresh = async () => {
    const manifest = await readStageFreshnessManifest(
      version.currentStageId,
      pool as unknown as Queryable,
    );
    await refuseStaleReview(pool as unknown as Queryable, version, manifest?.rev ?? 0);
  };

  const store = await getOwnerScopedDocumentStore(TEACHING_PACKAGE_STAGE_OWNER);
  const document = await store.loadDocument(version.currentStageId);
  if (document) {
    // Round 2 (review finding 8): this is a READ. When the retained guide cannot be read the
    // assessments cannot be verified, which is a blocker to list (no detail of the fault in
    // it), not a failed request. Submit and Approve still fail closed on the same read. The
    // stored marks are listed either way.
    let derived = document;
    try {
      derived = await withDerivedAuthorityIssues(pool as unknown as Queryable, version, document);
    } catch (error) {
      log.warn(
        `version ${version.id}: the assessment authority of the draft could not be derived`,
        JSON.stringify(describeErrorSafely(error)),
      );
      blockers.push({
        code: ASSESSMENT_AUTHORITY_UNVERIFIED,
        message:
          'the in-slide assessments of this draft could not be verified against the teacher guide right now; try again',
      });
    }
    await collect(() => refuseSlidesNeedingRegeneration(derived, version));
  }
  // The same place as Submit's: an unknown mathematics Planner is listed, and what its lesson
  // owes is not judged by a rule that is not its own.
  let planner: GenerationInputSnapshot | null = null;
  await collect(async () => {
    planner = await readSubmitPlanner(pool as unknown as Queryable, version);
  });
  const flow = await readFlowForVersion(pool, version.id);
  const governance = await readTeachingSkillsGovernanceForVersion(pool, version.id);
  const governed = !!governance?.contract;
  if (governed && (!flow || flow.length === 0)) {
    blockers.push({
      code: 'SKILL_POLICY_REQUIRED',
      message: 'the governed version records no Teaching Model Flow to validate Skills against',
      details: { versionId: version.id },
    });
    return blockers;
  }
  const legacySuccessor = !governed && version.predecessorVersionId !== null;

  if (!flow || flow.length === 0) {
    if (legacySuccessor) {
      if (!document) {
        await collect(() => {
          throw stageNotLive();
        });
        return blockers;
      }
      await collect(() => assertLegacySuccessorCloneOnly(pool, version, document.scenes));
    }
    await collect(stageMetaLive);
    await collect(reviewFresh);
    return blockers;
  }
  if (!document) {
    await collect(() => {
      throw stageNotLive();
    });
    return blockers;
  }
  const outlineRecord = document.outline as
    | { outlines?: Array<{ id: string; teachingStage?: { key: string; flowIndex: number } }> }
    | undefined;
  const droppedCheckQuizIds = await readDroppedCheckQuizOutlineIds(pool, version);
  await collect(() => {
    const check = validateExactTeachingFlow(
      document.scenes,
      flow,
      outlineRecord?.outlines,
      droppedCheckQuizIds,
    );
    if (!check.valid && !(teacherDecides(version) && reviewableSequence(check))) {
      throw new TeachingPackageError(
        'TEACHING_MODEL_FLOW_MISMATCH',
        `the scene sequence does not cover the exact Teaching Model Flow (${check.violation.reason})`,
        flowMismatchDetails(
          check.violation,
          document.scenes,
          flow,
          outlineRecord?.outlines,
          droppedCheckQuizIds,
        ),
      );
    }
  });
  await collect(() => {
    const misplacedGames = findGameScenesOutsideFlow(document.scenes, flow);
    if (misplacedGames.length > 0) {
      throw new TeachingPackageError(
        'GAME_GENERATION_DEFERRED',
        `${misplacedGames.length} learning game Scene(s) sit at a Teaching Model Flow position that does not allow a game; Kafuo Release 1 does not include learning games, so remove them before submitting`,
        { offendingSceneIds: misplacedGames },
      );
    }
  });
  if (!teacherDecides(version)) {
    await collect(() =>
      assertEssentialSectionsCovered(pool, version.id, document.scenes, document.outline),
    );
    // g5.v12 (EN-6): the book's coverage and order, each finding its own blocker.
    const bookRules = await checkSubmitBookRules(pool, version, document.scenes, document.outline);
    await collect(async () => {
      const refusal = uncoveredSectionsRefusal(bookRules);
      if (refusal) throw refusal;
    });
    await collect(async () => {
      const refusal = bookOrderRefusal(bookRules);
      if (refusal) throw refusal;
    });
  }
  await collect(async () => {
    const refusal = await plannerDeliveryRefusal(
      pool as unknown as Queryable,
      version,
      planner,
      document,
    );
    if (refusal) throw refusal;
  });
  if (legacySuccessor) {
    await collect(() => assertLegacySuccessorCloneOnly(pool, version, document.scenes));
  }
  if (governed) {
    await collect(() => {
      const actionFindings = validateSceneActionStructure(document.scenes, {
        stage: document.stage,
      });
      if (actionFindings.length > 0) {
        const first = actionFindings[0]!;
        throw new TeachingPackageError(
          first.code,
          `${first.message} (+${actionFindings.length - 1} more Action finding(s))`,
          {
            offendingSceneIds: [...new Set(actionFindings.map((finding) => finding.sceneId))],
            findings: actionFindings.map((finding) => ({
              sceneId: finding.sceneId,
              actionId: finding.actionId,
              actionType: finding.actionType,
              path: finding.path,
              category: finding.category,
              code: finding.code,
            })),
          },
        );
      }
    });
    await collect(async () => {
      const { getVerdictStore, screenVisualWithDefaults } =
        await import('@/lib/server/visual-compliance');
      // Stored verdicts only: never a vision call, never a verdict write, and no
      // schema DDL (`peek` skips the store's ensure). An image with no stored
      // verdict is reported `unscreened`: the real Submit would screen it now
      // and might approve it, so this blocker is advisory for those images.
      let unscreened = 0;
      const readOnlyStore = {
        get: async (profileId: string, checksum: string) => {
          const verdicts = await getVerdictStore();
          const peek = (verdicts as { peek?: typeof verdicts.get }).peek;
          const stored = await (peek
            ? peek.call(verdicts, profileId, checksum)
            : verdicts.get(profileId, checksum));
          if (!stored || stored.verdict === 'unresolved') unscreened += 1;
          return stored;
        },
        put: async () => {},
      };
      const visualFindings = await collectStageVisualFindings(document.scenes, {
        textPolicy: resolveImageTextPolicy(document.stage.textDirection),
        allowInherited: (id) => stageBelongsToVersionLesson(pool, id, version.id, version.tenantId),
        screen: (bytes, options) =>
          screenVisualWithDefaults(bytes, options, { store: readOnlyStore, vision: undefined }),
      });
      if (visualFindings.length > 0) {
        throw new TeachingPackageError(
          'VISUAL_COMPLIANCE_UNAPPROVED',
          `${visualFindings.length} learner-visible image(s) do not hold an approved visual-compliance verdict; replace or regenerate them before submitting`,
          {
            offendingSceneIds: [...new Set(visualFindings.map((finding) => finding.sceneId))],
            findings: visualFindings,
            verdict_source: 'stored_only',
            ...(unscreened > 0 ? { unscreened: true, unscreened_count: unscreened } : {}),
          },
        );
      }
    });
    await collect(() => enforceGovernedSkillGate(document.scenes, flow, version, pool));
  }
  // The same point as Submit's `prepareSubmitValidation`, last of all.
  const gateWarnings = () =>
    refuseUnacceptedGateWarnings(
      pool as unknown as Queryable,
      'submit',
      version,
      options.acceptedWarnings,
    );
  if (version.teachingMode !== 'whiteboard') await collect(gateWarnings);
  await collect(stageMetaLive);
  await collect(reviewFresh);
  if (version.teachingMode === 'whiteboard' && document) {
    await collect(() => refuseBrokenWhiteboardRenderedEvidence(version, document.scenes));
    await collect(gateWarnings);
  }
  return blockers;
}

/**
 * The governed Submit gate — §L checks 4–11, INVOKED from the W12 validators
 * (never re-implemented) in the plan's fixed order. Runs only behind the W6
 * governance discriminator (`governed === true`), so a legacy package can
 * never produce a Skill error. Every failure here keeps the package out of
 * `in_review` (FR-TS-052, AC-TS-020).
 *
 * The SCENES are the selection carrier the gate validates: they are what
 * persists through editing, what the W14 mutation route writes, and what the
 * W16 panel inspects — the outline record keeps the generation-time selection
 * as history.
 */
async function enforceGovernedSkillGate(
  scenes: readonly AppScene[],
  flow: readonly unknown[],
  version: TeachingPackageVersion,
  pool: ConnectableQueryable,
): Promise<void> {
  const typedFlow = flow as readonly TeachingFlowEntry[];
  // Checks 4–9 — deterministic validators, first failure wins (§L order).
  const deterministic = [
    () => validateFlowSkillPolicies(typedFlow),
    () => validateFlowPolicySatisfiability(typedFlow),
    () => validateSkillReferencesResolve(typedFlow, scenes),
    () => validateRequiredSkillSatisfaction(scenes, typedFlow),
    () => validateSkillAssignmentStructure(scenes, typedFlow),
    () => validateSceneClassifications(scenes),
  ];
  for (const validate of deterministic) {
    const failure = validate();
    if (failure && teacherDecides(version) &&
      (failure.code === 'SKILL_REQUIREMENT_UNSATISFIED' ||
       failure.code === 'SCENE_CLASSIFICATION_INVALID')) continue;
    if (failure) throw toTeachingPackageError(failure);
  }

  // Check 10 — alignment is a RECOMPUTATION, not a lookup (§K): each Scene's
  // current material fingerprint, assignment and classification are re-derived
  // against its baseline. Known or unresolved mismatch blocks Submit —
  // uncertainty is never silently resolved as success (FR-TS-044, VAL-TS-010).
  const misaligned = scenes
    .map((scene) => ({ scene, derivation: deriveSceneAlignment(scene) }))
    .filter((entry) => !entry.derivation.aligned);
  if (misaligned.length > 0) {
    throw new TeachingPackageError(
      'SKILL_ALIGNMENT_UNRESOLVED',
      `${misaligned.length === 1 ? 'one Scene requires' : `${misaligned.length} Scenes require`} alignment validation before submit — ${misaligned
        .map((entry) => `${entry.scene.id} (${entry.derivation.state})`)
        .join(', ')}; confirm, correct, or regenerate before submitting`,
      {
        offendingSceneIds: misaligned.map((entry) => entry.scene.id),
        alignment: misaligned.map((entry) => ({
          sceneId: entry.scene.id,
          alignmentState: entry.derivation.state,
          ...(entry.derivation.reason ? { reason: entry.derivation.reason } : {}),
        })),
      },
    );
  }

  // Check 11 — lineage intact (§L): a governed version whose declared
  // (key, version) no longer matches the producing attempt's carries Skill
  // lineage validated against a different model's policy; the model-change ⟹
  // Stage-replacement invariant (§B.12) means no current path can produce
  // this — the check turns that argument into something the gate enforces.
  // Approved immutability, the other half of check 11, is the existing
  // Stage-resident machinery (assertStageWritable + submittedStageRev) and
  // adds nothing here.
  const producingModel = await readProducingAttemptTeachingModel(pool, version.id);
  const drift = teachingModelLineageDrift(version.teachingModel, producingModel);
  if (drift) {
    throw new TeachingPackageError(
      'STALE_STATE',
      `the version declares Teaching Model ${drift.declared.key}@${drift.declared.version} but its Scene Skill lineage was produced under ${drift.producing.key}@${drift.producing.version}; the Scenes must be regenerated under the declared model before submit`,
      {
        reason: 'teaching_model_lineage_drift',
        declaredTeachingModel: drift.declared,
        producingTeachingModel: drift.producing,
      },
    );
  }
}

/** A drifted stage calls for a fresh proof after releasing the transaction locks. */
type SubmitAttempt = { drifted: true } | { drifted: false; version: TeachingPackageVersion };

/** Submit for review: draft|rejected → in_review; captures the stage revision. */
export async function submitForReview(
  pool: ConnectableQueryable,
  command: LifecycleCommandContext,
): Promise<TeachingPackageVersion> {
  // The exact-flow proof is taken before the aggregate lock, so it can go stale
  // if the Stage is written in between. The transaction below refuses a stale
  // proof rather than submitting an experience it never validated; one retry
  // re-proves it, so a concurrent Editor save costs a retry, not a failure.
  const MAX_VALIDATION_ATTEMPTS = 2;
  for (let attempt = 1; ; attempt += 1) {
    const prepared = await prepareSubmitValidation(
      pool,
      command.versionId,
      command.tenantId,
      command.acceptedWarnings,
    );
    const outcome = await runTransition<SubmitAttempt>(
      pool,
      command,
      async (tx, locked, actorRef, now, live) => {
        // GTP fix-plan V1.1 F9(a): an isolated review copy stays a draft forever.
        refuseReviewCopy(locked, 'be submitted for review');
        if (locked.status !== 'draft' && locked.status !== 'rejected') {
          throw invalidTransition(locked.status, 'submit for review');
        }
        assertWhiteboardModelForMode(locked.teachingMode, locked.teachingModel);
        assertLiveStage(locked.currentStageId, live);
        // Authoritative re-reads, all on `tx` — nothing below takes a second
        // connection while this transaction holds the aggregate lock.
        const flow = await readFlowForVersion(tx, locked.id);
        // Governance is re-derived UNDER the lock, exactly as the flow is
        // (plan §B.13): the advisory derivation above can go stale, and a
        // future Skill gate (W17) must consume this locked value, never the
        // advisory one. A contract drift between the two invalidates the proof
        // the same way a stage-revision drift does — retried, never errored.
        const governance = await readTeachingSkillsGovernanceForVersion(tx, locked.id);
        const manifest = await readStageFreshnessManifest(locked.currentStageId, tx);
        const currentRev = manifest?.rev ?? 0;
        if (flow && flow.length > 0) {
          // Pre-submit exact-flow gate (plan §4.3.9): a version generated under
          // a Kafuo Teaching Model Flow may enter review only with a scene
          // sequence that still covers the flow exactly — manual
          // add/delete/reorder cannot violate the sequence. Legacy versions
          // with no recorded flow skip the gate.
          const proofHolds =
            prepared !== null &&
            prepared.flow !== null &&
            prepared.stageId === locked.currentStageId &&
            prepared.rev === currentRev &&
            prepared.governance?.contract === governance?.contract;
          // Returned, not thrown: see `SubmitAttempt`. The transaction commits
          // having changed nothing, and the caller re-proves the flow.
          if (!proofHolds) return { drifted: true };
        } else if (
          prepared !== null &&
          prepared.legacySuccessorChecked &&
          locked.predecessorVersionId !== null
        ) {
          // W13: a tier-A legacy successor has no flow proof to pin, so the
          // clone-only material comparison is pinned to the stage revision it
          // inspected — a concurrent Scene write between the advisory compare
          // and this lock invalidates the proof the same way a revision drift
          // invalidates the flow proof above.
          if (prepared.stageId !== locked.currentStageId || prepared.rev !== currentRev) {
            return { drifted: true };
          }
        }
        // Round 2 (review finding 3): the issue gate above read the draft BEFORE the
        // revision this submission pins, so a save landing in between could enter review
        // with a blocking mark. On a development-model (g5.v16) version the gate runs again
        // here, on `tx`, under the `stage_meta` lock: these are the scenes being submitted.
        // Every pinned version is not re-read.
        const lockedDraft = await lockedStageWithDerivedAuthorityIssues(tx, locked);
        if (lockedDraft) refuseSlidesNeedingRegeneration(lockedDraft as never, locked);
        // A-34: a finished AI review of another revision of this Stage (an edit after its
        // verdict, or a row from before A-34) is no verdict on what is submitted:
        // PACKAGE_REVIEW_STALE (409); Regenerate flagged asks a fresh review.
        await refuseStaleReview(tx, locked, currentRev);
        // SCI-02 (29 Nov 2026): after the stale-review check so the teacher sees
        // PACKAGE_REVIEW_STALE first when a fresh review can settle the report.
        const scenes = await readStageScenesOn(tx, locked.currentStageId);
        await refuseUnverifiedScientificIssueReports(tx, {
          tenantId: locked.tenantId,
          versionId: locked.id,
          stageId: locked.currentStageId,
          scenes,
        });
        if (locked.teachingMode === 'whiteboard') {
          await refuseBrokenWhiteboardRenderedEvidence(locked, scenes);
          await refuseUnacceptedGateWarnings(tx, 'submit', locked, command.acceptedWarnings);
        }
        const updated = await updateVersionStatus(tx, locked.id, {
          status: 'in_review',
          submittedAt: now,
          // The revision just verified against the validated document, so
          // `approve`'s STAGE_CHANGED_SINCE_SUBMISSION re-check compares
          // against the experience the gate actually inspected.
          submittedStageRev: currentRev,
          now,
        });
        await appendEvent(tx, {
          versionId: locked.id,
          eventType: locked.status === 'draft' ? 'submitted_for_review' : 'resubmitted',
          fromStatus: locked.status,
          toStatus: 'in_review',
          actorRef,
          comment: command.comment ?? null,
          createdAt: now,
        });
        await emitStatusChanged(tx, updated!, locked.status, actorRef, now);
        return { drifted: false, version: updated! };
      },
    );

    if (!outcome.drifted) {
      // Dead end (a): an edit successor's first review of its Stage, after the commit
      // (best effort; never fails the submit). One per Stage: a resubmit queues nothing.
      // It composes with A-34: a successor with no review of its Stage is never STALE.
      // The import is dynamic for load weight (the reviewer, fix-loop and generation
      // graph), as webhook-delivery loads it; its failure is caught with the call's.
      if (outcome.version.currentAttemptId === null) {
        const versionId = outcome.version.id;
        await import('@/lib/server/teaching-package/package-review-refix')
          .then(({ queueSuccessorStageReview }) =>
            queueSuccessorStageReview(pool, { tenantId: command.tenantId, versionId }),
          )
          .catch((error: unknown) =>
            log.warn(
              `version ${versionId}: the edit successor's first AI review was not queued`,
              JSON.stringify(describeErrorSafely(error)),
            ),
          );
      }
      return outcome.version;
    }
    if (attempt >= MAX_VALIDATION_ATTEMPTS) {
      throw new TeachingPackageError(
        'STALE_STATE',
        'the stage kept changing while the submission was being validated; submit again',
      );
    }
    // Re-prove the flow against the Stage as it now stands.
  }
}

/** Start a manual review edit: in_review → draft; clears the captured revision. */
export async function startReviewEdit(
  pool: ConnectableQueryable,
  command: LifecycleCommandContext,
): Promise<TeachingPackageVersion> {
  return runTransition(pool, command, async (tx, locked, actorRef, now) => {
    if (locked.status !== 'in_review') {
      throw invalidTransition(locked.status, 'start a review edit');
    }
    const updated = await updateVersionStatus(tx, locked.id, {
      status: 'draft',
      submittedStageRev: null,
      now,
    });
    await appendEvent(tx, {
      versionId: locked.id,
      eventType: 'review_edit_started',
      fromStatus: locked.status,
      toStatus: 'draft',
      actorRef,
      comment: command.comment ?? null,
      createdAt: now,
    });
    await emitStatusChanged(tx, updated!, locked.status, actorRef, now);
    return updated!;
  });
}

/** Reject: in_review → rejected. A meaningful reason is mandatory (BR-035). */
export async function reject(
  pool: ConnectableQueryable,
  command: LifecycleCommandContext & { reason: string },
): Promise<TeachingPackageVersion> {
  const reason = command.reason?.trim() ?? '';
  if (reason.length === 0) {
    throw new TeachingPackageError(
      'REASON_REQUIRED',
      'a rejection requires a non-empty reason (1..4000 characters)',
    );
  }
  if (reason.length > REASON_MAX_LENGTH) {
    throw new TeachingPackageError(
      'REASON_REQUIRED',
      `a rejection reason must be at most ${REASON_MAX_LENGTH} characters`,
    );
  }
  return runTransition(pool, command, async (tx, locked, actorRef, now) => {
    if (locked.status !== 'in_review') {
      throw invalidTransition(locked.status, 'reject');
    }
    const updated = await updateVersionStatus(tx, locked.id, {
      status: 'rejected',
      now,
    });
    await appendEvent(tx, {
      versionId: locked.id,
      eventType: 'rejected',
      fromStatus: locked.status,
      toStatus: 'rejected',
      actorRef,
      reason,
      comment: command.comment ?? null,
      ...(locked.teachingMode && locked.submittedStageRev !== null
        ? {
            data: {
              comparisonSnapshot: {
                stageId: locked.currentStageId,
                revision: locked.submittedStageRev,
              },
            },
          }
        : {}),
      createdAt: now,
    });
    await emitStatusChanged(tx, updated!, locked.status, actorRef, now);
    return updated!;
  });
}

/**
 * Approve: in_review → approved, atomically superseding the item's previous
 * approved version (BR-047). Demote first, then promote; both updates and both
 * events are one transaction. The submitted experience must be unchanged since
 * submission (revision re-check), and a single-approved index violation maps
 * to APPROVAL_CONFLICT.
 */
export async function approve(
  pool: ConnectableQueryable,
  command: LifecycleCommandContext,
): Promise<TeachingPackageVersion> {
  // The same generation-issue gate as submit (21 Nov 2026), read before the
  // transaction: the revision re-check inside it proves the stage did not move, so
  // these are the submitted scenes. Any other status keeps its own refusal.
  const approving = await readVersion(pool, command.versionId, { tenantId: command.tenantId });
  if (approving && approving.status === 'in_review') {
    assertWhiteboardModelForMode(approving.teachingMode, approving.teachingModel);
    await refuseStageWithGenerationIssues(pool, approving);
  }
  // GTP fix-plan V1.1 A3 rule 7 / P2 GT-02c: a new g5.v16 approval durably persists its
  // attempt-protection classification (including proofActivityId) in the `approved` event
  // (existing JSONB `data`, no migration). Strict on g5.v16: if classification fails, refuse
  // approval rather than publishing an unclassified protected package.
  const { attemptProtectionForApproval, invalidateProtectedMedia } =
    await import('@/lib/server/teaching-package/protected-media');
  const { markProtectedStage } =
    await import('@/lib/server/teaching-package/protected-stage-marker');
  const isDevApproval =
    Boolean(approving) &&
    approving!.status === 'in_review' &&
    allowsDevelopmentVisualActions({ version: approving!.teachingModel?.version });
  const attemptProtection = isDevApproval
    ? await attemptProtectionForApproval(approving!, {
        strict: true,
        forceClassify: true,
        context: async (versionId, tenantId) => {
          const { cachedStageReleaseContext } =
            await import('@/lib/server/teaching-package/learner-attempt-hold');
          return cachedStageReleaseContext(pool, versionId, tenantId);
        },
      })
    : null;
  const approved = await runTransition(pool, command, async (tx, locked, actorRef, now, live) => {
    if (locked.status !== 'in_review') {
      throw invalidTransition(locked.status, 'approve');
    }
    assertWhiteboardModelForMode(locked.teachingMode, locked.teachingModel);
    assertLiveStage(locked.currentStageId, live);
    if (locked.submittedStageRev === null) {
      throw new TeachingPackageError(
        'STAGE_CHANGED_SINCE_SUBMISSION',
        'the version has no captured submission revision',
      );
    }
    const manifest = await readStageFreshnessManifest(locked.currentStageId, tx);
    const currentRev = manifest?.rev ?? 0;
    if (currentRev !== locked.submittedStageRev) {
      throw new TeachingPackageError(
        'STAGE_CHANGED_SINCE_SUBMISSION',
        'the stage changed after submission; submit the current experience for review again',
        { submittedStageRev: locked.submittedStageRev, currentRev },
      );
    }
    // A-34, the defence on the TE side of Approve: the same stale-verdict rule as submit.
    await refuseStaleReview(tx, locked, currentRev);
    // SCI-02 (29 Nov 2026): after stale-review, reading slides on `tx` (never the document store).
    const scenes = await readStageScenesOn(tx, locked.currentStageId);
    await refuseUnverifiedScientificIssueReports(tx, {
      tenantId: locked.tenantId,
      versionId: locked.id,
      stageId: locked.currentStageId,
      scenes,
    });
    await refuseBrokenWhiteboardRenderedEvidence(locked, scenes);
    // Owner, 28 Nov 2026: the warnings a person may accept, after every hard refusal, so
    // the approval never turns on them before the Stage is the submitted one and reviewed.
    await refuseUnacceptedGateWarnings(tx, 'approve', locked, command.acceptedWarnings);

    const predecessor = await readApprovedVersion(tx, {
      tenantId: locked.tenantId,
      learningItem: locked.learningItem,
    });
    if (predecessor && predecessor.id !== locked.id) {
      const lockedPredecessor = await readVersionForUpdate(tx, predecessor.id, {
        tenantId: locked.tenantId,
      });
      try {
        const updatedPredecessor = await updateVersionStatus(tx, lockedPredecessor!.id, {
          status: 'superseded',
          supersededAt: now,
          supersededByVersionId: locked.id,
          now,
        });
        await appendEvent(tx, {
          versionId: lockedPredecessor!.id,
          eventType: 'superseded',
          fromStatus: 'approved',
          toStatus: 'superseded',
          actorRef,
          relatedVersionId: locked.id,
          createdAt: now,
        });
        await emitStatusChanged(tx, updatedPredecessor!, 'approved', actorRef, now);
      } catch (error) {
        if (isPgUniqueViolation(error)) {
          throw new TeachingPackageError(
            'APPROVAL_CONFLICT',
            'another version is already approved for this learning item',
          );
        }
        throw error;
      }
    }

    try {
      const updated = await updateVersionStatus(tx, locked.id, {
        status: 'approved',
        approvedAt: now,
        now,
      });
      const comparisonSnapshot = locked.teachingMode
        ? { stageId: locked.currentStageId, revision: currentRev }
        : null;
      const protection =
        attemptProtection?.stageId === locked.currentStageId ? attemptProtection : null;
      const eventData = {
        ...(protection ? { attemptProtection: protection } : {}),
        ...(comparisonSnapshot ? { comparisonSnapshot } : {}),
      };
      await appendEvent(tx, {
        versionId: locked.id,
        eventType: 'approved',
        fromStatus: 'in_review',
        toStatus: 'approved',
        actorRef,
        comment: command.comment ?? null,
        relatedVersionId: predecessor && predecessor.id !== locked.id ? predecessor.id : null,
        data: protection || comparisonSnapshot ? eventData : null,
        createdAt: now,
      });
      await emitStatusChanged(tx, updated!, 'in_review', actorRef, now);
      return updated!;
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        throw new TeachingPackageError(
          'APPROVAL_CONFLICT',
          'another version is already approved for this learning item',
        );
      }
      throw error;
    }
  });
  // A3 rule 6 / P2 GT-02c: durably mark the approved g5.v16 Stage (and any referenced
  // predecessor Stages) and drop cached classifications so cold faults fail closed immediately.
  if (isDevApproval && approved.currentStageId) {
    await markProtectedStage(approved.currentStageId);
    for (const file of attemptProtection?.protectedMedia ?? []) {
      const refStage = file.split('/')[0];
      if (refStage && refStage !== approved.currentStageId) {
        await markProtectedStage(refStage);
      }
    }
  }
  invalidateProtectedMedia();
  return approved;
}

/**
 * Discard a never-approved successor: draft|rejected (with a predecessor) →
 * discarded (terminal). An in_review successor must first start an edit or be
 * rejected; v1, approved, superseded, and discarded versions are refused.
 */
export async function discardSuccessor(
  pool: ConnectableQueryable,
  command: LifecycleCommandContext,
): Promise<TeachingPackageVersion> {
  return runTransition(pool, command, async (tx, locked, actorRef, now) => {
    // GTP fix-plan V1.1 F9(a): a review copy is removed (`removeReviewCopy`), never discarded
    // (a discard writes an append-only event and would keep the copy forever).
    refuseReviewCopy(locked, 'be discarded; remove it instead');
    if (locked.status === 'in_review') {
      throw new TeachingPackageError(
        'INVALID_TRANSITION',
        'an in_review successor must start an edit or be rejected before it can be discarded',
      );
    }
    if (
      locked.status === 'approved' ||
      locked.status === 'superseded' ||
      locked.status === 'discarded'
    ) {
      throw invalidTransition(locked.status, 'discard');
    }
    if (locked.predecessorVersionId === null) {
      throw new TeachingPackageError(
        'NOT_A_SUCCESSOR',
        'only a never-approved successor may be discarded; version 1 has no predecessor',
      );
    }
    const updated = await updateVersionStatus(tx, locked.id, {
      status: 'discarded',
      discardedAt: now,
      now,
    });
    await appendEvent(tx, {
      versionId: locked.id,
      eventType: 'discarded',
      fromStatus: locked.status,
      toStatus: 'discarded',
      actorRef,
      comment: command.comment ?? null,
      createdAt: now,
    });
    await emitStatusChanged(tx, updated!, locked.status, actorRef, now);
    return updated!;
  });
}

/**
 * Create a draft successor from an approved version (§5/§7): clone the
 * approved Stage server-side first, then insert the new version row in one
 * lifecycle transaction. The clone commits atomically on its own; if the
 * version transaction then fails, compensation tombstones the orphan clone
 * (it is unreferenced, so the guard allows it) and the error is rethrown —
 * no Stage-less or Stage-dangling version can exist.
 */
export async function createSuccessor(
  pool: ConnectableQueryable,
  command: { versionId: string; tenantId: string; actorRef: string; comment?: string },
): Promise<TeachingPackageVersion> {
  const actorRef = assertActorRef(command.actorRef);
  assertComment(command.comment);
  if (typeof command.tenantId !== 'string' || command.tenantId.trim() === '') {
    throw new TeachingPackageError(
      'TENANT_REQUIRED',
      'tenantContext.tenantId must be a non-empty string',
    );
  }

  const source = await readVersion(pool, command.versionId, { tenantId: command.tenantId });
  if (!source) {
    throw new TeachingPackageError('NOT_FOUND', `teaching package ${command.versionId} not found`);
  }
  if (source.status !== 'approved') {
    throw invalidTransition(source.status, 'create a successor from');
  }
  const sourceAggregate: TeachingPackageAggregateKey = {
    tenantId: source.tenantId,
    learningItem: source.learningItem,
  };
  const active = await readActiveVersion(pool, sourceAggregate);
  if (active) {
    throw new TeachingPackageError(
      'ACTIVE_SUCCESSOR_EXISTS',
      `learning item ${source.learningItem.type}:${source.learningItem.id} already has an active successor (version ${active.version})`,
      { activeVersionId: active.id },
    );
  }

  const store = await getOwnerScopedDocumentStore(TEACHING_PACKAGE_STAGE_OWNER);
  const { stageId } = await cloneStageForSuccessor(store, source.currentStageId, {
    producerRef: source.id,
  });

  const withTransaction = nodePostgresTransaction(pool);
  const successorId = `tpv-${randomBytes(9).toString('base64url')}`;
  try {
    return await withTransaction(async (tx) => {
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        itemLockKey(sourceAggregate),
      ]);
      await lockStageMetaLive(tx, stageId);
      const lockedSource = await readVersionForUpdate(tx, command.versionId, {
        tenantId: command.tenantId,
      });
      if (!lockedSource || lockedSource.status !== 'approved') {
        throw new TeachingPackageError(
          'INVALID_TRANSITION',
          'the source version is no longer approved',
        );
      }
      const racedActive = await readActiveVersion(tx, sourceAggregate);
      if (racedActive) {
        throw new TeachingPackageError(
          'ACTIVE_SUCCESSOR_EXISTS',
          'another successor became active while this one was being created',
          { activeVersionId: racedActive.id },
        );
      }
      const versionNumber = await nextVersionNumber(tx, sourceAggregate);
      const now = Date.now();
      try {
        const created = await insertVersion(tx, {
          id: successorId,
          aggregate: sourceAggregate,
          version: versionNumber,
          status: 'draft',
          currentStageId: stageId,
          currentAttemptId: null,
          teachingModel: lockedSource.teachingModel,
          teachingMode: lockedSource.teachingMode,
          predecessorVersionId: lockedSource.id,
          now,
        });
        await appendEvent(tx, {
          versionId: created.id,
          eventType: 'successor_created',
          fromStatus: null,
          toStatus: 'draft',
          actorRef,
          comment: command.comment ?? null,
          relatedVersionId: lockedSource.id,
          data: {
            clonedFromVersionId: lockedSource.id,
            sourceStageId: lockedSource.currentStageId,
            stageId,
          },
          createdAt: now,
        });
        return created;
      } catch (error) {
        if (isPgUniqueViolation(error)) {
          throw new TeachingPackageError(
            'ACTIVE_SUCCESSOR_EXISTS',
            'another successor won the race for this learning item',
          );
        }
        throw error;
      }
    });
  } catch (error) {
    // The server can commit before the response is lost. Reconcile the
    // exact version id under the same lock on a fresh checkout before cleanup.
    const recovered = await withTransaction(async (tx) => {
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        itemLockKey(sourceAggregate),
      ]);
      const saved = await readVersion(tx, successorId, { tenantId: command.tenantId });
      if (saved) return saved.predecessorVersionId === source.id ? saved : null;
      await retireUnboundStage(tx, stageId, source.id);
      return null;
    }).catch(() => null);
    if (recovered) return recovered;
    throw error;
  }
}

/**
 * Create version 1 for a Learning Item from a completed initial attempt
 * (§5, internal): called by the generation completion transaction, which
 * already holds the item advisory lock and the Stage's `stage_meta FOR UPDATE`
 * (live, service-owner). The Stage save committed before this runs.
 */
export async function createInitialVersion(
  tx: Queryable,
  input: {
    attempt: GenerationAttempt;
    stageId: string;
    now: number;
  },
): Promise<TeachingPackageVersion> {
  const { attempt, stageId, now } = input;
  const aggregate: TeachingPackageAggregateKey = {
    tenantId: attempt.tenantId,
    learningItem: attempt.learningItem,
  };
  const active = await readActiveVersion(tx, aggregate);
  const next = await nextVersionNumber(tx, aggregate);
  if (active || next !== 1) {
    throw new TeachingPackageError(
      'INVALID_TRANSITION',
      'an active version appeared while the initial attempt was running',
    );
  }
  const created = await insertVersion(tx, {
    id: `tpv-${randomBytes(9).toString('base64url')}`,
    aggregate,
    version: 1,
    status: 'draft',
    currentStageId: stageId,
    currentAttemptId: attempt.id,
    teachingModel: attempt.teachingModel,
    now,
  });
  await appendEvent(tx, {
    versionId: created.id,
    eventType: 'created',
    fromStatus: null,
    toStatus: 'draft',
    actorRef: attempt.requestedByActorRef,
    data: { attemptId: attempt.id, stageId },
    createdAt: now,
  });
  return created;
}

/** Verify a candidate's mode and freeze the exact Stage revision on the caller's lock. */
export async function comparisonStageRevision(
  tx: Queryable,
  stageId: string,
  teachingMode: ComparisonCandidate['teachingMode'],
): Promise<number> {
  const { rows } = await tx.query<{ teaching_mode: string | null; has_native_scene: boolean }>(
    `SELECT data->>'teachingMode' AS teaching_mode, EXISTS(
       SELECT 1 FROM document_scenes WHERE stage_id = $1 AND data->>'type' = 'whiteboard-episode'
     ) AS has_native_scene FROM document_stages WHERE id = $1`,
    [stageId],
  );
  const stage = rows[0];
  if (
    !stage ||
    (stage.teaching_mode !== null && stage.teaching_mode !== teachingMode) ||
    (stage.has_native_scene && teachingMode !== 'whiteboard') ||
    (teachingMode === 'whiteboard' && stage.teaching_mode === null && !stage.has_native_scene)
  ) {
    throw new TeachingPackageError('STALE_STATE', 'the Stage does not match its comparison mode');
  }
  return (await readStageFreshnessManifest(stageId, tx)).rev;
}

/**
 * Relink the same draft/rejected version to its successful regeneration.
 * The outgoing Stage can remain live only as the separately fenced comparison
 * candidate. The displaced attempt keeps its lineage and releases its reachability.
 * The caller may remove retired Stages' media only after this transaction commits.
 */
export async function replaceStageAfterRegeneration(
  tx: Queryable,
  input: {
    attempt: GenerationAttempt;
    version: TeachingPackageVersion;
    stageId: string;
    now: number;
    comparison?: {
      teachingMode: ComparisonCandidate['teachingMode'];
      existing: ComparisonCandidate[];
    };
  },
): Promise<{
  previousStageId: string;
  retiredStageId: string | null;
  retiredComparisonStageId: string | null;
}> {
  const { attempt, version, stageId, now, comparison } = input;
  if (version.status !== 'draft' && version.status !== 'rejected') {
    throw new TeachingPackageError(
      'INVALID_TRANSITION',
      `the version moved to ${version.status} while the regeneration was running`,
    );
  }
  const previousStageId = version.currentStageId;
  const displaced = new Set<string>();
  if (previousStageId !== stageId) displaced.add(previousStageId);
  if (comparison) {
    const { teachingMode, existing } = comparison;
    const previousMode = version.teachingMode ?? 'slide';
    const previousRevision = await comparisonStageRevision(tx, previousStageId, previousMode);
    const previousCandidate = existing.find((candidate) => candidate.teachingMode === previousMode);
    if (
      teachingMode !== previousMode &&
      (!previousCandidate || previousCandidate.stageId === previousStageId)
    ) {
      // Save the outgoing Stage before relinking and keep it independently of any attempt.
      await recordComparisonCandidate(tx, version, {
        teachingMode: previousMode,
        stageId: previousStageId,
        revision: previousRevision,
      });
      displaced.delete(previousStageId);
    }
    const replacedCandidate = existing.find((candidate) => candidate.teachingMode === teachingMode);
    if (replacedCandidate && replacedCandidate.stageId !== stageId) {
      displaced.add(replacedCandidate.stageId);
    }
    const revision = await comparisonStageRevision(tx, stageId, teachingMode);
    await recordComparisonCandidate(tx, version, { teachingMode, stageId, revision });
  }
  await relinkVersionStage(tx, version.id, {
    stageId,
    attemptId: attempt.id,
    teachingModel: attempt.teachingModel,
    now,
  });
  if (version.status === 'rejected') {
    await updateVersionStatus(tx, version.id, { status: 'draft', now });
  }
  if (version.currentAttemptId) {
    await markAttemptDisplaced(tx, version.currentAttemptId, now);
  }
  if (previousStageId !== stageId) await releaseStageRetention(tx, previousStageId, now);
  const retiredStageIds: string[] = [];
  for (const retiredStageId of displaced) {
    // A replaced candidate referenced by another version may be pinned by learners.
    // Retiring the comparison metadata has no effect on that version's assets.
    if (comparison && (await readStageReferences(tx, retiredStageId)).versions.length > 0) {
      continue;
    }
    if (retiredStageId !== previousStageId) {
      await releaseStageRetention(tx, retiredStageId, now);
    }
    await tombstoneStageMeta(tx, retiredStageId);
    retiredStageIds.push(retiredStageId);
  }
  await appendEvent(tx, {
    versionId: version.id,
    eventType: 'stage_replaced',
    fromStatus: version.status,
    toStatus: 'draft',
    actorRef: attempt.requestedByActorRef,
    data: { previousStageId, newStageId: stageId, attemptId: attempt.id },
    createdAt: now,
  });
  return {
    previousStageId,
    retiredStageId: retiredStageIds.includes(previousStageId) ? previousStageId : null,
    retiredComparisonStageId: retiredStageIds.find((id) => id !== previousStageId) ?? null,
  };
}

// Re-exported for the generation module's completion transaction, which runs
// in the same lock order.
export { lockStageMetaLiveSorted, itemLockKey, assertActorRef };
