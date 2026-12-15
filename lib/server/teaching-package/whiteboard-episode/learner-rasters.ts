import { createHash } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { isWhiteboardEpisodeContent, type WhiteboardOp } from '@openmaic/dsl';
import type { Queryable } from '@openmaic/storage/document/pg';

import { CLASSROOMS_DIR, isValidClassroomId } from '@/lib/server/classroom-storage';
import { GUIDE_FIGURE_SOURCE_ROLE } from '@/lib/server/teaching-package/guide-answer-figures';
import { readWhiteboardReviewContextOn } from '@/lib/server/teaching-package/package-review-freshness';
import { detectImageMime } from '@/lib/server/teaching-package/source-images';
import { approvedWhiteboardSourceFigures } from '@/lib/server/teaching-package/whiteboard-episode/review-projection';
import { getVerdictStore } from '@/lib/server/visual-compliance';
import { resolveMoeBrandProfile } from '@/lib/server/visual-compliance/brand-profile';
import type { AppScene } from '@/lib/types/stage';
import type { SourceVisualManifestEntry } from '@/lib/types/teaching-package';
import {
  WHITEBOARD_RASTER_LIMITS,
  type WhiteboardBridgeProgram,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
const SHA256 = /^[a-f0-9]{64}$/;
const SOURCE_RASTER_EXTENSIONS = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
} as const;

type RasterMime = keyof typeof SOURCE_RASTER_EXTENSIONS;

export interface WhiteboardLearnerRaster {
  readonly ref: string;
  readonly mime: RasterMime;
  readonly sha256: string;
  readonly base64: string;
}

type RastersByScene = Map<string, Map<string, WhiteboardLearnerRaster>>;

interface SignedWhiteboardRasterPrefix {
  readonly currentSceneId: string;
  readonly sourceOps: ReadonlyMap<string, readonly WhiteboardOp[]>;
}

interface RasterCandidate {
  readonly sceneId: string;
  readonly figure: SourceVisualManifestEntry;
}

function exactSourceRaster(stageId: string, figure: SourceVisualManifestEntry) {
  const source = typeof figure.id === 'string' ? /^src-(\d+)$/.exec(figure.id) : null;
  if (
    !source ||
    typeof figure.sha256 !== 'string' ||
    !SHA256.test(figure.sha256) ||
    figure.sourceRole === GUIDE_FIGURE_SOURCE_ROLE ||
    !Object.hasOwn(SOURCE_RASTER_EXTENSIONS, figure.mimeType)
  )
    return null;
  const mime = figure.mimeType as RasterMime;
  const file = `src_${source[1]}_${figure.sha256.slice(0, 8)}.${SOURCE_RASTER_EXTENSIONS[mime]}`;
  if (figure.servingPath !== `/api/classroom-media/${stageId}/media/${file}`) return null;
  return { file, mime };
}

async function readExactRaster(
  mediaRoot: string,
  file: string,
  mime: RasterMime,
  sha256: string,
  remaining: number,
): Promise<Buffer | null> {
  try {
    const handle = await fs.open(
      path.join(mediaRoot, file),
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    try {
      const info = await handle.stat();
      if (
        !info.isFile() ||
        info.size <= 0 ||
        info.size > WHITEBOARD_RASTER_LIMITS.imageBytes ||
        info.size > remaining
      )
        return null;
      const data = new Uint8Array(info.size);
      if ((await handle.read(data, 0, data.length, 0)).bytesRead !== data.length) return null;
      const bytes = Buffer.from(data.buffer);
      return detectImageMime(bytes) === mime &&
        createHash('sha256').update(data).digest('hex') === sha256
        ? bytes
        : null;
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

/**
 * Gather images by most recent drawing and whether at least one instance of each
 * asset remains on the board. The runtime erases an image when its center is in
 * the erase region, including any prior translation.
 */
interface RasterBoardOps {
  scene: AppScene;
  operations: readonly WhiteboardOp[];
}

function imageVisibility(boards: readonly RasterBoardOps[]) {
  const refsByScene = new Map<string, Map<string, boolean>>();
  const images = new Map<
    string,
    { refs: Map<string, boolean>; path: string; x: number; y: number }
  >();
  for (const { scene, operations } of boards) {
    const refs = new Map<string, boolean>();
    refsByScene.set(scene.id, refs);
    for (const op of operations) {
      if (op.op === 'image') {
        refs.delete(op.src);
        refs.set(op.src, false);
        images.set(op.id, { refs, path: op.src, x: op.x + op.w / 2, y: op.y + op.h / 2 });
      } else if (op.op === 'transform') {
        const image = images.get(op.target);
        if (!image) continue;
        if (op.kind === 'geometric') {
          image.x += op.dx ?? 0;
          image.y += op.dy ?? 0;
        } else {
          images.delete(op.target);
        }
      } else if (op.op === 'erase') {
        if ('all' in op) images.clear();
        if ('ids' in op) for (const id of op.ids) images.delete(id);
        if ('region' in op) {
          const { x, y, w, h } = op.region;
          for (const [id, image] of images) {
            if (image.x >= x && image.x <= x + w && image.y >= y && image.y <= y + h) {
              images.delete(id);
            }
          }
        }
      }
    }
  }
  for (const { refs, path } of images.values()) refs.set(path, true);
  return refsByScene;
}

/** Resolve only the approved, Stage-local source figures in an already authorized prefix. */
export async function readLearnerRasters(
  pool: Queryable,
  stageId: string,
  runtimeSha256: string,
  scenes: readonly AppScene[],
  programs: ReadonlyMap<string, WhiteboardBridgeProgram>,
  signedPrefix?: SignedWhiteboardRasterPrefix,
): Promise<RastersByScene> {
  return (
    await selectWhiteboardRasters(pool, stageId, runtimeSha256, scenes, programs, signedPrefix)
  ).rasters;
}

/** Only budget omissions may be pruned from a preview. Missing or revoked
 * files must remain distinguishable from a predecessor that ran out of slots. */
export async function selectWhiteboardRasters(
  pool: Queryable,
  stageId: string,
  runtimeSha256: string,
  scenes: readonly AppScene[],
  programs: ReadonlyMap<string, WhiteboardBridgeProgram>,
  prefix?: SignedWhiteboardRasterPrefix | { currentSceneId: string },
) {
  const currentSceneId = prefix?.currentSceneId;
  const signedPrefix = prefix && 'sourceOps' in prefix ? prefix : undefined;
  const boards = scenes.flatMap((scene) => {
    const prefix = programs.get(scene.id);
    if (!prefix || !isWhiteboardEpisodeContent(scene.content)) return [];
    const steps = scene.content.program.steps.slice(0, prefix.steps.length);
    if (steps.some((step, index) => step.id !== prefix.steps[index]?.id)) return [];
    const operations = signedPrefix
      ? (signedPrefix.sourceOps.get(scene.id) ?? [])
      : steps.flatMap(({ ops }) => ops);
    return [{ scene, operations }];
  });
  const previousRefs = currentSceneId
    ? imageVisibility(
        boards
          .filter(({ scene }) => scene.id !== currentSceneId)
          .sort((left, right) => left.scene.order - right.scene.order),
      )
    : undefined;
  const requested = boards.flatMap((board) => {
    const { scene } = board;
    const refs = previousRefs?.get(scene.id) ?? imageVisibility([board]).get(scene.id);
    return refs?.size ? [{ scene, refs }] : [];
  });
  const rasters: RastersByScene = new Map();
  const overflow = new Map<string, Map<string, boolean>>();
  const selection = { rasters, overflow };
  if (!requested.length || !isValidClassroomId(stageId)) return selection;
  try {
    const context = await readWhiteboardReviewContextOn(pool, stageId, scenes);
    if (!context?.outline || context.runtimeSha256 !== runtimeSha256) return selection;
    const manifest = context.outline.sourceVisuals ?? [];
    const classroomsRoot = await fs.realpath(CLASSROOMS_DIR);
    const mediaRoot = path.join(classroomsRoot, stageId, 'media');
    if ((await fs.realpath(mediaRoot)) !== mediaRoot) return selection;
    const store = await getVerdictStore();
    const profileId = resolveMoeBrandProfile().id;
    const candidates = requested.map(({ scene, refs }) => {
      const figures = approvedWhiteboardSourceFigures(scene, context)
        .filter(
          (figure) =>
            refs.has(figure.servingPath) &&
            manifest.filter((entry) => entry.id === figure.id).length === 1 &&
            manifest.filter((entry) => entry.servingPath === figure.servingPath).length === 1,
        )
        .map((figure) => ({ sceneId: scene.id, figure }));
      return { scene, refs, figures };
    });
    const fill = async (
      pool: readonly RasterCandidate[],
      limit: { count: number; bytes: number },
      preservePriority = false,
    ) => {
      let count = 0;
      let remaining = limit.bytes;
      for (const { sceneId, figure } of pool) {
        const markOverflow = () => {
          if (!preservePriority || signedPrefix) return;
          const skipped = overflow.get(sceneId) ?? new Map<string, boolean>();
          skipped.set(
            figure.servingPath,
            previousRefs?.get(sceneId)?.get(figure.servingPath) ?? true,
          );
          overflow.set(sceneId, skipped);
        };
        // parseRasters still caps each individual episode, even on a long board.
        if (
          count >= limit.count ||
          remaining === 0 ||
          (rasters.get(sceneId)?.size ?? 0) >= WHITEBOARD_RASTER_LIMITS.predecessors.count
        ) {
          markOverflow();
          continue;
        }
        const source = exactSourceRaster(stageId, figure);
        if (!source) continue;
        const verdict = await store.get(profileId, figure.sha256).catch(() => undefined);
        if (
          verdict?.verdict !== 'approved' ||
          verdict.profileId !== profileId ||
          verdict.checksum !== figure.sha256
        )
          continue;
        const bytes = await readExactRaster(
          mediaRoot,
          source.file,
          source.mime,
          figure.sha256,
          // Validate a priority candidate before treating it as the budget boundary.
          preservePriority ? WHITEBOARD_RASTER_LIMITS.imageBytes : remaining,
        );
        if (!bytes) continue;
        if (bytes.length > remaining) {
          markOverflow();
          remaining = 0;
          continue;
        }
        const approved = rasters.get(sceneId) ?? new Map();
        approved.set(figure.servingPath, {
          ref: figure.id,
          mime: source.mime,
          sha256: figure.sha256,
          base64: bytes.toString('base64'),
        });
        rasters.set(sceneId, approved);
        remaining -= bytes.length;
        count++;
      }
    };
    const { current, predecessors } = WHITEBOARD_RASTER_LIMITS;
    if (!currentSceneId) {
      await fill(
        candidates.flatMap(({ figures }) => figures),
        current,
      );
      return selection;
    }

    // Both deliveries use the Stage's verified runtime. Only spare slots can move
    // to history, never bytes or access to operations outside the signed prefix.
    const latest = candidates.find(({ scene }) => scene.id === currentSceneId);
    if (latest) await fill(latest.figures, current);
    const spare = programs.has(currentSceneId)
      ? Math.max(0, current.count - (rasters.get(currentSceneId)?.size ?? 0))
      : 0;
    const historyLimit = { count: predecessors.count + spare, bytes: predecessors.bytes };
    const history = candidates.filter(({ scene }) => scene.id !== currentSceneId);
    const visible: RasterCandidate[] = [];
    const erased: RasterCandidate[] = [];
    for (const { refs, figures } of history.sort((a, b) => b.scene.order - a.scene.order)) {
      const byPath = new Map(figures.map((candidate) => [candidate.figure.servingPath, candidate]));
      for (const [path, remainsVisible] of [...refs].reverse()) {
        const candidate = byPath.get(path);
        if (candidate) (remainsVisible ? visible : erased).push(candidate);
      }
    }
    await fill([...visible, ...erased], historyLimit, true);
    return selection;
  } catch {
    // The stored board still projects without any raster authority.
    rasters.clear();
    overflow.clear();
    return selection;
  }
}
