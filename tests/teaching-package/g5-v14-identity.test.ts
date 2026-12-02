/**
 * g5.v14 (owner, 2 Dec 2026): g5.v13 as changed by the teaching-prompt experiment line,
 * under its own identity. Every g5.v13 switch is on for g5.v14, and g5.v13 keeps them all.
 */
import { describe, expect, it } from 'vitest';

import {
  isBookPartPlacementModel,
  isGuideAnswerModel,
  isLearnerFirstModel,
  isLessonBudgetModel,
  isTeacherParityModel,
} from '@/lib/server/teaching-package/book-coverage';

const V13 = { key: 'g5', version: 'g5.v13' };
const V14 = { key: 'g5', version: 'g5.v14' };
const V12 = { key: 'g5', version: 'g5.v12' };

describe('g5.v14 shares every g5.v13 behaviour', () => {
  it('turns on every switch g5.v13 turns on', () => {
    for (const isOn of [
      isLessonBudgetModel,
      isBookPartPlacementModel,
      isGuideAnswerModel,
      isLearnerFirstModel,
      isTeacherParityModel,
    ]) {
      expect(isOn(V13)).toBe(true);
      expect(isOn(V14)).toBe(true);
    }
  });

  it('keeps g5.v12 off the lesson-budget switch, and needs the g5 key', () => {
    expect(isLessonBudgetModel(V12)).toBe(false);
    expect(isLessonBudgetModel({ key: 'other', version: 'g5.v14' })).toBe(false);
  });
});
