import path from 'path';
import { EventEmitter } from 'events';

import type { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * GTP DG1-WP3 T6: the media route's protected-file gate (D6 c: S-7, S-8, S-10), the
 * ACCESS_CODE allowlist for the gated per-scene read, the signed release read client, and the
 * client half of the hold (D8).
 */

const mocks = vi.hoisted(() => ({
  realpath: vi.fn(),
  stat: vi.fn(),
  createReadStream: vi.fn(),
  protectedPaths: new Set<string>(),
  protectedFails: false,
  protectedUnknown: false,
  editorGrant: vi.fn(async () => false),
}));

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return {
    ...actual,
    promises: { ...actual.promises, realpath: mocks.realpath, stat: mocks.stat },
    createReadStream: mocks.createReadStream,
  };
});
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('@/lib/server/teaching-package/protected-media', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/server/teaching-package/protected-media')>();
  const paths = async () => {
    if (mocks.protectedUnknown) throw new actual.ProtectedMediaUnknown();
    if (mocks.protectedFails) throw new Error('db down');
    return mocks.protectedPaths;
  };
  return {
    ...actual,
    protectedMediaOfStage: vi.fn(paths),
    // GTP fix-plan V1.1 A3: the route reads the set with its classification (none here).
    protectedMediaClassificationOfStage: vi.fn(async () => ({ paths: await paths() })),
  };
});
vi.mock('@/lib/server/teaching-package/editor-grant-tenant-access', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/lib/server/teaching-package/editor-grant-tenant-access')
  >()),
  holdsLessonEditorGrant: mocks.editorGrant,
}));

import { GET } from '@/app/api/classroom-media/[classroomId]/[...path]/route';
import { isOpenApiRequest } from '@/lib/config/access-code-allowlist';
import {
  fetchReleasedScene,
  gradeLearnerQuiz,
  heldMarkerOf,
  quizResultsFromLearnerGrade,
  recordActivityOutcome,
  requestShowSolution,
  withReleasedScene,
} from '@/lib/playback/attempt-hold';
import { CLASSROOMS_DIR } from '@/lib/server/classroom-storage';
import { signLearnerMediaUrls } from '@/lib/server/teaching-package/classroom-media-signature';
import { KafuoIntegrationClient } from '@/lib/server/tutor/kafuo-integration-client';
import type { Scene } from '@/lib/types/stage';

const STAGE = 'stage-media';

function stream() {
  const emitter = new EventEmitter() as EventEmitter & { destroy: () => void };
  emitter.destroy = vi.fn();
  queueMicrotask(() => {
    emitter.emit('data', Buffer.from('mp3'));
    emitter.emit('end');
  });
  return emitter;
}

function media(file: string, query = '') {
  const url = `http://localhost/api/classroom-media/${STAGE}/media/${file}${query}`;
  const req = new Request(url);
  // The route reads `req.nextUrl`; a plain Request has none.
  Object.assign(req, { nextUrl: new URL(url), cookies: { get: () => undefined } });
  return GET(req as unknown as NextRequest, {
    params: Promise.resolve({ classroomId: STAGE, path: ['media', file] }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('ACCESS_CODE', '');
  vi.stubEnv('TEACHING_PACKAGE_GRANT_SECRET', 'grant-secret-for-media-tests-0123456789');
  mocks.protectedPaths = new Set([`${STAGE}/media/tts-sol.mp3`]);
  mocks.realpath.mockImplementation(async (file: string) => file);
  mocks.stat.mockResolvedValue({ isFile: () => true, size: 3 });
  mocks.createReadStream.mockImplementation(() => stream());
});
afterEach(() => vi.unstubAllEnvs());

describe('media route: protected files (D6 c, condition 3)', () => {
  it('S-7: a protected file needs a signed link even without ACCESS_CODE', async () => {
    const res = await media('tts-sol.mp3');
    expect(res.status).toBe(401);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(mocks.createReadStream).not.toHaveBeenCalled();
  });

  it('S-10: a served protected file is private, no-store (never public/immutable)', async () => {
    // GTP fix-plan V1.1 A3 rule 2: an unscoped v1 link (served here before A3) no longer opens
    // a protected file; a learner link also needs its release (attempt-release-legacy-invariant
    // A3 block). An editor grant is served, never public or immutable.
    const signed = signLearnerMediaUrls(
      `/api/classroom-media/${STAGE}/media/tts-sol.mp3`,
      Math.floor(Date.now() / 1000) + 600,
    );
    const query = signed.slice(signed.indexOf('?'));
    const refused = await media('tts-sol.mp3', query);
    expect(refused.status).toBe(401);
    expect(refused.headers.get('Cache-Control')).toBe('no-store');
    mocks.editorGrant.mockResolvedValueOnce(true);
    const res = await media('tts-sol.mp3', query);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('an expired signature is refused; an editor grant is enough', async () => {
    const expired = signLearnerMediaUrls(
      `/api/classroom-media/${STAGE}/media/tts-sol.mp3`,
      Math.floor(Date.now() / 1000) - 10,
    );
    expect((await media('tts-sol.mp3', expired.slice(expired.indexOf('?')))).status).toBe(401);
    mocks.editorGrant.mockResolvedValueOnce(true);
    expect((await media('tts-sol.mp3')).status).toBe(200);
  });

  it('every other file is served as before (open mode: public, immutable)', async () => {
    const res = await media('other.png');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=86400, immutable');
    expect(path.isAbsolute(CLASSROOMS_DIR)).toBe(true);
  });

  it('R-292: a known new-content Stage whose set cannot be read: the file is treated as protected', async () => {
    mocks.protectedUnknown = true;
    try {
      expect((await media('other.png')).status).toBe(401);
      // GTP fix-plan V1.1 A3 rule 5: a learner link cannot be checked against its release
      // while the set is unknown. The v1 link (served before A3) is refused; a scoped one is
      // refused retryably; an editor grant is served private, no-store.
      const signed = signLearnerMediaUrls(
        `/api/classroom-media/${STAGE}/media/other.png`,
        Math.floor(Date.now() / 1000) + 600,
      );
      expect((await media('other.png', signed.slice(signed.indexOf('?')))).status).toBe(401);
      const scoped = signLearnerMediaUrls(
        `/api/classroom-media/${STAGE}/media/other.png`,
        Math.floor(Date.now() / 1000) + 600,
        { tenantId: '1', studentRef: 'ref', learningItemId: '55', learningItemType: 'lesson' },
      );
      const retry = await media('other.png', scoped.slice(scoped.indexOf('?')));
      expect(retry.status).toBe(503);
      expect(retry.headers.get('Retry-After')).toBe('5');
      mocks.editorGrant.mockResolvedValueOnce(true);
      const res = await media('other.png');
      expect(res.status).toBe(200);
      expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    } finally {
      mocks.protectedUnknown = false;
    }
  });

  it("N2: any other failure of the protected-set read is today's behaviour, never 503 or 401", async () => {
    mocks.protectedFails = true;
    try {
      const res = await media('tts-sol.mp3');
      expect(res.status).toBe(200);
      expect(res.headers.get('Cache-Control')).toBe('public, max-age=86400, immutable');
    } finally {
      mocks.protectedFails = false;
    }
  });
});

describe('ACCESS_CODE allowlist: the gated per-scene read', () => {
  const request = (pathname: string, cookie: boolean, method = 'GET') => ({
    nextUrl: new URL(`http://localhost${pathname}`),
    method,
    cookies: { get: () => (cookie ? { value: 'grant' } : undefined) },
  });

  it('opens GET of one learner scene with the grant cookie only', () => {
    expect(
      isOpenApiRequest(request('/api/persistence/documents/stage-1/scenes/scene-1', true) as never),
    ).toBe(true);
    expect(
      isOpenApiRequest(
        request('/api/persistence/documents/stage-1/scenes/scene-1', false) as never,
      ),
    ).toBe(false);
    expect(
      isOpenApiRequest(
        request('/api/persistence/documents/stage-1/scenes/scene-1', true, 'PUT') as never,
      ),
    ).toBe(false);
    expect(
      isOpenApiRequest(request('/api/persistence/documents/stage-1/scenes/a/b', true) as never),
    ).toBe(false);
  });
});

describe('the signed release read (KafuoIntegrationClient.activityReleases)', () => {
  it('posts the activities and keeps only well-formed approved releases', async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({
        released: [
          { sceneId: 's1', activityId: 'one_slide_check:s1', reason: 'show_solution' },
          { sceneId: 's2', activityId: 'x', reason: 'forged' },
        ],
      }),
    ) as unknown as typeof fetch;
    const client = new KafuoIntegrationClient({
      baseUrl: 'https://k.test/x',
      secret: 's',
      fetchImpl,
    });
    const out = await client.activityReleases({
      tenantId: '1',
      learningItemId: '55',
      versionId: 'tpv-1',
      studentRef: 'ref',
      activities: [
        { sceneId: 's1', activityId: 'one_slide_check:s1', activityClass: 'one_slide_check' },
      ],
    });
    expect(out).toEqual([
      { sceneId: 's1', activityId: 'one_slide_check:s1', reason: 'show_solution' },
    ]);
    const [url, init] = (fetchImpl as unknown as { mock: { calls: [string, RequestInit][] } }).mock
      .calls[0]!;
    expect(String(url)).toContain('/activity-releases');
    expect(JSON.parse(String(init.body))).toMatchObject({ studentRef: 'ref' });
  });

  it('throws on a refusal (the caller then holds: fail closed)', async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({ error: { code: 'teaching_stage_version_stale' } }, { status: 409 }),
    ) as unknown as typeof fetch;
    const client = new KafuoIntegrationClient({
      baseUrl: 'https://k.test/x',
      secret: 's',
      fetchImpl,
    });
    await expect(
      client.activityReleases({
        tenantId: '1',
        learningItemId: '55',
        versionId: 'v',
        studentRef: 'r',
        activities: [],
      }),
    ).rejects.toThrow();
  });
});

describe('client hold (D8)', () => {
  const held = {
    id: 'scene-check',
    attemptBoundary: {
      state: 'held',
      activityId: 'a',
      activityClass: 'one_slide_check',
      itemsCard: null,
      releaseEvents: [],
    },
  };

  it('keeps a held scene until the gated read returns it released', async () => {
    expect(heldMarkerOf(held)).not.toBeNull();
    const stillHeld = vi.fn(async () => Response.json(held)) as unknown as typeof fetch;
    expect(await fetchReleasedScene('stage-1', 'scene-check', stillHeld)).toBeNull();
    const released = { id: 'scene-check', actions: [{ id: 'sol' }] };
    const open = vi.fn(async () => Response.json(released)) as unknown as typeof fetch;
    const scene = await fetchReleasedScene('stage-1', 'scene-check', open);
    expect(scene).toEqual(released);
    const [, init] = (open as unknown as { mock: { calls: [string, RequestInit][] } }).mock
      .calls[0]!;
    expect(init.headers).toEqual({ 'x-kafuo-client-capabilities': 'attempt_release_v1' });
    expect(withReleasedScene([held as unknown as Scene, { id: 'x' } as Scene], scene!)).toEqual([
      released,
      { id: 'x' },
    ]);
    const failing = vi.fn(async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    expect(await fetchReleasedScene('stage-1', 'scene-check', failing)).toBeNull();
  });

  // GTP DG5 T5 (d-6): the TE web learner's client calls.
  it('DG5 T5: show solution, activity outcome and quiz grade post to the learner-stage routes', async () => {
    const calls: Array<[string, RequestInit]> = [];
    const answer = (status: number, body: unknown) =>
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push([url, init]);
        return Response.json(body, { status });
      }) as unknown as typeof fetch;
    const input = {
      stageId: 'stage-1',
      sceneId: 'scene-check',
      activityId: 'one_slide_check:scene-check',
      idempotencyKey: 'show-solution:one_slide_check:scene-check',
    };
    expect(await requestShowSolution(input, answer(200, { reason: 'show_solution' }))).toEqual({
      ok: true,
    });
    expect(calls[0]![0]).toBe('/api/teaching-packages/learner-activity-releases');
    // GTP fix-plan V1.1 D1-delivery (EXPECTATION CHANGED, labelled; was without the last
    // two): the TE web learner also declares activity_conditional_v1 and mark_until_v1.
    // GTP fix-plan V1.1 F7-followup (EXPECTATION CHANGED, labelled; was without
    // ',reveal_v1,annotate_v1'): honoured by the server only under a g5.v16 grant.
    // Vertical expandable whiteboard, plan §4.10 (EXPECTATION CHANGED, labelled; was without
    // ',lecture_board_v1'): the client says it can play a lecture board. The server keeps the
    // board only for a staff preview grant on a g5.v16 package; the learner-stage routes only
    // ask whether a token they know is present, so this post is answered as before.
    expect(new Headers(calls[0]![1].headers).get('x-kafuo-client-capabilities')).toBe(
      'attempt_release_v1,activity_v1,pause_v1,typed_answer_v1,activity_conditional_v1,mark_until_v1,reveal_v1,annotate_v1,lecture_board_v1',
    );
    expect(JSON.parse(String(calls[0]![1].body))).toEqual(input);
    expect(
      await requestShowSolution(
        input,
        answer(409, { error: { code: 'teaching_activity_requires_attempt' } }),
      ),
    ).toEqual({ ok: false, reason: 'requires_attempt' });
    expect(await requestShowSolution(input, answer(503, {}))).toEqual({
      ok: false,
      reason: 'unavailable',
    });

    const outcome = await recordActivityOutcome(
      { stageId: 'stage-1', sceneId: 's', activityId: 'a1', outcome: 'answered', response: '4' },
      answer(200, { status: 'correct', feedback: 'f', recorded: true }),
    );
    // GT-06/GT-13 (D2/D3): retryable, recordState and provenance pass through.
    expect(outcome).toEqual({
      status: 'correct',
      code: null,
      explanation: null,
      feedback: 'f',
      recorded: true,
      retryable: false,
      recordState: null,
      provenance: null,
    });
    expect(calls.at(-1)![0]).toBe('/api/teaching-packages/learner-activity-outcomes');
    expect(
      await recordActivityOutcome(
        { stageId: 'stage-1', sceneId: 's', activityId: 'a1', outcome: 'skipped' },
        answer(503, {}),
      ),
    ).toBeNull();
    expect(
      await recordActivityOutcome(
        {
          stageId: 'stage-1',
          sceneId: 's',
          activityId: 'a1',
          outcome: 'skipped',
          submissionKey: 'act:a1:1:k',
        },
        answer(200, {
          status: 'unanswered',
          recorded: false,
          retryable: true,
          recordState: 'uncertain',
          provenance: 'client_reported',
        }),
      ),
    ).toEqual({
      status: 'unanswered',
      code: null,
      explanation: null,
      feedback: null,
      recorded: false,
      retryable: true,
      recordState: 'uncertain',
      provenance: 'client_reported',
    });
    expect(JSON.parse(String(calls.at(-1)![1].body)).submissionKey).toBe('act:a1:1:k');
    // A definitive refusal is unrecorded and not retryable, with its code.
    expect(
      await recordActivityOutcome(
        { stageId: 'stage-1', sceneId: 's', activityId: 'a1', outcome: 'skipped' },
        answer(422, { error: { code: 'teaching_stage_activity_rejected' } }),
      ),
    ).toEqual({
      status: null,
      code: 'teaching_stage_activity_rejected',
      explanation: null,
      feedback: null,
      recorded: false,
      retryable: false,
      recordState: 'failed',
      provenance: null,
    });

    const grade = await gradeLearnerQuiz(
      { stageId: 'stage-1', sceneId: 'q', answers: { q1: ['A'] } },
      answer(200, {
        results: [
          { questionId: 'q1', status: 'correct', earned: 2 },
          { questionId: 'q2', status: 'pending_review', earned: 0 },
        ],
      }),
    );
    expect(calls.at(-1)![0]).toBe('/api/teaching-packages/learner-quiz-grades');
    expect(quizResultsFromLearnerGrade([{ id: 'q1' }, { id: 'q2' }, { id: 'q3' }], grade!)).toEqual(
      [
        { questionId: 'q1', correct: true, status: 'correct', earned: 2 },
        { questionId: 'q2', correct: null, status: 'unavailable', earned: 0 },
        { questionId: 'q3', correct: null, status: 'unavailable', earned: 0 },
      ],
    );

    // The TE web learner's re-read declares its whole capability list.
    const reread = answer(200, { id: 'scene-check', actions: [] });
    await fetchReleasedScene(
      'stage-1',
      'scene-check',
      reread,
      'attempt_release_v1,activity_v1,pause_v1,typed_answer_v1',
    );
    expect(calls.at(-1)![1].headers).toEqual({
      'x-kafuo-client-capabilities': 'attempt_release_v1,activity_v1,pause_v1,typed_answer_v1',
    });
  });

  it('DG5 T5: the learner-stage routes sit under the open teaching-packages prefix (self-authenticated)', () => {
    for (const path of [
      'learner-activity-releases',
      'learner-activity-outcomes',
      'learner-quiz-grades',
    ]) {
      const url = `http://localhost/api/teaching-packages/${path}`;
      expect(
        isOpenApiRequest({
          nextUrl: new URL(url),
          method: 'POST',
          headers: new Headers(),
          cookies: { get: () => undefined },
        } as never),
      ).toBe(true);
    }
  });
});
