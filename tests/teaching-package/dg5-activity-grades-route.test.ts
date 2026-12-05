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
});

describe('activity-grades route — GT-05 challenge 2 (g): key authority at grade time', () => {
  it('a guide-backed key grades with the guide answers the route loads; without them it is not_gradable', async () => {
    mocks.guideAnswers = { 'u-1': [{ type: 'number', value: 12, unit: 'سم' }] };
    expect(await (await grade('act-guide', '12 سم')).json()).toMatchObject({
      status: 'correct',
      evaluation: 'deterministic',
    });
    expect(await (await grade('act-guide', '13 سم')).json()).toMatchObject({
      status: 'incorrect',
    });
    mocks.guideAnswers = undefined;
    const unproven = await (await grade('act-guide', '12 سم')).json();
    expect(unproven).toMatchObject({ status: 'not_gradable', evaluation: 'deterministic' });
    expect(unproven).not.toHaveProperty('explanation');
  });
});

describe('activity-grades route — DG5 additive fields', () => {
  it('a graded response: pending_review with evaluation and the grading context, no-store', async () => {
    const response = await grade('act-open', 'حرارة');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = await response.json();
    expect(body).toMatchObject({
      sceneId: 'scene-1',
      activityId: 'act-open',
      status: 'pending_review',
      evaluation: 'graded',
      evidenceClass: 'formative',
      gradingContext: {
        kind: 'activity_open',
        questionText: 'لماذا يجف الماء في الشمس أسرع؟',
        modelAnswer: MODEL_ANSWER,
      },
    });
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
