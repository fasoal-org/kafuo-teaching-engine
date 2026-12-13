import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { StepNarrationPlan } from '@/lib/server/teaching-package/whiteboard-episode/step-narration';

const STAGE = 'step-audio-test';
const MARKER = '.native-narration-protected';
const PLAN: StepNarrationPlan = {
  sourceFileName: 'tts-source.wav',
  fileName: `tts-step-${'a'.repeat(64)}.wav`,
  stepId: 'authorized-step',
  format: 'wav',
  sourceDurationMs: 7 / 24,
  startMs: 2 / 24,
  endMs: 5 / 24,
  durationMs: 3 / 24,
  sentences: [],
};

function wav(samples: number[]): Buffer {
  const bytes = Buffer.alloc(44 + samples.length * 2);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(24_000, 24);
  bytes.writeUInt32LE(48_000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((sample, index) => bytes.writeInt16LE(sample, 44 + index * 2));
  return bytes;
}

describe('prepareStepNarration storage', () => {
  let root: string;
  let stageRoot: string;
  let audio: string;
  let prepareStepNarration: typeof import('@/lib/server/speech/step-audio-file').prepareStepNarration;
  const source = wav([100, 101, 200, 201, 202, 900, 901]);

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(tmpdir(), 'native-step-wav-'));
    stageRoot = path.join(root, STAGE);
    audio = path.join(stageRoot, 'audio');
    await fs.mkdir(audio, { recursive: true });
    vi.resetModules();
    vi.stubEnv('OPENMAIC_CLASSROOMS_DIR', root);
    ({ prepareStepNarration } = await import('@/lib/server/speech/step-audio-file'));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.resetModules();
    await fs.rm(root, { recursive: true, force: true });
  });

  it('publishes exactly the step once for concurrent readers and marks the Stage', async () => {
    const original = path.join(audio, PLAN.sourceFileName);
    const derived = path.join(audio, PLAN.fileName);
    await fs.writeFile(original, source);
    expect(
      await Promise.all([prepareStepNarration(STAGE, PLAN), prepareStepNarration(STAGE, PLAN)]),
    ).toEqual([true, true]);
    expect((await fs.lstat(path.join(stageRoot, MARKER))).isFile()).toBe(true);
    expect(await fs.readFile(original)).toEqual(source);
    expect(await fs.readFile(derived)).toEqual(wav([200, 201, 202]));
    const first = await fs.stat(derived);
    expect(await prepareStepNarration(STAGE, PLAN)).toBe(true);
    expect((await fs.stat(derived)).ino).toBe(first.ino);
    expect((await fs.readdir(audio)).sort()).toEqual([PLAN.sourceFileName, PLAN.fileName].sort());
  });

  it('leaves a whole existing clip to its producer without requiring a file or marker', async () => {
    expect(await prepareStepNarration(STAGE, { ...PLAN, fileName: PLAN.sourceFileName })).toBe(
      true,
    );
    expect(await fs.readdir(stageRoot)).toEqual(['audio']);
    expect(await fs.readdir(audio)).toEqual([]);
  });

  it('refuses absent, symlinked, or oversized originals before marking the Stage', async () => {
    const original = path.join(audio, PLAN.sourceFileName);
    expect(await prepareStepNarration(STAGE, PLAN)).toBe(false);
    const sameStageAlias = path.join(audio, 'another.wav');
    await fs.writeFile(sameStageAlias, source);
    await fs.symlink(sameStageAlias, original);
    expect(await prepareStepNarration(STAGE, PLAN)).toBe(false);
    await fs.unlink(original);
    await fs.writeFile(original, source);
    await fs.truncate(original, 32 * 1024 * 1024 + 1);
    expect(await prepareStepNarration(STAGE, PLAN)).toBe(false);
    expect(await fs.readdir(stageRoot)).toEqual(['audio']);
    expect(await fs.readdir(audio)).not.toContain(PLAN.fileName);
  });

  it('rejects a noncanonical audio directory and never overwrites a conflicting derivative', async () => {
    const alternate = path.join(stageRoot, 'alternate');
    await fs.rename(audio, alternate);
    await fs.writeFile(path.join(alternate, PLAN.sourceFileName), source);
    await fs.symlink(alternate, audio);
    expect(await prepareStepNarration(STAGE, PLAN)).toBe(false);
    await fs.unlink(audio);
    await fs.rename(alternate, audio);
    const original = path.join(audio, PLAN.sourceFileName);
    const derived = path.join(audio, PLAN.fileName);
    const conflict = Buffer.from('unexpected file');
    await fs.writeFile(derived, conflict);
    expect(await prepareStepNarration(STAGE, PLAN)).toBe(false);
    expect(await fs.readFile(derived)).toEqual(conflict);
    expect(await fs.readFile(original)).toEqual(source);
  });

  it('cannot publish a derived file if the private Stage marker cannot be created', async () => {
    await fs.writeFile(path.join(audio, PLAN.sourceFileName), source);
    const invalidMarker = path.join(stageRoot, MARKER);
    await fs.mkdir(invalidMarker);
    expect(await prepareStepNarration(STAGE, PLAN)).toBe(false);
    expect(await fs.readdir(audio)).toEqual([PLAN.sourceFileName]);
  });

  it('accepts fractional 44.1 kHz MP3 timing only with the matching original clip', async () => {
    const frame = (value: number) => {
      // MPEG-1 Layer III, 128 kbps mono, 44.1 kHz, with no bit reservoir borrowing.
      const bytes = Buffer.alloc(417, value);
      bytes.set([0xff, 0xfb, 0x90, 0xc4, 0, 0]);
      return bytes;
    };
    const frameSeconds = 1_152 / 44_100;
    const frameMs = frameSeconds * 1_000;
    const step = frame(19);
    const plan: StepNarrationPlan = {
      ...PLAN,
      fileName: `tts-step-${'b'.repeat(64)}.mp3`,
      sourceFileName: 'tts-source.mp3',
      format: 'mp3',
      startMs: frameMs,
      endMs: 2 * frameMs,
      sourceDurationMs: 3 * frameMs,
      durationMs: frameMs,
      sentences: [{ sentenceId: 'only', startMs: 0, endMs: frameMs, source: 'segment' }],
    };
    const original = Buffer.concat([frame(11), step, frame(23)]);
    await fs.writeFile(path.join(audio, plan.sourceFileName), original);
    expect(await prepareStepNarration(STAGE, plan)).toBe(false);
    const cache = path.join(stageRoot, 'episode-sentence-audio');
    await fs.mkdir(cache);
    await fs.writeFile(
      path.join(cache, `fp1_${'x'.repeat(43)}.json`),
      JSON.stringify({
        format: 'mp3',
        bytes: step.toString('base64'),
        segmentDurationsSeconds: [frameSeconds],
      }),
    );
    expect(await prepareStepNarration(STAGE, plan)).toBe(true);
    expect(await fs.readFile(path.join(audio, plan.fileName))).toEqual(step);
    expect(await fs.readFile(path.join(audio, plan.sourceFileName))).toEqual(original);
  });
});
