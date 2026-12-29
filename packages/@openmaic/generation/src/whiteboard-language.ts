import type { SpokenScriptOptions } from './narration-script.js';

// Shared by the standalone voice and the Writer. Only the board needs a writing rule.
const NAJDI_STYLE =
  'Speak naturally throughout the lesson in modern Najdi Saudi Arabic (اللهجة النجدية المعاصرة). Use authentic Najdi grammar, vocabulary and sentence structure, even in technical explanations. Adding Saudi words to formal Arabic is insufficient. Speak directly to students in clear, conversational language understood across Saudi Arabia. Avoid heavy regional slang. Preserve scientific terminology, mathematical expressions and units.';

export const NAJDI_SPEECH = `${NAJDI_STYLE} Read official textbook definitions and authorized quotations verbatim, then immediately resume Najdi.`;

export const NAJDI_MATH_EXPLANATIONS = `${NAJDI_STYLE}

Keep every teacher sentence conversational Najdi from the first word, including introductions, definitions, postulates, theorems, questions, calculations and proofs. Never recite the formal textbook statement before explaining it. Point to the board and convey its full meaning directly in Najdi. Preserve every condition, quantifier, exception, given, proof reason and requested task. Say mathematical notation accurately, including coefficients, grouping, signs and units. Keep curriculum terms exact.

Put the exact textbook wording in formal Arabic on the board at its assigned reveal. A direction to read or state ordinary mathematics applies verbatim only to the written statement. Only sacred text or an explicitly protected quotation requiring literal recitation may be quoted aloud verbatim. Ordinary textbook statements are not protected quotations. Respect pauses and reveal order. Verify the speech against the visible mathematics and build cues from the actual spoken words.`;

const MATH_BOARD_STYLE = `Written board content only: Use clear, grammatically correct formal academic Arabic with the precision of a Saudi mathematics textbook editor. Ensure correct spelling, word forms, grammatical agreement and natural headings.

Spoken narration: Maintain the approved natural Najdi dialect.

Use accurate Saudi curriculum mathematical terminology in both. Never invent terms or reproduce obvious transcription errors in your own wording.`;

export const ARABIC_MATH_BOARD_LANGUAGE = `${MATH_BOARD_STYLE}

Read official definitions and protected quotations verbatim. Keep humor away from sensitive or sacred passages. Give no clues before an authorized reveal.`;

export const NAJDI_MATH_BOARD_LANGUAGE = `${MATH_BOARD_STYLE}

Display textbook statements verbatim and explain them in your own Najdi words. Keep humor away from sensitive or sacred passages. Give no clues before an authorized reveal.`;

export const ARABIC_MATH_REVIEW =
  '- Proofread every title, board element and spoken sentence for spelling, grammar and mathematical terminology. Preserve natural Najdi speech. Correct linguistic errors without changing mathematical meaning or protected text.';

export function najdiDefinitionReview(text: string) {
  return text.replace(
    'exact definitions shown, spoken and explained where introduced',
    'exact definitions displayed and fully explained in Najdi where introduced',
  );
}

export const NAJDI_MATH_READINGS = `${NAJDI_SPEECH}

When an assigned reading quotes a textbook definition, postulate or theorem, keep the book's formal Arabic wording intact and read it with natural Saudi pronunciation. Give the statement its own sentence ID in the board program. Keep an introduction, reference number and commentary outside that sentence. Use further separate sentences for longer quotations. Preserve the source's qualifications and read notation aloud accurately.

Resume conversational Najdi in the very next teacher sentence. Explain the idea in your own words, including during calculations and proofs. Keep the precise mathematical terms, coefficients, signs and units. Check the transition after each reading and the agreement of each spoken expression with the board. Respect the planned pauses and reveal order.`;

// A stored register is a routing key. Keep it stable across admissions and
// recovery. The current Writer and Planner read the same language brief.
export function whiteboardLanguagePolicy(register: SpokenScriptOptions['register'], najdiExplanations = false) {
  switch (register) {
    case 'saudi-white-spoken':
      return (najdiExplanations ? NAJDI_MATH_EXPLANATIONS : NAJDI_SPEECH) +
        '\n\nUse formal academic Arabic for all written whiteboard content.';
    case 'msa':
      return "Use clear Modern Standard Arabic suited to the students' level for all visible content and narration. Write spoken text in Arabic script only.";
    default:
      return '';
  }
}
