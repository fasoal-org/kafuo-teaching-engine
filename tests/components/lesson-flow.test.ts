import { expect, it } from 'vitest';
import type { Scene } from '@/lib/types/stage';
import { lessonTiming, lessonTime } from '@/components/whiteboard/lesson-flow';
const clip = (ms: number) =>
  ({
    type: 'whiteboard-episode',
    actions: [{ type: 'speech', audioProvenance: { measuredDurationMs: ms } }],
  }) as Scene;
it('counts measured audio across topics without inventing a quiz duration', () => {
  const scenes = [clip(28896), { type: 'quiz' } as Scene, clip(44952)];
  expect(lessonTiming(scenes, 2)).toEqual({ before: 28896, total: 73848 });
  expect(lessonTime(73848)).toBe('01:13');
});
it('falls back to the authorized clip when timing is incomplete', () => {
  expect(lessonTiming([clip(0), clip(1000)], 1)).toBeUndefined();
});
