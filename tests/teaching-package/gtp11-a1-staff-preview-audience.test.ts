/**
 * GTP fix-plan V1.1 A1a (GT-09, DEC-03; owner ruling S-1): a g5.v16 Stage is served to a
 * learner grant only when the grant carries the signed `audience: 'staff_preview'` claim.
 * Every other learner grant reads it like an absent anchor (404, as a legacy client), on the
 * document read, the per-scene read, Help and Pi (the three learner-stage routes are covered in
 * `learner-stage-routes.test.ts`). Pinned versions (A-N8) and authoring preview (A-N9) are
 * unchanged.
 *
 * Real persistence (PGlite), real grants (the Phase 0 fixture, disposable secret).
 */
import { randomUUID } from 'node:crypto';

import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
import type { AppDocument, AppStage } from '@/lib/document-store/persistence-types';
import { createOwnerBoundDocumentStore } from '@/lib/persistence/owner-bound-document-store';
import { insertVersion } from '@/lib/persistence/teaching-package';
import { readEditorGrants } from '@/lib/server/teaching-package/editor-grant';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import { teachingPackageStageGuardFence } from '@/lib/server/teaching-package/stage-guard';
import { resetLearnerAccessCacheForTests } from '@/lib/server/tutor/learner-access';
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

const TENANT = 'tenant-a1';
const V16: GrantTarget = { tenantId: TENANT, versionId: 'tpv-a1-v16', stageId: 'stage-a1-v16' };
const PINNED: GrantTarget = { tenantId: TENANT, versionId: 'tpv-a1-v15', stageId: 'stage-a1-v15' };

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

let pool: PGlitePool;
let restoreSecret: () => void;
const documents = new Map<string, AppDocument>();

beforeEach(async () => {
  vi.resetModules();
  vi.unstubAllEnvs();
  restoreSecret = useDisposableGrantSecret().restore;
  resetLearnerAccessCacheForTests();
  vi.stubEnv('DATABASE_URL', `postgres://gtp11-a1-${randomUUID()}`);
  vi.stubEnv('ASSET_S3_BUCKET', '');
  vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'gtp11-a1-service-key');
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
    [V16, 'g5.v16'],
    [PINNED, 'g5.v15'],
  ] as const) {
    const document = makeDocument(target.stageId, `A1 ${model}`, [
      makeSlideScene('scene-1', target.stageId, 1),
    ]);
    documents.set(target.stageId, document);
    await store.saveDocument(document);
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

async function readPath(path: string, cookie: string) {
  const { handlePersistenceRequest } = await import('@/app/api/persistence/[...path]/route');
  return handlePersistenceRequest(
    new Request(`http://localhost/api/persistence${path}`, { headers: { cookie } }),
    { poolFactory: () => pool as never },
  );
}
const readDocument = (target: GrantTarget, cookie: string) =>
  readPath(`/documents/${target.stageId}`, cookie);
const readScene = (target: GrantTarget, cookie: string) =>
  readPath(`/documents/${target.stageId}/scenes/scene-1`, cookie);

function learnerGrantOf(token: string): VerifiedLearnerGrant {
  return readEditorGrants(grantHeaders([token]))[0] as VerifiedLearnerGrant;
}

describe('A1a: g5.v16 learner document and scene reads admit only staff preview', () => {
  it('A-N1: a real learner grant reads a g5.v16 Stage like an absent anchor (404)', async () => {
    const cookie = grantCookie(mintLearnerGrant(V16));
    const document = await readDocument(V16, cookie);
    expect(document.status).toBe(404);
    expect(JSON.stringify(await document.json())).not.toContain('scene-1');
    const scene = await readScene(V16, cookie);
    expect(scene.status).toBe(404);
  });

  it('a staff-preview learner grant reads the g5.v16 Stage', async () => {
    const cookie = grantCookie(mintStaffPreviewGrant(V16));
    expect((await readDocument(V16, cookie)).status).toBe(200);
    expect((await readScene(V16, cookie)).status).toBe(200);
  });

  it('A-N8: a learner grant on a pinned version is served exactly as before', async () => {
    const cookie = grantCookie(mintLearnerGrant(PINNED));
    expect((await readDocument(PINNED, cookie)).status).toBe(200);
    expect((await readScene(PINNED, cookie)).status).toBe(200);
  });

  it('A-N9: an authoring preview grant still reads the g5.v16 Stage with full access', async () => {
    const response = await readDocument(V16, grantCookie(mintAuthoringGrant(V16)));
    expect(response.status).toBe(200);
    // The planner outline is not stripped: authoring, not learner delivery.
    expect(await response.json()).toHaveProperty('outline');
  });
});

describe('A1a: Help and Pi refuse a non-staff learner grant on g5.v16', () => {
  const deps = () => ({
    pool: pool as never,
    loadStageDocument: async (stageId: string) => documents.get(stageId) ?? null,
  });
  const anchor = (target: GrantTarget) => ({
    versionId: target.versionId,
    stageId: target.stageId,
    sceneId: 'scene-1',
  });

  it('A-N1 Help: a real learner grant gets NOT_FOUND on a g5.v16 anchor', async () => {
    const { resolveHelpAnchor } = await import('@/lib/server/tutor/help-service');
    const grant = learnerGrantOf(mintLearnerGrant(V16).token);
    await expect(resolveHelpAnchor(deps() as never, grant, anchor(V16))).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('Help: staff preview (g5.v16) and a pinned learner resolve their anchors', async () => {
    const { resolveHelpAnchor } = await import('@/lib/server/tutor/help-service');
    const staff = learnerGrantOf(mintStaffPreviewGrant(V16).token);
    await expect(resolveHelpAnchor(deps() as never, staff, anchor(V16))).resolves.toBeTruthy();
    const pinned = learnerGrantOf(mintLearnerGrant(PINNED).token);
    await expect(resolveHelpAnchor(deps() as never, pinned, anchor(PINNED))).resolves.toBeTruthy();
  });

  // GTP fix-plan V1.1 A-review minor 1: the Help history read applies the same decision.
  it('A-review minor 1: the Help session GET refuses a real learner on g5.v16 (NOT_FOUND)', async () => {
    const { getHelpSession } = await import('@/lib/server/tutor/help-service');
    const real = learnerGrantOf(mintLearnerGrant(V16).token);
    await expect(getHelpSession(deps() as never, real, anchor(V16))).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    // Staff preview and a pinned learner pass the audience check (whatever access says next).
    for (const [token, target] of [
      [mintStaffPreviewGrant(V16).token, V16],
      [mintLearnerGrant(PINNED).token, PINNED],
    ] as const) {
      const outcome = await getHelpSession(deps() as never, learnerGrantOf(token), anchor(target))
        .then(() => null)
        .catch((error: { code?: string }) => error.code ?? 'error');
      expect(outcome).not.toBe('NOT_FOUND');
    }
  });

  async function piProtection(token: string, target: GrantTarget) {
    const { resolvePiProtection } = await import('@/lib/server/tutor/pi-held-answer');
    const { resolvePiStageModel } = await import('@/lib/server/tutor/pi-teaching-model');
    const headers = grantHeaders([token]);
    const storeState = {
      stage: { id: target.stageId },
      scenes: documents.get(target.stageId)!.scenes,
      currentSceneId: 'scene-1',
    };
    const resolveDeps = async () => deps() as never;
    const stageModel = await resolvePiStageModel(headers, storeState.stage, resolveDeps);
    return resolvePiProtection(headers, storeState, resolveDeps, stageModel);
  }

  it('A-N1 Pi: a real learner grant on a g5.v16 Stage is refused', async () => {
    const protection = await piProtection(mintLearnerGrant(V16).token, V16);
    expect(protection.refused).toBe(true);
  });

  it('Pi: staff preview, a pinned learner and authoring preview are not refused', async () => {
    expect((await piProtection(mintStaffPreviewGrant(V16).token, V16)).refused).toBeFalsy();
    expect((await piProtection(mintLearnerGrant(PINNED).token, PINNED)).refused).toBeFalsy();
    const preview = await piProtection(mintAuthoringGrant(V16).token, V16);
    expect(preview.refused).toBeFalsy();
    // A-N9 / A2 (3): Pi under an authoring grant stays unguarded.
    expect(preview.guard).toBeNull();
  });
});

/**
 * GTP fix-plan V1.1 A5 (M01 cache): a grant on a version that is superseded after it was
 * minted keeps working until its own `exp` (approved behaviour); an expired grant never does;
 * a learner document read is `private, no-store`.
 */
describe('A5: superseded grants until exp; learner reads are never cached', () => {
  async function supersede(target: GrantTarget) {
    await pool.query(`UPDATE teaching_package_versions SET status = 'superseded' WHERE id = $1`, [
      target.versionId,
    ]);
  }

  it('a pinned learner grant keeps reading its superseded version until exp', async () => {
    const cookie = grantCookie(mintLearnerGrant(PINNED));
    expect((await readDocument(PINNED, cookie)).status).toBe(200);
    await supersede(PINNED);
    const document = await readDocument(PINNED, cookie);
    expect(document.status).toBe(200);
    expect(document.headers.get('Cache-Control')).toBe('private, no-store');
    expect((await readScene(PINNED, cookie)).status).toBe(200);
  });

  it('a staff-preview grant on a superseded g5.v16 version keeps reading it until exp', async () => {
    const cookie = grantCookie(mintStaffPreviewGrant(V16));
    await supersede(V16);
    const document = await readDocument(V16, cookie);
    expect(document.status).toBe(200);
    expect(document.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('an expired learner grant reads nothing', async () => {
    const longAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
    const cookie = grantCookie(mintLearnerGrant(PINNED, { now: longAgo }));
    const document = await readDocument(PINNED, cookie);
    expect(document.status).not.toBe(200);
    expect(JSON.stringify(await document.json())).not.toContain('scene-1');
  });
});
