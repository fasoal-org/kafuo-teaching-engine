import { createHash } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { isWhiteboardEpisodeContent } from '@openmaic/dsl';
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
import type { WhiteboardBridgeProgram } from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';

const MAX_IMAGES = 8;
const MAX_IMAGE_BYTES = 1_000_000;
const MAX_DOCUMENT_BYTES = 2_000_000;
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

type RastersByScene = ReadonlyMap<string, ReadonlyMap<string, WhiteboardLearnerRaster>>;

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
      if (!info.isFile() || info.size <= 0 || info.size > Math.min(remaining, MAX_IMAGE_BYTES))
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

/** Resolve only the approved, Stage-local source figures in an already authorized prefix. */
export async function readLearnerRasters(
  pool: Queryable,
  stageId: string,
  runtimeSha256: string,
  scenes: readonly AppScene[],
  programs: ReadonlyMap<string, WhiteboardBridgeProgram>,
): Promise<RastersByScene> {
  const requested = scenes.flatMap((scene) => {
    const prefix = programs.get(scene.id);
    if (!prefix || !isWhiteboardEpisodeContent(scene.content)) return [];
    const steps = scene.content.program.steps.slice(0, prefix.steps.length);
    if (steps.some((step, index) => step.id !== prefix.steps[index]?.id)) return [];
    const refs = new Set(
      steps.flatMap(({ ops }) => ops.flatMap((op) => (op.op === 'image' ? [op.src] : []))),
    );
    return refs.size ? [{ scene, refs }] : [];
  });
  const rasters = new Map<string, ReadonlyMap<string, WhiteboardLearnerRaster>>();
  if (!requested.length || !isValidClassroomId(stageId)) return rasters;
  try {
    const context = await readWhiteboardReviewContextOn(pool, stageId, scenes);
    if (!context?.outline || context.runtimeSha256 !== runtimeSha256) return rasters;
    const manifest = context.outline.sourceVisuals ?? [];
    const classroomsRoot = await fs.realpath(CLASSROOMS_DIR);
    const mediaRoot = path.join(classroomsRoot, stageId, 'media');
    if ((await fs.realpath(mediaRoot)) !== mediaRoot) return rasters;
    const store = await getVerdictStore();
    const profileId = resolveMoeBrandProfile().id;
    let count = 0;
    let remaining = MAX_DOCUMENT_BYTES;
    for (const { scene, refs } of requested) {
      const approved = new Map<string, WhiteboardLearnerRaster>();
      for (const figure of approvedWhiteboardSourceFigures(scene, context)) {
        if (count >= MAX_IMAGES || remaining === 0) break;
        if (
          !refs.has(figure.servingPath) ||
          manifest.filter((entry) => entry.id === figure.id).length !== 1 ||
          manifest.filter((entry) => entry.servingPath === figure.servingPath).length !== 1
        )
          continue;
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
          remaining,
        );
        if (!bytes) continue;
        approved.set(figure.servingPath, {
          ref: figure.id,
          mime: source.mime,
          sha256: figure.sha256,
          base64: bytes.toString('base64'),
        });
        remaining -= bytes.length;
        count++;
      }
      if (approved.size) rasters.set(scene.id, approved);
    }
    return rasters;
  } catch {
    // The stored board still projects without any raster authority.
    return new Map();
  }
}
