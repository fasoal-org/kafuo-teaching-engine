import {
  WHITEBOARD_TIMELINE_FORMAT_VERSION,
  whiteboardCueSpans,
  whiteboardTimeMapIssues,
  whiteboardTimelineIssues,
  type WhiteboardCue,
  type WhiteboardEpisodeContent,
  type WhiteboardOpTimelineEntry,
  type WhiteboardParticipationEntry,
  type WhiteboardProgramSentence,
  type WhiteboardProgramStep,
  type WhiteboardSentenceTiming,
  type WhiteboardTimeMap,
  type WhiteboardTimeline,
  type WhiteboardTimelineIssue,
  type WhiteboardTimingSource,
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

type Window = Pick<WhiteboardOpTimelineEntry, 'startMs' | 'endMs'>;
type OpLocation = Pick<WhiteboardOpTimelineEntry, 'stepId' | 'opIndex' | 'sentenceId'>;

export interface UnresolvedWhiteboardWordCue extends OpLocation {
  /** This op was distributed within the sentence window. */
  reason: 'word_timing_unavailable';
  sentenceTimingSource: WhiteboardTimingSource;
}

export interface WhiteboardEpisodeTimelineBuild {
  timeline: WhiteboardTimeline;
  /** Diagnostics for callers. The persisted C2 timeline carries only op windows. */
  unresolvedWordCues: UnresolvedWhiteboardWordCue[];
}

/**
 * Resolve word onset and end from the measured UTF-16 ranges of this exact
 * occurrence. A phrase may span multiple word timings. All the non-whitespace
 * text in the matched range must be covered, including an attached clitic.
 */
function measuredCueWindow(
  cue: WhiteboardCue,
  sentence: WhiteboardProgramSentence,
  timing: WhiteboardSentenceTiming,
): Window | undefined {
  if (!timing.words?.length) return undefined;
  const span = whiteboardCueSpans(sentence.text, cue.text)[(cue.occurrence ?? 1) - 1];
  if (!span) return undefined;

  let coveredUntil = span.start;
  let onset: number | undefined;
  for (const word of timing.words) {
    if (word.end <= span.start) continue;
    if (word.start >= span.end) break;
    if (
      (word.source !== 'provider' && word.source !== 'alignment') ||
      word.endMs <= word.startMs ||
      word.start < coveredUntil ||
      word.end > span.end ||
      (onset === undefined && word.start !== span.start) ||
      sentence.text.slice(coveredUntil, word.start).trim() !== ''
    ) {
      return undefined;
    }
    onset ??= word.startMs;
    coveredUntil = word.end;
    if (coveredUntil === span.end) return { startMs: onset, endMs: word.endMs };
  }
  return undefined;
}

interface PendingOp {
  opIndex: number;
  measured?: Window;
}

/** Assign ops to the sentences of their own step, constrained by the authored cues. */
function distributeStepOps(
  step: WhiteboardProgramStep,
  stepIndex: number,
  timings: ReadonlyMap<string, WhiteboardSentenceTiming>,
): PendingOp[][] {
  const positions = new Map(step.sentences.map((sentence, index) => [sentence.id, index]));
  const assigned: PendingOp[][] = step.sentences.map(() => []);
  let nextOpIndex = 0;
  let firstSentence = 0;

  const distributeBefore = (opIndex: number, lastSentence: number) => {
    const count = opIndex - nextOpIndex;
    const sentenceCount = lastSentence - firstSentence + 1;
    for (let offset = 0; offset < count; offset += 1) {
      const sentenceIndex = firstSentence + Math.floor((offset * sentenceCount) / count);
      assigned[sentenceIndex]!.push({ opIndex: nextOpIndex + offset });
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
    const sentence = step.sentences[sentenceIndex]!;
    const measured = measuredCueWindow(op.cue, sentence, timings.get(sentence.id)!);
    assigned[sentenceIndex]!.push({ opIndex, measured });
    firstSentence = sentenceIndex;
    nextOpIndex = opIndex + 1;
  }

  distributeBefore(step.ops.length, step.sentences.length - 1);
  return assigned;
}

/** Place unanchored ops in the available parts of this run-relative sentence window. */
function placeSentenceOps(
  timing: WhiteboardSentenceTiming,
  assigned: readonly PendingOp[],
): Window[] {
  const windows: Window[] = [];
  let next = 0;
  let from = timing.startMs;

  const placeBefore = (index: number, to: number) => {
    const count = index - next;
    for (let offset = 0; offset < count; offset += 1) {
      if (from > to) {
        // Exact cue windows can overlap. Keep intervening ops in that shared
        // range so neither measured anchor needs to move.
        windows.push({ startMs: to, endMs: from });
      } else {
        const duration = to - from;
        windows.push({
          startMs: Math.min(to, from + duration * (offset / count)),
          endMs: offset + 1 === count ? to : Math.min(to, from + duration * ((offset + 1) / count)),
        });
      }
    }
  };

  for (const [index, { measured }] of assigned.entries()) {
    if (!measured) continue;
    placeBefore(index, measured.startMs);
    windows.push(measured);
    next = index + 1;
    from = measured.endMs;
  }
  placeBefore(assigned.length, timing.endMs);
  return windows;
}

/**
 * Build C2 op timings on the supplied run clocks. An unverified word cue
 * takes its share of the authored sentence's window and surfaces separately.
 * Silent steps have no C2 sentence to anchor to, so they keep the upstream
 * durations. Throws on invalid input or conflicting exact cue order.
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
  const unresolvedWordCues: UnresolvedWhiteboardWordCue[] = [];
  for (const [stepIndex, step] of content.program.steps.entries()) {
    if (step.sentences.length === 0 || step.ops.length === 0) continue;

    const assignedBySentence = distributeStepOps(step, stepIndex, timings);
    for (const [sentenceIndex, assigned] of assignedBySentence.entries()) {
      const sentenceId = step.sentences[sentenceIndex]!.id;
      const timing = timings.get(sentenceId)!;
      const windows = placeSentenceOps(timing, assigned);
      assigned.forEach(({ opIndex, measured }, index) => {
        const location = { stepId: step.id, opIndex, sentenceId };
        const op = step.ops[opIndex]!;
        const window = windows[index]!;
        if (op.op === 'spotlight' || op.op === 'laser') {
          // Precise effects wait for a measured anchor. Retain the zero-length entry so
          // op indices stay stable and other ink can still use sentence-level timing.
          const endMs = !measured
            ? window.startMs
            : op.op === 'laser'
              ? Math.min(timing.endMs, window.startMs + LASER_MAX_MS)
              : timing.endMs;
          entries.push({ kind: 'op', ...location, startMs: window.startMs, endMs });
        } else {
          entries.push({ kind: 'op', ...location, ...window });
        }
        if (op.cue && !measured) {
          unresolvedWordCues.push({
            ...location,
            reason: 'word_timing_unavailable',
            sentenceTimingSource: timing.source,
          });
        }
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
  return { timeline, unresolvedWordCues };
}
