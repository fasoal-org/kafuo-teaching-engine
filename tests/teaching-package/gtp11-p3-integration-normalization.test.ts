/**
 * GTP V1.1 P3 (V11-05, I-1): the learner-stage boundary normalizes the backend's refusals.
 *
 * V11-05's root cause is module duplication: Turbopack emits `kafuo-integration-client.ts`
 * into several server chunks under different module ids, the client singleton on `globalThis`
 * is shared across them, so an error made by one copy fails `instanceof` in another and the
 * route answered 500 where the backend said 404 / 409. The cross-bundle guard (P2) restores
 * the status; this file pins what the boundary may then RELAY:
 *
 * - a contract refusal keeps its status and its code: never 500, never the message;
 * - `recordState` travels only with the uncertain refusal, `currentSubmissionKey` only with
 *   the lineage refusals that define it;
 * - a refusal outside the learner-stage contract (an internal rule code) keeps its status and
 *   reads as the generic `learner_stage_refused`: backend internals are not relayed;
 * - a service refusal the learner cannot act on (401 / 403 without a contract code: a bad
 *   service signature) is the retryable 503, never a 401 shown to the learner.
 *
 * And the client half of the P1 backend contract (`175ac244`): `409 teaching_stage_attempt_resolved`
 * is a lineage refusal whose current attempt is the retake's own predecessor (the client names
 * it; the backend sends no key for it). Nothing graded, never retried.
 */
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  grants: [] as unknown[],
  access: vi.fn(),
  recordActivityOutcome: vi.fn(),
  gradeLearnerStageQuiz: vi.fn(),
  readLearnerSubmission: vi.fn(),
  showSolution: vi.fn(),
  readVersion: vi.fn(),
}));

vi.mock('@/lib/persistence/teaching-package', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/persistence/teaching-package')>()),
  readVersion: mocks.readVersion,
}));
vi.mock('@/lib/config/feature-flags', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/config/feature-flags')>()),
  isTeachingPackageApiConfigured: () => true,
}));
vi.mock('@/lib/server/teaching-package/editor-grant', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/teaching-package/editor-grant')>()),
  readEditorGrants: () => mocks.grants,
}));
vi.mock('@/lib/server/tutor/learner-access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/tutor/learner-access')>()),
  evaluateLearnerGrantAccess: mocks.access,
}));
vi.mock('@/lib/server/tutor/runtime-deps', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/tutor/runtime-deps')>()),
  resolveTutorRuntimeDeps: async () => ({ pool: {} }),
}));
vi.mock('@/lib/server/tutor/kafuo-integration-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/tutor/kafuo-integration-client')>()),
  isKafuoIntegrationConfigured: () => true,
  getKafuoIntegrationClient: () => ({
    showSolution: mocks.showSolution,
    recordActivityOutcome: mocks.recordActivityOutcome,
    gradeLearnerStageQuiz: mocks.gradeLearnerStageQuiz,
    readLearnerSubmission: mocks.readLearnerSubmission,
  }),
}));
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

import {
  KafuoIntegrationError,
  KafuoUnreachableError,
} from '@/lib/server/tutor/kafuo-integration-client';
import * as routes from '@/lib/server/teaching-package/learner-stage-routes';

/**
 * The normalization's own names are read off the module (not statically imported), so the
 * contract tests that only need the route run on a tree without them: that is the
 * failing-before run.
 */
const normalization = () => ({
  codes: (routes as Record<string, unknown>).LEARNER_STAGE_CONTRACT_CODES as Set<string>,
  refused: (routes as Record<string, unknown>).LEARNER_STAGE_REFUSED_CODE as string,
  map: (routes as Record<string, unknown>).learnerStageRefusal as (
    error: unknown,
  ) => Record<string, unknown>,
});

const STAGE = 'stage-1';
const GRANT = {
  purpose: 'learner',
  tenantId: '7',
  versionId: 'tpv-1',
  stageId: STAGE,
  capability: 'read',
  learnerKey: 'tp:learner',
  student: { studentRef: 'ref-1' },
  audience: 'staff_preview',
};
const SCOPE = {
  tenantId: '7',
  studentRef: 'ref-1',
  learningItemId: '9',
  learningItemType: 'lesson',
};

/**
 * An error the route's own module copy does not `instanceof`: what a KafuoIntegrationError
 * made by another bundled copy of the client looks like (the V11-05 condition).
 */
function otherCopyError(
  status: number,
  code: string | null,
  recordState: string | null = null,
  currentSubmissionKey: string | null = null,
): Error {
  return Object.assign(new Error(`Kafuo refused with HTTP ${status} (internal detail)`), {
    name: 'KafuoIntegrationError',
    status,
    code,
    recordState,
    currentSubmissionKey,
  });
}

function request(path: string, body: Record<string, unknown>, capability: string) {
  return new NextRequest(`http://localhost/api/teaching-packages/${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-kafuo-client-capabilities': capability,
    },
    body: JSON.stringify({ learnerKey: GRANT.learnerKey, ...body }),
  });
}

async function outcomes(body: Record<string, unknown>) {
  const { POST } = await import('@/app/api/teaching-packages/learner-activity-outcomes/route');
  return POST(request('learner-activity-outcomes', body, 'activity_v1'));
}
async function quizGrades(body: Record<string, unknown>) {
  const { POST } = await import('@/app/api/teaching-packages/learner-quiz-grades/route');
  return POST(request('learner-quiz-grades', body, 'attempt_release_v1'));
}
async function submissionReads(body: Record<string, unknown>) {
  const { POST } = await import('@/app/api/teaching-packages/learner-submission-reads/route');
  return POST(request('learner-submission-reads', body, 'attempt_release_v1'));
}

const OUTCOME = {
  stageId: STAGE,
  sceneId: 'scene-1',
  activityId: 'a1',
  outcome: 'answered',
  response: '5',
  submissionKey: 'act:a1:2:k2',
  supersedesSubmissionKey: 'act:a1:1:k1',
};
const QUIZ = { stageId: STAGE, sceneId: 'scene-q', answers: { q1: ['A'] }, submissionKey: 'sub-q' };
const READ = {
  stageId: STAGE,
  sceneId: 'scene-1',
  submissionKey: 'act:a1:1:k1',
  activityId: 'a1',
};

let errorSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  mocks.grants = [GRANT];
  mocks.access.mockReset().mockResolvedValue({ kind: 'allowed', scope: SCOPE });
  mocks.recordActivityOutcome.mockReset();
  mocks.gradeLearnerStageQuiz.mockReset();
  mocks.readLearnerSubmission.mockReset();
  mocks.showSolution.mockReset();
  mocks.readVersion.mockReset().mockResolvedValue({
    id: 'tpv-1',
    tenantId: '7',
    status: 'approved',
    currentStageId: STAGE,
    teachingModel: { key: 'g5', version: 'g5.v16' },
  });
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('V11-05: a refusal from another bundled copy of the client keeps its contract', () => {
  it('404 teaching_stage_submission_unknown is the 404 the audit expected (never 500)', async () => {
    mocks.readLearnerSubmission.mockRejectedValueOnce(
      otherCopyError(404, 'teaching_stage_submission_unknown'),
    );
    const read = await submissionReads(READ);
    expect(read.status).toBe(404);
    expect(await read.json()).toEqual({
      error: { code: 'teaching_stage_submission_unknown', retryable: false },
    });
    expect(read.headers.get('cache-control')).toBe('no-store');
    // The route never logged the refusal as an internal error.
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('the uncertain 409 keeps its code, recordState and retryable (the recovery contract)', async () => {
    mocks.recordActivityOutcome.mockRejectedValueOnce(
      otherCopyError(409, 'teaching_stage_quiz_outcome_uncertain', 'uncertain'),
    );
    const outcome = await outcomes(OUTCOME);
    expect(outcome.status).toBe(409);
    expect(await outcome.json()).toEqual({
      error: {
        code: 'teaching_stage_quiz_outcome_uncertain',
        recordState: 'uncertain',
        retryable: true,
      },
    });
  });

  it('403 teaching_stage_staff_preview_only stays a non-retryable 403 refusal', async () => {
    mocks.gradeLearnerStageQuiz.mockRejectedValueOnce(
      otherCopyError(403, 'teaching_stage_staff_preview_only'),
    );
    const quiz = await quizGrades(QUIZ);
    expect(quiz.status).toBe(403);
    expect(await quiz.json()).toEqual({
      error: { code: 'teaching_stage_staff_preview_only', retryable: false },
    });
  });

  it('a transport failure is still the retryable 503', async () => {
    mocks.recordActivityOutcome.mockRejectedValueOnce(new KafuoUnreachableError('down'));
    const outcome = await outcomes(OUTCOME);
    expect(outcome.status).toBe(503);
    expect(outcome.headers.get('retry-after')).toBe('5');
  });
});

describe('V11-05: the boundary relays the learner-stage contract and nothing else', () => {
  it('every contract code is a plain snake_case identifier (nothing free-form is ever listed)', () => {
    const { codes, refused } = normalization();
    expect(typeof refused).toBe('string');
    expect(codes?.size).toBeGreaterThan(10);
    for (const code of codes!) {
      expect(code).toMatch(/^[a-z][a-z0-9_]*$/);
    }
    // The codes the TE client itself decides on are all contract codes.
    for (const code of [
      'teaching_stage_quiz_outcome_uncertain',
      'teaching_stage_quiz_in_progress',
      'teaching_stage_submission_unknown',
      'teaching_stage_staff_preview_only',
      'teaching_stage_answered_elsewhere',
      'teaching_stage_attempt_superseded',
      'teaching_stage_attempt_already_superseded',
      'teaching_stage_attempt_resolved',
      'teaching_activity_requires_attempt',
      'teaching_activity_pause_not_ended',
      'teaching_stage_scope_mismatch',
    ]) {
      expect(codes!.has(code), code).toBe(true);
    }
  });

  it('an internal rule code keeps its status and reads as the generic refusal', async () => {
    for (const internal of [
      'teaching_session_rule_violation',
      'teaching_outcome_not_in_session',
      'teaching_question_not_in_approved_set',
      'teaching_session_blocked',
    ]) {
      mocks.recordActivityOutcome.mockRejectedValueOnce(otherCopyError(422, internal));
      const outcome = await outcomes(OUTCOME);
      expect(outcome.status, internal).toBe(422);
      expect(await outcome.json(), internal).toEqual({
        error: { code: normalization().refused, retryable: false },
      });
      expect(errorSpy).not.toHaveBeenCalled();
    }
  });

  it('a refusal with no code (a FastAPI HTTPException) keeps its status as the generic refusal', async () => {
    mocks.recordActivityOutcome.mockRejectedValueOnce(otherCopyError(422, null));
    const outcome = await outcomes(OUTCOME);
    expect(outcome.status).toBe(422);
    expect(await outcome.json()).toEqual({
      error: { code: normalization().refused, retryable: false },
    });
  });

  it('the backend’s message is never in the body, whatever the code', async () => {
    mocks.recordActivityOutcome.mockRejectedValueOnce(
      new KafuoIntegrationError('sqlalchemy.exc.InternalError: SELECT secret', 409, 'x'),
    );
    const outcome = await outcomes(OUTCOME);
    const text = await outcome.text();
    expect(text).not.toContain('sqlalchemy');
    expect(text).not.toContain('SELECT');
  });

  it('a service refusal (401 / 403 with no contract code) is the retryable 503, never a 401 to the learner', async () => {
    for (const status of [401, 403]) {
      mocks.recordActivityOutcome.mockRejectedValueOnce(otherCopyError(status, null));
      const outcome = await outcomes(OUTCOME);
      expect(outcome.status, String(status)).toBe(503);
      expect(await outcome.json(), String(status)).toEqual({
        error: { code: 'learner_stage_unavailable', retryable: true },
      });
      expect(outcome.headers.get('retry-after'), String(status)).toBe('5');
    }
  });

  it('recordState travels only with the uncertain refusal', async () => {
    mocks.gradeLearnerStageQuiz.mockRejectedValueOnce(
      otherCopyError(409, 'teaching_stage_quiz_in_progress', 'uncertain'),
    );
    const quiz = await quizGrades(QUIZ);
    expect(await quiz.json()).toEqual({
      error: { code: 'teaching_stage_quiz_in_progress', retryable: true },
    });
  });

  it('currentSubmissionKey travels only with the lineage refusals that define it', async () => {
    mocks.recordActivityOutcome.mockRejectedValueOnce(
      otherCopyError(409, 'teaching_stage_answered_elsewhere', null, 'act:a1:9:other'),
    );
    const outcome = await outcomes(OUTCOME);
    expect(await outcome.json()).toEqual({
      error: { code: 'teaching_stage_answered_elsewhere', retryable: false },
    });
    mocks.gradeLearnerStageQuiz.mockRejectedValueOnce(
      otherCopyError(409, 'teaching_stage_attempt_superseded', null, 'act:a1:9:new'),
    );
    const quiz = await quizGrades(QUIZ);
    expect(await quiz.json()).toEqual({
      error: {
        code: 'teaching_stage_attempt_superseded',
        currentSubmissionKey: 'act:a1:9:new',
        retryable: false,
      },
    });
  });

  it('a 5xx or a 3xx from the backend is a 502, as before', async () => {
    mocks.recordActivityOutcome.mockRejectedValueOnce(
      otherCopyError(500, 'teaching_stage_quiz_rejected'),
    );
    expect((await outcomes(OUTCOME)).status).toBe(502);
    mocks.recordActivityOutcome.mockRejectedValueOnce(otherCopyError(302, null));
    expect((await outcomes(OUTCOME)).status).toBe(502);
  });

  it('the pure mapper never returns the message and never widens a status', () => {
    const mapped = normalization().map(
      new KafuoIntegrationError('private', 409, 'teaching_stage_attempt_resolved'),
    );
    expect(mapped).toBeTruthy();
    expect(mapped).toEqual({
      status: 409,
      code: 'teaching_stage_attempt_resolved',
      retryable: false,
    });
    expect(JSON.stringify(mapped)).not.toContain('private');
  });
});
