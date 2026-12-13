import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
  // The version rows of the fake database, every query that named the version table (its
  // parameters, in order), and whether such a query fails.
  versionRows: [] as Array<Record<string, unknown>>,
  versionReads: [] as unknown[][],
  versionReadFails: false,
  exactComparison: false,
  // The first word of every statement the pool was given, and how often a connection (a
  // transaction's) was taken from it.
  statements: [] as string[],
  connections: 0,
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
      query: vi.fn(async (text: string, values: unknown[] = []) => {
        mocks.statements.push(text.trim().split(/\s+/)[0]!.toUpperCase());
        if (text.includes('UPDATE stage_meta')) {
          return { rows: mocks.updatedRows };
        }
        if (text.includes('LEFT JOIN stage_meta')) {
          if (!mocks.accessRow) return { rows: [] };
          return { rows: [mocks.accessRow] };
        }
        if (text.includes('FROM teaching_package_comparison_candidates c')) {
          return { rows: [{ matches: mocks.exactComparison }] };
        }
        if (text.includes('teaching_package_versions')) {
          mocks.versionReads.push(values);
          if (mocks.versionReadFails) throw new Error('the version table cannot be read');
          // `readVersion`: one id in one tenant, answered as its WHERE clause answers.
          if (text.includes('WHERE id = $1 AND tenant_id = $2')) {
            return {
              rows: mocks.versionRows.filter(
                (row) => row.id === values[0] && row.tenant_id === values[1],
              ),
            };
          }
        }
        return { rows: [] };
      }),
      connect: vi.fn(async () => {
        mocks.connections += 1;
        return {
          query: vi.fn(),
          release: vi.fn(),
        };
      }),
    },
  }),
}));

import { GET as getStageMeta } from '@/app/api/stage-meta/[stageId]/route';
import { stageBelongsToTenant } from '@/lib/persistence/teaching-package';
import {
  browserLearnerRef,
  buildEditorGrantPayload,
  grantCookieValueForRedeem,
  mintEditorHandoffToken,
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
  mocks.versionRows = [];
  mocks.versionReads = [];
  mocks.versionReadFails = false;
  mocks.exactComparison = false;
  mocks.statements = [];
  mocks.connections = 0;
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

  it('returns a comparison partition only for an exact live comparison grant', async () => {
    vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'stage-meta-grant-key');
    vi.stubEnv('DATABASE_URL', 'postgres://isolated-test-with-mocked-pool');
    const { payload, token } = buildEditorGrantPayload({
      tenantId: 'tenant-grant',
      versionId: 'tpv-1',
      stageId: STAGE_ID,
      capability: 'read',
      purpose: 'preview',
      comparisonRevision: 3,
    });
    const cookie =
      'teaching_package_grant=' +
      encodeURIComponent(grantCookieValueForRedeem(new Headers(), token, STAGE_ID));
    const get = () =>
      getStageMeta(
        new NextRequest('http://localhost/api/stage-meta/' + STAGE_ID, { headers: { cookie } }),
        stageMetaParams(STAGE_ID),
      );
    try {
      expect((await get()).status).toBe(404);
      mocks.exactComparison = true;
      const allowed = await get();
      expect(allowed.status).toBe(200);
      expect(allowed.headers.get('cache-control')).toContain('no-store');
      const meta = await allowed.json();
      expect(meta).toMatchObject({
        isOwner: false,
        learnerDelivery: false,
        comparisonLearnerKey: payload.learnerKey,
      });
      expect(meta).not.toHaveProperty('learnerKey');
    } finally {
      vi.unstubAllEnvs();
    }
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

/**
 * Vertical expandable whiteboard, plan §4.14 (WB-09): the sidecar tells an authoring session
 * of a g5.v16 package to use the expandable player runtime, with one more field. Every row
 * of the plan's grant table is a case here. The field is absent in every other case, and a
 * case that leaves it out states the WHOLE answer, so nothing else in it moved.
 *
 * The Stage is owned by the service (`service:teaching-package`), as a Teaching Package
 * Stage is, so `isOwner` comes from the grant alone. The fake database answers the version
 * read as its WHERE clause does (one id in one tenant) and records every query that names
 * the version table.
 */
describe('GET /api/stage-meta/[stageId]: the lecture board runtime of the session', () => {
  const TENANT = 'tenant-grant';
  const OTHER_TENANT = 'tenant-other';
  const VERSION = 'tpv-1';
  const scopeCheck = vi.mocked(stageBelongsToTenant);

  /** A stored version row; by default the grant's own version, on this Stage, g5.v16. */
  function versionRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      id: VERSION,
      tenant_id: TENANT,
      learning_item_type: 'lesson',
      learning_item_id: 'lesson-1',
      version: 1,
      status: 'draft',
      current_stage_id: STAGE_ID,
      current_attempt_id: null,
      teaching_model_key: 'g5',
      teaching_model_version: 'g5.v16',
      predecessor_version_id: null,
      superseded_by_version_id: null,
      submitted_stage_rev: null,
      created_at: 1,
      updated_at: 1,
      submitted_at: null,
      approved_at: null,
      superseded_at: null,
      discarded_at: null,
      ...overrides,
    };
  }

  type GrantInput = Parameters<typeof buildEditorGrantPayload>[0];

  /** A signed grant cookie; by default for this Stage, this tenant and this version. */
  function grant(input: Partial<GrantInput> & Pick<GrantInput, 'capability'>) {
    const stageId = input.stageId ?? STAGE_ID;
    const { payload, token } = buildEditorGrantPayload({
      tenantId: TENANT,
      versionId: VERSION,
      stageId,
      ...input,
    });
    const cookie = `teaching_package_grant=${encodeURIComponent(
      grantCookieValueForRedeem(new Headers(), token, stageId),
    )}`;
    return { payload, cookie };
  }
  const editGrant = () => grant({ capability: 'write', purpose: 'edit' }).cookie;
  const previewGrant = () => grant({ capability: 'read', purpose: 'preview' }).cookie;

  const ask = (cookie?: string) =>
    getStageMeta(
      new NextRequest(`http://localhost/api/stage-meta/${STAGE_ID}`, {
        headers: cookie ? { cookie } : {},
      }),
      stageMetaParams(STAGE_ID),
    );

  /** What each viewer of this Stage is answered today (before the field existed). */
  const TODAY_EDIT = {
    isOwner: true,
    isPublic: false,
    publishedAt: null,
    generationComplete: false,
    learnerDelivery: false,
    source: 'document',
  };
  const TODAY_PREVIEW = { ...TODAY_EDIT, isOwner: false };

  beforeEach(() => {
    vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'stage-meta-grant-key');
    mocks.accessRow!.meta_owner_id = 'service:teaching-package';
    mocks.versionRows = [versionRow()];
  });
  afterEach(() => {
    // A test may have changed what the scope check answers.
    scopeCheck.mockReset();
    scopeCheck.mockResolvedValue(true);
    vi.unstubAllEnvs();
  });

  describe('present: an edit or a preview grant whose version is g5.v16', () => {
    it('an edit grant on a draft: the field, and every other field as today', async () => {
      const response = await ask(editGrant());
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      await expect(response.json()).resolves.toEqual({
        ...TODAY_EDIT,
        lectureBoardRuntime: 'expandable',
      });
    });

    it('a preview grant on an approved version: the field, and still not an owner', async () => {
      mocks.versionRows = [versionRow({ status: 'approved' })];
      const response = await ask(previewGrant());
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      // The field selects a player. The preview stays read-only: `isOwner` is still false.
      await expect(response.json()).resolves.toEqual({
        ...TODAY_PREVIEW,
        lectureBoardRuntime: 'expandable',
      });
    });

    it('an authoring grant on a draft reads its own tenant’s version row and no other', async () => {
      // Another tenant holds a g5.v16 version too, on a Stage of the same id.
      mocks.versionRows = [versionRow(), versionRow({ id: 'tpv-other', tenant_id: OTHER_TENANT })];
      const response = await ask(editGrant());
      await expect(response.json()).resolves.toMatchObject({ lectureBoardRuntime: 'expandable' });
      // One query on the version table: the grant's own version id, in the grant's own tenant.
      expect(mocks.versionReads).toEqual([[VERSION, TENANT]]);
      // The scope check ran for this Stage and this tenant: once for `isOwner` (a write
      // grant, as today) and once for the field.
      expect(scopeCheck.mock.calls.map(([, stageId, tenantId]) => [stageId, tenantId])).toEqual([
        [STAGE_ID, TENANT],
        [STAGE_ID, TENANT],
      ]);
    });
  });

  describe('never stored: built from the signed grant on every request', () => {
    it('the request only reads, and the next request of the same grant is decided again', async () => {
      const cookie = previewGrant();
      const first = await ask(cookie);
      await expect(first.json()).resolves.toEqual({
        ...TODAY_PREVIEW,
        lectureBoardRuntime: 'expandable',
      });
      // Every statement of the request is a read, and no transaction was opened.
      expect(mocks.statements.length).toBeGreaterThan(0);
      expect(mocks.statements.filter((word) => word !== 'SELECT')).toEqual([]);
      expect(mocks.connections).toBe(0);

      // The version is no longer g5.v16: the same grant is answered without the field.
      mocks.versionRows = [versionRow({ teaching_model_version: 'g5.v15' })];
      const second = await ask(cookie);
      await expect(second.json()).resolves.toEqual(TODAY_PREVIEW);
      expect(mocks.versionReads).toEqual([
        [VERSION, TENANT],
        [VERSION, TENANT],
      ]);
    });
  });

  describe('absent: the grant is not an authoring grant, whatever the model', () => {
    const student = {
      studentRef: 'ref-abcdefghijklmnop',
      academic: { curriculumName: null, curriculumVersionLabel: null, gradeLabel: null },
      subject: { code: 'MATH', nameAr: null, nameEn: null, academicLanguage: 'ar' },
      entitlements: { help: true },
    };

    it.each([
      ['a learner grant', undefined],
      ['a learner grant with the staff preview audience', 'staff_preview' as const],
    ])(
      '%s on g5.v16: today’s answer, with its own learner key and reference',
      async (_name, audience) => {
        const { payload, cookie } = grant({
          capability: 'read',
          purpose: 'learner',
          learnerRef: 'learner-session-ref-1',
          student,
          // Even a signed g5.v16 claim on the grant selects nothing here.
          teachingModelVersion: 'g5.v16',
          ...(audience ? { audience } : {}),
        });
        const response = await ask(cookie);
        expect(response.status).toBe(200);
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        expect(payload.learnerKey).toMatch(/^tp:/);
        await expect(response.json()).resolves.toEqual({
          ...TODAY_PREVIEW,
          learnerDelivery: true,
          learnerKey: payload.learnerKey,
          learnerRef: browserLearnerRef(TENANT, student.studentRef),
        });
        // Nothing is looked up for a learner grant: no scope check and no version read.
        expect(scopeCheck).not.toHaveBeenCalled();
        expect(mocks.versionReads).toEqual([]);
      },
    );

    it('a learner grant is not touched by a database that cannot be read', async () => {
      mocks.versionReadFails = true;
      scopeCheck.mockRejectedValue(new Error('the scope cannot be checked'));
      const { payload, cookie } = grant({
        capability: 'read',
        purpose: 'learner',
        learnerRef: 'learner-session-ref-1',
        student,
        audience: 'staff_preview',
      });
      const response = await ask(cookie);
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        ...TODAY_PREVIEW,
        learnerDelivery: true,
        learnerKey: payload.learnerKey,
        learnerRef: browserLearnerRef(TENANT, student.studentRef),
      });
    });

    it('a write grant with no purpose (minted before the field existed): an owner as today, no field', async () => {
      const response = await ask(grant({ capability: 'write' }).cookie);
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual(TODAY_EDIT);
      // Only today's own check, for `isOwner`. The version is never read.
      expect(scopeCheck).toHaveBeenCalledTimes(1);
      expect(mocks.versionReads).toEqual([]);
    });

    it('a read grant with no purpose: today’s read-only answer, nothing looked up', async () => {
      const response = await ask(grant({ capability: 'read' }).cookie);
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual(TODAY_PREVIEW);
      expect(scopeCheck).not.toHaveBeenCalled();
      expect(mocks.versionReads).toEqual([]);
    });

    it('no grant, an owner session: today’s answer, nothing looked up', async () => {
      mocks.accessRow!.meta_owner_id = 'owner-1';
      const response = await ask();
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual(TODAY_EDIT);
      expect(scopeCheck).not.toHaveBeenCalled();
      expect(mocks.versionReads).toEqual([]);
    });

    it('no grant, a public viewer: today’s answer, nothing looked up', async () => {
      mocks.accessRow!.meta_is_public = true;
      mocks.accessRow!.meta_published_at = 1_700_000_000_000;
      const response = await ask();
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        ...TODAY_PREVIEW,
        isPublic: true,
        publishedAt: 1_700_000_000_000,
      });
      expect(scopeCheck).not.toHaveBeenCalled();
      expect(mocks.versionReads).toEqual([]);
    });

    it('an edit grant for ANOTHER Stage is no grant for this one', async () => {
      const other = grant({ capability: 'write', purpose: 'edit', stageId: 'stage-2' }).cookie;
      const response = await ask(other);
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual(TODAY_PREVIEW);
      expect(scopeCheck).not.toHaveBeenCalled();
      expect(mocks.versionReads).toEqual([]);
    });
  });

  /**
   * A cookie entry that is not a valid grant is no grant at all, whatever it claims: an edit
   * grant of this Stage's own tenant and g5.v16 version that has expired, one whose
   * signature or payload was altered, and a signed token of another kind. Each is answered
   * as a viewer with no grant is answered today, and nothing is looked up.
   */
  describe('absent: a cookie entry that is not a valid grant', () => {
    const cookieOf = (token: string) =>
      `teaching_package_grant=${encodeURIComponent(JSON.stringify([token]))}`;
    const editToken = (now?: number) =>
      buildEditorGrantPayload({
        tenantId: TENANT,
        versionId: VERSION,
        stageId: STAGE_ID,
        capability: 'write',
        purpose: 'edit',
        ...(now !== undefined ? { now } : {}),
      }).token;

    async function expectNoGrant(cookie: string, label: string): Promise<void> {
      const response = await ask(cookie);
      expect(response.status, label).toBe(200);
      expect(response.headers.get('Cache-Control'), label).toBe('no-store');
      expect(await response.json(), label).toEqual(TODAY_PREVIEW);
      expect(scopeCheck, label).not.toHaveBeenCalled();
      expect(mocks.versionReads, label).toEqual([]);
    }

    it('the same token, valid: the field (so the cases below are decided by the token alone)', async () => {
      const response = await ask(cookieOf(editToken()));
      await expect(response.json()).resolves.toEqual({
        ...TODAY_EDIT,
        lectureBoardRuntime: 'expandable',
      });
    });

    it('an expired edit grant', async () => {
      const NINE_HOURS_MS = 9 * 60 * 60 * 1000; // a grant lives eight hours
      await expectNoGrant(cookieOf(editToken(Date.now() - NINE_HOURS_MS)), 'expired');
    });

    it('an edit grant with an altered signature, and one with an edited payload', async () => {
      const [body, signature] = editToken().split('.') as [string, string];
      const flipped = `${signature.slice(0, -1)}${signature.endsWith('0') ? '1' : '0'}`;
      await expectNoGrant(cookieOf(`${body}.${flipped}`), 'altered signature');

      // A preview grant's payload rewritten to an edit grant, under the preview's signature.
      const preview = buildEditorGrantPayload({
        tenantId: TENANT,
        versionId: 'tpv-pinned',
        stageId: STAGE_ID,
        capability: 'read',
        purpose: 'preview',
      }).token;
      const [previewBody, previewSignature] = preview.split('.') as [string, string];
      const payload = JSON.parse(Buffer.from(previewBody, 'base64url').toString('utf8'));
      const edited = Buffer.from(JSON.stringify({ ...payload, versionId: VERSION })).toString(
        'base64url',
      );
      await expectNoGrant(cookieOf(`${edited}.${previewSignature}`), 'edited payload');
    });

    it('a signed token of another kind: an edit HANDOFF token is not a grant', async () => {
      const { token } = mintEditorHandoffToken({
        tenantId: TENANT,
        versionId: VERSION,
        stageId: STAGE_ID,
        capability: 'write',
        purpose: 'edit',
      });
      await expectNoGrant(cookieOf(token), 'handoff token');
    });
  });

  describe('absent: the model is another version, or it cannot be resolved', () => {
    const authoring = [
      ['an edit grant', editGrant, TODAY_EDIT],
      ['a preview grant', previewGrant, TODAY_PREVIEW],
    ] as const;

    it.each(authoring)('%s on a pinned version (g5.v15)', async (_name, cookie, today) => {
      mocks.versionRows = [versionRow({ teaching_model_version: 'g5.v15' })];
      const response = await ask(cookie());
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      await expect(response.json()).resolves.toEqual(today);
      expect(mocks.versionReads).toEqual([[VERSION, TENANT]]);
    });

    it.each(authoring)('%s whose version has no row', async (_name, cookie, today) => {
      mocks.versionRows = [];
      const response = await ask(cookie());
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual(today);
    });

    it.each(authoring)('%s whose version row holds no model', async (_name, cookie, today) => {
      mocks.versionRows = [versionRow({ teaching_model_version: null })];
      const response = await ask(cookie());
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual(today);
    });

    it.each(authoring)(
      '%s when the version lookup throws: 200, never the route’s 500',
      async (_name, cookie, today) => {
        mocks.versionReadFails = true;
        const response = await ask(cookie());
        expect(response.status).toBe(200);
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        await expect(response.json()).resolves.toEqual(today);
        // The lookup was made, and it is what failed.
        expect(mocks.versionReads).toEqual([[VERSION, TENANT]]);
      },
    );

    it('the string is exact: a version that only starts like it selects nothing', async () => {
      for (const model of ['g5.v160', 'G5.V16', ' g5.v16', 'g5.v16 ', 'v16']) {
        mocks.versionRows = [versionRow({ teaching_model_version: model })];
        const response = await ask(editGrant());
        await expect(response.json(), model).resolves.toEqual(TODAY_EDIT);
      }
    });
  });

  describe('absent: the scope does not hold', () => {
    it('a preview grant whose Stage is not its tenant’s: the version is not even read', async () => {
      scopeCheck.mockResolvedValue(false);
      const response = await ask(previewGrant());
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      await expect(response.json()).resolves.toEqual(TODAY_PREVIEW);
      expect(mocks.versionReads).toEqual([]);
    });

    it('an edit grant whose Stage is not its tenant’s: not an owner, as today, and no field', async () => {
      scopeCheck.mockResolvedValue(false);
      const response = await ask(editGrant());
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual(TODAY_PREVIEW);
      expect(mocks.versionReads).toEqual([]);
    });

    it('the field’s own scope check fails after `isOwner` was decided: `isOwner` stays', async () => {
      // An edit grant: the first check is today's, for `isOwner`; the second is the field's.
      scopeCheck.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      const response = await ask(editGrant());
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual(TODAY_EDIT);
      expect(scopeCheck).toHaveBeenCalledTimes(2);
      expect(mocks.versionReads).toEqual([]);
    });

    it('the field’s own scope check throws: 200, and the answer is today’s', async () => {
      scopeCheck.mockResolvedValueOnce(true).mockRejectedValueOnce(new Error('no database'));
      const edit = await ask(editGrant());
      expect(edit.status).toBe(200);
      expect(edit.headers.get('Cache-Control')).toBe('no-store');
      await expect(edit.json()).resolves.toEqual(TODAY_EDIT);

      scopeCheck.mockReset();
      scopeCheck.mockRejectedValue(new Error('no database'));
      const preview = await ask(previewGrant());
      expect(preview.status).toBe(200);
      await expect(preview.json()).resolves.toEqual(TODAY_PREVIEW);
      expect(mocks.versionReads).toEqual([]);
    });

    it('the version now names another Stage (a regeneration relinked the draft)', async () => {
      // The row's model describes the Stage the version names, which is no longer this one.
      mocks.versionRows = [versionRow({ current_stage_id: 'stage-regenerated' })];
      for (const [cookie, today] of [
        [editGrant(), TODAY_EDIT],
        [previewGrant(), TODAY_PREVIEW],
      ] as const) {
        const response = await ask(cookie);
        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toEqual(today);
      }
    });

    it('a grant of another tenant never reads this tenant’s version row', async () => {
      const foreign = grant({ capability: 'read', purpose: 'preview', tenantId: OTHER_TENANT });
      const response = await ask(foreign.cookie);
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual(TODAY_PREVIEW);
      // Asked in the grant's OWN tenant, where no such version exists.
      expect(mocks.versionReads).toEqual([[VERSION, OTHER_TENANT]]);
    });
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
