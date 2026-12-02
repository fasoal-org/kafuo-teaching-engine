import { describe, expect, it } from 'vitest';
import { buildSpokenScriptContext } from '@openmaic/generation';
import {
  bookStructureRequirement,
  findBookCoverageGaps,
  isOneSlideCheckLesson,
  teacherParityBook,
} from '@/lib/server/teaching-package/book-coverage';
import { instructionFor } from '@/lib/server/teaching-package/book-coverage-repair';
import {
  bookPartsRequirement,
  type BookPartMap,
} from '@/lib/server/teaching-package/book-part-placement';
import {
  insertAttemptQuizzes,
  planAttemptQuizCount,
} from '@/lib/server/teaching-package/attempt-quizzes';
import {
  guideOutlinePlans,
  resolveTeacherGuide,
} from '@/lib/server/teaching-package/guide-answers';
import {
  evaluateHardPlanCap,
  LESSON_OVER_BUDGET,
  reservedAttemptQuizCount,
} from '@/lib/server/teaching-package/lesson-budget';
import {
  resolveSpeechRegisterPolicy,
  resolveSpokenScriptOptions,
  validateOneSlideCheckAnswerBoundary,
} from '@/lib/server/speech/register-policy';
import type { SceneOutline } from '@/lib/types/generation';
import type {
  KafuoBookStructure,
  KafuoTeacherGuide,
  TeachingFlowEntry,
} from '@/lib/types/teaching-package';

const V13 = { key: 'g5', version: 'g5.v13' } as const;
const V12 = { key: 'g5', version: 'g5.v12' } as const;

function makeOutline(overrides: Partial<SceneOutline> & { id: string }): SceneOutline {
  return {
    type: 'slide',
    slideType: 'content',
    contentRole: 'explanation',
    title: overrides.id,
    description: 'test slide',
    keyPoints: ['نقطة أساسية'],
    order: 1,
    ...overrides,
  } as SceneOutline;
}

const LESSON_214_FLOW: TeachingFlowEntry[] = [
  { stage: 'outcome_visual_explanations', instructions: '' },
  { stage: 'outcome_visual_explanations', instructions: '' },
];

function makeLesson214Book(): KafuoBookStructure {
  return {
    templateVersionId: 'math_worked_examples_v1',
    rules: [
      { kind: 'KEY_CONCEPT', element: 'key_concept', required: true },
      { kind: 'EXAMPLE', element: 'worked_example', required: true },
      { kind: 'CHECK_YOUR_UNDERSTANDING', element: 'try_it', required: true },
      { kind: 'PRACTICE', element: 'exercise', required: false },
    ],
    exercisePolicy: {
      minExercises: 6,
      maxExercises: 6,
      minExerciseSlides: 2,
      maxExerciseSlides: 2,
    },
    units: [
      {
        contentUnitId: '2141',
        kind: 'KEY_CONCEPT',
        element: 'key_concept',
        partIndex: 1,
        required: true,
      },
      {
        contentUnitId: '2142',
        kind: 'EXAMPLE',
        element: 'worked_example',
        partIndex: 1,
        required: true,
      },
      {
        contentUnitId: '2143',
        kind: 'CHECK_YOUR_UNDERSTANDING',
        element: 'try_it',
        partIndex: 1,
        pairedExampleUnitId: '2142',
        required: true,
      },
      {
        contentUnitId: '2144',
        kind: 'EXAMPLE',
        element: 'worked_example',
        partIndex: 1,
        required: true,
      },
      {
        contentUnitId: '2145',
        kind: 'CHECK_YOUR_UNDERSTANDING',
        element: 'try_it',
        partIndex: 1,
        pairedExampleUnitId: '2144',
        required: true,
      },
      {
        contentUnitId: '2146',
        kind: 'EXAMPLE',
        element: 'worked_example',
        partIndex: 1,
        required: true,
      },
      {
        contentUnitId: '2147',
        kind: 'CHECK_YOUR_UNDERSTANDING',
        element: 'try_it',
        partIndex: 1,
        pairedExampleUnitId: '2146',
        required: true,
      },
      {
        contentUnitId: '2148',
        kind: 'KEY_CONCEPT',
        element: 'key_concept',
        partIndex: 2,
        required: true,
      },
      {
        contentUnitId: '2149',
        kind: 'EXAMPLE',
        element: 'worked_example',
        partIndex: 2,
        required: true,
      },
      {
        contentUnitId: '2150',
        kind: 'CHECK_YOUR_UNDERSTANDING',
        element: 'try_it',
        partIndex: 2,
        pairedExampleUnitId: '2149',
        required: true,
      },
      {
        contentUnitId: '2151',
        kind: 'EXAMPLE',
        element: 'worked_example',
        partIndex: 2,
        required: true,
      },
      {
        contentUnitId: '2152',
        kind: 'CHECK_YOUR_UNDERSTANDING',
        element: 'try_it',
        partIndex: 2,
        pairedExampleUnitId: '2151',
        required: true,
      },
      {
        contentUnitId: '2153',
        kind: 'EXAMPLE',
        element: 'worked_example',
        partIndex: 2,
        required: true,
      },
      {
        contentUnitId: '2154',
        kind: 'CHECK_YOUR_UNDERSTANDING',
        element: 'try_it',
        partIndex: 2,
        pairedExampleUnitId: '2153',
        required: true,
      },
      {
        contentUnitId: '2155',
        kind: 'PRACTICE',
        element: 'exercise',
        partIndex: 2,
        required: false,
      },
      {
        contentUnitId: '2156',
        kind: 'PRACTICE',
        element: 'exercise',
        partIndex: 2,
        required: false,
      },
      {
        contentUnitId: '2157',
        kind: 'PRACTICE',
        element: 'exercise',
        partIndex: 2,
        required: false,
      },
      {
        contentUnitId: '2158',
        kind: 'PRACTICE',
        element: 'exercise',
        partIndex: 2,
        required: false,
      },
      {
        contentUnitId: '2159',
        kind: 'PRACTICE',
        element: 'exercise',
        partIndex: 2,
        required: false,
      },
      {
        contentUnitId: '2160',
        kind: 'PRACTICE',
        element: 'exercise',
        partIndex: 2,
        required: false,
      },
    ],
  };
}

describe('g5.v13 one-slide checks (MATH only) + hard 20-scene cap (all v13)', () => {
  it('gates oneSlideChecks strictly on g5.v13 + MATH', () => {
    expect(isOneSlideCheckLesson(V13, 'MATH')).toBe(true);
    expect(isOneSlideCheckLesson(V13, 'math')).toBe(true);
    expect(isOneSlideCheckLesson(V13, 'CHEMISTRY')).toBe(false);
    expect(isOneSlideCheckLesson(V13, 'PHYSICS')).toBe(false);
    expect(isOneSlideCheckLesson(V12, 'MATH')).toBe(false);

    const raw = makeLesson214Book();
    expect(teacherParityBook(raw, V13, undefined, undefined, 'MATH')?.oneSlideChecks).toBe(true);
    expect(
      teacherParityBook(raw, V13, undefined, undefined, 'CHEMISTRY')?.oneSlideChecks,
    ).toBeUndefined();
    expect(
      teacherParityBook(raw, V12, undefined, undefined, 'MATH')?.oneSlideChecks,
    ).toBeUndefined();
  });

  it('MATH v13 one-slide check passes coverage, gets 0 check attempt quizzes, and exercises still get attempts', () => {
    const book = teacherParityBook(makeLesson214Book(), V13, undefined, undefined, 'MATH')!;
    const unitTexts = new Map<string, string>([
      [
        '2143',
        'تحقق من فهمك:\n1A) اكتب بصيغة الميل والمقطع معادلة المستقيم الذي ميله 3 والمقطع الصادي 5.',
      ],
      ['2155', 'تأكد:\n1) اكتب معادلة المستقيم المار بالنقطة (2, 1) وميله 4.'],
      ['2156', '2) اكتب معادلة المستقيم المار بالنقطتين (0, 2) و (3, 8).'],
    ]);

    // Coverage accepts one worked_example slide citing try_it without a check_understanding slide.
    const miniBook: KafuoBookStructure = {
      ...book,
      units: [
        {
          contentUnitId: '2142',
          kind: 'EXAMPLE',
          element: 'worked_example',
          partIndex: 1,
          required: true,
        },
        {
          contentUnitId: '2143',
          kind: 'CHECK_YOUR_UNDERSTANDING',
          element: 'try_it',
          partIndex: 1,
          pairedExampleUnitId: '2142',
          required: true,
        },
      ],
    };
    const miniCoverage = teacherParityBook(miniBook, V13, undefined, undefined, 'MATH')!;
    const outlines: SceneOutline[] = [
      makeOutline({ id: 'ex-1', contentRole: 'worked_example', sourceContentUnitIds: ['2142'] }),
      makeOutline({ id: 'chk-1', contentRole: 'worked_example', sourceContentUnitIds: ['2143'] }),
    ];
    expect(findBookCoverageGaps(outlines, miniCoverage)).toEqual([]);

    // insertAttemptQuizzes injects 0 check attempts on MATH v13, while still injecting exercise attempts.
    const withExercise: SceneOutline[] = [
      ...outlines,
      makeOutline({
        id: 'exer-1',
        contentRole: 'worked_example',
        sourceContentUnitIds: ['2155', '2156'],
      }),
    ];
    const injected = insertAttemptQuizzes(withExercise, book, {
      unitTexts,
      bookTextOnly: true,
      lessonBudget: true,
      oneSlideChecks: true,
    });
    const attemptIds = injected.filter((o) => o.type === 'quiz').map((o) => o.id);
    expect(attemptIds).toEqual(['exer-1-attempt']);

    // Reserved count matches: 0 check attempts, 2 exercise attempts for lesson 214 (6 exercises -> 2 exercise slides).
    expect(planAttemptQuizCount(book, { lessonBudget: true, oneSlideChecks: true })).toBe(2);
    expect(reservedAttemptQuizCount(book)).toBe(2);
  });

  it('MATH v13 one-slide check receives approved teacher-guide answers and enforces narration pause boundary', () => {
    const book: KafuoBookStructure = {
      templateVersionId: 'math_worked_examples_v1',
      rules: [{ kind: 'CHECK_YOUR_UNDERSTANDING', element: 'try_it', required: true }],
      units: [
        {
          contentUnitId: '2143',
          kind: 'CHECK_YOUR_UNDERSTANDING',
          element: 'try_it',
          partIndex: 1,
          required: true,
        },
      ],
    };
    const guide: KafuoTeacherGuide = {
      guideId: 'tg-214',
      items: [
        {
          contentUnitId: '2143',
          label: '1A',
          status: 'approved',
          answer: { type: 'text', value: 'y = 3x + 5' },
        },
      ],
    };
    const facts = { '2143': { itemLabels: ['1A'], hiddenSteps: [] } };
    const resolved = resolveTeacherGuide(guide, book, facts);
    const checkSlide = makeOutline({
      id: 'chk-1',
      contentRole: 'worked_example',
      sourceContentUnitIds: ['2143'],
    });

    // Without oneSlideChecks (v12), a worked_example citing try_it without a preceding try-it slide gets role: 'try' (withholds answer).
    const v12Plans = guideOutlinePlans([checkSlide], book, resolved, { facts });
    expect(v12Plans.get('chk-1')?.role).toBe('try');

    // With oneSlideChecks: true (MATH v13), it gets role: 'solution' with the approved answer.
    const mathV13Plans = guideOutlinePlans([checkSlide], book, resolved, {
      facts,
      oneSlideChecks: true,
    });
    expect(mathV13Plans.get('chk-1')?.role).toBe('solution');
    expect(mathV13Plans.get('chk-1')?.items.length).toBe(1);

    // Narration prompt includes one-slide check pause rule ONLY for MATH v13.
    const mathPolicy = resolveSpeechRegisterPolicy({ language: 'ar-SA', subjectCode: 'MATH' });
    const mathSpoken = buildSpokenScriptContext(
      resolveSpokenScriptOptions('ar-SA', mathPolicy, {
        chemicalSymbolsByName: true,
        oneSlideCheckPauseRule: true,
      }),
      null,
    );
    expect(mathSpoken.spokenScriptPolicy).toContain('One-slide check narration (g5.v13 MATH)');

    const chemPolicy = resolveSpeechRegisterPolicy({ language: 'ar-SA', subjectCode: 'CHEMISTRY' });
    const chemSpoken = buildSpokenScriptContext(
      resolveSpokenScriptOptions('ar-SA', chemPolicy, { chemicalSymbolsByName: true }),
      null,
    );
    expect(chemSpoken.spokenScriptPolicy).not.toContain('One-slide check narration (g5.v13 MATH)');

    // Answer-boundary validator: items -> pause -> solution passes; answer before pause or missing pause fails.
    expect(
      validateOneSlideCheckAnswerBoundary(
        [
          'خلونا نقرأ تحقق من فهمك: اكتب معادلة المستقيم الذي ميله ثلاثة والمقطع الصادي خمسة.',
          'وقف الفيديو الحين وجرّب تحل بنفسك قبل ما نشوف الحل.',
          'تمام، نعوض في الصيغة ويطلع معنا واي يساوي ثلاثة إكس زائد خمسة.',
        ],
        ['ثلاثة إكس زائد خمسة'],
      ),
    ).toEqual({ ok: true });

    expect(
      validateOneSlideCheckAnswerBoundary(
        ['الناتج هو ثلاثة إكس زائد خمسة. وقف الفيديو وجرّب تحل بنفسك.', 'وكذا خلصنا.'],
        ['ثلاثة إكس زائد خمسة'],
      ),
    ).toEqual({ ok: false, reason: 'answer_before_pause' });

    expect(
      validateOneSlideCheckAnswerBoundary(['اكتب المعادلة، الجواب ثلاثة إكس زائد خمسة.']),
    ).toEqual({ ok: false, reason: 'missing_pause' });
  });

  it('CHEMISTRY v13 keeps attempt-quiz + solution-slide check behaviour unchanged', () => {
    const chemBook: KafuoBookStructure = {
      templateVersionId: 'science_concepts_v1',
      rules: [{ kind: 'CHECK', element: 'try_it', required: true }],
      units: [
        { contentUnitId: '6809', kind: 'CHECK', element: 'try_it', partIndex: 1, required: true },
      ],
    };
    const unitTexts = new Map<string, string>([
      ['6809', 'ماذا قرأت؟\n1) لماذا تتحطم جزيئات الأوزون في طبقة الستراتوسفير؟'],
    ]);
    const outlines = [
      makeOutline({
        id: 'chem-sol-1',
        contentRole: 'worked_example',
        sourceContentUnitIds: ['6809'],
      }),
    ];
    const injected = insertAttemptQuizzes(outlines, chemBook, {
      unitTexts,
      bookTextOnly: true,
      lessonBudget: true,
    });
    expect(injected.map((o) => o.id)).toEqual(['chem-sol-1-attempt', 'chem-sol-1']);

    const partMap: BookPartMap = {
      parts: [{ partIndex: 1, flowIndex: 0, objectiveRef: 'LO-1', unitIds: ['6809'] }],
      units: new Map([
        ['6809', { id: '6809', position: 0, partIndex: 1, flowIndex: 0, element: 'try_it' }],
      ]),
      blocks: [0],
      statements: new Map([[0, 'LO-1']]),
      exerciseUnitIds: new Set(),
    };
    const chemParts = bookPartsRequirement(partMap, LESSON_214_FLOW, null, null, {
      lessonBudget: true,
      reservedAttemptQuizzes: 1,
      maxScenes: 20,
    });
    expect(chemParts).toContain('CHECKS WITH ATTEMPT QUIZZES');
    expect(chemParts).not.toContain('ONE-SLIDE CHECKS (g5.v13 MATH)');
  });

  it('C3 hard 20-scene cap flags plans over 20 (planned + reserved) and passes at <= 20', () => {
    const outlines19 = Array.from({ length: 19 }, (_, i) => makeOutline({ id: `s-${i + 1}` }));
    const overMath = evaluateHardPlanCap(outlines19, 2, { oneSlideChecks: true });
    expect(overMath).not.toBeNull();
    expect(overMath?.code).toBe(LESSON_OVER_BUDGET);
    expect(overMath?.message).toContain('19 scenes plus 2 reserved attempt quizzes = 21 total');
    expect(overMath?.message).toContain('at most 18 scenes total');
    expect(overMath?.message).toContain('ONE worked_example slide');

    const overChem = evaluateHardPlanCap(outlines19, 2, { oneSlideChecks: false });
    expect(overChem?.code).toBe(LESSON_OVER_BUDGET);
    expect(overChem?.message).toContain('no separate check_understanding slide');

    const outlines18 = outlines19.slice(0, 18);
    expect(evaluateHardPlanCap(outlines18, 2, { oneSlideChecks: true })).toBeNull();

    // Coverage repair instruction for missing_try_it on MATH v13 asks for a one-slide worked_example.
    const repairInstr = instructionFor(
      {
        kind: 'missing_try_it',
        unit: {
          contentUnitId: '2143',
          kind: 'CHECK_YOUR_UNDERSTANDING',
          element: 'try_it',
          required: true,
        },
        message: 'missing',
      },
      true,
      true,
    );
    expect(repairInstr).toContain('contentRole worked_example');
    expect(repairInstr).toContain('pause');
    expect(repairInstr).not.toContain('check_understanding');
  });

  it('v12 planner text stays unchanged (requires try-it slide + solution slide)', () => {
    const raw = makeLesson214Book();
    const v12Req = bookStructureRequirement(raw, {
      teacherParity: true,
      learnerFirst: true,
      bookPartPlacement: true,
      lessonBudget: false,
      subjectCode: 'MATH',
    });
    expect(v12Req).toContain('every required unit gets its own instructional slide that cites it.');
    expect(v12Req).toContain(
      'every try_it unit gets ONE try-it slide (contentRole check_understanding)',
    );
    expect(v12Req).toContain('needs its try-it slide AND its solution slide(s)');
  });

  it('dry-renders lesson 214 (MATH, g5.v13) planner text with no contradictory try-it wording and 20-scene budget', () => {
    const raw = makeLesson214Book();
    const coverageBook = teacherParityBook(raw, V13, undefined, undefined, 'MATH')!;
    const reserved = reservedAttemptQuizCount(coverageBook);
    expect(reserved).toBe(2); // Only the 2 exercise attempt quizzes; 0 for the 6 checks!

    const partMap: BookPartMap = {
      parts: [
        {
          partIndex: 1,
          flowIndex: 0,
          objectiveRef: 'LO-1',
          unitIds: ['2141', '2142', '2143', '2144', '2145', '2146', '2147'],
        },
        {
          partIndex: 2,
          flowIndex: 1,
          objectiveRef: 'LO-2',
          unitIds: ['2148', '2149', '2150', '2151', '2152', '2153', '2154'],
        },
      ],
      units: new Map(),
      blocks: [0, 1],
      statements: new Map([
        [0, 'LO-1'],
        [1, 'LO-2'],
      ]),
      exerciseUnitIds: new Set(['2155', '2156', '2157', '2158', '2159', '2160']),
    };

    const fullPlannerPrompt = [
      bookStructureRequirement(raw, {
        teacherParity: true,
        learnerFirst: true,
        bookPartPlacement: true,
        lessonBudget: true,
        subjectCode: 'MATH',
      }),
      bookPartsRequirement(partMap, LESSON_214_FLOW, null, null, {
        lessonBudget: true,
        oneSlideChecks: true,
        reservedAttemptQuizzes: reserved,
        maxScenes: 20,
      }),
    ].join('\n');

    expect(fullPlannerPrompt).not.toContain('own instructional slide');
    expect(fullPlannerPrompt).not.toContain('gets ONE try-it slide');
    expect(fullPlannerPrompt).not.toContain('needs its try-it slide');
    expect(fullPlannerPrompt).not.toContain('CHECKS WITH ATTEMPT QUIZZES');
    expect(fullPlannerPrompt).not.toContain('Two small checks');
    expect(fullPlannerPrompt).toContain('CHECKS (g5.v13 MATH — one-slide check)');
    expect(fullPlannerPrompt).toContain('ONE-SLIDE CHECKS (g5.v13 MATH)');
    expect(fullPlannerPrompt).toContain(
      'LESSON SCENE BUDGET (g5.v13): plan at most 20 scenes total including the 2 attempt quizzes that will be injected after planning (this lesson reserves 2 attempt quizzes; plan at most 18 other scenes; aim for 10–15 total).',
    );
  });
});
