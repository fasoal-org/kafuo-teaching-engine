import type { SpokenScriptOptions } from './narration-script.js';

// Shared by the standalone voice and the Writer. Only the board needs a writing rule.
export const NAJDI_SPEECH =
  'Speak naturally throughout the lesson in modern Najdi Saudi Arabic (اللهجة النجدية المعاصرة). Use authentic Najdi grammar, vocabulary and sentence structure, even in technical explanations. Adding Saudi words to formal Arabic is insufficient. Speak directly to students in clear, conversational language understood across Saudi Arabia. Avoid heavy regional slang. Preserve scientific terminology, mathematical expressions and units. Read official textbook definitions and authorized quotations verbatim, then immediately resume Najdi.';

export const ARABIC_MATH_BOARD_LANGUAGE = `Written board content only: Use clear, grammatically correct formal academic Arabic with the precision of a Saudi mathematics textbook editor. Ensure correct spelling, word forms, grammatical agreement and natural headings.

Spoken narration: Maintain the approved natural Najdi dialect.

Use accurate Saudi curriculum mathematical terminology in both. Never invent terms or reproduce obvious transcription errors in your own wording.

Read official definitions and protected quotations verbatim. Keep humor away from sensitive or sacred passages. Give no clues before an authorized reveal.`;

export const ARABIC_MATH_REVIEW =
  '- Proofread every title, board element and spoken sentence for spelling, grammar and mathematical terminology. Preserve natural Najdi speech. Correct linguistic errors without changing mathematical meaning or protected text.';

// A stored register is a routing key. Keep it stable across admissions and
// recovery. The current Writer and Planner read the same language brief.
export function whiteboardLanguagePolicy(register: SpokenScriptOptions['register']) {
  switch (register) {
    case 'saudi-white-spoken':
      return NAJDI_SPEECH + '\n\nUse formal academic Arabic for all written whiteboard content.';
    case 'msa':
      return "Use clear Modern Standard Arabic suited to the students' level for all visible content and narration. Write spoken text in Arabic script only.";
    default:
      return '';
  }
}
