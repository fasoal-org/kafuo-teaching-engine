import { spawn } from 'node:child_process';
import { AudioConcatError, inspectMp3 } from './audio-concat';

// Untrimmed libmp3lame stream (no Xing header): 576 encoder + 529 decoder
// samples at 24 kHz. Each encoding pass shifts its input cues once.
export const BOARD_MP3_DELAY_MS = 1105 / 24;

// Cartesia SSE supplies mono signed 16-bit little-endian PCM at 24 kHz.
// Encode the complete utterance once, never per transport chunk.
export async function encodeCartesiaPcm(pcm: Uint8Array, signal: AbortSignal) {
  if (!pcm.length || pcm.length % 2) throw new AudioConcatError('Incomplete Cartesia PCM sample');
  const mp3 = await encodeBoardMp3(pcm, 'pcm', signal);
  const duration = inspectMp3(mp3).durationSeconds;
  // MPEG-2 Layer III has 24 ms frames at 24 kHz, plus encoder delay and padding.
  if (Math.abs(duration - pcm.length / 48000) > 0.1)
    throw new AudioConcatError('Cartesia MP3 duration mismatch');
  return new Uint8Array(mp3);
}

export async function encodeBoardMp3(
  bytes: Uint8Array,
  input: 'pcm' | { filters: string[] },
  signal?: AbortSignal,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'ffmpeg',
      [
        '-nostdin',
        '-loglevel',
        'error',
        '-xerror',
        '-threads',
        '1',
        '-filter_threads',
        '1',
        ...(input === 'pcm' ? ['-f', 's16le', '-ar', '24000', '-ac', '1'] : ['-f', 'mp3']),
        '-i',
        'pipe:0',
        ...(input === 'pcm' ? [] : ['-af', input.filters.join(',')]),
        '-ar',
        '24000',
        '-ac',
        '1',
        '-c:a',
        'libmp3lame',
        '-reservoir',
        '0',
        '-b:a',
        '128k',
        '-write_xing',
        '0',
        '-f',
        'mp3',
        'pipe:1',
      ],
      { signal, timeout: 30000, stdio: ['pipe', 'pipe', 'ignore'] },
    );
    const parts: Buffer[] = [];
    let size = 0;
    child.on('error', reject);
    child.stdin.on('error', reject);
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 16 * 1024 * 1024) {
        child.kill();
        reject(new AudioConcatError('oversize board audio'));
        return;
      }
      parts.push(chunk);
    });
    child.on('close', (code) =>
      code === 0
        ? resolve(Buffer.concat(parts))
        : reject(new AudioConcatError('board MP3 encoding failed')),
    );
    child.stdin.end(bytes);
  });
}
