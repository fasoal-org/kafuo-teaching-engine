/**
 * The one board a reader shows (whiteboard plan rev 4 §5.7 W2). Every board reader (the
 * overlay, its clearing animation, the slide's visibility, the toolbar's count and toggle)
 * resolves the same source here, so the lecture's board and the tutor's never mix.
 *
 * - A tutor board the tutor or the learner opened wins (a lecture open closes it first).
 * - Otherwise a lecture phase of the current scene shows its own board, unless minimized.
 * - Otherwise the tutor's board, closed.
 */
import { useMemo } from 'react';
import type { Whiteboard } from '@openmaic/dsl';
import { setLectureBoardMinimized } from '@/lib/action/lecture-board';
import { useStageStore } from '@/lib/store';
import { useCanvasStore, type LectureBoardState } from '@/lib/store/canvas';

export interface ShownBoard {
  source: 'lecture' | 'tutor';
  /** The board the overlay draws (or would draw once brought back). */
  whiteboard: Whiteboard | null | undefined;
  /** The board covers the slide now. */
  visible: boolean;
  clearing: boolean;
  /** The tutor's runtime projection is authoritative (tutor source only). */
  runtimeAuthoritative: boolean;
}

export interface ShownBoardInputs {
  whiteboardOpen: boolean;
  whiteboardClearing: boolean;
  runtimeWhiteboardProjection: {
    stageId: string;
    lastSeq: number | null;
    whiteboard: Whiteboard | null;
  } | null;
  lectureBoard: LectureBoardState | null;
  stage: { id?: string; whiteboard?: Whiteboard[] } | null | undefined;
  currentSceneId: string | null;
}

export function resolveShownBoard(input: ShownBoardInputs): ShownBoard {
  const lecture = input.lectureBoard;
  // A lecture board that failed is not a shown board: the slide is rendered in its place
  // for the rest of that board's lifetime. Only a record of the expandable runtime can fail.
  if (
    !input.whiteboardOpen &&
    lecture?.open &&
    !lecture.failed &&
    lecture.sceneId === input.currentSceneId
  ) {
    return {
      source: 'lecture',
      whiteboard: lecture.whiteboard,
      visible: !lecture.minimized,
      clearing: lecture.clearing,
      runtimeAuthoritative: false,
    };
  }
  const projection = input.runtimeWhiteboardProjection;
  const runtimeAuthoritative =
    projection !== null && projection.stageId === input.stage?.id && projection.lastSeq !== null;
  return {
    source: 'tutor',
    whiteboard: runtimeAuthoritative ? projection.whiteboard : input.stage?.whiteboard?.[0],
    visible: input.whiteboardOpen,
    clearing: input.whiteboardClearing,
    runtimeAuthoritative,
  };
}

export function useShownBoard(): ShownBoard {
  const whiteboardOpen = useCanvasStore.use.whiteboardOpen();
  const whiteboardClearing = useCanvasStore.use.whiteboardClearing();
  const runtimeWhiteboardProjection = useCanvasStore.use.runtimeWhiteboardProjection();
  const lectureBoard = useCanvasStore.use.lectureBoard();
  const stage = useStageStore.use.stage();
  const currentSceneId = useStageStore((s) => s.currentSceneId);
  return useMemo(
    () =>
      resolveShownBoard({
        whiteboardOpen,
        whiteboardClearing,
        runtimeWhiteboardProjection,
        lectureBoard,
        stage,
        currentSceneId,
      }),
    [
      whiteboardOpen,
      whiteboardClearing,
      runtimeWhiteboardProjection,
      lectureBoard,
      stage,
      currentSceneId,
    ],
  );
}

/**
 * The board button and the overlay's minimize. During a lecture phase they only hide or
 * bring back the lecture's board: the tutor's manual visibility (and Pi's revision) is
 * never touched.
 */
export function toggleShownBoard(shown: ShownBoard): void {
  if (shown.source === 'lecture') setLectureBoardMinimized(shown.visible);
  else useCanvasStore.getState().setWhiteboardOpenManually(!shown.visible);
}
