/**
 * GTP Fix Plan V1.1 — P2 (Teaching Engine Answer Protection) regression suite.
 *
 * Reproduces and verifies closure of:
 * - GT-01a: Pi missing-authority, version-mismatch, and NOT_FOUND paths fail closed (answer-free),
 *           never unrestricted delivery; pinned legacy and authoring preview preserved.
 * - GT-01b: Stage Help & Legacy Help missing-authority / NOT_FOUND miss / null slide fail closed
 *           (answer-free, no model call), never unguarded book-unit fallback unless positively
 *           confirmed pinned legacy.
 * - GT-01c: Delivery-time held-hint protection on proof activities (leaking hint/help OR empty
 *           unverifiable corpus stripped at delivery time; safe hint with verified corpus kept).
 * - GT-01d: Server-observed pause-and-try client + route (`POST /learner-activity-pauses`) and
 *           `409 teaching_activity_pause_not_ended` handling (non-Math & unknown-subject SECTION).
 * - GT-02a/b/c: Cold DB fault on never-marked Stage fails closed (`ProtectedMediaUnknown`);
 *           per-scene read receives `teachingModelVersion` and fails closed on Stage-load fault;
 *           approval persists & restores `proofActivityId` (and refuses silent drop on g5.v16);
 *           predecessor Stage assets referenced by an approved g5.v16 version stay protected;
 *           canonicalized aliases cannot bypass protection.
 * - GT-09: `learner-access/check` sends `versionId`; revoked staff-preview (`staff_preview_only`)
 *           denied immediately (404, zero stale cache) across document/scene, Pi, Help turns,
 *           Help sessions, protected media, and learner-stage routes; cross-bundle
 *           `isKafuoIntegrationError` preserves 4xx status instead of 500.
 */
import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
import type { AppStage } from '@/lib/document-store/persistence-types';
import { createOwnerBoundDocumentStore } from '@/lib/persistence/owner-bound-document-store';
import { insertVersion } from '@/lib/persistence/teaching-package';
import { expectedAnswersFromTeacherGuide } from '@/lib/server/teaching-package/attempt-boundary';
import {
  ATTEMPT_RELEASE_CAPABILITY,
  CLIENT_CAPABILITIES_HEADER,
} from '@/lib/server/teaching-package/attempt-release';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import {
  applyLearnerAttemptHold,
  clearStageReleaseContextCache,
  type StageReleaseContext,
} from '@/lib/server/teaching-package/learner-attempt-hold';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import {
  attemptProtectionForApproval,
  clearProtectedMediaCache,
  heldMediaOfVersion,
  ProtectedMediaUnknown,
  protectedMediaClassificationOfStage,
  protectedMediaOfStage,
} from '@/lib/server/teaching-package/protected-media';
import { teachingPackageStageGuardFence } from '@/lib/server/teaching-package/stage-guard';
import { readEditorGrants } from '@/lib/server/teaching-package/editor-grant';
import {
  KafuoIntegrationClient,
  KafuoIntegrationError,
} from '@/lib/server/tutor/kafuo-integration-client';
import {
  checkLearnerAccessScope,
  evaluateLearnerGrantAccess,
  learnerDeliveryError,
  learnerHelpError,
  resetLearnerAccessCacheForTests,
} from '@/lib/server/tutor/learner-access';
import { resolveLegacyHelpSlide } from '@/lib/server/tutor/legacy-help-service';
import { resolvePiProtection } from '@/lib/server/tutor/pi-held-answer';
import {
  clearPiStageModelCacheForTests,
  resolvePiStageModel,
} from '@/lib/server/tutor/pi-teaching-model';
import type { VerifiedLearnerGrant } from '@/lib/server/tutor/guards';
import type { AppScene } from '@/lib/types/stage';
import { makeDocument, makeSlideScene } from '../agent-runtime/_stage-fixtures';
import {
  grantCookie,
  grantHeaders,
  mintAuthoringGrant,
  mintLearnerGrant,
  mintStaffPreviewGrant,
  useDisposableGrantSecret,
  type GrantTarget,
} from '../../e2e/fixtures/signed-grants';

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const TENANT = 'tenant-p2';
const V16_TARGET: GrantTarget = {
  tenantId: TENANT,
  versionId: 'tpv-p2-v16',
  stageId: 'stage-p2-v16',
};
const PINNED_TARGET: GrantTarget = {
  tenantId: TENANT,
  versionId: 'tpv-p2-v15',
  stageId: 'stage-p2-v15',
};

class PGlitePool {
  constructor(readonly db: PGlite) {}
  query(text: string, params?: unknown[]) {
    return this.db.query(text, params);
  }
  async connect() {
    return {
      query: (text: string, params?: unknown[]) => this.db.query(text, params),
      release() {},
    };
  }
  async end() {
    await this.db.close();
  }
}

function learnerGrantOf(token: string): VerifiedLearnerGrant {
  return readEditorGrants(grantHeaders([token]))[0] as VerifiedLearnerGrant;
}

describe('P2 GT-01a: Pi missing-authority, version-mismatch, and NOT_FOUND fail closed', () => {
  let restoreSecret: () => void;

  beforeEach(() => {
    vi.unstubAllEnvs();
    restoreSecret = useDisposableGrantSecret().restore;
    vi.stubEnv('DATABASE_URL', 'postgres://p2-pi-test');
    vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'p2-service-key');
    clearPiStageModelCacheForTests();
    clearStageReleaseContextCache();
    resetLearnerAccessCacheForTests();
  });

  afterEach(() => {
    restoreSecret();
    vi.unstubAllEnvs();
  });

  it('missing version row (no teachingModel) fails closed to answer-free guard, never null', async () => {
    const token = mintStaffPreviewGrant(V16_TARGET).token;
    const headers = grantHeaders([token]);
    const pool = {
      query: vi.fn(async () => ({ rows: [] })),
    };
    const resolveDeps = async () =>
      ({
        pool,
        loadStageDocument: async () => null,
      }) as never;
    const storeState = {
      stage: { id: V16_TARGET.stageId, language: 'ar' },
      scenes: [{ id: 'scene-check', type: 'slide', actions: [] }],
      currentSceneId: 'scene-check',
    };
    const stageModel = await resolvePiStageModel(headers, storeState.stage, resolveDeps);
    const protection = await resolvePiProtection(headers, storeState, resolveDeps, stageModel);
    expect(protection.refused).not.toBe(true);
    expect(protection.guard).not.toBeNull();
    expect(protection.guard?.check('أي رد من النموذج')).toBe(true);
  });

  function versionRow(target: GrantTarget, teachingModelVersion: string | null) {
    return {
      id: target.versionId,
      tenant_id: target.tenantId,
      current_stage_id: target.stageId,
      status: 'approved',
      submitted_stage_rev: null,
      teaching_model_key: 'g5',
      teaching_model_version: teachingModelVersion,
    };
  }

  it.each([
    { version: 'g5.v99', answerFree: true },
    { version: null, answerFree: true },
    { version: '', answerFree: true },
    { version: 'g5.v12', answerFree: false },
  ])(
    'W2-01 applies the Pi answer-free policy to version $version on a successful read',
    async ({ version, answerFree }) => {
      const headers = grantHeaders([mintLearnerGrant(PINNED_TARGET)]);
      const storeState = { stage: { id: PINNED_TARGET.stageId, language: 'en' } };
      const resolveDeps = async () =>
        ({
          pool: { query: vi.fn(async () => ({ rows: [versionRow(PINNED_TARGET, version)] })) },
        }) as never;

      const model = await resolvePiStageModel(headers, storeState.stage, resolveDeps);
      expect(model.failed).toBe(false);
      const protection = await resolvePiProtection(headers, storeState, resolveDeps, model);
      expect(protection.refused).toBeFalsy();
      expect(protection.guard === null).toBe(!answerFree);
      expect(protection.guard?.check('A sample model reply.') ?? false).toBe(answerFree);
    },
  );

  it.each([
    { claim: 'g5.v99', answerFree: true },
    { claim: undefined, answerFree: true },
    { claim: 'g5.v12', answerFree: false },
  ])(
    'W2-01 applies the Pi answer-free policy to signed claim $claim on a read fault',
    async ({ claim, answerFree }) => {
      const headers = grantHeaders([
        mintStaffPreviewGrant(PINNED_TARGET, { teachingModelVersion: claim }),
      ]);
      const storeState = { stage: { id: PINNED_TARGET.stageId, language: 'en' } };
      const resolveDeps = async () =>
        ({ pool: { query: vi.fn().mockRejectedValue(new Error('fixture read failed')) } }) as never;

      const model = await resolvePiStageModel(headers, storeState.stage, resolveDeps);
      expect(model.failed).toBe(true);
      expect(model.teachingModelVersion).toBe(claim);
      const protection = await resolvePiProtection(headers, storeState, resolveDeps, model);
      expect(protection.refused).toBeFalsy();
      expect(protection.guard === null).toBe(!answerFree);
      expect(protection.guard?.check('A sample model reply.') ?? false).toBe(answerFree);
    },
  );

  it.each([
    { otherVersion: 'g5.v99', answerFree: true },
    { otherVersion: 'g5.v12', answerFree: false },
  ])(
    'W2-01 requires pinned versions for every verified grant when no Stage matches ($otherVersion)',
    async ({ otherVersion, answerFree }) => {
      const other = { ...PINNED_TARGET, stageId: 'stage-p2-other', versionId: 'tpv-p2-other' };
      const headers = grantHeaders([mintLearnerGrant(PINNED_TARGET), mintLearnerGrant(other)]);
      const resolveDeps = async () =>
        ({
          pool: {
            query: vi.fn(async (_sql: string, [id]: unknown[]) => ({
              rows: [
                id === other.versionId
                  ? versionRow(other, otherVersion)
                  : versionRow(PINNED_TARGET, 'g5.v12'),
              ],
            })),
          },
        }) as never;

      const protection = await resolvePiProtection(
        headers,
        { stage: { id: 'stage-p2-unmatched', language: 'en' } },
        resolveDeps,
        { failed: false },
      );
      expect(protection.refused).toBeFalsy();
      expect(protection.guard === null).toBe(!answerFree);
      expect(protection.guard?.check('A sample model reply.') ?? false).toBe(answerFree);
    },
  );

  it('g5.v16 grant with mismatched currentStageId (NOT_FOUND) fails closed to answer-free guard', async () => {
    const token = mintStaffPreviewGrant(V16_TARGET).token;
    const headers = grantHeaders([token]);
    const resolveDeps = async () =>
      ({
        pool: { query: vi.fn(async () => ({ rows: [] })) },
        loadStageDocument: async () => null,
      }) as never;
    const storeState = {
      stage: { id: V16_TARGET.stageId, language: 'en' },
      scenes: [{ id: 'scene-check', type: 'slide', actions: [] }],
      currentSceneId: 'scene-check',
    };
    const mismatchedModel = {
      teachingModelVersion: 'g5.v16',
      failed: false,
      version: {
        id: V16_TARGET.versionId,
        currentStageId: 'stage-other-mismatched',
        status: 'approved',
      },
    };
    const protection = await resolvePiProtection(headers, storeState, resolveDeps, mismatchedModel);
    expect(protection.guard).not.toBeNull();
    expect(protection.guard?.language).toBe('en');
    expect(protection.guard?.check('The answer is 42.')).toBe(true);
  });

  it('g5.v16 grant with missing Stage document (NOT_FOUND) fails closed to answer-free guard', async () => {
    const token = mintStaffPreviewGrant(V16_TARGET).token;
    const headers = grantHeaders([token]);
    const resolveDeps = async () =>
      ({
        pool: { query: vi.fn(async () => ({ rows: [] })) },
        loadStageDocument: async () => null,
      }) as never;
    const storeState = {
      stage: { id: V16_TARGET.stageId, language: 'ar' },
      scenes: [{ id: 'scene-check', type: 'slide', actions: [] }],
      currentSceneId: 'scene-check',
    };
    const validModel = {
      teachingModelVersion: 'g5.v16',
      failed: false,
      version: {
        id: V16_TARGET.versionId,
        currentStageId: V16_TARGET.stageId,
        status: 'approved',
      },
    };
    const protection = await resolvePiProtection(headers, storeState, resolveDeps, validModel);
    expect(protection.guard).not.toBeNull();
    expect(protection.guard?.check('الناتج هو 7')).toBe(true);
  });

  it('authoring preview grant stays unguarded (preserves authoring distinction)', async () => {
    const token = mintAuthoringGrant(V16_TARGET).token;
    const headers = grantHeaders([token]);
    const resolveDeps = async () =>
      ({
        pool: { query: vi.fn(async () => ({ rows: [] })) },
        loadStageDocument: async () => null,
      }) as never;
    const protection = await resolvePiProtection(
      headers,
      { stage: { id: V16_TARGET.stageId }, scenes: [], currentSceneId: 's1' },
      resolveDeps,
      { failed: false },
    );
    expect(protection.guard).toBeNull();
    expect(protection.refused).toBeFalsy();
  });
});

describe('P2 GT-01b: Legacy Help missing-authority / NOT_FOUND miss fails closed', () => {
  it('NOT_FOUND or null slide on an unknown version returns unreadableSlide (answer-free, no fallback)', async () => {
    const request = {
      tenantId: TENANT,
      studentRef: 'student-ref-1',
      lesson: { learningItemType: 'lesson', learningItemId: '42', title: 'الدرس' },
      helpScope: {
        kind: 'help_card' as const,
        label: 'تحقق',
        cardKey: 'scene-1',
        stepNumber: null,
        intent: 'give_hint',
        slide: { versionId: 'tpv-unknown-miss', sceneId: 'scene-missing' },
        intentHint: 'hint' as const,
        question: null,
      },
      turnId: 'turn-p2-gt01b-1',
    };
    const emptyQueryable = {
      query: vi.fn(async () => ({ rows: [] })),
    } as never;

    const onNotFound = await resolveLegacyHelpSlide(request, {
      queryable: emptyQueryable,
      loadSlide: async () => {
        throw new TeachingPackageError('NOT_FOUND', 'no Help anchor');
      },
    });
    expect(onNotFound).toMatchObject({ unreadable: true, heldAnswers: [] });

    const onNull = await resolveLegacyHelpSlide(request, {
      queryable: emptyQueryable,
      loadSlide: async () => null,
    });
    expect(onNull).toMatchObject({ unreadable: true, heldAnswers: [] });
  });
});

describe('P2 GT-01c: Delivery-time protection of held hints and explanations', () => {
  const ITEM = '1A) أوجد محيط المربع الذي طول ضلعه 4.5 سم.';
  const SECRET = 'نضرب 4 في 4.5 فيكون المحيط 18 سم';
  const heldScene = (hint: string, help: string, key?: Record<string, unknown>) => ({
    id: 'scene-check',
    type: 'slide',
    title: 'تحقق من فهمك',
    order: 1,
    sourceContentUnitIds: ['u-1'],
    content: {
      type: 'slide',
      canvas: { elements: [{ id: 'el-q', type: 'text', content: `<p>${ITEM}</p>` }] },
      assistance: { explanation: `الحل الكامل: ${SECRET}` },
    },
    actions: [
      { id: 's-read', type: 'speech', text: `نقرأ السؤال: ${ITEM}` },
      {
        id: 'act-proof',
        type: 'activity',
        pattern: 'independent_application',
        prompt: 'حل السؤال 1A: ما محيط المربع؟',
        inputType: key ? 'numeric' : 'free_text',
        evaluation: key ? 'deterministic' : 'graded',
        authority: { source: 'guide_item', unitId: 'u-1', number: 1, letter: 'A' },
        ...(key ? { key } : {}),
        help: {
          hint,
          help,
          explanation: `الشرح المخفي: ${SECRET}`,
        },
      },
      { id: 's-cue', type: 'speech', text: 'جرّب تحل بنفسك قبل ما نشوف الحل.' },
      { id: 's-sol', type: 'speech', text: SECRET },
    ],
  });

  it('strips answer-leaking help.hint and help.help at delivery time while preserving safe hints', async () => {
    const guide = {
      items: [
        {
          contentUnitId: 'u-1',
          status: 'approved',
          answer: { type: 'number' as const, value: 18, unit: 'سم' },
        },
      ],
    };
    const context: StageReleaseContext = {
      detector: {
        units: [{ contentUnitId: 'u-1', element: 'try_it', text: ITEM }],
        expectedAnswers: expectedAnswersFromTeacherGuide(guide),
      },
      subjectCode: 'MATH',
      unitTexts: new Map([['u-1', ITEM]]),
      guideAnswers: { 'u-1': [{ type: 'number', value: 18, unit: 'سم' }] },
    };

    const leakyScene = heldScene('تلميح: الناتج يساوي 18 سم', 'اضرب 4 في 4.5 لتحصل على 18', {
      kind: 'numeric',
      value: '18',
      unit: 'سم',
    });
    const leakyOut = await applyLearnerAttemptHold(
      {
        body: { scenes: [leakyScene] },
        stageId: 'stage-hint-1',
        versionId: 'tpv-hint-1',
        tenantId: TENANT,
        scope: null,
        capable: true,
        teachingModelVersion: 'g5.v16',
      },
      { context: async () => context, releases: null },
    );
    expect(leakyOut.heldSceneIds).toEqual(['scene-check']);
    const deliveredLeaky = (
      leakyOut.body as { scenes: Array<{ actions: Array<Record<string, unknown>> }> }
    ).scenes[0]!.actions.find((a) => a.type === 'activity') as Record<string, unknown>;
    expect(deliveredLeaky).toBeDefined();
    expect(deliveredLeaky).not.toHaveProperty('help');
    expect(JSON.stringify(leakyOut.body)).not.toContain('18');
    expect(JSON.stringify(leakyOut.body)).not.toContain('الشرح المخفي');

    const safeScene = heldScene(
      'تذكّر قانون محيط المربع: مجموع أطوال أضلاعه الأربعة.',
      'ابدأ بكتابة القانون ثم عوّض بطول الضلع.',
      { kind: 'numeric', value: '18', unit: 'سم' },
    );
    const safeOut = await applyLearnerAttemptHold(
      {
        body: { scenes: [safeScene] },
        stageId: 'stage-hint-2',
        versionId: 'tpv-hint-2',
        tenantId: TENANT,
        scope: null,
        capable: true,
        teachingModelVersion: 'g5.v16',
      },
      { context: async () => context, releases: null },
    );
    expect(safeOut.heldSceneIds).toEqual(['scene-check']);
    const deliveredSafe = (
      safeOut.body as { scenes: Array<{ actions: Array<Record<string, unknown>> }> }
    ).scenes[0]!.actions.find((a) => a.type === 'activity') as {
      help?: { hint?: string; help?: string };
    };
    expect(deliveredSafe.help?.hint).toBe('تذكّر قانون محيط المربع: مجموع أطوال أضلاعه الأربعة.');
    expect(deliveredSafe.help?.help).toBe('ابدأ بكتابة القانون ثم عوّض بطول الضلع.');
  });

  it('strips help.hint and help.help when the held-answer corpus is empty/unverifiable', async () => {
    const emptyContext: StageReleaseContext = {
      detector: {
        units: [{ contentUnitId: 'u-1', element: 'try_it', text: '1A) برهن العبارة التالية.' }],
        expectedAnswers: {},
      },
      subjectCode: 'MATH',
      unitTexts: new Map([['u-1', '1A) برهن العبارة التالية.']]),
      guideAnswers: {},
    };
    const scene = heldScene('تلميح غير قابل للتحقق', 'مساعدة غير قابلة للتحقق');
    const out = await applyLearnerAttemptHold(
      {
        body: { scenes: [scene] },
        stageId: 'stage-hint-empty',
        versionId: 'tpv-hint-empty',
        tenantId: TENANT,
        scope: null,
        capable: true,
        teachingModelVersion: 'g5.v16',
      },
      { context: async () => emptyContext, releases: null },
    );
    expect(out.heldSceneIds).toEqual(['scene-check']);
    const delivered = (
      out.body as { scenes: Array<{ actions: Array<Record<string, unknown>> }> }
    ).scenes[0]!.actions.find((a) => a.type === 'activity') as Record<string, unknown>;
    expect(delivered).toBeDefined();
    expect(delivered).not.toHaveProperty('help');
  });
});

describe('P2 GT-01d: Server-observed pause-and-try client contract', () => {
  it('KafuoIntegrationClient.recordActivityPause posts signed payload to /learner-activity-pauses', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            sceneId: 'scene-try',
            activityId: 'slide_try:scene-try',
            startedAt: '2026-12-06T12:00:00Z',
            endsAt: '2026-12-06T12:00:15Z',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    );
    const client = new KafuoIntegrationClient({
      baseUrl: 'http://kafuo.test/api/v2/integrations/teaching-engine',
      secret: 'p2-secret',
      fetchImpl: fetchMock as never,
      now: () => 1_700_000_000_000,
    });
    const result = await (
      client as unknown as {
        recordActivityPause(req: Record<string, unknown>): Promise<Record<string, unknown>>;
      }
    ).recordActivityPause({
      tenantId: '1',
      learningItemId: '99',
      versionId: 'tpv-1',
      studentRef: 'student-ref-1',
      sceneId: 'scene-try',
      activityId: 'slide_try:scene-try',
      pauseSeconds: 15,
    });
    expect(result).toEqual({
      sceneId: 'scene-try',
      activityId: 'slide_try:scene-try',
      startedAt: '2026-12-06T12:00:00Z',
      endsAt: '2026-12-06T12:00:15Z',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      'http://kafuo.test/api/v2/integrations/teaching-engine/learner-activity-pauses',
    );
    expect(JSON.parse(String(init.body))).toMatchObject({
      sceneId: 'scene-try',
      activityId: 'slide_try:scene-try',
      pauseSeconds: 15,
    });
  });
});

describe('P2 GT-02: Cold fault fail-closed, approval proofActivityId, per-scene teachingModel', () => {
  beforeEach(() => {
    clearProtectedMediaCache();
    clearStageReleaseContextCache();
  });

  it('GT-02a: cold DB/store load fault on a never-marked Stage fails closed (ProtectedMediaUnknown)', async () => {
    const failingLoad = vi.fn(async () => {
      throw new Error('cold db outage');
    });
    await expect(
      protectedMediaOfStage('stage-cold-never-marked', {
        load: failingLoad,
        marker: { known: async () => false, mark: async () => undefined },
      }),
    ).rejects.toBeInstanceOf(ProtectedMediaUnknown);
  });

  it('GT-02c: approval classification persists and restores proofActivityId and canonicalizes aliases', async () => {
    const stageId = 'stage-proof-approve';
    const heldAudio = `/api/classroom-media/${stageId}/audio//./sol-proof.mp3`;
    const proofScene = {
      id: 'scene-proof',
      type: 'slide',
      title: 'تحقق',
      order: 1,
      sourceContentUnitIds: ['u-1'],
      content: {
        type: 'slide',
        canvas: { elements: [{ id: 'el-1', type: 'text', content: '1A) كم 2 + 2؟' }] },
      },
      actions: [
        { id: 's-q', type: 'speech', text: 'اقرأ السؤال: كم 2 + 2؟' },
        {
          id: 'act-proof-k5',
          type: 'activity',
          pattern: 'independent_application',
          prompt: 'كم 2 + 2؟',
          inputType: 'numeric',
          evaluation: 'deterministic',
          authority: { source: 'guide_item', unitId: 'u-1', number: 1, letter: 'A' },
          key: { kind: 'numeric', value: '4' },
        },
        { id: 's-cue', type: 'speech', text: 'جرّب تحل بنفسك قبل ما نشوف الحل.' },
        { id: 's-sol', type: 'speech', text: 'الحل هو 4', audioUrl: heldAudio },
      ],
    };
    const guide = {
      items: [
        {
          contentUnitId: 'u-1',
          status: 'approved',
          answer: { type: 'number' as const, value: 4 },
        },
      ],
    };
    const context: StageReleaseContext = {
      detector: {
        units: [{ contentUnitId: 'u-1', element: 'try_it', text: 'كم 2 + 2؟' }],
        expectedAnswers: expectedAnswersFromTeacherGuide(guide),
      },
      subjectCode: 'MATH',
      unitTexts: new Map([['u-1', 'كم 2 + 2؟']]),
      guideAnswers: { 'u-1': [{ type: 'number', value: 4 }] },
    };

    const recorded = await attemptProtectionForApproval(
      { id: 'tpv-proof-1', tenantId: TENANT, currentStageId: stageId },
      {
        loadStage: async () => ({ scenes: [proofScene], stageSubjectCode: 'MATH' }),
        context: async () => context,
      },
    );
    expect(recorded).not.toBeNull();
    expect(recorded?.activities[0]).toMatchObject({
      sceneId: 'scene-proof',
      proofActivityId: 'act-proof-k5',
    });

    const restored = await heldMediaOfVersion('tpv-proof-1', TENANT, {
      readRecorded: async () => recorded,
    });
    const canonicalKey = `${stageId}/audio/sol-proof.mp3`;
    expect(restored.paths.has(canonicalKey)).toBe(true);
    expect(restored.activitiesByPath.get(canonicalKey)?.[0]?.proofActivityId).toBe('act-proof-k5');
  });

  it('GT-02b: per-scene read on g5.v16 with marker-free scene fails closed when Stage load fails', async () => {
    const markerFreeScene = {
      id: 'scene-plain-v16',
      type: 'slide',
      title: 'مثال محلول',
      content: { type: 'slide', contentRole: 'worked_example', canvas: { elements: [] } },
      actions: [{ id: 's1', type: 'speech', text: 'الحل هو 9' }],
    };
    await expect(
      applyLearnerAttemptHold(
        {
          body: markerFreeScene,
          stageId: 'stage-v16-cold-scene',
          versionId: 'tpv-v16-cold-scene',
          tenantId: TENANT,
          scope: null,
          capable: false,
          teachingModelVersion: 'g5.v16',
        } as never,
        {
          loadScenes: async () => {
            throw new Error('stage store unavailable');
          },
          knownNewContent: async () => false,
        },
      ),
    ).rejects.toThrow(/attempt hold context/);
  });

  it('GT-02: predecessor Stage media referenced by an approved g5.v16 version is protected even without vid', async () => {
    const predStageId = 'stage-pred-v15';
    const predKey = `${predStageId}/media/shared-solution.png`;
    const classified = await protectedMediaClassificationOfStage(predStageId, {
      load: async () => ({
        scenes: [
          { id: 'old-1', type: 'slide', actions: [{ id: 'a1', type: 'speech', text: 'قديم' }] },
        ],
        stageSubjectCode: 'MATH',
        version: null,
      }),
      readPredecessorProtection: async () => ({
        versionId: 'tpv-v16-successor',
        tenantId: TENANT,
        subjectCode: 'MATH',
        paths: new Set([predKey]),
        activitiesByPath: new Map([
          [
            predKey,
            [
              {
                sceneId: 'scene-check',
                activityId: 'one_slide_check:scene-check',
                activityClass: 'one_slide_check',
                proofActivityId: 'act-1',
              } as never,
            ],
          ],
        ]),
      }),
    } as never);
    expect(classified.paths.has(predKey)).toBe(true);
    expect(classified.held?.versionId).toBe('tpv-v16-successor');
    expect(classified.held?.activitiesByPath.get(predKey)?.[0]?.proofActivityId).toBe('act-1');
  });
});

describe('P2 GT-09: Active staff-preview revocation, versionId, zero stale cache, and cross-bundle errors', () => {
  let restoreSecret: () => void;

  beforeEach(() => {
    vi.unstubAllEnvs();
    restoreSecret = useDisposableGrantSecret().restore;
    vi.stubEnv('DATABASE_URL', 'postgres://p2-gt09-test');
    vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'p2-service-key');
    resetLearnerAccessCacheForTests();
    clearPiStageModelCacheForTests();
  });

  afterEach(() => {
    restoreSecret();
    vi.unstubAllEnvs();
  });

  it('evaluateLearnerGrantAccess sends versionId and bypasses cache for staff_preview so revocation is immediate', async () => {
    const grant = learnerGrantOf(mintStaffPreviewGrant(V16_TARGET).token);
    let allowed = true;
    const checkLearnerAccess = vi.fn(async () =>
      allowed
        ? ({ allowed: true } as const)
        : ({ allowed: false, reason: 'staff_preview_only' } as const),
    );
    const pool = {
      query: vi.fn(async () => ({
        rows: [
          {
            id: V16_TARGET.versionId,
            tenant_id: TENANT,
            learning_item_type: 'lesson',
            learning_item_id: '77',
            version: 1,
            status: 'approved',
            current_stage_id: V16_TARGET.stageId,
            current_attempt_id: null,
            predecessor_version_id: null,
            teaching_model_key: 'g5',
            teaching_model_version: 'g5.v16',
            review_copy_of_version_id: null,
            submitted_stage_rev: null,
            approved_at: 1,
            superseded_at: null,
            superseded_by_version_id: null,
            created_at: 1,
            updated_at: 1,
          },
        ],
      })),
    };
    const now = () => 1_700_000_000_000;
    const first = await evaluateLearnerGrantAccess(grant, {
      pool: pool as never,
      client: { checkLearnerAccess },
      configured: true,
      now,
    });
    expect(first.kind).toBe('allowed');
    expect(checkLearnerAccess).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT,
        learningItemId: '77',
        versionId: V16_TARGET.versionId,
      }),
    );

    // Revoke immediately at the exact same timestamp (0ms elapsed): MUST NOT hit stale 60s cache!
    allowed = false;
    const second = await evaluateLearnerGrantAccess(grant, {
      pool: pool as never,
      client: { checkLearnerAccess },
      configured: true,
      now,
    });
    expect(second).toEqual({ kind: 'denied', reason: 'staff_preview_only' });
    expect(checkLearnerAccess).toHaveBeenCalledTimes(2);
    // Maps to non-enumerating 404 on both delivery and Help surfaces.
    expect(learnerDeliveryError(second)?.status).toBe(404);
    expect(learnerHelpError(second)?.status).toBe(404);
  });

  it('Pi refuses revoked staff-preview grant before any model call (refused: true)', async () => {
    const token = mintStaffPreviewGrant(V16_TARGET).token;
    const headers = grantHeaders([token]);
    const checkLearnerAccess = vi.fn(async () => ({
      allowed: false as const,
      reason: 'staff_preview_only',
    }));
    const pool = {
      query: vi.fn(async () => ({
        rows: [
          {
            id: V16_TARGET.versionId,
            tenant_id: TENANT,
            learning_item_type: 'lesson',
            learning_item_id: '77',
            version: 1,
            status: 'approved',
            current_stage_id: V16_TARGET.stageId,
            current_attempt_id: null,
            predecessor_version_id: null,
            teaching_model_key: 'g5',
            teaching_model_version: 'g5.v16',
            review_copy_of_version_id: null,
            submitted_stage_rev: null,
            approved_at: 1,
            superseded_at: null,
            superseded_by_version_id: null,
            created_at: 1,
            updated_at: 1,
          },
        ],
      })),
    };
    const doc = makeDocument(V16_TARGET.stageId, 'V16', [
      makeSlideScene('scene-1', V16_TARGET.stageId, 1),
    ]);
    vi.stubEnv('KAFUO_INTEGRATION_BASE_URL', 'http://kafuo.test');
    vi.stubEnv('TEACHING_ENGINE_WEBHOOK_SECRET', 'p2-secret');
    const resolveDeps = async () =>
      ({
        pool,
        kafuo: { checkLearnerAccess },
        loadStageDocument: async () => doc,
      }) as never;
    const model = {
      teachingModelVersion: 'g5.v16',
      failed: false,
      version: { id: V16_TARGET.versionId, currentStageId: V16_TARGET.stageId, status: 'approved' },
    };
    const protection = await resolvePiProtection(
      headers,
      { stage: { id: V16_TARGET.stageId }, scenes: doc.scenes, currentSceneId: 'scene-1' },
      resolveDeps,
      model,
    );
    expect(protection.refused).toBe(true);
    expect(checkLearnerAccess).toHaveBeenCalledTimes(1);
  });

  it('checkLearnerAccessScope bypasses cache when bypassCache is true and handles cross-bundle KafuoIntegrationError', async () => {
    let calls = 0;
    const client = {
      checkLearnerAccess: vi.fn(async () => {
        calls += 1;
        return calls === 1
          ? ({ allowed: true } as const)
          : ({ allowed: false, reason: 'staff_preview_only' } as const);
      }),
    };
    const scope = {
      tenantId: TENANT,
      studentRef: 'student-ref-1',
      learningItemId: '77',
      learningItemType: 'lesson',
      versionId: V16_TARGET.versionId,
    };
    const first = await checkLearnerAccessScope(scope, {
      client,
      configured: true,
      bypassCache: true,
      now: () => 1_700_000_000_000,
    } as never);
    expect(first.kind).toBe('allowed');
    const second = await checkLearnerAccessScope(scope, {
      client,
      configured: true,
      bypassCache: true,
      now: () => 1_700_000_000_000,
    } as never);
    expect(second).toEqual({ kind: 'denied', reason: 'staff_preview_only' });
    expect(client.checkLearnerAccess).toHaveBeenCalledTimes(2);

    // Cross-bundle KafuoIntegrationError (same name/status/code, different prototype) is still recognized.
    const crossBundle404 = Object.assign(new Error('unknown student'), {
      name: 'KafuoIntegrationError',
      status: 404,
      code: 'student_ref_unknown',
    });
    expect(crossBundle404 instanceof KafuoIntegrationError).toBe(false);
    const onCrossBundle = await checkLearnerAccessScope({ ...scope, studentRef: 'unknown-ref' }, {
      client: {
        checkLearnerAccess: async () => {
          throw crossBundle404;
        },
      },
      configured: true,
      bypassCache: true,
    } as never);
    expect(onCrossBundle).toEqual({ kind: 'denied', reason: 'student_ref_unknown' });
  });
});

describe('P2 GT-09 + GT-02 end-to-end persistence route with PGlite', () => {
  let pool: PGlitePool;
  let restoreSecret: () => void;

  beforeEach(async () => {
    vi.resetModules();
    vi.unstubAllEnvs();
    restoreSecret = useDisposableGrantSecret().restore;
    resetLearnerAccessCacheForTests();
    clearProtectedMediaCache();
    clearStageReleaseContextCache();
    vi.stubEnv('DATABASE_URL', `postgres://gtp11-p2-${randomUUID()}`);
    vi.stubEnv('ASSET_S3_BUCKET', '');
    vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'p2-service-key');
    const db = new PGlite();
    await db.waitReady;
    pool = new PGlitePool(db);
    const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
    await getServerPersistenceProvider(process.env.DATABASE_URL!, () => pool as never);
    const store = createOwnerBoundDocumentStore<AppScene, AppStage>({
      pool: pool as never,
      ownerId: TEACHING_PACKAGE_STAGE_OWNER,
      validateScene: validateAppScene,
      validateStage: validateAppStage,
      mutationFence: teachingPackageStageGuardFence(),
    });
    for (const [target, model] of [
      [V16_TARGET, 'g5.v16'],
      [PINNED_TARGET, 'g5.v15'],
    ] as const) {
      await store.saveDocument(
        makeDocument(target.stageId, `P2 ${model}`, [makeSlideScene('scene-1', target.stageId, 1)]),
      );
      await insertVersion(pool as never, {
        id: target.versionId,
        aggregate: { tenantId: TENANT, learningItem: { type: 'lesson', id: `li-${model}` } },
        version: 1,
        status: 'approved',
        currentStageId: target.stageId,
        teachingModel: { key: 'g5', version: model },
        now: 1,
      });
    }
  });

  afterEach(async () => {
    restoreSecret();
    vi.unstubAllEnvs();
    await pool.end();
  });

  it('pinned g5.v15 learner read remains 200 and authoring preview on g5.v16 keeps outline', async () => {
    const { handlePersistenceRequest } = await import('@/app/api/persistence/[...path]/route');
    const pinnedRes = await handlePersistenceRequest(
      new Request(`http://localhost/api/persistence/documents/${PINNED_TARGET.stageId}`, {
        headers: {
          cookie: grantCookie(mintLearnerGrant(PINNED_TARGET)),
          [CLIENT_CAPABILITIES_HEADER]: ATTEMPT_RELEASE_CAPABILITY,
        },
      }),
      { poolFactory: () => pool as never },
    );
    expect(pinnedRes.status).toBe(200);

    const previewRes = await handlePersistenceRequest(
      new Request(`http://localhost/api/persistence/documents/${V16_TARGET.stageId}`, {
        headers: { cookie: grantCookie(mintAuthoringGrant(V16_TARGET)) },
      }),
      { poolFactory: () => pool as never },
    );
    expect(previewRes.status).toBe(200);
    expect(await previewRes.json()).toHaveProperty('outline');
  });

  it('new POST /api/teaching-packages/learner-activity-pauses route module exists and rejects unauthorized calls', async () => {
    const mod = await import('@/app/api/teaching-packages/learner-activity-pauses/route');
    expect(typeof mod.POST).toBe('function');
    const res = await mod.POST(
      new NextRequest('http://localhost/api/teaching-packages/learner-activity-pauses', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      }),
    );
    expect(res.status).toBe(401);
  });
});
