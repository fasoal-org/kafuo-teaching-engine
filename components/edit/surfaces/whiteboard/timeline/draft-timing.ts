import {
  sanitizeAudioProvenance,
  type SpeechAction,
  type WhiteboardEpisodeContent,
  type WhiteboardTimeMap,
} from '@openmaic/dsl';
import { episodeSentenceTimeMap } from '@/lib/server/speech/episode-alignment';
import {
  buildWhiteboardEpisodeWindows,
  WhiteboardTimelineBuildError,
} from '@/lib/server/teaching-package/whiteboard-episode/timeline-windows';
import { sha256 } from '@/lib/storage/client';
import type { WhiteboardEditScene } from '../whiteboard-edit-properties';

export interface WhiteboardDraftTiming {
  readonly source: WhiteboardEditScene;
  readonly timeMap: WhiteboardTimeMap;
}

const isSpeech = (
  action: NonNullable<WhiteboardEditScene['actions']>[number],
): action is SpeechAction => action.type === 'speech';

async function measuredSegments(action: SpeechAction) {
  const provenance = sanitizeAudioProvenance(action.audioProvenance);
  const segments = provenance?.episodeSegmentMap;
  if (
    !action.audioId?.trim() ||
    action.audioInvalidated ||
    !segments ||
    (provenance.measuredDurationMs !== undefined &&
      provenance.measuredDurationMs !== segments.durationMs)
  )
    return null;

  return provenance.originalDigest === (await sha256(new Blob([action.text]))) ? segments : null;
}

/** Bind the local proposal to the unchanged measured assets already attached to this scene. */
export async function readWhiteboardDraftTiming(
  source: WhiteboardEditScene,
): Promise<WhiteboardDraftTiming | null> {
  const speech = (source.actions ?? []).filter(isSpeech);
  const maps = await Promise.all(speech.map(measuredSegments));
  if (maps.some((map) => map === null)) return null;

  const timeMap = episodeSentenceTimeMap(source.content, maps);
  if (!timeMap) return null;

  const sentences = new Map(
    source.content.program.steps.flatMap(({ sentences }) =>
      sentences.map(({ id, text }) => [id, text] as const),
    ),
  );
  const normalize = (text: string) => text.replace(/\s+/gu, ' ').trim();
  const spokenTextMatches = timeMap.runs.every(({ sentences: timings }, index) => {
    const authored = timings.map(({ sentenceId }) => sentences.get(sentenceId)).join(' ');
    return normalize(authored) === normalize(speech[index]!.text);
  });
  return spokenTextMatches ? { source, timeMap } : null;
}

export function whiteboardDraftWindows(
  content: WhiteboardEpisodeContent,
  timing: WhiteboardDraftTiming,
) {
  try {
    return buildWhiteboardEpisodeWindows(content, timing.timeMap);
  } catch (error) {
    if (error instanceof WhiteboardTimelineBuildError) return null;
    throw error;
  }
}

export function measuredRunIndex(timing: WhiteboardDraftTiming, sentenceId: string): number {
  return timing.timeMap.runs.findIndex(({ sentences }) =>
    sentences.some((sentence) => sentence.sentenceId === sentenceId),
  );
}
