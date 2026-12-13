import type {
  WhiteboardBridgeEpisode,
  WhiteboardBridgeStep,
  WhiteboardBridgeTimeline,
} from './host-protocol';

export interface WhiteboardSentenceBoundary {
  episode: WhiteboardBridgeEpisode;
  stepIndex: number;
  sentenceIndex: number;
  /** Operations in the boundary step taught before the requested sentence. */
  prefixOpIndices: number[];
}

/** The slot order is the delivered order, with predecessors before the active episode. */
export function deliveredWhiteboardEpisodePrefix(
  episodes: readonly WhiteboardBridgeEpisode[],
  episodeId: string,
): WhiteboardBridgeEpisode[] | null {
  const index = episodes.findIndex((episode) => episode.episodeId === episodeId);
  return index < 0 ? null : episodes.slice(0, index + 1);
}

/** Uses the same sentence assignment for seek and forward playback. */
export function whiteboardOpSentenceId(
  step: WhiteboardBridgeStep,
  opIndex: number,
  timeline: WhiteboardBridgeTimeline | undefined,
): string | null {
  const cue = step.ops[opIndex]?.cue;
  if (cue) return cue.sentenceId;
  const entry = timeline?.entries.find(
    (item) => item.stepId === step.id && item.opIndex === opIndex,
  );
  return entry?.sentenceId ?? step.sentences[0]?.id ?? null;
}

/** Replays whole earlier steps and only the earlier sentences of the boundary step. */
export function locateWhiteboardSentenceBoundary(
  episodes: readonly WhiteboardBridgeEpisode[],
  episodeId: string,
  sentenceId: string | null,
): WhiteboardSentenceBoundary | null {
  const delivered = deliveredWhiteboardEpisodePrefix(episodes, episodeId);
  const episode = delivered?.at(-1);
  if (!delivered || !episode) return null;

  const offset = delivered
    .slice(0, -1)
    .reduce((count, prior) => count + prior.program.steps.length, 0);
  if (sentenceId === null)
    return { episode, stepIndex: offset, sentenceIndex: -1, prefixOpIndices: [] };

  for (const [index, step] of episode.program.steps.entries()) {
    const sentenceIndex = step.sentences.findIndex((sentence) => sentence.id === sentenceId);
    if (sentenceIndex < 0) continue;
    const priorSentences = new Set(step.sentences.slice(0, sentenceIndex).map(({ id }) => id));
    const prefixOpIndices: number[] = [];
    for (const opIndex of step.ops.keys()) {
      const sentence = whiteboardOpSentenceId(step, opIndex, episode.timeline);
      if (sentence !== null && priorSentences.has(sentence)) prefixOpIndices.push(opIndex);
    }
    return { episode, stepIndex: offset + index, sentenceIndex, prefixOpIndices };
  }
  return null;
}
