// Planner V3 (23 Dec 2026): a value in brackets («2) f(4)») is no question of its page for the
// engine's own readers either, and nothing made from the protected text keeps a private sign.
// The whole lesson is in `math-planner-lessons.test.ts`; how a value is told from a label is in
// `math-planner-items.test.ts`.
import { describe, expect, it } from 'vitest';
import { exerciseAttemptQuestions } from '@/lib/server/teaching-package/attempt-quizzes';
import { bookUnitFactsOf } from '@/lib/server/teaching-package/book-coverage';
import { guideItemQuestionText } from '@/lib/server/teaching-package/guide-answers';
import { figurePassages } from '@/lib/server/teaching-package/math-planner-figures';
import {
  plannerQuestionText,
  plannerUnitFactsOf,
  restoredIn,
  textsWithValuesGuarded,
} from '@/lib/server/teaching-package/math-planner-values';
import { lessonUnits, mathLesson } from '../fixtures/math-planner-lesson';

const ASKED = 'إذا كانت f(x) = 3x + 2، فأوجد كلًا مما يأتي:';
const PAGE = `${ASKED}\n1) f(1)\n2) f(5)\n3) f(4)`;

describe('a page that prints values in brackets', () => {
  const { book } = mathLesson();
  const factsOf = (read: typeof bookUnitFactsOf, text: string) =>
    read(book, [{ id: 'practice-1', text }], { inlineQuestions: true })['practice-1']!;

  it('is counted by the questions it prints', () => {
    // The shared reader, which every other lesson keeps: 4 and 5 are values.
    expect(factsOf(bookUnitFactsOf, PAGE).questionNumbers).toEqual([1, 2, 3, 4, 5]);
    expect(factsOf(plannerUnitFactsOf, PAGE).questionNumbers).toEqual([1, 2, 3]);
    // A page without such values reads the same in both.
    const plain = lessonUnits().find(({ id }) => id === 'practice-1')!.text;
    expect(factsOf(plannerUnitFactsOf, plain)).toEqual(factsOf(bookUnitFactsOf, plain));
  });

  it('keeps the steps hidden in its items', () => {
    const months = '1) كم شهرًا بين محرم(1) وشوال(10)؟\n2) أوجد 5 + 9';
    expect(factsOf(bookUnitFactsOf, months).hiddenSteps.length).toBeGreaterThan(0);
    expect(factsOf(plannerUnitFactsOf, months).hiddenSteps).toEqual(
      factsOf(bookUnitFactsOf, months).hiddenSteps,
    );
  });

  it('gives the guide each question whole', () => {
    const item = { element: 'exercise' as const, number: 3, letter: null };
    expect(guideItemQuestionText(PAGE, item)).not.toContain('f(4)');
    expect(plannerQuestionText(PAGE, item)).toContain('f(4)');
    expect(plannerQuestionText(PAGE, item)).not.toMatch(/[\uE000-\uF8FF]/u);
  });

  it('counts the same questions for an attempt and for its answers', () => {
    const texts = textsWithValuesGuarded(new Map([['practice-1', PAGE]]));
    const read = exerciseAttemptQuestions(
      ['practice-1'],
      { unitTexts: texts, inlineQuestions: true },
      undefined,
    );
    expect(read.map(({ number }) => number)).toEqual([1, 2, 3]);
  });

  it('gives every string back as printed, at any depth', () => {
    const [guarded] = [...textsWithValuesGuarded(new Map([['u', PAGE]])).values()];
    expect(guarded).not.toBe(PAGE);
    expect(guarded).toHaveLength(PAGE.length);
    const made = { keyPoints: [guarded], quizConfig: { questionCount: 3 }, none: undefined };
    expect(restoredIn(made)).toEqual({ ...made, keyPoints: [PAGE] });
  });

  it('shows the place of each question, so a picture can be tied to one', () => {
    const pictured = PAGE.replace('f(5)', 'أوجد الميل من الشكل المجاور.');
    const placed = figurePassages(pictured, 'exercise').filter(({ kind }) => kind === 'question');
    expect(placed.map(({ keys }) => keys)).toEqual([['1'], ['2'], ['3']]);
    expect(placed.map(({ from }) => from)).toEqual(
      ['1)', '2)', '3)'].map((label) => pictured.indexOf(label)),
    );
    expect(pictured.slice(placed[2]!.from, placed[2]!.to)).toBe('3) f(4)');
  });
});
