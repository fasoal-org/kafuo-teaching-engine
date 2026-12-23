import { randomUUID } from 'node:crypto';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import { streamReply } from '../fixtures/whiteboard-episode/stream-reply';
import { stripContentUnitIdLabels } from '@/lib/server/teaching-package/outline-unit-labels';
import { createGuideAnswerGuard } from '@/lib/server/teaching-package/guide-answer-guard';
import {
  guideOutlinePlans,
  resolveTeacherGuide,
  injectGuideAnswers,
  withoutGuideAnswers,
} from '@/lib/server/teaching-package/guide-answers';
import { insertAttemptQuizzes } from '@/lib/server/teaching-package/attempt-quizzes';
import { readFile, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { WhiteboardWriterError, type SceneOutline } from '@openmaic/generation';
import {
  BOARD_PLAN_REASONS,
  PLACEMENT_REASONS,
} from '@/lib/server/teaching-package/whiteboard-episode/layout-engine';
import {
  generateClassroom,
  currencyConflict,
  SPEECH_REGISTER_MAX_ATTEMPTS,
  type ClassroomPersistenceSink,
  type GenerateClassroomInput,
} from '@/lib/server/classroom-generation';
import { narrationAudioFileName } from '@/lib/server/speech/narration-audio-store';
import { probeEpisodeAudioRun } from '@/lib/server/speech/episode-alignment';
import { getServerPersistenceProvider } from '@/lib/persistence/server-provider';
import {
  createEvaluationSpendState,
  withEvaluationSpendAttempt,
} from '@/lib/server/teaching-package/evaluation-spend';
import { factsDroppedByWriter } from '@/lib/server/teaching-package/book-fact-coverage';
import { LESSON_BUDGET_V16_TEACHING_MODEL } from '@/lib/server/teaching-package/book-coverage';
import { createMathPlannerAssessments } from '@/lib/server/teaching-package/math-planner-assessment';
import {
  boundQuizReferences,
  boundQuizSourceUnits,
  isConceptualFallback,
} from '@/lib/server/teaching-package/math-planner-evidence';
import { askedReference, asksConcept } from '@/lib/server/teaching-package/math-planner-identity';
import { resolveSubjectModelPolicy } from '@/lib/server/teaching-model/resolve-policy';
import { mathLesson } from '../fixtures/math-planner-lesson';
import {
  readWhiteboardLedger,
  requireWhiteboardLedger,
} from '../fixtures/whiteboard-episode/ledger-trace';

const fixture = await vi.hoisted(async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const storage = mkdtempSync(join(tmpdir(), 'whiteboard-evaluation-fixture-'));
  const previousStorage = process.env.OPENMAIC_CLASSROOMS_DIR;
  process.env.OPENMAIC_CLASSROOMS_DIR = storage;
  return { storage, previousStorage, generateTTS: vi.fn() };
});
afterAll(async () => {
  await rm(fixture.storage, { recursive: true, force: true });
  if (fixture.previousStorage === undefined) delete process.env.OPENMAIC_CLASSROOMS_DIR;
  else process.env.OPENMAIC_CLASSROOMS_DIR = fixture.previousStorage;
});
vi.mock('@/lib/audio/tts-providers', async (original) => ({
  ...(await original<typeof import('@/lib/audio/tts-providers')>()),
  generateTTS: fixture.generateTTS,
}));
vi.mock('@/lib/server/provider-config', async (original) => ({
  ...(await original<typeof import('@/lib/server/provider-config')>()),
  getServerTTSProviders: () => ({ 'openai-tts': { disabled: false } }),
  resolveTTSApiKey: () => 'fixture-voice-key',
  resolveTTSBaseUrl: () => undefined,
}));
vi.mock('@/lib/server/usage-storage', () => ({ recordGenerationUsage: vi.fn() }));

const callLLM = vi.hoisted(() => vi.fn());
vi.mock('@/lib/ai/llm', async (original) => ({
  ...(await original<typeof import('@/lib/ai/llm')>()),
  callLLM,
  streamLLM: vi.fn((params, stage, thinking) =>
    streamReply(callLLM(params, stage, undefined, thinking)),
  ),
}));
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

const ledgerScope = { tenantId: 'tenant-fixture', attemptId: 'attempt-fixture' };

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
  let generationRun: number;

  beforeEach(async () => {
    vi.unstubAllEnvs();
    vi.stubEnv('DATABASE_URL', 'postgres://whiteboard-pipeline-' + randomUUID());
    vi.stubEnv('ASSET_S3_BUCKET', '');
    providerStages = [];
    generationRun = 0;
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

  afterEach(async ({ task }) => {
    try {
      const rows = await requireWhiteboardLedger(db, ledgerScope, task.name);
      for (const row of rows) {
        expect(row).toMatchObject({
          capability: 'package_generation',
          version_id: null,
          scene_regeneration_id: null,
          scene_insertion_id: null,
        });
        expect(row.generation_run).toBeGreaterThanOrEqual(1);
        expect(row.generation_run).toBeLessThanOrEqual(generationRun);
      }
    } finally {
      await db.close();
      vi.unstubAllEnvs();
    }
  });

  async function run(
    input: Partial<GenerateClassroomInput> = {},
    correction?: Parameters<typeof generateClassroom>[1]['correction'],
    recovery?: Parameters<typeof generateClassroom>[1]['recovery'],
    retainPartialWhiteboard = false,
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
          tenantId: ledgerScope.tenantId,
          generationAttemptId: ledgerScope.attemptId,
          generationRun: ++generationRun,
          learningItemType: 'lesson',
          learningItemId: 'lesson-fixture',
        },
        ...input,
      },
      { baseUrl: '', persistence, correction, recovery, retainPartialWhiteboard },
    );
  }

  const ledger = () => readWhiteboardLedger(db);
  const modelReservationMicros = 100_000;

  async function seedSpendLimit(limitMicros: number) {
    const { primary } = await resolveSubjectModelPolicy('MATH');
    const state = createEvaluationSpendState({
      evaluationId: 'isolated-episode-fixture',
      limitMicros,
      requestBoundsMicros: {
        [JSON.stringify(['model', primary.providerId, primary.modelString])]:
          modelReservationMicros,
        [JSON.stringify(['tts', 'openai-tts', 'gpt-4o-mini-tts', 'alloy'])]: 1,
      },
    });
    await db.query(
      `INSERT INTO teaching_package_generation_attempts
         (id, tenant_id, learning_item_type, learning_item_id, kind, status,
          requested_by_actor_ref, teaching_model_key, teaching_model_version, input_snapshot, created_at)
       VALUES ($1, $2, 'lesson', 'lesson-fixture', 'initial', 'running',
               'fixture-owner', 'g5', 'v16', $3::jsonb, 0)`,
      [ledgerScope.attemptId, ledgerScope.tenantId, JSON.stringify({ evaluationSpend: state })],
    );
    // PGlite emulates one connection. Serialize BEGIN/COMMIT so concurrent fixture work
    // cannot share a transaction; the separate PostgreSQL rehearsal exercises real locking.
    let available = Promise.resolve();
    const spendPool = {
      query: db.query.bind(db),
      connect: async () => {
        const preceding = available;
        const lease = Promise.withResolvers<void>();
        available = lease.promise;
        await preceding;
        return { query: db.query.bind(db), release: () => lease.resolve() };
      },
    };
    return <T>(work: () => Promise<T>) => withEvaluationSpendAttempt(spendPool, ledgerScope, work);
  }

  async function spendState() {
    const { rows } = await db.query<{ spend: ReturnType<typeof createEvaluationSpendState> }>(
      `SELECT input_snapshot -> 'evaluationSpend' AS spend
         FROM teaching_package_generation_attempts WHERE id = $1`,
      [ledgerScope.attemptId],
    );
    return rows[0]!.spend;
  }

  it('skips both generated media adapters for a board even outside a timed worker', async () => {
    const media = await import('@/lib/server/classroom-media-generation');
    const generate = vi.spyOn(media, 'generateMediaForClassroom').mockResolvedValue({});
    try {
      const result = await run({ enableImageGeneration: true, enableVideoGeneration: true });
      expect(result.scenes.length).toBeGreaterThan(0);
      expect(generate).not.toHaveBeenCalled();
    } finally {
      generate.mockRestore();
    }
  });

  it('routes a one-episode Math answer only to its solution Writer, outside the saved plan', async () => {
    const book = {
      units: [
        { contentUnitId: '6837', element: 'try_it', kind: 'UNDERSTANDING_CHECK', required: true },
      ],
    } as const;
    const facts = { '6837': { itemLabels: ['4'], hiddenSteps: [] } };
    const guide = resolveTeacherGuide(
      {
        guideId: 'fixture',
        items: [
          {
            contentUnitId: '6837',
            label: '4',
            status: 'approved',
            answer: { type: 'number', value: 987654321 },
          },
        ],
      },
      { units: [...book.units] },
      facts,
    );
    const guard = createGuideAnswerGuard({ unitTexts: new Map() });
    const produced = await run(
      { guideAnswerGuard: guard },
      {
        finalizeOutlines(planned) {
          const native = planned.map(
            (o): SceneOutline =>
              o.id === 'positive-side'
                ? { ...o, teachingRole: 'worked_example', sourceContentUnitIds: ['6837'] }
                : o,
          );
          const plans = guideOutlinePlans(native, { units: [...book.units] }, guide, {
            facts,
            oneSlideChecks: true,
          });
          guard.usePlans(plans);
          return injectGuideAnswers(native, plans);
        },
      },
    );
    const calls = callLLM.mock.calls.filter(([params]) =>
      JSON.stringify(params.messages).includes('987654321'),
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]![1]).toBe('scene-actions');
    expect(calls[0]![0].messages[1].content).toContain('Episode ID: positive-side');
    expect(JSON.stringify(produced.outlines)).not.toContain('987654321');
  });

  it('keeps the hidden working with its own solution through a repaired Writer reply', async () => {
    const working = 'Divide both sides by -2 and flip the sign';
    const regularReply = callLLM.getMockImplementation()!;
    let broken = false;
    callLLM.mockImplementation(
      async (params: { messages: { content: string }[] }, stage: string) => {
        const result = await regularReply(params, stage);
        if (broken || !params.messages[1]!.content.includes('Episode ID: positive-side'))
          return result;
        broken = true;
        return { ...result, text: '{"type":"whiteboard-episode","formatVersion":1}' };
      },
    );
    const produced = await run(
      {},
      {
        finalizeOutlines: (planned) =>
          planned.map(
            (outline): SceneOutline =>
              outline.id === 'positive-side'
                ? { ...outline, teachingRole: 'worked_example', keyPoints: [working] }
                : outline,
          ),
      },
    );
    const written = callLLM.mock.calls.filter(
      ([params, stage]) => stage !== 'scene-outlines-stream' && params.messages.length > 0,
    );
    const shown = written.filter(([params]) => JSON.stringify(params.messages).includes(working));
    // The first reply and its repair, both for the episode that solves the task.
    expect(shown).toHaveLength(2);
    for (const [params] of shown)
      expect(params.messages[1].content).toContain('Episode ID: positive-side');
    // What is played before it, the learner's own attempt included, never holds it.
    expect(JSON.stringify(produced.scenes.slice(0, 2))).not.toContain(working);
  });

  it('finalizes sparse lesson 214 outlines and writes the dependent episode and quiz', async () => {
    const outlines = plan();
    Reflect.deleteProperty(outlines[0]!, 'description');
    Reflect.deleteProperty(outlines[1]!, 'description');
    Reflect.deleteProperty(outlines[1]!, 'keyPoints');
    Reflect.deleteProperty(outlines[2]!, 'keyPoints');
    outlines[2]!.description = '6820 | Explain positive coordinates.';
    callLLM.mockResolvedValueOnce({
      text: JSON.stringify({ courseTitle: 'Coordinate axes', outlines }),
      finishReason: 'stop',
      usage: { inputTokens: 0, outputTokens: 0 },
    });
    const finalizeOutlines = vi.fn((planned: SceneOutline[]) => {
      const cleaned = withoutGuideAnswers(stripContentUnitIdLabels(planned, ['6820']));
      expect(cleaned).toMatchObject([
        { description: '', keyPoints: ['origin'] },
        { type: 'quiz', description: '', keyPoints: [] },
        {
          description: 'Explain positive coordinates.',
          keyPoints: [],
          predecessorEpisodeIds: ['axis'],
        },
      ]);
      return insertAttemptQuizzes(cleaned, undefined);
    });
    await run({}, { finalizeOutlines });
    expect(finalizeOutlines).toHaveBeenCalledOnce();
    expect(persist.mock.lastCall![0].scenes.map((scene) => scene.outlineId)).toEqual([
      'axis',
      'origin-check',
      'positive-side',
    ]);
  });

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
      const rows = (await ledger()).filter((row) => row.generation_run === generationRun);
      for (const scene of [scenes[0]!, scenes[2]!]) {
        const rowsForScene = rows.filter((row) => row.scene_id === scene.id);
        expect(rowsForScene.map((row) => row.stage)).toEqual(['scene-actions']);
        const timing = await db.query(
          'SELECT ttft_ms,ttft_unavailable_reason FROM teaching_model_attempts WHERE id = $1',
          [rowsForScene[0]!.id],
        );
        expect(timing.rows[0]).toMatchObject({
          ttft_ms: expect.any(Number),
          ttft_unavailable_reason: null,
        });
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

  it.each(['disputed', 'unknown-step', 'invalid-choices', 'disclosure', 'playback'])(
    'keeps a %s check in the draft and finishes the dependent board without another writer call',
    async (kind) => {
      const reply = callLLM.getMockImplementation()!;
      let calls = 0;
      callLLM.mockImplementation(
        async (params: { messages: { content: string }[] }, stage: string) => {
          const result = await reply(params, stage);
          if (
            stage !== 'scene-actions' ||
            !params.messages[1]?.content.includes('Episode ID: axis')
          )
            return result;
          calls++;
          const data = JSON.parse(result.text);
          const step = data.program.steps[0];
          step.id = 'ask';
          if (kind === 'disclosure')
            step.ops.push({ op: 'write', id: 'shown', x: 400, y: 300, text: '2 + 3 = 6' });
          if (kind === 'playback') {
            step.sentences.push({ id: 'pause-speech', text: 'Pause the video.' });
            step.say = step.sentences.map((s: { text: string }) => s.text).join(' ');
          }
          data.checks = [
            {
              afterStepId: kind === 'unknown-step' ? 'foreign' : 'ask',
              seconds: 30,
              prompt: 'Calculate 2 + 3',
              answer: '6',
              ...(kind === 'invalid-choices' && { labels: ['private', 'private'], answer: 1 }),
            },
          ];
          return { ...result, text: JSON.stringify(data) };
        },
      );
      const produced = await run({}, undefined, undefined, true);
      expect(calls).toBe(1);
      expect(produced.scenes.map((scene) => scene.outlineId)).toEqual([
        'axis',
        'origin-check',
        'positive-side',
      ]);
      expect(produced.scenes[0]?.generationIssues).toContainEqual(
        expect.objectContaining({ code: 'WHITEBOARD_UNGRADED_CHECK' }),
      );
      const speech = { type: 'speech' };
      const hold = { type: 'pause', resume: 'learner' };
      expect(produced.scenes[0]?.actions).toMatchObject(
        kind === 'unknown-step' || kind === 'disclosure' ? [hold, speech] : [speech, hold],
      );
      expect(JSON.stringify(produced.scenes[0]?.actions)).not.toContain('private');
      expect(persist).toHaveBeenCalledOnce();
    },
  );

  it.each([false, true])(
    'prepares measured evaluation audio in the isolated stage with timed check %s',
    async (interactive) => {
      if (interactive) {
        const regularReply = callLLM.getMockImplementation()!;
        callLLM.mockImplementation(
          async (params: { messages: { content: string }[] }, stage: string) => {
            const result = await regularReply(params, stage);
            if (
              stage !== 'scene-actions' ||
              !params.messages[1]?.content.includes('Episode ID: axis')
            )
              return result;
            const data = JSON.parse(result.text);
            data.program.steps[0].id = 'before';
            data.program.steps.push({
              id: 'after',
              title: 'Solution',
              sentences: [{ id: 'reveal', text: 'The point is five.' }],
              ops: [],
            });
            data.checks = [
              { afterStepId: 'before', seconds: 30, prompt: 'Calculate 2 + 3', answer: '5' },
            ];
            return { ...result, text: JSON.stringify(data) };
          },
        );
      }
      // Decode an exact one-second PCM recording through the normal synthesis path.
      const clip = Buffer.alloc(44 + 16_000);
      clip.write('RIFF', 0);
      clip.writeUInt32LE(clip.length - 8, 4);
      clip.write('WAVEfmt ', 8);
      clip.writeUInt32LE(16, 16);
      clip.writeUInt16LE(1, 20);
      clip.writeUInt16LE(1, 22);
      clip.writeUInt32LE(8000, 24);
      clip.writeUInt32LE(16_000, 28);
      clip.writeUInt16LE(2, 32);
      clip.writeUInt16LE(16, 34);
      clip.write('data', 36);
      clip.writeUInt32LE(clip.length - 44, 40);
      fixture.generateTTS.mockReset().mockResolvedValue({ audio: clip, format: 'wav' });

      const unexpectedRequest = vi.fn(() =>
        Promise.reject(new Error('local fixture cannot call the network')),
      );
      vi.stubGlobal('fetch', unexpectedRequest);
      try {
        const guarded = await seedSpendLimit(100 * modelReservationMicros);
        const produced = await guarded(() => run({ enableTTS: true }));
        expect(callLLM.mock.calls[0]?.[0]).toMatchObject({
          providerOptions: { openai: { serviceTier: 'default' } },
        });
        expect(callLLM.mock.calls[0]?.[3]).toEqual({ mode: 'enabled', effort: 'low' });
        expect(produced.stage.teachingMode).toBe('whiteboard');
        const boards = produced.scenes.filter(
          (scene) => scene.content.type === 'whiteboard-episode',
        );
        expect(boards).toHaveLength(2);
        if (interactive) {
          const scene = boards[0]!;
          const { deriveNativeEpisodeProgressMetadata } =
            await import('@/lib/server/teaching-package/whiteboard-episode/progress-metadata');
          const { gradeActivityInScenes } =
            await import('@/lib/server/teaching-package/learner-activity');
          const { sceneToReviewSlide } =
            await import('@/lib/server/teaching-package/package-review-input');
          expect(scene.actions).toMatchObject([
            { type: 'speech', text: firstSpeech },
            { type: 'activity', timer: { durationMs: 30000 } },
            { type: 'speech', text: 'The point is five.' },
          ]);
          const id = scene.actions![1]!.id;
          expect(
            deriveNativeEpisodeProgressMetadata(scene, {
              stageId: scene.stageId,
              stageRevision: 1,
              submittedStageRevision: 1,
            }),
          ).toMatchObject({
            sentenceHolds: [
              {
                kind: 'activity',
                actionId: id,
                afterSentenceId: 'axis-sentence',
                release: 'verified_attempt',
              },
            ],
            firstUnverifiedSentenceId: null,
          });
          const gradingScene = {
            id: scene.id,
            type: scene.type,
            order: scene.order,
            title: scene.title,
            outlineId: scene.outlineId,
            sourceContentUnitIds: scene.sourceContentUnitIds,
            content: { type: scene.content.type },
            actions: scene.actions?.map((action) => ({ ...action })),
          };
          expect(
            gradeActivityInScenes([gradingScene], scene.id, id, '5', false).result.status,
          ).toBe('correct');
          expect(
            gradeActivityInScenes([gradingScene], scene.id, id, '4', false).result.status,
          ).toBe('incorrect');
          expect(sceneToReviewSlide(scene, undefined, boards).board?.join(' ')).toContain(id);
        }
        const root = await realpath(fixture.storage);
        for (const scene of boards) {
          const speech = scene.actions?.find((action) => action.type === 'speech');
          expect(speech?.audioId).toBeTruthy();
          const provenance = speech?.audioProvenance;
          expect(provenance?.responseFormat).toBe('wav');
          const filename = narrationAudioFileName(speech!.id, provenance!.fingerprint, 'wav');
          expect(filename).toMatch(/^[\w-]+\.wav$/);
          const file = await realpath(join(root, produced.stage.id, 'audio', filename));
          expect(file.startsWith(join(root, produced.stage.id, 'audio') + '/')).toBe(true);
          const measured = probeEpisodeAudioRun({
            bytes: await readFile(file),
            format: 'wav',
            segmentMap: speech!.audioProvenance?.episodeSegmentMap,
          });
          expect(measured?.durationMs).toBeGreaterThanOrEqual(1000);
          expect(measured?.sentences[0]).toMatchObject({ startMs: 0, source: 'segment' });
        }
        expect(fixture.generateTTS).toHaveBeenCalled();
        for (const call of fixture.generateTTS.mock.calls) {
          expect(call[2]).toMatchObject({
            route: ['tts', 'openai-tts', 'gpt-4o-mini-tts', 'alloy'],
          });
        }
        expect(providerStages.slice().sort()).toEqual(
          (await ledger()).map(({ stage }) => stage).sort(),
        );
        expect(await spendState()).toMatchObject({
          stopped: null,
          reservedMicros:
            providerStages.length * modelReservationMicros + fixture.generateTTS.mock.calls.length,
        });
        expect(unexpectedRequest).not.toHaveBeenCalled();
        expect((await ledger()).some(({ stage }) => stage === 'scene-content:slide')).toBe(false);
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it('stops the real generation entry at its cumulative cap and leaves the classroom unsaved', async () => {
    const guarded = await seedSpendLimit(modelReservationMicros);
    await expect(guarded(() => run())).rejects.toThrow();

    expect(providerStages).toEqual(['scene-outlines-stream']);
    expect(persist).not.toHaveBeenCalled();
    expect(await spendState()).toMatchObject({
      reservedMicros: modelReservationMicros,
      stopped: 'limit_exceeded',
    });
    await expect(guarded(() => run())).rejects.toMatchObject({ reason: 'limit_exceeded' });
    expect(providerStages).toHaveLength(1);
  });

  it.each([1, 2])(
    'resumes only a missing source check and requires a blind match (choice %i)',
    async (choice) => {
      const first = await run();
      const quiz = first.outlines[1]!;
      quiz.sourceContentUnitIds = ['unit'];
      quiz.checkQuizDropped = { reason: 'unverified_answer_key', sceneId: first.scenes[1]!.id };
      const original = callLLM.getMockImplementation()!;
      const calls: string[] = [];
      callLLM.mockImplementation(async (params, stage) => {
        if (stage !== 'scene-content:quiz') return original(params, stage);
        const system = params.messages[0].content;
        const usage = { inputTokens: 10, outputTokens: 10 };
        calls.push(stage);
        const text = system.includes('Blind mathematics solver')
          ? { choice, reason: 'zero is the origin', unique: true, grounded: true }
          : system.includes('Independent mathematics verifier')
            ? [{ question: 1, issues: [] }]
            : [
                {
                  id: 'derived',
                  type: 'single',
                  question: 'Which number marks the origin?',
                  options: ['Zero', 'One', 'Two', 'Three'],
                  answer: ['A'],
                  analysis: 'Zero is the origin. Positive numbers are to its right.',
                },
              ];
        return { text: JSON.stringify(text), finishReason: 'stop', usage, totalUsage: usage };
      });
      const retained = first.scenes.filter((s) => s.type !== 'quiz');
      const result = await run(
        {
          sourceUnits: [{ id: 'unit', text: 'The origin is zero.' }],
          bookGroundedQuestions: { checkUnitIds: ['unit'] },
          checkQuizKeys: { referencesOf: (o) => (o.type === 'quiz' ? [] : null) },
        },
        {
          resumeOutlines: {
            outlines: first.outlines,
            courseTitle: first.stage.name,
            languageDirective: 'Use English.',
          },
          resumeScenes: {
            stageId: first.stage.id,
            stage: first.stage,
            scenes: retained,
            regenerateOutlineIds: [],
            sourceServingMapping: {},
            sourceManifest: [],
          },
        },
      );
      expect(calls).toHaveLength(3);
      expect(result.scenes.filter((s) => s.type !== 'quiz').map((s) => s.id)).toEqual(
        retained.map((s) => s.id),
      );
      expect(result.scenes.some((s) => s.type === 'quiz')).toBe(choice === 1);
      expect(!!result.outlines[1]?.checkQuizDropped).toBe(choice !== 1);
    },
  );

  describe('Planner V3: the quiz of an objective, tied to exact book items', () => {
    const lesson = mathLesson();
    const { pools } = lesson.projection;
    const evidence = lesson.evidence;
    /** The hooks the runner hands over, on the binding the plan made for `ref`. */
    const hooks = (chosenRefs: string | readonly string[] | null) => {
      const assessments = createMathPlannerAssessments(pools);
      const records = pools.objectives.flatMap(({ records }) => records);
      const refs = [chosenRefs ?? []].flat();
      const chosen = records.filter((record) => refs.includes(record.ref));
      const quiz = plan()[1]!;
      // The plan cites the item it names. This lesson of three outlines has its own positions.
      const { teachingStage, ...unplaced } = quiz;
      const [planned] = assessments.bind([
        {
          ...unplaced,
          keyPoints: refs.length > 0 ? refs.map((ref) => `[${ref}] question`) : ['question'],
          sourceContentUnitIds:
            chosen.length > 0
              ? [...new Set(chosen.flatMap(({ unitIds }) => unitIds))]
              : ['example-1'],
          quizConfig: { ...unplaced.quizConfig!, questionCount: Math.max(refs.length, 1) },
        },
      ]);
      const bound = { ...planned!, teachingStage };
      const of = (outline: SceneOutline) => assessments.bindingOf(outline.id);
      const checkQuizKeys: GenerateClassroomInput['checkQuizKeys'] = {
        referencesOf: (outline) =>
          outline.type === 'quiz' ? boundQuizReferences(of(outline), evidence) : null,
        mayDerive: (outline) => isConceptualFallback(of(outline)),
        sourceUnitsOf: (outline) => {
          const binding = of(outline);
          return binding ? boundQuizSourceUnits(binding, lesson.input.units, evidence) : null;
        },
        identityOf: () => (stem, reference, question) =>
          askedReference(stem, reference, evidence, question),
        asksConcept: (outline, question) =>
          asksConcept(
            question,
            boundQuizSourceUnits(of(outline)!, lesson.input.units, evidence).map(
              ({ text }) => text,
            ),
          ) === 'bound',
      };
      return { bound, checkQuizKeys };
    };
    const slope = (points: string) => ({
      id: 'q',
      type: 'single',
      question: `Find the slope of the line through ${points}.`,
      options: ['3', '5', '7', '9'],
      answer: ['A'],
      analysis: 'The slope is the change in y over the change in x.',
      reference: 'ITEM_1',
    });
    const ITEM_8 = slope('(41, 43) and (42, 46)');
    /** The same answer, 3, on another exercise of the same list. */
    const ITEM_7 = slope('(31, 33) and (32, 36)');
    /** What the learner reads instead of the writer's words: the book's instruction and values. */
    const inTheBook = (points: string) =>
      `أوجد ميل المستقيم المار بالنقطتين في كل مما يأتي:\n${points}`;
    const BOOK_7 = inTheBook('(31, 33)، (32, 36)');
    const BOOK_8 = inTheBook('(41, 43)، (42, 46)');

    /** Writes only the quiz of a lesson whose boards are already saved. */
    async function write(
      ref: string | readonly string[] | null,
      answers: (object | object[])[],
      more: Partial<GenerateClassroomInput> = {},
      /** What the independent mathematics check finds wrong with the first question. */
      found: string[] = [],
    ) {
      const judges = { audits: 0, solutions: 0 };
      const first = await run();
      const { bound, checkQuizKeys } = hooks(ref);
      const original = callLLM.getMockImplementation()!;
      const writer: string[] = [];
      const pictures: string[] = [];
      const audited: string[] = [];
      callLLM.mockImplementation(async (params, stage) => {
        if (stage !== 'scene-content:quiz') return original(params, stage);
        const { content: system } = params.messages[0];
        const { content: user } = params.messages[1];
        const usage = { inputTokens: 10, outputTokens: 10 };
        let reply: unknown;
        const answer = [answers[Math.min(Math.max(writer.length, 1), answers.length) - 1]!].flat();
        if (system.includes('Blind mathematics solver')) {
          judges.solutions += 1;
          reply = { choice: 1, reason: 'the rule', unique: true, grounded: true };
        } else if (system.includes('Independent mathematics verifier')) {
          judges.audits += 1;
          audited.push(typeof user === 'string' ? user : JSON.stringify(user));
          reply = answer.map((_, index) => ({
            question: index + 1,
            issues: index === 0 ? found : [],
          }));
        } else {
          writer.push(typeof user === 'string' ? user : JSON.stringify(user));
          pictures.push(JSON.stringify(user));
          reply = [answers[Math.min(writer.length, answers.length) - 1]!].flat();
        }
        return { text: JSON.stringify(reply), finishReason: 'stop', usage, totalUsage: usage };
      });
      const result = await run(
        {
          sourceUnits: lesson.input.units.map(({ id, text }) => ({ id, text })),
          bookGroundedQuestions: { checkUnitIds: [] },
          checkQuizKeys: { ...checkQuizKeys!, ...more.checkQuizKeys },
          ...(more.pdfContent ? { pdfContent: more.pdfContent } : {}),
        },
        {
          resumeOutlines: {
            outlines: first.outlines.map((outline) =>
              outline.type === 'quiz' ? { ...bound, order: outline.order } : outline,
            ),
            courseTitle: first.stage.name,
            languageDirective: 'Use English.',
          },
          resumeScenes: {
            stageId: first.stage.id,
            stage: first.stage,
            scenes: first.scenes.filter((scene) => scene.type !== 'quiz'),
            regenerateOutlineIds: [bound.id],
            sourceServingMapping: {},
            sourceManifest: [],
          },
        },
      );
      const quiz = result.scenes.find((scene) => scene.type === 'quiz');
      return {
        writer,
        judges,
        pictures,
        audited,
        questions: quiz?.content.type === 'quiz' ? quiz.content.questions : null,
        marks: (quiz?.generationIssues ?? []).map(({ code }) => code),
        dropped: result.outlines.find(({ id }) => id === bound.id)?.checkQuizDropped,
      };
    }

    const refOf = (find: (record: (typeof pools)['objectives'][0]['records'][0]) => boolean) =>
      pools.objectives.flatMap(({ records }) => records).find(find)!.ref;
    const item8 = refOf(({ identity }) => 'label' in identity && identity.label === '8');
    const concept = refOf(({ priority }) => priority === 5);

    it('shows the writer its own item only, and delivers the question of that item', async () => {
      const { writer, questions } = await write(item8, [ITEM_8]);
      expect(writer).toHaveLength(1);
      expect(writer[0]).toContain('(41, 43)');
      expect(writer[0]).not.toMatch(/\(31, 33\)|\(21, 23\)|\(2, 4\)/);
      expect(questions).toEqual([expect.objectContaining({ question: BOOK_8 })]);
    });

    // Owner decision, 23 December 2026: the book prints the question, so the server puts it there
    // and the model writes the options and the explanation.
    it('asks a book item in the book’s words, whatever words the writer found', async () => {
      const usual = structuredClone(await write(item8, [ITEM_8]));
      const FRESH = 'A road climbs from (41, 43) up to (42, 46). How steep is this road?';
      const fresh = structuredClone(await write(item8, [{ ...ITEM_8, question: FRESH }]));
      expect(fresh.questions).toEqual(usual.questions);
      expect(fresh.questions![0]).toMatchObject({ question: BOOK_8, analysis: ITEM_8.analysis });
      // The mathematics check reads what the learner reads, and nothing is asked twice for it.
      expect(fresh.audited).toHaveLength(1);
      expect(fresh.audited[0]).toContain(JSON.stringify(BOOK_8));
      expect(fresh.audited[0]).not.toContain(FRESH);
      expect(fresh.judges).toEqual(usual.judges);
      expect(fresh.writer).toHaveLength(1);
      expect(fresh.writer[0]).toContain('copy the complete Book question into "question"');
      // Its key is still checked: the right words never save a wrong answer.
      const wrong = await write(item8, [{ ...ITEM_8, question: FRESH, answer: ['B'] }]);
      expect(wrong.questions).toBeNull();
    });

    it('gives the quiz the figure of its own item, never one of a neighbouring task', async () => {
      const unit = pools.objectives
        .flatMap(({ records }) => records)
        .find((record) => record.ref === item8)!.unitIds[0]!;
      const picture = (id: string, bytes: string) => ({
        id,
        src: `data:image/png;base64,${bytes}`,
        pageNumber: 1,
        sourceContentUnitIds: [unit],
      });
      const pdfContent = {
        text: 'lesson',
        images: [],
        pdfImages: [picture('own', 'T1dO'), picture('other', 'T1RIRVI=')],
      };
      const shown = async (keys: object) =>
        (
          await write(item8, [ITEM_8], { pdfContent, checkQuizKeys: keys as never })
        ).pictures.join();
      const own = await shown({ figuresOf: () => ['own'] });
      expect(own).toContain('T1dO');
      expect(own).not.toContain('T1RIRVI=');
      expect(await shown({ figuresOf: () => [] })).not.toContain('T1dO');
      // Today's quizzes, which hand over no list, still get every figure of their units.
      expect(await shown({})).toContain('T1RIRVI=');
    });

    it('never delivers another item that has the same answer', async () => {
      const corrected = await write(item8, [ITEM_7, ITEM_8]);
      expect(corrected.writer).toHaveLength(2);
      expect(corrected.questions).toEqual([expect.objectContaining({ question: BOOK_8 })]);
    });

    it('drops the quiz when the second answer asks another item too', async () => {
      const wrong = await write(item8, [ITEM_7]);
      expect(wrong.writer).toHaveLength(2);
      expect(wrong.questions).toBeNull();
      expect(wrong.dropped).toMatchObject({ reason: 'unverified_answer_key' });
    });

    it('delivers the questions in the order of the plan, and audits none of them again for it', async () => {
      const item7 = refOf(({ identity }) => 'label' in identity && identity.label === '7');
      const [seventh, eighth] = [ITEM_7, { ...ITEM_8, id: 'q2', reference: 'ITEM_2' }];
      const asked = async (answer: object[]) => {
        const { questions, judges, writer } = await write([item7, item8], [answer]);
        return { stems: questions?.map(({ question }) => question), judges, calls: writer.length };
      };
      const planned = await asked([seventh, eighth]);
      expect(planned.stems).toEqual([BOOK_7, BOOK_8]);
      expect(await asked([eighth, seventh])).toEqual(planned);
    });

    const about = (question: string, options: string[]) => {
      const { reference: _none, ...derived } = slope('');
      return { ...derived, question, options };
    };

    it('writes the one conceptual question of an objective with no other evidence', async () => {
      const conceptual = await write(concept, [
        about('ما العلاقة بين ميلي مستقيمين متوازيين؟', [
          'الميل نفسه',
          'الميلان مختلفان',
          'مجموع الميلين صفر',
          'حاصل ضرب الميلين سالب واحد',
        ]),
      ]);
      expect(conceptual.writer).toHaveLength(1);
      expect(conceptual.questions).toHaveLength(1);
      expect(conceptual.judges.solutions).toBe(1);
    });

    it('drops a conceptual question about something the lesson never taught, unsolved', async () => {
      const foreign = await write(concept, [about('ما عاصمة فرنسا؟', ['باريس', 'لندن'])]);
      expect(foreign.questions).toBeNull();
      expect(foreign.dropped).toMatchObject({ reason: 'unverified_answer_key' });
      expect(foreign.judges.solutions).toBe(0);
    });

    // Third independent check: a rule that demands the book's own words lost nine sound
    // questions in ten. One that is not certainly wrong goes on, with a mark, and only when the
    // check every mathematics quiz gets anyway finds nothing against it.
    describe('a question on a printed fact that nobody proved to ask it', () => {
      const FACT = {
        tag: 'FACT_1',
        item: {
          contentUnitId: 'rule-3',
          display: 'printed fact',
          number: null,
          answer: { type: 'text' as const, value: '180 درجة' },
        },
        question: null,
        fact: { unitId: 'rule-3', kind: 'number' as const, text: '180 درجة' },
      };
      const QUESTION = {
        ...about('كم تبلغ زوايا أي مثلث معًا؟', ['180 درجة', '90 درجة', '270 درجة', '360 درجة']),
        reference: 'FACT_1',
      };
      const asked = (verdict: 'bound' | 'unproven' | 'other', found: string[] = []) =>
        write(
          item8,
          [QUESTION],
          {
            checkQuizKeys: {
              referencesOf: (outline: SceneOutline) => (outline.type === 'quiz' ? [FACT] : null),
              mayDerive: () => false,
              identityOf: () => () => verdict,
            } as never,
          },
          found,
        );

      it('is delivered for a person to read, without one call more than a proved one', async () => {
        // Counted at once: the stand-ins of one lesson also answer the next one's first run.
        const [proved, open] = [
          structuredClone(await asked('bound')),
          structuredClone(await asked('unproven')),
        ];
        expect(open.questions).toEqual([expect.objectContaining({ question: QUESTION.question })]);
        expect(open.marks).toContain('QUIZ_DERIVED_KEY_REVIEW');
        expect(proved.marks).not.toContain('QUIZ_DERIVED_KEY_REVIEW');
        expect(open.judges).toEqual(proved.judges);
        expect(open.writer).toHaveLength(proved.writer.length);
      });

      it('is dropped when the independent check finds anything wrong with it', async () => {
        const { questions, dropped } = await asked('unproven', ['wrong_answer']);
        expect(questions).toBeNull();
        expect(dropped).toMatchObject({ reason: 'unverified_answer_key' });
      });

      it('is dropped when it certainly asks something else', async () => {
        const { questions, dropped } = await asked('other');
        expect(questions).toBeNull();
        expect(dropped).toMatchObject({ reason: 'unverified_answer_key' });
      });
    });

    it('writes nothing for a quiz tied to nothing', async () => {
      const unbound = await write(null, [ITEM_8]);
      expect(unbound.writer).toEqual([]);
      expect(unbound.questions).toBeNull();
      expect(unbound.dropped).toMatchObject({ reason: 'unverified_answer_key' });
    });
  });

  it.each(['broken reference', 'bad equation'])(
    'rejects a retained final episode with a %s before saving',
    async (fault) => {
      const first = await run();
      const last = first.scenes[2]!;
      if (last.type !== 'whiteboard-episode') throw new Error('Expected the final board');
      if (fault === 'bad equation') {
        for (const scene of first.scenes)
          if (scene.type === 'whiteboard-episode') scene.content.program.lang = 'ar';
        last.content.program.steps[0]!.ops = [
          { op: 'equation', id: 'bad', x: 100, y: 100, latex: '\\unsupportedcommand' },
        ];
      } else last.content.program.steps[0]!.ops = [{ op: 'refer', ids: ['missing-line'] }];
      providerStages = [];
      persist.mockClear();
      await expect(
        run(
          { language: last.content.program.lang },
          {
            resumeOutlines: {
              outlines: first.outlines,
              courseTitle: first.stage.name,
              languageDirective: 'Use English.',
            },
            resumeScenes: {
              stageId: first.id,
              stage: first.stage,
              scenes: first.scenes,
              regenerateOutlineIds: [],
              sourceServingMapping: {},
              sourceManifest: [],
            },
          },
        ),
      ).rejects.toMatchObject(
        fault === 'bad equation'
          ? {
              retainedOutlineId: 'positive-side',
              fault: 'WB_TEX_UNSUPPORTED_COMMAND',
            }
          : {
              code: 'SCENE_RUNTIME_UNAVAILABLE',
              details: {
                outlineId: 'positive-side',
                findings: [{ code: 'WHITEBOARD_REFERENCE_NOT_LIVE' }],
              },
            },
      );
      expect(providerStages).toEqual([]);
      expect(persist).not.toHaveBeenCalled();
      expect(persistence.release).not.toHaveBeenCalled();
    },
  );

  it('keeps a retained short hold between speech actions and a separate quiz before the next Writer commit', async () => {
    const first = await run();
    const layout = await import('@/lib/server/teaching-package/whiteboard-episode/measured-layout');
    const placement = vi.spyOn(layout, 'layoutEpisode');
    onTestFinished(() => placement.mockRestore());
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
    expect(placement.mock.calls.map((args) => args[3])).toEqual(['saved']);
    expect(scenes[2]?.actions).toMatchObject([{ type: 'speech', text: secondSpeech }]);
    expect(providerStages).toEqual(['scene-actions']);
    expect((await ledger()).filter(({ generation_run }) => generation_run === 2)).toMatchObject([
      { stage: 'scene-actions', scene_id: scenes[2]!.id, outcome: 'succeeded' },
    ]);
  });

  it.each([false, true])(
    'keeps ready writers ordered (shared predecessor = %s)',
    async (shared) => {
      const regularReply = callLLM.getMockImplementation()!;
      const outlines = independentPlan();
      if (shared) {
        outlines[2]!.predecessorEpisodeIds = ['axis'];
        outlines[3]!.predecessorEpisodeIds = ['axis'];
      }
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
        const right = scenes.find((scene) => scene.outlineId === 'grid-right');
        expect(right?.content).toMatchObject({
          program: { steps: [{ ops: [{ id: 'grid-right-line', y1: 230, y2: 230 }] }] },
        });
        if (shared) {
          expect(prompts.get('grid-left')).toContain('axis-line');
          expect(prompts.get('grid-right')).toContain('axis-line');
        }
        expect(prompts.get('grid-right')).not.toContain('grid-left-line');
        expect(prompts.get('grid-right')).toContain(
          'Previous planned topic (transition only): grid-left',
        );
        expect(prompts.get('grid-right')).not.toContain(
          'Previous page speech (for transition reference)',
        );
        const rows = (await ledger()).filter((row) => row.generation_run === generationRun);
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
    },
  );

  it.each([
    [
      'erases shared ink',
      { op: 'erase', all: true },
      'An independent whiteboard episode tried to modify shared board objects',
    ],
    [
      'reads an invisible sibling drawing',
      { op: 'refer', ids: ['grid-left-line'] },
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

  it.each([false, true])(
    'checks cue order inside the bounded Writer loop (persistent error = %s)',
    async (persistent) => {
      const regularReply = callLLM.getMockImplementation()!;
      const prompts: string[] = [];
      callLLM.mockImplementation(
        async (params: { messages: { content: string }[] }, stage: string) => {
          const result = await regularReply(params, stage);
          if (
            stage !== 'scene-actions' ||
            !params.messages[1]?.content.includes('Episode ID: axis')
          )
            return result;
          prompts.push(params.messages.map((message) => message.content).join('\n'));
          const backwards = persistent || prompts.length === 1;
          const episode = writerContent('axis');
          const step = episode.program.steps[0]!;
          const cue = (text: string) => ({ sentenceId: 'axis-sentence', text });
          if (prompts.length === 2) {
            return {
              ...result,
              text: JSON.stringify({ cue: cue(persistent ? 'origin' : 'line') }),
            };
          }
          const ops = [
            { ...step.ops[0], cue: cue(backwards ? 'line' : 'origin') },
            { op: 'laser', target: 'axis-line', cue: cue(backwards ? 'origin' : 'line') },
          ];
          return {
            ...result,
            text: JSON.stringify({
              ...episode,
              program: { ...episode.program, steps: [{ ...step, ops }] },
            }),
          };
        },
      );
      if (persistent) {
        const { scenes } = await run();
        expect(scenes.map((s) => s.outlineId)).toEqual(['axis', 'origin-check', 'positive-side']);
        expect(scenes[0]?.generationIssues).toContainEqual(
          expect.objectContaining({
            code: 'WHITEBOARD_TIMING_REVIEW',
            message: expect.stringContaining('الخطوة 1'),
          }),
        );
        expect(JSON.stringify(scenes[0]?.actions)).not.toContain('WHITEBOARD_TIMING_REVIEW');
        expect(persist).toHaveBeenCalledOnce();
        expect(prompts).toHaveLength(SPEECH_REGISTER_MAX_ATTEMPTS);
      } else {
        const { scenes } = await run();
        expect(scenes[0]!.content).toMatchObject({
          program: {
            steps: [
              {
                ops: [
                  { op: 'line', cue: { text: 'line' } },
                  { op: 'laser', cue: { text: 'line' } },
                ],
              },
            ],
          },
        });
        expect(prompts).toHaveLength(2);
      }
      expect(prompts[0]).toContain('Keep drawing dependencies in spoken order.');
      expect(prompts[1]).toContain('WHITEBOARD_NARRATION_ORDER at /program/steps/0/ops/1/cue');
      expect(prompts[1]).toContain('operation 2 cues earlier than operation 1');
      expect(providerStages).not.toContain('scene-content:slide');
    },
  );

  it('passes a complete fenced Writer program through the routed executor and native parser', async () => {
    const regularReply = callLLM.getMockImplementation()!;
    callLLM.mockImplementation(
      async (params: { messages: { content: string }[] }, stage: string) => {
        const result = await regularReply(params, stage);
        return stage === 'scene-actions' && params.messages[1]?.content.includes('Episode ID: axis')
          ? { ...result, text: '```json\n' + result.text + '\n```' }
          : result;
      },
    );
    const { scenes } = await run();
    expect(scenes[0]?.content).toMatchObject({ program: { episodeId: 'axis' } });
    expect((await ledger()).filter((row) => row.scene_id === scenes[0]?.id)).toHaveLength(1);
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
    expect((await ledger()).filter(({ stage }) => stage === 'scene-actions')).toHaveLength(2);
    const diagnostics = await db.query(
      'SELECT failure_text FROM teaching_whiteboard_stream_diagnostics',
    );
    expect(diagnostics.rows).toEqual(
      Array(2).fill({ failure_text: '{"type":"whiteboard-episode","formatVersion":1}' }),
    );
    expect(persist).not.toHaveBeenCalled();
  });

  it('leaves written-fact repair on its own legacy path when the governed plan is native', async () => {
    const outlines = plan();
    const native = outlines[2]!;
    const factText = 'The experiment happened in 1998';
    native.keyPoints = [factText];
    native.sourceContentUnitIds = ['book-scale'];
    const writtenFactUnits: NonNullable<GenerateClassroomInput['writtenFactUnits']> = [
      {
        unit: {
          contentUnitId: 'book-scale',
          kind: 'KEY_CONCEPT',
          element: 'key_concept',
          required: true,
          partIndex: 0,
        },
        facts: [
          {
            kind: 'year',
            text: '1998',
            aliases: [],
            key: 'year-1998',
            groupIndex: 0,
            sentence: factText,
            examinable: true,
            match: { type: 'year', value: '1998' },
          },
        ],
      },
    ];
    // The corresponding written-slide fixture would qualify for its one legacy repair.
    const slideControl = { ...native, type: 'slide' as const, contentRole: 'explanation' as const };
    expect(
      factsDroppedByWriter(
        slideControl,
        {
          id: native.id,
          outlineId: native.id,
          title: native.title,
          sourceContentUnitIds: native.sourceContentUnitIds,
          content: { type: 'slide', contentRole: 'explanation', elements: [] },
        },
        writtenFactUnits,
      ),
    ).toHaveLength(1);
    const result = await run(
      { writtenFactUnits, sourceUnits: [{ id: 'book-scale', text: factText }] },
      {
        resumeOutlines: {
          outlines,
          courseTitle: 'Coordinate axes',
          languageDirective: 'Use English.',
        },
      },
    );
    const scene = result.scenes.find(({ outlineId }) => outlineId === native.id)!;
    expect(scene.type).toBe('whiteboard-episode');
    expect(JSON.stringify(scene.content)).not.toContain('1998');
    expect((await ledger()).filter(({ scene_id }) => scene_id === scene.id)).toMatchObject([
      { stage: 'scene-actions', outcome: 'succeeded' },
    ]);
    expect(result.outlines.find(({ id }) => id === native.id)?.writtenFactsDropped).toBeUndefined();
  });

  it('retries an unapproved figure reference only through the Whiteboard Writer', async () => {
    const outlines = plan();
    const regularReply = callLLM.getMockImplementation()!;
    let axisCalls = 0;
    callLLM.mockImplementation(
      async (params: { messages: { content: string }[] }, stage: string) => {
        const result = await regularReply(params, stage);
        if (stage !== 'scene-actions' || !params.messages[1]?.content.includes('Episode ID: axis'))
          return result;
        axisCalls += 1;
        if (axisCalls !== 1) return result;
        const episode = writerContent('axis');
        const missingSource = {
          op: 'image',
          id: 'unavailable-figure',
          x: 10,
          y: 10,
          w: 150,
          h: 100,
          src: '/api/classroom-media/fixture-stage/media/unavailable-figure.png',
        };
        return {
          ...result,
          text: JSON.stringify({
            ...episode,
            program: {
              ...episode.program,
              steps: [{ ...episode.program.steps[0], ops: [missingSource] }],
            },
          }),
        };
      },
    );
    const result = await run(
      {},
      {
        resumeOutlines: {
          outlines,
          courseTitle: 'Coordinate axes',
          languageDirective: 'Use English.',
        },
      },
    );
    const axis = result.scenes[0]!;
    expect(axis.type).toBe('whiteboard-episode');
    expect(JSON.stringify(axis.content)).not.toContain('unavailable-figure');
    expect(axisCalls).toBe(2);
    expect(
      (await ledger()).filter(({ scene_id }) => scene_id === axis.id).map(({ stage }) => stage),
    ).toEqual(['scene-actions', 'scene-actions']);
  });

  it('routes a resumed exercise by section, preserving the closing callback and native pauses', async () => {
    const outlines = plan();
    let stale = false;
    const topics = ['zero', 'one', 'two'];
    const task = outlines[2]!;
    Object.assign(task, {
      predecessorEpisodeIds: [],
      sourceContentUnitIds: ['unit'],
      keyPoints: topics,
      cameraNeeds: topics,
      boardNeeds: topics.map((t) => 'Show ' + t),
      narrationBeats: [
        ...topics.map((t) => 'Present ' + t + ' and let the learner attempt it.'),
        'Conclude by comparing the results.',
      ],
    });
    const saved = new Map<string, string>();
    const recovery = {
      read: async (k: string) => saved.get(k) ?? null,
      save: async (k: string, v: string) => {
        if (stale && k === 'section:0:1')
          throw new TeachingPackageError('STALE_STATE', 'lost claim');
        saved.set(k, v);
      },
      discard: async (k: string) => {
        saved.delete(k);
      },
    };
    const requested: number[] = [];
    let revision: string | undefined;
    let cleared = false;
    callLLM.mockImplementation(
      async (params: { messages: { content: string }[] }, stage: string) => {
        const user = params.messages[1]!.content;
        const index = Number(user.match(/Independent exercise (\d+)/)?.[1]) - 1;
        if (stage !== 'scene-actions' || !topics[index])
          throw Error('Unexpected whole exercise or planner call');
        requested.push(index);
        if (stale && index === 0) throw new DOMException('private', 'TimeoutError');
        if (cleared) expect(user).not.toContain('Teacher revision request');
        if (revision) {
          expect(user.split('Teacher revision request')).toHaveLength(2);
          expect(user).toContain(revision);
        }
        const usage = { inputTokens: 10, outputTokens: 10 };
        const steps = ['question', 'solution'].map((id, j) => {
          const text = j ? 'The answer is ' + topics[index] + '.' : 'Which value belongs here?';
          const cue = { sentenceId: id, text, occurrence: 1 };
          return {
            id,
            title: id,
            sentences: [{ id, text }],
            ops: [
              { op: 'write', id: id + index, x: 200, y: 100 + j * 120, text, cue },
              ...(index === 2 && j === 1
                ? [{ op: 'refer', ids: ['solution1', 'solution2'], cue }]
                : []),
            ],
          };
        });
        return {
          finishReason: 'stop',
          usage,
          totalUsage: usage,
          text: JSON.stringify({
            type: 'whiteboard-episode',
            formatVersion: 1,
            program: { episodeId: task.id, lang: 'en', title: task.title, steps },
            checks: [{ afterStepId: 'question', think: true }],
          }),
        };
      },
    );
    const replay = () =>
      run(
        { sacredText: { mode: 'short', quotes: [] } },
        {
          resumeOutlines: { outlines, courseTitle: 'Numbers', languageDirective: 'English' },
          finalizeOutlines: (planned) => planned.filter((p) => p.id === task.id),
        },
        recovery,
      );
    const result = await replay();
    expect(requested).toEqual([0, 1, 2]);
    const scene = result.scenes[0]!;
    expect(scene.actions?.filter((a) => a.type === 'pause')).toHaveLength(3);
    if (scene.content.type !== 'whiteboard-episode') throw Error('Missing whiteboard');
    expect(scene.content.program.steps.at(-1)?.ops.at(-1)).toMatchObject({
      op: 'refer',
      ids: ['positive-side-section1-solution1', 'positive-side-section2-solution2'],
    });
    expect(saved.has('scene:0')).toBe(true);
    saved.delete('scene:0');
    saved.delete('section:0:1');
    requested.length = 0;
    await replay();
    expect(requested).toEqual([1]);
    const retry = async (completed: number[], previous?: string) => {
      const resumed = await run(
        { sacredText: { mode: 'short', quotes: [] } },
        {
          resumeOutlines: {
            outlines: outlines.map((o) =>
              o.id === task.id ? { ...o, recoveryInstruction: revision } : o,
            ),
            courseTitle: 'Numbers',
            languageDirective: 'English',
          },
          finalizeOutlines: (planned) => planned.filter((p) => p.id === task.id),
          resumeScenes: {
            stageId: result.id,
            stage: result.stage,
            scenes: [],
            regenerateOutlineIds: [task.id],
            sourceServingMapping: {},
            sourceManifest: [],
            completedSections: new Map([[task.id, completed]]),
            sectionRevisions: previous
              ? completed.map((section) => ({ outlineId: task.id, section, instruction: previous }))
              : [],
          },
        },
        recovery,
        true,
      );
      expect(resumed.pendingWhiteboard).toBeUndefined();
      expect(JSON.stringify(resumed.outlines)).not.toContain('recoveryInstruction');
      if (revision) {
        expect(JSON.stringify(persist.mock.lastCall![0])).not.toContain(revision);
        expect(saved.get('plan')).not.toContain(revision);
      }
    };
    requested.length = 0;
    saved.clear();
    revision = 'Explain the reasoning carefully';
    await retry([]);
    expect(requested).toEqual([0, 1, 2]);
    const original = revision;
    revision = 'Explain only the missing comparison';
    expect(saved.has('scene:0')).toBe(true);
    requested.length = 0;
    await retry([1, 2], original);
    expect(requested).toEqual([2]);
    revision = undefined;
    cleared = true;
    requested.length = 0;
    await retry([1, 2], original);
    expect(requested).toEqual([2]);
    saved.clear();
    stale = true;
    requested.length = 0;
    await expect(retry([])).rejects.toMatchObject({ code: 'STALE_STATE' });
    expect(requested).toContain(0);
    expect(requested).toContain(1);
    expect(requested).not.toContain(2);

    // A part that cannot be placed is not written again, and staff read which part it is.
    stale = false;
    saved.clear();
    requested.length = 0;
    const repair = await import('@/lib/server/teaching-package/whiteboard-episode/writer-repair');
    const bind = repair.bindEpisodeAnchors;
    const refused = vi.spyOn(repair, 'bindEpisodeAnchors').mockImplementation((raw, context) => {
      if (!raw.includes('The answer is one')) return bind(raw, context);
      throw new WhiteboardWriterError(
        'WHITEBOARD_WRITER_INVALID_PROGRAM',
        '/program/steps/1/ops/0',
        BOARD_PLAN_REASONS.route,
      );
    });
    onTestFinished(() => refused.mockRestore());
    const unplaced = await run(
      { sacredText: { mode: 'short', quotes: [] } },
      {
        resumeOutlines: { outlines, courseTitle: 'Numbers', languageDirective: 'English' },
        finalizeOutlines: (planned) => planned.filter((p) => p.id === task.id),
      },
      recovery,
      true,
    );
    expect([...requested].sort()).toEqual([0, 1]);
    expect(unplaced.pendingWhiteboard).toEqual([
      expect.objectContaining({
        outlineId: task.id,
        completedSections: [1],
        reason: 'الأجزاء المطلوب استكمالها 2، 3 (WB_PLAN_ROUTE_P2_S2_O1)',
      }),
    ]);
  });

  it.each(['scene-content:quiz', 'scene-actions'])(
    'retains both boards when the job clock refuses quiz %s and resumes only missing quiz work',
    async (stage) => {
      const execution = await import('@/lib/server/teaching-model/execute');
      const { WriterLimit } = await import('@/lib/server/teaching-model/whiteboard-dispatch');
      const original = execution.executeTeachingCall;
      const dispatch = vi
        .spyOn(execution, 'executeTeachingCall')
        .mockImplementation((policy, ctx, params, opts) => {
          if (
            ctx.stage === stage &&
            !(params.output && params.output !== 'text' && params.output.boardContract)
          )
            throw new WriterLimit('WB_WRITER_TIME');
          return original(policy, ctx, params, opts);
        });
      onTestFinished(() => dispatch.mockRestore());
      const parts = new Map<string, string>();
      const recovery = {
        read: async (k: string) => parts.get(k) ?? null,
        save: async (k: string, v: string) => {
          parts.set(k, v);
        },
        discard: async (k: string) => {
          parts.delete(k);
        },
      };
      const partial = await run({}, {}, recovery, true);
      expect(partial.pendingWhiteboard).toEqual([
        expect.objectContaining({
          outlineId: 'origin-check',
          reason: expect.stringContaining('WB_WRITER_TIME'),
        }),
      ]);
      expect(partial.scenes.map((s) => s.outlineId)).toEqual(['axis', 'positive-side']);
      expect(persist).toHaveBeenCalledOnce();
      if (stage === 'scene-actions') expect(parts.has('scene:1')).toBe(true);
      dispatch.mockRestore();
      callLLM.mockClear();
      const result = await run(
        {},
        {
          resumeOutlines: {
            outlines: partial.outlines,
            courseTitle: 'Coordinate axes',
            languageDirective: partial.stage.languageDirective ?? '',
          },
          resumeScenes: {
            stageId: partial.id,
            stage: partial.stage,
            scenes: partial.scenes,
            regenerateOutlineIds: ['origin-check'],
            sourceServingMapping: {},
            sourceManifest: [],
          },
        },
        recovery,
        true,
      );
      expect(result.pendingWhiteboard).toBeUndefined();
      expect(result.scenes.map((s) => s.outlineId)).toEqual(plan().map((o) => o.id));
      expect(callLLM.mock.calls.map(([, name]) => name)).toEqual(
        stage === 'scene-actions' ? ['scene-actions'] : ['scene-content:quiz', 'scene-actions'],
      );
    },
  );
  it('reuses a validated prefetched quiz even when the first episode failed before the quiz turn', async () => {
    const parts = new Map<string, string>();
    const recovery = {
      read: async (k: string) => parts.get(k) ?? null,
      save: async (k: string, v: string) => {
        parts.set(k, v);
      },
      discard: async (k: string) => {
        parts.delete(k);
      },
    };
    const regular = callLLM.getMockImplementation()!;
    callLLM.mockImplementation(
      async (params: { messages: { content: string }[] }, stage: string) => {
        const base = await regular(params, stage);
        return stage === 'scene-actions' && params.messages[1]?.content.includes('Episode ID: axis')
          ? { ...base, text: '{"type":"whiteboard-episode","formatVersion":1}' }
          : base;
      },
    );
    await expect(run({}, {}, recovery)).rejects.toMatchObject({
      code: 'WHITEBOARD_WRITER_INVALID_PROGRAM',
    });
    expect(parts.has('scene:1')).toBe(true);
    expect(parts.has('scene:2')).toBe(false);
    expect(persist).not.toHaveBeenCalled();
    callLLM.mockClear().mockImplementation(regular);
    const result = await run({}, { resumeOutlines: JSON.parse(parts.get('plan')!) }, recovery);
    expect(result.scenes).toHaveLength(3);
    expect(callLLM.mock.calls.some(([, stage]) => stage === 'scene-content:quiz')).toBe(false);
  });

  it.each([
    ['malformed', 'WHITEBOARD_WRITER_INVALID_JSON'],
    ['timeout', 'WB_WRITER_TIMEOUT'],
    ['request', 'WB_WRITER_REQUEST_REJECTED'],
    ['oversize', 'WB_WRITER_TOO_LARGE'],
    ['empty', 'WB_WRITER_EMPTY'],
  ] as const)(
    'isolates an exhausted %s route and continues with independent boards',
    async (failure, code) => {
      const parts = new Map<string, string>();
      const recovery = {
        read: async (k: string) => parts.get(k) ?? null,
        save: async (k: string, v: string) => {
          parts.set(k, v);
        },
        discard: async (k: string) => {
          parts.delete(k);
        },
      };
      const outlines = independentPlan();
      outlines[4]!.predecessorEpisodeIds = ['grid-left'];
      const regular = callLLM.getMockImplementation()!;
      const calls: string[] = [];
      callLLM.mockImplementation(
        async (params: { messages: { content: string }[] }, stage: string) => {
          const base = await regular(params, stage);
          const id = independentEpisodeIds.find((s) =>
            params.messages[1]?.content.includes('Episode ID: ' + s),
          );
          if (stage !== 'scene-actions' || !id) return base;
          calls.push(id);
          if (id === 'grid-left') {
            if (failure === 'timeout') throw new DOMException('private', 'TimeoutError');
            if (failure === 'oversize')
              throw Object.assign(new Error('private'), { statusCode: 413 });
            if (failure === 'request')
              throw Object.assign(new Error('private'), { statusCode: 400 });
            if (failure === 'empty')
              throw Object.assign(new Error('private'), { name: 'AI_NoContentGeneratedError' });
            return { ...base, text: '{"program":' };
          }
          const result = writerContent(id);
          result.program.steps[0]!.ops = [
            { op: 'line', id: id + '-line', x1: 0, y1: 80, x2: 120, y2: 80 },
          ];
          return { ...base, text: JSON.stringify(result) };
        },
      );
      const partial = await run(
        {},
        {
          resumeOutlines: {
            outlines,
            courseTitle: 'Coordinate axes',
            languageDirective: 'Use English.',
          },
        },
        recovery,
        true,
      );
      expect(calls.filter((id) => id === 'grid-left')).toHaveLength(
        failure === 'timeout' || failure === 'empty' ? 4 : 1,
      );
      expect(partial.pendingWhiteboard?.map((p) => p.outlineId)).toEqual([
        'grid-left',
        'positive-side',
      ]);
      expect(partial.pendingWhiteboard?.[0]?.reason).toContain(code);
      expect(JSON.stringify(partial.pendingWhiteboard)).not.toContain('private');
      expect(partial.scenes.map((s) => s.outlineId)).toEqual([
        'axis',
        'origin-check',
        'grid-right',
      ]);
      expect(parts.has('scene:2')).toBe(false);
      expect(parts.has('scene:3')).toBe(true);
    },
  );

  it.each(['timeout', 'mixed'] as const)(
    'keeps a zero-scene checkpoint only for timeout-only failures (%s)',
    async (scenario) => {
      vi.stubEnv('TE_SCENE_CONTENT_CONCURRENCY', '1');
      const regular = callLLM.getMockImplementation()!;
      const calls: string[] = [];
      const saved = new Map<string, string>();
      callLLM.mockImplementation(
        async (params: { messages: { content: string }[] }, stage: string) => {
          const id = independentEpisodeIds.find((s) =>
            params.messages[1]?.content.includes('Episode ID: ' + s),
          );
          if (stage === 'scene-actions' && id) {
            calls.push(id);
            if (scenario === 'mixed' && id === 'grid-right')
              throw Object.assign(new Error('private'), { name: 'AI_NoContentGeneratedError' });
            throw new DOMException('private', 'TimeoutError');
          }
          return regular(params, stage);
        },
      );
      const job = run(
        {},
        {
          resumeOutlines: {
            outlines: independentPlan(),
            courseTitle: 'Coordinate axes',
            languageDirective: 'Use English.',
          },
          finalizeOutlines: (planned) =>
            planned.filter((p) => independentEpisodeIds.includes(p.id)),
        },
        {
          read: async (k) => saved.get(k) ?? null,
          save: async (k, v) => {
            saved.set(k, v);
          },
          discard: async (k) => {
            saved.delete(k);
          },
        },
        true,
      );
      if (scenario === 'timeout') {
        const result = await job;
        expect(result.scenes).toEqual([]);
        expect(result.pendingWhiteboard?.map((p) => p.outlineId)).toEqual(independentEpisodeIds);
        for (const row of result.pendingWhiteboard!) {
          expect(row.reason).toBe('المشهد يحتاج إصلاحًا (WB_WRITER_TIMEOUT)');
        }
        expect(persist).toHaveBeenCalledOnce();
      } else {
        await expect(job).rejects.toMatchObject({
          code: 'TEACHING_MODEL_UNAVAILABLE',
          retryable: true,
        });
        expect(persist).not.toHaveBeenCalled();
      }
      expect(calls).toEqual(independentEpisodeIds.flatMap((id) => Array(4).fill(id)));
      expect(saved.has('plan')).toBe(true);
      expect([...saved.keys()].some((key) => key.startsWith('scene:'))).toBe(false);
    },
  );

  // The board is placed inside the Writer step. These lessons have no relational board, so
  // the refusal is raised where the same step reads the reply.
  it.each([
    ['the planner', BOARD_PLAN_REASONS.overlap, 1],
    ['the Writer check', PLACEMENT_REASONS.overlap, 2],
  ] as const)('handles a lesson whose only board fails %s', async (source, message, count) => {
    const repair = await import('@/lib/server/teaching-package/whiteboard-episode/writer-repair');
    const refused = vi.spyOn(repair, 'bindEpisodeAnchors').mockImplementation(() => {
      throw new WhiteboardWriterError(
        'WHITEBOARD_WRITER_INVALID_PROGRAM',
        '/program/steps/0/ops/0',
        message,
      );
    });
    onTestFinished(() => refused.mockRestore());
    const saved = new Map<string, string>();
    const job = run(
      {},
      {
        resumeOutlines: {
          outlines: plan(),
          courseTitle: 'Coordinate axes',
          languageDirective: 'Use English.',
        },
        finalizeOutlines: (planned) => planned.filter(({ id }) => id === 'axis'),
      },
      {
        read: async (k) => saved.get(k) ?? null,
        save: async (k, v) => {
          saved.set(k, v);
        },
        discard: async (k) => {
          saved.delete(k);
        },
      },
      true,
    );
    if (source === 'the planner') {
      const result = await job;
      expect(result.scenes).toEqual([]);
      expect(result.pendingWhiteboard).toEqual([
        expect.objectContaining({
          outlineId: 'axis',
          reason: 'المشهد يحتاج إصلاحًا (WB_PLAN_OVERLAP_S1_O1)',
        }),
      ]);
    } else {
      await expect(job).rejects.toMatchObject({ code: 'WHITEBOARD_WRITER_INVALID_PROGRAM' });
    }
    expect(providerStages).toEqual(Array(count).fill('scene-actions'));
    // Each reply is kept for the diagnosis, as for every other rejection.
    expect([...saved.keys()].filter((key) => key.startsWith('rejected:0:'))).toHaveLength(count);
  });

  it('prioritizes lost ownership on another board over an earlier pending timeout', async () => {
    vi.stubEnv('TE_SCENE_CONTENT_CONCURRENCY', '2');
    let firstBoardCalls = 0;
    const failedSave = Promise.withResolvers<void>();
    const regular = callLLM.getMockImplementation()!;
    callLLM.mockImplementation(
      async (params: { messages: { content: string }[] }, stage: string) => {
        const base = await regular(params, stage);
        const id = independentEpisodeIds.find((s) =>
          params.messages[1]?.content.includes('Episode ID: ' + s),
        );
        if (stage !== 'scene-actions' || !id) return base;
        if (id === 'grid-left') {
          firstBoardCalls++;
          await failedSave.promise;
          throw new DOMException('private', 'TimeoutError');
        }
        const result = writerContent(id);
        result.program.steps[0]!.ops = [
          { op: 'line', id: id + '-line', x1: 0, y1: 80, x2: 120, y2: 80 },
        ];
        return { ...base, text: JSON.stringify(result) };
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
        {
          read: async () => null,
          save: async (k) => {
            if (k === 'scene:3') {
              failedSave.resolve();
              throw new TeachingPackageError('STALE_STATE', 'lost claim');
            }
          },
          discard: async () => {},
        },
        true,
      ),
    ).rejects.toMatchObject({ code: 'STALE_STATE' });
    expect(firstBoardCalls).toBe(1);
    expect(persist).not.toHaveBeenCalled();
  });

  it.each(['mixed route', 'terminal rejection', 'silent boards'] as const)(
    'handles %s without masking the failure or dispatching more writers',
    async (scenario) => {
      vi.stubEnv('TE_SCENE_CONTENT_CONCURRENCY', '1');
      const saved = new Map<string, string>();
      const recovery = {
        read: async (k: string) => saved.get(k) ?? null,
        save: async (k: string, v: string) => {
          saved.set(k, v);
        },
        discard: async (k: string) => {
          saved.delete(k);
        },
      };
      const outlines = independentPlan();
      outlines[4]!.predecessorEpisodeIds = [];
      const regular = callLLM.getMockImplementation()!;
      const calls: string[] = [];
      callLLM.mockImplementation(
        async (params: { messages: { content: string }[] }, stage: string) => {
          const base = await regular(params, stage);
          const id = [...independentEpisodeIds, 'positive-side'].find((s) =>
            params.messages[1]?.content.includes('Episode ID: ' + s),
          );
          if (stage !== 'scene-actions' || !id) return base;
          calls.push(id);
          if (scenario === 'mixed route') {
            if (calls.length === 1) throw Object.assign(new Error('private'), { statusCode: 429 });
            return { ...base, text: '{"program":' };
          }
          if (id === 'grid-left') throw new DOMException('private', 'TimeoutError');
          if (scenario === 'terminal rejection')
            throw Object.assign(new Error('private'), { statusCode: 400 });
          throw Object.assign(new Error('private'), { name: 'AI_NoContentGeneratedError' });
        },
      );
      const job = run(
        {},
        {
          resumeOutlines: {
            outlines,
            courseTitle: 'Coordinate axes',
            languageDirective: 'Use English.',
          },
          finalizeOutlines: (planned) =>
            scenario === 'terminal rejection'
              ? planned.filter((p) => independentEpisodeIds.includes(p.id))
              : planned,
        },
        recovery,
        true,
      );
      if (scenario === 'silent boards') {
        const result = await job;
        expect(result.scenes.map((s) => s.outlineId)).toEqual(['axis', 'origin-check']);
        expect(result.pendingWhiteboard?.map((x) => x.outlineId)).toEqual([
          ...independentEpisodeIds,
          'positive-side',
        ]);
        expect(result.pendingWhiteboard?.[2]?.reason).toContain('WB_WRITER_PAUSED_SILENCE');
        expect(calls).toEqual([...Array(4).fill('grid-left'), ...Array(4).fill('grid-right')]);
      } else if (scenario === 'terminal rejection') {
        const result = await job;
        expect(result.scenes).toHaveLength(0);
        expect(result.pendingWhiteboard?.map((row) => row.outlineId)).toEqual(
          independentEpisodeIds,
        );
        expect(result.pendingWhiteboard?.[1]?.reason).toContain('WB_WRITER_REQUEST_REJECTED');
        expect(persist).toHaveBeenCalled();
        expect(calls).toEqual([...Array(4).fill('grid-left'), 'grid-right']);
      } else {
        await expect(job).rejects.toMatchObject({
          code: 'TEACHING_MODEL_UNAVAILABLE',
          retryable: true,
          outcomes: [{ outcome: 'rate_limited' }],
        });
        expect(persist).not.toHaveBeenCalled();
        expect(calls).toEqual(['grid-left']);
      }
    },
  );

  it('keeps nineteen scenes on first generation and resumes only the one timed out writer', async () => {
    const regular = callLLM.getMockImplementation()!;
    const template = plan()[2]!;
    const outlines = [
      ...plan().slice(0, 2),
      ...Array.from({ length: 18 }, (_, i) => ({
        ...template,
        order: i + 3,
        id: 'board-' + (i + 10),
        title: 'Example ' + i,
        predecessorEpisodeIds: [],
        boardNeeds: ['Draw a fresh line.'],
      })),
    ];
    const { openRecovery } =
      await import('@/lib/server/teaching-package/whiteboard-episode/recovery');
    await db.query(
      `INSERT INTO teaching_package_generation_attempts
         (id, tenant_id, learning_item_type, learning_item_id, kind, status,
          requested_by_actor_ref, teaching_model_key, teaching_model_version, input_snapshot, created_at)
       VALUES ($1, $2, 'lesson', 'lesson-fixture', 'initial', 'running',
               'fixture-owner', 'g5', 'v16', '{}'::jsonb, 0)`,
      [ledgerScope.attemptId, ledgerScope.tenantId],
    );
    const row = {
      id: ledgerScope.attemptId,
      tenantId: ledgerScope.tenantId,
      learningItem: { type: 'lesson', id: 'lesson-fixture' },
      versionId: null,
      requestDigest: 'fixture',
    } as Parameters<typeof openRecovery>[1];
    const checkpoint = async (revision?: number) =>
      (
        await openRecovery(
          { query: db.query.bind(db) },
          row,
          'source',
          undefined,
          true,
          null,
          revision,
        )
      ).recovery;
    const recovery = await checkpoint();
    let fail = true;
    const calls: string[] = [];
    callLLM.mockImplementation(
      async (params: { messages: { content: string }[] }, stage: string) => {
        const base = await regular(params, stage);
        if (stage === 'scene-outlines-stream')
          return { ...base, text: JSON.stringify({ courseTitle: 'Coordinate axes', outlines }) };
        const id = params.messages[1]?.content.match(/Episode ID: (board-\d+)/)?.[1];
        if (stage !== 'scene-actions' || !id) return base;
        calls.push(id);
        if (fail && id === 'board-14') throw new DOMException('private', 'TimeoutError');
        const result = writerContent(id);
        result.program.steps[0]!.ops = [
          { op: 'line', id: id + '-line', x1: 0, y1: 80, x2: 120, y2: 80 },
        ];
        return { ...base, text: JSON.stringify(result) };
      },
    );
    const partial = await run({}, {}, recovery, true);
    expect(partial.scenes).toHaveLength(19);
    expect(partial.pendingWhiteboard?.map((row) => row.outlineId)).toEqual(['board-14']);
    expect(partial.pendingWhiteboard?.[0]?.reason).toContain('WB_WRITER_TIMEOUT');
    expect(calls.filter((id) => id === 'board-14')).toHaveLength(4);
    const timeouts = await db.query(
      "SELECT role,model_string,attempt_index,fallback_triggered FROM teaching_model_attempts WHERE outcome='timeout' ORDER BY attempt_index",
    );
    expect(timeouts.rows).toEqual(
      [1, 2, 3, 4].map((attempt_index) => ({
        role: 'primary',
        model_string: 'openai:gpt-6-luna',
        attempt_index,
        fallback_triggered: false,
      })),
    );
    fail = false;
    calls.length = 0;
    callLLM.mockClear();
    const completed = await run(
      {},
      {
        resumeOutlines: {
          outlines: partial.outlines,
          courseTitle: 'Coordinate axes',
          languageDirective: 'English',
        },
        resumeScenes: {
          stageId: partial.id,
          stage: partial.stage,
          scenes: partial.scenes,
          regenerateOutlineIds: ['board-14'],
          sourceServingMapping: {},
          sourceManifest: [],
        },
      },
      await checkpoint(1),
      true,
    );
    expect(calls).toEqual(['board-14']);
    expect(JSON.parse((await recovery.read('dispatch:6'))!).calls).toHaveLength(4);
    expect(JSON.parse((await recovery.read('dispatch:6:resume:1'))!).calls).toHaveLength(1);
    expect(callLLM).toHaveBeenCalledOnce();
    expect(completed.pendingWhiteboard).toBeUndefined();
    expect(completed.scenes.map((s) => s.outlineId)).toEqual(outlines.map((o) => o.id));
    for (const saved of partial.scenes)
      expect(completed.scenes.find((s) => s.id === saved.id)?.actions).toEqual(saved.actions);
  });

  it('checkpoints independent siblings and prefetched quiz after a bad writer without publishing or running dependents', async () => {
    vi.stubEnv('TE_SCENE_CONTENT_CONCURRENCY', '1');
    const parts = new Map<string, string>();
    const recovery = {
      read: async (k: string) => parts.get(k) ?? null,
      save: async (k: string, v: string) => {
        parts.set(k, v);
      },
      discard: async (k: string) => {
        parts.delete(k);
      },
    };
    const regular = callLLM.getMockImplementation()!;
    const outlines = independentPlan();
    outlines[4]!.predecessorEpisodeIds = ['grid-left'];
    const requested: string[] = [];
    callLLM.mockImplementation(
      async (params: { messages: { content: string }[] }, stage: string) => {
        const base = await regular(params, stage);
        const user = params.messages[1]?.content ?? '';
        const id = [...independentEpisodeIds, 'positive-side'].find((id) =>
          user.includes('Episode ID: ' + id),
        );
        if (stage !== 'scene-actions' || !id) return base;
        requested.push(id);
        if (id === 'grid-left')
          return { ...base, text: '{"type":"whiteboard-episode","formatVersion":1}' };
        const result = writerContent(id);
        result.program.steps[0]!.ops = [
          { op: 'line', id: id + '-line', x1: 0, y1: 80, x2: 120, y2: 80 },
        ];
        return { ...base, text: JSON.stringify(result) };
      },
    );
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
        recovery,
      ),
    ).rejects.toThrow();
    expect(parts.has('scene:2')).toBe(false);
    expect(parts.has('scene:3')).toBe(true);
    expect(parts.has('scene:1')).toBe(true);
    expect(parts.has('scene:4')).toBe(false);
    expect(requested).not.toContain('positive-side');
    expect(persist).not.toHaveBeenCalled();
    const resumeOutlines = {
      outlines,
      courseTitle: 'Coordinate axes',
      languageDirective: 'Use English.',
    };
    const partial = await run({}, { resumeOutlines }, recovery, true);
    expect(partial.pendingWhiteboard?.map((p) => p.outlineId)).toEqual([
      'grid-left',
      'positive-side',
    ]);
    expect(partial.scenes.map((s) => s.outlineId)).toEqual(['axis', 'origin-check', 'grid-right']);
    const saved = partial.scenes.find((s) => s.outlineId === 'grid-right')!;
    expect(saved.actions?.length).toBeGreaterThan(0);
    const pronunciation = { code: 'SYMBOL_READING_ARABIC_NAME', message: 'Review the symbol' };
    saved.generationIssues = [
      pronunciation,
      { code: 'WHITEBOARD_LAYOUT_OVERLAP', message: 'Old placement' },
    ];
    saved.visualValidation = {};
    const snapshot = structuredClone(saved);
    requested.length = 0;
    const faulty = callLLM.getMockImplementation()!;
    callLLM.mockImplementation(
      async (params: { messages: { content: string }[] }, stage: string) => {
        const reply = await faulty(params, stage);
        return reply.text === '{"type":"whiteboard-episode","formatVersion":1}'
          ? {
              ...reply,
              text: JSON.stringify({
                ...writerContent('grid-left'),
                program: {
                  ...writerContent('grid-left').program,
                  steps: [
                    {
                      ...writerContent('grid-left').program.steps[0],
                      ops: [{ op: 'line', id: 'grid-left-line', x1: 0, y1: 80, x2: 120, y2: 80 }],
                    },
                  ],
                },
              }),
            }
          : reply;
      },
    );
    const completed = await run(
      {},
      {
        resumeOutlines,
        resumeScenes: {
          stageId: partial.id,
          stage: partial.stage,
          scenes: partial.scenes,
          regenerateOutlineIds: partial.pendingWhiteboard!.map((p) => p.outlineId),
          sourceServingMapping: {},
          sourceManifest: [],
        },
      },
      recovery,
      true,
    );
    expect(requested).toEqual(['grid-left', 'positive-side']);
    expect(completed.pendingWhiteboard).toBeUndefined();
    expect(saved).toEqual(snapshot);
    expect(completed.scenes[2]?.content).toMatchObject({
      program: { steps: [{ ops: [{ id: 'grid-left-line', y1: 130, y2: 130 }] }] },
    });
    expect(completed.scenes[3]).toMatchObject({
      id: saved.id,
      actions: saved.actions,
      generationIssues: [pronunciation],
      content: { program: { steps: [{ ops: [{ id: 'grid-right-line', y1: 230, y2: 230 }] }] } },
    });
    expect(completed.scenes[3]?.visualValidation).toBeUndefined();
    expect(completed.scenes[4]?.content).toMatchObject({
      program: { steps: [{ ops: [{ id: 'positive-side-line', y1: 330, y2: 330 }] }] },
    });
    expect(completed.scenes).toHaveLength(5);
    const settled = structuredClone(completed.scenes);
    providerStages = [];
    const repeated = await run(
      {},
      {
        resumeOutlines,
        resumeScenes: {
          stageId: completed.id,
          stage: completed.stage,
          scenes: structuredClone(settled),
          regenerateOutlineIds: [],
          sourceServingMapping: {},
          sourceManifest: [],
        },
      },
      recovery,
      true,
    );
    expect(repeated.scenes).toEqual(settled);
    expect(providerStages).toEqual([]);
  });

  it.each([
    ['WB_BROWSER_TIMEOUT', 'grid-left'],
    ['WB_BROWSER_TIMEOUT', 'grid-right'],
    ['WB_TEX_PARSE_FAILED', 'grid-left'],
  ] as const)(
    'isolates %s on %s, checkpoints independent scenes, and resumes only necessary work',
    async (fault, failed) => {
      const layout =
        await import('@/lib/server/teaching-package/whiteboard-episode/measured-layout');
      const original = layout.layoutEpisode;
      const spy = vi.spyOn(layout, 'layoutEpisode').mockImplementation(async (content, ...args) => {
        if (content.program.episodeId === failed)
          throw new layout.BoardMeasurementError(
            fault,
            'evaluate',
            2,
            fault === 'WB_TEX_PARSE_FAILED' ? { kind: 'equation', position: 2 } : undefined,
          );
        return original(content, ...args);
      });
      const parts = new Map<string, string>();
      const recovery = {
        read: async (k: string) => parts.get(k) ?? null,
        save: async (k: string, v: string) => {
          parts.set(k, v);
        },
        discard: async (k: string) => {
          parts.delete(k);
        },
      };
      const regular = callLLM.getMockImplementation()!;
      const outlines = independentPlan();
      outlines[4]!.predecessorEpisodeIds = [failed];
      const resumeOutlines = {
        outlines,
        courseTitle: 'Coordinate axes',
        languageDirective: 'Use English.',
      };
      const requested: string[] = [];
      callLLM.mockImplementation(
        async (params: { messages: { content: string }[] }, stage: string) => {
          const base = await regular(params, stage);
          const id = [...independentEpisodeIds, 'positive-side'].find((id) =>
            params.messages[1]?.content.includes('Episode ID: ' + id),
          );
          if (stage !== 'scene-actions' || !id) return base;
          requested.push(id);
          const result = writerContent(id);
          result.program.steps[0]!.ops = [
            { op: 'line', id: id + '-line', x1: 0, y1: 80, x2: 120, y2: 80 },
          ];
          return { ...base, text: JSON.stringify(result) };
        },
      );
      const partial = await run({}, { resumeOutlines }, recovery, true).finally(() =>
        spy.mockRestore(),
      );
      expect(partial.pendingWhiteboard?.map((p) => p.outlineId)).toEqual([failed, 'positive-side']);
      expect(partial.pendingWhiteboard?.[0]?.reason).toContain(fault);
      expect(partial.scenes.map((s) => s.outlineId)).toEqual([
        'axis',
        'origin-check',
        failed === 'grid-left' ? 'grid-right' : 'grid-left',
      ]);
      expect(parts.has(failed === 'grid-left' ? 'scene:2' : 'scene:3')).toBe(
        fault === 'WB_BROWSER_TIMEOUT',
      );
      expect(requested).not.toContain('positive-side');
      requested.length = 0;
      const completed = await run(
        {},
        {
          resumeOutlines,
          resumeScenes: {
            stageId: partial.id,
            stage: partial.stage,
            scenes: partial.scenes,
            regenerateOutlineIds: partial.pendingWhiteboard!.map((p) => p.outlineId),
            sourceServingMapping: {},
            sourceManifest: [],
          },
        },
        recovery,
        true,
      );
      expect(completed.pendingWhiteboard).toBeUndefined();
      expect(completed.scenes).toHaveLength(5);
      for (const [offset, id] of [...independentEpisodeIds, 'positive-side'].entries()) {
        const y = 130 + offset * 100;
        expect(completed.scenes[offset + 2]?.content).toMatchObject({
          program: { steps: [{ ops: [{ id: id + '-line', y1: y, y2: y }] }] },
        });
      }
      expect(requested).toEqual(
        fault === 'WB_BROWSER_TIMEOUT' ? ['positive-side'] : ['grid-left', 'positive-side'],
      );
    },
  );

  it('replays a saved plan and only the validated Writer after a later provider failure', async () => {
    const layout = await import('@/lib/server/teaching-package/whiteboard-episode/measured-layout');
    const placement = vi.spyOn(layout, 'layoutEpisode');
    onTestFinished(() => placement.mockRestore());
    const parts = new Map<string, string>();
    const recovery = {
      read: async (k: string) => parts.get(k) ?? null,
      save: async (k: string, v: string) => {
        parts.set(k, v);
      },
      discard: async (k: string) => {
        parts.delete(k);
      },
    };
    const regular = callLLM.getMockImplementation()!;
    callLLM.mockImplementation(
      async (params: { messages: { content: string }[] }, stage: string) => {
        if (
          stage === 'scene-actions' &&
          params.messages[1]?.content.includes('Episode ID: positive-side')
        ) {
          throw Object.assign(new Error('fixture outage'), { statusCode: 400 });
        }
        return regular(params, stage);
      },
    );
    const finalizeOutlines = (planned: SceneOutline[]) =>
      planned.map((outline) => ({
        ...outline,
        description: outline.description + ' FINALIZED',
      }));
    await expect(run({}, { finalizeOutlines }, recovery)).rejects.toMatchObject({
      code: 'TEACHING_MODEL_UNAVAILABLE',
    });
    expect(persist).not.toHaveBeenCalled();
    expect(parts.has('scene:0')).toBe(true);
    expect(parts.has('scene:1')).toBe(true);
    const plan = JSON.parse(parts.get('plan')!);
    callLLM.mockClear().mockImplementation(regular);
    expect(JSON.stringify(plan)).not.toContain('FINALIZED');
    const result = await run({}, { resumeOutlines: plan, finalizeOutlines }, recovery);
    expect(result.scenes).toHaveLength(3);
    // The plan checkpoint stores raw Writer output, not a retained stage.
    const axes = placement.mock.calls.filter(([content]) => content.program.episodeId === 'axis');
    expect(axes.map((args) => args[3])).toEqual(['initial', 'initial']);
    expect(callLLM.mock.calls.some(([, stage]) => stage === 'scene-content:quiz')).toBe(false);
    const prompts = callLLM.mock.calls.map(([params]) => params.messages[1]?.content);
    expect(prompts.some((p) => p.includes('Episode ID: axis'))).toBe(false);
    expect(prompts.some((p) => p.includes('Episode ID: positive-side'))).toBe(true);
    expect(persist).toHaveBeenCalledOnce();
  });

  it('attributes the final writer failure to the original board in a parallel wave', async () => {
    const { pausedBoardFailure } =
      await import('@/lib/server/teaching-package/whiteboard-episode/pending-reason');
    vi.stubEnv('TE_SCENE_CONTENT_CONCURRENCY', '4');
    const outlines = independentPlan();
    const regular = callLLM.getMockImplementation()!;
    const rightStarted = Promise.withResolvers<void>();
    let overlap = false;
    let leftActive = false;
    callLLM.mockImplementation(
      async (params: { messages: { content: string }[] }, stage: string) => {
        const base = await regular(params, stage);
        const id = independentEpisodeIds.find((id) =>
          params.messages[1]?.content.includes('Episode ID: ' + id),
        );
        if (stage !== 'scene-actions' || !id) return base;
        if (id === 'grid-right') {
          overlap ||= leftActive;
          rightStarted.resolve();
          throw Object.assign(new Error('private'), { statusCode: 429 });
        }
        leftActive = true;
        await rightStarted.promise;
        leftActive = false;
        return { ...base, text: JSON.stringify(writerContent(id)) };
      },
    );
    const error = await run(
      {},
      {
        resumeOutlines: {
          outlines,
          courseTitle: 'Coordinate axes',
          languageDirective: 'Use English.',
        },
      },
    ).catch((error: unknown) => error);
    expect(overlap).toBe(true);
    expect(error).toMatchObject({ code: 'TEACHING_MODEL_UNAVAILABLE' });
    expect(pausedBoardFailure(error, outlines)).toEqual({
      outlineId: 'grid-right',
      code: 'WB_WRITER_RATE_LIMIT',
    });
    expect(persist).not.toHaveBeenCalled();
  });

  it('keeps transport and the correction on the same GPT and charges both before retrying', async () => {
    const regular = callLLM.getMockImplementation()!;
    const prompts: string[] = [];
    callLLM.mockImplementation(
      async (params: { messages: { content: string }[] }, stage: string) => {
        const result = await regular(params, stage);
        const prompt = params.messages[1]?.content ?? '';
        if (stage !== 'scene-actions' || !prompt.includes('Episode ID: axis')) return result;
        prompts.push(prompt);
        if (prompts.length === 1)
          return { ...result, text: '{"type":"whiteboard-episode","formatVersion":1}' };
        if (prompts.length < 4) throw Object.assign(new Error('network'), { statusCode: 503 });
        return result;
      },
    );
    const { scenes } = await run();
    expect(prompts).toHaveLength(4);
    expect(prompts[1]).not.toBe(prompts[0]);
    expect(new Set(prompts.slice(1)).size).toBe(1);
    const attempts = await db.query(
      'SELECT role,model_string FROM teaching_model_attempts WHERE scene_id=$1',
      [scenes[0]!.id],
    );
    expect(attempts.rows).toEqual(
      Array(4).fill({ role: 'primary', model_string: 'openai:gpt-6-luna' }),
    );
  });

  it('records a failed Writer provider attempt with no slide fallback', async () => {
    const regularReply = callLLM.getMockImplementation()!;
    callLLM.mockImplementation(
      async (params: { messages: { content: string }[] }, stage: string) => {
        if (stage === 'scene-actions' && params.messages[1]?.content.includes('Episode ID: axis')) {
          providerStages.push(stage);
          throw Object.assign(new Error('Fixture request rejected'), { statusCode: 400 });
        }
        return regularReply(params, stage);
      },
    );
    await expect(run()).rejects.toMatchObject({ code: 'TEACHING_MODEL_UNAVAILABLE' });
    expect(persist).not.toHaveBeenCalled();
    expect((await ledger()).filter(({ stage }) => stage === 'scene-actions')).toMatchObject([
      { generation_run: 1, scene_id: expect.any(String), outcome: 'request_rejected' },
    ]);
  });

  it('fails the SQL trace when an actual attempt row is changed to the slide stage', async () => {
    await run();
    const row = (await ledger()).find(({ stage }) => stage === 'scene-actions')!;
    await db.query('UPDATE teaching_model_attempts SET stage = $2 WHERE id = $1', [
      row.id,
      'scene-content:slide',
    ]);
    try {
      await expect(requireWhiteboardLedger(db, ledgerScope)).rejects.toThrow(
        'unexpected scene-content:slide ledger row',
      );
      expect(providerStages).not.toContain('scene-content:slide');
    } finally {
      await db.query('UPDATE teaching_model_attempts SET stage = $2 WHERE id = $1', [
        row.id,
        row.stage,
      ]);
    }
  });
});

it('gives explicit source units priority over conflicting figure metadata', () => {
  expect(currencyConflict('التكلفة بالريال', 'Cost in Egyptian Pounds')).toBe(true);
  expect(currencyConflict('ثلاثون ريالًا', 'التكلفة بالجنيه المصري')).toBe(true);
  expect(currencyConflict('تحويل الريال إلى جنيه', 'جنيه')).toBe(false);
  expect(currencyConflict('التكلفة بالريال', 'السعر بالريال')).toBe(false);
});
