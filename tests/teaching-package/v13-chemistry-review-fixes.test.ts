import { describe, expect, it } from 'vitest';
import type { SceneOutline } from '@/lib/types/generation';
import type { CoverageBookStructure } from '@/lib/server/teaching-package/book-coverage';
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
});
