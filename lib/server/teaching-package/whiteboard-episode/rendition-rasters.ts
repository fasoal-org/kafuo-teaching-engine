import type { Queryable } from '@openmaic/storage/document/pg';
import type { WhiteboardProgram } from '@openmaic/dsl';
import type { AppScene } from '@/lib/types/stage';
import { sha256Canonical } from '@/lib/whiteboard/runtime/validate';
import {
  parseWhiteboardHostMessage,
  whiteboardHostMessage,
  type WhiteboardBridgeEpisode,
  type WhiteboardBridgeOp,
  type WhiteboardBridgeRaster,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import { visibleBoardLinks } from './visible-links';
import { visibleBoardView } from './board-view';
import { selectWhiteboardRasters } from './learner-rasters';
import { markIds } from './pen-members';

interface SourceEpisode {
  readonly id: string;
  readonly episode: WhiteboardBridgeEpisode;
}

export function whiteboardProgramHasRaster({ program }: WhiteboardBridgeEpisode) {
  return program.steps.some(({ ops }) => ops.some(({ op }) => op === 'image'));
}

/** Resolve exact source media only for the caller's already authorized Stage prefix. */
export async function readRenditionRasterDelivery(
  pool: Queryable,
  stageId: string,
  runtimeSha256: string,
  scenes: readonly AppScene[],
  source: readonly SourceEpisode[],
  mode: 'exact' | 'preview' = 'exact',
) {
  const current = source.at(-1);
  if (!current) return null;
  const programs = new Map(source.map(({ id, episode }) => [id, episode.program]));
  const { rasters: approved, overflow } = await selectWhiteboardRasters(
    pool,
    stageId,
    runtimeSha256,
    scenes,
    programs,
    { currentSceneId: current.id },
  );
  const imageRefs = new Map<string, Map<string, string>>();
  const episodes: WhiteboardBridgeEpisode[] = [];
  const omitted = new Set<string>();
  const currentOpIndices = new Map<string, number[]>();
  for (const { id, episode } of source) {
    const assets = approved.get(id);
    const rasters = new Map<string, WhiteboardBridgeRaster>();
    const sceneRefs = new Map<string, string>();
    const steps = [];
    const keptOps = new Map<string, number[]>();
    for (const step of episode.program.steps) {
      const ops: WhiteboardBridgeOp[] = [];
      const indices: number[] = [];
      for (const [index, op] of step.ops.entries()) {
        const keep = (drawing: WhiteboardBridgeOp) => {
          indices.push(index);
          ops.push(drawing);
        };
        if (op.op === 'image') {
          const raster = assets?.get(op.src);
          if (!raster) {
            const visible = overflow.get(id)?.get(op.src);
            // Preview may mirror the learner's bounded history. A published
            // proof can lose only images already erased before this board.
            if (visible === undefined || (visible && mode !== 'preview')) return null;
            omitted.add(op.id);
            continue;
          }
          rasters.set(raster.ref, raster);
          sceneRefs.set(op.src, raster.ref);
          omitted.delete(op.id);
          keep({ ...op, src: raster.ref });
          continue;
        }
        // Keep the learner's drawing and discard any dangling dependencies.
        // An exact proof must never drop a current instruction.
        if (op.op === 'mark' && markIds(op).some((k) => omitted.has(k))) {
          if (id === current.id && mode !== 'preview') return null;
          omitted.add(op.id);
          continue;
        }
        if ('target' in op && typeof op.target === 'string' && omitted.has(op.target)) {
          if (id === current.id && mode !== 'preview') return null;
          continue;
        }
        if (op.op === 'connector' && (omitted.has(op.from) || omitted.has(op.to))) {
          if (mode !== 'preview') return null;
          omitted.add(op.id);
          continue;
        }
        if ('ids' in op && op.ids.some((ref) => omitted.has(ref))) {
          if (id === current.id && mode !== 'preview') return null;
          const ids = op.ids.filter((ref) => !omitted.has(ref));
          if (ids.length) keep({ ...op, ids });
          continue;
        }
        if ('id' in op) omitted.delete(op.id);
        keep(op);
      }
      if (id === current.id && ops.length !== step.ops.length)
        currentOpIndices.set(step.id, indices);
      keptOps.set(step.id, indices);
      steps.push({ ...step, ops });
    }
    if (sceneRefs.size) imageRefs.set(id, sceneRefs);
    episodes.push({
      ...episode,
      program: {
        ...episode.program,
        steps,
        ...(episode.program.boardLinks && {
          boardLinks: visibleBoardLinks(episode.program, steps),
        }),
        ...(episode.program.boardView &&
          (visibleBoardView(
            episode.program as unknown as WhiteboardProgram,
            steps as unknown as WhiteboardProgram['steps'],
            keptOps,
            undefined,
            'raster',
          ) as Pick<WhiteboardBridgeEpisode['program'], 'boardView' | 'boardLayouts'>)),
      },
      ...(rasters.size && { rasters: [...rasters.values()] }),
    });
  }
  const load = parseWhiteboardHostMessage(whiteboardHostMessage('load', { episodes }));
  return load?.kind === 'load' ? { episodes: load.episodes, imageRefs, currentOpIndices } : null;
}

/** Bind the visible drawing and only the source assets used up to this exact step. */
export function whiteboardRenditionRasterStepDigest(
  episodes: readonly WhiteboardBridgeEpisode[],
  stepCount: number,
) {
  return sha256Canonical(
    episodes.map(({ episodeId, program, rasters }, index) => {
      const selected =
        index === episodes.length - 1 ? program.steps.slice(0, stepCount) : program.steps;
      const references = new Set(
        selected.flatMap(({ ops }) => ops.flatMap((op) => (op.op === 'image' ? [op.src] : []))),
      );
      return {
        episodeId,
        steps: selected.map(({ id, ops }) => ({
          id,
          ops: ops.map(({ cue: _cue, ...drawing }) => drawing),
        })),
        rasters: (rasters ?? [])
          .filter(({ ref }) => references.has(ref))
          .map(({ ref, mime, sha256 }) => ({ ref, mime, sha256 })),
      };
    }),
  );
}
