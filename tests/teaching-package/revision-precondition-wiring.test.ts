import { createHash, randomUUID } from 'node:crypto';

import { PGlite } from '@electric-sql/pglite';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpDocumentStore, HttpDocumentStoreError } from '@openmaic/storage';

import { type WhiteboardOp } from '@openmaic/dsl';

import { readWhiteboardDraftTiming } from '@/components/edit/surfaces/whiteboard/timeline/draft-timing';
import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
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
import { insertVersion } from '@/lib/persistence/teaching-package';
import { LESSON_BUDGET_V16_TEACHING_MODEL } from '@/lib/server/teaching-package/book-coverage';
import {
  buildEditorGrantPayload,
  grantCookieValueForRedeem,
} from '@/lib/server/teaching-package/editor-grant';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import { buildWhiteboardEpisodeTimeline } from '@/lib/server/teaching-package/whiteboard-episode/timeline';
import { teachingPackageStageGuardFence } from '@/lib/server/teaching-package/stage-guard';
import type { AppScene } from '@/lib/types/stage';
import type { AppDocumentOutline, AppStage } from '@/lib/document-store/persistence-types';
import { makeDocument, makeOutline, makeSlideScene } from '../agent-runtime/_stage-fixtures';
import { cueRetimeScene, moveFixtureCue } from '../fixtures/whiteboard-episode/cue-retime';
import {
  orderSaveScene,
  swapFixtureOrder,
  type OrderCase,
} from '../fixtures/whiteboard-episode/order-save';
import { whiteboardEpisodeScene } from '../fixtures/whiteboard-episode/episode-scene';

/**
 * The client–server crossing of the revision preconditions
 * (single-slide-regeneration-plan §11), in production wiring: a real
 * `HttpDocumentStore` built exactly as `lib/persistence/bootstrap.ts` builds it
 * (`withExpectedSceneRevs` headers + `revisionAwareFetch`), whose requests are
 * served by the real persistence route and `scene-revisions` route over
 * PGlite, under a real write grant cookie.
 */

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

const STAGE = 'stage-wiring';
const VERSION = 'tpv-wiring';
const TENANT = 'tenant-test';
const SOURCE = '/api/classroom-media/stage-wiring/media/src_wb_1.png';
const PROTECTED_QUOTE = '﴿إِنَّ مَعَ الْعُسْرِ يُسْرًا﴾';

type NativeScene = Extract<AppScene, { type: 'whiteboard-episode' }>;

function nativeFixture() {
  function episode(id: string, order: number, ops: WhiteboardOp[]): NativeScene {
    const source = whiteboardEpisodeScene('scene-' + id, STAGE, order);
    if (source.type !== 'whiteboard-episode') throw new Error('Expected a native episode fixture');
    const program = source.content.program;
    return {
      ...source,
      outlineId: id,
      sourceContentUnitIds: ['source-unit'],
      content: {
        ...source.content,
        program: { ...program, episodeId: id, steps: [{ ...program.steps[0]!, ops }] },
      },
      actions: [
        { id: 'speech-' + id, type: 'speech', text: program.steps[0]!.say, audioId: 'recorded' },
        {
          id: 'observe-' + id,
          type: 'pause',
          purpose: 'observation',
          resume: 'auto',
          durationMs: 1200,
        },
      ],
    };
  }
  const lead = episode('lead', 1, [
    {
      op: 'write',
      id: 'note',
      x: 100,
      y: 100,
      text: 'An example',
      cue: { sentenceId: 'sentence-wb-1', text: 'المعادلة' },
    },
    { op: 'image', id: 'figure', x: 900, y: 100, w: 250, h: 200, src: SOURCE },
    { op: 'rect', id: 'target', x: 300, y: 200, w: 50, h: 40 },
    { op: 'write', id: 'source-quote', x: 100, y: 340, text: PROTECTED_QUOTE },
  ]);
  const tail = episode('tail', 2, [
    { op: 'erase', region: { x: 500, y: 180, w: 100, h: 100 } },
    { op: 'refer', ids: ['target'] },
  ]);
  const doc = makeDocument(STAGE, 'Whiteboard', [lead, tail], {
    ...makeOutline('Draw and compare.'),
    outlines: [lead, tail].map((scene, index) => ({
      id: scene.outlineId!,
      type: 'whiteboard-episode',
      order: scene.order,
      title: scene.title,
      description: 'Draw and compare.',
      keyPoints: ['Compare.'],
      sourceContentUnitIds: ['source-unit'],
      sourceFigureIds: index === 0 ? ['source-figure'] : [],
      predecessorEpisodeIds: index === 0 ? [] : ['lead'],
    })),
    sacredQuotes: [
      {
        kind: 'quran',
        sha256: createHash('sha256').update(PROTECTED_QUOTE).digest('hex'),
        sourceBlockId: 'source-quote-block',
        contentUnitId: 'source-unit',
        reference: null,
        used: true,
      },
    ],
    sourceVisuals: [
      {
        id: 'source-figure',
        contentResourceId: 'source-book',
        contentRevisionId: 'source-revision',
        sourceContentUnitIds: ['source-unit'],
        pageNumber: 7,
        mimeType: 'image/png',
        sha256: '1'.repeat(64),
        servingPath: SOURCE,
      },
    ],
  });
  return {
    doc: { ...doc, stage: { ...doc.stage, teachingMode: 'whiteboard' as const } },
    lead,
    tail,
  };
}

describe('revision preconditions across the HTTP boundary', () => {
  let pool: PGlitePool;
  let cookie: string;
  let store: HttpDocumentStore<AppScene, AppStage>;
  let fetchImpl: typeof fetch;

  beforeEach(async () => {
    vi.resetModules();
    vi.unstubAllEnvs();
    vi.stubEnv('DATABASE_URL', `postgres://wiring-${randomUUID()}`);
    vi.stubEnv('ASSET_S3_BUCKET', '');
    vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'wiring-key');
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
    }).saveDocument(
      makeDocument(STAGE, 'Draft', [
        makeSlideScene('scene-1', STAGE, 1),
        makeSlideScene('scene-2', STAGE, 2),
      ]),
    );
    await insertVersion(pool as never, {
      id: VERSION,
      aggregate: { tenantId: TENANT, learningItem: { type: 'lesson', id: 'li-wiring' } },
      version: 1,
      status: 'draft',
      currentStageId: STAGE,
      teachingModel: { key: 'g5', version: 'g5.v1' },
      now: 1,
    });
    const { token } = buildEditorGrantPayload({
      tenantId: TENANT,
      versionId: VERSION,
      stageId: STAGE,
      capability: 'write',
    });
    cookie = `teaching_package_grant=${encodeURIComponent(
      grantCookieValueForRedeem(new Headers(), token, STAGE),
    )}`;

    // The browser's same-origin fetch, routed to the real handlers.
    fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost');
      const headers = new Headers(init?.headers);
      headers.set('cookie', cookie);
      if (url.pathname.startsWith('/api/persistence/')) {
        const { handlePersistenceRequest } = await import('@/app/api/persistence/[...path]/route');
        return handlePersistenceRequest(new Request(url, { ...init, headers }), {
          poolFactory: () => pool as never,
        });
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

  async function loadAndBind() {
    const before = await fetchSceneRevisions(STAGE, fetchImpl);
    const document = await store.loadDocument(STAGE);
    const after = await fetchSceneRevisions(STAGE, fetchImpl);
    expect(before?.rev).toBe(after?.rev);
    bindStageSceneRevs(STAGE, manifestSceneRevs(after!));
    return document!;
  }

  it('a loaded tab saves the same slide twice; a stale tab is refused with 409', async () => {
    const document = await loadAndBind();
    const loaded = stageSceneRevs(STAGE)!;
    const base = document.scenes.find((scene) => scene.id === 'scene-1')!;

    await store.putScene(STAGE, { ...base, title: 'first' });
    expect(sceneRev(STAGE, 'scene-1')).toBe(loaded['scene-1']! + 1);
    await store.putScene(STAGE, { ...base, title: 'second' });
    expect(sceneRev(STAGE, 'scene-1')).toBe(loaded['scene-1']! + 2);

    // Another tab still holding the load-time revisions.
    const fresh = stageSceneRevs(STAGE)!;
    bindStageSceneRevs(STAGE, loaded);
    const stale = await store
      .putScene(STAGE, { ...base, title: 'stale tab' })
      .catch((error: unknown) => error);
    expect(stale).toBeInstanceOf(HttpDocumentStoreError);
    expect(stale).toMatchObject({
      status: 409,
      code: 'SCENE_REVISION_CONFLICT',
      details: { scenes: [{ id: 'scene-1', currentRev: loaded['scene-1']! + 2 }] },
    });
    bindStageSceneRevs(STAGE, fresh);
    const current = await store.getScene(STAGE, 'scene-1');
    expect(current?.title).toBe('second');
  });

  it('a whole-document save carries every binding and rebinds from the response', async () => {
    const document = await loadAndBind();
    await store.saveDocument({
      ...document,
      scenes: [{ ...document.scenes[0]!, title: 'whole' }, makeSlideScene('scene-3', STAGE, 3)],
    });
    const manifest = await fetchSceneRevisions(STAGE, fetchImpl);
    expect(stageSceneRevs(STAGE)).toEqual(manifestSceneRevs(manifest!));
    expect(Object.keys(stageSceneRevs(STAGE)!).sort()).toEqual(['scene-1', 'scene-3']);
  });

  it('a tab that never bound the Stage is refused with 428 — never last-writer-wins', async () => {
    const document = await store.loadDocument(STAGE);
    const refused = await store
      .putScene(STAGE, { ...document!.scenes[0]!, title: 'unbound' })
      .catch((error: unknown) => error);
    expect(refused).toMatchObject({ status: 428, code: 'PRECONDITION_REQUIRED' });
    expect((await store.getScene(STAGE, 'scene-1'))?.title).not.toBe('unbound');
  });

  async function loadWhiteboard(
    includeQuiz = false,
    retime?: { neighbor?: boolean; order?: OrderCase; widget?: boolean },
  ) {
    const { doc, lead: original, tail } = nativeFixture();
    const figures = original.content.program.steps[0]!.ops.filter(({ op }) => op === 'image');
    const lead = retime?.order
      ? orderSaveScene(original, 'target', retime.order, figures[0])
      : retime
        ? cueRetimeScene(original, 'target', { ...retime, retainedFigures: figures })
        : original;
    if (retime?.widget) {
      const steps = lead.content.program.steps;
      const step = steps[0]!;
      const drawing = step.ops[0]!;
      step.ops[0] = {
        op: 'widget',
        id: 'curve',
        kind: 'supply-demand',
        params: { demandShift: 1 },
        cue: drawing.cue,
      };
      steps.unshift({
        id: 'setup',
        title: 'Initial board',
        say: '',
        sentences: [],
        ops: [
          { op: 'rect', id: 'target', x: 100, y: 200, w: 50, h: 40 },
          {
            op: 'widget',
            id: 'curve',
            kind: 'supply-demand',
            params: { interactive: 'none', show: ['axes', 'demand'] },
          },
        ],
      });
    }
    doc.scenes[0] = lead;
    if (includeQuiz) {
      doc.scenes.push({
        id: 'scene-quiz',
        stageId: STAGE,
        order: 3,
        type: 'quiz',
        title: 'Quiz',
        content: { type: 'quiz', questions: [] },
      });
    }
    await createOwnerBoundDocumentStore<AppScene, AppStage>({
      pool,
      ownerId: TEACHING_PACKAGE_STAGE_OWNER,
      validateScene: validateAppScene,
      validateStage: validateAppStage,
    }).saveDocument(doc);
    await pool.query(
      `UPDATE teaching_package_versions SET teaching_mode = 'whiteboard',
       teaching_model_version = $2 WHERE id = $1`,
      [VERSION, LESSON_BUDGET_V16_TEACHING_MODEL.version],
    );
    return { document: await loadAndBind(), lead, tail };
  }

  async function persistedState() {
    const revisions = await fetchSceneRevisions(STAGE, fetchImpl);
    const outbox = await pool.query('SELECT event_type FROM teaching_package_webhook_deliveries');
    return { revisions, document: await store.loadDocument(STAGE), events: outbox.rows };
  }

  it('saves allowed native text and position, then refuses the stale tab after reload', async () => {
    const { lead, tail } = await loadWhiteboard();
    const stale = stageSceneRevs(STAGE)!;
    const edited = structuredClone(lead);
    Object.assign(edited.content.program.steps[0]!.ops[0]!, { text: 'A second example', x: 120 });

    await store.putScene(STAGE, edited);
    const fresh = stageSceneRevs(STAGE)!;
    expect(fresh[lead.id]).toBeGreaterThan(stale[lead.id]!);
    expect(fresh[tail.id]).toBe(stale[tail.id]);
    expect(await store.getScene(STAGE, lead.id)).toEqual(edited);
    expect(await store.getScene(STAGE, tail.id)).toEqual(tail);
    const accepted = await persistedState();

    bindStageSceneRevs(STAGE, stale);
    await expect(store.putScene(STAGE, lead)).rejects.toMatchObject({
      status: 409,
      code: 'SCENE_REVISION_CONFLICT',
    });
    expect(await persistedState()).toEqual(accepted);
  });

  it('saves a measured same-run cue, reloads its window and leaves the hold and audio unchanged', async () => {
    const { lead, tail } = await loadWhiteboard(false, {});
    const stale = stageSceneRevs(STAGE)!;
    const oldTiming = (await readWhiteboardDraftTiming(lead))!;
    const old = buildWhiteboardEpisodeTimeline(lead.content, oldTiming.timeMap, {
      actions: lead.actions,
    });
    const edited = moveFixtureCue(lead);
    await store.putScene(STAGE, edited);

    const saved = await store.getScene(STAGE, lead.id);
    if (saved?.type !== 'whiteboard-episode') throw new Error('Expected the committed episode');
    expect(saved).toEqual(edited);
    expect(saved.actions).toEqual(lead.actions);
    expect(await store.getScene(STAGE, tail.id)).toEqual(tail);
    const timing = (await readWhiteboardDraftTiming(saved))!;
    expect(timing.timeMap).toEqual(oldTiming.timeMap);
    const { timeline } = buildWhiteboardEpisodeTimeline(saved.content, timing.timeMap, {
      actions: saved.actions,
    });
    expect(timeline.entries[0]).toMatchObject({ sentenceId: 'second', startMs: 420, endMs: 1100 });
    expect(timeline.entries[1]).toEqual(old.timeline.entries[1]);
    expect(timeline.participation).toEqual(old.timeline.participation);
    expect(timeline.participation).toMatchObject([
      { actionId: 'hold', runBoundary: 1, atMs: 1100 },
    ]);
    const accepted = await persistedState();
    bindStageSceneRevs(STAGE, stale);
    await expect(store.putScene(STAGE, lead)).rejects.toMatchObject({
      status: 409,
      code: 'SCENE_REVISION_CONFLICT',
    });
    expect(await persistedState()).toEqual(accepted);
  });

  it('saves a new spoken reference within the same measured sentence without changing its timing', async () => {
    const { lead } = await loadWhiteboard(false, {});
    const before = (await readWhiteboardDraftTiming(lead))!;
    const edited = structuredClone(lead);
    const operation = edited.content.program.steps[0]!.ops[0]!;
    const cue = operation.cue!;
    const sentence = edited.content.program.steps[0]!.sentences.find(
      ({ id }) => id === cue.sentenceId,
    )!;
    expect(sentence.text).toBe('Draw the marked line.');
    operation.cue = { sentenceId: sentence.id, text: 'Draw' };
    await store.putScene(STAGE, edited);
    const saved = await store.getScene(STAGE, lead.id);
    expect(saved).toEqual(edited);
    if (saved?.type !== 'whiteboard-episode') throw new Error('Expected an episode');
    expect((await readWhiteboardDraftTiming(saved))?.timeMap).toEqual(before.timeMap);
  });

  it('persists the same measured cue word for one display-only widget update through signed CAS', async () => {
    const { lead, tail } = await loadWhiteboard(false, { widget: true });
    const before = await persistedState();
    const edited = structuredClone(lead);
    const update = edited.content.program.steps[1]!.ops[0]!;
    if (update.op !== 'widget' || !update.cue) throw new Error('Missing widget cue');
    update.cue.sentenceId = 'second';

    const changedParameters = structuredClone(edited);
    Object.assign(changedParameters.content.program.steps[1]!.ops[0]!, {
      params: { demandShift: 2 },
    });
    await expect(store.putScene(STAGE, changedParameters)).rejects.toMatchObject({
      status: 422,
      code: 'WHITEBOARD_EDIT_REFUSED',
    });
    expect(await persistedState()).toEqual(before);

    await store.putScene(STAGE, edited);
    const saved = await store.getScene(STAGE, lead.id);
    if (saved?.type !== 'whiteboard-episode') throw new Error('Missing committed episode');
    expect(saved).toEqual(edited);
    expect(saved.actions).toEqual(lead.actions);
    expect(await store.getScene(STAGE, tail.id)).toEqual(tail);
    const timing = (await readWhiteboardDraftTiming(saved))!;
    const measure = (scene: NativeScene) =>
      buildWhiteboardEpisodeTimeline(scene.content, timing.timeMap, { actions: scene.actions })
        .timeline;
    expect(measure(saved).entries[0]).toMatchObject({
      sentenceId: 'second',
      startMs: 420,
      endMs: 1100,
    });
    expect(measure(saved).entries.slice(1)).toEqual(measure(lead).entries.slice(1));
    expect(measure(saved).participation).toEqual(measure(lead).participation);
  });

  it.each([
    'across the hold',
    'with a shifted neighbor',
    'mixed with a visual edit',
    'with different anchor words',
    'as an operation reorder',
  ] as const)('rolls back a cue save %s', async (variant) => {
    const { lead } = await loadWhiteboard(false, {
      neighbor: variant === 'with a shifted neighbor' || variant === 'as an operation reorder',
    });
    const before = await persistedState();
    const edited =
      variant === 'as an operation reorder'
        ? structuredClone(lead)
        : moveFixtureCue(lead, variant === 'across the hold' ? 'held' : 'second');
    const ops = edited.content.program.steps[0]!.ops;
    if (variant === 'mixed with a visual edit') Object.assign(ops[0]!, { x: 160 });
    if (variant === 'with different anchor words') ops[0]!.cue!.text = 'line';
    if (variant === 'as an operation reorder') [ops[0], ops[1]] = [ops[1]!, ops[0]!];
    await expect(store.putScene(STAGE, edited)).rejects.toMatchObject({
      status: 422,
      code: 'WHITEBOARD_EDIT_REFUSED',
    });
    expect(await persistedState()).toEqual(before);
  });

  it.each(['independent', 'held', 'mixed shapes'] as const)(
    'saves two independent drawings without changing the measured holds (%s)',
    async (order) => {
      const { lead, tail } = await loadWhiteboard(false, { order });
      const stale = stageSceneRevs(STAGE)!;
      const measured = (await readWhiteboardDraftTiming(lead))!;
      const windows = (scene: NativeScene) => {
        const { timeline } = buildWhiteboardEpisodeTimeline(scene.content, measured.timeMap, {
          actions: scene.actions,
        });
        const byId = Object.fromEntries(
          timeline.entries.map(({ stepId, opIndex, ...window }) => {
            const op = scene.content.program.steps.find(({ id }) => id === stepId)!.ops[opIndex]!;
            return ['id' in op ? op.id : '', window];
          }),
        );
        return { byId, participation: timeline.participation };
      };
      const original = windows(lead);
      const edited = swapFixtureOrder(lead);

      await store.putScene(STAGE, edited);
      const reloaded = await store.getScene(STAGE, lead.id);
      if (reloaded?.type !== 'whiteboard-episode')
        throw new Error('Missing committed native scene');
      expect(reloaded).toEqual(edited);
      expect(reloaded.actions).toEqual(lead.actions);
      expect((await readWhiteboardDraftTiming(reloaded))?.timeMap).toEqual(measured.timeMap);
      const after = windows(reloaded);
      expect(after.byId['order-left']).toEqual(original.byId['order-right']);
      expect(after.byId['order-right']).toEqual(original.byId['order-left']);
      expect(after.byId['target']).toEqual(original.byId['target']);
      expect(after.byId['held-stroke']).toEqual(original.byId['held-stroke']);
      expect(after.byId['figure']).toEqual(original.byId['figure']);
      expect(after.participation).toEqual(original.participation);
      expect(after.participation).toMatchObject([{ actionId: 'hold', runBoundary: 1, atMs: 1100 }]);
      expect(await store.getScene(STAGE, tail.id)).toEqual(tail);

      const accepted = await persistedState();
      bindStageSceneRevs(STAGE, stale);
      await expect(store.putScene(STAGE, lead)).rejects.toMatchObject({
        status: 409,
        code: 'SCENE_REVISION_CONFLICT',
      });
      expect(await persistedState()).toEqual(accepted);
    },
  );

  it.each(['cross-sentence', 'references', 'protected overlap', 'mixed'] as const)(
    'rolls back an ineligible durable order save (%s)',
    async (variant) => {
      const { lead } = await loadWhiteboard(false, { order: variant });
      const before = await persistedState();
      const edited = swapFixtureOrder(lead);
      if (variant === 'mixed') {
        const other = edited.content.program.steps[0]!.ops.find(
          (op) => op.op === 'rect' && op.id === 'target',
        )!;
        Object.assign(other, { y: 320 });
      }
      await expect(store.putScene(STAGE, edited)).rejects.toMatchObject({
        status: 422,
        code: 'WHITEBOARD_EDIT_REFUSED',
      });
      expect(await persistedState()).toEqual(before);
    },
  );

  it('saves and reloads one measured Camera target without altering audio, participation, or a companion scene', async () => {
    const { lead, tail } = await loadWhiteboard(false, { order: 'references' });
    const before = await persistedState();
    const timing = (await readWhiteboardDraftTiming(lead))!;
    const build = (scene: NativeScene) =>
      buildWhiteboardEpisodeTimeline(scene.content, timing.timeMap, { actions: scene.actions });
    const propose = (id: string) => {
      const edited = structuredClone(lead);
      const target = edited.content.program.steps[0]!.ops.find((op) => op.op === 'refer');
      if (!target) throw new Error('Missing test Camera reference');
      target.ids = [id];
      return edited;
    };
    for (const id of ['held-stroke', 'figure', 'missing']) {
      await expect(store.putScene(STAGE, propose(id))).rejects.toMatchObject({
        status: 422,
        code: 'WHITEBOARD_EDIT_REFUSED',
      });
      expect(await persistedState()).toEqual(before);
    }
    const candidate = propose('order-right');
    await store.putScene(STAGE, candidate);
    const reloaded = await store.getScene(STAGE, lead.id);
    if (reloaded?.type !== 'whiteboard-episode') throw new Error('Missing committed native scene');
    expect(reloaded).toEqual(candidate);
    expect(reloaded.actions).toEqual(lead.actions);
    expect(build(reloaded)).toEqual(build(lead));
    expect(await store.getScene(STAGE, tail.id)).toEqual(tail);
  });

  it('keeps unchanged native episodes and their source outline in a whole-document save', async () => {
    const { document, lead, tail } = await loadWhiteboard();
    await store.saveDocument({ ...document, stage: { ...document.stage, name: 'New title' } });
    expect(await store.loadDocument(STAGE)).toMatchObject({
      stage: { name: 'New title' },
      outline: document.outline,
      scenes: [lead, tail],
    });
  });

  it('keeps existing quiz-only writes in a mixed native Stage', async () => {
    const { document, lead, tail } = await loadWhiteboard(true);
    const edited = { ...document.scenes[2]!, title: 'Updated quiz' };
    await store.putScene(STAGE, edited);
    expect(await store.getScene(STAGE, edited.id)).toEqual(edited);
    expect(await store.getScene(STAGE, lead.id)).toEqual(lead);
    expect(await store.getScene(STAGE, tail.id)).toEqual(tail);
  });

  it.each(['hold', 'audio', 'cue', 'identifier', 'source image', 'source quote'] as const)(
    'refuses a native visual save changing the %s without a write',
    async (field) => {
      const { lead } = await loadWhiteboard();
      const before = await persistedState();
      const edited = structuredClone(lead);
      const step = edited.content.program.steps[0]!;
      switch (field) {
        case 'hold':
          Object.assign(edited.actions![1]!, { durationMs: 2400 });
          break;
        case 'audio':
          Object.assign(edited.actions![0]!, { audioId: 'replacement' });
          break;
        case 'cue':
          Object.assign(step.ops[0]!, { cue: { sentenceId: 'sentence-wb-1', text: 'الأولى' } });
          break;
        case 'identifier':
          Object.assign(step.ops[0]!, { id: 'changed' });
          break;
        case 'source image':
          Object.assign(step.ops[1]!, { x: 906 });
          break;
        case 'source quote':
          Object.assign(step.ops[3]!, { size: 18 });
          break;
      }

      await expect(store.putScene(STAGE, edited)).rejects.toMatchObject({
        status: 422,
        code: 'WHITEBOARD_EDIT_REFUSED',
      });
      expect(await persistedState()).toEqual(before);
    },
  );

  it('refuses whole-document source-anchor rewrites and scene removal', async () => {
    const { document } = await loadWhiteboard();
    const before = await persistedState();
    const edited = structuredClone(document);
    const outline = edited.outline as AppDocumentOutline;
    outline.sourceVisuals![0]!.sha256 = '2'.repeat(64);
    await expect(store.saveDocument(edited)).rejects.toMatchObject({
      status: 422,
      code: 'WHITEBOARD_EDIT_REFUSED',
    });
    await expect(
      store.saveDocument({ ...document, scenes: document.scenes.slice(0, 1) }),
    ).rejects.toMatchObject({ status: 422, code: 'WHITEBOARD_EDIT_REFUSED' });
    expect(await persistedState()).toEqual(before);
  });

  it('refuses a newly filled overlay over the pinned source figure', async () => {
    const { lead } = await loadWhiteboard();
    const before = await persistedState();
    const edited = structuredClone(lead);
    Object.assign(edited.content.program.steps[0]!.ops[2]!, {
      x: 880,
      y: 90,
      w: 310,
      h: 230,
      fill: 'blue',
    });
    await expect(store.putScene(STAGE, edited)).rejects.toMatchObject({
      status: 422,
      code: 'WHITEBOARD_EDIT_REFUSED',
      message: expect.stringContaining('protected source figure'),
    });
    expect(await persistedState()).toEqual(before);
  });

  it('rolls back native geometry if the live suffix would lose a reference', async () => {
    const { lead } = await loadWhiteboard();
    const before = await persistedState();
    const edited = structuredClone(lead);
    // This legal visual move places the target in the next episode’s erase region.
    Object.assign(edited.content.program.steps[0]!.ops[2]!, { x: 520 });

    await expect(store.putScene(STAGE, edited)).rejects.toMatchObject({
      status: 422,
      code: 'WHITEBOARD_EDIT_REFUSED',
      message: expect.stringContaining('broken reference'),
    });
    expect(await persistedState()).toEqual(before);
  });

  it('keeps the existing published Stage refusal for an otherwise legal visual edit', async () => {
    const { lead } = await loadWhiteboard();
    const before = await persistedState();
    await pool.query("UPDATE teaching_package_versions SET status = 'approved' WHERE id = $1", [
      VERSION,
    ]);
    const edited = structuredClone(lead);
    Object.assign(edited.content.program.steps[0]!.ops[0]!, { x: 120 });
    await expect(store.putScene(STAGE, edited)).rejects.toMatchObject({
      status: 423,
      code: 'STAGE_LOCKED',
    });
    expect(await persistedState()).toEqual(before);
  });
});
