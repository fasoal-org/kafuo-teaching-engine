// A stored draft lesson that a staff member edits: a real database, the real routes under a real
// signed grant, and the editor's own store. Only the network between them is stood in for.
import { createHash, randomUUID } from 'node:crypto';

import { PGlite } from '@electric-sql/pglite';
import type { WhiteboardProgram } from '@openmaic/dsl';
import { NextRequest } from 'next/server';
import { vi } from 'vitest';

import type { WhiteboardEditScene } from '@/components/edit/surfaces/whiteboard/whiteboard-edit-properties';
import { useWhiteboardEditSession } from '@/components/edit/surfaces/whiteboard/whiteboard-edit-session';
import type { AppStage } from '@/lib/document-store/persistence-types';
import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
import { createOwnerBoundDocumentStore } from '@/lib/persistence/owner-bound-document-store';
import {
  bindStageSceneRevs,
  fetchSceneRevisions,
  manifestSceneRevs,
} from '@/lib/persistence/scene-revision-registry';
import { insertVersion } from '@/lib/persistence/teaching-package';
import { LESSON_BUDGET_V16_TEACHING_MODEL } from '@/lib/server/teaching-package/book-coverage';
import {
  buildEditorGrantPayload,
  grantCookieValueForRedeem,
} from '@/lib/server/teaching-package/editor-grant';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import { applyStageDocumentWriteAccess, useStageStore } from '@/lib/store/stage';
import type { AppScene } from '@/lib/types/stage';
import { makeDocument, makeOutline } from '../../agent-runtime/_stage-fixtures';

const TENANT = 'tenant-test';
/** The lesson pins this quote, so no edit may change it. */
export const PINNED_QUOTE = '﴿إِنَّ مَعَ الْعُسْرِ يُسْرًا﴾';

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
}

function sceneOf(stageId: string, program: WhiteboardProgram, order: number): WhiteboardEditScene {
  const steps = program.steps.map((step) => ({
    ...step,
    say: step.sentences.map(({ text }) => text).join(' '),
  }));
  return {
    id: 'scene-' + order,
    stageId,
    type: 'whiteboard-episode',
    title: program.title,
    order,
    outlineId: program.episodeId,
    sourceContentUnitIds: ['source-unit'],
    actions: steps.map(({ id, say }) => ({ id: 'speech-' + id, type: 'speech', text: say })),
    content: { type: 'whiteboard-episode', formatVersion: 1, program: { ...program, steps } },
  } as WhiteboardEditScene;
}

export interface EditorCall {
  method: string;
  path: string;
  body?: unknown;
}

export async function boardEditStore() {
  vi.stubEnv('DATABASE_URL', `postgres://board-edit-${randomUUID()}`);
  vi.stubEnv('ASSET_S3_BUCKET', '');
  vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'board-edit-key');
  const db = new PGlite();
  await db.waitReady;
  const pool = new PGlitePool(db);
  const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
  await getServerPersistenceProvider(process.env.DATABASE_URL!, () => pool as never);

  const store = {
    pool,
    /** The HttpOnly grant, which no page script can see. */
    cookie: '',
    calls: [] as EditorCall[],

    /** The browser's own requests, served by the real handlers. */
    async serve(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      const url = new URL(String(input), 'http://localhost');
      const method = init?.method ?? 'GET';
      const body = init?.body ?? undefined;
      store.calls.push({
        method,
        path: url.pathname,
        ...(typeof body === 'string' && { body: JSON.parse(body) as unknown }),
      });
      const headers = new Headers(init?.headers);
      if (store.cookie) headers.set('cookie', store.cookie);
      if (url.pathname.startsWith('/api/persistence/')) {
        const { handlePersistenceRequest } = await import('@/app/api/persistence/[...path]/route');
        return handlePersistenceRequest(new Request(url, { method, headers, body }), {
          poolFactory: () => pool as never,
        });
      }
      const [, , , stage, , scene] = url.pathname.split('/').map(decodeURIComponent);
      if (url.pathname.endsWith('/scene-revisions')) {
        const { GET } = await import('@/app/api/stages/[id]/scene-revisions/route');
        return GET(new NextRequest(url, { headers }), { params: Promise.resolve({ id: stage! }) });
      }
      if (url.pathname.endsWith('/board-edit')) {
        const { POST } = await import('@/app/api/stages/[id]/scenes/[sceneId]/board-edit/route');
        return POST(new NextRequest(url, { method, headers, body }), {
          params: Promise.resolve({ id: stage!, sceneId: scene! }),
        });
      }
      // No narration, no model, nothing else.
      throw new Error('unrouted ' + url.pathname);
    },

    grant(stageId: string, capability: 'read' | 'write') {
      const { token, payload } = buildEditorGrantPayload({
        tenantId: TENANT,
        versionId: 'tpv-' + stageId,
        stageId,
        capability,
      });
      const value = grantCookieValueForRedeem(new Headers(), token, stageId);
      return {
        cookie: `teaching_package_grant=${encodeURIComponent(value)}`,
        learnerKey: payload.learnerKey,
      };
    },

    /** Store a draft lesson and open its first board in the editor. */
    async open(programs: WhiteboardProgram[]) {
      const stageId = 'stage-' + randomUUID().slice(0, 8);
      const scenes = programs.map((program, i) => sceneOf(stageId, program, i + 1));
      const doc = makeDocument(stageId, 'Board', scenes, {
        ...makeOutline('Draw.'),
        outlines: scenes.map((scene, i) => ({
          id: scene.outlineId!,
          type: 'whiteboard-episode',
          order: scene.order,
          title: scene.title,
          description: 'Draw.',
          keyPoints: ['Compare.'],
          sourceContentUnitIds: ['source-unit'],
          predecessorEpisodeIds: scenes.slice(0, i).map(({ outlineId }) => outlineId!),
        })),
        sacredQuotes: [
          {
            kind: 'quran',
            sha256: createHash('sha256').update(PINNED_QUOTE).digest('hex'),
            sourceBlockId: 'source-quote-block',
            contentUnitId: 'source-unit',
            reference: null,
            used: true,
          },
        ],
      });
      const stage = { ...doc.stage, teachingMode: 'whiteboard' as const };
      await createOwnerBoundDocumentStore<AppScene, AppStage>({
        pool,
        ownerId: TEACHING_PACKAGE_STAGE_OWNER,
        validateScene: validateAppScene,
        validateStage: validateAppStage,
      }).saveDocument({ ...doc, stage });
      await insertVersion(pool as never, {
        id: 'tpv-' + stageId,
        aggregate: { tenantId: TENANT, learningItem: { type: 'lesson', id: 'li-' + stageId } },
        version: 1,
        status: 'draft',
        currentStageId: stageId,
        teachingModel: LESSON_BUDGET_V16_TEACHING_MODEL,
        now: 1,
      });
      await pool.query(
        `UPDATE teaching_package_versions SET teaching_mode = 'whiteboard' WHERE id = $1`,
        ['tpv-' + stageId],
      );
      const { cookie, learnerKey } = store.grant(stageId, 'write');
      store.cookie = cookie;

      const loaded = await Promise.all(scenes.map(({ id }) => store.stored(stageId, id)));
      bindStageSceneRevs(stageId, manifestSceneRevs((await fetchSceneRevisions(stageId))!));
      applyStageDocumentWriteAccess(stageId, 'writable');
      useStageStore.setState({
        stage,
        scenes: loaded,
        currentSceneId: loaded[0]!.id,
        isOwner: true,
        readOnly: false,
      });
      useWhiteboardEditSession.getState().end();
      useWhiteboardEditSession.getState().seed(loaded[0]!);
      store.calls = [];
      return { stageId, scene: loaded[0]!, learnerKey };
    },

    /** A fresh read of one scene, from the database itself. */
    async stored(stageId: string, sceneId: string): Promise<WhiteboardEditScene> {
      const { rows } = await pool.query(
        'SELECT data FROM document_scenes WHERE stage_id = $1 AND id = $2',
        [stageId, sceneId],
      );
      const { data } = rows[0] as { data: unknown };
      return (typeof data === 'string' ? JSON.parse(data) : data) as WhiteboardEditScene;
    },
    async rows(stageId: string) {
      const { rows } = await pool.query(
        `SELECT s.id, s.data, r.rev FROM document_scenes s JOIN document_scene_revision r
          ON r.stage_id = s.stage_id AND r.scene_id = s.id WHERE s.stage_id = $1 ORDER BY s.id`,
        [stageId],
      );
      return rows as { id: string; data: unknown; rev: number }[];
    },
    /** What the inspector does with the fields of one line. Null when the draft took them. */
    change(stepId: string, opIndex: number, fields: Record<string, unknown>) {
      const session = () => useWhiteboardEditSession.getState();
      const step = session().history!.present.program.steps.find(({ id }) => id === stepId)!;
      const op = step.ops[opIndex]!;
      const objectId = op.op === 'transform' ? op.target : (op as { id: string }).id;
      session().select({ stepId, opIndex, objectId });
      session().apply(fields as never);
      return session().failure;
    },
    async close() {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      await db.close();
    },
  };
  vi.stubGlobal('fetch', store.serve);
  return store;
}

export type BoardEditStore = Awaited<ReturnType<typeof boardEditStore>>;
