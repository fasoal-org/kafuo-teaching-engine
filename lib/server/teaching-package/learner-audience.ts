/**
 * g5.v16 requires a signed staff preview or published learner session.
 * Authoring remains separate. Missing or invalid learner claims do not open a Stage.
 * - Authoring grants (`edit` / `preview`) are never decided here: full access, labelled
 *   authoring, and never the identity answer protection is evaluated with.
 * - Pinned versions (g5.v1–g5.v15) are unchanged for every learner (DEC-04).
 * - The Teaching Model comes from the grant's signed claim when present (A2), else from the
 *   pinned version row (read in the grant's own tenant; immutable for approved / superseded
 *   versions, so cached). A read that fails is never an admission: the caller fails closed.
 */
import type { Queryable } from '@openmaic/storage/document/pg';

import {
  WHITEBOARD_EPISODE_CAPABILITY,
  WHITEBOARD_RUNTIME_CAPABILITY_PREFIX,
} from '@/lib/delivery/whiteboard-episode-capability';
import { readVersion } from '@/lib/persistence/teaching-package';
import { allowsDevelopmentVisualActions } from '@/lib/server/teaching-package/development-visual-actions';
import {
  LEARNER_HANDOFF_STATUSES,
  STAFF_PREVIEW_AUDIENCE,
  PUBLISHED_AUDIENCE,
  isLearnerSessionRef,
  type VerifiedEditorGrant,
} from '@/lib/server/teaching-package/editor-grant';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import { LECTURE_BOARD_CAPABILITY } from '@/lib/whiteboard/lecture-board-delivery';

type AudienceGrant = Pick<VerifiedEditorGrant, 'purpose' | 'audience'> &
  Partial<VerifiedEditorGrant>;

// Publication eligibility is established by the backend at handoff and
// checked again by the learner-access service on protected reads.
export function isBoardLearnerGrant(grant: AudienceGrant): boolean {
  return (
    isStaffPreviewGrant(grant) ||
    (grant.purpose === 'learner' &&
      grant.capability === 'read' &&
      grant.audience === PUBLISHED_AUDIENCE &&
      grant.teachingModelVersion === 'g5.v16' &&
      !!grant.student?.studentRef &&
      isLearnerSessionRef(grant.learnerRef) &&
      grant.comparisonRevision === undefined)
  );
}

/** A learner grant of a registered staff test-student (never an authoring grant). */
export function isStaffPreviewGrant(grant: AudienceGrant): boolean {
  return grant.purpose === 'learner' && grant.audience === STAFF_PREVIEW_AUDIENCE;
}

/**
 * What a grant is, for labels and audit: `authoring` (edit/preview: full access, never the
 * protection-evaluation identity), `staff_preview` or `learner`.
 */
export function grantAudienceLabel(
  grant: AudienceGrant,
): 'authoring' | 'staff_preview' | 'learner' {
  if (grant.purpose !== 'learner') return 'authoring';
  return isStaffPreviewGrant(grant) ? 'staff_preview' : 'learner';
}

/**
 * The pure decision: may this grant open a Stage of this Teaching Model version? Authoring
 * grants and pinned versions: yes. g5.v16: verified staff preview or a signed publication session.
 */
export function learnerAudienceAdmits(
  grant: AudienceGrant,
  teachingModelVersion: string | null | undefined,
): boolean {
  if (grant.purpose !== 'learner') return true;
  if (!allowsDevelopmentVisualActions({ version: teachingModelVersion })) return true;
  return isBoardLearnerGrant(grant);
}

/** The refusal: non-enumerating, the same 404 a legacy client gets. */
export function learnerAudienceRefusal(): TeachingPackageError {
  return new TeachingPackageError('NOT_FOUND', 'no learner anchor for this stage');
}

/** Throws {@link learnerAudienceRefusal} when the grant may not open this version's Stage. */
export function requireLearnerAudience(
  grant: AudienceGrant,
  teachingModelVersion: string | null | undefined,
): void {
  if (!learnerAudienceAdmits(grant, teachingModelVersion)) throw learnerAudienceRefusal();
}

/**
 * GTP fix-plan V1.1 F7-followup (owner ruling: scope on the server): the delivery
 * capabilities honoured on a LEARNER read. `reveal_v1` and `annotate_v1` are honoured only
 * when the grant's Teaching Model is the development one (g5.v16); for any other version,
 * or one that could not be resolved (fail closed), those two tokens are dropped before the
 * projection, so a pinned g5.v1–g5.v15 learner read is byte-identical whatever a client
 * declares or any path wrote. Every other token is unchanged. The SAME set when nothing drops.
 *
 * Vertical expandable whiteboard (plan §4.10): `lecture_board_v1` joins the list, so it too
 * is dropped for every other version and for a version that could not be resolved, before
 * the delivery predicate below reads the set.
 * WB-C07 applies the same version scope to the native episode and runtime declarations.
 */
export const DEVELOPMENT_ONLY_LEARNER_CAPABILITIES: readonly string[] = [
  'reveal_v1',
  'annotate_v1',
  LECTURE_BOARD_CAPABILITY,
];

export function learnerDeliveryCapabilities(
  declared: ReadonlySet<string>,
  teachingModelVersion: string | null | undefined,
): ReadonlySet<string> {
  if (allowsDevelopmentVisualActions({ version: teachingModelVersion ?? null })) return declared;
  const eligible = [...declared].filter(
    (token) =>
      !DEVELOPMENT_ONLY_LEARNER_CAPABILITIES.includes(token) &&
      token !== WHITEBOARD_EPISODE_CAPABILITY &&
      !token.startsWith(WHITEBOARD_RUNTIME_CAPABILITY_PREFIX),
  );
  return eligible.length === declared.size ? declared : new Set(eligible);
}

/**
 * Vertical expandable whiteboard, plan §4.10 (Staff Preview delivery): whether ONE learner
 * read may carry the lecture board (its `wb_*` Actions) and the runtime header.
 *
 * It states conditions 2, 3 and 4 of the plan. Condition 1 is where it is called: only for a
 * grant-covered learner `GET` whose evaluation SUCCEEDED (the grant belongs to the Stage's
 * tenant, the model was read, the audience was admitted and the learner's access was
 * confirmed). It is never reached for a refused evaluation.
 *
 * - 2: the grant covers a staff preview or published learner session.
 * - 3: `teachingModelVersion`, the value the admission itself resolved, is g5.v16. The
 *   caller passes that value and never the grant's own claim as a fallback. `null` or absent
 *   is false.
 * - 4: `capabilities`, the set AFTER {@link learnerDeliveryCapabilities}, holds
 *   `lecture_board_v1`: the client said it can play a board.
 *
 * Every unknown is false, and false is the read every learner had before: the board removed.
 */
export function lectureBoardDeliveryFor(read: {
  grant: AudienceGrant;
  teachingModelVersion: string | null | undefined;
  capabilities: ReadonlySet<string>;
}): boolean {
  return (
    isBoardLearnerGrant(read.grant) &&
    allowsDevelopmentVisualActions({ version: read.teachingModelVersion ?? null }) &&
    read.capabilities.has(LECTURE_BOARD_CAPABILITY)
  );
}

const CACHE_LIMIT = 1000;
/** `<tenant>\0<version>` → Teaching Model version (approved / superseded rows only). */
const modelCache = new Map<string, string>();

/** Tests only. */
export function clearLearnerAudienceCacheForTests(): void {
  modelCache.clear();
}

/**
 * The Teaching Model version of a learner grant's pinned version: the grant's signed claim
 * (A2) when it has one, else the version row (cached once approved or superseded). `null` when
 * there is no such version. Throws `LEARNER_ACCESS_UNAVAILABLE` (503, retryable) when it cannot
 * be read: never an admission.
 */
export async function learnerGrantTeachingModel(
  pool: Queryable,
  grant: Pick<VerifiedEditorGrant, 'tenantId' | 'versionId'> & {
    teachingModelVersion?: string;
  },
): Promise<string | null> {
  if (typeof grant.teachingModelVersion === 'string' && grant.teachingModelVersion) {
    return grant.teachingModelVersion;
  }
  const key = `${grant.tenantId}\u0000${grant.versionId}`;
  const cached = modelCache.get(key);
  if (cached !== undefined) return cached;
  let version: Awaited<ReturnType<typeof readVersion>>;
  try {
    version = await readVersion(pool, grant.versionId, { tenantId: grant.tenantId });
  } catch {
    throw new TeachingPackageError(
      'LEARNER_ACCESS_UNAVAILABLE',
      'the lesson cannot be opened right now; try again shortly',
      { retryAfterS: 5 },
    );
  }
  const model = version?.teachingModel?.version;
  if (!version || typeof model !== 'string' || !model) return null;
  if ((LEARNER_HANDOFF_STATUSES as readonly string[]).includes(version.status)) {
    if (modelCache.size >= CACHE_LIMIT) {
      modelCache.delete(modelCache.keys().next().value as string);
    }
    modelCache.set(key, model);
  }
  return model;
}
