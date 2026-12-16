import { buildWhiteboardRecoveryPrompt, type WhiteboardWriterOptions } from '@openmaic/generation';
import type { SceneOutline } from '@/lib/types/generation';
import { questionInstructions, type QuestionScope } from './questions';

const legacyCueRule =
  'Plan the narration and pen in the same order. Before returning each step, walk every cued operation in drawing order. Both ends of each exact phrase must move forward together or stay equal. Use a later occurrence for repeated words. For a dependent action, mention its target again after drawing it. Never reorder dependent operations or invent a cue.';
// Pre-migration transport strings for exact checkpoint lookup only.
const spokenInkContract = `
### Required writer transport for spoken steps (replaces the separate cue syntax above)
Use this input layout for every narrated step. The engine compiles it into the native sentences and ops described above. Keep all teaching, source, safety, checks, step IDs, visuals and operation fields. Change only the placement of speech and ops.
Each sentence is {"id":"unique","parts":[{"text":"spoken phrase","ops":[...]}]}. Do NOT output step.ops, step.say, sentence.text or operation.cue for these steps. No occurrence numbers. Silent steps still use sentences:[] and step.ops.
Split a natural continuous sentence at each new pen action. Put the operation inside the phrase starting at the exact spoken word it illustrates. Use a text-only part for a lead-in. Put only simultaneous actions together. Keep drawing dependencies in spoken order. Include all explanations and intermediate reasoning. Never reveal an answer early. The engine joins parts with one space, without pauses. Preserve punctuation and never split a word or formula.
Example step: {"id":"intro","title":"الميل","sentences":[{"id":"voice1","parts":[{"text":"نحدّد"},{"text":"الميل","ops":[{"op":"write","id":"slope","text":"الميل","x":1400,"y":100}]},{"text":"ثم نرجع إلى"},{"text":"الميل مرة ثانية.","ops":[{"op":"laser","target":"slope"}]}]}]}
Keep the usual episode envelope. Do not copy the example content.`;

// Only replace static protocol examples. Preserve the teaching policy,
// approved lesson, safety rules and widget vocabulary verbatim.
function spokenPrompt(system: string, user: string) {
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
      legacyCueRule,
      'Use sentences with ordered parts. Put ops only inside the corresponding spoken part of narrated steps. Never duplicate fields at step level. Keep dependent operations after their targets.',
    ),
  ] as const;
}

/** Reconstruct exact inputs for old saved responses. Never use these for a model call. */
export function legacyEpisodeInputs(
  episode: SceneOutline,
  options: WhiteboardWriterOptions,
  instructions: (string | undefined)[],
  questions?: QuestionScope,
) {
  const legacy = buildWhiteboardRecoveryPrompt(episode, {
    ...options,
    correctiveContext: [options.correctiveContext, legacyCueRule, ...instructions]
      .filter(Boolean)
      .join('\n\n'),
  });
  const oldSystem =
    legacy.system +
    (questions
      ? '\nEnabled reporting side channel: include checks beside program as specified in the native interaction contract. Give every referenced step an explicit id and at least one sentence. If checks are present, narrate every step.'
      : '');
  const [spokenSystem, spokenUser] = spokenPrompt(oldSystem, legacy.user);
  const legacyUser = questions
    ? spokenUser.replace(questionInstructions(questions), () =>
        questionInstructions(questions, true),
      )
    : spokenUser;
  return [
    [spokenSystem, spokenUser],
    ...(legacyUser !== spokenUser ? [[spokenSystem, legacyUser]] : []),
    [oldSystem, legacy.user],
    [oldSystem + spokenInkContract, legacy.user],
  ];
}
