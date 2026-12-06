/**
 * GTP fix-plan V1.1 C1-refusal (owner ruling C-R; g5.v16 only): no blanket downgrade.
 * - A key or open answer with no authority joins the EXISTING single bounded re-ask (its
 *   codes in the correction); no second re-ask.
 * - Still unauthoritative after it: an OPTIONAL activity is kept as ungraded practice
 *   (acknowledged, key, binding and generated explanation out; the code
 *   ACTIVITY_UNGRADED_PRACTICE recorded for the reviewer); a REQUIRED one (pattern
 *   `independent_application`) is kept unscored too, never graded, with a visible
 *   ACTIVITY_AUTHORITY_MISSING scene issue that blocks validation.
 * Pure: stubbed re-ask, no model call.
 */
import { describe, expect, it, vi } from 'vitest';

import type { Action, ActivityAction } from '@openmaic/dsl';

import { learnerActivityAction } from '@/lib/delivery/interactive-compatibility';
import {
  activityAuthorityMissingIssue,
  activityGateFor,
  settleActivityGate,
} from '@/lib/server/teaching-package/activity-generation-gate';
import type { BindableGuideItem } from '@/lib/server/teaching-package/activity-key-authority';
import { LESSON_BUDGET_V16_TEACHING_MODEL } from '@/lib/server/teaching-package/book-coverage';
import type { GuideAnswerGuard } from '@/lib/server/teaching-package/guide-answer-guard';
import { gradeActivityInScenes } from '@/lib/server/teaching-package/learner-activity';
import type { SceneOutline } from '@/lib/types/generation';

const V16 = { key: LESSON_BUDGET_V16_TEACHING_MODEL.key, version: 'g5.v16' };
const slide = { id: 'o1', type: 'slide', title: 'T', order: 1 } as unknown as SceneOutline;

const item: BindableGuideItem = {
  contentUnitId: 'u-1',
  number: 1,
  letter: 'A',
  display: '1A',
  answer: { type: 'number', value: 12, unit: 'سم' },
  questionText: 'أوجد طول ضلع المربع الذي محيطه 48 سم',
};
const guard = {
  planOf: (id: string) =>
    id === 'o1'
      ? { role: 'try', items: [{ ...item, label: item.display, element: 'try_it' }] }
      : undefined,
  checkNarration: () => [],
  itemQuestionText: () => item.questionText,
} as unknown as GuideAnswerGuard;

const keyed = (over: Record<string, unknown> = {}): ActivityAction =>
  ({
    id: 'a1',
    type: 'activity',
    pattern: 'understanding_check',
    prompt: 'حل السؤال 1A: ما طول الضلع؟',
    inputType: 'numeric',
    evaluation: 'deterministic',
    key: { kind: 'numeric', value: '12', unit: 'سم' },
    help: { explanation: 'شرح مولَّد' },
    ...over,
  }) as unknown as ActivityAction;

const speech = { id: 's', type: 'speech', text: 'نص' } as unknown as Action;
const gate = () => activityGateFor(V16, 'PHYSICS', guard, slide)!;

describe('C1-refusal: the authority codes join the single bounded re-ask', () => {
  it('a missing authority is re-askable (was: never re-asked)', () => {
    const findings = gate().check([keyed() as Action]);
    expect(findings.map((finding) => finding.code)).toEqual(['ACTIVITY_KEY_UNAUTHORITATIVE']);
    expect(gate().reaskable(findings)).toBe(true);
    expect(gate().correction(findings)).toContain('ACTIVITY_KEY_UNAUTHORITATIVE');
  });

  it('a re-ask that binds the item keeps the checked activity, no issue', async () => {
    const reask = vi.fn(async () => [
      speech,
      keyed({ authority: { source: 'guide_item', item: '1A' } }) as Action,
    ]);
    const onAuthorityMissing = vi.fn();
    const out = await settleActivityGate(gate(), [speech, keyed() as Action], reask, {
      onAuthorityMissing,
    });
    expect(reask).toHaveBeenCalledTimes(1);
    expect((out[1] as ActivityAction).evaluation).toBe('deterministic');
    expect((out[1] as ActivityAction).authority).toMatchObject({ source: 'guide_item' });
    expect(onAuthorityMissing).not.toHaveBeenCalled();
  });
});

// GTP fix-plan V1.1 F4-review m2: the guide-leak re-narration settles with `reask: false`:
// no re-ask at all; an unbound optional activity becomes labelled practice, a required one is
// kept unvalidated with its blocking issue, anything else leaves.
describe('F4-review m2: a settle with no re-ask resolves at once', () => {
  it('optional → labelled practice, required → unvalidated + blocking issue, no re-ask', async () => {
    const reask = vi.fn(async () => [speech]);
    const codes: string[] = [];
    const optional = await settleActivityGate(
      gate(),
      [speech, keyed() as Action],
      reask,
      { onCodes: (recorded) => void codes.push(...recorded) },
      { reask: false },
    );
    expect((optional[1] as ActivityAction & { practice?: string }).practice).toBe('ungraded');
    expect(codes).toContain('ACTIVITY_UNGRADED_PRACTICE');
    const missing: unknown[] = [];
    const required = await settleActivityGate(
      gate(),
      [speech, keyed({ pattern: 'independent_application' }) as Action],
      reask,
      { onAuthorityMissing: (findings) => void missing.push(...findings) },
      { reask: false },
    );
    expect((required[1] as { unvalidated?: boolean }).unvalidated).toBe(true);
    expect(missing).toHaveLength(1);
    const stripped = vi.fn();
    const leaking = await settleActivityGate(
      gate(),
      [speech, keyed({ prompt: 'الجواب 12 سم، اكتبه' }) as Action],
      reask,
      { onStripped: stripped },
      { reask: false },
    );
    expect(leaking.map((action) => action.type)).toEqual(['speech']);
    expect(stripped).toHaveBeenCalledTimes(1);
    expect(reask).not.toHaveBeenCalled();
  });
});

describe('C1-refusal: still unauthoritative after the one re-ask', () => {
  it('optional: kept as labelled ungraded practice; no blocking issue; one re-ask only', async () => {
    const reask = vi.fn(async () => [speech, keyed() as Action]);
    const onAuthorityMissing = vi.fn();
    const codes: string[] = [];
    const out = await settleActivityGate(gate(), [speech, keyed() as Action], reask, {
      onAuthorityMissing,
      onCodes: (recorded) => void codes.push(...recorded),
    });
    expect(reask).toHaveBeenCalledTimes(1);
    const kept = out[1] as ActivityAction;
    expect(kept.evaluation).toBe('ack');
    expect(kept.key).toBeUndefined();
    expect(kept.help?.explanation).toBeUndefined();
    expect(codes).toContain('ACTIVITY_UNGRADED_PRACTICE');
    expect(onAuthorityMissing).not.toHaveBeenCalled();
  });

  it('required (independent_application): unscored, with a blocking ACTIVITY_AUTHORITY_MISSING issue', async () => {
    const required = keyed({ pattern: 'independent_application' });
    const reask = vi.fn(async () => [speech, required as Action]);
    const missing: unknown[] = [];
    const out = await settleActivityGate(gate(), [speech, required as Action], reask, {
      onAuthorityMissing: (findings) => void missing.push(...findings),
    });
    expect(reask).toHaveBeenCalledTimes(1);
    // C-review M2 (owner C-R ruling; changed expectation, labelled): a required activity is
    // never converted to ack. It keeps its evaluation and key, marked `unvalidated` (was:
    // `ack`, key and binding deleted).
    const kept = out[1] as ActivityAction & { unvalidated?: boolean };
    expect(kept.evaluation).toBe('deterministic');
    expect(kept.key).toEqual(required.key);
    expect(kept.unvalidated).toBe(true);
    expect(missing).toEqual([{ code: 'ACTIVITY_KEY_UNAUTHORITATIVE', index: 1, type: 'activity' }]);
    expect(activityAuthorityMissingIssue(missing as never).code).toBe('ACTIVITY_AUTHORITY_MISSING');
    // Delivery never sends the key or the marker's secrets; grading refuses it.
    const learner = learnerActivityAction(kept as unknown as Record<string, unknown>);
    expect(learner).not.toHaveProperty('key');
    expect(learner).not.toHaveProperty('authority');
    const scenes = [{ id: 'scene-1', type: 'slide', actions: [speech, kept] }];
    const graded = gradeActivityInScenes(scenes as never, 'scene-1', 'a1', '5', true);
    expect(graded.result.status).toBe('not_gradable');
    expect(graded).not.toHaveProperty('explanation');
  });

  it('C-review M2: an unvalidated activity is never graded, even with a binding that verifies', () => {
    const bound = {
      ...(keyed({
        pattern: 'independent_application',
        authority: { source: 'calculation' },
        prompt: 'احسب 10 ÷ 2',
        key: { kind: 'numeric', value: '5' },
      }) as object),
      unvalidated: true,
    };
    const scenes = [{ id: 'scene-1', type: 'slide', actions: [speech, bound] }];
    const graded = gradeActivityInScenes(scenes as never, 'scene-1', 'a1', '5', true);
    expect(graded.result).toMatchObject({ status: 'not_gradable' });
    expect(graded).not.toHaveProperty('explanation');
  });
});

// Lead rulings 2–3 (6 Dec 2026): an `independent_application` authored as `ack` is a required
// assessment silently ungraded: re-asked once, then a blocking ACTIVITY_AUTHORITY_MISSING. An
// optional activity kept as practice carries the learner label marker, delivered to learners.
describe('C1-refusal lead rulings: required ack, practice label', () => {
  it('a required activity authored as ack is re-asked once, then blocks', async () => {
    const ackRequired = keyed({
      pattern: 'independent_application',
      evaluation: 'ack',
      key: undefined,
      help: undefined,
    });
    const findings = gate().check([ackRequired as Action]);
    expect(findings.map((finding) => finding.code)).toEqual(['ACTIVITY_REQUIRED_UNSCORED']);
    const reask = vi.fn(async () => [speech, ackRequired as Action]);
    const missing: unknown[] = [];
    const out = await settleActivityGate(gate(), [speech, ackRequired as Action], reask, {
      onAuthorityMissing: (found) => void missing.push(...found),
    });
    expect(reask).toHaveBeenCalledTimes(1);
    expect((out[1] as ActivityAction).evaluation).toBe('ack');
    expect(missing).toHaveLength(1);
  });

  it('an optional practice activity carries practice: ungraded; a learner sees the marker only', async () => {
    const out = await settleActivityGate(gate(), [speech, keyed() as Action], async () => [
      speech,
      keyed() as Action,
    ]);
    const kept = out[1] as ActivityAction & { practice?: string };
    expect(kept.practice).toBe('ungraded');
    const learner = learnerActivityAction(kept as unknown as Record<string, unknown>);
    expect(learner.practice).toBe('ungraded');
    expect(learner).not.toHaveProperty('key');
    const required = await settleActivityGate(
      gate(),
      [speech, keyed({ pattern: 'independent_application' }) as Action],
      async () => [speech, keyed({ pattern: 'independent_application' }) as Action],
    );
    expect((required[1] as { practice?: string }).practice).toBeUndefined();
  });
});
