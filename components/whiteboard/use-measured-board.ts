'use client';

import { useLayoutEffect, useMemo, useState, type RefObject } from 'react';
import { whiteboardProgramAt, type WhiteboardProgram } from '@openmaic/dsl';
import type { WhiteboardBridgeEpisode } from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import {
  fitWhiteboardBoard,
  sharedBoardWidths,
  type WhiteboardBoardSize,
} from '@/lib/whiteboard/whiteboard-board-size';

const programOf = (episode: WhiteboardBridgeEpisode) =>
  episode.program as unknown as WhiteboardProgram;

const placed = (episode: WhiteboardBridgeEpisode, width: number): WhiteboardBridgeEpisode => ({
  ...episode,
  program: whiteboardProgramAt(
    programOf(episode),
    width,
  ) as unknown as WhiteboardBridgeEpisode['program'],
});

export interface MeasuredBoard {
  readonly size: WhiteboardBoardSize;
  readonly window: { readonly width: number; readonly height: number };
  readonly episode: WhiteboardBridgeEpisode;
  readonly predecessors: readonly WhiteboardBridgeEpisode[];
  /** False when this window is too small for any of the board's widths. */
  readonly readable: boolean;
}

/**
 * A board with a measured view, placed for the space it is shown in. `null` for an older
 * board, which keeps its one fixed page, and `undefined` until the space is known.
 */
export function useMeasuredBoard(
  space: RefObject<HTMLElement | null>,
  episode: WhiteboardBridgeEpisode,
  predecessors: readonly WhiteboardBridgeEpisode[] | undefined,
): MeasuredBoard | null | undefined {
  const sizes = useMemo(() => {
    const program = programOf(episode);
    if (!program.boardView) return null;
    const shared = sharedBoardWidths([...(predecessors ?? []), episode].map(programOf));
    return (shared.length ? shared : [program.boardView.width]).map((width) => ({
      width,
      height: whiteboardProgramAt(program, width).boardView!.height,
    }));
  }, [episode, predecessors]);
  const [window, setWindow] = useState<{ width: number; height: number }>();
  const measured = sizes !== null;
  useLayoutEffect(() => {
    const element = space.current;
    if (!measured || !element) return;
    const read = () => {
      const { clientWidth: width, clientHeight: height } = element;
      setWindow((old) => (old?.width === width && old.height === height ? old : { width, height }));
    };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => observer.disconnect();
  }, [measured, space]);

  const fit = useMemo(
    () => (sizes && window ? fitWhiteboardBoard(sizes, window) : undefined),
    [sizes, window],
  );
  const size = useMemo(() => {
    if (!sizes || fit === undefined) return undefined;
    // A hidden player has no space yet, and a very small one shows no board. Both keep the main
    // page behind, so the lesson keeps its place until there is room again.
    const { width, height } = sizes[0]!;
    return fit ?? { width, viewHeight: height, scale: 1 };
  }, [sizes, fit]);
  const readable = Boolean(fit) || !(window && window.width > 0 && window.height > 0);
  const width = size?.width;
  const boards = useMemo(
    () =>
      width === undefined
        ? undefined
        : {
            episode: placed(episode, width),
            predecessors: (predecessors ?? []).map((board) => placed(board, width)),
          },
    [episode, predecessors, width],
  );
  return useMemo(() => {
    if (!sizes) return null;
    return size && window && boards ? { size, window, readable, ...boards } : undefined;
  }, [sizes, size, window, readable, boards]);
}
