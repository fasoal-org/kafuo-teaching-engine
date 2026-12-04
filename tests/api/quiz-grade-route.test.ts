/**
 * DG1-WP1 F01/F08: the browser short-answer grading route never fabricates a score
 * (an unusable model reply is a 502, never half credit) and never serves a learner
 * grant. The model and its resolution are stubbed; no provider is called.
 */
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  callLLM: vi.fn(),
  readEditorGrants: vi.fn(),
}));

vi.mock('@/lib/ai/llm', () => ({ callLLM: mocks.callLLM }));
vi.mock('@/lib/server/resolve-model', () => ({
  resolveModelFromRequest: vi.fn(async () => ({ model: {}, thinkingConfig: undefined })),
}));
vi.mock('@/lib/server/teaching-package/editor-grant', () => ({
  readEditorGrants: mocks.readEditorGrants,
}));

import { POST } from '@/app/api/quiz-grade/route';

function request(): NextRequest {
  return new NextRequest('http://localhost/api/quiz-grade', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: 'Explain slope', userAnswer: 'rise over run', points: 4 }),
  });
}

describe('POST /api/quiz-grade', () => {
  beforeEach(() => {
    mocks.callLLM.mockReset();
    mocks.readEditorGrants.mockReset();
    mocks.readEditorGrants.mockReturnValue([]);
  });

  it('returns 502 and no score when the model reply has no JSON', async () => {
    mocks.callLLM.mockResolvedValue({ text: 'I think this deserves some credit.' });
    const res = await POST(request());
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body).not.toHaveProperty('score');
  });

  it('returns 502 when the score is missing or not numeric', async () => {
    mocks.callLLM.mockResolvedValue({ text: '{"score": "many", "comment": "ok"}' });
    expect((await POST(request())).status).toBe(502);
    mocks.callLLM.mockResolvedValue({ text: '{"comment": "ok"}' });
    expect((await POST(request())).status).toBe(502);
  });

  it('returns the clamped score for a valid reply (preview grading unchanged)', async () => {
    mocks.callLLM.mockResolvedValue({ text: '{"score": 9, "comment": "Clear"}' });
    const res = await POST(request());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ score: 4, comment: 'Clear' });
  });

  it('refuses a request that carries a learner grant, before any model call', async () => {
    mocks.readEditorGrants.mockReturnValue([{ purpose: 'learner', stageId: 's1' }]);
    const res = await POST(request());
    expect(res.status).toBe(403);
    expect(mocks.callLLM).not.toHaveBeenCalled();
  });

  it('serves an editor or preview grant', async () => {
    mocks.readEditorGrants.mockReturnValue([{ purpose: 'preview', stageId: 's1' }]);
    mocks.callLLM.mockResolvedValue({ text: '{"score": 2, "comment": "Partly"}' });
    expect((await POST(request())).status).toBe(200);
  });
});
