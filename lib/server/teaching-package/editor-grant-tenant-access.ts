/**
 * Roles Module phase 1, D-O1-1 / D-O1-2 (owner decision, 19 Oct 2026): with
 * `ACCESS_CODE` on, a teacher who holds no access cookie reads `stage-meta` and
 * the Stage's `classroom-media` with their Stage-scoped editor grant, the same
 * grant an admin's edit or preview handoff produces.
 *
 * Only an `edit` or `preview` grant counts, never a learner grant (learners keep
 * the signed media links and their Kafuo revocation check), and only for a Stage
 * that belongs to the grant's own tenant (`stageBelongsToTenant`, the check
 * `stage-meta` already applies to `isOwner`). Fails closed when persistence is
 * not configured or the lookup fails.
 *
 * D-O1-6 (owner, 19 Oct 2026), media only: a grant also reads the referenced media of another
 * Stage of the same lesson in the same tenant, because a successor Stage
 * keeps its predecessor's media links (`stage-clone.ts`).
 *
 * D-O1-5 (owner, 19 Oct 2026): a learner grant does not open the editor's GET
 * rows 1, 4 and 7 without the access code (`learnerRefusalWithoutAccessCode`).
 */
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';

import { verifyAccessToken } from '@/lib/server/access-token';
import {
  editorGrantCoversStage,
  stageReferencesMedia,
} from '@/lib/server/teaching-package/comparison-candidate';
import {
  readEditorGrant,
  readEditorGrants,
  type VerifiedEditorGrant,
} from '@/lib/server/teaching-package/editor-grant';

/** Whether the request carries a valid admin access cookie for this `ACCESS_CODE`. */
export function hasValidAccessCookie(cookieValue: string | undefined, accessCode: string): boolean {
  return Boolean(cookieValue) && verifyAccessToken(cookieValue!, accessCode);
}

/** The `openmaic_access` cookie read from raw headers (handlers on a plain `Request`). */
function accessCookieFromHeaders(headers: Headers): string | undefined {
  for (const item of (headers.get('cookie') ?? '').split(';')) {
    const separator = item.indexOf('=');
    if (separator < 0 || item.slice(0, separator).trim() !== 'openmaic_access') continue;
    try {
      return decodeURIComponent(item.slice(separator + 1).trim());
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** Whether the request carries a valid access cookie (true when no `ACCESS_CODE` gates). */
export function hasAccessCookieOrNoGate(headers: Headers): boolean {
  const accessCode = process.env.ACCESS_CODE;
  if (!accessCode) return true;
  return hasValidAccessCookie(accessCookieFromHeaders(headers), accessCode);
}

/** Byte for byte the middleware's 401 (`middleware.ts`). */
export function accessCodeRequiredResponse(): Response {
  return NextResponse.json(
    { success: false, errorCode: 'INVALID_REQUEST', error: 'Access code required' },
    { status: 401 },
  );
}

/**
 * Teacher voice (owner, 22 Nov 2026): a teacher who opened the editor from the
 * admin holds the grant cookie and no access code. The middleware lets such a
 * browser reach `GET /api/server-providers`, `POST /api/generate/tts` and
 * `POST /api/persistence/assets` (`EDITOR_GRANT_EXEMPT_ROUTES`) on cookie presence
 * alone, so each handler decides here: the access cookie, or a signed, unexpired
 * editor grant that is not a learner's. A learner grant keeps the middleware's 401.
 */
export function hasAccessCookieOrTeacherGrant(headers: Headers): boolean {
  if (hasAccessCookieOrNoGate(headers)) return true;
  return readEditorGrants(headers).some(
    (grant) => grant.purpose !== 'learner' && grant.comparisonRevision === undefined,
  );
}

/**
 * D-O1-5 (owner, 19 Oct 2026): before O1 the middleware answered a learner who
 * held only the grant cookie with 401 on `GET teaching-skills`,
 * `GET scene-regeneration` and `GET scene-revisions`. Those handlers call this
 * with the grant they resolve for the path's Stage, so the learner keeps that
 * exact answer (the middleware's 401 body) while `ACCESS_CODE` is set and no
 * valid access cookie is present. Edit, preview and legacy grants, the access
 * cookie, and a deployment without `ACCESS_CODE` get `null` (no change).
 *
 * In the handler, not the middleware: the middleware checks cookie presence
 * only, and an unsigned extra entry in the cookie would get past a check there.
 */
export function learnerRefusalWithoutAccessCode(
  req: Pick<NextRequest, 'cookies'>,
  grant: Pick<VerifiedEditorGrant, 'purpose'> | null,
): Response | null {
  const accessCode = process.env.ACCESS_CODE;
  if (!accessCode || grant?.purpose !== 'learner') return null;
  if (hasValidAccessCookie(req.cookies.get('openmaic_access')?.value, accessCode)) return null;
  // Byte for byte the middleware's 401 (`middleware.ts`).
  return NextResponse.json(
    { success: false, errorCode: 'INVALID_REQUEST', error: 'Access code required' },
    { status: 401 },
  );
}

/** Whether the request holds a non-learner editor grant for a Stage of its own tenant. */
export async function holdsTenantEditorGrant(headers: Headers, stageId: string): Promise<boolean> {
  const grant = readEditorGrant(headers, stageId, { allowComparison: true });
  if (!grant || grant.purpose === 'learner') return false;
  const url = process.env.DATABASE_URL;
  if (!url) return false;
  try {
    const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
    const { pool } = await getServerPersistenceProvider(url);
    return await editorGrantCoversStage(pool, grant);
  } catch {
    return false;
  }
}

/**
 * Media reads (D-O1-1 + D-O1-6): a non-learner grant for this Stage of its own
 * tenant, or for another Stage of the same lesson and tenant whose media this
 * Stage's scenes may still reference.
 */
export async function holdsLessonEditorGrant(
  headers: Headers,
  stageId: string,
  segments: readonly string[],
): Promise<boolean> {
  const grants = readEditorGrants(headers).filter(
    (grant: VerifiedEditorGrant) =>
      grant.purpose !== 'learner' && grant.comparisonRevision === undefined,
  );
  if (grants.length === 0) return false;
  const url = process.env.DATABASE_URL;
  if (!url) return false;
  try {
    const [{ getServerPersistenceProvider }, { readVersion, stageBelongsToVersionLesson }] =
      await Promise.all([
        import('@/lib/persistence/server-provider'),
        import('@/lib/persistence/teaching-package'),
      ]);
    const { pool } = await getServerPersistenceProvider(url);
    for (const grant of grants) {
      const version = await readVersion(pool, grant.versionId, { tenantId: grant.tenantId });
      if (!version || version.currentStageId !== grant.stageId || version.status === 'discarded')
        continue;
      if (grant.stageId === stageId) return true;
      if (
        (await stageBelongsToVersionLesson(pool, stageId, grant.versionId, grant.tenantId)) &&
        (await stageReferencesMedia(pool, grant.stageId, undefined, stageId, segments))
      )
        return true;
    }
    return false;
  } catch {
    return false;
  }
}
