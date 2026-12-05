/**
 * g5.v15 (owner, 3 Dec 2026, decisions X1/X2 and D4/D5): g5.v14 under a new identity, and
 * on a MATH lesson the mathematics v5 path — the scene and duration numbers are references
 * reported as warnings, never enforced. Approved file table:
 * `docs/frds/mathematics-scaffolding-skill-review-2026-12-02/mathematics-v5-protected-file-modification-table.md`.
 */
import { describe, expect, it } from 'vitest';

import {
  isBookPartPlacementModel,
  isGuideAnswerModel,
  isLearnerFirstModel,
  isLessonBudgetModel,
  isMathV5Path,
  isOneSlideCheckLesson,
  isTeacherParityModel,
  teacherParityBook,
} from '@/lib/server/teaching-package/book-coverage';
import {
  bookPartsRequirement,
  type BookPartMap,
} from '@/lib/server/teaching-package/book-part-placement';
import { LESSON_OVER_BUDGET } from '@/lib/server/teaching-package/lesson-budget';
import { chooseS8RepairAction } from '@/lib/server/teaching-package/package-review-fix-loop';
import type { KafuoBookStructure, TeachingFlowEntry } from '@/lib/types/teaching-package';

const V14 = { key: 'g5', version: 'g5.v14' };
const V15 = { key: 'g5', version: 'g5.v15' };

const FLOW: TeachingFlowEntry[] = [{ stage: 'outcome_visual_explanations', instructions: '' }];
const PART_MAP: BookPartMap = {
  parts: [{ partIndex: 1, flowIndex: 0, objectiveRef: 'LO-1', unitIds: ['1'] }],
  units: new Map([
    ['1', { id: '1', position: 0, partIndex: 1, flowIndex: 0, element: 'key_concept' }],
  ]),
  blocks: [0],
  statements: new Map([[0, 'LO-1']]),
  exerciseUnitIds: new Set(),
};
const BOOK = {
  templateVersionId: 't',
  rules: [],
  units: [],
} as unknown as KafuoBookStructure;

describe('g5.v15 shares every g5.v14 behaviour', () => {
  it('turns on every switch g5.v14 turns on', () => {
    for (const isOn of [
      isLessonBudgetModel,
      isBookPartPlacementModel,
      isGuideAnswerModel,
      isLearnerFirstModel,
      isTeacherParityModel,
    ]) {
      expect(isOn(V14)).toBe(true);
      expect(isOn(V15)).toBe(true);
    }
    // MATH one-slide checks stay (X3 rejected: no quiz before «تحقق من فهمك»).
    expect(isOneSlideCheckLesson(V15, 'MATH')).toBe(true);
  });
});

describe('the mathematics v5 path is exactly g5.v15 + MATH', () => {
  it('is on for g5.v15 MATH only', () => {
    expect(isMathV5Path(V15, 'MATH')).toBe(true);
    expect(isMathV5Path(V15, ' math ')).toBe(true);
    expect(isMathV5Path(V14, 'MATH')).toBe(false);
    expect(isMathV5Path({ key: 'g5', version: 'g5.v13' }, 'MATH')).toBe(false);
    for (const subject of ['PHYSICS', 'CHEMISTRY', null]) {
      expect(isMathV5Path(V15, subject)).toBe(false);
    }
    expect(isMathV5Path({ key: 'other', version: 'g5.v15' }, 'MATH')).toBe(false);
  });

  it('marks the coverage book on g5.v15 MATH only', () => {
    expect(teacherParityBook(BOOK, V15, null, null, 'MATH')?.mathV5Depth).toBe(true);
    expect(teacherParityBook(BOOK, V14, null, null, 'MATH')?.mathV5Depth).toBeUndefined();
    expect(teacherParityBook(BOOK, V15, null, null, 'PHYSICS')?.mathV5Depth).toBeUndefined();
  });
});

describe('the planner scene line', () => {
  const options = {
    lessonBudget: true,
    oneSlideChecks: true,
    reservedAttemptQuizzes: 2,
    maxScenes: 30,
  };

  it('g5.v15 MATH: a reference with no "aim for 10–15"', () => {
    const text = bookPartsRequirement(PART_MAP, FLOW, null, null, {
      ...options,
      mathV5Depth: true,
    });
    expect(text).toContain(
      'LESSON SCENE REFERENCE (g5.v15): about 30 scenes is a reference, not a limit;',
    );
    expect(text).not.toContain('aim for 10–15');
    expect(text).not.toContain('LESSON SCENE BUDGET');
  });

  it('every other path keeps the g5.v13 budget line byte for byte', () => {
    expect(bookPartsRequirement(PART_MAP, FLOW, null, null, options)).toContain(
      'LESSON SCENE BUDGET (g5.v13): plan at most 30 scenes total including the 2 attempt quizzes that will be injected after planning (this lesson reserves 2 attempt quizzes; plan at most 28 other scenes; aim for 10–15 total).',
    );
  });
});

describe('the review repair ladder at the scene number', () => {
  const base = {
    unitId: 'u1',
    factText: '300 دوبسون (DU)',
    unitText: 'تُقدّر كمية غاز الأوزون الطبيعية بنحو 300 دوبسون (DU) في الغلاف الجوي.',
    samePartScenes: [],
    totalSceneCount: 30,
    maxScenes: 30,
  };

  it('g5.v15 MATH inserts the needed slide (the number is a reference)', () => {
    expect(chooseS8RepairAction({ ...base, scenesAreReference: true })).toEqual({
      step: 'insert_slide',
      unitId: 'u1',
    });
  });

  it('every other path still records the over-budget case for the admin', () => {
    expect(chooseS8RepairAction(base)).toMatchObject({
      step: 'record_for_admin',
      code: LESSON_OVER_BUDGET,
    });
  });
});
