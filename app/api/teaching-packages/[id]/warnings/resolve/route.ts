/**
 * POST /api/teaching-packages/[id]/warnings/resolve — the version's current warnings,
 * each with the recorded decision in force that covers it (warning acceptance design,
 * 28 Nov 2026). Body: `{ tenantContext: { tenantId }, acceptedWarnings? }`, the decisions
 * Kafuo's backend recorded for the version. Answer:
 * `{ versionId, status, teachingModel, warnings: [{ ...warning, accepted, acceptanceId }] }`,
 * for both gates.
 *
 * Owner, 28 Nov 2026: the code does not have the last word. A person may waive a warning
 * («سيبها كده») with a reason; the record lives in Kafuo's backend, and it asks this read
 * before recording one (so nobody waives a warning that is not current, or that changed
 * after they read it) and to show the reviewer which waivers still count. The Teaching
 * Engine alone decides that: the same rule as the gates (`gate-warnings.ts`), so the
 * refusal, the blocker list and this read can never disagree.
 *
 * Service-to-service only (Kafuo Backend, service key), read-only: it never submits,
 * locks, waives or screens. Every status answers: the warnings are about the content, not
 * about where the version is. An empty list on every Teaching Model but g5.v12. Unknown
 * version or another tenant's → 404. Never cached.
 */
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';

import type { Queryable } from '@openmaic/storage/document/pg';

import { isTeachingPackageApiConfigured } from '@/lib/config/feature-flags';
import { getServerPersistenceProvider } from '@/lib/persistence/server-provider';
import { resolveVersionWarnings } from '@/lib/server/teaching-package/gate-warning-sources';
import { parseAcceptedWarnings } from '@/lib/server/teaching-package/gate-warnings';
import { getTeachingPackageVersion } from '@/lib/server/teaching-package/resolve';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import {
  parseTenantContext,
  readJsonObject,
  teachingPackageErrorResponse,
} from '@/lib/server/teaching-package/route-helpers';
import { authenticateServiceRequest } from '@/lib/server/teaching-package/service-auth';
import { describeErrorSafely } from '@/lib/server/teaching-package/safe-error';

export const runtime = 'nodejs';

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isTeachingPackageApiConfigured()) return new Response('Not found', { status: 404 });
  try {
    authenticateServiceRequest(req);
    const { id } = await params;
    const body = await readJsonObject(req);
    if (!body) {
      throw new TeachingPackageError('INVALID_REQUEST', 'request body must be a JSON object');
    }
    const tenantId = parseTenantContext(body);
    // Absent is none; a malformed list is refused, never read as "none".
    const acceptedWarnings = parseAcceptedWarnings(body.acceptedWarnings);
    const version = await getTeachingPackageVersion(id, { tenantId });
    const { pool } = await getServerPersistenceProvider(process.env.DATABASE_URL ?? '');
    const warnings = await resolveVersionWarnings(
      pool as unknown as Queryable,
      version,
      acceptedWarnings,
    );
    return NextResponse.json(
      {
        versionId: version.id,
        status: version.status,
        teachingModel: version.teachingModel,
        warnings,
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    const mapped = teachingPackageErrorResponse(error);
    if (mapped) return mapped;
    console.error('TeachingPackages internal error', JSON.stringify(describeErrorSafely(error)));
    return NextResponse.json(
      { error: { code: 'INTERNAL_ERROR', message: 'failed to resolve package warnings' } },
      { status: 500 },
    );
  }
}
