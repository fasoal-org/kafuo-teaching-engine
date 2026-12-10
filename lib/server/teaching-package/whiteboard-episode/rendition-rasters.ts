import type { Queryable } from '@openmaic/storage/document/pg';
import type { AppScene } from '@/lib/types/stage';
import { sha256Canonical } from '@/lib/whiteboard/runtime/validate';
import {
  parseWhiteboardHostMessage,
  whiteboardHostMessage,
  type WhiteboardBridgeEpisode,
  type WhiteboardBridgeRaster,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import { readLearnerRasters } from './learner-rasters';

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
) {
  const programs = new Map(source.map(({ id, episode }) => [id, episode.program]));
  const approved = await readLearnerRasters(pool, stageId, runtimeSha256, scenes, programs);
  const imageRefs = new Map<string, Map<string, string>>();
  const episodes: WhiteboardBridgeEpisode[] = [];
  for (const { id, episode } of source) {
    const assets = approved.get(id);
    const rasters = new Map<string, WhiteboardBridgeRaster>();
    const sceneRefs = new Map<string, string>();
    for (const { ops } of episode.program.steps) {
      for (const op of ops) {
        if (op.op !== 'image') continue;
        const raster = assets?.get(op.src);
        if (!raster) return null;
        rasters.set(raster.ref, raster);
        sceneRefs.set(op.src, raster.ref);
      }
    }
    if (!rasters.size) {
      episodes.push(episode);
      continue;
    }
    imageRefs.set(id, sceneRefs);
    episodes.push({
      ...episode,
      program: {
        ...episode.program,
        steps: episode.program.steps.map((step) => ({
          ...step,
          ops: step.ops.map((op) =>
            op.op === 'image' ? { ...op, src: sceneRefs.get(op.src)! } : op,
          ),
        })),
      },
      rasters: [...rasters.values()],
    });
  }
  const load = parseWhiteboardHostMessage(whiteboardHostMessage('load', { episodes }));
  return load?.kind === 'load' ? { episodes: load.episodes, imageRefs } : null;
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
