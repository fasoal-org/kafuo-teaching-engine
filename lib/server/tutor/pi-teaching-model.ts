/**
 * GTP remediation GT-12: the Teaching Model version of a Pi request's Stage, resolved on the
 * SERVER from the Stage's authoritative version: a verified grant for `storeState.stage.id`
 * (a learner grant first) → its pinned version row (read in the grant's own tenant) →
 * `teachingModel.version`. The client's `storeState.teachingModelVersion` is never trusted:
 * the route replaces it with this value (or removes it).
 *
 * The value selects the persona text (`liveAgentIdentity` → `teacherIdentityFor`: only
 * g5.v16 has its own; every pinned version renders today's prompt). GT-01/GT-02 follow-up:
 * the SAME read decides whether the Pi held-answer protection is server-computed
 * (`resolvePiProtection`); `failed` lets a verified learner grant fail closed.
 *
 * GTP remediation challenge fix 3: the resolved Teaching Model is cached per version (a
 * pinned version is immutable), so a pinned-version turn reads at most once per version
 * per process; see {@link resolvePiStageModel}.
 */
import { isTeachingPackageApiConfigured } from '@/lib/config/feature-flags';
import { readVersion } from '@/lib/persistence/teaching-package';
import { allowsDevelopmentVisualActions } from '@/lib/server/teaching-package/development-visual-actions';
import {
  LEARNER_HANDOFF_STATUSES,
  readEditorGrants,
} from '@/lib/server/teaching-package/editor-grant';
import { isVerifiedLearnerGrant } from '@/lib/server/tutor/guards';
import type { TutorRuntimeDeps } from '@/lib/server/tutor/runtime-deps';

export interface PiStageModel {
  /**
   * The Stage's pinned Teaching Model version; absent: no grant, no such version, a failure
   * with nothing cached. With `failed`, the cached version of a g5.v16 Stage.
   */
  teachingModelVersion?: string;
  /** A grant for the Stage was found but its version could not be read. */
  failed: boolean;
  /**
   * GTP V1.1 P2 (GT-01a): the version read succeeded, but no version row or no
   * `teachingModel.version` exists (missing authority — never treated as pinned legacy).
   */
  missing?: boolean;
  /** The version row this was read from (reused by the Pi protection: no second read). */
  version?: {
    id: string;
    currentStageId: string | null;
    status: string;
    submittedStageRev?: number;
  };
}

/**
 * GTP remediation challenge fix 3: the Teaching Model version a version row pins, by
 * `<tenantId>:<versionId>:<stageId>` (round-3 fix 1; only a verified learner read of an
 * approved or superseded version is kept), in process memory (bounded, least recently used first out). A
 * version's Teaching Model never changes once pinned, so a pinned-version Stage (any but
 * g5.v16) is resolved from here with no read: legacy Pi turns make at most one version read
 * per version per process. A g5.v16 version is still read on every turn (the protection
 * needs its current status and Stage), but a read failure then still knows it is g5.v16.
 * Only a resolved version is kept: never a not-found or a failure.
 */
const STAGE_MODEL_CACHE_LIMIT = 1000;
const stageModelCache = new Map<string, string>();

function cachedTeachingModel(key: string): string | undefined {
  const value = stageModelCache.get(key);
  if (value !== undefined) {
    stageModelCache.delete(key);
    stageModelCache.set(key, value);
  }
  return value;
}

function rememberTeachingModel(key: string, value: string): void {
  stageModelCache.delete(key);
  stageModelCache.set(key, value);
  while (stageModelCache.size > STAGE_MODEL_CACHE_LIMIT) {
    const oldest = stageModelCache.keys().next().value;
    if (oldest === undefined) break;
    stageModelCache.delete(oldest);
  }
}

/** Tests only: forget every cached Teaching Model version. */
export function clearPiStageModelCacheForTests(): void {
  stageModelCache.clear();
}

export async function resolvePiStageModel(
  headers: Headers,
  stage: unknown,
  resolveDeps: () => Promise<TutorRuntimeDeps>,
): Promise<PiStageModel> {
  if (!isTeachingPackageApiConfigured()) return { failed: false };
  const stageId = (stage as { id?: unknown } | null)?.id;
  if (typeof stageId !== 'string' || !stageId) return { failed: false };
  let grant;
  try {
    const grants = readEditorGrants(headers).filter((entry) => entry.stageId === stageId);
    grant = grants.find(isVerifiedLearnerGrant) ?? grants[0];
  } catch {
    return { failed: false };
  }
  if (!grant) return { failed: false };
  // GTP remediation round-3 fix 1: keyed by the Stage too (a relinked draft names a new one).
  const cacheKey = `${grant.tenantId}:${grant.versionId}:${grant.stageId}`;
  const learnerRead = isVerifiedLearnerGrant(grant);
  const cached = cachedTeachingModel(cacheKey);
  // A pinned version: today's identity and no protection, so no read is needed.
  if (cached !== undefined && !allowsDevelopmentVisualActions({ version: cached })) {
    return { teachingModelVersion: cached, failed: false };
  }
  try {
    const { pool } = await resolveDeps();
    const version = await readVersion(pool, grant.versionId, { tenantId: grant.tenantId });
    const teachingModelVersion = version?.teachingModel?.version;
    if (typeof teachingModelVersion === 'string' && teachingModelVersion && version) {
      // Round-3 fix 1: only a verified learner read of a learner-servable version (approved or
      // superseded: its Teaching Model can no longer be relinked) is cached; a preview or
      // edit grant, or a draft, is read every turn.
      if (learnerRead && (LEARNER_HANDOFF_STATUSES as readonly string[]).includes(version.status)) {
        rememberTeachingModel(cacheKey, teachingModelVersion);
      }
      return {
        teachingModelVersion,
        failed: false,
        version: {
          id: version.id,
          currentStageId: version.currentStageId ?? null,
          status: version.status,
          ...(typeof version.submittedStageRev === 'number'
            ? { submittedStageRev: version.submittedStageRev }
            : {}),
        },
      };
    }
    // GTP V1.1 P2 (GT-01a): missing version row or missing teachingModel.version is missing
    // authority (never silent legacy). Keep the grant's signed claim only so audience refusal
    // still applies on g5.v16.
    const claim = learnerRead ? grant.teachingModelVersion : undefined;
    return claim !== undefined
      ? { teachingModelVersion: claim, failed: false, missing: true }
      : { failed: false, missing: true };
  } catch {
    // GTP fix-plan V1.1 A2: a learner grant's SIGNED Teaching Model claim names the version
    // during the fault (then a cached one); the client's value is never used. With neither,
    // the protection gives the answer-free reply (owner ruling A2-Q).
    const claim = learnerRead ? grant.teachingModelVersion : undefined;
    const known = claim ?? cached;
    return known !== undefined ? { teachingModelVersion: known, failed: true } : { failed: true };
  }
}
