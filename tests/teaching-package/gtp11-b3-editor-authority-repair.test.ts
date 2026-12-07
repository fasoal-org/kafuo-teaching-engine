import { randomUUID } from 'node:crypto';

import { PGlite } from '@electric-sql/pglite';
import type { Action } from '@openmaic/dsl';
import type { SceneOutline } from '@openmaic/generation';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpDocumentStore } from '@openmaic/storage';

import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
import type {
  AppDocument,
  AppDocumentOutline,
  AppStage,
} from '@/lib/document-store/persistence-types';
import { createOwnerBoundDocumentStore } from '@/lib/persistence/owner-bound-document-store';
import {
  bindStageSceneRevs,
  clearStageSceneRevs,
  fetchSceneRevisions,
  manifestSceneRevs,
  revisionAwareFetch,
  withExpectedSceneRevs,
} from '@/lib/persistence/scene-revision-registry';
import {
  insertAttempt,
  insertVersion,
  upsertContentUnits,
  upsertSourceContext,
} from '@/lib/persistence/teaching-package';
import { ACTIVITY_AUTHORITY_MISSING_CODE } from '@/lib/server/teaching-package/activity-generation-gate';
import {
  buildEditorGrantPayload,
  grantCookieValueForRedeem,
} from '@/lib/server/teaching-package/editor-grant';
import { guideAnswerContextOf } from '@/lib/server/teaching-package/guide-answer-context';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import { regenerateOneScene } from '@/lib/server/teaching-package/regenerate-one-scene';
import { teachingPackageStageGuardFence } from '@/lib/server/teaching-package/stage-guard';
import type { AppScene } from '@/lib/types/stage';
import { F7_ITEM, F7_PROOF, heldScene } from '../../e2e/fixtures/gtp11-stack';

/**
 * L3 correction B3 (independent L3 audit of 7 Dec 2026, C-R / O-4): a teacher's review is
 * manual correction, never an automatic AI repair.
 *
 * The editor's "Regenerate slide" ran the activity gate's bounded authority repair — one more
 * model call when the narration's assessment had no trusted answer authority — under the
 * editor write grant alone.
 *
 * Part 1: the real `regenerateOneScene` with a stubbed model (every model call counted).
 * Part 2: the teacher's manual correction through the real persistence route over PGlite,
 * then the real Submit / Approve, with every AI SDK entry point replaced by a counter.
 * (That the editor routes themselves ask for no repair is pinned in
 * `scene-regeneration-route.test.ts` and `scene-insertion-route.test.ts`.)
 */

const ai = vi.hoisted(() => ({ calls: [] as string[] }));

vi.mock('ai', async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  const counted = (name: string) => () => {
    ai.calls.push(name);
    throw new Error(`unexpected AI provider call: ${name}`);
  };
  return {
    ...original,
    generateText: counted('generateText'),
    streamText: counted('streamText'),
    generateObject: counted('generateObject'),
    streamObject: counted('streamObject'),
    embed: counted('embed'),
    embedMany: counted('embedMany'),
  };
});

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const V16 = { key: 'g5', version: 'g5.v16' };
const NOW = 1_785_900_000_000;
const HELD = 'scene-held';
type Activity = Record<string, unknown>;

const TEACHER_GUIDE = {
  guideId: 'tg-b3',
  items: [
    {
      contentUnitId: 'u-1',
      label: '1A',
      status: 'approved',
      answer: { type: 'number', value: 12, unit: 'سم' },
    },
  ],
};
const BOOK_STRUCTURE = {
  templateVersionId: '3',
  rules: [],
  units: [
    {
      contentUnitId: 'u-1',
      kind: 'UNDERSTANDING_CHECK',
      element: 'try_it' as const,
      required: true,
      partIndex: 1,
    },
  ],
};

// ---------------------------------------------------------------------------------------
// Part 1 — regeneration: the bounded authority repair needs more than the editor grant
// ---------------------------------------------------------------------------------------

describe('L3 correction B3 · regeneration: no authority-repair call without authorization (g5.v16)', () => {
  const STAGE_ID = 'stage-b3';
  const stage = {
    id: STAGE_ID,
    name: 'Stage B3',
    createdAt: 1,
    updatedAt: 1,
    language: 'ar',
    subjectCode: 'MATH',
  } as unknown as AppStage;
  const outline = {
    id: 'o1',
    type: 'slide',
    title: 'تطبيق مستقل',
    description: 'تطبيق مستقل على المربع',
    keyPoints: ['محيط المربع'],
    order: 1,
    slideType: 'content',
    contentRole: 'check_understanding',
    sourceContentUnitIds: ['u-1'],
  } as unknown as SceneOutline;
  const outlineSnapshot = {
    outlines: [outline],
    createdAt: 1,
    updatedAt: 1,
  } as unknown as AppDocumentOutline;
  const guideAnswers = guideAnswerContextOf({
    teachingModel: V16,
    snapshot: { bookStructure: BOOK_STRUCTURE, teacherGuide: TEACHER_GUIDE } as never,
    units: [{ unitId: 'u-1', normalizedText: F7_ITEM }] as never,
    language: 'ar',
  })!;

  const speech = { id: 's1', type: 'speech', text: 'نطبّق على سؤال من الكتاب.' } as Action;
  const VALID = {
    id: 'act-1a',
    type: 'activity',
    pattern: 'independent_application',
    prompt: 'حل السؤال 1A: ما طول ضلع المربع؟',
    inputType: 'numeric',
    evaluation: 'deterministic',
    key: { kind: 'numeric', value: '12', unit: 'سم' },
    authority: { source: 'guide_item', unitId: 'u-1', number: 1, letter: 'A' },
  } as unknown as Action;
  /** The same assessment keyed with an answer the guide does not approve. */
  const INVALID = { ...VALID, key: { kind: 'numeric', value: '13', unit: 'سم' } } as Action;

  const scene = {
    id: 's1',
    stageId: STAGE_ID,
    outlineId: 'o1',
    order: 1,
    title: 'تطبيق مستقل',
    type: 'slide',
    createdAt: 1,
    updatedAt: 1,
    sourceContentUnitIds: ['u-1'],
    content: {
      type: 'slide',
      contentRole: 'explanation',
      contentKind: 'concept',
      canvas: { id: 'c1', type: 'content', elements: [], viewportSize: 1000 },
    },
    actions: [speech, VALID],
  } as unknown as AppScene;

  /** `narrations`: what the model answers, call after call (the last one repeats). */
  const regenerate = async (narrations: Action[][], authorityRepair?: boolean) => {
    let call = 0;
    const generateActions = vi.fn(async () => {
      const answer = narrations[Math.min(call, narrations.length - 1)]!;
      call += 1;
      return answer.map((action) => ({ ...action }));
    });
    const otherModelCalls = vi.fn(async () => '');
    const result = await regenerateOneScene({
      scene,
      scenes: [scene],
      stage,
      outlineSnapshot,
      instruction: 'Clarify wording',
      teachingModel: V16,
      guideAnswers,
      governed: {
        flowContext: {
          teachingModelKey: 'g5',
          teachingModelVersion: 'g5.v16',
          stageKey: 'outcome_check_understanding',
          flowIndex: 2,
          instructions: 'Check independent application.',
        } as never,
        resolvedSkills: [],
        teachingModel: V16,
      },
      aiCallFor: () => otherModelCalls,
      registerPolicy: null,
      refuseFallbackActions: true,
      narrationOnly: true,
      generateActions: generateActions as never,
      now: () => 42,
      ...(authorityRepair === undefined ? {} : { authorityRepair }),
    });
    if (!result.ok) throw new Error(JSON.stringify(result));
    const produced = result.scene as unknown as {
      actions?: Activity[];
      generationIssues?: AppScene['generationIssues'];
    };
    return {
      modelCalls: generateActions.mock.calls.length + otherModelCalls.mock.calls.length,
      activity: (produced.actions ?? []).find((action) => action.id === 'act-1a'),
      mark: (produced.generationIssues ?? []).find(
        (issue) => issue.code === ACTIVITY_AUTHORITY_MISSING_CODE,
      ),
    };
  };

  it('test 5: editor permissions alone — an invalid assessment costs ONE model call, no repair call', async () => {
    const editor = await regenerate(
      [
        [speech, INVALID],
        [speech, VALID],
      ],
      false,
    );

    // The teacher's own "Regenerate slide" is the one call; the repair is never asked.
    expect(editor.modelCalls).toBe(1);
    // The assessment is not accepted either: it stays required and unvalidated, and the
    // slide carries the blocking mark the teacher reads and corrects by hand.
    expect(editor.activity).toMatchObject({
      pattern: 'independent_application',
      unvalidated: true,
    });
    expect(editor.mark?.message ?? '').not.toBe('');
    expect(editor.mark?.requiredObligations).toEqual([
      expect.objectContaining({ taskIdentity: 'guide_item:u-1:1:A' }),
    ]);
  });

  it('test 6: an authorized run keeps the bounded repair — exactly one more call, and it can clear', async () => {
    const repaired = await regenerate([
      [speech, INVALID],
      [speech, VALID],
    ]);
    expect(repaired.modelCalls).toBe(2);
    expect(repaired.activity?.unvalidated).toBeUndefined();
    expect(repaired.mark).toBeUndefined();

    // Bounded: a repair that fails again is not asked a third time.
    const stillInvalid = await regenerate([[speech, INVALID]]);
    expect(stillInvalid.modelCalls).toBe(2);
    expect(stillInvalid.activity).toMatchObject({ unvalidated: true });
    expect(stillInvalid.mark).toBeDefined();
  });

  it('a valid narration is one call either way (nothing to repair)', async () => {
    expect((await regenerate([[speech, VALID]], false)).modelCalls).toBe(1);
    expect((await regenerate([[speech, VALID]])).modelCalls).toBe(1);
    expect((await regenerate([[speech, VALID]], false)).mark).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------------------
// Part 2 — the teacher's manual correction: validated, never repaired by a model
// ---------------------------------------------------------------------------------------

class PGlitePool {
  constructor(readonly db: PGlite) {}
  async query(text: string, params?: unknown[]) {
    return this.db.query(text, params);
  }
  async connect() {
    return {
      query: (text: string, params?: unknown[]) => this.query(text, params),
      release() {},
    };
  }
  async end() {
    await this.db.close();
  }
}

describe('L3 correction B3 · teacher review: manual correction through the editor (g5.v16)', () => {
  const TENANT = 'tenant-b3';
  let pool: PGlitePool;
  let cookie = '';
  let store: HttpDocumentStore<AppScene, AppStage>;
  let fetchImpl: typeof fetch;
  let lastStatus = 0;
  let counter = 0;

  beforeEach(async () => {
    vi.resetModules();
    vi.unstubAllEnvs();
    vi.stubEnv('DATABASE_URL', `postgres://b3-${randomUUID()}`);
    vi.stubEnv('ASSET_S3_BUCKET', '');
    vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'b3-key');
    ai.calls.length = 0;
    const db = new PGlite();
    await db.waitReady;
    pool = new PGlitePool(db);
    const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
    await getServerPersistenceProvider(process.env.DATABASE_URL!, () => pool as never);

    fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost');
      const headers = new Headers(init?.headers);
      headers.set('cookie', cookie);
      if (url.pathname.startsWith('/api/persistence/')) {
        const { handlePersistenceRequest } = await import('@/app/api/persistence/[...path]/route');
        const response = await handlePersistenceRequest(new Request(url, { ...init, headers }), {
          poolFactory: () => pool as never,
        });
        lastStatus = response.status;
        return response;
      }
      const revisions = /^\/api\/stages\/([^/]+)\/scene-revisions$/.exec(url.pathname);
      if (revisions) {
        const { GET } = await import('@/app/api/stages/[id]/scene-revisions/route');
        return GET(new NextRequest(url, { headers }), {
          params: Promise.resolve({ id: decodeURIComponent(revisions[1]!) }),
        });
      }
      throw new Error(`unrouted ${url.pathname}`);
    }) as typeof fetch;

    store = new HttpDocumentStore<AppScene, AppStage>({
      baseUrl: '/api/persistence',
      headers: async (context) => withExpectedSceneRevs({}, context),
      fetch: revisionAwareFetch(fetchImpl),
      validateScene: validateAppScene,
      validateStage: validateAppStage,
    });
  });

  afterEach(async () => {
    // Test 7: nothing a teacher did in this file reached an AI provider.
    expect(ai.calls).toEqual([]);
    clearStageSceneRevs();
    await pool.end();
    vi.unstubAllEnvs();
  });

  /** A g5.v16 draft: one slide whose required assessment is book item 1A (12 سم). */
  async function seedDraft(): Promise<{ stageId: string; versionId: string }> {
    counter += 1;
    const stageId = `stage-b3-${counter}`;
    const versionId = `tpv-b3-${counter}`;
    const attemptId = `tpa-b3-${counter}`;
    const learningItem = { type: 'lesson' as const, id: `li-b3-${counter}` };
    await createOwnerBoundDocumentStore<AppScene, AppStage>({
      pool,
      ownerId: TEACHING_PACKAGE_STAGE_OWNER,
      validateScene: validateAppScene,
      validateStage: validateAppStage,
      mutationFence: teachingPackageStageGuardFence(),
    }).saveDocument({
      stage: {
        id: stageId,
        name: 'b3',
        language: 'ar',
        createdAt: NOW,
        updatedAt: NOW,
      } as AppStage,
      scenes: [heldScene(stageId)],
      outline: {
        outlines: [
          {
            id: 'o-held',
            type: 'slide',
            order: 1,
            title: 'تطبيق مستقل',
            description: 'تطبيق مستقل على محيط المربع',
            keyPoints: ['محيط المربع'],
            slideType: 'content',
            contentRole: 'check_understanding',
            sourceContentUnitIds: ['u-1'],
          },
        ],
        requirement: 'b3',
        generationComplete: true,
        createdAt: NOW,
        updatedAt: NOW,
      },
    } as unknown as AppDocument);
    await insertVersion(pool as never, {
      id: versionId,
      aggregate: { tenantId: TENANT, learningItem },
      version: 1,
      status: 'draft',
      currentStageId: stageId,
      teachingModel: V16,
      now: 1,
    });
    await insertAttempt(pool as never, {
      id: attemptId,
      aggregate: { tenantId: TENANT, learningItem },
      kind: 'initial',
      status: 'succeeded',
      requestedByActorRef: 'actor-b3',
      teachingModel: V16,
      inputSnapshot: {
        learningItem,
        teachingModel: V16,
        learningObjectives: [],
        contentUnitRefs: [],
        sourceRefs: [],
        generationContext: {},
        generationOptions: {},
        requirementDigest: '0'.repeat(64),
        requirementPreview: 'b3',
        pdfContentSummary: null,
        requestedAt: 1,
        subjectCode: 'MATH',
        bookStructure: BOOK_STRUCTURE,
        teacherGuide: TEACHER_GUIDE,
      } as never,
      now: 1,
    });
    await pool.query('UPDATE teaching_package_versions SET current_attempt_id = $2 WHERE id = $1', [
      versionId,
      attemptId,
    ]);
    await pool.query(
      'UPDATE teaching_package_generation_attempts SET version_id = $2 WHERE id = $1',
      [attemptId, versionId],
    );
    await upsertSourceContext(pool as never, {
      tenantId: TENANT,
      attemptId,
      contentResourceId: `cr-b3-${counter}`,
      measuredSha256: '0'.repeat(64),
      text: F7_ITEM,
      sourceKind: 'kafuo_normalized',
      normalizedPackageId: `np-b3-${counter}`,
      normalizedSchemaVersion: '1',
    });
    await upsertContentUnits(pool as never, {
      tenantId: TENANT,
      attemptId,
      units: [{ unitId: 'u-1', orderIndex: 0, role: 'explanation', normalizedText: F7_ITEM }],
    });
    const { token } = buildEditorGrantPayload({
      tenantId: TENANT,
      versionId,
      stageId,
      capability: 'write',
    });
    cookie = `teaching_package_grant=${encodeURIComponent(
      grantCookieValueForRedeem(new Headers(), token, stageId),
    )}`;
    return { stageId, versionId };
  }

  /** The teacher opening the draft, then saving the slide with its assessment corrected. */
  async function correct(stageId: string, change: (proof: Activity) => Activity): Promise<void> {
    const document = await store.loadDocument(stageId);
    const manifest = await fetchSceneRevisions(stageId, fetchImpl);
    bindStageSceneRevs(stageId, manifestSceneRevs(manifest!));
    const scene = (document as unknown as AppDocument).scenes[0]! as AppScene;
    await store.putScene(stageId, {
      ...scene,
      actions: ((scene as unknown as { actions: Activity[] }).actions ?? []).map((action) =>
        action.id === F7_PROOF ? change(action) : action,
      ),
    } as unknown as AppScene);
  }

  async function stored(stageId: string) {
    const result = await pool.query(
      'SELECT data FROM document_scenes WHERE stage_id = $1 AND id = $2',
      [stageId, HELD],
    );
    const row = result.rows[0] as { data: unknown } | undefined;
    const data = row ? (typeof row.data === 'string' ? JSON.parse(row.data) : row.data) : null;
    return data as {
      actions?: Activity[];
      generationIssues?: Array<{ code: string; message: string }>;
    } | null;
  }

  const proofOf = (scene: { actions?: Activity[] } | null) =>
    (scene?.actions ?? []).find((action) => action.id === F7_PROOF);

  const lifecycle = () => import('@/lib/server/teaching-package/lifecycle');
  const submit = async (versionId: string) =>
    (await lifecycle()).submitForReview(pool as never, {
      tenantId: TENANT,
      versionId,
      actorRef: 'teacher-b3',
    });
  const approve = async (versionId: string) =>
    (await lifecycle()).approve(pool as never, {
      tenantId: TENANT,
      versionId,
      actorRef: 'reviewer-b3',
    });

  it('tests 1, 2 and 4: a teacher corrects the question, its answer and its explanation by hand; it is validated and goes on to Approve', async () => {
    const { stageId, versionId } = await seedDraft();

    await correct(stageId, (proof) => ({
      ...proof,
      prompt: 'السؤال 1A: أوجد طول ضلع المربع الذي محيطه 48 سم.',
      key: { kind: 'numeric', value: '12.0', unit: 'سم' },
      help: { hint: 'للمربع أربعة أضلاع متساوية', explanation: 'نقسم 48 على 4 فيكون الناتج 12 سم' },
    }));
    expect(lastStatus).toBeLessThan(300);

    const after = await stored(stageId);
    expect(proofOf(after)).toMatchObject({
      prompt: 'السؤال 1A: أوجد طول ضلع المربع الذي محيطه 48 سم.',
      key: { kind: 'numeric', value: '12.0', unit: 'سم' },
      help: { explanation: 'نقسم 48 على 4 فيكون الناتج 12 سم' },
      evaluation: 'deterministic',
    });
    expect(proofOf(after)?.unvalidated).toBeUndefined();
    expect(after?.generationIssues ?? []).toEqual([]);
    expect((await submit(versionId)).status).toBe('in_review');
    expect((await approve(versionId)).status).toBe('approved');
  });

  it('tests 2 and 3: an invalid correction is saved, flagged with a message the teacher can act on, and held at Submit — with no AI call', async () => {
    const { stageId, versionId } = await seedDraft();

    await correct(stageId, (proof) => ({
      ...proof,
      key: { kind: 'numeric', value: '13', unit: 'سم' },
    }));
    // The save itself lands: the teacher's work is never thrown away or rewritten by a model.
    expect(lastStatus).toBeLessThan(300);

    const after = await stored(stageId);
    expect(proofOf(after)).toMatchObject({
      key: { kind: 'numeric', value: '13', unit: 'سم' },
      pattern: 'independent_application',
      unvalidated: true,
    });
    const issues = after?.generationIssues ?? [];
    expect(issues.map((issue) => issue.code)).toEqual([ACTIVITY_AUTHORITY_MISSING_CODE]);
    expect(issues[0]!.message).toMatch(/trusted answer authority/u);

    const blockers = await (await lifecycle()).submitBlockers(pool as never, versionId, TENANT);
    expect(blockers.map((blocker) => blocker.code)).toContain('SLIDES_NEED_REGENERATION');
    const refusal = (await submit(versionId).then(
      () => null,
      (caught: unknown) => caught,
    )) as { code?: string; status?: number; details?: { slides?: Array<{ codes: string[] }> } };
    expect(refusal).toMatchObject({ code: 'SLIDES_NEED_REGENERATION', status: 409 });
    expect(refusal.details?.slides?.[0]?.codes).toEqual([ACTIVITY_AUTHORITY_MISSING_CODE]);
  });

  it('tests 3 and 4: the teacher then corrects the answer; the flag clears and the draft is approved', async () => {
    const { stageId, versionId } = await seedDraft();
    await correct(stageId, (proof) => ({
      ...proof,
      key: { kind: 'numeric', value: '13', unit: 'سم' },
    }));
    expect((await stored(stageId))?.generationIssues?.length).toBe(1);

    await correct(stageId, (proof) => ({
      ...proof,
      key: { kind: 'numeric', value: '12', unit: 'سم' },
    }));

    const after = await stored(stageId);
    expect(proofOf(after)?.unvalidated).toBeUndefined();
    expect(after?.generationIssues ?? []).toEqual([]);
    expect((await submit(versionId)).status).toBe('in_review');
    expect((await approve(versionId)).status).toBe('approved');
  });

  it('a manual edit does not bypass validation: a question changed to another task loses its authority', async () => {
    const { stageId, versionId } = await seedDraft();

    await correct(stageId, (proof) => ({
      ...proof,
      prompt: 'السؤال 1A: أوجد محيط المربع الذي طول ضلعه 5 سم.',
    }));

    const after = await stored(stageId);
    expect(proofOf(after)).toMatchObject({ unvalidated: true });
    expect((after?.generationIssues ?? []).map((issue) => issue.code)).toEqual([
      ACTIVITY_AUTHORITY_MISSING_CODE,
    ]);
    await expect(submit(versionId)).rejects.toMatchObject({ code: 'SLIDES_NEED_REGENERATION' });
  });
});
