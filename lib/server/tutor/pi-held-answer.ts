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
import { learnerAudienceAdmits } from '@/lib/server/teaching-package/learner-audience';
import {
  applyLearnerAttemptHold,
  cachedStageReleaseContext,
  heldAnswersOfScene,
  isNewContentStage,
  type StageReleaseContext,
} from '@/lib/server/teaching-package/learner-attempt-hold';
import { isNativeWhiteboardScene } from '@/lib/server/teaching-package/learner-scene';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import { renderSceneText } from '@/lib/server/teaching-package/question-generation';
import { isVerifiedLearnerGrant, type VerifiedLearnerGrant } from '@/lib/server/tutor/guards';
import { resolveHelpAnchor } from '@/lib/server/tutor/help-service';
import {
  answerFreeReplyGuard,
  heldAnswerReplyGuard,
  heldAnswersOf,
  type HeldAnswerReplyGuard,
} from '@/lib/server/tutor/held-answer-guard';
import {
  getKafuoIntegrationClient,
  isKafuoIntegrationConfigured,
} from '@/lib/server/tutor/kafuo-integration-client';
import { evaluateLearnerGrantAccess } from '@/lib/server/tutor/learner-access';
import { readObservedWhiteboardSentence } from '@/lib/server/tutor/whiteboard-observed-sentence';
import { resolvePiStageModel, type PiStageModel } from '@/lib/server/tutor/pi-teaching-model';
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
  /**
   * GTP fix-plan V1.1 A1a / P2 GT-09: the learner grant for the Stage may not open it (a
   * g5.v16 Stage without active staff-preview authorization). The route answers 404 before
   * any model call.
   */
  refused?: boolean;
  /**
   * GTP V1.1 P2 (GT-09): active learner access / staff-preview verification is temporarily
   * unavailable. The route answers 503 before any model call.
   */
  unavailable?: boolean;
  /** Pi reads course-wide context. A native Stage without a proven frame uses a fixed reply. */
  unprovenWhiteboardLanguage?: 'ar' | 'en';
  observedWhiteboard?: { sentence: string; language: 'ar' | 'en' };
}

type PiStoreState = { stage?: unknown; scenes?: unknown; currentSceneId?: string | null };

const FAIL_CLOSED = (language: 'ar' | 'en'): PiReplyGuard => ({ check: () => true, language });

/**
 * GTP remediation GT-01/GT-02 (FS-04): the protection of one Pi request, decided on the
 * SERVER whenever a verified learner grant names the Stage. `stageModel` is the route's one
 * version read (`resolvePiStageModel`, shared with GT-12); no second version read is made.
 *
 * - No verified learner grant at all: no guard (unchanged).
 * - Learner grant(s), none for the Stage the client named (challenge fix 1 b): exactly one →
 *   that grant's Stage, read and decided as below (a read fault: the legacy-on-fault rule,
 *   round-3 fix 4); several → the fixed-reply guard when any grant's version is g5.v16 or
 *   unknown, else none (round-3 fix 4: each model through the cache).
 * - The version read failed (GTP fix-plan V1.1 A2, owner ruling A2-Q): the grant's signed
 *   Teaching Model claim decides (else a cached version): g5.v16 or no claim at all → the
 *   fixed-reply guard (never fail open); a pinned claim → no guard (DEC-04). The client
 *   snapshot never decides.
 * - No such version (a true not-found): no guard.
 * - A pinned version (any but g5.v16): no guard and no further read (DEC-04).
 * - g5.v16: the Stage is read and projected server-side with the learner read's own hold
 *   (`applyLearnerAttemptHold`, release reads honoured): every held scene comes back in its
 *   withheld view, and while any scene is held the request gets the guard over the answers
 *   of EVERY held scene (challenge fix 1 a), WHATEVER the client sent (its current scene, a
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
  whiteboardObservation?: unknown,
): Promise<PiProtection> {
  if (!stageModel) return { guard: await legacyPiReplyGuard(headers, storeState, resolveDeps) };
  if (!isTeachingPackageApiConfigured()) return { guard: null };
  const sentStageId = (storeState.stage as { id?: unknown } | null)?.id;
  let learnerGrants: VerifiedLearnerGrant[];
  try {
    learnerGrants = readEditorGrants(headers).filter(isVerifiedLearnerGrant);
  } catch {
    return { guard: null };
  }
  const language = languageOf(storeState.stage);
  let grant = learnerGrants.find((entry) => entry.stageId === sentStageId);
  if (!grant) {
    // No learner grant at all: unchanged (no guard, no read).
    if (learnerGrants.length === 0) return { guard: null };
    // GTP remediation challenge fix 1 (GT-01 b): learner grant(s), but none for the Stage the
    // client named (or none named). The client's Stage id is never trusted to leave a learner
    // unguarded: the one learner grant names the Stage (its own version read, only on this
    // path); with several, which Stage is meant is unknown.
    // GTP remediation round-3 fix 4 (legacy invariant): with several, each grant's Teaching
    // Model is resolved through the cache (a cached pinned version needs no read); only a
    // g5.v16 or unknown one (a read fault, no model) fails closed; all pinned → no guard,
    // as today.
    if (learnerGrants.length !== 1) {
      for (const entry of learnerGrants) {
        const model = await resolvePiStageModel(headers, { id: entry.stageId }, resolveDeps);
        // GTP fix-plan V1.1 A2 / P2 GT-01a: on a read fault, missing authority, or g5.v16
        // grant when the requested stageId matches none of the grants, fail closed to
        // answer-free assistance; only when every grant is a positively confirmed pinned
        // version does it stay unguarded.
        if (
          model.missing ||
          !model.teachingModelVersion ||
          allowsDevelopmentVisualActions({ version: model.teachingModelVersion })
        ) {
          return { guard: FAIL_CLOSED(language) };
        }
      }
      return { guard: null };
    }
    grant = learnerGrants[0];
    // Round-3 fix 4: a read fault falls to the legacy-on-fault rule below (a cached g5.v16
    // version or the snapshot predicate), never an unconditional fixed reply.
    stageModel = await resolvePiStageModel(headers, { id: grant.stageId }, resolveDeps);
  }
  const stageId = grant.stageId;
  // GTP fix-plan V1.1 A1a: a g5.v16 Stage is not served to a learner grant without the
  // staff-preview audience (the same decision as the document read, Help and the learner-stage
  // routes). A cached g5.v16 version decides it during a read fault too.
  // GTP fix-plan V1.1 A2 / P2 GT-01a: when the version cannot be read or is missing, the
  // grant's SIGNED claim decides audience; missing/unknown authority NEVER falls back to
  // unrestricted delivery.
  const effectiveModel = stageModel.failed
    ? (grant.teachingModelVersion ?? stageModel.teachingModelVersion)
    : (stageModel.teachingModelVersion ?? grant.teachingModelVersion);
  if (!learnerAudienceAdmits(grant, effectiveModel)) {
    return { guard: null, refused: true };
  }
  if (stageModel.failed) {
    // Owner ruling A2-Q (never fail open): a g5.v16 claim, or no claim at all (a grant minted
    // before A2 with nothing cached), gets the answer-free reply. A pinned claim keeps today's
    // behaviour (no guard), so a pinned Stage is not answered with the fixed reply on every
    // turn during a database fault (DEC-04). The former snapshot residual is closed.
    return !effectiveModel || allowsDevelopmentVisualActions({ version: effectiveModel })
      ? { guard: FAIL_CLOSED(language) }
      : { guard: null };
  }
  // GTP V1.1 P2 (GT-01a): missing version row or missing teachingModel.version fails closed
  // to answer-free assistance, never unrestricted delivery.
  if (stageModel.missing || !stageModel.teachingModelVersion) {
    return { guard: FAIL_CLOSED(language) };
  }
  if (!allowsDevelopmentVisualActions({ version: stageModel.teachingModelVersion })) {
    return { guard: null };
  }
  try {
    const deps = await resolveDeps();
    // GTP V1.1 P2 (GT-09): active staff-preview authorization check before reading or calling
    // the model; a revoked staff-preview learner is refused (404), and an unavailable check
    // fails closed (503) before any model call.
    const kafuoClient =
      deps.kafuo && typeof deps.kafuo.checkLearnerAccess === 'function' ? deps.kafuo : undefined;
    const access = await evaluateLearnerGrantAccess(grant, {
      pool: deps.pool,
      ...(kafuoClient ? { client: kafuoClient } : {}),
      ...(deps.now ? { now: deps.now } : {}),
      teachingModelVersion: stageModel.teachingModelVersion,
    });
    if (access.kind === 'denied') return { guard: null, refused: true };
    if (access.kind === 'unavailable') return { guard: null, unavailable: true };
    // The Stage the grant pins (version, tenant, learner statuses re-checked).
    const document = await readLearnerStageDocument(deps, grant, stageModel.version, stageId);
    if (document.scenes.some(isNativeWhiteboardScene)) {
      const original = (document.scenes as AppScene[]).find(
        (scene) => scene?.id === storeState.currentSceneId,
      );
      if (original && whiteboardObservation && isKafuoIntegrationConfigured()) {
        const observed = await readObservedWhiteboardSentence(
          whiteboardObservation,
          original,
          stageModel.version?.submittedStageRev ?? null,
          grant,
          access.scope,
          { ...(kafuoClient ? { client: kafuoClient } : {}) },
        ).catch(() => null);
        if (observed?.text) {
          const { text: sentence, heldAnswers } = observed;
          return {
            guard: heldAnswers
              ? {
                  check: heldAnswers.length
                    ? heldAnswerReplyGuard(heldAnswers, [sentence])
                    : answerFreeReplyGuard,
                  language,
                }
              : null,
            observedWhiteboard: { sentence, language },
          };
        }
      }
      return isKafuoIntegrationConfigured()
        ? { guard: null, unprovenWhiteboardLanguage: language }
        : { guard: null, unavailable: true };
    }
    let context: StageReleaseContext | null = null;
    const stageSubjectCode = (document as { stage?: { subjectCode?: unknown } }).stage?.subjectCode;
    const projected = await applyLearnerAttemptHold(
      {
        body: { scenes: document.scenes },
        stageId,
        versionId: grant.versionId,
        tenantId: grant.tenantId,
        scope: access.scope,
        capable: true,
        teachingModelVersion: stageModel.teachingModelVersion,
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
    if (heldScenes.size === 0) return { guard: null, heldScenes };
    // GTP remediation challenge fix 1 (GT-01 a): every held scene of the Stage is guarded,
    // whatever `currentSceneId` the client sent (a learner may ask about a held exercise from
    // another scene). One guard per held scene, over its own answers and its own visible text
    // (a value one scene shows never excuses another scene's answer); a reply is replaced
    // when any of them flags it. No extra read: the held set is the one computed above.
    const readContext = context as StageReleaseContext | null;
    const storedScenes = document.scenes as AppScene[];
    const checks: HeldAnswerReplyGuard[] = [];
    for (const [id, projectedScene] of heldScenes) {
      const stored = storedScenes.find((entry) => entry.id === id);
      if (!stored) continue;
      const answers = readContext ? heldAnswersOfScene(stored, readContext) : [];
      // GTP fix-plan V1.1 A2: a held scene with an empty guard set (no guide answer, key or
      // closed calculation) gets the answer-free reply, Stage-wide.
      checks.push(
        answers.length === 0
          ? answerFreeReplyGuard
          : heldAnswerReplyGuard(answers, [
              renderSceneText(projectedScene, { quizAnalysis: false }),
            ]),
      );
    }
    return {
      guard: { check: (reply) => checks.some((check) => check(reply)), language },
      heldScenes,
    };
  } catch {
    // GTP V1.1 P2 (GT-01a): missing Stage document, mismatched currentStageId, or any other
    // authority failure on a g5.v16 grant fails closed (answer-free), never unrestricted.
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
    if (!held) return null;
    return {
      check:
        held.length === 0 ? answerFreeReplyGuard : heldAnswerReplyGuard(held, [anchor.sceneText]),
      language,
    };
  } catch {
    // GTP V1.1 P2 (GT-01a): past the legacy return and with a verified learner grant for
    // the Stage, any failure (including NOT_FOUND) fails closed to answer-free assistance.
    return { check: () => true, language };
  }
}
