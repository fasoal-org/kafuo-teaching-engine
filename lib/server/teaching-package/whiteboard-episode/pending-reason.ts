import { createHash } from 'node:crypto';
import { MATH_PLANNER_V3, whiteboardInstructionFeatures } from '@openmaic/generation';
import { isPracticePair } from '../practice-validation';
import {
  boardPlanReason,
  pendingBoardNote,
  type BoardPlanIssue,
  type PendingReason,
} from '@/lib/i18n/whiteboard-partial-ar';

import type { TeachingModelUnavailableError } from '@/lib/server/teaching-model/execute';

// Only exhausted writer calls with scene-local evidence can become draft gaps.
// An outage, missing configuration, cancellation, credit problem or rate limit
// on either route must still stop scheduling through the existing failure path.
export function exhaustedWriterReason(error: TeachingModelUnavailableError) {
  if (
    !error.attemptIds.length ||
    error.outcomes.length !== error.attemptIds.length ||
    !error.outcomes.every(
      ({ outcome, role, retriedTransport }, index) =>
        (role === 'primary' &&
          retriedTransport &&
          outcome === 'provider_error' &&
          index < error.outcomes.length - 1) ||
        [
          'timeout',
          'empty_output',
          'unusable_output',
          'safety_refused',
          'request_rejected',
        ].includes(outcome),
    )
  )
    return;
  const last = error.outcomes.at(-1);
  switch (last?.outcome) {
    case 'unusable_output':
      return last.interrupted ? 'WB_WRITER_INTERRUPTED' : 'WHITEBOARD_WRITER_INVALID_JSON';
    case 'timeout':
      return 'WB_WRITER_TIMEOUT';
    case 'empty_output':
      return 'WB_WRITER_EMPTY';
    case 'safety_refused':
      return 'WB_WRITER_REFUSAL';
    case 'request_rejected':
      return last.requestTooLarge ? 'WB_WRITER_TOO_LARGE' : 'WB_WRITER_REQUEST_REJECTED';
  }
}

// The same failure may surface at a sibling's availability check. Keep the
// originating board private, and never infer it from completion order.
const pausedBoards = new WeakMap<Error, { outlineId: string; code: string }>();
export function recordPausedBoard(error: TeachingModelUnavailableError, outlineId: string) {
  if (!error.retryable || !outlineId || pausedBoards.has(error)) return;
  const outcome = error.outcomes.at(-1)?.outcome;
  if (outcome === 'unusable_output' && exhaustedWriterReason(error) === 'WB_WRITER_INTERRUPTED') {
    pausedBoards.set(error, { outlineId, code: 'WB_WRITER_INTERRUPTED' });
    return;
  }
  // Only the final dispatched call can explain this pause. In particular,
  // a primary idle timeout says nothing about the fallback's failure.
  const code =
    outcome === 'timeout'
      ? 'WB_WRITER_TIMEOUT'
      : outcome === 'rate_limited'
        ? 'WB_WRITER_RATE_LIMIT'
        : outcome === 'empty_output'
          ? 'WB_WRITER_EMPTY'
          : outcome === 'provider_credit_exhausted'
            ? 'WB_WRITER_CREDIT'
            : undefined;
  if (code) pausedBoards.set(error, { outlineId, code });
}

export function pausedBoardFailure(error: unknown, outlines: readonly { id: string }[]) {
  const failure = error instanceof Error ? pausedBoards.get(error) : undefined;
  return failure && outlines.filter((o) => o.id === failure.outlineId).length === 1
    ? failure
    : undefined;
}

/** A refused plan as one closed code, for the same templates as every other reason. */
export const boardPlanCode = ({ reason, part, step, operation }: BoardPlanIssue) =>
  'WB_PLAN_' +
  reason.toUpperCase() +
  (part ? '_P' + part : '') +
  (step ? '_S' + step : '') +
  (operation ? '_O' + operation : '');

function planOfCode(code: string): BoardPlanIssue | undefined {
  const [, name, ...place] =
    /^WB_PLAN_([A-Z]+)(?:_P(\d+))?(?:_S(\d+))?(?:_O(\d+))?$/.exec(code) ?? [];
  const reason = name && boardPlanReason(name);
  if (!reason) return undefined;
  const [part, step, operation] = place.map((n) => (n ? Number(n) : undefined));
  return { reason, part, step, operation };
}

// Only match verified codes. Never interpolate exception text or provider payloads.
export function pendingBoardReason(code: string): PendingReason {
  switch (code) {
    case 'WB_CUE_TIMING':
      return 'cueTiming';
    case 'WB_PEN_TARGET':
      return 'penTarget';
    case 'WB_EXTEND_TARGET':
      return 'extendTarget';
    case 'WB_INLINE_MATH':
      return 'inlineMath';
    case 'WB_SOURCE_REVIEW':
      return 'sourceReview';
    case 'WB_SOURCE_LINK':
      return 'sourceLink';
    case 'WB_GUIDED_FIELD':
      return 'guidedField';
    case 'WB_WRITER_EXHAUSTED':
      return 'exhausted';
    case 'WB_WRITER_IMAGE':
      return 'image';
    case 'WB_WRITER_UNAVAILABLE':
      return 'unavailable';
    case 'WB_WRITER_TIME':
      return 'jobTime';
    case 'WB_WRITER_CLOCK':
      return 'clock';
    case 'WB_WRITER_COST':
      return 'cost';
    case 'WB_WRITER_REFUSAL':
      return 'refusal';
    case 'WB_WRITER_TOO_LARGE':
      return 'tooLarge';
    case 'WB_WRITER_REQUEST_REJECTED':
      return 'invalidRequest';
    case 'WB_WRITER_PAUSED_SILENCE':
      return 'silence';
    case 'WB_WRITER_PAUSED':
      return 'transient';
    case 'WB_WRITER_TIMEOUT':
      return 'deadline';
    case 'WB_WRITER_INTERRUPTED':
      return 'interrupted';
    case 'WB_WRITER_RATE_LIMIT':
      return 'rateLimit';
    case 'WB_WRITER_EMPTY':
      return 'empty';
    case 'WB_WRITER_CREDIT':
      return 'credit';
    case 'WHITEBOARD_GEOMETRY_INVALID':
    case 'WHITEBOARD_PATH_INVALID':
      return 'geometry';
    case 'WHITEBOARD_OBJECT_ID_INVALID':
    case 'WHITEBOARD_DUPLICATE_OBJECT_ID':
    case 'WHITEBOARD_DUPLICATE_EPISODE_ID':
      return 'identifier';
    case 'WHITEBOARD_WIDGET_INVALID':
      return 'widget';
    case 'WHITEBOARD_REFERENCE_UNVERIFIABLE':
      return 'target';
    case 'WHITEBOARD_CONTENT_INVALID':
    case 'WHITEBOARD_WRITER_INVALID_JSON':
      return 'structure';
    case 'WHITEBOARD_WRITER_INVALID_PROGRAM':
    case 'WHITEBOARD_WRITER_WRONG_EPISODE':
    case 'WHITEBOARD_NARRATION_ORDER':
      return 'field';
    case 'WHITEBOARD_WRITER_UNAPPROVED_IMAGE':
      return 'asset';
    case 'WB_PREDECESSOR_NOT_COMMITTED':
      return 'predecessor';
    case 'WHITEBOARD_EQUATION_SYNTAX':
    case 'WB_TEX_PARSE_FAILED':
    case 'WB_TEX_UNSUPPORTED_COMMAND':
      return 'equation';
    case 'WB_INVALID_DIMENSIONS':
      return 'dimensions';
    case 'WHITEBOARD_REFERENCE_NOT_LIVE':
      return 'reference';
    case 'WHITEBOARD_LAYOUT_OVERLAP':
      return 'overlap';
    case 'WHITEBOARD_OUT_OF_BOUNDS':
      return 'bounds';
    default:
      return 'unknown';
  }
}
// Existing checkpoints contain these closed server templates. Treat any
// unrecognised wording as unknown rather than rendering a provider message.
export function pendingBoardMessage(message: string, previous?: string, repeated = false) {
  if (message === 'ينتظر اكتمال مشهد سابق يعتمد عليه.') return pendingBoardNote('predecessor');
  if (message.startsWith('تعذّر قياس السبورة. أعد القياس من المحتوى المحفوظ ('))
    return pendingBoardNote('measurement');
  if (message.startsWith('تعذّر الاستكمال مؤقتًا.')) {
    const parts = previous && /^الأجزاء المطلوب استكمالها ([0-9، ]+) \(/.exec(previous);
    const code =
      /^تعذّر الاستكمال مؤقتًا\. أعد المحاولة من المشاهد المحفوظة \((WB_WRITER_[A-Z_]+)\)$/.exec(
        message,
      )?.[1];
    const reason = code ? pendingBoardReason(code) : 'unknown';
    return pendingBoardNote(
      reason === 'unknown' ? 'paused' : reason,
      parts ? parts[1]!.split('، ').map(Number) : [],
    );
  }
  const match = pendingParts(message);
  if (!match) return pendingBoardNote('unknown');
  const codes = match[2]!.split('، ');
  const cause =
    codes.map(planOfCode).find((plan) => plan) ??
    codes.map(pendingBoardReason).find((c) => c !== 'unknown');
  return pendingBoardNote(
    cause ?? (message.startsWith('المشهد المحفوظ') ? 'technical' : 'unknown'),
    match[1]?.split('، ').map(Number),
    repeated && boardAction(message) === 'instruction',
  );
}

function pendingParts(message: string) {
  const match =
    /^(?:المشهد يحتاج إصلاحًا|المشهد المحفوظ يحتاج إصلاحًا|تعذّر قياس المشهد المحفوظ|الأجزاء المطلوب استكمالها ([0-9، ]+)) \(([A-Z_0-9، ]+)\)$/.exec(
      message,
    );
  return match;
}

// Read the closed checkpoint templates, never a substring of provider text.
// A saved edit can replace the diagnostics, but the original row survives.
export function boardAction(message: string) {
  const reasons = pendingParts(message)?.[2]?.split('، ').map(pendingBoardReason) ?? [];
  if (
    reasons.some(
      (reason) => reason === 'sourceReview' || reason === 'unavailable' || reason === 'cost',
    )
  )
    return 'superadmin';
  if (reasons.some((reason) => ['image', 'refusal', 'tooLarge', 'invalidRequest'].includes(reason)))
    return 'instruction';
}

export function triedInstruction(value: string) {
  return createHash('sha256').update(value.trim()).digest('hex');
}
export function retryablePracticeRows(
  checkpoint: import('@/lib/types/teaching-package').GenerationCheckpoint,
  attempt?: Pick<import('@/lib/types/teaching-package').GenerationAttempt, 'inputSnapshot'>,
) {
  const snapshot = attempt?.inputSnapshot;
  const review = snapshot?.mathSourceReview;
  // A prior worker could classify an injected attempt as unsupported and
  // incorrectly label its paired solution as needing a new source export.
  const retryable = new Set<string>();
  if (
    snapshot && whiteboardInstructionFeatures(snapshot.whiteboardInstructionProfile)?.scopedMathTeaching &&
    snapshot.mathPlannerPromptVersion === MATH_PLANNER_V3 &&
    review?.digest &&
    review.pendingUnitIds?.length === 0 &&
    review.pendingTaskIds?.length === 0 &&
    review.figures?.length === 0
  ) {
    const origins = snapshot.mathPlannerCounts?.origins;
    const pending = new Map(
      checkpoint.sourceRefs.partialWhiteboard
        ?.filter(row => row.pending && checkpoint.pendingOutlineIds?.includes(row.outlineId))
        .map(row => [row.outlineId, row.notes[0] ?? ''] as const),
    );
    const source = (id: string) => pendingParts(pending.get(id) ?? '')?.[2] === 'WB_SOURCE_REVIEW';
    for (const [index, quiz] of checkpoint.outlines.entries()) {
      const solution = checkpoint.outlines[index + 1];
      if (!solution || !isPracticePair(quiz, solution, id => origins?.inserted?.[id] === 'attempt'))
        continue;
      const misclassified = pending.get(quiz.id) === 'نوع المشهد غير مدعوم (WB_UNSUPPORTED_SCENE_TYPE)';
      if (!(source(quiz.id) || misclassified) || !source(solution.id)) continue;
      retryable.add(quiz.id);
      retryable.add(solution.id);
    }
  }
  return retryable;
}

export function boardResumeRequirements(
  checkpoint: import('@/lib/types/teaching-package').GenerationCheckpoint,
  attempt?: Pick<import('@/lib/types/teaching-package').GenerationAttempt, 'inputSnapshot'>,
) {
  let sourceReviewRequired = Boolean(attempt?.inputSnapshot.mathSourceReview?.pendingUnitIds?.length);
  const retryable = retryablePracticeRows(checkpoint, attempt);
  let resumeRequiresSuperadmin = false;
  let resumeNeedsInstruction = false;
  for (const row of checkpoint.sourceRefs.partialWhiteboard ?? []) {
    if (!row.pending) continue;
    if (row.notes[0]?.includes('(WB_SOURCE_REVIEW)')) {
      if (retryable.has(row.outlineId)) continue;
      sourceReviewRequired = true;
    }
    const action = boardAction(row.notes[0] ?? '');
    if (action === 'superadmin') resumeRequiresSuperadmin = true;
    if (action === 'instruction') {
      const outline = checkpoint.outlines.find((o) => o.id === row.outlineId);
      if (outline?.type !== 'whiteboard-episode') resumeRequiresSuperadmin = true;
      else if (
        !('recoveryInstruction' in outline) ||
        typeof outline.recoveryInstruction !== 'string' ||
        !outline.recoveryInstruction.trim() ||
        (row.notes[1] === 'WB_INSTRUCTION_RETRIED' &&
          row.notes[2] === triedInstruction(outline.recoveryInstruction))
      )
        resumeNeedsInstruction = true;
    }
  }
  return {
    ...(sourceReviewRequired ? { sourceReviewRequired: true } : {}),
    ...(resumeRequiresSuperadmin ? { resumeRequiresSuperadmin: true } : {}),
    ...(resumeNeedsInstruction ? { resumeNeedsInstruction: true } : {}),
  };
}
