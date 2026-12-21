import type { SpokenScriptOptions } from './narration-script.js';

// Shared by the standalone voice and the Writer. Only the board needs a writing rule.
export const NAJDI_SPEECH =
  'Speak naturally throughout the lesson in modern Najdi Saudi Arabic (اللهجة النجدية المعاصرة). Use authentic Najdi grammar, vocabulary and sentence structure, even in technical explanations. Adding Saudi words to formal Arabic is insufficient. Speak directly to students in clear, conversational language understood across Saudi Arabia. Avoid heavy regional slang. Preserve scientific terminology, mathematical expressions and units. Read official textbook definitions and authorized quotations verbatim, then immediately resume Najdi.';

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
