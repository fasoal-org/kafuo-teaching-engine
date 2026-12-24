import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { readFileSync } from 'node:fs';
import { POST } from '@/app/api/teaching-packages/math-crop-review/route';
import { PGlite } from '@electric-sql/pglite';
import {
  PgVerdictStore,
  MemoryVerdictStore,
  resolveMoeBrandProfile,
  setVerdictStore,
  visualChecksum,
} from '@/lib/server/visual-compliance';
import { screenSourceImages } from '@/lib/server/teaching-package/source-visual-compliance';

vi.mock('@/lib/config/feature-flags', () => ({ isTeachingPackageApiConfigured: () => true }));
vi.mock('@/lib/server/teaching-package/service-auth', () => ({
  authenticateServiceRequest: vi.fn(),
}));
vi.mock('@/lib/server/visual-compliance/vision-client', () => ({
  getVisionScreeningClient: () => {
    throw new Error('unexpected model');
  },
}));

const store = new MemoryVerdictStore();
beforeEach(() => setVerdictStore(store));
afterEach(() => setVerdictStore(undefined));
function submit(checksum: string, override: Record<string, unknown> = {}) {
  return POST(
    new NextRequest('https://test.invalid/api/teaching-packages/math-crop-review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenantId: '7',
        actorRef: '23',
        isSuperadmin: true,
        evidenceSha256: 'a'.repeat(64),
        qualityConfirmed: true,
        complianceConfirmed: true,
        checksum,
        ...override,
      }),
    }),
  );
}
const saved = process.env.LOCAL_CROP_FIXTURES;
const examples = saved
  ? ['4145-check-1.png', '4145-example-.png', '4158-question-8.png']
  : ['fixture'];
it.each(examples)(
  'requires both decisions before a recovered region can be shown: %s',
  async (name) => {
    const data = saved ? readFileSync(saved + '/' + name) : Buffer.from('test-only-region');
    const checksum = visualChecksum(data);
    const images = [
      {
        id: 'math-crop-' + checksum,
        data,
        sha256: checksum,
        mimeType: 'image/png',
        recoveredMathCrop: true,
      },
    ] as never;
    expect((await screenSourceImages(images)).approved).toHaveLength(0);
    for (const missing of ['isSuperadmin', 'complianceConfirmed', 'qualityConfirmed']) {
      expect((await submit(checksum, { [missing]: false })).ok).toBe(false);
    }
    expect((await screenSourceImages(images)).approved).toHaveLength(0);
    expect((await submit(checksum)).status).toBe(200);
    expect((await screenSourceImages(images)).approved).toHaveLength(1);
    expect((await store.get(resolveMoeBrandProfile().id, checksum))?.confirmedBy).toBe(
      'tenant/7/user/23',
    );
  },
);
it('persists the decision and protects a later rejection in SQL', async () => {
  const db = new PGlite();
  try {
    const pg = new PgVerdictStore(db);
    setVerdictStore(pg);
    const profileId = resolveMoeBrandProfile().id;
    const checksum = 'd'.repeat(64);
    expect((await submit(checksum)).ok).toBe(true);
    const approved = await pg.get(profileId, checksum);
    expect(approved?.verdict).toBe('approved');
    await pg.put({ ...approved!, verdict: 'rejected', confirmedBy: 'other' });
    expect((await submit(checksum)).ok).toBe(false);
    expect((await pg.get(profileId, checksum))?.confirmedBy).toBe('other');
  } finally {
    await db.close();
  }
}, 30_000);
it('cannot override an existing rejection', async () => {
  const checksum = 'e'.repeat(64);
  const profileId = resolveMoeBrandProfile().id;
  await store.put({
    profileId,
    checksum,
    verdict: 'rejected',
    method: 'operator',
    screenedAt: 0,
    reasons: ['mark'],
    confirmedBy: 'other',
  });
  expect((await submit(checksum)).ok).toBe(false);
  expect((await store.get(profileId, checksum))?.verdict).toBe('rejected');
});
