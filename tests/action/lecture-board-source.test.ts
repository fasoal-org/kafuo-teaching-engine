import { beforeEach, describe, expect, it } from 'vitest';
import type { Whiteboard } from '@openmaic/dsl';

import {
  closeLectureBoard,
  endLectureBoard,
  openLectureBoard,
  setLectureBoardMinimized,
} from '@/lib/action/lecture-board';
import { ActionEngine } from '@/lib/action/engine';
import { useStageStore } from '@/lib/store/stage';
import type { Action } from '@/lib/types/action';
import { useCanvasStore } from '@/lib/store/canvas';
import {
  resolveShownBoard,
  toggleShownBoard,
  type ShownBoardInputs,
} from '@/lib/whiteboard/shown-board';

/**
 * Lecture whiteboard plan rev 4 §5.7 (W2): every board reader resolves one source, the
 * lecture's own board during a lecture phase and the tutor's otherwise.
 */
const tutorBoard = { id: 'wb-tutor', elements: [{ id: 't1' }] } as unknown as Whiteboard;
const projected = { id: 'wb-projected', elements: [] } as unknown as Whiteboard;

function inputs(change: Partial<ShownBoardInputs> = {}): ShownBoardInputs {
  const canvas = useCanvasStore.getState();
  return {
    whiteboardOpen: canvas.whiteboardOpen,
    whiteboardClearing: canvas.whiteboardClearing,
    runtimeWhiteboardProjection: canvas.runtimeWhiteboardProjection,
    lectureBoard: canvas.lectureBoard,
    stage: { id: 'stage-1', whiteboard: [tutorBoard] },
    currentSceneId: 'scene-1',
    ...change,
  };
}

describe('the shown board', () => {
  beforeEach(() => {
    endLectureBoard();
    useCanvasStore.setState({
      whiteboardOpen: false,
      whiteboardClearing: false,
      whiteboardManualVisibilityRevision: 0,
      runtimeWhiteboardProjection: null,
    });
  });

  it('shows the lecture board of the current scene, and the slide once it is minimized', () => {
    openLectureBoard('scene-1');
    expect(resolveShownBoard(inputs())).toMatchObject({ source: 'lecture', visible: true });
    setLectureBoardMinimized(true);
    expect(resolveShownBoard(inputs())).toMatchObject({ source: 'lecture', visible: false });
    expect(resolveShownBoard(inputs({ currentSceneId: 'scene-2' }))).toMatchObject({
      source: 'tutor',
      visible: false,
      whiteboard: tutorBoard,
    });
  });

  it('lets a board the tutor opens cover a held lecture board, and reads its projection', () => {
    openLectureBoard('scene-1');
    useCanvasStore.setState({
      whiteboardOpen: true,
      runtimeWhiteboardProjection: { stageId: 'stage-1', lastSeq: 3, whiteboard: projected },
    });
    expect(resolveShownBoard(inputs())).toMatchObject({
      source: 'tutor',
      visible: true,
      whiteboard: projected,
      runtimeAuthoritative: true,
    });
    useCanvasStore.setState({ whiteboardOpen: false });
    expect(resolveShownBoard(inputs())).toMatchObject({
      source: 'lecture',
      runtimeAuthoritative: false,
    });
  });

  it('shows the slide again when a phase closes over a tutor board that was open (acceptance 6)', () => {
    useCanvasStore.setState({ whiteboardOpen: true });
    openLectureBoard('scene-1');
    expect(resolveShownBoard(inputs())).toMatchObject({ source: 'lecture', visible: true });
    closeLectureBoard();
    expect(resolveShownBoard(inputs())).toMatchObject({
      source: 'tutor',
      visible: false,
      whiteboard: tutorBoard, // still saved
    });
  });

  it('toggles only the lecture board during a phase, and the tutor’s by hand otherwise', () => {
    openLectureBoard('scene-1');
    toggleShownBoard(resolveShownBoard(inputs()));
    expect(useCanvasStore.getState().lectureBoard?.minimized).toBe(true);
    toggleShownBoard(resolveShownBoard(inputs()));
    expect(useCanvasStore.getState().lectureBoard?.minimized).toBe(false);
    expect(useCanvasStore.getState().whiteboardOpen).toBe(false);
    expect(useCanvasStore.getState().whiteboardManualVisibilityRevision).toBe(0);

    endLectureBoard();
    toggleShownBoard(resolveShownBoard(inputs()));
    expect(useCanvasStore.getState().whiteboardOpen).toBe(true);
    expect(useCanvasStore.getState().whiteboardManualVisibilityRevision).toBe(1);
  });

  it('keeps the drawings on a reopen in the same scene and starts empty in another', () => {
    openLectureBoard('scene-1');
    const board = useCanvasStore.getState().lectureBoard!;
    useCanvasStore.setState({
      lectureBoard: { ...board, whiteboard: { ...board.whiteboard, elements: [{ id: 'd' }] } },
    } as never);
    closeLectureBoard();
    openLectureBoard('scene-1');
    expect(useCanvasStore.getState().lectureBoard?.whiteboard.elements).toHaveLength(1);
    openLectureBoard('scene-2');
    expect(useCanvasStore.getState().lectureBoard?.whiteboard.elements).toHaveLength(0);
  });

  it('draws and shows the lecture board with the real stage store of the playing scene', async () => {
    useStageStore.setState({ currentSceneId: 'scene-1' });
    const engine = new ActionEngine(useStageStore, null, null, 'scene-1');
    await engine.execute({ id: 'o', type: 'wb_open' } as Action, {
      origin: 'lecture',
      silent: true,
    });
    await engine.execute(
      {
        id: 'd',
        type: 'wb_draw_text',
        elementId: 'd1',
        content: 'y = mx + b',
        x: 60,
        y: 40,
      } as Action,
      { origin: 'lecture', silent: true },
    );
    const shown = resolveShownBoard(
      inputs({ currentSceneId: useStageStore.getState().currentSceneId }),
    );
    expect(shown).toMatchObject({ source: 'lecture', visible: true });
    expect(shown.whiteboard?.elements.map((el) => el.id)).toEqual(['d1']);
  });
});
