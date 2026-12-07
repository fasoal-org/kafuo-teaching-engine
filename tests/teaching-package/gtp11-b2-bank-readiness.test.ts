import { randomUUID } from 'node:crypto';

import { PGlite } from '@electric-sql/pglite';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpDocumentStore } from '@openmaic/storage';

import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
import type { AppDocument, AppStage } from '@/lib/document-store/persistence-types';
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
import {
  buildEditorGrantPayload,
  grantCookieValueForRedeem,
} from '@/lib/server/teaching-package/editor-grant';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import { teachingPackageStageGuardFence } from '@/lib/server/teaching-package/stage-guard';
import type { AppScene } from '@/lib/types/stage';
import { F7_ITEM, F7_PROOF, heldScene } from '../../e2e/fixtures/gtp11-stack';

/**
 * L3 correction B2 (independent L3 audit of 7 Dec 2026, GT-05c / V11-02): readiness of a
 * REQUIRED assessment sourced from the Question Bank.
 *
 * The grader verifies a pinned bank binding against the approved, current bank row and fails
 * closed without it. Submit / Approve did not read that row: a stored bank reference alone
 * counted as a valid required assessment.
 *
 * Production wiring, as `assessment-authority-editing.test.ts`: the real persistence route
 * over PGlite under a real write grant, then the real `submitForReview` / `approve`. Only
 * the signed backend read (`bankActivityEvidence`) is a stub, with synthetic rows.
 */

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

const TENANT = 'tenant-b2';
const V16 = { key: 'g5', version: 'g5.v16' };
const NOW = 1_785_900_000_000;
const HELD = 'scene-held';
const QUESTION = 4242;
const VERSION = 3;

type Activity = Record<string, unknown>;
type BankRow = {
  questionId: number;
  rowVersion: number;
  prompt: string;
  kind: 'numeric';
  answer: { type: 'number'; value: number; unit: string };
};

/** The approved, current row of the pinned bank question. */
const ROW: BankRow = {
  questionId: QUESTION,
  rowVersion: VERSION,
  prompt: 'أوجد طول ضلع المربع الذي محيطه 48 سم.',
  kind: 'numeric',
  answer: { type: 'number', value: 12, unit: 'سم' },
};

/** A required assessment bound to that row. */
const REQUIRED_BANK: Activity = {
  id: 'act-bank-required',
  type: 'activity',
  pattern: 'independent_application',
  prompt: 'أوجد طول ضلع المربع الذي محيطه 48 سم.',
  inputType: 'numeric',
  evaluation: 'deterministic',
  key: { kind: 'numeric', value: '12', unit: 'سم' },
  authority: { source: 'bank', questionId: QUESTION, rowVersion: VERSION },
};

/** A trusted assessment of the same objective: the slide's own book item 1A. */
const GUIDE_REPLACEMENT: Activity = {
  id: 'act-replacement',
  type: 'activity',
  pattern: 'independent_application',
  prompt: 'حل السؤال 1A: ما طول ضلع المربع؟',
  inputType: 'numeric',
  evaluation: 'deterministic',
  key: { kind: 'numeric', value: '12', unit: 'سم' },
  authority: { source: 'guide_item', unitId: 'u-1', number: 1, letter: 'A' },
};

/** An assessment of something else (a calculation that shares no objective with the slide). */
const UNRELATED: Activity = {
  id: 'act-unrelated',
  type: 'activity',
  pattern: 'independent_application',
  prompt: 'احسب 1 + 1',
  inputType: 'numeric',
  evaluation: 'deterministic',
  key: { kind: 'numeric', value: '2' },
  authority: { source: 'calculation' },
};

/** The optional bank-bound shape the signed stack seeds (unchanged by B2). */
const OPTIONAL_BANK: Activity = {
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
  authority: { source: 'bank', questionId: 777, rowVersion: 1 },
};

const withProof = (scene: AppScene, change: (proof: Activity) => Activity[]): AppScene =>
  ({
    ...scene,
    actions: ((scene as unknown as { actions: Activity[] }).actions ?? []).flatMap((action) =>
      action.id === F7_PROOF || action.id === REQUIRED_BANK.id ? change(action) : [action],
    ),
  }) as unknown as AppScene;

const blockingCodes = (scene: { generationIssues?: Array<{ code: string }> } | null | undefined) =>
  (scene?.generationIssues ?? []).map((issue) => issue.code);

describe('L3 correction B2: readiness of a required Question Bank assessment (g5.v16)', () => {
  let pool: PGlitePool;
  let cookie = '';
  let store: HttpDocumentStore<AppScene, AppStage>;
  let fetchImpl: typeof fetch;
  let lastStatus = 0;
  let counter = 0;
  /** What the backend answers for a pinned row (the signed read's own contract). */
  let rows: BankRow[] = [];
  let configured = true;
  let evidenceReads: Array<{ tenantId: string; questionId: number; rowVersion: number }> = [];

  beforeEach(async () => {
    vi.resetModules();
    vi.unstubAllEnvs();
    vi.stubEnv('DATABASE_URL', `postgres://b2-${randomUUID()}`);
    vi.stubEnv('ASSET_S3_BUCKET', '');
    vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'b2-key');
    rows = [ROW];
    configured = true;
    evidenceReads = [];
    vi.doMock('@/lib/server/tutor/kafuo-integration-client', async (importOriginal) => ({
      ...(await importOriginal<Record<string, unknown>>()),
      isKafuoIntegrationConfigured: () => configured,
      getKafuoIntegrationClient: () => ({
        // The backend answers only for an approved row of exactly this id and version.
        bankActivityEvidence: async (request: {
          tenantId: string;
          questionId: number;
          rowVersion: number;
        }) => {
          evidenceReads.push(request);
          return (
            rows.find(
              (row) =>
                row.questionId === request.questionId && row.rowVersion === request.rowVersion,
            ) ?? null
          );
        },
      }),
    }));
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
    vi.doUnmock('@/lib/server/tutor/kafuo-integration-client');
    vi.unstubAllEnvs();
  });

  const serverStore = () =>
    createOwnerBoundDocumentStore<AppScene, AppStage>({
      pool,
      ownerId: TEACHING_PACKAGE_STAGE_OWNER,
      validateScene: validateAppScene,
      validateStage: validateAppStage,
      mutationFence: teachingPackageStageGuardFence(),
    });

  /**
   * A g5.v16 draft whose one slide teaches unit u-1 (book item 1A, approved answer 12 سم).
   * `scene` is the slide as generation stored it.
   */
  async function seedDraft(
    scene: (stageId: string) => AppScene,
  ): Promise<{ stageId: string; versionId: string }> {
    counter += 1;
    const stageId = `stage-b2-${counter}`;
    const versionId = `tpv-b2-${counter}`;
    const attemptId = `tpa-b2-${counter}`;
    const learningItem = { type: 'lesson' as const, id: `li-b2-${counter}` };
    await serverStore().saveDocument({
      stage: {
        id: stageId,
        name: 'b2',
        language: 'ar',
        createdAt: NOW,
        updatedAt: NOW,
      } as AppStage,
      scenes: [scene(stageId)],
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
        requirement: 'b2',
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
      requestedByActorRef: 'actor-b2',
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
        requirementPreview: 'b2',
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
          guideId: 'tg-b2',
          items: [
            {
              contentUnitId: 'u-1',
              label: '1A',
              status: 'approved',
              answer: { type: 'number', value: 12, unit: 'سم' },
            },
          ],
        },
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
      contentResourceId: `cr-b2-${counter}`,
      measuredSha256: '0'.repeat(64),
      text: F7_ITEM,
      sourceKind: 'kafuo_normalized',
      normalizedPackageId: `np-b2-${counter}`,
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

  /** The slide with its required assessment bound to the pinned bank question. */
  const bankScene = (stageId: string) => withProof(heldScene(stageId), () => [REQUIRED_BANK]);

  /** The teacher opening the draft in the editor. */
  async function open(stageId: string): Promise<AppScene> {
    const document = await store.loadDocument(stageId);
    const manifest = await fetchSceneRevisions(stageId, fetchImpl);
    bindStageSceneRevs(stageId, manifestSceneRevs(manifest!));
    return (document as unknown as AppDocument).scenes[0]! as AppScene;
  }

  async function stored(stageId: string) {
    const result = await pool.query(
      'SELECT data FROM document_scenes WHERE stage_id = $1 AND id = $2',
      [stageId, HELD],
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
      actorRef: 'teacher-b2',
    });
  };

  const approve = async (versionId: string) => {
    const { approve: approveVersion } = await import('@/lib/server/teaching-package/lifecycle');
    return approveVersion(pool as never, {
      tenantId: TENANT,
      versionId,
      actorRef: 'reviewer-b2',
    });
  };

  type Refusal = {
    code?: string;
    status?: number;
    details?: { slides?: Array<{ codes: string[] }> };
  } | null;

  const refused = async (run: Promise<unknown>): Promise<Refusal> =>
    run.then(
      () => null,
      (caught: unknown) => caught as Refusal,
    );

  const expectAuthorityRefusal = (refusal: Refusal) => {
    expect(refusal).toMatchObject({ code: 'SLIDES_NEED_REGENERATION', status: 409 });
    expect(refusal?.details?.slides?.[0]?.codes).toEqual(['ACTIVITY_AUTHORITY_MISSING']);
  };

  const blockerCodes = async (versionId: string) => {
    const { submitBlockers } = await import('@/lib/server/teaching-package/lifecycle');
    return (await submitBlockers(pool as never, versionId, TENANT)).map((blocker) => blocker.code);
  };

  it('test 1: a required bank assessment with valid approved evidence passes Submit and Approve', async () => {
    const { versionId } = await seedDraft(bankScene);

    expect(await blockerCodes(versionId)).not.toContain('SLIDES_NEED_REGENERATION');
    expect((await submit(versionId)).status).toBe('in_review');
    expect((await approve(versionId)).status).toBe('approved');
    // The evidence asked for is exactly the pinned question of this tenant.
    expect(evidenceReads.length).toBeGreaterThan(0);
    for (const read of evidenceReads) {
      expect(read).toEqual({ tenantId: TENANT, questionId: QUESTION, rowVersion: VERSION });
    }
  });

  it('test 2: missing approval evidence prevents readiness', async () => {
    const { stageId, versionId } = await seedDraft(bankScene);
    rows = [];

    expect(await blockerCodes(versionId)).toContain('SLIDES_NEED_REGENERATION');
    expectAuthorityRefusal(await refused(submit(versionId)));
    // Readiness reads; it never rewrites the stored assessment.
    expect((await stored(stageId))?.actions).toContainEqual(REQUIRED_BANK);
  });

  it('test 2: the bank reference alone establishes nothing when the evidence cannot be read', async () => {
    const { versionId } = await seedDraft(bankScene);
    configured = false;

    expectAuthorityRefusal(await refused(submit(versionId)));
    expect(evidenceReads).toEqual([]);
  });

  it('test 3: stale evidence (the approved row is now another version) prevents readiness', async () => {
    const { versionId } = await seedDraft(bankScene);
    rows = [{ ...ROW, rowVersion: VERSION + 1 }];

    expectAuthorityRefusal(await refused(submit(versionId)));
  });

  it.each([
    ['another question', { ...ROW, prompt: 'أوجد محيط المربع الذي طول ضلعه 5 سم.' }],
    ['another answer', { ...ROW, answer: { type: 'number' as const, value: 20, unit: 'سم' } }],
  ])(
    'test 3: mismatched evidence (%s under the same id) prevents readiness',
    async (_name, row) => {
      const { versionId } = await seedDraft(bankScene);
      rows = [row];

      expectAuthorityRefusal(await refused(submit(versionId)));
    },
  );

  it('test 4: an approval revoked after Submit prevents Approve', async () => {
    const { versionId } = await seedDraft(bankScene);
    expect((await submit(versionId)).status).toBe('in_review');
    rows = [];

    expectAuthorityRefusal(await refused(approve(versionId)));
  });

  it('tests 5 and 8: a trusted replacement of the same objective answers it, through the usual save, Submit and Approve', async () => {
    const { stageId, versionId } = await seedDraft(bankScene);
    rows = [];
    expectAuthorityRefusal(await refused(submit(versionId)));

    // The teacher's manual correction in the editor: the slide's own book item instead.
    await store.putScene(
      stageId,
      withProof(await open(stageId), () => [GUIDE_REPLACEMENT]),
    );
    expect(lastStatus).toBeLessThan(300);

    const after = await stored(stageId);
    expect(after?.actions).toContainEqual(GUIDE_REPLACEMENT);
    expect(blockingCodes(after)).toEqual([]);
    expect((await submit(versionId)).status).toBe('in_review');
    expect((await approve(versionId)).status).toBe('approved');
  });

  it('test 5: an assessment of another objective is not a replacement', async () => {
    const { stageId, versionId } = await seedDraft(bankScene);
    rows = [];

    await store.putScene(
      stageId,
      withProof(await open(stageId), () => [UNRELATED]),
    );

    const after = await stored(stageId);
    expect(blockingCodes(after)).toEqual(['ACTIVITY_AUTHORITY_MISSING']);
    expect(after?.generationIssues?.[0]?.requiredObligations).toEqual([
      expect.objectContaining({ taskIdentity: `bank:${QUESTION}:${VERSION}` }),
    ]);
    expectAuthorityRefusal(await refused(submit(versionId)));
  });

  it('test 5: while the bank row is approved and current, only that question answers it (unchanged)', async () => {
    const { stageId, versionId } = await seedDraft(bankScene);

    await store.putScene(
      stageId,
      withProof(await open(stageId), () => [GUIDE_REPLACEMENT]),
    );

    expect(blockingCodes(await stored(stageId))).toEqual(['ACTIVITY_AUTHORITY_MISSING']);
    expectAuthorityRefusal(await refused(submit(versionId)));
  });

  it.each([
    ['optional pattern', { pattern: 'understanding_check' }],
    ['ungraded practice', { evaluation: 'ack', practice: 'ungraded' }],
  ])(
    'test 6: reclassifying the required assessment (%s) does not bypass validation',
    async (_name, change) => {
      const { stageId, versionId } = await seedDraft(bankScene);
      rows = [];

      await store.putScene(
        stageId,
        withProof(await open(stageId), (proof) => [{ ...proof, ...change }]),
      );

      expect(blockingCodes(await stored(stageId))).toEqual(['ACTIVITY_AUTHORITY_MISSING']);
      expectAuthorityRefusal(await refused(submit(versionId)));
    },
  );

  it('test 7: a valid draft with no bank assessment is approved, and no bank evidence is read', async () => {
    const { versionId } = await seedDraft(heldScene);
    rows = [];

    expect((await submit(versionId)).status).toBe('in_review');
    expect((await approve(versionId)).status).toBe('approved');
    expect(evidenceReads).toEqual([]);
  });

  it('test 7: a stored OPTIONAL bank-bound activity is still not judged at readiness (unchanged)', async () => {
    const { versionId } = await seedDraft(
      (stageId) =>
        ({
          ...heldScene(stageId),
          actions: [
            ...((heldScene(stageId) as unknown as { actions: Activity[] }).actions ?? []),
            OPTIONAL_BANK,
          ],
        }) as unknown as AppScene,
    );
    rows = [];

    expect((await submit(versionId)).status).toBe('in_review');
    expect((await approve(versionId)).status).toBe('approved');
    expect(evidenceReads).toEqual([]);
  });
});
