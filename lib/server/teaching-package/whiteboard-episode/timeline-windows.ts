import {
  WHITEBOARD_TIMELINE_FORMAT_VERSION,
  whiteboardTimeMapIssues,
  whiteboardCueSpans,
  whiteboardTimelineIssues,
  type WhiteboardEpisodeContent,
  type WhiteboardMarkOp,
  type WhiteboardOpTimelineEntry,
  type WhiteboardParticipationEntry,
  type WhiteboardProgramStep,
  type WhiteboardSentenceTiming,
  type WhiteboardTimeMap,
  type WhiteboardTimeline,
  type WhiteboardTimelineIssue,
} from '@openmaic/dsl';
import { LASER_MAX_MS } from '@/lib/choreography/effect-lifetime';
import { createFrameMoveTracker } from './frame-moves';
import { gestureIds } from './pen-members';

export const WHITEBOARD_TIMELINE_BUILD_INVALID = 'WHITEBOARD_TIMELINE_BUILD_INVALID';
const MIN_WRITING_MS = 600;
const GESTURE_LEAD_MS = 350;
const MIN_STROKE_MS = 180;
// A short emphasis must not stretch across a long spoken thought. The
// runtime uses the actual paths for easing, pen lift and the final dwell.
const markWindowMs = {
  circle: 1150,
  underline: 1050,
  double_underline: 1550,
  arrow: 1450,
  box: 1550,
  trace: 2400,
  cancel: 850,
  brace: 1400,
} as const;
/** A distribution draws one arc per destination, so its stroke time follows their number. */
const markWindow = (op: WhiteboardMarkOp) =>
  op.style === 'distribution'
    ? Math.min(3200, 500 + 700 * op.destinations.length)
    : markWindowMs[op.style];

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
function distributeStepOps(
  step: WhiteboardProgramStep,
  stepIndex: number,
  followers: Map<number, number[]>,
): number[][] {
  const positions = new Map(step.sentences.map((sentence, index) => [sentence.id, index]));
  const assigned: number[][] = step.sentences.map(() => []);
  const pending: number[] = [];
  let firstSentence = 0;

  const distributeBefore = (lastSentence: number) => {
    const count = pending.length;
    const sentenceCount = lastSentence - firstSentence + 1;
    for (let offset = 0; offset < count; offset += 1) {
      const sentenceIndex = firstSentence + Math.floor((offset * sentenceCount) / count);
      assigned[sentenceIndex]!.push(pending[offset]!);
    }
    pending.length = 0;
  };

  for (
    let opIndex = 0;
    opIndex < step.ops.length;
    opIndex += 1 + (followers.get(opIndex)?.length ?? 0)
  ) {
    const op = step.ops[opIndex]!;
    if (!op.cue) {
      pending.push(opIndex);
      continue;
    }
    const sentenceIndex = positions.get(op.cue.sentenceId)!;
    if (sentenceIndex < firstSentence) {
      throw new WhiteboardTimelineBuildError('timeline', [
        {
          path: `/program/steps/${stepIndex}/ops/${opIndex}/cue/sentenceId`,
          message: 'this cue names a sentence before the earlier authored cue',
        },
      ]);
    }
    distributeBefore(sentenceIndex);
    assigned[sentenceIndex]!.push(opIndex);
    firstSentence = sentenceIndex;
  }

  distributeBefore(step.sentences.length - 1);
  return assigned;
}

// Preserve legacy spacing for unanchored narration. Shared cues use a single
// stroke sequence, even when only the sentence duration is available.
function operationStarts(
  step: WhiteboardProgramStep,
  stepIndex: number,
  sentenceIndex: number,
  assigned: number[],
  timing: WhiteboardSentenceTiming,
  guided: boolean,
  extensions: ReadonlyMap<number, string>,
  report: (index: number, source: string) => void,
  gestureEnds: Map<number, number>,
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
  const hasGesture = assigned.some((i) => gestureIds(step.ops[i]!).length);
  const hasExtension = assigned.some((i) => extensions.has(i));
  if (!words?.length && !loneFallback && !sharedFallback && !hasGesture && !hasExtension)
    return fallback;
  const text = step.sentences[sentenceIndex]!.text;
  const estimate = (offset: number) => startMs + ((endMs - startMs) * offset) / text.length;
  const starts = [...fallback];
  const groups: { at: number; first: number; last: number; sources: Map<number, string> }[] = [];
  const effect = (i: number) => {
    const kind = step.ops[assigned[i]!]!.op;
    return kind === 'spotlight' || (kind === 'laser' && !guided);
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
    const word =
      sharedFallback || (!words?.length && (hasGesture || hasExtension))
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
      (!sharedFallback &&
        !((hasGesture || hasExtension) && !words?.length) &&
        word.source !== 'alignment' &&
        word.source !== 'provider') ||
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
    const fixedOffsets: number[] = [];
    let fixed = 0;
    const sharedGesture =
      guided &&
      group.last > group.first &&
      assigned.slice(group.first, group.last + 1).some((k) => gestureIds(step.ops[k]!).length);
    for (let i = group.first; i <= group.last; i++) {
      const op = step.ops[assigned[i]!]!;
      // A single phrase can include both writing and marking the result.
      // Protect the camera lead and the minimum pen time before sharing
      // the rest of that phrase. Never borrow time from the next cue.
      if (sharedGesture && i > group.first) {
        fixed += MIN_STROKE_MS;
        if (gestureIds(op).length) fixed += GESTURE_LEAD_MS;
      }
      fixedOffsets.push(fixed);
      if (!effect(i) || seen.has(op.op)) {
        offset += stroke;
        seen.clear();
        const added = extensions.get(assigned[i]!);
        stroke =
          guided && op.op === 'mark'
            ? markWindow(op)
            : added !== undefined
              ? writingDuration(added)
              : op.op === 'write'
                ? Math.max(160, Math.min(1500, op.text.length * 62))
                : op.op === 'line'
                  ? 180
                  : op.op === 'path'
                    ? 320
                    : 450;
        if (sharedGesture) stroke = Math.max(0, stroke - MIN_STROKE_MS);
      }
      if (effect(i)) {
        seen.add(op.op);
        stroke = Math.max(stroke, 320);
      }
      offsets.push(offset);
    }
    if (sharedGesture && available < fixed + MIN_STROKE_MS) {
      throw new WhiteboardTimelineBuildError('timeline', [
        {
          path: '/program/steps/' + stepIndex + '/ops/' + assigned[group.last] + '/cue',
          message: 'There is not enough time to share this cue without delaying the next stroke',
        },
      ]);
    }
    const flexible = sharedGesture ? available - fixed - MIN_STROKE_MS : available;
    const scale = Math.min(
      1,
      flexible / Math.max(1, offset + stroke + 320 * (stop - group.last - 1)),
    );
    for (const [j, value] of offsets.entries()) {
      const i = group.first + j;
      starts[i] = group.at + value * scale + fixedOffsets[j]!;
      const source = group.sources.get(i);
      if (source) report?.(i, value === 0 && fixedOffsets[j] === 0 ? source : 'serialized');
    }
    const last = starts[group.last]!;
    for (let i = group.last + 1; i < stop; i++)
      starts[i] = last + ((group.at + available - last) * (i - group.last)) / (stop - group.last);
  }
  // A grouped drawing can outlast the gap to a *different* spoken cue. Only
  // recover an otherwise impossible preflight. Serialize the painted members
  // of that one cue inside the figure + gesture window, never past another
  // operation, the original gesture end, a speech boundary or a hold.
  if (guided && hasGesture) {
    for (const [g, group] of groups.entries()) {
      const before = groups[g - 1];
      if (!before || group.first !== group.last || before.last + 1 !== group.first) continue;
      const op = step.ops[assigned[group.first]!]!;
      const targets = new Set(gestureIds(op));
      if (!targets.size || group.at - starts[before.last]! >= GESTURE_LEAD_MS + MIN_STROKE_MS)
        continue;
      const strokes = assigned.slice(before.first, group.first);
      if (
        before.sources.size !== strokes.length ||
        !strokes.every((index) => {
          const ink = step.ops[index]!;
          return 'id' in ink && ink.op !== 'mark' && targets.has(ink.id);
        })
      )
        continue;
      const next = assigned[group.first + 1];
      const nextLead =
        next !== undefined && gestureIds(step.ops[next]!).length ? GESTURE_LEAD_MS : 0;
      const stop = Math.min(
        (starts[group.first + 1] ?? endMs) - nextLead,
        group.at + (op.op === 'mark' ? markWindow(op) : LASER_MAX_MS),
      );
      let ready = before.at;
      const inkStarts = strokes.map((_, k) => {
        const start = Math.max(ready, starts[before.first + k]!);
        ready = Math.ceil(start + MIN_STROKE_MS);
        return start;
      });
      if (ready + GESTURE_LEAD_MS + MIN_STROKE_MS > stop) continue;
      starts.splice(before.first, strokes.length, ...inkStarts);
      starts[group.first] = ready + GESTURE_LEAD_MS;
      gestureEnds.set(group.first, stop);
      report(group.first, 'serialized');
    }
  }
  return starts;
}

// Gesture preflight happens on the same media clock as ink. The runtime
// measures only live targets 350 ms before the stroke. Shorten an adjacent
// reveal or trim a leading gesture after a hold. Never delay audio.
function reserveGestureWindows(
  content: WhiteboardEpisodeContent,
  entries: WhiteboardOpTimelineEntry[],
  afterHold: boolean,
  onsetSources?: WeakMap<WhiteboardOpTimelineEntry, string>,
) {
  const steps = new Map(content.program.steps.map((s) => [s.id, s]));
  const painted = new Map<string, WhiteboardOpTimelineEntry>();
  const leadMs = GESTURE_LEAD_MS;
  const minStrokeMs = MIN_STROKE_MS;
  let previousGesture: WhiteboardOpTimelineEntry | undefined;
  for (const entry of entries) {
    const op = steps.get(entry.stepId)!.ops[entry.opIndex]!;
    const ids = gestureIds(op);
    const conflict = (message: string): never => {
      throw new WhiteboardTimelineBuildError('timeline', [
        {
          path:
            '/program/steps/' +
            content.program.steps.indexOf(steps.get(entry.stepId)!) +
            '/ops/' +
            entry.opIndex +
            '/cue',
          message,
        },
      ]);
    };
    if (ids.length) {
      // On resume the board is visible, but the camera clock restarts at zero.
      // Reserve its lead inside the first gesture without moving the next cue,
      // changing the audio, or claiming a word-exact onset for the delayed pen.
      if (
        afterHold &&
        entry === entries[0] &&
        entry.startMs < leadMs &&
        Math.min(entry.endMs, entries[1]?.startMs ?? Infinity) >= leadMs + minStrokeMs
      ) {
        entry.startMs = leadMs;
        onsetSources?.delete(entry);
      }
      const prepareAt = entry.startMs - leadMs;
      if (prepareAt < 0 || entry.endMs - entry.startMs < minStrokeMs)
        conflict('There is not enough time to frame and draw the requested gesture at this cue');
      if (previousGesture && previousGesture.endMs > prepareAt) {
        if (prepareAt - previousGesture.startMs < minStrokeMs)
          conflict('Two gestures conflict on the narration clock');
        previousGesture.endMs = prepareAt;
      }
      for (const id of ids) {
        const ink = painted.get(id);
        if (!ink || ink.endMs <= prepareAt) continue;
        if (prepareAt - ink.startMs < minStrokeMs)
          conflict('The gesture target is not visible before the camera needs to frame it');
        for (const sibling of entries)
          if (
            sibling.stepId === ink.stepId &&
            sibling.startMs === ink.startMs &&
            sibling.endMs === ink.endMs &&
            sibling !== ink
          )
            sibling.endMs = prepareAt;
        ink.endMs = prepareAt;
      }
      previousGesture = entry;
    } else if ('id' in op) painted.set(op.id, entry);
    else if (op.op === 'transform') painted.set(op.target, entry);
    else if (op.op === 'erase') {
      if ('ids' in op) op.ids.forEach((id) => painted.delete(id));
      else if ('all' in op) painted.clear();
    }
  }
}

function writingDuration(latex: string) {
  return Math.max(MIN_WRITING_MS, Array.from(latex.replace(/\\[a-z]+/gi, 'x')).length * 110);
}

// Match the player's prefix rule. A continuation is timed from its own spoken
// cue, and only the appended terms consume writing time. The accumulated
// expression remains on the transform for seek, reconstruction and export.
function equationExtensions(step: WhiteboardProgramStep, live: Map<string, string>) {
  const added = new Map<number, string>();
  step.ops.forEach((op, index) => {
    if (op.op === 'equation') live.set(op.id, op.latex);
    else if (op.op === 'erase') {
      if ('ids' in op) op.ids.forEach((id) => live.delete(id));
      else live.clear();
    } else if (op.op === 'transform' && op.kind !== 'geometric') {
      const prior = live.get(op.target);
      if (op.latex === undefined) live.delete(op.target);
      else {
        if (
          prior &&
          op.kind === 'representation' &&
          op.latex.startsWith(prior) &&
          op.latex.length > prior.length
        )
          added.set(index, op.latex.slice(prior.length));
        live.set(op.target, op.latex);
      }
    }
  });
  return added;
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
  const runEntries = new Map<string, WhiteboardOpTimelineEntry[]>();
  const windowsByRun: WhiteboardOpTimelineEntry[][] = [];
  for (const run of timeMap.runs) {
    const windows: WhiteboardOpTimelineEntry[] = [];
    windowsByRun.push(windows);
    for (const sentence of run.sentences) {
      timings.set(sentence.sentenceId, sentence);
      runEntries.set(sentence.sentenceId, windows);
    }
  }

  const entries: WhiteboardOpTimelineEntry[] = [];
  const frameMoves = createFrameMoveTracker();
  const liveEquations = new Map<string, string>();
  for (const [stepIndex, step] of content.program.steps.entries()) {
    const extensions = content.program.guidedBoard
      ? equationExtensions(step, liveEquations)
      : new Map<number, string>();
    const followers = frameMoves(step);
    if (step.sentences.length === 0 || step.ops.length === 0) continue;

    const assignedBySentence = distributeStepOps(step, stepIndex, followers);
    for (const [sentenceIndex, assigned] of assignedBySentence.entries()) {
      const sentenceId = step.sentences[sentenceIndex]!.id;
      const timing = timings.get(sentenceId)!;
      const speechEnd = timing.speechEndMs ?? timing.endMs;
      const sources: string[] = [];
      const gestureEnds = new Map<number, number>();
      const starts = operationStarts(
        step,
        stepIndex,
        sentenceIndex,
        assigned,
        timing,
        content.program.guidedBoard === true,
        extensions,
        (i, source) => {
          sources[i] = source;
        },
        gestureEnds,
      );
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
        const added = extensions.get(opIndex);
        if (added !== undefined) endMs = Math.min(endMs, startMs + writingDuration(added));
        if (op.op === 'spotlight') endMs = speechEnd;
        if (op.op === 'mark') endMs = Math.min(endMs, startMs + markWindow(op));
        if (op.op === 'laser') endMs = Math.min(speechEnd, startMs + LASER_MAX_MS);
        endMs = Math.min(endMs, gestureEnds.get(index) ?? Infinity);
        const entry: WhiteboardOpTimelineEntry = {
          kind: 'op',
          stepId: step.id,
          opIndex,
          sentenceId,
          startMs,
          endMs,
        };
        const add = (item: WhiteboardOpTimelineEntry) => {
          entries.push(item);
          runEntries.get(sentenceId)!.push(item);
          if (sources[index] === 'provider' || sources[index] === 'alignment')
            onsetSources?.set(item, sources[index]!);
        };
        add(entry);
        for (const member of followers.get(opIndex) ?? []) add({ ...entry, opIndex: member });
      });
    }
  }

  // Each narration run starts at zero. Ink and gestures from an earlier
  // run have finished by the time playback resumes after a hold.
  if (content.program.steps.some((s) => s.ops.some((op) => gestureIds(op).length))) {
    for (const [index, windows] of windowsByRun.entries())
      reserveGestureWindows(content, windows, index > 0, onsetSources);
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
