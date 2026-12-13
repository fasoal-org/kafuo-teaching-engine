import type { NextRequest } from 'next/server';
import { ACTIVITY_CAPABILITY } from '@/lib/delivery/interactive-compatibility';
import { runLearnerStage, withNoStore } from '@/lib/server/teaching-package/learner-stage-routes';
import { withLearnerGrant } from '@/lib/server/tutor/guards';
import { getKafuoIntegrationClient } from '@/lib/server/tutor/kafuo-integration-client';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  return withNoStore(
    await withLearnerGrant(req, (request, guard) =>
      runLearnerStage(request, guard, ACTIVITY_CAPABILITY, ({ scope }) =>
        getKafuoIntegrationClient().lessonRewards(scope),
      ),
    ),
  );
}
