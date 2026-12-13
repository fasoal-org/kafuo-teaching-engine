import { activityReward, lessonReward, type ActivityReward } from '@/lib/interaction/lesson-reward';
/**
 * GTP DG1-WP3 T6 (D8): the client half of the attempt hold, for a player that declares
 * `attempt_release_v1`.
 *
 * The hold itself is structural: a held scene arrives without its protected actions and
 * elements (`attempt-release.ts` on the server), so `PlaybackEngine` stops at the boundary
 * with its ordinary end of scene, and seek, replay, deep navigation, reload and Pi return
 * cannot cross it -- there is nothing beyond it to reach. After the backend records a release
 * (a verified attempt, or the student's "show solution" through the backend student route),
 * the player re-reads the gated per-scene read and swaps the released scene in.
 *
 * GTP DG5 T5 (d-6, D-8): the TE web player is the first capable client. A grant session's
 * document reads declare `TE_WEB_DOCUMENT_CAPABILITIES` (no `attempt_release_v1`: GTP final
 * review fix 1); the per-scene re-read of a held scene declares
 * `TE_WEB_LEARNER_CAPABILITIES`, and so do "show solution", activity outcomes
 * and stage quiz grades go through the TE's learner-stage routes, which forward them signed
 * to the backend under the student's own scope (`use-attempt-release.ts`,
 * `held-scene-panel.tsx`). The structural hold still needs no client code.
 */
import { isTypedQuestionType } from '@/lib/delivery/interactive-compatibility';
import { parseMisconceptionSignal, type MisconceptionSignal } from '@/lib/interaction/adaptation';
import { recognitionEvidenceValue, type RecognitionEvidence } from '@/lib/interaction/feedback';
import type { Scene } from '@/lib/types/stage';

export const ATTEMPT_RELEASE_CAPABILITY = 'attempt_release_v1';
export const CLIENT_CAPABILITIES_HEADER = 'x-kafuo-client-capabilities';

/**
 * GTP DG5 T5 (D-8): what the TE web learner declares on a grant session's document reads
 * and on its learner-stage requests. Mobile builds declare their own (none today).
 * GTP fix-plan V1.1 D1-delivery: `activity_conditional_v1` (the engine skips an authored
 * recheck unless the decision asks for it) and `mark_until_v1` (E1: the engine ends an
 * `until` mark when its named action starts, `endLectureMarksAt`).
 * GTP fix-plan V1.1 F7-followup (owner ruling: scope on the server): `reveal_v1` and
 * `annotate_v1` (the player renders both through the lecture-marks store). The persistence
 * route honours them only under a g5.v16 grant and drops them for any other or unresolved
 * Teaching Model (`learnerDeliveryCapabilities`), so pinned g5.v1–g5.v15 reads are unchanged.
 * Vertical expandable whiteboard (plan §4.10): `lecture_board_v1`, the player can play a
 * lecture board. It states what this client can do and authorizes nothing: the server keeps
 * the board only for a staff preview grant on a g5.v16 package, and drops the token like the
 * two above for every other version.
 */
export const TE_WEB_LEARNER_CAPABILITIES =
  'attempt_release_v1,activity_v1,pause_v1,typed_answer_v1,activity_conditional_v1,mark_until_v1,reveal_v1,annotate_v1,lecture_board_v1';

/**
 * GTP final review fix 1: what a grant session's DOCUMENT reads declare. No
 * `attempt_release_v1`: on a Stage with no new content (every pinned g5.v1–g5.v15 package
 * and every existing one) the read is exactly today's (no hold, no release read, no new
 * failure mode); the projection is the identity there, as those documents carry no pause,
 * activity or typed question. On a new-content Stage the server enforces the hold anyway
 * and marks each held scene (`attemptBoundary`); only then does the player re-read that one
 * scene with {@link TE_WEB_LEARNER_CAPABILITIES} (`use-attempt-release.ts`).
 * D1-delivery: plus `activity_conditional_v1` and `mark_until_v1` (as above).
 * F7-followup: plus `reveal_v1` and `annotate_v1`, honoured by the server only under a
 * g5.v16 grant (as above).
 * Expandable whiteboard: plus `lecture_board_v1` (as above).
 */
export const TE_WEB_DOCUMENT_CAPABILITIES =
  'activity_v1,pause_v1,typed_answer_v1,activity_conditional_v1,mark_until_v1,reveal_v1,annotate_v1,lecture_board_v1';

export interface HeldMarker {
  state: 'held';
  activityId: string;
  activityClass: string;
  itemsCard: string | null;
  releaseEvents: string[];
  /**
   * GTP fix-plan V1.1 A4: offer "show solution" only after the scene's pause ends
   * (B-review minor 5: or, with no pause kept, after the scene's narration ends).
   */
  showSolutionAfterPause?: boolean;
}

/**
 * GTP fix-plan V1.1 A4: whether the held panel offers "show solution" now: only where the
 * marker lists the event, and for a non-Math pause-and-try only once its pause has ended.
 * Offering it never releases anything by itself: the backend records the release.
 */
export function canOfferShowSolution(held: HeldMarker, pauseEnded: boolean): boolean {
  if (!held.releaseEvents.includes('show_solution')) return false;
  return held.showSolutionAfterPause === true ? pauseEnded : true;
}

/**
 * GTP fix-plan V1.1 B-review minor 5: the scenes of a Stage whose authored pause (or try cue
 * narration) has ended, kept in the tab's session storage so a reload resume past the pause
 * still offers "show solution". UX only: the backend decides every release.
 */
const PAUSE_ENDED_PREFIX = 'kafuo.pauseEnded.v1:';

function sessionStore(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.sessionStorage ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

export function loadPauseEndedScenes(
  stageId: string,
  store: Storage | null = sessionStore(),
): Set<string> {
  if (!store || !stageId) return new Set();
  try {
    const raw = JSON.parse(store.getItem(`${PAUSE_ENDED_PREFIX}${stageId}`) ?? '[]') as unknown;
    return new Set(
      Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string') : [],
    );
  } catch {
    return new Set();
  }
}

export function rememberPauseEndedScene(
  stageId: string,
  sceneId: string,
  store: Storage | null = sessionStore(),
): void {
  if (!store || !stageId) return;
  try {
    const scenes = loadPauseEndedScenes(stageId, store);
    if (scenes.has(sceneId)) return;
    scenes.add(sceneId);
    store.setItem(`${PAUSE_ENDED_PREFIX}${stageId}`, JSON.stringify([...scenes].slice(-200)));
  } catch {
    // Blocked storage: the gate re-opens when the pause ends again.
  }
}

export function heldMarkerOf(scene: unknown): HeldMarker | null {
  const marker = (scene as { attemptBoundary?: unknown } | null)?.attemptBoundary as
    | Partial<HeldMarker>
    | undefined;
  return marker && marker.state === 'held' && typeof marker.activityId === 'string'
    ? (marker as HeldMarker)
    : null;
}

/**
 * The gated per-scene read. `null` while the scene is still held (or on any failure: the
 * player keeps the held scene and never shows a solution it was not given).
 */
export async function fetchReleasedScene(
  stageId: string,
  sceneId: string,
  fetchImpl: typeof fetch = fetch,
  /** GTP DG5 T5: the TE web learner passes its whole declaration (D-8). */
  capabilities: string = ATTEMPT_RELEASE_CAPABILITY,
  /**
   * The read was refused because access has ended: the server answered 401, 403 or 404.
   * Told before `null` is returned; the result is the same as for any other failure.
   */
  onRefused?: () => void,
): Promise<Scene | null> {
  try {
    const response = await fetchImpl(
      `/api/persistence/documents/${encodeURIComponent(stageId)}/scenes/${encodeURIComponent(sceneId)}`,
      {
        headers: { [CLIENT_CAPABILITIES_HEADER]: capabilities },
        cache: 'no-store',
        credentials: 'include',
      },
    );
    if (!response.ok) {
      if (response.status === 401 || response.status === 403 || response.status === 404) {
        onRefused?.();
      }
      return null;
    }
    const scene = (await response.json()) as Scene;
    return heldMarkerOf(scene) ? null : scene;
  } catch {
    return null;
  }
}

/** GTP DG5 T5: one learner-stage POST (same origin, grant cookie, capability header). */
async function postLearnerStage(
  path: string,
  body: Record<string, unknown>,
  fetchImpl: typeof fetch,
): Promise<{ ok: boolean; status: number; body: unknown }> {
  try {
    const response = await fetchImpl(`/api/teaching-packages/${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [CLIENT_CAPABILITIES_HEADER]: TE_WEB_LEARNER_CAPABILITIES,
      },
      body: JSON.stringify(body),
      cache: 'no-store',
      credentials: 'include',
    });
    let parsed: unknown = null;
    try {
      parsed = await response.json();
    } catch {
      parsed = null;
    }
    if (isLearnerChangedRefusal(response.status, parsed)) announceLearnerChanged(body.stageId);
    return { ok: response.ok, status: response.status, body: parsed };
  } catch {
    return { ok: false, status: 0, body: null };
  }
}

const errorCodeOf = (body: unknown): string | null => {
  const error = (body as { error?: { code?: unknown } } | null)?.error;
  return typeof error?.code === 'string' ? error.code : null;
};

/**
 * GTP fix-plan V1.1 B2 (M03): the TE server's refusal of a post bound to another learner
 * than the cookie grant's (409 `learner_changed`). Nothing was recorded; definitive for that
 * binding (never retried under it).
 */
export const LEARNER_CHANGED_CODE = 'learner_changed';

/** B2: the window event a `learner_changed` refusal raises (`detail.stageId`). */
export const LEARNER_CHANGED_EVENT = 'kafuo:learner-changed';

export function isLearnerChangedRefusal(status: number, body: unknown): boolean {
  return status === 409 && errorCodeOf(body) === LEARNER_CHANGED_CODE;
}

function announceLearnerChanged(stageId: unknown): void {
  if (typeof window === 'undefined' || typeof stageId !== 'string') return;
  try {
    window.dispatchEvent(new CustomEvent(LEARNER_CHANGED_EVENT, { detail: { stageId } }));
  } catch {
    // No CustomEvent (an old runtime): the reply is still dropped by its binding.
  }
}

/**
 * B2: the bound learner key as a post field (absent when the panel has none: the server
 * then refuses the post on a g5.v16 route, which is the only route these posts reach).
 */
function learnerBody<T extends { learnerKey?: string | null }>(input: T): Record<string, unknown> {
  const { learnerKey, ...rest } = input;
  return typeof learnerKey === 'string' ? { ...rest, learnerKey } : rest;
}

/**
 * GTP fix-plan V1.1 K1: the backend's refusal of a g5.v16 write (and of the release read) for
 * a student outside its staff-preview registry, relayed by the TE learner-stage route
 * (`retryable: false`). A refusal: nothing was recorded; never retried, never graded locally,
 * never a 503-style fault.
 */
export const STAFF_PREVIEW_ONLY_CODE = 'teaching_stage_staff_preview_only';

export function isStaffPreviewRefusal(status: number, body: unknown): boolean {
  return status === 403 && errorCodeOf(body) === STAFF_PREVIEW_ONLY_CODE;
}

/**
 * GTP fix-plan V1.1 B4 (K2): the backend's retake-lineage refusals (409, nothing graded,
 * never retried), by the state the learner sees:
 * - `answered_elsewhere`: the same key is bound to another answer (another device); the
 *   learner may see that attempt (B3 read) or answer again;
 * - `superseded`: this attempt was already retaken (history only);
 * - `already_superseded`: the old attempt this retake names was already retaken elsewhere;
 *   `currentSubmissionKey` is the lineage's newest key (answer again supersedes it).
 * GTP V1.1 P3 (I-1, the P1 backend `175ac244`, RN-21 server-enforced):
 * - `attempt_resolved`: a fresh "answer again" named an attempt that is already resolved
 *   (recorded, or its grade stashed). Nothing was graded. The current attempt is the retake's
 *   own predecessor; the backend sends no key for this code, so the caller names it
 *   (`supersedesSubmissionKey`). A TERMINAL state: a resolved attempt is never superseded, so
 *   it offers "see that attempt" and no "answer again".
 */
export type LineageState =
  | 'answered_elsewhere'
  | 'superseded'
  | 'already_superseded'
  | 'attempt_resolved';

export interface LineageRefusal {
  state: LineageState;
  currentSubmissionKey: string | null;
}

const LINEAGE_CODES: Readonly<Record<string, LineageState>> = {
  teaching_stage_answered_elsewhere: 'answered_elsewhere',
  teaching_stage_attempt_superseded: 'superseded',
  teaching_stage_attempt_already_superseded: 'already_superseded',
  teaching_stage_attempt_resolved: 'attempt_resolved',
};

/** B4: the lineage state of a backend error code (`null`: not a lineage refusal). */
export function lineageStateOf(code: string | null | undefined): LineageState | null {
  return typeof code === 'string' && Object.hasOwn(LINEAGE_CODES, code)
    ? LINEAGE_CODES[code]!
    : null;
}

/**
 * P3: a lineage state after which the attempt may NOT be taken again: the lineage's current
 * attempt is resolved and stands (`attempt_resolved`). Every other lineage state offers
 * "answer again".
 */
export function isTerminalLineage(state: LineageState): boolean {
  return state === 'attempt_resolved';
}

/**
 * B4 / P3: the lineage refusal in a 4xx body. `predecessor` is the key the request's own
 * retake superseded: the current attempt of an `attempt_resolved` refusal.
 */
export function lineageRefusalOf(
  status: number,
  body: unknown,
  predecessor?: string,
): LineageRefusal | null {
  if (status !== 409) return null;
  const state = lineageStateOf(errorCodeOf(body));
  if (!state) return null;
  const sent = (body as { error?: { currentSubmissionKey?: unknown } } | null)?.error
    ?.currentSubmissionKey;
  const current =
    typeof sent === 'string'
      ? sent
      : state === 'attempt_resolved' && predecessor
        ? predecessor
        : null;
  return { state, currentSubmissionKey: current };
}

/** GTP remediation I-1: the backend's refusal for a grading outcome that is unknown. */
export const OUTCOME_UNCERTAIN_CODE = 'teaching_stage_quiz_outcome_uncertain';

/** GTP remediation I-1: another request is grading the same key right now (transient). */
export const IN_PROGRESS_CODE = 'teaching_stage_quiz_in_progress';

/**
 * GTP remediation I-1 (contract delta D2): whether a 4xx refusal says the grading outcome is
 * UNKNOWN (409 `teaching_stage_quiz_outcome_uncertain`, `recordState: 'uncertain'` on the
 * signed relay, `details.record_state` on a student route). GTP remediation challenge fix 2
 * (lead decision: the backend's meaning, `6424ab7f`): a slow worker may still finish, so the
 * submission stays PENDING under the same key with its payload and a same-key retry can
 * resolve it to recorded; never shown as wrong, failed or recorded; a NEW learner answer
 * takes a new key. Only the code or the record state decide: a key conflict (409
 * `teaching_stage_quiz_idempotency_conflict`) stays definitive.
 */
export function isUncertainRefusal(status: number, body: unknown): boolean {
  if (status < 400 || status >= 500) return false;
  const error = (body as { error?: unknown } | null)?.error;
  if (!error || typeof error !== 'object') return false;
  const { code, recordState, details } = error as {
    code?: unknown;
    recordState?: unknown;
    details?: { record_state?: unknown } | null;
  };
  return (
    code === OUTCOME_UNCERTAIN_CODE ||
    recordState === 'uncertain' ||
    details?.record_state === 'uncertain'
  );
}

/**
 * I-1: whether a 4xx refusal is 409 `teaching_stage_quiz_in_progress`: the same key is being
 * graded by another request, so the submission stays pending and is retried with that key.
 */
export function isInProgressRefusal(status: number, body: unknown): boolean {
  return status >= 400 && status < 500 && errorCodeOf(body) === IN_PROGRESS_CODE;
}

/** I-1: the persistence facts of an uncertain outcome (not recorded, retried, same key). */
export const UNCERTAIN_RECORD = {
  recorded: false,
  recordState: 'uncertain',
  retryable: true,
  provenance: null,
} as const;

/** I-1: the persistence facts of a submission still being graded (retried, same key). */
export const IN_PROGRESS_RECORD = {
  recorded: false,
  recordState: null,
  retryable: true,
  provenance: null,
} as const;

export type ShowSolutionOutcome =
  | { ok: true }
  /** `requires_attempt`: the backend wants the attempt first (an exercise); `pause_not_ended`: server pause still active. */
  | { ok: false; reason: 'requires_attempt' | 'pause_not_ended' | 'refused' | 'unavailable' };

/**
 * GTP V1.1 P2 (GT-01d): notify the TE server (which forwards signed to the backend) that
 * the learner entered a pause-gated `slide_try` scene so the backend starts its authoritative
 * pause window (`POST /learner-activity-pauses`). First write wins; best-effort client call
 * (backend still enforces `409 teaching_activity_pause_not_ended` on `show_solution`).
 */
export async function startActivityPause(
  input: {
    stageId: string;
    versionId?: string;
    sceneId: string;
    activityId: string;
    learnerKey?: string | null;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; startedAt?: string; endsAt?: string }> {
  const result = await postLearnerStage('learner-activity-pauses', learnerBody(input), fetchImpl);
  if (!result.ok || !result.body || typeof result.body !== 'object') return { ok: false };
  const body = result.body as { startedAt?: unknown; endsAt?: unknown };
  return {
    ok: true,
    ...(typeof body.startedAt === 'string' ? { startedAt: body.startedAt } : {}),
    ...(typeof body.endsAt === 'string' ? { endsAt: body.endsAt } : {}),
  };
}

/**
 * GTP DG5 T5 (DEC-04 a): the student's "show solution" for a held activity. The caller then
 * re-reads the scene (`fetchReleasedScene`); a failure keeps the scene held.
 */
export async function requestShowSolution(
  input: {
    stageId: string;
    versionId?: string;
    sceneId: string;
    activityId: string;
    idempotencyKey: string;
    /** GTP fix-plan V1.1 B2: the learner key the held panel was mounted with. */
    learnerKey?: string | null;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<ShowSolutionOutcome> {
  const result = await postLearnerStage('learner-activity-releases', learnerBody(input), fetchImpl);
  if (result.ok) return { ok: true };
  const code = errorCodeOf(result.body);
  if (code === 'teaching_activity_requires_attempt') {
    return { ok: false, reason: 'requires_attempt' };
  }
  if (code === 'teaching_activity_pause_not_ended') {
    return { ok: false, reason: 'pause_not_ended' };
  }
  // K1: the staff-preview refusal is a refusal (the scene stays held), never a fault.
  if (isStaffPreviewRefusal(result.status, result.body)) return { ok: false, reason: 'refused' };
  return {
    ok: false,
    reason: result.status === 0 || result.status >= 500 ? 'unavailable' : 'refused',
  };
}

/**
 * GTP DG5 T5: the backend's answer to an activity outcome.
 *
 * GTP remediation GT-06/GT-13 (contract delta D2/D3/D5): `recorded` is true only when the
 * outcome is durably stored; `retryable` says whether the same submission may be posted
 * again (same `submissionKey`); `recordState` (`recorded` | `pending` | `uncertain` |
 * `failed`) and `provenance` (`client_reported` for a time-out or skip) are passed through
 * when the response carries them; `explanation` / `feedback` are the server's authorized,
 * learner-safe text after evaluation (D5).
 */
export interface RemoteActivityGrade {
  reward?: ActivityReward;
  status: string | null;
  code: string | null;
  explanation: string | null;
  feedback: string | null;
  recorded: boolean;
  retryable: boolean;
  recordState: string | null;
  provenance: string | null;
  /**
   * GT-13 (D4), challenge fix 5: `false` on a keyed replay (AI feedback is not stored, so
   * `feedback` is null): the feedback was shown at submission. Only when sent.
   */
  feedbackAvailable?: boolean;
  /** GTP fix-plan V1.1 B5 (K4): the reply's feedback state, only when sent ({@link feedbackStateOf}). */
  feedbackState?: FeedbackState;
  /** GTP fix-plan V1.1 B4 (K2): the lineage's newest key, on `already_superseded` only. */
  currentSubmissionKey?: string;
  /**
   * GTP fix-plan V1.1 D3: what the recorded response itself shows (`strategy` |
   * `connection`), from the TE grader through the backend; only when sent and known.
   */
  recognitionEvidence?: RecognitionEvidence;
  /**
   * GTP fix-plan V1.1 D1: the chosen option's authored rationale after an incorrect choice
   * (the TE grader through the backend), for the remediation; only when sent as text.
   */
  rationale?: string;
  /**
   * GTP fix-plan V1.1 K8 (P5): backend-emitted distractor misconception signal (digest key +
   * confidence only; never reviewer labels or free text).
   */
  misconceptionSignal?: MisconceptionSignal;
}

/** GTP fix-plan V1.1 B5 (K4): what the learner was told about AI feedback. */
export type FeedbackState = 'shown' | 'given_not_stored' | 'none' | 'pending' | 'withheld';

const FEEDBACK_STATES: ReadonlySet<string> = new Set([
  'shown',
  'given_not_stored',
  'none',
  'pending',
  'withheld',
]);

/**
 * B5 (K4): the one feedback-state parser. A sent `feedback_state` / `feedbackState` wins over
 * the old `feedback_available` boolean; an unknown state is `none` (never the boolean). An
 * old backend (no state) keeps today's mapping: `false` with no feedback text is
 * `given_not_stored` (a replay: shown at submission, not kept), feedback text is `shown`,
 * anything else `none`.
 */
export function feedbackStateOf(
  raw: Record<string, unknown>,
  feedbackText: string | null,
): FeedbackState {
  const sent = raw.feedbackState ?? raw.feedback_state;
  if (typeof sent === 'string') {
    return FEEDBACK_STATES.has(sent) ? (sent as FeedbackState) : 'none';
  }
  if (feedbackText !== null) return 'shown';
  return (raw.feedbackAvailable ?? raw.feedback_available) === false ? 'given_not_stored' : 'none';
}

/**
 * One activity outcome post. `null`: the request did not get an answer (network, timeout,
 * a 5xx): the caller keeps the submission pending and retries it with the same key. A
 * definitive refusal (a 4xx: unknown activity, a key conflict, a closed grant) comes back as
 * an unrecorded, non-retryable grade with no verdict and the refusal's code. GTP remediation
 * I-1 + challenge fix 2: an uncertain refusal ({@link isUncertainRefusal}) comes back
 * unrecorded and retryable with `recordState: 'uncertain'`, and 409 in progress
 * ({@link isInProgressRefusal}) unrecorded and retryable: the outbox keeps either pending
 * under the same key.
 */
export async function recordActivityOutcome(
  input: {
    stageId: string;
    sceneId: string;
    activityId: string;
    outcome: 'answered' | 'timed_out' | 'skipped';
    response?: string;
    submissionKey?: string;
    /** GTP fix-plan V1.1 B4 (K2): a retake's superseded key (only with `submissionKey`). */
    supersedesSubmissionKey?: string;
    /** GTP fix-plan V1.1 B2: the learner key the panel was mounted with. */
    learnerKey?: string | null;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<RemoteActivityGrade | null> {
  const result = await postLearnerStage('learner-activity-outcomes', learnerBody(input), fetchImpl);
  if (!result.ok) {
    if (result.status === 0 || result.status >= 500 || result.status === 429) return null;
    const unrecorded = {
      status: null,
      code: errorCodeOf(result.body),
      explanation: null,
      feedback: null,
    };
    if (isUncertainRefusal(result.status, result.body)) {
      return { ...unrecorded, ...UNCERTAIN_RECORD };
    }
    if (isInProgressRefusal(result.status, result.body)) {
      return { ...unrecorded, ...IN_PROGRESS_RECORD };
    }
    // K1: a staff-preview refusal (like every other definitive refusal) is unrecorded and
    // not retryable: the outbox settles it as `failed` and never posts it again.
    // B4: so is a lineage refusal; `already_superseded` names the lineage's newest key.
    // P3: an `attempt_resolved` refusal names the retake's own predecessor.
    const lineage = lineageRefusalOf(result.status, result.body, input.supersedesSubmissionKey);
    return {
      ...unrecorded,
      recorded: false,
      retryable: false,
      recordState: 'failed',
      provenance: null,
      ...(lineage?.currentSubmissionKey
        ? { currentSubmissionKey: lineage.currentSubmissionKey }
        : {}),
    };
  }
  return remoteActivityGradeOf(result.body);
}

/** An activity outcome body as {@link RemoteActivityGrade}; `null` when it is not an object. */
function remoteActivityGradeOf(raw: unknown): RemoteActivityGrade | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const body = raw as Record<string, unknown>;
  const text = (value: unknown) => (typeof value === 'string' ? value : null);
  const evidence = recognitionEvidenceValue(body.recognitionEvidence ?? body.recognition_evidence);
  const misconception = parseMisconceptionSignal(
    body.misconceptionSignal ?? body.misconception_signal,
  );
  return {
    status: text(body.status),
    code: text(body.code),
    explanation: text(body.explanation),
    feedback: text(body.feedback),
    ...activityReward(body.reward, body.recorded, body.status),
    recorded: body.recorded === true,
    retryable: body.retryable === true,
    recordState: text(body.recordState ?? body.record_state),
    provenance: text(body.provenance),
    ...(typeof (body.feedbackAvailable ?? body.feedback_available) === 'boolean'
      ? { feedbackAvailable: (body.feedbackAvailable ?? body.feedback_available) as boolean }
      : {}),
    ...(typeof (body.feedbackState ?? body.feedback_state) === 'string'
      ? { feedbackState: feedbackStateOf(body, text(body.feedback)) }
      : {}),
    // D3: a known tag only; absent stays absent.
    ...(evidence ? { recognitionEvidence: evidence } : {}),
    // D1: text only; absent stays absent.
    ...(typeof body.rationale === 'string' && body.rationale.trim() !== ''
      ? { rationale: body.rationale }
      : {}),
    // K8 (P5): sanitized digest key + confidence only; absent stays absent.
    ...(misconception ? { misconceptionSignal: misconception } : {}),
  };
}

/**
 * GTP fix-plan V1.1 B3 (K3): one of the learner's own submissions read back by key (the TE
 * route calls the backend under the cookie grant's scope). The explanation it carries is
 * projected under the CURRENT release rules and is for display only: never stored. A
 * superseded attempt is history (no explanation).
 */
export interface LearnerSubmissionRead {
  recordState: string | null;
  superseded: boolean;
  currentSubmissionKey: string | null;
  /** The quiz attempt's grade body (`quizResultsFromLearnerGrade` reads it). */
  grade: Record<string, unknown> | null;
  /** The activity attempt's outcome. */
  outcome: RemoteActivityGrade | null;
}

export type LearnerSubmissionReadOutcome =
  | { kind: 'read'; read: LearnerSubmissionRead }
  /** 404 `teaching_stage_submission_unknown`: no attempt under that key in this session. */
  | { kind: 'unknown' }
  /** Any other failure (offline, a 5xx, a refusal): nothing is known. */
  | { kind: 'unavailable' };

export const SUBMISSION_UNKNOWN_CODE = 'teaching_stage_submission_unknown';

export async function readLearnerSubmission(
  input: {
    stageId: string;
    sceneId: string;
    submissionKey: string;
    activityId?: string;
    /** B2: the learner key the reading view was mounted with. */
    learnerKey?: string | null;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<LearnerSubmissionReadOutcome> {
  const result = await postLearnerStage('learner-submission-reads', learnerBody(input), fetchImpl);
  if (!result.ok) {
    return result.status === 404 && errorCodeOf(result.body) === SUBMISSION_UNKNOWN_CODE
      ? { kind: 'unknown' }
      : { kind: 'unavailable' };
  }
  const body = result.body as Record<string, unknown> | null;
  if (!body || typeof body !== 'object') return { kind: 'unavailable' };
  const grade = body.grade;
  return {
    kind: 'read',
    read: {
      recordState: typeof body.recordState === 'string' ? body.recordState : null,
      superseded: body.superseded === true,
      currentSubmissionKey:
        typeof body.currentSubmissionKey === 'string' ? body.currentSubmissionKey : null,
      grade:
        grade && typeof grade === 'object' && !Array.isArray(grade)
          ? (grade as Record<string, unknown>)
          : null,
      outcome: remoteActivityGradeOf(body.outcome),
    },
  };
}

/** GTP DG5 T5 (D-9): a stage quiz graded and recorded by the backend; `null` on failure. */
export async function gradeLearnerQuiz(
  input: {
    stageId: string;
    sceneId: string;
    answers: Record<string, unknown>;
    submissionKey?: string;
    learnerKey?: string | null;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<Record<string, unknown> | null> {
  const result = await gradeLearnerQuizResponse(input, fetchImpl);
  return result.ok ? result.body : null;
}

/**
 * GTP final review fix 6: the same POST, telling a refused/failed grade (`ok: false`: the
 * backend recorded nothing) from an accepted one whose body is unreadable (`ok: true`,
 * `body: null`: the backend may have recorded the attempt, so it is never graded again).
 * GTP remediation I-1: `uncertain` marks a refusal whose grading outcome is unknown
 * ({@link isUncertainRefusal}) and `inProgress` one whose key is being graded right now
 * ({@link isInProgressRefusal}); both are retried with the same key (challenge fix 2).
 * Neither is "nothing recorded", so neither is graded locally. `status` is the HTTP status
 * (0: none).
 */
export async function gradeLearnerQuizResponse(
  input: {
    stageId: string;
    sceneId: string;
    answers: Record<string, unknown>;
    submissionKey?: string;
    /** GTP fix-plan V1.1 B4 (K2): a retake's superseded key (only with `submissionKey`). */
    supersedesSubmissionKey?: string;
    /** GTP fix-plan V1.1 B2: the learner key the quiz view was mounted with. */
    learnerKey?: string | null;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<{
  ok: boolean;
  status: number;
  uncertain: boolean;
  inProgress: boolean;
  /** B2: 409 `learner_changed` (nothing recorded; the view re-mounts). */
  learnerChanged: boolean;
  /** K1: 403 `teaching_stage_staff_preview_only` (nothing recorded; never graded locally). */
  staffPreviewOnly: boolean;
  /** B4: a lineage refusal (nothing graded; never retried, never graded locally). */
  lineage: LineageRefusal | null;
  body: Record<string, unknown> | null;
}> {
  const result = await postLearnerStage('learner-quiz-grades', learnerBody(input), fetchImpl);
  return {
    ok: result.ok,
    status: result.status,
    uncertain: !result.ok && isUncertainRefusal(result.status, result.body),
    inProgress: !result.ok && isInProgressRefusal(result.status, result.body),
    learnerChanged: !result.ok && isLearnerChangedRefusal(result.status, result.body),
    staffPreviewOnly: !result.ok && isStaffPreviewRefusal(result.status, result.body),
    lineage: result.ok
      ? null
      : lineageRefusalOf(result.status, result.body, input.supersedesSubmissionKey),
    body:
      result.body && typeof result.body === 'object' && !Array.isArray(result.body)
        ? (result.body as Record<string, unknown>)
        : null,
  };
}

/**
 * GTP DG5 T5 (D-9): the backend's per-question results as the quiz view's results, in the
 * questions' order. A status other than correct / incorrect / unanswered (pending review,
 * not gradable, …) carries no verdict and no score (`unavailable`), as today. `null` when
 * the body carries no results.
 */
export interface LearnerQuestionResult {
  questionId: string;
  correct: boolean | null;
  status: 'correct' | 'incorrect' | 'unanswered' | 'unavailable';
  earned: number;
  /**
   * GTP remediation GT-13 (D4/D5): projected at read time under the CURRENT reveal policy;
   * absent when reveal is off (null). Display only: never persisted on the client
   * ({@link learnerResultsForStorage}).
   */
  correctAnswer?: string;
  explanation?: string;
  feedback?: string;
  /**
   * D4: the feedback was given at submission and is not kept. B5 (K4): only for the state
   * `given_not_stored` ({@link feedbackStateOf}).
   */
  feedbackShownAtSubmission?: true;
  /** B5 (K4): no explanation (revision mismatch or no stored revision). Display only. */
  explanationUnavailable?: true;
}

function revealedAnswerText(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() === '' ? null : value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (Array.isArray(value)) {
    const parts = value.filter(
      (part): part is string | number =>
        (typeof part === 'string' && part.trim() !== '') ||
        (typeof part === 'number' && Number.isFinite(part)),
    );
    return parts.length > 0 ? parts.map(String).join(', ') : null;
  }
  return null;
}

/** GT-13: the reveal / feedback facts of one backend result (only those it carries). */
function revealFacts(raw: Record<string, unknown> | undefined): Partial<LearnerQuestionResult> {
  if (!raw) return {};
  const text = (value: unknown) =>
    typeof value === 'string' && value.trim() !== '' ? value : null;
  const correctAnswer = revealedAnswerText(raw.correctAnswer ?? raw.correct_answer);
  const explanation = text(raw.explanation);
  const feedback = text(raw.feedback);
  return {
    ...(correctAnswer !== null ? { correctAnswer } : {}),
    ...(explanation !== null ? { explanation } : {}),
    ...(feedback !== null ? { feedback } : {}),
    ...(feedback === null && feedbackStateOf(raw, feedback) === 'given_not_stored'
      ? { feedbackShownAtSubmission: true as const }
      : {}),
    ...((raw.explanationUnavailable ?? raw.explanation_unavailable) === true
      ? { explanationUnavailable: true as const }
      : {}),
  };
}

export function quizResultsFromLearnerGrade(
  questions: ReadonlyArray<{ id: string }>,
  grade: Record<string, unknown>,
): LearnerQuestionResult[] | null {
  if (!Array.isArray(grade.results)) return null;
  const byId = new Map<string, Record<string, unknown>>();
  for (const raw of grade.results) {
    if (!raw || typeof raw !== 'object') continue;
    const id =
      (raw as { questionId?: unknown }).questionId ??
      (raw as { question_id?: unknown }).question_id;
    if (typeof id === 'string') byId.set(id, raw as Record<string, unknown>);
  }
  return questions.map((question): LearnerQuestionResult => {
    const raw = byId.get(question.id);
    const status = raw?.status;
    const earned = typeof raw?.earned === 'number' && Number.isFinite(raw.earned) ? raw.earned : 0;
    if (status === 'correct') {
      return { questionId: question.id, correct: true, status, earned, ...revealFacts(raw) };
    }
    if (status === 'incorrect' || status === 'unanswered') {
      return { questionId: question.id, correct: false, status, earned, ...revealFacts(raw) };
    }
    return { questionId: question.id, correct: null, status: 'unavailable', earned: 0 };
  });
}

/**
 * GTP remediation GT-13 (D2): the persistence facts of a stage-quiz grade. `recorded: true`
 * only when durably stored; `recordState` (`recorded` | `pending` | `uncertain` | `failed`)
 * and `provenance` when the body carries them (older bodies: `null`).
 */
export interface LearnerGradeRecord {
  recorded: boolean;
  recordState: string | null;
  retryable: boolean;
  provenance: string | null;
  /** GTP fix-plan V1.1 B4: on a lineage refusal (`already_superseded`), the newest key. */
  currentSubmissionKey?: string;
  /** K1: a definitive refusal that can never be recorded here (neutral copy, no later save). */
  refusal?: 'staff_preview_only';
}

/**
 * B4: the record a lineage refusal shows (`recordState` = its {@link LineageState}): not
 * recorded, not retried; the learner answers again (or, B3, sees that attempt).
 */
export function lineageRecordOf(lineage: LineageRefusal): LearnerGradeRecord {
  return {
    recorded: false,
    recordState: lineage.state,
    retryable: false,
    provenance: null,
    ...(lineage.currentSubmissionKey ? { currentSubmissionKey: lineage.currentSubmissionKey } : {}),
  };
}

export function learnerGradeRecordOf(grade: Record<string, unknown>): LearnerGradeRecord {
  const text = (value: unknown) => (typeof value === 'string' ? value : null);
  return {
    recorded: grade.recorded === true,
    recordState: text(grade.recordState ?? grade.record_state),
    retryable: grade.retryable === true,
    provenance: text(grade.provenance),
  };
}

/**
 * GT-13 (D4): what the client's runtime store may keep of learner results: the verdict facts
 * only. A revealed answer, explanation or feedback is shown, never persisted.
 */
export function learnerResultsForStorage<T extends object>(results: T[]): T[] {
  return results.map((result) => {
    const {
      correctAnswer: _correctAnswer,
      explanation: _explanation,
      feedback: _feedback,
      feedbackShownAtSubmission: _shown,
      explanationUnavailable: _unavailable,
      ...kept
    } = result as T & Partial<LearnerQuestionResult>;
    return kept as T;
  });
}

/**
 * GTP final review fix 1 (c): whether the scenes a learner delivery holds are new content
 * the capable path belongs to: a scene the hold marked (`attemptBoundary`), a `pause` or
 * `activity` action, or a typed quiz question. Every pinned and existing Stage has none.
 * Pure and client-safe (no server module).
 */
export function carriesLearnerStageContent(scenes: readonly unknown[]): boolean {
  return scenes.some((scene) => {
    if (!scene || typeof scene !== 'object') return false;
    const { actions, content, attemptBoundary } = scene as {
      actions?: unknown;
      content?: unknown;
      attemptBoundary?: unknown;
    };
    if (attemptBoundary !== undefined && attemptBoundary !== null) return true;
    if (
      Array.isArray(actions) &&
      actions.some((action) => {
        const type = (action as { type?: unknown } | null)?.type;
        return type === 'pause' || type === 'activity';
      })
    ) {
      return true;
    }
    const questions = (content as { questions?: unknown } | null)?.questions;
    return (
      Array.isArray(questions) &&
      questions.some((question) =>
        isTypedQuestionType((question as { type?: unknown } | null)?.type),
      )
    );
  });
}

/** Stages already seen as new content (a released scene swapped in loses its marker). */
const learnerStageGradingStages = new Set<string>();

/**
 * GTP final review fix 1 (c): whether a learner delivery's quiz on `stageId` is graded by the
 * backend (`gradeLearnerQuiz`). Only on new content ({@link carriesLearnerStageContent});
 * once seen, it stays so for the Stage, as the swap of a released scene removes its marker.
 * Every other Stage keeps today's grading.
 */
export function usesLearnerStageGrading(stageId: string, scenes: readonly unknown[]): boolean {
  if (learnerStageGradingStages.has(stageId)) return true;
  if (!carriesLearnerStageContent(scenes)) return false;
  learnerStageGradingStages.add(stageId);
  return true;
}

/** Tests only. */
export function resetLearnerStageGradingForTests(): void {
  learnerStageGradingStages.clear();
}

/** Swap a released scene in, by id; every other scene (and the order) is kept. */
export function withReleasedScene(scenes: readonly Scene[], released: Scene): Scene[] {
  return scenes.map((scene) => (scene.id === released.id ? released : scene));
}

export async function readLessonReward(input: {
  stageId: string;
  sceneId: string;
  learnerKey: string;
}) {
  const response = await postLearnerStage('learner-lesson-rewards', learnerBody(input), fetch);
  return response.ok ? lessonReward(response.body) : null;
}
