import { whiteboardCueSpans } from '@openmaic/dsl';
import { WhiteboardWriterError } from '@openmaic/generation';

// Author a single source of truth. Only the existing native schema reaches
// validation, recovery, speech synthesis and the two student players.
export const spokenInkContract = `
### Required writer transport for spoken steps (replaces the separate cue syntax above)
Use this input layout for every narrated step. The engine compiles it into the native sentences and ops described above. Keep all teaching, source, safety, checks, step IDs, visuals and operation fields. Change only the placement of speech and ops.
Each sentence is {"id":"unique","parts":[{"text":"spoken phrase","ops":[...]}]}. Do NOT output step.ops, step.say, sentence.text or operation.cue for these steps. No occurrence numbers. Silent steps still use sentences:[] and step.ops.
Split a natural continuous sentence at each new pen action. Put the operation inside the phrase starting at the exact spoken word it illustrates. Use a text-only part for a lead-in. Put only simultaneous actions together. Keep drawing dependencies in spoken order. Include all explanations and intermediate reasoning. Never reveal an answer early. The engine joins parts with one space, without pauses. Preserve punctuation and never split a word or formula.
Example step: {"id":"intro","title":"الميل","sentences":[{"id":"voice1","parts":[{"text":"نحدّد"},{"text":"الميل","ops":[{"op":"write","id":"slope","text":"الميل","x":1400,"y":100}]},{"text":"ثم نرجع إلى"},{"text":"الميل مرة ثانية.","ops":[{"op":"laser","target":"slope"}]}]}]}
Keep the usual episode envelope. Do not copy the example content.`;

type Row = Record<string, unknown>;
const row = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);

export function compileSpokenInk(step: Row, index: number) {
  if (!Array.isArray(step.sentences) || !step.sentences.some((s) => row(s) && 'parts' in s)) return;
  const fail = (): never => {
    throw new WhiteboardWriterError(
      'WHITEBOARD_WRITER_INVALID_PROGRAM',
      '/program/steps/' + index,
      'Invalid spoken parts: give each sentence an id and ordered parts with text and optional ops. Never supply separate cues or step operations.',
    );
  };
  if (step.ops !== undefined && (!Array.isArray(step.ops) || step.ops.length)) return fail();
  const ops: Row[] = [];
  const sentences = step.sentences.map((s: unknown) => {
    if (
      !row(s) ||
      typeof s.id !== 'string' ||
      !s.id.trim() ||
      !Array.isArray(s.parts) ||
      !s.parts.length ||
      Object.keys(s).some((k) => k !== 'id' && k !== 'parts')
    )
      return fail();
    let text = '';
    for (const part of s.parts) {
      if (
        !row(part) ||
        typeof part.text !== 'string' ||
        !part.text.trim() ||
        Object.keys(part).some((k) => k !== 'text' && k !== 'ops')
      )
        return fail();
      const phrase = part.text.trim();
      const start = text.length + (text ? 1 : 0);
      text += (text ? ' ' : '') + phrase;
      if (part.ops === undefined) continue;
      if (!Array.isArray(part.ops)) return fail();
      if (!part.ops.length) continue;
      // Use the actual spoken slice, including attached Arabic particles.
      // Pick the first complete lexical word so punctuation cannot skew timing.
      const word = /[\p{L}\p{M}\p{N}_]+/u.exec(phrase);
      if (!word) return fail();
      const spans = whiteboardCueSpans(text, word[0]);
      const occurrence = spans.findIndex((span) => span.start === start + word.index) + 1;
      if (!occurrence) return fail();
      for (const op of part.ops) {
        if (!row(op) || 'cue' in op) return fail();
        ops.push({ ...op, cue: { sentenceId: s.id, text: word[0], occurrence } });
      }
    }
    return { id: s.id, text };
  });
  step.sentences = sentences;
  step.ops = ops;
}
