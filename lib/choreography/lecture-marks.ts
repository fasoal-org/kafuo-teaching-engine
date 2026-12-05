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

/** The marks on screen when playback stands at `index` (the actions before it have played). */
export function lectureMarksBefore(actions: readonly Action[], index: number): LectureMarksState {
  const revealed: string[] = [];
  const seen = new Set<string>();
  const annotations: AnnotateAction[] = [];
  const end = Math.max(0, Math.min(index, actions.length));
  for (let i = 0; i < end; i++) {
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
