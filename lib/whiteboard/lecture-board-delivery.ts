/**
 * Learner reads and video export without the lecture board (whiteboard plan rev 4 §5.8,
 * owner D-5, 18 Nov 2026). A board lesson is one narration that also stands alone: a
 * LEARNER grant and the video export read every scene with its `wb_*` Actions removed,
 * and nothing else is rewritten (speech ids, text and audio stay as stored). Editor
 * grants read the Stage unchanged.
 *
 * Pure and dependency-free on purpose: the server persistence route and the browser
 * video export both import it, so it must never import server-only code.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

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

/** A documents GET body (a whole document, or one scene) read as a learner reads it. */
export function withoutLectureBoardDelivery(payload: unknown): unknown {
  if (!isRecord(payload)) return payload;
  if (!Array.isArray(payload.scenes)) return withoutLectureBoard(payload);
  const scenes = payload.scenes.map((scene) =>
    isRecord(scene) ? withoutLectureBoard(scene) : scene,
  );
  return scenes.every((scene, index) => scene === (payload.scenes as unknown[])[index])
    ? payload
    : { ...payload, scenes };
}
