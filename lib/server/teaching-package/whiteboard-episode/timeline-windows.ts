import {
  WHITEBOARD_TIMELINE_FORMAT_VERSION,
  whiteboardTimeMapIssues,
  whiteboardCueSpans,
  whiteboardTimelineIssues,
  type WhiteboardEpisodeContent,
  type WhiteboardOpTimelineEntry,
  type WhiteboardParticipationEntry,
  type WhiteboardProgramStep,
  type WhiteboardSentenceTiming,
  type WhiteboardTimeMap,
  type WhiteboardTimeline,
  type WhiteboardTimelineIssue,
} from '@openmaic/dsl';
import { LASER_MAX_MS } from '@/lib/choreography/effect-lifetime';

export const WHITEBOARD_TIMELINE_BUILD_INVALID = 'WHITEBOARD_TIMELINE_BUILD_INVALID';

export class WhiteboardTimelineBuildError extends Error {
  readonly code = WHITEBOARD_TIMELINE_BUILD_INVALID;

  constructor(
    readonly stage: 'time-map' | 'timeline',
    readonly issues: readonly WhiteboardTimelineIssue[],
  ) {
    super(
      `${WHITEBOARD_TIMELINE_BUILD_INVALID}: ${stage}: ${issues[0]?.message ?? 'invalid timing'}`,
    );
    this.name = 'WhiteboardTimelineBuildError';
  }
}

export interface WhiteboardEpisodeTimelineBuild {
  timeline: WhiteboardTimeline;
}

/** Assign ops to the sentences of their own step, constrained by the authored cues. */
function distributeStepOps(step: WhiteboardProgramStep, stepIndex: number): number[][] {
  const positions = new Map(step.sentences.map((sentence, index) => [sentence.id, index]));
  const assigned: number[][] = step.sentences.map(() => []);
  let nextOpIndex = 0;
  let firstSentence = 0;

  const distributeBefore = (opIndex: number, lastSentence: number) => {
    const count = opIndex - nextOpIndex;
    const sentenceCount = lastSentence - firstSentence + 1;
    for (let offset = 0; offset < count; offset += 1) {
      const sentenceIndex = firstSentence + Math.floor((offset * sentenceCount) / count);
      assigned[sentenceIndex]!.push(nextOpIndex + offset);
    }
  };

  for (const [opIndex, op] of step.ops.entries()) {
    if (!op.cue) continue;
    const sentenceIndex = positions.get(op.cue.sentenceId)!;
    if (sentenceIndex < firstSentence) {
      throw new WhiteboardTimelineBuildError('timeline', [
        {
          path: `/program/steps/${stepIndex}/ops/${opIndex}/cue/sentenceId`,
          message: 'this cue names a sentence before the earlier authored cue',
        },
      ]);
    }
    distributeBefore(opIndex, sentenceIndex);
    assigned[sentenceIndex]!.push(opIndex);
    firstSentence = sentenceIndex;
    nextOpIndex = opIndex + 1;
  }

  distributeBefore(step.ops.length, step.sentences.length - 1);
  return assigned;
}

// Preserve the old distribution exactly unless the authored cue has a
// trustworthy onset. Interpolate only the gaps between ordered anchors.
function operationStarts(
  step: WhiteboardProgramStep,
  sentenceIndex: number,
  assigned: number[],
  timing: WhiteboardSentenceTiming,
  report?: (index: number, source: string) => void,
) {
  const { startMs, words } = timing;
  const endMs = timing.speechEndMs ?? timing.endMs;
  const fallback = assigned.map((_, i) => startMs + (endMs - startMs) * (i / assigned.length));
  if (!words?.length) return fallback;
  const text = step.sentences[sentenceIndex]!.text;
  const starts = [...fallback];
  const anchors: [number, string][] = [];
  let previous = 0;
  let time = startMs;
  for (const [i, opIndex] of assigned.entries()) {
    const cue = step.ops[opIndex]!.cue;
    if (!cue) continue;
    const spans = whiteboardCueSpans(text, cue.text);
    if (!cue.occurrence && spans.length !== 1) continue;
    const span = spans[(cue.occurrence ?? 1) - 1];
    const word = span && words.find((w) => w.start === span.start && w.end <= span.end);
    if (
      !word ||
      (word.source !== 'alignment' && word.source !== 'provider') ||
      word.endMs <= word.startMs
    )
      continue;
    // Conflicting evidence must never reorder ink or collapse an earlier draw.
    if (word.startMs < time || (i > previous && word.startMs === time)) return fallback;
    for (let j = previous; j < i; j++)
      starts[j] = time + (word.startMs - time) * ((j - previous) / (i - previous));
    if (report) anchors.push([i, word.source]);
    starts[i] = word.startMs;
    previous = i;
    time = word.startMs;
  }
  if (time === startMs) return fallback;
  for (let i = previous + 1; i < starts.length; i++)
    starts[i] = time + (endMs - time) * ((i - previous) / (starts.length - previous));
  // Discard all tentative matches if the scheduler took a fallback above.
  for (const [i, source] of anchors) report?.(i, source);
  return starts;
}

export function buildWhiteboardEpisodeWindows(
  content: WhiteboardEpisodeContent,
  timeMap: WhiteboardTimeMap,
  resolveParticipation?: (
    entries: readonly WhiteboardOpTimelineEntry[],
  ) => WhiteboardParticipationEntry[] | undefined,
  onsetSources?: WeakMap<WhiteboardOpTimelineEntry, string>,
): WhiteboardEpisodeTimelineBuild {
  const inputIssues = whiteboardTimeMapIssues(timeMap, content);
  if (inputIssues.length) throw new WhiteboardTimelineBuildError('time-map', inputIssues);

  const timings = new Map<string, WhiteboardSentenceTiming>();
  for (const run of timeMap.runs) {
    for (const sentence of run.sentences) timings.set(sentence.sentenceId, sentence);
  }

  const entries: WhiteboardOpTimelineEntry[] = [];
  for (const [stepIndex, step] of content.program.steps.entries()) {
    if (step.sentences.length === 0 || step.ops.length === 0) continue;

    const assignedBySentence = distributeStepOps(step, stepIndex);
    for (const [sentenceIndex, assigned] of assignedBySentence.entries()) {
      const sentenceId = step.sentences[sentenceIndex]!.id;
      const timing = timings.get(sentenceId)!;
      const speechEnd = timing.speechEndMs ?? timing.endMs;
      const sources: string[] = [];
      const starts = operationStarts(
        step,
        sentenceIndex,
        assigned,
        timing,
        onsetSources
          ? (i, source) => {
              sources[i] = source;
            }
          : undefined,
      );
      assigned.forEach((opIndex, index) => {
        const op = step.ops[opIndex]!;
        const startMs = starts[index]!;
        let endMs = starts[index + 1] ?? speechEnd;
        if (op.op === 'spotlight') endMs = speechEnd;
        if (op.op === 'laser') endMs = Math.min(speechEnd, startMs + LASER_MAX_MS);
        const entry: WhiteboardOpTimelineEntry = {
          kind: 'op',
          stepId: step.id,
          opIndex,
          sentenceId,
          startMs,
          endMs,
        };
        entries.push(entry);
        if (sources[index]) onsetSources?.set(entry, sources[index]!);
      });
    }
  }

  const timeline: WhiteboardTimeline = {
    formatVersion: WHITEBOARD_TIMELINE_FORMAT_VERSION,
    episodeId: content.program.episodeId,
    entries,
  };
  const participation = resolveParticipation?.(entries);
  if (participation) timeline.participation = participation;
  const timelineIssues = whiteboardTimelineIssues(timeline, content, timeMap);
  if (timelineIssues.length) throw new WhiteboardTimelineBuildError('timeline', timelineIssues);
  return { timeline };
}
