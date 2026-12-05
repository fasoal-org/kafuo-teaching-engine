/**
 * GTP DG5 T5 (d-6, TE half): the TE web player as a capable learner client. Three learner
 * routes forward, signed, to the Kafuo Backend's learner-stage routes (C3–C5), so a TE web
 * learner can ask for "show solution", record an in-slide activity outcome and have a stage
 * quiz graded and recorded, as the mobile app does through its own student routes.
 *
 * Every route:
 * - runs `withLearnerGrant` and `forStage(stageId)` (a Stage the cookie holds no learner
 *   grant for reads like an absent anchor: 404), then `evaluateLearnerGrantAccess` (the
 *   student scope; `studentRef` is mandatory on the backend);
 * - requires the client capability header (`x-kafuo-client-capabilities`): a declaration of
 *   compatibility, never authorization; it is also a non-simple header, so a cross-site
 *   page cannot send these POSTs without a preflight;
 * - answers `Cache-Control: no-store` on every outcome;
 * - never logs the request body (it carries the learner's response or answers).
 *
 * The backend's refusals pass through with their status and `error.code`; a backend 5xx or
 * transport failure is a retryable 503.
 */
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';

import { parseClientCapabilities } from '@/lib/delivery/visual-action-compatibility';
import { readVersion } from '@/lib/persistence/teaching-package';
import { allowsDevelopmentVisualActions } from '@/lib/server/teaching-package/development-visual-actions';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import { requireLearnerAudience } from '@/lib/server/teaching-package/learner-audience';
import { readJsonObject } from '@/lib/server/teaching-package/route-helpers';
import type { LearnerGrantContext, VerifiedLearnerGrant } from '@/lib/server/tutor/guards';
import {
  isKafuoIntegrationConfigured,
  isKafuoUnreachableError,
  KafuoIntegrationError,
  type LearnerStageScope,
} from '@/lib/server/tutor/kafuo-integration-client';
import {
  evaluateLearnerGrantAccess,
  learnerDeliveryError,
} from '@/lib/server/tutor/learner-access';
import { CLIENT_CAPABILITIES_HEADER } from '@/lib/server/teaching-package/attempt-release';
import { resolveTutorRuntimeDeps } from '@/lib/server/tutor/runtime-deps';
import type { TutorRuntimeDeps } from '@/lib/server/tutor/runtime-deps';

const NO_STORE = 'no-store';

/** GTP fix-plan V1.1 B2: the refusal of a post bound to another learner than the cookie's. */
export const LEARNER_CHANGED_CODE = 'learner_changed';

export interface LearnerStageContext {
  grant: VerifiedLearnerGrant;
  /** The signed calls' scope for this scene (the student's own, from the access check). */
  scope: LearnerStageScope;
  body: Record<string, unknown>;
  stageId: string;
  deps: TutorRuntimeDeps;
}

const id = (value: unknown, name: string): string => {
  if (typeof value !== 'string' || value.trim() === '' || value.length > 200) {
    throw new TeachingPackageError('INVALID_REQUEST', `${name} must be a non-empty string`);
  }
  return value;
};

/** An optional short string field; `undefined` when absent. */
export function optionalId(value: unknown, name: string): string | undefined {
  return value === undefined || value === null ? undefined : id(value, name);
}

/**
 * GTP fix-plan V1.1 B4 (K2): a retake's lineage fields. `supersedesSubmissionKey` is valid
 * only beside the retake's own `submissionKey` (else 400, nothing called); a self-supersede
 * is left to the backend (422 `teaching_stage_supersedes_unknown`).
 */
export function lineageFields(body: Record<string, unknown>): {
  submissionKey?: string;
  supersedesSubmissionKey?: string;
} {
  const submissionKey = optionalId(body.submissionKey, 'submissionKey');
  const supersedesSubmissionKey = optionalId(
    body.supersedesSubmissionKey,
    'supersedesSubmissionKey',
  );
  if (supersedesSubmissionKey && !submissionKey) {
    throw new TeachingPackageError(
      'INVALID_REQUEST',
      'supersedesSubmissionKey needs the retake’s own submissionKey',
    );
  }
  return {
    ...(submissionKey ? { submissionKey } : {}),
    ...(supersedesSubmissionKey ? { supersedesSubmissionKey } : {}),
  };
}

/** Every outcome of a learner-stage route, the guard's own refusals included. */
export function withNoStore(response: Response): Response {
  response.headers.set('Cache-Control', NO_STORE);
  return response;
}

/**
 * The backend's refusal as this route's answer (status and code kept; never the body).
 * GTP remediation I-1 (D2): its `recordState` is relayed when it carries one. Retryable with
 * the same key: 409 `teaching_stage_quiz_in_progress` (another request is grading the same
 * key) and, challenge fix 2 (the backend's meaning, `6424ab7f`), the uncertain refusal (409
 * `teaching_stage_quiz_outcome_uncertain`, `recordState: 'uncertain'`: a slow worker may still
 * finish, so a same-key retry can resolve it to recorded). Every other refusal stays
 * definitive.
 */
function kafuoErrorResponse(error: unknown): Response | null {
  if (error instanceof KafuoIntegrationError) {
    const status = error.status >= 400 && error.status < 500 ? error.status : 502;
    const recordState = typeof error.recordState === 'string' ? error.recordState : null;
    // GTP fix-plan V1.1 B4 (K2): the lineage's newest key on 409 already_superseded.
    const currentSubmissionKey =
      typeof error.currentSubmissionKey === 'string' ? error.currentSubmissionKey : null;
    return NextResponse.json(
      {
        error: {
          code: error.code ?? 'learner_stage_refused',
          ...(recordState !== null ? { recordState } : {}),
          ...(currentSubmissionKey !== null ? { currentSubmissionKey } : {}),
          retryable:
            error.code === 'teaching_stage_quiz_in_progress' ||
            error.code === 'teaching_stage_quiz_outcome_uncertain' ||
            recordState === 'uncertain',
        },
      },
      { status },
    );
  }
  if (isKafuoUnreachableError(error)) {
    return NextResponse.json(
      { error: { code: 'learner_stage_unavailable', retryable: true } },
      { status: 503, headers: { 'Retry-After': '5' } },
    );
  }
  return null;
}

/**
 * GTP remediation GT-09: server-side admission. These routes serve only a grant whose pinned
 * version (read in the grant's own tenant) is a new-content Teaching Model version (g5.v16,
 * `allowsDevelopmentVisualActions`); a learner on an existing package reads like an absent
 * anchor (404) whatever capability it declares. A version that cannot be read is a retryable
 * 503, never admission. Uses the existing version row and grant only (no flag).
 *
 * GTP fix-plan V1.1 A1a (owner ruling S-1): on that g5.v16 version only a learner grant with
 * the signed `audience: 'staff_preview'` claim is admitted (`requireLearnerAudience`, the one
 * decision every learner path uses); any other learner grant is the same 404.
 */
async function requireNewContentVersion(
  deps: TutorRuntimeDeps,
  grant: VerifiedLearnerGrant,
): Promise<void> {
  let version: Awaited<ReturnType<typeof readVersion>>;
  try {
    version = await readVersion(deps.pool, grant.versionId, { tenantId: grant.tenantId });
  } catch {
    throw new TeachingPackageError(
      'LEARNER_ACCESS_UNAVAILABLE',
      'the learner stage service is not available; try again shortly',
      { retryAfterS: 5 },
    );
  }
  if (!version || !allowsDevelopmentVisualActions(version.teachingModel)) {
    throw new TeachingPackageError('NOT_FOUND', 'no learner stage route for this version');
  }
  requireLearnerAudience(grant, version.teachingModel.version);
}

/**
 * The body of one learner-stage route, run INSIDE the route's own `withLearnerGrant`:
 * capability, Stage grant, access scope, then `act`. The route wraps the guard's answer
 * in {@link withNoStore}.
 */
export async function runLearnerStage(
  request: NextRequest,
  guard: LearnerGrantContext,
  capability: string,
  act: (ctx: LearnerStageContext) => Promise<unknown>,
  options: { resolveDeps?: () => Promise<TutorRuntimeDeps> } = {},
): Promise<Response> {
  if (!parseClientCapabilities(request.headers.get(CLIENT_CAPABILITIES_HEADER)).has(capability)) {
    throw new TeachingPackageError(
      'INVALID_REQUEST',
      `this route requires the ${capability} client capability`,
    );
  }
  const body = await readJsonObject(request);
  if (!body) {
    throw new TeachingPackageError('INVALID_REQUEST', 'request body must be a JSON object');
  }
  const stageId = id(body.stageId, 'stageId');
  // A Stage the cookie holds no learner grant for reads like an absent anchor.
  if (!guard.grants.some((grant) => grant.stageId === stageId)) {
    throw new TeachingPackageError('NOT_FOUND', 'no learner anchor for this stage');
  }
  const grant = guard.forStage(stageId);
  if (body.versionId !== undefined && body.versionId !== grant.versionId) {
    throw new TeachingPackageError('NOT_FOUND', 'no learner anchor for this version');
  }
  const sceneId = id(body.sceneId, 'sceneId');
  const deps = await (options.resolveDeps ?? resolveTutorRuntimeDeps)();
  await requireNewContentVersion(deps, grant);
  // GTP fix-plan V1.1 B2 (M03): the post carries the learnerKey of the per-Stage grant its
  // panel was mounted with (from stage-meta). A missing or different key means the browser's
  // learner changed since then (sign-out/in, another tab, a replaced grant): refused, nothing
  // recorded. The field can only refuse; the record is still written under the cookie grant.
  if (body.learnerKey !== grant.learnerKey) {
    return NextResponse.json(
      { error: { code: LEARNER_CHANGED_CODE, retryable: false } },
      { status: 409 },
    );
  }
  const access = await evaluateLearnerGrantAccess(grant, { pool: deps.pool });
  const refused = learnerDeliveryError(access);
  if (refused) throw refused;
  if (access.kind !== 'allowed' || !access.scope || !isKafuoIntegrationConfigured()) {
    throw new TeachingPackageError(
      'LEARNER_ACCESS_UNAVAILABLE',
      'the learner stage service is not available; try again shortly',
      { retryAfterS: 5 },
    );
  }
  const scope: LearnerStageScope = {
    tenantId: access.scope.tenantId,
    learningItemId: access.scope.learningItemId,
    versionId: grant.versionId,
    studentRef: access.scope.studentRef,
    sceneId,
  };
  try {
    const result = await act({ grant, scope, body, stageId, deps });
    return NextResponse.json(result);
  } catch (error) {
    const mapped = kafuoErrorResponse(error);
    if (mapped) return mapped;
    throw error;
  }
}
