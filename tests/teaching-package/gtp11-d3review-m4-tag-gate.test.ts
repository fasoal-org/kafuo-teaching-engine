/**
 * GTP fix-plan V1.1 D3-review m4 (6 Dec 2026; g5.v16 only): the generation gate keeps a
 * recognition `tag` only where D3 reads it — on an OPTION of a `choice` activity, with a known
 * value (`strategy` | `connection`). A tag on a non-choice activity, on the activity itself
 * (not an option) or with an unknown value is dropped in place (the activity stays), and the
 * run records the advisory code ACTIVITY_OPTION_TAG_DROPPED (like ACTIVITY_UNGRADED_PRACTICE:
 * a recorded code, never a removal, never a re-ask).
 */
import { describe, expect, it, vi } from 'vitest';

import type { Action, ActivityAction } from '@openmaic/dsl';

import {
  ACTIVITY_OPTION_TAG_DROPPED,
  activityGateFor,
  settleActivityGate,
  stripActivityGate,
} from '@/lib/server/teaching-package/activity-generation-gate';
import { LESSON_BUDGET_V16_TEACHING_MODEL } from '@/lib/server/teaching-package/book-coverage';
import type { GuideAnswerGuard } from '@/lib/server/teaching-package/guide-answer-guard';
import type { SceneOutline } from '@/lib/types/generation';
import enUS from '@/lib/i18n/locales/en-US.json';
import arSA from '@/lib/i18n/locales/ar-SA.json';

const V16 = { key: LESSON_BUDGET_V16_TEACHING_MODEL.key, version: 'g5.v16' };
const slide = { id: 'o1', type: 'slide', title: 'T', order: 1 } as unknown as SceneOutline;
const guard = {
  planOf: () => undefined,
  checkNarration: () => [],
} as unknown as GuideAnswerGuard;
const speech = { id: 's', type: 'speech', text: 'شرح' } as Action;

const choice = (extra: Record<string, unknown>, tags: Array<string | undefined>) =>
  ({
    id: 'a1',
    type: 'activity',
    pattern: 'prediction',
    prompt: 'ماذا تتوقع أن يحدث للماء عند تسخينه؟',
    inputType: 'choice',
    evaluation: 'ack',
    options: tags.map((tag, i) => ({
      label: `خيار ${i + 1}`,
      value: `o${i + 1}`,
      ...(tag === undefined ? {} : { tag }),
    })),
    ...extra,
  }) as unknown as ActivityAction;

const freeText = (extra: Record<string, unknown>) =>
  ({
    id: 'a2',
    type: 'activity',
    pattern: 'self_explanation',
    prompt: 'اشرح بكلماتك لماذا يتمدد الماء عند تسخينه.',
    inputType: 'free_text',
    evaluation: 'ack',
    ...extra,
  }) as unknown as ActivityAction;

const gate = () => activityGateFor(V16, 'PHYSICS', guard, slide);
type Loose = Record<string, unknown> & { options?: Array<Record<string, unknown>> };

describe('D3-review m4: the gate keeps a tag only on a choice option, with a known value', () => {
  it('a known tag on a choice option stays', () => {
    const activity = choice({}, ['strategy', 'connection', undefined]);
    gate()!.check([speech, activity as Action]);
    expect((activity as unknown as Loose).options!.map((o) => o.tag)).toEqual([
      'strategy',
      'connection',
      undefined,
    ]);
  });

  it('an unknown value on an option is dropped; the activity stays', () => {
    const activity = choice({}, ['guess', 'strategy']);
    const findings = gate()!.check([speech, activity as Action]);
    expect(findings).toEqual([]);
    const options = (activity as unknown as Loose).options!;
    expect('tag' in options[0]!).toBe(false);
    expect(options[1]!.tag).toBe('strategy');
  });

  it('a tag on the activity itself (not an option) is dropped', () => {
    const activity = choice({ tag: 'strategy' }, [undefined, undefined]);
    gate()!.check([speech, activity as Action]);
    expect('tag' in (activity as unknown as Loose)).toBe(false);
  });

  it('a tag on a non-choice activity is dropped (its own and any option tag)', () => {
    const activity = freeText({ tag: 'connection' });
    const findings = gate()!.check([speech, activity as Action]);
    expect(findings).toEqual([]);
    expect('tag' in (activity as unknown as Loose)).toBe(false);
  });

  it('the run records ACTIVITY_OPTION_TAG_DROPPED, no re-ask, nothing removed', async () => {
    const onCodes = vi.fn();
    const onStripped = vi.fn();
    const reask = vi.fn(async () => [speech]);
    const out = await settleActivityGate(
      gate(),
      [speech, choice({}, ['guess', 'strategy']) as Action],
      reask,
      { onCodes, onStripped },
    );
    expect(out).toHaveLength(2);
    expect(reask).not.toHaveBeenCalled();
    expect(onStripped).not.toHaveBeenCalled();
    expect(onCodes).toHaveBeenCalledWith([ACTIVITY_OPTION_TAG_DROPPED]);
    // A clean narration records nothing.
    onCodes.mockClear();
    await settleActivityGate(
      gate(),
      [speech, choice({}, ['strategy', undefined]) as Action],
      reask,
      { onCodes },
    );
    expect(onCodes).not.toHaveBeenCalled();
  });

  it('the no-re-ask path reports the drop too', () => {
    const gated = stripActivityGate(gate(), [speech, freeText({ tag: 'strategy' }) as Action]);
    expect(gated.tagsDropped).toBe(true);
    expect(
      stripActivityGate(gate(), [speech, choice({}, ['strategy', undefined]) as Action])
        .tagsDropped,
    ).toBe(false);
  });

  it('the unused «understood» recognition copy is gone (nothing references it)', () => {
    expect(
      (enUS as unknown as { activity: { recognition: Record<string, string> } }).activity
        .recognition,
    ).not.toHaveProperty('understood');
    expect(
      (arSA as unknown as { activity: { recognition: Record<string, string> } }).activity
        .recognition,
    ).not.toHaveProperty('understood');
  });
});
