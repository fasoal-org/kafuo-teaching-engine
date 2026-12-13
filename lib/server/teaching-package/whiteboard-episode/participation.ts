import {
  isWhiteboardSegmentMap,
  isWhiteboardTimeMap,
  type Action,
  type WhiteboardEpisodeContent,
  type WhiteboardOpTimelineEntry,
  type WhiteboardParticipationEntry,
  type WhiteboardTimeMap,
} from '@openmaic/dsl';
import {
  activityStructureProblems,
  conditionalPlacementProblems,
  pauseStructureProblems,
} from '@/lib/interaction/activity';
import { sha256Hex } from '@/lib/server/speech/delivery-instructions';
import { buildWhiteboardEpisodeWindows } from './timeline-windows';
import { resolveWhiteboardWidgetActivityInput } from './widget-activity-binding';

export const WHITEBOARD_PARTICIPATION_INVALID = 'WHITEBOARD_PARTICIPATION_INVALID';

export class WhiteboardParticipationError extends Error {
  readonly code = WHITEBOARD_PARTICIPATION_INVALID;

  constructor(
    readonly reason: string,
    readonly actionId?: string,
  ) {
    super(reason);
    this.name = 'WhiteboardParticipationError';
  }
}

/** Authorized host metadata. Audio identities are never part of the board bridge. */
export interface WhiteboardParticipationRun {
  actionId: string;
  audioId: string;
  /** The sum of earlier measured run durations, excluding wall-clock holds. */
  episodeOffsetMs: number;
  durationMs: number;
}

export interface WhiteboardEpisodeParticipation {
  participation: WhiteboardParticipationEntry[];
  runs: WhiteboardParticipationRun[];
}

/**
 * Bind participation to the ordered runs that AU02 already split, synthesized
 * and stored as one speech Action per run. A hold uses the end of the asset
 * (including its recorded trailing silence), not an estimated word boundary.
 * Adjacent holds keep Action order at the same run boundary.
 */
export function projectWhiteboardEpisodeParticipation(
  content: WhiteboardEpisodeContent,
  timeMap: WhiteboardTimeMap,
  actions: readonly Action[],
  entries?: readonly WhiteboardOpTimelineEntry[],
): WhiteboardEpisodeParticipation {
  if (!isWhiteboardTimeMap(timeMap, content)) {
    throw new WhiteboardParticipationError('The episode time map is invalid');
  }
  const expectedText = new Map(
    content.program.steps.flatMap(({ sentences }) => sentences.map(({ id, text }) => [id, text])),
  );
  const seen = new Set<string>();
  const runs: WhiteboardParticipationRun[] = [];
  const participation: WhiteboardParticipationEntry[] = [];
  let episodeOffsetMs = 0;
  let widgetWindows = entries;

  for (const [index, action] of actions.entries()) {
    if (typeof action.id !== 'string' || !action.id.trim() || seen.has(action.id)) {
      throw new WhiteboardParticipationError('Episode Actions require unique ids');
    }
    seen.add(action.id);

    if (action.type === 'speech') {
      const run = timeMap.runs[runs.length];
      const source = action.audioProvenance?.episodeSegmentMap;
      if (
        !run ||
        (runs.length > 0 && participation.at(-1)?.runBoundary !== runs.length) ||
        run.sentences.map(({ sentenceId }) => expectedText.get(sentenceId)!).join(' ') !==
          action.text ||
        !action.audioId?.trim() ||
        action.audioProvenance?.originalDigest !== sha256Hex(action.text) ||
        !isWhiteboardSegmentMap(source) ||
        source.durationMs !== run.durationMs ||
        source.segments.length !== run.segments.length ||
        source.segments.some((segment, segmentIndex) => {
          const measured = run.segments[segmentIndex]!;
          return (
            segment.startMs !== measured.startMs ||
            segment.endMs !== measured.endMs ||
            segment.sentenceIds.length !== measured.sentenceIds.length ||
            segment.sentenceIds.some(
              (id, sentenceIndex) => id !== measured.sentenceIds[sentenceIndex],
            )
          );
        })
      ) {
        throw new WhiteboardParticipationError(
          'A speech Action does not match its measured narration run',
          action.id,
        );
      }
      runs.push({
        actionId: action.id,
        audioId: action.audioId,
        episodeOffsetMs,
        durationMs: run.durationMs,
      });
      episodeOffsetMs += run.durationMs;
      if (!Number.isFinite(episodeOffsetMs)) {
        throw new WhiteboardParticipationError('Episode narration duration is invalid', action.id);
      }
      continue;
    }

    if (action.type !== 'pause' && action.type !== 'activity') continue;
    const issues =
      action.type === 'pause'
        ? pauseStructureProblems({ ...action })
        : [
            ...activityStructureProblems({ ...action }),
            ...conditionalPlacementProblems(actions, index),
          ];
    if (issues.length) {
      throw new WhiteboardParticipationError('The participation Action is invalid', action.id);
    }
    const entry: WhiteboardParticipationEntry = {
      kind: action.type,
      actionId: action.id,
      runBoundary: runs.length,
      atMs: runs.at(-1)?.durationMs ?? 0,
    };
    if (action.type === 'activity' && action.whiteboardWidgetInput !== undefined) {
      widgetWindows ??= buildWhiteboardEpisodeWindows(content, timeMap).timeline.entries;
      const input = resolveWhiteboardWidgetActivityInput(
        action,
        content,
        timeMap,
        widgetWindows,
        entry.runBoundary,
      );
      if (!input) {
        throw new WhiteboardParticipationError(
          'The activity does not bind an exact demand-shift widget before its hold',
          action.id,
        );
      }
      entry.widgetInput = input;
    }
    participation.push(entry);
  }

  if (runs.length !== timeMap.runs.length) {
    throw new WhiteboardParticipationError('A measured run has no speech Action');
  }
  return { participation, runs };
}
