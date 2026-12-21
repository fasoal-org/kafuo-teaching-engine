import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  annotateBookMarkers,
  BOOK_COVERAGE_INCOMPLETE,
  bookStructureRequirement,
  findBookCoverageDiagnostics,
  findBookCoverageGaps,
  plannerVisibleRequiredUnitIds,
  requireEssentialUntypedUnits,
  requireTaughtUnits,
  teacherParityBook,
} from '@/lib/server/teaching-package/book-coverage';
import {
  buildKafuoStartRequest,
  canonicalRequestDigest,
  parseKafuoGenerationRequest,
} from '@/lib/server/teaching-package/kafuo-request';
import type { SceneOutline } from '@/lib/types/generation';
import type { KafuoBookStructure } from '@/lib/types/teaching-package';

const BOOK: KafuoBookStructure = {
  templateVersionId: '5',
  rules: [
    { kind: 'KEY_CONCEPT', element: 'key_concept', required: true },
    { kind: 'WORKED_EXAMPLE', element: 'worked_example', required: true },
    { kind: 'UNDERSTANDING_CHECK', element: 'try_it', required: true },
  ],
  units: [
    { contentUnitId: '10', kind: 'LEARNING_GOALS', element: 'objective_source', required: false },
    {
      contentUnitId: '11',
      kind: 'KEY_CONCEPT',
      element: 'key_concept',
      required: true,
      partIndex: 1,
    },
    {
      contentUnitId: '12',
      kind: 'WORKED_EXAMPLE',
      element: 'worked_example',
      required: true,
      partIndex: 1,
    },
    {
      contentUnitId: '13',
      kind: 'UNDERSTANDING_CHECK',
      element: 'try_it',
      required: true,
      partIndex: 1,
      pairedExampleUnitId: '12',
    },
  ],
};

function slide(id: string, units: string[], extra: Partial<SceneOutline> = {}): SceneOutline {
  return {
    id,
    type: 'slide',
    title: id,
    slideType: 'content',
    contentRole: 'explanation',
    sourceContentUnitIds: units,
    ...extra,
  } as SceneOutline;
}

describe('g5.v7 book coverage gate', () => {
  it('passes when every element, try-it and solution has its slide', () => {
    const outlines = [
      slide('t', ['11'], { slideType: 'transition' }),
      slide('kc', ['11']),
      slide('ex', ['12'], { contentRole: 'worked_example' }),
      slide('try', ['13'], { contentRole: 'check_understanding' }),
      slide('sol', ['13'], { contentRole: 'worked_example' }),
    ];
    expect(findBookCoverageDiagnostics(outlines, BOOK)).toEqual([]);
  });

  it('names a missing element and never counts a structural slide as teaching it', () => {
    const outlines = [
      slide('t', ['11'], { slideType: 'transition' }),
      slide('ex', ['12'], { contentRole: 'worked_example' }),
      slide('try', ['13'], { contentRole: 'check_understanding' }),
    ];
    const diagnostics = findBookCoverageDiagnostics(outlines, BOOK);
    expect(diagnostics.map((d) => d.message)).toEqual([
      'KEY_CONCEPT 11 in part 1 has no teaching slide',
      'UNDERSTANDING_CHECK 13 in part 1 has a try-it slide but no solution slide after it',
    ]);
    expect(diagnostics.every((d) => d.code === BOOK_COVERAGE_INCOMPLETE)).toBe(true);
    expect(diagnostics.every((d) => d.disposition === 'admin_correctable')).toBe(true);
  });

  it('places each gap after its anchor slide', () => {
    const outlines = [
      slide('kc', ['11']),
      slide('ex', ['12'], { contentRole: 'worked_example' }),
      slide('try', ['13'], { contentRole: 'check_understanding' }),
    ];
    const gaps = findBookCoverageGaps(outlines, BOOK);
    expect(gaps.map((g) => [g.kind, g.unit.contentUnitId, g.anchorIndex])).toEqual([
      ['missing_solution', '13', 2],
    ]);

    const noTryIt = findBookCoverageGaps(outlines.slice(0, 2), BOOK);
    expect(noTryIt.map((g) => [g.kind, g.anchorIndex])).toEqual([
      ['missing_teaching', 1],
      ['missing_try_it', 1],
    ]);

    const noExample = findBookCoverageGaps([slide('kc', ['11'])], BOOK);
    expect(noExample.map((g) => [g.kind, g.unit.contentUnitId, g.anchorIndex])).toEqual([
      ['missing_teaching', '12', 0],
      ['missing_teaching', '13', 0],
      ['missing_try_it', '13', undefined],
    ]);
  });

  it('flags a check solved before its try-it, with no anchor to re-plan from', () => {
    // Lesson 306: the example's slide also worked its check, ahead of the try-it.
    const outlines = [
      slide('kc', ['11']),
      slide('ex', ['12', '13'], { contentRole: 'worked_example' }),
      slide('try', ['13'], { contentRole: 'check_understanding' }),
      slide('sol', ['13'], { contentRole: 'worked_example' }),
    ];
    const gaps = findBookCoverageGaps(outlines, BOOK);
    expect(gaps.map((g) => [g.kind, g.unit.contentUnitId, g.anchorIndex])).toEqual([
      ['solution_before_try_it', '13', undefined],
    ]);
    expect(findBookCoverageDiagnostics(outlines, BOOK).map((d) => d.message)).toEqual([
      'UNDERSTANDING_CHECK 13 in part 1 is solved on a slide before its try-it slide',
    ]);
    expect(bookStructureRequirement(BOOK)).toContain('Never solve a try_it unit before');
    expect(bookStructureRequirement(BOOK)).toContain('stated as an estimate');
  });

  it('is a no-op without a book map (v6 and earlier)', () => {
    expect(findBookCoverageDiagnostics([], undefined)).toEqual([]);
    expect(bookStructureRequirement(undefined)).toBe('');
    expect(annotateBookMarkers('[[CONTENT_UNIT id=12 order=2 role=X]]', undefined)).toBe(
      '[[CONTENT_UNIT id=12 order=2 role=X]]',
    );
  });

  it('adds kind, element and part to the source markers only', () => {
    expect(annotateBookMarkers('[[CONTENT_UNIT id=12 order=2 role=WORKED_EXAMPLE]]\nx', BOOK)).toBe(
      '[[CONTENT_UNIT id=12 order=2 role=WORKED_EXAMPLE kind=WORKED_EXAMPLE element=worked_example part=1]]\nx',
    );
    expect(annotateBookMarkers('[[CONTENT_UNIT id=99 order=9 role=X]]', BOOK)).toBe(
      '[[CONTENT_UNIT id=99 order=9 role=X]]',
    );
  });

  it('requires an untyped part unit only when its role makes it essential', () => {
    const book: KafuoBookStructure = {
      ...BOOK,
      units: [
        ...BOOK.units,
        { contentUnitId: '14', kind: null, element: null, required: false, partIndex: 1 },
        { contentUnitId: '15', kind: null, element: null, required: false, partIndex: 1 },
        { contentUnitId: '16', kind: 'HOOK', element: 'ignore', required: false },
      ],
    };
    const effective = requireEssentialUntypedUnits(book, ['11', '12', '14', '16']);
    const required = effective!.units.filter((unit) => unit.required).map((u) => u.contentUnitId);
    expect(required).toEqual(['11', '12', '13', '14']);
    const outlines = [
      slide('kc', ['11']),
      slide('ex', ['12'], { contentRole: 'worked_example' }),
      slide('try', ['13'], { contentRole: 'check_understanding' }),
      slide('sol', ['13'], { contentRole: 'worked_example' }),
    ];
    expect(findBookCoverageGaps(outlines, effective).map((gap) => gap.message)).toEqual([
      'unit 14 in part 1 has no teaching slide',
    ]);
    expect(requireEssentialUntypedUnits(book, null)).toBe(book);
  });
});

function body(overrides: Record<string, unknown> = {}) {
  return {
    requestId: 'kafuo-req-1',
    tenantContext: { tenantId: 'tenant-1' },
    actorRef: 'user-42',
    learningItem: {
      type: 'lesson',
      id: '901',
      title: 'Deductive reasoning',
      unit: { id: '12', title: 'Unit 1' },
      curriculum: { id: '5', name: 'Math 1' },
      curriculumVersion: { id: '8', versionLabel: '2026-A' },
      language: 'ar',
    },
    learningObjectives: [
      {
        objectiveRef: '7001',
        snapshot: { statement: 'Law of Detachment.' },
        contentUnitIds: ['11', '12', '13'],
      },
    ],
    teachingModel: {
      key: 'g5',
      version: 'g5.v7',
      flow: [{ stage: 'lesson_opener', instructions: 'Cover.' }],
    },
    contentResource: {
      id: 'cs-77',
      url: 'https://r2.example.test/lesson.pdf?X-Amz-Signature=abc',
      mimeType: 'application/pdf',
    },
    generation: {},
    bookStructure: BOOK,
    ...overrides,
  };
}

describe('g5.v7 coverage in the correction re-diagnosis', () => {
  it('keeps naming a missing element after an outline edit', async () => {
    const { diagnoseCandidateOutlines } =
      await import('@/lib/server/teaching-package/outline-correction');
    const outlines = [slide('ex', ['12'], { contentRole: 'worked_example' })];
    const context = { flow: [], contentUnitIds: null, sourceImages: [], governed: false };
    const withBook = diagnoseCandidateOutlines(outlines, { ...context, bookStructure: BOOK });
    const without = diagnoseCandidateOutlines(outlines, context);
    // KC 11 has no slide; check 13 has neither a teaching slide nor a try-it slide.
    expect(withBook.blocking.filter((d) => d.code === BOOK_COVERAGE_INCOMPLETE)).toHaveLength(3);
    expect(without.blocking.some((d) => d.code === BOOK_COVERAGE_INCOMPLETE)).toBe(false);
  });
});

describe('g5.v7 request fields', () => {
  it('parses objective units and the book map, and covers them in the digest', () => {
    const { request, aggregate } = parseKafuoGenerationRequest(body());
    expect(request.learningObjectives[0].contentUnitIds).toEqual(['11', '12', '13']);
    expect(request.bookStructure).toEqual(BOOK);

    const { request: plain } = parseKafuoGenerationRequest(
      body({
        bookStructure: undefined,
        learningObjectives: [
          { objectiveRef: '7001', snapshot: { statement: 'Law of Detachment.' } },
        ],
      }),
    );
    expect(plain.bookStructure).toBeUndefined();
    expect(canonicalRequestDigest(request)).not.toBe(canonicalRequestDigest(plain));

    const { kafuo } = buildKafuoStartRequest(request, aggregate);
    expect(kafuo.bookStructure).toEqual(BOOK);
    expect(kafuo.requirement).toContain('BOOK-STRUCTURED LESSON (g5.v7)');
  });

  it.each([
    [{ bookStructure: [] }, 'bookStructure must be an object'],
    [{ bookStructure: { ...BOOK, templateVersionId: '' } }, 'templateVersionId'],
    [{ bookStructure: { ...BOOK, units: [{ ...BOOK.units[1], partIndex: 0 }] } }, 'partIndex'],
    [
      {
        learningObjectives: [
          { objectiveRef: '7001', snapshot: { statement: 'x' }, contentUnitIds: [1] },
        ],
      },
      'contentUnitIds',
    ],
  ])('refuses a malformed v7 field', (overrides, message) => {
    expect(() => parseKafuoGenerationRequest(body(overrides))).toThrow(message);
  });
});

describe('plannerVisibleRequiredUnitIds (lesson 306, F-2 denominator)', () => {
  const book: KafuoBookStructure = {
    ...BOOK,
    units: [
      ...BOOK.units,
      { contentUnitId: '14', kind: 'RECALL', element: 'prior_knowledge', required: true },
      { contentUnitId: '15', kind: 'EXERCISES', element: 'exercise', required: true },
      { contentUnitId: '16', kind: 'KEY_CONCEPT', element: 'key_concept', required: true },
    ],
  };
  const marker = (id: string) =>
    `[[CONTENT_UNIT id=${id} order=1 role=TEXT]]\ntext\n[[/CONTENT_UNIT]]`;

  it('counts required, one-slide-each units whose marker the planner text carries', () => {
    const text = ['10', '11', '12', '13', '14', '15'].map(marker).join('\n');
    // 10 is not required; 14/15 are rule-placed; 16 was cut from the prompt.
    expect(plannerVisibleRequiredUnitIds(book, text)).toEqual(['11', '12', '13']);
  });

  it('is empty without a book or without markers (pdf fallback)', () => {
    expect(plannerVisibleRequiredUnitIds(undefined, marker('11'))).toEqual([]);
    expect(plannerVisibleRequiredUnitIds(book, 'plain pdf text')).toEqual([]);
  });
});

describe('W4: g5.v13 same-part concept consolidation and check-slide rules', () => {
  it('allows merging compatible concept units in the same book part on v13, while still flagging v12 and cross-part merges', async () => {
    const { findBookCoverageDiagnostics, IDEAS_MERGED, ideasMergedSlides } =
      await import('@/lib/server/teaching-package/book-coverage');
    const { unmergeIdeas } = await import('@/lib/server/teaching-package/book-coverage-repair');

    const baseBook = {
      templateId: 't1',
      templateVersion: 1,
      templateVersionId: 'tv-1',
      rules: [],
      teacherParity: true as const,
      bookPartPlacement: true as const,
      units: [
        {
          contentUnitId: '6810',
          kind: 'CORE_CONCEPT',
          element: 'key_concept' as const,
          required: true,
          partIndex: 0,
        },
        {
          contentUnitId: '6812',
          kind: 'CORE_CONCEPT',
          element: 'key_concept' as const,
          required: true,
          partIndex: 0,
        },
        {
          contentUnitId: '6820',
          kind: 'CORE_CONCEPT',
          element: 'key_concept' as const,
          required: true,
          partIndex: 1,
        },
      ],
    };
    const samePartSlide = {
      id: 's1',
      type: 'slide' as const,
      order: 1,
      title: 'الأوزون',
      description: 'شرح',
      keyPoints: ['نقطة 1', 'نقطة 2'],
      slideType: 'content' as const,
      contentRole: 'explanation' as const,
      sourceContentUnitIds: ['6810', '6812'],
    };
    const crossPartSlide = {
      ...samePartSlide,
      id: 's2',
      order: 2,
      sourceContentUnitIds: ['6810', '6820'],
    };

    // v12 flags same-part merge
    expect(ideasMergedSlides([samePartSlide], baseBook).length).toBe(1);
    expect(
      findBookCoverageDiagnostics([samePartSlide], baseBook).some((d) => d.code === IDEAS_MERGED),
    ).toBe(true);

    // v13 allows same-part merge, and unmergeIdeas skips it
    const v13Book = { ...baseBook, lessonBudget: true as const };
    expect(ideasMergedSlides([samePartSlide], v13Book).length).toBe(0);
    expect(
      findBookCoverageDiagnostics([samePartSlide], v13Book).some((d) => d.code === IDEAS_MERGED),
    ).toBe(false);
    expect(unmergeIdeas([samePartSlide], v13Book).removed).toBe(0);

    // v13 still rejects cross-part merge
    expect(ideasMergedSlides([crossPartSlide], v13Book).length).toBe(1);
  });

  it('prints paragraph counts as content size on v13 and omits missing_try_it when solution slide exists', async () => {
    const { findBookCoverageGaps } = await import('@/lib/server/teaching-package/book-coverage');
    const { bookPartsRequirement } =
      await import('@/lib/server/teaching-package/book-part-placement');

    const map = {
      parts: [{ partIndex: 0, flowIndex: 1, objectiveRef: 'LO-1', unitIds: ['6810'] }],
      partByUnit: new Map([['6810', 0]]),
      flowIndexByPart: new Map([[0, 1]]),
    } as unknown as Parameters<typeof bookPartsRequirement>[0];
    const flow = [
      { stage: 'lesson_opener' },
      { stage: 'outcome_visual_explanations' },
    ] as unknown as Parameters<typeof bookPartsRequirement>[1];
    const paragraphs = new Map([['6810', 7]]);

    const v12Text = bookPartsRequirement(map, flow, null, paragraphs);
    expect(v12Text).toContain('6810 (7 paragraphs)');
    expect(v12Text).not.toContain('one concept group may cover several');

    const v13Text = bookPartsRequirement(map, flow, null, paragraphs, {
      lessonBudget: true,
      reservedAttemptQuizzes: 4,
      maxScenes: 20,
    });
    expect(v13Text).toContain('6810 (7 paragraphs, one concept group may cover several)');
    expect(v13Text).toContain('at most 20 scenes total including the 4 attempt quizzes');
    expect(v13Text).toContain(
      'This lesson budget replaces any general duration or scenes-per-minute guidance.',
    );
    expect(v12Text).not.toContain('This lesson budget replaces any general duration');
    // Experiment (1 Dec 2026, audit RC1): v13 lets narrationPoints carry book-derived meaning.
    expect(v13Text).toContain("MEANING ON A CONCEPT'S FIRST SLIDE");
    expect(
      bookPartsRequirement(map, flow, null, paragraphs, {
        lessonBudget: true,
        oneSlideChecks: true,
        reservedAttemptQuizzes: 0,
        maxScenes: 30,
      }),
    ).toContain("MEANING ON A CONCEPT'S FIRST SLIDE");
    expect(v12Text).not.toContain('MEANING ON A CONCEPT');

    // No missing_try_it on v13 when check has a worked_example solution slide
    const checkBook = {
      templateId: 't1',
      templateVersion: 1,
      templateVersionId: 'tv-1',
      rules: [],
      teacherParity: true as const,
      bookPartPlacement: true as const,
      lessonBudget: true as const,
      units: [
        {
          contentUnitId: 'c1',
          kind: 'CHECK',
          element: 'try_it' as const,
          required: true,
          partIndex: 0,
        },
      ],
    };
    const solOnly = [
      {
        id: 'sol1',
        type: 'slide' as const,
        order: 1,
        title: 'حل التحقق',
        description: 'حل',
        keyPoints: ['السؤال والحل'],
        slideType: 'content' as const,
        contentRole: 'worked_example' as const,
        sourceContentUnitIds: ['c1'],
      },
    ];
    expect(findBookCoverageGaps(solOnly, checkBook).some((g) => g.kind === 'missing_try_it')).toBe(
      false,
    );

    // Experiment (1 Dec 2026): a later quiz citing the check is its attempt on v13 (gap),
    // but not on a one-slide-check (MATH) lesson, which has no attempt quiz for a check.
    const solThenQuiz = [
      ...solOnly,
      {
        id: 'q1',
        type: 'quiz' as const,
        order: 2,
        title: 'تقييم الهدف',
        description: 'كويز',
        keyPoints: ['سؤال'],
        sourceContentUnitIds: ['c1'],
      },
    ];
    expect(
      findBookCoverageGaps(solThenQuiz, checkBook).some((g) => g.kind === 'solution_before_try_it'),
    ).toBe(true);
    expect(
      findBookCoverageGaps(solThenQuiz, { ...checkBook, oneSlideChecks: true as const }).some(
        (g) => g.kind === 'solution_before_try_it',
      ),
    ).toBe(false);
  });
});

// Plan P0-T04 (mathematics teaching experience, 20 Dec 2026). The stored lesson 225 plan
// and book map: ids, kinds and roles only (`tests/fixtures/whiteboard-math-225`).
describe('lesson 225 coverage baseline', () => {
  const fixture = JSON.parse(
    readFileSync('tests/fixtures/whiteboard-math-225/coverage.json', 'utf8'),
  ) as { book: KafuoBookStructure; taughtContentUnitIds: string[]; outlines: SceneOutline[] };
  const book = teacherParityBook(
    requireTaughtUnits(fixture.book, fixture.taughtContentUnitIds),
    { key: 'g5', version: 'g5.v16' },
    null,
    null,
    'MATH',
  )!;
  const untaught = (outlines: readonly SceneOutline[]) =>
    findBookCoverageGaps(outlines, book)
      .filter((gap) => gap.kind === 'missing_teaching')
      .map((gap) => gap.unit.contentUnitId);
  const repaired = 'opposite-parts-book-missing_teaching-6719-r1';

  it('reads the stored plan as the run did', () => {
    expect(book.bookPartPlacement).toBe(true);
    expect(fixture.outlines).toHaveLength(26);
    expect(fixture.outlines.find((outline) => outline.id === 'opposite-parts')).toMatchObject({
      teachingRole: 'explanation',
      sourceContentUnitIds: ['6717', '6718', '6719', '6720'],
    });
  });

  it('reports idea 6719 as untaught while its explanation also cites the check unit 6717', () => {
    const planned = fixture.outlines.filter((outline) => outline.id !== repaired);
    expect(untaught(planned)).toContain('6719');
    // The inserted episode is what closed the gap in the stored package.
    expect(untaught(fixture.outlines)).not.toContain('6719');
  });

  it('requires the label 6729 and the side notes 6728 and 6736 today', () => {
    const required = new Set(
      book.units.filter((unit) => unit.required).map((unit) => unit.contentUnitId),
    );
    for (const id of ['6719', '6728', '6729', '6736']) expect(required.has(id), id).toBe(true);
  });

  // Review of 27 Nov 2026: unit 6758 was cited only on a check's solution slide.
  it('never counts an idea cited only on a solution slide as taught', () => {
    const solutionBook = teacherParityBook(
      {
        templateVersionId: '5',
        rules: [],
        units: [
          {
            contentUnitId: '6757',
            kind: 'WORKED_EXAMPLE',
            element: 'worked_example',
            required: true,
            partIndex: 1,
          },
          { contentUnitId: '6758', kind: null, element: null, required: true, partIndex: 1 },
          {
            contentUnitId: '6759',
            kind: 'UNDERSTANDING_CHECK',
            element: 'try_it',
            required: true,
            partIndex: 1,
            pairedExampleUnitId: '6757',
          },
        ],
      } as KafuoBookStructure,
      { key: 'g5', version: 'g5.v16' },
      null,
      null,
      'MATH',
    )!;
    const episode = (id: string, teachingRole: string, units: string[]) =>
      ({
        id,
        type: 'whiteboard-episode',
        title: id,
        order: 1,
        teachingRole,
        sourceContentUnitIds: units,
      }) as SceneOutline;
    const gaps = findBookCoverageGaps(
      [
        episode('example', 'worked_example', ['6757']),
        episode('solution', 'worked_example', ['6759', '6758']),
      ],
      solutionBook,
    );
    expect(
      gaps.filter((gap) => gap.kind === 'missing_teaching').map((gap) => gap.unit.contentUnitId),
    ).toEqual(['6758']);
  });
});
