import { activityReward, lessonReward, type ActivityReward } from '@/lib/interaction/lesson-reward';
/**
 * OpenMAIC → Kafuo integration client (Kafuo R1 contracts §2; plan §8.6, P5).
 *
 * Four signed calls under `KAFUO_INTEGRATION_BASE_URL` (the router prefix,
 * e.g. `https://api.kafuo.example/api/v2/integrations/teaching-engine`):
 * `POST /meters/reserve`, `POST /meters/finalize`, `POST /grounding/search` and
 * `POST /learner-access/check` (ET-16 c, G2: learner grant re-validation).
 * W6 adds `POST /quiz-questions` and `POST /quiz-grades` (bank quiz Scenes).
 *
 * Auth is the webhook scheme in the other direction — the SAME secret
 * (`TEACHING_ENGINE_WEBHOOK_SECRET` = Kafuo `teaching_engine_webhook_secret`)
 * and the SAME headers, `X-Teaching-Engine-Signature: v1=<hex hmac-sha256(secret,
 * "<timestamp>.<raw body>")>` and `X-Teaching-Engine-Timestamp: <unix seconds>`,
 * so `signWebhookDelivery` is reused rather than re-implemented; Kafuo verifies
 * both with one dependency (`verify_teaching_engine_signature`).
 *
 * Failure vocabulary the callers key on:
 *  - `KafuoUnreachableError` — network error, timeout, or a 5xx: the turn path
 *    answers `METER_UNAVAILABLE` (no model call is made, §8.6), the outbox
 *    sweeper backs off. Retryable.
 *  - `KafuoIntegrationError` — a definitive 4xx (`student_ref_unknown`,
 *    `offering_not_permitted`, a contract refusal): not retryable unchanged.
 *  - `finalize` never throws for `409`/`404`: those are outcomes the outbox
 *    records (`conflict` / `terminal_failed`), not transport failures.
 *
 * The `fetch` implementation is injectable so tests assert the exact bytes
 * signed and answer canned statuses without a network.
 */
import { MAX_PAUSE_MS } from '@/lib/choreography/pause';
import { parseMisconceptionSignal, type MisconceptionSignal } from '@/lib/interaction/adaptation';
import type { BindableBankQuestion } from '@/lib/server/teaching-package/activity-key-authority';
import {
  signWebhookDelivery,
  WEBHOOK_EVENT_HEADERS,
} from '@/lib/server/teaching-package/webhook-delivery';
import type { FinalizePayload } from '@/lib/persistence/meter-finalize-outbox';

export const DEFAULT_KAFUO_INTEGRATION_TIMEOUT_MS = 10_000;

/**
 * GTP remediation challenge fix 2 (c): the least the learner stage-quiz grade call waits. The
 * backend's short-answer grader times out at 20 s (`composition.py`,
 * `short_answer_grading_timeout_seconds`); this outlives it with a margin, so a 10–20 s grade
 * reaches the learner instead of a 503 the backend later records anyway. Only that call.
 */
export const LEARNER_STAGE_QUIZ_GRADE_MIN_TIMEOUT_MS = 30_000;

/** `KAFUO_INTEGRATION_BASE_URL`, trimmed, without a trailing slash; '' when unset. */
export function kafuoIntegrationBaseUrl(): string {
  return (process.env.KAFUO_INTEGRATION_BASE_URL ?? '').trim().replace(/\/+$/, '');
}

export function kafuoIntegrationTimeoutMs(): number {
  const raw = Number(process.env.KAFUO_INTEGRATION_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : DEFAULT_KAFUO_INTEGRATION_TIMEOUT_MS;
}

/**
 * The shared HMAC secret (`TEACHING_ENGINE_WEBHOOK_SECRET`), trimmed; '' when
 * unset. One secret signs both directions: this client's calls to Kafuo and
 * Kafuo's signed calls to the TE (`kafuo-request-signature.ts`).
 */
export function integrationSecret(): string {
  return (process.env.TEACHING_ENGINE_WEBHOOK_SECRET ?? '').trim();
}

/** Both the base URL and the shared secret are set. */
export function isKafuoIntegrationConfigured(): boolean {
  return kafuoIntegrationBaseUrl() !== '' && integrationSecret() !== '';
}

// ---------------------------------------------------------------------------
// Wire shapes (contracts §2)
// ---------------------------------------------------------------------------

export type MeterCapability = 'free_chat' | 'help';

/**
 * Help scope (contracts §2.2): `learningItemId` + `learningItemType` name the
 * pinned version's learning item (W2-C3, ET-34); Kafuo resolves its lesson (or
 * SECTION), re-checks access on every turn (ET-16 c) and keys the Help counter
 * `lesson:{lessonId}` / `item:{learningItemId}`. `lessonId` is the deprecated
 * alias that has always carried the same learning item id.
 */
export type MeterScope =
  | { conversationId: string }
  | {
      helpSessionId: string;
      lessonId: string | null;
      learningItemId?: string | null;
      learningItemType?: string | null;
    };

export interface MeterReserveRequest {
  tenantId: string;
  studentRef: string;
  capability: MeterCapability;
  meterScope: MeterScope;
  turnId: string;
  turnAttempt: number;
  clientMessageId: string;
}

export interface MeterAllowanceStatus {
  limit: number;
  used: number;
  remaining: number;
  resetAt: string;
}

/**
 * Kafuo's refusal reasons (contracts §2.2). `account_inactive` is an inactive,
 * suspended or deleted account (SR-36); `feature_not_in_package` is a Package
 * without the turn's feature (ET-17). W2-C3 adds the
 * operational-control refusals
 * (`feature_disabled`, `not_in_rollout`; a kill switch is
 * `temporarily_unavailable`) and the lesson-gate codes a Help turn gets when the
 * student lost access to the lesson after the grant was minted (ET-16 c):
 * `lesson_not_acquired`, `paid_ended_lesson_locked`, `lesson_on_hold`,
 * `learning_item_not_acquired`, `academic_unavailable`, `tenant_catalog_missing`,
 * and (G2) `learning_item_on_hold` for a held SECTION.
 * The turn answers every one except `temporarily_unavailable` (retryable
 * `METER_UNAVAILABLE`) and `account_inactive` (403) as `ALLOWANCE_EXHAUSTED` with
 * `details.reason`, which the app maps to its denial sheet. Any other reason
 * parses as `temporarily_unavailable`.
 */
export type MeterRefusalReason =
  | 'help_allowance_exhausted'
  | 'tutor_allowance_exhausted'
  | 'feature_not_in_package'
  | 'account_inactive'
  | 'temporarily_unavailable'
  | 'feature_disabled'
  | 'not_in_rollout'
  | 'lesson_not_acquired'
  | 'paid_ended_lesson_locked'
  | 'lesson_on_hold'
  | 'learning_item_not_acquired'
  | 'learning_item_on_hold'
  | 'academic_unavailable'
  | 'tenant_catalog_missing';

const METER_REFUSAL_REASONS: ReadonlySet<string> = new Set<MeterRefusalReason>([
  'help_allowance_exhausted',
  'tutor_allowance_exhausted',
  'feature_not_in_package',
  'account_inactive',
  'temporarily_unavailable',
  'feature_disabled',
  'not_in_rollout',
  'lesson_not_acquired',
  'paid_ended_lesson_locked',
  'lesson_on_hold',
  'learning_item_not_acquired',
  'learning_item_on_hold',
  'academic_unavailable',
  'tenant_catalog_missing',
]);

/**
 * `reservationId: null` is the ungated answer (ET-04): Kafuo is not the meter
 * authority (legacy / shadow / dev), nothing was reserved, and the turn sends
 * no finalize.
 */
export type MeterReserveDecision =
  | {
      allowed: true;
      reservationId: string | null;
      replay: boolean;
      status: MeterAllowanceStatus | null;
    }
  | {
      allowed: false;
      reason: MeterRefusalReason;
      window: string | null;
      resetAt: string | null;
      replay: boolean;
    };

export type MeterFinalizeRequest = FinalizePayload;

export type MeterFinalizeResult = { status: 'delivered' | 'conflict' | 'not_found' };

/**
 * `POST /learner-access/check` (contracts §2.4, ET-16 c, G2): may the student
 * behind a learner grant still open its learning item? `learningItemType` is
 * informational; Kafuo resolves the item itself.
 */
export interface LearnerAccessCheckRequest {
  tenantId: string;
  studentRef: string;
  learningItemId: string;
  learningItemType: string | null;
  /** GTP V1.1 P1/P2 (GT-09): pinned Teaching Engine version for live staff-preview check. */
  versionId?: string | null;
  checkpoint?: { kind: LearnerCheckpoint['kind']; stageId: string; learnerRef: string };
}

/** Only the ordered scene prefix is owned by Kafuo. This is not a native step cursor. */
export interface LearnerSceneCheckpoint {
  readonly kind: 'scene-v1';
  readonly stageId: string;
  readonly versionId: string;
  readonly currentSceneId: string;
  readonly previousSceneIds: readonly string[];
  /** Current recorded grades in this exact learner session's preceding scenes. */
  readonly quizAttemptProof?: {
    readonly learnerRef: string;
    readonly sceneIds: readonly string[];
  };
}

export interface LearnerNativeStepCheckpoint extends Omit<
  LearnerSceneCheckpoint,
  'kind' | 'quizAttemptProof'
> {
  readonly kind: 'native-step-v1';
  readonly nativeEpisode: {
    readonly episodeId: string;
    readonly stageRevision: number;
    readonly programDigest: string;
    readonly lastVisibleStepId: string | null;
  };
}

export interface LearnerNativeSentenceCheckpoint extends Omit<
  LearnerNativeStepCheckpoint,
  'kind' | 'nativeEpisode'
> {
  readonly kind: 'native-step-v2';
  readonly nativeEpisode: LearnerNativeStepCheckpoint['nativeEpisode'] & {
    readonly lastVisibleSentenceId: string | null;
    readonly activeHoldActionId: string | null;
    readonly cursorVersion?: number;
    readonly activePauseResume?: 'auto' | 'learner';
    readonly autoPauseRemainingMs?: number | null;
  };
}

export type LearnerCheckpoint =
  | LearnerSceneCheckpoint
  | LearnerNativeStepCheckpoint
  | LearnerNativeSentenceCheckpoint;

/** `reason` is Kafuo's lesson-gate code (the meter refusal vocabulary). */
export type LearnerAccessCheckResult =
  | { allowed: true; checkpoint?: LearnerCheckpoint }
  | { allowed: false; reason: string };

/** GTP DG1-WP3 T6: one held activity the TE asks the backend about. */
export interface ActivityReleaseQuery {
  sceneId: string;
  activityId: string;
  activityClass: 'one_slide_check' | 'exercise_solution' | 'slide_try' | 'independent_attempt';
  attemptQuizSceneId?: string;
  /**
   * GTP fix-plan V1.1 B-review Major 1 (contract K5): the in-slide activity whose verified
   * attempt proves this one (`one_slide_check`, `slide_try`, `independent_attempt` only).
   */
  proofActivityId?: string;
}

/** `POST /activity-releases`: `studentRef` is mandatory (no preview path). */
export interface ActivityReleasesRequest {
  tenantId: string;
  learningItemId: string;
  versionId: string;
  studentRef: string;
  activities: ActivityReleaseQuery[];
}

export interface ActivityReleaseEntry {
  sceneId: string;
  activityId: string;
  reason: 'verified_attempt' | 'show_solution';
}

/**
 * GTP DG5 T5 (d-6): the scope of one signed learner-stage call. `studentRef` is mandatory
 * (missing → 400 `invalid_body`, unknown → 404 `student_ref_unknown`).
 */
export interface LearnerStageScope {
  tenantId: string;
  learningItemId: string;
  versionId: string;
  studentRef: string;
  sceneId: string;
}

/** Advance from the exact version and active hold of the signed learner session. */
export interface LearnerNativeAdvanceRequest extends LearnerStageScope {
  stageId: string;
  learnerRef: string;
  expectedVersion: number;
  idempotencyKey: string;
  activeHoldActionId: string | null;
  autoPause?: 'arrive' | 'resume';
}

/** `POST /learner-activity-releases` (C4): the student's "show solution". */
export interface ShowSolutionRequest extends LearnerStageScope {
  /** `"{class}:{scene}"`. */
  activityId: string;
  activityClass: string;
  idempotencyKey: string;
}

export interface ShowSolutionResult {
  sceneId: string;
  activityId: string;
  reason: string;
  releasedAt: string;
}

/**
 * GTP V1.1 P1/P2 (GT-01d, owner matrix d-22/d-27): `POST /learner-activity-pauses`, the
 * server-observed start of a pause-and-try window (`slide_try:{sceneId}`, `pauseSeconds` 1..600).
 */
export interface ActivityPauseRequest extends LearnerStageScope {
  /** `"slide_try:{sceneId}"`. */
  activityId: string;
  /** Integer 1..600, derived server-side from the stored Stage. */
  pauseSeconds: number;
}

export interface ActivityPauseResult {
  sceneId: string;
  activityId: string;
  startedAt: string;
  endsAt: string;
}

/** `POST /learner-activity-outcomes` (C3): one in-slide activity outcome. */
export interface ActivityOutcomeRequest extends LearnerStageScope {
  activityId: string;
  learnerRef?: string;
  outcome: 'answered' | 'timed_out' | 'skipped';
  response?: string;
  submissionKey?: string;
  /** GTP fix-plan V1.1 B4 (K2): a retake's superseded key (only with `submissionKey`). */
  supersedesSubmissionKey?: string;
  attemptId?: string;
}

export interface ActivityOutcomeResult {
  reward?: ActivityReward;
  sceneId: string;
  activityId: string;
  outcome: string;
  status: string | null;
  code: string | null;
  evidenceClass: string;
  explanation: string | null;
  feedback: string | null;
  recorded: boolean;
  attemptId: string | null;
  retryable: boolean;
  /** GT-06 (D2): `recorded` | `pending` | `uncertain` | `failed`; only when sent. */
  recordState?: string;
  /** GT-06 (D3): `client_reported` for a time-out or skip; only when sent. */
  provenance?: string;
  /** GT-13 (D4), challenge fix 5: `false` on a replay (AI feedback is not stored); when sent. */
  feedbackAvailable?: boolean;
  /** GTP fix-plan V1.1 B5 (K4): `feedbackState`; only when sent. */
  feedbackState?: string;
  /**
   * GTP fix-plan V1.1 D3: the TE grader's `recognitionEvidence` (`strategy` | `connection`),
   * forwarded by the backend on its reply; only when sent and known.
   */
  recognitionEvidence?: 'strategy' | 'connection';
  /**
   * GTP fix-plan V1.1 D1: the TE grader's `rationale` (the chosen option's authored
   * rationale after an incorrect choice), forwarded by the backend; only when sent as text.
   */
  rationale?: string;
  /**
   * GTP fix-plan V1.1 K8 (P5): the backend's distractor misconception signal (digest key +
   * confidence only; never a reviewer label or explanation).
   */
  misconceptionSignal?: MisconceptionSignal;
}

export interface BankActivityEvidenceRequest {
  tenantId: string;
  questionId: number;
  rowVersion: number;
}

function parseBindableBankQuestion(
  raw: unknown,
  expected: BankActivityEvidenceRequest,
): BindableBankQuestion | null {
  if (!isRecord(raw)) return null;
  if (raw.questionId !== expected.questionId || raw.rowVersion !== expected.rowVersion) {
    return null;
  }
  const prompt = typeof raw.prompt === 'string' ? raw.prompt.trim() : '';
  const kind = raw.kind;
  const answer = raw.answer;
  if (!prompt || !isRecord(answer) || typeof answer.type !== 'string') return null;
  if (kind === 'true_false') {
    if (answer.type !== 'bool' || typeof answer.value !== 'boolean') return null;
    return {
      questionId: expected.questionId,
      rowVersion: expected.rowVersion,
      prompt,
      kind: 'true_false',
      answer: { type: 'bool', value: answer.value },
    };
  }
  if (kind === 'choice') {
    if (answer.type !== 'choice' || typeof answer.value !== 'string' || !answer.value.trim()) {
      return null;
    }
    if (!Array.isArray(raw.options) || raw.options.length < 2) return null;
    const options: Array<{ letter?: string; label: string; isCorrect?: boolean }> = [];
    for (const entry of raw.options) {
      if (!isRecord(entry) || typeof entry.label !== 'string' || !entry.label.trim()) return null;
      options.push({
        ...(typeof entry.letter === 'string' && entry.letter.trim()
          ? { letter: entry.letter.trim() }
          : {}),
        label: entry.label.trim(),
        ...(typeof entry.isCorrect === 'boolean' ? { isCorrect: entry.isCorrect } : {}),
      });
    }
    return {
      questionId: expected.questionId,
      rowVersion: expected.rowVersion,
      prompt,
      kind: 'choice',
      answer: { type: 'choice', value: answer.value.trim() },
      options,
    };
  }
  return null;
}

/** `POST /learner-stage-quiz-grades` (C5, D-9): a stage quiz graded and recorded. */
export interface LearnerStageQuizGradeRequest extends LearnerStageScope {
  answers: Record<string, unknown>;
  attemptId?: string;
  submissionKey?: string;
  /** GTP fix-plan V1.1 B4 (K2): a retake's superseded key (only with `submissionKey`). */
  supersedesSubmissionKey?: string;
}

export interface LearnerStageQuizGradeResult {
  versionId: string;
  sceneId: string;
  results: Array<{
    questionId: string;
    status: string;
    earned: number;
    possible: number;
    correctAnswer: unknown;
    explanation: string | null;
    /** GT-13 (D4/D5): learner-safe feedback; only when sent (a replay sends `null`). */
    feedback?: string | null;
    /** GT-13 (D4): `false` on a replay (AI feedback is not stored); only when sent. */
    feedbackAvailable?: boolean;
    /** GTP fix-plan V1.1 B5 (K4): `feedback_state`; only when sent. */
    feedbackState?: string;
    /** B5 (K4): no explanation (revision mismatch or no stored revision); only when true. */
    explanationUnavailable?: true;
  }>;
  earned: number;
  possible: number;
  pendingPossible: number;
  recorded: boolean;
  attemptId: string | null;
  submissionKey: string | null;
  retryable: boolean;
  /** GT-06/GT-13 (D2): only when sent. */
  recordState?: string;
}

/** GTP fix-plan V1.1 B3 (K3): `POST /learner-submission-reads`. */
export interface LearnerSubmissionReadRequest extends LearnerStageScope {
  submissionKey: string;
  /** An in-slide activity's attempt; absent: the quiz scene's attempt. */
  activityId?: string;
}

export interface LearnerSubmissionReadResult {
  /** `recorded | pending | grading | uncertain | failed`. */
  recordState: string | null;
  /** History only: never current, no explanation projected. */
  superseded: boolean;
  currentSubmissionKey: string | null;
  /** A recorded quiz attempt's grade body; else `null`. */
  grade: LearnerStageQuizGradeResult | null;
  /** A recorded activity attempt's outcome body; else `null`. */
  outcome: ActivityOutcomeResult | null;
}

export interface GroundingSearchRequest {
  tenantId: string;
  studentRef: string;
  subjectOfferingId: string;
  query: string;
  maxChars: number;
  preferredContentUnitIds?: string[];
}

export interface GroundingUnit {
  contentUnitId: string;
  lessonId: string;
  lessonTitle: string;
  unitTitle: string;
  text: string;
  charLength: number;
  score: number;
}

export interface GroundingSearchResponse {
  units: GroundingUnit[];
  lessonMatch: { lessonId: string; lessonTitle: string; confidence: number } | null;
  truncated: boolean;
}

/**
 * W6 one question source (status doc "W6 contract" item 3):
 * `POST /quiz-questions` and `POST /quiz-grades`. The scope comes from the TE
 * grant only. `studentRef` is sent for a learner grant (the session's pinned
 * approval); without it (admin preview) Kafuo reads the current approved set.
 */
export interface BankQuizScope {
  tenantId: string;
  learningItemId: string;
  versionId: string;
  sceneId: string;
  studentRef?: string;
}

export type BankQuizQuestionType =
  | 'single_choice'
  | 'true_false'
  | 'multiple_answer'
  | 'short_answer';

const BANK_QUIZ_QUESTION_TYPES: ReadonlySet<string> = new Set<BankQuizQuestionType>([
  'single_choice',
  'true_false',
  'multiple_answer',
  'short_answer',
]);

export interface BankQuizAsset {
  url: string;
  alt: string | null;
}

/** The learner-safe projection: never a key, a model answer or a rubric. */
export interface BankQuizQuestion {
  id: string;
  questionType: BankQuizQuestionType;
  text: string;
  choices: { id: string; text: string }[];
  assets: BankQuizAsset[];
  points: number;
}

export type BankQuizQuestionsStatus =
  | 'ready'
  | 'pending_approval'
  | 'not_bank'
  /** TE-side answer (never Kafuo's): a preview/edit of a version Kafuo will not serve. */
  | 'preview_unapproved';

export interface BankQuizQuestionsResult {
  status: BankQuizQuestionsStatus;
  questions: BankQuizQuestion[];
}

/** Answer per `bank:` id: a choice id, a list of choice ids, or the typed text. */
export type BankQuizAnswer = string | string[];

export interface BankQuizGradeResult {
  questionId: string;
  status: string;
  earned: number;
  possible: number;
  correctAnswer: string[] | null;
  explanation: string | null;
}

export interface BankQuizGradesResult {
  results: BankQuizGradeResult[];
  earned: number;
  possible: number;
  pendingPossible: number;
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** GT-06/GT-13: an additive string field, present only when the body sent a string. */
function optionalText<K extends string>(key: K, value: unknown): { [P in K]?: string } {
  return (typeof value === 'string' ? { [key]: value } : {}) as { [P in K]?: string };
}

/** GT-13: an additive boolean field, present only when the body sent a boolean. */
function optionalBoolean<K extends string>(key: K, value: unknown): { [P in K]?: boolean } {
  return (typeof value === 'boolean' ? { [key]: value } : {}) as { [P in K]?: boolean };
}

/** Allowlist projection of one bank question; anything else Kafuo sends is dropped. */
function bankQuizQuestionOf(raw: unknown): BankQuizQuestion | null {
  if (!isRecord(raw)) return null;
  const { id, question_type: questionType, text } = raw;
  if (typeof id !== 'string' || !id.startsWith('bank:')) return null;
  if (typeof questionType !== 'string' || !BANK_QUIZ_QUESTION_TYPES.has(questionType)) return null;
  if (typeof text !== 'string' || text === '') return null;
  const choices: { id: string; text: string }[] = [];
  for (const choice of Array.isArray(raw.choices) ? raw.choices : []) {
    if (isRecord(choice) && typeof choice.id === 'string' && typeof choice.text === 'string') {
      choices.push({ id: choice.id, text: choice.text });
    }
  }
  const assets: BankQuizAsset[] = [];
  for (const asset of Array.isArray(raw.assets) ? raw.assets : []) {
    if (!isRecord(asset)) continue;
    const url = typeof asset.url === 'string' ? asset.url : null;
    if (!url || !/^(https:\/\/|\/)/.test(url)) continue;
    assets.push({ url, alt: typeof asset.alt === 'string' ? asset.alt : null });
  }
  return {
    id,
    questionType: questionType as BankQuizQuestionType,
    text,
    choices,
    assets,
    points: Math.max(0, finiteNumber(raw.points, 1)),
  };
}

function bankQuizBody(scope: BankQuizScope): Record<string, unknown> {
  return {
    tenantId: scope.tenantId,
    learningItemId: scope.learningItemId,
    versionId: scope.versionId,
    sceneId: scope.sceneId,
    ...(scope.studentRef ? { studentRef: scope.studentRef } : {}),
  };
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** Transport-level failure (network, timeout, 5xx): retryable. */
export class KafuoUnreachableError extends Error {
  readonly status: number | null;
  readonly cause?: unknown;

  constructor(message: string, options: { status?: number | null; cause?: unknown } = {}) {
    super(message);
    this.name = 'KafuoUnreachableError';
    this.status = options.status ?? null;
    if (options.cause !== undefined) this.cause = options.cause;
  }
}

/** A definitive refusal from Kafuo (4xx with an error envelope): not retryable unchanged. */
export class KafuoIntegrationError extends Error {
  readonly status: number;
  /** Kafuo's `error.code` when the body carried one (`student_ref_unknown`, …). */
  readonly code: string | null;
  /**
   * GTP remediation I-1 (contract delta D2): the refusal's `error.recordState` when it carries
   * one, e.g. `uncertain` on 409 `teaching_stage_quiz_outcome_uncertain` (the grading outcome
   * is unknown: the same key is retried, never a terminal failure).
   */
  readonly recordState: string | null;
  /**
   * GTP fix-plan V1.1 B4 (K2): the newest key of the retake lineage, on 409
   * `teaching_stage_attempt_already_superseded` (another device already retook the attempt).
   */
  readonly currentSubmissionKey: string | null;

  constructor(
    message: string,
    status: number,
    code: string | null,
    recordState: string | null = null,
    currentSubmissionKey: string | null = null,
  ) {
    super(message);
    this.name = 'KafuoIntegrationError';
    this.status = status;
    this.code = code;
    this.recordState = recordState;
    this.currentSubmissionKey = currentSubmissionKey;
  }
}

export function isKafuoUnreachableError(error: unknown): error is KafuoUnreachableError {
  return (
    error instanceof KafuoUnreachableError ||
    (typeof error === 'object' &&
      error !== null &&
      (error as { name?: unknown }).name === 'KafuoUnreachableError')
  );
}

/**
 * Cross-bundle safe type guard for `KafuoIntegrationError` (V11-05): Next.js route/bundle
 * boundaries can load separate class instances, where `instanceof` returns false.
 */
export function isKafuoIntegrationError(error: unknown): error is KafuoIntegrationError {
  if (error instanceof KafuoIntegrationError) return true;
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { name?: unknown; status?: unknown };
  return candidate.name === 'KafuoIntegrationError' && typeof candidate.status === 'number';
}

/** A client-side configuration gap (no base URL / secret): surfaced as unreachable. */
function notConfigured(): KafuoUnreachableError {
  return new KafuoUnreachableError(
    'Kafuo integration is not configured (KAFUO_INTEGRATION_BASE_URL / TEACHING_ENGINE_WEBHOOK_SECRET)',
  );
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export interface KafuoIntegrationClientOptions {
  baseUrl?: string;
  secret?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  /** Epoch ms clock (tests pin the signed timestamp). */
  now?: () => number;
}

interface RawResponse {
  status: number;
  body: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCheckpointSceneId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 200 && /^[^\s\p{Cc}]+$/u.test(value);
}

function isCheckpointStepId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value !== '' &&
    value === value.trim() &&
    Array.from(value).length <= 200 &&
    !/[\p{Cc}\uFEFF]/u.test(value)
  );
}

export function learnerCheckpointOf(
  value: unknown,
  stageId: string,
  versionId: string,
  kind: LearnerCheckpoint['kind'],
  learnerRef?: string,
): LearnerCheckpoint | null {
  if (
    !isRecord(value) ||
    value.kind !== kind ||
    value.stageId !== stageId ||
    value.versionId !== versionId ||
    !isCheckpointSceneId(value.currentSceneId) ||
    !Array.isArray(value.previousSceneIds) ||
    value.previousSceneIds.length > 512
  ) {
    return null;
  }
  const seen = new Set([value.currentSceneId]);
  const previousSceneIds: string[] = [];
  for (const sceneId of value.previousSceneIds) {
    if (!isCheckpointSceneId(sceneId) || seen.has(sceneId)) return null;
    seen.add(sceneId);
    previousSceneIds.push(sceneId);
  }
  const scene = {
    stageId,
    versionId,
    currentSceneId: value.currentSceneId,
    previousSceneIds,
  };
  if (kind === 'scene-v1') {
    const proof = value.quizAttemptProof;
    if (
      !learnerRef ||
      !isRecord(proof) ||
      proof.learnerRef !== learnerRef ||
      !Array.isArray(proof.sceneIds) ||
      proof.sceneIds.length === 0 ||
      proof.sceneIds.length > previousSceneIds.length ||
      !proof.sceneIds.every(isCheckpointSceneId)
    ) {
      return { kind, ...scene };
    }
    const provided = proof.sceneIds;
    const supplied = new Set(provided);
    const sceneIds = previousSceneIds.filter((id) => supplied.has(id));
    if (
      sceneIds.length !== provided.length ||
      sceneIds.some((id, index) => id !== provided[index])
    ) {
      return { kind, ...scene };
    }
    return { kind, ...scene, quizAttemptProof: { learnerRef, sceneIds } };
  }
  const native = value.nativeEpisode;
  if (
    !isRecord(native) ||
    !isCheckpointStepId(native.episodeId) ||
    typeof native.stageRevision !== 'number' ||
    !Number.isSafeInteger(native.stageRevision) ||
    native.stageRevision < 0 ||
    typeof native.programDigest !== 'string' ||
    !/^[0-9a-f]{64}$/.test(native.programDigest) ||
    (native.lastVisibleStepId !== null && !isCheckpointStepId(native.lastVisibleStepId))
  )
    return null;
  const nativeEpisode = {
    episodeId: native.episodeId,
    stageRevision: native.stageRevision,
    programDigest: native.programDigest,
    lastVisibleStepId: native.lastVisibleStepId,
  };
  if (kind === 'native-step-v1') return { kind, ...scene, nativeEpisode };
  const {
    lastVisibleSentenceId,
    activeHoldActionId,
    cursorVersion,
    activePauseResume,
    autoPauseRemainingMs,
  } = native;
  if (
    (lastVisibleSentenceId !== null && !isCheckpointStepId(lastVisibleSentenceId)) ||
    (activeHoldActionId !== null && !isCheckpointStepId(activeHoldActionId)) ||
    (nativeEpisode.lastVisibleStepId === null) !== (lastVisibleSentenceId === null) ||
    (cursorVersion !== undefined &&
      (typeof cursorVersion !== 'number' ||
        !Number.isSafeInteger(cursorVersion) ||
        cursorVersion < 0)) ||
    (activePauseResume !== undefined &&
      (activeHoldActionId === null ||
        (activePauseResume !== 'auto' && activePauseResume !== 'learner'))) ||
    (autoPauseRemainingMs !== undefined &&
      autoPauseRemainingMs !== null &&
      (activePauseResume !== 'auto' ||
        typeof autoPauseRemainingMs !== 'number' ||
        !Number.isSafeInteger(autoPauseRemainingMs) ||
        autoPauseRemainingMs < 0 ||
        autoPauseRemainingMs > MAX_PAUSE_MS))
  )
    return null;
  return {
    kind,
    ...scene,
    nativeEpisode: {
      ...nativeEpisode,
      lastVisibleSentenceId,
      activeHoldActionId,
      ...(cursorVersion !== undefined && { cursorVersion }),
      ...(activePauseResume !== undefined && { activePauseResume }),
      ...(activePauseResume === 'auto' && { autoPauseRemainingMs: autoPauseRemainingMs ?? null }),
    },
  };
}

function errorCodeOf(body: unknown): string | null {
  if (!isRecord(body)) return null;
  const error = body.error;
  return isRecord(error) && typeof error.code === 'string' ? error.code : null;
}

/** I-1: a learner-stage refusal's `error.recordState` (signed routes are camelCase). */
function errorRecordStateOf(body: unknown): string | null {
  if (!isRecord(body)) return null;
  const error = body.error;
  return isRecord(error) && typeof error.recordState === 'string' ? error.recordState : null;
}

/** B4 (K2): a lineage refusal's `error.currentSubmissionKey` (signed routes are camelCase). */
function errorCurrentSubmissionKeyOf(body: unknown): string | null {
  if (!isRecord(body)) return null;
  const error = body.error;
  return isRecord(error) && typeof error.currentSubmissionKey === 'string'
    ? error.currentSubmissionKey
    : null;
}

/**
 * The `learner-activity-outcomes` 200 body (camelCase) as {@link ActivityOutcomeResult};
 * `null` when it is not one. Shared by the outcome post and the B3 read (K3).
 */
function activityOutcomeOf(
  body: unknown,
  fallback: { sceneId: string; outcome?: string },
): ActivityOutcomeResult | null {
  if (!isRecord(body) || typeof body.activityId !== 'string') return null;
  const text = (value: unknown) => (typeof value === 'string' ? value : null);
  return {
    sceneId: typeof body.sceneId === 'string' ? body.sceneId : fallback.sceneId,
    activityId: body.activityId,
    outcome: typeof body.outcome === 'string' ? body.outcome : (fallback.outcome ?? 'answered'),
    status: text(body.status),
    code: text(body.code),
    evidenceClass: typeof body.evidenceClass === 'string' ? body.evidenceClass : 'formative',
    explanation: text(body.explanation),
    feedback: text(body.feedback),
    ...activityReward(body.reward, body.recorded, body.status),
    recorded: body.recorded === true,
    attemptId: text(body.attemptId),
    retryable: body.retryable === true,
    // GT-06 (D2/D3): additive; absent stays absent.
    ...optionalText('recordState', body.recordState ?? body.record_state),
    ...optionalText('provenance', body.provenance),
    // GT-13 (D4), challenge fix 5: additive; absent stays absent.
    ...optionalBoolean('feedbackAvailable', body.feedbackAvailable ?? body.feedback_available),
    // GTP fix-plan V1.1 B5 (K4): additive; absent stays absent (the browser maps it).
    ...optionalText('feedbackState', body.feedbackState ?? body.feedback_state),
    // GTP fix-plan V1.1 D3: additive; a known tag only, absent stays absent.
    ...recognitionEvidenceField(body.recognitionEvidence ?? body.recognition_evidence),
    // GTP fix-plan V1.1 D1: additive; text only, absent stays absent.
    ...optionalText('rationale', body.rationale),
    // GTP fix-plan V1.1 K8 (P5): additive; sanitized digest key + confidence only.
    ...misconceptionSignalField(body.misconceptionSignal ?? body.misconception_signal),
  };
}

function misconceptionSignalField(value: unknown): {
  misconceptionSignal?: MisconceptionSignal;
} {
  const signal = parseMisconceptionSignal(value);
  return signal ? { misconceptionSignal: signal } : {};
}

function recognitionEvidenceField(value: unknown): {
  recognitionEvidence?: 'strategy' | 'connection';
} {
  return value === 'strategy' || value === 'connection' ? { recognitionEvidence: value } : {};
}

/**
 * The `learner-stage-quiz-grades` 200 body (snake_case `quiz_grade_body`) as
 * {@link LearnerStageQuizGradeResult}; `null` when it is not one. Shared by the grade post and
 * the B3 read (K3).
 */
function quizGradeOf(
  body: unknown,
  fallback: { versionId: string; sceneId: string },
): LearnerStageQuizGradeResult | null {
  if (!isRecord(body) || !Array.isArray(body.results)) return null;
  const text = (value: unknown) => (typeof value === 'string' ? value : null);
  const results: LearnerStageQuizGradeResult['results'] = [];
  for (const raw of body.results) {
    if (!isRecord(raw) || typeof raw.question_id !== 'string' || typeof raw.status !== 'string')
      continue;
    results.push({
      questionId: raw.question_id,
      status: raw.status,
      earned: finiteNumber(raw.earned, 0),
      possible: finiteNumber(raw.possible, 0),
      correctAnswer: raw.correct_answer ?? null,
      explanation: text(raw.explanation),
      // GT-13 (D4/D5): additive; absent stays absent.
      ...('feedback' in raw ? { feedback: text(raw.feedback) } : {}),
      ...optionalBoolean('feedbackAvailable', raw.feedbackAvailable ?? raw.feedback_available),
      // GTP fix-plan V1.1 B5 (K4): additive; absent stays absent.
      ...optionalText('feedbackState', raw.feedbackState ?? raw.feedback_state),
      ...((raw.explanationUnavailable ?? raw.explanation_unavailable) === true
        ? { explanationUnavailable: true as const }
        : {}),
    });
  }
  return {
    versionId: text(body.teaching_package_version_id) ?? fallback.versionId,
    sceneId: text(body.scene_id) ?? fallback.sceneId,
    results,
    earned: finiteNumber(body.earned, 0),
    possible: finiteNumber(body.possible, 0),
    pendingPossible: finiteNumber(body.pending_possible, 0),
    recorded: body.recorded === true,
    attemptId: text(body.attempt_id),
    submissionKey: text(body.submission_key),
    retryable: body.retryable === true,
    ...optionalText('recordState', body.record_state ?? body.recordState),
  };
}

export class KafuoIntegrationClient {
  private readonly options: KafuoIntegrationClientOptions;

  constructor(options: KafuoIntegrationClientOptions = {}) {
    this.options = options;
  }

  private baseUrl(): string {
    return (this.options.baseUrl ?? kafuoIntegrationBaseUrl()).replace(/\/+$/, '');
  }

  private secret(): string {
    return this.options.secret ?? integrationSecret();
  }

  /**
   * One signed POST. Throws `KafuoUnreachableError` on any transport failure
   * or 5xx; returns the status and parsed body (or `null`) otherwise, so each
   * call maps its own 2xx/4xx vocabulary.
   */
  private async post(
    path: string,
    body: unknown,
    options: { minTimeoutMs?: number } = {},
  ): Promise<RawResponse> {
    const base = this.baseUrl();
    const secret = this.secret();
    if (!base || !secret) throw notConfigured();
    const rawBody = JSON.stringify(body);
    const nowMs = (this.options.now ?? Date.now)();
    const timestamp = String(Math.floor(nowMs / 1000));
    const signature = signWebhookDelivery(secret, timestamp, rawBody);
    const fetchImpl = this.options.fetchImpl ?? fetch;
    const timeoutMs = Math.max(
      this.options.timeoutMs ?? kafuoIntegrationTimeoutMs(),
      options.minTimeoutMs ?? 0,
    );

    let response: Response;
    try {
      response = await fetchImpl(`${base}${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          [WEBHOOK_EVENT_HEADERS.timestamp]: timestamp,
          [WEBHOOK_EVENT_HEADERS.signature]: signature,
        },
        body: rawBody,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const name = error instanceof Error ? error.name : 'Error';
      throw new KafuoUnreachableError(`Kafuo ${path} unreachable (${name})`, { cause: error });
    }
    if (response.status >= 500) {
      throw new KafuoUnreachableError(`Kafuo ${path} answered HTTP ${response.status}`, {
        status: response.status,
      });
    }
    let parsed: unknown = null;
    if (response.status !== 204) {
      const text = await response.text();
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = null;
        }
      }
    }
    return { status: response.status, body: parsed };
  }

  /**
   * `POST /meters/reserve` (contracts §2.2). An explicit `reservationId: null`
   * on an allowed answer is the ungated case (ET-04); a missing key or any
   * other non-string, non-number id is `malformed_response`.
   */
  async reserve(request: MeterReserveRequest): Promise<MeterReserveDecision> {
    const { status, body } = await this.post('/meters/reserve', request);
    if (status === 200 && isRecord(body) && typeof body.allowed === 'boolean') {
      if (body.allowed) {
        const reservationId = body.reservationId;
        if (
          reservationId !== null &&
          typeof reservationId !== 'string' &&
          typeof reservationId !== 'number'
        ) {
          throw new KafuoIntegrationError(
            'Kafuo reserve answered allowed without a reservationId',
            status,
            'malformed_response',
          );
        }
        const rawStatus = body.status;
        return {
          allowed: true,
          reservationId: reservationId === null ? null : String(reservationId),
          replay: body.replay === true,
          status:
            isRecord(rawStatus) &&
            typeof rawStatus.limit === 'number' &&
            typeof rawStatus.used === 'number' &&
            typeof rawStatus.remaining === 'number' &&
            typeof rawStatus.resetAt === 'string'
              ? {
                  limit: rawStatus.limit,
                  used: rawStatus.used,
                  remaining: rawStatus.remaining,
                  resetAt: rawStatus.resetAt,
                }
              : null,
        };
      }
      const reason = body.reason;
      return {
        allowed: false,
        reason:
          typeof reason === 'string' && METER_REFUSAL_REASONS.has(reason)
            ? (reason as MeterRefusalReason)
            : 'temporarily_unavailable',
        window: typeof body.window === 'string' ? body.window : null,
        resetAt: typeof body.resetAt === 'string' ? body.resetAt : null,
        replay: body.replay === true,
      };
    }
    throw new KafuoIntegrationError(
      `Kafuo reserve refused with HTTP ${status}`,
      status,
      errorCodeOf(body),
    );
  }

  /**
   * `POST /meters/finalize` (contracts §2.3). `204` (including an identical
   * repeat) → `delivered`; `409 finalize_conflict` → `conflict`; `404` →
   * `not_found`. Any other 4xx is a contract failure and throws.
   */
  async finalize(request: MeterFinalizeRequest): Promise<MeterFinalizeResult> {
    const { status, body } = await this.post('/meters/finalize', request);
    if (status === 204 || status === 200) return { status: 'delivered' };
    if (status === 409) return { status: 'conflict' };
    if (status === 404) return { status: 'not_found' };
    throw new KafuoIntegrationError(
      `Kafuo finalize refused with HTTP ${status}`,
      status,
      errorCodeOf(body),
    );
  }

  /**
   * `POST /learner-access/check` (contracts §2.4). `200 {allowed, reason}` is the
   * answer; a refusal without a usable reason reads as `temporarily_unavailable`
   * (the caller fails closed, retryable). `404 student_ref_unknown` and any other
   * 4xx throw `KafuoIntegrationError`; a 5xx or a transport failure throws
   * `KafuoUnreachableError`.
   */
  async checkLearnerAccess(request: LearnerAccessCheckRequest): Promise<LearnerAccessCheckResult> {
    const versionId = typeof request.versionId === 'string' ? request.versionId : undefined;
    const checkpoint = request.checkpoint;
    const payload = {
      tenantId: request.tenantId,
      studentRef: request.studentRef,
      learningItemId: request.learningItemId,
      learningItemType: request.learningItemType,
      ...(versionId ? { versionId } : {}),
      ...(checkpoint
        ? {
            checkpoint: {
              kind: checkpoint.kind,
              stageId: checkpoint.stageId,
              learnerRef: checkpoint.learnerRef,
            },
          }
        : {}),
    };
    const { status, body } = await this.post('/learner-access/check', payload);
    if (status === 200 && isRecord(body) && typeof body.allowed === 'boolean') {
      if (body.allowed) {
        const verified =
          versionId && checkpoint
            ? learnerCheckpointOf(
                body.checkpoint,
                checkpoint.stageId,
                versionId,
                checkpoint.kind,
                checkpoint.learnerRef,
              )
            : null;
        return verified ? { allowed: true, checkpoint: verified } : { allowed: true };
      }
      const reason = body.reason;
      return {
        allowed: false,
        reason: typeof reason === 'string' && reason !== '' ? reason : 'temporarily_unavailable',
      };
    }
    throw new KafuoIntegrationError(
      `Kafuo learner access check refused with HTTP ${status}`,
      status,
      errorCodeOf(body),
    );
  }

  async advanceLearnerNativeEpisode(
    request: LearnerNativeAdvanceRequest,
  ): Promise<LearnerNativeSentenceCheckpoint> {
    const { status, body } = await this.post('/learner-native-advance', request);
    if (status === 200 && isRecord(body)) {
      const checkpoint = learnerCheckpointOf(
        body.checkpoint,
        request.stageId,
        request.versionId,
        'native-step-v2',
      );
      if (checkpoint?.kind === 'native-step-v2' && checkpoint.currentSceneId === request.sceneId) {
        const position = checkpoint.nativeEpisode;
        const waiting =
          request.autoPause !== undefined &&
          position.cursorVersion === request.expectedVersion &&
          position.activeHoldActionId === request.activeHoldActionId &&
          position.activePauseResume === 'auto' &&
          position.autoPauseRemainingMs != null;
        const advanced =
          request.autoPause !== 'arrive' &&
          position.cursorVersion !== undefined &&
          position.cursorVersion > request.expectedVersion &&
          (position.lastVisibleSentenceId !== null || position.activePauseResume !== undefined);
        if (waiting || advanced) return checkpoint;
      }
    }
    throw new KafuoIntegrationError(
      `Kafuo learner native advance failed with HTTP ${status}`,
      status,
      errorCodeOf(body),
    );
  }

  /**
   * `POST /quiz-questions` (W6 contract item 3): a bank quiz Scene's approved
   * questions, keys stripped. An unknown `status` reads as `not_bank` (the
   * Scene's own questions are shown). Any 4xx throws `KafuoIntegrationError`.
   */
  async quizQuestions(scope: BankQuizScope): Promise<BankQuizQuestionsResult> {
    const { status, body } = await this.post('/quiz-questions', bankQuizBody(scope));
    if (status === 200 && isRecord(body) && typeof body.status === 'string') {
      const answer: BankQuizQuestionsStatus =
        body.status === 'ready' || body.status === 'pending_approval' ? body.status : 'not_bank';
      const questions =
        answer === 'ready' && Array.isArray(body.questions)
          ? body.questions
              .map(bankQuizQuestionOf)
              .filter((question): question is BankQuizQuestion => question !== null)
          : [];
      return { status: answer, questions };
    }
    throw new KafuoIntegrationError(
      `Kafuo quiz questions refused with HTTP ${status}`,
      status,
      errorCodeOf(body),
    );
  }

  /**
   * `POST /quiz-grades` (W6 contract items 2–3): Kafuo grades `bank:` answers.
   * `503 teaching_answer_grading_unavailable` surfaces as `KafuoUnreachableError`
   * (every 5xx does); any 4xx throws `KafuoIntegrationError`.
   */
  async quizGrades(
    scope: BankQuizScope,
    answers: Record<string, BankQuizAnswer>,
  ): Promise<BankQuizGradesResult> {
    const { status, body } = await this.post('/quiz-grades', { ...bankQuizBody(scope), answers });
    if (status === 200 && isRecord(body) && Array.isArray(body.results)) {
      const results: BankQuizGradeResult[] = [];
      for (const raw of body.results) {
        if (!isRecord(raw) || typeof raw.question_id !== 'string' || typeof raw.status !== 'string')
          continue;
        const correct = raw.correct_answer;
        results.push({
          questionId: raw.question_id,
          status: raw.status,
          earned: finiteNumber(raw.earned, 0),
          possible: finiteNumber(raw.possible, 0),
          correctAnswer: Array.isArray(correct)
            ? correct.filter((value): value is string => typeof value === 'string')
            : null,
          explanation: typeof raw.explanation === 'string' ? raw.explanation : null,
        });
      }
      return {
        results,
        earned: finiteNumber(body.earned, 0),
        possible: finiteNumber(body.possible, 0),
        pendingPossible: finiteNumber(body.pending_possible, 0),
      };
    }
    throw new KafuoIntegrationError(
      `Kafuo quiz grades refused with HTTP ${status}`,
      status,
      errorCodeOf(body),
    );
  }

  /**
   * GTP DG1-WP3 T6: `POST /activity-releases`. Which held activities of these scenes the
   * backend has released for the student's session. The backend alone writes a release
   * (a recorded WP1 attempt, or the student's DEC-04 a "show solution"). Any non-200
   * throws; the caller treats every failure as held (fail closed).
   */
  async activityReleases(request: ActivityReleasesRequest): Promise<ActivityReleaseEntry[]> {
    const { status, body } = await this.post('/activity-releases', request);
    if (status === 200 && isRecord(body) && Array.isArray(body.released)) {
      const out: ActivityReleaseEntry[] = [];
      for (const raw of body.released) {
        if (
          isRecord(raw) &&
          typeof raw.sceneId === 'string' &&
          typeof raw.activityId === 'string' &&
          (raw.reason === 'verified_attempt' || raw.reason === 'show_solution')
        ) {
          out.push({ sceneId: raw.sceneId, activityId: raw.activityId, reason: raw.reason });
        }
      }
      return out;
    }
    throw new KafuoIntegrationError(
      `Kafuo activity releases refused with HTTP ${status}`,
      status,
      errorCodeOf(body),
    );
  }

  /**
   * GTP DG5 T5 (C4): `POST /learner-activity-releases`, the student's "show solution" for a
   * held activity. Any non-200 throws (a 4xx `KafuoIntegrationError` carrying the
   * backend's `error.code`, a 5xx `KafuoUnreachableError`).
   */
  async showSolution(request: ShowSolutionRequest): Promise<ShowSolutionResult> {
    const { status, body } = await this.post('/learner-activity-releases', request);
    if (
      status === 200 &&
      isRecord(body) &&
      typeof body.sceneId === 'string' &&
      typeof body.activityId === 'string'
    ) {
      return {
        sceneId: body.sceneId,
        activityId: body.activityId,
        reason: typeof body.reason === 'string' ? body.reason : 'show_solution',
        releasedAt: typeof body.releasedAt === 'string' ? body.releasedAt : '',
      };
    }
    throw new KafuoIntegrationError(
      `Kafuo learner activity release refused with HTTP ${status}`,
      status,
      errorCodeOf(body),
    );
  }

  /**
   * GTP V1.1 P1/P2 (GT-01d): `POST /learner-activity-pauses`, the server-observed start of a
   * pause-and-try window. First write wins on the backend; any non-200 throws.
   */
  async recordActivityPause(request: ActivityPauseRequest): Promise<ActivityPauseResult> {
    const { status, body } = await this.post('/learner-activity-pauses', request);
    if (
      status === 200 &&
      isRecord(body) &&
      typeof body.sceneId === 'string' &&
      typeof body.activityId === 'string' &&
      typeof body.startedAt === 'string' &&
      typeof body.endsAt === 'string'
    ) {
      return {
        sceneId: body.sceneId,
        activityId: body.activityId,
        startedAt: body.startedAt,
        endsAt: body.endsAt,
      };
    }
    throw new KafuoIntegrationError(
      `Kafuo learner activity pause refused with HTTP ${status}`,
      status,
      errorCodeOf(body),
    );
  }

  async lessonRewards(scope: LearnerStageScope) {
    const { status, body } = await this.post('/learner-lesson-rewards', scope);
    const receipt = lessonReward(body);
    if (status === 200 && receipt) return receipt;
    throw new KafuoIntegrationError('Lesson reward unavailable', status, errorCodeOf(body));
  }

  /** GTP DG5 T5 (C3): `POST /learner-activity-outcomes`. Any non-200 throws. */
  async recordActivityOutcome(request: ActivityOutcomeRequest): Promise<ActivityOutcomeResult> {
    const { status, body } = await this.post('/learner-activity-outcomes', request);
    const parsed = activityOutcomeOf(body, request);
    if (status === 200 && parsed) return parsed;
    throw new KafuoIntegrationError(
      `Kafuo learner activity outcome refused with HTTP ${status}`,
      status,
      errorCodeOf(body),
      errorRecordStateOf(body),
      errorCurrentSubmissionKeyOf(body),
    );
  }

  /**
   * GTP DG5 T5 (C5, D-9): `POST /learner-stage-quiz-grades`. The 200 body is snake_case
   * (`quiz_grade_body`); read here into camelCase. Any non-200 throws.
   */
  async gradeLearnerStageQuiz(
    request: LearnerStageQuizGradeRequest,
  ): Promise<LearnerStageQuizGradeResult> {
    const { status, body } = await this.post('/learner-stage-quiz-grades', request, {
      minTimeoutMs: LEARNER_STAGE_QUIZ_GRADE_MIN_TIMEOUT_MS,
    });
    const parsed = quizGradeOf(body, request);
    if (status === 200 && parsed) return parsed;
    throw new KafuoIntegrationError(
      `Kafuo learner stage quiz grades refused with HTTP ${status}`,
      status,
      errorCodeOf(body),
      errorRecordStateOf(body),
      errorCurrentSubmissionKeyOf(body),
    );
  }

  /**
   * GTP fix-plan V1.1 B3 (K3): `POST /learner-submission-reads`, the student's own submission
   * read back by key in its session (stores nothing). `grade` / `outcome` are read by the
   * same parsers as the posts. Any non-200 throws (404 `teaching_stage_submission_unknown`).
   */
  async readLearnerSubmission(
    request: LearnerSubmissionReadRequest,
  ): Promise<LearnerSubmissionReadResult> {
    const { status, body } = await this.post('/learner-submission-reads', request);
    if (status === 200 && isRecord(body)) {
      return {
        recordState: typeof body.recordState === 'string' ? body.recordState : null,
        superseded: body.superseded === true,
        currentSubmissionKey:
          typeof body.currentSubmissionKey === 'string' ? body.currentSubmissionKey : null,
        grade: quizGradeOf(body.grade, request),
        outcome: activityOutcomeOf(body.outcome, request),
      };
    }
    throw new KafuoIntegrationError(
      `Kafuo learner submission read refused with HTTP ${status}`,
      status,
      errorCodeOf(body),
      errorRecordStateOf(body),
    );
  }

  /**
   * GTP Fix Plan V1.1 P5 (K8 / GT-05c): `POST /bank-activity-evidence` — service-only read of
   * trusted pinned bank evidence for `(tenantId, questionId, rowVersion)`. Fails closed (`null`)
   * when absent, stale, unapproved, malformed, or unreachable.
   */
  async bankActivityEvidence(
    request: BankActivityEvidenceRequest,
  ): Promise<BindableBankQuestion | null> {
    try {
      const { status, body } = await this.post('/bank-activity-evidence', {
        tenantId: request.tenantId,
        questionId: request.questionId,
        rowVersion: request.rowVersion,
      });
      if (status !== 200 || !isRecord(body)) return null;
      return parseBindableBankQuestion(body.item, request);
    } catch {
      return null;
    }
  }

  /** `POST /grounding/search` (contracts §2.1). */
  async groundingSearch(request: GroundingSearchRequest): Promise<GroundingSearchResponse> {
    const { status, body } = await this.post('/grounding/search', request);
    if (status === 200 && isRecord(body) && Array.isArray(body.units)) {
      const units: GroundingUnit[] = [];
      for (const unit of body.units) {
        if (
          !isRecord(unit) ||
          typeof unit.contentUnitId !== 'string' ||
          typeof unit.text !== 'string'
        ) {
          continue;
        }
        units.push({
          contentUnitId: unit.contentUnitId,
          lessonId: typeof unit.lessonId === 'string' ? unit.lessonId : '',
          lessonTitle: typeof unit.lessonTitle === 'string' ? unit.lessonTitle : '',
          unitTitle: typeof unit.unitTitle === 'string' ? unit.unitTitle : '',
          text: unit.text,
          charLength: typeof unit.charLength === 'number' ? unit.charLength : unit.text.length,
          score: typeof unit.score === 'number' ? unit.score : 0,
        });
      }
      const match = body.lessonMatch;
      return {
        units,
        lessonMatch:
          isRecord(match) &&
          typeof match.lessonId === 'string' &&
          typeof match.lessonTitle === 'string' &&
          typeof match.confidence === 'number'
            ? {
                lessonId: match.lessonId,
                lessonTitle: match.lessonTitle,
                confidence: match.confidence,
              }
            : null,
        truncated: body.truncated === true,
      };
    }
    throw new KafuoIntegrationError(
      `Kafuo grounding search refused with HTTP ${status}`,
      status,
      errorCodeOf(body),
    );
  }
}

const CLIENT_KEY = Symbol.for('openmaic.tutor.kafuo-integration-client');

/** The process-wide client (env-configured); tests construct their own. */
export function getKafuoIntegrationClient(): KafuoIntegrationClient {
  const registry = globalThis as Record<symbol, KafuoIntegrationClient | undefined>;
  return (registry[CLIENT_KEY] ??= new KafuoIntegrationClient());
}
