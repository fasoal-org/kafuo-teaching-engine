/**
 * POST /api/teaching-packages/learner-activity-outcomes — GTP DG5 T5 (d-6): one in-slide
 * activity outcome of a TE web learner, forwarded signed to the backend (C3), which grades
 * it through the TE (C1) and records it (formative evidence only).
 *
 * Body `{ stageId, versionId?, sceneId, activityId, outcome: 'answered' | 'timed_out' |
 * 'skipped', response?, submissionKey?, supersedesSubmissionKey?, attemptId? }` (B4: a
 * retake's superseded key, only beside its own `submissionKey`); learner grant cookie for exactly
 * that Stage; header `x-kafuo-client-capabilities` with `activity_v1`.
 * `200 { sceneId, activityId, outcome, status, code, evidenceClass, explanation, feedback,
 * recorded, attemptId, retryable }`; the backend's refusals pass through. `no-store`; the
 * body (the learner's response) is never logged.
 */
import type { NextRequest } from 'next/server';

import { ACTIVITY_CAPABILITY } from '@/lib/delivery/interactive-compatibility';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import { MAX_ACTIVITY_RESPONSE_CHARS } from '@/lib/server/teaching-package/learner-activity';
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

const OUTCOMES = new Set(['answered', 'timed_out', 'skipped']);

export async function POST(req: NextRequest) {
  return withNoStore(
    await withLearnerGrant(req, (request, guard) =>
      runLearnerStage(request, guard, ACTIVITY_CAPABILITY, recordOutcome),
    ),
  );
}

async function recordOutcome(ctx: LearnerStageContext): Promise<unknown> {
  const activityId = optionalId(ctx.body.activityId, 'activityId');
  const outcome = ctx.body.outcome;
  if (!activityId || typeof outcome !== 'string' || !OUTCOMES.has(outcome)) {
    throw new TeachingPackageError(
      'INVALID_REQUEST',
      'activityId must be a non-empty string and outcome answered, timed_out or skipped',
    );
  }
  const response = ctx.body.response;
  if (
    response !== undefined &&
    response !== null &&
    (typeof response !== 'string' || response.length > MAX_ACTIVITY_RESPONSE_CHARS)
  ) {
    throw new TeachingPackageError('INVALID_REQUEST', 'response must be a short string');
  }
  // GTP fix-plan V1.1 B4 (K2): `submissionKey` and a retake's `supersedesSubmissionKey`.
  const lineage = lineageFields(ctx.body);
  const attemptId = optionalId(ctx.body.attemptId, 'attemptId');
  return getKafuoIntegrationClient().recordActivityOutcome({
    ...ctx.scope,
    ...(ctx.grant.learnerRef && { learnerRef: ctx.grant.learnerRef }),
    activityId,
    outcome: outcome as 'answered' | 'timed_out' | 'skipped',
    ...(outcome === 'answered' && typeof response === 'string' ? { response } : {}),
    ...lineage,
    ...(attemptId ? { attemptId } : {}),
  });
}
