import { createHash } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';

import type { StepNarrationPlan } from '@/lib/server/teaching-package/whiteboard-episode/step-narration';
import { inspectMp3, joinMp3 } from './audio-concat';

const MAX_SOURCE_BYTES = 16 * 1024 * 1024;
const MAX_ENTRY_BYTES = 4 * 1024 * 1024;
const MAX_SCAN_BYTES = 64 * 1024 * 1024;
const MAX_DIRECTORY_ENTRIES = 2048;
const MAX_SENTENCES = 256;
// The measured episode map already allows this much floating-point drift.
const TIMING_TOLERANCE_MS = 0.001;
const CACHE_NAME = /^fp1_[A-Za-z0-9_-]{43}\.json$/;

type Mp3Frame = ReturnType<typeof inspectMp3>['frames'][number];

function completeFrames(bytes: Buffer): Mp3Frame[] | null {
  try {
    const { frames } = inspectMp3(bytes);
    const first = frames[0]!;
    let offset = first.offset;
    for (const frame of frames) {
      if (
        frame.offset !== offset ||
        frame.version !== first.version ||
        frame.sampleRate !== first.sampleRate ||
        frame.channelMode !== first.channelMode ||
        frame.bitrate !== first.bitrate
      ) {
        return null;
      }
      offset += frame.length;
    }
    // The inspector stops at invalid or partial frames. Only its supported
    // ID3v1 tail may follow the last complete audio frame.
    if (
      offset !== bytes.length &&
      !(offset === bytes.length - 128 && bytes.toString('ascii', offset, offset + 3) === 'TAG')
    ) {
      return null;
    }
    return frames;
  } catch {
    return null;
  }
}

function frameDurationMs(frame: Mp3Frame): number {
  return ((frame.version === 1 ? 1152 : 576) * 1000) / frame.sampleRate;
}

function sameTime(a: number, b: number): boolean {
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= TIMING_TOLERANCE_MS;
}

function frameAt(ms: number, frameMs: number, count: number): number {
  const index = Math.round(ms / frameMs);
  return index >= 0 && index <= count && sameTime(ms, index * frameMs) ? index : -1;
}

function frameBytes(bytes: Buffer, frames: Mp3Frame[], first: number, last: number): Buffer {
  const end = frames[last - 1]!;
  return bytes.subarray(frames[first]!.offset, end.offset + end.length);
}

function sentenceWindows(source: Buffer, plan: StepNarrationPlan): Buffer[] | null {
  const frames = completeFrames(source);
  if (!frames) return null;
  const frameMs = frameDurationMs(frames[0]!);
  if (
    plan.startMs < 0 ||
    !sameTime(plan.sourceDurationMs, frames.length * frameMs) ||
    !sameTime(plan.durationMs, plan.endMs - plan.startMs)
  )
    return null;

  let cursor = frameAt(plan.startMs, frameMs, frames.length);
  const end = frameAt(plan.endMs, frameMs, frames.length);
  if (cursor < 0 || end <= cursor) return null;

  const windows: Buffer[] = [];
  for (const sentence of plan.sentences) {
    const from = frameAt(plan.startMs + sentence.startMs, frameMs, frames.length);
    const to = frameAt(plan.startMs + sentence.endMs, frameMs, frames.length);
    if (sentence.startMs < 0 || from !== cursor || to <= from || to > end) return null;
    windows.push(frameBytes(source, frames, from, to));
    cursor = to;
  }
  return cursor === end ? windows : null;
}

function isStandalone(bytes: Buffer, frames: Mp3Frame[]): boolean {
  let priorMainData = 0;
  for (const frame of frames) {
    const mono = frame.channelMode === 3;
    const sideSize = frame.version === 1 ? (mono ? 17 : 32) : mono ? 9 : 17;
    const headerSize = (bytes[frame.offset + 1]! & 1) === 0 ? 6 : 4;
    if (frame.length < headerSize + sideSize) return false;
    const side = frame.offset + headerSize;
    const mainDataBegin =
      frame.version === 1 ? (bytes[side]! << 1) | (bytes[side + 1]! >> 7) : bytes[side]!;
    // A cached clip may use an internal reservoir but cannot borrow bits
    // from audio before this sentence.
    if (mainDataBegin > priorMainData) return false;
    priorMainData += frame.length - headerSize - sideSize;
  }
  return true;
}

function cachedClip(json: Buffer): { original: Buffer; audio: Buffer } | null {
  try {
    const entry = JSON.parse(json.toString('utf8')) as {
      format?: unknown;
      bytes?: unknown;
      segmentDurationsSeconds?: unknown;
    } | null;
    if (
      entry?.format !== 'mp3' ||
      typeof entry.bytes !== 'string' ||
      !Array.isArray(entry.segmentDurationsSeconds) ||
      entry.segmentDurationsSeconds.length === 0 ||
      !entry.segmentDurationsSeconds.every(
        (duration): duration is number =>
          typeof duration === 'number' && Number.isFinite(duration) && duration > 0,
      )
    )
      return null;
    const original = Buffer.from(entry.bytes, 'base64');
    if (original.toString('base64') !== entry.bytes) return null;
    const frames = completeFrames(original);
    if (!frames || !isStandalone(original, frames)) return null;
    const frameMs = frameDurationMs(frames[0]!);
    let measuredFrames = 0;
    for (const duration of entry.segmentDurationsSeconds) {
      const count = frameAt(duration * 1000, frameMs, frames.length);
      if (count <= 0) return null;
      measuredFrames += count;
    }
    if (measuredFrames !== frames.length) return null;
    return { original, audio: frameBytes(original, frames, 0, frames.length) };
  } catch {
    return null;
  }
}

async function readCacheFile(
  fileName: string,
  budget: { remaining: number },
): Promise<Buffer | null> {
  try {
    const file = await fs.open(
      fileName,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = await file.stat();
      if (
        !stat.isFile() ||
        stat.size < 1 ||
        stat.size > MAX_ENTRY_BYTES ||
        stat.size + 1 > budget.remaining ||
        (await fs.realpath(fileName)) !== fileName
      )
        return null;
      const named = await fs.lstat(fileName);
      if (named.dev !== stat.dev || named.ino !== stat.ino) return null;
      budget.remaining -= stat.size + 1;
      // One byte past the observed size detects an unexpected change without
      // letting a growing file exceed the read budget.
      const bytes = Buffer.alloc(stat.size + 1);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      return offset === stat.size ? bytes.subarray(0, offset) : null;
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}

function digest(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * Reassemble complete original sentence clips. The joined source is proof of
 * their order and exact frame boundaries, never the bytes used for output.
 */
export async function reassembleRecordedMp3Step(
  stageRoot: string,
  source: Uint8Array,
  plan: StepNarrationPlan,
): Promise<Uint8Array | null> {
  if (
    plan.format !== 'mp3' ||
    source.length === 0 ||
    source.length > MAX_SOURCE_BYTES ||
    plan.sentences.length === 0 ||
    plan.sentences.length > MAX_SENTENCES
  )
    return null;
  const windows = sentenceWindows(
    Buffer.from(source.buffer, source.byteOffset, source.byteLength),
    plan,
  );
  if (!windows) return null;

  try {
    if (!(await fs.lstat(stageRoot)).isDirectory()) return null;
    const cache = path.join(await fs.realpath(stageRoot), 'episode-sentence-audio');
    if ((await fs.realpath(cache)) !== cache) return null;
    const dir = await fs.opendir(cache);
    const budget = { remaining: MAX_SCAN_BYTES };
    const keyedWindows = windows.map((bytes) => ({ bytes, key: digest(bytes) }));
    const missing = new Map(keyedWindows.map(({ key, bytes }) => [key, bytes]));
    const originals = new Map<string, { original: Buffer; audio: Buffer }>();
    let entries = 0;
    for await (const entry of dir) {
      if (++entries > MAX_DIRECTORY_ENTRIES) return null;
      if (!entry.isFile() || !CACHE_NAME.test(entry.name)) continue;
      const json = await readCacheFile(path.join(cache, entry.name), budget);
      const clip = json && cachedClip(json);
      if (!clip) continue;
      const key = digest(clip.audio);
      if (!missing.get(key)?.equals(clip.audio)) continue;
      originals.set(key, clip);
      missing.delete(key);
      if (missing.size === 0) break;
    }
    if (missing.size !== 0 || (await fs.realpath(cache)) !== cache) return null;
    const parts: Buffer[] = [];
    for (const { key, bytes } of keyedWindows) {
      const clip = originals.get(key);
      if (!clip?.audio.equals(bytes)) return null;
      parts.push(clip.original);
    }
    const output = joinMp3(parts);
    return sameTime(output.durationSeconds * 1000, plan.durationMs) ? output.bytes : null;
  } catch {
    return null;
  }
}
