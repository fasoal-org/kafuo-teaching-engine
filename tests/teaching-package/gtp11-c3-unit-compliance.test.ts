/**
 * GTP fix-plan V1.1 C3 (6 Dec 2026; in-slide activities, g5.v16 only): unit compliance.
 * - `unitRequired` comes from the BOUND item's approved answer: a guide answer with a unit
 *   requires one, even when the generated key said `unitRequired: false`.
 * - A response without a required unit is RE-ASKED (`invalid`, MISSING_UNIT), never wrong.
 * - Runtime unit aliases come from the existing `normalizeGuideUnit` / UNIT_ALIASES
 *   («كيلومتر» = «كم»).
 * - Unit AGREEMENT (key vs guide, the binding) and unit COMPLIANCE (learner vs task, the
 *   grade) are tested separately.
 * Pure: no model call.
 */
import { describe, expect, it } from 'vitest';

import type { ActivityAction } from '@openmaic/dsl';

import { evaluateActivityResponse } from '@/lib/interaction/activity';
import { compareAnswer } from '@/lib/math-evaluator';
import {
  verifyActivityBinding,
  type BindableGuideItem,
} from '@/lib/server/teaching-package/activity-key-authority';
import { gradeActivityInScenes } from '@/lib/server/teaching-package/learner-activity';

const SPEED: BindableGuideItem = {
  contentUnitId: 'u-1',
  number: 4,
  letter: null,
  display: '4',
  answer: { type: 'number', value: 90, unit: 'كم' },
  questionText: '4) قطعت سيارة مسافة 180 كم في ساعتين. أوجد المسافة التي تقطعها في ساعة.',
};
const BINDING = { source: 'guide_item', unitId: 'u-1', number: 4 };

const activity = (key: Record<string, unknown>, over: Record<string, unknown> = {}) =>
  ({
    id: 'act-1',
    type: 'activity',
    pattern: 'independent_application',
    prompt: 'حل السؤال 4: كم كيلومترًا تقطع السيارة في ساعة؟',
    inputType: 'numeric',
    evaluation: 'deterministic',
    key: { kind: 'numeric', ...key },
    authority: BINDING,
    ...over,
  }) as unknown as ActivityAction;

const grade = (act: ActivityAction, response: string) =>
  gradeActivityInScenes(
    [{ id: 'scene-1', type: 'slide', actions: [act] }] as never,
    'scene-1',
    'act-1',
    response,
    false,
    {},
    { guideItems: [SPEED] },
  ).result;

describe('C3 unit compliance (learner vs task, at grade time)', () => {
  it('the bound item requires its unit even when the key said unitRequired: false', () => {
    const lax = activity({ value: '90', unit: 'كم', unitRequired: false });
    expect(grade(lax, '90')).toMatchObject({ status: 'invalid', code: 'MISSING_UNIT' });
    expect(grade(lax, '90 كم')).toMatchObject({ status: 'correct' });
  });

  it('a missing required unit is re-asked (invalid), never wrong', () => {
    const strict = activity({ value: '90', unit: 'كم', unitRequired: true });
    expect(evaluateActivityResponse(strict, '90')).toMatchObject({
      status: 'invalid',
      code: 'MISSING_UNIT',
    });
  });

  it('a runtime unit alias is accepted (كيلومتر = كم); another unit is wrong', () => {
    const keyed = activity({ value: '90', unit: 'كم' });
    expect(grade(keyed, '90 كيلومتر')).toMatchObject({ status: 'correct' });
    expect(grade(keyed, '90 km')).toMatchObject({ status: 'correct' });
    expect(grade(keyed, '90 م')).toMatchObject({ status: 'incorrect', code: 'WRONG_UNIT' });
    // The evaluator alone (no activity, no binding): the same alias reading for a g5.v16
    // key. C-review m10 (changed fixture, labelled): `rules: 'gtp11'` added; a key without
    // it (a pinned version) keeps the pre-C3 reading (gtp11-creview-minor-m10).
    expect(
      compareAnswer('5 كيلومتر', { type: 'numeric', value: '5', unit: 'كم', rules: 'gtp11' })
        .outcome,
    ).toBe('correct');
  });

  it('a unitless bound answer never requires a unit (no derivation from nothing)', () => {
    const plain: BindableGuideItem = { ...SPEED, answer: { type: 'number', value: 90 } };
    const keyed = activity({ value: '90' });
    expect(
      gradeActivityInScenes(
        [{ id: 'scene-1', type: 'slide', actions: [keyed] }] as never,
        'scene-1',
        'act-1',
        '90',
        false,
        {},
        { guideItems: [plain] },
      ).result,
    ).toMatchObject({ status: 'correct' });
  });
});

describe('C3 unit agreement (key vs guide, at binding)', () => {
  it('a key unit that aliases the guide unit binds; a different unit does not', () => {
    expect(
      verifyActivityBinding(activity({ value: '90', unit: 'كيلومتر' }), [SPEED]),
    ).not.toBeNull();
    expect(verifyActivityBinding(activity({ value: '90', unit: 'كم' }), [SPEED])).not.toBeNull();
    expect(verifyActivityBinding(activity({ value: '90', unit: 'م' }), [SPEED])).toBeNull();
    expect(verifyActivityBinding(activity({ value: '90' }), [SPEED])).toBeNull();
  });
});
