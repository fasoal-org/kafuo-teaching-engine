import { describe, expect, it } from 'vitest';
import type { SceneOutline } from '@openmaic/generation';
import {
  canInsertSceneWithinBudget,
  evaluateLessonNarrationBudget,
  evaluatePlanBudget,
  LESSON_BUDGET_MAX_SCENES,
  LESSON_OVER_BUDGET,
  lessonBudgetLimits,
  lessonBudgetLimitsForBook,
  reservedAttemptQuizCount,
  runLessonBudgetNarrationTrimPass,
  slidesOverWordCapForTrim,
  trimPreservesPlannedFacts,
} from '@/lib/server/teaching-package/lesson-budget';
import { extractBookFacts } from '@/lib/server/teaching-package/book-fact-coverage';
import { repairFactGaps } from '@/lib/server/teaching-package/book-fact-repair';
import type { CoverageBookStructure } from '@/lib/server/teaching-package/book-coverage';
import { lessonBudgetWarningSource } from '@/lib/server/teaching-package/gate-warning-sources';
import {
  diagnoseCandidateOutlines,
  diagnosisContextFromCheckpoint,
  diagnosticKey,
  ignoredIssueKeys,
  isIgnorableIssueOnPlan,
  withoutIgnoredIssues,
} from '@/lib/server/teaching-package/outline-correction';
import { ATTEMPT_OUTLINE_SUFFIX } from '@/lib/server/teaching-package/attempt-quizzes';
import type { TeachingFlowEntry } from '@/lib/types/teaching-package';

function makeSlide(id: string, order: number, unitIds: string[] = ['u1']): SceneOutline {
  return {
    id,
    type: 'slide',
    order,
    title: `Slide ${order}`,
    description: 'desc',
    keyPoints: ['point'],
    slideType: 'content',
    contentRole: 'explanation',
    sourceContentUnitIds: unitIds,
  };
}

describe('W5: g5.v13 lesson budget gates', () => {
  it('computes reserved attempt quiz count from try_it checks and exercise slides', () => {
    const book = {
      templateId: 't1',
      templateVersion: 1,
      rules: [],
      teacherParity: true as const,
      units: [
        { contentUnitId: 'u1', kind: 'CORE', element: 'key_concept', required: true, partIndex: 0 },
        { contentUnitId: 'c1', kind: 'CHECK', element: 'try_it', required: true, partIndex: 0 },
        { contentUnitId: 'c2', kind: 'CHECK', element: 'try_it', required: true, partIndex: 1 },
      ],
    } as unknown as CoverageBookStructure;
    expect(reservedAttemptQuizCount(book)).toBe(2);
  });

  it('flags LESSON_OVER_BUDGET when planned scenes exceed 20 without removing anything', () => {
    const ok20 = Array.from({ length: 20 }, (_, i) => makeSlide(`s${i + 1}`, i + 1));
    expect(evaluatePlanBudget(ok20).overBudget).toBe(false);
    expect(evaluatePlanBudget(ok20).diagnostic).toBeNull();

    const over22 = Array.from({ length: 22 }, (_, i) => makeSlide(`s${i + 1}`, i + 1));
    const res = evaluatePlanBudget(over22);
    expect(res.overBudget).toBe(true);
    expect(res.sceneCount).toBe(22);
    expect(res.diagnostic?.code).toBe(LESSON_OVER_BUDGET);
    expect(res.diagnostic?.disposition).toBe('admin_correctable');
  });

  it('excludes solution slides from 20-min duration budget and finds >220-word slides for trim', () => {
    const words250 = Array.from({ length: 250 }, (_, i) => `كلمة${i}`).join(' ');
    // 2,600 + 250 = 2,850 explanation words: over 20 min at 135 words a minute (owner, 2 Dec 2026).
    const words2300 = Array.from({ length: 2600 }, (_, i) => `شرح${i}`).join(' ');
    const words500 = Array.from({ length: 500 }, (_, i) => `حل${i}`).join(' ');

    const scenes = [
      {
        id: 's1',
        order: 1,
        type: 'slide',
        contentRole: 'explanation',
        actions: [{ type: 'speech', text: words2300 }],
      },
      {
        id: 's2',
        order: 2,
        type: 'slide',
        contentRole: 'explanation',
        actions: [{ type: 'speech', text: words250 }],
      },
      {
        id: 'q1',
        outlineId: 's3-attempt',
        order: 3,
        type: 'quiz',
        sourceContentUnitIds: ['c1'],
        actions: [{ type: 'speech', text: 'جرّب بنفسك' }],
      },
      {
        id: 's3',
        order: 4,
        type: 'slide',
        contentRole: 'worked_example',
        sourceContentUnitIds: ['c1'],
        sourceContentUnitRoles: ['UNDERSTANDING_CHECK'],
        actions: [{ type: 'speech', text: words500 }],
      },
    ];

    const { metrics, diagnostic } = evaluateLessonNarrationBudget(scenes);
    expect(metrics.sceneCount).toBe(4);
    expect(metrics.explanationWords).toBe(2850);
    expect(metrics.solutionWords).toBe(500);
    expect(metrics.overBudget).toBe(true);
    expect(diagnostic?.code).toBe(LESSON_OVER_BUDGET);

    // Trim candidates include s1 and s2 (>220 words), NOT solution slide s3
    const toTrim = slidesOverWordCapForTrim(scenes);
    expect(toTrim.map((c) => c.id)).toEqual(['s1', 's2']);
  });

  it('rejects a narration trim that drops a planned fact', () => {
    const unitText = 'تُقدّر كمية غاز الأوزون الطبيعية بنحو 300 دوبسون (DU) في الغلاف الجوي.';
    const facts = extractBookFacts(unitText);
    const factUnits = [
      {
        unit: {
          contentUnitId: 'u1',
          kind: 'CORE',
          element: 'key_concept' as const,
          required: true,
          partIndex: 0,
        },
        facts,
      },
    ];
    const outline: SceneOutline = {
      ...makeSlide('s1', 1, ['u1']),
      keyPoints: ['كمية الأوزون'],
      narrationPoints: ['300 دوبسون (DU)'],
    };
    expect(
      trimPreservesPlannedFacts(
        outline,
        'كمية الأوزون',
        'الكمية الطبيعية 300 دوبسون (DU).',
        factUnits,
      ),
    ).toBe(true);
    expect(
      trimPreservesPlannedFacts(outline, 'كمية الأوزون', 'الكمية الطبيعية متوازنة.', factUnits),
    ).toBe(false);
  });

  it('refuses scene insertions past 20 on g5.v13 and allows them on g5.v12', () => {
    expect(canInsertSceneWithinBudget(19, true).allowed).toBe(true);
    const refused = canInsertSceneWithinBudget(20, true);
    expect(refused.allowed).toBe(false);
    if (!refused.allowed) {
      expect(refused.code).toBe(LESSON_OVER_BUDGET);
    }
    expect(canInsertSceneWithinBudget(20, false).allowed).toBe(true);
  });

  it('plan fact repair never inserts past 20 on v13 and amends existing slide instead', async () => {
    const unitText =
      'الفقرة الأولى تشرح طبقة الستراتوسفير العليا.\n' +
      'الفقرة الثانية: تبلغ كمية الأوزون الطبيعية 300 دوبسون (DU) في الغلاف الجوي.';
    const facts = extractBookFacts(unitText);
    const ozoneFact = facts.find((f) => f.text.includes('300'))!;
    const book = {
      templateId: 't1',
      templateVersion: 1,
      rules: [],
      teacherParity: true as const,
      bookPartPlacement: true as const,
      lessonBudget: true as const,
      units: [
        {
          contentUnitId: 'u1',
          kind: 'CORE',
          element: 'key_concept' as const,
          required: true,
          partIndex: 0,
        },
      ],
    };
    // Already at 20 scenes
    const outlines = Array.from({ length: LESSON_BUDGET_MAX_SCENES }, (_, i) =>
      makeSlide(`s${i + 1}`, i + 1, ['u1']),
    );
    let aiCalled = false;
    const result = await repairFactGaps(
      outlines,
      [
        {
          code: 'FACT_NOT_TAUGHT',
          unitId: 'u1',
          groupIndex: 1,
          fact: ozoneFact,
          message: 'missing 300 DU',
        },
      ],
      async () => {
        aiCalled = true;
        return '';
      },
      {
        book,
        flow: [],
        sourceUnits: [],
        eligibleImages: [],
        diagnose: (o: SceneOutline[]) => ({ outlines: [...o], blocking: [] }),
      } as unknown as Parameters<typeof repairFactGaps>[3],
      new Map([['u1', unitText]]),
    );
    expect(result.inserted).toBe(0);
    expect(result.outlines.length).toBe(20);
    expect(aiCalled).toBe(false);
    expect(result.amended).toBeGreaterThan(0);
  });

  it('surfaces LESSON_OVER_BUDGET warning on Submit for g5.v13 only, never for g5.v12', async () => {
    const scenes21 = Array.from({ length: 21 }, (_, i) => ({
      id: `sc_${i + 1}`,
      order: i + 1,
      type: 'slide',
      title: `Slide ${i + 1}`,
      content: { type: 'slide', contentRole: 'explanation', elements: [] },
      actions: [{ type: 'speech', text: 'شرح قصير' }],
    }));

    const v12Warnings = await lessonBudgetWarningSource({
      gate: 'submit',
      version: {
        id: 'v1',
        tenantId: 't1',
        currentStageId: 'st1',
        teachingModel: { key: 'g5', version: 'g5.v12' },
      } as never,
      queryable: {} as never,
      scenes: async () => scenes21 as never,
    });
    expect(v12Warnings).toEqual([]);

    const v13Warnings = await lessonBudgetWarningSource({
      gate: 'submit',
      version: {
        id: 'v2',
        tenantId: 't1',
        currentStageId: 'st2',
        teachingModel: { key: 'g5', version: 'g5.v13' },
      } as never,
      queryable: {} as never,
      scenes: async () => scenes21 as never,
    });
    expect(v13Warnings.length).toBe(1);
    expect(v13Warnings[0]?.code).toBe(LESSON_OVER_BUDGET);
    expect(v13Warnings[0]?.reasonRequired).toBe(true);
  });

  it('uses the live native role and pinned unit evidence in the existing Submit warning', async () => {
    const outline = {
      ...makeSlide('native', 2, ['u1']),
      type: 'whiteboard-episode' as const,
      teachingRole: 'worked_example' as const,
    };
    const quiz = { id: 'quiz', type: 'quiz', order: 1, sourceContentUnitIds: ['u1'] };
    const episode = {
      id: 'episode',
      outlineId: outline.id,
      type: outline.type,
      order: 2,
      sourceContentUnitIds: ['u1'],
      actions: [{ type: 'speech', text: 'حل '.repeat(31 * 135) }],
    };
    const plan = evaluatePlanBudget([outline], lessonBudgetLimits('MATH').maxScenes);
    expect(plan).toMatchObject({
      sceneCount: 1,
      maxScenes: 30,
      estimatedExplanationMinutes: 1,
      overBudget: false,
    });
    const run = async (sourceContentUnitIds: string[]) => {
      const queries: string[] = [];
      const warnings = await lessonBudgetWarningSource({
        gate: 'submit',
        version: {
          id: 'v',
          tenantId: 't',
          currentStageId: 'st',
          teachingModel: {
            key: 'g5',
            version: 'g5.v16',
          },
        } as never,
        scenes: async () => [{ ...quiz, sourceContentUnitIds }, episode] as never,
        queryable: {
          query: async (sql: string) => {
            queries.push(sql);
            if (sql.includes('FROM teaching_package_versions')) {
              return { rows: [{ current_attempt_id: 'attempt', predecessor_version_id: null }] };
            }
            if (sql.includes('FROM teaching_package_generation_attempts')) {
              return {
                rows: [
                  {
                    id: 'attempt',
                    input_snapshot: {
                      subjectCode: 'MATH',
                      bookStructure: {
                        units: [{ contentUnitId: 'u1', element: 'exercise' }],
                      },
                    },
                  },
                ],
              };
            }
            expect(sql).toContain('FROM document_outlines');
            return { rows: [{ data: { outlines: [outline] } }] };
          },
        } as never,
      });
      expect(queries).toHaveLength(3);
      return warnings;
    };
    expect(await run(['u1'])).toEqual([]);
    expect(await run(['other'])).toMatchObject([
      {
        code: LESSON_OVER_BUDGET,
        params: {
          sceneCount: 2,
          estimatedExplanationMinutes: 31,
          durationSource: 'estimated',
        },
      },
    ]);
  });

  it('F3: 21-scene v13 plan produces awaiting_admin_correction diagnostic with scene count, max, and estimated minutes; 20-scene plan does not', () => {
    const outlines20 = Array.from({ length: 20 }, (_, i) => makeSlide(`s${i + 1}`, i + 1));
    const eval20 = evaluatePlanBudget(outlines20);
    expect(eval20.overBudget).toBe(false);
    expect(eval20.diagnostic).toBeNull();

    const outlines21 = Array.from({ length: 21 }, (_, i) => makeSlide(`s${i + 1}`, i + 1));
    const eval21 = evaluatePlanBudget(outlines21);
    expect(eval21.overBudget).toBe(true);
    expect(eval21.sceneCount).toBe(21);
    expect(eval21.maxScenes).toBe(20);
    expect(eval21.estimatedExplanationMinutes).toBe(21);
    expect(eval21.diagnostic).toMatchObject({
      code: LESSON_OVER_BUDGET,
      disposition: 'admin_correctable',
    });
    expect(eval21.diagnostic?.message).toContain('21 scenes');
    expect(eval21.diagnostic?.message).toContain('maximum 20');
    expect(eval21.diagnostic?.message).toContain('21 min');
    // Nothing removed from the plan
    expect(outlines21.length).toBe(21);
  });

  it('F4: narration trim pass accepts trim when facts are kept, rejects when a fact is lost, and skips when within budget', async () => {
    const unitText = 'تُقدّر كمية غاز الأوزون الطبيعية بنحو 300 دوبسون (DU) في الغلاف الجوي.';
    const facts = extractBookFacts(unitText);
    const factUnits = [
      {
        unit: {
          contentUnitId: 'u1',
          kind: 'CORE',
          element: 'key_concept' as const,
          required: true,
          partIndex: 0,
        },
        facts,
      },
    ];
    const outline: SceneOutline = {
      ...makeSlide('s1', 1, ['u1']),
      keyPoints: ['كمية الأوزون'],
      narrationPoints: ['300 دوبسون (DU)'],
    };

    // 1. Within budget (<=20 min): no trim call
    let calls = 0;
    const shortScene = {
      id: 'sc1',
      outlineId: 's1',
      order: 1,
      type: 'slide',
      content: { type: 'slide', contentRole: 'explanation' },
      sourceContentUnitIds: ['u1'],
      actions: [{ type: 'speech', text: 'شرح قصير يحتوي 300 دوبسون (DU).' }],
    };
    const withinRes = await runLessonBudgetNarrationTrimPass({
      scenes: [shortScene],
      outlines: [outline],
      factUnits,
      regenerateNarration: async () => {
        calls += 1;
        return null;
      },
    });
    expect(withinRes.ran).toBe(false);
    expect(calls).toBe(0);

    // 2. Over 20 min (>2700 words at 135 a minute) + slide >220 words: trim ACCEPTED when facts are preserved
    const longWords = `${Array.from({ length: 2800 }, (_, i) => `كلمة${i}`).join(' ')} 300 دوبسون (DU)`;
    const longSceneAccept = {
      ...shortScene,
      actions: [{ type: 'speech', text: longWords }],
    };
    const acceptRes = await runLessonBudgetNarrationTrimPass({
      scenes: [longSceneAccept],
      outlines: [outline],
      factUnits,
      regenerateNarration: async () => [
        { type: 'speech', text: 'الكمية الطبيعية لغاز الأوزون هي 300 دوبسون (DU) في الجو.' },
      ],
    });
    expect(acceptRes.ran).toBe(true);
    expect(acceptRes.trimmedSceneIds).toEqual(['sc1']);
    expect(acceptRes.rejectedSceneIds).toEqual([]);
    expect(longSceneAccept.actions[0]?.text).toContain('300 دوبسون (DU)');

    // 3. Over 20 min + slide >220 words: trim REJECTED when a planned fact is dropped -> keeps original
    const longSceneReject = {
      ...shortScene,
      actions: [{ type: 'speech', text: longWords }],
    };
    const rejectRes = await runLessonBudgetNarrationTrimPass({
      scenes: [longSceneReject],
      outlines: [outline],
      factUnits,
      regenerateNarration: async () => [
        { type: 'speech', text: 'كمية الأوزون متوازنة في الغلاف الجوي.' },
      ],
    });
    expect(rejectRes.ran).toBe(true);
    expect(rejectRes.trimmedSceneIds).toEqual([]);
    expect(rejectRes.rejectedSceneIds).toEqual(['sc1']);
    expect(longSceneReject.actions[0]?.text).toBe(longWords);
  });

  it('F4 (owner, 2 Dec 2026): Submit ignores measured audio length for now; estimate decides and measured minutes stay in params', async () => {
    // MATH cap = 30 min. Words = 3753 -> 3753 / 135 = 27.8 min (<= 30), while measured audio is 31 min (> 30).
    const words278Min = Array.from({ length: 3753 }, (_, i) => `كلمة${i}`).join(' ');
    const underEstimateScenes = [
      {
        id: 'sc1',
        order: 1,
        type: 'slide',
        title: 'الأوزون',
        content: { type: 'slide', contentRole: 'explanation', elements: [] },
        actions: [{ type: 'speech', text: words278Min }],
      },
    ];
    // Over-budget words for MATH: 4212 / 135 = 31.2 min (> 30).
    const words312Min = Array.from({ length: 4212 }, (_, i) => `كلمة${i}`).join(' ');
    const overEstimateScenes = [
      {
        id: 'sc1',
        order: 1,
        type: 'slide',
        title: 'الأوزون',
        content: { type: 'slide', contentRole: 'explanation', elements: [] },
        actions: [{ type: 'speech', text: words312Min }],
      },
    ];
    const mockQueryable = (measuredExplanationMinutes: number) => ({
      query: async () => ({
        rows: [
          {
            current_attempt_id: 'att-1',
            predecessor_version_id: null,
            attempt_id: 'att-1',
            input_snapshot: {
              subjectCode: 'MATH',
              lessonBudgetMeasured: {
                sceneCount: 1,
                slideCount: 1,
                quizCount: 0,
                explanationWords: 3753,
                solutionWords: 0,
                estimatedExplanationMinutes: 27.8,
                estimatedSolutionMinutes: 0,
                measuredExplanationMinutes,
                measuredSolutionMinutes: 0,
                overBudget: measuredExplanationMinutes > 30,
                reasons: [],
              },
            },
            source_text: null,
            source_truncated: false,
          },
        ],
      }),
    });

    // Measured 31 min (> 30) with estimated 27.8 min (<= 30) -> no warning
    const okWarnings = await lessonBudgetWarningSource({
      gate: 'submit',
      version: {
        id: 'v-measured-ignored',
        tenantId: 't1',
        currentStageId: 'st1',
        teachingModel: { key: 'g5', version: 'g5.v13' },
      } as never,
      queryable: mockQueryable(31) as never,
      scenes: async () => underEstimateScenes as never,
    });
    expect(okWarnings).toEqual([]);

    // Estimated 31.2 min (> 30) with measured 31 min -> raises LESSON_OVER_BUDGET labelled 'estimated',
    // and params.measuredExplanationMinutes is still populated for information.
    const overWarnings = await lessonBudgetWarningSource({
      gate: 'submit',
      version: {
        id: 'v-estimated-over',
        tenantId: 't1',
        currentStageId: 'st1',
        teachingModel: { key: 'g5', version: 'g5.v13' },
      } as never,
      queryable: mockQueryable(31) as never,
      scenes: async () => overEstimateScenes as never,
    });
    expect(overWarnings.length).toBe(1);
    expect(overWarnings[0]?.code).toBe(LESSON_OVER_BUDGET);
    expect(overWarnings[0]?.message).toContain('31.2 min (estimated)');
    const params = overWarnings[0]?.params as
      | { durationSource?: string; measuredExplanationMinutes?: number | null }
      | undefined;
    expect(params?.durationSource).toBe('estimated');
    expect(params?.measuredExplanationMinutes).toBe(31);
  });

  it('P1: v13 scenes-phase checkpoint with injected attempts and exercises block re-diagnoses with only LESSON_OVER_BUDGET, and clears after ignore', () => {
    const flow: TeachingFlowEntry[] = [
      {
        stage: 'lesson_opener',
        instructions: 'cover',
        scenePolicy: { sceneTypes: ['slide'], cardinality: 'exactly_one' },
      },
      {
        stage: 'outcome_visual_explanations',
        instructions: 'teach',
        scenePolicy: {
          sceneTypes: ['slide'],
          cardinality: 'one_or_more',
          contentRoles: ['explanation', 'worked_example', 'check_understanding'],
        },
      },
      { stage: 'outcome_check_understanding', instructions: 'quiz' },
    ];
    const book = {
      rules: [],
      units: [
        { contentUnitId: 'u-concept', element: 'concept', title: 'الأوزون', partIndex: 0 },
        { contentUnitId: 'u-try', element: 'try_it', title: 'تحقق', partIndex: 0 },
        { contentUnitId: 'u-ex', element: 'exercise', title: 'تمارين', partIndex: 0 },
      ],
    };
    const mkSlide = (id: string, order: number, opts: Partial<SceneOutline>): SceneOutline => ({
      id,
      type: 'slide',
      order,
      title: `Slide ${order}`,
      description: 'desc',
      keyPoints: ['point'],
      slideType: 'content',
      contentRole: 'explanation',
      visualPlan: {
        mode: 'native',
        diagram: { shows: 'Concept diagram', teachingPoint: 'Main relationship' },
      },
      sourceContentUnitIds: ['u-concept'],
      teachingStage: { key: 'outcome_visual_explanations', flowIndex: 1 },
      ...opts,
    });
    const mkAttempt = (slideId: string, order: number, unitIds: string[]): SceneOutline => ({
      id: `${slideId}${ATTEMPT_OUTLINE_SUFFIX}`,
      type: 'quiz',
      order,
      title: 'جرّب بنفسك',
      description: 'attempt',
      keyPoints: ['سؤال'],
      sourceContentUnitIds: unitIds,
      teachingStage: { key: 'outcome_visual_explanations', flowIndex: 1 },
      quizConfig: { questionCount: 1, difficulty: 'medium', questionTypes: ['single'] },
    });

    // 21 total scenes: 1 cover + 12 explanations + 1 check solution + 1 attempt +
    // 1 «تمارين» slide + 2 exercise solutions + 2 exercise attempts + 1 end quiz = 21
    const outlines: SceneOutline[] = [
      mkSlide('scene_1', 1, {
        slideType: 'cover',
        contentRole: 'orientation',
        visualPlan: { mode: 'omitted', omissionReason: 'Lesson cover slide.' },
        teachingStage: { key: 'lesson_opener', flowIndex: 0 },
      }),
      ...Array.from({ length: 12 }, (_, i) => mkSlide(`scene_${i + 2}`, i + 2, {})),
      mkAttempt('scene_14', 14, ['u-try']),
      mkSlide('scene_14', 15, {
        contentRole: 'worked_example',
        sourceContentUnitIds: ['u-try'],
      }),
      mkSlide('scene_15', 16, {
        title: 'تمارين',
        slideType: 'content',
        contentRole: 'check_understanding',
        visualPlan: { mode: 'omitted', omissionReason: 'Exercise prompt only.' },
        sourceContentUnitIds: ['u-ex'],
      }),
      mkAttempt('scene_16', 17, ['u-ex']),
      mkSlide('scene_16', 18, {
        contentRole: 'worked_example',
        visualPlan: { mode: 'omitted', omissionReason: 'Exercise solution text.' },
        sourceContentUnitIds: ['u-ex'],
      }),
      mkAttempt('scene_17', 19, ['u-ex']),
      mkSlide('scene_17', 20, {
        contentRole: 'worked_example',
        visualPlan: { mode: 'omitted', omissionReason: 'Exercise solution text.' },
        sourceContentUnitIds: ['u-ex'],
      }),
      {
        id: 'scene_18',
        type: 'quiz',
        order: 21,
        title: 'اختبار الهدف',
        description: 'quiz',
        keyPoints: ['سؤال'],
        sourceContentUnitIds: ['u-concept'],
        teachingStage: { key: 'outcome_check_understanding', flowIndex: 2 },
        quizConfig: { questionCount: 2, difficulty: 'medium', questionTypes: ['single'] },
      },
    ];
    expect(outlines).toHaveLength(21);

    const checkpoint = {
      phase: 'scenes' as const,
      sourceRefs: {
        flowDigest: 'd',
        requestDigest: null,
        generationRun: 1,
        sourceKind: 'kafuo_normalized' as const,
        contentResourceId: 'res-1',
        measuredSha256: 'sha',
        contentUnitIds: ['u-concept', 'u-try', 'u-ex'],
        essentialContentUnitIds: null,
        coverageGapUnitIds: [],
        contentUnits: [],
        visualVerdicts: { approved: [], withheld: [] },
        sourceImages: [],
      },
    };
    const ctx = diagnosisContextFromCheckpoint(checkpoint, flow, false, book as never, {
      key: 'g5',
      version: 'g5.v13',
    });

    const diagnosed = diagnoseCandidateOutlines(outlines, ctx);
    const codes = diagnosed.blocking.map((d) => d.code);
    expect(codes).not.toContain('SCENE_TYPE_NOT_ALLOWED');
    expect(codes).not.toContain('EXERCISES_MISPLACED');
    expect(codes).toEqual([LESSON_OVER_BUDGET]);
    // Injected attempt quizzes stay in the stored outlines unchanged.
    expect(diagnosed.outlines).toHaveLength(21);
    expect(diagnosed.outlines.filter((o) => o.id.endsWith(ATTEMPT_OUTLINE_SUFFIX))).toHaveLength(3);

    // LESSON_OVER_BUDGET is ignorable; accepting it leaves zero blocking issues so resume is allowed.
    const budgetIssue = diagnosed.blocking[0]!;
    expect(
      isIgnorableIssueOnPlan(budgetIssue, {
        outlines: diagnosed.outlines,
        bookStructure: ctx.bookStructure,
      }),
    ).toBe(true);
    const ignored = ignoredIssueKeys(
      [],
      [{ op: 'ignore_issue', issueKey: diagnosticKey(budgetIssue) }],
    );
    expect(withoutIgnoredIssues(diagnosed.blocking, ignored)).toEqual([]);

    // A real planner-written misplaced exercise slide (non-attempt slide sitting between
    // «تمارين» and the exercise solution slides) is STILL caught with EXERCISES_MISPLACED.
    const misplaced = [
      ...outlines.slice(0, 16), // up through scene_15 («تمارين»)
      mkSlide('scene_intruder', 17, { sourceContentUnitIds: ['u-concept'] }),
      ...outlines.slice(16),
    ];
    const misplacedDiagnosis = diagnoseCandidateOutlines(misplaced, ctx);
    expect(misplacedDiagnosis.blocking.map((d) => d.code)).toContain('EXERCISES_MISPLACED');
  });
});

describe('experiment 1 Dec 2026: MATH budget maximum 30 / 30', () => {
  it('gives MATH 30 scenes and 30 minutes and keeps every other subject at 20 / 20', () => {
    expect(lessonBudgetLimits('MATH')).toEqual({ maxScenes: 30, maxExplanationMinutes: 30 });
    expect(lessonBudgetLimits(' math ')).toEqual({ maxScenes: 30, maxExplanationMinutes: 30 });
    expect(lessonBudgetLimits('PHYSICS')).toEqual({ maxScenes: 20, maxExplanationMinutes: 20 });
    expect(lessonBudgetLimits(null)).toEqual({ maxScenes: 20, maxExplanationMinutes: 20 });
    expect(lessonBudgetLimitsForBook({ oneSlideChecks: true }).maxScenes).toBe(30);
    expect(lessonBudgetLimitsForBook(undefined).maxScenes).toBe(LESSON_BUDGET_MAX_SCENES);
  });

  it('a 25-scene plan is within the MATH maximum but over the default', () => {
    const outlines = Array.from({ length: 25 }, (_, i) => ({
      id: `o${i}`,
      type: 'slide',
      title: `T${i}`,
      order: i + 1,
      keyPoints: [],
    })) as unknown as SceneOutline[];
    expect(evaluatePlanBudget(outlines).overBudget).toBe(true);
    expect(evaluatePlanBudget(outlines, lessonBudgetLimits('MATH').maxScenes).overBudget).toBe(
      false,
    );
    expect(canInsertSceneWithinBudget(25, true, 30).allowed).toBe(true);
    expect(canInsertSceneWithinBudget(30, true, 30).allowed).toBe(false);
  });
});
