/**
 * GTP fix-plan V1.1 F9(a): an isolated review copy of a DRAFT version (Phase 9 P-2).
 *
 * POST   /api/teaching-packages/[id]/review-copy — copy draft `[id]` into a new isolated
 *        draft (its own Stage and synthetic learning item; never submitted, published,
 *        assigned or announced). Body: `{ actorRef, tenantContext: { tenantId } }`.
 *        Answers `201 { version }`.
 * DELETE /api/teaching-packages/[id]/review-copy — remove the copy `[id]`: its own rows
 *        only (the rollback). Body: `{ tenantContext: { tenantId } }`. Answers
 *        `200 { removed: true }`.
 *
 * Service-to-service only (the staff/admin package API); every rule is in
 * `lib/server/teaching-package/review-copy.ts`.
 */
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';

import { isTeachingPackageApiConfigured } from '@/lib/config/feature-flags';
import { getServerPersistenceProvider } from '@/lib/persistence/server-provider';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import { createReviewCopy, removeReviewCopy } from '@/lib/server/teaching-package/review-copy';
import {
  parseTenantContext,
  readJsonObject,
  teachingPackageErrorResponse,
} from '@/lib/server/teaching-package/route-helpers';
import { authenticateServiceRequest } from '@/lib/server/teaching-package/service-auth';
import { describeErrorSafely } from '@/lib/server/teaching-package/safe-error';

export const runtime = 'nodejs';

type Params = { params: Promise<{ id: string }> };

async function bodyOf(req: NextRequest): Promise<Record<string, unknown>> {
  const body = await readJsonObject(req);
  if (!body)
    throw new TeachingPackageError('INVALID_REQUEST', 'request body must be a JSON object');
  return body;
}

function internalError(error: unknown, message: string): Response {
  const mapped = teachingPackageErrorResponse(error);
  if (mapped) return mapped;
  console.error('TeachingPackages internal error', JSON.stringify(describeErrorSafely(error)));
  return NextResponse.json({ error: { code: 'INTERNAL_ERROR', message } }, { status: 500 });
}

export async function POST(req: NextRequest, { params }: Params) {
  if (!isTeachingPackageApiConfigured()) return new Response('Not found', { status: 404 });
  try {
    authenticateServiceRequest(req);
    const { id } = await params;
    const body = await bodyOf(req);
    if (typeof body.actorRef !== 'string') {
      throw new TeachingPackageError('ACTOR_REQUIRED', 'actorRef must be a string');
    }
    const { pool } = await getServerPersistenceProvider(process.env.DATABASE_URL ?? '');
    const version = await createReviewCopy(pool, {
      versionId: id,
      tenantId: parseTenantContext(body),
      actorRef: body.actorRef,
    });
    return NextResponse.json({ version }, { status: 201 });
  } catch (error) {
    return internalError(error, 'failed to create the review copy');
  }
}

export async function DELETE(req: NextRequest, { params }: Params) {
  if (!isTeachingPackageApiConfigured()) return new Response('Not found', { status: 404 });
  try {
    authenticateServiceRequest(req);
    const { id } = await params;
    const body = await bodyOf(req);
    const { pool } = await getServerPersistenceProvider(process.env.DATABASE_URL ?? '');
    await removeReviewCopy(pool, { versionId: id, tenantId: parseTenantContext(body) });
    return NextResponse.json({ removed: true });
  } catch (error) {
    return internalError(error, 'failed to remove the review copy');
  }
}
