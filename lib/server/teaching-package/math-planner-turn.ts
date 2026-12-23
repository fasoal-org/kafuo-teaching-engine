/**
 * When a saved board that stops for the learner may be written again.
 *
 * The native edit leaves such a board as it is, because nothing there can tell what the stop
 * is for. In a mathematics Planner V3 lesson the plan's own record can: where it owes the
 * learner a turn on that board, a new board may take the whole place of the old one, and has to
 * prove its own turn. A stop the plan does not owe is judged by nobody, so its board stays.
 *
 * The regeneration acts on it, and Submit may promise no more than it.
 */
import type { PlannerDefect } from '@/lib/server/teaching-package/math-planner-delivery';
import type { AppScene } from '@/lib/types/stage';

/** The defects of the lesson with these live Scenes (`readPlannerJudge`). */
type DefectsOf = (scenes: readonly AppScene[]) => PlannerDefect[];

const planIdOf = (scene: AppScene) => scene.outlineId ?? scene.id;

export const hasStop = (scene: AppScene) =>
  scene.actions?.some(({ type }) => type !== 'speech') === true;

/** The board as it would play straight through. */
export const withoutStops = (scene: AppScene): AppScene => ({
  ...scene,
  actions: scene.actions?.filter(({ type }) => type === 'speech'),
});

/** The defects of the whole lesson with this Scene in its place. */
const defectsAmong = (defectsOf: DefectsOf, scenes: readonly AppScene[], board: AppScene) =>
  defectsOf(scenes.map((scene) => (scene.id === board.id ? board : scene)));
/** Those of them that are on this Scene. */
const defectsWith = (defectsOf: DefectsOf, scenes: readonly AppScene[], board: AppScene) =>
  defectsAmong(defectsOf, scenes, board).filter(({ outlineId }) => outlineId === planIdOf(board));

/** Whether the lesson would miss a turn on this board that writing the board again brings. */
const owesTurn = (defectsOf: DefectsOf, scenes: readonly AppScene[], board: AppScene) =>
  defectsWith(defectsOf, scenes, withoutStops(board)).some(
    ({ code, rewriteOutlineId }) =>
      code === 'EMBEDDED_CHECK_NOT_HELD' && rewriteOutlineId === planIdOf(board),
  );

/** Whether a new writing may take the place of this Scene, the stops of a board included. */
export const isReplaceable = (
  defectsOf: DefectsOf,
  scenes: readonly AppScene[],
  scene: AppScene,
): boolean =>
  scene.type !== 'whiteboard-episode' || !hasStop(scene) || owesTurn(defectsOf, scenes, scene);

/** What a turn has when it is not known to be the book's own check, or is known not to be. */
const UNSURE_TURN: ReadonlySet<string> = new Set([
  'PRINTED_CHECK_NOT_PROVED',
  'EMBEDDED_CHECK_NOT_HELD',
]);

/**
 * The checks asked later whose answer this new Scene gives away. The fault stands on the later
 * episode, but only a new writing of this Scene settles it, so one that still tells is refused
 * whatever kind of Scene it is, also when the old one told too.
 */
export const stillTells = (
  defectsOf: DefectsOf,
  scenes: readonly AppScene[],
  scene: AppScene,
): PlannerDefect[] =>
  defectsAmong(defectsOf, scenes, scene).filter(
    ({ blocking, code, revealedIn }) =>
      blocking && code === 'EMBEDDED_CHECK_NOT_HELD' && revealedIn?.outlineId === planIdOf(scene),
  );

/**
 * What keeps a new board from the place of one that gave a turn: every fault a new writing
 * settles, also one the old board had. A turn that nothing proves never takes the place of one
 * that was proved. In the place of one that was not, it is no worse, and a person is told.
 */
export const faultsInPlace = (
  defectsOf: DefectsOf,
  /** The lesson with the old board in it. */
  scenes: readonly AppScene[],
  board: AppScene,
): PlannerDefect[] => {
  const old = scenes.find(({ id }) => id === board.id);
  const wasProved =
    old === undefined ||
    !defectsWith(defectsOf, scenes, old).some(({ code }) => UNSURE_TURN.has(code));
  const id = planIdOf(board);
  return [
    ...stillTells(defectsOf, scenes, board),
    ...defectsAmong(defectsOf, scenes, board).filter(
      ({ outlineId, blocking, code, rewriteOutlineId }) =>
        outlineId === id &&
        ((code === 'PRINTED_CHECK_NOT_PROVED' && wasProved) ||
          (blocking && rewriteOutlineId === id)),
    ),
  ];
};
