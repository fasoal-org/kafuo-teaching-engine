/**
 * GTP fix-plan V1.1 F7-followup (owner ruling: scope on the server). The TE web player
 * declares `reveal_v1` and `annotate_v1` on every learner read; the persistence route honours
 * them only when the learner grant's Teaching Model (A1a, `learnerGrantTeachingModel`) is
 * g5.v16, and drops them for any other version or one that cannot be resolved (fail closed).
 * Same rule on the document read and the per-scene read (both served by this route).
 *
 * Real persistence (PGlite), real grants (the Phase 0 fixture, disposable secret). No model,
 * grader, review or TTS call.
 */
import { randomUUID } from 'node:crypto';

import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
import type { AppStage } from '@/lib/document-store/persistence-types';
import { createOwnerBoundDocumentStore } from '@/lib/persistence/owner-bound-document-store';
import { insertVersion } from '@/lib/persistence/teaching-package';
import {
  TE_WEB_DOCUMENT_CAPABILITIES,
  TE_WEB_LEARNER_CAPABILITIES,
} from '@/lib/playback/attempt-hold';
import { clearLearnerAudienceCacheForTests } from '@/lib/server/teaching-package/learner-audience';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import { teachingPackageStageGuardFence } from '@/lib/server/teaching-package/stage-guard';
import { resetLearnerAccessCacheForTests } from '@/lib/server/tutor/learner-access';
import type { AppScene } from '@/lib/types/stage';
import { makeDocument, makeSlideScene } from '../agent-runtime/_stage-fixtures';
import {
  grantCookie,
  mintLearnerGrant,
  mintStaffPreviewGrant,
  useDisposableGrantSecret,
  type GrantTarget,
} from '../../e2e/fixtures/signed-grants';

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const TENANT = 'tenant-f7';
const V16: GrantTarget = { tenantId: TENANT, versionId: 'tpv-f7-v16', stageId: 'stage-f7-v16' };
const PINNED: GrantTarget = { tenantId: TENANT, versionId: 'tpv-f7-v15', stageId: 'stage-f7-v15' };
const UNRESOLVED: GrantTarget = {
  tenantId: TENANT,
  versionId: 'tpv-f7-unresolved',
  stageId: 'stage-f7-unresolved',
};

/** The declarations as they were before this change (today's TE web reads). */
const PREVIOUS_DOCUMENT_CAPABILITIES =
  'activity_v1,pause_v1,typed_answer_v1,activity_conditional_v1,mark_until_v1';
const PREVIOUS_LEARNER_CAPABILITIES =
  'attempt_release_v1,activity_v1,pause_v1,typed_answer_v1,activity_conditional_v1,mark_until_v1';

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

/** A plain (non-held) slide with one reveal and one annotate between two speeches. */
function markedScene(stageId: string): AppScene {
  const scene = makeSlideScene('scene-1', stageId, 1);
  const content = scene.content as { canvas: { elements: unknown[] } };
  content.canvas.elements = [
    {
      id: 'el-eq',
      type: 'text',
      content: '<p>2 + 3 = 5</p>',
      defaultFontName: 'Inter',
      defaultColor: '#111827',
      left: 10,
      top: 10,
      width: 300,
      height: 60,
      rotate: 0,
    },
    {
      id: 'el-step',
      type: 'text',
      content: '<p>الخطوة الثانية</p>',
      defaultFontName: 'Inter',
      defaultColor: '#111827',
      left: 10,
      top: 100,
      width: 300,
      height: 60,
      rotate: 0,
    },
  ];
  return {
    ...scene,
    actions: [
      { id: 's0', type: 'speech', text: 'نبدأ بالمعادلة.' },
      { id: 'an1', type: 'annotate', elementId: 'el-eq', mark: 'circle' },
      { id: 'rv1', type: 'reveal', elementIds: ['el-step'] },
      { id: 's1', type: 'speech', text: 'وهذه الخطوة الثانية.' },
    ],
  } as AppScene;
}

beforeEach(async () => {
  vi.resetModules();
  vi.unstubAllEnvs();
  restoreSecret = useDisposableGrantSecret().restore;
  resetLearnerAccessCacheForTests();
  clearLearnerAudienceCacheForTests();
  vi.stubEnv('DATABASE_URL', `postgres://gtp11-f7-${randomUUID()}`);
  vi.stubEnv('ASSET_S3_BUCKET', '');
  vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'gtp11-f7-service-key');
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
    [UNRESOLVED, 'g5.v15'],
  ] as const) {
    await store.saveDocument(
      makeDocument(target.stageId, `F7 ${model}`, [markedScene(target.stageId)]),
    );
    await insertVersion(pool as never, {
      id: target.versionId,
      aggregate: {
        tenantId: TENANT,
        learningItem: { type: 'lesson', id: `li-${target.versionId}` },
      },
      version: 1,
      status: 'approved',
      currentStageId: target.stageId,
      teachingModel: { key: 'g5', version: model },
      now: 1,
    });
  }
  // A version whose Teaching Model cannot be resolved (no recorded version).
  await pool.query(
    `UPDATE teaching_package_versions SET teaching_model_version = '' WHERE id = $1`,
    [UNRESOLVED.versionId],
  );
});

afterEach(async () => {
  restoreSecret();
  vi.unstubAllEnvs();
  await pool.end();
});

async function readPath(path: string, cookie: string, capabilities: string) {
  const { handlePersistenceRequest } = await import('@/app/api/persistence/[...path]/route');
  return handlePersistenceRequest(
    new Request(`http://localhost/api/persistence${path}`, {
      headers: { cookie, 'x-kafuo-client-capabilities': capabilities },
    }),
    { poolFactory: () => pool as never },
  );
}
const readDocument = (target: GrantTarget, cookie: string, capabilities: string) =>
  readPath(`/documents/${target.stageId}`, cookie, capabilities);
const readScene = (target: GrantTarget, cookie: string, capabilities: string) =>
  readPath(`/documents/${target.stageId}/scenes/scene-1`, cookie, capabilities);

type SceneBody = { actions?: Array<{ id: string; type: string }> };
const actionIdsOfDocument = async (response: Response) =>
  (((await response.json()) as { scenes: SceneBody[] }).scenes[0]!.actions ?? []).map((a) => a.id);
const actionIdsOfScene = async (response: Response) =>
  (((await response.json()) as SceneBody).actions ?? []).map((a) => a.id);

describe('F7-followup: reveal/annotate are honoured only under a g5.v16 learner grant', () => {
  it('g5.v16 (staff preview) + the tokens: reveal and annotate are delivered (document and scene)', async () => {
    const cookie = grantCookie(mintStaffPreviewGrant(V16));
    const document = await readDocument(V16, cookie, TE_WEB_DOCUMENT_CAPABILITIES);
    expect(document.status).toBe(200);
    expect(await actionIdsOfDocument(document)).toEqual(['s0', 'an1', 'rv1', 's1']);
    const scene = await readScene(V16, cookie, TE_WEB_LEARNER_CAPABILITIES);
    expect(scene.status).toBe(200);
    expect(await actionIdsOfScene(scene)).toEqual(['s0', 'an1', 'rv1', 's1']);
  });

  it('g5.v16 without the tokens: still stripped (a declaration is required)', async () => {
    const cookie = grantCookie(mintStaffPreviewGrant(V16));
    const document = await readDocument(V16, cookie, PREVIOUS_DOCUMENT_CAPABILITIES);
    expect(await actionIdsOfDocument(document)).toEqual(['s0', 's1']);
  });

  it('g5.v15 + the same tokens: the projection is byte-identical to today', async () => {
    const cookie = grantCookie(mintLearnerGrant(PINNED));
    const today = await readDocument(PINNED, cookie, PREVIOUS_DOCUMENT_CAPABILITIES);
    const now = await readDocument(PINNED, cookie, TE_WEB_DOCUMENT_CAPABILITIES);
    expect(now.status).toBe(200);
    const todayText = await today.text();
    expect(await now.text()).toBe(todayText);
    expect(todayText).not.toContain('"annotate"');
    expect(todayText).not.toContain('"reveal"');
    const sceneToday = await readScene(PINNED, cookie, PREVIOUS_LEARNER_CAPABILITIES);
    const sceneNow = await readScene(PINNED, cookie, TE_WEB_LEARNER_CAPABILITIES);
    expect(sceneNow.status).toBe(200);
    const sceneTodayText = await sceneToday.text();
    expect(await sceneNow.text()).toBe(sceneTodayText);
    expect(sceneTodayText).not.toContain('"annotate"');
    expect(sceneTodayText).not.toContain('"reveal"');
  });

  it('a Teaching Model that cannot be resolved drops them (fail closed)', async () => {
    const cookie = grantCookie(mintLearnerGrant(UNRESOLVED));
    const document = await readDocument(UNRESOLVED, cookie, TE_WEB_DOCUMENT_CAPABILITIES);
    expect(document.status).toBe(200);
    expect(await actionIdsOfDocument(document)).toEqual(['s0', 's1']);
    const scene = await readScene(UNRESOLVED, cookie, TE_WEB_LEARNER_CAPABILITIES);
    expect(scene.status).toBe(200);
    expect(await actionIdsOfScene(scene)).toEqual(['s0', 's1']);
  });
});
