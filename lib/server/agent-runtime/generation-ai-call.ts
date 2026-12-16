import {
  boardContract,
  type BoardAICall,
} from '../teaching-package/whiteboard-episode/writer-output';

import { singleBoardSignal } from '../teaching-model/whiteboard-timeouts';
import { callLLM } from '@/lib/ai/llm';
import type { LlmStage } from '@/lib/server/model-routes';
import { resolveModel } from '@/lib/server/resolve-model';

const CONTENT_TYPES = new Set(['slide', 'quiz', 'interactive', 'pbl']);

export function sceneContentStage(type?: string): LlmStage {
  return type && CONTENT_TYPES.has(type) ? (`scene-content:${type}` as LlmStage) : 'scene-content';
}

/** Bind the generation package's neutral callback seam to server stage routing. */
export function createGenerationAiCallFactory(options?: {
  abortSignal?: AbortSignal;
}): (stage: LlmStage) => BoardAICall {
  const calls = new Map<LlmStage, BoardAICall>();
  return (stage) => {
    const cached = calls.get(stage);
    if (cached) return cached;
    let resolved: Awaited<ReturnType<typeof resolveModel>> | undefined;
    const call: BoardAICall = async (systemPrompt, userPrompt, _images, format) => {
      resolved ??= await resolveModel({ stage });
      const board = stage === 'scene-actions' && format;
      const candidate = board ? boardContract(board) : undefined;
      const contract = candidate?.supports(resolved.providerId, resolved.modelId)
        ? candidate
        : undefined;
      const result = await callLLM(
        {
          model: resolved.model,
          ...(contract ? { output: contract.output } : {}),
          system: systemPrompt,
          prompt: userPrompt,
          maxOutputTokens: resolved.modelInfo?.outputWindow,
          maxRetries: 0,
          abortSignal: board ? singleBoardSignal(options?.abortSignal) : options?.abortSignal,
        },
        stage,
        undefined,
        resolved.thinkingConfig,
      );
      return contract ? JSON.stringify(contract.normalize(JSON.parse(result.text))) : result.text;
    };
    calls.set(stage, call);
    return call;
  };
}
