/**
 * GET /api/stage-meta/[stageId] — the per-viewer facts a document does not carry
 * (the reference's stage-meta sidecar, ported onto this branch's owner model).
 *
 * The document seam returns a DOCUMENT: stage + scenes + outline, and nothing
 * about who is asking. The classroom branches on exactly that — `isOwner`
 * decides read-only vs editable — so the split is explicit: the document
 * carries content, this sidecar carries tenancy, and the client fetches both
 * in parallel.
 *
 * ## Everything here is fail-closed on the tombstone
 *
 * `resolveStageAccess` answers `null` for a deleted course exactly as it does
 * for one that never existed, so a deleted course 404s here too. This endpoint
 * is unauthenticated-friendly (any visitor may ask about any id), so if it
 * leaked `{isPublic: true}` for a tombstoned course it would be a public oracle
 * for "this course used to exist".
 *
 * ## No `ownerId` in the response, ever
 *
 * `isOwner` is a boolean derived server-side. Returning the owner's identity
 * key would hand every visitor a stable cross-course identifier for the author.
 */
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';

import { isServerPersistenceConfigured } from '@/lib/config/feature-flags';
import { resolveStageAccess } from '@/lib/server/stage-access';
import { withRequestOwnerId } from '@/lib/server/agent-runtime/with-owner';
import { comparisonStageRequestAllowed } from '@/lib/server/teaching-package/comparison-candidate';
import {
  browserLearnerRef,
  readEditorGrant,
  type VerifiedEditorGrant,
} from '@/lib/server/teaching-package/editor-grant';
import {
  hasValidAccessCookie,
  holdsTenantEditorGrant,
} from '@/lib/server/teaching-package/editor-grant-tenant-access';

// Per-viewer and mutable on every publish/unpublish/delete: this response must
// never be cached, by Next or by anything in front of it.
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type Params = { params: Promise<{ stageId: string }> };

/** The owner headers (its Set-Cookie kept) plus `Cache-Control: no-store`. */
function noStore(headers: Headers): Headers {
  const out = new Headers(headers);
  out.set('Cache-Control', 'no-store');
  return out;
}

/**
 * Vertical expandable whiteboard, plan §4.14 (WB-09): whether the grant this request holds
 * for the Stage selects the expandable player runtime. True only when all three hold:
 *
 * - the grant is an `edit` or a `preview` grant. Decided from the signed purpose, never
 *   from the capability: a learner grant (staff preview included, which is selected by its
 *   document read), a grant minted before the purpose existed and a request without a
 *   grant are `false`, and nothing is looked up for them;
 * - the Stage belongs to the grant's tenant (`stageBelongsToTenant`, the check the document
 *   route applies to every grant);
 * - the grant's own version, read in the grant's own tenant, still names this Stage as its
 *   current one, and its Teaching Model is the development version (g5.v16). A regeneration
 *   can point a draft at another Stage under another model, so the row describes the Stage
 *   only while it names it.
 *
 * Contained: a lookup that throws, no such version row, another Stage and another model are
 * all `false`. Nothing here can change another field of the answer, or its status.
 *
 * The answer selects a player and authorizes nothing: board actions reach a client only in
 * the document read, under that route's own checks. It is built per request and never stored.
 */
async function selectsExpandableBoardRuntime(
  grant: VerifiedEditorGrant | null,
  stageId: string,
): Promise<boolean> {
  if (!grant || (grant.purpose !== 'edit' && grant.purpose !== 'preview')) return false;
  try {
    const [
      { readVersion, stageBelongsToTenant },
      { getServerPersistenceProvider },
      { allowsDevelopmentVisualActions },
    ] = await Promise.all([
      import('@/lib/persistence/teaching-package'),
      import('@/lib/persistence/server-provider'),
      import('@/lib/server/teaching-package/development-visual-actions'),
    ]);
    const { pool } = await getServerPersistenceProvider(process.env.DATABASE_URL ?? '');
    if (!(await stageBelongsToTenant(pool, stageId, grant.tenantId))) return false;
    const version = await readVersion(pool, grant.versionId, { tenantId: grant.tenantId });
    return (
      version !== null &&
      version.tenantId === grant.tenantId &&
      version.currentStageId === stageId &&
      allowsDevelopmentVisualActions(version.teachingModel)
    );
  } catch {
    return false;
  }
}

export async function GET(req: NextRequest, { params }: Params) {
  // Gated on server persistence, NOT on the agent runtime. Ownership is
  // recorded by the persistence route (every request resolves an owner, and
  // the owner-bound document store writes a meta row for every course), so a
  // deployment running persistence without the runtime still has the fact this
  // endpoint reports. Gating on the runtime made this endpoint 404 for every
  // course in that configuration, which left its viewers with no ownership
  // signal at all — indistinguishable, to a client, from "this course has no
  // owner".
  if (!isServerPersistenceConfigured()) return new Response('Not found', { status: 404 });

  const { stageId } = await params;

  // D-O1-2 (Roles Module phase 1): with ACCESS_CODE on, a request without the
  // access cookie reaches this route only through the editor-grant exemption,
  // so it must hold an edit/preview grant for this Stage of its own tenant.
  // Refused exactly like an absent Stage, before any owner is resolved, so no
  // cookie is minted and existence stays hidden.
  const accessCode = process.env.ACCESS_CODE;
  const comparisonAccess = await comparisonStageRequestAllowed(req.headers, stageId).catch(
    () => false,
  );
  if (
    comparisonAccess === false ||
    (comparisonAccess === null &&
      accessCode &&
      !hasValidAccessCookie(req.cookies.get('openmaic_access')?.value, accessCode) &&
      !(await holdsTenantEditorGrant(req.headers, stageId)))
  ) {
    return NextResponse.json(
      { error: 'not_found' },
      { status: 404, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  return withRequestOwnerId(req, async (ownerId, responseHeaders) => {
    try {
      const access = await resolveStageAccess(stageId);

      // Absent or tombstoned — indistinguishable, deliberately.
      if (!access) {
        return NextResponse.json({ error: 'not_found' }, { status: 404, headers: responseHeaders });
      }

      // Identity comparison, and nothing else: this boolean is the client's
      // ONLY owner signal, so a `true` here must mean every write through the
      // owner-bound store will be accepted (the store re-checks the owner
      // scope inside its write transactions). A Stage-scoped Editor grant
      // counts too — but only its `write` capability: a `read` grant leaves
      // the classroom read-only, so preview stays read-only in the UI.
      const editorGrant = readEditorGrant(req.headers, stageId, { allowComparison: true });
      let editorWriteCounts = comparisonAccess === null && editorGrant?.capability === 'write';
      if (editorWriteCounts) {
        // A write grant counts only for the Stage's own tenant (plan §4.4.5).
        const { stageBelongsToTenant } = await import('@/lib/persistence/teaching-package');
        const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
        try {
          const { pool } = await getServerPersistenceProvider(process.env.DATABASE_URL ?? '');
          editorWriteCounts = await stageBelongsToTenant(pool, stageId, editorGrant!.tenantId);
        } catch {
          editorWriteCounts = false;
        }
      }
      const isOwner =
        comparisonAccess === null && (access.ownerId === ownerId || editorWriteCounts);
      // Expandable whiteboard (plan §4.14): asked after every other fact is settled, and it
      // cannot throw, so a failed lookup leaves the answer below exactly as it was.
      const expandableBoardRuntime = await selectsExpandableBoardRuntime(editorGrant, stageId);

      return NextResponse.json(
        {
          isOwner,
          isPublic: access.isPublic,
          publishedAt: access.publishedAt,
          generationComplete: access.generationComplete,
          // DG1-WP1 F08: the viewer holds this Stage through a LEARNER grant. Server-derived
          // from the signed grant; the classroom never grades or shows scores locally then.
          learnerDelivery: editorGrant?.purpose === 'learner',
          // GTP fix-plan V1.1 B2 (M03): the Stage grant's OWN learner key (the readable
          // learner cookie is one value, overwritten by every redeem). The panels bind it at
          // mount and send it with every learner post; the server refuses a mismatch. A
          // partition name, never a credential. Only for a learner grant.
          ...(editorGrant?.purpose === 'learner' ? { learnerKey: editorGrant.learnerKey } : {}),
          // A comparison page can have two distinct preview-grant partitions
          // in one browser. The exact validated Stage supplies its own key.
          ...(comparisonAccess === true && editorGrant?.comparisonRevision !== undefined
            ? { comparisonLearnerKey: editorGrant.learnerKey }
            : {}),
          // GTP fix-plan V1.1 B-review Major 2: the opaque learner reference (one per student
          // and tenant, across lessons); the browser purges a partition only when it differs.
          ...(editorGrant?.purpose === 'learner' && editorGrant.student
            ? {
                learnerRef: browserLearnerRef(editorGrant.tenantId, editorGrant.student.studentRef),
              }
            : {}),
          // Expandable whiteboard (plan §4.14): the player runtime of an authoring session on a
          // g5.v16 package. Absent in every other case, and absent means the legacy runtime.
          ...(expandableBoardRuntime ? { lectureBoardRuntime: 'expandable' as const } : {}),
          // Which layer answered. Diagnostic only — the client must not branch
          // on it.
          source: access.source,
        },
        // GTP fix-plan V1.1 B-review minor 8: per-viewer facts (learner key and reference
        // included) are never cached, like the 404.
        { status: 200, headers: noStore(responseHeaders) },
      );
    } catch (error) {
      console.error('Failed to resolve stage meta', {
        stageId,
        error: error instanceof Error ? error.message : String(error),
      });
      return NextResponse.json(
        { error: 'internal_error' },
        { status: 500, headers: responseHeaders },
      );
    }
  });
}
