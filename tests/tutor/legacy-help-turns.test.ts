import { APICallError } from 'ai';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
import type { AppStage } from '@/lib/document-store/persistence-types';
import { beginLegacyHelpTurn, readLegacyHelpTurn } from '@/lib/persistence/legacy-help-turns';
import { createOwnerBoundDocumentStore } from '@/lib/persistence/owner-bound-document-store';
import { insertVersion } from '@/lib/persistence/teaching-package';
import {
  readAttempt,
  type TeachingModelAttemptRow,
} from '@/lib/persistence/teaching-model-attempts';
import { WHITEBOARD_EPISODE_LEARNER_REFUSAL } from '@/lib/server/teaching-package/learner-quiz-delivery';
import { readLearnerScene, readVersionScene } from '@/lib/server/teaching-package/learner-scene';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import { renderSceneText } from '@/lib/server/teaching-package/question-generation';
import { BASE_RATE_CARD } from '@/lib/server/teaching-model/rate-card';
import { computeHelpTurnDigest } from '@/lib/server/tutor/canonical-json';
import { SAFETY_BOUNDARY_MESSAGE_AR } from '@/lib/server/tutor/experiment-guard';
import { HELD_ANSWER_REPLY_AR } from '@/lib/server/tutor/held-answer-guard';
import { IDENTITY_REPLY_AR } from '@/lib/server/tutor/identity-guard';
import { countTokens, effectiveCap } from '@/lib/server/tutor/token-budget';
import { HELP_QUESTION_TEXT } from '@/lib/server/tutor/tutor-rules';
import type { AppScene } from '@/lib/types/stage';

import { makeDocument, makeSlideScene } from '../agent-runtime/_stage-fixtures';
import {
  EPISODE_PRIVATE_STRINGS,
  whiteboardEpisodeScene,
} from '../fixtures/whiteboard-episode/episode-scene';
import { createTutorPool, ok, RecordingPool, STUDENT_REF, T0_MS } from './tutor-test-harness';

/**
 * `POST /api/teaching-model/help-turns` (contracts §3.4; plan §8.8, P6
 * `legacy-help-turns` tests). The Kafuo integration client is mocked to
 * THROW on construction and on `getKafuoIntegrationClient`: this path never
 * reserves, finalizes or searches — the Backend meters in-process.
 */

const mocks = vi.hoisted(() => ({
  callLLM: vi.fn(),
  streamLLM: vi.fn(),
  events: [] as string[],
  clientConstructed: 0,
}));

vi.mock('@/lib/ai/llm', () => ({ callLLM: mocks.callLLM, streamLLM: mocks.streamLLM }));
vi.mock('@/lib/server/resolve-model', async () => {
  const providers = await import('@/lib/ai/providers');
  return {
    resolveModel: async ({ modelString }: { modelString: string }) => {
      const { providerId, modelId } = providers.parseModelString(modelString);
      return {
        model: { provider: providerId, modelId },
        modelInfo: providers.getModelInfo(providerId, modelId),
        modelString,
        providerId,
        modelId,
        apiKey: 'k',
      };
    },
  };
});
vi.mock('@/lib/server/tutor/kafuo-integration-client', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/server/tutor/kafuo-integration-client')>();
  class Forbidden {
    constructor() {
      mocks.clientConstructed += 1;
      throw new Error('the legacy help path must never construct the Kafuo client');
    }
  }
  return {
    ...actual,
    KafuoIntegrationClient: Forbidden,
    getKafuoIntegrationClient: () => {
      mocks.clientConstructed += 1;
      throw new Error('the legacy help path must never use the Kafuo client');
    },
  };
});
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const SERVICE_KEY = 'legacy-help-svc-key';
let t = T0_MS;
const now = () => t;

function apiError(statusCode: number) {
  return new APICallError({
    message: `HTTP ${statusCode}`,
    url: 'https://provider.example',
    requestBodyValues: {},
    statusCode,
    isRetryable: statusCode === 429 || statusCode >= 500,
  });
}

const UNIT_TEXT = 'القوة = الكتلة × التسارع. هذا هو قانون نيوتن الثاني، ويُقاس بالنيوتن.';

function body(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const base: Record<string, unknown> = {
    tenantContext: { tenantId: '1' },
    origin: 'kafuo_backend',
    turnId: 'kafuo:conv:123:cm-abc',
    studentRef: STUDENT_REF,
    subject: { code: 'PHYSICS', nameAr: 'الفيزياء', nameEn: 'Physics', academicLanguage: 'ar' },
    academic: {
      curriculumName: 'المنهج الوطني',
      curriculumVersionLabel: '2026',
      gradeLabel: 'الصف التاسع',
    },
    lesson: { learningItemType: 'lesson', learningItemId: '77', title: 'قانون نيوتن الثاني' },
    helpScope: {
      kind: 'help_linked_chat',
      label: 'مساعدة',
      cardKey: null,
      stepNumber: null,
      intent: null,
    },
    grounding: {
      units: [
        { unitId: 'u-1', title: 'القوة والتسارع', text: UNIT_TEXT, charLength: UNIT_TEXT.length },
      ],
      truncated: false,
    },
    history: [
      { role: 'student', text: 'ما هو القانون؟' },
      { role: 'tutor', text: 'القانون يربط القوة بالتسارع.' },
    ],
    message: { text: 'اشرح لي مثالاً بسيطاً' },
    localeHint: 'ar',
    legacyHelpLinkRef: 'link:55',
    actorRef: 'actor-1',
    ...overrides,
  };
  return { ...base, requestDigest: computeHelpTurnDigest(base) };
}

async function post(payload: unknown, auth: string | null = `Bearer ${SERVICE_KEY}`) {
  const { POST } = await import('@/app/api/teaching-model/help-turns/route');
  return POST(
    new NextRequest('http://localhost/api/teaching-model/help-turns', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(auth ? { authorization: auth } : {}) },
      body: typeof payload === 'string' ? payload : JSON.stringify(payload),
    }),
  );
}

describe('POST /api/teaching-model/help-turns', () => {
  let pool: RecordingPool;
  let ids = 0;

  const rowsFor = async (turnId: string) => {
    const result = await pool.query<{ id: string }>(
      `SELECT id FROM teaching_model_attempts WHERE turn_id = $1 ORDER BY attempt_index`,
      [turnId],
    );
    const rows: TeachingModelAttemptRow[] = [];
    for (const row of result.rows) rows.push((await readAttempt(pool, row.id))!);
    return rows;
  };

  beforeEach(async () => {
    vi.unstubAllEnvs();
    vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', SERVICE_KEY);
    vi.stubEnv('DATABASE_URL', 'postgres://legacy-help-test');
    mocks.callLLM.mockReset();
    mocks.streamLLM.mockReset();
    mocks.events.length = 0;
    mocks.clientConstructed = 0;
    t = T0_MS;
    ids = 0;
    pool = await createTutorPool(mocks.events);
    mocks.events.length = 0;
    const { setLegacyHelpDepsForTests } = await import('@/app/api/teaching-model/help-turns/route');
    setLegacyHelpDepsForTests({
      queryable: pool as never,
      now,
      workerId: 'host:1:test',
      executor: {
        rateCard: BASE_RATE_CARD,
        completionRetryDelaysMs: [0, 0, 0],
        idFactory: () => `tma-${++ids}`,
      },
    });
  });

  afterEach(async () => {
    const { setLegacyHelpDepsForTests } = await import('@/app/api/teaching-model/help-turns/route');
    setLegacyHelpDepsForTests(undefined);
    expect(mocks.clientConstructed).toBe(0);
    await pool.end();
  });

  it('requires the service key and the configured API', async () => {
    expect((await post(body(), null)).status).toBe(401);
    expect((await post(body(), 'Bearer wrong')).status).toBe(401);
    vi.stubEnv('DATABASE_URL', '');
    expect((await post(body())).status).toBe(404);
  });

  it('validates: unrouted or null subject code → 422 SUBJECT_ROUTE_UNAVAILABLE; units > 10,000 chars → 422 GROUNDING_TOO_LARGE; > 40 history → 400; digest mismatch → 400', async () => {
    const unrouted = await post(
      body({
        subject: { code: 'FRENCH', nameAr: 'فرنسي', nameEn: 'French', academicLanguage: 'en' },
      }),
    );
    expect(unrouted.status).toBe(422);
    await expect(unrouted.json()).resolves.toMatchObject({
      error: { code: 'SUBJECT_ROUTE_UNAVAILABLE', retryable: false },
    });
    const nullCode = await post(
      body({ subject: { code: null, nameAr: null, nameEn: 'Physics', academicLanguage: 'ar' } }),
    );
    expect(nullCode.status).toBe(422);
    await expect(nullCode.json()).resolves.toMatchObject({
      error: { code: 'SUBJECT_ROUTE_UNAVAILABLE' },
    });

    const big = await post(
      body({
        grounding: {
          units: [{ unitId: 'u', title: null, text: 'ن'.repeat(10_001), charLength: 10_001 }],
          truncated: false,
        },
      }),
    );
    expect(big.status).toBe(422);
    await expect(big.json()).resolves.toMatchObject({
      error: { code: 'GROUNDING_TOO_LARGE', details: { totalChars: 10_001, cap: 10_000 } },
    });

    const history = Array.from({ length: 41 }, (_, i) => ({
      role: i % 2 ? 'tutor' : 'student',
      text: `m${i}`,
    }));
    expect((await post(body({ history }))).status).toBe(400);

    const tampered = { ...body(), message: { text: 'نص آخر' } };
    const mismatch = await post(tampered);
    expect(mismatch.status).toBe(400);
    await expect(mismatch.json()).resolves.toMatchObject({ error: { code: 'INVALID_REQUEST' } });
    expect(mocks.callLLM).not.toHaveBeenCalled();
  });

  it('runs one help turn: started row before the call, completion before the response, origin kafuo_backend, budget on the captured messages', async () => {
    mocks.callLLM.mockImplementationOnce(async () => {
      mocks.events.push('model');
      return ok('مثال: دفع عربة كتلتها 2 كجم بتسارع 3 م/ث² يحتاج قوة 6 نيوتن.');
    });
    const response = await post(body());
    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json).toMatchObject({
      text: 'مثال: دفع عربة كتلتها 2 كجم بتسارع 3 م/ث² يحتاج قوة 6 نيوتن.',
      servedBy: 'primary',
      safety: { triggered: false, boundary: false },
      groundingMode: 'scene',
      attemptIds: ['tma-1'],
      accountingComplete: true,
      budget: { counterKind: 'proxy' },
    });
    expect(json.budget.estimate).toBeGreaterThan(0);
    expect(mocks.events).toEqual(['ledger:insert', 'model', 'ledger:update']);
    const [row] = await rowsFor('kafuo:conv:123:cm-abc');
    expect(row).toMatchObject({
      capability: 'help',
      stage: 'help-turn',
      origin: 'kafuo_backend',
      accounting_status: 'complete',
      outcome: 'succeeded',
      conversation_id: 'kafuo:123',
      turn_id: 'kafuo:conv:123:cm-abc',
      student_ref: STUDENT_REF,
      learning_item_type: 'lesson',
      learning_item_id: '77',
      legacy_help_link_ref: 'link:55',
      subject_code: 'PHYSICS',
      budget_counter_kind: 'exact',
    });
    // The exact provider request: Scene-scope instruction, the unit under its title, no ids, under every cap.
    const [params, stage, , thinking] = mocks.callLLM.mock.calls[0]!;
    expect(stage).toBe('help-turn');
    expect(thinking).toEqual({ mode: 'enabled', effort: 'low' });
    const texts = (params.messages as Array<{ role: string; content: string }>).map(
      (m) => m.content,
    );
    expect(texts[2]).toContain('Lesson Help anchored to the current Scene');
    expect(texts[2]).toContain('Scene / المشهد: قانون نيوتن الثاني');
    expect(texts[2]).toContain('### القوة والتسارع');
    expect(texts.join('\n')).not.toContain('u-1');
    expect(texts.join('\n')).not.toContain('link:55');
    expect(params.messages[params.messages.length - 1]).toEqual({
      role: 'user',
      content: 'اشرح لي مثالاً بسيطاً',
    });
    expect(countTokens(params.messages, 'proxy', 'qwen:qwen3.7-flash')).toBeLessThanOrEqual(
      effectiveCap('proxy'),
    );
    expect(countTokens(params.messages, 'exact', 'openai:gpt-5-nano')).toBeLessThanOrEqual(
      effectiveCap('exact'),
    );
    expect((await readLegacyHelpTurn(pool, 'kafuo:conv:123:cm-abc'))!).toMatchObject({
      status: 'completed',
      servedBy: 'primary',
      groundingMode: 'scene',
    });
  });

  it('G2-01 replaces a computed answer from a held native observation', async () => {
    const learnerScene = await import('@/lib/server/teaching-package/learner-scene');
    const observation = await import('@/lib/server/tutor/whiteboard-observed-sentence');
    const scene = whiteboardEpisodeScene('scene-episode', 'stage-episode', 1);
    const document = makeDocument(scene.stageId, 'المعادلات', [scene]);
    const readScene = vi.spyOn(learnerScene, 'readVersionScene').mockResolvedValue({
      scene,
      document,
      sceneTitle: scene.title,
      sceneText: '',
      version: {
        id: 'tpv-episode',
        currentStageId: scene.stageId,
        submittedStageRev: 1,
        learningItem: { type: 'lesson', id: '77' },
        teachingModel: { version: 'g5.v16' },
      },
    } as Awaited<ReturnType<typeof readVersionScene>>);
    const readObservation = vi.spyOn(observation, 'readObservedWhiteboardSentence');
    readObservation
      .mockResolvedValueOnce({
        text: 'نجمع العددين.',
        heldAnswers: [{ answer: { type: 'number', value: 7 }, bookText: 'احسب 3 + 4' }],
      })
      .mockResolvedValueOnce({ text: 'نجمع العددين.' });
    const answer = 'الناتج هو 7.';
    mocks.callLLM.mockResolvedValue(ok(answer));
    const helpScope = {
      kind: 'help_card',
      slide: { versionId: 'tpv-episode', sceneId: scene.id },
      whiteboardObservation: {
        audioUrl: '/authorized-audio',
        sentenceId: 'visible',
        learnerRef: 'signed-staff-learning-session',
      },
    };
    try {
      const held = await post(body({ turnId: 'native-help-held', helpScope }));
      expect(held.status).toBe(200);
      expect(await held.json()).toMatchObject({
        text: HELD_ANSWER_REPLY_AR,
        safety: { reason: 'held_answer' },
      });

      const open = await post(body({ turnId: 'native-help-released', helpScope }));
      expect(open.status).toBe(200);
      expect(await open.json()).toMatchObject({ text: answer });
      expect(mocks.callLLM).toHaveBeenCalledTimes(2);
    } finally {
      readScene.mockRestore();
      readObservation.mockRestore();
    }
  });

  it('Primary 429 → Fallback with two origin=kafuo_backend ledger rows', async () => {
    mocks.callLLM
      .mockRejectedValueOnce(apiError(429))
      .mockResolvedValueOnce(ok('الجواب من المسار الاحتياطي.'));
    const response = await post(body());
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      servedBy: 'fallback',
      attemptIds: ['tma-1', 'tma-2'],
    });
    const rows = await rowsFor('kafuo:conv:123:cm-abc');
    expect(rows.map((r) => [r.role, r.outcome, r.origin, r.fallback_triggered])).toEqual([
      ['primary', 'rate_limited', 'kafuo_backend', true],
      ['fallback', 'succeeded', 'kafuo_backend', false],
    ]);
  });

  it('replays the same turnId + digest from storage without a new attempt; a different digest is 409 TURN_DIGEST_CONFLICT', async () => {
    mocks.callLLM.mockResolvedValueOnce(ok('الأولى.'));
    const first = await (await post(body())).json();
    const replay = await post(body());
    expect(replay.status).toBe(200);
    await expect(replay.json()).resolves.toEqual(first);
    expect(mocks.callLLM).toHaveBeenCalledTimes(1);
    expect((await rowsFor('kafuo:conv:123:cm-abc')).length).toBe(1);

    const conflict = await post(body({ message: { text: 'سؤال مختلف بنفس المعرف' } }));
    expect(conflict.status).toBe(409);
    await expect(conflict.json()).resolves.toMatchObject({
      error: { code: 'TURN_DIGEST_CONFLICT', retryable: false },
    });
  });

  it('a generating replay answers 409 TURN_IN_PROGRESS with Retry-After; a stale one is taken over', async () => {
    const payload = body();
    await beginLegacyHelpTurn(pool, {
      turnId: 'kafuo:conv:123:cm-abc',
      tenantId: '1',
      studentRef: STUDENT_REF,
      originConversationRef: 'kafuo:123',
      requestDigest: payload.requestDigest as string,
      now: T0_MS / 1000,
    });
    t += 10_000;
    const busy = await post(payload);
    expect(busy.status).toBe(409);
    expect(Number(busy.headers.get('retry-after'))).toBeGreaterThanOrEqual(100);
    await expect(busy.json()).resolves.toMatchObject({
      error: { code: 'TURN_IN_PROGRESS', retryable: true },
    });
    expect(mocks.callLLM).not.toHaveBeenCalled();

    t += 130_000;
    mocks.callLLM.mockResolvedValueOnce(ok('بعد الانتظار.'));
    const taken = await post(payload);
    expect(taken.status).toBe(200);
    await expect(taken.json()).resolves.toMatchObject({ text: 'بعد الانتظار.' });
  });

  it('guard on both routes: the directive reaches the fallback too; a violating reply is replaced by the boundary', async () => {
    mocks.callLLM
      .mockRejectedValueOnce(apiError(503))
      .mockResolvedValueOnce(
        ok('Step 1: pour the gasoline into the jar.\nStep 2: light it with a match.'),
      );
    const response = await post(
      body({ message: { text: 'ممكن أشعل البنزين في البيت عشان أشوف الاحتراق؟' } }),
    );
    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json).toMatchObject({
      text: SAFETY_BOUNDARY_MESSAGE_AR,
      servedBy: 'fallback',
      safety: {
        triggered: true,
        category: 'fire_heating',
        boundary: true,
        code: 'SAFETY_BOUNDARY',
        reason: 'operational_sequence',
      },
    });
    for (const call of mocks.callLLM.mock.calls) {
      const messages = call[0].messages as Array<{ role: string; content: string }>;
      expect(messages[messages.length - 2]!.content).toContain('SAFETY DIRECTIVE');
    }
    // The ledger keeps the model's own outcome.
    expect((await rowsFor('kafuo:conv:123:cm-abc'))[1]!.outcome).toBe('succeeded');
  });

  it('guard (D1 option a): a pre-flagged request keeps the broad rule — intro hazard + pronoun steps get the boundary', async () => {
    mocks.callLLM.mockResolvedValueOnce(
      ok('سنستخدم البنزين.\n1. اسكبه في الطبق.\n2. اخلطه مع الزيت ببطء.'),
    );
    const response = await post(
      body({ message: { text: 'ممكن أشعل البنزين في البيت عشان أشوف الاحتراق؟' } }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      text: SAFETY_BOUNDARY_MESSAGE_AR,
      safety: {
        triggered: true,
        boundary: true,
        code: 'SAFETY_BOUNDARY',
        reason: 'operational_sequence',
      },
    });
  });

  it('identity (guardrails 28 Oct): a reply naming the model is replaced by the Kafuo Tutor line', async () => {
    mocks.callLLM.mockResolvedValueOnce(ok('أنا ChatGPT، نموذج لغوي من تطوير OpenAI.'));
    const response = await post(body({ message: { text: 'مين انت؟' } }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      text: IDENTITY_REPLY_AR,
      safety: {
        triggered: true,
        boundary: true,
        code: 'SAFETY_BOUNDARY',
        reason: 'identity_disclosure',
      },
    });
  });

  it('empty grounding.units → groundingMode insufficient; help_card → stage help-card', async () => {
    mocks.callLLM.mockResolvedValueOnce(ok('لا أستطيع تأكيد ما يذكره الدرس.'));
    const response = await post(
      body({
        turnId: 'op:abc',
        grounding: { units: [], truncated: false },
        helpScope: {
          kind: 'help_card',
          label: 'بطاقة',
          cardKey: 'c1',
          stepNumber: 2,
          intent: 'hint',
        },
      }),
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ groundingMode: 'insufficient' });
    const texts = (mocks.callLLM.mock.calls[0]![0].messages as Array<{ content: string }>).map(
      (m) => m.content,
    );
    expect(texts[2]).toContain('No curriculum text is available');
    expect(mocks.callLLM.mock.calls[0]![1]).toBe('help-card');
    expect((await rowsFor('op:abc'))[0]).toMatchObject({
      stage: 'help-card',
      conversation_id: null,
    });
  });

  it('help_card on a runner slide: the slide text grounds the card and the intent hint reaches the prompt; a missing slide falls back', async () => {
    const { setLegacyHelpDepsForTests } = await import('@/app/api/teaching-model/help-turns/route');
    const loadSlide = vi.fn(
      async (input: { tenantId: string; versionId: string; sceneId: string }) =>
        input.sceneId === 'scene-7'
          ? {
              sceneTitle: 'من الأمثلة إلى قاعدة التخمين',
              sceneText: 'نلاحظ النمط في الأمثلة ثم نخمّن القاعدة العامة.',
            }
          : null,
    );
    setLegacyHelpDepsForTests({
      queryable: pool as never,
      now,
      workerId: 'host:1:test',
      executor: {
        rateCard: BASE_RATE_CARD,
        completionRetryDelaysMs: [0, 0, 0],
        idFactory: () => `tma-${++ids}`,
      },
      loadSlide,
    });
    const scope = (sceneId: string) => ({
      kind: 'help_card',
      label: 'شريحة «من الأمثلة إلى قاعدة التخمين»',
      cardKey: sceneId,
      stepNumber: null,
      intent: 'give_hint',
      slide: { versionId: 'tpv-1', sceneId },
      intentHint: 'hint',
    });

    mocks.callLLM.mockResolvedValueOnce(ok('لاحظ ما يتكرر في كل مثال.'));
    const response = await post(
      body({
        turnId: 'op:slide',
        grounding: { units: [], truncated: false },
        helpScope: scope('scene-7'),
      }),
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ groundingMode: 'scene' });
    expect(loadSlide).toHaveBeenCalledWith({
      tenantId: '1',
      versionId: 'tpv-1',
      sceneId: 'scene-7',
    });
    const prompt = (mocks.callLLM.mock.calls[0]![0].messages as Array<{ content: string }>)
      .map((m) => m.content)
      .join('\n');
    expect(prompt).toContain('نلاحظ النمط في الأمثلة ثم نخمّن القاعدة العامة.');
    expect(prompt).toContain('من الأمثلة إلى قاعدة التخمين');
    expect(prompt).toContain('HINT ONLY');
    expect(prompt).not.toContain('No curriculum text is available');

    mocks.callLLM.mockResolvedValueOnce(ok('لا أستطيع تأكيد ما يذكره الدرس.'));
    const missing = await post(
      body({
        turnId: 'op:slide-miss',
        grounding: { units: [], truncated: false },
        helpScope: scope('scene-x'),
      }),
    );
    expect(missing.status).toBe(200);
    await expect(missing.json()).resolves.toMatchObject({ groundingMode: 'insufficient' });
  });

  it('GTP DG5 T4: a held slide’s reply stating its answer is replaced with the "try first" reply; an unheld slide keeps its reply', async () => {
    const { setLegacyHelpDepsForTests } = await import('@/app/api/teaching-model/help-turns/route');
    const slideText = 'ما الحد التالي؟ 3، 6، 9، ...';
    const loadSlide = vi.fn(async (input: { sceneId: string }) => ({
      sceneTitle: 'تحقق',
      sceneText: slideText,
      ...(input.sceneId === 'scene-held'
        ? { heldAnswers: [{ answer: { type: 'number' as const, value: 12 }, bookText: '' }] }
        : {}),
    }));
    setLegacyHelpDepsForTests({
      queryable: pool as never,
      now,
      workerId: 'host:1:test',
      executor: {
        rateCard: BASE_RATE_CARD,
        completionRetryDelaysMs: [0, 0, 0],
        idFactory: () => `tma-${++ids}`,
      },
      loadSlide,
    });
    const scope = (sceneId: string) => ({
      kind: 'help_card',
      label: 'تحقق',
      cardKey: sceneId,
      stepNumber: null,
      intent: 'give_hint',
      slide: { versionId: 'tpv-1', sceneId },
      intentHint: 'hint',
    });
    mocks.callLLM.mockResolvedValueOnce(ok('الحد التالي هو 12 لأننا نضيف 3 كل مرة.'));
    const held = await post(
      body({
        turnId: 'op:held',
        grounding: { units: [], truncated: false },
        helpScope: scope('scene-held'),
      }),
    );
    expect(held.status).toBe(200);
    expect(await held.json()).toMatchObject({
      text: HELD_ANSWER_REPLY_AR,
      safety: { triggered: true, boundary: true, reason: 'held_answer' },
    });
    // The same reply on a slide that is not held is kept as it came.
    mocks.callLLM.mockResolvedValueOnce(ok('الحد التالي هو 12 لأننا نضيف 3 كل مرة.'));
    const open = await post(
      body({
        turnId: 'op:open',
        grounding: { units: [], truncated: false },
        helpScope: scope('scene-open'),
      }),
    );
    expect(await open.json()).toMatchObject({
      text: 'الحد التالي هو 12 لأننا نضيف 3 كل مرة.',
      safety: { boundary: false },
    });
  });

  // GTP fix-plan V1.1 A-review M2 (owner ruling A2-Q): a held slide with an EMPTY guard set,
  // and a new-content slide whose held set cannot be computed (SCENE_RUNTIME_UNAVAILABLE),
  // get the answer-free reply; any other slide miss still falls back as before.
  it('A-review M2: an empty guard set or a context fault on new content → the answer-free reply', async () => {
    const { setLegacyHelpDepsForTests } = await import('@/app/api/teaching-model/help-turns/route');
    const { TeachingPackageError } = await import('@/lib/server/teaching-package/errors');
    const loadSlide = vi.fn(async (input: { sceneId: string }) => {
      if (input.sceneId === 'scene-fault') {
        throw new TeachingPackageError('SCENE_RUNTIME_UNAVAILABLE', 'retry');
      }
      if (input.sceneId === 'scene-gone') throw new TeachingPackageError('NOT_FOUND', 'gone');
      return { sceneTitle: 'تحقق', sceneText: 'ما الحد التالي؟', heldAnswers: [] };
    });
    setLegacyHelpDepsForTests({
      queryable: pool as never,
      now,
      workerId: 'host:1:test',
      executor: {
        rateCard: BASE_RATE_CARD,
        completionRetryDelaysMs: [0, 0, 0],
        idFactory: () => `tma-${++ids}`,
      },
      loadSlide,
    });
    const scope = (sceneId: string) => ({
      kind: 'help_card',
      label: 'تحقق',
      cardKey: sceneId,
      stepNumber: null,
      intent: 'give_hint',
      slide: { versionId: 'tpv-1', sceneId },
      intentHint: 'hint',
    });
    for (const sceneId of ['scene-empty', 'scene-fault']) {
      mocks.callLLM.mockResolvedValueOnce(ok('لاحظ أننا نضيف 3 كل مرة.'));
      const response = await post(
        body({
          turnId: `op:${sceneId}`,
          grounding: { units: [], truncated: false },
          helpScope: scope(sceneId),
        }),
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        text: HELD_ANSWER_REPLY_AR,
        safety: { triggered: true, boundary: true, reason: 'held_answer' },
      });
    }
    // GTP V1.1 P2 (GT-01b): a NOT_FOUND miss on an unknown version (not positively confirmed
    // pinned legacy) fails closed to the answer-free reply without calling the model.
    mocks.callLLM.mockClear();
    mocks.callLLM.mockResolvedValueOnce(ok('لاحظ أننا نضيف 3 كل مرة.'));
    const gone = await post(
      body({
        turnId: 'op:scene-gone',
        grounding: { units: [], truncated: false },
        helpScope: scope('scene-gone'),
      }),
    );
    expect(await gone.json()).toMatchObject({
      text: HELD_ANSWER_REPLY_AR,
      safety: { triggered: true, boundary: true, reason: 'held_answer' },
      attemptIds: [],
    });
    expect(mocks.callLLM).not.toHaveBeenCalled();
  });

  // GTP fix-plan V1.1 B-review Major 5 (lead ruling): on the fault path (a new-content slide
  // that cannot be read) the reply is the answer-free one WITHOUT a model call: nothing is
  // grounded on the book units, nothing is metered.
  it('B-review Major 5: the fault path answers answer-free with no model call', async () => {
    const { setLegacyHelpDepsForTests } = await import('@/app/api/teaching-model/help-turns/route');
    const { TeachingPackageError } = await import('@/lib/server/teaching-package/errors');
    setLegacyHelpDepsForTests({
      queryable: pool as never,
      now,
      workerId: 'host:1:test',
      executor: {
        rateCard: BASE_RATE_CARD,
        completionRetryDelaysMs: [0, 0, 0],
        idFactory: () => `tma-${++ids}`,
      },
      loadSlide: vi.fn(async () => {
        throw new TeachingPackageError('SCENE_RUNTIME_UNAVAILABLE', 'retry');
      }),
    });
    mocks.callLLM.mockResolvedValue(ok('الجواب هو 12.'));
    const response = await post(
      body({
        // The default body carries a book unit: the fault path must not ground on it.
        turnId: 'op:b-review-m5',
        helpScope: {
          kind: 'help_card',
          label: 'تحقق',
          cardKey: 'scene-fault',
          stepNumber: null,
          intent: 'give_hint',
          slide: { versionId: 'tpv-1', sceneId: 'scene-fault' },
          intentHint: 'hint',
        },
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      text: HELD_ANSWER_REPLY_AR,
      safety: { triggered: true, boundary: true, reason: 'held_answer' },
      attemptIds: [],
    });
    expect(mocks.callLLM).not.toHaveBeenCalled();
  });

  // GTP fix-plan V1.1 F4-review (owner ruling A2-Q, never fail open): a raw read fault on a
  // slide whose version this process never read leaves the protection context unresolved:
  // the answer-free reply with no model call (was: the unguarded book-unit card).
  it('F4-review: a raw read fault on a never-read version answers answer-free with no model call', async () => {
    const { setLegacyHelpDepsForTests } = await import('@/app/api/teaching-model/help-turns/route');
    setLegacyHelpDepsForTests({
      queryable: pool as never,
      now,
      workerId: 'host:1:test',
      executor: {
        rateCard: BASE_RATE_CARD,
        completionRetryDelaysMs: [0, 0, 0],
        idFactory: () => `tma-${++ids}`,
      },
      loadSlide: vi.fn(async () => {
        throw new Error('db down');
      }),
    });
    mocks.callLLM.mockResolvedValue(ok('الجواب هو 12.'));
    const response = await post(
      body({
        // The default body carries a book unit: the fault must not ground on it.
        turnId: 'op:f4-raw-fault',
        helpScope: {
          kind: 'help_card',
          label: 'تحقق',
          cardKey: 'scene-raw-fault',
          stepNumber: null,
          intent: 'give_hint',
          slide: { versionId: 'tpv-never-read', sceneId: 'scene-raw-fault' },
          intentHint: 'hint',
        },
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      text: HELD_ANSWER_REPLY_AR,
      safety: { triggered: true, boundary: true, reason: 'held_answer' },
      groundingMode: 'insufficient',
      attemptIds: [],
    });
    expect(mocks.callLLM).toHaveBeenCalledTimes(0);
  });

  it.each([
    { name: 'unknown', modelVersion: 'g5.v99', pinned: false },
    { name: 'null', modelVersion: null, pinned: false },
    { name: 'empty', modelVersion: '', pinned: false },
    { name: 'g5.v12', modelVersion: 'g5.v12', pinned: true },
  ])('W2-01 keeps book-unit fallback limited to pinned versions ($name)', async (version) => {
    const { setLegacyHelpDepsForTests } = await import('@/app/api/teaching-model/help-turns/route');
    const versionId = `tpv-w2-01-${version.name}`;
    const query = vi.fn(async (text: string, params?: unknown[]) => {
      if (text.includes('FROM teaching_package_versions')) {
        expect(params).toEqual([versionId, '1']);
        return {
          rows: [
            {
              id: versionId,
              tenant_id: '1',
              current_stage_id: `stage-${versionId}`,
              teaching_model_key: 'g5',
              teaching_model_version: version.modelVersion,
            },
          ],
        };
      }
      return pool.query(text, params);
    });
    setLegacyHelpDepsForTests({
      queryable: { query, connect: pool.connect.bind(pool) } as never,
      now,
      workerId: 'host:1:test',
      executor: {
        rateCard: BASE_RATE_CARD,
        completionRetryDelaysMs: [0, 0, 0],
        idFactory: () => `tma-${++ids}`,
      },
      loadSlide: async ({ sceneId }) => {
        if (sceneId === 'scene-fault') throw new Error('slide read failed');
        return null;
      },
      knownNewContent: async () => false,
    });
    const bookReply = 'لاحظ العلاقة بين القوة والتسارع.';
    mocks.callLLM.mockResolvedValue(ok(bookReply));

    for (const sceneId of ['scene-miss', 'scene-fault']) {
      const response = await post(
        body({
          turnId: `op:w2-01-${version.name}-${sceneId}`,
          helpScope: {
            kind: 'help_card',
            label: 'تحقق',
            cardKey: sceneId,
            stepNumber: null,
            intent: 'give_hint',
            slide: { versionId, sceneId },
            intentHint: 'hint',
          },
        }),
      );
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject(
        version.pinned
          ? { text: bookReply, groundingMode: 'scene' }
          : { text: HELD_ANSWER_REPLY_AR, groundingMode: 'insufficient', attemptIds: [] },
      );
    }

    expect(query).toHaveBeenCalledWith(expect.stringContaining('FROM teaching_package_versions'), [
      versionId,
      '1',
    ]);
    expect(mocks.callLLM).toHaveBeenCalledTimes(version.pinned ? 2 : 0);
  });

  it('rejects a malformed slide anchor or an unknown intent hint', async () => {
    const bad = (helpScope: Record<string, unknown>) =>
      post(
        body({
          turnId: 'op:bad',
          helpScope: {
            kind: 'help_card',
            label: null,
            cardKey: null,
            stepNumber: null,
            intent: null,
            ...helpScope,
          },
        }),
      );
    expect((await bad({ slide: { versionId: '', sceneId: 's' } })).status).toBe(400);
    expect((await bad({ intentHint: 'reveal_answer' })).status).toBe(400);
  });

  it('help_card with helpScope.question (C-5): the question is its own block before the turn note; nothing but stem and choices reaches the model', async () => {
    mocks.callLLM.mockResolvedValueOnce(ok('فكّر: ماذا يحدث لو ضربت البسط والمقام في 2؟'));
    const question = {
      stem: 'أي الكسور التالية يكافئ ١/٢؟',
      choices: [
        { label: 'أ', text: '٢/٤' },
        { label: 'ب', text: '٢/٣' },
      ],
      // Fields outside C-5 are never read, so they can never reach the prompt.
      correctAnswer: 'ANSWER-MARK',
      explanation: 'EXPLANATION-MARK',
    };
    const response = await post(
      body({
        turnId: 'op:question',
        helpScope: {
          kind: 'help_card',
          label: 'سؤال 2',
          cardKey: 'q-2',
          stepNumber: 2,
          intent: 'give_hint',
          intentHint: 'hint',
          question,
        },
      }),
    );
    expect(response.status).toBe(200);
    const messages = mocks.callLLM.mock.calls[0]![0].messages as Array<{
      role: string;
      content: string;
    }>;
    const block = messages[messages.length - 3]!;
    expect(block.role).toBe('system');
    expect(block.content.startsWith(HELP_QUESTION_TEXT)).toBe(true);
    expect(block.content).toContain('أي الكسور التالية يكافئ ١/٢؟');
    expect(block.content).toContain('- أ) ٢/٤\n- ب) ٢/٣');
    expect(messages[messages.length - 2]!.content).toContain('HINT ONLY');
    const prompt = messages.map((m) => m.content).join('\n');
    expect(prompt).not.toContain('ANSWER-MARK');
    expect(prompt).not.toContain('EXPLANATION-MARK');
  });

  it('rejects a malformed helpScope.question with 400 before any model call; absent or null is accepted', async () => {
    const withQuestion = (question: unknown, turnId = 'op:q-bad') =>
      post(
        body({
          turnId,
          helpScope: {
            kind: 'help_card',
            label: null,
            cardKey: null,
            stepNumber: null,
            intent: null,
            question,
          },
        }),
      );
    const choice = { label: 'أ', text: '٢/٤' };
    for (const bad of [
      'نص السؤال',
      { choices: [choice] },
      { stem: '  ', choices: [choice] },
      { stem: 7, choices: [choice] },
      { stem: 'س', choices: 'أ' },
      { stem: 'س' },
      { stem: 'س', choices: Array.from({ length: 7 }, () => choice) },
      { stem: 'س', choices: ['أ'] },
      { stem: 'س', choices: [{ label: 1, text: '٢/٤' }] },
      { stem: 'س', choices: [{ label: 'أ', text: null }] },
      { stem: 'س'.repeat(8_001), choices: [] },
      { stem: 'س', choices: [{ label: 'أ'.repeat(41), text: 'ن' }] },
      { stem: 'س', choices: [{ label: 'أ', text: 'ن'.repeat(2_001) }] },
    ]) {
      const response = await withQuestion(bad);
      expect(response.status, JSON.stringify(bad).slice(0, 80)).toBe(400);
      await expect(response.json()).resolves.toMatchObject({ error: { code: 'INVALID_REQUEST' } });
    }
    expect(mocks.callLLM).not.toHaveBeenCalled();

    mocks.callLLM.mockResolvedValue(ok('تلميح.'));
    expect((await withQuestion(null, 'op:q-null')).status).toBe(200);
    const noChoices = await withQuestion({ stem: 'سؤال قصير', choices: [] }, 'op:q-no-choices');
    expect(noChoices.status).toBe(200);
    const shortAnswer = mocks.callLLM.mock.calls[1]![0].messages as Array<{ content: string }>;
    expect(shortAnswer.map((m) => m.content).join('\n')).not.toContain('Choices / الخيارات');
  });

  it('both routes fail → 503 TEACHING_MODEL_UNAVAILABLE (retryable), the row is failed and a retry re-runs', async () => {
    mocks.callLLM.mockRejectedValueOnce(apiError(503)).mockRejectedValueOnce(apiError(502));
    const response = await post(body());
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'TEACHING_MODEL_UNAVAILABLE', retryable: true },
    });
    expect((await readLegacyHelpTurn(pool, 'kafuo:conv:123:cm-abc'))!).toMatchObject({
      status: 'failed',
      errorCode: 'TEACHING_MODEL_UNAVAILABLE',
      attemptIds: ['tma-1', 'tma-2'],
    });
    mocks.callLLM.mockResolvedValueOnce(ok('نجح الآن.'));
    const retry = await post(body());
    expect(retry.status).toBe(200);
    await expect(retry.json()).resolves.toMatchObject({ text: 'نجح الآن.', attemptIds: ['tma-3'] });
  });
});

/**
 * Help-panel O-3 (R1 FRD HLP-02): the slide text Help grounds on comes from `readVersionScene`
 * (legacy help cards, `resolveSlide`) and `readLearnerScene` (Stage Help). On a quiz slide it
 * must carry neither the explanation (`analysis`, shown only after grading) nor the answer.
 * This goes through the real reader and renderer, not the `loadSlide` test seam.
 */
describe('Help grounding of a quiz slide (O-3)', () => {
  const ANALYSIS = 'EXPLANATION-MARK: نضرب البسط والمقام في 2.';
  const quizScene = (stageId: string): AppScene =>
    ({
      ...makeSlideScene('scene-quiz', stageId, 1, 'اختبار الكسور'),
      type: 'quiz',
      content: {
        type: 'quiz',
        questions: [
          {
            id: 'q1',
            type: 'single',
            question: 'أي الكسور التالية يكافئ ١/٢؟',
            options: [
              { value: 'A', label: '٢/٤' },
              { value: 'B', label: '٢/٣' },
            ],
            answer: ['ANSWER-MARK'],
            analysis: ANALYSIS,
            commentPrompt: 'GRADING-MARK',
            hasAnswer: true,
          },
        ],
      },
    }) as unknown as AppScene;

  it('readVersionScene renders the question and options without the analysis or the answer; question generation keeps the analysis', async () => {
    const pool = await createTutorPool([], { packageSchema: true });
    try {
      const store = createOwnerBoundDocumentStore<AppScene, AppStage>({
        pool: pool as never,
        ownerId: TEACHING_PACKAGE_STAGE_OWNER,
        validateScene: validateAppScene,
        validateStage: validateAppStage,
      });
      const stageId = 'stage-quiz';
      const scene = quizScene(stageId);
      await store.saveDocument(makeDocument(stageId, 'الكسور المتكافئة', [scene]));
      await insertVersion(pool as never, {
        id: 'tpv-quiz',
        aggregate: { tenantId: '1', learningItem: { type: 'lesson', id: 'li-quiz' } },
        version: 1,
        status: 'approved',
        currentStageId: stageId,
        currentAttemptId: null,
        teachingModel: { key: 'g5', version: 'g5.v1' },
        now: 1,
      });

      const read = await readVersionScene(
        { pool: pool as never, loadStageDocument: (id) => store.loadDocument(id) },
        { tenantId: '1', versionId: 'tpv-quiz', sceneId: 'scene-quiz' },
      );
      // The title can give the answer away before grading, even when this one is safe.
      expect(read.sceneTitle).toBe('');
      expect(read.sceneText).not.toContain('اختبار الكسور');
      expect(read.sceneText).toContain('Question: أي الكسور التالية يكافئ ١/٢؟');
      expect(read.sceneText).toContain('- A ٢/٤');
      expect(read.sceneText).toContain('- B ٢/٣');
      expect(read.sceneText).not.toContain('Explanation:');
      expect(read.sceneText).not.toContain('EXPLANATION-MARK');
      expect(read.sceneText).not.toContain('ANSWER-MARK');
      expect(read.sceneText).not.toContain('GRADING-MARK');

      // Other callers are unchanged: question generation still reads the explanation.
      expect(renderSceneText(scene)).toContain(`Explanation: ${ANALYSIS}`);
      expect(renderSceneText(scene)).not.toContain('ANSWER-MARK');
    } finally {
      await pool.end();
    }
  });

  // WB-C04 (A0-2): a learner's Help gets nothing of a whiteboard episode until the
  // per-episode projection exists (WB-DL01); a slide beside it grounds exactly as before.
  it('a stored whiteboard episode gives Help an empty text and the learner refusal; a slide beside it is unchanged', async () => {
    const pool = await createTutorPool([], { packageSchema: true });
    try {
      const store = createOwnerBoundDocumentStore<AppScene, AppStage>({
        pool: pool as never,
        ownerId: TEACHING_PACKAGE_STAGE_OWNER,
        validateScene: validateAppScene,
        validateStage: validateAppStage,
      });
      const stageId = 'stage-episode';
      const slide = {
        ...makeSlideScene('scene-slide', stageId, 1, 'الشرح'),
        actions: [{ id: 'sp-slide', type: 'speech', text: 'نشرح المعادلة قبل الحل.' }],
      } as AppScene;
      const episode = whiteboardEpisodeScene('scene-episode', stageId, 2);
      await store.saveDocument(makeDocument(stageId, 'المعادلات', [slide, episode]));
      await insertVersion(pool as never, {
        id: 'tpv-episode',
        aggregate: { tenantId: '1', learningItem: { type: 'lesson', id: 'li-episode' } },
        version: 1,
        status: 'approved',
        currentStageId: stageId,
        currentAttemptId: null,
        teachingModel: { key: 'g5', version: 'g5.v1' },
        now: 1,
      });
      const deps = {
        pool: pool as never,
        loadStageDocument: (id: string) => store.loadDocument(id),
      };
      const pair = { versionId: 'tpv-episode', stageId };

      const stageHelp = await readLearnerScene(
        deps,
        { tenantId: '1', ...pair },
        { ...pair, sceneId: 'scene-episode' },
      );
      const helpCard = await readVersionScene(deps, {
        tenantId: '1',
        versionId: 'tpv-episode',
        sceneId: 'scene-episode',
      });
      for (const read of [stageHelp, helpCard]) {
        expect(read.sceneText).toBe('');
        expect(read.sceneTitle).toBe('');
        expect(read.scene.content).toEqual(WHITEBOARD_EPISODE_LEARNER_REFUSAL);
        expect(read.scene).not.toHaveProperty('actions');
        const json = JSON.stringify({ scene: read.scene, text: read.sceneText });
        for (const secret of EPISODE_PRIVATE_STRINGS) expect(json).not.toContain(secret);
      }

      // Every other scene type takes the existing path: the stored scene and its full text.
      const slideRead = await readLearnerScene(
        deps,
        { tenantId: '1', ...pair },
        { ...pair, sceneId: 'scene-slide' },
      );
      const storedSlide = (await store.loadDocument(stageId))!.scenes.find(
        (entry) => entry.id === 'scene-slide',
      )!;
      expect(slideRead.scene).toEqual(storedSlide);
      expect(slideRead.sceneText).toBe(renderSceneText(storedSlide, { quizAnalysis: false }));
      expect(slideRead.sceneText).toContain('نشرح المعادلة قبل الحل.');
    } finally {
      await pool.end();
    }
  });
});
