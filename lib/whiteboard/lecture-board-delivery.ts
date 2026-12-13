/**
 * Learner reads and video export without the lecture board (whiteboard plan rev 4 §5.8,
 * owner D-5, 18 Nov 2026). A board lesson is one narration that also stands alone: a
 * LEARNER grant and the video export read every scene with its `wb_*` Actions removed,
 * and nothing else is rewritten (speech ids, text and audio stay as stored). Editor
 * grants read the Stage unchanged.
 *
 * Pure and dependency-free on purpose: the server persistence route and the browser
 * video export both import it, so it must never import server-only code.
 *
 * Vertical expandable whiteboard, plan §4.10 (Staff Preview delivery): the strip has two
 * steps. Step one removes the reviewer-facing verdict (`visualValidation`) and is taken for
 * EVERY learner read. Step two removes the `wb_*` Actions and is skipped for exactly one
 * read, the one the server's delivery predicate names (`lectureBoardDeliveryFor`).
 * {@link withoutLectureBoard} still takes both steps at once, as it always did: the video
 * export and every other learner read are unchanged.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The capability a client declares (`x-kafuo-client-capabilities`) when it can play a
 * lecture board. It states what a client can do and authorizes nothing: without the staff
 * preview audience, the g5.v16 model and a successful grant evaluation, a caller that sends
 * it receives exactly the read it received before.
 */
export const LECTURE_BOARD_CAPABILITY = 'lecture_board_v1';

/**
 * The response header of a learner read that the delivery predicate allows to carry the
 * lecture board, and its one value. It names the player runtime the session uses; it
 * carries no board state and is never stored.
 */
export const LECTURE_BOARD_RUNTIME_HEADER = 'x-kafuo-lecture-board-runtime';
export const EXPANDABLE_LECTURE_BOARD_RUNTIME = 'expandable';

const isBoardAction = (action: unknown): boolean =>
  isRecord(action) && typeof action.type === 'string' && action.type.startsWith('wb_');

/**
 * The scene with every `wb_*` Action removed and without the reviewer-facing board verdict
 * (`visualValidation`, GTP DG4-L1; owner d-12); the SAME object when it holds neither.
 */
export function withoutLectureBoard<T extends { actions?: unknown }>(scene: T): T {
  const actions = scene.actions;
  const hasBoard = Array.isArray(actions) && actions.some(isBoardAction);
  const hasVerdict = isRecord(scene) && 'visualValidation' in scene;
  if (!hasBoard && !hasVerdict) return scene;
  const copy: Record<string, unknown> = { ...scene };
  if (hasVerdict) delete copy.visualValidation;
  if (hasBoard) {
    copy.actions = (actions as unknown[]).filter((action) => !isBoardAction(action));
  }
  return copy as T;
}

/**
 * Step one alone: the scene without the reviewer-facing board verdict (`visualValidation`),
 * its `wb_*` Actions kept as stored; the SAME object when it holds no verdict.
 */
export function withoutVisualValidation<T extends { actions?: unknown }>(scene: T): T {
  if (!isRecord(scene) || !('visualValidation' in scene)) return scene;
  const copy: Record<string, unknown> = { ...scene };
  delete copy.visualValidation;
  return copy as T;
}

/** A documents GET body (a whole document, or one scene) with `strip` taken on each scene. */
function deliveredWith(
  payload: unknown,
  strip: (scene: Record<string, unknown>) => Record<string, unknown>,
): unknown {
  if (!isRecord(payload)) return payload;
  if (!Array.isArray(payload.scenes)) return strip(payload);
  const scenes = payload.scenes.map((scene) => (isRecord(scene) ? strip(scene) : scene));
  return scenes.every((scene, index) => scene === (payload.scenes as unknown[])[index])
    ? payload
    : { ...payload, scenes };
}

/** A documents GET body (a whole document, or one scene) read as a learner reads it. */
export function withoutLectureBoardDelivery(payload: unknown): unknown {
  return deliveredWith(payload, withoutLectureBoard);
}

/**
 * A documents GET body (a whole document, or one scene) as the ONE learner read that may
 * carry the lecture board receives it: no `visualValidation`, every `wb_*` Action as stored.
 */
export function withoutVisualValidationDelivery(payload: unknown): unknown {
  return deliveredWith(payload, withoutVisualValidation);
}
