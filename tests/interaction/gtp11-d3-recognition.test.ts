/**
 * GTP fix-plan V1.1 D3 (M09, plan §5 D3; 6 Dec 2026): recognition from RECORDED verdicts only.
 *
 * | Claim                   | Evidence required                                            |
 * | ----------------------- | ------------------------------------------------------------ |
 * | Independent success     | Recorded correct, no help                                    |
 * | Assisted success        | Recorded correct after help                                  |
 * | Error recovery          | Recorded incorrect, then recorded correct (retake / recheck) |
 * | Demonstrated strategy   | A chosen, recorded, correct choice option tagged `strategy`  |
 * | Demonstrated connection | The same with an option tagged `connection`                  |
 *
 * - A provisional (unrecorded) verdict is shown by its feedback line, with no achievement claim.
 * - Correctness alone never implies a strategy or a connection; an open answer never does
 *   (RN-18: the grader returns no rubric criteria), nor does an author's pattern.
 * - `ack` makes no academic claim. No feelings, mastery (only the backend's formal result) or
 *   gamification. "Meaningful progress" needs an objective per activity, which activities do
 *   not carry: it is never claimed (not built).
 * - The evidence comes from the TE grader (the stored option tag) and travels with the
 *   recorded reply; the learner delivery never carries the tag.
 */
import { describe, expect, it, vi } from 'vitest';

import type { ActivityAction } from '@openmaic/dsl';

import { learnerActivityAction } from '@/lib/delivery/interactive-compatibility';
import { recognitionEvidenceOf, recognitionFor } from '@/lib/interaction/feedback';
import { recordActivityOutcome } from '@/lib/playback/attempt-hold';
import type { BindableGuideItem } from '@/lib/server/teaching-package/activity-key-authority';
import { gradeActivityInScenes } from '@/lib/server/teaching-package/learner-activity';
import { KafuoIntegrationClient } from '@/lib/server/tutor/kafuo-integration-client';

const recorded = { outcome: 'answered' as const, recorded: true };

describe('D3 claims: recorded verdicts only, exactly per the table', () => {
  it('independent and assisted success need a RECORDED correct verdict', () => {
    expect(recognitionFor({ ...recorded, status: 'correct' }).claim).toBe('independent_success');
    expect(recognitionFor({ ...recorded, status: 'correct', assisted: true }).claim).toBe(
      'assisted_success',
    );
    // Provisional: the verdict is shown by the feedback line; nothing is claimed.
    for (const facts of [
      { outcome: 'answered' as const, status: 'correct' as const, recorded: false },
      { outcome: 'answered' as const, status: 'correct' as const },
      { outcome: 'answered' as const, status: 'correct' as const, assisted: true },
      { outcome: 'answered' as const, status: 'incorrect' as const },
    ]) {
      expect(recognitionFor(facts).claim).toBe('none');
    }
  });

  it('error recovery: recorded incorrect, then recorded correct on a retake', () => {
    const facts = { ...recorded, status: 'correct' as const, attemptNumber: 2 };
    expect(recognitionFor({ ...facts, previousIncorrect: true }).claim).toBe('error_recovery');
    expect(recognitionFor({ ...facts, previousIncorrect: true, recorded: false }).claim).toBe(
      'none',
    );
  });

  it('strategy and connection only from the recorded evidence of a tagged option', () => {
    expect(recognitionFor({ ...recorded, status: 'correct', evidence: 'strategy' })).toMatchObject({
      claim: 'demonstrated_strategy',
      key: 'activity.recognition.demonstratedStrategy',
    });
    expect(
      recognitionFor({ ...recorded, status: 'correct', evidence: 'connection' }),
    ).toMatchObject({
      claim: 'demonstrated_connection',
      key: 'activity.recognition.demonstratedConnection',
    });
    // Never provisional, never on a wrong verdict.
    expect(
      recognitionFor({ outcome: 'answered', status: 'correct', evidence: 'strategy' }).claim,
    ).toBe('none');
    expect(recognitionFor({ ...recorded, status: 'incorrect', evidence: 'strategy' }).claim).toBe(
      'encouragement',
    );
  });

  it('precedence: error recovery > assisted > strategy/connection > independent', () => {
    const correct = { ...recorded, status: 'correct' as const, evidence: 'strategy' as const };
    expect(recognitionFor({ ...correct, assisted: true }).claim).toBe('assisted_success');
    expect(
      recognitionFor({ ...correct, assisted: true, attemptNumber: 2, previousIncorrect: true })
        .claim,
    ).toBe('error_recovery');
  });

  it('correctness alone (or the author’s pattern) never implies understanding, strategy or connection', () => {
    for (const pattern of ['understanding_check', 'reasoning_challenge', 'decision_making']) {
      expect(recognitionFor({ ...recorded, status: 'correct', pattern }).claim).toBe(
        'independent_success',
      );
    }
  });

  it('ack makes no academic claim; mastery only from the backend formal result', () => {
    expect(recognitionFor({ ...recorded, status: 'acknowledged' }).claim).toBe('none');
    expect(
      recognitionFor({ ...recorded, status: 'acknowledged', evidence: 'strategy' }).claim,
    ).toBe('none');
    const many = Array.from({ length: 10 }, () =>
      recognitionFor({ ...recorded, status: 'correct', evidence: 'connection' }),
    );
    expect(many.every((r) => r.claim !== 'demonstrated_mastery')).toBe(true);
  });
});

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
const STRATEGY_CHOICE: ActivityAction = {
  id: 'act-m1',
  type: 'activity',
  pattern: 'decision_making',
  prompt: 'في السؤال 1A: أي طريقة نستخدم لتسهيل الضرب؟',
  inputType: 'choice',
  evaluation: 'deterministic',
  options: [
    { label: 'خاصية التوزيع', value: 'A', tag: 'strategy' },
    { label: 'الجمع المتكرر', value: 'B' },
    { label: 'التقريب ثم التعديل', value: 'C', tag: 'connection' },
  ],
  key: { kind: 'choice', values: ['A'] },
  authority: { source: 'guide_item', unitId: 'u-1', number: 1, letter: 'A' },
} as ActivityAction;

describe('D3 evidence: the TE grader reads the stored option tag', () => {
  it('only a deterministic choice, graded correct, whose chosen option carries the tag', () => {
    expect(recognitionEvidenceOf(STRATEGY_CHOICE, 'A', 'correct')).toBe('strategy');
    expect(recognitionEvidenceOf(STRATEGY_CHOICE, 'A', 'incorrect')).toBeNull();
    expect(recognitionEvidenceOf(STRATEGY_CHOICE, 'B', 'correct')).toBeNull();
    // A tagged option that is not the verdict's answer never proves anything.
    expect(recognitionEvidenceOf(STRATEGY_CHOICE, 'C', 'incorrect')).toBeNull();
    expect(recognitionEvidenceOf({ ...STRATEGY_CHOICE, evaluation: 'ack' }, 'A', 'correct')).toBe(
      null,
    );
    expect(
      recognitionEvidenceOf({ ...STRATEGY_CHOICE, evaluation: 'graded' }, 'A', 'correct'),
    ).toBeNull();
    // RN-18: an open answer never yields strategy or connection evidence.
    const open = { ...STRATEGY_CHOICE, inputType: 'free_text' as const };
    expect(recognitionEvidenceOf(open, 'A', 'correct')).toBeNull();
  });

  it('the grade of a stored scene carries it; a wrong choice does not', () => {
    const scenes = [{ id: 'scene-1', type: 'slide', actions: [STRATEGY_CHOICE] }];
    const grade = (response: string) =>
      gradeActivityInScenes(
        scenes as never,
        'scene-1',
        'act-m1',
        response,
        false,
        {},
        {
          guideItems: GUIDE_ITEMS,
        },
      );
    const right = grade('A');
    expect(right.result.status).toBe('correct');
    expect(right.recognitionEvidence).toBe('strategy');
    const wrong = grade('B');
    expect(wrong.result.status).toBe('incorrect');
    expect(wrong).not.toHaveProperty('recognitionEvidence');
  });

  it('the learner delivery never carries the tag (it would name the answer)', () => {
    const learner = learnerActivityAction(STRATEGY_CHOICE as never);
    expect(learner.options).toEqual([
      { label: 'خاصية التوزيع', value: 'A' },
      { label: 'الجمع المتكرر', value: 'B' },
      { label: 'التقريب ثم التعديل', value: 'C' },
    ]);
    expect(JSON.stringify(learner)).not.toContain('"tag"');
    expect(JSON.stringify(learner)).not.toContain('strategy');
    expect(JSON.stringify(learner)).not.toContain('connection');
  });

  it('it travels with the recorded reply: backend body → TE server client → browser', async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({
        sceneId: 'scene-1',
        activityId: 'act-strategy',
        outcome: 'answered',
        status: 'correct',
        recorded: true,
        recognitionEvidence: 'strategy',
      }),
    ) as unknown as typeof fetch;
    const client = new KafuoIntegrationClient({
      baseUrl: 'https://k.test/x',
      secret: 's',
      fetchImpl,
    });
    const server = await client.recordActivityOutcome({
      tenantId: '1',
      learningItemId: '55',
      versionId: 'v',
      studentRef: 'r',
      sceneId: 'scene-1',
      activityId: 'act-strategy',
      outcome: 'answered',
      response: 'A',
    } as never);
    expect(server.recognitionEvidence).toBe('strategy');
    // An unknown value is dropped, never passed on.
    const forged = vi.fn(async () =>
      Response.json({ activityId: 'act-strategy', status: 'correct', recognitionEvidence: 'x' }),
    ) as unknown as typeof fetch;
    const forgedClient = new KafuoIntegrationClient({
      baseUrl: 'https://k.test/x',
      secret: 's',
      fetchImpl: forged,
    });
    const dropped = await forgedClient.recordActivityOutcome({
      sceneId: 'scene-1',
      activityId: 'act-strategy',
      outcome: 'answered',
    } as never);
    expect(dropped).not.toHaveProperty('recognitionEvidence');

    // The TE route returns the server result as its body; the browser parses it.
    const browser = await recordActivityOutcome(
      {
        stageId: 'stage-1',
        sceneId: 'scene-1',
        activityId: 'act-strategy',
        outcome: 'answered',
        response: 'A',
        submissionKey: 'act:act-strategy:1:k',
      },
      vi.fn(async () => Response.json(server)) as unknown as typeof fetch,
    );
    expect(browser).toMatchObject({ recorded: true, recognitionEvidence: 'strategy' });
    const none = await recordActivityOutcome(
      {
        stageId: 'stage-1',
        sceneId: 'scene-1',
        activityId: 'act-strategy',
        outcome: 'answered',
        response: 'A',
        submissionKey: 'act:act-strategy:1:k',
      },
      vi.fn(async () =>
        Response.json({ status: 'correct', recorded: true, recognitionEvidence: 'mastery' }),
      ) as unknown as typeof fetch,
    );
    expect(none).not.toHaveProperty('recognitionEvidence');
  });
});
