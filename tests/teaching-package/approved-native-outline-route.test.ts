import { randomUUID } from 'node:crypto';

import { PGlite } from '@electric-sql/pglite';
import { readStageFreshnessManifest } from '@openmaic/storage';
import type { ConnectableQueryable } from '@openmaic/storage/server/reference';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GET } from '@/app/api/teaching-packages/[id]/outline/route';
import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
import type { AppStage } from '@/lib/document-store/persistence-types';
import { createOwnerBoundDocumentStore } from '@/lib/persistence/owner-bound-document-store';
import { getServerPersistenceProvider } from '@/lib/persistence/server-provider';
import { insertVersion } from '@/lib/persistence/teaching-package';
import { sha256Hex } from '@/lib/server/speech/delivery-instructions';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import { canonicalJson } from '@/lib/server/teaching-package/package-review-input';
import { teachingPackageStageGuardFence } from '@/lib/server/teaching-package/stage-guard';
import type { LegacySpeechAction } from '@/lib/types/action';
import type { AppScene } from '@/lib/types/stage';
import { makeDocument, makeSlideScene } from '../agent-runtime/_stage-fixtures';
import {
  EPISODE_PRIVATE_STRINGS,
  whiteboardEpisodeScene,
} from '../fixtures/whiteboard-episode/episode-scene';

const gate = 'TEACHING_ENGINE_WHITEBOARD_STAFF_PREVIEW_QUALIFIED';
const serviceKey = 'disposable-native-outline-key';
const stageId = 'stage-native-outline';
const versionId = 'tpv-native-outline';
const tenantId = 'outline-tenant';
const learningItem = { type: 'lesson' as const, id: 'native-outline' };

function request(options: { auth?: string; tenant?: string; item?: string } = {}) {
  const query = new URLSearchParams({
    tenantId: options.tenant ?? tenantId,
    learningItemType: learningItem.type,
    learningItemId: options.item ?? learningItem.id,
  });
  return GET(
    new NextRequest(`http://localhost/api/teaching-packages/${versionId}/outline?${query}`, {
      headers: { authorization: `Bearer ${options.auth ?? serviceKey}` },
    }),
    { params: Promise.resolve({ id: versionId }) },
  );
}

describe('approved native episode step metadata service handoff', () => {
  let db: PGlite;
  let fixture: Awaited<ReturnType<typeof setup>>;

  async function setup() {
    db = new PGlite();
    await db.waitReady;
    const query = db.query.bind(db);
    const pool = {
      query,
      connect: async () => ({ query, release() {} }),
      end: () => db.close(),
    } as unknown as ConnectableQueryable;
    await getServerPersistenceProvider(process.env.DATABASE_URL!, () => pool as never);
    const store = createOwnerBoundDocumentStore<AppScene, AppStage>({
      pool: pool as never,
      ownerId: TEACHING_PACKAGE_STAGE_OWNER,
      validateScene: validateAppScene,
      validateStage: validateAppStage,
      mutationFence: teachingPackageStageGuardFence(),
    });

    const native = whiteboardEpisodeScene('native-scene', stageId, 1);
    if (native.content.type !== 'whiteboard-episode') throw new Error('expected native fixture');
    native.outlineId = native.content.program.episodeId;
    const { program } = native.content;
    native.actions = [
      {
        id: 'narration',
        type: 'speech',
        text: program.steps[0]!.say,
        audioId: 'PRIVATE_AUDIO_REF',
        audioUrl: '/api/classroom-media/stage-native-outline/audio/PRIVATE_AUDIO.wav',
      } as LegacySpeechAction,
    ];
    const quiz: AppScene = {
      ...makeSlideScene('check-scene', stageId, 2, 'Check'),
      type: 'quiz',
      content: {
        type: 'quiz',
        questions: [
          {
            id: 'q',
            type: 'single',
            question: 'Question?',
            options: [
              { label: 'One', value: '1' },
              { label: 'Two', value: '2' },
            ],
            answer: ['2'],
            analysis: 'PRIVATE_QUIZ_KEY',
          },
        ],
      },
    };
    const doc = makeDocument(stageId, 'Native approved outline', [quiz, native]);
    await store.saveDocument({ ...doc, stage: { ...doc.stage, teachingMode: 'whiteboard' } });
    await insertVersion(pool, {
      id: versionId,
      aggregate: { tenantId, learningItem },
      version: 1,
      status: 'approved',
      currentStageId: stageId,
      teachingMode: 'whiteboard',
      teachingModel: { key: 'g5', version: 'g5.v16' },
      now: 1,
    });
    const { rev } = await readStageFreshnessManifest(stageId, pool);
    await setSubmittedRevision(rev);
    return { store, native, program, rev, setSubmittedRevision };

    function setSubmittedRevision(revision: number | null) {
      return pool.query(
        'UPDATE teaching_package_versions SET submitted_stage_rev = $2 WHERE id = $1',
        [versionId, revision],
      );
    }
  }

  beforeEach(async () => {
    vi.stubEnv('DATABASE_URL', `postgres://native-outline-${randomUUID()}`);
    vi.stubEnv('ASSET_S3_BUCKET', '');
    vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', serviceKey);
    vi.stubEnv(gate, 'true');
    fixture = await setup();
  });

  afterEach(async () => {
    await db.close();
    vi.unstubAllEnvs();
  });

  it('returns only exact version/revision-scoped native metadata to the service', async () => {
    const response = await request();
    expect(response.status).toBe(200);
    const text = await response.text();
    const { scenes } = JSON.parse(text);
    expect(scenes[0].nativeEpisode).toEqual({
      episodeId: fixture.program.episodeId,
      stageRevision: fixture.rev,
      programDigest: sha256Hex(canonicalJson(fixture.program)),
      stepIds: ['step-wb-1'],
      firstUnverifiedStepId: null,
    });
    expect(scenes[1]).toEqual({
      sceneId: 'check-scene',
      heldActivityIds: [],
      order: 2,
      type: 'quiz',
      title: 'Check',
      stageKey: null,
      flowIndex: null,
      contentRole: null,
      hasNarration: false,
    });
    for (const withheld of [
      ...EPISODE_PRIVATE_STRINGS.filter(
        (value) => value !== 'episode-wb-1' && value !== 'step-wb-1',
      ),
      'PRIVATE_AUDIO',
      'PRIVATE_QUIZ_KEY',
      'Question?',
      '"program"',
      '"questions"',
    ])
      expect(text).not.toContain(withheld);
  });

  it('omits the extension while qualification is off or the submitted pin is missing or stale', async () => {
    vi.stubEnv(gate, '');
    const gated = await request();
    expect(gated.status).toBe(200);
    const closed = await gated.text();
    expect(JSON.parse(closed).scenes[0]).not.toHaveProperty('nativeEpisode');
    vi.stubEnv(gate, 'true');
    for (const revision of [null, fixture.rev + 1]) {
      await fixture.setSubmittedRevision(revision);
      expect(await (await request()).text()).toBe(closed);
    }
  });

  it('preserves service authentication, tenant/item isolation, and approved Stage immutability', async () => {
    expect((await request({ auth: 'wrong' })).status).toBe(401);
    expect((await request({ tenant: 'foreign' })).status).toBe(404);
    expect((await request({ item: 'foreign' })).status).toBe(404);
    const before = await (await request()).text();
    await expect(
      fixture.store.putScene(stageId, { ...fixture.native, title: 'Changed' }),
    ).rejects.toMatchObject({
      name: 'TeachingPackageStageLockedError',
      reason: 'approved',
    });
    expect(await (await request()).text()).toBe(before);
  });
});
