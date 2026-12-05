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
 */
import { isTeachingPackageApiConfigured } from '@/lib/config/feature-flags';
import { readVersion } from '@/lib/persistence/teaching-package';
import { readEditorGrants } from '@/lib/server/teaching-package/editor-grant';
import { isVerifiedLearnerGrant } from '@/lib/server/tutor/guards';
import type { TutorRuntimeDeps } from '@/lib/server/tutor/runtime-deps';

export interface PiStageModel {
  /** The Stage's pinned Teaching Model version; absent: no grant, no such version, a failure. */
  teachingModelVersion?: string;
  /** A grant for the Stage was found but its version could not be read. */
  failed: boolean;
  /** The version row this was read from (reused by the Pi protection: no second read). */
  version?: { id: string; currentStageId: string | null; status: string };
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
  try {
    const { pool } = await resolveDeps();
    const version = await readVersion(pool, grant.versionId, { tenantId: grant.tenantId });
    const teachingModelVersion = version?.teachingModel?.version;
    return typeof teachingModelVersion === 'string' && teachingModelVersion && version
      ? {
          teachingModelVersion,
          failed: false,
          version: {
            id: version.id,
            currentStageId: version.currentStageId ?? null,
            status: version.status,
          },
        }
      : { failed: false };
  } catch {
    return { failed: true };
  }
}
