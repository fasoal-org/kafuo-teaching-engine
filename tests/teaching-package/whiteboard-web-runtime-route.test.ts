import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/teaching-packages/whiteboard-runtime/[stageId]/route';
import {
  syntheticStudent,
  disposableGrantSecret,
  grantCookie,
  mintAuthoringGrant,
  mintLearnerGrant,
  mintStaffPreviewGrant,
  type MintedGrant,
} from '../../e2e/fixtures/signed-grants';

import { buildEditorGrantPayload } from '@/lib/server/teaching-package/editor-grant';
const access = vi.hoisted(() => vi.fn(async () => ({ kind: 'allowed', scope: {} })));
vi.mock('@/lib/server/tutor/learner-access', () => ({ evaluateLearnerGrantAccess: access }));
vi.mock('@/lib/persistence/server-provider', () => ({
  getServerPersistenceProvider: async () => ({ pool: {} }),
}));
vi.mock('@/lib/server/teaching-package/comparison-candidate', () => ({
  editorGrantCoversStage: async (_pool: unknown, grant: MintedGrant['payload']) =>
    grant.stageId === target.stageId && grant.tenantId === target.tenantId,
}));
vi.mock('@/lib/server/teaching-package/package-review-freshness', () => ({
  readStageScenesOn: async () => [],
}));

const target = { stageId: 'preview', tenantId: 'tenant', versionId: 'version' };
const ENABLED_ENV = 'TEACHING_ENGINE_WHITEBOARD_STAFF_PREVIEW_QUALIFIED';

function read(grant: MintedGrant, stageId = target.stageId, learnerKey = grant.payload.learnerKey) {
  return GET(
    new Request('http://local.test', {
      headers: { cookie: grantCookie(grant), 'x-learner-key': learnerKey },
    }),
    { params: Promise.resolve({ stageId }) },
  );
}

describe('WB-RT05 signed Web runtime artifact', () => {
  beforeEach(() => {
    vi.stubEnv('TEACHING_PACKAGE_GRANT_SECRET', disposableGrantSecret());
    vi.stubEnv(ENABLED_ENV, '');
  });
  afterEach(() => vi.unstubAllEnvs());

  it('stays disabled by default and refuses ordinary, authoring, and wrong-scope grants', async () => {
    const staff = mintStaffPreviewGrant(target);
    expect((await read(staff)).status).toBe(404);

    vi.stubEnv(ENABLED_ENV, 'true');
    const refused = await Promise.all([
      read(mintLearnerGrant(target)),
      read(mintAuthoringGrant(target)),
      read(staff, 'another-stage'),
      read(staff, target.stageId, 'different-learner'),
      read(mintStaffPreviewGrant(target, { now: 0 })),
    ]);
    for (const response of refused) {
      expect(response.status).toBe(404);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      expect(await response.text()).toBe('');
    }
  });

  it('rechecks published session access and blocks a revoked grant', async () => {
    vi.stubEnv(ENABLED_ENV, 'true');
    const grant = buildEditorGrantPayload({
      ...target,
      capability: 'read',
      purpose: 'learner',
      student: syntheticStudent(),
      audience: 'published_session',
      teachingModelVersion: 'g5.v16',
      learnerRef: 'bound-student-session',
    });
    expect((await read(grant)).status).toBe(200);
    expect(access).toHaveBeenCalledWith(
      expect.objectContaining({ audience: 'published_session' }),
      expect.objectContaining({ bypassCache: true }),
    );
    access.mockResolvedValueOnce({ kind: 'denied', scope: {} });
    expect((await read(grant)).status).toBe(404);
  });
  it('returns the exact bounded canonical source with a matching digest, as inert text', async () => {
    vi.stubEnv(ENABLED_ENV, 'true');
    const response = await read(mintStaffPreviewGrant(target));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const html = await response.text();
    expect(html).toMatch(/^<!DOCTYPE html>\n/);
    expect(Buffer.byteLength(html)).toBeLessThan(3 * 1024 * 1024);
    expect(response.headers.get('x-kafuo-whiteboard-runtime-sha256')).toBe(
      createHash('sha256').update(html).digest('hex'),
    );
  });
});
