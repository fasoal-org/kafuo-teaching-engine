/**
 * POST /api/teaching-packages/[id]/activity-grades — GTP DG5-WP4 T3: evaluate one learner
 * response to an in-slide `activity` against the stored scene of EXACTLY this version.
 *
 * Service-to-service only (Kafuo Backend), exactly like `quiz-grades`: Kafuo authorizes the
 * student, their own teaching session and its PINNED version, then forwards identifiers
 * and the response. TE evaluates against its own stored action; the key never leaves this
 * process. Stateless and idempotent. Formative evidence only.
 *
 * Body: `{ tenantContext: { tenantId }, sceneId, activityId, response: string | null,
 *   reveal?: boolean, learner?: { learningItemId, studentRef } }`
 * GTP fix-plan V1.1 C-review m7 (additive): with `learner`, the grader reads that learner's
 * releases and holds exactly what the delivery holds (a released scene grades whole and its
 * proof's explanation comes back); without it nothing is released (fail closed).
 * `200 LearnerActivityGrade` · `404 NOT_FOUND | ACTIVITY_NOT_FOUND` ·
 * `409 TEACHING_PACKAGE_NOT_APPROVED` · `422 INVALID_REQUEST | STAGE_NOT_LIVE`.
 *
 * GTP DG5 (additive, service-only): the 200 body always carries `evaluation` (the
 * activity's `ack` | `deterministic` | `graded`; the backend counts `ack` as 0/0), and, for a
 * `graded` response kept `pending_review` with a model answer, `gradingContext
 * { kind: 'activity_open', questionText, modelAnswer, guideAnswerKind }` (each text at most
 * 4000 characters) for the backend's short-answer grader (T3, R-265). GTP fix-plan V1.1 C1
 * (K7): only a graded activity bound to a teacher-guide item has one; `modelAnswer` is that
 * item's guide answer and `guideAnswerKind` its kind (`proof` | `possible`). C-review m5: an
 * unbound graded activity is `not_gradable`, with no context. The backend never returns or
 * stores it.
 */
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';

import { isTeachingPackageApiConfigured } from '@/lib/config/feature-flags';
import { getServerPersistenceProvider } from '@/lib/persistence/server-provider';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import {
  gradeLearnerActivity,
  parseActivityResponse,
} from '@/lib/server/teaching-package/learner-activity';
import {
  parseTenantContext,
  readJsonObject,
  teachingPackageErrorResponse,
} from '@/lib/server/teaching-package/route-helpers';
import { authenticateServiceRequest } from '@/lib/server/teaching-package/service-auth';
import { describeErrorSafely } from '@/lib/server/teaching-package/safe-error';

export const runtime = 'nodejs';

const nonEmpty = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== '' && value.length <= 200;

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isTeachingPackageApiConfigured()) return new Response('Not found', { status: 404 });
  try {
    authenticateServiceRequest(req);
    const { id } = await params;
    const body = await readJsonObject(req);
    if (!body)
      throw new TeachingPackageError('INVALID_REQUEST', 'request body must be a JSON object');
    const tenantId = parseTenantContext(body);
    if (!nonEmpty(body.sceneId) || !nonEmpty(body.activityId)) {
      throw new TeachingPackageError(
        'INVALID_REQUEST',
        'sceneId and activityId must be non-empty strings',
      );
    }
    const learner = body.learner as Record<string, unknown> | undefined;
    if (
      learner !== undefined &&
      (!learner ||
        typeof learner !== 'object' ||
        !nonEmpty(learner.learningItemId) ||
        !nonEmpty(learner.studentRef))
    ) {
      throw new TeachingPackageError(
        'INVALID_REQUEST',
        'learner must carry non-empty learningItemId and studentRef',
      );
    }
    const { pool } = await getServerPersistenceProvider(process.env.DATABASE_URL ?? '');
    const result = await gradeLearnerActivity(pool, {
      versionId: id,
      tenantId,
      sceneId: body.sceneId,
      activityId: body.activityId,
      response: parseActivityResponse(body.response),
      reveal: body.reveal === true,
      ...(learner
        ? {
            learner: {
              learningItemId: learner.learningItemId as string,
              studentRef: learner.studentRef as string,
            },
          }
        : {}),
    });
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const mapped = teachingPackageErrorResponse(error);
    if (mapped) return mapped;
    // Never log the body: it carries the learner's response.
    console.error('TeachingPackages internal error', JSON.stringify(describeErrorSafely(error)));
    return NextResponse.json(
      { error: { code: 'INTERNAL_ERROR', message: 'failed to grade the activity' } },
      { status: 500 },
    );
  }
}
