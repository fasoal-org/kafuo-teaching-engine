/**
 * The lecture board (whiteboard plan rev 4 §5.7). W2: the lecture draws on its own
 * playback-local board in the canvas store, never on `stage.whiteboard`, so a seek, a
 * minimize, a Stage save or the tutor's runtime projection never mixes the two boards.
 * A fence `epoch` (module state) is what a delayed lecture write rechecks after a wait.
 */
import { BOARD_BASE, type PPTElement, type Whiteboard } from '@openmaic/dsl';
import { generateId } from '@/lib/api/stage-api-defaults';
import { createLogger } from '@/lib/logger';
import { useCanvasStore, type LectureBoardState, type LectureBoardToken } from '@/lib/store/canvas';
import {
  EMPTY_BOARD_BAND_INDEX,
  addToBoardBandIndex,
  buildBoardBandIndex,
  removeFromBoardBandIndex,
  replaceInBoardBandIndex,
  type BoardBandIndex,
} from '@/lib/whiteboard/board-band-index';

export type { LectureBoardToken } from '@/lib/store/canvas';

const log = createLogger('LectureBoard');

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

/**
 * Where a board operation of the expandable runtime writes, and under which token.
 *
 * - `draft`: the write goes to a reconstruction's draft and never to the store.
 * - `token`: the operation's token. A record of the store that has an owner takes a write
 *   only from a token that is current for it; a stale write is dropped, silently, because
 *   it belongs to a lifetime that has ended.
 *
 * A record with no owner takes every write, as before: a record of the legacy runtime
 * never has one.
 */
export interface LectureBoardScope {
  draft?: LectureBoardDraft;
  token?: LectureBoardToken;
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
 * Whether `token` is current for a record. All three must hold: its epoch is the owner's
 * and the epoch now; its scene is the owner's; its generation is not lower than the
 * owner's. After a raise that keeps the record (a board failure, an interrupt) the owner's
 * epoch is no longer the epoch now, so no token is current and nothing writes to that
 * record again. A pause advances only the generation: an operation in flight stays current.
 */
function isCurrentFor(board: LectureBoardState, token: LectureBoardToken | undefined): boolean {
  const owner = board.owner;
  if (board.runtime !== 'expandable' || !owner) return true;
  return (
    token !== undefined &&
    token.epoch === epoch &&
    token.epoch === owner.epoch &&
    token.sceneId === owner.sceneId &&
    token.generation >= owner.generation
  );
}

/**
 * Whether `token` is the owner of `board` itself: the token it was created, published or
 * taken again under. Unlike {@link isCurrentFor} it does not look at the epoch now. A
 * record with no owner has none to compare.
 */
function isOwnerOf(board: LectureBoardState, token: LectureBoardToken | undefined): boolean {
  const owner = board.owner;
  if (!owner) return true;
  return (
    token !== undefined &&
    token.epoch === owner.epoch &&
    token.sceneId === owner.sceneId &&
    token.generation === owner.generation
  );
}

/** The record a board operation may write to: its draft, or the store's when its token is current. */
function writable(scope?: LectureBoardScope): LectureBoardState | null {
  const board = current(scope?.draft);
  if (!board || scope?.draft) return board;
  return isCurrentFor(board, scope?.token) ? board : null;
}

/**
 * `board`'s elements become `elements`. `reindex` says what the change does to the band
 * index of an expandable record: it runs in this same write, so the index never lags the
 * elements, and it never runs for a legacy record, which has no index. A draft keeps no
 * index: its publication builds one.
 */
function setElements(
  board: LectureBoardState,
  elements: PPTElement[],
  reindex?: (index: BoardBandIndex) => BoardBandIndex,
  draft?: LectureBoardDraft,
): void {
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
export function isLectureBoardOpen(scope?: LectureBoardScope): boolean {
  return current(scope?.draft)?.open === true;
}

/**
 * A lecture-origin open, explicit or implicit. The slide's board shows the lecture's
 * drawings; a tutor board left open is hidden (it stays saved), so the slide shows again
 * when the phase closes (W2 acceptance 6). A reopen on the same scene keeps its drawings.
 *
 * `runtime` is the runtime of the board lifetime that opens it: a new record of the
 * expandable runtime says so, starts at the base height with the view at the top, and is
 * owned by the token that opened it. A reopen never changes the runtime of the record it
 * finds. An open into a draft touches nothing in the store.
 *
 * On the expandable runtime the token decides whether the open happens at all. A new
 * board needs a token of the epoch now: a late operation of an old lifetime creates
 * nothing. A reopen needs a token that is current for the record, and a record that has
 * not failed: otherwise the board stays closed.
 */
export function openLectureBoard(
  sceneId: string | null,
  runtime?: 'expandable',
  scope?: LectureBoardScope,
): void {
  const draft = scope?.draft;
  const token = scope?.token;
  const board = current(draft);
  const reopen = board !== null && board.sceneId === sceneId;
  if (!draft) {
    if (reopen && (board.failed === true || !isCurrentFor(board, token))) return;
    if (!reopen && runtime === 'expandable' && token !== undefined && token.epoch !== epoch) {
      return;
    }
    const canvas = useCanvasStore.getState();
    if (canvas.whiteboardOpen) canvas.setWhiteboardOpen(false);
  }
  write(
    reopen
      ? { ...board, open: true, minimized: false }
      : {
          sceneId,
          whiteboard: emptyWhiteboard(),
          open: true,
          clearing: false,
          minimized: false,
          settle: 0,
          ...(runtime === 'expandable'
            ? {
                runtime,
                extent: BOARD_BASE.height,
                view: 0,
                ...(token !== undefined && !draft ? { owner: token } : {}),
              }
            : {}),
        },
    draft,
  );
}

/** A lecture-origin close: the slide shows again; the drawings stay for a reopen. */
export function closeLectureBoard(scope?: LectureBoardScope): void {
  const board = writable(scope);
  if (board) write({ ...board, open: false, clearing: false }, scope?.draft);
}

/** The learner hides or brings back the lecture board (never the tutor's). */
export function setLectureBoardMinimized(minimized: boolean): void {
  patch({ minimized });
}

export function setLectureBoardClearing(clearing: boolean, scope?: LectureBoardScope): void {
  const board = writable(scope);
  if (board) write({ ...board, clearing }, scope?.draft);
}

/**
 * The drawings on the lecture board. A board operation asks with its scope, and gets the
 * board it may write to: an operation whose token is stale has no board, so it draws
 * nothing, changes nothing and logs nothing.
 */
export function lectureBoardElements(scope?: LectureBoardScope): readonly PPTElement[] | null {
  return (scope ? writable(scope) : current())?.whiteboard.elements ?? null;
}

export function addLectureBoardElement(element: PPTElement, scope?: LectureBoardScope): void {
  const board = writable(scope);
  if (!board) return;
  const added = { ...element, id: element.id || generateId(element.type) };
  setElements(
    board,
    [...board.whiteboard.elements, added],
    (index) => addToBoardBandIndex(index, added),
    scope?.draft,
  );
}

export function updateLectureBoardElement(element: PPTElement, scope?: LectureBoardScope): void {
  const board = writable(scope);
  if (!board) return;
  const elements = board.whiteboard.elements;
  setElements(
    board,
    elements.map((el) => (el.id === element.id ? element : el)),
    // A transform or a re-routed connector is registered again; an id the board does not
    // hold changes nothing.
    (index) =>
      elements.some((el) => el.id === element.id) ? replaceInBoardBandIndex(index, element) : index,
    scope?.draft,
  );
}

export function deleteLectureBoardElement(elementId: string, scope?: LectureBoardScope): void {
  const board = writable(scope);
  if (!board) return;
  setElements(
    board,
    board.whiteboard.elements.filter((el) => el.id !== elementId),
    (index) => removeFromBoardBandIndex(index, elementId),
    scope?.draft,
  );
}

/** A clear: no drawing is left. The expandable board keeps the height it reached. */
export function emptyLectureBoard(scope?: LectureBoardScope): void {
  const board = writable(scope);
  if (board) setElements(board, [], () => EMPTY_BOARD_BAND_INDEX, scope?.draft);
}

/**
 * The one store write that ends a reconstruction: the draft's record, with the height, the
 * view and the open state of the state fold, becomes the lecture board, owned by the
 * reconstruction's token. Its band index is built here, once. A draft that holds no record
 * (no board operation stands before the destination) publishes nothing: the store keeps no
 * lecture board.
 *
 * It writes directly: whether the reconstruction is still the current one is the caller's
 * check, made right before. The record keeps the whiteboard id the draft's first open
 * minted, which no earlier board had: the canvas reads another id as a published board and
 * shows it in its final state.
 */
export function publishLectureBoard(
  draft: LectureBoardDraft,
  state: { lifecycle: 'open' | 'closed'; extent: number; view: number },
  navigable: boolean,
  owner?: LectureBoardToken,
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
    ...(owner !== undefined ? { owner } : {}),
  });
}

/**
 * The expandable board's height, from the state fold. A value that is not a finite number
 * is not applied: the last valid height is kept.
 */
export function setLectureBoardExtent(extent: number, token?: LectureBoardToken): void {
  const board = expandableBoard();
  if (!board || !isCurrentFor(board, token)) return;
  if (Number.isFinite(extent) && board.extent !== extent) write({ ...board, extent });
}

/**
 * The expandable board's teaching view, from the state fold. A value that is not a finite
 * number is not applied: the last valid view is kept.
 *
 * `moveMs` bounds the eased move to this view: the engine gives the time it has before the
 * next landing it knows of, so the destination is painted before that landing. Absent, the
 * canvas uses its own default. It is written with the view it belongs to and goes with it.
 */
export function setLectureBoardView(
  view: number,
  moveMs?: number,
  token?: LectureBoardToken,
): void {
  const board = expandableBoard();
  if (!board || !isCurrentFor(board, token)) return;
  if (!Number.isFinite(view) || board.view === view) return;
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
  const board = current();
  if (!board) return;
  let changed = false;
  const next = board.whiteboard.elements.map((element) => {
    const formation = (element as { formation?: { partMs?: unknown } }).formation;
    if (!formation || typeof formation.partMs !== 'number') return element;
    changed = true;
    return { ...element, formation: { ...formation, partMs: formation.partMs * ratio } };
  }) as PPTElement[];
  if (changed) setElements(board, next);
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
  patch({ clearing: false });
  settleLectureBoard();
}

/** Scene entry, seek reset and engine stop: fence, then drop the lecture board. */
export function endLectureBoard(): void {
  epoch += 1;
  settleLectureBoard();
  if (current()) write(null);
}

// ==================== Ownership and failure (expandable runtime) ====================
//
// Nothing below acts on a record of the legacy runtime: it has no owner and no failed
// state, and its epoch changes exactly where it changed before.

/** Whether the store's lecture board has failed: no board operation opens it or writes to it. */
export function lectureBoardFailed(): boolean {
  return current()?.failed === true;
}

/**
 * Whether `token` is current for the store's lecture board: a board of the expandable
 * runtime that the token's own lifetime owns. An engine that drives another board, or a
 * lifetime that has ended, gets false.
 */
export function lectureBoardOwnedBy(token: LectureBoardToken): boolean {
  const board = expandableBoard();
  return board !== null && board.owner !== undefined && isCurrentFor(board, token);
}

/**
 * Whether an operation under `token` still has a lifetime to act for: the store's board is
 * the one its lifetime owns, or the store holds none and the token's epoch is the epoch
 * now. An operation of a lifetime that is no longer the current one has neither (the
 * lifetime ended, or a release or a refused re-read raised the epoch under it): it draws
 * nothing and logs nothing.
 */
export function lectureBoardTakes(token: LectureBoardToken): boolean {
  return current() === null ? token.epoch === epoch : lectureBoardOwnedBy(token);
}

/**
 * Whether the store's lecture board is the one the lifetime of `token` created, published
 * or took again: its owner has the token's epoch and scene. Unlike
 * {@link lectureBoardOwnedBy} it does not look at the epoch now, so it stays true after a
 * raise that keeps the record (an interrupt, a release the engine refused). An engine asks
 * it before it writes the one flag that follows its own mode, so it never writes that flag
 * into a board another engine drives.
 */
export function lectureBoardCreatedBy(token: LectureBoardToken): boolean {
  const owner = expandableBoard()?.owner;
  return owner !== undefined && owner.epoch === token.epoch && owner.sceneId === token.sceneId;
}

/**
 * Every token read before this moment is stale from now. Used where a lifetime of the
 * expandable runtime starts, and before a released scene is adopted or refused.
 */
export function raiseLectureBoardEpoch(): void {
  epoch += 1;
}

/**
 * The engine takes ownership of the board again under the epoch now: after a released
 * scene was adopted in place, when the epoch was raised and the record kept. A failed
 * board stays as it is.
 */
export function reownLectureBoard(token: LectureBoardToken): void {
  const board = expandableBoard();
  if (board && !board.failed) write({ ...board, owner: token });
}

/** Why a board failed: a log code, with the position and type of the action where one is known. */
export interface LectureBoardFailure {
  code:
    | 'WB_PLAYBACK_ACTION_FAILED'
    | 'WB_PLAYBACK_ACTION_TIMEOUT'
    | 'WB_PLAYBACK_REPLAY_FAILED'
    | 'WB_BOARD_RENDER_FAILED';
  index?: number;
  type?: string;
}

/**
 * The failure transition: a board fault ends this board, and the lesson goes on.
 *
 * 1. A stale token changes nothing: a late rejection, a late timeout or an old error
 *    boundary of a lifetime that has ended cannot fail the board that replaced it. A render
 *    error is checked against the record's own owner, not the epoch now (see below).
 * 2. The epoch is raised: every pending board operation of this lifetime is stale.
 * 3. The record is marked failed. When no record exists (a reconstruction that fails), an
 *    empty, closed, failed one is written, so nothing of that lifetime can open a board.
 *    `sceneIsCurrent` is the caller's check that its scene is still the one shown.
 * 4. A failed board is not a shown board (`resolveShownBoard`), so the slide is rendered.
 * 5. While the mark stands no board operation opens it or writes to it.
 * 6. One line is logged: the code, the scene, the action's position and type. Never content.
 *
 * It touches nothing else: not the narration, the audio or the cursor. Returns whether the
 * board was failed by this call.
 */
export function failLectureBoard(
  token: LectureBoardToken | undefined,
  failure: LectureBoardFailure,
  sceneIsCurrent = true,
): boolean {
  const board = current();
  if (board) {
    if (board.runtime !== 'expandable' || board.failed) return false;
    // A render error is the fault of the record that was drawn. An interrupt and a release
    // the engine refused raise the epoch and keep that record on screen, so no token is
    // current for it, and a board that cannot be drawn must still not stay there. The
    // boundary holds the owner of the record it drew: it fails that record and no other.
    const mayFail =
      failure.code === 'WB_BOARD_RENDER_FAILED'
        ? isOwnerOf(board, token)
        : isCurrentFor(board, token);
    if (!mayFail) return false;
  } else if (token === undefined || token.epoch !== epoch || !sceneIsCurrent) {
    return false;
  }
  epoch += 1;
  try {
    write(
      board
        ? { ...board, failed: true, clearing: false }
        : {
            sceneId: token!.sceneId,
            whiteboard: emptyWhiteboard(),
            open: false,
            clearing: false,
            minimized: false,
            settle: 0,
            runtime: 'expandable',
            extent: BOARD_BASE.height,
            view: 0,
            owner: token!,
            failed: true,
          },
    );
  } finally {
    // The store holds the failed record before it tells its subscribers, so the line is
    // written even when one of them throws on this write.
    log.warn(failure.code, {
      sceneId: token?.sceneId ?? board?.sceneId ?? null,
      ...(failure.index !== undefined ? { index: failure.index } : {}),
      ...(failure.type !== undefined ? { type: failure.type } : {}),
    });
  }
  return true;
}

/** The engines that drive a board lifetime of the expandable runtime: each says its scene. */
const expandableDrivers = new Set<() => string | null>();

/**
 * An engine says it drives a board lifetime of the expandable runtime. `sceneId` answers
 * the scene the engine plays when it is asked, so an engine that goes on to another scene
 * is found under that one. Returns the call that takes the registration back when the
 * lifetime ends.
 */
export function registerExpandableLectureBoard(sceneId: () => string | null): () => void {
  expandableDrivers.add(sceneId);
  return () => {
    expandableDrivers.delete(sceneId);
  };
}

/**
 * The re-read of the held scene `sceneId` was refused: access has ended. Nothing was
 * delivered and the store is not swapped. When an engine drives a board lifetime of the
 * expandable runtime for that scene, the epoch is raised at once, so no board operation
 * still in flight writes after this.
 *
 * It acts for that scene only. A refusal that arrives after the learner has moved on to
 * another scene changes nothing there, and a registration that was never taken back (an
 * engine dropped without a stop) raises nothing for any scene but its own. On the legacy
 * runtime it changes nothing.
 */
export function lectureBoardRereadRefused(sceneId: string): void {
  for (const driven of expandableDrivers) {
    let scene: string | null = null;
    try {
      scene = driven();
    } catch {
      scene = null;
    }
    if (scene === sceneId) {
      epoch += 1;
      return;
    }
  }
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
  /** The canvas no longer presents this board (closed, minimized, covered, hidden or unmounted). */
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
