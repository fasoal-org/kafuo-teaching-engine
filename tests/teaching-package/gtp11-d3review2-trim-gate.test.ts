/**
 * GTP fix-plan V1.1 D3-review-2 item 4 (6 Dec 2026; g5.v16 only): the narration-trim path
 * gates its trimmed narration through `gateTrimmedNarration`, which records
 * ACTIVITY_OPTION_TAG_DROPPED like the other paths (and ACTIVITY_UNGRADED_PRACTICE as
 * before) — only when the trimmed narration is KEPT. A trim the gate refuses (a removal or a
 * required activity left unscored) keeps the original narration and records nothing.
 */
import { describe, expect, it } from 'vitest';

import type { Action } from '@openmaic/dsl';

import {
  ACTIVITY_OPTION_TAG_DROPPED,
  ACTIVITY_UNGRADED_PRACTICE,
  activityGateFor,
  gateTrimmedNarration,
} from '@/lib/server/teaching-package/activity-generation-gate';
import { LESSON_BUDGET_V16_TEACHING_MODEL } from '@/lib/server/teaching-package/book-coverage';
import type { GuideAnswerGuard } from '@/lib/server/teaching-package/guide-answer-guard';
import type { SceneOutline } from '@/lib/types/generation';

const V16 = { key: LESSON_BUDGET_V16_TEACHING_MODEL.key, version: 'g5.v16' };
const V15 = { key: LESSON_BUDGET_V16_TEACHING_MODEL.key, version: 'g5.v15' };
const slide = { id: 'o1', type: 'slide', title: 'T', order: 1 } as unknown as SceneOutline;
const guard = {
  planOf: () => undefined,
  checkNarration: () => [],
} as unknown as GuideAnswerGuard;
const speech = { id: 's', type: 'speech', text: 'شرح' } as Action;

const prediction = (tag?: string) =>
  ({
    id: 'a1',
    type: 'activity',
    pattern: 'prediction',
    prompt: 'ماذا تتوقع أن يحدث للماء عند تسخينه؟',
    inputType: 'choice',
    evaluation: 'ack',
    options: [
      { label: 'يتمدد', value: 'o1', ...(tag ? { tag } : {}) },
      { label: 'ينكمش', value: 'o2' },
    ],
  }) as unknown as Action;

const gate = (model = V16) => activityGateFor(model, 'PHYSICS', guard, slide);

describe('D3-review-2: the trim path records a dropped tag when the trim is kept', () => {
  it('a kept trim with a misplaced tag: the tag drops, the code is recorded', () => {
    const out = gateTrimmedNarration(gate(), [speech, prediction('guess')]);
    expect(out.actions).not.toBeNull();
    expect(out.codes).toEqual([ACTIVITY_OPTION_TAG_DROPPED]);
    const option = (out.actions![1] as unknown as { options: Array<Record<string, unknown>> })
      .options[0]!;
    expect('tag' in option).toBe(false);
  });

  it('a clean trim records nothing and stays the same array', () => {
    const actions = [speech, prediction('strategy')];
    const out = gateTrimmedNarration(gate(), actions);
    expect(out.actions).toBe(actions);
    expect(out.codes).toEqual([]);
  });

  it('a refused trim (a removal) records nothing', () => {
    const broken = {
      ...(prediction('guess') as object),
      pattern: 'not_a_pattern',
    } as unknown as Action;
    const out = gateTrimmedNarration(gate(), [speech, broken]);
    expect(out.actions).toBeNull();
    expect(out.codes).toEqual([]);
  });

  it('an optional activity kept unscored still records ACTIVITY_UNGRADED_PRACTICE', () => {
    const unbound = {
      id: 'a2',
      type: 'activity',
      pattern: 'understanding_check',
      prompt: 'ما عدد الكواكب في المجموعة الشمسية؟',
      inputType: 'numeric',
      evaluation: 'deterministic',
      key: { kind: 'numeric', value: '8' },
    } as unknown as Action;
    const out = gateTrimmedNarration(gate(), [speech, unbound]);
    expect(out.actions).not.toBeNull();
    expect(out.codes).toContain(ACTIVITY_UNGRADED_PRACTICE);
  });

  it('no gate (g5.v15): the SAME actions, no code', () => {
    const actions = [speech, prediction('guess')];
    const out = gateTrimmedNarration(gate(V15), actions);
    expect(out).toEqual({ actions, codes: [] });
  });
});
