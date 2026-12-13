/**
 * GTP fix-plan V1.1 C2 (M06): the in-slide activity's authority binding (g5.v16 only).
 * - The author names the guide item it asks («1A», «س11b»); the gate accepts it only when
 *   the prompt cites or restates THAT item (the check-quiz statement rule) and the key is
 *   the item's approved answer. Value matching alone never binds (the GT-05 residual).
 * - The gate writes the canonical binding onto the activity in place, so a narration with
 *   no finding (which every caller keeps as it is) carries it too; a verified calculation is
 *   bound by the gate itself.
 * - The grader reads the stored binding with the SAME verifier: none, forged or stale →
 *   `not_gradable`. A `bank` binding is never TE grading authority.
 * - MATH `step_completion`: a bound, verified key is kept; an unbound one still leaves.
 * Pure: stubs only, no model call.
 */
import { describe, expect, it } from 'vitest';

import type { Action, ActivityAction } from '@openmaic/dsl';

import { ungradedActivity } from '@/lib/interaction/activity';
import { activityGateFor } from '@/lib/server/teaching-package/activity-generation-gate';
import {
  promptNamesItem,
  resolveGuideBinding,
  verifyActivityBinding,
  type BindableGuideItem,
} from '@/lib/server/teaching-package/activity-key-authority';
import { LESSON_BUDGET_V16_TEACHING_MODEL } from '@/lib/server/teaching-package/book-coverage';
import type { GuideAnswerGuard } from '@/lib/server/teaching-package/guide-answer-guard';
import { gradeActivityInScenes } from '@/lib/server/teaching-package/learner-activity';
import type { SceneOutline } from '@/lib/types/generation';

const V16 = { key: LESSON_BUDGET_V16_TEACHING_MODEL.key, version: 'g5.v16' };
const slide = { id: 'o1', type: 'slide', title: 'T', order: 1 } as unknown as SceneOutline;

const item = (over: Partial<BindableGuideItem> = {}): BindableGuideItem => ({
  contentUnitId: 'u-1',
  number: 1,
  letter: 'A',
  display: '1A',
  answer: { type: 'number', value: 12, unit: 'سم' },
  // As `guideItemQuestionText` reads it: the item's own text, its label removed.
  questionText: 'أوجد طول ضلع المربع الذي محيطه 48 سم',
  ...over,
});

const activity = (over: Record<string, unknown> = {}): ActivityAction =>
  ({
    id: 'a1',
    type: 'activity',
    pattern: 'understanding_check',
    prompt: 'حل السؤال 1A: ما طول الضلع؟',
    inputType: 'numeric',
    evaluation: 'deterministic',
    key: { kind: 'numeric', value: '12', unit: 'سم' },
    authority: { source: 'guide_item', item: '1A' },
    ...over,
  }) as unknown as ActivityAction;

const guardOf = (items: BindableGuideItem[]) =>
  ({
    planOf: (id: string) =>
      id === 'o1'
        ? {
            role: 'try',
            items: items.map((entry) => ({ ...entry, label: entry.display, element: 'try_it' })),
          }
        : undefined,
    checkNarration: () => [],
    itemQuestionText: (resolved: { display: string }) =>
      items.find((entry) => entry.display === resolved.display)?.questionText ?? '',
  }) as unknown as GuideAnswerGuard;

describe('C2 resolveGuideBinding: the one item the binding names', () => {
  const items = [item(), item({ number: 2, letter: null, display: 'س2' })];

  it('reads the author reference (the label) and the stored canonical binding', () => {
    expect(resolveGuideBinding({ source: 'guide_item', item: '1A' }, items)?.display).toBe('1A');
    expect(resolveGuideBinding({ source: 'guide_item', item: 'س2' }, items)?.display).toBe('س2');
    expect(
      resolveGuideBinding({ source: 'guide_item', unitId: 'u-1', number: 1, letter: 'A' }, items)
        ?.display,
    ).toBe('1A');
  });

  it('an unknown item, another unit, an ambiguous label or another source is no binding', () => {
    expect(resolveGuideBinding({ source: 'guide_item', item: '3B' }, items)).toBeNull();
    expect(
      resolveGuideBinding({ source: 'guide_item', unitId: 'u-9', number: 1, letter: 'A' }, items),
    ).toBeNull();
    const twoUnits = [item(), item({ contentUnitId: 'u-2' })];
    expect(resolveGuideBinding({ source: 'guide_item', item: '1A' }, twoUnits)).toBeNull();
    expect(resolveGuideBinding({ source: 'calculation' }, items)).toBeNull();
    expect(resolveGuideBinding(undefined, items)).toBeNull();
  });
});

describe('C2 promptNamesItem: the prompt cites or restates the item', () => {
  it('cites the label, or restates its own question text; otherwise not', () => {
    expect(promptNamesItem('حل السؤال 1A الآن', item())).toBe(true);
    expect(promptNamesItem('أوجد طول ضلع المربع الذي محيطه 48 سم', item())).toBe(true);
    expect(promptNamesItem('ما طول الضلع؟', item())).toBe(false);
    // «11A» is not «1A».
    expect(promptNamesItem('حل السؤال 11A', item())).toBe(false);
  });
});

describe('C2 verifyActivityBinding: the one verifier (gate and grader)', () => {
  it('a bound key that IS the approved answer of the named, cited item is teacher_guide', () => {
    const verified = verifyActivityBinding(activity(), [item()]);
    expect(verified?.authority).toBe('teacher_guide');
    expect(verified?.binding).toEqual({
      source: 'guide_item',
      unitId: 'u-1',
      number: 1,
      letter: 'A',
    });
  });

  it('GT-05 residual closed: a key matching the item with no binding is not authority', () => {
    expect(verifyActivityBinding(activity({ authority: undefined }), [item()])).toBeNull();
  });

  it('the prompt must name the item; the key must be its approved answer', () => {
    expect(verifyActivityBinding(activity({ prompt: 'ما طول الضلع؟' }), [item()])).toBeNull();
    expect(
      verifyActivityBinding(activity({ key: { kind: 'numeric', value: '13', unit: 'سم' } }), [
        item(),
      ]),
    ).toBeNull();
  });

  it('a bank binding is never TE grading authority (the TE cannot read the bank)', () => {
    expect(
      verifyActivityBinding(
        activity({ authority: { source: 'bank', questionId: 7, rowVersion: 2 } }),
        [item()],
      ),
    ).toBeNull();
  });

  it('a calculation: bound by the gate itself; at grade time only with its stored binding', () => {
    const calc = activity({
      prompt: 'كم ناتج 15 ÷ 3؟',
      key: { kind: 'numeric', value: '5' },
      authority: undefined,
    });
    expect(verifyActivityBinding(calc, [])?.binding).toEqual({ source: 'calculation' });
    expect(verifyActivityBinding(calc, [], { requireBinding: true })).toBeNull();
    const stored = { ...calc, authority: { source: 'calculation' } } as ActivityAction;
    expect(verifyActivityBinding(stored, [], { requireBinding: true })?.authority).toBe(
      'deterministic_calculation',
    );
  });
});

describe('C2 at the gate (g5.v16): the canonical binding is written on every exit', () => {
  it('a narration with no finding carries the canonical binding (the caller keeps it as is)', () => {
    const gate = activityGateFor(V16, 'PHYSICS', guardOf([item()]), slide)!;
    const bound = activity();
    expect(gate.check([bound as Action])).toEqual([]);
    expect(bound.authority).toEqual({
      source: 'guide_item',
      unitId: 'u-1',
      number: 1,
      letter: 'A',
    });
    // Idempotent: the stored form verifies again.
    expect(gate.check([bound as Action])).toEqual([]);
  });

  it('a verified calculation is bound by the gate itself', () => {
    const gate = activityGateFor(V16, 'PHYSICS', null, slide)!;
    const calc = activity({
      prompt: 'كم ناتج 15 ÷ 3؟',
      key: { kind: 'numeric', value: '5' },
      authority: undefined,
    });
    expect(gate.check([calc as Action])).toEqual([]);
    expect(calc.authority).toEqual({ source: 'calculation' });
  });

  it('an unbound or unverified key is unauthoritative; its ungraded form carries no binding', () => {
    const gate = activityGateFor(V16, 'PHYSICS', guardOf([item()]), slide)!;
    const forged = activity({ authority: { source: 'guide_item', item: '2B' } });
    expect(gate.check([forged as Action]).map((finding) => finding.code)).toEqual([
      'ACTIVITY_KEY_UNAUTHORITATIVE',
    ]);
    expect(ungradedActivity(forged).authority).toBeUndefined();
    expect(ungradedActivity(forged).key).toBeUndefined();
  });

  it('MATH v6 step_completion: a bound verified key is kept; an unbound one leaves', () => {
    const gate = activityGateFor(V16, 'MATH', guardOf([item()]), slide)!;
    const step = activity({ pattern: 'step_completion' });
    expect(gate.check([step as Action])).toEqual([]);
    const unbound = activity({ pattern: 'step_completion', authority: undefined });
    const findings = gate.check([unbound as Action]);
    expect(findings.map((finding) => finding.code)).toContain('ACTIVITY_MATH_STEP_KEY_UNVERIFIED');
    expect(gate.strip([unbound as Action], findings)).toEqual([]);
  });
});

describe('C2 at grade time: the stored binding, read with the same verifier', () => {
  const sceneWith = (act: ActivityAction) =>
    [
      {
        id: 'scene-1',
        type: 'slide',
        title: 'T',
        sourceContentUnitIds: ['u-1'],
        content: { type: 'slide', canvas: { elements: [{ id: 'el', type: 'text' }] } },
        actions: [{ id: 's', type: 'speech', text: 'نص' }, act],
      },
    ] as never;
  const canonical = { source: 'guide_item', unitId: 'u-1', number: 1, letter: 'A' };

  it('grades through the stored binding; a forged or missing binding is not_gradable', () => {
    const grade = (act: ActivityAction, response: string) =>
      gradeActivityInScenes(
        sceneWith(act),
        'scene-1',
        'a1',
        response,
        false,
        {},
        {
          guideItems: [item()],
        },
      ).result.status;
    const stored = activity({ authority: canonical });
    expect(grade(stored, '12 سم')).toBe('correct');
    expect(grade(stored, '13 سم')).toBe('incorrect');
    // Missing binding on g5.v16: fail closed (existing packages are not backfilled).
    expect(grade(activity({ authority: undefined }), '12 سم')).toBe('not_gradable');
    // A forged binding naming another item, or an item whose answer differs.
    expect(grade(activity({ authority: { ...canonical, number: 2 } }), '12 سم')).toBe(
      'not_gradable',
    );
    expect(
      gradeActivityInScenes(
        sceneWith(stored),
        'scene-1',
        'a1',
        '12 سم',
        false,
        {},
        {
          guideItems: [item({ answer: { type: 'number', value: 7, unit: 'سم' } })],
        },
      ).result.status,
    ).toBe('not_gradable');
  });
});
