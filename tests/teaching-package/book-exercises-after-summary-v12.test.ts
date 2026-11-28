/**
 * g5.v12 exercises-after-summary and summary-unit coverage rules (D1 & D2, 28 Nov 2026).
 *
 * Fixture shaped after Chemistry lesson 309 «قصة مادتين» (attempt `tpa-WvdbeueI6Jub`),
 * whose book prints the lesson's end as:
 *   - 6814 CONCEPT_DEVELOPMENT (key_concept, part 4)
 *   - 6815 GRAPH_CHECK (supporting, part 4)
 *   - 6816 SECTION_ASSESSMENT (exercise, instructions_only, part 4)
 *   - 6817 SECTION_SUMMARY (supporting, part 4)
 *   - 6818 SECTION_ASSESSMENT (exercise, usable, part 4)
 *
 * Covers:
 * - D1: g5.v12 allows the exercises block after the summary when the book prints the
 *   exercise unit(s) after the summary unit, enforces contiguity («تمارين» then solutions),
 *   forbids placing exercises before the last teaching slide, keeps today's rule when the
 *   book prints exercises before the summary, and auto-places the block in book order.
 * - D2: a summary unit (`SECTION_SUMMARY` or other summary kinds) cited by a summary slide
 *   is satisfied (repair never inserts a teaching slide for it), and `lastTaught` ignores
 *   summary-only slides.
 * - v11 byte-identical behaviour.
 */
import { describe, expect, it, vi } from 'vitest';

import {
  BOOK_COVERAGE_INCOMPLETE,
  EXERCISES_MISPLACED,
  findBookCoverageDiagnostics,
  findBookCoverageGaps,
  requireTaughtUnits,
  teacherParityBook,
  type CoverageBookStructure,
} from '@/lib/server/teaching-package/book-coverage';
import {
  placeExercisesBlock,
  repairBookCoverageGaps,
  type BookCoverageRepairContext,
} from '@/lib/server/teaching-package/book-coverage-repair';
import {
  buildBookPartMap,
  listedPartUnitIds,
  placeOutlinesByBookPart,
} from '@/lib/server/teaching-package/book-part-placement';
import type { SceneOutline } from '@/lib/types/generation';
import type {
  KafuoBookStructure,
  LearningObjectiveRef,
  TeachingFlowEntry,
} from '@/lib/types/teaching-package';

const FLOW = [
  { stage: 'lesson_opener', instructions: 'cover' },
  { stage: 'outcome_visual_explanations', instructions: 'O1' },
  { stage: 'outcome_check_understanding', instructions: 'Q1' },
] as TeachingFlowEntry[];

const V12 = { key: 'g5', version: 'g5.v12' } as const;
const V11 = { key: 'g5', version: 'g5.v11' } as const;

/** Lesson 309's end: graph check, instructions_only assessment, summary, then usable assessment. */
const LESSON_309_BOOK: KafuoBookStructure = {
  templateVersionId: '7',
  rules: [
    { kind: 'CONCEPT_DEVELOPMENT', element: 'key_concept', required: true },
    { kind: 'GRAPH_CHECK', element: 'supporting', required: false },
    { kind: 'SECTION_SUMMARY', element: 'supporting', required: false },
    { kind: 'SECTION_ASSESSMENT', element: 'exercise', required: false },
  ],
  exercisePolicy: {
    maxExercises: 6,
    minExercises: 4,
    maxExerciseSlides: 3,
    minExerciseSlides: 2,
  },
  units: [
    {
      contentUnitId: '6814',
      kind: 'CONCEPT_DEVELOPMENT',
      element: 'key_concept',
      required: true,
      partIndex: 4,
    },
    {
      contentUnitId: '6815',
      kind: 'GRAPH_CHECK',
      element: 'supporting',
      required: false,
      partIndex: 4,
      attachesToUnitId: '6814',
    },
    {
      contentUnitId: '6816',
      kind: 'SECTION_ASSESSMENT',
      element: 'exercise',
      required: false,
      partIndex: 4,
      exerciseUsable: false,
      exerciseUnusableReason: 'instructions_only',
    },
    {
      contentUnitId: '6817',
      kind: 'SECTION_SUMMARY',
      element: 'supporting',
      required: false,
      partIndex: 4,
      attachesToUnitId: '6814',
    },
    {
      contentUnitId: '6818',
      kind: 'SECTION_ASSESSMENT',
      element: 'exercise',
      required: false,
      partIndex: 4,
    },
  ],
};

/** Same end, but the book prints the usable exercises (6818) BEFORE the summary (6817). */
const EXERCISES_BEFORE_SUMMARY_BOOK: KafuoBookStructure = {
  ...LESSON_309_BOOK,
  units: [
    LESSON_309_BOOK.units[0]!,
    LESSON_309_BOOK.units[1]!,
    LESSON_309_BOOK.units[2]!,
    LESSON_309_BOOK.units[4]!, // 6818 before 6817
    LESSON_309_BOOK.units[3]!, // 6817 summary last
  ],
};

const OBJECTIVES: LearningObjectiveRef[] = [
  {
    objectiveRef: '212',
    snapshot: { statement: 'تصف تطور مركبات الكلوروفلوروكربون.' },
    contentUnitIds: ['6814', '6815', '6816', '6817', '6818'],
  },
];

const UNIT_FACTS = {
  '6816': { itemLabels: [], hiddenSteps: [] },
  '6818': {
    itemLabels: ['1', '2', '3', '4', '5', '6'],
    hiddenSteps: [],
    questionNumbers: [1, 2, 3, 4, 5, 6],
  },
};

function v12Book(raw: KafuoBookStructure): CoverageBookStructure {
  const map = buildBookPartMap(raw, OBJECTIVES, FLOW)!;
  const required = requireTaughtUnits(raw, listedPartUnitIds(map));
  return teacherParityBook(required, V12, UNIT_FACTS)!;
}

function v11Book(raw: KafuoBookStructure): CoverageBookStructure {
  return teacherParityBook(raw, V11, UNIT_FACTS)!;
}

function slide(id: string, units: string[], extra: Partial<SceneOutline> = {}): SceneOutline {
  return {
    id,
    type: 'slide',
    title: id,
    description: '',
    keyPoints: [],
    order: 0,
    slideType: 'content',
    contentRole: 'explanation',
    teachingStage: { key: 'outcome_visual_explanations', flowIndex: 1 },
    sourceContentUnitIds: units,
    ...extra,
  } as SceneOutline;
}

function lesson309HappyPlan(): SceneOutline[] {
  return [
    slide('scene_1', ['6814'], {
      title: 'قصة مادتين',
      slideType: 'cover',
      contentRole: 'orientation',
      teachingStage: { key: 'lesson_opener', flowIndex: 0 },
    }),
    slide('scene_17', ['6814'], { title: 'تزايد تركيز CFC-11' }),
    slide('scene_18', ['6814', '6815'], {
      title: 'قراءة تغير تركيز CFCs',
      contentRole: 'worked_example',
    }),
    slide('scene_19', ['6817'], { title: 'خلاصة الدرس', contentRole: 'summary' }),
    slide('scene_20', ['6818'], {
      title: 'تمارين',
      slideType: 'transition',
      contentRole: undefined,
    }),
    slide('scene_21', ['6818', '6814'], {
      title: 'حل التمارين ١–٣',
      contentRole: 'worked_example',
      keyPoints: ['تمرين ١ (س١ في كتابك)', 'تمرين ٢ (س٢ في كتابك)', 'تمرين ٣ (س٣ في كتابك)'],
    }),
    slide('scene_22', ['6818', '6814'], {
      title: 'حل التمارين ٤–٦',
      contentRole: 'worked_example',
      keyPoints: ['تمرين ٤ (س٤ في كتابك)', 'تمرين ٥ (س٥ في كتابك)', 'تمرين ٦ (س٦ في كتابك)'],
    }),
    {
      id: 'scene_23',
      type: 'quiz',
      title: 'تحقق من فهم تطور مركبات CFCs',
      description: '',
      keyPoints: [],
      order: 0,
      teachingStage: { key: 'outcome_check_understanding', flowIndex: 2 },
      sourceContentUnitIds: ['6814', '6815', '6817'],
    } as SceneOutline,
  ];
}

describe('D1: g5.v12 exercises block follows book order', () => {
  it('passes with no EXERCISES_MISPLACED on lesson 309 shape [teaching..., summary, تمارين, solutions]', () => {
    const book = v12Book(LESSON_309_BOOK);
    const diagnostics = findBookCoverageDiagnostics(lesson309HappyPlan(), book);
    expect(diagnostics.filter((d) => d.code === EXERCISES_MISPLACED)).toEqual([]);
    expect(diagnostics.filter((d) => d.code === BOOK_COVERAGE_INCOMPLETE)).toEqual([]);
  });

  it('still flags exercises placed before the last teaching slide when book prints them after summary', () => {
    const book = v12Book(LESSON_309_BOOK);
    const [cover, t1, t2, summary, exTrans, sol1, sol2, quiz] = lesson309HappyPlan();
    const earlyPlan = [cover!, t1!, exTrans!, sol1!, sol2!, t2!, summary!, quiz!];
    const misplaced = findBookCoverageDiagnostics(earlyPlan, book).filter(
      (d) => d.code === EXERCISES_MISPLACED,
    );
    expect(misplaced.map((d) => d.outlineId)).toEqual(['scene_21', 'scene_22']);
  });

  it('still flags exercises after summary when the book prints exercises before summary', () => {
    const book = v12Book(EXERCISES_BEFORE_SUMMARY_BOOK);
    const misplaced = findBookCoverageDiagnostics(lesson309HappyPlan(), book).filter(
      (d) => d.code === EXERCISES_MISPLACED,
    );
    expect(misplaced.map((d) => d.outlineId)).toEqual(['scene_21', 'scene_22']);
  });

  it('flags a non-contiguous exercises block (split solutions or misplaced تمارين transition)', () => {
    const book = v12Book(LESSON_309_BOOK);
    const [cover, t1, t2, summary, exTrans, sol1, sol2, quiz] = lesson309HappyPlan();

    // Summary splits the two solution slides.
    const splitSolutions = [cover!, t1!, t2!, exTrans!, sol1!, summary!, sol2!, quiz!];
    expect(
      findBookCoverageDiagnostics(splitSolutions, book)
        .filter((d) => d.code === EXERCISES_MISPLACED)
        .map((d) => d.outlineId),
    ).toEqual(['scene_22']);

    // «تمارين» transition sits after the solutions instead of right before sol1.
    const trailingTransition = [cover!, t1!, t2!, summary!, sol1!, sol2!, exTrans!, quiz!];
    expect(
      findBookCoverageDiagnostics(trailingTransition, book)
        .filter((d) => d.code === EXERCISES_MISPLACED)
        .map((d) => d.outlineId),
    ).toEqual(['scene_20']);

    // Summary sits between «تمارين» transition and the solutions.
    const separatedTransition = [cover!, t1!, t2!, exTrans!, summary!, sol1!, sol2!, quiz!];
    expect(
      findBookCoverageDiagnostics(separatedTransition, book)
        .filter((d) => d.code === EXERCISES_MISPLACED)
        .map((d) => d.outlineId),
    ).toEqual(['scene_20']);
  });

  it('auto-places a scattered lesson 309 exercises block into contiguous book order via placeOutlinesByBookPart', () => {
    const map = buildBookPartMap(LESSON_309_BOOK, OBJECTIVES, FLOW)!;
    const book = v12Book(LESSON_309_BOOK);
    const [cover, t1, t2, summary, exTrans, sol1, sol2, quiz] = lesson309HappyPlan();
    // Exact checkpoint shape: sol1, sol2, summary, then «تمارين» at the end.
    const broken = [cover!, t1!, t2!, sol1!, sol2!, summary!, exTrans!, quiz!];

    const placed = placeOutlinesByBookPart(broken, map, FLOW);
    expect(placed).not.toBeNull();
    expect(placed!.outlines.map((o) => o.id)).toEqual([
      'scene_1',
      'scene_17',
      'scene_18',
      'scene_19',
      'scene_20',
      'scene_21',
      'scene_22',
      'scene_23',
    ]);
    expect(
      findBookCoverageDiagnostics(placed!.outlines, book).filter(
        (d) => d.code === EXERCISES_MISPLACED,
      ),
    ).toEqual([]);
  });

  it('auto-places exercises before summary when the book prints exercises before summary', () => {
    const map = buildBookPartMap(EXERCISES_BEFORE_SUMMARY_BOOK, OBJECTIVES, FLOW)!;
    const book = v12Book(EXERCISES_BEFORE_SUMMARY_BOOK);
    // Planner put summary before exercises, contradicting the book.
    const placed = placeOutlinesByBookPart(lesson309HappyPlan(), map, FLOW);
    expect(placed).not.toBeNull();
    expect(placed!.outlines.map((o) => o.id)).toEqual([
      'scene_1',
      'scene_17',
      'scene_18',
      'scene_20',
      'scene_21',
      'scene_22',
      'scene_19',
      'scene_23',
    ]);
    expect(
      findBookCoverageDiagnostics(placed!.outlines, book).filter(
        (d) => d.code === EXERCISES_MISPLACED,
      ),
    ).toEqual([]);
  });

  it('repairBookCoverageGaps moves a misplaced exercises block to book order without a model call', async () => {
    const book = v12Book(LESSON_309_BOOK);
    const [cover, t1, t2, summary, exTrans, sol1, sol2, quiz] = lesson309HappyPlan();
    const broken = [cover!, t1!, t2!, sol1!, summary!, sol2!, exTrans!, quiz!];

    const direct = placeExercisesBlock(broken, book);
    expect(direct.moved).toBe(true);
    expect(direct.outlines.map((o) => o.id)).toEqual([
      'scene_1',
      'scene_17',
      'scene_18',
      'scene_19',
      'scene_20',
      'scene_21',
      'scene_22',
      'scene_23',
    ]);

    const blocking = findBookCoverageDiagnostics(broken, book);
    expect(blocking.some((d) => d.code === EXERCISES_MISPLACED)).toBe(true);
    const aiCall = vi.fn(async () => '{}');
    const context: BookCoverageRepairContext = {
      book,
      flow: FLOW,
      units: [],
      skillOptions: null,
      language: 'ar-SA',
      languageDirective: '',
      visuals: [],
      diagnose: (outlines) => ({
        outlines,
        blocking: findBookCoverageDiagnostics(outlines, book),
      }),
    };
    const repaired = await repairBookCoverageGaps(broken, blocking, aiCall, context);
    expect(aiCall).not.toHaveBeenCalled();
    expect(repaired.inserted).toBe(0);
    expect(repaired.restructured).toBeGreaterThan(0);
    expect(repaired.blocking.filter((d) => d.code === EXERCISES_MISPLACED)).toEqual([]);
  });

  it('placeOutlinesByBookPart checks cited exercise units, not unrelated pre-summary usable exercises', () => {
    const mixedBook: KafuoBookStructure = {
      ...LESSON_309_BOOK,
      units: [
        LESSON_309_BOOK.units[0]!,
        LESSON_309_BOOK.units[1]!,
        // Usable exercise BEFORE summary, not cited by the plan:
        {
          contentUnitId: '6816',
          kind: 'SECTION_ASSESSMENT',
          element: 'exercise',
          required: false,
          partIndex: 4,
        },
        LESSON_309_BOOK.units[3]!, // 6817 SECTION_SUMMARY
        LESSON_309_BOOK.units[4]!, // 6818 SECTION_ASSESSMENT (cited by the plan)
      ],
    };
    const map = buildBookPartMap(mixedBook, OBJECTIVES, FLOW)!;
    // The happy plan cites only 6818 (after summary): placeOutlinesByBookPart must keep it after summary.
    const placed = placeOutlinesByBookPart(lesson309HappyPlan(), map, FLOW);
    expect(placed).toBeNull();
  });
});

describe('D2: summary unit coverage and lastTaught on g5.v12', () => {
  it('satisfies SECTION_SUMMARY (and other summary kinds) via a summary slide and never inserts a teaching slide', async () => {
    const book = v12Book(LESSON_309_BOOK);
    const plan = lesson309HappyPlan();
    expect(findBookCoverageGaps(plan, book)).toEqual([]);

    const aiCall = vi.fn(async () => '{}');
    const planFn = vi.fn();
    const context: BookCoverageRepairContext = {
      book,
      flow: FLOW,
      units: [{ id: '6817', order: 18, role: 'SECTION_SUMMARY', title: 'الخلاصة', text: 'ملخص' }],
      skillOptions: null,
      language: 'ar-SA',
      languageDirective: '',
      visuals: [],
      diagnose: (outlines) => ({
        outlines,
        blocking: findBookCoverageDiagnostics(outlines, book),
      }),
      plan: planFn as BookCoverageRepairContext['plan'],
    };
    const result = await repairBookCoverageGaps(
      plan,
      findBookCoverageDiagnostics(plan, book),
      aiCall,
      context,
    );
    expect(result.inserted).toBe(0);
    expect(planFn).not.toHaveBeenCalled();
    expect(result.outlines.filter((o) => o.sourceContentUnitIds?.includes('6817'))).toHaveLength(2); // scene_19 + quiz
  });

  it('ignores slides whose only cited units are summary units when computing lastTaught', () => {
    const book = v12Book(LESSON_309_BOOK);
    const [cover, t1, t2, summary, exTrans, sol1, sol2, quiz] = lesson309HappyPlan();
    // Simulate a stray non-summary-role slide citing only 6817 sitting AFTER the exercises.
    const straySummarySlide = slide('stray-summary-teaching', ['6817'], {
      title: 'الخلاصة',
      contentRole: 'explanation',
    });
    const plan = [cover!, t1!, t2!, summary!, exTrans!, sol1!, sol2!, straySummarySlide, quiz!];
    const misplaced = findBookCoverageDiagnostics(plan, book).filter(
      (d) => d.code === EXERCISES_MISPLACED,
    );
    expect(misplaced).toEqual([]);
  });
});

describe('v11 compatibility: byte-identical behaviour off g5.v12', () => {
  it('still flags exercises after summary on g5.v11 even when the book prints exercises after summary', () => {
    const book = v11Book(LESSON_309_BOOK);
    const misplaced = findBookCoverageDiagnostics(lesson309HappyPlan(), book).filter(
      (d) => d.code === EXERCISES_MISPLACED,
    );
    expect(misplaced.map((d) => d.outlineId)).toEqual(['scene_21', 'scene_22']);
    expect(misplaced[0]!.message).toBe(
      'outline #6 solves exercises outside the exercises block, which closes the last part before its summary slide',
    );
  });

  it('does not move exercises in placeExercisesBlock on g5.v11', () => {
    const book = v11Book(LESSON_309_BOOK);
    const plan = lesson309HappyPlan();
    const res = placeExercisesBlock(plan, book);
    expect(res.moved).toBe(false);
    expect(res.outlines.map((o) => o.id)).toEqual(plan.map((o) => o.id));
  });
});
