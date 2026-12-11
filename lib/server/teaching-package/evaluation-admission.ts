import { isAbsolute } from 'node:path';
import { readRoutingMode } from '@/lib/server/teaching-model/subject-policy';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import type { EvalSpendPin } from '@/lib/server/teaching-package/evaluation-spend';
import type { StartGenerationAttemptRequest } from '@/lib/server/teaching-package/generation';

const DATABASE_NAME = '/openmaic_wave3_lesson214';
const EVALUATION_ID = 'wave3-lesson-214-whiteboard-g5-v16-eval-01';
const CONFIG_ENV = 'WAVE3_LESSON214_EVALUATION';

function databaseUrl(env: NodeJS.ProcessEnv): URL | null {
  try {
    return new URL(env.DATABASE_URL ?? '');
  } catch {
    return null;
  }
}

export function isLesson214EvaluationLane(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env[CONFIG_ENV] !== undefined) return true;
  const db = databaseUrl(env);
  if (!db) return false;
  try {
    return decodeURIComponent(db.pathname) === DATABASE_NAME;
  } catch {
    return false;
  }
}

function invalidConfiguration(): never {
  throw new TeachingPackageError(
    'INTEGRATION_NOT_CONFIGURED',
    'Lesson 214 requires the isolated Engine database, artifact directory and reviewed evaluation pins',
  );
}

export function readLesson214EvaluationPins(
  env: NodeJS.ProcessEnv = process.env,
): (EvalSpendPin & { requestDigest: string; actorRef: string }) | null {
  if (!isLesson214EvaluationLane(env)) return null;

  const db = databaseUrl(env);
  if (
    !db ||
    !['postgresql:', 'postgres:'].includes(db.protocol) ||
    !['127.0.0.1', '[::1]'].includes(db.hostname) ||
    !db.port ||
    db.search ||
    db.pathname !== DATABASE_NAME ||
    !isAbsolute(env.OPENMAIC_CLASSROOMS_DIR ?? '') ||
    env.ASSET_S3_BUCKET ||
    readRoutingMode(env) !== 'enforced'
  ) {
    invalidConfiguration();
  }

  let value: unknown;
  try {
    value = JSON.parse(env[CONFIG_ENV] ?? '');
  } catch {
    invalidConfiguration();
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalidConfiguration();

  const { requestDigest, actorRef, limitMicros, requestBoundsMicros } = value as Record<
    string,
    unknown
  >;
  if (
    typeof requestDigest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(requestDigest) ||
    typeof actorRef !== 'string' ||
    !/^[1-9][0-9]*$/.test(actorRef) ||
    typeof limitMicros !== 'number' ||
    !Number.isSafeInteger(limitMicros) ||
    limitMicros <= 0 ||
    !requestBoundsMicros ||
    typeof requestBoundsMicros !== 'object' ||
    Array.isArray(requestBoundsMicros)
  ) {
    invalidConfiguration();
  }

  return {
    evaluationId: EVALUATION_ID,
    requestDigest,
    actorRef,
    limitMicros,
    requestBoundsMicros: requestBoundsMicros as Record<string, number>,
  };
}

export function lesson214EvaluationPin(
  request: StartGenerationAttemptRequest,
): EvalSpendPin | null {
  const pins = readLesson214EvaluationPins();
  if (!pins) return null;

  if (
    request.tenantId !== '7' ||
    request.learningItem.type !== 'lesson' ||
    request.learningItem.id !== '214' ||
    request.teachingModel.key !== 'g5' ||
    request.teachingModel.version !== 'g5.v16' ||
    request.teachingMode !== 'whiteboard' ||
    request.resolvedTeachingMode !== 'whiteboard' ||
    !request.requestId ||
    request.requestDigest !== pins.requestDigest ||
    request.actorRef !== pins.actorRef ||
    !request.contentResource ||
    !request.teachingSkillsContract ||
    request.versionId !== undefined ||
    request.routePin !== undefined ||
    request.generation.agentMode !== 'default' ||
    request.generation.enableTTS !== true ||
    request.generation.enableWebSearch ||
    request.generation.enableImageGeneration ||
    request.generation.enableVideoGeneration
  ) {
    throw new TeachingPackageError(
      'INVALID_REQUEST',
      'Only the pinned Lesson 214 Whiteboard-Only generation can use this evaluation Engine',
    );
  }

  const { evaluationId, limitMicros, requestBoundsMicros } = pins;
  return { evaluationId, limitMicros, requestBoundsMicros };
}
