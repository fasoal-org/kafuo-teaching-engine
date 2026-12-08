/**
 * The lecture board (whiteboard plan rev 4 §5.7). W2: the lecture draws on its own
 * playback-local board in the canvas store, never on `stage.whiteboard`, so a seek, a
 * minimize, a Stage save or the tutor's runtime projection never mixes the two boards.
 * A fence `epoch` (module state) is what a delayed lecture write rechecks after a wait.
 */
import { BOARD_BASE, type PPTElement, type Whiteboard } from '@openmaic/dsl';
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

/** The player runtime of one lecture board lifetime. */
export type LectureBoardRuntime = 'legacy' | 'expandable';

/**
 * Says which runtime a board lifetime runs. Both engines take one and call it once at the
 * start of each lifetime (a slide entry, a seek, a replay, a resume); the answer is kept for
 * that lifetime, so a board never changes runtime while it is shown. It is a function and
 * not a value because a session's selection can arrive after the engines exist.
 */
export type LectureBoardRuntimeProvider = () => LectureBoardRuntime;

/** The provider an engine has when it is given none: every lifetime is legacy. */
export const legacyLectureBoardRuntime: LectureBoardRuntimeProvider = () => 'legacy';

let epoch = 0;

/** The current fence; a lecture write after a wait skips when it changed. */
export function lectureBoardEpoch(): number {
  return epoch;
}

/**
 * A lecture board record that is not in the store. A reconstruction (a seek, a replay, a
 * resume on the expandable runtime) replays its board operations into one, so nothing of a
 * half-rebuilt board is ever in the store; {@link publishLectureBoard} then writes the
 * record once. A function below that is given a draft reads and writes that draft only.
 */
export interface LectureBoardDraft {
  board: LectureBoardState | null;
}

export function createLectureBoardDraft(): LectureBoardDraft {
  return { board: null };
}

function current(draft?: LectureBoardDraft): LectureBoardState | null {
  return draft ? draft.board : useCanvasStore.getState().lectureBoard;
}

function write(board: LectureBoardState | null, draft?: LectureBoardDraft): void {
  if (draft) draft.board = board;
  else useCanvasStore.getState().setLectureBoard(board);
}

function patch(change: Partial<LectureBoardState>, draft?: LectureBoardDraft): void {
  const board = current(draft);
  if (board) write({ ...board, ...change }, draft);
}

/**
 * The board's elements become `elements`. `reindex` says what the change does to the band
 * index of an expandable record: it runs in this same write, so the index never lags the
 * elements, and it never runs for a legacy record, which has no index. A draft keeps no
 * index: its publication builds one.
 */
function setElements(
  elements: PPTElement[],
  reindex?: (index: BoardBandIndex) => BoardBandIndex,
  draft?: LectureBoardDraft,
): void {
  const board = current(draft);
  if (!board) return;
  const next = { ...board, whiteboard: { ...board.whiteboard, elements } };
  write(
    board.runtime === 'expandable' && reindex && !draft
      ? { ...next, index: reindex(board.index ?? buildBoardBandIndex(board.whiteboard.elements)) }
      : next,
    draft,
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
export function isLectureBoardOpen(draft?: LectureBoardDraft): boolean {
  return current(draft)?.open === true;
}

/**
 * A lecture-origin open, explicit or implicit. The slide's board shows the lecture's
 * drawings; a tutor board left open is hidden (it stays saved), so the slide shows again
 * when the phase closes (W2 acceptance 6). A reopen on the same scene keeps its drawings.
 *
 * `runtime` is the runtime of the board lifetime that opens it: a new record of the
 * expandable runtime says so and starts at the base height with the view at the top. A
 * reopen never changes the runtime of the record it finds. An open into a draft touches
 * nothing in the store.
 */
export function openLectureBoard(
  sceneId: string | null,
  runtime?: 'expandable',
  draft?: LectureBoardDraft,
): void {
  if (!draft) {
    const canvas = useCanvasStore.getState();
    if (canvas.whiteboardOpen) canvas.setWhiteboardOpen(false);
  }
  const board = current(draft);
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
          ...(runtime === 'expandable' ? { runtime, extent: BOARD_BASE.height, view: 0 } : {}),
        },
    draft,
  );
}

/** A lecture-origin close: the slide shows again; the drawings stay for a reopen. */
export function closeLectureBoard(draft?: LectureBoardDraft): void {
  patch({ open: false, clearing: false }, draft);
}

/** The learner hides or brings back the lecture board (never the tutor's). */
export function setLectureBoardMinimized(minimized: boolean): void {
  patch({ minimized });
}

export function setLectureBoardClearing(clearing: boolean, draft?: LectureBoardDraft): void {
  patch({ clearing }, draft);
}

export function lectureBoardElements(draft?: LectureBoardDraft): readonly PPTElement[] | null {
  return current(draft)?.whiteboard.elements ?? null;
}

export function addLectureBoardElement(element: PPTElement, draft?: LectureBoardDraft): void {
  const elements = lectureBoardElements(draft);
  if (!elements) return;
  const added = { ...element, id: element.id || generateId(element.type) };
  setElements([...elements, added], (index) => addToBoardBandIndex(index, added), draft);
}

export function updateLectureBoardElement(element: PPTElement, draft?: LectureBoardDraft): void {
  const elements = lectureBoardElements(draft);
  if (!elements) return;
  setElements(
    elements.map((el) => (el.id === element.id ? element : el)),
    // A transform or a re-routed connector is registered again; an id the board does not
    // hold changes nothing.
    (index) =>
      elements.some((el) => el.id === element.id) ? replaceInBoardBandIndex(index, element) : index,
    draft,
  );
}

export function deleteLectureBoardElement(elementId: string, draft?: LectureBoardDraft): void {
  const elements = lectureBoardElements(draft);
  if (!elements) return;
  setElements(
    elements.filter((el) => el.id !== elementId),
    (index) => removeFromBoardBandIndex(index, elementId),
    draft,
  );
}

/** A clear: no drawing is left. The expandable board keeps the height it reached. */
export function emptyLectureBoard(draft?: LectureBoardDraft): void {
  setElements([], () => EMPTY_BOARD_BAND_INDEX, draft);
}

/**
 * The one store write that ends a reconstruction: the draft's record, with the height, the
 * view and the open state of the state fold, becomes the lecture board. Its band index is
 * built here, once. A draft that holds no record (no board operation stands before the
 * destination) publishes nothing: the store keeps no lecture board.
 *
 * The record keeps the whiteboard id the draft's first open minted, which no earlier board
 * had: the canvas reads another id as a published board and shows it in its final state.
 */
export function publishLectureBoard(
  draft: LectureBoardDraft,
  state: { lifecycle: 'open' | 'closed'; extent: number; view: number },
  navigable: boolean,
): void {
  const board = draft.board;
  if (!board) return;
  const open = state.lifecycle === 'open';
  if (open) {
    const canvas = useCanvasStore.getState();
    if (canvas.whiteboardOpen) canvas.setWhiteboardOpen(false);
  }
  write({
    ...board,
    runtime: 'expandable',
    open,
    clearing: false,
    minimized: false,
    extent: Number.isFinite(state.extent) ? state.extent : BOARD_BASE.height,
    view: Number.isFinite(state.view) ? state.view : 0,
    navigable,
    index: buildBoardBandIndex(board.whiteboard.elements),
  });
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
 *
 * `moveMs` bounds the eased move to this view: the engine gives the time it has before the
 * next landing it knows of, so the destination is painted before that landing. Absent, the
 * canvas uses its own default. It is written with the view it belongs to and goes with it.
 */
export function setLectureBoardView(view: number, moveMs?: number): void {
  const board = expandableBoard();
  if (!board || !Number.isFinite(view) || board.view === view) return;
  const { viewMoveMs: _earlier, ...rest } = board;
  write({
    ...rest,
    view,
    ...(moveMs !== undefined && Number.isFinite(moveMs) ? { viewMoveMs: Math.max(0, moveMs) } : {}),
  });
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

// ==================== What the canvas presents (expandable runtime) ====================
//
// The engine cannot see the screen. The canvas that draws an expandable board tells it
// three things here: the window it shows the board in, each teaching view it has painted,
// and that it stopped presenting a board. Nothing of this is stored or sent.

/** One painted frame of an expandable board. */
export interface LectureBoardFrame {
  /** The presented record's whiteboard id. */
  boardId: string;
  /**
   * The record's teaching view, as it was written, that the canvas has taken and painted a
   * frame for: at rest there, or on its way there with the view before it finished.
   */
  view: number;
  /** The window: the logical height the container shows at the fit scale. */
  windowHeight: number;
}

export interface LectureBoardPresentationListener {
  presented(frame: LectureBoardFrame): void;
  /** The canvas no longer presents this board (closed, minimized, covered or unmounted). */
  ended(boardId: string): void;
}

const presentationListeners = new Set<LectureBoardPresentationListener>();
let windowHeight: number = BOARD_BASE.height;

/**
 * The window the state fold uses: the last one a canvas reported, and the base sheet's
 * height until one has. It is never less than the base sheet.
 */
export function lectureBoardWindowHeight(): number {
  return windowHeight;
}

/** The engine listens for the frames of the board it drives. Returns the unsubscribe. */
export function watchLectureBoardPresentation(
  listener: LectureBoardPresentationListener,
): () => void {
  presentationListeners.add(listener);
  return () => {
    presentationListeners.delete(listener);
  };
}

/** The canvas: a frame of this board, drawn for this teaching view, has been painted. */
export function lectureBoardFramePresented(frame: LectureBoardFrame): void {
  if (Number.isFinite(frame.windowHeight) && frame.windowHeight > 0) {
    windowHeight = Math.max(BOARD_BASE.height, frame.windowHeight);
  }
  for (const listener of [...presentationListeners]) listener.presented(frame);
}

/** The canvas: this board is no longer presented. */
export function lectureBoardPresentationEnded(boardId: string): void {
  for (const listener of [...presentationListeners]) listener.ended(boardId);
}
