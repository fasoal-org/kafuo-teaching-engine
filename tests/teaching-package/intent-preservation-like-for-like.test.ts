import { describe, expect, it } from 'vitest';

import { droppedIntentIds } from '@/lib/server/teaching-package/intent-preservation';
import type { SceneOutline } from '@/lib/types/generation';

/**
 * GTP final closure (fix pass), gt07 native-fallback regression.
 *
 * P4 made a `[resolve Qn]` tag need a DECLARATIVE payoff after a re-write, but read the
 * narration BEFORE it as a whole (questions included). A fallback that kept the scene's
 * teaching intent word for word — a narration that only asks the question — was therefore
 * marked `INTENT_DROPPED`: it "said" the payoff before (in a question) and "lost" it after
 * (the same question). The rule now compares like with like: the declarative payoff is due
 * when the narration before gave one, or when the caller compares against the plan itself.
 */
const PLAN: SceneOutline[] = [
  {
    id: 'p1',
    type: 'slide',
    order: 1,
    title: 'Opening',
    description: 'Open. [open Q1: why does the ball slow down?]',
    keyPoints: ['friction'],
  },
  {
    id: 'p2',
    type: 'slide',
    order: 2,
    title: 'Resolution',
    description: 'Resolve. [resolve Q1]',
    keyPoints: ['friction opposes motion'],
  },
] as unknown as SceneOutline[];

const ASKS = 'Why does the ball slow down?';
const RESOLVES = 'The ball slows down because friction opposes its motion.';

describe('droppedIntentIds: a [resolve Qn] payoff is compared like with like', () => {
  it('a re-write that says exactly what the narration said keeps the intent', () => {
    expect(droppedIntentIds(PLAN, 'p2', ASKS, ASKS)).toEqual([]);
    expect(droppedIntentIds(PLAN, 'p2', RESOLVES, RESOLVES)).toEqual([]);
  });

  it('a narration that resolved the question and now only re-asks it dropped the payoff', () => {
    expect(droppedIntentIds(PLAN, 'p2', RESOLVES, ASKS)).toEqual(['Q1']);
  });

  it('a narration that only asked and now resolves the question keeps (gains) the intent', () => {
    expect(droppedIntentIds(PLAN, 'p2', ASKS, RESOLVES)).toEqual([]);
  });

  it('against the plan itself (planIsBefore) the payoff is always due', () => {
    expect(droppedIntentIds(PLAN, 'p2', ASKS, ASKS, { planIsBefore: true })).toEqual(['Q1']);
    expect(droppedIntentIds(PLAN, 'p2', ASKS, RESOLVES, { planIsBefore: true })).toEqual([]);
  });

  it('a re-write that no longer voices the question at all is still a drop', () => {
    expect(droppedIntentIds(PLAN, 'p2', ASKS, 'Let us look at the next picture.')).toEqual(['Q1']);
  });
});
