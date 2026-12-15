/**
 * `teaching_package_reviews` rows (ai-reviewer-layer plan §4.6).
 *
 * Lifecycle: `queued` (inserted in the binding transaction) → `running`
 * (claimed under a lease by one worker) → one terminal status, written in the
 * same transaction as its `teaching_package.review_completed` outbox event. A
 * `running` row whose lease lapsed is claimable again, so a crash resumes the
 * review instead of failing it; `reviewed_at` keeps the paid first answer.
 * Epoch milliseconds.
 */
import { randomBytes } from 'node:crypto';

import type { Queryable } from '@openmaic/storage/document/pg';

import type {
  PackageReviewCheck,
  FindingSeverity,
} from '@/lib/server/teaching-package/package-review-prompt';
import type { TeachingPackageAggregateKey } from '@/lib/types/teaching-package';
import { TeachingPackageError } from './errors';

export type PackageReviewStatus =
  | 'queued'
  | 'running'
  | 'passed'
  | 'fixed'
  | 'needs_teacher'
  | 'unavailable';

export const TERMINAL_REVIEW_STATUSES: readonly PackageReviewStatus[] = [
  'passed',
  'fixed',
  'needs_teacher',
  'unavailable',
];

/**
 * Why an open finding waits for a person (contract §2). Review fixes added:
 * `NARRATION_AUDIO_FAILED` (D-5: the content was fixed, its narration audio
 * failed or is partial) and `REREVIEW_UNAVAILABLE` (L-2: the regenerated slide
 * could not be checked again).
 */
export type TeacherReason =
  | 'S5_TEACHER_ONLY'
  /** Experiment (1 Dec 2026): an advisory S9 conceptual-teaching note, never regenerated. */
  | 'TEACHING_NOTE'
  | 'BANK_QUIZ_NOT_REGENERABLE'
  | 'REGENERATION_REFUSED'
  | 'STILL_WRONG'
  | 'VERSION_CHANGED'
  | 'NOT_ATTEMPTED'
  | 'NARRATION_AUDIO_FAILED'
  | 'REREVIEW_UNAVAILABLE'
  /**
   * g5.v12 (fact coverage): an S8 finding naming a paragraph with no slide, whose one
   * slide the insert path refused or could not generate. The teacher's, like a refused
   * regeneration: a press does not pay for it again.
   */
  | 'SLIDE_NOT_INSERTED';

export interface StoredFinding {
  id: string;
  targetId: string;
  targetTitle: string;
  targetOrder: number | null;
  check: PackageReviewCheck;
  severity: FindingSeverity;
  bookEvidence: { quote: string; unitId: string | null };
  whatIsWrong: string;
  fixNote: string;
  status: 'open' | 'fixed';
  teacherReason: TeacherReason | null;
  /**
   * The target slide as the review saw it (15 Nov 2026): since the review of 7d7dddc6,
   * its `sceneEditDigest` -- the whole scene (audio aside) minus each element's position,
   * size and rotation, so only a move or a resize is no edit (a digest stored before
   * differs once). The Agent API reads it back as `reviewed_scene_digest`. Absent on
   * reviews finished before 15 Nov, and on a finding with no slide.
   */
  sceneDigest?: string;
  /**
   * Dead end (b), 27 Nov 2026: set by `seedRefixFindings` on a finding whose slide was
   * already regenerated but whose re-check could not run: the next fix loop re-checks
   * the live slide without paying for a regeneration. TE row only: `packageReviewWire`
   * never sends it.
   */
  recheckOnly?: true;
  /**
   * Dead end (b), review of c3f02fdc: what a `REREVIEW_UNAVAILABLE` finding waits for,
   * kept on the finding itself because a flagged-slide run wipes `fixes`:
   * `recheck` -- only the re-check of its regenerated slide (the next press re-checks
   * it); `audio` -- that, and the slide's narration audio failed too (the next press
   * regenerates it, so its audio is made again); `person` -- a book figure no retry can
   * show (an unread or refused figure). TE row only: `packageReviewWire` never sends it.
   */
  heldFor?: 'recheck' | 'audio' | 'person';
  /**
   * GTP Fix Plan V1.1 D2 review M2: a re-check-only press ran and its re-check failed
   * again. The press rule is unchanged (a later press may re-check again); an open AP1/AP4
   * marked so is a teaching-intent gate warning instead of a refusal. Cleared when the
   * slide is regenerated. TE row only: `packageReviewWire` never sends it.
   */
  recheckFailed?: true;
  /**
   * g5.v12 (fact coverage): an S8 the server stated from the written slides -- the
   * printed fact, its unit and its paragraph group, and the book's sentence of it. The
   * fix loop decides it from the live slide (`FixLoopContext.factGapsOf`), never by the
   * reviewer's re-review alone, and reads the sentence when it inserts a slide. TE row
   * only: `packageReviewWire` never sends it.
   */
  factOf?: {
    unitId: string;
    groupIndex: number;
    kind: string;
    /** As the book prints it. */
    fact: string;
    /** The book's sentence the fact is printed in, verbatim. */
    sentence: string;
  };
  /**
   * g5.v12 (fact coverage F-W4): a QUIZ_UNIT_NOT_TESTED the server stated -- the unit of
   * the quiz's lesson part whose printed facts none of its questions names. The fix loop
   * decides it from the live quiz (`FixLoopContext.quizUntestedOf`). TE row only:
   * `packageReviewWire` never sends it.
   */
  quizOf?: { unitId: string };
}

export interface StoredFix {
  sceneId: string;
  findingIds: string[];
  outcome: 'fixed' | 'still_wrong' | 'refused' | 'stopped';
  code: string | null;
  regenerationId?: string | null;
  /**
   * RV-5 (27 Nov 2026): the model that served the re-review that decided this fix
   * (`anthropic:claude-opus-5-5`, `openai:gpt-6-sol`), or `null` when no re-review
   * answered. The row's `provider`/`model` name the first review's call only; this
   * names every re-check, in a resumed or flagged-slide run too. Stored on the TE row
   * only: `packageReviewWire` never sends it (contract §4.1 is unchanged).
   */
  reviewModel?: string | null;
  /** RV-5: the provider of `reviewModel`. */
  reviewProvider?: 'anthropic' | 'openai' | null;
  /**
   * RV-1/RV-4 (g5.v12): the findings left open only because this re-check could not see
   * figures a fresh review run would send (the run's budget, a resumed run). The next
   * Regenerate-flagged press retries exactly these. TE row only, never on the wire.
   */
  retryForFigures?: string[];
}

/** Review MEDIUM-2: the review input a first answer or a verdict read (`review_baseline`). */
export interface ReviewBaseline {
  /** `reviewInputDigest` of the slides read. */
  digest: string;
  /** The slide ids in their sequence. */
  sequence: string[];
  /** Each slide's `slideInputDigest`, by id. */
  slides: Record<string, string>;
  /** Complete native still packs actually supplied with a successful review answer. */
  renditionDigests?: string[];
}

function baselineOf(value: unknown): ReviewBaseline | null {
  const raw = (
    typeof value === 'string' ? JSON.parse(value) : value
  ) as Partial<ReviewBaseline> | null;
  if (
    !raw ||
    typeof raw.digest !== 'string' ||
    !Array.isArray(raw.sequence) ||
    typeof raw.slides !== 'object' ||
    !raw.slides
  ) {
    return null;
  }
  return {
    digest: raw.digest,
    sequence: raw.sequence.map(String),
    slides: raw.slides as Record<string, string>,
    ...(Array.isArray(raw.renditionDigests) && {
      renditionDigests: raw.renditionDigests.filter(
        (digest): digest is string => typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest),
      ),
    }),
  };
}

export interface PackageReview {
  id: string;
  tenantId: string;
  learningItem: { type: 'lesson' | 'section'; id: string };
  versionId: string;
  attemptId: string;
  stageId: string;
  subjectCode: string | null;
  status: PackageReviewStatus;
  provider: 'anthropic' | 'openai' | null;
  model: string | null;
  summary: string | null;
  findings: StoredFinding[];
  fixes: StoredFix[];
  errorCode: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
  /** D-8: the reviewer read a cut book (stored with the first answer). */
  bookTruncated: boolean;
  runAttempts: number;
  leaseOwner: string | null;
  leaseUntil: number | null;
  reviewedAt: number | null;
  /**
   * A-34: the Stage revision this finished verdict is about; `null` while it runs, when
   * the Stage changed under it, and on a row from before A-34 (stale: fail closed).
   * TE row only: `packageReviewWire` never sends it.
   */
  reviewedStageRev: number | null;
  /**
   * A-34b: the review input this verdict read (`reviewInputDigest`), set with
   * `reviewedStageRev`; `null` with it. TE row only.
   */
  reviewedStageDigest: string | null;
  /**
   * Review MEDIUM-2: what the stored first answer, or the last verdict, read (the whole
   * review input and each slide's). Kept through a flagged-slide requeue. TE row only.
   */
  reviewBaseline: ReviewBaseline | null;
  createdAt: number;
  startedAt: number | null;
  completedAt: number | null;
}

export function newPackageReviewId(): string {
  return `tpr-${randomBytes(12).toString('base64url')}`;
}

/**
 * Dead end (a), 27 Nov 2026: a version with no attempt of its own (an edit successor)
 * gets ONE review per Stage. The row is one per `attempt_id` (`tpr_attempt_unique`), and
 * the producing attempt already holds its own version's review, so the row's attempt
 * key names both: `<producing attempt>#stage:<stage>`. Everything that reads the
 * attempt -- the book units, the Teaching Model, the ledger, the wire -- reads the
 * producing attempt (`reviewSourceAttemptId`). No schema change.
 */
const STAGE_REVIEW_SEPARATOR = '#stage:';

export function stageReviewAttemptId(sourceAttemptId: string, stageId: string): string {
  return `${sourceAttemptId}${STAGE_REVIEW_SEPARATOR}${stageId}`;
}

/** The attempt that produced the reviewed content (a stage review's producing attempt). */
export function reviewSourceAttemptId(attemptId: string): string {
  const at = attemptId.indexOf(STAGE_REVIEW_SEPARATOR);
  return at >= 0 ? attemptId.slice(0, at) : attemptId;
}

/** The id prefix of a review a Regenerate-flagged press queued (`refixReviewId`). */
export const REFIX_REVIEW_ID_PREFIX = 'tpr-rf-';
/**
 * Review of 97cc78c3..4f6f8ddb (M-1): the id prefix of a review a press re-asked after it
 * ended `unavailable` (dead end (c), `reaskReviewId`), so a second exhaustion is known
 * as one -- and only that one.
 */
export const REASKED_REVIEW_ID_PREFIX = 'tpr-rf-ra-';
/**
 * A press's id exactly: the prefix and a 16-character digest. A generation's own review
 * id (`newPackageReviewId`: `tpr-` and 16 random characters) is shorter, so it can never
 * be taken for one, whatever its random characters (review NIT).
 */
const PRESSED_REVIEW_ID = /^tpr-rf-(?:ra-)?[A-Za-z0-9_-]{16}$/;

/**
 * Review 27 Nov 2026: a review whose FIRST answer a press or a submit asked for -- a
 * Stage review (dead end (a)) or a re-asked `unavailable` one (dead end (c)). It only
 * reviews: its findings go to the teacher, and the next press regenerates their slides.
 * (A press's ordinary flagged-slide run keeps its stored first answer, so it is never
 * asked for one.)
 */
export function isPressedFirstReview(review: Pick<PackageReview, 'id' | 'attemptId'>): boolean {
  return (
    PRESSED_REVIEW_ID.test(review.id) ||
    reviewSourceAttemptId(review.attemptId) !== review.attemptId
  );
}

/** M-1: whether a press already re-asked this review once (dead end (c)). */
export function wasReasked(review: Pick<PackageReview, 'id'>): boolean {
  // NIT: the re-ask's own shape exactly -- a plain press id whose digest happens to begin
  // with "ra-" is three characters short of it.
  return REASKED_REVIEW_ID.test(review.id);
}

const REASKED_REVIEW_ID = /^tpr-rf-ra-[A-Za-z0-9_-]{16}$/;

function num(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function rowToReview(row: Record<string, unknown>): PackageReview {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    learningItem: {
      type: row.learning_item_type === 'section' ? 'section' : 'lesson',
      id: String(row.learning_item_id),
    },
    versionId: String(row.version_id),
    attemptId: String(row.attempt_id),
    stageId: String(row.stage_id),
    subjectCode: typeof row.subject_code === 'string' ? row.subject_code : null,
    status: row.status as PackageReviewStatus,
    provider:
      row.provider === 'anthropic' || row.provider === 'openai'
        ? (row.provider as 'anthropic' | 'openai')
        : null,
    model: typeof row.model === 'string' ? row.model : null,
    summary: typeof row.summary === 'string' ? row.summary : null,
    findings: (Array.isArray(row.findings) ? row.findings : []) as StoredFinding[],
    fixes: (Array.isArray(row.fixes) ? row.fixes : []) as StoredFix[],
    errorCode: typeof row.error_code === 'string' ? row.error_code : null,
    inputTokens: num(row.input_tokens),
    outputTokens: num(row.output_tokens),
    costUsd: num(row.cost_usd),
    bookTruncated: row.book_truncated === true,
    runAttempts: Number(row.run_attempts ?? 0),
    leaseOwner: typeof row.lease_owner === 'string' ? row.lease_owner : null,
    leaseUntil: num(row.lease_until),
    reviewedAt: num(row.reviewed_at),
    reviewedStageRev: num(row.reviewed_stage_rev),
    reviewedStageDigest:
      typeof row.reviewed_stage_digest === 'string' ? row.reviewed_stage_digest : null,
    reviewBaseline: baselineOf(row.review_baseline ?? null),
    createdAt: Number(row.created_at),
    startedAt: num(row.started_at),
    completedAt: num(row.completed_at),
  };
}

export interface QueuedReviewInput {
  id: string;
  aggregate: TeachingPackageAggregateKey;
  versionId: string;
  attemptId: string;
  stageId: string;
  subjectCode: string | null;
  now: number;
}

/**
 * Inside the binding transaction: one `queued` row per attempt. Returns the
 * STORED review id (L-5): when the attempt already has a review, its id, never
 * the unused new one, so the event names a review that exists.
 */
export async function insertQueuedReview(tx: Queryable, input: QueuedReviewInput): Promise<string> {
  const inserted = await tx.query<{ id: string }>(
    `INSERT INTO teaching_package_reviews
       (id, tenant_id, learning_item_type, learning_item_id, version_id, attempt_id, stage_id,
        subject_code, status, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'queued', $9, $9)
     ON CONFLICT (attempt_id) DO NOTHING
     RETURNING id`,
    [
      input.id,
      input.aggregate.tenantId,
      input.aggregate.learningItem.type,
      input.aggregate.learningItem.id,
      input.versionId,
      input.attemptId,
      input.stageId,
      input.subjectCode,
      input.now,
    ],
  );
  if (inserted.rows[0]) return String(inserted.rows[0].id);
  const existing = await tx.query<{ id: string }>(
    `SELECT id FROM teaching_package_reviews WHERE attempt_id = $1`,
    [input.attemptId],
  );
  return String(existing.rows[0]!.id);
}

/**
 * Claim a review for one worker: a `queued` row, or a `running` row whose lease
 * lapsed (a crashed or restarted worker). `null` when another worker holds it
 * or it is terminal.
 */
export async function claimReview(
  queryable: Queryable,
  id: string,
  input: { workerId: string; now: number; leaseMs: number },
): Promise<PackageReview | null> {
  const result = await queryable.query<Record<string, unknown>>(
    `UPDATE teaching_package_reviews
        SET status = 'running', lease_owner = $2, lease_until = $3,
            run_attempts = run_attempts + 1,
            started_at = COALESCE(started_at, $4), updated_at = $4
      WHERE id = $1
        AND (status = 'queued' OR (status = 'running' AND (lease_until IS NULL OR lease_until < $4)))
      RETURNING *`,
    [id, input.workerId, input.now + input.leaseMs, input.now],
  );
  const row = result.rows[0];
  return row ? rowToReview(row) : null;
}

/** Heartbeat before each long step. False when the lease is no longer ours. */
export async function renewReviewLease(
  queryable: Queryable,
  id: string,
  input: { workerId: string; now: number; leaseMs: number },
): Promise<boolean> {
  const result = await queryable.query(
    `UPDATE teaching_package_reviews SET lease_until = $3, updated_at = $4
      WHERE id = $1 AND status = 'running' AND lease_owner = $2
      RETURNING id`,
    [id, input.workerId, input.now + input.leaseMs, input.now],
  );
  return result.rows.length > 0;
}

/**
 * HIGH-1: revoke a lease this process gave up on (an evicted, hung run). The
 * row stays `running` and is claimable at once; every later write or renewal
 * of the revoked run is refused by the `lease_owner` guard.
 */
export async function releaseReviewLease(
  queryable: Queryable,
  id: string,
  input: { workerId: string; now: number },
): Promise<boolean> {
  const result = await queryable.query(
    `UPDATE teaching_package_reviews SET lease_owner = NULL, lease_until = NULL, updated_at = $3
      WHERE id = $1 AND status = 'running' AND lease_owner = $2
      RETURNING id`,
    [id, input.workerId, input.now],
  );
  return result.rows.length > 0;
}

export interface ReviewProgress {
  summary?: string | null;
  findings?: StoredFinding[];
  fixes?: StoredFix[];
  provider?: 'anthropic' | 'openai' | null;
  model?: string | null;
  /** Added to the running totals (every reviewer call of this review). */
  usage?: { inputTokens: number | null; outputTokens: number | null; costUsd: number | null };
  reviewedAt?: number;
  /** D-8: saved with the first answer. */
  bookTruncated?: boolean;
  /** Review MEDIUM-2: saved with the first answer -- what it read. */
  reviewBaseline?: ReviewBaseline;
}

/** Store progress under the worker's lease (the first answer, then each fix). */
export async function saveReviewProgress(
  queryable: Queryable,
  id: string,
  workerId: string,
  progress: ReviewProgress,
  now: number,
): Promise<boolean> {
  const result = await queryable.query(
    `UPDATE teaching_package_reviews
        SET summary = COALESCE($3, summary),
            findings = COALESCE($4::jsonb, findings),
            fixes = COALESCE($5::jsonb, fixes),
            provider = COALESCE($6, provider),
            model = COALESCE($7, model),
            input_tokens = CASE WHEN $8::bigint IS NULL THEN input_tokens ELSE COALESCE(input_tokens, 0) + $8::bigint END,
            output_tokens = CASE WHEN $9::bigint IS NULL THEN output_tokens ELSE COALESCE(output_tokens, 0) + $9::bigint END,
            cost_usd = CASE WHEN $10::numeric IS NULL THEN cost_usd ELSE COALESCE(cost_usd, 0) + $10::numeric END,
            reviewed_at = COALESCE($11, reviewed_at),
            book_truncated = COALESCE($13::boolean, book_truncated),
            review_baseline = COALESCE($14::jsonb, review_baseline),
            updated_at = $12
      WHERE id = $1 AND status = 'running' AND lease_owner = $2
      RETURNING id`,
    [
      id,
      workerId,
      progress.summary ?? null,
      progress.findings ? JSON.stringify(progress.findings) : null,
      progress.fixes ? JSON.stringify(progress.fixes) : null,
      progress.provider ?? null,
      progress.model ?? null,
      progress.usage?.inputTokens ?? null,
      progress.usage?.outputTokens ?? null,
      progress.usage?.costUsd ?? null,
      progress.reviewedAt ?? null,
      now,
      progress.bookTruncated ?? null,
      progress.reviewBaseline ? JSON.stringify(progress.reviewBaseline) : null,
    ],
  );
  return result.rows.length > 0;
}

export interface ReviewOutcome {
  status: Exclude<PackageReviewStatus, 'queued' | 'running'>;
  errorCode?: string | null;
  summary?: string | null;
  findings?: StoredFinding[];
  fixes?: StoredFix[];
  /**
   * L-B: the review's totals from the ledger (every paid attempt of every run),
   * SET as they are; absent → the running totals stay.
   */
  usage?: { inputTokens: number | null; outputTokens: number | null; costUsd: number | null };
  /**
   * A-34: the Stage revision the verdict is about (`null`/absent: none -- the Stage changed
   * under the run, or the review is `unavailable`). SET as it is.
   */
  reviewedStageRev?: number | null;
  /** A-34b: the review input that verdict read (`null`/absent with the revision). */
  reviewedStageDigest?: string | null;
  /** Review MEDIUM-2: what the stamped verdict read, kept for the next run (with the revision). */
  reviewBaseline?: ReviewBaseline | null;
}

/**
 * The terminal write, inside the transaction that enqueues its event. Guarded
 * on the lease: a worker that lost the review writes nothing.
 */
export async function finishReview(
  tx: Queryable,
  id: string,
  workerId: string,
  outcome: ReviewOutcome,
  now: number,
): Promise<PackageReview | null> {
  const result = await tx.query<Record<string, unknown>>(
    `UPDATE teaching_package_reviews
        SET status = $3, error_code = $4,
            summary = COALESCE($5, summary),
            findings = COALESCE($6::jsonb, findings),
            fixes = COALESCE($7::jsonb, fixes),
            input_tokens = CASE WHEN $9::boolean THEN $10::bigint ELSE input_tokens END,
            output_tokens = CASE WHEN $9::boolean THEN $11::bigint ELSE output_tokens END,
            cost_usd = CASE WHEN $9::boolean THEN $12::numeric ELSE cost_usd END,
            lease_owner = NULL, lease_until = NULL,
            completed_at = $8, updated_at = $8,
            reviewed_stage_rev = $13::bigint,
            reviewed_stage_digest = CASE WHEN $13::bigint IS NULL THEN NULL ELSE $14::text END,
            -- Review of 9009dfc4 (LOW-A): an unavailable end keeps what its first answer
            -- read, so the next flagged run can still stamp a verdict.
            review_baseline = CASE
              WHEN $13::bigint IS NOT NULL THEN $15::jsonb
              WHEN $3 = 'unavailable' THEN review_baseline
              ELSE NULL
            END
      WHERE id = $1 AND status = 'running' AND lease_owner = $2
      RETURNING *`,
    [
      id,
      workerId,
      outcome.status,
      outcome.errorCode ?? null,
      outcome.summary ?? null,
      outcome.findings ? JSON.stringify(outcome.findings) : null,
      outcome.fixes ? JSON.stringify(outcome.fixes) : null,
      now,
      outcome.usage !== undefined,
      outcome.usage?.inputTokens ?? null,
      outcome.usage?.outputTokens ?? null,
      outcome.usage?.costUsd ?? null,
      outcome.reviewedStageRev ?? null,
      outcome.reviewedStageDigest ?? null,
      outcome.reviewBaseline ? JSON.stringify(outcome.reviewBaseline) : null,
    ],
  );
  const row = result.rows[0];
  return row ? rowToReview(row) : null;
}

export async function readPackageReview(
  queryable: Queryable,
  id: string,
  scope: { tenantId: string },
): Promise<PackageReview | null> {
  const result = await queryable.query<Record<string, unknown>>(
    `SELECT * FROM teaching_package_reviews WHERE id = $1 AND tenant_id = $2`,
    [id, scope.tenantId],
  );
  const row = result.rows[0];
  return row ? rowToReview(row) : null;
}

export async function readReviewForAttempt(
  queryable: Queryable,
  attemptId: string,
): Promise<PackageReview | null> {
  const result = await queryable.query<Record<string, unknown>>(
    `SELECT * FROM teaching_package_reviews WHERE attempt_id = $1`,
    [attemptId],
  );
  const row = result.rows[0];
  return row ? rowToReview(row) : null;
}

export async function listReviewsForVersion(
  queryable: Queryable,
  versionId: string,
  scope: { tenantId: string },
): Promise<PackageReview[]> {
  const result = await queryable.query<Record<string, unknown>>(
    `SELECT * FROM teaching_package_reviews
      WHERE version_id = $1 AND tenant_id = $2
      ORDER BY created_at DESC, id DESC`,
    [versionId, scope.tenantId],
  );
  return result.rows.map(rowToReview);
}

/**
 * Inside a transaction: the newest review of `stageId` (the version's current
 * Stage), row-locked, or `null`. A review of an older Stage describes slides
 * that no longer exist, so the flagged-slide regeneration never reads one.
 */
export async function readStageReviewForUpdate(
  tx: Queryable,
  input: { tenantId: string; versionId: string; stageId: string },
): Promise<PackageReview | null> {
  const result = await tx.query<Record<string, unknown>>(
    `SELECT * FROM teaching_package_reviews
      WHERE tenant_id = $1 AND version_id = $2 AND stage_id = $3
      ORDER BY created_at DESC, id DESC
      LIMIT 1
      FOR UPDATE`,
    [input.tenantId, input.versionId, input.stageId],
  );
  const row = result.rows[0];
  return row ? rowToReview(row) : null;
}

/** Called under the version lock. The current review is already checked, but
 * an earlier press can have either deterministic id and may have been replaced
 * or belong to a previous Stage. A pre-migration completion event can prove
 * that a key was spent even when the original response no longer exists. */
export async function readPreviousRefix(
  tx: Queryable,
  version: TeachingPackageAggregateKey & { id: string; currentStageId: string },
  ids: readonly string[],
): Promise<PackageReview | null> {
  const { rows } = await tx.query<{ snapshot: Record<string, unknown> | null }>(
    `SELECT snapshot, 1 AS priority FROM teaching_package_refix_history
       WHERE tenant_id = $1 AND version_id = $2 AND review_id = ANY($3::text[])
     UNION ALL
     SELECT to_jsonb(r), 2 FROM teaching_package_reviews r
       WHERE tenant_id = $1 AND version_id = $2 AND id = ANY($3::text[])
     UNION ALL
     SELECT NULL::jsonb, 3 FROM teaching_package_webhook_deliveries
       WHERE tenant_id = $1 AND learning_item_type = $4 AND learning_item_id = $5
         AND event_type = 'teaching_package.review_completed'
         AND payload->'review'->>'versionId' = $2
         AND payload->'review'->>'id' = ANY($3::text[])
     ORDER BY priority LIMIT 1`,
    [version.tenantId, version.id, ids, version.learningItem.type, version.learningItem.id],
  );
  if (!rows.length) return null;
  const snapshot = rows[0]!.snapshot;
  if (!snapshot || snapshot.stage_id !== version.currentStageId) {
    throw new TeachingPackageError(
      'IDEMPOTENCY_CONFLICT',
      'This request already queued a review that is no longer available on this Stage',
    );
  }
  return rowToReview(snapshot);
}

/** A-34: the newest review of a version's Stage, read without a row lock. */
export async function readStageReview(
  queryable: Queryable,
  input: { tenantId: string; versionId: string; stageId: string },
): Promise<PackageReview | null> {
  const result = await queryable.query<Record<string, unknown>>(
    `SELECT * FROM teaching_package_reviews
      WHERE tenant_id = $1 AND version_id = $2 AND stage_id = $3
      ORDER BY created_at DESC, id DESC
      LIMIT 1`,
    [input.tenantId, input.versionId, input.stageId],
  );
  const row = result.rows[0];
  return row ? rowToReview(row) : null;
}

/**
 * Regenerate only the flagged slides (owner, 15 Nov 2026): a finished review
 * goes back to `queued` under a NEW id, with the given findings and no fixes.
 *
 * - A new id, because the fix loop keys each slide regeneration on
 *   `rv-<reviewId>-<sceneId>`: the old id would replay the earlier
 *   regeneration and change nothing. The row stays one per attempt.
 * - `reviewed_at` is kept, so `runPackageReview` never pays for the
 *   whole-package review again and goes straight to the fix loop.
 * - `created_at` is now: Kafuo counts its stuck-review guard from it
 *   (`queued_at`), so an old time would release Submit/Approve at once.
 * - Spend restarts (the ledger is summed by review id at the end).
 *
 * - A-34: the reviewed Stage revision is cleared; the run that finishes it sets it again.
 * - `freshFirstReview` (A-34: a stale verdict) also clears the first answer
 *   (`reviewed_at`, summary, provider, model, the D-8 flag), so the run asks ONE whole
 *   review again -- one that only reviews (`isPressedFirstReview`: a `tpr-rf-` id).
 *
 * Guarded on a terminal status; `null` when the row moved meanwhile.
 */
export async function requeueReviewForRefix(
  tx: Queryable,
  input: {
    reviewId: string;
    newReviewId: string;
    findings: StoredFinding[];
    now: number;
    freshFirstReview?: boolean;
  },
): Promise<PackageReview | null> {
  const result = await tx.query<Record<string, unknown>>(
    `WITH archived AS (
       INSERT INTO teaching_package_refix_history (tenant_id, version_id, review_id, snapshot)
       SELECT r.tenant_id, r.version_id, r.id, to_jsonb(r)
         FROM teaching_package_reviews r
        WHERE r.id = $1 AND r.status = ANY($5::text[]) AND starts_with(r.id, $7)
     )
     UPDATE teaching_package_reviews
        SET id = $2, status = 'queued', findings = $3::jsonb, fixes = '[]'::jsonb,
            error_code = NULL, input_tokens = NULL, output_tokens = NULL, cost_usd = NULL,
            run_attempts = 0, lease_owner = NULL, lease_until = NULL,
            started_at = NULL, completed_at = NULL, created_at = $4, updated_at = $4,
            reviewed_stage_rev = NULL, reviewed_stage_digest = NULL,
            -- Review MEDIUM-2: a flagged-slide run keeps the baseline it must start from; a
            -- fresh first review sets its own with its first answer.
            review_baseline = CASE WHEN $6::boolean THEN NULL ELSE review_baseline END,
            reviewed_at = CASE WHEN $6::boolean THEN NULL ELSE reviewed_at END,
            summary = CASE WHEN $6::boolean THEN NULL ELSE summary END,
            provider = CASE WHEN $6::boolean THEN NULL ELSE provider END,
            model = CASE WHEN $6::boolean THEN NULL ELSE model END,
            book_truncated = CASE WHEN $6::boolean THEN FALSE ELSE book_truncated END
      WHERE id = $1 AND status = ANY($5::text[])
      RETURNING *`,
    [
      input.reviewId,
      input.newReviewId,
      JSON.stringify(input.findings),
      input.now,
      [...TERMINAL_REVIEW_STATUSES],
      input.freshFirstReview === true,
      REFIX_REVIEW_ID_PREFIX,
    ],
  );
  const row = result.rows[0];
  return row ? rowToReview(row) : null;
}

/** Every review a sweep may start or resume now: queued, or running with a lapsed lease. */
export async function listClaimableReviewIds(
  queryable: Queryable,
  now: number,
  limit = 20,
): Promise<string[]> {
  const result = await queryable.query<{ id: string }>(
    `SELECT id FROM teaching_package_reviews
      WHERE status = 'queued'
         OR (status = 'running' AND (lease_until IS NULL OR lease_until < $1))
      ORDER BY created_at ASC
      LIMIT $2`,
    [now, limit],
  );
  return result.rows.map((row) => String(row.id));
}

/**
 * The signed read model (contract §4.1): everything the teacher's report
 * needs. Pure, and kept here so a read route never loads the fix loop or the
 * generation graph (`package-review.ts` re-exports it).
 */
export function packageReviewWire(review: PackageReview) {
  const open = review.findings.filter((finding) => finding.status === 'open').length;
  return {
    id: review.id,
    versionId: review.versionId,
    stageId: review.stageId,
    // The producing attempt, never a stage review's row key (dead end (a)).
    attemptId: reviewSourceAttemptId(review.attemptId),
    status: review.status,
    provider: review.provider,
    model: review.model,
    summary: review.summary,
    // `recheckOnly`, `heldFor`, `recheckFailed`, `factOf` and `quizOf` are TE's own (dead
    // end (b), fact coverage, GTP V1.1 D2 review M2): the wire keeps its fields.
    findings: review.findings.map(
      ({
        recheckOnly: _recheckOnly,
        heldFor: _heldFor,
        recheckFailed: _recheckFailed,
        factOf: _factOf,
        quizOf: _quizOf,
        ...finding
      }) => finding,
    ),
    fixes: review.fixes.map((fix) => ({
      sceneId: fix.sceneId,
      findingIds: fix.findingIds,
      outcome: fix.outcome,
      code: fix.code,
    })),
    counts: { findings: review.findings.length, open, fixed: review.findings.length - open },
    /** D-8: the reviewer did not read the whole book (the report shows one warning line). */
    bookTruncated: review.bookTruncated,
    errorCode: review.errorCode,
    createdAt: review.createdAt,
    completedAt: review.completedAt,
  };
}
