import { describe, expect, it, vi } from 'vitest';

import type { AppDocumentOutline, AppStage } from '@/lib/document-store/persistence-types';
import type { AppScene } from '@/lib/types/stage';
import {
  formatReviewEvidenceBlock,
  regenerateOneScene,
  resolveRegenerationSourceUnits,
  type ReviewEvidenceItem,
} from '@/lib/server/teaching-package/regenerate-one-scene';
import {
  createPackageReviewFixLoop,
  fixInstruction,
  reviewEvidenceOf,
} from '@/lib/server/teaching-package/package-review-fix-loop';
import { reviewSlidesOf } from '@/lib/server/teaching-package/package-review-input';
import type { StoredFinding } from '@/lib/server/teaching-package/package-review-store';
import type { SourceUnitText } from '@openmaic/generation';

const STAGE: AppStage = {
  id: 'stage-exp',
  name: 'رياضيات 12 — الدوال',
  language: 'ar',
  languageDirective: 'Teach in Arabic.',
  textDirection: 'rtl',
  createdAt: 1,
  updatedAt: 1,
} as AppStage;

const BASE_CANVAS = {
  id: 'canvas-1',
  type: 'content' as const,
  viewportSize: 1000,
  viewportRatio: 0.5625,
  theme: {
    backgroundColor: '#fafafa',
    themeColors: ['#123456'],
    fontColor: '#111111',
    fontName: 'Tajawal',
  },
};

const E02_PRE_SCENE: AppScene = {
  id: 'scene_Q0tW3aQeGI',
  stageId: STAGE.id,
  outlineId: 'scene_26',
  type: 'slide',
  title: 'مثال ٥: مجال الدالة',
  order: 5,
  sourceContentUnitIds: ['5511', '5512', '5513'],
  content: {
    type: 'slide',
    contentRole: 'worked_example',
    canvas: {
      ...BASE_CANVAS,
      elements: [
        {
          id: 't_title',
          type: 'text',
          content: '<p>مثال ٥: مجال الدالة</p>',
          left: 60,
          top: 60,
          width: 400,
          height: 60,
          rotate: 0,
          defaultFontName: 'Tajawal',
          defaultColor: '#111',
        },
        {
          id: 'l_denom',
          type: 'latex',
          latex: 'x^2 - 7x = 0',
          left: 60,
          top: 140,
          width: 300,
          height: 50,
          rotate: 0,
        },
      ],
    },
  },
  actions: [{ id: 'a1', type: 'speech', text: 'نشرح المجال.' }],
  createdAt: 1,
  updatedAt: 1,
} as unknown as AppScene;

const E02_OUTLINE: AppDocumentOutline = {
  stageId: STAGE.id,
  outlines: [
    {
      id: 'scene_26',
      type: 'slide',
      title: 'مثال ٥: مجال الدالة',
      description: 'تحديد مجال الدوال الثلاث في مثال 5.',
      keyPoints: ['x^2 - 7x != 0', 't - 5 >= 0', 'x^2 - 9 > 0'],
      order: 5,
      contentRole: 'worked_example',
      slideType: 'content',
      sourceContentUnitIds: ['5511', '5512', '5513'],
    },
  ],
} as unknown as AppDocumentOutline;

const E02_SOURCE_UNITS: SourceUnitText[] = [
  {
    id: '5511',
    title: 'مثال 5',
    text: [
      'حدّد مجال كلّ من الدوال الآتية:',
      '(a) f(x) = \\frac{2+x}{x^2-7x}',
      '(b) g(t) = \\sqrt{t-5}',
      '(c) h(x) = \\frac{1}{\\sqrt{x^2-9}}',
    ].join('\n'),
  },
  {
    id: '5512',
    title: 'الربط مع تاريخ الرياضيات',
    text: 'ليونهارد أويلر من أوائل من استخدم رمز الدالة f(x).',
  },
  {
    id: '5513',
    title: 'إرشادات للدراسة',
    text: 'استبعد قيم المتغير التي تجعل المقام صفراً أو ما تحت الجذر الزوجي سالباً.',
  },
  {
    id: '9999',
    title: 'وحدة غير مرتبطة',
    text: 'UNRELATED_UNIT_MARKER_DO_NOT_INJECT',
  },
];

const E02_FINDING: StoredFinding = {
  id: 'f13',
  targetId: 'scene_Q0tW3aQeGI',
  targetTitle: 'مثال ٥: مجال الدالة',
  targetOrder: 5,
  check: 'S6',
  severity: 'medium',
  status: 'open',
  teacherReason: null,
  bookEvidence: {
    quote: 'حدّد مجال كلّ من الدوال الآتية:\n(a f(x) = \\frac{2+x}{x^2-7x}',
    unitId: '5511',
  },
  whatIsWrong: 'تعرض الشريحة المقامات وما تحت الجذور فقط دون صيغ الدوال كاملة.',
  fixNote:
    'اعرض صيغ دوال الفروع الثلاثة كاملة في الشريحة الحالية، واحذف الإشارة إلى صورة غير معروضة.',
};

const E05_SUMMARY_SCENE: AppScene = {
  id: 'scene_HxylDEbcsi',
  stageId: STAGE.id,
  outlineId: 'scene_18',
  type: 'slide',
  title: 'خلاصة الدرس',
  order: 10,
  sourceContentUnitIds: ['6777'],
  content: {
    type: 'slide',
    contentRole: 'summary',
    canvas: {
      ...BASE_CANVAS,
      elements: [
        {
          id: 't_sum',
          type: 'text',
          content: '<p>الخاصية الكيميائية تتطلب تغيراً في التركيب</p>',
          left: 60,
          top: 60,
          width: 400,
          height: 60,
          rotate: 0,
          defaultFontName: 'Tajawal',
          defaultColor: '#111',
        },
      ],
    },
  },
  actions: [{ id: 'a1', type: 'speech', text: 'الخلاصة.' }],
  createdAt: 1,
  updatedAt: 1,
} as unknown as AppScene;

const E05_OUTLINE: AppDocumentOutline = {
  stageId: STAGE.id,
  outlines: [
    {
      id: 'scene_18',
      type: 'slide',
      title: 'خلاصة الدرس',
      description: 'خلاصة خواص المادة.',
      keyPoints: ['الخواص الفيزيائية والكيميائية'],
      order: 10,
      contentRole: 'summary',
      slideType: 'content',
      sourceContentUnitIds: ['6777'],
    },
  ],
} as unknown as AppDocumentOutline;

const E05_SOURCE_UNITS: SourceUnitText[] = [
  {
    id: '6777',
    title: 'الخلاصة',
    text: 'تصف الخواص الكيميائية قدرة المادة على الاتحاد مع المواد الأخرى أو التحول إلى مواد جديدة.',
  },
  {
    id: '6771',
    title: 'الخواص الكيميائية للمادة',
    text: 'كما أن عدم قدرة مادة على التغير إلى مادة أخرى هي أيضًا خاصية كيميائية؛ مثل الحديد في غاز النيتروجين عند درجة حرارة الغرفة.',
  },
  {
    id: '6799',
    title: 'وحدة أخرى غير مرتبطة',
    text: 'UNRELATED_CHEMISTRY_UNIT_SHOULD_NOT_APPEAR',
  },
];

function mockAiCapture(captured: Array<{ stage: string; system: string; user: string }>) {
  return (stageName: string) => async (system: string, user: string) => {
    captured.push({ stage: stageName, system, user });
    if (stageName.startsWith('scene-content')) {
      return JSON.stringify({
        elements: [
          {
            id: 't_fixed',
            type: 'text',
            content: '<p>صيغ الدوال الثلاث كاملة</p>',
            left: 60,
            top: 60,
            width: 500,
            height: 80,
            rotate: 0,
            defaultFontName: 'Tajawal',
            defaultColor: '#111',
          },
        ],
        background: { type: 'solid', color: '#ffffff' },
      });
    }
    return JSON.stringify([
      { type: 'action', name: 'spotlight', params: { elementId: 't_fixed' } },
      { type: 'text', content: 'نشرح صيغ الدوال الثلاث كاملة كما وردت في الكتاب.' },
    ]);
  };
}

describe('Variant C — Scientific Evidence Propagation in Regeneration', () => {
  it('E03 correction scopes the ratio to part b and retains the original givens for part a', async () => {
    const captured: Array<{ stage: string; system: string; user: string }> = [];
    const source = '(a) l/h = 1.8. (b) l/h = 2.1; 5 ≤ l ≤ 11.5 inches.';
    const result = await regenerateOneScene({
      scene: { ...E02_PRE_SCENE, sourceContentUnitIds: ['5527'] },
      scenes: [E02_PRE_SCENE],
      stage: STAGE,
      outlineSnapshot: E02_OUTLINE,
      instruction: 'Correct part b to [50/21, 115/21] inches. Preserve the correct part a.',
      reviewEvidence: [{ check: 'S2', unitId: '5527', quote: '(b) l/h = 2.1.' }],
      sourceUnits: [{ id: '5527', contentRevisionId: '594', text: source }],
      aiCallFor: mockAiCapture(captured),
      registerPolicy: null,
      refuseFallbackActions: true,
    });
    expect(result.ok).toBe(true);
    for (const { user } of captured) {
      expect(user).toContain(source);
      expect(user).toContain('Correct part b to [50/21, 115/21]');
      expect(user).toContain('Preserve unaffected parts, their own givens and conditions');
    }
  });

  it.each([false, true])(
    'E07/E08 scientific correction with narrationOnly=%s uses the printed caption and scoped source ahead of stale plan content',
    async (narrationOnly) => {
      const path = '/api/classroom-media/stage-exp/src_8.jpg';
      const image = {
        id: 'photo',
        type: 'image',
        src: path,
        left: 500,
        top: 100,
        width: 100,
        height: 100,
        rotate: 0,
      };
      const scene = {
        ...E02_PRE_SCENE,
        sourceContentUnitIds: ['6754'],
        content: {
          type: 'slide',
          contentRole: 'worked_example',
          canvas: { ...BASE_CANVAS, elements: [image] },
        },
      } as unknown as AppScene;
      const plan = {
        ...E02_OUTLINE,
        outlines: [
          {
            ...E02_OUTLINE.outlines[0]!,
            description:
              'Teach through a factual comparison. Draft hypothesis: purity guarantees predictable properties.',
            suggestedImageIds: ['src-8', 'src-2'],
            imagePlans: [
              {
                imageId: 'src-8',
                shows: 'STALE_MINE_IDENTITY',
                teachingPoint: 'STALE_IMAGE_INTERPRETATION',
              },
            ],
          },
        ],
        sourceVisuals: [
          {
            id: 'src-8',
            servingPath: path,
            pageNumber: 2,
            contentResourceId: '659',
            sha256: 'hash',
            mimeType: 'image/jpeg',
            figureLabel: '2-2',
            caption: 'Solid material has a definite shape.',
            sourceContentUnitIds: ['6754'],
          },
          {
            id: 'src-2',
            servingPath: '/api/classroom-media/stage-exp/src_2.jpg',
            pageNumber: 1,
            contentResourceId: '659',
            sha256: 'another-hash',
            mimeType: 'image/jpeg',
            caption: 'STALE_REMOVED_IMAGE',
          },
        ],
      } as unknown as AppDocumentOutline;
      const captured: Array<{ stage: string; system: string; user: string }> = [];
      const result = await regenerateOneScene({
        scene,
        scenes: [scene],
        stage: STAGE,
        outlineSnapshot: plan,
        instruction:
          'Keep the comparison, correct the figure attribution and remove the unsupported prediction.',
        reviewEvidence: [
          {
            check: 'S1',
            unitId: '6754',
            quote: 'Figure 2-2 illustrates shape, not a salt sample identity.',
          },
        ],
        sourceUnits: [
          {
            id: '6754',
            contentRevisionId: '636',
            text: 'The book focuses on the compositions and reactions of pure substances.',
          },
        ],
        narrationOnly,
        aiCallFor: (stage) => async (system, user) => {
          captured.push({ stage, system, user });
          return stage === 'scene-content:slide'
            ? JSON.stringify({ elements: [{ ...image, src: 'src-8' }] })
            : JSON.stringify([{ type: 'text', content: 'شرح المواد النقية.' }]);
        },
        registerPolicy: null,
        refuseFallbackActions: true,
      });
      expect(result.ok).toBe(true);
      expect(captured.map(({ stage }) => stage)).toEqual(
        narrationOnly ? ['scene-actions'] : ['scene-content:slide', 'scene-actions'],
      );
      for (const { user } of captured) {
        expect(user).toContain('Solid material has a definite shape.');
        expect(user).toContain('Figure 2-2 illustrates shape');
        expect(user).toContain('The book focuses on the compositions and reactions');
        expect(user).toContain('Teach through a factual comparison.');
        expect(user).not.toContain('STALE_MINE_IDENTITY');
        expect(user).not.toContain('STALE_IMAGE_INTERPRETATION');
        expect(user).not.toContain('STALE_REMOVED_IMAGE');
      }
      expect(captured.at(-1)!.user).toContain('[[CONTENT_UNIT id="6754" revision="636"]]');
      if (narrationOnly && result.ok) expect(result.scene.content).toEqual(scene.content);
    },
  );

  it('E02 primary regression: propagates reviewer bookEvidence and all three original functions to both scene-content and scene-actions while excluding unrelated units', async () => {
    const captured: Array<{ stage: string; system: string; user: string }> = [];
    const instruction = fixInstruction([E02_FINDING]);
    const reviewEvidence = reviewEvidenceOf([E02_FINDING]);

    const result = await regenerateOneScene({
      scene: E02_PRE_SCENE,
      scenes: [E02_PRE_SCENE],
      stage: STAGE,
      outlineSnapshot: E02_OUTLINE,
      instruction,
      reviewEvidence,
      sourceUnits: E02_SOURCE_UNITS,
      allowSummarySourceContext: true,
      aiCallFor: mockAiCapture(captured),
      registerPolicy: null,
      refuseFallbackActions: true,
    });

    expect(result.ok).toBe(true);
    const contentPrompt = captured.find((c) => c.stage === 'scene-content:slide');
    const actionsPrompt = captured.find((c) => c.stage === 'scene-actions');
    expect(contentPrompt).toBeDefined();
    expect(actionsPrompt).toBeDefined();

    // Existing fixInstruction remains intact
    expect(contentPrompt!.user).toContain(E02_FINDING.fixNote);

    // Reviewer bookEvidence reaches BOTH stages
    for (const prompt of [contentPrompt!.user, actionsPrompt!.user]) {
      expect(prompt).toContain('الدليل المصدري المعتمد من الكتاب');
      expect(prompt).toContain('\\frac{2+x}{x^2-7x}');
      // Original Content Unit 5511 with ALL THREE textbook functions reaches BOTH stages
      expect(prompt).toContain('Approved textbook source this slide teaches');
      expect(prompt).toContain('g(t) = \\sqrt{t-5}');
      expect(prompt).toContain('h(x) = \\frac{1}{\\sqrt{x^2-9}}');
      // Unrelated Content Unit 9999 is NEVER included
      expect(prompt).not.toContain('UNRELATED_UNIT_MARKER_DO_NOT_INJECT');
    }

    // Persisted sourceContentUnitIds invariant is preserved
    if (result.ok) {
      expect(result.scene.sourceContentUnitIds).toEqual(['5511', '5512', '5513']);
    }
  });

  it('E05 summary slide: propagates bookEvidence and original Content Units (cited + evidence unit) during correction, and respects role boundary when allowSummarySourceContext is false', async () => {
    const evidence: ReviewEvidenceItem[] = [
      {
        check: 'S1',
        unitId: '6771',
        quote: 'كما أن عدم قدرة مادة على التغير إلى مادة أخرى هي أيضًا خاصية كيميائية.',
      },
    ];

    const withCorrection: Array<{ stage: string; system: string; user: string }> = [];
    const res1 = await regenerateOneScene({
      scene: E05_SUMMARY_SCENE,
      scenes: [E05_SUMMARY_SCENE],
      stage: STAGE,
      outlineSnapshot: E05_OUTLINE,
      instruction: 'صحّح تعريف الخاصية الكيميائية في الخلاصة.',
      reviewEvidence: evidence,
      sourceUnits: E05_SOURCE_UNITS,
      allowSummarySourceContext: true,
      aiCallFor: mockAiCapture(withCorrection),
      registerPolicy: null,
      refuseFallbackActions: true,
    });

    expect(res1.ok).toBe(true);
    const c1 = withCorrection.find((c) => c.stage === 'scene-content:slide')!.user;
    const a1 = withCorrection.find((c) => c.stage === 'scene-actions')!.user;
    for (const prompt of [c1, a1]) {
      expect(prompt).toContain('Approved textbook source this slide teaches');
      expect(prompt).toContain('قدرة المادة على الاتحاد مع المواد الأخرى');
      expect(prompt).toContain('الحديد في غاز النيتروجين');
      expect(prompt).not.toContain('UNRELATED_CHEMISTRY_UNIT_SHOULD_NOT_APPEAR');
    }
    if (res1.ok) {
      // Evidence unit 6771 informs the prompt without mutating persisted scene citations
      expect(res1.scene.sourceContentUnitIds).toEqual(['6777']);
    }

    // Without allowSummarySourceContext (e.g. manual non-review edit on summary), summary keeps role restriction
    const withoutFlag: Array<{ stage: string; system: string; user: string }> = [];
    const res2 = await regenerateOneScene({
      scene: E05_SUMMARY_SCENE,
      scenes: [E05_SUMMARY_SCENE],
      stage: STAGE,
      outlineSnapshot: E05_OUTLINE,
      instruction: 'اختصر نص البطاقة في الخلاصة.',
      sourceUnits: E05_SOURCE_UNITS,
      aiCallFor: mockAiCapture(withoutFlag),
      registerPolicy: null,
      refuseFallbackActions: true,
    });
    expect(res2.ok).toBe(true);
    expect(withoutFlag.find((c) => c.stage === 'scene-content:slide')!.user).not.toContain(
      'Approved textbook source this slide teaches',
    );
  });

  it('handles missing/empty evidence and unavailable source units safely without inventing content', async () => {
    expect(formatReviewEvidenceBlock(undefined)).toBe('');
    expect(formatReviewEvidenceBlock([{ check: 'S1', unitId: '1', quote: '   ' }])).toBe('');

    const captured: Array<{ stage: string; system: string; user: string }> = [];
    const result = await regenerateOneScene({
      scene: E02_PRE_SCENE,
      scenes: [E02_PRE_SCENE],
      stage: STAGE,
      outlineSnapshot: E02_OUTLINE,
      instruction: 'صحّح عرض الشريحة.',
      reviewEvidence: [{ check: 'S2', unitId: 'missing-unit-404', quote: '   ' }],
      sourceUnits: [],
      aiCallFor: mockAiCapture(captured),
      registerPolicy: null,
      refuseFallbackActions: true,
    });

    expect(result.ok).toBe(true);
    const cUser = captured.find((c) => c.stage === 'scene-content:slide')!.user;
    const aUser = captured.find((c) => c.stage === 'scene-actions')!.user;
    expect(cUser).not.toContain('الدليل المصدري المعتمد من الكتاب');
    expect(cUser).not.toContain('Approved textbook source');
    expect(aUser).not.toContain('الدليل المصدري المعتمد من الكتاب');
    expect(aUser).not.toContain('Approved textbook source');
  });

  it.each([false, true])(
    'narration-only uses pinned source without modifying the canvas (legacy citations=%s)',
    async (legacy) => {
      const scene = legacy ? { ...E02_PRE_SCENE, sourceContentUnitIds: undefined } : E02_PRE_SCENE;
      const captured: Array<{ stage: string; system: string; user: string }> = [];
      const result = await regenerateOneScene({
        scene,
        scenes: [scene],
        stage: STAGE,
        outlineSnapshot: E02_OUTLINE,
        instruction: 'أعد كتابة الشرح الصوتي بوضوح.',
        narrationOnly: true,
        sourceUnits: E02_SOURCE_UNITS,
        aiCallFor: mockAiCapture(captured),
        registerPolicy: null,
        refuseFallbackActions: true,
      });

      expect(result.ok).toBe(true);
      expect(captured.some((c) => c.stage.startsWith('scene-content'))).toBe(false);
      const aUser = captured.find((c) => c.stage === 'scene-actions')!.user;
      expect(aUser).toContain('Approved textbook source this slide teaches');
      expect(aUser).toContain('f(x) = \\frac{2+x}{x^2-7x}');
      expect(aUser).not.toContain('UNRELATED_UNIT_MARKER_DO_NOT_INJECT');
      if (result.ok) {
        expect(result.scene.content).toEqual(scene.content);
        expect(result.scene.sourceContentUnitIds).toEqual(scene.sourceContentUnitIds);
      }
    },
  );

  it('resolveRegenerationSourceUnits filters strictly to original-attempt cited + evidence units and skips unavailable IDs', () => {
    const { relevantUnits, outlineForSource } = resolveRegenerationSourceUnits(
      E05_OUTLINE.outlines[0]!,
      E05_SOURCE_UNITS,
      [
        { check: 'S1', unitId: '6771', quote: 'q' },
        { check: 'S1', unitId: 'nonexistent-newer-revision-unit', quote: 'q2' },
      ],
    );
    expect(relevantUnits.map((u) => u.id)).toEqual(['6777', '6771']);
    expect(outlineForSource.sourceContentUnitIds).toEqual(['6777', '6771']);
  });

  it('package-review-fix-loop passes deduplicated reviewEvidence alongside unchanged fixInstruction to regenerateSlideScene', async () => {
    const regenerate = vi.fn().mockResolvedValue({
      status: 200,
      body: {
        regenerationId: 'tsr-1',
        scene: E02_PRE_SCENE,
        resultSceneRev: 2,
      },
    });
    const rereview = vi.fn().mockResolvedValue({
      answer: { summary: 'ok', findings: [] },
      call: { modelString: 'openai:gpt-6-sol', provider: 'openai' },
    });

    const loop = createPackageReviewFixLoop({
      regenerate: regenerate as never,
      regenerateAudio: vi.fn().mockResolvedValue({ status: 'ok' }) as never,
      restore: vi.fn() as never,
      readVersion: (async () => ({
        id: 'tpv-1',
        tenantId: 't1',
        status: 'draft',
        currentStageId: STAGE.id,
      })) as never,
      readScene: async () => ({ rev: 1, scene: E02_PRE_SCENE }),
    });

    await loop({
      pool: {} as never,
      review: {
        id: 'tpr-1',
        versionId: 'tpv-1',
        tenantId: 't1',
        stageId: STAGE.id,
        fixes: [],
      } as never,
      units: [{ id: '5511', title: 'مثال 5', role: 'WORKED_EXAMPLE', text: 'نص الكتاب' }],
      findings: [E02_FINDING],
      scenes: [E02_PRE_SCENE],
      slides: reviewSlidesOf([E02_PRE_SCENE]),
      callReviewer: rereview as never,
      heartbeat: vi.fn().mockResolvedValue(true),
      recordProgress: vi.fn().mockResolvedValue(undefined),
      now: () => 1,
    } as never);

    expect(regenerate).toHaveBeenCalledTimes(1);
    const req = regenerate.mock.calls[0]![2] as {
      instruction: string;
      reviewEvidence?: ReviewEvidenceItem[];
    };
    expect(req.instruction).toBe(fixInstruction([E02_FINDING]));
    expect(req.reviewEvidence).toEqual([
      {
        check: 'S6',
        unitId: '5511',
        quote: 'حدّد مجال كلّ من الدوال الآتية:\n(a f(x) = \\frac{2+x}{x^2-7x}',
      },
    ]);
  });
});
