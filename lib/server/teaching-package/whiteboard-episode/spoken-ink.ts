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

export function compileSpokenInk(step: Row, index: number, reserved: Set<string>) {
  if (!Array.isArray(step.sentences) || !step.sentences.some((s) => row(s) && 'parts' in s)) return;
  const fail = (message: string): never => {
    throw new WhiteboardWriterError(
      'WHITEBOARD_WRITER_INVALID_PROGRAM',
      '/program/steps/' + index,
      message,
    );
  };
  const external = step.ops;
  if (external !== undefined && !Array.isArray(external))
    return fail('Step operations must be an array');
  const ops: Row[] = [];
  const sentences = step.sentences.map((s: unknown, si: number) => {
    if (!row(s)) return fail('Each sentence must be an object');
    if (!('parts' in s) && typeof s.text === 'string') return s;
    if (Object.keys(s).some((k) => !['id', 'text', 'parts'].includes(k)))
      return fail('Use only id and parts on the sentence, put ops on each spoken part');
    if (!Array.isArray(s.parts)) return fail('Sentence parts must be an array');
    if (!s.parts.length) {
      if (typeof s.text === 'string' && s.text.trim()) return { id: s.id, text: s.text };
      return fail('Sentence parts cannot be empty without spoken text');
    }
    let id = s.id;
    if (id === undefined) {
      const base = 'spoken-' + (index + 1) + '-' + (si + 1);
      id = base;
      let suffix = 1;
      while (reserved.has(String(id))) id = base + '-' + suffix++;
      reserved.add(String(id));
    }
    if (typeof id !== 'string' || !id.trim()) return fail('Use a nonempty sentence id');
    let text = '';
    for (const input of s.parts) {
      // Some JSON providers collapse text-only parts to strings or include
      // empty separators. Never infer timing for an operation with no words.
      const part =
        typeof input === 'string'
          ? { text: input }
          : row(input) &&
              'speech' in input &&
              !('text' in input) &&
              Object.keys(input).every((k) => k === 'speech' || k === 'ops')
            ? { text: input.speech, ops: input.ops }
            : input;
      if (
        row(part) &&
        typeof part.text === 'string' &&
        !part.text.trim() &&
        (part.ops === undefined || (Array.isArray(part.ops) && !part.ops.length)) &&
        Object.keys(part).every((k) => k === 'text' || k === 'ops')
      )
        continue;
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
        ops.push({ ...op, cue: { sentenceId: id, text: word[0], occurrence } });
      }
    }
    if (!text) return fail('Sentence parts cannot be empty without spoken text');
    if (s.text !== undefined && s.text !== text)
      return fail('Remove conflicting sentence text and use parts only');
    return { id, text };
  });
  // Accept the native layout only when it is the sole source of actions.
  // Every external action must carry a real anchor for the native parser.
  if (Array.isArray(external) && external.length) {
    if (ops.length || external.some((op) => !row(op) || (!row(op.cue) && op.cue !== 'same')))
      return fail('Put operations inside spoken parts only');
  } else step.ops = ops;
  step.sentences = sentences;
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
