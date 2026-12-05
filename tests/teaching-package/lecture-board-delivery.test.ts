/**
 * Lecture whiteboard plan rev 4 §5.8 (owner D-5): a LEARNER grant reads every scene
 * without its `wb_*` Actions and with the same speech, in the same order; editor
 * grants read the Stage unchanged; a Stage without board Actions reads as before.
 */
import { randomUUID } from 'node:crypto';

import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
import { createOwnerBoundDocumentStore } from '@/lib/persistence/owner-bound-document-store';
import { insertVersion } from '@/lib/persistence/teaching-package';
import {
  buildEditorGrantPayload,
  grantCookieValueForRedeem,
} from '@/lib/server/teaching-package/editor-grant';
import {
  withoutLectureBoard,
  withoutLectureBoardDelivery,
} from '@/lib/server/teaching-package/lecture-board-delivery';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import { teachingPackageStageGuardFence } from '@/lib/server/teaching-package/stage-guard';
import type { AppScene } from '@/lib/types/stage';
import type { AppStage } from '@/lib/document-store/persistence-types';
import { makeDocument, makeSlideScene } from '../agent-runtime/_stage-fixtures';

const STAGE = 'stage-board';
const BOARD_ACTIONS = [
  { id: 'cue', type: 'spotlight', elementId: 'rule' },
  { id: 'intro', type: 'speech', text: 'intro' },
  { id: 'action_open', type: 'wb_open' },
  { id: 'action_d1', type: 'wb_draw_text', elementId: 'wb_1', content: 'x = 0', x: 60, y: 40 },
  { id: 'step-1', type: 'speech', text: 'When x is zero, y is eight.' },
  { id: 'action_d2', type: 'wb_draw_latex', elementId: 'wb_2', latex: 'y = 8', x: 60, y: 120 },
  { id: 'step-2', type: 'speech', text: 'So the point is zero, eight.' },
  { id: 'action_clear', type: 'wb_clear' },
  { id: 'action_close', type: 'wb_close' },
  { id: 'after', type: 'speech', text: 'after' },
];
const speechIds = ['intro', 'step-1', 'step-2', 'after'];

const boardScene = (): AppScene =>
  ({ ...makeSlideScene('scene-1', STAGE, 1), actions: BOARD_ACTIONS }) as unknown as AppScene;
const plainScene = (): AppScene =>
  ({
    ...makeSlideScene('scene-2', STAGE, 2),
    actions: [{ id: 'only', type: 'speech', text: 'no board here' }],
  }) as unknown as AppScene;

describe('withoutLectureBoard', () => {
  it('removes every wb_* Action and keeps every other Action, in order, as stored', () => {
    const scene = boardScene();
    const read = withoutLectureBoard(scene);
    expect(read.actions!.map((action) => action.id)).toEqual(['cue', ...speechIds]);
    expect(read.actions![1]).toBe(scene.actions![1]);
    expect(scene.actions).toHaveLength(BOARD_ACTIONS.length);
  });

  it('returns the same object for a scene or a document without board Actions', () => {
    const scene = plainScene();
    expect(withoutLectureBoard(scene)).toBe(scene);
    const document = { stage: { id: STAGE }, scenes: [scene] };
    expect(withoutLectureBoardDelivery(document)).toBe(document);
    expect(withoutLectureBoardDelivery(null)).toBeNull();
  });
});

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

function grantCookie(
  capability: 'read' | 'write',
  purpose: 'edit' | 'preview' | 'learner',
): string {
  const { token } = buildEditorGrantPayload({
    tenantId: 'tenant-test',
    versionId: 'tpv-board',
    stageId: STAGE,
    capability,
    purpose,
  });
  return `teaching_package_grant=${encodeURIComponent(
    grantCookieValueForRedeem(new Headers(), token, STAGE),
  )}`;
}

describe('the persistence route reads a board Stage per grant', () => {
  let pool: PGlitePool;

  beforeEach(async () => {
    vi.resetModules();
    vi.unstubAllEnvs();
    vi.stubEnv('DATABASE_URL', `postgres://lecture-board-${randomUUID()}`);
    vi.stubEnv('ASSET_S3_BUCKET', '');
    vi.stubEnv('OPENMAIC_AGENT_RUNTIME_ENABLED', 'true');
    vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'lecture-board-key');
    const db = new PGlite();
    await db.waitReady;
    pool = new PGlitePool(db);
    const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
    await getServerPersistenceProvider(process.env.DATABASE_URL!, () => pool as never);
    await createOwnerBoundDocumentStore<AppScene, AppStage>({
      pool,
      ownerId: TEACHING_PACKAGE_STAGE_OWNER,
      validateScene: validateAppScene,
      validateStage: validateAppStage,
      mutationFence: teachingPackageStageGuardFence(),
    }).saveDocument(makeDocument(STAGE, 'Board lesson', [boardScene(), plainScene()]));
    await insertVersion(pool as never, {
      id: 'tpv-board',
      aggregate: { tenantId: 'tenant-test', learningItem: { type: 'lesson', id: 'li-board' } },
      version: 1,
      status: 'draft',
      currentStageId: STAGE,
      teachingModel: { key: 'g5', version: 'g5.v11' },
      now: 1,
    });
  });

  afterEach(async () => {
    await pool.end();
    vi.unstubAllEnvs();
  });

  async function read(path: string, cookie: string) {
    const { handlePersistenceRequest } = await import('@/app/api/persistence/[...path]/route');
    const response = await handlePersistenceRequest(
      new Request(`http://localhost/api/persistence${path}`, { headers: { cookie } }),
      { poolFactory: () => pool as never },
    );
    expect(response.status).toBe(200);
    return response.json();
  }

  it('gives a learner no wb_* Action and the same speech ids; editors read it unchanged', async () => {
    const learner = await read(`/documents/${STAGE}`, grantCookie('read', 'learner'));
    const ids = (scene: { actions: Array<{ id: string; type: string }> }) =>
      scene.actions.map((action) => action.id);
    expect(ids(learner.scenes[0])).toEqual(['cue', ...speechIds]);
    expect(JSON.stringify(learner)).not.toContain('"wb_');

    for (const cookie of [grantCookie('read', 'preview'), grantCookie('write', 'edit')]) {
      const editor = await read(`/documents/${STAGE}`, cookie);
      expect(editor.scenes[0].actions).toEqual(BOARD_ACTIONS);
      // A scene without board Actions reads byte-identical for both grants.
      expect(JSON.stringify(learner.scenes[1])).toBe(JSON.stringify(editor.scenes[1]));
    }

    const scene = await read(`/documents/${STAGE}/scenes/scene-1`, grantCookie('read', 'learner'));
    expect(ids(scene)).toEqual(['cue', ...speechIds]);
  });
});
