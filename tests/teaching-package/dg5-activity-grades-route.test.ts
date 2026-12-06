/**
 * GTP DG5 (C1, backend → TE): `POST /api/teaching-packages/{versionId}/activity-grades`
 * through the route. The two additive service-only fields: `evaluation` is always present;
 * `gradingContext` only for a `graded` response kept `pending_review` (T3). The answer key
 * never leaves the process; the body is `no-store`.
 */
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  readVersion: vi.fn(),
  loadDocument: vi.fn(),
  /** GT-05 challenge 2 (g): the guide answers the hold's context read loads. */
  guideAnswers: undefined as undefined | Record<string, unknown[]>,
  /** Round-3 fix 2: the retained run the same context read carries (for the slide plan). */
  guideSource: undefined as undefined | { snapshot: unknown; units: unknown[] },
}));

vi.mock('@/lib/config/feature-flags', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/config/feature-flags')>()),
  isTeachingPackageApiConfigured: () => true,
}));
vi.mock('@/lib/persistence/server-provider', () => ({
  getServerPersistenceProvider: async () => ({ pool: {} }),
}));
vi.mock('@/lib/persistence/teaching-package', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/persistence/teaching-package')>()),
  readVersion: mocks.readVersion,
}));
vi.mock('@/lib/server/agent-runtime/owner-scoped-documents', () => ({
  getOwnerScopedDocumentStore: async () => ({ loadDocument: mocks.loadDocument }),
}));
vi.mock('@/lib/server/teaching-package/learner-attempt-hold', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/teaching-package/learner-attempt-hold')>()),
  readStageReleaseContext: async () => ({
    detector: {},
    ...(mocks.guideAnswers ? { guideAnswers: mocks.guideAnswers } : {}),
    ...(mocks.guideSource ? { guideSource: mocks.guideSource } : {}),
  }),
}));
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const SERVICE_KEY = 'test-service-key-0123456789';
const TENANT = 'tenant-1';
const MODEL_ANSWER = 'لأن التبخر يحتاج طاقة حرارية';

const scene = {
  id: 'scene-1',
  type: 'slide',
  title: 'التبخر',
  sourceContentUnitIds: ['u-1'],
  content: { type: 'slide', canvas: { elements: [{ id: 'el-1', type: 'text' }] } },
  actions: [
    { id: 's', type: 'speech', text: 'سؤال' },
    {
      id: 'act-open',
      type: 'activity',
      pattern: 'reasoning_challenge',
      prompt: 'لماذا يجف الماء في الشمس أسرع؟',
      inputType: 'free_text',
      evaluation: 'graded',
      help: { explanation: MODEL_ANSWER },
    },
    {
      id: 'act-ack',
      type: 'activity',
      pattern: 'prediction',
      prompt: 'ماذا تتوقع؟',
      inputType: 'free_text',
      evaluation: 'ack',
    },
    {
      id: 'act-key',
      type: 'activity',
      pattern: 'understanding_check',
      prompt: 'كم ناتج ٢ + ٣؟',
      inputType: 'numeric',
      evaluation: 'deterministic',
      key: { kind: 'numeric', value: '5' },
      // GTP fix-plan V1.1 C2 (fixture, labelled): the gate's stored calculation binding.
      authority: { source: 'calculation' },
    },
    {
      id: 'act-guide',
      type: 'activity',
      pattern: 'understanding_check',
      prompt: 'ما طول الضلع؟',
      inputType: 'numeric',
      evaluation: 'deterministic',
      key: { kind: 'numeric', value: '12', unit: 'سم' },
      help: { explanation: 'الطول 12 سم' },
    },
  ],
};

async function grade(activityId: string, response: string | null) {
  const { POST } = await import('@/app/api/teaching-packages/[id]/activity-grades/route');
  return POST(
    new NextRequest('http://localhost/api/teaching-packages/tpv-1/activity-grades', {
      method: 'POST',
      headers: { authorization: `Bearer ${SERVICE_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        tenantContext: { tenantId: TENANT },
        sceneId: 'scene-1',
        activityId,
        response,
      }),
    }),
    { params: Promise.resolve({ id: 'tpv-1' }) },
  );
}

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', SERVICE_KEY);
  mocks.readVersion.mockResolvedValue({
    id: 'tpv-1',
    status: 'approved',
    currentStageId: 'stage-1',
  });
  mocks.loadDocument.mockResolvedValue({ scenes: [scene] });
  mocks.guideAnswers = undefined;
  mocks.guideSource = undefined;
});

// GTP fix-plan V1.1 C2 (supersedes round-3 fix 2, labelled): the grader reads the activity's
// STORED binding against the retained run's guide items; it rebuilds no plan and never reads
// the unit-wide answers.
describe('activity-grades route — C2: the stored binding is the grade-time evidence', () => {
  it('a g5.v16 package grades through its stored binding; unbound or without the guide it is not_gradable', async () => {
    mocks.readVersion.mockResolvedValue({
      id: 'tpv-1',
      status: 'approved',
      currentStageId: 'stage-1',
      teachingModel: { key: 'g5', version: 'g5.v16' },
    });
    const tryScene = {
      id: 'scene-try',
      outlineId: 'o-try',
      type: 'slide',
      title: 'جرّب',
      sourceContentUnitIds: ['6234'],
      content: { type: 'slide', canvas: { elements: [{ id: 'el-1', type: 'text' }] } },
      actions: [
        { id: 's', type: 'speech', text: 'جرّب' },
        {
          id: 'act-try',
          type: 'activity',
          pattern: 'understanding_check',
          // Restates the item's own question (the check-quiz statement rule).
          prompt: 'الأعداد 3، 6، 9 … ما الحد التالي؟',
          inputType: 'numeric',
          evaluation: 'deterministic',
          key: { kind: 'numeric', value: '12' },
          authority: { source: 'guide_item', unitId: '6234', number: 1, letter: 'A' },
        },
      ],
    };
    mocks.loadDocument.mockResolvedValue({
      stage: { id: 'stage-1', language: 'ar' },
      outline: {
        outlines: [
          {
            id: 'o-try',
            type: 'slide',
            order: 1,
            title: 'جرّب',
            description: 'd',
            keyPoints: ['a'],
            slideType: 'content',
            contentRole: 'check_understanding',
            sourceContentUnitIds: ['6234'],
          },
        ],
      },
      scenes: [tryScene],
    });
    // Unit-wide, a second item of the unit shares the answer (ambiguous: not_gradable)...
    mocks.guideAnswers = {
      '6234': [
        { type: 'number', value: 12 },
        { type: 'number', value: 12 },
      ],
    };
    const post = async (response: string) => {
      const { POST } = await import('@/app/api/teaching-packages/[id]/activity-grades/route');
      return (
        await POST(
          new NextRequest('http://localhost/api/teaching-packages/tpv-1/activity-grades', {
            method: 'POST',
            headers: {
              authorization: `Bearer ${SERVICE_KEY}`,
              'content-type': 'application/json',
            },
            body: JSON.stringify({
              tenantContext: { tenantId: TENANT },
              sceneId: 'scene-try',
              activityId: 'act-try',
              response,
            }),
          }),
          { params: Promise.resolve({ id: 'tpv-1' }) },
        )
      ).json();
    };
    expect(await post('12')).toMatchObject({ status: 'not_gradable' });
    // ...the slide's own plan (rebuilt from the stored outline and the retained run) holds one.
    mocks.guideSource = {
      snapshot: {
        bookStructure: {
          templateVersionId: '3',
          rules: [],
          units: [
            {
              contentUnitId: '6234',
              kind: 'UNDERSTANDING_CHECK',
              element: 'try_it',
              required: true,
              partIndex: 1,
            },
          ],
        },
        teacherGuide: {
          guideId: 'tg-1',
          items: [
            {
              contentUnitId: '6234',
              label: '1A',
              status: 'approved',
              answer: { type: 'number', value: 12 },
            },
          ],
        },
      },
      units: [{ unitId: '6234', normalizedText: '1A) الأعداد 3، 6، 9 … ما الحد التالي؟' }],
    };
    expect(await post('12')).toMatchObject({ status: 'correct', evaluation: 'deterministic' });
    expect(await post('13')).toMatchObject({ status: 'incorrect' });
    // The same key with no stored binding (a package written before C2): fail closed.
    const actTry = tryScene.actions[1] as Record<string, unknown>;
    delete actTry.authority;
    expect(await post('12')).toMatchObject({ status: 'not_gradable' });
  });
});

describe('activity-grades route — C2: the unit-wide answers never authorize (R3-02)', () => {
  it('an unbound key matching a unit answer is not_gradable and reveals nothing', async () => {
    mocks.guideAnswers = { 'u-1': [{ type: 'number', value: 12, unit: 'سم' }] };
    for (const response of ['12 سم', '13 سم']) {
      const unproven = await (await grade('act-guide', response)).json();
      expect(unproven).toMatchObject({ status: 'not_gradable', evaluation: 'deterministic' });
      expect(unproven).not.toHaveProperty('explanation');
    }
  });
});

describe('activity-grades route — DG5 additive fields', () => {
  // GTP fix-plan V1.1 C1 (K7, changed expectation): an UNBOUND graded activity sends no
  // grading context: its generated help explanation is never the model answer (the bound
  // case, with the guide answer and guideAnswerKind, is gtp11-c1-guide-bound-grading).
  // Was: the context carried `help.explanation` (MODEL_ANSWER) as the model answer.
  // GTP fix-plan V1.1 C-review m5 (changed expectation): unbound, it is `not_gradable`.
  // Was: `status: 'pending_review'`.
  it('an unbound graded response: not_gradable with evaluation, no grading context, no-store', async () => {
    const response = await grade('act-open', 'حرارة');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = await response.json();
    expect(body).toMatchObject({
      sceneId: 'scene-1',
      activityId: 'act-open',
      status: 'not_gradable',
      evaluation: 'graded',
      evidenceClass: 'formative',
    });
    expect(body).not.toHaveProperty('gradingContext');
    expect(JSON.stringify(body)).not.toContain(MODEL_ANSWER);
  });

  it('an ack and a deterministic activity carry evaluation, never a grading context or key', async () => {
    const ack = await (await grade('act-ack', 'يتبخر')).json();
    expect(ack).toMatchObject({ status: 'acknowledged', evaluation: 'ack' });
    expect(ack).not.toHaveProperty('gradingContext');
    const keyed = await (await grade('act-key', '5')).json();
    expect(keyed).toMatchObject({ status: 'correct', evaluation: 'deterministic' });
    expect(keyed).not.toHaveProperty('gradingContext');
    expect(JSON.stringify(keyed)).not.toContain('"key"');
  });

  it('a blank graded response is unanswered with evaluation and no context', async () => {
    const blank = await (await grade('act-open', null)).json();
    expect(blank).toMatchObject({ status: 'unanswered', evaluation: 'graded' });
    expect(blank).not.toHaveProperty('gradingContext');
  });
});

// GTP fix-plan V1.1 C-review m7: the additive `learner` field (the release read's scope).
describe('activity-grades route — C-review m7 learner scope', () => {
  async function gradeWith(learner: unknown) {
    const { POST } = await import('@/app/api/teaching-packages/[id]/activity-grades/route');
    return POST(
      new NextRequest('http://localhost/api/teaching-packages/tpv-1/activity-grades', {
        method: 'POST',
        headers: { authorization: `Bearer ${SERVICE_KEY}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          tenantContext: { tenantId: TENANT },
          sceneId: 'scene-1',
          activityId: 'act-key',
          response: '5',
          learner,
        }),
      }),
      { params: Promise.resolve({ id: 'tpv-1' }) },
    );
  }

  it('a well-formed learner grades as before (no held scene: no release read)', async () => {
    const response = await gradeWith({ learningItemId: 'li-1', studentRef: 'st-1' });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: 'correct' });
  });

  it('a malformed learner is INVALID_REQUEST', async () => {
    for (const learner of [null, 'li-1', { learningItemId: 'li-1' }, { studentRef: ' ' }]) {
      const response = await gradeWith(learner);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: 'INVALID_REQUEST' } });
    }
  });
});
