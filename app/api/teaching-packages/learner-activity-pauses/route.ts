/**
 * POST /api/teaching-packages/learner-activity-pauses — GTP V1.1 P2 (GT-01d, owner matrix
 * d-22/d-27; owner ruling 6 Dec: "Teaching Engine always starts pause").
 *
 * Body `{ stageId, versionId?, sceneId, activityId, learnerKey }`; learner grant cookie for
 * exactly that Stage; header `x-kafuo-client-capabilities` with `attempt_release_v1`.
 * The activity must be a pause-gated held `slide_try` (non-Math or unknown-subject / SECTION)
 * on this Stage; `pauseSeconds` (integer 1..600) is derived SERVER-SIDE from the stored
 * Scene's authored `pause` action (never client-supplied) and forwarded signed to Kafuo's
 * `POST /learner-activity-pauses`. First write wins on the backend; `Cache-Control: no-store`.
 */
import type { NextRequest } from 'next/server';

import {
  ATTEMPT_RELEASE_CAPABILITY,
  showSolutionAfterPause,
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

/** Fallback pause window (seconds) when a `slide_try` has a speech cue without a `pause` action. */
const DEFAULT_PAUSE_SECONDS = 10;
const MIN_PAUSE_SECONDS = 1;
const MAX_PAUSE_SECONDS = 600;

function pauseSecondsOfScene(scene: { actions?: unknown }): number {
  const actions = Array.isArray(scene.actions) ? scene.actions : [];
  for (const raw of actions) {
    const action = raw as {
      type?: unknown;
      durationMs?: unknown;
      durationSeconds?: unknown;
    } | null;
    if (!action || action.type !== 'pause') continue;
    if (
      typeof action.durationMs === 'number' &&
      Number.isFinite(action.durationMs) &&
      action.durationMs > 0
    ) {
      return Math.min(
        MAX_PAUSE_SECONDS,
        Math.max(MIN_PAUSE_SECONDS, Math.ceil(action.durationMs / 1000)),
      );
    }
    if (
      typeof action.durationSeconds === 'number' &&
      Number.isFinite(action.durationSeconds) &&
      action.durationSeconds > 0
    ) {
      return Math.min(
        MAX_PAUSE_SECONDS,
        Math.max(MIN_PAUSE_SECONDS, Math.ceil(action.durationSeconds)),
      );
    }
  }
  return DEFAULT_PAUSE_SECONDS;
}

export async function POST(req: NextRequest) {
  return withNoStore(
    await withLearnerGrant(req, (request, guard) =>
      runLearnerStage(request, guard, ATTEMPT_RELEASE_CAPABILITY, startActivityPause),
    ),
  );
}

async function startActivityPause(ctx: LearnerStageContext): Promise<unknown> {
  const activityId = optionalId(ctx.body.activityId, 'activityId');
  if (!activityId) {
    throw new TeachingPackageError('INVALID_REQUEST', 'activityId must be a non-empty string');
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
  if (!held || !showSolutionAfterPause(held.activityClass, set.subjectCode)) {
    throw new TeachingPackageError('NOT_FOUND', 'no such pause-gated held activity');
  }
  const pauseSeconds = pauseSecondsOfScene(learner.scene);
  return getKafuoIntegrationClient().recordActivityPause({
    ...ctx.scope,
    activityId: held.activityId,
    pauseSeconds,
  });
}
