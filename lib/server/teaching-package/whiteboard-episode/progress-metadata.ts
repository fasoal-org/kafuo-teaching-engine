import {
  isWhiteboardEpisodeContent,
  sanitizeAudioProvenance,
  type Action,
  type SpeechAction,
  type WhiteboardEpisodeContent,
} from '@openmaic/dsl';

import { sha256Hex } from '@/lib/server/speech/delivery-instructions';
import { episodeSentenceTimeMap } from '@/lib/server/speech/episode-alignment';
import { isStrongAttemptCue } from '@/lib/server/teaching-package/attempt-boundary';
import { canonicalJson } from '@/lib/server/teaching-package/package-review-input';
import type { AppScene } from '@/lib/types/stage';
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
}

export interface NativeEpisodeRevisionPin {
  readonly stageId: string;
  readonly stageRevision: number;
  readonly submittedStageRevision: number | null;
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
    const { timeline, unresolvedWordCues } = buildWhiteboardEpisodeTimeline(content, timeMap, {
      actions,
    });
    const hold = timeline.participation?.[0];
    if (!hold) return 0;

    const precedingSentences = new Set(
      timeMap.runs
        .slice(0, hold.runBoundary)
        .flatMap(({ sentences }) => sentences.map(({ sentenceId }) => sentenceId)),
    );
    const unresolvedSteps = new Set(unresolvedWordCues.map(({ stepId }) => stepId));
    const { steps } = content.program;
    const unverified = steps.findIndex(
      ({ id, sentences }) =>
        // Silent steps have no measured placement relative to the hold.
        !sentences.length ||
        sentences.some(({ id }) => !precedingSentences.has(id)) ||
        unresolvedSteps.has(id),
    );
    // A terminal hold still needs proof before the Backend may complete this episode.
    return unverified < 0 ? steps.length - 1 : unverified;
  } catch {
    return 0;
  }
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

  const cue = steps.findIndex(({ say }) => isStrongAttemptCue(say));
  // Wording across steps can signal a hold without identifying its exact step.
  const beforeCue =
    cue < 0
      ? authoredText
      : steps
          .slice(0, cue)
          .map(({ say }) => say)
          .join(' ');
  if (isStrongAttemptCue(beforeCue)) return first;
  const hold = hasHold ? countStepsBeforeHold(content, actions, speech) : steps.length;
  return steps[Math.min(cue < 0 ? steps.length : cue, hold)]?.id ?? null;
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
  };
}
