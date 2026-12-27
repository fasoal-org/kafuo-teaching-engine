import {
  WHITEBOARD_TIMING_REVIEW,
  WHITEBOARD_UNGRADED_CHECK,
  type Scene,
  type SceneGenerationIssue,
} from '@/lib/types/stage';

export const registerReview = (code: string) =>
  code === 'WHITEBOARD_DIALECT_NOTE' || code === 'WHITEBOARD_REGISTER_REVIEW';
export const topicReview = 'WHITEBOARD_TOPIC_REVIEW';
export const symbolReview = 'SYMBOL_READING_ARABIC_NAME';
export const symbolReviewMessage = 'راجع نطق الرموز في الشرح واستمع إلى الصوت قبل التأكيد.';

export interface BoardReviewDetail {
  code: string;
  message: string;
  step?: number;
  opIndex?: number;
}

/** The detail of a board that could not be placed. No scene was saved, so its failure has it. */
export function refusedBoardDetail(details: unknown): BoardReviewDetail | undefined {
  const detail = (details as { boardReview?: Partial<BoardReviewDetail> } | null | undefined)
    ?.boardReview;
  return typeof detail?.code === 'string' && typeof detail.message === 'string'
    ? (detail as BoardReviewDetail)
    : undefined;
}

// Project only staff-owned marks on the current saved board. Keep older scene-wide notes
// visible without guessing a step from their prose.
export function boardReviewDetails(scene: Scene): BoardReviewDetail[] {
  if (scene.type !== 'whiteboard-episode' || scene.content.type !== 'whiteboard-episode') return [];
  const steps = scene.content.program.steps;
  const details = new Map<string, BoardReviewDetail>();
  for (const issue of scene.generationIssues ?? []) {
    const { code, message } = issue;
    if (
      !registerReview(code) &&
      ![
        topicReview,
        WHITEBOARD_TIMING_REVIEW,
        WHITEBOARD_UNGRADED_CHECK,
        'WHITEBOARD_OUT_OF_BOUNDS',
        symbolReview,
      ].includes(code)
    )
      continue;
    const targets =
      Array.isArray(issue.boardTargets) && issue.boardTargets.length
        ? issue.boardTargets
        : [undefined];
    for (const target of targets) {
      const index = steps.findIndex((step) => step.id === target?.stepId);
      let op = target?.opIndex;
      if (index >= 0 && target?.objectId) {
        const matches = steps[index]!.ops.flatMap((o, i) =>
          'id' in o && o.id === target.objectId ? [i] : [],
        );
        op = matches.length === 1 ? matches[0] : undefined;
      }
      const located =
        index >= 0 && (op === undefined || (Number.isSafeInteger(op) && !!steps[index]!.ops[op]));
      const note = located && typeof target?.message === 'string' ? target.message : message;
      const detail: BoardReviewDetail = {
        code,
        message:
          code === 'WHITEBOARD_OUT_OF_BOUNDS'
            ? 'جزء من الرسم خارج حدود السبورة. راجع موضع العنصر وعدّله على السبورة.'
            : code === symbolReview && note.startsWith('learner-first narration check:')
              ? symbolReviewMessage
              : note,
        ...(located && { step: index + 1, opIndex: op }),
      };
      details.set(JSON.stringify(detail), detail);
    }
  }
  return Array.from(details.values());
}

export function boardLayoutIssue(
  { code, message, path, severity }: { code: string; message: string; path: string; severity?: string },
  content: Scene['content'],
): SceneGenerationIssue {
  const match = /^\/program\/steps\/(\d+)\/ops\/(\d+)(?:\/|$)/.exec(path);
  const step =
    match && content.type === 'whiteboard-episode' && content.program.steps[Number(match[1])];
  const opIndex = Number(match?.[2]);
  if (severity === 'warning' && code === 'WHITEBOARD_LAYOUT_OVERLAP')
    return { code: 'WB_REVIEW_OVERLAP', message };
  if (severity === 'warning' && code === 'WHITEBOARD_NARRATION_ORDER')
    return { code: 'WB_REVIEW_TURN', message };
  if (code !== 'WHITEBOARD_OUT_OF_BOUNDS' || !step || !step.ops[opIndex]) return { code, message };
  const op = step.ops[opIndex]!;
  return {
    code,
    message,
    boardTargets: [
      {
        stepId: step.id,
        opIndex,
        ...('id' in op && { objectId: op.id }),
      },
    ],
  };
}
