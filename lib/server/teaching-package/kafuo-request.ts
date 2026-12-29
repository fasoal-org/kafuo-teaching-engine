/**
 * Kafuo → TE structured generation request parsing and the shared canonical
 * digest (FRD §9.2/§11.1, plan §4.3.1).
 *
 * The canonicalization is a SHARED SPECIFICATION with the Kafuo backend
 * (`app/modules/teaching_engine/domain/contracts.py::canonical_request_digest`)
 * and is pinned by the mirrored vector file `tests/fixtures/kafuo-digest-vectors.json`.
 * It covers the authoritative generation inputs and deliberately excludes
 * `contentResource.url` — a regenerated presigned URL for the same resource id
 * with the same integrity metadata is the same semantic request. The same holds for
 * `normalizedContentResource.url` and a teacher-guide figure's `image.url`.
 */
import { createHash } from 'node:crypto';

import { parseTeachingScenePolicy } from '@openmaic/generation';

import {
  isTeachingTtsProviderId,
  normalizeTeachingLanguage,
  teachingTtsCatalogVoice,
} from '@/lib/audio/teaching-tts-routing';
import { createLogger } from '@/lib/logger';
import {
  routedProviderStatus,
  routedProviderUnavailableMessage,
} from '@/lib/server/speech/teaching-route';
import {
  generationModelAvailability,
  generationModelUnavailableMessage,
  parseGenerationModelRoute,
  routeSettingKeySubjectCode,
  type GenerationRouteField,
} from '@/lib/server/teaching-model/generation-catalog';
import { readRoutingMode } from '@/lib/server/teaching-model/subject-policy';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import type { StartGenerationAttemptRequest } from '@/lib/server/teaching-package/generation';
import {
  bookStructureRequirement,
  isBookPartPlacementModel,
  isGuideAnswerModel,
  isLearnerFirstModel,
  isLessonBudgetModel,
  isTeacherParityModel,
} from '@/lib/server/teaching-package/book-coverage';
import { buildDeterministicKafuoRequirement } from '@/lib/server/teaching-package/kafuo-requirement';
import { computeSkillPolicyDigest } from '@/lib/server/teaching-package/skill-policy';
import { assertSubjectTeachingSkillPolicy } from '@/lib/server/teaching-package/subject-teaching-skills';
import type { StageTtsRoute } from '@/lib/types/stage';
import {
  KAFUO_EXERCISE_UNUSABLE_REASONS,
  KAFUO_TEACHER_GUIDE_ANSWER_TYPES,
  KAFUO_TEACHER_GUIDE_MODEL_ANSWER_KINDS,
  KAFUO_TEACHER_GUIDE_STATUSES,
} from '@/lib/types/teaching-package';
import type {
  KafuoTeacherGuide,
  KafuoTeacherGuideAnswer,
  KafuoTeacherGuideAnswerType,
  KafuoTeacherGuideFigureImage,
  KafuoTeacherGuideItem,
  KafuoTeacherGuideModelAnswer,
  KafuoTeacherGuideModelAnswerKind,
  KafuoTeacherGuideStatus,
  GenerationExecutionInput,
  GenerationModelRoute,
  KafuoContentResource,
  KafuoGenerationRequest,
  KafuoNarrationTtsRoute,
  KafuoBookStructure,
  KafuoExercisePolicy,
  KafuoExerciseUnusableReason,
  KafuoNormalizedContentResource,
  KafuoSubjectOffering,
  LearningObjectiveRef,
  TeachingFlowEntry,
  TeachingModelLineage,
  TeachingRequiredSkillRule,
  TeachingSkillPolicy,
  TeachingSkillRef,
  TeachingPackageAggregateKey,
} from '@/lib/types/teaching-package';

type StartGenerationAttemptRequestAlias = StartGenerationAttemptRequest;

const log = createLogger('KafuoGenerationRequest');

/**
 * The Teaching Skills governance contract this TE speaks (Module 2 W6, plan §M).
 * Mirrors Kafuo's `TEACHING_SKILLS_CONTRACT_V1` (`contracts.py`); the shared
 * specification both sides pin.
 */
export const TEACHING_SKILLS_CONTRACT_V1 = 'kafuo.teaching-skills.v1';

/** Development-only escape hatch for local HTTP PDF sources. */
function allowInsecureResourceUrl(): boolean {
  return (
    process.env.NODE_ENV !== 'production' && process.env.TEACHING_PACKAGE_ALLOW_HTTP_PDF === 'true'
  );
}

function requireNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TeachingPackageError('INVALID_REQUEST', `${field} must be a non-empty string`);
  }
  return value;
}

/**
 * Mirrors the Teaching Engine's canonical-registry identity syntax and the
 * Kafuo-side authoring guard, so a reference TE accepts as well-formed is one the
 * W1 registry can look up (and vice versa). Format guard, not a versioning scheme.
 */
const SKILL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SKILL_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** Closed V1 vocabularies — BR-TS-010: no implicit default scope, explicit role. */
const SKILL_REQUIREMENT_SCOPES = ['flow_position', 'every_instructional_scene'] as const;
const SKILL_ASSIGNMENT_ROLES = ['primary', 'supporting'] as const;

function parseSkillRef(raw: unknown, field: string, where: () => string): TeachingSkillRef {
  const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  const skillId = record?.skillId;
  const version = record?.version;
  if (typeof skillId !== 'string' || !SKILL_ID_PATTERN.test(skillId)) {
    throw new TeachingPackageError(
      'SKILL_POLICY_INVALID',
      `${where()}: ${field}.skillId must be a well-formed canonical skill id`,
    );
  }
  if (typeof version !== 'string' || !SKILL_VERSION_PATTERN.test(version)) {
    throw new TeachingPackageError(
      'SKILL_POLICY_INVALID',
      `${where()}: ${field}.version must be a well-formed canonical version (exact, never "latest")`,
    );
  }
  return { skillId, version };
}

function refList(raw: unknown, field: string, where: () => string): TeachingSkillRef[] {
  if (raw === undefined || raw === null) {
    throw new TeachingPackageError('SKILL_POLICY_INVALID', `${where()}: ${field} is required`);
  }
  if (!Array.isArray(raw)) {
    throw new TeachingPackageError('SKILL_POLICY_INVALID', `${where()}: ${field} must be an array`);
  }
  return raw.map((item, i) => parseSkillRef(item, `${field}[${i}]`, where));
}

/**
 * Structurally validate one received flow-entry Skill Policy at the single
 * parsing seam (Module 2 W5). TE re-validates what Kafuo authored — the wire is
 * never trusted (VAL-TS-003/004) — applying the same coherence rules the Kafuo
 * side enforces at authoring: required/preferred sit exactly inside the allowed
 * boundary, one exact version per skill id per set, one required rule per skill
 * id, restrictions name two distinct allowed members once each, and at most one
 * skill required as the Primary of every instructional Scene (FR-TS-074 — two
 * can never be satisfied together, BR-TS-021).
 *
 * Kafuo validated this policy's SHAPE before dispatch; whether each exact
 * (skillId, version) RESOLVES is decided separately, against the W1 canonical
 * registry, by the skill-policy resolution module — never here.
 */
function parseSkillPolicy(raw: unknown, index: number, stage: string): TeachingSkillPolicy {
  const where = () => `teachingModel.flow[${index}] (stage "${stage}").skillPolicy`;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new TeachingPackageError(
      'SKILL_POLICY_INVALID',
      `${where()} must be an object when present`,
    );
  }
  const record = raw as Record<string, unknown>;

  const requiredRaw = record.required;
  if (!Array.isArray(requiredRaw)) {
    throw new TeachingPackageError('SKILL_POLICY_INVALID', `${where()}: required must be an array`);
  }
  const required: TeachingRequiredSkillRule[] = requiredRaw.map((item, i) => {
    const rule = item && typeof item === 'object' ? (item as Record<string, unknown>) : null;
    if (!rule) {
      throw new TeachingPackageError(
        'SKILL_POLICY_INVALID',
        `${where()}: required[${i}] must be an object`,
      );
    }
    const skill = parseSkillRef(rule.skill, `required[${i}].skill`, where);
    if (
      typeof rule.scope !== 'string' ||
      !(SKILL_REQUIREMENT_SCOPES as readonly string[]).includes(rule.scope)
    ) {
      throw new TeachingPackageError(
        'SKILL_POLICY_INVALID',
        `${where()}: required[${i}].scope must be one of ${SKILL_REQUIREMENT_SCOPES.join(' | ')} (BR-TS-010: no implicit default scope)`,
      );
    }
    if (
      typeof rule.role !== 'string' ||
      !(SKILL_ASSIGNMENT_ROLES as readonly string[]).includes(rule.role)
    ) {
      throw new TeachingPackageError(
        'SKILL_POLICY_INVALID',
        `${where()}: required[${i}].role must be one of ${SKILL_ASSIGNMENT_ROLES.join(' | ')}`,
      );
    }
    return { skill, scope: rule.scope, role: rule.role };
  });

  const preferred = refList(record.preferred, 'preferred', where);
  const allowed = refList(record.allowed, 'allowed', where);

  const restrictionsRaw = record.combinationRestrictions;
  if (!Array.isArray(restrictionsRaw)) {
    throw new TeachingPackageError(
      'SKILL_POLICY_INVALID',
      `${where()}: combinationRestrictions must be an array`,
    );
  }
  const combinationRestrictions = restrictionsRaw.map((item, i) => {
    const restriction = item && typeof item === 'object' ? (item as Record<string, unknown>) : null;
    if (!restriction) {
      throw new TeachingPackageError(
        'SKILL_POLICY_INVALID',
        `${where()}: combinationRestrictions[${i}] must be an object`,
      );
    }
    return {
      skillA: parseSkillRef(restriction.skillA, `combinationRestrictions[${i}].skillA`, where),
      skillB: parseSkillRef(restriction.skillB, `combinationRestrictions[${i}].skillB`, where),
    };
  });

  // Coherence — the FRD §14.3 rules. A structurally valid but contradictory
  // policy is refused, never repaired (FR-TS-011).
  const allowedPairs = new Set(allowed.map((ref) => `${ref.skillId}\u0000${ref.version}`));
  const uniqueIds = (refs: TeachingSkillRef[], set: string) => {
    const seen = new Set<string>();
    for (const ref of refs) {
      if (seen.has(ref.skillId)) {
        throw new TeachingPackageError(
          'SKILL_POLICY_INVALID',
          `${where()}: ${set} names skill id "${ref.skillId}" more than once (one exact version per skill)`,
        );
      }
      seen.add(ref.skillId);
    }
  };
  uniqueIds(allowed, 'allowed');
  uniqueIds(preferred, 'preferred');
  const requiredIds = new Set<string>();
  for (const rule of required) {
    if (requiredIds.has(rule.skill.skillId)) {
      throw new TeachingPackageError(
        'SKILL_POLICY_INVALID',
        `${where()}: required carries more than one rule for skill id "${rule.skill.skillId}"`,
      );
    }
    requiredIds.add(rule.skill.skillId);
  }
  for (const ref of [...required.map((r) => r.skill), ...preferred]) {
    if (!allowedPairs.has(`${ref.skillId}\u0000${ref.version}`)) {
      throw new TeachingPackageError(
        'SKILL_POLICY_INVALID',
        `${where()}: ${ref.skillId}@${ref.version} is required/preferred but not in the allowed boundary (FRD §14.3)`,
      );
    }
  }
  const seenRestrictions = new Set<string>();
  for (const { skillA, skillB } of combinationRestrictions) {
    for (const endpoint of [skillA, skillB]) {
      if (!allowedPairs.has(`${endpoint.skillId}\u0000${endpoint.version}`)) {
        throw new TeachingPackageError(
          'SKILL_POLICY_INVALID',
          `${where()}: combination restriction names ${endpoint.skillId}@${endpoint.version}, which is not in the allowed boundary`,
        );
      }
    }
    if (skillA.skillId === skillB.skillId && skillA.version === skillB.version) {
      throw new TeachingPackageError(
        'SKILL_POLICY_INVALID',
        `${where()}: combination restriction must name two distinct skills`,
      );
    }
    const key = [
      `${skillA.skillId}\u0000${skillA.version}`,
      `${skillB.skillId}\u0000${skillB.version}`,
    ]
      .sort()
      .join('|');
    if (seenRestrictions.has(key)) {
      throw new TeachingPackageError(
        'SKILL_POLICY_INVALID',
        `${where()}: the same combination restriction is declared twice`,
      );
    }
    seenRestrictions.add(key);
  }
  const everyScenePrimaries = required.filter(
    (rule) => rule.scope === 'every_instructional_scene' && rule.role === 'primary',
  );
  if (everyScenePrimaries.length > 1) {
    throw new TeachingPackageError(
      'SKILL_POLICY_INVALID',
      `${where()}: more than one skill is required as the Primary of every instructional Scene (${everyScenePrimaries
        .map((rule) => `${rule.skill.skillId}@${rule.skill.version}`)
        .join(
          ', ',
        )}); an instructional Scene has exactly one Primary (BR-TS-021), so the configuration is contradictory (FR-TS-074)`,
    );
  }

  return { required, preferred, allowed, combinationRestrictions };
}

function parseFlow(raw: unknown): TeachingFlowEntry[] {
  if (raw === undefined || raw === null) {
    throw new TeachingPackageError('FLOW_REQUIRED', 'teachingModel.flow is required');
  }
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new TeachingPackageError('FLOW_REQUIRED', 'teachingModel.flow must be a non-empty array');
  }
  return raw.map((entry, index) => {
    const record = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : null;
    if (!record) {
      throw new TeachingPackageError(
        'FLOW_INVALID',
        `teachingModel.flow[${index}] must be an object`,
      );
    }
    const stage = record.stage;
    const instructions = record.instructions;
    if (typeof stage !== 'string' || stage.trim() === '') {
      throw new TeachingPackageError(
        'FLOW_INVALID',
        `teachingModel.flow[${index}].stage must be a non-empty string`,
      );
    }
    if (typeof instructions !== 'string' || instructions.trim() === '') {
      throw new TeachingPackageError(
        'FLOW_INVALID',
        `teachingModel.flow[${index}].instructions must be a non-empty string`,
      );
    }
    // Skill Policy rides through as received — Kafuo's expansion projected it and
    // TE never re-derives it (plan §G). Structural validation happens here, at
    // this single seam; exact-version resolution against the W1 canonical
    // registry happens separately in the skill-policy module.
    //
    // The scene policy (g5.v5+) is validated at the same seam and kept exactly
    // as received: the prompt and the outline validator both read it, and it
    // participates in the shared canonical digest.
    let scenePolicy: TeachingFlowEntry['scenePolicy'];
    if (record.scenePolicy !== undefined) {
      try {
        scenePolicy = parseTeachingScenePolicy(
          record.scenePolicy,
          `teachingModel.flow[${index}] (stage "${stage}").scenePolicy`,
        );
      } catch (error) {
        throw new TeachingPackageError(
          'FLOW_INVALID',
          error instanceof Error ? error.message : String(error),
        );
      }
    }
    return {
      stage,
      instructions,
      ...(record.skillPolicy !== undefined
        ? { skillPolicy: parseSkillPolicy(record.skillPolicy, index, stage) }
        : {}),
      ...(scenePolicy !== undefined ? { scenePolicy } : {}),
    };
  });
}

/**
 * `learningItem.subjectOffering` (R1 contracts §6). `code`, `nameAr`, `nameEn`
 * and `academicLanguage` are copied AS RECEIVED — string or null — and only
 * when the wire carried the key: the canonical digest covers `learningItem`
 * whole on both sides, so a parse-time normalisation here would silently
 * diverge from the Backend's `canonical_request_digest`. The routing code is
 * normalised separately (`subjectCodeOf`). A `code` of another type is a
 * malformed request, never coerced.
 */
function parseSubjectOffering(raw: unknown): KafuoSubjectOffering {
  const record = raw as Record<string, unknown>;
  const optionalText = (key: 'code' | 'nameAr' | 'nameEn' | 'academicLanguage') => {
    if (!(key in record)) return {};
    const value = record[key];
    if (value !== null && typeof value !== 'string') {
      throw new TeachingPackageError(
        'INVALID_REQUEST',
        `learningItem.subjectOffering.${key} must be a string or null when present`,
      );
    }
    return { [key]: value };
  };
  return {
    id: String(record.id ?? ''),
    name: String(record.name ?? ''),
    ...optionalText('code'),
    ...optionalText('nameAr'),
    ...optionalText('nameEn'),
    ...optionalText('academicLanguage'),
  };
}

/**
 * The routing subject code for a request: `subjectOffering.code` trimmed and
 * upper-cased, or `null` when the offering is absent, carries no code, or the
 * Backend sent `code: null` (an unrouted master subject). Null is a legal
 * parse result; whether it is ACCEPTED is the routing mode's decision at the
 * generate route (`SUBJECT_ROUTE_UNAVAILABLE` when enforced).
 */
export function subjectCodeOf(
  request: Pick<KafuoGenerationRequest, 'learningItem'>,
): string | null {
  const code = request.learningItem.subjectOffering?.code;
  if (typeof code !== 'string') return null;
  const normalized = code.trim().toUpperCase();
  return normalized === '' ? null : normalized;
}

function parseContentResource(raw: unknown): KafuoContentResource {
  const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  if (!record) {
    throw new TeachingPackageError(
      'CONTENT_RESOURCE_REQUIRED',
      'contentResource must be an object',
    );
  }
  const id = requireNonEmptyString(record.id, 'contentResource.id');
  const url = requireNonEmptyString(record.url, 'contentResource.url');
  const mimeType = record.mimeType ?? 'application/pdf';
  if (mimeType !== 'application/pdf') {
    throw new TeachingPackageError(
      'CONTENT_RESOURCE_REQUIRED',
      'contentResource.mimeType must resolve to application/pdf',
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new TeachingPackageError('CONTENT_RESOURCE_REQUIRED', 'contentResource.url is invalid');
  }
  if (parsed.protocol !== 'https:' && !allowInsecureResourceUrl()) {
    throw new TeachingPackageError(
      'CONTENT_RESOURCE_REQUIRED',
      'contentResource.url must use https',
    );
  }
  return {
    id,
    url,
    mimeType: 'application/pdf',
    ...(typeof record.fileName === 'string' && record.fileName
      ? { fileName: record.fileName }
      : {}),
    ...(typeof record.fileSizeBytes === 'number' && Number.isFinite(record.fileSizeBytes)
      ? { fileSizeBytes: record.fileSizeBytes }
      : {}),
    ...(typeof record.checksumSha256 === 'string' && record.checksumSha256
      ? { checksumSha256: record.checksumSha256 }
      : {}),
  };
}

function parseNormalizedContentResource(
  raw: unknown,
  contentResource: KafuoContentResource,
): KafuoNormalizedContentResource | undefined {
  if (raw === undefined || raw === null) return undefined;
  const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  if (!record) {
    throw new TeachingPackageError(
      'INVALID_REQUEST',
      'normalizedContentResource must be an object',
    );
  }
  const structure = record.structureProfile as Record<string, unknown> | undefined;
  const resource: KafuoNormalizedContentResource = {
    id: requireNonEmptyString(record.id, 'normalizedContentResource.id'),
    url: requireNonEmptyString(record.url, 'normalizedContentResource.url'),
    mimeType: record.mimeType as 'application/zip',
    schemaVersion: record.schemaVersion as 'kafuo.normalized-content.v1',
    contentSourceId: requireNonEmptyString(
      record.contentSourceId,
      'normalizedContentResource.contentSourceId',
    ),
    contentRevisionId: requireNonEmptyString(
      record.contentRevisionId,
      'normalizedContentResource.contentRevisionId',
    ),
    parseRunId: requireNonEmptyString(record.parseRunId, 'normalizedContentResource.parseRunId'),
    structureProfile: {
      id: requireNonEmptyString(structure?.id, 'normalizedContentResource.structureProfile.id'),
      versionId: requireNonEmptyString(
        structure?.versionId,
        'normalizedContentResource.structureProfile.versionId',
      ),
    },
    fileSizeBytes: Number(record.fileSizeBytes),
    checksumSha256: requireNonEmptyString(
      record.checksumSha256,
      'normalizedContentResource.checksumSha256',
    ).toLowerCase(),
  };
  if (resource.mimeType !== 'application/zip') {
    throw new TeachingPackageError(
      'INVALID_REQUEST',
      'normalizedContentResource.mimeType must be application/zip',
    );
  }
  if (resource.schemaVersion !== 'kafuo.normalized-content.v1') {
    throw new TeachingPackageError(
      'NORMALIZED_CONTENT_SCHEMA_UNSUPPORTED',
      'normalizedContentResource.schemaVersion is unsupported',
    );
  }
  if (resource.contentSourceId !== contentResource.id) {
    throw new TeachingPackageError(
      'INVALID_REQUEST',
      'normalizedContentResource.contentSourceId must equal contentResource.id',
    );
  }
  if (!Number.isSafeInteger(resource.fileSizeBytes) || resource.fileSizeBytes <= 0) {
    throw new TeachingPackageError(
      'INVALID_REQUEST',
      'normalizedContentResource.fileSizeBytes must be a positive integer',
    );
  }
  if (!/^[0-9a-f]{64}$/.test(resource.checksumSha256)) {
    throw new TeachingPackageError(
      'INVALID_REQUEST',
      'normalizedContentResource.checksumSha256 must be SHA-256 hex',
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(resource.url);
  } catch {
    throw new TeachingPackageError('INVALID_REQUEST', 'normalizedContentResource.url is invalid');
  }
  if (parsed.protocol !== 'https:' && !allowInsecureResourceUrl()) {
    throw new TeachingPackageError(
      'INVALID_REQUEST',
      'normalizedContentResource.url must use https',
    );
  }
  return resource;
}

const TTS_ROUTE_SETTING_KEY = /^teaching_tts\.route\.[A-Z][A-Z_]*$/;

/**
 * The optional superadmin-configured narration route (tts-provider-routing-
 * admin-config-plan §3.2). Absent stays absent. Present, it must name a
 * routable provider, one of that provider's catalogue voices, and a voice
 * whose language family equals the lesson's (D-5); anything else is refused
 * with `TTS_ROUTE_INVALID` before any attempt exists. Availability (the
 * server key) is checked by the generate route, not here.
 */
function parseNarration(
  raw: unknown,
  lessonLanguage: string,
): { ttsRoute: KafuoNarrationTtsRoute } | undefined {
  if (raw === undefined) return undefined;
  const invalid = (message: string) => new TeachingPackageError('TTS_ROUTE_INVALID', message);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw invalid('narration must be an object when present');
  }
  const route = (raw as Record<string, unknown>).ttsRoute;
  if (!route || typeof route !== 'object' || Array.isArray(route)) {
    throw invalid('narration.ttsRoute must be an object');
  }
  const { providerId, voiceId, settingKey } = route as Record<string, unknown>;
  if (!isTeachingTtsProviderId(providerId)) {
    throw invalid(
      `narration.ttsRoute.providerId ${JSON.stringify(providerId)} is not a Teaching Engine narration provider`,
    );
  }
  const voice = teachingTtsCatalogVoice(providerId, voiceId, process.env.TEACHING_CARTESIA_AR_VOICE_ID);
  if (!voice) {
    throw invalid(
      `narration.ttsRoute.voiceId ${JSON.stringify(voiceId)} is not a catalogue voice of ${providerId}`,
    );
  }
  if (voice.language !== normalizeTeachingLanguage(lessonLanguage)) {
    throw invalid(
      `narration.ttsRoute voice ${JSON.stringify(voice.id)} speaks ${voice.language}, but learningItem.language is ${JSON.stringify(lessonLanguage)}`,
    );
  }
  if (typeof settingKey !== 'string' || !TTS_ROUTE_SETTING_KEY.test(settingKey)) {
    throw invalid('narration.ttsRoute.settingKey must be a teaching_tts.route.<CODE> setting key');
  }
  return { ttsRoute: { providerId, voiceId: voice.id, settingKey } };
}

/**
 * The route frozen on the Stage for a request's `narration.ttsRoute`: the
 * model and language come from the catalogue entry the parser validated.
 */
export function stageTtsRouteOf(request: KafuoGenerationRequest): StageTtsRoute | null {
  const route = request.narration?.ttsRoute;
  if (!route) return null;
  const voice = teachingTtsCatalogVoice(route.providerId, route.voiceId, process.env.TEACHING_CARTESIA_AR_VOICE_ID);
  if (!voice) {
    throw new TeachingPackageError(
      'TTS_ROUTE_INVALID',
      `narration.ttsRoute.voiceId ${JSON.stringify(route.voiceId)} is not a catalogue voice of ${route.providerId}`,
    );
  }
  return {
    routeId: 'configured',
    providerId: route.providerId,
    modelId: voice.modelId,
    voiceId: voice.id,
    language: voice.language,
    settingKey: route.settingKey,
  };
}

/**
 * A configured route's provider must be keyed and enabled on this server NOW
 * (plan D-7), or the request is refused with `TTS_ROUTE_UNAVAILABLE` before
 * any attempt starts or resumes — never a silent lesson, never another voice.
 * Default routes (no `ttsRoute`) keep today's behaviour.
 */
export function assertConfiguredTtsRouteAvailable(kafuo: KafuoGenerationContext): void {
  if (!kafuo.ttsRoute) return;
  const { status } = routedProviderStatus(kafuo.ttsRoute.providerId);
  if (status === 'ok') return;
  throw new TeachingPackageError(
    'TTS_ROUTE_UNAVAILABLE',
    routedProviderUnavailableMessage(kafuo.ttsRoute, status),
    {
      providerId: kafuo.ttsRoute.providerId,
      reason: status,
      settingKey: kafuo.ttsRoute.settingKey,
    },
  );
}

/**
 * A configured generation route's two models must be registered and keyed on
 * this server NOW (teaching-generation-model-admin-config-plan-2026-11-18
 * D-11), or the request is refused with `GENERATION_ROUTE_UNAVAILABLE` (409)
 * before any attempt starts or resumes — no other model is used. The details
 * name the env var, never its value. Default routes (no `modelRoute`) keep
 * today's behaviour. With `TEACHING_SUBJECT_ROUTING=off` there is no subject
 * policy at all, so the route is ignored (logged once here) and not checked.
 */
export function assertConfiguredGenerationRouteAvailable(kafuo: KafuoGenerationContext): void {
  assertConfiguredRouteAvailable(kafuo.modelRoute, 'generation');
  // The planning and review route (package-planner-issue-resolve-plan-2026-11-22
  // §3c) is refused the same way: its models must be keyed now, never swapped.
  assertConfiguredRouteAvailable(kafuo.planRoute, 'planning');
}

function assertConfiguredRouteAvailable(
  route: GenerationModelRoute | undefined,
  label: 'generation' | 'planning',
): void {
  if (!route) return;
  if (readRoutingMode() === 'off') {
    log.warn(
      `configured ${label} route ${route.settingKey} ignored: TEACHING_SUBJECT_ROUTING=off (stage routes apply)`,
    );
    return;
  }
  for (const role of ['primary', 'fallback'] as const) {
    const { model } = route[role];
    const availability = generationModelAvailability(model);
    if (availability.available) continue;
    throw new TeachingPackageError(
      'GENERATION_ROUTE_UNAVAILABLE',
      generationModelUnavailableMessage(route, role, model, availability, label),
      {
        model,
        role,
        reason: availability.unavailableReason,
        keyEnvVar: availability.keyEnvVar,
        settingKey: route.settingKey,
      },
    );
  }
}

/**
 * The optional top-level `routePin` (teaching-generation-model-admin-config-
 * plan-2026-11-18 D-18, S6 G1(b)). Absent stays absent. `"original"` is the
 * one value: a regeneration (`versionId`) runs on the route its version's
 * producing attempt ran on, resolved by `resolveOriginalRoutePin` at
 * admission. A pin beside a sent `modelRoute` / `planRoute`, on an initial
 * generation, or with any other value is refused with
 * GENERATION_ROUTE_INVALID — never silently dropped.
 */
function parseRoutePin(
  body: Record<string, unknown>,
  sent: { modelRoute?: GenerationModelRoute; planRoute?: GenerationModelRoute },
): 'original' | undefined {
  const raw = body.routePin;
  if (raw === undefined) return undefined;
  if (raw !== 'original') {
    throw new TeachingPackageError(
      'GENERATION_ROUTE_INVALID',
      'routePin must be "original" when present',
    );
  }
  if (typeof body.versionId !== 'string' || body.versionId === '') {
    throw new TeachingPackageError(
      'GENERATION_ROUTE_INVALID',
      'routePin "original" needs versionId: only a regeneration has an original attempt',
    );
  }
  if (sent.modelRoute || sent.planRoute) {
    throw new TeachingPackageError(
      'GENERATION_ROUTE_INVALID',
      'routePin "original" is sent without modelRoute and planRoute: the original attempt decides both',
    );
  }
  return 'original';
}

/**
 * The values of the optional top-level `teachingMode` (Whiteboard Teaching Mode plan v1.2
 * S1, WB-C01), mirrored from the Backend's `TEACHING_MODES`. `automatic` is the reserved
 * value that asks for automatic selection (FRD D09). The mode is not a `generation`
 * switch and not a Teaching Model version (plan K-03, K-04).
 */
export const KAFUO_TEACHING_MODES = ['slide', 'whiteboard', 'automatic'] as const;
export type KafuoTeachingMode = (typeof KAFUO_TEACHING_MODES)[number];
/** The mode a package is actually made in: `automatic` is a request, never a result. */
export type ResolvedTeachingMode = Exclude<KafuoTeachingMode, 'automatic'>;
/**
 * The parsed request with its optional `teachingMode`. Typed here, beside its parser,
 * and assignable to `KafuoGenerationRequest` wherever that is expected.
 */
export type KafuoModeRequest = KafuoGenerationRequest & { teachingMode?: KafuoTeachingMode };

function isKafuoTeachingMode(value: unknown): value is KafuoTeachingMode {
  return typeof value === 'string' && (KAFUO_TEACHING_MODES as readonly string[]).includes(value);
}

/**
 * The optional top-level `teachingMode` (plan v1.2 S1, WB-C01), following the `routePin`
 * precedent. Absent stays absent: the request, its digest, its attempt snapshot and its
 * 202 are exactly today's. Present, it is one of {@link KAFUO_TEACHING_MODES}; any other
 * value, `null` included, is refused with INVALID_REQUEST — never silently dropped.
 */
function parseTeachingMode(body: Record<string, unknown>): KafuoTeachingMode | undefined {
  const raw = body.teachingMode;
  if (raw === undefined) return undefined;
  if (!isKafuoTeachingMode(raw)) {
    throw new TeachingPackageError(
      'INVALID_REQUEST',
      `teachingMode must be one of ${KAFUO_TEACHING_MODES.map((mode) => JSON.stringify(mode)).join(', ')} when present`,
    );
  }
  return raw;
}

/**
 * The mode a request is made in, as far as admission knows it: an explicit `slide` or
 * `whiteboard` is used as requested. `automatic` resolves to nothing here — where the
 * selection is made is Pending Product Decision PPD-08 (plan §5.16) — so its attempt,
 * Stage and version row carry no used mode until that decision's task records one.
 */
export function resolvedTeachingModeOf(
  mode: KafuoTeachingMode | undefined,
): ResolvedTeachingMode | undefined {
  return mode === 'slide' || mode === 'whiteboard' ? mode : undefined;
}

/**
 * The 202 echo of a request's `teachingMode` (plan v1.2 S1, K-02): the requested value
 * itself — `"automatic"` is echoed as `"automatic"`, never as a resolved mode — read from
 * the attempt's own snapshot, so an idempotent replay echoes it too. Null for an attempt
 * admitted without a mode, whose 202 stays byte-identical. The Backend refuses to record
 * a command whose 202 lacks the echo.
 */
export function teachingModeEchoOf(
  attempt: { inputSnapshot?: object | null } | null | undefined,
): KafuoTeachingMode | null {
  const snapshot = attempt?.inputSnapshot as Record<string, unknown> | null | undefined;
  const mode = snapshot?.teachingMode;
  return isKafuoTeachingMode(mode) ? mode : null;
}

/**
 * Parse and validate the structured Kafuo generation request (FRD §9.2).
 * Duplicate stage keys are allowed — identity is `(flowIndex, stage)`.
 * `generation` accepts capability switches ONLY; provider ids, model ids, and
 * credentials are refused (TE owns routing).
 */
export function parseKafuoGenerationRequest(body: Record<string, unknown>): {
  request: KafuoModeRequest;
  aggregate: TeachingPackageAggregateKey;
} {
  const requestId = requireNonEmptyString(body.requestId, 'requestId');
  const tenantContext = body.tenantContext as Record<string, unknown> | undefined;
  if (!tenantContext || typeof tenantContext !== 'object') {
    throw new TeachingPackageError('TENANT_REQUIRED', 'tenantContext.tenantId is required');
  }
  const tenantId = requireNonEmptyString(tenantContext.tenantId, 'tenantContext.tenantId');
  const actorRef = requireNonEmptyString(body.actorRef, 'actorRef');

  const learningItem = body.learningItem as Record<string, unknown> | undefined;
  if (!learningItem || typeof learningItem !== 'object') {
    throw new TeachingPackageError('INVALID_REQUEST', 'learningItem must be an object');
  }
  if ('tenantId' in learningItem) {
    throw new TeachingPackageError(
      'INVALID_REQUEST',
      'learningItem must not carry tenantId; use tenantContext.tenantId',
    );
  }
  const itemType = learningItem.type;
  if (itemType !== 'lesson' && itemType !== 'section') {
    throw new TeachingPackageError(
      'UNSUPPORTED_LEARNING_ITEM_TYPE',
      'learningItem.type must be "lesson" or "section"',
    );
  }
  const item: KafuoGenerationRequest['learningItem'] = {
    type: itemType,
    id: requireNonEmptyString(learningItem.id, 'learningItem.id'),
    title: requireNonEmptyString(learningItem.title, 'learningItem.title'),
    ...(typeof learningItem.lessonId === 'string' && learningItem.lessonId
      ? { lessonId: learningItem.lessonId }
      : {}),
    ...(typeof learningItem.logicalSectionId === 'string' && learningItem.logicalSectionId
      ? { logicalSectionId: learningItem.logicalSectionId }
      : {}),
    unit: {
      id: requireNonEmptyString(
        (learningItem.unit as Record<string, unknown> | undefined)?.id,
        'learningItem.unit.id',
      ),
      title: requireNonEmptyString(
        (learningItem.unit as Record<string, unknown> | undefined)?.title,
        'learningItem.unit.title',
      ),
    },
    ...(learningItem.academicPeriod && typeof learningItem.academicPeriod === 'object'
      ? {
          academicPeriod: {
            id: String((learningItem.academicPeriod as Record<string, unknown>).id ?? ''),
            name: String((learningItem.academicPeriod as Record<string, unknown>).name ?? ''),
          },
        }
      : {}),
    ...(learningItem.subjectOffering && typeof learningItem.subjectOffering === 'object'
      ? { subjectOffering: parseSubjectOffering(learningItem.subjectOffering) }
      : {}),
    ...(learningItem.level && typeof learningItem.level === 'object'
      ? {
          level: {
            id: String((learningItem.level as Record<string, unknown>).id ?? ''),
            name: String((learningItem.level as Record<string, unknown>).name ?? ''),
          },
        }
      : {}),
    curriculum: {
      id: requireNonEmptyString(
        (learningItem.curriculum as Record<string, unknown> | undefined)?.id,
        'learningItem.curriculum.id',
      ),
      name: requireNonEmptyString(
        (learningItem.curriculum as Record<string, unknown> | undefined)?.name,
        'learningItem.curriculum.name',
      ),
    },
    curriculumVersion: {
      id: requireNonEmptyString(
        (learningItem.curriculumVersion as Record<string, unknown> | undefined)?.id,
        'learningItem.curriculumVersion.id',
      ),
      versionLabel: requireNonEmptyString(
        (learningItem.curriculumVersion as Record<string, unknown> | undefined)?.versionLabel,
        'learningItem.curriculumVersion.versionLabel',
      ),
    },
    language: requireNonEmptyString(learningItem.language, 'learningItem.language'),
    ...(typeof learningItem.estimatedMinutes === 'number' &&
    Number.isFinite(learningItem.estimatedMinutes)
      ? { estimatedMinutes: learningItem.estimatedMinutes }
      : {}),
    ...(Array.isArray(learningItem.concepts)
      ? {
          concepts: learningItem.concepts.map((concept) => {
            const record = concept as Record<string, unknown>;
            return {
              title: String(record.title ?? ''),
              ...(typeof record.description === 'string'
                ? { description: record.description }
                : {}),
              sortOrder: Number(record.sortOrder ?? 0),
            };
          }),
        }
      : {}),
  };

  if (!Array.isArray(body.learningObjectives) || body.learningObjectives.length === 0) {
    throw new TeachingPackageError(
      'INVALID_REQUEST',
      'learningObjectives must be a non-empty array of approved objectives',
    );
  }
  const learningObjectives: LearningObjectiveRef[] = body.learningObjectives.map((entry, index) => {
    const record = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : null;
    const objectiveRef = record?.objectiveRef;
    const snapshot = record?.snapshot as Record<string, unknown> | undefined;
    if (
      typeof objectiveRef !== 'string' ||
      objectiveRef.trim() === '' ||
      !snapshot ||
      typeof snapshot.statement !== 'string' ||
      snapshot.statement.trim() === ''
    ) {
      throw new TeachingPackageError(
        'INVALID_REQUEST',
        `learningObjectives[${index}] requires objectiveRef and snapshot.statement`,
      );
    }
    const contentUnitIds = record?.contentUnitIds;
    if (
      contentUnitIds !== undefined &&
      (!Array.isArray(contentUnitIds) ||
        contentUnitIds.some((id) => typeof id !== 'string' || id.trim() === ''))
    ) {
      throw new TeachingPackageError(
        'INVALID_REQUEST',
        `learningObjectives[${index}].contentUnitIds must be an array of unit ids when present`,
      );
    }
    return {
      objectiveRef,
      snapshot: { statement: snapshot.statement },
      ...(contentUnitIds !== undefined
        ? { contentUnitIds: [...(contentUnitIds as string[])] }
        : {}),
    };
  });

  const teachingModelRaw = body.teachingModel as Record<string, unknown> | undefined;
  if (!teachingModelRaw || typeof teachingModelRaw !== 'object') {
    throw new TeachingPackageError('INVALID_REQUEST', 'teachingModel must be an object');
  }
  const teachingModel = {
    key: requireNonEmptyString(teachingModelRaw.key, 'teachingModel.key'),
    version: requireNonEmptyString(teachingModelRaw.version, 'teachingModel.version'),
    flow: parseFlow(teachingModelRaw.flow),
  };

  // The explicit governance marker (Module 2 W6, plan §M). This is the ONE
  // place the mode is detected; everything downstream receives the derived
  // value and never re-tests `teachingSkills` presence per call site. Absent ⇒
  // genuine legacy path. An UNKNOWN contract string is refused here — a
  // contract this TE does not speak must fail closed, mirroring the
  // `schemaVersion` refusal pattern — rather than being silently ignored.
  const teachingSkillsMarker = body.teachingSkills;
  let teachingSkillsContract: string | undefined;
  if (teachingSkillsMarker !== undefined) {
    if (
      typeof teachingSkillsMarker !== 'string' ||
      teachingSkillsMarker !== TEACHING_SKILLS_CONTRACT_V1
    ) {
      throw new TeachingPackageError(
        'INVALID_REQUEST',
        `teachingSkills must be the supported contract ${JSON.stringify(TEACHING_SKILLS_CONTRACT_V1)} when present`,
      );
    }
    teachingSkillsContract = TEACHING_SKILLS_CONTRACT_V1;
  }

  const contentResource = parseContentResource(body.contentResource);
  const normalizedContentResource = parseNormalizedContentResource(
    body.normalizedContentResource,
    contentResource,
  );

  const generationRaw = (body.generation ?? {}) as Record<string, unknown>;
  const FORBIDDEN_GENERATION_KEYS = [
    'webSearchProviderId',
    'webSearchApiKey',
    'webSearchModelId',
    'baiduSubSources',
    'providerId',
    'modelId',
  ];
  for (const key of FORBIDDEN_GENERATION_KEYS) {
    if (key in generationRaw) {
      throw new TeachingPackageError(
        'INVALID_REQUEST',
        `generation.${key} is not accepted: Kafuo requests capability switches only; provider/model routing belongs to the Teaching Engine`,
      );
    }
  }
  // The configured model route is a top-level field (plan D-9), never a
  // `generation` switch: a misplaced one is refused instead of being dropped
  // silently onto today's table.
  for (const field of ['modelRoute', 'planRoute'] as const) {
    if (field in generationRaw) {
      throw new TeachingPackageError(
        'GENERATION_ROUTE_INVALID',
        `generation.${field} is not accepted: send ${field} at the top level of the request`,
      );
    }
  }
  const generation: KafuoGenerationRequest['generation'] = {
    ...(typeof generationRaw.enableWebSearch === 'boolean'
      ? { enableWebSearch: generationRaw.enableWebSearch }
      : {}),
    ...(typeof generationRaw.enableImageGeneration === 'boolean'
      ? { enableImageGeneration: generationRaw.enableImageGeneration }
      : {}),
    ...(typeof generationRaw.enableVideoGeneration === 'boolean'
      ? { enableVideoGeneration: generationRaw.enableVideoGeneration }
      : {}),
    ...(typeof generationRaw.enableTTS === 'boolean' ? { enableTTS: generationRaw.enableTTS } : {}),
    ...(generationRaw.agentMode === 'default' || generationRaw.agentMode === 'generate'
      ? { agentMode: generationRaw.agentMode }
      : {}),
  };

  const narration = parseNarration(body.narration, item.language);
  // The optional superadmin-configured generation model route (teaching-
  // generation-model-admin-config-plan-2026-11-18 D-9). Absent stays absent; a
  // present one (null included) must be a valid catalogue route, or the request
  // is refused with GENERATION_ROUTE_INVALID. Availability (the server keys) is
  // checked by the generate and resume routes, not here.
  const modelRoute =
    body.modelRoute === undefined ? undefined : parseGenerationModelRoute(body.modelRoute);
  // The optional planning and review model route (package-planner-issue-
  // resolve-plan-2026-11-22 §3c, D-5/D-10): the same rules as `modelRoute`,
  // with its own `teaching_generation.plan_route.<CODE>` key family.
  const planRoute =
    body.planRoute === undefined
      ? undefined
      : parseGenerationModelRoute(body.planRoute, 'planRoute');
  const routePin = parseRoutePin(body, { modelRoute, planRoute });
  const teachingMode = parseTeachingMode(body);
  const bookStructure = parseBookStructure(body.bookStructure);
  // g5.v11 only (D-20, 16 Nov 2026): parsed, digested and kept on a g5.v11 request
  // alone. Every other Teaching Model ignores the block entirely, so a malformed one
  // never fails a g5.v8–g5.v10 request and their digests stay byte-identical.
  const teacherGuide = isGuideAnswerModel(teachingModel)
    ? parseTeacherGuide(body.teacherGuide)
    : undefined;

  const request: KafuoModeRequest = {
    requestId,
    learningItem: item,
    learningObjectives,
    teachingModel,
    contentResource,
    ...(normalizedContentResource ? { normalizedContentResource } : {}),
    generation,
    tenantContext: { tenantId },
    actorRef,
    ...(typeof body.versionId === 'string' && body.versionId ? { versionId: body.versionId } : {}),
    // Mode derived ONCE at this single detection point (plan §B.13): the
    // marker's presence/absence is settled here and carried as a value.
    ...(teachingSkillsContract ? { teachingSkillsContract } : {}),
    ...(narration ? { narration } : {}),
    ...(modelRoute ? { modelRoute } : {}),
    ...(planRoute ? { planRoute } : {}),
    ...(routePin ? { routePin } : {}),
    ...(bookStructure ? { bookStructure } : {}),
    ...(teacherGuide ? { teacherGuide } : {}),
    ...(teachingMode ? { teachingMode } : {}),
  };
  // Subject Teaching Skills V1: a policy that names a subject Teaching Skill must name
  // this lesson's own. A policy naming none, as on every g5.v1–g5.v8 request, passes
  // untouched.
  assertSubjectTeachingSkillPolicy(teachingModel.flow, subjectCodeOf(request));
  // A configured route is the lesson's own subject's setting (plan D-8): a key for
  // another subject would run the wrong choice under a wrong audit lineage.
  const ownSubjectRoutes: Array<[GenerationRouteField, GenerationModelRoute | undefined]> = [
    ['modelRoute', modelRoute],
    ['planRoute', planRoute],
  ];
  for (const [field, route] of ownSubjectRoutes) {
    if (!route) continue;
    const routeCode = routeSettingKeySubjectCode(field, route.settingKey);
    if (routeCode !== subjectCodeOf(request)) {
      throw new TeachingPackageError(
        'GENERATION_ROUTE_INVALID',
        `${field}.settingKey ${route.settingKey} is not the setting of this lesson's subject ${JSON.stringify(subjectCodeOf(request))}`,
      );
    }
  }
  return {
    request,
    aggregate: { tenantId, learningItem: { type: item.type, id: item.id } },
  };
}

/** The semantic payload covered by the digest (never `contentResource.url`). */
export function canonicalRequestPayload(request: KafuoModeRequest): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    tenantContext: request.tenantContext,
    learningItem: request.learningItem,
    learningObjectives: request.learningObjectives.map((o) => ({
      objectiveRef: o.objectiveRef,
      snapshot: { statement: o.snapshot.statement },
      // g5.v7 (mirrored by the Backend): present only when sent.
      ...(o.contentUnitIds !== undefined ? { contentUnitIds: o.contentUnitIds } : {}),
    })),
    teachingModel: {
      key: request.teachingModel.key,
      version: request.teachingModel.version,
      flow: request.teachingModel.flow.map((e) => ({
        stage: e.stage,
        instructions: e.instructions,
        // Policy participates in the shared canonical digest (Module 2 W4,
        // VAL-TS-022): silent policy drift must surface as a digest change.
        // Absent policy stays absent — the legacy digest is byte-stable.
        ...(e.skillPolicy !== undefined ? { skillPolicy: e.skillPolicy } : {}),
        // Same rule for the scene policy (g5.v5+): mirrored by the Backend's
        // `canonical_request_digest`, absent on every earlier version.
        ...(e.scenePolicy !== undefined ? { scenePolicy: e.scenePolicy } : {}),
      })),
    },
    contentResource: {
      id: request.contentResource.id,
      mimeType: request.contentResource.mimeType,
      ...(request.contentResource.fileSizeBytes !== undefined
        ? { fileSizeBytes: request.contentResource.fileSizeBytes }
        : {}),
      ...(request.contentResource.checksumSha256 !== undefined
        ? { checksumSha256: request.contentResource.checksumSha256 }
        : {}),
    },
    ...(request.normalizedContentResource
      ? {
          normalizedContentResource: normalizedContentResourceSnapshotFacts(
            request.normalizedContentResource,
          ),
        }
      : {}),
    generation: request.generation,
  };
  if (request.versionId !== undefined) payload.versionId = request.versionId;
  // The configured narration route is a generation input (it decides the
  // voice), so it is covered — mirrored by the Backend's
  // `canonical_request_digest`. Absent stays absent: every request without
  // it keeps its byte-identical legacy digest.
  if (request.narration !== undefined) {
    const { providerId, voiceId, settingKey } = request.narration.ttsRoute;
    payload.narration = { ttsRoute: { providerId, voiceId, settingKey } };
  }
  // The configured generation model route decides which models write the
  // package (teaching-generation-model-admin-config-plan-2026-11-18 D-9), so it
  // is covered — mirrored by the Backend's `canonical_request_digest`. Absent
  // stays absent: every request without it keeps its byte-identical digest.
  if (request.modelRoute !== undefined) {
    const { primary, fallback, settingKey } = request.modelRoute;
    payload.modelRoute = {
      primary: { model: primary.model, thinking: primary.thinking },
      fallback: { model: fallback.model, thinking: fallback.thinking },
      settingKey,
    };
  }
  // The planning and review model route decides which models plan the package
  // (package-planner-issue-resolve-plan-2026-11-22 §3c), so it is covered the
  // same way (vector 10), mirrored by the Backend. Absent stays absent.
  if (request.planRoute !== undefined) {
    const { primary, fallback, settingKey } = request.planRoute;
    payload.planRoute = {
      primary: { model: primary.model, thinking: primary.thinking },
      fallback: { model: fallback.model, thinking: fallback.thinking },
      settingKey,
    };
  }
  // "Regenerate as the original" (plan D-18) decides which models write and plan the
  // package, so it is covered (vector 11 = vector 1 + versionId + routePin), mirrored by
  // the Backend's `semantic_payload`. Absent stays absent: every other digest is unchanged.
  if (request.routePin !== undefined) {
    payload.routePin = request.routePin;
  }
  // g5.v7: the book map decides what is planned, so it is covered; absent stays absent.
  if (request.bookStructure !== undefined) {
    payload.bookStructure = request.bookStructure;
  }
  // g5.v11: the guide answers decide what the writers are told, so they are covered
  // (mirrored by the Backend's `semantic_payload`); absent stays absent. A record's
  // `modelAnswer` (17 Nov 2026) is covered only when sent: a block without one
  // digests byte-identically to before. A figure's presigned `image.url` is never
  // covered (as `contentResource.url`): a re-minted URL is the same semantic request.
  if (request.teacherGuide !== undefined) {
    payload.teacherGuide = teacherGuideSnapshotFacts(request.teacherGuide);
  }
  // Whiteboard Teaching Mode plan v1.2 S1 (WB-C01): the mode decides what the package is
  // made of, so it is covered when present — mirrored by the Backend's `semantic_payload`
  // (shared vectors 15 and 16 = vector 1 + teachingMode). An explicit "slide" is its own
  // request. Absent stays absent: every request without it keeps its digest.
  if (request.teachingMode !== undefined) {
    payload.teachingMode = request.teachingMode;
  }
  return payload;
}

/**
 * Bounds of the g5.v11 `teacherGuide` block: records, plus a reference item's model answer
 * (owner, 17 Nov 2026). The block has no byte cap of its own; the item count and the
 * per-field limits bound it.
 */
const TEACHER_GUIDE_MAX_ITEMS = 2_000;
const TEACHER_GUIDE_ID_MAX = 200;
const TEACHER_GUIDE_LABEL_MAX = 64;
const TEACHER_GUIDE_TEXT_MAX = 200;
const TEACHER_GUIDE_UNIT_MAX = 40;
/** A model answer's text, in characters (code points, as the Backend's `len`). */
const TEACHER_GUIDE_MODEL_ANSWER_MAX = 4_000;
/** A book option letter: A–D, or أ/ا/ب/ج/د. */
const TEACHER_GUIDE_CHOICE = /^(?:[A-Da-d]|[أابجد])$/u;
/** The statuses whose items may carry an answer; only these are ever given to a writer. */
const TEACHER_GUIDE_KEYED_STATUSES: ReadonlySet<string> = new Set(['approved', 'settled']);

/**
 * The optional g5.v11 `teacherGuide` block (plan §7). Parsed strictly and rebuilt
 * key by key, so the digest covers exactly the shape the Backend hashes: optional
 * keys are present only when sent. An answer is required on an `approved` item,
 * allowed on a `settled` one, and refused on any other status: a doubtful, changed,
 * reference or missing answer must never reach the Teaching Engine. A model answer
 * (owner, 17 Nov 2026) is allowed on a `reference` item only, and is never a key.
 */
function parseTeacherGuide(raw: unknown): KafuoTeacherGuide | undefined {
  if (raw === undefined) return undefined;
  const invalid = (detail: string) =>
    new TeachingPackageError('INVALID_REQUEST', `teacherGuide ${detail}`);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid('must be an object');
  const record = raw as Record<string, unknown>;
  const guideId = record.guideId;
  if (
    typeof guideId !== 'string' ||
    guideId.trim() === '' ||
    guideId.length > TEACHER_GUIDE_ID_MAX
  ) {
    throw invalid('requires guideId');
  }
  if (!Array.isArray(record.items)) throw invalid('requires an items array');
  if (record.items.length > TEACHER_GUIDE_MAX_ITEMS) {
    throw invalid(`items must hold at most ${TEACHER_GUIDE_MAX_ITEMS} entries`);
  }
  const seen = new Set<string>();
  const items = record.items.map((entry, index): KafuoTeacherGuideItem => {
    const path = `items[${index}]`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw invalid(`${path} must be an object`);
    }
    const item = entry as Record<string, unknown>;
    if (typeof item.contentUnitId !== 'string' || item.contentUnitId.trim() === '') {
      throw invalid(`${path}.contentUnitId is required`);
    }
    if (
      typeof item.label !== 'string' ||
      item.label.trim() === '' ||
      item.label.length > TEACHER_GUIDE_LABEL_MAX
    ) {
      throw invalid(`${path}.label is required`);
    }
    if (
      typeof item.status !== 'string' ||
      !(KAFUO_TEACHER_GUIDE_STATUSES as readonly string[]).includes(item.status)
    ) {
      throw invalid(`${path}.status must be one of ${KAFUO_TEACHER_GUIDE_STATUSES.join(', ')}`);
    }
    const status = item.status as KafuoTeacherGuideStatus;
    const key = `${item.contentUnitId}\u0000${item.label}`;
    if (seen.has(key))
      throw invalid(`${path} repeats contentUnitId ${item.contentUnitId} label ${item.label}`);
    seen.add(key);
    if (item.answer !== undefined && !TEACHER_GUIDE_KEYED_STATUSES.has(status)) {
      throw invalid(`${path}.answer is allowed only on an approved or settled item`);
    }
    if (item.answer === undefined && status === 'approved') {
      throw invalid(`${path}.answer is required on an approved item`);
    }
    // D-20 style: `modelAnswer: null` is the Backend's "absent" — read (and digested) as absent.
    const modelAnswerRaw = item.modelAnswer === null ? undefined : item.modelAnswer;
    if (modelAnswerRaw !== undefined && status !== 'reference') {
      throw invalid(`${path}.modelAnswer is allowed only on a reference item`);
    }
    return {
      contentUnitId: item.contentUnitId,
      label: item.label,
      status,
      ...(item.answer !== undefined
        ? { answer: parseTeacherGuideAnswer(item.answer, `${path}.answer`, invalid) }
        : {}),
      ...(modelAnswerRaw !== undefined
        ? {
            modelAnswer: parseTeacherGuideModelAnswer(
              modelAnswerRaw,
              `${path}.modelAnswer`,
              invalid,
            ),
          }
        : {}),
    };
  });
  return { guideId, items };
}

/**
 * A reference item's model answer, rebuilt key by key (other keys dropped): `{ kind, text }`
 * for a proof or a possible answer, `{ kind: 'figure', image, text? }` for a drawing. The
 * text is kept exactly as sent (the digest covers it): 1..4000 characters, not blank. D-20
 * style, a `null` optional key is the Backend's "absent".
 */
function parseTeacherGuideModelAnswer(
  raw: unknown,
  path: string,
  invalid: (detail: string) => TeachingPackageError,
): KafuoTeacherGuideModelAnswer {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw invalid(`${path} must be an object`);
  }
  const modelAnswer = raw as Record<string, unknown>;
  const kind = modelAnswer.kind;
  if (
    typeof kind !== 'string' ||
    !(KAFUO_TEACHER_GUIDE_MODEL_ANSWER_KINDS as readonly string[]).includes(kind)
  ) {
    throw invalid(
      `${path}.kind must be one of ${KAFUO_TEACHER_GUIDE_MODEL_ANSWER_KINDS.join(', ')}`,
    );
  }
  const textRaw = modelAnswer.text === null ? undefined : modelAnswer.text;
  const imageRaw = modelAnswer.image === null ? undefined : modelAnswer.image;
  const text = (): string => {
    if (
      typeof textRaw !== 'string' ||
      textRaw.trim() === '' ||
      [...textRaw].length > TEACHER_GUIDE_MODEL_ANSWER_MAX
    ) {
      throw invalid(
        `${path}.text must be a non-empty string of at most ${TEACHER_GUIDE_MODEL_ANSWER_MAX} characters`,
      );
    }
    return textRaw;
  };
  if (kind !== 'figure') {
    if (imageRaw !== undefined) throw invalid(`${path}.image is allowed only on a figure`);
    return { kind: kind as Exclude<KafuoTeacherGuideModelAnswerKind, 'figure'>, text: text() };
  }
  return {
    kind: 'figure',
    image: parseTeacherGuideFigureImage(imageRaw, `${path}.image`, invalid),
    ...(textRaw !== undefined ? { text: text() } : {}),
  };
}

/** The size bound of a guide answer drawing, in bytes (the Backend's limit). */
export const TEACHER_GUIDE_FIGURE_MAX_BYTES = 5_000_000;

/**
 * A figure's image, rebuilt key by key: a PNG, its lowercase SHA-256 and size, and the
 * transient presigned `url` (required on the wire, https as `contentResource.url`; never
 * digested, never persisted, never echoed in an error).
 */
function parseTeacherGuideFigureImage(
  raw: unknown,
  path: string,
  invalid: (detail: string) => TeachingPackageError,
): KafuoTeacherGuideFigureImage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw invalid(`${path} must be an object`);
  }
  const image = raw as Record<string, unknown>;
  const { checksumSha256, mimeType, sizeBytes, url } = image;
  if (typeof checksumSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(checksumSha256)) {
    throw invalid(`${path}.checksumSha256 must be 64 lowercase hex characters`);
  }
  if (mimeType !== 'image/png') throw invalid(`${path}.mimeType must be image/png`);
  if (
    typeof sizeBytes !== 'number' ||
    !Number.isSafeInteger(sizeBytes) ||
    sizeBytes < 1 ||
    sizeBytes > TEACHER_GUIDE_FIGURE_MAX_BYTES
  ) {
    throw invalid(
      `${path}.sizeBytes must be an integer from 1 to ${TEACHER_GUIDE_FIGURE_MAX_BYTES}`,
    );
  }
  if (typeof url !== 'string' || url.trim() === '') throw invalid(`${path}.url is required`);
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw invalid(`${path}.url is invalid`);
  }
  if (parsed.protocol !== 'https:' && !allowInsecureResourceUrl()) {
    throw invalid(`${path}.url must use https`);
  }
  return { checksumSha256, mimeType, sizeBytes, url };
}

/**
 * The guide block without any figure's transient `url` (owner, 17 Nov 2026): what the
 * digest covers and what the attempt snapshot keeps, as `normalizedContentResourceSnapshotFacts`
 * for the normalized package. A block with no figure is returned AS IS (the same object),
 * so its digest and snapshot are byte-identical to before.
 */
export function teacherGuideSnapshotFacts(guide: KafuoTeacherGuide): KafuoTeacherGuide {
  if (!guide.items.some((item) => item.modelAnswer?.kind === 'figure')) return guide;
  return {
    guideId: guide.guideId,
    items: guide.items.map((item) => {
      const modelAnswer = item.modelAnswer;
      if (modelAnswer?.kind !== 'figure') return item;
      const { url: _url, ...image } = modelAnswer.image;
      return { ...item, modelAnswer: { ...modelAnswer, image } };
    }),
  };
}

function parseTeacherGuideAnswer(
  raw: unknown,
  path: string,
  invalid: (detail: string) => TeachingPackageError,
): KafuoTeacherGuideAnswer {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw invalid(`${path} must be an object`);
  const answer = raw as Record<string, unknown>;
  const type = answer.type;
  if (
    typeof type !== 'string' ||
    !(KAFUO_TEACHER_GUIDE_ANSWER_TYPES as readonly string[]).includes(type)
  ) {
    throw invalid(`${path}.type must be one of ${KAFUO_TEACHER_GUIDE_ANSWER_TYPES.join(', ')}`);
  }
  // D-20: `unit: null` and `approximate: false` are the Backend's "absent" — read as
  // absent (and digested as absent), never refused.
  const unitRaw = answer.unit === null ? undefined : answer.unit;
  if (
    unitRaw !== undefined &&
    (typeof unitRaw !== 'string' ||
      unitRaw.trim() === '' ||
      unitRaw.length > TEACHER_GUIDE_UNIT_MAX)
  ) {
    throw invalid(`${path}.unit must be a short non-empty string when present`);
  }
  const unit = unitRaw !== undefined ? { unit: unitRaw as string } : {};
  const approximate = answer.approximate === false ? undefined : answer.approximate;
  if (approximate !== undefined && (type !== 'number' || approximate !== true)) {
    throw invalid(`${path}.approximate is allowed only as true on a number answer`);
  }
  const value = answer.value;
  switch (type as KafuoTeacherGuideAnswerType) {
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw invalid(`${path}.value must be a finite number`);
      }
      return {
        type: 'number',
        value,
        ...unit,
        ...(answer.approximate === true ? { approximate: true as const } : {}),
      };
    case 'choice':
      if (typeof value !== 'string' || !TEACHER_GUIDE_CHOICE.test(value)) {
        throw invalid(`${path}.value must be one option letter (A–D or أ/ب/ج/د)`);
      }
      return { type: 'choice', value, ...unit };
    case 'bool':
      if (typeof value !== 'boolean') throw invalid(`${path}.value must be a boolean`);
      return { type: 'bool', value, ...unit };
    case 'text':
      if (
        typeof value !== 'string' ||
        value.trim() === '' ||
        value.length > TEACHER_GUIDE_TEXT_MAX
      ) {
        throw invalid(
          `${path}.value must be a non-empty string of at most ${TEACHER_GUIDE_TEXT_MAX} characters`,
        );
      }
      return { type: 'text', value, ...unit };
  }
}

/**
 * The optional g5.v7 `bookStructure` block. Parsed strictly and rebuilt key by
 * key, so the digest covers exactly the shape the Backend hashes: optional unit
 * keys are present only when sent.
 */
function parseBookStructure(raw: unknown): KafuoBookStructure | undefined {
  if (raw === undefined) return undefined;
  const invalid = (detail: string) =>
    new TeachingPackageError('INVALID_REQUEST', `bookStructure ${detail}`);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid('must be an object');
  const record = raw as Record<string, unknown>;
  const templateVersionId = record.templateVersionId;
  if (typeof templateVersionId !== 'string' || templateVersionId === '') {
    throw invalid('requires templateVersionId');
  }
  if (!Array.isArray(record.rules) || !Array.isArray(record.units)) {
    throw invalid('requires rules and units arrays');
  }
  const rules = record.rules.map((rule, index) => {
    const r = (rule ?? {}) as Record<string, unknown>;
    if (
      typeof r.kind !== 'string' ||
      typeof r.element !== 'string' ||
      typeof r.required !== 'boolean'
    ) {
      throw invalid(`rules[${index}] requires kind, element and required`);
    }
    return { kind: r.kind, element: r.element, required: r.required };
  });
  const optionalId = (value: unknown, path: string): string | undefined => {
    if (value === undefined) return undefined;
    if (typeof value !== 'string' || value === '') throw invalid(`${path} must be a unit id`);
    return value;
  };
  const units = record.units.map((unit, index) => {
    const u = (unit ?? {}) as Record<string, unknown>;
    const path = `units[${index}]`;
    if (typeof u.contentUnitId !== 'string' || u.contentUnitId === '') {
      throw invalid(`${path}.contentUnitId is required`);
    }
    if (u.kind !== null && typeof u.kind !== 'string') throw invalid(`${path}.kind`);
    if (u.element !== null && typeof u.element !== 'string') throw invalid(`${path}.element`);
    if (typeof u.required !== 'boolean') throw invalid(`${path}.required`);
    if (
      u.partIndex !== undefined &&
      (typeof u.partIndex !== 'number' || !Number.isInteger(u.partIndex) || u.partIndex < 1)
    ) {
      throw invalid(`${path}.partIndex must be a positive integer`);
    }
    const paired = optionalId(u.pairedExampleUnitId, `${path}.pairedExampleUnitId`);
    const attaches = optionalId(u.attachesToUnitId, `${path}.attachesToUnitId`);
    // g5.v8: an unusable exercise unit says so, and why. Both keys travel
    // together, only on an `exercise` unit; absent ⇒ usable (and absent here).
    if (u.exerciseUsable !== undefined || u.exerciseUnusableReason !== undefined) {
      if (u.element !== 'exercise') {
        throw invalid(`${path}.exerciseUsable is allowed only on an exercise unit`);
      }
      if (u.exerciseUsable !== false) throw invalid(`${path}.exerciseUsable must be false`);
      if (
        typeof u.exerciseUnusableReason !== 'string' ||
        !(KAFUO_EXERCISE_UNUSABLE_REASONS as readonly string[]).includes(u.exerciseUnusableReason)
      ) {
        throw invalid(
          `${path}.exerciseUnusableReason must be one of ${KAFUO_EXERCISE_UNUSABLE_REASONS.join(', ')}`,
        );
      }
    }
    return {
      contentUnitId: u.contentUnitId,
      kind: u.kind as string | null,
      element: u.element as string | null,
      required: u.required,
      ...(u.partIndex !== undefined ? { partIndex: u.partIndex as number } : {}),
      ...(paired !== undefined ? { pairedExampleUnitId: paired } : {}),
      ...(attaches !== undefined ? { attachesToUnitId: attaches } : {}),
      ...(u.exerciseUsable === false
        ? {
            exerciseUsable: false as const,
            exerciseUnusableReason: u.exerciseUnusableReason as KafuoExerciseUnusableReason,
          }
        : {}),
    };
  });
  const exercisePolicy = parseExercisePolicy(record.exercisePolicy, invalid);
  return { templateVersionId, rules, units, ...(exercisePolicy ? { exercisePolicy } : {}) };
}

/**
 * g5.v8 `bookStructure.exercisePolicy`: the two positive integer caps, and
 * optionally the two minimums (both or neither, positive, each at most its cap).
 * Absent minimums stay absent, so an older wire parses — and digests — as before.
 */
function parseExercisePolicy(
  raw: unknown,
  invalid: (detail: string) => TeachingPackageError,
): KafuoExercisePolicy | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw invalid('exercisePolicy must be an object');
  }
  const policy = raw as Record<string, unknown>;
  const cap = (
    key: 'maxExercises' | 'maxExerciseSlides' | 'minExercises' | 'minExerciseSlides',
  ): number => {
    const value = policy[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
      throw invalid(`exercisePolicy.${key} must be a positive integer`);
    }
    return value;
  };
  const caps = { maxExercises: cap('maxExercises'), maxExerciseSlides: cap('maxExerciseSlides') };
  const hasMin = policy.minExercises !== undefined;
  if (hasMin !== (policy.minExerciseSlides !== undefined)) {
    throw invalid('exercisePolicy.minExercises and minExerciseSlides must be sent together');
  }
  if (!hasMin) return caps;
  const minExercises = cap('minExercises');
  const minExerciseSlides = cap('minExerciseSlides');
  if (minExercises > caps.maxExercises || minExerciseSlides > caps.maxExerciseSlides) {
    throw invalid('exercisePolicy minimums must not exceed their caps');
  }
  return { ...caps, minExercises, minExerciseSlides };
}

/**
 * sha256 hex of the sorted-key JSON encoding of the semantic payload.
 * Specification (mirrored in the backend's `canonical_request_digest`):
 * sorted keys at every level, no whitespace, `ensure_ascii=false`, UTF-8.
 */
export function canonicalRequestDigest(request: KafuoModeRequest): string {
  const encoded = JSON.stringify(canonicalRequestPayload(request), null, 0);
  // Re-serialize with sorted keys at every level (JSON.stringify only sorts
  // top-level keys via a replacer array; walk manually for full determinism).
  const sorted = sortKeysDeep(JSON.parse(encoded));
  const canonical = jsonCompact(sorted);
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = sortKeysDeep((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

function jsonCompact(value: unknown): string {
  return JSON.stringify(value);
}

/** Secret-free resource identity/integrity facts for the attempt snapshot. */
export function contentResourceSnapshotFacts(resource: KafuoContentResource): {
  id: string;
  mimeType: string;
  fileName?: string;
  fileSizeBytes?: number;
  checksumSha256?: string;
} {
  return {
    id: resource.id,
    mimeType: resource.mimeType,
    ...(resource.fileName !== undefined ? { fileName: resource.fileName } : {}),
    ...(resource.fileSizeBytes !== undefined ? { fileSizeBytes: resource.fileSizeBytes } : {}),
    ...(resource.checksumSha256 !== undefined ? { checksumSha256: resource.checksumSha256 } : {}),
  };
}

export function normalizedContentResourceSnapshotFacts(
  resource: KafuoNormalizedContentResource,
): Omit<KafuoNormalizedContentResource, 'url'> {
  const { url: _url, ...stable } = resource;
  return stable;
}

/** Build the deterministic requirement (plan §4.3.3) for a Kafuo request. */
export function buildKafuoRequirement(request: KafuoGenerationRequest): string {
  return buildDeterministicKafuoRequirement({
    learningItem: request.learningItem,
    learningObjectives: request.learningObjectives,
    teachingModel: request.teachingModel,
  });
}

/**
 * The in-memory-only Kafuo execution context the runner consumes. The signed
 * `contentResource.url` lives HERE and nowhere else — never in the snapshot,
 * logs, progress, or responses.
 */
export interface KafuoGenerationContext {
  aggregate: TeachingPackageAggregateKey;
  /** Module-2 mode derived once at parse: the contract marker, or null = legacy. */
  teachingSkillsContract: string | null;
  teachingFlow: TeachingFlowEntry[];
  /** The Teaching Model identity the governed context carries (Module 3/4 W1). */
  teachingModel: TeachingModelLineage;
  learningObjectives: LearningObjectiveRef[];
  requirement: string;
  /**
   * `learningItem.language` — the authoritative language of instruction. The
   * runner hands it to generation, which stamps the Stage's `language` and the
   * `textDirection` resolved from it.
   */
  language: string;
  /** The lesson's display names, read by the mathematics Planner V3 data only. */
  lesson?: { title: string; unitTitle: string; curriculum: string };
  /** Display level for the teacher, kept out of the package identity. */
  learnerLevel?: string;
  contentResource: KafuoContentResource;
  normalizedContentResource?: KafuoNormalizedContentResource;
  generation: KafuoGenerationRequest['generation'];
  versionId: string | null;
  /**
   * The routing subject (R1 plan §7.4): `subjectOffering.code` normalised by
   * `subjectCodeOf`, or null for an unrouted/absent offering. Under
   * `TEACHING_SUBJECT_ROUTING=enforced` the generate route refuses a null
   * before any attempt exists; the runner resolves the policy from it ONCE.
   */
  subjectCode: string | null;
  /** The offering as received (display names, academic language) — never a routing input. */
  subjectOffering: KafuoSubjectOffering | null;
  /**
   * The configured narration route (`narration.ttsRoute` resolved against the
   * catalogue), stamped on the Stage as `ttsRoute`. Null/absent ⇒ the default
   * routing table.
   */
  ttsRoute?: StageTtsRoute | null;
  /**
   * The configured generation model route (`modelRoute`, teaching-generation-
   * model-admin-config-plan-2026-11-18 D-9), resolved by the runner instead of
   * the code table and frozen on the attempt (D-10). Absent ⇒ the table.
   */
  modelRoute?: GenerationModelRoute;
  /**
   * The configured planning and review model route (`planRoute`, package-
   * planner-issue-resolve-plan-2026-11-22 §3c), resolved by the runner for the
   * planner's outline call and frozen on the attempt. Absent ⇒ planning runs
   * on the generation policy itself.
   */
  planRoute?: GenerationModelRoute;
  /**
   * The request's `routePin` (plan D-18). `resolveOriginalRoutePin` replaces
   * `modelRoute` / `planRoute` above with the producing attempt's before the
   * runner reads them, so the runner itself never reads the pin.
   */
  routePin?: 'original';
  /**
   * The request's `teachingMode` as sent (Whiteboard Teaching Mode plan v1.2 S1,
   * WB-C01), `automatic` included. Absent ⇒ today's run. The mode it is made in is
   * {@link resolvedTeachingModeOf} of it.
   */
  teachingMode?: KafuoTeachingMode;
  /** g5.v7: the book map the coverage gate and the source markers read. */
  bookStructure?: KafuoBookStructure;
  /**
   * g5.v11 only: the guide items (absent on every other Teaching Model, even when sent).
   * The ONE place a figure's presigned `image.url` lives (in memory only, as
   * `contentResource.url`): the runner fetches the drawing from it.
   */
  teacherGuide?: KafuoTeacherGuide;
}

/** Assemble the StartGenerationAttemptRequest for a parsed Kafuo request. */
export function buildKafuoStartRequest(
  request: KafuoModeRequest,
  aggregate: TeachingPackageAggregateKey,
): { start: StartGenerationAttemptRequestAlias; kafuo: KafuoGenerationContext } {
  // g5.v7 adds the book-structured planning rules; empty for every earlier version.
  // g5.v8 (an explicit Teaching Model check) adds the teacher-parity rules instead.
  // g5.v12 (book section order plan, owner 25 Nov 2026) adds its own planner text: one
  // idea per slide, one check per slide. The LESSON PARTS list is appended by the runner,
  // from the typed book, so the planner and the engine read one and the same map
  // (critical items 27 Nov 2026, EN-3).
  const book = bookStructureRequirement(request.bookStructure, {
    teacherParity: isTeacherParityModel(request.teachingModel),
    // g5.v10 (learner-first plan W3): its own planner text on top of v8's structure.
    learnerFirst: isLearnerFirstModel(request.teachingModel),
    bookPartPlacement: isBookPartPlacementModel(request.teachingModel),
    // g5.v13 only (lesson budget build plan, 29 Nov 2026).
    lessonBudget: isLessonBudgetModel(request.teachingModel),
    // g5.v12 only (Wave 2, MI-2): the maths-only lines go to a MATH lesson alone.
    subjectCode: subjectCodeOf(request),
  });
  const requirement = `${buildKafuoRequirement(request)}${book}`;
  const digest = canonicalRequestDigest(request);
  const ttsRoute = stageTtsRouteOf(request);
  // g5.v11 only: every other Teaching Model ignores a sent guide block (D-9 B, D-20:
  // their snapshots, runs and digests stay byte-identical).
  const teacherGuide =
    request.teacherGuide && isGuideAnswerModel(request.teachingModel)
      ? request.teacherGuide
      : undefined;
  const execution: GenerationExecutionInput = {
    requirement,
    ...request.generation,
    teachingFlow: request.teachingModel.flow,
    language: request.learningItem.language,
  };
  const resolvedTeachingMode = resolvedTeachingModeOf(request.teachingMode);
  return {
    start: {
      tenantId: aggregate.tenantId,
      learningItem: aggregate.learningItem,
      teachingModel: {
        key: request.teachingModel.key,
        version: request.teachingModel.version,
      },
      learningObjectives: request.learningObjectives,
      generation: execution,
      ...(request.versionId !== undefined ? { versionId: request.versionId } : {}),
      actorRef: request.actorRef,
      requestId: request.requestId,
      requestDigest: digest,
      teachingSkillsContract: request.teachingSkillsContract ?? null,
      skillPolicyDigest: computeSkillPolicyDigest(request.teachingModel.flow),
      teachingFlow: request.teachingModel.flow,
      ...(request.bookStructure ? { bookStructure: request.bookStructure } : {}),
      // The snapshot never keeps a figure's presigned URL (owner, 17 Nov 2026).
      ...(teacherGuide ? { teacherGuide: teacherGuideSnapshotFacts(teacherGuide) } : {}),
      contentResource: contentResourceSnapshotFacts(request.contentResource),
      ...(request.normalizedContentResource
        ? {
            normalizedContentResource: normalizedContentResourceSnapshotFacts(
              request.normalizedContentResource,
            ),
          }
        : {}),
      // WB-C01: the requested mode as sent, and the mode used when admission knows it (an
      // explicit slide or whiteboard; `automatic` waits for PPD-08). Absent ⇒ neither key.
      ...(request.teachingMode ? { teachingMode: request.teachingMode } : {}),
      ...(resolvedTeachingMode ? { resolvedTeachingMode } : {}),
      subjectCode: subjectCodeOf(request),
    },
    kafuo: {
      aggregate,
      teachingSkillsContract: request.teachingSkillsContract ?? null,
      teachingFlow: request.teachingModel.flow,
      teachingModel: {
        key: request.teachingModel.key,
        version: request.teachingModel.version,
      },
      learningObjectives: request.learningObjectives,
      requirement,
      language: request.learningItem.language,
      lesson: {
        title: request.learningItem.title,
        unitTitle: request.learningItem.unit.title,
        curriculum: request.learningItem.curriculum.name,
      },
      ...(request.learningItem.level?.name && { learnerLevel: request.learningItem.level.name }),
      contentResource: request.contentResource,
      ...(request.normalizedContentResource
        ? { normalizedContentResource: request.normalizedContentResource }
        : {}),
      generation: request.generation,
      versionId: request.versionId ?? null,
      subjectCode: subjectCodeOf(request),
      subjectOffering: request.learningItem.subjectOffering ?? null,
      ...(ttsRoute ? { ttsRoute } : {}),
      ...(request.modelRoute ? { modelRoute: request.modelRoute } : {}),
      ...(request.planRoute ? { planRoute: request.planRoute } : {}),
      ...(request.routePin ? { routePin: request.routePin } : {}),
      ...(request.teachingMode ? { teachingMode: request.teachingMode } : {}),
      ...(request.bookStructure ? { bookStructure: request.bookStructure } : {}),
      ...(teacherGuide ? { teacherGuide } : {}),
    },
  };
}
