/**
 * The lecture board (whiteboard plan rev 4 §5.7). W2: the lecture draws on its own
 * playback-local board in the canvas store, never on `stage.whiteboard`, so a seek, a
 * minimize, a Stage save or the tutor's runtime projection never mixes the two boards.
 * A fence `epoch` (module state) is what a delayed lecture write rechecks after a wait.
 */
import type { PPTElement, Whiteboard } from '@openmaic/dsl';
import { generateId } from '@/lib/api/stage-api-defaults';
import { useCanvasStore, type LectureBoardState } from '@/lib/store/canvas';
import {
  EMPTY_BOARD_BAND_INDEX,
  addToBoardBandIndex,
  buildBoardBandIndex,
  removeFromBoardBandIndex,
  replaceInBoardBandIndex,
  type BoardBandIndex,
} from '@/lib/whiteboard/board-band-index';

/**
 * Owner, 22 Nov 2026 («the teacher voice is delayed than the board writing»): the lecture
 * board opens quickly, and a step's drawings land one by one while its speech plays
 * (`LECTURE_DRAW_STAGGER_MS`, kept in the store-free formation module since GTP DG4-L5).
 */
export { LECTURE_WB_OPEN_MS } from '@/lib/choreography/timing';
export { LECTURE_DRAW_STAGGER_MS } from './lecture-board-formation';

let epoch = 0;

/** The current fence; a lecture write after a wait skips when it changed. */
export function lectureBoardEpoch(): number {
  return epoch;
}

function current(): LectureBoardState | null {
  return useCanvasStore.getState().lectureBoard;
}

function write(board: LectureBoardState | null): void {
  useCanvasStore.getState().setLectureBoard(board);
}

function patch(change: Partial<LectureBoardState>): void {
  const board = current();
  if (board) write({ ...board, ...change });
}

/**
 * The board's elements become `elements`. `reindex` says what the change does to the band
 * index of an expandable record: it runs in this same write, so the index never lags the
 * elements, and it never runs for a legacy record, which has no index.
 */
function setElements(
  elements: PPTElement[],
  reindex?: (index: BoardBandIndex) => BoardBandIndex,
): void {
  const board = current();
  if (!board) return;
  const next = { ...board, whiteboard: { ...board.whiteboard, elements } };
  write(
    board.runtime === 'expandable' && reindex
      ? { ...next, index: reindex(board.index ?? buildBoardBandIndex(board.whiteboard.elements)) }
      : next,
  );
}

/** The record when the expandable runtime opened it. A legacy record takes no write below. */
function expandableBoard(): LectureBoardState | null {
  const board = current();
  return board?.runtime === 'expandable' ? board : null;
}

function emptyWhiteboard(): Whiteboard {
  return {
    id: generateId('lecture-board'),
    viewportSize: 1000,
    // viewportRatio is height/width, so a 16:9 landscape sheet is 9/16 (as the Stage's).
    viewportRatio: 9 / 16,
    elements: [],
    background: { type: 'solid', color: '#ffffff' },
    animations: [],
  };
}

/** Whether a lecture phase holds the board now. */
export function isLectureBoardOpen(): boolean {
  return current()?.open === true;
}

/**
 * A lecture-origin open, explicit or implicit. The slide's board shows the lecture's
 * drawings; a tutor board left open is hidden (it stays saved), so the slide shows again
 * when the phase closes (W2 acceptance 6). A reopen on the same scene keeps its drawings.
 */
export function openLectureBoard(sceneId: string | null): void {
  const canvas = useCanvasStore.getState();
  if (canvas.whiteboardOpen) canvas.setWhiteboardOpen(false);
  const board = current();
  write(
    board && board.sceneId === sceneId
      ? { ...board, open: true, minimized: false }
      : {
          sceneId,
          whiteboard: emptyWhiteboard(),
          open: true,
          clearing: false,
          minimized: false,
          settle: 0,
        },
  );
}

/** A lecture-origin close: the slide shows again; the drawings stay for a reopen. */
export function closeLectureBoard(): void {
  patch({ open: false, clearing: false });
}

/** The learner hides or brings back the lecture board (never the tutor's). */
export function setLectureBoardMinimized(minimized: boolean): void {
  patch({ minimized });
}

export function setLectureBoardClearing(clearing: boolean): void {
  patch({ clearing });
}

export function lectureBoardElements(): readonly PPTElement[] | null {
  return current()?.whiteboard.elements ?? null;
}

export function addLectureBoardElement(element: PPTElement): void {
  const elements = lectureBoardElements();
  if (!elements) return;
  const added = { ...element, id: element.id || generateId(element.type) };
  setElements([...elements, added], (index) => addToBoardBandIndex(index, added));
}

export function updateLectureBoardElement(element: PPTElement): void {
  const elements = lectureBoardElements();
  if (!elements) return;
  setElements(
    elements.map((el) => (el.id === element.id ? element : el)),
    // A transform or a re-routed connector is registered again; an id the board does not
    // hold changes nothing.
    (index) =>
      elements.some((el) => el.id === element.id) ? replaceInBoardBandIndex(index, element) : index,
  );
}

export function deleteLectureBoardElement(elementId: string): void {
  const elements = lectureBoardElements();
  if (!elements) return;
  setElements(
    elements.filter((el) => el.id !== elementId),
    (index) => removeFromBoardBandIndex(index, elementId),
  );
}

/** A clear: no drawing is left. The expandable board keeps the height it reached. */
export function emptyLectureBoard(): void {
  setElements([], () => EMPTY_BOARD_BAND_INDEX);
}

/**
 * The expandable board's height, from the state fold. A value that is not a finite number
 * is not applied: the last valid height is kept.
 */
export function setLectureBoardExtent(extent: number): void {
  const board = expandableBoard();
  if (board && Number.isFinite(extent) && board.extent !== extent) patch({ extent });
}

/**
 * The expandable board's teaching view, from the state fold. A value that is not a finite
 * number is not applied: the last valid view is kept.
 */
export function setLectureBoardView(view: number): void {
  const board = expandableBoard();
  if (board && Number.isFinite(view) && board.view !== view) patch({ view });
}

/** Whether the viewer may pan and zoom the expandable board: whenever the lecture is not playing. */
export function setLectureBoardNavigable(navigable: boolean): void {
  const board = expandableBoard();
  if (board && board.navigable !== navigable) patch({ navigable });
}

/**
 * GTP V1.1 E2 (lead ruling, 6 Dec): a speed change while a formed element is forming. Its
 * part time is media time, so the wall part time is scaled by `ratio` (old speed ÷ new);
 * the renderer keeps the progress it had (`useFormationFrame`). A finished formation is
 * rescaled too, which changes nothing on screen.
 */
export function rescaleLectureFormation(ratio: number): void {
  if (!(ratio > 0) || !Number.isFinite(ratio) || ratio === 1) return;
  const elements = lectureBoardElements();
  if (!elements) return;
  let changed = false;
  const next = elements.map((element) => {
    const formation = (element as { formation?: { partMs?: unknown } }).formation;
    if (!formation || typeof formation.partMs !== 'number') return element;
    changed = true;
    return { ...element, formation: { ...formation, partMs: formation.partMs * ratio } };
  }) as PPTElement[];
  if (changed) setElements(next);
}

/**
 * GTP DG4-L5: an element still forming part by part shows its final value now (a pause,
 * a fence or the board's end; prep §2.3).
 */
export function settleLectureBoard(): void {
  const board = current();
  if (board) patch({ settle: (board.settle ?? 0) + 1 });
}

/** Seek and interrupt: no earlier lecture write lands after this point. */
export function fenceLectureBoard(): void {
  epoch += 1;
  setLectureBoardClearing(false);
  settleLectureBoard();
}

/** Scene entry, seek reset and engine stop: fence, then drop the lecture board. */
export function endLectureBoard(): void {
  epoch += 1;
  settleLectureBoard();
  if (current()) write(null);
}
