/**
 * Teaching Package generation attempts (plan §8.3).
 *
 * `startGenerationAttempt` validates the request, derives the lightweight
 * `GenerationInputSnapshot` (never the execution input), and inserts the
 * attempt row under the item's advisory lock. The transient execution input is
 * returned to the caller IN MEMORY ONLY — it is never serialized to the
 * database, logs, progress, or responses (BRD §17).
 *
 * `completeGenerationAttempt` is the completion transaction: after a valid
 * Stage has committed through the PG sink, it links version history (via
 * lifecycle's `createInitialVersion` / `replaceStageAfterRegeneration`) and
 * marks the attempt succeeded — or fails the attempt and tombstones the orphan
 * Stage when the version side cannot complete.
 */
import { seedBoardBudget } from './whiteboard-episode/job-budget';
import { recoverySummary, transferRecovery } from './whiteboard-episode/recovery';
import { admittedMathPlanner } from './math-planner-version';
import { admittedWhiteboardBoardCapability } from './whiteboard-board-capability';
import { admittedWhiteboardProfile } from './whiteboard-instruction-profile';
import { createHash, randomBytes } from 'node:crypto';

import type { Queryable } from '@openmaic/storage/document/pg';
import {
  nodePostgresTransaction,
  type ConnectableQueryable,
} from '@openmaic/storage/server/reference';
import { lesson214EvaluationPin } from '@/lib/server/teaching-package/evaluation-admission';
import { createEvaluationSpendState } from '@/lib/server/teaching-package/evaluation-spend';

import {
  markAttemptAbandoned,
  insertAttempt,
  markAttemptSucceeded,
  nextVersionNumber,
  readActiveVersion,
  readAttemptById,
  readAttemptByRequestId,
  readAttemptForUpdate,
  readComparisonCandidates,
  readVersion,
  readVersionForUpdate,
  reclaimStaleAttempts,
  recordComparisonCandidate,
  recordVersionTeachingMode,
  updateAttempt,
} from '@/lib/persistence/teaching-package';
import {
  readCheckpointForUpdate,
  markCheckpointAbandoned,
} from '@/lib/persistence/generation-checkpoint';
import { boardResumeRequirements } from './whiteboard-episode/pending-reason';
import { checkpointPlanReviewStatus } from './plan-fix-records';
import { retireUnboundStage } from './orphan-stage';
import { removeStageMediaDir } from '@/lib/server/classroom-storage';
import { enqueueWebhookEvent } from '@/lib/server/teaching-package/webhook-events';
import { enqueueStageNarrationAudioFailures } from '@/lib/server/teaching-package/scene-webhook-events';
import {
  insertQueuedReview,
  newPackageReviewId,
} from '@/lib/server/teaching-package/package-review-store';
import { isPgUniqueViolation, TeachingPackageError } from '@/lib/server/teaching-package/errors';
import {
  assertActorRef,
  comparisonStageRevision,
  createInitialVersion,
  itemLockKey,
  replaceStageAfterRegeneration,
} from '@/lib/server/teaching-package/lifecycle';
import { isReviewCopyItem } from '@/lib/server/teaching-package/review-copy-item';
import type {
  KafuoTeachingMode,
  ResolvedTeachingMode,
} from '@/lib/server/teaching-package/kafuo-request';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import { storedScenesNeedingReview } from '@/lib/server/teaching-package/scenes-needing-review';
import type {
  GenerationAttempt,
  GenerationExecutionInput,
  GenerationInputSnapshot,
  GenerationModelRoute,
  KafuoBookStructure,
  KafuoTeacherGuide,
  LearningItemRef,
  LearningObjectiveRef,
  TeachingFlowEntry,
  TeachingModelLineage,
  TeachingPackageAggregateKey,
  TeachingPackageVersion,
} from '@/lib/types/teaching-package';

/** Key names that may never be persisted inside a generationContext. */
const SECRET_CONTEXT_KEY = /key|token|secret|password/i;
const STATEMENT_MAX_LENGTH = 2000;
const GENERATION_CONTEXT_MAX_BYTES = 64 * 1024;
const DEFAULT_ATTEMPT_STALE_MS = 30 * 60 * 1000;

function attemptStaleMs(): number {
  const raw = Number(process.env.TEACHING_PACKAGE_ATTEMPT_STALE_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_ATTEMPT_STALE_MS;
}

export interface StartGenerationAttemptRequest {
  /** Effective Kafuo tenant; `LEGACY_TENANT_ID` for the legacy body shape. */
  tenantId: string;
  learningItem: LearningItemRef;
  teachingModel: TeachingModelLineage;
  learningObjectives?: LearningObjectiveRef[];
  contentUnitRefs?: string[];
  sourceRefs?: string[];
  generationContext?: Record<string, unknown>;
  /** The execution input, handed through to generateClassroom verbatim. */
  generation: GenerationExecutionInput;
  /** Supplied ⇒ regeneration against that version. */
  versionId?: string;
  actorRef: string;
  /** Kafuo idempotency key. */
  requestId?: string;
  /** ---- Kafuo structured-request fields (plan §4.1.4) ---- */
  /** Semantic request digest; MANDATORY for Kafuo-shaped requests. */
  requestDigest?: string;
  resumeFailedAttemptId?: string;
  sourceReplacement?: GenerationInputSnapshot['sourceReplacement'];
  /**
   * Teaching Skills governance marker (Module 2 W6): present ⇒ the attempt is
   * Module-2 governed; `null`/absent ⇒ legacy. Mode derived ONCE by the parse
   * layer — this field is that value, never re-derived per call site.
   */
  teachingSkillsContract?: string | null;
  /** Skill Policy lineage digest — integrity evidence, not the mode declaration. */
  skillPolicyDigest?: string | null;
  /** Ordered Kafuo Teaching Model Flow (identity `(flowIndex, stage)`). */
  teachingFlow?: TeachingFlowEntry[];
  /** g5.v7: the book map, pinned on the input snapshot for correction re-checks. */
  bookStructure?: KafuoBookStructure;
  /** g5.v11 only: the guide items, pinned for correction re-checks and the reviewer. */
  teacherGuide?: KafuoTeacherGuide;
  /**
   * Secret-free resource identity/integrity facts. Presence marks the request
   * as Kafuo-shaped; the transient signed URL never reaches this type.
   */
  contentResource?: GenerationInputSnapshot['contentResource'];
  normalizedContentResource?: GenerationInputSnapshot['normalizedContentResource'];
  /** "Regenerate as the original" (plan D-18): the attempt whose route was pinned. */
  routePin?: GenerationInputSnapshot['routePin'];
  /**
   * Whiteboard Teaching Mode plan v1.2 S1 (WB-C01): the request's `teachingMode` as sent
   * (`automatic` included), kept on the snapshot and echoed in the 202. Absent ⇒ today.
   */
  teachingMode?: KafuoTeachingMode;
  /** The mode the package is made in, when admission knows it; never `automatic`. */
  resolvedTeachingMode?: ResolvedTeachingMode;
  /**
   * The routing subject code, read only to admit a mathematics Planner version. The
   * attempt's own subject is still recorded by its subject route, never from here.
   */
  subjectCode?: string | null;
}

/** The request's canonical aggregate scope (plan §4.1.2). */
function aggregateOf(request: StartGenerationAttemptRequest): TeachingPackageAggregateKey {
  return { tenantId: request.tenantId, learningItem: request.learningItem };
}

export function toGenerationInputSnapshot(
  request: StartGenerationAttemptRequest,
): GenerationInputSnapshot {
  const { generation } = request;
  const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
  return {
    learningItem: request.learningItem,
    teachingModel: request.teachingModel,
    learningObjectives: request.learningObjectives ?? [],
    contentUnitRefs: request.contentUnitRefs ?? [],
    sourceRefs: request.sourceRefs ?? [],
    generationContext: request.generationContext ?? {},
    generationOptions: {
      ...(generation.enableWebSearch !== undefined
        ? { enableWebSearch: generation.enableWebSearch }
        : {}),
      ...(generation.webSearchProviderId
        ? { webSearchProviderId: generation.webSearchProviderId }
        : {}),
      ...(generation.webSearchModelId ? { webSearchModelId: generation.webSearchModelId } : {}),
      ...(generation.baiduSubSources !== undefined
        ? { baiduSubSources: generation.baiduSubSources }
        : {}),
      ...(generation.enableImageGeneration !== undefined
        ? { enableImageGeneration: generation.enableImageGeneration }
        : {}),
      ...(generation.enableVideoGeneration !== undefined
        ? { enableVideoGeneration: generation.enableVideoGeneration }
        : {}),
      ...(generation.enableTTS !== undefined ? { enableTTS: generation.enableTTS } : {}),
      ...(generation.agentMode ? { agentMode: generation.agentMode } : {}),
    },
    requirementDigest: sha256(generation.requirement),
    requirementPreview: generation.requirement.slice(0, 200),
    pdfContentSummary: generation.pdfContent
      ? {
          present: true,
          textLength: generation.pdfContent.text.length,
          imageCount: generation.pdfContent.images.length,
          textDigest: sha256(generation.pdfContent.text),
        }
      : null,
    requestedAt: Date.now(),
    ...(request.tenantId ? { tenantId: request.tenantId } : {}),
    ...(request.teachingFlow ? { teachingFlow: request.teachingFlow } : {}),
    ...(request.bookStructure ? { bookStructure: request.bookStructure } : {}),
    ...(request.teacherGuide ? { teacherGuide: request.teacherGuide } : {}),
    ...(request.contentResource ? { contentResource: request.contentResource } : {}),
    ...(request.normalizedContentResource
      ? { normalizedContentResource: request.normalizedContentResource }
      : {}),
    ...(request.requestDigest ? { requestDigest: request.requestDigest } : {}),
    ...(request.sourceReplacement ? { sourceReplacement: request.sourceReplacement } : {}),
    ...(request.resumeFailedAttemptId
      ? { resumeFailedAttemptId: request.resumeFailedAttemptId }
      : {}),
    // Policy lineage rides the same JSONB snapshot as teachingFlow (plan §F):
    // identifiers and digests only — no URLs, no credentials — so the
    // snapshot-secrecy rules hold and the predecessor walk resolves it.
    ...(request.teachingSkillsContract
      ? { teachingSkillsContract: request.teachingSkillsContract }
      : {}),
    ...(request.skillPolicyDigest ? { skillPolicyDigest: request.skillPolicyDigest } : {}),
    ...(request.routePin ? { routePin: request.routePin } : {}),
    // WB-C01: absent on every request without a mode, so its snapshot is today's.
    ...(request.teachingMode ? { teachingMode: request.teachingMode } : {}),
    ...(request.resolvedTeachingMode ? { resolvedTeachingMode: request.resolvedTeachingMode } : {}),
  };
}

function validateStartRequest(request: StartGenerationAttemptRequest): void {
  if (typeof request.tenantId !== 'string' || request.tenantId.trim() === '') {
    throw new TeachingPackageError(
      'TENANT_REQUIRED',
      'tenantContext.tenantId must be a non-empty string',
    );
  }
  if (request.learningItem.type !== 'lesson' && request.learningItem.type !== 'section') {
    throw new TeachingPackageError(
      'UNSUPPORTED_LEARNING_ITEM_TYPE',
      'learningItem.type must be "lesson" or "section"',
    );
  }
  if (typeof request.learningItem.id !== 'string' || request.learningItem.id.trim() === '') {
    throw new TeachingPackageError('INVALID_REQUEST', 'learningItem.id must be a non-empty string');
  }
  if (!request.teachingModel?.key?.trim() || !request.teachingModel?.version?.trim()) {
    throw new TeachingPackageError(
      'MODEL_VERSION_REQUIRED',
      'teachingModel.key and teachingModel.version are required',
    );
  }
  assertActorRef(request.actorRef);
  if (
    typeof request.generation?.requirement !== 'string' ||
    request.generation.requirement.trim() === ''
  ) {
    throw new TeachingPackageError(
      'INVALID_REQUEST',
      'generation.requirement must be a non-empty string',
    );
  }
  // Kafuo-shaped requests enforce their own idempotency contract: the semantic
  // digest is computed by the parse layer and MUST accompany the attempt.
  if (request.contentResource !== undefined && !request.requestDigest) {
    throw new TeachingPackageError(
      'INVALID_REQUEST',
      'a Kafuo-shaped generation request must carry its semantic requestDigest',
    );
  }
  for (const [index, objective] of (request.learningObjectives ?? []).entries()) {
    if (
      !objective ||
      typeof objective.objectiveRef !== 'string' ||
      objective.objectiveRef.trim() === '' ||
      !objective.snapshot ||
      typeof objective.snapshot.statement !== 'string' ||
      objective.snapshot.statement.trim() === '' ||
      objective.snapshot.statement.length > STATEMENT_MAX_LENGTH
    ) {
      throw new TeachingPackageError(
        'INVALID_REQUEST',
        `learningObjectives[${index}] requires an objectiveRef and a snapshot.statement (1..${STATEMENT_MAX_LENGTH} chars)`,
      );
    }
  }
  const context = request.generationContext;
  if (context !== undefined) {
    for (const key of Object.keys(context)) {
      if (SECRET_CONTEXT_KEY.test(key)) {
        throw new TeachingPackageError(
          'INVALID_REQUEST',
          `generationContext key ${JSON.stringify(key)} looks like a secret and is not accepted`,
        );
      }
    }
    if (Buffer.byteLength(JSON.stringify(context)) > GENERATION_CONTEXT_MAX_BYTES) {
      throw new TeachingPackageError(
        'INVALID_REQUEST',
        `generationContext must be at most ${GENERATION_CONTEXT_MAX_BYTES} bytes of JSON`,
      );
    }
  }
}

/**
 * Semantic idempotency on the requestId reuse path (plan §4.1.4): same scope +
 * same digest returns the existing attempt unchanged; a provided digest that
 * differs from the stored one — including a stored NULL (a legacy attempt) —
 * is an IDEMPOTENCY_CONFLICT. Legacy callers without a digest keep the
 * reuse-by-requestId behavior.
 */
/**
 * The outcome of attempt admission.
 *
 * `created` is the load-bearing bit: it says whether this transaction actually
 * INSERTED the attempt, or whether an existing one was handed back as an
 * idempotent replay. A verified replay can redeliver a still-queued job if the
 * original process missed its COMMIT reply or never reached after().
 */
export interface GenerationAdmission {
  attempt: GenerationAttempt;
  execution: GenerationExecutionInput;
  /** True only when this call inserted the attempt row. */
  created: boolean;
  recoverQueued?: true;
}

function reuseOrConflict(
  existing: GenerationAttempt,
  request: StartGenerationAttemptRequest,
): GenerationAttempt {
  if (
    existing.inputSnapshot.sourceReplacement?.attemptId !== request.sourceReplacement?.attemptId ||
    existing.inputSnapshot.sourceReplacement?.revision !== request.sourceReplacement?.revision ||
    existing.inputSnapshot.resumeFailedAttemptId !== request.resumeFailedAttemptId
  ) {
    throw new TeachingPackageError(
      'IDEMPOTENCY_CONFLICT',
      'This command used a different recovery source',
    );
  }
  if (request.requestDigest !== undefined) {
    if (existing.requestDigest === null || existing.requestDigest !== request.requestDigest) {
      throw new TeachingPackageError(
        'IDEMPOTENCY_CONFLICT',
        'this requestId was already used with a different semantic payload',
      );
    }
  }
  return existing;
}

/**
 * Validate, snapshot, and insert one attempt. Returns the attempt plus the
 * execution input — which lives only in the caller's memory from here on.
 */
export async function startGenerationAttempt(
  pool: ConnectableQueryable,
  request: StartGenerationAttemptRequest,
  replacementContext?: import('./kafuo-request').KafuoGenerationContext,
): Promise<GenerationAdmission> {
  validateStartRequest(request);
  const evaluation = lesson214EvaluationPin(request);
  // The legacy wire contract leaves requestDigest null. Bind a queued retry to
  // the original execution input without retaining any inline materials.
  const legacyReplayDigest =
    request.requestId && !request.requestDigest
      ? createHash('sha256').update(JSON.stringify(request)).digest('hex')
      : undefined;
  const snapshot = {
    ...toGenerationInputSnapshot(request),
    ...(legacyReplayDigest ? { legacyReplayDigest } : {}),
    ...(evaluation ? { evaluationSpend: createEvaluationSpendState(evaluation) } : {}),
  };
  const aggregate = aggregateOf(request);
  const kind = request.versionId ? 'regeneration' : 'initial';

  if (kind === 'regeneration') {
    const version = await readVersion(pool, request.versionId!, { tenantId: request.tenantId });
    if (!version) {
      throw new TeachingPackageError(
        'NOT_FOUND',
        `teaching package ${request.versionId} not found`,
      );
    }
    if (
      version.learningItem.type !== request.learningItem.type ||
      version.learningItem.id !== request.learningItem.id
    ) {
      throw new TeachingPackageError(
        'INVALID_REQUEST',
        'the version belongs to a different learning item',
      );
    }
    if (version.status === 'in_review') {
      throw new TeachingPackageError(
        'INVALID_TRANSITION',
        'regeneration requires draft or rejected; start a review edit first while the version is in_review',
      );
    }
    if (version.status !== 'draft' && version.status !== 'rejected') {
      throw new TeachingPackageError(
        'INVALID_TRANSITION',
        `regeneration is not permitted on a ${version.status} version`,
      );
    }
  }

  // Check the authenticated archive outside the lock. A replay must never need a
  // fresh URL or a second projection. Recheck scope and revision under the lock.
  let sourceVerified = false;
  if (
    request.sourceReplacement &&
    !(request.requestId && (await readAttemptByRequestId(pool, aggregate, request.requestId)))
  ) {
    const old = await readAttemptById(pool, request.sourceReplacement.attemptId);
    if (
      old?.tenantId === request.tenantId &&
      old.learningItem.id === request.learningItem.id &&
      old.learningItem.type === request.learningItem.type &&
      old.versionId === (request.versionId ?? null) &&
      old.status === 'awaiting_admin_correction' &&
      replacementContext?.normalizedContentResource &&
      replacementContext.aggregate.tenantId === request.tenantId &&
      replacementContext.aggregate.learningItem.id === request.learningItem.id &&
      replacementContext.normalizedContentResource.checksumSha256 ===
        request.normalizedContentResource?.checksumSha256
    ) {
      const { verifyReplacementSource } = await import('./generation-runner');
      sourceVerified = await verifyReplacementSource(replacementContext, old);
    }
  }
  const withTransaction = nodePostgresTransaction(pool);
  let committingId: string | undefined;
  const admitted = await withTransaction(
    async (
      tx,
    ): Promise<{
      attempt: GenerationAttempt;
      created: boolean;
    }> => {
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        itemLockKey(aggregate),
      ]);

      if (evaluation) {
        // This database is reserved for one producing attempt, even if it fails.
        const previous = await tx.query<{ request_id: string | null; guarded: boolean }>(
          `SELECT request_id, input_snapshot ? 'evaluationSpend' AS guarded
             FROM teaching_package_generation_attempts
            WHERE tenant_id = $1 AND learning_item_type = $2 AND learning_item_id = $3`,
          [aggregate.tenantId, aggregate.learningItem.type, aggregate.learningItem.id],
        );
        if (
          previous.rows.length > 1 ||
          previous.rows.some((row) => !row.guarded || row.request_id !== request.requestId)
        ) {
          throw new TeachingPackageError(
            'IDEMPOTENCY_CONFLICT',
            'The isolated Lesson 214 evaluation already has a producing attempt',
          );
        }
      }

      // Idempotency: the same requestId returns the existing attempt (digest
      // enforced for Kafuo requests). A replay, never an insert.
      if (request.requestId) {
        const existing = await readAttemptByRequestId(tx, aggregate, request.requestId);
        if (existing) return { attempt: reuseOrConflict(existing, request), created: false };
      }

      // A crashed runner leaves `queued`/`running` rows that would block the
      // in-flight index forever; reclaim them by age under the same lock. The
      // new command reacquires its source and may claim saved whiteboard parts.
      await reclaimStaleAttempts(tx, aggregate, Date.now() - attemptStaleMs());
      if (kind === 'initial') {
        const active = await readActiveVersion(tx, aggregate);
        const next = await nextVersionNumber(tx, aggregate);
        if (active || next !== 1) {
          throw new TeachingPackageError(
            'INVALID_TRANSITION',
            'an initial attempt is valid only while the learning item has no version at all; use regeneration or create a successor',
          );
        }
      }

      // A unique violation aborts the enclosing transaction (SQLSTATE 25P02 on
      // every later statement); the savepoint keeps it usable for the
      // race-recovery read below, so a refused admission surfaces as
      // GENERATION_IN_PROGRESS / a replay instead of a 25P02.
      // The instruction profile is fixed here, once, for the attempt's whole life.
      // Written only when it is not the baseline, so an unlabelled snapshot is today's.
      const profile = await admittedWhiteboardProfile(tx, request);
      const capability = await admittedWhiteboardBoardCapability(tx, request);
      const planner = await admittedMathPlanner(tx, request, profile, capability);
      const labelled: GenerationInputSnapshot = {
        ...snapshot,
        ...(profile && { whiteboardInstructionProfile: profile }),
        ...(capability && { whiteboardBoardCapability: capability }),
        ...planner,
      };
      await tx.query('SAVEPOINT tpa_admission_insert');
      try {
        // Archive and admit atomically. Never transfer an old plan to different source bytes.
        if (request.sourceReplacement) {
          const { attemptId, revision } = request.sourceReplacement;
          const scope = { tenantId: request.tenantId };
          const prior = await readAttemptForUpdate(tx, attemptId, scope);
          const cp = await readCheckpointForUpdate(tx, attemptId, scope);
          if (
            !prior ||
            prior.status !== 'awaiting_admin_correction' ||
            prior.learningItem.id !== request.learningItem.id ||
            prior.learningItem.type !== request.learningItem.type ||
            prior.versionId !== (request.versionId ?? null) ||
            !cp ||
            cp.state !== 'awaiting' ||
            cp.revision !== revision ||
            checkpointPlanReviewStatus(cp) === 'reviewing' ||
            !boardResumeRequirements(cp, prior).sourceReviewRequired ||
            !labelled.mathPlannerPromptVersion ||
            request.resumeFailedAttemptId
          ) {
            throw new TeachingPackageError(
              'STALE_STATE',
              'Reload the source review before replacing it',
            );
          }
          if (!sourceVerified) {
            throw new TeachingPackageError(
              'CORRECTION_INCOMPLETE',
              'لسه فيه أسئلة أو رسومات محتاجة مراجعة. المسودة محفوظة.',
            );
          }
          const now = Date.now();
          const reason = 'Superseded by an approved source replacement';
          await markCheckpointAbandoned(tx, attemptId, {
            ...scope,
            actorRef: request.actorRef,
            reason,
            now,
          });
          if (
            !(await markAttemptAbandoned(tx, attemptId, {
              now,
              message: reason,
              code: 'SOURCE_SUPERSEDED',
              retryable: false,
            }))
          )
            throw new TeachingPackageError('STALE_STATE', 'Source review changed concurrently');
        }
        const inserted = await insertAttempt(tx, {
          id: `tpa-${randomBytes(9).toString('base64url')}`,
          aggregate,
          versionId: request.versionId ?? null,
          kind,
          status: 'queued',
          requestId: request.requestId ?? null,
          requestDigest: request.requestDigest ?? null,
          teachingSkillsContract: request.teachingSkillsContract ?? null,
          skillPolicyDigest: request.skillPolicyDigest ?? null,
          requestedByActorRef: request.actorRef.trim(),
          teachingModel: request.teachingModel,
          inputSnapshot: labelled,
          now: Date.now(),
        });
        if (request.resumeFailedAttemptId) {
          await transferRecovery(tx, request.resumeFailedAttemptId, inserted.id);
        }
        if (
          !evaluation &&
          (request.teachingMode === 'whiteboard' || request.resolvedTeachingMode === 'whiteboard')
        ) {
          await seedBoardBudget(
            tx,
            inserted.id,
            inserted.tenantId,
            inserted.createdAt,
            request.resumeFailedAttemptId,
          );
        }
        await tx.query('RELEASE SAVEPOINT tpa_admission_insert');
        committingId = inserted.id;
        return { attempt: inserted, created: true };
      } catch (error) {
        if (isPgUniqueViolation(error)) {
          await tx.query('ROLLBACK TO SAVEPOINT tpa_admission_insert');
          if (request.requestId) {
            // Race recovery has the same validation as any other replay.
            const raced = await readAttemptByRequestId(tx, aggregate, request.requestId);
            if (raced) return { attempt: reuseOrConflict(raced, request), created: false };
          }
          // NOT a replay — the single-in-flight constraint refused a DIFFERENT
          // request, so this still throws rather than returning an attempt.
          throw new TeachingPackageError(
            'GENERATION_IN_PROGRESS',
            'a generation attempt is already queued or running for this learning item',
          );
        }
        throw error;
      }
    },
  ).catch(async (error: unknown) => {
    // A COMMIT reply can disappear even on a request with no idempotency key.
    // Only this transaction could have inserted this freshly minted id.
    if (!committingId) throw error;
    const durable = await readAttemptById(pool, committingId).catch(() => null);
    if (
      !durable ||
      durable.tenantId !== request.tenantId ||
      durable.status !== 'queued' ||
      durable.startedAt !== null
    )
      throw error;
    return { attempt: reuseOrConflict(durable, request), created: true };
  });

  const { attempt, created } = admitted;
  const recoverQueued =
    !created &&
    attempt.status === 'queued' &&
    attempt.startedAt === null &&
    (request.requestDigest
      ? attempt.requestDigest === request.requestDigest
      : !!legacyReplayDigest &&
        attempt.requestDigest === null &&
        attempt.inputSnapshot.legacyReplayDigest === legacyReplayDigest);
  return {
    attempt,
    execution: request.generation,
    created,
    ...(recoverQueued ? { recoverQueued: true } : {}),
  };
}

/**
 * AI reviewer layer (plan §4.6): a Kafuo binding queues its package review in
 * the SAME transaction as the binding and the `generation_succeeded` event, so
 * Kafuo can never see a reviewable version without its review, nor a review
 * without its version. Returns the queued review's reference for the event.
 */
async function queuePackageReview(
  tx: import('@openmaic/storage/document/pg').Queryable,
  attempt: GenerationAttempt,
  version: TeachingPackageVersion,
  stageId: string,
  review: { subjectCode: string | null },
  now: number,
): Promise<{ id: string; status: 'queued' }> {
  // L-5: the event names the review the database holds for this attempt.
  const id = await insertQueuedReview(tx, {
    id: newPackageReviewId(),
    aggregate: { tenantId: attempt.tenantId, learningItem: attempt.learningItem },
    versionId: version.id,
    attemptId: attempt.id,
    stageId,
    subjectCode: review.subjectCode,
    now,
  });
  return { id, status: 'queued' };
}

/** Emit `teaching_package.generation_succeeded` inside the binding transaction. */
/** The attempt's plan-review fixes as the succeeded webhook carries them (op, slide, reason; no values). */
function planReviewFixesOf(attempt: GenerationAttempt): {
  planReviewFixes?: Array<{
    id: string;
    op: string;
    outlineId: string;
    field?: string;
    reason: string;
    round: number;
    at: number;
  }>;
} {
  const fixes = attempt.inputSnapshot.planReview?.fixes ?? [];
  if (fixes.length === 0) return {};
  return {
    planReviewFixes: fixes.map((fix) => ({
      id: fix.id,
      op: fix.op,
      outlineId: fix.outlineId,
      ...(fix.field !== undefined ? { field: fix.field } : {}),
      reason: fix.reason,
      round: fix.round,
      at: fix.at,
    })),
  };
}

async function emitGenerationSucceeded(
  tx: import('@openmaic/storage/document/pg').Queryable,
  attempt: GenerationAttempt,
  version: TeachingPackageVersion,
  now: number,
  teachingMode: ResolvedTeachingMode | null,
  review: { id: string; status: 'queued' } | null = null,
): Promise<void> {
  const aggregate: TeachingPackageAggregateKey = {
    tenantId: attempt.tenantId,
    learningItem: attempt.learningItem,
  };
  const comparisonCandidates = await readComparisonCandidates(tx, aggregate);
  await enqueueWebhookEvent(tx, aggregate, 'teaching_package.generation_succeeded', () => ({
    requestId: attempt.requestId ?? '',
    attempt: {
      id: attempt.id,
      kind: attempt.kind,
      status: 'succeeded',
      producedStageId: attempt.producedStageId ?? '',
      startedAt: attempt.startedAt ?? now,
      completedAt: now,
      generationRuns: attempt.generationRuns,
      // 3 Oct 2026: scenes kept with a generation problem marker (a count only).
      // The stored value is the live one here: the runner counted the very scenes
      // this Stage just saved, and nothing edits them before this binding
      // transaction. Later reads count the live Stage (`scenes-needing-review.ts`).
      scenesNeedingReview: storedScenesNeedingReview(attempt),
      // P3 (package-plan-review-p3-contract-2026-11-22, additive): what the plan
      // review changed before this package was built, for the read-only list on
      // Kafuo's Teaching Package tab. Never the values; absent when nothing was fixed.
      ...planReviewFixesOf(attempt),
    },
    version: {
      id: version.id,
      version: version.version,
      status: version.status,
      currentStageId: version.currentStageId,
      currentAttemptId: version.currentAttemptId,
      teachingModel: version.teachingModel,
      ...(teachingMode ? { teachingMode } : {}),
      updatedAt: version.updatedAt,
    },
    // Additive (contract §3.1): only a reviewed (Kafuo) binding carries it.
    ...(review ? { review } : {}),
    ...(comparisonCandidates.length > 0 ? { comparisonCandidates } : {}),
  }));
  // Agent API wave B: one `narration_audio_failed` per scene the build kept with the
  // mark, after the version it belongs to, in the same binding transaction.
  await enqueueStageNarrationAudioFailures(tx, {
    versionId: version.id,
    stageId: version.currentStageId,
  });
}

interface LiveStageRow extends Record<string, unknown> {
  owner_id: string;
  deleted_at: Date | string | null;
}

async function lockLiveServiceStage(tx: Queryable, stageId: string): Promise<void> {
  const result = await tx.query<LiveStageRow>(
    `SELECT owner_id, deleted_at FROM stage_meta WHERE stage_id = $1 FOR UPDATE`,
    [stageId],
  );
  const row = result.rows[0];
  if (!row || row.deleted_at !== null) {
    throw new TeachingPackageError('STAGE_NOT_LIVE', `stage ${stageId} is not live`);
  }
  if (row.owner_id !== TEACHING_PACKAGE_STAGE_OWNER) {
    throw new TeachingPackageError(
      'STAGE_NOT_PACKAGE_ELIGIBLE',
      `stage ${stageId} is not owned by the teaching package service owner`,
    );
  }
}

/** Fail an attempt (runner error path or completion refusal) and emit the failure event. */
export async function failGenerationAttempt(
  pool: ConnectableQueryable,
  attemptId: string,
  message: string,
  failure?: { code?: string; retryable?: boolean; runClaimId?: string },
): Promise<void> {
  // updateAttempt compares the current state in the UPDATE itself. A stale
  // worker cannot overwrite success or announce a contradictory failure.
  const failed = await updateAttempt(
    pool,
    attemptId,
    {
      status: 'failed',
      error: message.slice(0, 2000),
      ...(failure?.code !== undefined ? { errorCode: failure.code } : {}),
      ...(failure?.retryable !== undefined ? { errorRetryable: failure.retryable } : {}),
      completedAt: Date.now(),
    },
    failure?.runClaimId,
  );
  if (failed) await emitGenerationFailed(pool, failed, message, failure);
}

async function emitGenerationFailed(
  pool: ConnectableQueryable,
  before: GenerationAttempt,
  message: string,
  failure?: { code?: string; retryable?: boolean },
) {
  const recovery = await recoverySummary(pool, before.id).catch(() => undefined);
  const aggregate: TeachingPackageAggregateKey = {
    tenantId: before.tenantId,
    learningItem: before.learningItem,
  };
  await enqueueWebhookEvent(pool as never, aggregate, 'teaching_package.generation_failed', () => ({
    requestId: before.requestId ?? '',
    attempt: {
      id: before.id,
      kind: before.kind,
      status: 'failed',
      ...(recovery ? { recovery } : {}),
      versionId: before.versionId,
      producedStageId: before.producedStageId,
      startedAt: before.startedAt,
      completedAt: Date.now(),
      generationRuns: before.generationRuns,
    },
    error: {
      code: failure?.code ?? 'CLASSROOM_GENERATION_FAILED',
      message: message.slice(0, 500),
      retryable: failure?.retryable ?? false,
    },
  })).catch(() => {
    // Delivery rows may not exist yet (Phase 1 suite runs without them);
    // the sweep still reports the failed attempt through polling reads.
  });
}

/** Patch the one runner-writable snapshot key: the resolved LLM model string. */
export async function recordResolvedLlmModel(
  pool: ConnectableQueryable,
  attemptId: string,
  modelString: string,
): Promise<void> {
  await pool.query(
    `UPDATE teaching_package_generation_attempts
        SET input_snapshot = jsonb_set(input_snapshot, '{resolvedLlmModel}', to_jsonb($2::text))
      WHERE id = $1`,
    [attemptId, modelString],
  );
}

/**
 * Record the subject route a Kafuo attempt runs under (Kafuo R1 plan §5.1,
 * §7.4): the snapshot's `subjectCode` / `policyVersion` / `primaryModel` /
 * `fallbackModel` and the first-class `subject_code` column, written ONCE by
 * the runner after the policy resolved and before any model call. A routed
 * run records the policy pair instead of `resolvedLlmModel`.
 *
 * A superadmin-configured route is frozen with it as `generationRoute`
 * (teaching-generation-model-admin-config-plan-2026-11-18 D-10): server-written
 * only, read back by slide regeneration, slide insertion and package questions
 * (D-6). Absent for a table route, so those steps keep today's table.
 */
export async function recordSubjectRoute(
  pool: ConnectableQueryable,
  attemptId: string,
  route: {
    subjectCode: string;
    policyVersion: string;
    primaryModel: string;
    fallbackModel: string;
    generationRoute?: GenerationModelRoute;
    /**
     * The planning and review route (package-planner-issue-resolve-plan-
     * 2026-11-22 §3c), frozen beside `generationRoute` the same way.
     */
    planRoute?: GenerationModelRoute;
  },
): Promise<void> {
  const { generationRoute, planRoute, ...table } = route;
  const frozen = (value: GenerationModelRoute): GenerationModelRoute => ({
    primary: { model: value.primary.model, thinking: value.primary.thinking },
    fallback: { model: value.fallback.model, thinking: value.fallback.thinking },
    settingKey: value.settingKey,
  });
  const patch = {
    ...table,
    ...(generationRoute ? { generationRoute: frozen(generationRoute) } : {}),
    ...(planRoute ? { planRoute: frozen(planRoute) } : {}),
  };
  await pool.query(
    `UPDATE teaching_package_generation_attempts
        SET input_snapshot = input_snapshot || $2::jsonb,
            subject_code = $3
      WHERE id = $1`,
    [attemptId, JSON.stringify(patch), route.subjectCode],
  );
}

/**
 * Record the spoken-language register policy a Kafuo attempt runs under
 * (`input_snapshot.speechRegister`): the server policy version, the register
 * and a digest of the exact directive every prompt received. Written ONCE by
 * the runner before any model call, alongside the subject route, so the
 * policy that produced a package is explicit on the attempt. It is not part
 * of the shared canonical request digest (the request payload is unchanged);
 * every new generation command carries a fresh `requestId`, so a policy
 * change can never be answered by an old attempt — only an exact replay of
 * the same command returns the attempt it already created.
 */
export async function recordSpeechRegister(
  pool: ConnectableQueryable,
  attemptId: string,
  register: { policyVersion: string; register: string; directiveDigest: string },
): Promise<void> {
  await pool.query(
    `UPDATE teaching_package_generation_attempts
        SET input_snapshot = input_snapshot || $2::jsonb
      WHERE id = $1`,
    [attemptId, JSON.stringify({ speechRegister: register })],
  );
}

/**
 * The Teaching Engine build this process runs (S5.5 / G4): `KAFUO_BUILD_SHA`,
 * baked into the image by the staging and production `deploy.sh` (a Dockerfile
 * `ARG`). Only a hex commit id is accepted; anything else, or no value, is
 * NULL ("build unknown").
 */
export function engineBuildSha(): string | null {
  const raw = process.env.KAFUO_BUILD_SHA?.trim();
  return raw && /^[0-9a-f]{7,40}$/i.test(raw) ? raw.toLowerCase() : null;
}

/**
 * Record the build that runs a Kafuo attempt (`input_snapshot.engineBuild`),
 * written by the runner before any model call, beside the subject route and
 * the speech register. A correction resume records `resumeEngineBuild` and
 * leaves the first run's build as it was. Not part of the request digest.
 */
export async function recordEngineBuild(
  pool: ConnectableQueryable,
  attemptId: string,
  build: { sha: string | null; resumed: boolean },
): Promise<void> {
  const key = build.resumed ? 'resumeEngineBuild' : 'engineBuild';
  await pool.query(
    `UPDATE teaching_package_generation_attempts
        SET input_snapshot = input_snapshot || $2::jsonb
      WHERE id = $1`,
    [attemptId, JSON.stringify({ [key]: { sha: build.sha } })],
  );
}

/**
 * The mode an attempt's Stage was made in, as its snapshot records it (Whiteboard
 * Teaching Mode plan v1.2 S1, WB-C01): an explicit slide or whiteboard from admission.
 * Null when none is recorded — no mode requested, or `automatic` not yet resolved (PPD-08).
 */
function resolvedTeachingModeOfAttempt(attempt: GenerationAttempt): ResolvedTeachingMode | null {
  const mode = (attempt.inputSnapshot as unknown as Record<string, unknown>).resolvedTeachingMode;
  return mode === 'slide' || mode === 'whiteboard' ? mode : null;
}

/**
 * The completion transaction (§8.3 step 3), run after the Stage save committed
 * in its own owner-bound transaction. Links version history and marks the
 * attempt succeeded; on a version-side failure the Stage is tombstoned and the
 * attempt failed, so no partial package survives (BR-010 / AC-034).
 */
export async function completeGenerationAttempt(
  pool: ConnectableQueryable,
  attemptId: string,
  stageId: string,
  /**
   * AI reviewer layer: present for a Kafuo attempt, whose binding queues a
   * package review. Both runner paths pass their claim.
   */
  options: {
    review?: { subjectCode: string | null };
    preservedStageId?: string;
    runClaimId?: string;
  } = {},
): Promise<GenerationAttempt | null> {
  const attempt = await readAttemptById(pool, attemptId);
  if (!attempt) {
    throw new TeachingPackageError('NOT_FOUND', `generation attempt ${attemptId} not found`);
  }
  const aggregate: TeachingPackageAggregateKey = {
    tenantId: attempt.tenantId,
    learningItem: attempt.learningItem,
  };

  const withTransaction = nodePostgresTransaction(pool);
  // Set inside the transaction, acted on only after it COMMITS: removing a
  // Stage's media directory is irreversible filesystem work, and doing it
  // inside a transaction that then rolls back would destroy the media of a
  // Stage that is still the version's live one.
  const retiredStageIds: string[] = [];
  // Check ownership before any version writes, including on reconciliation
  // after a lost COMMIT. The attempt row stays locked until commit.
  const lockClaim = (tx: Queryable) =>
    readAttemptForUpdate(tx, attemptId, {
      tenantId: attempt.tenantId,
      runClaimId: options.runClaimId ?? null,
    });
  let committed: GenerationAttempt | null;
  const bind = async (tx: Queryable) => {
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      itemLockKey(aggregate),
    ]);
    const locked = await lockClaim(tx);
    // Reclaimed or already finished elsewhere: nothing to do.
    if (!locked || locked.status !== 'running') return locked;
    const now = Date.now();

    // WB-C01: the version row is marked with the mode its new Stage was made in.
    const usedMode = resolvedTeachingModeOfAttempt(locked);
    if (locked.kind === 'initial') {
      await lockLiveServiceStage(tx, stageId);
      const created = await createInitialVersion(tx, { attempt: locked, stageId, now });
      // A new row is NULL already: an attempt without a used mode writes nothing.
      if (usedMode) {
        await recordVersionTeachingMode(tx, created.id, usedMode);
        if (!isReviewCopyItem(aggregate.learningItem)) {
          const revision = await comparisonStageRevision(tx, stageId, usedMode);
          await recordComparisonCandidate(tx, created, {
            teachingMode: usedMode,
            stageId,
            revision,
          });
        }
      }
      const succeeded = await markAttemptSucceeded(tx, locked.id, {
        runClaimId: options.runClaimId,
        stageId,
        versionId: created.id,
        now,
      });
      if (!succeeded) throw new Error('The worker claim changed during binding');
      const review = options.review
        ? await queuePackageReview(tx, succeeded, created, stageId, options.review, now)
        : null;
      await emitGenerationSucceeded(tx, succeeded, created, now, usedMode, review);
      return succeeded;
    }

    // The aggregate lock protects the observed pointer. Follow the lifecycle's
    // Stage-before-version order, including the archived candidate being replaced.
    const observed = await readVersion(tx, locked.versionId!, { tenantId: locked.tenantId });
    if (!observed) throw new TeachingPackageError('NOT_FOUND', 'the version disappeared');
    const existing = await readComparisonCandidates(tx, aggregate);
    const comparisonMode = usedMode ?? (existing.length > 0 ? 'slide' : null);
    const comparison =
      comparisonMode && !isReviewCopyItem(aggregate.learningItem)
        ? { teachingMode: comparisonMode, existing }
        : undefined;
    const replacedCandidate = comparison?.existing.find(
      (candidate) => candidate.teachingMode === comparison.teachingMode,
    );
    const stageIds = new Set([stageId, observed.currentStageId]);
    if (replacedCandidate) stageIds.add(replacedCandidate.stageId);
    for (const id of [...stageIds].sort()) await lockLiveServiceStage(tx, id);
    const version = await readVersionForUpdate(tx, locked.versionId!, {
      tenantId: locked.tenantId,
    });
    if (!version || version.currentStageId !== observed.currentStageId) {
      throw new TeachingPackageError('STALE_STATE', 'the version Stage changed during binding');
    }
    const replacement = await replaceStageAfterRegeneration(tx, {
      attempt: locked,
      version,
      stageId,
      now,
      comparison,
    });
    if (replacement.retiredStageId) retiredStageIds.push(replacement.retiredStageId);
    if (replacement.retiredComparisonStageId) {
      retiredStageIds.push(replacement.retiredComparisonStageId);
    }
    // Always written on a regeneration (NULL when this attempt has no used mode), so a
    // version never keeps the mark of the Stage it just retired.
    await recordVersionTeachingMode(tx, version.id, usedMode);
    // The version as the relink left it (new Stage, attempt, status `draft`): the
    // webhook's `version` must name the Stage the version is now on, never the one it
    // just retired (Kafuo's projection keeps `currentStageId` as the slot's stage).
    const relinked =
      (await readVersionForUpdate(tx, version.id, { tenantId: locked.tenantId })) ?? version;
    const succeeded = await markAttemptSucceeded(tx, locked.id, {
      runClaimId: options.runClaimId,
      stageId,
      versionId: version.id,
      now,
    });
    if (!succeeded) throw new Error('The worker claim changed during binding');
    const review = options.review
      ? await queuePackageReview(tx, succeeded, relinked, stageId, options.review, now)
      : null;
    await emitGenerationSucceeded(tx, succeeded, relinked, now, usedMode, review);
    return succeeded;
  };
  try {
    try {
      committed = await withTransaction(bind);
    } catch (error) {
      // A fresh checkout first reacquires the item lock and reads the attempt.
      // A lost COMMIT acknowledgement returns the durable result; a rollback
      // replays only the local binding, never the classroom or provider calls.
      if (error instanceof TeachingPackageError) throw error;
      retiredStageIds.length = 0;
      committed = await withTransaction(bind);
    }
  } catch (error) {
    // The retry may itself have committed. Prove the reservation unbound
    // before retiring it. An unavailable database means defer all cleanup.
    const result = await withTransaction(async (tx) => {
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        itemLockKey(aggregate),
      ]);
      const locked = await lockClaim(tx);
      if (!locked || locked.status !== 'running') return { attempt: locked, retired: false };
      if (stageId === options.preservedStageId) return { attempt: locked, retired: false };
      const retired = await retireUnboundStage(tx, stageId, attemptId);
      if (!retired) return { attempt: locked, retired: false };
      const failed = await updateAttempt(
        tx,
        attemptId,
        {
          status: 'failed',
          error: (error instanceof Error ? error.message : String(error)).slice(0, 2000),
          completedAt: Date.now(),
        },
        options.runClaimId,
      );
      if (!failed) throw new Error('The binding claim changed during compensation');
      return { attempt: failed, retired };
    }).catch(() => null);
    if (!result || result.attempt?.status === 'running') {
      if (result && stageId === options.preservedStageId) throw error;
      console.warn(
        'Generation binding outcome or ownership unavailable; cleanup deferred',
        attemptId,
      );
      return null;
    }
    if (result.retired && result.attempt) {
      await removeStageMediaDir(stageId).catch(() =>
        console.warn('Stage cleanup deferred', stageId),
      );
      await emitGenerationFailed(pool, result.attempt, result.attempt.error ?? 'Binding failed');
    }
    committed = result.attempt;
    retiredStageIds.length = 0;
  }
  // Committed: only the tombstoned Stages' media can go.
  // Failure here is logged, never fatal — the lifecycle is
  // already correct and an orphaned directory is a benign leak, whereas failing
  // the attempt now would report a completed regeneration as failed.
  // GTP fix-plan V1.1 A3 rule 6: the version's Stage changed; drop cached media sets.
  (await import('@/lib/server/teaching-package/protected-media')).invalidateProtectedMedia();
  for (const retiredStageId of retiredStageIds) {
    await removeStageMediaDir(retiredStageId).catch((error: unknown) => {
      console.warn(
        `Failed to remove media for replaced stage ${retiredStageId}`,
        error instanceof Error ? error.message : String(error),
      );
    });
  }
  return committed;
}
