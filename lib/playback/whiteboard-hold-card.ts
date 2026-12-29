/**
 * The learner hold card of a whiteboard episode (mathematics teaching experience plan
 * §13.2 to §13.4, 20 Dec 2026).
 *
 * Everything here reads only what is already released and visible at the hold: the hold's
 * own action, the scene title, the ONE step whose narration ended at the hold, and the
 * measured boxes of objects that are already on the board. Nothing reads a later step,
 * parses an id, shows a key or a reviewer mark, or advances playback. On any doubt about
 * where the hold sits, the card is the generic one and the camera is left as it is.
 */
import type { WhiteboardProgram, WhiteboardProgramStep } from '@openmaic/dsl';
import { heardQuestion } from './heard-question';

export type WhiteboardHoldHeading = 'check' | 'turn';

export interface WhiteboardHoldCard {
  heading: WhiteboardHoldHeading;
  /** The hold's own step painted ink: the question stays on the board, in view. */
  hasInk: boolean;
  /** No painted question to rely on: the card shows the generic line. */
  generic: boolean;
  /** The hold's step, for the camera. Absent when the boundary is uncertain. */
  stepId?: string;
  /** Objects the hold's step painted. */
  inkIds: string[];
  /** Live objects the hold's step referred to or pointed at. They may be older ink. */
  namedIds: string[];
  /** What the learner is asked now, as it was said, when the board does not show it itself. */
  question?: string;
}

/** A book check is named by its own learner-visible scene title. */
export function whiteboardHoldHeading(
  sceneTitle: string | null | undefined,
): WhiteboardHoldHeading {
  return /^\s*تحقق/u.test(sceneTitle ?? '') ? 'check' : 'turn';
}

/**
 * The step a hold follows: the one whose LAST sentence is the last sentence heard before
 * the hold. An initial pause, a hold in the middle of a step or an unknown sentence has
 * no such step.
 */
export function whiteboardHoldStep(
  program: Pick<WhiteboardProgram, 'steps'>,
  lastSentenceId: string | null | undefined,
): WhiteboardProgramStep | undefined {
  if (!lastSentenceId) return undefined;
  // The first step that holds the sentence decides: no step after it is read.
  for (const step of program.steps) {
    const { sentences } = step;
    if (!sentences.some(({ id }) => id === lastSentenceId)) continue;
    return sentences.at(-1)?.id === lastSentenceId ? step : undefined;
  }
  return undefined;
}

/** What has been heard when a hold opens, from the hold's own run boundary. */
export interface WhiteboardReleasedPrefix {
  /** How many sentences the runs before the hold spoke, in program order. */
  sentenceCount: number;
  /** The last of them. */
  lastSentenceId?: string;
}

/**
 * The step a hold follows in a program that also holds later steps (the staff preview),
 * found by counting only the sentences already heard. The walk ends at the step that
 * holds the boundary: no property of a later step is read, whatever the boundary is.
 *
 * A hold in the middle of a step, a leading hold, a count the program does not reach and
 * a last sentence that is not that step's last one all have no step: the card is generic.
 */
export function releasedHoldStep(
  program: Pick<WhiteboardProgram, 'steps'>,
  released: WhiteboardReleasedPrefix | null | undefined,
): WhiteboardProgramStep | undefined {
  const count = released?.sentenceCount;
  const lastSentenceId = released?.lastSentenceId;
  if (!lastSentenceId || !Number.isSafeInteger(count) || !(count! > 0)) return undefined;
  let heard = 0;
  for (const step of program.steps) {
    const { sentences } = step;
    heard += sentences.length;
    if (heard < count!) continue;
    return heard === count && sentences.at(-1)?.id === lastSentenceId ? step : undefined;
  }
  return undefined;
}

/**
 * The staff preview's card for one hold: the hold's own step when the boundary is a
 * verified end of step, and the reviewer's mark of that step only. With no such step the
 * card is generic, nothing is targeted and no mark is looked up.
 */
export function authorPreviewHold(input: {
  program: Pick<WhiteboardProgram, 'steps' | 'boardView'>;
  sceneTitle: string | null | undefined;
  released: WhiteboardReleasedPrefix | null | undefined;
  /** The scene's ungraded-check marks, by step. Staff only. */
  marks?: readonly { stepId: string }[];
}): { card: WhiteboardHoldCard; staff?: { position: number; total: number } } {
  const step = releasedHoldStep(input.program, input.released);
  const card = describeWhiteboardHold({
    sceneTitle: input.sceneTitle,
    program: input.program,
    step,
  });
  const marks = input.marks ?? [];
  const mark = step ? marks.findIndex(({ stepId }) => stepId === step.id) : -1;
  return {
    card,
    ...(mark >= 0 ? { staff: { position: mark + 1, total: marks.length } } : {}),
  };
}

/** Describe the card from the hold's own step. Pass no step for the generic card. */
export function describeWhiteboardHold(input: {
  sceneTitle: string | null | undefined;
  /** Retained for callers supplying the full program. Only the reached step is read. */
  program?: Pick<WhiteboardProgram, 'steps' | 'boardView'>;
  step?: Pick<WhiteboardProgramStep, 'id' | 'ops'> &
    Partial<Pick<WhiteboardProgramStep, 'sentences'>>;
}): WhiteboardHoldCard {
  const heading = whiteboardHoldHeading(input.sceneTitle);
  const { step } = input;
  if (!step) return { heading, hasInk: false, generic: true, inkIds: [], namedIds: [] };
  const inkIds: string[] = [];
  const named = new Set<string>();
  for (const op of step.ops) {
    if (op.op === 'refer') for (const id of op.ids) named.add(id);
    else if (op.op === 'spotlight' || op.op === 'laser' || op.op === 'transform')
      named.add(op.target);
    else if (op.op !== 'erase') inkIds.push(op.id);
  }
  for (const id of inkIds) named.delete(id);
  const asked = { id: step.id, ops: step.ops, sentences: step.sentences ?? [] };
  const question = heardQuestion(asked);
  return {
    heading,
    hasInk: inkIds.length > 0,
    generic: inkIds.length === 0,
    stepId: step.id,
    inkIds,
    namedIds: [...named],
    ...(question ? { question } : {}),
  };
}

/**
 * The card of a hold delivered under a signed cursor. The delivered program ends at the
 * hold's step, and only that verified cursor is read. A pause that leads the scene, or a
 * cursor that is no longer the pause's own, gets the generic card.
 */
export function signedWhiteboardHoldCard(input: {
  sceneTitle: string | null | undefined;
  leading: boolean;
  pause: { versionId: string; cursorVersion: number };
  delivered?: {
    versionId: string;
    cursorVersion: number;
    lastVisibleSentenceId: string;
    program: Pick<WhiteboardProgram, 'steps' | 'boardView'>;
  } | null;
}): WhiteboardHoldCard {
  const { delivered, pause } = input;
  const step =
    !input.leading &&
    delivered &&
    delivered.versionId === pause.versionId &&
    delivered.cursorVersion === pause.cursorVersion
      ? whiteboardHoldStep(delivered.program, delivered.lastVisibleSentenceId)
      : undefined;
  return describeWhiteboardHold({
    sceneTitle: input.sceneTitle,
    program: delivered?.program,
    step,
  });
}

/** A vertical span on the board, in the camera's own units. */
export interface WhiteboardHoldSpan {
  top: number;
  bottom: number;
}

export function unionHoldSpan(
  spans: readonly (WhiteboardHoldSpan | undefined)[],
): WhiteboardHoldSpan | undefined {
  let union: WhiteboardHoldSpan | undefined;
  for (const span of spans) {
    if (!span || !Number.isFinite(span.top) || !Number.isFinite(span.bottom)) continue;
    union = union
      ? { top: Math.min(union.top, span.top), bottom: Math.max(union.bottom, span.bottom) }
      : { ...span };
  }
  return union;
}

/**
 * What the camera frames during a hold. The question with its figure when both fit the
 * window that stays visible above the card; otherwise the step's own ink, and the learner
 * scrolls to the figure. Nothing is ever scaled.
 */
export function whiteboardHoldTarget(
  own: WhiteboardHoldSpan | undefined,
  named: WhiteboardHoldSpan | undefined,
  windowHeight: number,
): { span: WhiteboardHoldSpan; scope: 'question-and-figure' | 'question' } | null {
  if (!(windowHeight > 0)) return null;
  const all = unionHoldSpan([own, named]);
  if (all && all.bottom - all.top <= windowHeight) {
    return { span: all, scope: named && own ? 'question-and-figure' : 'question' };
  }
  return own ? { span: own, scope: 'question' } : null;
}

/** The side of the board window a hold card docks on. */
export type WhiteboardHoldDock = 'bottom' | 'top';

/**
 * The band of the board window a docked card takes away, in board units: from the card's
 * inner edge to the window's edge on the side it docks, so the gap between the card and
 * that edge counts too (ink there is not above the card). Measured in CSS pixels on the
 * real elements and converted with the window's own scale, so it is subtracted once. A
 * card outside the board covers nothing.
 */
export function holdOverlayUnits(
  board: { top: number; bottom: number } | null | undefined,
  card: { top: number; bottom: number } | null | undefined,
  windowUnits: number,
  dock: WhiteboardHoldDock = 'bottom',
): number {
  if (!board || !card) return 0;
  const height = board.bottom - board.top;
  if (!(height > 0) || !(windowUnits > 0)) return 0;
  const overlap = Math.min(board.bottom, card.bottom) - Math.max(board.top, card.top);
  if (!(overlap > 0)) return 0;
  const band =
    dock === 'top'
      ? Math.min(board.bottom, card.bottom) - board.top
      : board.bottom - Math.max(board.top, card.top);
  return Math.min(windowUnits, (band / height) * windowUnits);
}

/** What the host of a hold card needs from the board camera. */
export interface WhiteboardHoldCamera {
  hold(stepId: string | null | undefined, covered?: number, coveredAbove?: number): boolean;
  readonly holdDock: WhiteboardHoldDock;
  readonly viewHeight: number;
  watchHold(watcher: (() => void) | undefined): void;
  release(): void;
}

/**
 * Keep one hold's card and the board camera agreed on which side the card sits (review
 * fix CR-06; second review R2-08). The camera decides the side from what it has measured;
 * this tells the host, and measures the card again where it then is:
 * - `frame()` is for the host's own events (the hold opened, a resize, a rotation);
 * - when the camera frames the hold again by itself, on ink measured after the hold
 *   opened, the host is told at once, with no resize needed;
 * - after the card changes side it is measured there once more, after the next paint,
 *   and that second reading is not followed by a third.
 * `dispose()` ends it: nothing queued runs later, the camera's hold is released and the
 * card goes back below. It reads no step, no key and no timer, and resumes nothing.
 */
export function followWhiteboardHold(input: {
  camera: WhiteboardHoldCamera;
  stepId: string;
  /** The board window and the card, as laid out now. */
  board: () => { top: number; bottom: number } | null | undefined;
  card: () => { top: number; bottom: number } | null | undefined;
  /** Positioning parent. The panel has the same CSS inset on either edge. */
  container?: () => { top: number; bottom: number } | null | undefined;
  onDock?: (dock: WhiteboardHoldDock) => void;
  /** Run once after the next paint. Returns its cancel. */
  afterPaint: (run: () => void) => () => void;
}): { frame(): void; dispose(): void } {
  const { camera } = input;
  let live = true;
  // The side the host was last told, which is where the card is (or is moving to).
  let told: WhiteboardHoldDock = 'bottom';
  let cancelSettle: (() => void) | undefined;
  // A header or footer can sit outside the board. Keep each side's actual band
  // for this hold only. Until the first move use the same estimate on either side.
  let below: number | undefined;
  let above: number | undefined;
  const measure = () => {
    const board = input.board();
    const card = input.card();
    const parent = input.container?.();
    if (parent && card) {
      // Reflect the measured card in its own positioning parent, not in the
      // board. Recompute on resize so a previous orientation never sets the band.
      const sum = parent.top + parent.bottom;
      const opposite = { top: sum - card.bottom, bottom: sum - card.top };
      if (told === 'bottom') above = holdOverlayUnits(board, opposite, camera.viewHeight, 'top');
      else below = holdOverlayUnits(board, opposite, camera.viewHeight, 'bottom');
    }
    const band = holdOverlayUnits(board, card, camera.viewHeight, told);
    if (told === 'bottom') below = band;
    else above = band;
    return camera.hold(input.stepId, below ?? band, above ?? band) ? camera.holdDock : 'bottom';
  };
  const tell = (dock: WhiteboardHoldDock, settle: boolean) => {
    if (dock === told) return;
    told = dock;
    input.onDock?.(dock);
    cancelSettle?.();
    cancelSettle = undefined;
    if (!settle) return;
    cancelSettle = input.afterPaint(() => {
      cancelSettle = undefined;
      if (live) tell(measure(), false);
    });
  };
  camera.watchHold(() => {
    if (live) tell(camera.holdDock, true);
  });
  return {
    frame() {
      if (live) tell(measure(), true);
    },
    dispose() {
      if (!live) return;
      live = false;
      cancelSettle?.();
      cancelSettle = undefined;
      camera.release();
      if (told !== 'bottom') input.onDock?.('bottom');
      told = 'bottom';
    },
  };
}

/**
 * A display-only clock for the time a learner has spent on a hold. It counts while the
 * page is visible and stops in the background. It never resumes playback, submits
 * anything or reaches a server.
 */
export function createHoldElapsedClock(now: () => number) {
  let startedAt: number | null = now();
  let banked = 0;
  return {
    seconds: () =>
      Math.max(0, Math.floor((banked + (startedAt === null ? 0 : now() - startedAt)) / 1000)),
    pause() {
      if (startedAt === null) return;
      banked += now() - startedAt;
      startedAt = null;
    },
    resume() {
      if (startedAt === null) startedAt = now();
    },
  };
}

/**
 * A display-only reading of the time an automatic pause has left (review fix CR-10). The
 * pause's owner ends it; this never does. The deadline is taken from what the owner says
 * is left, and is moved only when the owner says something new: another value for the
 * same presentation (a corrected time) or another presentation (a new cursor that
 * reuses the pause's id, a remount). A late or missing tick never changes the reading,
 * because it is always computed from the clock.
 */
export function createHoldRemainingClock(now: () => number) {
  let presentation: string | undefined;
  let given: number | undefined;
  let endsAt = now();
  return {
    set(nextPresentation: string, remainingMs: number) {
      if (nextPresentation === presentation && remainingMs === given) return;
      presentation = nextPresentation;
      given = remainingMs;
      endsAt = now() + (Number.isFinite(remainingMs) ? Math.max(0, remainingMs) : 0);
    },
    seconds: () => Math.max(0, Math.ceil((endsAt - now()) / 1000)),
  };
}

/** `m:ss`, in the digits the caller's locale formatter gives. */
export function formatHoldTime(totalSeconds: number): string {
  const safe = Number.isFinite(totalSeconds) ? Math.max(0, Math.floor(totalSeconds)) : 0;
  return Math.floor(safe / 60) + ':' + String(safe % 60).padStart(2, '0');
}

/**
 * Whether the time on the card should be labelled as this session's only: the page was
 * reloaded or restored from history, and this is the first hold it presents. Nothing is
 * stored: an earlier session's time is simply unknown.
 */
export function holdTimeIsSessionOnly(
  navigationType: string | null | undefined,
  firstHoldSinceLoad: boolean,
): boolean {
  return firstHoldSinceLoad && (navigationType === 'reload' || navigationType === 'back_forward');
}
