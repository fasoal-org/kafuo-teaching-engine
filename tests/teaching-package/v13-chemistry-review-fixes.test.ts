import { describe, expect, it } from 'vitest';
import { buildSpokenScriptContext } from '@openmaic/generation';
import type { SceneOutline } from '@/lib/types/generation';
import { generateRegisterCompliantActions } from '@/lib/server/classroom-generation';
import {
  resolveSpeechRegisterPolicy,
  resolveSpokenScriptOptions,
  validateSpeechRegister,
} from '@/lib/server/speech/register-policy';
import {
  bookStructureRequirement,
  EXERCISES_MISPLACED,
  findBookCoverageDiagnostics,
  TITLE_ONLY_SLIDE,
  type CoverageBookStructure,
} from '@/lib/server/teaching-package/book-coverage';
import { dropTitleOnlyTransitions } from '@/lib/server/teaching-package/book-coverage-repair';
import { dedupeCrossPartPrintedFacts } from '@/lib/server/teaching-package/v13-plan-dedupe';

describe('g5.v13 chemistry package review fixes (I1–I4)', () => {
  it('I1 (g5.v13): lesson-187 shape teaches ozone formation steps once on 6810, keeping slide 4 visual/order/citation; v12 unchanged', () => {
    const unit6808 =
      'طبقة الأوزون تحمي الكائنات الحية من الأشعة فوق البنفسجية الضارة على ارتفاع 10–50 km. ' +
      'الشكل 3-1 يتفكك جزيء الأكسجين O2 إلى ذرتي أكسجين O تتحد مع جزيء O2 لتكوين الأوزون O3.';
    const unit6810 =
      'عندما يتعرض غاز الأكسجين O2 للأشعة فوق البنفسجية يتفكك جزيء الأكسجين إلى ذرتي أكسجين منفردتين O، ثم تتحد كل ذرة مع جزيء أكسجين O2 لتكوين جزيء الأوزون O3. وتُقاس كمية الأوزون بوحدة دوبسون (DU).';
    const unitTexts = new Map([
      ['6808', unit6808],
      ['6810', unit6810],
    ]);

    const slide4: SceneOutline = {
      id: 'scene_4',
      type: 'slide',
      order: 4,
      slideType: 'content',
      contentRole: 'explanation',
      title: 'طبقة الأوزون',
      description: 'شرح طبقة الأوزون وأهميتها',
      keyPoints: [
        'تحمي طبقة الأوزون الأرض من الأشعة فوق البنفسجية',
        'الشكل 3-1 يوضح طبقة الأوزون',
        'يتفكك جزيء الأكسجين O2 إلى ذرتي أكسجين منفردتين O تتحد مع O2 لتكوين الأوزون O3',
      ],
      suggestedImageIds: ['src-img-3-1'],
      sourceContentUnitIds: ['6808'],
      teachingStage: { key: 'outcome_visual_explanations', flowIndex: 1 },
    };
    const slide7: SceneOutline = {
      id: 'scene_7',
      type: 'slide',
      order: 7,
      slideType: 'content',
      contentRole: 'explanation',
      title: 'تكوّن الأوزون وقياسه',
      description: 'آلية تكوّن الأوزون وقياسه',
      keyPoints: [
        'يتفكك جزيء الأكسجين O2 إلى ذرتي أكسجين منفردتين O تتحد مع O2 لتكوين الأوزون O3',
        'تقاس كمية الأوزون بوحدة دوبسون (DU)',
      ],
      sourceContentUnitIds: ['6810'],
      teachingStage: { key: 'outcome_visual_explanations', flowIndex: 3 },
    };

    const v13Book: CoverageBookStructure = {
      templateVersionId: 'tv-1',
      rules: [],
      units: [
        {
          contentUnitId: '6808',
          kind: 'concept',
          element: 'key_concept',
          required: true,
          partIndex: 2,
        },
        {
          contentUnitId: '6810',
          kind: 'concept',
          element: 'key_concept',
          required: true,
          partIndex: 3,
        },
      ],
      bookPartPlacement: true,
      lessonBudget: true,
    };

    const res = dedupeCrossPartPrintedFacts([slide4, slide7], v13Book, unitTexts);
    expect(res.removed).toBe(1);
    expect(res.findings[0]?.fromOutlineId).toBe('scene_4');
    expect(res.findings[0]?.ownerOutlineId).toBe('scene_7');
    // Slide 4 keeps order, visual, unit citation, and its own short lines, without the formation steps.
    const updated4 = res.outlines[0]!;
    expect(updated4.order).toBe(4);
    expect(updated4.suggestedImageIds).toEqual(['src-img-3-1']);
    expect(updated4.sourceContentUnitIds).toEqual(['6808']);
    expect(updated4.keyPoints.join(' ')).not.toContain('ذرتي أكسجين');
    expect(updated4.keyPoints.join(' ')).toContain('الشكل 3-1');
    // Slide 7 keeps the full formation mechanism.
    const updated7 = res.outlines[1]!;
    expect(updated7.keyPoints.join(' ')).toContain('ذرتي أكسجين');

    // Only one slide explains the formation steps.
    const explainingSlides = res.outlines.filter((o) =>
      o.keyPoints.join(' ').includes('ذرتي أكسجين'),
    );
    expect(explainingSlides).toHaveLength(1);
    expect(explainingSlides[0]?.id).toBe('scene_7');

    // v12 is completely untouched (no-op).
    const v12Book: CoverageBookStructure = { ...v13Book, lessonBudget: undefined };
    const v12Res = dedupeCrossPartPrintedFacts([slide4, slide7], v12Book, unitTexts);
    expect(v12Res.removed).toBe(0);
    expect(v12Res.outlines[0]?.keyPoints).toEqual(slide4.keyPoints);
  });

  it('I2 removed (owner, 2 Dec 2026): a summary unit cited on a teaching slide and on the summary slide raises no summary diagnostic', () => {
    const v13Book: CoverageBookStructure = {
      templateVersionId: 'tv-1',
      rules: [],
      units: [
        {
          contentUnitId: '6808',
          kind: 'concept',
          element: 'key_concept',
          required: true,
          partIndex: 0,
        },
        {
          contentUnitId: '6817',
          kind: 'SECTION_SUMMARY',
          element: 'summary',
          required: true,
          partIndex: 4,
        },
      ],
      teacherParity: true,
      bookPartPlacement: true,
      lessonBudget: true,
    };
    const teachingSlide: SceneOutline = {
      id: 'scene_4',
      type: 'slide',
      order: 1,
      slideType: 'content',
      contentRole: 'explanation',
      title: 'طبقة الأوزون',
      description: 'شرح',
      keyPoints: ['طبقة الأوزون تحمي الأرض'],
      sourceContentUnitIds: ['6808'],
      teachingStage: { key: 'outcome_visual_explanations', flowIndex: 1 },
    };
    const dupSummarySlide: SceneOutline = {
      id: 'scene_14',
      type: 'slide',
      order: 2,
      slideType: 'content',
      contentRole: 'explanation',
      title: 'الكيمياء والمادة وطبقة الأوزون',
      description: 'ملخص إضافي',
      keyPoints: ['الكيمياء دراسة المادة وتغيراتها', 'الأوزون يحمي الأرض'],
      sourceContentUnitIds: ['6817'],
      teachingStage: { key: 'outcome_visual_explanations', flowIndex: 1 },
    };
    const realSummarySlide: SceneOutline = {
      id: 'scene_20',
      type: 'slide',
      order: 3,
      slideType: 'end',
      contentRole: 'summary',
      title: 'خلاصة قصة مادتين',
      description: 'الخلاصة',
      keyPoints: ['الكيمياء دراسة المادة', 'طبقة الأوزون تمتص الأشعة فوق البنفسجية'],
      sourceContentUnitIds: ['6817'],
      teachingStage: { key: 'lesson_summary', flowIndex: 2 },
    };
    const plan = [teachingSlide, dupSummarySlide, realSummarySlide];
    const v13Diagnostics = findBookCoverageDiagnostics(plan, v13Book);
    expect(v13Diagnostics.some((d) => d.code === 'SUMMARY_DUPLICATED')).toBe(false);
    expect(v13Diagnostics.some((d) => d.message.includes('6817'))).toBe(false);
  });

  it('lesson-349 shape (owner, 2 Dec 2026): the book summary box cited only on the `end` summary slide is covered on g5.v13; g5.v12 unchanged', () => {
    const v13Book: CoverageBookStructure = {
      templateVersionId: 'tv-1',
      rules: [],
      units: [
        {
          contentUnitId: '6775',
          kind: 'CONCEPT_DEVELOPMENT',
          element: 'key_concept',
          required: true,
          partIndex: 5,
        },
        {
          contentUnitId: '6777',
          kind: 'SECTION_SUMMARY',
          element: 'supporting',
          required: true,
          partIndex: 5,
        },
      ],
      teacherParity: true,
      bookPartPlacement: true,
      lessonBudget: true,
    };
    const teachingSlide: SceneOutline = {
      id: 'scene_13',
      type: 'slide',
      order: 1,
      slideType: 'content',
      contentRole: 'explanation',
      title: 'ملاحظة خواص المادة',
      description: 'شرح',
      keyPoints: ['الظروف تؤثر في الخواص'],
      sourceContentUnitIds: ['6775'],
      teachingStage: { key: 'outcome_visual_explanations', flowIndex: 6 },
    };
    const closingSummary: SceneOutline = {
      id: 'scene_14',
      type: 'slide',
      order: 2,
      slideType: 'end',
      contentRole: 'summary',
      title: 'خلاصة خواص المادة',
      description: 'الخلاصة',
      keyPoints: ['الحالات الثلاث المألوفة للمادة هي الصلبة والسائلة والغازية'],
      sourceContentUnitIds: ['6775', '6777'],
      teachingStage: { key: 'outcome_visual_explanations', flowIndex: 6 },
    };
    const plan = [teachingSlide, closingSummary];
    const untaught = (book: CoverageBookStructure) =>
      findBookCoverageDiagnostics(plan, book).some(
        (d) => d.message.includes('6777') && d.message.includes('no teaching slide'),
      );
    expect(untaught(v13Book)).toBe(false);
    expect(untaught({ ...v13Book, lessonBudget: undefined })).toBe(true);
  });

  it('I3 (g5.v13): lesson-187 shape opens exercises directly with «تمارين: …», drops title-only «تمارين», and raises no EXERCISES_MISPLACED; v12 unchanged', () => {
    const v13Book: CoverageBookStructure = {
      templateVersionId: 'tv-1',
      rules: [],
      units: [
        {
          contentUnitId: '6808',
          kind: 'concept',
          element: 'key_concept',
          required: true,
          partIndex: 0,
        },
        {
          contentUnitId: '6818',
          kind: 'EXERCISES',
          element: 'exercise',
          required: false,
          partIndex: 0,
        },
        {
          contentUnitId: '6817',
          kind: 'SECTION_SUMMARY',
          element: 'summary',
          required: true,
          partIndex: 0,
        },
      ],
      exercisePolicy: { minExercises: 1, maxExercises: 6, maxExerciseSlides: 3 },
      teacherParity: true,
      bookPartPlacement: true,
      lessonBudget: true,
    };
    const teaching: SceneOutline = {
      id: 'scene_4',
      type: 'slide',
      order: 1,
      slideType: 'content',
      contentRole: 'explanation',
      title: 'طبقة الأوزون',
      description: 'شرح',
      keyPoints: ['طبقة الأوزون تحمي الأرض'],
      sourceContentUnitIds: ['6808'],
      teachingStage: { key: 'outcome_visual_explanations', flowIndex: 1 },
    };
    const titleOnlyExercises: SceneOutline = {
      id: 'scene_15',
      type: 'slide',
      order: 2,
      slideType: 'transition',
      title: 'تمارين',
      description: 'انتقال إلى التمارين',
      keyPoints: [],
      sourceContentUnitIds: ['6818'],
      teachingStage: { key: 'outcome_visual_explanations', flowIndex: 1 },
    };
    const exSlide1: SceneOutline = {
      id: 'scene_16',
      type: 'slide',
      order: 3,
      slideType: 'content',
      contentRole: 'worked_example',
      title: 'حل التمارين ١–٣',
      description: 'حل التمارين',
      keyPoints: ['تمرين ١: ...'],
      sourceContentUnitIds: ['6818'],
      teachingStage: { key: 'outcome_visual_explanations', flowIndex: 1 },
    };
    const exSlide2: SceneOutline = {
      id: 'scene_17',
      type: 'slide',
      order: 4,
      slideType: 'content',
      contentRole: 'worked_example',
      title: 'حل التمارين ٤–٦',
      description: 'حل التمارين',
      keyPoints: ['تمرين ٤: ...'],
      sourceContentUnitIds: ['6818'],
      teachingStage: { key: 'outcome_visual_explanations', flowIndex: 1 },
    };
    const summary: SceneOutline = {
      id: 'scene_20',
      type: 'slide',
      order: 5,
      slideType: 'end',
      contentRole: 'summary',
      title: 'خلاصة قصة مادتين',
      description: 'الخلاصة',
      keyPoints: ['ملخص'],
      sourceContentUnitIds: ['6817'],
      teachingStage: { key: 'lesson_summary', flowIndex: 2 },
    };

    // v13 flags the title-only «تمارين» slide as TITLE_ONLY_SLIDE
    const withTitleOnly = [teaching, titleOnlyExercises, exSlide1, exSlide2, summary];
    const diagsWithTitleOnly = findBookCoverageDiagnostics(withTitleOnly, v13Book);
    expect(
      diagsWithTitleOnly.some((d) => d.code === TITLE_ONLY_SLIDE && d.outlineId === 'scene_15'),
    ).toBe(true);

    // Dropping it prefixes the first exercise slide with «تمارين: » and raises no EXERCISES_MISPLACED
    const cleaned = dropTitleOnlyTransitions(withTitleOnly, v13Book);
    expect(cleaned.dropped).toBe(1);
    expect(cleaned.outlines.some((o) => o.id === 'scene_15')).toBe(false);
    expect(cleaned.outlines.find((o) => o.id === 'scene_16')?.title).toBe(
      'تمارين: حل التمارين ١–٣',
    );
    const diagsAfter = findBookCoverageDiagnostics(cleaned.outlines, v13Book);
    expect(diagsAfter.some((d) => d.code === EXERCISES_MISPLACED)).toBe(false);
    expect(diagsAfter.some((d) => d.code === TITLE_ONLY_SLIDE)).toBe(false);

    // Planner requirement on v13 asks for NO separate title-only «تمارين» slide
    const v13Prompt = bookStructureRequirement(v13Book, {
      teacherParity: true,
      learnerFirst: true,
      bookPartPlacement: true,
      lessonBudget: true,
    });
    expect(v13Prompt).toContain('NO separate title-only «تمارين» transition slide');

    // v12 unchanged: exempts «تمارين» transition from TITLE_ONLY_SLIDE and keeps its prompt text
    const v12Book: CoverageBookStructure = { ...v13Book, lessonBudget: undefined };
    expect(
      findBookCoverageDiagnostics(withTitleOnly, v12Book).some((d) => d.code === TITLE_ONLY_SLIDE),
    ).toBe(false);
    const v12Prompt = bookStructureRequirement(v12Book, {
      teacherParity: true,
      learnerFirst: true,
      bookPartPlacement: true,
    });
    expect(v12Prompt).toContain('one transition slide\n«تمارين», a title only');
  });

  it('I4 (g5.v13): spoken-script policy and validator catch «أو اثنين» / «أو ثلاثة» / «، أو.» on O₂/O₃ chemistry slide and re-roll cleanly; v12 unchanged', async () => {
    const policy = resolveSpeechRegisterPolicy({ language: 'ar-SA', subjectCode: 'CHEMISTRY' })!;
    const v13Spoken = resolveSpokenScriptOptions('ar-SA', policy, { chemicalSymbolsByName: true });
    const v12Spoken = resolveSpokenScriptOptions('ar-SA', policy);

    const v13Ctx = buildSpokenScriptContext(v13Spoken, null);
    const v12Ctx = buildSpokenScriptContext(v12Spoken, null);
    expect(v13Ctx.spokenScriptPolicy).toContain('«الأكسجين» for O₂');
    expect(v13Ctx.spokenScriptPolicy).toContain('Never write «أو» in Arabic for the letter O');
    expect(v12Ctx.spokenScriptPolicy).not.toContain('Never write «أو»');

    const canvasText = 'جزيء الأكسجين O₂ يتفكك إلى ذرتين O لتكوين جزيء الأوزون O₃';
    const badNarration = [
      'خلّينا نشوف جزيء الأوزون، أو ثلاثة، يتكوّن من جزيئات الأكسجين، أو اثنين، مع ذرات أكسجين منفردة، أو.',
    ];

    // v13 validator catches «أو ثلاثة», «أو اثنين», and «، أو.»
    const v13Issues = validateSpeechRegister(badNarration, policy, {
      v13ChemicalSymbolCheck: true,
      canvasText,
    });
    expect(v13Issues.map((i) => i.code)).toContain('ARABIC_O_CHEMICAL_SYMBOL');

    // v13 allows substance names and English «O two» / «O three» without LATIN_SCRIPT error
    const cleanNarration = [
      'خلّينا نشوف الحين كيف جزيء الأكسجين يتفكك إلى ذرات أكسجين منفردة عشان تتحد وتكوّن جزيء الأوزون O three.',
    ];
    expect(
      validateSpeechRegister(cleanNarration, policy, {
        v13ChemicalSymbolCheck: true,
        canvasText,
      }),
    ).toEqual([]);

    // Re-roll loop via generateRegisterCompliantActions rejects bad narration and accepts clean one
    let attempts = 0;
    const result = await generateRegisterCompliantActions(
      async () => {
        attempts += 1;
        if (attempts === 1) {
          return [{ id: 'a1', type: 'speech' as const, text: badNarration[0]! }];
        }
        return [{ id: 'a2', type: 'speech' as const, text: cleanNarration[0]! }];
      },
      policy,
      { title: 'تكوّن الأوزون', outlineId: 'scene_7' },
      undefined,
      undefined,
      undefined,
      undefined,
      { canvasText },
    );
    expect(attempts).toBe(2);
    expect(result[0]?.text).not.toContain('أو اثنين');
    expect(result[0]?.text).not.toContain('أو ثلاثة');
    expect(result[0]?.text).not.toContain('، أو.');

    // v12 narration rules are completely unchanged (no ARABIC_O_CHEMICAL_SYMBOL check)
    expect(validateSpeechRegister(badNarration, policy)).toEqual([]);
  });
});
