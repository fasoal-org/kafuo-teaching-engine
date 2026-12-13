/**
 * GTP fix-plan V1.1 D1 (6 Dec 2026; g5.v16 only): the generation gate keeps an authored
 * recheck only where the runtime can use it — directly after the clean, non-conditional
 * activity it names. A misplaced recheck, a chain, or a recheck whose original fails the
 * gate (removed, or kept unscored: it can never be graded incorrect) is removed
 * (ACTIVITY_CONDITIONAL_INVALID; the speech stays). A clean recheck and its original pass.
 *
 * And a held scene's K5 proof is the ONE bound activity that always plays: an authored
 * recheck (conditional, played only after an incorrect) is never the proof, so a scene with
 * a bound recheck keeps its proof.
 */
import { describe, expect, it } from 'vitest';

import type { Action } from '@openmaic/dsl';

import { proofActivityIdOf } from '@/lib/server/teaching-package/attempt-release';
import {
  activityGateFor,
  removalFindings,
} from '@/lib/server/teaching-package/activity-generation-gate';
import { LESSON_BUDGET_V16_TEACHING_MODEL } from '@/lib/server/teaching-package/book-coverage';
import type { GuideAnswerGuard } from '@/lib/server/teaching-package/guide-answer-guard';
import type { SceneOutline } from '@/lib/types/generation';

const V16 = { key: LESSON_BUDGET_V16_TEACHING_MODEL.key, version: 'g5.v16' };
const slide = { id: 'o1', type: 'slide', title: 'T', order: 1 } as unknown as SceneOutline;
const guard = {
  planOf: () => undefined,
  checkNarration: () => [],
} as unknown as GuideAnswerGuard;
const gate = () => activityGateFor(V16, 'PHYSICS', guard, slide)!;
const speech = { id: 's', type: 'speech', text: 'شرح' } as Action;

/** A clean calculation activity (its own closed calculation is its authority). */
const calc = (id: string, after?: string) =>
  ({
    id,
    type: 'activity',
    pattern: 'understanding_check',
    prompt: id === 'a1' ? 'كم يساوي 6 × 7؟' : 'كم يساوي 8 × 7؟',
    inputType: 'numeric',
    evaluation: 'deterministic',
    key: { kind: 'numeric', value: id === 'a1' ? '42' : '56' },
    ...(after ? { conditional: { after, when: 'incorrect' } } : {}),
  }) as unknown as Action;

const codesAt = (findings: Array<{ code: string; index: number }>, index: number) =>
  findings.filter((f) => f.index === index).map((f) => f.code);

describe('D1 gate: an authored recheck is kept only where it can play', () => {
  it('a clean original with its recheck right after: both pass', () => {
    const actions = [speech, calc('a1'), calc('a1-r', 'a1')];
    const findings = gate().check(actions);
    expect(findings).toEqual([]);
    expect(gate().strip(actions, findings)).toBe(actions);
  });

  it('a generated recheck names no id (the writer cannot know it): the gate names the activity right before it', () => {
    const generated = { ...(calc('a1-r') as object), conditional: { when: 'incorrect' } };
    const actions = [speech, calc('a1'), generated as unknown as Action];
    expect(gate().check(actions)).toEqual([]);
    expect((actions[2] as unknown as { conditional: unknown }).conditional).toEqual({
      when: 'incorrect',
      after: 'a1',
    });
    // nothing before it to name: it stays unnamed and leaves
    const orphan = [{ ...(calc('a1-r') as object), conditional: { when: 'incorrect' } }];
    const findings = gate().check(orphan as unknown as Action[]);
    expect(removalFindings(findings).map((f) => f.index)).toEqual([0]);
  });

  it('misplaced (not right after its original): removed, the speech stays', () => {
    const actions = [calc('a1'), speech, calc('a1-r', 'a1')];
    const findings = gate().check(actions);
    expect(codesAt(findings, 2)).toEqual(['ACTIVITY_CONDITIONAL_INVALID']);
    expect(removalFindings(findings).map((f) => f.index)).toEqual([2]);
    // A misplaced optional recheck alone costs no re-ask (it simply leaves).
    expect(gate().reaskable(findings)).toBe(false);
    const kept = gate()
      .strip(actions, findings)
      .map((a) => a.id);
    expect(kept).toEqual(['a1', 's']);
  });

  it('a recheck whose original is removed goes with it', () => {
    const broken = { ...(calc('a1') as object), pattern: 'not_a_pattern' } as unknown as Action;
    const actions = [speech, broken, calc('a1-r', 'a1')];
    const findings = gate().check(actions);
    expect(codesAt(findings, 2)).toContain('ACTIVITY_CONDITIONAL_INVALID');
    expect(
      gate()
        .strip(actions, findings)
        .map((a) => a.id),
    ).toEqual(['s']);
  });

  it('a chain (a recheck of a recheck) is removed', () => {
    const actions = [calc('a1'), calc('a1-r', 'a1'), calc('a1-r2', 'a1-r')];
    const findings = gate().check(actions);
    expect(codesAt(findings, 1)).toEqual([]);
    expect(codesAt(findings, 2)).toContain('ACTIVITY_CONDITIONAL_INVALID');
  });

  it('a held scene keeps its one bound proof when a bound recheck follows it', () => {
    const bound = (id: string, after?: string) =>
      ({
        ...(calc(id, after) as object),
        authority: { source: 'guide_item', unitId: 'u-1', number: 1 },
      }) as unknown as Action;
    expect(
      proofActivityIdOf({ actions: [speech, bound('a1'), bound('a1-r', 'a1')] } as never),
    ).toBe('a1');
    // two non-conditional bound activities: still no single proof (unchanged)
    expect(proofActivityIdOf({ actions: [bound('a1'), bound('a2')] } as never)).toBeNull();
  });
});
