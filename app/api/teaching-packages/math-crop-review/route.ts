import { type NextRequest, NextResponse } from 'next/server';
import { isTeachingPackageApiConfigured } from '@/lib/config/feature-flags';
import { authenticateServiceRequest } from '@/lib/server/teaching-package/service-auth';
import {
  readJsonObject,
  teachingPackageErrorResponse,
} from '@/lib/server/teaching-package/route-helpers';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import { getVerdictStore, resolveMoeBrandProfile } from '@/lib/server/visual-compliance';

export const runtime = 'nodejs';

// Only the authenticated backend may attest to the bytes checked against the approved revision.
export async function POST(req: NextRequest) {
  if (!isTeachingPackageApiConfigured()) return new Response('Not found', { status: 404 });
  try {
    authenticateServiceRequest(req);
    const body = await readJsonObject(req);
    if (
      !body ||
      body.isSuperadmin !== true ||
      body.qualityConfirmed !== true ||
      body.complianceConfirmed !== true ||
      typeof body.tenantId !== 'string' ||
      !/^[1-9]\d*$/.test(body.tenantId) ||
      typeof body.actorRef !== 'string' ||
      !/^[1-9]\d*$/.test(body.actorRef) ||
      typeof body.checksum !== 'string' ||
      !/^[a-f0-9]{64}$/.test(body.checksum) ||
      typeof body.evidenceSha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(body.evidenceSha256)
    ) {
      throw new TeachingPackageError(
        'INVALID_REQUEST',
        'A verified crop and both staff confirmations are required',
      );
    }
    const store = await getVerdictStore();
    const profileId = resolveMoeBrandProfile().id;
    const checksum = body.checksum;
    await store.put(
      {
        profileId,
        checksum,
        verdict: 'approved',
        method: 'operator',
        confirmedBy: 'tenant/' + body.tenantId + '/user/' + body.actorRef,
        screenedAt: Date.now(),
        reasons: ['Reviewed math crop ' + body.evidenceSha256],
      },
      true,
    );
    if ((await store.get(profileId, checksum))?.verdict !== 'approved') {
      throw new TeachingPackageError(
        'CORRECTION_INCOMPLETE',
        'The visual is blocked by compliance review',
      );
    }
    return NextResponse.json({ approved: true, profileId, checksum });
  } catch (error) {
    return (
      teachingPackageErrorResponse(error) ??
      NextResponse.json({ error: { code: 'REVIEW_UNAVAILABLE' } }, { status: 503 })
    );
  }
}
