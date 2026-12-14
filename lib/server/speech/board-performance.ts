import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { isDeliveryMode, type DeliveryMode } from '@/lib/audio/delivery-mapping';
import type { EpisodeSentenceAudio } from './narration-audio-store';
import { inspectMp3, AudioConcatError } from './audio-concat';
import { validatedWords } from './validated-words';

export const BOARD_VOICE = 'dabfb4a8-2b51-49de-a481-4a41dd206018';
export const BOARD_RECIPE = 'sa-board-b1';
export function boardVoiceEnabled() {
  return process.env.WHITEBOARD_VOICE_PROFILE === BOARD_RECIPE;
}

// The approved listening example used separate provider speed, pitch-preserving
// tempo and thinking time. Apply only to spoken units, never insert spoken tags.
const settings: Record<DeliveryMode, [number, number, number]> = {
  curiosity: [1.07, 1.035, 1500],
  enthusiasm: [1.08, 1.05, 550],
  'focused-explanation': [0.94, 0.96, 550],
  emphasis: [0.91, 0.93, 550],
  calmness: [0.94, 0.96, 550],
  encouragement: [1.03, 1.04, 550],
  discovery: [1.03, 1.04, 550],
  reflection: [0.94, 0.95, 550],
  'definition-pace': [0.91, 0.93, 550],
};
export function boardPerformance(text: string, requested: unknown, last: boolean) {
  const t = text.replace(/[\u064b-\u065f\u0670]/gu, '').trim();
  const question = /[؟?]$/u.test(t);
  const mode = isDeliveryMode(requested) ? requested : inferMode(t, question);
  let [speed, tempo, gap] = mode ? settings[mode] : [1, 1, 0];
  if (question && mode === 'curiosity') {
    if (t.length < 35) [speed, tempo, gap] = [1.06, 1.02, 1100];
    else if (/^(خلنا|خلونا)/u.test(t))
      [speed, tempo, gap] = [1.02, 1, /نتأكد/u.test(t) ? 1400 : 1300];
  }
  const accent =
    mode === 'emphasis' ||
    mode === 'definition-pace' ||
    mode === 'discovery' ||
    /^[^!؟.]{1,24}!/u.test(t);
  return {
    mode: mode ?? 'neutral',
    speed,
    tempo,
    accent,
    pauseMs: last ? 0 : question ? Math.max(950, gap) : gap,
  };
}

function inferMode(t: string, question: boolean): DeliveryMode | undefined {
  if (/^(تذكر|الخلاصة|باختصار|خلنا نراجع)|[.،!] تذكر[،. ]/u.test(t)) return 'reflection';
  if (/^(انتبه|ركز|المهم|لاحظ أن)/u.test(t)) return 'emphasis';
  if (/^(ولا يهمك|خذ وقتك)/u.test(t)) return 'calmness';
  if (/^(كفو|أحسنت|ممتاز)(?:\s|[!،.])/u.test(t)) return 'encouragement';
  if (/^[^!؟.]{1,24}!/u.test(t) && !t.startsWith('هنا يجي')) return 'enthusiasm';
  if (question) return 'curiosity';
  if (/^(هنا يجي|لاحظ وش|اكتشفنا)/u.test(t)) return 'discovery';
  if (/^(خلنا|يلا)/u.test(t)) return 'enthusiasm';
  if (/(?:نسميه|تعريف|نعني ب)/u.test(t)) return 'definition-pace';
  if (/^(نعوض|نطرح|نقسم|نحسب|نقارن|نستنتج|الحين)/u.test(t)) return 'focused-explanation';
}
export type Performance = ReturnType<typeof boardPerformance>;
export function performanceKey(base: string, settings: unknown) {
  return (
    'fp1:' +
    createHash('sha256')
      .update(JSON.stringify([BOARD_RECIPE, base, settings]))
      .digest('base64url')
  );
}

// No shell, file names, transcript or authored strings reach the filter graph.
async function filterMp3(bytes: Uint8Array, p: Performance): Promise<Buffer> {
  const filters = [
    ...(p.tempo === 1 ? [] : ['atempo=' + p.tempo]),
    ...(p.accent ? ["volume='if(lt(t,0.85),1.18,1)':eval=frame"] : []),
    'alimiter=limit=0.88:level=0:latency=1',
    'apad=pad_dur=' + p.pauseMs + 'ms',
  ];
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
        '-f',
        'mp3',
        '-i',
        'pipe:0',
        '-af',
        filters.join(','),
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
      { timeout: 30000, stdio: ['pipe', 'pipe', 'ignore'] },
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
        : reject(new AudioConcatError('board audio filter failed')),
    );
    child.stdin.end(bytes);
  });
}

export async function renderPerformance(
  audio: EpisodeSentenceAudio,
  p: Performance,
): Promise<EpisodeSentenceAudio> {
  if (audio.format !== 'mp3' || audio.segmentDurationsSeconds.length !== 1)
    throw new AudioConcatError('expected one Cartesia MP3');
  if (!p.pauseMs && !p.accent && p.tempo === 1) return audio;
  const bytes = await filterMp3(audio.bytes, p);
  const duration = inspectMp3(bytes).durationSeconds;
  const original = audio.segmentDurationsSeconds[0]!;
  const speech = duration - p.pauseMs / 1000;
  if (speech <= 0 || Math.abs(speech - original / p.tempo) > 0.18)
    throw new AudioConcatError('board audio duration drift');
  // libmp3lame produces 1105 samples of encoder + decoder delay in a raw stream.
  const delay = 1105 / 24;
  const words = validatedWords(audio.words, original * 1000, Infinity)?.map((w) => ({
    ...w,
    startMs: delay + w.startMs / p.tempo,
    endMs: Math.min(speech * 1000, delay + w.endMs / p.tempo),
    source: 'alignment' as const,
  }));
  return {
    bytes,
    format: 'mp3',
    segmentDurationsSeconds: [duration],
    words: validatedWords(words, speech * 1000, Infinity),
  };
}
