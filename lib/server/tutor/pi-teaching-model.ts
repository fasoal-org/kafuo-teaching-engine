/**
 * GTP remediation GT-12: the Teaching Model version a Pi request's teacher speaks with,
 * resolved on the SERVER from the Stage's authoritative version: a verified grant for
 * `storeState.stage.id` → its pinned version row (read in the grant's own tenant) →
 * `teachingModel.version`. The client's `storeState.teachingModelVersion` is never trusted:
 * the route replaces it with this value (or removes it).
 *
 * The value only selects the persona text (`liveAgentIdentity` → `teacherIdentityFor`: only
 * g5.v16 has its own; every pinned version renders today's prompt). No grant for the Stage,
 * no such version, or any failure gives `undefined`: today's prompts.
 */
import { isTeachingPackageApiConfigured } from '@/lib/config/feature-flags';
import { readVersion } from '@/lib/persistence/teaching-package';
import { readEditorGrants } from '@/lib/server/teaching-package/editor-grant';
import type { TutorRuntimeDeps } from '@/lib/server/tutor/runtime-deps';

export async function resolvePiTeachingModelVersion(
  headers: Headers,
  stage: unknown,
  resolveDeps: () => Promise<TutorRuntimeDeps>,
): Promise<string | undefined> {
  if (!isTeachingPackageApiConfigured()) return undefined;
  const stageId = (stage as { id?: unknown } | null)?.id;
  if (typeof stageId !== 'string' || !stageId) return undefined;
  try {
    const grant = readEditorGrants(headers).find((entry) => entry.stageId === stageId);
    if (!grant) return undefined;
    const { pool } = await resolveDeps();
    const version = await readVersion(pool, grant.versionId, { tenantId: grant.tenantId });
    const teachingModelVersion = version?.teachingModel?.version;
    return typeof teachingModelVersion === 'string' && teachingModelVersion
      ? teachingModelVersion
      : undefined;
  } catch {
    return undefined;
  }
}
