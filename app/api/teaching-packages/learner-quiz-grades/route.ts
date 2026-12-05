/**
 * POST /api/teaching-packages/learner-quiz-grades — GTP DG5 T5 (d-6, D-9): a TE web
 * learner's stage quiz, graded and recorded by the backend (C5) — the recorded attempt is
 * what releases an exercise solution (`verified_attempt`).
 *
 * Body `{ stageId, versionId?, sceneId, answers, attemptId?, submissionKey?,
 * supersedesSubmissionKey? }` (B4: a retake's superseded key, only beside its own key); learner
 * grant cookie for exactly that Stage; header `x-kafuo-client-capabilities` with
 * `attempt_release_v1`. `200 { versionId, sceneId, results[{ questionId, status, earned,
 * possible, correctAnswer, explanation }], earned, possible, pendingPossible, recorded,
 * attemptId, submissionKey, retryable }` (the backend's snake_case body, read into
 * camelCase); its refusals pass through. `no-store`; the answers are never logged.
 */
import type { NextRequest } from 'next/server';

import { ATTEMPT_RELEASE_CAPABILITY } from '@/lib/server/teaching-package/attempt-release';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import {
  lineageFields,
  optionalId,
  runLearnerStage,
  withNoStore,
  type LearnerStageContext,
} from '@/lib/server/teaching-package/learner-stage-routes';
import { withLearnerGrant } from '@/lib/server/tutor/guards';
import { getKafuoIntegrationClient } from '@/lib/server/tutor/kafuo-integration-client';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_ANSWERS_JSON_CHARS = 64_000;

export async function POST(req: NextRequest) {
  return withNoStore(
    await withLearnerGrant(req, (request, guard) =>
      runLearnerStage(request, guard, ATTEMPT_RELEASE_CAPABILITY, gradeQuiz),
    ),
  );
}

async function gradeQuiz(ctx: LearnerStageContext): Promise<unknown> {
  const answers = ctx.body.answers;
  if (
    typeof answers !== 'object' ||
    answers === null ||
    Array.isArray(answers) ||
    JSON.stringify(answers).length > MAX_ANSWERS_JSON_CHARS
  ) {
    throw new TeachingPackageError('INVALID_REQUEST', 'answers must be a small JSON object');
  }
  const attemptId = optionalId(ctx.body.attemptId, 'attemptId');
  // GTP fix-plan V1.1 B4 (K2): `submissionKey` and a retake's `supersedesSubmissionKey`.
  const lineage = lineageFields(ctx.body);
  return getKafuoIntegrationClient().gradeLearnerStageQuiz({
    ...ctx.scope,
    answers: answers as Record<string, unknown>,
    ...(attemptId ? { attemptId } : {}),
    ...lineage,
  });
}
