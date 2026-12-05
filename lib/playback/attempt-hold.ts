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
 * document reads declare `TE_WEB_LEARNER_CAPABILITIES`; "show solution", activity outcomes
 * and stage quiz grades go through the TE's learner-stage routes, which forward them signed
 * to the backend under the student's own scope (`use-attempt-release.ts`,
 * `held-scene-panel.tsx`). The structural hold still needs no client code.
 */
import type { Scene } from '@/lib/types/stage';

export const ATTEMPT_RELEASE_CAPABILITY = 'attempt_release_v1';
export const CLIENT_CAPABILITIES_HEADER = 'x-kafuo-client-capabilities';

/**
 * GTP DG5 T5 (D-8): what the TE web learner declares on a grant session's document reads
 * and on its learner-stage requests. Mobile builds declare their own (none today).
 */
export const TE_WEB_LEARNER_CAPABILITIES =
  'attempt_release_v1,activity_v1,pause_v1,typed_answer_v1';

export interface HeldMarker {
  state: 'held';
  activityId: string;
  activityClass: string;
  itemsCard: string | null;
  releaseEvents: string[];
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
    if (!response.ok) return null;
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
    return { ok: response.ok, status: response.status, body: parsed };
  } catch {
    return { ok: false, status: 0, body: null };
  }
}

const errorCodeOf = (body: unknown): string | null => {
  const error = (body as { error?: { code?: unknown } } | null)?.error;
  return typeof error?.code === 'string' ? error.code : null;
};

export type ShowSolutionOutcome =
  | { ok: true }
  /** `requires_attempt`: the backend wants the attempt first (an exercise). */
  | { ok: false; reason: 'requires_attempt' | 'refused' | 'unavailable' };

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
  },
  fetchImpl: typeof fetch = fetch,
): Promise<ShowSolutionOutcome> {
  const result = await postLearnerStage('learner-activity-releases', { ...input }, fetchImpl);
  if (result.ok) return { ok: true };
  if (errorCodeOf(result.body) === 'teaching_activity_requires_attempt') {
    return { ok: false, reason: 'requires_attempt' };
  }
  return {
    ok: false,
    reason: result.status === 0 || result.status >= 500 ? 'unavailable' : 'refused',
  };
}

/** GTP DG5 T5: the backend's answer to an activity outcome, or `null` on any failure. */
export interface RemoteActivityGrade {
  status: string | null;
  code: string | null;
  explanation: string | null;
  feedback: string | null;
  recorded: boolean;
}

export async function recordActivityOutcome(
  input: {
    stageId: string;
    sceneId: string;
    activityId: string;
    outcome: 'answered' | 'timed_out' | 'skipped';
    response?: string;
    submissionKey?: string;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<RemoteActivityGrade | null> {
  const result = await postLearnerStage('learner-activity-outcomes', { ...input }, fetchImpl);
  if (!result.ok || !result.body || typeof result.body !== 'object') return null;
  const body = result.body as Record<string, unknown>;
  const text = (value: unknown) => (typeof value === 'string' ? value : null);
  return {
    status: text(body.status),
    code: text(body.code),
    explanation: text(body.explanation),
    feedback: text(body.feedback),
    recorded: body.recorded === true,
  };
}

/** GTP DG5 T5 (D-9): a stage quiz graded and recorded by the backend; `null` on failure. */
export async function gradeLearnerQuiz(
  input: {
    stageId: string;
    sceneId: string;
    answers: Record<string, unknown>;
    submissionKey?: string;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<Record<string, unknown> | null> {
  const result = await postLearnerStage('learner-quiz-grades', { ...input }, fetchImpl);
  return result.ok && result.body && typeof result.body === 'object'
    ? (result.body as Record<string, unknown>)
    : null;
}

/**
 * GTP DG5 T5 (D-9): the backend's per-question results as the quiz view's results, in the
 * questions' order. A status other than correct / incorrect / unanswered (pending review,
 * not gradable, …) carries no verdict and no score (`unavailable`), as today. `null` when
 * the body carries no results.
 */
export function quizResultsFromLearnerGrade(
  questions: ReadonlyArray<{ id: string }>,
  grade: Record<string, unknown>,
): Array<{
  questionId: string;
  correct: boolean | null;
  status: 'correct' | 'incorrect' | 'unanswered' | 'unavailable';
  earned: number;
}> | null {
  if (!Array.isArray(grade.results)) return null;
  const byId = new Map<string, Record<string, unknown>>();
  for (const raw of grade.results) {
    if (
      raw &&
      typeof raw === 'object' &&
      typeof (raw as { questionId?: unknown }).questionId === 'string'
    ) {
      byId.set((raw as { questionId: string }).questionId, raw as Record<string, unknown>);
    }
  }
  return questions.map((question) => {
    const raw = byId.get(question.id);
    const status = raw?.status;
    const earned = typeof raw?.earned === 'number' && Number.isFinite(raw.earned) ? raw.earned : 0;
    if (status === 'correct') return { questionId: question.id, correct: true, status, earned };
    if (status === 'incorrect' || status === 'unanswered') {
      return { questionId: question.id, correct: false, status, earned };
    }
    return { questionId: question.id, correct: null, status: 'unavailable', earned: 0 };
  });
}

/** Swap a released scene in, by id; every other scene (and the order) is kept. */
export function withReleasedScene(scenes: readonly Scene[], released: Scene): Scene[] {
  return scenes.map((scene) => (scene.id === released.id ? released : scene));
}
