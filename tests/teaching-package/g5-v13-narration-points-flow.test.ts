import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SceneOutline } from '@openmaic/generation';
import type {
  ClassroomPersistenceSink,
  GenerateClassroomInput,
  GenerationCorrectionOptions,
} from '@/lib/server/classroom-generation';
import { isLessonBudgetModel } from '@/lib/server/teaching-package/book-coverage';
import {
  diagnoseCandidateOutlines,
  diagnosisContextFromCheckpoint,
  GenerationCorrectionRequiredError,
} from '@/lib/server/teaching-package/outline-correction';
import { extractBookFacts } from '@/lib/server/teaching-package/book-fact-coverage';
import { runLessonBudgetNarrationTrimPass } from '@/lib/server/teaching-package/lesson-budget';

const mocks = vi.hoisted(() => ({
  resolveModel: vi.fn(),
  isProviderKeyRequired: vi.fn(),
  callLLM: vi.fn(),
  generateSceneContent: vi.fn(),
  generateSceneActions: vi.fn(),
  createSceneWithActions: vi.fn(),
  generateMediaForClassroom: vi.fn(),
  replaceMediaPlaceholders: vi.fn(),
  generateTTSForClassroom: vi.fn(),
}));

vi.mock('@/lib/server/resolve-model', () => ({ resolveModel: mocks.resolveModel }));
vi.mock('@/lib/ai/providers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ai/providers')>()),
  isProviderKeyRequired: mocks.isProviderKeyRequired,
}));
vi.mock('@/lib/ai/llm', () => ({ callLLM: mocks.callLLM }));
// Keep real `generateSceneOutlinesFromRequirements` and `analyzeOutlines` from `@openmaic/generation`.
vi.mock('@openmaic/generation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@openmaic/generation')>()),
  generateSceneContent: mocks.generateSceneContent,
  generateSceneActions: mocks.generateSceneActions,
}));
vi.mock('@/lib/server/scene-generation', () => ({
  createSceneWithActions: mocks.createSceneWithActions,
}));
vi.mock('@/lib/server/classroom-media-generation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/classroom-media-generation')>()),
  generateMediaForClassroom: mocks.generateMediaForClassroom,
  replaceMediaPlaceholders: mocks.replaceMediaPlaceholders,
  generateTTSForClassroom: mocks.generateTTSForClassroom,
}));
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const NARRATION_POINT = 'توضح المعلمة سبب ارتفاع الضغط عند التسخين بمثال من الحياة اليومية.';

const RAW_OUTLINE_RESPONSE = JSON.stringify({
  languageDirective: 'Teach in Modern Standard Arabic.',
  courseTitle: 'خواص المادة',
  outlines: [
    {
      id: 'scene_1',
      type: 'slide',
      title: 'مفهوم المادة وحالاتها',
      description: 'شرح مفهوم المادة وحالاتها الثلاث.',
      keyPoints: ['المادة كل ما له كتلة ويشغل حيزاً'],
      narrationPoints: [NARRATION_POINT],
      order: 1,
      contentRole: 'explanation',
      slideType: 'content',
      visualPlan: { mode: 'omitted', omissionReason: 'Text definition only.' },
    },
  ],
});

function makeSink(): ClassroomPersistenceSink {
  return {
    reserve: async (buildStage) => ({ id: 'stage-test-1', stage: buildStage('stage-test-1') }),
    persist: async ({ id, stage, scenes }) => ({
      id,
      url: '',
      stage,
      scenes,
      createdAt: '2026-11-29T00:00:00.000Z',
    }),
    release: async () => {},
  };
}

async function runGenerate(
  input: Partial<GenerateClassroomInput>,
  correction?: GenerationCorrectionOptions,
) {
  const { generateClassroom } = await import('@/lib/server/classroom-generation');
  return generateClassroom(
    { requirement: 'اشرح درس خواص المادة', ...input },
    {
      baseUrl: '',
      persistence: makeSink(),
      ...(correction ? { correction } : {}),
    },
  );
}

describe('g5.v13 narrationPoints real outline-generation and correction path', () => {
  beforeEach(() => {
    for (const fn of Object.values(mocks)) fn.mockReset();
    mocks.resolveModel.mockResolvedValue({
      model: { id: 'fake-model' },
      modelInfo: {},
      modelString: 'test:fake',
      providerId: 'test',
      apiKey: '',
    });
    mocks.isProviderKeyRequired.mockReturnValue(false);
    mocks.callLLM.mockResolvedValue({ text: RAW_OUTLINE_RESPONSE });
    mocks.generateSceneContent.mockResolvedValue({ elements: [], remark: 'ok' });
    mocks.generateSceneActions.mockResolvedValue([
      { id: 'act-1', type: 'speech', text: 'المادة كل ما له كتلة.' },
    ]);
    mocks.createSceneWithActions.mockImplementation((sceneOutline, content, actions, api) => {
      const sceneResult = api.scene.create({
        type: sceneOutline.type,
        title: sceneOutline.title,
        order: sceneOutline.order,
        outlineId: sceneOutline.id,
        content: {
          type: 'slide',
          canvas: {
            id: 'c1',
            viewportSize: 1000,
            viewportRatio: 0.5625,
            elements: content.elements,
          },
        },
        actions,
      });
      return sceneResult.success ? (sceneResult.data ?? null) : null;
    });
    mocks.generateMediaForClassroom.mockResolvedValue({
      generatedImages: [],
      generatedVideos: [],
    });
    mocks.replaceMediaPlaceholders.mockImplementation((scenes: unknown) => scenes);
    mocks.generateTTSForClassroom.mockResolvedValue({
      generatedCount: 0,
      failedCount: 0,
      sceneDurationsSeconds: new Map(),
    });
  });

  it('g5.v13: accepts narrationPoints through generateClassroom -> generateSceneOutlinesFromRequirements -> analyzeOutlines and preserves them', async () => {
    const teachingModel = { key: 'g5', version: 'g5.v13' };
    let capturedOutlines: SceneOutline[] = [];

    const result = await runGenerate(
      {
        ...(isLessonBudgetModel(teachingModel) ? { allowNarrationPoints: true } : {}),
      },
      {
        finalizeOutlines: (outlines) => {
          capturedOutlines = outlines;
          return outlines;
        },
      },
    );

    expect(result.id).toBe('stage-test-1');
    expect(capturedOutlines).toHaveLength(1);
    expect(capturedOutlines[0]?.narrationPoints).toEqual([NARRATION_POINT]);
  });

  it('g5.v12: still raises NARRATION_POINTS_NOT_ALLOWED on the exact same real path', async () => {
    const teachingModel = { key: 'g5', version: 'g5.v12' };
    let caught: unknown;

    try {
      await runGenerate(
        {
          ...(isLessonBudgetModel(teachingModel) ? { allowNarrationPoints: true } : {}),
        },
        {
          finalizeOutlines: (outlines) => outlines,
        },
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(GenerationCorrectionRequiredError);
    const err = caught as GenerationCorrectionRequiredError;
    expect(err.candidate.diagnostics.map((d) => d.code)).toContain('NARRATION_POINTS_NOT_ALLOWED');
  });

  it('resume/correction: g5.v13 checkpoint outline with narrationPoints passes outline-correction re-check and generateClassroom resumeOutlines, while g5.v12 rejects it', async () => {
    const checkpointOutline: SceneOutline = {
      id: 'scene_4',
      type: 'slide',
      title: 'حالات المادة',
      description: 'شرح حالات المادة',
      keyPoints: ['للمادة ثلاث حالات شائعة'],
      narrationPoints: [NARRATION_POINT],
      order: 1,
      contentRole: 'explanation',
      slideType: 'content',
      visualPlan: { mode: 'omitted', omissionReason: 'Text definition only.' },
    };
    const checkpoint = {
      phase: 'outline' as const,
      sourceRefs: {
        flowDigest: 'digest',
        requestDigest: null,
        generationRun: 1,
        sourceKind: 'kafuo_normalized' as const,
        contentResourceId: 'res-1',
        measuredSha256: 'abc',
        contentUnitIds: null,
        essentialContentUnitIds: null,
        coverageGapUnitIds: [],
        contentUnits: [],
        visualVerdicts: { approved: [], withheld: [] },
        sourceImages: [],
      },
    };

    const v13Context = diagnosisContextFromCheckpoint(checkpoint, [], false, undefined, {
      key: 'g5',
      version: 'g5.v13',
    });
    const v13Diagnosis = diagnoseCandidateOutlines([checkpointOutline], v13Context);
    expect(v13Diagnosis.blocking.map((d) => d.code)).not.toContain('NARRATION_POINTS_NOT_ALLOWED');
    expect(v13Diagnosis.outlines[0]?.narrationPoints).toEqual([NARRATION_POINT]);

    const v12Context = diagnosisContextFromCheckpoint(checkpoint, [], false, undefined, {
      key: 'g5',
      version: 'g5.v12',
    });
    const v12Diagnosis = diagnoseCandidateOutlines([checkpointOutline], v12Context);
    expect(v12Diagnosis.blocking.map((d) => d.code)).toContain('NARRATION_POINTS_NOT_ALLOWED');

    // Also verify generateClassroom's resumeOutlines analysis site.
    let resumedOutlines: SceneOutline[] = [];
    const resumed = await runGenerate(
      { allowNarrationPoints: true },
      {
        resumeOutlines: {
          outlines: [checkpointOutline],
          languageDirective: 'Teach in Modern Standard Arabic.',
          courseTitle: 'خواص المادة',
        },
        finalizeOutlines: (outlines) => {
          resumedOutlines = outlines;
          return outlines;
        },
      },
    );
    expect(resumed.id).toBe('stage-test-1');
    expect(resumedOutlines[0]?.narrationPoints).toEqual([NARRATION_POINT]);
  });

  it('Part A: real postNarrationTrim path passes a function aiCall through generateRegisterCompliantActions, accepts valid trim, and keeps original when fact lost or register fails', async () => {
    const unitText = 'الكمية الطبيعية لغاز الأوزون هي 300 دوبسون (DU).';
    const factUnits = [
      {
        unit: {
          contentUnitId: 'u-ozone',
          kind: 'concept',
          element: 'key_concept' as const,
          required: true,
          partIndex: 0,
        },
        facts: extractBookFacts(unitText),
      },
    ];
    const longArabicSpeech =
      'خلّينا نشوف الحين كيف نقيس غاز الأوزون، الكمية الطبيعية في الجو تبلغ 300 دوبسون (DU) يعني هذا المعدل الطبيعي عشان نعرف التوازن ' +
      // Over 20 min at 135 words a minute (owner, 2 Dec 2026; was 2,450 at 120).
      Array.from({ length: 2750 }, (_, i) => `كلمة${i}`).join(' ') +
      '.';
    const ozoneOutline: SceneOutline = {
      id: 'scene_1',
      type: 'slide',
      order: 1,
      title: 'قياس غاز الأوزون',
      description: 'شرح قياس الأوزون',
      keyPoints: ['قياس غاز الأوزون في الجو'],
      narrationPoints: ['الكمية الطبيعية لغاز الأوزون 300 دوبسون (DU)'],
      sourceContentUnitIds: ['u-ozone'],
      contentRole: 'explanation',
      slideType: 'content',
      visualPlan: { mode: 'omitted', omissionReason: 'Text definition only.' },
    };

    const runTrimCase = async (trimSpeechText: string) => {
      mocks.generateSceneActions.mockReset();
      let trimCalls = 0;
      mocks.generateSceneActions.mockImplementation(
        async (
          _outline: unknown,
          _content: unknown,
          _aiCall: unknown,
          opts?: { correctiveContext?: string },
        ) => {
          if (opts?.correctiveContext?.includes("Shorten this slide's narration")) {
            trimCalls += 1;
            return [{ id: 'act-trim', type: 'speech', text: trimSpeechText }];
          }
          return [{ id: 'act-orig', type: 'speech', text: longArabicSpeech }];
        },
      );
      let trimResult: Awaited<ReturnType<typeof runLessonBudgetNarrationTrimPass>> | undefined;
      const { generateClassroom } = await import('@/lib/server/classroom-generation');
      const res = await generateClassroom(
        {
          requirement: 'اشرح درس الأوزون',
          language: 'ar',
          subjectCode: 'chemistry',
          allowNarrationPoints: true,
        },
        {
          baseUrl: '',
          persistence: makeSink(),
          correction: {
            resumeOutlines: {
              outlines: [ozoneOutline],
              languageDirective: 'Teach in Modern Standard Arabic.',
              courseTitle: 'الأوزون',
            },
            finalizeOutlines: (outlines) => outlines,
          },
          postNarrationTrim: async ({ scenes, outlines, regenerateNarration }) => {
            trimResult = await runLessonBudgetNarrationTrimPass({
              scenes,
              outlines,
              factUnits,
              regenerateNarration,
            });
          },
        },
      );
      return { res, trimResult, trimCalls };
    };

    // 1. Valid Saudi-white-spoken trim preserving 300 دوبسون (DU) -> accepted, aiCall is a function.
    const accepted = await runTrimCase(
      'الحين خلّينا نشوف كيف نقيس غاز الأوزون، يعني الكمية الطبيعية في الجو هي 300 دوبسون (DU) عشان نعرف المعدل.',
    );
    expect(accepted.trimResult?.ran).toBe(true);
    expect(accepted.trimResult?.trimmedSceneIds).toHaveLength(1);
    expect(accepted.trimCalls).toBeGreaterThanOrEqual(1);
    const trimCall = mocks.generateSceneActions.mock.calls.find((call) =>
      (call[3] as { correctiveContext?: string } | undefined)?.correctiveContext?.includes(
        "Shorten this slide's narration",
      ),
    );
    expect(trimCall).toBeDefined();
    expect(typeof trimCall![2]).toBe('function');
    expect((accepted.res.scenes[0]?.actions?.[0] as { text?: string })?.text).toContain(
      '300 دوبسون (DU)',
    );
    expect((accepted.res.scenes[0]?.actions?.[0] as { text?: string })?.text?.length).toBeLessThan(
      300,
    );

    // 2. Saudi-white-spoken trim dropping 300 دوبسون (DU) -> rejected by trimPreservesPlannedFacts, original kept.
    const factLost = await runTrimCase(
      'الحين خلّينا نشوف كيف طبقة الأوزون مهمة جداً عشان تحمي الأرض من الأشعة.',
    );
    expect(factLost.trimResult?.ran).toBe(true);
    expect(factLost.trimResult?.trimmedSceneIds).toEqual([]);
    expect(factLost.trimResult?.rejectedSceneIds).toHaveLength(1);
    expect((factLost.res.scenes[0]?.actions?.[0] as { text?: string })?.text).toBe(
      longArabicSpeech,
    );

    // 3. Register validator failure (pure MSA in saudi-white-spoken chemistry lesson) ->
    // generateRegisterCompliantActions rejects it and original narration is kept.
    // Experiment C5.10 (owner, 2 Dec 2026): the register check judges 40 Arabic words and
    // up, so this pure-MSA trim gained one formal clause; what it tests is unchanged.
    const registerFailed = await runTrimCase(
      'إن الكمية الطبيعية لغاز الأوزون في الغلاف الجوي تبلغ 300 دوبسون (DU)، حيث يقوم هذا الغاز بحماية الكائنات الحية من الأشعة فوق البنفسجية الضارة الصادرة عن الشمس، ولذلك فإن الحفاظ على توازنه أمر بالغ الأهمية للبيئة، كما تجدر الإشارة إلى أن العلماء يرصدون تركيزه بصورة دورية في مختلف المناطق.',
    );
    expect(registerFailed.trimResult?.ran).toBe(true);
    expect(registerFailed.trimResult?.trimmedSceneIds).toEqual([]);
    expect(registerFailed.trimResult?.rejectedSceneIds).toHaveLength(1);
    expect((registerFailed.res.scenes[0]?.actions?.[0] as { text?: string })?.text).toBe(
      longArabicSpeech,
    );
  });
});
