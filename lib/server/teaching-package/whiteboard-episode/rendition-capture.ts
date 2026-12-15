import { createHash } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

import {
  CLASSROOMS_DIR,
  ClassroomAlreadyExistsError,
  isValidClassroomId,
  writeJsonFileExclusive,
} from '@/lib/server/classroom-storage';
import { MAX_WHITEBOARD_RENDITION_CAPTURE_BYTES } from '@/lib/whiteboard/whiteboard-evidence-capture';
import {
  WHITEBOARD_BAND_HEIGHT,
  WHITEBOARD_MAX_BANDS,
  WHITEBOARD_MAX_CAPTURE_HEIGHT,
  type WhiteboardPdfStepCapture,
} from '@/lib/whiteboard/whiteboard-pdf-contract';
import {
  whiteboardDerivedRenditionDigest,
  type WhiteboardDerivedRendition,
  type WhiteboardDerivedRenditionScope,
} from './derived-rendition';

const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');
const PNG_END = Buffer.from('0000000049454e44ae426082', 'hex');
const MAX_PACK_BYTES = MAX_WHITEBOARD_RENDITION_CAPTURE_BYTES + 8192;
const MAX_STAGE_BYTES = 32 * 1024 * 1024;
const MAX_STAGE_PACKS = 64;

export function parseRenditionCapture(raw: unknown): WhiteboardPdfStepCapture[] | null {
  if (!Array.isArray(raw) || !raw.length || raw.length > WHITEBOARD_MAX_BANDS) return null;
  let totalBands = 0;
  let encodedBytes = 0;
  const result: WhiteboardPdfStepCapture[] = [];
  for (const step of raw) {
    if (
      typeof step?.stepId !== 'string' ||
      !step.stepId ||
      !Number.isSafeInteger(step.boardHeight) ||
      step.boardHeight <= 0 ||
      step.boardHeight > WHITEBOARD_MAX_CAPTURE_HEIGHT ||
      !Array.isArray(step.bands) ||
      !step.bands.length
    )
      return null;
    const bands: WhiteboardPdfStepCapture['bands'][number][] = [];
    let bottom = 0;
    for (const band of step.bands) {
      if (
        band?.top !== bottom ||
        band.width !== 1600 ||
        !Number.isSafeInteger(band.height) ||
        band.height <= 0 ||
        band.height > WHITEBOARD_BAND_HEIGHT ||
        typeof band.pngBase64 !== 'string' ||
        !band.pngBase64 ||
        ++totalBands > WHITEBOARD_MAX_BANDS
      )
        return null;
      encodedBytes += band.pngBase64.length;
      if (encodedBytes > MAX_WHITEBOARD_RENDITION_CAPTURE_BYTES) return null;
      const png = Buffer.from(band.pngBase64, 'base64');
      if (
        png.toString('base64') !== band.pngBase64 ||
        png.length < 45 ||
        !png.subarray(0, 8).equals(PNG_SIGNATURE) ||
        png.readUInt32BE(8) !== 13 ||
        png.toString('ascii', 12, 16) !== 'IHDR' ||
        png.readUInt32BE(16) !== band.width ||
        png.readUInt32BE(20) !== band.height ||
        !png.subarray(-12).equals(PNG_END)
      )
        return null;
      bands.push({
        top: band.top,
        width: band.width,
        height: band.height,
        pngBase64: band.pngBase64,
      });
      bottom += band.height;
    }
    if (bottom !== step.boardHeight) return null;
    result.push({ stepId: step.stepId, boardHeight: step.boardHeight, bands });
  }
  return result;
}

export function renditionManifest(
  scope: WhiteboardDerivedRenditionScope,
  capture: readonly WhiteboardPdfStepCapture[],
): WhiteboardDerivedRendition {
  return {
    scope,
    steps: capture.map(({ stepId, boardHeight, bands }) => ({
      stepId,
      boardHeight,
      bands: bands.map(({ top, height, pngBase64 }) => ({
        top,
        height,
        pngSha256: createHash('sha256').update(Buffer.from(pngBase64, 'base64')).digest('hex'),
      })),
    })),
  };
}

async function readPackBytes(file: string, maxBytes: number): Promise<Buffer | null> {
  const handle = await fs.open(
    /* turbopackIgnore: true */ file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || !stat.size || stat.size > maxBytes) return null;
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) return null;
      offset += bytesRead;
    }
    return bytes;
  } finally {
    await handle.close();
  }
}

async function privateStageDirectory(stageId: string): Promise<string | null> {
  if (!isValidClassroomId(stageId)) return null;
  const mediaRoot = process.env.OPENMAIC_CLASSROOMS_DIR ?? CLASSROOMS_DIR;
  const root = await fs.realpath(/* turbopackIgnore: true */ mediaRoot);
  const stage = path.join(/* turbopackIgnore: true */ root, stageId);
  return (await fs.realpath(/* turbopackIgnore: true */ stage)) === stage
    ? path.join(/* turbopackIgnore: true */ stage, 'whiteboard-renditions')
    : null;
}

/** Only a server-selected manifest may name a private pack. Verify the full pack on each read. */
export async function readRenditionCapture(
  rendition: WhiteboardDerivedRendition,
): Promise<readonly WhiteboardPdfStepCapture[] | null> {
  const digest = whiteboardDerivedRenditionDigest(rendition);
  if (!digest) return null;
  try {
    const directory = await privateStageDirectory(rendition.scope.stageId);
    if (!directory || (await fs.realpath(/* turbopackIgnore: true */ directory)) !== directory)
      return null;
    const bytes = await readPackBytes(
      path.join(/* turbopackIgnore: true */ directory, `${digest}.json`),
      MAX_PACK_BYTES,
    );
    if (!bytes) return null;
    const capture = parseRenditionCapture(JSON.parse(bytes.toString('utf8')));
    return capture &&
      whiteboardDerivedRenditionDigest(renditionManifest(rendition.scope, capture)) === digest
      ? capture
      : null;
  } catch {
    return null;
  }
}

/** Private Stage files have no general media URL. The caller holds the Stage write lock. */
export async function storeRenditionCapture(
  rendition: WhiteboardDerivedRendition,
  capture: readonly WhiteboardPdfStepCapture[],
): Promise<boolean> {
  const { stageId } = rendition.scope;
  const digest = whiteboardDerivedRenditionDigest(rendition);
  if (!isValidClassroomId(stageId) || !digest) return false;
  try {
    const directory = await privateStageDirectory(stageId);
    if (!directory) return false;
    await fs.mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
    if ((await fs.realpath(/* turbopackIgnore: true */ directory)) !== directory) return false;
    const file = path.join(/* turbopackIgnore: true */ directory, `${digest}.json`);
    const expected = Buffer.from(JSON.stringify(capture, null, 2));
    if (expected.length > MAX_PACK_BYTES) return false;
    const matches = async () =>
      (await readPackBytes(file, expected.length))?.equals(expected) === true;
    try {
      return await matches();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false;
    }
    const files = (await fs.readdir(/* turbopackIgnore: true */ directory)).filter((entry) =>
      /^[a-f0-9]{64}\.json$/.test(entry),
    );
    if (files.length >= MAX_STAGE_PACKS) return false;
    // Both names come from the private media volume at runtime. Tracing
    // this join as two build-time wildcards would bundle the whole checkout.
    const stats = await Promise.all(
      files.map((entry) => {
        const pack = path.join(/* turbopackIgnore: true */ directory, entry);
        return fs.lstat(/* turbopackIgnore: true */ pack);
      }),
    );
    if (stats.reduce((total, stat) => total + stat.size, expected.length) > MAX_STAGE_BYTES)
      return false;
    const checked = new Set<string>();
    for (const { bands } of capture) {
      for (const { pngBase64, width, height } of bands) {
        if (checked.has(pngBase64)) continue;
        await sharp(Buffer.from(pngBase64, 'base64'), { limitInputPixels: width * height }).stats();
        checked.add(pngBase64);
      }
    }
    try {
      await writeJsonFileExclusive(file, capture);
      return true;
    } catch (error) {
      return error instanceof ClassroomAlreadyExistsError && (await matches());
    }
  } catch {
    return false;
  }
}
