import { beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveRequestOwnerId } from '@/lib/server/agent-runtime/owner';
import { isTeachingPackageApiConfigured } from '@/lib/config/feature-flags';
import {
  TeachingPackageError,
  TeachingPackageStageLockedError,
  type TeachingPackageErrorCode,
} from '@/lib/server/teaching-package/errors';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import { authenticateServiceRequest } from '@/lib/server/teaching-package/service-auth';
import { teachingPackageErrorResponse } from '@/lib/server/teaching-package/route-helpers';

const SERVICE_KEY = 'test-service-key-0123456789';

function requestWithAuthorization(value?: string): Pick<Request, 'headers'> {
  return { headers: new Headers(value === undefined ? {} : { authorization: value }) };
}

describe('teaching package service auth', () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
  });

  it('accepts a correct bearer token', () => {
    vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', SERVICE_KEY);
    expect(() =>
      authenticateServiceRequest(requestWithAuthorization(`Bearer ${SERVICE_KEY}`)),
    ).not.toThrow();
  });

  it('refuses an incorrect bearer token with SERVICE_UNAUTHENTICATED', () => {
    vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', SERVICE_KEY);
    expect(() =>
      authenticateServiceRequest(requestWithAuthorization('Bearer wrong-key')),
    ).toThrowError(TeachingPackageError);
    try {
      authenticateServiceRequest(requestWithAuthorization('Bearer wrong-key'));
    } catch (error) {
      expect(error).toMatchObject({ code: 'SERVICE_UNAUTHENTICATED', status: 401 });
    }
  });

  it('refuses a missing bearer token', () => {
    vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', SERVICE_KEY);
    expect(() => authenticateServiceRequest(requestWithAuthorization())).toThrowError(
      TeachingPackageError,
    );
    expect(() => authenticateServiceRequest(requestWithAuthorization('Basic abc'))).toThrowError(
      /service key/,
    );
  });

  it('refuses every request when no service key is configured', () => {
    vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', '');
    expect(() =>
      authenticateServiceRequest(requestWithAuthorization(`Bearer ${SERVICE_KEY}`)),
    ).toThrowError(TeachingPackageError);
  });

  describe('feature gate', () => {
    it('is off without a DATABASE_URL even when the key is set', () => {
      vi.stubEnv('DATABASE_URL', '');
      vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', SERVICE_KEY);
      expect(isTeachingPackageApiConfigured()).toBe(false);
    });

    it('is off without a service key even when persistence is configured', () => {
      vi.stubEnv('DATABASE_URL', 'postgres://gate-test');
      vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', '');
      expect(isTeachingPackageApiConfigured()).toBe(false);
    });

    it('is on only with both persistence and a service key', () => {
      vi.stubEnv('DATABASE_URL', 'postgres://gate-test');
      vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', SERVICE_KEY);
      expect(isTeachingPackageApiConfigured()).toBe(true);
    });
  });

  describe('service owner principal', () => {
    // The anonymous-owner grammar: the suffix after "anon:" must be a UUID v4.
    const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

    it('is the fixed service:teaching-package constant', () => {
      expect(TEACHING_PACKAGE_STAGE_OWNER).toBe('service:teaching-package');
      expect(TEACHING_PACKAGE_STAGE_OWNER.startsWith('anon:')).toBe(false);
    });

    it('is not a valid anonymous owner suffix', () => {
      expect(UUID_V4.test(TEACHING_PACKAGE_STAGE_OWNER)).toBe(false);
    });

    it('cannot be produced by resolveRequestOwnerId from a cookie', () => {
      const responseHeaders = new Headers();
      const resolved = resolveRequestOwnerId(
        {
          headers: new Headers({
            cookie: `anonymous_id=${encodeURIComponent(TEACHING_PACKAGE_STAGE_OWNER)}`,
          }),
        },
        responseHeaders,
      );
      expect(resolved).not.toBe(TEACHING_PACKAGE_STAGE_OWNER);
      expect(resolved.startsWith('anon:')).toBe(true);
      expect(UUID_V4.test(resolved.slice('anon:'.length))).toBe(true);
    });
  });

  describe('error mapping', () => {
    const EXPECTED_STATUSES: Record<TeachingPackageErrorCode, number> = {
      CORRECTION_NOT_AWAITING: 409,
      CORRECTION_INCOMPLETE: 409,
      CORRECTION_REQUEST_MISMATCH: 409,
      CORRECTION_SOURCE_DRIFT: 409,
      ADMIN_CORRECTION_ABANDONED: 409,
      AGENT_ACTION_NOT_ALLOWED: 422,
      GAME_GENERATION_DEFERRED: 422,
      NOT_FOUND: 404,
      INVALID_REQUEST: 400,
      ACTOR_REQUIRED: 400,
      REASON_REQUIRED: 400,
      UNSUPPORTED_LEARNING_ITEM_TYPE: 400,
      MODEL_VERSION_REQUIRED: 400,
      INVALID_TRANSITION: 409,
      STALE_STATE: 409,
      ACTIVE_SUCCESSOR_EXISTS: 409,
      APPROVAL_CONFLICT: 409,
      STAGE_CHANGED_SINCE_SUBMISSION: 409,
      GENERATION_IN_PROGRESS: 409,
      NOT_A_SUCCESSOR: 409,
      STAGE_NOT_LIVE: 422,
      STAGE_NOT_PACKAGE_ELIGIBLE: 422,
      STAGE_LOCKED: 423,
      SERVICE_UNAUTHENTICATED: 401,
      IDEMPOTENCY_CONFLICT: 409,
      FLOW_REQUIRED: 400,
      FLOW_INVALID: 400,
      CONTENT_RESOURCE_REQUIRED: 400,
      TENANT_REQUIRED: 400,
      TEACHING_MODEL_FLOW_MISMATCH: 409,
      SOURCE_VISUAL_MODEL_UNAVAILABLE: 422,
      INTEGRATION_NOT_CONFIGURED: 503,
      NORMALIZED_CONTENT_DOWNLOAD_FAILED: 502,
      NORMALIZED_CONTENT_SCHEMA_UNSUPPORTED: 422,
      NORMALIZED_CONTENT_LINEAGE_MISMATCH: 409,
      NORMALIZED_CONTENT_INTEGRITY_MISMATCH: 422,
      NORMALIZED_CONTENT_ARCHIVE_INVALID: 422,
      NORMALIZED_CONTENT_ASSOCIATION_INVALID: 422,
      NORMALIZED_CONTENT_MEDIA_INVALID: 422,
      NORMALIZED_CONTENT_EMPTY: 422,
      NORMALIZED_CONTENT_TRUNCATED: 422,
      ESSENTIAL_SECTION_UNCOVERED: 422,
      OUTLINE_CONTENT_UNIT_GROUNDING_INVALID: 422,
      OUTLINE_SCENE_CONFIG_INVALID: 422,
      SCENE_RUNTIME_UNAVAILABLE: 409,
      SCENE_CAP_CONFLICT: 409,
      // 21 Nov 2026: a slide still kept with a generation issue refuses submit/approve.
      SLIDES_NEED_REGENERATION: 409,
      // 28 Nov 2026 (owner): a warning nobody accepted with a reason refuses submit/approve.
      WARNING_ACCEPTANCE_REQUIRED: 409,
      ORIENTATION_VISUAL_MISSING: 422,
      VISUAL_COMPLIANCE_UNAPPROVED: 422,
      TEACHING_PACKAGE_NOT_APPROVED: 409,
      QUESTION_SOURCE_CONTEXT_UNAVAILABLE: 409,
      OBJECTIVE_NOT_IN_PACKAGE: 422,
      OBJECTIVE_TEACHING_MISSING: 422,
      INTRODUCTION_FLOW_UNSUPPORTED: 422,
      INTRODUCTION_INCOMPLETE: 422,
      QUIZ_SCENE_NOT_FOUND: 404,
      QUIZ_QUESTION_NOT_IN_SCENE: 422,
      // GTP DG5-WP4: the activity grader's refusal (unknown or possibly held activity).
      ACTIVITY_NOT_FOUND: 404,
      QUESTION_GENERATION_MODEL_UNAVAILABLE: 503,
      QUESTION_GENERATION_OUTPUT_INVALID: 502,
      // Module 2 Teaching Skills vocabulary (W1/W5/W10/W12, plan §J).
      SKILL_LINEAGE_UNRESOLVABLE: 409,
      SKILL_POLICY_REQUIRED: 400,
      SKILL_POLICY_INVALID: 422,
      SKILL_NOT_FOUND: 422,
      SKILL_VERSION_UNRESOLVED: 422,
      SKILL_ASSIGNMENT_INVALID: 422,
      SKILL_REQUIREMENT_UNSATISFIED: 422,
      TEACHING_MODEL_CONFIG_CONTRADICTORY: 422,
      SCENE_CLASSIFICATION_INVALID: 422,
      // Module 2 W17: the submit-gate alignment refusal (conflict class, like
      // STALE_STATE / STAGE_CHANGED_SINCE_SUBMISSION).
      SKILL_ALIGNMENT_UNRESOLVED: 409,
      GOVERNED_FLOW_CONTEXT_UNRESOLVED: 422,
      GOVERNED_SCENE_GENERATION_FAILED: 422,
      GOVERNED_ACTION_GENERATION_FAILED: 422,
      ACTION_STRUCTURE_INVALID: 422,
      ACTION_TYPE_UNKNOWN: 422,
      ACTION_REFERENCE_INVALID: 422,
      SPEECH_REGISTER_NONCOMPLIANT: 422,
      // Kafuo R1 subject routing / executor (contracts §3.4, §5).
      SUBJECT_ROUTE_UNAVAILABLE: 422,
      TEACHING_MODEL_UNAVAILABLE: 503,
      ACCOUNTING_UNAVAILABLE: 503,
      BUDGET_ASSERTION_FAILED: 503,
      GRANT_INVALID: 401,
      GRANT_EXPIRED: 401,
      RATE_LIMITED: 429,
      SUBJECT_NOT_ALLOWED: 403,
      SUBJECT_NO_LONGER_AVAILABLE: 403,
      CONVERSATION_NOT_FOUND: 404,
      // D-05 Free Chat answer rating: the Kafuo-signed ownership check.
      ANSWER_NOT_FOUND: 404,
      SIGNATURE_INVALID: 401,
      SIGNATURE_STALE: 400,
      TURN_IN_PROGRESS: 409,
      TURN_DIGEST_CONFLICT: 409,
      ALLOWANCE_EXHAUSTED: 429,
      ACCOUNT_INACTIVE: 403,
      METER_UNAVAILABLE: 503,
      LEARNER_ACCESS_REVOKED: 403,
      LEARNER_ACCESS_UNAVAILABLE: 503,
      HANDOFF_STORE_UNAVAILABLE: 503,
      REQUEST_TOO_LARGE: 422,
      GROUNDING_TOO_LARGE: 422,
      SAFETY_BOUNDARY: 200,
      HELP_GROUNDING_UNAVAILABLE: 422,
      OUTSIDE_SCENE_SCOPE: 422,
      ABORTED: 499,
      READ_ONLY_GRANT: 403,
      // Single-slide regeneration.
      SCENE_NOT_FOUND: 404,
      SCENE_TYPE_NOT_REGENERABLE: 422,
      BANK_QUIZ_NOT_REGENERABLE: 422,
      BANK_QUIZ_UNAVAILABLE: 503,
      BANK_QUIZ_REFUSED: 502,
      AGENT_REVIEW_BUSY: 503,
      AGENT_REVIEW_BODY_TOO_LARGE: 413,
      SOURCE_VISUAL_UNRESOLVED: 422,
      SCENE_CONTENT_GENERATION_FAILED: 502,
      SCENE_ACTION_GENERATION_FAILED: 422,
      SCENE_REGENERATION_IN_PROGRESS: 409,
      SCENE_CHANGED_DURING_REGENERATION: 409,
      REGENERATION_LEASE_LOST: 409,
      DOCUMENT_NOT_CURRENT: 409,
      REGENERATION_PERSISTENCE_FAILED: 503,
      REGENERATION_NOT_FOUND: 404,
      REGENERATION_NOT_RESTORABLE: 409,
      SCENE_CHANGED_SINCE_REGENERATION: 409,
      PRECONDITION_REQUIRED: 428,
      SCENE_REVISION_CONFLICT: 409,
      // Reviewer-generated slide insertion.
      INSERTION_NOT_SUPPORTED: 422,
      INSERTION_UNIT_INVALID: 422,
      INSERTION_UNIT_ALREADY_COVERED: 409,
      INSERTION_POSITION_NOT_ALLOWED: 422,
      INSERTION_POSITION_CHANGED: 409,
      INSERTION_FLOW_INVALID: 422,
      INSERTION_FLOW_POLICY_VIOLATION: 422,
      INSERTION_PLAN_INVALID: 502,
      INSERTION_ALIGNMENT_UNAVAILABLE: 422,
      INSERTION_SKILLS_INVALID: 422,
      INSERTION_VISUAL_NOT_APPROVED: 422,
      INSERTION_STAGE_BUSY: 409,
      INSERTION_LEASE_LOST: 409,
      INSERTION_ADMISSION_CLOSED: 409,
      INSERTION_NOT_FOUND: 404,
      INSERTION_PERSISTENCE_FAILED: 503,
      SCENE_INSERTION_IN_PROGRESS: 409,
      STAGE_GENERATION_IN_PROGRESS: 409,
      IDEMPOTENCY_KEY_REUSED: 409,
      // Narration audio and TTS routing.
      NARRATION_AUDIO_UNAVAILABLE: 503,
      NARRATION_AUDIO_GENERATION_FAILED: 502,
      TTS_ROUTE_INVALID: 400,
      TTS_ROUTE_UNAVAILABLE: 409,
      // Configured generation model route (teaching-generation-model-admin-config-plan D-11).
      GENERATION_ROUTE_INVALID: 400,
      GENERATION_ROUTE_UNAVAILABLE: 409,
      // "Regenerate as the original" (plan D-18).
      ORIGINAL_ROUTE_UNAVAILABLE: 409,
      SACRED_TEXT_ALTERED: 502,
      SACRED_TEXT_CANONICAL_MISMATCH: 422,
      // The AI package review's lesson-run actions (errors.ts).
      PACKAGE_REVIEW_NOT_READY: 409,
      PACKAGE_REVIEW_IN_PROGRESS: 409,
      // A-34: a verdict on another revision of the Stage.
      PACKAGE_REVIEW_STALE: 409,
      // GTP V1.1 D2: an open AP1/AP4 on a fresh g5.v16 verdict.
      PACKAGE_REVIEW_INTENT_OPEN: 409,
      NO_REGENERABLE_SLIDES: 409,
      // Kafuo Agent API E3: delete a duplicate slide (delete-duplicate-scene.ts).
      SCENE_NOT_DUPLICATE: 422,
      PART_WOULD_BE_UNTAUGHT: 422,
      LINK_DRY_RUN_REQUIRED: 409,
      AGENT_OP_IN_PROGRESS: 409,
      BANK_QUIZ_NOT_EDITABLE: 422,
      ENGINE_QUESTION_NOT_EDITABLE: 422,
      SACRED_EXERCISE_ITEM: 422,
      QUIZ_KEY_NOT_IN_OPTIONS: 422,
      QUIZ_SINGLE_KEY_COUNT: 422,
      QUIZ_LAST_ITEM: 422,
      QUIZ_ITEM_NOT_KEYED: 422,
      QUIZ_ITEM_NOT_FOUND: 404,
      QUIZ_OPTION_NOT_FOUND: 422,
      NARRATION_LINE_NOT_FOUND: 404,
      ELEMENT_NOT_FOUND: 404,
      SCENE_TYPE_NOT_EDITABLE: 422,
      ELEMENT_NOT_TEXT: 422,
      SACRED_TEXT_PINNED: 422,
      GUIDE_ANSWER_LEAK: 422,
      STALE_NOT_BY_AGENT: 422,
      VISUAL_NOT_ELIGIBLE: 422,
      VISUAL_ALREADY_ON_SLIDE: 409,
      SLIDE_IMAGES_NOT_CARRIED: 422,
      SLIDE_IMAGE_LIMIT: 422,
      VISUAL_NOT_KEPT: 502,
      UNVERIFIED_SCIENTIFIC_ISSUE_REPORTS: 409,
    };

    it('maps every code onto the folders envelope with its status', async () => {
      for (const [code, status] of Object.entries(EXPECTED_STATUSES)) {
        const error = new TeachingPackageError(
          code as TeachingPackageErrorCode,
          `message for ${code}`,
        );
        const response = teachingPackageErrorResponse(error);
        expect(response, code).not.toBeNull();
        expect(response!.status, code).toBe(status);
        expect(response!.headers.get('content-type'), code).toContain('application/json');
        const body = (await response!.json()) as { error: Record<string, unknown> };
        expect(body.error, code).toMatchObject({ code, message: `message for ${code}` });
      }
    });

    it('includes optional details in the envelope', async () => {
      const response = teachingPackageErrorResponse(
        new TeachingPackageError('INVALID_REQUEST', 'bad input', { field: 'id' }),
      );
      const body = (await response!.json()) as { error: Record<string, unknown> };
      expect(body.error).toMatchObject({
        code: 'INVALID_REQUEST',
        message: 'bad input',
        details: { field: 'id' },
      });
    });

    it('maps the stage lock error to 423 STAGE_LOCKED', async () => {
      const response = teachingPackageErrorResponse(
        new TeachingPackageStageLockedError('stage-x', 'approved'),
      );
      expect(response!.status).toBe(423);
      const body = (await response!.json()) as { error: Record<string, unknown> };
      expect(body.error).toMatchObject({
        code: 'STAGE_LOCKED',
        message: expect.stringContaining('teaching package stage locked (approved)'),
      });
    });

    it('maps a PostgreSQL unique violation (23505) to 409', async () => {
      const fake = Object.assign(new Error('duplicate key value'), { code: '23505' });
      const response = teachingPackageErrorResponse(fake);
      expect(response!.status).toBe(409);
      const body = (await response!.json()) as { error: Record<string, unknown> };
      expect(body.error).toMatchObject({ code: 'CONFLICT' });
    });

    it('returns null for unrelated errors', () => {
      expect(teachingPackageErrorResponse(new Error('unrelated'))).toBeNull();
      expect(teachingPackageErrorResponse('not an error')).toBeNull();
    });
  });
});
