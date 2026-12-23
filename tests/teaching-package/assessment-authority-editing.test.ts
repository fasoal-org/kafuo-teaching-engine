import { randomUUID } from 'node:crypto';

import { PGlite } from '@electric-sql/pglite';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpDocumentStore } from '@openmaic/storage';

import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
import { duplicateSlideScene } from '@/lib/edit/slide-defaults';
import type { AppDocument, AppStage } from '@/lib/document-store/persistence-types';
import { createOwnerBoundDocumentStore } from '@/lib/persistence/owner-bound-document-store';
import {
  bindStageSceneRevs,
  clearStageSceneRevs,
  fetchSceneRevisions,
  manifestSceneRevs,
  revisionAwareFetch,
  sceneRev,
  stageSceneRevs,
  withExpectedSceneRevs,
} from '@/lib/persistence/scene-revision-registry';
import {
  insertAttempt,
  insertVersion,
  upsertContentUnits,
  upsertSourceContext,
} from '@/lib/persistence/teaching-package';
import {
  buildEditorGrantPayload,
  grantCookieValueForRedeem,
} from '@/lib/server/teaching-package/editor-grant';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import { teachingPackageStageGuardFence } from '@/lib/server/teaching-package/stage-guard';
import type { AppScene } from '@/lib/types/stage';
import { F7_ITEM, F7_PROOF, heldScene } from '../../e2e/fixtures/gtp11-stack';

/**
 * GTP final closure (fix pass): assessment authority through EDITING and REVIEW.
 *
 * The signed browser review (P7: A5c, A7, C2–C5) showed that an editor save could drop the
 * ungoverned-output mark, store a checked activity with no answer authority, and delete,
 * retype, unscore or re-key a required assessment — and the draft still entered review.
 *
 * Production wiring: the real `HttpDocumentStore` (as `lib/persistence/bootstrap.ts` builds
 * it) against the real persistence route over PGlite under a real write grant, then the real
 * `submitForReview` / `approve`. The drafts are the P7 ones: a g5.v16 DRAFT with the retained
 * run that makes guide item 1A (12 سم) verifiable.
 */

class PGlitePool {
  /** Every statement, in order (what a save read or wrote). */
  readonly statements: string[] = [];
  /** Runs before a statement (a concurrent writer, or a failing read); may throw. */
  intercept: ((text: string) => Promise<void> | void) | undefined;
  constructor(readonly db: PGlite) {}
  async query(text: string, params?: unknown[]) {
    this.statements.push(text);
    await this.intercept?.(text);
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

const TENANT = 'tenant-authority';
const V16 = { key: 'g5', version: 'g5.v16' };
const V15 = { key: 'g5', version: 'g5.v15' };
const NOW = 1_785_900_000_000;
const HELD = 'scene-held';
const PLAIN = 'scene-1';
const UNGOVERNED = {
  code: 'WORKBENCH_UNGOVERNED_OUTPUT',
  message: 'an ungoverned workbench edit',
};

type Kind = 'required' | 'required-objective' | 'required-two' | 'clean' | 'ungoverned';
type Activity = Record<string, unknown>;

function plainScene(stageId: string, extra: Record<string, unknown> = {}): AppScene {
  return {
    id: PLAIN,
    stageId,
    order: 1,
    title: 'شريحة',
    type: 'slide',
    createdAt: NOW,
    updatedAt: NOW,
    content: {
      type: 'slide',
      canvas: {
        id: `canvas-${PLAIN}`,
        viewportSize: 1000,
        viewportRatio: 0.5625,
        theme: {
          backgroundColor: '#ffffff',
          themeColors: ['#5b9bd5'],
          fontColor: '#333333',
          fontName: 'Microsoft Yahei',
        },
        elements: [],
      },
    },
    actions: [{ id: 's-1', type: 'speech', text: 'السرعة هي المسافة على الزمن.' }],
    ...extra,
  } as unknown as AppScene;
}

function documentOf(stageId: string, kind: Kind): AppDocument {
  const required = kind !== 'clean' && kind !== 'ungoverned';
  const scenes = required
    ? [
        kind === 'required-two'
          ? withActions(heldScene(stageId), (actions) => [...actions, PROOF_B])
          : heldScene(stageId),
      ]
    : [plainScene(stageId, kind === 'ungoverned' ? { generationIssues: [UNGOVERNED] } : {})];
  return {
    stage: { id: stageId, name: kind, language: 'ar', createdAt: NOW, updatedAt: NOW } as AppStage,
    scenes,
    outline: {
      outlines: required
        ? [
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
              // Round 2 (review finding 2): a plan entry that names its objective by ref.
              ...(kind === 'required-objective'
                ? {
                    learningObjectives: [
                      {
                        objectiveRef: 'obj-1',
                        snapshot: { statement: 'يحسب طول ضلع المربع من محيطه' },
                      },
                    ],
                  }
                : {}),
            },
          ]
        : [],
      requirement: kind,
      generationComplete: true,
      createdAt: NOW,
      updatedAt: NOW,
    },
  } as unknown as AppDocument;
}

function snapshotOf(
  learningItem: { type: 'lesson'; id: string },
  model: typeof V16,
  kind: Kind = 'required',
) {
  return {
    learningItem,
    teachingModel: model,
    learningObjectives: [],
    contentUnitRefs: [],
    sourceRefs: [],
    generationContext: {},
    generationOptions: {},
    requirementDigest: '0'.repeat(64),
    requirementPreview: 'authority',
    pdfContentSummary: null,
    requestedAt: 1,
    subjectCode: 'MATH',
    bookStructure: {
      templateVersionId: '3',
      rules: [],
      units: [
        {
          contentUnitId: 'u-1',
          kind: 'UNDERSTANDING_CHECK',
          element: 'try_it',
          required: true,
          partIndex: 1,
        },
      ],
    },
    teacherGuide: {
      guideId: 'tg-authority',
      items: [
        {
          contentUnitId: 'u-1',
          label: '1A',
          status: 'approved',
          answer: { type: 'number', value: 12, unit: 'سم' },
        },
        // Round 3 (review finding 1, sequence B): a second book item of the same unit.
        ...(kind === 'required-two'
          ? [
              {
                contentUnitId: 'u-1',
                label: '1B',
                status: 'approved',
                answer: { type: 'number', value: 20, unit: 'سم' },
              },
            ]
          : []),
      ],
    },
  };
}

/** Round 3: the unit text of the two-item draft (items 1A and 1B of unit u-1). */
const F7_ITEM_B = '1B) أوجد محيط المربع الذي طول ضلعه 5 سم.';
const unitTextOf = (kind: Kind) => (kind === 'required-two' ? `${F7_ITEM}\n${F7_ITEM_B}` : F7_ITEM);

/** Round 3: a second required assessment of the held slide, bound to guide item 1B. */
const PROOF_B: Activity = {
  id: 'act-proof-b',
  type: 'activity',
  pattern: 'independent_application',
  prompt: 'حل السؤال 1B: ما محيط المربع؟',
  inputType: 'numeric',
  evaluation: 'deterministic',
  key: { kind: 'numeric', value: '20', unit: 'سم' },
  authority: { source: 'guide_item', unitId: 'u-1', number: 1, letter: 'B' },
};

/** A7: a checked optional activity whose key no source backs. */
const INJECTED: Activity = {
  id: 'act-p7-injected',
  type: 'activity',
  pattern: 'understanding_check',
  prompt: 'ما سرعة السيارة في هذا المثال؟',
  inputType: 'numeric',
  evaluation: 'deterministic',
  key: { kind: 'numeric', value: '25' },
};

/** A required assessment bound to guide item 1A: the held slide's own proof under another id. */
const proofAs = (id: string): Activity => ({
  id,
  type: 'activity',
  pattern: 'independent_application',
  prompt: 'حل السؤال 1A: ما طول ضلع المربع؟',
  inputType: 'numeric',
  evaluation: 'deterministic',
  key: { kind: 'numeric', value: '12', unit: 'سم' },
  authority: { source: 'guide_item', unitId: 'u-1', number: 1, letter: 'A' },
});

/** Review finding 2: a trivial calculation that declares the plan's objective itself. */
const DECLARED_CALCULATION: Activity = {
  id: 'act-declared',
  type: 'activity',
  pattern: 'independent_application',
  prompt: 'احسب 1 + 1',
  inputType: 'numeric',
  evaluation: 'deterministic',
  key: { kind: 'numeric', value: '2' },
  authority: { source: 'calculation' },
  objectiveRef: 'obj-1',
};

/** The K8 shape the signed stack seeds (`p5-adaptive-recognition.spec.ts`): bank-bound, optional. */
const BANK: Activity = {
  id: 'act-bank-k8',
  type: 'activity',
  pattern: 'understanding_check',
  prompt: 'ما ناتج 6 × 7؟',
  inputType: 'choice',
  evaluation: 'deterministic',
  options: [
    { label: '36', value: 'A' },
    { label: '42', value: 'B' },
  ],
  key: { kind: 'choice', values: ['B'] },
  authority: { source: 'bank', questionId: 4242, rowVersion: 3 },
};

/** A second slide (no plan entry of its own), with whatever lineage and activities a test gives it. */
const otherSlide = (
  stageId: string,
  id: string,
  extra: Record<string, unknown> = {},
  activities: Activity[] = [],
): AppScene =>
  ({
    ...plainScene(stageId),
    id,
    order: 2,
    ...extra,
    actions: [{ id: `s-${id}`, type: 'speech', text: 'نطبّق على سؤال من الكتاب.' }, ...activities],
  }) as unknown as AppScene;

const blockingCodes = (scene: { generationIssues?: Array<{ code: string }> } | null | undefined) =>
  (scene?.generationIssues ?? []).map((issue) => issue.code);

const activityOf = (scene: unknown, id: string) =>
  ((scene as { actions?: Activity[] }).actions ?? []).find((action) => action.id === id);

const withActions = (scene: AppScene, change: (actions: Activity[]) => Activity[]): AppScene =>
  ({
    ...scene,
    actions: change([...((scene as unknown as { actions: Activity[] }).actions ?? [])]),
  }) as unknown as AppScene;

const changeProof = (scene: AppScene, change: (proof: Activity) => Activity | null): AppScene =>
  withActions(scene, (actions) =>
    actions.flatMap((action) => {
      if (action.id !== F7_PROOF) return [action];
      const next = change(action);
      return next ? [next] : [];
    }),
  );

describe('assessment authority through editing and review (g5.v16)', () => {
  let pool: PGlitePool;
  let cookie = '';
  let store: HttpDocumentStore<AppScene, AppStage>;
  let fetchImpl: typeof fetch;
  let lastStatus = 0;
  let counter = 0;

  beforeEach(async () => {
    vi.resetModules();
    vi.unstubAllEnvs();
    vi.stubEnv('DATABASE_URL', `postgres://authority-${randomUUID()}`);
    vi.stubEnv('ASSET_S3_BUCKET', '');
    vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'authority-key');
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
    clearStageSceneRevs();
    await pool.end();
    vi.unstubAllEnvs();
  });

  /** The server's own store (no editor fence): how generation and the seed write. */
  const serverStore = () =>
    createOwnerBoundDocumentStore<AppScene, AppStage>({
      pool,
      ownerId: TEACHING_PACKAGE_STAGE_OWNER,
      validateScene: validateAppScene,
      validateStage: validateAppStage,
      mutationFence: teachingPackageStageGuardFence(),
    });

  async function seedDraft(
    kind: Kind,
    model: typeof V16 = V16,
    audit?: string[],
  ): Promise<{ stageId: string; versionId: string }> {
    counter += 1;
    const stageId = `stage-authority-${counter}`;
    const versionId = `tpv-authority-${counter}`;
    const attemptId = `tpa-authority-${counter}`;
    const learningItem = { type: 'lesson' as const, id: `li-authority-${counter}` };
    const initial = documentOf(stageId, kind);
    if (audit) (initial.scenes[0] as AppScene).auditedQuestions = audit;
    await serverStore().saveDocument(initial);
    await insertVersion(pool as never, {
      id: versionId,
      aggregate: { tenantId: TENANT, learningItem },
      version: 1,
      status: 'draft',
      currentStageId: stageId,
      teachingModel: model,
      now: 1,
    });
    await insertAttempt(pool as never, {
      id: attemptId,
      aggregate: { tenantId: TENANT, learningItem },
      kind: 'initial',
      status: 'succeeded',
      requestedByActorRef: 'actor-authority',
      teachingModel: model,
      inputSnapshot: snapshotOf(learningItem, model, kind) as never,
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
      contentResourceId: `cr-authority-${counter}`,
      measuredSha256: '0'.repeat(64),
      text: unitTextOf(kind),
      sourceKind: 'kafuo_normalized',
      normalizedPackageId: `np-authority-${counter}`,
      normalizedSchemaVersion: '1',
    });
    await upsertContentUnits(pool as never, {
      tenantId: TENANT,
      attemptId,
      units: [
        { unitId: 'u-1', orderIndex: 0, role: 'explanation', normalizedText: unitTextOf(kind) },
      ],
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

  /** The editor opening the draft: the document and the revisions it is based on. */
  async function open(stageId: string): Promise<AppDocument> {
    const document = await store.loadDocument(stageId);
    const manifest = await fetchSceneRevisions(stageId, fetchImpl);
    bindStageSceneRevs(stageId, manifestSceneRevs(manifest!));
    return document as unknown as AppDocument;
  }

  /** What is stored, read straight from the database. */
  async function stored(stageId: string, sceneId: string) {
    const result = await pool.query(
      'SELECT data FROM document_scenes WHERE stage_id = $1 AND id = $2',
      [stageId, sceneId],
    );
    const row = result.rows[0] as { data: unknown } | undefined;
    if (!row) return null;
    return (typeof row.data === 'string' ? JSON.parse(row.data) : row.data) as AppScene & {
      actions?: Activity[];
      generationIssues?: Array<{ code: string; requiredObligations?: unknown[] }>;
    };
  }

  const submit = async (versionId: string) => {
    const { submitForReview } = await import('@/lib/server/teaching-package/lifecycle');
    return submitForReview(pool as never, {
      tenantId: TENANT,
      versionId,
      actorRef: 'reviewer-authority',
    });
  };

  const refusedSubmit = async (versionId: string) => {
    const error = await submit(versionId).then(
      () => null,
      (caught: unknown) => caught,
    );
    return error as {
      code?: string;
      status?: number;
      details?: { slides?: Array<{ codes: string[] }> };
    } | null;
  };

  it('does not accept, replace or delete independent checks from the editor', async () => {
    for (const original of [undefined, ['server']]) {
      const { stageId } = await seedDraft('clean', V16, original);
      const document = await open(stageId);
      const scene = document.scenes[0]! as AppScene;
      for (const audit of [['client'], [], undefined]) {
        const edited = { ...scene, title: 'edited' };
        if (audit) edited.auditedQuestions = audit;
        else delete edited.auditedQuestions;
        await store.putScene(stageId, edited);
        expect(lastStatus).toBeLessThan(300);
        expect((await stored(stageId, scene.id))?.auditedQuestions).toEqual(original);
      }
    }
  });

  // -- A5c ------------------------------------------------------------------------------

  it('A5c: a scene save that drops the ungoverned-output mark keeps it, and Submit refuses', async () => {
    const { stageId, versionId } = await seedDraft('ungoverned');
    const document = await open(stageId);
    const scene = document.scenes[0]! as AppScene;
    const { generationIssues: _dropped, ...withoutMark } = scene as AppScene & {
      generationIssues?: unknown;
    };

    await store.putScene(stageId, { ...withoutMark, title: 'تعديل' } as AppScene);
    expect(lastStatus).toBeLessThan(300);

    const after = await stored(stageId, PLAIN);
    expect(after?.title).toBe('تعديل');
    expect(blockingCodes(after)).toEqual(['WORKBENCH_UNGOVERNED_OUTPUT']);
    const refusal = await refusedSubmit(versionId);
    expect(refusal).toMatchObject({ code: 'SLIDES_NEED_REGENERATION', status: 409 });
    expect(refusal?.details?.slides?.[0]?.codes).toEqual(['WORKBENCH_UNGOVERNED_OUTPUT']);
  });

  it('A5c: a whole-document save that drops the mark keeps it too', async () => {
    const { stageId, versionId } = await seedDraft('ungoverned');
    const document = await open(stageId);
    const { generationIssues: _dropped, ...withoutMark } = document.scenes[0]! as AppScene & {
      generationIssues?: unknown;
    };

    await store.saveDocument({ ...document, scenes: [withoutMark as AppScene] } as never);

    expect(blockingCodes(await stored(stageId, PLAIN))).toEqual(['WORKBENCH_UNGOVERNED_OUTPUT']);
    expect(await refusedSubmit(versionId)).toMatchObject({ code: 'SLIDES_NEED_REGENERATION' });
  });

  it('the editor’s own deleted-image mark and an advisory note are still the editor’s to change', async () => {
    const { stageId } = await seedDraft('ungoverned');
    const document = await open(stageId);
    const scene = document.scenes[0]! as AppScene;
    await store.putScene(stageId, {
      ...scene,
      generationIssues: [
        UNGOVERNED,
        { code: 'NARRATION_DESCRIBES_DELETED_IMAGE', message: 'image deleted' },
        { code: 'DEFINITION_NOT_VERBATIM', message: 'note' },
      ],
    } as AppScene);
    expect(blockingCodes(await stored(stageId, PLAIN))).toEqual([
      'WORKBENCH_UNGOVERNED_OUTPUT',
      'NARRATION_DESCRIBES_DELETED_IMAGE',
      'DEFINITION_NOT_VERBATIM',
    ]);

    // The reviewer dismisses both; the server-owned mark stays.
    await store.putScene(stageId, { ...scene, generationIssues: [UNGOVERNED] } as AppScene);
    expect(blockingCodes(await stored(stageId, PLAIN))).toEqual(['WORKBENCH_UNGOVERNED_OUTPUT']);
  });

  // -- A7 -------------------------------------------------------------------------------

  it('A7: a checked optional activity with no answer authority is stored as labelled practice and still submits', async () => {
    const { stageId, versionId } = await seedDraft('clean');
    const document = await open(stageId);
    const loaded = stageSceneRevs(stageId)!;
    const edited = withActions(document.scenes[0]! as AppScene, (actions) => [
      ...actions,
      INJECTED,
    ]);

    await store.putScene(stageId, edited);
    expect(lastStatus).toBeLessThan(300);

    const after = await stored(stageId, PLAIN);
    const activity = activityOf(after, 'act-p7-injected')!;
    expect(activity).toMatchObject({ evaluation: 'ack', practice: 'ungraded' });
    expect(activity.key).toBeUndefined();
    expect(activity.authority).toBeUndefined();
    expect(blockingCodes(after)).toEqual([]);

    // The revision the client was told is the revision of the bytes finally stored: the
    // next save of the same tab is accepted, never a conflict with the server's own change.
    const manifest = await fetchSceneRevisions(stageId, fetchImpl);
    expect(sceneRev(stageId, PLAIN)).toBe(manifestSceneRevs(manifest!)[PLAIN]);
    expect(sceneRev(stageId, PLAIN)).toBeGreaterThan(loaded[PLAIN]!);
    await store.putScene(stageId, { ...edited, title: 'ثانية' } as AppScene);
    expect(lastStatus).toBeLessThan(300);
    expect(activityOf(await stored(stageId, PLAIN), 'act-p7-injected')).toMatchObject({
      evaluation: 'ack',
      practice: 'ungraded',
    });

    expect((await submit(versionId)).status).toBe('in_review');
  });

  it('A7: an optional activity that may not be ungraded practice (a MATH step completion) is kept unvalidated and blocks until it leaves', async () => {
    const { stageId, versionId } = await seedDraft('clean');
    const document = await open(stageId);
    const original = document.scenes[0]! as AppScene;
    const step: Activity = { ...INJECTED, id: 'act-step', pattern: 'step_completion' };

    await store.putScene(
      stageId,
      withActions(original, (actions) => [...actions, step]),
    );
    expect(lastStatus).toBeLessThan(300);

    let after = await stored(stageId, PLAIN);
    expect(activityOf(after, 'act-step')).toMatchObject({
      evaluation: 'deterministic',
      unvalidated: true,
    });
    expect(blockingCodes(after)).toEqual(['ACTIVITY_KEY_UNAUTHORITATIVE']);
    const refusal = await refusedSubmit(versionId);
    expect(refusal).toMatchObject({ code: 'SLIDES_NEED_REGENERATION', status: 409 });

    // Taking it out again clears the mark: it is derived, not sticky.
    await store.putScene(stageId, original);
    after = await stored(stageId, PLAIN);
    expect(blockingCodes(after)).toEqual([]);
    expect((await submit(versionId)).status).toBe('in_review');
  });

  // -- C2 -------------------------------------------------------------------------------

  it('C2: deleting the required assessment leaves its obligation on the slide until it is restored', async () => {
    const { stageId, versionId } = await seedDraft('required');
    const document = await open(stageId);
    const original = document.scenes[0]! as AppScene;
    const deleted = changeProof(original, () => null);

    await store.putScene(stageId, deleted);
    expect(lastStatus).toBeLessThan(300);
    let after = await stored(stageId, HELD);
    expect(activityOf(after, F7_PROOF)).toBeUndefined();
    expect(blockingCodes(after)).toEqual(['ACTIVITY_AUTHORITY_MISSING']);
    expect(after?.generationIssues?.[0]?.requiredObligations).toEqual([
      expect.objectContaining({
        pattern: 'independent_application',
        inputType: 'numeric',
        taskIdentity: expect.stringContaining('guide_item'),
      }),
    ]);

    // A second save from the same tab (which never saw the mark) cannot clear it.
    await store.putScene(stageId, { ...deleted, title: 'ما زالت محذوفة' } as AppScene);
    after = await stored(stageId, HELD);
    expect(blockingCodes(after)).toEqual(['ACTIVITY_AUTHORITY_MISSING']);
    const refusal = await refusedSubmit(versionId);
    expect(refusal).toMatchObject({ code: 'SLIDES_NEED_REGENERATION', status: 409 });
    expect(refusal?.details?.slides?.[0]?.codes).toEqual(['ACTIVITY_AUTHORITY_MISSING']);

    // Restoring the original clears it.
    await store.putScene(stageId, original);
    after = await stored(stageId, HELD);
    expect(blockingCodes(after)).toEqual([]);
    expect(activityOf(after, F7_PROOF)).toMatchObject({
      evaluation: 'deterministic',
      key: { kind: 'numeric', value: '12', unit: 'سم' },
    });
    expect((await submit(versionId)).status).toBe('in_review');
  });

  it('C2: a verified replacement on the same book item clears the obligation', async () => {
    const { stageId, versionId } = await seedDraft('required');
    const document = await open(stageId);
    const original = document.scenes[0]! as AppScene;
    await store.putScene(
      stageId,
      changeProof(original, () => null),
    );
    expect(blockingCodes(await stored(stageId, HELD))).toEqual(['ACTIVITY_AUTHORITY_MISSING']);

    // Not the same bytes: another id, another wording, the same item and its approved answer.
    const replacement: Activity = {
      id: 'act-replacement',
      type: 'activity',
      pattern: 'independent_application',
      prompt: 'السؤال 1A: احسب طول ضلع المربع الذي محيطه 48 سم.',
      inputType: 'numeric',
      evaluation: 'deterministic',
      key: { kind: 'numeric', value: '12', unit: 'سم' },
      authority: { source: 'guide_item', unitId: 'u-1', number: 1, letter: 'A' },
    };
    await store.putScene(
      stageId,
      changeProof(original, () => replacement),
    );

    const after = await stored(stageId, HELD);
    expect(blockingCodes(after)).toEqual([]);
    expect(activityOf(after, 'act-replacement')?.unvalidated).toBeUndefined();
    expect((await submit(versionId)).status).toBe('in_review');
  });

  it('C2: a replacement whose key is not the book’s answer does not clear it', async () => {
    const { stageId, versionId } = await seedDraft('required');
    const document = await open(stageId);
    const original = document.scenes[0]! as AppScene;
    await store.putScene(
      stageId,
      changeProof(original, (proof) => ({
        ...proof,
        id: 'act-wrong',
        key: { kind: 'numeric', value: '48', unit: 'سم' },
      })),
    );

    const after = await stored(stageId, HELD);
    expect(blockingCodes(after)).toEqual(['ACTIVITY_AUTHORITY_MISSING']);
    expect(activityOf(after, 'act-wrong')).toMatchObject({ unvalidated: true });
    expect(await refusedSubmit(versionId)).toMatchObject({ code: 'SLIDES_NEED_REGENERATION' });
  });

  // -- C3 / C4 / C5 ---------------------------------------------------------------------

  it('C3: retyping the required assessment to an optional pattern leaves the obligation open', async () => {
    const { stageId, versionId } = await seedDraft('required');
    const document = await open(stageId);
    await store.putScene(
      stageId,
      changeProof(document.scenes[0]! as AppScene, (proof) => ({
        ...proof,
        pattern: 'understanding_check',
      })),
    );
    expect(lastStatus).toBeLessThan(300);

    const after = await stored(stageId, HELD);
    expect(blockingCodes(after)).toEqual(['ACTIVITY_AUTHORITY_MISSING']);
    const refusal = await refusedSubmit(versionId);
    expect(refusal).toMatchObject({ code: 'SLIDES_NEED_REGENERATION', status: 409 });
  });

  it('C4: unscoring the required assessment keeps it unvalidated and blocks', async () => {
    const { stageId, versionId } = await seedDraft('required');
    const document = await open(stageId);
    const original = document.scenes[0]! as AppScene;
    await store.putScene(
      stageId,
      changeProof(original, (proof) => {
        const { key: _key, authority: _authority, ...rest } = proof;
        return { ...rest, evaluation: 'ack' };
      }),
    );

    let after = await stored(stageId, HELD);
    expect(activityOf(after, F7_PROOF)).toMatchObject({ evaluation: 'ack', unvalidated: true });
    expect(blockingCodes(after)).toEqual(['ACTIVITY_AUTHORITY_MISSING']);
    expect(await refusedSubmit(versionId)).toMatchObject({ code: 'SLIDES_NEED_REGENERATION' });

    await store.putScene(stageId, original);
    after = await stored(stageId, HELD);
    expect(blockingCodes(after)).toEqual([]);
    expect(activityOf(after, F7_PROOF)?.unvalidated).toBeUndefined();
    expect((await submit(versionId)).status).toBe('in_review');
  });

  it('C5: re-keying the required assessment is caught by the key check, not by its shape', async () => {
    const { stageId, versionId } = await seedDraft('required');
    const document = await open(stageId);
    const original = document.scenes[0]! as AppScene;
    await store.putScene(
      stageId,
      changeProof(original, (proof) => ({
        ...proof,
        key: { kind: 'numeric', value: '13', unit: 'سم' },
      })),
    );
    expect(lastStatus).toBeLessThan(300);

    let after = await stored(stageId, HELD);
    expect(activityOf(after, F7_PROOF)).toMatchObject({
      evaluation: 'deterministic',
      unvalidated: true,
    });
    expect(blockingCodes(after)).toEqual(['ACTIVITY_AUTHORITY_MISSING']);
    const refusal = await refusedSubmit(versionId);
    expect(refusal).toMatchObject({ code: 'SLIDES_NEED_REGENERATION', status: 409 });

    // A client that sends the server's own flag away gets it back while the key is wrong.
    await store.putScene(
      stageId,
      changeProof(original, (proof) => ({
        ...proof,
        key: { kind: 'numeric', value: '13', unit: 'سم' },
        unvalidated: false,
      })),
    );
    after = await stored(stageId, HELD);
    expect(activityOf(after, F7_PROOF)).toMatchObject({ unvalidated: true });
    expect(blockingCodes(after)).toEqual(['ACTIVITY_AUTHORITY_MISSING']);

    await store.putScene(stageId, original);
    after = await stored(stageId, HELD);
    expect(blockingCodes(after)).toEqual([]);
    expect(activityOf(after, F7_PROOF)?.unvalidated).toBeUndefined();
    expect((await submit(versionId)).status).toBe('in_review');
  });

  // -- Positive controls ----------------------------------------------------------------

  it('opening and saving the required slide unchanged writes it once and still submits', async () => {
    const { stageId, versionId } = await seedDraft('required');
    const document = await open(stageId);
    const loaded = stageSceneRevs(stageId)!;
    const before = await stored(stageId, HELD);

    await store.putScene(stageId, document.scenes[0]! as AppScene);

    // One write only: the server added nothing of its own.
    expect(sceneRev(stageId, HELD)).toBe(loaded[HELD]! + 1);
    expect(await stored(stageId, HELD)).toEqual(before);
    expect((await submit(versionId)).status).toBe('in_review');
  });

  it('a whole-document save of the unchanged draft writes nothing of the server’s own', async () => {
    const { stageId, versionId } = await seedDraft('required');
    const document = await open(stageId);
    const loaded = stageSceneRevs(stageId)!;
    const before = await stored(stageId, HELD);

    await store.saveDocument(document as never);

    expect(sceneRev(stageId, HELD)).toBe(loaded[HELD]! + 1);
    expect(await stored(stageId, HELD)).toEqual(before);
    expect((await submit(versionId)).status).toBe('in_review');
  });

  it('a rename and a narration edit on the required slide still submit', async () => {
    const { stageId, versionId } = await seedDraft('required');
    const document = await open(stageId);
    const edited = withActions(
      { ...(document.scenes[0]! as AppScene), title: 'تطبيق مستقل (معدّل)' } as AppScene,
      (actions) =>
        actions.map((action) =>
          action.id === 's-end' ? { ...action, text: 'هذا هو الحل، وننتقل لما بعده.' } : action,
        ),
    );

    const from = pool.statements.length;
    await store.putScene(stageId, edited);
    const during = pool.statements.slice(from);

    const after = await stored(stageId, HELD);
    expect(after?.title).toBe('تطبيق مستقل (معدّل)');
    expect(blockingCodes(after)).toEqual([]);
    expect(activityOf(after, F7_PROOF)?.unvalidated).toBeUndefined();
    // No activity changed: the retained guide is not read and the scene is written once.
    expect(during.some((text) => text.includes('input_snapshot'))).toBe(false);
    expect(during.filter((text) => /UPDATE document_scenes/.test(text))).toEqual([]);
    expect((await submit(versionId)).status).toBe('in_review');
  });

  it('a narration edit on a slide that carries an open obligation keeps the obligation', async () => {
    const { stageId, versionId } = await seedDraft('required');
    const document = await open(stageId);
    const deleted = changeProof(document.scenes[0]! as AppScene, () => null);
    await store.putScene(stageId, deleted);
    expect(blockingCodes(await stored(stageId, HELD))).toEqual(['ACTIVITY_AUTHORITY_MISSING']);

    // The tab never saw the mark; it now edits the speech only.
    await store.putScene(
      stageId,
      withActions(deleted, (actions) =>
        actions.map((action) =>
          action.id === 's-end' ? { ...action, text: 'ننتقل لما بعده.' } : action,
        ),
      ),
    );

    const after = await stored(stageId, HELD);
    expect(blockingCodes(after)).toEqual(['ACTIVITY_AUTHORITY_MISSING']);
    expect(after?.generationIssues?.[0]?.requiredObligations).toHaveLength(1);
    expect(await refusedSubmit(versionId)).toMatchObject({ code: 'SLIDES_NEED_REGENERATION' });
  });

  // -- Scope and the other write paths --------------------------------------------------

  it('a save cannot widen the slide’s own book scope to make an unbound key verify', async () => {
    const { stageId } = await seedDraft('clean');
    const document = await open(stageId);
    // The plain slide cites no book unit; the save claims u-1 and binds an activity to it.
    const edited = withActions(
      { ...(document.scenes[0]! as AppScene), sourceContentUnitIds: ['u-1'] } as AppScene,
      (actions) => [
        ...actions,
        {
          id: 'act-borrowed',
          type: 'activity',
          pattern: 'understanding_check',
          prompt: 'السؤال 1A: ما طول ضلع المربع؟',
          inputType: 'numeric',
          evaluation: 'deterministic',
          key: { kind: 'numeric', value: '12', unit: 'سم' },
          authority: { source: 'guide_item', unitId: 'u-1', number: 1, letter: 'A' },
        },
      ],
    );

    await store.putScene(stageId, edited);

    const after = (await stored(stageId, PLAIN)) as AppScene & { sourceContentUnitIds?: string[] };
    expect(after.sourceContentUnitIds).toBeUndefined();
    expect(activityOf(after, 'act-borrowed')).toMatchObject({
      evaluation: 'ack',
      practice: 'ungraded',
    });
  });

  it('a whole-document save cannot rewrite the plan or delete the required assessment unseen', async () => {
    const { stageId, versionId } = await seedDraft('required');
    const document = await open(stageId);
    const outlineBefore = (
      await pool.query('SELECT data FROM document_outlines WHERE stage_id = $1', [stageId])
    ).rows[0] as { data: { outlines: unknown[] } };

    await store.saveDocument({
      ...document,
      scenes: [changeProof(document.scenes[0]! as AppScene, () => null)],
      outline: { ...(document.outline as object), outlines: [] },
    } as never);
    expect(lastStatus).toBeLessThan(300);

    expect(blockingCodes(await stored(stageId, HELD))).toEqual(['ACTIVITY_AUTHORITY_MISSING']);
    const outlineAfter = (
      await pool.query('SELECT data FROM document_outlines WHERE stage_id = $1', [stageId])
    ).rows[0] as { data: { outlines: unknown[] } };
    expect(outlineAfter.data.outlines).toEqual(outlineBefore.data.outlines);
    expect(await refusedSubmit(versionId)).toMatchObject({ code: 'SLIDES_NEED_REGENERATION' });
  });

  it('a whole-document save that removes the required-assessment slide is refused and rolled back', async () => {
    const { stageId, versionId } = await seedDraft('required');
    const document = await open(stageId);
    const replacementSlide = { ...plainScene(stageId), order: 1 } as AppScene;

    const refused = await store
      .saveDocument({ ...document, scenes: [replacementSlide] } as never)
      .catch((error: unknown) => error);

    expect(refused).toMatchObject({ status: 422, code: 'REQUIRED_ASSESSMENT_SCENE_REMOVED' });
    expect(activityOf(await stored(stageId, HELD), F7_PROOF)).toBeDefined();
    expect(await stored(stageId, PLAIN)).toBeNull();
    expect((await submit(versionId)).status).toBe('in_review');
  });

  it('DELETE of the required-assessment slide is refused; a slide with no assessment still deletes', async () => {
    const { stageId } = await seedDraft('required');
    const document = await open(stageId);
    await store.saveDocument({
      ...document,
      scenes: [document.scenes[0]!, { ...plainScene(stageId), order: 2 }],
    } as never);

    const refused = await store.deleteScene(stageId, HELD).catch((error: unknown) => error);
    expect(refused).toMatchObject({ status: 422, code: 'REQUIRED_ASSESSMENT_SCENE_REMOVED' });
    expect(await stored(stageId, HELD)).not.toBeNull();

    await store.deleteScene(stageId, PLAIN);
    expect(lastStatus).toBeLessThan(300);
    expect(await stored(stageId, PLAIN)).toBeNull();
  });

  // -- Submit / Approve re-derive from the persisted draft ---------------------------------

  it('Submit re-derives from the persisted draft: a re-keyed required assessment stored with no mark is refused', async () => {
    const { stageId, versionId } = await seedDraft('required');
    // A writer outside the editor route (no fence) leaves the key wrong and no mark.
    const tampered = changeProof(heldScene(stageId), (proof) => ({
      ...proof,
      key: { kind: 'numeric', value: '13', unit: 'سم' },
    }));
    await serverStore().putScene(stageId, tampered);
    expect(blockingCodes(await stored(stageId, HELD))).toEqual([]);

    const refusal = await refusedSubmit(versionId);
    expect(refusal).toMatchObject({ code: 'SLIDES_NEED_REGENERATION', status: 409 });
    expect(refusal?.details?.slides?.[0]?.codes).toEqual(['ACTIVITY_AUTHORITY_MISSING']);
    // Nothing was written by the check.
    expect(blockingCodes(await stored(stageId, HELD))).toEqual([]);

    const { submitBlockers } = await import('@/lib/server/teaching-package/lifecycle');
    const blockers = await submitBlockers(pool as never, versionId, TENANT);
    expect(blockers[0]).toMatchObject({ code: 'SLIDES_NEED_REGENERATION' });
  });

  it('Submit refuses a persisted optional activity that is checked without authority', async () => {
    const { stageId, versionId } = await seedDraft('clean');
    await serverStore().putScene(
      stageId,
      withActions(plainScene(stageId), (actions) => [...actions, INJECTED]),
    );

    const refusal = await refusedSubmit(versionId);
    expect(refusal).toMatchObject({ code: 'SLIDES_NEED_REGENERATION', status: 409 });
    expect(refusal?.details?.slides?.[0]?.codes).toEqual(['ACTIVITY_KEY_UNAUTHORITATIVE']);
  });

  it('Submit does not refuse on a stored obligation mark the persisted draft already meets', async () => {
    const { stageId, versionId } = await seedDraft('required');
    await serverStore().putScene(stageId, {
      ...heldScene(stageId),
      generationIssues: [
        {
          code: 'ACTIVITY_AUTHORITY_MISSING',
          message: 'a required in-slide activity has no trusted answer authority',
          requiredObligations: [
            {
              pattern: 'independent_application',
              inputType: 'numeric',
              taskIdentity: 'guide_item:u-1:1:A',
              sourceContentUnitIds: ['u-1'],
            },
          ],
        },
      ],
    } as unknown as AppScene);

    expect((await submit(versionId)).status).toBe('in_review');
  });

  it('Approve re-derives too: a submitted draft whose required assessment was unscored is refused', async () => {
    const { stageId, versionId } = await seedDraft('required');
    await serverStore().putScene(
      stageId,
      changeProof(heldScene(stageId), (proof) => {
        const { key: _key, authority: _authority, ...rest } = proof;
        return { ...rest, evaluation: 'ack' };
      }),
    );
    const { readStageFreshnessManifest } = await import('@openmaic/storage');
    const manifest = await readStageFreshnessManifest(stageId, pool as never);
    await pool.query(
      `UPDATE teaching_package_versions
          SET status = 'in_review', submitted_stage_rev = $1, submitted_at = 2
        WHERE id = $2`,
      [manifest?.rev ?? 0, versionId],
    );

    const { approve } = await import('@/lib/server/teaching-package/lifecycle');
    const refusal = await approve(pool as never, {
      tenantId: TENANT,
      versionId,
      actorRef: 'reviewer-authority',
    }).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(refusal).toMatchObject({ code: 'SLIDES_NEED_REGENERATION', status: 409 });
  });

  // -- Round 2: the independent review's findings ------------------------------------------

  const withoutIssues = (scene: AppScene): AppScene => {
    const { generationIssues: _dropped, ...rest } = scene as AppScene & {
      generationIssues?: unknown;
    };
    return rest as AppScene;
  };

  const blockerCodes = async (versionId: string) => {
    const { submitBlockers } = await import('@/lib/server/teaching-package/lifecycle');
    return (await submitBlockers(pool as never, versionId, TENANT)).map((blocker) => blocker.code);
  };

  describe('round 2 · finding 1: a server-owned mark cannot leave with its slide', () => {
    // Round 3 (review finding 2): these three writes were refused in round 2. The owner's
    // rule is that the mark cannot be LOST; a copy with the same content now carries it
    // (the mark follows the copy), so the write lands and the draft is still held. A copy
    // whose content differs carries nothing, and the original then stays where it is.
    it('a whole-document save that re-ids the marked slide: the mark is on the new id; an edited copy is refused and rolled back', async () => {
      const { stageId, versionId } = await seedDraft('ungoverned');
      const document = await open(stageId);
      const copy = { ...withoutIssues(document.scenes[0]! as AppScene), id: 'scene-copy' };

      const refused = await store
        .saveDocument({
          ...document,
          scenes: [
            withActions(copy as AppScene, () => [
              { id: 's-1', type: 'speech', text: 'نص آخر كتبه المعلم.' },
            ]),
          ],
        } as never)
        .catch((error: unknown) => error);
      expect(refused).toMatchObject({ status: 422, code: 'BLOCKING_ISSUE_SCENE_REMOVED' });
      expect(blockingCodes(await stored(stageId, PLAIN))).toEqual(['WORKBENCH_UNGOVERNED_OUTPUT']);
      expect(await stored(stageId, 'scene-copy')).toBeNull();

      await store.saveDocument({ ...document, scenes: [copy as AppScene] } as never);
      expect(lastStatus).toBeLessThan(300);
      expect(await stored(stageId, PLAIN)).toBeNull();
      expect(blockingCodes(await stored(stageId, 'scene-copy'))).toEqual([
        'WORKBENCH_UNGOVERNED_OUTPUT',
      ]);
      expect(await refusedSubmit(versionId)).toMatchObject({
        code: 'SLIDES_NEED_REGENERATION',
        status: 409,
      });
    });

    it('“PUT the copy, then DELETE the original”: the copy was given the mark, so nothing is lost', async () => {
      const { stageId, versionId } = await seedDraft('ungoverned');
      const document = await open(stageId);
      const copy = {
        ...withoutIssues(document.scenes[0]! as AppScene),
        id: 'scene-copy',
        order: 2,
      };

      // A slide the store never held is a new slide: not refused. It is the marked slide's copy.
      await store.putScene(stageId, copy as AppScene);
      expect(lastStatus).toBeLessThan(300);
      expect(blockingCodes(await stored(stageId, 'scene-copy'))).toEqual([
        'WORKBENCH_UNGOVERNED_OUTPUT',
      ]);

      await store.deleteScene(stageId, PLAIN);
      expect(lastStatus).toBeLessThan(300);
      expect(blockingCodes(await stored(stageId, 'scene-copy'))).toEqual([
        'WORKBENCH_UNGOVERNED_OUTPUT',
      ]);
      expect(await refusedSubmit(versionId)).toMatchObject({ code: 'SLIDES_NEED_REGENERATION' });
    });

    it('a copy that carries the valid required assessment carries the mark too', async () => {
      const { stageId, versionId } = await seedDraft('required');
      await serverStore().putScene(stageId, {
        ...heldScene(stageId),
        generationIssues: [UNGOVERNED],
      } as unknown as AppScene);
      const document = await open(stageId);
      const copy = { ...withoutIssues(document.scenes[0]! as AppScene), id: 'scene-copy' };

      await store.saveDocument({ ...document, scenes: [copy as AppScene] } as never);
      expect(lastStatus).toBeLessThan(300);

      expect(await stored(stageId, HELD)).toBeNull();
      expect(blockingCodes(await stored(stageId, 'scene-copy'))).toEqual([
        'WORKBENCH_UNGOVERNED_OUTPUT',
      ]);
      expect(await refusedSubmit(versionId)).toMatchObject({ code: 'SLIDES_NEED_REGENERATION' });
    });

    it('a new slide, a reorder, a stage save and deleting an unmarked slide are not refused', async () => {
      const { stageId } = await seedDraft('ungoverned');
      let document = await open(stageId);

      await store.saveDocument({
        ...document,
        scenes: [document.scenes[0]!, otherSlide(stageId, 'scene-2')],
      } as never);
      expect(lastStatus).toBeLessThan(300);

      document = await open(stageId);
      await store.saveDocument({
        ...document,
        scenes: [
          { ...document.scenes[1]!, order: 1 },
          { ...document.scenes[0]!, order: 2 },
        ],
      } as never);
      expect(lastStatus).toBeLessThan(300);
      expect(blockingCodes(await stored(stageId, PLAIN))).toEqual(['WORKBENCH_UNGOVERNED_OUTPUT']);

      document = await open(stageId);
      await store.putStage(stageId, { ...document.stage, name: 'اسم جديد' } as AppStage);
      expect(lastStatus).toBeLessThan(300);

      await store.deleteScene(stageId, 'scene-2');
      expect(lastStatus).toBeLessThan(300);
      expect(await stored(stageId, 'scene-2')).toBeNull();
      expect(blockingCodes(await stored(stageId, PLAIN))).toEqual(['WORKBENCH_UNGOVERNED_OUTPUT']);
    });
  });

  describe('round 2 · finding 1: the Agent API’s duplicate delete is a write path too', () => {
    const agentDelete = async (
      versionId: string,
      stageId: string,
      sceneId: string,
      keepSceneId: string,
    ) => {
      const { deleteDuplicateScene } =
        await import('@/lib/server/teaching-package/delete-duplicate-scene');
      return deleteDuplicateScene(
        { tenantId: TENANT, versionId, stageId },
        { sceneId, keepSceneId, reason: 'duplicate slide', actorRef: 'agent:7', dryRun: false },
        { pool: pool as never },
      ).then(
        (result) => ({ result, refusal: null }),
        (refusal: { code?: string; details?: { reason?: string; codes?: string[] } }) => ({
          result: null,
          refusal,
        }),
      );
    };
    /** The held slide again under another id (same plan entry, same parts), as `actions` say. */
    const duplicateOfHeld = (stageId: string, change: (proof: Activity) => Activity | null) =>
      ({
        ...changeProof(heldScene(stageId), change),
        id: 'scene-dup',
        order: 2,
      }) as unknown as AppScene;

    it('a slide that carries a server-only mark is not deleted as a duplicate', async () => {
      const { stageId, versionId } = await seedDraft('required');
      await serverStore().putScene(stageId, {
        ...heldScene(stageId),
        generationIssues: [UNGOVERNED],
      } as unknown as AppScene);
      // The copy an editor save may add (a new slide), with the assessment and no mark.
      await serverStore().putScene(
        stageId,
        duplicateOfHeld(stageId, (proof) => ({ ...proof, id: 'act-dup' })),
      );

      const { result, refusal } = await agentDelete(versionId, stageId, HELD, 'scene-dup');

      expect(result).toBeNull();
      expect(refusal).toMatchObject({
        code: 'SCENE_NOT_DUPLICATE',
        details: { reason: 'open_generation_issue', codes: ['WORKBENCH_UNGOVERNED_OUTPUT'] },
      });
      expect(blockingCodes(await stored(stageId, HELD))).toEqual(['WORKBENCH_UNGOVERNED_OUTPUT']);
    });

    it('the required-assessment slide is deleted only when a slide that stays carries the assessment', async () => {
      const { stageId, versionId } = await seedDraft('required');
      await serverStore().putScene(
        stageId,
        duplicateOfHeld(stageId, () => null),
      );

      const first = await agentDelete(versionId, stageId, HELD, 'scene-dup');
      expect(first.result).toBeNull();
      expect(first.refusal).toMatchObject({
        code: 'SCENE_NOT_DUPLICATE',
        details: { reason: 'required_assessment_not_covered' },
      });
      expect(await stored(stageId, HELD)).not.toBeNull();

      // A true duplicate (the same verified assessment on the kept slide) is deleted.
      await serverStore().putScene(
        stageId,
        duplicateOfHeld(stageId, (proof) => ({ ...proof, id: 'act-dup' })),
      );
      const second = await agentDelete(versionId, stageId, HELD, 'scene-dup');
      expect(second.refusal).toBeNull();
      expect(second.result).toMatchObject({ deleted: true, sceneId: HELD });
      expect(await stored(stageId, HELD)).toBeNull();
      expect((await submit(versionId)).status).toBe('in_review');
    });

    it('g5.v15 (pinned): the same deletes land as before', async () => {
      const { stageId, versionId } = await seedDraft('required', V15);
      await serverStore().putScene(stageId, {
        ...heldScene(stageId),
        generationIssues: [UNGOVERNED],
      } as unknown as AppScene);
      await serverStore().putScene(
        stageId,
        duplicateOfHeld(stageId, () => null),
      );

      const { result, refusal } = await agentDelete(versionId, stageId, HELD, 'scene-dup');

      expect(refusal).toBeNull();
      expect(result).toMatchObject({ deleted: true, sceneId: HELD });
    });
  });

  describe('round 2 · finding 1: only a server-only mark holds its slide', () => {
    it('a slide whose marks are a note and the editor’s own still deletes', async () => {
      const { stageId } = await seedDraft('clean');
      await serverStore().putScene(stageId, {
        ...otherSlide(stageId, 'scene-2'),
        generationIssues: [
          { code: 'DEFINITION_NOT_VERBATIM', message: 'a note' },
          { code: 'NARRATION_DESCRIBES_DELETED_IMAGE', message: 'the editor’s own' },
        ],
      } as unknown as AppScene);
      await open(stageId);

      await store.deleteScene(stageId, 'scene-2');

      expect(lastStatus).toBeLessThan(300);
      expect(await stored(stageId, 'scene-2')).toBeNull();
    });
  });

  describe('round 2 · finding 2: a book-bound obligation is met by the same book item only', () => {
    it('a calculation that declares the plan’s objective ref does not replace the required assessment', async () => {
      const { stageId, versionId } = await seedDraft('required-objective');
      const document = await open(stageId);
      const original = document.scenes[0]! as AppScene;

      await store.putScene(
        stageId,
        changeProof(original, () => DECLARED_CALCULATION),
      );
      expect(lastStatus).toBeLessThan(300);

      let after = await stored(stageId, HELD);
      // The calculation itself is a verified activity; it is not the book's assessment.
      expect(activityOf(after, 'act-declared')).toMatchObject({ evaluation: 'deterministic' });
      expect(activityOf(after, 'act-declared')?.unvalidated).toBeUndefined();
      expect(blockingCodes(after)).toEqual(['ACTIVITY_AUTHORITY_MISSING']);
      expect(after?.generationIssues?.[0]?.requiredObligations).toEqual([
        expect.objectContaining({ taskIdentity: 'guide_item:u-1:1:A' }),
      ]);
      const refusal = await refusedSubmit(versionId);
      expect(refusal).toMatchObject({ code: 'SLIDES_NEED_REGENERATION', status: 409 });

      // The same book item, verified, still clears it (never byte equality).
      await store.putScene(
        stageId,
        changeProof(original, () => proofAs('act-replacement')),
      );
      after = await stored(stageId, HELD);
      expect(blockingCodes(after)).toEqual([]);
      expect((await submit(versionId)).status).toBe('in_review');
    });

    it('Submit does not take a stored calculation as the answer to a book-bound obligation', async () => {
      const { stageId, versionId } = await seedDraft('required-objective');
      await serverStore().putScene(stageId, {
        ...changeProof(heldScene(stageId), () => DECLARED_CALCULATION),
        generationIssues: [
          {
            code: 'ACTIVITY_AUTHORITY_MISSING',
            message: 'a required in-slide activity has no trusted answer authority',
            requiredObligations: [
              {
                pattern: 'independent_application',
                inputType: 'numeric',
                taskIdentity: 'guide_item:u-1:1:A',
                sourceContentUnitIds: ['u-1'],
                learningObjectives: ['obj-1'],
              },
            ],
          },
        ],
      } as unknown as AppScene);

      const refusal = await refusedSubmit(versionId);
      expect(refusal).toMatchObject({ code: 'SLIDES_NEED_REGENERATION', status: 409 });
      expect(refusal?.details?.slides?.[0]?.codes).toEqual(['ACTIVITY_AUTHORITY_MISSING']);
    });
  });

  describe('round 2 · finding 3: Submit checks the draft it pins', () => {
    it('a save that lands while Submit is validating cannot enter review with its mark', async () => {
      const { stageId, versionId } = await seedDraft('required');
      const document = await open(stageId);
      const original = document.scenes[0]! as AppScene;
      // The editor save commits after Submit's issue gate read the (clean) draft and before
      // its transaction: the first governance read is the first statement after the gate.
      let armed = true;
      pool.intercept = async (text) => {
        if (!armed || !text.includes('teaching_skills_contract')) return;
        armed = false;
        await store.putScene(
          stageId,
          changeProof(original, () => null),
        );
      };

      const refusal = await refusedSubmit(versionId);
      pool.intercept = undefined;

      expect(armed).toBe(false);
      expect(blockingCodes(await stored(stageId, HELD))).toEqual(['ACTIVITY_AUTHORITY_MISSING']);
      expect(refusal).toMatchObject({ code: 'SLIDES_NEED_REGENERATION', status: 409 });
      const version = await pool.query(
        'SELECT status FROM teaching_package_versions WHERE id = $1',
        [versionId],
      );
      expect((version.rows[0] as { status: string }).status).toBe('draft');
    });
  });

  describe('round 2 · finding 8: a stored bank binding is not judged here', () => {
    it('a draft that carries a bank-bound activity still submits', async () => {
      const { stageId, versionId } = await seedDraft('clean');
      await serverStore().putScene(
        stageId,
        withActions(plainScene(stageId), (actions) => [...actions, BANK]),
      );

      expect(await blockerCodes(versionId)).not.toContain('SLIDES_NEED_REGENERATION');
      expect((await submit(versionId)).status).toBe('in_review');
    });

    it('an editor save beside it leaves the stored bank-bound activity as it is', async () => {
      const { stageId, versionId } = await seedDraft('clean');
      await serverStore().putScene(
        stageId,
        withActions(plainScene(stageId), (actions) => [...actions, BANK]),
      );
      const document = await open(stageId);

      await store.putScene(
        stageId,
        withActions(document.scenes[0]! as AppScene, (actions) => [...actions, INJECTED]),
      );

      const after = await stored(stageId, PLAIN);
      expect(activityOf(after, 'act-bank-k8')).toEqual(BANK);
      expect(activityOf(after, 'act-p7-injected')).toMatchObject({
        evaluation: 'ack',
        practice: 'ungraded',
      });
      expect(blockingCodes(after)).toEqual([]);
      expect((await submit(versionId)).status).toBe('in_review');
    });

    it('a changed or new bank binding arriving through an editor save is not trusted', async () => {
      const { stageId } = await seedDraft('clean');
      await serverStore().putScene(
        stageId,
        withActions(plainScene(stageId), (actions) => [...actions, BANK]),
      );
      const document = await open(stageId);

      await store.putScene(
        stageId,
        withActions(document.scenes[0]! as AppScene, (actions) => [
          ...actions.map((action) =>
            action.id === BANK.id ? { ...action, key: { kind: 'choice', values: ['A'] } } : action,
          ),
          { ...BANK, id: 'act-bank-new' },
        ]),
      );

      const after = await stored(stageId, PLAIN);
      expect(activityOf(after, 'act-bank-k8')).toMatchObject({
        evaluation: 'ack',
        practice: 'ungraded',
      });
      expect(activityOf(after, 'act-bank-new')).toMatchObject({
        evaluation: 'ack',
        practice: 'ungraded',
      });
    });
  });

  describe('round 2 · finding 10: a valid g5.v16 draft is approved', () => {
    const approveNow = async (versionId: string) => {
      const { approve } = await import('@/lib/server/teaching-package/lifecycle');
      return approve(pool as never, {
        tenantId: TENANT,
        versionId,
        actorRef: 'reviewer-authority',
      });
    };

    it('the required-assessment draft: Submit, then Approve', async () => {
      const { versionId } = await seedDraft('required');
      expect((await submit(versionId)).status).toBe('in_review');
      expect((await approveNow(versionId)).status).toBe('approved');
    });

    it('the draft that carries a stored bank-bound activity: Submit, then Approve', async () => {
      const { stageId, versionId } = await seedDraft('clean');
      await serverStore().putScene(
        stageId,
        withActions(plainScene(stageId), (actions) => [...actions, BANK]),
      );
      expect((await submit(versionId)).status).toBe('in_review');
      expect((await approveNow(versionId)).status).toBe('approved');
    });
  });

  describe('round 2 · finding 8: an unreadable guide is a readiness blocker, not a fault', () => {
    it('submitBlockers lists it; Submit still refuses', async () => {
      const { versionId } = await seedDraft('required');
      const failOnce = () => {
        let failed = false;
        pool.intercept = (text) => {
          if (failed || !text.includes('input_snapshot')) return;
          failed = true;
          throw new Error('connection reset: secret-detail');
        };
      };

      failOnce();
      const { submitBlockers } = await import('@/lib/server/teaching-package/lifecycle');
      const blockers = await submitBlockers(pool as never, versionId, TENANT);
      expect(blockers[0]).toMatchObject({ code: 'ASSESSMENT_AUTHORITY_UNVERIFIED' });
      expect(JSON.stringify(blockers)).not.toContain('secret-detail');

      failOnce();
      const refusal = await refusedSubmit(versionId);
      pool.intercept = undefined;
      expect(refusal).not.toBeNull();
      const version = await pool.query(
        'SELECT status FROM teaching_package_versions WHERE id = $1',
        [versionId],
      );
      expect((version.rows[0] as { status: string }).status).toBe('draft');
    });
  });

  describe('round 2 · finding 4: a verified replacement on another slide', () => {
    const UNIT = { sourceContentUnitIds: ['u-1'] };

    it('one save that moves the required assessment to another slide still submits', async () => {
      const { stageId, versionId } = await seedDraft('required');
      const document = await open(stageId);
      const original = document.scenes[0]! as AppScene;

      await store.saveDocument({
        ...document,
        scenes: [
          changeProof(original, () => null),
          otherSlide(stageId, 'scene-b', UNIT, [proofAs('act-moved')]),
        ],
      } as never);
      expect(lastStatus).toBeLessThan(300);

      expect(blockingCodes(await stored(stageId, HELD))).toEqual([]);
      expect(
        activityOf(await stored(stageId, 'scene-b'), 'act-moved')?.unvalidated,
      ).toBeUndefined();
      expect(await blockerCodes(versionId)).not.toContain('SLIDES_NEED_REGENERATION');

      // It is still an obligation of the draft: taking it off the new slide is seen there.
      await open(stageId);
      await store.putScene(stageId, otherSlide(stageId, 'scene-b', UNIT));
      expect(blockingCodes(await stored(stageId, 'scene-b'))).toEqual([
        'ACTIVITY_AUTHORITY_MISSING',
      ]);
      expect(await refusedSubmit(versionId)).toMatchObject({ code: 'SLIDES_NEED_REGENERATION' });

      await store.putScene(stageId, otherSlide(stageId, 'scene-b', UNIT, [proofAs('act-moved')]));
      expect(blockingCodes(await stored(stageId, 'scene-b'))).toEqual([]);
      expect((await submit(versionId)).status).toBe('in_review');
    });

    it('“add it to another slide, then delete the original” leaves no mark', async () => {
      const { stageId, versionId } = await seedDraft('required');
      const document = await open(stageId);
      const original = document.scenes[0]! as AppScene;

      await store.putScene(stageId, otherSlide(stageId, 'scene-b', UNIT, [proofAs('act-copy')]));
      await store.putScene(
        stageId,
        changeProof(original, () => null),
      );

      expect(blockingCodes(await stored(stageId, HELD))).toEqual([]);
      expect((await submit(versionId)).status).toBe('in_review');
    });

    it('“delete the original, then add it to another slide”: the stored mark stays until its slide is saved, and does not block', async () => {
      const { stageId, versionId } = await seedDraft('required');
      const document = await open(stageId);
      const original = document.scenes[0]! as AppScene;
      const deleted = changeProof(original, () => null);

      await store.putScene(stageId, deleted);
      await store.putScene(stageId, otherSlide(stageId, 'scene-b', UNIT, [proofAs('act-later')]));

      // A save of one slide never rewrites another (its revision would move under the editor).
      expect(blockingCodes(await stored(stageId, HELD))).toEqual(['ACTIVITY_AUTHORITY_MISSING']);
      expect(await blockerCodes(versionId)).not.toContain('SLIDES_NEED_REGENERATION');

      // The next save of the original slide drops the stored mark.
      await store.putScene(stageId, { ...deleted, title: 'بعد النقل' } as AppScene);
      expect(blockingCodes(await stored(stageId, HELD))).toEqual([]);
      expect((await submit(versionId)).status).toBe('in_review');
    });

    it('a calculation on another slide does not cover it', async () => {
      const { stageId, versionId } = await seedDraft('required-objective');
      const document = await open(stageId);

      await store.saveDocument({
        ...document,
        scenes: [
          changeProof(document.scenes[0]! as AppScene, () => null),
          otherSlide(stageId, 'scene-b', UNIT, [DECLARED_CALCULATION]),
        ],
      } as never);

      expect(blockingCodes(await stored(stageId, HELD))).toEqual(['ACTIVITY_AUTHORITY_MISSING']);
      expect(await refusedSubmit(versionId)).toMatchObject({ code: 'SLIDES_NEED_REGENERATION' });
    });
  });

  describe('round 2 · finding 7: new slides and counting coverage once', () => {
    it('a new slide cannot claim a book unit the stored plan does not teach', async () => {
      // The clean draft's plan cites no unit; the retained guide still holds item 1A of u-1.
      const { stageId } = await seedDraft('clean');
      await open(stageId);

      await store.putScene(
        stageId,
        otherSlide(stageId, 'scene-new', { sourceContentUnitIds: ['u-1'] }, [
          { ...proofAs('act-borrowed'), pattern: 'understanding_check' },
        ]),
      );
      expect(lastStatus).toBeLessThan(300);

      const after = (await stored(stageId, 'scene-new')) as AppScene & {
        sourceContentUnitIds?: string[];
      };
      expect(after.sourceContentUnitIds).toEqual([]);
      expect(activityOf(after, 'act-borrowed')).toMatchObject({
        evaluation: 'ack',
        practice: 'ungraded',
      });
    });

    it('a duplicate keeps the units of the slide it copies, and its verified assessment', async () => {
      const { stageId, versionId } = await seedDraft('required');
      const document = await open(stageId);
      // `lib/edit/slide-defaults.ts`: a new id, no `outlineId`, the source's units, new action ids.
      const { outlineId: _outline, ...source } = document.scenes[0]! as AppScene & {
        outlineId?: string;
      };
      const duplicate = withActions(
        { ...source, id: 'scene-dup', order: 2 } as AppScene,
        (actions) => actions.map((action) => ({ ...action, id: `dup-${String(action.id)}` })),
      );

      await store.putScene(stageId, duplicate);
      expect(lastStatus).toBeLessThan(300);

      const after = (await stored(stageId, 'scene-dup')) as AppScene & {
        sourceContentUnitIds?: string[];
      };
      expect(after.sourceContentUnitIds).toEqual(['u-1']);
      expect(activityOf(after, `dup-${F7_PROOF}`)).toMatchObject({ evaluation: 'deterministic' });
      expect(activityOf(after, `dup-${F7_PROOF}`)?.unvalidated).toBeUndefined();
      expect(blockingCodes(after)).toEqual([]);
      expect((await submit(versionId)).status).toBe('in_review');
    });

    it('one surviving assessment covers one removed slide, not two', async () => {
      const { stageId } = await seedDraft('required');
      await serverStore().putScene(stageId, {
        ...heldScene(stageId),
        id: 'scene-held-2',
        order: 2,
      } as unknown as AppScene);
      await serverStore().putScene(stageId, {
        ...otherSlide(stageId, 'scene-b', { sourceContentUnitIds: ['u-1'] }, [proofAs('act-b')]),
        order: 3,
      } as AppScene);
      const document = await open(stageId);
      const [first, second, survivor] = document.scenes as AppScene[];

      const refused = await store
        .saveDocument({ ...document, scenes: [{ ...survivor!, order: 1 }] } as never)
        .catch((error: unknown) => error);
      expect(refused).toMatchObject({ status: 422, code: 'REQUIRED_ASSESSMENT_SCENE_REMOVED' });
      expect(await stored(stageId, HELD)).not.toBeNull();
      expect(await stored(stageId, 'scene-held-2')).not.toBeNull();

      // Removing one of them is covered by the survivor.
      await store.saveDocument({
        ...document,
        scenes: [first!, { ...survivor!, order: 2 }],
      } as never);
      expect(lastStatus).toBeLessThan(300);
      expect(await stored(stageId, 'scene-held-2')).toBeNull();
      expect(second!.id).toBe('scene-held-2');
    });
  });

  // -- Round 3: the second independent review's findings ------------------------------------

  /** Every stored slide of the stage, as the database holds it. */
  const allScenes = async (stageId: string) => {
    const result = await pool.query(
      'SELECT id, data FROM document_scenes WHERE stage_id = $1 ORDER BY id',
      [stageId],
    );
    return (result.rows as Array<{ id: string; data: unknown }>).map((row) => ({
      id: row.id,
      data: typeof row.data === 'string' ? JSON.parse(row.data) : row.data,
    }));
  };

  /** The editor's own Duplicate (`lib/edit/slide-defaults.ts`): what the rail sends. */
  const duplicateOf = (scene: AppScene, order = 2): AppScene =>
    // As it travels: JSON (the copy's `outlineId: undefined` is not sent).
    JSON.parse(JSON.stringify(duplicateSlideScene(scene as never, 'نسخة', order))) as AppScene;

  const obligationsOf = (scene: Awaited<ReturnType<typeof stored>>, code: string) =>
    (scene?.generationIssues ?? []).find((issue) => issue.code === code)?.requiredObligations;

  const agentDuplicateDelete = async (
    versionId: string,
    stageId: string,
    sceneId: string,
    keepSceneId: string,
  ) => {
    const { deleteDuplicateScene } =
      await import('@/lib/server/teaching-package/delete-duplicate-scene');
    return deleteDuplicateScene(
      { tenantId: TENANT, versionId, stageId },
      { sceneId, keepSceneId, reason: 'duplicate slide', actorRef: 'agent:7', dryRun: false },
      { pool: pool as never },
    ).then(
      (result) => ({ result, refusal: null }),
      (refusal: { code?: string; details?: { reason?: string; codes?: string[] } }) => ({
        result: null,
        refusal,
      }),
    );
  };

  describe('round 3 · finding 1: an obligation is kept by what it covers, never by count', () => {
    const withCalculation = (scene: AppScene) =>
      withActions(scene, (actions) => [...actions, DECLARED_CALCULATION]);

    it('sequence A: three saves cannot swap the book’s required assessment for a typed calculation', async () => {
      const { stageId, versionId } = await seedDraft('required');
      const document = await open(stageId);
      const original = document.scenes[0]! as AppScene;

      // 1. [R1, C]: the calculation is a verified required activity beside the book's.
      await store.putScene(stageId, withCalculation(original));
      expect(lastStatus).toBeLessThan(300);
      expect(blockingCodes(await stored(stageId, HELD))).toEqual([]);
      expect(await blockerCodes(versionId)).not.toContain('SLIDES_NEED_REGENERATION');

      // 2. [R1]: the calculation it stored is an obligation of its own.
      await store.putScene(stageId, original);
      let after = await stored(stageId, HELD);
      expect(blockingCodes(after)).toEqual(['ACTIVITY_AUTHORITY_MISSING']);
      expect(obligationsOf(after, 'ACTIVITY_AUTHORITY_MISSING')).toEqual([
        expect.objectContaining({ taskIdentity: 'calculation' }),
      ]);
      expect(await blockerCodes(versionId)).toContain('SLIDES_NEED_REGENERATION');

      // 3. [C]: the calculation is back, the book's assessment is gone — and seen.
      await store.putScene(
        stageId,
        changeProof(original, () => DECLARED_CALCULATION),
      );
      expect(lastStatus).toBeLessThan(300);
      after = await stored(stageId, HELD);
      expect(activityOf(after, F7_PROOF)).toBeUndefined();
      expect(blockingCodes(after)).toEqual(['ACTIVITY_AUTHORITY_MISSING']);
      expect(obligationsOf(after, 'ACTIVITY_AUTHORITY_MISSING')).toEqual([
        expect.objectContaining({ taskIdentity: 'guide_item:u-1:1:A' }),
      ]);
      const refusal = await refusedSubmit(versionId);
      expect(refusal).toMatchObject({ code: 'SLIDES_NEED_REGENERATION', status: 409 });
      expect(refusal?.details?.slides?.[0]?.codes).toEqual(['ACTIVITY_AUTHORITY_MISSING']);

      // Both back: nothing is open, and the draft submits.
      await store.putScene(stageId, withCalculation(original));
      expect(blockingCodes(await stored(stageId, HELD))).toEqual([]);
      expect((await submit(versionId)).status).toBe('in_review');
    });

    it('sequence B: of two required assessments on one slide, neither is lost while the other is restored', async () => {
      const { stageId, versionId } = await seedDraft('required-two');
      const document = await open(stageId);
      const original = document.scenes[0]! as AppScene;
      const without = (...ids: string[]) =>
        withActions(original, (actions) =>
          actions.filter((action) => !ids.includes(String(action.id))),
        );
      const identities = async () =>
        (
          (obligationsOf(await stored(stageId, HELD), 'ACTIVITY_AUTHORITY_MISSING') ??
            []) as Array<{ taskIdentity?: string }>
        )
          .map((entry) => entry.taskIdentity)
          .sort();
      // Control: both book items verify on the seeded slide (1B is a real, bound assessment).
      expect(await blockerCodes(versionId)).not.toContain('SLIDES_NEED_REGENERATION');
      expect(activityOf(original, 'act-proof-b')?.unvalidated).toBeUndefined();

      await store.putScene(stageId, without(F7_PROOF));
      expect(await identities()).toEqual(['guide_item:u-1:1:A']);

      await store.putScene(stageId, without(F7_PROOF, 'act-proof-b'));
      expect(await identities()).toEqual(['guide_item:u-1:1:A', 'guide_item:u-1:1:B']);

      await store.putScene(stageId, without('act-proof-b'));
      expect(blockingCodes(await stored(stageId, HELD))).toEqual(['ACTIVITY_AUTHORITY_MISSING']);
      expect(await identities()).toEqual(['guide_item:u-1:1:B']);
      expect(await refusedSubmit(versionId)).toMatchObject({
        code: 'SLIDES_NEED_REGENERATION',
        status: 409,
      });

      await store.putScene(stageId, original);
      expect(blockingCodes(await stored(stageId, HELD))).toEqual([]);
      expect((await submit(versionId)).status).toBe('in_review');
    });

    it('a stored required calculation beside the book item is not lost by swapping the two', async () => {
      const { stageId, versionId } = await seedDraft('required');
      // As generation stores it: the book's assessment and a required calculation.
      await serverStore().putScene(stageId, withCalculation(heldScene(stageId)));
      const document = await open(stageId);
      const original = document.scenes[0]! as AppScene;
      expect(await blockerCodes(versionId)).not.toContain('SLIDES_NEED_REGENERATION');

      await store.putScene(
        stageId,
        changeProof(original, () => null),
      );
      expect(obligationsOf(await stored(stageId, HELD), 'ACTIVITY_AUTHORITY_MISSING')).toEqual([
        expect.objectContaining({ taskIdentity: 'guide_item:u-1:1:A' }),
      ]);

      await store.putScene(
        stageId,
        withActions(original, (actions) =>
          actions.filter((action) => action.id !== DECLARED_CALCULATION.id),
        ),
      );
      const after = await stored(stageId, HELD);
      expect(blockingCodes(after)).toEqual(['ACTIVITY_AUTHORITY_MISSING']);
      expect(obligationsOf(after, 'ACTIVITY_AUTHORITY_MISSING')).toEqual([
        expect.objectContaining({ taskIdentity: 'calculation' }),
      ]);
      expect(await refusedSubmit(versionId)).toMatchObject({ code: 'SLIDES_NEED_REGENERATION' });

      await store.putScene(stageId, original);
      expect(blockingCodes(await stored(stageId, HELD))).toEqual([]);
      expect((await submit(versionId)).status).toBe('in_review');
    });

    it('an activity that shares its id with a stored assessment is never recorded as an attempted replacement', async () => {
      const { stageId, versionId } = await seedDraft('required');
      await serverStore().putScene(stageId, withCalculation(heldScene(stageId)));
      const document = await open(stageId);
      const original = document.scenes[0]! as AppScene;
      const withoutBook = changeProof(original, () => null);

      await store.putScene(stageId, withoutBook);
      // A second calculation under the stored one's id (whether the store takes it or not).
      await store
        .putScene(
          stageId,
          withActions(withoutBook, (actions) => [
            ...actions,
            { ...DECLARED_CALCULATION, prompt: 'احسب 3 + 3', key: { kind: 'numeric', value: '6' } },
          ]),
        )
        .catch(() => undefined);

      // The book's assessment back, every calculation gone: the stored one is still owed.
      await store.putScene(
        stageId,
        withActions(original, (actions) =>
          actions.filter((action) => action.id !== DECLARED_CALCULATION.id),
        ),
      );
      const after = await stored(stageId, HELD);
      expect(blockingCodes(after)).toEqual(['ACTIVITY_AUTHORITY_MISSING']);
      const owed = (obligationsOf(after, 'ACTIVITY_AUTHORITY_MISSING') ?? []) as Array<{
        taskIdentity?: string;
      }>;
      expect(owed.length).toBeGreaterThan(0);
      expect(owed.every((entry) => entry.taskIdentity === 'calculation')).toBe(true);
      expect(await refusedSubmit(versionId)).toMatchObject({ code: 'SLIDES_NEED_REGENERATION' });
    });

    it('a calculation typed where the book’s assessment was never covers another slide’s assessment', async () => {
      const { stageId, versionId } = await seedDraft('required');
      // A second slide of the lesson with its own required calculation.
      await serverStore().putScene(
        stageId,
        otherSlide(stageId, 'scene-k', { sourceContentUnitIds: ['u-1'] }, [
          {
            ...DECLARED_CALCULATION,
            id: 'act-k',
            prompt: 'احسب 2 + 2',
            key: { kind: 'numeric', value: '4' },
          },
        ]),
      );
      const document = await open(stageId);
      const held = document.scenes.find((scene) => scene.id === HELD)! as AppScene;
      expect(await blockerCodes(versionId)).not.toContain('SLIDES_NEED_REGENERATION');

      // The held slide: the book's assessment replaced by a typed calculation (still open).
      await store.putScene(
        stageId,
        changeProof(held, () => DECLARED_CALCULATION),
      );
      expect(blockingCodes(await stored(stageId, HELD))).toEqual(['ACTIVITY_AUTHORITY_MISSING']);

      // That typed calculation is not what the other slide's assessment may leave on.
      const refused = await store.deleteScene(stageId, 'scene-k').catch((error: unknown) => error);
      expect(refused).toMatchObject({ status: 422, code: 'REQUIRED_ASSESSMENT_SCENE_REMOVED' });
      expect(await stored(stageId, 'scene-k')).not.toBeNull();

      // Restoring the original on the held slide clears it there; nothing was lost.
      await store.putScene(stageId, held);
      expect(blockingCodes(await stored(stageId, HELD))).toEqual([]);
      expect((await submit(versionId)).status).toBe('in_review');
    });
  });

  describe('round 3 · finding 2: a server-owned mark follows the copy of its slide', () => {
    const markHeld = (stageId: string) =>
      serverStore().putScene(stageId, {
        ...heldScene(stageId),
        generationIssues: [UNGOVERNED],
      } as unknown as AppScene);

    it('duplicate, then delete the duplicate: accepted, and the draft is as it was', async () => {
      const { stageId, versionId } = await seedDraft('ungoverned');
      const document = await open(stageId);
      const before = await allScenes(stageId);
      const revision = sceneRev(stageId, PLAIN);
      const copy = duplicateOf(document.scenes[0]! as AppScene);
      // The editor's Duplicate copies the slide's issues with it.
      expect(blockingCodes(copy)).toEqual(['WORKBENCH_UNGOVERNED_OUTPUT']);

      await store.putScene(stageId, copy);
      expect(lastStatus).toBeLessThan(300);
      expect(blockingCodes(await stored(stageId, copy.id))).toEqual([
        'WORKBENCH_UNGOVERNED_OUTPUT',
      ]);

      await store.deleteScene(stageId, copy.id);
      expect(lastStatus).toBeLessThan(300);

      expect(await allScenes(stageId)).toEqual(before);
      expect(sceneRev(stageId, PLAIN)).toBe(revision);
      // The original's mark still blocks: nothing was laundered.
      expect(await refusedSubmit(versionId)).toMatchObject({ code: 'SLIDES_NEED_REGENERATION' });
    });

    it('the same on the required-assessment slide (reveals, element and action ids re-seeded)', async () => {
      const { stageId } = await seedDraft('required');
      await markHeld(stageId);
      const document = await open(stageId);
      const before = await allScenes(stageId);
      const revision = sceneRev(stageId, HELD);
      const copy = duplicateOf(document.scenes[0]! as AppScene);

      await store.putScene(stageId, copy);
      expect(lastStatus).toBeLessThan(300);
      await store.deleteScene(stageId, copy.id);
      expect(lastStatus).toBeLessThan(300);

      expect(await allScenes(stageId)).toEqual(before);
      expect(sceneRev(stageId, HELD)).toBe(revision);
    });

    it('duplicate, then delete the original: the mark and the obligation stay on the copy', async () => {
      const { stageId, versionId } = await seedDraft('required');
      await markHeld(stageId);
      const document = await open(stageId);
      const copy = duplicateOf(document.scenes[0]! as AppScene);

      await store.putScene(stageId, copy);
      await store.deleteScene(stageId, HELD);
      expect(lastStatus).toBeLessThan(300);
      expect(await stored(stageId, HELD)).toBeNull();
      expect(blockingCodes(await stored(stageId, copy.id))).toEqual([
        'WORKBENCH_UNGOVERNED_OUTPUT',
      ]);

      // An edit of the copy can clear neither: not the mark, not the assessment's obligation.
      await store.putScene(
        stageId,
        withActions(withoutIssues(copy), (actions) =>
          actions.filter((action) => action.pattern !== 'independent_application'),
        ),
      );
      expect(lastStatus).toBeLessThan(300);
      const after = await stored(stageId, copy.id);
      expect(blockingCodes(after)).toEqual([
        'WORKBENCH_UNGOVERNED_OUTPUT',
        'ACTIVITY_AUTHORITY_MISSING',
      ]);
      expect(obligationsOf(after, 'ACTIVITY_AUTHORITY_MISSING')).toEqual([
        expect.objectContaining({ taskIdentity: 'guide_item:u-1:1:A' }),
      ]);
      expect(await refusedSubmit(versionId)).toMatchObject({
        code: 'SLIDES_NEED_REGENERATION',
        status: 409,
      });
    });

    it('two-write laundering: a copy sent WITHOUT the mark is given it, so deleting the original hides nothing', async () => {
      const { stageId, versionId } = await seedDraft('ungoverned');
      const document = await open(stageId);
      const copy = withoutIssues(duplicateOf(document.scenes[0]! as AppScene));

      await store.putScene(stageId, copy);
      expect(lastStatus).toBeLessThan(300);
      expect(blockingCodes(await stored(stageId, copy.id))).toEqual([
        'WORKBENCH_UNGOVERNED_OUTPUT',
      ]);

      await store.deleteScene(stageId, PLAIN);
      expect(lastStatus).toBeLessThan(300);
      expect(await stored(stageId, PLAIN)).toBeNull();

      // A later save of the copy that sends no mark keeps it.
      await store.putScene(stageId, { ...copy, title: 'بلا علامة' } as AppScene);
      expect(blockingCodes(await stored(stageId, copy.id))).toEqual([
        'WORKBENCH_UNGOVERNED_OUTPUT',
      ]);
      expect(await refusedSubmit(versionId)).toMatchObject({
        code: 'SLIDES_NEED_REGENERATION',
        status: 409,
      });
    });

    it('a copy whose content was changed is not the same slide: the original stays where it is', async () => {
      const { stageId, versionId } = await seedDraft('ungoverned');
      const document = await open(stageId);
      const edited = withActions(
        withoutIssues(duplicateOf(document.scenes[0]! as AppScene)),
        () => [{ id: 's-edited', type: 'speech', text: 'نص آخر كتبه المعلم.' }],
      );

      await store.putScene(stageId, edited);
      expect(lastStatus).toBeLessThan(300);
      expect(blockingCodes(await stored(stageId, edited.id))).toEqual([]);

      const refused = await store.deleteScene(stageId, PLAIN).catch((error: unknown) => error);
      expect(refused).toMatchObject({ status: 422, code: 'BLOCKING_ISSUE_SCENE_REMOVED' });
      expect(blockingCodes(await stored(stageId, PLAIN))).toEqual(['WORKBENCH_UNGOVERNED_OUTPUT']);
      expect(await refusedSubmit(versionId)).toMatchObject({ code: 'SLIDES_NEED_REGENERATION' });
    });

    it('“the same content”: the editor’s Duplicate is; an edited copy and two blank slides are not', async () => {
      const { sameSlideContent } =
        await import('@/lib/server/teaching-package/assessment-authority');
      const source = heldScene('stage-x');
      const copy = duplicateOf(source);

      expect(sameSlideContent(source, copy)).toBe(true);
      expect(sameSlideContent(copy, source)).toBe(true);
      // The slide's own record (title, order, plan entry, lineage, issues) is not its content.
      expect(
        sameSlideContent(source, {
          ...copy,
          title: 'عنوان آخر',
          order: 9,
          sourceContentUnitIds: [],
          generationIssues: [UNGOVERNED],
        }),
      ).toBe(true);
      // One word of narration, one changed key, or one element fewer is other content.
      expect(
        sameSlideContent(
          source,
          withActions(copy, (actions) =>
            actions.map((action) =>
              action.type === 'speech' ? { ...action, text: `${String(action.text)} ثم` } : action,
            ),
          ),
        ),
      ).toBe(false);
      expect(
        sameSlideContent(
          source,
          withActions(copy, (actions) =>
            actions.map((action) =>
              action.type === 'activity'
                ? { ...action, key: { kind: 'numeric', value: '13' } }
                : action,
            ),
          ),
        ),
      ).toBe(false);
      const fewer = JSON.parse(JSON.stringify(copy)) as {
        content: { canvas: { elements: unknown[] } };
      };
      fewer.content.canvas.elements.pop();
      expect(sameSlideContent(source, fewer)).toBe(false);
      // Two empty slides share nothing a mark could be about.
      const blank = { ...plainScene('stage-x'), actions: [] };
      expect(sameSlideContent(blank, { ...blank, id: 'scene-blank-2' })).toBe(false);
    });

    it('the Agent API deletes a true duplicate of a marked slide (the kept slide carries the mark)', async () => {
      const { stageId, versionId } = await seedDraft('required');
      await markHeld(stageId);
      await serverStore().putScene(stageId, {
        ...changeProof(heldScene(stageId), (proof) => ({ ...proof, id: 'act-dup' })),
        id: 'scene-dup',
        order: 2,
        generationIssues: [UNGOVERNED],
      } as unknown as AppScene);

      const { result, refusal } = await agentDuplicateDelete(versionId, stageId, HELD, 'scene-dup');

      expect(refusal).toBeNull();
      expect(result).toMatchObject({ deleted: true, sceneId: HELD });
      expect(blockingCodes(await stored(stageId, 'scene-dup'))).toEqual([
        'WORKBENCH_UNGOVERNED_OUTPUT',
      ]);
    });
  });

  describe('round 3 · finding 3: only the authority-class mark holds its slide', () => {
    it('the pinned class is the ungoverned-output mark alone, under the code its writers use', async () => {
      const { PINNED_MARK_CODES, UNGOVERNED_OUTPUT_ISSUE_CODE } =
        await import('@/lib/server/teaching-package/assessment-authority');
      const { WORKBENCH_UNGOVERNED_ISSUE_CODE } =
        await import('@/lib/server/teaching-package/package-review');

      expect([...PINNED_MARK_CODES]).toEqual(['WORKBENCH_UNGOVERNED_OUTPUT']);
      expect(UNGOVERNED_OUTPUT_ISSUE_CODE).toBe(WORKBENCH_UNGOVERNED_ISSUE_CODE);
      expect(UNGOVERNED.code).toBe(UNGOVERNED_OUTPUT_ISSUE_CODE);
    });

    it.each(['NARRATION_AUDIO_FAILED', 'INTENT_DROPPED', 'ORIENTATION_VISUAL_MISSING'])(
      'a slide whose only blocking mark is %s is deleted, as before this pass',
      async (code) => {
        const { stageId } = await seedDraft('clean');
        await serverStore().putScene(stageId, {
          ...otherSlide(stageId, 'scene-2'),
          generationIssues: [{ code, message: 'kept by generation' }],
        } as unknown as AppScene);
        await open(stageId);

        await store.deleteScene(stageId, 'scene-2');

        expect(lastStatus).toBeLessThan(300);
        expect(await stored(stageId, 'scene-2')).toBeNull();
      },
    );

    it('the Agent API deletes a duplicate whose only blocking mark is of another class', async () => {
      const { stageId, versionId } = await seedDraft('required');
      await serverStore().putScene(stageId, {
        ...heldScene(stageId),
        generationIssues: [{ code: 'NARRATION_AUDIO_FAILED', message: 'kept by generation' }],
      } as unknown as AppScene);
      await serverStore().putScene(stageId, {
        ...changeProof(heldScene(stageId), (proof) => ({ ...proof, id: 'act-dup' })),
        id: 'scene-dup',
        order: 2,
      } as unknown as AppScene);

      const { result, refusal } = await agentDuplicateDelete(versionId, stageId, HELD, 'scene-dup');

      expect(refusal).toBeNull();
      expect(result).toMatchObject({ deleted: true, sceneId: HELD });
    });

    it('the ungoverned-output mark still holds its slide, and is the only code the refusal names', async () => {
      const { stageId, versionId } = await seedDraft('required');
      await serverStore().putScene(stageId, {
        ...heldScene(stageId),
        generationIssues: [
          UNGOVERNED,
          { code: 'NARRATION_AUDIO_FAILED', message: 'kept by generation' },
        ],
      } as unknown as AppScene);
      // A copy with the assessment and no mark: the mark would be gone with the original.
      await serverStore().putScene(stageId, {
        ...changeProof(heldScene(stageId), (proof) => ({ ...proof, id: 'act-dup' })),
        id: 'scene-dup',
        order: 2,
      } as unknown as AppScene);
      await open(stageId);

      const refused = await store.deleteScene(stageId, HELD).catch((error: unknown) => error);
      expect(refused).toMatchObject({ status: 422, code: 'BLOCKING_ISSUE_SCENE_REMOVED' });
      expect(await stored(stageId, HELD)).not.toBeNull();

      const agent = await agentDuplicateDelete(versionId, stageId, HELD, 'scene-dup');
      expect(agent.result).toBeNull();
      expect(agent.refusal).toMatchObject({
        code: 'SCENE_NOT_DUPLICATE',
        details: { reason: 'open_generation_issue', codes: ['WORKBENCH_UNGOVERNED_OUTPUT'] },
      });
    });
  });

  // -- Every pinned version is untouched ---------------------------------------------------

  describe('g5.v15 (pinned): exactly as before', () => {
    it('a save that drops a blocking mark still drops it', async () => {
      const { stageId } = await seedDraft('ungoverned', V15);
      const document = await open(stageId);
      const loaded = stageSceneRevs(stageId)!;
      const { generationIssues: _dropped, ...withoutMark } = document.scenes[0]! as AppScene & {
        generationIssues?: unknown;
      };

      await store.putScene(stageId, withoutMark as AppScene);

      expect(blockingCodes(await stored(stageId, PLAIN))).toEqual([]);
      expect(sceneRev(stageId, PLAIN)).toBe(loaded[PLAIN]! + 1);
    });

    it('a checked activity with no authority is stored as sent', async () => {
      const { stageId } = await seedDraft('clean', V15);
      const document = await open(stageId);
      const loaded = stageSceneRevs(stageId)!;

      await store.putScene(
        stageId,
        withActions(document.scenes[0]! as AppScene, (actions) => [...actions, INJECTED]),
      );

      expect(activityOf(await stored(stageId, PLAIN), 'act-p7-injected')).toEqual(INJECTED);
      expect(sceneRev(stageId, PLAIN)).toBe(loaded[PLAIN]! + 1);
    });

    it('deleting, re-keying or removing the slide of a required assessment writes no mark and submits', async () => {
      const { stageId, versionId } = await seedDraft('required', V15);
      const document = await open(stageId);
      const original = document.scenes[0]! as AppScene;

      await store.putScene(
        stageId,
        changeProof(original, (proof) => ({
          ...proof,
          key: { kind: 'numeric', value: '13', unit: 'سم' },
        })),
      );
      let after = await stored(stageId, HELD);
      expect(activityOf(after, F7_PROOF)?.unvalidated).toBeUndefined();
      expect(blockingCodes(after)).toEqual([]);

      await store.putScene(
        stageId,
        changeProof(original, () => null),
      );
      after = await stored(stageId, HELD);
      expect(blockingCodes(after)).toEqual([]);

      await store.saveDocument({
        ...document,
        scenes: [{ ...plainScene(stageId), order: 1 }],
        outline: { ...(document.outline as object), outlines: [] },
      } as never);
      expect(lastStatus).toBeLessThan(300);
      expect(await stored(stageId, HELD)).toBeNull();
      const outline = (
        await pool.query('SELECT data FROM document_outlines WHERE stage_id = $1', [stageId])
      ).rows[0] as { data: { outlines: unknown[] } };
      expect(outline.data.outlines).toEqual([]);

      expect((await submit(versionId)).status).toBe('in_review');
    });
  });
});
