/**
 * GTP fix-plan V1.1 D1 (6 Dec 2026): an authored option rationale reaches the learner only
 * AFTER the attempt, on the grade reply — never in the delivery. The TE grader returns the
 * CHOSEN option's rationale for an authoritative `deterministic` `choice` graded
 * `incorrect`, with `reveal` (like the explanation) and never for a held (unreleased) scene.
 * It travels: TE grader → backend reply (the backend forwards it: contract item) → TE server
 * client → browser parse. Unknown shapes are dropped.
 */
import { describe, expect, it, vi } from 'vitest';

import type { ActivityAction } from '@openmaic/dsl';

import { optionRationaleOf } from '@/lib/interaction/adaptation';
import { recordActivityOutcome } from '@/lib/playback/attempt-hold';
import type { BindableGuideItem } from '@/lib/server/teaching-package/activity-key-authority';
import { gradeActivityInScenes } from '@/lib/server/teaching-package/learner-activity';
import { KafuoIntegrationClient } from '@/lib/server/tutor/kafuo-integration-client';

const RATIONALE = 'الجمع المتكرر صحيح لكنه لا يسهّل الضرب.';
const ITEM = '1A) أي طريقة نستخدم لتسهيل الضرب؟';
const GUIDE_ITEMS: BindableGuideItem[] = [
  {
    contentUnitId: 'u-1',
    number: 1,
    letter: 'A',
    display: '1A',
    answer: { type: 'text', value: 'خاصية التوزيع' },
    questionText: ITEM,
  },
];
const CHOICE: ActivityAction = {
  id: 'act-m1',
  type: 'activity',
  pattern: 'decision_making',
  prompt: 'في السؤال 1A: أي طريقة نستخدم لتسهيل الضرب؟',
  inputType: 'choice',
  evaluation: 'deterministic',
  options: [
    { label: 'خاصية التوزيع', value: 'A' },
    { label: 'الجمع المتكرر', value: 'B', rationale: RATIONALE },
    { label: 'التقريب ثم التعديل', value: 'C' },
  ],
  key: { kind: 'choice', values: ['A'] },
  authority: { source: 'guide_item', unitId: 'u-1', number: 1, letter: 'A' },
} as ActivityAction;

describe('D1: the chosen option rationale', () => {
  it('only for a deterministic choice graded incorrect, and only the chosen option', () => {
    expect(optionRationaleOf(CHOICE, 'B', 'incorrect')).toBe(RATIONALE);
    expect(optionRationaleOf(CHOICE, 'C', 'incorrect')).toBeNull();
    expect(optionRationaleOf(CHOICE, 'B', 'correct')).toBeNull();
    expect(optionRationaleOf(CHOICE, 'B', 'not_gradable')).toBeNull();
    expect(optionRationaleOf({ ...CHOICE, evaluation: 'ack' }, 'B', 'incorrect')).toBeNull();
    expect(optionRationaleOf({ ...CHOICE, inputType: 'free_text' }, 'B', 'incorrect')).toBeNull();
  });

  it('the TE grader returns it with reveal for a wrong verified choice', () => {
    const scenes = [{ id: 'scene-1', type: 'slide', actions: [CHOICE] }];
    const grade = (response: string, reveal: boolean, bound = true) =>
      gradeActivityInScenes(
        scenes as never,
        'scene-1',
        'act-m1',
        response,
        reveal,
        {},
        bound ? { guideItems: GUIDE_ITEMS } : {},
      );
    const wrong = grade('B', true);
    expect(wrong.result.status).toBe('incorrect');
    expect(wrong.rationale).toBe(RATIONALE);
    // no reveal (like the explanation): none
    expect(grade('B', false)).not.toHaveProperty('rationale');
    // right: none
    expect(grade('A', true)).not.toHaveProperty('rationale');
    // an unverified binding is not_gradable: none
    expect(grade('B', true, false)).not.toHaveProperty('rationale');
  });

  it('it travels: backend body → TE server client → browser; non-text dropped', async () => {
    const body = {
      sceneId: 'scene-1',
      activityId: 'act-m1',
      outcome: 'answered',
      status: 'incorrect',
      code: 'CHOICE_MISMATCH',
      recorded: true,
      rationale: RATIONALE,
    };
    const client = new KafuoIntegrationClient({
      baseUrl: 'https://k.test/x',
      secret: 's',
      fetchImpl: vi.fn(async () => Response.json(body)) as unknown as typeof fetch,
    });
    const server = await client.recordActivityOutcome({
      sceneId: 'scene-1',
      activityId: 'act-m1',
      outcome: 'answered',
      response: 'B',
    } as never);
    expect(server.rationale).toBe(RATIONALE);
    const forged = new KafuoIntegrationClient({
      baseUrl: 'https://k.test/x',
      secret: 's',
      fetchImpl: vi.fn(async () =>
        Response.json({ ...body, rationale: { text: 'x' } }),
      ) as unknown as typeof fetch,
    });
    const dropped = await forged.recordActivityOutcome({
      sceneId: 'scene-1',
      activityId: 'act-m1',
      outcome: 'answered',
    } as never);
    expect(dropped).not.toHaveProperty('rationale');

    const input = {
      stageId: 'stage-1',
      sceneId: 'scene-1',
      activityId: 'act-m1',
      outcome: 'answered' as const,
      response: 'B',
      submissionKey: 'act:act-m1:1:k',
    };
    const browser = await recordActivityOutcome(
      input,
      vi.fn(async () => Response.json(server)) as unknown as typeof fetch,
    );
    expect(browser).toMatchObject({ recorded: true, rationale: RATIONALE });
    const none = await recordActivityOutcome(
      input,
      vi.fn(async () =>
        Response.json({ status: 'incorrect', recorded: true, rationale: 7 }),
      ) as unknown as typeof fetch,
    );
    expect(none).not.toHaveProperty('rationale');
  });
});
