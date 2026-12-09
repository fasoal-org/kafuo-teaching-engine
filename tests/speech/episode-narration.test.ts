import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { NextRequest } from 'next/server';
import {
  whiteboardSegmentMapIssues,
  type WhiteboardProgram,
  type WhiteboardProgramSentence,
} from '@openmaic/dsl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readSpeechConfig } from '@/lib/server/speech/config';
import { prepareEpisodeNarration } from '@/lib/server/speech/episode-narration';
import { prepareNarration } from '@/lib/server/speech/prepare';
import { planEpisodeSentenceSegments } from '@/lib/server/speech/narration-synthesis';
import type { Scene } from '@/lib/types/stage';
import type { LegacySpeechAction } from '@/lib/types/action';

const { generateTTS, startUsage, finishUsage } = vi.hoisted(() => ({
  generateTTS: vi.fn(),
  startUsage: vi.fn(async () => ({ id: 'observed-provider-call' })),
  finishUsage: vi.fn(async () => {}),
}));
vi.mock('@/lib/persistence/generation-usage', () => ({
  startGenerationUsage: startUsage,
  finishGenerationUsage: finishUsage,
}));
vi.mock('@/lib/audio/tts-providers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audio/tts-providers')>()),
  generateTTS,
}));
vi.mock('@/lib/server/usage-storage', () => ({ recordGenerationUsage: vi.fn() }));
vi.mock('@/lib/server/provider-config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/provider-config')>()),
  getServerTTSProviders: () => ({ 'openai-tts': { disabled: false } }),
  resolveTTSApiKey: () => 'test-key',
  resolveTTSBaseUrl: () => undefined,
  resolveTTSModel: () => 'gpt-4o-mini-tts',
}));

const input: Omit<Parameters<typeof prepareNarration>[0], 'text'> = {
  stage: { subjectCode: 'MATH', language: 'ar-SA' },
  config: readSpeechConfig({
    SCIENTIFIC_TTS_MODE: 'on',
    SCIENTIFIC_TTS_SUBJECTS: 'MATH',
    SATTS_ALLOW_EXPERIMENTAL: 'true',
    TTS_AR_PROVIDER: 'openai-tts',
    TTS_AR_MODEL: 'gpt-4o-mini-tts-2025-12-15',
    TTS_AR_VOICE: 'marin',
  }),
  fallback: { providerId: 'openai-tts', modelId: 'gpt-4o-mini-tts', voice: 'alloy', speed: 1 },
  governedCredentials: () => ({ available: true, apiKey: 'test-key' }),
  route: null,
};

function program(first: WhiteboardProgramSentence[], second: WhiteboardProgramSentence[]) {
  return {
    episodeId: 'episode-1',
    title: 'معادلة بسيطة',
    lang: 'ar-SA',
    steps: [first, [], second].map((sentences, index) => ({
      id: `step-${index + 1}`,
      title: `Step ${index + 1}`,
      say: sentences.map(({ text }) => text).join(' '),
      sentences,
      ops: [],
    })),
  } satisfies WhiteboardProgram;
}

describe('prepareEpisodeNarration', () => {
  it('preserves authored order and matches ordinary prepared text, fingerprints, and spans', async () => {
    const first = { id: 'authored-intro', text: 'نحسب \\frac{x^2}{2} الآن.' };
    const second = { id: 'authored-step', text: 'نربط النقطتين ثم نحسب x² + 1.' };
    const third = { id: 'authored-reprise', text: second.text };
    const episode = program([first, second], [third]);

    const prepared = await prepareEpisodeNarration(episode, input);
    expect(prepared.map(({ stepId, sentenceId }) => [stepId, sentenceId])).toEqual([
      ['step-1', first.id],
      ['step-1', second.id],
      ['step-3', third.id],
    ]);
    expect(prepared[0]!.plan.sentText).toContain('سين تربيع');
    expect(prepared[0]!.plan.sentText).not.toContain('\\frac');
    expect(prepared[1]!.plan.fingerprint).toBe(prepared[2]!.plan.fingerprint);

    for (const { sentenceId, context, plan } of prepared) {
      const authored = [first, second, third].find(({ id }) => id === sentenceId)!;
      const standalone = await prepareNarration({ ...input, text: authored.text });
      expect(context.originalText).toBe(authored.text);
      expect(plan.sentText).toBe(standalone.plan.sentText);
      expect(plan.fingerprint).toBe(standalone.plan.fingerprint);
      expect(plan.spans).toEqual(standalone.plan.spans);

      let lastEnd = 0;
      for (const span of plan.spans) {
        expect(span.prepared.start).toBe(lastEnd);
        expect(span.source.start).toBeGreaterThanOrEqual(0);
        expect(span.source.end).toBeLessThanOrEqual(authored.text.length);
        lastEnd = span.prepared.end;
      }
      expect(lastEnd).toBe(plan.sentText.length);
    }
  });

  it('keeps sentence identity through an edit and leaves the adjacent fingerprint intact', async () => {
    const first = { id: 'editable', text: 'نحسب x² + 1.' };
    const second = { id: 'unchanged', text: 'نقارن الناتج.' };
    const before = await prepareEpisodeNarration(program([first, second], []), input);
    const after = await prepareEpisodeNarration(
      program([{ ...first, text: 'نحسب x² + 2.' }, second], []),
      input,
    );

    expect(after.map(({ sentenceId }) => sentenceId)).toEqual([first.id, second.id]);
    expect(after[0]!.plan.fingerprint).not.toBe(before[0]!.plan.fingerprint);
    expect(after[1]).toEqual(before[1]);
  });

  it('refuses a delivery cue split across authored sentences', async () => {
    const episode = program(
      [{ id: 'part-1', text: 'Start here. [soft' }],
      [{ id: 'part-2', text: 'voice] Continue with the calculation.' }],
    );
    await expect(prepareEpisodeNarration(episode, input)).rejects.toThrow(
      'Remove delivery directions from the whiteboard episode narration before synthesis.',
    );
  });

  it('returns no speech for a silent program', async () => {
    expect(await prepareEpisodeNarration(program([], []), input)).toEqual([]);
  });

  it('splits an oversized sentence to existing provider limits with normalization off', async () => {
    const sentence = { id: 'long', text: 'word '.repeat(160).trimEnd() };
    const [prepared] = await prepareEpisodeNarration(program([sentence], []), {
      ...input,
      config: readSpeechConfig({ SCIENTIFIC_TTS_MODE: 'off' }),
    });
    const { plan } = planEpisodeSentenceSegments(prepared!);
    expect(plan.segments.length).toBeGreaterThan(1);
    expect(plan.segments.every(({ text }) => text.length <= 600)).toBe(true);
    expect(plan.segments.map(({ text }) => text).join(' ')).toBe(sentence.text);
  });
});

/** Synthetic 24 kHz mono WAV. One millisecond encodes this sentence's marker. */
function sentenceWav(marker: number): Uint8Array {
  const bytes = Buffer.alloc(44 + 48);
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
  bytes.writeUInt32LE(48, 40);
  for (let offset = 44; offset < bytes.length; offset += 2) bytes.writeInt16LE(marker, offset);
  return bytes;
}

function heldEpisode(first = 'Look at the line.', after = 'The answer is four.'): Scene {
  const before = [first, 'Try this now.'];
  return {
    id: 'whiteboard-scene',
    stageId: 'lesson-1',
    title: 'Example',
    order: 1,
    type: 'whiteboard-episode',
    content: {
      type: 'whiteboard-episode',
      formatVersion: 1,
      program: program(
        before.map((text, index) => ({ id: `prompt-${index}`, text })),
        [{ id: 'solution', text: after }],
      ),
    },
    actions: [
      ...before.map((text, index) => ({ id: `intro-${index}`, type: 'speech' as const, text })),
      {
        id: 'attempt',
        type: 'activity',
        pattern: 'independent_application',
        prompt: 'Solve the problem.',
        inputType: 'free_text',
        evaluation: 'ack',
      },
      { id: 'answer', type: 'speech', text: after },
    ],
  };
}

function speechOf(scene: Scene): LegacySpeechAction[] {
  return (scene.actions ?? []).filter((action) => action.type === 'speech');
}

describe('TC-04 episode narration assets', () => {
  let root: string;

  beforeEach(async () => {
    vi.resetModules();
    root = await mkdtemp(join(tmpdir(), 'whiteboard-audio-'));
    vi.stubEnv('OPENMAIC_CLASSROOMS_DIR', root);
    vi.stubEnv('SCIENTIFIC_TTS_MODE', 'off');
    vi.stubEnv('TTS_BATCH_START_GAP_MS', '0');
    startUsage.mockClear();
    finishUsage.mockClear();
    generateTTS.mockReset().mockImplementation(async (_config: unknown, text: string) => ({
      audio: sentenceWav(text.startsWith('The answer') ? 5_000 : text.charCodeAt(0)),
      format: 'wav',
    }));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  it('joins each run and never includes the held answer bytes in the pre-hold asset', async () => {
    const { generateTTSForClassroom } = await import('@/lib/server/classroom-media-generation');
    const scene = heldEpisode();
    const result = await generateTTSForClassroom([scene], 'lesson-1', 'http://test');
    expect(result).toMatchObject({ generated: 2, failed: 0 });
    expect(generateTTS.mock.calls.map(([, text]) => text)).toEqual([
      'Look at the line.',
      'Try this now.',
      'The answer is four.',
    ]);
    expect(scene.actions?.map(({ type }) => type)).toEqual(['speech', 'activity', 'speech']);
    const [before, after] = speechOf(scene);
    const audioDir = join(root, 'lesson-1', 'audio');
    expect(await readdir(audioDir)).toHaveLength(2);
    const beforeBytes = await readFile(join(audioDir, basename(before!.audioUrl!)));
    const afterBytes = await readFile(join(audioDir, basename(after!.audioUrl!)));
    expect(beforeBytes.length).toBe(44 + 96);
    expect(beforeBytes.readInt16LE(44)).toBe('L'.charCodeAt(0));
    expect(beforeBytes.readInt16LE(44 + 48)).toBe('T'.charCodeAt(0));
    expect(afterBytes.length).toBe(44 + 48);
    expect(afterBytes.readInt16LE(44)).toBe(5_000);
    const beforeMap = before!.audioProvenance?.episodeSegmentMap;
    expect(whiteboardSegmentMapIssues(beforeMap)).toEqual([]);
    expect(beforeMap).toEqual({
      durationMs: 2,
      segments: [
        { startMs: 0, endMs: 1, sentenceIds: ['prompt-0'] },
        { startMs: 1, endMs: 2, sentenceIds: ['prompt-1'] },
      ],
    });
    expect(after!.audioProvenance?.episodeSegmentMap).toEqual({
      durationMs: 1,
      segments: [{ startMs: 0, endMs: 1, sentenceIds: ['solution'] }],
    });
    const cacheDir = 'episode-sentence-audio';
    const cached = await readdir(join(root, 'lesson-1', cacheDir));
    expect(cached).toHaveLength(3);
    const { GET } = await import('@/app/api/classroom-media/[classroomId]/[...path]/route');
    const request = new NextRequest(
      `http://test/api/classroom-media/lesson-1/${cacheDir}/${cached[0]}`,
    );
    expect(
      (
        await GET(request, {
          params: Promise.resolve({ classroomId: 'lesson-1', path: [cacheDir, cached[0]!] }),
        })
      ).status,
    ).toBe(404);
  });

  it('only synthesizes the edited sentence and keeps the release-bounded neighbor asset', async () => {
    const { generateTTSForClassroom } = await import('@/lib/server/classroom-media-generation');
    const previous = heldEpisode();
    const usageScope = { tenantId: 'tenant', generationAttemptId: 'attempt' };
    await generateTTSForClassroom([previous], 'lesson-1', 'http://test', { usageScope });
    expect(startUsage).toHaveBeenCalledTimes(3);
    expect(finishUsage).toHaveBeenCalledTimes(3);
    generateTTS.mockClear();
    startUsage.mockClear();
    finishUsage.mockClear();

    const edited = heldEpisode('Inspect the line.');
    const result = await generateTTSForClassroom([edited], 'lesson-1', 'http://test', {
      usageScope,
    });
    expect(startUsage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ scope: usageScope }),
    );
    expect(finishUsage).toHaveBeenCalledExactlyOnceWith(
      { id: 'observed-provider-call' },
      'succeeded',
      { seconds: 0.001 },
    );
    expect(generateTTS.mock.calls.map(([, text]) => text)).toEqual(['Inspect the line.']);
    expect(result).toMatchObject({ generated: 1, reused: 1, failed: 0 });
    expect(speechOf(edited)[0]!.audioUrl).not.toBe(speechOf(previous)[0]!.audioUrl);
    expect(speechOf(edited)[1]!.audioUrl).toBe(speechOf(previous)[1]!.audioUrl);
  });

  it.each([
    ['first run', '[whispers] Look at the line.', 'The answer is four.'],
    ['later run', 'Look at the line.', '(بهدوء) الناتج يساوي أربعة.'],
  ])(
    'refuses a delivery cue in the %s before any synthesis or reuse',
    async (_position, first, after) => {
      vi.stubEnv('LOG_LEVEL', 'warn');
      const { generateTTSForClassroom } = await import('@/lib/server/classroom-media-generation');
      const scene = heldEpisode(first, after);
      const content = structuredClone(scene.content);
      const speech = speechOf(scene);
      const spokenText = speech.map(({ text }) => text);
      for (const action of speech) {
        action.audioId = `stale-${action.id}`;
        action.audioUrl = `http://test/audio/${action.audioId}.wav`;
      }
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const result = await generateTTSForClassroom([scene], 'lesson-1', 'http://test');
        expect(result).toMatchObject({ generated: 0, reused: 0, failed: 1 });
        expect(generateTTS).not.toHaveBeenCalled();
        expect(startUsage).not.toHaveBeenCalled();
        expect(finishUsage).not.toHaveBeenCalled();
        expect(await readdir(join(root, 'lesson-1', 'audio'))).toEqual([]);
        expect(scene.content).toEqual(content);
        expect(scene.actions?.map(({ type }) => type)).toEqual([
          'speech',
          'speech',
          'activity',
          'speech',
        ]);
        expect(speech.map(({ text }) => text)).toEqual(spokenText);
        for (const action of speech) {
          expect(action.audioId).toBeUndefined();
          expect(action.audioUrl).toBeUndefined();
          expect(action.audioInvalidated).toBe(true);
        }
        const warning = warn.mock.calls.flat().join(' ');
        expect(warning).toContain(
          'Remove delivery directions from the whiteboard episode narration before synthesis.',
        );
        for (const text of spokenText) expect(warning).not.toContain(text);
      } finally {
        warn.mockRestore();
      }
    },
  );

  it('refuses a hold that splits an authored sentence before calling the provider', async () => {
    const { generateTTSForClassroom } = await import('@/lib/server/classroom-media-generation');
    const scene = heldEpisode();
    const first = speechOf(scene)[0]!;
    first.text = 'Look at';
    first.audioId = 'stale-audio';
    const result = await generateTTSForClassroom([scene], 'lesson-1', 'http://test');
    expect(result).toMatchObject({ generated: 0, failed: 1 });
    expect(generateTTS).not.toHaveBeenCalled();
    expect(first.audioId).toBeUndefined();
    expect(first.audioInvalidated).toBe(true);
  });
});
