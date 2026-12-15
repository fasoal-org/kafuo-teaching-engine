/**
 * Content-addressed narration audio store (plan §13.6). V1 keeps the local
 * filesystem under `CLASSROOMS_DIR` (D-8: single instance with a persistent,
 * backed-up volume). A regenerated asset always gets a new path, so the
 * `immutable` cache header stays safe; an existing path is never overwritten.
 * Two writers of the same fingerprint write identical bytes via
 * temp-file-plus-rename, which is idempotent.
 */
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

import { CLASSROOMS_DIR } from '@/lib/server/classroom-storage';
import { audioDurationSeconds } from './audio-concat';

import { matchesEpisodeAudioDuration } from './episode-alignment';
import { fingerprintPrefix } from './fingerprint';

function safeSegment(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, '_');
}

export function narrationAudioFileName(
  actionId: string,
  fingerprint: string,
  format: string,
): string {
  return `tts-${safeSegment(actionId)}-${fingerprintPrefix(fingerprint)}.${safeSegment(format || 'mp3')}`;
}

export interface NarrationAudioWrite {
  stageId: string;
  actionId: string;
  fingerprint: string;
  format: string;
  bytes: Uint8Array;
  /** Defaults to `CLASSROOMS_DIR`. */
  rootDir?: string;
}

export interface NarrationAudioRef {
  fileName: string;
  /** Path under the stage directory, e.g. `audio/tts-a1-XXXX.mp3`. */
  subPath: string;
  /** `/api/classroom-media/<stage>/audio/<file>`. */
  relativeUrl: string;
  /** False when the same content-addressed file already existed. */
  written: boolean;
}

export async function writeNarrationAudio(input: NarrationAudioWrite): Promise<NarrationAudioRef> {
  const root = input.rootDir ?? CLASSROOMS_DIR;
  const fileName = narrationAudioFileName(input.actionId, input.fingerprint, input.format);
  const dir = path.join(root, safeSegment(input.stageId), 'audio');
  const target = path.join(dir, fileName);
  const ref = {
    fileName,
    subPath: `audio/${fileName}`,
    relativeUrl: `/api/classroom-media/${input.stageId}/audio/${fileName}`,
  };
  await fs.mkdir(dir, { recursive: true });
  try {
    await fs.access(target);
    return { ...ref, written: false };
  } catch {
    // absent: write below
  }
  const temp = `${target}.${randomUUID()}.tmp`;
  await fs.writeFile(temp, input.bytes);
  await fs.rename(temp, target);
  return { ...ref, written: true };
}

export interface EpisodeSentenceAudio {
  words?: import('@openmaic/dsl').WhiteboardWordTiming[];
  format: 'mp3' | 'wav';
  bytes: Uint8Array;
  segmentDurationsSeconds: number[];
}

function episodeSentenceCachePath(stageId: string, fingerprint: string): string {
  // The classroom media route serves only the stage's media/ and audio/ subdirectories.
  return path.join(
    CLASSROOMS_DIR,
    safeSegment(stageId),
    'episode-sentence-audio',
    `${safeSegment(fingerprint)}.json`,
  );
}

export async function readEpisodeSentenceAudio(
  stageId: string,
  fingerprint: string,
): Promise<EpisodeSentenceAudio | null> {
  try {
    return decodeEpisodeSentenceAudio(
      await fs.readFile(episodeSentenceCachePath(stageId, fingerprint), 'utf8'),
    );
  } catch {
    return null;
  }
}

// Both the stage-local cache and the cross-stage checkpoint must pass the
// same format, segment and measured-duration checks before reuse.
export function decodeEpisodeSentenceAudio(saved: string): EpisodeSentenceAudio | null {
  try {
    const entry = JSON.parse(saved);
    if (!entry || (entry.format !== 'mp3' && entry.format !== 'wav')) return null;
    if (typeof entry.bytes !== 'string' || !Array.isArray(entry.segmentDurationsSeconds))
      return null;
    const durations: unknown[] = entry.segmentDurationsSeconds;
    if (
      durations.length === 0 ||
      !durations.every(
        (value): value is number =>
          typeof value === 'number' && Number.isFinite(value) && value > 0,
      )
    )
      return null;
    const bytes = Buffer.from(entry.bytes, 'base64');
    if (
      !matchesEpisodeAudioDuration(
        { bytes, format: entry.format },
        durations.reduce((sum, value) => sum + value, 0),
      )
    ) {
      return null;
    }
    return { format: entry.format, bytes, segmentDurationsSeconds: durations, words: entry.words };
  } catch {
    return null;
  }
}

export async function writeEpisodeSentenceAudio(
  stageId: string,
  fingerprint: string,
  audio: EpisodeSentenceAudio,
): Promise<void> {
  const target = episodeSentenceCachePath(stageId, fingerprint);
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temp = `${target}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(
      temp,
      JSON.stringify({
        ...audio,
        bytes: Buffer.from(audio.bytes).toString('base64'),
      }),
    );
    await fs.rename(temp, target);
  } finally {
    await fs.rm(temp, { force: true });
  }
}

/**
 * GTP V1.1 P6 (RN-30): measure the actual duration (seconds) of an already-stored
 * classroom narration audio file when reusing a `current` clip that carries valid
 * provenance but lacks `measuredDurationMs`. Never calls a TTS provider and never
 * fabricates duration when the file is missing or unreadable.
 */
export async function measureStoredNarrationDurationSeconds(input: {
  stageId: string;
  audioUrl?: string;
  audioId?: string;
  format?: string;
  rootDir?: string;
}): Promise<number | null> {
  const ref = input.audioUrl || input.audioId;
  if (!ref) return null;
  const marker = `/api/classroom-media/${input.stageId}/`;
  const idx = ref.indexOf(marker);
  if (idx < 0) return null;
  const subPath = ref.slice(idx + marker.length).split('?')[0] ?? '';
  if (!subPath || subPath.includes('..')) return null;
  const root = input.rootDir ?? CLASSROOMS_DIR;
  const stageDir = path.resolve(root, safeSegment(input.stageId));
  const candidate = path.resolve(stageDir, subPath);
  if (!candidate.startsWith(`${stageDir}${path.sep}`)) return null;
  try {
    const bytes = await fs.readFile(candidate);
    const ext = path.extname(candidate).slice(1).toLowerCase();
    const format = input.format || ext || 'mp3';
    return audioDurationSeconds(new Uint8Array(bytes), format);
  } catch {
    return null;
  }
}
