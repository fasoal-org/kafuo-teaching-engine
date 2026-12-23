import { whiteboardCueSpans } from '@openmaic/dsl';
import { WhiteboardWriterError } from '@openmaic/generation';
import { TeachingPackageError } from '../errors';
import { isLinkRejection } from './board-links';
import { GUIDED_REASONS, isGuidedAuthoringRejection } from './guided-board-authoring';
import { isTimingError } from './timing-repair';
import { hasPenOperations, isPenRejection } from './writer-repair';

type Row = Record<string, unknown>;
const row = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);

// Only scene-local, closed parser diagnoses. Never persist model or exception text.
export function boardCorrectionCode(error: unknown) {
  let issue: WhiteboardWriterError;
  if (error instanceof WhiteboardWriterError) issue = error;
  else if (
    error instanceof TeachingPackageError &&
    error.code === 'SCENE_RUNTIME_UNAVAILABLE' &&
    row(error.details) &&
    typeof error.details.outlineId === 'string' &&
    (error.details.code === 'WHITEBOARD_WRITER_INVALID_PROGRAM' ||
      error.details.code === 'WHITEBOARD_NARRATION_ORDER')
  )
    issue = new WhiteboardWriterError(error.details.code, '', error.message);
  else return;
  if (isLinkRejection(issue)) return 'WB_SOURCE_LINK';
  if (isTimingError(issue)) return 'WB_CUE_TIMING';
  if (isPenRejection(issue)) return 'WB_PEN_TARGET';
  if (isGuidedAuthoringRejection(issue)) {
    if (issue.message === GUIDED_REASONS.extend) return 'WB_EXTEND_TARGET';
    if (
      issue.message === GUIDED_REASONS.inline ||
      issue.message.startsWith('inline math delimiters')
    )
      return 'WB_INLINE_MATH';
    return 'WB_GUIDED_FIELD';
  }
}

// A bad sentence id on ordinary ink used to reject even an unrelated valid pen
// gesture. Rebind only a literal phrase that occurs once in the entire step.
// Never move an effect, shared cue, question or answer between steps. The normal
// parser still checks cue order, narration and dependencies on the entire reply.
export function recoverInkCue(raw: string): string {
  if (!hasPenOperations(raw)) return raw;
  try {
    const root: unknown = JSON.parse(raw);
    if (!row(root) || !row(root.program) || !Array.isArray(root.program.steps)) return raw;
    let changed = false;
    for (const step of root.program.steps) {
      if (!row(step) || !Array.isArray(step.ops) || !Array.isArray(step.sentences)) return raw;
      const sentences: unknown[] = step.sentences;
      if (
        !sentences.every(row) ||
        sentences.some((s) => typeof s.id !== 'string' || typeof s.text !== 'string')
      )
        return raw;
      for (const [i, op] of step.ops.entries()) {
        if (
          !row(op) ||
          !['write', 'equation'].includes(String(op.op)) ||
          !row(op.cue) ||
          step.ops[i + 1]?.cue === 'same'
        )
          continue;
        const cue = op.cue,
          phrase = cue.text;
        if (
          typeof phrase !== 'string' ||
          !phrase.trim() ||
          typeof cue.sentenceId !== 'string' ||
          sentences.some((s) => s.id === cue.sentenceId) ||
          (cue.occurrence !== undefined && cue.occurrence !== 1)
        )
          continue;
        const matches = sentences.flatMap((s) =>
          whiteboardCueSpans(String(s.text), phrase).map(() => s.id),
        );
        if (matches.length === 1 && matches[0]) {
          cue.sentenceId = matches[0];
          changed = true;
        }
      }
    }
    return changed ? JSON.stringify(root) : raw;
  } catch {
    return raw;
  }
}
