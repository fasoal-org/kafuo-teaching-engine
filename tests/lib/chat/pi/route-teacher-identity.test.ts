/**
 * GTP remediation GT-12: the Pi teacher identity follows the Stage's authoritative Teaching
 * Model, resolved on the SERVER (a verified grant for the Stage → its pinned version row),
 * never from a client-supplied version. A g5.v16 Stage gets the Kafuo teacher on a normal
 * and an interrupted turn; an older Stage, a request with no grant and a failed read get
 * today's prompts, whatever the client sends.
 */
import type { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  answerFreeReplyGuard,
  heldAnswerReplyGuard,
  HELD_ANSWER_REPLY_AR,
} from '@/lib/server/tutor/held-answer-guard';

const mocks = vi.hoisted(() => ({
  grants: [] as unknown[],
  readVersion: vi.fn(),
  runPiDirectorLoop: vi.fn(),
  resolvePiProtection: vi.fn(),
  callLLM: vi.fn(),
}));

vi.mock('@/lib/ai/llm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ai/llm')>()),
  callLLM: mocks.callLLM,
}));
vi.mock('@/lib/config/feature-flags', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/config/feature-flags')>()),
  isPiChatEnabled: () => true,
  isTeachingPackageApiConfigured: () => true,
}));
vi.mock('@/lib/server/resolve-model', () => ({
  resolveModel: vi.fn(async () => ({
    model: {},
    apiKey: 'k',
    providerId: 'openai',
    modelInfo: {},
    thinkingConfig: undefined,
  })),
}));
vi.mock('@/lib/chat/pi/director-loop', () => ({ runPiDirectorLoop: mocks.runPiDirectorLoop }));
vi.mock('@/lib/server/tutor/pi-held-answer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/tutor/pi-held-answer')>()),
  resolvePiProtection: mocks.resolvePiProtection,
}));
vi.mock('@/lib/server/teaching-package/editor-grant', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/teaching-package/editor-grant')>()),
  readEditorGrants: () => mocks.grants,
}));
vi.mock('@/lib/persistence/teaching-package', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/persistence/teaching-package')>()),
  readVersion: mocks.readVersion,
}));
vi.mock('@/lib/server/tutor/runtime-deps', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/tutor/runtime-deps')>()),
  resolveTutorRuntimeDeps: async () => ({ pool: {} }),
}));
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const GRANT = {
  purpose: 'learner',
  tenantId: '7',
  versionId: 'tpv-1',
  stageId: 'stage-1',
  capability: 'read',
  student: { studentRef: 'ref-1' },
};

function body(extra: Record<string, unknown> = {}, storeExtra: Record<string, unknown> = {}) {
  return {
    messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'اشرح لي' }] }],
    storeState: {
      stage: { id: 'stage-1', name: 'درس' },
      scenes: [],
      currentSceneId: null,
      mode: 'autonomous',
      whiteboardOpen: false,
      ...storeExtra,
    },
    config: { agentIds: ['default-1'] },
    apiKey: 'k',
    ...extra,
  };
}

async function served(payload: Record<string, unknown>): Promise<string | undefined> {
  mocks.runPiDirectorLoop.mockReset().mockResolvedValue(undefined);
  const { POST } = await import('@/app/api/chat/pi/route');
  const response = await POST(
    new Request('http://localhost/api/chat/pi', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }) as unknown as NextRequest,
  );
  expect(response.status).toBe(200);
  await response.text();
  const opts = mocks.runPiDirectorLoop.mock.calls[0]![0] as {
    body: { storeState: { teachingModelVersion?: string } };
  };
  return opts.body.storeState.teachingModelVersion;
}

const version = (teachingModelVersion: string) => ({
  id: 'tpv-1',
  tenantId: '7',
  // A learner grant is only issued for a learner-servable version (round-3 fix 1: only such a
  // read is cached).
  status: 'approved',
  currentStageId: 'stage-1',
  teachingModel: { key: 'g5', version: teachingModelVersion },
});

beforeEach(async () => {
  mocks.grants = [GRANT];
  mocks.readVersion.mockReset();
  mocks.resolvePiProtection.mockReset().mockResolvedValue({ guard: null });
  mocks.callLLM.mockReset();
  // Challenge fix 3: the Teaching Model is cached per version; each case starts cold.
  const { clearPiStageModelCacheForTests } = await import('@/lib/server/tutor/pi-teaching-model');
  clearPiStageModelCacheForTests();
});

it('G2-01 checks the buffered native Pi reply before emitting any text', async () => {
  mocks.readVersion.mockResolvedValue(version('g5.v16'));
  const observedWhiteboard = { sentence: 'نجمع العددين.', language: 'ar' };
  mocks.resolvePiProtection
    .mockResolvedValueOnce({
      observedWhiteboard,
      guard: {
        language: 'ar',
        check: heldAnswerReplyGuard(
          [{ answer: { type: 'number', value: 7 }, bookText: 'احسب 3 + 4' }],
          [observedWhiteboard.sentence],
        ),
      },
    })
    .mockResolvedValueOnce({
      observedWhiteboard,
      guard: { language: 'ar', check: answerFreeReplyGuard },
    })
    .mockResolvedValueOnce({ observedWhiteboard, guard: null });
  const text = 'الناتج هو 7.';
  mocks.callLLM.mockResolvedValue({ text });
  const { POST } = await import('@/app/api/chat/pi/route');
  const ask = async () => {
    const response = await POST(
      new Request('http://localhost/api/chat/pi', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body()),
      }) as unknown as NextRequest,
    );
    expect(response.status).toBe(200);
    return response.text();
  };

  const held = await ask();
  expect(held).toContain(HELD_ANSWER_REPLY_AR);
  expect(held).not.toContain(text);
  expect(mocks.callLLM).toHaveBeenCalledTimes(1);

  expect(await ask()).toContain(HELD_ANSWER_REPLY_AR);
  expect(mocks.callLLM).toHaveBeenCalledTimes(1);

  expect(await ask()).toContain(text);
  expect(mocks.callLLM).toHaveBeenCalledTimes(2);
});

describe('GT-12: Pi teacher identity from the server-resolved Stage Teaching Model', () => {
  it('a g5.v16 Stage: the Kafuo teacher on a normal turn, with no client version', async () => {
    mocks.readVersion.mockResolvedValue(version('g5.v16'));
    expect(await served(body())).toBe('g5.v16');
    expect(mocks.readVersion).toHaveBeenCalledWith(expect.anything(), 'tpv-1', { tenantId: '7' });
  });

  it('a g5.v16 Stage: the same on an interrupted turn (a new live session, director state)', async () => {
    mocks.readVersion.mockResolvedValue(version('g5.v16'));
    const interrupted = body({
      piSessionBoundary: {
        isFirstRequestInLiveSession: true,
        previousEndSource: 'manual_stop',
        sameSceneAsPrevious: true,
      },
      directorState: { turnCount: 2, agentResponses: [], whiteboardLedger: [] },
    });
    expect(await served(interrupted)).toBe('g5.v16');
  });

  it('a client-supplied version never overrides the server', async () => {
    mocks.readVersion.mockResolvedValue(version('g5.v12'));
    expect(await served(body({}, { teachingModelVersion: 'g5.v16' }))).toBe('g5.v12');
    // Another version row under the same id (a pinned one is cached per version: start cold).
    const { clearPiStageModelCacheForTests } = await import('@/lib/server/tutor/pi-teaching-model');
    clearPiStageModelCacheForTests();
    mocks.readVersion.mockResolvedValue(version('g5.v16'));
    expect(await served(body({}, { teachingModelVersion: 'g5.v1' }))).toBe('g5.v16');
  });

  // GTP remediation challenge fix 3: a pinned version is immutable; the route reads it once
  // per version per process, and a later read fault keeps its identity (no fixed reply).
  it('a pinned-version Stage: one version read across turns; a later fault keeps today’s prompts', async () => {
    mocks.readVersion.mockResolvedValue(version('g5.v12'));
    expect(await served(body())).toBe('g5.v12');
    expect(await served(body())).toBe('g5.v12');
    expect(mocks.readVersion).toHaveBeenCalledTimes(1);
    mocks.readVersion.mockRejectedValue(new Error('db down'));
    expect(await served(body())).toBe('g5.v12');
    expect(mocks.readVersion).toHaveBeenCalledTimes(1);
  });

  it('no grant for the Stage, or a failed read: today’s prompts (no version), whatever is sent', async () => {
    mocks.grants = [];
    expect(await served(body({}, { teachingModelVersion: 'g5.v16' }))).toBeUndefined();
    expect(mocks.readVersion).not.toHaveBeenCalled();
    mocks.grants = [{ ...GRANT, stageId: 'stage-other' }];
    expect(await served(body({}, { teachingModelVersion: 'g5.v16' }))).toBeUndefined();
    mocks.grants = [GRANT];
    mocks.readVersion.mockRejectedValue(new Error('db down'));
    expect(await served(body({}, { teachingModelVersion: 'g5.v16' }))).toBeUndefined();
    mocks.readVersion.mockResolvedValue(null);
    expect(await served(body({}, { teachingModelVersion: 'g5.v16' }))).toBeUndefined();
  });
});
