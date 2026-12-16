import { vi } from 'vitest';
import { streamReply } from './stream-reply';

const callLLM = vi.hoisted(() => vi.fn());

vi.mock('@/lib/ai/llm', async (original) => ({
  ...(await original<typeof import('@/lib/ai/llm')>()),
  callLLM,
  streamLLM: vi.fn((params, stage, thinking) =>
    streamReply(callLLM(params, stage, undefined, thinking)),
  ),
}));

vi.mock('@/lib/ai/providers', async (original) => ({
  ...(await original<typeof import('@/lib/ai/providers')>()),
  isProviderKeyRequired: () => false,
}));

vi.mock('@/lib/server/resolve-model', async () => {
  const { getModelInfo, parseModelString } = await import('@/lib/ai/providers');
  return {
    resolveModel: async ({ modelString }: { modelString: string }) => {
      const { providerId, modelId } = parseModelString(modelString);
      return {
        model: { provider: providerId, modelId, modelString },
        modelInfo: getModelInfo(providerId, modelId) ?? {},
        modelString,
        providerId,
        modelId,
        apiKey: 'fixture-only',
      };
    },
  };
});

/** Stop only at the SDK boundary so the normal route and attempt accounting still run. */
export function setFakeRoutedModelReply(reply: (stage: string, user: string) => unknown) {
  callLLM.mockReset();
  callLLM.mockImplementation(async (params: { messages: { content: string }[] }, stage: string) => {
    const usage = { inputTokens: 10, outputTokens: 10 };
    return {
      text: JSON.stringify(await reply(stage, params.messages[1]!.content)),
      finishReason: 'stop',
      usage,
      totalUsage: usage,
    };
  });
}
