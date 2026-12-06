import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/lib/persistence/teaching-package', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/persistence/teaching-package')>()),
  stageBelongsToTenant: vi.fn().mockResolvedValue(true),
}));
// RN-36: `@/lib/persistence/server-provider` is mocked ONCE (below). A second factory for
// the same module made the winner vary between runs: the bare `query: vi.fn()` one
// returned no rows object and every route answered 500.

const mocks = vi.hoisted(() => ({
  runtimeConfigured: true,
  persistenceConfigured: true,
  resolveRequestOwnerId: vi.fn(),
  accessRow: null as Record<string, unknown> | null,
  updatedRows: [] as unknown[],
}));

vi.mock('@/lib/config/feature-flags', () => ({
  isAgentRuntimeConfigured: () => mocks.runtimeConfigured,
  isServerPersistenceConfigured: () => mocks.persistenceConfigured,
}));
vi.mock('@/lib/server/agent-runtime/owner', () => ({
  resolveRequestOwnerId: mocks.resolveRequestOwnerId,
}));
vi.mock('@/lib/persistence/server-provider', () => ({
  getServerPersistenceProvider: async () => ({
    pool: {
      query: vi.fn(async (text: string) => {
        if (text.includes('UPDATE stage_meta')) {
          return { rows: mocks.updatedRows };
        }
        if (text.includes('LEFT JOIN stage_meta')) {
          if (!mocks.accessRow) return { rows: [] };
          return { rows: [mocks.accessRow] };
        }
        return { rows: [] };
      }),
      connect: vi.fn(async () => ({
        query: vi.fn(),
        release: vi.fn(),
      })),
    },
  }),
}));

import { GET as getStageMeta } from '@/app/api/stage-meta/[stageId]/route';
import {
  buildEditorGrantPayload,
  grantCookieValueForRedeem,
} from '@/lib/server/teaching-package/editor-grant';
import { GET as getStatus } from '@/app/api/stages/[id]/status/route';
import { POST as postGenerationComplete } from '@/app/api/stages/[id]/generation-complete/route';
import { POST as postPublish } from '@/app/api/stages/[id]/publish/route';
import { POST as postUnpublish } from '@/app/api/stages/[id]/unpublish/route';

const STAGE_ID = 'stage-1';
const stageMetaParams = (stageId: string) => ({ params: Promise.resolve({ stageId }) });
const params = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.runtimeConfigured = true;
  mocks.persistenceConfigured = true;
  mocks.resolveRequestOwnerId.mockReturnValue('owner-1');
  mocks.accessRow = {
    meta_owner_id: 'owner-1',
    meta_is_public: false,
    meta_published_at: null,
    meta_generation_complete: false,
    meta_deleted_at: null,
    document_name: 'Course',
  };
  mocks.updatedRows = [{ stage_id: STAGE_ID }];
});

describe('GET /api/stage-meta/[stageId]', () => {
  it('returns the per-viewer facts for the owner', async () => {
    const response = await getStageMeta(
      new NextRequest(`http://localhost/api/stage-meta/${STAGE_ID}`),
      stageMetaParams(STAGE_ID),
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      isOwner: true,
      isPublic: false,
      publishedAt: null,
      generationComplete: false,
      learnerDelivery: false,
      source: 'document',
    });
  });

  // GTP fix-plan V1.1 B-review minor 8: the per-viewer 200 (learner key and reference
  // included) is never cached, like the 404.
  it('B-review minor 8: the 200 answer sends Cache-Control: no-store', async () => {
    const response = await getStageMeta(
      new NextRequest(`http://localhost/api/stage-meta/${STAGE_ID}`),
      stageMetaParams(STAGE_ID),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toContain('no-store');
  });

  it('reports a visitor as non-owner', async () => {
    mocks.accessRow!.meta_owner_id = 'someone-else';
    const response = await getStageMeta(
      new NextRequest(`http://localhost/api/stage-meta/${STAGE_ID}`),
      stageMetaParams(STAGE_ID),
    );
    await expect(response.json()).resolves.toMatchObject({ isOwner: false });
  });

  // A Stage-scoped Editor grant counts as ownership for the UI signal — but
  // only its `write` capability: a `read` grant keeps preview read-only.
  function grantCookieFor(stageId: string, capability: 'read' | 'write'): string {
    const { token } = buildEditorGrantPayload({
      tenantId: 'tenant-grant',
      versionId: 'tpv-1',
      stageId,
      capability,
    });
    return `teaching_package_grant=${encodeURIComponent(
      grantCookieValueForRedeem(new Headers(), token, stageId),
    )}`;
  }

  it('reports an owner for a write editor grant on a foreign-owned stage', async () => {
    vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'stage-meta-grant-key');
    mocks.accessRow!.meta_owner_id = 'service:teaching-package';
    const response = await getStageMeta(
      new NextRequest(`http://localhost/api/stage-meta/${STAGE_ID}`, {
        headers: { cookie: grantCookieFor(STAGE_ID, 'write') },
      }),
      stageMetaParams(STAGE_ID),
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ isOwner: true });
    vi.unstubAllEnvs();
  });

  it('keeps a read editor grant non-owner (preview stays read-only)', async () => {
    vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'stage-meta-grant-key');
    mocks.accessRow!.meta_owner_id = 'service:teaching-package';
    const response = await getStageMeta(
      new NextRequest(`http://localhost/api/stage-meta/${STAGE_ID}`, {
        headers: { cookie: grantCookieFor(STAGE_ID, 'read') },
      }),
      stageMetaParams(STAGE_ID),
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ isOwner: false });
    vi.unstubAllEnvs();
  });

  // GTP fix-plan V1.1 B2 (M03): the Stage grant's own learner key, for a learner grant only.
  it('returns the learner grant’s own learnerKey; no key for an editor grant', async () => {
    vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'stage-meta-grant-key');
    mocks.accessRow!.meta_owner_id = 'service:teaching-package';
    const { payload, token } = buildEditorGrantPayload({
      tenantId: 'tenant-grant',
      versionId: 'tpv-1',
      stageId: STAGE_ID,
      capability: 'read',
      purpose: 'learner',
      learnerRef: 'learner-ref-1',
    });
    const learner = await getStageMeta(
      new NextRequest(`http://localhost/api/stage-meta/${STAGE_ID}`, {
        headers: {
          cookie: `teaching_package_grant=${encodeURIComponent(
            grantCookieValueForRedeem(new Headers(), token, STAGE_ID),
          )}`,
        },
      }),
      stageMetaParams(STAGE_ID),
    );
    expect(payload.learnerKey).toMatch(/^tp:/);
    await expect(learner.json()).resolves.toMatchObject({
      learnerDelivery: true,
      learnerKey: payload.learnerKey,
    });
    const editor = await getStageMeta(
      new NextRequest(`http://localhost/api/stage-meta/${STAGE_ID}`, {
        headers: { cookie: grantCookieFor(STAGE_ID, 'write') },
      }),
      stageMetaParams(STAGE_ID),
    );
    expect(await editor.json()).not.toHaveProperty('learnerKey');
    vi.unstubAllEnvs();
  });

  // GTP fix-plan V1.1 B-review Major 2 (lead ruling): an opaque learner reference, the same
  // for one student across lessons (versions) and different between students, so the browser
  // purges a partition only on a real learner change. Never the raw student ref.
  it('B-review Major 2: returns an opaque learnerRef, stable per student across lessons', async () => {
    vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'stage-meta-grant-key');
    mocks.accessRow!.meta_owner_id = 'service:teaching-package';
    const student = (studentRef: string) => ({
      studentRef,
      academic: { curriculumName: null, curriculumVersionLabel: null, gradeLabel: null },
      subject: { code: 'MATH', nameAr: null, nameEn: null, academicLanguage: 'ar' },
      entitlements: { help: true },
    });
    const metaFor = async (versionId: string, studentRef: string) => {
      const { token } = buildEditorGrantPayload({
        tenantId: 'tenant-grant',
        versionId,
        stageId: STAGE_ID,
        capability: 'read',
        purpose: 'learner',
        learnerRef: `session-${versionId}`,
        student: student(studentRef),
      });
      const response = await getStageMeta(
        new NextRequest(`http://localhost/api/stage-meta/${STAGE_ID}`, {
          headers: {
            cookie: `teaching_package_grant=${encodeURIComponent(
              grantCookieValueForRedeem(new Headers(), token, STAGE_ID),
            )}`,
          },
        }),
        stageMetaParams(STAGE_ID),
      );
      return (await response.json()) as { learnerKey?: string; learnerRef?: string };
    };
    const lessonOne = await metaFor('tpv-1', 'ref-abcdefghijklmnop');
    const lessonTwo = await metaFor('tpv-2', 'ref-abcdefghijklmnop');
    const other = await metaFor('tpv-1', 'ref-qrstuvwxyzabcdef');
    expect(lessonOne.learnerRef).toMatch(/^lr:/);
    expect(lessonOne.learnerKey).not.toBe(lessonTwo.learnerKey);
    expect(lessonTwo.learnerRef).toBe(lessonOne.learnerRef);
    expect(other.learnerRef).not.toBe(lessonOne.learnerRef);
    expect(JSON.stringify(lessonOne)).not.toContain('ref-abcdefghijklmnop');
    vi.unstubAllEnvs();
  });

  it('answers 404 for an absent or tombstoned course', async () => {
    mocks.accessRow = {
      meta_owner_id: null,
      meta_is_public: false,
      meta_published_at: null,
      meta_generation_complete: false,
      meta_deleted_at: null,
      document_name: null,
    };
    const response = await getStageMeta(
      new NextRequest(`http://localhost/api/stage-meta/${STAGE_ID}`),
      stageMetaParams(STAGE_ID),
    );
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: 'not_found' });
  });

  // The sidecar reports who owns a persisted course. Every persisted course has
  // an owner — the persistence route resolves one for each request — so gating
  // this endpoint on the agent runtime made it answer "no such course" for every
  // course of a persistence-only deployment, leaving its viewers with no
  // ownership signal at all.
  it('answers with server persistence configured and the agent runtime off', async () => {
    mocks.runtimeConfigured = false;
    const response = await getStageMeta(
      new NextRequest(`http://localhost/api/stage-meta/${STAGE_ID}`),
      stageMetaParams(STAGE_ID),
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ isOwner: true });
  });

  it('gates on configured server persistence', async () => {
    mocks.persistenceConfigured = false;
    const response = await getStageMeta(
      new NextRequest(`http://localhost/api/stage-meta/${STAGE_ID}`),
      stageMetaParams(STAGE_ID),
    );
    expect(response.status).toBe(404);
  });
});

describe('GET /api/stages/[id]/status', () => {
  it('returns the public state without auth', async () => {
    mocks.accessRow!.meta_is_public = true;
    mocks.accessRow!.meta_published_at = 1_700_000_000_000;
    const response = await getStatus(
      new NextRequest(`http://localhost/api/stages/${STAGE_ID}/status`),
      params(STAGE_ID),
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      isPublic: true,
      publishedAt: 1_700_000_000_000,
    });
  });

  it('answers 404 for a missing course', async () => {
    mocks.accessRow = {
      meta_owner_id: null,
      meta_is_public: false,
      meta_published_at: null,
      meta_generation_complete: false,
      meta_deleted_at: null,
      document_name: null,
    };
    const response = await getStatus(
      new NextRequest(`http://localhost/api/stages/${STAGE_ID}/status`),
      params(STAGE_ID),
    );
    expect(response.status).toBe(404);
  });
});

describe('POST /api/stages/[id]/generation-complete', () => {
  it('marks the owner’s course generation-complete', async () => {
    const response = await postGenerationComplete(
      new NextRequest(`http://localhost/api/stages/${STAGE_ID}/generation-complete`, {
        method: 'POST',
      }),
      params(STAGE_ID),
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
  });

  it('forbids a visitor', async () => {
    mocks.accessRow!.meta_owner_id = 'someone-else';
    const response = await postGenerationComplete(
      new NextRequest(`http://localhost/api/stages/${STAGE_ID}/generation-complete`, {
        method: 'POST',
      }),
      params(STAGE_ID),
    );
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: 'forbidden' });
  });
});

describe('POST /api/stages/[id]/publish and unpublish', () => {
  it('publishes an owner’s private course and returns the timestamp', async () => {
    const response = await postPublish(
      new NextRequest(`http://localhost/api/stages/${STAGE_ID}/publish`, { method: 'POST' }),
      params(STAGE_ID),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { success: boolean; publishedAt: number; name: string };
    expect(body).toMatchObject({ success: true, name: 'Course' });
    expect(typeof body.publishedAt).toBe('number');
  });

  it('unpublishes and clears the timestamp', async () => {
    mocks.accessRow!.meta_is_public = true;
    mocks.accessRow!.meta_published_at = 1_700_000_000_000;
    const response = await postUnpublish(
      new NextRequest(`http://localhost/api/stages/${STAGE_ID}/unpublish`, { method: 'POST' }),
      params(STAGE_ID),
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ success: true });
  });

  it('refuses an anonymous owner with login_required', async () => {
    mocks.resolveRequestOwnerId.mockReturnValue('anon:00000000-0000-4000-8000-000000000000');
    const response = await postPublish(
      new NextRequest(`http://localhost/api/stages/${STAGE_ID}/publish`, { method: 'POST' }),
      params(STAGE_ID),
    );
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: 'login_required' });
  });
});
