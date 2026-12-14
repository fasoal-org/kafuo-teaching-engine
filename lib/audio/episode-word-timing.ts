import type { WhiteboardWordTiming } from '@openmaic/dsl';

// Match complete spoken units in order. Never search past omitted words or
// assign offsets in normalized speech to different authored text.
function matchWords(
  text: string,
  events: unknown[],
  scale = 1000,
): WhiteboardWordTiming[] | undefined {
  const tokens = Array.from(text.matchAll(/[^\s،؛؟,.!?]+/gu));
  const result: WhiteboardWordTiming[] = [];
  const clean = (s: string) => s.replace(/[\s،؛؟,.!?\u064b-\u065f\u0670]/gu, '');
  for (const event of events) {
    if (!event || typeof event !== 'object') return;
    const { words, start, end } = event as Record<string, unknown>;
    if (
      !Array.isArray(words) ||
      !Array.isArray(start) ||
      !Array.isArray(end) ||
      words.length !== start.length ||
      start.length !== end.length
    )
      return;
    for (let i = 0; i < words.length; i++) {
      const token = tokens[result.length];
      if (
        !token ||
        typeof words[i] !== 'string' ||
        !clean(words[i]) ||
        clean(token[0]) !== clean(words[i]) ||
        !Number.isFinite(start[i]) ||
        !Number.isFinite(end[i]) ||
        end[i] <= start[i] ||
        start[i] * scale < (result.at(-1)?.endMs ?? 0)
      )
        return;
      result.push({
        start: token.index!,
        end: token.index! + token[0].length,
        startMs: start[i] * scale,
        endMs: end[i] * scale,
        source: 'provider',
      });
    }
  }
  return result.length && result.length === tokens.length ? result : undefined;
}

export function readCartesiaStream(body: string, text: string) {
  const chunks: Uint8Array[] = [];
  const timings: unknown[] = [];
  let done = false;
  for (const line of body.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const frame = JSON.parse(line.slice(5));
    if (done || frame.type === 'error' || frame.status_code >= 400)
      throw new Error('Cartesia TTS stream error');
    if (frame.type === 'chunk') {
      if (
        typeof frame.data !== 'string' ||
        !frame.data.length ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(frame.data)
      )
        throw new Error('Invalid Cartesia audio chunk');
      chunks.push(Uint8Array.from(atob(frame.data), (c) => c.charCodeAt(0)));
    }
    if (frame.type === 'timestamps') timings.push(frame.word_timestamps);
    if (frame.type === 'done' && frame.done === true) done = true;
  }
  if (!done || !chunks.length) throw new Error('Incomplete Cartesia TTS stream');
  return { audio: joinChunks(chunks), words: matchWords(text, timings) };
}
function joinChunks(chunks: Uint8Array[]) {
  const audio = new Uint8Array(chunks.reduce((n, b) => n + b.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    audio.set(chunk, offset);
    offset += chunk.length;
  }
  return audio;
}

// DashScope's SpeechSynthesizer reports milliseconds. A sentence-end frame
// can repeat a complete list already seen during synthesis.
export function readQwenStream(body: string, text: string) {
  const chunks: Uint8Array[] = [];
  const words = new Map<string, { text: string; begin_time: number; end_time: number }>();
  let done = false,
    usable = true;
  for (const line of body.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const { output } = JSON.parse(line.slice(5));
    if (done || !output) throw new Error('Invalid Qwen speech event');
    if (output.type === 'sentence-synthesis') {
      const data = output.audio?.data;
      if (typeof data !== 'string' || !data.length || !/^[A-Za-z0-9+/]+={0,2}$/.test(data))
        throw new Error('Invalid Qwen audio chunk');
      chunks.push(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
    }
    const sentence = output.sentence;
    if (sentence?.index > 0) usable = false;
    if (Array.isArray(sentence?.words)) {
      for (const w of sentence.words) {
        if (
          typeof w?.text !== 'string' ||
          !Number.isFinite(w.begin_time) ||
          !Number.isFinite(w.end_time)
        ) {
          usable = false;
          continue;
        }
        words.set(JSON.stringify([w.text, w.begin_time, w.end_time]), w);
      }
    }
    done = output.finish_reason === 'stop';
  }
  if (!done || !chunks.length) throw new Error('Incomplete Qwen TTS stream');
  const list = Array.from(words.values());
  return {
    audio: joinChunks(chunks),
    words: usable
      ? matchWords(
          text,
          [
            {
              words: list.map((w) => w.text),
              start: list.map((w) => w.begin_time),
              end: list.map((w) => w.end_time),
            },
          ],
          1,
        )
      : undefined,
  };
}
