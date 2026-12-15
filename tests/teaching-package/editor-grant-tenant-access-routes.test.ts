/**
 * Roles Module phase 1, owner decisions D-O1-1 and D-O1-2 (19 Oct 2026).
 *
 * With `ACCESS_CODE` on, a browser holding no access cookie reaches
 * `GET /api/stage-meta/:id` and `GET /api/classroom-media/:id/…` through the
 * editor-grant exemption. Both handlers then accept only an `edit` or `preview`
 * grant for that Stage whose tenant owns the Stage, the grant a teacher's (or an
 * admin's) editor handoff produces. Learner grants are not accepted: a learner
 * keeps the signed media links. The access cookie and a deployment without
 * `ACCESS_CODE` behave as before.
 */
import {
  mkdirSync,
  mkdtempSync,
  promises as fs,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { readStageFreshnessManifest } from '@openmaic/storage';

import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
import { createOwnerBoundDocumentStore } from '@/lib/persistence/owner-bound-document-store';
import { ensureDocumentSchema, ensureStageMetaSchema } from '@/tests/teaching-package/helpers';
import {
  ensureTeachingPackageSchema,
  insertVersion,
  readVersion,
  recordComparisonCandidate,
} from '@/lib/persistence/teaching-package';
import { createAccessToken } from '@/lib/server/access-token';
import {
  buildEditorGrantPayload,
  readEditorGrants,
} from '@/lib/server/teaching-package/editor-grant';
import { signLearnerMediaUrls } from '@/lib/server/teaching-package/classroom-media-signature';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import { teachingPackageStageGuardFence } from '@/lib/server/teaching-package/stage-guard';
import type { AppScene } from '@/lib/types/stage';
import type { AppStage } from '@/lib/document-store/persistence-types';
import { makeDocument, makeSlideScene } from '../agent-runtime/_stage-fixtures';
import { whiteboardEpisodeScene } from '../fixtures/whiteboard-episode/episode-scene';

const CODE = 'd-o1-access-code';
const TENANT = 'tenant-test';
const OTHER_TENANT = 'tenant-other';
const HOURS_9_MS = 9 * 60 * 60 * 1000;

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

type Purpose = 'edit' | 'preview' | 'learner';

describe('D-O1-1 / D-O1-2: the teacher editor grant on stage-meta and classroom-media', () => {
  let pool: PGlitePool;
  let mediaDir: string;
  let counter = 0;
  const nextId = (prefix: string) => `${prefix}-do1-${(counter += 1)}`;
  const qp = () => pool as never;

  beforeEach(async () => {
    vi.resetModules();
    vi.unstubAllEnvs();
    vi.stubEnv('DATABASE_URL', `postgres://do1-${randomUUID()}`);
    vi.stubEnv('ASSET_S3_BUCKET', '');
    vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'do1-grant-key');
    vi.stubEnv('ACCESS_CODE', CODE);
    mediaDir = realpathSync(mkdtempSync(join(tmpdir(), 'do1-classroom-media-')));
    vi.stubEnv('OPENMAIC_CLASSROOMS_DIR', mediaDir);
    const db = new PGlite();
    await db.waitReady;
    pool = new PGlitePool(db);
    const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
    await getServerPersistenceProvider(process.env.DATABASE_URL!, () => pool as never);
    await ensureDocumentSchema(qp());
    await ensureStageMetaSchema(qp());
    await ensureTeachingPackageSchema(qp());
  });

  afterEach(async () => {
    await pool.end();
    rmSync(mediaDir, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  async function saveStageDocument(
    stageId: string,
    includeHeldImage = false,
    native = false,
  ): Promise<void> {
    const sceneId = `${stageId}-s0`;
    const scene = native
      ? whiteboardEpisodeScene(sceneId, stageId, 0)
      : makeSlideScene(sceneId, stageId, 0);
    scene.actions = [
      {
        type: 'speech',
        id: 'a1',
        text: native ? 'نكتب المعادلة الأولى.' : 'Narration',
        audioId: audioUrl(stageId),
      },
    ];
    if (includeHeldImage) {
      (scene.content as { canvas: { elements: unknown[] } }).canvas.elements.push({
        id: 'held-image',
        type: 'image',
        src: `/api/classroom-media/${stageId}/media/held.png`,
      });
    }
    await createOwnerBoundDocumentStore<AppScene, AppStage>({
      pool,
      ownerId: TEACHING_PACKAGE_STAGE_OWNER,
      validateScene: validateAppScene,
      validateStage: validateAppStage,
      mutationFence: teachingPackageStageGuardFence(),
    }).saveDocument(makeDocument(stageId, 'D-O1', [scene]));
  }

  /** A tenant's draft Stage: the document, its version, and one audio file. */
  /** A tenant's Stage of one lesson (a fresh lesson unless `lessonId` is given). */
  async function seedStage(
    options: {
      tenantId?: string;
      lessonId?: string;
      version?: number;
      status?: 'draft' | 'approved' | 'superseded';
      includeHeldImage?: boolean;
    } = {},
  ): Promise<{ stageId: string; versionId: string; lessonId: string }> {
    const tenantId = options.tenantId ?? TENANT;
    const lessonId = options.lessonId ?? nextId('li');
    const stageId = nextId('stage');
    await saveStageDocument(stageId, options.includeHeldImage);
    const versionId = nextId('tpv');
    await insertVersion(qp(), {
      id: versionId,
      aggregate: { tenantId, learningItem: { type: 'lesson', id: lessonId } },
      version: options.version ?? 1,
      status: options.status ?? 'draft',
      currentStageId: stageId,
      currentAttemptId: null,
      teachingModel: { key: 'g5', version: 'g5.v1' },
      now: 1,
    });
    mkdirSync(join(mediaDir, stageId, 'audio'), { recursive: true });
    writeFileSync(join(mediaDir, stageId, 'audio', 'tts_a1.mp3'), 'mp3-bytes');
    return { stageId, versionId, lessonId };
  }

  function grantToken(
    stageId: string,
    versionId: string,
    options: {
      capability?: 'read' | 'write';
      purpose?: Purpose;
      tenantId?: string;
      now?: number;
    } = {},
  ): string {
    return buildEditorGrantPayload({
      tenantId: options.tenantId ?? TENANT,
      versionId,
      stageId,
      capability: options.capability ?? 'write',
      ...(options.purpose ? { purpose: options.purpose } : {}),
      ...(options.now !== undefined ? { now: options.now } : {}),
    }).token;
  }

  const grantCookie = (...tokens: string[]) =>
    `teaching_package_grant=${encodeURIComponent(JSON.stringify(tokens))}`;
  const accessCookie = () => `openmaic_access=${createAccessToken(CODE)}`;

  /** The refusal cases every handler must answer the same way. */
  function refusedCookies(
    stageId: string,
    versionId: string,
    otherStage: string,
    otherVersion: string,
  ) {
    const good = grantToken(stageId, versionId);
    const [body, signature] = good.split('.');
    const flipped = `${signature.slice(0, -1)}${signature.endsWith('0') ? '1' : '0'}`;
    // The other tenant's payload under this grant's original signature.
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    const edited = Buffer.from(JSON.stringify({ ...payload, tenantId: OTHER_TENANT })).toString(
      'base64url',
    );
    return {
      'no cookie': undefined,
      'learner grant': grantCookie(
        grantToken(stageId, versionId, { capability: 'read', purpose: 'learner' }),
      ),
      'forged grant': grantCookie('forged.token'),
      'grant with an altered signature': grantCookie(`${body}.${flipped}`),
      'grant with an edited payload': grantCookie(`${edited}.${signature}`),
      'expired grant': grantCookie(
        grantToken(stageId, versionId, { now: Date.now() - HOURS_9_MS }),
      ),
      'another Stage grant': grantCookie(grantToken(otherStage, otherVersion)),
      'another tenant grant': grantCookie(
        grantToken(stageId, versionId, { tenantId: OTHER_TENANT }),
      ),
    } as Record<string, string | undefined>;
  }

  async function stageMeta(stageId: string, cookie?: string): Promise<Response> {
    const { GET } = await import('@/app/api/stage-meta/[stageId]/route');
    const request = new NextRequest(`http://te.test/api/stage-meta/${stageId}`, {
      headers: cookie ? { cookie } : {},
    });
    return GET(request, { params: Promise.resolve({ stageId }) });
  }

  async function media(url: string, cookie?: string, range?: string): Promise<Response> {
    const { GET } = await import('@/app/api/classroom-media/[classroomId]/[...path]/route');
    const request = new NextRequest(new URL(url, 'http://te.test'), {
      headers: { ...(cookie ? { cookie } : {}), ...(range ? { range } : {}) },
    });
    const [, , , classroomId, ...segments] = request.nextUrl.pathname.split('/');
    return GET(request, {
      params: Promise.resolve({
        classroomId: classroomId!,
        path: segments.map((segment) => decodeURIComponent(segment)),
      }),
    });
  }

  const audioUrl = (stageId: string) => `/api/classroom-media/${stageId}/audio/tts_a1.mp3`;

  it('binds archived comparison reads to the exact signed Stage revision through mint and redemption', async () => {
    vi.stubEnv('OPENMAIC_AGENT_RUNTIME_ENABLED', 'true');
    vi.stubEnv('PERSISTENCE_DEV_TOKEN', 'comparison-test-dev-token');
    const { stageId, versionId } = await seedStage({ includeHeldImage: true });
    const currentStageId = nextId('stage');
    await saveStageDocument(currentStageId);
    await pool.query('UPDATE teaching_package_versions SET current_stage_id = $1 WHERE id = $2', [
      currentStageId,
      versionId,
    ]);
    const version = (await readVersion(qp(), versionId, { tenantId: TENANT }))!;
    const revision = (await readStageFreshnessManifest(stageId, qp())).rev;
    await recordComparisonCandidate(qp(), version, { teachingMode: 'slide', stageId, revision });

    const { POST: mint } = await import('@/app/api/teaching-packages/[id]/editor-handoff/route');
    const { GET: redeem } = await import('@/app/api/teaching-packages/editor-handoff/route');
    const requestHandoff = (mode: string, selector = { stageId, revision }, tenantId = TENANT) =>
      mint(
        new NextRequest(`http://te.test/api/teaching-packages/${versionId}/editor-handoff`, {
          method: 'POST',
          headers: { authorization: 'Bearer do1-grant-key', 'content-type': 'application/json' },
          body: JSON.stringify({
            tenantContext: { tenantId },
            actorRef: 'test-actor',
            mode,
            comparisonCandidate: selector,
          }),
        }),
        { params: Promise.resolve({ id: versionId }) },
      );
    expect((await requestHandoff('edit')).status).toBe(400);
    expect((await requestHandoff('learner')).status).toBe(400);
    expect((await requestHandoff('preview', { stageId: currentStageId, revision })).status).toBe(
      409,
    );
    expect((await requestHandoff('preview', { stageId, revision }, OTHER_TENANT)).status).toBe(404);
    const mintResponse = await requestHandoff('preview');
    expect(mintResponse.status).toBe(200);
    const minted = await mintResponse.json();
    expect(minted).toMatchObject({
      stageId,
      capability: 'read',
      comparisonCandidate: { stageId, revision },
    });
    const redeemRequest = new NextRequest(new URL(minted.url, 'http://te.test'), {
      headers: { accept: 'application/json' },
    });
    const redeemed = await redeem(redeemRequest);
    expect(redeemed.status).toBe(200);
    const cookie = redeemed.headers
      .getSetCookie()
      .find((entry) => entry.startsWith('teaching_package_grant='))!
      .split(';')[0]!;
    expect(readEditorGrants(new Headers({ cookie }))[0]).toMatchObject({
      stageId,
      capability: 'read',
      purpose: 'preview',
      comparisonRevision: revision,
    });
    const { handlePersistenceRequest } = await import('@/app/api/persistence/[...path]/route');
    const documentUrl = `http://te.test/api/persistence/documents/${stageId}`;
    const requestDocument = (cookie?: string, authorization?: string) =>
      handlePersistenceRequest(
        new Request(documentUrl, {
          headers: { ...(cookie ? { cookie } : {}), ...(authorization ? { authorization } : {}) },
        }),
      );
    const doc = await requestDocument(cookie);
    expect(doc.status).toBe(200);
    expect(await doc.json()).toMatchObject({ stage: { id: stageId } });
    expect(doc.headers.get('cache-control')).toBe('private, no-store');
    const write = await handlePersistenceRequest(
      new Request(documentUrl, { method: 'DELETE', headers: { cookie } }),
    );
    expect(write.status).toBe(403);
    const meta = await stageMeta(stageId, cookie);
    expect(meta.status).toBe(200);
    expect(await meta.json()).toMatchObject({ isOwner: false });
    const file = await media(audioUrl(stageId), cookie);
    expect(file.status).toBe(200);
    expect(file.headers.get('cache-control')).toBe('private, no-store');
    expect(await file.text()).toBe('mp3-bytes');

    const retiredEdit = grantCookie(grantToken(stageId, versionId, { purpose: 'edit' }));
    const heldBytes = Buffer.from('confirmed held image');
    mkdirSync(join(mediaDir, stageId, 'media'));
    writeFileSync(join(mediaDir, stageId, 'media', 'held.png'), heldBytes);
    const { getVerdictStore } = await import('@/lib/server/visual-compliance');
    const { resolveMoeBrandProfile } = await import('@/lib/server/visual-compliance/brand-profile');
    const { visualChecksum } = await import('@/lib/server/visual-compliance/screen-visual');
    await (
      await getVerdictStore()
    ).put({
      profileId: resolveMoeBrandProfile().id,
      checksum: visualChecksum(heldBytes),
      verdict: 'rejected',
      reasons: ['operator-confirmed'],
      method: 'operator',
      screenedAt: 1,
      confirmedBy: 'operator:test',
    });
    const comparisonToken = JSON.parse(decodeURIComponent(cookie.split('=')[1]!))[0] as string;
    const mixed = grantCookie(comparisonToken, grantToken(stageId, versionId, { purpose: 'edit' }));
    expect((await media(`/api/classroom-media/${stageId}/media/held.png`, mixed)).status).toBe(404);
    const devAuth = 'Bearer comparison-test-dev-token';
    const { GET: getRawStage } = await import('@/app/api/stages/[id]/route');
    const { GET: getRawScenes } = await import('@/app/api/stages/[id]/scenes/route');
    const rawParams = { params: Promise.resolve({ id: stageId }) };
    expect(
      (
        await getRawStage(
          new NextRequest(`http://te.test/api/stages/${stageId}`, { headers: { cookie } }),
          rawParams,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await getRawScenes(
          new NextRequest(`http://te.test/api/stages/${stageId}/scenes?ids=${stageId}-s0`, {
            headers: { cookie },
          }),
          rawParams,
        )
      ).status,
    ).toBe(404);
    vi.stubEnv('ACCESS_CODE', '');
    expect((await requestDocument(retiredEdit, devAuth)).status).toBe(404);
    expect((await requestDocument(undefined, devAuth)).status).toBe(404);
    expect((await stageMeta(stageId, retiredEdit)).status).toBe(404);
    expect((await media(audioUrl(stageId), retiredEdit)).status).toBe(404);
    expect((await media(audioUrl(stageId))).status).toBe(404);

    await pool.query('UPDATE document_stage_revision SET rev = rev + 1 WHERE stage_id = $1', [
      stageId,
    ]);
    expect((await redeem(redeemRequest)).status).toBe(409);
    expect((await requestDocument(cookie, devAuth)).status).toBe(404);
    expect((await stageMeta(stageId, cookie)).status).toBe(404);
    expect((await media(audioUrl(stageId), cookie)).status).toBe(404);
  });

  it('honors an active comparison only at its exact revision and leaves the ordinary edit grant usable', async () => {
    const { stageId, versionId } = await seedStage();
    const version = (await readVersion(qp(), versionId, { tenantId: TENANT }))!;
    const revision = (await readStageFreshnessManifest(stageId, qp())).rev;
    await recordComparisonCandidate(qp(), version, { teachingMode: 'slide', stageId, revision });
    const comparisonCookie = grantCookie(
      buildEditorGrantPayload({
        tenantId: TENANT,
        versionId,
        stageId,
        capability: 'read',
        purpose: 'preview',
        comparisonRevision: revision,
      }).token,
    );
    const editCookie = grantCookie(grantToken(stageId, versionId, { purpose: 'edit' }));
    const preview = await stageMeta(stageId, comparisonCookie);
    expect(preview.status).toBe(200);
    expect(await preview.json()).toMatchObject({ isOwner: false });

    await pool.query('UPDATE document_stage_revision SET rev = rev + 1 WHERE stage_id = $1', [
      stageId,
    ]);
    vi.stubEnv('ACCESS_CODE', '');
    expect((await stageMeta(stageId, comparisonCookie)).status).toBe(404);
    expect((await media(audioUrl(stageId), comparisonCookie)).status).toBe(404);
    const edit = await stageMeta(stageId, editCookie);
    expect(edit.status).toBe(200);
    expect(await edit.json()).toMatchObject({ isOwner: true });
  });

  describe('GET /api/stage-meta/:id (D-O1-2)', () => {
    it('answers a teacher edit grant with isOwner true, and a preview grant read-only', async () => {
      const { stageId, versionId } = await seedStage();

      const edit = await stageMeta(
        stageId,
        grantCookie(grantToken(stageId, versionId, { purpose: 'edit' })),
      );
      expect(edit.status).toBe(200);
      await expect(edit.json()).resolves.toMatchObject({ isOwner: true });

      const legacyWrite = await stageMeta(stageId, grantCookie(grantToken(stageId, versionId)));
      await expect(legacyWrite.json()).resolves.toMatchObject({ isOwner: true });

      const preview = await stageMeta(
        stageId,
        grantCookie(grantToken(stageId, versionId, { capability: 'read', purpose: 'preview' })),
      );
      expect(preview.status).toBe(200);
      await expect(preview.json()).resolves.toMatchObject({ isOwner: false });
    });

    it('refuses every other caller with the absent-Stage 404 and mints no cookie', async () => {
      const { stageId, versionId } = await seedStage();
      const other = await seedStage();
      const absent = await stageMeta(`stage-never-${randomUUID()}`, accessCookie());
      expect(absent.status).toBe(404);
      const absentBody = await absent.json();

      for (const [label, cookie] of Object.entries(
        refusedCookies(stageId, versionId, other.stageId, other.versionId),
      )) {
        const response = await stageMeta(stageId, cookie);
        expect(response.status, label).toBe(404);
        expect(await response.json(), label).toEqual(absentBody);
        expect(response.headers.get('set-cookie'), label).toBeNull();
        expect(response.headers.get('cache-control'), label).toBe('no-store');
      }
    });

    it('looks the grant up for the exact id it receives (a `.rsc` suffix finds none)', async () => {
      const { stageId, versionId } = await seedStage();
      const response = await stageMeta(
        `${stageId}.rsc`,
        grantCookie(grantToken(stageId, versionId)),
      );
      expect(response.status).toBe(404);
      expect(response.headers.get('set-cookie')).toBeNull();
    });

    it('refuses a grant whose tenant does not own the Stage, even for the right Stage id', async () => {
      const { stageId } = await seedStage({ tenantId: OTHER_TENANT });
      const response = await stageMeta(stageId, grantCookie(grantToken(stageId, 'tpv-x')));
      expect(response.status).toBe(404);
    });

    it('keeps the admin access cookie and a deployment without ACCESS_CODE unchanged', async () => {
      const { stageId } = await seedStage();
      const admin = await stageMeta(stageId, accessCookie());
      expect(admin.status).toBe(200);
      await expect(admin.json()).resolves.toMatchObject({ isOwner: false });

      vi.stubEnv('ACCESS_CODE', '');
      const open = await stageMeta(stageId);
      expect(open.status).toBe(200);
    });
  });

  describe('GET /api/classroom-media/:id/… (D-O1-1)', () => {
    it('serves the Stage media to a teacher edit or preview grant of its own tenant', async () => {
      const { stageId, versionId } = await seedStage();
      for (const token of [
        grantToken(stageId, versionId, { purpose: 'edit' }),
        grantToken(stageId, versionId, { capability: 'read', purpose: 'preview' }),
        grantToken(stageId, versionId),
      ]) {
        const response = await media(audioUrl(stageId), grantCookie(token));
        expect(response.status).toBe(200);
        expect(await response.text()).toBe('mp3-bytes');
        // A shared cache may not keep it, exactly as for the access cookie.
        expect(response.headers.get('cache-control')).toBe('private, max-age=86400, immutable');
      }
    });

    it('refuses learner, forged, expired, other-Stage and other-tenant grants (401)', async () => {
      const { stageId, versionId } = await seedStage();
      const other = await seedStage();
      for (const [label, cookie] of Object.entries(
        refusedCookies(stageId, versionId, other.stageId, other.versionId),
      )) {
        const response = await media(audioUrl(stageId), cookie);
        expect(response.status, label).toBe(401);
        expect(response.headers.get('cache-control'), label).toBe('no-store');
      }
    });

    it('keeps the learner signed link working, with or without a learner grant', async () => {
      const { stageId, versionId } = await seedStage();
      const exp = Math.floor(Date.now() / 1000) + 3600;
      const signed = signLearnerMediaUrls(audioUrl(stageId), exp);
      expect(signed).not.toBe(audioUrl(stageId));
      expect((await media(signed)).status).toBe(200);
      const learner = grantCookie(
        grantToken(stageId, versionId, { capability: 'read', purpose: 'learner' }),
      );
      expect((await media(signed, learner)).status).toBe(200);
      expect((await media(audioUrl(stageId), learner)).status).toBe(401);
    });

    it('fails closed when server persistence is not configured', async () => {
      const { stageId, versionId } = await seedStage();
      vi.stubEnv('DATABASE_URL', '');
      const response = await media(audioUrl(stageId), grantCookie(grantToken(stageId, versionId)));
      expect(response.status).toBe(401);
    });

    it('keeps the admin access cookie and a deployment without ACCESS_CODE unchanged', async () => {
      const { stageId } = await seedStage();
      expect((await media(audioUrl(stageId), accessCookie())).status).toBe(200);
      expect((await media(audioUrl(stageId))).status).toBe(401);
      vi.stubEnv('ACCESS_CODE', '');
      const open = await media(audioUrl(stageId));
      expect(open.status).toBe(200);
      expect(open.headers.get('cache-control')).toBe('public, max-age=86400, immutable');
    });
  });

  describe('WB-DL02 native narration media boundary', () => {
    const learnerScope = (lessonId: string) => ({
      tenantId: TENANT,
      studentRef: 'test-student',
      learningItemId: lessonId,
      learningItemType: 'lesson',
    });

    it('guards native audio before Stage persistence with the ordinary gate open', async () => {
      vi.stubEnv('DATABASE_URL', '');
      vi.stubEnv('ACCESS_CODE', '');
      const { markNativeNarrationStage } =
        await import('@/lib/server/teaching-package/protected-stage-marker');
      const stageId = nextId('unpersisted');
      const dir = join(mediaDir, stageId, 'audio');
      mkdirSync(dir, { recursive: true });
      // Two producers can agree on the same marker through exclusive creation.
      await Promise.all([markNativeNarrationStage(stageId), markNativeNarrationStage(stageId)]);
      writeFileSync(join(dir, 'tts_a1.mp3'), 'native-audio');

      const refused = await media(audioUrl(stageId), undefined, 'bytes=100-');
      expect(refused.status).toBe(404);
      expect(refused.headers.get('content-range')).toBeNull();
      expect(refused.headers.get('cache-control')).toBe('no-store');
      expect(await refused.json()).toEqual({ error: 'Not found' });
      const markerUrl = `/api/classroom-media/${stageId}/.native-narration-protected`;
      expect((await media(markerUrl)).status).toBe(404);

      const ordinaryId = nextId('ordinary');
      const ordinaryDir = join(mediaDir, ordinaryId, 'audio');
      mkdirSync(ordinaryDir, { recursive: true });
      writeFileSync(join(ordinaryDir, 'tts_a1.mp3'), 'ordinary-audio');
      const ordinary = await media(audioUrl(ordinaryId), undefined, 'bytes=0-2');
      expect(ordinary.status).toBe(206);
      expect(ordinary.headers.get('cache-control')).toBe('public, max-age=86400, immutable');
      expect(await ordinary.text()).toBe('ord');
    });

    it('rechecks the marker when audio appears after the request began', async () => {
      vi.stubEnv('DATABASE_URL', '');
      vi.stubEnv('ACCESS_CODE', '');
      const { markNativeNarrationStage } =
        await import('@/lib/server/teaching-package/protected-stage-marker');
      const stageId = nextId('publishing');
      const dir = join(mediaDir, stageId, 'audio');
      const file = join(dir, 'tts_a1.mp3');
      mkdirSync(dir, { recursive: true });
      const realpath = fs.realpath.bind(fs);
      const publish = vi.spyOn(fs, 'realpath').mockImplementationOnce(async () => {
        await markNativeNarrationStage(stageId);
        await fs.writeFile(file, 'native-audio');
        return realpath(file);
      });
      try {
        const response = await media(audioUrl(stageId), undefined, 'bytes=0-2');
        expect(publish).toHaveBeenCalledExactlyOnceWith(file);
        expect(response.status).toBe(404);
        expect(response.headers.get('content-range')).toBeNull();
        expect(response.headers.get('cache-control')).toBe('no-store');
      } finally {
        publish.mockRestore();
      }
    });

    it('refuses the audio request if the marker lookup fails', async () => {
      vi.stubEnv('DATABASE_URL', '');
      vi.stubEnv('ACCESS_CODE', '');
      const stageId = nextId('unreadable');
      const dir = join(mediaDir, stageId, 'audio');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'tts_a1.mp3'), 'native-audio');
      const lookup = vi
        .spyOn(fs, 'lstat')
        .mockRejectedValueOnce(Object.assign(new Error('I/O error'), { code: 'EIO' }));
      try {
        const response = await media(audioUrl(stageId), undefined, 'bytes=0-2');
        expect(lookup).toHaveBeenCalledExactlyOnceWith(
          join(mediaDir, stageId, '.native-narration-protected'),
        );
        expect(response.status).toBe(503);
        expect(response.headers.get('content-range')).toBeNull();
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(response.headers.get('retry-after')).toBe('5');
      } finally {
        lookup.mockRestore();
      }
    });

    it('withholds orphan audio on a known native Stage before range handling', async () => {
      const { stageId, versionId, lessonId } = await seedStage();
      const orphanUrl = `/api/classroom-media/${stageId}/audio/orphan.mp3`;
      const aliasUrl = orphanUrl.replace('/audio/', '/audio//');
      writeFileSync(join(mediaDir, stageId, 'audio', 'orphan.mp3'), 'orphan-bytes');
      expect((await media(orphanUrl, accessCookie(), 'bytes=100-')).status).toBe(416);
      await pool.query(
        `UPDATE teaching_package_versions SET teaching_mode = 'whiteboard' WHERE id = $1`,
        [versionId],
      );

      const expires = Math.floor(Date.now() / 1000) + 3600;
      const scope = learnerScope(lessonId);
      const learner = grantCookie(
        grantToken(stageId, versionId, { purpose: 'learner', capability: 'read' }),
      );
      const requests = [
        { url: orphanUrl, cookie: undefined },
        { url: aliasUrl, cookie: accessCookie() },
        { url: signLearnerMediaUrls(orphanUrl, expires), cookie: undefined },
        { url: signLearnerMediaUrls(orphanUrl, expires, scope), cookie: learner },
        { url: signLearnerMediaUrls(orphanUrl, expires, scope, versionId), cookie: learner },
      ];
      for (const { url, cookie } of requests) {
        const response = await media(url, cookie, 'bytes=100-');
        expect(response.status).toBe(404);
        expect(response.headers.get('content-range')).toBeNull();
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(await response.json()).toEqual({ error: 'Not found' });
      }

      vi.stubEnv('ACCESS_CODE', '');
      expect((await media(aliasUrl, undefined, 'bytes=0-2')).status).toBe(404);
      const author = grantCookie(grantToken(stageId, versionId, { purpose: 'edit' }));
      const authorized = await media(aliasUrl, author, 'bytes=0-2');
      expect(authorized.status).toBe(206);
      expect(authorized.headers.get('cache-control')).toBe('private, no-store');
      expect(authorized.headers.get('content-range')).toBe('bytes 0-2/12');
      expect(await authorized.text()).toBe('orp');
    });

    it('G2-07 protects materialized guide and GIF names on a native Stage', async () => {
      const { stageId, versionId } = await seedStage();
      const dir = join(mediaDir, stageId, 'media');
      mkdirSync(dir);
      const files = ['guide_1_01234567.png', 'src_2_01234567.gif', 'guide_3_01234567.gif'];
      for (const file of files) writeFileSync(join(dir, file), 'fixture-media');
      vi.stubEnv('ACCESS_CODE', '');
      // Show this filename partition is specific to a native Stage.
      const url = (file: string) => `/api/classroom-media/${stageId}/media/${file}`;
      expect((await media(url(files[0]!))).status).toBe(200);
      await pool.query(
        "UPDATE teaching_package_versions SET teaching_mode = 'whiteboard' WHERE id = $1",
        [versionId],
      );
      for (const file of files) {
        const denied = await media(url(file));
        expect(denied.status).toBe(404);
        expect(denied.headers.get('cache-control')).toBe('no-store');
      }
      const author = grantCookie(grantToken(stageId, versionId, { purpose: 'edit' }));
      expect((await media(url(files[0]!), author)).status).toBe(200);
    });

    it('uses the saved native scene and requires the exact comparison revision for ranges', async () => {
      const { stageId, versionId } = await seedStage();
      await saveStageDocument(stageId, false, true);
      const version = (await readVersion(qp(), versionId, { tenantId: TENANT }))!;
      const revision = (await readStageFreshnessManifest(stageId, qp())).rev;
      await recordComparisonCandidate(qp(), version, {
        teachingMode: 'whiteboard',
        stageId,
        revision,
      });

      const comparison = (comparisonRevision: number) =>
        grantCookie(
          buildEditorGrantPayload({
            tenantId: TENANT,
            versionId,
            stageId,
            capability: 'read',
            purpose: 'preview',
            comparisonRevision,
          }).token,
        );
      expect((await media(audioUrl(stageId), accessCookie(), 'bytes=0-2')).status).toBe(404);
      expect((await media(audioUrl(stageId), comparison(revision + 1), 'bytes=0-2')).status).toBe(
        404,
      );
      const authorized = await media(audioUrl(stageId), comparison(revision), 'bytes=0-2');
      expect(authorized.status).toBe(206);
      expect(authorized.headers.get('cache-control')).toBe('private, no-store');
      expect(await authorized.text()).toBe('mp3');
    });

    it('checks the persisted Stage mode of the signing version for inherited audio only', async () => {
      const source = await seedStage({ status: 'approved' });
      const native = await seedStage({ lessonId: source.lessonId, version: 2 });
      await pool.query(
        `UPDATE document_stages SET data = data || '{"teachingMode":"whiteboard"}'::jsonb WHERE id = $1`,
        [native.stageId],
      );
      const expires = Math.floor(Date.now() / 1000) + 3600;
      const signed = signLearnerMediaUrls(
        audioUrl(source.stageId),
        expires,
        learnerScope(source.lessonId),
        native.versionId,
      );
      vi.stubEnv('ACCESS_CODE', '');
      expect(signed).toContain(`&vid=${native.versionId}&sig=`);
      const guarded = await media(signed, undefined, 'bytes=0-2');
      expect(guarded.status).toBe(404);
      expect(guarded.headers.get('content-range')).toBeNull();

      const slide = await media(audioUrl(source.stageId), undefined, 'bytes=0-2');
      expect(slide.status).toBe(206);
      expect(slide.headers.get('cache-control')).toBe('public, max-age=86400, immutable');
      expect(await slide.text()).toBe('mp3');
      mkdirSync(join(mediaDir, native.stageId, 'media'));
      writeFileSync(join(mediaDir, native.stageId, 'media', 'example.png'), 'image-bytes');
      const image = await media(`/api/classroom-media/${native.stageId}/media/example.png`);
      expect(image.status).toBe(200);
      expect(image.headers.get('cache-control')).toBe('public, max-age=86400, immutable');
      expect(await image.text()).toBe('image-bytes');
    });

    it('refuses audio with a retryable response when the classifier cannot establish its type', async () => {
      const { stageId } = await seedStage();
      const query = pool.query.bind(pool);
      vi.spyOn(pool, 'query').mockImplementation((statement, parameters) => {
        if (!statement.includes('AS native')) return query(statement, parameters);
        return query('SELECT NULL AS native');
      });
      const response = await media(audioUrl(stageId), accessCookie(), 'bytes=0-2');
      expect(response.status).toBe(503);
      expect(response.headers.get('retry-after')).toBe('5');
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('content-range')).toBeNull();
    });
  });

  describe('inherited media of the same lesson (D-O1-6)', () => {
    /** An approved version (Stage A) and its draft successor (Stage B) of one lesson. */
    async function seedLessonWithSuccessor() {
      const first = await seedStage({ status: 'approved' });
      const successor = await seedStage({ lessonId: first.lessonId, version: 2 });
      // Only files actually inherited by the successor are delegated.
      await pool.query(
        "UPDATE document_scenes SET data=jsonb_set(data, '{actions,0,audioId}', to_jsonb($2::text)) WHERE stage_id=$1",
        [successor.stageId, audioUrl(first.stageId)],
      );
      return { first, successor };
    }

    it('grants an archived successor preview only the exact referenced file of its approved origin', async () => {
      const approved = await seedStage({ status: 'approved' });
      const { createSuccessor } = await import('@/lib/server/teaching-package/lifecycle');
      const clone = await createSuccessor(qp(), {
        versionId: approved.versionId,
        tenantId: TENANT,
        actorRef: 'teacher',
      });
      const revision = (await readStageFreshnessManifest(clone.currentStageId, qp())).rev;
      const activeStage = nextId('stage');
      await saveStageDocument(activeStage);
      await pool.query('UPDATE teaching_package_versions SET current_stage_id = $1 WHERE id = $2', [
        activeStage,
        clone.id,
      ]);
      await recordComparisonCandidate(qp(), clone, {
        teachingMode: 'slide',
        stageId: clone.currentStageId,
        revision,
      });
      const exact = grantCookie(
        buildEditorGrantPayload({
          tenantId: TENANT,
          versionId: clone.id,
          stageId: clone.currentStageId,
          capability: 'read',
          purpose: 'preview',
          comparisonRevision: revision,
        }).token,
      );
      writeFileSync(join(mediaDir, approved.stageId, 'audio', 'unreferenced.mp3'), 'unreferenced');
      expect(
        (await media(`/api/classroom-media/${approved.stageId}/audio/unreferenced.mp3`, exact))
          .status,
      ).toBe(401);
      const referenced = await media(audioUrl(approved.stageId), exact);
      expect(referenced.status).toBe(200);
      expect(await referenced.text()).toBe('mp3-bytes');
      expect(referenced.headers.get('cache-control')).toBe('private, no-store');
      // This new active document has no inherited reference yet.
      const ordinary = grantCookie(grantToken(activeStage, clone.id, { purpose: 'edit' }));
      expect((await media(audioUrl(approved.stageId), ordinary)).status).toBe(401);
      await pool.query(
        "UPDATE document_scenes SET data=jsonb_set(data, '{actions,0,audioId}', to_jsonb($2::text)) WHERE stage_id=$1",
        [activeStage, audioUrl(approved.stageId)],
      );
      const unchanged = await media(audioUrl(approved.stageId), ordinary);
      expect(unchanged.status).toBe(200);
      expect(await unchanged.text()).toBe('mp3-bytes');
    });

    it('preserves referenced archived audio for an authorized isolated review copy', async () => {
      const origin = await seedStage();
      const { createReviewCopy } = await import('@/lib/server/teaching-package/review-copy');
      const copy = await createReviewCopy(qp(), {
        versionId: origin.versionId,
        tenantId: TENANT,
        actorRef: 'reviewer',
      });
      const activeStage = nextId('stage');
      await saveStageDocument(activeStage);
      await pool.query('UPDATE teaching_package_versions SET current_stage_id = $1 WHERE id = $2', [
        activeStage,
        origin.versionId,
      ]);
      const version = (await readVersion(qp(), origin.versionId, { tenantId: TENANT }))!;
      await recordComparisonCandidate(qp(), version, {
        teachingMode: 'slide',
        stageId: origin.stageId,
        revision: (await readStageFreshnessManifest(origin.stageId, qp())).rev,
      });
      const cookie = grantCookie(
        grantToken(copy.currentStageId, copy.id, {
          purpose: 'preview',
          capability: 'read',
        }),
      );
      const authorizedCookie = `${cookie}; ${accessCookie()}`;
      expect((await media(audioUrl(origin.stageId), cookie)).status).toBe(404);
      const file = await media(audioUrl(origin.stageId), authorizedCookie);
      expect(file.status).toBe(200);
      expect(await file.text()).toBe('mp3-bytes');
      writeFileSync(join(mediaDir, origin.stageId, 'audio', 'unreferenced.mp3'), 'unreferenced');
      expect(
        (
          await media(
            `/api/classroom-media/${origin.stageId}/audio/unreferenced.mp3`,
            authorizedCookie,
          )
        ).status,
      ).toBe(404);
    });

    it('does not delegate unrelated media in either direction', async () => {
      const { first, successor } = await seedLessonWithSuccessor();
      writeFileSync(join(mediaDir, first.stageId, 'audio', 'unreferenced.mp3'), 'unreferenced');
      expect(
        (
          await media(
            '/api/classroom-media/' + first.stageId + '/audio/unreferenced.mp3',
            grantCookie(grantToken(successor.stageId, successor.versionId)),
          )
        ).status,
      ).toBe(401);
      expect(
        (
          await media(
            audioUrl(successor.stageId),
            grantCookie(grantToken(first.stageId, first.versionId)),
          )
        ).status,
      ).toBe(401);
    });

    it('serves Stage A media to an edit or preview grant for the successor Stage B', async () => {
      const { first, successor } = await seedLessonWithSuccessor();
      for (const token of [
        grantToken(successor.stageId, successor.versionId, { purpose: 'edit' }),
        grantToken(successor.stageId, successor.versionId, {
          capability: 'read',
          purpose: 'preview',
        }),
      ]) {
        const response = await media(audioUrl(first.stageId), grantCookie(token));
        expect(response.status).toBe(200);
        expect(await response.text()).toBe('mp3-bytes');
        expect(response.headers.get('cache-control')).toBe('private, max-age=86400, immutable');
      }
    });

    it('also accepts it when the cookie holds other Stage grants first', async () => {
      const { first, successor } = await seedLessonWithSuccessor();
      const unrelated = await seedStage();
      const cookie = grantCookie(
        grantToken(unrelated.stageId, unrelated.versionId),
        grantToken(successor.stageId, successor.versionId),
      );
      expect((await media(audioUrl(first.stageId), cookie)).status).toBe(200);
    });

    it('refuses a learner grant, another lesson, another tenant and a bad grant', async () => {
      const { first, successor } = await seedLessonWithSuccessor();
      const otherLesson = await seedStage();
      // The same lesson id in another tenant is another tenant's lesson.
      const otherTenantSameLessonId = await seedStage({
        tenantId: OTHER_TENANT,
        lessonId: first.lessonId,
      });
      const successorGrant = grantToken(successor.stageId, successor.versionId);
      const [body, signature] = successorGrant.split('.');
      const flipped = `${signature.slice(0, -1)}${signature.endsWith('0') ? '1' : '0'}`;
      const cases: Array<[string, string, string]> = [
        [
          'learner grant for the successor',
          audioUrl(first.stageId),
          grantCookie(
            grantToken(successor.stageId, successor.versionId, {
              capability: 'read',
              purpose: 'learner',
            }),
          ),
        ],
        ["another lesson's Stage", audioUrl(otherLesson.stageId), grantCookie(successorGrant)],
        [
          'the same lesson id in another tenant',
          audioUrl(otherTenantSameLessonId.stageId),
          grantCookie(successorGrant),
        ],
        [
          'a successor grant signed for another tenant',
          audioUrl(first.stageId),
          grantCookie(
            grantToken(successor.stageId, successor.versionId, { tenantId: OTHER_TENANT }),
          ),
        ],
        [
          'an expired successor grant',
          audioUrl(first.stageId),
          grantCookie(
            grantToken(successor.stageId, successor.versionId, { now: Date.now() - HOURS_9_MS }),
          ),
        ],
        ['an altered signature', audioUrl(first.stageId), grantCookie(`${body}.${flipped}`)],
        [
          'a grant naming an unknown version',
          audioUrl(first.stageId),
          grantCookie(grantToken(successor.stageId, 'tpv-unknown')),
        ],
      ];
      for (const [label, url, cookie] of cases) {
        const response = await media(url, cookie);
        expect(response.status, label).toBe(401);
      }
    });

    it('keeps stage-meta to the exact Stage of the grant', async () => {
      const { first, successor } = await seedLessonWithSuccessor();
      const response = await stageMeta(
        first.stageId,
        grantCookie(grantToken(successor.stageId, successor.versionId)),
      );
      expect(response.status).toBe(404);
    });
  });
});
