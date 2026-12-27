import { isTeacherCode } from './teacher-review';
import {
  registerReview,
  symbolReview,
  symbolReviewMessage,
  topicReview,
} from '@/lib/whiteboard/review-details';
import { boardTopicMatch } from '@/lib/server/speech/narration-signposting';
import { WHITEBOARD_CHECKER_CODES } from './checker-codes';
import { verifiedCheckShape } from './source-quality';
import {
  WHITEBOARD_TIMING_REVIEW,
  WHITEBOARD_UNGRADED_CHECK,
  type AppScene,
} from '@/lib/types/stage';
import type { SceneOutline } from '@openmaic/generation';

export const CONCEPT_DIAGRAM_REVIEW = 'WB_CONCEPT_DIAGRAM_REVIEW';
export const DERIVED_KEY_REVIEW = 'QUIZ_DERIVED_KEY_REVIEW';
export const SYMBOL_REVIEW = symbolReview;
export const QUIZ_MATH_REVIEW = 'QUIZ_MATH_REVIEW_REQUIRED';
export const BOARD_OUT_OF_BOUNDS = WHITEBOARD_CHECKER_CODES.OUT_OF_BOUNDS;

/** Review the final saved wording once, after all sentence edits in a batch. */
export function refreshEditedSpeechIssues(
  previous: AppScene,
  edited: AppScene,
  outlines?: readonly SceneOutline[],
) {
  if (
    previous.id !== edited.id ||
    previous.type !== 'whiteboard-episode' ||
    edited.type !== 'whiteboard-episode' ||
    !edited.generationIssues?.some(
      ({ code }) => code === topicReview || registerReview(code) || code === SYMBOL_REVIEW,
    )
  )
    return;
  const original = previous.content.program.steps;
  const current = edited.content.program.steps;
  const changed = new Set(
    current.filter((step, i) => step.say !== original[i]?.say).map((step) => step.id),
  );
  if (!changed.size) return;

  const plans = Array.isArray(outlines) ? outlines.filter((o) => o?.id === edited.outlineId) : [];
  const plan = plans.length === 1 ? plans[0] : undefined;
  const correctedTopic =
    plan?.type === 'whiteboard-episode' &&
    plan.id === previous.outlineId &&
    plan.id === edited.content.program.episodeId &&
    typeof plan.title === 'string' &&
    Array.isArray(plan.keyPoints) &&
    boardTopicMatch(
      original.map((step) => step.say),
      plan,
    ) === false &&
    boardTopicMatch(
      current.map((step) => step.say),
      plan,
    ) === true;
  const issues = edited.generationIssues
    .filter(({ code }) => !(code === topicReview && correctedTopic))
    .map((issue) => {
      if (!registerReview(issue.code) && issue.code !== SYMBOL_REVIEW) return issue;
      // The saved document lacks the cited readings used to exclude labels and book text.
      // Keep the decision, without displaying excerpts from the previous narration.
      const { boardTargets, ...rest } = issue;
      const targets = Array.isArray(boardTargets)
        ? boardTargets.filter((target) => {
            if (typeof target?.stepId !== 'string') return false;
            const step = current.find(({ id }) => id === target.stepId);
            if (!step || (target.message !== undefined && typeof target.message !== 'string'))
              return false;
            if (target.objectId !== undefined)
              return step.ops.some((op) => 'id' in op && op.id === target.objectId);
            return (
              target.opIndex === undefined ||
              (Number.isSafeInteger(target.opIndex) && !!step.ops[target.opIndex])
            );
          })
        : [];
      if (
        targets.length &&
        targets.length === boardTargets?.length &&
        !targets.some(({ stepId }) => changed.has(stepId))
      )
        return issue;
      return {
        ...rest,
        message:
          issue.code === SYMBOL_REVIEW
            ? symbolReviewMessage
            : 'راجع لهجة الشرح بعد التعديل. استمع إلى كلام المدرّس واترك نصوص الكتاب كما هي.',
        ...(targets.length && {
          boardTargets: targets.map((target) => {
            if (!changed.has(target.stepId)) return target;
            const { message: _old, ...location } = target;
            return location;
          }),
        }),
      };
    });
  if (issues.length) edited.generationIssues = issues;
  else delete edited.generationIssues;
}

// These remain server-owned marks. They need an explicit decision on both
// transitions and must never be cleared by the editor as advisory notes.
export function isBoardReviewIssue(scene: AppScene, code: string): boolean {
  if (isTeacherCode(code))
    return (scene.type === 'whiteboard-episode' || scene.type === 'quiz') &&
      scene.content.type === scene.type;
  // Owner, 17 Dec 2026: a person who reviewed the scene decides, with a reason,
  // on a drawing past the board edge and on a quiz the math audit questioned.
  if (code === BOARD_OUT_OF_BOUNDS)
    return scene.type === 'whiteboard-episode' && scene.content.type === 'whiteboard-episode';
  if (code === QUIZ_MATH_REVIEW) return scene.type === 'quiz' && scene.content.type === 'quiz';
  if (code === WHITEBOARD_UNGRADED_CHECK)
    return (
      scene.type === 'whiteboard-episode' &&
      scene.content.type === 'whiteboard-episode' &&
      !!scene.actions?.some(
        (action) =>
          action.type === 'pause' && action.purpose === 'thinking' && action.resume === 'learner',
      )
    );
  if (
    registerReview(code) ||
    code === topicReview ||
    code === CONCEPT_DIAGRAM_REVIEW ||
    code === SYMBOL_REVIEW ||
    code === WHITEBOARD_TIMING_REVIEW
  )
    return scene.type === 'whiteboard-episode' && scene.content.type === 'whiteboard-episode';
  if (
    code !== DERIVED_KEY_REVIEW ||
    scene.type !== 'quiz' ||
    scene.content.type !== 'quiz' ||
    scene.teachingStage?.key !== 'outcome_check_understanding' ||
    scene.content.questions.length !== 1
  )
    return false;
  return !!verifiedCheckShape(scene.content.questions);
}

// The lesson opener explicitly teaches the orientation with its assigned
// primary skill. Do not guess a classification for a generic or unassigned page.
export function classifyBoardOpener(outline: SceneOutline): SceneOutline {
  const skills = outline.teachingSkills;
  if (
    outline.type !== 'whiteboard-episode' ||
    outline.teachingStage?.key !== 'lesson_opener' ||
    outline.teachingStage.flowIndex !== 0 ||
    outline.teachingRole !== 'orientation' ||
    !skills?.primary ||
    skills.classification !== undefined
  )
    return outline;
  return { ...outline, teachingSkills: { ...skills, classification: 'instructional' } };
}
