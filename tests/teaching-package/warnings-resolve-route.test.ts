/**
 * POST /api/teaching-packages/[id]/warnings/resolve (warning acceptance design, 28 Nov
 * 2026): the service key is required (401), the version is read under the caller's tenant
 * (another tenant's → 404, and nothing is resolved), the recorded acceptances travel to the
 * rule as sent, and a malformed list is refused rather than read as "none". Service-to-service
 * only; the harness of agent-read/routes.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

import { TeachingPackageError } from '@/lib/server/teaching-package/errors';

const mocks = vi.hoisted(() => ({
  getVersion: vi.fn(),
  resolve: vi.fn(),
}));

vi.mock('@/lib/server/teaching-package/resolve', () => ({
  getTeachingPackageVersion: mocks.getVersion,
}));
vi.mock('@/lib/server/teaching-package/gate-warning-sources', () => ({
  resolveVersionWarnings: mocks.resolve,
}));
vi.mock('@/lib/persistence/server-provider', () => ({
  getServerPersistenceProvider: vi.fn(async () => ({ pool: {} })),
}));

import { POST } from '@/app/api/teaching-packages/[id]/warnings/resolve/route';

const SERVICE_KEY = 'warnings-resolve-service-key';
const VERSION = {
  id: 'tpv-warnings-1',
  tenantId: 'tenant-a',
  status: 'draft',
  teachingModel: { key: 'g5', version: 'g5.v12' },
};
const ACCEPTED = [
  {
    acceptanceId: 'acc-1',
    code: 'SLIDE_OUT_OF_BOOK_ORDER',
    accepterRole: 'teacher',
    scope: { kind: 'slides', sceneIds: ['s7'], unitIds: [], digest: 'digest-A' },
  },
];

function post(body: Record<string, unknown>, authorization = `Bearer ${SERVICE_KEY}`) {
  return POST(
    new NextRequest(`http://localhost/api/teaching-packages/${VERSION.id}/warnings/resolve`, {
      method: 'POST',
      headers: { authorization, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: VERSION.id }) },
  );
}

const tenantBody = { tenantContext: { tenantId: VERSION.tenantId } };

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.stubEnv('DATABASE_URL', 'postgres://warnings-resolve-route');
  vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', SERVICE_KEY);
  mocks.getVersion.mockImplementation(async (id: string, scope: { tenantId: string }) => {
    if (id !== VERSION.id || scope.tenantId !== VERSION.tenantId) {
      throw new TeachingPackageError('NOT_FOUND', `teaching package ${id} not found`);
    }
    return VERSION;
  });
  mocks.resolve.mockResolvedValue([]);
});

describe('POST /api/teaching-packages/[id]/warnings/resolve', () => {
  it('answers a plain 404 when the API is not configured', async () => {
    vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', '');
    expect((await post(tenantBody)).status).toBe(404);
  });

  it('refuses a missing or wrong service key with 401 and reads nothing', async () => {
    expect((await post(tenantBody, '')).status).toBe(401);
    const wrong = await post(tenantBody, 'Bearer not-the-key');
    expect(wrong.status).toBe(401);
    await expect(wrong.json()).resolves.toMatchObject({
      error: { code: 'SERVICE_UNAUTHENTICATED' },
    });
    expect(mocks.getVersion).not.toHaveBeenCalled();
  });

  it('answers another tenant’s version with 404 and resolves nothing', async () => {
    const response = await post({ tenantContext: { tenantId: 'tenant-b' } });

    expect(response.status).toBe(404);
    expect(mocks.resolve).not.toHaveBeenCalled();
  });

  it('answers the version and its warnings, never cached', async () => {
    mocks.resolve.mockResolvedValue([
      { code: 'SLIDE_OUT_OF_BOOK_ORDER', accepted: false, acceptanceId: null },
    ]);

    const response = await post({ ...tenantBody, acceptedWarnings: ACCEPTED });

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    await expect(response.json()).resolves.toEqual({
      versionId: VERSION.id,
      status: 'draft',
      teachingModel: { key: 'g5', version: 'g5.v12' },
      warnings: [{ code: 'SLIDE_OUT_OF_BOOK_ORDER', accepted: false, acceptanceId: null }],
    });
    expect(mocks.resolve).toHaveBeenCalledTimes(1);
    expect(mocks.resolve.mock.calls[0]![1]).toMatchObject({ id: VERSION.id });
    expect(mocks.resolve.mock.calls[0]![2]).toEqual(ACCEPTED);
  });

  it('resolves with no acceptance when the body carries none', async () => {
    const response = await post(tenantBody);

    expect(response.status).toBe(200);
    expect(mocks.resolve.mock.calls[0]![2]).toEqual([]);
  });

  it.each([
    ['a list that is not one', 'yes'],
    ['an entry without a digest', [{ acceptanceId: 'a', code: 'C', scope: { kind: 'slides' } }]],
  ])('refuses %s with 400 and resolves nothing', async (_case, acceptedWarnings) => {
    const response = await post({ ...tenantBody, acceptedWarnings });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: { code: 'INVALID_REQUEST' } });
    expect(mocks.resolve).not.toHaveBeenCalled();
  });

  it('requires the tenant', async () => {
    const response = await post({});

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: { code: 'TENANT_REQUIRED' } });
  });
});
