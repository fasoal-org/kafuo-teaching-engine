import type { OutlineDiagnostic } from '@openmaic/generation';
import { describe, expect, it, vi } from 'vitest';

import { insertAttemptQuizzes } from '@/lib/server/teaching-package/attempt-quizzes';
import {
  findBookCoverageDiagnostics,
  findBookCoverageGaps,
} from '@/lib/server/teaching-package/book-coverage';
import {
  repairBookCoverageGaps,
  type BookCoverageRepairContext,
} from '@/lib/server/teaching-package/book-coverage-repair';
import {
  applyCorrectionOperations,
  diagnoseCandidateOutlines,
  type CorrectionEditContext,
} from '@/lib/server/teaching-package/outline-correction';
import { findUncoveredContentUnits } from '@/lib/server/teaching-package/outline-grounding';
import { revertPlanFix } from '@/lib/server/teaching-package/plan-fix-records';
import { reviewPlan } from '@/lib/server/teaching-package/plan-review';
import type { SceneOutline } from '@/lib/types/generation';
import type {
  GenerationCheckpointSourceRefs,
  KafuoBookStructure,
  TeachingFlowEntry,
} from '@/lib/types/teaching-package';

const BOOK: KafuoBookStructure = {
  templateVersionId: '1',
  rules: [],
  units: [
    {
      contentUnitId: 'example',
      kind: 'WORKED_EXAMPLE',
      element: 'worked_example',
      required: true,
      partIndex: 1,
    },
    {
      contentUnitId: 'check',
      kind: 'UNDERSTANDING_CHECK',
      element: 'try_it',
      required: true,
      partIndex: 1,
      pairedExampleUnitId: 'example',
    },
    {
      contentUnitId: 'exercise',
      kind: 'GUIDED_PRACTICE',
      element: 'exercise',
      required: false,
      partIndex: 2,
    },
  ],
};

const FLOW: TeachingFlowEntry[] = [
  {
    stage: 'book',
    instructions: 'Teach the example before the book check.',
    scenePolicy: {
      sceneTypes: ['slide'],
      contentRoles: ['explanation', 'check_understanding', 'worked_example'],
      cardinality: 'one_or_more',
    },
  },
];
const stage = { key: 'book', flowIndex: 0 };
const SOURCE_REFS = {
  contentUnitIds: ['example', 'check', 'exercise'],
  sourceImages: [
    { id: 'approved-check', sourceContentUnitIds: ['check'] },
    { id: 'approved-example', sourceContentUnitIds: ['example'] },
  ],
} as GenerationCheckpointSourceRefs;

function plan(whiteboard: boolean): SceneOutline[] {
  return [
    { id: 'example', role: 'worked_example', unit: 'example' },
    { id: 'try', role: 'check_understanding', unit: 'check' },
    { id: 'solution', role: 'worked_example', unit: 'check' },
    { id: 'exercise', role: 'worked_example', unit: 'exercise' },
  ].map(
    ({ id, role, unit }, index) =>
      ({
        id,
        title: id,
        description: 'Teach the book material in this scene.',
        keyPoints: ['١أ', '١ب'],
        order: index + 1,
        sourceContentUnitIds: [unit],
        teachingStage: stage,
        ...(whiteboard
          ? {
              type: 'whiteboard-episode',
              teachingRole: role,
              narrationBeats: ['Explain the book’s example or state the check.'],
              boardNeeds: ['Write the givens in approved notation.'],
              cameraNeeds: [],
              predecessorEpisodeIds: [],
            }
          : { type: 'slide', slideType: 'content', contentRole: role }),
      }) as SceneOutline,
  );
}

const diagnose = (outlines: SceneOutline[]) => ({
  outlines,
  blocking: findBookCoverageDiagnostics(outlines, BOOK),
});

function correctionContext(): CorrectionEditContext {
  return {
    phase: 'outline',
    pendingOutlineIds: null,
    flow: FLOW,
    sourceRefs: SOURCE_REFS,
    bookStructure: BOOK,
  };
}

describe('native episode book rules', () => {
  it('finds the same book gaps and places the same quizzes in native and mixed plans', () => {
    const slide = plan(false);
    const native = plan(true);
    const mixed = [native[0]!, slide[1]!, native[2]!, slide[3]!];
    for (const candidate of [native, mixed]) {
      expect(findBookCoverageGaps(candidate, BOOK)).toEqual(findBookCoverageGaps(slide, BOOK));
      expect(
        findBookCoverageGaps(
          candidate.filter((outline) => outline.id !== 'solution'),
          BOOK,
        ),
      ).toEqual(
        findBookCoverageGaps(
          slide.filter((outline) => outline.id !== 'solution'),
          BOOK,
        ),
      );
      expect(findUncoveredContentUnits(candidate, ['example', 'missing'])).toEqual(['missing']);
      const options = {
        facts: {
          check: { itemLabels: ['1A', '1B'], hiddenSteps: [] },
          exercise: { itemLabels: [], hiddenSteps: [], questionNumbers: [1, 2] },
        },
      };
      const result = insertAttemptQuizzes(candidate, BOOK, options);
      const expected = insertAttemptQuizzes(slide, BOOK, options);
      expect(result.map((outline) => outline.id)).toEqual(expected.map((outline) => outline.id));
      expect(result.filter((outline) => outline.type === 'quiz')).toEqual(
        expected.filter((outline) => outline.type === 'quiz'),
      );
      expect(insertAttemptQuizzes(result, BOOK, options)).toBe(result);
    }
  });

  it('plans the same missing solution as a native episode and attaches only its approved figure', async () => {
    const candidate = plan(true).filter((outline) => outline.id !== 'solution');
    const primary = { skillId: 'mathematics-academic-teaching', version: 'v6' };
    const repairContext: BookCoverageRepairContext = {
      teachingMode: 'whiteboard',
      book: BOOK,
      flow: FLOW.map((entry) => ({
        ...entry,
        skillPolicy: {
          preferred: [primary],
          allowed: [primary],
          required: [],
          combinationRestrictions: [],
        },
      })),
      units: [
        {
          id: 'example',
          order: 1,
          role: 'WORKED_EXAMPLE',
          title: 'Example',
          text: 'Book example.',
        },
        {
          id: 'check',
          order: 2,
          role: 'UNDERSTANDING_CHECK',
          title: 'Check',
          text: 'The book asks two questions.',
        },
      ],
      skillOptions: () => [{ ...primary, standing: 'preferred' }],
      language: 'ar-SA',
      languageDirective: 'Teach in Arabic.',
      visuals: [
        {
          id: 'approved-check',
          src: 'check-pixels',
          sourceContentUnitIds: ['check'],
          description: 'The textbook check figure.',
        },
        { id: 'approved-example', src: '', sourceContentUnitIds: ['example'] },
      ],
      diagnose,
    };
    const fakeModel = vi.fn(async (_system: string, _user: string) =>
      JSON.stringify({
        outlines: [{ ...plan(true)[2]!, id: 'draft-solution', teachingSkills: undefined }],
      }),
    );
    const repaired = await repairBookCoverageGaps(
      candidate,
      diagnose(candidate).blocking,
      fakeModel,
      repairContext,
    );
    expect(fakeModel).toHaveBeenCalledTimes(1);
    expect(fakeModel.mock.calls[0]?.[0]).toContain('# Whiteboard Lesson Planner');
    expect(fakeModel.mock.calls[0]?.[1]).toContain('approved-check');
    expect(fakeModel.mock.calls[0]?.[1]).not.toContain('approved-example');
    expect(repaired.blocking).toEqual([]);
    expect(repaired.outlines.map((outline) => outline.id)).toEqual([
      'example',
      'try',
      'try-book-missing_solution-check-r1',
      'exercise',
    ]);
    expect(repaired.outlines[2]).toMatchObject({
      teachingSkills: { classification: 'instructional', primary },
      type: 'whiteboard-episode',
      teachingRole: 'worked_example',
      predecessorEpisodeIds: [],
      sourceContentUnitIds: ['check'],
      sourceFigureIds: ['approved-check'],
    });
    expect(repaired.outlines[2]).not.toHaveProperty('visualPlan');
    expect(repaired.outlines[2]).not.toHaveProperty('suggestedImageIds');

    fakeModel.mockClear();
    const malformed = vi.fn(async () =>
      JSON.stringify({
        outlines: [{ ...plan(true)[2]!, narrationBeats: undefined }],
      }),
    );
    const refused = await repairBookCoverageGaps(
      candidate,
      diagnose(candidate).blocking,
      malformed,
      repairContext,
    );
    expect(malformed).toHaveBeenCalledTimes(2);
    expect(refused.outlines).toEqual(candidate);
    expect(refused.inserted).toBe(0);

    const noMode = await repairBookCoverageGaps(
      candidate,
      diagnose(candidate).blocking,
      fakeModel,
      {
        ...repairContext,
        teachingMode: undefined,
      },
    );
    expect(fakeModel).not.toHaveBeenCalled();
    expect(noMode.outlines).toEqual(candidate);

    const policyConflict = await repairBookCoverageGaps(
      candidate,
      diagnose(candidate).blocking,
      fakeModel,
      {
        ...repairContext,
        flow: [
          {
            ...FLOW[0]!,
            scenePolicy: {
              sceneTypes: ['slide'],
              contentRoles: ['check_understanding'],
              cardinality: 'one_or_more',
            },
          },
        ],
      },
    );
    expect(policyConflict.outlines).toEqual(candidate);
    expect(fakeModel).not.toHaveBeenCalled();
  });

  it('keeps board instructions consistent when a cross-unit figure is removed', () => {
    const original = {
      ...plan(true)[0]!,
      sourceFigureIds: ['src-1'],
      boardNeeds: ['اعرض نموذج المثلثين من src-1، وأثبت التعريف.'],
    };
    for (const value of [[], null]) {
      const [changed] = applyCorrectionOperations(
        [original],
        [{ op: 'set', outlineId: 'example', field: 'suggestedImageIds', value }],
        correctionContext(),
      );
      expect(changed?.sourceFigureIds ?? []).toEqual([]);
      expect(changed?.boardNeeds?.[0]).not.toContain('src-1');
      expect(changed?.boardNeeds?.[0]).toContain('وأثبت التعريف');
    }
    expect(original.boardNeeds[0]).toContain('src-1');
  });

  it('keeps correction aliases native and refuses incompatible figure, slide insertion and predecessor edits', () => {
    const [example, check] = plan(true);
    const outlines = [example!, { ...check!, predecessorEpisodeIds: ['example'] }];
    const changed = applyCorrectionOperations(
      outlines,
      [{ op: 'set', outlineId: 'try', field: 'suggestedImageIds', value: ['approved-check'] }],
      correctionContext(),
    );
    expect(changed[1]).toMatchObject({
      type: 'whiteboard-episode',
      sourceFigureIds: ['approved-check'],
    });
    expect(changed[1]).not.toHaveProperty('suggestedImageIds');
    expect(() =>
      applyCorrectionOperations(
        outlines,
        [{ op: 'set', outlineId: 'try', field: 'suggestedImageIds', value: ['approved-example'] }],
        correctionContext(),
      ),
    ).toThrow(expect.objectContaining({ code: 'INVALID_REQUEST' }));
    expect(() =>
      applyCorrectionOperations(
        outlines,
        [{ op: 'insert_book_slide', outlineId: 'try', unitId: 'check' }],
        correctionContext(),
      ),
    ).toThrow(
      expect.objectContaining({
        code: 'INVALID_REQUEST',
        message: expect.stringContaining('requires a slide anchor'),
      }),
    );
    expect(() =>
      applyCorrectionOperations(
        outlines,
        [{ op: 'move', outlineId: 'try', toIndex: 0 }],
        correctionContext(),
      ),
    ).toThrow(/forward_predecessor/);
    expect(
      diagnoseCandidateOutlines([outlines[1]!, outlines[0]!], {
        phase: 'outline',
        flow: FLOW,
        contentUnitIds: SOURCE_REFS.contentUnitIds,
        sourceImages: [],
        governed: false,
      }).blocking,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'WHITEBOARD_EPISODE_DEPENDENCY_INVALID',
          outlineId: 'try',
        }),
      ]),
    );
  });

  it('reviews native role fixes and records the actual native field for undo', async () => {
    const outlines = plan(true).map((outline) =>
      outline.id === 'example' ? { ...outline, teachingRole: 'summary' as const } : outline,
    );
    const pending: OutlineDiagnostic = {
      code: 'TEACHING_ROLE_NOT_ALLOWED',
      disposition: 'admin_correctable',
      outlineId: 'example',
      field: 'teachingRole',
      message: 'the example position needs worked_example',
    };
    const called = vi.fn(async (_system: string, _user: string) =>
      JSON.stringify({
        ops: [
          {
            op: 'set',
            outlineId: 'example',
            field: 'contentRole',
            value: 'worked_example',
            reason: 'تصحيح دور المثال',
          },
        ],
      }),
    );
    const outcome = await reviewPlan(outlines, [pending], called, {
      phase: 'outline',
      flow: FLOW,
      units: [],
      requiredUnitIds: [],
      bookSummary: null,
      language: 'ar-SA',
      languageDirective: '',
      diagnose: (candidate) => ({
        outlines: candidate,
        blocking: candidate[0]?.teachingRole === 'worked_example' ? [] : [pending],
      }),
      editContext: correctionContext(),
    });
    expect(called).toHaveBeenCalledTimes(1);
    expect(called.mock.calls[0]?.[1]).toContain('"teachingRole":"summary"');
    expect(called.mock.calls[0]?.[1]).toContain('"predecessorEpisodeIds":[]');
    expect(outcome.blocking).toEqual([]);
    expect(outcome.fixes).toEqual([
      expect.objectContaining({ field: 'teachingRole', from: 'summary', to: 'worked_example' }),
    ]);
    expect(outcome.outlines[0]).toMatchObject({
      type: 'whiteboard-episode',
      teachingRole: 'worked_example',
    });
    expect(outcome.outlines[0]).not.toHaveProperty('contentRole');
    expect(revertPlanFix(outcome.outlines, outcome.fixes[0]!)?.[0]).toMatchObject({
      teachingRole: 'summary',
      type: 'whiteboard-episode',
    });
  });
});

it('plans a native return to the introductory fact without a model call and keeps real questions gated', async () => {
  const anchor = { ...plan(true)[0]!, teachingRole: 'explanation' as const };
  const book = {
    ...BOOK,
    developmentModel: true as const,
    units: [
      { ...BOOK.units[0]!, element: 'key_concept', kind: 'KEY_CONCEPT' },
      {
        contentUnitId: 'hook',
        kind: 'LESSON_OPENER',
        element: 'supporting',
        required: true,
        partIndex: 1,
        attachesToUnitId: 'example',
      },
    ],
  };
  const diagnoseHook = (outlines: SceneOutline[]) => ({
    outlines,
    blocking: findBookCoverageDiagnostics(outlines, book),
  });
  const fact = 'يلزم أن تتطابق أبعاد الغطاء مع أبعاد الفتحة حتى يستقر الغطاء في مكانه بدقة.';
  const source = {
    id: 'hook',
    order: 2,
    role: 'CONCEPT_EXPLANATION',
    subtype: 'LESSON_OPENER',
    title: 'لماذا؟',
    text: 'لماذا؟\n\n' + fact,
  };
  const ctx: BookCoverageRepairContext = {
    teachingMode: 'whiteboard',
    book,
    flow: FLOW,
    units: [source],
    language: 'ar-SA',
    languageDirective: '',
    visuals: [],
    skillOptions: null,
    diagnose: diagnoseHook,
  };
  const model = vi.fn(async () => '{"outlines":[]}');
  const run = () => repairBookCoverageGaps([anchor], diagnoseHook([anchor]).blocking, model, ctx);
  const fixed = await run();
  expect(model).not.toHaveBeenCalled();
  expect(fixed.blocking).toEqual([]);
  expect(fixed.outlines[1]).toMatchObject({
    type: 'whiteboard-episode',
    teachingRole: 'explanation',
    sourceContentUnitIds: ['hook'],
    narrationBeats: [fact],
    predecessorEpisodeIds: [],
  });
  expect(fixed.outlines[1]?.boardNeeds?.length).toBeGreaterThan(0);
  source.text = 'لماذا؟\n\nما العلاقة بين أبعاد الغطاء وأبعاد الفتحة، وهل يكفي تشابه الشكل؟';
  const pending = await run();
  expect(model).toHaveBeenCalled();
  expect(pending.inserted).toBe(0);
  expect(pending.blocking).not.toHaveLength(0);
});
