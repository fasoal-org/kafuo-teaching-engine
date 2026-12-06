/**
 * GTP fix-plan V1.1 F9(a): the isolated draft-copy route and its markers (the PG lifecycle
 * is `gtp11-f9-review-copy.pg.test.ts`).
 *
 * - A copy lives under its own synthetic learning item (`review-copy:<source>:<nonce>`), so
 *   every item-keyed read (current version, active/approved version, auto-builds) never
 *   sees it.
 * - A copy never notifies the Backend: no webhook is enqueued for its item.
 * - The route is service-key only (the staff/admin package API), POST creates, DELETE
 *   removes; the service owns every rule.
 */
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LEARNER_HANDOFF_STATUSES } from '@/lib/server/teaching-package/editor-grant';
import {
  isReviewCopyItem,
  REVIEW_COPY_ITEM_PREFIX,
  reviewCopyItemId,
  reviewCopySourceOf,
} from '@/lib/server/teaching-package/review-copy';
import { enqueueWebhookEvent } from '@/lib/server/teaching-package/webhook-events';

const mocks = vi.hoisted(() => ({
  createReviewCopy: vi.fn(),
  removeReviewCopy: vi.fn(),
}));

vi.mock('@/lib/server/teaching-package/review-copy', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/teaching-package/review-copy')>()),
  createReviewCopy: mocks.createReviewCopy,
  removeReviewCopy: mocks.removeReviewCopy,
}));
vi.mock('@/lib/persistence/server-provider', () => ({
  getServerPersistenceProvider: async () => ({ pool: { query: vi.fn() } }),
}));

const KEY = 'f9-service-key';

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', KEY);
  vi.stubEnv('DATABASE_URL', 'postgres://unit-only/never-used');
});

describe('review-copy markers', () => {
  it('a copy item names its source version and is marked as a copy', () => {
    const id = reviewCopyItemId('tpv-source1', 'n0nce');
    expect(id.startsWith(REVIEW_COPY_ITEM_PREFIX)).toBe(true);
    expect(isReviewCopyItem({ id })).toBe(true);
    expect(reviewCopySourceOf({ id })).toBe('tpv-source1');
    expect(isReviewCopyItem({ id: '55' })).toBe(false);
    expect(reviewCopySourceOf({ id: '55' })).toBeNull();
  });

  it('a learner handoff never opens a draft (a copy can never leave draft)', () => {
    expect(LEARNER_HANDOFF_STATUSES).not.toContain('draft');
  });
});

describe('a copy never notifies the Backend', () => {
  it('enqueues no webhook for a copy item, and still does for a real item', async () => {
    const queries: string[] = [];
    const tx = {
      query: vi.fn(async (text: string) => {
        queries.push(text);
        return { rows: [{ sequence: 0, max: 0 }] };
      }),
    };
    await enqueueWebhookEvent(
      tx as never,
      { tenantId: 't', learningItem: { type: 'lesson', id: reviewCopyItemId('tpv-s', 'n') } },
      'teaching_package.review_completed',
      () => ({ ok: true }),
    );
    expect(queries).toEqual([]);
    await enqueueWebhookEvent(
      tx as never,
      { tenantId: 't', learningItem: { type: 'lesson', id: '55' } },
      'teaching_package.review_completed',
      () => ({ ok: true }),
    );
    expect(queries.some((text) => text.includes('INSERT INTO teaching_package_webhook'))).toBe(
      true,
    );
  });
});

describe('POST/DELETE /api/teaching-packages/[id]/review-copy', () => {
  const params = { params: Promise.resolve({ id: 'tpv-source1' }) };
  const call = async (method: 'POST' | 'DELETE', body: unknown, auth = `Bearer ${KEY}`) => {
    const { POST, DELETE } = await import('@/app/api/teaching-packages/[id]/review-copy/route');
    const request = new NextRequest(
      'http://te.test/api/teaching-packages/tpv-source1/review-copy',
      {
        method,
        headers: { authorization: auth, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
    );
    return method === 'POST' ? POST(request, params) : DELETE(request, params);
  };

  it('refuses a request without the service key', async () => {
    const response = await call('POST', { actorRef: 'a', tenantContext: { tenantId: 't' } }, '');
    expect(response.status).toBe(401);
    expect(mocks.createReviewCopy).not.toHaveBeenCalled();
  });

  it('POST creates a copy of the version for the staff actor', async () => {
    mocks.createReviewCopy.mockResolvedValue({ id: 'tpv-copy1', status: 'draft' });
    const response = await call('POST', { actorRef: 'staff-1', tenantContext: { tenantId: 't' } });
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({
      version: { id: 'tpv-copy1', status: 'draft' },
    });
    expect(mocks.createReviewCopy).toHaveBeenCalledWith(expect.anything(), {
      versionId: 'tpv-source1',
      tenantId: 't',
      actorRef: 'staff-1',
    });
  });

  it('DELETE removes the copy named by the path', async () => {
    mocks.removeReviewCopy.mockResolvedValue(undefined);
    const response = await call('DELETE', {
      actorRef: 'staff-1',
      tenantContext: { tenantId: 't' },
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ removed: true });
    expect(mocks.removeReviewCopy).toHaveBeenCalledWith(expect.anything(), {
      versionId: 'tpv-source1',
      tenantId: 't',
    });
  });
});
