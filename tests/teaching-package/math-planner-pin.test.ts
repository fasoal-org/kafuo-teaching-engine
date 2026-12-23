// Planner V3 (owner, 22 Dec 2026): an answer that is only `settled` is nobody's approval. A V3
// lesson writes, keys and grades nothing from it; every other lesson keeps its guide as it is.
import { MATH_PLANNER_V3 } from '@openmaic/generation';
import { describe, expect, it } from 'vitest';
import { guideAnswerContextOf } from '@/lib/server/teaching-package/guide-answer-context';
import { mathPlannerPin, plannerGuideOf } from '@/lib/server/teaching-package/math-planner-pin';
import type { KafuoTeacherGuide } from '@/lib/types/teaching-package';
import { lessonGuide, mathLesson, teachingModel } from '../fixtures/math-planner-lesson';

/** The answers of one check and one exercise are settled. Everything else is as it was. */
const settledGuide = (): KafuoTeacherGuide => ({
  ...lessonGuide(),
  items: lessonGuide().items.map((item) =>
    ['1A', '5'].includes(item.label) ? { ...item, status: 'settled' as const } : item,
  ),
});
const keyedOf = (label?: string) => {
  const lesson = mathLesson();
  const context = guideAnswerContextOf({
    teachingModel,
    snapshot: {
      teacherGuide: settledGuide(),
      bookStructure: lesson.input.book,
      subjectCode: 'MATH',
      ...(label === undefined ? {} : { mathPlannerPromptVersion: label }),
    },
    units: lesson.units.map((unit, orderIndex) => ({
      unitId: unit.id,
      orderIndex,
      normalizedText: unit.text,
      subtype: unit.subtype ?? null,
    })),
    language: 'ar',
  })!;
  return context.resolved.keyed.map((item) => item.label);
};

describe('the pin of an attempt', () => {
  it('is V3 for the exact label only', () => {
    const at = (label: unknown) => mathPlannerPin({ mathPlannerPromptVersion: label as string });
    expect([undefined, null, ''].map(at)).toEqual(['none', 'none', 'none']);
    expect(at(MATH_PLANNER_V3)).toBe('v3');
    expect([`${MATH_PLANNER_V3}-1`, 'v3', ` ${MATH_PLANNER_V3}`, 7].map(at)).toEqual(
      Array(4).fill('unknown'),
    );
    expect(mathPlannerPin(undefined)).toBe('none');
  });
});

describe('an answer that is only settled', () => {
  it('stays in a V3 guide as a held record, without its answer', () => {
    const guide = settledGuide();
    const read = plannerGuideOf({
      mathPlannerPromptVersion: MATH_PLANNER_V3,
      teacherGuide: guide,
    })!;
    expect(read.items).toHaveLength(guide.items.length);
    for (const [index, item] of read.items.entries()) {
      if (guide.items[index]!.status === 'settled') expect(item).not.toHaveProperty('answer');
      else expect(item).toBe(guide.items[index]);
    }
    // The attempt's own record is not touched.
    expect(guide.items.every(({ status, answer }) => status === 'reference' || answer)).toBe(true);
  });

  it('is the same guide object for a lesson of today’s Planner', () => {
    const teacherGuide = settledGuide();
    for (const mathPlannerPromptVersion of [undefined, '', 'math-planner-v9'])
      expect(plannerGuideOf({ mathPlannerPromptVersion, teacherGuide })).toBe(teacherGuide);
    expect(plannerGuideOf({ teacherGuide: null })).toBeUndefined();
  });

  it('keys no solution, attempt or grade of a V3 lesson, and does in every other', () => {
    const today = keyedOf();
    expect(today).toEqual(expect.arrayContaining(['1A', '5', '1B', '6']));
    const v3 = keyedOf(MATH_PLANNER_V3);
    expect(v3).toEqual(today.filter((label) => !['1A', '5'].includes(label)));
  });
});
