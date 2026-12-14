import { validatedWords } from './validated-words';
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
 * Provider-neutral offline probe for an emitted clip on any routed or fallback
 * voice. The tolerance allows rounding when duration sums cross container joins.
 */
export function matchesEpisodeAudioDuration(
  audio: { bytes: Uint8Array; format: string },
  expectedSeconds: number,
): boolean {
  const measuredSeconds = audioDurationSeconds(audio.bytes, audio.format);
  return (
    Number.isFinite(expectedSeconds) &&
    expectedSeconds > 0 &&
    measuredSeconds !== null &&
    Number.isFinite(measuredSeconds) &&
    measuredSeconds > 0 &&
    Math.abs(measuredSeconds - expectedSeconds) <= 1e-6
  );
}

/**
 * AU02 renders each provider segment from a single authored sentence. Consecutive
 * parts of one sentence give a measured clip window, which can include silence.
 * A segment shared by several sentences has no measured interior boundary.
 */
function sentenceRunFromSegments(segmentMap: unknown): WhiteboardAudioRun | null {
  if (!isWhiteboardSegmentMap(segmentMap)) return null;
  const sentences: WhiteboardSentenceTiming[] = [];
  for (const { sentenceIds, startMs, endMs, words, speechEndMs } of segmentMap.segments) {
    if (sentenceIds.length !== 1) return null;
    const sentenceId = sentenceIds[0]!;
    const last = sentences.at(-1);
    if (last?.sentenceId === sentenceId) {
      last.endMs = endMs;
      delete last.words;
      delete last.speechEndMs;
    } else {
      const aligned = validatedWords(words, speechEndMs ?? endMs, Infinity, startMs);
      sentences.push({
        sentenceId,
        startMs,
        endMs,
        source: 'segment',
        ...(speechEndMs !== undefined ? { speechEndMs } : {}),
        ...(aligned ? { words: aligned } : {}),
      });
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
  return matchesEpisodeAudioDuration(input, run.durationMs / 1000) ? run : null;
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
