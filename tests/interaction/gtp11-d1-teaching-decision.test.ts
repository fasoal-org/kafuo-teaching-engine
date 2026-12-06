/**
 * GTP fix-plan V1.1 D1 (6 Dec 2026): the teaching decision after an activity
 * (`decideAfterActivity`, beside the WP7-T1 offer in `adaptation.ts`). It reads RECORDED
 * verdicts only (a provisional or unavailable verdict is neutral), the evaluator's real
 * `AnswerCode`s, and the AUTHORED rationale of the chosen option (the K8 signal is inert,
 * RN-35b: no misconception is diagnosed from anything else). Bounds: one re-entry, one
 * recheck per activity, and a recheck's own failure gives the explanation and continues.
 *
 * The plan's acceptance — remediation and recheck on choice, numeric, expression and free
 * text — is covered here per input type (the engine step is type-blind).
 */
import { describe, expect, it } from 'vitest';

import { adaptAfterActivity, decideAfterActivity } from '@/lib/interaction/adaptation';

const incorrect = {
  outcome: 'answered' as const,
  status: 'incorrect' as const,
  recorded: true,
  helpAvailable: true,
};

describe('D1: decision kinds from recorded verdicts', () => {
  it('choice with an authored rationale: remediate with it, then the authored recheck', () => {
    expect(
      decideAfterActivity({
        ...incorrect,
        inputType: 'choice',
        code: 'CHOICE_MISMATCH',
        rationale: 'هذه تخلط بين الكتلة والوزن.',
        recheckId: 'a1-recheck',
      }),
    ).toEqual({
      kind: 'remediate',
      rationale: 'هذه تخلط بين الكتلة والوزن.',
      target: 'a1-recheck',
    });
  });

  it('choice with no rationale: general help (no diagnosis), then the recheck', () => {
    expect(decideAfterActivity({ ...incorrect, inputType: 'choice', recheckId: 'r' })).toEqual({
      kind: 'help',
      target: 'r',
    });
    // nothing authored to help with: the recheck itself
    expect(
      decideAfterActivity({
        ...incorrect,
        inputType: 'true_false',
        helpAvailable: false,
        recheckId: 'r',
      }),
    ).toEqual({ kind: 'recheck', target: 'r' });
    // no help and no recheck: the explanation
    expect(
      decideAfterActivity({ ...incorrect, inputType: 'choice', helpAvailable: false }),
    ).toEqual({ kind: 'explain' });
  });

  it('numeric: WRONG_UNIT / PRECISION re-enter once; WRONG_VALUE the help ladder, then the recheck', () => {
    const numeric = { ...incorrect, inputType: 'numeric' as const, recheckId: 'r' };
    expect(decideAfterActivity({ ...numeric, code: 'WRONG_UNIT' })).toEqual({
      kind: 'reenter',
      hint: 'unit',
      target: 'r',
    });
    expect(decideAfterActivity({ ...numeric, code: 'PRECISION' })).toEqual({
      kind: 'reenter',
      hint: 'precision',
      target: 'r',
    });
    expect(decideAfterActivity({ ...numeric, code: 'WRONG_VALUE' })).toEqual({
      kind: 'help',
      target: 'r',
    });
    // re-entered once already: never a second re-entry (no loop)
    expect(decideAfterActivity({ ...numeric, code: 'WRONG_UNIT', reentered: true })).toEqual({
      kind: 'help',
      target: 'r',
    });
  });

  it('math expression: FORM re-enters with the form hint; non-equivalent gets help, then the recheck', () => {
    const expression = { ...incorrect, inputType: 'math_expression' as const, recheckId: 'r' };
    expect(decideAfterActivity({ ...expression, code: 'FORM' })).toEqual({
      kind: 'reenter',
      hint: 'form',
      target: 'r',
    });
    expect(decideAfterActivity({ ...expression, code: 'NOT_EQUIVALENT' })).toEqual({
      kind: 'help',
      target: 'r',
    });
    expect(decideAfterActivity({ ...expression, code: 'NOT_EQUIVALENT', recheckId: null })).toEqual(
      { kind: 'help' },
    );
  });

  it('free text (grader verdict incorrect): help and explanation, then the recheck', () => {
    expect(decideAfterActivity({ ...incorrect, inputType: 'free_text', recheckId: 'r' })).toEqual({
      kind: 'help',
      target: 'r',
    });
    // a rationale is a choice option's: never read for an open answer
    expect(decideAfterActivity({ ...incorrect, inputType: 'free_text', rationale: 'x' })).toEqual({
      kind: 'help',
    });
  });

  it('a recheck that fails: the explanation, never another recheck or re-entry', () => {
    for (const inputType of ['choice', 'numeric', 'math_expression', 'free_text'] as const) {
      expect(
        decideAfterActivity({
          ...incorrect,
          inputType,
          code: 'WRONG_UNIT',
          rationale: 'r',
          isRecheck: true,
          recheckId: 'r',
        }),
      ).toEqual({ kind: 'explain' });
    }
  });

  it('neutral paths: unrecorded, uncertain, correct, acknowledged, skipped', () => {
    // provisional (not recorded): no decision from it
    expect(
      decideAfterActivity({ ...incorrect, recorded: false, inputType: 'choice', rationale: 'r' }),
    ).toEqual({ kind: 'continue' });
    for (const status of ['pending_review', 'not_gradable', 'unanswered'] as const) {
      expect(decideAfterActivity({ outcome: 'answered', status, recorded: true })).toEqual({
        kind: 'continue',
      });
    }
    expect(decideAfterActivity({ outcome: 'answered', status: 'correct', recorded: true })).toEqual(
      { kind: 'continue' },
    );
    expect(
      decideAfterActivity({ outcome: 'answered', status: 'acknowledged', recorded: true }),
    ).toEqual({ kind: 'continue' });
    expect(decideAfterActivity({ outcome: 'skipped', recorded: true })).toEqual({
      kind: 'continue',
    });
  });

  it('timeout offers the explanation; an unreadable answer is re-entered (clarify)', () => {
    expect(decideAfterActivity({ outcome: 'timed_out', recorded: true })).toEqual({
      kind: 'explain',
    });
    expect(
      decideAfterActivity({ outcome: 'answered', status: 'invalid', recorded: false }),
    ).toEqual({ kind: 'reenter', hint: 'clarify' });
  });

  it('the WP7-T1 offer is unchanged', () => {
    expect(adaptAfterActivity({ outcome: 'answered', status: 'incorrect' }).offer).toBe(
      'offer_explanation',
    );
  });
});
