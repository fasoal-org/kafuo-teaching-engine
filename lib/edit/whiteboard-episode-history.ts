import type { WhiteboardEpisodeContent } from '@openmaic/dsl';

/** Store exact content snapshots so undo does not normalize the original program. */
export interface WhiteboardEpisodeHistory {
  readonly past: readonly WhiteboardEpisodeContent[];
  readonly present: WhiteboardEpisodeContent;
  readonly future: readonly WhiteboardEpisodeContent[];
}

export function createWhiteboardEpisodeHistory(
  present: WhiteboardEpisodeContent,
): WhiteboardEpisodeHistory {
  return { past: [], present, future: [] };
}

export function commitWhiteboardEpisode(
  history: WhiteboardEpisodeHistory,
  next: WhiteboardEpisodeContent,
): WhiteboardEpisodeHistory {
  if (next === history.present) return history;
  return { past: [...history.past, history.present], present: next, future: [] };
}

export function undoWhiteboardEpisode(history: WhiteboardEpisodeHistory): WhiteboardEpisodeHistory {
  const previous = history.past.at(-1);
  return previous
    ? {
        past: history.past.slice(0, -1),
        present: previous,
        future: [history.present, ...history.future],
      }
    : history;
}

export function redoWhiteboardEpisode(history: WhiteboardEpisodeHistory): WhiteboardEpisodeHistory {
  const next = history.future[0];
  return next
    ? { past: [...history.past, history.present], present: next, future: history.future.slice(1) }
    : history;
}
