import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ClassroomPersistenceSink } from '@/lib/server/classroom-generation';

/**
 * GT-07 (audit PA-01 / VIX-10): the native visual fallback of a governed run re-writes a
 * slide whose planned visual was withheld. On the development Teaching Model (g5.v16) its
 * content and narration calls must carry the SAME governed context as the slide's normal
 * generation (Flow, resolved Skills, source boundary, the plan's live intents, MATH
 * narration independence, the development verbs); on a pinned version (g5.v15) they keep
 * today's inputs exactly (pinned prompts byte-identical).
 *
 * Caller level: the real `generateClassroom` runs; only the model boundary is stubbed
 * (outline, content and action generators capture the options they receive).
 */

const mocks = vi.hoisted(() => ({
  resolveModel: vi.fn(),
  isProviderKeyRequired: vi.fn(),
  generateSceneOutlinesFromRequirements: vi.fn(),
  generateSceneContent: vi.fn(),
  generateSceneActions: vi.fn(),
  generateMediaForClassroom: vi.fn(),
  replaceMediaPlaceholders: vi.fn(),
  generateTTSForClassroom: vi.fn(),
  callLLM: vi.fn(),
}));

vi.mock('@/lib/server/resolve-model', () => ({ resolveModel: mocks.resolveModel }));
vi.mock('@/lib/ai/providers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ai/providers')>()),
  isProviderKeyRequired: mocks.isProviderKeyRequired,
}));
vi.mock('@/lib/ai/llm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ai/llm')>()),
  callLLM: mocks.callLLM,
}));
vi.mock('@openmaic/generation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@openmaic/generation')>()),
  generateSceneOutlinesFromRequirements: mocks.generateSceneOutlinesFromRequirements,
  generateSceneContent: mocks.generateSceneContent,
  generateSceneActions: mocks.generateSceneActions,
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

const STAGE_ID = 'stage-gt07';

const sink = (): ClassroomPersistenceSink => ({
  reserve: async (buildStage) => ({ id: STAGE_ID, stage: buildStage(STAGE_ID) }),
  persist: async ({ id, stage, scenes }) => ({
    id,
    url: '',
    stage,
    scenes,
    createdAt: '2026-12-05T00:00:00.000Z',
  }),
  release: async () => {},
});

const FEYNMAN = { skillId: 'feynman-learning', version: 'v1' };
const flow = [
  {
    stage: 'lesson_introduction',
    instructions: 'Open the lesson.',
    skillPolicy: { required: [], preferred: [], allowed: [FEYNMAN], combinationRestrictions: [] },
  },
  {
    stage: 'outcome_teaching_cards',
    instructions: 'Teach the idea with its visual.',
    skillPolicy: { required: [], preferred: [], allowed: [FEYNMAN], combinationRestrictions: [] },
  },
];

const outlines = [
  {
    id: 'g1',
    type: 'slide' as const,
    slideType: 'content' as const,
    contentRole: 'example' as const,
    title: 'Opening',
    description: 'Open the lesson. [open Q1: why do slopes differ?]',
    keyPoints: ['Goal'],
    sourceContentUnitIds: ['u1'],
    order: 1,
    teachingStage: { key: 'lesson_introduction', flowIndex: 0 },
    teachingSkills: { classification: 'instructional' as const, primary: FEYNMAN, supporting: [] },
  },
  {
    id: 'g2',
    type: 'slide' as const,
    slideType: 'content' as const,
    contentRole: 'example' as const,
    title: 'Slope picture',
    description: 'Show the slope picture. [resolve Q1] [thread T1: the stairs]',
    keyPoints: ['Slope is rise over run'],
    sourceContentUnitIds: ['u1'],
    order: 2,
    visualPlan: { mode: 'image' as const },
    teachingStage: { key: 'outcome_teaching_cards', flowIndex: 1 },
    teachingSkills: { classification: 'instructional' as const, primary: FEYNMAN, supporting: [] },
  },
];

const text = (content: string, top: number) => ({
  type: 'text',
  content,
  left: 100,
  top,
  width: 600,
  height: 60,
});
const shape = (top: number) => ({
  type: 'shape',
  left: 100,
  top,
  width: 100,
  height: 60,
  path: 'M 0 0 L 1 0 L 1 1 Z',
  viewBox: [1, 1],
  fill: '#123456',
});

type Options = Record<string, unknown>;

async function run(
  version: string,
  speechOf: (call: number) => string = () => 'A governed narration.',
  extra: {
    input?: Record<string, unknown>;
    options?: Record<string, unknown>;
    /** Called with each narration call's options (1-based call number). */
    onActions?: (call: number, options: Options) => void;
  } = {},
) {
  const contentOptions: Array<{ outlineId: string; options: Options }> = [];
  const actionOptions: Array<{ outlineId: string; options: Options }> = [];
  mocks.generateSceneOutlinesFromRequirements.mockResolvedValue({
    success: true,
    data: { languageDirective: 'English.', outlines },
  });
  mocks.generateSceneContent.mockImplementation(
    async (
      outline: { id: string; visualPlan?: { mode: string } },
      _call: unknown,
      options: Options,
    ) => {
      contentOptions.push({ outlineId: outline.id, options });
      if (outline.id !== 'g2')
        return { elements: [text('Opening body', 100)], background: undefined };
      if (options.editDirective) {
        // The native re-write: three native shapes replace the withheld picture.
        return { elements: [text('Slope body', 100), shape(200), shape(300), shape(400)] };
      }
      return {
        elements: [
          text('Slope body', 100),
          { type: 'image', src: 'gen_img_1', left: 100, top: 200, width: 400, height: 300 },
        ],
      };
    },
  );
  mocks.generateSceneActions.mockImplementation(
    async (outline: { id: string }, _content: unknown, _call: unknown, options: Options) => {
      actionOptions.push({ outlineId: outline.id, options });
      extra.onActions?.(actionOptions.length, options);
      return [
        { id: `sp_${actionOptions.length}`, type: 'speech', text: speechOf(actionOptions.length) },
      ];
    },
  );
  const { generateClassroom } = await import('@/lib/server/classroom-generation');
  const result = await generateClassroom(
    {
      requirement: 'GT-07 run',
      pdfContent: { text: 'pdf body', images: [] },
      teachingFlow: flow,
      subjectCode: 'MATH',
      sourceUnits: [{ id: 'u1', contentRevisionId: '1', text: 'Slope is rise over run.' }],
      governed: {
        contract: 'kafuo.teaching-skills.v1',
        teachingModel: { key: 'g5', version },
        flow,
      },
      ...extra.input,
    } as never,
    { baseUrl: '', persistence: sink(), ...extra.options },
  );
  return { contentOptions, actionOptions, result };
}

beforeEach(() => {
  vi.unstubAllEnvs();
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.resolveModel.mockResolvedValue({
    model: { id: 'language-model' },
    modelInfo: { capabilities: { vision: true } },
    modelString: 'vision-model',
    providerId: 'test',
    apiKey: '',
  });
  mocks.isProviderKeyRequired.mockReturnValue(false);
  mocks.generateMediaForClassroom.mockResolvedValue({});
  mocks.replaceMediaPlaceholders.mockImplementation(() => undefined);
  mocks.generateTTSForClassroom.mockResolvedValue(undefined);
});

/** The governed inputs a narration call must carry (identity of the values, not prompts). */
function governedView(options: Options) {
  const ctx = options.ctx as Record<string, unknown> | undefined;
  return {
    flowContext: options.flowContext,
    resolvedSkills: options.resolvedSkills,
    sourceUnits: options.sourceUnits,
    developmentActions: options.developmentActions,
    pageIndex: ctx?.pageIndex,
    totalPages: ctx?.totalPages,
    liveIntents: ctx?.liveIntents,
    previousSpeeches: ctx?.previousSpeeches,
    spokenLanguagePolicy: options.spokenLanguagePolicy,
    sacredText: options.sacredText,
    bookPartOpener: options.bookPartOpener,
  };
}

describe('GT-07 native visual fallback: the same governed context as normal generation', () => {
  it('g5.v16: the native content and narration carry Flow, Skills, source, live intents and MATH independence', async () => {
    const { contentOptions, actionOptions } = await run('g5.v16');
    const g2Content = contentOptions.filter((entry) => entry.outlineId === 'g2');
    expect(g2Content).toHaveLength(2);
    const [normalContent, nativeContent] = g2Content.map((entry) => entry.options);
    expect(nativeContent!.editDirective).toBeTruthy();
    for (const key of ['flowContext', 'resolvedSkills', 'sourceUnits'] as const) {
      expect(nativeContent![key], key).toEqual(normalContent![key]);
      expect(nativeContent![key], key).toBeTruthy();
    }
    const g2Actions = actionOptions.filter((entry) => entry.outlineId === 'g2');
    expect(g2Actions).toHaveLength(2);
    const [normal, native] = g2Actions.map((entry) => entry.options);
    expect(governedView(native!)).toEqual(governedView(normal!));
    expect(governedView(native!).flowContext).toBeTruthy();
    expect(governedView(native!).liveIntents).toEqual({
      open: [{ id: 'Q1', label: 'why do slopes differ?', openedOnPage: 1 }],
      resolvesHere: ['Q1'],
      threadsHere: [{ id: 'T1', label: 'the stairs' }],
    });
    // MATH narration independence: no earlier narration in the native call either.
    expect(governedView(native!).previousSpeeches).toEqual([]);
  });

  it('g5.v15 (pinned): the native calls keep exactly today’s inputs', async () => {
    const { contentOptions, actionOptions } = await run('g5.v15');
    const nativeContent = contentOptions.filter((entry) => entry.outlineId === 'g2')[1]!.options;
    expect(Object.keys(nativeContent).sort()).toEqual(
      [
        'agents',
        'baselineContent',
        'editDirective',
        'languageDirective',
        'onVisualIssue',
        'bookPartOpener',
        'textDirection',
      ]
        .filter((key) => key in nativeContent)
        .sort(),
    );
    expect(nativeContent).not.toHaveProperty('flowContext');
    expect(nativeContent).not.toHaveProperty('resolvedSkills');
    const native = actionOptions.filter((entry) => entry.outlineId === 'g2')[1]!.options;
    expect(native).not.toHaveProperty('flowContext');
    expect(native).not.toHaveProperty('resolvedSkills');
    expect(native).not.toHaveProperty('ctx');
  });

  it('g5.v16 repair: a native re-narration that drops the slide’s tagged question or thread is marked', async () => {
    // Call 2 is the slide's normal narration; call 3 its native re-narration.
    const { result } = await run('g5.v16', (call) =>
      call === 2 ? 'Remember: why do slopes differ? Climb the stairs.' : 'A governed narration.',
    );
    const repaired = (
      result.scenes as Array<{ outlineId?: string; generationIssues?: unknown[] }>
    ).find((scene) => scene.outlineId === 'g2')!;
    expect(repaired.generationIssues).toContainEqual(
      expect.objectContaining({ code: 'INTENT_DROPPED' }),
    );
    const kept = await run('g5.v16', (call) =>
      call >= 2 ? 'Remember: why do slopes differ? Climb the stairs.' : 'A governed narration.',
    );
    const fine = (
      kept.result.scenes as Array<{
        outlineId?: string;
        generationIssues?: Array<{ code: string }>;
      }>
    ).find((scene) => scene.outlineId === 'g2')!;
    expect((fine.generationIssues ?? []).map((issue) => issue.code)).not.toContain(
      'INTENT_DROPPED',
    );
  });
});

describe('GT-07 challenge 2: the native fallback closes its remaining option gaps', () => {
  const EXTRA_INPUT = {
    // A non-Arabic lesson carries a spoken-script option, so the opener line shows.
    language: 'en',
    prohibitedWidgetTypes: ['game'],
    bookGroundedQuestions: { checkUnitIds: ['u1'] },
  };
  const REPORT = {
    category: 'factual_error',
    suspectedContent: 'x',
    proposedCorrection: 'y',
    explanation: 'z',
  };
  type SceneOut = { id: string; outlineId?: string; generationIssues?: Array<{ code: string }> };

  it('g5.v16: the opener line, the report and fallback callbacks, the widget ban and book-grounded questions', async () => {
    const { contentOptions, actionOptions } = await run('g5.v16', undefined, {
      input: EXTRA_INPUT,
    });
    const [normalContent, nativeContent] = contentOptions
      .filter((entry) => entry.outlineId === 'g2')
      .map((entry) => entry.options);
    for (const key of ['prohibitedWidgetTypes', 'bookGroundedQuestions'] as const) {
      expect(nativeContent![key], key).toEqual(normalContent![key]);
      expect(nativeContent![key], key).toBeTruthy();
    }
    const [normal, native] = actionOptions
      .filter((entry) => entry.outlineId === 'g2')
      .map((entry) => entry.options);
    // v16 MATH keeps its opener line (independent narration).
    expect(native!.spokenScript).toEqual(normal!.spokenScript);
    expect((native!.spokenScript as { pageOpeners?: boolean }).pageOpeners).toBe(true);
    expect(typeof native!.onScientificIssueReports).toBe('function');
    expect(typeof native!.onFallback).toBe('function');
  });

  it('g5.v16: the native narration’s reports become the scene’s; a native fallback is marked and keeps none', async () => {
    const reported = await run('g5.v16', undefined, {
      onActions: (call, options) => {
        if (call === 3) {
          (options.onScientificIssueReports as (reports: unknown[]) => void)([REPORT]);
        }
      },
    });
    const g2 = (reported.result.scenes as SceneOut[]).find((scene) => scene.outlineId === 'g2')!;
    expect(
      (reported.result as { scientificIssueReports?: Record<string, unknown[]> })
        .scientificIssueReports?.[g2.id],
    ).toEqual([REPORT]);
    const fellBack = await run('g5.v16', undefined, {
      onActions: (call, options) => {
        if (call === 2) {
          (options.onScientificIssueReports as (reports: unknown[]) => void)([REPORT]);
        }
        if (call === 3) (options.onFallback as (info: { code: string }) => void)({ code: 'X' });
      },
    });
    const kept = (fellBack.result.scenes as SceneOut[]).find((scene) => scene.outlineId === 'g2')!;
    expect((kept.generationIssues ?? []).map((issue) => issue.code)).toContain(
      'GOVERNED_ACTION_GENERATION_FAILED',
    );
    // The normal narration's report described the narration the repair replaced.
    expect(
      (fellBack.result as { scientificIssueReports?: Record<string, unknown[]> })
        .scientificIssueReports?.[kept.id],
    ).toBeUndefined();
  });

  it('g5.v15 (pinned): none of them reach the native calls', async () => {
    const { contentOptions, actionOptions } = await run('g5.v15', undefined, {
      input: EXTRA_INPUT,
    });
    const nativeContent = contentOptions.filter((entry) => entry.outlineId === 'g2')[1]!.options;
    expect(nativeContent).not.toHaveProperty('prohibitedWidgetTypes');
    expect(nativeContent).not.toHaveProperty('bookGroundedQuestions');
    const native = actionOptions.filter((entry) => entry.outlineId === 'g2')[1]!.options;
    expect((native.spokenScript as { pageOpeners?: boolean }).pageOpeners).toBeUndefined();
    expect(native).not.toHaveProperty('onScientificIssueReports');
    expect(native).not.toHaveProperty('onFallback');
  });

  /** A resumed run that keeps both Scenes: g2's planned picture is unmapped, no saved context. */
  async function resumed(subjectCode: string) {
    const canvas = (elements: unknown[]) => ({
      id: 'c',
      viewportSize: 1000,
      viewportRatio: 0.5625,
      elements,
      background: { type: 'solid', color: '#ffffff' },
    });
    const kept = [
      {
        id: 'sc1',
        stageId: STAGE_ID,
        type: 'slide',
        title: 'Opening',
        order: 1,
        outlineId: 'g1',
        content: { type: 'slide', canvas: canvas([{ id: 't1', ...text('Opening body', 100) }]) },
        actions: [{ id: 'k1', type: 'speech', text: 'Earlier page speech.' }],
      },
      {
        id: 'sc2',
        stageId: STAGE_ID,
        type: 'slide',
        title: 'Slope picture',
        order: 2,
        outlineId: 'g2',
        content: {
          type: 'slide',
          canvas: canvas([
            { id: 't2', ...text('Slope body', 100) },
            {
              id: 'i2',
              type: 'image',
              src: 'gen_img_1',
              left: 100,
              top: 200,
              width: 400,
              height: 300,
            },
          ]),
        },
        actions: [{ id: 'k2', type: 'speech', text: 'Kept slope speech.' }],
      },
    ];
    return run('g5.v16', undefined, {
      input: { subjectCode },
      options: {
        correction: {
          resumeOutlines: { outlines, courseTitle: null, languageDirective: 'English.' },
          resumeScenes: {
            stageId: STAGE_ID,
            stage: { id: STAGE_ID, name: 'GT-07', createdAt: 1, updatedAt: 1 },
            scenes: kept,
            regenerateOutlineIds: [],
            sourceServingMapping: {},
            sourceManifest: [],
          },
        },
      },
    });
  }

  it('g5.v16 with no saved context: the run’s own narration rules (previous speech, taught so far; MATH: none and the previous page)', async () => {
    const physics = await resumed('PHYSICS');
    const physicsNative = physics.actionOptions.find((entry) => entry.outlineId === 'g2')!;
    const physicsCtx = physicsNative.options.ctx as Record<string, unknown>;
    expect(physicsCtx.previousSpeeches).toEqual(['Earlier page speech.']);
    expect((physicsCtx.taughtSoFar as Array<{ page: number }>).map((note) => note.page)).toEqual([
      1,
    ]);
    expect(physicsCtx).not.toHaveProperty('previousPage');
    const math = await resumed('MATH');
    const mathNative = math.actionOptions.find((entry) => entry.outlineId === 'g2')!;
    const mathCtx = mathNative.options.ctx as Record<string, unknown>;
    expect(mathCtx.previousSpeeches).toEqual([]);
    expect(mathCtx.previousPage).toEqual({ title: 'Opening', keyPoints: ['Goal'] });
  });
});
