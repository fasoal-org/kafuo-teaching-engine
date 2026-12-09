import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SceneOutline } from '@openmaic/generation';
import {
  generateClassroom,
  SPEECH_REGISTER_MAX_ATTEMPTS,
  type ClassroomPersistenceSink,
  type GenerateClassroomInput,
} from '@/lib/server/classroom-generation';
import { getServerPersistenceProvider } from '@/lib/persistence/server-provider';
import type { TeachingModelAttemptRow } from '@/lib/persistence/teaching-model-attempts';
import { LESSON_BUDGET_V16_TEACHING_MODEL } from '@/lib/server/teaching-package/book-coverage';
import { resolveSubjectModelPolicy } from '@/lib/server/teaching-model/resolve-policy';

const callLLM = vi.hoisted(() => vi.fn());
vi.mock('@/lib/ai/llm', () => ({ callLLM, streamLLM: vi.fn() }));
vi.mock('@/lib/ai/providers', async (original) => ({
  ...(await original<typeof import('@/lib/ai/providers')>()),
  isProviderKeyRequired: () => false,
}));
vi.mock('@/lib/server/resolve-model', async () => {
  const { getModelInfo, parseModelString } = await import('@/lib/ai/providers');
  return {
    resolveModel: async ({ modelString = 'openai:gpt-5.6-terra' }: { modelString?: string }) => {
      const { providerId, modelId } = parseModelString(modelString);
      return {
        model: { provider: providerId, modelId, modelString },
        modelInfo: getModelInfo(providerId, modelId) ?? {},
        modelString,
        providerId,
        modelId,
        apiKey: 'fixture-only',
      };
    },
  };
});

const flow: NonNullable<GenerateClassroomInput['teachingFlow']> = [
  {
    stage: 'lesson_opener',
    instructions: 'Introduce the coordinate axis.',
    scenePolicy: {
      sceneTypes: ['slide'],
      contentRoles: ['orientation'],
      cardinality: 'exactly_one',
    },
  },
  {
    stage: 'outcome_check_understanding',
    instructions: 'Check whether the learner can identify the origin.',
    scenePolicy: { sceneTypes: ['quiz'], cardinality: 'exactly_one' },
  },
  {
    stage: 'outcome_visual_explanations',
    instructions: 'Explain the positive side of the same coordinate axis.',
    scenePolicy: {
      sceneTypes: ['slide'],
      contentRoles: ['explanation'],
      cardinality: 'one_or_more',
    },
  },
];

const governed = {
  contract: 'kafuo.teaching-skills.v1',
  teachingModel: LESSON_BUDGET_V16_TEACHING_MODEL,
  flow,
} as const;

function plan(): SceneOutline[] {
  return [
    {
      id: 'axis',
      type: 'whiteboard-episode',
      order: 1,
      title: 'Coordinate axis',
      description: 'Draw a number line.',
      keyPoints: ['origin'],
      teachingRole: 'orientation',
      teachingStage: { key: flow[0]!.stage, flowIndex: 0 },
      narrationBeats: ['Introduce the origin.'],
      boardNeeds: ['Draw the axis.'],
      cameraNeeds: [],
      predecessorEpisodeIds: [],
    },
    {
      id: 'origin-check',
      type: 'quiz',
      order: 2,
      title: 'Find the origin',
      description: 'Identify the origin.',
      keyPoints: ['origin'],
      teachingStage: { key: flow[1]!.stage, flowIndex: 1 },
      quizConfig: { questionCount: 1, difficulty: 'medium', questionTypes: ['single'] },
    },
    {
      id: 'positive-side',
      type: 'whiteboard-episode',
      order: 3,
      title: 'Positive side',
      description: 'Explain positive coordinates.',
      keyPoints: ['positive side'],
      teachingRole: 'explanation',
      teachingStage: { key: flow[2]!.stage, flowIndex: 2 },
      narrationBeats: ['Show the positive side.'],
      boardNeeds: ['Use the existing axis.'],
      cameraNeeds: [],
      predecessorEpisodeIds: ['axis'],
    },
  ];
}

const independentEpisodeIds = ['grid-left', 'grid-right'];

function independentPlan(): SceneOutline[] {
  const original = plan();
  return [
    ...original.slice(0, 2),
    ...independentEpisodeIds.map((id, index) => ({
      ...original[2]!,
      id,
      title: id,
      order: index + 3,
      boardNeeds: ['Draw a separate example.'],
      predecessorEpisodeIds: [],
    })),
    { ...original[2]!, order: 5, predecessorEpisodeIds: ['axis', 'grid-right'] },
  ];
}

const firstSpeech = 'Find the origin on this line.';
const secondSpeech = 'Positive numbers sit to the right.';
function writerContent(id: string) {
  return {
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: {
      episodeId: id,
      title: id === 'axis' ? 'Coordinate axis' : 'Positive side',
      lang: 'en',
      steps: [
        {
          title: 'Observe',
          say: id === 'axis' ? firstSpeech : secondSpeech,
          sentences: [{ id: id + '-sentence', text: id === 'axis' ? firstSpeech : secondSpeech }],
          ops:
            id === 'axis'
              ? [{ op: 'line', id: 'axis-line', x1: 0, y1: 30, x2: 150, y2: 30 }]
              : [{ op: 'refer', ids: ['axis-line'] }],
        },
      ],
    },
  };
}

function fakeReply(stage: string, system: string, user: string): string {
  if (stage === 'scene-outlines-stream') {
    expect(system).toContain('# Whiteboard Lesson Planner');
    return JSON.stringify({ courseTitle: 'Coordinate axes', outlines: plan() });
  }
  if (stage === 'scene-content:quiz') {
    return JSON.stringify([
      {
        id: 'origin-question',
        type: 'single_choice',
        question: 'What marks the origin?',
        options: ['Zero', 'One'],
        answer: ['A'],
        score: 1,
      },
    ]);
  }
  if (stage === 'scene-actions') {
    if (user.includes('Episode ID: axis')) return JSON.stringify(writerContent('axis'));
    if (user.includes('Episode ID: positive-side')) {
      expect(user).toContain('axis-line');
      expect(user).toMatch(/"episodeId":\s*"axis"/);
      return JSON.stringify(writerContent('positive-side'));
    }
    return JSON.stringify([{ type: 'speech', text: 'Choose the origin on the number line.' }]);
  }
  throw new Error('Unexpected model call ' + stage);
}

describe('governed Whiteboard-Only episode pipeline', () => {
  let db: PGlite;
  let persist: ReturnType<typeof vi.fn<ClassroomPersistenceSink['persist']>>;
  let persistence: ClassroomPersistenceSink;
  let providerStages: string[];

  beforeEach(async () => {
    vi.unstubAllEnvs();
    vi.stubEnv('DATABASE_URL', 'postgres://whiteboard-pipeline-' + randomUUID());
    vi.stubEnv('ASSET_S3_BUCKET', '');
    providerStages = [];
    callLLM.mockReset();
    callLLM.mockImplementation(
      async (params: { messages: { content: string }[] }, stage: string) => {
        providerStages.push(stage);
        const usage = { inputTokens: 10, outputTokens: 10 };
        return {
          text: fakeReply(stage, params.messages[0]!.content, params.messages[1]!.content),
          finishReason: 'stop',
          usage,
          totalUsage: usage,
        };
      },
    );
    db = new PGlite();
    await db.waitReady;
    await getServerPersistenceProvider(
      process.env.DATABASE_URL!,
      () =>
        ({
          query: db.query.bind(db),
          connect: async () => ({ query: db.query.bind(db), release() {} }),
          end: () => db.close(),
        }) as never,
    );
    persist = vi.fn(async ({ id, stage, scenes }) => ({
      id,
      stage,
      scenes,
      url: '/classroom/' + id,
      createdAt: '2026-12-09T00:00:00.000Z',
    }));
    persistence = {
      reserve: async (makeStage) => ({ id: 'fixture-stage', stage: makeStage('fixture-stage') }),
      persist,
      release: vi.fn(async () => {}),
    };
  });

  afterEach(async () => {
    await db.close();
    vi.unstubAllEnvs();
  });

  async function run(
    input: Partial<GenerateClassroomInput> = {},
    correction?: Parameters<typeof generateClassroom>[1]['correction'],
  ) {
    const modelPolicy = await resolveSubjectModelPolicy('MATH');
    return generateClassroom(
      {
        requirement: 'Teach the origin and positive side of an axis.',
        language: 'en',
        subjectCode: 'MATH',
        teachingMode: 'whiteboard',
        enableTTS: false,
        teachingFlow: flow,
        governed,
        modelPolicy,
        attribution: {
          tenantId: 'tenant-fixture',
          generationAttemptId: 'attempt-fixture',
          generationRun: 1,
          learningItemType: 'lesson',
          learningItemId: 'lesson-fixture',
        },
        ...input,
      },
      { baseUrl: '', persistence, correction },
    );
  }

  async function ledger() {
    return (
      await db.query<TeachingModelAttemptRow>(
        'SELECT * FROM teaching_model_attempts ORDER BY started_at, attempt_index',
      )
    ).rows;
  }

  it('uses the native Planner and the routed Writer, with the same stored serial fold at both pool sizes', async () => {
    const observed: unknown[] = [];
    for (const concurrency of ['1', '4']) {
      vi.stubEnv('TE_SCENE_CONTENT_CONCURRENCY', concurrency);
      providerStages = [];
      await run();
      const { stage, scenes } = persist.mock.lastCall![0];
      expect(stage.teachingMode).toBe('whiteboard');
      expect(scenes.map(({ outlineId, type }) => [outlineId, type])).toEqual([
        ['axis', 'whiteboard-episode'],
        ['origin-check', 'quiz'],
        ['positive-side', 'whiteboard-episode'],
      ]);
      expect(scenes[0]?.actions).toMatchObject([{ type: 'speech', text: firstSpeech }]);
      expect(scenes[2]?.actions).toMatchObject([{ type: 'speech', text: secondSpeech }]);
      expect(providerStages.filter((name) => name === 'scene-outlines-stream')).toHaveLength(1);
      expect(providerStages.filter((name) => name === 'scene-content:quiz')).toHaveLength(1);
      expect(providerStages).not.toContain('scene-content:slide');
      const rows = await ledger();
      for (const scene of [scenes[0]!, scenes[2]!]) {
        const rowsForScene = rows.filter((row) => row.scene_id === scene.id);
        expect(rowsForScene.map((row) => row.stage)).toEqual(['scene-actions']);
      }
      expect(rows.some((row) => row.stage === 'scene-content:slide')).toBe(false);
      observed.push(
        scenes.map(({ type, outlineId, content, actions }) => ({
          type,
          outlineId,
          content,
          narration: actions?.map((action) =>
            action.type === 'speech' ? action.text : action.type,
          ),
        })),
      );
    }
    expect(observed[0]).toEqual(observed[1]);
  });

  it('keeps a retained short hold between speech actions and a separate quiz before the next Writer commit', async () => {
    const first = await run();
    const axis = first.scenes[0]!;
    axis.actions = [
      { id: 'first', type: 'speech', text: 'Find the origin.' },
      { id: 'observe', type: 'pause', purpose: 'observation', durationMs: 1200, resume: 'auto' },
      { id: 'second', type: 'speech', text: 'Look along this line.' },
    ];
    providerStages = [];
    await run(
      {},
      {
        resumeOutlines: {
          outlines: first.outlines,
          courseTitle: first.stage.name,
          languageDirective: 'Use English.',
        },
        resumeScenes: {
          stageId: first.stage.id,
          stage: first.stage,
          scenes: first.scenes,
          regenerateOutlineIds: ['positive-side'],
          sourceServingMapping: {},
          sourceManifest: [],
        },
      },
    );
    const { scenes } = persist.mock.lastCall![0];
    expect(scenes.map(({ outlineId }) => outlineId)).toEqual([
      'axis',
      'origin-check',
      'positive-side',
    ]);
    expect(scenes[0]?.actions).toEqual(axis.actions);
    expect(scenes[2]?.actions).toMatchObject([{ type: 'speech', text: secondSpeech }]);
    expect(providerStages).toEqual(['scene-actions']);
  });

  it('overlaps independent Writer calls with identical prompts and commits in plan order', async () => {
    const regularReply = callLLM.getMockImplementation()!;
    const outlines = independentPlan();
    const observations = [];
    for (const concurrency of ['1', '4']) {
      vi.stubEnv('TE_SCENE_CONTENT_CONCURRENCY', concurrency);
      const secondStarted = Promise.withResolvers<void>();
      const prompts = new Map<string, string>();
      const finished: string[] = [];
      let active = 0;
      let peak = 0;
      callLLM.mockImplementation(
        async (params: { messages: { content: string }[] }, stage: string) => {
          const base = await regularReply(params, stage);
          const user = params.messages[1]?.content ?? '';
          const id = independentEpisodeIds.find((episode) =>
            user.includes(`Episode ID: ${episode}`),
          );
          if (stage !== 'scene-actions' || !id) return base;
          prompts.set(id, user);
          active += 1;
          peak = Math.max(peak, active);
          if (id === 'grid-right') secondStarted.resolve();
          if (id === 'grid-left' && concurrency === '4') await secondStarted.promise;
          const result = writerContent(id);
          result.program.steps[0]!.ops = [
            { op: 'line', id: `${id}-line`, x1: 0, y1: 80, x2: 120, y2: 80 },
          ];
          active -= 1;
          finished.push(id);
          return { ...base, text: JSON.stringify(result) };
        },
      );

      const { scenes } = await run(
        {},
        {
          resumeOutlines: {
            outlines,
            courseTitle: 'Coordinate axes',
            languageDirective: 'Use English.',
          },
        },
      );
      expect(peak).toBe(concurrency === '1' ? 1 : 2);
      expect(finished[0]).toBe(concurrency === '1' ? 'grid-left' : 'grid-right');
      expect(scenes.map(({ outlineId }) => outlineId)).toEqual(outlines.map(({ id }) => id));
      expect(prompts.get('grid-right')).not.toContain('grid-left-line');
      const rows = await ledger();
      for (const scene of scenes.filter(({ outlineId }) =>
        independentEpisodeIds.includes(outlineId ?? ''),
      )) {
        expect(
          rows.filter(({ scene_id }) => scene_id === scene.id).map(({ stage }) => stage),
        ).toEqual(['scene-actions']);
      }
      observations.push({
        prompts: independentEpisodeIds.map((id) => prompts.get(id)),
        scenes: scenes.map(({ content }) => content),
      });
    }
    expect(observations[0]).toEqual(observations[1]);
    expect((await ledger()).some((row) => row.stage === 'scene-content:slide')).toBe(false);
  });

  it.each([
    [
      'erases shared ink',
      { op: 'erase', all: true },
      'An independent whiteboard episode tried to modify shared board objects',
    ],
    [
      'reuses a sibling drawing ID',
      { op: 'line', id: 'grid-left-line', x1: 0, y1: 80, x2: 120, y2: 80 },
      'The whiteboard episode failed its technical screen',
    ],
  ])('refuses an independent program that %s', async (_description, badOp, message) => {
    vi.stubEnv('TE_SCENE_CONTENT_CONCURRENCY', '4');
    const regularReply = callLLM.getMockImplementation()!;
    callLLM.mockImplementation(
      async (params: { messages: { content: string }[] }, stage: string) => {
        const base = await regularReply(params, stage);
        const user = params.messages[1]?.content ?? '';
        const id = independentEpisodeIds.find((episode) => user.includes(`Episode ID: ${episode}`));
        if (stage !== 'scene-actions' || !id) return base;
        const result = writerContent(id);
        const content = {
          ...result,
          program: {
            ...result.program,
            steps: [
              {
                ...result.program.steps[0]!,
                ops: [
                  id === 'grid-right'
                    ? badOp
                    : { op: 'line', id: 'grid-left-line', x1: 0, y1: 80, x2: 120, y2: 80 },
                ],
              },
            ],
          },
        };
        return { ...base, text: JSON.stringify(content) };
      },
    );

    await expect(
      run(
        {},
        {
          resumeOutlines: {
            outlines: independentPlan(),
            courseTitle: 'Coordinate axes',
            languageDirective: 'Use English.',
          },
        },
      ),
    ).rejects.toMatchObject({ code: 'SCENE_RUNTIME_UNAVAILABLE', message });
    expect(persist).not.toHaveBeenCalled();
    expect(providerStages).not.toContain('scene-content:slide');
  });

  it('refuses a malformed resumed dependency before the Writer, quiz, reservation or persistence', async () => {
    const outlines = plan();
    outlines[0]!.predecessorEpisodeIds = ['positive-side'];
    const reserve = vi.spyOn(persistence, 'reserve');
    await expect(
      run(
        {},
        {
          resumeOutlines: {
            outlines,
            courseTitle: 'Coordinate axes',
            languageDirective: 'Use English.',
          },
        },
      ),
    ).rejects.toMatchObject({ code: 'WHITEBOARD_EPISODE_DEPENDENCY_INVALID' });
    expect(providerStages).toEqual([]);
    expect(await ledger()).toEqual([]);
    expect(reserve).not.toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
  });

  it('rejects non-development Whiteboard-Only requests before any model spend', async () => {
    await expect(
      run({
        governed: {
          ...governed,
          teachingModel: { key: 'g5', version: 'g5.v15' },
        },
      }),
    ).rejects.toMatchObject({ code: 'SCENE_RUNTIME_UNAVAILABLE' });
    expect(providerStages).toEqual([]);
    expect(await ledger()).toEqual([]);
  });

  it('does not fall back to a Slide-Based scene when the Writer reply fails validation', async () => {
    const regularReply = callLLM.getMockImplementation()!;
    callLLM.mockImplementation(
      async (params: { messages: { content: string }[] }, stage: string) => {
        const result = await regularReply(params, stage);
        return stage === 'scene-actions' && params.messages[1]?.content.includes('Episode ID: axis')
          ? { ...result, text: '{"type":"whiteboard-episode","formatVersion":1}' }
          : result;
      },
    );
    await expect(run()).rejects.toMatchObject({ code: 'WHITEBOARD_WRITER_INVALID_PROGRAM' });
    expect(providerStages).not.toContain('scene-content:slide');
    expect((await ledger()).filter(({ stage }) => stage === 'scene-actions')).toHaveLength(
      SPEECH_REGISTER_MAX_ATTEMPTS,
    );
    expect(persist).not.toHaveBeenCalled();
  });
});
