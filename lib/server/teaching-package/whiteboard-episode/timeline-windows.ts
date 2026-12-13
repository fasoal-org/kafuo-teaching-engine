import {
  WHITEBOARD_TIMELINE_FORMAT_VERSION,
  whiteboardTimeMapIssues,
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

/**
 * Use measured sentence windows and preserve authored operation order. Authored
 * cue text identifies the reference; the sentence ID gives its time window.
 * Silent steps keep the upstream durations.
 */
export function buildWhiteboardEpisodeWindows(
  content: WhiteboardEpisodeContent,
  timeMap: WhiteboardTimeMap,
  resolveParticipation?: (
    entries: readonly WhiteboardOpTimelineEntry[],
  ) => WhiteboardParticipationEntry[] | undefined,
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
      const duration = timing.endMs - timing.startMs;
      assigned.forEach((opIndex, index) => {
        const op = step.ops[opIndex]!;
        const startMs = Math.min(
          timing.endMs,
          timing.startMs + duration * (index / assigned.length),
        );
        const nextBoundary =
          index + 1 === assigned.length
            ? timing.endMs
            : Math.min(timing.endMs, timing.startMs + duration * ((index + 1) / assigned.length));
        let endMs = nextBoundary;
        if (op.op === 'spotlight') endMs = timing.endMs;
        if (op.op === 'laser') endMs = Math.min(timing.endMs, startMs + LASER_MAX_MS);
        entries.push({ kind: 'op', stepId: step.id, opIndex, sentenceId, startMs, endMs });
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
