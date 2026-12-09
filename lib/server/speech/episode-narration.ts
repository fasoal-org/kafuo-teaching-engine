import type { WhiteboardProgram } from '@openmaic/dsl';
import { prepareNarration, type PreparedNarration } from './prepare';

export interface PreparedEpisodeSentence extends PreparedNarration {
  stepId: string;
  sentenceId: string;
}

/**
 * Prepare the sentences of an authored board program in narration order. The
 * ids come from the program and survive text edits. Each plan's spans map UTF-16
 * offsets in `context.originalText` to offsets in that sentence's `plan.sentText`.
 */
export async function prepareEpisodeNarration(
  program: WhiteboardProgram,
  input: Omit<Parameters<typeof prepareNarration>[0], 'text'>,
): Promise<PreparedEpisodeSentence[]> {
  const prepared: PreparedEpisodeSentence[] = [];
  for (const step of program.steps) {
    for (const sentence of step.sentences) {
      const narration = await prepareNarration({ ...input, text: sentence.text });
      prepared.push({ stepId: step.id, sentenceId: sentence.id, ...narration });
    }
  }
  return prepared;
}
