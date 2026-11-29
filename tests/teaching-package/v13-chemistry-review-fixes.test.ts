import { describe, expect, it } from 'vitest';
import type { SceneOutline } from '@/lib/types/generation';
import {
  bookStructureRequirement,
  EXERCISES_MISPLACED,
  findBookCoverageDiagnostics,
  SUMMARY_DUPLICATED,
  TITLE_ONLY_SLIDE,
  type CoverageBookStructure,
} from '@/lib/server/teaching-package/book-coverage';
import {
  dropDuplicateSummarySlides,
  dropTitleOnlyTransitions,
  repairBookCoverageGaps,
} from '@/lib/server/teaching-package/book-coverage-repair';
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
        { contentUnitId: '6808', kind: 'concept', element: 'key_concept', required: true, partIndex: 2 },
        { contentUnitId: '6810', kind: 'concept', element: 'key_concept', required: true, partIndex: 3 },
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

  it('I2 (g5.v13): lesson-187 shape flags duplicate summary unit 6817 and keeps one summary slide; v12 unchanged', async () => {
    const v13Book: CoverageBookStructure = {
      templateVersionId: 'tv-1',
      rules: [],
      units: [
        { contentUnitId: '6808', kind: 'concept', element: 'key_concept', required: true, partIndex: 0 },
        { contentUnitId: '6817', kind: 'SECTION_SUMMARY', element: 'summary', required: true, partIndex: 4 },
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

    // v13 emits SUMMARY_DUPLICATED on scene_14
    const v13Diagnostics = findBookCoverageDiagnostics(plan, v13Book);
    expect(v13Diagnostics.some((d) => d.code === SUMMARY_DUPLICATED && d.outlineId === 'scene_14')).toBe(true);

    // Restructure drops the duplicate explanation slide and keeps one summary slide
    const dropped = dropDuplicateSummarySlides(plan, v13Book);
    expect(dropped.dropped).toBe(1);
    expect(dropped.outlines.map((o) => o.id)).toEqual(['scene_4', 'scene_20']);
    expect(findBookCoverageDiagnostics(dropped.outlines, v13Book).some((d) => d.code === SUMMARY_DUPLICATED)).toBe(false);

    // Full repairBookCoverageGaps runs the restructure and never inserts a second summary slide
    const repaired = await repairBookCoverageGaps(
      plan,
      v13Diagnostics,
      async () => '',
      {
        book: v13Book,
        flow: [
          { stage: 'lesson_opener', instructions: 'cover' },
          { stage: 'outcome_visual_explanations', instructions: 'teach' },
          { stage: 'lesson_summary', instructions: 'summary' },
        ],
        visuals: [],
        units: [
          { id: '6808', order: 0, role: 'concept', title: 'طبقة الأوزون', text: 'طبقة الأوزون' },
          { id: '6817', order: 1, role: 'summary', title: 'الخلاصة', text: 'خلاصة قصة مادتين' },
        ],
        language: 'ar',
        languageDirective: '',
        skillOptions: null,
        diagnose: (outlines: SceneOutline[]) => ({
          outlines,
          blocking: findBookCoverageDiagnostics(outlines, v13Book),
        }),
      },
    );
    expect(repaired.outlines.filter((o) => (o.sourceContentUnitIds ?? []).includes('6817'))).toHaveLength(1);
    expect(repaired.outlines.find((o) => o.id === 'scene_20')?.contentRole).toBe('summary');

    // v12 unchanged: does not emit SUMMARY_DUPLICATED and dropDuplicateSummarySlides is a no-op
    const v12Book: CoverageBookStructure = { ...v13Book, lessonBudget: undefined };
    expect(findBookCoverageDiagnostics(plan, v12Book).some((d) => d.code === SUMMARY_DUPLICATED)).toBe(false);
    expect(dropDuplicateSummarySlides(plan, v12Book).dropped).toBe(0);
  });

  it('I3 (g5.v13): lesson-187 shape opens exercises directly with «تمارين: …», drops title-only «تمارين», and raises no EXERCISES_MISPLACED; v12 unchanged', () => {
    const v13Book: CoverageBookStructure = {
      templateVersionId: 'tv-1',
      rules: [],
      units: [
        { contentUnitId: '6808', kind: 'concept', element: 'key_concept', required: true, partIndex: 0 },
        { contentUnitId: '6818', kind: 'EXERCISES', element: 'exercise', required: false, partIndex: 0 },
        { contentUnitId: '6817', kind: 'SECTION_SUMMARY', element: 'summary', required: true, partIndex: 0 },
      ],
      exercisePolicy: { minExercises: 1, maxExercises: 6, maxExercisesPerSlide: 3 },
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
    expect(diagsWithTitleOnly.some((d) => d.code === TITLE_ONLY_SLIDE && d.outlineId === 'scene_15')).toBe(true);

    // Dropping it prefixes the first exercise slide with «تمارين: » and raises no EXERCISES_MISPLACED
    const cleaned = dropTitleOnlyTransitions(withTitleOnly, v13Book);
    expect(cleaned.dropped).toBe(1);
    expect(cleaned.outlines.some((o) => o.id === 'scene_15')).toBe(false);
    expect(cleaned.outlines.find((o) => o.id === 'scene_16')?.title).toBe('تمارين: حل التمارين ١–٣');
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
});
