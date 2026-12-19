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
  return program.steps.find((step) => step.sentences.at(-1)?.id === lastSentenceId);
}

/** Describe the card from the hold's own step. Pass no step for the generic card. */
export function describeWhiteboardHold(input: {
  sceneTitle: string | null | undefined;
  step?: Pick<WhiteboardProgramStep, 'id' | 'ops'>;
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
  return {
    heading,
    hasInk: inkIds.length > 0,
    generic: inkIds.length === 0,
    stepId: step.id,
    inkIds,
    namedIds: [...named],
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
    program: Pick<WhiteboardProgram, 'steps'>;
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
  return describeWhiteboardHold({ sceneTitle: input.sceneTitle, step });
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

/**
 * The part of the board window a docked card covers, in board units. The overlap is
 * measured in CSS pixels on the real elements and converted with the window's own
 * scale, so it is subtracted once. A card outside the board covers nothing.
 */
export function holdOverlayUnits(
  board: { top: number; bottom: number } | null | undefined,
  card: { top: number; bottom: number } | null | undefined,
  windowUnits: number,
): number {
  if (!board || !card) return 0;
  const height = board.bottom - board.top;
  if (!(height > 0) || !(windowUnits > 0)) return 0;
  const overlap = Math.min(board.bottom, card.bottom) - Math.max(board.top, card.top);
  if (!(overlap > 0)) return 0;
  return Math.min(windowUnits, (overlap / height) * windowUnits);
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
