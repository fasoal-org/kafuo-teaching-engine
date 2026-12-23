import {
  isWhiteboardEpisodeContent,
  sanitizeAudioProvenance,
  type Action,
  type SpeechAction,
  type WhiteboardEpisodeContent,
} from '@openmaic/dsl';

import { sha256Hex } from '@/lib/server/speech/delivery-instructions';
import { episodeSentenceTimeMap } from '@/lib/server/speech/episode-alignment';
import { optionalThinkingMs } from '@/lib/choreography/pause';
import { boardSpeechCue } from './participation-speech';
import { releaseEventsFor } from '@/lib/server/teaching-package/attempt-release';
import { canonicalJson } from '@/lib/server/teaching-package/package-review-input';
import type { AppScene } from '@/lib/types/stage';
import type { LearnerNativeSentenceCheckpoint } from '@/lib/server/tutor/kafuo-integration-client';
import type { VerifiedNativeSentenceCursor } from './step-narration';
import {
  WHITEBOARD_BRIDGE_ID_MAX,
  WHITEBOARD_BRIDGE_MAX_STEPS,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import { buildWhiteboardEpisodeTimeline } from './timeline';

export interface NativeEpisodeProgressMetadata {
  readonly episodeId: string;
  readonly stageRevision: number;
  readonly programDigest: string;
  readonly stepIds: readonly string[];
  /** The first step excluded by the authored episode's conservative hold ceiling. */
  readonly firstUnverifiedStepId: string | null;
  /** Quiz scenes explicitly linked in the same approved Stage. Backend verifies the attempt. */
  readonly prerequisiteQuizSceneIds?: readonly string[];
  readonly sentenceSpans?: readonly { stepId: string; sentenceIds: readonly string[] }[];
  readonly sentenceHolds?: readonly NativeSentenceHold[];
  readonly firstUnverifiedSentenceId?: string | null;
}

type NativeSentenceHold = {
  actionId: string;
  afterSentenceId: string | null;
} & (
  | { kind: 'activity'; release: 'verified_attempt' }
  | { kind: 'pause'; resume: 'learner' | 'auto'; durationMs?: number }
);

export interface NativeEpisodeRevisionPin {
  readonly stageId: string;
  readonly stageRevision: number;
  readonly submittedStageRevision: number | null;
  readonly sentenceContinuation?: boolean;
}

export function hasNativeParticipation(scenes: readonly AppScene[]): boolean {
  return scenes.some(
    (scene) =>
      scene.type === 'whiteboard-episode' &&
      scene.actions?.some(({ type }) => type === 'pause' || type === 'activity'),
  );
}

/** Check the Backend's current cursor against the exact saved sentence and hold identities. */
export function verifyNativeSentenceCursor(
  metadata: NativeEpisodeProgressMetadata,
  position: LearnerNativeSentenceCheckpoint['nativeEpisode'],
): VerifiedNativeSentenceCursor | null {
  const {
    episodeId,
    stageRevision,
    programDigest,
    lastVisibleStepId,
    lastVisibleSentenceId,
    activeHoldActionId,
  } = position;
  const { sentenceSpans, sentenceHolds, firstUnverifiedSentenceId } = metadata;
  if (
    episodeId !== metadata.episodeId ||
    stageRevision !== metadata.stageRevision ||
    programDigest !== metadata.programDigest ||
    !lastVisibleStepId ||
    !lastVisibleSentenceId ||
    !sentenceSpans ||
    !sentenceHolds ||
    !sentenceSpans
      .find(({ stepId }) => stepId === lastVisibleStepId)
      ?.sentenceIds.includes(lastVisibleSentenceId) ||
    (activeHoldActionId !== null &&
      !sentenceHolds.some(
        ({ actionId, afterSentenceId }) =>
          actionId === activeHoldActionId && afterSentenceId === lastVisibleSentenceId,
      ))
  )
    return null;
  const ids = sentenceSpans.flatMap(({ sentenceIds }) => sentenceIds);
  if (
    firstUnverifiedSentenceId !== null &&
    (firstUnverifiedSentenceId === undefined ||
      ids.indexOf(lastVisibleSentenceId) >= ids.indexOf(firstUnverifiedSentenceId))
  )
    return null;
  return { lastVisibleSentenceId, activeHoldActionId };
}

function boundedId(id: string): boolean {
  if (!id || id.length > WHITEBOARD_BRIDGE_ID_MAX || id.trim() !== id || id.includes('\ufeff')) {
    return false;
  }
  const characters = Array.from(id);
  return (
    characters.length <= 200 &&
    characters.every((character) => {
      const code = character.charCodeAt(0);
      return code >= 32 && (code < 127 || code > 159);
    })
  );
}

function measuredSegments(action: SpeechAction) {
  const provenance = sanitizeAudioProvenance(action.audioProvenance);
  const segments = provenance?.episodeSegmentMap;
  return action.audioId?.trim() &&
    !action.audioInvalidated &&
    segments &&
    provenance.measuredDurationMs === segments.durationMs
    ? segments
    : null;
}

/** Number of complete steps strictly before the first authored hold. */
function countStepsBeforeHold(
  content: WhiteboardEpisodeContent,
  actions: readonly Action[],
  speech: readonly SpeechAction[],
): number {
  const timeMap = episodeSentenceTimeMap(content, speech.map(measuredSegments));
  if (!timeMap) return 0;
  try {
    const { timeline } = buildWhiteboardEpisodeTimeline(content, timeMap, {
      actions,
    });
    const hold = timeline.participation?.[0];
    if (!hold) return 0;

    const precedingSentences = new Set(
      timeMap.runs
        .slice(0, hold.runBoundary)
        .flatMap(({ sentences }) => sentences.map(({ sentenceId }) => sentenceId)),
    );
    const { steps } = content.program;
    const unverified = steps.findIndex(
      ({ sentences }) =>
        // Silent steps have no measured placement relative to the hold.
        !sentences.length || sentences.some(({ id }) => !precedingSentences.has(id)),
    );
    return unverified < 0 ? steps.length : unverified;
  } catch {
    return 0;
  }
}

/**
 * A stop that may stand after a spoken attempt: an activity, a stop that waits for the learner,
 * or a thinking pause saved as optional. The words alone never make a stop optional.
 */
function followsAttempt(action?: Action): boolean {
  return (
    action?.type === 'activity' ||
    (action?.type === 'pause' && (action.resume === 'learner' || optionalThinkingMs(action) > 0))
  );
}

function firstUnverifiedStep(
  scene: Extract<AppScene, { type: 'whiteboard-episode' }>,
): string | null {
  const { content, actions } = scene;
  const { steps } = content.program;
  const first = steps[0]!.id;
  if (!Array.isArray(actions) || 'attemptBoundary' in scene) return first;

  const speech: SpeechAction[] = [];
  const actionIds = new Set<string>();
  let hasHold = false;
  for (const action of actions) {
    if (!action || typeof action.id !== 'string' || !action.id.trim() || actionIds.has(action.id)) {
      return first;
    }
    actionIds.add(action.id);
    if (action.type === 'pause' || action.type === 'activity') {
      hasHold = true;
    } else if (
      action.type === 'speech' &&
      typeof action.text === 'string' &&
      !('conditional' in action)
    ) {
      speech.push(action);
    } else {
      return first;
    }
  }

  const storedText = speech.map(({ text }) => text).join(' ');
  const authoredText = steps
    .flatMap(({ sentences }) => sentences.map(({ text }) => text))
    .join(' ');
  if (storedText !== authoredText) return first;

  const hold = hasHold ? countStepsBeforeHold(content, actions, speech) : steps.length;
  const firstHold = actions.find((a) => a.type === 'pause' || a.type === 'activity');
  const paired = followsAttempt(firstHold);
  for (let i = 0; i < hold; i++) {
    const cue = boardSpeechCue(steps[i]!.say);
    if (cue && !(cue === 'attempt' && paired && i + 1 === hold)) return steps[i]!.id;
  }
  // A terminal hold still needs proof before the Backend may complete this episode.
  return hasHold ? steps[Math.min(hold, steps.length - 1)]!.id : null;
}

function sentenceProgress(
  scene: Extract<AppScene, { type: 'whiteboard-episode' }>,
  sentenceContinuation: boolean,
) {
  const { actions, content } = scene;
  if (
    !actions?.length ||
    (!sentenceContinuation && !hasNativeParticipation([scene])) ||
    actions.some(({ type }) => type !== 'speech' && type !== 'activity' && type !== 'pause') ||
    'attemptBoundary' in scene
  )
    return undefined;
  const sentenceSpans = content.program.steps.map(({ id, sentences }) => ({
    stepId: id,
    sentenceIds: sentences.map(({ id }) => id),
  }));
  const ordered = content.program.steps.flatMap(({ sentences }) => sentences);
  if (
    sentenceSpans.some(({ sentenceIds }) => sentenceIds.length === 0) ||
    ordered.length > 4096 ||
    ordered.some(({ id }) => !boundedId(id))
  )
    return undefined;
  const speech = actions.filter((action) => action.type === 'speech');
  const timeMap = episodeSentenceTimeMap(content, speech.map(measuredSegments));
  if (!timeMap) return undefined;
  const byId = new Map(actions.map((action) => [action.id, action]));
  try {
    const { timeline } = buildWhiteboardEpisodeTimeline(content, timeMap, {
      actions,
    });
    const byBoundary = [0];
    for (const run of timeMap.runs) {
      byBoundary.push(byBoundary.at(-1)! + run.sentences.length);
    }

    const sentenceHolds: NativeSentenceHold[] = [];
    let hardStop = ordered.length;
    // Only a measured native stop directly after this step can satisfy
    // a spoken attempt. Unpaired attempts still withhold the unverified suffix.
    const paired = new Set<number>();
    for (const hold of timeline.participation ?? []) {
      if (followsAttempt(byId.get(hold.actionId))) paired.add(byBoundary[hold.runBoundary]!);
    }
    let offset = 0;
    for (const step of content.program.steps) {
      const cue = boardSpeechCue(step.say);
      const end = offset + step.sentences.length;
      if (cue && !(cue === 'attempt' && paired.has(end))) {
        hardStop = offset;
        break;
      }
      offset = end;
    }
    for (const hold of timeline.participation ?? []) {
      const boundary = byBoundary[hold.runBoundary]!;
      if (boundary > hardStop) break;
      const action = byId.get(hold.actionId);
      if (!action || !boundedId(action.id)) return undefined;
      const afterSentenceId = ordered[boundary - 1]?.id ?? null;
      if (action.type === 'pause') {
        const optional = optionalThinkingMs(action) > 0;
        sentenceHolds.push({
          actionId: action.id,
          afterSentenceId,
          kind: 'pause',
          // An optional countdown allows the same learner release on click or timeout.
          // A mandatory auto pause still uses the server-enforced minimum duration.
          resume: optional ? 'learner' : action.resume,
          ...(action.durationMs !== undefined && !optional
            ? { durationMs: action.durationMs }
            : {}),
        });
      } else if (
        action.type === 'activity' &&
        action.pattern === 'independent_application' &&
        action.evaluation !== 'ack' &&
        action.authority &&
        !action.conditional &&
        !action.practice &&
        !action.unvalidated &&
        releaseEventsFor('independent_attempt', null).includes('verified_attempt')
      ) {
        // The existing grader re-verifies the stored authority. An unrecorded or
        // ungradable result never satisfies this boundary.
        sentenceHolds.push({
          actionId: action.id,
          afterSentenceId,
          kind: 'activity',
          release: 'verified_attempt',
        });
      } else {
        hardStop = Math.min(boundary, ordered.length - 1);
        break;
      }
    }
    return {
      sentenceSpans,
      sentenceHolds,
      firstUnverifiedSentenceId: ordered[hardStop]?.id ?? null,
    };
  } catch {
    return undefined;
  }
}

/** Immutable authoring metadata. Per-session step and quiz release proof is Backend-owned. */
export function deriveNativeEpisodeProgressMetadata(
  scene: AppScene,
  pin: NativeEpisodeRevisionPin,
): NativeEpisodeProgressMetadata | null {
  const { stageRevision } = pin;
  if (
    !pin.stageId ||
    scene.stageId !== pin.stageId ||
    !Number.isSafeInteger(stageRevision) ||
    stageRevision < 0 ||
    pin.submittedStageRevision !== stageRevision ||
    scene.type !== 'whiteboard-episode' ||
    !isWhiteboardEpisodeContent(scene.content)
  )
    return null;

  const { program } = scene.content;
  const { episodeId } = program;
  if (scene.outlineId !== episodeId || !boundedId(episodeId)) {
    return null;
  }
  const stepIds = program.steps.map(({ id }) => id);
  if (
    stepIds.length < 1 ||
    stepIds.length > WHITEBOARD_BRIDGE_MAX_STEPS ||
    new Set(stepIds).size !== stepIds.length ||
    stepIds.some((id) => !boundedId(id))
  )
    return null;

  return {
    episodeId,
    stageRevision,
    programDigest: sha256Hex(canonicalJson(program)),
    stepIds,
    firstUnverifiedStepId: firstUnverifiedStep(scene),
    ...sentenceProgress(scene, pin.sentenceContinuation === true),
  };
}
