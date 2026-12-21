import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readCartesiaStream, readQwenStream } from '@/lib/audio/episode-word-timing';

const info = vi.hoisted(() => vi.fn());
vi.mock('@/lib/logger', () => ({ createLogger: () => ({ info }) }));
beforeEach(() => {
  info.mockClear();
});
afterEach(() => {
  expect(JSON.stringify(info.mock.calls)).not.toContain('نقارن');
});

function stream(frames: unknown[]) {
  return frames.map((frame) => 'data: ' + JSON.stringify(frame)).join('\n');
}

function cartesia(timestamps?: unknown) {
  return readCartesiaStream(
    stream([
      { type: 'chunk', data: 'AQI=' },
      ...(timestamps === undefined ? [] : [{ type: 'timestamps', word_timestamps: timestamps }]),
      { type: 'done', done: true },
    ]),
    'نقارن، نَقارن',
  );
}

const valid = { words: ['نقارن', 'نقارن'], start: [0, 0.3], end: [0.2, 0.5] };

it.each([
  ['no_words', undefined],
  ['malformed', { ...valid, start: [0] }],
  ['token_mismatch', { ...valid, words: ['نقارن', 'نحسب'] }],
  ['incomplete', { words: ['نقارن'], start: [0], end: [0.2] }],
  ['invalid_time', { ...valid, start: [0, 0.1] }],
] as const)(
  'keeps completed audio and diagnoses Cartesia %s without transcript data',
  (reason, timestamps) => {
    expect(cartesia(timestamps)).toEqual({ audio: Uint8Array.of(1, 2), words: undefined });
    expect(info).toHaveBeenCalledExactlyOnceWith('speech.episode.word_timing_stream', {
      provider: 'cartesia',
      reason,
    });
  },
);

it('retains separate measured offsets for repeated Arabic words with diacritics', () => {
  expect(cartesia(valid).words).toEqual([
    { start: 0, end: 5, startMs: 0, endMs: 200, source: 'provider' },
    { start: 7, end: 13, startMs: 300, endMs: 500, source: 'provider' },
  ]);
  expect(info).not.toHaveBeenCalled();
});

it.each([
  ['malformed', { index: 0, words: [{ text: 'نقارن' }] }],
  ['malformed', { index: 0, words: 'نقارن' }],
  ['no_words', { index: 0 }],
  ['multiple_sentences', { index: 1, words: [] }],
] as const)('diagnoses Qwen %s only after a complete response (case %#)', (reason, sentence) => {
  const frame = { output: { type: 'sentence-synthesis', audio: { data: 'AQI=' }, sentence } };
  expect(() => readQwenStream(stream([frame]), 'نقارن')).toThrow(/Incomplete/);
  expect(info).not.toHaveBeenCalled();
  expect(
    readQwenStream(stream([frame, { output: { finish_reason: 'stop' } }]), 'نقارن').words,
  ).toBeUndefined();
  expect(info).toHaveBeenCalledExactlyOnceWith('speech.episode.word_timing_stream', {
    provider: 'qwen',
    reason,
  });
});

it('accepts a later complete Qwen word list after a malformed placeholder', () => {
  const result = readQwenStream(
    stream([
      {
        output: { type: 'sentence-synthesis', audio: { data: 'AQI=' }, sentence: { words: null } },
      },
      {
        output: {
          type: 'sentence-end',
          sentence: { words: [{ text: 'نقارن', begin_time: 10, end_time: 90 }] },
        },
      },
      { output: { finish_reason: 'stop' } },
    ]),
    'نقارن',
  );
  expect(result.words).toEqual([{ start: 0, end: 5, startMs: 10, endMs: 90, source: 'provider' }]);
  expect(info).not.toHaveBeenCalled();
});
