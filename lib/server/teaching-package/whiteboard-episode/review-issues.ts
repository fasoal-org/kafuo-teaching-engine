import { registerReview, topicReview } from '@/lib/whiteboard/review-details';
import { WHITEBOARD_CHECKER_CODES } from './checker-codes';
import { verifiedCheckShape } from './source-quality';
import {
  WHITEBOARD_TIMING_REVIEW,
  WHITEBOARD_UNGRADED_CHECK,
  type AppScene,
} from '@/lib/types/stage';
import type { SceneOutline } from '@openmaic/generation';

export const DERIVED_KEY_REVIEW = 'QUIZ_DERIVED_KEY_REVIEW';
export const SYMBOL_REVIEW = 'SYMBOL_READING_ARABIC_NAME';
export const QUIZ_MATH_REVIEW = 'QUIZ_MATH_REVIEW_REQUIRED';
export const BOARD_OUT_OF_BOUNDS = WHITEBOARD_CHECKER_CODES.OUT_OF_BOUNDS;

// These remain server-owned marks. They need an explicit decision on both
// transitions and must never be cleared by the editor as advisory notes.
export function isBoardReviewIssue(scene: AppScene, code: string): boolean {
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
