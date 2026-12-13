/**
 * GTP DG4-WP3 T3 / WP4 T1, T3: the scene-scoped lecture marks — `annotate` marks and
 * `reveal`ed elements — as a pure function of a scene's action list, so live playback, a
 * jump, a replay and a reload all reach the same state from the same prefix.
 *
 * - Every element named by any `reveal` of the scene starts hidden at playback; it shows
 *   once a `reveal` naming it has played.
 * - An `annotate` mark lives from the moment it plays until the scene ends (or the
 *   playback is reset). Marks are drawn in a lecture-owned overlay; the slide's elements
 *   are never changed, so a scene without marks renders exactly as before.
 * - GTP fix-plan V1.1 E1: an `annotate` or `reveal` with `until` (a later action id) ends
 *   when that action starts; a reveal's elements are then hidden again unless another
 *   active reveal names them.
 *
 * Pure (imports only `@openmaic/dsl` types).
 */
import type { Action, AnnotateAction } from '@openmaic/dsl';

export function isLectureMarkAction(action: { type?: unknown } | null | undefined): boolean {
  return action?.type === 'annotate' || action?.type === 'reveal';
}

function revealIdsOf(action: Action): string[] {
  if (action.type !== 'reveal' || !Array.isArray(action.elementIds)) return [];
  return action.elementIds.filter((id): id is string => typeof id === 'string' && id !== '');
}

/** Every element a scene reveals, in order of first appearance (each once). */
export function revealTargetsOf(actions: readonly Action[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const action of actions) {
    for (const id of revealIdsOf(action)) {
      if (!seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
  }
  return out;
}

export interface LectureMarksState {
  revealedElementIds: string[];
  annotations: AnnotateAction[];
}

/**
 * GTP fix-plan V1.1 E1: the index of the action a mark's `until` names, when that action is
 * later in the same list; `-1` otherwise (no `until`, or one naming no later action: the mark
 * then lives to the scene end, today's behaviour).
 */
function untilIndexOf(actions: readonly Action[], index: number): number {
  const until = (actions[index] as { until?: unknown }).until;
  if (typeof until !== 'string' || until === '') return -1;
  for (let i = index + 1; i < actions.length; i++) if (actions[i]!.id === until) return i;
  return -1;
}

/** Whether `action` ends a mark of `actions` (some `annotate` / `reveal` names it in `until`). */
export function endsLectureMark(actions: readonly Action[], index: number): boolean {
  for (let i = 0; i < index; i++) {
    if (isLectureMarkAction(actions[i]) && untilIndexOf(actions, i) === index) return true;
  }
  return false;
}

/**
 * The marks on screen when playback stands at `index` (the actions before it have played;
 * the action at `index` is the one starting).
 *
 * E1: the mark store removes a mark at the cursor of its `until` action (plan §5 E1): that
 * action ends the mark as it starts, before its own mark plays. So a mark shows from the
 * cursor after it up to the one before its `until` action. A reveal's elements are hidden
 * again when it ends, unless another reveal still active names them; the revealed order is
 * the order of first appearance. A jump or reload to the `until` action never flashes the
 * ended mark.
 *
 * GTP fix-plan V1.1 F4-review m3: `untilPending` — the action at `index` has NOT started yet
 * (a released scene adopted while its activity is open): a mark whose `until` names it is
 * still on screen; the next step ends it as that action starts (`endLectureMarksAt`).
 */
export function lectureMarksBefore(
  actions: readonly Action[],
  index: number,
  options: { untilPending?: boolean } = {},
): LectureMarksState {
  const end = Math.max(0, Math.min(index, actions.length));
  const active: number[] = [];
  for (let i = 0; i < end; i++) {
    if (isLectureMarkAction(actions[i])) active.push(i);
  }
  return marksOf(
    actions,
    active.filter((i) => {
      const until = untilIndexOf(actions, i);
      return until < 0 || until > index || (options.untilPending === true && until === index);
    }),
  );
}

function marksOf(actions: readonly Action[], active: readonly number[]): LectureMarksState {
  const revealed: string[] = [];
  const seen = new Set<string>();
  const annotations: AnnotateAction[] = [];
  for (const i of active) {
    const action = actions[i]!;
    if (action.type === 'annotate') annotations.push(action);
    for (const id of revealIdsOf(action)) {
      if (!seen.has(id)) {
        seen.add(id);
        revealed.push(id);
      }
    }
  }
  return { revealedElementIds: revealed, annotations };
}

/**
 * The elements to hide on the playback canvas: the scene's reveal targets that have not
 * been revealed. Empty for every scene without a `reveal` (today's rendering).
 */
export function hiddenElementIdsFor(
  actions: readonly Action[],
  revealedElementIds: readonly string[],
): string[] {
  const targets = revealTargetsOf(actions);
  if (targets.length === 0) return [];
  const revealed = new Set(revealedElementIds);
  return targets.filter((id) => !revealed.has(id));
}
