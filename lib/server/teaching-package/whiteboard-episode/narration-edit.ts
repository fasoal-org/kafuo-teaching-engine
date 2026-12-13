import {
  isWhiteboardEpisodeContent,
  whiteboardCueSpans,
  type SpeechAction,
  type WhiteboardCue,
} from '@openmaic/dsl';
import { findDeliveryCueLeaks } from '@/lib/server/speech/delivery-cue-leak';
import { episodeSentenceTimeMap } from '@/lib/server/speech/episode-alignment';
import {
  sacredSpeechCutRefusal,
  shownQuotesIn,
  shownSceneTexts,
  type SacredQuote,
} from '@/lib/server/teaching-package/sacred-text';
import type { LegacySpeechAction } from '@/lib/types/action';
import type { Scene } from '@/lib/types/stage';
import {
  projectWhiteboardEpisodeParticipation,
  WhiteboardParticipationError,
} from './participation';

interface WhiteboardSentenceEdit {
  readonly stepId: string;
  readonly sentenceId: string;
  readonly previousText: string;
  readonly cueReplacement?: { from: string; to: string };
  readonly text: string;
}

type WhiteboardNarrationEditResult =
  | { readonly kind: 'unchanged'; readonly scene: Scene }
  | {
      readonly kind: 'edited';
      readonly scene: Scene;
      readonly sentenceId: string;
      /** Audio and all derived timing for this run need current bytes before playback. */
      readonly invalidatedRunActionId: string;
    };

type EditRefusal =
  | 'invalid_episode'
  | 'unverified_saved_run'
  | 'stale_sentence'
  | 'cue_changed'
  | 'delivery_cue_leak'
  | 'protected_source';

export class WhiteboardNarrationEditError extends Error {
  constructor(
    readonly code: EditRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'WhiteboardNarrationEditError';
  }
}

function unverifiedRun(): never {
  throw new WhiteboardNarrationEditError(
    'unverified_saved_run',
    'This sentence is not bound to a current measured episode audio run.',
  );
}

function commonSentenceEdges(previous: string, next: string) {
  const length = Math.min(previous.length, next.length);
  let prefix = 0;
  while (prefix < length && previous[prefix] === next[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < length - prefix &&
    previous[previous.length - suffix - 1] === next[next.length - suffix - 1]
  ) {
    suffix += 1;
  }
  return { prefix, suffix };
}

function keepsCue(cue: WhiteboardCue, previous: string, next: string): boolean {
  const before = whiteboardCueSpans(previous, cue.text);
  const after = whiteboardCueSpans(next, cue.text);
  const index = (cue.occurrence ?? 1) - 1;
  const old = before[index];
  const current = after[index];
  if (!old || !current || before.length !== after.length) return false;
  if (before.length === 1) return true;

  // In a repeated anchor, keep the same occurrence on an unchanged side of the edit.
  const { prefix, suffix } = commonSentenceEdges(previous, next);
  const shift = next.length - previous.length;
  return (
    (old.end <= prefix && old.start === current.start && old.end === current.end) ||
    (old.start >= previous.length - suffix &&
      old.start + shift === current.start &&
      old.end + shift === current.end)
  );
}

/**
 * Make an exact sentence edit from a saved, measured episode without mutating it.
 * A future authoring caller supplies any approved source quotes recovered from the Stage.
 */
export function rewriteSavedWhiteboardSentence(
  scene: Scene,
  edit: WhiteboardSentenceEdit,
  sourceQuotes: readonly SacredQuote[] = [],
): WhiteboardNarrationEditResult {
  if (scene.type !== 'whiteboard-episode' || !isWhiteboardEpisodeContent(scene.content)) {
    throw new WhiteboardNarrationEditError(
      'invalid_episode',
      'A valid whiteboard episode is required.',
    );
  }
  const { content } = scene;
  const { program } = content;
  const step = program.steps.find(({ id }) => id === edit.stepId);
  const sentence = step?.sentences.find(({ id }) => id === edit.sentenceId);
  if (!step || !sentence || sentence.text !== edit.previousText) {
    throw new WhiteboardNarrationEditError(
      'stale_sentence',
      'The selected sentence changed. Select the current sentence again.',
    );
  }

  const actions = scene.actions ?? [];
  const speech = actions.filter((action): action is SpeechAction => action.type === 'speech');
  if (
    speech.some((action) => {
      const provenance = action.audioProvenance;
      return (
        action.audioInvalidated ||
        !provenance?.episodeSegmentMap ||
        provenance.measuredDurationMs !== provenance.episodeSegmentMap.durationMs
      );
    })
  )
    unverifiedRun();
  const savedMap = episodeSentenceTimeMap(
    content,
    speech.map(({ audioProvenance }) => audioProvenance?.episodeSegmentMap),
  );
  if (!savedMap) unverifiedRun();
  const runIndex = savedMap.runs.findIndex(({ sentences }) =>
    sentences.some(({ sentenceId }) => sentenceId === edit.sentenceId),
  );
  const run = savedMap.runs[runIndex];
  const speechAction = speech[runIndex];
  if (!run || !speechAction) unverifiedRun();
  try {
    projectWhiteboardEpisodeParticipation(content, savedMap, actions);
  } catch (error) {
    if (error instanceof WhiteboardParticipationError) unverifiedRun();
    throw error;
  }
  if (edit.text === sentence.text) return { kind: 'unchanged', scene };

  const sentences = step.sentences.map((saved) =>
    saved === sentence ? { ...saved, text: edit.text } : saved,
  );
  const replacement = edit.cueReplacement;
  const ops = step.ops.map((op) => {
    const cue = op.cue;
    if (!replacement || cue?.sentenceId !== sentence.id || cue.text !== replacement.from) return op;
    if (
      whiteboardCueSpans(sentence.text, cue.text).length !== 1 ||
      whiteboardCueSpans(edit.text, replacement.to).length !== 1
    ) {
      throw new WhiteboardNarrationEditError('cue_changed', 'The replacement cue must be unique.');
    }
    return { ...op, cue: { ...cue, text: replacement.to } };
  });
  const nextStep = { ...step, ops, say: sentences.map(({ text }) => text).join(' '), sentences };
  const nextContent = {
    ...content,
    program: {
      ...program,
      steps: program.steps.map((saved) => (saved === step ? nextStep : saved)),
    },
  };
  if (
    step.ops.some(
      ({ cue }, index) =>
        ops[index] === step.ops[index] &&
        cue?.sentenceId === sentence.id &&
        !keepsCue(cue, sentence.text, edit.text),
    )
  ) {
    throw new WhiteboardNarrationEditError(
      'cue_changed',
      'The edit would remove or move an authored word cue. Keep the intended occurrence in the sentence.',
    );
  }
  if (!isWhiteboardEpisodeContent(nextContent)) {
    throw new WhiteboardNarrationEditError(
      'invalid_episode',
      'The edited sentence does not form a valid whiteboard episode.',
    );
  }
  if (findDeliveryCueLeaks(nextContent.program.steps.map(({ say }) => say).join(' ')).length) {
    throw new WhiteboardNarrationEditError(
      'delivery_cue_leak',
      'Remove delivery directions from the whiteboard narration.',
    );
  }

  const originalText = new Map(
    program.steps.flatMap(({ sentences: saved }) => saved.map(({ id, text }) => [id, text])),
  );
  const runText = run.sentences
    .map(({ sentenceId }) =>
      sentenceId === sentence.id ? edit.text : originalText.get(sentenceId)!,
    )
    .join(' ');
  const refusal = sacredSpeechCutRefusal(scene, [
    ...sourceQuotes,
    ...shownQuotesIn(shownSceneTexts([scene])),
  ]);
  const precedingSpeech = speech[runIndex - 1]?.text ?? null;
  if (refusal(speechAction.text, precedingSpeech) || refusal(runText, precedingSpeech)) {
    throw new WhiteboardNarrationEditError(
      'protected_source',
      'This narration edit would change or speak protected source material.',
    );
  }

  const {
    audioId: _id,
    audioUrl: _url,
    audioProvenance: _provenance,
    ...retainedAction
  } = speechAction as LegacySpeechAction;
  const invalidated = { ...retainedAction, text: runText, audioInvalidated: true };
  return {
    kind: 'edited',
    scene: {
      ...scene,
      content: nextContent,
      actions: actions.map((action) => (action === speechAction ? invalidated : action)),
    },
    sentenceId: sentence.id,
    invalidatedRunActionId: speechAction.id,
  };
}
