import type { WhiteboardWordTiming } from '@openmaic/dsl';

export function validatedWords(
  input: unknown,
  limitMs: number,
  length: number,
  fromMs = 0,
): WhiteboardWordTiming[] | undefined {
  if (!Array.isArray(input) || !input.length) return;
  let offset = 0;
  const result: WhiteboardWordTiming[] = [];
  for (const item of input) {
    if (!item) return;
    const { start, end, startMs, endMs, source } = item;
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < offset ||
      end <= start ||
      end > length ||
      !Number.isFinite(startMs) ||
      !Number.isFinite(endMs) ||
      startMs < fromMs ||
      endMs <= startMs ||
      endMs > limitMs ||
      (source !== 'provider' && source !== 'alignment')
    )
      return;
    result.push({ start, end, startMs, endMs, source });
    offset = end;
    fromMs = endMs;
  }
  return result;
}
