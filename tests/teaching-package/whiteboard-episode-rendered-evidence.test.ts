import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import type { WhiteboardEpisodeContent, WhiteboardProgram } from '@openmaic/dsl';
import { readStageFreshnessManifest } from '@openmaic/storage';
import type { ConnectableQueryable } from '@openmaic/storage/server/reference';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AppStage } from '@/lib/document-store/persistence-types';
import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
import { createOwnerBoundDocumentStore } from '@/lib/persistence/owner-bound-document-store';
import {
  ensureTeachingPackageSchema,
  insertVersion,
  readVersionById,
} from '@/lib/persistence/teaching-package';
import { LESSON_BUDGET_V16_TEACHING_MODEL } from '@/lib/server/teaching-package/book-coverage';
import { WARNING_SOURCES } from '@/lib/server/teaching-package/gate-warning-sources';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import { readStageScenesOn } from '@/lib/server/teaching-package/package-review-freshness';
import { teachingPackageStageGuardFence } from '@/lib/server/teaching-package/stage-guard';
import { whiteboardEvidenceAuthoringFence } from '@/lib/server/teaching-package/whiteboard-episode/authoring-evidence-fence';
import {
  currentWhiteboardRenderedEvidence,
  readWhiteboardEvidenceCapture,
  saveWhiteboardRenderedEvidence,
  whiteboardEvidenceInput,
  whiteboardEvidenceRuntimeHash,
} from '@/lib/server/teaching-package/whiteboard-episode/rendered-evidence';
import {
  whiteboardRenderedEvidenceWarnings,
  WHITEBOARD_RENDER_DEFECT,
  WHITEBOARD_RENDER_EVIDENCE_MISSING,
} from '@/lib/server/teaching-package/whiteboard-episode/warning-source';
import { makeScene, type AppScene } from '@/lib/types/stage';
import {
  MAX_WHITEBOARD_EVIDENCE_BYTES,
  whiteboardEvidenceDeliveryDigest,
} from '@/lib/whiteboard/whiteboard-evidence-capture';
import { whiteboardRuntimeMessage } from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import {
  buildEditorGrantPayload,
  grantCookieValueForRedeem,
  TEACHING_PACKAGE_GRANT_COOKIE,
} from '@/lib/server/teaching-package/editor-grant';
import { WHITEBOARD_EVIDENCE_CONTENT_TYPE } from '@/lib/whiteboard/whiteboard-evidence-capture';
import { useDisposableGrantSecret } from '../../e2e/fixtures/signed-grants';
import { ensureDocumentSchema, ensureStageMetaSchema } from './helpers';
import { makeDocument, makeSlideScene } from '../agent-runtime/_stage-fixtures';

const stageId = 'native-stage-ck02';
const grant = {
  stageId,
  versionId: 'native-version-ck02',
  tenantId: 'fixture-tenant',
  capability: 'write',
  purpose: 'edit',
} as const;

function native(id: string, order: number, opId = id + '-drawing'): AppScene {
  const program: WhiteboardProgram = {
    episodeId: id,
    title: id,
    lang: 'en',
    steps: [
      {
        id: id + '-step',
        title: 'Read',
        say: 'Read the marked line.',
        sentences: [{ id: id + '-sentence', text: 'Read the marked line.' }],
        ops: [{ op: 'line', id: opId, x1: 40, x2: 120, y1: 40 * order, y2: 40 * order }],
      },
    ],
  };
  return makeScene(
    {
      id,
      stageId,
      outlineId: id,
      order,
      title: id,
      createdAt: 1,
      updatedAt: 1,
      actions: [],
    },
    { type: 'whiteboard-episode', formatVersion: 1, program },
  );
}

function withMovedInk(scene: AppScene): AppScene {
  const content = structuredClone(scene.content) as WhiteboardEpisodeContent;
  const drawing = content.program.steps[0]!.ops[0]!;
  if (drawing.op !== 'line') throw new Error('fixture requires a line');
  drawing.x1 += 30;
  return { ...scene, content } as AppScene;
}

const lead = native('lead', 1);
const target = native('target', 2);
const later = native('later', 3);

function reply(hard = false) {
  return whiteboardRuntimeMessage('evidence', {
    requestId: 'proof-1',
    episodeId: target.id,
    boxes: [
      { id: 'lead-drawing', x: 40, y: 40, w: 80, h: 0 },
      { id: 'target-drawing', x: 40, y: 80, w: 80, h: 0 },
    ],
    lint: {
      hard: hard
        ? [{ code: 'OUT_OF_BOARD', step: 2, ids: ['target-drawing'], msg: 'Measured overflow.' }]
        : [],
      soft: [{ code: 'STEP_COUNT', step: 1, ids: [], msg: 'Upstream benchmark size' }],
    },
    snapshots: [
      {
        stepId: 'target-step',
        state: {
          script: 'target',
          episodeId: 'target',
          stepId: 'target-step',
          atStep: 2,
          midStep: false,
          student_events: [],
          objects: [
            { id: 'lead-drawing', type: 'line', bbox: [40, 40, 80, 0], step: 1 },
            {
              id: 'target-drawing',
              type: 'line',
              bbox: [40, 80, 80, 0],
              step: 2,
              text: 'echo must not be stored',
            },
          ],
        },
      },
    ],
  });
}

describe('native authoring rendered evidence and freshness', () => {
  let db: PGlite;
  let pool: ConnectableQueryable;
  let store: ReturnType<typeof createOwnerBoundDocumentStore<AppScene, AppStage>>;
  let runtimeSha256: string;

  beforeEach(async () => {
    db = new PGlite();
    await db.waitReady;
    const query = db.query.bind(db);
    pool = {
      query,
      connect: async () => ({ query, release() {} }),
    } as unknown as ConnectableQueryable;
    await ensureDocumentSchema(pool);
    await ensureStageMetaSchema(pool);
    await ensureTeachingPackageSchema(pool);
    const preservation = whiteboardEvidenceAuthoringFence();
    const authority = teachingPackageStageGuardFence();
    store = createOwnerBoundDocumentStore<AppScene, AppStage>({
      pool: pool as never,
      ownerId: TEACHING_PACKAGE_STAGE_OWNER,
      validateScene: validateAppScene,
      validateStage: validateAppStage,
      mutationFence: async (queryable, operation, phase) => {
        if (phase === 'before') await authority(queryable, operation, phase);
        await preservation(queryable, operation, phase);
        if (phase === 'after') await authority(queryable, operation, phase);
      },
    });
    const doc = makeDocument(stageId, 'Render evidence', [lead, target, later]);
    await store.saveDocument({ ...doc, stage: { ...doc.stage, teachingMode: 'whiteboard' } });
    await insertVersion(pool, {
      id: grant.versionId,
      aggregate: { tenantId: grant.tenantId, learningItem: { type: 'lesson', id: 'evidence' } },
      version: 1,
      status: 'draft',
      currentStageId: stageId,
      teachingModel: LESSON_BUDGET_V16_TEACHING_MODEL,
      now: 1,
    });
    runtimeSha256 = await whiteboardEvidenceRuntimeHash();
  });

  afterEach(async () => {
    await db.close();
  });

  async function capture(evidence = reply()) {
    const manifest = await readStageFreshnessManifest(stageId, pool);
    const scenes = await readStageScenesOn(pool, stageId);
    const input = whiteboardEvidenceInput(stageId, target.id, scenes, runtimeSha256)!;
    return {
      stageRev: manifest.rev,
      sceneRev: manifest.scenes.find(({ id }) => id === target.id)!.rev,
      runtimeSha256,
      deliveryDigest: await whiteboardEvidenceDeliveryDigest(input.delivery),
      evidence,
    };
  }

  async function fresh() {
    const scenes = await readStageScenesOn(pool, stageId);
    return currentWhiteboardRenderedEvidence(
      stageId,
      scenes.find(({ id }) => id === target.id)!,
      scenes,
      runtimeSha256,
    );
  }

  it('hashes exact authored order, pinned runtime and predecessor ink, regardless of formatting or an unrelated later edit', async () => {
    const scenes = [lead, target, later];
    const digest = (scope: AppScene[], pin = runtimeSha256) =>
      whiteboardEvidenceInput(stageId, target.id, scope, pin)?.inputDigest;
    const original = digest(scenes);
    expect(original).toMatch(/^[a-f0-9]{64}$/);
    const formatting = JSON.parse(
      JSON.stringify(
        {
          ...target,
          content: {
            program: (target.content as WhiteboardEpisodeContent).program,
            formatVersion: 1,
            type: 'whiteboard-episode',
          },
        },
        null,
        4,
      ),
    ) as AppScene;
    expect(digest([lead, formatting, later])).toBe(original);
    expect(digest([lead, target, withMovedInk(later)])).toBe(original);
    expect(digest([{ ...lead, order: 3 }, target, { ...later, order: 1 }])).not.toBe(original);
    expect(digest([withMovedInk(lead), target, later])).not.toBe(original);
    expect(digest([lead, withMovedInk(target), later])).not.toBe(original);
    expect(digest(scenes, 'a'.repeat(64))).not.toBe(original);
  });

  it('stores only bounded normalized evidence, preserves scene content, and does not rewrite an identical capture', async () => {
    const initial = (await store.getScene(stageId, target.id))!;
    const submitted = await capture();
    const result = await saveWhiteboardRenderedEvidence(pool, grant, target.id, submitted);
    const stored = (await store.getScene(stageId, target.id))!;
    expect(stored.content).toEqual(initial.content);
    expect(stored.actions).toEqual(initial.actions);
    const record = await fresh();
    expect(record).toMatchObject({
      inputDigest: result.inputDigest,
      runtimeSha256,
      captureSceneRev: submitted.sceneRev,
      boxes: submitted.evidence.boxes,
      lint: { hard: [], soft: [{ code: 'STEP_COUNT', step: 1, ids: [] }] },
    });
    expect(record!.snapshots[0]!.objects[1]).toEqual({
      id: 'target-drawing',
      step: 2,
      type: 'line',
      bbox: [40, 80, 80, 0],
    });
    expect(await saveWhiteboardRenderedEvidence(pool, grant, target.id, await capture())).toEqual(
      result,
    );
  });

  it('refuses a late write after predecessor editing even with a refreshed target scene revision', async () => {
    const submitted = await capture();
    await store.putScene(stageId, withMovedInk(lead));
    await expect(
      saveWhiteboardRenderedEvidence(pool, grant, target.id, submitted),
    ).rejects.toMatchObject({ code: 'STALE_STATE' });
    const current = await capture();
    expect(current.sceneRev).toBe(submitted.sceneRev);
    await expect(
      saveWhiteboardRenderedEvidence(pool, grant, target.id, {
        ...submitted,
        stageRev: current.stageRev,
        sceneRev: current.sceneRev,
      }),
    ).rejects.toMatchObject({ code: 'STALE_STATE' });
    expect(await fresh()).toBeNull();
  });

  it('invalidates accepted evidence after a predecessor edit, while a later edit keeps it current', async () => {
    await saveWhiteboardRenderedEvidence(pool, grant, target.id, await capture());
    await store.putScene(stageId, withMovedInk(later));
    expect(await fresh()).toBeTruthy();
    await store.putScene(stageId, withMovedInk(lead));
    expect(await fresh()).toBeNull();
  });

  it('rejects mismatched grants and runtime identities without writing evidence', async () => {
    const submitted = await capture();
    await expect(
      saveWhiteboardRenderedEvidence(
        pool,
        { ...grant, capability: 'read', purpose: 'learner' },
        target.id,
        submitted,
      ),
    ).rejects.toMatchObject({ code: 'READ_ONLY_GRANT' });
    await expect(
      saveWhiteboardRenderedEvidence(
        pool,
        { ...grant, tenantId: 'another-tenant' },
        target.id,
        submitted,
      ),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      saveWhiteboardRenderedEvidence(pool, grant, target.id, {
        ...submitted,
        runtimeSha256: 'a'.repeat(64),
      }),
    ).rejects.toMatchObject({ code: 'STALE_STATE' });
    expect(await fresh()).toBeNull();
  });

  it('requires the saved development Teaching Model for evidence writes and warnings', async () => {
    await db.query(
      'UPDATE teaching_package_versions SET teaching_model_version = $2 WHERE id = $1',
      [grant.versionId, 'g5.v15'],
    );
    await expect(
      saveWhiteboardRenderedEvidence(pool, grant, target.id, await capture()),
    ).rejects.toMatchObject({ code: 'SCENE_RUNTIME_UNAVAILABLE' });
    const version = (await readVersionById(pool, grant.versionId))!;
    expect(
      await whiteboardRenderedEvidenceWarnings({
        version,
        gate: 'submit',
        queryable: pool,
        scenes: () => readStageScenesOn(pool, stageId),
      }),
    ).toEqual([]);
  });

  it('rejects original RT03 snapshots with future objects, foreign IDs or a learner event', async () => {
    const original = await capture();
    for (const corrupt of [
      (proof: typeof original) => {
        proof.evidence.snapshots[0]!.state.objects[0]!.id = 'later-drawing';
      },
      (proof: typeof original) => {
        proof.evidence.snapshots[0]!.state.objects[0]!.step = 3;
      },
      (proof: typeof original) => {
        proof.evidence.snapshots[0]!.state.episodeId = 'later';
      },
      (proof: typeof original) => {
        proof.evidence.snapshots[0]!.state.student_events = [
          {
            widgetId: 'widget',
            kind: 'seasons',
            event: 'change',
            param: 'view',
            from: 'old',
            to: 'new',
          },
        ];
      },
    ]) {
      const proof = structuredClone(original);
      corrupt(proof);
      await expect(
        saveWhiteboardRenderedEvidence(pool, grant, target.id, proof),
      ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    }
    expect(await fresh()).toBeNull();
  });

  it('bounds streamed input and rejects malformed protocol fields before the write', async () => {
    await expect(
      readWhiteboardEvidenceCapture(
        new Request('http://localhost', {
          method: 'PUT',
          body: ' '.repeat(MAX_WHITEBOARD_EVIDENCE_BYTES + 1),
        }),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    const proof = await capture();
    proof.evidence.boxes[0]!.w = -1;
    await expect(
      readWhiteboardEvidenceCapture(
        new Request('http://localhost', {
          method: 'PUT',
          body: JSON.stringify(proof),
        }),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  });

  it('rejects forged evidence on an ordinary scene save and keeps only the server copy until authored content changes', async () => {
    const fabricated = {
      inputDigest: 'fake',
      runtimeSha256,
      captureStageRev: 1,
      captureSceneRev: 1,
      boxes: [],
      lint: { hard: [], soft: [] },
      snapshots: [],
    };
    await store.putScene(stageId, {
      ...target,
      visualValidation: { whiteboardEpisode: fabricated },
    });
    expect(
      (await store.getScene(stageId, target.id))?.visualValidation?.whiteboardEpisode,
    ).toBeUndefined();
    await saveWhiteboardRenderedEvidence(pool, grant, target.id, await capture());
    const original = await fresh();
    await store.putScene(stageId, {
      ...target,
      actions: [
        { type: 'speech', id: 'voice', text: 'Read the marked line.', audioId: 'recorded-clip' },
      ],
      visualValidation: { whiteboardEpisode: fabricated },
    });
    expect(await fresh()).toEqual(original);
    await store.putScene(stageId, withMovedInk(target));
    expect(await fresh()).toBeNull();
    expect(
      (await store.getScene(stageId, target.id))?.visualValidation?.whiteboardEpisode,
    ).toBeUndefined();
  });

  it('registers missing and unresolved native render warnings at both gates without adding a legacy warning', async () => {
    const version = (await readVersionById(pool, grant.versionId))!;
    const warnings = async (gate: 'submit' | 'approve') =>
      whiteboardRenderedEvidenceWarnings({
        version,
        gate,
        queryable: pool,
        scenes: () => readStageScenesOn(pool, stageId),
      });
    for (const gate of ['submit', 'approve'] as const) {
      expect(WARNING_SOURCES[gate]).toContain(whiteboardRenderedEvidenceWarnings);
      expect(await warnings(gate)).toContainEqual(
        expect.objectContaining({
          code: WHITEBOARD_RENDER_EVIDENCE_MISSING,
          scope: expect.objectContaining({ sceneIds: [target.id] }),
        }),
      );
    }
    await saveWhiteboardRenderedEvidence(pool, grant, target.id, await capture(reply(true)));
    for (const gate of ['submit', 'approve'] as const) {
      expect(await warnings(gate)).toContainEqual(
        expect.objectContaining({
          code: WHITEBOARD_RENDER_DEFECT,
          accepterRole: gate === 'approve' ? 'reviewer' : 'teacher',
          scope: expect.objectContaining({ sceneIds: [target.id] }),
        }),
      );
    }
    await saveWhiteboardRenderedEvidence(pool, grant, target.id, await capture());
    expect((await warnings('submit')).some(({ scope }) => scope.sceneIds.includes(target.id))).toBe(
      false,
    );
    const legacy = [makeSlideScene('legacy', stageId, 1)];
    expect(
      await whiteboardRenderedEvidenceWarnings({
        version,
        gate: 'submit',
        queryable: pool,
        scenes: async () => legacy,
      }),
    ).toEqual([]);
  });
  it('routes capture through the exact authoring PUT with the signed write grant and refuses learner or preview grants', async () => {
    const secret = useDisposableGrantSecret();
    vi.stubEnv('DATABASE_URL', 'postgres://whiteboard-evidence-' + randomUUID());
    vi.stubEnv('ASSET_S3_BUCKET', '');
    try {
      const { handlePersistenceRequest } = await import('@/app/api/persistence/[...path]/route');
      const proof = await capture();
      const request = (purpose: 'edit' | 'preview' | 'learner') => {
        const { token } = buildEditorGrantPayload({
          ...grant,
          purpose,
          capability: purpose === 'edit' ? 'write' : 'read',
        });
        const cookie = grantCookieValueForRedeem(new Headers(), token, stageId);
        return handlePersistenceRequest(
          new Request(`http://localhost/api/persistence/documents/${stageId}/scenes/${target.id}`, {
            method: 'PUT',
            body: JSON.stringify(proof),
            headers: {
              'Content-Type': WHITEBOARD_EVIDENCE_CONTENT_TYPE,
              cookie: TEACHING_PACKAGE_GRANT_COOKIE + '=' + encodeURIComponent(cookie),
            },
          }),
          { poolFactory: () => pool as never },
        );
      };
      for (const purpose of ['learner', 'preview'] as const) {
        expect((await request(purpose)).status).toBe(403);
        expect(await fresh()).toBeNull();
      }
      const saved = await request('edit');
      expect(saved.status).toBe(200);
      expect(saved.headers.get('x-tp-scene-revs-result')).toBeTruthy();
      expect(await fresh()).toBeTruthy();
      expect((await request('edit')).status).toBe(409);
    } finally {
      vi.unstubAllEnvs();
      secret.restore();
    }
  });
});
