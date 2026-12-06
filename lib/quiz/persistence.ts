import { activityPartition } from '@/lib/interaction/activity-storage';
import { isTeachingPackageGrantSession } from '@/lib/persistence/grant-session';
import type { QuestionResult } from '@/lib/quiz/grading';

/**
 * One-time compatibility reader for quiz state written before RuntimeStore.
 *
 * Four legacy keys may coexist:
 *
 *   quizDraft:<sceneId>
 *   quizAnswers:<sceneId>
 *   quizResults:<sceneId>
 *   quizAttemptId:<sceneId>
 *
 * RuntimeStore is the only live read source. A synchronous crash-recovery
 * journal (the draft and its attempt pointer) covers an async RuntimeStore write
 * in flight; `loadQuizAttemptState` consumes it, commits the strongest valid state
 * to the current learner partition, then deletes it with the legacy keys.
 *
 * GTP remediation challenge fix 4: that journal is now scoped by learner partition
 * (`quizRecovery.v2:<partition>:draft|attempt:<sceneId>`); the unscoped draft and
 * attempt keys above are invalidated when read, never adopted.
 */

export const DRAFT_KEY_PREFIX = 'quizDraft:';
export const ANSWERS_KEY_PREFIX = 'quizAnswers:';
export const RESULTS_KEY_PREFIX = 'quizResults:';
export const ATTEMPT_ID_KEY_PREFIX = 'quizAttemptId:';

/**
 * GTP remediation challenge fix 4 (GT-04): the synchronous draft journal (the draft and its
 * attempt pointer) is scoped by the learner partition of the session (`activityPartition`:
 * the grant session's learner key, `local` outside a grant), so one learner's unflushed
 * draft is never read in another learner's session on the same browser. The old unscoped
 * `quizDraft:<sceneId>` / `quizAttemptId:<sceneId>` entries are invalidated (deleted when
 * read), never adopted.
 */
const RECOVERY_PREFIX = 'quizRecovery.v2:';

function recoveryKey(kind: 'draft' | 'attempt', sceneId: string, partition: string): string {
  return `${RECOVERY_PREFIX}${encodeURIComponent(partition)}:${kind}:${encodeURIComponent(sceneId)}`;
}

/** The current learner partition's draft journal key of a scene. Exported for tests. */
export function draftRecoveryKey(sceneId: string): string {
  return recoveryKey('draft', sceneId, activityPartition());
}

/** The current learner partition's attempt pointer key of a scene. Exported for tests. */
export function attemptRecoveryKey(sceneId: string): string {
  return recoveryKey('attempt', sceneId, activityPartition());
}

export type QuizAnswers = Record<string, string | string[]>;

export type SubmittedState =
  | { kind: 'reviewing'; answers: QuizAnswers; results: QuestionResult[] }
  | { kind: 'answering'; answers: QuizAnswers }
  | null;

export interface LegacyQuizStateSnapshot {
  hasState: boolean;
  draft: QuizAnswers | null;
  submitted: SubmittedState;
  attemptId: string | null;
  rawDraft: string | null;
  rawAnswers: string | null;
  rawResults: string | null;
  rawAttemptId: string | null;
}

function isQuizAnswers(value: unknown): value is QuizAnswers {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every(
      (answer) =>
        typeof answer === 'string' ||
        (Array.isArray(answer) && answer.every((item) => typeof item === 'string')),
    )
  );
}

export function hasLegacyQuizState(sceneId: string): boolean {
  if (typeof window === 'undefined') return false;
  return (
    [DRAFT_KEY_PREFIX, ANSWERS_KEY_PREFIX, RESULTS_KEY_PREFIX, ATTEMPT_ID_KEY_PREFIX].some(
      (prefix) => safeGet(prefix + sceneId) !== null,
    ) ||
    safeGet(draftRecoveryKey(sceneId)) !== null ||
    safeGet(attemptRecoveryKey(sceneId)) !== null
  );
}

function safeGet(key: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(key, value);
  } catch {
    // Best-effort recovery journal; RuntimeStore remains the authority.
  }
}

function safeRemove(key: string): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

/** Parse legacy post-submit state: answers + optional graded results. */
export function readSubmittedState(sceneId: string): SubmittedState {
  const rawA = safeGet(ANSWERS_KEY_PREFIX + sceneId);
  const rawR = safeGet(RESULTS_KEY_PREFIX + sceneId);
  return parseSubmittedState(rawA, rawR);
}

function parseSubmittedState(rawA: string | null, rawR: string | null): SubmittedState {
  if (!rawA) return null;
  try {
    const answers = JSON.parse(rawA) as unknown;
    if (!isQuizAnswers(answers)) return null;
    if (rawR) {
      const results = JSON.parse(rawR) as QuestionResult[];
      if (Array.isArray(results)) {
        return { kind: 'reviewing', answers, results };
      }
    }
    return { kind: 'answering', answers };
  } catch {
    return null;
  }
}

export function readDraftState(sceneId: string): QuizAnswers | null {
  const raw = safeGet(DRAFT_KEY_PREFIX + sceneId);
  return parseDraftState(raw);
}

function parseDraftState(raw: string | null): QuizAnswers | null {
  if (!raw) return null;
  try {
    const answers = JSON.parse(raw) as unknown;
    return isQuizAnswers(answers) ? answers : null;
  } catch {
    return null;
  }
}

/** Read the legacy attempt pointer only to order one-time migration snapshots. */
export function readLegacyAttemptId(sceneId: string): string | null {
  const attemptId = safeGet(ATTEMPT_ID_KEY_PREFIX + sceneId);
  return attemptId && attemptId.trim().length > 0 ? attemptId : null;
}

/** Capture one coherent cleanup token for a one-time legacy migration. */
export function readLegacyQuizStateSnapshot(sceneId: string): LegacyQuizStateSnapshot {
  // Challenge fix 4: an unscoped journal may be another learner's; invalidated, never adopted.
  safeRemove(DRAFT_KEY_PREFIX + sceneId);
  safeRemove(ATTEMPT_ID_KEY_PREFIX + sceneId);
  // GTP fix-plan V1.1 B2 (M03): inside a grant session the unscoped submitted answers and
  // results may be another learner's: invalidated, never adopted. The same learner's resume
  // comes from the backend (replay / B3). Outside a grant (one local user): unchanged.
  if (isTeachingPackageGrantSession()) {
    safeRemove(ANSWERS_KEY_PREFIX + sceneId);
    safeRemove(RESULTS_KEY_PREFIX + sceneId);
  }
  const rawDraft = safeGet(draftRecoveryKey(sceneId));
  const rawAnswers = safeGet(ANSWERS_KEY_PREFIX + sceneId);
  const rawResults = safeGet(RESULTS_KEY_PREFIX + sceneId);
  const rawAttemptId = safeGet(attemptRecoveryKey(sceneId));
  return {
    hasState: [rawDraft, rawAnswers, rawResults, rawAttemptId].some((value) => value !== null),
    draft: parseDraftState(rawDraft),
    submitted: parseSubmittedState(rawAnswers, rawResults),
    attemptId: rawAttemptId && rawAttemptId.trim().length > 0 ? rawAttemptId : null,
    rawDraft,
    rawAnswers,
    rawResults,
    rawAttemptId,
  };
}

/** Synchronously journal the latest draft before its async RuntimeStore write. */
export function writeDraftRecovery(sceneId: string, attemptId: string, answers: QuizAnswers): void {
  if (typeof window === 'undefined') return;
  safeSet(draftRecoveryKey(sceneId), JSON.stringify(answers));
  safeSet(attemptRecoveryKey(sceneId), attemptId);
}

/** Retire only the recovery snapshot proven durable by this exact write. */
export function clearDraftRecovery(sceneId: string, attemptId: string, answers: QuizAnswers): void {
  if (typeof window === 'undefined') return;
  const draftKey = draftRecoveryKey(sceneId);
  const attemptKey = attemptRecoveryKey(sceneId);
  if (safeGet(attemptKey) !== attemptId) return;
  if (safeGet(draftKey) !== JSON.stringify(answers)) return;
  safeRemove(draftKey);
  safeRemove(attemptKey);
}

/** Retire only the legacy values captured by one completed migration. */
export function clearLegacyQuizStateSnapshot(
  sceneId: string,
  snapshot: LegacyQuizStateSnapshot,
): void {
  if (typeof window === 'undefined') return;
  const draftKey = draftRecoveryKey(sceneId);
  const attemptKey = attemptRecoveryKey(sceneId);
  if (safeGet(draftKey) === snapshot.rawDraft && safeGet(attemptKey) === snapshot.rawAttemptId) {
    safeRemove(draftKey);
    safeRemove(attemptKey);
  }

  const answersKey = ANSWERS_KEY_PREFIX + sceneId;
  const resultsKey = RESULTS_KEY_PREFIX + sceneId;
  if (safeGet(answersKey) === snapshot.rawAnswers && safeGet(resultsKey) === snapshot.rawResults) {
    safeRemove(answersKey);
    safeRemove(resultsKey);
  }
}

/**
 * GTP fix-plan V1.1 B2: delete every draft journal of a learner partition other than
 * `partition` (a sign-out or another learner's sign-in on this browser).
 * B-review Major 2: `purgeable` decides each other partition (another learner's only; never the
 * same learner's other lesson). Absent: every other partition (unchanged).
 */
export function purgeOtherQuizRecoveryPartitions(
  partition: string,
  purgeable: (other: string) => boolean = () => true,
): void {
  if (typeof window === 'undefined') return;
  const keep = `${RECOVERY_PREFIX}${encodeURIComponent(partition)}:`;
  try {
    const stale: string[] = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (!key?.startsWith(RECOVERY_PREFIX) || key.startsWith(keep)) continue;
      const rest = key.slice(RECOVERY_PREFIX.length);
      const end = rest.indexOf(':');
      let other: string | null = null;
      try {
        other = end < 0 ? null : decodeURIComponent(rest.slice(0, end));
      } catch {
        other = null;
      }
      if (other === null || purgeable(other)) stale.push(key);
    }
    for (const key of stale) safeRemove(key);
  } catch {
    // Blocked storage: nothing to clear.
  }
}

/** Retire every legacy key after migration or during stage deletion. */
export function clearAllForScene(sceneId: string): void {
  safeRemove(DRAFT_KEY_PREFIX + sceneId);
  safeRemove(ANSWERS_KEY_PREFIX + sceneId);
  safeRemove(RESULTS_KEY_PREFIX + sceneId);
  safeRemove(ATTEMPT_ID_KEY_PREFIX + sceneId);
  // Challenge fix 4: the scene's scoped draft journal of every learner partition.
  if (typeof window === 'undefined') return;
  const scene = encodeURIComponent(sceneId);
  try {
    const stale: string[] = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (!key?.startsWith(RECOVERY_PREFIX)) continue;
      const rest = key.slice(RECOVERY_PREFIX.length);
      const tail = rest.slice(rest.indexOf(':') + 1);
      if (tail === `draft:${scene}` || tail === `attempt:${scene}`) stale.push(key);
    }
    for (const key of stale) safeRemove(key);
  } catch {
    // Blocked storage: nothing to clear.
  }
}
