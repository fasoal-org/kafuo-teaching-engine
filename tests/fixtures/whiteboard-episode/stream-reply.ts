/** Split the same local Writer fixture across deltas. Never dispatch a second request. */
export function streamReply(
  reply: Promise<{ text: string; finishReason: string; totalUsage?: unknown }>,
) {
  let usage: unknown;
  return {
    fullStream: (async function* () {
      const result = await reply;
      usage = result.totalUsage;
      const split = Math.floor(result.text.length / 2);
      yield { type: 'text-delta', text: result.text.slice(0, split) };
      yield { type: 'text-delta', text: result.text.slice(split) };
      yield { type: 'finish', finishReason: result.finishReason };
    })(),
    get totalUsage() {
      return Promise.resolve(usage);
    },
  };
}
