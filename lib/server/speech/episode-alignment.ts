import {
  WHITEBOARD_TIME_MAP_FORMAT_VERSION,
  isWhiteboardSegmentMap,
  isWhiteboardTimeMap,
  type WhiteboardAudioRun,
  type WhiteboardEpisodeContent,
  type WhiteboardSentenceTiming,
  type WhiteboardTimeMap,
} from '@openmaic/dsl';
import { audioDurationSeconds } from './audio-concat';

/**
 * AU02 renders each provider segment from a single authored sentence. Consecutive
 * parts of one sentence give a measured clip window, which can include silence.
 * A segment shared by several sentences has no measured interior boundary.
 */
function sentenceRunFromSegments(segmentMap: unknown): WhiteboardAudioRun | null {
  if (!isWhiteboardSegmentMap(segmentMap)) return null;
  const sentences: WhiteboardSentenceTiming[] = [];
  for (const { sentenceIds, startMs, endMs } of segmentMap.segments) {
    if (sentenceIds.length !== 1) return null;
    const sentenceId = sentenceIds[0]!;
    const last = sentences.at(-1);
    if (last?.sentenceId === sentenceId) {
      last.endMs = endMs;
    } else {
      sentences.push({ sentenceId, startMs, endMs, source: 'segment' });
    }
  }
  return {
    durationMs: segmentMap.durationMs,
    segments: segmentMap.segments.map(({ startMs, endMs, sentenceIds }) => ({
      startMs,
      endMs,
      sentenceIds: [...sentenceIds],
    })),
    sentences,
  };
}

/**
 * Read-only probe for the audio returned by any routed or fallback provider.
 * Compare the recorded run duration with the joined MP3/WAV bytes. The clip
 * boundaries come from the measured provider parts. Container timing cannot
 * establish word identity or the acoustic onset within a clip.
 */
export function probeEpisodeAudioRun(input: {
  bytes: Uint8Array;
  format: string;
  segmentMap: unknown;
}): WhiteboardAudioRun | null {
  const run = sentenceRunFromSegments(input.segmentMap);
  if (!run) return null;
  const durationSeconds = audioDurationSeconds(input.bytes, input.format);
  // Container measurements can round differently from sums of their part durations.
  if (
    durationSeconds === null ||
    !Number.isFinite(durationSeconds) ||
    durationSeconds <= 0 ||
    Math.abs(durationSeconds * 1000 - run.durationMs) > 0.001
  ) {
    return null;
  }
  return run;
}

/** Assemble persisted AU02 maps in play order without combining separate hold-bounded runs. */
export function episodeSentenceTimeMap(
  content: WhiteboardEpisodeContent,
  segmentMaps: readonly unknown[],
): WhiteboardTimeMap | null {
  const runs: WhiteboardAudioRun[] = [];
  for (const map of segmentMaps) {
    const run = sentenceRunFromSegments(map);
    if (!run) return null;
    runs.push(run);
  }
  const timeMap: WhiteboardTimeMap = {
    formatVersion: WHITEBOARD_TIME_MAP_FORMAT_VERSION,
    episodeId: content.program.episodeId,
    runs,
  };
  return isWhiteboardTimeMap(timeMap, content) ? timeMap : null;
}
