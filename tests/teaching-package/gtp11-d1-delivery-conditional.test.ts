/**
 * GTP fix-plan V1.1 D1-delivery (6 Dec 2026): an authored recheck (`conditional`) reaches only
 * a client that declares `activity_conditional_v1` (it skips the recheck in the normal flow).
 * For any other client the learner delivery REMOVES the recheck action entirely, so that
 * client keeps today's single-activity behaviour. A scene without a recheck (every pinned
 * g5.v1–g5.v15 package, every existing one) is delivered as the SAME object.
 *
 * The TE web player declares it (and `mark_until_v1`, deferred from E1: the TE engine ends
 * an `until` mark at its named action) on its document reads and learner-stage requests.
 */
import { describe, expect, it } from 'vitest';

import { ACTIVITY_CONDITIONAL_CAPABILITY } from '@/lib/delivery/interactive-compatibility';
import {
  parseClientCapabilities,
  projectActionsFor,
  projectDeliveryFor,
} from '@/lib/delivery/visual-action-compatibility';
import {
  TE_WEB_DOCUMENT_CAPABILITIES,
  TE_WEB_LEARNER_CAPABILITIES,
} from '@/lib/playback/attempt-hold';

const speech = (id: string) => ({ id, type: 'speech', text: id });
const activity = {
  id: 'a1',
  type: 'activity',
  pattern: 'understanding_check',
  prompt: 'كم يساوي 6 × 7؟',
  inputType: 'numeric',
  evaluation: 'deterministic',
};
const recheck = {
  ...activity,
  id: 'a1-r',
  prompt: 'كم يساوي 8 × 7؟',
  conditional: { after: 'a1', when: 'incorrect' },
};
const actions = [speech('s1'), activity, recheck, speech('s2')];
const LEGACY = parseClientCapabilities('activity_v1,pause_v1,typed_answer_v1');

describe('D1-delivery: a recheck only for a client that declares activity_conditional_v1', () => {
  it('the capability name', () => {
    expect(ACTIVITY_CONDITIONAL_CAPABILITY).toBe('activity_conditional_v1');
  });

  it('a client without it: the recheck is removed, the activity and speech stay', () => {
    expect(projectActionsFor(actions, LEGACY).map((a) => a.id)).toEqual(['s1', 'a1', 's2']);
  });

  it('a client with it: the SAME actions (the recheck delivered)', () => {
    const capable = parseClientCapabilities(
      `activity_v1,pause_v1,typed_answer_v1,${ACTIVITY_CONDITIONAL_CAPABILITY}`,
    );
    expect(projectActionsFor(actions, capable)).toBe(actions);
  });

  it('a scene with no recheck is the SAME object for a legacy client', () => {
    const plain = { scenes: [{ id: 'sc', actions: [speech('s1'), activity, speech('s2')] }] };
    expect(projectDeliveryFor(plain, LEGACY)).toBe(plain);
  });

  it('a whole document for a legacy client loses only the recheck', () => {
    const doc = { id: 'stage', scenes: [{ id: 'sc', actions }] };
    const out = projectDeliveryFor(doc, LEGACY) as { scenes: Array<{ actions: { id: string }[] }> };
    expect(out.scenes[0]!.actions.map((a) => a.id)).toEqual(['s1', 'a1', 's2']);
  });

  it('the TE web player declares activity_conditional_v1 and mark_until_v1', () => {
    for (const declared of [TE_WEB_DOCUMENT_CAPABILITIES, TE_WEB_LEARNER_CAPABILITIES]) {
      const set = parseClientCapabilities(declared);
      expect(set.has('activity_conditional_v1')).toBe(true);
      expect(set.has('mark_until_v1')).toBe(true);
    }
    expect(projectActionsFor(actions, parseClientCapabilities(TE_WEB_DOCUMENT_CAPABILITIES))).toBe(
      actions,
    );
  });
});
