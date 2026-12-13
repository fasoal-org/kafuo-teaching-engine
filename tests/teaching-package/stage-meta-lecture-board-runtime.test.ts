/**
 * Vertical expandable whiteboard, plan §4.14 (WB-09): the scope of the runtime field of
 * `GET /api/stage-meta/:id`, against a real database (PGlite).
 *
 * `tests/agent-runtime/stage-meta-routes.test.ts` states every row of the plan's grant
 * table over a fake database. This file holds the rows that are decided by real SQL: the
 * Stage belongs to the grant's tenant, the grant's own version is read in the grant's own
 * tenant, and that version still names the Stage. It runs with `ACCESS_CODE` set, as a
 * gated deployment does: an authoring grant reaches the route without the access cookie
 * (the editor-grant exemption), and a learner grant does not reach it at all.
 */
import { randomUUID } from 'node:crypto';

import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
import { createOwnerBoundDocumentStore } from '@/lib/persistence/owner-bound-document-store';
import { ensureDocumentSchema, ensureStageMetaSchema } from '@/tests/teaching-package/helpers';
import {
  ensureTeachingPackageSchema,
  insertAttempt,
  insertVersion,
  markAttemptSucceeded,
  relinkVersionStage,
} from '@/lib/persistence/teaching-package';
import { createAccessToken } from '@/lib/server/access-token';
import { buildEditorGrantPayload } from '@/lib/server/teaching-package/editor-grant';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import { teachingPackageStageGuardFence } from '@/lib/server/teaching-package/stage-guard';
import type { AppScene } from '@/lib/types/stage';
import type { AppStage } from '@/lib/document-store/persistence-types';
import { makeDocument, makeSlideScene } from '../agent-runtime/_stage-fixtures';

const CODE = 'wb-runtime-access-code';
const TENANT = 'tenant-test';
const OTHER_TENANT = 'tenant-other';
const V16 = 'g5.v16';
const PINNED = 'g5.v15';

/**
 * What stage-meta answers about a Stage the Teaching Package service owns, to a viewer who
 * is not its owner and holds no learner grant: every field but `isOwner` and the runtime.
 */
const SERVICE_STAGE_ANSWER = {
  isPublic: false,
  publishedAt: null,
  generationComplete: false,
  learnerDelivery: false,
  source: 'document',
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

type GrantInput = Parameters<typeof buildEditorGrantPayload>[0];

describe('stage-meta: the scope of the lecture board runtime field (real database)', () => {
  let pool: PGlitePool;
  let counter = 0;
  const nextId = (prefix: string) => `${prefix}-wbrt-${(counter += 1)}`;
  const qp = () => pool as never;

  beforeEach(async () => {
    vi.resetModules();
    vi.unstubAllEnvs();
    vi.stubEnv('DATABASE_URL', `postgres://wbrt-${randomUUID()}`);
    vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'wbrt-grant-key');
    vi.stubEnv('ACCESS_CODE', CODE);
    const db = new PGlite();
    await db.waitReady;
    pool = new PGlitePool(db);
    const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
    await getServerPersistenceProvider(process.env.DATABASE_URL!, () => pool as never);
    await ensureDocumentSchema(qp());
    await ensureStageMetaSchema(qp());
    await ensureTeachingPackageSchema(qp());
  });

  afterEach(async () => {
    await pool.end();
    vi.unstubAllEnvs();
  });

  /** A stored Stage document owned by the Teaching Package service. */
  async function storeStage(): Promise<string> {
    const stageId = nextId('stage');
    await createOwnerBoundDocumentStore<AppScene, AppStage>({
      pool,
      ownerId: TEACHING_PACKAGE_STAGE_OWNER,
      validateScene: validateAppScene,
      validateStage: validateAppStage,
      mutationFence: teachingPackageStageGuardFence(),
    }).saveDocument(makeDocument(stageId, 'WB', [makeSlideScene(`${stageId}-s0`, stageId, 0)]));
    return stageId;
  }

  /** A tenant's version of a fresh lesson, on a stored Stage of its own. */
  async function seedVersion(
    options: {
      tenantId?: string;
      model?: string;
      status?: 'draft' | 'approved';
    } = {},
  ): Promise<{ stageId: string; versionId: string }> {
    const stageId = await storeStage();
    const versionId = nextId('tpv');
    await insertVersion(qp(), {
      id: versionId,
      aggregate: {
        tenantId: options.tenantId ?? TENANT,
        learningItem: { type: 'lesson', id: nextId('li') },
      },
      version: 1,
      status: options.status ?? 'draft',
      currentStageId: stageId,
      currentAttemptId: null,
      teachingModel: { key: 'g5', version: options.model ?? V16 },
      now: 1,
    });
    return { stageId, versionId };
  }

  function grantCookie(
    stageId: string,
    versionId: string,
    input: Partial<GrantInput> & Pick<GrantInput, 'capability'>,
  ): string {
    const { token } = buildEditorGrantPayload({ tenantId: TENANT, versionId, stageId, ...input });
    return `teaching_package_grant=${encodeURIComponent(JSON.stringify([token]))}`;
  }
  const edit = { capability: 'write', purpose: 'edit' } as const;
  const preview = { capability: 'read', purpose: 'preview' } as const;
  const accessCookie = () => `openmaic_access=${createAccessToken(CODE)}`;

  async function stageMeta(stageId: string, ...cookies: string[]): Promise<Response> {
    const { GET } = await import('@/app/api/stage-meta/[stageId]/route');
    const request = new NextRequest(`http://te.test/api/stage-meta/${stageId}`, {
      headers: cookies.length > 0 ? { cookie: cookies.join('; ') } : {},
    });
    return GET(request, { params: Promise.resolve({ stageId }) });
  }

  it('an edit grant on a g5.v16 draft, with no access cookie: the field, and an owner as today', async () => {
    const { stageId, versionId } = await seedVersion();
    const response = await stageMeta(stageId, grantCookie(stageId, versionId, edit));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    // The whole answer: the field, and every other fact as a service-owned Stage has it.
    await expect(response.json()).resolves.toEqual({
      ...SERVICE_STAGE_ANSWER,
      isOwner: true,
      lectureBoardRuntime: 'expandable',
    });
  });

  it('a preview grant on an approved g5.v16 version: the field, and still read-only', async () => {
    const { stageId, versionId } = await seedVersion({ status: 'approved' });
    const response = await stageMeta(stageId, grantCookie(stageId, versionId, preview));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    await expect(response.json()).resolves.toEqual({
      ...SERVICE_STAGE_ANSWER,
      isOwner: false,
      lectureBoardRuntime: 'expandable',
    });
  });

  it('an authoring grant on a pinned version: no field', async () => {
    const { stageId, versionId } = await seedVersion({ model: PINNED });
    for (const [grant, isOwner] of [
      [edit, true],
      [preview, false],
    ] as const) {
      const response = await stageMeta(stageId, grantCookie(stageId, versionId, grant));
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body).toMatchObject({ isOwner });
      expect(body).not.toHaveProperty('lectureBoardRuntime');
    }
  });

  it('a staff preview learner grant on g5.v16: no answer without the access cookie, and no field with it', async () => {
    const { stageId, versionId } = await seedVersion({ status: 'approved' });
    const learner = grantCookie(stageId, versionId, {
      capability: 'read',
      purpose: 'learner',
      audience: 'staff_preview',
      learnerRef: 'learner-session-ref-1',
      teachingModelVersion: V16,
    });
    // The gate of 19 October is not opened: a learner grant gets no sidecar answer here.
    const gated = await stageMeta(stageId, learner);
    expect(gated.status).toBe(404);
    await expect(gated.json()).resolves.toEqual({ error: 'not_found' });
    // With the access cookie it is answered, as today, and it is never selected here.
    const answered = await stageMeta(stageId, learner, accessCookie());
    expect(answered.status).toBe(200);
    const body = await answered.json();
    expect(body).toMatchObject({ isOwner: false, learnerDelivery: true });
    expect(body).not.toHaveProperty('lectureBoardRuntime');
  });

  it('a grant of another tenant that names this tenant’s g5.v16 version and Stage: no field', async () => {
    const { stageId, versionId } = await seedVersion();
    const foreign = grantCookie(stageId, versionId, { ...edit, tenantId: OTHER_TENANT });
    // Without the access cookie it is refused like an absent Stage, as today.
    expect((await stageMeta(stageId, foreign)).status).toBe(404);
    const response = await stageMeta(stageId, foreign, accessCookie());
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ isOwner: false, learnerDelivery: false });
    expect(body).not.toHaveProperty('lectureBoardRuntime');
  });

  it('a grant that names another tenant’s g5.v16 version id never reads that version', async () => {
    // This tenant's Stage is pinned; the other tenant holds a g5.v16 version.
    const mine = await seedVersion({ model: PINNED });
    const theirs = await seedVersion({ tenantId: OTHER_TENANT });
    // A grant for this tenant's Stage that names the other tenant's version id.
    const response = await stageMeta(
      mine.stageId,
      grantCookie(mine.stageId, theirs.versionId, edit),
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    // The Stage is this tenant's, so the write grant counts as today; the version is read in
    // the grant's own tenant, where no such version exists.
    expect(body).toMatchObject({ isOwner: true });
    expect(body).not.toHaveProperty('lectureBoardRuntime');
  });

  it('a g5.v16 version does not select another Stage of its own tenant', async () => {
    const v16 = await seedVersion();
    const pinned = await seedVersion({ model: PINNED });
    // A grant for the pinned Stage that names the g5.v16 version.
    const response = await stageMeta(
      pinned.stageId,
      grantCookie(pinned.stageId, v16.versionId, preview),
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ isOwner: false });
    expect(body).not.toHaveProperty('lectureBoardRuntime');
  });

  it('a regeneration relinks the draft to a new Stage: the new Stage is selected by its model, the old one is not', async () => {
    // The draft was generated under a pinned model on its first Stage.
    const { stageId: firstStage, versionId } = await seedVersion({ model: PINNED });
    const before = await stageMeta(firstStage, grantCookie(firstStage, versionId, edit));
    expect(await before.json()).not.toHaveProperty('lectureBoardRuntime');

    // It is regenerated under g5.v16 onto a new Stage.
    const secondStage = await storeStage();
    await relinkVersionStage(qp(), versionId, {
      stageId: secondStage,
      attemptId: null,
      teachingModel: { key: 'g5', version: V16 },
      now: 2,
    });

    // The grant minted for the first Stage names a version whose row now says g5.v16. No
    // version names the first Stage any more, so it is no longer its tenant's Stage: the
    // grant is refused like an absent Stage, and with the access cookie it is answered
    // without the field and without ownership. (A first Stage that another version of the
    // tenant still names is the case above: the version must name the Stage itself.)
    const staleGrant = grantCookie(firstStage, versionId, edit);
    expect((await stageMeta(firstStage, staleGrant)).status).toBe(404);
    const stale = await stageMeta(firstStage, staleGrant, accessCookie());
    expect(stale.status).toBe(200);
    const staleBody = await stale.json();
    expect(staleBody).toMatchObject({ isOwner: false });
    expect(staleBody).not.toHaveProperty('lectureBoardRuntime');

    const current = await stageMeta(secondStage, grantCookie(secondStage, versionId, edit));
    expect(current.status).toBe(200);
    const body = await current.json();
    expect(body).toMatchObject({ isOwner: true });
    expect(body.lectureBoardRuntime).toBe('expandable');
  });

  it('a Stage that only a generation attempt still holds, while its version names another Stage: an owner as today, no field', async () => {
    // The first run of a draft produced its Stage under a pinned model, and the run keeps it.
    const firstStage = await storeStage();
    const versionId = nextId('tpv');
    const attemptId = nextId('tpa');
    const learningItem = { type: 'lesson' as const, id: nextId('li') };
    const pinned = { key: 'g5', version: PINNED };
    await insertVersion(qp(), {
      id: versionId,
      aggregate: { tenantId: TENANT, learningItem },
      version: 1,
      status: 'draft',
      currentStageId: firstStage,
      currentAttemptId: null,
      teachingModel: pinned,
      now: 1,
    });
    await insertAttempt(qp(), {
      id: attemptId,
      aggregate: { tenantId: TENANT, learningItem },
      kind: 'initial',
      status: 'running',
      requestedByActorRef: 'actor-wbrt',
      teachingModel: pinned,
      inputSnapshot: {
        learningItem,
        teachingModel: pinned,
        learningObjectives: [],
        contentUnitRefs: [],
        sourceRefs: [],
        generationContext: {},
        generationOptions: {},
        requirementDigest: '0'.repeat(64),
        requirementPreview: 'wb runtime',
        pdfContentSummary: null,
        requestedAt: 1,
      } as never,
      now: 1,
    });
    await markAttemptSucceeded(qp(), attemptId, { stageId: firstStage, versionId, now: 2 });

    // A regeneration under g5.v16 points the version at a new Stage. The first Stage is not
    // released: the first run's row still holds it.
    const secondStage = await storeStage();
    await relinkVersionStage(qp(), versionId, {
      stageId: secondStage,
      attemptId: null,
      teachingModel: { key: 'g5', version: V16 },
      now: 3,
    });

    // The grant minted for the first Stage: the Stage is still its tenant's (through the
    // run), so the write grant counts as today and the gate lets it through. The version it
    // names says g5.v16 now, for ANOTHER Stage: this Stage is not selected.
    const response = await stageMeta(firstStage, grantCookie(firstStage, versionId, edit));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ...SERVICE_STAGE_ANSWER, isOwner: true });

    // The Stage the version names is selected.
    const current = await stageMeta(secondStage, grantCookie(secondStage, versionId, edit));
    await expect(current.json()).resolves.toEqual({
      ...SERVICE_STAGE_ANSWER,
      isOwner: true,
      lectureBoardRuntime: 'expandable',
    });
  });
});
