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
const MIN_WRITING_MS = 600;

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

// Preserve legacy spacing for unanchored narration. Shared cues use a single
// stroke sequence, even when only the sentence duration is available.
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
  // A lone write has no other stroke to displace. Never replace a partial
  // word map, estimate from an estimated sentence, or move a lone effect.
  const lone = assigned.length === 1 ? step.ops[assigned[0]!] : undefined;
  const loneFallback =
    !words?.length &&
    timing.source !== 'approximate' &&
    (lone?.op === 'write' || lone?.op === 'equation');
  const sharedFallback =
    !words?.length &&
    assigned.some((index, i) => {
      const a = step.ops[index]!.cue;
      const b = i > 0 ? step.ops[assigned[i - 1]!]!.cue : undefined;
      return a && b && a.text === b.text && a.occurrence === b.occurrence;
    });
  if (!words?.length && !loneFallback && !sharedFallback) return fallback;
  const text = step.sentences[sentenceIndex]!.text;
  const estimate = (offset: number) => startMs + ((endMs - startMs) * offset) / text.length;
  const starts = [...fallback];
  const groups: { at: number; first: number; last: number; sources: Map<number, string> }[] = [];
  const effect = (i: number) => {
    const kind = step.ops[assigned[i]!]!.op;
    return kind === 'spotlight' || kind === 'laser';
  };
  for (const [i, opIndex] of assigned.entries()) {
    const cue = step.ops[opIndex]!.cue;
    if (!cue) continue;
    const spans = whiteboardCueSpans(text, cue.text);
    if (!cue.occurrence && spans.length !== 1) continue;
    const span = spans[(cue.occurrence ?? 1) - 1];
    if (!span) continue;
    if (loneFallback) {
      // Leading punctuation is not spoken lead-in. Keep the original end
      // and leave enough room to write, without using a trailing pause.
      if (!/[\p{L}\p{N}]/u.test(text.slice(0, span.start)) || !/[\p{L}\p{N}]/u.test(cue.text))
        return fallback;
      return [Math.max(startMs, Math.min(estimate(span.start), endMs - MIN_WRITING_MS))];
    }
    const word = sharedFallback
      ? {
          source: 'estimated',
          startMs: estimate(span.start),
          endMs,
        }
      : words?.find((w) => {
          if (w.start === span.start && w.end <= span.end) return true;
          // Providers may include quotes or a colon in the timed token. Keep
          // the authored offsets and never absorb adjacent words or maths.
          return (
            w.start <= span.start &&
            w.end >= span.end &&
            /^[«“‘"'([]*$/u.test(text.slice(w.start, span.start)) &&
            /^[»”’"')\]:،؛؟,.!?]*$/u.test(text.slice(span.end, w.end))
          );
        });
    if (
      !word ||
      (!sharedFallback && word.source !== 'alignment' && word.source !== 'provider') ||
      word.endMs <= word.startMs
    )
      continue;
    // Preserve authored order. A backwards cue invalidates only its own match.
    const prev = groups.at(-1);
    if (word.startMs < (prev?.at ?? startMs) || word.startMs >= endMs) continue;
    if (prev && prev.at === word.startMs) {
      prev.last = i;
      prev.sources.set(i, word.source);
    } else {
      groups.push({ at: word.startMs, first: i, last: i, sources: new Map([[i, word.source]]) });
    }
  }
  const first = groups[0];
  if (!first) return fallback;
  if (first.at === startMs) first.first = 0;
  for (let i = 0; i < first.first; i++)
    starts[i] = startMs + ((first.at - startMs) * i) / first.first;
  for (const [g, group] of groups.entries()) {
    const next = groups[g + 1];
    const stop = next?.first ?? starts.length;
    const available = (next?.at ?? endMs) - group.at;
    // Effects share a pen stroke. Multiple strokes on the same spoken cue
    // have one pen, so serialize them without consuming a long speech pause.
    let offset = 0;
    let stroke = 0;
    const seen = new Set<string>();
    const offsets: number[] = [];
    for (let i = group.first; i <= group.last; i++) {
      const op = step.ops[assigned[i]!]!;
      if (!effect(i) || seen.has(op.op)) {
        offset += stroke;
        seen.clear();
        stroke =
          op.op === 'write'
            ? Math.max(160, Math.min(1500, op.text.length * 62))
            : op.op === 'line'
              ? 180
              : op.op === 'path'
                ? 320
                : 450;
      }
      if (effect(i)) {
        seen.add(op.op);
        stroke = Math.max(stroke, 320);
      }
      offsets.push(offset);
    }
    const scale = Math.min(1, available / (offset + stroke + 320 * (stop - group.last - 1)));
    for (const [j, value] of offsets.entries()) {
      const i = group.first + j;
      starts[i] = group.at + value * scale;
      const source = group.sources.get(i);
      if (source) report?.(i, value === 0 ? source : 'serialized');
    }
    const last = starts[group.last]!;
    for (let i = group.last + 1; i < stop; i++)
      starts[i] = last + ((group.at + available - last) * (i - group.last)) / (stop - group.last);
  }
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
      const starts = operationStarts(step, sentenceIndex, assigned, timing, (i, source) => {
        sources[i] = source;
      });
      assigned.forEach((opIndex, index) => {
        const op = step.ops[opIndex]!;
        const startMs = starts[index]!;
        let next = index + 1;
        while (next < assigned.length && starts[next] === startMs) next++;
        let endMs = starts[next] ?? speechEnd;
        if (sources[index] && (op.op === 'write' || op.op === 'equation')) {
          const label = op.op === 'write' ? op.text : op.latex.replace(/\\[a-z]+/gi, 'x');
          endMs = Math.min(
            endMs,
            startMs + Math.max(MIN_WRITING_MS, Array.from(label).length * 110),
          );
        }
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
        if (sources[index] === 'provider' || sources[index] === 'alignment')
          onsetSources?.set(entry, sources[index]!);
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
