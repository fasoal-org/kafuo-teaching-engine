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
  sceneRev,
  withExpectedSceneRevs,
} from '@/lib/persistence/scene-revision-registry';
import { insertAttempt, insertVersion, readVersionById } from '@/lib/persistence/teaching-package';
import {
  buildEditorGrantPayload,
  grantCookieValueForRedeem,
} from '@/lib/server/teaching-package/editor-grant';
import { settledBoardScene } from '@/lib/server/teaching-package/lecture-board-validation-fence';
import {
  boardDerivedValidation,
  boardValidationInputDigest,
} from '@/lib/server/teaching-package/lecture-board-validation-screen';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import { teachingPackageStageGuardFence } from '@/lib/server/teaching-package/stage-guard';
import type { AppScene, SceneVisualValidation } from '@/lib/types/stage';

/**
 * The board validation of an authorized edit (`lecture-board-validation-fence.ts`).
 *
 * A person who edits a stored board changes what generation validated. On a g5.v16 package
 * stage the write itself validates the scene as it is finally stored, inside its
 * transaction: the board-derived part of `visualValidation` is always the server's own
 * answer for the stored actions, whatever the client sent. A board in the legacy format
 * before and after the write keeps today's behaviour, byte for byte.
 *
 * Production wiring: the real `HttpDocumentStore` against the real persistence route over
 * PGlite under a real write grant, and the guarded single-scene write of the server paths.
 */

class PGlitePool {
  readonly statements: string[] = [];
  constructor(readonly db: PGlite) {}
  async query(text: string, params?: unknown[]) {
    this.statements.push(text);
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

type Action = Record<string, unknown>;
const TENANT = 'tenant-board';
const V16 = { key: 'g5', version: 'g5.v16' };
const V15 = { key: 'g5', version: 'g5.v15' };
const NOW = 1_785_900_000_000;
const SCENE = 'scene-board';
const OTHER = 'scene-other';

const formula = (id: string, latex: string, y: number, extra: Action = {}): Action => ({
  id: `a-${id}`,
  type: 'wb_draw_latex',
  elementId: id,
  groupId: 'wbg_1',
  latex,
  x: 60,
  y,
  width: 400,
  height: 80,
  ...extra,
});
const text = (id: string, content: string, y: number): Action => ({
  id: `a-${id}`,
  type: 'wb_draw_text',
  elementId: id,
  groupId: 'wbg_1',
  content,
  x: 60,
  y,
  width: 400,
  height: 100,
  fontSize: 18,
});
const say = (id: string, spoken = 'نشرح هذه الخطوة.'): Action => ({
  id,
  type: 'speech',
  text: spoken,
});
const board = (steps: Action[]): Action[] => [
  { id: 'open', type: 'wb_open' },
  ...steps,
  { id: 'clear', type: 'wb_clear' },
  { id: 'close', type: 'wb_close' },
];
const withoutGroups = (actions: Action[]): Action[] =>
  actions.map(({ groupId: _groupId, ...rest }) => rest);

function sceneOf(stageId: string, id: string, order: number, actions: Action[]): AppScene {
  return {
    id,
    stageId,
    order,
    title: 'شريحة اللوح',
    type: 'slide',
    createdAt: NOW,
    updatedAt: NOW,
    content: {
      type: 'slide',
      canvas: {
        id: `canvas-${id}`,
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
    actions,
  } as unknown as AppScene;
}

/** A clean board of two formulas, in the expandable format. */
const CLEAN = () =>
  board([formula('wb_1', 'y = 2x + 1', 40), say('s1'), formula('wb_2', 'y = 5', 140), say('s2')]);
/** A text board spoken whole: its standalone state is `complete`. */
const SPOKEN = () =>
  board([
    text('wb_1', 'الميل يساوي ٢', 40),
    say('s1', 'نبدأ بالقاعدة: الميل يساوي ٢.'),
    text('wb_2', 'المقطع يساوي ٣', 140),
    say('s2', 'ثم المقطع يساوي ٣.'),
  ]);

const changed = (actions: Action[], id: string, change: (action: Action) => Action): Action[] =>
  actions.map((action) => (action.elementId === id || action.id === id ? change(action) : action));

describe('board validation on an authorized edit (g5.v16, expandable-format boards)', () => {
  let pool: PGlitePool;
  let cookie = '';
  let store: HttpDocumentStore<AppScene, AppStage>;
  let fetchImpl: typeof fetch;
  let lastStatus = 0;
  let lastBody = '';
  let counter = 0;

  beforeEach(async () => {
    vi.resetModules();
    vi.unstubAllEnvs();
    vi.stubEnv('DATABASE_URL', `postgres://board-${randomUUID()}`);
    vi.stubEnv('ASSET_S3_BUCKET', '');
    vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'board-key');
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
        lastBody = response.status >= 400 ? await response.clone().text() : '';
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

  /** What generation stores: the scene with the record of its own validation. */
  const generated = (scene: AppScene, model = V16): AppScene => {
    const record = boardDerivedValidation({ scene, teachingModel: model, subjectCode: 'MATH' });
    return Object.keys(record).length > 0
      ? ({ ...scene, visualValidation: record } as AppScene)
      : scene;
  };

  async function seedDraft(
    actions: Action[],
    options: { model?: typeof V16; record?: SceneVisualValidation | 'generated' | 'none' } = {},
  ): Promise<{ stageId: string; versionId: string }> {
    counter += 1;
    const model = options.model ?? V16;
    const stageId = `stage-board-${counter}`;
    const versionId = `tpv-board-${counter}`;
    const attemptId = `tpa-board-${counter}`;
    const learningItem = { type: 'lesson' as const, id: `li-board-${counter}` };
    const plain = sceneOf(stageId, SCENE, 1, actions);
    const record = options.record ?? 'generated';
    const scene =
      record === 'generated'
        ? generated(plain, model)
        : record === 'none'
          ? plain
          : ({ ...plain, visualValidation: record } as AppScene);
    const other = sceneOf(stageId, OTHER, 2, [say('other-1', 'شريحة بلا لوح.')]);
    await serverStore().saveDocument({
      stage: {
        id: stageId,
        name: 'board',
        language: 'ar',
        subjectCode: 'MATH',
        createdAt: NOW,
        updatedAt: NOW,
      } as AppStage,
      scenes: [scene, other],
      outline: {
        outlines: [],
        requirement: 'board',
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
      teachingModel: model,
      now: 1,
    });
    await insertAttempt(pool as never, {
      id: attemptId,
      aggregate: { tenantId: TENANT, learningItem },
      kind: 'initial',
      status: 'succeeded',
      requestedByActorRef: 'actor-board',
      teachingModel: model,
      inputSnapshot: {
        learningItem,
        teachingModel: model,
        learningObjectives: [],
        contentUnitRefs: [],
        sourceRefs: [],
        generationContext: {},
        generationOptions: {},
        requirementDigest: '0'.repeat(64),
        requirementPreview: 'board',
        pdfContentSummary: null,
        requestedAt: 1,
        subjectCode: 'MATH',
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
  async function stored(stageId: string, sceneId = SCENE) {
    const result = await pool.query(
      'SELECT data FROM document_scenes WHERE stage_id = $1 AND id = $2',
      [stageId, sceneId],
    );
    const row = result.rows[0] as { data: unknown } | undefined;
    if (!row) return null;
    return (typeof row.data === 'string' ? JSON.parse(row.data) : row.data) as Omit<
      AppScene,
      'actions'
    > & { actions: Action[] };
  }

  const digestOf = (scene: { id: string; actions?: unknown }, model = V16) =>
    boardValidationInputDigest({
      sceneId: scene.id,
      teachingModel: model,
      actions: (scene.actions ?? []) as unknown[],
    });

  /** The current warnings of the version, as the resolve read gives them (a pure read). */
  async function warnings(versionId: string): Promise<[string, string | undefined][]> {
    const { resolveVersionWarnings } =
      await import('@/lib/server/teaching-package/gate-warning-sources');
    const version = await readVersionById(pool as never, versionId);
    const resolved = await resolveVersionWarnings(pool as never, version!, []);
    return resolved
      .filter((warning) => warning.gate === 'submit')
      .map((warning) => [warning.code, warning.scope.key]);
  }

  const sceneEvents = async (sceneId = SCENE) => {
    const result = await pool.query(
      `SELECT payload->>'change' AS change FROM teaching_package_webhook_deliveries
        WHERE event_type = 'teaching_package.scene_changed' AND payload->>'sceneId' = $1`,
      [sceneId],
    );
    return (result.rows as { change: string }[]).map((row) => row.change);
  };

  /** `visualValidation: null` in `extra`: the client sends the scene without its record. */
  const editScene = async (
    stageId: string,
    actions: Action[],
    extra: Record<string, unknown> = {},
  ) => {
    const document = await open(stageId);
    const scene = document.scenes.find((entry) => entry.id === SCENE)! as AppScene;
    const { visualValidation: record, ...rest } = { ...scene, actions, ...extra } as Record<
      string,
      unknown
    >;
    await store.putScene(
      stageId,
      (record === null || record === undefined
        ? rest
        : { ...rest, visualValidation: record }) as unknown as AppScene,
    );
    return scene;
  };

  // -- adding and removing a fault ------------------------------------------------------

  it('an edit that adds an overlap is recorded when it is saved, and Submit asks about it', async () => {
    const { stageId, versionId } = await seedDraft(CLEAN());
    expect(await warnings(versionId)).toEqual([]);

    // The second formula is dragged onto the first.
    await editScene(
      stageId,
      changed(CLEAN(), 'wb_2', (action) => ({ ...action, y: 60 })),
    );
    expect(lastStatus).toBeLessThan(300);

    const after = (await stored(stageId))!;
    expect(after.actions.find((action) => action.elementId === 'wb_2')).toMatchObject({ y: 60 });
    expect(after.visualValidation!.board).toMatchObject({
      outcome: 'flagged',
      codes: ['WB_LAYOUT_OVERLAP'],
    });
    expect(after.visualValidation!.boardStandalone!.inputDigest).toBe(digestOf(after));
    expect(await warnings(versionId)).toEqual([['LECTURE_BOARD_UNVERIFIED', `${SCENE}:board`]]);

    // The revision the client was told is the revision of the bytes finally stored, so
    // its next save is accepted. One change was announced for the scene, not two.
    const manifest = await fetchSceneRevisions(stageId, fetchImpl);
    expect(sceneRev(stageId, SCENE)).toBe(manifestSceneRevs(manifest!)[SCENE]);
    expect(await sceneEvents()).toEqual(['edited']);

    // The person moves it back: the record and the warning go with the fault.
    await editScene(stageId, CLEAN());
    expect(lastStatus).toBeLessThan(300);
    expect((await stored(stageId))!.visualValidation).toEqual({
      boardStandalone: {
        state: 'unknown',
        codes: ['WB_STANDALONE_NOT_TEXT_ONLY'],
        inputDigest: digestOf((await stored(stageId))!),
      },
    });
    expect(await warnings(versionId)).toEqual([]);
  });

  it('an edit that leaves a reference dangling is flagged; restoring its target clears it', async () => {
    const withReference = (target: string) =>
      board([
        formula('wb_1', 'y = 2x + 1', 40),
        say('s1'),
        formula('wb_2', 'y = 5', 140),
        { id: 'r1', type: 'wb_refer', elementIds: [target] },
        say('s2'),
      ]);
    const { stageId, versionId } = await seedDraft(withReference('wb_1'));
    expect(await warnings(versionId)).toEqual([]);

    // The drawing the reference names is deleted from the board.
    await editScene(
      stageId,
      withReference('wb_1').filter((action) => action.elementId !== 'wb_1'),
    );
    const after = (await stored(stageId))!;
    expect(after.visualValidation!.board!.codes).toEqual(['WB_REFER_TARGET_INVALID']);
    // The pre-flight finds the same drawing in the same class: the checker's own entry
    // holds it, so the board warning asks and the render warning is not raised twice.
    expect(after.visualValidation!.boardPreflight).toEqual({
      findings: [{ code: 'WB_PREFLIGHT_REFER_MISSING', elementIds: ['wb_1'] }],
    });
    expect(await warnings(versionId)).toEqual([['LECTURE_BOARD_UNVERIFIED', `${SCENE}:board`]]);

    await editScene(stageId, withReference('wb_1'));
    expect((await stored(stageId))!.visualValidation).not.toHaveProperty('board');
    expect((await stored(stageId))!.visualValidation).not.toHaveProperty('boardPreflight');
    expect(await warnings(versionId)).toEqual([]);
  });

  it('an edit that breaks a formula raises the render warning; correcting it clears it', async () => {
    const { stageId, versionId } = await seedDraft(CLEAN());
    await editScene(
      stageId,
      changed(CLEAN(), 'wb_2', (action) => ({ ...action, latex: 'x = \\notacommand{2}' })),
    );
    expect((await stored(stageId))!.visualValidation!.boardPreflight).toEqual({
      findings: [{ code: 'WB_LATEX_RENDER_FAILED', elementIds: ['wb_2'] }],
    });
    expect(await warnings(versionId)).toEqual([
      ['LECTURE_BOARD_RENDER_DEFECT', `${SCENE}:board-render`],
    ]);
    await editScene(stageId, CLEAN());
    expect(await warnings(versionId)).toEqual([]);
  });

  // -- the checked input is read whole -----------------------------------------------------

  it('an edit past the 500th character of a long formula is validated when it is saved', async () => {
    const long = `x = 1111${' + 1'.repeat(128)}`;
    expect([...long]).toHaveLength(520);
    const withFormula = (latex: string) => board([formula('wb_1', latex, 40), say('s1')]);
    const { stageId, versionId } = await seedDraft(withFormula(long));
    const before = (await stored(stageId))!;
    expect(before.visualValidation).not.toHaveProperty('boardPreflight');
    expect(await warnings(versionId)).toEqual([]);

    // The first 520 characters are untouched; a command that does not render is appended.
    await editScene(stageId, withFormula(`${long} + \\notacommand{2}`));
    expect(lastStatus).toBeLessThan(300);
    const after = (await stored(stageId))!;
    expect(after.visualValidation!.boardPreflight).toEqual({
      findings: [{ code: 'WB_LATEX_RENDER_FAILED', elementIds: ['wb_1'] }],
    });
    expect(after.visualValidation!.boardStandalone!.inputDigest).toBe(digestOf(after));
    expect(after.visualValidation!.boardStandalone!.inputDigest).not.toBe(
      before.visualValidation!.boardStandalone!.inputDigest,
    );
    expect(await warnings(versionId)).toEqual([
      ['LECTURE_BOARD_RENDER_DEFECT', `${SCENE}:board-render`],
    ]);
  });

  it('a long text that was spoken whole, changed after its 500th character, loses its `complete`', async () => {
    const long = 'كلمة '.repeat(110).trim();
    expect([...long].length).toBeGreaterThan(500);
    const withText = (content: string) => board([text('wb_1', content, 40), say('s1', long)]);
    const { stageId } = await seedDraft(withText(long));
    expect((await stored(stageId))!.visualValidation!.boardStandalone!.state).toBe('complete');

    await editScene(stageId, withText(`${long.slice(0, 540)}جديد`));
    expect(lastStatus).toBeLessThan(300);
    const after = (await stored(stageId))!;
    expect(after.visualValidation!.boardStandalone).toEqual({
      state: 'unknown',
      codes: ['WB_STANDALONE_TEXT_NOT_SPOKEN'],
      inputDigest: digestOf(after),
    });
  });

  it('a table of 80 rows, changed in its 70th row, is validated when it is saved', async () => {
    const withTable = (seventieth: string[]) =>
      board([
        {
          id: 'a-wb_1',
          type: 'wb_draw_table',
          elementId: 'wb_1',
          groupId: 'wbg_1',
          data: Array.from({ length: 80 }, (_unused, row) =>
            row === 69 ? seventieth : [`س${row}`, `ص${row}`],
          ),
          x: 60,
          y: 40,
          width: 400,
          height: 2880,
        },
        say('s1'),
      ]);
    const { stageId, versionId } = await seedDraft(withTable(['س69', 'ص69']));
    expect((await stored(stageId))!.visualValidation).not.toHaveProperty('boardPreflight');

    // The 70th row loses a cell: the player does not draw a table whose rows differ.
    await editScene(stageId, withTable(['س69']));
    expect(lastStatus).toBeLessThan(300);
    expect((await stored(stageId))!.visualValidation!.boardPreflight).toEqual({
      findings: [{ code: 'WB_PREFLIGHT_DRAWING_INVALID', elementIds: ['wb_1'] }],
    });
    expect(await warnings(versionId)).toEqual([
      ['LECTURE_BOARD_RENDER_DEFECT', `${SCENE}:board-render`],
    ]);
  });

  it('a previous record that cannot be read never fails the save: the board is recorded as not checked', async () => {
    // A legacy-format scene whose stored record holds an entry that is no entry. Nothing
    // checks the record of a legacy board, so this can be stored today.
    const malformed = {
      board: { outcome: 'flagged', codes: ['WB_X'], validator: 'v', evidence: [null] },
    } as unknown as SceneVisualValidation;
    const { stageId, versionId } = await seedDraft(withoutGroups(CLEAN()), { record: malformed });

    // The next save gives the board its group ids, so the fence validates it.
    await editScene(stageId, CLEAN());
    expect(lastStatus).toBeLessThan(300);
    const after = (await stored(stageId))!;
    expect(JSON.stringify(after.actions)).toContain('wbg_1');
    expect(after.visualValidation!.board).toEqual({
      outcome: 'unverified',
      codes: ['WB_SCREEN_INTERNAL'],
      validator: 'dg4-wp1@3',
    });
    expect(after.visualValidation!.boardStandalone).toEqual({
      state: 'unknown',
      codes: ['WB_STANDALONE_UNCHECKED'],
      inputDigest: digestOf(after),
    });
    expect(await warnings(versionId)).toEqual([['LECTURE_BOARD_UNVERIFIED', `${SCENE}:board`]]);

    // The record the server wrote is one it can read: the next edit is validated as usual.
    await editScene(
      stageId,
      changed(CLEAN(), 'wb_2', (action) => ({ ...action, y: 60 })),
    );
    expect(lastStatus).toBeLessThan(300);
    expect((await stored(stageId))!.visualValidation!.board).toMatchObject({
      outcome: 'flagged',
      codes: ['WB_LAYOUT_OVERLAP'],
    });
  });

  // -- what the client sends ------------------------------------------------------------

  it('the board-derived fields a client sends are discarded: a forged record is replaced by the server’s', async () => {
    const broken = changed(CLEAN(), 'wb_2', (action) => ({
      ...action,
      latex: 'x = \\notacommand{2}',
    }));
    const { stageId, versionId } = await seedDraft(broken);
    const before = (await stored(stageId))!;
    const forged: SceneVisualValidation = {
      boardStandalone: { state: 'complete', codes: [], inputDigest: digestOf(before) },
      boardPreflight: { findings: [] },
    };

    // Saved with nothing else changed, and again with the board changed.
    await editScene(stageId, broken, { visualValidation: forged });
    expect(lastStatus).toBeLessThan(300);
    expect((await stored(stageId))!.visualValidation).toEqual(before.visualValidation);
    await editScene(
      stageId,
      changed(broken, 'wb_1', (action) => ({ ...action, y: 44 })),
      { visualValidation: forged },
    );
    const after = (await stored(stageId))!;
    expect(after.visualValidation!.boardStandalone).toEqual({
      state: 'unknown',
      codes: ['WB_STANDALONE_NOT_TEXT_ONLY'],
      inputDigest: digestOf(after),
    });
    expect(after.visualValidation!.boardPreflight!.findings).toHaveLength(1);
    expect(await warnings(versionId)).toEqual([
      ['LECTURE_BOARD_RENDER_DEFECT', `${SCENE}:board-render`],
    ]);

    // A client that drops the record altogether changes nothing either.
    await editScene(stageId, after.actions, { visualValidation: null });
    expect((await stored(stageId))!.visualValidation).toEqual(after.visualValidation);
  });

  it('the rest of the record is not the board’s: a slide LaTeX flag is stored as it was written', async () => {
    const { stageId } = await seedDraft(CLEAN());
    const slideLatex = { codes: ['TEX_STRICT'], elementIds: ['e1'] };
    await editScene(
      stageId,
      changed(CLEAN(), 'wb_2', (action) => ({ ...action, y: 60 })),
      { visualValidation: { slideLatex } },
    );
    const after = (await stored(stageId))!;
    expect(after.visualValidation!.slideLatex).toEqual(slideLatex);
    expect(after.visualValidation!.board!.codes).toEqual(['WB_LAYOUT_OVERLAP']);
  });

  it('a stale server record is not reused: the next save of the scene validates the board again', async () => {
    // The stored record was made for another input (a generation step changed the
    // actions after the screen): its digest is not the stored scene's.
    const stale: SceneVisualValidation = {
      boardStandalone: { state: 'complete', codes: [], inputDigest: 'made-for-another-input' },
    };
    const overlapping = changed(CLEAN(), 'wb_2', (action) => ({ ...action, y: 60 }));
    const { stageId, versionId } = await seedDraft(overlapping, { record: stale });
    // The gate already validates it again, in memory, with no write.
    expect(await warnings(versionId)).toEqual([['LECTURE_BOARD_UNVERIFIED', `${SCENE}:board`]]);
    expect((await stored(stageId))!.visualValidation).toEqual(stale);

    // A save that changes nothing the check reads (the title) still settles the record.
    await editScene(stageId, overlapping, { title: 'عنوان جديد' });
    const after = (await stored(stageId))!;
    expect(after.title).toBe('عنوان جديد');
    expect(after.visualValidation!.board!.codes).toEqual(['WB_LAYOUT_OVERLAP']);
    expect(after.visualValidation!.boardStandalone!.inputDigest).toBe(digestOf(after));
  });

  // -- what does and does not run the check ----------------------------------------------

  it('a slide edit and an audio-only change keep the server’s record; a narration edit validates again', async () => {
    const { stageId } = await seedDraft(SPOKEN());
    const generatedRecord = (await stored(stageId))!.visualValidation!;
    expect(generatedRecord.boardStandalone!.state).toBe('complete');

    // The slide's title and canvas: nothing the board check reads.
    const scene = await editScene(stageId, SPOKEN(), { title: 'عنوان آخر' });
    expect(lastStatus).toBeLessThan(300);
    expect((await stored(stageId))!.visualValidation).toEqual(generatedRecord);
    await editScene(stageId, SPOKEN(), {
      content: {
        ...(scene.content as Record<string, unknown>),
        canvas: {
          ...(scene.content as unknown as { canvas: Record<string, unknown> }).canvas,
          elements: [
            {
              id: 't1',
              type: 'text',
              left: 10,
              top: 10,
              width: 200,
              height: 40,
              rotate: 0,
              content: '<p>نص</p>',
              defaultFontName: 'Arial',
              defaultColor: '#333333',
            },
          ],
        },
      },
    });
    expect(lastStatus).toBeLessThan(300);
    expect((await stored(stageId))!.visualValidation).toEqual(generatedRecord);

    // Narration audio: the same narration text, voiced.
    await editScene(
      stageId,
      SPOKEN().map((action) =>
        action.type === 'speech' ? { ...action, audioId: `tts_${String(action.id)}` } : action,
      ),
    );
    expect(lastStatus).toBeLessThan(300);
    const voiced = (await stored(stageId))!;
    expect(voiced.actions.filter((action) => action.audioId)).toHaveLength(2);
    expect(voiced.visualValidation).toEqual(generatedRecord);

    // The narration of a step: the text is no longer spoken whole, so the claim goes.
    await editScene(
      stageId,
      changed(SPOKEN(), 's2', (action) => ({ ...action, text: 'ثم ننتقل إلى التمرين.' })),
    );
    const respoken = (await stored(stageId))!;
    expect(respoken.visualValidation!.boardStandalone).toEqual({
      state: 'unknown',
      codes: ['WB_STANDALONE_TEXT_NOT_SPOKEN'],
      inputDigest: digestOf(respoken),
    });
  });

  it('a save of another slide, and a reorder of the document, do not touch the board’s record', async () => {
    const { stageId } = await seedDraft(SPOKEN());
    const record = (await stored(stageId))!.visualValidation;
    const from = pool.statements.length;

    const document = await open(stageId);
    const other = document.scenes.find((entry) => entry.id === OTHER)! as AppScene;
    await store.putScene(stageId, { ...other, title: 'تعديل' } as AppScene);
    expect(lastStatus).toBeLessThan(300);
    expect((await stored(stageId))!.visualValidation).toEqual(record);

    const reopened = await open(stageId);
    const reordered = [...reopened.scenes]
      .reverse()
      .map((entry, index) => ({ ...entry, order: index + 1 }));
    await store.saveDocument({ ...reopened, scenes: reordered } as never);
    expect(lastStatus).toBeLessThan(300);
    expect((await stored(stageId))!.visualValidation).toEqual(record);
    expect((await stored(stageId))!.order).toBe(2);
    // The fence wrote nothing of its own: every scene write of these saves is the store's.
    const fenceWrites = pool.statements
      .slice(from)
      .filter((statement) => statement.startsWith('UPDATE document_scenes SET data = $3::jsonb'));
    expect(fenceWrites).toEqual([]);
  });

  it('a whole-document save follows the same rules as a scene save', async () => {
    const { stageId, versionId } = await seedDraft(CLEAN());
    const document = await open(stageId);
    const scenes = document.scenes.map((entry) =>
      entry.id === SCENE
        ? ({
            ...entry,
            actions: changed(CLEAN(), 'wb_2', (action) => ({ ...action, y: 60 })),
            visualValidation: {
              boardStandalone: { state: 'complete', codes: [], inputDigest: 'forged' },
            },
          } as unknown as AppScene)
        : entry,
    );
    await store.saveDocument({ ...document, scenes } as never);
    expect(lastStatus).toBeLessThan(300);
    const after = (await stored(stageId))!;
    expect(after.visualValidation!.board!.codes).toEqual(['WB_LAYOUT_OVERLAP']);
    expect(after.visualValidation!.boardStandalone).toEqual({
      state: 'unknown',
      codes: ['WB_STANDALONE_NOT_TEXT_ONLY'],
      inputDigest: digestOf(after),
    });
    expect(await warnings(versionId)).toEqual([['LECTURE_BOARD_UNVERIFIED', `${SCENE}:board`]]);
    const manifest = await fetchSceneRevisions(stageId, fetchImpl);
    expect(sceneRev(stageId, SCENE)).toBe(manifestSceneRevs(manifest!)[SCENE]);
  });

  // -- leaving the expandable format ------------------------------------------------------

  it('removing the last group field leaves a legacy board: the expandable records are cleared and its geometry is still checked', async () => {
    const overlapping = changed(CLEAN(), 'wb_2', (action) => ({ ...action, y: 60 }));
    const { stageId, versionId } = await seedDraft(overlapping);
    expect((await stored(stageId))!.visualValidation).toHaveProperty('boardStandalone');

    // The client strips every group id, and the record with it.
    await editScene(stageId, withoutGroups(overlapping), { visualValidation: null });
    expect(lastStatus).toBeLessThan(300);
    const after = (await stored(stageId))!;
    expect(JSON.stringify(after.actions)).not.toContain('groupId');
    expect(after.visualValidation).not.toHaveProperty('boardStandalone');
    expect(after.visualValidation).not.toHaveProperty('boardPreflight');
    // Removing the format marker does not hide the overlap.
    expect(after.visualValidation!.board).toMatchObject({
      outcome: 'flagged',
      codes: ['WB_LAYOUT_OVERLAP'],
    });
    expect(await warnings(versionId)).toEqual([['LECTURE_BOARD_UNVERIFIED', `${SCENE}:board`]]);
  });

  it('removing the board itself clears every board-derived record', async () => {
    const broken = changed(CLEAN(), 'wb_2', (action) => ({
      ...action,
      latex: 'x = \\notacommand{2}',
      y: 60,
    }));
    const { stageId, versionId } = await seedDraft(broken);
    expect(await warnings(versionId)).toHaveLength(2);

    await editScene(stageId, [say('s1'), say('s2')]);
    expect(lastStatus).toBeLessThan(300);
    expect(await stored(stageId)).not.toHaveProperty('visualValidation');
    expect(await warnings(versionId)).toEqual([]);
  });

  it('a legacy board that gains group ids is validated as an expandable one, and its guard record is carried', async () => {
    const guard: SceneVisualValidation = {
      board: {
        outcome: 'partial',
        codes: ['WB_GUARD_PROJECTION'],
        validator: 'dg4-wp1@3',
        evidence: [
          {
            source: 'guard',
            code: 'WB_GUARD_PROJECTION',
            rule: 'latex.grammar',
            reason: 'The formula is outside the board grammar.',
            actionType: 'wb_draw_latex',
            elementId: 'wb_9',
            original: { latex: 'x' },
            outcome: 'removed',
            revalidation: 'pass',
          },
        ],
      },
    };
    const { stageId, versionId } = await seedDraft(withoutGroups(CLEAN()), { record: guard });
    await editScene(stageId, CLEAN());
    expect(lastStatus).toBeLessThan(300);
    const after = (await stored(stageId))!;
    expect(after.visualValidation!.boardStandalone!.inputDigest).toBe(digestOf(after));
    expect(after.visualValidation!.board).toMatchObject({
      outcome: 'partial',
      codes: ['WB_GUARD_PROJECTION'],
    });
    expect(await warnings(versionId)).toEqual([['LECTURE_BOARD_STRIPPED', `${SCENE}:board`]]);
  });

  // -- legacy parity ------------------------------------------------------------------------

  it('a legacy-format board keeps today’s behaviour: the scene is stored exactly as it was sent', async () => {
    const overlapping = withoutGroups(changed(CLEAN(), 'wb_2', (action) => ({ ...action, y: 60 })));
    const { stageId, versionId } = await seedDraft(withoutGroups(CLEAN()), { record: 'none' });
    const from = pool.statements.length;

    // No record before, none after: the fence does not validate a legacy board.
    await editScene(stageId, overlapping);
    expect(lastStatus).toBeLessThan(300);
    expect(await stored(stageId)).not.toHaveProperty('visualValidation');
    expect(await warnings(versionId)).toEqual([]);

    // A record the client sends is stored as sent, whatever it holds.
    const sent: SceneVisualValidation = {
      board: { outcome: 'unverified', codes: ['WB_X'], validator: 'client' },
      boardStandalone: { state: 'complete', codes: [], inputDigest: 'x' },
    };
    await editScene(stageId, overlapping, { visualValidation: sent });
    expect((await stored(stageId))!.visualValidation).toEqual(sent);
    // On a legacy board the two new fields mean nothing: only today's warning is raised.
    expect(await warnings(versionId)).toEqual([['LECTURE_BOARD_UNVERIFIED', `${SCENE}:board`]]);
    expect(
      pool.statements
        .slice(from)
        .filter((statement) => statement.startsWith('UPDATE document_scenes SET data = $3::jsonb')),
    ).toEqual([]);
  });

  it('a pinned version is not validated on save, whatever its board holds', async () => {
    const overlapping = changed(CLEAN(), 'wb_2', (action) => ({ ...action, y: 60 }));
    const { stageId } = await seedDraft(CLEAN(), { model: V15, record: 'none' });
    await editScene(stageId, overlapping);
    expect(lastStatus).toBeLessThan(300);
    expect(await stored(stageId)).not.toHaveProperty('visualValidation');
  });

  // -- the write boundary and the revision fence ---------------------------------------------

  it('a malformed stored action is refused at the write boundary, never repaired by the validation', async () => {
    const { stageId } = await seedDraft(CLEAN());
    const before = await stored(stageId);
    // The store's own validator refuses the scene (the same one the server applies; the
    // write-boundary cases of both layers are `whiteboard-expandable-write-boundary.test.ts`).
    await expect(
      editScene(
        stageId,
        changed(CLEAN(), 'wb_2', (action) => ({ ...action, groupId: 'graph' })),
      ),
    ).rejects.toThrow();
    expect(await stored(stageId)).toEqual(before);
  });

  it('a save based on an old revision is refused and rolled back: the scene and its record stay as they were', async () => {
    const { stageId } = await seedDraft(CLEAN());
    const document = await open(stageId);
    const scene = document.scenes.find((entry) => entry.id === SCENE)! as AppScene;
    // Another tab saves first.
    await store.putScene(stageId, { ...scene, title: 'التبويب الأول' } as AppScene);
    expect(lastStatus).toBeLessThan(300);
    const before = await stored(stageId);
    const events = await sceneEvents();

    // This tab still holds the revision it loaded.
    const stale = manifestSceneRevs((await fetchSceneRevisions(stageId, fetchImpl))!);
    bindStageSceneRevs(stageId, { ...stale, [SCENE]: stale[SCENE]! - 1 });
    await store
      .putScene(stageId, {
        ...scene,
        actions: changed(CLEAN(), 'wb_2', (action) => ({ ...action, y: 60 })),
      } as unknown as AppScene)
      .catch(() => undefined);
    expect(lastStatus).toBe(409);
    expect(lastBody).toContain('SCENE_REVISION_CONFLICT');
    expect(await stored(stageId)).toEqual(before);
    expect(await sceneEvents()).toEqual(events);
  });

  // -- the guarded single-scene write of the server paths ------------------------------------

  it('the guarded scene write validates in its own transaction and reports the final revision', async () => {
    const { writeSceneAtRev } = await import('@/lib/server/teaching-package/scene-narration-audio');
    const { readLiveScene } =
      await import('@/lib/server/teaching-package/scene-regeneration-store');
    const { stageId, versionId } = await seedDraft(SPOKEN());
    const live = (await readLiveScene(pool as never, stageId, SCENE))!;
    let seenInCommit = -1;
    const rev = await writeSceneAtRev(
      pool as never,
      { stageId, sceneId: SCENE, baseRev: live.rev },
      {
        ...live.scene,
        actions: changed(SPOKEN(), 's2', (action) => ({ ...action, text: 'ثم ننتقل.' })),
      } as unknown as AppScene,
      async (tx) => {
        const row = await tx.query<{ rev: number | string }>(
          'SELECT rev FROM document_scene_revision WHERE stage_id = $1 AND scene_id = $2',
          [stageId, SCENE],
        );
        seenInCommit = Number(row.rows[0]!.rev);
      },
    );
    const after = (await stored(stageId))!;
    expect(after.visualValidation!.boardStandalone).toEqual({
      state: 'unknown',
      codes: ['WB_STANDALONE_TEXT_NOT_SPOKEN'],
      inputDigest: digestOf(after),
    });
    // The revision returned, the one the commit hook saw and the stored one are the same.
    expect((await readLiveScene(pool as never, stageId, SCENE))!.rev).toBe(rev);
    expect(seenInCommit).toBe(rev);
    expect(await warnings(versionId)).toEqual([]);

    // An audio-only write of the same path keeps the record.
    const again = (await readLiveScene(pool as never, stageId, SCENE))!;
    await writeSceneAtRev(pool as never, { stageId, sceneId: SCENE, baseRev: again.rev }, {
      ...again.scene,
      actions: (again.scene.actions ?? []).map((action) =>
        action.type === 'speech' ? { ...action, audioId: `tts_${action.id}` } : action,
      ),
    } as AppScene);
    expect((await stored(stageId))!.visualValidation).toEqual(after.visualValidation);
  });
});

describe('settledBoardScene: the decision of the fence, on plain scenes', () => {
  const scene = (actions: Action[], record?: SceneVisualValidation) =>
    ({
      id: 's1',
      title: 't',
      actions,
      ...(record ? { visualValidation: record } : {}),
    }) as never;
  const context = { teachingModel: V16, subjectCode: 'MATH' };
  const recordOf = (actions: Action[]) =>
    boardDerivedValidation({
      scene: { id: 's1', actions },
      teachingModel: V16,
      subjectCode: 'MATH',
    });

  it('legacy before and after: nothing', () => {
    const legacy = withoutGroups(CLEAN());
    expect(
      settledBoardScene(
        scene(legacy),
        scene(legacy, { board: { outcome: 'flagged', codes: ['X'], validator: 'c' } }),
        context,
      ),
    ).toBeNull();
    expect(settledBoardScene(null, scene(legacy), context)).toBeNull();
    expect(settledBoardScene(scene([say('s1')]), scene([say('s1')]), context)).toBeNull();
  });

  it('a new scene with an expandable board is validated', () => {
    const settled = settledBoardScene(null, scene(CLEAN()), context) as unknown as {
      visualValidation: SceneVisualValidation;
    };
    expect(settled.visualValidation).toEqual(recordOf(CLEAN()));
  });

  it('the same input and a current server record: the bytes already stored are right', () => {
    const record = recordOf(CLEAN());
    expect(settledBoardScene(scene(CLEAN(), record), scene(CLEAN(), record), context)).toBeNull();
  });

  it('the same input and a client that changed the record: the server’s record is put back', () => {
    const record = recordOf(CLEAN());
    const settled = settledBoardScene(
      scene(CLEAN(), record),
      scene(CLEAN(), { boardStandalone: { state: 'complete', codes: [], inputDigest: 'x' } }),
      context,
    ) as unknown as { visualValidation: SceneVisualValidation };
    expect(settled.visualValidation).toEqual(record);
  });
});
