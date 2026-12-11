import type { TeachingCallParams } from './execute';
import type { ResolvedTarget } from './resolve-policy';

interface RequestPrices {
  readonly contextTokens: number;
  readonly shortInput: number;
  readonly shortOutput: number;
  readonly longInput: number;
  readonly longOutput: number;
}

// Hundredths of a USD micro per token. The input limit prices the entire
// input at the most expensive cache-write rate. Output includes reasoning.
// OpenAI Standard pricing and long-context adjustments:
// https://developers.openai.com/api/docs/pricing
// https://developers.openai.com/api/docs/guides/prompt-caching
// Claude Messages pricing and context limits:
// https://platform.claude.com/docs/en/about-claude/pricing
// https://platform.claude.com/docs/en/build-with-claude/context-windows
const PRICES: Readonly<Record<string, RequestPrices>> = {
  'openai:gpt-6-luna': {
    contextTokens: 1_050_000,
    shortInput: 25,
    shortOutput: 50,
    longInput: 50,
    longOutput: 75,
  },
  'openai:gpt-6.1-terra': {
    contextTokens: 1_050_000,
    shortInput: 250,
    shortOutput: 500,
    longInput: 500,
    longOutput: 750,
  },
  'openai:gpt-6-sol': {
    contextTokens: 1_050_000,
    shortInput: 500,
    shortOutput: 1_000,
    longInput: 1_000,
    longOutput: 1_500,
  },
  'anthropic:claude-opus-5-5': {
    contextTokens: 1_000_000,
    shortInput: 800,
    shortOutput: 2_000,
    longInput: 800,
    longOutput: 2_000,
  },
  'anthropic:claude-sonnet-5-5': {
    contextTokens: 1_000_000,
    shortInput: 400,
    shortOutput: 1_000,
    longInput: 400,
    longOutput: 1_000,
  },
};

// Count serialized text at one token per UTF-8 byte, including JSON
// escapes, and allow extra framing per message and content block. This is
// deliberately larger than the conversational tokenizer's framing.
const MESSAGE_FRAMING = 64;
const REQUEST_FRAMING = 256;
const LONG_CONTEXT_INPUT = 272_000;

function textBytes(text: string): number {
  return Buffer.byteLength(JSON.stringify(text), 'utf8');
}

function isInlineImage(image: unknown): boolean {
  return (
    (image instanceof Uint8Array && image.byteLength > 0) ||
    (image instanceof ArrayBuffer && image.byteLength > 0) ||
    (typeof image === 'string' &&
      /^data:image\/(?:png|jpeg|webp|gif);base64,[a-z\d+/=]+$/i.test(image))
  );
}

function isKnownCacheHint(options: object | undefined): boolean {
  if (!options) return true;
  const keys = Object.keys(options);
  if (!keys.length) return true;
  return (
    keys.length === 1 &&
    keys[0] === 'anthropic' &&
    JSON.stringify(options) === '{"anthropic":{"cacheControl":{"type":"ephemeral"}}}'
  );
}

function measureInput(params: TeachingCallParams): { textTokens: number; images: boolean } | null {
  let textTokens = REQUEST_FRAMING;
  let images = false;
  if (params.system !== undefined) textTokens += MESSAGE_FRAMING + textBytes(params.system);
  if (!params.messages) {
    return {
      textTokens: textTokens + MESSAGE_FRAMING + textBytes(params.prompt ?? ''),
      images,
    };
  }
  for (const message of params.messages) {
    if (
      (message.role !== 'system' && message.role !== 'user' && message.role !== 'assistant') ||
      !isKnownCacheHint(message.providerOptions)
    )
      return null;
    textTokens += MESSAGE_FRAMING;
    if (typeof message.content === 'string') {
      textTokens += textBytes(message.content);
      continue;
    }
    for (const part of message.content) {
      if (part.type === 'text') {
        if (!isKnownCacheHint(part.providerOptions)) return null;
        textTokens += MESSAGE_FRAMING + textBytes(part.text);
      } else if (part.type === 'image' && isInlineImage(part.image)) {
        if (!isKnownCacheHint(part.providerOptions)) return null;
        images = true;
      } else {
        return null;
      }
    }
  }
  return { textTokens, images };
}

/**
 * Minimum safe reservation for this request on an audited evaluation route.
 * Claude can inject billable instructions for thinking/structured output,
 * and vision processing depends on the model and detail tier. Use the hard
 * provider context ceiling when input tokenization is opaque. Unknown routes,
 * remote media, documents, and tool transcripts are refused.
 */
export function evaluationModelRequestMicros(
  target: ResolvedTarget,
  params: TeachingCallParams,
): number | null {
  const key = `${target.providerId}:${target.modelId}`;
  if (key !== target.modelString || !Object.hasOwn(PRICES, key)) return null;
  const prices = PRICES[key]!;
  const outputWindow = target.modelInfo.outputWindow;
  if (typeof outputWindow !== 'number' || !Number.isSafeInteger(outputWindow)) return null;
  const outputTokens = params.maxOutputTokens ?? outputWindow;
  if (
    !Number.isSafeInteger(outputTokens) ||
    outputTokens <= 0 ||
    outputTokens > Math.min(outputWindow, 128_000)
  )
    return null;

  const input = measureInput(params);
  if (!input || input.textTokens > prices.contextTokens) return null;
  const inputTokens =
    input.images || target.providerId === 'anthropic' ? prices.contextTokens : input.textTokens;
  const longContext = inputTokens > LONG_CONTEXT_INPUT;
  const inputPrice = longContext ? prices.longInput : prices.shortInput;
  const outputPrice = longContext ? prices.longOutput : prices.shortOutput;
  return Math.ceil((inputTokens * inputPrice + outputTokens * outputPrice) / 100);
}
