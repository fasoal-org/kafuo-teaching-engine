import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

import type { GenerationAttempt } from '@/lib/types/teaching-package';

const mocks = vi.hoisted(() => ({
  startGenerationAttempt: vi.fn(),
  runGenerationAttempt: vi.fn(),
  afterCallbacks: [] as Array<() => unknown>,
  /** Overrides the server provider status for a configured narration route; unset = real. */
  routedStatus: vi.fn(),
  /** Overrides a generation catalogue model's server availability; unset = real. */
  modelAvailability: vi.fn(),
  /** The version's producing attempt a `routePin` reads (plan D-18). */
  retained: vi.fn(),
  /** The pinned request's replay lookup (plan D-18). */
  readByRequestId: vi.fn(),
  /** The pool's raw reads (the pin's frozen-route presence check). */
  poolQuery: vi.fn(),
}));

vi.mock('@/lib/persistence/teaching-package', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/persistence/teaching-package')>()),
  readRetainedVersionContext: (...args: unknown[]) => mocks.retained(...args),
  readAttemptByRequestId: (...args: unknown[]) => mocks.readByRequestId(...args),
}));

vi.mock('@/lib/server/speech/teaching-route', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/server/speech/teaching-route')>();
  return {
    ...actual,
    routedProviderStatus: (providerId: string) =>
      mocks.routedStatus(providerId) ?? actual.routedProviderStatus(providerId),
  };
});

vi.mock('@/lib/server/teaching-model/generation-catalog', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/server/teaching-model/generation-catalog')>();
  return {
    ...actual,
    generationModelAvailability: (model: string) =>
      mocks.modelAvailability(model) ?? actual.generationModelAvailability(model),
  };
});

vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  // Capture after() callbacks so the test can drain them deterministically.
  after: (callback: () => unknown) => {
    mocks.afterCallbacks.push(callback);
  },
}));
vi.mock('@/lib/server/teaching-package/generation', () => ({
  startGenerationAttempt: mocks.startGenerationAttempt,
}));
vi.mock('@/lib/server/teaching-package/generation-runner', () => ({
  runGenerationAttempt: mocks.runGenerationAttempt,
}));
vi.mock('@/lib/persistence/server-provider', () => ({
  getServerPersistenceProvider: async () => ({
    pool: { query: (...args: unknown[]) => mocks.poolQuery(...args) },
  }),
}));

import { POST } from '@/app/api/teaching-packages/generate/route';

const SERVICE_KEY = 'generate-route-key';

function attempt(): GenerationAttempt {
  return {
    id: 'tpa-route-1',
    tenantId: '__legacy__',
    learningItem: { type: 'lesson', id: 'li-route' },
    versionId: null,
    kind: 'initial',
    status: 'queued',
    requestId: null,
    requestDigest: null,
    teachingSkillsContract: null,
    skillPolicyDigest: null,
    generationRuns: 0,
    requestedByActorRef: 'actor-1',
    teachingModel: { key: 'g5', version: 'g5.v1' },
    inputSnapshot: {
      learningItem: { type: 'lesson', id: 'li-route' },
      teachingModel: { key: 'g5', version: 'g5.v1' },
      learningObjectives: [],
      contentUnitRefs: [],
      sourceRefs: [],
      generationContext: {},
      generationOptions: {},
      requirementDigest: '0'.repeat(64),
      requirementPreview: 'preview',
      pdfContentSummary: null,
      requestedAt: 1,
    },
    producedStageId: null,
    stageId: null,
    displacedAt: null,
    stageReleasedAt: null,
    progress: null,
    error: null,
    errorCode: null,
    errorRetryable: null,
    createdAt: 1,
    startedAt: null,
    completedAt: null,
  };
}

const fullBody = {
  learningItem: { type: 'lesson', id: 'li-route' },
  teachingModel: { key: 'g5', version: 'g5.v1' },
  learningObjectives: [
    { objectiveRef: 'obj-1', snapshot: { statement: 'Explain photosynthesis' } },
  ],
  contentUnitRefs: ['cu-1'],
  sourceRefs: ['src-1'],
  generationContext: { unitName: 'Unit 3' },
  generation: {
    requirement: 'Teach photosynthesis',
    pdfContent: { text: 'pdf body text', images: ['data:image/png;base64,AA'] },
    enableWebSearch: true,
    webSearchProviderId: 'tavily',
    webSearchApiKey: 'sk-route-secret',
    webSearchModelId: 'search-x',
    enableImageGeneration: true,
    enableVideoGeneration: true,
    enableTTS: true,
    agentMode: 'generate',
  },
  actorRef: 'actor-1',
  requestId: 'kafuo-req-9',
};

/** A routed subject (R1 contracts §6): `code` is the Backend's routing key. */
const ROUTED_SUBJECT = {
  id: '10',
  name: 'Science',
  code: 'BIOLOGY',
  nameAr: 'العلوم',
  nameEn: 'Science',
  academicLanguage: 'ar',
};

/** A Kafuo-shaped body carrying a routed subject (the default routing mode is enforced). */
function kafuoShapedBody(overrides: Record<string, unknown> = {}) {
  return {
    requestId: 'kafuo-req-77',
    tenantContext: { tenantId: 'tenant-77' },
    actorRef: 'actor-1',
    learningItem: {
      type: 'lesson',
      id: '901',
      title: 'Photosynthesis',
      unit: { id: '12', title: 'Unit 3' },
      curriculum: { id: '5', name: 'Science 5' },
      curriculumVersion: { id: '8', versionLabel: '2026-A' },
      subjectOffering: ROUTED_SUBJECT,
      language: 'ar',
    },
    learningObjectives: [
      { objectiveRef: '7001', snapshot: { statement: 'Explain photosynthesis.' } },
    ],
    teachingModel: {
      key: 'g5',
      version: 'g5.v1',
      flow: [{ stage: 'lesson_introduction', instructions: 'Introduce once.' }],
    },
    contentResource: { id: 'cs-1', url: 'https://r2/pdf' },
    // Kafuo requests carry capability switches only (no provider passthrough).
    generation: { enableTTS: true },
    ...overrides,
  };
}

function post(body: unknown): Promise<Response> {
  return POST(
    new NextRequest('http://localhost/api/teaching-packages/generate', {
      method: 'POST',
      headers: { authorization: `Bearer ${SERVICE_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.afterCallbacks.length = 0;
  vi.unstubAllEnvs();
  vi.stubEnv('DATABASE_URL', 'postgres://generate-route-test');
  vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', SERVICE_KEY);
  mocks.readByRequestId.mockReset();
  mocks.readByRequestId.mockResolvedValue(null);
  mocks.poolQuery.mockReset();
  mocks.poolQuery.mockResolvedValue({ rows: [] });
  mocks.retained.mockReset();
});

describe('POST /api/teaching-packages/generate', () => {
  it('passes the full generation object through and never echoes secrets', async () => {
    const echoed = attempt();
    mocks.startGenerationAttempt.mockResolvedValue({
      attempt: echoed,
      execution: fullBody.generation,
      created: true,
    });

    const response = await post(fullBody);
    expect(response.status).toBe(202);
    const body = await response.json();
    expect(body.attempt.id).toBe('tpa-route-1');
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain('sk-route-secret');
    expect(serialized).not.toContain('pdf body text');

    // startGenerationAttempt received every execution field unchanged.
    expect(mocks.startGenerationAttempt).toHaveBeenCalledTimes(1);
    const [poolArg, request] = mocks.startGenerationAttempt.mock.calls[0]!;
    expect(poolArg).toBeDefined();
    expect(request.generation).toEqual(fullBody.generation);
    expect(request.learningItem).toEqual(fullBody.learningItem);
    expect(request.teachingModel).toEqual(fullBody.teachingModel);
    expect(request.actorRef).toBe('actor-1');
    expect(request.requestId).toBe('kafuo-req-9');
    expect(request.learningObjectives).toEqual(fullBody.learningObjectives);

    // Draining after() hands the identical execution object to the runner.
    expect(mocks.afterCallbacks).toHaveLength(1);
    mocks.afterCallbacks[0]!();
    expect(mocks.runGenerationAttempt).toHaveBeenCalledTimes(1);
    expect(mocks.runGenerationAttempt.mock.calls[0]![0]).toBe('tpa-route-1');
    expect(mocks.runGenerationAttempt.mock.calls[0]![1]).toEqual(fullBody.generation);
  });

  it('forwards versionId for regeneration', async () => {
    mocks.startGenerationAttempt.mockResolvedValue({
      attempt: attempt(),
      execution: fullBody.generation,
      created: true,
    });
    await post({ ...fullBody, versionId: 'tpv-7' });
    expect(mocks.startGenerationAttempt.mock.calls[0]![1].versionId).toBe('tpv-7');
  });

  it('answers a plain 404 when not configured', async () => {
    vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', '');
    expect((await post(fullBody)).status).toBe(404);
  });

  it('refuses a missing service key with 401', async () => {
    const response = await POST(
      new NextRequest('http://localhost/api/teaching-packages/generate', {
        method: 'POST',
        body: JSON.stringify(fullBody),
      }),
    );
    expect(response.status).toBe(401);
  });

  it('rejects a missing actor reference with 400', async () => {
    const response = await post({ ...fullBody, actorRef: undefined });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: { code: 'ACTOR_REQUIRED' } });
  });

  it('maps a legacy body shape to the explicit __legacy__ tenant namespace', async () => {
    mocks.startGenerationAttempt.mockResolvedValue({
      attempt: attempt(),
      execution: fullBody.generation,
      created: true,
    });
    await post(fullBody);
    expect(mocks.startGenerationAttempt.mock.calls[0]![1].tenantId).toBe('__legacy__');
  });

  it('refuses a Kafuo-shaped body without tenantContext with 400 TENANT_REQUIRED', async () => {
    const response = await post({
      ...fullBody,
      contentResource: { id: 'cs-1', url: 'https://r2/pdf' },
    });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: { code: 'TENANT_REQUIRED' } });
    expect(mocks.startGenerationAttempt).not.toHaveBeenCalled();
  });

  it('accepts a Kafuo-shaped body with tenantContext and forwards the tenant', async () => {
    mocks.startGenerationAttempt.mockResolvedValue({
      attempt: attempt(),
      execution: fullBody.generation,
      created: true,
    });
    const response = await post(kafuoShapedBody());
    expect(response.status).toBe(202);
    expect(mocks.startGenerationAttempt.mock.calls[0]![1].tenantId).toBe('tenant-77');
    // The runner receives the normalised subject route and the offering meta.
    mocks.afterCallbacks[0]!();
    const kafuo = mocks.runGenerationAttempt.mock.calls[0]![2];
    expect(kafuo).toMatchObject({ subjectCode: 'BIOLOGY', subjectOffering: ROUTED_SUBJECT });
  });

  describe('Kafuo Release 1 defers generated games', () => {
    const gameEntry = {
      stage: 'lesson_learning_game',
      instructions: 'Play.',
      scenePolicy: {
        sceneTypes: ['interactive'],
        widgetTypes: ['game'],
        cardinality: 'exactly_one',
      },
    };

    it.each([
      [
        'a g5.v5 final-game position',
        {
          key: 'g5',
          version: 'g5.v5',
          flow: [{ stage: 'lesson_introduction', instructions: 'Introduce once.' }, gameEntry],
        },
      ],
      [
        'a policy-less g5.v4 game stage',
        {
          key: 'g5',
          version: 'g5.v4',
          flow: [
            { stage: 'lesson_introduction', instructions: 'Introduce once.' },
            { stage: 'lesson_learning_game', instructions: 'Play.' },
          ],
        },
      ],
      [
        'an interactive position with no widget restriction',
        {
          key: 'g5',
          version: 'g5.v9',
          flow: [
            {
              stage: 'any',
              instructions: 'Do.',
              scenePolicy: { sceneTypes: ['interactive'], cardinality: 'one_or_more' },
            },
          ],
        },
      ],
    ])(
      'refuses %s with 422 GAME_GENERATION_DEFERRED before any attempt exists',
      async (_label, teachingModel) => {
        const response = await post(kafuoShapedBody({ teachingModel }));
        expect(response.status).toBe(422);
        const body = await response.json();
        expect(body.error.code).toBe('GAME_GENERATION_DEFERRED');
        expect(body.error.message).toContain('game-free Teaching Model version');
        expect(mocks.startGenerationAttempt).not.toHaveBeenCalled();
        expect(mocks.afterCallbacks).toHaveLength(0);
      },
    );

    it.each(['slide', 'whiteboard'] as const)(
      'refuses deferred games before starting a %s attempt',
      async (teachingMode) => {
        const response = await post(
          kafuoShapedBody({
            teachingMode,
            teachingModel: {
              key: 'g5',
              version: 'g5.v5',
              flow: [{ stage: 'lesson_introduction', instructions: 'Introduce once.' }, gameEntry],
            },
          }),
        );
        expect(response.status).toBe(422);
        expect((await response.json()).error.code).toBe('GAME_GENERATION_DEFERRED');
        expect(mocks.startGenerationAttempt).not.toHaveBeenCalled();
        expect(mocks.runGenerationAttempt).not.toHaveBeenCalled();
        expect(mocks.afterCallbacks).toHaveLength(0);
      },
    );

    it('accepts a game-free flow (g5.v6 shape)', async () => {
      mocks.startGenerationAttempt.mockResolvedValue({
        attempt: attempt(),
        execution: fullBody.generation,
        created: true,
      });
      const response = await post(
        kafuoShapedBody({
          teachingModel: {
            key: 'g5',
            version: 'g5.v6',
            flow: [
              {
                stage: 'lesson_opener',
                instructions: 'Open.',
                scenePolicy: { sceneTypes: ['slide'], cardinality: 'exactly_one' },
              },
              {
                stage: 'outcome_check_understanding',
                instructions: 'Check.',
                scenePolicy: { sceneTypes: ['quiz'], cardinality: 'exactly_one' },
              },
            ],
          },
        }),
      );
      expect(response.status).toBe(202);
      expect(mocks.startGenerationAttempt).toHaveBeenCalledTimes(1);
    });

    it('leaves the non-Kafuo (legacy) generation path untouched', async () => {
      mocks.startGenerationAttempt.mockResolvedValue({
        attempt: attempt(),
        execution: fullBody.generation,
        created: true,
      });
      const response = await post(fullBody);
      expect(response.status).toBe(202);
    });
  });

  describe('subject routing at the request boundary (R1 contracts §6, AMB-04)', () => {
    it('refuses `code: null` (an unrouted master subject) with 422 SUBJECT_ROUTE_UNAVAILABLE before any attempt exists', async () => {
      const response = await post(
        kafuoShapedBody({
          learningItem: {
            ...kafuoShapedBody().learningItem,
            subjectOffering: { ...ROUTED_SUBJECT, id: '11', name: 'English', code: null },
          },
        }),
      );
      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: 'SUBJECT_ROUTE_UNAVAILABLE' },
      });
      expect(mocks.startGenerationAttempt).not.toHaveBeenCalled();
      expect(mocks.afterCallbacks).toHaveLength(0);
    });

    it('refuses an absent subjectOffering and a code outside the policy table the same way', async () => {
      const { subjectOffering: _absent, ...withoutOffering } = kafuoShapedBody().learningItem;
      for (const learningItem of [
        withoutOffering,
        {
          ...kafuoShapedBody().learningItem,
          subjectOffering: { ...ROUTED_SUBJECT, code: 'FRENCH' },
        },
      ]) {
        const response = await post(kafuoShapedBody({ learningItem }));
        expect(response.status).toBe(422);
        await expect(response.json()).resolves.toMatchObject({
          error: { code: 'SUBJECT_ROUTE_UNAVAILABLE' },
        });
      }
      expect(mocks.startGenerationAttempt).not.toHaveBeenCalled();
    });

    it('normalises the code (trim + upper-case) before the policy lookup', async () => {
      mocks.startGenerationAttempt.mockResolvedValue({
        attempt: attempt(),
        execution: fullBody.generation,
        created: true,
      });
      const response = await post(
        kafuoShapedBody({
          learningItem: {
            ...kafuoShapedBody().learningItem,
            subjectOffering: { ...ROUTED_SUBJECT, code: ' math ' },
          },
        }),
      );
      expect(response.status).toBe(202);
      mocks.afterCallbacks[0]!();
      expect(mocks.runGenerationAttempt.mock.calls[0]![2]).toMatchObject({ subjectCode: 'MATH' });
    });

    it('accepts ENGLISH (the Kafuo routing key for EHG/ENG master subjects) and routes it', async () => {
      mocks.startGenerationAttempt.mockResolvedValue({
        attempt: attempt(),
        execution: fullBody.generation,
        created: true,
      });
      const english = { ...ROUTED_SUBJECT, id: '14', name: 'English', code: 'ENGLISH' };
      const response = await post(
        kafuoShapedBody({
          learningItem: { ...kafuoShapedBody().learningItem, subjectOffering: english },
        }),
      );
      expect(response.status).toBe(202);
      mocks.afterCallbacks[0]!();
      expect(mocks.runGenerationAttempt.mock.calls[0]![2]).toMatchObject({
        subjectCode: 'ENGLISH',
        subjectOffering: english,
      });
    });

    it("accepts an unrouted subject only with TEACHING_SUBJECT_ROUTING=off (today's behaviour)", async () => {
      vi.stubEnv('TEACHING_SUBJECT_ROUTING', 'off');
      mocks.startGenerationAttempt.mockResolvedValue({
        attempt: attempt(),
        execution: fullBody.generation,
        created: true,
      });
      const { subjectOffering: _absent, ...withoutOffering } = kafuoShapedBody().learningItem;
      const response = await post(kafuoShapedBody({ learningItem: withoutOffering }));
      expect(response.status).toBe(202);
      mocks.afterCallbacks[0]!();
      expect(mocks.runGenerationAttempt.mock.calls[0]![2]).toMatchObject({
        subjectCode: null,
        subjectOffering: null,
      });
    });

    it('the legacy body shape is not subject-routed', async () => {
      mocks.startGenerationAttempt.mockResolvedValue({
        attempt: attempt(),
        execution: fullBody.generation,
        created: true,
      });
      const response = await post(fullBody);
      expect(response.status).toBe(202);
    });
  });

  describe('a superadmin-configured narration route (tts-provider-routing plan §3.2, D-7)', () => {
    const REEM = '92f27ee5-d8b9-4c0a-a0c2-f401f6ab0a72';
    const ROUTE = {
      providerId: 'cartesia-tts',
      voiceId: REEM,
      settingKey: 'teaching_tts.route.BIOLOGY',
    };

    // The server provider config is read once per module load, so the
    // provider's state is set through `routedStatus` rather than env stubs.
    afterEach(() => mocks.routedStatus.mockReset());

    it('an available provider: accepted, and the frozen route reaches the runner', async () => {
      mocks.routedStatus.mockReturnValue({ status: 'ok', apiKey: 'server-cartesia-key' });
      mocks.startGenerationAttempt.mockResolvedValue({
        attempt: attempt(),
        execution: fullBody.generation,
        created: true,
      });
      const response = await post(kafuoShapedBody({ narration: { ttsRoute: ROUTE } }));
      expect(response.status).toBe(202);
      mocks.afterCallbacks[0]!();
      expect(mocks.runGenerationAttempt.mock.calls[0]![2]).toMatchObject({
        ttsRoute: {
          routeId: 'configured',
          providerId: 'cartesia-tts',
          modelId: 'sonic-3.6',
          voiceId: REEM,
          language: 'ar',
          settingKey: 'teaching_tts.route.BIOLOGY',
        },
      });
      expect(JSON.stringify(await response.json())).not.toContain('server-cartesia-key');
    });

    it('a missing key → 409 TTS_ROUTE_UNAVAILABLE naming the env var, before any attempt', async () => {
      mocks.routedStatus.mockReturnValue({ status: 'missing-key' });
      const response = await post(kafuoShapedBody({ narration: { ttsRoute: ROUTE } }));
      expect(response.status).toBe(409);
      const json = (await response.json()) as { error: { code: string; message: string } };
      expect(json.error.code).toBe('TTS_ROUTE_UNAVAILABLE');
      expect(json.error.message).toContain('TTS_CARTESIA_API_KEY');
      expect(mocks.startGenerationAttempt).not.toHaveBeenCalled();
      expect(mocks.afterCallbacks).toHaveLength(0);
    });

    it('a disabled provider → 409 TTS_ROUTE_UNAVAILABLE, before any attempt', async () => {
      mocks.routedStatus.mockReturnValue({ status: 'disabled' });
      const response = await post(kafuoShapedBody({ narration: { ttsRoute: ROUTE } }));
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: 'TTS_ROUTE_UNAVAILABLE' },
      });
      expect(mocks.startGenerationAttempt).not.toHaveBeenCalled();
    });

    it('an unknown voice or a language mismatch → 400 TTS_ROUTE_INVALID, before any attempt', async () => {
      mocks.routedStatus.mockReturnValue({ status: 'ok' });
      for (const body of [
        kafuoShapedBody({ narration: { ttsRoute: { ...ROUTE, voiceId: 'unknown-voice' } } }),
        // An English voice on an Arabic lesson (D-5).
        kafuoShapedBody({
          narration: { ttsRoute: { ...ROUTE, providerId: 'openai-tts', voiceId: 'alloy' } },
        }),
      ]) {
        const response = await post(body);
        expect(response.status).toBe(400);
        await expect(response.json()).resolves.toMatchObject({
          error: { code: 'TTS_ROUTE_INVALID' },
        });
      }
      expect(mocks.startGenerationAttempt).not.toHaveBeenCalled();
    });

    it('no route: an unavailable provider changes nothing (default routes keep today)', async () => {
      mocks.routedStatus.mockReturnValue({ status: 'missing-key' });
      mocks.startGenerationAttempt.mockResolvedValue({
        attempt: attempt(),
        execution: fullBody.generation,
        created: true,
      });
      const response = await post(kafuoShapedBody());
      expect(response.status).toBe(202);
      mocks.afterCallbacks[0]!();
      expect(mocks.runGenerationAttempt.mock.calls[0]![2]).not.toHaveProperty('ttsRoute');
    });
  });

  describe('a superadmin-configured generation model route (teaching-generation-model plan D-11)', () => {
    const ROUTE = {
      primary: { model: 'openai:gpt-6.1-terra', thinking: 'medium' },
      fallback: { model: 'qwen:qwen3.7-flash', thinking: 'off' },
      settingKey: 'teaching_generation.route.BIOLOGY',
    };
    const available = { available: true, unavailableReason: null, keyEnvVar: 'X_API_KEY' };
    const missing = (keyEnvVar: string) => ({
      available: false,
      unavailableReason: 'missing-key',
      keyEnvVar,
    });

    // The server provider config is read once per module load, so a model's
    // availability is set through `modelAvailability` rather than env stubs.
    afterEach(() => mocks.modelAvailability.mockReset());

    it('both models available: accepted, and the route reaches the runner', async () => {
      mocks.modelAvailability.mockReturnValue(available);
      mocks.startGenerationAttempt.mockResolvedValue({
        attempt: attempt(),
        execution: fullBody.generation,
        created: true,
      });
      const response = await post(kafuoShapedBody({ modelRoute: ROUTE }));
      expect(response.status).toBe(202);
      mocks.afterCallbacks[0]!();
      expect(mocks.runGenerationAttempt.mock.calls[0]![2]).toMatchObject({
        subjectCode: 'BIOLOGY',
        modelRoute: ROUTE,
      });
    });

    it('a target without a server key → 409 GENERATION_ROUTE_UNAVAILABLE naming the env var, before any attempt', async () => {
      mocks.modelAvailability.mockImplementation((model: string) =>
        model === 'qwen:qwen3.7-flash' ? missing('QWEN_API_KEY') : available,
      );
      const response = await post(kafuoShapedBody({ modelRoute: ROUTE }));
      expect(response.status).toBe(409);
      const json = (await response.json()) as {
        error: { code: string; message: string; details: Record<string, unknown> };
      };
      expect(json.error.code).toBe('GENERATION_ROUTE_UNAVAILABLE');
      expect(json.error.message).toContain('QWEN_API_KEY');
      expect(json.error.details).toEqual({
        model: 'qwen:qwen3.7-flash',
        role: 'fallback',
        reason: 'missing-key',
        keyEnvVar: 'QWEN_API_KEY',
        settingKey: 'teaching_generation.route.BIOLOGY',
      });
      expect(mocks.startGenerationAttempt).not.toHaveBeenCalled();
      expect(mocks.afterCallbacks).toHaveLength(0);
    });

    it('a planning route (§3c) target without a server key → 409 GENERATION_ROUTE_UNAVAILABLE, before any attempt', async () => {
      // package-planner-issue-resolve-plan-2026-11-22 §3c: the same refusal as
      // the generation route, with the planning setting key in the details.
      const PLAN = {
        primary: { model: 'anthropic:claude-opus-5-5', thinking: 'high' },
        fallback: { model: 'openai:gpt-6.1-terra', thinking: 'medium' },
        settingKey: 'teaching_generation.plan_route.BIOLOGY',
      };
      mocks.modelAvailability.mockImplementation((model: string) =>
        model === 'anthropic:claude-opus-5-5' ? missing('ANTHROPIC_API_KEY') : available,
      );
      const response = await post(kafuoShapedBody({ modelRoute: ROUTE, planRoute: PLAN }));
      expect(response.status).toBe(409);
      const json = (await response.json()) as {
        error: { code: string; message: string; details: Record<string, unknown> };
      };
      expect(json.error.code).toBe('GENERATION_ROUTE_UNAVAILABLE');
      expect(json.error.message).toContain('Teaching Engine planning route');
      expect(json.error.details).toEqual({
        model: 'anthropic:claude-opus-5-5',
        role: 'primary',
        reason: 'missing-key',
        keyEnvVar: 'ANTHROPIC_API_KEY',
        settingKey: 'teaching_generation.plan_route.BIOLOGY',
      });
      expect(mocks.startGenerationAttempt).not.toHaveBeenCalled();
      expect(mocks.afterCallbacks).toHaveLength(0);
    });

    it('both routes available: the planning route reaches the runner beside the generation route', async () => {
      const PLAN = {
        primary: { model: 'anthropic:claude-opus-5-5', thinking: 'high' },
        fallback: { model: 'openai:gpt-6.1-terra', thinking: 'medium' },
        settingKey: 'teaching_generation.plan_route.BIOLOGY',
      };
      mocks.modelAvailability.mockReturnValue(available);
      mocks.startGenerationAttempt.mockResolvedValue({
        attempt: attempt(),
        execution: fullBody.generation,
        created: true,
      });
      const response = await post(kafuoShapedBody({ modelRoute: ROUTE, planRoute: PLAN }));
      expect(response.status).toBe(202);
      mocks.afterCallbacks[0]!();
      expect(mocks.runGenerationAttempt.mock.calls[0]![2]).toMatchObject({
        modelRoute: ROUTE,
        planRoute: PLAN,
      });
    });

    it('routePin "original" (plan D-18): the producing attempt’s frozen routes reach the runner, and the new attempt names it', async () => {
      const PLAN = {
        primary: { model: 'anthropic:claude-opus-5-5', thinking: 'high' },
        fallback: { model: 'openai:gpt-6.1-terra', thinking: 'medium' },
        settingKey: 'teaching_generation.plan_route.BIOLOGY',
      };
      mocks.modelAvailability.mockReturnValue(available);
      mocks.retained.mockResolvedValue({
        attemptId: 'tpa-original',
        inputSnapshot: {
          subjectCode: 'BIOLOGY',
          policyVersion: 'configured-2026-11',
          primaryModel: ROUTE.primary.model,
          fallbackModel: ROUTE.fallback.model,
          generationRoute: ROUTE,
          planRoute: PLAN,
        },
        sourceText: null,
        sourceTruncated: false,
      });
      // The raw row holds both frozen routes (well-formed, as the parsed snapshot shows).
      mocks.poolQuery.mockResolvedValue({ rows: [{ has_generation: true, has_plan: true }] });
      // The real admission writes the pin on the new attempt's snapshot; the fake echoes it.
      mocks.startGenerationAttempt.mockImplementation(async (_pool, start) => {
        const created = attempt();
        return {
          attempt: {
            ...created,
            inputSnapshot: { ...created.inputSnapshot, routePin: start.routePin },
          },
          execution: fullBody.generation,
          created: true,
        };
      });
      const response = await post(kafuoShapedBody({ versionId: 'tpv-7', routePin: 'original' }));
      expect(response.status).toBe(202);
      // The 202 echoes the honoured pin (an older TE never does).
      await expect(response.json()).resolves.toMatchObject({
        routePin: { applied: 'original', sourceAttemptId: 'tpa-original' },
      });
      // Tenant-scoped read of the version's producing attempt.
      expect(mocks.retained).toHaveBeenCalledWith(expect.anything(), 'tpv-7', {
        tenantId: 'tenant-77',
      });
      const start = mocks.startGenerationAttempt.mock.calls[0]![1];
      expect(start.routePin).toEqual({ mode: 'original', sourceAttemptId: 'tpa-original' });
      mocks.afterCallbacks[0]!();
      expect(mocks.runGenerationAttempt.mock.calls[0]![2]).toMatchObject({
        routePin: 'original',
        modelRoute: ROUTE,
        planRoute: PLAN,
      });
    });

    it('an unpinned request reads no producing attempt and its 202 carries no routePin', async () => {
      mocks.modelAvailability.mockReturnValue(available);
      mocks.startGenerationAttempt.mockResolvedValue({
        attempt: attempt(),
        execution: fullBody.generation,
        created: true,
      });
      const response = await post(kafuoShapedBody({ versionId: 'tpv-7' }));
      expect(response.status).toBe(202);
      expect(await response.json()).not.toHaveProperty('routePin');
      expect(mocks.retained).not.toHaveBeenCalled();
      expect(mocks.readByRequestId).not.toHaveBeenCalled();
    });

    it('a transport replay of an admitted pinned attempt returns it with its echo, never re-pinning', async () => {
      // The pin could no longer resolve (its attempt is now the producing one, or a key
      // left); the replay must still get the attempt it already made, not a 409.
      mocks.retained.mockResolvedValue(null);
      const existing = {
        ...attempt(),
        id: 'tpa-pinned',
        inputSnapshot: {
          ...attempt().inputSnapshot,
          routePin: { mode: 'original', sourceAttemptId: 'tpa-original' },
        },
      };
      mocks.readByRequestId.mockResolvedValue(existing);
      mocks.startGenerationAttempt.mockResolvedValue({
        attempt: existing,
        execution: fullBody.generation,
        created: false,
      });
      const response = await post(kafuoShapedBody({ versionId: 'tpv-7', routePin: 'original' }));
      expect(response.status).toBe(202);
      await expect(response.json()).resolves.toMatchObject({
        attempt: { id: 'tpa-pinned' },
        routePin: { applied: 'original', sourceAttemptId: 'tpa-original' },
      });
      // The lookup used the request's own aggregate and requestId.
      expect(mocks.readByRequestId).toHaveBeenCalledWith(
        expect.anything(),
        { tenantId: 'tenant-77', learningItem: { type: 'lesson', id: '901' } },
        'kafuo-req-77',
      );
      expect(mocks.retained).not.toHaveBeenCalled();
      expect(mocks.afterCallbacks).toHaveLength(0);
    });

    it('a malformed frozen planning route under a pin → 409 ORIGINAL_ROUTE_UNAVAILABLE, never planning on the generation route', async () => {
      mocks.modelAvailability.mockReturnValue(available);
      mocks.retained.mockResolvedValue({
        attemptId: 'tpa-original',
        // readRetainedVersionContext already dropped the malformed planRoute.
        inputSnapshot: {
          subjectCode: 'BIOLOGY',
          policyVersion: 'configured-2026-11',
          generationRoute: ROUTE,
        },
        sourceText: null,
        sourceTruncated: false,
      });
      mocks.poolQuery.mockResolvedValue({ rows: [{ has_generation: true, has_plan: true }] });
      const response = await post(kafuoShapedBody({ versionId: 'tpv-7', routePin: 'original' }));
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: 'ORIGINAL_ROUTE_UNAVAILABLE', details: { field: 'planRoute' } },
      });
      expect(mocks.startGenerationAttempt).not.toHaveBeenCalled();
    });

    it('routePin "original" on an original whose code table is no longer today’s → 409 ORIGINAL_ROUTE_UNAVAILABLE, before any attempt', async () => {
      mocks.modelAvailability.mockReturnValue(available);
      mocks.retained.mockResolvedValue({
        attemptId: 'tpa-original',
        inputSnapshot: {
          subjectCode: 'BIOLOGY',
          policyVersion: 'r1-2026-09',
          // retired from the table on 31 Oct 2026
          primaryModel: 'openai:gpt-5.6-luna',
          fallbackModel: 'qwen:qwen3.7-flash',
        },
        sourceText: null,
        sourceTruncated: false,
      });
      const response = await post(kafuoShapedBody({ versionId: 'tpv-7', routePin: 'original' }));
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        error: {
          code: 'ORIGINAL_ROUTE_UNAVAILABLE',
          details: { versionId: 'tpv-7', sourceAttemptId: 'tpa-original' },
        },
      });
      expect(mocks.startGenerationAttempt).not.toHaveBeenCalled();
      expect(mocks.afterCallbacks).toHaveLength(0);
    });

    it('the primary is checked first', async () => {
      mocks.modelAvailability.mockReturnValue(missing('OPENAI_API_KEY'));
      const response = await post(kafuoShapedBody({ modelRoute: ROUTE }));
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: 'GENERATION_ROUTE_UNAVAILABLE', details: { role: 'primary' } },
      });
      expect(mocks.startGenerationAttempt).not.toHaveBeenCalled();
    });

    it('a route outside the catalogue → 400 GENERATION_ROUTE_INVALID, before any attempt', async () => {
      mocks.modelAvailability.mockReturnValue(available);
      for (const modelRoute of [
        { ...ROUTE, primary: { model: 'openai:gpt-5-nano', thinking: 'low' } },
        { ...ROUTE, primary: { ...ROUTE.primary, thinking: 'on' } },
        { ...ROUTE, fallback: ROUTE.primary },
        { ...ROUTE, settingKey: 'teaching_generation.route.' },
      ]) {
        const response = await post(kafuoShapedBody({ modelRoute }));
        expect(response.status).toBe(400);
        await expect(response.json()).resolves.toMatchObject({
          error: { code: 'GENERATION_ROUTE_INVALID' },
        });
      }
      expect(mocks.startGenerationAttempt).not.toHaveBeenCalled();
      expect(mocks.afterCallbacks).toHaveLength(0);
    });

    it('TEACHING_SUBJECT_ROUTING=off ignores the route: no availability check', async () => {
      vi.stubEnv('TEACHING_SUBJECT_ROUTING', 'off');
      mocks.modelAvailability.mockReturnValue(missing('OPENAI_API_KEY'));
      mocks.startGenerationAttempt.mockResolvedValue({
        attempt: attempt(),
        execution: fullBody.generation,
        created: true,
      });
      const response = await post(kafuoShapedBody({ modelRoute: ROUTE }));
      expect(response.status).toBe(202);
      expect(mocks.modelAvailability).not.toHaveBeenCalled();
    });

    it('no route: an unavailable model changes nothing (the table keeps today)', async () => {
      mocks.modelAvailability.mockReturnValue(missing('OPENAI_API_KEY'));
      mocks.startGenerationAttempt.mockResolvedValue({
        attempt: attempt(),
        execution: fullBody.generation,
        created: true,
      });
      const response = await post(kafuoShapedBody());
      expect(response.status).toBe(202);
      mocks.afterCallbacks[0]!();
      expect(mocks.runGenerationAttempt.mock.calls[0]![2]).not.toHaveProperty('modelRoute');
      expect(mocks.modelAvailability).not.toHaveBeenCalled();
    });
  });

  describe('teachingMode echo (Whiteboard Teaching Mode plan v1.2 S1, WB-C01)', () => {
    /** The real admission keeps the start's mode fields on the snapshot; the fake does too. */
    function admitKeepingMode(created = true) {
      mocks.startGenerationAttempt.mockImplementation(async (_pool, start) => {
        const made = attempt();
        return {
          attempt: {
            ...made,
            inputSnapshot: {
              ...made.inputSnapshot,
              ...(start.teachingMode ? { teachingMode: start.teachingMode } : {}),
              ...(start.resolvedTeachingMode
                ? { resolvedTeachingMode: start.resolvedTeachingMode }
                : {}),
            },
          },
          execution: fullBody.generation,
          created,
        };
      });
    }

    it('admits recovery only for native whiteboards and keeps the semantic digest stable', async () => {
      admitKeepingMode();
      const resumeFailedAttemptId = 'tpa-123456789012';
      const candidate = kafuoShapedBody({ teachingMode: 'whiteboard' });
      candidate.teachingModel.version = 'g5.v16';
      expect((await post(candidate)).status).toBe(202);
      expect((await post({ ...candidate, resumeFailedAttemptId })).status).toBe(202);
      const calls = mocks.startGenerationAttempt.mock.calls;
      expect(calls[1]![1]).toMatchObject({
        resumeFailedAttemptId,
        requestDigest: calls[0]![1].requestDigest,
      });
      expect(
        (await post({ ...candidate, teachingMode: 'slide', resumeFailedAttemptId })).status,
      ).toBe(400);
      expect((await post({ ...candidate, resumeFailedAttemptId: 'bad' })).status).toBe(400);
      expect(calls).toHaveLength(2);
    });

    it.each(['slide', 'whiteboard', 'automatic'])(
      'echoes "%s" as sent at the top level of the 202, and hands it to admission and the runner',
      async (mode) => {
        admitKeepingMode();
        const candidate = kafuoShapedBody({ teachingMode: mode });
        if (mode === 'whiteboard') candidate.teachingModel.version = 'g5.v16';
        const response = await post(candidate);
        expect(response.status).toBe(202);
        const body = await response.json();
        // `automatic` is echoed as `automatic`, never as a resolved mode.
        expect(body.teachingMode).toBe(mode);
        const start = mocks.startGenerationAttempt.mock.calls[0]![1];
        expect(start.teachingMode).toBe(mode);
        expect(start.resolvedTeachingMode).toBe(mode === 'automatic' ? undefined : mode);
        mocks.afterCallbacks[0]!();
        expect(mocks.runGenerationAttempt.mock.calls[0]![2]).toMatchObject({ teachingMode: mode });
      },
    );

    it.each(['g5.v15', 'g5.v17'])(
      'refuses Whiteboard-Only on %s before creating an attempt',
      async (version) => {
        const candidate = kafuoShapedBody({ teachingMode: 'whiteboard' });
        candidate.teachingModel.version = version;
        const response = await post(candidate);
        expect(response.status).toBe(409);
        await expect(response.json()).resolves.toMatchObject({
          error: { code: 'SCENE_RUNTIME_UNAVAILABLE' },
        });
        expect(mocks.startGenerationAttempt).not.toHaveBeenCalled();
        expect(mocks.afterCallbacks).toHaveLength(0);
      },
    );

    it('a replayed attempt echoes the mode it was admitted with, and runs nothing', async () => {
      admitKeepingMode(false);
      const response = await post(kafuoShapedBody({ teachingMode: 'automatic' }));
      expect(response.status).toBe(202);
      await expect(response.json()).resolves.toMatchObject({ teachingMode: 'automatic' });
      expect(mocks.afterCallbacks).toHaveLength(0);
    });

    it('no mode: the 202 carries the attempt alone, and admission and the runner see no mode', async () => {
      admitKeepingMode();
      const response = await post(kafuoShapedBody());
      expect(response.status).toBe(202);
      expect(Object.keys(await response.json())).toEqual(['attempt']);
      expect(mocks.startGenerationAttempt.mock.calls[0]![1]).not.toHaveProperty('teachingMode');
      mocks.afterCallbacks[0]!();
      expect(mocks.runGenerationAttempt.mock.calls[0]![2]).not.toHaveProperty('teachingMode');
    });

    it('an unknown mode is refused with 400 INVALID_REQUEST before any attempt', async () => {
      for (const teachingMode of ['board', 'AUTOMATIC', null]) {
        const response = await post(kafuoShapedBody({ teachingMode }));
        expect(response.status).toBe(400);
        await expect(response.json()).resolves.toMatchObject({
          error: { code: 'INVALID_REQUEST' },
        });
      }
      expect(mocks.startGenerationAttempt).not.toHaveBeenCalled();
      expect(mocks.afterCallbacks).toHaveLength(0);
    });
  });

  it('rejects a learningItem that tries to carry tenantId', async () => {
    const response = await post({
      ...fullBody,
      tenantContext: { tenantId: 'tenant-77' },
      contentResource: { id: 'cs-1', url: 'https://r2/pdf' },
      learningItem: { ...fullBody.learningItem, tenantId: 'tenant-evil' },
    });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: { code: 'INVALID_REQUEST' } });
  });

  describe('idempotency replays are returned, never re-executed', () => {
    /** A Kafuo-shaped body, so both route paths can be driven from one place. */
    const kafuoBody = kafuoShapedBody({ requestId: 'kafuo-req-replay' });

    it.each([
      ['legacy', () => fullBody],
      ['Kafuo-shaped', () => kafuoBody],
    ])(
      'schedules exactly one runner callback for a newly created attempt (%s)',
      async (_label, body) => {
        mocks.startGenerationAttempt.mockResolvedValue({
          attempt: attempt(),
          execution: fullBody.generation,
          created: true,
        });

        const response = await post(body());
        expect(response.status).toBe(202);
        await expect(response.json()).resolves.toMatchObject({ attempt: { id: 'tpa-route-1' } });
        expect(mocks.afterCallbacks).toHaveLength(1);
        mocks.afterCallbacks[0]!();
        expect(mocks.runGenerationAttempt).toHaveBeenCalledTimes(1);
      },
    );

    // The confirmed production failure: the Admin replayed one idempotency key,
    // Kafuo replayed the requestId, and the route re-ran the FAILED attempt —
    // which flipped it back to `running` and died as ATTEMPT_RECLAIMED_STALE.
    // Without a verified queued recovery marker no status may schedule a worker.
    it('redelivers a verified queued replay for the runner claim', async () => {
      mocks.startGenerationAttempt.mockResolvedValue({
        attempt: attempt(),
        execution: fullBody.generation,
        created: false,
        recoverQueued: true,
      });
      expect((await post(kafuoBody)).status).toBe(202);
      expect(mocks.afterCallbacks).toHaveLength(1);
    });
    const statuses = ['queued', 'running', 'succeeded', 'failed'] as const;
    for (const shape of ['legacy', 'Kafuo-shaped'] as const) {
      it.each(statuses)(
        `schedules no callback for a replayed %s attempt (${shape})`,
        async (status) => {
          const replayed: GenerationAttempt = { ...attempt(), status };
          mocks.startGenerationAttempt.mockResolvedValue({
            attempt: replayed,
            execution: fullBody.generation,
            created: false,
          });

          const response = await post(shape === 'legacy' ? fullBody : kafuoBody);

          // The 202 and the attempt body are unchanged — only the execution is
          // withheld.
          expect(response.status).toBe(202);
          await expect(response.json()).resolves.toMatchObject({
            attempt: { id: 'tpa-route-1', status },
          });
          expect(mocks.afterCallbacks).toHaveLength(0);
          expect(mocks.runGenerationAttempt).not.toHaveBeenCalled();
        },
      );
    }
  });

  it('maps GENERATION_IN_PROGRESS to 409', async () => {
    const { TeachingPackageError } = await import('@/lib/server/teaching-package/errors');
    mocks.startGenerationAttempt.mockRejectedValue(
      new TeachingPackageError('GENERATION_IN_PROGRESS', 'already running'),
    );
    const response = await post(fullBody);
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'GENERATION_IN_PROGRESS' },
    });
    expect(mocks.afterCallbacks).toHaveLength(0);
  });
});
