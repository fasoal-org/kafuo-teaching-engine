import { describe, expect, it } from 'vitest';
import {
  BOOK_PART_PLACEMENT_TEACHING_MODEL,
  GUIDE_ANSWER_TEACHING_MODEL,
  isBookPartPlacementModel,
  isGuideAnswerModel,
  isLearnerFirstModel,
  isLessonBudgetModel,
  isTeacherParityModel,
  LEARNER_FIRST_TEACHING_MODEL,
  LESSON_BUDGET_TEACHING_MODEL,
  TEACHER_PARITY_TEACHING_MODEL,
} from '@/lib/server/teaching-package/book-coverage';

describe('W2: g5.v13 version gate inheritance and v12 isolation', () => {
  const V11 = GUIDE_ANSWER_TEACHING_MODEL;
  const V12 = BOOK_PART_PLACEMENT_TEACHING_MODEL;
  const V13 = LESSON_BUDGET_TEACHING_MODEL;

  it('g5.v13 inherits every g5.v12 behaviour gate', () => {
    expect(V13).toEqual({ key: 'g5', version: 'g5.v13' });
    expect(isTeacherParityModel(V13)).toBe(true);
    expect(isLearnerFirstModel(V13)).toBe(true);
    expect(isGuideAnswerModel(V13)).toBe(true);
    expect(isBookPartPlacementModel(V13)).toBe(true);
    expect(isLessonBudgetModel(V13)).toBe(true);
  });

  it('g5.v12 and older versions never activate isLessonBudgetModel', () => {
    expect(isLessonBudgetModel(V12)).toBe(false);
    expect(isLessonBudgetModel(V11)).toBe(false);
    expect(isLessonBudgetModel(LEARNER_FIRST_TEACHING_MODEL)).toBe(false);
    expect(isLessonBudgetModel(TEACHER_PARITY_TEACHING_MODEL)).toBe(false);
    expect(isLessonBudgetModel({ key: 'g5', version: 'g5.v6' })).toBe(false);
    expect(isLessonBudgetModel(null)).toBe(false);
    expect(isLessonBudgetModel(undefined)).toBe(false);
  });

  it('g5.v12 keeps every existing v12 gate intact', () => {
    expect(isTeacherParityModel(V12)).toBe(true);
    expect(isLearnerFirstModel(V12)).toBe(true);
    expect(isGuideAnswerModel(V12)).toBe(true);
    expect(isBookPartPlacementModel(V12)).toBe(true);
  });
});
