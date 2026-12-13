import type { SceneOutline } from '@openmaic/generation';

type DependencyOutline = Pick<SceneOutline, 'id' | 'type' | 'predecessorEpisodeIds'>;

export const WHITEBOARD_EPISODE_DEPENDENCY_INVALID = 'WHITEBOARD_EPISODE_DEPENDENCY_INVALID';

export type WhiteboardEpisodeDependencyIssue =
  | 'missing_episode_id'
  | 'duplicate_episode_id'
  | 'invalid_predecessor_ids'
  | 'duplicate_predecessor'
  | 'unknown_predecessor'
  | 'self_predecessor'
  | 'forward_predecessor'
  | 'unknown_changed_episode';

export class WhiteboardEpisodeDependencyError extends Error {
  readonly code = WHITEBOARD_EPISODE_DEPENDENCY_INVALID;

  constructor(
    readonly issue: WhiteboardEpisodeDependencyIssue,
    readonly episodeId: string | undefined,
    readonly predecessorId?: string,
  ) {
    super(
      `${WHITEBOARD_EPISODE_DEPENDENCY_INVALID}: ${issue} for episode ${JSON.stringify(episodeId) ?? '(missing ID)'}${
        predecessorId === undefined ? '' : ` at predecessor ${JSON.stringify(predecessorId)}`
      }`,
    );
    this.name = 'WhiteboardEpisodeDependencyError';
  }
}

export interface WhiteboardEpisodeDependencyGraph {
  /** Native outline IDs in plan-array order. Use this order to fold the generated board. */
  readonly authoredEpisodeIds: readonly string[];
  /** Direct board-state dependencies, ordered as their episodes appear in the plan. */
  readonly predecessorsByEpisodeId: ReadonlyMap<string, readonly string[]>;
  /**
   * Dependency levels, with authored order among episodes at the same level.
   * These are candidates for parallel generation. The writer still needs
   * stable input snapshots and must establish that writes cannot conflict.
   */
  readonly eligibleBatches: readonly (readonly string[])[];
}

/**
 * Validate the native plan before any episode is written. Each outline ID
 * becomes its C1 program's episodeId. Quizzes and other scenes neither
 * contribute board state nor satisfy a predecessor reference.
 */
export function buildEpisodeDependencyGraph(
  outlines: readonly DependencyOutline[],
): WhiteboardEpisodeDependencyGraph {
  const episodes = outlines.filter((outline) => outline.type === 'whiteboard-episode');
  const idCounts = new Map<string, number>();
  for (const { id } of outlines) {
    idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
  }

  const authoredEpisodeIds: string[] = [];
  const positionById = new Map<string, number>();
  for (const [index, { id }] of episodes.entries()) {
    if (typeof id !== 'string' || !id.trim()) {
      throw new WhiteboardEpisodeDependencyError('missing_episode_id', undefined);
    }
    if (idCounts.get(id) !== 1) {
      throw new WhiteboardEpisodeDependencyError('duplicate_episode_id', id);
    }
    authoredEpisodeIds.push(id);
    positionById.set(id, index);
  }

  const predecessorsByEpisodeId = new Map<string, readonly string[]>();
  const eligibleBatches: string[][] = [];
  const levelById = new Map<string, number>();
  for (const [index, { id, predecessorEpisodeIds }] of episodes.entries()) {
    if (!Array.isArray(predecessorEpisodeIds)) {
      throw new WhiteboardEpisodeDependencyError('invalid_predecessor_ids', id);
    }
    const predecessorPositions = new Map<string, number>();
    let level = 0;
    for (const predecessorId of predecessorEpisodeIds) {
      if (typeof predecessorId !== 'string' || !predecessorId.trim()) {
        throw new WhiteboardEpisodeDependencyError('invalid_predecessor_ids', id);
      }
      if (predecessorPositions.has(predecessorId)) {
        throw new WhiteboardEpisodeDependencyError('duplicate_predecessor', id, predecessorId);
      }

      const position = positionById.get(predecessorId);
      if (position === undefined) {
        throw new WhiteboardEpisodeDependencyError('unknown_predecessor', id, predecessorId);
      }
      if (position === index) {
        throw new WhiteboardEpisodeDependencyError('self_predecessor', id, predecessorId);
      }
      if (position > index) {
        throw new WhiteboardEpisodeDependencyError('forward_predecessor', id, predecessorId);
      }
      predecessorPositions.set(predecessorId, position);
      level = Math.max(level, levelById.get(predecessorId)! + 1);
    }
    const predecessors = [...predecessorPositions]
      .sort((left, right) => left[1] - right[1])
      .map(([predecessorId]) => predecessorId);
    predecessorsByEpisodeId.set(id, predecessors);
    levelById.set(id, level);
    (eligibleBatches[level] ??= []).push(id);
  }

  return { authoredEpisodeIds, predecessorsByEpisodeId, eligibleBatches };
}

/** Return transitive dependents of changed episodes, excluding the changed IDs. */
export function downstreamEpisodeIds(
  graph: WhiteboardEpisodeDependencyGraph,
  changedEpisodeIds: readonly string[],
): readonly string[] {
  const affected = new Set(changedEpisodeIds);
  for (const id of affected) {
    if (!graph.predecessorsByEpisodeId.has(id)) {
      throw new WhiteboardEpisodeDependencyError('unknown_changed_episode', id);
    }
  }

  const downstream: string[] = [];
  for (const id of graph.authoredEpisodeIds) {
    if (affected.has(id)) continue;
    if (
      graph.predecessorsByEpisodeId.get(id)!.some((predecessorId) => affected.has(predecessorId))
    ) {
      affected.add(id);
      downstream.push(id);
    }
  }
  return downstream;
}

/**
 * A wave reads one committed board snapshot. Only take a contiguous prefix:
 * a quiz, retained scene or pending prerequisite changes the teaching context.
 * The semaphore controls concurrency independently of wave membership.
 */
export function readyWhiteboardWave(
  graph: WhiteboardEpisodeDependencyGraph,
  outlines: readonly Pick<SceneOutline, 'id' | 'type'>[],
  first: number,
  committed: ReadonlySet<string>,
  retained: ReadonlyMap<string, unknown>,
): number[] {
  const indices: number[] = [];
  for (let i = first; i < outlines.length; i++) {
    const outline = outlines[i]!;
    if (outline.type !== 'whiteboard-episode' || retained.has(outline.id)) break;
    const required = graph.predecessorsByEpisodeId.get(outline.id);
    if (!required || !required.every((id) => committed.has(id))) break;
    indices.push(i);
  }
  return indices;
}
