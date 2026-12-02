/**
 * Experiment C5.5, group B (owner, 1 Dec 2026): on g5.v13 MATH the planner's key points for
 * an exercise slide hold each item's label, book tag and statement — never its working or
 * final answer. Only the two solution lines of `book-coverage.ts` it names are reworded; every
 * other model and subject keeps them.
 */
import { describe, expect, it } from 'vitest';

import {
  bookStructureRequirement,
  findBookCoverageDiagnostics,
  teacherParityBook,
  WORKING_STEP_MISSING,
} from '@/lib/server/teaching-package/book-coverage';
import type { BookUnitFacts } from '@/lib/server/teaching-package/hidden-step-types';
import type { SceneOutline } from '@/lib/types/generation';
import type { KafuoBookStructure } from '@/lib/types/teaching-package';

const V13 = { key: 'g5', version: 'g5.v13' };

const BOOK: KafuoBookStructure = {
  templateVersionId: '3',
  rules: [
    { kind: 'KEY_CONCEPT', element: 'key_concept', required: true },
    { kind: 'PRACTICE', element: 'exercise', required: false },
  ],
  exercisePolicy: { minExercises: 1, maxExercises: 2, minExerciseSlides: 1, maxExerciseSlides: 1 },
  units: [
    {
      contentUnitId: '6801',
      kind: 'KEY_CONCEPT',
      element: 'key_concept',
      partIndex: 1,
      required: true,
    },
    { contentUnitId: '6802', kind: 'PRACTICE', element: 'exercise', partIndex: 1, required: false },
  ],
};

const requirement = (subjectCode: string, lessonBudget: boolean) =>
  bookStructureRequirement(BOOK, {
    teacherParity: true,
    learnerFirst: true,
    bookPartPlacement: true,
    lessonBudget,
    subjectCode,
  });

const OLD_SOLUTION_LINE =
  'states each item and solves EVERY listed item with compact\nvisible working.';
const OLD_VISIBLE_LINE = 'and\nsolution steps). Supporting printed textbook facts';

describe('the two solution lines', () => {
  it('g5.v13 MATH: the plan states each item and plans no working', () => {
    const text = requirement('MATH', true);
    expect(text).toContain("states each item in the book's words (its");
    expect(text).toContain("Do NOT write an item's working or final answer in the plan");
    expect(text).toContain(
      'slide writer writes the full working, step by step, from the book and the approved',
    );
    // The hidden-step line stays explicit, for a unit that has hidden steps.
    expect(text).toContain(
      'Only a step the VISIBLE WORKING rule requires, for an item whose unit has\nhidden steps, is planned as its own key point.',
    );
    expect(text).toContain(
      "an exercise slide's key points never hold an item's working or final\nanswer).",
    );
    // The old lines are gone.
    expect(text).not.toContain('solves EVERY listed item');
    expect(text).not.toContain(OLD_VISIBLE_LINE);
    // The label and the book tag are asked for exactly as before: the guards read them.
    expect(text).toContain(
      "writes that label in each item's key point, puts the book's number only as a\nsmall grey tag such as «(س٣٥ في كتابك)»",
    );
    // The rest of the block is as before.
    expect(text).toContain(
      'VISIBLE WORKING: every solution plans each hidden step as its own key point, by type:',
    );
    expect(text).toContain('Plan EXACTLY the\nexercise slides the EXERCISES BLOCK lists');
  });

  it('g5.v12 MATH keeps the old lines', () => {
    const text = requirement('MATH', false);
    expect(text).toContain(OLD_SOLUTION_LINE);
    expect(text).toContain(
      'VISIBLE WORKING: every solution plans each hidden step as its own key point, by type:',
    );
    expect(text).not.toContain("Do NOT write an item's working");
    expect(text).not.toContain("never hold an item's working");
  });

  it('g5.v13 non-MATH keeps the old lines', () => {
    for (const subject of ['CHEMISTRY', 'PHYSICS']) {
      const text = requirement(subject, true);
      expect(text, subject).toContain(OLD_SOLUTION_LINE);
      expect(text, subject).toContain(OLD_VISIBLE_LINE);
      expect(text, subject).not.toContain("Do NOT write an item's working");
      expect(text, subject).not.toContain("never hold an item's working");
    }
  });
});

describe('the hidden-step check on a plan that holds no working', () => {
  const coverage = () =>
    teacherParityBook(
      BOOK,
      V13,
      { '6802': { itemLabels: ['1'], hiddenSteps: ['clock_time'] } } satisfies Record<
        string,
        BookUnitFacts
      >,
      null,
      'MATH',
    )!;
  const exerciseSlide = (keyPoints: string[]): SceneOutline => ({
    id: 'scene_9',
    type: 'slide',
    slideType: 'content',
    contentRole: 'worked_example',
    title: 'تمارين: المسائل',
    description: '',
    keyPoints,
    order: 1,
    sourceContentUnitIds: ['6802'],
  });
  const missing = (outlines: SceneOutline[]) =>
    findBookCoverageDiagnostics(outlines, coverage())
      .filter((diagnostic) => diagnostic.code === WORKING_STEP_MISSING)
      .map((diagnostic) => diagnostic.message);

  it('WORKING_STEP_MISSING still fires when the step is missing', () => {
    // Exactly what group B asks the planner to write: the label, the tag and the statement.
    expect(
      missing([
        exerciseSlide([
          '«تمرين ١» (س١١ في كتابك): ساعة تدق مرة كل ساعتين، فمتى تدق للمرة الثالثة؟',
        ]),
      ]),
    ).toEqual([expect.stringMatching(/^PRACTICE 6802 in part 1: .*\(clock_time\)$/)]);
  });

  it('and passes once the step is written', () => {
    expect(
      missing([
        exerciseSlide([
          '«تمرين ١» (س١١ في كتابك): ساعة تدق مرة كل ساعتين، فمتى تدق للمرة الثالثة؟',
          'تتكرر زيادة ٤٥ دقيقة بين المواعيد؛ الموعد التالي ١٢:٣٠ مساءً.',
        ]),
      ]),
    ).toEqual([]);
  });
});
