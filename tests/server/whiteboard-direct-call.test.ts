import { NoObjectGeneratedError } from 'ai';
import { beforeEach, expect, it, vi } from 'vitest';
import { createGenerationAiCallFactory } from '@/lib/server/agent-runtime/generation-ai-call';
import { writerAllowance } from '@/lib/server/teaching-model/whiteboard-dispatch';
import { createRegenerationRoute } from '@/lib/server/teaching-package/routed-regeneration-call';

const mocks = vi.hoisted(() => ({ send: vi.fn(), route: vi.fn(), resolve: vi.fn() }));
vi.mock('@/lib/ai/llm', () => ({ callLLM: mocks.send }));
vi.mock('@/lib/server/model-routes', () => ({ getStageModel: mocks.route }));
vi.mock('@/lib/server/resolve-model', () => ({ resolveModel: mocks.resolve }));

const primary = {
  providerId: 'openai',
  modelId: 'gpt-6.1-terra',
  model: { modelId: 'gpt-6.1-terra' },
  thinkingConfig: { effort: 'medium' },
  modelInfo: { capabilities: { vision: true } },
};
function board() {
  return createGenerationAiCallFactory({ classroomTarget: primary as never })('scene-actions');
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.send.mockResolvedValue({ text: '{}', finishReason: 'stop' });
});
it.each([undefined, 'gpt-6-luna'])(
  'inherits the classroom GPT when the server default is %s',
  async (model) => {
    if (model) mocks.resolve.mockResolvedValue({ ...primary, modelId: model });
    else mocks.resolve.mockRejectedValue(new Error('no default'));
    await board()('s', 'u', undefined, 'episode');
    expect(mocks.resolve).not.toHaveBeenCalled();
    expect(mocks.send).toHaveBeenCalledWith(
      expect.objectContaining({ model: primary.model, maxRetries: 0 }),
      'scene-actions',
      undefined,
      primary.thinkingConfig,
    );
  },
);
it('does not silently substitute for an unavailable explicit stage', async () => {
  mocks.route.mockReturnValue('openai:gpt-6-luna');
  mocks.resolve.mockRejectedValue(new Error('private'));
  await expect(board()('s', 'u', undefined, 'episode')).rejects.toMatchObject({
    code: 'WB_WRITER_UNAVAILABLE',
  });
  expect(mocks.send).not.toHaveBeenCalled();
});
it('limits empty structured replies and keeps malformed content private', async () => {
  const invalid = (text: string) =>
    new NoObjectGeneratedError({
      text,
      usage: {} as never,
      response: {} as never,
      finishReason: 'stop',
    });
  mocks.send.mockRejectedValueOnce(invalid('')).mockRejectedValueOnce(invalid('private'));
  const call = board();
  await expect(
    writerAllowance(['a'])(0, 'episode', 's', 'u', () => call('s', 'u', undefined, 'episode')),
  ).rejects.toMatchObject({ message: 'WHITEBOARD_WRITER_INVALID_JSON' });
  expect(mocks.send).toHaveBeenCalledTimes(2);
});
it('distinguishes an interrupted direct answer from a malformed finished reply', async () => {
  mocks.send.mockResolvedValue({ text: '{}', finishReason: 'length' });
  const call = board();
  await expect(
    writerAllowance(['a'])(0, 'episode', 's', 'u', () => call('s', 'u', undefined, 'episode')),
  ).rejects.toMatchObject({ code: 'WB_WRITER_INTERRUPTED' });
  expect(mocks.send).toHaveBeenCalledTimes(4);
});
it('keeps blank direct replies eligible for the silence guard', async () => {
  mocks.send.mockResolvedValue({ text: '  ' });
  const call = board();
  await expect(
    writerAllowance(['a'])(0, 'episode', 's', 'u', () => call('s', 'u', undefined, 'episode')),
  ).rejects.toMatchObject({ code: 'WB_WRITER_EMPTY' });
  expect(mocks.send).toHaveBeenCalledTimes(4);
});
it('stops direct retries on regeneration cancellation', async () => {
  const controller = new AbortController();
  mocks.resolve.mockResolvedValue(primary);
  const route = await createRegenerationRoute({
    tenantId: 't',
    versionId: 'v',
    regenerationId: 'r',
    generationAttemptId: 'a',
    learningItem: { type: 'lesson', id: '1' },
    snapshotSubjectCode: 'MATH',
    stageSubjectCode: 'MATH',
    mode: 'off',
    signal: controller.signal,
  });
  mocks.send.mockImplementationOnce(async () => {
    controller.abort();
    throw { statusCode: 503 };
  });
  await expect(
    writerAllowance(['a'])(0, 'episode', 's', 'u', () =>
      route.aiCallFor('scene-actions', true)('s', 'u', undefined, 'episode'),
    ),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(mocks.send).toHaveBeenCalledOnce();
});

it('distinguishes an oversized direct writer request without retrying it', async () => {
  mocks.send.mockRejectedValueOnce(Object.assign(new Error('private'), { statusCode: 413 }));
  await expect(board()('s', 'u', undefined, 'episode')).rejects.toMatchObject({
    code: 'WB_WRITER_TOO_LARGE',
  });
  expect(mocks.send).toHaveBeenCalledOnce();
});
