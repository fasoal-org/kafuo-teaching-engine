import {
  boardContract,
  type BoardAICall,
} from '../teaching-package/whiteboard-episode/writer-output';

import { buildVisionUserContent } from '@openmaic/generation';
import { directWriter, WriterLimit } from '../teaching-model/whiteboard-dispatch';
import { callLLM } from '@/lib/ai/llm';
import { NoObjectGeneratedError } from 'ai';
import { getStageModel, type LlmStage } from '@/lib/server/model-routes';
import { resolveModel } from '@/lib/server/resolve-model';

const CONTENT_TYPES = new Set(['slide', 'quiz', 'interactive', 'pbl']);

export function sceneContentStage(type?: string): LlmStage {
  return type && CONTENT_TYPES.has(type) ? (`scene-content:${type}` as LlmStage) : 'scene-content';
}

/** Bind the generation package's neutral callback seam to server stage routing. */
export function createGenerationAiCallFactory(options?: {
  abortSignal?: AbortSignal;
  classroomTarget?: Awaited<ReturnType<typeof resolveModel>>;
}): (stage: LlmStage) => BoardAICall {
  const calls = new Map<LlmStage, BoardAICall>();
  return (stage) => {
    const cached = calls.get(stage);
    if (cached) return cached;
    let target: ReturnType<typeof resolveModel> | undefined;
    const call: BoardAICall = async (systemPrompt, userPrompt, images, format) => {
      const board = stage === 'scene-actions' && format;
      const inherited =
        board && options?.classroomTarget && !getStageModel(stage)
          ? options.classroomTarget
          : undefined;
      const resolved =
        inherited ??
        (await (target ??= resolveModel({ stage })).catch((error) => {
          if (board) throw new WriterLimit('WB_WRITER_UNAVAILABLE');
          throw error;
        }));
      const candidate = board ? boardContract(board) : undefined;
      const contract = candidate?.supports(resolved.providerId, resolved.modelId)
        ? candidate
        : undefined;
      const boardImages = board && images?.length ? images : undefined;
      if (boardImages && resolved.modelInfo?.capabilities?.vision !== true)
        throw new WriterLimit('WB_WRITER_IMAGE');
      const send = (abortSignal?: AbortSignal) =>
        callLLM(
          {
            model: resolved.model,
            ...(contract ? { output: contract.output } : {}),
            system: systemPrompt,
            ...(boardImages
              ? {
                  messages: [
                    {
                      role: 'user' as const,
                      content: buildVisionUserContent(userPrompt, boardImages) as never,
                    },
                  ],
                }
              : { prompt: userPrompt }),
            maxOutputTokens: resolved.modelInfo?.outputWindow,
            maxRetries: 0,
            abortSignal,
          },
          stage,
          undefined,
          resolved.thinkingConfig,
        );
      if (!board) return (await send(options?.abortSignal)).text;
      const result = await directWriter(
        resolved.providerId,
        resolved.modelId,
        async (signal) => {
          try {
            return await send(signal);
          } catch (error) {
            if (!NoObjectGeneratedError.isInstance(error)) throw error;
            return { text: error.text ?? '', finishReason: error.finishReason };
          }
        },
        options?.abortSignal,
      );
      if (!contract) throw new WriterLimit('WB_WRITER_UNAVAILABLE');
      let value: unknown;
      try {
        value = JSON.parse(result.text);
      } catch {
        throw new WriterLimit('WHITEBOARD_WRITER_INVALID_JSON');
      }
      return JSON.stringify(contract.normalize(value));
    };
    calls.set(stage, call);
    return call;
  };
}
