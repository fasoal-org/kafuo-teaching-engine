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
  EXPANDABLE_LECTURE_BOARD_RUNTIME,
  LECTURE_BOARD_CAPABILITY,
  LECTURE_BOARD_RUNTIME_HEADER,
  withoutLectureBoard,
  withoutLectureBoardDelivery,
  withoutVisualValidation,
  withoutVisualValidationDelivery,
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

/**
 * Vertical expandable whiteboard, plan §4.10: the strip has two steps. Step one removes the
 * reviewer's verdict (`visualValidation`) and is taken for every learner read; step two
 * removes the `wb_*` Actions and is skipped for the one read the delivery predicate names.
 * `withoutLectureBoard` still takes both at once, byte for byte.
 */
describe('the two steps of the strip', () => {
  const VERDICT = { board: { outcome: 'corrected', codes: ['WB_X'], validator: 'v1' } };
  const verdictScene = () =>
    ({ ...boardScene(), visualValidation: VERDICT }) as unknown as AppScene & {
      visualValidation?: unknown;
    };

  /** `withoutLectureBoard` as it was before the strip was split, kept here as the reference. */
  function before<T extends { actions?: unknown }>(scene: T): T {
    const isBoard = (action: unknown) =>
      typeof action === 'object' &&
      action !== null &&
      typeof (action as { type?: unknown }).type === 'string' &&
      ((action as { type: string }).type as string).startsWith('wb_');
    const actions = scene.actions;
    const hasBoard = Array.isArray(actions) && actions.some(isBoard);
    const hasVerdict =
      typeof scene === 'object' &&
      scene !== null &&
      !Array.isArray(scene) &&
      'visualValidation' in scene;
    if (!hasBoard && !hasVerdict) return scene;
    const copy: Record<string, unknown> = { ...scene };
    if (hasVerdict) delete copy.visualValidation;
    if (hasBoard) copy.actions = (actions as unknown[]).filter((action) => !isBoard(action));
    return copy as T;
  }

  it('names the capability and the response header', () => {
    expect(LECTURE_BOARD_CAPABILITY).toBe('lecture_board_v1');
    expect(LECTURE_BOARD_RUNTIME_HEADER).toBe('x-kafuo-lecture-board-runtime');
    expect(EXPANDABLE_LECTURE_BOARD_RUNTIME).toBe('expandable');
  });

  it('step one alone removes the verdict and keeps every Action as stored', () => {
    const scene = verdictScene();
    const read = withoutVisualValidation(scene);
    expect(read).not.toHaveProperty('visualValidation');
    // The SAME action list: the board is not copied, filtered or reordered.
    expect(read.actions).toBe(scene.actions);
    expect(read.actions).toEqual(BOARD_ACTIONS);
    // Every other field of the scene is as stored, and the stored scene is not changed.
    const { visualValidation: _verdict, ...rest } = scene;
    expect(read).toEqual(rest);
    expect(scene.visualValidation).toBe(VERDICT);
  });

  it('step one returns the same object for a scene without a verdict', () => {
    const board = boardScene();
    expect(withoutVisualValidation(board)).toBe(board);
    const plain = plainScene();
    expect(withoutVisualValidation(plain)).toBe(plain);
  });

  it('step one on a documents GET body: a whole document, one scene, and anything else', () => {
    const scenes = [verdictScene(), plainScene()];
    const document = { stage: { id: STAGE, visualValidation: 'not a scene' }, scenes };
    const read = withoutVisualValidationDelivery(document) as typeof document;
    expect(read.scenes[0]).not.toHaveProperty('visualValidation');
    expect(read.scenes[0]!.actions).toEqual(BOARD_ACTIONS);
    expect(read.scenes[1]).toBe(scenes[1]);
    expect(read.stage).toBe(document.stage);

    const single = withoutVisualValidationDelivery(verdictScene()) as AppScene;
    expect(single).not.toHaveProperty('visualValidation');
    expect(single.actions).toEqual(BOARD_ACTIONS);

    const clean = { stage: { id: STAGE }, scenes: [boardScene(), plainScene()] };
    expect(withoutVisualValidationDelivery(clean)).toBe(clean);
    expect(withoutVisualValidationDelivery(null)).toBeNull();
    expect(withoutVisualValidationDelivery('text')).toBe('text');
  });

  it('`withoutLectureBoard` is byte for byte what it was: both steps, in one read', () => {
    const scenes = [
      verdictScene(),
      boardScene(),
      { ...plainScene(), visualValidation: VERDICT },
      plainScene(),
      { id: 'no-actions', visualValidation: VERDICT },
      { id: 'odd', actions: 'not a list', visualValidation: VERDICT },
    ];
    for (const scene of scenes) {
      const now = withoutLectureBoard(scene as { actions?: unknown });
      const then = before(scene as { actions?: unknown });
      // The same bytes, in the same key order.
      expect(JSON.stringify(now)).toBe(JSON.stringify(then));
      // And the same object when nothing is removed.
      expect(now === scene).toBe(then === scene);
    }
    const document = { stage: { id: STAGE }, scenes };
    expect(JSON.stringify(withoutLectureBoardDelivery(document))).toBe(
      JSON.stringify({ ...document, scenes: scenes.map((scene) => before(scene)) }),
    );
  });

  it('both steps together are the full strip: step one, then the board removed', () => {
    const scene = verdictScene();
    const full = withoutLectureBoard(scene);
    const stepOne = withoutVisualValidation(scene);
    expect(full).toEqual({
      ...stepOne,
      actions: (stepOne.actions as Array<{ type: string }>).filter(
        (action) => !action.type.startsWith('wb_'),
      ),
    });
    expect(JSON.stringify(full)).not.toContain('"wb_');
    expect(full).not.toHaveProperty('visualValidation');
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
