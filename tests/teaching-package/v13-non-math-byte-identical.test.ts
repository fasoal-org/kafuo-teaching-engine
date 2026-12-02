import { describe, expect, it } from 'vitest';
import { bookStructureRequirement } from '@/lib/server/teaching-package/book-coverage';
import type { KafuoBookStructure } from '@/lib/types/teaching-package';

/**
 * Lesson-187-shaped science fixture (with a paired try_it check + exercises) used to prove
 * that CHEMISTRY and PHYSICS g5.v13 planner requirements stay byte-identical to commit 33bc23ab.
 */
const SCIENCE_V13_BOOK: KafuoBookStructure = {
  templateVersionId: 'science_concepts_v1',
  rules: [
    { kind: 'KEY_CONCEPT', element: 'key_concept', required: true },
    { kind: 'EXAMPLE', element: 'worked_example', required: true },
    { kind: 'CHECK', element: 'try_it', required: true },
    { kind: 'PRACTICE', element: 'exercise', required: false },
  ],
  exercisePolicy: {
    minExercises: 2,
    maxExercises: 4,
    minExerciseSlides: 1,
    maxExerciseSlides: 2,
  },
  units: [
    {
      contentUnitId: '6807',
      kind: 'KEY_CONCEPT',
      element: 'key_concept',
      partIndex: 1,
      required: true,
    },
    {
      contentUnitId: '6808',
      kind: 'EXAMPLE',
      element: 'worked_example',
      partIndex: 1,
      required: true,
    },
    {
      contentUnitId: '6809',
      kind: 'CHECK',
      element: 'try_it',
      partIndex: 1,
      pairedExampleUnitId: '6808',
      required: true,
    },
    { contentUnitId: '6810', kind: 'PRACTICE', element: 'exercise', partIndex: 1, required: false },
    { contentUnitId: '6811', kind: 'PRACTICE', element: 'exercise', partIndex: 1, required: false },
  ],
};

/**
 * Verbatim output of `bookStructureRequirement(SCIENCE_V13_BOOK, { teacherParity: true,
 * learnerFirst: true, bookPartPlacement: true, lessonBudget: true, subjectCode })` at commit
 * `33bc23ab` (taken directly from `git show 33bc23ab:lib/server/teaching-package/book-coverage.ts`).
 */
const EXPECTED_NON_MATH_V13_AT_33BC23AB = [
  '',
  'BOOK-STRUCTURED LESSON (g5.v13). Each [[CONTENT_UNIT]] marker shows the kind the book',
  'printed it as and its lesson part. The lesson template maps kinds to elements: KEY_CONCEPT=key_concept, EXAMPLE=worked_example, CHECK=try_it, PRACTICE=exercise.',
  'Plan in the book order: every required unit gets its own instructional slide that cites it.',
  'CHECKS: every try_it unit gets ONE try-it slide (contentRole check_understanding) that states',
  "every one of the check's items (1A, 1B, …) verbatim, without answers and without solving.",
  "The engine adds the learner's attempt right after it. Then ONE solution slide (contentRole",
  "worked_example) PER CHECK that cites the check's unit and solves and explains EVERY item, in",
  "the book order, each to a final answer from the given data. Never split a check's solution",
  'across slides: each check has exactly one solution slide.',
  'ONE CHECK PER SLIDE: a try-it slide and its solution slide each cite ONE check unit.',
  'Never two checks on one slide, and never checks of two lesson parts.',
  "Never solve a try_it unit before its try-it slide: an example's own slide cites only",
  'the example, not the check that follows it.',
  "Each of these checks needs its try-it slide AND its solution slide(s) right after its example's slide: 6809 (after example 6808).",
  'VISIBLE WORKING: every solution plans each step of its working as its own key point.',
  'EXERCISES: element=exercise units are not taught one by one. Only in the last part,',
  'just before the closing summary slide, comes the exercises block: open directly',
  'with the first exercise slide titled «تمارين: …» (NO separate title-only «تمارين» transition slide),',
  'followed by any remaining exercise slides (contentRole worked_example). The engine fixes',
  'which exercise units the block solves and on which slide (EXERCISES BLOCK below), easiest',
  "first, and adds the learner's attempt before each exercise slide. Plan EXACTLY the",
  'exercise slides the EXERCISES BLOCK lists, each citing exactly its listed units: one',
  'exercise slide carries several exercises (e.g. «تمرين ١» and «تمرين ٢» together);',
  'never one slide per exercise. Each exercise slide labels its items with the',
  'EXERCISE LABELS of the block (numbered once across the lesson, never restarting at',
  "«تمرين ١»), writes that label in each item's key point, puts the book's number only as a",
  'small grey tag such as «(س٣٥ في كتابك)», states each item and solves EVERY listed item with compact',
  'visible working. Never cite a unit marked exerciseUsable=false, except a',
  'reason=instructions_only unit, which is only the instruction line of the exercises',
  'paired with the same example.',
  "LEARNER-FIRST (g5.v12). Teach clearly and accessibly without assuming the learner's ability level. Adapt explanation depth to conceptual difficulty, prerequisite knowledge, and reasoning complexity. Explain difficult steps thoroughly while keeping straightforward content concise.",
  "- DEFINITIONS: the first slide that uses a term this lesson teaches shows a definition box with the term and the book's own definition sentence, verbatim (cite that concept unit). ONE IDEA PER SLIDE: a teaching slide teaches one unit of its part. Never two key concepts on one slide, and never a key-concept box together with an example (each book example has a slide of its own); a side note stays on the slide of the element it explains.",
  "- PICTURES: a unit's book picture is shown once, on the slide whose item it shows. A slide that only solves exercises shows no picture of the exercise list.",
  "- ATTEMPT: never plan a quiz for a check or an exercise; the engine adds the learner's attempt itself, right after each try-it slide and before each exercise slide.",
  'VISIBLE VS SPOKEN (g5.v13): put facts the learner must see on the slide in keyPoints',
  '(definitions, equations, numbers with units, names and dates a quiz asks about, and',
  'solution steps). Supporting printed textbook facts that must be said in narration',
  'without crowding the slide may go in narrationPoints (g5.v13 slide outlines only).',
  'Never put a fact cited by a quiz in narrationPoints only.',
  'Transition slides never count as teaching a unit.',
].join('\n');

describe('g5.v13 non-MATH planner requirement stays byte-identical to 33bc23ab', () => {
  it('CHEMISTRY g5.v13 output is byte-identical to 33bc23ab', () => {
    const actual = bookStructureRequirement(SCIENCE_V13_BOOK, {
      teacherParity: true,
      learnerFirst: true,
      bookPartPlacement: true,
      lessonBudget: true,
      subjectCode: 'CHEMISTRY',
    });
    expect(actual).toBe(EXPECTED_NON_MATH_V13_AT_33BC23AB);
  });

  it('PHYSICS g5.v13 output is byte-identical to 33bc23ab', () => {
    const actual = bookStructureRequirement(SCIENCE_V13_BOOK, {
      teacherParity: true,
      learnerFirst: true,
      bookPartPlacement: true,
      lessonBudget: true,
      subjectCode: 'PHYSICS',
    });
    expect(actual).toBe(EXPECTED_NON_MATH_V13_AT_33BC23AB);
  });
});
