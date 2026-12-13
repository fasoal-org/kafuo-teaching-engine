import type { AppScene } from '@/lib/types/stage';
import type { VerifiedEditorGrant } from '@/lib/server/teaching-package/editor-grant';
import { activityHeldAnswers } from '@/lib/server/teaching-package/learner-attempt-hold';
import {
  deriveNativeEpisodeProgressMetadata,
  verifyNativeSentenceCursor,
} from '@/lib/server/teaching-package/whiteboard-episode/progress-metadata';
import {
  readNativeStepAudioLink,
  stepNarrationPlanFor,
} from '@/lib/server/teaching-package/whiteboard-episode/step-narration';
import {
  readLearnerNativeStepCheckpoint,
  readLearnerNativeSentenceCheckpoint,
  type LearnerAccessScope,
} from '@/lib/server/tutor/learner-access';
import type { HeldAnswer } from './held-answer-guard';

/** A signed audio pin identifies the observed sentence; it does not authorize its egress. */
export function observedWhiteboardSentencePin(
  observation: unknown,
  scene: AppScene,
  stageRevision: number | null,
  grant: VerifiedEditorGrant,
) {
  if (
    !observation ||
    typeof observation !== 'object' ||
    stageRevision === null ||
    scene.type !== 'whiteboard-episode'
  )
    return null;
  const { audioUrl, sentenceId } = observation as Record<string, unknown>;
  if (
    typeof audioUrl !== 'string' ||
    audioUrl.length > 4600 ||
    typeof sentenceId !== 'string' ||
    !sentenceId ||
    sentenceId.length > 200
  )
    return null;
  const match =
    /^\/api\/classroom-media\/([a-zA-Z0-9_-]+)\/audio\/(tts-[a-zA-Z0-9_-]+\.(?:wav|mp3))\?(wbAudio=[a-zA-Z0-9_-]+\.[a-f0-9]{64})$/.exec(
      audioUrl,
    );
  if (!match || match[1] !== grant.stageId) return null;
  const pin = readNativeStepAudioLink(grant, match[2]!, new URLSearchParams(match[3]));
  if (!pin || pin.sceneId !== scene.id || pin.stageRevision !== stageRevision) return null;
  const metadata = deriveNativeEpisodeProgressMetadata(scene, {
    stageId: grant.stageId,
    stageRevision,
    submittedStageRevision: stageRevision,
    sentenceContinuation: pin.sentenceCursor !== undefined,
  });
  if (!metadata || pin.programDigest !== metadata.programDigest) return null;
  const allowed = metadata.stepIds.indexOf(pin.stepId);
  const held =
    metadata.firstUnverifiedStepId === null
      ? metadata.stepIds.length
      : metadata.stepIds.indexOf(metadata.firstUnverifiedStepId);
  if (pin.sentenceCursor) {
    if (
      !verifyNativeSentenceCursor(metadata, {
        episodeId: metadata.episodeId,
        stageRevision,
        programDigest: pin.programDigest,
        lastVisibleStepId: pin.stepId,
        ...pin.sentenceCursor,
      })
    )
      return null;
  } else if (allowed < 0 || allowed >= held) return null;
  const plan = stepNarrationPlanFor(scene, pin.stepId, pin.sentenceCursor);
  if (
    plan?.fileName !== match[2] ||
    !plan.sentences.some((window) => window.sentenceId === sentenceId)
  )
    return null;
  const sentenceText = scene.content.program.steps[allowed]?.sentences.find(
    ({ id }) => id === sentenceId,
  )?.text;
  if (sentenceText === undefined) return null;
  const last = plan.sentences.at(-1);
  return {
    stepId: pin.stepId,
    episodeId: metadata.episodeId,
    programDigest: pin.programDigest,
    sentenceCursor: pin.sentenceCursor,
    sentenceId,
    sentenceText,
    isLastSentence: last?.sentenceId === sentenceId && last.endMs === plan.durationMs,
  };
}

/** Help only accepts a frame from the current exact signed step. */
export async function readObservedWhiteboardSentence(
  observation: unknown,
  scene: AppScene,
  stageRevision: number | null,
  grant: VerifiedEditorGrant,
  scope: LearnerAccessScope | null,
  deps: Parameters<typeof readLearnerNativeStepCheckpoint>[2] = {},
): Promise<{ text: string; heldAnswers?: HeldAnswer[] } | null> {
  const pin = observedWhiteboardSentencePin(observation, scene, stageRevision, grant);
  if (!pin) return null;
  const sentenceProof = pin.sentenceCursor
    ? await readLearnerNativeSentenceCheckpoint(grant, scope, deps)
    : null;
  const current = pin.sentenceCursor
    ? sentenceProof
    : await readLearnerNativeStepCheckpoint(grant, scope, deps);
  if (
    current?.currentSceneId !== scene.id ||
    current.nativeEpisode.stageRevision !== stageRevision ||
    current.nativeEpisode.programDigest !== pin.programDigest ||
    current.nativeEpisode.episodeId !== pin.episodeId ||
    current.nativeEpisode.lastVisibleStepId !== pin.stepId ||
    (pin.sentenceCursor &&
      (sentenceProof?.nativeEpisode.lastVisibleSentenceId !==
        pin.sentenceCursor.lastVisibleSentenceId ||
        sentenceProof.nativeEpisode.activeHoldActionId !== pin.sentenceCursor.activeHoldActionId))
  )
    return null;
  const activeHoldActionId = sentenceProof?.nativeEpisode.activeHoldActionId;
  if (!activeHoldActionId) return { text: pin.sentenceText };

  // Only the action named by the live checkpoint contributes answers. Pauses have none.
  const actions = scene.actions?.filter(({ id }) => id === activeHoldActionId);
  return {
    text: pin.sentenceText,
    heldAnswers: actions?.length === 1 ? activityHeldAnswers({ actions }) : [],
  };
}
