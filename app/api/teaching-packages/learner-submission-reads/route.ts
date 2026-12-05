/**
 * POST /api/teaching-packages/learner-submission-reads — GTP fix-plan V1.1 B3 (K3): a TE web
 * learner reads one of its own submissions back by key (result recovery after a reload, the
 * explanation when the learner opens it, "see that attempt" after a lineage refusal). The
 * backend's session-scoped read (`learner-submission-reads`) is called signed with the cookie
 * grant's own scope; nothing in the body chooses whose submission is read.
 *
 * Body `{ stageId, versionId?, sceneId, submissionKey, activityId?, learnerKey }` (an
 * activity's attempt with `activityId`; the quiz scene's attempt without); learner grant
 * cookie for exactly that Stage; header `x-kafuo-client-capabilities` with
 * `attempt_release_v1`. `200 { recordState, superseded, currentSubmissionKey, grade, outcome }`
 * (the backend's facts; the explanation projected under the CURRENT release rules, never for a
 * superseded attempt). Its refusals pass through (404 `teaching_stage_submission_unknown`).
 * `no-store`; stores nothing.
 */
import type { NextRequest } from 'next/server';

import { ATTEMPT_RELEASE_CAPABILITY } from '@/lib/server/teaching-package/attempt-release';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import {
  optionalId,
  runLearnerStage,
  withNoStore,
  type LearnerStageContext,
} from '@/lib/server/teaching-package/learner-stage-routes';
import { withLearnerGrant } from '@/lib/server/tutor/guards';
import { getKafuoIntegrationClient } from '@/lib/server/tutor/kafuo-integration-client';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  return withNoStore(
    await withLearnerGrant(req, (request, guard) =>
      runLearnerStage(request, guard, ATTEMPT_RELEASE_CAPABILITY, readSubmission),
    ),
  );
}

async function readSubmission(ctx: LearnerStageContext): Promise<unknown> {
  const submissionKey = optionalId(ctx.body.submissionKey, 'submissionKey');
  if (!submissionKey) {
    throw new TeachingPackageError('INVALID_REQUEST', 'submissionKey must be a non-empty string');
  }
  const activityId = optionalId(ctx.body.activityId, 'activityId');
  return getKafuoIntegrationClient().readLearnerSubmission({
    ...ctx.scope,
    submissionKey,
    ...(activityId ? { activityId } : {}),
  });
}
