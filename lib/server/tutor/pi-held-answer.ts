/**
 * GTP DG5 T4 (D-6): which Pi requests get the held-answer reply guard. Only a request
 * carrying a verified learner grant for `storeState.stage.id` whose current scene comes
 * back held (unreleased) from the SAME hold Help uses (`resolveHelpAnchor` →
 * `helpSceneHold`); the route then buffers the replies' text until each agent ends, checks
 * it and emits it or the fixed "try first" reply (`lib/chat/pi/held-answer-buffer.ts`).
 *
 * Every other request is unchanged and makes no extra read: no grant for the Stage, no
 * capability and no new content in the scenes the client sent (the legacy case), or a
 * scene that is not held. Once a verified learner grant for the Stage is on an enforcing
 * request (capable, or new content), any failure fails closed (every reply of the turn is
 * replaced), as Help refuses then; only a true not-found (`NOT_FOUND`) leaves it unchanged
 * (GTP final review fix 5).
 *
 * GTP remediation GT-01/GT-02 (FS-04): the route no longer uses that client-snapshot
 * decision. `resolvePiProtection` decides on the SERVER from the route's one version read
 * whenever a verified learner grant names the Stage; the client snapshot is consulted only
 * without a stage model (no route caller).
 */
import { isTeachingPackageApiConfigured } from '@/lib/config/feature-flags';
import { getOwnerScopedDocumentStore } from '@/lib/server/agent-runtime/owner-scoped-documents';
import { declaresAttemptRelease } from '@/lib/server/teaching-package/attempt-release';
import { allowsDevelopmentVisualActions } from '@/lib/server/teaching-package/development-visual-actions';
import {
  LEARNER_HANDOFF_STATUSES,
  readEditorGrants,
} from '@/lib/server/teaching-package/editor-grant';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import {
  applyLearnerAttemptHold,
  cachedStageReleaseContext,
  heldAnswersOfScene,
  isNewContentStage,
  type StageReleaseContext,
} from '@/lib/server/teaching-package/learner-attempt-hold';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import { renderSceneText } from '@/lib/server/teaching-package/question-generation';
import { isVerifiedLearnerGrant } from '@/lib/server/tutor/guards';
import { resolveHelpAnchor } from '@/lib/server/tutor/help-service';
import {
  heldAnswerReplyGuard,
  heldAnswersOf,
  type HeldAnswerReplyGuard,
} from '@/lib/server/tutor/held-answer-guard';
import {
  getKafuoIntegrationClient,
  isKafuoIntegrationConfigured,
} from '@/lib/server/tutor/kafuo-integration-client';
import { evaluateLearnerGrantAccess } from '@/lib/server/tutor/learner-access';
import type { PiStageModel } from '@/lib/server/tutor/pi-teaching-model';
import type { TutorRuntimeDeps } from '@/lib/server/tutor/runtime-deps';
import type { AppScene } from '@/lib/types/stage';

export interface PiReplyGuard {
  check: HeldAnswerReplyGuard;
  language: 'ar' | 'en';
}

function languageOf(stage: unknown): 'ar' | 'en' {
  const language = (stage as { language?: unknown } | null)?.language;
  return typeof language === 'string' && language.toLowerCase().startsWith('en') ? 'en' : 'ar';
}

/** GT-01/GT-02 follow-up: what the server decided for one Pi request. */
export interface PiProtection {
  /** The reply guard (and, in the route, the output gate); `null`: none. */
  guard: PiReplyGuard | null;
  /**
   * The server's withheld view of every held scene of the Stage, by scene id. The route
   * replaces the client's copy of each with it, so `read_scene` and every prompt built from
   * `storeState` see only what the learner may see.
   */
  heldScenes?: ReadonlyMap<string, unknown>;
}

type PiStoreState = { stage?: unknown; scenes?: unknown; currentSceneId?: string | null };

const FAIL_CLOSED = (language: 'ar' | 'en'): PiReplyGuard => ({ check: () => true, language });

/**
 * GTP remediation GT-01/GT-02 (FS-04): the protection of one Pi request, decided on the
 * SERVER whenever a verified learner grant names the Stage. `stageModel` is the route's one
 * version read (`resolvePiStageModel`, shared with GT-12); no second version read is made.
 *
 * - No verified learner grant for the Stage: no guard (unchanged).
 * - The version read failed: the fixed-reply guard (fail closed).
 * - No such version (a true not-found): no guard.
 * - A pinned version (any but g5.v16): no guard and no further read (DEC-04).
 * - g5.v16: the Stage is read and projected server-side with the learner read's own hold
 *   (`applyLearnerAttemptHold`, release reads honoured): every held scene comes back in its
 *   withheld view, and a held current scene gets the guard, WHATEVER the client sent (a
 *   missing held marker, no capability, scenes of its own). Any failure but a true
 *   not-found fails closed.
 *
 * Without `stageModel` (no route caller does this) the legacy client-snapshot decision of
 * {@link resolvePiReplyGuard} applies.
 */
export async function resolvePiProtection(
  headers: Headers,
  storeState: PiStoreState,
  resolveDeps: () => Promise<TutorRuntimeDeps>,
  stageModel?: PiStageModel,
): Promise<PiProtection> {
  if (!stageModel) return { guard: await legacyPiReplyGuard(headers, storeState, resolveDeps) };
  if (!isTeachingPackageApiConfigured()) return { guard: null };
  const stageId = (storeState.stage as { id?: unknown } | null)?.id;
  if (typeof stageId !== 'string' || !stageId) return { guard: null };
  let grant;
  try {
    grant = readEditorGrants(headers)
      .filter(isVerifiedLearnerGrant)
      .find((entry) => entry.stageId === stageId);
  } catch {
    return { guard: null };
  }
  if (!grant) return { guard: null };
  const language = languageOf(storeState.stage);
  if (stageModel.failed) return { guard: FAIL_CLOSED(language) };
  if (!stageModel.teachingModelVersion) return { guard: null };
  if (!allowsDevelopmentVisualActions({ version: stageModel.teachingModelVersion })) {
    return { guard: null };
  }
  const sceneId =
    typeof storeState.currentSceneId === 'string' && storeState.currentSceneId
      ? storeState.currentSceneId
      : null;
  try {
    const deps = await resolveDeps();
    // The Stage the grant pins (version, tenant, learner statuses re-checked).
    const document = await readLearnerStageDocument(deps, grant, stageModel.version, stageId);
    const access = await evaluateLearnerGrantAccess(grant, { pool: deps.pool });
    let context: StageReleaseContext | null = null;
    const stageSubjectCode = (document as { stage?: { subjectCode?: unknown } }).stage?.subjectCode;
    const projected = await applyLearnerAttemptHold(
      {
        body: { scenes: document.scenes },
        stageId,
        versionId: grant.versionId,
        tenantId: grant.tenantId,
        scope: access.kind === 'allowed' ? access.scope : null,
        capable: true,
        ...(typeof stageSubjectCode === 'string' ? { stageSubjectCode } : {}),
      },
      {
        context: async (versionId, tenantId) => {
          context = await cachedStageReleaseContext(deps.pool, versionId, tenantId);
          return context;
        },
        releases: isKafuoIntegrationConfigured()
          ? (body) => getKafuoIntegrationClient().activityReleases(body)
          : null,
      },
    );
    const scenes = (projected.body as { scenes: AppScene[] }).scenes;
    const heldScenes = new Map<string, AppScene>();
    for (const id of projected.heldSceneIds) {
      const scene = scenes.find((entry) => entry.id === id);
      if (scene) heldScenes.set(id, scene);
    }
    const current = sceneId ? heldScenes.get(sceneId) : undefined;
    const stored = sceneId
      ? (document.scenes as AppScene[]).find((entry) => entry.id === sceneId)
      : undefined;
    if (!current || !stored) return { guard: null, heldScenes };
    const readContext = context as StageReleaseContext | null;
    const answers = readContext ? heldAnswersOfScene(stored, readContext) : [];
    return {
      guard: {
        check: heldAnswerReplyGuard(answers, [renderSceneText(current, { quizAnalysis: false })]),
        language,
      },
      heldScenes,
    };
  } catch (error) {
    if (error instanceof TeachingPackageError && error.code === 'NOT_FOUND') return { guard: null };
    return { guard: FAIL_CLOSED(language) };
  }
}

/**
 * The Stage document the grant pins, checked against the route's own version read (the
 * same rules as `readLearnerScene`: the version's current Stage, a deliverable status).
 */
async function readLearnerStageDocument(
  deps: TutorRuntimeDeps,
  grant: { versionId: string },
  version: PiStageModel['version'],
  stageId: string,
): Promise<{ scenes: unknown[] }> {
  if (!version || version.id !== grant.versionId || version.currentStageId !== stageId) {
    throw new TeachingPackageError('NOT_FOUND', 'no learner anchor for this stage');
  }
  if (!(LEARNER_HANDOFF_STATUSES as readonly string[]).includes(version.status)) {
    throw new TeachingPackageError('INVALID_TRANSITION', 'the version is not deliverable');
  }
  const store = deps.loadStageDocument
    ? null
    : await getOwnerScopedDocumentStore(TEACHING_PACKAGE_STAGE_OWNER);
  const document = (
    deps.loadStageDocument
      ? await deps.loadStageDocument(stageId)
      : await store!.loadDocument(stageId)
  ) as { scenes?: unknown[] } | null;
  if (!document || !Array.isArray(document.scenes)) {
    throw new TeachingPackageError('NOT_FOUND', 'no learner anchor for this stage');
  }
  return document as { scenes: unknown[] };
}

/** A client scene list with every held scene replaced by the server's withheld view. */
export function withServerHeldScenes<S extends { id?: unknown }>(
  scenes: readonly S[],
  heldScenes: ReadonlyMap<string, unknown> | undefined,
): S[] {
  if (!heldScenes || heldScenes.size === 0) return scenes as S[];
  return scenes.map((scene) =>
    typeof scene?.id === 'string' && heldScenes.has(scene.id)
      ? (heldScenes.get(scene.id) as S)
      : scene,
  );
}

/** The guard for one Pi request, or `null` (the request is served exactly as today). */
export async function resolvePiReplyGuard(
  headers: Headers,
  storeState: PiStoreState,
  resolveDeps: () => Promise<TutorRuntimeDeps>,
  stageModel?: PiStageModel,
): Promise<PiReplyGuard | null> {
  return (await resolvePiProtection(headers, storeState, resolveDeps, stageModel)).guard;
}

/** The client-snapshot decision (DG5 T4, fix 5), used only without a server stage model. */
async function legacyPiReplyGuard(
  headers: Headers,
  storeState: PiStoreState,
  resolveDeps: () => Promise<TutorRuntimeDeps>,
): Promise<PiReplyGuard | null> {
  if (!isTeachingPackageApiConfigured()) return null;
  const stageId = (storeState.stage as { id?: unknown } | null)?.id;
  const sceneId = storeState.currentSceneId;
  if (typeof stageId !== 'string' || !stageId || typeof sceneId !== 'string' || !sceneId) {
    return null;
  }
  const scenes = Array.isArray(storeState.scenes) ? storeState.scenes : [];
  // A capable client (the TE web learner's document reads declare the capability, its Pi
  // requests do not) holds its current scene with the hold's marker: that marker counts as
  // the declaration. A forged marker only adds a guard and a read to the sender's own
  // session; a legacy client never receives one on existing content.
  const current = scenes.find((scene) => (scene as { id?: unknown } | null)?.id === sceneId) as
    | { attemptBoundary?: { state?: unknown } }
    | undefined;
  const capable = declaresAttemptRelease(headers) || current?.attemptBoundary?.state === 'held';
  // The legacy case: no capability and nothing new in what the client holds. No read.
  if (!capable && !isNewContentStage(scenes)) return null;
  let grant;
  try {
    grant = readEditorGrants(headers)
      .filter(isVerifiedLearnerGrant)
      .find((entry) => entry.stageId === stageId);
  } catch {
    return null;
  }
  if (!grant) return null;
  const language = languageOf(storeState.stage);
  try {
    const anchor = await resolveHelpAnchor(await resolveDeps(), grant, {
      versionId: grant.versionId,
      stageId,
      sceneId,
      attemptReleaseCapable: capable,
    });
    const held = heldAnswersOf(anchor);
    return held ? { check: heldAnswerReplyGuard(held, [anchor.sceneText]), language } : null;
  } catch (error) {
    // GTP final review fix 5: past the legacy return and with a verified learner grant for
    // the Stage, this is the enforcing path; any failure fails closed (every reply of the
    // turn is replaced, as for a held scene). Only a true not-found (no such anchor) leaves
    // the request unguarded.
    if (error instanceof TeachingPackageError && error.code === 'NOT_FOUND') return null;
    return { check: () => true, language };
  }
}
