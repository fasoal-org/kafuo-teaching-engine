import type { WhiteboardProgram, WhiteboardProgramSentence } from '@openmaic/dsl';
import { describe, expect, it } from 'vitest';
import { readSpeechConfig } from '@/lib/server/speech/config';
import { prepareEpisodeNarration } from '@/lib/server/speech/episode-narration';
import { prepareNarration } from '@/lib/server/speech/prepare';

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

  it('returns no speech for a silent program', async () => {
    expect(await prepareEpisodeNarration(program([], []), input)).toEqual([]);
  });
});
