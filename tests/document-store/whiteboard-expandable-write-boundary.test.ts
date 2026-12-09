/**
 * The write boundary of the two expandable-board additions (`wb_refer`, `groupId`): every
 * row of the implementation plan's table (§4.1, "Cases, through both write paths"), through
 * the full-document write and the per-scene write, on the storage layer (the owner-bound
 * PostgreSQL document store, as the server builds it) and on its HTTP layer (the real
 * persistence route), over one in-memory PGlite.
 *
 * A refused write is answered 400 `VALIDATION_FAILED` with the place of the refusal, and
 * writes nothing. An accepted write is read back equal. Nothing is rewritten at the
 * boundary.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { ACTION_TYPES, boardFormatOf } from '@openmaic/dsl';
import { parseActionsFromStructuredOutput } from '@openmaic/generation';

import type { AppStage } from '@/lib/document-store/persistence-types';
import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
import { createOwnerBoundDocumentStore } from '@/lib/persistence/owner-bound-document-store';
import { screenDevelopmentVisualActions } from '@/lib/server/teaching-package/development-visual-actions';
import { teachingPackageStageGuardFence } from '@/lib/server/teaching-package/stage-guard';
import type { AppScene } from '@/lib/types/stage';

import { makeDocument, makeSlideScene } from '../agent-runtime/_stage-fixtures';
import { lesson336StoredLegacyBoards } from '../fixtures/whiteboard-expandable/lesson-336-stored-legacy-boards';
import {
  whiteboardEpisodeContent,
  whiteboardEpisodeScene,
} from '../fixtures/whiteboard-episode/episode-scene';

interface BoundaryCase {
  name: string;
  action: Record<string, unknown>;
  path?: string;
}
const readJson = <T>(path: string): T =>
  JSON.parse(readFileSync(join(process.cwd(), path), 'utf8')) as T;
const cases = readJson<{ rejected: Required<BoundaryCase>[]; accepted: BoundaryCase[] }>(
  'tests/fixtures/whiteboard-expandable/write-boundary-cases.json',
);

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

const STAGE = 'stage-write-boundary';
const SCENE = 'scene-1';
const OWNER_COOKIE = '44444444-4444-4444-8444-444444444444';
/** The case's action stands at this index of the scene's action list. */
const CASE_INDEX = 3;

function sceneWith(action: Record<string, unknown>, title: string): AppScene {
  return {
    ...makeSlideScene(SCENE, STAGE, 1, title),
    actions: [
      { id: 'intro', type: 'speech', text: 'مقدمة' },
      { id: 'open', type: 'wb_open' },
      { id: 'first', type: 'wb_draw_text', elementId: 'wb_1', content: 'س', x: 60, y: 40 },
      action,
      { id: 'said', type: 'speech', text: 'شرح' },
    ],
  } as unknown as AppScene;
}
const withActions = (id: string, order: number, actions: readonly unknown[]): AppScene =>
  ({ ...makeSlideScene(id, STAGE, order), actions }) as unknown as AppScene;
const BASELINE = (): AppScene =>
  withActions(SCENE, 1, [{ id: 'baseline', type: 'speech', text: 'قبل' }]);

/** A value as JSON with every object's keys in one order. */
const canonicalJson = (value: unknown): string =>
  JSON.stringify(value, (_key, member: unknown) =>
    member !== null && typeof member === 'object' && !Array.isArray(member)
      ? Object.fromEntries(Object.entries(member).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : member,
  );

/** How one write ended, in the same shape for the two layers. */
interface Outcome {
  ok: boolean;
  status?: number;
  code?: string;
  /** Where the validator refused: the error paths (HTTP) or the error message (storage). */
  where: string;
}

describe('the document write boundary: canonical wb_refer and groupId', () => {
  let pool: PGlitePool;
  let store: ReturnType<typeof createOwnerBoundDocumentStore<AppScene, AppStage>>;

  async function http(path: string, init: RequestInit = {}): Promise<Response> {
    const { handlePersistenceRequest } = await import('@/app/api/persistence/[...path]/route');
    return handlePersistenceRequest(
      new Request(`http://localhost/api/persistence${path}`, {
        ...init,
        headers: {
          cookie: `anonymous_id=${OWNER_COOKIE}`,
          'content-type': 'application/json',
          ...init.headers,
        },
      }),
      { poolFactory: () => pool as never },
    );
  }
  async function httpWrite(path: string, body: unknown): Promise<Outcome> {
    const response = await http(path, { method: 'PUT', body: JSON.stringify(body) });
    if (response.status === 200 || response.status === 204) return { ok: true, where: '' };
    const { error } = (await response.json()) as {
      error: { code: string; details?: { path: string }[] };
    };
    return {
      ok: false,
      status: response.status,
      code: error.code,
      where: (error.details ?? []).map((detail) => detail.path).join(' '),
    };
  }
  async function storeWrite(write: () => Promise<void>): Promise<Outcome> {
    try {
      await write();
      return { ok: true, where: '' };
    } catch (error) {
      return { ok: false, where: (error as Error).message };
    }
  }

  /** The four write paths. Each one writes `scenes` as the whole content of the Stage. */
  const PATHS: [string, (scenes: AppScene[]) => Promise<Outcome[]>][] = [
    [
      'storage layer, full-document write',
      async (scenes) => [
        await storeWrite(() => store.saveDocument(makeDocument(STAGE, 'Boundary', scenes))),
      ],
    ],
    [
      'storage layer, per-scene write',
      async (scenes) => {
        const outcomes: Outcome[] = [];
        for (const scene of scenes) {
          outcomes.push(await storeWrite(() => store.putScene(STAGE, scene)));
        }
        return outcomes;
      },
    ],
    [
      'HTTP layer, full-document write',
      async (scenes) => [
        await httpWrite(`/documents/${STAGE}`, makeDocument(STAGE, 'Boundary', scenes)),
      ],
    ],
    [
      'HTTP layer, per-scene write',
      async (scenes) => {
        const outcomes: Outcome[] = [];
        for (const scene of scenes) {
          outcomes.push(await httpWrite(`/documents/${STAGE}/scenes/${scene.id}`, scene));
        }
        return outcomes;
      },
    ],
  ];

  /** The stored scenes, read from the storage layer and from its HTTP layer. */
  async function readBack(ids: string[]): Promise<{ stored: AppScene[]; served: AppScene[] }> {
    const stored: AppScene[] = [];
    const served: AppScene[] = [];
    for (const id of ids) {
      stored.push((await store.getScene(STAGE, id))!);
      const response = await http(`/documents/${STAGE}/scenes/${id}`);
      expect(response.status).toBe(200);
      served.push((await response.json()) as AppScene);
    }
    return { stored, served };
  }
  const resetToBaseline = () => store.saveDocument(makeDocument(STAGE, 'Boundary', [BASELINE()]));

  beforeAll(async () => {
    vi.resetModules();
    vi.stubEnv('DATABASE_URL', `postgres://write-boundary-${randomUUID()}`);
    vi.stubEnv('PERSISTENCE_DEV_TOKEN', 'configured');
    vi.stubEnv('ASSET_S3_BUCKET', '');
    const db = new PGlite();
    await db.waitReady;
    pool = new PGlitePool(db);
    const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
    await getServerPersistenceProvider(process.env.DATABASE_URL!, () => pool as never);
    store = createOwnerBoundDocumentStore<AppScene, AppStage>({
      pool,
      ownerId: `anon:${OWNER_COOKIE}`,
      validateScene: validateAppScene,
      validateStage: validateAppStage,
      mutationFence: teachingPackageStageGuardFence(),
    });
    await resetToBaseline();
  }, 120_000);

  afterAll(async () => {
    await pool.end();
    vi.unstubAllEnvs();
  });

  describe.each(PATHS)('%s', (layer, write) => {
    const overHttp = layer.startsWith('HTTP');

    it.each(cases.rejected)('rejects, and writes nothing: $name', async ({ action, path }) => {
      await resetToBaseline();
      const [outcome] = await write([sceneWith(action, 'refused')]);
      expect(outcome!.ok).toBe(false);
      const place = `/actions/${CASE_INDEX}${path}`;
      if (overHttp) {
        expect(outcome).toMatchObject({ status: 400, code: 'VALIDATION_FAILED' });
        expect(outcome!.where.split(' ')).toEqual([place]);
      } else {
        expect(outcome!.where).toContain(`${place}: `);
      }
      // The whole write is refused: the stored scene is the one from before.
      const { stored, served } = await readBack([SCENE]);
      expect(stored).toEqual([BASELINE()]);
      expect(served).toEqual([BASELINE()]);
    });

    it.each(cases.accepted)('accepts, and reads back equal: $name', async ({ action }) => {
      await resetToBaseline();
      const scene = sceneWith(action, 'accepted');
      expect(await write([scene])).toEqual([{ ok: true, where: '' }]);
      const { stored, served } = await readBack([SCENE]);
      expect(stored).toEqual([scene]);
      expect(served).toEqual([scene]);
      // Nothing is rewritten at the boundary: the case's action is stored as it was sent.
      expect(stored[0]!.actions![CASE_INDEX]).toEqual(action);
    });

    it('the boards of lesson 336 (learning item 214) are accepted and read back identical', async () => {
      // The stored lists are read from the frozen
      // `tests/fixtures/whiteboard-expandable/lesson-336-stored-legacy-boards.json`: what
      // the trunk g5.v16 guard gave for the Writer's lists of that lesson at commit
      // a4c139d3, captured once. The guard is not run here. A substitute for the stored
      // document, which no test may read from a database.
      const scenes = lesson336StoredLegacyBoards().map((board, index) =>
        withActions(`board-${board.scene}`, index + 1, board.actions),
      );
      expect(scenes).toHaveLength(6);
      for (const scene of scenes) {
        // Every board stored today is in the legacy format: no action holds a groupId.
        expect(boardFormatOf(scene.actions as never)).toBe('legacy');
        expect(JSON.stringify(scene.actions)).not.toMatch(/"groupId"|wb_refer/);
      }
      await resetToBaseline();
      const outcomes = await write(scenes);
      expect(outcomes.every((outcome) => outcome.ok)).toBe(true);
      const { stored, served } = await readBack(scenes.map((scene) => scene.id));
      expect(stored).toEqual(scenes);
      expect(served).toEqual(scenes);
      // The same value, byte for byte once the keys are put in one order (the store keeps
      // a scene as `jsonb`, which does not keep the order of an object's keys).
      expect(canonicalJson(stored)).toBe(canonicalJson(scenes));
      expect(canonicalJson(served)).toBe(canonicalJson(scenes));
    });

    it('a pinned-version document is accepted and read back identical', async () => {
      // A slide and a quiz as a pinned version (g5.v1–g5.v15) stores them: the default
      // board profile's shapes, no development field.
      const slide = withActions('pinned-slide', 1, [
        { id: 'p1', type: 'spotlight', elementId: 'text_1' },
        { id: 'p2', type: 'speech', text: 'ننظر إلى القاعدة.' },
        { id: 'p3', type: 'wb_open' },
        {
          id: 'p4',
          type: 'wb_draw_text',
          content: 'الخطوة الأولى',
          x: 100,
          y: 100,
          width: 400,
          height: 100,
          fontSize: 18,
          color: '#333333',
        },
        { id: 'p5', type: 'speech', text: 'هذه الخطوة الأولى.' },
        {
          id: 'p6',
          type: 'wb_draw_latex',
          elementId: 'formula',
          latex: 'y = 2x + 1',
          x: 100,
          y: 220,
          width: 400,
        },
        {
          id: 'p7',
          type: 'wb_draw_shape',
          elementId: 'box',
          shape: 'rectangle',
          x: 520,
          y: 100,
          width: 120,
          height: 80,
          fillColor: '#5b9bd5',
        },
        {
          id: 'p8',
          type: 'wb_draw_table',
          elementId: 'table',
          x: 520,
          y: 220,
          width: 300,
          height: 120,
          data: [
            ['س', 'ص'],
            ['1', '3'],
          ],
        },
        {
          id: 'p9',
          type: 'wb_draw_line',
          elementId: 'arrow',
          startX: 100,
          startY: 400,
          endX: 300,
          endY: 400,
          points: ['', 'arrow'],
        },
        {
          id: 'p10',
          type: 'wb_draw_chart',
          elementId: 'chart',
          chartType: 'bar',
          x: 520,
          y: 360,
          width: 300,
          height: 180,
          data: { labels: ['أ'], legends: ['ب'], series: [[1]] },
        },
        { id: 'p11', type: 'speech', text: 'ونرسم الباقي.' },
        { id: 'p12', type: 'wb_delete', elementId: 'box' },
        { id: 'p13', type: 'wb_clear' },
        { id: 'p14', type: 'wb_close' },
        { id: 'p15', type: 'laser', elementId: 'text_1' },
        { id: 'p16', type: 'speech', text: 'انتهينا.' },
      ]);
      const quiz = {
        ...makeSlideScene('pinned-quiz', STAGE, 2),
        type: 'quiz',
        content: { type: 'quiz', questions: [] },
        actions: [{ id: 'q1', type: 'speech', text: 'اختبر نفسك.' }],
      } as unknown as AppScene;
      const scenes = [slide, quiz];
      expect(boardFormatOf(slide.actions as never)).toBe('legacy');
      await resetToBaseline();
      expect((await write(scenes)).every((outcome) => outcome.ok)).toBe(true);
      const { stored, served } = await readBack(scenes.map((scene) => scene.id));
      expect(stored).toEqual(scenes);
      expect(served).toEqual(scenes);
      expect(canonicalJson(stored)).toBe(canonicalJson(scenes));
      expect(canonicalJson(served)).toBe(canonicalJson(scenes));
    });

    it('a Writer’s slip is stored once the contract screen has run, and refused when sent directly', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const reply = JSON.stringify([
        { type: 'text', content: 'نبدأ.' },
        {
          type: 'action',
          name: 'wb_draw_text',
          params: { elementId: 'eq1', groupId: 'graph1', content: 'س', x: 60, y: 40 },
        },
        {
          type: 'action',
          name: 'wb_transform',
          params: { elementId: 'eq1', kind: 'geometric', dx: 0, dy: 20, groupId: 'graph1' },
        },
        { type: 'action', name: 'wb_refer', params: { elementId: 'eq1' } },
        { type: 'action', name: 'spotlight', params: { elementId: 'el_1', groupId: 'graph1' } },
        { type: 'text', content: 'ثم نشرح.' },
      ]);
      // Parsed with every type asked for by name, as the g5.v16 board call will be; a
      // speech takes no parameter from a reply, so its groupId is put on by hand.
      const slipped = parseActionsFromStructuredOutput(reply, 'slide', [...ACTION_TYPES]).map(
        (action, index) => (index === 0 ? { ...action, groupId: 'graph1' } : action),
      );
      const direct = withActions(SCENE, 1, slipped);

      await resetToBaseline();
      const [refused] = await write([direct]);
      expect(refused!.ok).toBe(false);
      if (overHttp) expect(refused).toMatchObject({ status: 400, code: 'VALIDATION_FAILED' });
      expect((await readBack([SCENE])).stored).toEqual([BASELINE()]);

      for (const model of [
        { key: 'g5', version: 'g5.v16' },
        { key: 'g5', version: 'g5.v11' },
      ]) {
        const screened = screenDevelopmentVisualActions(direct, model, { sacredQuotes: [] });
        expect(await write([screened])).toEqual([{ ok: true, where: '' }]);
        const { stored, served } = await readBack([SCENE]);
        expect(stored).toEqual([screened]);
        expect(served).toEqual([screened]);
        expect(JSON.stringify(stored)).not.toMatch(/groupId|wb_refer/);
      }
      vi.restoreAllMocks();
    });

    // WB-C04 (TC-01 route A): the write boundary reads a whiteboard episode with the DSL's
    // board program contract, as it reads a slide or a quiz.
    it('a whiteboard episode scene is accepted and read back identical (WB-C04)', async () => {
      await resetToBaseline();
      const episode = whiteboardEpisodeScene('episode-1', STAGE, 2);
      expect(validateAppScene(episode)).toEqual({ valid: true });
      expect(await write([episode])).toEqual([{ ok: true, where: '' }]);
      const { stored, served } = await readBack(['episode-1']);
      expect(stored).toEqual([episode]);
      expect(served).toEqual([episode]);
      expect(canonicalJson(stored)).toBe(canonicalJson([episode]));
    });

    it('a whiteboard episode that breaks the contract is refused at its op (WB-C04)', async () => {
      await resetToBaseline();
      const episode = whiteboardEpisodeScene('episode-1', STAGE, 2);
      const broken = {
        ...episode,
        content: {
          ...whiteboardEpisodeContent(STAGE),
          program: {
            ...whiteboardEpisodeContent(STAGE).program,
            steps: [
              {
                ...whiteboardEpisodeContent(STAGE).program.steps[0]!,
                ops: [{ op: 'write', id: 't', x: 0, y: 0, text: 'x', color: 'purple' }],
              },
            ],
          },
        },
      } as unknown as AppScene;
      const place = '/content/program/steps/0/ops/0';
      expect(validateAppScene(broken)).toEqual({
        valid: false,
        errors: [{ path: place, message: 'color purple is not one of ink/blue/red/green/gray' }],
      });
      const [outcome] = await write([broken]);
      expect(outcome!.ok).toBe(false);
      if (overHttp) {
        expect(outcome).toMatchObject({ status: 400, code: 'VALIDATION_FAILED' });
        expect(outcome!.where.split(' ')).toEqual([place]);
      } else {
        expect(outcome!.where).toContain(`${place}: `);
      }
      expect((await readBack([SCENE])).stored).toEqual([BASELINE()]);
    });
  });
});
