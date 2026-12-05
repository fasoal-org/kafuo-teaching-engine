/**
 * GTP DG5 T4 (D-6): which Pi requests get the held-answer reply guard. Only a request
 * carrying a verified learner grant for `storeState.stage.id` whose current scene comes
 * back held (unreleased) from the SAME hold Help uses (`resolveHelpAnchor` →
 * `helpSceneHold`); the route then buffers the replies' text until each agent ends, checks
 * it and emits it or the fixed "try first" reply (`lib/chat/pi/held-answer-buffer.ts`).
 *
 * Every other request is unchanged and makes no extra read: no grant for the Stage, no
 * capability and no new content in the scenes the client sent (the legacy case), or a
 * scene that is not held. A failure of the enforcing hold fails closed (every reply of the
 * turn is replaced), as Help refuses then; any other failure leaves the request unchanged.
 */
import { isTeachingPackageApiConfigured } from '@/lib/config/feature-flags';
import { declaresAttemptRelease } from '@/lib/server/teaching-package/attempt-release';
import { readEditorGrants } from '@/lib/server/teaching-package/editor-grant';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import { isNewContentStage } from '@/lib/server/teaching-package/learner-attempt-hold';
import { isVerifiedLearnerGrant } from '@/lib/server/tutor/guards';
import { resolveHelpAnchor } from '@/lib/server/tutor/help-service';
import {
  heldAnswerReplyGuard,
  heldAnswersOf,
  type HeldAnswerReplyGuard,
} from '@/lib/server/tutor/held-answer-guard';
import type { TutorRuntimeDeps } from '@/lib/server/tutor/runtime-deps';

export interface PiReplyGuard {
  check: HeldAnswerReplyGuard;
  language: 'ar' | 'en';
}

function languageOf(stage: unknown): 'ar' | 'en' {
  const language = (stage as { language?: unknown } | null)?.language;
  return typeof language === 'string' && language.toLowerCase().startsWith('en') ? 'en' : 'ar';
}

/** The guard for one Pi request, or `null` (the request is served exactly as today). */
export async function resolvePiReplyGuard(
  headers: Headers,
  storeState: { stage?: unknown; scenes?: unknown; currentSceneId?: string | null },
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
    // The enforcing hold could not be computed: fail closed, as Help does.
    if (error instanceof TeachingPackageError && error.code === 'SCENE_RUNTIME_UNAVAILABLE') {
      return { check: () => true, language };
    }
    return null;
  }
}
