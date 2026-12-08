/**
 * `actionMediaMs` (`lib/choreography/media-time.ts`): a reference is an entry of a board
 * step, like a drawing and a transform, so a run of landing operations that holds one
 * still lands while its speech plays. Before, a reference ended the run, and each drawing
 * that stood before it was counted as waiting a drawing's own time (800 ms), which
 * shortened what a seek restores of a capped effect that is alive across the step.
 */
import { describe, expect, it } from 'vitest';

import { actionMediaMs } from '@/lib/choreography';
import type { Action } from '@/lib/types/action';

const act = (id: string, type: string, extra: Record<string, unknown> = {}): Action =>
  ({ id, type, ...extra }) as unknown as Action;
const draw = (id: string): Action =>
  act(id, 'wb_draw_text', { elementId: id, content: id, x: 60, y: 40 });

describe('the media time of a board step that holds a reference', () => {
  it('every entry of the step holds nothing: the step lands while its speech plays', () => {
    // A step as the expandable board stores it: two drawings, a reference to the first,
    // a transform, then the sentence.
    const actions = [
      draw('a'),
      draw('b'),
      act('r', 'wb_refer', { elementIds: ['a'] }),
      act('t', 'wb_transform', { elementId: 'b', kind: 'geometric', dx: 0, dy: 10 }),
      act('s', 'speech', { text: 'word word word' }),
    ];
    const held = actions.map((action, index) => actionMediaMs(action, 1, { actions, index }));
    // The sentence holds its estimate (2,000 ms); nothing before it holds anything.
    expect(held).toEqual([0, 0, 0, 0, 2000]);
    // The same at another speed: a landing entry is not a wall-clock wait.
    expect(
      actions.slice(0, 4).map((action, index) => actionMediaMs(action, 2, { actions, index })),
    ).toEqual([0, 0, 0, 0]);
    // A drawing no speech follows still waits its own time, as before: 800 ms of wall
    // time, which is 800 × speed of media time.
    const alone = [draw('a'), act('c', 'wb_close')];
    expect(actionMediaMs(alone[0]!, 1, { actions: alone, index: 0 })).toBe(800);
    expect(actionMediaMs(alone[0]!, 1.5, { actions: alone, index: 0 })).toBe(1200);
  });
});
