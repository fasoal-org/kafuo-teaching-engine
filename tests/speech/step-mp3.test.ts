import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { joinMp3 } from '@/lib/server/speech/audio-concat';
import { reassembleRecordedMp3Step } from '@/lib/server/speech/step-mp3';
import type { StepNarrationPlan } from '@/lib/server/teaching-package/whiteboard-episode/step-narration';

// MPEG-2 Layer III, 24 kHz mono. Each frame has 576 samples and lasts 24 ms.
function frame(fill: number, { borrow = 0, xing = false } = {}): Buffer {
  const bytes = Buffer.alloc(384, fill);
  bytes.set([0xff, 0xf3, 0xc4, 0xc4, borrow]);
  if (xing) bytes.write('Xing', 13);
  return bytes;
}

const first = Buffer.concat([frame(11), frame(12, { borrow: 200 })]);
const next = frame(21);
const source = joinMp3([frame(1), first, next, frame(31)]).bytes;
const step: StepNarrationPlan = {
  fileName: 'tts-step.mp3',
  sourceFileName: 'tts-original.mp3',
  stepId: 'step-2',
  format: 'mp3',
  sourceDurationMs: 120,
  startMs: 24,
  endMs: 96,
  durationMs: 72,
  sentences: [
    { sentenceId: 'sentence-2', startMs: 0, endMs: 48, source: 'segment' },
    { sentenceId: 'sentence-3', startMs: 48, endMs: 72, source: 'segment' },
  ],
};

function cacheName(key: string): string {
  return `fp1_${key.repeat(43)}.json`;
}

function cacheJson(audio: Buffer, segmentDurationsSeconds: number[]): string {
  return JSON.stringify({
    format: 'mp3',
    bytes: audio.toString('base64'),
    segmentDurationsSeconds,
  });
}

let root: string;
let stage: string;
let cache: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'whiteboard-step-mp3-'));
  stage = path.join(root, 'stage');
  cache = path.join(stage, 'episode-sentence-audio');
  await mkdir(cache, { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function save(key: string, audio: Buffer, durations: number[]): Promise<void> {
  await writeFile(path.join(cache, cacheName(key)), cacheJson(audio, durations));
}

describe('protected native step MP3', () => {
  it('matches full cached sentences in source order and strips their private tags', async () => {
    const id3v2 = Buffer.from([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 4, 9, 9, 9, 9]);
    const id3v1 = Buffer.alloc(128);
    id3v1.write('TAG private recording metadata');
    await save('a', next, [0.024]);
    await save('z', Buffer.concat([id3v2, frame(0, { xing: true }), first, id3v1]), [0.048]);

    const result = await reassembleRecordedMp3Step(stage, source, step);
    expect(result && Buffer.from(result)).toEqual(Buffer.concat([first, next]));
  });

  it('never serves the merged frames as a fallback for a missing matching clip', async () => {
    await save('a', first, [0.048]);
    await save('b', frame(22), [0.024]);
    expect(await reassembleRecordedMp3Step(stage, source, step)).toBeNull();
  });

  it('withholds a sentence whose first frame borrows from before the clip', async () => {
    const requiresPredecessor = frame(21, { borrow: 1 });
    const merged = joinMp3([frame(1), first, requiresPredecessor, frame(31)]).bytes;
    await save('a', first, [0.048]);
    await save('b', requiresPredecessor, [0.024]);
    expect(await reassembleRecordedMp3Step(stage, merged, step)).toBeNull();
  });

  it('refuses sidecar durations that do not measure complete frames', async () => {
    await save('a', first, [0.04, 0.008]);
    await save('b', next, [0.024]);
    expect(await reassembleRecordedMp3Step(stage, source, step)).toBeNull();
  });

  it('fails closed on non-frame-aligned windows or mismatched source duration', async () => {
    await save('a', first, [0.048]);
    await save('b', next, [0.024]);
    const offset = { ...step, startMs: 25, endMs: 97 };
    expect(await reassembleRecordedMp3Step(stage, source, offset)).toBeNull();
    const duration = { ...step, sourceDurationMs: 121 };
    expect(await reassembleRecordedMp3Step(stage, source, duration)).toBeNull();
  });

  it('fails closed on an incompletely parsed MP3', async () => {
    await save('a', first, [0.048]);
    await save('b', next, [0.024]);
    expect(
      await reassembleRecordedMp3Step(stage, Buffer.concat([source, Buffer.from([0xff])]), step),
    ).toBeNull();
  });

  it('rejects an exact matching cache file outside the owning Stage', async () => {
    const outside = path.join(root, 'other-stage.json');
    await writeFile(outside, cacheJson(first, [0.048]));
    await symlink(outside, path.join(cache, cacheName('a')));
    await save('b', next, [0.024]);
    expect(await reassembleRecordedMp3Step(stage, source, step)).toBeNull();
  });

  it('rejects an aliased cache directory, even when every clip matches', async () => {
    await rm(cache, { recursive: true });
    const outside = path.join(root, 'other-cache');
    await mkdir(outside);
    await writeFile(path.join(outside, cacheName('a')), cacheJson(first, [0.048]));
    await writeFile(path.join(outside, cacheName('b')), cacheJson(next, [0.024]));
    await symlink(outside, cache);
    expect(await reassembleRecordedMp3Step(stage, source, step)).toBeNull();
  });
});
