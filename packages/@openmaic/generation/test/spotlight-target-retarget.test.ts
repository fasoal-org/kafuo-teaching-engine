/**
 * GTP DG4 B.11 item 3 (lead R-310 Q8): on g5.v16 a spotlight that names a subpart
 * `target` of an element that does not exist is dropped (log code only) instead of being
 * moved to the slide's first element. Every pinned version keeps today's retarget.
 */
import { describe, expect, it } from 'vitest';

import type { AICallFn, SceneOutline } from '../src/index.js';
import { generateSceneActions } from '../src/index.js';

const outline = {
  id: 'o1',
  type: 'slide',
  contentRole: 'explanation',
  title: 'الميل',
  description: 'شرح',
  keyPoints: ['الميل'],
  order: 2,
} as unknown as SceneOutline;
const content = {
  elements: [
    { id: 'e1', type: 'text', content: '<p>الميل</p>', left: 0, top: 0, width: 10, height: 10 },
  ],
} as never;
const answer = JSON.stringify([
  { type: 'text', content: 'نشوف الميل.' },
  {
    type: 'action',
    name: 'spotlight',
    params: { elementId: 'missing', target: { kind: 'text', match: 'الميل' } },
  },
  { type: 'text', content: 'وهذا معناه.' },
]);
const call: AICallFn = async () => answer;
const flow = (version: string) => ({
  teachingModelKey: 'g5',
  teachingModelVersion: version,
  stageKey: 'outcome_visual_explanations',
  flowIndex: 1,
  instructions: 'Teach O1.',
});

describe('spotlight with a target on a missing element (B.11 item 3)', () => {
  it('g5.v16 drops it', async () => {
    const actions = await generateSceneActions(outline, content, call, {
      flowContext: flow('g5.v16'),
    });
    expect(actions.some((action) => action.type === 'spotlight')).toBe(false);
    expect(actions.filter((action) => action.type === 'speech')).toHaveLength(2);
  });

  it('a pinned version keeps today’s retarget to the first element', async () => {
    const actions = await generateSceneActions(outline, content, call, {
      flowContext: flow('g5.v15'),
    });
    const spotlight = actions.find((action) => action.type === 'spotlight');
    expect(spotlight).toMatchObject({ elementId: 'e1' });
  });
});
