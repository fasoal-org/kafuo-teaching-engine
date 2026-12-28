import type { SceneOutline } from './outline-types.js';

// Match the existing player kinds. A learner-controlled attempt has no automatic time.
export function thinkingSeconds(kind: unknown): number {
  switch (kind) {
    case 'prediction':
    case 'relationship':
      return 5;
    case 'simpleCalculation':
      return 10;
    case 'deeperReasoning':
      return 15;
    default:
      return 0;
  }
}

/** Count before the engine inserts invitation outlines. No text or teacher notes in logs. */
export function plannedLessonTime(outlines: SceneOutline[]) {
  let sceneSeconds = 0;
  let invitationSeconds = 0;
  let exampleSeconds = 0;
  let pauseSeconds = 0;
  for (const { pacing } of outlines) {
    if (!pacing) continue;
    sceneSeconds += pacing.targetDurationSeconds;
    invitationSeconds += pacing.attempt?.targetDurationSeconds ?? 0;
    for (const example of pacing.examples) exampleSeconds += example.targetDurationSeconds;
    for (const cue of [pacing, ...pacing.examples]) {
      for (const turn of cue.thinkingPauses ?? []) pauseSeconds += thinkingSeconds(turn.kind);
    }
  }
  const totalSeconds = sceneSeconds + invitationSeconds;
  return {
    totalSeconds,
    targetSeconds: 1500,
    excessSeconds: Math.max(0, totalSeconds - 1500),
    invitationSeconds,
    includedExampleSeconds: exampleSeconds,
    includedPauseSeconds: pauseSeconds,
  };
}
