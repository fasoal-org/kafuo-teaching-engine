/**
 * GTP fix-plan V1.1 D1-review (6 Dec 2026), the g5.v16 gate on authored rechecks:
 * - Minor 2: ANY conditional structure failure — including a writer's recheck left unnamed
 *   because speech (or nothing) comes before it — is ACTIVITY_CONDITIONAL_INVALID: the
 *   recheck leaves, no re-ask. A non-conditional structure problem stays
 *   ACTIVITY_STRUCTURE_INVALID (unchanged).
 * - Minor 3: no recheck in a scene the delivery may hold (a worked example, or a try cue
 *   followed by speech): removed as ACTIVITY_CONDITIONAL_INVALID.
 * - Minor 6: a recheck whose key is its original's answer, or whose prompt or options state
 *   it (the leak rule's matcher), is removed as ACTIVITY_CONDITIONAL_INVALID.
 */
import { describe, expect, it } from 'vitest';

import type { Action } from '@openmaic/dsl';

import { recheckRestatesOriginal } from '@/lib/interaction/activity';
import {
  activityGateFor,
  activityRemovalIssue,
  isRecheckOnlyRemoval,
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
const gateOf = (outline: SceneOutline = slide) => activityGateFor(V16, 'PHYSICS', guard, outline)!;
const speech = (id = 's', text = 'شرح') => ({ id, type: 'speech', text }) as Action;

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
/** What the writer emits: a recheck with `conditional.when` and no id to name. */
const written = (id: string) =>
  ({ ...(calc(id) as object), conditional: { when: 'incorrect' } }) as unknown as Action;

const codesAt = (findings: Array<{ code: string; index: number }>, index: number) =>
  findings.filter((f) => f.index === index).map((f) => f.code);

describe('D1-review Minor 2: any conditional structure failure removes the recheck, no re-ask', () => {
  it('writer-shaped: no `after`, speech between the original and the recheck', () => {
    const actions = [speech(), calc('a1'), speech('s2'), written('a1-r')];
    const findings = gateOf().check(actions);
    expect(codesAt(findings, 3)).toEqual(['ACTIVITY_CONDITIONAL_INVALID']);
    expect(gateOf().reaskable(findings)).toBe(false);
    expect(
      gateOf()
        .strip(actions, findings)
        .map((a) => a.id),
    ).toEqual(['s', 'a1', 's2']);
  });

  it('writer-shaped: the recheck is the first action', () => {
    const actions = [written('a1-r'), speech()];
    const findings = gateOf().check(actions);
    expect(codesAt(findings, 0)).toEqual(['ACTIVITY_CONDITIONAL_INVALID']);
    expect(gateOf().reaskable(findings)).toBe(false);
    expect(removalFindings(findings).map((f) => f.index)).toEqual([0]);
  });

  it('a recheck authored `ack` or with an unknown trigger: removed as conditional-invalid', () => {
    const ack = { ...(calc('a1-r', 'a1') as object), evaluation: 'ack' } as unknown as Action;
    delete (ack as { key?: unknown }).key;
    const trigger = {
      ...(calc('a1-r', 'a1') as object),
      conditional: { after: 'a1', when: 'always' },
    } as unknown as Action;
    for (const recheck of [ack, trigger]) {
      const findings = gateOf().check([calc('a1'), recheck]);
      expect(codesAt(findings, 1)).toEqual(['ACTIVITY_CONDITIONAL_INVALID']);
      expect(gateOf().reaskable(findings)).toBe(false);
    }
  });

  it('a non-conditional structure problem is still ACTIVITY_STRUCTURE_INVALID (unchanged)', () => {
    const broken = { ...(calc('a1') as object), pattern: 'not_a_pattern' } as unknown as Action;
    const findings = gateOf().check([speech(), broken]);
    expect(codesAt(findings, 1)).toEqual(['ACTIVITY_STRUCTURE_INVALID']);
    expect(gateOf().reaskable(findings)).toBe(true);
  });
});

describe('D1-review Minor 3: no recheck in a scene the delivery may hold', () => {
  it('a worked-example slide: the recheck is removed, its original stays', () => {
    const worked = { ...slide, contentRole: 'worked_example' } as unknown as SceneOutline;
    const actions = [speech(), calc('a1'), calc('a1-r', 'a1')];
    const findings = gateOf(worked).check(actions);
    expect(codesAt(findings, 1)).toEqual([]);
    expect(codesAt(findings, 2)).toEqual(['ACTIVITY_CONDITIONAL_INVALID']);
    expect(gateOf(worked).reaskable(findings)).toBe(false);
    expect(
      gateOf(worked)
        .strip(actions, findings)
        .map((a) => a.id),
    ).toEqual(['s', 'a1']);
  });

  it('a slide with a try cue followed by speech: the recheck is removed', () => {
    const actions = [
      speech('s1', 'حاول تحل المسألة بنفسك قبل ما نكمل.'),
      calc('a1'),
      calc('a1-r', 'a1'),
      speech('s2', 'الحين نشوف الحل.'),
    ];
    const findings = gateOf().check(actions);
    expect(codesAt(findings, 2)).toEqual(['ACTIVITY_CONDITIONAL_INVALID']);
  });

  it('an ordinary slide keeps its recheck (unchanged)', () => {
    const actions = [speech(), calc('a1'), calc('a1-r', 'a1'), speech('s2', 'نكمل.')];
    expect(gateOf().check(actions)).toEqual([]);
  });
});

describe('D1-review Minor 6: a recheck that gives its original’s answer away is removed', () => {
  const recheck = (overrides: object) =>
    ({ ...(calc('a1-r', 'a1') as object), ...overrides }) as unknown as Action;

  it('the same key as its original', () => {
    const same = recheck({ prompt: 'كم يساوي 7 × 6؟', key: { kind: 'numeric', value: '42' } });
    const findings = gateOf().check([speech(), calc('a1'), same]);
    expect(codesAt(findings, 2)).toContain('ACTIVITY_CONDITIONAL_INVALID');
    expect(gateOf().reaskable(findings)).toBe(false);
  });

  it('its prompt states the original’s answer', () => {
    const told = recheck({ prompt: 'عرفنا إن 6 × 7 = 42، فكم يساوي 8 × 7؟' });
    const findings = gateOf().check([speech(), calc('a1'), told]);
    expect(codesAt(findings, 2)).toContain('ACTIVITY_CONDITIONAL_INVALID');
  });

  it('an option states the original’s answer (choice)', () => {
    const original = {
      id: 'c1',
      type: 'activity',
      pattern: 'understanding_check',
      prompt: 'ما الكمية التي لا تتغير بتغير المكان؟',
      inputType: 'choice',
      evaluation: 'deterministic',
      options: [
        { label: 'الكتلة', value: 'A' },
        { label: 'الوزن', value: 'B' },
      ],
      key: { kind: 'choice', values: ['A'] },
    } as unknown as Action;
    const told = {
      ...(original as object),
      id: 'c1-r',
      prompt: 'جسم نقلناه إلى القمر، أي كمية تبقى كما هي؟',
      options: [
        { label: 'الكتلة لأنها لا تتغير', value: 'A' },
        { label: 'الوزن', value: 'B' },
      ],
      conditional: { after: 'c1', when: 'incorrect' },
    } as unknown as Action;
    expect(
      recheckRestatesOriginal(
        told as Extract<Action, { type: 'activity' }>,
        original as Extract<Action, { type: 'activity' }>,
      ),
    ).toBe(true);
  });

  it('a choice recheck with an option that IS the original’s short answer («42»)', () => {
    const told = recheck({
      inputType: 'choice',
      options: [
        { label: '56', value: 'A' },
        { label: '42', value: 'B' },
      ],
      key: { kind: 'choice', values: ['A'] },
    });
    const original = calc('a1') as Extract<Action, { type: 'activity' }>;
    expect(recheckRestatesOriginal(told as Extract<Action, { type: 'activity' }>, original)).toBe(
      true,
    );
    // a label that only contains the digits inside another number is not it
    const other = recheck({
      inputType: 'choice',
      options: [
        { label: '56', value: 'A' },
        { label: '142', value: 'B' },
      ],
      key: { kind: 'choice', values: ['A'] },
    });
    expect(recheckRestatesOriginal(other as Extract<Action, { type: 'activity' }>, original)).toBe(
      false,
    );
  });

  // GTP fix-plan V1.1 F4-review M1: a placed recheck that can never play, whose key also has
  // no authority, leaves for ACTIVITY_CONDITIONAL_INVALID alone (an authority code never
  // removes anything): a recheck-only removal, the advisory ACTIVITY_RECHECK_DROPPED.
  it('F4-review M1: an unbound recheck after an unscored original is a recheck-only removal', () => {
    const unbound = (id: string, after?: string) =>
      ({
        id,
        type: 'activity',
        pattern: 'understanding_check',
        prompt: id === 'u1' ? 'ما طول الضلع؟' : 'ما عرض المستطيل؟',
        inputType: 'numeric',
        evaluation: 'deterministic',
        key: { kind: 'numeric', value: id === 'u1' ? '12' : '7' },
        ...(after ? { conditional: { after, when: 'incorrect' } } : {}),
      }) as unknown as Action;
    const actions = [speech(), unbound('u1'), unbound('u1-r', 'u1')];
    const findings = gateOf().check(actions);
    const removed = removalFindings(findings);
    // The unscored original stays; only the recheck (index 2) is removed.
    expect([...new Set(removed.map((f) => f.index))]).toEqual([2]);
    expect(isRecheckOnlyRemoval(removed)).toBe(true);
    expect(activityRemovalIssue(removed).code).toBe('ACTIVITY_RECHECK_DROPPED');
  });

  it('a recheck with its own answer and no statement of the original’s is kept (unchanged)', () => {
    const actions = [speech(), calc('a1'), calc('a1-r', 'a1')];
    expect(gateOf().check(actions)).toEqual([]);
    expect(
      recheckRestatesOriginal(
        actions[2] as Extract<Action, { type: 'activity' }>,
        actions[1] as Extract<Action, { type: 'activity' }>,
      ),
    ).toBe(false);
  });
});
