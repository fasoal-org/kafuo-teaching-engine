import type { WhiteboardProgram } from '@openmaic/dsl';
import { findDeliveryCueLeaks } from './delivery-cue-leak';
import { prepareNarration, type PreparedNarration } from './prepare';

export interface PreparedEpisodeSentence extends PreparedNarration {
  stepId: string;
  sentenceId: string;
}

function refuseDeliveryCueLeak(text: string): void {
  if (findDeliveryCueLeaks(text).length > 0) {
    throw new Error(
      'Remove delivery directions from the whiteboard episode narration before synthesis.',
    );
  }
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
  // The speech binding also joins these sentences for captions. Check that exact
  // text so a cue split across authored sentence boundaries cannot survive.
  refuseDeliveryCueLeak(
    program.steps.flatMap(({ sentences }) => sentences.map(({ text }) => text)).join(' '),
  );
  const prepared: PreparedEpisodeSentence[] = [];
  for (const step of program.steps) {
    for (const sentence of step.sentences) {
      const narration = await prepareNarration({ ...input, text: sentence.text });
      if (narration.plan.sentText !== sentence.text) refuseDeliveryCueLeak(narration.plan.sentText);
      prepared.push({ stepId: step.id, sentenceId: sentence.id, ...narration });
    }
  }
  return prepared;
}
