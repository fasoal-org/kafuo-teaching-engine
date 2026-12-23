import type { WhiteboardProgram, WhiteboardTimeMap } from '@openmaic/dsl';
import {
  sectionStarts,
  type WhiteboardReplayMaterial,
} from '@/lib/playback/whiteboard-step-replay';
import { whiteboardSections, type WhiteboardSection } from '@/lib/whiteboard/whiteboard-sections';

/** One part of a board lesson on the lesson's own clock. */
export interface BoardPart extends WhiteboardSection {
  readonly startMs: number;
  readonly endMs: number;
  /** False when the lesson has not reached this part yet: it cannot be opened. */
  readonly open: boolean;
}

const ended = (
  starts: readonly { section: WhiteboardSection; startMs: number }[],
  totalMs: number,
  openMs: number,
): BoardPart[] =>
  starts.map(({ section, startMs }, index) => ({
    ...section,
    startMs,
    endMs: starts[index + 1]?.startMs ?? totalMs,
    open: startMs < openMs,
  }));

/** The parts a learner was given. Nothing after the released material is named or timed. */
export function releasedParts(
  program: Pick<WhiteboardProgram, 'steps'>,
  material: WhiteboardReplayMaterial,
): BoardPart[] {
  const total = material.clips.at(-1)?.endMs ?? 0;
  return ended(sectionStarts(program, material), total, total);
}

/** Every part, for a reviewer who may read the whole lesson. Only reached parts open. */
export function reviewerParts(
  program: Pick<WhiteboardProgram, 'steps'>,
  timeMap: WhiteboardTimeMap,
  holds: readonly { readonly runBoundary: number }[],
  reachedRuns: number,
): { parts: BoardPart[]; totalMs: number } {
  const starts = new Map<string, number>();
  const stepOf = new Map(
    program.steps.flatMap(({ id, sentences }) => sentences.map((sentence) => [sentence.id, id])),
  );
  let totalMs = 0;
  let openMs = 0;
  for (const [index, run] of timeMap.runs.entries()) {
    for (const { sentenceId, startMs } of run.sentences) {
      const step = stepOf.get(sentenceId);
      if (step !== undefined && !starts.has(step)) starts.set(step, totalMs + startMs);
    }
    totalMs += run.durationMs;
    if (index < reachedRuns) openMs = totalMs;
  }
  const heldAfter = new Set(
    holds.flatMap(({ runBoundary }) => {
      const last = timeMap.runs[runBoundary - 1]?.sentences.at(-1);
      return last ? [last.sentenceId] : [];
    }),
  );
  const sections = whiteboardSections(program.steps, heldAfter).flatMap((section) => {
    const startMs = starts.get(section.stepId);
    return startMs === undefined ? [] : [{ section, startMs }];
  });
  return { parts: ended(sections, totalMs, openMs), totalMs };
}

/** The title of the step whose words are heard at one moment. */
export function stepTitleAt(
  program: Pick<WhiteboardProgram, 'steps'>,
  material: WhiteboardReplayMaterial,
  ms: number,
): string | undefined {
  const spoken = material.clips
    .flatMap(({ windows }) => windows)
    .findLast(({ startMs }) => startMs <= ms)?.sentenceId;
  return program.steps.find(({ sentences }) => sentences.some(({ id }) => id === spoken))?.title;
}
