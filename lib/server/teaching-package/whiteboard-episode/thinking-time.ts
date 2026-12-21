// The writer names the learning moment. Only the player needs the duration.
export const thinkingTimeMs = {
  recall: 5000,
  prediction: 5000,
  relationship: 5000,
  simpleCalculation: 10000,
  deeperReasoning: 15000,
} as const;

export function thinkingDuration(kind: unknown) {
  return typeof kind === 'string' && Object.hasOwn(thinkingTimeMs, kind)
    ? thinkingTimeMs[kind as keyof typeof thinkingTimeMs]
    : undefined;
}
