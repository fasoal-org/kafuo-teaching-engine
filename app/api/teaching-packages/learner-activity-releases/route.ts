/**
 * POST /api/teaching-packages/learner-activity-releases — GTP DG5 T5 (d-6): the TE web
 * learner's "show solution" (DEC-04 a), forwarded signed to the backend (C4).
 *
 * Body `{ stageId, versionId?, sceneId, activityId, idempotencyKey }`; learner grant cookie
 * for exactly that Stage; header `x-kafuo-client-capabilities` with `attempt_release_v1`.
 * The activity must be held on this Stage (the same held set as delivery and Help) with
 * `show_solution` among its release events (d-22: a MATH one-slide check); anything else is
 * a non-enumerating 404. `200 { sceneId, activityId, reason, releasedAt }`; the backend's
 * refusals pass through (`409 teaching_activity_requires_attempt`, …). `no-store`; the
 * body is never logged.
 */
import type { NextRequest } from 'next/server';

import {
  ATTEMPT_RELEASE_CAPABILITY,
  releaseEventsFor,
} from '@/lib/server/teaching-package/attempt-release';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import {
  cachedStageReleaseContext,
  stageHeldSet,
  type StageReleaseContext,
} from '@/lib/server/teaching-package/learner-attempt-hold';
import { readLearnerScene } from '@/lib/server/teaching-package/learner-scene';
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
      runLearnerStage(request, guard, ATTEMPT_RELEASE_CAPABILITY, releaseShownSolution),
    ),
  );
}

async function releaseShownSolution(ctx: LearnerStageContext): Promise<unknown> {
  const activityId = optionalId(ctx.body.activityId, 'activityId');
  const idempotencyKey = optionalId(ctx.body.idempotencyKey, 'idempotencyKey');
  if (!activityId || !idempotencyKey) {
    throw new TeachingPackageError(
      'INVALID_REQUEST',
      'activityId and idempotencyKey must be non-empty strings',
    );
  }
  const learner = await readLearnerScene(
    {
      pool: ctx.deps.pool,
      ...(ctx.deps.loadStageDocument ? { loadStageDocument: ctx.deps.loadStageDocument } : {}),
    },
    ctx.grant,
    { versionId: ctx.grant.versionId, stageId: ctx.stageId, sceneId: ctx.scope.sceneId },
  );
  let context: StageReleaseContext;
  try {
    context = await cachedStageReleaseContext(
      ctx.deps.pool,
      ctx.grant.versionId,
      ctx.grant.tenantId,
    );
  } catch {
    throw new TeachingPackageError(
      'SCENE_RUNTIME_UNAVAILABLE',
      'the scene cannot be read right now; retry',
    );
  }
  const stageSubject = (learner.document as { stage?: { subjectCode?: unknown } }).stage
    ?.subjectCode;
  const set = stageHeldSet(
    learner.document.scenes as never,
    context,
    typeof stageSubject === 'string' ? stageSubject : null,
  );
  const held = set.held.find(
    (activity) => activity.sceneId === ctx.scope.sceneId && activity.activityId === activityId,
  );
  if (!held || !releaseEventsFor(held.activityClass, set.subjectCode).includes('show_solution')) {
    throw new TeachingPackageError('NOT_FOUND', 'no such held activity');
  }
  return getKafuoIntegrationClient().showSolution({
    ...ctx.scope,
    activityId: held.activityId,
    activityClass: held.activityClass,
    idempotencyKey,
  });
}
