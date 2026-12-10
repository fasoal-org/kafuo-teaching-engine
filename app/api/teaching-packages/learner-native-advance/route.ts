import type { NextRequest } from 'next/server';

import { WHITEBOARD_SENTENCE_HOLD_CAPABILITY } from '@/lib/delivery/whiteboard-episode-capability';
import { isLearnerSessionRef } from '@/lib/server/teaching-package/editor-grant';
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

const REQUEST_FIELDS = new Set([
  'stageId',
  'sceneId',
  'versionId',
  'learnerKey',
  'expectedVersion',
  'idempotencyKey',
  'activeHoldActionId',
  'autoPause',
]);

export async function POST(req: NextRequest) {
  if (process.env.TEACHING_ENGINE_WHITEBOARD_STAFF_PREVIEW_QUALIFIED !== 'true')
    return withNoStore(new Response('Not found', { status: 404 }));

  return withNoStore(
    await withLearnerGrant(req, (request, guard) =>
      runLearnerStage(request, guard, WHITEBOARD_SENTENCE_HOLD_CAPABILITY, advance),
    ),
  );
}

async function advance({ body, grant, scope, stageId }: LearnerStageContext) {
  const { learnerRef } = grant;
  if (!isLearnerSessionRef(learnerRef))
    throw new TeachingPackageError('NOT_FOUND', 'no native learner session for this stage');

  if (Object.keys(body).some((key) => !REQUEST_FIELDS.has(key)))
    throw new TeachingPackageError('INVALID_REQUEST', 'unexpected native advance field');

  const { expectedVersion, autoPause } = body;
  const idempotencyKey = optionalId(body.idempotencyKey, 'idempotencyKey');
  const activeHoldActionId =
    body.activeHoldActionId === null
      ? null
      : optionalId(body.activeHoldActionId, 'activeHoldActionId');
  if (
    typeof expectedVersion !== 'number' ||
    !Number.isSafeInteger(expectedVersion) ||
    expectedVersion < 1 ||
    !idempotencyKey ||
    activeHoldActionId === undefined ||
    (autoPause !== undefined &&
      (activeHoldActionId === null || (autoPause !== 'arrive' && autoPause !== 'resume')))
  )
    throw new TeachingPackageError('INVALID_REQUEST', 'invalid native advance cursor');

  const checkpoint = await getKafuoIntegrationClient().advanceLearnerNativeEpisode({
    ...scope,
    stageId,
    learnerRef,
    expectedVersion,
    idempotencyKey,
    activeHoldActionId,
    ...(autoPause !== undefined && { autoPause }),
  });
  return { checkpoint };
}
