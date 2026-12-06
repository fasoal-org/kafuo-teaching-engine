/**
 * GTP DG4-WP3 T3 / WP4 T1, T3: the live lecture marks of the playing scene — `annotate`
 * marks and `reveal`ed elements — kept apart from the canvas store's effects on purpose:
 * `clearAllEffects()` (a spotlight or laser timing out) must never wipe a scene's marks.
 *
 * Keyed by scene id: marks of another scene never apply. Every write is a no-op when it
 * would not change anything, so a scene without marks never touches this store (today's
 * rendering and re-render count stay as before).
 *
 * The state is always derivable from the scene's action prefix (`lectureMarksBefore`), so
 * a jump, a replay or a reload restores exactly what live playback had built.
 */
import { create } from 'zustand';
import type { Action, AnnotateAction, RevealAction } from '@openmaic/dsl';
import {
  endsLectureMark,
  lectureMarksBefore,
  type LectureMarksState,
} from '@/lib/choreography/lecture-marks';

interface LectureMarksStore extends LectureMarksState {
  sceneId: string | null;
}

const EMPTY: LectureMarksStore = { sceneId: null, revealedElementIds: [], annotations: [] };

export const useLectureMarksStore = create<LectureMarksStore>(() => EMPTY);

function isEmpty(state: LectureMarksState): boolean {
  return state.revealedElementIds.length === 0 && state.annotations.length === 0;
}

/** A played `annotate` / `reveal` of scene `sceneId`. */
export function applyLectureMark(sceneId: string, action: AnnotateAction | RevealAction): void {
  const current = useLectureMarksStore.getState();
  const base = current.sceneId === sceneId ? current : { ...EMPTY, sceneId };
  if (action.type === 'annotate') {
    useLectureMarksStore.setState({
      sceneId,
      revealedElementIds: base.revealedElementIds,
      annotations: [...base.annotations, action],
    });
    return;
  }
  const add = (Array.isArray(action.elementIds) ? action.elementIds : []).filter(
    (id) => typeof id === 'string' && id !== '' && !base.revealedElementIds.includes(id),
  );
  if (add.length === 0 && current.sceneId === sceneId) return;
  useLectureMarksStore.setState({
    sceneId,
    revealedElementIds: [...base.revealedElementIds, ...add],
    annotations: base.annotations,
  });
}

/**
 * The marks of scene `sceneId` when playback stands at `index` (jump, replay, reload).
 * F4-review m3: `untilPending` keeps a mark whose `until` is the not-yet-started action at
 * `index` (`lectureMarksBefore`).
 */
export function restoreLectureMarksAt(
  sceneId: string | null | undefined,
  actions: readonly Action[],
  index: number,
  options: { untilPending?: boolean } = {},
): void {
  const next = lectureMarksBefore(actions, index, options);
  const current = useLectureMarksStore.getState();
  if (isEmpty(next) && isEmpty(current)) return;
  useLectureMarksStore.setState({ sceneId: sceneId ?? null, ...next });
}

/**
 * GTP fix-plan V1.1 E1: the action at `index` of scene `sceneId` starts; the marks whose
 * `until` names it end (a reveal's elements are hidden again unless another active reveal
 * still shows them): the prefix state at that cursor; the action's own mark plays next. A
 * no-op unless some mark of the scene names that action.
 */
export function endLectureMarksAt(
  sceneId: string,
  actions: readonly Action[],
  index: number,
): void {
  if (!endsLectureMark(actions, index)) return;
  useLectureMarksStore.setState({ sceneId, ...lectureMarksBefore(actions, index) });
}

/** Drop every mark (a scene starts from its beginning, or the playback is reset). */
export function resetLectureMarks(): void {
  const current = useLectureMarksStore.getState();
  if (current.sceneId === null && isEmpty(current)) return;
  useLectureMarksStore.setState(EMPTY);
}

/** The marks that apply to scene `sceneId` (empty for any other scene). */
export function lectureMarksFor(
  state: LectureMarksStore,
  sceneId: string | null | undefined,
): LectureMarksState {
  return state.sceneId !== null && state.sceneId === sceneId
    ? state
    : { revealedElementIds: EMPTY.revealedElementIds, annotations: EMPTY.annotations };
}
