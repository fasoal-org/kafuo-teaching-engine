import { randomUUID } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';

import { CLASSROOMS_DIR, isValidClassroomId } from '@/lib/server/classroom-storage';
import { markNativeNarrationStage } from '@/lib/server/teaching-package/protected-stage-marker';
import type { StepNarrationPlan } from '@/lib/server/teaching-package/whiteboard-episode/step-narration';
import { audioDurationSeconds, slicePcmWav } from './audio-concat';
import { probeEpisodeAudioRun } from './episode-alignment';
import { reassembleRecordedMp3Step } from './step-mp3';

const MAX_AUDIO_BYTES = 32 * 1024 * 1024;
const MILLISECOND_TOLERANCE = 1e-6;
const SOURCE_AUDIO_NAME = /^tts-[A-Za-z0-9_-]+\.(mp3|wav)$/;
const STEP_AUDIO_NAME = /^tts-step-[a-f0-9]{64}\.(mp3|wav)$/;

/** Read exactly the bounded, regular file named by the current canonical path. */
async function readAudioFile(filePath: string, published = false): Promise<Buffer | null> {
  if ((await fs.realpath(filePath)) !== filePath) return null;
  const file = await fs.open(
    filePath,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const before = await file.stat();
    if (
      !before.isFile() ||
      before.size === 0 ||
      before.size > MAX_AUDIO_BYTES ||
      (await fs.realpath(filePath)) !== filePath
    ) {
      return null;
    }
    const data = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await file.read(data, offset, data.length - offset, offset);
      if (!bytesRead) return null;
      offset += bytesRead;
    }
    const after = await file.stat();
    return after.size === before.size &&
      after.mtimeMs === before.mtimeMs &&
      (published || after.ctimeMs === before.ctimeMs)
      ? data
      : null;
  } finally {
    await file.close();
  }
}

/** Publish the finished bytes atomically without replacing a prior file. */
async function publishStepAudio(audioRoot: string, target: string, bytes: Uint8Array) {
  if ((await fs.realpath(audioRoot)) !== audioRoot) return false;
  try {
    // Removal of the owner's temporary hard link may change the inode's ctime.
    return (await readAudioFile(target, true))?.equals(bytes) ?? false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false;
  }

  const temporary = path.join(audioRoot, `.step-audio-${randomUUID()}.tmp`);
  const file = await fs.open(temporary, 'wx', 0o600);
  try {
    try {
      await file.writeFile(bytes);
    } finally {
      await file.close();
    }
    if ((await fs.realpath(audioRoot)) !== audioRoot) return false;
    try {
      await fs.link(temporary, target);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return false;
      return (await readAudioFile(target, true))?.equals(bytes) ?? false;
    }
  } finally {
    await fs.unlink(temporary).catch(() => undefined);
  }
}

/** Compare a previously published run, or publish a cache-rebuilt run under the same protection. */
export async function matchNativeNarrationFile(
  stageId: string,
  fileName: string,
  bytes: Uint8Array,
  publish: boolean,
): Promise<boolean> {
  if (
    !isValidClassroomId(stageId) ||
    !SOURCE_AUDIO_NAME.test(fileName) ||
    STEP_AUDIO_NAME.test(fileName) ||
    bytes.length === 0 ||
    bytes.length > MAX_AUDIO_BYTES
  ) {
    return false;
  }
  try {
    const root = await fs.realpath(CLASSROOMS_DIR);
    const audioRoot = path.join(root, stageId, 'audio');
    if ((await fs.realpath(audioRoot)) !== audioRoot) return false;
    const target = path.join(audioRoot, fileName);
    if (!publish) return (await readAudioFile(target))?.equals(bytes) ?? false;
    await markNativeNarrationStage(stageId);
    return await publishStepAudio(audioRoot, target, bytes);
  } catch {
    return false;
  }
}

/** Verify a saved whole run without materializing bytes or authorizing a media read. */
export async function verifyNativeNarrationRun(
  stageId: string,
  fileName: string,
  segmentMap: unknown,
  rootDir = CLASSROOMS_DIR,
): Promise<boolean> {
  const format = SOURCE_AUDIO_NAME.exec(fileName)?.[1];
  if (!isValidClassroomId(stageId) || !format || STEP_AUDIO_NAME.test(fileName)) return false;
  try {
    const root = await fs.realpath(rootDir);
    const bytes = await readAudioFile(path.join(root, stageId, 'audio', fileName));
    return bytes !== null && probeEpisodeAudioRun({ bytes, format, segmentMap }) !== null;
  } catch {
    return false;
  }
}

/** Prepare only a derived asset; the existing whole run remains owned by its producer. */
export async function prepareStepNarration(
  stageId: string,
  plan: StepNarrationPlan,
): Promise<boolean> {
  const { fileName, sourceFileName, format, sourceDurationMs, startMs, endMs, durationMs } = plan;
  if (typeof fileName === 'string' && fileName && fileName === sourceFileName) return true;
  if (
    !isValidClassroomId(stageId) ||
    (format !== 'wav' && format !== 'mp3') ||
    SOURCE_AUDIO_NAME.exec(sourceFileName)?.[1] !== format ||
    STEP_AUDIO_NAME.test(sourceFileName) ||
    STEP_AUDIO_NAME.exec(fileName)?.[1] !== format ||
    ![sourceDurationMs, startMs, endMs, durationMs].every(Number.isFinite) ||
    startMs < 0 ||
    endMs - sourceDurationMs > MILLISECOND_TOLERANCE ||
    durationMs <= 0 ||
    Math.abs(durationMs - (endMs - startMs)) > MILLISECOND_TOLERANCE ||
    sourceDurationMs - durationMs <= MILLISECOND_TOLERANCE
  ) {
    return false;
  }

  try {
    const root = await fs.realpath(CLASSROOMS_DIR);
    const stageRoot = path.join(root, stageId);
    const audioRoot = path.join(stageRoot, 'audio');
    if ((await fs.realpath(audioRoot)) !== audioRoot) return false;
    const source = await readAudioFile(path.join(audioRoot, sourceFileName));
    if (!source) return false;
    const bytes =
      format === 'wav'
        ? slicePcmWav(source, plan)
        : await reassembleRecordedMp3Step(stageRoot, source, plan);
    if (!bytes?.length || bytes.length > MAX_AUDIO_BYTES) return false;
    const measuredSeconds = audioDurationSeconds(bytes, format);
    if (
      measuredSeconds === null ||
      !Number.isFinite(measuredSeconds) ||
      Math.abs(measuredSeconds * 1_000 - durationMs) > MILLISECOND_TOLERANCE
    ) {
      return false;
    }
    if ((await fs.realpath(audioRoot)) !== audioRoot) return false;
    await markNativeNarrationStage(stageId);
    return await publishStepAudio(audioRoot, path.join(audioRoot, fileName), bytes);
  } catch {
    return false;
  }
}
