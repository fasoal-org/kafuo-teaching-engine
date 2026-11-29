import { describe, expect, it } from 'vitest';
import type { SceneOutline } from '@openmaic/generation';
import {
  canInsertSceneWithinBudget,
  evaluateLessonNarrationBudget,
  evaluatePlanBudget,
  LESSON_BUDGET_MAX_SCENES,
  LESSON_OVER_BUDGET,
  reservedAttemptQuizCount,
  runLessonBudgetNarrationTrimPass,
  slidesOverWordCapForTrim,
  trimPreservesPlannedFacts,
} from '@/lib/server/teaching-package/lesson-budget';
import { extractBookFacts } from '@/lib/server/teaching-package/book-fact-coverage';
import { repairFactGaps } from '@/lib/server/teaching-package/book-fact-repair';
import type { CoverageBookStructure } from '@/lib/server/teaching-package/book-coverage';
import { lessonBudgetWarningSource } from '@/lib/server/teaching-package/gate-warning-sources';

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
    const words2300 = Array.from({ length: 2300 }, (_, i) => `شرح${i}`).join(' ');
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
    expect(metrics.explanationWords).toBe(2550);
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
    expect(trimPreservesPlannedFacts(outline, 'كمية الأوزون', 'الكمية الطبيعية متوازنة.', factUnits)).toBe(
      false,
    );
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
        { contentUnitId: 'u1', kind: 'CORE', element: 'key_concept' as const, required: true, partIndex: 0 },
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
        diagnose: (o) => ({ outlines: [...o], blocking: [] }),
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
      version: { id: 'v1', tenantId: 't1', currentStageId: 'st1', teachingModel: { key: 'g5', version: 'g5.v12' } } as never,
      queryable: {} as never,
      scenes: async () => scenes21 as never,
    });
    expect(v12Warnings).toEqual([]);

    const v13Warnings = await lessonBudgetWarningSource({
      gate: 'submit',
      version: { id: 'v2', tenantId: 't1', currentStageId: 'st2', teachingModel: { key: 'g5', version: 'g5.v13' } } as never,
      queryable: {} as never,
      scenes: async () => scenes21 as never,
    });
    expect(v13Warnings.length).toBe(1);
    expect(v13Warnings[0]?.code).toBe(LESSON_OVER_BUDGET);
    expect(v13Warnings[0]?.reasonRequired).toBe(true);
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

    // 2. Over 20 min (>2400 words) + slide >220 words: trim ACCEPTED when facts are preserved
    const longWords = `${Array.from({ length: 2500 }, (_, i) => `كلمة${i}`).join(' ')} 300 دوبسون (DU)`;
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

  it('F4: Submit prefers stored measured TTS minutes over words/120 estimate', async () => {
    // 2520 words -> estimated 21 min (>20), but stored measured TTS is 18.5 min (<=20) -> no warning!
    const words2520 = Array.from({ length: 2520 }, (_, i) => `كلمة${i}`).join(' ');
    const scenes = [
      {
        id: 'sc1',
        order: 1,
        type: 'slide',
        title: 'الأوزون',
        content: { type: 'slide', contentRole: 'explanation', elements: [] },
        actions: [{ type: 'speech', text: words2520 }],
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
              lessonBudgetMeasured: {
                sceneCount: 1,
                slideCount: 1,
                quizCount: 0,
                explanationWords: 2520,
                solutionWords: 0,
                estimatedExplanationMinutes: 21,
                estimatedSolutionMinutes: 0,
                measuredExplanationMinutes,
                measuredSolutionMinutes: 0,
                overBudget: measuredExplanationMinutes > 20,
                reasons: [],
              },
            },
            source_text: null,
            source_truncated: false,
          },
        ],
      }),
    });

    // Measured 18.5 min <= 20 -> overrides 21-min estimate -> no warning
    const okWarnings = await lessonBudgetWarningSource({
      gate: 'submit',
      version: {
        id: 'v-measured-ok',
        tenantId: 't1',
        currentStageId: 'st1',
        teachingModel: { key: 'g5', version: 'g5.v13' },
      } as never,
      queryable: mockQueryable(18.5) as never,
      scenes: async () => scenes as never,
    });
    expect(okWarnings).toEqual([]);

    // Measured 22.4 min > 20 -> raises LESSON_OVER_BUDGET labelled 'measured'
    const overWarnings = await lessonBudgetWarningSource({
      gate: 'submit',
      version: {
        id: 'v-measured-over',
        tenantId: 't1',
        currentStageId: 'st1',
        teachingModel: { key: 'g5', version: 'g5.v13' },
      } as never,
      queryable: mockQueryable(22.4) as never,
      scenes: async () => scenes as never,
    });
    expect(overWarnings.length).toBe(1);
    expect(overWarnings[0]?.code).toBe(LESSON_OVER_BUDGET);
    expect(overWarnings[0]?.message).toContain('22.4 min (measured)');
    expect((overWarnings[0]?.details as { durationSource?: string })?.durationSource).toBe(
      'measured',
    );
  });
});
