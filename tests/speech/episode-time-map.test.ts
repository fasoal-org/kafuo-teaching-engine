import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WhiteboardEpisodeContent, WhiteboardSegmentMap } from '@openmaic/dsl';
import { describe, expect, it, vi } from 'vitest';
import { resolveTeachingTtsRoute } from '@/lib/audio/teaching-tts-routing';
import { readSpeechConfig } from '@/lib/server/speech/config';
import {
  episodeSentenceTimeMap,
  probeEpisodeAudioRun,
} from '@/lib/server/speech/episode-alignment';
import { prepareEpisodeNarration } from '@/lib/server/speech/episode-narration';
import type { SynthesisRequest } from '@/lib/server/speech/narration-synthesis';

const episode: WhiteboardEpisodeContent = {
  type: 'whiteboard-episode',
  formatVersion: 1,
  program: {
    episodeId: 'episode-1',
    title: 'خطوة وحل',
    lang: 'ar-SA',
    steps: [
      {
        id: 'step-1',
        title: 'مسألة',
        say: 'نقارن بين النقطتين. الناتج هو أربعة.',
        sentences: [
          { id: 'question', text: 'نقارن بين النقطتين.' },
          { id: 'answer', text: 'الناتج هو أربعة.' },
        ],
        ops: [],
      },
    ],
  },
};

const beforeHold: WhiteboardSegmentMap = {
  durationMs: 7,
  segments: [
    { startMs: 0, endMs: 3, sentenceIds: ['question'] },
    { startMs: 3, endMs: 7, sentenceIds: ['question'] },
  ],
};
const afterHold: WhiteboardSegmentMap = {
  durationMs: 9,
  segments: [{ startMs: 0, endMs: 9, sentenceIds: ['answer'] }],
};

/** Synthetic one-channel PCM with an exact duration, without any spoken words. */
function wav(durationMs: number): Uint8Array {
  const bytes = Buffer.alloc(44 + durationMs * 48);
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
  bytes.writeUInt32LE(bytes.length - 44, 40);
  return bytes;
}

describe('measured episode sentence timing', () => {
  it('joins consecutive parts of one sentence and labels the result as segment timing', () => {
    const run = probeEpisodeAudioRun({
      bytes: wav(7),
      format: 'wav',
      segmentMap: beforeHold,
    });
    expect(run).toEqual({
      ...beforeHold,
      sentences: [{ sentenceId: 'question', startMs: 0, endMs: 7, source: 'segment' }],
    });
  });

  it('verifies complete authored coverage without joining audio runs across a hold', () => {
    const map = episodeSentenceTimeMap(episode, [beforeHold, afterHold]);
    expect(map).toEqual({
      formatVersion: 1,
      episodeId: 'episode-1',
      runs: [
        {
          ...beforeHold,
          sentences: [{ sentenceId: 'question', startMs: 0, endMs: 7, source: 'segment' }],
        },
        {
          ...afterHold,
          sentences: [{ sentenceId: 'answer', startMs: 0, endMs: 9, source: 'segment' }],
        },
      ],
    });
    expect(episodeSentenceTimeMap(episode, [afterHold, beforeHold])).toBeNull();
    expect(episodeSentenceTimeMap(episode, [beforeHold])).toBeNull();
    expect(episodeSentenceTimeMap(episode, [beforeHold, beforeHold])).toBeNull();
  });

  it('refuses shared segments or audio whose measurable duration disagrees', () => {
    const shared = {
      durationMs: 7,
      segments: [{ startMs: 0, endMs: 7, sentenceIds: ['question', 'answer'] }],
    };
    expect(probeEpisodeAudioRun({ bytes: wav(7), format: 'wav', segmentMap: shared })).toBeNull();
    expect(
      probeEpisodeAudioRun({ bytes: wav(8), format: 'wav', segmentMap: beforeHold }),
    ).toBeNull();
    expect(
      probeEpisodeAudioRun({
        bytes: new Uint8Array([1, 2, 3]),
        format: 'wav',
        segmentMap: beforeHold,
      }),
    ).toBeNull();
  });

  it.each([
    ['en', 'MATH', 'openai-tts'],
    ['ar-SA', 'CHEMISTRY', 'cartesia-tts'],
    ['ar-SA', 'MATH', 'qwen-tts'],
    ['ar-SA', 'UNKNOWN', 'fallback'],
  ])(
    'uses the single synthesis entry and probes %s %s (%s)',
    async (language, subjectCode, expected) => {
      const route = resolveTeachingTtsRoute({ language, subjectCode });
      expect(route?.providerId ?? 'fallback').toBe(expected);
      const temporaryRoot = await mkdtemp(join(tmpdir(), 'episode-time-map-'));
      vi.stubEnv('OPENMAIC_CLASSROOMS_DIR', temporaryRoot);
      vi.resetModules();
      try {
        const { synthesizeEpisodeNarrationRun } =
          await import('@/lib/server/speech/narration-synthesis');
        const config = readSpeechConfig({ SCIENTIFIC_TTS_MODE: 'off' });
        const sentences = await prepareEpisodeNarration(episode.program, {
          stage: null,
          config,
          fallback: {
            providerId: route?.providerId ?? 'qwen-tts',
            modelId: route?.modelId ?? 'qwen3-tts-flash',
            voice: 'fixture-voice',
            speed: 1,
          },
          route: null,
        });
        const words =
          expected === 'qwen-tts'
            ? [{ start: 0, end: 6, startMs: 1, endMs: 4, source: 'provider' as const }]
            : undefined;
        const synthesizeSentence = vi.fn(async (request: SynthesisRequest) => ({
          outcome: 'generated' as const,
          reason: request.reason,
          path: request.plan.path,
          audio: {
            bytes: wav(9),
            format: 'wav',
            durationSeconds: 0.009,
            segmentDurationsSeconds: [0.009],
            words,
          },
          warnings: [],
          usage: { segments: 1, preparedChars: request.action.text.length },
        }));
        const parts = new Map<string, string>();
        const input = {
          recovery: {
            read: async (k: string) => parts.get(k) ?? null,
            save: async (k: string, v: string) => {
              parts.set(k, v);
            },
            discard: async (k: string) => {
              parts.delete(k);
            },
          },
          action: {
            id: 'separate-answer',
            type: 'speech' as const,
            text: sentences[1]!.context.originalText,
          },
          stageId: 'stage-1',
          sentences: sentences.slice(1),
          config,
          synthesizeSentence,
        };
        await expect(
          synthesizeEpisodeNarrationRun({
            ...input,
            sentences: [
              sentences[0]!,
              { ...sentences[1]!, profile: { ...sentences[1]!.profile, voice: 'different' } },
            ],
          }),
        ).rejects.toThrow('speech identity');
        expect(synthesizeSentence).not.toHaveBeenCalled();
        const { timeMapRun, provenance } = await synthesizeEpisodeNarrationRun(input);
        expect(provenance.episodeRoute).toBe('default');
        expect(synthesizeSentence).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            measureSegments: true,
            persist: { kind: 'none' },
          }),
        );
        const restored = await synthesizeEpisodeNarrationRun({
          ...input,
          stageId: 'recovered-stage',
        });
        expect(restored.reused).toBe(true);
        expect(restored.timeMapRun).toEqual(timeMapRun);
        expect(synthesizeSentence).toHaveBeenCalledOnce();
        for (const key of parts.keys()) parts.set(key, '{corrupt');
        const repaired = await synthesizeEpisodeNarrationRun({ ...input, stageId: 'damaged' });
        expect(repaired.reused).toBe(false);
        expect(repaired.timeMapRun).toEqual(timeMapRun);
        expect(synthesizeSentence).toHaveBeenCalledTimes(2);
        const replayed = await synthesizeEpisodeNarrationRun({ ...input, stageId: 'after-repair' });
        expect(replayed.reused).toBe(true);
        expect(synthesizeSentence).toHaveBeenCalledTimes(2);
        parts.clear();
        expect(provenance.episodeSegmentMap).toEqual({
          ...afterHold,
          segments: [{ ...afterHold.segments[0], words }],
        });
        expect(
          episodeSentenceTimeMap(episode, [beforeHold, provenance.episodeSegmentMap])?.runs[1]
            ?.sentences[0]?.words,
        ).toEqual(words);
        expect(timeMapRun).toEqual({
          ...afterHold,
          sentences: [{ sentenceId: 'answer', startMs: 0, endMs: 9, source: 'segment', words }],
        });

        synthesizeSentence.mockImplementationOnce(async (request) => ({
          outcome: 'generated',
          reason: request.reason,
          path: request.plan.path,
          audio: {
            bytes: wav(9),
            format: 'wav',
            durationSeconds: 0.009,
            segmentDurationsSeconds: [0.004],
            words,
          },
          warnings: [],
          usage: { segments: 1, preparedChars: request.action.text.length },
        }));
        await expect(synthesizeEpisodeNarrationRun({ ...input, stageId: 'drift' })).rejects.toThrow(
          'episode sentence duration does not match the audio',
        );
        await expect(
          synthesizeEpisodeNarrationRun({ ...input, stageId: 'drift' }),
        ).resolves.toMatchObject({ timeMapRun });
      } finally {
        vi.unstubAllEnvs();
        await rm(temporaryRoot, { recursive: true, force: true });
      }
    },
  );
});

it('keeps provider timings only for a single measured sentence with ordered words', () => {
  const word = { start: 0, end: 6, startMs: 1, endMs: 4, source: 'provider' as const };
  const probe = (words: unknown[]) =>
    probeEpisodeAudioRun({
      bytes: wav(9),
      format: 'wav',
      segmentMap: { durationMs: 9, segments: [{ ...afterHold.segments[0], words }] },
    })?.sentences[0];
  expect(probe([word])?.words).toEqual([word]);
  for (const bad of [[word, word], [{ ...word, endMs: 10 }], [{ ...word, source: 'estimate' }]])
    expect(probe(bad)).toEqual({ sentenceId: 'answer', startMs: 0, endMs: 9, source: 'segment' });
});
