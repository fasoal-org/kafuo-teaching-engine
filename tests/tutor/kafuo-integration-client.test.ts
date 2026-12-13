import { createHmac } from 'node:crypto';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  isKafuoIntegrationConfigured,
  KafuoIntegrationClient,
  KafuoIntegrationError,
  KafuoUnreachableError,
  kafuoIntegrationTimeoutMs,
  type MeterReserveRequest,
} from '@/lib/server/tutor/kafuo-integration-client';
import { signWebhookDelivery } from '@/lib/server/teaching-package/webhook-delivery';

/**
 * OpenMAIC → Kafuo client (contracts §2). The signature is asserted against
 * the Backend's exact scheme computed here from first principles —
 * `v1=hex(hmac-sha256(secret, "<ts>.<body>"))` — not merely against our own
 * helper, so a drift in either direction fails this suite.
 */

const BASE = 'https://kafuo.test/api/v2/integrations/teaching-engine';
const SECRET = 'whsec-client-test';
const NOW_MS = 1_800_000_000_123;

interface Captured {
  url: string;
  init: RequestInit;
}

function stub(answer: (captured: Captured) => Response | Promise<Response> | Error) {
  const captured: Captured[] = [];
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(url), init: init ?? {} };
    captured.push(call);
    const result = await answer(call);
    if (result instanceof Error) throw result;
    return result;
  }) as unknown as typeof fetch;
  return { fetchImpl, captured };
}

function client(
  fetchImpl: typeof fetch,
  extra: Partial<ConstructorParameters<typeof KafuoIntegrationClient>[0]> = {},
) {
  return new KafuoIntegrationClient({
    baseUrl: BASE,
    secret: SECRET,
    fetchImpl,
    now: () => NOW_MS,
    ...extra,
  });
}

const RESERVE: MeterReserveRequest = {
  tenantId: '1',
  studentRef: 'abcdefghijklmnopqrstuvwx',
  capability: 'free_chat',
  meterScope: { conversationId: 'conv-1' },
  turnId: 'turn-1',
  turnAttempt: 1,
  clientMessageId: 'cm-1',
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  vi.unstubAllEnvs();
});

describe('signing (contracts §2)', () => {
  it('signs "<timestamp>.<raw body>" with the shared secret and the webhook header names', async () => {
    const kafuo = stub(() => new Response(null, { status: 204 }));
    await client(kafuo.fetchImpl).finalize({
      reservationId: '12345',
      outcome: 'delivered',
      reason: null,
      turnId: 'turn-1',
    });
    expect(kafuo.captured).toHaveLength(1);
    const { url, init } = kafuo.captured[0]!;
    expect(url).toBe(`${BASE}/meters/finalize`);
    expect(init.method).toBe('POST');
    const headers = init.headers as Record<string, string>;
    const body = String(init.body);
    // The exact bytes: no re-serialisation between signing and sending.
    expect(body).toBe(
      JSON.stringify({
        reservationId: '12345',
        outcome: 'delivered',
        reason: null,
        turnId: 'turn-1',
      }),
    );
    const timestamp = headers['X-Teaching-Engine-Timestamp'];
    expect(timestamp).toBe(String(Math.floor(NOW_MS / 1000)));
    // The Backend verifier's scheme, computed independently of our helper.
    const expected = `v1=${createHmac('sha256', SECRET).update(`${timestamp}.${body}`).digest('hex')}`;
    expect(headers['X-Teaching-Engine-Signature']).toBe(expected);
    // …and identical to what outbound webhooks sign with, so one secret serves both directions.
    expect(headers['X-Teaching-Engine-Signature']).toBe(
      signWebhookDelivery(SECRET, timestamp, body),
    );
    expect(headers['content-type']).toBe('application/json');
  });

  it('a trailing slash on the base URL is tolerated', async () => {
    const kafuo = stub(() => new Response(null, { status: 204 }));
    await client(kafuo.fetchImpl, { baseUrl: `${BASE}/` }).finalize({
      reservationId: '1',
      outcome: 'delivered',
      reason: null,
      turnId: 't',
    });
    expect(kafuo.captured[0]!.url).toBe(`${BASE}/meters/finalize`);
  });

  it('is unreachable (not silently unsigned) when unconfigured', async () => {
    const kafuo = stub(() => new Response(null, { status: 204 }));
    expect(isKafuoIntegrationConfigured()).toBe(false);
    await expect(
      new KafuoIntegrationClient({ fetchImpl: kafuo.fetchImpl }).finalize({
        reservationId: '1',
        outcome: 'delivered',
        reason: null,
        turnId: 't',
      }),
    ).rejects.toBeInstanceOf(KafuoUnreachableError);
    expect(kafuo.captured).toHaveLength(0);
    vi.stubEnv('KAFUO_INTEGRATION_BASE_URL', `${BASE}/`);
    vi.stubEnv('TEACHING_ENGINE_WEBHOOK_SECRET', SECRET);
    expect(isKafuoIntegrationConfigured()).toBe(true);
    vi.stubEnv('KAFUO_INTEGRATION_TIMEOUT_MS', '2500');
    expect(kafuoIntegrationTimeoutMs()).toBe(2500);
    vi.stubEnv('KAFUO_INTEGRATION_TIMEOUT_MS', 'nope');
    expect(kafuoIntegrationTimeoutMs()).toBe(10_000);
  });
});

describe('reserve (contracts §2.2)', () => {
  it('parses an allowed decision', async () => {
    const kafuo = stub(() =>
      json(200, {
        allowed: true,
        reservationId: 12345,
        replay: false,
        status: { limit: 30, used: 3, remaining: 27, resetAt: '2026-10-01T00:00:00+03:00' },
      }),
    );
    const decision = await client(kafuo.fetchImpl).reserve(RESERVE);
    expect(decision).toEqual({
      allowed: true,
      reservationId: '12345',
      replay: false,
      status: { limit: 30, used: 3, remaining: 27, resetAt: '2026-10-01T00:00:00+03:00' },
    });
    expect(kafuo.captured[0]!.url).toBe(`${BASE}/meters/reserve`);
    expect(JSON.parse(String(kafuo.captured[0]!.init.body))).toEqual(RESERVE);
  });

  it('parses a refusal — the caller makes no model call on it', async () => {
    const kafuo = stub(() =>
      json(200, {
        allowed: false,
        reason: 'tutor_allowance_exhausted',
        window: 'half_month',
        resetAt: '2026-10-01T00:00:00+03:00',
        replay: true,
      }),
    );
    const decision = await client(kafuo.fetchImpl).reserve({
      ...RESERVE,
      capability: 'help',
      meterScope: { helpSessionId: 'hs-1', lessonId: null },
    });
    expect(decision).toEqual({
      allowed: false,
      reason: 'tutor_allowance_exhausted',
      window: 'half_month',
      resetAt: '2026-10-01T00:00:00+03:00',
      replay: true,
    });
    const unknownReason = stub(() => json(200, { allowed: false, reason: 'something_new' }));
    expect(await client(unknownReason.fetchImpl).reserve(RESERVE)).toMatchObject({
      allowed: false,
      reason: 'temporarily_unavailable',
      window: null,
    });
  });

  it('a definitive 4xx is a KafuoIntegrationError carrying Kafuo’s code', async () => {
    const kafuo = stub(() => json(404, { error: { code: 'student_ref_unknown' } }));
    const error = await client(kafuo.fetchImpl)
      .reserve(RESERVE)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(KafuoIntegrationError);
    expect(error).toMatchObject({ status: 404, code: 'student_ref_unknown' });
    expect(error).not.toBeInstanceOf(KafuoUnreachableError);
    const malformed = stub(() => json(200, { allowed: true }));
    await expect(client(malformed.fetchImpl).reserve(RESERVE)).rejects.toMatchObject({
      code: 'malformed_response',
    });
  });

  it('network errors, timeouts and 5xx are KafuoUnreachableError', async () => {
    const network = stub(() => new TypeError('fetch failed'));
    await expect(client(network.fetchImpl).reserve(RESERVE)).rejects.toBeInstanceOf(
      KafuoUnreachableError,
    );
    const five = stub(() => json(502, { error: 'bad gateway' }));
    const error = await client(five.fetchImpl)
      .reserve(RESERVE)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(KafuoUnreachableError);
    expect((error as KafuoUnreachableError).status).toBe(502);
    // A hung Kafuo: the AbortSignal.timeout fires and the client reports unreachable.
    const hung = stub(
      ({ init }) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () =>
            reject(init.signal?.reason ?? new Error('aborted')),
          );
        }),
    );
    const start = Date.now();
    await expect(client(hung.fetchImpl, { timeoutMs: 30 }).reserve(RESERVE)).rejects.toBeInstanceOf(
      KafuoUnreachableError,
    );
    expect(Date.now() - start).toBeLessThan(5000);
  });
});

describe('finalize (contracts §2.3)', () => {
  it('maps 204 → delivered (also on identical repeats), 409 → conflict, 404 → not_found', async () => {
    const body = {
      reservationId: '1',
      outcome: 'not_delivered' as const,
      reason: 'model_unavailable' as const,
      turnId: 't',
    };
    expect(
      await client(stub(() => new Response(null, { status: 204 })).fetchImpl).finalize(body),
    ).toEqual({ status: 'delivered' });
    expect(
      await client(
        stub(() => json(409, { error: { code: 'finalize_conflict' } })).fetchImpl,
      ).finalize(body),
    ).toEqual({ status: 'conflict' });
    expect(
      await client(stub(() => new Response(null, { status: 404 })).fetchImpl).finalize(body),
    ).toEqual({ status: 'not_found' });
    await expect(
      client(stub(() => json(422, { error: { code: 'validation' } })).fetchImpl).finalize(body),
    ).rejects.toBeInstanceOf(KafuoIntegrationError);
    await expect(client(stub(() => json(500, {})).fetchImpl).finalize(body)).rejects.toBeInstanceOf(
      KafuoUnreachableError,
    );
  });
});

describe('grounding search (contracts §2.1)', () => {
  it('parses units and the lesson match; refusals carry Kafuo’s code', async () => {
    const kafuo = stub(() =>
      json(200, {
        units: [
          {
            contentUnitId: 'cu-1',
            lessonId: 'l-1',
            lessonTitle: 'Fractions',
            unitTitle: 'Intro',
            text: 'abc',
            charLength: 3,
            score: 0.81,
          },
          { bogus: true },
        ],
        lessonMatch: { lessonId: 'l-1', lessonTitle: 'Fractions', confidence: 0.62 },
        truncated: false,
      }),
    );
    const result = await client(kafuo.fetchImpl).groundingSearch({
      tenantId: '1',
      studentRef: 'abcdefghijklmnopqrstuvwx',
      subjectOfferingId: '13',
      query: 'fractions',
      maxChars: 10_000,
    });
    expect(result).toEqual({
      units: [
        {
          contentUnitId: 'cu-1',
          lessonId: 'l-1',
          lessonTitle: 'Fractions',
          unitTitle: 'Intro',
          text: 'abc',
          charLength: 3,
          score: 0.81,
        },
      ],
      lessonMatch: { lessonId: 'l-1', lessonTitle: 'Fractions', confidence: 0.62 },
      truncated: false,
    });
    expect(kafuo.captured[0]!.url).toBe(`${BASE}/grounding/search`);
    const none = stub(() => json(200, { units: [], lessonMatch: null, truncated: true }));
    expect(
      await client(none.fetchImpl).groundingSearch({
        tenantId: '1',
        studentRef: 'x'.repeat(16),
        subjectOfferingId: '1',
        query: 'q',
        maxChars: 1,
      }),
    ).toEqual({ units: [], lessonMatch: null, truncated: true });
    const forbidden = stub(() => json(403, { error: { code: 'offering_not_permitted' } }));
    await expect(
      client(forbidden.fetchImpl).groundingSearch({
        tenantId: '1',
        studentRef: 'x'.repeat(16),
        subjectOfferingId: '1',
        query: 'q',
        maxChars: 1,
      }),
    ).rejects.toMatchObject({ status: 403, code: 'offering_not_permitted' });
  });
});

// GTP DG5 T5 (d-6): the three signed learner-stage calls (C3–C5).
describe('signed native advance', () => {
  const request = {
    tenantId: '1',
    learningItemId: '7',
    versionId: 'tpv-7',
    studentRef: 'abcdefghijklmnopqrstuvwx',
    stageId: 'stage-7',
    sceneId: 'scene-2',
    learnerRef: 'n'.repeat(32),
    expectedVersion: 3,
    idempotencyKey: 'native-advance-3',
    activeHoldActionId: null,
  };
  const checkpoint = {
    kind: 'native-step-v2',
    stageId: request.stageId,
    versionId: request.versionId,
    currentSceneId: request.sceneId,
    previousSceneIds: ['scene-1'],
    nativeEpisode: {
      episodeId: 'episode-2',
      stageRevision: 5,
      programDigest: 'a'.repeat(64),
      lastVisibleStepId: 'step-2',
      lastVisibleSentenceId: 'sentence-3',
      activeHoldActionId: null,
      cursorVersion: 4,
    },
  };

  it('signs the exact payload including a null hold and returns the scoped checkpoint', async () => {
    const api = stub(() =>
      json(200, {
        checkpoint: { ...checkpoint, learnerRef: request.learnerRef, draft: 'private' },
      }),
    );
    expect(await client(api.fetchImpl).advanceLearnerNativeEpisode(request)).toEqual(checkpoint);
    const { url, init } = api.captured[0]!;
    const { body } = init;
    const timestamp = String(Math.floor(NOW_MS / 1000));
    expect(url).toBe(`${BASE}/learner-native-advance`);
    expect(JSON.parse(String(body))).toEqual(request);
    expect((init.headers as Record<string, string>)['X-Teaching-Engine-Signature']).toBe(
      `v1=${createHmac('sha256', SECRET).update(`${timestamp}.${body}`).digest('hex')}`,
    );
  });

  it('rejects another scope, a legacy checkpoint or an unchanged version', async () => {
    for (const untrusted of [
      { ...checkpoint, stageId: 'other-stage' },
      { ...checkpoint, versionId: 'other-version' },
      { ...checkpoint, currentSceneId: 'another-scene' },
      { ...checkpoint, kind: 'native-step-v1' },
      { ...checkpoint, nativeEpisode: { ...checkpoint.nativeEpisode, cursorVersion: 3 } },
      { ...checkpoint, nativeEpisode: { ...checkpoint.nativeEpisode, cursorVersion: undefined } },
    ]) {
      const api = stub(() => json(200, { checkpoint: untrusted }));
      await expect(
        client(api.fetchImpl).advanceLearnerNativeEpisode(request),
      ).rejects.toBeInstanceOf(KafuoIntegrationError);
    }
  });

  it('G2-11 accepts same-version timer responses only for the exact auto pause', async () => {
    const waiting = {
      ...checkpoint,
      nativeEpisode: {
        ...checkpoint.nativeEpisode,
        lastVisibleStepId: null,
        lastVisibleSentenceId: null,
        activeHoldActionId: 'pause-1',
        cursorVersion: request.expectedVersion,
        activePauseResume: 'auto',
        autoPauseRemainingMs: 750,
      },
    };
    const arrive = { ...request, activeHoldActionId: 'pause-1', autoPause: 'arrive' as const };
    const api = stub(() => json(200, { checkpoint: waiting }));
    await expect(client(api.fetchImpl).advanceLearnerNativeEpisode(arrive)).resolves.toEqual(
      waiting,
    );
    expect(JSON.parse(String(api.captured[0]!.init.body))).toEqual(arrive);
    await expect(
      client(api.fetchImpl).advanceLearnerNativeEpisode({ ...arrive, autoPause: 'resume' }),
    ).resolves.toEqual(waiting);
    await expect(
      client(api.fetchImpl).advanceLearnerNativeEpisode({ ...arrive, activeHoldActionId: 'other' }),
    ).rejects.toBeInstanceOf(KafuoIntegrationError);
    const invalid = stub(() =>
      json(200, {
        checkpoint: {
          ...waiting,
          nativeEpisode: { ...waiting.nativeEpisode, autoPauseRemainingMs: -1 },
        },
      }),
    );
    await expect(
      client(invalid.fetchImpl).advanceLearnerNativeEpisode(arrive),
    ).rejects.toBeInstanceOf(KafuoIntegrationError);
    const released = stub(() => json(200, { checkpoint }));
    await expect(
      client(released.fetchImpl).advanceLearnerNativeEpisode(arrive),
    ).rejects.toBeInstanceOf(KafuoIntegrationError);
    await expect(
      client(released.fetchImpl).advanceLearnerNativeEpisode({ ...arrive, autoPause: 'resume' }),
    ).resolves.toEqual(checkpoint);
  });
});

describe('learner-access scene checkpoint', () => {
  const scope = {
    tenantId: '1',
    studentRef: 'abcdefghijklmnopqrstuvwx',
    learningItemId: 'item-7',
    learningItemType: 'lesson',
    versionId: 'tpv-7',
  };
  const request = {
    ...scope,
    checkpoint: { kind: 'scene-v1', stageId: 'stage-7', learnerRef: 'opaque-session-ref-7' },
  } as const;
  const checkpoint = {
    kind: 'scene-v1',
    stageId: 'stage-7',
    versionId: 'tpv-7',
    currentSceneId: 'sc-3',
    previousSceneIds: ['sc-1', 'sc-2'],
  } as const;

  it('signs the same exact opt-in payload and returns only the verified checkpoint', async () => {
    const api = stub(() =>
      json(200, { allowed: true, reason: null, checkpoint: { ...checkpoint, internal: 'unused' } }),
    );
    expect(await client(api.fetchImpl).checkLearnerAccess(request)).toEqual({
      allowed: true,
      checkpoint,
    });
    const { url, init } = api.captured[0]!;
    const body = String(init.body);
    const headers = init.headers as Record<string, string>;
    expect(url).toBe(`${BASE}/learner-access/check`);
    expect(JSON.parse(body)).toEqual(request);
    expect(headers['X-Teaching-Engine-Signature']).toBe(
      signWebhookDelivery(SECRET, headers['X-Teaching-Engine-Timestamp'], body),
    );
    expect(await client(api.fetchImpl).checkLearnerAccess(scope)).toEqual({ allowed: true });
    expect(JSON.parse(String(api.captured[1]!.init.body))).toEqual(scope);
  });

  it.each([
    undefined,
    { ...checkpoint, stageId: 'different' },
    { ...checkpoint, versionId: 'different' },
    { ...checkpoint, currentSceneId: ' ' },
    { ...checkpoint, previousSceneIds: ['sc-1', 'sc-1'] },
    { ...checkpoint, previousSceneIds: ['sc-3'] },
    { ...checkpoint, previousSceneIds: Array.from({ length: 513 }, (_, i) => `past-${i}`) },
  ])('withholds a missing or malformed checkpoint %#', async (answer) => {
    const api = stub(() => json(200, { allowed: true, reason: null, checkpoint: answer }));
    expect(await client(api.fetchImpl).checkLearnerAccess(request)).toEqual({ allowed: true });
  });

  it('keeps only ordered quiz-attempt proof for the exact learner session', async () => {
    const proof = { learnerRef: request.checkpoint.learnerRef, sceneIds: ['sc-1', 'sc-2'] };
    const answer = (quizAttemptProof: unknown) =>
      stub(() =>
        json(200, {
          allowed: true,
          checkpoint: { ...checkpoint, quizAttemptProof },
        }),
      );
    expect(await client(answer(proof).fetchImpl).checkLearnerAccess(request)).toEqual({
      allowed: true,
      checkpoint: { ...checkpoint, quizAttemptProof: proof },
    });
    for (const invalid of [
      { ...proof, learnerRef: 'other-session' },
      { ...proof, sceneIds: ['sc-2', 'sc-1'] },
      { ...proof, sceneIds: ['sc-1', 'sc-1'] },
      { ...proof, sceneIds: ['sc-1', 'wrong-stage-quiz'] },
      { ...proof, sceneIds: ['sc-3'] },
      { ...proof, sceneIds: [] },
    ]) {
      expect(await client(answer(invalid).fetchImpl).checkLearnerAccess(request)).toEqual({
        allowed: true,
        checkpoint,
      });
    }
  });

  it('accepts only an exact, well-formed native step opt-in', async () => {
    const stepRequest = {
      ...scope,
      checkpoint: { ...request.checkpoint, kind: 'native-step-v1' as const },
    };
    const nativeEpisode = {
      episodeId: 'episode-7',
      stageRevision: 3,
      programDigest: 'a'.repeat(64),
      lastVisibleStepId: 'step 1',
    };
    const nativeCheckpoint = { ...checkpoint, kind: 'native-step-v1', nativeEpisode };
    const api = stub(() => json(200, { allowed: true, checkpoint: nativeCheckpoint }));
    expect(await client(api.fetchImpl).checkLearnerAccess(stepRequest)).toEqual({
      allowed: true,
      checkpoint: nativeCheckpoint,
    });
    expect(JSON.parse(String(api.captured[0]!.init.body))).toEqual(stepRequest);
    expect(await client(api.fetchImpl).checkLearnerAccess(request)).toEqual({ allowed: true });
    for (const invalid of [
      { ...nativeEpisode, stageRevision: -1 },
      { ...nativeEpisode, programDigest: 'unverified' },
      { ...nativeEpisode, lastVisibleStepId: ' ' },
      undefined,
    ]) {
      const malformed = stub(() =>
        json(200, { allowed: true, checkpoint: { ...nativeCheckpoint, nativeEpisode: invalid } }),
      );
      expect(await client(malformed.fetchImpl).checkLearnerAccess(stepRequest)).toEqual({
        allowed: true,
      });
    }
  });
});

describe('learner-stage calls (C3–C5)', () => {
  const SCOPE = {
    tenantId: '1',
    learningItemId: '9',
    versionId: 'tpv-1',
    studentRef: 'x'.repeat(16),
    sceneId: 'scene-1',
  };
  const signatureOf = (captured: Captured) => {
    const headers = new Headers(captured.init.headers);
    const timestamp = headers.get('x-teaching-engine-timestamp')!;
    const expected = `v1=${createHmac('sha256', SECRET)
      .update(`${timestamp}.${String(captured.init.body)}`)
      .digest('hex')}`;
    return { actual: headers.get('x-teaching-engine-signature'), expected };
  };

  it('showSolution: signed POST /learner-activity-releases; 409 passes its code', async () => {
    const kafuo = stub(() =>
      json(200, {
        sceneId: 'scene-1',
        activityId: 'one_slide_check:scene-1',
        reason: 'show_solution',
        releasedAt: '2026-12-05T00:00:00Z',
      }),
    );
    const request = {
      ...SCOPE,
      activityId: 'one_slide_check:scene-1',
      activityClass: 'one_slide_check',
      idempotencyKey: 'idem-1',
    };
    expect(await client(kafuo.fetchImpl).showSolution(request)).toEqual({
      sceneId: 'scene-1',
      activityId: 'one_slide_check:scene-1',
      reason: 'show_solution',
      releasedAt: '2026-12-05T00:00:00Z',
    });
    expect(kafuo.captured[0]!.url).toBe(`${BASE}/learner-activity-releases`);
    expect(JSON.parse(String(kafuo.captured[0]!.init.body))).toEqual(request);
    const { actual, expected } = signatureOf(kafuo.captured[0]!);
    expect(actual).toBe(expected);
    const refused = stub(() =>
      json(409, { error: { code: 'teaching_activity_requires_attempt' } }),
    );
    await expect(client(refused.fetchImpl).showSolution(request)).rejects.toMatchObject({
      status: 409,
      code: 'teaching_activity_requires_attempt',
    });
    const down = stub(() => json(503, { error: { code: 'x' } }));
    await expect(client(down.fetchImpl).showSolution(request)).rejects.toBeInstanceOf(
      KafuoUnreachableError,
    );
  });

  it('recordActivityOutcome: POST /learner-activity-outcomes, camelCase answer', async () => {
    const kafuo = stub(() =>
      json(200, {
        sceneId: 'scene-1',
        activityId: 'a1',
        outcome: 'answered',
        status: 'incorrect',
        code: 'MISMATCH',
        evidenceClass: 'formative',
        explanation: null,
        feedback: 'راجع الخطوة الثانية',
        recorded: true,
        attemptId: 'att-1',
        retryable: false,
      }),
    );
    const result = await client(kafuo.fetchImpl).recordActivityOutcome({
      ...SCOPE,
      activityId: 'a1',
      outcome: 'answered',
      response: '7',
    });
    expect(kafuo.captured[0]!.url).toBe(`${BASE}/learner-activity-outcomes`);
    expect(result).toMatchObject({
      status: 'incorrect',
      feedback: 'راجع الخطوة الثانية',
      recorded: true,
      attemptId: 'att-1',
    });
    const rejected = stub(() => json(422, { error: { code: 'teaching_stage_activity_rejected' } }));
    await expect(
      client(rejected.fetchImpl).recordActivityOutcome({
        ...SCOPE,
        activityId: 'a1',
        outcome: 'skipped',
      }),
    ).rejects.toMatchObject({ status: 422, code: 'teaching_stage_activity_rejected' });
  });

  it('gradeLearnerStageQuiz: POST /learner-stage-quiz-grades, the snake_case body read', async () => {
    const kafuo = stub(() =>
      json(200, {
        teaching_package_version_id: 'tpv-1',
        scene_id: 'scene-q',
        results: [
          {
            question_id: 'q1',
            status: 'correct',
            earned: 1,
            possible: 1,
            correct_answer: ['A'],
            explanation: 'لأن',
          },
        ],
        earned: 1,
        possible: 1,
        pending_possible: 0,
        recorded: true,
        attempt_id: 'att-9',
        submission_key: 'sub-q',
        retryable: false,
      }),
    );
    const result = await client(kafuo.fetchImpl).gradeLearnerStageQuiz({
      ...SCOPE,
      sceneId: 'scene-q',
      answers: { q1: ['A'] },
      submissionKey: 'sub-q',
    });
    expect(kafuo.captured[0]!.url).toBe(`${BASE}/learner-stage-quiz-grades`);
    expect(result).toEqual({
      versionId: 'tpv-1',
      sceneId: 'scene-q',
      results: [
        {
          questionId: 'q1',
          status: 'correct',
          earned: 1,
          possible: 1,
          correctAnswer: ['A'],
          explanation: 'لأن',
        },
      ],
      earned: 1,
      possible: 1,
      pendingPossible: 0,
      recorded: true,
      attemptId: 'att-9',
      submissionKey: 'sub-q',
      retryable: false,
    });
  });

  // GTP remediation GT-06/GT-13 (contract delta D2/D3/D4): additive passthrough.
  it('recordActivityOutcome passes recordState and provenance through; absent stays absent', async () => {
    const body = {
      sceneId: 'scene-1',
      activityId: 'a1',
      outcome: 'skipped',
      status: 'unanswered',
      code: null,
      evidenceClass: 'formative',
      explanation: null,
      feedback: null,
      recorded: false,
      attemptId: null,
      retryable: true,
    };
    const kafuo = stub(() =>
      json(200, { ...body, recordState: 'uncertain', provenance: 'client_reported' }),
    );
    const result = await client(kafuo.fetchImpl).recordActivityOutcome({
      ...SCOPE,
      activityId: 'a1',
      outcome: 'skipped',
      submissionKey: 'act:a1:1:k',
    });
    expect(result).toMatchObject({
      recorded: false,
      retryable: true,
      recordState: 'uncertain',
      provenance: 'client_reported',
    });
    // snake_case is read too.
    const snake = stub(() => json(200, { ...body, record_state: 'failed' }));
    expect(
      await client(snake.fetchImpl).recordActivityOutcome({
        ...SCOPE,
        activityId: 'a1',
        outcome: 'skipped',
      }),
    ).toMatchObject({ recordState: 'failed' });
    // An older body: neither key appears.
    const older = stub(() => json(200, body));
    const plain = await client(older.fetchImpl).recordActivityOutcome({
      ...SCOPE,
      activityId: 'a1',
      outcome: 'skipped',
    });
    expect('recordState' in plain).toBe(false);
    expect('provenance' in plain).toBe(false);
    expect('feedbackAvailable' in plain).toBe(false);
  });

  // GTP remediation challenge fix 5 (GT-13, D4): a replay's `feedbackAvailable` is kept.
  it('challenge fix 5: recordActivityOutcome passes feedbackAvailable through (camelCase and snake_case)', async () => {
    const body = {
      sceneId: 'scene-1',
      activityId: 'a1',
      outcome: 'answered',
      status: 'incorrect',
      feedback: null,
      recorded: true,
      retryable: false,
    };
    const request = { ...SCOPE, activityId: 'a1', outcome: 'answered' as const, response: '7' };
    const camel = stub(() => json(200, { ...body, feedbackAvailable: false }));
    expect(await client(camel.fetchImpl).recordActivityOutcome(request)).toMatchObject({
      feedback: null,
      feedbackAvailable: false,
    });
    const snake = stub(() => json(200, { ...body, feedback_available: true }));
    expect(await client(snake.fetchImpl).recordActivityOutcome(request)).toMatchObject({
      feedbackAvailable: true,
    });
  });

  // GTP fix-plan V1.1 B5 (K4): the TE server relays feedback_state and explanation_unavailable
  // (they feed the grade routes and the B3 read); absent stays absent.
  it('B5: the activity and quiz mappers relay feedbackState and explanationUnavailable', async () => {
    const body = {
      sceneId: 'scene-1',
      activityId: 'a1',
      outcome: 'answered',
      status: 'incorrect',
      feedback: null,
      feedbackAvailable: false,
      recorded: true,
      retryable: false,
    };
    const request = { ...SCOPE, activityId: 'a1', outcome: 'answered' as const, response: '7' };
    const camel = stub(() => json(200, { ...body, feedbackState: 'none' }));
    expect(await client(camel.fetchImpl).recordActivityOutcome(request)).toMatchObject({
      feedbackAvailable: false,
      feedbackState: 'none',
    });
    const snake = stub(() => json(200, { ...body, feedback_state: 'given_not_stored' }));
    expect(await client(snake.fetchImpl).recordActivityOutcome(request)).toMatchObject({
      feedbackState: 'given_not_stored',
    });
    const old = stub(() => json(200, body));
    expect('feedbackState' in (await client(old.fetchImpl).recordActivityOutcome(request))!).toBe(
      false,
    );
    const quiz = stub(() =>
      json(200, {
        results: [
          {
            question_id: 'q1',
            status: 'correct',
            earned: 1,
            possible: 1,
            correct_answer: null,
            explanation: null,
            feedback: null,
            feedback_available: false,
            feedback_state: 'withheld',
            explanation_unavailable: true,
          },
          { question_id: 'q2', status: 'correct', earned: 1, possible: 1 },
        ],
        recorded: true,
        record_state: 'recorded',
        retryable: false,
      }),
    );
    const graded = await client(quiz.fetchImpl).gradeLearnerStageQuiz({
      ...SCOPE,
      sceneId: 'scene-q',
      answers: {},
    });
    expect(graded.results[0]).toMatchObject({
      feedbackAvailable: false,
      feedbackState: 'withheld',
      explanationUnavailable: true,
    });
    expect('feedbackState' in graded.results[1]!).toBe(false);
    expect('explanationUnavailable' in graded.results[1]!).toBe(false);
  });

  it('gradeLearnerStageQuiz passes recordState and per-result feedback / feedbackAvailable through', async () => {
    const kafuo = stub(() =>
      json(200, {
        teaching_package_version_id: 'tpv-1',
        scene_id: 'scene-q',
        results: [
          {
            question_id: 'q1',
            status: 'incorrect',
            earned: 0,
            possible: 1,
            correct_answer: null,
            explanation: null,
            feedback: 'راجع المثال',
            feedback_available: true,
          },
          {
            question_id: 'q2',
            status: 'correct',
            earned: 1,
            possible: 1,
            correct_answer: null,
            explanation: null,
            feedback: null,
            feedbackAvailable: false,
          },
          { question_id: 'q3', status: 'correct', earned: 1, possible: 1 },
        ],
        earned: 1,
        possible: 3,
        pending_possible: 0,
        recorded: false,
        record_state: 'pending',
        attempt_id: 'att-9',
        submission_key: 'sub-q',
        retryable: true,
      }),
    );
    const result = await client(kafuo.fetchImpl).gradeLearnerStageQuiz({
      ...SCOPE,
      sceneId: 'scene-q',
      answers: { q1: ['B'] },
      submissionKey: 'sub-q',
    });
    expect(result.recordState).toBe('pending');
    expect(result.results[0]).toMatchObject({ feedback: 'راجع المثال', feedbackAvailable: true });
    expect(result.results[1]).toMatchObject({ feedback: null, feedbackAvailable: false });
    expect('feedback' in result.results[2]!).toBe(false);
    expect('feedbackAvailable' in result.results[2]!).toBe(false);
    // camelCase top level is read too.
    const camel = stub(() =>
      json(200, { results: [], recorded: true, recordState: 'recorded', retryable: false }),
    );
    expect(
      (
        await client(camel.fetchImpl).gradeLearnerStageQuiz({
          ...SCOPE,
          sceneId: 'scene-q',
          answers: {},
        })
      ).recordState,
    ).toBe('recorded');
  });

  // GTP remediation challenge fix 2 (c): the learner stage-quiz grade outlives the backend's
  // 20 s short-answer grader (composition.py) plus a margin; every other call keeps its own.
  it('challenge fix 2: only the stage-quiz grade waits at least 30 s; other calls keep the configured timeout', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    try {
      const ok = stub(() => json(200, { results: [], recorded: true, retryable: false }));
      await client(ok.fetchImpl).gradeLearnerStageQuiz({ ...SCOPE, answers: {} });
      expect(timeout).toHaveBeenLastCalledWith(30_000);
      const outcome = stub(() => json(200, { activityId: 'a1', recorded: true }));
      await client(outcome.fetchImpl).recordActivityOutcome({
        ...SCOPE,
        activityId: 'a1',
        outcome: 'skipped',
      });
      expect(timeout).toHaveBeenLastCalledWith(10_000);
      // A longer configured timeout is kept for the quiz grade too.
      await client(ok.fetchImpl, { timeoutMs: 45_000 }).gradeLearnerStageQuiz({
        ...SCOPE,
        answers: {},
      });
      expect(timeout).toHaveBeenLastCalledWith(45_000);
    } finally {
      timeout.mockRestore();
    }
  });

  // GTP remediation I-1: the backend's uncertain 409 (`d1d52f82`) keeps its recordState.
  it('I-1: an uncertain 409 refusal carries its code and recordState (activity and quiz)', async () => {
    const uncertain = stub(() =>
      json(409, {
        error: { code: 'teaching_stage_quiz_outcome_uncertain', recordState: 'uncertain' },
      }),
    );
    await expect(
      client(uncertain.fetchImpl).recordActivityOutcome({
        ...SCOPE,
        activityId: 'a1',
        outcome: 'answered',
        response: '5',
        submissionKey: 'act:a1:1:k',
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: 'teaching_stage_quiz_outcome_uncertain',
      recordState: 'uncertain',
    });
    await expect(
      client(uncertain.fetchImpl).gradeLearnerStageQuiz({
        ...SCOPE,
        sceneId: 'scene-q',
        answers: { q1: ['A'] },
        submissionKey: 'sub-q',
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: 'teaching_stage_quiz_outcome_uncertain',
      recordState: 'uncertain',
    });
    // A refusal without one carries none.
    const conflict = stub(() =>
      json(409, { error: { code: 'teaching_stage_quiz_idempotency_conflict' } }),
    );
    await expect(
      client(conflict.fetchImpl).recordActivityOutcome({
        ...SCOPE,
        activityId: 'a1',
        outcome: 'skipped',
      }),
    ).rejects.toMatchObject({ status: 409, recordState: null });
  });

  // GTP fix-plan V1.1 B3 (K3): the read by key posts the scope + key and reads `grade` /
  // `outcome` with the same parsers as the posts; a 404 throws with its code.
  it('B3: readLearnerSubmission posts the key and reads grade and outcome', async () => {
    const read = stub(() =>
      json(200, {
        recordState: 'recorded',
        superseded: false,
        currentSubmissionKey: null,
        grade: {
          results: [{ question_id: 'q1', status: 'correct', earned: 1, possible: 1 }],
          recorded: true,
          record_state: 'recorded',
        },
        outcome: null,
      }),
    );
    const result = await client(read.fetchImpl).readLearnerSubmission({
      ...SCOPE,
      sceneId: 'scene-q',
      submissionKey: 'sub-q',
    });
    expect(read.captured[0]!.url).toContain('/learner-submission-reads');
    expect(JSON.parse(String(read.captured[0]!.init.body))).toMatchObject({
      sceneId: 'scene-q',
      submissionKey: 'sub-q',
    });
    expect(result).toMatchObject({
      recordState: 'recorded',
      superseded: false,
      currentSubmissionKey: null,
      outcome: null,
      grade: {
        recorded: true,
        recordState: 'recorded',
        results: [{ questionId: 'q1', status: 'correct', earned: 1, possible: 1 }],
      },
    });
    const unknown = stub(() => json(404, { error: { code: 'teaching_stage_submission_unknown' } }));
    await expect(
      client(unknown.fetchImpl).readLearnerSubmission({
        ...SCOPE,
        sceneId: 'scene-1',
        submissionKey: 'act:a1:1:k',
        activityId: 'a1',
      }),
    ).rejects.toMatchObject({ status: 404, code: 'teaching_stage_submission_unknown' });
  });

  // GTP fix-plan V1.1 B4 (K2): a retake carries `supersedesSubmissionKey`; the refusal of a
  // second supersede carries the lineage's `currentSubmissionKey`.
  it('B4: supersedesSubmissionKey is posted; already_superseded carries currentSubmissionKey', async () => {
    const refusal = stub(() =>
      json(409, {
        error: {
          code: 'teaching_stage_attempt_already_superseded',
          currentSubmissionKey: 'act:a1:3:new',
        },
      }),
    );
    await expect(
      client(refusal.fetchImpl).recordActivityOutcome({
        ...SCOPE,
        activityId: 'a1',
        outcome: 'answered',
        response: '5',
        submissionKey: 'act:a1:2:k',
        supersedesSubmissionKey: 'act:a1:1:k',
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: 'teaching_stage_attempt_already_superseded',
      currentSubmissionKey: 'act:a1:3:new',
    });
    expect(JSON.parse(String(refusal.captured[0]!.init.body))).toMatchObject({
      submissionKey: 'act:a1:2:k',
      supersedesSubmissionKey: 'act:a1:1:k',
    });
    await expect(
      client(refusal.fetchImpl).gradeLearnerStageQuiz({
        ...SCOPE,
        sceneId: 'scene-q',
        answers: { q1: ['A'] },
        submissionKey: 'sub-q:2',
        supersedesSubmissionKey: 'sub-q',
      }),
    ).rejects.toMatchObject({ currentSubmissionKey: 'act:a1:3:new' });
    expect(JSON.parse(String(refusal.captured[1]!.init.body))).toMatchObject({
      supersedesSubmissionKey: 'sub-q',
    });
    // A refusal without one carries none.
    const elsewhere = stub(() =>
      json(409, { error: { code: 'teaching_stage_answered_elsewhere' } }),
    );
    await expect(
      client(elsewhere.fetchImpl).recordActivityOutcome({
        ...SCOPE,
        activityId: 'a1',
        outcome: 'skipped',
      }),
    ).rejects.toMatchObject({
      code: 'teaching_stage_answered_elsewhere',
      currentSubmissionKey: null,
    });
  });
});
