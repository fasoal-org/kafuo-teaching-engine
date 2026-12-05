/**
 * GTP DG5 T1 (hazard H-1): the activity gate at generation. g5.v16 only: one fixture per
 * pattern passes; the seeded faults (a leaking prompt, an unverifiable key, a judged
 * prediction, MATH guided practice, a second MATH pause, a guide-answer leak) are found,
 * re-asked once and stripped (speech kept); a non-slide scene loses its pause/activity
 * without a re-ask (D-10); g5.v15 and an ungoverned run get no gate at all (identity).
 */
import { describe, expect, it, vi } from 'vitest';

import { ACTIVITY_PATTERNS, type Action, type ActivityAction } from '@openmaic/dsl';

import {
  activityGateFor,
  activityGateIssue,
  settleActivityGate,
  stripActivityGate,
} from '@/lib/server/teaching-package/activity-generation-gate';
import { LESSON_BUDGET_V16_TEACHING_MODEL } from '@/lib/server/teaching-package/book-coverage';
import type { GuideAnswerGuard } from '@/lib/server/teaching-package/guide-answer-guard';
import type { SceneOutline } from '@/lib/types/generation';

const V16 = { key: LESSON_BUDGET_V16_TEACHING_MODEL.key, version: 'g5.v16' };
const V15 = { key: LESSON_BUDGET_V16_TEACHING_MODEL.key, version: 'g5.v15' };

const slide = { id: 'o1', type: 'slide', title: 'T', order: 1 } as unknown as SceneOutline;
const quiz = { id: 'o2', type: 'quiz', title: 'Q', order: 2 } as unknown as SceneOutline;

const speech = (id: string, text = 'نص'): Action => ({ id, type: 'speech', text }) as Action;

const ACK = new Set(['prediction', 'self_explanation', 'reflection']);

/** One valid activity per pattern (ack patterns acknowledged; the rest keyed). */
function fixture(pattern: (typeof ACTIVITY_PATTERNS)[number], id = `a_${pattern}`): Action {
  return (
    ACK.has(pattern)
      ? {
          id,
          type: 'activity',
          pattern,
          prompt: 'ماذا تتوقع أن يحدث؟',
          inputType: 'free_text',
          evaluation: 'ack',
        }
      : {
          id,
          type: 'activity',
          pattern,
          prompt: 'كم ناتج ٢ + ٣؟',
          inputType: 'numeric',
          evaluation: 'deterministic',
          key: { kind: 'numeric', value: '5' },
        }
  ) as Action;
}

const activity = (overrides: Partial<ActivityAction>): Action =>
  ({ ...(fixture('understanding_check') as ActivityAction), ...overrides }) as Action;

const pause = (id: string): Action =>
  ({ id, type: 'pause', purpose: 'thinking', resume: 'auto', durationMs: 2000 }) as Action;

describe('activityGateFor — version switch', () => {
  it('is null for g5.v15 and an ungoverned run (no judgement, identity)', () => {
    expect(activityGateFor(V15, 'MATH', null, slide)).toBeNull();
    expect(activityGateFor(null, 'PHYSICS', null, slide)).toBeNull();
    const actions = [speech('s1'), activity({ prompt: 'الجواب 5' })];
    expect(stripActivityGate(null, actions).actions).toBe(actions);
  });
});

describe('activityGateFor — g5.v16', () => {
  it('passes one fixture per pattern (PHYSICS and MATH v6)', () => {
    for (const subject of ['PHYSICS', 'MATH']) {
      const gate = activityGateFor(V16, subject, null, slide)!;
      const actions = ACTIVITY_PATTERNS.map((pattern) => fixture(pattern));
      expect(gate.check(actions)).toEqual([]);
      expect(gate.strip(actions, [])).toBe(actions);
    }
  });

  it('finds each seeded fault by code and index, never by text', () => {
    const gate = activityGateFor(V16, 'MATH', null, slide)!;
    const actions = [
      speech('s0'),
      activity({ id: 'leak', prompt: 'الجواب 5 ، اكتبه' }),
      activity({ id: 'unverified', key: { kind: 'numeric', value: '5,0' } }),
      activity({ id: 'judged', pattern: 'prediction' }),
      activity({ id: 'guided', pattern: 'guided_discovery', evaluation: 'graded', key: undefined }),
      pause('p1'),
      pause('p2'),
    ];
    const findings = gate.check(actions);
    // GT-05: the leaking prompt states no calculation, so its key has no authority either;
    // the graded guided discovery has none (its only reference is generated).
    expect(findings).toEqual([
      { code: 'ACTIVITY_KEY_UNAUTHORITATIVE', index: 1, type: 'activity' },
      { code: 'ACTIVITY_ANSWER_LEAK', index: 1, type: 'activity' },
      { code: 'ACTIVITY_KEY_UNVERIFIED', index: 2, type: 'activity' },
      { code: 'ACTIVITY_STRUCTURE_INVALID', index: 3, type: 'activity' },
      { code: 'ACTIVITY_GRADED_UNAUTHORITATIVE', index: 4, type: 'activity' },
      { code: 'ACTIVITY_MATH_GUIDED_PRACTICE_DEFERRED', index: 4, type: 'activity' },
      { code: 'ACTIVITY_MATH_PAUSE_LIMIT', index: 6, type: 'pause' },
    ]);
    const correction = gate.correction(findings);
    expect(correction).toContain('ACTIVITY_MATH_PAUSE_LIMIT');
    expect(correction).not.toContain('الجواب');
    expect(correction).not.toContain('5');
    const stripped = gate.strip(actions, findings);
    expect(stripped.map((action) => action.id)).toEqual(['s0', 'p1']);
    expect(activityGateIssue(findings).message).not.toContain('الجواب');
  });

  it('runs the guide-answer guard over the pre-attempt texts only when the outline has a plan', () => {
    const checkNarration = vi.fn(() => [{ code: 'GUIDE_ANSWER_LEAK' }]);
    const guard = {
      planOf: (id: string) => (id === 'o1' ? { role: 'try' } : undefined),
      checkNarration,
    } as unknown as GuideAnswerGuard;
    const gate = activityGateFor(V16, 'PHYSICS', guard, slide)!;
    const item = activity({ help: { hint: 'h', explanation: 'SECRET' } });
    expect(gate.check([item])).toEqual([
      { code: 'ACTIVITY_GUIDE_ANSWER_LEAK', index: 0, type: 'activity' },
    ]);
    const texts = (checkNarration.mock.calls[0] as unknown as [unknown, { text: string }[]])[1];
    expect(texts.map((entry) => entry.text)).toEqual(['كم ناتج ٢ + ٣؟', 'h']);
    // No plan for this outline → the guard is never asked.
    checkNarration.mockClear();
    const other = { ...slide, id: 'o9' } as SceneOutline;
    expect(activityGateFor(V16, 'PHYSICS', guard, other)!.check([item])).toEqual([]);
    expect(checkNarration).not.toHaveBeenCalled();
  });

  it('settle: one re-ask with the codes-only correction, then strip what still fails', async () => {
    const gate = activityGateFor(V16, 'PHYSICS', null, slide);
    const bad = [speech('s1'), activity({ id: 'x', prompt: 'الجواب 5 اكتبه' })];
    const reask = vi.fn(async (_correction: string) => [
      speech('s2'),
      activity({ id: 'y', prompt: 'الجواب 5 اكتبه' }),
    ]);
    const onCodes = vi.fn();
    const onStripped = vi.fn();
    const kept = await settleActivityGate(gate, bad, reask, { onCodes, onStripped });
    expect(reask).toHaveBeenCalledTimes(1);
    expect(reask.mock.calls[0]![0]).toContain('ACTIVITY_ANSWER_LEAK');
    expect(kept.map((action) => action.id)).toEqual(['s2']);
    expect(onCodes).toHaveBeenCalledTimes(2);
    expect(onStripped).toHaveBeenCalledTimes(1);

    const fixedReask = vi.fn(async () => [speech('s3'), activity({ id: 'z' })]);
    const fixed = await settleActivityGate(gate, bad, fixedReask);
    expect(fixed.map((action) => action.id)).toEqual(['s3', 'z']);

    const clean = [speech('s4'), activity({ id: 'ok' })];
    const untouched = vi.fn();
    expect(await settleActivityGate(gate, clean, untouched)).toBe(clean);
    expect(untouched).not.toHaveBeenCalled();
    // A null gate: the SAME actions, never a re-ask.
    expect(await settleActivityGate(null, bad, untouched)).toBe(bad);
    expect(untouched).not.toHaveBeenCalled();
  });

  it('D-10: a non-slide scene loses every pause/activity without a re-ask', async () => {
    const gate = activityGateFor(V16, 'PHYSICS', null, quiz)!;
    const actions = [speech('s1'), activity({ id: 'a' }), pause('p')];
    const findings = gate.check(actions);
    expect(findings.map((finding) => finding.code)).toEqual([
      'ACTIVITY_NON_SLIDE_SCENE',
      'ACTIVITY_NON_SLIDE_SCENE',
    ]);
    expect(gate.reaskable(findings)).toBe(false);
    const reask = vi.fn();
    const kept = await settleActivityGate(gate, actions, reask);
    expect(reask).not.toHaveBeenCalled();
    expect(kept.map((action) => action.id)).toEqual(['s1']);
  });
});
