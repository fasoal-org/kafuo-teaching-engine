import type { Action, WhiteboardEpisodeContent, WhiteboardTimeMap } from '@openmaic/dsl';
import { projectWhiteboardEpisodeParticipation } from './participation';
import {
  buildWhiteboardEpisodeWindows,
  type WhiteboardEpisodeTimelineBuild,
} from './timeline-windows';

export {
  WHITEBOARD_TIMELINE_BUILD_INVALID,
  WhiteboardTimelineBuildError,
  type UnresolvedWhiteboardWordCue,
  type WhiteboardEpisodeTimelineBuild,
} from './timeline-windows';

/** Build operation windows together with the server's authored participation placement. */
export function buildWhiteboardEpisodeTimeline(
  content: WhiteboardEpisodeContent,
  timeMap: WhiteboardTimeMap,
  options: { actions?: readonly Action[] } = {},
): WhiteboardEpisodeTimelineBuild {
  return buildWhiteboardEpisodeWindows(content, timeMap, (entries) =>
    options.actions?.some(({ type }) => type === 'pause' || type === 'activity')
      ? projectWhiteboardEpisodeParticipation(content, timeMap, options.actions, entries)
          .participation
      : undefined,
  );
}
