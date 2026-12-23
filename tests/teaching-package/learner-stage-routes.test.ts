/**
 * GTP DG5 T5 (d-6): the TE web learner's three learner-stage routes. Each needs the learner
 * grant for the Stage and the capability header, answers `no-store`, sends the student's
 * own scope to the signed backend call, passes the backend's refusals through and never
 * logs the body. "Show solution" is accepted only for an activity held on this Stage with
 * `show_solution` among its release events (d-22: a MATH one-slide check).
 */
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  grants: [] as unknown[],
  access: vi.fn(),
  showSolution: vi.fn(),
  lessonRewards: vi.fn(),
  recordActivityOutcome: vi.fn(),
  gradeLearnerStageQuiz: vi.fn(),
  advanceLearnerNativeEpisode: vi.fn(),
  /** GTP fix-plan V1.1 B3 harness addition: the K3 read by submission key. */
  readLearnerSubmission: vi.fn(),
  readLearnerScene: vi.fn(),
  context: vi.fn(),
  errors: [] as unknown[],
  /** GT-09: the pinned version's own row (its Teaching Model decides admission). */
  readVersion: vi.fn(),
}));

vi.mock('@/lib/persistence/teaching-package', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/persistence/teaching-package')>()),
  readVersion: mocks.readVersion,
}));

vi.mock('@/lib/config/feature-flags', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/config/feature-flags')>()),
  isTeachingPackageApiConfigured: () => true,
}));
vi.mock('@/lib/server/teaching-package/editor-grant', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/teaching-package/editor-grant')>()),
  readEditorGrants: () => mocks.grants,
}));
vi.mock('@/lib/server/tutor/learner-access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/tutor/learner-access')>()),
  evaluateLearnerGrantAccess: mocks.access,
}));
vi.mock('@/lib/server/tutor/runtime-deps', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/tutor/runtime-deps')>()),
  resolveTutorRuntimeDeps: async () => ({ pool: {} }),
}));
vi.mock('@/lib/server/tutor/kafuo-integration-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/tutor/kafuo-integration-client')>()),
  isKafuoIntegrationConfigured: () => true,
  getKafuoIntegrationClient: () => ({
    showSolution: mocks.showSolution,
    lessonRewards: mocks.lessonRewards,
    recordActivityOutcome: mocks.recordActivityOutcome,
    gradeLearnerStageQuiz: mocks.gradeLearnerStageQuiz,
    advanceLearnerNativeEpisode: mocks.advanceLearnerNativeEpisode,
    readLearnerSubmission: mocks.readLearnerSubmission,
  }),
}));
vi.mock('@/lib/server/teaching-package/learner-scene', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/teaching-package/learner-scene')>()),
  readLearnerScene: mocks.readLearnerScene,
}));
vi.mock('@/lib/server/teaching-package/learner-attempt-hold', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/teaching-package/learner-attempt-hold')>()),
  cachedStageReleaseContext: mocks.context,
}));
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

import {
  KafuoIntegrationError,
  KafuoUnreachableError,
} from '@/lib/server/tutor/kafuo-integration-client';

const STAGE = 'stage-1';
const VERSION = 'tpv-1';
const SECRET_RESPONSE = 'SECRET-LEARNER-RESPONSE';
const ITEM = '1) اكتب معادلة المستقيم الذي ميله 2 ومقطعه 3.';

const GRANT = {
  purpose: 'learner',
  tenantId: '7',
  versionId: VERSION,
  stageId: STAGE,
  capability: 'read',
  learnerKey: 'tp:learner',
  student: { studentRef: 'ref-1' },
  // GTP fix-plan V1.1 A1a: these routes serve g5.v16 only, and g5.v16 only to a registered
  // staff test-student (owner ruling S-1). A real learner grant is the A-N1 case below.
  audience: 'staff_preview',
};
const SCOPE = {
  tenantId: '7',
  studentRef: 'ref-1',
  learningItemId: '9',
  learningItemType: 'lesson',
};

/** A MATH one-slide check: held until `show_solution`. */
const check = {
  id: 'scene-check',
  type: 'slide',
  order: 2,
  title: 'تحقق',
  sourceContentUnitIds: ['u-check'],
  content: {
    type: 'slide',
    contentRole: 'worked_example',
    canvas: {
      elements: [
        {
          id: 'el-item',
          type: 'text',
          content: `<p>${ITEM}</p>`,
          left: 0,
          top: 0,
          width: 9,
          height: 9,
        },
        { id: 'el-sol', type: 'latex', latex: 'y=2x+3', left: 0, top: 20, width: 9, height: 9 },
      ],
    },
  },
  actions: [
    { id: 'sp-item', type: 'spotlight', elementId: 'el-item' },
    { id: 's-read', type: 'speech', text: 'السؤال: اكتب المعادلة.' },
    { id: 's-cue', type: 'speech', text: 'وقف الفيديو الحين وجرّب تحل بنفسك.' },
    { id: 'sp-sol', type: 'spotlight', elementId: 'el-sol' },
    { id: 's-sol', type: 'speech', text: 'الحل.' },
  ],
};
const explain = {
  id: 'scene-explain',
  type: 'slide',
  order: 1,
  title: 'الشرح',
  sourceContentUnitIds: ['u-key'],
  content: { type: 'slide', contentRole: 'explanation', canvas: { elements: [] } },
  actions: [{ id: 'e1', type: 'speech', text: 'شرح.' }],
};
const CONTEXT = {
  detector: {
    units: [
      { contentUnitId: 'u-key', element: 'key_concept', text: 'مفهوم' },
      { contentUnitId: 'u-check', element: 'try_it', text: ITEM },
    ],
    expectedAnswers: {},
  },
  subjectCode: 'MATH',
  unitTexts: new Map([['u-check', ITEM]]),
};

/**
 * GTP fix-plan V1.1 B2 (changed harness, labelled): every learner post now carries the
 * `learnerKey` its panel was bound to at mount, so a body that does not name one is sent with
 * the Stage grant's own key (`tp:learner`). The B2 block below sends a missing or another key
 * explicitly.
 */
function request(path: string, body: unknown, capabilities: string | null) {
  const bound =
    body && typeof body === 'object' && !Array.isArray(body) && !('learnerKey' in body)
      ? { ...body, learnerKey: GRANT.learnerKey }
      : body;
  return new NextRequest(`http://localhost/api/teaching-packages/${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(capabilities ? { 'x-kafuo-client-capabilities': capabilities } : {}),
    },
    body: JSON.stringify(bound),
  });
}

async function releases(body: unknown, capabilities: string | null = 'attempt_release_v1') {
  const { POST } = await import('@/app/api/teaching-packages/learner-activity-releases/route');
  return POST(request('learner-activity-releases', body, capabilities));
}
async function outcomes(body: unknown, capabilities: string | null = 'activity_v1') {
  const { POST } = await import('@/app/api/teaching-packages/learner-activity-outcomes/route');
  return POST(request('learner-activity-outcomes', body, capabilities));
}
async function quizGrades(body: unknown, capabilities: string | null = 'attempt_release_v1') {
  const { POST } = await import('@/app/api/teaching-packages/learner-quiz-grades/route');
  return POST(request('learner-quiz-grades', body, capabilities));
}

async function submissionReads(body: unknown, capabilities: string | null = 'attempt_release_v1') {
  const { POST } = await import('@/app/api/teaching-packages/learner-submission-reads/route');
  return POST(request('learner-submission-reads', body, capabilities));
}

let errorSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  mocks.grants = [GRANT];
  mocks.access.mockReset().mockResolvedValue({ kind: 'allowed', scope: SCOPE });
  mocks.showSolution.mockReset().mockResolvedValue({
    sceneId: 'scene-check',
    activityId: 'one_slide_check:scene-check',
    reason: 'show_solution',
    releasedAt: '2026-12-05T00:00:00Z',
  });
  mocks.recordActivityOutcome.mockReset();
  mocks.gradeLearnerStageQuiz.mockReset();
  mocks.readLearnerSubmission.mockReset();
  mocks.readLearnerScene.mockReset().mockResolvedValue({
    document: { stage: { subjectCode: 'MATH' }, scenes: [explain, check] },
  });
  mocks.context.mockReset().mockResolvedValue(CONTEXT);
  mocks.readVersion.mockReset().mockResolvedValue(versionRow('g5.v16'));
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});

function versionRow(teachingModelVersion: string) {
  return {
    id: VERSION,
    tenantId: '7',
    status: 'approved',
    currentStageId: STAGE,
    teachingModel: { key: 'g5', version: teachingModelVersion },
  };
}

describe('GT-09: admission is server-side, by the pinned version (new content only)', () => {
  const calls = () =>
    mocks.showSolution.mock.calls.length +
    mocks.recordActivityOutcome.mock.calls.length +
    mocks.gradeLearnerStageQuiz.mock.calls.length;
  const all = () => [
    releases({
      stageId: STAGE,
      versionId: VERSION,
      sceneId: 'scene-check',
      activityId: 'one_slide_check:scene-check',
      idempotencyKey: 'idem-1',
    }),
    outcomes({ stageId: STAGE, sceneId: 'scene-1', activityId: 'a1', outcome: 'answered' }),
    quizGrades({ stageId: STAGE, sceneId: 'scene-q', answers: { q1: ['A'] } }),
  ];

  it('refuses a stale stage binding and an unpublished version before forwarding', async () => {
    for (const changed of [{ currentStageId: 'different' }, { status: 'draft' }]) {
      mocks.readVersion.mockResolvedValue({ ...versionRow('g5.v16'), ...changed });
      for (const response of await Promise.all(all())) expect(response.status).toBe(404);
    }
    expect(calls()).toBe(0);
    expect(mocks.access).not.toHaveBeenCalled();
  });

  it('a learner on an existing package cannot reach any route by declaring the capability', async () => {
    for (const pinned of ['g5.v15', 'g5.v12', 'g5.v1']) {
      mocks.readVersion.mockResolvedValue(versionRow(pinned));
      for (const response of await Promise.all(all())) {
        expect(response.status).toBe(404);
        expect(response.headers.get('cache-control')).toBe('no-store');
      }
    }
    expect(calls()).toBe(0);
    expect(mocks.access).not.toHaveBeenCalled();
    // The version is read in the grant's own tenant.
    expect(mocks.readVersion).toHaveBeenCalledWith(expect.anything(), VERSION, { tenantId: '7' });
  });

  it('an unknown version is 404; a version read failure is a retryable 503, never admitted', async () => {
    mocks.readVersion.mockResolvedValue(null);
    for (const response of await Promise.all(all())) expect(response.status).toBe(404);
    mocks.readVersion.mockRejectedValue(new Error('db down'));
    for (const response of await Promise.all(all())) expect(response.status).toBe(503);
    expect(calls()).toBe(0);
  });

  it('A1a / A-N1: a real learner grant (no staff-preview audience) is 404 on every route', async () => {
    const { audience: _staff, ...realLearner } = GRANT;
    mocks.grants = [realLearner];
    for (const response of await Promise.all(all())) {
      expect(response.status).toBe(404);
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
    expect(calls()).toBe(0);
    expect(mocks.access).not.toHaveBeenCalled();
  });

  it('a g5.v16 (new-content) version is admitted for a staff-preview grant', async () => {
    mocks.gradeLearnerStageQuiz.mockResolvedValue({ earned: 1, possible: 1, recorded: true });
    const response = await quizGrades({
      stageId: STAGE,
      sceneId: 'scene-q',
      answers: { q1: ['A'] },
    });
    expect(response.status).toBe(200);
    expect(mocks.gradeLearnerStageQuiz).toHaveBeenCalledTimes(1);
  });
});
afterEach(() => errorSpy.mockRestore());

describe('signed native advance route', () => {
  const gate = 'TEACHING_ENGINE_WHITEBOARD_STAFF_PREVIEW_QUALIFIED';
  const learnerRef = 'n'.repeat(32);
  const body = {
    stageId: STAGE,
    sceneId: 'scene-native',
    expectedVersion: 3,
    idempotencyKey: 'native-advance-3',
    activeHoldActionId: null,
  };
  const checkpoint = {
    kind: 'native-step-v2' as const,
    stageId: STAGE,
    versionId: VERSION,
    currentSceneId: body.sceneId,
    previousSceneIds: [],
    nativeEpisode: {
      episodeId: 'episode-2',
      stageRevision: 5,
      programDigest: 'a'.repeat(64),
      lastVisibleStepId: 'step-1',
      lastVisibleSentenceId: 'sentence-2',
      activeHoldActionId: null,
      cursorVersion: 4,
    },
  };

  async function advance(
    payload: unknown = body,
    capability: string | null = 'whiteboard_sentence_hold_v1',
  ) {
    const { POST } = await import('@/app/api/teaching-packages/learner-native-advance/route');
    return POST(request('learner-native-advance', payload, capability));
  }

  beforeEach(() => {
    vi.stubEnv(gate, 'true');
    mocks.grants = [{ ...GRANT, learnerRef }];
    mocks.advanceLearnerNativeEpisode.mockReset().mockResolvedValue(checkpoint);
  });

  afterEach(() => vi.unstubAllEnvs());

  it('derives the signed Backend scope from the grant and sends the nullable hold', async () => {
    const response = await advance();
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ checkpoint });
    expect(mocks.advanceLearnerNativeEpisode).toHaveBeenCalledExactlyOnceWith({
      ...body,
      tenantId: SCOPE.tenantId,
      learningItemId: SCOPE.learningItemId,
      versionId: VERSION,
      studentRef: SCOPE.studentRef,
      learnerRef,
    });
    await advance({ ...body, activeHoldActionId: 'hold-2' });
    expect(mocks.advanceLearnerNativeEpisode).toHaveBeenLastCalledWith(
      expect.objectContaining({
        activeHoldActionId: 'hold-2',
      }),
    );
  });

  it('refuses legacy clients, grant substitution and unscoped requests before forwarding', async () => {
    expect((await advance(body, null)).status).toBe(400);
    expect((await advance({ ...body, activeHoldActionId: undefined })).status).toBe(400);
    expect((await advance({ ...body, expectedVersion: 0 })).status).toBe(400);
    expect((await advance({ ...body, idempotencyKey: '' })).status).toBe(400);
    expect((await advance({ ...body, learnerRef: 'forged' })).status).toBe(400);
    expect((await advance({ ...body, stageId: 'other-stage' })).status).toBe(404);
    expect((await advance({ ...body, versionId: 'other-version' })).status).toBe(404);
    expect((await advance({ ...body, learnerKey: 'other-learner' })).status).toBe(409);
    mocks.grants = [{ ...GRANT, learnerRef, audience: 'learner' }];
    expect((await advance()).status).toBe(404);
    mocks.grants = [GRANT];
    expect((await advance()).status).toBe(404);
    vi.stubEnv(gate, 'false');
    const disabled = await advance();
    expect(disabled.status).toBe(404);
    expect(disabled.headers.get('cache-control')).toBe('no-store');
    expect(mocks.advanceLearnerNativeEpisode).not.toHaveBeenCalled();
  });

  it('repeats one release under its own key, and only for the learner of the grant', async () => {
    const release = { ...body, activeHoldActionId: 'think' };
    const [one, two] = [await advance(release), await advance(release)];
    expect(await one.json()).toEqual(await two.json());
    const sent = mocks.advanceLearnerNativeEpisode.mock.calls.map(([command]) => command);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[0]).toMatchObject({ idempotencyKey: body.idempotencyKey, learnerRef });

    // The client cannot say that a stop is optional.
    for (const claim of [{ optional: true }, { allowContinue: true }, { purpose: 'thinking' }])
      expect((await advance({ ...release, ...claim })).status).toBe(400);
    expect(mocks.advanceLearnerNativeEpisode).toHaveBeenCalledTimes(2);

    // The same request under another learner's grant moves that learner only.
    const other = 'm'.repeat(32);
    mocks.grants = [{ ...GRANT, learnerRef: other }];
    await advance(release);
    expect(mocks.advanceLearnerNativeEpisode).toHaveBeenLastCalledWith(
      expect.objectContaining({ learnerRef: other, activeHoldActionId: 'think' }),
    );
  });

  it('G2-11 forwards arrive and resume only for an exact active automatic pause', async () => {
    for (const autoPause of ['arrive', 'resume'] as const) {
      expect((await advance({ ...body, autoPause, activeHoldActionId: 'pause-1' })).status).toBe(
        200,
      );
      expect(mocks.advanceLearnerNativeEpisode).toHaveBeenLastCalledWith(
        expect.objectContaining({
          learnerRef,
          autoPause,
          activeHoldActionId: 'pause-1',
        }),
      );
    }
    mocks.advanceLearnerNativeEpisode.mockClear();
    expect((await advance({ ...body, autoPause: 'arrive' })).status).toBe(400);
    expect(
      (await advance({ ...body, autoPause: 'finish', activeHoldActionId: 'pause-1' })).status,
    ).toBe(400);
    expect(mocks.advanceLearnerNativeEpisode).not.toHaveBeenCalled();
  });

  it('G2-13 accepts the same signed session reference for advance and the new live checkpoint', async () => {
    const ref = 'legacy-native-session-reference-fixture';
    const { readLearnerNativeSentenceCheckpoint } =
      await import('@/lib/server/tutor/learner-access');
    const grant = {
      ...GRANT,
      learnerRef: ref,
    } as Parameters<typeof readLearnerNativeSentenceCheckpoint>[0];
    const scope = { ...SCOPE, versionId: VERSION };
    mocks.grants = [grant];
    let saved = {
      ...checkpoint,
      nativeEpisode: {
        ...checkpoint.nativeEpisode,
        lastVisibleSentenceId: 'sentence-1',
        cursorVersion: 3,
      },
    };
    const checkLearnerAccess = vi.fn(async () => ({ allowed: true as const, checkpoint: saved }));
    const deps = { configured: true, client: { checkLearnerAccess } };
    const read = () => readLearnerNativeSentenceCheckpoint(grant, scope, deps);
    expect((await read())?.nativeEpisode.lastVisibleSentenceId).toBe('sentence-1');
    mocks.advanceLearnerNativeEpisode.mockImplementationOnce(async ({ learnerRef }) => {
      expect(learnerRef).toBe(ref);
      saved = checkpoint;
      return saved;
    });
    const response = await advance();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ checkpoint });
    expect(await read()).toEqual(checkpoint);
    expect(checkLearnerAccess).toHaveBeenLastCalledWith({
      ...scope,
      checkpoint: { kind: 'native-step-v2', stageId: STAGE, learnerRef: ref },
    });
  });

  it('preserves compare-and-swap refusals and treats a Backend outage as retryable', async () => {
    for (const code of [
      'teaching_session_stale_version',
      'teaching_session_idempotency_conflict',
      'teaching_transition_not_allowed',
    ]) {
      mocks.advanceLearnerNativeEpisode.mockRejectedValueOnce(
        new KafuoIntegrationError('private', 409, code),
      );
      const response = await advance();
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: { code, retryable: false } });
    }
    mocks.advanceLearnerNativeEpisode.mockRejectedValueOnce(new KafuoUnreachableError('down'));
    const unavailable = await advance();
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toEqual({
      error: { code: 'learner_stage_unavailable', retryable: true },
    });
  });
});

describe('learner-activity-releases (C4)', () => {
  const body = {
    stageId: STAGE,
    versionId: VERSION,
    sceneId: 'scene-check',
    activityId: 'one_slide_check:scene-check',
    idempotencyKey: 'idem-1',
  };

  it('forwards a held MATH one-slide check with the student scope; no-store', async () => {
    const response = await releases(body);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toMatchObject({ reason: 'show_solution' });
    expect(mocks.showSolution).toHaveBeenCalledWith({
      tenantId: '7',
      learningItemId: '9',
      versionId: VERSION,
      studentRef: 'ref-1',
      sceneId: 'scene-check',
      activityId: 'one_slide_check:scene-check',
      activityClass: 'one_slide_check',
      idempotencyKey: 'idem-1',
    });
  });

  it('404 for an activity that is not held (or has no show_solution event); never forwarded', async () => {
    const notHeld = await releases({
      ...body,
      sceneId: 'scene-explain',
      activityId: 'one_slide_check:scene-explain',
    });
    expect(notHeld.status).toBe(404);
    // An activity id of a class the scene does not hold (never offered "show solution").
    const wrongClass = await releases({ ...body, activityId: 'exercise_solution:scene-check' });
    expect(wrongClass.status).toBe(404);
    expect(mocks.showSolution).not.toHaveBeenCalled();
  });

  it('GTP fix-plan V1.1 A4: a non-MATH check now offers "show solution" (owner ruling d-22/d-27)', async () => {
    // Changed expectation: before A4 a PHYSICS one-slide check had no show_solution event
    // (404, never forwarded); the approved matrix gives a non-Math check either event.
    mocks.context.mockResolvedValue({ ...CONTEXT, subjectCode: 'PHYSICS' });
    mocks.readLearnerScene.mockResolvedValue({
      document: { stage: { subjectCode: 'PHYSICS' }, scenes: [explain, check] },
    });
    expect((await releases(body)).status).toBe(200);
    expect(mocks.showSolution).toHaveBeenCalledTimes(1);
  });

  it('requires the capability and a grant for the Stage', async () => {
    const without = await releases(body, null);
    expect(without.status).toBe(400);
    expect(without.headers.get('cache-control')).toBe('no-store');
    expect((await releases({ ...body, stageId: 'other' })).status).toBe(404);
    mocks.grants = [];
    expect((await releases(body)).status).toBe(401);
    expect(mocks.showSolution).not.toHaveBeenCalled();
  });

  it('a denied learner is refused before any backend call', async () => {
    mocks.access.mockResolvedValue({ kind: 'denied', reason: 'subscription_inactive' });
    expect((await releases(body)).status).toBe(403);
    expect(mocks.showSolution).not.toHaveBeenCalled();
  });

  it('passes the backend refusal through; a backend outage is a retryable 503', async () => {
    mocks.showSolution.mockRejectedValueOnce(
      new KafuoIntegrationError('x', 409, 'teaching_activity_requires_attempt'),
    );
    const refused = await releases(body);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({
      error: { code: 'teaching_activity_requires_attempt', retryable: false },
    });
    mocks.showSolution.mockRejectedValueOnce(new KafuoUnreachableError('down', { status: 502 }));
    const down = await releases(body);
    expect(down.status).toBe(503);
    expect(down.headers.get('cache-control')).toBe('no-store');
  });
});

it('binds lesson points to the signed learner and never caches them', async () => {
  const { POST } = await import('@/app/api/teaching-packages/learner-lesson-rewards/route');
  mocks.lessonRewards.mockResolvedValue({ total: 55, completion: 20 });
  const body = { stageId: STAGE, sceneId: 'scene-1', studentRef: 'other' };
  const read = (extra: object) =>
    POST(request('learner-lesson-rewards', { ...body, ...extra }, 'activity_v1'));
  expect((await read({ learnerKey: 'different' })).status).toBe(409);
  expect(mocks.lessonRewards).not.toHaveBeenCalled();
  const response = await read({});
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toEqual({ total: 55, completion: 20 });
  expect(mocks.lessonRewards).toHaveBeenCalledWith({
    tenantId: '7',
    learningItemId: '9',
    versionId: VERSION,
    studentRef: 'ref-1',
    sceneId: 'scene-1',
  });
});

describe('learner-activity-outcomes (C3)', () => {
  it('forwards the outcome and response with the student scope; never logs the body', async () => {
    mocks.recordActivityOutcome.mockResolvedValue({ activityId: 'a1', status: 'correct' });
    const response = await outcomes({
      stageId: STAGE,
      sceneId: 'scene-1',
      activityId: 'a1',
      outcome: 'answered',
      response: SECRET_RESPONSE,
      submissionKey: 'sub-1',
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(mocks.recordActivityOutcome).toHaveBeenCalledWith({
      tenantId: '7',
      learningItemId: '9',
      versionId: VERSION,
      studentRef: 'ref-1',
      sceneId: 'scene-1',
      activityId: 'a1',
      outcome: 'answered',
      response: SECRET_RESPONSE,
      submissionKey: 'sub-1',
    });
    // An internal failure logs no body.
    mocks.recordActivityOutcome.mockRejectedValueOnce(new Error('boom'));
    const failed = await outcomes({
      stageId: STAGE,
      sceneId: 'scene-1',
      activityId: 'a1',
      outcome: 'answered',
      response: SECRET_RESPONSE,
    });
    expect(failed.status).toBe(500);
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(SECRET_RESPONSE);
  });

  it('timed_out and skipped send no response; a bad outcome or the wrong capability is refused', async () => {
    mocks.recordActivityOutcome.mockResolvedValue({ activityId: 'a1' });
    await outcomes({
      stageId: STAGE,
      sceneId: 'scene-1',
      activityId: 'a1',
      outcome: 'timed_out',
      response: 'x',
    });
    expect(mocks.recordActivityOutcome.mock.calls[0]![0]).not.toHaveProperty('response');
    expect(
      (await outcomes({ stageId: STAGE, sceneId: 's', activityId: 'a1', outcome: 'won' })).status,
    ).toBe(400);
    expect(
      (
        await outcomes(
          { stageId: STAGE, sceneId: 's', activityId: 'a1', outcome: 'skipped' },
          'attempt_release_v1',
        )
      ).status,
    ).toBe(400);
  });
});

describe('learner-quiz-grades (C5, D-9)', () => {
  it('forwards the answers with the student scope; no-store', async () => {
    mocks.gradeLearnerStageQuiz.mockResolvedValue({ earned: 1, possible: 1, recorded: true });
    const response = await quizGrades({
      stageId: STAGE,
      sceneId: 'scene-q',
      answers: { q1: ['A'] },
      submissionKey: 'sub-q',
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(mocks.gradeLearnerStageQuiz).toHaveBeenCalledWith({
      tenantId: '7',
      learningItemId: '9',
      versionId: VERSION,
      studentRef: 'ref-1',
      sceneId: 'scene-q',
      answers: { q1: ['A'] },
      submissionKey: 'sub-q',
    });
    expect((await quizGrades({ stageId: STAGE, sceneId: 'scene-q', answers: [] })).status).toBe(
      400,
    );
    expect(
      (await quizGrades({ stageId: STAGE, sceneId: 'scene-q', answers: {} }, null)).status,
    ).toBe(400);
  });
});

// GTP remediation I-1: the backend's uncertain 409 is relayed with its code and recordState,
// never collapsed into a generic refusal. Challenge fix 2 (lead decision, the backend's
// meaning): uncertain is retryable with the same key (a slow worker may still finish); 409 in
// progress is transient (retryable with the same key).
describe('I-1: the uncertain refusal reaches the browser', () => {
  const uncertain = () =>
    new KafuoIntegrationError('x', 409, 'teaching_stage_quiz_outcome_uncertain', 'uncertain');
  const relayed = {
    error: {
      code: 'teaching_stage_quiz_outcome_uncertain',
      recordState: 'uncertain',
      retryable: true,
    },
  };

  it('a 409 in progress is relayed as retryable on both routes', async () => {
    const inProgress = () => new KafuoIntegrationError('x', 409, 'teaching_stage_quiz_in_progress');
    const transient = { error: { code: 'teaching_stage_quiz_in_progress', retryable: true } };
    mocks.recordActivityOutcome.mockRejectedValueOnce(inProgress());
    const outcome = await outcomes({
      stageId: STAGE,
      sceneId: 'scene-1',
      activityId: 'a1',
      outcome: 'skipped',
    });
    expect(outcome.status).toBe(409);
    expect(await outcome.json()).toEqual(transient);
    mocks.gradeLearnerStageQuiz.mockRejectedValueOnce(inProgress());
    const quiz = await quizGrades({ stageId: STAGE, sceneId: 'scene-q', answers: { q1: ['A'] } });
    expect(quiz.status).toBe(409);
    expect(await quiz.json()).toEqual(transient);
  });

  it('learner-activity-outcomes and learner-quiz-grades relay code, recordState and retryable', async () => {
    mocks.recordActivityOutcome.mockRejectedValueOnce(uncertain());
    const outcome = await outcomes({
      stageId: STAGE,
      sceneId: 'scene-1',
      activityId: 'a1',
      outcome: 'answered',
      response: '5',
      submissionKey: 'act:a1:1:k',
    });
    expect(outcome.status).toBe(409);
    expect(outcome.headers.get('cache-control')).toBe('no-store');
    expect(await outcome.json()).toEqual(relayed);

    mocks.gradeLearnerStageQuiz.mockRejectedValueOnce(uncertain());
    const quiz = await quizGrades({
      stageId: STAGE,
      sceneId: 'scene-q',
      answers: { q1: ['A'] },
      submissionKey: 'sub-q',
    });
    expect(quiz.status).toBe(409);
    expect(await quiz.json()).toEqual(relayed);
  });

  it('an idempotency conflict stays a definitive refusal', async () => {
    mocks.recordActivityOutcome.mockRejectedValueOnce(
      new KafuoIntegrationError('x', 409, 'teaching_stage_quiz_idempotency_conflict'),
    );
    const refused = await outcomes({
      stageId: STAGE,
      sceneId: 'scene-1',
      activityId: 'a1',
      outcome: 'skipped',
    });
    expect(await refused.json()).toEqual({
      error: { code: 'teaching_stage_quiz_idempotency_conflict', retryable: false },
    });
  });

  // GTP fix-plan V1.1 K1: the staff-preview refusal is relayed as a 403 refusal, not retryable
  // (never a 503 fault).
  it('K1: 403 teaching_stage_staff_preview_only is relayed as a non-retryable 403', async () => {
    const staffOnly = () =>
      new KafuoIntegrationError('x', 403, 'teaching_stage_staff_preview_only');
    const expected = { error: { code: 'teaching_stage_staff_preview_only', retryable: false } };
    mocks.recordActivityOutcome.mockRejectedValueOnce(staffOnly());
    const outcome = await outcomes({
      stageId: STAGE,
      sceneId: 'scene-1',
      activityId: 'a1',
      outcome: 'answered',
      response: '5',
      submissionKey: 'act:a1:1:k1',
    });
    expect(outcome.status).toBe(403);
    expect(await outcome.json()).toEqual(expected);
    mocks.gradeLearnerStageQuiz.mockRejectedValueOnce(staffOnly());
    const quiz = await quizGrades({
      stageId: STAGE,
      sceneId: 'scene-q',
      answers: { q1: ['A'] },
      submissionKey: 'sub-k1',
    });
    expect(quiz.status).toBe(403);
    expect(await quiz.json()).toEqual(expected);
  });
});

// GTP fix-plan V1.1 B2 (M03): a refusal-only binding. Every post carries the learnerKey of
// the per-Stage grant its panel was mounted with; the server compares it with the cookie
// grant's own key for that Stage and, on a mismatch or a missing value, answers 409
// `learner_changed` before any backend call. The field never chooses whose record is
// written (the backend call still carries only the cookie grant's scope).
describe('B2: learnerKey binding (409 learner_changed, nothing recorded)', () => {
  const quizBody = { stageId: STAGE, sceneId: 'scene-q', answers: { q1: ['A'] } };
  const outcomeBody = { stageId: STAGE, sceneId: 's', activityId: 'a1', outcome: 'skipped' };
  const releaseBody = {
    stageId: STAGE,
    sceneId: 'scene-check',
    activityId: 'one_slide_check:scene-check',
    idempotencyKey: 'k-1',
  };
  const changed = { error: { code: 'learner_changed', retryable: false } };

  it('a missing learnerKey is refused on all three routes; the backend is never called', async () => {
    for (const response of [
      await quizGrades({ ...quizBody, learnerKey: undefined }),
      await outcomes({ ...outcomeBody, learnerKey: undefined }),
      await releases({ ...releaseBody, learnerKey: undefined }),
    ]) {
      expect(response.status).toBe(409);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.json()).toEqual(changed);
    }
    expect(mocks.gradeLearnerStageQuiz).not.toHaveBeenCalled();
    expect(mocks.recordActivityOutcome).not.toHaveBeenCalled();
    expect(mocks.showSolution).not.toHaveBeenCalled();
  });

  it('another learner’s key (a stale panel after a new sign-in) is refused', async () => {
    for (const response of [
      await quizGrades({ ...quizBody, learnerKey: 'tp:previous-learner' }),
      await outcomes({ ...outcomeBody, learnerKey: 'tp:previous-learner' }),
      await releases({ ...releaseBody, learnerKey: 'tp:previous-learner' }),
    ]) {
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual(changed);
    }
    expect(mocks.gradeLearnerStageQuiz).not.toHaveBeenCalled();
    expect(mocks.recordActivityOutcome).not.toHaveBeenCalled();
    expect(mocks.showSolution).not.toHaveBeenCalled();
    expect(mocks.access).not.toHaveBeenCalled();
  });

  it('the bound key only admits: the backend call carries the cookie scope, never the key', async () => {
    mocks.gradeLearnerStageQuiz.mockResolvedValue({ recorded: true });
    const response = await quizGrades({ ...quizBody, learnerKey: GRANT.learnerKey });
    expect(response.status).toBe(200);
    expect(mocks.gradeLearnerStageQuiz).toHaveBeenCalledWith({
      tenantId: '7',
      learningItemId: '9',
      versionId: VERSION,
      studentRef: 'ref-1',
      sceneId: 'scene-q',
      answers: { q1: ['A'] },
    });
  });

  it('an existing (non-g5.v16) version keeps its 404, whatever key is sent', async () => {
    mocks.readVersion.mockResolvedValue(versionRow('g5.v15'));
    expect((await quizGrades({ ...quizBody, learnerKey: undefined })).status).toBe(404);
  });
});

// GTP fix-plan V1.1 B4 (K2): a retake's `supersedesSubmissionKey` is forwarded (only with its
// own `submissionKey`: otherwise 400 before any backend call); the lineage refusals pass
// through with `currentSubmissionKey` when the backend names one, never retryable.
describe('B4: retake lineage (supersedesSubmissionKey, lineage refusals)', () => {
  it('forwards supersedesSubmissionKey on both routes', async () => {
    mocks.recordActivityOutcome.mockResolvedValueOnce({ activityId: 'a1', recorded: true });
    const outcome = await outcomes({
      stageId: STAGE,
      sceneId: 'scene-1',
      activityId: 'a1',
      outcome: 'answered',
      response: '5',
      submissionKey: 'act:a1:2:k',
      supersedesSubmissionKey: 'act:a1:1:k',
    });
    expect(outcome.status).toBe(200);
    expect(mocks.recordActivityOutcome).toHaveBeenLastCalledWith(
      expect.objectContaining({
        submissionKey: 'act:a1:2:k',
        supersedesSubmissionKey: 'act:a1:1:k',
      }),
    );
    mocks.gradeLearnerStageQuiz.mockResolvedValueOnce({ results: [] });
    const quiz = await quizGrades({
      stageId: STAGE,
      sceneId: 'scene-q',
      answers: { q1: ['A'] },
      submissionKey: 'sub-q:2',
      supersedesSubmissionKey: 'sub-q',
    });
    expect(quiz.status).toBe(200);
    expect(mocks.gradeLearnerStageQuiz).toHaveBeenLastCalledWith(
      expect.objectContaining({ submissionKey: 'sub-q:2', supersedesSubmissionKey: 'sub-q' }),
    );
  });

  it('supersedesSubmissionKey without submissionKey is a 400; nothing is called', async () => {
    mocks.recordActivityOutcome.mockClear();
    mocks.gradeLearnerStageQuiz.mockClear();
    const outcome = await outcomes({
      stageId: STAGE,
      sceneId: 'scene-1',
      activityId: 'a1',
      outcome: 'skipped',
      supersedesSubmissionKey: 'act:a1:1:k',
    });
    expect(outcome.status).toBe(400);
    const quiz = await quizGrades({
      stageId: STAGE,
      sceneId: 'scene-q',
      answers: {},
      supersedesSubmissionKey: 'sub-q',
    });
    expect(quiz.status).toBe(400);
    expect(mocks.recordActivityOutcome).not.toHaveBeenCalled();
    expect(mocks.gradeLearnerStageQuiz).not.toHaveBeenCalled();
  });

  it('relays the lineage refusals with currentSubmissionKey, never retryable', async () => {
    mocks.recordActivityOutcome.mockRejectedValueOnce(
      new KafuoIntegrationError(
        'x',
        409,
        'teaching_stage_attempt_already_superseded',
        null,
        'act:a1:3:new',
      ),
    );
    const already = await outcomes({
      stageId: STAGE,
      sceneId: 'scene-1',
      activityId: 'a1',
      outcome: 'skipped',
      submissionKey: 'act:a1:2:k',
      supersedesSubmissionKey: 'act:a1:1:k',
    });
    expect(already.status).toBe(409);
    expect(await already.json()).toEqual({
      error: {
        code: 'teaching_stage_attempt_already_superseded',
        currentSubmissionKey: 'act:a1:3:new',
        retryable: false,
      },
    });
    for (const code of ['teaching_stage_answered_elsewhere', 'teaching_stage_attempt_superseded']) {
      mocks.gradeLearnerStageQuiz.mockRejectedValueOnce(new KafuoIntegrationError('x', 409, code));
      const quiz = await quizGrades({
        stageId: STAGE,
        sceneId: 'scene-q',
        answers: { q1: ['A'] },
        submissionKey: 'sub-q',
      });
      expect(quiz.status).toBe(409);
      expect(await quiz.json()).toEqual({ error: { code, retryable: false } });
    }
  });
});

// GTP fix-plan V1.1 B3 (K3): the read by submission key. The browser asks the TE route, which
// calls the backend's `learner-submission-reads` with the cookie grant's scope (never a scope
// from the body); the same admission, capability, learnerKey and access checks as every
// learner-stage route; the backend's refusals (404 `teaching_stage_submission_unknown`) pass
// through; `no-store`.
describe('B3: learner-submission-reads (K3)', () => {
  const READ = {
    recordState: 'recorded',
    superseded: false,
    currentSubmissionKey: null,
    grade: null,
    outcome: { activityId: 'a1', status: 'correct', recorded: true },
  };

  it('reads under the cookie grant scope, with the key and the activity', async () => {
    mocks.readLearnerSubmission.mockResolvedValueOnce(READ);
    const response = await submissionReads({
      stageId: STAGE,
      sceneId: 'scene-1',
      submissionKey: 'act:a1:1:k',
      activityId: 'a1',
      tenantId: 'other-tenant',
      studentRef: 'other-student',
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual(READ);
    expect(mocks.readLearnerSubmission).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: SCOPE.tenantId,
        studentRef: SCOPE.studentRef,
        sceneId: 'scene-1',
        submissionKey: 'act:a1:1:k',
        activityId: 'a1',
      }),
    );
  });

  it('a quiz read has no activityId; a missing key is a 400 with no backend call', async () => {
    mocks.readLearnerSubmission.mockResolvedValueOnce({ ...READ, outcome: null });
    await submissionReads({ stageId: STAGE, sceneId: 'scene-q', submissionKey: 'sub-q' });
    const quizRead = mocks.readLearnerSubmission.mock.calls.at(-1)![0];
    expect(quizRead).toMatchObject({
      tenantId: SCOPE.tenantId,
      sceneId: 'scene-q',
      submissionKey: 'sub-q',
    });
    expect(quizRead).not.toHaveProperty('activityId');
    mocks.readLearnerSubmission.mockClear();
    const missing = await submissionReads({ stageId: STAGE, sceneId: 'scene-q' });
    expect(missing.status).toBe(400);
    expect(mocks.readLearnerSubmission).not.toHaveBeenCalled();
  });

  it('404 submission_unknown passes through; another learner’s key is refused before any call', async () => {
    mocks.readLearnerSubmission.mockRejectedValueOnce(
      new KafuoIntegrationError('x', 404, 'teaching_stage_submission_unknown'),
    );
    const unknown = await submissionReads({
      stageId: STAGE,
      sceneId: 'scene-q',
      submissionKey: 'sub-q',
    });
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({
      error: { code: 'teaching_stage_submission_unknown', retryable: false },
    });
    mocks.readLearnerSubmission.mockClear();
    const stale = await submissionReads({
      stageId: STAGE,
      sceneId: 'scene-q',
      submissionKey: 'sub-q',
      learnerKey: 'tp:someone-else',
    });
    expect(stale.status).toBe(409);
    expect(mocks.readLearnerSubmission).not.toHaveBeenCalled();
  });
});
