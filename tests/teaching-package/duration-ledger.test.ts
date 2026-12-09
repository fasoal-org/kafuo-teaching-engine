import { describe, expect, it } from 'vitest';

import {
  buildDurationLedger,
  durationPolicyFor,
  DURATION_POLICY_TABLE,
  type DurationLedgerInput,
  type LedgerSceneInput,
} from '@/lib/server/teaching-package/duration-ledger';
import {
  isLessonBudgetModel,
  isMathV5Path,
  LESSON_BUDGET_TEACHING_MODEL,
  LESSON_BUDGET_V14_TEACHING_MODEL,
  LESSON_BUDGET_V15_TEACHING_MODEL,
  LESSON_BUDGET_V16_TEACHING_MODEL,
} from '@/lib/server/teaching-package/book-coverage';
import { evaluateRunnerLessonBudget } from '@/lib/server/teaching-package/generation-runner';
import { lessonBudgetLimits } from '@/lib/server/teaching-package/lesson-budget';

/**
 * GTP DG1-WP3 T1/T2 (D9/D10, DEC-01 (b), DEC-02 (a)): the duration ledger reports every
 * category separately, counts slide narration, quiz narration, question reading and authored
 * pauses, excludes post-attempt solutions, `clean` one-slide-check solutions and
 * student-controlled time, and never enforces: pinned versions keep their budget exactly.
 */

const WPM = 135;
const V14 = { key: 'g5', version: 'g5.v14' };

function words(count: number, mark = 'كلمة'): string {
  return Array.from({ length: count }, (_, i) => `${mark}${i}`).join(' ');
}

/** `minutes` of slide narration at the estimate rate (135 words a minute). */
function slide(
  id: string,
  minutes: number,
  extra: Partial<LedgerSceneInput> = {},
): LedgerSceneInput {
  return {
    id,
    outlineId: id,
    type: 'slide',
    title: id,
    contentRole: 'explanation',
    sourceContentUnitIds: [],
    actions: [{ id: `${id}-s`, type: 'speech', text: words(Math.round(minutes * WPM)) }],
    ...extra,
  };
}

function quiz(id: string, minutes: number, outlineId = id): LedgerSceneInput {
  return {
    id,
    outlineId,
    type: 'quiz',
    title: id,
    sourceContentUnitIds: [],
    actions: [{ id: `${id}-s`, type: 'speech', text: words(Math.round(minutes * WPM)) }],
  };
}

function ledger(scenes: LedgerSceneInput[], extra: Partial<DurationLedgerInput> = {}) {
  return buildDurationLedger({ scenes, teachingModel: V14, subjectCode: 'PHYSICS', ...extra });
}

describe('duration ledger — counted total against 20 minutes (non-MATH)', () => {
  it('below, at and above 20 minutes', () => {
    const below = ledger([slide('a', 10), slide('b', 9.5)]);
    expect(below.counted.estimatedMinutes).toBe(19.5);
    expect(below.counted.limits).toEqual([
      expect.objectContaining({ name: 'initiative', minutes: 20, estimateOver: false }),
    ]);
    const at = ledger([slide('a', 10), slide('b', 10)]);
    expect(at.counted.estimatedMinutes).toBe(20);
    expect(at.counted.limits[0]!.estimateOver).toBe(false);
    const above = ledger([slide('a', 10), slide('b', 10.5)]);
    expect(above.counted.estimatedMinutes).toBe(20.5);
    expect(above.counted.limits[0]!.estimateOver).toBe(true);
  });

  it('quiz narration alone crosses the limit the legacy reading never sees', () => {
    const result = ledger([slide('a', 18), quiz('q', 3)]);
    expect(result.categories.slideNarration.estimatedSeconds).toBe(18 * 60);
    expect(result.categories.quizNarration.estimatedSeconds).toBe(3 * 60);
    expect(result.categories.quizNarration.counted).toBe(true);
    expect(result.counted.estimatedMinutes).toBe(21);
    expect(result.counted.limits[0]!.estimateOver).toBe(true);
    // The pinned (legacy) reading: slide speech only, 18 min, within budget.
    expect(result.legacy.explanationEstimatedMinutes).toBe(18);
    expect(result.legacy.overBudget).toBe(false);
  });
});

describe('duration ledger — native episodes', () => {
  const provenance = {
    fingerprint: 'recorded-audio',
    providerId: 'test',
    modelId: 'test',
    voice: 'test',
    preparedDigest: 'recorded-text',
    measuredDurationMs: 42_000,
    episodeSegmentMap: { durationMs: 42_000, segments: [{}, {}] },
  };

  it('counts one episode, measures each run once and keeps learner waits outside both duration totals', () => {
    const episode = {
      id: 'episode',
      type: 'whiteboard-episode',
      content: {
        type: 'whiteboard-episode',
        program: {
          steps: [
            { ops: [{ op: 'draw' }, { op: 'widget' }], cues: [{}, {}] },
            { ops: [{ op: 'erase' }, { op: 'camera' }] },
          ],
        },
      },
      actions: [
        { type: 'speech', text: words(135), audioProvenance: provenance },
        { type: 'pause', resume: 'auto', durationMs: 3000 },
        { type: 'pause', resume: 'learner', durationMs: 180_000 },
        { type: 'speech', text: words(135), durationSeconds: 21, audioProvenance: provenance },
      ],
    };
    const result = ledger([episode], {
      teachingModel: LESSON_BUDGET_V16_TEACHING_MODEL,
      subjectCode: 'MATH',
    });
    expect(result.sceneCount).toEqual({
      total: 1,
      slides: 0,
      whiteboardEpisodes: 1,
      quizzes: 0,
      other: 0,
      max: 30,
      over: false,
    });
    expect(result.categories.whiteboardEpisodeNarration).toMatchObject({
      counted: true,
      scenes: 1,
      words: 270,
      estimatedSeconds: 120,
      measuredSeconds: 63,
      measuredItems: 2,
      totalItems: 2,
      coverage: 'full',
    });
    expect(result.categories.otherSceneNarration.scenes).toBe(0);
    expect(result.categories.authoredPauses).toMatchObject({
      counted: true,
      scenes: 1,
      estimatedSeconds: 3,
      measuredSeconds: 3,
      totalItems: 1,
    });
    expect(result.categories.studentPauses).toMatchObject({
      counted: false,
      estimatedSeconds: null,
      measuredSeconds: null,
      coverage: 'not-applicable',
    });
    expect(result.counted).toMatchObject({ estimatedMinutes: 2.05, measuredMinutes: 1.1 });
    expect(result.legacy).toMatchObject({
      explanationEstimatedMinutes: 2,
      explanationMeasuredMinutes: 1.05,
    });
  });

  it('excludes native post-attempt narration only with matching cited-unit evidence', () => {
    const episode: LedgerSceneInput = {
      ...slide('solve', 2),
      type: 'whiteboard-episode',
      teachingRole: 'worked_example',
      sourceContentUnitIds: ['exercise-1', 'concept-1'],
      sourceContentUnitRoles: ['exercise', 'concept'],
    };
    const matchingQuiz = {
      ...quiz('quiz', 1, 'solve-attempt'),
      sourceContentUnitIds: ['exercise-1'],
    };
    const result = ledger([matchingQuiz, episode]);
    expect(result.sceneCount).toMatchObject({ total: 2, whiteboardEpisodes: 1, quizzes: 1 });
    expect(result.categories.postAttemptSolutionNarration).toMatchObject({
      counted: false,
      estimatedSeconds: 120,
      scenes: 1,
    });
    expect(result.counted.estimatedMinutes).toBe(1);
    expect(result.legacy).toMatchObject({
      explanationEstimatedMinutes: 0,
      solutionEstimatedMinutes: 2,
    });
    const unrelatedQuiz = { ...matchingQuiz, sourceContentUnitIds: ['concept-1'] };
    const isolated = ledger([unrelatedQuiz, episode]);
    expect(isolated.categories.postAttemptSolutionNarration.estimatedSeconds).toBe(0);
    expect(isolated.categories.whiteboardEpisodeNarration?.estimatedSeconds).toBe(120);
    expect(isolated.legacy.explanationEstimatedMinutes).toBe(2);
  });
});

describe('duration ledger — exclusions', () => {
  const ITEM = '1) اكتب معادلة المستقيم الذي ميله 2 ومقطعه 3.';
  const check = (
    solutionMinutes: number,
    cue = 'وقف الفيديو الحين وجرّب تحل بنفسك.',
  ): LedgerSceneInput => ({
    id: 'check',
    outlineId: 'check',
    type: 'slide',
    title: 'تحقق',
    contentRole: 'worked_example',
    sourceContentUnitIds: ['u-check'],
    sourceContentUnitRoles: ['try_it'],
    content: {
      type: 'slide',
      contentRole: 'worked_example',
      canvas: { elements: [{ id: 'el-item', type: 'text', content: `<p>${ITEM}</p>` }] },
    },
    actions: [
      { id: 'sp', type: 'spotlight', elementId: 'el-item' },
      { id: 'read', type: 'speech', text: `السؤال: ${words(Math.round(1 * WPM) - 1, 'بند')}` },
      { id: 'cue', type: 'speech', text: cue },
      { id: 'solve', type: 'speech', text: words(Math.round(solutionMinutes * WPM), 'حل') },
    ],
  });
  const context = {
    units: [{ contentUnitId: 'u-check', element: 'try_it', text: ITEM }],
  };

  it('a clean one-slide check solution is excluded; its item reading and cue are counted', () => {
    const result = buildDurationLedger({
      scenes: [slide('a', 15), check(6)],
      teachingModel: V14,
      subjectCode: 'MATH',
      boundaryContext: context,
    });
    expect(result.categories.oneSlideCheckSolution).toMatchObject({ counted: false, scenes: 1 });
    expect(result.categories.oneSlideCheckSolution.estimatedSeconds).toBe(6 * 60);
    // 15 min + the 1-minute item reading + the 6-word cue (2,166 words / 135).
    expect(result.counted.estimatedMinutes).toBe(16.04);
    // Both readings for MATH v13/v14: the legacy one counts the check's solution.
    expect(result.legacy.explanationEstimatedMinutes).toBe(22.04);
    expect(result.counted.limits.map((limit) => [limit.name, limit.minutes])).toEqual([
      ['experiment', 30],
      ['initiative', 20],
    ]);
    expect(result.counted.limits[1]!.estimateOver).toBe(false);
  });

  it('splits a native check only at an evidenced clean speech boundary', () => {
    const episode: LedgerSceneInput = {
      ...check(6),
      type: 'whiteboard-episode',
      teachingRole: 'worked_example',
      content: { type: 'whiteboard-episode' },
      actions: check(6).actions?.filter((action) => action.type === 'speech'),
    };
    const qualified = ledger([episode], { boundaryContext: context });
    expect(qualified.oneSlideChecks).toEqual({ clean: 1 });
    expect(qualified.categories.oneSlideCheckSolution.estimatedSeconds).toBe(360);
    expect(qualified.categories.whiteboardEpisodeNarration).toMatchObject({ scenes: 1 });
    expect(qualified.counted.estimatedMinutes).toBe(1.04);
    expect(qualified.legacy.explanationEstimatedMinutes).toBe(7.04);
    const withoutBookEvidence = ledger([episode]);
    expect(withoutBookEvidence.oneSlideChecks).toEqual({});
    expect(withoutBookEvidence.counted.estimatedMinutes).toBe(7.04);
  });

  it('a check that is not clean is counted whole (unconfident boundary, nothing excluded)', () => {
    const result = buildDurationLedger({
      scenes: [slide('a', 15), check(6, 'نكمل.')],
      teachingModel: V14,
      subjectCode: 'MATH',
      boundaryContext: context,
    });
    expect(result.categories.oneSlideCheckSolution.estimatedSeconds).toBe(0);
    expect(result.counted.estimatedMinutes).toBe(22.01);
    expect(result.oneSlideChecks).toEqual({ missing: 1 });
  });

  it('post-attempt solution narration is excluded; student-controlled time is never estimated', () => {
    const solution: LedgerSceneInput = {
      ...slide('sol', 5),
      contentRole: 'worked_example',
      sourceContentUnitIds: ['u-ex'],
      sourceContentUnitRoles: ['exercise'],
    };
    const result = ledger([slide('a', 10), quiz('att', 0.5, 'sol-attempt'), solution]);
    expect(result.categories.postAttemptSolutionNarration).toMatchObject({
      counted: false,
      scenes: 1,
      estimatedSeconds: 5 * 60,
    });
    expect(result.counted.estimatedMinutes).toBe(10.5);
    for (const key of [
      'studentPauses',
      'timers',
      'responseTime',
      'extensions',
      'replayInterruption',
    ] as const) {
      expect(result.categories[key]).toMatchObject({
        counted: false,
        estimatedSeconds: null,
        measuredSeconds: null,
        coverage: 'not-applicable',
      });
    }
    // Reported, never guessed: no read-aloud path and no pause action exist on staging.
    expect(result.categories.questionReading).toMatchObject({ counted: true, estimatedSeconds: 0 });
    expect(result.categories.authoredPauses).toMatchObject({ counted: true, estimatedSeconds: 0 });
  });
});

describe('duration ledger — estimate vs measured', () => {
  it('reports both, on opposite sides of the limit; the basis stays the estimate (D10)', () => {
    const result = ledger([
      slide('a', 10, { audioDurationSeconds: 11 * 60 }),
      slide('b', 9, { audioDurationSeconds: 10 * 60 }),
    ]);
    expect(result.basis).toBe('estimate');
    expect(result.counted.estimatedMinutes).toBe(19);
    expect(result.counted.measuredMinutes).toBe(21);
    expect(result.counted.coverage).toBe('full');
    expect(result.counted.limits[0]).toMatchObject({ estimateOver: false, measuredOver: true });
  });

  it('partial coverage: measured is never filled from the estimate', () => {
    const result = ledger([
      slide('a', 10, { audioDurationSeconds: 11 * 60 }),
      slide('b', 9),
      quiz('q', 1),
    ]);
    expect(result.categories.slideNarration).toMatchObject({
      measuredItems: 1,
      totalItems: 2,
      coverage: 'partial',
      measuredSeconds: null,
      measuredKnownSeconds: 11 * 60,
    });
    expect(result.counted.coverage).toBe('partial');
    expect(result.counted.measuredMinutes).toBeNull();
    expect(result.counted.limits[0]!.measuredOver).toBeNull();
  });

  it('scene count is reported apart from minutes (condition 5)', () => {
    const scenes = Array.from({ length: 21 }, (_, i) => slide(`s${i}`, 0.1));
    const result = ledger(scenes);
    expect(result.sceneCount).toMatchObject({
      total: 21,
      slides: 21,
      quizzes: 0,
      max: 20,
      over: true,
    });
    expect(result.counted.limits[0]!.estimateOver).toBe(false);
  });
});

describe('duration policy table (D9, DEC-01 (b): reporting only)', () => {
  it('has one row per version class, and no row enforces the ledger', () => {
    expect(DURATION_POLICY_TABLE.map((row) => row.id)).toEqual([
      'g5.v13-v14-non-math',
      'g5.v13-v14-math',
      'g5.v15-math',
      'g5.v15-non-math',
      'development-math',
      'development-non-math',
      'g5.v12-and-older',
    ]);
    for (const row of DURATION_POLICY_TABLE) expect(row.ledgerEnforces).toBe(false);
  });

  it('selects the row by Teaching Model and subject', () => {
    expect(durationPolicyFor(V14, 'PHYSICS').id).toBe('g5.v13-v14-non-math');
    expect(durationPolicyFor({ key: 'g5', version: 'g5.v13' }, 'math').id).toBe('g5.v13-v14-math');
    expect(durationPolicyFor({ key: 'g5', version: 'g5.v15' }, 'MATH').id).toBe('g5.v15-math');
    expect(durationPolicyFor({ key: 'g5', version: 'g5.v15' }, 'CHEMISTRY').id).toBe(
      'g5.v15-non-math',
    );
    expect(durationPolicyFor({ key: 'g5', version: 'g5.v16' }, 'MATH').id).toBe('development-math');
    expect(durationPolicyFor({ key: 'g5', version: 'g5.v16' }, 'BIOLOGY').id).toBe(
      'development-non-math',
    );
    expect(durationPolicyFor({ key: 'g5', version: 'g5.v12' }, 'MATH').id).toBe('g5.v12-and-older');
    expect(durationPolicyFor(null, null).id).toBe('g5.v12-and-older');
  });

  // GT-14: the registered lesson-budget family (`isLessonBudgetModel`) is g5.v13-g5.v16; the
  // g5.v13/g5.v14 row is exactly the two registered constants of that family, and every
  // other family member has its own row (g5.v15 reference-only, g5.v16 development).
  const MODELS = [
    LESSON_BUDGET_TEACHING_MODEL,
    LESSON_BUDGET_V14_TEACHING_MODEL,
    LESSON_BUDGET_V15_TEACHING_MODEL,
    LESSON_BUDGET_V16_TEACHING_MODEL,
    { key: 'g5', version: 'g5.v12' },
    { key: 'g5', version: 'g5.v1' },
    { key: 'other', version: 'g5.v13' },
    { key: 'other', version: 'g5.v15' },
    { key: 'other', version: 'g5.v16' },
    { key: 'g5', version: null },
    null,
  ];
  const V13_V14 = new Set<string>([
    LESSON_BUDGET_TEACHING_MODEL.version,
    LESSON_BUDGET_V14_TEACHING_MODEL.version,
  ]);
  const FAMILY_ROW_OF: Record<string, readonly string[]> = {
    [LESSON_BUDGET_TEACHING_MODEL.version]: ['g5.v13-v14-math', 'g5.v13-v14-non-math'],
    [LESSON_BUDGET_V14_TEACHING_MODEL.version]: ['g5.v13-v14-math', 'g5.v13-v14-non-math'],
    [LESSON_BUDGET_V15_TEACHING_MODEL.version]: ['g5.v15-math', 'g5.v15-non-math'],
    [LESSON_BUDGET_V16_TEACHING_MODEL.version]: ['development-math', 'development-non-math'],
  };

  it('selects the g5.v13/g5.v14 rows exactly for the registered g5.v13 and g5.v14 identities', () => {
    for (const subject of ['PHYSICS', 'MATH']) {
      for (const model of MODELS) {
        const id = durationPolicyFor(model, subject).id;
        const registered =
          isLessonBudgetModel(model) && V13_V14.has((model as { version: string }).version);
        expect(id === 'g5.v13-v14-non-math' || id === 'g5.v13-v14-math').toBe(registered);
      }
    }
  });

  it('maps every member of the registered lesson-budget family to its own row, never to the older one', () => {
    for (const subject of ['PHYSICS', 'MATH']) {
      for (const model of MODELS) {
        const id = durationPolicyFor(model, subject).id;
        if (isLessonBudgetModel(model)) {
          expect(FAMILY_ROW_OF[(model as { version: string }).version]).toContain(id);
        } else {
          // Outside the family (an older version, another key): the older row only.
          expect(id).toBe('g5.v12-and-older');
        }
      }
    }
  });

  it('keeps g5.v15 MATH reference-only; g5.v16 rows state what it inherits, the ledger never enforces and the final policy stays the owner’s (d-21 open)', () => {
    const v15Math = durationPolicyFor(LESSON_BUDGET_V15_TEACHING_MODEL, 'MATH');
    expect(v15Math.enforcement).toBe('existing-unchanged');
    expect(v15Math.ledgerEnforces).toBe(false);
    // Challenge 2 (correction of the old pin `enforcement: 'none'`, `maxScenes: null`): the
    // rows are bound to the switches generation actually reads for g5.v16.
    const math = durationPolicyFor(LESSON_BUDGET_V16_TEACHING_MODEL, 'MATH');
    const other = durationPolicyFor(LESSON_BUDGET_V16_TEACHING_MODEL, 'PHYSICS');
    expect(isLessonBudgetModel(LESSON_BUDGET_V16_TEACHING_MODEL)).toBe(true);
    expect(isMathV5Path(LESSON_BUDGET_V16_TEACHING_MODEL, 'MATH')).toBe(true);
    expect(isMathV5Path(LESSON_BUDGET_V16_TEACHING_MODEL, 'PHYSICS')).toBe(false);
    for (const [row, subject] of [
      [math, 'MATH'],
      [other, 'PHYSICS'],
    ] as const) {
      expect(row.enforcement).toBe('existing-unchanged');
      expect(row.ledgerEnforces).toBe(false);
      expect(row.maxScenes).toBe(lessonBudgetLimits(subject).maxScenes);
      expect(row.confirmedPolicy).toContain('d-21');
      expect(row.decisionBeforeEnforcement).toContain('d-21');
    }
    // MATH: reference-only (no trim, no insertion refusal); non-MATH: the trim enforces.
    expect(math.existingBehavior).toMatch(/reference-only/);
    expect(math.existingBehavior).toMatch(/no narration trim/);
    expect(math.limits.map((limit) => limit.minutes)).toEqual([
      lessonBudgetLimits('MATH').maxExplanationMinutes,
      20,
    ]);
    expect(other.existingBehavior).toMatch(/narration trim .* enforce/);
    expect(other.limits.map((limit) => limit.minutes)).toEqual([
      lessonBudgetLimits('PHYSICS').maxExplanationMinutes,
    ]);
  });
});

describe('pinned enforcement is unchanged (DEC-01 (b), D10)', () => {
  it('evaluateRunnerLessonBudget returns the same result with the ledger built beside it, and the ledger never mutates its input', () => {
    const meterInput = [
      {
        id: 'sc1',
        outlineId: 'o1',
        order: 1,
        type: 'slide' as const,
        title: 'الشرح',
        contentRole: 'explanation',
        sourceContentUnitIds: ['u1'],
        sourceContentUnitRoles: ['concept'],
        audioDurationSeconds: 25 * 60,
        actions: [{ type: 'speech', text: words(4212) }],
      },
      {
        id: 'sc2',
        outlineId: 'o2',
        order: 2,
        type: 'quiz' as const,
        title: 'تقويم',
        sourceContentUnitIds: ['u1'],
        actions: [{ type: 'speech', text: words(400) }],
      },
    ];
    const outlines = [
      { id: 'o1', type: 'slide', title: 'الشرح' },
      { id: 'o2', type: 'quiz', title: 'تقويم' },
    ] as never;
    const caps = lessonBudgetLimits('MATH');
    const frozen = JSON.stringify(meterInput);
    const before = evaluateRunnerLessonBudget(meterInput, outlines, caps);
    buildDurationLedger({ scenes: meterInput, teachingModel: V14, subjectCode: 'MATH' });
    expect(JSON.stringify(meterInput)).toBe(frozen);
    const after = evaluateRunnerLessonBudget(meterInput, outlines, caps);
    expect(after).toEqual(before);
    // The 2 Dec estimate-based diagnostic: 31.2 estimated min > 30 → over budget.
    expect(before.budgetDiagnostic?.message).toContain('(estimated)');
  });
});
