/**
 * POST /api/teaching-packages/generate — start an initial or regeneration
 * attempt (§11). `generation` is exactly `GenerateClassroomInput`: parsed with
 * the same field list `app/api/generate-classroom/route.ts` accepts and handed
 * field-for-field to `generateClassroom` IN MEMORY. Never persisted: the
 * attempt row stores only the lightweight `GenerationInputSnapshot` derived
 * from the request. `versionId` supplied ⇒ regeneration. Answers `202
 * { attempt }`; the runner is scheduled with `after()`.
 */
import { after, type NextRequest } from 'next/server';
import { NextResponse } from 'next/server';

import { isTeachingPackageApiConfigured } from '@/lib/config/feature-flags';
import { getServerPersistenceProvider } from '@/lib/persistence/server-provider';
import type { GenerateClassroomInput } from '@/lib/server/classroom-generation';
import {
  startGenerationAttempt,
  type StartGenerationAttemptRequest,
} from '@/lib/server/teaching-package/generation';
import {
  assertConfiguredGenerationRouteAvailable,
  assertConfiguredTtsRouteAvailable,
  buildKafuoStartRequest,
  parseKafuoGenerationRequest,
  resolvedTeachingModeOf,
  teachingModeEchoOf,
} from '@/lib/server/teaching-package/kafuo-request';
import { assertWhiteboardModelForMode } from '@/lib/server/teaching-package/development-visual-actions';
import { assertKafuoFlowWithoutGames } from '@/lib/server/teaching-package/kafuo-game-deferral';
import { readAttemptByRequestId } from '@/lib/persistence/teaching-package';
import {
  resolveOriginalRoutePin,
  routePinEchoOf,
} from '@/lib/server/teaching-package/original-route-pin';
import { runGenerationAttempt } from '@/lib/server/teaching-package/generation-runner';
import {
  readJsonObject,
  teachingPackageErrorResponse,
} from '@/lib/server/teaching-package/route-helpers';
import { authenticateServiceRequest } from '@/lib/server/teaching-package/service-auth';
import { describeErrorSafely } from '@/lib/server/teaching-package/safe-error';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import {
  isSubjectCode,
  POLICY_VERSION,
  readRoutingMode,
} from '@/lib/server/teaching-model/subject-policy';
import { LEGACY_TENANT_ID, type GenerationExecutionInput } from '@/lib/types/teaching-package';

export const runtime = 'nodejs';
export const maxDuration = 30;

/** The same field list /api/generate-classroom accepts — nothing whitelisted away. */
function parseGenerationInput(raw: Record<string, unknown>): GenerationExecutionInput {
  const body = raw as Partial<GenerateClassroomInput>;
  const generation: GenerateClassroomInput = {
    requirement: body.requirement || '',
    ...(body.pdfContent ? { pdfContent: body.pdfContent } : {}),
    ...(body.enableWebSearch != null ? { enableWebSearch: body.enableWebSearch } : {}),
    ...(body.webSearchProviderId ? { webSearchProviderId: body.webSearchProviderId } : {}),
    ...(body.webSearchApiKey ? { webSearchApiKey: body.webSearchApiKey } : {}),
    ...(body.webSearchModelId ? { webSearchModelId: body.webSearchModelId } : {}),
    ...(body.baiduSubSources ? { baiduSubSources: body.baiduSubSources } : {}),
    ...(body.enableImageGeneration != null
      ? { enableImageGeneration: body.enableImageGeneration }
      : {}),
    ...(body.enableVideoGeneration != null
      ? { enableVideoGeneration: body.enableVideoGeneration }
      : {}),
    ...(body.enableTTS != null ? { enableTTS: body.enableTTS } : {}),
    ...(body.agentMode ? { agentMode: body.agentMode } : {}),
  };
  return generation;
}

export async function POST(req: NextRequest) {
  if (!isTeachingPackageApiConfigured()) return new Response('Not found', { status: 404 });
  try {
    authenticateServiceRequest(req);
    const body = await readJsonObject(req);
    if (!body) {
      throw new TeachingPackageError('INVALID_REQUEST', 'request body must be a JSON object');
    }
    const learningItem = body.learningItem as Record<string, unknown> | undefined;
    const teachingModel = body.teachingModel as Record<string, unknown> | undefined;
    if (!learningItem || typeof learningItem !== 'object') {
      throw new TeachingPackageError('INVALID_REQUEST', 'learningItem must be an object');
    }
    if (!teachingModel || typeof teachingModel !== 'object') {
      throw new TeachingPackageError('INVALID_REQUEST', 'teachingModel must be an object');
    }
    if (typeof body.actorRef !== 'string') {
      throw new TeachingPackageError('ACTOR_REQUIRED', 'actorRef must be a string');
    }
    if (!body.generation || typeof body.generation !== 'object') {
      throw new TeachingPackageError('INVALID_REQUEST', 'generation must be an object');
    }

    // Tenant resolution (plan §4.1.3): a Kafuo-shaped body (carrying
    // `contentResource`) MUST carry `tenantContext.tenantId`; the legacy body
    // shape maps explicitly to the `__legacy__` namespace. There is no env
    // toggle and no tenant-less path.
    const isKafuoShaped =
      body.contentResource !== undefined && typeof body.contentResource === 'object';

    if (isKafuoShaped) {
      // The structured Kafuo path (FRD §9.2): parse/validate fully, compute
      // the semantic digest, snapshot the secret-free lineage, and hand the
      // runner the Kafuo context — whose `contentResource.url` lives in
      // memory only from here on.
      const { request, aggregate } = parseKafuoGenerationRequest(body);
      let { start, kafuo } = buildKafuoStartRequest(request, aggregate);
      // Subject routing (Kafuo R1 contracts §6, AMB-04): under
      // TEACHING_SUBJECT_ROUTING=enforced an unrouted subject — `code: null`
      // from the Backend, or a code outside the policy table — is refused
      // HERE, 422 and non-retryable, before any attempt row exists. The
      // runner re-checks against the registry, but an operator must see the
      // refusal on the request, not as a failed attempt.
      if (readRoutingMode() === 'enforced' && !isSubjectCode(kafuo.subjectCode)) {
        throw new TeachingPackageError(
          'SUBJECT_ROUTE_UNAVAILABLE',
          kafuo.subjectCode === null
            ? 'learningItem.subjectOffering.code is required: the subject has no routing key, so no teaching model route exists for it'
            : `learningItem.subjectOffering.code ${JSON.stringify(kafuo.subjectCode)} is not in the routing policy ${POLICY_VERSION}`,
          { subjectCode: kafuo.subjectCode, subjectOffering: kafuo.subjectOffering },
        );
      }
      // Kafuo Release 1 defers generated games: a flow that requires or allows
      // a game is refused HERE, 422 and non-retryable, before any attempt row.
      assertKafuoFlowWithoutGames(request.teachingModel, 'generate');
      assertWhiteboardModelForMode(
        resolvedTeachingModeOf(request.teachingMode),
        request.teachingModel,
      );
      // A superadmin-configured narration route (plan D-7): its provider must
      // be keyed and enabled on this server NOW, or the request is refused
      // before any attempt row. The parser already refused an unknown
      // provider/voice or a language mismatch (TTS_ROUTE_INVALID).
      assertConfiguredTtsRouteAvailable(kafuo);
      // A superadmin-configured generation model route (teaching-generation-
      // model-admin-config-plan-2026-11-18 D-11): both models must be keyed on
      // this server NOW, or the request is refused before any attempt row. The
      // parser already refused a model outside the catalogue, a thinking value
      // it does not offer, primary = fallback, or a bad settingKey
      // (GENERATION_ROUTE_INVALID).
      assertConfiguredGenerationRouteAvailable(kafuo);
      const { pool } = await getServerPersistenceProvider(process.env.DATABASE_URL ?? '');
      // "Regenerate as the original" (plan D-18): the version's producing attempt's
      // route replaces any route, refused before any attempt row when it cannot run.
      // A transport replay of an attempt already admitted under this requestId is
      // answered with that attempt (startGenerationAttempt's own replay), never re-pinned:
      // the pin could no longer resolve once the attempt it made became the producing one.
      const replayed =
        kafuo.routePin && request.requestId
          ? await readAttemptByRequestId(pool, aggregate, request.requestId)
          : null;
      const pinned = replayed ? null : await resolveOriginalRoutePin(pool as never, kafuo);
      if (pinned) {
        kafuo = pinned.kafuo;
        start = { ...start, routePin: pinned.routePin };
      }
      if (body.sourceReplacement !== undefined) {
        const replacement = body.sourceReplacement as Record<string, unknown> | null;
        if (
          body.isSuperadmin !== true ||
          body.resumeFailedAttemptId !== undefined ||
          resolvedTeachingModeOf(kafuo.teachingMode) !== 'whiteboard' ||
          typeof replacement?.attemptId !== 'string' ||
          !/^tpa-[a-zA-Z0-9_-]{12}$/.test(replacement.attemptId) ||
          typeof replacement.revision !== 'number' ||
          !Number.isSafeInteger(replacement.revision) ||
          replacement.revision < 0
        ) {
          throw new TeachingPackageError('INVALID_REQUEST', 'Invalid source review replacement');
        }
        start = {
          ...start,
          sourceReplacement: { attemptId: replacement.attemptId, revision: replacement.revision },
        };
      }
      if (body.resumeFailedAttemptId !== undefined) {
        if (
          typeof body.resumeFailedAttemptId !== 'string' ||
          !/^tpa-[a-zA-Z0-9_-]{12}$/.test(body.resumeFailedAttemptId) ||
          resolvedTeachingModeOf(kafuo.teachingMode) !== 'whiteboard'
        ) {
          throw new TeachingPackageError(
            'INVALID_REQUEST',
            'Expected a failed whiteboard attempt ID',
          );
        }
        start = { ...start, resumeFailedAttemptId: body.resumeFailedAttemptId };
      }
      const { attempt, execution, created, recoverQueued } = await startGenerationAttempt(
        pool,
        start,
        ...(start.sourceReplacement ? ([kafuo] as const) : []),
      );
      if (recoverQueued && kafuo.routePin) {
        const original = await resolveOriginalRoutePin(pool as never, kafuo);
        if (
          !original ||
          original.routePin.sourceAttemptId !== attempt.inputSnapshot.routePin?.sourceAttemptId
        )
          throw new TeachingPackageError(
            'ORIGINAL_ROUTE_UNAVAILABLE',
            'The original route has changed',
          );
        kafuo = original.kafuo;
      }
      if (created || recoverQueued) after(() => runGenerationAttempt(attempt.id, execution, kafuo));
      // D-18: an honoured pin is echoed from the attempt's own snapshot (a replay too), so
      // a Backend that sent one can tell this Teaching Engine from one that ignored it.
      const routePinEcho = routePinEchoOf(attempt);
      // Whiteboard Teaching Mode plan v1.2 S1 (WB-C01, K-02): the requested `teachingMode`
      // is echoed as sent, from the attempt's own snapshot (a replay too). The Backend
      // records no command whose 202 lacks it. No mode ⇒ no key: today's 202.
      const teachingModeEcho = teachingModeEchoOf(attempt);
      return NextResponse.json(
        {
          attempt,
          ...(routePinEcho ? { routePin: routePinEcho } : {}),
          ...(teachingModeEcho ? { teachingMode: teachingModeEcho } : {}),
        },
        { status: 202 },
      );
    }

    const tenantId = LEGACY_TENANT_ID;

    const request: StartGenerationAttemptRequest = {
      tenantId,
      // Types are `unknown` here on purpose: startGenerationAttempt validates
      // every field and answers with the exact error codes.
      learningItem: {
        type: learningItem.type,
        id: learningItem.id,
      } as StartGenerationAttemptRequest['learningItem'],
      teachingModel: {
        key: teachingModel.key,
        version: teachingModel.version,
      } as StartGenerationAttemptRequest['teachingModel'],
      ...(Array.isArray(body.learningObjectives)
        ? { learningObjectives: body.learningObjectives }
        : {}),
      ...(Array.isArray(body.contentUnitRefs) ? { contentUnitRefs: body.contentUnitRefs } : {}),
      ...(Array.isArray(body.sourceRefs) ? { sourceRefs: body.sourceRefs } : {}),
      ...(body.generationContext && typeof body.generationContext === 'object'
        ? { generationContext: body.generationContext as Record<string, unknown> }
        : {}),
      generation: parseGenerationInput(body.generation as Record<string, unknown>),
      ...(typeof body.versionId === 'string' ? { versionId: body.versionId } : {}),
      actorRef: body.actorRef,
      ...(typeof body.requestId === 'string' ? { requestId: body.requestId } : {}),
    };

    const { pool } = await getServerPersistenceProvider(process.env.DATABASE_URL ?? '');
    const { attempt, execution, created, recoverQueued } = await startGenerationAttempt(
      pool,
      request,
    );

    if (created || recoverQueued) after(() => runGenerationAttempt(attempt.id, execution));

    // The 202 body echoes the attempt (snapshot) — never the execution input.
    return NextResponse.json({ attempt }, { status: 202 });
  } catch (error) {
    const mapped = teachingPackageErrorResponse(error);
    if (mapped) return mapped;
    console.error('TeachingPackages internal error', JSON.stringify(describeErrorSafely(error)));
    return NextResponse.json(
      { error: { code: 'INTERNAL_ERROR', message: 'failed to start generation' } },
      { status: 500 },
    );
  }
}
