/**
 * GTP fix-plan V1.1 A1b (owner ruling S-1, Option 1): the backend's verified learner handoff
 * request may carry `audience: "staff_preview"` (a registered staff test-student). The TE
 * copies it into the signed handoff and, at redeem, into the signed learner grant. Versioned
 * and additive: a missing field (and every token minted before it) is a real learner.
 * Authoring `preview` / `edit` handoffs never carry it and stay full access, labelled
 * authoring.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

import {
  createMemoryHandoffNonceStoreForTests,
  resetHandoffNonceMemoryForTests,
  setHandoffNonceStoreForTests,
} from '@/lib/server/tutor/handoff-nonce-store';

const routeMocks = vi.hoisted(() => ({ getVersion: vi.fn() }));

vi.mock('@/lib/server/teaching-package/resolve', () => ({
  getTeachingPackageVersion: routeMocks.getVersion,
  getTeachingPackageVersionByToken: routeMocks.getVersion,
}));
vi.mock('@/lib/persistence/server-provider', () => ({
  getServerPersistenceProvider: async () => ({ pool: { query: vi.fn() } }),
}));

import { encodeSigned } from '@/lib/server/teaching-package/signed-token';
import {
  mintEditorHandoffToken,
  readEditorGrants,
  verifyEditorHandoffToken,
} from '@/lib/server/teaching-package/editor-grant';
import {
  grantAudienceLabel,
  learnerAudienceAdmits,
  isStaffPreviewGrant,
} from '@/lib/server/teaching-package/learner-audience';
import { isVerifiedLearnerGrant } from '@/lib/server/tutor/guards';

const SERVICE_KEY = 'gtp11-grant-claims-service-key';
const LEARNER_REF = 'a1B2c3D4e5F6g7H8i9J0kLmN';
const STUDENT_FIELDS = {
  studentRef: 'gtp11StaffStudentRef0001',
  academic: { curriculumName: 'Synthetic', curriculumVersionLabel: '1', gradeLabel: 'G10' },
  subject: { code: 'MATH', nameAr: null, nameEn: 'Math', academicLanguage: 'ar' },
  entitlements: { help: true },
};

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', SERVICE_KEY);
  vi.stubEnv('TEACHING_PACKAGE_GRANT_SECRET', 'gtp11-grant-claims-disposable-secret');
  vi.stubEnv('DATABASE_URL', 'postgres://gtp11-grant-claims');
  vi.clearAllMocks();
  resetHandoffNonceMemoryForTests();
  setHandoffNonceStoreForTests(createMemoryHandoffNonceStoreForTests());
});

afterEach(() => {
  setHandoffNonceStoreForTests(undefined);
  vi.unstubAllEnvs();
});

const version = (status: string, teachingModelVersion = 'g5.v16') => ({
  id: 'tpv-gtp11-claims',
  tenantId: 'tenant-c',
  status,
  currentStageId: 'stage-claims',
  teachingModel: { key: 'g5', version: teachingModelVersion },
});

async function mint(body: Record<string, unknown>) {
  const { POST } = await import('@/app/api/teaching-packages/[id]/editor-handoff/route');
  return POST(
    new NextRequest('http://te.test/api/teaching-packages/tpv-gtp11-claims/editor-handoff', {
      method: 'POST',
      headers: { authorization: `Bearer ${SERVICE_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        actorRef: 'kafuo-learner',
        tenantContext: { tenantId: 'tenant-c' },
        ...body,
      }),
    }),
    { params: Promise.resolve({ id: 'tpv-gtp11-claims' }) },
  );
}

async function redeem(token: string) {
  const { GET } = await import('@/app/api/teaching-packages/editor-handoff/route');
  return GET(
    new NextRequest(
      `http://te.test/api/teaching-packages/editor-handoff?token=${encodeURIComponent(token)}`,
    ),
  );
}

async function handoffToken(response: Response): Promise<string> {
  const body = await response.json();
  return new URL(body.url, 'http://te.test').searchParams.get('token')!;
}

it.each([
  { purpose: 'edit', capability: 'write', comparisonRevision: 4 },
  { purpose: 'learner', capability: 'read', comparisonRevision: 4 },
  { purpose: 'preview', capability: 'write', comparisonRevision: 4 },
  { purpose: 'preview', capability: 'read', comparisonRevision: -1 },
  { purpose: 'preview', capability: 'read', comparisonRevision: '4' },
])(
  'rejects invalid signed comparison claims: $purpose $capability $comparisonRevision',
  (claim) => {
    const identity = {
      v: 1,
      tenantId: 'tenant-c',
      versionId: 'tpv-gtp11-claims',
      stageId: 'stage-claims',
      exp: Date.now() + 60_000,
    };
    expect(
      verifyEditorHandoffToken(
        encodeSigned({ ...identity, ...claim, kind: 'handoff', nonce: 'x' }),
      ),
    ).toBeNull();
    const token = encodeSigned({ ...identity, ...claim, kind: 'grant', learnerKey: 'tp:test' });
    const cookie = `teaching_package_grant=${encodeURIComponent(JSON.stringify([token]))}`;
    expect(readEditorGrants(new Headers({ cookie }))).toEqual([]);
  },
);

/** The grant the redeem's Set-Cookie carries, read back through the real verifier. */
function redeemedGrant(response: Response) {
  const cookie = response.headers
    .getSetCookie()
    .find((entry) => entry.startsWith('teaching_package_grant='))!
    .split(';')[0]!;
  return readEditorGrants(new Headers({ cookie }))[0]!;
}

describe('A1b: audience from the verified backend handoff into the signed grant', () => {
  it('redeems a published session without granting staff or author access', async () => {
    routeMocks.getVersion.mockResolvedValue(version('approved'));
    const request = {
      mode: 'learner',
      learnerRef: LEARNER_REF,
      ...STUDENT_FIELDS,
      audience: 'published_session',
    };
    const grant = redeemedGrant(await redeem(await handoffToken(await mint(request))));
    expect(grant).toMatchObject({
      purpose: 'learner',
      capability: 'read',
      audience: 'published_session',
      learnerRef: LEARNER_REF,
      teachingModelVersion: 'g5.v16',
    });
    expect(isStaffPreviewGrant(grant)).toBe(false);
    expect(grantAudienceLabel(grant)).toBe('learner');
    expect(learnerAudienceAdmits(grant, 'g5.v16')).toBe(true);
    for (const missing of [
      { learnerRef: undefined },
      { student: undefined },
      { capability: 'write' as const },
      { teachingModelVersion: 'g5.v14' },
    ]) {
      expect(learnerAudienceAdmits({ ...grant, ...missing }, 'g5.v16')).toBe(false);
    }
    for (const invalid of [
      { ...request, mode: 'preview' },
      { ...request, learnerRef: undefined },
      { mode: 'learner', audience: 'published_session', learnerRef: LEARNER_REF },
    ]) {
      expect((await mint(invalid)).status).toBe(400);
    }
    routeMocks.getVersion.mockResolvedValue(version('approved', 'g5.v14'));
    expect((await mint(request)).status).toBe(400);
    routeMocks.getVersion.mockResolvedValue(version('draft'));
    expect((await mint(request)).ok).toBe(false);
  });
  it('a staff-preview learner handoff carries the audience onto the signed grant', async () => {
    routeMocks.getVersion.mockResolvedValue(version('approved'));
    const response = await mint({
      mode: 'learner',
      learnerRef: LEARNER_REF,
      ...STUDENT_FIELDS,
      audience: 'staff_preview',
    });
    expect(response.status).toBe(200);
    const token = await handoffToken(response);
    expect(verifyEditorHandoffToken(token)).toMatchObject({
      purpose: 'learner',
      audience: 'staff_preview',
    });
    const grant = redeemedGrant(await redeem(token));
    expect(grant).toMatchObject({ purpose: 'learner', audience: 'staff_preview' });
    expect(isVerifiedLearnerGrant(grant)).toBe(true);
    expect(grantAudienceLabel(grant)).toBe('staff_preview');
  });

  it('no audience field: a real learner (the field is absent on handoff and grant)', async () => {
    routeMocks.getVersion.mockResolvedValue(version('approved'));
    const token = await handoffToken(
      await mint({ mode: 'learner', learnerRef: LEARNER_REF, ...STUDENT_FIELDS }),
    );
    expect(verifyEditorHandoffToken(token)).not.toHaveProperty('audience');
    const grant = redeemedGrant(await redeem(token));
    expect(grant).not.toHaveProperty('audience');
    expect(grantAudienceLabel(grant)).toBe('learner');
  });

  it('an unknown audience value is refused (INVALID_REQUEST), never read as staff preview', async () => {
    routeMocks.getVersion.mockResolvedValue(version('approved'));
    for (const audience of ['staff', 'STAFF_PREVIEW', 'learner', 1, null, true]) {
      const response = await mint({
        mode: 'learner',
        learnerRef: LEARNER_REF,
        ...STUDENT_FIELDS,
        audience,
      });
      expect(response.status).toBe(400);
      expect((await response.json()).error.code).toBe('INVALID_REQUEST');
    }
  });

  it('authoring preview/edit handoffs cannot carry an audience; without one they are authoring', async () => {
    routeMocks.getVersion.mockResolvedValue(version('draft'));
    for (const mode of ['preview', 'edit']) {
      const refused = await mint({ mode, audience: 'staff_preview' });
      expect(refused.status).toBe(400);
    }
    const preview = redeemedGrant(
      await redeem(await handoffToken(await mint({ mode: 'preview' }))),
    );
    expect(preview).toMatchObject({ purpose: 'preview', capability: 'read' });
    expect(preview).not.toHaveProperty('audience');
    expect(grantAudienceLabel(preview)).toBe('authoring');
    expect(isVerifiedLearnerGrant(preview)).toBe(false);
  });

  it('a handoff minted before the field existed still redeems, as a real learner', async () => {
    routeMocks.getVersion.mockResolvedValue(version('approved'));
    const { token } = mintEditorHandoffToken({
      tenantId: 'tenant-c',
      versionId: 'tpv-gtp11-claims',
      stageId: 'stage-claims',
      capability: 'read',
      purpose: 'learner',
      learnerRef: LEARNER_REF,
    });
    const grant = redeemedGrant(await redeem(token));
    expect(grant.purpose).toBe('learner');
    expect(grant).not.toHaveProperty('audience');
  });

  it('a signed handoff with a malformed audience is refused at verification', () => {
    const forged = encodeSigned({
      v: 1,
      kind: 'handoff',
      tenantId: 'tenant-c',
      versionId: 'tpv-gtp11-claims',
      stageId: 'stage-claims',
      capability: 'read',
      nonce: 'n',
      exp: Date.now() + 60_000,
      purpose: 'learner',
      audience: 'staff',
    });
    expect(verifyEditorHandoffToken(forged)).toBeNull();
  });
});

/**
 * GTP fix-plan V1.1 A2 (GT-01): the pinned version's Teaching Model is signed into the learner
 * grant (from the server's own version read at mint; at redeem for a handoff minted before the
 * field). Authoring grants never carry it (a draft's Teaching Model can be relinked).
 */
describe('A2: the signed teachingModelVersion claim', () => {
  it('a learner handoff and its grant carry the version row’s Teaching Model', async () => {
    for (const model of ['g5.v16', 'g5.v12']) {
      routeMocks.getVersion.mockResolvedValue(version('approved', model));
      const token = await handoffToken(
        await mint({ mode: 'learner', learnerRef: LEARNER_REF, ...STUDENT_FIELDS }),
      );
      expect(verifyEditorHandoffToken(token)).toMatchObject({ teachingModelVersion: model });
      expect(redeemedGrant(await redeem(token))).toMatchObject({
        purpose: 'learner',
        teachingModelVersion: model,
      });
    }
  });

  it('a learner handoff minted before the field gets the claim from the redeem’s version read', async () => {
    routeMocks.getVersion.mockResolvedValue(version('approved', 'g5.v16'));
    const { token } = mintEditorHandoffToken({
      tenantId: 'tenant-c',
      versionId: 'tpv-gtp11-claims',
      stageId: 'stage-claims',
      capability: 'read',
      purpose: 'learner',
      learnerRef: LEARNER_REF,
    });
    expect(redeemedGrant(await redeem(token))).toMatchObject({ teachingModelVersion: 'g5.v16' });
  });

  it('authoring preview/edit grants never carry the claim', async () => {
    routeMocks.getVersion.mockResolvedValue(version('draft', 'g5.v16'));
    for (const mode of ['preview', 'edit']) {
      const token = await handoffToken(await mint({ mode }));
      expect(verifyEditorHandoffToken(token)).not.toHaveProperty('teachingModelVersion');
      expect(redeemedGrant(await redeem(token))).not.toHaveProperty('teachingModelVersion');
    }
  });
});
