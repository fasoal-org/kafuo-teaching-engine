/**
 * GT-08 challenge 2, item 5 (b), the part with no panel change: a timed-out activity keeps
 * no explanation, by intent (d-27: expiry OFFERS the explanation, it never RELEASES it).
 * The adaptation offers it; the server grader, which receives no response for a time-out
 * (D3: the existence check posts a null response), never reveals the explanation, whatever
 * the reveal setting.
 *
 * Items 5 (a) (help opened after a wrong answer counts toward the recap) and 5 (b) (an
 * `invalid` attempt does not raise the attempt number) live in the panel's own state
 * (`components/scene-renderers/activity-panel.tsx`), which another writer owns: reported to
 * the lead with the exact edit, not changed here.
 */
import { describe, expect, it } from 'vitest';

import { adaptAfterActivity } from '@/lib/interaction/adaptation';
import { gradeActivityInScenes } from '@/lib/server/teaching-package/learner-activity';

const EXPLANATION = 'الناتج 5 لأن 15 ÷ 3 = 5';

const scenes = [
  {
    id: 'scene-1',
    type: 'slide',
    title: 'القسمة',
    content: { type: 'slide', canvas: { elements: [{ id: 'el', type: 'text' }] } },
    actions: [
      { id: 's', type: 'speech', text: 'نقسم' },
      {
        id: 'act-1',
        type: 'activity',
        pattern: 'understanding_check',
        prompt: 'كم ناتج 15 ÷ 3؟',
        inputType: 'numeric',
        evaluation: 'deterministic',
        key: { kind: 'numeric', value: '5' },
        // GTP fix-plan V1.1 C2 (fixture, labelled): the gate's stored calculation binding;
        // without it the grader fails closed.
        authority: { source: 'calculation' },
        timer: { durationMs: 30_000 },
        help: { hint: 'اقسم', explanation: EXPLANATION },
      },
    ],
  },
] as never;

describe('GT-08 challenge 2: a timed-out answer keeps no explanation (d-27, intended)', () => {
  it('expiry offers the explanation and is never read as a wrong answer', () => {
    expect(adaptAfterActivity({ outcome: 'timed_out' })).toEqual({
      offer: 'offer_explanation',
      continueAt: 'next_action',
      reason: 'timed_out',
    });
    // Help opened before the time ran out changes nothing: still an offer, never a recap.
    expect(adaptAfterActivity({ outcome: 'timed_out', helpRungsOpened: 2 }).offer).toBe(
      'offer_explanation',
    );
  });

  it('the grader never releases the explanation for a time-out (no response), even with reveal on', () => {
    const timedOut = gradeActivityInScenes(scenes, 'scene-1', 'act-1', null, true);
    expect(timedOut.result.status).toBe('unanswered');
    expect(timedOut).not.toHaveProperty('explanation');
    // An answered attempt with reveal on does release it (the contrast that makes it intent).
    const answered = gradeActivityInScenes(scenes, 'scene-1', 'act-1', '5', true);
    expect(answered.result.status).toBe('correct');
    expect(answered.explanation).toBe(EXPLANATION);
  });
});
