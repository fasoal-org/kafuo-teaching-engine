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
  const fail = (message: string): never => {
    throw new WhiteboardWriterError(
      'WHITEBOARD_WRITER_INVALID_PROGRAM',
      '/program/steps/' + index,
      message,
    );
  };
  if (step.ops !== undefined && (!Array.isArray(step.ops) || step.ops.length))
    return fail('Put operations inside spoken parts only');
  const ops: Row[] = [];
  const sentences = step.sentences.map((s: unknown) => {
    // A plain narration-only sentence creates no competing timing source.
    if (row(s) && !('parts' in s) && typeof s.text === 'string') return s;
    if (
      !row(s) ||
      typeof s.id !== 'string' ||
      !s.id.trim() ||
      !Array.isArray(s.parts) ||
      !s.parts.length ||
      Object.keys(s).some((k) => k !== 'id' && k !== 'parts' && k !== 'text')
    )
      return fail('Use a sentence id and a nonempty parts array');
    let text = '';
    for (const part of s.parts) {
      if (
        !row(part) ||
        typeof part.text !== 'string' ||
        !part.text.trim() ||
        Object.keys(part).some((k) => k !== 'text' && k !== 'ops')
      )
        return fail('Use nonempty spoken text and optional ops in each part');
      const phrase = part.text.trim();
      const start = text.length + (text ? 1 : 0);
      text += (text ? ' ' : '') + phrase;
      if (part.ops === undefined) continue;
      if (!Array.isArray(part.ops)) return fail('Part ops must be an array');
      if (!part.ops.length) continue;
      // Use the actual spoken slice, including attached Arabic particles.
      // Pick the first complete lexical word so punctuation cannot skew timing.
      const word = /[\p{L}\p{M}\p{N}_]+/u.exec(phrase);
      if (!word) return fail('Anchor operations to a spoken word');
      const spans = whiteboardCueSpans(text, word[0]);
      const occurrence = spans.findIndex((span) => span.start === start + word.index) + 1;
      if (!occurrence) return fail('Anchor operations to a complete word');
      for (const op of part.ops) {
        if (!row(op) || 'cue' in op) return fail('Remove explicit cues from part operations');
        ops.push({ ...op, cue: { sentenceId: s.id, text: word[0], occurrence } });
      }
    }
    if (s.text !== undefined && s.text !== text)
      return fail('Remove conflicting sentence text and use parts only');
    return { id: s.id, text };
  });
  step.sentences = sentences;
  step.ops = ops;
}

// Only replace static protocol examples. Preserve the teaching policy,
// approved lesson, safety rules and widget vocabulary verbatim.
export function spokenPrompt(system: string, user: string) {
  const header = '## Native Kafuo contract';
  const layout = '### Board layout and continuity';
  const cue = 'For a word-anchored operation, supply';
  const strategy = 'Choose a visual strategy for the objective';
  const start = system.indexOf(header);
  const board = system.indexOf(layout, start);
  const old = system.indexOf(cue, board);
  const end = system.indexOf(strategy, old);
  if (start < 0 || board <= start || old <= board || end <= old)
    return [system + spokenInkContract, user] as const;
  const prefix = system
    .slice(0, start)
    .replace(/## 3\. JSON structure[^#]*?(?=## 4\. Operations)/g, '')
    .replace(/### 5\.3 Example[^#]*?(?=## 6\. Layout rules)/g, '')
    .replace("Every sentence object's", "Every spoken part's");
  const contract = spokenInkContract.slice(spokenInkContract.indexOf('Each sentence is'));
  const output =
    prefix +
    header +
    '\n' +
    'Return only {"type":"whiteboard-episode","formatVersion":1,"program":{"episodeId":"given ID","title":"lesson title","lang":"given BCP-47 language","steps":[...]}}. Include only enabled reporting side channels. Give each step a unique id, title and ordered sentences. Keep all teaching ideas, diagram details and reasoning. Give every object and sentence a unique id.\n### Cue order within each step\n' +
    contract +
    '\n\n' +
    system.slice(board, old) +
    system
      .slice(end)
      .replace('with a word-anchored `cue`', 'inside the spoken part naming it')
      .replace('every cue matches its sentence', 'each part contains its own operations');
  return [
    output,
    user.replace(
      'Plan the narration and pen in the same order. Before returning each step, walk every cued operation in drawing order. Both ends of each exact phrase must move forward together or stay equal. Use a later occurrence for repeated words. For a dependent action, mention its target again after drawing it. Never reorder dependent operations or invent a cue.',
      'Use sentences with ordered parts. Put ops only inside the corresponding spoken part of narrated steps. Never duplicate fields at step level. Keep dependent operations after their targets.',
    ),
  ] as const;
}
